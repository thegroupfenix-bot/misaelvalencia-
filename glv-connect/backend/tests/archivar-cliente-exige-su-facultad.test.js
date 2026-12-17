"use strict";
// ─── GOS-444 · ARCHIVAR UN CLIENTE EXIGE SU FACULTAD POR LOS DOS CAMINOS ────
//
// ES EL MISMO DEFECTO QUE GOS-443, EN OTRO MÓDULO
//
// Ayer se cerró que desactivar un USUARIO se saltaba el permiso ANULAR
// mandando `active` en el cuerpo de una edición. Buscando ese patrón a
// propósito —en vez de esperar a tropezarlo— apareció idéntico en CLIENTES, y
// con una brecha más ancha:
//
//   PATCH /clients/:id/archive  exige clients.ARCHIVAR  o nivel 75
//   PUT   /clients/:id          exige clients.EDITAR    o nivel 40
//
// Y la segunda escribía `active`. O sea que un AGENTE —nivel 40, el piso que
// puede editar un cliente— archivaba a cualquiera mandando `active: false`,
// saltándose 35 niveles.
//
// LO QUE LO HACE PEOR QUE UNA FUGA DE PERMISO, y lo vi al medirlo: la ruta de
// archivar pone `active = 0` Y `lead_status = 'ARCHIVED'`. La de edición sólo
// ponía `active = 0`. El cliente quedaba A MEDIO ARCHIVAR: inactivo pero sin
// marcar como archivado, así que no entra ni en la lista de activos ni en la de
// archivados. Un expediente que no está en ninguna lista es uno que nadie
// vuelve a mirar.
//
// MEDIDO POR LAS DOS RUTAS CON EL MISMO USUARIO, antes del arreglo:
//   vía archivar → 403, nombrando el permiso y el nivel que le faltan.
//   vía edición  → 200, active = 0, lead_status = 'UNASSIGNED'.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-archivar";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let server, base, AGENTE, DIRECTOR, CLIENTE;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  // AGENTE es nivel 40 en la tabla de niveles: el piso que puede EDITAR un
  // cliente. Leído de `middleware/rbac.js`, no supuesto.
  AGENTE = H.seed("arch_agente", "AGENTE");
  DIRECTOR = H.seed("arch_director", "DIRECTOR");
  for (const u of [AGENTE, DIRECTOR]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "clients");
  }
  CLIENTE = db.prepare("INSERT INTO clients (name, active) VALUES (?,1)")
    .run("Cliente de la prueba de archivado").lastInsertRowid;
});
after(() => server && server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const ficha = () => db.prepare(
  "SELECT active, lead_status FROM clients WHERE id = ?").get(CLIENTE);

test("el agente no archiva por la ruta de archivar", async () => {
  const r = await call("PATCH", `/clients/${CLIENTE}/archive`, AGENTE,
    { reason: "prueba de la frontera" });
  assert.equal(r.status, 403,
    `la ruta de archivar dejó pasar a un nivel 40: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.equal(ficha().active, 1, "el cliente quedó inactivo pese al rechazo");
});

// LA MITAD QUE ESTABA ABIERTA.
test("el agente tampoco archiva por la ruta de edición", async () => {
  const r = await call("PUT", `/clients/${CLIENTE}`, AGENTE, { active: false });
  assert.notEqual(r.status, 200,
    "la ruta de edición aceptó archivar a un cliente sin la facultad ARCHIVAR: " +
    "un nivel 40 se salta el 75 mandando un campo más");

  const f = ficha();
  assert.equal(f.active, 1,
    `el cliente quedó con active=${f.active} por la ruta de edición, sin que nadie ` +
    "tuviera la facultad de archivar");
  assert.notEqual(f.lead_status, "ARCHIVED",
    "la ruta de edición archivó de verdad: eso tampoco corresponde acá");
});

// ACOTAR NO ES APAGAR: editar lo que sí le toca tiene que seguir funcionando.
test("el agente sigue pudiendo editar los demás campos del cliente", async () => {
  const antes = ficha();
  const r = await call("PUT", `/clients/${CLIENTE}`, AGENTE,
    { name: "Cliente con el nombre corregido" });
  assert.equal(r.status, 200,
    `el agente dejó de poder editar lo que sí le corresponde: ${JSON.stringify(r.body).slice(0, 200)}`);

  const nombre = db.prepare("SELECT name FROM clients WHERE id = ?").get(CLIENTE).name;
  assert.ok(String(nombre).includes("corregido"),
    `el cambio de nombre no quedó: «${nombre}»`);
  assert.equal(ficha().active, antes.active,
    "editar el nombre cambió el estado del expediente, que es otra facultad");
});

// Y el contrapeso del otro lado: quien SÍ tiene la facultad archiva, y deja el
// expediente COMPLETO —inactivo y marcado—, no a medio archivar.
test("quien tiene la facultad archiva, y deja el expediente completo", async () => {
  const r = await call("PATCH", `/clients/${CLIENTE}/archive`, DIRECTOR,
    { reason: "cierre de la relación comercial" });
  assert.equal(r.status, 200,
    `el director no pudo archivar: ${JSON.stringify(r.body).slice(0, 200)}`);

  const f = ficha();
  assert.equal(f.active, 0, "el expediente siguió activo pese al 200");
  assert.equal(f.lead_status, "ARCHIVED",
    `el expediente quedó inactivo pero con lead_status «${f.lead_status}»: ` +
    "a medio archivar no entra ni en la lista de activos ni en la de archivados");
});

// ── EL SEGUNDO DEFECTO DEL MISMO CICLO: UN BOTÓN QUE ANUNCIABA UN ÉXITO ────
//
// La asignación masiva de agente iba por `PUT /clients/:id`, que NO lee
// `assigned_agent`: no está entre los campos que desestructura. La petición
// devolvía 200, la pantalla decía «Agente asignado a N cliente(s)», y la
// columna seguía en nulo. Comprobado por la ruta antes de tocar nada.
//
// Estas dos afirmaciones fijan el contrato que la pantalla necesita: que la
// ruta de edición NO asigne —para que nadie vuelva a creer que sí— y que la
// que de verdad asigna lo haga.
test("la ruta de edición no asigna el agente, ni finge que lo hace", async () => {
  const otro = H.seed("arch_otro_agente", "AGENTE");
  const antes = db.prepare("SELECT assigned_agent FROM clients WHERE id = ?").get(CLIENTE).assigned_agent;

  await call("PUT", `/clients/${CLIENTE}`, DIRECTOR, { assigned_agent: otro.id });

  const despues = db.prepare("SELECT assigned_agent FROM clients WHERE id = ?").get(CLIENTE).assigned_agent;
  assert.equal(despues, antes,
    "la ruta de edición asignó el agente: si lo hace, hay dos caminos otra vez");
});

test("la ruta que sí asigna el agente lo deja asignado", async () => {
  const vendedor = H.seed("arch_vendedor", "AGENTE");
  const r = await call("PATCH", `/clients/${CLIENTE}/kyc-status`, DIRECTOR,
    { assigned_agent: vendedor.id });
  assert.equal(r.status, 200,
    `la ruta de asignación falló: ${JSON.stringify(r.body).slice(0, 200)}`);

  const quedó = db.prepare("SELECT assigned_agent FROM clients WHERE id = ?").get(CLIENTE).assigned_agent;
  assert.equal(quedó, vendedor.id,
    `la ruta respondió 200 y el agente quedó en ${JSON.stringify(quedó)}: ` +
    "es el defecto que esta prueba vino a cerrar, movido de sitio");
});
