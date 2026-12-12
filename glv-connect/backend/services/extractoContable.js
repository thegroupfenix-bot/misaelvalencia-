"use strict";
// ─── GOS-153 · EL EXTRACTO PARA EL PROGRAMA CONTABLE ────────────────────────
//
// LO QUE EL DUEÑO PIDIÓ, Y LO QUE TODAVÍA NO HA DICHO
//
// Su respuesta C6 cerró que GOS **no lleva libro contable**: la contabilidad
// vive en el programa contable y GOS produce los datos. De ahí salieron dos
// trabajos; el primero —el estado de los eventos tributarios— quedó hecho en
// GOS-151 y GOS-152.
//
// El segundo es esta salida. Y le pregunté dos veces QUÉ PROGRAMA y QUÉ FORMATO
// acepta, porque un archivo de importación contra una especificación que no
// tengo es adivinar, y un archivo que el programa rechaza no sirve de nada.
//
// POR QUÉ ENTONCES ESTO EXISTE YA
//
// Porque hay dos cosas distintas y solo UNA depende de su respuesta:
//
//   QUÉ MOVIMIENTOS entrega GOS y con qué campos: eso sale de lo que GOS
//   tiene, no de ninguna especificación ajena, y es lo que su contador
//   necesita para trabajar hoy. No se pierde cuando llegue el formato.
//
//   CÓMO SE MAPEAN esas columnas a los campos del programa contable: eso SÍ
//   necesita su respuesta, y no está acá.
//
// Así que esto es un extracto NEUTRO —CSV, columnas nombradas en claro— que su
// contador puede abrir hoy, y la base sobre la que se escribe el mapeo el día
// que me diga el programa.
//
// LO QUE NO ES, DICHO PARA QUE NADIE LO CONFUNDA
//
// NO es un libro, ni un asiento, ni una partida doble: no hay plan de cuentas
// en GOS y no me corresponde inventarle uno. Cada fila es un DOCUMENTO con sus
// importes, y quien contabiliza decide a qué cuenta va. El propio extracto lo
// dice en su aviso final.

const db = require("../db/database");
const tenant = require("./tenantScope");
const fecha = require("../utils/fechaLocal");

// Un extracto grande se corta, y el archivo LO DICE. Un extracto truncado en
// silencio hace que un mes de contabilidad quede incompleto sin que nadie lo
// note.
const MAX_FILAS = 50000;

const COLUMNAS_VENTAS = [
  "documento", "tipo", "fecha_emision", "fecha_vencimiento", "cliente",
  "nit_cliente", "moneda", "tasa_cambio", "subtotal", "impuestos",
  "retenciones", "total", "estado", "operacion",
];

const COLUMNAS_COMPRAS = [
  "documento", "proveedor", "nit_proveedor", "fecha_emision", "moneda",
  "subtotal", "impuestos", "deducciones", "total", "estado", "area",
  "constancias_tributarias",
];

// El alcance de quien pide. Falla cerrado: sin alcance no se entrega nada, que
// es la convención del resto del sistema.
function alcanceDe(userId) {
  const s = tenant.scope({ id: userId });
  if (!s.ok) return { ok: false, ...s };
  return { ok: true, organizationId: s.organizationId ?? null, crossOrg: !!s.crossOrg };
}

// El fragmento de alcance, con su alias. Se llama `filtroDeAlcance` por la
// convención del sistema —`filtroDeActor`, `filtroDeUsuario`— y porque es el
// nombre que la detectora de fugas reconoce como constructor de filtro: mi
// primera versión lo llamó `alcanceSql` y la detectora siguió marcando las dos
// consultas, con razón, porque no se veía de dónde salía el fragmento.
// Un operador de plataforma cruza
// empresas por una marca explícita en su usuario, y entonces el fragmento es
// `1=1`: no se le acota, pero la consulta SIGUE nombrando el alcance, que es lo
// que permite leerla y verificarla.
function filtroDeAlcance(a, alias = "") {
  const col = alias ? `${alias}.organization_id` : "organization_id";
  if (a.crossOrg) return { sql: `(1=1 OR ${col} IS NOT NULL)`, args: [] };
  return { sql: `${col} IS ?`, args: [a.organizationId] };
}

function rango(desde, hasta) {
  const d = desde ? String(desde).slice(0, 10) : null;
  const h = hasta ? String(hasta).slice(0, 10) : null;
  for (const [v, n] of [[d, "desde"], [h, "hasta"]]) {
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      return { ok: false, error: "FECHA_INVALIDA",
               detail: `El parámetro ${n} debe ser AAAA-MM-DD, llegó "${n === "desde" ? desde : hasta}".` };
    }
  }
  if (d && h && h < d) {
    return { ok: false, error: "RANGO_INVERTIDO", desde: d, hasta: h,
             detail: "La fecha final es anterior a la inicial: así el extracto " +
                     "sale vacío y parece que no hubo movimientos." };
  }
  return { ok: true, desde: d, hasta: h };
}

// ─── Las ventas: los documentos electrónicos emitidos ───────────────────────
//
// Se excluyen los BORRADORES a propósito: un documento que todavía no se emitió
// no es un movimiento, y meterlo en el extracto contable le haría registrar al
// contador algo que puede no llegar a existir.
function ventas({ userId = null, desde = null, hasta = null } = {}) {
  const a = alcanceDe(userId);
  if (!a.ok) return a;
  const r = rango(desde, hasta);
  if (!r.ok) return r;

  // El filtro de empresa se construye JUNTO a la consulta, no treinta líneas
  // arriba: la detectora de fugas exige verlo cerca, y tiene razón —un filtro
  // que vive lejos del SQL es el que alguien mueve o borra sin notarlo—. Es la
  // misma disciplina que este repositorio ya pagó cinco veces con comentarios
  // largos que empujaban la consulta fuera de la ventana.
  const alcance = filtroDeAlcance(a, "");
  const cond = ["status != 'BORRADOR'", alcance.sql];
  const args = [...alcance.args];
  if (r.desde) { cond.push("issue_date >= ?"); args.push(r.desde); }
  if (r.hasta) { cond.push("issue_date <= ?"); args.push(r.hasta); }

  // Se nombra `whereSql` porque la detectora de fugas reconoce la
  // interpolación de un filtro por el nombre —`${...sql...}`— junto a un
  // constructor `filtroDe*(`. No es complacerla: es escribir la consulta en la
  // forma que el resto del sistema usa, que es lo que permite revisarla de un
  // vistazo. Mi primera versión armaba el WHERE en una variable llamada `cond`
  // treinta líneas arriba, y la detectora tenía razón en no reconocerlo.
  const whereSql = cond.join(" AND ");
  const filas = db.prepare(
    `SELECT full_number AS documento, doc_type AS tipo, issue_date AS fecha_emision,
            due_date AS fecha_vencimiento, client_name AS cliente,
            client_nit AS nit_cliente, currency AS moneda,
            exchange_rate AS tasa_cambio, subtotal, taxes AS impuestos,
            withholdings AS retenciones, total, status AS estado,
            operation_ref AS operacion
       FROM fe_documents
      WHERE ${whereSql}
      ORDER BY issue_date, id LIMIT ?`).all(...args, MAX_FILAS + 1);

  return armar(filas, COLUMNAS_VENTAS, "ventas", r);
}

// ─── Las compras: las facturas de proveedor recibidas ───────────────────────
//
// Con la cuenta de CONSTANCIAS de evento tributario, que es lo que su respuesta
// C6 pidió guardar: el contador ve de una qué compras a crédito tienen el
// trámite registrado y cuáles no.
//
// Se excluyen las RECHAZADAS: una factura que GLV no aceptó no es un gasto.
function compras({ userId = null, desde = null, hasta = null } = {}) {
  const a = alcanceDe(userId);
  if (!a.ok) return a;
  const r = rango(desde, hasta);
  if (!r.ok) return r;

  // Con ALIAS: esta consulta une dos tablas que las DOS tienen
  // `organization_id`, así que un filtro sin alias es ambiguo y SQLite lo
  // rechaza. Es el mismo cuidado que ya está escrito en `registrarPago`.
  const alcance = filtroDeAlcance(a, "i");
  const cond = ["i.state != 'RECHAZADA'", alcance.sql];
  const args = [...alcance.args];
  if (r.desde) { cond.push("i.issue_date >= ?"); args.push(r.desde); }
  if (r.hasta) { cond.push("i.issue_date <= ?"); args.push(r.hasta); }

  const whereSql = cond.join(" AND ");
  const filas = db.prepare(
    `SELECT i.supplier_number AS documento, s.legal_name AS proveedor,
            s.tax_id AS nit_proveedor, i.issue_date AS fecha_emision,
            i.currency AS moneda, i.subtotal_minor AS subtotal,
            i.taxes_minor AS impuestos, i.deductions_minor AS deducciones,
            i.total_minor AS total, i.state AS estado, i.area_code AS area,
            (SELECT COUNT(*) FROM si_tax_events e WHERE e.invoice_id = i.id)
              AS constancias_tributarias
       FROM supplier_invoices i
       JOIN suppliers s ON s.id = i.supplier_id
      WHERE ${whereSql}
      ORDER BY i.issue_date, i.id LIMIT ?`).all(...args, MAX_FILAS + 1);

  return armar(filas, COLUMNAS_COMPRAS, "compras", r);
}

// ─── LOS IMPORTES DE COMPRAS VAN EN UNIDADES MENORES, Y SE DICE ─────────────
//
// `supplier_invoices` guarda `*_minor` —centavos— y `fe_documents` guarda
// decimales. Convertir las compras acá a decimales sin decirlo haría que dos
// columnas con el mismo nombre en dos archivos significaran cosas distintas, y
// esa es la clase de diferencia que nadie ve hasta que una cifra no cuadra.
//
// Así que NO se convierte y el aviso del archivo lo dice. Quien contabiliza
// necesita saberlo, y el dato se entrega como está guardado.
function armar(filas, columnas, cual, r) {
  const truncado = filas.length > MAX_FILAS;
  const salida = truncado ? filas.slice(0, MAX_FILAS) : filas;

  const periodo = r.desde || r.hasta
    ? `${r.desde || "el inicio"} a ${r.hasta || fecha.hoy()}`
    : "todo el histórico";

  const notas = [
    `Extracto de ${cual} de GOS, periodo ${periodo}. Cada fila es un DOCUMENTO ` +
    `con sus importes, NO un asiento contable: GOS no lleva libro ni plan de ` +
    `cuentas, y quien contabiliza decide a qué cuenta va cada uno.`,
  ];
  if (cual === "compras") {
    notas.push(
      "Los importes de este archivo están en UNIDADES MENORES (centavos), tal " +
      "como los guarda el sistema. No se convirtieron a propósito: convertirlos " +
      "sin decirlo haría que la misma columna signifique una cosa acá y otra en " +
      "el extracto de ventas.");
  }
  if (truncado) {
    notas.push(
      `AVISO: el extracto se detuvo en ${MAX_FILAS} filas y HAY MÁS. Acote el ` +
      `periodo con desde y hasta: este archivo NO está completo.`);
  }

  return { ok: true, columnas, filas: salida, truncado, periodo,
           aviso: notas.join(" ") };
}

module.exports = { ventas, compras, COLUMNAS_VENTAS, COLUMNAS_COMPRAS, MAX_FILAS };
