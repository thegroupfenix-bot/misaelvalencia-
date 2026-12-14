"use strict";
// GOS-290 · El plan de estiba no mete lo que no cabe
//
// CÓMO APARECIÓ
//
// Barriendo las cifras que se leen de un objeto que llega en la petición en vez
// de del catálogo —el patrón de GOS-289—. El barrido marcó
// `profile.max_weight_kg` en el planificador de estiba. El perfil sí sale del
// catálogo, así que ESO era un falso positivo. Pero al leer la función apareció
// algo peor.
//
// LOS DOS DEFECTOS, REPRODUCIDOS POR LA RUTA REAL
//
// `fitNewLayer` no comprobaba NADA: abría una capa y devolvía una ubicación,
// pasara lo que pasara. Con un 40HC de 12,03 × 2,35 × 2,69 m y 26.460 kg:
//
//   pieza de 15 m de largo  ->  ubicada en el contenedor 1, en x = 0
//   pieza de 30.000 kg      ->  ubicada en el contenedor 2
//
// Y el plan respondía `equipment_count: 2` con las dos ubicadas: decía «cabe en
// dos contenedores» cuando ninguna de las dos cabe en uno.
//
// Y `tryFitLayer` decía `||`: la pieza «cabía» si entraba a lo largo **O** a lo
// ancho. Que el largo alcance no mete una pieza de 2,4 m de ancho en 2,35.
//
// POR QUÉ NO ES UN NÚMERO DE PANTALLA
//
// Es el plan de estiba y la cotización. Una pieza más larga que el contenedor
// no entra, y una por encima del peso máximo la rechaza el terminal: se
// descubre en el puerto, con el barco esperando.
//
// LO QUE SE DEFIENDE
//
// 1. Que una pieza más larga que el equipo no se ubique.
// 2. Que una por encima del peso máximo tampoco.
// 3. Que no se cuente un equipo que no transporta nada.
// 4. Que las piezas que no caben se NOMBREN con el motivo.
// 5. Que la carga que SÍ cabe se siga ubicando — sin esto, bastaría con negarlo
//    todo para pasar las cuatro de arriba.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-estiba-gos290";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const U = H.seed("gos290_carga", "SUPER_ADMIN");
const TIPO = db.prepare("SELECT id FROM cargo_types LIMIT 1").get()?.id ?? null;

// El perfil que usa el planificador, leído del catálogo y no de memoria.
const P40HC = db.prepare(
  "SELECT * FROM cargo_equipment_profiles WHERE code = '40HC'").get();

let n = 0;
async function plan(lineas) {
  n += 1;
  const c = await call("POST", "/cargo-intelligence/calculations", {
    token: U.token,
    body: { reference: `CI-290-${n}-${Date.now()}`, mode: "container", lines: lineas } });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const r = await call("POST", `/cargo-intelligence/calculations/${c.body.id}/compute`,
    { token: U.token, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

const pieza = (extra) => ({ cargo_type_id: TIPO, description: "Pieza", quantity: 1,
  length_m: 2, width_m: 2, height_m: 2, weight_kg: 1000, ...extra });

describe("El plan de estiba no mete lo que no cabe", () => {

test("preparación: el 40HC del catálogo tiene medidas y tope", () => {
  assert.ok(P40HC, "no está el 40HC en el catálogo: esta prueba no mide nada");
  assert.ok(P40HC.int_length_m > 0 && P40HC.max_weight_kg > 0, JSON.stringify(P40HC));
});

test("una pieza MÁS LARGA que el equipo no se ubica, y se dice por qué", async () => {
  const largo = Number(P40HC.int_length_m) + 3;
  const r = await plan([pieza({ description: "Pieza larga", length_m: largo })]);

  assert.equal(r.equipment_count, 0,
    "contó un equipo para una pieza que no cabe: " + JSON.stringify(r));
  assert.equal(r.placements.length, 0, JSON.stringify(r.placements));
  assert.equal(r.sin_ubicar.length, 1, JSON.stringify(r.sin_ubicar));
  assert.match(r.sin_ubicar[0].motivo, new RegExp(String(largo)),
    "el motivo no nombra la medida: " + r.sin_ubicar[0].motivo);
  assert.ok(r.aviso, "no avisó de que la pieza quedó fuera del plan");
});

test("una pieza POR ENCIMA DEL PESO MÁXIMO tampoco", async () => {
  const peso = Number(P40HC.max_weight_kg) + 1000;
  const r = await plan([pieza({ description: "Pieza pesada", weight_kg: peso })]);

  assert.equal(r.equipment_count, 0,
    "el terminal rechaza ese contenedor y el plan lo contaba: " + JSON.stringify(r));
  assert.equal(r.sin_ubicar.length, 1);
  assert.match(r.sin_ubicar[0].motivo, /pesa/);
  assert.match(r.sin_ubicar[0].motivo, new RegExp(String(P40HC.max_weight_kg)),
    "el motivo no nombra el tope del equipo: " + r.sin_ubicar[0].motivo);
});

test("la carga que SÍ cabe se sigue ubicando", async () => {
  // La otra mitad, y es la que importa: negarlo todo pasaría las dos pruebas de
  // arriba y rompería el módulo entero.
  const r = await plan([pieza({ description: "Caja normal", quantity: 4,
    length_m: 1.2, width_m: 0.8, height_m: 1, weight_kg: 500 })]);

  assert.equal(r.sin_ubicar.length, 0, JSON.stringify(r.sin_ubicar));
  assert.ok(r.equipment_count >= 1, "no ubicó carga que sí cabe: " + JSON.stringify(r));
  assert.equal(r.placements.length, 4, JSON.stringify(r.placements));
  assert.equal(r.aviso, undefined, "avisó sin nada que avisar: " + r.aviso);
});

test("una pieza que no cabe EN NINGUNA orientación no se ubica", async () => {
  // MI PRIMERA VERSIÓN DE ESTA PRUEBA ESTABA MAL, Y LO DEJO ESCRITO.
  //
  // Puse una pieza de 1 m de largo y 2,85 de ancho esperando que no cupiera, y
  // el plan la ubicó GIRADA. Y tiene razón: de lado mide 2,85 × 1, y eso entra
  // en 12,03 × 2,35. El error era mi premisa, no el código — el giro es lo que
  // hace cualquier estibador y el campo `rotated` de la ubicación ya lo preveía.
  //
  // La prueba correcta es una pieza que no quepa en NINGUNA de las dos
  // orientaciones: más ancha que el contenedor por los dos lados.
  const lado = Number(P40HC.int_width_m) + 0.5;
  const r = await plan([pieza({ description: "Pieza cuadrada grande",
    length_m: lado, width_m: lado })]);
  assert.equal(r.equipment_count, 0, JSON.stringify(r));
  assert.equal(r.sin_ubicar.length, 1, JSON.stringify(r.sin_ubicar));
  assert.match(r.sin_ubicar[0].motivo, /ni girada/,
    "el motivo no dice que tampoco cabe girada: " + r.sin_ubicar[0].motivo);
});

test("y una que SÍ cabe girada se ubica girada", async () => {
  // La otra mitad del giro: si el planificador dejara de girar, una pieza ancha
  // y corta quedaría fuera del plan sin motivo.
  const r = await plan([pieza({ description: "Pieza ancha y corta",
    length_m: 1, width_m: Number(P40HC.int_width_m) + 0.5 })]);
  assert.equal(r.sin_ubicar.length, 0, JSON.stringify(r.sin_ubicar));
  assert.equal(r.placements.length, 1, JSON.stringify(r.placements));
  assert.equal(r.placements[0].rotated, 1,
    "la ubicó sin marcar que va girada: quien estiba necesita saberlo. " +
    JSON.stringify(r.placements[0]));
});

test("en un equipo YA ABIERTO, caber a lo largo no basta", async () => {
  // ESTA PRUEBA EXISTE PORQUE UN SABOTAJE NO MORDIÓ.
  //
  // Arreglé el `||` de `tryFitLayer` por `&&`, lo saboteé devolviendo el `||` y
  // las pruebas siguieron verdes: ninguna pasaba por esa rama con una pieza que
  // entrara en UNA dimensión y no en la otra. Un arreglo sin medir es una
  // afirmación, no un arreglo.
  //
  // El caso que lo distingue: una caja pequeña abre el contenedor, y después
  // llega una pieza corta pero más ancha que el contenedor por los dos lados.
  // Con `||`, que el largo alcance bastaba y la pieza entraba.
  // Y UN SEGUNDO INTENTO QUE TAMPOCO MORDIÓ, por el mismo motivo de fondo: las
  // piezas se ordenan por VOLUMEN descendente, así que la ancha se procesaba
  // primero, cuando todavía no hay ningún equipo abierto, y la rechazaba
  // `fitNewLayer` sin pasar nunca por la rama que yo quería medir.
  //
  // Para entrar por `tryFitLayer`, la pieza ancha tiene que tener MENOS volumen
  // que la que abre el equipo: 2,85 × 2,85 × 0,3 son 2,4 m³ contra los 8 m³ del
  // bulto de 2 × 2 × 2.
  const lado = Number(P40HC.int_width_m) + 0.5;
  const r = await plan([
    pieza({ description: "Bulto que abre el equipo", length_m: 2, width_m: 2,
            height_m: 2, weight_kg: 300 }),
    pieza({ description: "Plancha corta y demasiado ancha", length_m: lado,
            width_m: lado, height_m: 0.3, weight_kg: 300 }),
  ]);

  assert.equal(r.sin_ubicar.length, 1,
    "la pieza demasiado ancha se ubicó en el equipo abierto: con `||` bastaba " +
    "con que el largo alcanzara. " + JSON.stringify(r));
  assert.equal(r.placements.length, 1,
    "se ubicó más de la pieza que cabe: " + JSON.stringify(r.placements));
  assert.equal(r.equipment_count, 1, JSON.stringify(r));
});

test("la pantalla muestra lo que no cabe, no solo el servidor", () => {
  // De forma: el suite no ejecuta React. Lo que se mide es que la respuesta del
  // cálculo SE GUARDE —antes se descartaba— y que las piezas se pinten.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "src",
    "components", "CargoIntelligence.jsx"), "utf8");
  assert.ok(/const plan = await api\.computeCargoCalculation/.test(src),
    "la pantalla volvió a descartar la respuesta del cálculo: el aviso no llega");
  assert.ok(/setSinUbicar\(plan\?\.sin_ubicar \|\| \[\]\)/.test(src),
    "la pantalla no guarda las piezas sin ubicar");
  assert.ok(/sinUbicar\.map\(/.test(src),
    "las piezas sin ubicar se guardan y no se pintan: siguen invisibles");
});

});
