"use strict";
// ─── GOS-395 · EL RESPALDO «DE LAS 2 A.M.» CORRIA A LAS 9 DE LA NOCHE ────────
//
// El defecto que fija, medido antes de tocar nada: el programador usaba
// `setHours(2,0,0,0)`, o sea las dos de la manana DEL RELOJ DEL PROCESO. En el
// servidor ese reloj es UTC, y las 02:00 UTC son las 21:00 del dia ANTERIOR en
// Bogota.
//
// O sea que el respaldo diario se tomaba al final de la jornada, con gente
// todavia escribiendo, en vez de a las dos de la manana cuando no hay nadie.
//
// Que NO era: perdida de datos. La copia se verifica antes de darse por buena.
// Que SI era: la ventana sin proteger mas larga de lo que el documento dice, y
// una hora documentada que no corresponde a la realidad --quien buscara «el
// respaldo de las 2» lo buscaria con cinco horas de diferencia--.
//
// Es el mismo defecto del reloj que este repositorio corrigio en once sitios de
// numeracion, vivo en el unico proceso que protege lo irrecuperable.
process.env.DB_PATH = ":memory:";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const backup = require("../services/backup");
const fecha = require("../utils/fechaLocal");

const min = (iso, zona) =>
  Math.round(backup.proximasDosDeLaManana(new Date(iso), zona) / 60000);

test("apunta a las 02:00 de la ZONA DE OPERACION, no del reloj del proceso", () => {
  // 06:00 UTC = 01:00 en Bogota: falta una hora.
  assert.equal(min("2026-06-15T06:00:00Z", "America/Bogota"), 60);
  // 08:00 UTC = 03:00 en Bogota: ya paso, falta casi un dia.
  assert.equal(min("2026-06-15T08:00:00Z", "America/Bogota"), 23 * 60);
});

test("y la diferencia con el reloj viejo son las cinco horas del defecto", () => {
  // El instante que el codigo viejo tomaba por «las dos»: 02:00 UTC. Visto desde
  // Bogota son las 21:00, asi que todavia faltan CINCO HORAS para la hora real.
  // Si este numero fuera 0, el programador seguiria usando el reloj del proceso.
  assert.equal(min("2026-06-15T02:00:00Z", "America/Bogota"), 300,
    "a las 02:00 UTC deben faltar 5 horas para las 02:00 de Bogota; si falta 0, " +
    "el programador volvio a usar el reloj del proceso");
});

test("el resultado siempre cae dentro de las proximas 24 horas", () => {
  // Contrapeso de cordura: una resta mal hecha puede dar negativo --el respaldo
  // se dispararia de inmediato y en bucle-- o pasarse de un dia, que lo deja sin
  // correr. Se recorren las 24 horas para que ningun borde quede sin mirar.
  for (let h = 0; h < 24; h++) {
    const iso = `2026-06-15T${String(h).padStart(2, "0")}:30:00Z`;
    const m = min(iso, "America/Bogota");
    assert.ok(m > 0 && m <= 24 * 60, `a las ${h}:30 UTC devolvio ${m} minutos`);
  }
});

test("funciona en las tres zonas del grupo, incluida una con horario de verano", () => {
  // Colombia no cambia de hora, pero Miami si. Un desfase escrito a mano se
  // equivoca dos veces al anio; por eso la hora local se lee del formateador.
  // En enero Miami esta en UTC-5 y en julio en UTC-4: el mismo instante UTC da
  // resultados distintos, y eso es lo correcto.
  const enero = min("2026-01-15T07:00:00Z", "America/New_York");  // 02:00 local
  const julio = min("2026-07-15T06:00:00Z", "America/New_York");  // 02:00 local
  assert.equal(enero, 24 * 60, "en enero, 07:00 UTC son las 02:00 en Nueva York");
  assert.equal(julio, 24 * 60, "en julio, 06:00 UTC son las 02:00 en Nueva York");
  // Y Brasil, para no dejar la tercera empresa sin comprobar.
  assert.ok(min("2026-06-15T05:00:00Z", "America/Sao_Paulo") > 0);
});

test("y la zona por omision es la de operacion del sistema", () => {
  // Sin esto, la funcion podria estar bien y el programador llamarla con la zona
  // equivocada, que es exactamente el defecto que se vino a cerrar.
  const conOmision = backup.proximasDosDeLaManana(new Date("2026-06-15T06:00:00Z"));
  const conZona = backup.proximasDosDeLaManana(new Date("2026-06-15T06:00:00Z"),
                                               fecha.zonaDeOperacion());
  assert.equal(conOmision, conZona);
});
