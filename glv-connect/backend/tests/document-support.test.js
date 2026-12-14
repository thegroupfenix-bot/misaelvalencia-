"use strict";
// Soportes documentales — emisión, copias, distribución y reimpresión.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-docsup";

const db = require("../db/database");
const ds = require("../services/documentSupport");

let seq = 0;
const emitir = (over = {}) => ds.issue({
  docKind: "TIQUETE_BASCULA", docNumber: `TQ-${++seq}`,
  sourceEntity: "weight_ticket", sourceId: seq,
  title: "Tiquete de báscula", content: { neto: 33700 }, ...over });

// ─── Plantillas ──────────────────────────────────────────────────────────────

test("hay plantillas para los soportes de la operación", () => {
  const kinds = db.prepare("SELECT doc_kind FROM doc_templates").all().map(t => t.doc_kind);
  for (const k of ["TIQUETE_BASCULA", "ORDEN_CARGUE", "PLANILLA_DESPACHO", "PASE_SALIDA",
                   "PERMISO_TRABAJO", "ENTREGA_EPP", "REMESA_TERRESTRE", "ACTA_DESCARGUE"]) {
    assert.ok(kinds.includes(k), `falta la plantilla ${k}`);
  }
});

test("toda plantilla declara al menos el original", () => {
  for (const t of ds.listTemplates()) {
    assert.ok(t.copies.length >= 1, `${t.doc_kind} sin copias`);
    assert.match(t.copies[0].label, /ORIGINAL/);
  }
});

test("las copias se numeran en orden", () => {
  for (const t of ds.listTemplates()) {
    t.copies.slice(1).forEach((c, i) => {
      assert.equal(c.label, `COPIA ${i + 1}`, `${t.doc_kind} numera mal sus copias`);
    });
  }
});

test("toda copia dice quién la recibe", () => {
  for (const t of ds.listTemplates()) {
    for (const c of t.copies) assert.ok(c.holder, `${t.doc_kind}: copia sin destinatario`);
  }
});

test("el tiquete de báscula lleva cuatro ejemplares", () => {
  const t = ds.listTemplates().find(x => x.doc_kind === "TIQUETE_BASCULA");
  assert.equal(t.copies.length, 4);
  assert.deepEqual(t.copies.map(c => c.holder),
    ["Cliente", "Conductor", "Portería", "Archivo"]);
});

test("los soportes de seguridad y salud se conservan veinte años", () => {
  for (const k of ["PERMISO_TRABAJO", "ENTREGA_EPP", "REPORTE_ACCIDENTE"]) {
    const t = db.prepare("SELECT retention_years FROM doc_templates WHERE doc_kind = ?").get(k);
    assert.equal(t.retention_years, 20, `${k} debe conservarse veinte años`);
  }
});

test("los soportes que se firman declaran quién firma", () => {
  for (const t of ds.listTemplates()) {
    if (t.requires_signature) {
      assert.ok(t.signers.length >= 1, `${t.doc_kind} exige firma pero no dice quién`);
    }
  }
});

test("toda plantilla declara a qué áreas se reporta", () => {
  for (const t of ds.listTemplates()) {
    assert.ok(t.areas.length >= 1, `${t.doc_kind} no se reporta a nadie`);
  }
});

// ─── Emisión ─────────────────────────────────────────────────────────────────

test("emitir deja guía con consecutivo del año", () => {
  const r = emitir();
  assert.equal(r.ok, true);
  assert.match(r.issuance_code, /^SOP-\d{4}-\d{6}$/);
});

test("los consecutivos de guía avanzan de uno en uno", () => {
  const a = Number(emitir().issuance_code.split("-").pop());
  const b = Number(emitir().issuance_code.split("-").pop());
  assert.equal(b, a + 1);
});

test("la emisión copia los ejemplares de la plantilla", () => {
  const r = emitir();
  assert.equal(r.copies.length, 4);
  assert.equal(r.copies[0].label, "ORIGINAL");
});

test("la emisión notifica a las áreas de la plantilla", () => {
  const r = emitir();
  const d = db.prepare("SELECT area_code FROM doc_distributions WHERE issuance_id = ?").all(r.id);
  assert.equal(d.length, r.areas.length);
  assert.ok(d.map(x => x.area_code).includes("OPP"));
});

test("se pueden agregar áreas adicionales al emitir", () => {
  const r = emitir({ extraAreas: ["SEG", "DIR"] });
  assert.ok(r.areas.includes("SEG"));
  assert.ok(r.areas.includes("DIR"));
});

test("un área repetida no se notifica dos veces", () => {
  const r = emitir({ extraAreas: ["OPP", "OPP"] });
  const n = db.prepare(
    "SELECT COUNT(*) c FROM doc_distributions WHERE issuance_id = ? AND area_code = 'OPP'").get(r.id).c;
  assert.equal(n, 1);
});

test("el contenido deja resumen criptográfico para verificar alteración", () => {
  const r = emitir({ content: { neto: 33700, placa: "WGY123" } });
  assert.equal(r.content_hash.length, 64);
});

test("contenidos distintos dan resúmenes distintos", () => {
  const a = ds.contentHash({ neto: 33700 });
  const b = ds.contentHash({ neto: 33701 });
  assert.notEqual(a, b);
});

test("el mismo contenido da el mismo resumen", () => {
  assert.equal(ds.contentHash({ a: 1, b: 2 }), ds.contentHash({ a: 1, b: 2 }));
});

test("un tipo de soporte sin plantilla se rechaza", () => {
  const r = ds.issue({ docKind: "INVENTADO", title: "x" });
  assert.equal(r.error, "TEMPLATE_NOT_FOUND");
});

test("emitir exige título", () => {
  assert.equal(ds.issue({ docKind: "TIQUETE_BASCULA" }).error, "TITLE_REQUIRED");
});

test("la emisión informa la firma requerida", () => {
  const r = ds.issue({ docKind: "PERMISO_TRABAJO", title: "Permiso en alturas" });
  assert.equal(r.requires_signature, true);
  assert.ok(r.signers.length >= 2);
});

// ─── Reimpresión ─────────────────────────────────────────────────────────────

test("reimprimir sin motivo se rechaza", () => {
  const r = emitir();
  const x = ds.reprint({ issuanceId: r.id });
  assert.equal(x.error, "REASON_REQUIRED");
  assert.match(x.detail, /no se puede explicar/);
});

test("reimprimir con motivo queda registrado", () => {
  const r = emitir();
  assert.equal(ds.reprint({ issuanceId: r.id, reason: "Copia extraviada" }).ok, true);
  const f = ds.getIssuance(r.id);
  assert.equal(f.reprints.length, 1);
  assert.equal(f.reprints[0].reason, "Copia extraviada");
  assert.equal(f.reprinted_count, 1);
});

test("cada reimpresión suma al contador", () => {
  const r = emitir();
  for (let i = 0; i < 3; i++) ds.reprint({ issuanceId: r.id, reason: `motivo ${i}` });
  assert.equal(ds.getIssuance(r.id).reprinted_count, 3);
});

test("un soporte anulado no se reimprime", () => {
  const r = emitir();
  ds.voidIssuance({ issuanceId: r.id, reason: "Error de digitación" });
  assert.equal(ds.reprint({ issuanceId: r.id, reason: "x" }).error, "ISSUANCE_VOIDED");
});

test("las reimpresiones repetidas se pueden revisar", () => {
  const r = emitir();
  for (let i = 0; i < 4; i++) ds.reprint({ issuanceId: r.id, reason: `vez ${i}` });
  assert.ok(ds.suspiciousReprints(3).some(x => x.id === r.id));
});

test("un soporte con pocas reimpresiones no se marca", () => {
  const r = emitir();
  ds.reprint({ issuanceId: r.id, reason: "una vez" });
  assert.ok(!ds.suspiciousReprints(3).some(x => x.id === r.id));
});

test("reimprimir un soporte inexistente devuelve error", () => {
  assert.equal(ds.reprint({ issuanceId: 999999, reason: "x" }).error, "ISSUANCE_NOT_FOUND");
});

// ─── Anulación ───────────────────────────────────────────────────────────────

test("anular exige motivo", () => {
  const r = emitir();
  assert.equal(ds.voidIssuance({ issuanceId: r.id }).error, "REASON_REQUIRED");
});

test("un soporte anulado conserva su motivo y no se borra", () => {
  const r = emitir();
  ds.voidIssuance({ issuanceId: r.id, reason: "Peso mal digitado" });
  const f = ds.getIssuance(r.id);
  assert.equal(f.status, "ANULADO");
  assert.equal(f.void_reason, "Peso mal digitado");
  assert.ok(f.id, "el soporte sigue existiendo");
});

test("un soporte anulado no se anula dos veces", () => {
  const r = emitir();
  ds.voidIssuance({ issuanceId: r.id, reason: "primera" });
  assert.equal(ds.voidIssuance({ issuanceId: r.id, reason: "segunda" }).error, "ALREADY_VOIDED");
});

// ─── Distribución ────────────────────────────────────────────────────────────

test("las áreas quedan pendientes de acuse al emitir", () => {
  const r = emitir();
  const p = ds.pendingForArea("OPP");
  assert.ok(p.some(x => x.id === r.id));
});

test("acusar recibo saca el soporte de pendientes", () => {
  const r = emitir();
  assert.equal(ds.acknowledge({ issuanceId: r.id, areaCode: "OPP" }).ok, true);
  assert.ok(!ds.pendingForArea("OPP").some(x => x.id === r.id));
});

test("no se acusa dos veces", () => {
  const r = emitir();
  ds.acknowledge({ issuanceId: r.id, areaCode: "OPP" });
  assert.equal(ds.acknowledge({ issuanceId: r.id, areaCode: "OPP" }).error, "ALREADY_ACKNOWLEDGED");
});

test("no se acusa por un área que no fue notificada", () => {
  const r = emitir();
  assert.equal(ds.acknowledge({ issuanceId: r.id, areaCode: "NO_EXISTE" }).error,
    "DISTRIBUTION_NOT_FOUND");
});

test("un soporte anulado no aparece en pendientes", () => {
  const r = emitir();
  ds.voidIssuance({ issuanceId: r.id, reason: "x" });
  assert.ok(!ds.pendingForArea("OPP").some(x => x.id === r.id));
});

// ─── Trazabilidad por entidad ────────────────────────────────────────────────

test("se consultan todos los soportes de una entidad", () => {
  ds.issue({ docKind: "ORDEN_CARGUE", sourceEntity: "dispatch", sourceId: 777,
    title: "Orden de cargue" });
  ds.issue({ docKind: "PLANILLA_DESPACHO", sourceEntity: "dispatch", sourceId: 777,
    title: "Planilla" });
  ds.issue({ docKind: "PASE_SALIDA", sourceEntity: "dispatch", sourceId: 777,
    title: "Pase de salida" });
  const r = ds.issuancesOf("dispatch", 777);
  assert.equal(r.length, 3);
  assert.ok(r.map(x => x.doc_kind).includes("PASE_SALIDA"));
});

test("los soportes de otra entidad no se mezclan", () => {
  ds.issue({ docKind: "ORDEN_CARGUE", sourceEntity: "dispatch", sourceId: 888, title: "x" });
  assert.equal(ds.issuancesOf("dispatch", 888).length, 1);
});

test("una entidad sin soportes devuelve lista vacía", () => {
  assert.deepEqual(ds.issuancesOf("dispatch", 999999), []);
});

test("el detalle trae copias, distribución y reimpresiones", () => {
  const r = emitir();
  ds.reprint({ issuanceId: r.id, reason: "prueba" });
  const f = ds.getIssuance(r.id);
  assert.equal(f.copies.length, 4);
  assert.ok(f.distributions.length >= 3);
  assert.equal(f.reprints.length, 1);
});

test("el detalle de un soporte inexistente es nulo", () => {
  assert.equal(ds.getIssuance(999999), null);
});

// Cada plantilla debe poder emitirse sin romperse.
for (const t of ds.listTemplates()) {
  test(`el soporte ${t.doc_kind} se emite correctamente`, () => {
    const r = ds.issue({ docKind: t.doc_kind, title: t.name, sourceId: 1,
      sourceEntity: "prueba", content: { k: t.doc_kind } });
    assert.equal(r.ok, true);
    assert.equal(r.copies.length, t.copies.length);
    assert.ok(r.areas.length >= 1);
  });
}

// ─── GOS-135 · LA PLANTILLA POR TIPO DE DOCUMENTO Y POR ENTIDAD ─────────────
//
// El dueño: «no una plantilla con el logo cambiado: un documento de Brasil
// lleva otros campos obligatorios que uno de Colombia».

test("GOS-135: sin excepción, la entidad usa la plantilla general", () => {
  // El piso de todo lo demás, y la mitad que protege lo que ya funciona: si
  // esto se rompe, los catorce tipos de soporte cambian de comportamiento.
  const br = db.prepare("SELECT id FROM organizations WHERE code = 'GLVBR'").get().id;
  const t = ds.plantillaPara("ACTA_RECIBO", br);
  assert.equal(t.plantilla_origen, "GENERAL");
  assert.equal(t.override_id, null);
  assert.equal(t.copies_json, ds.plantillaPara("ACTA_RECIBO", null).copies_json);
});

test("GOS-135: la entidad declara solo lo que cambia y hereda el resto", () => {
  const br = db.prepare("SELECT id FROM organizations WHERE code = 'GLVBR'").get().id;
  const general = ds.plantillaPara("ACTA_DESCARGUE", null);

  const r = ds.registrarPlantillaDeEntidad({ docKind: "ACTA_DESCARGUE",
    organizationId: br,
    cambios: { signers_json: ["Pelo cliente", "Motorista"], retention_years: 10 } });
  assert.equal(r.ok, true, JSON.stringify(r));

  const t = ds.plantillaPara("ACTA_DESCARGUE", br);
  assert.equal(t.plantilla_origen, "ENTIDAD");
  assert.equal(t.retention_years, 10, "lo declarado manda");
  assert.deepEqual(JSON.parse(t.signers_json), ["Pelo cliente", "Motorista"]);
  assert.equal(t.copies_json, general.copies_json,
    "y lo NO declarado se hereda: una plantilla sin copias no se puede emitir");
  assert.equal(t.name, general.name);
});

test("GOS-135: una excepción vacía se rechaza", () => {
  // Una fila que no cambia nada hace creer que la entidad tiene plantilla
  // propia cuando no la tiene, y eso es exactamente la clase de afirmación
  // falsa que este sistema ya pagó con la tabla de documentos.
  const us = db.prepare("SELECT id FROM organizations WHERE code = 'GLVUS'").get().id;
  const r = ds.registrarPlantillaDeEntidad({ docKind: "ACTA_RECIBO",
    organizationId: us, cambios: {} });
  assert.equal(r.ok, false);
  assert.equal(r.error, "SIN_CAMBIOS");
});

test("GOS-135: una excepción sin entidad se rechaza", () => {
  const r = ds.registrarPlantillaDeEntidad({ docKind: "ACTA_RECIBO",
    organizationId: null, cambios: { retention_years: 3 } });
  assert.equal(r.ok, false);
  assert.equal(r.error, "ORGANIZACION_REQUERIDA");
});

// ─── La base legal que NO aplica ────────────────────────────────────────────

test("GOS-135: la base legal colombiana NO se da por buena en otro país", () => {
  // EL DEFECTO, LATENTE Y COMPROBABLE: cuatro plantillas citan normas o
  // deberes COLOMBIANOS —el Decreto 1072, el RNDC, el plazo de la ARL, los
  // veinte años de los EPP— y un documento emitido por la empresa de Brasil o
  // la de Miami heredaba la cita. Hoy ninguna pantalla la imprime, así que es
  // latente, y lo digo así en vez de inflarlo.
  const br = db.prepare("SELECT id FROM organizations WHERE code = 'GLVBR'").get().id;
  const co = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;

  const colombiana = ds.plantillaPara("PERMISO_TRABAJO", co);
  assert.equal(colombiana.base_legal_aplica, true,
    "en Colombia el Decreto 1072 sí aplica");
  assert.equal(colombiana.aviso_base_legal, undefined);

  const brasilena = ds.plantillaPara("PERMISO_TRABAJO", br);
  assert.equal(brasilena.base_legal_aplica, false);
  assert.match(brasilena.aviso_base_legal, /NO le aplica/);
  assert.match(brasilena.aviso_base_legal, /BR/,
    "el aviso nombra el país de la entidad, que es de donde sale la conclusión");
});

test("GOS-135: una base legal que no es de ningún país aplica en todos", () => {
  // «Prueba del estado de la carga; base del reclamo por faltante» dice PARA
  // QUÉ sirve el papel, no qué norma lo exige. Marcar eso como colombiano
  // habría ensanchado la marca hasta que no signifique nada.
  const br = db.prepare("SELECT id FROM organizations WHERE code = 'GLVBR'").get().id;
  const t = ds.plantillaPara("TIQUETE_BASCULA", br);
  assert.ok(t.legal_basis, "esta plantilla sí trae base legal");
  assert.equal(t.legal_basis_country, null, "y no es de ningún país");
  assert.equal(t.base_legal_aplica, true);
});

test("GOS-135: la entidad puede registrar SU base legal y entonces sí aplica", () => {
  // La salida del defecto de arriba, y la que el dueño pidió: la entidad
  // declara la suya. El sistema no la inventa —no sé la norma brasileña— pero
  // deja registrarla y entonces deja de avisar.
  const br = db.prepare("SELECT id FROM organizations WHERE code = 'GLVBR'").get().id;
  const r = ds.registrarPlantillaDeEntidad({ docKind: "PERMISO_TRABAJO",
    organizationId: br,
    cambios: { legal_basis: "NR-33 e NR-35", legal_basis_country: "BR" } });
  assert.equal(r.ok, true, JSON.stringify(r));

  const t = ds.plantillaPara("PERMISO_TRABAJO", br);
  assert.equal(t.legal_basis, "NR-33 e NR-35");
  assert.equal(t.base_legal_aplica, true);
  assert.equal(t.aviso_base_legal, undefined);

  // Y la de Colombia no se movió: la excepción es de una entidad, no del tipo.
  const co = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;
  assert.match(ds.plantillaPara("PERMISO_TRABAJO", co).legal_basis, /Decreto 1072/);
});
