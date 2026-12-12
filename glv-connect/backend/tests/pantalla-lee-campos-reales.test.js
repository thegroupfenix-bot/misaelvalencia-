"use strict";
// ─── GOS-96 · LA PANTALLA LEÍA UN CAMPO QUE LA API NO DEVUELVE ──────────────
//
// EL DEFECTO
//
// `DocumentosComerciales.jsx` leía `status` en cuatro sitios. La API nunca
// devuelve ese nombre: la columna se llama `lifecycle_status`. Y no fallaba
// nada, porque en JavaScript un campo que no existe da `undefined`:
//
//   · la columna «Estado» mostraba una etiqueta vacía en todas las filas;
//   · la comparación con "DRAFT" nunca era cierta, así que EL BOTÓN DE EMITIR
//     NO APARECÍA NUNCA: un documento comercial no se podía emitir desde la
//     pantalla;
//   · la comparación con "CANCELLED" era siempre cierta, así que la pantalla
//     ofrecía anular un documento ya anulado.
//
// POR QUÉ ESTO ES UNA PRUEBA Y NO SOLO UNA CORRECCIÓN
//
// Un nombre de campo equivocado es la clase de defecto más barata de cometer y
// la más cara de encontrar: no hay error, no hay excepción, no hay registro. La
// pantalla se comporta como si el dato no aplicara, y eso se parece lo bastante
// a «todavía no hay datos» como para que nadie sospeche.
//
// Así que la prueba no comprueba el campo que arreglé: comprueba que CADA campo
// que esa pantalla lee del documento exista de verdad en la respuesta de la
// API. Si mañana alguien lee `issued_date` en vez de `issued_at`, falla acá.
//
// LO QUE ESTA PRUEBA NO ES, DICHO EN VOZ ALTA
//
// Cubre UNA pantalla. La versión general —toda pantalla contra la respuesta de
// su propia ruta— es lo que de verdad hace falta y es un trabajo aparte: hay
// que resolver qué ruta alimenta cada panel, y varios reciben datos de tres. Lo
// anoté en docs/COLA_DE_TRABAJO.md en lugar de dejar esta prueba a medio
// generalizar, que daría una falsa sensación de cobertura.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-campos";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("pant_admin", "SUPER_ADMIN");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "DocumentosComerciales.jsx");

describe("La pantalla lee campos que la API devuelve", () => {

test("cada campo del documento que la pantalla lee existe en la respuesta", async () => {
  const fuente = fs.readFileSync(PANTALLA, "utf8")
    // Los comentarios se BLANQUEAN y no se borran: este archivo nombra
    // `status` dentro del comentario que explica el defecto, y contarlo como
    // uso real volvería la prueba inútil justo donde está la explicación.
    // (Es la misma lección que ya costó un informe con todas las líneas
    // corridas en las detectoras de alcance.)
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  // Los dos modos en que esta pantalla toma un campo del documento:
  //   · `detalle.<campo>` en el detalle;
  //   · `["<campo>", "Título", ...]` como clave de columna de la lista.
  const leidos = new Set();
  for (const m of fuente.matchAll(/\bdetalle\.([a-z_][a-z0-9_]*)/g)) leidos.add(m[1]);
  for (const m of fuente.matchAll(/\[\s*"([a-z_][a-z0-9_]*)"\s*,\s*"/g)) leidos.add(m[1]);

  // Campos que la pantalla construye o recibe por otra vía, no del documento.
  const PROPIOS = new Set(["id"]);

  assert.ok(leidos.size > 8,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, la expresión ` +
    `dejó de reconocer la forma del archivo y la prueba no está midiendo nada`);

  // Un documento real, con todo lo que la pantalla puede mostrar.
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get();
  assert.ok(sede, "hace falta una sede sembrada para crear el documento de la prueba");
  const cliente = db.prepare("SELECT id FROM clients WHERE active = 1 LIMIT 1").get()
    ?? { id: db.prepare(`INSERT INTO clients (type, name, created_by)
           VALUES ('buyer','Pantalla SA',?)`).run(ADMIN.id).lastInsertRowid };

  const creado = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "PROFORMA", legal_entity_id: sede.id, client_id: cliente.id,
    currency_code: "USD", issue_date: "2026-12-08", incoterm: "FOB",
    project_name: "Proyecto de la prueba",
    project_fields: [{ label: "Alcance", kind: "TEXTO", value: "FOB Cartagena" }],
    lines: [{ description: "Urea granular", quantity: "25", unit: "TM",
              unit_price_minor: 42000 }] }});
  assert.equal(creado.status, 201, JSON.stringify(creado.body));

  // Se mira la respuesta de la LISTA y la del DETALLE: la pantalla usa las dos
  // y no tienen por qué traer lo mismo.
  const lista = await call("GET", "/finance/commercial-documents", { token: ADMIN.token });
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  const fila = (Array.isArray(lista.body) ? lista.body : lista.body.documents)
    .find(d => d.id === creado.body.id);
  assert.ok(fila, "el documento recién creado no apareció en la lista");

  // ─── GOS-112 · UN CAMPO CONDICIONAL TAMBIÉN TIENE QUE EXISTIR ────────────
  //
  // `aviso_total_cero` solo viaja cuando el total ES cero, así que con un solo
  // documento de la prueba el campo no aparecía y la detectora lo marcó como
  // inexistente. Tenía razón a medias: existe, pero solo en un caso.
  //
  // La salida NO es exonerar el campo —eso apagaría la detectora justo para
  // los campos que menos se prueban— sino crear también el documento que lo
  // produce. Un campo condicional que ninguna prueba produce es un campo que
  // nadie ha visto funcionar.
  const cero = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "PROFORMA", legal_entity_id: sede.id, client_id: cliente.id,
    currency_code: "USD", issue_date: "2026-12-08",
    lines: [{ description: "Muestra sin valor comercial", quantity: "1",
              unit: "KG", unit_price_minor: 0 }] }});
  assert.equal(cero.status, 201, JSON.stringify(cero.body));
  assert.ok(cero.body.aviso_total_cero, "el documento de total cero trae su aviso");

  // ─── GOS-310 · LOS CAMPOS ANIDADOS TAMBIÉN EXISTEN ──────────────────────
  //
  // La pantalla empezó a mostrar el membrete del emisor, que viaja como objeto:
  // `membrete: { legal_name, tax_id, address, … }`. La detectora leyó esos
  // nombres en la pantalla, los buscó entre las claves DE PRIMER NIVEL y marcó
  // ocho campos como inexistentes. Existen — un nivel más abajo.
  //
  // POR QUÉ SE ENSANCHA Y POR QUÉ ESTO NO ES AFLOJARLA
  //
  // Un nombre de verdad equivocado sigue sin estar en NINGÚN nivel, así que lo
  // que la detectora protege no cambia. Lo que cambia es que deja de acusar a
  // una forma que es correcta — y una detectora con falsos positivos se
  // desactiva en una semana, que es la peor forma de perderla.
  //
  // Es la misma salida que GOS-112: cuando la detectora tenía razón a medias,
  // no se exoneró el campo, se le enseñó el caso que le faltaba. Y se midió:
  // hay una prueba abajo que pone un nombre anidado FALSO y exige que lo marque.
  //
  // UN SOLO NIVEL, a propósito. Bajar sin límite haría que cualquier nombre
  // que aparezca en cualquier parte de la respuesta valga como válido, y eso sí
  // la volvería un sello de goma.
  function clavesCon1Nivel(obj) {
    const out = [];
    for (const [k, v] of Object.entries(obj || {})) {
      out.push(k);
      if (v && typeof v === "object" && !Array.isArray(v)) out.push(...Object.keys(v));
    }
    return out;
  }
  const disponibles = new Set([...clavesCon1Nivel(fila),
                               ...clavesCon1Nivel(creado.body),
                               ...clavesCon1Nivel(cero.body)]);

  const faltantes = [...leidos].filter(c => !disponibles.has(c) && !PROPIOS.has(c));
  assert.deepEqual(faltantes, [],
    `la pantalla lee campos que la API no devuelve: ${faltantes.join(", ")}.\n` +
    `Un campo mal nombrado no falla en JavaScript: da undefined, y la pantalla ` +
    `se comporta como si el dato no aplicara. Campos disponibles: ` +
    `${[...disponibles].sort().join(", ")}`);
});

test("ensanchar a un nivel no la volvió un sello de goma", async () => {
  // GOS-310 · Se midió que la detectora SIGUE marcando un nombre anidado falso.
  // Sin esto, el ensanche de arriba es una afirmación mía sin prueba — y
  // ensanchar un detector para que una prueba pase es exactamente lo que lo
  // convierte en un sello de goma.
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get().id;
  const cliente = db.prepare("SELECT id FROM clients WHERE active = 1 LIMIT 1").get()
    ?? { id: db.prepare(`INSERT INTO clients (type, name, created_by)
           VALUES ('buyer','Pantalla3 SA',?)`).run(ADMIN.id).lastInsertRowid };
  const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "PROFORMA", legal_entity_id: sede,
    client_id: cliente.id ?? cliente,
    currency_code: "USD", issue_date: "2026-12-08",
    lines: [{ description: "Urea", quantity: "1", unit: "TM", unit_price_minor: 1000 }] }});
  assert.equal(r.status, 201, JSON.stringify(r.body));

  function clavesCon1Nivel(obj) {
    const out = [];
    for (const [k, v] of Object.entries(obj || {})) {
      out.push(k);
      if (v && typeof v === "object" && !Array.isArray(v)) out.push(...Object.keys(v));
    }
    return out;
  }
  const disponibles = new Set(clavesCon1Nivel(r.body));

  // El membrete existe y sus claves se ven un nivel abajo…
  assert.ok(r.body.membrete, "la respuesta ya no trae membrete");
  assert.ok(disponibles.has("billing_authorization"),
    "la resolución de facturación está dentro del membrete y la detectora ya " +
    "no la ve: entonces el ensanche dejó de servir");

  // …y un nombre inventado NO, en ningún nivel.
  for (const falso of ["resolucion_de_facturacion", "razon_social", "nit_emisor"]) {
    assert.ok(!disponibles.has(falso),
      `«${falso}» no existe en la respuesta y la detectora lo daría por bueno: ` +
      `bajar un nivel no puede volver válido cualquier nombre`);
  }

  // Y que el segundo nivel NO baje a un tercero: si lo hiciera, cualquier
  // nombre dentro de cualquier objeto anidado valdría.
  const hondo = Object.values(r.body)
    .filter(v => v && typeof v === "object" && !Array.isArray(v))
    .flatMap(v => Object.values(v))
    .filter(v => v && typeof v === "object" && !Array.isArray(v))
    .flatMap(v => Object.keys(v));
  for (const k of hondo) {
    assert.ok(!disponibles.has(k) || Object.keys(r.body).includes(k),
      `«${k}» está a tres niveles y la detectora lo cuenta como disponible`);
  }
});

test("el estado del documento llega con el nombre que la pantalla usa ahora", async () => {
  // La prueba del caso concreto, además de la de la clase. Si alguien renombra
  // la columna en el servidor, la de arriba también lo detecta, pero esta dice
  // en una línea qué se rompió.
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get().id;
  const cliente = db.prepare("SELECT id FROM clients WHERE active = 1 LIMIT 1").get()
    ?? { id: db.prepare(`INSERT INTO clients (type, name, created_by)
           VALUES ('buyer','Pantalla2 SA',?)`).run(ADMIN.id).lastInsertRowid };
  const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "PROFORMA", legal_entity_id: sede,
    client_id: cliente.id ?? cliente,
    currency_code: "USD", issue_date: "2026-12-08",
    lines: [{ description: "Urea", quantity: "1", unit: "TM", unit_price_minor: 1000 }] }});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.lifecycle_status, "DRAFT");
  assert.equal(r.body.status, undefined,
    "si la API empieza a devolver `status` además, hay dos nombres para lo mismo " +
    "y la pantalla puede quedarse leyendo el que se quede obsoleto");
});

});
