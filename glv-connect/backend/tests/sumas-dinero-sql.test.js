"use strict";
// Las sumas de dinero que hace SQL, y lo que llega al navegador.
//
// EL DEFECTO, MEDIDO
//
// Ochenta columnas de dinero de este sistema son REAL, en unidades mayores con
// decimales. Un viaje de ida y vuelta por una de ellas es seguro: 1234.56 se
// guarda como 1234.5599999999999 y se lee de vuelta como 1234.56. Eso lo
// probé antes de dar el problema por grave, y no lo era por ahí.
//
// Lo que no es seguro es `SUM()` en SQL, porque acumula el error de cada
// término. Medido en esta base, no supuesto:
//
//   cien filas con 0.07  →  7.000000000000001
//
// Y eso es lo que salía por HTTP como el total de una orden de compra, el
// valor del inventario, el total de demoras y el valor por país. Ninguno
// redondeaba.
//
// No es un error de centavos: es un número que se ve roto en la pantalla del
// que tiene que firmar la orden, y un total que no vuelve a dar igual si
// alguien lo compara. En un sistema que va a emitir facturas electrónicas, un
// total que no es reproducible es un problema con la DIAN, no de estética.
//
// POR QUÉ NO SE ARREGLÓ MIGRANDO LAS OCHENTA COLUMNAS
//
// Se arreglará —está en la cola— pero migrar ochenta columnas a enteros toca
// cada lectura y cada escritura de cada módulo, y mientras eso pasa el error
// ya está saliendo. Se corta en el borde, que es donde se ve, con una línea
// por consulta en lugar de una migración por tabla.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-sumas";

const db = require("../db/database");
const M = require("../services/money");

// ─── El defecto que motiva todo esto sigue siendo real ──────────────────────

test("SQL suma mal sobre columnas REAL, y por eso hace falta redondear", () => {
  // Si esta prueba se pusiera verde al contrario —si SQLite empezara a sumar
  // exacto— el redondeo del borde sobraría. Mientras falle, hace falta.
  db.exec("CREATE TEMP TABLE IF NOT EXISTS t_suma (v REAL)");
  db.prepare("DELETE FROM t_suma").run();
  const ins = db.prepare("INSERT INTO t_suma (v) VALUES (?)");
  for (let i = 0; i < 100; i++) ins.run(0.07);

  const crudo = db.prepare("SELECT SUM(v) s FROM t_suma").get().s;
  assert.notEqual(crudo, 7,
    "si SQL ya sumara exacto, este redondeo sería innecesario");
  assert.equal(crudo, 7.000000000000001);
});

test("el redondeo de agregados devuelve el valor exacto", () => {
  assert.equal(M.roundAggregate(7.000000000000001, "USD"), 7);
  assert.equal(M.roundAggregate(2998.5, "USD"), 2998.5);
  assert.equal(M.roundAggregate(0, "USD"), 0);
});

test("nulo cuenta como cero, no como error", () => {
  // Un `COALESCE` olvidado o una tabla vacía devuelven NULL, y un tablero no
  // debería caerse por no tener movimientos todavía.
  assert.equal(M.roundAggregate(null, "USD"), 0);
  assert.equal(M.roundAggregate(undefined, "USD"), 0);
});

// ─── El exponente es el de la moneda, no "dos decimales" ────────────────────

test("cada moneda redondea con sus propios decimales", () => {
  // Redondear "a dos" en todas partes inventa centavos donde no existen y
  // los borra donde sí. El dinar kuwaití tiene tres decimales y el yen no
  // tiene ninguno, y GLV vende a países del Golfo.
  assert.equal(M.roundAggregate(1.2345, "KWD"), 1.235, "KWD tiene 3 decimales");
  assert.equal(M.roundAggregate(1.2344, "KWD"), 1.234);
  assert.equal(M.roundAggregate(1234.6, "JPY"), 1235, "JPY no tiene decimales");
  assert.equal(M.roundAggregate(1234.4, "JPY"), 1234);
  assert.equal(M.roundAggregate(1.005, "USD"), 1.01, "USD tiene 2 y redondea hacia arriba");
});

test("una moneda que money.js no conoce se rechaza, no se asume", () => {
  // Asumir dos decimales para una moneda desconocida es inventar la regla de
  // redondeo de un país. Prefiere fallar y que alguien la registre.
  assert.throws(() => M.roundAggregate(100, "XYZ"), /MONEDA_DESCONOCIDA|XYZ/);
});

// ─── Falla en voz alta ──────────────────────────────────────────────────────

test("un agregado corrupto lanza en lugar de mostrar cero", () => {
  // Si la suma no es un número finito, algo guardado está corrupto. Devolver
  // 0 lo esconde, y este sistema ya tiene demasiados sitios donde el dato
  // malo pasa por bueno: el total que calculaba el navegador, la TRM mil
  // veces menor, los once módulos que nunca escribieron auditoría. Un tablero
  // que se cae se arregla; un tablero que miente, no se nota.
  for (const malo of [Infinity, -Infinity, NaN]) {
    assert.throws(() => M.roundAggregate(malo, "USD"),
      // El código va en `e.code`, no en el texto. Comprobarlo por el mensaje
      // dejaría pasar cualquier error, incluido un fallo de programación en
      // la propia función, y la prueba quedaría verde por el motivo
      // equivocado.
      (e) => e.code === "AGREGADO_NO_FINITO",
      `roundAggregate(${malo}) debió lanzar AGREGADO_NO_FINITO`);
  }
});

test("el texto del error dice qué hacer, no solo que falló", () => {
  try {
    M.roundAggregate(NaN, "USD");
    assert.fail("debió lanzar");
  } catch (e) {
    assert.match(e.message, /corrupto/,
      "quien lea el registro tiene que saber que el problema está en el dato guardado");
  }
});

// ─── Los sitios donde se aplicó, verificados en el código ───────────────────

test("ninguna consulta de dinero suma en SQL: la suma va en unidades menores", () => {
  // ESTA PRUEBA CAMBIÓ DE EXIGENCIA, Y EL MOTIVO IMPORTA
  //
  // Antes exigía que cuatro consultas llamaran a `roundAggregate`. Eso era el
  // paliativo declarado de su commit: cortar el error en el borde mientras las
  // ochenta columnas REAL se migraran.
  //
  // EMPECÉ ESCRIBIENDO QUE EL PALIATIVO NO SERVÍA. LO MEDÍ Y ERA FALSO.
  //
  // SQLite 3.45 suma en punto flotante con compensación de Kahan: la deriva de
  // cien mil términos de siete cifras es 1,5e-5, y `roundAggregate` la
  // recuperaba en todos los casos que probé. No había un error de plata
  // saliendo por ahí, y decir que sí lo había habría sido inventar una urgencia.
  //
  // LO QUE SÍ JUSTIFICA SACAR LA SUMA DE SQL
  //
  //   1. El paliativo DEPENDE de la compensación de SQLite, que es una
  //      garantía de este motor y de esta versión. La migración a PostgreSQL
  //      está en la cola de trabajo, y allí `SUM(double precision)` NO
  //      compensa: la deriva crece con el número de términos.
  //
  //   2. El valor queda exacto antes de cualquier COMPARACIÓN, no solo al
  //      mostrarlo. El tope que decide si se acredita más de lo facturado no
  //      debería depender de que alguien se acuerde de redondear antes.
  //
  // Lo que esta prueba exige, entonces, no es «hay error hoy» sino «la suma de
  // dinero no vive en SQL». Es una propiedad que se puede comprobar y que
  // sobrevive al cambio de motor.
  const fs = require("node:fs");
  const path = require("node:path");

  // SE BARRE TODO EL SISTEMA, NO UNA LISTA
  //
  // La primera versión de esta prueba miraba una lista de cinco archivos. Al
  // ampliar el patrón para que viera los PRODUCTOS aparecieron dos sitios más
  // en `routes/reports.js` que no estaban en la lista.
  //
  // Una lista a mano se desincroniza; eso es lo que costó siete copias de la
  // condición de vigencia y veintitrés del año del consecutivo. Se barre todo.
  const fsmod = require("node:fs");
  function archivosJs() {
    const salida = [];
    for (const carpeta of ["services", "routes", "utils", "middleware"]) {
      const dir = path.join(__dirname, "..", carpeta);
      if (!fsmod.existsSync(dir)) continue;
      for (const e of fsmod.readdirSync(dir)) {
        if (e.endsWith(".js")) salida.push([carpeta, e]);
      }
    }
    return salida;
  }
  const SITIOS = archivosJs();

  // El patrón, y por qué mira DENTRO del paréntesis
  //
  // Mi primera versión buscaba `SUM(` seguido de una palabra de dinero. Eso
  // deja pasar los PRODUCTOS, que son los peores:
  //
  //   SUM(quantity*unit_cost)                        el total de una orden
  //   SUM(CASE ... THEN m.quantity*m.unit_cost ...)  el valor del inventario
  //
  // Ahí la primera palabra es `quantity` y el detector no los veía. Y acumulan
  // DOS errores en vez de uno: el del producto y el de la suma. Los encontré
  // cruzando la lista de una prueba anterior, no con el detector.
  //
  // Dos falsos positivos que también tuvo, y los dos eran el ARREGLO
  // acusándose a sí mismo: `M.sumRates(` y `M.sum(`. De ahí `(?<![A-Za-z.])`.
  const PALABRA_DE_DINERO =
    /(amount|total|value|price|cost|freight|fee|balance|paid|charge|subtotal|tax)/i;

  function sumaDinero(texto) {
    for (const m of texto.matchAll(/(?<![A-Za-z.])SUM\(/gi)) {
      let i = m.index + 4, prof = 1;
      while (i < texto.length && prof > 0) {
        if (texto[i] === "(") prof++;
        else if (texto[i] === ")") prof--;
        i++;
      }
      const dentro = texto.slice(m.index + 4, i - 1);
      // ─── GOS-291 · LAS UNIDADES MENORES ENTERAS SÍ SE SUMAN EN SQL ────────
      //
      // El motivo de esta prueba, escrito arriba, es que `SUM()` sobre una
      // columna REAL arrastra el error de cada término y que PostgreSQL no
      // compensa. Una columna `*_minor` es un ENTERO de unidades menores, y la
      // suma de enteros es EXACTA en cualquier motor: no hay error que
      // arrastrar.
      //
      // NO SE ENSANCHA SIN CERRAR EL HUECO QUE ABRE. La exención se apoya en
      // que `*_minor` sea siempre entera, así que la prueba de abajo lo
      // comprueba contra el esquema vivo: medidas 28 columnas, 28 enteras. El
      // día que alguien declare una `*_minor` como REAL, esa prueba se pone
      // roja en vez de dejar pasar una suma con error.
      if (/_minor\b/.test(dentro)) continue;
      // `quantity` sola no es dinero; con un costo al lado, sí.
      if (PALABRA_DE_DINERO.test(dentro)) return true;
    }
    return false;
  }

  // GOS-291 · EL DETECTOR SE MIDE A SÍ MISMO ANTES DE JUZGAR A NADIE.
  //
  // La exención de `*_minor` que acabo de agregar podría tragarse el caso real.
  // Se comprueba con la función de verdad —no con una copia de la expresión—
  // que sigue acusando lo que debe y exime solo lo que debe. Mi primera versión
  // de esto era una aserción que siempre pasaba: un adorno con forma de prueba.
  assert.equal(sumaDinero("SELECT COALESCE(SUM(amount), 0) AS t FROM x"), true,
    "el detector dejó de ver una suma de dinero en SQL");
  assert.equal(sumaDinero("SELECT SUM(quantity*unit_cost) AS v FROM m"), true,
    "el detector dejó de ver el PRODUCTO sumado, que acumula dos errores");
  assert.equal(sumaDinero("SELECT COALESCE(SUM(amount_minor), 0) AS t FROM x"), false,
    "la exención de unidades menores enteras dejó de aplicar");
  assert.equal(sumaDinero("SELECT COUNT(*) AS n FROM x"), false,
    "el detector acusa a un conteo");

  const culpables = [];
  for (const [carpeta, archivo] of SITIOS) {
    const texto = fs.readFileSync(
      path.join(__dirname, "..", carpeta, archivo), "utf8");
    const codigo = texto.split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");
    // Solo se juzga lo que suma dinero en SQL. Exigirle el motor de dinero a
    // TODO archivo sería un aviso que sale siempre: la mayoría no suma nada.
    if (sumaDinero(codigo)) culpables.push(`${carpeta}/${archivo}`);
  }

  assert.deepEqual(culpables, [],
    "Acá se suma dinero en SQL, o se suma sin el motor de dinero. `SUM()` " +
    "sobre una columna REAL arrastra el error de cada término, y redondear " +
    "después NO lo recupera.\n\nLea los valores y súmelos con " +
    "M.sumRates(valores, moneda, 2).\n\nSitios:\n  " + culpables.join("\n  "));
});

test("toda columna *_minor es ENTERA, que es lo que sostiene la exención", () => {
  // GOS-291 · La exención de arriba vale porque la suma de enteros es exacta.
  // Si una columna `*_minor` fuera REAL, la exención dejaría pasar justamente
  // el error que esta prueba existe para impedir.
  const db = require("../db/database");
  const malas = [];
  let cuantas = 0;
  for (const t of db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    for (const c of db.prepare(`PRAGMA table_info(${t.name})`).all()) {
      if (!/_minor$/.test(c.name)) continue;
      cuantas += 1;
      if (String(c.type).toUpperCase() !== "INTEGER") {
        malas.push(`${t.name}.${c.name} es ${c.type}`);
      }
    }
  }
  assert.ok(cuantas >= 20,
    `solo encontró ${cuantas} columnas *_minor y hay más de veinte: la prueba ` +
    `dejó de mirar el esquema y está verde sin medir nada`);
  assert.deepEqual(malas, [],
    "Hay columnas *_minor que NO son enteras. El detector de sumas en SQL " +
    "exime a las `*_minor` porque la suma de enteros es exacta; con una REAL, " +
    "esa exención deja pasar el error:\n  " + malas.join("\n  "));
});

test("el detector de sumas en SQL reconoce el patrón viejo", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y este
  // repositorio ya tuvo dos de esos.
  const SUMA_DE_DINERO =
    /SUM\(\s*(?:COALESCE\()?\s*[a-z_.]*(amount|total|value|price|cost|freight|fee|balance|paid|charge|subtotal|tax)/i;

  // Las formas reales que tenía este sistema, copiadas de los archivos.
  for (const linea of [
    "SELECT COALESCE(SUM(total), 0) acumulado",
    "SELECT COALESCE(SUM(amount), 0) acumulado",
    "SELECT COALESCE(SUM(value),0) v FROM ct_advance_settlements",
    "SELECT COALESCE(SUM(lc.demurrage_amount),0) AS total",
    "SUM(contract_value) AS total_value",
  ]) {
    assert.ok(SUMA_DE_DINERO.test(linea), `no reconoce: ${linea}`);
  }

  // Y no acusa a un conteo ni a una suma de kilos, que no son dinero.
  for (const linea of [
    "SELECT COUNT(*) AS n FROM charter_fixtures",
    "SELECT SUM(net_kg) AS kilos FROM ct_dispatches",
    "SELECT SUM(head_count) AS cabezas FROM animal_lots",
  ]) {
    assert.ok(!SUMA_DE_DINERO.test(linea), `acusa de más: ${linea}`);
  }
});

// ─── La mezcla de monedas, que es peor que los decimales ────────────────────

test("el valor del inventario declara su moneda y avisa si hay mezcla", () => {
  // `inventory_movements` no guarda moneda: la hereda de la orden de compra
  // que originó el movimiento. Si hay órdenes en monedas distintas, esa suma
  // está sumando pesos con dólares y el número no significa nada —y no se
  // nota, porque sale un número.
  //
  // No se inventa una conversión: se mide y se DICE. Qué hacer con eso
  // —convertir con qué TRM, o mostrar separado por moneda— es decisión del
  // propietario y está como pregunta en la cola.
  const texto = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "..", "routes", "reports.js"), "utf8");

  assert.match(texto, /inventory_currency/,
    "la respuesta debe decir en qué moneda está el número");
  assert.match(texto, /inventory_mixed_currencies/,
    "y debe avisar cuando suma monedas distintas");
  assert.match(texto, /inventory_currencies_found/,
    "y decir cuáles encontró, para que el aviso sea accionable");
});

test("el agregado por país sigue separando las monedas", () => {
  // Esta consulta estaba BIEN hecha desde antes: agrupaba por país y moneda,
  // así que nunca sumó dólares con pesos. Eso es más importante que el
  // redondeo, y es lo que esta prueba protege.
  //
  // GOS-65 movió la agrupación de SQL a memoria —porque la SUMA tenía que
  // salir de SQL— así que lo que se exige ya no es el `GROUP BY` sino la
  // propiedad: la clave del grupo incluye la moneda, y cada grupo se suma con
  // la suya. Una prueba que exigiera el `GROUP BY` literal habría impedido el
  // arreglo sin proteger nada más.
  const texto = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "..", "routes", "finance.js"), "utf8");
  assert.match(texto, /\$\{f\.country \?\? ""\}\|\$\{f\.currency \?\? ""\}/,
    "la clave del grupo tiene que incluir la moneda: sin eso el total suma " +
    "monedas distintas");
  assert.match(texto, /g\.currency \|\| "USD"/,
    "cada grupo se suma con SU moneda, no con una de referencia");
});

// ─── GOS-65 · La conducta, no solo la forma ─────────────────────────────────

test("la deriva de SQL existe, es pequeña, y el redondeo la recupera", () => {
  // LO QUE MEDÍ, CONTRA LO QUE CREÍ AL EMPEZAR
  //
  // Escribí primero que redondear después de `SUM()` no recuperaba la
  // precisión. Es falso con este motor: SQLite 3.45 compensa la suma. Esta
  // prueba deja medido lo que de verdad pasa, para que nadie —yo incluido—
  // vuelva a justificar un cambio con una urgencia inventada.
  db.exec("DROP TABLE IF EXISTS prueba_sumas");
  db.exec("CREATE TABLE prueba_sumas (v REAL)");
  const ins = db.prepare("INSERT INTO prueba_sumas (v) VALUES (?)");
  for (let i = 0; i < 100; i++) ins.run(1234567.89);

  const enSql = db.prepare("SELECT SUM(v) s FROM prueba_sumas").get().s;

  // Hay deriva: el valor crudo no es el exacto.
  assert.notEqual(enSql, 123456789, "si no derivara, no habría nada que medir");

  // Pero es diminuta, y el redondeo la recupera. Las dos cosas se afirman.
  assert.ok(Math.abs(enSql - 123456789) < 0.0001,
    `la deriva fue ${Math.abs(enSql - 123456789)}: si creciera, la compensación ` +
    `de Kahan de SQLite dejó de aplicarse y este archivo hay que releerlo`);
  assert.equal(M.roundAggregate(enSql, "USD"), 123456789,
    "con este motor, redondear al final recupera el valor exacto");

  // Y la suma en unidades menores lo da exacto SIN depender del motor, que es
  // la razón del cambio.
  const valores = db.prepare("SELECT v FROM prueba_sumas").all().map(r => r.v);
  assert.equal(M.toDecimal(M.sumRates(valores, "USD", 2)), 123456789);

  db.exec("DROP TABLE prueba_sumas");
});

test("redondear por línea NO es lo mismo que redondear al final", () => {
  // EL HALLAZGO QUE ME HIZO DESHACER MEDIO ARREGLO
  //
  // Mi primera versión sumaba los totales de línea ya redondeados, con
  // `M.lineTotal`. Eso CAMBIA el total: estas cuatro líneas dan 33,35
  // redondeando al final y 33,37 redondeando por línea.
  //
  // Dos centavos. Y cuál de los dos es correcto es una política CONTABLE, no
  // una decisión técnica: una factura normalmente redondea por línea, un
  // informe de valor de inventario normalmente no. El dueño pidió no asumir
  // reglas de negocio sin preguntar, así que se conserva la que el sistema ya
  // tenía —al final— y la pregunta queda anotada.
  const lineas = [{ q: 3, p: 0.335 }, { q: 7, p: 1.115 },
                  { q: 11, p: 2.225 }, { q: 13, p: 0.005 }];

  const alFinal = M.roundAggregate(
    M.toDecimal(M.sumRates(lineas.map(l => l.q * l.p), "USD", 6)), "USD");
  const porLinea = M.toDecimal(M.sumRates(
    lineas.map(l => M.toDecimal(M.lineTotal({
      unitPrice: l.p, quantity: l.q, currency: "USD" }))), "USD", 2));

  assert.equal(alFinal, 33.35);
  assert.equal(porLinea, 33.37);
  assert.notEqual(alFinal, porLinea,
    "si dieran igual, la política no importaría y este comentario sobraría");
});

test("la deriva va en LAS DOS direcciones, y las dos hacen daño", () => {
  // Por DEBAJO: el acumulado queda menor que el real, así que un tope deja
  // pasar una nota crédito que excede la factura. Se acredita más de lo
  // facturado.
  //
  // Por ENCIMA: el acumulado queda mayor, así que un tope rechaza una nota
  // correcta. Alguien no puede corregir una factura y nadie sabe por qué.
  db.exec("DROP TABLE IF EXISTS prueba_dir");
  db.exec("CREATE TABLE prueba_dir (v REAL)");
  const ins = db.prepare("INSERT INTO prueba_dir (v) VALUES (?)");

  for (let i = 0; i < 100; i++) ins.run(1234567.89);
  const abajo = db.prepare("SELECT SUM(v) s FROM prueba_dir").get().s;
  assert.ok(abajo < 123456789, `por debajo: ${abajo}`);

  db.exec("DELETE FROM prueba_dir");
  for (let i = 0; i < 3; i++) ins.run(0.07);
  const arriba = db.prepare("SELECT SUM(v) s FROM prueba_dir").get().s;
  assert.ok(arriba > 0.21, `por encima: ${arriba}`);

  // Y en las dos, la suma en unidades menores da el valor exacto.
  assert.equal(M.toDecimal(M.sumRates([0.07, 0.07, 0.07], "USD", 2)), 0.21);

  db.exec("DROP TABLE prueba_dir");
});

test("un viaje de ida y vuelta por una columna REAL sí es seguro", () => {
  // Lo que NO es el defecto, y conviene que quede dicho para no migrar ochenta
  // columnas por el motivo equivocado: guardar un decimal en REAL y leerlo de
  // vuelta devuelve el mismo número. El problema es la ARITMÉTICA, no el
  // almacenamiento.
  db.exec("DROP TABLE IF EXISTS prueba_viaje");
  db.exec("CREATE TABLE prueba_viaje (v REAL)");
  for (const valor of [0.07, 1234.56, 1234567.89, 0.01]) {
    db.prepare("DELETE FROM prueba_viaje").run();
    db.prepare("INSERT INTO prueba_viaje (v) VALUES (?)").run(valor);
    assert.equal(db.prepare("SELECT v FROM prueba_viaje").get().v, valor,
      `${valor} no volvió igual`);
  }
  db.exec("DROP TABLE prueba_viaje");
});
