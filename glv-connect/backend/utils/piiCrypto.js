"use strict";

const crypto = require("crypto");

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

// Validates that the key is exactly 64 lowercase/uppercase hex characters (32 bytes).
// A 64-char string of non-hex characters (e.g. "zzzz...") would pass a length-only
// check but produce a 0-filled or truncated key — so we require a valid hex pattern.
const HEX_64_RE = /^[0-9a-f]{64}$/i;

function getKey() {
  const hex = process.env.PII_ENCRYPTION_KEY;
  if (!hex || !HEX_64_RE.test(hex)) {
    throw new Error(
      "PII_ENCRYPTION_KEY must be a 64-char hexadecimal string (32 bytes). " +
      "Generate with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\""
    );
  }
  return Buffer.from(hex, "hex");
}

function encrypt(plaintext) {
  if (!plaintext) return plaintext;
  const key = getKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return iv.toString("base64") + "." + encrypted.toString("base64") + "." + tag.toString("base64");
}

// ─── GOS-148 · UN DATO QUE NO SE PUEDE DESCIFRAR LO DICE ────────────────────
//
// LO QUE MEDÍ
//
// Con la clave equivocada, `decrypt` devolvía EL TEXTO CIFRADO tal cual:
//
//   decrypt("nxfTnuPCzGavzuB0.nx+PNbFDwTcH…")
//     ->   "nxfTnuPCzGavzuB0.nx+PNbFDwTcH…"
//
// Así que la pantalla del cliente mostraría su KYC como
// `base64.base64.base64`, y la cédula escaneada llegaría al documento como un
// churro. Nadie sabría POR QUÉ: el sistema se vería roto en vez de decir qué
// pasó. Pasa con una clave rotada, una mal copiada o una restauración hecha
// con la clave de otro ambiente.
//
// LAS DOS SALIDAS QUE NO TOMÉ, Y POR QUÉ
//
// LANZAR no: una lectura que revienta tumba la pantalla entera por un campo, y
// la lista de clientes dejaría de cargar por un solo KYC ilegible.
//
// DEVOLVER VACÍO tampoco: «no hay dato» y «hay un dato que no puedo leer» son
// cosas distintas, y confundirlas hace que alguien vuelva a capturar un KYC
// que ya existe.
//
// LO QUE SÍ: un marcador legible, y el hecho ANOTADO. El dato cifrado sigue
// intacto en la base —esto no borra nada— así que con la clave correcta vuelve
// a leerse.
//
// EL VALOR SIN PUNTOS SE SIGUE DEVOLVIENDO TAL CUAL, y eso no cambia: son los
// datos guardados ANTES de que existiera el cifrado, y son texto legítimo.
const ILEGIBLE = "[dato cifrado: no se puede leer con la clave actual]";

function pareceCifrado(valor) {
  const p = String(valor).split(".");
  if (p.length !== 3) return false;
  // Las tres partes tienen que ser base64 de los tamaños que produce `encrypt`:
  // un nombre con dos puntos —«Ltda. S.A.S. Bogotá»— tiene tres partes y NO es
  // un cifrado. Sin esta comprobación, un dato legítimo quedaría marcado como
  // ilegible, que es peor que el defecto.
  const b64 = /^[A-Za-z0-9+/]+={0,2}$/;
  if (!p.every(x => b64.test(x))) return false;
  try {
    return Buffer.from(p[0], "base64").length === IV_LENGTH
        && Buffer.from(p[2], "base64").length === TAG_LENGTH;
  } catch {
    return false;
  }
}

function decrypt(ciphertext) {
  if (!ciphertext) return ciphertext;
  if (!ciphertext.includes(".")) return ciphertext;
  const parts = ciphertext.split(".");
  if (parts.length !== 3) return ciphertext;
  try {
    const key = getKey();
    const iv = Buffer.from(parts[0], "base64");
    const encrypted = Buffer.from(parts[1], "base64");
    const tag = Buffer.from(parts[2], "base64");
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return decipher.update(encrypted) + decipher.final("utf8");
  } catch (e) {
    // Si NO tiene forma de cifrado, es un dato legítimo con puntos y se
    // devuelve como siempre: «Transportes Ltda. S.A.S. Bogotá» no es un fallo.
    if (!pareceCifrado(ciphertext)) return ciphertext;
    anotarIlegible(e?.message);
    return ILEGIBLE;
  }
}

// El hecho queda escrito UNA VEZ CADA DIEZ MINUTOS, no por fila.
//
// Una lista de doscientos clientes con la clave equivocada produciría
// doscientas filas de bitácora por cada carga de pantalla, y una bitácora
// inundada es una bitácora que nadie lee. Lo que importa es que el hecho
// conste, no cuántas veces.
let ultimoAviso = 0;
function anotarIlegible(detalle) {
  const ahora = Date.now();
  if (ahora - ultimoAviso < 600000) return;
  ultimoAviso = ahora;
  try {
    // Dentro de la función: `routes/_helpers` requiere la base, y este archivo
    // lo cargan módulos que corren durante el arranque.
    const { bitacora } = require("../routes/_helpers");
    bitacora(null, { action: "PII_ILEGIBLE", entity: "pii",
      details: { motivo: "La clave actual no descifra un dato guardado",
                 detalle: detalle ?? null,
                 nota: "El dato sigue intacto en la base: con la clave correcta " +
                       "vuelve a leerse. Revise PII_ENCRYPTION_KEY." } });
  } catch { /* la bitácora nunca detiene una lectura */ }
}

function isConfigured() {
  const hex = process.env.PII_ENCRYPTION_KEY;
  return !!(hex && HEX_64_RE.test(hex));
}

// ─── GOS-31 · La guarda, en UN solo sitio ───────────────────────────────────
//
// EL DEFECTO
//
// El cifrado es condicional por todo el sistema:
// `pii.isConfigured() ? pii.encrypt(x) : x`. Tres rutas se protegían con un
// 503 en producción —clients.js, quotes.js, suppliers.js— y tres NO:
//
//   registration.js   el formulario público completo y el kyc_data del
//                     cliente nuevo
//   client-portal.js  el kyc_data que edita el propio cliente
//   documents.js      client_id_doc_b64, el DOCUMENTO DE IDENTIDAD escaneado
//
// Sin `PII_ENCRYPTION_KEY`, todo eso se escribía en texto plano y no pasaba
// nada. Y el camino de `registration.js` es justamente el público: cualquiera
// que llene el formulario desde internet.
//
// La guarda no faltaba en el sistema: faltaba en tres de seis caminos. Es el
// mismo patrón que ya apareció tres veces hoy con las validaciones de PATCH, y
// por eso va acá y no copiada una cuarta vez.
//
// POR QUÉ 503 Y NO SEGUIR EN CLARO
//
// Guardar la cédula escaneada de una persona en texto plano no es un problema
// del sistema: es un problema de esa persona, y no se puede deshacer. Que el
// formulario no funcione se arregla con una variable de entorno; que los
// documentos de identidad de medio año estén en claro, no.
//
// Devuelve true si ya respondió, para que la ruta haga `if (...) return;`.
function bloqueaSinCifrado(res, queDato = "datos personales") {
  const esProd = (process.env.NODE_ENV || "").toLowerCase() === "production";
  if (!esProd || isConfigured()) return false;
  console.error(`[pii] PII_ENCRYPTION_KEY no configurada en producción — ` +
                `se rechaza guardar ${queDato} en texto plano`);
  res.status(503).json({
    error: "Servicio temporalmente no disponible. Contacte a soporte.",
  });
  return true;
}

module.exports = { encrypt, decrypt, isConfigured, bloqueaSinCifrado,
                   ILEGIBLE, pareceCifrado };
