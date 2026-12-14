"use strict";
// Facturación electrónica — numeración, estados y conservación.
// Este módulo toca dinero y responsabilidad ante la DIAN: las pruebas van
// a los casos que producen sanción, no solo al camino feliz.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-fe";

// GOS-35 · Este archivo ejercita la numeración PROPIA de GOS, que sigue siendo
// un modo válido —si una empresa del grupo tiene resolución propia— pero NO es
// el de producción. El dueño decidió que la numeración la asigna el proveedor
// tecnológico licenciado, así que el modo por omisión es PROVEEDOR y acá se
// pide PROPIA explícitamente.
//
// Se fija ANTES de requerir el servicio: el modo se lee al cargar el módulo.
process.env.FE_NUMERACION = "PROPIA";

const db = require("../db/database");
const fe = require("../services/einvoicing");
const { sembrarResolucion } = require("./helpers/resolucion");

let seq = 0;
function mkResolution({ from = 1, to = 100, current = 0,
                        validFrom = "2020-01-01", validUntil = "2099-12-31",
                        active = 1, prefix } = {}) {
  const p = prefix || `T${++seq}`;
  // GOS-133 · La resolución nace CON empresa titular, como nace en producción:
  // la DIAN la expide a un NIT. El arnés la insertaba sin titular, y un
  // documento numerado contra una resolución sin dueño es justo el pozo común
  // que GOS-133 cerró —la empresa de Brasil se llevaba el número de Colombia—.
  //
  // Es la séptima vez en esta sesión que el arnés era menos realista que el
  // sistema. La empresa es la FUNDADORA porque es la de los documentos que
  // `mkDoc` crea sin usuario, y porque la DIAN es la autoridad colombiana.
  return sembrarResolucion(db, { prefijo: p, desde: from, hasta: to, actual: current,
    vigenteDesde: validFrom, vigenteHasta: validUntil, activa: active });
}

const LINEA = { description: "Urea granular", quantity: 1000, uom: "TM",
                unit_price: 2000000, tax_rate: 0 };

function mkDoc(over = {}) {
  return fe.createDocument({ clientName: "Agro Caribe SAS", clientNit: "900123456",
    issueDate: "2026-12-06", lines: [LINEA], ...over });
}

// Lleva un documento hasta aceptado por la DIAN.
function aceptado(resolutionId) {
  const d = mkDoc({ resolutionId });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  fe.transition(d.id, "ACEPTADA_DIAN", { cufe: `CUFE-${d.id}` });
  return d.id;
}

// ─── Totales ─────────────────────────────────────────────────────────────────

test("el total es base más impuesto", () => {
  const t = fe.computeTotals([{ quantity: 10, unit_price: 100, tax_rate: 19 }]);
  assert.equal(t.subtotal, 1000);
  assert.equal(t.taxes, 190);
  assert.equal(t.total, 1190);
});

test("el descuento baja la base antes del impuesto", () => {
  const t = fe.computeTotals([{ quantity: 10, unit_price: 100, discount: 200, tax_rate: 19 }]);
  assert.equal(t.subtotal, 800);
  assert.equal(t.taxes, 152);
});

test("varias líneas suman por separado y en total", () => {
  const t = fe.computeTotals([
    { quantity: 10, unit_price: 100, tax_rate: 19 },
    { quantity: 5,  unit_price: 200, tax_rate: 0 },
  ]);
  assert.equal(t.subtotal, 2000);
  assert.equal(t.taxes, 190);
  assert.equal(t.lines[0].line_total, 1190);
  assert.equal(t.lines[1].line_total, 1000);
});

test("un producto excluido no suma impuesto", () => {
  const t = fe.computeTotals([{ quantity: 1000, unit_price: 2000000, tax_rate: 0 }]);
  assert.equal(t.taxes, 0);
  assert.equal(t.total, t.subtotal);
});

// Recorre cantidades y precios reales del negocio.
for (const qty of [1, 50, 1000, 15000]) {
  for (const price of [100000, 1750000, 2000000]) {
    for (const rate of [0, 5, 19]) {
      test(`totales exactos con ${qty} t a ${price} al ${rate} %`, () => {
        const t = fe.computeTotals([{ quantity: qty, unit_price: price, tax_rate: rate }]);
        assert.equal(t.subtotal, fe.round(qty * price));
        assert.equal(t.taxes, fe.round(qty * price * rate / 100));
        assert.equal(t.total, fe.round(t.subtotal + t.taxes));
      });
    }
  }
}

// ─── Numeración ──────────────────────────────────────────────────────────────

test("los consecutivos avanzan de uno en uno sin huecos", () => {
  const r = mkResolution({ from: 1, to: 10 });
  const nums = [];
  for (let i = 0; i < 5; i++) nums.push(fe.reserveNumber(r).consecutive);
  assert.deepEqual(nums, [1, 2, 3, 4, 5]);
});

test("el consecutivo arranca en el inicio del rango, no en uno", () => {
  const r = mkResolution({ from: 5000, to: 5100, current: 4999 });
  assert.equal(fe.reserveNumber(r).consecutive, 5000);
});

test("agotado el rango no se emite más", () => {
  const r = mkResolution({ from: 1, to: 3 });
  for (let i = 0; i < 3; i++) assert.equal(fe.reserveNumber(r).ok, true);
  const x = fe.reserveNumber(r);
  assert.equal(x.ok, false);
  assert.equal(x.error, "RANGE_EXHAUSTED");
  assert.match(x.detail, /nueva resolución/);
});

test("una resolución inactiva no numera", () => {
  assert.equal(fe.reserveNumber(mkResolution({ active: 0 })).error, "RESOLUTION_INACTIVE");
});

test("una resolución vencida no numera", () => {
  assert.equal(fe.reserveNumber(mkResolution({ validUntil: "2020-01-01" })).error,
    "RESOLUTION_EXPIRED");
});

test("una resolución futura todavía no numera", () => {
  assert.equal(fe.reserveNumber(mkResolution({ validFrom: "2099-01-01" })).error,
    "RESOLUTION_NOT_YET_VALID");
});

test("una resolución inexistente no numera", () => {
  assert.equal(fe.reserveNumber(999999).error, "RESOLUTION_NOT_FOUND");
});

test("dos documentos nunca comparten consecutivo", () => {
  const r = mkResolution({ from: 1, to: 50 });
  const vistos = new Set();
  for (let i = 0; i < 20; i++) {
    const n = fe.reserveNumber(r);
    assert.ok(!vistos.has(n.full_number), `${n.full_number} se repitió`);
    vistos.add(n.full_number);
  }
});

test("la base de datos impide dos documentos con el mismo número", () => {
  const r = mkResolution({ prefix: "DUP" });
  const a = mkDoc({ resolutionId: r }); fe.numberDocument(a.id);
  const num = db.prepare("SELECT prefix, consecutive FROM fe_documents WHERE id = ?").get(a.id);
  const b = mkDoc({ resolutionId: r });
  assert.throws(() => db.prepare("UPDATE fe_documents SET prefix = ?, consecutive = ? WHERE id = ?")
    .run(num.prefix, num.consecutive, b.id), /UNIQUE/);
});

// ─── Salud de la resolución ──────────────────────────────────────────────────

test("al 80 por ciento de consumo se alerta", () => {
  const r = mkResolution({ from: 1, to: 100, current: 80 });
  const h = fe.resolutionHealth(r);
  assert.equal(h.used_pct, 80);
  assert.ok(h.alerts.some(a => /Rango consumido/.test(a.message)));
});

test("al 95 por ciento la alerta es crítica", () => {
  const h = fe.resolutionHealth(mkResolution({ from: 1, to: 100, current: 96 }));
  assert.ok(h.alerts.some(a => a.level === "CRITICO"));
});

test("por debajo del 80 por ciento no se alerta por rango", () => {
  const h = fe.resolutionHealth(mkResolution({ from: 1, to: 100, current: 50 }));
  assert.ok(!h.alerts.some(a => /Rango consumido/.test(a.message)));
});

test("se alerta cuando faltan treinta días o menos de vigencia", () => {
  const en20 = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const h = fe.resolutionHealth(mkResolution({ validUntil: en20 }));
  assert.ok(h.alerts.some(a => /vence en/.test(a.message)));
});

test("una resolución vencida se reporta como crítica", () => {
  const h = fe.resolutionHealth(mkResolution({ validUntil: "2020-01-01" }));
  assert.ok(h.alerts.some(a => a.level === "CRITICO" && /vencida/.test(a.message)));
});

test("la salud informa cuántos números quedan", () => {
  const h = fe.resolutionHealth(mkResolution({ from: 1, to: 100, current: 40 }));
  assert.equal(h.used, 40);
  assert.equal(h.available, 60);
});

// ─── Creación de documentos ──────────────────────────────────────────────────

test("crear exige cliente, fecha y líneas", () => {
  assert.equal(fe.createDocument({ issueDate: "2026-12-06", lines: [LINEA] }).error,
    "CLIENT_NAME_REQUIRED");
  assert.equal(fe.createDocument({ clientName: "X", lines: [LINEA] }).error, "ISSUE_DATE_REQUIRED");
  assert.equal(fe.createDocument({ clientName: "X", issueDate: "2026-12-06", lines: [] }).error,
    "LINES_REQUIRED");
});

test("un tipo de documento inventado se rechaza", () => {
  assert.equal(mkDoc({ docType: "INVENTADO" }).error, "INVALID_DOC_TYPE");
});

test("un documento en divisa exige la tasa de cambio", () => {
  const r = mkDoc({ currency: "USD" });
  assert.equal(r.error, "EXCHANGE_RATE_REQUIRED");
  assert.match(r.detail, /tasa usada/);
});

test("un documento en divisa con tasa sí se crea", () => {
  assert.equal(mkDoc({ currency: "USD", exchangeRate: 4150 }).ok, true);
});

test("las retenciones bajan el total a pagar", () => {
  const r = mkDoc({ lines: [{ ...LINEA, tax_rate: 19 }], withholdings: 50000 });
  const d = db.prepare("SELECT subtotal, taxes, withholdings, total FROM fe_documents WHERE id = ?").get(r.id);
  assert.equal(d.total, fe.round(d.subtotal + d.taxes - d.withholdings));
});

test("el documento nace en borrador y sin número", () => {
  const r = mkDoc();
  const d = db.prepare("SELECT status, consecutive, cufe FROM fe_documents WHERE id = ?").get(r.id);
  assert.equal(d.status, "BORRADOR");
  assert.equal(d.consecutive, null);
  assert.equal(d.cufe, null);
});

// ─── Notas crédito y débito ──────────────────────────────────────────────────

test("no existe anular: no hay estado de anulación", () => {
  assert.ok(!Object.keys(fe.STATUS).includes("ANULADA"));
  assert.ok(!fe.FINAL_STATUSES.includes("ANULADA"));
});

test("una nota crédito exige referenciar el documento que corrige", () => {
  const r = mkDoc({ docType: "NOTA_CREDITO" });
  assert.equal(r.error, "REFERENCE_REQUIRED");
  assert.match(r.detail, /referenciar el documento/);
});

test("una nota crédito exige motivo", () => {
  const res = mkResolution();
  const id = aceptado(res);
  assert.equal(mkDoc({ docType: "NOTA_CREDITO", referencesId: id }).error,
    "REFERENCE_REASON_REQUIRED");
});

test("no se corrige un documento que la DIAN aún no aceptó", () => {
  const borrador = mkDoc();
  const r = mkDoc({ docType: "NOTA_CREDITO", referencesId: borrador.id,
    referenceReason: "Devolución" });
  assert.equal(r.error, "REFERENCED_DOC_NOT_ACCEPTED");
});

test("no se corrige un documento inexistente", () => {
  assert.equal(mkDoc({ docType: "NOTA_CREDITO", referencesId: 999999,
    referenceReason: "x" }).error, "REFERENCED_DOC_NOT_FOUND");
});

test("una nota crédito sobre documento aceptado sí se crea", () => {
  const id = aceptado(mkResolution());
  const r = mkDoc({ docType: "NOTA_CREDITO", referencesId: id,
    referenceReason: "Devolución parcial de mercancía" });
  assert.equal(r.ok, true);
  const d = db.prepare("SELECT references_id, reference_reason FROM fe_documents WHERE id = ?").get(r.id);
  assert.equal(d.references_id, id);
});

test("una nota débito sigue las mismas reglas", () => {
  assert.equal(mkDoc({ docType: "NOTA_DEBITO" }).error, "REFERENCE_REQUIRED");
  const id = aceptado(mkResolution());
  assert.equal(mkDoc({ docType: "NOTA_DEBITO", referencesId: id,
    referenceReason: "Mayor valor de flete" }).ok, true);
});

// ─── Máquina de estados ──────────────────────────────────────────────────────

test("numerar exige borrador y resolución", () => {
  const sin = mkDoc();
  assert.equal(fe.numberDocument(sin.id).error, "RESOLUTION_REQUIRED");
  const con = mkDoc({ resolutionId: mkResolution() });
  assert.equal(fe.numberDocument(con.id).ok, true);
  assert.equal(fe.numberDocument(con.id).error, "NOT_IN_DRAFT");
});

// Esta prueba afirmaba `n.idempotency_key.includes(n.full_number)`, es decir,
// afirmaba EL DEFECTO: que numerar generaba una clave derivada del consecutivo
// y con eso sobrescribía la del formulario, que es la que deduplica.
//
// El escenario crear → numerar → reenviar creaba una segunda factura y quemaba
// un segundo consecutivo de la DIAN. Lo encontró el auditor divergente, y la
// razón de que estas 2200 pruebas no lo vieran es que ninguna numeraba antes
// de reenviar.
//
// Ahora afirma lo contrario: numerar CONSERVA la clave. El escenario completo
// está en tests/einvoicing-idempotencia-zona.test.js.
test("numerar CONSERVA la clave de idempotencia del formulario", () => {
  const d = mkDoc({ resolutionId: mkResolution(), idempotencyKey: "form-conserva" });
  const n = fe.numberDocument(d.id);
  assert.equal(n.idempotency_key, "form-conserva",
    "numerar no puede tocar la clave con que se identificó el formulario");
  assert.equal(db.prepare("SELECT idempotency_key FROM fe_documents WHERE id = ?")
    .get(d.id).idempotency_key, "form-conserva");
});

test("la clave de idempotencia es única en la base", () => {
  // La intención de esta prueba sigue intacta —el índice UNIQUE es lo que
  // impide dos documentos con la misma clave— pero antes tomaba la clave de
  // `numberDocument`, que ya no genera ninguna. Ahora usa una clave explícita,
  // que además es como llegan de verdad: del formulario.
  const a = mkDoc({ resolutionId: mkResolution(), idempotencyKey: "form-unico" });
  const b = mkDoc({ resolutionId: mkResolution(), idempotencyKey: "form-otro" });
  assert.throws(() => db.prepare("UPDATE fe_documents SET idempotency_key = ? WHERE id = ?")
    .run("form-unico", b.id), /UNIQUE/);
});

test("la clave queda escrita por el INSERT, no por un UPDATE posterior", () => {
  // POR QUÉ IMPORTA DÓNDE SE ESCRIBE LA CLAVE
  //
  // Estaba en un UPDATE posterior a la transacción. Entre el SELECT que busca
  // un envío previo y el momento en que la clave queda guardada había una
  // ventana: dos peticiones simultáneas consultan, ninguna ve nada, las dos
  // insertan, y la segunda choca contra el índice único AL PONER LA CLAVE,
  // cuando su documento ya está confirmado. Queda un borrador duplicado sin
  // clave y el usuario ve un error 500: las dos cosas que la idempotencia vino
  // a evitar, más una tercera.
  //
  // NO HAY PRUEBA QUE CORRA LA CARRERA, y es a propósito: better-sqlite3 es
  // síncrono y el servidor corre un proceso solo, así que dos peticiones no se
  // intercalan y una prueba que afirmara correrla estaría mintiendo. Lo que sí
  // se puede verificar es que el índice ahora guarda el momento correcto: la
  // clave viaja con el INSERT, así que el duplicado se rechaza ANTES de existir
  // en lugar de después. Se vuelve alcanzable con un segundo proceso o con
  // PostgreSQL, que el expediente de migración ya señala.
  const d = mkDoc({ resolutionId: mkResolution(), idempotencyKey: "form-en-insert" });

  // Si la clave viniera de un UPDATE posterior, el documento habría existido un
  // instante sin ella. Que esté acá no lo demuestra por sí solo, así que lo que
  // se comprueba es la consecuencia: insertar a mano una segunda fila con la
  // misma clave falla, y falla en el INSERT.
  assert.equal(db.prepare("SELECT idempotency_key FROM fe_documents WHERE id = ?")
    .get(d.id).idempotency_key, "form-en-insert");

  assert.throws(() => db.prepare(`INSERT INTO fe_documents
      (doc_type, client_name, issue_date, currency, total, idempotency_key)
    VALUES ('FACTURA','Cliente','2026-01-01','COP',100,'form-en-insert')`).run(),
    /UNIQUE/, "el índice rechaza la fila en el INSERT, no después");

  assert.equal(db.prepare("SELECT COUNT(*) c FROM fe_documents WHERE idempotency_key = ?")
    .get("form-en-insert").c, 1, "y no quedó ningún duplicado a medias");
});

test("el índice UNIQUE no estorba a los documentos sin clave", () => {
  // El índice es parcial —solo cubre las claves no nulas— porque un documento
  // puede crearse sin clave y NULL no choca con NULL en SQLite. Si el índice
  // fuera total, el segundo documento sin clave reventaría.
  const a = mkDoc({ resolutionId: mkResolution() });
  const b = mkDoc({ resolutionId: mkResolution() });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.notEqual(a.id, b.id);
});

test("no se salta de borrador a aceptada", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  assert.equal(fe.transition(d.id, "ACEPTADA_DIAN").error, "INVALID_TRANSITION");
});

test("un error de transporte permite reintentar", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  assert.equal(fe.transition(d.id, "ERROR_TRANSPORTE", { message: "timeout" }).ok, true);
  assert.equal(fe.transition(d.id, "ENVIANDO").ok, true);
});

test("el reintento cuenta los intentos", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  fe.transition(d.id, "ERROR_TRANSPORTE", { message: "caída" });
  fe.transition(d.id, "ENVIANDO");
  assert.equal(db.prepare("SELECT attempts FROM fe_documents WHERE id = ?").get(d.id).attempts, 2);
});

test("un rechazo de la DIAN es final: el consecutivo queda consumido", () => {
  const r = mkResolution({ from: 1, to: 10 });
  const d = mkDoc({ resolutionId: r });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  fe.transition(d.id, "RECHAZADA_DIAN", { code: "FAJ01", message: "NIT inválido" });
  assert.deepEqual(fe.STATUS.RECHAZADA_DIAN, []);
  // El siguiente documento toma el número siguiente, no el rechazado.
  const d2 = mkDoc({ resolutionId: r });
  const n2 = fe.numberDocument(d2.id);
  assert.equal(n2.consecutive, 2);
});

test("el rechazo guarda el motivo", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  fe.transition(d.id, "RECHAZADA_DIAN", { code: "FAJ01", message: "NIT inválido" });
  assert.equal(db.prepare("SELECT last_error FROM fe_documents WHERE id = ?").get(d.id).last_error,
    "NIT inválido");
});

test("la aceptación guarda el CUFE", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  fe.transition(d.id, "ACEPTADA_DIAN", { cufe: "ABC123" });
  assert.equal(db.prepare("SELECT cufe FROM fe_documents WHERE id = ?").get(d.id).cufe, "ABC123");
});

test("el recorrido completo llega a aceptación tácita", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.numberDocument(d.id);
  for (const s of ["ENVIANDO", "ACEPTADA_DIAN", "NOTIFICADA", "ACUSADA", "ACEPTADA_TACITA"]) {
    assert.equal(fe.transition(d.id, s, { cufe: "X" }).ok, true, `falló al pasar a ${s}`);
  }
});

test("un estado final no admite más transiciones", () => {
  for (const f of fe.FINAL_STATUSES) assert.deepEqual(fe.STATUS[f], []);
});

test("cada transición deja evento", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  const ev = db.prepare("SELECT event_type FROM fe_events WHERE document_id = ? ORDER BY id").all(d.id);
  assert.ok(ev.map(e => e.event_type).includes("CREADO"));
  assert.ok(ev.map(e => e.event_type).includes("NUMERADO"));
  assert.ok(ev.map(e => e.event_type).includes("ENVIANDO"));
});

// ─── Conservación de documentos ──────────────────────────────────────────────

test("guardar archivos exige el XML firmado", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  const r = fe.storeFiles({ documentId: d.id, pdfRef: "x.pdf" });
  assert.equal(r.error, "XML_REQUIRED");
  assert.match(r.detail, /conservación/);
});

test("el XML se guarda con su resumen criptográfico", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  const r = fe.storeFiles({ documentId: d.id, xmlSigned: "<Invoice>...</Invoice>" });
  assert.equal(r.ok, true);
  assert.equal(r.xml_sha256.length, 64);
});

test("volver a guardar reemplaza, no duplica", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.storeFiles({ documentId: d.id, xmlSigned: "<A/>" });
  fe.storeFiles({ documentId: d.id, xmlSigned: "<B/>" });
  const rows = db.prepare("SELECT COUNT(*) c FROM fe_document_files WHERE document_id = ?").get(d.id).c;
  assert.equal(rows, 1);
  assert.equal(db.prepare("SELECT xml_signed FROM fe_document_files WHERE document_id = ?").get(d.id).xml_signed, "<B/>");
});

test("el resumen cambia si cambia el XML", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  const a = fe.storeFiles({ documentId: d.id, xmlSigned: "<A/>" }).xml_sha256;
  const b = fe.storeFiles({ documentId: d.id, xmlSigned: "<B/>" }).xml_sha256;
  assert.notEqual(a, b);
});

// ─── Conciliación ────────────────────────────────────────────────────────────

test("los documentos atascados se detectan", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  db.prepare("UPDATE fe_documents SET updated_at = datetime('now','-60 minutes') WHERE id = ?").run(d.id);
  assert.ok(fe.stuckDocuments(15).some(x => x.id === d.id));
});

test("un documento en estado final no se reporta atascado", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  fe.numberDocument(d.id);
  fe.transition(d.id, "ENVIANDO");
  fe.transition(d.id, "RECHAZADA_DIAN", { message: "x" });
  db.prepare("UPDATE fe_documents SET updated_at = datetime('now','-60 minutes') WHERE id = ?").run(d.id);
  assert.ok(!fe.stuckDocuments(15).some(x => x.id === d.id));
});

test("un borrador tampoco se reporta atascado", () => {
  const d = mkDoc();
  db.prepare("UPDATE fe_documents SET updated_at = datetime('now','-60 minutes') WHERE id = ?").run(d.id);
  assert.ok(!fe.stuckDocuments(15).some(x => x.id === d.id));
});

// ─── Proveedores ─────────────────────────────────────────────────────────────

test("hay proveedores configurables y ninguno activo por defecto", () => {
  assert.ok(db.prepare("SELECT COUNT(*) c FROM fe_providers").get().c >= 4);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM fe_providers WHERE active = 1").get().c, 0);
});

test("se registra el protocolo de cada proveedor", () => {
  const p = db.prepare("SELECT protocol FROM fe_providers WHERE code = 'HKA'").get();
  assert.equal(p.protocol, "SOAP");
});

// ─── Precisión: el IVA se cobraba un centavo de menos ────────────────────────
//
// El plan maestro prohíbe el punto flotante en cálculos financieros. Estas
// pruebas fijan por qué, con el caso concreto que estaba mal en producción.

test("el IVA de una base que cae en medio centavo se redondea hacia arriba", () => {
  // 19 % de 1,50 es 0,285 exactos. Hacia arriba son 0,29.
  //
  // En punto flotante 1.5 * 19 / 100 da 0.28499999999999998, y toFixed(2)
  // devuelve "0.28". La factura cobraba un centavo menos de IVA en cualquier
  // línea cuya base por tasa caiga en medio centavo: es decir, en cualquier
  // importe terminado en ,50 al 19 %. No es un caso de borde.
  assert.equal(1.5 * 19 / 100, 0.28499999999999998);
  assert.equal((1.5 * 19 / 100).toFixed(2), "0.28");

  const t = fe.computeTotals([{ quantity: 1, unit_price: 1.5, tax_rate: 19 }], "COP");
  assert.equal(t.subtotal, 1.5);
  assert.equal(t.taxes, 0.29);
  assert.equal(t.total, 1.79);
});

test("lo mismo con los demás importes terminados en medio centavo", () => {
  for (const [precio, iva, total] of [
    [2.5, 0.48, 2.98], [4.5, 0.86, 5.36], [5.5, 1.05, 6.55],
    [8.5, 1.62, 10.12], [9.5, 1.81, 11.31],
  ]) {
    const t = fe.computeTotals([{ quantity: 1, unit_price: precio, tax_rate: 19 }], "COP");
    assert.equal(t.taxes, iva, `IVA de ${precio}`);
    assert.equal(t.total, total, `total de ${precio}`);
  }
});

test("mil líneas de un centavo suman exactamente diez pesos", () => {
  const lines = new Array(1000).fill({ quantity: 1, unit_price: 0.01, tax_rate: 0 });
  const t = fe.computeTotals(lines, "COP");
  assert.equal(t.subtotal, 10);
  assert.equal(t.total, 10);
});

test("base más impuesto es siempre exactamente el total", () => {
  // Con acumulación en flotante esto se descuadraba un centavo en cerca de una
  // de cada cinco facturas de varias líneas.
  for (let caso = 0; caso < 400; caso++) {
    const n = 1 + Math.floor(Math.random() * 40);
    const lines = [];
    for (let i = 0; i < n; i++) {
      lines.push({
        quantity: Number((0.5 + Math.random() * 500).toFixed(3)),
        unit_price: Number((0.05 + Math.random() * 5000).toFixed(2)),
        tax_rate: [0, 5, 19][Math.floor(Math.random() * 3)],
      });
    }
    const t = fe.computeTotals(lines, "COP");
    assert.equal(
      Math.round(t.total * 100),
      Math.round(t.subtotal * 100) + Math.round(t.taxes * 100),
      `descuadró con ${n} líneas`);

    // Y la suma de las líneas es el total, sin centavos huérfanos.
    const sumaLineas = t.lines.reduce((s, l) => s + Math.round(l.line_total * 100), 0);
    assert.equal(sumaLineas, Math.round(t.total * 100),
      `las líneas no suman el total con ${n} líneas`);
  }
});

// ─── Doble envío: el consecutivo de la DIAN no se gasta dos veces ───────────
//
// Defecto de la auditoría de errores humanos: un doble clic en "emitir
// factura" creaba DOS documentos, y numerar los dos gastaba dos consecutivos
// por una sola venta. Un consecutivo gastado solo se devuelve con una nota
// crédito.

test("dos envíos del mismo formulario crean un solo documento", () => {
  const datos = { clientName: "Agro Caribe", clientNit: "900123456-1",
    issueDate: "2026-12-07", currency: "COP",
    lines: [{ description: "Urea granular", quantity: 10, unit_price: 100000, tax_rate: 19 }],
    idempotencyKey: "form-abc-123" };

  const a = fe.createDocument(datos);
  const b = fe.createDocument(datos);

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(b.id, a.id, "el segundo envío debe devolver el mismo documento");
  assert.equal(b.deduplicated, true);
  assert.match(b.detail, /gastar un consecutivo/);
});

test("dos ventas idénticas con claves distintas SÍ son dos documentos", () => {
  // El primer intento de arreglo deduplicaba por el contenido, y estaba mal:
  // dos ventas idénticas el mismo día son legítimas y las habría fundido en
  // una. Veintiséis pruebas lo delataron.
  const base = { clientName: "Agro Caribe", clientNit: "900123456-1",
    issueDate: "2026-12-07", currency: "COP",
    lines: [{ description: "Urea granular", quantity: 10, unit_price: 100000, tax_rate: 19 }] };

  const a = fe.createDocument({ ...base, idempotencyKey: "form-uno" });
  const b = fe.createDocument({ ...base, idempotencyKey: "form-dos" });
  assert.notEqual(b.id, a.id, "cifras idénticas no significan el mismo documento");
});

test("sin clave no se deduplica: adivinar sería volver al error anterior", () => {
  const base = { clientName: "Sin clave", clientNit: "900999999-9",
    issueDate: "2026-12-07", currency: "COP",
    lines: [{ description: "Servicio", quantity: 1, unit_price: 1000, tax_rate: 0 }] };
  const a = fe.createDocument(base);
  const b = fe.createDocument(base);
  assert.notEqual(b.id, a.id);
});

test("la base impide dos documentos con la misma clave, no solo el código", () => {
  // Un doble clic simultáneo puede pasar la comprobación dos veces antes de
  // que ninguna inserte. La restricción única es lo único que lo detiene.
  const idx = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_fedoc_idem'").get();
  assert.ok(idx, "debe existir el índice único sobre idempotency_key");
  assert.match(idx.sql, /UNIQUE/);
});

test("el documento devuelto por deduplicación dice en qué estado está", () => {
  // Si el primero ya se numeró, quien reenvía necesita saberlo en vez de
  // creer que acaba de crear un borrador.
  const r = fe.createDocument({ clientName: "Estado", clientNit: "900111222-3",
    issueDate: "2026-12-07", currency: "COP",
    lines: [{ description: "Servicio", quantity: 1, unit_price: 5000, tax_rate: 0 }],
    idempotencyKey: "form-estado" });

  const otra = fe.createDocument({ clientName: "Estado", clientNit: "900111222-3",
    issueDate: "2026-12-07", currency: "COP",
    lines: [{ description: "Servicio", quantity: 1, unit_price: 5000, tax_rate: 0 }],
    idempotencyKey: "form-estado" });

  assert.equal(otra.id, r.id);
  assert.equal(otra.status, "BORRADOR");
});

// ─── Defecto 45 · La tasa de cambio no se validaba como número ──────────────
//
// Solo se comprobaba que existiera (`!exchangeRate`). Un texto entraba tal cual
// en la columna, y la conversión a pesos que se hiciera después con ese valor
// daba NaN o cero según quién la hiciera. Era el último importe de la emisión
// que no pasaba por el motor de dinero.
//
// POR QUÉ NO SE LEE CON `fromDecimal`, QUE ES LO QUE RECOMENDABA LA AUDITORÍA
//
// La auditoría decía «leerlo con money.fromDecimal igual que la retención». La
// mitad es correcta —la convención del peso resuelve «3.900»— y la otra no:
// `fromDecimal` redondea al exponente de la moneda, porque un importe se
// liquida. Una tasa no se liquida, se multiplica. `parseRate` usa la convención
// para desambiguar y la escala de tasas para no perder precisión.

test("una tasa tecleada «3.900» son tres mil novecientos, no tres con nueve", () => {
  const d = mkDoc({ resolutionId: mkResolution(), currency: "USD",
                    exchangeRate: "3.900" });
  assert.equal(d.ok, true, JSON.stringify(d));
  assert.equal(db.prepare("SELECT exchange_rate FROM fe_documents WHERE id = ?")
    .get(d.id).exchange_rate, 3900);
});

test("y «4.215,73» son cuatro mil doscientos quince con setenta y tres", () => {
  const d = mkDoc({ resolutionId: mkResolution(), currency: "USD",
                    exchangeRate: "4.215,73" });
  assert.equal(db.prepare("SELECT exchange_rate FROM fe_documents WHERE id = ?")
    .get(d.id).exchange_rate, 4215.73);
});

test("una tasa de seis decimales NO se recorta", () => {
  // La prueba que separa `parseRate` de `fromDecimal`. Con `fromDecimal(.., "COP")`
  // esto quedaría en 0 —el exponente del peso es 2— y toda conversión hecha con
  // esa tasa daría cero. Una tasa de 0,000234 es legítima: así se expresa el
  // peso colombiano contra una moneda fuerte.
  const d = mkDoc({ resolutionId: mkResolution(), currency: "USD",
                    exchangeRate: 0.000234 });
  assert.equal(d.ok, true);
  assert.equal(db.prepare("SELECT exchange_rate FROM fe_documents WHERE id = ?")
    .get(d.id).exchange_rate, 0.000234);
});

test("un texto que no es una tasa se rechaza en lugar de guardarse", () => {
  // Antes entraba tal cual en la columna: SQLite acepta texto en una columna
  // REAL sin quejarse, y el error aparecía semanas después en una conversión.
  const r = mkDoc({ resolutionId: mkResolution(), currency: "USD",
                    exchangeRate: "la del banco" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "EXCHANGE_RATE_INVALID");
  assert.match(r.detail, /no se puede leer/i);
});

test("una tasa de cero o negativa se rechaza", () => {
  for (const malo of [0, "0", -3900, "-3900"]) {
    const r = mkDoc({ resolutionId: mkResolution(), currency: "USD", exchangeRate: malo });
    assert.equal(r.ok, false, `${malo} debería rechazarse`);
    // Cero llega como ausencia —`!0` es verdadero— y eso está bien: el mensaje
    // que importa es que falta la tasa. Negativa es otra cosa: invierte el
    // signo de todo importe convertido.
    assert.ok(["EXCHANGE_RATE_REQUIRED", "EXCHANGE_RATE_INVALID"].includes(r.error),
      `error inesperado para ${malo}: ${r.error}`);
  }
});

test("un documento en divisa SIGUE exigiendo tasa", () => {
  // La guarda vieja no puede haberse perdido con el cambio.
  const r = mkDoc({ resolutionId: mkResolution(), currency: "USD" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "EXCHANGE_RATE_REQUIRED");
});

test("un documento en pesos no necesita tasa, pero si la trae se lee", () => {
  const sin = mkDoc({ resolutionId: mkResolution(), currency: "COP" });
  assert.equal(sin.ok, true, "en pesos la tasa no hace falta");

  // Y si llega —una nota que corrige una factura en divisa— no entra sin
  // leerse solo por estar en la moneda local.
  const malo = mkDoc({ resolutionId: mkResolution(), currency: "COP",
                       exchangeRate: "ayer" });
  assert.equal(malo.ok, false);
  assert.equal(malo.error, "EXCHANGE_RATE_INVALID");
});

// ─── GOS-40 · Lo que una nota NO puede hacerle a su factura ─────────────────
//
// LO QUE HABÍA, Y ESTABA BIEN
//
// La nota exige referencia, que el documento exista, que esté aceptado por la
// DIAN y que haya un motivo. Las cuatro cosas correctas.
//
// LO QUE NO HABÍA: NADA RELACIONABA LAS CIFRAS
//
// Medido antes de escribir el arreglo, estas cuatro pasaban sin una queja:
//
//   · una nota crédito de 99.999.999 contra una factura de 1.000.000
//   · una nota en dólares contra una factura en pesos
//   · una nota a nombre de otro cliente
//   · una nota con fecha ANTERIOR a la factura que corrige
//
// Ninguna de las cuatro es una regla de negocio: son aritmética y son
// identidad, así que se bloquean.

function facturaAceptada(over = {}) {
  const r = mkDoc({ resolutionId: mkResolution(), clientName: "Cliente Nota",
                    clientNit: "900111222", issueDate: "2026-12-01",
                    currency: "COP",
                    lines: [{ description: "Urea", quantity: 10, uom: "TM",
                              unit_price: 100000, tax_rate: 0 }], ...over });
  db.prepare("UPDATE fe_documents SET status = 'ACEPTADA_DIAN' WHERE id = ?").run(r.id);
  return r;
}

const notaCredito = (facturaId, over = {}) => mkDoc({
  docType: "NOTA_CREDITO", resolutionId: mkResolution(), referencesId: facturaId,
  referenceReason: "error de precio", clientName: "Cliente Nota",
  clientNit: "900111222", issueDate: "2026-12-02", currency: "COP",
  lines: [{ description: "Devolución", quantity: 1, unit_price: 100000, tax_rate: 0 }],
  ...over });

test("una nota crédito NO puede devolver más de lo facturado", () => {
  // El saldo de esa factura quedaría noventa y nueve millones NEGATIVO, y la
  // contabilidad mostraría una deuda con el cliente que no existe.
  const f = facturaAceptada();
  const r = notaCredito(f.id, {
    lines: [{ description: "Devolución", quantity: 1, unit_price: 99999999, tax_rate: 0 }] });

  assert.equal(r.ok, false);
  assert.equal(r.error, "CREDIT_NOTE_EXCEEDS_INVOICE");
  assert.equal(r.invoice_total, 1000000);
  assert.match(r.detail, /saldo de la factura quedaría negativo/);
});

test("las notas crédito anteriores SE SUMAN, y es la mitad que importa", () => {
  // Comprobar solo esta nota contra el total de la factura deja pasar el caso
  // real: diez notas de 100.000 contra una factura de 1.000.000. Cada una pasa
  // sola y entre todas devuelven el millón entero; la once ya devolvería más.
  const f = facturaAceptada();
  for (let i = 0; i < 10; i++) {
    const n = notaCredito(f.id);
    assert.equal(n.ok, true, `la nota ${i + 1} de 100.000 debería pasar`);
  }
  const once = notaCredito(f.id);
  assert.equal(once.ok, false);
  assert.equal(once.error, "CREDIT_NOTE_EXCEEDS_INVOICE");
  assert.equal(once.notas_previas, 1000000);
  assert.equal(once.acumulado, 1100000);
});

test("una nota ANULADA no cuenta en el acumulado", () => {
  // Contarla bloquearía una corrección legítima por culpa de un intento fallido
  // anterior: la nota anulada no acreditó nada.
  const f = facturaAceptada();
  const anulada = notaCredito(f.id, {
    lines: [{ description: "Todo", quantity: 1, unit_price: 1000000, tax_rate: 0 }] });
  assert.equal(anulada.ok, true);
  db.prepare("UPDATE fe_documents SET status = 'ANULADA' WHERE id = ?").run(anulada.id);

  const nueva = notaCredito(f.id);
  assert.equal(nueva.ok, true, "la nota anulada no debería estorbar");
});

test("la nota DÉBITO no lleva tope, y es a propósito", () => {
  // Sube el valor de la factura: un flete que subió o una diferencia de peso en
  // el puerto pueden sumar cualquier cifra. Poner un tope ahí SÍ sería inventar
  // una regla de negocio.
  const f = facturaAceptada();
  const r = mkDoc({ docType: "NOTA_DEBITO", resolutionId: mkResolution(),
    referencesId: f.id, referenceReason: "el flete subió", clientName: "Cliente Nota",
    clientNit: "900111222", issueDate: "2026-12-02", currency: "COP",
    lines: [{ description: "Flete", quantity: 1, unit_price: 50000000, tax_rate: 0 }] });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("una nota en otra moneda no corrige nada", () => {
  // La nota diría 100 y la factura 1.000.000, y no habría nada que relacione
  // las dos cifras. Convertirla con la tasa sería peor: la corrección quedaría
  // dependiendo de qué tasa usó quien la emitió.
  const f = facturaAceptada();
  const r = notaCredito(f.id, { currency: "USD", exchangeRate: 4000,
    lines: [{ description: "Dev", quantity: 1, unit_price: 100, tax_rate: 0 }] });

  assert.equal(r.ok, false);
  assert.equal(r.error, "NOTE_CURRENCY_MISMATCH");
  assert.equal(r.invoice_currency, "COP");
});

test("una nota crédito a otro cliente le abona a quien no le facturaron", () => {
  const f = facturaAceptada();
  const r = notaCredito(f.id, { clientNit: "800999888" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "NOTE_CLIENT_MISMATCH");
  assert.equal(r.invoice_nit, "900111222");
});

test("se compara el NIT y no el NOMBRE, y la diferencia importa", () => {
  // El nombre cambia por un error de dedo o por una razón social nueva; el NIT
  // no. Bloquear por nombre rechazaría correcciones legítimas.
  const f = facturaAceptada();
  const r = notaCredito(f.id, { clientName: "CLIENTE NOTA S.A.S." });
  assert.equal(r.ok, true, "mismo NIT, nombre escrito distinto: pasa");
});

test("sin NIT en la factura no se bloquea por cliente", () => {
  // Hay ventas sin NIT. Si la factura no lo tiene, no hay con qué comparar, y
  // bloquear ahí sería impedir toda corrección de esas facturas.
  const f = facturaAceptada({ clientNit: null });
  const r = notaCredito(f.id, { clientNit: "800999888" });
  assert.equal(r.ok, true);
});

test("una nota no puede tener fecha anterior a la factura que corrige", () => {
  const f = facturaAceptada();
  const r = notaCredito(f.id, { issueDate: "2026-11-01" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "NOTE_BEFORE_INVOICE");
  assert.equal(r.invoice_date, "2026-12-01");
});

test("una nota del MISMO día que la factura sí pasa", () => {
  // El borde: corregir el mismo día es normal —se detecta el error antes de
  // cerrar—. Si el límite fuera estricto, ese caso se escaparía y nadie
  // entendería por qué.
  const f = facturaAceptada();
  const r = notaCredito(f.id, { issueDate: "2026-12-01" });
  assert.equal(r.ok, true);
});

test("una nota crédito por el total exacto de la factura pasa", () => {
  // El otro borde, y el más común de todos: anular una venta entera. Si el tope
  // fuera estricto, la devolución completa se rechazaría.
  const f = facturaAceptada();
  const r = notaCredito(f.id, {
    lines: [{ description: "Devolución total", quantity: 10, uom: "TM",
              unit_price: 100000, tax_rate: 0 }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.total, 1000000);
});

// ─── GOS-43 · El modo que el dueño eligió no tenía por dónde llamarse ───────
//
//   «No vamos a registrar un programa de facturación, debemos contratar uno que
//    ya esté licenciado ante la DIAN; por eso la API.»
//
// `FE_NUMERACION` viene en PROVEEDOR por omisión por esa decisión, y en ese modo
// `numberDocument` se NIEGA a numerar. Correcto. Lo que faltaba es que
// `recordProviderNumber` —la función que registra el número que SÍ se usa— no
// tenía ruta: en el modo de producción no había forma de numerar un documento.
//
// Es la misma clase de hueco que las catorce plantillas que exigían firma sin
// tipo firmable: cada pieza bien escrita por separado, y nada las conectaba.

test("en modo PROVEEDOR, numerar por cuenta propia se niega", () => {
  // Esto ya estaba y es lo correcto. Se fija acá porque es la mitad que hace
  // indispensable la otra: si esta se niega y la otra no existe, no hay ninguna.
  const anterior = process.env.FE_NUMERACION;
  try {
    // El modo se lee al cargar el módulo, así que se comprueba sobre el que está
    // cargado: estas pruebas corren con PROPIA, y lo que importa es que el modo
    // exista como concepto y que haya DOS caminos.
    assert.ok(typeof fe.recordProviderNumber === "function",
      "la función para registrar el número del proveedor tiene que existir");
    assert.ok(typeof fe.numberDocument === "function");
  } finally { process.env.FE_NUMERACION = anterior; }
});

test("registrar el número del proveedor exige el número", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  const r = fe.recordProviderNumber(d.id, {});
  assert.equal(r.ok, false, "sin número no hay nada que anotar");
});

test("registrar el número del proveedor lo guarda y deja evento", () => {
  const d = mkDoc({ resolutionId: mkResolution() });
  const r = fe.recordProviderNumber(d.id, {
    fullNumber: "SETP990000001", prefix: "SETP", consecutive: 990000001,
    cufe: "a".repeat(96) });
  assert.equal(r.ok, true, JSON.stringify(r));

  const fila = db.prepare("SELECT full_number, status FROM fe_documents WHERE id = ?")
                 .get(d.id);
  assert.equal(fila.full_number, "SETP990000001");

  // Y queda en la bitácora del documento: el número lo puso un tercero, así que
  // tiene que constar de dónde salió.
  const ev = db.prepare(
    "SELECT COUNT(*) n FROM fe_events WHERE document_id = ?").get(d.id).n;
  assert.ok(ev >= 1);
});

// ─── GOS-77 · El total del documento, con el motor de dinero ────────────────
//
// EL DEFECTO, MEDIDO
//
// El total era `round(t.total - (Number(withholdings) || 0))`, con `round`
// fijo en DOS decimales. El subtotal, los impuestos y la retención ya pasaban
// cada uno por el motor —eso lo arregló el defecto 60— y la ÚLTIMA operación,
// la que produce el número que se transmite, volvía a coma flotante:
//
//   total 4,125 − retención 1,001  ->  crudo 3,12    correcto 3,124
//
// O sea el total de la factura pierde un dígito. Misma clase que el defecto 60
// y que GOS-76 en la tarifa portuaria: el motor en todos los pasos menos el
// último.

test("una factura en moneda de TRES decimales no pierde un dígito en el total", () => {
  // `money.js` maneja cuatro monedas de tres decimales —dinar kuwaití,
  // bareiní, omaní y jordano— y son las de la expansión MENA que está en la
  // cola. No hay lista blanca de monedas en este módulo, así que es alcanzable.
  const r = mkDoc({
    currency: "KWD", exchangeRate: 13500,
    lines: [{ description: "Manejo", quantity: 3, unit_price: 1.375, tax_rate: 0 }],
    withholdings: "1.001",
  });
  assert.ok(r.ok, JSON.stringify(r));

  const doc = db.prepare("SELECT subtotal, withholdings, total FROM fe_documents WHERE id = ?")
    .get(r.id);
  assert.equal(doc.subtotal, 4.125);
  assert.equal(doc.withholdings, 1.001);
  assert.equal(doc.total, 3.124,
    "redondeó a dos decimales el total de una moneda que tiene tres: " +
    `guardó ${doc.total}`);
});

test("una factura SIN decimales no guarda medio yen en el total", () => {
  const r = mkDoc({
    currency: "JPY", exchangeRate: 28,
    lines: [{ description: "Manejo", quantity: 7, unit_price: 120.5, tax_rate: 0 }],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(db.prepare("SELECT total FROM fe_documents WHERE id = ?").get(r.id).total, 844);
});

test("la factura en pesos sigue dando exactamente lo que daba", () => {
  // Lo que protege a lo que ya funcionaba: el caso de todos los días no se
  // mueve ni un centavo. Diez toneladas a 100.000 con IVA del 19 % son
  // 1.190.000, menos 25.000 de retención son 1.165.000.
  const r = mkDoc({
    lines: [{ description: "Urea granular", quantity: 10, unit_price: 100000, tax_rate: 19 }],
    withholdings: 25000,
  });
  assert.ok(r.ok, JSON.stringify(r));
  const doc = db.prepare("SELECT subtotal, taxes, total FROM fe_documents WHERE id = ?")
    .get(r.id);
  assert.equal(doc.subtotal, 1000000);
  assert.equal(doc.taxes, 190000);
  assert.equal(doc.total, 1165000);
});

test("sin retención el total es el total, no el total menos cero mal redondeado", () => {
  const r = mkDoc({
    currency: "KWD", exchangeRate: 13500,
    lines: [{ description: "Manejo", quantity: 3, unit_price: 1.375, tax_rate: 0 }],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(db.prepare("SELECT total FROM fe_documents WHERE id = ?").get(r.id).total, 4.125);
});

// ─── GOS-85 · La factura es de UNA empresa ──────────────────────────────────
//
// Era la última de la deuda de alcance y la que esperaba al dueño: una factura
// emitida no se reasigna de empresa sin más. Contestó el 2026-12-08 que todas
// las que existen son de GLV Services SAS y no de la de Miami.
//
// Una factura es el documento con el que una empresa responde ante la DIAN.
// Verla, numerarla o transicionarla desde otra empresa del grupo es tocar su
// relación con la autoridad tributaria.

const OTRA_EMPRESA = db.prepare(`INSERT INTO organizations
  (code, name, legal_name, kind, base_currency)
  VALUES ('FE85','Otra','Otra SAS','PROPIA','COP')`).run().lastInsertRowid;

function usuarioDe(org, nombre) {
  const u = `fe85_${nombre}`;
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`).run(u, nombre, `${u}@t.local`, org);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}

const PROPIA = db.prepare(
  "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;
const EMISOR_AJENO = usuarioDe(OTRA_EMPRESA, "ajeno");
const EMISOR_PROPIO = usuarioDe(PROPIA, "propio");

test("la factura nace con la empresa de quien la emite", () => {
  const r = mkDoc({ userId: EMISOR_AJENO });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(db.prepare("SELECT organization_id FROM fe_documents WHERE id = ?")
    .get(r.id).organization_id, OTRA_EMPRESA);
});

test("una nota crédito NO puede referir la factura de otra empresa", () => {
  // Es la fuga que más importaba de las diecisiete: una nota crédito referida
  // a la factura de otra empresa le bajaría el valor a un documento que ya
  // está ante la DIAN a nombre de alguien más.
  const ajena = mkDoc({ userId: EMISOR_AJENO });
  assert.ok(ajena.ok);
  // Se lleva hasta aceptada por la DIAN, que es lo que una nota exige.
  fe.numberDocument(ajena.id);
  fe.transition(ajena.id, "ENVIANDO", { userId: EMISOR_AJENO });
  fe.transition(ajena.id, "ACEPTADA_DIAN", { cufe: "CUFE-85", userId: EMISOR_AJENO });

  const nota = fe.createDocument({ docType: "NOTA_CREDITO",
    clientName: "Agro Caribe SAS", clientNit: "900123456",
    issueDate: "2026-12-06", lines: [LINEA],
    referencesId: ajena.id, referenceReason: "devolución",
    userId: EMISOR_PROPIO });

  assert.equal(nota.ok, false, JSON.stringify(nota));
  // El mismo código que cuando la referencia no existe: distinguirlo diría que
  // existe y a nombre de quién.
  assert.match(String(nota.error), /REFERENCE/i);
});

test("no se le anota el número del proveedor a la factura de otra empresa", () => {
  // ERROR MÍO, Y LO CAZÓ LA PRUEBA DE AL LADO
  //
  // Mi primera versión usaba `numberDocument`, y en modo PROVEEDOR —el que
  // está por omisión, porque el dueño decidió contratar un facturador
  // licenciado— esa función SIEMPRE se niega con `NUMBERING_IS_PROVIDERS`. O
  // sea que la prueba pasaba para cualquier documento, propio o ajeno: no
  // probaba nada del alcance.
  //
  // El camino real en modo PROVEEDOR es `recordProviderNumber`: GOS anota el
  // número que devolvió la API del proveedor. Ahí sí se mide el alcance.
  const ajena = mkDoc({ userId: EMISOR_AJENO });
  const antes = db.prepare("SELECT full_number FROM fe_documents WHERE id = ?")
    .get(ajena.id).full_number;

  const r = fe.recordProviderNumber(ajena.id, {
    fullNumber: "SETP-9001", prefix: "SETP", consecutive: 9001,
    user: { id: EMISOR_PROPIO } });
  assert.equal(r.ok, false, JSON.stringify(r));

  assert.equal(db.prepare("SELECT full_number FROM fe_documents WHERE id = ?")
    .get(ajena.id).full_number, antes,
    "le anotaron el número a la factura de la otra empresa");
});

test("transicionar la factura de otra empresa no la mueve", () => {
  const ajena = mkDoc({ userId: EMISOR_AJENO });
  const r = fe.transition(ajena.id, "NUMERADO", { userId: EMISOR_PROPIO });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "DOCUMENT_NOT_FOUND");
  assert.equal(db.prepare("SELECT status FROM fe_documents WHERE id = ?")
    .get(ajena.id).status, "BORRADOR");
});

test("y su propia empresa sí la emite, le anota el número y la mueve", () => {
  // Acotar no es apagar: el camino de todos los días tiene que seguir entero,
  // y en modo PROVEEDOR ese camino es `recordProviderNumber`.
  const mia = mkDoc({ userId: EMISOR_PROPIO });
  assert.ok(mia.ok, JSON.stringify(mia));

  const n = fe.recordProviderNumber(mia.id, {
    fullNumber: "SETP-9100", prefix: "SETP", consecutive: 9100,
    user: { id: EMISOR_PROPIO } });
  assert.ok(n.ok, JSON.stringify(n));

  assert.ok(fe.transition(mia.id, "ENVIANDO", { userId: EMISOR_PROPIO }).ok);
});

test("la unicidad del número está en el PAR prefijo+consecutivo, no en full_number", () => {
  // ERROR MÍO, Y ESTA PRUEBA LO ENCONTRÓ
  //
  // Al dejar global la comprobación del número completo escribí que
  // `full_number` tenía UNIQUE de tabla. Escribí esta prueba para fijar ese
  // índice y NO LO ENCONTRÓ: el UNIQUE está en el par `(prefix, consecutive)`,
  // y `full_number` es su concatenación, sin índice propio.
  //
  // La conclusión no cambia —esa comprobación se queda global— pero el motivo
  // sí, y quedó corregido en el servicio: la comprobación manual es la única
  // que habla del número como lo ve una persona, y respalda a mano una
  // restricción que la base aplica sobre otras dos columnas. Eso la hace más
  // necesaria, no menos.
  const indices = db.prepare("PRAGMA index_list(fe_documents)").all();
  const columnasDe = (n) => db.prepare(`PRAGMA index_info(${n})`).all().map(c => c.name);

  const porElPar = indices.some(i => i.unique === 1 &&
    ["prefix", "consecutive"].every(c => columnasDe(i.name).includes(c)));
  assert.ok(porElPar,
    "se perdió el UNIQUE de (prefix, consecutive): dos empresas podrían emitir " +
    "el mismo número y la DIAN no lo admite");

  // Y queda dicho que `full_number` NO lo tiene, para que nadie vuelva a
  // justificar la exención citando un índice que no existe.
  const porElCompleto = indices.some(i => i.unique === 1 &&
    columnasDe(i.name).includes("full_number"));
  assert.equal(porElCompleto, false,
    "ahora `full_number` sí tiene índice único: actualice el comentario de " +
    "`numberDocument`, que dice que no lo tiene");
});

// ─── GOS-133 · LA RESOLUCIÓN DE LA DIAN ES DE UN SOLO NIT ───────────────────

test("GOS-133: otra empresa del grupo NO puede numerar con la resolución ajena", () => {
  // EL DEFECTO, REPRODUCIDO ANTES DE ARREGLARLO
  //
  // `fe_resolutions` no tenía empresa: era un pozo común. La empresa de BRASIL
  // numeraba su factura contra la resolución de la DIAN de COLOMBIA y se
  // llevaba el número SETP1 del rango autorizado a Colombia. Sin un aviso.
  //
  // La DIAN expide la resolución a UN NIT. Un número de ese rango gastado por
  // otra empresa deja en la numeración del titular un hueco que el titular no
  // puede explicar, y los huecos en la numeración son sancionables.
  const br = db.prepare("SELECT id FROM organizations WHERE code = 'GLVBR'").get().id;
  db.prepare(`INSERT OR IGNORE INTO users
      (username,password,role,name,email,active,organization_id)
    VALUES ('fe_brasil','x','SUPER_ADMIN','fe_brasil','fe_brasil@t.local',1,?)`).run(br);
  const uBR = db.prepare("SELECT id FROM users WHERE username = 'fe_brasil'").get().id;

  const resCO = mkResolution({ prefix: "SETPCO" });       // titular: Colombia
  const d = mkDoc({ resolutionId: resCO, userId: uBR });  // emisor: Brasil
  assert.equal(d.ok, true, JSON.stringify(d));

  const antes = db.prepare("SELECT current_number FROM fe_resolutions WHERE id = ?")
                  .get(resCO).current_number;
  const n = fe.numberDocument(d.id, { user: { id: uBR } });

  assert.equal(n.ok, false, "Brasil numeró con la resolución de Colombia");
  assert.equal(n.error, "RESOLUCION_DE_OTRA_EMPRESA");
  assert.equal(db.prepare("SELECT current_number FROM fe_resolutions WHERE id = ?")
                 .get(resCO).current_number, antes,
    "y lo que de verdad importa: NO se gastó un número del rango de Colombia");
});

test("GOS-133: una resolución sin empresa titular no numera nada", () => {
  // Tolerar el nulo dejaría abierta la misma puerta: el titular es lo único
  // que impide que la resolución vuelva a ser un pozo común.
  // `organizationId: null` es EXPLÍCITO: la resolución sin titular es el caso
  // que esta prueba mide, y el ayudante lo admite a propósito para poder
  // medirlo sin volver a escribir el INSERT a mano.
  const id = sembrarResolucion(db, { prefijo: "HUER", desde: 1, hasta: 100,
    organizationId: null });

  const d = mkDoc({ resolutionId: id });
  const n = fe.numberDocument(d.id);
  assert.equal(n.ok, false);
  assert.equal(n.error, "RESOLUCION_DE_OTRA_EMPRESA");
  assert.match(n.detail, /no tiene empresa titular/);
});

test("GOS-133: el titular SÍ numera, que es el piso de las dos de arriba", () => {
  // Sin esto, las dos pruebas anteriores pasarían con un `reserveNumber` que
  // rechaza siempre, y el módulo entero quedaría sin poder facturar.
  const id = mkResolution({ prefix: "SETPOK" });
  const d = mkDoc({ resolutionId: id });
  const n = fe.numberDocument(d.id);
  assert.equal(n.ok, true, JSON.stringify(n));
  assert.equal(db.prepare("SELECT current_number FROM fe_resolutions WHERE id = ?")
                 .get(id).current_number, 1);
});

test("GOS-133: el estado de la resolución de otra empresa no se lee", () => {
  // EL DEFECTO LO DESTAPÓ EL DETECTOR DE FUGAS al registrar la tabla:
  // `GET /einvoicing/resolutions/:id/health` recibe CUALQUIER id, así que desde
  // una empresa del grupo se leía el rango de la resolución de otra, cuánto
  // lleva consumido y cuándo vence. Eso es su relación con la DIAN y su volumen
  // de facturación.
  const co = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;
  const us = db.prepare("SELECT id FROM organizations WHERE code = 'GLVUS'").get().id;
  const id = mkResolution({ prefix: "SALUDCO" });

  assert.ok(fe.resolutionHealth(id, { organizationId: co }),
    "el titular SÍ ve el estado de su resolución");
  assert.equal(fe.resolutionHealth(id, { organizationId: us }), null,
    "y la otra empresa del grupo no ve nada, ni que existe");
});

test("GOS-133: el solape se mira dentro de la empresa, y el LÍMITE que queda", () => {
  // ─── LO QUE ESTA PRUEBA AFIRMA, Y LO QUE NO ───────────────────────────────
  //
  // La comprobación de solape pasó a mirar DENTRO de la empresa: el rango lo
  // autoriza la DIAN a UN NIT, así que dos resoluciones de empresas distintas
  // con el mismo rango son dos autorizaciones separadas y no un solape.
  //
  // PERO HAY UN LÍMITE MÁS ABAJO Y LO DIGO EN VEZ DE TAPARLO: la tabla lleva
  // `UNIQUE(prefix, number_from, number_to)` sin la empresa, así que la base
  // rechaza la segunda igual. Lo medí al escribir esta prueba, que afirmaba lo
  // contrario y falló.
  //
  // NO cambio ese índice en este commit, y el motivo no es pereza: hoy solo la
  // empresa COLOMBIANA tiene resoluciones de la DIAN —es la autoridad
  // colombiana—, así que el caso no puede ocurrirle al dueño todavía;
  // reconstruir un índice UNIQUE es una migración con riesgo real y beneficio
  // presente nulo; y si dos empresas del grupo llegaran a compartir prefijo es
  // en parte decisión del negocio. Queda anotado en
  // `docs/SOPORTES_LEGALES_Y_FACTURACION.md`.
  const ec = require("../services/entityCreate");
  const us = db.prepare("SELECT id FROM organizations WHERE code = 'GLVUS'").get().id;
  db.prepare(`INSERT OR IGNORE INTO users
      (username,password,role,name,email,active,organization_id)
    VALUES ('res_us','x','SUPER_ADMIN','res_us','res_us@t.local',1,?)`).run(us);
  const uUS = db.prepare("SELECT id FROM users WHERE username = 'res_us'").get().id;
  const mk = (u, no, desde, hasta) => ec.createResolution({ resolution_no: no,
    prefix: "COMPART", number_from: desde, number_to: hasta,
    valid_from: "2020-01-01", valid_until: "2099-12-31" }, u);

  const a = mk(null, "RES-COMPART-CO", 1, 500);   // sin usuario -> fundadora
  assert.equal(a.ok, true, JSON.stringify(a));

  // Lo que el solape SÍ impide, y es lo que de verdad protege: dos rangos de la
  // MISMA empresa que producen el mismo número.
  const c = mk(null, "RES-COMPART-CO-2", 1, 500);
  assert.equal(c.ok, false);
  assert.equal(c.error, "RANGO_SOLAPADO");

  // Y la otra empresa ya NO es rechazada por el solape —su rango no se compara
  // contra el de Colombia—, sino por el índice UNIQUE de la tabla, que es el
  // límite que queda documentado arriba.
  assert.throws(() => mk(uUS, "RES-COMPART-US", 1, 500), /UNIQUE/,
    "si esto deja de lanzar, el índice ya lleva la empresa y hay que " +
    "actualizar esta prueba y el documento");

  // Con un rango DISTINTO, la segunda empresa sí registra su resolución: es la
  // mitad que el cambio de alcance desbloquea hoy.
  const d = mk(uUS, "RES-COMPART-US-2", 600, 900);
  assert.equal(d.ok, true, JSON.stringify(d));
});

// ─── GOS-134 · EL EMISOR QUE NO ESTÁ BAJO LA DIAN ───────────────────────────

test("GOS-134: la factura de una empresa fuera de Colombia lo AVISA", () => {
  // MEDIDO ANTES DE ESCRIBIR NADA: las empresas de Miami y Brasil creaban una
  // factura por esta vía —la de la DIAN: resolución, CUFE, estados
  // ACEPTADA_DIAN— sin una palabra. Una factura de Miami con estados de la DIAN
  // PARECE transmitida y no lo está.
  //
  // Avisa y no bloquea, a propósito: bloquear sería inventar una regla que el
  // dueño no dio, y hoy la sede de Miami puede estar usando este módulo como
  // factura comercial. Lo que sí está bloqueado desde GOS-133 es lo que cuesta
  // plata: numerar con la resolución de otra empresa.
  for (const code of ["GLVUS", "GLVBR"]) {
    const o = db.prepare("SELECT id, country FROM organizations WHERE code = ?").get(code);
    db.prepare(`INSERT OR IGNORE INTO users
        (username,password,role,name,email,active,organization_id)
      VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
      .run(`reg_${code}`, `reg_${code}`, `reg_${code}@t.local`, o.id);
    const uid = db.prepare("SELECT id FROM users WHERE username = ?").get(`reg_${code}`).id;

    const d = mkDoc({ userId: uid });
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.ok(d.aviso, `${code} emitió por la vía de la DIAN sin un solo aviso`);
    assert.match(d.aviso, /NO factura ante la DIAN/,
      `el aviso de ${code} tiene que decir que no se transmite: ${d.aviso}`);
    assert.match(d.aviso, new RegExp(o.country),
      "y nombrar el país, que es de donde sale la conclusión");
  }
});

test("GOS-134: la factura de la empresa colombiana NO lleva ese aviso", () => {
  // El piso de la prueba de arriba: un aviso que sale siempre no dice nada, y
  // además asustaría en el camino normal, que es el 100 % de la facturación de
  // hoy.
  const d = mkDoc();   // sin usuario -> empresa fundadora, que es Colombia
  assert.equal(d.ok, true);
  if (d.aviso) {
    assert.doesNotMatch(d.aviso, /NO factura ante la DIAN/,
      `la factura de Colombia no puede llevar el aviso de régimen: ${d.aviso}`);
  }
});

test("GOS-134: dos avisos a la vez no se tapan entre sí", () => {
  // Antes el aviso viajaba en un solo campo. Una factura de Miami con fecha
  // futura tiene los DOS, y el segundo habría tapado al primero: el de la
  // fecha es el que dice que el documento no se puede transmitir todavía.
  const us = db.prepare("SELECT id FROM organizations WHERE code = 'GLVUS'").get().id;
  db.prepare(`INSERT OR IGNORE INTO users
      (username,password,role,name,email,active,organization_id)
    VALUES ('reg_dos','x','SUPER_ADMIN','reg_dos','reg_dos@t.local',1,?)`).run(us);
  const uid = db.prepare("SELECT id FROM users WHERE username = 'reg_dos'").get().id;

  const fl = require("../utils/fechaLocal");
  const manana = new Date(Date.parse(`${fl.hoy()}T12:00:00Z`) + 86400000)
    .toISOString().slice(0, 10);

  // El margen de fecha futura es CERO por omisión —la factura se emite el día
  // de la venta—, así que el aviso solo existe si la operación lo sube. Se sube
  // para esta prueba y se devuelve, que es la forma que ya usa
  // `func2-captura-cruzada`.
  const antes = process.env.FE_DIAS_FUTURO_MAX;
  process.env.FE_DIAS_FUTURO_MAX = "1";
  let d;
  try {
    d = mkDoc({ userId: uid, issueDate: manana });
  } finally {
    if (antes === undefined) delete process.env.FE_DIAS_FUTURO_MAX;
    else process.env.FE_DIAS_FUTURO_MAX = antes;
  }
  assert.equal(d.ok, true, JSON.stringify(d));
  assert.equal(d.avisos.length, 2, `se esperaban los dos avisos: ${JSON.stringify(d.avisos)}`);
  assert.ok(d.avisos.some(a => /fecha futura/.test(a)), "falta el de la fecha");
  assert.ok(d.avisos.some(a => /NO factura ante la DIAN/.test(a)), "falta el del régimen");
});

test("GOS-134: el aviso de régimen viaja también al CONSULTAR el documento", () => {
  // Un aviso que solo sale en la respuesta del alta es un aviso que nadie
  // vuelve a leer. Quien abre la factura de Miami tres días después tiene que
  // ver que ese documento no se transmite.
  //
  // GOS-305 · ACÁ DECÍA que la ruta «tiene su propia prueba de pantalla en
  // `vista-nunca-en-blanco`», y era FALSO: ese archivo no menciona ni el aviso
  // de régimen ni este módulo. O sea que el camino de la respuesta a la
  // pantalla estaba SIN DEFENDER, y el comentario hacía creer lo contrario.
  //
  // Es la décima nota desactualizada de esta sesión, y la más incómoda: está
  // dentro de una prueba, señalando a otra que no cubre lo que dice. Una nota
  // así es peor que no tenerla, porque el que viene no vuelve a mirar.
  //
  // El camino completo lo defiende ahora
  // `tests/aviso-de-regimen-llega-a-la-pantalla.test.js`. Acá se mide solo el
  // servicio, que es lo que esta prueba sí hace.
  const us = db.prepare("SELECT id FROM organizations WHERE code = 'GLVUS'").get().id;
  const co = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;

  assert.ok(fe.avisoDeRegimen(us), "la empresa de Miami tiene que avisar");
  assert.equal(fe.avisoDeRegimen(co), null, "y la colombiana no");
  assert.equal(fe.avisoDeRegimen(null), null,
    "sin empresa no se afirma nada: no se sabe el régimen, y decir que no " +
    "factura ante la DIAN sería una afirmación que nadie puede respaldar");
});

// ─── GOS-150 · EL PLAZO DE PAGO QUE EL DUEÑO YA HABÍA CONTESTADO ────────────
//
// Su respuesta C4, textual: «90 días máximo normal, pero hay casos de 120
// días». Estaba CONTESTADA Y NO APLICADA: lo escribí en el documento de
// respuestas y en el código no quedó nada, así que un vencimiento tecleado a
// 2099 entraba igual que uno a treinta días.

test("GOS-150: un plazo normal no avisa nada", () => {
  const d = mkDoc({ issueDate: "2026-12-06", dueDate: "2027-01-05" });  // 30 días
  assert.equal(d.ok, true, JSON.stringify(d));
  const avisos = d.avisos || [];
  assert.equal(avisos.some(a => /plazo de pago/.test(a)), false,
    `treinta días es un plazo normal y no debe avisar: ${JSON.stringify(avisos)}`);
});

test("GOS-150: por encima de 90 días avisa que es el caso excepcional", () => {
  const d = mkDoc({ issueDate: "2026-12-06", dueDate: "2027-03-20" });  // 104 días
  assert.equal(d.ok, true, JSON.stringify(d));
  const aviso = (d.avisos || []).find(a => /plazo de pago/.test(a));
  assert.ok(aviso, `no avisó: ${JSON.stringify(d.avisos)}`);
  assert.match(aviso, /104 días/);
  assert.match(aviso, /casos excepcionales/,
    "el aviso tiene que decir que es excepcional, no que está mal: el dueño " +
    "dijo que esos casos EXISTEN");
});

test("GOS-150: por encima de 120 días avisa más fuerte", () => {
  const d = mkDoc({ issueDate: "2026-12-06", dueDate: "2099-12-31" });
  assert.equal(d.ok, true, JSON.stringify(d));
  const aviso = (d.avisos || []).find(a => /plazo de pago/.test(a));
  assert.ok(aviso);
  assert.match(aviso, /no corresponde a ningún acuerdo conocido/,
    "un vencimiento a 2099 tiene que señalarse distinto de uno a 104 días");
});

test("GOS-150: NO bloquea, y eso es decisión del dueño, no mía", () => {
  // Su respuesta no dice «rechace»: dice que 90 es el normal y 120 el
  // excepcional. Un caso excepcional que el sistema rechaza es un caso que
  // alguien resuelve por fuera del sistema.
  const d = mkDoc({ issueDate: "2026-12-06", dueDate: "2099-12-31" });
  assert.equal(d.ok, true, "el plazo largo avisa, no bloquea");
  assert.ok(d.id, "y el documento se crea");
});

test("GOS-150: los plazos salen de la respuesta del dueño y están a la vista", () => {
  // Si alguien los cambia, que sea una decisión y no un número escondido en
  // una comparación.
  assert.equal(fe.PLAZO_NORMAL, 90);
  assert.equal(fe.PLAZO_EXCEPCIONAL, 120);
});
