"use strict";
// ─── GOS-112 · NINGUNA VISTA SE QUEDA EN BLANCO ─────────────────────────────
//
// EL DEFECTO, QUE ES EL MISMO DE ANTES POR OTRO CAMINO
//
// `ModuloSinPanel` cerró, en su día, el caso del módulo registrado sin
// pantalla: el menú se genera de los módulos del cargo, así que la entrada
// aparecía y pulsarla dejaba la pantalla en blanco. Ese respaldo solo cubre las
// vistas que NO están en `VISTAS_CON_PANEL`.
//
// El auditor de uso real encontró el otro camino: TRECE vistas que SÍ tienen
// panel —así que el respaldo no aplica— y además están condicionadas a un
// conjunto de roles en el navegador. Cuando el cargo tiene el módulo y el rol
// no está en el conjunto, la vista no pinta NADA: ni el panel, ni una
// explicación.
//
// Para el usuario es idéntico a un sistema roto, y lo reporta como tal.
//
// LO QUE ESTA PRUEBA VIGILA, Y LO QUE NO
//
// Vigila que toda vista con panel y con guarda tenga su rama alterna. NO
// vigila —ni pretende— que las guardas del navegador coincidan con el eje
// aditivo del servidor: son dos ejes y unificarlos es un trabajo aparte,
// anotado en docs/COLA_DE_TRABAJO.md. Esta prueba se queda en lo que es cierto
// hoy: niegue o conceda, la pantalla DICE algo.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const APP = path.join(__dirname, "..", "..", "frontend", "src", "App.jsx");

describe("Ninguna vista se queda en blanco", () => {

const fuente = () => fs.readFileSync(APP, "utf8")
  // Los comentarios se BLANQUEAN y no se borran: este archivo explica el
  // defecto citando la forma `&& guarda &&`, y contarlo como código volvería la
  // prueba inútil justo donde está la explicación. Es la lección que ya
  // costaron las detectoras de alcance.
  .split("\n").map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l)).join("\n");

// Las guardas que el archivo usa para condicionar una vista.
const GUARDAS = ["isDirector", "isAdmin", "hasFinanceAccess", "hasAuditAccess",
                 "hasSupplyAccess", "isGosRole", "GOS_ROLES.has", "DIRECTORS.has",
                 "ADMINS.has"];

// La VENTANA de una vista: desde su `{view === "x"` hasta justo antes del
// siguiente, con un tope de cinco líneas.
//
// El tope solo no alcanza, y lo descubrí con la prueba en rojo: la ventana de
// `sco` —que no tiene guarda— se comía la línea de `spa`, que sí la tiene, y
// la detectora acusaba a `sco` de no explicar nada. Una ventana que se mete en
// el vecino es el mismo defecto que ya me costó dos informes en las
// detectoras de alcance, con otra forma.
function ventanaDeVista(src, index) {
  const siguiente = src.indexOf('{view === "', index + 11);
  const hasta = siguiente === -1 ? src.length : siguiente;
  return src.slice(index, hasta).split("\n").slice(0, 5).join("\n");
}

test("toda vista condicionada por rol tiene rama alterna", () => {
  const src = fuente();
  const culpables = [];

  for (const m of src.matchAll(/\{view === "([a-z0-9-]+)"([^\n]*)/g)) {
    const [, vista] = m;
    // La VENTANA es de cinco líneas y no de una, y es una corrección a mi
    // primera versión: al darle rama alterna a las trece vistas, el ternario
    // quedó en la línea SIGUIENTE —el bloque no cabe en una— y la detectora
    // marcó como vacías diez vistas ya arregladas. Una detectora que solo mira
    // una línea mide el formato, no el comportamiento.
    const resto = ventanaDeVista(src, m.index);
    const guarda = GUARDAS.find(g => resto.includes(g));
    if (!guarda) continue;
    // La rama alterna se reconoce por el ternario: `(guarda ? <Panel/> : <...>)`.
    // Un `&& guarda &&` sin `?` es exactamente la forma que deja la pantalla
    // vacía cuando la guarda es falsa.
    if (!resto.includes("?")) {
      culpables.push(`${vista} (guarda ${guarda})`);
    }
  }

  assert.deepEqual(culpables, [],
    "Estas vistas no pintan NADA cuando su guarda de rol niega: para el " +
    "usuario es idéntico a un sistema roto.\n  " + culpables.join("\n  "));
});

test("la rama alterna explica y no abre nada", () => {
  const src = fuente();
  // Se cuenta y se comprueba con la MISMA ventana que la prueba de arriba, no
  // con una expresión propia: mi primera versión exigía el ternario en la
  // misma línea y contó dos de trece. Dos formas de reconocer lo mismo es
  // cómo una de las dos se queda vieja.
  let conGuarda = 0;
  for (const m of src.matchAll(/\{view === "([a-z0-9-]+)"([^\n]*)/g)) {
    const [, vista] = m;
    const ventana = ventanaDeVista(src, m.index);
    if (!GUARDAS.some(g => ventana.includes(g))) continue;
    conGuarda++;
    // Si alguien «arreglara» una pantalla en blanco pintando el panel en las
    // dos ramas, la prueba de arriba pasaría y el acceso quedaría abierto.
    // Esta exige que la rama alterna sea el componente que EXPLICA.
    assert.match(ventana, /SinAcceso|ModuloSinPanel/,
      `la rama alterna de ${vista} no explica nada`);
  }
  assert.ok(conGuarda >= 13,
    `se esperaban al menos trece vistas con guarda de rol y hay ${conGuarda}: ` +
    `si bajó, la expresión dejó de reconocer la forma del archivo`);
});

test("la detectora reconoce la forma que deja la pantalla en blanco", () => {
  // Una detectora que nunca vio el defecto no sirve: esto comprueba que el
  // patrón casa con la forma exacta que tenía el archivo antes del arreglo.
  const antes = '        {view === "finance"      && hasFinanceAccess && <FinanceView />}';
  const m = /\{view === "([a-z0-9-]+)"([^\n]*)/.exec(antes);
  assert.ok(m);
  assert.ok(GUARDAS.some(g => m[2].includes(g)), "reconoce la guarda");
  assert.ok(!m[2].includes("?"), "y reconoce que no hay rama alterna");
});

test("el componente que explica dice qué pedir, no solo que no se puede", () => {
  // Un «acceso denegado» sin decir qué hace falta obliga al usuario a
  // adivinar, y lo que hace es reportar que el sistema está roto. El valor del
  // mensaje está en la frase que puede repetir a quien administra los accesos.
  const panel = fs.readFileSync(
    path.join(__dirname, "..", "..", "frontend", "src", "components", "ui", "Panel.jsx"),
    "utf8");
  assert.match(panel, /export function SinAcceso/);
  assert.match(panel, /Código del módulo/, "dice el código, que es lo que se cita al pedirlo");
  const src = fuente();
  for (const m of src.matchAll(/<SinAcceso[\s\S]{0,300}?\/>/g)) {
    assert.match(m[0], /pide=/, `un SinAcceso sin «pide» no dice qué solicitar: ${m[0].slice(0, 80)}`);
    assert.match(m[0], /rol=/, "y sin el rol el usuario no sabe con qué entró");
  }
});

});
