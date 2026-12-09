"use strict";
// ─── GOS-144 · «TENEMOS RESPALDOS» NO ES «TENEMOS RESPALDOS QUE RESTAURAN» ──
//
// GOS-143 cerró que la copia se tome bien y se compruebe ANTES de subirla. Lo
// que seguía sin respuesta es la de después: ¿el archivo que está GUARDADO
// restaura? Entre las dos hay una red —comprimir, subir, guardar— y cada tramo
// puede dañar un archivo sin que nadie se entere hasta el día que haga falta.
//
// LO QUE ESTA PRUEBA MIDE, Y LO QUE NO
//
// El almacenamiento remoto se SUSTITUYE por uno en memoria. Eso NO prueba que
// Cloudflare funcione —no me corresponde probarlo y no tengo credenciales acá—
// y lo digo en vez de insinuar lo contrario: lo que prueba es el camino que es
// mío, que es el que tiene los defectos que puedo cometer. Comprimir, bajar,
// descomprimir, abrir y comprobar.
//
// Y prueba lo que de verdad importa: que un respaldo DAÑADO EN EL
// ALMACENAMIENTO se detecte. Es el caso que no se puede ver de ninguna otra
// forma, porque el archivo salió bien de acá.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-ensayo";
process.env.NODE_ENV = "test";

const { test, describe, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const db = require("../db/database");

// El almacenamiento falso. Se instala en la caché de módulos ANTES de requerir
// el servicio, que es la única forma de que el servicio lo vea.
const r2 = require("../storage/r2");
const guardado = new Map();
let fallarAlBajar = null;

r2.isConfigured = () => true;
r2.uploadObject = async (key, buffer) => { guardado.set(key, buffer); return { ok: true, key }; };
r2.listObjects = async (prefijo) => [...guardado.keys()]
  .filter(k => k.startsWith(prefijo))
  .map(k => ({ key: k, size: guardado.get(k).length, uploaded: new Date().toISOString() }));
r2.getObject = async (key) => {
  if (fallarAlBajar) throw new Error(fallarAlBajar);
  if (!guardado.has(key)) throw new Error(`no existe ${key}`);
  return guardado.get(key);
};

const backup = require("../services/backup");

describe("El respaldo guardado se puede ensayar sin tocar la base en uso", () => {

beforeEach(() => { guardado.clear(); fallarAlBajar = null; });

test("GOS-144: un respaldo bueno pasa el ensayo", async () => {
  const subida = await backup.runBackup();
  assert.equal(subida.ok, true, JSON.stringify(subida));
  assert.equal(subida.verificada, true, "la copia se verifica antes de subirse");

  const r = await backup.ensayarRestauracion();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.key, subida.key, "sin clave se ensaya el MÁS RECIENTE");
  assert.ok(r.tablas > 50, `el respaldo trae el esquema: ${r.tablas} tablas`);
  assert.ok(r.usuarios > 0, "y los datos");
  assert.match(r.detalle, /NO se tocó la base en uso/);
});

test("GOS-144: un respaldo DAÑADO en el almacenamiento se detecta", async () => {
  // EL CASO QUE NO SE PUEDE VER DE NINGUNA OTRA FORMA: el archivo salió bien de
  // acá y se dañó después. Sin el ensayo, eso se descubre el día de la
  // restauración.
  const subida = await backup.runBackup();
  const bytes = guardado.get(subida.key);
  // Se muerden bytes del INTERIOR del gzip: así descomprime o falla, pero de
  // las dos formas el ensayo tiene que decir que no sirve.
  bytes.fill(0x41, Math.floor(bytes.length / 2), Math.floor(bytes.length / 2) + 64);

  const r = await backup.ensayarRestauracion();
  assert.equal(r.ok, false, "un respaldo dañado pasó el ensayo");
  assert.ok(r.error, "y el ensayo tiene que decir qué pasó");
});

test("GOS-144: sin respaldos, lo dice en vez de decir que todo está bien", async () => {
  const r = await backup.ensayarRestauracion();
  assert.equal(r.ok, false);
  assert.match(r.error, /No hay ningún respaldo/);
});

test("GOS-144: si el almacenamiento no responde, el ensayo NO dice que está bien", async () => {
  await backup.runBackup();
  fallarAlBajar = "el almacenamiento no responde";
  const r = await backup.ensayarRestauracion();
  assert.equal(r.ok, false,
    "un ensayo que no pudo bajar el archivo no puede devolver ok: eso haría " +
    "creer que el respaldo se comprobó");
  assert.match(r.error, /no responde/);
});

test("GOS-144: el ensayo no deja basura en el disco", async () => {
  // El disco de la sesión es fijo. Un temporal por ensayo que nadie borra lo
  // llena, y lo que falla después no es el ensayo sino todo lo demás.
  const fs = require("node:fs");
  const os = require("node:os");
  const antes = fs.readdirSync(os.tmpdir()).filter(f => f.startsWith("glv-ensayo-")).length;
  await backup.runBackup();
  await backup.ensayarRestauracion();
  const despues = fs.readdirSync(os.tmpdir()).filter(f => f.startsWith("glv-ensayo-")).length;
  assert.equal(despues, antes, "quedó un archivo temporal del ensayo sin borrar");
});

test("GOS-144: la copia que se sube es la INSTANTÁNEA, no el archivo vivo", () => {
  // El trinquete de GOS-143, visto desde acá: lo que se guarda tiene que
  // descomprimir en una base que abre. Si alguien volviera a copiar el archivo
  // vivo, este ensayo es lo que lo cazaría en producción.
  const fuente = require("node:fs")
    .readFileSync(require.resolve("../services/backup"), "utf8")
    .split("\n").map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l)).join("\n");
  assert.match(fuente, /await db\.backup\(tmp\)/);
  assert.equal(/gzip\(fs\.readFileSync\(DB_PATH\)\)/.test(fuente), false);
});

test("GOS-144: lo guardado descomprime a una base real, no a cualquier cosa", async () => {
  // El piso de todo lo de arriba: si el almacenamiento falso guardara cualquier
  // cosa, las pruebas pasarían midiendo mi propio doble.
  const subida = await backup.runBackup();
  const crudo = zlib.gunzipSync(guardado.get(subida.key));
  assert.equal(crudo.slice(0, 15).toString("utf8"), "SQLite format 3",
    "lo que se sube tiene que ser un archivo de SQLite de verdad");
  assert.ok(crudo.length > 100000, `la base pesa ${crudo.length} bytes: parece vacía`);
});

});
