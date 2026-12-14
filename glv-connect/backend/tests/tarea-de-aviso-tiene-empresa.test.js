"use strict";
// GOS-287 · La tarea de aviso no cae en el vacío
//
// CÓMO APARECIÓ
//
// Del mismo barrido de notas desactualizadas. `tenantScope` decía que «`tasks`
// no tiene columna de empresa propia». La tiene, y la tabla **ya estaba
// registrada** como acotada. Lo que faltaba no era la columna: era el repaso de
// las consultas.
//
// Y el repaso destapó esto: dos escrituras —el aviso de un lead de cotización y
// el de revisión de un proveedor— creaban la tarea SIN estampar la empresa.
//
// LO QUE PRODUCÍA, REPRODUCIDO
//
// Con `tasks` registrada, una tarea de empresa nula no la ve NINGUNA consulta
// acotada: medido, ni siquiera su propio destinatario. Así que el aviso de
// «asignar agente a este lead» no aparecía en la lista de nadie.
//
// Los dos comentarios de esas rutas advierten, con razón, que «un aviso que cae
// en el vacío es peor que no tenerlo porque alguien cree que se envió». Eso es
// justo lo que estaba pasando, por un motivo distinto del que describen.
//
// LO QUE SE DECIDIÓ, Y LO QUE NO
//
// La empresa se DEDUCE del destinatario: la tarea es de la empresa de quien
// tiene que hacerla. No se inventa, no cambia a quién se le asigna, y no decide
// la PREGUNTA 12 del dueño —a quién avisarle por cargo sigue abierto—.

const crypto = require("node:crypto");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-tarea-aviso-empresa";
process.env.NODE_ENV = "test";
// El intake entra por un PUENTE con clave, no con sesión: lo leí del enrutador
// después de que mi primera versión mandara un cuerpo inventado y recibiera 401.
const BRIDGE = crypto.randomBytes(24).toString("hex");
process.env.QUOTE_BRIDGE_SECRET = BRIDGE;

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const tenant = require("../services/tenantScope");

let srv, base;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; base = s.base;
});
after(() => srv?.close());

// Los nombres de los campos también se leyeron del enrutador: `empresa`,
// `contacto`, `tel`, `destino`, `producto`, `cantidad` — no los que yo supuse.
async function intake(cuerpo) {
  const res = await fetch(`${base}/quotes/intake`, {
    method: "POST",
    headers: { "Content-Type": "application/json",
               "X-GLV-Bridge-Key": BRIDGE,
               "X-Forwarded-For": "192.0.2.77" },
    body: JSON.stringify(cuerpo) });
  let body = null; try { body = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body };
}

// El destinatario del aviso: la ruta busca por CARGO, así que se siembra con el
// cargo que busca y con empresa, que es de donde sale la de la tarea.
const GERENTE = H.seed("gos287t_gerente", "COMMERCIAL_MANAGER");

function tareaDe(titulo) {
  return db.prepare(`SELECT id, title, assigned_to, organization_id FROM tasks
     WHERE title LIKE ? ORDER BY id DESC LIMIT 1`).get(`%${titulo}%`);
}

describe("La tarea de aviso tiene empresa", () => {

test("el lead sin agente crea una tarea CON empresa, y su destinatario la ve", async () => {
  // El formato de `glv_code` y de `retry_id` también se leyó de la validación:
  // GLV-COT-AAAA-NNNNNN y un UUID de 36 caracteres, más un objeto `form`.
  // Tres formas inventadas y tres respuestas 400 antes de ir a leerlas.
  const r = await intake({
    glv_code: "GLV-COT-2026-000287", retry_id: crypto.randomUUID(), kind: "quote",
    empresa: "Empresa Ficticia 287 SA", contacto: "Persona Ficticia",
    email: "lead287@example.invalid", tel: "3000000000",
    destino: "Destino ficticio", producto: "Carne congelada", cantidad: "1 FCL",
    form: { origen: "prueba" } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.lead_status, "UNASSIGNED", JSON.stringify(r.body));

  const t = tareaDe("ASIGNAR AGENTE");
  assert.ok(t, "el lead no creó la tarea de aviso");
  assert.ok(t.organization_id,
    "la tarea quedó sin empresa, así que no la ve ninguna consulta acotada: " +
    JSON.stringify(t));

  // Y la mitad que de verdad importa: que su destinatario la VEA por el camino
  // real, el filtro de alcance. Comprobar solo la columna dejaría pasar el día
  // que el filtro cambie de forma.
  const f = tenant.filtroDeUsuario(t.assigned_to, "t");
  const vistas = db.prepare(`SELECT t.id FROM tasks t WHERE ${f.sql}`).all(...f.params);
  assert.ok(vistas.some(x => x.id === t.id),
    "su propio destinatario no ve la tarea: " + JSON.stringify({ t, vistas }));
});

test("la empresa de la tarea es la del destinatario, no otra", () => {
  const t = tareaDe("ASIGNAR AGENTE");
  const suya = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(t.assigned_to).organization_id;
  assert.equal(t.organization_id, suya,
    "la tarea quedó en una empresa que no es la de quien debe atenderla: " +
    JSON.stringify(t));
  assert.equal(t.organization_id, GERENTE.organizationId ?? suya);
});

});
