"use strict";
// GOS-314 · No había forma de ABRIR una operación desde la aplicación.
//
// DE DÓNDE SALIÓ
//
// Fui por el último de los seis avisos sin mostrar, `aviso_magnitud`, y resultó
// NO SER UN DEFECTO: va a propósito a la bitácora de auditoría —su comentario lo
// dice— y la respuesta devuelve `warnings` y `magnitud` en su lugar. Mi barrido
// lo marcó por buscar claves `aviso*:` sin distinguir una carga de auditoría de
// una respuesta. **Falso positivo de mi propio barrido**, dicho sin adornos.
//
// Pero al seguir el camino para comprobarlo apareció algo mayor.
//
// EL HALLAZGO
//
// La aplicación puede, sobre una operación:
//
//   POST /operations-spine/:id/evidence   adjuntar evidencia
//   POST /operations-spine/:id/advance    avanzar de etapa
//   POST /operations-spine/:id/close      cerrarla
//
// Las tres necesitan una operación **que ya exista**. Y `POST /operations-spine`
// —abrirla— **no lo llama ninguna pantalla**. Lo mismo con `POST
// /agro/costings`: el panel solo lista los costeos, no hay formulario.
//
// O sea que la columna vertebral del sistema es inalcanzable desde la
// aplicación: cada etapa de la cadena cuelga de una operación que nadie puede
// crear sin pegarle a la API a mano.
//
// Es la clase de hueco que este repositorio ya pagó dos veces —la recepción de
// mercancía (GOS-208) y la factura sin su XML (GOS-207)—: dos piezas bien
// escritas y nada que las conecte.
//
// LO QUE EL SERVICIO EXIGE, Y POR QUÉ LA PANTALLA TIENE QUE SABERLO
//
//   · `operationKind` de una lista cerrada de seis;
//   · `clientName` obligatorio;
//   · la cantidad se rechaza si es AMBIGUA —«15.000» puede ser quince mil o
//     quince con tres decimales— y si no es un número.
//
// Ofrecer un formulario que el servidor va a rechazar enseña que los botones
// mienten, así que la pantalla tiene que traer la lista de tipos del servidor y
// no inventarla.
//
// Y EL AVISO DE MAGNITUD SÍ LLEGA A QUIEN ABRE
//
// Compara contra la historia de SU empresa —15.000 kilos y 15.000 toneladas son
// cantidades muy distintas, y la otra mitad de ese defecto era justamente una
// cantidad en kilos con la unidad en toneladas—. Sin pantalla, ese aviso no lo
// leía nadie: se guardaba en auditoría para después, que sirve para explicar lo
// que pasó pero no para evitarlo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-abrir-operacion";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ModulePanels.jsx");
const RUTA = path.join(__dirname, "..", "routes", "operations-spine.js");
const SERVICIO = path.join(__dirname, "..", "services", "operationSpine.js");

// Los comentarios se quitan antes de buscar: cinco veces en esta sesión un
// comentario mío satisfizo a un detector mío.
function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

// EL BLOQUE DEL FORMULARIO, NO EL ARCHIVO ENTERO.
//
// `ModulePanels.jsx` tiene más de mil líneas y veintitantos paneles, así que
// buscar «uom» o «ambig» en todo el archivo PASA POR OTRO PANEL. Lo comprobé:
// tres de estas pruebas pasaban antes de escribir una sola línea del
// formulario. Una prueba que pasa antes del arreglo no está midiendo el
// arreglo.
function bloqueDelFormulario() {
  const todo = sinComentarios(PANTALLA);
  const i = todo.indexOf("function AbrirOperacion");
  assert.ok(i >= 0,
    "no existe el componente que abre una operación: ninguna de estas pruebas " +
    "estaría midiendo nada");
  const j = todo.indexOf("export function OperationSpinePanel", i);
  assert.ok(j > i, "no se pudo delimitar el formulario");
  return todo.slice(i, j);
}

test("la aplicación puede ABRIR una operación, no solo avanzarla y cerrarla", () => {
  // Las tres acciones que ya existían necesitan una operación que exista. Sin
  // esta, la columna vertebral es inalcanzable desde la aplicación.
  const pantalla = bloqueDelFormulario();
  assert.match(pantalla, /apiFetch\(\s*["'`]\/operations-spine["'`]/,
    "ninguna pantalla abre una operación: avanzar, cerrar y adjuntar evidencia " +
    "existen, y las tres necesitan una operación que nadie puede crear desde la " +
    "aplicación");
});

test("los tipos de operación salen del servidor, no de la pantalla", () => {
  // El servicio rechaza un tipo fuera de su lista cerrada. Una copia escrita en
  // la pantalla se desfasa el día que el servicio agregue uno, y entonces el
  // formulario ofrece algo que el servidor rechaza — los botones mienten.
  const ruta = sinComentarios(RUTA);
  // SE EXIGE QUE DEVUELVA LA LISTA DEL SERVICIO, no que la palabra «kinds»
  // aparezca: después de saboteaarla, `router.get("/kinds")` seguía casando y
  // la prueba pasaba con la respuesta vacía.
  assert.match(ruta, /operation_kinds:\s*sp\.OPERATION_KINDS/,
    "la ruta no devuelve la lista de tipos del servicio: la pantalla recibiría " +
    "una lista vacía y el formulario no ofrecería ningún tipo");

  const servicio = sinComentarios(SERVICIO);
  const lista = servicio.match(/OPERATION_KINDS\s*=\s*\[([\s\S]*?)\]/);
  assert.ok(lista, "no se pudo leer la lista de tipos: esta prueba no mide nada");
  const tipos = [...lista[1].matchAll(/"([A-Z_]+)"/g)].map(m => m[1]);
  assert.ok(tipos.length >= 6,
    `se esperaban los seis tipos, salieron ${tipos.length}: ${tipos}`);

  // Y que la pantalla NO los traiga escritos a mano. Es un trinquete por
  // ausencia, que no se desactualiza: si mañana hay un séptimo tipo, esto no
  // hay que tocarlo.
  const pantalla = bloqueDelFormulario();
  const aMano = tipos.filter(t => pantalla.includes(`"${t}"`));
  assert.deepEqual(aMano, [],
    `la pantalla trae los tipos escritos a mano: ${aMano.join(", ")}. El día que ` +
    `el servicio agregue uno, el formulario ofrecería una lista vieja`);
});

test("el aviso de magnitud llega a quien abre la operación", () => {
  // Hasta acá solo se guardaba en auditoría, que sirve para explicar lo que
  // pasó y no para evitarlo.
  const ruta = sinComentarios(RUTA);
  assert.match(ruta, /warnings: magnitud\.aviso/,
    "la ruta dejó de devolver el aviso de magnitud en la respuesta");

  const pantalla = bloqueDelFormulario();
  assert.match(pantalla, /\.warnings\b/,
    "la pantalla no lee los avisos que la apertura devuelve: una cantidad rara " +
    "entraría sin que nadie la mire");
});

test("la cantidad ambigua se rechaza y la pantalla lo explica", () => {
  // «15.000» puede ser quince mil o quince con tres decimales, y el servicio lo
  // rechaza en vez de elegir. Si la pantalla no lo dice, el error llega como un
  // código y parece una falla del sistema.
  const servicio = sinComentarios(SERVICIO);
  assert.match(servicio, /QUANTITY_AMBIGUOUS/,
    "el servicio dejó de rechazar la cantidad ambigua");

  // SE EXIGE LA COMPROBACIÓN, no la palabra: «ambigua» queda en el texto del
  // aviso y en la ayuda del campo, así que apagar la detección dejaba la
  // prueba verde. Lo vi saboteando.
  const pantalla = bloqueDelFormulario();
  assert.match(pantalla, /cantidadAmbigua\s*=\s*\/\^[^/]+\/\.test\(/,
    "la pantalla ya no DETECTA la cantidad ambigua: el texto del aviso puede " +
    "seguir ahí y no mostrarse nunca");
  // LAS DOS COSAS, por separado: avisar y bloquear. Mi primera versión las
  // pedía con una alternancia —«o lo uno o lo otro»— y quitar el bloqueo dejaba
  // el aviso, así que pasaba. Avisar sin bloquear no es inocuo: deja mandar
  // algo que el servidor va a rechazar, y el rechazo parece una falla.
  assert.match(pantalla, /cantidadAmbigua\s*&&/,
    "la detección no muestra la advertencia");
  assert.match(pantalla, /\|\|\s*\n?\s*cantidadAmbigua/,
    "la detección avisa pero NO bloquea el botón: deja mandar algo que el " +
    "servidor va a rechazar, y ese rechazo parece una falla del sistema");
});

test("la unidad se pide aparte de la cantidad", () => {
  // La otra mitad del defecto original: una cantidad en kilos con la unidad en
  // toneladas. Si la pantalla no pide la unidad como campo propio, no hay
  // contra qué comparar la magnitud.
  // SE EXIGE QUE LA UNIDAD VIAJE EN LA PETICIÓN. Tener la casilla en pantalla
  // y no mandarla es peor que no tenerla: pide un dato, lo muestra, y lo tira.
  const pantalla = bloqueDelFormulario();
  assert.match(pantalla, /uom:\s*f\.uom/,
    "la pantalla pide la unidad y NO la manda: sin ella el aviso de magnitud no " +
    "puede comparar 15.000 kilos contra 15.000 toneladas, y quien la escribió " +
    "cree que la registró");
});
