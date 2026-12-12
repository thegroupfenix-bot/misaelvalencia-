"use strict";
// Multi-organización: la base para alquilar módulos a terceros.
//
// El plan maestro lo pone en la Fase 5: todas las entidades operativas,
// financieras, documentales, de inventario, tareas, evidencia y auditoría
// llevarán organization_id, y la migración a PostgreSQL y las pruebas de
// aislamiento son requisitos previos.
//
// Lo que eleva esto de deuda técnica a camino crítico: el propietario va a
// alquilar módulos a empresas portuarias en su propio servidor. Cada empresa
// portuaria es una organización que no puede ver los datos de otra. Sin esto,
// el producto que se quiere vender no se puede vender.
//
// ─── El orden de este trabajo importa más que su tamaño ──────────────────────
//
// La tentación es añadir organization_id a las 233 tablas de una vez. Sería un
// error, y de los caros: una columna sin filtro que la respete crea la
// ILUSIÓN de aislamiento. Alguien ve la columna, da por hecho que funciona,
// alquila el módulo, y una portuaria ve la carga de otra. Es peor que no tener
// la columna, porque nadie va a verificar lo que cree resuelto.
//
// Por eso el orden es: primero la identidad del inquilino, después un alcance
// que falle cerrado, después un detector que encuentre las consultas sin
// filtrar, y solo entonces la columna tabla por tabla, con el detector
// demostrando cada una.

module.exports = function tenancySchema(db, safeAlter) {
  db.exec(`
    -- ─── Organizaciones ──────────────────────────────────────────────────
    -- Una fila por inquilino. GLV es una de ellas, no un caso especial: si
    -- GLV viviera fuera del modelo, el modelo no estaría probado por quien
    -- más lo usa.
    CREATE TABLE IF NOT EXISTS organizations (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      code          TEXT    NOT NULL UNIQUE,
      name          TEXT    NOT NULL,
      legal_name    TEXT,
      tax_id        TEXT,
      country       TEXT,
      -- PROPIA: la organización que opera la plataforma.
      -- CLIENTE: una empresa que usa GOS como cliente de GLV.
      -- OPERADOR_PORTUARIO: una portuaria que alquila módulos.
      kind          TEXT    NOT NULL DEFAULT 'CLIENTE',
      status        TEXT    NOT NULL DEFAULT 'ACTIVA',  -- ACTIVA|SUSPENDIDA|CERRADA
      timezone      TEXT,
      base_currency TEXT    NOT NULL DEFAULT 'COP',
      created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- ─── Módulos alquilados ──────────────────────────────────────────────
    -- Qué módulos tiene contratados cada organización y hasta cuándo. Es la
    -- tabla que convierte GOS en un producto que se cobra: un módulo con la
    -- suscripción vencida no se abre, igual que una habilitación sanitaria
    -- vencida no deja embarcar.
    CREATE TABLE IF NOT EXISTS organization_modules (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      module_code     TEXT    NOT NULL,
      status          TEXT    NOT NULL DEFAULT 'ACTIVO',  -- ACTIVO|SUSPENDIDO|VENCIDO
      valid_from      TEXT,
      valid_until     TEXT,
      seats           INTEGER,
      notes           TEXT,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(organization_id, module_code)
    );

    -- ─── Registro de intentos entre organizaciones ───────────────────────
    -- Cuando alguien pide un registro que no es de su organización, el acceso
    -- se niega y queda constancia. No es paranoia: en una plataforma
    -- multi-inquilino el primer indicio de un problema de alcance es una
    -- ráfaga de estas filas, y sin registro no hay primer indicio.
    CREATE TABLE IF NOT EXISTS tenant_access_denials (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id         INTEGER,
      user_org_id     INTEGER,
      target_org_id   INTEGER,
      entity          TEXT,
      entity_id       TEXT,
      reason          TEXT    NOT NULL,
      ip              TEXT,
      occurred_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_orgmod_org  ON organization_modules(organization_id, status);
    CREATE INDEX IF NOT EXISTS idx_tdenial_usr ON tenant_access_denials(user_id, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_tdenial_org ON tenant_access_denials(user_org_id, occurred_at);
  `);

  // ─── Los usuarios pertenecen a una organización ─────────────────────────
  //
  // Queda nullable a propósito, porque la base ya tiene usuarios. Pero NULL
  // no significa "ve todo": significa "sin organización", y el servicio de
  // alcance lo trata como un fallo. Fallar cerrado es la única opción
  // defendible: un error en la asignación no puede abrir los datos de todos.
  safeAlter("ALTER TABLE users ADD COLUMN organization_id INTEGER REFERENCES organizations(id)");

  // Quién puede cruzar la frontera entre organizaciones.
  //
  // Esto NO es el rol SUPER_ADMIN. Un SUPER_ADMIN de una portuaria que alquila
  // módulos es administrador DE SU organización, y no tiene por qué ver la
  // carga de otra. Confundir las dos cosas es la forma más probable de que
  // este modelo falle, así que son dos columnas distintas y esta empieza
  // apagada para todos.
  safeAlter("ALTER TABLE users ADD COLUMN platform_operator INTEGER NOT NULL DEFAULT 0");

  // ─── GOS-87 · LAS TRES EMPRESAS DEL GRUPO, dichas por el dueño ──────────
  //
  // > «Colombia: GLV Services SAS. Miami: GLV Global Food Services LLC.
  // >  Brasil: GLV Global Food Services Brasil Ltda.»
  //
  // Antes había UNA, y su razón social estaba mal: decía «GLV Services Export
  // SAS». Él la escribió dos veces como «GLV Services SAS» y la razón social
  // va impresa en la factura, así que se corrige.
  //
  // LAS TRES SON PROPIAS, Y ESO TIENE CONSECUENCIAS QUE CONVIENE SABER
  //
  // `PROPIA` significa «empresa del grupo», no «la nuestra única». Varias
  // cosas del sistema usaban «la organización propia» como si fuera una sola,
  // y eso se corrigió en este mismo commit: ver `organizacionFundadora` en
  // `services/tenantScope.js` y la siembra de módulos más abajo.
  //
  // CADA UNA FACTURA DISTINTO, Y ESO NO ESTÁ CONSTRUIDO
  //
  //   Colombia  COP · DIAN: resolución, CUFE, estados de validación. Es lo
  //             único que `services/einvoicing.js` sabe hacer hoy.
  //   Miami     USD · NO pasa por la DIAN. Otro régimen entero, no una
  //             variante: ni resolución, ni CUFE, ni validación previa.
  //   Brasil    BRL · NF-e modelo 55 con CFOP, que el dueño confirmó que
  //             todavía no se emite por ningún sistema (respuesta 7).
  //
  // Crear las empresas NO crea su facturación. Queda anotado en la cola para
  // que nadie lea «la empresa existe» como «la empresa puede facturar».
  //
  // El `INSERT OR IGNORE` es por el código, que es único: en una base que ya
  // tiene GLV no se duplica, y la razón social se corrige en el UPDATE de
  // abajo porque OR IGNORE no actualiza nada.
  const EMPRESAS = [
    ["GLV",    "GLV Services",            "GLV Services SAS",                      "CO", "COP", "America/Bogota"],
    ["GLVUS",  "GLV Global Food Services", "GLV Global Food Services LLC",          "US", "USD", "America/New_York"],
    ["GLVBR",  "GLV Global Food Brasil",  "GLV Global Food Services Brasil Ltda",  "BR", "BRL", "America/Sao_Paulo"],
  ];

  const insEmpresa = db.prepare(`INSERT OR IGNORE INTO organizations
    (code, name, legal_name, country, kind, base_currency, timezone)
    VALUES (?,?,?,?,'PROPIA',?,?)`);
  for (const e of EMPRESAS) insEmpresa.run(...e);

  // La razón social se corrige aunque la fila ya exista: «GLV Services Export
  // SAS» era incorrecta y va impresa en documentos. El resto de las columnas
  // NO se sobrescribe —alguien pudo ajustar el NIT o la zona a mano— así que
  // solo se toca lo que el dueño dijo.
  const corregir = db.prepare(
    "UPDATE organizations SET legal_name = ?, updated_at = datetime('now') " +
    " WHERE code = ? AND legal_name IS NOT ?");
  for (const [code, , legal] of EMPRESAS) corregir.run(legal, code, legal);

  const glv = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get();

  if (glv) {
    // Los usuarios que ya existían son de GLV. Es el único supuesto seguro:
    // la base en producción se creó para operar GLV.
    db.prepare("UPDATE users SET organization_id = ? WHERE organization_id IS NULL")
      .run(glv.id);

    // La operación ya registrada también.
    db.prepare("UPDATE operations_spine SET organization_id = ? WHERE organization_id IS NULL")
      .run(glv.id);

    // ─── GOS-56 · Y los registros de SST ────────────────────────────────────
    //
    // Las ocho tablas padre de SST recibieron `organization_id` en GOS-56, así
    // que todo lo que ya estaba escrito —y la siembra de peligros típicos de
    // descargue de granel bajo GTC 45— quedó en NULL. Con el filtro puesto, eso
    // los volvía invisibles para todos.
    //
    // POR QUÉ SE ATRIBUYEN A LA ORGANIZACIÓN PROPIA
    //
    // Es el mismo supuesto que el de arriba y el único seguro: la base en
    // producción se creó para operar GLV. Y los peligros sembrados son de la
    // operación de GLV, no un catálogo compartido: hablan de urea en el muelle
    // y de trimado en bodega de buque.
    //
    // POR QUÉ ACÁ Y NO EN LA SIEMBRA
    //
    // `db/schema/occupationalSafety.js` se carga ANTES que este archivo, así
    // que cuando siembra los peligros la tabla `organizations` todavía no
    // existe. Este es el primer momento del arranque en que se puede atribuir.
    //
    // POR QUÉ NO SE TRATA EL NULL COMO «CATÁLOGO COMPARTIDO»
    //
    // Sería la salida fácil: que una fila sin organización la vea todo el
    // mundo. Y sería un hueco permanente: cualquier INSERT que olvide la
    // columna quedaría visible para todas las empresas, que es exactamente el
    // defecto que esto cierra.
    for (const tabla of ["sst_hazards", "sst_work_permits", "sst_inspections",
                         "sst_ppe_deliveries", "sst_incidents", "sst_medical_exams",
                         "sst_annual_plans", "sst_self_assessments"]) {
      try {
        db.prepare(`UPDATE ${tabla} SET organization_id = ? WHERE organization_id IS NULL`)
          .run(glv.id);
      } catch { /* la tabla puede no existir todavía en una base a medio migrar */ }
    }

    // La siembra de módulos para la organización propia NO se hace aquí.
    //
    // Se hacía, y concedía los módulos registrados hasta este punto del
    // arranque: cualquier módulo que se registrara después quedaba fuera. El
    // defecto se corregía solo en el segundo arranque, así que fallaba en una
    // instalación nueva y funcionaba en la de desarrollo.
    //
    // Ahora hay dos defensas: moduleActive() reconoce a la organización
    // PROPIA sin mirar la tabla, y la siembra corre al final de database.js,
    // cuando ya están registrados todos los módulos. Las filas siguen
    // existiendo porque la pantalla de suscripciones las muestra.
  }
};
