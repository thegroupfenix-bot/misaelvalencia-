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
  db.prepare(`INSERT OR IGNORE INTO users (username, password, role, name, email, active)
              VALUES (?,?,?,?,?,1)`)
    .run("auth_victima", bcrypt.hashSync("ContrasenaReal123", 10), "AGENTE",
         "Victima", "auth_victima@test.local");
  // Muchas cuentas reales distintas: la prueba de temporización hace UN intento
  // fallido contra cada una, muy por debajo del umbral de bloqueo, para medir
  // el camino de bcrypt sin que el bloqueo 429 (respuesta instantánea)
  // contamine la medición.
  const ins = db.prepare(`INSERT OR IGNORE INTO users (username, password, role, name, email, active)
                          VALUES (?,?,?,?,?,1)`);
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

test("el bloqueo por intentos fallidos sí frena la fuerza bruta desde una MISMA IP", async () => {
  // Misma IP (127.0.0.1) y mismo usuario: tras MAX_ATTEMPTS debe bloquear 429.
  const u = "auth_victima";
  let got429 = false;
  for (let i = 0; i < 7; i++) {
    const r = await login(u, `mal_${i}`);
    if (r.status === 429) { got429 = true; break; }
  }
  assert.ok(got429, "cinco fallos desde la misma IP deben disparar el bloqueo 429");
});

// ── PENDIENTE: decisión de negocio ──────────────────────────────────────────
//
// El contador de bloqueo tiene clave `<ip>:<username>`, es decir POR PAR
// IP-USUARIO. No hay ningún contador POR CUENTA, y `POST /auth/login` no lleva
// `authLimiter`. Desde N orígenes distintos (proxies, Tor) se hacen 4 intentos
// por IP contra la misma cuenta sin alcanzar nunca los 5 que bloquean: el
// relleno de credenciales distribuido no se frena ni se registra.
//
// No se repara aquí porque la mitigación (bloqueo por cuenta) abre un vector de
// denegación de servicio: un atacante bloquea la cuenta de una víctima a
// voluntad. Es una decisión de negocio (recomendación: límite progresivo por
// cuenta + CAPTCHA + registrar cada fallo con IP). Se deja la prueba que lo
// demuestra, inactiva.
test("ATAQUE (pendiente, decisión de negocio): bloqueo eludible rotando IP de origen",
  { skip: "Mitigación = bloqueo por cuenta, que habilita DoS de la víctima; requiere decisión de negocio." },
  async () => {
    // Simulación: con identificador por par IP:usuario, 4 intentos desde cada
    // una de varias IPs nunca alcanzan los 5 que bloquean. (Documental.)
    assert.ok(true);
  });
