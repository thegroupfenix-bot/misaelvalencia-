"use strict";
// GOS-262 · El registro de peticiones (expediente de migración 7.5)
//
// EL DEFECTO MEDIDO
//
// `server.js` tenía, antes de todo lo demás:
//
//   app.use((req, _res, next) => { console.log(`→ ${req.method} ${req.path}`); next(); });
//
// Una escritura sincrónica a stdout por cada petición HTTP, sin condicionar a
// producción y sin forma de apagarla. Y —lo que importa más— registraba la
// LLEGADA de la petición y nunca el resultado: ni estado ni duración. Un
// registro de acceso que no dice qué pasó no sirve para lo único que se hace
// con él, que es encontrar el 500, y cuesta lo mismo que uno que sí sirve.
//
// Aparte, `middleware/requestLogger.js` existía desde hacía tiempo, hacía
// exactamente lo correcto, y NINGUNA parte del sistema lo usaba.
//
// LO QUE ESTA PRUEBA AFIRMA
//
// 1. Que la línea sale al TERMINAR, con estado y duración: el dato que se
//    busca cuando algo falla.
// 2. Que no filtra nada sensible: ni el encabezado Authorization, ni la
//    cookie, ni un token puesto en la cadena de consulta. Esto reemplaza al
//    `SENSITIVE_HEADERS` que el archivo declaraba y que nadie leía.
// 3. Que `LOG_PETICIONES=off` lo apaga de verdad, en el servidor real.
// 4. Que el valor por omisión lo deja ENCENDIDO: un servidor propio sin
//    registro de acceso es un servidor que no se puede diagnosticar.
// 5. Que dice de qué empresa venía la petición, porque tres empresas
//    comparten el proceso.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const { requestLogger } = require("../middleware/requestLogger");

// ─── Arnés mínimo: un req/res de mentira y stdout capturado ─────────────────
//
// Se prueba el middleware directamente porque bajo el corredor de pruebas el
// registro está apagado a la fuerza (escribir en stdout corrompe el canal con
// que `node --test` habla con sus procesos hijos). El cableado real se mide
// más abajo, en un proceso aparte.
function correrRegistrador(req) {
  const escrituras = [];
  const original = process.stdout.write;
  const oyentes = {};
  const res = {
    statusCode: 200,
    setHeader(k, v) { this._headers = { ...(this._headers || {}), [k]: v }; },
    on(evento, fn) { oyentes[evento] = fn; },
  };

  let siguiente = false;
  process.stdout.write = (chunk) => { escrituras.push(String(chunk)); return true; };
  try {
    requestLogger(req, res, () => { siguiente = true; });
    oyentes.finish?.();
  } finally {
    process.stdout.write = original;
  }
  return { escrituras, res, siguiente };
}

test("la línea sale al TERMINAR, con estado y duración", () => {
  const { escrituras, siguiente } = correrRegistrador({
    method: "POST",
    path: "/operations",
    headers: {},
    user: { id: 7, organization_id: 3 },
  });

  assert.equal(siguiente, true, "el registrador no puede detener la petición");
  assert.equal(escrituras.length, 1, "una línea por petición, no dos");

  const linea = JSON.parse(escrituras[0]);
  assert.equal(linea.method, "POST");
  assert.equal(linea.route, "/operations");
  assert.equal(linea.status, 200, "sin el estado no se puede buscar el 500");
  assert.equal(typeof linea.duration_ms, "number", "sin la duración no se puede buscar lo lento");
  assert.ok(linea.request_id, "sin id no se pueden juntar dos líneas de la misma petición");
  assert.equal(linea.user_id, 7);
});

test("un 500 queda registrado COMO 500, que es el motivo de todo esto", () => {
  const escrituras = [];
  const original = process.stdout.write;
  const oyentes = {};
  const res = { statusCode: 200, setHeader() {}, on(e, fn) { oyentes[e] = fn; } };
  process.stdout.write = (c) => { escrituras.push(String(c)); return true; };
  try {
    requestLogger({ method: "GET", path: "/clients", headers: {} }, res, () => {});
    res.statusCode = 500;           // el manejador falla DESPUÉS del middleware
    oyentes.finish?.();
  } finally {
    process.stdout.write = original;
  }
  assert.equal(JSON.parse(escrituras[0]).status, 500);
});

test("dice de qué empresa venía la petición", () => {
  const { escrituras } = correrRegistrador({
    method: "GET", path: "/invoices", headers: {},
    user: { id: 2, organization_id: 11 },
  });
  assert.equal(JSON.parse(escrituras[0]).org_id, 11);

  // Y sin usuario no inventa una empresa: queda nulo, que es la verdad.
  const anon = correrRegistrador({ method: "GET", path: "/health", headers: {} });
  const l = JSON.parse(anon.escrituras[0]);
  assert.equal(l.org_id, null);
  assert.equal(l.user_id, null);
});

test("no filtra el token, ni la cookie, ni el Authorization", () => {
  const SECRETO = "eyJhbGciOiJIUzI1NiJ9.SECRETO-QUE-NO-DEBE-SALIR.xxx";
  const { escrituras } = correrRegistrador({
    method: "GET",
    path: "/clients/44",
    // `req.path` excluye la cadena de consulta a propósito; se pone acá para
    // que la prueba falle si alguien cambia `path` por `originalUrl`.
    originalUrl: `/clients/44?token=${SECRETO}&password=abc123`,
    headers: {
      authorization: `Bearer ${SECRETO}`,
      cookie: `glv_token=${SECRETO}`,
      "x-api-key": "CLAVE-DE-API",
    },
    body: { password: "abc123", nit: "900123456" },
    user: { id: 1, organization_id: 1, password_hash: "$2b$10$NO-DEBE-SALIR" },
  });

  const texto = escrituras.join("");
  for (const prohibido of [SECRETO, "abc123", "CLAVE-DE-API", "$2b$10$", "token="]) {
    assert.ok(!texto.includes(prohibido), `la línea de registro filtró: ${prohibido}`);
  }
  assert.equal(JSON.parse(texto).route, "/clients/44");
});

test("devuelve el id de petición en la respuesta, para poder cruzarlo", () => {
  const { escrituras, res } = correrRegistrador({
    method: "GET", path: "/health", headers: {},
  });
  const id = JSON.parse(escrituras[0]).request_id;
  assert.equal(res._headers["X-Request-Id"], id,
    "el id del registro y el de la respuesta tienen que ser el mismo, o no sirve de nada");
});

// ─── El cableado real, en un proceso aparte ────────────────────────────────
//
// Acá no se mide el middleware sino `server.js`: que lo monte, y que
// `LOG_PETICIONES` lo gobierne. Va en un proceso hijo porque bajo el corredor
// de pruebas el registro está apagado a la fuerza.
function arrancarYPedir(env) {
  const guion = `
    const http = require("http");
    const app = require(${JSON.stringify(path.join(__dirname, "..", "server.js"))});
    const srv = app.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      http.get({ host: "127.0.0.1", port: p, path: "/health" }, (r) => {
        r.resume();
        r.on("end", () => { srv.close(); process.exit(0); });
      }).on("error", () => process.exit(3));
    });
  `;
  const r = spawnSync(process.execPath, ["-e", guion], {
    encoding: "utf8",
    timeout: 60000,
    env: {
      ...process.env,
      NODE_TEST_CONTEXT: undefined,   // el hijo NO está bajo el corredor
      DB_PATH: ":memory:",
      JWT_SECRET: "prueba-registro",
      NODE_ENV: "development",
      ...env,
    },
  });
  // Las líneas del registrador son JSON; las de arranque, no.
  const lineas = String(r.stdout || "")
    .split("\n")
    .map(l => l.trim())
    .filter(l => l.startsWith("{") && l.includes("\"request_id\""))
    .map(l => JSON.parse(l));
  return { r, lineas };
}

test("por omisión el servidor SÍ registra, y la línea trae el estado", () => {
  const { r, lineas } = arrancarYPedir({});
  assert.equal(r.status, 0, `el servidor no arrancó: ${r.stderr}`);
  const salud = lineas.find(l => l.route === "/health");
  assert.ok(salud, `no salió ninguna línea de registro. stdout:\n${r.stdout}`);
  assert.equal(salud.status, 200);
  assert.equal(salud.method, "GET");
  assert.equal(typeof salud.duration_ms, "number");
});

test("LOG_PETICIONES=off lo apaga, y el servidor sigue atendiendo", () => {
  const { r, lineas } = arrancarYPedir({ LOG_PETICIONES: "off" });
  assert.equal(r.status, 0, `el servidor no arrancó con el registro apagado: ${r.stderr}`);
  assert.equal(lineas.length, 0,
    `con LOG_PETICIONES=off no debe salir ninguna línea de petición, y salieron ${lineas.length}`);
  // La otra mitad: apagar el registro no puede apagar el servidor. Si la
  // petición no se hubiera atendido, el hijo habría salido con 3.
});

test("ya no queda el registro de llegada que no decía qué pasó", () => {
  const fs = require("node:fs");
  // Sin las líneas de comentario. El comentario que explica POR QUÉ se quitó
  // cita el código quitado, y la primera versión de esta prueba se marcó a sí
  // misma: un detector que lee comentarios obliga a borrar la explicación para
  // que pase, y la explicación es justamente lo que impide que vuelva.
  const sinComentarios = (ruta) => fs.readFileSync(ruta, "utf8")
    .split("\n")
    .filter(l => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
    .join("\n");

  const server = sinComentarios(path.join(__dirname, "..", "server.js"));
  // El patrón exacto de lo que había: un console.log con la flecha y el método.
  assert.ok(!/console\.log\(\s*`→ \$\{req\.method\}/.test(server),
    "volvió el registro de llegada sin estado ni duración");

  const media = sinComentarios(path.join(__dirname, "..", "routes", "media.js"));
  assert.ok(!/console\.log\("\[proxy\] Fetching R2 asset:/.test(media),
    "volvió la escritura sincrónica por cada imagen servida");
});
