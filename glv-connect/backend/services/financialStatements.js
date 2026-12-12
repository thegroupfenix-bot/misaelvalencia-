"use strict";
// GOS-225 · P3 · Estados financieros: situación financiera y resultados.
//
// Se derivan del libro —solo lo CONTABILIZADO— y no se guardan: un estado
// financiero guardado es una cifra que dejó de corresponder a sus asientos, y
// entonces nadie sabe cuál de los dos manda. Se recalcula cada vez.
//
// ─── LA DISTINCIÓN QUE MÁS SE EQUIVOCA ──────────────────────────────────────
//
// El balance es ACUMULADO A UNA FECHA; el estado de resultados es DE UN RANGO.
// No son dos vistas del mismo cálculo:
//
//   · «cuánto tengo» se pregunta a una fecha, y arrastra todo lo anterior;
//   · «cuánto gané» se pregunta entre dos fechas, y lo anterior no cuenta.
//
// Pedirle al balance un rango da un activo que solo incluye lo que se movió en
// ese rango, que no es el activo de nadie. Por eso el balance acá recibe UNA
// fecha y el de resultados recibe DOS, y no comparten firma.
//
// ─── LAS CUENTAS DE ORDEN NO VAN EN NINGUNO DE LOS DOS ──────────────────────
//
// Las clases 8 y 9 del PUC son cuentas de orden: registran lo que hay que
// recordar —una garantía otorgada, un bien en comodato— y NO son del
// patrimonio. Meterlas en el balance infla el activo con cosas que no son de
// la empresa, y de paso rompe la ecuación contable. Se excluyen y el
// resultado lo dice, para que nadie crea que se olvidaron.
//
// ─── Y LA ECUACIÓN SE COMPRUEBA, NO SE ASUME ────────────────────────────────
//
// Activo = Pasivo + Patrimonio + Resultado acumulado. Si no se cumple, el
// estado lo dice EN VOZ ALTA en vez de presentar un balance que no balancea:
// cada asiento se validó al contabilizarse, así que un descuadre acá es un
// defecto del sistema y hay que reportarlo, no maquillarlo.

const db = require("../db/database");
const tenant = require("./tenantScope");

function fail(error, detail) { return { ok: false, error, detail }; }

function alcance(userId) {
  if (!userId) {
    return fail("USUARIO_REQUERIDO",
      "Un estado financiero es de una empresa concreta: sin actor no hay empresa.");
  }
  const s = tenant.scope({ id: userId });
  if (!s.ok) return fail(s.error, s.detail);
  if (s.crossOrg) {
    return fail("OPERADOR_DEBE_ELEGIR_EMPRESA",
      "Un operador que cruza empresas tiene que decir de qué empresa quiere el " +
      "estado: sumar las tres daría un balance que no es de ninguna.");
  }
  return { ok: true, organizationId: s.organizationId };
}

// Las clases y de qué lado presenta su saldo cada una.
const CLASES = {
  "1": { nombre: "Activo",            lado: "DEBITO",  donde: "BALANCE"    },
  "2": { nombre: "Pasivo",            lado: "CREDITO", donde: "BALANCE"    },
  "3": { nombre: "Patrimonio",        lado: "CREDITO", donde: "BALANCE"    },
  "4": { nombre: "Ingresos",          lado: "CREDITO", donde: "RESULTADOS" },
  "5": { nombre: "Gastos",            lado: "DEBITO",  donde: "RESULTADOS" },
  "6": { nombre: "Costo de ventas",   lado: "DEBITO",  donde: "RESULTADOS" },
  "7": { nombre: "Costos de producción", lado: "DEBITO", donde: "RESULTADOS" },
  "8": { nombre: "Cuentas de orden deudoras",   lado: "DEBITO",  donde: "ORDEN" },
  "9": { nombre: "Cuentas de orden acreedoras", lado: "CREDITO", donde: "ORDEN" },
};

// Los saldos por cuenta, SOLO contabilizado, en un corte o un rango.
function saldos(organizationId, { desde = null, hasta, moneda = null }) {
  const cond = ["v.organization_id = ?", "v.status = 'CONTABILIZADO'",
                "v.voucher_date <= ?"];
  const args = [organizationId, hasta];
  if (desde) { cond.push("v.voucher_date >= ?"); args.push(desde); }
  // GOS-285 · El corte puede pedirse DE UNA MONEDA. Antes sumaba todas, y como
  // el comprobante lleva la suya, un asiento en dólares y otro en pesos se
  // sumaban en el mismo renglón: el balance daba una cifra que no es de
  // ninguna moneda y se presentaba como si cuadrara.
  if (moneda) { cond.push("v.currency = ?"); args.push(moneda); }

  return db.prepare(`SELECT l.account_code AS code, c.name,
      SUM(l.debit_minor) AS debe, SUM(l.credit_minor) AS haber
    FROM acc_voucher_lines l
    JOIN acc_vouchers v ON v.id = l.voucher_id
    LEFT JOIN acc_accounts c ON c.code = l.account_code
      AND c.organization_id = v.organization_id
    WHERE ${cond.join(" AND ")}
    GROUP BY l.account_code, c.name
    HAVING SUM(l.debit_minor) <> 0 OR SUM(l.credit_minor) <> 0
    ORDER BY l.account_code`).all(...args);
}

// GOS-285 · Qué monedas hay CONTABILIZADAS dentro del corte. El filtro de
// empresa va escrito en la consulta, como el de `borradoresEn`: la detectora
// de fugas lee el texto y un filtro interpolado le resulta invisible.
function monedasEn(organizationId, { desde = null, hasta }) {
  return db.prepare(`SELECT DISTINCT UPPER(COALESCE(currency,'COP')) AS moneda
      FROM acc_vouchers
     WHERE organization_id = ? AND status = 'CONTABILIZADO'
       AND voucher_date <= ? AND (? IS NULL OR voucher_date >= ?)
     ORDER BY 1`)
    .all(organizationId, hasta, desde, desde)
    .map(r => r.moneda);
}

function saldoDe(fila, lado) {
  return lado === "CREDITO" ? fila.haber - fila.debe : fila.debe - fila.haber;
}

// Agrupa por clase y por grupo (los dos primeros dígitos del código), que es
// como se lee un balance: nadie lee 400 subcuentas.
function agrupar(filas, donde) {
  const clases = [];
  for (const [code, dec] of Object.entries(CLASES)) {
    if (dec.donde !== donde) continue;
    const propias = filas.filter(f => String(f.code).startsWith(code));
    if (!propias.length) continue;

    const grupos = new Map();
    for (const f of propias) {
      const g = String(f.code).slice(0, 2);
      if (!grupos.has(g)) grupos.set(g, { code: g, name: null, total: 0, cuentas: [] });
      const saldo = saldoDe(f, dec.lado);
      const grupo = grupos.get(g);
      grupo.total += saldo;
      grupo.cuentas.push({ code: f.code, name: f.name, saldo });
    }
    // El nombre del grupo sale del catálogo si la cuenta de dos dígitos existe.
    for (const g of grupos.values()) {
      const propia = propias.find(f => String(f.code) === g.code);
      g.name = propia?.name ?? null;
    }

    clases.push({
      code, nombre: dec.nombre, lado: dec.lado,
      total: [...grupos.values()].reduce((t, g) => t + g.total, 0),
      grupos: [...grupos.values()].sort((a, b) => a.code.localeCompare(b.code)),
    });
  }
  return clases;
}

// El resultado acumulado DESDE SIEMPRE hasta el corte. Es el que entra en la
// ecuación contable, no el del período: el patrimonio arrastra lo ganado en
// todos los años anteriores.
//
// Y sigue siendo correcto cuando se hace el cierre de ejercicio —que lleva las
// clases 4 a 7 a patrimonio—: después del cierre esas clases quedan en cero, y
// entonces este resultado acumulado es solo lo posterior al cierre, que es
// justo lo que falta para que la ecuación cierre.
function resultadoAcumulado(organizationId, hasta, moneda = null) {
  const filas = saldos(organizationId, { hasta, moneda });
  let ingresos = 0, egresos = 0;
  for (const f of filas) {
    const c = String(f.code)[0];
    if (c === "4") ingresos += saldoDe(f, "CREDITO");
    else if (c === "5" || c === "6" || c === "7") egresos += saldoDe(f, "DEBITO");
  }
  return { ingresos, egresos, resultado: ingresos - egresos };
}

// Cuántos borradores quedan dentro del corte. No entran en las cifras —un
// borrador no es un asiento— y quien lea el estado tiene que SABER que hay
// trabajo sin contabilizar: un estado financiero leído sin eso se interpreta
// como completo.
function borradoresEn(organizationId, { desde = null, hasta }) {
  // El filtro de empresa va ESCRITO en la consulta y no armado en un arreglo.
  // La detectora de fugas lee el TEXTO de la consulta, y un filtro que llega
  // interpolado le resulta invisible: marcó esta función, y tiene razón en
  // exigir que se vea. Escribirlo acá cuesta una línea y hace que la próxima
  // vez que alguien toque esto, la guarda esté a la vista.
  return db.prepare(`SELECT COUNT(*) AS c FROM acc_vouchers
    WHERE organization_id = ? AND status = 'BORRADOR'
      AND voucher_date <= ? AND (? IS NULL OR voucher_date >= ?)`)
    .get(organizationId, hasta, desde, desde).c;
}

// ─── Estado de situación financiera (balance) ───────────────────────────────

// GOS-285 · El balance DE UNA MONEDA. Antes esto era el balance entero, con
// todas las monedas sumadas en el mismo renglón.
function balanceDeUnaMoneda(organizationId, hasta, moneda) {
  const filas = saldos(organizationId, { hasta, moneda });
  const clases = agrupar(filas, "BALANCE");
  const orden = agrupar(filas, "ORDEN");
  const res = resultadoAcumulado(organizationId, hasta, moneda);

  const activo = clases.find(c => c.code === "1")?.total ?? 0;
  const pasivo = clases.find(c => c.code === "2")?.total ?? 0;
  const patrimonio = clases.find(c => c.code === "3")?.total ?? 0;

  // Activo = Pasivo + Patrimonio + Resultado acumulado.
  const descuadre = activo - (pasivo + patrimonio + res.resultado);

  return { moneda, hasta,
    activo, pasivo, patrimonio,
    resultado_acumulado: res.resultado,
    patrimonio_total: patrimonio + res.resultado,
    clases,
    // Las cuentas de orden se devuelven APARTE y nombradas: excluirlas sin
    // decirlo haría pensar que se olvidaron.
    cuentas_de_orden: orden,
    nota_cuentas_de_orden: orden.length
      ? "Las clases 8 y 9 son cuentas de orden y NO entran en el balance: " +
        "registran lo que hay que recordar —una garantía otorgada, un bien en " +
        "comodato—, no lo que es de la empresa. Se listan aparte a propósito."
      : null,
    borradores_sin_contabilizar: borradoresEn(organizationId, { hasta }),
    cuadra: descuadre === 0,
    descuadre,
    aviso: descuadre === 0 ? null :
      `EL BALANCE NO BALANCEA: el activo (${activo}) menos pasivo más ` +
      `patrimonio más resultado (${pasivo + patrimonio + res.resultado}) deja ` +
      `${descuadre} en unidades menores. Cada asiento se validó al ` +
      `contabilizarse, así que esto es un defecto del sistema: repórtelo, no lo ` +
      `corrija a mano.` };
}

function balance(userId, { hasta } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(hasta || ""))) {
    return fail("FECHA_REQUERIDA",
      "El balance se pregunta A UNA FECHA, no por un rango: «cuánto tengo» " +
      "arrastra todo lo anterior.");
  }

  const monedas = monedasEn(a.organizationId, { hasta })
    .map(m => balanceDeUnaMoneda(a.organizationId, hasta, m));

  // UNA moneda —o ninguna— : la forma de siempre, con el nombre de la moneda.
  if (monedas.length <= 1) {
    const u = monedas[0] || balanceDeUnaMoneda(a.organizationId, hasta, null);
    return { ok: true, monedas, ...u, moneda: monedas[0]?.moneda ?? null };
  }

  // VARIAS: no hay una cifra única que sea verdad. Los totales van en `null`
  // —no en cero, que se leería como «no hay nada»— y cada moneda se presenta
  // entera por separado. Consolidar exige una tasa y una fecha, y eso lo decide
  // el contador: queda como pregunta abierta, no como un valor por omisión mío.
  return { ok: true, hasta, monedas, moneda: null,
    activo: null, pasivo: null, patrimonio: null, resultado_acumulado: null,
    patrimonio_total: null, clases: [], cuentas_de_orden: [],
    nota_cuentas_de_orden: null,
    borradores_sin_contabilizar: borradoresEn(a.organizationId, { hasta }),
    cuadra: monedas.every(m => m.cuadra), descuadre: null,
    aviso: `Hay asientos contabilizados en ${monedas.length} monedas (` +
      `${monedas.map(m => m.moneda).join(", ")}). Cada una se presenta entera y ` +
      `por separado: sumarlas daría un activo que no es de ninguna moneda. ` +
      `Consolidar en una sola exige decidir qué tasa se usa y con qué fecha.` };
}

// ─── Estado de resultados ───────────────────────────────────────────────────

// GOS-285 · El estado de resultados DE UNA MONEDA.
function resultadosDeUnaMoneda(organizationId, { desde, hasta, moneda }) {
  const filas = saldos(organizationId, { desde, hasta, moneda });
  const clases = agrupar(filas, "RESULTADOS");

  const ingresos = clases.find(c => c.code === "4")?.total ?? 0;
  const gastos = clases.find(c => c.code === "5")?.total ?? 0;
  const costoVentas = clases.find(c => c.code === "6")?.total ?? 0;
  const costosProd = clases.find(c => c.code === "7")?.total ?? 0;

  return { moneda, desde, hasta,
    ingresos, gastos, costo_de_ventas: costoVentas, costos_de_produccion: costosProd,
    // La utilidad bruta es ingresos menos COSTO, no menos gastos: meter los
    // gastos de administración en el costo esconde el margen del negocio.
    utilidad_bruta: ingresos - costoVentas - costosProd,
    resultado: ingresos - gastos - costoVentas - costosProd,
    clases,
    borradores_sin_contabilizar: borradoresEn(organizationId, { desde, hasta }),
    // Un estado de resultados de un período sin un solo ingreso ni gasto no es
    // un error, pero decirlo evita que alguien lo lea como «perdimos cero».
    sin_movimiento: clases.length === 0 };
}

function resultados(userId, { desde, hasta } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(desde || "")) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(String(hasta || ""))) {
    return fail("RANGO_REQUERIDO",
      "El estado de resultados se pregunta ENTRE DOS FECHAS: «cuánto gané» no " +
      "arrastra lo de los años anteriores.");
  }
  if (hasta < desde) return fail("RANGO_INVERTIDO", "La fecha final es anterior a la inicial.");

  const monedas = monedasEn(a.organizationId, { desde, hasta })
    .map(m => resultadosDeUnaMoneda(a.organizationId, { desde, hasta, moneda: m }));

  if (monedas.length <= 1) {
    const u = monedas[0] ||
      resultadosDeUnaMoneda(a.organizationId, { desde, hasta, moneda: null });
    return { ok: true, monedas, ...u, moneda: monedas[0]?.moneda ?? null };
  }

  return { ok: true, desde, hasta, monedas, moneda: null,
    ingresos: null, gastos: null, costo_de_ventas: null, costos_de_produccion: null,
    utilidad_bruta: null, resultado: null, clases: [],
    borradores_sin_contabilizar: borradoresEn(a.organizationId, { desde, hasta }),
    sin_movimiento: false,
    aviso: `Hay asientos contabilizados en ${monedas.length} monedas (` +
      `${monedas.map(m => m.moneda).join(", ")}). Cada una se presenta entera y ` +
      `por separado: una utilidad que suma pesos con dólares no es una utilidad. ` +
      `Consolidar en una sola exige decidir qué tasa se usa y con qué fecha.` };
}

module.exports = { CLASES, balance, resultados, resultadoAcumulado, monedasEn };
