"use strict";
// La numeración la asigna el PROVEEDOR tecnológico, no GOS.
//
// LO QUE EL DUEÑO ACLARÓ
//
//   «Nosotros no solicitaremos resolución ante la DIAN para facturar. Debes
//    comprender: una cosa es seguir la norma, otra es que no vamos a registrar
//    un programa de facturación. Debemos contratar uno que ya esté licenciado
//    ante la DIAN, por eso la API: así nuestros datos migran a su formato para
//    emitir facturas.»
//
// EN QUÉ ME EQUIVOQUÉ
//
// En el documento de soportes escribí que «la resolución es de GLV, no del
// proveedor», y junté dos cosas distintas: habilitar un SOFTWARE propio ante la
// DIAN —que es lo que GLV no va a hacer, y por eso contrata un proveedor— y la
// resolución de numeración, que es otro trámite. Por juntarlas sonó a que le
// discutía una decisión que ya estaba bien tomada.
//
// LA CONSECUENCIA TÉCNICA, QUE ES LO QUE ESTAS PRUEBAS FIJAN
//
// GOS prepara los datos y el proveedor emite. En ese modo GOS NO asigna
// consecutivos: anota el que el proveedor devuelve. Asignar uno propio crearía
// dos numeraciones paralelas que nadie puede conciliar, y el error aparecería
// en la DIAN y no acá.
//
// La maquinaria de resoluciones NO se arrancó: es un modo. Si una empresa del
// grupo tiene resolución propia vuelve a hacer falta, y el rango del proveedor
// también se agota y vence, así que tener dónde anotarlo permite avisar antes
// de que rechace una factura.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-fe-prov";
// El modo por omisión ya es PROVEEDOR; se fija explícito para que la prueba
// diga qué está midiendo y no dependa de que el valor por omisión no cambie.
process.env.FE_NUMERACION = "PROVEEDOR";

const db = require("../db/database");
const fe = require("../services/einvoicing");

describe("Numeración asignada por el proveedor", () => {

let seq = 0;
function resolucion() {
  // La resolución del PROVEEDOR, anotada para poder avisar cuando su rango se
  // agote o venza. GOS no la usa para asignar.
  return db.prepare(`INSERT INTO fe_resolutions
    (resolution_no, doc_type, prefix, number_from, number_to, current_number,
     valid_from, valid_until, active)
    VALUES (?,'FACTURA_VENTA',?,1,100,0,'2020-01-01','2099-12-31',1)`)
    .run(`PROV-${++seq}`, `PV${seq}`).lastInsertRowid;
}
const venta = (resolutionId, clave) => ({
  resolutionId, clientName: "Frigorífico de prueba", clientNit: "900123456-7",
  issueDate: "2026-06-15", currency: "COP", idempotencyKey: clave,
  lines: [{ description: "Carne bovina congelada", quantity: 1,
            unit_price: 1000000, tax_rate: 19 }],
});

test("el modo por omisión es PROVEEDOR", () => {
  // Si el valor por omisión fuera PROPIA, una instalación nueva empezaría
  // asignando números que el proveedor no reconoce, y el defecto aparecería en
  // la primera factura rechazada por la DIAN.
  assert.equal(fe.NUMERA_EL_PROVEEDOR, true);
  assert.equal(fe.MODO_NUMERACION, "PROVEEDOR");
});

test("GOS se NIEGA a asignar un consecutivo en este modo", () => {
  // Y se niega diciendo qué hacer, no con un error genérico: el mensaje nombra
  // la función correcta y la variable que cambiaría el modo.
  const d = fe.createDocument(venta(resolucion(), "form-niega"));
  const r = fe.numberDocument(d.id);
  assert.equal(r.ok, false);
  assert.equal(r.error, "NUMBERING_IS_PROVIDERS");
  assert.match(r.detail, /recordProviderNumber/);
  assert.match(r.detail, /FE_NUMERACION/);
});

test("negarse NO consume el consecutivo de la resolución", () => {
  // Es la mitad del punto: si al negarse hubiera reservado el número, el modo
  // PROVEEDOR gastaría rangos sin emitir nada.
  const res = resolucion();
  const d = fe.createDocument(venta(res, "form-no-consume"));
  fe.numberDocument(d.id);
  assert.equal(db.prepare("SELECT current_number FROM fe_resolutions WHERE id = ?")
    .get(res).current_number, 0);
});

test("anotar el número del proveedor deja el documento numerado", () => {
  const d = fe.createDocument(venta(resolucion(), "form-anota"));
  const r = fe.recordProviderNumber(d.id, {
    fullNumber: "SETP990001", prefix: "SETP", consecutive: 990001,
    cufe: "a".repeat(96) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.asignado_por, "PROVEEDOR");

  const fila = db.prepare(
    "SELECT status, full_number, prefix, consecutive, cufe FROM fe_documents WHERE id = ?")
    .get(d.id);
  assert.equal(fila.status, "NUMERADO");
  assert.equal(fila.full_number, "SETP990001");
  assert.equal(fila.consecutive, 990001);
  assert.ok(fila.cufe, "el CUFE lo da el proveedor y hay que guardarlo");
});

test("un número vacío deja el documento en BORRADOR", () => {
  // Si pasara como numerado, el documento se volvería invisible para el
  // reintento: no está en borrador, así que nadie lo reenvía, y no tiene
  // número, así que no existe para la DIAN. Se queda en el limbo.
  const d = fe.createDocument(venta(resolucion(), "form-vacio"));
  for (const vacio of [undefined, null, "", "   "]) {
    const r = fe.recordProviderNumber(d.id, { fullNumber: vacio });
    assert.equal(r.ok, false, JSON.stringify(vacio));
    assert.equal(r.error, "PROVIDER_NUMBER_REQUIRED");
  }
  assert.equal(db.prepare("SELECT status FROM fe_documents WHERE id = ?").get(d.id).status,
    "BORRADOR", "tiene que quedar reintentables");
});

test("dos documentos no pueden quedar con el mismo número", () => {
  // No se valida contra ningún rango —el rango es del proveedor y GOS no lo
  // conoce— pero sí contra la repetición: dos documentos con el mismo número
  // es un problema con la DIAN sin importar quién lo asignó.
  const a = fe.createDocument(venta(resolucion(), "form-rep-a"));
  const b = fe.createDocument(venta(resolucion(), "form-rep-b"));
  assert.equal(fe.recordProviderNumber(a.id, { fullNumber: "SETP777" }).ok, true);

  const r = fe.recordProviderNumber(b.id, { fullNumber: "SETP777" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "PROVIDER_NUMBER_DUPLICATED");
  assert.equal(r.other_document_id, a.id, "debe decir con cuál choca");
  assert.equal(db.prepare("SELECT status FROM fe_documents WHERE id = ?").get(b.id).status,
    "BORRADOR");
});

test("no se puede anotar número sobre un documento ya numerado", () => {
  const d = fe.createDocument(venta(resolucion(), "form-ya"));
  assert.equal(fe.recordProviderNumber(d.id, { fullNumber: "SETP888" }).ok, true);
  const r = fe.recordProviderNumber(d.id, { fullNumber: "SETP999" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "NOT_IN_DRAFT");
});

test("anotar el número CONSERVA la clave de idempotencia del formulario", () => {
  // El defecto que `numberDocument` tenía y que se cerró hoy: numerar
  // sobrescribía la clave del formulario y reenviar creaba una segunda factura.
  // El camino nuevo no puede traerlo de vuelta.
  const d = fe.createDocument(venta(resolucion(), "form-conserva-prov"));
  const r = fe.recordProviderNumber(d.id, { fullNumber: "SETP555" });
  assert.equal(r.idempotency_key, "form-conserva-prov");
  assert.equal(db.prepare("SELECT idempotency_key FROM fe_documents WHERE id = ?")
    .get(d.id).idempotency_key, "form-conserva-prov");
});

test("y reenviar el formulario después de anotar sigue deduplicando", () => {
  const res = resolucion();
  const uno = fe.createDocument(venta(res, "form-dedup-prov"));
  fe.recordProviderNumber(uno.id, { fullNumber: "SETP444" });

  const dos = fe.createDocument(venta(res, "form-dedup-prov"));
  assert.equal(dos.deduplicated, true);
  assert.equal(dos.id, uno.id);
  assert.equal(dos.full_number, "SETP444", "devuelve el número que el proveedor dio");
});

test("la maquinaria de numeración propia sigue existiendo y funcionando", () => {
  // No se arrancó: es un modo. Esta prueba comprueba que `reserveNumber`
  // —el motor de la numeración propia— sigue intacto, porque si una empresa
  // del grupo tramita resolución propia vuelve a hacer falta y reconstruirlo
  // costaría más que conservarlo apagado.
  const res = resolucion();
  const r = fe.reserveNumber(res);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.consecutive, 1);
});

test("el rango del proveedor también se agota, y se puede vigilar", () => {
  // La segunda razón de conservar la tabla: el rango y la vigencia del
  // proveedor se acaban igual, y tener dónde anotarlos permite avisar ANTES de
  // que rechace una factura. Un proveedor no avisa que el rango se agota.
  const res = resolucion();
  db.prepare("UPDATE fe_resolutions SET current_number = number_to WHERE id = ?").run(res);
  const salud = fe.resolutionHealth(res);
  // Las claves de la respuesta van en guion bajo —`used_pct`, `days_left`—
  // porque es la convención del resto de la API. Lo adiviné en camello y la
  // prueba me corrigió.
  assert.equal(salud.used_pct, 100, "el rango está consumido al 100 %");
  assert.ok(salud.alerts.some(a => a.level === "CRITICO"),
    `tiene que haber alerta crítica: ${JSON.stringify(salud.alerts)}`);
  assert.match(salud.alerts.find(a => a.level === "CRITICO").message,
    /nueva resolución/i, "y decir qué hacer, no solo que está agotada");
});

test("los días que faltan para vencer no se corren por la hora del día", () => {
  // Antes restaba `new Date()` —ahora, con hora— de la medianoche UTC del
  // vencimiento, así que el número cambiaba según la hora a la que alguien
  // abriera el tablero. Un aviso de "quedan 15 días" que a las 7 de la noche
  // dice 14 hace dudar del tablero entero.
  const F = require("../utils/fechaLocal");
  const dentroDe10 = new Date(Date.parse(`${F.hoy()}T12:00:00Z`) + 10 * 86400000)
    .toISOString().slice(0, 10);
  const res = db.prepare(`INSERT INTO fe_resolutions
    (resolution_no, doc_type, prefix, number_from, number_to, current_number,
     valid_from, valid_until, active)
    VALUES ('DIAS','FACTURA_VENTA','DI',1,100,0,'2020-01-01',?,1)`)
    .run(dentroDe10).lastInsertRowid;
  assert.equal(fe.resolutionHealth(res).days_left, 10);
});

});
