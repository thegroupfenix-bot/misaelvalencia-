"use strict";
// La base, PROPIA y en memoria, antes de todo require.
process.env.DB_PATH = ":memory:";

// GOS-519 · Un despacho necesita cantidad para salir, y la excepción deja rastro.
//
// LA RESPUESTA DEL DUEÑO A LA P76, literal:
//
//   «El despacho debe agregarse para salir, pero debemos tener contingencias;
//    algo de última hora podrá agregarse si es autorizado y se agrega la
//    autorización soporte.»
//
// Son dos cosas y las dos importan: la cantidad es OBLIGATORIA, y la excepción
// EXISTE pero no es gratis.
//
// LA ASIMETRÍA QUE ESTO CORRIGE
//
// La carga CONTADA ya exigía su número desde GOS-59. La carga por PESO no
// exigía nada. El mismo despacho, medido de otra forma, tenía dos exigencias
// distintas sin que nadie lo hubiera decidido.
//
// POR QUÉ IMPORTA MÁS QUE UN CAMPO VACÍO
//
// Sin cantidad no hay control de merma. El acta compara contra ella, y sin base
// el 5 % del Decreto 1165 no se puede invocar porque se mide contra el
// documento de transporte. GOS-511 hizo que el acta DIJERA que no comparó
// —antes reportaba «sin diferencia», idéntico a un peso que cuadró—. Esto evita
// que se llegue a esa situación.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. sin cantidad no sale, que es la regla;
//   2. un motivo de una palabra no es un motivo: una excepción que no se puede
//      defender seis meses después no es una excepción, es un hueco;
//   3. el motivo NO basta: hace falta la facultad. Si bastara escribir algo,
//      cualquiera se autorizaría a sí mismo;
//   4. con motivo y facultad SÍ sale —la contingencia que el dueño pidió— y
//      queda quién, CUÁL facultad, por qué y cuándo;
//   5. el caso normal —con cantidad— no se toca, y sus columnas de excepción
//      quedan nulas: lo que esto no podía hacer es estorbar al despacho sano;
//   6. y la carga contada sigue exigiendo lo suyo, que es la regla que ya
//      existía y que esto no podía romper.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const ec = require("../services/entityCreate");
const auth = require("../services/authority");

const ORG = db.prepare("SELECT id FROM organizations LIMIT 1").get().id;
const ADMIN = db.prepare(
  "SELECT id FROM users WHERE active=1 AND role='SUPER_ADMIN' LIMIT 1").get().id;
const JEFE = db.prepare(
  "SELECT id FROM users WHERE active=1 AND id<>? LIMIT 1").get(ADMIN).id;

const BASE = {
  carrier_name: "Transportes de prueba", vehicle_plate: "ABC123",
  driver_name: "Conductor de prueba", origin: "Barranquilla",
  destination: "Bogotá", cargo_measure: "PESO", organization_id: ORG,
};

test("sin cantidad planeada, el despacho NO sale", () => {
  const r = ec.createDispatch({ ...BASE }, JEFE);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CANTIDAD_REQUERIDA");
  // El mensaje tiene que decir la salida, no solo el bloqueo: un bloqueo que no
  // dice cómo se levanta se resuelve llamando al administrador.
  assert.ok(/AUTORIZACIÓN/i.test(r.detail), "no dice que hay contingencia");
  assert.ok(/tolerancia de merma/i.test(r.detail),
    "no dice POR QUÉ hace falta la cantidad");
});

test("un motivo de una palabra no es un motivo", () => {
  const r = ec.createDispatch({ ...BASE, sin_cantidad_motivo: "urgente" }, JEFE);
  assert.equal(r.error, "CANTIDAD_REQUERIDA",
    "aceptó una palabra como justificación de la excepción");
});

test("el motivo no basta: hace falta la facultad", () => {
  // Si bastara escribir algo, cualquiera se autorizaría a sí mismo y la
  // excepción no sería una excepción.
  const r = ec.createDispatch(
    { ...BASE, sin_cantidad_motivo: "Carga de última hora del cliente" }, JEFE);
  assert.equal(r.error, "SIN_FACULTAD_PARA_DESPACHAR_SIN_CANTIDAD");
  assert.deepEqual(r.facultades,
    ["COORDINADOR", "JEFE_AREA", "AUTORIZA_EXCEPCION", "DIRECCION"]);
  assert.equal(r.alcance_requerido, "control-tower",
    "el alcance no es el de la torre de control: quien autoriza un despacho de " +
    "patio no es necesariamente quien autoriza un exceso de contrato");
});

test("con motivo Y facultad sale, y queda el rastro completo", () => {
  const g = auth.grantAuthority({
    userId: JEFE, authorityCode: "COORDINADOR", scope: "control-tower",
    limitMinor: 0, limitCurrency: "COP", grantedBy: ADMIN });
  assert.equal(g.ok, true, `no se pudo conceder la facultad: ${JSON.stringify(g)}`);

  const motivo = "Carga de última hora autorizada por el cliente en patio";
  const r = ec.createDispatch({ ...BASE, sin_cantidad_motivo: motivo }, JEFE);
  assert.equal(r.ok, true, `no salió con facultad: ${JSON.stringify(r)}`);

  const d = db.prepare(`SELECT planned_kg, sin_cantidad_por, sin_cantidad_facultad,
    sin_cantidad_motivo, sin_cantidad_en FROM ct_dispatches WHERE id = ?`).get(r.id);

  assert.equal(d.sin_cantidad_por, JEFE, "no guarda QUIÉN autorizó");
  assert.equal(d.sin_cantidad_facultad, "COORDINADOR",
    "no guarda CUÁL facultad valió: la persona puede perderla mañana y el " +
    "despacho tiene que seguir diciendo con cuál salió");
  assert.equal(d.sin_cantidad_motivo, motivo, "no guarda POR QUÉ");
  assert.ok(d.sin_cantidad_en, "no guarda CUÁNDO");
});

test("el despacho normal no se estorba, y sus columnas quedan nulas", () => {
  // Lo que este cambio NO podía hacer es complicar el caso sano, que es el 99 %.
  const r = ec.createDispatch({ ...BASE, planned_kg: 30000 }, JEFE);
  assert.equal(r.ok, true, `el despacho normal dejó de salir: ${JSON.stringify(r)}`);

  const d = db.prepare(`SELECT planned_kg, sin_cantidad_por, sin_cantidad_motivo
    FROM ct_dispatches WHERE id = ?`).get(r.id);
  assert.equal(d.planned_kg, 30000);
  assert.equal(d.sin_cantidad_por, null,
    "marca como excepción un despacho que salió con su cantidad");
  assert.equal(d.sin_cantidad_motivo, null);
});

test("la carga CONTADA sigue exigiendo sus unidades", () => {
  // La regla que ya existía desde GOS-59. Este cambio no podía romperla, y la
  // simetría entre las dos medidas es justamente lo que vino a corregir.
  const r = ec.createDispatch(
    { ...BASE, cargo_measure: "UNIDADES", planned_units: 0 }, JEFE);
  assert.equal(r.error, "UNIDADES_REQUERIDAS");

  const bien = ec.createDispatch(
    { ...BASE, cargo_measure: "UNIDADES", planned_units: 680 }, JEFE);
  assert.equal(bien.ok, true, `la carga contada dejó de salir: ${JSON.stringify(bien)}`);
});
