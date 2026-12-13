"use strict";
// GOS-326 · El precio se armaba contra el mínimo del tipo equivocado.
//
// DE DÓNDE SALIÓ
//
// Tercera de las diez lecturas sin pantalla: `GET /:code/evaluar-margen`.
// Contesta, mientras se compone el precio, si el margen alcanza el mínimo del
// TIPO DE OPERACIÓN — y distingue TRES estados, no dos:
//
//   no alcanza el mínimo · lo alcanza · está dentro del objetivo
//
// El servicio lo dice con sus palabras: «alcanzar es no perder, estar en el
// objetivo es el negocio que se quería». Y da los PUNTOS EXACTOS que faltan.
//
// Ninguna pantalla la consulta.
//
// PERO AL MEDIRLO APARECIÓ ALGO PEOR, Y ES LO QUE ESTE CICLO ARREGLA
//
// El formulario que crea precios **no puede elegir el tipo de operación**. El
// servidor toma `operation_terms_code` del cuerpo y, si no viene, usa
// `VENTA_PRODUCTO`. El formulario no lo manda nunca.
//
// Y los cuatro tipos activos tienen mínimos DISTINTOS:
//
//   ARMADO_DESCARGUE   12 %
//   ARMADO_TRANSPORTE   8 %
//   COMPRA              0 %
//   VENTA_PRODUCTO     12 %   (objetivo 12 a 15 %)
//
// O sea que un precio de armado de transporte —mínimo 8 %— se arma contra el
// mínimo del 12 %, y el precio mínimo autorizado sale MÁS ALTO de lo que la
// regla manda: bloquea un precio que era aceptable. Y una compra, con mínimo
// cero, queda sujeta al 12 % sin que nadie lo haya decidido.
//
// Tres de los cuatro tipos quedan con la regla equivocada, en silencio.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1 · Que el formulario pida el tipo, y que la lista venga del servidor.
// 2 · Que el tipo elegido VIAJE en la petición: tenerlo en pantalla y no
//     mandarlo deja el defecto intacto con una casilla encima.
// 3 · Que el margen se evalúe contra ESE tipo mientras se compone.
// 4 · Que los tres estados se distingan, porque alcanzar el mínimo y estar en el
//     objetivo no son lo mismo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-margen-cotizar";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "CommercialWorkspace.jsx");
const RUTA = path.join(__dirname, "..", "routes", "commercial.js");
const SERVICIO = path.join(__dirname, "..", "services", "operationTerms.js");

function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

// El bloque del formulario de precios, no el archivo: `CommercialWorkspace.jsx`
// pasa de las mil líneas y tiene varios componentes. En GOS-325 dos pruebas mías
// tomaron la coincidencia equivocada en un archivo así, dos veces seguidas.
function bloqueDelFormulario() {
  const todo = sinComentarios(PANTALLA);
  const i = todo.indexOf("target_margin");
  assert.ok(i > 0,
    "no se encontró el formulario de precios: esta prueba no mide nada");
  const inicio = todo.lastIndexOf("function ", i);
  const resto = todo.slice(i);
  const fin = resto.search(/\nfunction |\nexport /);
  return todo.slice(inicio, fin > 0 ? i + fin : undefined);
}

test("los cuatro tipos tienen mínimos distintos, que es lo que vuelve esto un defecto", () => {
  // Si todos tuvieran el mismo mínimo, no mandar el tipo sería inofensivo. No lo
  // es: se mide contra la base, no contra una hipótesis.
  const db = require("../db/database");
  const tipos = db.prepare(`SELECT code, margin_min_pct FROM operation_terms
    WHERE active = 1`).all();
  assert.ok(tipos.length >= 2, "hace falta más de un tipo para que esto importe");
  const minimos = new Set(tipos.map(t => Number(t.margin_min_pct)));
  assert.ok(minimos.size >= 2,
    `todos los tipos tienen el mismo mínimo (${[...minimos]}): entonces no ` +
    `mandar el tipo sería inofensivo y esta prueba mediría otra cosa`);
});

test("el servidor usa el tipo del cuerpo, y cae a uno por omisión si no viene", () => {
  // Es la mitad que hace el defecto invisible: no falla, aplica otro mínimo.
  const ruta = sinComentarios(RUTA);
  assert.match(ruta, /operation_terms_code\s*\|\|\s*"VENTA_PRODUCTO"/,
    "cambió la forma en que el servidor resuelve el tipo: esta prueba mediría " +
    "otra cosa");
});

test("el servicio distingue los TRES estados del margen", () => {
  const servicio = sinComentarios(SERVICIO);
  for (const c of ["alcanza", "en_objetivo", "faltante"]) {
    assert.ok(servicio.includes(c),
      `el servicio dejó de distinguir «${c}»: alcanzar el mínimo y estar en el ` +
      `objetivo no son lo mismo`);
  }
});

test("el formulario pide el tipo de operación, con la lista del servidor", () => {
  const b = bloqueDelFormulario();
  assert.match(b, /operation_terms_code/,
    "el formulario no pide el tipo de operación: el servidor cae a " +
    "VENTA_PRODUCTO y tres de los cuatro tipos quedan con el mínimo equivocado");
  // LA PROPIEDAD CRUZA DOS ARCHIVOS, y hay que afirmarla así.
  //
  // Este componente llama al servidor por el ayudante `api`, como todo el
  // archivo; escribir la ruta cruda acá rompería esa convención. Mi primera
  // versión exigía el texto «operation-terms» DENTRO del formulario y acusó
  // código correcto — sexta vez en seis ciclos que afirmo una forma en vez de la
  // propiedad.
  //
  // Lo que importa: que el formulario pida la lista por un ayudante, Y que ese
  // ayudante apunte de verdad a la ruta del servidor. Las dos mitades, porque un
  // ayudante que apunte a otro lado dejaría el formulario pidiendo cualquier cosa.
  assert.match(b, /api\.listOperationTerms\(/,
    "el formulario no pide la lista de tipos al servidor");
  const apijs = sinComentarios(path.join(__dirname, "..", "..", "frontend",
                                         "src", "api.js"));
  assert.match(apijs, /listOperationTerms[\s\S]{0,120}["'`]\/operation-terms["'`]/,
    "el ayudante `listOperationTerms` no apunta a la ruta de tipos de operación");
});

test("el tipo elegido VIAJA en la petición", () => {
  // Tenerlo en pantalla y no mandarlo deja el defecto intacto con una casilla
  // encima. Es el mismo error que ya medí dos veces en caja menor y en el costeo.
  // SE EXIGE EN EL CUERPO DE LA PETICIÓN. El nombre aparece también en el
  // estado inicial, en el selector y en el `delete` que lo quita si viene vacío,
  // así que una prueba que solo lo busque sigue verde aunque el tipo no viaje.
  const b = bloqueDelFormulario();
  const cuerpo = b.slice(b.indexOf("const body = { ...f }"), b.indexOf("createCommercialMatrix"));
  assert.ok(cuerpo.length > 20,
    "no se pudo leer el armado del cuerpo: esta prueba no mide nada");
  // El cuerpo se arma con `{ ...f }`, así que el tipo viaja si está en `f`. Lo
  // que se exige es que el estado lo declare Y que el `delete` solo lo quite
  // cuando está vacío —borrarlo siempre dejaría el defecto con una casilla
  // encima—.
  assert.match(b, /useState\(\{\s*operation_terms_code:/,
    "el estado del formulario no declara el tipo, así que `{ ...f }` no lo " +
    "manda y el servidor sigue cayendo al tipo por omisión");
  assert.match(cuerpo, /if\s*\(!body\.operation_terms_code\)\s*delete/,
    "el tipo se borra del cuerpo sin condición, o no se limpia cuando está " +
    "vacío: en el primer caso nunca viaja, en el segundo viaja una cadena vacía");
});

test("el margen se evalúa contra ese tipo mientras se compone", () => {
  const b = bloqueDelFormulario();
  assert.match(b, /api\.evaluarMargen\(/,
    "el formulario no evalúa el margen: quien compone el precio se entera " +
    "cuando el servidor lo rechaza");
  // Que use EL TIPO ELEGIDO, no uno fijo: evaluar contra otro tipo sería peor
  // que no evaluar, porque daría una respuesta con autoridad y equivocada.
  assert.match(b, /api\.evaluarMargen\(\s*f\.operation_terms_code/,
    "la evaluación no usa el tipo elegido en el formulario");
  // Y que el ayudante llegue a la ruta correcta.
  const apijs = sinComentarios(path.join(__dirname, "..", "..", "frontend",
                                         "src", "api.js"));
  assert.match(apijs, /evaluarMargen[\s\S]{0,200}evaluar-margen/,
    "el ayudante `evaluarMargen` no apunta a la ruta que evalúa el margen");
});

test("los tres estados se muestran distinto", () => {
  // Dos estados —pasa o no pasa— perderían la diferencia entre «no pierdo» y «es
  // el negocio que quería». El servicio la calcula; la pantalla tiene que
  // mostrarla.
  // SE EXIGE LA RAMA QUE LO PINTA, no el nombre: `en_objetivo` aparece también
  // en el cálculo del color del borde, así que apagar la rama del texto dejaba la
  // prueba verde. Séptima vez en siete ciclos, y la séptima la encontró un
  // sabotaje.
  const b = bloqueDelFormulario();
  assert.match(b, /evaluacion\.en_objetivo\s*\?\s*\(/,
    "la pantalla no PINTA el caso «dentro del objetivo»: el campo puede estar " +
    "leído para el color y el texto decir otra cosa");
  assert.match(b, /Dentro del objetivo/,
    "no hay texto propio para el estado «dentro del objetivo»");
  assert.match(b, /Alcanza el mínimo, pero no el objetivo/,
    "no hay texto propio para el estado intermedio: sin él, alcanzar el mínimo " +
    "y estar en el objetivo se leen igual");
  assert.match(b, /faltante/,
    "la pantalla no dice cuántos puntos faltan: «no alcanza» sin la cifra " +
    "obliga a tantear");
});
