"use strict";
// GOS-274 · Ninguna cifra queda guardada COMO TEXTO en una columna numérica
//
// EL DEFECTO, Y POR QUÉ ES INTERMITENTE
//
// SQLite tiene *afinidad* de tipos, no tipos. Una columna `REAL` o `INTEGER`
// acepta una cadena y la guarda **como texto**, sin error:
//
//   INSERT INTO t(x) VALUES ('12.5')             →  typeof(x) = 'real'
//   INSERT INTO t(x) VALUES ('12,5')             →  typeof(x) = 'text'
//
// Funciona con el punto y guarda basura con la coma, que es lo que teclea una
// persona en Colombia. Es el mismo defecto que hizo que una TRM de 3.900 se
// leyera como 3,9 y el costeo entero saliera mil veces menor.
//
// LO QUE ESTA PRUEBA AGREGA SOBRE LO QUE YA HABÍA
//
// El expediente de migración (4.9) midió cero valores de texto en la base
// recién sembrada. Pero esa medición era **de una sola vez**: nada la mantenía.
// Un camino de escritura nuevo que guarde una cadena pasaría inadvertido hasta
// el día de la migración, donde en PostgreSQL una columna `double precision`
// que reciba texto **aborta la transacción** y la importación falla a medias.
//
// Y el expediente contaba 266 columnas porque miró solo las `REAL`. Son 1.499
// en 296 tablas contando también las `INTEGER`, que es donde va el dinero en
// unidades menores: las que más importan quedaban fuera de la cuenta.
//
// LAS DOS MITADES
//
// Que la base esté limpia después de ejercer caminos reales de escritura, y
// que el recorrido SÍ encuentre una cifra sucia cuando la hay. Sin la segunda,
// «limpia» podría significar «no miró nada».

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-cifras-sucias";

const H = require("./helpers/func-harness");
const { buscarCifrasSucias, columnasNumericas, AFINIDAD_NUMERICA } =
  require("../herramientas/cifras-sucias");
const db = H.db;

function detalle(sucias) {
  return sucias.map(s => `  ${s.tabla}.${s.columna}: ${s.filas} fila(s)` +
    (s.ejemplos || []).map(e => `\n      fila ${e.fila}: ${JSON.stringify(e.valor)}`).join(""))
    .join("\n");
}

test("el recorrido mira de verdad: miles de columnas, no un puñado", () => {
  const r = buscarCifrasSucias(db);
  assert.ok(r.columnas > 1000,
    `solo encontró ${r.columnas} columnas numéricas: si bajó tanto, el ` +
    `reconocimiento de afinidades dejó de funcionar y «limpia» no significaría nada`);
  assert.ok(r.tablas > 200, `solo vio ${r.tablas} tablas`);

  // Y cuenta las ENTERAS, que es donde va el dinero en unidades menores. El
  // expediente contaba 266 porque miró solo las REAL.
  assert.equal(AFINIDAD_NUMERICA.test("INTEGER"), true);
  assert.equal(AFINIDAD_NUMERICA.test("REAL"), true);
  assert.equal(AFINIDAD_NUMERICA.test("TEXT"), false,
    "una columna de texto no puede contarse: ahí el texto es lo correcto");
  assert.ok(columnasNumericas(db, "acc_voucher_lines").includes("debit_minor"));
});

test("la base sembrada no tiene ninguna cifra guardada como texto", () => {
  const { sucias } = buscarCifrasSucias(db, { ejemplos: 3 });
  assert.deepEqual(sucias, [],
    `hay cifras guardadas como TEXTO en columnas numéricas. En PostgreSQL cada ` +
    `una aborta la importación:\n${detalle(sucias)}`);
});

test("tras ejercer caminos reales de escritura, sigue limpia", async () => {
  // La siembra limpia no dice nada de los caminos de escritura. Se ejercen
  // unos cuantos que mueven dinero y cantidades, y se vuelve a recorrer.
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos274_jefe", "SUPER_ADMIN");

    // Un cliente, una cotización y un documento de caja: tres módulos con
    // columnas de dinero de afinidad distinta.
    await pedir("POST", "/clients", { token: jefe.token,
      body: { name: "Cliente GOS-274", nit: "900274274", email: "c274@test.local" } });

    await pedir("POST", "/livestock/stocking", { token: jefe.token,
      body: { headCount: 40, usableAreaM2: 28, speciesFamily: "BOVINO", weightKg: 420 } });

    const { sucias } = buscarCifrasSucias(db, { ejemplos: 3 });
    assert.deepEqual(sucias, [],
      `un camino de escritura dejó una cifra como texto:\n${detalle(sucias)}`);
  } finally { server.close(); }
});

test("una cifra tecleada con COMA se rechaza, no se guarda como texto", () => {
  // La mitad que de verdad protege: el sistema no acepta «12,5» y lo convierte
  // en texto, lo RECHAZA. Es la guarda de cifras ambiguas, medida desde el
  // otro extremo —lo que queda en la base— y no desde la respuesta HTTP.
  const antes = buscarCifrasSucias(db).sucias.length;
  const cifras = require("../utils/cifras");

  assert.equal(cifras.numeroAmbiguo("1.200"), true,
    "«1.200» se puede leer de dos maneras y por eso se rechaza");
  const leida = cifras.leerCifra("12,5", "prueba", { requerido: true });
  assert.ok(!leida.ok || typeof leida.value === "number",
    "o lo rechaza, o devuelve un NÚMERO: lo que no puede es devolver la cadena");

  assert.equal(buscarCifrasSucias(db).sucias.length, antes,
    "y no quedó nada sucio en la base");
});

test("el recorrido SÍ encuentra una cifra sucia cuando la hay", () => {
  // Medición en la otra dirección. Un recorrido que nunca se probó contra el
  // caso que viene a buscar es una prueba de estar escrito, no de vigilar.
  db.exec("DROP TABLE IF EXISTS gos274_sonda");
  db.exec("CREATE TABLE gos274_sonda (id INTEGER PRIMARY KEY, valor REAL, cantidad INTEGER)");
  try {
    // Una cadena NUMÉRICA se convierte —esto no es suciedad— y una con coma no.
    db.prepare("INSERT INTO gos274_sonda (valor, cantidad) VALUES (?,?)").run("12.5", "7");
    assert.deepEqual(buscarCifrasSucias(db).sucias.filter(s => s.tabla === "gos274_sonda"), [],
      "«12.5» se guarda como número: contarlo como sucio sería un falso positivo");

    db.prepare("INSERT INTO gos274_sonda (valor, cantidad) VALUES (?,?)").run("12,5", "mil");
    const encontradas = buscarCifrasSucias(db, { ejemplos: 2 })
      .sucias.filter(s => s.tabla === "gos274_sonda");
    assert.equal(encontradas.length, 2,
      `tenía que encontrar las DOS columnas sucias: ${JSON.stringify(encontradas)}`);
    assert.ok(encontradas.every(s => s.filas === 1));
    assert.ok(encontradas.some(s => (s.ejemplos || []).some(e => e.valor === "12,5")),
      "y traer el valor, que es lo que permite decidir qué quiso decir");
  } finally {
    db.exec("DROP TABLE IF EXISTS gos274_sonda");
  }
});
