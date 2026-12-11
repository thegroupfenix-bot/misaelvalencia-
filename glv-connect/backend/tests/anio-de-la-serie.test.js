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

  // GOS-75 · CERO. No queda ninguna copia escrita a mano.
  //
  // Hasta GOS-75 quedaba una, `services/operationSpine.js`, y la excepción
  // estaba justificada: acota la serie por organización con `IS` en vez de
  // `=`, porque `organization_id = NULL` nunca es verdadero y eso le devolvía
  // el código 00001 a toda operación sin empresa.
  //
  // `siguienteDeSerie` ya tenía `filtroSql` para exactamente eso, y no tenía
  // un solo llamador: la excepción se mantenía por costumbre, no por falta de
  // dónde ponerla. Y mantenerla costó, porque esa copia también ordenaba por
  // texto y el arreglo del ancho no la habría alcanzado.
  //
  // Los que numeran con tabla de secuencia —portOperations, purchaseSupport,
  // cashDocuments— no aparecen acá porque no leen el último código:
  // incrementan un contador, que es la forma correcta y la que aguanta dos
  // peticiones a la vez.
  //
  // Que la lista esté escrita es lo que impide que crezca en silencio.
  assert.deepEqual(copias.sort(), [],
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
  // GOS-244 · La siembra lleva la EMPRESA, y el motivo no es el detector.
  //
  // `visual_evidence` quedó registrada como tabla acotada en este ciclo, y la
  // detectora de arneses marcó esta siembra. Tenía razón por una razón más
  // grande que ella: la serie de consecutivos es POR EMPRESA —dos empresas del
  // grupo no comparten numeración—, así que una evidencia sin empresa produce
  // un código `EVD-2026-0007` que ninguna alta del sistema produce.
  //
  // Ya me pasó antes en este proyecto, nueve pruebas a la vez: habían fijado
  // como «el formato del sistema» el formato de un defecto de configuración.
  // Acá la prueba pasa a ejercitar la serie de una empresa de verdad, que es
  // lo que se emite.
  const glv = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get();
  assert.ok(glv, "sin la empresa sembrada esta prueba no mediría la serie real");
  const serie = `EVD-${consecutivo.serieDeEmpresa(glv.id)}${anio}-`;

  const ins = db.prepare(
    `INSERT INTO visual_evidence (evidence_number, submitted_by, operation_id, organization_id)
     VALUES (?, 'prueba_consecutivo', NULL, ?)`);

  // Se insertan en orden de id creciente pero con el código mayor PRIMERO: la
  // última fila insertada es la del número menor.
  ins.run(`${serie}0007`, glv.id);
  ins.run(`${serie}0003`, glv.id);

  const siguiente = consecutivo.porPrefijoYAnio(
    "EVD", "visual_evidence", "evidence_number", 4, { organizationId: glv.id });

  assert.equal(siguiente, `${serie}0008`,
    `tomó ${siguiente}. Ordenando por id habría dado ${serie}0004, que ya ` +
    `está libre pero deja el 0008 colgando, y si el 0004 existiera repetiría ` +
    `un consecutivo emitido.`);

  // La limpieza va por la MISMA serie que se sembró. Escrita con el patrón
  // viejo dejaría las dos filas en pie y la prueba siguiente arrancaría con
  // una serie que no es la que cree.
  db.prepare("DELETE FROM visual_evidence WHERE evidence_number LIKE ?")
    .run(`${serie}%`);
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

// ─── GOS-75 · La serie que pasa su ancho ────────────────────────────────────

test("al pasar de 999 la serie sigue avanzando, no se queda repitiendo", () => {
  // EL DEFECTO, MEDIDO, Y ERA DE LOS ONCE MÓDULOS
  //
  // `siguienteDeSerie` ordenaba por el código COMO TEXTO. Mientras todos los
  // códigos de la serie tienen el mismo ancho da igual. En cuanto uno lo pasa,
  // "999" es alfabéticamente MAYOR que "1000" —compara "9" contra "1"— así que
  // el máximo se queda clavado en 999:
  //
  //   serie con 999   ->  siguiente 1000   correcto
  //   serie con 1000  ->  siguiente 1000   REPITE, y para siempre
  //
  // Con el código como llave primaria —`operations.id`— el alta siguiente
  // revienta contra la restricción. Sin llave, quedan dos documentos con el
  // mismo consecutivo, que es lo que una autoridad busca al revisar
  // continuidad.
  //
  // No es teórico: el código de operación usa TRES dígitos.
  const anio = consecutivo.anioDeLaSerie();
  const ins = db.prepare(
    "INSERT INTO operations (id, product_category, organization_id) VALUES (?, 'COMMODITIES', (SELECT id FROM organizations WHERE code='GLV'))");

  ins.run(`ZQ-GR-${anio}-999`);
  assert.equal(consecutivo.porPrefijoYAnio("ZQ-GR", "operations", "id", 3),
    `ZQ-GR-${anio}-1000`, "de 999 pasa a 1000");

  ins.run(`ZQ-GR-${anio}-1000`);
  assert.equal(consecutivo.porPrefijoYAnio("ZQ-GR", "operations", "id", 3),
    `ZQ-GR-${anio}-1001`,
    "con 1000 ya emitido tiene que dar 1001. Si da 1000 otra vez, está " +
    "ordenando por texto y la serie no vuelve a avanzar nunca.");

  ins.run(`ZQ-GR-${anio}-1001`);
  assert.equal(consecutivo.porPrefijoYAnio("ZQ-GR", "operations", "id", 3),
    `ZQ-GR-${anio}-1002`);

  db.prepare("DELETE FROM operations WHERE id LIKE ?").run(`ZQ-GR-${anio}-%`);
});

test("el ancho normal no cambia de conducta: mismo ancho, mismo resultado", () => {
  // Lo que protege a lo que ya funcionaba. Mientras la serie no pasa su ancho,
  // ordenar por número y ordenar por texto dan lo mismo, y tiene que seguir
  // siendo así.
  const anio = consecutivo.anioDeLaSerie();
  const ins = db.prepare(
    "INSERT INTO operations (id, product_category, organization_id) VALUES (?, 'COMMODITIES', (SELECT id FROM organizations WHERE code='GLV'))");
  ins.run(`ZW-GR-${anio}-007`);
  ins.run(`ZW-GR-${anio}-003`);
  assert.equal(consecutivo.porPrefijoYAnio("ZW-GR", "operations", "id", 3),
    `ZW-GR-${anio}-008`);
  db.prepare("DELETE FROM operations WHERE id LIKE ?").run(`ZW-GR-${anio}-%`);
});

test("un código con el sufijo corrompido se denuncia en vez de emitir 00NaN", () => {
  // `Number("abc") + 1` es NaN, y `String(NaN).padStart(5,"0")` da "00NaN": el
  // sistema emitía un consecutivo con la palabra NaN dentro y lo guardaba.
  // Detenerse y decir CUÁL fila está mal es lo único que se puede hacer sin
  // inventar un número encima de una serie que ya no se entiende.
  const anio = consecutivo.anioDeLaSerie();
  db.prepare("INSERT INTO operations (id, product_category, organization_id) VALUES (?, 'COMMODITIES', (SELECT id FROM organizations WHERE code='GLV'))")
    .run(`ZX-GR-${anio}-ABC`);

  assert.throws(
    () => consecutivo.porPrefijoYAnio("ZX-GR", "operations", "id", 3),
    /no termina en un número/);

  db.prepare("DELETE FROM operations WHERE id LIKE ?").run(`ZX-GR-${anio}-%`);
});

test("con filtroSql los parámetros se enlazan en el orden del SQL", () => {
  // DEFECTO MÍO, DE GOS-75, Y POR QUÉ NO LO CAZÓ NADA
  //
  // Al ordenar por el número en vez de por el texto, el ORDER BY ganó un `?`
  // —el desplazamiento del `substr`—. Mi primera versión lo pasaba ANTES de
  // `filtroArgs`, y los `?` se enlazan por POSICIÓN EN EL SQL: LIKE, después
  // el filtro, y de último el ORDER BY. Así que con un filtro puesto el número
  // del substr se enlazaba al filtro y el filtro al substr.
  //
  // No lo cazó ninguna prueba porque `filtroSql` NO TENÍA UN SOLO LLAMADOR en
  // todo el sistema: una opción sin usar es una opción sin comprobar. Hoy la
  // usa `operationSpine`, y esta prueba la fija aparte.
  const anio = consecutivo.anioDeLaSerie();
  const ins = db.prepare(
    "INSERT INTO operations (id, product_category, origin_country, organization_id) VALUES (?, 'COMMODITIES', ?, (SELECT id FROM organizations WHERE code='GLV'))");

  // Dos series con el mismo prefijo que se distinguen SOLO por el filtro.
  ins.run(`ZF-GR-${anio}-004`, "Colombia");
  ins.run(`ZF-GR-${anio}-009`, "Brazil");

  const soloCo = consecutivo.siguienteDeSerie({
    serie: `ZF-GR-${anio}-`, tabla: "operations", columna: "id", ancho: 3,
    filtroSql: "origin_country = ?", filtroArgs: ["Colombia"] });
  assert.equal(soloCo, `ZF-GR-${anio}-005`,
    "el filtro tiene que acotar la serie: con Colombia el máximo es 004");

  const soloBr = consecutivo.siguienteDeSerie({
    serie: `ZF-GR-${anio}-`, tabla: "operations", columna: "id", ancho: 3,
    filtroSql: "origin_country = ?", filtroArgs: ["Brazil"] });
  assert.equal(soloBr, `ZF-GR-${anio}-010`);

  // Y el filtro sigue funcionando cuando la serie pasa su ancho, que es donde
  // los dos parámetros podrían cruzarse sin que se note.
  ins.run(`ZF-GR-${anio}-1000`, "Colombia");
  assert.equal(consecutivo.siguienteDeSerie({
    serie: `ZF-GR-${anio}-`, tabla: "operations", columna: "id", ancho: 3,
    filtroSql: "origin_country = ?", filtroArgs: ["Colombia"] }),
    `ZF-GR-${anio}-1001`);

  db.prepare("DELETE FROM operations WHERE id LIKE ?").run(`ZF-GR-${anio}-%`);
});

test("el consecutivo de la columna vertebral acota por empresa, incluida la nula", () => {
  // Lo que la copia escrita a mano protegía, y que tiene que seguir cierto
  // ahora que pasó al ayudante común: `organization_id = NULL` nunca es
  // verdadero, así que sin `IS` toda operación sin empresa recibía el código
  // 00001 y la segunda chocaba contra el UNIQUE con un 500.
  // Mi primera versión de esta prueba se saltaba sola si la función no estaba
  // exportada —un `return` temprano— y habría pasado sin comprobar nada. Está
  // exportada como `nextCode(kind, organizationId)`.
  const spine = require("../services/operationSpine");
  const anio = consecutivo.anioDeLaSerie();

  // Sin empresa: la serie `SIN_ORG` arranca en 00001 y AVANZA.
  assert.equal(spine.nextCode("EXPORTACION", null), `SIN_ORG-EXP-${anio}-00001`);
  db.prepare(`INSERT INTO operations_spine
    (operation_code, operation_kind, client_name, status, organization_id)
    VALUES (?, 'EXPORTACION', 'Cliente', 'ABIERTA', NULL)`)
    .run(`SIN_ORG-EXP-${anio}-00001`);

  assert.equal(spine.nextCode("EXPORTACION", null), `SIN_ORG-EXP-${anio}-00002`,
    "sin `IS` esto vuelve a dar 00001 y la segunda operación sin empresa " +
    "choca contra el UNIQUE con un 500");

  // Y la serie de una empresa no la mueve la de otra.
  const glv = db.prepare("SELECT id, code FROM organizations WHERE code='GLV'").get();
  assert.equal(spine.nextCode("EXPORTACION", glv.id), `${glv.code}-EXP-${anio}-00001`);

  db.prepare("DELETE FROM operations_spine WHERE operation_code LIKE ?")
    .run(`SIN_ORG-EXP-${anio}-%`);
});
