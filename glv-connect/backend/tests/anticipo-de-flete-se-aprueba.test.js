"use strict";
// GOS-294 · El anticipo de flete se aprueba, se desembolsa y empieza a envejecer
//
// LO QUE SE MIDIÓ ANTES DE ESCRIBIR UNA LÍNEA
//
// **Cero `UPDATE ct_advances` en todo el código.** El anticipo nacía con
// `status: 'SOLICITADO'` y nada volvía a tocarlo. Las columnas `approved_by`,
// `approved_at` y `disbursed_at` existen desde el principio y ninguna consulta
// las escribía.
//
// LAS TRES CONSECUENCIAS
//
// 1. Un anticipo de flete no se podía aprobar ni desembolsar nunca.
// 2. `advancesByCarrier` cuenta la antigüedad desde `disbursed_at`, que era
//    siempre NULO: **el aviso de 30 y 60 días no se disparaba jamás**. Un aviso
//    que no puede dispararse es peor que no tenerlo, porque alguien cree que
//    algo se está vigilando. Ya pasó dos veces en este proyecto.
// 3. GLV le entrega plata al transportador y el sistema registraba solo la
//    solicitud, no la salida.
//
// POR QUÉ NO ES UNA REGLA INVENTADA
//
// El ciclo lo declara el propio esquema: `requested_at`, `approved_by`,
// `approved_at`, `disbursed_at`, `settled_value`. No elijo el camino: lo
// implemento. El TOPE de quién aprueba cuánto no se toca acá —eso vive en el
// módulo de autoridad—.
//
// LO QUE ESTAS PRUEBAS DEFIENDEN
//
// 1. Que quien pidió el anticipo no lo apruebe.
// 2. Que no se desembolse lo que no está aprobado.
// 3. Que aprobar escriba QUIÉN y CUÁNDO.
// 4. Que el desembolso no acepte fecha futura: plata que no salió no envejece.
// 5. Que con el desembolso puesto, el aviso de vencidos SÍ se dispare — que es
//    el defecto de fondo, y sin esta prueba el arreglo no se nota.
// 6. Que no cruce de empresa.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-anticipo-flete";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const ct = require("../services/controlTower");
const fecha = require("../utils/fechaLocal");

// El consolidado devuelve la transportadora en `carrier`, NO en `carrier_name`:
// lo supuse y las dos pruebas de antigüedad fallaron con los datos CORRECTOS
// delante. Es la octava vez en esta sesión que adivino una forma en vez de
// leerla, y la octava que cuesta una corrida.
const OTRA = H.makeOrg("GOS294-OTRA");
const PIDE = H.seed("gos294_pide", "SUPER_ADMIN");
const JEFE = H.seed("gos294_jefe", "SUPER_ADMIN");
const AJENO = H.seed("gos294_ajeno", "SUPER_ADMIN", { orgId: OTRA });

let n = 0;
function anticipo({ valor = 1800000, org = H.GLV, autor = PIDE.id } = {}) {
  n += 1;
  return db.prepare(`INSERT INTO ct_advances
      (advance_code, carrier_name, freight_value, advance_pct, advance_value,
       currency, status, created_by, organization_id, requested_at)
    VALUES (?, 'Transportes GOS-294', 6000000, 30, ?, 'COP', 'SOLICITADO', ?, ?,
            datetime('now'))`)
    .run(`ANT-294-${n}`, valor, autor, org).lastInsertRowid;
}

const estado = (id) => db.prepare(
  "SELECT status, approved_by, approved_at, disbursed_at FROM ct_advances WHERE id = ?").get(id);

describe("El anticipo de flete se aprueba y se desembolsa", () => {

test("quien lo pidió no lo aprueba", () => {
  const id = anticipo();
  const r = ct.aprobarAnticipo({ advanceId: id, userId: PIDE.id });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "NO_SE_APRUEBA_A_SI_MISMO",
    "una sola persona pidiendo y aprobando plata que sale: " + JSON.stringify(r));
  assert.equal(estado(id).status, "SOLICITADO");
});

test("no se desembolsa lo que no está aprobado", () => {
  const id = anticipo();
  const r = ct.desembolsarAnticipo({ advanceId: id, userId: JEFE.id });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "TRANSICION_INVALIDA");
  assert.deepEqual(r.valid, ["APROBADO", "RECHAZADO", "ANULADO"], JSON.stringify(r));
  assert.equal(estado(id).disbursed_at, null);
});

test("aprobar escribe quién y cuándo", () => {
  const id = anticipo();
  const r = ct.aprobarAnticipo({ advanceId: id, userId: JEFE.id });
  assert.equal(r.ok, true, JSON.stringify(r));

  const e = estado(id);
  assert.equal(e.status, "APROBADO");
  assert.equal(e.approved_by, JEFE.id,
    "no quedó quién aprobó: es lo que se le muestra a quien pregunte por qué " +
    "salió esa plata. " + JSON.stringify(e));
  assert.ok(e.approved_at, "no quedó cuándo se aprobó: " + JSON.stringify(e));

  // Y no se aprueba dos veces.
  assert.equal(ct.aprobarAnticipo({ advanceId: id, userId: JEFE.id }).error,
    "TRANSICION_INVALIDA");
});

test("el desembolso no acepta fecha futura", () => {
  const id = anticipo();
  assert.equal(ct.aprobarAnticipo({ advanceId: id, userId: JEFE.id }).ok, true);

  const [y, m, d] = fecha.hoy().split("-").map(Number);
  const manana = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const r = ct.desembolsarAnticipo({ advanceId: id, disbursedAt: manana, userId: JEFE.id });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "FECHA_FUTURA",
    "una plata que todavía no salió no empieza a envejecer: " + JSON.stringify(r));
  assert.equal(estado(id).disbursed_at, null);
});

test("CON el desembolso, el aviso de vencidos SÍ se dispara", () => {
  // Éste es el defecto de fondo. Antes `disbursed_at` era siempre nulo y la
  // condición `if (pending > 0 && r.disbursed_at)` no se cumplía nunca: el
  // consolidado reportaba CERO vencidos por mucho que se debiera.
  const id = anticipo({ valor: 1800000 });
  assert.equal(ct.aprobarAnticipo({ advanceId: id, userId: JEFE.id }).ok, true);

  const hace70 = new Date(Date.now() - 70 * 864e5).toISOString().slice(0, 10);
  const r = ct.desembolsarAnticipo({ advanceId: id, disbursedAt: hace70, userId: JEFE.id });
  assert.equal(r.ok, true, JSON.stringify(r));

  const cons = ct.advancesByCarrier(JEFE.id);
  const fila = cons.find(c => c.carrier === "Transportes GOS-294");
  assert.ok(fila, "la transportadora no aparece en el consolidado: " + JSON.stringify(cons));
  assert.ok(fila.overdue_60 >= 1800000,
    "el aviso de más de 60 días sigue en cero con un anticipo de hace 70 días " +
    "sin legalizar: eso es el defecto. " + JSON.stringify(fila));
});

test("un anticipo reciente NO sale como vencido", () => {
  // La otra mitad: un aviso que saltara siempre se aprende a ignorar, y
  // entonces el que importa tampoco se mira.
  const nuevo = H.makeOrg("GOS294-RECIENTE");
  const jefeN = H.seed("gos294_jefe_rec", "SUPER_ADMIN", { orgId: nuevo });
  const pideN = H.seed("gos294_pide_rec", "SUPER_ADMIN", { orgId: nuevo });
  const id = anticipo({ org: nuevo, autor: pideN.id });
  assert.equal(ct.aprobarAnticipo({ advanceId: id, userId: jefeN.id }).ok, true);
  assert.equal(ct.desembolsarAnticipo({ advanceId: id, userId: jefeN.id }).ok, true);

  const fila = ct.advancesByCarrier(jefeN.id)
    .find(c => c.carrier === "Transportes GOS-294");
  assert.ok(fila, JSON.stringify(ct.advancesByCarrier(jefeN.id)));
  assert.equal(fila.overdue_30, 0, "un anticipo de hoy salió como vencido a 30 días");
  assert.equal(fila.overdue_60, 0, "un anticipo de hoy salió como vencido a 60 días");
  assert.ok(fila.balance > 0, "el saldo pendiente desapareció: " + JSON.stringify(fila));
});

test("los dos UPDATE se acotan POR SÍ MISMOS, no por la lectura de arriba", () => {
  // DE FORMA, Y EL MOTIVO IMPORTA.
  //
  // Saboteé el filtro de empresa del UPDATE de aprobar y la prueba siguió
  // verde: la lectura de arriba ya responde «no existe» antes de llegar al
  // UPDATE, así que el alcance propio de la escritura es INMEDIBLE por
  // conducta. Es defensa en profundidad —una guarda que vive en otra línea se
  // borra en un refactor sin que nada avise— y es el mismo caso que GOS-282.
  //
  // Afirmar que una prueba de conducta la cubre sería una prueba que jura
  // cubrir algo que no toca, que es peor que no tenerla.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(
    path.join(__dirname, "..", "services", "controlTower.js"), "utf8");

  for (const marca of ["status = 'APROBADO', approved_by",
                       "status = 'DESEMBOLSADO', disbursed_at"]) {
    const i = src.indexOf(marca);
    assert.ok(i > 0, `desapareció el UPDATE de ${marca}`);
    const sentencia = src.slice(i, i + 400);
    assert.ok(/\$\{f(l)?\.sql\}/.test(sentencia),
      `el UPDATE de «${marca}» quedó sin filtro de empresa dentro de la propia ` +
      `sentencia: su alcance volvió a depender de la lectura de arriba`);
    assert.ok(/upd\.changes/.test(src.slice(i, i + 700)),
      `el UPDATE de «${marca}» no comprueba si escribió: cero filas pasaría como éxito`);
  }
});

test("no se aprueba el anticipo de otra empresa", () => {
  const id = anticipo();                       // de GLV
  const r = ct.aprobarAnticipo({ advanceId: id, userId: AJENO.id });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "ANTICIPO_NO_EXISTE",
    "un anticipo ajeno responde «no existe»: distinguir los dos casos ya diría " +
    "que existe. " + JSON.stringify(r));
  assert.equal(estado(id).status, "SOLICITADO");

  // Y la dueña sí puede: sin esto, una función que nunca aprueba nada pasaría
  // también la mitad de arriba.
  assert.equal(ct.aprobarAnticipo({ advanceId: id, userId: JEFE.id }).ok, true);
});

});
