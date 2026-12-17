// ─── GOS-437 · Contador de cobertura del aislamiento entre empresas ─────────
//
// LO QUE ESTE CONTADOR NO ES: una medición. Es una PISTA, y conviene saber por
// qué antes de citar su cifra en ningún lado.
//
// Se equivoca en las dos direcciones, las dos comprobadas:
//
//   SOBRECUENTA. Cuenta una tabla como cubierta si su nombre aparece en un
//   archivo que siembra una segunda empresa, sin mirar QUÉ se afirma sobre
//   ella. `ct_remissions` figuraba cubierta por un archivo que prueba el
//   aislamiento de los ADJUNTOS de una remisión, no el de leerlas.
//
//   SUBCUENTA. Una tabla cuya conducta SÍ está probada pero que la prueba
//   nunca nombra queda fuera. `cj_sequences` figuraba descubierta, y
//   `caja-menor-no-cruza-empresa` afirma «y el consecutivo no se comparte
//   entre empresas» sin escribir el nombre de la tabla ni una vez.
//
// Sirve para ELEGIR POR DÓNDE MIRAR. La respuesta se consigue leyendo qué
// afirma el archivo que supuestamente cubre la tabla, no contando.
//
// ¿Qué tablas con columna de empresa tienen prueba de CONDUCTA del aislamiento?
//
// LO QUE CORRIGE ESTE CONTADOR. El anterior elegía los archivos de prueba por
// el NOMBRE —/no-cruza|aislamiento|empresas|tenant/— y por eso NO vio
// `inventario-de-una-empresa.test.js`, que tiene quince pruebas de aislamiento
// de inventario. Un detector que filtra por nombre mide lo bien bautizados que
// están los archivos.
//
// Ahora el criterio es lo que la prueba HACE: un archivo cuenta como prueba de
// aislamiento si siembra una SEGUNDA empresa (`makeOrg` o `orgId:`), que es lo
// único que permite preguntar como la otra.
process.env.DB_PATH = ":memory:";
const fs = require("fs"), path = require("path");
const db = require("../db/database");
const TS = require("../services/tenantScope");

const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
const conEmpresa = tablas.filter(t =>
  db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name='organization_id'`).get(t));
const vigiladas = conEmpresa.filter(t => TS.ORG_SCOPED.has(t));

const dir = path.join(__dirname, "..", "tests");
const archivos = fs.readdirSync(dir).filter(f => f.endsWith(".test.js"));
const deAislamiento = archivos.filter(f => {
  const s = fs.readFileSync(path.join(dir, f), "utf8");
  return /makeOrg\(|INSERT INTO organizations/.test(s);
});
const texto = deAislamiento.map(f => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");

// CONTRAPESO DEL CONTADOR. Dos veces se equivocó: primero filtraba por el
// NOMBRE del archivo, y después por una firma que no cubría el `INSERT INTO
// organizations` directo. Las dos veces dejó fuera este archivo, que tiene
// quince pruebas de aislamiento de inventario. Si vuelve a quedarse fuera, el
// contador se detiene en vez de entregar una cifra equivocada.
const TESTIGO = "inventario-de-una-empresa.test.js";
if (!deAislamiento.includes(TESTIGO)) {
  console.error(`EL CONTADOR ESTÁ MAL: no reconoce ${TESTIGO} como prueba de aislamiento.`);
  process.exit(1);
}

const conConducta = vigiladas.filter(t => new RegExp(`\\b${t}\\b`).test(texto));
const soloEstatica = vigiladas.filter(t => !conConducta.includes(t));

console.log("tablas con columna de empresa:", conEmpresa.length);
console.log("  vigiladas por la detectora: ", vigiladas.length);
console.log("  con prueba de CONDUCTA:     ", conConducta.length);
console.log("  sólo por la detectora:      ", soloEstatica.length);
console.log("\narchivos que siembran una segunda empresa:", deAislamiento.length);
console.log("\nSÓLO ESTÁTICA:");
soloEstatica.forEach(t => console.log("  " + t));
