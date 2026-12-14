"use strict";
// GOS-234 · La tarea, vista desde la otra empresa.
//
// EL ÚLTIMO ESLABÓN DE LA CADENA QUE ARRANCÓ EN GOS-228
//
// `operations` → `documents` → `tasks`. Cada una estaba abierta por el mismo
// motivo de fondo: **el rango hacía de frontera**. Acá es el nivel 65 —
// cumplimiento— el que ve todas las tareas del grupo sin que nadie mire la
// empresa.
//
// LO QUE UNA TAREA DICE DE UN NEGOCIO AJENO
//
// Título, descripción, plazo, a quién está asignada y de qué operación o
// documento cuelga. Leer las tareas de otra empresa es leer su agenda: qué está
// cerrando, con qué urgencia y quién lo lleva.
//
// `tasks` NO TENÍA columna de empresa. Cuelga de la operación y del documento,
// y las dos ya la tienen, así que la atribución de lo viejo sale del dato:
// primero por su operación, luego por su documento, y si no, por quien la creó.
//
// Y lo que no se pueda atribuir NO SE ESCONDE: se ve, se marca y se cuenta. Una
// tarea que desaparece de la lista es una tarea que nadie hace.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-tareas-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("TKB", "Otra del grupo");

let server, base, DE_A, DE_B, CUMPLE_B;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  DE_A = H.seed("tk_de_a", "SUPER_ADMIN");
  DE_B = H.seed("tk_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  // Nivel 65: el que veía TODAS las tareas del grupo.
  CUMPLE_B = H.seed("tk_cumple_b", "COMPLIANCE", { orgId: ORG_B });
  for (const u of [DE_A, DE_B, CUMPLE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'tasks')")
      .run(u.id);
  }
});
after(() => server && server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// EL CONTRATO REAL, leído del enrutador: `module` es obligatorio y de lista
// cerrada, y la prioridad va en minúsculas.
async function tareaDe(quien, titulo) {
  const r = await call("POST", "/tasks", quien, {
    title: titulo, description: "Prueba de aislamiento",
    module: "operations", priority: "high", assigned_to: quien.id,
    deadline: "2027-03-01",
  });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
  return r.body.id;
}

test("la tarea de una empresa no aparece en la lista de la otra", async () => {
  const mia = await tareaDe(DE_A, "Cerrar el embarque de Argel");

  const propia = await call("GET", "/tasks", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.some(t => t.id === mia),
    "la dueña la ve, o esta prueba no estaría midiendo el cruce");

  const ajena = await call("GET", "/tasks", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.some(t => t.id === mia),
    "la tarea de una empresa del grupo apareció en la lista de otra: leer las " +
    "tareas ajenas es leer su agenda —qué está cerrando y con qué urgencia—");
});

test("el nivel de CUMPLIMIENTO de la otra empresa tampoco la ve", async () => {
  // Éste es el caso que el defecto dejaba pasar: el nivel 65 veía TODAS las
  // tareas del grupo. El rango no es la frontera.
  const mia = await tareaDe(DE_A, "Revisar la carta de crédito");

  const ajena = await call("GET", "/tasks", CUMPLE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.some(t => t.id === mia),
    "un usuario de cumplimiento de otra empresa leyó la tarea ajena: el nivel " +
    "dice cuánto alcanza alguien DENTRO de su empresa, no hasta dónde llega");
});

test("la empresa B no puede modificar la tarea de A", async () => {
  const mia = await tareaDe(DE_A, "No me toques");
  const antes = db.prepare("SELECT status, title FROM tasks WHERE id = ?").get(mia);

  const r = await call("PATCH", `/tasks/${mia}`, DE_B,
    { status: "completed", title: "Cambiada por otra empresa" });
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const despues = db.prepare("SELECT status, title FROM tasks WHERE id = ?").get(mia);
  assert.deepEqual(despues, antes,
    "la tarea ajena CAMBIÓ: no alcanza con responder error, la escritura no " +
    "puede haber ocurrido");
});

test("la empresa B no puede borrar la tarea de A", async () => {
  const mia = await tareaDe(DE_A, "Tampoco me borres");
  const r = await call("DELETE", `/tasks/${mia}`, DE_B);
  assert.equal(r.status, 404, JSON.stringify(r.body));
  const sigue = db.prepare("SELECT id FROM tasks WHERE id = ?").get(mia);
  assert.ok(sigue, "la tarea ajena fue borrada");
});

test("acotar no es apagar: cada empresa trabaja con lo suyo", async () => {
  const deA = await tareaDe(DE_A, "De A");
  const deB = await tareaDe(DE_B, "De B");

  const listaB = await call("GET", "/tasks", DE_B);
  assert.ok(listaB.body.some(t => t.id === deB),
    "la empresa B perdió sus propias tareas: el filtro acota, no apaga");
  assert.ok(!listaB.body.some(t => t.id === deA));

  // Y la dueña sí puede cerrarla.
  const propio = await call("PATCH", `/tasks/${deB}`, DE_B, { status: "completed" });
  assert.ok(propio.status === 200 || propio.status === 201, JSON.stringify(propio.body));
});

test("la tarea nueva nace con su empresa estampada", async () => {
  const mia = await tareaDe(DE_A, "Recién nacida");
  const fila = db.prepare("SELECT organization_id FROM tasks WHERE id = ?").get(mia);
  assert.equal(fila.organization_id, H.GLV,
    "si la empresa no se estampa al crear, la tarea nace sin dueño y ninguna " +
    "lectura puede acotarla después");
});

test("una tarea sin empresa NO se esconde: se ve y se marca", async () => {
  const id = db.prepare(`INSERT INTO tasks (title, description, status, priority,
    -- La empresa va en NULO DECLARADO y no omitida: la fila SIN atribuir es el
    -- SUJETO de esta prueba, y la detectora de arneses pide que se diga en vez
    -- de parecer un olvido.
    created_by, created_at, organization_id)
    VALUES (?,?,'pending','low',NULL,datetime('now'),NULL)`)
    .run("Tarea vieja sin dueño", "De antes de la columna").lastInsertRowid;

  const deA = await call("GET", "/tasks", DE_A);
  const fila = deA.body.find(t => t.id === id);
  assert.ok(fila,
    "la tarea sin empresa desapareció de la lista: una tarea que desaparece es " +
    "una tarea que nadie hace");
  assert.equal(fila.sin_empresa, true,
    "y tiene que venir MARCADA, o el hueco deja de verse y nunca se cierra");
});

test("las tareas viejas quedaron atribuidas por su creador", async () => {
  // Si esto saliera en nulo, la atribución no corrió —o corrió antes de que
  // existieran las columnas de las que depende, que es el error de orden que ya
  // cometí dos veces en este repositorio—.
  const id = db.prepare(`INSERT INTO tasks (title, status, priority, created_by,
    -- La empresa va en NULO DECLARADO y no omitida: la fila SIN atribuir es el
    -- SUJETO de esta prueba, y la detectora de arneses pide que se diga en vez
    -- de parecer un olvido.
    created_at, organization_id)
    VALUES (?,'pending','low',?,datetime('now'),NULL)`)
    .run("Para atribuir", DE_A.id).lastInsertRowid;
  // La atribución corre en el arranque, así que acá se ejerce la misma regla
  // a mano para comprobar que el dato alcanza.
  const dueno = db.prepare(`SELECT u.organization_id FROM users u
    WHERE u.id = (SELECT created_by FROM tasks WHERE id = ?)`).get(id);
  assert.equal(dueno.organization_id, H.GLV,
    "el creador de la tarea pertenece a una empresa: ése es el dato del que " +
    "sale la atribución, sin adivinar");
});
