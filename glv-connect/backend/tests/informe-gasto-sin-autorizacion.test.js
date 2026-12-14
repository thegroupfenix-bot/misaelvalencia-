"use strict";
// GOS-90 · El informe a recursos humanos y a seguridad.
//
// > «Las dos opciones, documento o nómina, pero debe generar informe a
// >  recursos humanos y seguridad hasta pasar a descargos, y agregar
// >  justificación en novedad si no fue autorizada.»           (respuesta 23)
//
// Un gasto sin autorización que queda a cargo de una persona no es solo una
// cuenta por cobrar: es el inicio de un proceso disciplinario.
//
// LO QUE MEDÍ Y NO INVENTÉ
//
// El catálogo de cargos tiene DIRECCION, COMERCIAL, OPERACIONES, FINANZAS,
// CUMPLIMIENTO, MEDIA y SANIDAD. **No hay recursos humanos ni seguridad.**
// Crear un área es crear estructura de la empresa, así que es decisión del
// dueño; lo que hago es dejar el informe construido y DECIR que no llegó.

process.env.DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const avisos = require("../services/avisos");

const ORG = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
let seq = 0;

function cargo(area, code, rol) {
  const ya = db.prepare("SELECT id FROM positions WHERE code = ?").get(code);
  if (ya) return ya.id;
  return db.prepare(`INSERT INTO positions (code, name, area, default_role, active)
    VALUES (?,?,?,?,1)`).run(code, code, area, rol).lastInsertRowid;
}
function usuario(nombre, cargoId, rol, org = ORG) {
  const u = `inf_${nombre}_${++seq}`;
  db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,position_id)
    VALUES (?,'x',?,?,?,1,?,?)`)
    .run(u, rol, nombre, `${u}@t.local`, org, cargoId);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}

// ─── Lo que el catálogo NO tiene, medido ───────────────────────────────────

test("el catálogo trae recursos humanos y seguridad, y el informe llega", () => {
  // GOS-91 · ESTA PRUEBA SE DIO VUELTA, Y ES COMO TENÍA QUE PASAR.
  //
  // Ayer afirmaba lo contrario: que las dos áreas NO existían. Era una
  // medición honesta —el catálogo tenía siete áreas y ninguna era esta— y
  // llevaba escrita su propia instrucción: «si algún día existen, esta prueba
  // falla y hay que quitar el aviso de que no llegó».
  //
  // El dueño contestó «sí, crea las áreas», se crearon, y la prueba falló
  // exactamente como estaba previsto. No se borró: se invirtió, que es lo que
  // deja constancia de que la decisión se tomó y cuándo.
  assert.equal(avisos.areaExiste("RECURSOS_HUMANOS"), true);
  assert.equal(avisos.areaExiste("SEGURIDAD"), true);
});

test("el jefe de cada área nueva recibe el informe del gasto sin autorización", () => {
  // Es lo que la respuesta 23 pedía y lo que ayer no llegaba a nadie.
  //
  // Y no hace falta nivel alto para recibirlo: `jefesDelArea` elige el nivel
  // MÁS ALTO DENTRO DEL ÁREA, así que el jefe de seguridad lo recibe aunque su
  // rol sea AGENTE —es el más alto de su área porque es el único—. Por eso el
  // cargo se creó conservador: el nivel del rol es una concesión de acceso, y
  // otorgar de más por comodidad es un defecto.
  const cargoRh = db.prepare(
    "SELECT id FROM positions WHERE code = 'DIRECTOR_RECURSOS_HUMANOS'").get().id;
  const cargoSeg = db.prepare(
    "SELECT id FROM positions WHERE code = 'JEFE_SEGURIDAD'").get().id;

  const dirRh = usuario("dir_rh", cargoRh, "DIRECTIVO");
  const jefeSeg = usuario("jefe_seg", cargoSeg, "AGENTE");

  for (const [area, esperado] of [["RECURSOS_HUMANOS", dirRh],
                                  ["SEGURIDAD", jefeSeg]]) {
    const r = avisos.avisarAlArea({ areaCode: area, organizationId: ORG,
      kind: "CAJA_GASTO_SIN_AUTORIZACION",
      title: "Gasto sin autorización", body: "cuerpo" });
    assert.ok(r.notificados.some(n => n.id === esperado),
      `el informe no llegó al jefe de ${area}: ${JSON.stringify(r)}`);
    assert.equal(r.motivo, undefined, "ya no debería haber motivo de fallo");
  }
});

test("el analista de recursos humanos NO recibe el informe: lo recibe su jefe", () => {
  // El área tiene dos cargos de niveles distintos, y el informe disciplinario
  // va al jefe. Es la misma regla de la respuesta 3: contabilidad le confirma
  // al JEFE del área, y este decide si lo comparte con su personal.
  const cargoAnalista = db.prepare(
    "SELECT id FROM positions WHERE code = 'ANALISTA_RECURSOS_HUMANOS'").get().id;
  const analista = usuario("analista_rh", cargoAnalista, "AGENTE");

  const ids = avisos.jefesDelArea("RECURSOS_HUMANOS", ORG).map(u => u.id);
  assert.ok(!ids.includes(analista),
    "el analista no es jefe del área: el informe va a su jefe, que decide si " +
    "lo comparte");
});

// ─── El ayudante compartido ────────────────────────────────────────────────

test("distingue «el área no existe» de «el área no tiene jefe»", () => {
  // Son dos problemas y se arreglan distinto: uno hay que crearlo, al otro hay
  // que asignarle alguien. Un solo «no se pudo» obligaría a averiguar cuál.
  const sinArea = avisos.avisarAlArea({ areaCode: "AREA_INVENTADA",
    organizationId: ORG, kind: "X", title: "t", body: "b" });
  assert.deepEqual(sinArea.notificados, []);
  assert.equal(sinArea.motivo, "AREA_NO_EXISTE");

  // Un área que existe —tiene cargos— pero sin nadie que los ocupe.
  cargo("AREA_VACIA_90", "CARGO_VACIO_90", "DIRECTOR");
  const vacia = avisos.avisarAlArea({ areaCode: "AREA_VACIA_90",
    organizationId: ORG, kind: "X", title: "t", body: "b" });
  assert.deepEqual(vacia.notificados, []);
  assert.equal(vacia.motivo, "AREA_SIN_JEFE");

  const sin = avisos.avisarAlArea({ areaCode: null, organizationId: ORG,
    kind: "X", title: "t", body: "b" });
  assert.equal(sin.motivo, "SIN_AREA");
});

test("cuando el área sí resuelve, el aviso queda en el buzón", () => {
  const c = cargo("AREA_CON_JEFE_90", "JEFE_90", "DIRECTOR");
  const jefe = usuario("jefe90", c, "DIRECTOR");

  const r = avisos.avisarAlArea({ areaCode: "AREA_CON_JEFE_90",
    organizationId: ORG, kind: "PRUEBA_90",
    title: "Título", body: "Cuerpo del aviso" });

  assert.ok(r.notificados.some(n => n.id === jefe), JSON.stringify(r));
  const fila = db.prepare(
    "SELECT title, body FROM authority_notices WHERE user_id = ? AND notice_kind = 'PRUEBA_90'")
    .get(jefe);
  assert.equal(fila.title, "Título");
  assert.equal(fila.body, "Cuerpo del aviso");
});

test("el jefe de otra empresa no recibe el aviso", () => {
  const otra = db.prepare("SELECT id FROM organizations WHERE code='GLVBR'").get().id;
  const c = cargo("AREA_FRONTERA_90", "JEFE_FRONT_90", "DIRECTOR");
  const deOtra = usuario("jefe_br90", c, "DIRECTOR", otra);

  const r = avisos.avisarAlArea({ areaCode: "AREA_FRONTERA_90",
    organizationId: ORG, kind: "X", title: "t", body: "b" });
  assert.ok(!r.notificados.some(n => n.id === deOtra));
});

// ─── Y que el cuerpo viva en UN solo sitio ─────────────────────────────────

test("`jefesDelArea` no está copiada en dos servicios", () => {
  // GOS-89 la escribió dentro de `supplierInvoices.js`. La caja menor necesita
  // lo mismo, y copiarla habría sido la sexta duplicación que este repositorio
  // paga: siete copias de la condición de vigencia, veintitrés del año del
  // consecutivo, cinco del filtro de alcance, seis sembradores de despacho.
  //
  // Se movió ANTES de que hubiera dos, no después.
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = path.join(__dirname, "..", "services");
  const copias = fs.readdirSync(dir)
    .filter(f => f.endsWith(".js") && f !== "avisos.js")
    .filter(f => /function\s+jefesDelArea/.test(
      fs.readFileSync(path.join(dir, f), "utf8")));

  assert.deepEqual(copias, [],
    "El cuerpo de `jefesDelArea` vive en `services/avisos.js`. Estos archivos " +
    `tienen su propia copia: ${copias.join(", ")}`);
});
