"use strict";
// GOS-452 · Anular la firma de otro no puede ser de cualquiera.
//
// ESTA PRUEBA NACIÓ DE IR A CONSTRUIR UN BOTÓN. `POST /firmas/:id/anular` era
// uno de los ocho huecos reales de rutas sin pantalla: GOS-434 probó que una
// firma anulada SE VE anulada, y no había forma de anularla. Fui a ponerle el
// botón y al leer quién podía usarlo encontré algo peor que el hueco.
//
// LO QUE ENCONTRÉ: el router de firmas tiene `router.use(authenticate)` y nada
// más. `guard(...)` —que envuelve cada ruta— NO es una guarda de permisos: es
// un atrapador de excepciones, ocho líneas en `routes/_helpers.js` que llaman a
// la función y mandan el error al manejador. No mira al usuario.
//
// Así que cualquier persona con sesión podía anular CUALQUIER firma, incluida la
// de su jefe, la del veterinario o la del responsable de seguridad.
//
// POR QUÉ ESTO ES DISTINTO DE UN PERMISO QUE FALTA: una firma es la pieza que
// dice «esta persona concreta aprobó esto». Es lo que se le muestra a un
// inspector, a una aseguradora o a un juez. Si el trabajador al que un permiso
// de alturas le estorba puede quitarle la firma al que lo autorizó, el permiso
// deja de estar autorizado y la bitácora dirá «anulada por» esa misma persona
// —que es registro, no barrera—.
//
// Es exactamente la forma de ataque que vengo buscando: no entrar por la fuerza,
// sino usar una función legítima contra lo que esa función debía proteger.
//
// LO QUE AFIRMA, EN LAS DOS DIRECCIONES:
//   1. un usuario sin facultad NO anula la firma de otro;
//   2. quien sí la tiene SÍ la anula, con su motivo y su nombre escritos;
//   3. uno anula LA SUYA sin facultad especial, porque retractarse de la propia
//      firma no es lo mismo que borrar la de otro;
//   4. sin motivo no se anula, ni siquiera con la facultad.
//
// La tercera es el contrapeso, y es la que más cuidé: sin ella, cerrar esto de
// golpe dejaría a una persona sin poder retirar su propia firma puesta por
// error, que es un hueco nuevo en lugar del que vine a cerrar.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-firmas-452";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const fecha = require("../utils/fechaLocal");
const db = H.db;

let server, base, JEFE, RASO, AUTORIZADO;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  JEFE = H.seed("firma452_jefe", "LOGISTICS");
  RASO = H.seed("firma452_raso", "LOGISTICS");
  AUTORIZADO = H.seed("firma452_autorizado", "LOGISTICS");
  // El módulo es el mismo para los dos: lo que los separa es la FACULTAD, no
  // el acceso al módulo. Si los separara el módulo, la prueba mediría otra
  // cosa —quién entra a seguridad— y no quién puede anular.
  for (const u of [JEFE, RASO, AUTORIZADO]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "sst");
  }
  // AUTORIZADO recibe SST_COORDINACION, que es la función que otorga
  // `sst.ANULAR` —medido contra la base, no supuesto—. RASO recibe
  // SST_REGISTRO, que NO lo otorga: así la prueba separa a los dos por la
  // FACULTAD y no por tener o no el módulo. Si los separara el módulo, mediría
  // quién entra a SST, que es otra cosa.
  conceder(AUTORIZADO, "SST_COORDINACION");
  conceder(RASO, "SST_REGISTRO");
});
after(() => server && server.close());

// `valid_from` es NOT NULL SIN valor por omisión, a propósito —el esquema dice
// «para que omitirla falle fuerte y de una»—, así que va sin `OR IGNORE`: un
// fallo de siembra tiene que romper la prueba en vez de dejarla midiendo a un
// usuario sin permisos creyendo que los tiene. Ese error ya me costó dos 403
// que no probaban nada.
function conceder(quien, codigo) {
  const f = db.prepare("SELECT id FROM functions WHERE code = ?").get(codigo);
  assert.ok(f, `la función ${codigo} no está sembrada: la prueba no mide nada`);
  db.prepare(`INSERT INTO user_functions (user_id, function_id, granted, valid_from)
              VALUES (?, ?, 1, ?)`).run(quien.id, f.id, fecha.hoy());
}

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: {
      "Content-Type": "application/json",
      ...(quien ? { Cookie: `glv_token=${quien.token}` } : {}),
    },
    ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
  });
  let json = null;
  try { json = JSON.parse(await res.text()); } catch { /* no es JSON */ }
  return { status: res.status, body: json };
}

// La firma se siembra directo en la tabla y no por `POST /firmas/firmar`,
// porque firmar exige cargo verificado y plantilla: pasar por ahí convertiría
// una prueba de QUIÉN PUEDE ANULAR en una prueba de cómo se firma, y si el
// firmado cambiara, ésta se pondría roja por el motivo equivocado.
function firmaDe(userId, nombre) {
  return db.prepare(
    `INSERT INTO sig_signatures (entity_type, entity_id, signer_role, signer_name,
       user_id, method) VALUES ('sst_work_permit', 1, 'JEFE_DE_AREA', ?, ?, 'EN_LINEA')`
  ).run(nombre, userId).lastInsertRowid;
}

const revocacionDe = (id) => db.prepare(
  "SELECT revoked_at, revoked_reason, revoked_by FROM sig_signatures WHERE id = ?")
  .get(id);

test("un usuario sin la facultad no anula la firma de otro", async () => {
  const firma = firmaDe(JEFE.id, "Jefe de área");

  const r = await call("POST", `/firmas/${firma}/anular`, RASO,
    { reason: "porque me estorba el permiso" });

  assert.equal(r.status, 403,
    `un usuario sin facultad anuló la firma de otro (HTTP ${r.status}). Una ` +
    `firma ajena es el registro de que otra persona aprobó algo: quitarla ` +
    `tiene que ser una facultad aparte, no un efecto de tener sesión.`);

  assert.equal(revocacionDe(firma).revoked_at, null,
    "la firma quedó anulada en la base pese al 403: el rechazo llegó después " +
    "de escribir, que es no rechazar nada.");
});

test("quien tiene la facultad sí anula la firma de otro, con su motivo", async () => {
  const firma = firmaDe(JEFE.id, "Jefe de área");

  const r = await call("POST", `/firmas/${firma}/anular`, AUTORIZADO,
    { reason: "el cargo no correspondía a esa persona ese día" });

  assert.equal(r.status, 200,
    `quien tiene la facultad no pudo anular (HTTP ${r.status}, ` +
    `${JSON.stringify(r.body)}). Si cerrar esto deja a NADIE pudiendo anular, ` +
    `una firma equivocada queda para siempre y eso es peor que el hueco.`);

  const f = revocacionDe(firma);
  assert.ok(f.revoked_at, "no quedó marcada como anulada");
  assert.match(f.revoked_reason, /no correspond/,
    "el motivo no quedó escrito: una anulación sin motivo es un hueco que " +
    "nadie puede explicar después.");
  assert.equal(f.revoked_by, AUTORIZADO.id,
    "no quedó quién la anuló, que es lo único que hace rastreable el acto.");
});

test("uno anula su propia firma sin facultad especial", async () => {
  const firma = firmaDe(RASO.id, "Operario");

  const r = await call("POST", `/firmas/${firma}/anular`, RASO,
    { reason: "firmé el permiso equivocado de la lista" });

  assert.equal(r.status, 200,
    `no se pudo retirar la firma PROPIA (HTTP ${r.status}, ` +
    `${JSON.stringify(r.body)}). Retractarse de la firma propia no es borrar ` +
    `la de otro: si lo cierro también, una persona que firmó por error queda ` +
    `atada a una aprobación que no quiso dar, y eso es un hueco nuevo en ` +
    `lugar del que vine a cerrar.`);

  assert.ok(revocacionDe(firma).revoked_at, "dijo 200 y no la anuló");
});

test("ni con la facultad se anula una firma sin motivo", async () => {
  const firma = firmaDe(JEFE.id, "Jefe de área");

  const r = await call("POST", `/firmas/${firma}/anular`, AUTORIZADO, {});

  assert.equal(r.status, 400,
    `anuló una firma sin motivo (HTTP ${r.status}). El servicio ya exigía el ` +
    `motivo; esta afirmación es para que la guarda nueva no lo tape: si la ` +
    `facultad se comprobara DESPUÉS de anular, esto pasaría igual.`);

  assert.equal(revocacionDe(firma).revoked_at, null, "la anuló pese al 400");
});

// ─── La rama que escribí y que nada medía ───────────────────────────────────
//
// El arreglo falla cerrado cuando el tipo de la firma no está en `MODULO_DE`:
// si no sé qué facultad pedir, no dejo pasar. Escribí esa rama y las cuatro
// pruebas de arriba seguían verdes sin tocarla —ninguna siembra un tipo
// desconocido—, así que era código que nadie comprueba. Es el mismo patrón que
// me viene saliendo: una guarda que existe y no se mide es una guarda que se
// puede invertir sin que nada avise.
//
// Y no es hipotética. Es por donde entraría alguien que quiera anular lo que no
// le corresponde: sembrar una firma con un `entity_type` inventado deja al
// sistema sin módulo que pedir, y un «si no sé, dejo pasar» ahí lo abre todo.
test("una firma de tipo desconocido no se anula, ni con facultad", async () => {
  const firma = db.prepare(
    `INSERT INTO sig_signatures (entity_type, entity_id, signer_role, signer_name,
       user_id, method) VALUES ('tipo_que_nadie_registro', 1, 'JEFE_DE_AREA',
       'Jefe de área', ?, 'EN_LINEA')`).run(JEFE.id).lastInsertRowid;

  const r = await call("POST", `/firmas/${firma}/anular`, AUTORIZADO,
    { reason: "probando un tipo que no está en el mapa" });

  assert.equal(r.status, 403,
    `una firma de tipo desconocido se anuló (HTTP ${r.status}). Si el tipo no ` +
    `está en el mapa de módulos no hay facultad que comprobar, y «no sé qué ` +
    `pedir, así que paso» es la puerta entera abierta.`);
  assert.equal(r.body?.error, "TIPO_SIN_MODULO",
    `el rechazo llegó por otro motivo (${r.body?.error}): si el 403 viene de ` +
    `otra parte, la rama que escribí sigue sin medirse.`);

  assert.equal(revocacionDe(firma).revoked_at, null, "la anuló pese al 403");
});

// Y el contrapeso de ESA rama: el dueño sí puede retirar la suya aunque el tipo
// sea desconocido, porque la firma propia no pasa por el mapa de módulos. Sin
// esto, fallar cerrado habría dejado a una persona sin poder retractarse de su
// propia firma por un tipo que ella no eligió.
test("la firma propia se retira aunque el tipo sea desconocido", async () => {
  const firma = db.prepare(
    `INSERT INTO sig_signatures (entity_type, entity_id, signer_role, signer_name,
       user_id, method) VALUES ('otro_tipo_sin_mapa', 1, 'OPERARIO',
       'Operario', ?, 'EN_LINEA')`).run(RASO.id).lastInsertRowid;

  const r = await call("POST", `/firmas/${firma}/anular`, RASO,
    { reason: "firmé donde no era" });

  assert.equal(r.status, 200,
    `no se pudo retirar la firma propia de tipo desconocido (HTTP ${r.status}, ` +
    `${JSON.stringify(r.body)}). Fallar cerrado protege contra anular lo ajeno, ` +
    `no contra retractarse de lo propio.`);
  assert.ok(revocacionDe(firma).revoked_at, "dijo 200 y no la anuló");
});
