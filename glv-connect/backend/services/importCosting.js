"use strict";
// GOS-503 · EL COSTO REAL DE NACIONALIZAR, CONECTADO A LA ORDEN DE COMPRA
//
// Qué resuelve, con la cifra medida y no estimada:
//
// Una orden de 30.000 toneladas de urea a USD 400 la tonelada, con flete de
// USD 45, seguro de 0,3 %, arancel de 5 %, TRM 4.000, USD 38.000 de puerto y
// 120.000 de transporte interno por tonelada, da un costo real de
// **2.042.218 pesos la tonelada**.
//
// Valorada como hasta ahora --al precio de la orden-- esa misma tonelada
// entra al inventario en **1.600.000**. Un 27,6 % menos. Sobre 30.000
// toneladas son unos **13.266 millones de pesos** de diferencia, y es el
// número sobre el que se calcularía el margen de todo lo que se venda.
//
// EL CÁLCULO NO ES NUEVO. Vive en `services/agribusiness.js` desde hace
// mucho, con la secuencia que fija la norma aduanera, y estaba SIN CONECTAR a
// compras. Este servicio es el cable, no una segunda fórmula: una segunda
// fórmula es como dos sitios que calculan lo mismo se separan.
//
// LAS TARIFAS NO LAS PONE EL SISTEMA. Ni el arancel, ni la prima, ni la TRM.
// Cambian por partida arancelaria, por acuerdo comercial, por póliza y por
// día; sembrar una «de ejemplo» es exactamente cómo un sistema entrega una
// cifra que parece correcta. Lo que aporta el sistema es el ORDEN, que no es
// opinable.

const db = require("../db/database");
const A = require("./agribusiness");
const { scope } = require("./tenantScope");
const M = require("./money");

// Las catorce cifras que el costeo acepta, con su nombre en la tabla y su
// nombre en el motor. Está en UN solo sitio porque tenerlo en dos --al
// guardar y al leer-- es como se desincronizan.
const CAMPOS = [
  ["incoterm", "incoterm"],
  ["freight_usd_t", "freightUsdT"],
  ["insurance_pct", "insurancePct"],
  ["trm", "trm"],
  ["tariff_pct", "tariffPct"],
  ["vat_pct", "vatPct"],
  ["vat_excluded", "vatExcluded"],
  ["port_cost_cop_t", "portCostCopT"],
  ["storage_cop_t", "storageCopT"],
  ["packaging_cop_t", "packagingCopT"],
  ["inland_freight_cop_t", "inlandFreightCopT"],
  ["financial_cop_t", "financialCopT"],
  ["overhead_cop_t", "overheadCopT"],
  ["shrinkage_pct", "shrinkagePct"],
];

function alcance(user) {
  const a = scope(user);
  if (!a.ok) {
    return { ok: false, error: "USUARIO_SIN_ALCANCE",
             detail: "El usuario no tiene empresa asignada, así que no se " +
                     "puede decidir de quién es este costeo." };
  }
  return { ok: true, orgId: a.organizationId, cruza: a.crossOrg ? 1 : 0 };
}

// La orden, acotada a la empresa de quien pregunta.
function ordenEnAlcance(poId, a) {
  return db.prepare(
    `SELECT id, code, currency, organization_id FROM purchase_orders
      WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(Number(poId), a.cruza, a.orgId);
}

// El FOB por tonelada sale de la ORDEN, no del costeo: copiarlo sería tener
// el mismo precio en dos sitios. Si la orden tiene varias líneas se usa el
// promedio ponderado por cantidad, que es lo que significa «el costo por
// tonelada de esta orden» cuando trae más de un ítem.
//
// LA SUMA NO VA EN SQL, y lo atrapó una detectora antes de que llegara a
// `main`. La primera versión hacía `SUM(quantity * unit_cost)` dentro de la
// consulta: `SUM()` sobre columnas REAL arrastra el error de redondeo de cada
// término, y redondear el total después NO lo recupera. Con una línea da
// igual; con las decenas de líneas de una importación grande, no.
//
// Las filas se leen y se suman con el motor de dinero, en unidades menores.
function fobDeLaOrden(poId, moneda) {
  const filas = db.prepare(
    `SELECT quantity, unit_cost FROM purchase_order_items
      WHERE purchase_order_id = ?`).all(Number(poId));
  if (!filas.length) return null;

  const toneladas = filas.reduce((a, f) => a + (Number(f.quantity) || 0), 0);
  if (!toneladas) return null;

  // El valor de cada línea es precio × cantidad: se calcula línea por línea y
  // se suma con el motor, en vez de dejar que la base multiplique y acumule
  // en coma flotante.
  const porLinea = filas.map(
    (f) => (Number(f.unit_cost) || 0) * (Number(f.quantity) || 0));
  const valor = M.sumRates(porLinea, moneda || M.DEFAULT_CURRENCY, 2);

  // El FOB por tonelada de la orden: promedio ponderado por cantidad, que es
  // lo que significa «el costo por tonelada de esta orden» con varias líneas.
  return { fobUsdT: Number(valor) / toneladas, toneladas };
}

function guardar(poId, datos, user) {
  const a = alcance(user);
  if (!a.ok) return a;
  const orden = ordenEnAlcance(poId, a);
  if (!orden) return { ok: false, error: "ORDEN_NO_ENCONTRADA" };

  const incoterm = String(datos?.incoterm ?? "CIF").toUpperCase();
  if (!A.INCOTERMS.includes(incoterm)) {
    return { ok: false, error: "INCOTERM_DESCONOCIDO", incoterm,
             detail: `El incotérmino «${incoterm}» no está en la lista. ` +
                     `Decide qué trae ya incluido el precio del proveedor, ` +
                     `así que uno inventado haría sumar el flete dos veces o ` +
                     `ninguna. Válidos: ${A.INCOTERMS.join(", ")}.` };
  }

  // La TRM es obligatoria y no se busca al vuelo. Recalcular un costeo de
  // diciembre con la tasa de marzo daría otro número, y entonces el costo de
  // la operación no se puede defender ante nadie.
  const trm = Number(datos?.trm);
  if (!Number.isFinite(trm) || trm <= 0) {
    return { ok: false, error: "TRM_OBLIGATORIA",
             detail: "Hace falta la tasa de cambio con la que se nacionaliza. " +
                     "Se guarda con el costeo a propósito: si se buscara al " +
                     "vuelo, el mismo costeo daría otro número cada día y la " +
                     "operación dejaría de poder defenderse." };
  }

  const valores = {};
  for (const [col, campo] of CAMPOS) {
    if (col === "incoterm") { valores[col] = incoterm; continue; }
    if (col === "trm") { valores[col] = trm; continue; }
    if (col === "vat_excluded") {
      valores[col] = datos?.vatExcluded === false ? 0 : 1;
      continue;
    }
    const v = Number(datos?.[campo] ?? 0);
    if (!Number.isFinite(v) || v < 0) {
      return { ok: false, error: "CIFRA_INVALIDA", campo,
               detail: `«${campo}» tiene que ser un número de cero para ` +
                       `arriba. Un costo negativo en una importación casi ` +
                       `siempre es un signo al revés, y abarata la tonelada ` +
                       `en vez de encarecerla.` };
    }
    valores[col] = v;
  }

  const cols = CAMPOS.map(([c]) => c);
  db.prepare(`INSERT INTO import_costings
      (purchase_order_id, ${cols.join(",")}, notes, created_by, organization_id)
    VALUES (?, ${cols.map(() => "?").join(",")}, ?, ?, ?)
    ON CONFLICT(purchase_order_id) DO UPDATE SET
      ${cols.map((c) => `${c} = excluded.${c}`).join(", ")},
      notes = excluded.notes,
      updated_by = excluded.created_by,
      updated_at = datetime('now')`)
    .run(orden.id, ...cols.map((c) => valores[c]),
         datos?.notes ?? null, user?.id ?? null, orden.organization_id ?? null);

  return leer(poId, user);
}

function leer(poId, user) {
  const a = alcance(user);
  if (!a.ok) return a;
  const orden = ordenEnAlcance(poId, a);
  if (!orden) return { ok: false, error: "ORDEN_NO_ENCONTRADA" };

  const fila = db.prepare(
    `SELECT * FROM import_costings
      WHERE purchase_order_id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(orden.id, a.cruza, a.orgId);

  // SIN COSTEO NO SE INVENTA UNO. Que la fila no exista significa «esta orden
  // es una compra local, no una importación», y devolver un costeo en ceros
  // se leería como «nacionalizar no cuesta nada».
  if (!fila) {
    return { ok: true, orden: orden.code, tiene_costeo: false, costeo: null,
             detalle: "Esta orden no tiene costeo de importación. Si es una " +
                      "compra local, así está bien: el costo es el de la " +
                      "orden. Si es una importación, cárguelo para que el " +
                      "inventario no entre al precio del proveedor a secas." };
  }

  const fob = fobDeLaOrden(orden.id, orden.currency);
  if (!fob) {
    return { ok: true, orden: orden.code, tiene_costeo: true, costeo: null,
             detalle: "La orden no tiene líneas con cantidad, así que no hay " +
                      "un FOB por tonelada contra el cual costear." };
  }

  const entradas = { fobUsdT: fob.fobUsdT };
  for (const [col, campo] of CAMPOS) {
    entradas[campo] = col === "vat_excluded" ? fila[col] === 1 : fila[col];
  }

  const calculo = A.computeCosting(entradas);
  if (!calculo.ok) return { ok: false, error: "COSTEO_NO_CALCULABLE", detalle: calculo };

  // La comparación es lo que hace útil la pantalla: el costo del proveedor
  // contra el costo real puesto en bodega. Sin ella, quien la mire ve un
  // número grande y no sabe cuánto se estaba perdiendo.
  const soloOrdenCopT = fob.fobUsdT * fila.trm;
  const sobrecosto = calculo.total_cost_cop_t - soloOrdenCopT;

  return {
    ok: true,
    orden: orden.code,
    moneda_orden: orden.currency,
    tiene_costeo: true,
    toneladas: fob.toneladas,
    entradas: fila,
    costeo: calculo,
    comparacion: {
      solo_orden_cop_t: A.round(soloOrdenCopT),
      real_cop_t: calculo.total_cost_cop_t,
      sobrecosto_cop_t: A.round(sobrecosto),
      sobrecosto_pct: soloOrdenCopT > 0
        ? A.round((sobrecosto / soloOrdenCopT) * 100, 1) : null,
      sobrecosto_total_cop: A.round(sobrecosto * fob.toneladas),
    },
  };
}

module.exports = { guardar, leer, CAMPOS };
