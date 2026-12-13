"use strict";
// GOS-352 · Cotizar a un destino que alguien CERRÓ.
//
// EL DEFECTO, MEDIDO ANTES DE ESCRIBIR UNA LÍNEA
//
// `health_requirement_routes` registra qué parejas origen-destino una persona
// confirmó y cuáles RETIRÓ —con fecha, autor y motivo—. Busqué quién consultaba
// esa tabla en todo el servidor: `routes/livestock.js`, y nadie más. La
// cotización comercial no la miraba.
//
// O sea que se podía emitir una cotización a un destino que alguien había
// cerrado a propósito. La nota de la cola de trabajo lo dice sin rodeos:
// «cotizar a un destino cerrado es exactamente el error que cuesta un contenedor
// devuelto». Y lo peor del caso es que el dato estaba ahí: no faltaba
// información, faltaba la pregunta.
//
// LAS TRES RESPUESTAS, Y POR QUÉ NO SON DOS
//
// La nota pedía «no avisar, BLOQUEAR». Aplicado tal cual sobre una tabla que
// está a medio cargar, mañana no se podría cotizar a NINGÚN destino. Eso no es
// mejorar, es romper lo que funciona.
//
//   RETIRADA  → BLOQUEA. Una persona afirmó que está cerrada.
//   SIN_DATO  → AVISA y queda en la bitácora. Nadie ha dicho nada, y el sistema
//               no puede distinguir «cerrada» de «todavía sin cargar».
//   CONFIRMADA→ pasa.
//
// Tratar el silencio como un cierre sería inventar una regla del negocio.
// Tratar un cierre declarado como un aviso sería desoír a quien lo declaró.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-destino-cerrado";

const H = require("./helpers/func-harness");
const hreq = require("../services/healthRequirements");

const COT = {
  quantity: 1000, unit: "kg", incoterm: "CIF", currency: "USD",
  product_code: "BOV-001",
};

function ruta(origen, destino, especie, { retirada = false } = {}) {
  const info = H.db.prepare(
    `INSERT INTO health_requirement_routes
       (origin_country, destination_country, species_code, source, confirmed_by,
        confirmed_at)
     VALUES (?, ?, ?, 'prueba', 1, '2026-01-01')`).run(origen, destino, especie);
  if (retirada) {
    H.db.prepare(
      `UPDATE health_requirement_routes
          SET withdrawn_at = '2026-06-01', withdrawn_by = 1,
              withdraw_reason = ?
        WHERE id = ?`)
      .run("brote de fiebre aftosa en la zona de origen", info.lastInsertRowid);
  }
  return info.lastInsertRowid;
}

test("una ruta RETIRADA bloquea la cotización, y dice por qué", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos352_com", "COMMERCIAL_DIRECTOR");
    ruta("CO", "DZ", "BOVINO", { retirada: true });

    const r = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { ...COT, origin_country: "CO", destination_country: "DZ" },
    });

    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "RUTA_RETIRADA");

    // El motivo tiene que viajar: un bloqueo que no dice por qué se lee como
    // una falla del sistema, y alguien lo termina quitando «porque estorba».
    assert.match(String(r.body.detail), /fiebre aftosa/,
      "el motivo que escribió quien retiró la ruta tiene que llegar a quien cotiza");
    assert.match(String(r.body.detail), /Ganader/,
      "y tiene que decir DÓNDE se arregla, no solo que no se puede");

    assert.equal(
      H.db.prepare("SELECT COUNT(*) c FROM commercial_quotes WHERE destination_country='DZ'")
        .get().c, 0,
      "y no se guarda nada: un bloqueo que deja la fila creada no es un bloqueo");
  } finally { server.close(); }
});

test("una ruta VIGENTE deja cotizar sin aviso", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos352_com2", "COMMERCIAL_DIRECTOR");
    ruta("CO", "SA", "BOVINO");

    const r = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { ...COT, origin_country: "CO", destination_country: "SA" },
    });

    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.aviso_ruta ?? null, null,
      "una ruta confirmada no debe avisar nada: un aviso que sale siempre deja " +
      "de leerse, y entonces el que importa tampoco se lee");
  } finally { server.close(); }
});

test("sin ningún dato de la ruta se cotiza, PERO queda en la bitácora", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos352_com3", "COMMERCIAL_DIRECTOR");
    // Ninguna fila para CO → EG. Nadie ha dicho nada.

    const r = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { ...COT, origin_country: "CO", destination_country: "EG" },
    });

    assert.equal(r.status, 201,
      "el silencio NO bloquea: con el catálogo a medio cargar, bloquear dejaría " +
      `al grupo sin poder cotizar a ningún destino. ${JSON.stringify(r.body)}`);
    assert.match(String(r.body.aviso_ruta), /Nadie ha confirmado/,
      "pero tiene que avisar");

    // LA MITAD QUE IMPORTA: el aviso queda guardado. Uno que solo se pinta se
    // pierde con el refresco, y después nadie puede decir si se cotizó a ciegas
    // o sobre una ruta comprobada.
    const linea = H.db.prepare(
      `SELECT action, result, detail FROM commercial_quote_audit
        WHERE quote_id = ? AND action = 'RUTA_SIN_CONFIRMAR'`).get(r.body.id);
    assert.ok(linea,
      "el aviso tiene que entrar a la bitácora de la cotización: el día que un " +
      "embarque se devuelva, es lo único que dice si se cotizó a ciegas");
    assert.equal(linea.result, "AVISO");
    assert.match(String(linea.detail), /sin verificar/);
  } finally { server.close(); }
});

test("una ruta retirada y OTRA vigente de la misma pareja deja cotizar", () => {
  // EL CONTRAPESO, y es el caso que hace que esto no sea un bloqueo tonto.
  //
  // Una pareja origen-destino tiene una fila POR ESPECIE. Que se cierre la ruta
  // del bovino no cierra la del ovino. Si el bloqueo mirara «¿hay alguna
  // retirada?» en vez de «¿queda alguna vigente?», cerrar una especie habría
  // cerrado el destino entero para todos los productos.
  ruta("UY", "CN", "BOVINO", { retirada: true });
  ruta("UY", "CN", "OVINO");

  const a = hreq.admisibilidadDeRuta("UY", "CN");
  assert.equal(a.estado, "CONFIRMADA",
    "queda una ruta vigente, así que el destino sigue abierto para algo");
  assert.equal(a.retiradas, 1, "y la retirada sigue contada, no desaparece");
});

test("la pregunta no distingue mayúsculas ni espacios", () => {
  // Los códigos de país llegan de un formulario. `co` y `CO ` son el mismo
  // país, y si la consulta no normaliza, el bloqueo se esquiva escribiendo el
  // destino en minúsculas: la peor clase de guarda, la que parece estar.
  ruta("BR", "QA", "BOVINO", { retirada: true });
  assert.equal(hreq.admisibilidadDeRuta(" br ", "qa").estado, "RETIRADA",
    "normalizar no es cosmético: sin eso el bloqueo se esquiva con minúsculas");
});

test("sin origen o sin destino no inventa un veredicto", () => {
  assert.equal(hreq.admisibilidadDeRuta("", "DZ").estado, "SIN_DATO");
  assert.equal(hreq.admisibilidadDeRuta("CO", null).estado, "SIN_DATO");
});
