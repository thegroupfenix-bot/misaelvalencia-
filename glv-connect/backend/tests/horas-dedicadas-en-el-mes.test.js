"use strict";
// GOS-365 · Las horas dedicadas, contadas por MES y no por registro.
//
// DOS HUECOS EN EL MISMO AVISO, LOS DOS SILENCIOSOS
//
// 1 · CUANDO FALTABAN LAS HORAS-MES NO AVISABA NADA. La condición era
//     `horasMes && h > horasMes`: con el dato ausente la comprobación no
//     ocurría, y nadie se enteraba de que no había ocurrido.
//
//     Y no es hipotético. Medido: `HORAS_MES` de COLOMBIA solo está cargada
//     desde el 2026-07-15 —el escalón de la reforma laboral—, mientras Brasil y
//     Estados Unidos la tienen desde enero. Para todo el primer semestre
//     colombiano este aviso estaba muerto.
//
//     `costoDeOperacion` ya lo resolvía bien treinta líneas más arriba: dice «no
//     hay horas-mes cargadas para este país en esa fecha». La misma pregunta
//     estaba contestada con honestidad en una función y en silencio en la otra.
//
// 2 · COMPARABA UN REGISTRO, NO LA SUMA. Medido: 200 horas en una operación y
//     200 en otra del mismo mes se aceptaban sin un aviso, con 400 horas en un
//     mes de 210. La persona cuesta casi el doble repartida entre operaciones, y
//     cada operación por separado parece razonable. Ése es el punto: el defecto
//     no se ve mirando una operación, que es como se mira.
//
// AVISA Y NO BLOQUEA, con el criterio del resto del archivo: existen los meses
// con horas extras y el trabajo repartido entre operaciones, así que bloquear
// impediría registrar algo correcto. Lo que no puede es callarse.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-horas-mes";

const H = require("./helpers/func-harness");
const pr = require("../services/payroll");

const u = H.seed("gos365_cfo", "CFO");
const cargo = H.db.prepare("SELECT id FROM positions WHERE active = 1 LIMIT 1").get();

function nuevaOperacion(sufijo) {
  return H.db.prepare(`INSERT INTO operations_spine
      (operation_code, operation_kind, uom, currency, stage, status, opened_at,
       organization_id, created_by)
     VALUES ('OP-365-'||?, 'EXPORTACION', 'KG', 'USD', 'COTIZACION', 'ABIERTA',
             '2026-09-01', ?, ?)`).run(sufijo, H.GLV, u.id).lastInsertRowid;
}

const dedicar = (opId, period, hours) => pr.registrarDedicacion({
  operationId: opId, positionId: cargo.id, period, hours, userId: u.id });

test("las horas de TODAS las operaciones del mes se suman antes de avisar", () => {
  const a = nuevaOperacion("A");
  const b = nuevaOperacion("B");

  const r1 = dedicar(a, "2026-09", 200);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.aviso ?? null, null,
    "200 horas caben en un mes de 210: no hay nada que avisar, y avisar de más " +
    "hace que el aviso que importa deje de leerse");

  const r2 = dedicar(b, "2026-09", 200);
  assert.equal(r2.ok, true,
    "NO se bloquea: el trabajo repartido entre operaciones existe, y bloquear " +
    `impediría registrar algo correcto. ${JSON.stringify(r2)}`);
  assert.ok(r2.aviso, "pero las segundas 200 horas SÍ tienen que avisar");
  assert.match(r2.aviso, /400 horas/,
    "nombrando el acumulado del mes, que es el dato que ninguna operación " +
    "muestra por separado");
  assert.match(r2.aviso, /entre todas sus operaciones/,
    "y diciendo de dónde sale, porque quien lo lea está mirando UNA operación");
});

test("sin horas-mes cargadas, DICE que no pudo comprobar", () => {
  const c = nuevaOperacion("C");
  // Marzo de 2026 en Colombia: `HORAS_MES` arranca el 2026-07-15.
  const r = dedicar(c, "2026-03", 200);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(String(r.aviso), /No hay horas-mes cargadas/,
    "antes no avisaba nada: la comprobación no ocurría y nadie se enteraba de " +
    "que no había ocurrido. «No se pudo comprobar» y «está bien» no son lo mismo");
  assert.match(String(r.aviso), /CO/, "nombrando el país");
  assert.match(String(r.aviso), /2026-03/, "y el período");
  assert.match(String(r.aviso), /tarifas legales/,
    "y dónde se carga el dato que falta, para que el hueco se pueda cerrar");
});

test("corregir la MISMA dedicación no se cuenta dos veces", () => {
  // El contrapeso que impide que el aviso sea un falso positivo: re-registrar la
  // misma operación y el mismo cargo es una CORRECCIÓN —hay un ON CONFLICT que
  // actualiza—, no una dedicación adicional. Si la suma incluyera la fila que
  // se está reemplazando, corregir 200 por 100 avisaría de 300.
  // OCTUBRE y no septiembre: las pruebas de este archivo comparten la base, y
  // septiembre ya acumula 400 horas de la primera. Medir en un mes que otra
  // prueba llenó hace fallar por el motivo equivocado —me pasó al escribirla— y
  // el aviso aparece porque el mes SÍ está lleno, no porque la exclusión falle.
  const d = nuevaOperacion("D");
  assert.equal(dedicar(d, "2026-10", 200).ok, true);
  const r = dedicar(d, "2026-10", 100);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.aviso ?? null, null,
    "corregir 200 por 100 deja 100 horas en esa operación, no 300: la suma " +
    "tiene que excluir la fila que esta misma llamada reemplaza");
});

test("el aviso del mes incompleto no tapa el de las horas", () => {
  // Los dos avisos son distintos y responden preguntas distintas: uno dice que
  // no se pudo medir, el otro que se midió y no cabe. Confundirlos haría que
  // cargar el dato que falta pareciera resolver un problema que no resuelve.
  const e = nuevaOperacion("E");
  const sinDato = dedicar(e, "2026-03", 500);
  assert.match(String(sinDato.aviso), /No hay horas-mes/,
    "con el dato ausente, el aviso es que no se pudo comprobar");
  assert.ok(!/superan las/.test(String(sinDato.aviso)),
    "y NO puede afirmar que superan un tope que el sistema no conoce");
});
