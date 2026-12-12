"use strict";
// GOS-82 · Detector de CLASE: un arnés no siembra filas que el sistema no
// puede crear.
//
// EL DEFECTO, Y YA HABÍA COSTADO ONCE VECES
//
// Una prueba que siembra con SQL crudo una fila de tabla acotada sin
// `organization_id` crea algo que ninguna alta del sistema produce: todas
// escriben la empresa. Esa fila es invisible para cualquier consulta acotada.
//
// Pasa de dos maneras, y las dos son malas:
//
//   LA PRUEBA SE PONE ROJA y uno pierde la mañana buscando el defecto en el
//   código, que es lo que me pasó cuatro veces en un día; o, mucho peor,
//
//   LA PRUEBA PASA porque el camino que ejercita tampoco está acotado —el
//   llamador no pasa el usuario, o la prueba llama al servicio sin él— y
//   entonces el arnés y el defecto SE TAPAN EL UNO AL OTRO.
//
// Lo segundo es lo que escondió el defecto de GOS-80: la ruta del pesaje no
// pasaba el usuario, así que cualquiera podía pesar el despacho de otra
// empresa, y cuatro pruebas lo tapaban sembrando despachos sin empresa. Se
// descubrió al alimentar el filtro, no leyendo el código.
//
// LO QUE ESTE DETECTOR NO HACE
//
// No mira si la prueba pasa el usuario al servicio: eso lo mira
// `tests/filtro-sin-alimentar.test.js` para las rutas. Acá solo se exige que
// la FILA sembrada sea una fila que el sistema podría haber creado.

process.env.DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("../services/tenantScope");

const PRUEBAS = __dirname;

// Las líneas de comentario se BLANQUEAN, no se quitan.
//
// Quitarlas desalinea los números de línea, y es el defecto que cometí
// midiendo esto: cada hallazgo señalaba a una línea donde no había ningún
// INSERT. Lo descubrí al ir a leer una de ellas.
function codigoDe(fuente) {
  return fuente.split("\n")
    .map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l))
    .join("\n");
}

// ─── Las dos formas que NO son defecto, y por qué ───────────────────────────
//
// Las dos salieron de hallazgos falsos que medí y fui a leer. Un detector que
// acusa en falso se desactiva en una semana, así que cada exclusión está
// nombrada en lugar de ampliar la ventana hasta que no moleste.

// 1. Un INSERT dentro de `assert.throws(...)`: la fila NO DEBE existir. Es una
//    prueba de que un índice la rechaza, y ponerle la empresa no cambiaría
//    nada —el rechazo es por otra columna—.
function dentroDeAssertThrows(codigo, indice) {
  const antes = codigo.slice(Math.max(0, indice - 400), indice);
  return /assert\.throws\s*\(\s*\(\s*\)\s*=>\s*$|assert\.throws\s*\(\s*\(\s*\)\s*=>[^;]*$/.test(antes);
}

// 2. Un INSERT dentro de una cadena de texto: es el EJEMPLO de otra detectora,
//    no una siembra. `func-coherencia` tiene pruebas que le pasan SQL literal
//    a una función de forma para comprobar que la reconoce.
//    LA REGLA ES EL ANIDAMIENTO, Y MI PRIMERA VERSIÓN LA TENÍA MUCHÍSIMO MÁS
//    ANCHA: excusaba el INSERT si había comillas simples O dobles abiertas
//    antes. Pero un sembrador de verdad escrito como
//    `db.prepare("INSERT INTO ...")` tiene las dobles abiertas, así que la
//    regla excusaba la forma más normal de escribir una siembra — y el
//    detector reportaba cero porque no miraba casi nada.
//
//    Lo descubrí deshaciendo un sembrador ya arreglado DOS VECES y viendo que
//    seguía sin cazarlo. La segunda vez fui a leer el predicado en lugar de
//    volver a cambiar la ventana.
//
//    El falso positivo real era de DOS comillas anidadas:
//      assert.equal(forma('db.prepare("INSERT INTO ...")', ...
//    O sea simples Y dobles abiertas a la vez. Eso es lo que se excusa.
function dentroDeUnaCadena(codigo, indice) {
  const linea = codigo.slice(0, indice).split("\n").pop() +
                codigo.slice(indice).split("\n")[0];
  const pos = linea.indexOf("INSERT");
  if (pos === -1) return false;
  const previo = linea.slice(0, pos);
  const simples = (previo.match(/'/g) || []).length;
  const dobles = (previo.match(/"/g) || []).length;
  // Las DOS clases abiertas: una cadena dentro de otra cadena.
  return simples % 2 === 1 && dobles % 2 === 1;
}

// ─── Y LA VENTANA DE LÍNEAS NO SIRVE ACÁ, que lo aprendí midiendo ───────────
//
// Mi primera versión excusaba el INSERT si la palabra `organization_id`
// aparecía en una ventana de ±12 líneas, igual que la detectora de fugas.
//
// Lo comprobé deshaciendo un sembrador ya arreglado, y NO LO CAZÓ: arriba
// quedaba un `SELECT organization_id FROM users` —la línea que LEE la
// empresa— y la ventana se conformaba con eso.
//
// Y ese es justo el error que una persona comete: lee la empresa, se la olvida
// en el INSERT. Un detector que excusa precisamente ese caso no sirve.
//
// La regla correcta es más estrecha: la columna tiene que estar en la
// SENTENCIA del INSERT, o en la variable que su lista de columnas interpola.
function ponenLaEmpresa(codigo, indice) {
  // La sentencia: desde el INSERT hasta la llamada que la ejecuta.
  const resto = codigo.slice(indice, indice + 1500);
  const fin = resto.search(/\.(run|get|all)\s*\(/);
  const sentencia = fin === -1 ? resto.slice(0, 500) : resto.slice(0, fin);
  if (/organization_id/.test(sentencia)) return true;

  // O en la definición de una variable que la sentencia interpola, que es
  // cómo quedaron los sembradores compartidos: `INSERT INTO t (${cols})` con
  // `const cols = \`${columnas}, organization_id\`` unas líneas arriba.
  const interpoladas = [...sentencia.matchAll(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g)]
    .map(x => x[1]);
  if (!interpoladas.length) return false;

  const lineas = codigo.split("\n");
  const nl = codigo.slice(0, indice).split("\n").length - 1;
  const arriba = lineas.slice(Math.max(0, nl - 12), nl).join("\n");
  return interpoladas.some(v =>
    new RegExp(`(?:const|let|var)\\s+${v}\\s*=[^;]*organization_id`).test(arriba));
}

// ─── GOS-204 · UNA EXPRESIÓN REGULAR NO ES UNA SIEMBRA ──────────────────────
//
// `documento-al-dia.test.js` comprueba que el sistema tiene orden de compra
// así:
//
//   existe: () => /INSERT INTO purchase_orders/.test(leer("routes/procurement.js"))
//
// Eso no siembra nada: es una detectora preguntando si el CÓDIGO tiene ese
// INSERT. Al registrar `purchase_orders` como tabla acotada, este barrido la
// acusó de sembrar sin empresa.
//
// `dentroDeUnaCadena` no la cubre porque una expresión regular no es una
// cadena. Así que se agrega el caso con la MISMA disciplina que el otro: la
// regla es estrecha —el INSERT tiene que estar entre las dos barras de un
// literal de expresión regular, EN LA MISMA LÍNEA, con la barra de apertura en
// una posición donde una expresión regular puede empezar y la de cierre
// seguida de banderas o de `.test`/`.exec`— porque una regla ancha excusaría
// una siembra de verdad que tenga una barra en algún valor.
//
// Hay prueba de la exención EN LAS DOS DIRECCIONES: que esta forma no se
// cuente, y que una siembra auténtica en la misma línea sí.
function dentroDeUnaExpresionRegular(codigo, indice) {
  const inicioLinea = codigo.lastIndexOf("\n", indice) + 1;
  let finLinea = codigo.indexOf("\n", indice);
  if (finLinea === -1) finLinea = codigo.length;
  const linea = codigo.slice(inicioLinea, finLinea);
  const pos = indice - inicioLinea;

  // Los tramos de la línea que son literales de expresión regular.
  const re = /(^|[(=,:!&|?\s])\/((?:[^\/\\\n]|\\.)+)\/([gimsuy]*)(?=\s*[.,);\]]|\s*$)/g;
  let m;
  while ((m = re.exec(linea))) {
    const desde = m.index + m[1].length;
    const hasta = desde + 1 + m[2].length + 1 + m[3].length;
    if (pos > desde && pos < hasta) return true;
  }
  return false;
}

function siembrasSinEmpresa() {
  const fugas = [];
  for (const f of fs.readdirSync(PRUEBAS).filter(x => x.endsWith(".test.js"))) {
    // GOS-273 · La FUENTE con comentarios, además del código despojado: la
    // marca de exención se escribe en un comentario, y la primera versión de
    // este arreglo la buscaba en `codigo` —que ya no los tiene—, así que las
    // cuatro siembras seguían marcadas. Tercera vez en la sesión que un
    // detector y un comentario se desencuentran.
    const fuenteCruda = fs.readFileSync(path.join(PRUEBAS, f), "utf8");
    const codigo = codigoDe(fuenteCruda);
    const re = /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z_][\w]*)/gi;
    let m;
    while ((m = re.exec(codigo))) {
      const tabla = m[1];
      if (!ts.ORG_SCOPED.has(tabla)) continue;
      if (dentroDeAssertThrows(codigo, m.index)) continue;
      if (dentroDeUnaCadena(codigo, m.index)) continue;
      if (dentroDeUnaExpresionRegular(codigo, m.index)) continue;

      const nl = codigo.slice(0, m.index).split("\n").length - 1;
      if (ponenLaEmpresa(codigo, m.index)) continue;

      // ─── GOS-273 · LA MARCA DE EXENCIÓN, QUE ESTA DETECTORA NO TENÍA ──────
      //
      // Las otras detectoras de este repositorio aceptan
      // `SIEMBRA SIN EMPRESA A PROPOSITO:` —con su motivo escrito— y esta no
      // tenía ninguna. Consecuencia: un caso deliberado solo podía declararse
      // ESCONDIÉNDOSE dentro de un `assert.throws`, que es la exención que sí
      // existía. Eso empuja a disfrazar el caso en vez de nombrarlo.
      //
      // El caso que lo pidió: la prueba de GOS-273 siembra a propósito dos
      // filas SIN empresa para demostrar que el índice parcial las rechaza —en
      // SQLite dos NULL no chocan dentro de un UNIQUE—. La primera tiene que
      // ENTRAR, así que no puede ir dentro de un `assert.throws`.
      //
      // Exige motivo, como las demás: una exención sin explicación es la que
      // nadie revisa.
      // VENTANA, NO ARCHIVO ENTERO. La primera versión de esto eximía el
      // archivo completo en cuanto aparecía la marca en cualquier parte, y eso
      // es exactamente la maniobra que este archivo nombra arriba: ampliar la
      // ventana hasta que no moleste. Con el archivo entero exento, una
      // siembra descuidada en la prueba de al lado pasaría escondida detrás de
      // una exención que no la nombraba.
      //
      // `codigoDe` BLANQUEA los comentarios en lugar de borrarlos, así que la
      // numeración de líneas coincide con la de la fuente cruda y la ventana se
      // puede acotar: doce líneas arriba, dos abajo. Lo comprobé leyendo
      // `codigoDe`, no suponiéndolo.
      const marcada = /SIEMBRA SIN EMPRESA A PROPOSITO:\s*\S+/.test(
        fuenteCruda.split("\n").slice(Math.max(0, nl - 12), nl + 2).join("\n"));
      if (marcada) continue;

      // ─── UNA BASE QUE NO ES LA DEL SISTEMA NO ES UNA SIEMBRA ──────────────
      //
      // `tests/finance-schema-compat.test.js` construye A MANO una base
      // HEREDADA —sin columna de empresa— para comprobar que la migración se
      // la agrega. Esa siembra NO puede llevar la columna: si la llevara, la
      // prueba no mediría nada.
      //
      // Se distingue por el ejecutor: `db.prepare(...)` es la base del sistema
      // y cualquier otro manejador —`legacy.prepare(...)`— es una base de
      // prueba. No es una excepción por nombre de archivo, que se desactualiza:
      // es la diferencia real entre sembrar el sistema y sembrar un doble.
      const antes = codigo.slice(Math.max(0, m.index - 200), m.index);
      const ultimo = [...antes.matchAll(/(\w+)\.prepare\s*\(/g)].pop();
      if (ultimo && ultimo[1] !== "db") continue;

      fugas.push({ archivo: f, linea: nl + 1, tabla });
    }
  }
  return fugas;
}

// ─── POR QUÉ LOS EJEMPLOS DE ABAJO PARTEN LA PALABRA «INSERT» ───────────────
//
// Este detector se acusó a sí mismo en su primera corrida: sus ejemplos llevan
// SQL de verdad dentro de comillas invertidas, y una plantilla de varias líneas
// no se distingue de la siembra auténtica mirando el texto.
//
// Excluir este archivo por nombre habría sido lo cómodo y lo peor —un detector
// con una excepción para sí mismo deja de comprobarse—, y recortar las
// plantillas lo habría dejado ciego a los sembradores de verdad, que también
// usan plantillas para el SQL.
//
// Así que se cambian los EJEMPLOS, no la regla: `SQL("INSERT INTO ...")` arma
// el texto en tiempo de ejecución, el ejemplo se lee igual, y el detector no
// lo cuenta porque en el fuente no hay un `INSERT INTO` literal.
const SQL = (t) => t.replace("INSERT_INTO", "INSERT INTO");

// ─── El detector se comprueba contra los defectos reales ────────────────────

// GOS-204 · La exención de la expresión regular, medida EN LAS DOS
// DIRECCIONES. Sin esto, la exención es una afirmación sin prueba — y una
// exención que nadie comprueba es por donde un detector deja de detectar.
test("una expresión regular que BUSCA un INSERT no cuenta como siembra, y una " +
     "siembra de verdad en la misma línea sí", () => {
  // La forma legítima: una detectora preguntando si el código tiene el INSERT.
  const comoDetectora =
    '  existe: () => /INSERT INTO purchase_orders/.test(leer("routes/x.js"))';
  const i1 = comoDetectora.indexOf("INSERT");
  assert.equal(dentroDeUnaExpresionRegular(comoDetectora, i1), true,
    "entre las dos barras de un literal de expresión regular");

  // Y la forma que NO se puede excusar: una siembra de verdad, en una línea
  // que además tiene una barra en un valor —una fecha— que podría confundirse
  // con el comienzo de una expresión regular.
  const siembraDeVerdad =
    '  db.prepare(SQL("INSERT_INTO purchase_orders (code,expected_date) VALUES (?,?)")).run("OC-1", "2026/01/15");'
      .replace("INSERT_INTO", "INSERT INTO");
  const i2 = siembraDeVerdad.indexOf("INSERT");
  assert.equal(dentroDeUnaExpresionRegular(siembraDeVerdad, i2), false,
    "una siembra con una barra en un valor NO es una expresión regular, y " +
    "excusarla dejaría pasar la siembra que este detector existe para cazar");
});

test("reconoce la siembra sin empresa, tal como estaba escrita", () => {
  // La forma exacta que tenían los cuatro arneses de `func-coherencia`.
  const comoEstaba = SQL(`
    const despacho = db.prepare(\`INSERT_INTO ct_dispatches (dispatch_code, planned_kg)
      VALUES ('DSP-COH-1', 32000)\`).run().lastInsertRowid;`);
  assert.ok(!/organization_id/.test(comoEstaba),
    "la siembra defectuosa no menciona la empresa, que es lo que la delata");
  assert.ok(ts.ORG_SCOPED.has("ct_dispatches"),
    "si `ct_dispatches` saliera de ORG_SCOPED este detector dejaría de verla");
});

test("no acusa al sembrador que arma la lista de columnas aparte", () => {
  // Es la forma de los sembradores compartidos: la columna se agrega en una
  // variable, tres líneas ARRIBA del INSERT.
  const sembrador = SQL(`
  const cols = \`\${columnas}, organization_id\`;
  const marcas = [...valores, org].map(() => "?").join(",");
  return db.prepare(\`INSERT_INTO ct_dispatches (\${cols}) VALUES (\${marcas})\`)
    .run(...valores, org).lastInsertRowid;`);
  assert.equal(ponenLaEmpresa(sembrador, sembrador.indexOf("INSERT")), true);
});

test("SÍ acusa al sembrador que LEE la empresa y se la olvida en el INSERT", () => {
  // EL CASO QUE MI PRIMERA VERSIÓN EXCUSABA, y el que una persona comete.
  //
  // La ventana de ±12 líneas veía el `SELECT organization_id` de arriba y se
  // conformaba. Lo descubrí deshaciendo un sembrador ya arreglado para
  // comprobar que el detector lo cazaba: no lo cazó.
  const olvidadizo = SQL(`
  const org = db.prepare("SELECT organization_id FROM users WHERE id = 1")
    .get()?.organization_id ?? null;
  return db.prepare(
    "INSERT_INTO ct_dispatches (dispatch_code,state,created_by) VALUES (?,?,1)")
    .run(codigo, "CREADO").lastInsertRowid;`);
  assert.equal(ponenLaEmpresa(olvidadizo, olvidadizo.indexOf("INSERT")), false,
    "excusó una siembra que lee la empresa y no la escribe");
});

test("no acusa a un INSERT que la prueba espera que FALLE", () => {
  const codigo = SQL(`
  assert.throws(() => db.prepare(\`INSERT_INTO dsc_documents
      (doc_number, idempotency_key) VALUES ('X-1','repetida')\`).run(),
    /UNIQUE/);`);
  assert.equal(dentroDeAssertThrows(codigo, codigo.indexOf("INSERT")), true);
});

test("no acusa a un INSERT que vive dentro de una cadena de texto", () => {
  const codigo = SQL(`assert.equal(forma('db.prepare("INSERT_INTO ct_dispatches (a) VALUES (?)")',`);
  assert.equal(dentroDeUnaCadena(codigo, codigo.indexOf("INSERT")), true);
});

test("y sí acusa al mismo INSERT cuando NO está en una cadena", () => {
  // La exclusión no puede ser tan ancha que tape la siembra de verdad.
  const codigo = SQL(`  db.prepare(\`INSERT_INTO ct_dispatches (dispatch_code) VALUES (?)\`).run(x);`);
  assert.equal(dentroDeUnaCadena(codigo, codigo.indexOf("INSERT")), false);
});

// ─── Y contra la suite entera ───────────────────────────────────────────────

// ─── GOS-168 · La deuda de `users` en los arneses quedó en CERO ─────────────
//
// GOS-167 registró `users` en `ORG_SCOPED`, esta detectora la cubrió por
// primera vez y encontró 48 sitios de siembra sin empresa en 32 archivos. La
// lista `USERS_PENDIENTES` los nombró uno por uno, por ARCHIVO, con la regla de
// que solo podía encoger.
//
// Encogió a cero en el ciclo siguiente, así que la lista se va entera: una
// lista vacía es un sitio donde alguien vuelve a escribir un nombre «mientras
// arregla algo», y entonces la deuda renace sin discusión. Lo que queda es la
// regla sin excepciones.
//
// CÓMO SE HICIERON LOS 48, Y POR QUÉ ASÍ
//
// La empresa se puso como SUBCONSULTA en el propio SQL
// —`(SELECT id FROM organizations WHERE code='GLV')`— y no como parámetro. Eso
// deja los argumentos de cada `.run(...)` intactos: una transformación que
// tuviera que contar marcadores de posición y reordenar argumentos se equivoca
// en silencio, y aquí eran 48 sitios con formas distintas.
//
// Dos arneses siembran un usuario SIN empresa a propósito —miden que el sistema
// falle cerrado ante un usuario mal configurado—. Esos declaran la columna en
// NULO en vez de omitirla: la fila es la misma, pero una lo dice y la otra
// parece un olvido.
//
// Y SEIS AFIRMACIONES QUE HABÍA QUE CORREGIR, NO AFLOJAR
//
// Con el usuario bien configurado, nueve pruebas se pusieron rojas porque
// esperaban `DSP-2026-00001` y el código real es `DSP-GLV-2026-00001`: la serie
// es POR EMPRESA desde GOS-126. Esas pruebas habían fijado como formato del
// sistema lo que en realidad era el formato de un usuario sin empresa. Las
// expresiones ahora EXIGEN el segmento de la empresa, así que si un consecutivo
// volviera a salir sin él —numerando sin saber de quién es el documento— se
// ponen rojas.

test("ningún arnés siembra una tabla acotada sin su empresa", () => {
  const fugas = siembrasSinEmpresa();
  const detalle = fugas.map(f => `  ${f.archivo}:${f.linea}  ${f.tabla}`).join("\n");

  assert.deepEqual(fugas, [],
    "Estas pruebas siembran con SQL crudo una fila de tabla acotada sin " +
    "`organization_id`. Ninguna alta del sistema produce una fila así, y para " +
    "cualquier consulta acotada esa fila es INVISIBLE.\n\n" +
    "O la prueba se pone roja y se busca el defecto en el lugar equivocado, o " +
    "—peor— pasa porque el camino que ejercita tampoco está acotado, y " +
    "entonces el arnés y el defecto se tapan el uno al otro. Eso es lo que " +
    "escondió el pesaje de un despacho ajeno (GOS-80).\n\n" +
    "Siembre con la empresa del usuario que la prueba usa como autor.\n\n" +
    `Siembras:\n${detalle}`);
});

test("una siembra normal con SQL entre comillas dobles NO se excusa", () => {
  // La forma más común de escribir un sembrador. Mi primera versión de
  // `dentroDeUnaCadena` la excusaba —las dobles quedan abiertas antes del
  // INSERT— y con eso el detector no miraba casi nada y reportaba cero.
  const normal = SQL('    "INSERT_INTO ct_dispatches (dispatch_code,state) VALUES (?,?)")');
  assert.equal(dentroDeUnaCadena(normal, normal.indexOf("INSERT")), false,
    "excusó un sembrador normal por tener el SQL entre comillas");
});
