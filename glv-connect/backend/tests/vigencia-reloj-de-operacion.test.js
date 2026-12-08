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
