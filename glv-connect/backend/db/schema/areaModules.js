"use strict";
// GOS-504 · CADA ÁREA VE LO SUYO
//
// DE DÓNDE SALE, Y SON PALABRAS DEL DUEÑO
//
//   «Cada funcionario ve lo suyo nada más, cada área solo ve lo que se le
//    asigna y corresponde a su área. Tareas compartidas o dependientes solo
//    emitirán soportes compartidos, no módulos.»
//
// LO QUE HABÍA, MEDIDO ANTES DE AGREGAR NADA
//
// El sistema ya resuelve los módulos de un usuario por cuatro caminos:
// anulación por usuario, módulos del cargo, módulos del rol, y el nivel del
// rol como respaldo. Y `positions.area` YA EXISTE: los veintitrés cargos
// están agrupados en nueve áreas --COMERCIAL, OPERACIONES, FINANZAS,
// SANIDAD, CUMPLIMIENTO, RECURSOS_HUMANOS, SEGURIDAD, DIRECCION, MEDIA-- y
// ninguno quedó sin área.
//
// O sea que NO hace falta una entidad nueva, y por eso no la hay. Lo que
// faltaba es que el área pudiera llevar módulos. Inventar una tabla paralela
// de «departamentos» cuando `positions.area` ya agrupa sería crear dos
// verdades sobre lo mismo, que es como se desincronizan.
//
// POR QUÉ LOS DOCE USUARIOS VEN TODO HOY
//
// No por falta de mecanismo: por falta de datos. `resolveUserModules` cae al
// nivel del rol cuando el usuario no tiene NINGUNA configuración explícita, y
// hoy nadie la tiene. El respaldo está bien pensado --sin él, un sistema
// recién instalado no dejaría entrar a nadie-- pero deja de ser un respaldo
// cuando es lo único que decide.
//
// EL MODO ACOTADO, Y POR QUÉ IMPORTA PARA LA FRASE DEL DUEÑO
//
// «Solo ve lo que se le asigna» no se logra sumando: se logra impidiendo que
// los módulos del ROL se agreguen encima. Los cargos ya tienen `scope_mode`
// para eso; el área lo hereda tal cual, con el mismo nombre y el mismo
// significado, en vez de inventarse una segunda forma de decir lo mismo.
//
// LO QUE ESTA TABLA NO DECIDE, Y ES A PROPÓSITO
//
// No trae ninguna asignación sembrada. Qué módulos le tocan a logística o a
// contabilidad es una decisión del dueño que él mismo pidió poder configurar,
// y sembrarla «de ejemplo» produciría un sistema que parece configurado y
// reparte los accesos según lo que yo supuse.

module.exports = function (db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS areas (
      code        TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      -- ADITIVO: los módulos del área se SUMAN a los del rol y el cargo.
      -- ACOTADO: el área ve SOLO los suyos, y los del rol no se agregan.
      -- Es el mismo vocabulario de positions.scope_mode, a propósito.
      scope_mode  TEXT NOT NULL DEFAULT 'ADITIVO'
                  CHECK(scope_mode IN ('ADITIVO','ACOTADO')),
      active      INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      -- GOS-506 · Cuándo se sembró su propuesta inicial de módulos.
      -- Existe para que la siembra ocurra UNA vez. Sin esto, cada arranque
      -- volvería a meter con INSERT OR IGNORE los módulos que el dueño
      -- hubiera quitado a mano, y la pantalla de configuración no serviría
      -- de nada: lo borrado reaparecería al reiniciar.
      sembrada_en TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS area_modules (
      area_code   TEXT NOT NULL REFERENCES areas(code) ON DELETE CASCADE,
      module_code TEXT NOT NULL,
      granted_by  INTEGER REFERENCES users(id),
      granted_at  TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (area_code, module_code)
    );
    CREATE INDEX IF NOT EXISTS ix_area_modules_area ON area_modules(area_code);
  `);

  // Las nueve áreas que los cargos YA declaran entran al catálogo con su
  // nombre legible. No es sembrar datos inventados: es darle nombre a lo que
  // ya existe en `positions.area`, que hoy es solo una cadena suelta.
  //
  // Entran SIN módulos. Un área sin módulos no cambia nada para nadie --el
  // resolutor la ignora-- así que esto no altera ningún acceso: deja la
  // pantalla lista para que el dueño configure.
  const nombre = {
    COMERCIAL: "Comercial",
    OPERACIONES: "Operaciones y Logística",
    FINANZAS: "Finanzas y Contabilidad",
    SANIDAD: "Sanidad y Bienestar Animal",
    CUMPLIMIENTO: "Cumplimiento y Auditoría",
    RECURSOS_HUMANOS: "Recursos Humanos",
    SEGURIDAD: "Seguridad y Salud en el Trabajo",
    DIRECCION: "Dirección",
    MEDIA: "Contenido y Medios",
  };
  const ins = db.prepare(
    "INSERT OR IGNORE INTO areas (code, name) VALUES (?, ?)");
  for (const r of db.prepare(
      "SELECT DISTINCT area FROM positions WHERE area IS NOT NULL AND area <> ''").all()) {
    ins.run(r.area, nombre[r.area] || r.area);
  }
  // ─── LA MIGRACIÓN, QUE NO ES OPCIONAL ────────────────────────────────────
  //
  // `CREATE TABLE IF NOT EXISTS` no agrega columnas a una tabla que ya existe.
  // La primera versión de esto puso `sembrada_en` dentro del CREATE y nada
  // más, y cualquier base donde `areas` ya se hubiera creado --la de esta
  // sesión, sin ir más lejos-- reventaba al arrancar con «no such column».
  // No era un detalle de pruebas: era exactamente lo que le habría pasado al
  // servidor del dueño en el primer despliegue después de este cambio.
  (db.safeAlter || ((sql) => { try { db.exec(sql); } catch { /* ya existe */ } }))(
    "ALTER TABLE areas ADD COLUMN sembrada_en TEXT");

  // ─── GOS-506 · LA PROPUESTA INICIAL DE MÓDULOS POR ÁREA ──────────────────
  //
  // El dueño delegó esto, y con un criterio de una línea:
  //
  //   «Define las áreas por especialidad, asigna los módulos.»
  //
  // Lo que sigue es ESA propuesta, no una verdad. Se siembra UNA vez por área
  // --la marca `sembrada_en` lo garantiza-- y a partir de ahí manda la
  // pantalla: lo que él quite no vuelve al reiniciar.
  //
  // EL CRITERIO ES EL SUYO, LITERAL: por especialidad. Cada área recibe los
  // módulos de su oficio. Un módulo puede estar en DOS áreas cuando las dos lo
  // ejercen de verdad --`livestock` es de sanidad y de logística, `customs` de
  // operaciones y de cumplimiento-- y eso no es duplicar: es que el oficio se
  // comparte. Lo que NO se comparte, por su propia regla, es la plata:
  // logística no recibe ningún módulo financiero.
  //
  // `dashboard` y `tasks` van en todas: son la superficie de trabajo, no un
  // área.
  const PROPUESTA = {
    COMERCIAL: ["agro", "client-reports", "clients", "commercial", "gos-leads",
                "meat-export", "price-center", "quote-leads", "sco", "fco", "spa"],
    OPERACIONES: ["cargo-intelligence", "control-tower", "customs", "operations",
                  "operations-logistics", "operations-spine", "port-ops",
                  "procurement", "tariffs", "vessel-charter", "visual-evidence",
                  "livestock"],
    FINANZAS: ["accounting", "cash-documents", "einvoicing", "finance", "payroll",
               "purchase-support", "withholdings", "spa"],
    SANIDAD: ["livestock", "visual-evidence", "doc-support"],
    CUMPLIMIENTO: ["audit", "authority", "doc-support", "management", "customs"],
    RECURSOS_HUMANOS: ["payroll", "admin-users", "usuarios"],
    SEGURIDAD: ["sst", "visual-evidence"],
    DIRECCION: ["commercial", "finance", "operations", "operations-spine",
                "control-tower", "audit", "authority", "management",
                "admin-access", "admin-security"],
    MEDIA: ["media-center", "admin-images", "visual-evidence"],
  };
  const SIEMPRE = ["dashboard", "tasks"];

  const existe = db.prepare("SELECT 1 FROM modules WHERE code = ?");
  const sembrar = db.prepare(
    "INSERT OR IGNORE INTO area_modules (area_code, module_code) VALUES (?,?)");
  const marcar = db.prepare(
    "UPDATE areas SET sembrada_en = datetime('now') WHERE code = ?");

  for (const [area, codigos] of Object.entries(PROPUESTA)) {
    const fila = db.prepare("SELECT sembrada_en FROM areas WHERE code = ?").get(area);
    if (!fila || fila.sembrada_en) continue;   // no existe, o ya se sembró
    for (const c of new Set([...codigos, ...SIEMPRE])) {
      // Un módulo que no está en el catálogo se SALTA en silencio y no se
      // inventa: sembrar un código inexistente dejaría al área con un acceso
      // que nunca se puede usar y nadie sabría por qué.
      if (existe.get(c)) sembrar.run(area, c);
    }
    marcar.run(area);
  }
};
