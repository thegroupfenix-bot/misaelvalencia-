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

function siembrasSinEmpresa() {
  const fugas = [];
  for (const f of fs.readdirSync(PRUEBAS).filter(x => x.endsWith(".test.js"))) {
    const codigo = codigoDe(fs.readFileSync(path.join(PRUEBAS, f), "utf8"));
    const re = /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+([A-Za-z_][\w]*)/gi;
    let m;
    while ((m = re.exec(codigo))) {
      const tabla = m[1];
      if (!ts.ORG_SCOPED.has(tabla)) continue;
      if (dentroDeAssertThrows(codigo, m.index)) continue;
      if (dentroDeUnaCadena(codigo, m.index)) continue;

      const nl = codigo.slice(0, m.index).split("\n").length - 1;
      if (ponenLaEmpresa(codigo, m.index)) continue;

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

// ─── GOS-167 · La deuda de `users` en los arneses, nombrada por ARCHIVO ─────
//
// Al registrar `users` en `ORG_SCOPED` —el proyecto que se cerró en GOS-167—
// esta detectora empezó a cubrir la tabla por primera vez y encontró 47 sitios
// de siembra sin empresa, repartidos en los 31 archivos de abajo.
//
// NO LOS ARREGLO EN EL MISMO COMMIT, y el motivo es de tamaño y no de criterio:
// son 47 ediciones en 31 archivos, cada una necesitando la empresa correcta
// para su caso, y mezclarlas con el registro de la tabla haría un commit que
// nadie puede revisar. En GOS-166 arreglé cuatro de estos archivos y cada uno
// pidió entender qué empresa esperaba su prueba.
//
// POR QUÉ LA LISTA ES POR ARCHIVO Y NO POR LÍNEA: un número de línea se mueve
// con cualquier edición, y entonces la lista deja de proteger sin que nada
// avise. Por archivo es estable y sigue siendo un trinquete: un archivo NUEVO
// que siembre un usuario sin empresa se pone rojo.
//
// Y LA LISTA SOLO PUEDE ENCOGER: hay una prueba abajo que falla si un archivo
// de esta lista ya dejó de sembrar sin empresa, para que arreglar uno obligue a
// sacarlo y la deuda no se quede inflada pareciendo trabajo pendiente.
const USERS_PENDIENTES = [
  "cargo-intelligence.test.js", "client-portal-access.test.js",
  "commercial-engine.test.js", "commercial-workspace.test.js",
  "condiciones-comerciales.test.js", "contingencia-facturacion.test.js",
  "cotizacion-moneda.test.js", "cotizacion.test.js",
  "einvoicing-integridad.test.js", "email-invitation.test.js",
  "entity-create.test.js", "integration-cross-module.test.js",
  // GOS-167 · Estos dos los había perdido mi primera lista, y el motivo vale:
  // extraje los nombres con `[a-z-]+\.test\.js`, que no acepta DÍGITOS, así que
  // de `registro-clientes-e2e.test.js` capturé «e.test.js» —un archivo que no
  // existe— y `phase0.test.js` desapareció entero. La lista tenía una entrada
  // falsa y le faltaban dos reales. Lo delató la prueba de que la lista solo
  // puede encoger, que marcó «e.test.js» como sobrante.
  "phase0.test.js", "registro-clientes-e2e.test.js",
  "inventario-de-una-empresa.test.js", "kyc-bridge-auth.test.js",
  "kyc-glv-atomic.test.js", "management-core.test.js",
  "matriz-precios-validacion.test.js", "meat-export.test.js",
  "operations-logistics.test.js", "patch-sin-validar.test.js",
  "port-operations-api.test.js", "precios-visibilidad.test.js",
  "proveedor-ente-aparte.test.js", "registration.test.js",
  "sec-autenticacion.test.js", "sst-aislamiento.test.js",
  "suppliers-intake.test.js", "validation-preprod.test.js",
  "vessel-charter.test.js", "visual-evidence.test.js",
];

const esDeudaDeUsers = (f) =>
  f.tabla === "users" && USERS_PENDIENTES.includes(f.archivo);

test("ningún arnés siembra una tabla acotada sin su empresa", () => {
  const fugas = siembrasSinEmpresa().filter(f => !esDeudaDeUsers(f));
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

test("la deuda de `users` en los arneses solo puede ENCOGER", () => {
  // Si un archivo de `USERS_PENDIENTES` ya no siembra usuarios sin empresa,
  // sobra en la lista y hay que sacarlo. Sin esta prueba la deuda se queda
  // inflada: parece trabajo pendiente que en realidad ya se hizo, y entonces
  // nadie sabe cuánto falta de verdad.
  //
  // Es la misma corrección que este sistema ya le hizo a cuatro trinquetes: un
  // techo que no baja cuando el trabajo avanza deja de medir el trabajo.
  const siembran = new Set(
    siembrasSinEmpresa().filter(f => f.tabla === "users").map(f => f.archivo));
  const sobran = USERS_PENDIENTES.filter(f => !siembran.has(f));

  assert.deepEqual(sobran, [],
    `${sobran.length} archivo(s) de USERS_PENDIENTES ya NO siembran usuarios ` +
    `sin empresa. Sáquelos de la lista en este archivo: una deuda que no baja ` +
    `cuando el trabajo avanza deja de medir el trabajo.\n\n` +
    `Sobran:\n  ${sobran.join("\n  ")}`);
});
