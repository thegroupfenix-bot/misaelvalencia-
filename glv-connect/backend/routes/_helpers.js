"use strict";
// Andamiaje común de las rutas de módulo.
//
// Existe porque ocho rutas repetían las mismas doce líneas: envolver la
// respuesta, registrar en auditoría, y traducir el `{ ok: false, error }` que
// devuelven los servicios a un código HTTP. Repetirlo ocho veces no solo es
// ruido: hace que una de las ocho acabe respondiendo distinto a las demás.

const db = require("../db/database");
const { registrarSilencio } = require("../utils/silencios");

const ok  = (res, d = {}) => res.json({ ok: true, ...d });
const bad = (res, code, extra = {}) => res.status(400).json({ ok: false, error: code, ...extra });

// La auditoría nunca bloquea una operación: va en try/catch silencioso.
//
// Ese try/catch es correcto —no se detiene un despacho porque falle la
// bitácora— pero durante mucho tiempo estuvo tapando que la inserción
// fallaba en TODAS las llamadas: `entity`, `entity_id`, `user_id` y `details`
// no existían en `audit_log`, y `username` es NOT NULL y no se enviaba. Once
// módulos creían estar dejando rastro y no dejaban ninguno.
//
// Las columnas se añadieron en `db/database.js`. Aquí se completan los dos
// campos que la tabla ya exigía y que el visor de auditoría usa para filtrar:
// `username`, que es obligatorio, y `doc_id`, que es por donde se busca una
// entidad concreta en `GET /audit?doc_id=`.
// ─── GOS-47 · Un solo camino de escritura a la bitácora ─────────────────────
//
// EL DEFECTO
//
// `GET /audit` devolvía `SELECT * FROM audit_log` sin condición de
// organización, y la puerta es nivel 55: cualquier auditor de una empresa del
// grupo leía y FILTRABA el rastro de las otras. Quién creó qué cliente, a
// quién se le concedió qué permiso, qué documento se anuló. El inventario de
// la operación ajena, con buscador.
//
// POR QUÉ NO BASTABA CON ARREGLAR LA CONSULTA
//
// La tabla no tenía `organization_id`. Y había 53 INSERT escritos a mano en 15
// archivos de rutas, cada uno con su propio juego de columnas. Agregar la
// columna a 53 sitios a mano es exactamente lo que este sistema ya pagó caro
// hoy: siete copias de una condición y el arreglo llegando a una.
//
// Así que la escritura pasa por acá, y una prueba de clase
// (`tests/bitacora-un-solo-camino.test.js`) afirma que NINGUNA ruta escribe en
// `audit_log` por su cuenta. Si mañana alguien agrega el insert número 54, la
// prueba lo nombra con archivo y línea. El detector es lo que hace verificable
// la migración: sin él, «las migré todas» es una afirmación de fe.
//
// POR QUÉ LA ORGANIZACIÓN SE LEE DE LA BASE Y NO DEL TOKEN
//
// Lo mismo que hace `tenantScope`, y por la misma razón: si a alguien se le
// cambia la organización, la bitácora tiene que registrar la que tiene ahora y
// no la que tenía cuando entró. Una fila mal atribuida en una bitácora es peor
// que no tener la fila.
function organizacionDe(user) {
  if (!user?.id) return null;
  try {
    const row = db.prepare("SELECT organization_id FROM users WHERE id = ?").get(user.id);
    return row?.organization_id ?? null;
  } catch { return null; }
}

// El escritor único. Acepta los campos que usaban los 53 sitios y rellena el
// resto. `campos` lleva: action (obligatorio), docId, clientId, entity,
// entityId, details, username, ip, organizationId.
//
// POR QUÉ `organizationId` SE PUEDE PASAR A MANO
//
// Normalmente sale de `req.user`, que es lo correcto. Pero hay un momento en
// que el usuario existe y `req.user` todavía no: el INICIO DE SESIÓN. En
// `routes/auth.js` el usuario se acaba de buscar en la base y el middleware de
// autenticación no ha corrido, así que `req.user` es `undefined`.
//
// Lo descubrí porque `tests/audit-shape.test.js` falló: pedía el visor y no
// veía el registro de su propio login. Sin esta vía, los eventos de entrada,
// salida y cambio de contraseña quedaban sin dueño y desaparecían del visor
// del auditor, que es justo lo que más necesita ver.
function usuarioDeLaFila(req, campos) {
  if (campos.organizationId !== undefined) return campos.organizationId;
  return organizacionDe(req?.user);
}

// La organización PROPIA: la que está marcada `kind = 'PROPIA'` en el esquema.
//
// GOS-47 · Para qué sirve, y por qué no es adivinar.
//
// Las acciones del portal público —un KYC enviado, una cotización pedida, una
// solicitud de proveedor— no tienen usuario, así que no tienen organización de
// la que leerla. Dejarlas en NULL es honesto pero le quita a Compliance la
// visibilidad de justo lo que tiene que revisar, y hoy GLV es una sola
// empresa: todo quedaría invisible.
//
// La respuesta no es adivinar: un formulario que llega al SITIO PÚBLICO DE GLV
// es de GLV. Eso no se deduce de los datos del formulario, se sabe por dónde
// entró. Y el esquema ya tiene el precedente: `db/schema/tenancy.js` atribuye
// las filas anteriores a la organización propia, con el motivo escrito —«la
// base en producción se creó para operar GLV».
//
// Si algún día una portuaria alquila módulos y tiene su propio formulario
// público, ese formulario tendrá que decir a qué organización entra. Entonces
// este ayudante deja de servir para ese caso, y es mejor que falle visible a
// que atribuya en silencio.
// ─── GOS-87 · Y AHORA HAY TRES EMPRESAS PROPIAS ────────────────────────────
//
// La nota de arriba anticipaba este momento: «si algún día una portuaria
// alquila módulos y tiene su propio formulario público, ese formulario tendrá
// que decir a qué organización entra». Ya no es hipotético y no hace falta una
// portuaria: el dueño nombró Colombia, Miami y Brasil, y las tres son PROPIAS.
//
// Lo que esto devuelve pasó a ser explícitamente la FUNDADORA —Colombia—, con
// su cuerpo en `services/tenantScope.js`. Sigue siendo la respuesta correcta
// para lo que hoy lo usa: la bitácora de lo que entra por un puente público
// sin usuario, y esos formularios son los de Colombia.
//
// LO QUE HAY QUE HACER CUANDO MIAMI O BRASIL TENGAN SU FORMULARIO: que el
// formulario diga a qué empresa entra, y que este ayudante deje de atribuir.
// Es mejor que falle visible a que atribuya en silencio, igual que decía antes.
//
// La memoria se conserva: se consulta en cada línea de bitácora y el valor no
// cambia en caliente.
const tenantHelper = require("../services/tenantScope");
let propiaEnCache;
function organizacionPropia() {
  if (propiaEnCache !== undefined) return propiaEnCache;
  try {
    propiaEnCache = tenantHelper.organizacionFundadora();
  } catch { propiaEnCache = null; }
  return propiaEnCache;
}
function bitacora(req, campos = {}) {
  try {
    const { action } = campos;
    if (!action) return;
    const ref = campos.docId !== undefined && campos.docId !== null
      ? String(campos.docId) : null;
    db.prepare(`INSERT INTO audit_log
                  (username, action, entity, entity_id, doc_id, client_id,
                   user_id, organization_id, details, ip)
                VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(
        campos.username ?? req?.user?.username ?? "sistema",
        action,
        campos.entity ?? null,
        campos.entityId !== undefined && campos.entityId !== null
          ? String(campos.entityId) : ref,
        ref,
        campos.clientId ?? null,
        req?.user?.id ?? null,
        // Las acciones del portal público y del sistema no tienen usuario, así
        // que no tienen organización. Quedan en NULL y las ve solo el operador
        // de plataforma: es lo correcto, no hay a quién atribuirlas.
        usuarioDeLaFila(req, campos),
        campos.details ? (typeof campos.details === "string"
          ? campos.details : JSON.stringify(campos.details)) : null,
        campos.ip ?? ipDeLaPeticion(req));
  } catch (e) {
    // GOS-263 · El silencio hacia la operación se queda: no se detiene un
    // despacho porque falle la bitácora. El silencio hacia quien diagnostica
    // NO: durante mucho tiempo esta inserción falló en TODAS las llamadas
    // —faltaban columnas y `username` es NOT NULL— y once módulos creían
    // dejar rastro sin dejar ninguno. El `catch` no causó el defecto, lo
    // mantuvo invisible. Ahora queda contado en `utils/silencios`, donde una
    // prueba exige que después de operaciones reales el contador esté en cero.
    registrarSilencio("bitacora", e);
  }
}

// La forma que ya usaban los módulos nuevos. Se conserva la firma para no
// tocar sus llamadas, y ahora delega en el escritor único.
//
// El try/catch silencioso es correcto —no se detiene un despacho porque falle
// la bitácora— pero estuvo tapando que la inserción fallaba en TODAS las
// llamadas: `entity`, `entity_id`, `user_id` y `details` no existían en la
// tabla, y `username` es NOT NULL y no se enviaba. Once módulos creían estar
// dejando rastro y no dejaban ninguno.
function audit(req, action, entity, id, details) {
  bitacora(req, { action, entity, entityId: id, docId: id, details });
}

// Los servicios devuelven `{ ok: false, error, detail }` cuando una regla de
// negocio bloquea. Eso es un 409, no un 400: la petición estaba bien formada,
// lo que no se puede es ejecutarla en el estado actual. Distinguirlo importa
// porque el cliente reintenta un 400 corrigiendo datos y un 409 no.
const CONFLICT = new Set([
  "EVIDENCIA_FALTANTE", "ETAPA_NO_COMPLETA", "SELF_CLOSE_FORBIDDEN",
  "HALAL_KOSHER_EXCLUYENTES", "PLANTA_SIN_REGISTRO", "REGISTRO_VENCIDO",
  "REGISTRO_NO_VIGENTE", "ESPECIE_NO_AUTORIZADA", "CERTIFICADO_VENCIDO",
  "CERTIFICADORA_NO_ACEPTADA", "ACEPTACION_NO_CARGADA", "ACEPTACION_VENCIDA",
  "INVALID_TRANSITION", "TRANSICION_INVALIDA", "ALREADY_NUMBERED",
  "RESOLUTION_EXHAUSTED", "OPERACION_CERRADA", "NOT_FOUND",
  // GOS-97 · Escribir en un expediente cerrado (respuesta 16). Va acá y no en
  // 400 por el mismo motivo que `OPERACION_CERRADA`, que ya estaba: el
  // expediente existe y la petición está bien formada; lo que impide la acción
  // es el ESTADO en que está, y eso es un conflicto, no un cuerpo mal escrito.
  // Es la misma decisión que se tomó y se explicó en el defecto 56.
  "EXPEDIENTE_CERRADO",
]);

// Envuelve un resultado de servicio en una respuesta HTTP.
//
// ─── GOS-336 · `null` es «no existe», no «todo bien» ────────────────────────
//
// Antes, un servicio que devolvía `null` salía por la primera línea y respondía
// **200 con `{ok:true, result:null}`**. La convención del repositorio es que un
// servicio devuelve `null` cuando la entidad no existe O NO ES DE ESTA EMPRESA
// —404 y no 403, para no revelar que existe— y hay 77 `return null` en
// `services/`. O sea que la frontera entre empresas terminaba contestando
// «todo bien» con el cuerpo vacío.
//
// Lo destapó la prueba de aislamiento de la identificación individual:
// `GET /livestock/lots/:ajeno/individuals` respondía 200. Al medir las rutas
// vecinas, `events` y `mortality` hacían lo mismo.
//
// Un cuerpo `{ok:true, result:null}` no es una respuesta útil en ningún caso:
// no lleva dato, y quien lo recibe tiene que adivinar si no encontró nada o si
// no tenía permiso. Por eso el cambio va acá, en el único sitio por donde
// pasan todas, y no ruta por ruta.
function send(res, result) {
  if (result === null || result === undefined) {
    return res.status(404).json({ ok: false, error: "NOT_FOUND",
      detail: "No existe, o no es de esta empresa." });
  }
  if (typeof result !== "object") return ok(res, { result });
  if (result.ok === false) {
    const status = result.error === "NOT_FOUND" ? 404
                 : CONFLICT.has(result.error) ? 409
                 : 400;
    return res.status(status).json(result);
  }
  return res.json(result.ok === true ? result : { ok: true, ...result });
}

// Tope de un `limit` que llega de la URL.
//
// `Number("abc")` es NaN, y un NaN en el LIMIT de SQLite no es un cero: es un
// "datatype mismatch" que sale como 500. El cliente mandó un parámetro malo y
// recibe un error del servidor que no le dice nada. Nueve endpoints lo hacían.
function topeLimite(valor, { porDefecto = 50, maximo = 500 } = {}) {
  const n = Number(valor);
  if (!Number.isFinite(n) || n <= 0) return porDefecto;
  return Math.min(Math.floor(n), maximo);
}

function corrimiento(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

// Atrapa el error de un manejador en lugar de dejar caer el proceso. Un fallo
// en un módulo no debe tumbar el servidor con los otros siete dentro.
//
// Un MoneyError es un dato de entrada que no se puede leer como importe o que
// desborda el entero seguro: eso es culpa de la petición, no del servidor, y
// sale como 400 con el código. Antes salía como 500 y el cliente no tenía
// forma de saber qué número corregir.
function guard(fn) {
  return (req, res, next) => {
    try {
      const r = fn(req, res, next);
      if (r && typeof r.catch === "function") r.catch(e => manejar(e, res, next));
    } catch (e) {
      manejar(e, res, next);
    }
  };
}

function manejar(e, res, next) {
  if (e && e.name === "MoneyError" && !res.headersSent) {
    return res.status(400).json({ ok: false, error: `IMPORTE_${e.code}`, detail: e.detail });
  }
  return next(e);
}

// ─── GOS-32 · La IP que se audita no la pone el cliente ─────────────────────
//
// EL DEFECTO
//
// Diez manejadores hacían:
//
//     (req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim()
//
// Ese encabezado lo manda el cliente, y el valor de más a la izquierda es
// justamente el suyo. Cualquiera podía escribir `X-Forwarded-For: 8.8.8.8` y
// la auditoría de un alta de KYC o de una concesión de permiso quedaba
// apuntando a donde él quisiera.
//
// Verificado antes de reportarlo: la IP solo se REGISTRA, no decide nada en
// ninguno de los diez, así que no era elusión de un control. Era integridad
// forense: el rastro de quién hizo qué, falsificable por quien lo hizo.
//
// POR QUÉ `req.ip` SÍ SIRVE
//
// `server.js` ya tiene `app.set("trust proxy", 1)`, así que Express resuelve
// `req.ip` tomando el salto de confianza correcto del encabezado en lugar del
// primero que venga. Es decir: la pieza buena ya estaba puesta y diez sitios
// la rodeaban leyendo el encabezado crudo.
//
// Si algún día el sistema queda detrás de dos proxies, el número del
// `trust proxy` se cambia en UN sitio y los diez quedan bien. Con el
// encabezado crudo había que acordarse de diez.
function ipDeLaPeticion(req) {
  return req?.ip || "";
}

// ─── Campos numéricos en un PATCH ───────────────────────────────────────────
//
// EL PATRÓN QUE ESTO CORTA
//
// Apareció tres veces el 2026-12-07, en tres archivos distintos, siempre
// igual: el POST valida con cuidado y el PATCH del mismo recurso no valida
// nada. Quien escribió el PATCH armó un bucle sobre una lista de campos
// permitidos —que es buena idea, evita que el cliente escriba columnas que no
// debe— y se le pasó que permitir un campo no es validarlo.
//
// Lo que eso dejaba hacer, medido en esta base:
//
//   un número donde iba texto    SQLite guarda el TEXTO en la columna REAL,
//                                por afinidad, sin una queja. money.js lanza
//                                al leerlo después, así que el error aparece
//                                en otra pantalla y otro día.
//   un negativo                  costos y precios negativos que el POST
//                                rechaza y el PATCH acepta.
//   Infinity                     SQLite lo guarda tal cual.
//   NaN                          SQLite lo guarda como NULL: el valor
//                                desaparece y nadie lo nota.
//
// Es la forma de fallo que más se repite en este sistema: no se cae, acepta,
// y queda incoherente consigo mismo.
//
// `camposNumericos` devuelve el mensaje del primer campo malo, o null. Nombra
// el campo y lo que llegó, porque "datos inválidos" obliga a adivinar entre
// quince campos permitidos.
function camposNumericos(body, campos, { permitirNegativo = false } = {}) {
  for (const campo of campos) {
    const v = body?.[campo];
    // Ausente es legítimo en un PATCH: significa "no lo cambies". Nulo
    // también, cuando la columna lo admite: significa "bórralo".
    if (v === undefined || v === null) continue;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      // `JSON.stringify(Infinity)` y `JSON.stringify(NaN)` devuelven "null",
      // y null es un valor que esta función SÍ acepta: el mensaje diría
      // "llegó null" sobre algo permitido y mandaría a buscar por el lado
      // equivocado. Los no finitos se nombran por su nombre.
      const comoLlego = typeof v === "number" ? String(v) : JSON.stringify(v);
      return `${campo} debe ser un número finito (llegó ${comoLlego}).`;
    }
    if (!permitirNegativo && v < 0) return `${campo} no puede ser negativo.`;
  }
  return null;
}

// ─── GOS-246 · EL LECTOR DE CIFRAS DEL CUERPO, PARA TODAS LAS RUTAS ─────────
//
// Nació dentro de `routes/vessel-charter.js` en GOS-245 y sube acá porque el
// barrido de cifras alcanza a cuarenta y cinco escrituras más en otros
// módulos. Dejarlo abajo obligaría a copiarlo, y una regla copiada es la que se
// arregla en un sitio y no en el otro —el defecto que el propio GOS-245 cerró
// entre dos rutas del mismo archivo—.
//
// QUÉ RECHAZA, Y POR QUÉ NO ADIVINA
//
// Quien teclea cifras en Colombia escribe «25.000» para veinticinco mil, y
// `Number("25.000")` es 25. Sin moneda que diga la convención no hay nada con
// qué decidir, así que la salida correcta no es adivinar: es negarse y decir
// cómo escribirlo. Eso lo hace `utils/cifras.leerCifra`; esto es su envoltorio
// para un cuerpo de petición completo.
//
// POR QUÉ NO ES `camposNumericos`, QUE ESTÁ JUSTO ARRIBA
//
// `camposNumericos` exige un número de JavaScript y rechaza TODA cadena. Las
// pantallas de GOS mandan lo que da un `<input>`, que es cadena siempre, así
// que aplicarlo a un alta rompería la pantalla. Éste acepta "25000" y "12.5",
// rechaza lo ambiguo y lo que no es número, y CONVIERTE: la columna numérica no
// vuelve a recibir texto, que es la mitad del defecto que no se ve —SQLite
// acepta texto en una columna REAL por afinidad de tipos—.
//
// Devuelve `{ ok: true, vals }` con los valores ya convertidos, o
// `{ ok: false, error }` listo para responder 400 nombrando el campo.
const cifras = require("../utils/cifras");

function cifrasDelCuerpo(body, campos) {
  const vals = {};
  for (const [campo, opciones] of Object.entries(campos)) {
    // `permitirCero` viene en verdadero por omisión porque en este sistema el
    // cero informado es un dato: una comisión del 0 %, una tolerancia del 0 %,
    // un descuento de cero. Convertirlo en nulo diría «no se informó» sobre
    // algo que sí se informó.
    const r = cifras.leerCifra(body?.[campo], campo, { permitirCero: true, ...opciones });
    if (!r.ok) return { ok: false, error: r };
    vals[campo] = r.value;
  }
  return { ok: true, vals };
}

// ─── GOS-341 · La llave del superusuario funciona Y DEJA MARCA ───────────────
//
// Tres rutas bloquean que quien crea algo lo apruebe —orden de cargue, tarifa,
// liquidación— y las tres exceptúan al superusuario:
//
//     if (x.created_by === req.user.id && req.user.role !== "SUPER_ADMIN")
//
// La excepción es COHERENTE con la decisión del dueño (su respuesta 16: «solo
// un superusuario podrá hacerlo»), así que no se quita. Lo que estaba mal es
// que la aprobación resultante queda en la bitácora **idéntica** a una
// aprobación legítima de una segunda persona: `TARIFF_APPROVE`,
// `LOADING_ORDER_AUTHORIZE`, sin una sola palabra sobre que el que aprobó es el
// que cargó.
//
// El dato es DERIVABLE —`created_by` y `approved_by` están los dos en la
// fila— y nadie lo deriva. Esta es la clase que el repositorio lleva todo el
// proyecto cerrando: un hecho que el sistema sabe y no dice. La segregación de
// funciones existe para que un control quede por escrito; una excepción que no
// se distingue de la regla no deja nada por escrito.
//
// Es el mismo patrón de GOS-97, donde el superusuario sí puede tocar un
// expediente cerrado y la marca —`EVIDENCIA_TRAS_CIERRE`— queda con su nombre.
//
// Devuelve `{}` cuando no hubo autoaprobación, para poder esparcirlo sin
// condicionales en cada sitio.
function marcaDeAutoaprobacion(creadorId, req) {
  if (creadorId == null || req?.user?.id == null) return {};
  if (Number(creadorId) !== Number(req.user.id)) return {};
  return {
    autoaprobacion: true,
    // El rol con el que pasó, porque el día que la excepción se amplíe a otro
    // rol hay que poder ver cuál la usó sin leer el código de ese día.
    autoaprobacion_rol: req.user.role ?? null,
    aviso_autoaprobacion:
      "Quien creó esto es quien lo aprobó. Pasó por la excepción del " +
      "superusuario, que existe a propósito; queda anotado porque una " +
      "excepción que no se distingue de la regla no deja ningún control por " +
      "escrito.",
  };
}

module.exports = { ok, bad, audit, bitacora, organizacionPropia, send, guard, CONFLICT, topeLimite,
                   corrimiento, camposNumericos, cifrasDelCuerpo, ipDeLaPeticion,
                   marcaDeAutoaprobacion };
