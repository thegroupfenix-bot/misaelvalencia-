"use strict";

// ─── GOS-418 · EL LIMITADOR, PARA CUANDO EL SERVIDOR CORRA VARIOS PROCESOS ──
//
// EL PROBLEMA, de la decisión 4 de la puesta en marcha: el limitador guardaba
// sus marcas de tiempo en un `Map` del PROCESO. Con uno funciona; con varios,
// cada proceso cuenta los suyos y un tope de 4 intentos se vuelve 4 POR
// PROCESO. Son doce limitadores, y siete de ellos protegen formularios
// PÚBLICOS —cotización, proveedores, KYC y registro—, que es justo donde el
// abuso importa.
//
// LO QUE EL DOCUMENTO DE PUESTA EN MARCHA DECÍA DE MÁS, medido antes de tocar
// nada: el bloqueo del ACCESO no está afectado. Su contador vive en la tabla
// `login_attempts`, no en memoria, así que la protección contra fuerza bruta
// —la que más importa— ya es correcta con varios procesos.
//
// POR OMISIÓN NO CAMBIA NADA. `RATE_LIMIT_ALMACEN` vale `memoria` si nadie dice
// otra cosa, que es el comportamiento de hoy con su coste cero.
//
// LO QUE ESTA PRUEBA DEFIENDE, y las dos mitades hacen falta:
//   · con el almacén en BASE, dos limitadores independientes —que es lo que son
//     dos procesos— comparten la cuenta;
//   · con el almacén en MEMORIA, NO la comparten. Sin esta segunda mitad, un
//     almacén compartido que estuviera siempre encendido pasaría la prueba, y
//     eso sería cobrarle una escritura por petición a quien corre un solo
//     proceso sin que nadie se lo pidiera.
//
// Se corre en procesos de verdad —`spawnSync`— y no cambiando una variable en
// el mismo proceso: el módulo lee `RATE_LIMIT_ALMACEN` al cargarse, así que
// medirlo en caliente mediría la caché de módulos de Node, no el limitador.

const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const RAIZ = path.join(__dirname, "..");

// El guion corre DENTRO del proceso hijo: crea dos limitadores distintos con el
// mismo nombre —dos procesos sirviendo la misma ruta— y gasta el tope en el
// primero. Si el almacén se comparte, el segundo ya está agotado.
const GUION = `
const path = require("node:path");
const rateLimit = require(path.join(${JSON.stringify(RAIZ)}, "middleware", "rateLimiter.js")).rateLimit;

const unoU = rateLimit(60 * 1000, 2, "prueba-compartir");
const otroU = rateLimit(60 * 1000, 2, "prueba-compartir");

function pedir(medio) {
  let estado = 200;
  const req = { ip: "10.0.0.9" };
  const res = { status(c) { estado = c; return this; }, json() { return this; } };
  medio(req, res, () => {});
  return estado;
}

// Se gasta el tope en el PRIMER limitador.
pedir(unoU); pedir(unoU);
// Y se pregunta al SEGUNDO, que es el otro proceso.
console.log(JSON.stringify({ tercera_en_el_otro: pedir(otroU) }));
`;

function correrCon(almacen) {
  const guion = path.join(os.tmpdir(), `gos-limitador-${almacen}-${process.pid}.js`);
  const dbTmp = path.join(os.tmpdir(), `gos-limitador-${almacen}-${process.pid}.sqlite`);
  fs.writeFileSync(guion, GUION);
  try {
    const r = spawnSync(process.execPath, [guion], {
      encoding: "utf8",
      env: { ...process.env, RATE_LIMIT_ALMACEN: almacen, DB_PATH: dbTmp, NODE_ENV: "test" },
    });
    assert.equal(r.status, 0,
      `el proceso hijo falló con ${almacen}:\n${r.stderr?.slice(0, 1200)}`);
    const linea = r.stdout.trim().split("\n").filter(l => l.startsWith("{")).pop();
    return JSON.parse(linea);
  } finally {
    for (const f of [guion, dbTmp, `${dbTmp}-wal`, `${dbTmp}-shm`]) {
      try { fs.unlinkSync(f); } catch { /* puede no existir */ }
    }
  }
}

test("con el almacén en BASE, dos limitadores comparten la cuenta", () => {
  const r = correrCon("base");
  assert.equal(r.tercera_en_el_otro, 429,
    "el segundo limitador dejó pasar una petición que ya estaba sobre el tope. " +
    "Con varios procesos eso multiplica el límite por el número de procesos: " +
    "un tope de 4 intentos en el formulario de registro se vuelve 4 por proceso.");
});

test("y con el almacén en MEMORIA, NO la comparten", () => {
  // El contrapeso. Sin él, dejar el almacén compartido siempre encendido
  // pasaría la prueba de arriba, y eso le cobraría una escritura por petición a
  // quien corre un solo proceso sin que nadie se lo haya pedido.
  const r = correrCon("memoria");
  assert.equal(r.tercera_en_el_otro, 200,
    "con el almacén en memoria cada limitador cuenta lo suyo, que es el " +
    "comportamiento de hoy. Si esto sale 429, el almacén compartido quedó " +
    "encendido por omisión.");
});

test("y sin nombre, el almacén compartido se niega en vez de fundir contadores", () => {
  // Dos de los doce limitadores comparten ventana y tope —KYC y cotización
  // pública, 15 min y 10—, así que sin nombre compartirían contador y se
  // limitarían entre ellos. Es mejor no arrancar que arrancar limitando mal.
  const guion = path.join(os.tmpdir(), `gos-limitador-sinnombre-${process.pid}.js`);
  fs.writeFileSync(guion, `
    const path = require("node:path");
    const { rateLimit } = require(path.join(${JSON.stringify(RAIZ)}, "middleware", "rateLimiter.js"));
    try { rateLimit(1000, 5); console.log("NO SE QUEJO"); }
    catch (e) { console.log("SE QUEJO: " + e.message.slice(0, 60)); }
  `);
  try {
    const r = spawnSync(process.execPath, [guion], {
      encoding: "utf8",
      env: { ...process.env, RATE_LIMIT_ALMACEN: "base", NODE_ENV: "test" },
    });
    assert.match(r.stdout, /SE QUEJO/,
      `se aceptó un limitador sin nombre con el almacén compartido:\n${r.stdout}${r.stderr?.slice(0, 600)}`);
  } finally {
    try { fs.unlinkSync(guion); } catch { /* puede no existir */ }
  }
});
