"use strict";
process.env.DB_PATH = process.env.DB_PATH || ":memory:";

// GOS-527 · Un `Origin` desconocido no convierte la aplicación en 500.
//
// EL DEFECTO QUE ESTA PRUEBA CIERRA, Y CÓMO SE VIO
//
// El dueño tenía dos dominios: el de Railway servía GOS y `gos.glvservicesexp.com`
// salía EN BLANCO. Los dos devolvían 200 a `curl`, los dos servían el MISMO
// bundle —mismo sha256—, y el `API_BASE` compilado era mismo origen en los dos.
// Nada de eso explicaba el blanco… hasta mirarlo con un navegador:
//
//   200  GET /login                      ← el HTML sí llegaba
//   500  GET /assets/index-*.js          ← el bundle reventaba
//   500  GET /assets/index-*.css
//
// La causa: `server.js` respondía a un origen no permitido con
// `cb(new Error(...))`. El paquete `cors` pasa ese error a `next(err)`, sube al
// manejador global, y TODA respuesta que llevara ese `Origin` —archivos
// estáticos incluidos— salía 500.
//
// Y Vite emite el bundle CON `crossorigin`:
//
//   <script type="module" crossorigin src="/assets/index-….js">
//
// Ese atributo hace que el navegador pida el archivo en modo CORS y mande
// `Origin` AUNQUE LA PETICIÓN SEA DEL MISMO ORIGEN. Por eso `curl` veía la app
// —curl no manda `Origin`— y el navegador veía una pantalla en blanco.
//
// POR QUÉ NO ALCANZA CON AGREGAR EL DOMINIO A LA LISTA BLANCA
//
// Hay que agregarlo igual, pero eso tapa este caso y no la causa: el día que
// aparezca otro dominio —o que alguien incruste la aplicación— vuelve a pasar.
// Lo que esta prueba fija es la REGLA: un origen desconocido se queda sin
// cabeceras de CORS, que es lo que de verdad bloquea una lectura ajena, y no
// convierte la respuesta en un error del servidor.
//
// ─── POR QUÉ NO USA `makeApp()` DEL ANDAMIAJE ───────────────────────────────
//
// Porque `makeApp()` NO monta el middleware de CORS: arma los routers y nada
// más. La primera versión de esta prueba lo usaba, y cuatro de sus cinco
// afirmaciones pasaban SIN PROBAR NADA —no había CORS que probar—. La única
// que falló fue la contraprueba, y por eso existe.
//
// Así que acá se monta el middleware REAL —el mismo `makeOriginChecker` de
// `utils/corsOrigin.js`, el mismo `cors`, el mismo manejador de error final— y
// además se comprueba que `server.js` siga usando esa forma, para que el
// cableado no pueda volver atrás sin que esto se ponga rojo.

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const express = require("express");
const cors = require("cors");
const { validateAndNormalizeOrigins, makeOriginChecker } = require("../utils/corsOrigin");

const PERMITIDO = "https://gos.ejemplo-permitido.test";
const DESCONOCIDO = "https://un-dominio-que-nadie-autorizo.example";

// El mismo armado de `server.js`, con una lista blanca de una sola entrada.
const VALIDADOS = validateAndNormalizeOrigins([PERMITIDO], true);
const isAllowedOrigin = makeOriginChecker(VALIDADOS, true);

function armar(modo) {
  const app = express();
  app.use(cors({
    origin(origin, cb) {
      if (isAllowedOrigin(origin)) return cb(null, true);
      // `modo` existe SOLO para que esta prueba pueda demostrar que detecta el
      // defecto: con "error" reproduce lo que había, con "false" lo arreglado.
      return modo === "error"
        ? cb(new Error(`Origin ${origin} not allowed by CORS`))
        : cb(null, false);
    },
    credentials: true,
  }));
  app.get("/health", (_q, r) => r.json({ ok: true }));
  // El mismo manejador de error final de `server.js`: sin él, el error de CORS
  // daría la página de error de Express y no un 500 con cuerpo.
  app.use((err, _q, r, _n) => {
    if (!r.headersSent) r.status(500).json({ error: "Error interno del servidor" });
  });
  return app;
}

const servidores = [];
async function levantar(modo) {
  const s = http.createServer(armar(modo));
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  servidores.push(s);
  return `http://127.0.0.1:${s.address().port}`;
}

after(() => { for (const s of servidores) s.close(); });

async function pedir(base, ruta, origin) {
  const r = await fetch(`${base}${ruta}`, { headers: origin ? { Origin: origin } : {} });
  return { status: r.status, acao: r.headers.get("access-control-allow-origin") };
}

test("un Origin desconocido no devuelve 500", async () => {
  const base = await levantar("false");
  const con = await pedir(base, "/health", DESCONOCIDO);
  assert.notEqual(con.status, 500,
    "un origen desconocido devuelve 500: así es como el bundle del dominio " +
    "nuevo reventaba y la pantalla quedaba en blanco");

  // Y da LO MISMO que sin `Origin`. Si difieren, la cabecera está cambiando el
  // resultado y no solo las cabeceras de la respuesta.
  const sin = await pedir(base, "/health", null);
  assert.equal(con.status, sin.status,
    `con Origin da ${con.status} y sin Origin da ${sin.status}: la cabecera no ` +
    `debería cambiar el código de respuesta`);
});

test("al origen desconocido no se le mandan cabeceras de CORS", async () => {
  // Esto es lo que de verdad bloquea una lectura entre orígenes. El 500 no
  // bloqueaba nada: rompía todo, que no es lo mismo.
  const base = await levantar("false");
  const r = await pedir(base, "/health", DESCONOCIDO);
  assert.equal(r.acao, null,
    `al origen desconocido se le devolvió «access-control-allow-origin: ${r.acao}»: ` +
    `el arreglo abrió la puerta en vez de cerrarla`);
});

test("un origen permitido sí recibe sus cabeceras", async () => {
  // La contraprueba, y no es decorativa: sin ella, las dos de arriba pasarían
  // igual con el CORS apagado del todo, que es el arreglo equivocado. Esta
  // misma afirmación fue la que descubrió que la primera versión de esta prueba
  // no montaba CORS ninguno.
  const base = await levantar("false");
  const r = await pedir(base, "/health", PERMITIDO);
  assert.notEqual(r.status, 500);
  assert.equal(r.acao, PERMITIDO,
    "un origen permitido se quedó sin cabeceras de CORS: el arreglo rompió el " +
    "acceso legítimo entre orígenes en vez de arreglarlo");
});

test("y la prueba DETECTA el defecto: con el error, sale 500", async () => {
  // Una prueba que no se pone roja ante el defecto que dice vigilar no vigila
  // nada. Acá se monta a propósito la forma vieja y se exige el 500.
  const base = await levantar("error");
  const r = await pedir(base, "/health", DESCONOCIDO);
  assert.equal(r.status, 500,
    "con `cb(new Error(...))` ya NO sale 500: entonces esta prueba dejó de " +
    "vigilar lo que dice vigilar, y hay que averiguar por qué antes de confiar " +
    "en las de arriba");
});

test("server.js no responde a un origen desconocido con un error", async () => {
  // Las de arriba prueban la REGLA sobre un middleware armado acá. Ésta prueba
  // el CABLEADO: que `server.js` siga usando esa forma. Sin ella, alguien puede
  // volver a poner `cb(new Error(...))` en el servidor de verdad y la regla
  // seguiría verde sobre un middleware de mentira.
  const fuente = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const sinComentarios = fuente
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/cb\(\s*new Error/.test(sinComentarios),
    "`server.js` volvió a responder con `cb(new Error(...))` a un origen no " +
    "permitido. Eso convierte CUALQUIER petición con ese `Origin` en un 500 " +
    "—el bundle incluido, porque Vite lo emite con `crossorigin`— y deja la " +
    "aplicación en blanco sin un solo mensaje de error.");
  assert.ok(/cb\(\s*null,\s*false\s*\)/.test(sinComentarios),
    "`server.js` ya no responde `cb(null, false)` al origen no permitido: " +
    "revisar qué lo reemplazó antes de dar esto por bueno.");
});
