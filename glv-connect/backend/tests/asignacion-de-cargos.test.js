"use strict";
// GOS-227 · P4 · Asignar a cada persona su cargo del catálogo.
//
// LA RAYA QUE ESTA PRUEBA DEFIENDE
//
// El sistema SUGIERE solo cuando el texto libre y el nombre del cargo son LA
// MISMA CADENA una vez normalizada —sin tildes, sin signos, sin mayúsculas, sin
// espacios de más—. Eso no es parecido: es el mismo texto escrito distinto.
//
// Lo que NO hace, y es el punto entero:
//
//   · no sugiere por parecido. «Jefe de Operaciones Portuarias» no es «Jefe de
//     Operaciones», y ahí no hay sugerencia. El precio de equivocarse es el
//     salario de un cargo asignado a la persona equivocada, que después se
//     paga, se contabiliza y se declara.
//
//   · no sugiere cuando el nombre es AMBIGUO —dos cargos que normalizan
//     igual—: una sugerencia ambigua convertida en clic es una decisión que
//     nadie tomó.
//
//   · no aplica nada solo. Exige un clic por persona.

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const pa = require("../services/positionAssignment");
const fechaLocal = require("../utils/fechaLocal");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'CGB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('CGB', 'Otra del grupo', 'PROPIA')`).run().lastInsertRowid;
})();

let seq = 0;
function persona(nombre, textoLibre, org = ORG_A, positionId = null) {
  const u = `pa_${++seq}`;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id, position, position_id)
    VALUES (?,'x','OPERADOR',?,?,1,?,?,?)`)
    .run(u, nombre, `${u}@t.glv`, org, textoLibre, positionId).lastInsertRowid;
}

function cargo(code, nombre, area = "OPERACIONES") {
  return db.prepare(`INSERT INTO positions (code, name, area, active)
    VALUES (?,?,?,1)`).run(code, nombre, area).lastInsertRowid;
}

let ADMIN, JEFE, COORD, AUX;

before(() => {
  // El administrador que mira el panel.
  ADMIN = persona("Quien administra", null, ORG_A);
  JEFE  = cargo(`PA-JEFE-${seq}`, "Jefe de Operaciones");
  COORD = cargo(`PA-COORD-${seq}`, "Coordinador de Patio");
  AUX   = cargo(`PA-AUX-${seq}`, "Auxiliar Administrativo", "ADMINISTRACION");
});

// ─── La normalización ───────────────────────────────────────────────────────

test("normalizar quita escritura, no significado", () => {
  assert.equal(pa.normalizar("  Jefe de Operaciones "), "jefe de operaciones");
  assert.equal(pa.normalizar("JEFE DE OPERACIÓN"), "jefe de operacion");
  assert.equal(pa.normalizar("Jefe  de-Operaciones."), "jefe de operaciones");
  // Y lo que NO hace: acortar, truncar ni parecerse.
  assert.notEqual(pa.normalizar("Jefe de Operaciones Portuarias"),
    pa.normalizar("Jefe de Operaciones"),
    "si estas dos normalizaran igual, el sistema sugeriría un cargo distinto " +
    "del que la persona tiene, y el clic de confirmación lo volvería un salario");
});

// ─── La sugerencia ──────────────────────────────────────────────────────────

test("el mismo texto escrito distinto SÍ se sugiere", () => {
  const p = persona("Ana Jefa", "  jefe de operaciones  ");
  const r = pa.panel(ADMIN);
  assert.ok(r.ok, JSON.stringify(r));
  const fila = r.personas.find(x => x.id === p);
  assert.ok(fila.sugerencia, JSON.stringify(fila));
  assert.equal(fila.sugerencia.id, JEFE);
  assert.ok(fila.sugerencia.motivo.includes("mismo texto"),
    "y dice por qué se sugiere: una sugerencia sin motivo se confirma sin leerla");
});

test("un texto PARECIDO no se sugiere, y dice por qué no", () => {
  // Mi primera versión usaba «Jefe de Operaciones Portuarias» como el texto
  // que NO debía coincidir, y la prueba falló: ese cargo EXISTE en el catálogo
  // sembrado, así que la coincidencia era legítima y el motor tenía razón. El
  // texto de acá no corresponde a ningún cargo sembrado, que es lo que la
  // prueba necesita para medir lo que dice medir.
  const p = persona("Beto Portuario", "Jefe de Operaciones y Patio Nocturno");
  const r = pa.panel(ADMIN);
  const fila = r.personas.find(x => x.id === p);
  assert.equal(fila.sugerencia, null,
    "«Jefe de Operaciones y Patio Nocturno» no es ningún cargo del catálogo: " +
    "emparejar por parecido es cómo se le asigna a alguien el salario de otro " +
    "cargo. Vino: " + JSON.stringify(fila.sugerencia));
  assert.ok(fila.sin_sugerencia.includes("no coincide exactamente"),
    "y el motivo tiene que estar escrito, o alguien va a creer que el sistema " +
    "no la buscó. Vino: " + fila.sin_sugerencia);
  assert.ok(fila.sin_sugerencia.includes("Nocturno"),
    "nombrando el texto que tiene, para poder compararlo de un vistazo");
});

test("sin texto libre tampoco hay de dónde sugerir, y se dice", () => {
  const p = persona("Carla Sin Texto", null);
  const r = pa.panel(ADMIN);
  const fila = r.personas.find(x => x.id === p);
  assert.equal(fila.sugerencia, null);
  assert.ok(fila.sin_sugerencia.includes("no tiene cargo escrito"));
});

test("dos cargos que normalizan igual NO producen sugerencia", () => {
  // Es el caso que más fácil se cuela: alguien crea «Coordinador de patio» y
  // ya existía «Coordinador de Patio». Sugerir uno de los dos y hacerlo
  // confirmar con un clic es tomar la decisión por la persona.
  const gemelo = cargo(`PA-COORD2-${++seq}`, "coordinador de patio");
  const p = persona("Dora Coordina", "Coordinador de Patio");
  const r = pa.panel(ADMIN);
  const fila = r.personas.find(x => x.id === p);
  assert.equal(fila.sugerencia, null,
    "una sugerencia ambigua convertida en clic es una decisión que nadie tomó");
  assert.ok(fila.sin_sugerencia.includes("más de un cargo"),
    "y lo dice con esas palabras: el que mira tiene que saber que hay un " +
    "duplicado en el catálogo. Vino: " + fila.sin_sugerencia);
  db.prepare("UPDATE positions SET active = 0 WHERE id = ?").run(gemelo);
});

test("a quien ya tiene cargo no se le sugiere nada", () => {
  const p = persona("Eva Asignada", "jefe de operaciones", ORG_A, JEFE);
  const r = pa.panel(ADMIN);
  const fila = r.personas.find(x => x.id === p);
  assert.equal(fila.sugerencia, null,
    "sugerirle un cargo a quien ya tiene uno invita a cambiarlo sin motivo");
  assert.ok(fila.cargo_actual, "y se muestra el que tiene");
  assert.equal(fila.cargo_actual.id, JEFE);
});

// ─── Lo que el panel tiene que decir para que la tarea sirva ───────────────

test("el aviso nombra la consecuencia, no el conteo", () => {
  const r = pa.panel(ADMIN);
  assert.ok(r.sin_cargo > 0);
  assert.ok(r.aviso.includes("piso, no nómina"),
    "«faltan 8» no dice qué deja de funcionar: el aviso tiene que explicar que " +
    "el total de la nómina sale en cero porque falta el dato, no porque el " +
    "cálculo esté mal. Vino: " + r.aviso);
});

// GOS-267 · LA SIEMBRA USABA EL RELOJ EQUIVOCADO, Y LA SUITE SE CAYÓ POR ESO
//
// Estas dos filas se sembraban con `valid_from = date('now')`, que en SQLite
// es la fecha UTC, y el panel compara contra la fecha LOCAL. A las 00:0x UTC,
// en America/Bogota, UTC ya es el día siguiente: la vigencia quedaba sembrada
// en el FUTURO y el cargo salía «sin costear».
//
// No lo rompió ningún cambio: lo destapó cruzar la medianoche UTC. Es el mismo
// defecto que `tests/vigencia-reloj-de-operacion.test.js` prohíbe en el código
// de producción, vivo dentro de una siembra de prueba —y esa detectora no
// mira las pruebas, lo cual se corrige en este mismo ciclo—.
test("se ve qué cargos tienen salario costeado, y cuáles sin clase de riesgo", () => {
  // Asignar diez personas a cargos sin costear deja el total igual en cero, y
  // parecería que el sistema no funciona.
  db.prepare(`INSERT INTO pr_position_salaries
    (organization_id, position_id, monthly_minor, currency, risk_class, valid_from)
    VALUES (?,?,?,?,?,?)`)
    .run(ORG_A, JEFE, 500000000, "COP", "I", fechaLocal.hoy());
  db.prepare(`INSERT INTO pr_position_salaries
    (organization_id, position_id, monthly_minor, currency, risk_class, valid_from)
    VALUES (?,?,?,?,NULL,?)`)
    .run(ORG_A, COORD, 300000000, "COP", fechaLocal.hoy());

  const r = pa.panel(ADMIN);
  const jefe = r.cargos.find(c => c.id === JEFE);
  assert.equal(jefe.costeado, true);
  assert.equal(jefe.risk_class, "I");

  const coord = r.cargos.find(c => c.id === COORD);
  assert.equal(coord.costeado, true);
  assert.equal(coord.sin_clase_de_riesgo, true,
    "un cargo costeado SIN clase de ARL sale con el costo incompleto, y hay " +
    "que verlo antes de asignarle gente: la clase va de 0,522 % a 6,96 % del " +
    "salario");

  const aux = r.cargos.find(c => c.id === AUX);
  assert.equal(aux.costeado, false,
    "y se ve cuál no tiene salario: asignar gente ahí deja el total en cero");
  assert.equal(r.cargos_costeados, 2);
});

test("la persona asignada a un cargo costeado se marca como tal", () => {
  const p = persona("Fabio Costeado", "jefe de operaciones", ORG_A, JEFE);
  const r = pa.panel(ADMIN);
  const fila = r.personas.find(x => x.id === p);
  assert.equal(fila.costeado, true,
    "para distinguir «tiene cargo» de «tiene cargo que cuesta algo»: son dos " +
    "cosas y solo la segunda mueve el total");
});

// ─── Aislamiento ────────────────────────────────────────────────────────────

test("no aparece la gente de otra empresa del grupo", () => {
  const ajeno = persona("Gente de B", "jefe de operaciones", ORG_B);
  const r = pa.panel(ADMIN);
  assert.equal(r.personas.some(x => x.id === ajeno), false,
    "asignar cargos cambia lo que una persona puede hacer y cuánto cuesta: " +
    "hacerlo sobre la gente de otra empresa es administrarle su personal");
});

test("el catálogo de cargos SÍ es común, y es a propósito", () => {
  // Un cargo es una definición de la organización, no un dato de una empresa:
  // `positions` no tiene columna de empresa, y el SALARIO sí la tiene
  // —`pr_position_salaries` es por empresa—. Así el mismo cargo cuesta
  // distinto en Colombia, Brasil y Miami sin duplicar el catálogo.
  const cols = db.prepare("PRAGMA table_info(positions)").all().map(c => c.name);
  assert.equal(cols.includes("organization_id"), false,
    "si `positions` ganara columna de empresa, el salario por empresa quedaría " +
    "duplicando la separación y habría dos formas de responder la misma " +
    "pregunta");
  const sal = db.prepare("PRAGMA table_info(pr_position_salaries)").all().map(c => c.name);
  assert.ok(sal.includes("organization_id"),
    "el salario sí es por empresa: el mismo cargo cuesta distinto en cada país");
});

test("sin empresa resuelta no se entrega el panel", () => {
  // La empresa va en NULO DECLARADO, no omitida.
  const huerfano = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('pa_sin_org','x','SUPER_ADMIN','Sin empresa','paso@t.glv',1,NULL)`)
    .run().lastInsertRowid;
  const r = pa.panel(huerfano);
  assert.equal(r.ok, false);
});
