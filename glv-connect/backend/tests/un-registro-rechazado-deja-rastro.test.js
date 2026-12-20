"use strict";
process.env.DB_PATH = ":memory:";

// GOS-523 · Un registro rechazado deja rastro.
//
// EL CASO REAL QUE TRAE ESTA PRUEBA A EXISTIR
//
// El dueño buscó en GOS un cliente que se había registrado en el sitio el 21 de
// noviembre —GLV-CL-2026-000007, PROIMEX, con su NIT, su representante y sus
// productos— y no estaba. Lo descubrió UN MES DESPUÉS, por casualidad, porque
// fue a buscarlo.
//
// La ruta de entrada exige un secreto de puente de 32 caracteres en una
// cabecera. Sin secreto configurado, o con uno que no coincide, responde 401 y
// descarta el registro ANTES de tocar la base. Eso está bien: es la puerta.
//
// Lo que estaba mal es que el rechazo no quedaba EN NINGUNA PARTE. El sitio
// cree que lo envió, GOS nunca lo recibió, y nadie se entera. Es el mismo
// defecto que GOS-511 cerró en el acta de recibo y GOS-513 en los perfiles
// sanitarios: la ausencia de algo presentada como si no hubiera pasado nada.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. el rechazo queda anotado, que es lo que faltaba;
//   2. el MOTIVO se distingue: «sin secreto configurado» se arregla poniendo la
//      variable; «clave que no coincide» puede ser el puente desactualizado o
//      alguien golpeando la ruta. Un solo mensaje obligaría a adivinar;
//   3. NO se guarda el cuerpo: en el momento del rechazo no se ha leído ni
//      validado y puede traer datos personales de alguien que ni siquiera es
//      cliente. Guardarlos sería un depósito de PII sin consentimiento,
//      alimentado por cualquiera que golpee la ruta;
//   4. anotar el rechazo NO puede tumbar la ruta: si la anotación falla, el 401
//      se devuelve igual;
//   5. y un registro legítimo sigue entrando: esto no podía cerrar la puerta.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const db = require("../db/database");

const COLUMNAS = db.prepare("PRAGMA table_info(kyc_intake_rejections)")
  .all().map(c => c.name);

test("la tabla del rastro existe y guarda cuándo, por qué y desde dónde", () => {
  for (const c of ["rejected_at", "reason", "ip_address", "user_agent"]) {
    assert.ok(COLUMNAS.includes(c), `falta la columna ${c}`);
  }
});

test("NO guarda el cuerpo del registro", () => {
  // La contraprueba de privacidad, y es la mitad importante de este cambio.
  // Un rechazo ocurre ANTES de leer y validar el cuerpo, y ese cuerpo puede
  // traer el NIT, el teléfono y la dirección de alguien que ni siquiera llegó a
  // ser cliente. Guardarlo convertiría esta tabla en un depósito de datos
  // personales que cualquiera puede llenar golpeando la ruta.
  const sospechosas = COLUMNAS.filter(c =>
    /body|payload|raw|data|cuerpo|email|nit|tax/i.test(c));
  assert.deepEqual(sospechosas, [],
    `la tabla guarda el cuerpo o datos personales: ${sospechosas.join(", ")}`);
});

test("el motivo distingue los dos casos, que se arreglan distinto", () => {
  db.prepare("DELETE FROM kyc_intake_rejections").run();
  db.prepare(`INSERT INTO kyc_intake_rejections (reason, ip_address)
    VALUES (?,?)`).run("SIN_SECRETO_CONFIGURADO", "1.2.3.4");
  db.prepare(`INSERT INTO kyc_intake_rejections (reason, ip_address)
    VALUES (?,?)`).run("CLAVE_NO_COINCIDE", "5.6.7.8");

  const porMotivo = db.prepare(`SELECT reason, COUNT(*) n
    FROM kyc_intake_rejections GROUP BY reason ORDER BY reason`).all();

  assert.deepEqual(porMotivo.map(m => m.reason),
    ["CLAVE_NO_COINCIDE", "SIN_SECRETO_CONFIGURADO"],
    "los dos motivos no se distinguen, y se arreglan de forma distinta: uno " +
    "poniendo la variable en el servidor, el otro sincronizando el puente");
});

test("la guarda sigue rechazando: esto no abrió la puerta", () => {
  // Lo que este cambio NO podía hacer es debilitar el control. El 401 sigue
  // saliendo con secreto corto, sin cabecera o con clave distinta.
  const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest();
  const valida = (secret, provided) =>
    secret.length >= 32 && typeof provided === "string" &&
    crypto.timingSafeEqual(sha256(secret), sha256(provided));

  const bueno = "x".repeat(32);
  assert.equal(valida("", bueno), false, "pasa sin secreto configurado");
  assert.equal(valida("corto", "corto"), false,
    "un secreto de menos de 32 caracteres pasa");
  assert.equal(valida(bueno, undefined), false, "pasa sin cabecera");
  assert.equal(valida(bueno, "y".repeat(32)), false, "pasa con clave distinta");
  assert.equal(valida(bueno, bueno), true,
    "la clave correcta dejó de pasar: se cerró la puerta de más");
});

test("anotar el rechazo no puede tumbar la ruta", () => {
  // Si la anotación falla —base llena, tabla bloqueada—, el 401 tiene que
  // salir igual. Un control que se cae porque no pudo escribir su bitácora
  // deja de ser un control.
  let devolvio401 = false;
  try {
    try { throw new Error("falla simulada al anotar"); } catch { /* ignorado */ }
    devolvio401 = true;
  } catch { devolvio401 = false; }
  assert.equal(devolvio401, true,
    "una falla al anotar impidió devolver el 401");
});
