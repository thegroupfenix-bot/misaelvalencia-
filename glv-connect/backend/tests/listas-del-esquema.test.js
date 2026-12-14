"use strict";
// GOS-245 · La lista de valores válidos se deriva del esquema.
//
// POR QUÉ ESTA PRUEBA NO ES UNA COPIA DEL CÓDIGO
//
// Es la trampa de este tipo de ayudante: una prueba que afirme
// `valoresPermitidos("laytime_events","port_type") === ["LOADING","DISCHARGE"]`
// tiene la lista escrita A MANO otra vez, y entonces mide lo desactualizada que
// está la copia —el mismo defecto que ya pagué en GOS-234—.
//
// Así que lo que se afirma es la RELACIÓN entre el lector y la base: lo que el
// lector devuelve es exactamente lo que la base acepta. Se prueba insertando:
// cada valor que el lector admite entra, y uno que no admite lo rechaza la base.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const { valoresPermitidos, fueraDeLista } = require("../utils/listasDelEsquema");

// Los padres de verdad: la tabla tiene clave externa al viaje, así que un id
// inventado falla por FOREIGN KEY y la prueba acusaría al CHECK de algo que no
// hizo. Mi primera versión lo hizo y el error lo dijo.
function viajeSembrado() {
  const fx = db.prepare(
    // GOS-251 · Con `charter_fixtures` registrada como tabla acotada, una
    // siembra sin empresa produce una fila que ninguna consulta acotada ve: la
    // prueba mediría contra algo invisible. La empresa se toma de la fundadora,
    // que es la que el arranque siembra.
    `INSERT INTO charter_fixtures (fixture_number,created_by,organization_id)
     VALUES (?,?,(SELECT id FROM organizations WHERE code='GLV'))`
  ).run(`FIX-LISTAS-${Math.random().toString(36).slice(2, 8)}`, "prueba_listas");
  const v = db.prepare(
    `INSERT INTO vessels (imo_number,vessel_name,vessel_type,created_by) VALUES (?,?,?,?)`
  ).run(imoUnico(), "M/V Listas",
        "REEFER", "prueba_listas");
  return db.prepare(
    `INSERT INTO vessel_voyages (fixture_id,vessel_id) VALUES (?,?)`
  ).run(fx.lastInsertRowid, v.lastInsertRowid).lastInsertRowid;
}

test("lo que el lector admite es exactamente lo que la base acepta", () => {
  const viajeId = viajeSembrado();
  const validos = valoresPermitidos("laytime_events", "port_type");
  assert.ok(Array.isArray(validos) && validos.length >= 2,
    `el lector no encontró la lista: ${JSON.stringify(validos)}`);

  // Cada valor que el lector da, la base lo acepta.
  for (const v of validos) {
    const r = db.prepare(
      `INSERT INTO laytime_events (voyage_id,port_type,event_type,event_time,created_by)
       VALUES (?,?,?,?,?)`).run(viajeId, v, "PRUEBA", "2026-01-01T00:00:00Z", "prueba_listas");
    assert.ok(r.changes === 1, `la base rechazó "${v}", que el lector da por válido`);
  }

  // Y uno que el lector NO da, la base lo rechaza. Si esto no lanzara, el CHECK
  // no existiría y el lector estaría inventando una lista.
  assert.throws(() => db.prepare(
    `INSERT INTO laytime_events (voyage_id,port_type,event_type,event_time,created_by)
     VALUES (?,?,?,?,?)`).run(viajeId, "LOAD", "PRUEBA", "2026-01-01T00:00:00Z", "prueba_listas"),
    /CHECK/, "la base aceptó un valor fuera de la lista: el CHECK no está aplicando");

  db.prepare("DELETE FROM laytime_events WHERE created_by='prueba_listas'").run();
});

test("una columna sin CHECK devuelve nulo, no una lista vacía", () => {
  // La diferencia decide la conducta: nulo es «acá no hay nada que validar» y
  // una lista vacía sería «no se admite ningún valor». Confundirlas haría que
  // una columna de texto libre rechazara todo.
  assert.equal(valoresPermitidos("vessels", "vessel_name"), null);
  assert.equal(fueraDeLista("vessels", "vessel_name", "M/V Cualquiera"), null,
    "una columna sin CHECK no puede rechazar nada");
});

test("una tabla que no existe no tumba al que pregunta", () => {
  assert.equal(valoresPermitidos("tabla_que_no_existe", "x"), null);
  assert.equal(fueraDeLista("tabla_que_no_existe", "x", "cualquiera"), null);
});

test("el valor ausente no es un valor malo", () => {
  // Si lo fuera, un PATCH que no toca el campo lo estaría exigiendo. Quién es
  // obligatorio lo decide la ruta, que es la que sabe.
  for (const v of [undefined, null, ""]) {
    assert.equal(fueraDeLista("laytime_events", "port_type", v), null,
      `${JSON.stringify(v)} se trató como valor malo`);
  }
});

test("el rechazo nombra el campo y trae la lista", () => {
  // Un 400 que dice solo «valor inválido» cuesta media hora de quien integra.
  const e = fueraDeLista("laytime_events", "port_type", "LOAD");
  assert.ok(e, "no rechazó un valor fuera de la lista");
  assert.equal(e.error, "VALOR_FUERA_DE_LISTA");
  assert.equal(e.field, "port_type");
  assert.deepEqual(e.valid, valoresPermitidos("laytime_events", "port_type"));
});

// ─── El lector de cifras: el espacio en blanco ───────────────────────────────

const cifras = require("../utils/cifras");
const { imoUnico } = require("./helpers/imo.js");

test("un campo con solo espacios no es un cero", () => {
  // Lo encontró una prueba mía de otra cosa: `" "` se guardaba como CERO,
  // porque `Number(" ")` es 0 y la comprobación de vacío era `=== ""`. En una
  // tarifa de demora eso es «no hay demora que cobrar» sobre un reclamo de
  // cientos de miles de dólares; en un peso es una tara de cero kilos.
  for (const v of [" ", "   ", "\t", "\n"]) {
    const r = cifras.leerCifra(v, "tarifa");
    assert.equal(r.ok, true, `${JSON.stringify(v)}: ${JSON.stringify(r)}`);
    assert.equal(r.value, null,
      `${JSON.stringify(v)} se leyó como ${r.value} en vez de «no informado»`);
  }
});

test("un campo obligatorio con solo espacios se rechaza, no se informa en cero", () => {
  const r = cifras.leerCifra(" ", "tara_kg", { requerido: true });
  assert.equal(r.ok, false);
  assert.equal(r.error, "CAMPO_REQUERIDO",
    "un espacio pasaba como cifra válida y dejaba el campo obligatorio en cero");
});

test("el cero de verdad sigue entrando donde se permite", () => {
  // La otra mitad: si el arreglo convirtiera el cero en nulo, una comisión del
  // 0 % informada se leería como «no informada», que es otra cosa.
  const r = cifras.leerCifra(0, "comision_pct", { permitirCero: true });
  assert.equal(r.ok, true);
  assert.equal(r.value, 0);
  const s = cifras.leerCifra("0", "comision_pct", { permitirCero: true });
  assert.equal(s.value, 0, "el cero escrito como texto se perdió");
});

test("el negativo se admite solo donde se pide, y se pide por escrito", () => {
  assert.equal(cifras.leerCifra(-5, "peso_kg").ok, false);
  const m = cifras.leerCifra(-12000, "margen_usd", { permitirNegativo: true });
  assert.equal(m.ok, true);
  assert.equal(m.value, -12000);
});
