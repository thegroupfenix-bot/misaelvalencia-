"use strict";
// GOS-186 · Tablas que nadie escribe, y el código que nunca las nombra.
//
// POR QUÉ ESTE ARCHIVO EXISTE
//
// En GOS-183 encontré que `mg_document_versions` tenía tabla, tenía la
// aprobación de versiones y tenía la consulta de «cuál es la vigente», y nada en
// el sistema insertaba una versión: el control documental no podía arrancar
// nunca. Una pantalla para el botón de aprobar habría sido un botón para algo
// que no puede pasar.
//
// El contador de pantallas no podía verlo —mide endpoints sin pantalla, no
// endpoints que nadie puede alcanzar— así que lo busqué a mano. No es un caso
// aislado: hay VEINTIOCHO tablas cuyo nombre no aparece ni una vez en
// `services/`, `routes/`, `utils/` ni en la siembra. No es que les falte un
// INSERT: es que el código no sabe que existen.
//
// QUÉ MIDE Y QUÉ NO
//
// Mide una cosa estrecha y comprobable: que el nombre de la tabla aparezca
// entre comillas o en un `INSERT INTO` en algún archivo de código. Eso NO
// prueba que la tabla se use bien; prueba lo contrario con certeza —que no se
// usa en absoluto—, que es el hallazgo que importa.
//
// Las que SÍ se nombran quedan fuera a propósito, aunque no tengan un `INSERT`
// literal: varias se escriben con un constructor genérico que arma la consulta
// con el nombre interpolado —`mg_documents` por `entityCreate`, las cuatro de
// adjuntos por `montarAdjuntos`— y acusarlas sería acusar de muerto a algo que
// está vivo por otro camino. Un detector que marca lo que funciona enseña a
// ignorarlo.
//
// LA LISTA SOLO PUEDE ENCOGER
//
// Cada entrada necesita una DECISIÓN, no un arreglo mecánico: o se construye lo
// que la escribe, o se borra la tabla. Las dos salidas son legítimas y ninguna
// la decido yo solo cuando hay negocio de por medio. Lo que no es legítimo es
// dejarla ahí: una tabla con sus columnas, sus llaves y sus índices, que nadie
// escribe, se lee como una función que existe.
//
// Hay prueba de que la lista no puede crecer y de que una tabla que deje de
// estar huérfana tiene que salir de ella.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-tablas-huerfanas";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const db = require("../db/database");

// Los enrutadores se cargan porque varios crean sus tablas al cargarse
// —gobernanza es el caso— y sin eso el inventario sale corto.
for (const f of fs.readdirSync(path.join(RAIZ, "routes")).filter(x => x.endsWith(".js"))) {
  try { require(path.join(RAIZ, "routes", f)); } catch (_) { /* uno que no se monta solo */ }
}

// ─── LAS VEINTIOCHO ──────────────────────────────────────────────────────────
//
// Agrupadas por módulo, con lo que cada grupo deja sin registrar. El motivo no
// es decorativo: es lo que permite decidir si se construye o se borra.
const NADIE_LAS_NOMBRA = {
  // ─── Bienestar y sanidad animal ──────────────────────────────────────────
  // Era el grupo más pesado: NUEVE tablas. GOS-187 cerró tres —el vehículo, el
  // alistamiento y la bitácora del viaje—, que eran las que tenían peso ante
  // una autoridad: la inspección del camión se evaluaba y se descartaba, y la
  // bitácora de bienestar no tenía una sola fila.
  //
  // Quedan SEIS, y son el expediente sanitario del animal. Ninguna se puede
  // llenar sin decisiones del dueño: qué pruebas exige cada destino, qué
  // organismo certifica, cómo se identifica cada animal.
  animal_individuals:
    "El animal individual del lote, con su identificación. Sin esto el lote " +
    "es un número de cabezas y no un conjunto de animales trazables.",
  health_certificates:
    "El certificado sanitario del lote. Es el documento con el que el ganado " +
    "cruza una frontera.",
  health_tests:
    "Las pruebas de laboratorio del lote —brucelosis, tuberculosis—, que son " +
    "lo que sustenta el certificado sanitario. Sin ellas el certificado " +
    "afirma algo que no tiene respaldo guardado.",
  animal_events:
    "Los hechos del animal o del lote: vacunación, traslado, pesaje, muerte. " +
    "Es la historia del animal, y sin ella no se puede reconstruir qué le " +
    "pasó entre la compra y el embarque.",
  health_requirements:
    "Los requisitos sanitarios por destino. El catálogo existe vacío, así que " +
    "un embarque no tiene contra qué compararse.",
  cert_body_acceptance:
    "Qué organismo certificador acepta cada destino. Sin filas, la " +
    "verificación de aceptación no puede responder.",

  // ─── Torre de control ────────────────────────────────────────────────────
  // GOS-197 cerró `ct_positions` y `ct_alerts`, que eran las que hacían que una
  // torre de control no pudiera decir dónde va el camión ni demostrar que
  // avisó. CUÁNDO alertar solo sigue siendo decisión del dueño —pregunta 20—;
  // lo que se construyó es registrar la posición que llega, levantar la alerta
  // cuando el operador ve algo, y los tres pasos que una torre hace con ella.
  // El seguimiento del viaje: dónde va y qué alertas tiene. GOS-190 cerró
  // `ct_advance_settlements`, que era la que movía plata: se leía en dos sitios
  // —el saldo del anticipo y el consolidado con el que se le cobra a cada
  // transportadora— y nadie la escribía, así que todo anticipo de flete quedaba
  // eternamente pendiente.
  // GOS-198 cerró `ct_checkpoints`, que era «contra qué medir un retraso»: la
  // tabla tenía secuencia, nombre, coordenadas y hora prevista, y los cinco
  // corredores de `ct_routes` están sembrados desde el primer arranque y
  // tampoco los leía nadie, así que no había forma de verlos ni de ponerle
  // puntos a ninguno. El PASO del camión por el punto sigue sin declararse: ese
  // radio es la pregunta 21.
  ct_connectors:
    "Los conectores de rastreo con proveedores externos. El módulo de " +
    "gobernanza tiene su propia tabla de conectores y SÍ se escribe, así que " +
    "ésta es con mucha probabilidad una duplicada anterior: antes de llenarla " +
    "hay que mirar si sobra.",

  // ─── Sistema de gestión (ISO) ────────────────────────────────────────────
  // El mismo módulo donde ya encontré el control de versiones muerto.
  // GOS-217 cerró `mg_risks`, `mg_audit_programs` y `mg_management_reviews`,
  // que son las tres piezas que una certificación pide primero. La ESCALA del
  // riesgo sigue siendo del dueño —pregunta 25—: el nivel se guarda como lo
  // determina quien evalúa, y lo que el sistema comprueba es la coherencia que
  // NO depende de la escala —un control no puede empeorar el riesgo, y no hay
  // residual sin controles declarados—.
  // GOS-216 cerró `mg_trainings` y `mg_training_attendance`, que iban juntas:
  // la cobertura se calcula sobre la asistencia, así que el indicador de
  // cobertura de capacitación daba CERO para siempre. Había ruta para
  // CONSULTAR la cobertura y ninguna para crear el curso ni registrar a quién
  // asistió. Con cuánta nota se aprueba sigue siendo de cada curso: `passed`
  // es un dato y no se deduce de la nota.


  // ─── Inventario y bodega ─────────────────────────────────────────────────
  // GOS-219 cerró `warehouse_locations`, la última de esta lista que no
  // necesitaba una decisión del dueño. `inventory_movements` tiene una columna
  // `location_id` que NINGUNA ruta llenaba: la columna para decir dónde quedó
  // la mercancía llevaba ahí desde el principio sin que nada pudiera usarla. Y
  // la ubicación de otra bodega se rechaza, porque un dato de ubicación
  // equivocado es peor que no tenerlo: manda a buscar al lugar errado.
  // GOS-218 cerró `inventory_reservations`, y era de las peores de la lista: se
  // LEÍA en dos sitios —la grilla calcula `disponible = físico − reservado`, y
  // la guarda de salidas bloquea con ella— así que «disponible» era SIEMPRE
  // igual a «físico». El sistema dejaba prometer dos veces la misma mercancía y
  // la guarda no podía proteger nada.

  // ─── Accesos y flujos ────────────────────────────────────────────────────
  user_roles:
    "Roles adicionales por usuario. El sistema usa el rol único de `users` y " +
    "el eje aditivo de funciones, así que esta tabla puede ser de un diseño " +
    "anterior: candidata a borrarse, no a construirse.",
  role_group_members:
    "Miembros de un grupo de roles. Misma sospecha que la anterior: el " +
    "sistema resuelve los permisos con el rol único y el eje aditivo de " +
    "funciones, así que esto parece diseño anterior que quedó sin borrar.",
  workflow_templates:
    "Plantillas de flujo de trabajo. Las tareas existen, se asignan y se " +
    "escalan sin ninguna plantilla, así que esto es un diseño que no se usó: " +
    "candidata a borrarse antes que a construirse.",
  workflow_steps:
    "Los pasos de esas plantillas de flujo. Sin plantillas no hay pasos, así " +
    "que las dos se construyen juntas o se borran juntas: una tabla de pasos " +
    "huérfana de su plantilla no sirve para nada.",
  delegations:
    "Delegación de autoridad entre personas. OJO: el módulo de autoridad SÍ " +
    "tiene delegación y la guarda en otra tabla, así que esta es con mucha " +
    "probabilidad una duplicada anterior. Borrarla es más seguro que llenarla.",

  // ─── Otros ───────────────────────────────────────────────────────────────
  // GOS-196 cerró `agro_price_index`, que era la más chica y la única que no
  // necesitaba ninguna decisión del dueño: había una consulta que la leía con
  // su límite de doscientas filas y nada que la escribiera, así que esa lista
  // salía vacía para siempre.
  // GOS-215 cerró `supplier_documents`. El detalle del proveedor YA consultaba
  // esa tabla, así que el apartado de documentos del expediente salía siempre
  // vacío: la señal del campo muerto de GOS-211, otra vez. El catálogo de tipos
  // exigidos sigue siendo del dueño —está preguntado desde que la tabla se
  // creó— así que el tipo entra libre, y un documento vencido avisa sin
  // bloquear (pregunta 24).
};

// Las que se nombran en el código aunque no tengan un `INSERT` literal quedan
// fuera: se escriben con un constructor genérico que interpola el nombre.
// Están acá para que se vea que la exclusión es a propósito y no un descuido.
const ESCRITAS_POR_CONSTRUCTOR_GENERICO = [
  "mg_documents", "mg_audits", "mg_findings", "agro_costings", "fe_resolutions",
  "dsc_attachments", "cj_attachments", "ct_remission_attachments",
  "ct_reception_attachments", "port_carriers", "port_vehicles", "port_drivers",
  "animal_lots", "ct_dispatches", "ct_advances", "ct_delivery_issues",
];

function codigoDelBackend() {
  let t = "";
  (function rec(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "tests") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) rec(p);
      else if (e.name.endsWith(".js")) t += fs.readFileSync(p, "utf8") + "\n";
    }
  })(RAIZ);
  return t;
}

function huerfanas() {
  const codigo = codigoDelBackend();
  const tablas = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all().map(r => r.name);

  const sinEscritor = [], nadieLaNombra = [];
  for (const t of tablas) {
    // El esquema la crea; eso no la hace alcanzable. Lo que se busca es un
    // INSERT literal o una mención del nombre entre comillas, que es como la
    // nombra un constructor genérico.
    if (new RegExp(`INSERT\\s+(OR\\s+\\w+\\s+)?INTO\\s+${t}\\b`, "i").test(codigo)) continue;
    sinEscritor.push(t);
    if (!new RegExp(`["'\`]${t}["'\`]`).test(codigo)) nadieLaNombra.push(t);
  }
  return { tablas, sinEscritor, nadieLaNombra };
}

describe("Tablas que nadie escribe", () => {

test("la lista de tablas que el código nunca nombra solo puede encoger", () => {
  const { tablas, nadieLaNombra } = huerfanas();

  assert.ok(tablas.length > 200,
    `el inventario encontró ${tablas.length} tablas: si bajó tanto, los ` +
    `enrutadores que crean sus tablas al cargarse no se cargaron y esta ` +
    `prueba no mide nada`);

  const declaradas = new Set(Object.keys(NADIE_LAS_NOMBRA));
  const nuevas = nadieLaNombra.filter(t => !declaradas.has(t));

  assert.deepEqual(nuevas, [],
    `estas tablas existen, tienen columnas, llaves e índices, y su nombre no ` +
    `aparece ni una vez en el código:\n\n` +
    nuevas.map(t => `  ${t}`).join("\n") +
    `\n\nUna tabla que nadie escribe se lee como una función que existe. ` +
    `Decida: o se construye lo que la escribe, o se borra. Después agréguela ` +
    `a NADIE_LAS_NOMBRA con el motivo, en ${path.basename(__filename)}.`);

  // Y al revés: una que dejó de estar huérfana tiene que SALIR de la lista.
  const yaNoLoEstan = [...declaradas].filter(t => !nadieLaNombra.includes(t));
  assert.deepEqual(yaNoLoEstan, [],
    `estas tablas ya se nombran en el código y sobran en la lista:\n\n` +
    yaNoLoEstan.map(t => `  ${t}`).join("\n") +
    `\n\nUna lista que no encoge cuando el trabajo avanza deja de medir el ` +
    `trabajo.`);
});

test("cada tabla declarada dice QUÉ queda sin registrar", () => {
  for (const [tabla, motivo] of Object.entries(NADIE_LAS_NOMBRA)) {
    assert.ok(motivo.length > 60,
      `el motivo de ${tabla} tiene ${motivo.length} caracteres. Tiene que ` +
      `decir qué queda sin registrar, porque eso es lo que permite decidir ` +
      `entre construirla y borrarla: "${motivo}"`);
  }
});

test("las escritas por un constructor genérico NO se acusan", () => {
  // Esta prueba defiende la exclusión. `mg_documents` se escribe con
  // `entityCreate` y las cuatro de adjuntos con `montarAdjuntos`, las dos
  // interpolando el nombre de la tabla en la consulta. Un detector que las
  // marcara como muertas estaría acusando a algo que está vivo por otro
  // camino, y a la tercera acusación falsa nadie vuelve a leerlo.
  const { nadieLaNombra } = huerfanas();

  for (const t of ESCRITAS_POR_CONSTRUCTOR_GENERICO) {
    assert.ok(!nadieLaNombra.includes(t),
      `${t} se escribe con un constructor genérico y no puede salir como ` +
      `tabla que nadie nombra`);
  }
});

test("una tabla nueva sin escritor aparece", () => {
  // La medición en la otra dirección, hecha acá dentro para que quede en el
  // archivo y no en una sesión: se crea una tabla que ningún código nombra y
  // el barrido tiene que verla.
  db.exec(`CREATE TABLE IF NOT EXISTS tabla_de_prueba_sin_escritor (
    id INTEGER PRIMARY KEY AUTOINCREMENT, algo TEXT)`);
  try {
    const { nadieLaNombra } = huerfanas();
    assert.ok(nadieLaNombra.includes("tabla_de_prueba_sin_escritor"),
      `el barrido tiene que ver una tabla que nadie nombra: ` +
      `${nadieLaNombra.length} encontradas y ésta no está`);
  } finally {
    db.exec("DROP TABLE IF EXISTS tabla_de_prueba_sin_escritor");
  }
});

});
