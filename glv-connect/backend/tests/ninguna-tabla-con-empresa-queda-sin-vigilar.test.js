// ─── GOS-375 · EL TRINQUETE QUE FALTABA: SALIR DEL REGISTRO TIENE QUE DOLER ──
//
// Lo encontró un sabotaje mío, y es el motivo por el que este archivo existe.
// Al registrar `client_advances` y `acc_posting_rules` saboteé el cambio en las
// dos direcciones, como siempre: devolver la consulta sin su filtro pone la
// suite en rojo --bien--, pero SACAR LA TABLA DEL REGISTRO la dejaba VERDE.
//
// O sea que nada obligaba a que una tabla con columna de empresa siguiera
// vigilada. Un refactor podía quitarla del registro sin que nada avisara, y la
// detectora de fugas dejaría de mirar sus consultas en silencio. El agujero no
// era una consulta abierta: era que la vigilancia se podía apagar sin ruido.
//
// La lista se deriva del ESQUEMA VIVO, no de una copia escrita a mano. Ya pagué
// esa lección en esta sesión: una prueba que compara el código contra una copia
// del código mide lo desactualizada que está la copia, no si el código está
// bien.
// La base va EN MEMORIA y se fija ANTES del primer require, porque cargar
// `db/database` sin DB_PATH escribe en la base de DESARROLLO --compartida y
// persistente--, y sus filas ponen en rojo a pruebas ajenas en la corrida
// siguiente senialando al archivo equivocado. Este archivo lo rompio asi en su
// primera version: copie el patron de un sondeo mio del scratchpad, que
// apuntaba a la base de desarrollo A PROPOSITO para medir datos reales.
//
// Y medir en memoria es ademas MEJOR para lo que esta prueba hace: mide el
// esquema que el codigo CREA, no el que una base concreta resulte tener.
process.env.DB_PATH = ":memory:";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("../db/database");
const { ORG_SCOPED, GLOBAL_TABLES } = require("../services/tenantScope");

function tablasConColumnaDeEmpresa() {
  const tablas = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
  ).all().map(r => r.name);
  return tablas.filter(n =>
    db.prepare(`PRAGMA table_info(${n})`).all().some(c => c.name === "organization_id"));
}

test("toda tabla con organization_id está registrada, o declarada global CON MOTIVO", () => {
  const globales = GLOBAL_TABLES instanceof Set
    ? GLOBAL_TABLES : new Set(Object.keys(GLOBAL_TABLES));

  const huerfanas = tablasConColumnaDeEmpresa()
    .filter(t => !ORG_SCOPED.has(t) && !globales.has(t));

  assert.deepEqual(huerfanas, [],
    "estas tablas llevan columna de empresa y NADIE las vigila. La detectora de " +
    "fugas solo mira lo registrado, así que sus consultas de mañana no se van a " +
    "revisar:\n  " + huerfanas.join("\n  ") +
    "\nAgréguelas a ORG_SCOPED, o a GLOBAL_TABLES con el motivo escrito.");
});

test("y una tabla no puede estar en los dos sitios a la vez", () => {
  // Registrada Y declarada global es una contradicción que deja a la detectora
  // mirando una tabla que otra parte del sistema trata como compartida. Mejor
  // que la contradicción se vea acá que en una consulta.
  const globales = GLOBAL_TABLES instanceof Set
    ? GLOBAL_TABLES : new Set(Object.keys(GLOBAL_TABLES));
  const ambas = [...ORG_SCOPED].filter(t => globales.has(t));
  assert.deepEqual(ambas, [], `declaradas con alcance Y globales: ${ambas.join(", ")}`);
});

test("el trinquete reconoce de verdad una tabla sin vigilar", () => {
  // El contrapeso. Sin esto, la prueba de arriba podría estar pasando porque la
  // consulta del esquema devuelve vacío --que es justo el error que cometí hoy
  // midiendo con una expresión que no casaba con ninguna de las 299 tablas, y
  // reportando cero como si fuera una buena noticia--.
  const conColumna = tablasConColumnaDeEmpresa();
  assert.ok(conColumna.length > 50,
    `solo ${conColumna.length} tablas con organization_id: la consulta del ` +
    "esquema no está midiendo lo que cree, y un cero acá se leería como «todo " +
    "en orden»");

  // Y que el criterio separe: si TODAS las tablas estuvieran en el registro por
  // casualidad, la prueba no distinguiría nada.
  assert.ok(ORG_SCOPED.size >= 50 && ORG_SCOPED.size <= conColumna.length,
    `el registro tiene ${ORG_SCOPED.size} tablas y hay ${conColumna.length} con columna`);
});
