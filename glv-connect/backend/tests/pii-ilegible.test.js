"use strict";
// ─── GOS-148 · UN DATO QUE NO SE PUEDE DESCIFRAR LO DICE ────────────────────
//
// EL DEFECTO, MEDIDO
//
// Con la clave equivocada, `decrypt` devolvía EL TEXTO CIFRADO tal cual. Así
// que la pantalla del cliente mostraría su KYC como `base64.base64.base64` y
// la cédula escaneada llegaría al documento como un churro, sin que nadie
// supiera por qué: el sistema se vería ROTO en vez de decir qué pasó.
//
// No es hipotético: pasa con una clave rotada, una mal copiada, o una
// restauración hecha con la clave de otro ambiente. Y con la base efímera, una
// restauración es justo lo que va a ocurrir.
//
// LO QUE ESTA PRUEBA DEFIENDE EN LOS DOS SENTIDOS
//
// Que un dato ilegible se nombre, Y que un dato LEGÍTIMO con puntos no se
// marque como ilegible. Lo segundo importa igual: «Transportes Ltda. S.A.S.
// Bogotá» tiene tres partes al partir por puntos, y marcarlo como cifrado roto
// sería peor que el defecto original.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pii-ilegible";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");

const CLAVE_A = "a".repeat(64);
const CLAVE_B = "b".repeat(64);

function conClave(clave, fn) {
  const antes = process.env.PII_ENCRYPTION_KEY;
  process.env.PII_ENCRYPTION_KEY = clave;
  try { return fn(); }
  finally {
    if (antes === undefined) delete process.env.PII_ENCRYPTION_KEY;
    else process.env.PII_ENCRYPTION_KEY = antes;
  }
}

const pii = require("../utils/piiCrypto");

describe("Un dato cifrado que no se puede leer lo dice", () => {

test("GOS-148: con la clave equivocada devuelve un marcador, no el churro", () => {
  const cifrado = conClave(CLAVE_A, () => pii.encrypt("Misael Valencia, cédula 12.345.678"));
  assert.ok(cifrado.includes("."), "el cifrado tiene la forma de tres partes");

  const leido = conClave(CLAVE_B, () => pii.decrypt(cifrado));
  assert.equal(leido, pii.ILEGIBLE);
  assert.match(leido, /no se puede leer/,
    "el marcador tiene que ser legible para una persona, no un código");
  assert.equal(leido.includes("."), false,
    "y no puede traer el texto cifrado adentro: eso es lo que se veía antes");
});

test("GOS-148: con la clave correcta sigue leyéndose, que es el piso", () => {
  const cifrado = conClave(CLAVE_A, () => pii.encrypt("Dato de prueba"));
  assert.equal(conClave(CLAVE_A, () => pii.decrypt(cifrado)), "Dato de prueba");
});

test("GOS-148: un texto LEGÍTIMO con puntos NO se marca como ilegible", () => {
  // La mitad que protege lo que funciona. Estos valores tienen tres partes al
  // partir por puntos y no son cifrados.
  for (const v of ["Transportes Ltda. S.A.S. Bogota",
                   "a.b.c",
                   "www.transportes.com",
                   "12.345.678"]) {
    const leido = conClave(CLAVE_B, () => pii.decrypt(v));
    assert.equal(leido, v, `«${v}» se marcó como ilegible y no lo es`);
  }
});

test("GOS-148: el dato guardado antes del cifrado se devuelve tal cual", () => {
  // Sin puntos: es texto de cuando no había cifrado. Conducta que no cambia.
  assert.equal(conClave(CLAVE_B, () => pii.decrypt("Juan Perez")), "Juan Perez");
  assert.equal(pii.decrypt(null), null);
  assert.equal(pii.decrypt(""), "");
});

test("GOS-148: el hecho queda en la bitácora, una vez y no por fila", () => {
  // Una lista de doscientos clientes con la clave equivocada produciría
  // doscientas filas por cada carga de pantalla, y una bitácora inundada es una
  // bitácora que nadie lee.
  // NO se borran las filas antes de medir, y eso es a propósito: el límite es
  // de DIEZ MINUTOS y la primera prueba de este archivo ya gastó el aviso.
  //
  // Mi primera versión borraba la tabla y esperaba una fila nueva; recibió cero
  // y acusé al código. El código estaba bien: el límite estaba funcionando y la
  // prueba peleaba contra él. Lo que hay que medir es justo eso —que
  // VEINTICINCO lecturas más no agreguen filas— y no hace falta ninguna puerta
  // de prueba para medirlo.
  const cifrado = conClave(CLAVE_A, () => pii.encrypt("Otro dato"));
  conClave(CLAVE_B, () => { for (let i = 0; i < 25; i++) pii.decrypt(cifrado); });

  const filas = db.prepare(
    "SELECT details FROM audit_log WHERE action = 'PII_ILEGIBLE'").all();
  assert.equal(filas.length, 1,
    `las lecturas ilegibles de este archivo dejaron ${filas.length} filas: con ` +
    "una por fila la bitácora se inunda y nadie la lee");
  const d = JSON.parse(filas[0].details);
  assert.match(d.nota, /sigue intacto/,
    "el registro tiene que decir que el dato NO se perdió: con la clave " +
    "correcta vuelve a leerse");
  assert.match(d.nota, /PII_ENCRYPTION_KEY/, "y qué revisar");
});

test("GOS-148: `pareceCifrado` reconoce la forma que produce `encrypt`", () => {
  // El piso del discriminador: si dejara de reconocer la forma real, todo
  // dato ilegible se devolvería como antes y la prueba de arriba pasaría
  // midiendo nada.
  const cifrado = conClave(CLAVE_A, () => pii.encrypt("x"));
  assert.equal(pii.pareceCifrado(cifrado), true);
  assert.equal(pii.pareceCifrado("Transportes Ltda. S.A.S. Bogota"), false);
  assert.equal(pii.pareceCifrado("a.b.c"), false);
});

});
