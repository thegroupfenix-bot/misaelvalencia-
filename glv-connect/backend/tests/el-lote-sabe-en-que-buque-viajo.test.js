"use strict";
process.env.DB_PATH = ":memory:";

// GOS-521 · Un lote de animales sabe en qué buque viajó.
//
// LA RESPUESTA DEL DUEÑO A LA P77
//
// La pregunta era cuál de las tres tablas de viaje es «el viaje» para animales
// en pie: `vessel_voyages` (fletamento), `logistics_voyages` (línea regular con
// reserva) o los fletamentos de `charter_fixtures`. Contestó:
//
//   «Buque fletado, de pie, con espacio, en buques especializados; vivos,
//    despiertos, comiendo y tomando agua. Eso es importante: son buques
//    especializados.»
//
// Fletado ⇒ `vessel_voyages`. Y la estructura lo confirma sola: esa tabla exige
// `fixture_id` NOT NULL, o sea que un viaje no existe sin su contrato de
// fletamento. Es la tabla del mundo que el dueño describió.
//
// QUÉ FALTABA, MEDIDO
//
// `animal_lots` tenía `operation_id` y NINGÚN enlace al viaje. Con varios
// viajes en una misma operación —lo normal en un embarque grande— no se podía
// saber qué lote fue en qué buque, y por lo tanto tampoco a qué viaje atribuir
// una mortalidad. El comprador paga lo que llega vivo.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. el viaje es OPCIONAL: un lote nace en finca y se embarca después, así
//      que exigirlo al crearlo impediría registrarlo cuando no hay buque;
//   2. pero un viaje INVENTADO no entra: parece trazabilidad y no lo es;
//   3. con buque ganadero no dice nada —una advertencia que sale siempre se
//      aprende a ignorar, y entonces deja de advertir el día que importa—;
//   4. con un buque que NO es ganadero avisa, y el aviso nombra el tipo real;
//   5. y el enlace QUEDA GUARDADO, que es el punto de todo esto.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const ec = require("../services/entityCreate");

const USER = db.prepare("SELECT id FROM users WHERE active=1 LIMIT 1").get().id;
const ESPECIE = db.prepare("SELECT code FROM animal_species LIMIT 1").get().code;
const BASE = { species_code: ESPECIE, head_count: 500, organization_id: 1 };

let n = 0;
function viajeCon(tipoDeBuque) {
  n += 1;
  const v = db.prepare(`INSERT INTO vessels
    (imo_number, vessel_name, vessel_type, flag, status, created_by)
    VALUES (?,?,?,?,?,?)`)
    .run(`90000${n}0`, `Buque ${n}`, tipoDeBuque, "PA", "ACTIVE", USER).lastInsertRowid;
  const f = db.prepare(`INSERT INTO charter_fixtures
    (fixture_number, vessel_id, organization_id) VALUES (?,?,?)`)
    .run(`FIX-${n}`, v, 1).lastInsertRowid;
  return db.prepare(`INSERT INTO vessel_voyages (fixture_id, vessel_id, status)
    VALUES (?,?,?)`).run(f, v, "PENDING").lastInsertRowid;
}

test("el viaje es opcional: un lote nace en finca", () => {
  const r = ec.createLot({ ...BASE }, USER);
  assert.equal(r.ok, true, `exigió viaje donde es opcional: ${JSON.stringify(r)}`);
});

test("un viaje inventado no entra", () => {
  // Un lote atado a un viaje que no existe PARECE trazabilidad. El día que haya
  // que atribuir una mortalidad, no se sabría a cuál buque.
  const r = ec.createLot({ ...BASE, voyage_id: 999999 }, USER);
  assert.equal(r.ok, false);
  assert.equal(r.error, "VIAJE_NO_EXISTE");
  assert.ok(/mortalidad/.test(r.detail),
    "no dice para qué servía el enlace, que es lo que explica por qué se rechaza");
});

test("con buque ganadero no dice nada", () => {
  // La contraprueba del aviso: una advertencia que sale siempre se aprende a
  // ignorar, y entonces deja de advertir el día que importa.
  const r = ec.createLot({ ...BASE, voyage_id: viajeCon("LIVESTOCK_CARRIER") }, USER);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.aviso, undefined,
    "avisa sobre un buque que SÍ es especializado");
});

test("con un buque que no es ganadero, avisa y lo nombra", () => {
  const r = ec.createLot({ ...BASE, voyage_id: viajeCon("BULK_CARRIER") }, USER);

  // AVISA Y NO BLOQUEA, y es deliberado: bloquear impediría registrar un lote
  // cuyo buque todavía no está dado de alta con su tipo, y eso empuja a NO
  // registrarlo, que es peor que registrarlo con un aviso. Queda preguntado al
  // dueño si debe bloquear.
  assert.equal(r.ok, true, "bloqueó en vez de avisar");
  assert.equal(r.aviso?.tipo, "BUQUE_NO_ESPECIALIZADO");
  assert.equal(r.aviso.vessel_type, "BULK_CARRIER",
    "no nombra el tipo real del buque: sin eso el aviso no dice qué revisar");
  assert.ok(/comiendo y tomando agua|de pie/.test(r.aviso.detail),
    "el aviso no dice POR QUÉ hace falta un buque ganadero");
});

test("el enlace queda guardado, que es el punto de todo esto", () => {
  const viaje = viajeCon("LIVESTOCK_CARRIER");
  const r = ec.createLot({ ...BASE, voyage_id: viaje }, USER);
  const l = db.prepare("SELECT voyage_id FROM animal_lots WHERE id = ?").get(r.id);
  assert.equal(l.voyage_id, viaje,
    "el lote no quedó atado a su viaje: sin eso no se sabe qué lote fue en qué " +
    "buque, que es exactamente lo que faltaba");
});
