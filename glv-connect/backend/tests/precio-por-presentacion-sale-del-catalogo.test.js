"use strict";
// GOS-289 · Los kilos del bulto salen del catálogo, no de la petición
//
// CÓMO APARECIÓ
//
// Barriendo las columnas de configuración que ninguna consulta lee —el patrón
// de GOS-92, donde tres de las cuatro columnas de las reglas de gasto estaban
// puestas y nadie las miraba—. De 211 columnas de dinero y de configuración,
// nueve no aparecen en ningún archivo. Tres son de `agro_presentations`:
// `packaging_cost`, `cost_currency` y `process_loss_pct`.
//
// Y al ir a ver por qué, salió algo peor que una columna sin leer:
// `priceByPresentation` recibía el OBJETO `presentation` y sacaba los kilos de
// ahí. La pantalla manda la fila del catálogo —y su propio comentario nombra el
// riesgo— pero el servidor aceptaba cualquier objeto. Medido:
//
//   kg_per_unit: 1   ->  precio por unidad      3.000
//   kg_per_unit: 50  ->  precio por unidad    150.000
//
// Cincuenta veces, con el mismo precio por tonelada. La garantía vivía en el
// cliente, y una garantía del cliente no es garantía: es el mismo defecto que
// este repositorio ya cerró dos veces —las cifras de un documento salen DEL
// DOCUMENTO—.
//
// LO QUE ESTAS PRUEBAS DEFIENDEN
//
// 1. Que con el id manden los kilos del catálogo, aunque lleguen otros.
// 2. Que la diferencia se DIGA en vez de desaparecer.
// 3. Que un id que no existe se rechace, en vez de calcular sobre nada.
// 4. Que el precio sin respaldo del catálogo quede marcado como tal.
// 5. Que las cifras que el catálogo guarda y el cálculo no aplica se nombren,
//    en vez de omitirse: dónde entran es decisión del dueño.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-presentacion-catalogo";

const db = require("../db/database");
const ag = require("../services/agribusiness");

const ID = db.prepare(`INSERT INTO agro_presentations
    (code, name, kg_per_unit, packaging_cost, cost_currency, process_loss_pct, active)
  VALUES ('SACO50-GOS289', 'Saco de 50 kg', 50, 1200, 'COP', 0.5, 1)`)
  .run().lastInsertRowid;

const INACTIVA = db.prepare(`INSERT INTO agro_presentations
    (code, name, kg_per_unit, active)
  VALUES ('VIEJA-GOS289', 'Presentación retirada', 25, 0)`).run().lastInsertRowid;

test("con el id, mandan los kilos del CATÁLOGO aunque lleguen otros", () => {
  const r = ag.priceByPresentation({
    pricePerTonne: 3000000, presentationId: ID,
    presentation: { name: "Saco", kg_per_unit: 1 } });   // el número inventado

  assert.equal(r.kg_per_unit, 50,
    "se usaron los kilos del cuerpo de la petición: " + JSON.stringify(r));
  assert.equal(r.price_per_unit, 150000,
    "el precio del bulto salió de los kilos equivocados: " + JSON.stringify(r));
  assert.notEqual(r.price_per_unit, 3000,
    "ése es el precio con 1 kg por unidad, cincuenta veces menor");
  assert.equal(r.fuente, "catalogo");
});

test("y la diferencia se DICE, en vez de desaparecer", () => {
  const r = ag.priceByPresentation({
    pricePerTonne: 3000000, presentationId: ID,
    presentation: { name: "Saco", kg_per_unit: 1 } });
  assert.ok(r.aviso, "usó el catálogo y no avisó de que lo enviado era otra cosa");
  assert.match(r.aviso, /1 kg/, "el aviso no nombra lo que se envió: " + r.aviso);
  assert.match(r.aviso, /50/, "el aviso no nombra lo que dice el catálogo: " + r.aviso);

  // Y NO avisa cuando coinciden: un aviso que salta siempre se aprende a
  // ignorar, y entonces el que importa tampoco se mira.
  const igual = ag.priceByPresentation({
    pricePerTonne: 3000000, presentationId: ID,
    presentation: { name: "Saco de 50 kg", kg_per_unit: 50 } });
  assert.equal(igual.aviso, undefined, "avisó sin diferencia: " + igual.aviso);
});

test("un id que no existe o está inactivo se rechaza", () => {
  const no = ag.priceByPresentation({ pricePerTonne: 3000000, presentationId: 999999 });
  assert.equal(no.ok, false, JSON.stringify(no));
  assert.equal(no.error, "PRESENTACION_NO_ENCONTRADA");

  // Una presentación retirada del catálogo tampoco sirve para cotizar: el
  // precio quedaría respaldado por algo que la empresa ya no vende.
  const vieja = ag.priceByPresentation({ pricePerTonne: 3000000, presentationId: INACTIVA });
  assert.equal(vieja.ok, false, JSON.stringify(vieja));
});

test("sin id, el precio queda marcado como NO respaldado por el catálogo", () => {
  // El camino del objeto suelto se conserva, pero se ve que no está verificado.
  const r = ag.priceByPresentation({
    pricePerTonne: 3000000, presentation: { name: "Saco", kg_per_unit: 1 } });
  assert.equal(r.kg_per_unit, 1);
  assert.equal(r.fuente, "peticion",
    "un precio sin respaldo del catálogo no está marcado: " + JSON.stringify(r));
});

test("las cifras que el catálogo guarda y el cálculo no aplica se NOMBRAN", () => {
  // `packaging_cost` y `process_loss_pct` estaban en la tabla y ninguna consulta
  // las leía. Aplicarlas acá sumaría el empaque dos veces —el costeo ya lo
  // recibe aparte—, así que se nombran y se deja la decisión al dueño. Omitirlas
  // en silencio es lo que las volvió invisibles durante todo este tiempo.
  const r = ag.priceByPresentation({ pricePerTonne: 3000000, presentationId: ID });
  assert.ok(r.no_aplicado, "no nombra lo que el catálogo guarda y no se usa");
  assert.equal(r.no_aplicado.packaging_cost, 1200);
  assert.equal(r.no_aplicado.packaging_cost_currency, "COP");
  assert.equal(r.no_aplicado.process_loss_pct, 0.5);
  assert.match(String(r.nota_no_aplicado), /no está|NO están/i);
});
