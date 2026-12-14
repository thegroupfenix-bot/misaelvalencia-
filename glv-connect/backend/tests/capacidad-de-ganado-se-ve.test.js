"use strict";
// GOS-293 · Las tres cifras de la capacidad de ganado estaban en blanco
//
// CÓMO APARECIÓ
//
// Barriendo los campos que la pantalla LEE y el servidor nunca devuelve. La
// herramienta del barrido tuvo cuatro falsos positivos por huecos míos —claves
// asignadas con `=`, forma abreviada en el objeto devuelto, alias de SQL sin la
// palabra `AS`, y campos que la pantalla ENVÍA en vez de leer— y por eso NO se
// promovió a prueba permanente: un detector con falsos positivos se desactiva
// en una semana. De 41 sospechosos iniciales quedó este, que es real.
//
// EL DEFECTO, MEDIDO
//
// El panel de capacidad de transporte de ganado leía `area_per_head_m2`,
// `head_capacity` y `required_area_m2`. `vehicleCapacity` no devuelve ninguno
// de los tres: devuelve `m2_per_head_min`, `m2_per_head_max`, `capacity_max` y
// `capacity_recommended`.
//
//   30 m², bovino pesado  ->  el servidor calcula 23 cabezas máximo, 18
//                             recomendadas, 1,3–1,6 m² por cabeza
//   la pantalla mostraba  ->  tres casillas VACÍAS, con sus etiquetas puestas
//
// Es la pantalla en blanco en su forma más engañosa: parece que funciona. Y lo
// que esconde es cuántos animales caben en un camión, que es una regla de
// bienestar animal, no un dato de adorno.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1. Que la pantalla lea los nombres que el servicio devuelve de verdad.
// 2. Que muestre LAS DOS capacidades: el máximo y la recomendada son
//    decisiones distintas y quedarse con una esconde la otra.
// 3. Que no vuelva a leer ninguno de los tres nombres inexistentes.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-capacidad-ganado";

require("../db/database");
const ah = require("../services/animalHealth");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
  "components", "ModulePanels.jsx");

test("el servicio calcula la capacidad, y con estos nombres", () => {
  const r = ah.vehicleCapacity({ usableAreaM2: 30, speciesFamily: "BOVINO", weightKg: 450 });
  assert.equal(r.ok, true, JSON.stringify(r));
  // Las cifras existen y no son las que la pantalla leía.
  for (const campo of ["m2_per_head_min", "m2_per_head_max",
                       "capacity_max", "capacity_recommended"]) {
    assert.ok(r[campo] !== undefined, `el servicio dejó de devolver ${campo}`);
  }
  assert.ok(r.capacity_max > r.capacity_recommended,
    "el máximo tiene que ser mayor que lo recomendado, o la banda no significa nada: " +
    JSON.stringify(r));
  // Y los tres nombres que la pantalla leía NO existen: si algún día existieran,
  // esta prueba sobra y hay que decidir cuál es el bueno.
  for (const inventado of ["area_per_head_m2", "head_capacity", "required_area_m2"]) {
    assert.equal(r[inventado], undefined,
      `${inventado} ahora SÍ existe: hay dos nombres para lo mismo, que es peor ` +
      `que uno equivocado`);
  }
});

test("la pantalla lee los nombres de verdad y muestra las dos capacidades", () => {
  const src = fs.readFileSync(PANTALLA, "utf8");
  const i = src.indexOf("Cabezas (máximo)");
  assert.ok(i > 0, "desapareció el bloque de capacidad de la pantalla");
  const bloque = src.slice(Math.max(0, i - 900), i + 500);

  for (const campo of ["res.m2_per_head_min", "res.m2_per_head_max",
                       "res.capacity_max", "res.capacity_recommended"]) {
    assert.ok(bloque.includes(campo),
      `la pantalla dejó de leer ${campo}: esa cifra sale vacía`);
  }

  // Las dos capacidades, no una: el máximo legal y la carga recomendada son
  // decisiones distintas.
  assert.ok(/Cabezas \(máximo\)/.test(bloque) && /Cabezas \(recomendado\)/.test(bloque),
    "la pantalla volvió a mostrar una sola capacidad: " + bloque.slice(0, 200));
});

test("ningún nombre inventado volvió a la pantalla", () => {
  const src = fs.readFileSync(PANTALLA, "utf8");
  const vivos = ["area_per_head_m2", "head_capacity", "required_area_m2"]
    .filter(c => new RegExp(`res\\.${c}\\b`).test(src));
  assert.deepEqual(vivos, [],
    "la pantalla volvió a leer campos que el servicio no devuelve, y saldrían " +
    "como casillas vacías con la etiqueta puesta: " + vivos.join(", "));
});
