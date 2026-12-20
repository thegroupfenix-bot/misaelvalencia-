"use strict";
process.env.DB_PATH = ":memory:";

// GOS-522 · Los puertos de Venezuela, Egipto y Brasil, y la honestidad del dato.
//
// EL PEDIDO DEL DUEÑO
//
// «Los puertos de Venezuela, Egipto, Brasil, todos.» Preguntado si cargaba los
// principales o construía primero la pantalla de alta, contestó: cargue los
// principales.
//
// NO SON «TODOS», Y LA PRUEBA LO DEFIENDE
//
// Son los comerciales principales. Brasil solo tiene del orden de cuarenta
// puertos públicos; cargar la lista completa de los tres países de memoria
// sería inventar códigos, y un código de puerto equivocado viaja en un
// conocimiento de embarque.
//
// POR QUÉ NACEN «SIN VERIFICAR», Y POR QUÉ ESO ES LO IMPORTANTE DE ESTE CAMBIO
//
// Los UN/LOCODE salen de mi conocimiento del estándar, no de la lista oficial
// descargada. Un dato cargado de memoria que se VE IGUAL que uno confirmado es
// exactamente cómo un error entra a un documento real.
//
// Es el mismo defecto que GOS-513 cerró con los perfiles sanitarios prestados y
// GOS-511 con el acta que decía haber comparado sin comparar: un resultado por
// omisión presentado como el resultado real.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. los tres países tienen puertos, que es lo que el dueño pidió;
//   2. NINGUNO nace verificado —ni los que ya existían—, porque nadie los
//      confirmó contra el texto oficial;
//   3. Santos quedó con el código del estándar: estaba como BRSST y es BRSSZ;
//   4. ningún código se repite, que es lo que haría un puerto duplicado;
//   5. el código tiene la forma del estándar —dos letras del país y tres del
//      lugar—, que atrapa un dedazo aunque no confirme el código;
//   6. y sembrar dos veces no duplica, que es lo que permite reiniciar el
//      servidor sin ensuciar la tabla.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");

test("Venezuela, Egipto y Brasil tienen puertos", () => {
  for (const [pais, minimo] of [["VE", 5], ["EG", 5], ["BR", 10]]) {
    const n = db.prepare("SELECT COUNT(*) n FROM op_ports WHERE country = ?")
      .get(pais).n;
    assert.ok(n >= minimo,
      `${pais} tiene ${n} puertos y debería tener al menos ${minimo}`);
  }
});

test("ninguno nace verificado, porque nadie los confirmó", () => {
  // La contraprueba de la honestidad: si alguien marcara verificados los que
  // cargué de memoria, el sistema estaría afirmando una confirmación que no
  // ocurrió. Verificar es un acto de una persona, no del que siembra.
  const verificados = db.prepare(
    "SELECT COUNT(*) n FROM op_ports WHERE verified = 1").get().n;
  assert.equal(verificados, 0,
    "hay puertos marcados como verificados sin que nadie los haya confirmado " +
    "contra la lista oficial de UN/LOCODE");
});

test("Santos quedó con el código del estándar", () => {
  // Estaba sembrado como BRSST. El estándar es BRSSZ. Se corrigió, y era seguro
  // porque no hay ni un viaje que referencie un puerto.
  const santos = db.prepare(
    "SELECT locode FROM op_ports WHERE name LIKE '%Santos%'").get();
  assert.equal(santos?.locode, "BRSSZ");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM op_ports WHERE locode='BRSST'").get().n,
    0, "quedó el código viejo de Santos: el puerto estaría dos veces");
});

test("ningún código se repite", () => {
  const dup = db.prepare(`SELECT locode, COUNT(*) n FROM op_ports
    WHERE locode IS NOT NULL GROUP BY locode HAVING n > 1`).all();
  assert.deepEqual(dup, [], `códigos repetidos: ${JSON.stringify(dup)}`);
});

test("el código tiene la forma del estándar", () => {
  // No confirma que el código sea EL correcto —eso solo lo hace la lista
  // oficial—, pero atrapa un dedazo: UN/LOCODE son dos letras de país y tres
  // del lugar, y las dos primeras tienen que ser las del país de la fila.
  const malos = db.prepare("SELECT locode, country, name FROM op_ports WHERE locode IS NOT NULL")
    .all()
    .filter(p => !/^[A-Z]{2}[A-Z0-9]{3}$/.test(p.locode)
              || p.locode.slice(0, 2) !== p.country);
  assert.deepEqual(malos, [],
    `códigos que no tienen la forma del estándar o no empiezan por su país: ` +
    JSON.stringify(malos));
});

test("sembrar dos veces no duplica", () => {
  // El servidor siembra en cada arranque. Si duplicara, la tabla crecería sola.
  const antes = db.prepare("SELECT COUNT(*) n FROM op_ports").get().n;
  db.exec(`INSERT OR IGNORE INTO op_ports (name, country, locode, type) VALUES
    ('Puerto de La Guaira','VE','VELAG','SEA'),
    ('Puerto de Paranaguá','BR','BRPNG','SEA');`);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM op_ports").get().n, antes,
    "sembrar de nuevo duplicó puertos");
});
