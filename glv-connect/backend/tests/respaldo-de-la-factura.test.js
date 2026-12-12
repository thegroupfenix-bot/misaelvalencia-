"use strict";
// GOS-207 · La factura electrónica sin su XML firmado guardado.
//
// LOS DOS HUECOS QUE CIERRA
//
// `POST /einvoicing/:id/files` existía sin pantalla. El XML firmado **es** la
// factura ante la DIAN —el PDF es la copia legible— así que un documento
// emitido sin su XML guardado tiene la factura allá y el respaldo en ninguna
// parte. El día que la DIAN o el cliente pidan el soporte, no está.
//
// Y el detalle del documento NO decía si estaba guardado, así que tampoco había
// forma de saber a qué facturas les falta. Esta prueba mide las dos cosas: que
// se pueda guardar y que el documento LO DIGA.
//
// `POST /einvoicing/:id/number` también estaba sin pantalla, y su botón quedó
// CONDICIONADO al modo `PROPIA` a propósito: con la numeración en PROVEEDOR
// —que es el modo que el dueño eligió— el servidor se niega a numerar, así que
// un botón visible siempre sería un botón que contesta «acá no se numera». Acá
// se comprueba ese rechazo, que es lo que justifica la condición.
//
// LO QUE NO SE DEVUELVE, Y ES A PROPÓSITO: el detalle no trae el XML. Son
// cientos de kilobytes por documento. Trae si está, su huella y cuándo, que es
// lo que se mira y lo que se le responde a quien pregunte si la factura está
// respaldada.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-respaldo-factura";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("respaldo_jefe", "SUPER_ADMIN");

// Un documento de factura. Se crea por la ruta real para que traiga su huella y
// su empresa como las trae cualquiera.
let n = 0;
async function documento() {
  const t = { token: JEFE.token };
  const r = await call("POST", "/einvoicing", { ...t, body: {
    docType: "FACTURA_VENTA", clientName: `Cliente ${++n}`,
    clientNit: "900123456-1", currency: "COP",
    // `issueDate` es obligatorio y lo leí del rechazo del servidor. Sexto
    // nombre o requisito que escribo de memoria hoy; las seis veces el servidor
    // tenía razón.
    issueDate: "2026-12-10",
    // Las líneas van en `snake_case` —`unit_price`, `tax_rate`— porque el
    // servicio las lee así para guardarlas. Séptimo nombre de memoria: escribí
    // `unitPrice` y la base reventó con «NOT NULL constraint failed».
    lines: [{ description: "Servicio de agenciamiento", quantity: 1,
              unit_price: 1_000_000, tax_rate: 19 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id;
}

describe("El respaldo de la factura electrónica", () => {

test("un documento sin XML lo DICE, y guardar el respaldo deja su huella", async () => {
  const t = { token: JEFE.token };
  const id = await documento();

  const antes = await call("GET", `/einvoicing/${id}`, t);
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  assert.equal(antes.body.archivos, null);
  assert.equal(antes.body.sin_xml, true,
    "el detalle tiene que DECIR que no hay respaldo: sin eso no hay forma de " +
    "saber a qué facturas les falta, y el hueco no se ve desde ninguna parte");

  const xml = '<?xml version="1.0"?><Invoice><ID>SETP990000001</ID></Invoice>';
  const g = await call("POST", `/einvoicing/${id}/files`,
    { ...t, body: { xmlSigned: xml, pdfRef: "s3://facturas/SETP990000001.pdf",
                    appResponse: "<ApplicationResponse>00</ApplicationResponse>" } });
  assert.equal(g.status, 200, JSON.stringify(g.body));

  const despues = await call("GET", `/einvoicing/${id}`, t);
  assert.equal(despues.body.sin_xml, false);
  assert.equal(despues.body.archivos.xml_sha256, g.body.xml_sha256,
    "la huella que devolvió el guardado y la que muestra el detalle tienen que " +
    "ser la MISMA: dos sitios que calculan lo mismo por separado se " +
    "desincronizan, y la huella es lo único que prueba que el XML no cambió");
  assert.equal(despues.body.archivos.pdf_ref, "s3://facturas/SETP990000001.pdf");
  assert.equal(despues.body.archivos.tiene_respuesta, 1,
    "con la respuesta de la DIAN guardada, porque es el acuse");
  assert.equal(despues.body.archivos.xml_bytes, Buffer.byteLength(xml),
    "y el tamaño, para que se note si alguien guardó un XML vacío");

  // El XML NO viaja en el detalle: son cientos de kilobytes por documento.
  assert.equal(despues.body.archivos.xml_signed, undefined,
    "el detalle no trae el XML: lo que se muestra es que está y su huella");
});

test("el XML es obligatorio: el PDF solo no respalda nada", async () => {
  const t = { token: JEFE.token };
  const id = await documento();

  const r = await call("POST", `/einvoicing/${id}/files`,
    { ...t, body: { pdfRef: "s3://facturas/solo-el-pdf.pdf" } });
  assert.equal(r.body.error, "XML_REQUIRED",
    "el PDF es la copia legible; la factura ante la DIAN es el XML firmado. " +
    "Guardar solo el PDF dejaría el documento pareciendo respaldado: " +
    JSON.stringify(r.body));

  const d = await call("GET", `/einvoicing/${id}`, t);
  assert.equal(d.body.sin_xml, true, "y sigue diciendo que no hay respaldo");
});

test("la huella cambia si el XML cambia, que es para lo que existe", async () => {
  const t = { token: JEFE.token };
  const id = await documento();

  const uno = await call("POST", `/einvoicing/${id}/files`,
    { ...t, body: { xmlSigned: "<Invoice><ID>A</ID></Invoice>" } });
  const dos = await call("POST", `/einvoicing/${id}/files`,
    { ...t, body: { xmlSigned: "<Invoice><ID>B</ID></Invoice>" } });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));
  assert.equal(dos.status, 200, JSON.stringify(dos.body));
  assert.notEqual(uno.body.xml_sha256, dos.body.xml_sha256,
    "dos XML distintos no pueden tener la misma huella, o la huella no " +
    "demuestra nada");

  const d = await call("GET", `/einvoicing/${id}`, t);
  assert.equal(d.body.archivos.xml_sha256, dos.body.xml_sha256,
    "y queda la del último: guardar REEMPLAZA, y la pantalla lo advierte " +
    "antes de que alguien lo haga sin saberlo");
});

test("con la numeración en PROVEEDOR el sistema se NIEGA a numerar, y eso es " +
     "lo que justifica que el botón no se ofrezca", async () => {
  const t = { token: JEFE.token };
  const id = await documento();

  const r = await call("POST", `/einvoicing/${id}/number`, t);
  assert.notEqual(r.status, 200,
    "el modo por omisión es PROVEEDOR porque el dueño contrató un proveedor " +
    "licenciado ante la DIAN: GOS no numera, registra. Si esto respondiera " +
    "200, el botón condicionado de la pantalla estaría escondiendo algo que " +
    "sí funciona: " + JSON.stringify(r.body));
  assert.match(JSON.stringify(r.body), /PROPIA|PROVEEDOR|NUMERACION/i,
    "y el rechazo nombra el modo, para que quien lo lea sepa qué cambiar: " +
    JSON.stringify(r.body));
});

test("una factura de otra empresa no acepta respaldo ni lo muestra", async () => {
  const t = { token: JEFE.token };
  const mia = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(mia);
  if (!otra) return; // una sola empresa sembrada: nada que cruzar

  const ajena = db.prepare(`INSERT INTO fe_documents
      (doc_type, status, client_name, issue_date, currency, total,
       organization_id)
    VALUES ('FACTURA_VENTA','BORRADOR','Cliente ajeno','2026-12-10','COP', 100, ?)`)
    .run(otra.id).lastInsertRowid;

  const g = await call("POST", `/einvoicing/${ajena}/files`,
    { ...t, body: { xmlSigned: "<Invoice/>" } });
  assert.notEqual(g.status, 200,
    "guardarle el respaldo a la factura de otra empresa es escribir en su " +
    "expediente: " + JSON.stringify(g.body));

  const v = await call("GET", `/einvoicing/${ajena}`, t);
  assert.equal(v.status, 404, JSON.stringify(v.body));
});

});
