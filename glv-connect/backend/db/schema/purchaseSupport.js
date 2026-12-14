"use strict";
// GOS-39 · Documento soporte de compra a quien no está obligado a facturar.
//
// POR QUÉ ES EL PRIMERO DE LOS MÓDULOS CONTABLES
//
// GLV compra ganado en pie a fincas y productores. Un ganadero que no es
// responsable de facturar NO EMITE FACTURA, y sin un documento soporte esa
// compra **no es deducible en renta**. Es el costo más grande del negocio de
// ganado y es el que se puede perder entero por no tener un papel.
//
// COLOMBIA Y BRASIL SON EL MISMO MECANISMO, Y ESO DECIDIÓ EL DISEÑO
//
// El dueño avisó: «recuerda, en Brasil también haremos compras de ganado».
// Eso llegó antes de escribir una línea y cambió la forma del módulo.
//
// En los dos países el problema es idéntico —el vendedor no puede emitir el
// documento— y la solución legal también: **lo emite el comprador**.
//
//   COLOMBIA  Documento soporte en adquisiciones a no obligados a facturar.
//             XML, firma digital y CUDS (Código Único de Documento Soporte).
//             Resolución Única 000227/2025, que compiló la 000165/2023.
//
//   BRASIL    Nota fiscal de entrada, que allá llaman «contranota»: la emite
//             el adquirente cuando el produtor rural pessoa física no tiene
//             inscrição estadual y por tanto no puede emitir su nota de saída.
//             Lleva CFOP, y el CFOP depende de para qué se compra el animal
//             —1.101 si es para producción o engorde, 1.102 si es para
//             reventa— y **varía por estado**.
//
// Si esto se hubiera construido solo para Colombia, Brasil habría sido un
// módulo entero aparte con la misma lógica copiada. La jurisdicción es una
// columna y no un módulo.
//
// LO QUE ESTE MÓDULO *NO* HACE, POR DECISIÓN DEL DUEÑO
//
//   «Nosotros no solicitaremos resolución ante la DIAN para facturar. Debes
//    comprender: una cosa es seguir la norma, otra es que no vamos a registrar
//    un programa de facturación. Debemos contratar uno que ya esté licenciado
//    ante la DIAN; por eso la API, así nuestros datos migran a su formato para
//    emitir facturas.»
//
// Así que GOS **no genera** el CUDS, ni la firma digital, ni la chave de acesso
// de la NF-e. Los RECIBE del proveedor tecnológico y los guarda. Lo que GOS
// tiene que hacer bien es reunir los datos completos y correctos, y conservar
// lo que el proveedor devuelva.
//
// Esa distinción es la que hace que el módulo sea construible hoy: sin ella
// habría que firmar XML, y eso exige un certificado digital que no tenemos ni
// debemos tener.
//
// LO QUE QUEDA FUERA Y NO ES UN OLVIDO
//
// La GTA brasileña —Guia de Trânsito Animal— es obligatoria para mover bovinos
// en Brasil, pero es un documento SANITARIO, no fiscal: lo emite el órgano de
// sanidad animal del estado y acompaña el transporte. No es el soporte de la
// compra y no va acá; va con el lote y su trazabilidad.

module.exports = function purchaseSupportSchema(db, safeAlter) {

  // ─── El documento ─────────────────────────────────────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS dsc_documents (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,

      -- El consecutivo es POR jurisdicción, organización y año. La llave
      -- compuesta es la lección de los puertos: un consecutivo compartido entre
      -- dos jurisdicciones produce dos documentos con el mismo número, y uno de
      -- los dos miente sobre dónde se emitió.
      doc_number      TEXT    NOT NULL,
      jurisdiction    TEXT    NOT NULL,       -- CO | BR
      organization_id INTEGER REFERENCES organizations(id),

      -- Quién vende. El nombre y el documento del vendedor son datos
      -- personales: un ganadero persona natural es una persona.
      supplier_name     TEXT    NOT NULL,
      supplier_id_type  TEXT,                 -- CO: CC|NIT|CE  BR: CPF|CNPJ
      supplier_id       TEXT,
      supplier_country  TEXT,
      supplier_address  TEXT,
      supplier_city     TEXT,

      -- POR QUÉ EL VENDEDOR NO FACTURA. Es el hecho que justifica el
      -- documento entero, y tiene que quedar registrado: en una revisión, la
      -- pregunta no es «¿tiene el soporte?» sino «¿por qué usó un soporte en
      -- lugar de pedir factura?».
      exemption_reason  TEXT,

      -- Brasil: la razón concreta es casi siempre la falta de inscrição
      -- estadual, que es lo que impide al produtor emitir su nota de saída.
      supplier_state_reg TEXT,                -- inscrição estadual, si la tiene
      br_uf             TEXT,                 -- estado: la regla varía por UF
      br_cfop           TEXT,                 -- 1.101, 1.102, ... según destino

      -- Qué se compró y por cuánto.
      issue_date      TEXT    NOT NULL,
      currency        TEXT    NOT NULL DEFAULT 'COP',
      exchange_rate   REAL,
      subtotal        REAL    NOT NULL DEFAULT 0,
      taxes           REAL    NOT NULL DEFAULT 0,
      withholdings    REAL    NOT NULL DEFAULT 0,
      total           REAL    NOT NULL DEFAULT 0,

      -- Con qué operación y qué lote se relaciona. Sin esto el documento es un
      -- gasto suelto que nadie puede imputar a una operación.
      operation_id    INTEGER REFERENCES operations_spine(id),
      animal_lot_id   INTEGER REFERENCES animal_lots(id),
      purchase_order_ref TEXT,

      -- Estado. BORRADOR es donde el documento todavía no ha hecho daño: se
      -- corrige. A partir de ENVIADO el proveedor ya lo tiene.
      state           TEXT    NOT NULL DEFAULT 'BORRADOR',

      -- Lo que DEVUELVE el proveedor tecnológico. No se genera acá.
      provider_code      TEXT,                -- qué proveedor lo emitió
      provider_doc_id    TEXT,                -- su identificador interno
      cuds               TEXT,                -- Colombia
      br_access_key      TEXT,                -- Brasil: chave de acesso
      br_nfe_number      TEXT,
      provider_xml_ref   TEXT,                -- dónde quedó el XML firmado
      accepted_at        TEXT,
      rejected_at        TEXT,
      rejection_reason   TEXT,

      -- La huella del contenido, con su versión de algoritmo. La lección del
      -- defecto 55: una huella que no se puede reproducir acusa de alterado a
      -- un documento intacto, y entonces se apaga la alarma.
      payload_hash       TEXT,
      payload_hash_algo  TEXT,

      -- La clave del formulario. Escrita EN el INSERT y no en un UPDATE
      -- posterior: la lección del defecto 48. Un doble clic no puede crear dos
      -- documentos soporte de la misma compra.
      idempotency_key TEXT,

      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT,
      annulled_at     TEXT,
      annulled_reason TEXT,
      annulled_by     INTEGER REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS dsc_lines (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES dsc_documents(id) ON DELETE CASCADE,
      sequence    INTEGER NOT NULL,
      code        TEXT,
      description TEXT    NOT NULL,
      -- Cabezas de ganado, kilos en pie. La cantidad NO es dinero y no tiene
      -- moneda con la que resolver un «1.500» ambiguo: se rechaza en el borde.
      quantity    REAL    NOT NULL,
      uom         TEXT    NOT NULL DEFAULT 'CABEZA',
      unit_price  REAL    NOT NULL,
      discount    REAL    NOT NULL DEFAULT 0,
      tax_code    TEXT,
      tax_rate    REAL    NOT NULL DEFAULT 0,
      tax_amount  REAL    NOT NULL DEFAULT 0,
      line_total  REAL    NOT NULL DEFAULT 0
    );

    -- El consecutivo, por jurisdicción y organización.
    CREATE TABLE IF NOT EXISTS dsc_sequences (
      jurisdiction    TEXT    NOT NULL,
      organization_id INTEGER,
      year            INTEGER NOT NULL,
      last_number     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (jurisdiction, organization_id, year)
    );

    -- La bitácora del documento. Un soporte legal sin historia no se puede
    -- defender: hay que poder decir quién lo emitió, quién lo envió y cuándo
    -- lo aceptó la autoridad.
    CREATE TABLE IF NOT EXISTS dsc_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES dsc_documents(id) ON DELETE CASCADE,
      event_kind  TEXT    NOT NULL,
      from_state  TEXT,
      to_state    TEXT,
      detail      TEXT,
      user_id     INTEGER REFERENCES users(id),
      occurred_at TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Los adjuntos que el dueño pidió: «poder tener la opción de cargar
    -- archivos en PDF o JPG de recibos de campo o facturas de terceros».
    --
    -- El hash del archivo se guarda para poder demostrar que el adjunto de hoy
    -- es el que se cargó entonces. Un adjunto que se puede reemplazar sin que
    -- se note no sirve como soporte.
    CREATE TABLE IF NOT EXISTS dsc_attachments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES dsc_documents(id) ON DELETE CASCADE,
      kind        TEXT    NOT NULL,           -- RECIBO_CAMPO | FACTURA_TERCERO | GTA | OTRO
      file_name   TEXT    NOT NULL,
      mime_type   TEXT,
      size_bytes  INTEGER,
      storage_ref TEXT    NOT NULL,
      sha256      TEXT    NOT NULL,
      uploaded_by INTEGER REFERENCES users(id),
      uploaded_at TEXT    NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // El número es único por jurisdicción y organización, en la base y no solo
  // en el código: dos peticiones simultáneas pueden pasar la comprobación
  // antes de que ninguna inserte, y la restricción es lo único que lo detiene.
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_dsc_numero
             ON dsc_documents(jurisdiction, organization_id, doc_number)`);
  } catch { /* ya existe */ }

  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_dsc_idem
             ON dsc_documents(idempotency_key) WHERE idempotency_key IS NOT NULL`);
  } catch { /* ya existe */ }

  try {
    db.exec("CREATE INDEX IF NOT EXISTS idx_dsc_estado ON dsc_documents(state, jurisdiction)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_dsc_operacion ON dsc_documents(operation_id)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_dsc_lote ON dsc_documents(animal_lot_id)");
  } catch { /* ya existen */ }

  // ─── Las reglas de cada jurisdicción, en una tabla ────────────────────────
  //
  // POR QUÉ UNA TABLA Y NO UNA LISTA EN EL CÓDIGO
  //
  // El CFOP brasileño depende de para qué se compra el animal y **varía por
  // estado**: las fuentes que consulté son de Minas Gerais, Acre y São Paulo y
  // no dicen lo mismo. Escribir «1.101» en el código sería decidir por un
  // contador brasileño que no he consultado, y el número va en un documento
  // fiscal.
  //
  // Lo que sí se puede hacer es dejar la estructura y sembrar lo que las
  // fuentes coinciden en decir, MARCADO como pendiente de confirmación. Está
  // preguntado en docs/COLA_DE_TRABAJO.md.
  db.exec(`
    CREATE TABLE IF NOT EXISTS dsc_jurisdiction_rules (
      jurisdiction      TEXT    NOT NULL,
      rule_code         TEXT    NOT NULL,
      rule_value        TEXT,
      requires_field    TEXT,
      confirmed         INTEGER NOT NULL DEFAULT 0,
      note              TEXT,
      PRIMARY KEY (jurisdiction, rule_code)
    );
  `);

  const regla = db.prepare(`INSERT OR IGNORE INTO dsc_jurisdiction_rules
    (jurisdiction, rule_code, rule_value, requires_field, confirmed, note)
    VALUES (?,?,?,?,?,?)`);

  // Colombia. Estos sí los verifiqué contra la norma compilada.
  regla.run("CO", "NOMBRE_DEL_DOCUMENTO",
    "Documento soporte en adquisiciones efectuadas a no obligados a facturar",
    null, 1,
    "Debe llamarse así expresamente. Resolución Única 000227/2025, que compiló " +
    "la 000165/2023.");
  regla.run("CO", "IDENTIFICADOR_FISCAL", "CUDS", "cuds", 1,
    "Código Único de Documento Soporte. Lo asigna el proveedor tecnológico " +
    "habilitado, no GOS.");
  regla.run("CO", "FORMATO", "XML_FIRMADO", "provider_xml_ref", 1,
    "XML con firma digital. No es un PDF armado en una plantilla: va por el " +
    "mismo proveedor que las facturas.");
  regla.run("CO", "CAMPOS_OBLIGATORIOS",
    "supplier_name,supplier_id,issue_date,total,exemption_reason", null, 1,
    "La razón de la exención se exige porque en una revisión la pregunta no es " +
    "si tiene el soporte, sino por qué usó un soporte en lugar de pedir factura.");

  // ─── Brasil, con lo que el dueño confirmó el 2026-12-07 ──────────────────
  //
  //   «En Brasil compramos para exportar directamente. Entregan en zona de
  //    cuarentena y después exportar, entre 350 kilos en adelante. Todavía no
  //    tenemos contador, pero vamos a trabajar con sistema de facturación local
  //    de Brasil ya registrado allá, empresa local. Sede en São Paulo.»
  //
  // Eso contesta tres de las cuatro preguntas que estaban abiertas, y la cuarta
  // —el CFOP— la contesta de una forma que NO esperaba: no la contesta él, la va
  // a contestar el sistema local.
  //
  // POR QUÉ ESO MEJORA EL DISEÑO EN LUGAR DE DEJARLO A MEDIAS
  //
  // Yo había sembrado 1.101 y 1.102 como candidatos, marcados sin confirmar, y
  // ninguno de los dos corresponde a comprar para EXPORTAR: 1.101 es compra para
  // industrialización o producción rural y 1.102 para comercialización. Haber
  // dejado uno de los dos como valor por omisión habría puesto en un documento
  // fiscal un código que no es el de esta operación.
  //
  // Siendo el proveedor local de São Paulo quien emite, el CFOP es un dato que
  // ÉL determina —como el CUDS en Colombia— y GOS lo registra. Así que los dos
  // candidatos se marcan como lo que son: referencias para preguntarle, no
  // valores a usar.
  regla.run("BR", "NOMBRE_DEL_DOCUMENTO", "Nota fiscal de entrada (contranota)",
    null, 1,
    "La emite el adquirente cuando el produtor rural pessoa física no tiene " +
    "inscrição estadual y no puede emitir su nota de saída. Confirmado por el " +
    "dueño: la emite el sistema de facturación local ya registrado en São Paulo.");
  regla.run("BR", "UF_DE_OPERACION", "SP", "br_uf", 1,
    "São Paulo. Confirmado por el dueño: la empresa local tiene sede ahí. La " +
    "regla del documento varía por estado, así que fijar el UF es lo que permite " +
    "saber cuál aplica.");
  regla.run("BR", "DESTINO_DE_LA_COMPRA", "EXPORTACION", null, 1,
    "Se compra para EXPORTAR directamente, no para engorde ni para reventa " +
    "interna. Entrega en zona de cuarentena y después exportación. Esto es lo " +
    "que decide el CFOP, y por eso ni 1.101 ni 1.102 corresponden.");
  regla.run("BR", "PESO_MINIMO_KG", "350", null, 1,
    "De 350 kilos en adelante. Confirmado por el dueño. Sirve de referencia de " +
    "verosimilitud: un lote con peso promedio muy por debajo es probablemente un " +
    "error de captura, no una compra de esta operación.");
  regla.run("BR", "IDENTIFICADOR_FISCAL", "CHAVE_DE_ACESSO", "br_access_key", 1,
    "Clave de 44 dígitos de la NF-e. La asigna la SEFAZ a través del sistema " +
    "local de São Paulo. GOS no la genera: la recibe y la guarda, igual que el " +
    "CUDS colombiano.");
  regla.run("BR", "CFOP_LO_DETERMINA_EL_PROVEEDOR", null, "br_cfop", 1,
    "El CFOP lo determina el sistema de facturación local de São Paulo, que es " +
    "quien emite. GOS lo EXIGE y lo guarda, no lo elige. Es la misma decisión " +
    "que con el CUDS: no registramos un programa de facturación, contratamos uno " +
    "licenciado.");
  regla.run("BR", "CFOP_REFERENCIA_PRODUCCION", "1.101", null, 0,
    "REFERENCIA, NO VALOR A USAR. Compra para industrialización o producción " +
    "rural (gado magro para engorde). NO corresponde a esta operación, que es " +
    "para exportar. Fuentes: consultas de São Paulo (RC 32890/2025) y Minas " +
    "Gerais (132/2018).");
  regla.run("BR", "CFOP_REFERENCIA_REVENTA", "1.102", null, 0,
    "REFERENCIA, NO VALOR A USAR. Compra para comercialización interna. " +
    "Tampoco corresponde: la salida es exportación (grupo 7.x). Preguntar al " +
    "sistema local cuál usa para compra destinada a exportación.");
  regla.run("BR", "CAMPOS_OBLIGATORIOS",
    "supplier_name,supplier_id,issue_date,total,br_uf,br_cfop", null, 1,
    "El UF se exige porque la regla cambia de estado a estado; el CFOP porque lo " +
    "determina el sistema local y tiene que quedar registrado cuál se usó.");
  regla.run("BR", "DOCUMENTO_SANITARIO_APARTE", "GTA", null, 1,
    "La Guia de Trânsito Animal es obligatoria para mover bovinos, pero es " +
    "SANITARIA y no fiscal: la emite el órgano de sanidad del estado y " +
    "acompaña el transporte. No es el soporte de la compra; va con el lote.");

  // ─── El módulo, sus permisos y la función que los concede ─────────────────
  //
  // Los tres van juntos y en este orden: sin fila en `modules` el menú no lo
  // muestra; sin filas en `permissions` no hay nada que conceder; sin la
  // función hay que ascender a alguien a dirección para que pueda emitir un
  // documento soporte, que es justo lo que el eje aditivo vino a evitar.
  //
  // Escribí este bloque mal una vez: inserté en `function_permissions` con
  // columnas `module_code` y `action`, que es como yo creía que era. La tabla
  // tiene `function_id` y `permission_id`. Lo dijo el error de arranque, que es
  // el único momento en que adivinar un nombre no le cuesta el día a nadie.
  // `route_path` NO va en este INSERT, y no es un olvido: la columna la agrega
  // un ALTER posterior en `db/database.js`, así que todavía no existe cuando
  // corre este esquema. Incluirla reventaba el arranque entero. El menú del
  // frontend se arma con el `code`, no con la ruta, así que no hace falta.
  //
  // Lo mismo vale para cualquier columna de `modules` que se agregue en el
  // futuro por ALTER: este bloque solo puede usar las que están en el CREATE.
  const cols = new Set(db.prepare("PRAGMA table_info(modules)").all().map(c => c.name));
  const campos = ["code", "name", "icon", "category", "sort_order", "min_level",
                  "description", "mythic_name", "mythic_meaning"].filter(c => cols.has(c));
  const valores = {
    code: "purchase-support", name: "Soportes de Compra", icon: "ti-receipt-2",
    category: "FINANZAS", sort_order: 174, min_level: 50,
    description: "Documento soporte en adquisiciones a no obligados a facturar " +
      "(Colombia) y nota fiscal de entrada (Brasil): el papel sin el cual la " +
      "compra de ganado no es deducible",
    mythic_name: "DEMETER",
    mythic_meaning: "Diosa de la agricultura y la cosecha, que cuenta lo que da la tierra",
  };
  db.prepare(`INSERT OR IGNORE INTO modules (${campos.join(",")})
    VALUES (${campos.map(() => "?").join(",")})`).run(...campos.map(c => valores[c]));

  {
    const insPerm = db.prepare(`INSERT OR IGNORE INTO permissions
      (module_code, resource, action, description) VALUES (?,?,?,?)`);
    const acciones = [
      ["VER",       "Consultar los soportes de compra"],
      ["CREAR",     "Emitir un documento soporte"],
      ["EDITAR",    "Corregir un soporte en borrador"],
      ["ANULAR",    "Anular un soporte emitido"],
      ["EXPORTAR",  "Exportar los soportes"],
    ];
    for (const [accion, desc] of acciones) {
      insPerm.run("purchase-support", "*", accion, desc);
    }

    db.prepare(`INSERT OR IGNORE INTO functions (code,name,description,area)
      VALUES ('SOPORTE_DE_COMPRA','Emitir documento soporte de compra',
              'Emitir el documento soporte en adquisiciones a no obligados a facturar (Colombia) o la nota fiscal de entrada (Brasil). Afirma ante la autoridad tributaria que una compra ocurrio y con que cifras.',
              'CONTABILIDAD')`).run();

    const f = db.prepare("SELECT id FROM functions WHERE code='SOPORTE_DE_COMPRA'").get()?.id;
    if (f) {
      const insFp = db.prepare(
        "INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
      // ANULAR no entra en la función. Anular un soporte ya emitido ante la
      // autoridad no es lo mismo que emitirlo: quien captura compras en campo
      // debe poder emitir, y no necesariamente deshacer algo que la DIAN ya
      // recibió. Si hace falta concederlo, se concede aparte, y eso es una
      // decisión y no un olvido.
      for (const accion of ["VER", "CREAR", "EDITAR", "EXPORTAR"]) {
        const pid = db.prepare(
          "SELECT id FROM permissions WHERE module_code='purchase-support' AND action=?")
          .get(accion)?.id;
        if (pid) insFp.run(f, pid);
      }
    }
  }
};
