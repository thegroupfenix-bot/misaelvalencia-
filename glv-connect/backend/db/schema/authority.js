"use strict";
// Autoridad: quién puede AUTORIZAR, que no es lo mismo que quién puede HACER.
//
// El propietario lo planteó con precisión:
//
//   "Cuando tenemos veterinarios podemos [tener] varios realizando las mismas
//    funciones, pero debemos asignarle responsabilidades mayores a unos."
//
// Misma función, distinta autoridad. Son dos ejes ortogonales y conviene no
// mezclarlos: el eje de acciones dice qué puede hacer una persona con un
// módulo; el eje de autoridad dice qué puede aprobar, cerrar, certificar o
// liberar, y hasta qué monto.
//
// Tener autoridad para aprobar cierres de ganado NO da acceso al módulo de
// animales vivos. Eso se asigna aparte. Si se mezclaran, conceder autoridad
// abriría puertas que nadie pidió abrir.
//
// ─── Las reglas que este esquema sostiene ───────────────────────────────────
//
// Varias no estaban en el planteamiento original y se agregan porque sin
// ellas el mecanismo se vuelve en contra de quien lo usa:
//
// 1. EL SILENCIO NO ES APROBACIÓN. Un paso que vence escala o caduca, nunca
//    se aprueba solo. Si venciera en aprobado, la forma más fácil de
//    autorizar algo irregular sería pedirlo un viernes a las seis.
//
// 2. NADIE AUTORIZA LO QUE ÉL MISMO PIDIÓ, en ningún eslabón.
//
// 3. LA AUTORIDAD TIENE VIGENCIA. Una autoridad sin fecha es un privilegio
//    permanente que nadie revisa; al año media empresa autoriza todo.
//
// 4. LOS TURNOS SE DELEGAN EXPLÍCITAMENTE. "El responsable de turno" no se
//    deduce: se registra de quién a quién, desde cuándo y por qué. Si el
//    sistema lo dedujera, nadie podría decir quién tenía la autoridad el
//    martes pasado.
//
// 5. EL MONTO ENRUTA LA CADENA. Un coordinador autoriza hasta cierto límite;
//    por encima escala solo.
//
// 6. LO AUTORIZADO QUEDA CONGELADO. Es la disputa clásica —"yo autoricé otra
//    cosa"— y se resuelve guardando una copia inmutable de lo que se aprobó,
//    para poder compararla con lo que se ejecutó.
//
// 7. LO QUE NACE FUERA DEL SISTEMA LLEVA SOPORTE. Una solicitud que llegó por
//    correo se registra con su prueba adjunta, o no se tramita.

module.exports = function authoritySchema(db, safeAlter) {
  // Un cargo puede ACOTAR en vez de solo sumar.
  safeAlter("ALTER TABLE positions ADD COLUMN scope_mode TEXT NOT NULL DEFAULT 'ADITIVO'");

  db.exec(`
    -- ─── Catálogo de autoridades ─────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS authorities (
      code         TEXT    PRIMARY KEY,
      name         TEXT    NOT NULL,
      -- APROBACION: aprueba algo que otro hizo.
      -- CIERRE:     da por terminado un caso, una operación, un turno.
      -- EMISION:    emite un documento que compromete a la empresa.
      -- REVISION:   revisa sin aprobar; su visto bueno es requisito previo.
      kind         TEXT    NOT NULL,
      description  TEXT,
      -- ¿Necesita decir sobre QUÉ área o módulo? Casi todas sí: ser aprobador
      -- "de todo" es lo que vuelve inútil el control.
      needs_scope  INTEGER NOT NULL DEFAULT 1,
      -- ¿Tiene techo de monto? Un cierre no; una autorización de gasto sí.
      has_limit    INTEGER NOT NULL DEFAULT 0,
      -- Rango relativo, para ordenar la cadena de escalamiento.
      rank         INTEGER NOT NULL DEFAULT 10,
      active       INTEGER NOT NULL DEFAULT 1
    );

    -- ─── Autoridad asignada a una persona ────────────────────────────────
    CREATE TABLE IF NOT EXISTS user_authorities (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      authority_code  TEXT    NOT NULL REFERENCES authorities(code),
      -- El alcance: un módulo, un área, o '*' para toda la organización.
      -- Se usa el centinela y no NULL porque una restricción UNIQUE con NULL
      -- no impide duplicados: NULL no es igual a NULL.
      scope           TEXT    NOT NULL DEFAULT '*',
      -- Techo en unidades menores, como todo importe del sistema.
      limit_minor     INTEGER,
      limit_currency  TEXT,
      valid_from      TEXT,
      valid_until     TEXT,
      granted_by      INTEGER REFERENCES users(id),
      granted_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      reason          TEXT,
      active          INTEGER NOT NULL DEFAULT 1,
      UNIQUE(user_id, authority_code, scope)
    );

    -- ─── Delegación por turno o ausencia ─────────────────────────────────
    CREATE TABLE IF NOT EXISTS authority_delegations (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      from_user_id    INTEGER NOT NULL REFERENCES users(id),
      to_user_id      INTEGER NOT NULL REFERENCES users(id),
      authority_code  TEXT    NOT NULL REFERENCES authorities(code),
      scope           TEXT    NOT NULL DEFAULT '*',
      valid_from      TEXT    NOT NULL,
      valid_until     TEXT    NOT NULL,
      reason          TEXT    NOT NULL,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      revoked_at      TEXT
    );

    -- ─── Solicitudes de autorización ─────────────────────────────────────
    CREATE TABLE IF NOT EXISTS authorization_requests (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      request_code    TEXT    NOT NULL UNIQUE,
      organization_id INTEGER,
      subject         TEXT    NOT NULL,
      -- De qué se trata: GASTO, CIERRE_OPERACION, EMISION_CERTIFICADO,
      -- EXCEPCION, ACCESO, OTRO.
      request_kind    TEXT    NOT NULL,
      scope           TEXT    NOT NULL DEFAULT '*',
      description     TEXT    NOT NULL,
      amount_minor    INTEGER,
      currency        TEXT,
      -- Lo que se autoriza, congelado. Es la defensa contra "yo autoricé
      -- otra cosa": se compara después contra lo ejecutado.
      payload_json    TEXT,
      payload_hash    TEXT,
      -- De dónde nació. INTERNA: de una pantalla del sistema.
      -- EXTERNA: llegó por correo o en papel, y entonces exige soporte.
      origin          TEXT    NOT NULL DEFAULT 'INTERNA',
      external_ref    TEXT,
      requested_by    INTEGER NOT NULL REFERENCES users(id),
      requested_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      -- BORRADOR | EN_CURSO | AUTORIZADA | RECHAZADA | VENCIDA | ANULADA
      status          TEXT    NOT NULL DEFAULT 'BORRADOR',
      closed_at       TEXT,
      due_at          TEXT,
      entity          TEXT,
      entity_id       INTEGER
    );

    -- ─── La cadena ───────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS authorization_steps (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id      INTEGER NOT NULL REFERENCES authorization_requests(id) ON DELETE CASCADE,
      sequence        INTEGER NOT NULL,
      authority_code  TEXT    NOT NULL REFERENCES authorities(code),
      scope           TEXT    NOT NULL DEFAULT '*',
      -- Quién debería responder. Puede haber varios candidatos; se guardan
      -- todos para poder decir a quién se le avisó.
      candidates_json TEXT,
      -- PENDIENTE | APROBADO | RECHAZADO | ESCALADO | VENCIDO | OMITIDO
      status          TEXT    NOT NULL DEFAULT 'PENDIENTE',
      decided_by      INTEGER REFERENCES users(id),
      decided_at      TEXT,
      decision_note   TEXT,
      -- Si quien decidió lo hizo por delegación, queda dicho de quién.
      on_behalf_of    INTEGER REFERENCES users(id),
      notified_at     TEXT,
      due_at          TEXT,
      escalated_at    TEXT,
      UNIQUE(request_id, sequence)
    );

    -- ─── Soportes ────────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS authorization_evidence (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id     INTEGER NOT NULL REFERENCES authorization_requests(id) ON DELETE CASCADE,
      kind           TEXT    NOT NULL,
      reference      TEXT,
      filename       TEXT,
      url            TEXT,
      note           TEXT,
      uploaded_by    INTEGER REFERENCES users(id),
      uploaded_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- ─── Avisos ──────────────────────────────────────────────────────────
    -- Quién debe enterarse de qué. Se deriva de la autoridad y no se
    -- configura aparte: si hubiera que configurarlo, el día que cambie el
    -- responsable los avisos seguirían yendo al anterior.
    CREATE TABLE IF NOT EXISTS authority_notices (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_id     INTEGER REFERENCES authorization_requests(id) ON DELETE CASCADE,
      step_id        INTEGER REFERENCES authorization_steps(id) ON DELETE CASCADE,
      notice_kind    TEXT    NOT NULL,
      title          TEXT    NOT NULL,
      body           TEXT,
      created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      read_at        TEXT,
      acted_at       TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_uauth_user  ON user_authorities(user_id, active);
    CREATE INDEX IF NOT EXISTS idx_uauth_code  ON user_authorities(authority_code, scope);
    CREATE INDEX IF NOT EXISTS idx_deleg_to    ON authority_delegations(to_user_id);
    CREATE INDEX IF NOT EXISTS idx_deleg_from  ON authority_delegations(from_user_id);
    CREATE INDEX IF NOT EXISTS idx_areq_status ON authorization_requests(status, requested_at);
    CREATE INDEX IF NOT EXISTS idx_areq_org    ON authorization_requests(organization_id);
    CREATE INDEX IF NOT EXISTS idx_astep_req   ON authorization_steps(request_id, sequence);
    CREATE INDEX IF NOT EXISTS idx_astep_pend  ON authorization_steps(status, due_at);
    CREATE INDEX IF NOT EXISTS idx_anotice_usr ON authority_notices(user_id, read_at);
  `);

  // ─── Catálogo de autoridades ───────────────────────────────────────────
  //
  // Sale del ejemplo del propietario, ordenado por rango para que la cadena
  // de escalamiento se arme sola.
  const insA = db.prepare(`INSERT OR IGNORE INTO authorities
    (code, name, kind, description, needs_scope, has_limit, rank) VALUES (?,?,?,?,?,?,?)`);

  db.transaction(() => [
    ["REVISOR", "Revisor del área", "REVISION",
     "Revisa el trabajo antes de que pase a aprobación. Su visto bueno es " +
     "requisito previo, no aprobación en sí.", 1, 0, 10],

    ["SUPERVISOR", "Supervisor del área", "REVISION",
     "Supervisa la ejecución y responde por lo que su equipo entrega.", 1, 0, 20],

    ["APROBADOR_AREA", "Aprobador del área", "APROBACION",
     "Aprueba lo que su área produce. Es el primer eslabón con capacidad de " +
     "decidir, no solo de revisar.", 1, 1, 30],

    ["COORDINADOR", "Coordinador", "APROBACION",
     "Coordina varias áreas o turnos y aprueba por encima del aprobador de " +
     "área, hasta su propio techo.", 1, 1, 40],

    ["JEFE_AREA", "Jefe de área", "APROBACION",
     "Responde por el área completa. Cierra lo que el aprobador no alcanza.", 1, 1, 50],

    ["EMISOR_CERTIFICADO", "Autorizado para emitir certificado", "EMISION",
     "Firma certificados que comprometen a la empresa ante un tercero. Es " +
     "autoridad de emisión, no de aprobación: no revisa el trabajo de otro, " +
     "pone su nombre en un documento.", 1, 0, 35],

    ["CIERRE_OPERACION", "Autorizado para cerrar operación", "CIERRE",
     "Da por terminada una operación y su expediente.", 1, 0, 45],

    ["CIERRE_CASO", "Autorizado para cerrar caso", "CIERRE",
     "Cierra hallazgos, novedades y casos de calidad o seguridad.", 1, 0, 35],

    ["AUTORIZA_INGRESO", "Autorizado para dar ingreso", "APROBACION",
     "Autoriza el ingreso de personas, vehículos o carga a instalación.", 1, 0, 25],

    ["AUTORIZA_EXCEPCION", "Autorizado para excepciones", "APROBACION",
     "Autoriza apartarse de un procedimiento. Es la autoridad que más rastro " +
     "debe dejar, porque es la que justifica lo que normalmente no se permite.",
     1, 1, 60],

    ["DIRECCION", "Dirección", "APROBACION",
     "Último eslabón. Lo que supera todo techo llega aquí.", 0, 1, 90],
  ].forEach(r => insA.run(...r)))();
};
