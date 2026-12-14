"use strict";

const fs   = require("fs");
const path = require("path");
const zlib = require("zlib");
const { promisify } = require("util");

const gzip = promisify(zlib.gzip);
// GOS-144 · Para el ensayo de restauración: lo que se sube hay que poder bajarlo.
const gunzip = promisify(zlib.gunzip);

const os = require("os");
const fecha = require("../utils/fechaLocal");
const r2 = require("../storage/r2");
// GOS-143 · La base viva, para pedirle su propia instantánea.
const db = require("../db/database");

// ─── GOS-146 · CADA INTENTO QUEDA EN LA BITÁCORA ────────────────────────────
//
// EL HUECO, MEDIDO MIRANDO EL PROGRAMADOR
//
// El respaldo diario corre solo a las 02:00 y, cuando falla, lo único que pasa
// es una línea en la consola y un `lastBackupResult` EN MEMORIA.
//
// Dos consecuencias, y la segunda es la que importa:
//
//   · la consola de un servidor desplegado nadie la mira;
//   · y `lastBackupResult` se pierde al reiniciar el proceso. Así que «el
//     respaldo de anoche falló y después el servidor se reinició» es
//     INDISTINGUIBLE de «nunca ha corrido un respaldo»: las dos cosas se ven
//     como un último intento vacío.
//
// La bitácora ya es durable, ya está acotada por empresa y desde GOS-142 ya se
// puede exportar. Registrar el intento ahí convierte «creo que los respaldos
// corren» en algo que se puede mirar y mostrar.
//
// No bloquea el respaldo si falla el registro: `bitacora` se traga sus propios
// errores a propósito, y un respaldo que no se toma porque no se pudo anotar
// sería el remedio peor que la enfermedad.
function anotarIntento(campos) {
  try {
    // Se requiere acá dentro y no arriba: `routes/_helpers` requiere la base y
    // este servicio se carga durante el arranque. Es la trampa de orden que
    // este repositorio documenta cuatro veces, y acá se evita sin más.
    const { bitacora } = require("../routes/_helpers");
    // Sin petición: es una acción del SISTEMA. `bitacora` lo admite —el usuario
    // queda como «sistema» y la organización en nulo— y eso está razonado en su
    // propio comentario: una acción sin usuario no tiene empresa a la que
    // pertenecer, y atribuírsela a una sería inventar.
    bitacora(null, { action: "RESPALDO_INTENTO", entity: "backup", details: campos });
  } catch { /* la bitácora nunca detiene un respaldo */ }
}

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
    anotarIntento({ ok: false, etapa: "ALMACENAMIENTO_SIN_CONFIGURAR" });
    throw err;
  }

  // ─── GOS-144 · ACÁ HABÍA UN `existsSync(DB_PATH)` Y SOBRABA ───────────────
  //
  // Esa comprobación era de la técnica anterior: cuando el respaldo LEÍA el
  // archivo, tenía sentido mirar que el archivo estuviera. Desde GOS-143 la
  // instantánea la produce SQLite desde la conexión viva, así que la base no
  // necesita ser un archivo en disco para poder respaldarla.
  //
  // Quitarla no afloja nada: si la base no sirve, `db.backup()` falla, y si
  // produjera una copia vacía o dañada la rechaza el verificador antes de
  // subirla. Lo que la comprobación sí hacía era IMPEDIR QUE ESTO SE PROBARA:
  // con `DB_PATH=":memory:"` —como corren todas las pruebas— el respaldo se
  // negaba a empezar, y por eso este servicio no tenía una sola prueba de punta
  // a punta en todo el proyecto.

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
      anotarIntento({ ok: false, etapa: "VERIFICACION", error: verif.detalle });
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
  anotarIntento({ ok: true, key, bytes: tamano, tablas, duration_ms,
                  verificada: true });
  return { ok: true, key, size_bytes: tamano, duration_ms,
           verificada: true, tablas };
}

// ─── GOS-144 · EL ENSAYO DE RESTAURACIÓN ────────────────────────────────────
//
// LA PREGUNTA QUE UN RESPALDO TIENE QUE PODER RESPONDER
//
// GOS-143 cerró que la copia se tome bien y se compruebe ANTES de subirla. Lo
// que seguía sin respuesta es la de después: ¿el archivo que está guardado
// RESTAURA? Entre las dos hay una red —subir, guardar, comprimir, el
// almacenamiento remoto— y cada tramo puede dañar un archivo sin que nadie se
// entere hasta el día que haga falta.
//
// POR QUÉ ES UN ENSAYO Y NO UNA RESTAURACIÓN
//
// NO TOCA LA BASE EN USO. Baja el respaldo, lo descomprime en un archivo
// temporal, lo abre en modo LECTURA y le pide a SQLite su comprobación de
// integridad, igual que antes de subirlo. Después borra el temporal.
//
// Restaurar de verdad —reemplazar la base viva por una copia— destruye todo lo
// hecho desde ese respaldo. Es la operación más destructiva del sistema y no la
// construyo sin que el dueño lo pida: la ruta de restauración sigue
// respondiendo 501 con las instrucciones manuales, que es honesto. Lo que este
// ensayo da es lo que falta para confiar en ellas.
async function ensayarRestauracion(key = null) {
  if (!r2.isConfigured()) {
    return { ok: false, error: "R2 no está configurado: no hay dónde buscar el respaldo." };
  }

  // Sin clave, el MÁS RECIENTE: es el que se usaría si hiciera falta hoy, así
  // que es el que hay que poder restaurar.
  let objetivo = key;
  if (!objetivo) {
    const lista = await listBackups();
    if (!lista.length) {
      return { ok: false, error: "No hay ningún respaldo guardado: no hay nada que ensayar." };
    }
    objetivo = lista[0].key;
  }

  const tmp = path.join(os.tmpdir(), `glv-ensayo-${process.pid}-${Date.now()}.sqlite`);
  const inicio = Date.now();
  try {
    const comprimido = await r2.getObject(objetivo);
    const crudo = await gunzip(comprimido);
    fs.writeFileSync(tmp, crudo);

    const verif = verificarCopia(tmp);
    const duration_ms = Date.now() - inicio;
    if (!verif.ok) {
      return { ok: false, key: objetivo, duration_ms,
        error: `El respaldo guardado NO restaura: ${verif.detalle}. Es el que se ` +
               `usaría si hiciera falta hoy.` };
    }
    return { ok: true, key: objetivo, duration_ms,
      tablas: verif.tablas, usuarios: verif.usuarios,
      bytes_comprimido: comprimido.length, bytes_base: crudo.length,
      detalle: "El respaldo baja, descomprime, abre y pasa la comprobación de " +
               "integridad de SQLite. NO se tocó la base en uso." };
  } catch (e) {
    return { ok: false, key: objetivo, duration_ms: Date.now() - inicio,
             error: e.message };
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* ya no está */ }
  }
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
// El último intento que quedó ESCRITO, con su veredicto. Se lee de la bitácora
// porque es lo único que sobrevive a un reinicio.
// ─── GOS-396 · «EL ULTIMO INTENTO SALIO BIEN» NO ES «ESTAS PROTEGIDO» ───────
//
// El defecto que cierra: la pantalla de respaldos muestra el ultimo intento con
// un sello verde si salio bien, y su fecha en crudo. Si el ultimo respaldo
// correcto fue hace cuarenta dias, la pantalla dice «subido · integridad
// verificada» EN VERDE con una fecha al lado, y quien la mire de pasada lee que
// todo esta bien.
//
// El sello no miente: ESE intento si salio bien. Lo que no dice es que no ha
// habido otro desde entonces. Es la clase de senial que es tecnicamente cierta y
// se lee como tranquilizadora mientras el estado real es malo, y el respaldo es
// el peor sitio posible para eso.
//
// Se calcula aca y no en la pantalla porque «cuanto hace que hay una copia
// buena» es un hecho del sistema, no una decoracion: asi se puede medir con una
// prueba de servidor, y cualquier otra pantalla o aviso que lo necesite lo tiene.
//
// EL UMBRAL ES UN VALOR POR OMISION, NO UNA REGLA DE NEGOCIO: el respaldo es
// diario, asi que pasadas 48 horas sin una copia verificada algo dejo de
// funcionar. Si el dueno quiere otro plazo, se cambia aca y queda dicho.
const HORAS_SIN_RESPALDO_PARA_AVISAR = 48;

function ultimoRespaldoBueno() {
  try {
    const db = require("../db/database");
    // El ultimo intento que ademas SALIO BIEN. No sirve el ultimo intento a
    // secas: si anoche fallo, el dato que importa es cuando fue el ultimo que
    // no fallo.
    const filas = db.prepare(
      `SELECT ts, details FROM audit_log
        WHERE action = 'RESPALDO_INTENTO' ORDER BY id DESC LIMIT 200`).all();
    for (const f of filas) {
      let d = null;
      try { d = JSON.parse(f.details); } catch { continue; }
      if (d?.ok === true) return f.ts;
    }
    return null;
  } catch {
    return null;
  }
}

function antiguedadDelRespaldo(ahora = new Date()) {
  const ts = ultimoRespaldoBueno();
  if (!ts) {
    return { ultimo_ok: null, horas: null, al_dia: false,
             aviso: "No hay ningun respaldo correcto registrado todavia." };
  }
  // `audit_log.ts` lo escribe SQLite con datetime('now'), que es UTC sin zona.
  const t = Date.parse(/Z$/.test(ts) ? ts : ts.replace(" ", "T") + "Z");
  if (Number.isNaN(t)) {
    // Una fecha ilegible no se degrada en silencio a «al dia»: eso convertiria
    // un dato roto en una tranquilidad falsa, que es justo el defecto de origen.
    return { ultimo_ok: ts, horas: null, al_dia: false,
             aviso: `La fecha del ultimo respaldo no se pudo leer: ${ts}.` };
  }
  const horas = Math.max(0, (ahora.getTime() - t) / 3600000);
  const al_dia = horas <= HORAS_SIN_RESPALDO_PARA_AVISAR;
  return {
    ultimo_ok: ts,
    horas: Math.round(horas * 10) / 10,
    al_dia,
    aviso: al_dia ? null
      : `Hace ${Math.floor(horas / 24)} dia(s) que no hay un respaldo correcto. ` +
        `El respaldo es diario: algo dejo de funcionar.`,
  };
}

function ultimoIntentoRegistrado() {
  try {
    const db = require("../db/database");
    const f = db.prepare(
      `SELECT ts, details FROM audit_log
        WHERE action = 'RESPALDO_INTENTO' ORDER BY id DESC LIMIT 1`).get();
    if (!f) return null;
    let d = null;
    try { d = JSON.parse(f.details); } catch { /* detalle ilegible */ }
    return { ts: f.ts, ok: d?.ok ?? null, etapa: d?.etapa ?? null,
             error: d?.error ?? null, key: d?.key ?? null,
             tablas: d?.tablas ?? null, verificada: d?.verificada ?? null };
  } catch {
    return null;
  }
}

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
      // GOS-146 · El último intento DURABLE. `lastBackupResult` vive en memoria
      // y se pierde al reiniciar, así que «falló anoche y el servidor se
      // reinició» se veía igual que «nunca corrió».
      ultimo_intento: ultimoIntentoRegistrado(),
      antiguedad: antiguedadDelRespaldo(),
    };
  } catch (e) {
    console.warn("[backup] getBackupStats error:", e.message);
    return { count: 0, latest: null, oldest: null, total_size_bytes: 0, error: e.message };
  }
}

/**
 * scheduleDailyBackup() — recursive setTimeout targeting 02:00 local time each day.
 */
// ─── GOS-395 · EL RESPALDO «DE LAS 2 DE LA MANANA» CORRIA A LAS 9 DE LA NOCHE ─
//
// El defecto que cierra, medido y no supuesto: `setHours(2,0,0,0)` fija las dos
// de la manana DEL RELOJ DEL PROCESO, y en el servidor ese reloj es UTC. Las
// 02:00 UTC son las 21:00 del dia ANTERIOR en Bogota. Comprobado:
//
//   las 02:00 del proceso, en hora de Bogota -> 9:00:00 p. m. del dia anterior
//
// O sea que el respaldo diario se tomaba al final de la jornada, con gente
// todavia escribiendo, en vez de a las dos de la manana cuando no hay nadie. No
// es perdida de datos --la copia se verifica-- pero si deja la ventana sin
// proteger mas larga, y hace que el documento de puesta en marcha diga una hora
// que no es.
//
// Es el mismo defecto del reloj que este repositorio ya corrigio en ONCE sitios
// de numeracion, vivo en el unico proceso que protege lo irrecuperable.
//
// `proximasDosDeLaManana` recibe el instante a proposito, para poder probar el
// limite --que es justo donde fallan estas cosas-- en vez de depender de la hora
// a la que corra la suite. Es la misma leccion de GOS-381 con el anio de la serie.
function proximasDosDeLaManana(ahora = new Date(), zona = fecha.zonaDeOperacion()) {
  // La hora local en la zona de operacion, leida del propio formateador en vez
  // de calculada con un desfase fijo: Colombia no cambia de hora, pero Brasil y
  // Miami si, y un desfase escrito a mano se equivoca dos veces al anio.
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: zona, hour12: false,
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(ahora).reduce((a, p) => (a[p.type] = p.value, a), {});

  const h = Number(partes.hour) % 24;
  const m = Number(partes.minute);
  const sg = Number(partes.second);

  // Segundos que faltan para las 02:00 locales. Si ya pasaron, van al dia
  // siguiente.
  const ahoraSeg = h * 3600 + m * 60 + sg;
  const destinoSeg = 2 * 3600;
  let faltan = destinoSeg - ahoraSeg;
  if (faltan <= 0) faltan += 24 * 3600;
  return faltan * 1000;
}

function scheduleDailyBackup() {
  const msUntilNext2am = () => proximasDosDeLaManana();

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
        // GOS-146 · El fallo del respaldo PROGRAMADO queda en la bitácora.
        //
        // `runBackup` anota los fallos que conoce —sin almacenamiento, copia que
        // no verifica—, y este `catch` recoge los que no: una caída de red a
        // mitad de la subida, un disco lleno, lo que sea. Sin esta línea, ese
        // fallo solo existía en la consola de un servidor que nadie mira.
        anotarIntento({ ok: false, etapa: "PROGRAMADO", error: e.message });
      }
      scheduleNext(); // schedule the next one regardless of success/failure
    }, delay);
  }

  scheduleNext();
}

module.exports = {
  proximasDosDeLaManana, antiguedadDelRespaldo, HORAS_SIN_RESPALDO_PARA_AVISAR,
  runBackup, listBackups, pruneOldBackups, getBackupStats, scheduleDailyBackup,
  ensayarRestauracion, ultimoIntentoRegistrado,
  get lastBackupResult() { return lastBackupResult; },
  // GOS-143 · Expuesto para poder MEDIRLO: una prueba que reimplementa el
  // verificador no mide el verificador.
  verificarCopia,
};
