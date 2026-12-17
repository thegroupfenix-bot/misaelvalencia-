"use strict";
// GOS-459 · Retirar un tipo del catálogo tiene que ser reversible.
//
// `POST /credentials/catalogs/:cual/:code/estado` existía sin pantalla: se podía
// agregar un tipo de credencial al menú —y la pantalla decía «agregado como
// PROPUESTO»— pero nada podía volverlo oficial ni retirarlo. Todo tipo nuevo se
// quedaba propuesto para siempre.
//
// Al ir a construir el botón encontré la trampa: `GET /credentials/catalogs`
// devolvía solo ACTIVO y PROPUESTO. Eso es lo correcto para llenar un
// desplegable —un tipo retirado no debe ofrecerse al registrar una credencial—
// pero convierte el botón de retirar en algo IRREVERSIBLE: se retira por error,
// el tipo desaparece de la única lista que hay, y no queda forma de pedir que
// lo reactiven. El servidor sí acepta reactivarlo; lo que no había era cómo
// verlo.
//
// Un botón irreversible por un descuido de la lectura, y no por una decisión,
// es peor que no tener botón.
//
// LO QUE AFIRMA, en las dos direcciones:
//   1. sin la bandera, un RETIRADO no sale —el desplegable sigue limpio—;
//   2. con la bandera sí sale, con su estado, que es lo que hace reversible el
//      retiro;
//   3. un retirado se puede volver a ACTIVO;
//   4. y lo registrado con ese tipo NO se borra al retirarlo, que es lo que el
//      propio mensaje del servidor promete.
//
// La 1 es el contrapeso: si la bandera se ignorara y siempre devolviera todo,
// el desplegable de registro ofrecería tipos retirados y alguien registraría
// una credencial con un tipo que el grupo ya no reconoce.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-catalogo-459";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const fecha = require("../utils/fechaLocal");
const db = H.db;

let server, base, JEFE;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  JEFE = H.seed("cat459_jefe", "LOGISTICS");
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(JEFE.id, "management");
  // La ruta pide `management.APROBAR` (o nivel 65). LOGISTICS es 45, así que la
  // facultad es lo que decide: si lo dejara pasar por nivel, la prueba no
  // mediría la facultad.
  // Medida contra la base, no supuesta: GESTION_APROBACION es la ÚNICA función
  // que otorga `management.APROBAR`. Mi primer intento puso GESTION_AUDITORIA y
  // la prueba falló con el 403 del servidor, que es la forma correcta de
  // enterarse: la facultad se lee del sistema, no de la memoria.
  const dado = conceder(JEFE, "GESTION_APROBACION");
  assert.ok(dado, "la función GESTION_APROBACION no está sembrada: la prueba no mide nada");
});
after(() => server && server.close());

function conceder(quien, codigo) {
  const f = db.prepare("SELECT id FROM functions WHERE code = ?").get(codigo);
  if (!f) return false;
  db.prepare(`INSERT INTO user_functions (user_id, function_id, granted, valid_from)
              VALUES (?, ?, 1, ?)`).run(quien.id, f.id, fecha.hoy());
  return true;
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

const CODIGO = "TIPO_DE_PRUEBA_459";

before(() => {
  db.prepare(`INSERT OR REPLACE INTO prof_credential_kinds (code, label, habilita, status)
              VALUES (?, 'Tipo de prueba', 0, 'RETIRADO')`).run(CODIGO);
});

test("sin la bandera, un tipo retirado no sale en el catálogo", async () => {
  const r = await call("GET", "/credentials/catalogs", JEFE);
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const hay = (r.body.kinds || []).some(k => k.code === CODIGO);
  assert.equal(hay, false,
    "un tipo RETIRADO salió en el catálogo sin pedirlo. Ese catálogo llena el " +
    "desplegable de registrar una credencial: alguien registraría una con un " +
    "tipo que el grupo ya no reconoce.");
});

test("con la bandera sí sale, con su estado, y por eso el retiro es reversible", async () => {
  const r = await call("GET", "/credentials/catalogs?retirados=1", JEFE);
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const k = (r.body.kinds || []).find(x => x.code === CODIGO);
  assert.ok(k,
    "el tipo retirado no sale ni pidiéndolo. Sin verlo no hay cómo pedir que " +
    "lo reactiven, y retirar por error queda irreversible desde la pantalla.");
  assert.equal(k.status, "RETIRADO",
    `salió con estado «${k.status}»: sin el estado, la pantalla no puede ` +
    `distinguir un tipo vigente de uno retirado y los pintaría igual.`);
});

test("un tipo retirado se puede volver a activar", async () => {
  const r = await call("POST", `/credentials/catalogs/kind/${CODIGO}/estado`, JEFE,
    { status: "ACTIVO" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare("SELECT status FROM prof_credential_kinds WHERE code = ?")
    .get(CODIGO);
  assert.equal(fila.status, "ACTIVO",
    "dijo que sí y no lo activó: el botón existiría y no haría nada.");

  // Y ahora sale sin la bandera, que es lo que significa «vigente otra vez».
  const c = await call("GET", "/credentials/catalogs", JEFE);
  assert.ok((c.body.kinds || []).some(k => k.code === CODIGO),
    "se activó en la base y sigue sin aparecer en el catálogo normal: " +
    "reactivarlo no sirvió de nada.");
});

test("retirar un tipo no borra lo que ya se registró con él", async () => {
  // Es lo que el propio mensaje del servidor promete —«lo que ya esté
  // registrado con él no se borra»— y nadie lo estaba comprobando. Si retirar
  // arrastrara las credenciales, un retiro por error destruiría el registro de
  // quién estaba habilitado para firmar.
  // La columna es `kind`, no `kind_code`: mi primer intento la escribió de
  // memoria y SQLite lo dijo de una. Y `title` es NOT NULL, así que omitirlo
  // habría roto la siembra en vez de medir el retiro.
  const antes = db.prepare(
    "SELECT COUNT(*) n FROM prof_credentials WHERE kind = ?").get(CODIGO).n;
  // CON SU EMPRESA. `prof_credentials` lleva `organization_id` y sembrarla sin
  // él es justo lo que la detectora de arneses vigila —y me atrapó—: un arnés
  // que siembra una tabla acotada sin empresa deja filas que ninguna consulta
  // filtrada encuentra, así que una prueba de aislamiento pasaría midiendo
  // nada. Es el defecto que la campaña de los ciclos anteriores cerró en 48
  // sitios, y acabo de reabrirlo en uno.
  db.prepare(`INSERT INTO prof_credentials
                (user_id, kind, title, number, active, organization_id)
              VALUES (?, ?, 'Credencial de prueba', 'X-1', 1, ?)`)
    .run(JEFE.id, CODIGO, H.GLV);

  const r = await call("POST", `/credentials/catalogs/kind/${CODIGO}/estado`, JEFE,
    { status: "RETIRADO" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const despues = db.prepare(
    "SELECT COUNT(*) n FROM prof_credentials WHERE kind = ?").get(CODIGO).n;
  assert.equal(despues, antes + 1,
    `retirar el tipo se llevó credenciales ya registradas (${antes + 1} antes, ` +
    `${despues} después). El servidor promete lo contrario con esas palabras, y ` +
    `un retiro por error destruiría el registro de quién estaba habilitado.`);
});
