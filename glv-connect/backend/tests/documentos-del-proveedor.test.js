"use strict";
// GOS-215 · El expediente del proveedor mostraba documentos que nadie podía subir.
//
// EL DEFECTO
//
// `supplier_documents` tenía tabla con todo —tipo, nombre del archivo, URL,
// VIGENCIA, estado y motivo de anulación— y **nadie la escribía**. Y el detalle
// del proveedor ya consultaba esa tabla, así que el apartado de documentos del
// expediente salía **siempre vacío**: el alta de proveedores existe y sus
// documentos no se podían guardar.
//
// Es la señal de GOS-211 otra vez: una pantalla que muestra un apartado que
// nada puede llenar.
//
// LO QUE NO DECIDO YO
//
// El catálogo de tipos exigidos está preguntado **desde que la tabla se creó**,
// y está escrito en el esquema: «el dueño nombró la factura; lo normal es además
// certificado bancario, RUT, cámara de comercio, póliza y hoja de vida. NO los
// doy por supuestos». Así que el tipo entra libre y la pantalla ofrece los
// corrientes como sugerencia.
//
// Y un documento vencido **avisa, no bloquea**: el dueño dijo de la ORDEN DE
// SERVICIO «si está vencida no la procesarán», pero eso es su propio documento;
// que una póliza vencida del proveedor impida pagarle es otra decisión y es
// suya. Pregunta 24.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-docs-proveedor";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const fecha = require("../utils/fechaLocal");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("docs_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;
async function proveedor() {
  const r = await call("POST", "/suppliers", { ...T(), body: {
    legal_name: `Proveedor ${++n} S.A.S.`, tax_id: `900${100000 + n}-1`,
    // RECURRENTE o MENOR, que son los dos tipos que el dueño definió —contrato
    // de más de un mes y más de 500.000, o compra menor—. Escribí «SERVICIOS»
    // de memoria y el servidor me corrigió nombrando los válidos.
    supplier_kind: "RECURRENTE", email: `prov${n}@ejemplo.test` } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}

// Un día relativo al día de la OPERACIÓN, no al del servidor: es con el que el
// sistema compara la vigencia.
function dia(desplazamiento) {
  const base = new Date(`${fecha.hoy()}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + desplazamiento);
  return base.toISOString().slice(0, 10);
}

describe("Los documentos del proveedor", () => {

test("el expediente arranca sin documentos, y eso es lo que se veía siempre", async () => {
  const id = await proveedor();
  const d = await call("GET", `/suppliers/${id}`, T());
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.deepEqual(d.body.documentos, [],
    "la consulta ya existía y la lista salía siempre vacía: nada escribía la " +
    "tabla, así que el apartado del expediente no se podía llenar");
});

test("un documento se guarda con su tipo, su archivo y su vigencia", async () => {
  const id = await proveedor();

  const r = await call("POST", `/suppliers/${id}/documents`, { ...T(), body: {
    document_type: "rut", file_name: "RUT-900123.pdf",
    valid_until: dia(365), url: "s3://proveedores/rut-900123.pdf",
    mime_type: "application/pdf", file_size: 48210 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.document_type, "RUT",
    "el tipo se guarda en mayúsculas, para que «rut» y «RUT» no sean dos tipos");
  assert.equal(r.body.vencido, false);
  assert.ok(!r.body.aviso, "un documento vigente no avisa nada");

  const d = await call("GET", `/suppliers/${id}`, T());
  const doc = d.body.documentos[0];
  assert.equal(doc.document_type, "RUT");
  assert.equal(doc.file_name, "RUT-900123.pdf");
  assert.equal(doc.vencido, false);
  assert.equal(doc.url, "s3://proveedores/rut-900123.pdf",
    "y la URL viaja, que es con lo que alguien lo abre");

  // Y queda en la historia del expediente, que es lo que sostiene un cruce de
  // cuentas.
  assert.ok(d.body.eventos.some(e => e.event_kind === "DOCUMENTO_CARGADO"),
    "el expediente registra que se cargó: " +
    JSON.stringify(d.body.eventos.map(e => e.event_kind)));
});

test("un documento vencido se CARGA y se marca, no se rechaza", async () => {
  const id = await proveedor();

  const r = await call("POST", `/suppliers/${id}/documents`, { ...T(), body: {
    document_type: "POLIZA", file_name: "poliza-2025.pdf",
    valid_until: dia(-30) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.vencido, true);
  assert.match(String(r.body.aviso), /vencido/i,
    "subir el que había mientras llega el nuevo es un caso real: rechazarlo " +
    "dejaría el expediente SIN el documento que sí existe. Se dice: " +
    JSON.stringify(r.body));

  const d = await call("GET", `/suppliers/${id}`, T());
  assert.equal(d.body.documentos[0].vencido, true,
    "y el expediente lo muestra vencido, que es lo que alguien tiene que ver " +
    "antes de pagarle");
});

test("sin fecha de vigencia no se dice vencido NI vigente", async () => {
  const id = await proveedor();

  const r = await call("POST", `/suppliers/${id}/documents`, { ...T(), body: {
    document_type: "CAMARA_DE_COMERCIO", file_name: "camara.pdf" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.vencido, null,
    "un documento SIN vencimiento declarado no es uno que no vence: son dos " +
    "cosas distintas, y confundirlas es lo que hace que nadie pida la fecha");

  const d = await call("GET", `/suppliers/${id}`, T());
  assert.equal(d.body.documentos[0].vencido, null);
});

test("el tipo y el archivo son obligatorios, y una fecha imposible no entra", async () => {
  const id = await proveedor();

  const sinTipo = await call("POST", `/suppliers/${id}/documents`,
    { ...T(), body: { file_name: "algo.pdf" } });
  assert.equal(sinTipo.body.error, "TIPO_REQUERIDO",
    "sin tipo el documento no se puede pedir ni exigir: queda como un archivo " +
    "suelto en el expediente");

  const sinArchivo = await call("POST", `/suppliers/${id}/documents`,
    { ...T(), body: { document_type: "RUT" } });
  assert.equal(sinArchivo.body.error, "ARCHIVO_REQUERIDO");

  const fechaMala = await call("POST", `/suppliers/${id}/documents`,
    { ...T(), body: { document_type: "RUT", file_name: "x.pdf",
                      valid_until: "2026-13-45" } });
  assert.notEqual(fechaMala.status, 200,
    "un «2026-13-45» guardado haría que la comparación de vencimiento dijera " +
    "cualquier cosa: " + JSON.stringify(fechaMala.body));

  const d = await call("GET", `/suppliers/${id}`, T());
  assert.deepEqual(d.body.documentos, [],
    "y ninguno de los tres rechazos dejó fila");
});

test("un documento no se borra: se anula con motivo y sale del expediente activo", async () => {
  const id = await proveedor();
  const r = await call("POST", `/suppliers/${id}/documents`, { ...T(), body: {
    document_type: "CERTIFICACION_BANCARIA", file_name: "banco.pdf" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const sinMotivo = await call("PATCH", `/suppliers/documents/${r.body.id}/anular`,
    { ...T(), body: {} });
  assert.equal(sinMotivo.body.error, "MOTIVO_REQUERIDO",
    "un documento que desaparece sin motivo deja sin explicar los pagos que " +
    "se hicieron con él de soporte");

  const con = await call("PATCH", `/suppliers/documents/${r.body.id}/anular`,
    { ...T(), body: { reason: "Cuenta bancaria cambiada" } });
  assert.equal(con.status, 200, JSON.stringify(con.body));

  const fila = db.prepare(
    "SELECT status, void_reason FROM supplier_documents WHERE id = ?").get(r.body.id);
  assert.equal(fila.status, "VOID",
    "NO se borra: el soporte queda con su motivo, que es lo que se le muestra " +
    "a quien revise");
  assert.match(fila.void_reason, /bancaria/i);

  const d = await call("GET", `/suppliers/${id}`, T());
  assert.deepEqual(d.body.documentos, [],
    "y sale del expediente ACTIVO, que es el que se mira para pagar");

  const dos = await call("PATCH", `/suppliers/documents/${r.body.id}/anular`,
    { ...T(), body: { reason: "Otra vez" } });
  assert.equal(dos.body.error, "YA_ANULADO");
});

test("al proveedor de otra empresa no se le cargan ni se le anulan documentos", async () => {
  const mia = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(mia);
  if (!otra) return; // una sola empresa sembrada

  const ajeno = db.prepare(`INSERT INTO suppliers
      (supplier_code, legal_name, tax_id, supplier_kind, activation,
       organization_id)
    VALUES (?,?,?, 'RECURRENTE', 'ACTIVO', ?)`)
    .run(`PRV-AJENO-${++n}`, "Proveedor ajeno", `800${n}-1`, otra.id)
    .lastInsertRowid;

  const carga = await call("POST", `/suppliers/${ajeno}/documents`,
    { ...T(), body: { document_type: "RUT", file_name: "ajeno.pdf" } });
  assert.equal(carga.status, 404,
    "cargarle un documento al proveedor de otra empresa es escribir en su " +
    "expediente: " + JSON.stringify(carga.body));

  // Y un documento suyo, sembrado directo, tampoco se anula desde acá.
  const docAjeno = db.prepare(`INSERT INTO supplier_documents
      (supplier_id, document_type, file_name, status)
    VALUES (?, 'RUT', 'ajeno.pdf', 'ACTIVE')`).run(ajeno).lastInsertRowid;
  const anular = await call("PATCH", `/suppliers/documents/${docAjeno}/anular`,
    { ...T(), body: { reason: "Desde otra empresa" } });
  assert.equal(anular.status, 404, JSON.stringify(anular.body));
  assert.equal(db.prepare("SELECT status FROM supplier_documents WHERE id = ?")
    .get(docAjeno).status, "ACTIVE", "y no se tocó");
});

});
