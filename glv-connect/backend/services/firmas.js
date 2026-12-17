"use strict";
// GOS-38 · Firmas: la identidad sale del usuario autenticado.
//
// EL DEFECTO QUE CIERRA
//
// `signDocument` de occupationalSafety recibía `signerName` y `signerRole` del
// CUERPO de la petición, y `user_id` era opcional. Con eso cualquiera firmaba
// un permiso de trabajo en alturas como «Juan Pérez, DIRECTOR» sin ser Juan
// Pérez ni director.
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
//
// LAS CUATRO REGLAS QUE ESTO HACE CUMPLIR
//
//   1. El nombre y el documento del firmante se LEEN de la base por su id de
//      usuario. No se aceptan del cliente ni para mostrarlos.
//   2. El cargo con el que firma se COMPRUEBA contra su cargo real y sus
//      autoridades. Si no concuerda, se puede firmar igual —hay casos
//      legítimos— pero queda marcado como no verificado, que es distinto.
//   3. Firmar exige volver a autenticarse. Es lo que distingue una firma de un
//      clic: una sesión abierta en un computador de patio la usa cualquiera
//      que pase.
//   4. Una firma no se borra. Se anula con motivo y queda.

const crypto = require("crypto");
const db = require("../db/database");
const cifras = require("../utils/cifras");
const fecha = require("../utils/fechaLocal");
const au = require("./authority");
// GOS-157 · La frontera entre empresas del grupo. Este archivo no la conocía.
const tenant = require("./tenantScope");
// GOS-452 · La forma NO-middleware de preguntar por una facultad. Hace falta
// acá y no en la ruta porque la decisión depende de DE QUIÉN es la firma, y eso
// solo se sabe después de leerla: partir la regla entre ruta y servicio es como
// una regla termina escrita dos veces y arreglada una sola.
const { canByEither } = require("./permissionAccess");

// Cuánto vale una reautenticación antes de tener que repetirla. Cinco minutos:
// suficiente para firmar varios formatos de una misma visita, y poco para que
// alguien se levante del puesto y otro siga firmando.
const REAUTH_VIGENCIA_MS = 5 * 60 * 1000;

const METODOS = ["EN_LINEA", "TRAZO_TABLET", "ASISTIDA", "DELEGADA"];

// ─── Qué se puede firmar ────────────────────────────────────────────────────
//
// Antes `entity_type` era texto libre: se podía firmar "lo_que_sea" con id 999
// y quedaba un registro de firma que no apunta a nada. Un documento firmado que
// no existe no es un hueco inocente: en un listado de firmas aparece como una
// más, y nadie va a ir a comprobar que la entidad exista.
//
// Era la primera de las tres recomendaciones de la auditoría de identidad, y
// estaba abierta.
//
// La lista blanca es explícita y no derivada del esquema a propósito: que una
// tabla exista no significa que sus filas se firmen. Agregar un tipo nuevo es
// una línea, y tener que escribirla obliga a pensar si de verdad se firma.
const FIRMABLES = {
  sst_work_permit:   "sst_work_permits",
  sst_ppe_delivery:  "sst_ppe_deliveries",
  sst_incident:      "sst_incidents",
  sst_inspection:    "sst_inspections",
  sst_medical_exam:  "sst_medical_exams",
  sst_self_assessment: "sst_self_assessments",
  // GOS-39 · El soporte de una compra de ganado necesita firma de quien la
  // hizo: es el documento con el que se defiende una deducción, y una compra en
  // campo la hace una persona que debe responder por ella.
  dsc_document: "dsc_documents",
  // GOS-42 · Los soportes de CLÍO. Catorce plantillas declaran
  // `requires_signature = 1` —acta de recibo, acta de descargue, remesa
  // terrestre, planilla de despacho, tiquete de báscula, pase de salida— y
  // NINGUNA se podía firmar: el tipo no estaba en esta lista.
  //
  // Era un hueco silencioso de los peores: la plantilla afirmaba que el
  // documento necesita firma, el documento se emitía sin ella, y nada decía que
  // faltaba. Un acta de recibo sin firma no prueba que el cliente recibió
  // conforme, que es lo único para lo que existe.
  doc_issuance: "doc_issuances",
  // Y los movimientos de dinero: un comprobante de egreso es el papel con el
  // que se defiende una salida de caja.
  cj_document: "cj_documents",
};

// A qué módulo pertenece cada tipo firmable.
//
// Hace falta porque leer un documento para firmarlo tiene que pedir el mismo
// permiso que leerlo en su propio módulo. Sin este mapa, `/firmas` sería una
// puerta lateral para leer documentos de SST sin tener SST asignado: el
// módulo cuida sus rutas y la pantalla de firmas las dejaría de lado.
//
// Explícito y no derivado del prefijo del tipo, por lo mismo que la lista
// blanca: `sst_` acierta hoy con los seis, y el día que entre un tipo cuyo
// prefijo no sea el módulo, derivarlo habría acertado por casualidad hasta
// dejar de acertar en silencio.
const MODULO_DE = {
  sst_work_permit: "sst",   sst_ppe_delivery: "sst",
  sst_incident: "sst",      sst_inspection: "sst",
  sst_medical_exam: "sst",  sst_self_assessment: "sst",
  dsc_document: "purchase-support",
  doc_issuance: "doc-support",
  cj_document: "cash-documents",
};

// Los nombres de tabla se comprueban AL ARRANCAR, no al firmar.
//
// La primera versión de esta lista tenía tres tablas que no existen
// —`sst_findings`, `sst_trainings`, `sst_committee_minutes`— porque adiviné sus
// nombres en lugar de mirarlos. Con eso, firmar uno de esos tipos habría
// reventado con un error de SQL en el momento de firmar, en el patio, con el
// andamio ya armado.
//
// Comprobarlo al cargar el módulo convierte un error de producción en un error
// de arranque, que es el único momento en que un error de programación no le
// cuesta el día a nadie. Avisa en lugar de lanzar porque una tabla que todavía
// no existe —un módulo que se va a agregar— no debe impedir que el sistema
// arranque; lo que no puede es descubrirse al firmar.
{
  const faltan = Object.entries(FIRMABLES)
    .filter(([, tabla]) =>
      !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(tabla))
    .map(([tipo, tabla]) => `${tipo} -> ${tabla}`);
  if (faltan.length) {
    console.error("[firmas] tipos firmables cuya tabla NO existe; firmarlos va a " +
      `fallar en el momento de firmar:\n  ${faltan.join("\n  ")}`);
  }

  // Y que cada tipo diga a qué módulo pertenece. Un tipo sin módulo no se
  // podría leer desde la pantalla de firmas: la comprobación de permiso no
  // sabría contra qué preguntar. Esto se descubre al agregar el tipo, que es
  // cuando está delante quien puede arreglarlo, y no cuando alguien abre la
  // bandeja.
  const sinModulo = Object.keys(FIRMABLES).filter(t => !MODULO_DE[t]);
  if (sinModulo.length) {
    console.error("[firmas] tipos firmables sin módulo declarado en MODULO_DE; " +
      `leerlos desde la bandeja va a fallar: ${sinModulo.join(", ")}`);
  }
}

// ─── GOS-157 · Un documento de otra empresa no es firmable ──────────────────
//
// Las dos consultas de este archivo que llevan el nombre de la tabla en una
// variable buscaban `WHERE id = ?` y nada más, y un `grep` de «organization»
// sobre este archivo daba CERO: el servicio de firma electrónica no sabía que
// el grupo tiene tres empresas. Con el id —que en `POST /sst/sign` llega del
// CUERPO— alguien de una empresa firmaba el documento de otra.
//
// En un permiso de alturas la firma es lo único que separa a una persona de
// subirse a un andamio. La tabla cita la Ley 527 y el Decreto 2364, y el
// vínculo con el documento incluye que el documento sea de su empresa.
//
// LAS NUEVE TABLAS DE `FIRMABLES` TIENEN LA COLUMNA. Lo comprobé con
// `PRAGMA table_info` una por una antes de escribir esto, en vez de suponerlo:
// si alguna no la tuviera, el filtro reventaría con «no such column» y el
// arreglo se habría llevado por delante su firma.
//
// SIN ACTOR NO SE ACOTA, y es la convención del sistema fijada en GOS-153:
// LEER sin actor devuelve la verdad —el motor se llama a sí mismo, y devolver
// vacío convertiría un defecto de llamada en datos desaparecidos—. Lo que
// falla cerrado es FIRMAR, que exige usuario autenticado desde antes de llegar
// acá.
// Se llama `filtroDeFirma` y no `alcanceDeFirma` por la convención del
// repositorio: el nombre del constructor es lo que muestra, junto a la
// consulta, de dónde salió el fragmento. La detectora de fugas busca
// `filtro\w*(` por eso mismo. Renombrar la función es ajustarse a la
// convención; ensanchar la detectora para que acepte otro nombre sería
// convertirla en un sello de goma.
function filtroDeFirma(actor) {
  if (!actor) return { sql: "1=1", params: [] };
  const f = tenant.filterFor(actor, {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}

// ─── GOS-158 · La disciplina de cargo verificado es del TIPO, no de la ruta ──
//
// Estaba en `POST /sst/sign` —`b.entity_type === "sst_work_permit"`— y la otra
// ruta que firma, `POST /firmas/firmar`, la recibía del CUERPO con omisión
// FALSA. Las dos llaman a esta función, así que había dos reglas para la misma
// acción, y la que SÍ exigía el cargo verificado era la que NO tiene pantalla:
// en la práctica la guarda de GOS-38 no se aplicaba nunca.
//
// Acá vale para quien entre por donde entre. El indicador del cuerpo se
// conserva y solo puede APRETAR: una pantalla puede pedir más rigor del que el
// tipo exige, y ninguna puede pedir menos. Un indicador que afloja una regla
// es la regla que no existe.
//
// El motivo por tipo: en un permiso de alturas la firma es lo único que separa
// a una persona de subirse a un andamio. Los demás formatos admiten un cargo
// que el sistema no conoce —un contratista que firma como contratista, un
// testigo— y ahí queda MARCADO como no verificado en lugar de bloquear.
const EXIGE_CARGO_VERIFICADO = new Set(["sst_work_permit"]);

// Lo que hay que hacerle al documento cuando queda firmado. `/sst/sign` ponía
// `signed = 1` en la entrega de dotación y `/firmas/firmar` no, así que una
// entrega firmada por la pantalla real se quedaba diciendo que nadie la firmó.
// Va acotado por organización porque el id llega del cuerpo de la petición.
const MARCA_DE_FIRMADO = { sst_ppe_delivery: "sst_ppe_deliveries" };

function marcarFirmado(entityType, entityId, actor = null) {
  const tabla = MARCA_DE_FIRMADO[entityType];
  if (!tabla) return;
  const a = filtroDeFirma(actor);
  db.prepare(`UPDATE ${tabla} SET signed = 1 WHERE id = ? AND ${a.sql}`)
    .run(entityId, ...a.params);
}

function entidadExiste(entityType, entityId, actor = null) {
  const tabla = FIRMABLES[entityType];
  if (!tabla) return { ok: false, error: "TIPO_NO_FIRMABLE", valid: Object.keys(FIRMABLES) };
  // El nombre de tabla sale de la lista blanca de arriba, nunca del cliente.
  const a = filtroDeFirma(actor);
  const existe = db.prepare(`SELECT 1 FROM ${tabla} WHERE id = ? AND ${a.sql}`)
    .get(entityId, ...a.params);
  // DOCUMENTO_NO_EXISTE y no un error propio: un error distinto para «existe
  // pero es de otra empresa» confirmaría que ese id existe, y eso ya es
  // información que no le toca.
  if (!existe) return { ok: false, error: "DOCUMENTO_NO_EXISTE", entityType, entityId };
  return { ok: true };
}

// ─── El resumen del documento ───────────────────────────────────────────────
//
// Sin esto una firma no detecta alteración: se firma, se edita el documento, y
// la firma sigue ahí pareciendo válida sobre un contenido distinto.
//
// Las claves se ordenan antes de serializar porque `JSON.stringify` respeta el
// orden de inserción: el mismo documento leído por dos consultas con las
// columnas en otro orden daría dos resúmenes distintos y toda firma se vería
// alterada.
function resumenDe(objeto) {
  const ordenado = (v) => {
    if (Array.isArray(v)) return v.map(ordenado);
    if (v && typeof v === "object") {
      return Object.keys(v).sort().reduce((acc, k) => {
        acc[k] = ordenado(v[k]);
        return acc;
      }, {});
    }
    return v;
  };
  return crypto.createHash("sha256")
    .update(JSON.stringify(ordenado(objeto)))
    .digest("hex");
}

// ─── El resumen lo calcula el SERVIDOR, no el navegador ─────────────────────
//
// POR QUÉ ESTO EXISTE
//
// La pantalla de firmas necesita el resumen para firmar. La salida obvia era
// que el navegador lo calculara sobre el documento que ya tiene en pantalla, y
// es la salida equivocada por dos razones distintas:
//
//   1. NO DARÍA EL MISMO NÚMERO. `resumenDe` ordena las claves y serializa con
//      `JSON.stringify` de Node. Un objeto armado en React desde un formulario
//      —con campos que el formulario muestra y la fila no tiene, números que
//      viajaron como texto, fechas que el navegador reformateó— produce otro
//      resumen. Entonces `verificarIntegridad` diría que TODO documento está
//      alterado, y una alarma que suena siempre se apaga.
//   2. NO PROBARÍA NADA. Un resumen que el cliente calcula es un resumen del
//      objeto que el cliente quiso resumir. La firma tiene que quedar atada a
//      lo que está GUARDADO, que es lo que un juez va a leer dentro de dos años.
//
// Así que el servidor lee la fila y la resume. El navegador pide el resumen y
// lo devuelve al firmar; si la fila cambió entremedio, el resumen no coincide
// y la firma se rechaza, que es justo lo que se quiere.
function documentoDe(entityType, entityId, actor = null) {
  const tabla = FIRMABLES[entityType];
  if (!tabla) return { ok: false, error: "TIPO_NO_FIRMABLE", valid: Object.keys(FIRMABLES) };
  // El nombre de tabla sale de la lista blanca, nunca del cliente.
  // GOS-157 · Acotada: devuelve `SELECT *`, así que sin el filtro el resumen de
  // integridad se calculaba sobre la fila completa de la otra empresa, y quien
  // llama recibía la fila.
  const a = filtroDeFirma(actor);
  const fila = db.prepare(`SELECT * FROM ${tabla} WHERE id = ? AND ${a.sql}`)
    .get(entityId, ...a.params);
  if (!fila) return { ok: false, error: "DOCUMENTO_NO_EXISTE", entityType, entityId };
  return { ok: true, documento: fila, tabla };
}

// El resumen de un documento guardado, más el documento. Quien llama decide si
// entrega el contenido o solo el resumen: el resumen no revela nada y el
// contenido sí.
function resumenDeDocumento(entityType, entityId, actor = null) {
  const d = documentoDe(entityType, entityId, actor);
  if (!d.ok) return d;
  return { ok: true, hash: resumenDe(d.documento), documento: d.documento,
           modulo: MODULO_DE[entityType] || null };
}

// ─── La reautenticación: la registra el servidor, no la afirma el cliente ───
//
// EL AGUJERO QUE ESTO CIERRA, Y ERA MÍO
//
// La primera versión de `firmar` recibía `reauthAt` del CUERPO de la petición.
// Cualquiera mandaba la hora actual y se saltaba la reautenticación entera: la
// guarda existía y no guardaba nada.
//
// Es exactamente el defecto que este módulo vino a cerrar —confiarle al cliente
// un dato que debe PROBAR algo— un nivel más arriba. Arreglé el nombre del
// firmante y dejé que el cliente afirmara haber escrito su contraseña.
//
// Lo encontré al ir a escribir la ruta: cuando tuve que decidir de dónde salía
// ese campo, se vio que no salía de ninguna parte.
//
// POR QUÉ LA REAUTENTICACIÓN SE ATA A UN DOCUMENTO
//
// Sin alcance, escribir la contraseña para firmar un recibo de caja serviría
// para firmar un permiso de alturas en los cinco minutos siguientes. La persona
// autorizó una cosa, no cualquiera. Con alcance, cada firma pide su
// confirmación.
function registrarReauth(userId, { ip = null, scopeType = null, scopeId = null } = {}) {
  db.prepare(`INSERT INTO sig_reauth (user_id, at, ip, scope_type, scope_id)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      at = excluded.at, ip = excluded.ip,
      scope_type = excluded.scope_type, scope_id = excluded.scope_id`)
    .run(userId, new Date().toISOString(), ip, scopeType, scopeId);
  return { ok: true, vigencia_minutos: REAUTH_VIGENCIA_MS / 60000 };
}

// Devuelve la reautenticación vigente de alguien PARA ESE DOCUMENTO, o null.
function reauthVigente(userId, entityType, entityId) {
  const f = db.prepare("SELECT * FROM sig_reauth WHERE user_id = ?").get(userId);
  if (!f) return null;

  const edad = Date.now() - Date.parse(f.at);
  if (!Number.isFinite(edad) || edad < 0 || edad > REAUTH_VIGENCIA_MS) return null;

  // Si se autenticó para un documento concreto, solo vale para ése. Si se
  // autenticó sin alcance —el caso de una pantalla que firma varios a la vez—
  // vale para los que siga firmando dentro de la vigencia.
  if (f.scope_type != null) {
    if (String(f.scope_type) !== String(entityType)) return null;
    if (f.scope_id != null && Number(f.scope_id) !== Number(entityId)) return null;
  }
  return f;
}

// ─── Comprobar el cargo contra lo que la persona es ─────────────────────────
//
// Devuelve si el cargo declarado concuerda con el cargo del usuario o con
// alguna autoridad suya. NO bloquea: hay casos legítimos —un contratista que
// firma como «contratista», alguien que firma como «testigo»— y rechazarlos
// convertiría la verificación en un estorbo que alguien desactivaría.
//
// Lo que importa es que quede DICHO si se verificó o no. Un documento de hace
// dos años tiene que poder distinguir «firmó el director, comprobado» de
// «alguien escribió director».
// Las calidades en que alguien PUEDE firmar con el cargo comprobado.
//
// Se extrajo de `verificarCargo` al escribir la pantalla, y por un motivo que
// no vi hasta tener la celda delante: en el panel de SST dejé el cargo fijo en
// «Responsable de SST», y con `exigirCargoVerificado` eso habría rechazado a
// todo el mundo salvo a quien tuviera ese nombre exacto en su cargo. Un campo
// obligatorio cuyo único valor aceptado nadie tiene es un formulario que no se
// puede enviar, y nadie habría sabido por qué.
//
// Entonces la pantalla ofrece lo que la persona TIENE, en lugar de pedirle que
// adivine la cadena que el servidor va a aceptar. Devuelve también de dónde
// sale cada una: quien lea «firmó como JEFE_OPERACION_TIERRA» tiene que poder
// saber si eso era su rol, su cargo, o una autoridad delegada.
function cargosDe(user) {
  const fila = db.prepare(
  // ALCANCE GLOBAL A PROPOSITO: el id es el de QUIEN FIRMA, que es la propia
  // sesión. La frontera la da el token: acotar acá exigiría conocer la empresa de
  // quien firma para poder leer a quien firma.
    "SELECT role, position, position_id FROM users WHERE id = ?").get(user?.id);
  if (!fila) return [];

  const vistos = new Set();
  const salida = [];
  const sumar = (valor, origen) => {
    if (!valor) return;
    const v = String(valor).trim();
    if (!v || vistos.has(v.toUpperCase())) return;
    vistos.add(v.toUpperCase());
    salida.push({ cargo: v, origen });
  };

  sumar(fila.role, "ROL");
  sumar(fila.position, "CARGO");
  if (fila.position_id) {
    const p = db.prepare("SELECT code, name FROM positions WHERE id = ?").get(fila.position_id);
    if (p) { sumar(p.name, "CARGO"); sumar(p.code, "CARGO"); }
  }
  // Las autoridades de TEMIS también valen: quien tiene la autoridad
  // «autorizado para emitir certificado» firma en esa calidad aunque su cargo
  // se llame de otra forma. Es justo el modelo que el dueño pidió.
  for (const a of au.authoritiesOf(user.id)) {
    sumar(a.name, "AUTORIDAD");
    sumar(a.authority_code, "AUTORIDAD");
  }
  return salida;
}

function verificarCargo(user, cargoDeclarado) {
  if (!cargoDeclarado) return { verificado: false, motivo: "SIN_CARGO" };
  const declarado = String(cargoDeclarado).trim().toUpperCase();

  // ALCANCE GLOBAL A PROPOSITO: el id es el de QUIEN FIRMA, que es la propia
  // sesión. La frontera la da el token: acotar acá exigiría conocer la empresa de
  // quien firma para poder leer a quien firma.
  const fila = db.prepare("SELECT 1 FROM users WHERE id = ?").get(user?.id);
  if (!fila) return { verificado: false, motivo: "USUARIO_NO_ENCONTRADO" };

  const suyos = cargosDe(user);
  if (suyos.some(c => c.cargo.toUpperCase() === declarado)) {
    return { verificado: true, motivo: "COINCIDE" };
  }
  return { verificado: false, motivo: "NO_COINCIDE", declarado,
           suyos: suyos.map(c => c.cargo.toUpperCase()) };
}

// ─── Firmar ─────────────────────────────────────────────────────────────────

function firmar({ entityType, entityId, cargo, documentHash, templateVersion,
                  method = "EN_LINEA", strokeRef,
                  onBehalfOfUserId = null, onBehalfOfName = null,
                  onBehalfOfDocument = null,
                  latitude, longitude, gpsAccuracy, deviceInfo, ip,
                  // Un permiso de trabajo en alturas NO puede firmarse con un
                  // cargo sin verificar: ahí la firma es lo único que separa a
                  // alguien de subirse a un andamio. Lo decide el tipo de
                  // documento y no esta función, porque un acta de reunión con
                  // un testigo externo sí admite un cargo que el sistema no
                  // conoce.
                  exigirCargoVerificado = false },
                user) {
  if (!user?.id) {
    return { ok: false, error: "FIRMANTE_NO_AUTENTICADO",
             detail: "La identidad del firmante sale del usuario autenticado. " +
                     "Antes venía del cuerpo de la petición y eso permitía " +
                     "firmar con el nombre de otro." };
  }
  if (!entityType || !entityId) return { ok: false, error: "ENTIDAD_REQUERIDA" };

  // El documento tiene que EXISTIR. Firmar algo inexistente deja un registro
  // que parece una firma más en el listado y no apunta a nada.
  const existe = entidadExiste(entityType, entityId, user);
  if (!existe.ok) {
    return { ...existe,
             detail: existe.error === "TIPO_NO_FIRMABLE"
               ? `"${entityType}" no es un tipo de documento firmable.`
               : `No existe ${entityType} #${entityId}. No se firma lo que no existe.` };
  }

  if (!documentHash) {
    return { ok: false, error: "RESUMEN_REQUERIDO",
             detail: "Sin resumen del documento la firma no detecta alteración: " +
                     "se podría firmar y editar después." };
  }
  if (!METODOS.includes(method)) {
    return { ok: false, error: "METODO_INVALIDO", valid: METODOS };
  }

  // La reautenticación se CONSULTA, no se recibe. Antes llegaba en el cuerpo y
  // cualquiera mandaba la hora actual: la guarda existía y no guardaba nada.
  const reauth = reauthVigente(user.id, entityType, entityId);
  if (!reauth) {
    return { ok: false, error: "REAUTENTICACION_REQUERIDA",
             vigencia_minutos: REAUTH_VIGENCIA_MS / 60000,
             detail: "Para firmar hay que volver a escribir la contraseña, y " +
                     "para ESTE documento. Una sesión abierta en un computador " +
                     "de patio la usa cualquiera que pase, y una confirmación " +
                     "dada para otro documento no autoriza este." };
  }
  const reauthAt = reauth.at;

  // El nombre se LEE de la base. No se acepta del cliente ni para mostrarlo:
  // ahí estaba el defecto.
  const firmante = db.prepare(
  // ALCANCE GLOBAL A PROPOSITO: el id es el de QUIEN FIRMA, que es la propia
  // sesión. La frontera la da el token: acotar acá exigiría conocer la empresa de
  // quien firma para poder leer a quien firma.
    "SELECT id, name, username, email FROM users WHERE id = ? AND active = 1").get(user.id);
  if (!firmante) return { ok: false, error: "FIRMANTE_INACTIVO" };

  const cargoChequeado = verificarCargo(user, cargo);
  // GOS-158 · La disciplina del TIPO manda; el indicador del cuerpo solo aprieta.
  const exigeCargo = EXIGE_CARGO_VERIFICADO.has(entityType) || exigirCargoVerificado;
  if (exigeCargo && !cargoChequeado.verificado) {
    return { ok: false, error: "CARGO_NO_VERIFICADO",
             cargo_declarado: cargo, motivo: cargoChequeado.motivo,
             sus_cargos: cargoChequeado.suyos || [],
             detail: `Este documento exige que el cargo esté verificado, y ` +
                      `"${cargo}" no corresponde al cargo ni a las autoridades ` +
                      `de quien firma. Pida la autoridad correspondiente o ` +
                      `mande el documento a firmar a quien la tenga.` };
  }

  // ─── Firma asistida ───────────────────────────────────────────────────────
  //
  // El caso real: el soldador no tiene el teléfono en la mano y el supervisor
  // opera el dispositivo mientras él firma. Quedan los DOS nombres.
  //
  // Si solo quedara el del firmante, una firma asistida sería indistinguible de
  // una suplantación. Si solo quedara el del operador, el documento no diría de
  // quién es la firma.
  let aNombreDe = null;
  if (method === "ASISTIDA") {
    if (!onBehalfOfUserId && !onBehalfOfName) {
      return { ok: false, error: "FALTA_A_NOMBRE_DE",
               detail: "Una firma asistida tiene que decir de quién es la firma, " +
                       "además de quién operó el dispositivo." };
    }
    // ─── GOS-167 · A NOMBRE DE ALGUIEN DE SU MISMA EMPRESA ─────────────────
    //
    // `onBehalfOfUserId` llega del CUERPO de la petición y no se comprobaba.
    // Medido: una firma asistida quedaba registrada a nombre de una persona de
    // otra empresa del grupo, con `cargo_verificado: true`, o sea
    // indistinguible de una legítima.
    //
    // GOS-157 cerró firmar el documento AJENO. Esto es lo que quedó: firmar el
    // documento PROPIO poniéndole el nombre de alguien ajeno, que es peor,
    // porque el documento sí existe y la firma parece válida.
    if (onBehalfOfUserId) {
      const puedeNombre = tenant.puedeSobreUsuario(user.id, Number(onBehalfOfUserId));
      if (!puedeNombre.ok) {
        return { ok: false, error: "A_NOMBRE_DE_OTRA_EMPRESA",
                 detail: "No se puede firmar a nombre de una persona de otra " +
                         "empresa del grupo. Una firma asistida es el supervisor " +
                         "operando el dispositivo mientras firma SU trabajador." };
      }
    }
    if (onBehalfOfUserId) {
      // ALCANCE COMPROBADO ARRIBA: `onBehalfOfUserId` ya pasó por
    // `puedeSobreUsuario` unas líneas arriba (GOS-167), que comparó su empresa con
    // la de quien firma.
    aNombreDe = db.prepare("SELECT id, name FROM users WHERE id = ?").get(onBehalfOfUserId);
      if (!aNombreDe) return { ok: false, error: "A_NOMBRE_DE_NO_ENCONTRADO" };
      if (Number(onBehalfOfUserId) === Number(user.id)) {
        return { ok: false, error: "ASISTIDA_A_SI_MISMO",
                 detail: "Si firma usted mismo, el método es EN_LINEA. Una firma " +
                         "asistida a nombre propio no significa nada." };
      }
    }
  }

  const precision = cifras.leerCifra(gpsAccuracy, "gps_accuracy", { permitirCero: true });
  if (!precision.ok) return { ok: false, ...precision };

  const info = db.prepare(`INSERT INTO sig_signatures
    (entity_type, entity_id, signer_role, signer_name, signer_document, signer_position,
     user_id, method, stroke_ref, document_hash, template_version,
     latitude, longitude, gps_accuracy, device_info, ip,
     on_behalf_of_user_id, on_behalf_of_name, on_behalf_of_document,
     reauth_at, role_verified)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    entityType, entityId,
    cargo ? String(cargo).trim() : "SIN_CARGO",
    firmante.name || firmante.username,
    null,                            // el documento de identidad no está en users
    cargoChequeado.verificado ? String(cargo).trim() : null,
    user.id, method, strokeRef ?? null, documentHash, templateVersion ?? null,
    // GOS-250 · La latitud y la longitud NO son ambiguas y por eso se dejan: una
    // coordenada va de -90 a 90, así que no hay agrupación de miles posible y
    // el punto solo puede ser decimal. La PRECISIÓN sí: está en metros, y
    // «1.500» puede ser uno con cinco o mil quinientos. Una firma con precisión
    // de 1,5 m dice que la persona estaba donde dice; con 1.500 m dice que
    // estaba en algún lugar del puerto. Si se discute una firma, esa es la
    // diferencia.
    latitude ?? null, longitude ?? null, precision.value,
    deviceInfo ?? null, ip ?? null,
    aNombreDe?.id ?? onBehalfOfUserId ?? null,
    aNombreDe?.name ?? onBehalfOfName ?? null,
    onBehalfOfDocument ?? null,
    reauthAt, cargoChequeado.verificado ? 1 : 0);

  // GOS-158 · La marca en el documento, acá y no en una de las dos rutas. Era
  // el segundo sitio en que los dos caminos de firma diferían.
  marcarFirmado(entityType, entityId, user);

  return { ok: true, id: info.lastInsertRowid,
           firmante: firmante.name || firmante.username,
           cargo_verificado: cargoChequeado.verificado,
           cargo_motivo: cargoChequeado.motivo,
           // Se devuelve el aviso para que la pantalla lo pueda mostrar: firmar
           // con un cargo que no es el suyo no se bloquea, pero quien firma
           // tiene que saber que queda marcado.
           aviso: cargoChequeado.verificado ? null
             : `La firma quedó registrada SIN verificar el cargo "${cargo}": ` +
               `no corresponde a su cargo ni a sus autoridades.` };
}

// ─── Anular ─────────────────────────────────────────────────────────────────

function anular({ signatureId, reason }, user) {
  if (!user?.id) return { ok: false, error: "NO_AUTENTICADO" };
  if (!reason || !String(reason).trim()) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Anular una firma sin motivo deja un hueco que nadie puede " +
                     "explicar después." };
  }
  const f = db.prepare("SELECT * FROM sig_signatures WHERE id = ?").get(signatureId);
  if (!f) return { ok: false, error: "NO_ENCONTRADA" };
  if (f.revoked_at) return { ok: false, error: "YA_ANULADA", revoked_at: f.revoked_at };

  // ─── GOS-452 · LA FIRMA AJENA EXIGE FACULTAD; LA PROPIA, NO ───────────────
  //
  // Hasta hoy esta función no miraba de quién era la firma, y el router de
  // firmas solo tiene `router.use(authenticate)`: `guard(...)` es un atrapador
  // de excepciones, no una guarda de permisos. O sea que CUALQUIER persona con
  // sesión podía anular CUALQUIER firma. Medido, no deducido: un usuario de
  // logística sin facultad ninguna anuló la firma del jefe y el sistema
  // respondió 200.
  //
  // Una firma es la pieza que dice «esta persona concreta aprobó esto». Si el
  // trabajador al que un permiso de alturas le estorba puede quitarle la firma
  // a quien lo autorizó, el permiso deja de estar autorizado y la bitácora
  // dirá «anulada por» esa misma persona —que es registro, no barrera—.
  //
  // LA REGLA SE DERIVA DE `MODULO_DE`, QUE YA EXISTE. Anular la firma de un
  // permiso de SST exige `sst.ANULAR`; la de un comprobante de caja exige
  // `cash-documents.ANULAR`. No escribo una segunda tabla de módulos: una regla
  // escrita dos veces se arregla una sola, y ese defecto ya apareció tres veces
  // en este repositorio.
  //
  // Y es justo lo contrario de la escalada que el comentario de
  // `/barrer-vencidas` describe: ahí pedir `sst` para un barrido que toca TODOS
  // los tipos sería la llave equivocada. Acá la firma es UNA y su tipo se sabe,
  // así que quien tenga SST no puede tocar una firma de contabilidad.
  //
  // LA PROPIA NO EXIGE NADA, y es la mitad que más cuidé: retractarse de la
  // firma que uno puso por error no es borrar la de otro. Sin esta excepción,
  // cerrar el hueco dejaría a una persona atada a una aprobación que no quiso
  // dar, que es un hueco nuevo en lugar del que vine a cerrar.
  const propia = f.user_id != null && Number(f.user_id) === Number(user.id);
  if (!propia) {
    const modulo = MODULO_DE[f.entity_type];
    // FALLA CERRADO. Un tipo que no está en el mapa es exactamente por donde
    // apuntaría alguien que quiera anular lo que no le corresponde: basta
    // sembrar una firma con un `entity_type` inventado para que no haya módulo
    // que pedir. Si no sé qué facultad pedir, no dejo pasar.
    if (!modulo) {
      return { ok: false, error: "TIPO_SIN_MODULO",
               detail: `El tipo "${f.entity_type}" no está en el mapa de ` +
                       `módulos, así que no hay facultad que comprobar. Una ` +
                       `firma de tipo desconocido no se anula.`,
               entityType: f.entity_type };
    }
    const r = canByEither(user, modulo, "ANULAR", 65);
    if (!r.ok) {
      return { ok: false, error: "FACULTAD_REQUERIDA",
               detail: `Anular la firma de otra persona exige ` +
                       `${modulo}.ANULAR (o ${r.regla}). La firma propia sí se ` +
                       `puede retirar sin esa facultad.`,
               modulo, accion: "ANULAR" };
    }
  }

  db.prepare(`UPDATE sig_signatures SET revoked_at = datetime('now'),
      revoked_reason = ?, revoked_by = ? WHERE id = ?`)
    .run(String(reason).trim(), user.id, signatureId);
  return { ok: true, id: signatureId };
}

// ─── Leer ───────────────────────────────────────────────────────────────────

// Las firmas de un documento. Las anuladas vienen marcadas, no escondidas: en
// una investigación, la ausencia de una firma y su anulación son cosas
// distintas.
function firmasDe(entityType, entityId, { incluirAnuladas = true } = {}) {
  const filas = db.prepare(`
    SELECT s.*, u.name AS user_name, r.name AS revoked_by_name
      FROM sig_signatures s
      LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN users r ON r.id = s.revoked_by
     WHERE s.entity_type = ? AND s.entity_id = ?
     ORDER BY s.id`).all(entityType, entityId);
  return incluirAnuladas ? filas : filas.filter(f => !f.revoked_at);
}

// ¿El documento cambió desde que se firmó?
//
// Esto es para lo que existe el resumen, y hasta ahora no había nada que lo
// usara: guardar el hash sin compararlo nunca es guardar por guardar.
// ─── GOS-149 · LA PREGUNTA QUE NO SE PODÍA HACER ────────────────────────────
//
// EL DEFECTO, MEDIDO EN LA RUTA
//
// `POST /firmas/integridad/...` pasaba `req.body.document`: EL CLIENTE entrega
// el documento que se va a verificar. Para una pantalla que tiene el documento
// a la vista y pregunta «¿lo que estoy mostrando es lo que se firmó?», eso es
// correcto y es para lo que se construyó.
//
// Pero la pregunta que importa en una auditoría es otra: «¿el documento
// GUARDADO sigue correspondiendo a su firma?». Y esa no se podía hacer. Quien
// entrega el documento decide la respuesta: basta mandar el contenido que
// coincide con la firma para que el sistema diga «intacto».
//
// Y la maquinaria para responderla ya estaba acá: `documentoDe` lee la fila de
// la base por la lista blanca de tablas. Es el defecto 55 otra vez —«la huella
// existía y NADIE la comparaba»— un nivel más arriba: existía la comparación y
// nadie podía pedirla contra la fuente confiable.
//
// SIN DOCUMENTO, SE LEE DE LA BASE. Y la respuesta DICE de dónde salió, porque
// «intacto» significa cosas distintas en los dos casos y confundirlas haría
// creer que un documento se verificó contra la base cuando se verificó contra
// lo que mandó quien preguntaba.
function verificarIntegridad(entityType, entityId, documentoActual, actor = null) {
  let fuente = "RECIBIDO";
  let doc = documentoActual;

  if (doc === undefined || doc === null || doc === "") {
    const d = documentoDe(entityType, entityId, actor);
    // Un tipo no firmable o un documento que no existe se devuelven tal cual:
    // decir «intacto» de algo que no está sería la peor respuesta posible.
    if (!d.ok) return d;
    doc = d.documento;
    fuente = "BASE_DE_DATOS";
  }

  const actual = typeof doc === "string" ? doc : resumenDe(doc);
  const firmas = firmasDe(entityType, entityId, { incluirAnuladas: false });
  if (!firmas.length) {
    return { ok: true, firmas: 0, alterado: false, fuente,
             detail: "El documento no tiene firmas vivas, así que no hay nada " +
                     "contra lo que comparar." };
  }

  const desajustadas = firmas.filter(f => f.document_hash !== actual);
  return {
    ok: true,
    firmas: firmas.length,
    alterado: desajustadas.length > 0,
    // De dónde salió el documento con el que se comparó. Sin este campo,
    // «intacto» no se puede interpretar.
    fuente,
    hash_actual: actual,
    desajustadas: desajustadas.map(f => ({
      id: f.id, firmante: f.signer_name, cargo: f.signer_role,
      firmado_el: f.signed_at, hash_firmado: f.document_hash,
    })),
    detail: desajustadas.length
      ? `El documento cambió después de firmarse: ${desajustadas.length} de ` +
        `${firmas.length} firma(s) corresponden a otro contenido. ` +
        (fuente === "BASE_DE_DATOS"
          ? "La comparación se hizo contra lo GUARDADO en la base."
          : "La comparación se hizo contra el documento que entregó quien " +
            "preguntó, no contra lo guardado.")
      : null,
  };
}

// ─── Envío a firma por el ERP interno ───────────────────────────────────────
//
// «el funcionario generador pueda enviarlo al coordinador o jefe en turno vía
// ERP interna; éste abre el mensaje, que es el formato, y lo firma, el cual
// vuelve al funcionario firmado y autenticado»
//
// El mensaje NO lleva una copia del documento: lleva a qué documento apunta,
// más el resumen de cómo estaba al enviarlo. Dos razones:
//
//   · Si llevara copia, el jefe firmaría la copia y el original podría haber
//     cambiado en el camino.
//   · Y la copia sería un segundo lugar donde vive el mismo dato, que es como
//     dos sitios empiezan a decir cosas distintas.
//
// Con el resumen congelado, si el documento cambió entre el envío y la firma se
// detecta y se avisa, en lugar de firmar algo distinto de lo que se mandó.

function pedirFirma({ entityType, entityId, requestedRole, requestedTo,
                      documentHash, message = null, dueAt = null }, user) {
  if (!user?.id) return { ok: false, error: "NO_AUTENTICADO" };
  if (!entityType || !entityId) return { ok: false, error: "ENTIDAD_REQUERIDA" };
  if (!requestedRole) {
    return { ok: false, error: "CARGO_REQUERIDO",
             detail: "Hay que decir EN QUÉ CALIDAD se pide firmar: jefe de " +
                     "turno, responsable de SST. «Que firme» no dice qué firma." };
  }
  if (!documentHash) return { ok: false, error: "RESUMEN_REQUERIDO" };

  // Pedir firma de un documento inexistente manda a alguien a firmar la nada.
  // Acotado al actor: pedir firma del documento de otra empresa mandaría a
  // alguien a firmar lo que no puede ver.
  const existe = entidadExiste(entityType, entityId, user);
  if (!existe.ok) return existe;

  // ─── GOS-167 · EL DESTINATARIO ES DE SU MISMA EMPRESA ────────────────────
  //
  // GOS-157 cerró que se FIRMARA el documento de otra empresa. Quedó abierto lo
  // simétrico: mandar el documento PROPIO a la bandeja de alguien de otra
  // empresa. El comentario de esta misma función ya decía que mandar a firmar
  // deja el documento «legible para dos personas»; una de las dos podía ser de
  // otra empresa, y la respuesta devolvía además su NOMBRE.
  //
  // Medido con una sonda directa: `pedirFirma` contestaba `{ok:true,
  // para:"Ajena"}`. Y la lista de destinatarios ya se había acotado en GOS-165,
  // así que la pantalla no la ofrecía: lo que faltaba era que el servidor no la
  // aceptara tampoco. Una lista acotada con un servidor que acepta cualquiera
  // es una puerta cerrada con la llave puesta.
  const puedeDestino = tenant.puedeSobreUsuario(user.id, Number(requestedTo));
  if (!puedeDestino.ok) {
    return { ok: false, error: "DESTINATARIO_DE_OTRA_EMPRESA",
             detail: "No se le puede pedir firma a una persona de otra empresa " +
                     "del grupo: el documento quedaría legible para ella." };
  }
  const destino = db.prepare(
  // ALCANCE COMPROBADO ARRIBA: `requestedTo` ya pasó por `puedeSobreUsuario`
  // unas líneas arriba (GOS-167).
    "SELECT id, name, username FROM users WHERE id = ? AND active = 1").get(requestedTo);
  if (!destino) return { ok: false, error: "DESTINATARIO_NO_ENCONTRADO" };
  if (Number(requestedTo) === Number(user.id)) {
    return { ok: false, error: "NO_SE_PIDE_A_SI_MISMO",
             detail: "Si va a firmar usted, firme. Mandarse a sí mismo una " +
                     "solicitud de firma solo agrega un paso que nadie revisa." };
  }

  // Una solicitud repetida al mismo destinatario por el mismo documento y
  // cargo no crea otra: devuelve la que ya está pendiente. Sin esto, el doble
  // clic del generador llena la bandeja del jefe con el mismo formato.
  const previa = db.prepare(`SELECT id, created_at FROM sig_requests
     WHERE entity_type = ? AND entity_id = ? AND requested_to = ?
       AND requested_role = ? AND state = 'PENDIENTE'`)
    .get(entityType, entityId, requestedTo, requestedRole);
  if (previa) {
    return { ok: true, id: previa.id, duplicada: true,
             detail: "Ya había una solicitud pendiente para esa persona y ese " +
                     "cargo; se devuelve esa en lugar de crear otra." };
  }

  const info = db.prepare(`INSERT INTO sig_requests
      (entity_type, entity_id, requested_role, requested_by, requested_to,
       message, hash_at_request, due_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(entityType, entityId, requestedRole, user.id, requestedTo,
         message, documentHash, dueAt);

  // El aviso va por el canal que ya existe. Dos bandejas significan que alguien
  // va a mirar la que no tiene nada.
  try {
    // ALCANCE COMPROBADO ARRIBA: `tenant.puedeSobreUsuario` rechaza unas
    // líneas antes a un destinatario de otra empresa, con el motivo escrito y
    // con prueba en `tests/administrar-persona-ajena.test.js`. El aviso va a
    // ese mismo destinatario ya comprobado.
    db.prepare(`INSERT INTO authority_notices (user_id, notice_kind, title, body)
      VALUES (?,?,?,?)`).run(destino.id, "FIRMA_SOLICITADA",
      `Le piden firmar como ${requestedRole}`,
      `${user.name || user.username} le envió un documento para firmar ` +
      `(${entityType} #${entityId})${message ? `: ${message}` : "."}`);
  } catch (e) {
    // El aviso no puede impedir la solicitud, pero tampoco se calla: una
    // solicitud sin aviso se queda esperando a alguien que no sabe que existe.
    console.error(`[firmas] solicitud ${info.lastInsertRowid} creada sin aviso: ${e.message}`);
  }

  return { ok: true, id: info.lastInsertRowid, para: destino.name || destino.username };
}

// Lo que a alguien le toca firmar. Sale del usuario autenticado, no de la URL.
const pendientesDe = (userId) => db.prepare(`
  SELECT r.*, u.name AS requested_by_name
    FROM sig_requests r
    LEFT JOIN users u ON u.id = r.requested_by
   WHERE r.requested_to = ? AND r.state = 'PENDIENTE'
   ORDER BY r.due_at IS NULL, r.due_at, r.id`).all(userId);

// Firmar una solicitud. Es `firmar` más la comprobación de que el documento no
// cambió desde el envío.
function firmarSolicitud({ requestId, documentHash, ...resto }, user) {
  const r = db.prepare("SELECT * FROM sig_requests WHERE id = ?").get(requestId);
  if (!r) return { ok: false, error: "SOLICITUD_NO_ENCONTRADA" };
  if (r.state !== "PENDIENTE") {
    return { ok: false, error: "SOLICITUD_YA_RESUELTA", state: r.state };
  }
  if (Number(r.requested_to) !== Number(user?.id)) {
    return { ok: false, error: "NO_ES_SU_SOLICITUD",
             detail: "Una solicitud de firma la firma la persona a quien se le " +
                     "pidió. Si hace falta que firme otro, se le manda a ese otro." };
  }
  if (documentHash && documentHash !== r.hash_at_request) {
    return { ok: false, error: "DOCUMENTO_CAMBIO_DESDE_EL_ENVIO",
             hash_al_enviar: r.hash_at_request, hash_ahora: documentHash,
             detail: "El documento cambió después de que se le envió. Firmar " +
                     "ahora sería firmar algo distinto de lo que se le mandó: " +
                     "pida que se lo reenvíen." };
  }

  const firma = firmar({ ...resto, entityType: r.entity_type, entityId: r.entity_id,
                         cargo: r.requested_role,
                         documentHash: documentHash || r.hash_at_request }, user);
  if (!firma.ok) return firma;

  db.prepare(`UPDATE sig_requests SET state = 'FIRMADA', signature_id = ?,
      decided_at = datetime('now') WHERE id = ?`).run(firma.id, requestId);

  // Vuelve al generador, que es lo que el dueño pidió: «el cual vuelve al
  // funcionario firmado y autenticado».
  try {
    // ALCANCE COMPROBADO ARRIBA: el aviso va a `r.requested_by`, y una
    // solicitud de firma NO PUEDE EXISTIR entre empresas distintas —se rechaza
    // al crearla, con prueba en `tests/administrar-persona-ajena.test.js`—.
    // Así que quien pidió y quien responde son de la misma empresa por
    // construcción de la fila, no por una guarda que esté cerca.
    db.prepare(`INSERT INTO authority_notices (user_id, notice_kind, title, body)
      VALUES (?,?,?,?)`).run(r.requested_by, "FIRMA_RECIBIDA",
      `${user.name || user.username} firmó el documento que le envió`,
      `Firmado como ${r.requested_role} (${r.entity_type} #${r.entity_id}).`);
  } catch (e) {
    console.error(`[firmas] firma ${firma.id} sin aviso de vuelta: ${e.message}`);
  }

  return { ...firma, request_id: requestId };
}

function rechazarSolicitud({ requestId, note }, user) {
  const r = db.prepare("SELECT * FROM sig_requests WHERE id = ?").get(requestId);
  if (!r) return { ok: false, error: "SOLICITUD_NO_ENCONTRADA" };
  if (r.state !== "PENDIENTE") return { ok: false, error: "SOLICITUD_YA_RESUELTA", state: r.state };
  if (Number(r.requested_to) !== Number(user?.id)) {
    return { ok: false, error: "NO_ES_SU_SOLICITUD" };
  }
  if (!note || !String(note).trim()) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Negarse a firmar sin decir por qué deja al generador sin " +
                     "saber qué corregir, y vuelve a mandar lo mismo." };
  }

  db.prepare(`UPDATE sig_requests SET state = 'RECHAZADA', decided_at = datetime('now'),
      decided_note = ? WHERE id = ?`).run(String(note).trim(), requestId);

  try {
    // ALCANCE COMPROBADO ARRIBA: el aviso va a `r.requested_by`, y una
    // solicitud de firma NO PUEDE EXISTIR entre empresas distintas —se rechaza
    // al crearla, con prueba en `tests/administrar-persona-ajena.test.js`—.
    // Así que quien pidió y quien responde son de la misma empresa por
    // construcción de la fila, no por una guarda que esté cerca.
    db.prepare(`INSERT INTO authority_notices (user_id, notice_kind, title, body)
      VALUES (?,?,?,?)`).run(r.requested_by, "FIRMA_RECHAZADA",
      `${user.name || user.username} no firmó el documento que le envió`,
      `Motivo: ${String(note).trim()}`);
  } catch (e) {
    console.error(`[firmas] rechazo de ${requestId} sin aviso: ${e.message}`);
  }
  return { ok: true, id: requestId };
}

// El silencio no firma. Las solicitudes vencidas se marcan y se avisa al
// generador, en lugar de quedarse pendientes para siempre.
//
// Es la misma regla que ya rige en TEMIS para las autorizaciones, y por el mismo
// motivo: una solicitud que nadie responde y nadie reclama es una tarea perdida
// que alguien va a descubrir cuando el embarque ya salió.
function barrerVencidas({ asOf = null } = {}) {
  const hoy = asOf || fecha.hoy();
  const vencidas = db.prepare(`SELECT * FROM sig_requests
     WHERE state = 'PENDIENTE' AND due_at IS NOT NULL AND date(due_at) < ?`).all(hoy);
  if (!vencidas.length) return { ok: true, vencidas: 0 };

  const marcar = db.prepare("UPDATE sig_requests SET state = 'VENCIDA' WHERE id = ?");
  // ALCANCE GLOBAL A PROPOSITO: `barrerVencidas` vence por FECHA las
  // solicitudes de firma de TODAS las empresas, y eso es lo que tiene que
  // hacer. Es una tarea del sistema, no la acción de una persona: acotarla
  // dejaría las solicitudes de las demás empresas pendientes para siempre. El
  // aviso va a quien la pidió, que es de la misma empresa que el destinatario
  // por construcción de la fila.
  const avisar = db.prepare(`INSERT INTO authority_notices (user_id, notice_kind, title, body)
    VALUES (?,?,?,?)`);
  db.transaction(() => {
    for (const v of vencidas) {
      marcar.run(v.id);
      try {
        avisar.run(v.requested_by, "FIRMA_VENCIDA",
          `Venció la solicitud de firma de ${v.entity_type} #${v.entity_id}`,
          `Se pidió firmar como ${v.requested_role} y no se respondió. ` +
          `El silencio no firma: vuelva a enviarla o escale.`);
      } catch (_) { /* el aviso no puede impedir el barrido */ }
    }
  })();
  return { ok: true, vencidas: vencidas.length };
}

module.exports = {
  METODOS, REAUTH_VIGENCIA_MS,
  FIRMABLES, MODULO_DE, entidadExiste, documentoDe, resumenDeDocumento,
  registrarReauth, reauthVigente,
  resumenDe, cargosDe, verificarCargo, firmar, anular, firmasDe, verificarIntegridad,
  pedirFirma, pendientesDe, firmarSolicitud, rechazarSolicitud, barrerVencidas,
};
