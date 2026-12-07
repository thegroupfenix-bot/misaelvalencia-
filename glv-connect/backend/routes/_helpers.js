"use strict";
// Andamiaje común de las rutas de módulo.
//
// Existe porque ocho rutas repetían las mismas doce líneas: envolver la
// respuesta, registrar en auditoría, y traducir el `{ ok: false, error }` que
// devuelven los servicios a un código HTTP. Repetirlo ocho veces no solo es
// ruido: hace que una de las ocho acabe respondiendo distinto a las demás.

const db = require("../db/database");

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
function audit(req, action, entity, id, details) {
  try {
    const ref = String(id ?? "");
    db.prepare(`INSERT INTO audit_log
                  (username, action, entity, entity_id, doc_id, user_id, details, ip)
                VALUES (?,?,?,?,?,?,?,?)`)
      .run(req.user?.username ?? "sistema", action, entity, ref, ref,
           req.user?.id ?? null,
           details ? JSON.stringify(details) : null,
           ipDeLaPeticion(req));
  } catch { /* la auditoría nunca bloquea */ }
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
]);

// Envuelve un resultado de servicio en una respuesta HTTP.
function send(res, result) {
  if (!result || typeof result !== "object") return ok(res, { result });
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

module.exports = { ok, bad, audit, send, guard, CONFLICT, topeLimite, corrimiento,
                   camposNumericos, ipDeLaPeticion };
