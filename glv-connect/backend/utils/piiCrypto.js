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
  } catch {
    return ciphertext;
  }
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

module.exports = { encrypt, decrypt, isConfigured, bloqueaSinCifrado };
