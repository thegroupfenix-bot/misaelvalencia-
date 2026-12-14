"use strict";
// GOS-50 · Una lista de valores permitidos sirve para validar, o no sirve.
//
// EL DEFECTO (clase completa)
//
// Dieciséis listas de valores permitidos estaban declaradas y exportadas en los
// servicios, y NINGUNA se usaba para validar: `grep "ISSUE_TYPES.includes("` en
// todo el sistema daba cero. Las columnas tampoco tenían `CHECK` en la base, así
// que el camino completo aceptaba cualquier texto. Comprobado por el auditor
// divergente contra la ruta real:
//
//   POST /control-tower/issues  issue_type='PATATA_FRITA'  ->  200
//
// Y LO PEOR, QUE APARECIÓ AL ARREGLARLO
//
// El desplegable de «Tipo» del formulario de hallazgos tenía escrita a mano
// ["NO_CONFORMIDAD", "OBSERVACION", "OPORTUNIDAD_MEJORA"], y la lista del
// servidor es ["NC_MAYOR", "NC_MENOR", "OBSERVACION", "OPORTUNIDAD",
// "FORTALEZA"]. Dos de las tres opciones de la pantalla no existían en el
// servidor, y como nadie validaba se guardaban en silencio: dos tercios de los
// hallazgos creados desde la pantalla quedaban sin gravedad reconocida, sin
// disparar la obligación de acción correctiva y sin entrar en ningún conteo del
// informe.
//
// Lo encontré porque mi propia validación rompió una prueba y busqué el valor
// en el repositorio completo. No lo habría visto mirando solo el backend.
//
// QUÉ VIGILA ESTE ARCHIVO
//
// Tres cosas, en orden de lo que costó más caro:
//
//   1. que el frontend no tenga listas de opciones escritas a mano que
//      pretendan ser una lista del servidor;
//   2. que las listas que clasifican algo que dispara una regla se usen de
//      verdad para validar;
//   3. que la lista que el servidor SIRVE sea la misma que usa para validar.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const FRONT = path.join(RAIZ, "..", "frontend", "src");
process.env.DB_PATH = process.env.DB_PATH || ":memory:";

function archivos(dir, ext) {
  const salida = [];
  if (!fs.existsSync(dir)) return salida;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...archivos(p, ext));
    else if (ext.some(x => e.name.endsWith(x))) salida.push(p);
  }
  return salida;
}

// ─── 1 · El frontend no inventa valores que el servidor rechaza ─────────────

test("ninguna pantalla ofrece un valor que el servidor no reconoce", () => {
  const mg = require("../services/managementCore");
  const ct = require("../services/controlTower");

  // Las listas cerradas que una pantalla podría estar copiando, con el nombre
  // por el que se las conoce en el servidor.
  const DEL_SERVIDOR = {
    "managementCore.FINDING_TYPES": mg.FINDING_TYPES,
    "managementCore.RESULTS":       mg.RESULTS,
    "managementCore.NORMS":         mg.NORMS,
    "controlTower.ISSUE_TYPES":     ct.ISSUE_TYPES,
    "controlTower.ADVANCE_CONCEPTS": ct.ADVANCE_CONCEPTS,
  };

  // Un valor «parecido pero distinto» es el caso peligroso: si la pantalla
  // ofreciera algo sin ninguna relación, se notaría al primer uso. Lo que no se
  // nota es NO_CONFORMIDAD donde el servidor espera NC_MENOR.
  //
  // Se busca un arreglo de cadenas en mayúsculas con guion bajo —la forma de
  // estos códigos— donde AL MENOS UNO coincida con la lista del servidor y al
  // menos uno NO. Eso es una copia que se separó.
  const culpables = [];
  for (const archivo of archivos(FRONT, [".js", ".jsx"])) {
    const texto = fs.readFileSync(archivo, "utf8");
    const rel = path.relative(path.join(RAIZ, ".."), archivo);

    const re = /\[\s*((?:"[A-Z][A-Z0-9_]{2,}"\s*,\s*){1,}"[A-Z][A-Z0-9_]{2,}"\s*)\]/g;
    let m;
    while ((m = re.exec(texto))) {
      const valores = m[1].split(",").map(s => s.trim().replace(/"/g, "")).filter(Boolean);
      for (const [nombre, lista] of Object.entries(DEL_SERVIDOR)) {
        const coinciden = valores.filter(v => lista.includes(v));
        const sobran    = valores.filter(v => !lista.includes(v));
        if (coinciden.length && sobran.length) {
          const linea = texto.slice(0, m.index).split("\n").length;
          culpables.push(
            `${rel}:${linea}\n      copia de ${nombre}\n` +
            `      el servidor NO reconoce: ${sobran.join(", ")}`);
        }
      }
    }
  }

  assert.deepEqual(culpables, [],
    "Una pantalla con una lista de opciones escrita a mano ofrece valores que " +
    "el servidor rechaza —o peor, que acepta y no reconoce, así que se guardan " +
    "y no disparan ninguna regla ni entran en ningún conteo—.\n\n" +
    "Sírvala desde el servidor, como hace GET /management/catalogs: la pantalla " +
    "no puede ofrecer un valor que el servidor rechace si no tiene de dónde " +
    "inventarlo.\n\nSitios:\n    " + culpables.join("\n    "));
});

test("el detector reconoce la divergencia que lo originó", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo dos de esos.
  const lista = ["NC_MAYOR", "NC_MENOR", "OBSERVACION", "OPORTUNIDAD", "FORTALEZA"];
  const copiaDivergente = ["NO_CONFORMIDAD", "OBSERVACION", "OPORTUNIDAD_MEJORA"];

  const coinciden = copiaDivergente.filter(v => lista.includes(v));
  const sobran    = copiaDivergente.filter(v => !lista.includes(v));
  assert.ok(coinciden.length && sobran.length,
    "la forma del defecto es: algunos valores coinciden y otros no");

  // Y no puede acusar a una copia idéntica, que es correcta aunque sea copia.
  const copiaIgual = [...lista];
  assert.equal(copiaIgual.filter(v => !lista.includes(v)).length, 0);
});

// ─── 2 · Las listas que clasifican algo se usan para validar ────────────────

test("las listas que deciden una regla se usan para validar", () => {
  // No TODA lista declarada tiene que validar: varias solo alimentan un
  // desplegable o rotulan un informe. Las de acá sí, porque el valor decide
  // qué pasa después, y están nombradas una por una con ese motivo.
  const QUE_DEBEN_VALIDAR = {
    "controlTower.ISSUE_TYPES":
      "El tipo de novedad decide la regla: FALTANTE se compara contra la " +
      "tolerancia de merma, AVERIA va contra el seguro, SAQUEO es un hecho punible.",
    "managementCore.FINDING_TYPES":
      "Es la gravedad de un hallazgo en la escala de ISO 19011: una NC_MAYOR " +
      "obliga a acción correctiva con plazo y verificación de eficacia.",
    "managementCore.RESULTS":
      "Es el dictamen de cumplimiento de un requisito, y auditSummary agrupa " +
      "por esa columna para calcular el porcentaje de cumplimiento.",
  };

  const fuentes = [...archivos(path.join(RAIZ, "services"), [".js"]),
                   ...archivos(path.join(RAIZ, "routes"), [".js"])]
    .map(f => fs.readFileSync(f, "utf8"))
    // Sin comentarios: varios archivos CITAN el patrón viejo para explicar el
    // defecto que cerraron, y esa cita no es código. Es la tercera vez que esta
    // trampa aparece en el proyecto.
    .map(t => t.split("\n").filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n"))
    .join("\n");

  const sinValidar = [];
  for (const [ruta, motivo] of Object.entries(QUE_DEBEN_VALIDAR)) {
    const nombre = ruta.split(".")[1];
    // Vale cualquier forma de comprobar: el validador compartido, un includes,
    // o un CHECK en la base.
    const valida =
      new RegExp(`valorDeLista\\([^)]*\\b${nombre}\\b`).test(fuentes) ||
      new RegExp(`\\b${nombre}\\.(includes|indexOf|has)\\s*\\(`).test(fuentes);
    if (!valida) sinValidar.push(`${ruta}\n      ${motivo}`);
  }

  assert.deepEqual(sinValidar, [],
    "Estas listas clasifican algo que dispara una regla, y nada comprueba el " +
    "valor contra ellas. Un valor fuera de la lista se guarda, no dispara la " +
    "regla que le correspondía, y no entra en ningún conteo que agrupe por esa " +
    "columna: el registro existe y es invisible.\n\n" +
    "Use utils/listas.valorDeLista.\n\nListas:\n    " + sinValidar.join("\n    "));
});

// ─── 3 · Lo que se sirve es lo que se valida ────────────────────────────────

test("el catálogo que sirve el servidor es el mismo que usa para validar", () => {
  // Servir una lista y validar contra otra sería volver a tener dos listas, con
  // el agravante de que ahora la pantalla CREE que viene del servidor.
  const mg = require("../services/managementCore");
  const texto = fs.readFileSync(
    path.join(RAIZ, "routes", "management-core.js"), "utf8");

  const servido = texto.match(/router\.get\("\/catalogs"[\s\S]{0,600}?\}\)\);/);
  assert.ok(servido, "GET /management/catalogs tiene que existir");

  for (const nombre of ["FINDING_TYPES", "RESULTS", "NORMS"]) {
    assert.match(servido[0], new RegExp(`mc\\.${nombre}\\b`),
      `el catálogo tiene que servir mc.${nombre} y no una copia`);
  }

  // Y que las listas que sirve no estén vacías, que es cómo un catálogo
  // servido deja de proteger sin que nada falle.
  assert.ok(mg.FINDING_TYPES.length >= 3);
  assert.ok(mg.RESULTS.length >= 3);
  assert.ok(mg.NORMS.length >= 1);
});
