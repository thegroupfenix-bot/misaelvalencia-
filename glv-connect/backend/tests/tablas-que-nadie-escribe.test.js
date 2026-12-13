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
// aislado: cuando se escribió esta prueba había VEINTIOCHO tablas cuyo nombre
// no aparecía ni una vez en `services/`, `routes/`, `utils/` ni en la siembra.
// No es que les faltara un INSERT: es que el código no sabía que existían.
//
// GOS-336 · QUEDAN DOS. El rótulo de abajo decía «LAS VEINTIOCHO» mucho
// después de que la lista hubiera bajado a dos, y un rótulo que miente es peor
// que no tenerlo: quien lo lee cree que hay veintiséis tablas de trabajo
// pendiente que ya no existen. El número ahora lo cuenta la propia prueba, así
// que no se puede volver a desfasar.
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

// ─── LAS QUE QUEDAN ─────────────────────────────────────────────────────────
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
  // Quedan DOS, y son el expediente sanitario del animal. Ninguna se puede
  // llenar sin decisiones del dueño: qué pruebas exige cada destino y qué
  // organismo certifica.
  //
  // GOS-336 · `animal_individuals` SALE de esta lista, y el hallazgo vale
  // escrito porque es el tercero de la misma clase en este módulo:
  // `expedienteDeLote` contaba esta tabla para el requisito de clase
  // `IDENTIFICACION` —`identificados >= head_count ? CUMPLE : FALTA`— y NADIE
  // la escribía. O sea que un lote de 300 cabezas respondía «0 identificados,
  // 300 sin identificar no pueden entrar en un certificado» PARA SIEMPRE, y con
  // ese requisito declarado obligatorio el certificado sanitario no se podía
  // emitir nunca. Misma forma que `health_tests` en GOS-226 y que
  // `animal_events` en GOS-264: un evaluador que sabe comprobar algo y nada
  // con qué alimentarlo.
  //
  // Lo que yo había anotado acá como motivo para no construirla —«cómo se
  // identifica cada animal» es decisión del dueño— era CIERTO y aun así no
  // justificaba dejarla vacía: el medio de identificación se elige de una
  // lista al cargar, no se decide en el código. La decisión que sigue abierta
  // es si la numeración es del ICA o propia de GLV, y eso no impide registrar.
  health_certificates:
    "El certificado sanitario del lote. Es el documento con el que el ganado " +
    "cruza una frontera.",
  // GOS-226 · `health_tests` SALE de esta lista, y el hallazgo vale escrito:
  // el expediente que construí en este mismo ciclo evalúa los requisitos de
  // prueba contra esta tabla, y NINGUNA ruta la escribía. O sea que la rama
  // era inalcanzable y todo requisito diagnóstico habría reportado FALTA para
  // siempre, sin forma de arreglarlo. Lo encontró la detectora de campos de la
  // pantalla al no poder producir una sola evidencia de cumplimiento.
  // GOS-264 · `animal_events` SALE de esta lista, y el hallazgo vale escrito:
  // `mortalityRate` leía esta tabla desde hacía mucho y NADIE la escribía, así
  // que la tasa de mortalidad del lote —la cifra con la que una autoridad
  // sanitaria decide si vuelve a autorizar una ruta— respondía CERO siempre,
  // con muertes registradas en las paradas de viaje en otra tabla. Ahora la
  // parada alimenta la historia, hay ruta para los hechos de las demás
  // etapas, y la muerte no se puede contar dos veces.
  // GOS-226 · P2 · `health_requirements` SALE de esta lista: el dueño pidió
  // que los requisitos se agreguen según el destino desde el
  // superadministrador y se apliquen en cada operación, y ya se escriben. Lo
  // que NO se hizo, a propósito, es sembrar los protocolos de memoria: un
  // requisito inventado hace que un lote parezca apto y el rechazo ocurre en
  // el puerto de llegada. Cada requisito dice si tiene fuente citada.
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
  // GOS-222 · P1 · El dueño autorizó la baja, y las SEIS se dieron de baja:
  // `user_roles`, `role_group_members`, `workflow_templates`, `workflow_steps`,
  // `delegations` y `ct_connectors`. Eran de un diseño anterior con reemplazo
  // ya en producción. La baja NO borra datos: la tabla que tenga filas
  // sobrevive y lo dice en el arranque —`db/bajaDeTablas.js`, con prueba en
  // `tests/baja-de-tablas-duplicadas.test.js`—, porque lo autorizado fue dar
  // de baja tablas en desuso, no borrar datos.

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

// GOS-336 · El número del encabezado no se puede volver a desfasar.
//
// El rótulo decía «LAS VEINTIOCHO» cuando la lista llevaba tiempo en dos. Un
// comentario con una cifra envejece en silencio: nadie lo corre. Esta prueba
// lo corre, y falla con el número de verdad escrito en el mensaje.
test("el encabezado dice cuántas quedan, y son las que quedan", () => {
  const fuente = fs.readFileSync(__filename, "utf8");
  const cuantas = Object.keys(NADIE_LAS_NOMBRA).length;
  const PALABRA = { 0: "CERO", 1: "UNA", 2: "DOS", 3: "TRES", 4: "CUATRO",
                    5: "CINCO", 6: "SEIS", 7: "SIETE", 8: "OCHO",
                    9: "NUEVE", 10: "DIEZ" };
  const dicho = PALABRA[cuantas];
  assert.ok(dicho,
    `la lista tiene ${cuantas} entradas y el diccionario de palabras no llega ` +
    `tan lejos: agregue la palabra o cambie el encabezado a dígitos`);
  assert.match(fuente, new RegExp(`QUEDAN ${dicho}\\b`),
    `el encabezado no dice «QUEDAN ${dicho}» y la lista tiene ${cuantas} ` +
    `entradas. Corrija el encabezado: un rótulo que miente hace creer que hay ` +
    `trabajo pendiente que ya no existe, o que no hay el que sí existe.`);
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
