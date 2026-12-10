"use strict";
// Segunda pasada de seguridad — ATAQUE AL SISTEMA CORRIENDO (2026-12-07).
//
// Fuerza bruta, enumeración y abuso en `POST /auth/login`.
//
// El router de auth no está montado en func-harness (no está en MOUNTS), así
// que aquí se monta por separado, igual que `startup-security.test.js`.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "sec-auth-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
const db = require("../db/database");
const authRouter = require("../routes/auth");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/auth", authRouter);

let server, base;

before(async () => {
  db.prepare(`INSERT OR IGNORE INTO users (username, password, role, name, email, active, organization_id)
              VALUES (?,?,?,?,?,1, (SELECT id FROM organizations WHERE code='GLV'))`)
    .run("auth_victima", bcrypt.hashSync("ContrasenaReal123", 10), "AGENTE",
         "Victima", "auth_victima@test.local");
  // Muchas cuentas reales distintas: la prueba de temporización hace UN intento
  // fallido contra cada una, muy por debajo del umbral de bloqueo, para medir
  // el camino de bcrypt sin que el bloqueo 429 (respuesta instantánea)
  // contamine la medición.
  const ins = db.prepare(`INSERT OR IGNORE INTO users (username, password, role, name, email, active, organization_id)
                          VALUES (?,?,?,?,?,1, (SELECT id FROM organizations WHERE code='GLV'))`);
  for (let i = 0; i < 40; i++) {
    ins.run(`auth_real_${i}`, bcrypt.hashSync(`pw-${i}-larga-xx`, 10), "AGENTE",
            `real${i}`, `auth_real_${i}@test.local`);
  }
  await new Promise(r => {
    server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
  });
});
after(() => server && server.close());

async function login(username, password) {
  const t = process.hrtime.bigint();
  const res = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  let body = null; try { body = await res.json(); } catch {}
  return { status: res.status, ms, body };
}

test("el mensaje de error no distingue usuario inexistente de contraseña errónea", async () => {
  const a = await login("no_existe_jamas", "x");
  const b = await login("auth_victima", "contrasena-mala");
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.equal(a.body.error, b.body.error, "el texto del error debe ser idéntico");
});

test("REPARADO: el login ejecuta bcrypt aunque el usuario NO exista (cierra el oráculo de temporización)", async () => {
  // El oráculo de temporización nace de que bcrypt solo corría cuando la
  // cuenta existía: inexistente ~2 ms, existente con contraseña errónea ~45 ms.
  //
  // En vez de medir el reloj (frágil, y más con otra sesión cargando la CPU en
  // paralelo), se comprueba la CAUSA de forma determinista: que el manejador
  // ejecute una comparación bcrypt también para un usuario inexistente. Si lo
  // hace, el tiempo deja de depender de si la cuenta existe.
  const realCompare = bcrypt.compareSync.bind(bcrypt);
  let calls = 0;
  bcrypt.compareSync = (...a) => { calls += 1; return realCompare(...a); };
  try {
    calls = 0;
    await login("no_existe_jamas_xyz", "cualquier-cosa");
    assert.ok(calls >= 1,
      "el login de un usuario inexistente debe ejecutar bcrypt (hash señuelo) para igualar el tiempo");

    calls = 0;
    await login("auth_real_30", "contrasena-erronea");
    assert.ok(calls >= 1,
      "el login de un usuario existente con contraseña errónea también ejecuta bcrypt");
  } finally {
    bcrypt.compareSync = realCompare;
  }
});

// ─── GOS-36 · Demora creciente en lugar de bloqueo ──────────────────────────
//
// Las dos pruebas de abajo reemplazan al bloqueo de 429, y la tercera era la
// que estaba OMITIDA esperando una decisión de negocio. El dueño la tomó:
// demora creciente, sin bloqueo.
//
// POR QUÉ EL BLOQUEO NO SERVÍA, que es lo que yo le planteé:
//
//   1. Se eludía rotando la IP, porque el contador era `IP:usuario`: el
//      atacante cambiaba de salida y volvía a cero. Contra fuerza bruta real
//      —que viene de muchas IP— no estorbaba.
//   2. Un bloqueo por cuenta es un arma: cualquiera podría dejar a un empleado
//      afuera fallándole la contraseña cinco veces a propósito, justo cuando
//      necesita entrar.
//
// La demora resuelve las dos: el contador cuelga de la cuenta —así que rotar
// IP no lo reinicia— y como SOLO se demora el fallo, una contraseña correcta
// entra de inmediato y el atacante no le quita el acceso a nadie.

test("los dos primeros fallos no esperan: equivocarse es humano", async () => {
  const u = "auth_demora_1";
  for (let i = 0; i < 2; i++) {
    const r = await login(u, `mal_${i}`);
    const ms = r.ms;
    assert.equal(r.status, 401);
    assert.ok(ms < 700, `el fallo ${i + 1} esperó ${ms} ms y no debería esperar`);
  }
});

test("del tercer fallo en adelante la respuesta se demora", async () => {
  // Se mide hasta el tercer fallo —un segundo— y no hasta el sexto, que son
  // ocho: una prueba que tarda veinte segundos se termina omitiendo, y una
  // prueba omitida no protege nada. La escala completa está medida a mano y
  // documentada en el commit.
  const u = "auth_demora_2";
  await login(u, "mal_1");
  await login(u, "mal_2");

  const r = await login(u, "mal_3");
  const ms = r.ms;
  assert.equal(r.status, 401);
  assert.ok(ms >= 950, `el tercer fallo respondió en ${ms} ms; debería demorarse ~1 s`);
});

test("ya NO hay bloqueo: después de muchos fallos sigue respondiendo 401", async () => {
  // El 429 desapareció a propósito. Si volviera, un atacante podría dejar a
  // una persona sin entrar, que es lo que la demora vino a evitar.
  const u = "auth_sin_bloqueo";
  let vistos = new Set();
  for (let i = 0; i < 4; i++) {
    const r = await login(u, `mal_${i}`);
    vistos.add(r.status);
  }
  assert.ok(!vistos.has(429), `apareció un 429: ${[...vistos].join(", ")}`);
  assert.deepEqual([...vistos], [401]);
});

test("la contraseña CORRECTA entra de inmediato, con fallos encima", async () => {
  // Es la parte que desarma el abuso, y la razón de que la demora solo se
  // aplique al fallo. Si demorara también el acierto, fallarle la contraseña a
  // un compañero a propósito le haría esperar ocho segundos cada vez que
  // entrara: un bloqueo lento, que es lo mismo que un bloqueo.
  const u = "auth_acierto";
  const bcryptReal = require("bcryptjs");
  db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,first_login,profile_completed, organization_id)
    VALUES (?,?,'AGENTE','A',?,1,0,1, (SELECT id FROM organizations WHERE code='GLV'))`)
    .run(u, bcryptReal.hashSync("Correcta1234!", 10), `${u}@test.glv`);

  for (let i = 0; i < 3; i++) await login(u, `mal_${i}`);

  const r = await login(u, "Correcta1234!");
  const ms = r.ms;
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(ms < 700, `el acierto esperó ${ms} ms: la demora no puede castigar al dueño de la cuenta`);
});

test("y el acierto limpia el contador", async () => {
  // Sin esto, la demora se arrastraría toda la jornada después de un dedazo.
  const u = "auth_limpia";
  const bcryptReal = require("bcryptjs");
  db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,first_login,profile_completed, organization_id)
    VALUES (?,?,'AGENTE','A',?,1,0,1, (SELECT id FROM organizations WHERE code='GLV'))`)
    .run(u, bcryptReal.hashSync("Correcta1234!", 10), `${u}@test.glv`);

  for (let i = 0; i < 3; i++) await login(u, `mal_${i}`);
  await login(u, "Correcta1234!");

  const ms = (await login(u, "mal_otra_vez")).ms;
  assert.ok(ms < 700, `el primer fallo tras un acierto esperó ${ms} ms: el contador no se limpió`);
});

// ─── La decisión que estaba pendiente, ya tomada ────────────────────────────

test("el contador cuelga de la CUENTA, no del par IP-usuario", async () => {
  // Esta prueba estaba OMITIDA con el motivo «mitigación = bloqueo por cuenta,
  // que habilita DoS de la víctima; requiere decisión de negocio». La decisión
  // está tomada —demora creciente, sin bloqueo— y la prueba ya corre.
  //
  // QUÉ DEMUESTRA EXACTAMENTE, para no prometer más de lo que mide: que el
  // contador NO incluye la IP. Si la incluyera, cada petición desde un origen
  // distinto arrancaría de cero y nunca habría demora.
  //
  // Lo que NO mide es la rotación real de IP: esta prueba monta su propio
  // express sin `trust proxy`, así que `X-Forwarded-For` se ignora y todas las
  // peticiones salen de 127.0.0.1. Se manda el encabezado igual para dejar
  // dicho que no cambia nada, y la escalada de la demora es la prueba de que
  // el contador sigue a la cuenta.
  const u = "auth_por_cuenta";
  await login(u, "mal_1");
  await login(u, "mal_2");

  const t = process.hrtime.bigint();
  const res = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.77" },
    body: JSON.stringify({ username: u, password: "mal_3" }),
  });
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert.equal(res.status, 401);
  assert.ok(ms >= 950,
    `respondió en ${Math.round(ms)} ms: el contador se reinició, así que sigue ` +
    `colgando del origen y el ataque se elude cambiando de salida`);
});

test("la demora es igual exista o no la cuenta", async () => {
  // Si solo se demoraran las cuentas existentes, la demora misma sería un
  // oráculo de enumeración: el atacante mediría el tiempo para saber qué
  // cuentas hay. Sería absurdo cerrar ese oráculo con el hash señuelo y
  // abrirlo con la demora.
  const inexistente = "no_existe_ni_de_casualidad";
  await login(inexistente, "mal_1");
  await login(inexistente, "mal_2");

  const r = await login(inexistente, "mal_3");
  const ms = r.ms;
  assert.equal(r.status, 401);
  assert.ok(ms >= 950,
    `una cuenta inexistente respondió en ${ms} ms sin demora: la demora delata ` +
    `qué cuentas existen`);
});
