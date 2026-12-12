"use strict";
// GOS-45 · Detector de CLASE: ninguna vigencia se compara contra el reloj del
// servidor.
//
// POR QUÉ ESTE ARCHIVO EXISTE
//
// El defecto se arregló tres veces en este sistema —la resolución de la DIAN,
// las vigencias de funciones, las autoridades— y las tres veces volvió, porque
// el fragmento de la condición estaba escrito a mano en SIETE sitios y el
// arreglo llegaba a uno:
//
//   services/permissionAccess.js   arreglado en GOS-29
//   services/authority.js          arreglado en GOS-34 (y le quedó una copia
//                                  muerta con el defecto adentro)
//   services/sodEngine.js          nunca
//   routes/commercial.js  (×4)     nunca
//
// Lo encontró una auditoría divergente, y lo encontró porque la suite entera se
// ponía roja todos los días a las 19:00 de Bogotá: quince pruebas que pasaban
// de día fallaban de noche. Un «2592 pruebas, 0 fallas» era verdad media
// jornada.
//
// Y la prueba que vigilaba esto hacía `grep` de la palabra `fechaLocal` en un
// archivo. Pasaba con el defecto presente, mientras dos pruebas de conducta
// veinte líneas más arriba fallaban. Esa prueba se reemplazó por conducta en
// `tests/rutas-vigencia-ip.test.js`; este archivo cierra la clase.
//
// QUÉ MIDE Y POR QUÉ ASÍ
//
// Este sí es un detector de forma del código y no de conducta, a propósito: lo
// que hay que prohibir es el PATRÓN, en todos los archivos a la vez, incluidos
// los que todavía no existen. Una prueba de conducta por sitio no serviría,
// porque el defecto solo se ve cinco horas al día y la suite corre a cualquier
// hora. La conducta la prueban los tres casos de `rutas-vigencia-ip` y los
// tres de `authority`.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const CARPETAS = ["services", "routes", "middleware", "db", "utils"];

// Columnas que son una VIGENCIA: lo que decide si un permiso, una tarifa, una
// autoridad o una resolución está en pie hoy. No incluye los `*_at`, que son
// sellos de auditoría y van en UTC a propósito.
const VIGENCIA = String.raw`\b\w*\.?(?:valid_from|valid_until|effective_from|effective_to)\b`;

// El reloj del servidor, en sus dos formas de SQLite y en la de JavaScript.
const RELOJ = String.raw`(?:\b(?:date|datetime)\s*\(\s*'now'\s*\)|new Date\(\)\.toISOString\(\))`;

// Se exige que el reloj sea el VALOR o el COMPARANDO de la columna, y no que
// esté en la misma línea.
//
// POR QUÉ: la primera versión de esta prueba acusó a
// `managementCore.js`, donde dice
//
//   SET approved_at = datetime('now'), valid_from = ?, valid_until = ?
//
// Ahí el reloj es de `approved_at`, que es un sello de auditoría y está bien
// en UTC; las dos vigencias van por parámetro y son correctas. Un detector que
// mira la línea entera acusa al que ya lo hizo bien, y un detector que acusa a
// los inocentes se desactiva. Se le exige un operador en medio.
const OPERADOR = String.raw`\s*(?:=|<=?|>=?|\|\||\?\?)\s*`;
const EL_RELOJ_ES_LA_VIGENCIA = new RegExp(
  `(?:${VIGENCIA}${OPERADOR}${RELOJ})|(?:${RELOJ}${OPERADOR}${VIGENCIA})`);

function archivosJs(dir) {
  const salida = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...archivosJs(p));
    else if (e.name.endsWith(".js")) salida.push(p);
  }
  return salida;
}

// Se descartan las líneas de comentario antes de buscar. Varios de estos
// archivos CITAN el patrón viejo para explicar el defecto que cerraron, y esa
// cita no es código. Ya caí en esta trampa dos veces: una prueba que lee los
// comentarios como si fueran código acusa justamente al que documentó bien.
function sinComentarios(texto) {
  return texto.split("\n").map(l =>
    /^\s*(\/\/|\*|\/\*|--)/.test(l) ? "" : l);
}

const EXCEPCIONES = new Map([
  // `fechaLocal` es el que DEFINE la conversión: tiene que nombrar el reloj
  // para poder corregirlo. Es el único sitio del sistema que puede.
  [path.join("utils", "fechaLocal.js"),
   "Es el dueño de la decisión de zona: acá vive la conversión que los demás usan."],
]);

// ─── El detector se prueba a sí mismo ──────────────────────────────────────
//
// Las tres pruebas de abajo afirman que una lista está vacía. Una lista vacía
// es también lo que devuelve un detector roto, y de eso ya hubo dos casos en
// este repositorio: una prueba que hacía `grep` de una palabra y pasaba con el
// defecto presente, y otra que buscaba `INSERT INTO <tabla>` en código que
// arma el nombre de la tabla por interpolación, así que no podía encontrar
// nada nunca.
//
// Por eso acá va primero el detector contra los siete defectos REALES que
// existieron —copiados textualmente de los commits que los cerraron— y contra
// las seis líneas correctas que no puede acusar.
test("el detector caza los defectos que existieron y no acusa a los correctos", () => {
  const DEFECTOS_REALES = [
    // sodEngine.js, la copia con los dos defectos vivos.
    "AND (valid_until IS NULL OR valid_until >= datetime('now'))",
    "const VIGENTE = `(valid_from IS NULL OR valid_from <= date('now'))",
    // routes/commercial.js, la tarifa vigente al cotizar.
    "AND valid_from <= date('now')",
    "valid_from || new Date().toISOString().slice(0, 10)",
    // managementCore.js, la versión del procedimiento que se vuelve obsoleta.
    "SET status = 'OBSOLETA', valid_until = date('now')",
    // occupationalSafety.js, el permiso de trabajo en altura.
    "vencido: p.valid_until < new Date().toISOString().slice(0, 19)",
    // animalHealth.js, la regla de densidad de carga vigente.
    "AND (effective_to IS NULL OR effective_to >= date('now'))",
  ];
  const CORRECTOS = [
    // El sello de auditoría en UTC junto a dos vigencias por parámetro: esto
    // está bien y la primera versión de esta prueba lo acusaba.
    "SET approved_at = datetime('now'), valid_from = ?, valid_until = ?",
    "AND ${fecha.vigenteSql()}",
    "AND (ua.valid_from IS NULL OR ua.valid_from <= ?)",
    "created_at TEXT NOT NULL DEFAULT (datetime('now'))",
    "vencido: fecha.vencido(p.valid_until)",
    ".run(dia, v.document_id);",
  ];

  for (const linea of DEFECTOS_REALES) {
    assert.ok(EL_RELOJ_ES_LA_VIGENCIA.test(linea),
      `el detector dejaría pasar un defecto real: ${linea}`);
  }
  for (const linea of CORRECTOS) {
    assert.ok(!EL_RELOJ_ES_LA_VIGENCIA.test(linea),
      `el detector acusa a una línea correcta: ${linea}`);
  }
});

test("ninguna vigencia se compara contra el reloj del servidor", () => {
  const culpables = [];

  for (const carpeta of CARPETAS) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;

    for (const archivo of archivosJs(dir)) {
      const rel = path.relative(RAIZ, archivo);
      if (EXCEPCIONES.has(rel)) continue;

      const lineas = sinComentarios(fs.readFileSync(archivo, "utf8"));
      lineas.forEach((linea, i) => {
        if (!EL_RELOJ_ES_LA_VIGENCIA.test(linea)) return;
        culpables.push(`${rel}:${i + 1}  ${linea.trim().slice(0, 90)}`);
      });
    }
  }

  assert.deepEqual(culpables, [],
    "Una vigencia comparada o estampada con el reloj del servidor está en el " +
    "calendario equivocado: el servidor corre en UTC y la operación está en " +
    "Bogotá (UTC−5) y en Brasil (UTC−3), así que cinco horas de cada día el " +
    "servidor ya cree que es mañana.\n\n" +
    "Use fechaLocal.vigenteSql() para la condición completa, " +
    "fechaLocal.diaDeVigenciaSql(col) para una sola columna de vigencia, " +
    "fechaLocal.diaLocalSql(col) para el día de un instante guardado en UTC, " +
    "o fechaLocal.hoy() para escribir.\n\n" +
    "Sitios:\n  " + culpables.join("\n  "));
});

test("el día de un instante guardado en UTC no se compara con date() pelado", () => {
  // La otra cara: `created_at` y `opened_at` SÍ van en UTC, y está bien, pero
  // entonces su DÍA no se puede comparar contra el día de la operación sin
  // convertirlo. Así se callaban los dos avisos de duplicado —el segundo
  // despacho de la misma placa, la operación idéntica ya abierta— entre las
  // 19:00 y la medianoche de Bogotá.
  const culpables = [];
  const INSTANTES = /\bdate\s*\(\s*\w*\.?(created_at|opened_at|granted_at|issued_at)\s*\)/;

  for (const carpeta of CARPETAS) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;
    for (const archivo of archivosJs(dir)) {
      const rel = path.relative(RAIZ, archivo);
      if (EXCEPCIONES.has(rel)) continue;
      sinComentarios(fs.readFileSync(archivo, "utf8")).forEach((linea, i) => {
        if (INSTANTES.test(linea)) {
          culpables.push(`${rel}:${i + 1}  ${linea.trim().slice(0, 90)}`);
        }
      });
    }
  }

  assert.deepEqual(culpables, [],
    "El día de una columna estampada en UTC se saca con " +
    "fechaLocal.diaLocalSql(columna), no con date(columna): si no, el día " +
    "cambia cinco horas antes de que cambie en la operación.\n\nSitios:\n  " +
    culpables.join("\n  "));
});

test("el fragmento de vigencia vive en un solo sitio", () => {
  // Lo que de verdad falló acá no fue el defecto: fue que había siete copias y
  // el arreglo llegó a una. Esta prueba cuenta las copias.
  const copias = [];
  for (const carpeta of ["services", "routes", "middleware"]) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;
    for (const archivo of archivosJs(dir)) {
      const texto = sinComentarios(fs.readFileSync(archivo, "utf8")).join("\n");
      // La forma de la condición completa, escrita a mano.
      if (/valid_from\s+IS\s+NULL\s+OR[\s\S]{0,120}valid_until\s+IS\s+NULL\s+OR/i.test(texto)) {
        copias.push(path.relative(RAIZ, archivo));
      }
    }
  }

  assert.deepEqual(copias, [],
    "La condición de vigencia completa está escrita a mano acá. Llame a " +
    "fechaLocal.vigenteSql() en su lugar: este sistema ya tuvo siete copias " +
    "de este fragmento, y los dos defectos que se cerraron en una siguieron " +
    "vivos en las otras seis durante semanas.\n\nCopias:\n  " +
    copias.join("\n  "));
});

// ─── GOS-61 · La otra mitad de la misma clase ───────────────────────────────
//
// Las pruebas de arriba cazan el reloj del servidor dentro del SQL. Este cierra
// el lado de JavaScript, que es por donde se me escapó:
//
//   new Date("2026-12-08 14:30:00")
//
// Ese es el formato que devuelve `datetime('now')` de SQLite: UTC y sin la Z.
// JavaScript lo interpreta como hora LOCAL del servidor, así que el mismo dato
// vale distinto según dónde corra el proceso:
//
//   en Bogotá (UTC−5) queda cinco horas en el FUTURO;
//   en Tokio (UTC+9), nueve horas en el PASADO.
//
// Lo encontré corriendo la suite entera en `Asia/Tokyo` para verificar el
// calendario de festivos: tres pruebas de alta de clientes fallaban, y fallaban
// porque el código de verificación nacía vencido. En Bogotá el efecto era el
// contrario y peor: un código de alta válido CINCO HORAS de más.
//
// Dos sitios en `routes/registration.js`: el vencimiento del código y el
// momento a partir del cual se puede reenviar. Los dos usan ya
// `fecha.vencido` y `fecha.instanteDe`.
//
// Y no es un defecto que se vea en un servidor UTC, que es donde corre esto
// hoy. Eso es justo lo que lo hace peligroso: está dormido hasta que alguien
// cambie la zona del contenedor.

// Un instante guardado leído como hora local. Se exige la Z o el paso por
// `fecha`, que es donde vive la conversión.
const INSTANTE_LEIDO_COMO_LOCAL =
  /new Date\(\s*[A-Za-z_$][\w$.]*\.(?:\w*_at|\w*_until|\w*_from|deadline\w*)\s*\)/;

test("el detector caza el instante leído como hora local, y no acusa a los correctos", () => {
  // Primero contra los dos defectos REALES, copiados de cómo estaban escritos.
  const DEFECTOS_REALES = [
    "if (new Date(record.expires_at) < new Date()) {",
    "const resendAt = new Date(new Date(pending.created_at).getTime() + 60_000);",
  ];
  const CORRECTOS = [
    // Las tres formas correctas: la Z puesta a mano, y las dos puertas de
    // `fecha`. La primera la tiene `occupationalSafety.js` y estaba bien.
    'new Date(permit.valid_until.replace(" ", "T") + "Z")',
    "fecha.vencido(record.expires_at)",
    "new Date(fecha.instanteDe(pending.created_at) + 60_000)",
    // Y un `new Date()` pelado, que es el instante de ahora y es correcto.
    "const ahora = new Date();",
  ];

  for (const linea of DEFECTOS_REALES) {
    assert.ok(INSTANTE_LEIDO_COMO_LOCAL.test(linea),
      `el detector dejaría pasar un defecto real: ${linea}`);
  }
  for (const linea of CORRECTOS) {
    assert.ok(!INSTANTE_LEIDO_COMO_LOCAL.test(linea),
      `el detector acusa a una línea correcta: ${linea}`);
  }
});

test("ningún instante guardado se lee como hora local del servidor", () => {
  const culpables = [];
  for (const carpeta of CARPETAS) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;
    for (const archivo of archivosJs(dir)) {
      sinComentarios(fs.readFileSync(archivo, "utf8")).forEach((linea, i) => {
        if (INSTANTE_LEIDO_COMO_LOCAL.test(linea)) {
          culpables.push(`${path.relative(RAIZ, archivo)}:${i + 1}  ${linea.trim()}`);
        }
      });
    }
  }

  assert.deepEqual(culpables, [],
    "Acá se lee un instante guardado con `new Date(fila.columna)`. El formato " +
    "de SQLite —«2026-12-08 14:30:00»— se interpreta como hora LOCAL del " +
    "servidor, así que el valor se corre el desfase de la zona: en Bogotá " +
    "cinco horas al futuro, en Tokio nueve al pasado.\n\n" +
    "Use fecha.vencido(valor) para comparar contra ahora, o " +
    "fecha.instanteDe(valor) para obtener los milisegundos.\n\nSitios:\n  " +
    culpables.join("\n  "));
});

test("este archivo no perdió ninguna prueba por el camino", () => {
  // Borrar una prueba de más es silencioso: nada se pone rojo. Ya pasó en
  // `tests/endpoints-sin-pantalla.test.js`, donde un corte se llevó el
  // trinquete y solo se notó porque dejó de aparecer en la salida.
  const texto = fs.readFileSync(__filename, "utf8");
  const pruebas = (texto.match(/^test\(/gm) || []).length;
  assert.equal(pruebas, 8,
    `este archivo tiene que tener 8 pruebas y tiene ${pruebas}. Si agregó una, ` +
    `suba el número; si falta una, alguien la borró sin querer.`);
});

// ─── GOS-267 · EL MISMO RELOJ, DENTRO DE LAS SIEMBRAS DE PRUEBA ─────────────
//
// LO QUE PASÓ, Y POR QUÉ ESTA PRUEBA NO EXISTÍA
//
// Las detectoras de arriba miran `services`, `routes`, `middleware`, `db` y
// `utils`. No miran `tests`. Y el defecto entró por ahí:
// `asignacion-de-cargos.test.js` sembraba una vigencia de salario con
// `valid_from = date('now')` —la fecha UTC de SQLite— y el panel la compara
// contra la fecha LOCAL. A las 00:0x UTC, en America/Bogota, la vigencia
// quedaba sembrada en el FUTURO y el cargo salía «sin costear»: la suite se
// cayó al cruzar la medianoche UTC, sin que ningún cambio la rompiera.
//
// Es la segunda vez en la sesión que el reloj del servidor se cae dentro de
// una prueba después de estar cerrado en el código. Una siembra que usa el
// reloj equivocado no es «solo una prueba»: es una prueba que dice que el
// sistema funciona cinco horas al día y que miente las otras diecinueve, o al
// revés.
//
// POR QUÉ SE PROHÍBE Y NO SE «TOLERA EN PRUEBAS»
//
// La forma correcta de decir «hoy» en este repositorio es `fecha.hoy()`, y
// vale igual para una siembra. Tolerarlo en pruebas deja la puerta por donde
// volvió.
test("ninguna siembra de prueba usa el reloj UTC de SQLite", () => {
  const dir = path.join(RAIZ, "tests");
  const culpables = [];
  for (const archivo of archivosJs(dir)) {
    const rel = path.relative(RAIZ, archivo);
    // Este archivo cita los defectos textualmente para medir su propio
    // detector: acusarlo obligaría a borrar los ejemplos que lo hacen medir.
    if (rel.endsWith("vigencia-reloj-de-operacion.test.js")) continue;
    const lineas = sinComentarios(fs.readFileSync(archivo, "utf8"));
    lineas.forEach((linea, i) => {
      // SOLO `date('now')`, y el motivo vale escrito.
      //
      // `datetime('now')` es un SELLO DE HORA y en UTC está bien: es la misma
      // razón por la que este archivo ya exime `DEFAULT (datetime('now'))`.
      // La primera versión de esta prueba lo prohibía también, y marcó una
      // siembra mía de `upload_date` que no tiene nada de malo — un detector
      // que acusa a lo correcto se desactiva en una semana.
      //
      // Lo que se rompe al cruzar la medianoche es la FECHA: `date('now')`
      // comparada contra el día local de la operación. Eso es lo que se
      // prohíbe, y es exactamente lo que falló en GOS-267.
      if (/\bdate\(\s*'now'\s*\)/.test(linea) && !/DEFAULT\s*\(/.test(linea)) {
        culpables.push(`${rel}:${i + 1}  ${linea.trim().slice(0, 110)}`);
      }
    });
  }

  assert.deepEqual(culpables, [],
    "Una siembra de prueba usa el reloj UTC de SQLite. Use `fecha.hoy()` —la " +
    "fecha local— que es lo que el sistema entiende por hoy. Con `date('now')` " +
    "la prueba cambia de resultado al cruzar la medianoche UTC, que es lo que " +
    `pasó en GOS-267.\n\nSitios:\n  ${culpables.join("\n  ")}`);
});
