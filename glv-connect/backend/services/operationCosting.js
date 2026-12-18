"use strict";
// GOS-491 · EL COSTEO DE UNA OPERACIÓN · las reglas
//
// El motivo largo de por qué esto es una tabla nueva y no una extensión de
// `agro_costings` está en `db/schema/operationCosting.js`. Lo que importa acá
// son las reglas, y son cuatro:
//
//   1. UNA LÍNEA EN OTRA MONEDA EXIGE SU TASA, con fuente y fecha.
//   2. EL INCOTÉRMINO DICE QUÉ VIENE INCLUIDO: a un CIF no se le suman flete
//      ni seguro.
//   3. EL COSTEO CERRADO NO SE TOCA.
//   4. TODO ACOTADO POR EMPRESA.
//
// LO QUE ESTE MÓDULO NO HACE, A PROPÓSITO: no calcula tributos. Los tributos
// entran como UNA LÍNEA MÁS, de categoría TRIBUTO, calculados por quien sepa de
// esa jurisdicción —`agribusiness` tiene la secuencia de la DIAN para la
// importación a Colombia—. Un contenedor que se pusiera a calcular aranceles
// tendría que saber de qué país es cada operación, y ahí es donde se le
// aplicarían tributos colombianos a una exportación desde Brasil.

const db = require("../db/database");
const M = require("./money");
const fecha = require("../utils/fechaLocal");
const tenant = require("./tenantScope");
const { INCOTERMS, LINE_CATEGORIES } = require("./agribusiness");

// ─── EL INCOTÉRMINO Y LO QUE YA TRAE DENTRO ─────────────────────────────────
//
// Compartido con `agribusiness`, que lo tiene desde que se cerró allá el
// defecto: «CIF se trataba como FOB y se le volvía a sumar el flete y el seguro
// que ya traía dentro. Un costeo inflado sin un solo aviso, y el precio de
// venta sale de ahí.»
//
// Acá no se puede impedir que alguien registre un flete que ya está incluido
// —a veces hay un flete interno ADEMÁS del internacional—, pero sí se puede
// AVISAR y dejarlo escrito. Bloquear sería inventar una regla del negocio;
// callar sería repetir el defecto.
const YA_TRAE_FLETE  = ["CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"];
const YA_TRAE_SEGURO = ["CIF", "CIP"];

const normIncoterm = (v) => String(v ?? "").trim().toUpperCase();

function incluidoEn(incoterm, categoria) {
  const t = normIncoterm(incoterm);
  // Un incotérmino que no está en el catálogo NO significa «no incluye nada»:
  // significa que nadie sabe qué significa. Se dice y no se adivina.
  if (!INCOTERMS.includes(t)) return { conocido: false, incluido: false };
  if (categoria === "FLETE")  return { conocido: true, incluido: YA_TRAE_FLETE.includes(t) };
  if (categoria === "SEGURO") return { conocido: true, incluido: YA_TRAE_SEGURO.includes(t) };
  return { conocido: true, incluido: false };
}

function alcance(user) {
  const a = tenant.scope(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  return { ok: true, cruza: a.crossOrg ? 1 : 0, orgId: a.organizationId ?? null };
}

const costingEnAlcance = (id, a) => db.prepare(
  `SELECT * FROM operation_costings
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`).get(id, a.cruza, a.orgId);

// ─── Abrir ──────────────────────────────────────────────────────────────────

function abrir({ operationId, currency, note }, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };

  const op = db.prepare(
    `SELECT * FROM operations_spine
      WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(Number(operationId), a.cruza, a.orgId);
  if (!op) return { ok: false, error: "OPERACION_NO_ENCONTRADA" };

  // La moneda sale de la operación si no la dan. No se adivina «COP»: una
  // operación de Miami en dólares costeada en pesos da un número que parece
  // bueno y no lo es.
  const mon = String(currency || op.currency || "").trim().toUpperCase();
  if (!mon) {
    return { ok: false, error: "MONEDA_REQUERIDA",
             detail: "Ni el costeo ni la operación declaran moneda. Sin una " +
                     "moneda de presentación no hay total que defender." };
  }

  // EL FILTRO DE EMPRESA VA ADEMÁS, aunque hoy sea redundante.
  //
  // Las cuatro consultas de este archivo que tocan las tablas del costeo
  // llegan con el padre YA ACOTADO: la operación se buscó con filtro, el
  // costeo también. Son correctas hoy. Y son frágiles: el día que alguien
  // cambie cómo se busca el padre, cruzan de empresa sin que nada avise.
  //
  // Es el mismo criterio que ya está escrito en `consecutivo.js` —«el filtro
  // va ADEMÁS del prefijo; es redundante hoy y es lo que impide que un cambio
  // futuro vuelva a mezclar sin que nada avise»— y lo exige la detectora de
  // fugas, que marcó las cuatro.
  const ya = db.prepare(
    `SELECT id FROM operation_costings
      WHERE operation_id = ? AND status = 'BORRADOR'
        AND (? = 1 OR organization_id IS ?)`).get(op.id, a.cruza, a.orgId);
  if (ya) {
    return { ok: false, error: "YA_HAY_COSTEO_ABIERTO", costing_id: ya.id,
             detail: "Esta operación ya tiene un costeo en borrador. Dos " +
                     "costeos vivos de la misma operación es cómo se termina " +
                     "cotizando contra el que no era." };
  }

  // La cantidad se COPIA, no se consulta cada vez: el costeo se emitió contra
  // una cantidad concreta y corregir la operación mañana no puede cambiarlo.
  const info = db.prepare(`INSERT INTO operation_costings
      (operation_id, currency, quantity, uom, incoterm, status, note,
       created_by, organization_id)
    VALUES (?,?,?,?,?, 'BORRADOR', ?,?,?)`)
    .run(op.id, mon, op.quantity ?? null, op.uom ?? null,
         normIncoterm(op.incoterm) || null, note || null,
         user?.id ?? null, op.organization_id ?? null);

  return { ok: true, costing_id: info.lastInsertRowid, currency: mon,
           quantity: op.quantity ?? null, uom: op.uom ?? null,
           incoterm: normIncoterm(op.incoterm) || null };
}

// ─── Agregar una línea ──────────────────────────────────────────────────────

function agregarLinea({ costingId, category, concept, amount_minor, currency,
                        rate, rate_source, rate_date, note }, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };

  const c = costingEnAlcance(Number(costingId), a);
  if (!c) return { ok: false, error: "COSTEO_NO_ENCONTRADO" };
  if (c.status !== "BORRADOR") {
    return { ok: false, error: "COSTEO_CERRADO",
             detail: `El costeo se cerró${c.closed_at ? ` el ${c.closed_at}` : ""}. ` +
                     "Un costeo cerrado es contra el que ya se cotizó o se " +
                     "liquidó: se abre uno nuevo, no se le mete una línea." };
  }

  const cat = String(category ?? "").trim().toUpperCase();
  if (!LINE_CATEGORIES.includes(cat)) {
    return { ok: false, error: "CATEGORIA_DESCONOCIDA", validas: LINE_CATEGORIES,
             detail: "La categoría sale del catálogo que este módulo comparte " +
                     "con el costeo de agro. Compartirlo es lo que impide que " +
                     "dos módulos llamen distinto a lo mismo." };
  }
  const texto = String(concept ?? "").trim();
  if (texto.length < 2) {
    return { ok: false, error: "CONCEPTO_REQUERIDO",
             detail: "Escriba qué es este costo. Una línea sin concepto es un " +
                     "número que nadie puede explicar después." };
  }

  const monto = Number(amount_minor);
  if (!Number.isInteger(monto)) {
    return { ok: false, error: "IMPORTE_EN_UNIDADES_MENORES",
             detail: "El importe va en unidades menores, entero. Un decimal " +
                     "acá mete coma flotante en el único sitio donde el dinero " +
                     "es exacto." };
  }

  const monLinea = String(currency ?? "").trim().toUpperCase() || c.currency;

  // ─── REGLA 1 · OTRA MONEDA EXIGE SU TASA ─────────────────────────────────
  let enDestino = monto;
  let tasa = null, fuente = null, cuando = null;
  if (monLinea !== c.currency) {
    const t = Number(rate);
    if (!Number.isFinite(t) || t <= 0) {
      return { ok: false, error: "TASA_REQUERIDA",
               detail: `Esta línea está en ${monLinea} y el costeo se presenta ` +
                       `en ${c.currency}. Convertir sin una tasa registrada da ` +
                       `un número que nadie puede volver a calcular tres meses ` +
                       `después, que es justo cuando lo piden.` };
    }
    const fnt = String(rate_source ?? "").trim();
    if (fnt.length < 3) {
      return { ok: false, error: "FUENTE_DE_TASA_REQUERIDA",
               detail: "De dónde salió la tasa: la TRM del día, el contrato, " +
                       "la factura del proveedor. Una tasa sin fuente no se " +
                       "puede auditar." };
    }
    tasa = t; fuente = fnt;
    cuando = String(rate_date ?? "").trim() || fecha.hoy();
    // La conversión se hace en unidades MAYORES y se vuelve a menores con el
    // motor, para no multiplicar centavos por una tasa decimal y perder el
    // último dígito en coma flotante.
    const mayor = M.toDecimal(M.fromMinor(monto, monLinea)) * tasa;
    enDestino = M.toMinor(M.fromDecimal(mayor, c.currency));
  }

  // ─── REGLA 2 · EL INCOTÉRMINO DICE QUÉ VIENE INCLUIDO ────────────────────
  const inc = incluidoEn(c.incoterm, cat);

  const info = db.prepare(`INSERT INTO operation_costing_lines
      (costing_id, category, concept, amount_minor, currency, rate, rate_source,
       rate_date, amount_target_minor, note, created_by, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(c.id, cat, texto, monto, monLinea, tasa, fuente, cuando,
         enDestino, note || null, user?.id ?? null, c.organization_id ?? null);

  const r = { ok: true, line_id: info.lastInsertRowid,
              amount_target_minor: enDestino, currency: c.currency };

  // Se AVISA y no se bloquea: a veces hay un flete interno ADEMÁS del
  // internacional, y bloquear sería inventar una regla del negocio. Callar
  // sería repetir el defecto que ya se cerró en agro.
  if (inc.incluido) {
    r.aviso = `El incotérmino ${c.incoterm} YA INCLUYE ${cat.toLowerCase()}. ` +
              `Si esta línea es ese mismo ${cat.toLowerCase()}, el costo queda ` +
              `inflado y el precio de venta sale de acá. Si es otro distinto ` +
              `—un flete interno además del internacional—, está bien: déjelo ` +
              `dicho en la nota.`;
  } else if (!inc.conocido && c.incoterm) {
    r.aviso = `El incotérmino «${c.incoterm}» no está en el catálogo, así que ` +
              `no se puede saber qué trae incluido. Eso NO significa que no ` +
              `incluya nada.`;
  }
  return r;
}

// ─── El total, y el costo por unidad ────────────────────────────────────────

function resumen(costingId, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  const c = costingEnAlcance(Number(costingId), a);
  if (!c) return { ok: false, error: "COSTEO_NO_ENCONTRADO" };

  const lineas = db.prepare(
    `SELECT * FROM operation_costing_lines WHERE costing_id = ?
        AND (? = 1 OR organization_id IS ?)
      ORDER BY category, id`).all(c.id, a.cruza, a.orgId);

  // Se suma SIEMPRE el importe ya convertido, nunca el original: sumar
  // `amount_minor` de líneas en monedas distintas da un número que no es nada.
  const total = lineas.reduce((s, l) => s + Number(l.amount_target_minor || 0), 0);

  const porCategoria = {};
  for (const l of lineas) {
    porCategoria[l.category] = (porCategoria[l.category] || 0)
      + Number(l.amount_target_minor || 0);
  }

  // EL COSTO POR UNIDAD SOLO SI HAY CANTIDAD. Dividir por cero o por nulo da
  // Infinity o NaN, y los dos se imprimen como si fueran una cifra.
  const cant = Number(c.quantity);
  const porUnidad = Number.isFinite(cant) && cant > 0
    ? M.toMinor(M.fromDecimal(
        M.toDecimal(M.fromMinor(total, c.currency)) / cant, c.currency))
    : null;

  return {
    ok: true,
    costing_id: c.id, operation_id: c.operation_id, status: c.status,
    currency: c.currency, incoterm: c.incoterm,
    quantity: Number.isFinite(cant) ? cant : null, uom: c.uom,
    lineas, total_minor: total, por_categoria: porCategoria,
    costo_por_unidad_minor: porUnidad,
    // Se dice POR QUÉ no hay costo por unidad, en vez de devolver un hueco.
    sin_costo_por_unidad: porUnidad === null
      ? "La operación no declara una cantidad mayor que cero, así que no hay " +
        "entre cuántas unidades repartir el costo."
      : null,
    // Las monedas que entraron, para que quien lea el total sepa que hubo
    // conversiones y con qué tasas.
    monedas_de_origen: [...new Set(lineas.map(l => l.currency))],
    conversiones: lineas.filter(l => l.rate).map(l => ({
      line_id: l.id, currency: l.currency, rate: l.rate,
      rate_source: l.rate_source, rate_date: l.rate_date })),
  };
}

// ─── Cerrar ─────────────────────────────────────────────────────────────────

function cerrar(costingId, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  const c = costingEnAlcance(Number(costingId), a);
  if (!c) return { ok: false, error: "COSTEO_NO_ENCONTRADO" };
  if (c.status !== "BORRADOR") {
    return { ok: false, error: "COSTEO_CERRADO", closed_at: c.closed_at };
  }
  const cuantas = db.prepare(
    `SELECT COUNT(*) n FROM operation_costing_lines
      WHERE costing_id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(c.id, a.cruza, a.orgId).n;
  if (!cuantas) {
    return { ok: false, error: "COSTEO_SIN_LINEAS",
             detail: "Un costeo sin una sola línea cierra en cero, y un cero " +
                     "que nadie puede cambiar es peor que no tener costeo." };
  }
  db.prepare(`UPDATE operation_costings
      SET status = 'CERRADO', closed_at = datetime('now'), closed_by = ?
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .run(user?.id ?? null, c.id, a.cruza, a.orgId);
  return { ok: true, costing_id: c.id, lineas: cuantas };
}

module.exports = {
  abrir, agregarLinea, resumen, cerrar,
  incluidoEn, YA_TRAE_FLETE, YA_TRAE_SEGURO, LINE_CATEGORIES,
};
