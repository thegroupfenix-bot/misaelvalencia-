"use strict";

const fs   = require("fs");
const path = require("path");
const zlib = require("zlib");
const { promisify } = require("util");

const gzip = promisify(zlib.gzip);

const os = require("os");
const r2 = require("../storage/r2");
// GOS-143 · La base viva, para pedirle su propia instantánea.
const db = require("../db/database");

// ─── La comprobación de una copia ───────────────────────────────────────────
//
// Se abre en modo LECTURA: una copia que el verificador modifica ya no es la
// copia que se subió.
//
// `integrity_check` es la comprobación de SQLite sobre su propia estructura.
// Además se cuenta una tabla del negocio: una base estructuralmente íntegra y
// VACÍA pasa el `integrity_check` sin problema, y restaurarla sería perder todo
// igual. `users` siempre tiene al menos el administrador sembrado.
function verificarCopia(ruta) {
  const Database = require("better-sqlite3");
  let copia;
  try {
    copia = new Database(ruta, { readonly: true, fileMustExist: true });
    const r = copia.pragma("integrity_check");
    const veredicto = r?.[0]?.integrity_check;
    if (veredicto !== "ok") return { ok: false, detalle: String(veredicto) };

    const usuarios = copia.prepare("SELECT COUNT(*) n FROM users").get().n;
    if (!usuarios) {
      return { ok: false, detalle: "la copia no tiene ni un usuario: está íntegra y vacía" };
    }
    const tablas = copia.prepare(
      "SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table'").get().n;
    return { ok: true, tablas, usuarios };
  } catch (e) {
    return { ok: false, detalle: e.message };
  } finally {
    try { copia?.close(); } catch { /* ya cerrada */ }
  }
}

// Mirror the same DB path logic as database.js
const DB_PATH = fs.existsSync("/data")
  ? "/data/glvconnect.sqlite"
  : process.env.DB_PATH || path.join(__dirname, "../db/glvconnect.sqlite");

/** @type {{ ts: string, key: string, size_bytes: number, ok: boolean, error: string|null }|null} */
let lastBackupResult = null;

/**
 * runBackup() — reads the SQLite file, gzips it, uploads to R2.
 * Key format: backups/yyyy/mm/dd/glvconnect-{ISO_TS}.sqlite.gz
 * @returns {{ ok: boolean, key: string, size_bytes: number, duration_ms: number }}
 */
async function runBackup() {
  const start = Date.now();

  if (!r2.isConfigured()) {
    const err = new Error("R2 not configured — cannot store backup");
    lastBackupResult = { ts: new Date().toISOString(), key: null, size_bytes: 0, ok: false, error: err.message };
    throw err;
  }

  if (!fs.existsSync(DB_PATH)) {
    const err = new Error(`DB file not found at ${DB_PATH}`);
    lastBackupResult = { ts: new Date().toISOString(), key: null, size_bytes: 0, ok: false, error: err.message };
    throw err;
  }

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm   = String(now.getMonth() + 1).padStart(2, "0");
  const dd   = String(now.getDate()).padStart(2, "0");
  // ISO timestamp safe for file keys: replace colons & dots
  const isoTs = now.toISOString().replace(/[:.]/g, "-");
  const key = `backups/${yyyy}/${mm}/${dd}/glvconnect-${isoTs}.sqlite.gz`;

  // ─── GOS-143 · LA COPIA SE TOMA CON SQLITE, NO LEYENDO EL ARCHIVO ─────────
  //
  // EL DEFECTO, Y ERA EL PEOR SITIO POSIBLE PARA TENERLO
  //
  // Acá decía `fs.readFileSync(DB_PATH)`: copiaba los bytes del archivo
  // MIENTRAS la aplicación escribe en él. El archivo de SQLite solo es
  // consistente en los límites de una transacción, así que una copia cruda de
  // una base viva puede capturar una página a medio escribir, o un estado que
  // no corresponde con su diario. El resultado es un archivo que NO SE PUEDE
  // RESTAURAR.
  //
  // Y la ruta de restauración le dice a quien lo use que reemplace la base con
  // ese archivo. O sea: el respaldo podía estar roto, nadie lo comprobaba, y el
  // día que haga falta es el día en que se descubre.
  //
  // Importa más que en otro sistema porque el arranque avisa que el volumen de
  // datos no está montado y la base es EFÍMERA: el respaldo no es una red de
  // seguridad adicional, es la única.
  //
  // `db.backup()` de better-sqlite3 usa la API de respaldo en línea de SQLite,
  // que toma una instantánea consistente de una base viva. Es la diferencia
  // entre copiar un archivo y pedirle a SQLite una copia.
  const tmp = path.join(os.tmpdir(), `glv-backup-${process.pid}-${Date.now()}.sqlite`);
  let tamano = 0;
  let tablas = 0;
  try {
    await db.backup(tmp);

    // ─── Y SE COMPRUEBA ANTES DE SUBIRLA ────────────────────────────────────
    //
    // Un respaldo que nadie abre es una esperanza, no un respaldo. Se abre la
    // COPIA en modo lectura y se le pide a SQLite su propia comprobación de
    // integridad; si no dice «ok», no se sube y se dice por qué.
    //
    // Subir una copia corrupta es peor que no subir nada: la lista de respaldos
    // muestra una fila más y alguien duerme tranquilo.
    const verif = verificarCopia(tmp);
    if (!verif.ok) {
      const err = new Error(
        `La copia no pasó la comprobación de integridad (${verif.detalle}), así ` +
        `que NO se subió. Una copia corrupta en la lista es peor que una copia ` +
        `que falta: la lista muestra una fila más y nadie revisa.`);
      lastBackupResult = { ts: now.toISOString(), key: null, size_bytes: 0,
                           ok: false, error: err.message };
      throw err;
    }

    const compressed = await gzip(fs.readFileSync(tmp));
    await r2.uploadObject(key, compressed, "application/gzip");
    tamano = compressed.length;
    tablas = verif.tablas;
  } finally {
    // La instantánea temporal se borra siempre, también cuando la comprobación
    // falla: dejarla tirada llena el disco de la sesión, que es fijo.
    try { fs.unlinkSync(tmp); } catch { /* ya no está */ }
  }
  const duration_ms = Date.now() - start;
  // El resultado dice que la copia fue VERIFICADA y cuántas tablas traía. Un
  // «ok: true» a secas no distingue entre «se subió» y «se subió algo que
  // abre», y la diferencia es la que importa el día de la restauración.
  lastBackupResult = {
    ts: now.toISOString(),
    key,
    size_bytes: tamano,
    ok: true,
    error: null,
    verificada: true,
    tablas,
  };

  console.log(`[backup] Subido ${key} (${tamano} bytes, ${tablas} tablas, ` +
              `integridad verificada) en ${duration_ms}ms`);
  return { ok: true, key, size_bytes: tamano, duration_ms,
           verificada: true, tablas };
}

/**
 * listBackups() — list all objects under the backups/ prefix, sorted newest-first.
 * @returns {Promise<Array<{ key: string, size: number, uploaded: string }>>}
 */
async function listBackups() {
  if (!r2.isConfigured()) return [];
  const all = await r2.listObjects("backups/", 200);
  // Filter to actual .sqlite.gz files (exclude any trailing slashes / pseudo-folders)
  const backups = all.filter(o => o.key.endsWith(".sqlite.gz"));
  // Sort newest-first by key (ISO timestamp in name guarantees lexicographic = chronological)
  backups.sort((a, b) => (b.key > a.key ? 1 : -1));
  return backups;
}

/**
 * pruneOldBackups(keepLast=30) — delete all backups beyond the `keepLast` newest.
 * @param {number} keepLast
 * @returns {Promise<{ deleted: number, keys: string[] }>}
 */
async function pruneOldBackups(keepLast = 30) {
  const backups = await listBackups(); // already newest-first
  const toDelete = backups.slice(keepLast);
  const deletedKeys = [];
  for (const b of toDelete) {
    try {
      await r2.deleteObject(b.key);
      deletedKeys.push(b.key);
      console.log(`[backup] Pruned old backup: ${b.key}`);
    } catch (e) {
      console.warn(`[backup] Failed to prune ${b.key}: ${e.message}`);
    }
  }
  return { deleted: deletedKeys.length, keys: deletedKeys };
}

/**
 * getBackupStats() — summary of stored backups.
 * @returns {Promise<{ count: number, latest: string|null, oldest: string|null, total_size_bytes: number }>}
 */
async function getBackupStats() {
  try {
    const backups = await listBackups(); // newest-first
    if (!backups.length) {
      return { count: 0, latest: null, oldest: null, total_size_bytes: 0 };
    }
    const total_size_bytes = backups.reduce((acc, b) => acc + (b.size || 0), 0);
    return {
      count: backups.length,
      latest: backups[0].uploaded || backups[0].key,
      oldest: backups[backups.length - 1].uploaded || backups[backups.length - 1].key,
      total_size_bytes,
    };
  } catch (e) {
    console.warn("[backup] getBackupStats error:", e.message);
    return { count: 0, latest: null, oldest: null, total_size_bytes: 0, error: e.message };
  }
}

/**
 * scheduleDailyBackup() — recursive setTimeout targeting 02:00 local time each day.
 */
function scheduleDailyBackup() {
  function msUntilNext2am() {
    const now = new Date();
    const next = new Date(now);
    next.setHours(2, 0, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next.getTime() - now.getTime();
  }

  function scheduleNext() {
    const delay = msUntilNext2am();
    const nextRun = new Date(Date.now() + delay);
    console.log(`[backup] Next scheduled backup at ${nextRun.toISOString()} (in ${Math.round(delay / 60000)}m)`);

    setTimeout(async () => {
      console.log("[backup] Running scheduled daily backup...");
      try {
        const result = await runBackup();
        console.log(`[backup] Scheduled backup complete: ${result.key} (${result.size_bytes} bytes)`);
        await pruneOldBackups(30);
      } catch (e) {
        console.error("[backup] Scheduled backup failed:", e.message);
      }
      scheduleNext(); // schedule the next one regardless of success/failure
    }, delay);
  }

  scheduleNext();
}

module.exports = {
  runBackup, listBackups, pruneOldBackups, getBackupStats, scheduleDailyBackup,
  get lastBackupResult() { return lastBackupResult; },
  // GOS-143 · Expuesto para poder MEDIRLO: una prueba que reimplementa el
  // verificador no mide el verificador.
  verificarCopia,
};
