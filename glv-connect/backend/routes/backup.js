"use strict";

const express  = require("express");
const { authenticate } = require("../middleware/auth");
const { requireAdmin } = require("../middleware/rbac");
const backup   = require("../services/backup");
const r2       = require("../storage/r2");
// GOS-144 · El escritor único de la bitácora: el ensayo deja rastro.
const { bitacora, guard } = require("./_helpers");

const router = express.Router();
router.use(authenticate);
router.use(requireAdmin);

/**
 * POST /backup/run — trigger a manual backup immediately
 */
router.post("/run", async (_req, res) => {
  if (!r2.isConfigured()) {
    return res.status(503).json({ ok: false, error: "R2 not configured — cannot store backup" });
  }
  try {
    const result = await backup.runBackup();
    res.json(result);
  } catch (err) {
    console.error("[backup/run] Error:", err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * GET /backup/list — list all backups stored in R2
 */
// ─── GOS-145 · DEVUELVE UN OBJETO Y NO UN ARREGLO PELADO ────────────────────
//
// Esta ruta devolvía `[...]` directo. Todo el resto del sistema devuelve
// `{ ok: true, <nombre>: [...] }`, y la diferencia no es estética:
//
//   · una respuesta en forma de objeto puede crecer —un aviso, un total, un
//     alcance— sin romper a quien ya la lee. Un arreglo pelado no: agregarle
//     algo obliga a cambiar la forma, que es el defecto que acabo de cometer
//     con la galería de imágenes en GOS-141;
//   · y la detectora de campos de tabla reconoce `X.datos?.clave`, que es la
//     forma que usan las doce tablas del panel. Una ruta que devuelve un
//     arreglo pelado queda FUERA de su alcance, así que mi propia pantalla
//     nueva no estaba vigilada.
//
// Se cambia ahora porque el único consumidor es la pantalla de respaldos, que
// nació en el commit anterior: medido, no supuesto.
router.get("/list", async (_req, res) => {
  try {
    const backups = (await backup.listBackups())
      .map(b => ({ key: b.key, size: b.size, uploaded: b.uploaded }));
    res.json({ ok: true, backups });
  } catch (err) {
    console.error("[backup/list] Error:", err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * GET /backup/stats — high-level backup statistics
 */
router.get("/stats", async (_req, res) => {
  try {
    const stats = await backup.getBackupStats();
    res.json({ ...stats, last_backup: backup.lastBackupResult });
  } catch (err) {
    console.error("[backup/stats] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── GOS-144 · EL ENSAYO DE RESTAURACIÓN ────────────────────────────────────
//
// «Tenemos respaldos» y «tenemos respaldos que restauran» son dos afirmaciones
// distintas, y hasta hoy el sistema solo podía sostener la primera.
//
// Este ensayo baja el respaldo —el más reciente si no se dice cuál, que es el
// que se usaría si hiciera falta hoy—, lo descomprime, lo abre en modo LECTURA
// y le pide a SQLite su comprobación de integridad. NO TOCA LA BASE EN USO.
//
// Es un POST aunque no modifique nada del negocio, y no es descuido: baja un
// archivo del almacenamiento remoto y escribe un temporal, así que tiene costo
// y no debe dispararse desde una recarga de pantalla.
router.post("/rehearse", guard(async (req, res) => {
  const clave = typeof req.body?.key === "string" && req.body.key ? req.body.key : null;
  if (clave && !clave.startsWith("backups/")) {
    return res.status(400).json({ ok: false,
      error: "La clave tiene que empezar por backups/: este ensayo no abre " +
             "cualquier objeto del almacenamiento." });
  }
  try {
    const r = await backup.ensayarRestauracion(clave);
    // El ensayo queda en la bitácora, con su veredicto. Un ensayo que no deja
    // rastro no sirve para demostrar que se ensayó, que es la mitad de para qué
    // existe: ante una auditoría, «comprobamos los respaldos» hay que poder
    // mostrarlo.
    bitacora(req, { action: "RESPALDO_ENSAYADO", entity: "backup",
      details: { key: r.key ?? clave, ok: r.ok, error: r.error ?? null,
                 tablas: r.tablas ?? null } });
    return res.status(r.ok ? 200 : 503).json(r);
  } catch (err) {
    console.error("[backup/rehearse] Error:", err.message);
    return res.status(500).json({ ok: false, error: err.message });
  }
}));

/**
 * POST /backup/restore/:encodedKey — NOT IMPLEMENTED
 * The encoded key should be base64url-encoded to safely pass slashes in the URL.
 */
router.post("/restore/:encodedKey", (_req, res) => {
  res.status(501).json({
    ok: false,
    error: "Restore not implemented yet.",
    // ─── GOS-398 · FALTABA BORRAR LOS ARCHIVOS HERMANOS DEL WAL ──────────────
    //
    // Esta base corre en modo WAL (`journal_mode = WAL`, db/database.js), asi que
    // junto al `.sqlite` viven dos archivos hermanos: `-wal` y `-shm`.
    //
    // Si se reemplaza SOLO el archivo principal y se dejan los hermanos viejos,
    // SQLite puede intentar reaplicar sobre el archivo restaurado unas
    // escrituras MAS NUEVAS QUE EL, y el resultado es una base incoherente —
    // justo en el momento en que alguien restaura porque ya perdio algo.
    //
    // DICHO CON LA PRECISION QUE TENGO: SQLite compara una marca interna entre el
    // WAL y la base, y cuando no coinciden descarta el WAL. Pero el respaldo es
    // del MISMO LINAJE que ese WAL, asi que la marca puede coincidir. No afirmo
    // que siempre corrompa: afirmo que no se puede descartar, y en una
    // restauracion eso basta para anadir el paso.
    //
    // Es ademas la practica estandar al restaurar una copia de archivo de una
    // base en WAL, y cuesta una linea.
    //
    // POR QUE SIGUE SIN AUTOMATIZARSE, que es una decision y no una omision:
    // restaurar sobre una base viva, desde una peticion HTTP, es la operacion
    // mas destructiva que este sistema podria ofrecer. Los pasos a mano obligan
    // a detener la aplicacion, que es exactamente la garantia que un endpoint no
    // puede dar.
    instructions: [
      "1. Download the backup file from R2 using the key.",
      "2. Decompress the .sqlite.gz file: gunzip glvconnect-*.sqlite.gz",
      "3. Stop the application.",
      "4. Replace the database file at the DB_PATH location with the decompressed file.",
      "5. DELETE the WAL sidecar files next to it: <DB_PATH>-wal and <DB_PATH>-shm. "
        + "This database runs in WAL mode; leaving a stale -wal can replay writes "
        + "NEWER than the restored snapshot on top of it and leave the database "
        + "inconsistent — at the worst possible moment.",
      "6. Restart the application.",
    ],
    encoded_key: _req.params.encodedKey,
    decoded_key: Buffer.from(_req.params.encodedKey, "base64url").toString("utf8"),
  });
});

/**
 * DELETE /backup/:encodedKey — delete a specific backup from R2
 * The key must be base64url-encoded to safely carry slashes in the URL segment.
 */
router.delete("/:encodedKey", guard(async (req, res) => {
  let key;
  try {
    key = Buffer.from(req.params.encodedKey, "base64url").toString("utf8");
  } catch {
    return res.status(400).json({ error: "Invalid encoded key" });
  }

  if (!key.startsWith("backups/")) {
    return res.status(400).json({ error: "Key must start with backups/ — refusing to delete non-backup objects" });
  }

  try {
    await r2.deleteObject(key);
    res.json({ ok: true, deleted_key: key });
  } catch (err) {
    console.error(`[backup/delete] Error deleting ${key}:`, err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
}));

module.exports = router;
