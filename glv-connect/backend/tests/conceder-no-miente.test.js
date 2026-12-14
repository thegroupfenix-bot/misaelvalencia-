"use strict";
// GOS-281 · Conceder un acceso no puede decir que sí y no hacer nada
//
// EL DEFECTO, REPRODUCIDO ANTES DE TOCAR NADA
//
//   PUT /access/users/7/functions   { grant: ["no-es-un-numero"], … }
//   →  200  { ok: true }            y CERO filas en `user_functions`
//
// `Number("no-es-un-numero")` es `NaN`, que se enlaza como NULL; la columna es
// NOT NULL; y el `INSERT OR IGNORE` **se traga la violación** devolviendo
// `changes: 0`. Nadie miraba `changes`, así que la ruta respondía que concedió.
//
// EN EL MÓDULO DE PERMISOS ESO ES LO PEOR QUE PUEDE PASAR
//
// Quien administra queda convencido de que le dio acceso a alguien, y esa
// persona no lo tiene. Nadie vuelve a mirar una pantalla que dijo que sí: el
// defecto se descubre cuando el otro llama a decir que no puede entrar, y para
// entonces nadie relaciona las dos cosas.
//
// LO QUE MEDÍ SOBRE `OR IGNORE`, QUE ES LO QUE DECIDE EL ARREGLO
//
//   · una LLAVE FORÁNEA inexistente  →  **lanza**, no se traga
//   · un NOT NULL violado            →  `changes: 0`, se traga
//   · un CHECK violado               →  `changes: 0`, se traga
//
// Por eso un id inexistente reventaba con un 500 y un mensaje crudo, y un id
// ilegible pasaba en silencio. Y por eso no basta con mirar `changes`:
// `changes: 0` es también lo que devuelve una concesión REPETIDA, que es
// legítima y es la razón de que el `OR IGNORE` esté bien puesto. Hay que
// validar antes.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-conceder";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, pedir, jefe;

test("montaje", async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; pedir = H.client(s.base);
  jefe = H.seed("gos281_jefe", "SUPER_ADMIN");
});

const funcionesDe = (id) => db.prepare(
  "SELECT COUNT(*) c FROM user_functions WHERE user_id = ?").get(id).c;

test("un id de función ILEGIBLE se rechaza, nombrándolo", async () => {
  const v = H.seed("gos281_v1", "AGENTE");
  const r = await pedir("PUT", `/access/users/${v.id}/functions`, {
    token: jefe.token,
    body: { grant: ["no-es-un-numero"], reason: "prueba", valid_until: "2099-12-31" } });

  assert.equal(r.status, 400,
    `ESTE es el defecto: respondía ${r.status} «concedido» y no concedía nada`);
  assert.equal(r.body.error, "ID_INVALIDO");
  assert.deepEqual(r.body.valores, ["no-es-un-numero"],
    "el rechazo tiene que nombrar el valor que no sirve, o nadie sabe qué corregir");
  assert.equal(funcionesDe(v.id), 0);
});

test("un id de función DESCONOCIDO es un 400 que lo nombra, no un 500", async () => {
  const v = H.seed("gos281_v2", "AGENTE");
  const r = await pedir("PUT", `/access/users/${v.id}/functions`, {
    token: jefe.token,
    body: { grant: [999999], reason: "prueba", valid_until: "2099-12-31" } });

  assert.equal(r.status, 400,
    `antes devolvía 500 con «FOREIGN KEY constraint failed», que no le dice ` +
    `nada a quien administra`);
  assert.equal(r.body.error, "ID_DESCONOCIDO");
  assert.deepEqual(r.body.valores, [999999]);
});

test("y una concesión DE VERDAD sigue funcionando", async () => {
  // La otra mitad. Sin esto, «rechaza lo ilegible» pasaría también si la ruta
  // dejara de conceder cualquier cosa.
  const v = H.seed("gos281_v3", "AGENTE");
  const fn = db.prepare("SELECT id FROM functions LIMIT 1").get();
  assert.ok(fn, "hace falta el catálogo de funciones sembrado");

  const r = await pedir("PUT", `/access/users/${v.id}/functions`, {
    token: jefe.token,
    body: { grant: [fn.id], reason: "prueba", valid_until: "2099-12-31" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(funcionesDe(v.id), 1, "la función tiene que quedar concedida DE VERDAD");
});

test("conceder DOS VECES lo mismo sigue siendo legítimo", async () => {
  // Es la razón de que el `OR IGNORE` esté bien puesto, y la razón de que no
  // baste con mirar `changes`: una concesión repetida también da `changes: 0`.
  const v = H.seed("gos281_v4", "AGENTE");
  const fn = db.prepare("SELECT id FROM functions LIMIT 1").get();
  const cuerpo = { token: jefe.token,
    body: { grant: [fn.id, fn.id], reason: "prueba", valid_until: "2099-12-31" } };
  const r = await pedir("PUT", `/access/users/${v.id}/functions`, cuerpo);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(funcionesDe(v.id), 1, "el id repetido no duplica la fila");
});

test("lo mismo en las funciones de un CARGO y en las dimensiones", async () => {
  // Los otros dos sitios con la misma forma: un id ilegible dejaba el cargo
  // sin la función, o a la persona sin la dimensión, y la respuesta decía sí.
  const pos = db.prepare("SELECT id FROM positions LIMIT 1").get();
  if (pos) {
    const r = await pedir("PUT", `/access/positions/${pos.id}/functions`, {
      token: jefe.token, body: { functions: ["x"], reason: "prueba" } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "ID_INVALIDO");
    assert.equal(r.body.campo, "functions");
  }

  const v = H.seed("gos281_v5", "AGENTE");
  const rd = await pedir("PUT", `/access/users/${v.id}/dimensions`, {
    token: jefe.token, body: { dimensions: [0] } });
  assert.equal(rd.status, 400, JSON.stringify(rd.body));
  assert.equal(rd.body.error, "ID_INVALIDO",
    "el cero tampoco es un identificador: no hay fila con id 0");
});

test("lo que `INSERT OR IGNORE` se traga y lo que no, medido acá", () => {
  // Esta es la medición de la que sale el diseño del arreglo. Si algún día
  // SQLite cambia de conducta, esta prueba lo dice antes de que el arreglo
  // deje de ser el correcto.
  db.exec(`DROP TABLE IF EXISTS gos281_hijas; DROP TABLE IF EXISTS gos281_padres;
           CREATE TABLE gos281_padres (id INTEGER PRIMARY KEY);
           CREATE TABLE gos281_hijas (
             pid INTEGER NOT NULL REFERENCES gos281_padres(id),
             m TEXT NOT NULL, UNIQUE(pid, m));`);
  try {
    db.prepare("INSERT INTO gos281_padres (id) VALUES (1)").run();
    const ins = db.prepare("INSERT OR IGNORE INTO gos281_hijas (pid, m) VALUES (?,?)");

    assert.throws(() => ins.run(999, "X"), /FOREIGN KEY/,
      "una llave foránea inexistente LANZA: no se traga, y por eso un id " +
      "desconocido daba 500 en vez de pasar en silencio");

    assert.equal(ins.run(null, "X").changes, 0,
      "un NOT NULL violado SÍ se traga: es exactamente el camino del `NaN`");

    assert.equal(ins.run(1, "X").changes, 1, "la buena entra");
    assert.equal(ins.run(1, "X").changes, 0,
      "y la repetida también da 0: por eso `changes` solo no distingue «ya " +
      "estaba» de «no se pudo»");
  } finally {
    db.exec("DROP TABLE IF EXISTS gos281_hijas; DROP TABLE IF EXISTS gos281_padres;");
  }
});

test("cierre", () => { srv?.close(); });

test("la comprobación de existencia NO se puede usar sobre una tabla de empresa", () => {
  // La detectora de alcance marcó mi ayudante porque interpola el nombre de la
  // tabla, y tenía razón: una consulta así puede acabar leyendo cualquier cosa
  // según lo que le pase el llamador.
  //
  // `functions` y `dimensions` son catálogos del sistema y leerlas sin filtro
  // de empresa es correcto —lo comprobé contra `ORG_SCOPED`, no lo supuse—.
  // Pero una MARCA sola sería una promesa sobre los llamadores futuros. La
  // lista lo vuelve una garantía, y esta prueba la defiende: sin ella, el día
  // que alguien pase una tabla acotada, la marca que dice «global a propósito»
  // pasaría a ser falsa y nadie se enteraría.
  const fs = require("node:fs");
  const path = require("node:path");
  const ruta = fs.readFileSync(path.join(__dirname, "..", "routes", "access.js"), "utf8");

  assert.match(ruta, /CATALOGOS_GLOBALES = new Set\(\["functions", "dimensions"\]\)/,
    "desapareció la lista que acota qué tablas puede leer el ayudante");
  assert.match(ruta, /existen\(\) solo lee catálogos globales/,
    "y el motivo del rechazo, que es lo que le dice a quien lo use mal qué hacer");

  // Y que las dos sigan siendo globales de verdad. Si alguna pasara a tener
  // columna de empresa, la lista se volvería el agujero.
  const ts = require("../services/tenantScope");
  for (const t of ["functions", "dimensions"]) {
    assert.equal(ts.ORG_SCOPED.has(t), false,
      `${t} pasó a estar acotada por empresa: leerla sin filtro ya no es ` +
      `correcto, y hay que sacarla de CATALOGOS_GLOBALES`);
  }
});
