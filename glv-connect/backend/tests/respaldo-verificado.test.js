"use strict";
// ─── GOS-143 · EL RESPALDO SE TOMA CON SQLITE Y SE COMPRUEBA ────────────────
//
// EL DEFECTO, Y ESTABA EN EL PEOR SITIO POSIBLE
//
// `services/backup.js` hacía `fs.readFileSync(DB_PATH)`: copiaba los bytes del
// archivo MIENTRAS la aplicación escribe en él. El archivo de SQLite solo es
// consistente en los límites de una transacción, así que una copia cruda de una
// base viva puede capturar una página a medio escribir o un estado que no
// corresponde con su diario. El resultado es un archivo que NO SE PUEDE
// RESTAURAR.
//
// Y la ruta de restauración le dice a quien lo use que reemplace la base con
// ese archivo. O sea: el respaldo podía estar roto, nadie lo comprobaba, y el
// día que haga falta es el día en que se descubre.
//
// Pesa más que en otro sistema porque el arranque avisa que el volumen de datos
// no está montado y la base es EFÍMERA: el respaldo no es una red adicional, es
// la única.
//
// LO QUE ESTA PRUEBA MIDE, Y LO QUE NO
//
// No sube nada: el almacenamiento remoto no está configurado en el entorno de
// pruebas, y montar uno falso probaría mi falso. Mide las DOS piezas que son
// mías y que se pueden medir de verdad: que la instantánea se tome con la API
// de SQLite —y por tanto abra— y que la comprobación RECHACE una copia dañada.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-respaldo";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const db = require("../db/database");

describe("El respaldo se toma con SQLite y se comprueba antes de subirlo", () => {

test("GOS-143: la instantánea de una base VIVA abre y trae los datos", async () => {
  // Es la diferencia entre copiar un archivo y pedirle a SQLite una copia.
  const destino = path.join(os.tmpdir(), `glv-prueba-${process.pid}.sqlite`);
  try {
    // Se escribe DURANTE la copia, que es el caso que rompe el `readFileSync`:
    // la instantánea de SQLite es consistente igual.
    const escribir = setInterval(() => {
      try {
        // GOS-254 · Con `audit_log` registrada como tabla acotada, una fila sin
        // empresa es una fila que ninguna consulta acotada ve. Acá el ruido es
        // solo ruido —lo que se mide es que la copia en caliente salga
        // consistente— pero la fila se siembra igual que las de verdad: un
        // arreglo que acepte ruido sin empresa es el que después tapa un
        // defecto de atribución.
        db.prepare(`INSERT INTO audit_log (username, action, organization_id)
          VALUES ('bk','RUIDO',(SELECT id FROM organizations WHERE code='GLV'))`).run();
      } catch { /* la prueba no depende de cuántas entren */ }
    }, 1);

    await db.backup(destino);
    clearInterval(escribir);

    const Database = require("better-sqlite3");
    const copia = new Database(destino, { readonly: true, fileMustExist: true });
    assert.equal(copia.pragma("integrity_check")[0].integrity_check, "ok",
      "la instantánea de una base viva tiene que abrir íntegra");
    assert.ok(copia.prepare("SELECT COUNT(*) n FROM users").get().n > 0,
      "y traer los datos: una copia íntegra y vacía no sirve de nada");
    assert.ok(copia.prepare(
      "SELECT COUNT(*) n FROM sqlite_master WHERE type='table'").get().n > 50,
      "y el esquema completo");
    copia.close();
  } finally {
    try { fs.unlinkSync(destino); } catch { /* ya no está */ }
  }
});

test("GOS-143: una copia DAÑADA se rechaza en vez de subirse", () => {
  // Subir una copia corrupta es peor que no subir nada: la lista de respaldos
  // muestra una fila más y alguien duerme tranquilo.
  //
  // Se usa el verificador por el camino real —el del servicio— y no una copia
  // del verificador acá: una prueba que reimplementa lo que mide no mide nada.
  const bk = require("../services/backup");
  assert.equal(typeof bk.verificarCopia, "function",
    "el verificador tiene que estar expuesto para poder medirlo");

  const roto = path.join(os.tmpdir(), `glv-roto-${process.pid}.sqlite`);
  const noSqlite = path.join(os.tmpdir(), `glv-nosqlite-${process.pid}.sqlite`);
  const vacio = path.join(os.tmpdir(), `glv-vacio-${process.pid}.sqlite`);
  try {
    // 1 · Una copia buena, y después mordida: se le cambian bytes en medio.
    db.backup(roto).then(() => {
      const b = fs.readFileSync(roto);
      // Se daña una página de datos, no el encabezado: un encabezado roto lo
      // rechaza el propio `new Database`, y lo que quiero medir es que
      // `integrity_check` cace el daño que SÍ abre.
      b.fill(0x00, 4096, 8192);
      fs.writeFileSync(roto, b);
      const v = bk.verificarCopia(roto);
      assert.equal(v.ok, false, `una copia mordida pasó la comprobación: ${JSON.stringify(v)}`);
    });

    // 2 · Algo que no es una base de datos.
    fs.writeFileSync(noSqlite, "esto no es una base de datos");
    assert.equal(bk.verificarCopia(noSqlite).ok, false);

    // 3 · Una base ÍNTEGRA Y VACÍA: pasa `integrity_check` sin problema, y
    // restaurarla sería perder todo igual. Es el caso que una comprobación
    // perezosa deja pasar.
    const Database = require("better-sqlite3");
    new Database(vacio).exec("CREATE TABLE users (id INTEGER)");
    const v3 = bk.verificarCopia(vacio);
    assert.equal(v3.ok, false, "una base íntegra y VACÍA no es un respaldo");
    assert.match(v3.detalle, /vac/i);
  } finally {
    for (const f of [roto, noSqlite, vacio]) {
      try { fs.unlinkSync(f); } catch { /* ya no está */ }
    }
  }
});

test("GOS-143: el verificador abre en modo LECTURA", () => {
  // Una copia que el verificador modifica ya no es la copia que se subió.
  const fuente = fs.readFileSync(require.resolve("../services/backup"), "utf8");
  assert.match(fuente, /readonly:\s*true/,
    "el verificador tiene que abrir la copia en modo lectura");
  assert.match(fuente, /fileMustExist:\s*true/,
    "y no crear un archivo nuevo si la copia no está: eso daría una base " +
    "vacía recién creada y la comprobación se haría sobre ella");
});

test("GOS-143: el servicio ya NO lee el archivo de la base directamente", () => {
  // El trinquete del defecto: si alguien vuelve a `readFileSync(DB_PATH)`, esto
  // falla. Lee el archivo temporal de la instantánea, que sí es un archivo
  // quieto, y eso es otra cosa.
  const fuente = fs.readFileSync(require.resolve("../services/backup"), "utf8")
    .split("\n").map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l)).join("\n");
  assert.equal(/readFileSync\(\s*DB_PATH\s*\)/.test(fuente), false,
    "volvió el `readFileSync(DB_PATH)`: una copia cruda de una base viva puede " +
    "capturar una página a medio escribir, y el archivo no se puede restaurar");
  assert.match(fuente, /db\.backup\(/,
    "la instantánea tiene que tomarse con la API de respaldo de SQLite");
});

});
