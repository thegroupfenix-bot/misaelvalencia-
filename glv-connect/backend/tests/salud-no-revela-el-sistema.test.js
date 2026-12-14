"use strict";
// GOS-260 · `/health` deja de ser reconocimiento gratuito.
//
// EL DEFECTO, medido en el expediente de migración (7.6)
//
// `GET /health` es público —tiene que serlo, la plataforma lo usa para saber si
// el proceso está vivo— y devolvía:
//
//   · cuántos USUARIOS tiene la base,
//   · cuántos activos de medios hay, y
//   · el estado de TODAS las migraciones del esquema.
//
// Eso no es salud: es un inventario del sistema para cualquiera que pida una URL
// sin credenciales. El número de usuarios dice el tamaño de la empresa; el
// estado de las migraciones dice qué versión corre y por tanto qué defectos
// conocidos tiene.
//
// LO QUE ESTA PRUEBA AFIRMA, Y LAS DOS MITADES
//
// Que lo público no revela nada —y que sigue respondiendo 200, porque un
// `/health` que deja de contestar rompe la plataforma, que es peor que el
// defecto—. Y que el detalle sigue existiendo para quien diagnostica, detrás de
// autenticación y de nivel de dirección.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-salud";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

// Se usa el servidor REAL —`require("../server")`— y no el arnés de pruebas.
//
// El arnés arma su propia aplicación montando los archivos de `routes/`, y
// `/health` no vive en ninguno: vive en `server.js`. Mi primera versión usó el
// arnés y las cinco pruebas dieron 404: habrían pasado en verde el día que
// alguien borrara el endpoint, porque en el arnés nunca existió.
const H = require("./helpers/func-harness");
const db = H.db;
const app = require("../server");

let server, base, DIRECCION, AGENTE;

before(async () => {
  await new Promise(res => { server = app.listen(0, res); });
  base = `http://127.0.0.1:${server.address().port}`;
  DIRECCION = H.seed("salud_dir", "SUPER_ADMIN");
  AGENTE    = H.seed("salud_agente", "AGENTE");
});
after(() => server && server.close());

async function pedir(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    signal: AbortSignal.timeout(8000),
    headers: quien ? { Cookie: `glv_token=${quien.token}` } : {},
  });
  const texto = await res.text();
  let json = null; try { json = JSON.parse(texto); } catch {}
  return { status: res.status, body: json, texto };
}

test("el /health público sigue respondiendo 200 sin credenciales", async () => {
  // La mitad que impide que el arreglo rompa la plataforma. Un `/health` que
  // exige credenciales hace que el orquestador crea que el proceso está caído y
  // lo reinicie en ciclo.
  const r = await pedir("/health");
  assert.equal(r.status, 200, r.texto.slice(0, 200));
  assert.equal(r.body.ok, true);
  assert.ok(r.body.ts, "sin marca de tiempo no se puede saber si la respuesta es vieja");
});

test("y NO revela usuarios, medios ni el estado del esquema", async () => {
  const r = await pedir("/health");
  const texto = JSON.stringify(r.body);

  assert.equal(r.body.db, undefined,
    `el bloque de base de datos sigue saliendo en el /health público: ${texto}`);
  for (const palabra of ["users", "media_assets", "migrations"]) {
    assert.ok(!texto.includes(palabra),
      `el /health público nombra «${palabra}»: ${texto}`);
  }

  // Y nada que parezca un mensaje de error de la base: el `catch` devolvía
  // `e.message`, que suele traer rutas de archivo y nombres de tabla.
  assert.equal(r.body.error, undefined, `el /health público devuelve un error: ${texto}`);
});

test("el detalle existe para quien diagnostica, con nivel de dirección", async () => {
  // La otra mitad: esconder el detalle y no dejarlo en ninguna parte sería
  // quitarle a quien administra la única forma de ver si una migración corrió.
  const r = await pedir("/health/detail", DIRECCION);
  assert.equal(r.status, 200, r.texto.slice(0, 300));
  assert.equal(typeof r.body.db?.users, "number",
    `el detalle no trae el conteo de usuarios: ${JSON.stringify(r.body)}`);
  assert.ok(r.body.db.migrations !== undefined,
    "el detalle no trae el estado de las migraciones, que es para lo que sirve");
});

test("sin credenciales el detalle no se entrega", async () => {
  const r = await pedir("/health/detail");
  assert.ok([401, 403].includes(r.status),
    `el detalle se entregó sin autenticación con estado ${r.status}: ${r.texto.slice(0, 200)}`);
});

test("y un nivel bajo tampoco lo recibe: es información del sistema, no de la operación", async () => {
  const r = await pedir("/health/detail", AGENTE);
  assert.equal(r.status, 403,
    `un agente comercial recibió el inventario del sistema: ${r.texto.slice(0, 200)}`);
});

// ─── GOS-260 · El límite que le faltaba al restablecimiento ─────────────────
//
// `forgot-password` llevaba `authLimiter` —5 cada 15 minutos— y
// `reset-password` no llevaba ninguno propio: solo el límite global de la API,
// que es deliberadamente amplio porque tiene que dejar trabajar al sistema.
//
// El token del enlace es la única credencial de esa ruta, y el costo por
// intento era un `sha256`. Lo que el límite cierra no es adivinar el token
// —32 bytes al azar no se adivinan— es el intento MASIVO, que era gratis.
//
// Y LO ASIMÉTRICO ES LO QUE DELATABA EL OLVIDO: pedir el enlace estaba
// limitado y usarlo no.

test("el límite es el de la AMENAZA, no el de su ruta hermana", () => {
  // 60 cada 15 minutos mata el intento masivo igual que 5 y no bloquea a una
  // oficina donde varias personas comparten la IP del enrutador. Si alguien lo
  // baja a 5 «por simetría», esto lo dice.
  //
  // Esta afirmación lee el fuente, así que NO prueba que la ruta lo aplique:
  // eso lo prueba la de abajo, por conducta. Las dos hacen falta y lo aprendí
  // al revés: escribí primero esta sola, saboteé la ruta quitándole el límite
  // y la prueba siguió VERDE. Cuarta vez en la sesión que me pasa el mismo
  // patrón —una prueba que mira al lado de donde está el defecto—.
  const fuente = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "..", "middleware", "rateLimiter.js"), "utf8");
  // GOS-418 · El patrón termina en `[,)]` y no en `)`: el limitador acepta ahora
  // un TERCER argumento con su nombre, que es la clave del almacén compartido
  // para cuando el servidor corra varios procesos. Lo que esta prueba defiende
  // es el TAMAÑO —60 cada 15 minutos— y eso sigue fijo: con `60,` o con `60)`
  // casa, con `5` no. Ensanchar el patrón para aceptar un argumento nuevo es
  // distinto de aflojarlo para que pase un límite distinto; lo segundo lo sigue
  // poniendo rojo.
  assert.match(fuente, /const resetLimiter\s*=\s*rateLimit\(15 \* 60 \* 1000, 60[,)]/,
    "el límite de restablecimiento cambió de tamaño: si fue a propósito, " +
    "actualice esta prueba y el motivo escrito al lado del límite");
});

test("y la ruta de restablecimiento sigue funcionando con el límite puesto", async () => {
  // La otra mitad. Un límite mal puesto convierte la recuperación de contraseña
  // en algo que no se puede usar, y eso se descubre cuando alguien la necesita.
  const r = await fetch(`${base}/auth/reset-password`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "no-existe", newPassword: "una-contrasena-larga-1" }),
  });
  assert.equal(r.status, 400,
    `un token inválido tiene que responder 400, no ${r.status}: con 429 el ` +
    `límite estaría cortando el primer intento`);
});

test("LA RUTA lo aplica: pasado el tope, responde 429", async () => {
  // Va al final del archivo a propósito: gasta el presupuesto del límite para
  // esta IP, así que cualquier prueba de restablecimiento que venga después
  // recibiría 429 por culpa de ésta y no por el defecto que buscara.
  const intento = () => fetch(`${base}/auth/reset-password`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "no-existe", newPassword: "una-contrasena-larga-1" }),
  }).then(r => r.status);

  let bloqueado = false;
  // 70 intentos: el tope es 60, así que los diez últimos tienen que chocar.
  for (let i = 0; i < 70 && !bloqueado; i++) {
    if (await intento() === 429) bloqueado = true;
  }
  assert.ok(bloqueado,
    "setenta intentos de restablecer con un token inválido y ninguno fue " +
    "rechazado por el límite: la ruta no está aplicando `resetLimiter`, así " +
    "que probar tokens en masa sigue siendo gratis");
});
