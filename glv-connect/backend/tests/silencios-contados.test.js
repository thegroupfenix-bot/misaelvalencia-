"use strict";
// GOS-263 · Los silencios que tienen que seguir siendo silencios, contados
//
// EL DEFECTO, Y POR QUÉ NO SE ARREGLA QUITANDO EL `catch`
//
// Hay `try/catch` vacíos que están BIEN: la bitácora no puede detener un
// despacho, y el registro de una negación de acceso no puede detener la
// negación. Quitarlos convertiría un fallo del rastro en un fallo de la
// operación, que es peor que el defecto.
//
// Lo que no está bien es que nadie se entere cuando fallan. Este proyecto ya
// lo pagó: la inserción en `audit_log` falló en TODAS las llamadas durante
// mucho tiempo —faltaban columnas y `username` es NOT NULL— y **once módulos
// creían dejar rastro y no dejaban ninguno**. El `catch` vacío no causó ese
// defecto; lo mantuvo invisible hasta que alguien fue a buscar un rastro que
// no existía.
//
// LO QUE ESTA PRUEBA AFIRMA, Y LAS DOS MITADES
//
// 1. Que después de operaciones REALES el contador está en CERO: o sea, que
//    hoy ningún rastro se está perdiendo en silencio. Esto es lo que habría
//    atrapado el defecto de los once módulos.
// 2. Y la otra mitad, la que justifica no haber quitado el `catch`: que
//    cuando la escritura del rastro falla de verdad, **la operación sigue
//    funcionando** y el fallo queda contado.
//
// La segunda sin la primera deja pasar un sistema donde nada se registra. La
// primera sin la segunda no prueba que el silencio esté puesto a propósito.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-silencios";

const H = require("./helpers/func-harness");
const { silencios, limpiarSilencios, TOPE_EJEMPLOS, registrarSilencio } =
  require("../utils/silencios");

test("tras operaciones reales, NINGÚN rastro se perdió en silencio", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    limpiarSilencios();
    const jefe = H.seed("gos263_jefe", "SUPER_ADMIN");

    // Una operación que SÍ escribe en la bitácora por el camino de
    // `_helpers`. El primer intento de esta prueba usaba `POST /clients`, que
    // no audita, así que medía cero porque nada se escribía: una prueba que
    // pasa por no haber ejercido el camino.
    const salida = await pedir("POST", "/auth/logout", { token: jefe.token });
    assert.ok(salida.status < 400, `logout devolvió ${salida.status}: ${JSON.stringify(salida.body)}`);

    // Y se comprueba que el rastro quedó de verdad, no solo que nadie se
    // quejó. Sin esto, «cero silencios» podría significar «cero escrituras».
    const rastro = H.db.prepare(
      "SELECT COUNT(*) c FROM audit_log WHERE action = 'logout' AND username = ?"
    ).get(jefe.username).c;
    assert.ok(rastro >= 1, "la operación no dejó rastro, así que esta prueba no medía nada");

    const s = silencios();
    const detalle = s.ejemplos.map(e => `  · ${e.donde}: ${e.error}`).join("\n");
    assert.equal(s.total, 0,
      `hay ${s.total} escritura(s) de rastro que fallaron en silencio durante ` +
      `operaciones normales. Si dice «bitacora», el sistema está operando sin ` +
      `dejar auditoría:\n${detalle}`);
  } finally {
    server.close();
  }
});

test("si la bitácora falla, la operación SIGUE — y el fallo queda contado", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  // La tabla deja de estar donde el escritor la busca. Es el fallo real que el
  // `catch` existe para absorber, no una simulación.
  H.db.exec("ALTER TABLE audit_log RENAME TO audit_log_gos263");
  try {
    limpiarSilencios();
    const jefe = H.seed("gos263_jefe2", "SUPER_ADMIN");

    const salida = await pedir("POST", "/auth/logout", { token: jefe.token });
    assert.ok(salida.status < 400,
      `la operación se detuvo por un fallo de la bitácora (${salida.status}): ` +
      `eso es exactamente lo que el catch existe para evitar`);

    const s = silencios();
    assert.ok(s.total >= 1, "el fallo de la bitácora no quedó contado: volvió a ser invisible");
    assert.ok(s.porSitio.bitacora >= 1,
      `el contador no sabe QUÉ falló: ${JSON.stringify(s.porSitio)}`);
    assert.match(s.ejemplos[0].error, /audit_log/,
      "el ejemplo tiene que traer el mensaje real, o no sirve para diagnosticar");
  } finally {
    H.db.exec("ALTER TABLE audit_log_gos263 RENAME TO audit_log");
    limpiarSilencios();
    server.close();
  }
});

test("el registro tiene techo: una bitácora caída no es una fuga de memoria", () => {
  limpiarSilencios();
  try {
    // Si el rastro falla en cada petición, falla miles de veces. Una lista sin
    // cota es el mismo defecto que tenía el mapa del limitador antes de
    // GOS-261: crece sin techo y nadie lo mira.
    for (let i = 0; i < TOPE_EJEMPLOS + 500; i++) {
      registrarSilencio("prueba_tope", new Error(`fallo ${i}`));
    }
    const s = silencios();
    assert.equal(s.ejemplos.length, TOPE_EJEMPLOS,
      "los ejemplos guardados tienen que tener tope");
    assert.equal(s.total, TOPE_EJEMPLOS + 500,
      "pero el CONTEO no se trunca: para diagnosticar hace falta un ejemplo y el número real");
  } finally {
    limpiarSilencios();
  }
});

test("el contador distingue QUÉ falló, no solo cuántas veces", () => {
  limpiarSilencios();
  try {
    registrarSilencio("bitacora", new Error("a"));
    registrarSilencio("bitacora", new Error("b"));
    registrarSilencio("tenant_access_denials", new Error("c"));
    const s = silencios();
    assert.deepEqual(s.porSitio, { bitacora: 2, tenant_access_denials: 1 },
      "un total sin desglose no dice si se perdió la auditoría o el registro de negaciones");
  } finally {
    limpiarSilencios();
  }
});
