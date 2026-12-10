"use strict";
// Autoridad y cadena de autorización.
//
// Quién puede AUTORIZAR, que no es lo mismo que quién puede HACER. Dos ejes
// ortogonales: el de acciones dice qué puede hacer alguien con un módulo; el
// de autoridad dice qué puede aprobar, cerrar, certificar o liberar, y hasta
// qué monto.
//
// La regla que ordena todo el archivo, y que no estaba en el planteamiento
// original: **el silencio no aprueba nunca**. Un paso que vence escala o
// caduca. Si venciera en aprobado, la forma más fácil de autorizar algo
// irregular sería pedirlo un viernes a las seis de la tarde.

const db = require("../db/database");
const consecutivo = require("./consecutivo");
const fechaLocal = require("../utils/fechaLocal");
const M = require("./money");
const tenant = require("./tenantScope");

// GOS-83 · El alcance por empresa. El cuerpo vive en `tenantScope`, y acá se
// usa la forma que recibe el ID porque este servicio recibe el usuario y no la
// petición, igual que torre de control y puerto.
//
// Devuelve `1=1` sin usuario, a propósito: `sweepOverdue` es una tarea del
// sistema que recorre TODAS las empresas por diseño —vence solicitudes por
// fecha— y devolverle «no hay nada» convertiría una tarea programada en una
// que no hace nada sin decirlo.
const filtroDeUsuario = tenant.filtroDeUsuario;

// ─── GOS-84 · La frontera de empresa de la AUTORIDAD misma ──────────────────
//
// EL DEFECTO, PROBADO
//
// `grantAuthority` validaba el código, el alcance, el techo y las fechas, y no
// comprobaba de qué empresa era el destinatario. Medido:
//
//   Ana (GLV) concedió APROBADOR_AREA con techo de 999.000.000 COP a un
//   usuario de OTRA empresa  ->  { ok: true }
//
// O sea: crear un aprobador en la empresa de otro, con el tope de dinero que
// uno elija. Y `authoritiesOf(userId)` leía la autoridad de cualquiera con su
// techo, y el listado de delegaciones devolvía las de todas las empresas con
// los nombres de quién cubre a quién.
//
// POR QUÉ NO LLEVA COLUMNA PROPIA, A DIFERENCIA DE LAS OTRAS ONCE TABLAS
//
// `user_authorities` y `authority_delegations` se identifican POR USUARIO, y
// la empresa ya vive en `users.organization_id`. Agregarles la columna sería
// escribir dos veces el mismo hecho —el defecto que este repositorio ya pagó
// cuatro veces— y además podría contradecir a `users` si a alguien lo
// trasladan. Así que la frontera se deduce del usuario, que es su única
// verdad.
//
// Y ESTO NO ES UNA REGLA DE NEGOCIO NUEVA
//
// Es la misma frontera entre empresas que ya está decidida y aplicada en once
// tablas del sistema. Lo que faltaba no era la decisión, era aplicarla acá.
function empresaDe(userId) {
  if (!userId) return null;
  return db.prepare("SELECT organization_id FROM users WHERE id = ?")
           .get(userId)?.organization_id ?? null;
}

// ¿Puede `actorId` tocar la autoridad de `sujetoId`?
//
// Un operador de plataforma sí: es la marca explícita que ya cruza la frontera
// en todo el sistema, y queda dicho en el resultado para que una auditoría
// sepa que esa comprobación no estuvo acotada.
function puedeSobre(actorId, sujetoId) {
  if (!actorId) return { ok: true, sinActor: true };   // llamada interna
  const s = tenant.scope({ id: actorId });
  if (s.ok && s.crossOrg) return { ok: true, crossOrg: true };
  const a = empresaDe(actorId), b = empresaDe(sujetoId);
  if (a != null && b != null && a === b) return { ok: true };
  // «No existe» y no «es de otra empresa»: distinguirlos diría qué usuarios
  // tienen las otras empresas del grupo.
  return { ok: false, error: "USUARIO_NO_EXISTE", userId: sujetoId };
}

const ESTADOS = ["BORRADOR", "EN_CURSO", "AUTORIZADA", "RECHAZADA", "VENCIDA", "ANULADA"];
const ORIGENES = ["INTERNA", "EXTERNA"];

const hoy = () => new Date().toISOString().slice(0, 19).replace("T", " ");

// GOS-45 · Acá había un `VIGENTE` con el reloj de UTC, declarado y usado en
// ninguna parte: quedó cuando GOS-34 pasó las consultas a `fechaLocal.hoy()`.
// Se borra en vez de dejarlo, porque un fragmento muerto con el defecto adentro
// es lo que el próximo copia y pega. El fragmento vivo, único para todo el
// sistema, es `fechaLocal.vigenteSql`.

// ─── Quién tiene qué autoridad ──────────────────────────────────────────────

// La autoridad propia más la recibida por delegación. La delegación se
// registra con fechas y motivo, no se deduce del turno: si se dedujera, nadie
// podría decir quién tenía la autoridad el martes pasado.
function authoritiesOf(userId, { asOf = null, requesterId = null } = {}) {
  // GOS-84 · Leer la autoridad ajena incluye leer su TECHO DE DINERO. Se pide
  // quién pregunta; sin él —llamada interna del propio motor— no se acota, que
  // es la misma convención del resto del sistema.
  const verPuede = puedeSobre(requesterId, userId);
  if (!verPuede.ok) return [];
  // GOS-34 · La fecha sale de la zona de la OPERACIÓN, no de UTC.
  //
  // Esto usaba `new Date().toISOString()`, que es UTC. Entre las 19:00 y la
  // medianoche de Bogotá el servidor ya creía que era mañana, así que una
  // autoridad que vence hoy se apagaba cinco horas antes y una que empieza
  // mañana ya autorizaba. Es el mismo defecto que se cerró en la vigencia de la
  // resolución DIAN y en las vigencias de funciones; son tres sitios con la
  // misma causa, y este era el tercero.
  const fecha = asOf || fechaLocal.hoy();

  const propias = db.prepare(`
    SELECT ua.*, a.name, a.kind, a.rank, a.has_limit, 0 AS delegated, NULL AS from_user_id
      FROM user_authorities ua
      JOIN authorities a ON a.code = ua.authority_code
     WHERE ua.user_id = ? AND ua.active = 1 AND a.active = 1
       AND ${fechaLocal.vigenteSql('ua.', fecha)}`).all(userId);

  const delegadas = db.prepare(`
    SELECT d.authority_code, d.scope, d.to_user_id AS user_id,
           ua.limit_minor, ua.limit_currency,
           a.name, a.kind, a.rank, a.has_limit,
           1 AS delegated, d.from_user_id
      FROM authority_delegations d
      JOIN authorities a ON a.code = d.authority_code
      LEFT JOIN user_authorities ua
             ON ua.user_id = d.from_user_id
            AND ua.authority_code = d.authority_code
            AND ua.scope = d.scope
     WHERE d.to_user_id = ? AND d.revoked_at IS NULL
       AND d.valid_from <= ? AND d.valid_until >= ?`).all(userId, fecha, fecha);

  return [...propias, ...delegadas];
}

// ¿Puede esta persona autorizar esto, en este alcance, por este monto?
function canAuthorize({ userId, authorityCode, scope = "*", amountMinor = null,
                        currency = null, asOf = null }) {
  const todas = authoritiesOf(userId, { asOf });

  // El alcance concreto manda sobre el comodín.
  const aplicables = todas.filter(a =>
    a.authority_code === authorityCode && (a.scope === scope || a.scope === "*"));

  if (!aplicables.length) {
    return { ok: false, error: "SIN_AUTORIDAD",
             detail: `No tiene la autoridad ${authorityCode} sobre ${scope}.` };
  }

  // De las aplicables, la de mayor techo.
  const mejor = aplicables.sort((a, b) =>
    (b.limit_minor ?? Number.MAX_SAFE_INTEGER) - (a.limit_minor ?? Number.MAX_SAFE_INTEGER))[0];

  if (amountMinor != null && mejor.has_limit) {
    if (mejor.limit_minor == null) {
      // La autoridad admite techo y no se lo pusieron. Se trata como cero, no
      // como infinito: un techo que nadie definió no puede significar "sin
      // límite", porque entonces olvidarlo sería la forma de conseguirlo todo.
      return { ok: false, error: "SIN_TECHO_DEFINIDO",
               detail: `La autoridad ${authorityCode} admite techo y no se le ` +
                       "definió ninguno. Un techo sin definir no autoriza nada." };
    }
    if (mejor.limit_currency && currency && mejor.limit_currency !== currency) {
      return { ok: false, error: "MONEDA_DISTINTA_DEL_TECHO",
               detail: `El techo está en ${mejor.limit_currency} y la solicitud ` +
                       `en ${currency}. Hay que convertir con tasa explícita antes.` };
    }
    if (Number(amountMinor) > Number(mejor.limit_minor)) {
      return { ok: false, error: "SUPERA_EL_TECHO",
               limit_minor: mejor.limit_minor,
               detail: `Supera su techo de ` +
                       `${M.format(M.fromMinor(mejor.limit_minor, mejor.limit_currency || "COP"))}.` };
    }
  }

  return { ok: true, authority: mejor, delegated: !!mejor.delegated,
           onBehalfOf: mejor.from_user_id ?? null };
}

// ─── Asignación ─────────────────────────────────────────────────────────────

function grantAuthority({ userId, authorityCode, scope = "*", limitMinor = null,
                          limitCurrency = null, validFrom = null, validUntil = null,
                          reason = null, grantedBy = null }) {
  // GOS-84 · Conceder autoridad en la empresa de otro es crear un aprobador
  // ajeno con el techo de dinero que uno elija.
  const puede = puedeSobre(grantedBy, userId);
  if (!puede.ok) return puede;

  // ─── GOS-106 · NADIE SE CONCEDE AUTORIDAD A SÍ MISMO ──────────────────────
  //
  // Lo encontró el auditor de seguridad y lo verifiqué: un usuario de nivel 40
  // —un AGENTE— se concedía a sí mismo la autoridad de DIRECCIÓN, rango 90, con
  // techo de 99.999 millones de pesos. El registro quedaba con `granted_by`
  // apuntándose a él mismo y nadie lo impedía.
  //
  // ESO VOLVÍA DECORATIVO TODO EL SISTEMA DE TOPES. Cada control de monto de
  // GOS —la caja menor, la factura de proveedor, el gasto por encima del
  // umbral— pregunta por la autoridad de quien aprueba. Si la autoridad se
  // auto-concede, el techo lo elige quien lo va a usar.
  //
  // Esta regla es del dueño, no mía, y la ha dicho de tres formas distintas:
  // «autorizaciones los jefes o coordinadores según asignación» (respuesta 24),
  // la autorización del gasto la firma el jefe de área y no quien gastó
  // (respuesta 3), y «quien liquida no aprueba su propia liquidación», que ya
  // estaba en el código.
  if (grantedBy && Number(userId) === Number(grantedBy)) {
    return { ok: false, error: "AUTO_CONCESION_PROHIBIDA",
             detail: "Nadie se concede autoridad a sí mismo. La autoridad que " +
                     "decide quién aprueba plata la otorga alguien de rango mayor: " +
                     "si se la pudiera dar uno mismo, el techo de aprobación lo " +
                     "elegiría quien lo va a usar y todos los topes del sistema " +
                     "serían decorativos." };
  }

  const a = db.prepare("SELECT * FROM authorities WHERE code = ? AND active = 1")
              .get(authorityCode);
  if (!a) return { ok: false, error: "AUTORIDAD_DESCONOCIDA", authorityCode };

  // ─── GOS-106 · SOLO SE CONCEDE POR DEBAJO DEL PROPIO RANGO ────────────────
  //
  // La prohibición de auto-concederse no alcanza sola: dos personas de nivel 40
  // se la conceden mutuamente y quedan las dos con rango 90. El rango es lo que
  // tiene que gobernar.
  //
  // Quien concede tiene que tener autoridad de rango ESTRICTAMENTE MAYOR que la
  // que concede. Así la DIRECCIÓN (90) puede nombrar un jefe de área (50) y un
  // jefe de área no puede nombrar una dirección.
  //
  // EL ARRANQUE, que es el problema clásico de esta regla: si nadie tiene
  // autoridad todavía, nadie puede conceder la primera y el sistema queda
  // trabado. La salida es el SUPER_ADMIN, que puede conceder cualquier rango
  // —pero NO a sí mismo, que es la regla de arriba y no tiene excepción—. Así
  // la primera DIRECCIÓN se la da el administrador al representante legal, y
  // queda registrado quién y cuándo.
  //
  // No se usa el NIVEL DE ROL para gobernar esto, y es a propósito: el nivel
  // dice qué pantallas abre una persona, y el rango dice de cuánta plata
  // responde. Mezclarlos es lo que dejó que un nivel 40 se diera rango 90.
  // ─── UNA CONCESIÓN SIN AUTOR NO SE ACEPTA ────────────────────────────────
  //
  // En este sistema, pasar el usuario en nulo es la convención de las llamadas
  // internas del motor y significa «sin acotar» —`filtroDeUsuario(undefined)`
  // devuelve `1=1` y está documentado—. ACÁ NO PUEDE SIGNIFICAR ESO: si una
  // concesión sin autor pasara, cualquier llamada interna sería la puerta que
  // acabamos de cerrar, y las pruebas lo habrían ocultado para siempre.
  //
  // Falla ruidoso, que es la misma decisión que `scopeOf` toma cuando le falta
  // el usuario: devolver «sin permiso» lo volvería indistinguible de «no
  // tiene», y acá lo que falta es un dato de quien llama.
  if (!grantedBy) {
    return { ok: false, error: "CONCEDENTE_REQUERIDO",
             detail: "Una concesión de autoridad tiene que decir QUIÉN la " +
                     "concede: es lo que se revisa después. Sin autor no se " +
                     "registra." };
  }

  const quienConcede = db.prepare("SELECT role FROM users WHERE id = ?").get(grantedBy);
  const esSuperAdmin = quienConcede?.role === "SUPER_ADMIN";
  if (!esSuperAdmin) {
    const propias = authoritiesOf(grantedBy) || [];
    const miRango = propias.reduce((max, p) => Math.max(max, Number(p.rank) || 0), 0);
    if (Number(a.rank) >= miRango) {
      return { ok: false, error: "RANGO_INSUFICIENTE_PARA_CONCEDER",
               concede: a.code, rango_que_concede: a.rank, mi_rango: miRango,
               detail: miRango === 0
                 ? `Usted no tiene ninguna autoridad, así que no puede conceder ` +
                   `${a.code}. La autoridad la otorga quien ya responde por un ` +
                   `rango mayor, o el administrador del sistema cuando se nombra ` +
                   `la primera.`
                 : `Su autoridad es de rango ${miRango} y ${a.code} es de rango ` +
                   `${a.rank}: solo se concede autoridad POR DEBAJO de la propia. ` +
                   `Si no, dos personas del mismo rango se la conceden mutuamente ` +
                   `y suben las dos.` };
    }
  }

  if (a.needs_scope && (!scope || scope === "*")) {
    // Ser aprobador "de todo" es lo que vuelve inútil el control: nadie sabe
    // de qué responde esa persona y la autoridad deja de significar algo.
    return { ok: false, error: "ALCANCE_REQUERIDO",
             detail: `${authorityCode} exige decir sobre qué área o módulo. ` +
                     "Una autoridad sin alcance no se puede auditar." };
  }

  if (a.has_limit && limitMinor == null) {
    return { ok: false, error: "TECHO_REQUERIDO",
             detail: `${authorityCode} admite techo de monto y hay que fijarlo. ` +
                     "Dejarlo abierto equivale a autoridad ilimitada sin decirlo." };
  }
  if (limitMinor != null && (!Number.isInteger(Number(limitMinor)) || Number(limitMinor) < 0)) {
    return { ok: false, error: "TECHO_INVALIDO",
             detail: "El techo va en unidades menores enteras y no puede ser negativo." };
  }

  if (validFrom && validUntil && String(validUntil) < String(validFrom)) {
    return { ok: false, error: "VIGENCIA_INVERTIDA" };
  }

  db.prepare(`INSERT INTO user_authorities
    (user_id, authority_code, scope, limit_minor, limit_currency,
     valid_from, valid_until, granted_by, reason, active)
    VALUES (?,?,?,?,?,?,?,?,?,1)
    ON CONFLICT(user_id, authority_code, scope) DO UPDATE SET
      limit_minor = excluded.limit_minor,
      limit_currency = excluded.limit_currency,
      valid_from = excluded.valid_from,
      valid_until = excluded.valid_until,
      granted_by = excluded.granted_by,
      reason = excluded.reason,
      active = 1`)
    .run(userId, authorityCode, scope, limitMinor, limitCurrency,
         validFrom, validUntil, grantedBy, reason);

  return { ok: true };
}

function revokeAuthority({ userId, authorityCode, scope = "*", revokedBy = null }) {
  // GOS-84 · Revocar en la empresa de otro es dejar sin aprobador a un proceso
  // ajeno, que es el daño simétrico al de conceder.
  const puedeRev = puedeSobre(revokedBy, userId);
  if (!puedeRev.ok) return puedeRev;
  const info = db.prepare(`UPDATE user_authorities SET active = 0
    WHERE user_id = ? AND authority_code = ? AND scope = ?`)
    .run(userId, authorityCode, scope);
  return { ok: info.changes > 0, changes: info.changes };
}

// ─── Delegación por turno o ausencia ────────────────────────────────────────

function delegate({ fromUserId, toUserId, authorityCode, scope = "*",
                    validFrom, validUntil, reason, createdBy = null }) {
  if (!validFrom || !validUntil) {
    return { ok: false, error: "VIGENCIA_REQUERIDA",
             detail: "Una delegación sin fechas es una cesión permanente de " +
                     "autoridad disfrazada de turno." };
  }
  if (String(validUntil) < String(validFrom)) {
    return { ok: false, error: "VIGENCIA_INVERTIDA" };
  }
  if (!reason) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Quedará en la auditoría por qué alguien autorizó en " +
                     "nombre de otro." };
  }
  if (Number(fromUserId) === Number(toUserId)) {
    return { ok: false, error: "DELEGACION_A_SI_MISMO" };
  }

  // GOS-84 · Las DOS puntas tienen que ser de la empresa de quien delega. Una
  // delegación que cruza la frontera entrega autoridad de aprobación a alguien
  // de otra empresa, que es el caso que el comentario de la ruta daba por
  // imposible —«nadie delega lo que no tiene»— y que sí era posible en la otra
  // dirección: delegar lo PROPIO a un ajeno.
  for (const punta of [fromUserId, toUserId]) {
    const p = puedeSobre(createdBy, punta);
    if (!p.ok) return p;
  }

  // No se delega lo que no se tiene.
  const tiene = db.prepare(`SELECT 1 FROM user_authorities
    WHERE user_id = ? AND authority_code = ? AND scope = ? AND active = 1`)
    .get(fromUserId, authorityCode, scope);
  if (!tiene) {
    return { ok: false, error: "NO_TIENE_ESA_AUTORIDAD",
             detail: `Quien delega no tiene ${authorityCode} sobre ${scope}.` };
  }

  const info = db.prepare(`INSERT INTO authority_delegations
    (from_user_id, to_user_id, authority_code, scope, valid_from, valid_until,
     reason, created_by) VALUES (?,?,?,?,?,?,?,?)`)
    .run(fromUserId, toUserId, authorityCode, scope, validFrom, validUntil,
         reason, createdBy);

  return { ok: true, id: info.lastInsertRowid };
}

// ─── Solicitudes ────────────────────────────────────────────────────────────

// GOS-64 · El año de la serie sale de `services/consecutivo.js`.
//
// Esta función estaba escrita a mano en once módulos y sacaba el año de
// `new Date().getFullYear()`, que es el reloj del proceso —UTC en producción—.
// El 31 de diciembre despues de las 19:00 de Bogotá eso da el año siguiente, y
// el consecutivo sale en la serie entrante: el primer documento real de enero
// queda 00002 y la serie del año que cierra termina con un hueco.
//
// GOS-52 lo arregló en `animalHealth` y el arreglo llegó a una de once copias.
// El ancho y la serie se conservan tal cual: cambiarlos cambiaría códigos que
// ya están impresos en documentos.
//
// GOS-130 · La empresa va DENTRO del código —`AUT-GLV-2026-00001`— porque dos
// empresas del grupo no comparten numeración. Acá pesa más que en otros
// módulos: la solicitud de autorización es con lo que se aprueba plata, y una
// serie compartida deja la continuidad de las aprobaciones de una empresa con
// huecos que los explica la actividad de otra.
//
// La tabla ya tenía `organization_id` desde GOS-83, y el alta ya la escribe.
function nextCode(organizationId = null) {
  return consecutivo.porPrefijoYAnio("AUT", "authorization_requests", "request_code", 5,
    { organizationId });
}

// Quiénes pueden responder un paso: los que tienen la autoridad con alcance
// suficiente y, si hay monto, techo suficiente. Se excluye al solicitante.
function candidatesFor({ authorityCode, scope, amountMinor, currency, excludeUserId }) {
  // GOS-34 · La misma fecha local que en `authoritiesOf`. Era el cuarto sitio
  // con `new Date().toISOString()`: un candidato cuya autoridad vence hoy
  // desaparecía de la lista cinco horas antes en Bogotá, y la cadena de
  // aprobación se armaba sin él.
  const fecha = fechaLocal.hoy();

  const filas = db.prepare(`
    SELECT ua.user_id, ua.limit_minor, ua.limit_currency, u.name, u.username
      FROM user_authorities ua
      JOIN users u ON u.id = ua.user_id
     WHERE ua.authority_code = ? AND ua.active = 1 AND u.active = 1
       AND (ua.scope = ? OR ua.scope = '*')
       AND ${fechaLocal.vigenteSql('ua.', fecha)}`)
    .all(authorityCode, scope);

  return filas.filter(f => {
    if (excludeUserId != null && Number(f.user_id) === Number(excludeUserId)) return false;
    if (amountMinor == null) return true;
    if (f.limit_minor == null) return true;
    if (f.limit_currency && currency && f.limit_currency !== currency) return false;
    return Number(f.limit_minor) >= Number(amountMinor);
  });
}

// La cadena. El monto la enruta: quien no alcanza el techo no entra como
// candidato, y si nadie del eslabón alcanza, el eslabón sube de rango solo.
function buildChain({ requestKind, scope, amountMinor, currency, requestedBy }) {
  const CADENAS = {
    GASTO:                ["APROBADOR_AREA", "COORDINADOR", "JEFE_AREA", "DIRECCION"],
    CIERRE_OPERACION:     ["SUPERVISOR", "CIERRE_OPERACION"],
    CIERRE_CASO:          ["REVISOR", "CIERRE_CASO"],
    EMISION_CERTIFICADO:  ["REVISOR", "EMISOR_CERTIFICADO"],
    INGRESO:              ["AUTORIZA_INGRESO"],
    EXCEPCION:            ["JEFE_AREA", "AUTORIZA_EXCEPCION", "DIRECCION"],
    OTRO:                 ["APROBADOR_AREA", "JEFE_AREA"],
  };

  const base = CADENAS[requestKind] || CADENAS.OTRO;
  const pasos = [];

  for (const code of base) {
    const cand = candidatesFor({ authorityCode: code, scope, amountMinor,
                                 currency, excludeUserId: requestedBy });
    pasos.push({ authority_code: code, scope, candidates: cand });

    // Si hay monto y este eslabón YA cubre el techo con alguien, la cadena no
    // necesita subir más. Sin monto se recorre completa.
    if (amountMinor != null && cand.length) {
      const a = db.prepare("SELECT has_limit FROM authorities WHERE code = ?").get(code);
      if (a?.has_limit) break;
    }
  }

  return pasos;
}

// ─── GOS-83 · La empresa sale de QUIEN PIDE, no del cuerpo ──────────────────
//
// `organizationId` era un parámetro, la ruta esparce `...req.body`, y nada lo
// comprobaba: el cliente elegía a qué empresa se atribuía la solicitud. Y la
// columna no se leía en ninguna parte, así que el valor elegido no hacía daño
// todavía —y lo habría hecho en cuanto alguien la usara para acotar o para
// agrupar, que es justo lo que este commit hace—.
//
// Se deja de recibir y se deduce del solicitante, que ya es obligatorio.
function createRequest({ subject, requestKind, scope = "*", description,
                         amountMinor = null, currency = null, payload = null,
                         origin = "INTERNA", externalRef = null,
                         entity = null, entityId = null,
                         dueAt = null, requestedBy }) {
  if (!subject || !description) {
    return { ok: false, error: "CAMPOS_REQUERIDOS", fields: ["subject", "description"] };
  }
  if (!requestedBy) return { ok: false, error: "SOLICITANTE_REQUERIDO" };

  // La empresa de la solicitud es la de quien la pide. Y si el solicitante no
  // tiene empresa, cae en la PROPIA con el motivo escrito: dejarla en nulo la
  // volvería invisible para `organization_id = ?`, y esconder una solicitud de
  // autorización es peor que el defecto que esto cierra.
  // GOS-87 · La fundadora como destinatario de lo que no tiene autor; el
  // cuerpo vive en `tenantScope`. Con tres empresas del grupo, «la propia»
  // dejó de querer decir «la única».
  const organizationId = db.prepare(
    "SELECT organization_id FROM users WHERE id = ?").get(requestedBy)?.organization_id
    ?? tenant.organizacionFundadora();

  if (!ORIGENES.includes(origin)) {
    return { ok: false, error: "ORIGEN_INVALIDO", valid: ORIGENES };
  }
  if (amountMinor != null && (!Number.isInteger(Number(amountMinor)) || Number(amountMinor) < 0)) {
    return { ok: false, error: "MONTO_INVALIDO",
             detail: "El monto va en unidades menores enteras y no puede ser negativo." };
  }

  const pasos = buildChain({ requestKind, scope, amountMinor, currency, requestedBy });

  // Sin nadie que pueda responder, la solicitud no se crea "en curso" para
  // morir de silencio: se dice de una vez que falta a quién pedírselo.
  const sinCandidatos = pasos.filter(p => !p.candidates.length).map(p => p.authority_code);
  if (sinCandidatos.length === pasos.length) {
    return { ok: false, error: "SIN_QUIEN_AUTORICE",
             authorities: sinCandidatos,
             detail: `Nadie tiene ${sinCandidatos.join(" ni ")} sobre ${scope} ` +
                     "con techo suficiente. Hay que asignar la autoridad antes de solicitar." };
  }

  const code = nextCode(organizationId);
  const payloadStr = payload ? JSON.stringify(payload) : null;
  const hash = payloadStr
    ? require("crypto").createHash("sha256").update(payloadStr).digest("hex")
    : null;

  const id = db.transaction(() => {
    const info = db.prepare(`INSERT INTO authorization_requests
      (request_code, organization_id, subject, request_kind, scope, description,
       amount_minor, currency, payload_json, payload_hash, origin, external_ref,
       requested_by, status, due_at, entity, entity_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'BORRADOR',?,?,?)`)
      .run(code, organizationId, subject, requestKind, scope, description,
           amountMinor, currency, payloadStr, hash, origin, externalRef,
           requestedBy, dueAt, entity, entityId);

    const rid = info.lastInsertRowid;
    // GOS-45 · `due_at` se escribe acá, y antes no se escribía en ninguna parte.
    //
    // EL DEFECTO
    //
    // `createRequest` guardaba el plazo en la tabla PADRE
    // (`authorization_requests.due_at`) y el INSERT de los pasos no lo llevaba.
    // `sweepOverdue` filtra por `s.due_at IS NOT NULL`, así que no encontraba
    // nunca nada: los estados VENCIDO y ESCALADO del paso, y VENCIDA de la
    // solicitud, eran inalcanzables en producción. Comprobado por el auditor:
    // una solicitud con plazo el 1-ene-2020 seguía EN_CURSO y el barrido
    // devolvía `{escalados:0, caducados:0, revisados:0}`.
    //
    // El comentario de `sweepOverdue` dice «el silencio NO aprueba». Era peor
    // que aprobar: la solicitud no se cerraba ni escalaba, se quedaba pendiente
    // para siempre y nadie recibía el aviso.
    //
    // POR QUÉ EL PLAZO DE LA SOLICITUD Y NO UNO POR PASO
    //
    // Un plazo propio por paso —«dos días hábiles cada firma»— es una regla de
    // negocio que no me dijeron, y no la invento. Lo que sí existe ya es el
    // plazo de la solicitud: si la autorización completa vence el día X, cada
    // paso que falte tiene que haber actuado antes del día X. Eso no agrega
    // ninguna regla, solo aplica la que ya estaba.
    //
    // CONSECUENCIA QUE HAY QUE SABER: si la cadena tiene tres pasos, los tres
    // comparten el vencimiento. El primer barrido después del plazo escala al
    // segundo y el siguiente caduca la solicitud, porque el segundo también
    // está vencido. Es la conducta correcta con un plazo único; si el dueño
    // quiere un plazo por paso, es un campo más y una pregunta pendiente.
    const insP = db.prepare(`INSERT INTO authorization_steps
      (request_id, sequence, authority_code, scope, candidates_json, status, due_at)
      VALUES (?,?,?,?,?,?,?)`);

    pasos.forEach((p, i) => insP.run(rid, i + 1, p.authority_code, p.scope,
      JSON.stringify(p.candidates.map(c => ({ id: c.user_id, name: c.name }))),
      p.candidates.length ? "PENDIENTE" : "OMITIDO", dueAt ?? null));

    return rid;
  })();

  return { ok: true, id, request_code: code, steps: pasos.length };
}

// Una solicitud nacida fuera del sistema no se tramita sin su soporte.
//
// Es lo que el propietario pidió, y la razón técnica coincide con la suya: si
// se tramitara sin prueba, el sistema estaría autorizando algo cuya petición
// original no existe en ninguna parte, y no habría contra qué contrastar lo
// autorizado.
function submit({ requestId, userId }) {
  // GOS-83 · Acotado por empresa. Una solicitud de otra empresa responde
  // «no existe»: distinguirlo ya diría que existe y cuánto vale.
  const fs_ = filtroDeUsuario(userId);
  const r = db.prepare(
    `SELECT * FROM authorization_requests WHERE id = ? AND ${fs_.sql}`)
    .get(requestId, ...fs_.params);
  if (!r) return { ok: false, error: "NOT_FOUND" };
  if (r.status !== "BORRADOR") {
    return { ok: false, error: "YA_ENVIADA", status: r.status };
  }

  if (r.origin === "EXTERNA") {
    const n = db.prepare("SELECT COUNT(*) n FROM authorization_evidence WHERE request_id = ?")
                .get(requestId).n;
    if (!n) {
      return { ok: false, error: "SOPORTE_REQUERIDO",
               detail: "Una solicitud que nació fuera del sistema necesita adjuntar " +
                       "la prueba de lo que se pidió: el correo, el oficio o el acta. " +
                       "Sin ella no hay contra qué contrastar lo que se autorice." };
    }
  }

  const fu = filtroDeUsuario(userId);
  db.prepare(
    `UPDATE authorization_requests SET status = 'EN_CURSO' WHERE id = ? AND ${fu.sql}`)
    .run(requestId, ...fu.params);

  // Se avisa al primer paso PENDIENTE, no al paso 1.
  //
  // Un eslabón sin candidatos nace OMITIDO, así que avisar siempre al primero
  // dejaba la solicitud en curso sin que nadie se enterara: esperando en
  // silencio a alguien a quien nunca se le dijo. Es exactamente lo que este
  // módulo existe para evitar.
  const primero = db.prepare(`SELECT sequence FROM authorization_steps
    WHERE request_id = ? AND status = 'PENDIENTE' ORDER BY sequence LIMIT 1`).get(requestId);

  if (!primero) {
    // Todos omitidos: no hay nadie en ningún eslabón. No se deja en curso.
    const fv = filtroDeUsuario(userId);
    db.prepare(`UPDATE authorization_requests SET status = 'VENCIDA', closed_at = ?
      WHERE id = ? AND ${fv.sql}`).run(hoy(), requestId, ...fv.params);
    return { ok: false, error: "SIN_QUIEN_AUTORICE",
             detail: "Ningún eslabón de la cadena tiene a quién pedírselo. " +
                     "Hay que asignar la autoridad antes de volver a enviarla." };
  }

  notifyStep(requestId, primero.sequence);
  return { ok: true, first_step: primero.sequence };
}

function addEvidence({ requestId, kind, reference = null, filename = null,
                       url = null, note = null, userId = null }) {
  // GOS-83 · No se aporta soporte a la solicitud de otra empresa.
  const fe_ = filtroDeUsuario(userId);
  const r = db.prepare(
    `SELECT id FROM authorization_requests WHERE id = ? AND ${fe_.sql}`)
    .get(requestId, ...fe_.params);
  if (!r) return { ok: false, error: "NOT_FOUND" };
  if (!kind) return { ok: false, error: "TIPO_REQUERIDO" };

  const info = db.prepare(`INSERT INTO authorization_evidence
    (request_id, kind, reference, filename, url, note, uploaded_by)
    VALUES (?,?,?,?,?,?,?)`)
    .run(requestId, kind, reference, filename, url, note, userId);
  return { ok: true, id: info.lastInsertRowid };
}

// ─── Avisos ─────────────────────────────────────────────────────────────────

function notifyStep(requestId, sequence) {
  const paso = db.prepare(`SELECT * FROM authorization_steps
    WHERE request_id = ? AND sequence = ?`).get(requestId, sequence);
  if (!paso || paso.status !== "PENDIENTE") return;

  // ALCANCE GLOBAL A PROPOSITO: `notifyStep` es interno y se llama SIEMPRE
  // después de que `submit` o `decide` leyeron la solicitud con el filtro de
  // empresa puesto, dentro de la misma transacción. No recibe usuario porque
  // no decide nada: solo escribe los avisos del paso que acaba de abrirse.
  // Acotarla acá exigiría pasarle un usuario que no usa para nada más.
  const r = db.prepare("SELECT * FROM authorization_requests WHERE id = ?").get(requestId);
  let cand = [];
  try { cand = JSON.parse(paso.candidates_json || "[]"); } catch { cand = []; }

  const ins = db.prepare(`INSERT INTO authority_notices
    (user_id, request_id, step_id, notice_kind, title, body) VALUES (?,?,?,?,?,?)`);

  db.transaction(() => {
    for (const c of cand) {
      ins.run(c.id, requestId, paso.id, "AUTORIZACION_PENDIENTE",
        `Autorización pendiente: ${r.subject}`,
        `${r.request_code} · ${r.description}` +
        (r.amount_minor != null
          ? ` · ${M.format(M.fromMinor(r.amount_minor, r.currency || "COP"))}`
          : ""));
    }
    db.prepare("UPDATE authorization_steps SET notified_at = ? WHERE id = ?")
      .run(hoy(), paso.id);
  })();
}

function pendingFor(userId) {
  // ALCANCE GLOBAL A PROPOSITO: esta consulta ya está acotada por algo más
  // estrecho que la empresa. Un aviso de autoridad va dirigido a UNA persona
  // —`authority_notices.user_id`— y el WHERE exige `n.user_id = ?` con el
  // usuario del token. Nadie ve la bandeja de otro, y menos la de otra
  // empresa: para que un aviso llegara a alguien de otra empresa, el motor
  // habría tenido que elegirlo como aprobador, que es lo que `candidatesFor`
  // decide y no esta consulta.
  //
  // Agregarle `organization_id = ?` no cerraría nada y haría creer que el
  // alcance de la bandeja es por empresa cuando es por PERSONA.
  return db.prepare(`
    SELECT n.*, r.request_code, r.subject, r.request_kind, r.amount_minor,
           r.currency, r.status AS request_status, s.sequence, s.authority_code
      FROM authority_notices n
      JOIN authorization_requests r ON r.id = n.request_id
      LEFT JOIN authorization_steps s ON s.id = n.step_id
     WHERE n.user_id = ? AND n.acted_at IS NULL
       AND r.status = 'EN_CURSO' AND s.status = 'PENDIENTE'
     ORDER BY n.created_at DESC`).all(userId);
}

// ─── Decidir ────────────────────────────────────────────────────────────────

function decide({ requestId, userId, approve, note = null }) {
  // GOS-83 · Acotado por empresa. Decidir sobre la solicitud de otra empresa
  // es aprobar o rechazar un movimiento de dinero ajeno.
  const fd_ = filtroDeUsuario(userId);
  const r = db.prepare(
    `SELECT * FROM authorization_requests WHERE id = ? AND ${fd_.sql}`)
    .get(requestId, ...fd_.params);
  if (!r) return { ok: false, error: "NOT_FOUND" };
  if (r.status !== "EN_CURSO") {
    return { ok: false, error: "NO_ESTA_EN_CURSO", status: r.status };
  }

  // Nadie autoriza lo que él mismo pidió, en ningún eslabón.
  if (Number(r.requested_by) === Number(userId)) {
    return { ok: false, error: "NO_AUTORIZA_LO_PROPIO",
             detail: "Quien solicita no decide su propia solicitud." };
  }

  // ALCANCE COMPROBADO ARRIBA: el paso cuelga de `requestId`, y la solicitud se
  // trajo acotada con `filtroDeUsuario` al comienzo de esta función (GOS-83).
  const paso = db.prepare(`SELECT * FROM authorization_steps
    WHERE request_id = ? AND status = 'PENDIENTE' ORDER BY sequence LIMIT 1`).get(requestId);
  if (!paso) return { ok: false, error: "SIN_PASO_PENDIENTE" };

  const puede = canAuthorize({ userId, authorityCode: paso.authority_code,
                               scope: paso.scope, amountMinor: r.amount_minor,
                               currency: r.currency });
  if (!puede.ok) return { ok: false, ...puede };

  const decision = approve ? "APROBADO" : "RECHAZADO";

  db.transaction(() => {
    db.prepare(`UPDATE authorization_steps SET status = ?, decided_by = ?,
      decided_at = ?, decision_note = ?, on_behalf_of = ? WHERE id = ?`)
      .run(decision, userId, hoy(), note, puede.onBehalfOf, paso.id);

    db.prepare("UPDATE authority_notices SET acted_at = ? WHERE step_id = ? AND user_id = ?")
      .run(hoy(), paso.id, userId);

    if (!approve) {
      // Un rechazo corta la cadena. Seguir preguntando hacia arriba después
      // de un "no" convierte el rechazo en una opinión.
      const fr = filtroDeUsuario(userId);
      db.prepare(`UPDATE authorization_requests SET status = 'RECHAZADA', closed_at = ?
        WHERE id = ? AND ${fr.sql}`).run(hoy(), requestId, ...fr.params);
      db.prepare(`UPDATE authorization_steps SET status = 'OMITIDO'
        WHERE request_id = ? AND status = 'PENDIENTE'`).run(requestId);
    }
  })();

  if (!approve) return { ok: true, decision, request_status: "RECHAZADA" };

  const siguiente = db.prepare(`SELECT * FROM authorization_steps
    WHERE request_id = ? AND status = 'PENDIENTE' ORDER BY sequence LIMIT 1`).get(requestId);

  if (siguiente) {
    notifyStep(requestId, siguiente.sequence);
    return { ok: true, decision, request_status: "EN_CURSO",
             next_step: siguiente.sequence, next_authority: siguiente.authority_code };
  }

  const fa = filtroDeUsuario(userId);
  db.prepare(`UPDATE authorization_requests SET status = 'AUTORIZADA', closed_at = ?
    WHERE id = ? AND ${fa.sql}`).run(hoy(), requestId, ...fa.params);
  return { ok: true, decision, request_status: "AUTORIZADA" };
}

// ─── Vencimiento: el silencio NO aprueba ────────────────────────────────────

function sweepOverdue({ asOf = null } = {}) {
  // GOS-45 · Dos valores distintos a propósito, y antes era uno solo.
  //
  // `limite` es el DÍA de la operación, y es contra lo que se compara el plazo.
  // Con `hoy()` —que en este archivo es el instante en UTC— pasaban las dos
  // cosas que este sistema ya cerró en otras tablas: se comparaba una fecha
  // ('2026-12-07') contra un instante ('2026-12-07 00:14:49'), que por ser
  // prefijo resulta menor y caducaba la solicitud el mismo día de su plazo; y
  // el día venía del reloj del servidor, cinco horas adelantado.
  //
  // «Vence el 7» quiere decir que el 7 todavía se puede firmar: vencido es
  // estrictamente ANTES del día de hoy.
  //
  // `ahora` es el sello de auditoría de cuándo se escaló o caducó. Ese sí va en
  // UTC, como todos los `*_at` del sistema, y no se toca.
  const limite = asOf || fechaLocal.hoy();
  const ahora  = hoy();

  // ALCANCE GLOBAL A PROPOSITO: `sweepOverdue` vence por FECHA las solicitudes
  // de todas las empresas, y eso es lo que tiene que hacer. Es una tarea del
  // sistema, no la acción de una persona: acotarla por empresa dejaría las
  // solicitudes de las demás abiertas para siempre.
  const vencidos = db.prepare(`
    SELECT s.*, r.request_code FROM authorization_steps s
      JOIN authorization_requests r ON r.id = s.request_id
     WHERE s.status = 'PENDIENTE' AND s.due_at IS NOT NULL
       AND ${fechaLocal.diaDeVigenciaSql("s.due_at")} < ?
       AND r.status = 'EN_CURSO'`).all(limite);

  let escalados = 0, caducados = 0;

  for (const s of vencidos) {
    const siguiente = db.prepare(`SELECT * FROM authorization_steps
      WHERE request_id = ? AND sequence > ? AND status = 'PENDIENTE'
      ORDER BY sequence LIMIT 1`).get(s.request_id, s.sequence);

    db.transaction(() => {
      if (siguiente) {
        // Escala. NO se aprueba: se le pide a quien sigue.
        db.prepare(`UPDATE authorization_steps SET status = 'ESCALADO', escalated_at = ?
          WHERE id = ?`).run(ahora, s.id);
        escalados++;
      } else {
        // No hay a quién escalar: caduca. Tampoco se aprueba.
        db.prepare(`UPDATE authorization_steps SET status = 'VENCIDO' WHERE id = ?`).run(s.id);
        // ALCANCE GLOBAL A PROPOSITO: misma razón que la consulta de arriba;
        // es el barrido por fecha de la tarea del sistema.
        db.prepare(`UPDATE authorization_requests SET status = 'VENCIDA', closed_at = ?
          WHERE id = ?`).run(ahora, s.request_id);
        caducados++;
      }
    })();

    if (siguiente) notifyStep(s.request_id, siguiente.sequence);
  }

  return { ok: true, escalados, caducados, revisados: vencidos.length };
}

// ─── Lo autorizado contra lo ejecutado ──────────────────────────────────────
//
// La disputa clásica es "yo autoricé otra cosa". Se resuelve comparando el
// hash de lo que se aprobó contra lo que se fue a ejecutar.
function verifyPayload({ requestId, payload, userId = null }) {
  // GOS-83 · Acotado por empresa: la huella del contenido de una solicitud
  // ajena no se comprueba desde fuera.
  const fp = filtroDeUsuario(userId);
  const r = db.prepare(
    `SELECT payload_hash, status FROM authorization_requests
      WHERE id = ? AND ${fp.sql}`).get(requestId, ...fp.params);
  if (!r) return { ok: false, error: "NOT_FOUND" };
  if (r.status !== "AUTORIZADA") {
    return { ok: false, error: "NO_AUTORIZADA", status: r.status };
  }
  if (!r.payload_hash) {
    return { ok: false, error: "SIN_CONTENIDO_CONGELADO",
             detail: "La solicitud se autorizó sin congelar su contenido, así que " +
                     "no hay contra qué comparar." };
  }

  const hash = require("crypto").createHash("sha256")
    .update(JSON.stringify(payload)).digest("hex");

  if (hash !== r.payload_hash) {
    return { ok: false, error: "CONTENIDO_ALTERADO",
             detail: "Lo que se va a ejecutar no es lo que se autorizó." };
  }
  return { ok: true };
}

// GOS-83 · EL EXPEDIENTE, QUE ERA LA FUGA PRINCIPAL
//
// Esta función recibía UN solo parámetro: el id. No había con qué acotar, así
// que cualquiera con `authority.VER` leía la solicitud de autorización de otra
// empresa —asunto, importe, descripción, quién la pidió— y la cadena completa
// de aprobadores con sus nombres. Es el módulo que gobierna las aprobaciones
// de dinero.
function dossier(requestId, userId = null) {
  const fo = filtroDeUsuario(userId);
  const r = db.prepare(
    `SELECT * FROM authorization_requests WHERE id = ? AND ${fo.sql}`)
    .get(requestId, ...fo.params);
  if (!r) return null;
  return {
    request: r,
    steps: db.prepare(`SELECT s.*, u.name AS decided_by_name, d.name AS on_behalf_of_name
      FROM authorization_steps s
      LEFT JOIN users u ON u.id = s.decided_by
      LEFT JOIN users d ON d.id = s.on_behalf_of
      WHERE s.request_id = ? ORDER BY s.sequence`).all(requestId),
    evidence: db.prepare("SELECT * FROM authorization_evidence WHERE request_id = ?")
                .all(requestId),
  };
}

module.exports = {
  ESTADOS, ORIGENES,
  authoritiesOf, canAuthorize, grantAuthority, revokeAuthority, delegate,
  candidatesFor, buildChain, createRequest, submit, addEvidence,
  notifyStep, pendingFor, decide, sweepOverdue, verifyPayload, dossier,
};
