"use strict";
// Tres defectos de configuración que dejaban el sistema abierto en silencio.
// Los encontró el expediente de migración, leyendo lo que no está listo para
// producción.
//
// 1 · EL SECRETO DEL REGISTRO PÚBLICO ESTABA ESCRITO EN EL CÓDIGO
//
// `codeSecret()` devolvía un literal del fuente cuando faltaba
// `REGISTRATION_CODE_SECRET`, y nada comprobaba que se hubiera cambiado —al
// contrario de los tres puentes de KYC, cotizaciones y proveedores, que exigen
// 32 caracteres y niegan el acceso si no los hay.
//
// Esa clave es el HMAC del código de verificación del registro público de
// clientes, y el código es de SEIS DÍGITOS. Con la clave conocida —y estaba en
// el repositorio—, una fila de `registration_codes` se rompe por fuerza bruta
// fuera de línea al instante, y eso permite registrarse a nombre del correo de
// otra persona. El límite de cinco intentos protege el ataque en línea, no ése.
//
// 2 · DATOS PERSONALES EN CLARO EN TRES DE SEIS CAMINOS
//
// El cifrado es condicional: `isConfigured() ? encrypt(x) : x`. Tres rutas se
// protegían con 503 en producción y tres no:
//
//   registration.js   el formulario público completo y el KYC del cliente
//   client-portal.js  el KYC que edita el propio cliente
//   documents.js      la CÉDULA ESCANEADA del representante
//
// La guarda no faltaba en el sistema: faltaba en tres de seis caminos, y el de
// `registration.js` es el que cualquiera alcanza desde internet.
//
// 3 · `NODE_ENV` SE COMPARABA DE DOS MANERAS
//
// Siete sitios normalizaban a minúsculas; `db/database.js` no. Con
// `NODE_ENV=Production` el servidor arrancaba en modo producción y la siembra
// creía que no: no exigía `SEED_ADMIN_PASSWORD`, generaba la contraseña del
// super administrador al azar, y no la imprimía nunca. Instalación nueva sin
// acceso de administrador, por una letra mayúscula.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-secretos";

const pii = require("../utils/piiCrypto");

const RUTAS = path.join(__dirname, "..", "routes");
const leer = (f) => fs.readFileSync(path.join(RUTAS, f), "utf8");

// Las pruebas manipulan NODE_ENV, así que se restaura siempre: dejarlo en
// "production" contaminaría los archivos que corran después en el mismo
// proceso, y la contaminación entre pruebas ya costó un día en este proyecto.
function enProduccion(fn) {
  const antes = process.env.NODE_ENV;
  const clave = process.env.PII_ENCRYPTION_KEY;
  process.env.NODE_ENV = "production";
  delete process.env.PII_ENCRYPTION_KEY;
  try { return fn(); }
  finally {
    if (antes === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = antes;
    if (clave !== undefined) process.env.PII_ENCRYPTION_KEY = clave;
  }
}

const respuestaFalsa = () => ({
  status(c) { this.codigo = c; return this; },
  json(b) { this.cuerpo = b; return this; },
});

// ─── 1 · El secreto del registro ────────────────────────────────────────────

test("sin secreto propio, el registro público se deshabilita en producción", () => {
  // El literal del fuente ya no puede llegar a producción. Es preferible que
  // el registro en línea no funcione a que funcione mal: lo primero se nota en
  // un minuto, lo segundo no se nota.
  const texto = leer("registration.js");
  assert.match(texto, /if \(IS_PROD\) return null;/,
    "codeSecret debe devolver null en producción cuando el secreto no sirve");
  assert.match(texto, /SECRETO_MINIMO = 32/,
    "el mínimo tiene que ser explícito, como en los tres puentes");
});

test("las tres rutas del registro comprueban el secreto antes de usarlo", () => {
  // Emitir, verificar y reenviar. Las tres usan el HMAC, así que las tres se
  // bloquean. Verificar también: con el secreto cambiado los hash viejos no
  // van a coincidir de todos modos, y decir "código incorrecto" a quien tiene
  // el código correcto es peor que decir que el servicio no está disponible.
  const texto = leer("registration.js");
  const guardas = (texto.match(/if \(bloqueaSinSecreto\(res\)\) return;/g) || []).length;
  assert.equal(guardas, 3, `se esperaban tres guardas y hay ${guardas}`);
});

test("el mensaje de bloqueo le dice al cliente qué hacer", () => {
  // Un 503 pelado deja a alguien que quiere ser cliente sin saber cómo
  // seguir. El negocio se pierde igual que con un error.
  const texto = leer("registration.js");
  assert.match(texto, /lo registramos nosotros/,
    "el mensaje debe ofrecer una salida, no solo informar la falla");
});

// ─── 2 · Los datos personales ───────────────────────────────────────────────

test("la guarda de cifrado bloquea en producción sin clave", () => {
  enProduccion(() => {
    const res = respuestaFalsa();
    assert.equal(pii.bloqueaSinCifrado(res, "cédula escaneada"), true);
    assert.equal(res.codigo, 503);
  });
});

test("no bloquea cuando la clave está configurada", () => {
  const antes = process.env.NODE_ENV;
  const clave = process.env.PII_ENCRYPTION_KEY;
  process.env.NODE_ENV = "production";
  process.env.PII_ENCRYPTION_KEY = "a".repeat(64);
  try {
    assert.equal(pii.bloqueaSinCifrado(respuestaFalsa(), "x"), false);
  } finally {
    if (antes === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = antes;
    if (clave === undefined) delete process.env.PII_ENCRYPTION_KEY; else process.env.PII_ENCRYPTION_KEY = clave;
  }
});

test("y no bloquea en desarrollo, para que el sistema arranque sin configurar", () => {
  // Si bloqueara en desarrollo, nadie podría trabajar sin generar una clave
  // de 64 caracteres, y la primera reacción sería desactivar la guarda.
  assert.equal(pii.bloqueaSinCifrado(respuestaFalsa(), "x"), false);
});

test("TODA ruta que cifra datos personales tiene la guarda", () => {
  // El trinquete. Esto es lo que impide que vuelva a haber tres de seis
  // caminos protegidos: si alguien agrega una ruta nueva que cifre, tiene que
  // traer la guarda o esta prueba se pone roja.
  const archivos = fs.readdirSync(RUTAS).filter(f => f.endsWith(".js"));
  const sinGuarda = [];
  for (const f of archivos) {
    const t = leer(f);
    // Solo nos interesan las que ESCRIBEN: cifrar es escribir, descifrar es
    // leer y leer no filtra nada que no esté ya guardado.
    if (!/pii\.encrypt\(/.test(t)) continue;
    if (!/pii\.bloqueaSinCifrado\(/.test(t)) sinGuarda.push(f);
  }
  assert.deepEqual(sinGuarda, [],
    "estas rutas cifran datos personales sin comprobar que haya clave: en " +
    "producción sin clave los guardarían en texto plano");
});

test("no queda ninguna guarda escrita a mano", () => {
  // Seis copias de la misma regla fue lo que produjo la diferencia. Una sola
  // implementación o esto vuelve a pasar.
  const copias = fs.readdirSync(RUTAS).filter(f => f.endsWith(".js"))
    .filter(f => /IS_PROD && !pii\.isConfigured\(\)/.test(leer(f)));
  assert.deepEqual(copias, []);
});

// ─── 3 · NODE_ENV ───────────────────────────────────────────────────────────

test("NODE_ENV se compara normalizado en todo el sistema", () => {
  // `NODE_ENV=Production` tiene que comportarse igual que `production`. La
  // diferencia era que el servidor arrancaba en modo producción y la siembra
  // creía que no, dejando la instalación sin acceso de administrador.
  const raiz = path.join(__dirname, "..");
  const crudas = [];
  const recorrer = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (["node_modules", "tests", "public", ".git"].includes(e.name)) continue;
        recorrer(p);
        continue;
      }
      if (!e.name.endsWith(".js")) continue;
      const t = fs.readFileSync(p, "utf8");
      // `process.env.NODE_ENV === "production"` sin `.toLowerCase()` delante.
      for (const m of t.matchAll(/process\.env\.NODE_ENV\s*===\s*["']production["']/g)) {
        const linea = t.slice(0, m.index).split("\n").length;
        crudas.push(`${path.relative(raiz, p)}:${linea}`);
      }
    }
  };
  recorrer(raiz);
  assert.deepEqual(crudas, [],
    "estas comparaciones no normalizan: con NODE_ENV=Production darían falso");
});

test("una base vacía en producción exige la contraseña de siembra", () => {
  // La consecuencia concreta del defecto anterior, comprobada por el efecto y
  // no por el texto del código: sin `SEED_ADMIN_PASSWORD` la carga tiene que
  // fallar en lugar de generar una contraseña que nadie va a conocer.
  const { execFileSync } = require("node:child_process");
  const raiz = path.join(__dirname, "..");
  for (const valor of ["production", "Production", "PRODUCTION"]) {
    let fallo = false;
    try {
      execFileSync(process.execPath, ["-e", 'require("./db/database")'], {
        cwd: raiz, stdio: "pipe",
        env: { ...process.env, NODE_ENV: valor, DB_PATH: ":memory:",
               JWT_SECRET: "x", SEED_ADMIN_PASSWORD: "" },
      });
    } catch { fallo = true; }
    assert.ok(fallo, `con NODE_ENV=${valor} y sin contraseña de siembra debió fallar`);
  }
});
