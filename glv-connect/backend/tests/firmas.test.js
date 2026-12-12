"use strict";
// Firmas: la identidad sale del usuario autenticado.
//
// EL DEFECTO QUE CIERRA
//
// `POST /sst/sign` tomaba `signer_name`, `signer_role`, `signer_document` y
// `signer_position` del CUERPO de la petición, y `user_id` era opcional en el
// servicio. Con eso cualquiera firmaba un permiso de trabajo en alturas como
// «Juan Pérez, DIRECTOR» sin ser Juan Pérez ni director. Y `signaturesOf` no
// devolvía el usuario, así que por la API una firma fabricada era
// indistinguible de una legítima.
//
// La tabla estaba bien pensada —cita la Ley 527 y el Decreto 2364: identidad,
// vínculo con el documento, detección de alteración— y la identidad era un
// campo de texto libre. Las tres garantías valían dos.
//
// LO QUE EL DUEÑO PIDIÓ, Y LO QUE RECOMENDÉ
//
// Él: «son documentos en línea, cada usuario tiene su identificador; que en la
// celda de firma aparezca dónde ingresar el identificador o autenticarse ahí
// mismo. Y que el funcionario generador pueda enviarlo al coordinador o jefe en
// turno vía ERP interna; éste abre el mensaje, que es el formato, y lo firma, y
// vuelve al funcionario firmado y autenticado. Esto debe aplicarse a todo lo
// que necesite firma de soporte o autorización en el ERP.»
//
// Yo: la identidad del firmante sale del usuario autenticado, y si alguien
// firma asistido quedan los dos nombres. Lo aprobó.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-firmas";

const db = require("../db/database");
const fm = require("../services/firmas");

describe("Firmas", () => {

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
let n = 0;
function usuario(rol, cargo = null) {
  const u = `fr_${++n}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,position)
    VALUES (?,'x',?,?,?,1,?,?)`)
    .run(u, rol, `Persona ${n}`, `${u}@t.glv`, ORG, cargo).lastInsertRowid;
  return { id, role: rol, name: `Persona ${n}` };
}
// La reautenticación la registra el SERVIDOR. La primera versión de estas
// pruebas pasaba `reauthAt` en la llamada, igual que el servicio lo recibía del
// cuerpo —y eso era el agujero: cualquiera mandaba la hora actual—. Ahora se
// registra como lo hace la ruta.
const autenticar = (u, scopeType = null, scopeId = null) =>
  fm.registrarReauth(u.id, { scopeType, scopeId });

// Un documento firmable DE VERDAD: el tipo tiene que existir y la fila también.
//
// Las columnas obligatorias se leyeron de la tabla, no se adivinaron. La
// primera versión usaba `permit_code` y la columna se llama `permit_number`:
// el mismo error de adivinar nombres que me costó tres tablas inexistentes en
// la lista blanca, dos pantallas más arriba.
let permisoSeq = 0;
function permiso() {
  return db.prepare(`INSERT INTO sst_work_permits
      (permit_number, permit_type, task, valid_from, valid_until, status, organization_id)
    VALUES (?, 'ALTURAS', 'Soldadura en andamio', '2026-01-01', '2026-12-31', 'ABIERTO', (SELECT id FROM organizations WHERE code = 'GLV'))`)
    .run(`PT-${++permisoSeq}`).lastInsertRowid;
}

let entregaSeq = 0;
function entregaEpp() {
  return db.prepare(`INSERT INTO sst_ppe_deliveries
      (delivery_code, person_name, person_document, items_json, organization_id)
    VALUES (?, 'Trabajador', '123', '[]', (SELECT id FROM organizations WHERE code = 'GLV'))`)
    .run(`EPP-${++entregaSeq}`).lastInsertRowid;
}

// ─── 1 · La identidad no se puede fabricar ──────────────────────────────────

test("el nombre del firmante se lee de la base, no del cuerpo", () => {
  // EL defecto. Se manda un nombre falso a propósito.
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const id = permiso();
  autenticar(dir);
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: id,
    cargo: "DIRECTOR", signerName: "Juan Pérez Falso",
    documentHash: "h1" }, dir);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.firmante, dir.name);

  const fila = db.prepare("SELECT signer_name, user_id FROM sig_signatures WHERE id = ?").get(r.id);
  assert.equal(fila.signer_name, dir.name, "el nombre del cuerpo no puede llegar a la firma");
  assert.equal(fila.user_id, dir.id, "y el usuario queda registrado, no es opcional");
});

test("sin usuario autenticado no se firma", () => {
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "DIRECTOR", documentHash: "h" }, null);
  assert.equal(r.error, "FIRMANTE_NO_AUTENTICADO");
});

test("el cargo se comprueba contra el cargo real y las autoridades", () => {
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  assert.equal(fm.verificarCargo(dir, "DIRECTOR").verificado, true);
  assert.equal(fm.verificarCargo(dir, "Director de Operaciones").verificado, true,
    "el cargo escrito también vale, no solo el rol");
  assert.equal(fm.verificarCargo(dir, "GERENTE GENERAL").verificado, false);
});

test("una autoridad de TEMIS vale como cargo para firmar", () => {
  // Es el modelo que el dueño pidió: «autorizado para emitir certificado» es
  // una calidad en la que se firma, aunque el cargo se llame de otra forma.
  const u = usuario("AGENTE");
  // La autoridad se llama `EMISOR_CERTIFICADO`. Escribí "EMITE_CERTIFICADO" y
  // la clave externa lo rechazó: es el tercer nombre que adiviné mal en esta
  // pieza, después de tres tablas inexistentes en la lista blanca y de
  // `permit_code` por `permit_number`. El patrón es mío: asumo nombres en lugar
  // de leerlos, y lo que me salva es que el esquema tiene claves externas y
  // que las pruebas corren.
  db.prepare(`INSERT INTO user_authorities (user_id, authority_code, scope, active)
              VALUES (?,?,?,1)`).run(u.id, "EMISOR_CERTIFICADO", "sst");
  const v = fm.verificarCargo(u, "EMISOR_CERTIFICADO");
  assert.equal(v.verificado, true, JSON.stringify(v));
});

test("firmar con un cargo ajeno se permite pero queda MARCADO", () => {
  // No se bloquea porque hay casos legítimos —un contratista que firma como
  // contratista, un testigo— y rechazarlos convertiría la verificación en un
  // estorbo que alguien desactivaría. Lo que importa es que quede dicho.
  const ag = usuario("AGENTE");
  autenticar(ag);
  const r = fm.firmar({ entityType: "sst_ppe_delivery",
    entityId: entregaEpp(),
    cargo: "DIRECTOR", documentHash: "h" }, ag);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.cargo_verificado, false);
  assert.match(r.aviso, /SIN verificar/);
  assert.equal(db.prepare("SELECT role_verified FROM sig_signatures WHERE id = ?")
    .get(r.id).role_verified, 0);
});

test("un documento que lo exige NO acepta un cargo sin verificar", () => {
  // En un permiso de alturas la firma es lo único que separa a alguien de
  // subirse a un andamio. Ahí marcar no alcanza.
  const ag = usuario("AGENTE");
  autenticar(ag);
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "DIRECTOR", documentHash: "h",
    exigirCargoVerificado: true }, ag);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CARGO_NO_VERIFICADO");
  assert.ok(r.sus_cargos.includes("AGENTE"),
    "el error debe decir qué cargos SÍ tiene, o no se puede corregir");
});

// ─── 2 · Volver a autenticarse ──────────────────────────────────────────────

test("firmar exige volver a autenticarse", () => {
  // Es lo que distingue una firma de un clic: una sesión abierta en un
  // computador de patio la usa cualquiera que pase.
  const dir = usuario("DIRECTOR");
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "DIRECTOR", documentHash: "h" }, dir);
  assert.equal(r.error, "REAUTENTICACION_REQUERIDA");
});

test("una reautenticación vieja no sirve", () => {
  const dir = usuario("DIRECTOR");
  autenticar(dir);
  // Se envejece la fila del SERVIDOR, no un campo del cuerpo: así se prueba el
  // mecanismo real y no una afirmación del cliente.
  db.prepare("UPDATE sig_reauth SET at = ? WHERE user_id = ?")
    .run(new Date(Date.now() - 10 * 60 * 1000).toISOString(), dir.id);

  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "DIRECTOR", documentHash: "h" }, dir);
  assert.equal(r.error, "REAUTENTICACION_REQUERIDA");
  assert.equal(r.vigencia_minutos, 5);
});

test("ni una del futuro", () => {
  // Un reloj adelantado no compra vigencia. Hoy la hora la pone el servidor,
  // así que esto solo pasaría con un reloj de servidor movido hacia atrás,
  // pero la guarda se conserva: una vigencia que acepta el futuro acepta
  // cualquier cosa.
  const dir = usuario("DIRECTOR");
  autenticar(dir);
  db.prepare("UPDATE sig_reauth SET at = ? WHERE user_id = ?")
    .run(new Date(Date.now() + 60 * 60 * 1000).toISOString(), dir.id);

  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "DIRECTOR", documentHash: "h" }, dir);
  assert.equal(r.error, "REAUTENTICACION_REQUERIDA");
});

test("el cliente NO puede afirmar su propia reautenticación", () => {
  // El agujero que tenía mi primera versión: `reauthAt` llegaba en el cuerpo y
  // cualquiera mandaba la hora actual. La guarda existía y no guardaba nada.
  //
  // Lo encontré al ir a escribir la ruta: cuando tuve que decidir de dónde
  // salía ese campo, se vio que no salía de ninguna parte.
  const dir = usuario("DIRECTOR");
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "DIRECTOR", documentHash: "h",
    reauthAt: new Date().toISOString() }, dir);
  assert.equal(r.error, "REAUTENTICACION_REQUERIDA",
    "mandar la hora en el cuerpo no puede valer como haber escrito la contraseña");
});

test("una confirmación dada para OTRO documento no autoriza este", () => {
  // Sin alcance, escribir la contraseña para firmar un recibo de caja serviría
  // para firmar un permiso de alturas en los cinco minutos siguientes. La
  // persona autorizó una cosa, no cualquiera.
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const a = permiso();
  const b = permiso();
  autenticar(dir, "sst_work_permit", a);

  assert.equal(fm.firmar({ entityType: "sst_work_permit", entityId: b,
    cargo: "DIRECTOR", documentHash: "h" }, dir).error, "REAUTENTICACION_REQUERIDA");

  assert.equal(fm.firmar({ entityType: "sst_work_permit", entityId: a,
    cargo: "DIRECTOR", documentHash: "h" }, dir).ok, true, "para el suyo sí");
});

// ─── 3 · Firma asistida: los dos nombres ────────────────────────────────────

test("una firma asistida guarda los DOS nombres", () => {
  // El caso real: el soldador no tiene el teléfono en la mano y el supervisor
  // opera el dispositivo mientras él firma.
  //
  // Si solo quedara el del firmante, una asistida sería indistinguible de una
  // suplantación. Si solo quedara el del operador, el documento no diría de
  // quién es la firma.
  const supervisor = usuario("JEFE_OPERACION_TIERRA", "Supervisor de Patio");
  const soldador = usuario("AGENTE");
  autenticar(supervisor);
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "Supervisor de Patio", documentHash: "h", method: "ASISTIDA",
    onBehalfOfUserId: soldador.id }, supervisor);
  assert.equal(r.ok, true, JSON.stringify(r));

  const f = db.prepare(`SELECT signer_name, on_behalf_of_name, on_behalf_of_user_id, method
                        FROM sig_signatures WHERE id = ?`).get(r.id);
  assert.equal(f.signer_name, supervisor.name, "quién operó");
  assert.equal(f.on_behalf_of_name, soldador.name, "de quién es la firma");
  assert.equal(f.method, "ASISTIDA");
});

// GOS-158 · Estas dos miden la MECÁNICA de la firma asistida, y usaban un
// permiso de alturas con `cargo: "X"`. Al mudar la disciplina de cargo
// verificado al servicio —antes solo la aplicaba la ruta que no tiene
// pantalla—, la guarda del cargo salta primero y las dos quedaban midiendo esa
// guarda en vez de lo que dicen medir.
//
// Van con una entrega de dotación, que es un tipo sin disciplina de cargo: así
// lo único que puede fallar es lo que la prueba afirma. Cambiar el documento
// de la prueba es lo correcto; aflojar la guarda para que la prueba pase sería
// quitarle la regla al permiso de alturas para no tocar dos líneas de prueba.
test("una asistida sin decir a nombre de quién se rechaza", () => {
  const sup = usuario("JEFE_OPERACION_TIERRA");
  autenticar(sup);
  const r = fm.firmar({ entityType: "sst_ppe_delivery", entityId: entregaEpp(),
    cargo: "X", documentHash: "h", method: "ASISTIDA" }, sup);
  assert.equal(r.error, "FALTA_A_NOMBRE_DE");
});

test("una asistida a nombre propio se rechaza", () => {
  // No significa nada: si firma usted, el método es EN_LINEA. Permitirlo
  // dejaría una firma que dice ser asistida por sí misma.
  const u = usuario("AGENTE");
  autenticar(u);
  const r = fm.firmar({ entityType: "sst_ppe_delivery", entityId: entregaEpp(),
    cargo: "X", documentHash: "h", method: "ASISTIDA",
    onBehalfOfUserId: u.id }, u);
  assert.equal(r.error, "ASISTIDA_A_SI_MISMO");
});

test("en un permiso de alturas la guarda del cargo salta ANTES que todo lo demás",
     () => {
  // Fija el orden a propósito, que es lo que las dos pruebas de arriba
  // destaparon al quedar rojas: en un permiso de alturas no se llega a discutir
  // el método de firma si el cargo no está verificado.
  //
  // Y DEJA NOMBRADA UNA PREGUNTA QUE NO VOY A DECIDIR: en una firma ASISTIDA
  // de un permiso de alturas, el cargo que hoy se verifica es el DE QUIEN OPERA
  // EL DISPOSITIVO, no el de quien firma. El caso real es el supervisor
  // sosteniendo el teléfono mientras firma el soldador, y lo que la norma pide
  // calificado es al soldador. Hoy el sistema exige al supervisor, que es lo
  // que hacía antes por la otra ruta, así que no cambio la conducta: queda en
  // `docs/PREGUNTAS_ABIERTAS.md` para que la decida el dueño.
  const sup = usuario("JEFE_OPERACION_TIERRA");
  const soldador = usuario("AGENTE");
  autenticar(sup);
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "SUPERVISOR DE ALTURAS", documentHash: "h", method: "ASISTIDA",
    onBehalfOfUserId: soldador.id }, sup);
  assert.equal(r.error, "CARGO_NO_VERIFICADO", JSON.stringify(r));
});

// ─── 4 · No se firma lo que no existe ───────────────────────────────────────

test("un tipo de documento que no es firmable se rechaza", () => {
  // Antes `entity_type` era texto libre: se podía firmar "lo_que_sea" con id
  // 999 y quedaba un registro que no apunta a nada. Era la primera
  // recomendación de la auditoría de identidad y estaba abierta.
  const dir = usuario("DIRECTOR");
  const r = fm.firmar({ entityType: "lo_que_sea", entityId: 999,
    cargo: "DIRECTOR", documentHash: "h" }, dir);
  assert.equal(r.error, "TIPO_NO_FIRMABLE");
  assert.ok(r.valid.includes("sst_work_permit"), "el error dice cuáles sí");
});

test("un documento inexistente tampoco se firma", () => {
  const dir = usuario("DIRECTOR");
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: 999999,
    cargo: "DIRECTOR", documentHash: "h" }, dir);
  assert.equal(r.error, "DOCUMENTO_NO_EXISTE");
});

test("toda tabla de la lista blanca existe de verdad", () => {
  // La primera versión de la lista tenía tres tablas que no existen, porque
  // adiviné sus nombres en lugar de mirarlos. Firmar uno de esos tipos habría
  // reventado con un error de SQL en el momento de firmar, en el patio, con el
  // andamio ya armado.
  const faltan = Object.entries(fm.FIRMABLES)
    .filter(([, tabla]) => !db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(tabla))
    .map(([tipo, tabla]) => `${tipo} -> ${tabla}`);
  assert.deepEqual(faltan, []);
});

// ─── 5 · El resumen detecta alteración ──────────────────────────────────────

test("el resumen no depende del orden de las claves", () => {
  // `JSON.stringify` respeta el orden de inserción: el mismo documento leído
  // por dos consultas con las columnas en otro orden daría dos resúmenes
  // distintos y TODA firma se vería alterada.
  assert.equal(fm.resumenDe({ a: 1, b: 2 }), fm.resumenDe({ b: 2, a: 1 }));
  assert.equal(fm.resumenDe({ x: { p: 1, q: 2 } }), fm.resumenDe({ x: { q: 2, p: 1 } }));
});

test("editar el documento después de firmarlo se detecta", () => {
  // Es para lo que existe el resumen, y hasta ahora nada lo usaba: guardar el
  // hash sin compararlo nunca es guardar por guardar.
  const dir = usuario("DIRECTOR");
  const id = permiso();
  const doc = { permiso: "ALT-1", altura_m: 12 };
  autenticar(dir);
  fm.firmar({ entityType: "sst_work_permit", entityId: id, cargo: "DIRECTOR",
    documentHash: fm.resumenDe(doc) }, dir);

  assert.equal(fm.verificarIntegridad("sst_work_permit", id, doc).alterado, false);

  const cambiado = { ...doc, altura_m: 25 };
  const v = fm.verificarIntegridad("sst_work_permit", id, cambiado);
  assert.equal(v.alterado, true);
  assert.equal(v.desajustadas.length, 1);
  assert.match(v.detail, /cambió después de firmarse/);
});

test("sin resumen no se firma", () => {
  const dir = usuario("DIRECTOR");
  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso(),
    cargo: "DIRECTOR" }, dir);
  assert.equal(r.error, "RESUMEN_REQUERIDO");
});

// ─── 6 · Anular, no borrar ──────────────────────────────────────────────────

test("una firma se anula con motivo y queda", () => {
  // Borrarla deja un documento con un hueco que nadie puede explicar. En una
  // investigación, la ausencia de una firma y su anulación son cosas distintas.
  const dir = usuario("DIRECTOR");
  const id = permiso();
  autenticar(dir);
  const f = fm.firmar({ entityType: "sst_work_permit", entityId: id,
    cargo: "DIRECTOR", documentHash: "h" }, dir);

  assert.equal(fm.anular({ signatureId: f.id }, dir).error, "MOTIVO_REQUERIDO");
  assert.equal(fm.anular({ signatureId: f.id, reason: "Permiso cancelado" }, dir).ok, true);
  assert.equal(fm.anular({ signatureId: f.id, reason: "otra vez" }, dir).error, "YA_ANULADA");

  assert.equal(fm.firmasDe("sst_work_permit", id).length, 1, "sigue ahí");
  assert.equal(fm.firmasDe("sst_work_permit", id, { incluirAnuladas: false }).length, 0,
    "pero no cuenta como vigente");
});

test("una firma anulada no sostiene la integridad del documento", () => {
  const dir = usuario("DIRECTOR");
  const id = permiso();
  const doc = { a: 1 };
  autenticar(dir);
  const f = fm.firmar({ entityType: "sst_work_permit", entityId: id, cargo: "DIRECTOR",
    documentHash: fm.resumenDe(doc) }, dir);
  fm.anular({ signatureId: f.id, reason: "Anulada" }, dir);

  const v = fm.verificarIntegridad("sst_work_permit", id, doc);
  assert.equal(v.firmas, 0, "una firma anulada no cuenta como firma del documento");
});


// ─── GOS-149 · LA PREGUNTA QUE NO SE PODÍA HACER ────────────────────────────
//
// `verificarIntegridad` recibía el documento de QUIEN PREGUNTA. Para una
// pantalla que lo tiene a la vista eso es correcto. Pero la pregunta de una
// auditoría es otra —«¿el documento GUARDADO sigue correspondiendo a su
// firma?»— y no se podía hacer: quien entrega el documento decide la
// respuesta, porque basta mandar el contenido que coincide con la firma.

test("GOS-149: sin documento, la integridad se verifica contra LA BASE", () => {
  const id = permiso();
  const doc = fm.resumenDeDocumento("sst_work_permit", id);
  assert.equal(doc.ok, true, JSON.stringify(doc));
  // Se firma el resumen de LA FILA, que es lo que el sistema hace de verdad.
  const dir = usuario("DIRECTOR");
  autenticar(dir);
  fm.firmar({ entityType: "sst_work_permit", entityId: id, cargo: "DIRECTOR",
    documentHash: doc.hash }, dir);

  // Sin segundo argumento: lo lee de la base.
  const v = fm.verificarIntegridad("sst_work_permit", id);
  assert.equal(v.fuente, "BASE_DE_DATOS",
    "la respuesta tiene que decir contra qué se comparó");
  assert.equal(v.alterado, false);
  assert.equal(v.firmas, 1);
});

test("GOS-149: si la fila CAMBIA en la base, se detecta sin que nadie entregue nada", () => {
  // Es la mitad que de verdad importa: el documento se altera en la base —por
  // SQL, por una corrección a mano, por un endpoint futuro— y la verificación
  // lo dice sin depender de lo que mande quien pregunta.
  const id = permiso();
  const dir = usuario("DIRECTOR");
  autenticar(dir);
  fm.firmar({ entityType: "sst_work_permit", entityId: id, cargo: "DIRECTOR",
    documentHash: fm.resumenDeDocumento("sst_work_permit", id).hash }, dir);

  db.prepare("UPDATE sst_work_permits SET task = ? WHERE id = ?")
    .run("OTRO trabajo, cambiado después de firmar", id);

  const v = fm.verificarIntegridad("sst_work_permit", id);
  assert.equal(v.alterado, true, "el cambio en la base no se detectó");
  assert.equal(v.fuente, "BASE_DE_DATOS");
  assert.match(v.detail, /contra lo GUARDADO/,
    "y el detalle tiene que decir que se comparó contra lo guardado");
  assert.equal(v.desajustadas.length, 1);
  assert.ok(v.desajustadas[0].firmante, "con el nombre de quien firmó");
});

test("GOS-149: con documento entregado, la respuesta ADVIERTE de dónde salió", () => {
  // La conducta anterior se conserva —la pantalla la necesita— pero deja de ser
  // indistinguible de la verificación contra la base.
  const id = permiso();
  const dir = usuario("DIRECTOR");
  autenticar(dir);
  fm.firmar({ entityType: "sst_work_permit", entityId: id, cargo: "DIRECTOR",
    documentHash: fm.resumenDeDocumento("sst_work_permit", id).hash }, dir);

  const v = fm.verificarIntegridad("sst_work_permit", id, { inventado: true });
  assert.equal(v.fuente, "RECIBIDO");
  assert.equal(v.alterado, true, "un documento inventado no coincide con la firma");
  assert.match(v.detail, /entregó quien/,
    "tiene que advertir que NO se comparó contra lo guardado: si no, «alterado» " +
    "y «me mandaron otra cosa» se ven igual");
});

test("GOS-149: un documento que no existe NO responde «intacto»", () => {
  const v = fm.verificarIntegridad("sst_work_permit", 999999);
  assert.equal(v.ok, false, "decir «intacto» de algo que no está es la peor respuesta");
  assert.equal(v.error, "DOCUMENTO_NO_EXISTE");
});

test("GOS-149: un tipo no firmable se rechaza en vez de dar por bueno", () => {
  const v = fm.verificarIntegridad("tabla_inventada", 1);
  assert.equal(v.ok, false);
  assert.equal(v.error, "TIPO_NO_FIRMABLE");
});

// GOS-149 · Las pruebas de arriba van DENTRO del `describe`: sus ayudantes
// —`permiso()`, `usuario()`, `autenticar()`— están declarados ahí adentro.
// Las pegué al final del archivo y fallaron con «permiso is not defined»:
// quedaron fuera del alcance, no fuera de la lógica.
});
