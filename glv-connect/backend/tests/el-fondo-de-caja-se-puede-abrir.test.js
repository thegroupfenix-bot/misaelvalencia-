"use strict";
// GOS-315 · La caja menor era inusable: no había forma de abrir un fondo.
//
// DE DÓNDE SALIÓ
//
// Los cinco hallazgos anteriores salieron de mirar un aviso a la vez. En vez de
// seguir uno por uno, medí **la clase entera**: toda escritura del servidor que
// ninguna pantalla llama CON MÉTODO DE ESCRITURA.
//
// Esa precisión importa. Mi primer barrido buscaba el camino de la ruta en el
// frontend sin mirar el método, y por eso `POST /agro/costings` quedó invisible:
// el panel llama ese mismo camino, pero con GET para listar. **Una escritura
// cuya ruta coincide con una lectura queda escondida.** Corregido el barrido,
// aparecieron catorce candidatas.
//
// LO QUE EL BARRIDO ACIERTA Y LO QUE NO, dicho antes de los hallazgos
//
// Da falsos positivos cuando la pantalla arma la ruta en una variable —el
// manejador de caja menor hace `apiFetch(path, …)` y el literal está lejos—, así
// que verifiqué las catorce a mano. Dos son correctas por diseño: las entradas
// del formulario web (`/quotes/intake`, `/suppliers/intake`) las llama el sitio
// público, no la aplicación.
//
// EL HALLAZGO, Y ES EL MÁS GRAVE DE LA TANDA
//
// `POST /cash-documents/funds` —abrir un fondo de caja menor— no lo llama
// ninguna pantalla. Y medido hoy:
//
//   fondos de caja menor: 0
//
// **Cero fondos, y no se puede crear uno.** Todo gasto de caja menor se descarga
// contra un fondo; sin fondo no hay de dónde sacar plata. O sea que el módulo
// completo —cargar el gasto, presentarlo, autorizarlo, pagarlo, los soportes,
// las reglas de gasto, el informe a RH que arreglé el ciclo pasado— está
// construido sobre algo que nadie puede crear desde la aplicación.
//
// No es «falta una pantalla»: es que el módulo entero no arranca.
//
// LO QUE LA PANTALLA TIENE QUE SABER
//
//   · `fund_code` y `name` son obligatorios;
//   · el monto pasa por el lector de cifras, que rechaza lo ambiguo;
//   · un código repetido devuelve FONDO_YA_EXISTE, y eso hay que decirlo con
//     palabras y no como un código.
//
// Y la moneda: un fondo NO puede mezclar monedas —eso ya está medido en otra
// prueba—, así que la pantalla la pide al abrirlo, que es el único momento en
// que se puede elegir.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-abrir-fondo";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "CashDocumentsPanel.jsx");
const SERVICIO = path.join(__dirname, "..", "services", "cashDocuments.js");

function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

// El bloque del formulario, no el archivo entero: en GOS-314 tres pruebas mías
// pasaron ANTES de escribir el formulario porque buscaban palabras sueltas en un
// archivo de mil líneas. La función falla si el componente no existe, en vez de
// dar las pruebas por buenas.
function bloqueDelFormulario() {
  const todo = sinComentarios(PANTALLA);
  const i = todo.indexOf("function AbrirFondo");
  assert.ok(i >= 0,
    "no existe el componente que abre un fondo: ninguna de estas pruebas " +
    "estaría midiendo nada");
  const resto = todo.slice(i + 1);
  const j = resto.search(/\nfunction |\nexport /);
  return todo.slice(i, j > 0 ? i + 1 + j : undefined);
}

test("hoy no hay ningún fondo abierto, que es lo que vuelve esto urgente", () => {
  // Se mide contra el sistema tal como está. Si mañana hay fondos, el mensaje
  // lo dirá en vez de seguir afirmando un caso que dejó de existir.
  const db = require("../db/database");
  const n = db.prepare("SELECT COUNT(*) c FROM cj_funds").get().c;
  assert.equal(n, 0,
    `ya hay ${n} fondo(s): entonces la urgencia de esta prueba cambió y conviene ` +
    `revisar si el texto que la explica sigue siendo cierto`);
});

test("la aplicación puede ABRIR un fondo de caja menor", () => {
  const bloque = bloqueDelFormulario();
  assert.match(bloque, /apiFetch\(\s*["'`]\/cash-documents\/funds["'`]/,
    "ninguna pantalla abre un fondo: todo gasto de caja menor se descarga " +
    "contra un fondo, así que el módulo entero está construido sobre algo que " +
    "nadie puede crear desde la aplicación");
  assert.match(bloque, /method:\s*"POST"/,
    "la pantalla nombra la ruta del fondo y no la llama como escritura");
});

test("pide el código, el nombre y la moneda, que son lo que el servicio exige", () => {
  const servicio = sinComentarios(SERVICIO);
  assert.match(servicio, /CODIGO_Y_NOMBRE_REQUERIDOS/,
    "el servicio dejó de exigir código y nombre: esta prueba mediría otra cosa");

  // SE EXIGE QUE EL CAMPO VIAJE EN LA PETICIÓN, no que el nombre aparezca en el
  // bloque. El nombre queda en el estado inicial, en la casilla y en su
  // `onChange`, así que borrarlo del cuerpo enviado dejaba la prueba verde: lo
  // comprobé saboteando, y es la sexta vez en esta sesión que mido el nombre en
  // vez del efecto.
  //
  // Tener la casilla y no mandar el dato es PEOR que no tenerla: pide algo,
  // lo muestra escrito, y lo tira.
  const bloque = bloqueDelFormulario();
  const cuerpo = bloque.slice(bloque.indexOf("body: {"),
                              bloque.indexOf("} });") + 1);
  assert.ok(cuerpo.length > 40,
    "no se pudo leer el cuerpo de la petición: esta prueba no mide nada");
  for (const [campo, porque] of [
    ["fund_code", "sin código el servicio lo rechaza"],
    ["name", "sin nombre el servicio lo rechaza"],
    ["currency", "un fondo no puede mezclar monedas, y abrirlo es el único " +
                 "momento en que se elige la suya"],
    ["assigned_amount", "un fondo sin monto asignado no tiene de dónde gastar"],
  ]) {
    assert.match(cuerpo, new RegExp(`${campo}:`),
      `el formulario no manda «${campo}» en la petición: ${porque}`);
  }
});

test("el botón no se habilita sin lo obligatorio", () => {
  // Ofrecer un botón que el servidor va a rechazar enseña que los botones
  // mienten. Se exige que el `disabled` dependa de los dos campos, no que
  // exista un `disabled` cualquiera.
  const bloque = bloqueDelFormulario();
  const deshabilitado = bloque.match(/disabled=\{([^}]*)\}/g) || [];
  const gobierna = deshabilitado.filter(d => /fund_?[Cc]ode|codigo/.test(d)
                                          && /name|nombre/.test(d));
  assert.ok(gobierna.length > 0,
    "el botón de abrir no depende del código y del nombre: ofrecería mandar " +
    `algo que el servidor rechaza. Encontrado: ${deshabilitado.join(" | ")}`);
});

test("el código repetido se explica con palabras, no con un código", () => {
  const servicio = sinComentarios(SERVICIO);
  assert.match(servicio, /FONDO_YA_EXISTE/,
    "el servicio dejó de distinguir el código repetido");

  const bloque = bloqueDelFormulario();
  assert.match(bloque, /FONDO_YA_EXISTE/,
    "la pantalla no traduce el código repetido: quien lo vea leería una " +
    "constante en mayúsculas y no sabría que solo tiene que cambiar el código");
});
