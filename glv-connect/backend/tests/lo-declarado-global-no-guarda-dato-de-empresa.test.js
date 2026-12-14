"use strict";
// ─── GOS-380 · DECLARAR UNA TABLA «GLOBAL» ES ABRIRLA A LAS TRES EMPRESAS ────
//
// `GLOBAL_TABLES` no es una lista de comodidad: cada nombre que entra ahí queda
// EXENTO de la detectora de fugas, así que una declaración equivocada no deja
// una tabla mal clasificada —apaga la vigilancia sobre ella—. Esta prueba es el
// contrapeso de esa potestad.
//
// Lo que mide: que ninguna tabla declarada global guarde dinero ni datos de
// persona. Un catálogo de especies o el valor de la UVT no tienen dueño; un
// importe o un correo sí, siempre.
//
// Y por qué existe: en este mismo ciclo mi barrido automático marcó
// `doc_id_sequences` y `glv_code_sequences` como «candidatas a catálogo
// compartido» —pocas filas, ninguna columna de dinero, ninguna de persona— y son
// CONTADORES DE NUMERACIÓN. Declararlas globales habría hecho que dos empresas
// compartieran serie de consecutivos, que es lo contrario de la regla que el
// sistema ya tiene. La señal no alcanzó; hubo que leerlas.
//
// Así que esta prueba NO reemplaza leer cada tabla antes de declararla. Atrapa
// la clase de error que sí se puede atrapar sola, y lo dice.
process.env.DB_PATH = ":memory:";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("../db/database");
const { GLOBAL_TABLES, ORG_SCOPED } = require("../services/tenantScope");

const nombres = () => GLOBAL_TABLES instanceof Set
  ? [...GLOBAL_TABLES] : Object.keys(GLOBAL_TABLES);

const columnas = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);

test("ninguna tabla declarada global guarda importes de dinero", () => {
  const PLATA = /(^|_)(amount|price|cost|total|balance|salary|freight_rate)(_|$)|_minor$/i;
  const malas = [];
  for (const t of nombres()) {
    const hay = columnas(t).filter(c => PLATA.test(c));
    if (hay.length) malas.push(`${t} → ${hay.join(", ")}`);
  }
  assert.deepEqual(malas, [],
    "una tabla global está exenta de la detectora de fugas, así que un importe " +
    "ahí es plata que las tres empresas ven:\n  " + malas.join("\n  "));
});

test("ninguna tabla declarada global guarda datos de una persona", () => {
  const PERSONA = /(^|_)(email|phone|telefono|cedula|nit|tax_id|ip_address|user_agent|contact_name)(_|$)/i;

  // UNA excepción, con su motivo, y la encontró esta misma prueba al escribirla:
  // `organizations.tax_id` es el NIT de LA EMPRESA DEL GRUPO, no de una persona.
  // Esa tabla es la de inquilinos y por definición no se filtra por inquilino
  // —ya estaba declarada global desde antes, con ese motivo escrito—.
  //
  // La excepción va por tabla Y columna, no por tabla: si mañana alguien le
  // agrega un correo de contacto a `organizations`, esta prueba lo marca igual.
  // Eximir la tabla entera sería ensanchar la detectora para que una prueba pase,
  // que es lo que la convierte en un sello de goma.
  const EXENTAS = new Map([["organizations", new Set(["tax_id"])]]);

  const malas = [];
  for (const t of nombres()) {
    const exentas = EXENTAS.get(t) ?? new Set();
    const hay = columnas(t).filter(c => PERSONA.test(c) && !exentas.has(c));
    if (hay.length) malas.push(`${t} → ${hay.join(", ")}`);
  }
  assert.deepEqual(malas, [],
    "datos de contacto en una tabla global quedan a la vista de las tres " +
    "empresas:\n  " + malas.join("\n  "));
});

test("cada tabla global existe de verdad y trae su motivo escrito", () => {
  // Una declaración sobre una tabla que ya no existe es una exención que no
  // caduca sola: queda ahí cubriendo un nombre que mañana puede volver a usarse
  // para otra cosa.
  const reales = new Set(db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
  const fantasmas = nombres().filter(t => !reales.has(t));
  assert.deepEqual(fantasmas, [], `declaradas globales y no existen: ${fantasmas.join(", ")}`);

  if (!(GLOBAL_TABLES instanceof Set)) {
    const sinMotivo = Object.entries(GLOBAL_TABLES)
      .filter(([, motivo]) => !motivo || String(motivo).trim().length < 12)
      .map(([t]) => t);
    assert.deepEqual(sinMotivo, [],
      `declaradas sin decir por qué son las mismas para las tres: ${sinMotivo.join(", ")}`);
  }
});

test("los contadores de numeración NO están declarados globales", () => {
  // El caso concreto que mi barrido marcó mal, fijado por nombre. Si alguien los
  // declara globales, dos empresas comparten serie de consecutivos y los
  // documentos de una se numeran con el contador de la otra.
  for (const t of ["doc_id_sequences", "glv_code_sequences", "cj_sequences",
                   "dsc_sequences", "rt_sequences"]) {
    if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(t)) continue;
    assert.ok(!nombres().includes(t),
      `${t} es un CONTADOR de numeración, no un catálogo: declararlo global hace ` +
      `que dos empresas compartan serie, que es lo contrario de la regla del ` +
      `sistema (DSP-GLV-2026-00001 lleva la empresa adentro a propósito)`);
  }
});

test("y la lista global no se solapa con la de alcance", () => {
  const ambas = nombres().filter(t => ORG_SCOPED.has(t));
  assert.deepEqual(ambas, [],
    `declaradas globales Y con alcance a la vez: ${ambas.join(", ")}`);
});
