"use strict";
// GOS-62 · Las credenciales profesionales de la gente.
//
// LO QUE EL DUEÑO PIDIÓ, LITERAL
//
// > «Si hay que hacerlo, como también tener espacio para registrar otra tarjeta
// > de experto, certificados adicionales que le den relevancia a lo que hace.
// > Esto con los profesionales zootecnistas, experto en auditoría y otros
// > relevantes.»
//
// Son dos cosas distintas y el esquema las distingue:
//
//   la TARJETA PROFESIONAL, que es la licencia con la que alguien puede firmar
//   un dictamen ante una autoridad; y
//
//   los CERTIFICADOS adicionales, que no habilitan a firmar nada pero dicen
//   por qué esa persona es la indicada: un curso de auditor líder, una tarjeta
//   de experto, una acreditación.
//
// EL DEFECTO QUE CIERRA
//
// `services/animalHealth.js` pedía el número de tarjeta profesional en el
// CUERPO de la petición y lo guardaba tal cual, con este comentario:
//
//   «`users` no tiene columna de tarjeta profesional, así que el número lo
//    escribe quien inspecciona y el sistema NO lo verifica. (…) Es una pregunta
//    pendiente para el dueño —¿se registra la tarjeta profesional en el perfil
//    del veterinario?— y hasta entonces decirlo es más honesto que callarlo.»
//
// El dueño contestó que sí. Un dictamen veterinario es el papel con el que un
// lote embarca: que el número lo teclee cada vez quien inspecciona significa
// que un dígito mal copiado viaja al documento, y que nadie puede comprobar
// después que esa licencia existía.
//
// POR QUÉ `verified_by` Y NO UN BOOLEANO
//
// Una credencial dice que alguien está habilitado. Si la marca de verificación
// fuera un simple 1, no habría forma de saber quién la puso ni contra qué, y una
// credencial «verificada» por nadie es peor que una sin verificar: la primera
// se cree.
//
// Así que queda QUIÉN verificó, CUÁNDO y CONTRA QUÉ. Y mientras no esté
// verificada, lo que se diga de ella tiene que decir que no lo está —el sistema
// ya hace eso con el dictamen sin licencia—.

module.exports = function credentialsSchema(db, safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS prof_credentials (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      -- De quién es. Una credencial es de una persona, no de un cargo: si la
      -- persona se va, su tarjeta se va con ella.
      user_id       INTEGER NOT NULL REFERENCES users(id),

      -- Qué es. TARJETA_PROFESIONAL habilita a firmar; las demás acreditan.
      -- La lista la valida el servicio con utils/listas.js, no un CHECK: una
      -- lista en el esquema obliga a migrar la base para agregar un tipo, y el
      -- dueño dijo «y otros relevantes».
      kind          TEXT    NOT NULL DEFAULT 'TARJETA_PROFESIONAL',

      -- En qué. Medicina veterinaria, zootecnia, auditoría, SST…
      discipline    TEXT,

      -- Cómo se llama el papel. Obligatorio porque es lo que un tercero lee:
      -- «Auditor Líder ISO 9001:2015», no «CERTIFICADO».
      title         TEXT    NOT NULL,

      number        TEXT,
      -- Quién la expidió: COMVEZCOL, el COPNIA, un organismo certificador. Sin
      -- esto, un número no se puede comprobar en ninguna parte.
      issuing_authority TEXT,
      issued_at     TEXT,
      -- NULL = no vence. Una tarjeta profesional colombiana no caduca; un curso
      -- de auditor líder sí. Distinguirlo importa: poner una fecha inventada
      -- haría que el sistema avisara de un vencimiento que no existe, y un
      -- aviso falso se aprende a ignorar.
      valid_until   TEXT,

      -- El soporte escaneado, en el centro de medios. Una credencial sin
      -- soporte es una afirmación.
      evidence_media_id INTEGER,

      -- La verificación: quién, cuándo y contra qué.
      verified_by   INTEGER REFERENCES users(id),
      verified_at   TEXT,
      verified_note TEXT,

      organization_id INTEGER REFERENCES organizations(id),
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      active        INTEGER NOT NULL DEFAULT 1,

      -- La misma persona no registra dos veces el mismo número del mismo tipo.
      -- No es UNIQUE sobre el número solo: dos personas pueden tener el mismo
      -- número en registros distintos, y bloquearlo sería inventar una regla.
      UNIQUE(user_id, kind, number)
    );

    CREATE INDEX IF NOT EXISTS idx_prof_cred_user
      ON prof_credentials(user_id, active);
    CREATE INDEX IF NOT EXISTS idx_prof_cred_org
      ON prof_credentials(organization_id);
    -- Para la consulta de «qué vence»: la misma pregunta que ya se hace de los
    -- exámenes médicos y los permisos de altura.
    CREATE INDEX IF NOT EXISTS idx_prof_cred_vence
      ON prof_credentials(valid_until) WHERE valid_until IS NOT NULL;
  `);

  // Los tipos y las disciplinas, como datos y no como código. El dueño dijo «y
  // otros relevantes», así que la lista tiene que poder crecer sin que nadie
  // toque el programa —es la misma forma que pidió para los gastos: un menú al
  // que se le puede agregar—.
  db.exec(`
    CREATE TABLE IF NOT EXISTS prof_credential_kinds (
      code        TEXT PRIMARY KEY,
      label       TEXT NOT NULL,
      -- Si este tipo habilita a firmar un dictamen o un informe con validez
      -- ante un tercero. Es la diferencia que importa entre una tarjeta
      -- profesional y un diploma de curso.
      habilita    INTEGER NOT NULL DEFAULT 0,
      -- PROPUESTO entra cuando alguien agrega un tipo desde la pantalla, y
      -- queda esperando aprobación: así el sistema recoge los tipos nuevos sin
      -- que un dato suelto se vuelva una categoría oficial.
      status      TEXT NOT NULL DEFAULT 'ACTIVO'
                  CHECK(status IN ('ACTIVO','PROPUESTO','RETIRADO')),
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS prof_disciplines (
      code        TEXT PRIMARY KEY,
      label       TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'ACTIVO'
                  CHECK(status IN ('ACTIVO','PROPUESTO','RETIRADO')),
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // La siembra. Solo lo que el dueño nombró y lo que el sistema ya usa; no
  // invento un catálogo de profesiones del país.
  const kind = db.prepare(
    `INSERT OR IGNORE INTO prof_credential_kinds (code, label, habilita)
     VALUES (?,?,?)`);
  for (const [c, l, h] of [
    ["TARJETA_PROFESIONAL", "Tarjeta profesional", 1],
    ["TARJETA_EXPERTO",     "Tarjeta de experto", 1],
    ["LICENCIA_SST",        "Licencia en seguridad y salud en el trabajo", 1],
    ["CERTIFICADO",         "Certificado o curso", 0],
    ["ACREDITACION",        "Acreditación", 0],
    ["OTRO",                "Otro", 0],
  ]) kind.run(c, l, h);

  const disc = db.prepare(
    `INSERT OR IGNORE INTO prof_disciplines (code, label) VALUES (?,?)`);
  for (const [c, l] of [
    ["MEDICINA_VETERINARIA", "Medicina veterinaria"],
    ["ZOOTECNIA",            "Zootecnia"],
    ["AUDITORIA",            "Auditoría"],
    ["SST",                  "Seguridad y salud en el trabajo"],
    ["COMERCIO_EXTERIOR",    "Comercio exterior"],
    ["OTRA",                 "Otra"],
  ]) disc.run(c, l);
};
