"use strict";
// GOS-156 · La autoevaluación de la Resolución 0312 guardaba cero ítems y
// contestaba 403, con el alcance resuelto DENTRO de la transacción.
//
// EL DEFECTO
//
// `PUT /sst/assessments/:id/items` resolvía el alcance así:
//
//     db.transaction(() => {
//       const alc = alcance(req, res);   // ← manda 403 y devuelve null
//       if (!alc) return;                // ← sale del ARROW, no del manejador
//       items.forEach(...)               // ← no se ejecuta
//     })();
//     const score = sst.assessmentScore(...);   // ← sigue corriendo
//     db.prepare("UPDATE ... SET total_score").run(...);
//     audit(req, "SST_ASSESSMENT_SCORE", ...);
//     return ok(res, { score });                // ← SEGUNDA respuesta
//
// Tres cosas al mismo tiempo, y ninguna visible para quien usa el sistema:
//
//  1. Los ítems NO se guardan. La transacción confirma vacía.
//  2. La bitácora anota `SST_ASSESSMENT_SCORE` como si se hubiera calificado.
//  3. La segunda respuesta revienta con ERR_HTTP_HEADERS_SENT, así que el
//     registro del servidor acumula un error por cada intento de guardar.
//
// Y el usuario recibe un 403, que dice «no tiene permiso». No es eso lo que
// pasó: tiene permiso de módulo, lo que no tiene es organización. El código de
// respuesta miente sobre la causa, y el dato se perdió en silencio.
//
// UNA CUARTA QUE ESCRIBÍ ACÁ Y RESULTÓ FALSA AL MEDIRLA
//
// Había escrito que el `total_score` quedaba escrito sobre una autoevaluación
// vacía —«la calificación queda firmada sobre lo que nadie llenó»—, que es la
// consecuencia que más pesaría de las cuatro. La medí y no ocurre:
// `assessmentScore` devuelve `total: null` cuando no hay ítems, así que el
// UPDATE escribe el mismo valor que ya estaba, y con ítems previos reescribe
// su propia calificación. No hay daño en esa columna.
//
// Lo dejo escrito porque el defecto que llevo todo el ciclo cazando en mi
// propio trabajo es exactamente ese: afirmar un daño que no medí. La prueba de
// abajo igual fija la columna en nulo, porque es la forma de notar el día que
// el cálculo deje de devolver nulo con cero ítems.
//
// POR QUÉ IMPORTA MÁS QUE UN 403 MAL PUESTO
//
// La autoevaluación de estándares mínimos es lo que la empresa REPORTA. Un
// responsable de SST que llena sus sesenta estándares, le da guardar, ve un
// error de permisos y vuelve mañana, se encuentra la autoevaluación con una
// calificación escrita y sin un solo ítem. La calificación es la que se reporta.
//
// ES EL MISMO DEFECTO QUE GOS-126 CERRÓ EN LOS VECINOS
//
// `POST /sst/inspections` tenía el `alcance` dentro del `db.transaction` y se
// movió afuera, con un comentario que decía que una transacción abierta es el
// sitio equivocado para contestar un 403. Este manejador quedó con la misma
// forma, en el mismo archivo, y no heredó el arreglo: es, otra vez, una regla
// aplicada en una copia y no en la otra.
//
// EL ARREGLO ES MOVERLO, NO BORRARLO
//
// Pensé en quitar la llamada: `sst_self_assessment_items` no tiene columna de
// organización —se acota por su padre, y la consulta del padre ya lleva el
// filtro—, así que `alc` no se usaba para nada. Borrarla habría dejado al
// usuario sin organización ESCRIBIENDO la autoevaluación de las filas sin
// organización, que es lo que el 403 impedía por accidente.
//
// Los dos vecinos del mismo archivo —`POST /assessments` y `GET /assessments`—
// lo resuelven ARRIBA, antes de tocar nada. Esta prueba fija esa forma: se
// rechaza antes de abrir la transacción, así que no hay nada que deshacer.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-sst-autoevaluacion";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/sst");

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

let seq = 0;
function usuario(nombre, org) {
  const nick = `${nombre}_${++seq}`;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(nick, nombre, `${nick}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'sst')")
    .run(id);
  const u = { id, username: nick, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const CON_EMPRESA = usuario("sst_autoev_con", ORG);
// El caso del defecto: módulo concedido, organización NULA. No es un usuario
// inventado para la prueba: es lo que `tenant.scope` llama
// USUARIO_SIN_ORGANIZACION y contesta 403, y el sistema los tiene —cualquiera
// creado antes de que la columna existiera—.
const SIN_EMPRESA = usuario("sst_autoev_sin", null);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/sst", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const ITEMS = [
  { standard_code: "1.1.1", standard_name: "Responsable del SG-SST",
    cycle: "PLANEAR", max_score: 0.5, obtained: 0.5, complies: "SI" },
  { standard_code: "1.1.2", standard_name: "Responsabilidades asignadas",
    cycle: "PLANEAR", max_score: 0.5, obtained: 0.5, complies: "SI" },
];

test("la autoevaluación guarda sus ítems y califica sobre ellos", async () => {
  const a = await call("POST", "/sst/assessments", CON_EMPRESA, { year: 2031 });
  assert.equal(a.status, 200, JSON.stringify(a.body));

  const r = await call("PUT", `/sst/assessments/${a.body.id}/items`, CON_EMPRESA,
    { items: ITEMS });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const guardados = db.prepare(
    "SELECT COUNT(*) n FROM sst_self_assessment_items WHERE assessment_id = ?")
    .get(a.body.id).n;
  assert.equal(guardados, ITEMS.length,
    "los dos estándares quedaron guardados");

  const fila = db.prepare("SELECT total_score FROM sst_self_assessments WHERE id = ?")
    .get(a.body.id);
  assert.ok(fila.total_score > 0,
    "la calificación se escribió, y sobre ítems que existen");
});

test("sin organización se rechaza ANTES de abrir la transacción: " +
     "no se pierde un ítem ni se escribe una calificación", async () => {
  // La autoevaluación vive en las filas sin organización, que es donde el
  // usuario sin organización la alcanza: es el caso que reproduce el defecto.
  const id = db.prepare(`INSERT INTO sst_self_assessments
    (year, standard_set, performed_by, organization_id) VALUES (?,?,?,NULL)`)
    .run(2032, "60", SIN_EMPRESA.id).lastInsertRowid;

  const antes = db.prepare("SELECT total_score, rating FROM sst_self_assessments WHERE id = ?")
    .get(id);
  assert.equal(antes.total_score, null,
    "arranca sin calificación: es lo que el defecto escribía");

  const r = await call("PUT", `/sst/assessments/${id}/items`, SIN_EMPRESA,
    { items: ITEMS });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.error, "USUARIO_SIN_ORGANIZACION",
    "y dice la causa real, no «no tiene permiso»");

  // LAS TRES AFIRMACIONES QUE SE CAÍAN ANTES DEL ARREGLO.
  //
  // El 403 ya lo contestaba el código viejo: una prueba que solo mirara el
  // código de respuesta habría pasado con el defecto puesto. Lo que no hacía
  // era dejar la fila intacta.
  const guardados = db.prepare(
    "SELECT COUNT(*) n FROM sst_self_assessment_items WHERE assessment_id = ?")
    .get(id).n;
  assert.equal(guardados, 0, "no se guardó ningún ítem, y tampoco se perdió uno");

  const despues = db.prepare("SELECT total_score, rating FROM sst_self_assessments WHERE id = ?")
    .get(id);
  // Esta no se caía con el defecto puesto —el cálculo devuelve nulo sin ítems,
  // así que el UPDATE escribía nulo sobre nulo—. Queda porque es la forma de
  // notar el día que el cálculo empiece a devolver cero.
  assert.equal(despues.total_score, null);
  assert.equal(despues.rating, null);

  const anotado = db.prepare(`SELECT COUNT(*) n FROM audit_log
    WHERE action = 'SST_ASSESSMENT_SCORE' AND entity_id = ?`).get(String(id)).n
    || db.prepare(`SELECT COUNT(*) n FROM audit_log
    WHERE action = 'SST_ASSESSMENT_SCORE' AND entity_id = ?`).get(id).n;
  assert.equal(anotado, 0,
    "la bitácora no anota una calificación que no ocurrió");
});

test("una autoevaluación de otra empresa no se alcanza, y sigue siendo 404", async () => {
  // El borde que el arreglo NO debe aflojar: mover el alcance arriba no puede
  // convertir en 403 lo que era 404. Un 403 sobre el id de otra empresa
  // confirma que ese id existe, y eso ya es información.
  const otra = db.prepare(`SELECT id FROM organizations WHERE code = 'SSTB'`).get()
    || { id: db.prepare(`INSERT INTO organizations (code, name, kind)
         VALUES ('SSTB','Portuaria del Caribe','OPERADOR_PORTUARIO')`)
         .run().lastInsertRowid };
  const ajena = db.prepare(`INSERT INTO sst_self_assessments
    (year, standard_set, performed_by, organization_id) VALUES (?,?,?,?)`)
    .run(2033, "60", CON_EMPRESA.id, otra.id).lastInsertRowid;

  const r = await call("PUT", `/sst/assessments/${ajena}/items`, CON_EMPRESA,
    { items: ITEMS });
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM sst_self_assessment_items WHERE assessment_id = ?")
    .get(ajena).n, 0);
});
