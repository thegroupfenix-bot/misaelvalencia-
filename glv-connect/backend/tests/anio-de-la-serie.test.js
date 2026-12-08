"use strict";
// GOS-73 · ESTE ARCHIVO ES EL ÚNICO QUE NO FIJABA SU BASE DE DATOS
//
// Lo encontré con la suite en rojo por una prueba que yo no había tocado:
// «UNIQUE constraint failed: visual_evidence.evidence_number».
//
// Todos los demás archivos de prueba ponen `DB_PATH = ":memory:"`. Este no, así
// que usaba la base de desarrollo del disco, compartida y persistente, y
// sembraba `EVD-<año>-0007` en ella. La prueba limpia al final, pero si una
// corrida anterior murió antes de llegar a esa línea, la fila se queda: cuando
// la encontré había 216 acumuladas.
//
// O sea una prueba que pasa o falla según lo que dejaron las corridas
// anteriores, que es lo contrario de una prueba. En un clon limpio pasa, y por
// eso no se había notado.
//
// Se fija la base en memoria, como el resto: `node --test` corre cada archivo
// en su propio proceso, así que basta con ponerlo antes del primer `require`.
process.env.DB_PATH = ":memory:";

// GOS-64 · Detector de CLASE: el año de un consecutivo no sale del reloj del
// proceso.
//
// EL DEFECTO, QUE ESTABA VIVO Y DISPARABA EN 23 DÍAS
//
// `nextCode` y sus parientes estaban escritos a mano en VEINTITRÉS sitios, y
// veintidós sacaban el año de `new Date().getFullYear()`, que es el reloj del
// proceso —UTC en producción—.
//
// GOS-52 arregló UNO. Su propio comentario describía el defecto con precisión:
//
//   «El año sale del día de la OPERACIÓN y no del reloj del servidor. Era
//    `new Date().getFullYear()`, que es UTC. El 31 de diciembre a las 19:00 de
//    Bogotá el servidor ya cree que es el año siguiente, así que un consecutivo
//    expedido esa tarde saldría numerado con el año entrante.»
//
// Y se quedó en uno de veintitrés. Medido:
//
//   instante UTC                  2027-01-01T00:30:00Z
//   día de la operación (Bogotá)  2026-12-31
//   new Date(...).getFullYear()   2027
//
// POR QUÉ NO ES SOLO UN NÚMERO FEO
//
// El siguiente consecutivo se busca con `LIKE 'AUT-2027-%'`. El documento
// prematuro ya está en la serie entrante, así que el primer documento real de
// enero sale 00002 y la serie del año que cierra termina con un hueco. Una
// autoridad que revise continuidad de consecutivos ve un salto que nadie puede
// explicar, y la explicación —«lo emitimos el 31 por la tarde»— no consta en
// ninguna parte.
//
// Alcanzaba a la factura de venta, al documento comercial, al código permanente
// del cliente, a la cotización, a la operación, al hallazgo de gestión, a la
// solicitud de autorización, al dictamen veterinario y al despacho.
//
// Es la MISMA CLASE que costó siete copias de la condición de vigencia: la
// regla correcta escrita a mano en N sitios y corregida en uno. La diferencia
// es que esta vez el arreglo estaba documentado en el código y aun así no
// viajó.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const CARPETAS = ["services", "routes", "utils", "db", "db/schema", "middleware"];

// El patrón prohibido: el año tomado del reloj del proceso.
const RELOJ_DEL_PROCESO = /new Date\(\s*\)\s*\.\s*get(?:UTC)?FullYear\s*\(\s*\)/;

// La trampa que me ha pillado cinco veces en este repositorio: los archivos
// CITAN el patrón viejo en los comentarios para explicar el defecto corregido.
// Un detector que no los quita se lee a sí mismo y a su documentación.
function sinComentarios(texto) {
  return texto
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter(l => !/^\s*(\/\/|\*)/.test(l));
}

function archivos() {
  const salida = [];
  for (const carpeta of CARPETAS) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith(".js")) continue;
      salida.push({ rel: `${carpeta}/${e.name}`,
                    texto: fs.readFileSync(path.join(dir, e.name), "utf8") });
    }
  }
  return salida;
}

test("el barrido ve los archivos del backend", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y este
  // repositorio ya tuvo dos de esos.
  const n = archivos().length;
  assert.ok(n > 60, `el barrido solo vio ${n} archivos`);
});

test("el detector caza los defectos reales y no acusa a las líneas correctas", () => {
  // Copiados tal como estaban escritos en los archivos, incluida la variante
  // con getUTCFullYear que usaba el consecutivo de los documentos comerciales.
  const DEFECTOS_REALES = [
    "  const year = new Date().getFullYear();",
    "  const year  = new Date().getFullYear();",
    "  const year   = new Date().getFullYear();",
    '  return `${prefix}-${new Date().getUTCFullYear()}-${String(sequence.last_seq).padStart(6, "0")}`;',
    "    const year = Number(req.body?.year) || new Date().getFullYear();",
    "  const y = new Date().getUTCFullYear();",
  ];
  for (const linea of DEFECTOS_REALES) {
    assert.ok(RELOJ_DEL_PROCESO.test(linea),
      `el detector dejaría pasar un defecto real: ${linea}`);
  }

  const CORRECTOS = [
    "  const year = consecutivo.anioDeLaSerie();",
    "  const year = Number(fecha.hoy().slice(0, 4));",
    // Un instante de máquina sí sale del reloj: un sello de auditoría es el
    // momento en que algo pasó, no un día que una persona eligió. Si el
    // detector acusara esto, acusaría a medio sistema.
    '  const ahora = new Date().toISOString();',
    "  const limite = new Date(Date.now() + days * 86400000);",
    // Y el año de una fecha concreta, que no es el reloj.
    '  new Date(instante).getUTCFullYear()',
  ];
  for (const linea of CORRECTOS) {
    assert.ok(!RELOJ_DEL_PROCESO.test(linea),
      `el detector acusa a una línea correcta: ${linea}`);
  }
});

test("el detector distingue el defecto de su propia explicación", () => {
  // Los archivos de este proyecto citan el patrón viejo para explicar el
  // arreglo. Es la quinta vez que esto importa.
  const soloComentario = "// Era `new Date().getFullYear()`, que es UTC.\nconst x = 1;";
  assert.ok(!sinComentarios(soloComentario).some(l => RELOJ_DEL_PROCESO.test(l)),
    "una mención en un comentario no es el defecto");

  const enBloque = "/* new Date().getFullYear() */\nconst y = 2;";
  assert.ok(!sinComentarios(enBloque).some(l => RELOJ_DEL_PROCESO.test(l)));

  const enCodigo = "const year = new Date().getFullYear();";
  assert.ok(sinComentarios(enCodigo).some(l => RELOJ_DEL_PROCESO.test(l)),
    "en código sí es el defecto");
});

test("el año de la serie sale del día de la operación, no del reloj del proceso", () => {
  const culpables = [];
  for (const { rel, texto } of archivos()) {
    if (rel.endsWith("tests/anio-de-la-serie.test.js")) continue;
    sinComentarios(texto).forEach((linea, i) => {
      if (RELOJ_DEL_PROCESO.test(linea)) {
        culpables.push(`${rel}:${i + 1}  ${linea.trim()}`);
      }
    });
  }

  assert.deepEqual(culpables, [],
    "Acá se toma el año del reloj del PROCESO. En producción el proceso corre " +
    "en UTC y la operación está en Bogotá (UTC−5) y en Brasil (UTC−3): el 31 " +
    "de diciembre después de las 19:00 de Bogotá el reloj ya dice el año " +
    "entrante.\n\n" +
    "Si eso numera un consecutivo, el documento sale en la serie del año que " +
    "viene, el primer documento real de enero queda 00002 y la serie que " +
    "cierra termina con un hueco ante una autoridad.\n\n" +
    "Use consecutivo.anioDeLaSerie() —o fecha.hoy()— que salen del día de la " +
    "operación.\n\nSitios:\n  " + culpables.join("\n  "));
});

// ─── La conducta, no solo la forma ──────────────────────────────────────────

const fecha = require("../utils/fechaLocal");
const consecutivo = require("../services/consecutivo");

test("anioDeLaSerie coincide con el día de la operación y no con el reloj UTC", () => {
  assert.equal(consecutivo.anioDeLaSerie(), Number(fecha.hoy().slice(0, 4)));
});

test("el fragmento del consecutivo vive en un solo sitio", () => {
  // Lo que de verdad falló no fue el defecto: fue que había veintitrés copias y
  // el arreglo llegó a una. Esta prueba cuenta las copias.
  //
  // Lo que se busca es la FORMA del incremento escrita a mano: leer el último
  // código de una serie y sumarle uno partiendo el texto por guiones.
  const copias = [];
  for (const { rel, texto } of archivos()) {
    if (rel === "services/consecutivo.js") continue;
    const codigo = sinComentarios(texto).join("\n");
    if (/\.split\("-"\)\.pop\(\)\s*\)\s*\+\s*1/.test(codigo) ||
        /parseInt\([^)]*\.split\("-"\)\[2\][^)]*\)\s*\+\s*1/.test(codigo)) {
      copias.push(rel);
    }
  }

  // UNO conserva su propio incremento, y está nombrado a propósito:
  //
  //   services/operationSpine.js  acota la serie por organización con `IS` en
  //                               vez de `=`, porque `organization_id = NULL`
  //                               nunca es verdadero y eso le devolvía el
  //                               código 00001 a toda operación sin empresa.
  //                               Su cuerpo no es el de los demás.
  //
  // Los otros que numeran con tabla de secuencia —portOperations,
  // purchaseSupport, cashDocuments— no aparecen acá porque no leen el último
  // código: incrementan un contador, que es la forma correcta y la que aguanta
  // dos peticiones a la vez.
  //
  // Que la lista esté escrita es lo que impide que crezca en silencio.
  assert.deepEqual(copias.sort(), ["services/operationSpine.js"],
    "La forma del incremento de un consecutivo está escrita a mano acá. Si " +
    "agregó una copia, pásela por services/consecutivo.js; si quitó una, baje " +
    "la lista de esta prueba.\n\nCopias: " + copias.join(", "));
});

// ─── La otra corrección: el último número, no la última fila ────────────────

const db = require("../db/database");

test("el siguiente número sale del CÓDIGO más alto y no de la última fila", () => {
  // LA CORRECCIÓN DE CONDUCTA DE ESTE COMMIT, Y POR QUÉ IMPORTA
  //
  // Cuatro generadores buscaban el último consecutivo con `ORDER BY id DESC`,
  // o sea la última fila INSERTADA. Eso es lo mismo que el número mayor solo
  // mientras nadie inserte fuera de orden.
  //
  // Si una fila entra con un código menor —una carga de datos, una corrección
  // manual, dos peticiones a la vez— el siguiente número repite uno ya usado:
  // choca contra la restricción UNIQUE si la hay, y si no la hay, queda un
  // consecutivo duplicado en la serie.
  //
  // `services/consecutivo.js` ordena por el CÓDIGO, así que toma el mayor.
  const anio = consecutivo.anioDeLaSerie();
  // `submitted_by` es NOT NULL sin valor por omisión: una evidencia visual sin
  // quien la cargó no es una evidencia. Mi primera versión de esta prueba lo
  // omitió, y el esquema me corrigió —es la sexta vez en este proyecto que un
  // arnés de prueba resulta menos realista que el código—.
  const ins = db.prepare(
    `INSERT INTO visual_evidence (evidence_number, submitted_by, operation_id)
     VALUES (?, 'prueba_consecutivo', NULL)`);

  // Se insertan en orden de id creciente pero con el código mayor PRIMERO: la
  // última fila insertada es la del número menor.
  ins.run(`EVD-${anio}-0007`);
  ins.run(`EVD-${anio}-0003`);

  const siguiente = consecutivo.porPrefijoYAnio(
    "EVD", "visual_evidence", "evidence_number", 4);

  assert.equal(siguiente, `EVD-${anio}-0008`,
    `tomó ${siguiente}. Ordenando por id habría dado EVD-${anio}-0004, que ya ` +
    `está libre pero deja el 0008 colgando, y si el 0004 existiera repetiría ` +
    `un consecutivo emitido.`);

  db.prepare("DELETE FROM visual_evidence WHERE evidence_number LIKE ?")
    .run(`EVD-${anio}-%`);
});

test("una serie vacía empieza en 1, con el ancho que le toca", () => {
  const anio = consecutivo.anioDeLaSerie();
  assert.equal(
    consecutivo.porPrefijoYAnio("ZZZ", "visual_evidence", "evidence_number", 4),
    `ZZZ-${anio}-0001`);
  assert.equal(
    consecutivo.porPrefijoYAnio("ZZZ", "visual_evidence", "evidence_number", 6),
    `ZZZ-${anio}-000001`,
    "el ancho se respeta: seis dígitos donde el módulo usa seis");
});

test("un nombre de tabla que no es identificador se rechaza, no se interpola", () => {
  // La tabla y la columna se interpolan porque son identificadores y no pueden
  // ir como parámetro. Si alguna vez una llegara de fuera, interpolarla sin
  // comprobar sería inyección.
  assert.throws(() => consecutivo.siguienteDeSerie({
    serie: "X-", tabla: "clients; DROP TABLE users", columna: "id" }),
    /no es un identificador/);
  assert.throws(() => consecutivo.siguienteDeSerie({
    serie: "X-", tabla: "clients", columna: "1=1 OR x" }),
    /no es un identificador/);
});
