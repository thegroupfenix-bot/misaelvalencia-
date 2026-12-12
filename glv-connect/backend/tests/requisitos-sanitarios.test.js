"use strict";
// GOS-226 · P2 · Requisitos sanitarios abiertos, y el expediente de un lote.
//
// EL DUEÑO PIDIÓ DOS COSAS Y ESTA PRUEBA DEFIENDE LA PRIMERA
//
// La estructura abierta: requisitos que se agregan según el destino desde el
// superadministrador y se aplican en cada operación. La segunda —cargar los
// requisitos vigentes de MENA, Argelia, China, el Golfo y los países de
// origen— no se teclea de memoria, y eso también se defiende acá: un requisito
// que trae el sistema dice de dónde salió.
//
// LAS CUATRO COSAS QUE SE MIDEN
//
//   1. EL EMPAREJAMIENTO ES EXPLÍCITO. Un requisito declara con qué prueba se
//      cumple. Emparejar por parecido de texto es cómo se da por cumplido un
//      requisito con la prueba equivocada, y entonces el dictamen no vale en
//      el puerto de llegada.
//
//   2. «FALTA» Y «NO SE MIRÓ» SON DISTINTOS. Un requisito que el sistema no
//      puede comprobar queda MANUAL, no CUMPLE. Decir «cumple» de algo que no
//      se miró es la peor respuesta posible acá.
//
//   3. UNA PRUEBA POSITIVA NO CUMPLE, y una vencida tampoco. Tener la prueba
//      hecha no es lo mismo que tenerla aprobada y vigente.
//
//   4. «SIN REQUISITOS CARGADOS» NO ES «NO EXIGE NADA», y el aviso lo dice con
//      esas palabras.

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const hr = require("../services/healthRequirements");
const fecha = require("../utils/fechaLocal");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'SAB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('SAB', 'Otra del grupo', 'PROPIA')`).run().lastInsertRowid;
})();

let seq = 0;
function usuario(org) {
  const n = `san_${++seq}`;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(n, n, `${n}@t.glv`, org).lastInsertRowid;
}
const A = usuario(ORG_A);
const B = usuario(ORG_B);

const HOY = fecha.hoy();
const EN_UN_MES = (() => {
  const d = new Date(`${HOY}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 30);
  return d.toISOString().slice(0, 10);
})();
const AYER = (() => {
  const d = new Date(`${HOY}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
})();

let LOTE;
function lote(org, { origen = "CO", destino = "DZ", cabezas = 10,
                     cuarentenaDias = null } = {}) {
  const inicio = cuarentenaDias ? AYER : null;
  const fin = cuarentenaDias ? HOY : null;
  const id = db.prepare(`INSERT INTO animal_lots
    (lot_code, species_code, head_count, origin_country, destination_country,
     quarantine_start, quarantine_end, organization_id)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(`LOT-${++seq}-${Date.now()}`, "BOV_NOVILLO", cabezas, origen, destino,
         inicio, fin, org).lastInsertRowid;
  if (cuarentenaDias && cuarentenaDias !== 1) {
    const d = new Date(`${HOY}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - cuarentenaDias);
    db.prepare("UPDATE animal_lots SET quarantine_start = ? WHERE id = ?")
      .run(d.toISOString().slice(0, 10), id);
  }
  return id;
}

before(() => {
  LOTE = lote(ORG_A, { cuarentenaDias: 21 });
});

// ─── Mantenimiento ──────────────────────────────────────────────────────────

test("las clases de requisito dicen cuáles puede comprobar el sistema", () => {
  const c = hr.clases();
  assert.ok(c.ok);
  const prueba = c.clases.find(x => x.code === "PRUEBA_DIAGNOSTICA");
  assert.equal(prueba.automatica, true);
  assert.ok(prueba.como?.includes("EXACTO"),
    "y dice CÓMO lo comprueba: un expediente que dice «cumple» sin decir " +
    "contra qué no se puede auditar");
  const cert = c.clases.find(x => x.code === "CERTIFICADO");
  assert.equal(cert.automatica, false,
    "declarar automática una clase que el sistema no sabe comprobar haría que " +
    "el expediente diga «cumple» sin haber mirado nada");
});

test("un requisito sin fuente citada se guarda Y queda marcado", () => {
  const r = hr.crearRequisito({
    origin_country: "co", destination_country: "dz",
    requirement_kind: "CERTIFICADO", name: "Certificado zoosanitario de exportación",
  }, A);
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.avisos.some(x => x.tipo === "SIN_FUENTE"),
    "el aviso viaja con la respuesta para que la pantalla lo muestre AL GUARDAR, " +
    "no en una revisión posterior que nadie hace");

  const lista = hr.requisitos({ origen: "CO", destino: "DZ" });
  const guardado = lista.requisitos.find(x => x.id === r.id);
  assert.equal(guardado.sin_fuente, true,
    "vale igual, y se VE: al revisar hay que poder distinguir lo respaldado de " +
    "lo que es de palabra");
  assert.equal(lista.sin_fuente, 1, "y se cuentan");
});

test("el país va como código, y la clase tiene que existir", () => {
  const p = hr.crearRequisito({ origin_country: "Colombia",
    destination_country: "DZ", requirement_kind: "CERTIFICADO", name: "X" }, A);
  assert.equal(p.ok, false);
  assert.equal(p.error, "PAIS_INVALIDO");

  const c = hr.crearRequisito({ origin_country: "CO", destination_country: "DZ",
    requirement_kind: "LO_QUE_SEA", name: "X" }, A);
  assert.equal(c.ok, false);
  assert.equal(c.error, "CLASE_INVALIDA");
  assert.ok(c.detail.includes("PRUEBA_DIAGNOSTICA"),
    "y el rechazo lista las clases válidas, o hay que adivinarlas");
});

test("los días no se aceptan como texto suelto", () => {
  const r = hr.crearRequisito({ origin_country: "CO", destination_country: "DZ",
    requirement_kind: "CUARENTENA", name: "Cuarentena previa",
    lead_days: "15 días" }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "DIAS_INVALIDOS",
    "«15 días» se convertiría en cero y el requisito dejaría de exigir nada");
});

test("un requisito desactivado se reactiva, no se duplica", () => {
  const r = hr.crearRequisito({ origin_country: "CO", destination_country: "CN",
    requirement_kind: "DOCUMENTO", name: "Permiso de importación del GACC",
    legal_basis: "Pendiente de citar" }, A);
  assert.ok(r.ok);

  const sinMotivo = hr.desactivarRequisito(r.id, { reason: "ya no" }, A);
  assert.equal(sinMotivo.ok, false);
  assert.equal(sinMotivo.error, "MOTIVO_REQUERIDO",
    "a partir de ahora los lotes salen sin ese requisito: alguien tendrá que " +
    "poder explicar por qué");

  assert.ok(hr.desactivarRequisito(r.id,
    { reason: "El destino lo eliminó del protocolo en 2026" }, A).ok);

  const otra = hr.crearRequisito({ origin_country: "CO", destination_country: "CN",
    requirement_kind: "DOCUMENTO", name: "Permiso de importación del GACC" }, A);
  assert.equal(otra.ok, false);
  assert.equal(otra.error, "REQUISITO_DUPLICADO");
  assert.ok(otra.detail.includes("reactívelo"),
    "crear otro partiría el histórico en dos: un lote viejo mediría contra uno " +
    "y los nuevos contra el otro");

  // Y el desactivado conserva el motivo, porque un lote embarcado bajo ese
  // requisito tiene que poder mostrar contra qué se midió.
  const fila = db.prepare("SELECT * FROM health_requirements WHERE id = ?").get(r.id);
  assert.ok(fila.deactivate_reason?.includes("protocolo"));
  assert.ok(fila.deactivated_by);
});

// ─── El expediente ──────────────────────────────────────────────────────────

test("sin requisitos cargados el aviso NO dice que el destino no exige nada", () => {
  const vacio = lote(ORG_A, { destino: "UY" });
  const e = hr.expedienteDeLote(vacio, A);
  assert.ok(e.ok, JSON.stringify(e));
  assert.equal(e.verdicto, "SIN_REQUISITOS");
  assert.ok(e.aviso.includes("NO quiere decir"),
    "«sin requisitos» y «no exige nada» son cosas distintas, y confundirlas es " +
    "cómo sale un embarque sin expediente. Vino: " + e.aviso);
});

test("una prueba se empareja por clave EXACTA, nunca por parecido", () => {
  const r = hr.crearRequisito({
    origin_country: "CO", destination_country: "DZ",
    requirement_kind: "PRUEBA_DIAGNOSTICA",
    name: "Brucelosis (Rosa de Bengala)",
    satisfies_with: "BRUCELOSIS", validity_days: 60,
    legal_basis: "Pendiente de citar con la autoridad",
  }, A);
  assert.ok(r.ok, JSON.stringify(r));

  // Una prueba de OTRA enfermedad con nombre parecido NO cumple.
  db.prepare(`INSERT INTO health_tests
    (lot_id, test_name, disease, sampled_at, result, valid_until)
    VALUES (?,?,?,?,?,?)`)
    .run(LOTE, "brucella abortus (tamizaje)", "BRUCELA", HOY, "NEGATIVO", EN_UN_MES);

  const e = hr.expedienteDeLote(LOTE, A);
  const req = e.requisitos.find(x => x.id === r.id);
  assert.equal(req.estado, "FALTA",
    "«BRUCELA» no es «BRUCELOSIS»: emparejar por parecido es cómo se da por " +
    "cumplido un requisito con la prueba equivocada");

  // Con la clave exacta, cumple.
  db.prepare(`INSERT INTO health_tests
    (lot_id, test_name, disease, sampled_at, result, valid_until, laboratory)
    VALUES (?,?,?,?,?,?,?)`)
    .run(LOTE, "Rosa de Bengala", "BRUCELOSIS", HOY, "NEGATIVO", EN_UN_MES, "LabCo");
  const e2 = hr.expedienteDeLote(LOTE, A);
  const req2 = e2.requisitos.find(x => x.id === r.id);
  assert.equal(req2.estado, "CUMPLE", JSON.stringify(req2));
  assert.ok(req2.evidencia?.includes("LabCo"),
    "y dice CONTRA QUÉ cumple: un «cumple» sin evidencia no se puede auditar");
});

test("una prueba positiva no cumple, y una vencida tampoco", () => {
  const l = lote(ORG_A, { destino: "AE" });
  const r = hr.crearRequisito({
    origin_country: "CO", destination_country: "AE",
    requirement_kind: "PRUEBA_DIAGNOSTICA", name: "Tuberculosis",
    satisfies_with: "TUBERCULOSIS", legal_basis: "Pendiente de citar",
  }, A);
  assert.ok(r.ok);

  db.prepare(`INSERT INTO health_tests
    (lot_id, test_name, disease, sampled_at, result, valid_until)
    VALUES (?,?,?,?,?,?)`)
    .run(l, "Tuberculina", "TUBERCULOSIS", HOY, "POSITIVO", EN_UN_MES);
  let e = hr.expedienteDeLote(l, A);
  let req = e.requisitos.find(x => x.id === r.id);
  assert.equal(req.estado, "FALTA",
    "tener la prueba HECHA no es tenerla aprobada: un positivo es lo contrario " +
    "de cumplir");
  assert.ok(req.motivo.includes("POSITIVO"),
    "y el motivo dice el resultado que vino, para no tener que ir a buscarlo");

  // Ahora una negativa pero vencida para la fecha de embarque.
  db.prepare("DELETE FROM health_tests WHERE lot_id = ?").run(l);
  db.prepare(`INSERT INTO health_tests
    (lot_id, test_name, disease, sampled_at, result, valid_until)
    VALUES (?,?,?,?,?,?)`)
    .run(l, "Tuberculina", "TUBERCULOSIS", AYER, "NEGATIVO", AYER);
  e = hr.expedienteDeLote(l, A, { fechaEmbarque: EN_UN_MES });
  req = e.requisitos.find(x => x.id === r.id);
  assert.equal(req.estado, "VENCIDO",
    "una prueba vencida a la fecha de embarque no sirve, y VENCIDO no es lo " +
    "mismo que FALTA: una se renueva, la otra se hace por primera vez");
});

test("lo que el sistema no puede comprobar queda MANUAL, no CUMPLE", () => {
  const l = lote(ORG_A, { destino: "SA" });
  hr.crearRequisito({ origin_country: "CO", destination_country: "SA",
    requirement_kind: "CERTIFICADO", name: "Certificado halal",
    legal_basis: "Pendiente de citar" }, A);
  // Y una prueba diagnóstica SIN clave de verificación: tampoco se adivina.
  const sinClave = hr.crearRequisito({ origin_country: "CO", destination_country: "SA",
    requirement_kind: "PRUEBA_DIAGNOSTICA", name: "Lengua azul" }, A);
  assert.ok(sinClave.ok);
  assert.ok(sinClave.avisos.some(x => x.tipo === "SIN_CLAVE"),
    "al guardarlo tiene que avisar que sin clave queda manual");

  const e = hr.expedienteDeLote(l, A);
  assert.equal(e.cumplen, 0);
  assert.equal(e.manuales, 2);
  assert.equal(e.verdicto, "FALTA_VERIFICACION_HUMANA",
    "el veredicto NO puede ser «completo»: el sistema no se puede atribuir una " +
    "firma que no dio");
  assert.ok(e.aviso.includes("una persona"),
    "y el aviso dice que los tiene que verificar una persona");
});

test("la cuarentena y la identificación sí se comprueban solas", () => {
  const l = lote(ORG_A, { destino: "KW", cabezas: 5, cuarentenaDias: 21 });
  hr.crearRequisito({ origin_country: "CO", destination_country: "KW",
    requirement_kind: "CUARENTENA", name: "Cuarentena previa al embarque",
    lead_days: 21, legal_basis: "Pendiente de citar" }, A);
  hr.crearRequisito({ origin_country: "CO", destination_country: "KW",
    requirement_kind: "IDENTIFICACION", name: "Identificación individual",
    legal_basis: "Pendiente de citar" }, A);

  let e = hr.expedienteDeLote(l, A);
  const cuar = e.requisitos.find(x => x.requirement_kind === "CUARENTENA");
  assert.equal(cuar.estado, "CUMPLE", JSON.stringify(cuar));
  assert.ok(cuar.evidencia.includes("21"));

  const ident = e.requisitos.find(x => x.requirement_kind === "IDENTIFICACION");
  assert.equal(ident.estado, "FALTA");
  assert.ok(ident.motivo.includes("5 sin identificar") || ident.motivo.includes("5"),
    "y dice CUÁNTOS faltan: «falta identificación» obliga a contarlos a mano. " +
    "Vino: " + ident.motivo);
  assert.equal(e.verdicto, "INCOMPLETO");

  // Identificados los cinco, cumple.
  for (let i = 0; i < 5; i++) {
    db.prepare(`INSERT INTO animal_individuals (lot_id, tag_number)
      VALUES (?,?)`).run(l, `CHAPETA-${i}`);
  }
  e = hr.expedienteDeLote(l, A);
  assert.equal(e.requisitos.find(x => x.requirement_kind === "IDENTIFICACION").estado,
    "CUMPLE");
});

test("una cuarentena más corta que la exigida no cumple", () => {
  const l = lote(ORG_A, { destino: "QA", cuarentenaDias: 7 });
  hr.crearRequisito({ origin_country: "CO", destination_country: "QA",
    requirement_kind: "CUARENTENA", name: "Cuarentena de 30 días",
    lead_days: 30, legal_basis: "Pendiente de citar" }, A);
  const e = hr.expedienteDeLote(l, A);
  const c = e.requisitos[0];
  assert.equal(c.estado, "FALTA");
  assert.ok(c.motivo.includes("7") && c.motivo.includes("30"),
    "el motivo dice los días que hubo y los que se exigen: así se sabe cuántos " +
    "faltan sin calcularlo. Vino: " + c.motivo);
});

test("un lote sin ruta lo dice en vez de salir «sin requisitos»", () => {
  const id = db.prepare(`INSERT INTO animal_lots
    (lot_code, species_code, head_count, organization_id)
    VALUES (?,?,?,?)`).run(`LOT-SR-${Date.now()}`, "BOV_NOVILLO", 3, ORG_A)
    .lastInsertRowid;
  const e = hr.expedienteDeLote(id, A);
  assert.equal(e.verdicto, "SIN_RUTA");
  assert.ok(e.aviso.includes("Complete la ruta"),
    "sin origen ni destino, «sin requisitos» no significa «no exige nada»");
});

// ─── Aislamiento ────────────────────────────────────────────────────────────

test("el expediente de un lote ajeno no se entrega", () => {
  const e = hr.expedienteDeLote(LOTE, B);
  assert.equal(e.ok, false);
  assert.equal(e.error, "NO_ENCONTRADO",
    "el expediente sanitario de un lote de otra empresa dice con qué clientes " +
    "y a qué destinos trabaja");
});

test("los requisitos SÍ son comunes a las tres empresas, y es a propósito", () => {
  // Un requisito es lo que exige una autoridad, no un dato de la empresa: las
  // tres que exporten de Colombia a Argelia enfrentan los mismos. Separarlos
  // haría que cada una mantuviera su copia, y la copia que nadie actualiza es
  // la que embarca mal.
  const desdeB = hr.requisitos({ origen: "CO", destino: "DZ" });
  assert.ok(desdeB.total > 0,
    "la empresa B tiene que ver los requisitos de la ruta: son norma, no dato " +
    "comercial");
});
