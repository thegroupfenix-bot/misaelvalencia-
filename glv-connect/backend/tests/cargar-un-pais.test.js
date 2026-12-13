"use strict";
// GOS-357 · Cargar un país al catálogo, desde la aplicación.
//
// POR QUÉ ESTA RUTA EXISTE
//
// El catálogo se declara «core trading countries»: es PARCIAL a propósito, y
// hasta hoy solo crecía con un cambio de código y un despliegue. Medido: no
// había una sola ruta para agregar un país.
//
// Desde GOS-354 cotizar EXIGE que el país esté en el catálogo. Sin una forma de
// cargarlo, esa validación sería una muralla: convertiría «país que todavía no
// cargamos» en «país inválido», y nadie en GLV podría destrabarlo sin tocar el
// código. Una guarda que solo el programador puede abrir no es una guarda, es
// una dependencia.
//
// POR QUÉ NO SE VALIDÓ EN TODAS PARTES, que es la otra mitad de la decisión
//
// `legal_entities.country_code` —la sede que firma la factura— y
// `logistics_providers.country` NO se validan contra el catálogo. Una sociedad
// puede estar constituida en cualquier jurisdicción y un transportador puede ser
// de cualquier país: validar ahí contra un catálogo parcial bloquearía trabajo
// legítimo. La validación se queda donde un código equivocado ANULA UN BLOQUEO
// DE SEGURIDAD, que es la cotización.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-cargar-pais";

const H = require("./helpers/func-harness");

const PANAMA = {
  code: "PA", name: "Panama", name_es: "Panamá",
  region: "Americas", subregion: "North America",
};

test("se puede cargar un país que falta, y queda utilizable al cotizar", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos357_cli", "COMMERCIAL_DIRECTOR");

    // Panamá no está en el catálogo: jurisdicción plausible para una sociedad
    // del grupo y destino plausible, y hasta hoy no había cómo cargarla.
    assert.ok(!H.db.prepare("SELECT 1 FROM country_catalog WHERE code='PA'").get(),
      "la prueba parte de que PA no está");

    const r = await pedir("POST", "/clients/catalog/countries",
      { token: u.token, body: PANAMA });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.code, "PA");
    assert.equal(r.body.name_es, "Panamá");

    // LA MITAD QUE IMPORTA: que sirva para lo que estaba bloqueando. Un país
    // cargado que la cotización sigue rechazando no resuelve nada.
    const cot = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { product_code: "BOV-001", quantity: 100, unit: "kg",
              incoterm: "CIF", currency: "USD",
              origin_country: "CO", destination_country: "PA" } });
    assert.equal(cot.status, 201,
      `el país recién cargado tiene que poder cotizarse. ${JSON.stringify(cot.body)}`);
  } finally { server.close(); }
});

test("un código de tres letras se rechaza", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos357_cli2", "COMMERCIAL_DIRECTOR");
    const r = await pedir("POST", "/clients/catalog/countries",
      { token: u.token,
        body: { ...PANAMA, code: "PAN" } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "CODIGO_INVALIDO",
      "con tres letras el mismo país quedaría cargado dos veces y los bloqueos " +
      "de ruta mirarían el código equivocado: es exactamente el escape que " +
      "GOS-354 cerró");
  } finally { server.close(); }
});

test("una región que el sistema no conoce se rechaza, y dice cuáles hay", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos357_cli3", "COMMERCIAL_DIRECTOR");
    const r = await pedir("POST", "/clients/catalog/countries",
      { token: u.token,
        body: { code: "NZ", name: "New Zealand", name_es: "Nueva Zelanda",
                region: "Pacífico", subregion: "Islas" } });

    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "REGION_DESCONOCIDA",
      "los perfiles sanitarios resuelven por país y caen al perfil base de la " +
      "UE cuando no encuentran uno propio: una región inventada rompería esa " +
      "resolución EN SILENCIO, que es lo peor que puede pasar con un expediente");

    // Y tiene que decir cuáles sirven: un rechazo que no ofrece la salida
    // obliga a adivinar, y quien adivina abandona.
    assert.ok(Array.isArray(r.body.regiones) && r.body.regiones.length > 0,
      "el rechazo tiene que listar las regiones válidas");
    assert.ok(r.body.regiones.includes("Middle East / Gulf Region"),
      "con las que ya existen de verdad");
  } finally { server.close(); }
});

test("cargar dos veces el mismo país no lo pisa", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos357_cli4", "COMMERCIAL_DIRECTOR");

    const r = await pedir("POST", "/clients/catalog/countries",
      { token: u.token,
        body: { code: "DZ", name: "Otro nombre", name_es: "Otro",
                region: "Americas", subregion: "North America" } });

    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "PAIS_YA_EXISTE");
    assert.equal(
      H.db.prepare("SELECT name_es FROM country_catalog WHERE code='DZ'").get().name_es,
      "Argelia",
      "y el nombre que ya estaba NO se pisa: un INSERT OR REPLACE acá le " +
      "cambiaría el nombre y la región a un país que ya tiene expedientes");
  } finally { server.close(); }
});

test("sin permiso no se puede cargar un país", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    // MEDIA_MANAGER (35) está bajo el piso de 65 y no administra clientes.
    const u = H.seed("gos357_mirona", "MEDIA_MANAGER");
    const r = await pedir("POST", "/clients/catalog/countries",
      { token: u.token, body: { ...PANAMA, code: "UZ", name: "Uzbekistan" } });
    assert.ok(r.status === 403 || r.status === 404,
      `el catálogo de países lo comparten las tres empresas: cargarlo no puede ` +
      `quedar abierto a cualquiera. ${JSON.stringify(r.body)}`);
  } finally { server.close(); }
});
