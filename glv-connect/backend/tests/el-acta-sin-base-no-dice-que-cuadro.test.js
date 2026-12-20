"use strict";
// La base, PROPIA y en memoria, antes de todo require. `diferencia()` es una
// función pura y no escribe nada, pero `require("../services/receptions")`
// arrastra `db/database`, y eso ABRE la base de desarrollo: compartida,
// persistente y la misma que lee el resto de la suite. Lo atrapó el detector
// `pruebas-con-base-propia`, que es exactamente para esto.
process.env.DB_PATH = ":memory:";

// GOS-511 · Un acta que nadie revisó no puede leerse como un acta que cuadró.
//
// EL DEFECTO
//
// Nada obliga a declarar la cantidad de un despacho: ni el servidor ni el
// formulario. Y sin remisión, esa cantidad ES la base contra la que se compara
// lo recibido. Con ella nula, la diferencia salía nula, `hay_diferencia` salía
// false, y el acta reportaba exactamente lo mismo que un acta donde el peso
// cuadró al gramo.
//
// O sea que la AUSENCIA de control se leía igual que un control APROBADO. Y el
// aviso lo empeoraba: afirmaba que «se comparó contra lo PLANEADO» cuando no
// había nada planeado contra qué comparar.
//
// Importa para la urea y para cualquier granel: el 5 % del Decreto 1165 se
// invoca contra el documento de transporte. Sin cantidad de referencia no hay
// nada que invocar, y el acta tiene que decirlo.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. sin base, el acta lo DICE con una bandera propia —no basta con que la
//      diferencia salga nula, porque nula ya salía antes—;
//   2. el aviso dice que no se comparó, y NO dice que se comparó contra el
//      plan: un aviso que afirma una comparación que no ocurrió engaña peor
//      que el silencio;
//   3. con base, nada cambia: la diferencia se sigue calculando igual, que es
//      lo que este cambio no podía romper;
//   4. la distinción vale también para la carga CONTADA en unidades, no solo
//      para el peso;
//   5. y cero NO es lo mismo que nulo: un despacho declarado en cero sí tiene
//      base, y su acta sí se compara.

process.env.DB_PATH = ":memory:";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { diferencia } = require("../services/receptions");

const PESO = (planned_kg) => ({ cargo_measure: "PESO", planned_kg,
                                planned_units: null });
const CONTADA = (planned_units) => ({ cargo_measure: "UNIDADES",
                                      planned_units, planned_kg: null });

test("sin cantidad declarada el acta lo dice, en vez de parecer que cuadró",
  () => {
    const r = diferencia(PESO(null), null, 30000000);

    assert.equal(r.sin_base_de_comparacion, true,
      "el acta no avisa que no tuvo contra qué comparar");
    assert.equal(r.diferencia_kg, null);
    assert.equal(r.hay_diferencia, false);
    // Y esto es lo que distingue el arreglo del defecto: ANTES también salía
    // `hay_diferencia: false`. La bandera es lo único que separa «cuadró» de
    // «nadie revisó».
    assert.equal(r.falta, false);
    assert.equal(r.sobra, false);
  });

test("el aviso no afirma una comparación que no ocurrió", () => {
  const r = diferencia(PESO(null), null, 30000000);

  assert.ok(/NO SE COMPARÓ CONTRA NADA/.test(r.aviso_comparacion),
    `el aviso no dice que no hubo comparación: ${r.aviso_comparacion}`);
  assert.ok(!/se comparó\s+contra lo PLANEADO/.test(r.aviso_comparacion),
    "el aviso sigue afirmando que se comparó contra el plan, y no había plan");
  // La tolerancia se nombra porque es lo que el dueño no puede invocar sin
  // base, y enterarse después es enterarse tarde.
  assert.ok(/tolerancia de merma/i.test(r.aviso_comparacion),
    "el aviso no dice que la tolerancia no se puede invocar");
});

test("con cantidad declarada la diferencia se sigue calculando igual", () => {
  // 30.000 t despachadas, llegan 29.998,5 t: faltan 1.500 kg. Es 0,005 %, muy
  // por debajo del 5 % del puerto, así que la operación sigue —pero la cifra
  // tiene que salir, que es lo que este cambio no podía romper.
  const r = diferencia(PESO(30000000), null, 29998500);

  assert.equal(r.sin_base_de_comparacion, false);
  assert.equal(r.diferencia_kg, 1500);
  assert.equal(r.hay_diferencia, true);
  assert.equal(r.falta, true);
  assert.equal(r.sobra, false);
});

test("la carga contada en unidades distingue igual la falta de base", () => {
  const sin = diferencia(CONTADA(null), 480, null);
  assert.equal(sin.sin_base_de_comparacion, true,
    "en carga contada no detecta la falta de base");
  assert.equal(sin.diferencia_unidades, null);
  assert.ok(/conteo/.test(sin.aviso_comparacion),
    "el aviso habla de peso en una carga que se cuenta por cabezas");

  const con = diferencia(CONTADA(500), 480, null);
  assert.equal(con.sin_base_de_comparacion, false);
  assert.equal(con.diferencia_unidades, 20);
  assert.equal(con.falta, true);
});

test("cero NO es lo mismo que nulo: un despacho en cero sí tiene base", () => {
  // `Number(null)` es 0, y confundir los dos es justo el defecto que la
  // pantalla tenía. Acá se defiende la distinción en el servicio.
  const r = diferencia(PESO(0), null, 1200);

  assert.equal(r.sin_base_de_comparacion, false,
    "un despacho declarado en cero se tomó por «sin declarar»");
  assert.equal(r.diferencia_kg, -1200);
  assert.equal(r.hay_diferencia, true);
  assert.equal(r.sobra, true,
    "contra un despacho de cero, lo que llega SOBRA, y eso es un hallazgo real");
});
