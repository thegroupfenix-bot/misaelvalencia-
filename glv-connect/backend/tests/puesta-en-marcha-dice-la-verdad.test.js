"use strict";
// GOS-280 · El documento de puesta en marcha dice la verdad
//
// POR QUÉ ESTE ARCHIVO EXISTE
//
// En esta sesión he encontrado **seis veces** un documento desactualizado, y
// siempre en la dirección peligrosa: afirmando algo que el código ya no hace.
// `docs/PUESTA_EN_MARCHA_SERVIDOR_PROPIO.md` es el que alguien va a seguir
// paso a paso para encender el servidor propio, así que una afirmación falsa
// ahí no cuesta tiempo de lectura: cuesta un servidor mal configurado.
//
// Esta prueba ata las cifras y los valores del documento al código. Si alguien
// cambia el puerto por omisión, la versión mínima de Node o el mínimo de la
// clave de firma, el documento se pone rojo y hay que corregirlo.
//
// LO QUE NO PUEDE HACER, Y SE DICE
//
// No comprueba la prosa ni las decisiones del dueño: comprueba los HECHOS
// verificables. Que el documento explique bien por qué la base no puede vivir
// dentro del contenedor es cosa de quien lo escribe; que diga «8080» cuando el
// código dice 8080, eso sí se puede medir.

// La base EN MEMORIA, y como primera línea ejecutable: la prueba 6 carga
// `db/database` para contar columnas, y sin esto escribiría en la base de
// DESARROLLO —compartida y persistente—. Lo atrapó la detectora del
// repositorio, no yo.
process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-puesta-en-marcha";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const DOC = fs.readFileSync(
  path.join(RAIZ, "..", "docs", "PUESTA_EN_MARCHA_SERVIDOR_PROPIO.md"), "utf8");
const SERVER = fs.readFileSync(path.join(RAIZ, "server.js"), "utf8");

test("la versión mínima de Node coincide con package.json", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(RAIZ, "package.json"), "utf8"));
  const exigida = String(pkg.engines?.node || "");
  const m = /(\d+)/.exec(exigida);
  assert.ok(m, `package.json no declara engines.node: «${exigida}»`);
  assert.match(DOC, new RegExp(`Node \\| \\*\\*${m[1]} o superior`),
    `package.json exige Node ${m[1]} y el documento dice otra cosa`);
});

test("el puerto por omisión coincide con server.js", () => {
  const m = /process\.env\.PORT\s*\|\|\s*(\d+)/.exec(SERVER);
  assert.ok(m, "server.js dejó de declarar un puerto por omisión reconocible");
  assert.match(DOC, new RegExp(`\\*\\*${m[1]}\\*\\* por omisión`),
    `server.js usa el puerto ${m[1]} y el documento dice otro`);
});

test("el mínimo de la clave de firma coincide con la guarda", () => {
  const m = /minimum (\d+)/.exec(SERVER);
  assert.ok(m, "server.js dejó de declarar el mínimo de JWT_SECRET");
  assert.match(DOC, new RegExp(`\\*\\*${m[1]} caracteres\\*\\*`),
    `la guarda exige ${m[1]} caracteres y el documento dice otra cosa`);
});

test("la zona de operación por omisión coincide con el ayudante de fechas", () => {
  const fecha = fs.readFileSync(path.join(RAIZ, "utils", "fechaLocal.js"), "utf8");
  const m = /ZONA_POR_OMISION\s*=\s*"([^"]+)"/.exec(fecha);
  assert.ok(m, "fechaLocal.js dejó de declarar la zona por omisión");
  assert.ok(DOC.includes(m[1]),
    `la zona por omisión es ${m[1]} y el documento no la menciona`);
});

test("las dos variables SIN LAS CUALES no arranca siguen siendo esas dos", () => {
  // Si alguien agrega una tercera guarda de arranque, el documento tiene que
  // nombrarla: alguien va a seguir esta lista para configurar el servidor.
  assert.match(SERVER, /JWT_SECRET is not set/,
    "la guarda de JWT_SECRET cambió de forma o desapareció");
  const dbjs = fs.readFileSync(path.join(RAIZ, "db", "database.js"), "utf8");
  assert.match(dbjs, /SEED_ADMIN_PASSWORD is required/,
    "la guarda de SEED_ADMIN_PASSWORD cambió de forma o desapareció");

  for (const v of ["JWT_SECRET", "SEED_ADMIN_PASSWORD"]) {
    assert.ok(DOC.includes(v), `el documento no nombra ${v}`);
  }
});

test("las herramientas que el documento manda correr existen", () => {
  assert.ok(fs.existsSync(path.join(RAIZ, "herramientas", "cifras-sucias.js")),
    "el documento manda correr una herramienta que no está");
  assert.match(DOC, /herramientas\/cifras-sucias\.js/);

  // Y el número de columnas que anuncia, contra lo que la herramienta ve de
  // verdad. Una cifra en un documento de instalación o es exacta o no se pone.
  const { buscarCifrasSucias } = require("../herramientas/cifras-sucias");
  const db = require("../db/database");
  const { columnas } = buscarCifrasSucias(db);
  const m = /\*\*([\d.]+) columnas numéricas en (\d+) tablas\*\*/.exec(DOC);
  assert.ok(m, "el documento dejó de decir cuántas columnas revisa");
  const anunciadas = Number(m[1].replace(/\./g, ""));
  // Con margen: el esquema crece entre ciclos y la cifra no tiene que ser
  // exacta al día, pero sí del mismo orden. Un 10 % de deriva ya quiere decir
  // que hay que actualizarla.
  assert.ok(Math.abs(anunciadas - columnas) / columnas < 0.1,
    `el documento anuncia ${anunciadas} columnas y la herramienta ve ${columnas}`);
});

test("el documento separa lo medido de lo que decide el dueño", () => {
  // Lo que hace útil este documento no es la lista de variables: es que no
  // mezcle un hecho con una decisión. Si esa sección desaparece, el documento
  // empieza a leerse como si todo estuviera resuelto.
  assert.match(DOC, /## 5 · Lo que NO puedo decidir yo/,
    "desapareció la sección de decisiones del dueño");
  // Con `\s+` entre palabras y no un espacio literal: el documento va con
  // líneas de ochenta caracteres, así que cualquier frase de prosa puede estar
  // partida por un salto. La primera versión de esta aserción falló por eso, y
  // el fallo era mío, no del documento.
  assert.match(DOC, /limitador\s+de\s+peticiones\s+vive\s+en\s+la\s+memoria\s+del\s+proceso/,
    "desapareció el aviso de los procesos múltiples, que es la decisión con " +
    "consecuencia técnica más concreta de la lista");
});
