"use strict";
// ─── GOS-479 · RETIRAR UN TIPO DE CREDENCIAL DE VERDAD REVOCA ───────────────
//
// EL DEFECTO, Y POR QUÉ ES DEL PEOR TIPO
//
// `prof_credential_kinds` tiene una columna `habilita`: el tipo de credencial
// que FACULTA A FIRMAR. La ruta que vuelve un tipo oficial o lo retira está
// guardada por `management.APROBAR` y su propio aviso dice «RETIRADO lo saca
// del menú».
//
// Lo sacaba del menú y NO REVOCABA NADA. Las tres consultas que deciden si
// alguien puede firmar buscaban el tipo por CÓDIGO y no miraban el estado:
//
//   · `adornar` → `sirve_para_firmar`
//   · `habilitanteDe` → la puerta que llama el dictamen veterinario
//   · `bloqueoPorVencimiento` → la que dice «puede trabajar»
//
// Es decir: un administrador retiraba un tipo de credencial —porque el gremio
// perdió la acreditación, porque el título dejó de existir, por lo que sea—,
// el sistema le mostraba el tipo fuera del menú, y los veterinarios seguían
// firmando dictámenes con él. El botón guardado era decorativo.
//
// Esa es la clase de defecto que importa: no es que falte un control, es que
// hay un control que PARECE estar y no está. Nadie va a buscar el agujero
// donde ya hay un candado puesto.
//
// LO QUE ESTE ARCHIVO DEFIENDE, Y EN LAS DOS DIRECCIONES
//
//   1. CONTROL POSITIVO PRIMERO. Con el tipo ACTIVO sí se puede firmar. Sin
//      esto, las demás pruebas pasarían con el camino entero roto —es el error
//      que cometí en GOS-421 y en la prueba del balance: afirmar «no aparece»
//      contra la nada.
//   2. RETIRADO NO HABILITA, por las tres puertas.
//   3. SE PUEDE DESHACER. Volverlo ACTIVO devuelve la facultad: si retirar
//      fuera irreversible, un clic equivocado dejaría a la empresa sin poder
//      firmar nada y el administrador acabaría desactivando el control.
//   4. EL MOTIVO NO MIENTE. A quien tiene una credencial de un tipo retirado
//      no se le dice «no tiene registrada ninguna credencial», porque sí la
//      tiene y mandarlo a registrarla otra vez no arregla nada.
//   5. LO YA FIRMADO SIGUE FIRMADO. Retirar un tipo decide de aquí en
//      adelante; reescribir el pasado por un cambio de catálogo de hoy es lo
//      que haría indefendible un dictamen viejo.
//   6. `habilita` NO LO PONE CUALQUIERA. Proponer un tipo está abierto a
//      propósito, pero el campo que faculta a firmar solo lo pone quien podría
//      aprobarlo.
//
// LO QUE NO DECIDO ACÁ: si un tipo PROPUESTO habilita mientras espera
// aprobación. Eso es regla del negocio y el dueño dijo «no asumas reglas sin
// antes preguntar». Queda como pregunta abierta y hoy sigue habilitando.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-tipo-retirado";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const cred = require("../services/credentials");

let srv;
before(async () => { srv = (await H.start(H.makeApp())).server; });
after(() => srv.close());

const ADMIN = H.seed("tr_admin", "SUPER_ADMIN");

const estado = (code, status) =>
  db.prepare(`UPDATE prof_credential_kinds SET status = ? WHERE code = ?`)
    .run(status, code);

let n = 0;
function vetConCredencial() {
  const vet = H.seed(`tr_vet_${++n}`, "AGENTE");
  db.prepare(`INSERT INTO prof_credentials
    (user_id, kind, discipline, title, number, issuing_authority, valid_until,
     verified_at, verified_by, active, created_by, organization_id)
    VALUES (?, 'TARJETA_PROFESIONAL', 'MEDICINA_VETERINARIA',
            'Médico Veterinario', ?, 'COMVEZCOL', NULL, datetime('now'), ?, 1, ?,
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(vet.id, `MV-TR-${n}`, ADMIN.id, ADMIN.id, vet.id);
  return vet;
}

describe("Un tipo de credencial retirado no habilita a firmar", () => {

// ─── 1 · CONTROL POSITIVO ──────────────────────────────────────────────────
//
// VA PRIMERO A PROPÓSITO. Si el camino de firma estuviera roto por cualquier
// otra razón, todo lo de abajo pasaría sin defender nada.

test("con el tipo ACTIVO, el veterinario SÍ puede firmar", () => {
  const vet = vetConCredencial();
  estado("TARJETA_PROFESIONAL", "ACTIVO");
  const g = cred.habilitanteDe(vet.id, "MEDICINA_VETERINARIA");
  assert.equal(g.ok, true, `el control positivo falló: ${JSON.stringify(g)}`);
  assert.equal(g.credencial.sirve_para_firmar, true);
  assert.equal(g.credencial.tipo_retirado, false);
});

// ─── 2 · RETIRADO NO HABILITA, POR LAS TRES PUERTAS ────────────────────────

test("retirado: la puerta del dictamen veterinario lo niega", () => {
  const vet = vetConCredencial();
  estado("TARJETA_PROFESIONAL", "RETIRADO");
  const g = cred.habilitanteDe(vet.id, "MEDICINA_VETERINARIA");
  estado("TARJETA_PROFESIONAL", "ACTIVO");
  assert.equal(g.ok, false, `siguió habilitando con el tipo retirado: ${
    JSON.stringify(g)}`);
});

test("retirado: `sirve_para_firmar` es falso y dice por qué", () => {
  const vet = vetConCredencial();
  estado("TARJETA_PROFESIONAL", "RETIRADO");
  // Por el camino PÚBLICO, que es el que alimenta la pantalla: `adornar` no se
  // exporta a propósito y probarla por dentro no diría nada de lo que ve la
  // gente.
  const d = cred.dePersona(vet.id, ADMIN)[0];
  estado("TARJETA_PROFESIONAL", "ACTIVO");
  assert.ok(d, "la credencial no llegó por el camino público");
  assert.equal(d.sirve_para_firmar, false);
  // La bandera que la pantalla necesita para EXPLICARLO. Sin ella, la pantalla
  // muestra «no habilitada» y nadie sabe que la causa es el catálogo.
  assert.equal(d.tipo_retirado, true);
  assert.equal(d.kind_status, "RETIRADO");
});

// LO QUE ESTA PRUEBA SÍ FIJA, Y LO QUE NO. Dice la verdad sobre su propio
// alcance porque me equivoqué acá: la escribí creyendo que defendía el filtro
// de estado dentro de `bloqueoPorVencimiento`, la saboteé, y siguió verde.
//
// El motivo: esa función sale temprano si `habilitanteDe` no dice VENCIDA, y
// con el tipo retirado el motivo ya es TIPO_RETIRADO. Su consulta interna NO SE
// ALCANZA con un tipo retirado, así que el filtro que le puse ahí no puede
// cambiar ningún resultado hoy. Queda por si esa salida temprana cambia, y
// queda DICHO que hoy no decide nada, que es lo contrario de dejarlo pasando
// por protección.
//
// Lo que esta prueba sí defiende, y vale: que el motivo honesto SE PROPAGA
// hasta el que decide si alguien puede trabajar, en vez de llegarle un
// «puede trabajar» apoyado en un tipo que la administración retiró.
test("retirado: al que decide le llega el motivo del retiro, no un permiso", () => {
  const vet = vetConCredencial();
  estado("TARJETA_PROFESIONAL", "RETIRADO");
  const b = cred.bloqueoPorVencimiento(vet.id, "MEDICINA_VETERINARIA");
  estado("TARJETA_PROFESIONAL", "ACTIVO");
  assert.notEqual(b.motivo, "RENOVACION_EN_TRAMITE",
    "dijo «puede trabajar, tiene una credencial habilitante vigente» apoyándose " +
    "en un tipo que la administración retiró");
  assert.equal(b.motivo, "TIPO_RETIRADO", JSON.stringify(b));
});

// ─── 2b · EL AVISO TAMPOCO ─────────────────────────────────────────────────
//
// Este sí defiende su filtro: `avisarVencimientos` consulta por su cuenta, sin
// pasar por `habilitanteDe`. Con control positivo primero.

test("el aviso «renueve» no sale para un tipo retirado, y sí para uno activo", () => {
  const vet = H.seed(`tr_aviso_${++n}`, "AGENTE");
  const en25 = new Date(Date.now() + 25 * 86400000).toISOString().slice(0, 10);
  const cid = db.prepare(`INSERT INTO prof_credentials
    (user_id, kind, discipline, title, number, issuing_authority, valid_until,
     verified_at, verified_by, active, created_by, organization_id)
    VALUES (?, 'TARJETA_PROFESIONAL', 'MEDICINA_VETERINARIA',
            'Médico Veterinario', ?, 'COMVEZCOL', ?, datetime('now'), ?, 1, ?,
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(vet.id, `MV-AV-${n}`, en25, ADMIN.id, ADMIN.id, vet.id).lastInsertRowid;

  estado("TARJETA_PROFESIONAL", "ACTIVO");
  const conActivo = cred.avisarVencimientos({});
  assert.ok(conActivo.avisados.some(a => a.credential_id === cid),
    `el control positivo falló: no avisó con el tipo ACTIVO: ${
      JSON.stringify(conActivo.avisados)}`);

  // Borrar el aviso ya enviado: se manda una vez por credencial y por hito, así
  // que sin esto la segunda corrida callaría por la razón equivocada y la
  // prueba pasaría sin defender nada. Es el mismo descuido que el de arriba.
  db.prepare(
    `DELETE FROM authority_notices WHERE notice_kind LIKE 'CREDENCIAL_POR_VENCER%'`)
    .run();

  estado("TARJETA_PROFESIONAL", "RETIRADO");
  const conRetirado = cred.avisarVencimientos({});
  estado("TARJETA_PROFESIONAL", "ACTIVO");
  assert.equal(conRetirado.avisados.some(a => a.credential_id === cid), false,
    "le pidió renovar una credencial de un tipo que ya no habilita nada");
});

// ─── 3 · SE PUEDE DESHACER ─────────────────────────────────────────────────

test("volverlo ACTIVO devuelve la facultad", () => {
  const vet = vetConCredencial();
  estado("TARJETA_PROFESIONAL", "RETIRADO");
  assert.equal(cred.habilitanteDe(vet.id, "MEDICINA_VETERINARIA").ok, false);
  estado("TARJETA_PROFESIONAL", "ACTIVO");
  assert.equal(cred.habilitanteDe(vet.id, "MEDICINA_VETERINARIA").ok, true,
    "retirar quedó siendo irreversible");
});

// ─── 4 · EL MOTIVO NO MIENTE ───────────────────────────────────────────────

test("no le dice «no tiene credencial» a quien sí la tiene", () => {
  const vet = vetConCredencial();
  estado("TARJETA_PROFESIONAL", "RETIRADO");
  const g = cred.habilitanteDe(vet.id, "MEDICINA_VETERINARIA");
  estado("TARJETA_PROFESIONAL", "ACTIVO");
  assert.equal(g.motivo, "TIPO_RETIRADO", JSON.stringify(g));
  assert.notEqual(g.motivo, "SIN_CREDENCIAL");
  // Y que el mensaje diga DÓNDE se arregla. Un motivo correcto con una salida
  // equivocada manda a la persona a registrar otra vez lo que ya registró.
  assert.match(g.detalle, /catálogo/i);
});

// ─── 5 · LO YA FIRMADO SIGUE FIRMADO ───────────────────────────────────────

test("retirar el tipo no borra ni anula las firmas ya puestas", () => {
  const vet = vetConCredencial();
  const antes = db.prepare(
    `SELECT COUNT(*) c FROM prof_credentials WHERE user_id = ?`).get(vet.id).c;
  estado("TARJETA_PROFESIONAL", "RETIRADO");
  const despues = db.prepare(
    `SELECT COUNT(*) c, MAX(verified_at IS NOT NULL) v
       FROM prof_credentials WHERE user_id = ?`).get(vet.id);
  estado("TARJETA_PROFESIONAL", "ACTIVO");
  assert.equal(despues.c, antes, "retirar el tipo borró credenciales");
  assert.equal(despues.v, 1, "retirar el tipo desverificó lo ya verificado");
});

// ─── 6 · `habilita` NO LO PONE CUALQUIERA ──────────────────────────────────

test("quien no puede aprobar no puede crear un tipo que habilite a firmar", () => {
  const peon = H.seed(`tr_peon_${++n}`, "AGENTE");
  const r = cred.proponer("kind",
    { code: `COLADO_${n}`, label: "Tipo colado", habilita: 1 }, peon);
  assert.equal(r.ok, true, "proponer sigue abierto a propósito");
  const fila = db.prepare(
    `SELECT habilita FROM prof_credential_kinds WHERE code = ?`).get(r.code);
  assert.equal(fila.habilita, 0,
    "un usuario sin autoridad definió de qué depende la autoridad de firmar");
  // Y que se lo DIGA. Dejarlo en cero en silencio hace que crea que quedó
  // habilitado y que el defecto aparezca el día que alguien intente firmar.
  assert.match(r.aviso, /HABILITE A FIRMAR/);
});

test("quien sí puede aprobar sí lo pone", () => {
  const r = cred.proponer("kind",
    { code: `OFICIAL_${++n}`, label: "Tipo oficial", habilita: 1 }, ADMIN);
  const fila = db.prepare(
    `SELECT habilita FROM prof_credential_kinds WHERE code = ?`).get(r.code);
  assert.equal(fila.habilita, 1,
    "le quité la facultad a quien sí la tiene: eso no es apretar, es romper");
});

});
