"use strict";
// Segunda pasada — CORREGIR DESPUÉS DE APROBAR, Y QUEDARSE A MEDIAS.
//
// Dos errores humanos distintos que acaban en el mismo sitio:
//
//   1. «Me equivoqué, lo corrijo». Alguien aprueba, cierra o emite, y
//      después se da cuenta de que un dato estaba mal. Lo cambia. La
//      pregunta no es si puede —a veces debe poder— sino si queda rastro de
//      que lo hizo y de qué había antes.
//
//   2. «Se me cerró la sesión». Una operación de varios pasos —abrir
//      expediente, aportar ocho evidencias, avanzar siete etapas— se
//      interrumpe a la mitad. La pregunta es si lo que quedó a medias se
//      puede retomar o si hay que empezar de nuevo, y si mientras tanto
//      alguien lo ve y lo entiende.
//
// Lo que distingue un sistema usable de uno que no lo es no es impedir la
// corrección: es dejar constancia. Un dato cambiado sin rastro es peor que un
// dato equivocado, porque el equivocado se detecta al cuadrar y el cambiado
// hace que el cuadre salga bien sobre una cifra falsa.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func2-aprobar";
process.env.NODE_ENV = "test";

// GOS-35 · Estas pruebas ejercitan la numeración PROPIA de GOS. El dueño decidió
// que en producción la asigna el proveedor tecnológico licenciado —«no vamos a
// registrar un programa de facturación»— así que el modo por omisión es
// PROVEEDOR y acá se pide PROPIA explícitamente.
//
// Se fija ANTES de requerir el servicio: el modo se lee al cargar el módulo.
process.env.FE_NUMERACION = "PROPIA";

const H = require("./helpers/func-harness");
const { sembrarResolucion } = require("./helpers/resolucion");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("apr_admin", "SUPER_ADMIN");
const DIR   = H.seed("apr_dir",   "DIRECTOR");
const CFO   = H.seed("apr_cfo",   "CFO");

function resolucion(prefijo = "APR") {
  const ex = db.prepare("SELECT id FROM fe_resolutions WHERE prefix = ?").get(prefijo);
  if (ex) return ex.id;
  // GOS-133 · La resolución nace CON empresa titular, como en producción: la
  // DIAN la expide a un NIT. La siembra vive en un solo sitio desde GOS-133,
  // porque nueve archivos la insertaban sin titular y todos se equivocaban
  // igual.
  return sembrarResolucion(db, { prefijo, desde: 1, hasta: 100000 });
}

// Abre un expediente y lo lleva hasta el cierre, aportando toda la evidencia
// obligatoria. Devuelve su identificador.
async function expedienteCerrado(cliente, abrePor = DIR, cierraPor = ADMIN) {
  const op = await call("POST", "/operations-spine", { token: abrePor.token, body: {
    operationKind: "IMPORTACION", clientName: cliente, product: "Urea granular",
    quantity: 30, uom: "TM" }});
  assert.equal(op.status, 200, JSON.stringify(op.body));
  const evs = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
    WHERE operation_id = ? AND mandatory = 1`).all(op.body.id);
  for (const e of evs) {
    await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: abrePor.token,
      body: { stageCode: e.stage_code, evidenceKind: e.evidence_kind } });
  }
  for (let i = 0; i < 12; i++) {
    const av = await call("POST", `/operations-spine/${op.body.id}/advance`,
      { token: abrePor.token });
    if (av.status !== 200) break;
  }
  const cierre = await call("POST", `/operations-spine/${op.body.id}/close`,
    { token: cierraPor.token });
  assert.equal(cierre.status, 200, JSON.stringify(cierre.body));
  return op.body.id;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. TOCAR UN EXPEDIENTE YA CERRADO
// ─────────────────────────────────────────────────────────────────────────────

describe("corregir un expediente después de cerrarlo", () => {
  // ─── DEFECTOS 53 y 54 · ESTE BLOQUE SE DIO VUELTA, Y DIGO POR QUÉ ──────────
  //
  // El caso: se cierra el expediente y al día siguiente llega el certificado
  // que faltaba. Quien lo recibe lo carga «para que quede completo».
  //
  // La auditoría dejaba dos salidas —bloquear, o permitirlo dejando rastro— y
  // yo había elegido la segunda, con este argumento escrito de mi puño:
  // «bloquear sin más obliga a reabrir el expediente para archivar un papel que
  // llegó tarde, y eso lleva a no archivarlo».
  //
  // El dueño eligió la primera, con una puerta que yo no había considerado:
  //
  // > «No debe permitirse agregar información o borrar después de cerrado;
  // >  solo un superusuario podrá hacerlo.» (respuesta 16)
  //
  // Y su salida es mejor que mi recomendación. Mi objeción era que bloquear
  // pierde el papel que llegó tarde; con la puerta del superusuario el papel no
  // se pierde: pasa por alguien con autoridad para responder por él. La
  // diferencia entre las dos no es si el documento se archiva, es QUIÉN
  // responde de haberlo archivado después del cierre.
  //
  // Así que estas pruebas no se borraron: se invirtieron. Donde afirmaban que
  // un DIRECTOR podía escribir en un expediente cerrado, ahora afirman que no
  // puede, y que un superusuario sí —con la marca intacta—.
  test("GOS-97: un DIRECTOR ya NO aporta evidencia a un expediente cerrado", async () => {
    const id = await expedienteCerrado("Cerrado y Tocado SAS");
    const opc = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND mandatory = 0 AND provided = 0 LIMIT 1`).get(id);
    assert.ok(opc, "hace falta una evidencia opcional sin aportar para medir esto");

    const antes = db.prepare("SELECT COUNT(*) n FROM operation_log WHERE operation_id = ?")
                    .get(id).n;
    const r = await call("POST", `/operations-spine/${id}/evidence`, { token: DIR.token,
      body: { stageCode: opc.stage_code, evidenceKind: opc.evidence_kind,
              notes: "Llegó después del cierre" } });

    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "EXPEDIENTE_CERRADO");
    // El mensaje tiene que decir la SALIDA y no solo la prohibición: si no
    // nombra al superusuario, quien tiene el papel en la mano no sabe qué hacer
    // con él, y un papel que nadie sabe dónde poner termina sin archivarse.
    assert.match(r.body.detail, /superusuario/);

    // Y no escribió NADA: ni la evidencia ni una línea de bitácora.
    assert.equal(db.prepare(`SELECT provided FROM operation_evidence
      WHERE operation_id = ? AND stage_code = ? AND evidence_kind = ?`)
      .get(id, opc.stage_code, opc.evidence_kind).provided, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM operation_log WHERE operation_id = ?")
                   .get(id).n, antes,
      "un intento rechazado no es un hecho del expediente");
  });

  test("GOS-97: el superusuario SÍ, y queda marcado y con su nombre", async () => {
    // La puerta de la respuesta 16. Si esta prueba no existiera, el bloqueo de
    // arriba podría estar prohibiéndolo a todo el mundo y nadie lo notaría
    // hasta que llegara el certificado tardío de una operación real.
    const id = await expedienteCerrado("Cerrado y Abierto Por Super SAS");
    const opc = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND mandatory = 0 AND provided = 0 LIMIT 1`).get(id);

    const r = await call("POST", `/operations-spine/${id}/evidence`, { token: ADMIN.token,
      body: { stageCode: opc.stage_code, evidenceKind: opc.evidence_kind,
              notes: "Llegó después del cierre" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.tras_cierre, true);
    assert.match(r.body.aviso, /superusuario/);

    // La marca sigue siendo lo que era: su propia clase de evento. Una línea
    // EVIDENCIA normal obligaría a quien abre el expediente a comparar su fecha
    // con la del cierre para darse cuenta, y nadie lo hace.
    const ultima = db.prepare(`SELECT event_kind, detail FROM operation_log
      WHERE operation_id = ? ORDER BY id DESC LIMIT 1`).get(id);
    assert.equal(ultima.event_kind, "EVIDENCIA_TRAS_CIERRE");
    assert.match(ultima.detail, /DESPUÉS del cierre/);
    assert.match(ultima.detail, /superusuario/);
    assert.equal(db.prepare("SELECT status FROM operations_spine WHERE id = ?").get(id).status,
      "CERRADA", "la operación sigue cerrada: esto no la reabre");
  });

  test("GOS-97: un superusuario DESACTIVADO no abre nada", async () => {
    // Un superusuario desactivado es alguien que ya no trabaja acá. Si la
    // excepción mirara solo el rol, una cuenta dada de baja seguiría siendo la
    // llave de todos los expedientes cerrados del sistema.
    const id = await expedienteCerrado("Cerrado Y Ex Super SAS");
    const opc = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND mandatory = 0 AND provided = 0 LIMIT 1`).get(id);

    db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(ADMIN.id);
    try {
      const r = await call("POST", `/operations-spine/${id}/evidence`, { token: ADMIN.token,
        body: { stageCode: opc.stage_code, evidenceKind: opc.evidence_kind } });
      // La ruta puede detenerlo antes por la autenticación —que también mira
      // `active`— o detenerlo acá. Las dos son correctas; lo que NO puede es
      // que la evidencia entre.
      assert.notEqual(r.status, 200, JSON.stringify(r.body));
      assert.equal(db.prepare(`SELECT provided FROM operation_evidence
        WHERE operation_id = ? AND stage_code = ? AND evidence_kind = ?`)
        .get(id, opc.stage_code, opc.evidence_kind).provided, 0);
    } finally {
      db.prepare("UPDATE users SET active = 1 WHERE id = ?").run(ADMIN.id);
    }
  });

  test("lo de siempre: en un expediente ABIERTO el director aporta sin estorbo", async () => {
    const id = await call("POST", "/operations-spine", { token: DIR.token, body: {
      clientName: "Abierto Normal SAS", product: "Maíz amarillo", quantity: 100,
      uom: "TM", originCountry: "US", destinationCountry: "CO" } });
    assert.equal(id.status, 200, JSON.stringify(id.body));
    const opc = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND provided = 0 LIMIT 1`).get(id.body.id);
    const r = await call("POST", `/operations-spine/${id.body.id}/evidence`,
      { token: DIR.token,
        body: { stageCode: opc.stage_code, evidenceKind: opc.evidence_kind } });
    // La mitad que más importa de un bloqueo: que NO estorbe donde no aplica.
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.tras_cierre, undefined);
  });

  test("DEROGADA por la respuesta 16: la evidencia posterior al cierre queda marcada", async () => {
    // Esta prueba afirmaba que un DIRECTOR podía aportar evidencia a un
    // expediente cerrado y que quedaba marcada. La primera mitad la derogó el
    // dueño; la segunda sigue viva y está arriba, en la prueba del superusuario.
    //
    // Se conserva el enunciado para que quede constancia de qué se cambió y
    // cuándo, y lo que ahora comprueba es el bloqueo.
    const id = await expedienteCerrado("Cerrado y Tocado Dos SAS");

    const opcional = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND mandatory = 0 AND provided = 0 LIMIT 1`).get(id);
    const r = await call("POST", `/operations-spine/${id}/evidence`, { token: DIR.token,
      body: { stageCode: opcional.stage_code, evidenceKind: opcional.evidence_kind,
              notes: "Llegó después del cierre" } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "EXPEDIENTE_CERRADO");
  });

  test("REPARADO: aportar evidencia a una operación cerrada queda registrado",
    async () => {
      const id = await expedienteCerrado("Cerrado Protegido SAS");
      const opcional = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
        WHERE operation_id = ? AND mandatory = 0 AND provided = 0 LIMIT 1`).get(id);
      const antes = db.prepare("SELECT COUNT(*) n FROM operation_log WHERE operation_id = ?")
                      .get(id).n;
      const r = await call("POST", `/operations-spine/${id}/evidence`, { token: DIR.token,
        body: { stageCode: opcional.stage_code, evidenceKind: opcional.evidence_kind } });
      const despues = db.prepare("SELECT COUNT(*) n FROM operation_log WHERE operation_id = ?")
                        .get(id).n;
      // Una de las dos: 409 porque está cerrada, o 200 con línea de bitácora.
      assert.ok(r.status === 409 || despues > antes, JSON.stringify(r.body));
    });

  // DEFECTO 54, REPARADO. La auditoría lo anotó aparte del 53 porque la
  // decisión puede ser distinta: vincular no cambia las cifras del expediente,
  // solo dice que esta factura pertenece a esta operación. Por eso acá bloquear
  // sería todavía menos defendible: la factura de un servicio que llegó tarde
  // pertenece a la operación aunque esté cerrada, y no vincularla pierde el dato.
  test("GOS-97: vincular una pieza a un expediente cerrado también se bloquea", async () => {
    // Yo había escrito que acá bloquear sería «todavía menos defendible» que en
    // la evidencia, porque vincular no cambia las cifras. El dueño no hizo esa
    // distinción y tiene razón en no hacerla: un vínculo nuevo cambia QUÉ
    // CONTIENE el expediente cerrado, y el expediente es lo que se presenta.
    const id = await expedienteCerrado("Vínculo Tardío SAS");
    const r = await call("POST", `/operations-spine/${id}/link`, { token: DIR.token,
      body: { moduleCode: "einvoicing", entity: "fe_documents", entityId: 4242 } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "EXPEDIENTE_CERRADO");
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM operation_links
      WHERE operation_id = ? AND entity_id = 4242`).get(id).n, 0,
      "no se vinculó nada: un intento rechazado no deja rastro en el expediente");
  });

  test("GOS-97: el superusuario vincula, y el doble clic sigue sin duplicar", async () => {
    // Dos cosas en una prueba porque son la misma acción repetida: la puerta
    // del superusuario, y que el doble clic no son dos hechos. Si cada
    // reintento dejara su línea, la bitácora de un expediente cerrado se
    // llenaría de cambios que no ocurrieron.
    const id = await expedienteCerrado("Vínculo Doble SAS");
    // GOS-120 · El documento se CREA, en vez de inventar el id 7777.
    //
    // Desde que vincular escribe `operation_id` en la pieza, vincular una pieza
    // que no existe se rechaza: antes quedaba un vínculo a un identificador
    // inventado y el expediente lo listaba como si fuera un documento.
    //
    // Así que este arnés era irreal, y lo tapaba el hecho de que `link` no
    // comprobaba nada. Lo que la prueba defiende —la puerta del superusuario y
    // que el doble clic no son dos hechos— no cambia; lo que cambia es que
    // ahora se ejercita sobre una pieza de verdad.
    const doc = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Vínculo Doble SAS", currency: "COP",
      issueDate: "2026-06-04",
      lines: [{ description: "Urea", quantity: 1, unit_price: 1000 }] }});
    assert.equal(doc.status, 200, JSON.stringify(doc.body));
    const cuerpo = { moduleCode: "einvoicing", entity: "fe_documents",
                     entityId: doc.body.id };
    const primero = await call("POST", `/operations-spine/${id}/link`,
      { token: ADMIN.token, body: cuerpo });
    assert.equal(primero.status, 200, JSON.stringify(primero.body));
    assert.equal(primero.body.tras_cierre, true);

    const segundo = await call("POST", `/operations-spine/${id}/link`,
      { token: ADMIN.token, body: cuerpo });
    assert.equal(segundo.status, 200);
    assert.equal(segundo.body.already_linked, true);

    const linea = db.prepare(`SELECT event_kind, detail FROM operation_log
      WHERE operation_id = ? AND event_kind = 'VINCULO_TRAS_CIERRE'`).get(id);
    assert.ok(linea, "deja línea en la bitácora del expediente");
    assert.match(linea.detail, new RegExp(String(doc.body.id)));
    assert.match(linea.detail, /superusuario/);
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM operation_log
      WHERE operation_id = ? AND event_kind = 'VINCULO_TRAS_CIERRE'`).get(id).n, 1);
  });

  test("lo que SÍ se defiende: una operación cerrada no avanza ni se vuelve a cerrar",
    async () => {
      const id = await expedienteCerrado("Cerrado Firme SAS");
      const av = await call("POST", `/operations-spine/${id}/advance`, { token: DIR.token });
      assert.equal(av.status, 400, JSON.stringify(av.body));
      assert.equal(av.body.error, "OPERATION_NOT_OPEN");
      const ci = await call("POST", `/operations-spine/${id}/close`, { token: ADMIN.token });
      assert.equal(ci.body.error, "ALREADY_CLOSED");
    });

  test("lo que SÍ se defiende: quien abre no cierra, y queda dicho por qué", async () => {
    const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "IMPORTACION", clientName: "Autocierre SAS", product: "Urea" }});
    const evs = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND mandatory = 1`).all(op.body.id);
    for (const e of evs) {
      await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: DIR.token,
        body: { stageCode: e.stage_code, evidenceKind: e.evidence_kind } });
    }
    for (let i = 0; i < 12; i++) {
      const av = await call("POST", `/operations-spine/${op.body.id}/advance`, { token: DIR.token });
      if (av.status !== 200) break;
    }
    const r = await call("POST", `/operations-spine/${op.body.id}/close`, { token: DIR.token });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "SELF_CLOSE_FORBIDDEN");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. TOCAR UNA FACTURA YA NUMERADA O ACEPTADA
// ─────────────────────────────────────────────────────────────────────────────

describe("corregir una factura después de numerarla", () => {
  test("lo que SÍ se defiende: una factura numerada no se vuelve a numerar", async () => {
    const d = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Numerada SAS", currency: "COP",
      issueDate: "2026-06-01",
      lines: [{ description: "Urea", quantity: 10, unit_price: 1800000, tax_rate: 0 }] }});
    const n = await call("POST", `/einvoicing/${d.body.id}/number`, { token: CFO.token });
    assert.equal(n.status, 200, JSON.stringify(n.body));
    const otra = await call("POST", `/einvoicing/${d.body.id}/number`, { token: CFO.token });
    assert.equal(otra.body.error, "NOT_IN_DRAFT");
  });

  test("lo que SÍ se defiende: una factura no salta de borrador a aceptada", async () => {
    const d = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Salto SAS", currency: "COP",
      issueDate: "2026-06-02",
      lines: [{ description: "Urea", quantity: 10, unit_price: 1800000 }] }});
    const r = await call("POST", `/einvoicing/${d.body.id}/transition`, { token: CFO.token,
      body: { toStatus: "ACEPTADA_DIAN" } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "INVALID_TRANSITION");
  });

  test("DEFECTO 55: la huella del documento NO se recalcula, así que no detecta un cambio",
    async () => {
      // `payload_hash` es la huella del contenido: tipo, NIT, fecha, líneas y
      // total. Existe para poder demostrar que lo que se envió a la DIAN es
      // lo que está guardado. Pero solo se calcula al crear: si alguien
      // cambia una línea por SQL —o un endpoint futuro lo hace— la huella
      // sigue siendo la del contenido viejo y el sistema no lo nota.
      const d = await call("POST", "/einvoicing", { token: CFO.token, body: {
        resolutionId: resolucion(), clientName: "Huella SAS", currency: "COP",
        issueDate: "2026-06-03",
        lines: [{ description: "Urea", quantity: 10, unit_price: 1800000, tax_rate: 0 }] }});
      const antes = db.prepare("SELECT payload_hash FROM fe_documents WHERE id = ?")
                      .get(d.body.id).payload_hash;

      db.prepare("UPDATE fe_document_lines SET unit_price = 1 WHERE document_id = ?")
        .run(d.body.id);

      const despues = db.prepare("SELECT payload_hash FROM fe_documents WHERE id = ?")
                        .get(d.body.id).payload_hash;
      assert.equal(despues, antes,
        "el contenido cambió y la huella que debería delatarlo no se mueve");

      // Y no hay ningún endpoint que compare la huella con el contenido.
      const ver = await call("GET", `/einvoicing/${d.body.id}`, { token: CFO.token });
      assert.equal(ver.status, 200);
      assert.equal(ver.body.lines[0].unit_price, 1);
      assert.equal(ver.body.document.payload_hash, antes);
    });

  // ─── GOS-113 · ESTA OMISIÓN ESTABA DE MÁS: LA PROTECCIÓN YA EXISTÍA ──────
  //
  // El salto decía «defecto 55 de la segunda pasada» y la comprobación buscaba
  // `payload_hash_valid` o `integrity` DENTRO de `document`. El arreglo del
  // defecto 55 existe desde el 2026-12-07 y devuelve el dictamen en la RAÍZ de
  // la respuesta y en español: `integridad`, con cuatro estados.
  //
  // Así que la protección estaba puesta y su prueba apagada, buscando un
  // nombre que nunca existió. Es exactamente la clase que
  // `tests/omisiones-con-motivo.test.js` vigila —«una prueba omitida que ya
  // pasa es protección apagada»— cometida en el mismo archivo que la declara.
  //
  // Encendida y apuntando al nombre real. Lo que afirma no es que el campo
  // exista: es que un documento intacto da CUADRA, que es lo que hace falta
  // para que el dictamen sirva de algo.
  test("la consulta dice si la huella corresponde al contenido", async () => {
      const d = await call("POST", "/einvoicing", { token: CFO.token, body: {
        resolutionId: resolucion(), clientName: "Huella Verificada SAS", currency: "COP",
        issueDate: "2026-06-04",
        lines: [{ description: "Urea", quantity: 10, unit_price: 1800000 }] }});
      const ver = await call("GET", `/einvoicing/${d.body.id}`, { token: CFO.token });
      assert.equal(ver.status, 200, JSON.stringify(ver.body));
      assert.ok(ver.body.integridad, "la consulta trae el dictamen de integridad");
      assert.equal(ver.body.integridad.estado, "CUADRA",
        "un documento que nadie tocó tiene que dar CUADRA, o el dictamen acusa en falso");
      assert.equal(ver.body.integridad.cuadra, true);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. TOCAR UN PERMISO, UN HALLAZGO O UN DOCUMENTO YA APROBADO
// ─────────────────────────────────────────────────────────────────────────────

describe("corregir después de aprobar, en los módulos de cumplimiento", () => {
  test("lo que SÍ se defiende: un permiso cerrado no se vuelve a cerrar", async () => {
    const p = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "TRABAJO_CALIENTE", task: "Soldadura de baranda",
      valid_from: "2026-07-01T07:00", valid_until: "2026-07-01T15:00",
      hot_work_guard: "Carlos Pérez" }});
    assert.equal(p.status, 200, JSON.stringify(p.body));
    const a = await call("POST", `/sst/permits/${p.body.id}/close`, { token: ADMIN.token });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const b = await call("POST", `/sst/permits/${p.body.id}/close`, { token: ADMIN.token });
    assert.equal(b.status, 400, JSON.stringify(b.body));
    assert.equal(b.body.error, "NOT_OPEN");
  });

  // DEFECTO 56 · CERRADO.
  //
  // `cancel` no miraba el estado. Un permiso cerrado —el trabajo ya se hizo y
  // se firmó la constancia— pasaba a ANULADO, que es el estado de lo que nunca
  // se ejecutó, y conservaba su `closed_at`: anulado Y cerrado a la vez. El
  // registro del trabajo realizado desaparecía, y es el que se presenta en una
  // investigación de accidente.
  //
  // Esta prueba describía el defecto; ahora describe el arreglo. La de abajo
  // estaba omitida esperando la decisión, y corre.
  test("REPARADO: un permiso CERRADO ya no se puede anular", async () => {
    const p = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "TRABAJO_CALIENTE", task: "Corte de tubería",
      valid_from: "2026-07-02T07:00", valid_until: "2026-07-02T15:00",
      hot_work_guard: "Ana Gómez" }});
    await call("POST", `/sst/permits/${p.body.id}/close`, { token: ADMIN.token });
    const r = await call("POST", `/sst/permits/${p.body.id}/cancel`, { token: ADMIN.token,
      body: { reason: "Me equivoqué de permiso" } });

    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "PERMISO_CERRADO");

    const fila = db.prepare("SELECT status, closed_at FROM sst_work_permits WHERE id = ?")
                   .get(p.body.id);
    assert.equal(fila.status, "CERRADO", "sigue cerrado, no en un estado mixto");
    assert.ok(fila.closed_at, "y conserva la constancia de que el trabajo se hizo");
  });

  test("REPARADO: anular un permiso ya cerrado se bloquea", async () => {
    const p = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "TRABAJO_CALIENTE", task: "Corte 2",
      valid_from: "2026-07-03T07:00", valid_until: "2026-07-03T15:00",
      hot_work_guard: "Ana Gómez" }});
    await call("POST", `/sst/permits/${p.body.id}/close`, { token: ADMIN.token });
    const r = await call("POST", `/sst/permits/${p.body.id}/cancel`, { token: ADMIN.token,
      body: { reason: "x" } });
    // La auditoría esperaba 400. Es 409: el documento existe y la petición es
    // válida; lo que impide la acción es el ESTADO en que está, que es
    // justamente lo que significa un conflicto y no una petición mal formada.
    assert.equal(r.status, 409);
  });

  test("al menos la anulación deja rastro de quién y por qué", async () => {
    // Lo que sí está bien: el motivo es obligatorio y queda guardado, y la
    // acción entra en la bitácora de auditoría.
    const p = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "TRABAJO_CALIENTE", task: "Soldadura 3",
      valid_from: "2026-07-04T07:00", valid_until: "2026-07-04T15:00",
      hot_work_guard: "Luis" }});
    const sin = await call("POST", `/sst/permits/${p.body.id}/cancel`, { token: ADMIN.token,
      body: {} });
    assert.equal(sin.status, 400);
    assert.equal(sin.body.error, "REASON_REQUIRED");

    await call("POST", `/sst/permits/${p.body.id}/cancel`, { token: ADMIN.token,
      body: { reason: "El andamio no estaba certificado" } });
    const fila = db.prepare("SELECT cancel_reason FROM sst_work_permits WHERE id = ?")
                   .get(p.body.id);
    assert.equal(fila.cancel_reason, "El andamio no estaba certificado");
    const rastro = db.prepare(`SELECT COUNT(*) n FROM audit_log
      WHERE action = 'SST_PERMIT_CANCEL' AND entity_id = ?`).get(String(p.body.id)).n;
    assert.ok(rastro >= 1, "la anulación está en la bitácora");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3 bis. «¿QUEDA RASTRO?» — LA BITÁCORA QUE NO ESCRIBÍA NADA
// ─────────────────────────────────────────────────────────────────────────────
//
// Toda la pregunta de este archivo —si alguien corrige un dato después de
// aprobar, ¿queda rastro?— depende de que la bitácora funcione. No
// funcionaba.
//
// `routes/_helpers.js` tiene un `audit()` que escribe en
// `(action, entity, entity_id, user_id, details, ip)`. Cuatro de esas seis
// columnas no existían en `audit_log`, y `username` es NOT NULL y no se
// enviaba. La inserción fallaba en todas las llamadas y el try/catch
// silencioso —puesto a propósito, para que la bitácora no bloquee una
// operación— se lo tragaba sin un mensaje.
//
// El resultado: once módulos creían dejar rastro y no dejaban ninguno, y la
// pantalla de auditoría los mostraba vacíos sin decir por qué. Y cinco rutas
// más tenían su propia copia del mismo `audit()` con el mismo defecto.
//
// Es la forma más pura del hallazgo que se buscaba en esta pasada: el sistema
// no falla, responde 200, y no guarda lo que dice guardar.

describe("la bitácora de auditoría registra de verdad", () => {
  const actuacion = (accion) =>
    db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = ?").get(accion).n;

  test("REPARADO: la tabla tiene las columnas que los módulos escriben", () => {
    const cols = db.prepare("PRAGMA table_info(audit_log)").all().map(c => c.name);
    for (const c of ["username", "action", "entity", "entity_id", "user_id", "details", "ip"]) {
      assert.ok(cols.includes(c), `falta la columna ${c}`);
    }
  });

  test("REPARADO: abrir una operación deja línea, con quién y con qué", async () => {
    const antes = actuacion("OPERACION_ABIERTA");
    const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "IMPORTACION", clientName: "Con Rastro SAS", product: "Urea" }});
    assert.equal(op.status, 200, JSON.stringify(op.body));
    assert.equal(actuacion("OPERACION_ABIERTA"), antes + 1);

    const fila = db.prepare(`SELECT * FROM audit_log WHERE action = 'OPERACION_ABIERTA'
                               ORDER BY id DESC LIMIT 1`).get();
    assert.equal(fila.username, DIR.username, "queda QUIÉN");
    assert.equal(fila.user_id, DIR.id);
    assert.equal(fila.entity, "operations_spine");
    assert.equal(fila.entity_id, String(op.body.id), "y SOBRE QUÉ");
    assert.equal(JSON.parse(fila.details).code, op.body.operation_code);
  });

  test("REPARADO: y cada módulo que usaba el andamiaje escribe igual", async () => {
    // Una por módulo, de los que pasaron a usar el `audit()` compartido.
    const casos = [];

    const d = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
      carrier_name: "T", vehicle_plate: "APR500", origin: "A", destination: "B",
      planned_kg: 1000 }});
    assert.equal(d.status, 200, JSON.stringify(d.body));
    casos.push(["CT_DESPACHO_CREADO", d.body.id]);

    const fe = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Rastro FE SAS", currency: "COP",
      issueDate: "2026-08-01",
      lines: [{ description: "Urea", quantity: 1, unit_price: 100000 }] }});
    assert.equal(fe.status, 200, JSON.stringify(fe.body));
    casos.push(["FE_DOCUMENTO_CREADO", fe.body.id]);

    const lo = await call("POST", "/livestock/lots", { token: ADMIN.token, body: {
      species_code: "BOV_NOVILLO", head_count: 50, avg_weight_kg: 400 }});
    assert.equal(lo.status, 200, JSON.stringify(lo.body));

    const mg = await call("POST", "/management/findings", { token: ADMIN.token, body: {
      description: "Rastro de hallazgo" }});
    assert.equal(mg.status, 200, JSON.stringify(mg.body));
    casos.push(["MG_HALLAZGO_ABIERTO", mg.body.id]);

    const ag = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
      quantity_t: 25, fobUsdT: 420, incoterm: "CIF", trm: 4200 }});
    assert.equal(ag.status, 200, JSON.stringify(ag.body));
    casos.push(["AGRO_COSTEO_GUARDADO", ag.body.id]);

    for (const [accion, id] of casos) {
      const n = db.prepare(`SELECT COUNT(*) n FROM audit_log
        WHERE action = ? AND entity_id = ?`).get(accion, String(id)).n;
      assert.equal(n, 1, `${accion} no quedó en la bitácora`);
    }
  });

  test("REPARADO: el permiso de trabajo de SST, que tenía su propia copia del defecto",
    async () => {
      const p = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
        permit_type: "TRABAJO_CALIENTE", task: "Rastro de soldadura",
        valid_from: "2026-08-02T07:00", valid_until: "2026-08-02T15:00",
        hot_work_guard: "Vigía" }});
      assert.equal(p.status, 200, JSON.stringify(p.body));
      const n = db.prepare(`SELECT COUNT(*) n FROM audit_log
        WHERE action = 'SST_PERMIT_ISSUE' AND entity_id = ?`).get(String(p.body.id)).n;
      assert.equal(n, 1);
    });

  test("REPARADO: y la consulta del visor de auditoría ya los devuelve", () => {
    // La misma consulta que hace `GET /audit`: filtro por acción y orden
    // descendente. Antes devolvía cero filas de todos los módulos nuevos.
    const rows = db.prepare(`SELECT * FROM audit_log WHERE action LIKE ?
                               ORDER BY ts DESC LIMIT 500`).all("%OPERACION%");
    assert.ok(rows.some(x => x.action === "OPERACION_ABIERTA"),
      "la pantalla de auditoría no veía ninguna acción de los módulos nuevos");
    // Y traen los campos que la pantalla muestra.
    const fila = rows.find(x => x.action === "OPERACION_ABIERTA");
    for (const k of ["ts", "username", "action", "ip"]) {
      assert.ok(k in fila, `la fila no trae ${k}`);
    }
  });

  test("y la bitácora sigue sin poder bloquear una operación", async () => {
    // La garantía que NO se debe perder al repararlo: si la bitácora falla,
    // la operación continúa. Se comprueba con un `details` que no se puede
    // serializar —una referencia circular hace fallar `JSON.stringify`— sobre
    // una ruta que audita.
    const { audit } = require("../routes/_helpers");
    const circular = {};
    circular.yo = circular;
    assert.doesNotThrow(() =>
      audit({ user: { id: 1, username: "x" }, headers: {}, ip: "" },
            "PRUEBA_CIRCULAR", "nada", 1, circular));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. LA SESIÓN QUE SE CAE A MITAD DE UNA OPERACIÓN DE VARIOS PASOS
// ─────────────────────────────────────────────────────────────────────────────

describe("una operación de varios pasos interrumpida a la mitad", () => {
  test("el expediente a medias se puede retomar: nada queda bloqueado", async () => {
    // Esta es la garantía importante, y el sistema la cumple: cada paso es una
    // petición completa en su propia transacción, así que lo que se alcanzó a
    // guardar está guardado y lo que no, no. No hay un estado intermedio del
    // que no se pueda salir.
    const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "IMPORTACION", clientName: "Interrumpida SAS", product: "Urea" }});
    const evs = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND mandatory = 1 AND stage_code = 'CLIENTE_KYC'`).all(op.body.id);

    // Se aporta la primera evidencia y «se cae la sesión» a la mitad.
    await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: DIR.token,
      body: { stageCode: evs[0].stage_code, evidenceKind: evs[0].evidence_kind } });

    // Otra persona —o la misma al volver a entrar— ve exactamente qué falta.
    const prep = await call("GET", `/operations-spine/${op.body.id}/readiness/CLIENTE_KYC`,
      { token: CFO.token });
    assert.equal(prep.status, 200, JSON.stringify(prep.body));
    assert.equal(prep.body.provided, 1);
    assert.ok(prep.body.missing_mandatory.length >= 0);

    // Y el panorama lo muestra como bloqueado con el nombre de lo que falta,
    // que es lo que convierte un trabajo a medias en un trabajo retomable.
    const pan = await call("GET", "/operations-spine/overview", { token: DIR.token });
    const mia = pan.body.operations.find(o => o.id === op.body.id);
    assert.ok(mia, "la operación a medias aparece en el panorama");
    if (!prep.body.can_advance) {
      assert.equal(mia.blocked, true);
      assert.ok(mia.missing.length > 0, "y dice qué falta, por su nombre");
    }
  });

  test("la bitácora deja ver hasta dónde se llegó", async () => {
    const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "IMPORTACION", clientName: "Bitácora Parcial SAS", product: "Urea" }});
    const evs = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND mandatory = 1 AND stage_code = 'CLIENTE_KYC'`).all(op.body.id);
    for (const e of evs) {
      await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: DIR.token,
        body: { stageCode: e.stage_code, evidenceKind: e.evidence_kind } });
    }
    await call("POST", `/operations-spine/${op.body.id}/advance`, { token: DIR.token });
    const log = await call("GET", `/operations-spine/${op.body.id}/log`, { token: DIR.token });
    assert.equal(log.status, 200);
    const tipos = log.body.log.map(l => l.event_kind);
    assert.ok(tipos.includes("APERTURA"));
    assert.ok(tipos.includes("AVANCE"));
  });

  // DEFECTO 57, REPARADO. La bitácora del expediente tenía APERTURA, AVANCE y
  // CIERRE. Aportar evidencia —el acto por el que alguien se hace responsable de
  // un documento— no dejaba línea: quedaba en `operation_evidence.provided_by`,
  // que es un campo que se sobreescribe, no un histórico. En la bitácora
  // general sí quedaba; en la que mira quien retoma el expediente, no, y ésa es
  // la que se lee cuando alguien pregunta quién respondió por el certificado.
  test("REPARADO: aportar evidencia deja línea en la bitácora del expediente",
    async () => {
      const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
        operationKind: "IMPORTACION", clientName: "Con Rastro de Evidencia SAS",
        product: "Urea" }});
      const e = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
        WHERE operation_id = ? AND stage_code = 'CLIENTE_KYC' LIMIT 1`).get(op.body.id);
      const antes = db.prepare("SELECT COUNT(*) n FROM operation_log WHERE operation_id = ?")
                      .get(op.body.id).n;
      await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: DIR.token,
        body: { stageCode: e.stage_code, evidenceKind: e.evidence_kind,
                notes: "Cédula del representante" } });

      const despues = db.prepare("SELECT COUNT(*) n FROM operation_log WHERE operation_id = ?")
                        .get(op.body.id).n;
      assert.equal(despues, antes + 1);

      const linea = db.prepare(`SELECT event_kind, stage_code, detail, user_id
        FROM operation_log WHERE operation_id = ? ORDER BY id DESC LIMIT 1`).get(op.body.id);
      assert.equal(linea.event_kind, "EVIDENCIA",
        "y no EVIDENCIA_TRAS_CIERRE: este expediente está abierto");
      assert.equal(linea.stage_code, e.stage_code);
      assert.match(linea.detail, /Cédula del representante/,
        "la nota va en la línea: es lo que explica QUÉ se aportó");
      assert.ok(linea.user_id, "y con quién, que es el punto del defecto");

      // Sigue estando en la bitácora GENERAL además de en la del expediente.
      // Las dos sirven para cosas distintas y arreglar una no reemplaza la otra.
      assert.ok(db.prepare(`SELECT COUNT(*) n FROM audit_log
        WHERE action = 'EVIDENCIA_APORTADA'`).get().n >= 1);
    });

  test("la bitácora del expediente distingue evidencia de avance", async () => {
    // Si las dos clases de evento fueran la misma, la bitácora diría «pasó algo
    // en esta etapa» y no serviría para reconstruir el expediente, que es para
    // lo que existe.
    const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "IMPORTACION", clientName: "Bitácora Legible SAS",
      product: "Urea" }});
    const faltan = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND stage_code = 'CLIENTE_KYC' AND mandatory = 1`).all(op.body.id);
    for (const e of faltan) {
      await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: DIR.token,
        body: { stageCode: e.stage_code, evidenceKind: e.evidence_kind } });
    }
    await call("POST", `/operations-spine/${op.body.id}/advance`, { token: DIR.token });

    const tipos = db.prepare(`SELECT DISTINCT event_kind FROM operation_log
      WHERE operation_id = ?`).all(op.body.id).map(r => r.event_kind);
    for (const esperado of ["APERTURA", "EVIDENCIA", "AVANCE"]) {
      assert.ok(tipos.includes(esperado), `falta ${esperado} en ${tipos.join(", ")}`);
    }
  });

  test("aportar evidencia debería dejar línea en la bitácora del expediente",
    async () => {
      const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
        operationKind: "IMPORTACION", clientName: "Rastro Completo SAS", product: "Urea" }});
      const e = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
        WHERE operation_id = ? AND stage_code = 'CLIENTE_KYC' LIMIT 1`).get(op.body.id);
      const antes = db.prepare("SELECT COUNT(*) n FROM operation_log WHERE operation_id = ?")
                      .get(op.body.id).n;
      await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: DIR.token,
        body: { stageCode: e.stage_code, evidenceKind: e.evidence_kind } });
      const despues = db.prepare("SELECT COUNT(*) n FROM operation_log WHERE operation_id = ?")
                        .get(op.body.id).n;
      assert.ok(despues > antes);
    });

  test("un costeo interrumpido no deja líneas huérfanas", async () => {
    // El guardado del costeo mete la cabecera y sus renglones; los renglones
    // van dentro de una transacción. Si algo falla a mitad, no queda un
    // costeo con la mitad de sus conceptos, que es lo que haría imposible
    // auditarlo.
    const r = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
      quantity_t: 30, fobUsdT: 420, freightUsdT: 55, incoterm: "FOB",
      trm: 4200, tariffPct: 5, vatPct: 19, portCostCopT: 50000 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const lineas = db.prepare("SELECT COUNT(*) n FROM agro_costing_lines WHERE costing_id = ?")
                     .get(r.body.id).n;
    assert.ok(lineas >= 4, `el costeo guardó ${lineas} renglones`);
    const huerfanas = db.prepare(`SELECT COUNT(*) n FROM agro_costing_lines l
      LEFT JOIN agro_costings c ON c.id = l.costing_id WHERE c.id IS NULL`).get().n;
    assert.equal(huerfanas, 0);
  });

  // DEFECTO 58, REPARADO IMITANDO EL PATRÓN QUE YA ESTABA EN EL REPOSITORIO.
  //
  // Quien abre un despacho y no sigue dejaba una fila en el estado inicial, sin
  // antigüedad ni alerta, contada igual que los despachos vivos.
  //
  // La auditoría señaló el contraste: `operationSpine.overview` calcula
  // `days_open` y ORDENA POR ÉL, así que lo abandonado sube solo. No hacía falta
  // un estado nuevo ni un barrido: hacía falta que la antigüedad se viera.
  //
  // NO SE DEFINE UN UMBRAL de abandono. «Cuántos días sin moverse es abandonado»
  // depende de la ruta —un viaje Barranquilla–Bogotá no es uno de ciudad— y eso
  // es de la operación. Lo que sí se puede decir sin decidir nada es cuántos
  // días lleva quieto: con eso quien mira la lista decide.
  test("REPARADO: el listado dice cuántos días lleva quieto cada despacho",
    async () => {
      const d = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
        carrier_name: "Transportes Abandono", vehicle_plate: "APR001",
        origin: "Cartagena", destination: "Bogotá", planned_kg: 34000 }});
      assert.equal(d.status, 200, JSON.stringify(d.body));

      const l = await call("GET", "/control-tower/dispatches", { token: ADMIN.token });
      const mio = l.body.dispatches.find(x => x.id === d.body.id);
      assert.ok(mio);
      assert.equal(typeof mio.dias_sin_movimiento, "number");
      assert.equal(typeof mio.dias_abierto, "number");
      assert.equal(mio.terminado, false);
    });

  test("REPARADO: lo más quieto sube primero, como en el panorama", async () => {
    // El orden ES la alerta: no hace falta que nadie busque.
    const nuevo = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
      carrier_name: "Transportes Hoy", vehicle_plate: "APR777",
      origin: "Cartagena", destination: "Bogotá", planned_kg: 34000 }});
    const viejo = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
      carrier_name: "Transportes Viejo", vehicle_plate: "APR888",
      origin: "Cartagena", destination: "Bogotá", planned_kg: 34000 }});
    // Se le envejece a mano: el despacho se creó hace un instante.
    db.prepare(`UPDATE ct_dispatches SET created_at = '2026-01-01 08:00:00',
      updated_at = '2026-01-01 08:00:00' WHERE id = ?`).run(viejo.body.id);

    const l = await call("GET", "/control-tower/dispatches", { token: ADMIN.token });
    const activos = l.body.dispatches.filter(x => !x.terminado);
    const iViejo = activos.findIndex(x => x.id === viejo.body.id);
    const iNuevo = activos.findIndex(x => x.id === nuevo.body.id);

    assert.ok(iViejo >= 0 && iNuevo >= 0);
    assert.ok(iViejo < iNuevo,
      `el quieto desde enero tiene que ir antes que el de hoy (${iViejo} vs ${iNuevo})`);
    assert.ok(activos.find(x => x.id === viejo.body.id).dias_sin_movimiento > 200);
  });

  test("REPARADO: un despacho CERRADO no cuenta como quieto", async () => {
    // Un despacho terminado no está parado: terminó. Marcarlo como estancado
    // llenaría la lista de falsos positivos y nadie volvería a mirar la columna.
    const d = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
      carrier_name: "Transportes Cerrado", vehicle_plate: "APR999",
      origin: "Cartagena", destination: "Bogotá", planned_kg: 34000 }});
    db.prepare(`UPDATE ct_dispatches SET state = 'CERRADO',
      updated_at = '2026-01-01 08:00:00' WHERE id = ?`).run(d.body.id);

    const l = await call("GET", "/control-tower/dispatches", { token: ADMIN.token });
    const mio = l.body.dispatches.find(x => x.id === d.body.id);
    assert.equal(mio.terminado, true);
    // Y va al final, detrás de todos los activos.
    const idx = l.body.dispatches.findIndex(x => x.id === d.body.id);
    const ultimoActivo = l.body.dispatches.reduce(
      (acc, x, i) => (x.terminado ? acc : i), -1);
    assert.ok(idx > ultimoActivo, "los terminados van después de los activos");
  });

  test("REPARADO: ENTREGADO sí cuenta como quieto, y eso es deliberado", async () => {
    // Escribí la lista de estados terminales a mano primero y puse ENTREGADO.
    // Está MAL: ENTREGADO tiene transición a CUMPLIDO_REMESA, así que un
    // despacho entregado cuya remesa nunca se cumplió sí está trabado — y es
    // justo el caso que hay que ver, porque sin remesa cumplida no se le paga al
    // transportador.
    //
    // La lista se deriva ahora de la máquina de estados, lo que hace imposible
    // esa clase de error.
    const ct = require("../services/controlTower");
    assert.ok(!ct.ESTADOS_TERMINALES.has("ENTREGADO"),
      "ENTREGADO no es terminal: le falta cumplir la remesa");
    assert.ok(ct.ESTADOS_TERMINALES.has("CERRADO"));
    assert.ok(ct.ESTADOS_TERMINALES.has("ANULADO"));
  });

  test("el panorama de la columna vertebral SÍ expone la antigüedad, que es el contraste",
    async () => {
      // El mismo problema resuelto bien en otro módulo: `overview` calcula
      // `days_open` y ordena por él, así que lo abandonado sube solo.
      const r = await call("GET", "/operations-spine/overview", { token: DIR.token });
      assert.equal(r.status, 200);
      assert.ok(r.body.operations.length > 0);
      for (const o of r.body.operations) {
        assert.ok(typeof o.days_open === "number", "cada operación trae su antigüedad");
      }
      const dias = r.body.operations.map(o => o.days_open);
      assert.deepEqual(dias, [...dias].sort((a, b) => b - a),
        "y vienen ordenadas de la más vieja a la más nueva");
    });
});
