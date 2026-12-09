"use strict";
// GOS-156 · Nadie vuelve a contestar una petición desde dentro de una
// transacción abierta.
//
// POR QUÉ ESTA DETECTORA EXISTE
//
// La regla ya estaba escrita en el código, dos veces, con su motivo: GOS-126
// sacó el `alcance(req, res)` de dentro del `db.transaction` en
// `POST /sst/inspections` y en `POST /sst/ppe`, y dejó el comentario de que una
// transacción abierta es el sitio equivocado para responder un 403.
//
// La TERCERA copia —`PUT /sst/assessments/:id/items`, en el mismo archivo— no
// heredó el arreglo, y nada lo notó durante tres semanas. Guardaba cero ítems
// de la autoevaluación de estándares mínimos, contestaba un 403 que no decía la
// causa real, y reventaba con ERR_HTTP_HEADERS_SENT al mandar la segunda
// respuesta.
//
// Es la clase de defecto que más ha costado en este sistema: una regla aplicada
// en N-1 copias. Cuando el fragmento no se puede unificar —cada manejador tiene
// su propia transacción— lo que queda es una detectora que mida la FORMA.
//
// QUÉ MIDE, Y QUÉ NO
//
// Mide que entre `db.transaction(` y el cierre de ese paréntesis no haya una
// llamada que mande una respuesta HTTP. No mide si la transacción está bien
// armada ni si el alcance es el correcto: eso lo miden las pruebas de conducta
// de cada módulo.
//
// POR QUÉ ES UN DEFECTO Y NO UN GUSTO
//
// Tres consecuencias, las tres medidas en `tests/sst-autoevaluacion.test.js`:
//
//  1. El `return` sale del arrow, no del manejador, así que la transacción
//     CONFIRMA lo que haya hecho hasta ahí —normalmente nada— y el resto del
//     manejador sigue corriendo como si todo hubiera salido bien.
//  2. La segunda respuesta revienta, así que el registro del servidor acumula
//     un error por cada intento.
//  3. El usuario recibe el primer código, que describe la guarda y no lo que
//     pasó con su dato.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RUTAS = path.join(__dirname, "..", "routes");

// Las llamadas que MANDAN una respuesta. `alcance(req, res)` entra porque su
// contrato es contestar 403 y devolver null: es una respuesta con otro nombre,
// y fue justamente la que se colaba.
const CONTESTA =
  /\bres\.status\s*\(|\bres\.json\s*\(|\bres\.send\s*\(|\balcance\s*\(\s*req\s*,\s*res\s*\)|\bbad\s*\(\s*res\b|\bok\s*\(\s*res\b/;

// Devuelve las líneas que contestan dentro de un `db.transaction(...)`.
//
// Cuenta paréntesis para saber dónde cierra el bloque. Es tosco y lo digo: un
// paréntesis dentro de una cadena o de un comentario lo descuadra. Por eso la
// prueba de control de abajo existe, y por eso el detector no se usa para
// NEGAR nada: solo para señalar sitios que una persona mira.
function contestaDentroDeTransaccion(texto, archivo = "(texto)") {
  const lineas = texto.split("\n");
  const hallazgos = [];
  let abre = -1, prof = 0;
  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i];
    if (abre < 0 && /db\.transaction\s*\(/.test(l)) { abre = i; prof = 0; }
    if (abre < 0) continue;
    prof += (l.match(/\(/g) || []).length - (l.match(/\)/g) || []).length;
    if (i > abre && CONTESTA.test(l)) {
      hallazgos.push(`${archivo}:${i + 1}  ${l.trim().slice(0, 100)}`);
    }
    if (prof <= 0 && i > abre) abre = -1;
  }
  return hallazgos;
}

// ─── Control: el detector tiene que marcar la forma que ya costó ────────────
//
// Una lista vacía es también lo que devuelve un detector roto, y en este
// repositorio ya hubo dos de esos: uno que daba «0 de 0» porque no resolvía el
// prefijo del servidor, y otro que comparaba el código contra una copia a mano
// del código. Antes de creerle el cero de abajo, se le da de comer el defecto.
test("el detector reconoce la forma exacta que se cerró", () => {
  const defectuoso = `
router.put("/assessments/:id/items", requirePerm(M, "EDITAR"), (req, res) => {
  db.transaction(() => {
    const alc = alcance(req, res);
    if (!alc) return;
    items.forEach(i => ins.run(i));
  })();
  return ok(res, { score });
});`;
  const marcado = contestaDentroDeTransaccion(defectuoso, "defectuoso.js");
  assert.equal(marcado.length, 1,
    `el detector no vio el defecto que ya ocurrió:\n${marcado.join("\n")}`);
  assert.match(marcado[0], /alcance\(req, res\)/);

  // Y el arreglo —la misma función con el alcance arriba— no se marca.
  const correcto = `
router.put("/assessments/:id/items", requirePerm(M, "EDITAR"), (req, res) => {
  const alc = alcance(req, res);
  if (!alc) return;
  db.transaction(() => {
    items.forEach(i => ins.run(i));
  })();
  return ok(res, { score });
});`;
  assert.deepEqual(contestaDentroDeTransaccion(correcto, "correcto.js"), [],
    "el arreglo no puede quedar marcado, o la detectora obliga a deshacerlo");
});

test("hay transacciones que medir, o la detectora no mide nada", () => {
  let conTransaccion = 0;
  for (const f of fs.readdirSync(RUTAS).filter(x => x.endsWith(".js"))) {
    if (/db\.transaction\s*\(/.test(fs.readFileSync(path.join(RUTAS, f), "utf8"))) {
      conTransaccion++;
    }
  }
  assert.ok(conTransaccion >= 5,
    `solo ${conTransaccion} archivos de rutas usan transacciones. Si el número ` +
    `cayó, o el sistema cambió de forma o esta detectora dejó de encontrar los ` +
    `archivos, y en los dos casos hay que mirar antes de confiar en el cero.`);
});

test("ninguna ruta contesta desde dentro de una transacción abierta", () => {
  const todos = [];
  for (const f of fs.readdirSync(RUTAS).filter(x => x.endsWith(".js"))) {
    todos.push(...contestaDentroDeTransaccion(
      fs.readFileSync(path.join(RUTAS, f), "utf8"), f));
  }

  // Trinquete por NOMBRE y no por número: un techo numérico deja entrar una
  // violación nueva gratis el día que se cierra otra. Este sistema ya pagó eso
  // con los endpoints sin pantalla.
  //
  // La lista está VACÍA a propósito. Si algo tiene que entrar, se escribe acá
  // con su motivo, y el motivo queda a la vista de quien lo lea después.
  const PERMITIDOS = [];

  const nuevos = todos.filter(h => !PERMITIDOS.some(p => h.startsWith(p)));
  assert.deepEqual(nuevos, [],
    `alguien contesta una petición desde dentro de una transacción abierta.\n\n` +
    `El \`return\` de esa guarda sale del arrow y NO del manejador: la ` +
    `transacción confirma lo que haya hecho hasta ahí, el manejador sigue ` +
    `corriendo y manda una segunda respuesta que revienta. El usuario ve el ` +
    `primer código y pierde el dato en silencio.\n\n` +
    `Resuelva el alcance y las guardas ARRIBA, antes de abrir la transacción.\n\n` +
    `Sitios:\n  ${nuevos.join("\n  ")}`);
});

test("este archivo no perdió ninguna prueba por el camino", () => {
  // Borrar una prueba de más es silencioso: nada se pone rojo. Ya me pasó en
  // `tests/endpoints-sin-pantalla.test.js`, donde el corte se llevó el
  // trinquete junto con la prueba que yo quería retirar.
  const texto = fs.readFileSync(__filename, "utf8");
  assert.equal((texto.match(/^test\(/gm) || []).length, 4);
});
