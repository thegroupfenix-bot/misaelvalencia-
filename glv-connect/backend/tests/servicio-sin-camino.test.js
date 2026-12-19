"use strict";
// GOS-51 · Una función de servicio probada e inalcanzable desde la aplicación.
//
// LA CLASE QUE ESTE ARCHIVO CIERRA
//
// Es la que más veces apareció en este proyecto, y siempre con la misma forma:
// un lado bien escrito y probado, y nada que lo conecte con el otro.
//
//   catorce plantillas exigían firma   y no había tipo firmable
//   `recordProviderNumber`             sin ruta
//   `evaluateIssue` calculaba el plazo  y no se guardaba
//   `markRndcResult`                   sin ruta: la cola del RNDC era de solo
//                                      escritura, todo PENDIENTE para siempre
//   `mg_audit_items.result`            sin escritor: la lista de verificación
//                                      se generaba y no se podía responder
//   `authorization_steps.due_at`       sin escritor: el vencimiento de una
//                                      autorización era inalcanzable
//
// Las seis estaban PROBADAS. Las pruebas llamaban al servicio directamente, así
// que pasaban en verde mientras el camino desde la aplicación no existía. Es el
// punto ciego de una suite que prueba servicios: mide que la lógica sea
// correcta, no que alguien pueda llegar a ella.
//
// QUÉ MIDE
//
// Una función exportada por un servicio que SOLO aparece en las pruebas: ni en
// `routes/`, ni en `middleware/`, ni en otro servicio, ni en su propio archivo.
// Eso es exactamente «probada e inalcanzable».
//
// NO mide conducta y no pretende. Es un detector de forma, y para la forma que
// detecta es el instrumento correcto: el defecto no se ve en ningún archivo por
// separado, solo cruzando el sistema entero.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");

function leerCarpeta(nombre) {
  const dir = path.join(RAIZ, nombre);
  const salida = {};
  if (!fs.existsSync(dir)) return salida;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith(".js"))) {
    salida[f] = fs.readFileSync(path.join(dir, f), "utf8");
  }
  return salida;
}

// Se descartan los comentarios antes de contar usos. Varios archivos NOMBRAN
// una función para explicar el defecto que cerraron —este mismo encabezado lo
// hace— y esa mención no es una llamada. Es la cuarta vez que esta trampa
// aparece en el proyecto.
const sinComentarios = (t) =>
  t.split("\n").filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

// ─── Lo que a propósito no necesita camino, con su motivo ───────────────────
//
// Una lista de excepciones sin motivo es una lista que crece sola. Cada entrada
// dice por qué, y la prueba exige que el motivo tenga sustancia.
const SIN_CAMINO_A_PROPOSITO = new Map([
  // La aritmética de dinero es un VOCABULARIO, no una operación de negocio.
  // `eq`, `lte`, `isZero`, `negate` existen para que los demás servicios
  // comparen y sumen sin volver a escribir la regla de redondeo. Que hoy
  // ninguna ruta llame a `isZero` directamente es lo esperado y lo correcto:
  // una ruta no debería estar comparando centavos a mano.
  // GOS-505c · `spaExcesos.ALCANCE` es el ámbito sobre el que se concede la
  // facultad de habilitar un exceso: la cadena "spa". Se exporta para que la
  // prueba no vuelva a escribir ese literal, y eso NO es un adorno.
  //
  // Si la prueba lo escribiera a mano, el día que el ámbito cambiara el
  // servicio pediría uno y la prueba concedería otro: la prueba quedaría
  // verde concediendo una facultad que ya no sirve, que es exactamente la
  // clase de prueba que este repositorio lleva veintisiete lecciones
  // documentando --una que compara el código contra una copia del código--.
  //
  // Dentro del servicio sí se usa, en la consulta de la facultad y en el
  // mensaje que le dice al usuario qué le falta.
  ["spaExcesos.ALCANCE", "Constante del ámbito de la facultad: se exporta para que la prueba no duplique el literal y quede midiendo una copia desactualizada."],
  ["money.eq", "Primitiva de aritmética de dinero: vocabulario para los servicios, no una operación de negocio."],
  ["money.lte", "Primitiva de aritmética de dinero: vocabulario para los servicios."],
  ["money.gte", "Primitiva de aritmética de dinero: vocabulario para los servicios."],
  ["money.isZero", "Primitiva de aritmética de dinero: vocabulario para los servicios."],
  ["money.isPositive", "Primitiva de aritmética de dinero: vocabulario para los servicios."],
  ["money.isNegative", "Primitiva de aritmética de dinero: vocabulario para los servicios."],
  ["money.negate", "Primitiva de aritmética de dinero: vocabulario para los servicios."],
  ["money.withTax", "Cálculo de impuesto sobre una base: lo usan los servicios que facturan, no las rutas."],
  ["money.withoutTax", "Inverso de withTax: desagregar una base con impuesto incluido."],

  // GOS-65 · `roundAggregate` se quedó SIN NINGÚN LLAMADOR, y el motivo
  // importa más que la excepción.
  //
  // Era el paliativo de su commit: redondear en el borde el resultado de un
  // `SUM()` sobre columnas REAL, mientras las ochenta columnas de dinero se
  // migraran a enteros. Se aplicaba en cuatro consultas y había una prueba que
  // exigía que siguiera ahí.
  //
  // GOS-65 lo midió: el paliativo SÍ servía con este motor. SQLite 3.45 suma
  // con compensación de Kahan y el redondeo recuperaba el valor exacto en todos
  // los casos probados, hasta cien mil términos de siete cifras.
  //
  // Lo que se quitó es la DEPENDENCIA de esa compensación, que es una garantía
  // de este motor y de esta versión: la migración a PostgreSQL está en la cola
  // de trabajo, y allí `SUM(double precision)` no compensa. Las nueve consultas
  // que lo usaban leen ahora los valores y los suman con `sumRates`, en
  // unidades menores. Por eso no le queda llamador.
  //
  // NO SE BORRA, y tampoco es ceremonia: la función en sí es correcta
  // —redondea un valor con el exponente de SU moneda, dos decimales para el
  // dólar, tres para el dinar, ninguno para el yen— y eso hace falta cuando un
  // número llega ya sumado desde fuera del sistema. Lo que está prohibido es
  // usarla para «arreglar» una suma de SQL, y de eso se encarga
  // `tests/sumas-dinero-sql.test.js`, que barre todos los archivos.
  ["money.roundAggregate",
   "Redondea un valor con el exponente de su moneda. Quedó sin llamador en " +
   "GOS-65 al sacar las sumas de dinero de SQL. Sigue siendo correcta para un " +
   "número que llega ya sumado desde fuera; lo que no debe hacerse es sumar " +
   "dinero en SQL y redondear después, porque eso depende de la compensación " +
   "de Kahan de SQLite y PostgreSQL no la tiene. Lo vigila " +
   "tests/sumas-dinero-sql.test.js."],
  ["money.marginPct", "Cálculo de margen: lo usan los servicios comerciales, no las rutas."],

  // Validadores que otros validan por ellos.
  ["managementCore.validNorms", "Validador de normas que buildChecklist usa por dentro al armar la lista."],

  // Alcance de empresa: son la mecánica del aislamiento, no una operación.
  ["tenantScope.assertOwned", "Guarda de aislamiento: la llaman los servicios con alcance, no una ruta."],
  ["tenantScope.filterFor", "Arma el filtro de organización para una consulta: mecánica, no operación."],
]);

function funcionesSinCamino() {
  const servicios = leerCarpeta("services");
  const rutas = leerCarpeta("routes");
  const medio = leerCarpeta("middleware");
  const pruebas = leerCarpeta("tests");

  // ─── GOS-104 · `server.js` TAMBIÉN ES CÓDIGO ALCANZABLE ──────────────────
  //
  // Esta detectora miraba `routes/` y `middleware/`, y dejaba fuera
  // `server.js`. Ahí vive el barrido horario de tareas vencidas —y desde hoy
  // el de credenciales por vencer— así que una función llamada SOLO desde el
  // arranque del servidor figuraba como inalcanzable teniendo camino.
  //
  // Es un punto ciego de la detectora, no un defecto del código: una función
  // que el servidor llama cada hora es tan alcanzable como una que llama una
  // ruta. Lo medí antes de ensanchar: con `server.js` incluido la lista de
  // hallazgos NO pierde ninguna entrada que estuviera de verdad sin camino.
  // Ensanchar un detector para que una prueba pase es lo que lo vuelve un sello
  // de goma, así que la medición es la condición de este cambio.
  const arranque = (() => {
    try { return fs.readFileSync(path.join(RAIZ, "server.js"), "utf8"); }
    catch { return ""; }
  })();

  const codigoAlcanzable = [...Object.values(rutas), ...Object.values(medio), arranque]
    .map(sinComentarios).join("\n");
  const codigoPruebas = Object.values(pruebas).map(sinComentarios).join("\n");

  const hallazgos = [];
  for (const [archivo, texto] of Object.entries(servicios)) {
    const m = texto.match(/module\.exports\s*=\s*\{([\s\S]*?)\}\s*;/);
    if (!m) continue;
    const exportados = m[1].split(",")
      .map(s => s.trim().split(":")[0].trim())
      .filter(x => /^[a-zA-Z_]\w*$/.test(x));

    const otrosServicios = Object.entries(servicios)
      .filter(([g]) => g !== archivo).map(([, t]) => sinComentarios(t)).join("\n");
    const propio = sinComentarios(texto);
    const modulo = archivo.replace(/\.js$/, "");

    for (const nombre of exportados) {
      const clave = `${modulo}.${nombre}`;
      if (SIN_CAMINO_A_PROPOSITO.has(clave)) continue;

      const llamada = new RegExp(`\\b${nombre}\\s*\\(`, "g");
      const declara = new RegExp(`function\\s+${nombre}\\s*\\(`, "g");

      const enAlcanzable = (codigoAlcanzable.match(llamada) || []).length;
      const enOtros      = (otrosServicios.match(llamada) || []).length;
      const enPropio     = Math.max(0,
        (propio.match(llamada) || []).length - (propio.match(declara) || []).length);
      const enPruebas    = (codigoPruebas.match(llamada) || []).length;

      if (enAlcanzable === 0 && enOtros === 0 && enPropio === 0 && enPruebas > 0) {
        hallazgos.push(`${clave}  (${enPruebas} usos en pruebas, 0 en el sistema)`);
      }
    }
  }
  return hallazgos;
}

test("toda excepción de esta lista trae un motivo con sustancia", () => {
  // La lista de excepciones es el punto por donde un detector se apaga: se
  // agrega una entrada, se deja el motivo en blanco, y el detector pasa sin
  // medir. Se exige que el motivo diga algo.
  for (const [clave, motivo] of SIN_CAMINO_A_PROPOSITO) {
    assert.ok(motivo && motivo.length > 40,
      `la excepción de ${clave} necesita un motivo que explique por qué esa ` +
      `función no necesita camino desde la aplicación`);
    assert.match(clave, /^\w+\.\w+$/, `la clave ${clave} tiene que ser modulo.funcion`);
  }
});

test("el detector reconoce el caso que lo originó", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y de eso ya
  // hubo dos casos en este repositorio.
  //
  // `markRndcResult` era el caso: definida, exportada, con la lógica completa,
  // siete usos en pruebas y CERO en rutas. Ahora tiene ruta, así que el
  // detector ya no la nombra; se comprueba que la mecánica distinga los dos
  // estados.
  const codigoRutas = Object.values(leerCarpeta("routes")).map(sinComentarios).join("\n");
  assert.match(codigoRutas, /markRndcResult\s*\(/,
    "markRndcResult tiene que tener ruta: si deja de tenerla, la cola del RNDC " +
    "vuelve a ser de solo escritura");

  // Y una función inventada que no existe en ninguna parte no debe contarse
  // como alcanzable.
  assert.ok(!new RegExp("\\bfuncionQueNoExiste\\s*\\(").test(codigoRutas));
});

test("ninguna función de servicio queda probada e inalcanzable", () => {
  const hallazgos = funcionesSinCamino();

  assert.deepEqual(hallazgos, [],
    "Estas funciones están exportadas y probadas, y NADA en la aplicación las " +
    "llama: ni una ruta, ni otro servicio, ni su propio archivo. La lógica es " +
    "correcta y nadie puede llegar a ella.\n\n" +
    "Es la clase de defecto que más veces apareció en este proyecto: la cola " +
    "del RNDC era de solo escritura por esto, la lista de verificación de una " +
    "auditoría no se podía responder por esto, y el vencimiento de una " +
    "autorización era inalcanzable por esto. Las tres estaban probadas en " +
    "verde.\n\n" +
    "Móntele una ruta, o agréguela a SIN_CAMINO_A_PROPOSITO con el motivo por " +
    "el que no la necesita.\n\nFunciones:\n  " + hallazgos.join("\n  "));
});
