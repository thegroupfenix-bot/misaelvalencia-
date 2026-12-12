"use strict";
// GOS-52 · El dictamen veterinario que decide si un lote embarca.
//
// EL DEFECTO
//
// `vet_inspections` existe con `head_inspected`, `head_fit`, `head_unfit`,
// `findings`, `verdict`, `veterinarian` y `license_number`: el molde exacto de
// lo que `assessFitness` calcula. Y la función no persistía nada.
//
// El dictamen que decide si un lote embarca se calculaba, se devolvía y se
// olvidaba. Si mañana un animal llega enfermo al destino, no hay forma de
// mostrar qué dijo el veterinario antes de embarcar ni quién lo dijo.
//
// Y LA PUERTA ERA `VER`
//
// `POST /livestock/fitness` estaba guardada con `requirePerm(M, "VER")` —una
// lectura— para un acto que decide si un lote embarca. Mientras nada se
// guardaba, eso no dejaba rastro; al persistir pasa a ser una vulnerabilidad
// de verdad: un dictamen firmado por quien no podía dictaminar, en la base,
// con nombre y apellido.
//
// Por eso los dos se arreglaron juntos. Persistir primero y guardar después
// habría CREADO el agujero.
//
// ESTE ARCHIVO NO EXISTÍA
//
// De quince tablas de sanidad animal, siete no las tocaba ninguna consulta ni
// ninguna prueba. `assessFitness` no tenía UNA sola prueba en todo el
// repositorio: el cálculo que decide un embarque no estaba verificado.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-aptitud";

const db = require("../db/database");
const ah = require("../services/animalHealth");
const router = require("../routes/livestock");

let seq = 0;
function usuario(nombre, rol) {
  const org = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'livestock')")
    .run(id);
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

// SUPER_ADMIN alcanza APROBAR por nivel; AGENTE no.
const VETERINARIO = usuario("Dora Milena Vélez", "SUPER_ADMIN");
const AGENTE = usuario("apt_agente", "AGENTE");

// GOS-74 · El lote nace con su EMPRESA.
//
// `animal_lots` tiene columna de organización desde GOS-74 y el dictamen la
// exige. Un arnés que siembra lotes sin empresa crea filas que el código no
// puede ver: es la décima vez en esta sesión que una prueba resulta menos
// realista que el sistema, y la décima que el sistema tiene razón.
//
// Antes pasaba porque `assessFitness` tenía una rama `created_by IS NULL` que
// dejaba entrar al lote sin autor. Esa rama existía por la falta de columna, y
// se fue con ella.
function lote(quien = VETERINARIO) {
  const code = `LOT-APT-${++seq}`;
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(quien.id)?.organization_id ?? null;
  return db.prepare(`INSERT INTO animal_lots
    (lot_code, species_code, head_count, created_by, organization_id)
    VALUES (?, 'BOV', 40, ?, ?)`).run(code, quien.id, org).lastInsertRowid;
}

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/livestock", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: JSON.stringify(cuerpo),
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const APTO   = (n) => ({ tag_number: `T${n}`, decision: "APTO" });
const NOAPTO = (n, reason) => ({ tag_number: `T${n}`, decision: "NO_APTO",
                                 reason_code: reason, note: "observado en corral" });

test("el dictamen queda guardado con el veredicto y los números", async () => {
  const id = lote();
  const r = await call("/livestock/fitness", VETERINARIO, {
    lotId: id, license_number: "TP-12345", location: "Corral 3",
    assessments: [APTO(1), APTO(2), APTO(3),
                  NOAPTO(4, ah.UNFIT_REASONS[0])],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.verdict, "APTO_PARCIAL");
  assert.ok(r.body.inspection_code, "tiene que devolver el consecutivo");

  const fila = db.prepare("SELECT * FROM vet_inspections WHERE lot_id = ?").get(id);
  assert.ok(fila, "EL DICTAMEN TIENE QUE QUEDAR: antes no se guardaba nada");
  assert.equal(fila.verdict, "APTO_PARCIAL");
  assert.equal(fila.head_inspected, 4);
  assert.equal(fila.head_fit, 3);
  assert.equal(fila.head_unfit, 1);
  assert.equal(fila.license_number, "TP-12345");
  assert.equal(fila.location, "Corral 3");

  // Los no aptos con etiqueta y causa: sin esto el veredicto es un número sin
  // explicación, y un número sin explicación no se audita.
  const hallazgos = JSON.parse(fila.findings);
  assert.equal(hallazgos.length, 1);
  assert.equal(hallazgos[0].tag, "T4");
  assert.equal(hallazgos[0].reason, ah.UNFIT_REASONS[0]);
});

test("el veterinario que firma es el usuario autenticado, no el del formulario", async () => {
  // La lección de GOS-38, aprendida con las firmas de SST: pasar el nombre
  // desde el cuerpo dejaba que cualquiera firmara con el nombre de otro. Un
  // dictamen veterinario tiene el mismo peso: es el papel con el que un lote
  // embarca.
  const id = lote();
  const r = await call("/livestock/fitness", VETERINARIO, {
    lotId: id, license_number: "TP-999",
    veterinarian: "Otro Nombre Cualquiera",
    veterinarian_name: "Otro Nombre Cualquiera",
    assessments: [APTO(1), APTO(2)],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare("SELECT veterinarian, created_by FROM vet_inspections WHERE lot_id = ?")
    .get(id);
  assert.equal(fila.veterinarian, "Dora Milena Vélez",
    "el nombre sale de la base por el id del usuario autenticado");
  assert.notEqual(fila.veterinarian, "Otro Nombre Cualquiera");
  assert.equal(fila.created_by, VETERINARIO.id);
});

test("sin tarjeta profesional se registra, pero se dice", async () => {
  // `users` no tiene columna de tarjeta profesional, así que el número lo
  // escribe quien inspecciona y el sistema NO lo verifica. Decirlo es más
  // honesto que callarlo, y queda como pregunta para el dueño.
  const id = lote();
  const r = await call("/livestock/fitness", VETERINARIO, {
    lotId: id, assessments: [APTO(1)] });
  assert.equal(r.status, 200);
  assert.match(r.body.aviso, /tarjeta profesional/,
    "un dictamen sin la licencia de quien lo emite no sirve ante una autoridad sanitaria");
  assert.ok(db.prepare("SELECT 1 FROM vet_inspections WHERE lot_id = ?").get(id),
    "pero se registra: el dictamen existió y tiene que quedar");
});

test("un agente NO puede emitir un dictamen veterinario", async () => {
  // La puerta era `VER` —una lectura— para un acto que decide si un lote
  // embarca. `GANADO_VETERINARIA` es la única función del sistema que concede
  // `livestock.APROBAR`: el verbo ya estaba declarado para esto.
  const id = lote();
  const r = await call("/livestock/fitness", AGENTE, {
    lotId: id, assessments: [APTO(1), APTO(2)] });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM vet_inspections WHERE lot_id = ?")
                 .get(id).c, 0,
    "y no deja dictamen: un dictamen de quien no puede dictaminar es peor que ninguno");
});

test("el veredicto se deriva del conteo y no se puede mandar", async () => {
  // Mandar `verdict: "LOTE_APTO"` con un animal no apto adentro sería embarcar
  // un animal enfermo con un papel que dice que estaba sano.
  const id = lote();
  const r = await call("/livestock/fitness", VETERINARIO, {
    lotId: id, verdict: "LOTE_APTO", license_number: "TP-1",
    assessments: [NOAPTO(1, ah.UNFIT_REASONS[0]), NOAPTO(2, ah.UNFIT_REASONS[0])],
  });
  assert.equal(r.body.verdict, "LOTE_RECHAZADO",
    "todos no aptos es lote rechazado, diga lo que diga el formulario");
  assert.equal(db.prepare("SELECT verdict FROM vet_inspections WHERE lot_id = ?")
                 .get(id).verdict, "LOTE_RECHAZADO");
});

test("una causa de rechazo que no está en la lista no entra", async () => {
  const id = lote();
  const r = await call("/livestock/fitness", VETERINARIO, {
    lotId: id, assessments: [NOAPTO(1, "SE_VE_RARO")] });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "INVALID_UNFIT_REASON");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM vet_inspections WHERE lot_id = ?")
                 .get(id).c, 0, "y no deja dictamen a medio hacer");
});

test("sin lote, el cálculo sirve para consultar y lo dice", async () => {
  // Se puede querer el cálculo sin expediente —una revisión previa en finca—
  // y eso no es un error. Lo que no puede es parecer que quedó registrado.
  const r = await call("/livestock/fitness", VETERINARIO, {
    assessments: [APTO(1), APTO(2)] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.verdict, "LOTE_APTO");
  assert.equal(r.body.inspection_id, undefined);
  assert.match(r.body.aviso, /de qué lote/);
});

test("el consecutivo del dictamen usa el año de la operación, no el de UTC", () => {
  // El 31 de diciembre a las 19:00 de Bogotá el reloj del servidor ya está en
  // el año siguiente, y el consecutivo es la referencia con la que se busca un
  // dictamen después. Es la misma clase que GOS-45 cerró en las vigencias.
  const fecha = require("../utils/fechaLocal");
  const id = lote();
  const r = ah.assessFitness({ lotId: id, userId: VETERINARIO.id,
    licenseNumber: "TP-ANIO", assessments: [APTO(1)] });
  assert.equal(r.ok, true);
  // GOS-129 · El código lleva ahora la EMPRESA entre el prefijo y el año
  // —`INS-GLV-2026-00005`— porque dos empresas del grupo no comparten
  // numeración. Lo que esta prueba defiende sigue siendo el AÑO, y el año
  // sigue saliendo del día de la operación y no del reloj del servidor.
  assert.match(r.inspection_code, new RegExp(`^INS-[A-Z]+-${fecha.hoy().slice(0, 4)}-\\d{5}$`),
    `el consecutivo tiene que llevar el año de la operación: ${r.inspection_code}`);
});
