"use strict";
// GOS-92 · Los soportes de caja menor, exigidos antes de pagar.
//
// > «Responsable quien paga por caja menor debe cumplir los soportes y anexar
// >  autorización escrita o mail soporte del jefe de área, y SIEMPRE anexar el
// >  documento de autorización financiera que dice que se puede pagar con caja
// >  menor. Si el motivo no está cubierto debe haber una autorización mayor: un
// >  director o el mismo representante legal debe autorizarlo.»
//                                                            (respuesta 3)
//
// EL DEFECTO QUE ESTO CIERRA, MEDIDO
//
// `cj_expense_rules` tiene cuatro palancas: `max_amount`,
// `requires_attachment`, `requires_auth_above` y `authorizer_role`. SOLO LA
// PRIMERA se consultaba. Las otras tres se configuran desde la pantalla, se
// guardan, y ninguna comprobación las miraba.
//
// Es la clase del defecto 26 —«tres campos que se guardan y nadie lee»— y acá
// es peor que cosmético: quien fija que un gasto exige soporte cree que queda
// exigido, y no quedaba.
//
// VAN EN EL PAGO Y NO EN EL ALTA, A PROPÓSITO: cargar el gasto es registrar lo
// que pasó —el almuerzo ya se compró— y lo que no puede pasar sin soportes es
// que SALGA LA PLATA.

process.env.DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const cj = require("../services/cashDocuments");

const ORG = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
const ALC = { organizationId: ORG, crossOrg: false };
let seq = 0;

const USUARIO = db.prepare(`INSERT INTO users
  (username,password,role,name,email,active,organization_id)
  VALUES ('sop_92','x','SUPER_ADMIN','Sop','sop@t.local',1,?)`).run(ORG).lastInsertRowid;

const FONDO = db.prepare(`INSERT INTO cj_funds
  (fund_code,name,organization_id,currency,balance)
  VALUES ('FSOP92','Fondo',?,'COP',10000000)`).run(ORG).lastInsertRowid;

// `counterparty_name` es NOT NULL: un gasto sin a quién se le pagó no es un
// gasto. El esquema me corrigió el arnés al escribirlo.
function gasto({ amount = 150000, categoria = "ALIMENTACION" } = {}) {
  return db.prepare(`INSERT INTO cj_documents
    (doc_number, doc_type, direction, organization_id, fund_id, counterparty_name,
     concept, expense_category, doc_date, currency, amount, state, created_by)
    VALUES (?,'RECIBO_CAJA_MENOR','SALIDA',?,?,'Tienda del pueblo',
            'Almuerzo de la cuadrilla',?,'2026-12-08','COP',?,'AUTORIZADO',?)`)
    .run(`CM-92-${++seq}`, ORG, FONDO, categoria, amount, USUARIO).lastInsertRowid;
}

const anexar = (id, kind) => db.prepare(`INSERT INTO cj_attachments
  (document_id, kind, file_name, storage_ref, sha256)
  VALUES (?,?,?,'ref','hash')`).run(id, kind, `${kind}.pdf`);

const pagar = (id) => cj.transicionar({ documentId: id, to: "PAGADO", alcance: ALC }, USUARIO);

// ─── Lo que faltaba: las tres palancas ──────────────────────────────────────

test("sin soportes no se paga, y la respuesta dice CUÁLES faltan", () => {
  // Una lista y no un booleano: quien va a pagar necesita saber qué anexar. Un
  // «soportes incompletos» sin decir cuál obliga a adivinar, y adivinar con
  // plata saliendo es cómo se paga sin soporte «porque el sistema no decía qué
  // quería».
  const g = gasto();
  const r = pagar(g);

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "SOPORTES_INCOMPLETOS");
  assert.deepEqual(r.faltan.sort(), ["AUTORIZACION_FINANCIERA", "RECIBO"]);
  assert.match(r.detail, /recibo, factura, tiquete o foto/);
});

test("el soporte del gasto cuenta en cualquiera de sus formas", () => {
  // RECIBO, FACTURA_TERCERO, TIQUETE o FOTO: es el recibo del almuerzo, y da
  // igual en qué forma llegue.
  for (const forma of ["RECIBO", "FACTURA_TERCERO", "TIQUETE", "FOTO"]) {
    const g = gasto();
    anexar(g, forma);
    anexar(g, "AUTORIZACION_FINANCIERA");
    assert.ok(pagar(g).ok, `${forma} debería contar como soporte del gasto`);
  }
});

test("la autorización financiera se exige SIEMPRE, sin importar el monto", () => {
  // El «siempre» del dueño es literal: es el documento que dice que ESE motivo
  // se puede pagar con caja menor, así que no depende de ninguna regla ni de
  // ningún monto.
  const g = gasto({ amount: 10000 });   // el piso de la caja menor
  anexar(g, "RECIBO");
  const r = pagar(g);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.deepEqual(r.faltan, ["AUTORIZACION_FINANCIERA"]);
  assert.match(r.detail, /autorización financiera/);
});

test("por encima del umbral se exige la autorización del jefe de área", () => {
  // `requires_auth_above` y `authorizer_role` son dos de las tres columnas que
  // se guardaban sin leerse. El techo general sembrado en GOS-88 las trae: el
  // umbral es 200.000 y el rol JEFE_AREA.
  const g = gasto({ amount: 250000, categoria: "" });
  anexar(g, "RECIBO");
  anexar(g, "AUTORIZACION_FINANCIERA");

  const r = pagar(g);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.deepEqual(r.faltan, ["AUTORIZACION_JEFE_AREA"]);
  // El mensaje dice el rol configurado y las dos cifras, para que quien lee
  // sepa a quién pedírselo y por qué.
  assert.match(r.detail, /JEFE_AREA/);
  assert.match(r.detail, /250000/);

  anexar(g, "AUTORIZACION_JEFE_AREA");
  assert.ok(pagar(g).ok, "con la autorización del jefe ya debería pagar");
});

test("por debajo del umbral NO se exige la del jefe de área", () => {
  // Exigirla para un almuerzo de diez mil pesos convertiría la caja menor en
  // un trámite, que es lo contrario de para qué existe.
  const g = gasto({ amount: 50000, categoria: "" });
  anexar(g, "RECIBO");
  anexar(g, "AUTORIZACION_FINANCIERA");
  assert.ok(pagar(g).ok, JSON.stringify(pagar(g)));
});

// ─── El motivo no cubierto: la autorización mayor ──────────────────────────

test("la autorización mayor REEMPLAZA a la financiera cuando el motivo no está cubierto", () => {
  // «Si el motivo no está cubierto debe haber una autorización mayor: un
  //  director o el mismo representante legal.»
  //
  // Es un camino alternativo, no uno adicional: si se exigieran las dos, el
  // gasto cuyo motivo NO está cubierto quedaría trabado sin salida —no puede
  // tener la financiera, justamente porque el motivo no está cubierto—.
  const g = gasto({ amount: 50000, categoria: "" });
  anexar(g, "RECIBO");
  anexar(g, "AUTORIZACION_SUPERIOR");

  const r = pagar(g);
  assert.ok(r.ok, `la autorización mayor debería abrir el camino: ${JSON.stringify(r)}`);
});

test("pero la autorización mayor NO reemplaza al soporte del gasto", () => {
  // Un director puede autorizar el motivo; nadie puede autorizar que no haya
  // recibo. El soporte del gasto es la prueba de que el gasto existió.
  const g = gasto();
  anexar(g, "AUTORIZACION_SUPERIOR");
  const r = pagar(g);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.deepEqual(r.faltan, ["RECIBO"]);
});

// ─── Y que las tres palancas de verdad se lean ─────────────────────────────

test("si la regla NO exige soporte, no se exige: la palanca se respeta", () => {
  // Es la mitad que demuestra que la columna se LEE y no que simplemente se
  // exige siempre. Una regla con `requires_attachment = 0` tiene que dejar
  // pagar sin recibo.
  db.prepare(`INSERT INTO cj_expense_rules
    (organization_id, expense_category, currency, max_amount,
     requires_auth_above, requires_attachment, authorizer_role, note)
    VALUES (?,'SIN_SOPORTE_92','COP',500000,500000,0,'JEFE_AREA',
            'Categoría de prueba: no exige soporte del gasto.')`).run(ORG);

  const g = gasto({ amount: 100000, categoria: "SIN_SOPORTE_92" });
  anexar(g, "AUTORIZACION_FINANCIERA");
  assert.ok(pagar(g).ok,
    "la regla dice que no exige soporte, así que no se puede exigir");
});

test("`soportesFaltantes` está exportada: la pantalla pregunta antes de intentar", () => {
  // Para que la pantalla pueda decir qué falta ANTES de que alguien pulse
  // pagar y reciba un rechazo. Un botón que falla enseña que el sistema falla.
  assert.equal(typeof cj.soportesFaltantes, "function");
  const g = gasto();
  const faltan = cj.soportesFaltantes(
    db.prepare("SELECT * FROM cj_documents WHERE id = ?").get(g));
  assert.ok(faltan.length > 0);
  assert.ok(faltan.every(f => f.kind && f.detalle),
    "cada falta tiene que traer su clase y su explicación");
});
