"use strict";
// GOS-455 · El desplegable ofrece exactamente lo que el servidor acepta.
//
// La pantalla que carga una tarifa portuaria tiene tres desplegables —clase de
// tarifa, base de cobro y prorrateo— y el servidor valida contra tres listas que
// viven en `services/portTariffs.js`. Si la pantalla los copiara, serían dos
// copias de la misma regla, y una regla escrita dos veces se arregla una sola:
// el día que entre una clase nueva, el desplegable seguiría ofreciendo las
// viejas sin que nada avisara.
//
// Por eso la pantalla los PIDE por HTTP. Y esta prueba afirma que lo que esa
// ruta sirve es idéntico a lo que el servidor valida —no «parecido», idéntico y
// en el mismo orden—, porque el valor de leerlos de una sola fuente se pierde
// entero si la ruta sirve una lista distinta de la que la validación usa.
//
// LO QUE MÁS CUIDÉ: la comparación es contra el MÓDULO, no contra una lista
// escrita acá. Una prueba que compara la ruta contra una copia a mano mide lo
// desactualizada que está la copia, que es el defecto que ya encontré una vez en
// la tabla de «lo que cada módulo exige».
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-vocabularios-455";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const pt = require("../services/portTariffs");

const oid = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
const uid = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('tar455','x','SUPER_ADMIN','Tarifas','tar455@t.glv',1,?)`).run(oid).lastInsertRowid;
const token = jwt.sign({ id: uid, username: "tar455", role: "SUPER_ADMIN" },
                       process.env.JWT_SECRET, { expiresIn: "1h" });

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/tariffs", require("../routes/tariffs"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`; listo();
  });
}));
after(() => server && server.close());

async function get(ruta) {
  const res = await fetch(`${base}${ruta}`, { headers: { Cookie: `glv_token=${token}` } });
  let json = null;
  try { json = JSON.parse(await res.text()); } catch { /* no es JSON */ }
  return { status: res.status, body: json };
}

test("la ruta sirve los tres vocabularios que el servidor valida", async () => {
  const r = await get("/tariffs/service-chain");
  assert.equal(r.status, 200, JSON.stringify(r.body));

  assert.deepEqual(r.body.rate_types, pt.RATE_TYPES,
    "las clases de tarifa que la ruta sirve no son las que el servidor valida. " +
    "El desplegable ofrecería una clase que POST /tariffs/:id/items rechaza con " +
    "INVALID_RATE_TYPE, o escondería una que sí acepta.");

  assert.deepEqual(r.body.basis_types, pt.BASIS_TYPES,
    "las bases de cobro que la ruta sirve no son las del servidor. La base " +
    "decide SOBRE QUÉ se cobra —peso descargado, valor CIF, saldo mayor—, así " +
    "que una base equivocada no da error: da otra cifra.");

  assert.deepEqual(r.body.prorate_types, pt.PRORATE,
    "las formas de prorrateo no son las del servidor. Es la que más pesa: un " +
    "período de diez días tocado un solo día cuesta diez veces más con " +
    "PERIODO_COMPLETO que con PRORRATEADO.");
});

test("y no sirve listas vacías, que pasarían la comparación sin ofrecer nada", async () => {
  // Si alguien dejara las tres listas del servicio en `[]`, la prueba de arriba
  // seguiría verde —dos listas vacías son iguales— y el desplegable saldría sin
  // una sola opción. Una pantalla con un desplegable vacío no se puede usar, y
  // la prueba que la vigila diría que todo está bien.
  const r = await get("/tariffs/service-chain");
  for (const campo of ["rate_types", "basis_types", "prorate_types"]) {
    assert.ok(Array.isArray(r.body[campo]) && r.body[campo].length > 0,
      `${campo} llegó vacío: el desplegable saldría sin opciones y la ` +
      `comparación de arriba no lo notaría.`);
  }
  // Y la cadena de servicios, que ya se servía, sigue ahí: agregar campos a una
  // respuesta no puede quitar los que ya tenía.
  assert.ok(Array.isArray(r.body.chain) && r.body.chain.length > 0,
    "la cadena de servicios desapareció de la respuesta al agregarle los " +
    "vocabularios: quien la consumía se quedó sin ella.");
});
