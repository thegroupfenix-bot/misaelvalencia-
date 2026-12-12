"use strict";
// GOS-275 · Reservar el consecutivo y estamparlo son UNA sola cosa
//
// EL DEFECTO, MEDIDO
//
// `numberDocument` hacía dos escrituras sueltas, sin transacción:
//
//   1. `reserveNumber` GASTA el consecutivo con un UPDATE sobre
//      `fe_resolutions` (sube `current_number`).
//   2. Un UPDATE aparte lo ESTAMPA en el documento.
//
// Si la segunda falla, el número queda consumido y NINGÚN documento lo lleva:
// un hueco en la numeración de la DIAN, que `services/einvoicing.js` llama
// sancionable unas líneas más arriba del defecto.
//
// Y HAY UN CASO QUE LO HACE PEOR, Y ES EL QUE ESTA PRUEBA PROVOCA
//
// `fe_documents` tiene índice único sobre (prefijo, consecutivo). Si por un
// fallo anterior ya existe un documento con el número que toca, el estampado
// revienta —y el contador YA avanzó—, así que **cada reintento quema otro
// número**. Con el rango de una resolución agotándose de a uno por intento.
//
// En SQLite una sola sentencia es atómica; dos no lo son. Y lo son menos con
// PostgreSQL y un pool, donde cada sentencia podría salir por una conexión
// distinta y confirmarse sola (sección 4.8 del expediente de migración).
//
// LAS DOS MITADES
//
// Que al fallar el estampado el contador NO avance —la atomicidad— y que
// numerar normalmente SÍ avance y SÍ estampe. Sin la segunda, «el contador no
// avanza» pasaría también si numerar dejara de funcionar del todo.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-numerar-atomico";

// GOS-275 · GOS solo numera cuando `FE_NUMERACION` es PROPIA; por omisión el
// número lo asigna el proveedor tecnológico y `numberDocument` responde
// `NUMBERING_IS_PROVIDERS`. Así que el defecto que esta prueba cierra está
// LATENTE en la configuración actual del dueño —no activo— y se vuelve
// alcanzable el día que GOS numere con su propia resolución. Se arregla ahora
// porque un defecto latente en el consecutivo de la DIAN no es algo que
// convenga descubrir el día que se enciende.
process.env.FE_NUMERACION = "PROPIA";

const H = require("./helpers/func-harness");
const fe = require("../services/einvoicing");
const db = H.db;

const jefe = H.seed("gos275_fe", "SUPER_ADMIN");

let nr = 0;
function resolucion({ desde = 1, hasta = 100, actual = 0 } = {}) {
  nr += 1;
  return db.prepare(`INSERT INTO fe_resolutions
      (resolution_no, prefix, number_from, number_to, current_number,
       valid_from, valid_until, active, organization_id)
    VALUES (?,?,?,?,?, '2020-01-01','2099-12-31', 1, ?)`)
    .run(`RES-275-${nr}`, `G275${nr}`, desde, hasta, actual, H.GLV)
    .lastInsertRowid;
}

function borrador(resolutionId) {
  return db.prepare(`INSERT INTO fe_documents
      (doc_type, resolution_id, client_name, client_nit, issue_date, currency,
       subtotal, taxes, withholdings, total, status, organization_id, created_by)
    VALUES ('FACTURA_VENTA', ?, 'Cliente GOS-275', '900275275', '2026-09-10',
            'COP', 1000000, 190000, 0, 1190000, 'BORRADOR', ?, ?)`)
    .run(resolutionId, H.GLV, jefe.id).lastInsertRowid;
}

const contador = (id) => db.prepare(
  "SELECT current_number FROM fe_resolutions WHERE id = ?").get(id).current_number;

test("numerar normalmente avanza el contador Y estampa el documento", () => {
  const res = resolucion({ actual: 10 });
  const doc = borrador(res);

  const r = fe.numberDocument(doc, { user: { id: jefe.id, username: jefe.username } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.consecutive, 11);
  assert.equal(contador(res), 11, "el contador tiene que avanzar");

  const d = db.prepare("SELECT prefix, consecutive, full_number, status FROM fe_documents WHERE id = ?").get(doc);
  assert.equal(d.consecutive, 11, "y el documento tiene que llevarlo");
  assert.equal(d.status, "NUMERADO");
  assert.equal(d.full_number, r.full_number);
});

test("si el estampado FALLA, el consecutivo NO queda gastado", () => {
  const res = resolucion({ actual: 20 });

  // Se ocupa de antemano el número que va a tocar, con un documento ya
  // numerado. El índice único sobre (prefijo, consecutivo) hará reventar el
  // estampado — que es el fallo real que el defecto convertía en número
  // perdido.
  const prefijo = db.prepare("SELECT prefix FROM fe_resolutions WHERE id = ?").get(res).prefix;
  const ocupante = borrador(res);
  db.prepare(`UPDATE fe_documents SET prefix = ?, consecutive = ?, full_number = ?,
      status = 'NUMERADO' WHERE id = ?`)
    .run(prefijo, 21, `${prefijo}21`, ocupante);

  const doc = borrador(res);
  const antes = contador(res);
  assert.equal(antes, 20, "el contador arranca donde se sembró");

  // El estampado revienta. Lo que importa no es el error —es un caso de
  // corrupción previa— sino que la transacción deshaga la reserva.
  assert.throws(() => fe.numberDocument(doc, { user: { id: jefe.id, username: jefe.username } }),
    /UNIQUE|constraint/i,
    "el índice único tiene que impedir dos documentos con el mismo consecutivo");

  assert.equal(contador(res), antes,
    "ESTE es el defecto: con las dos escrituras sueltas, el contador quedaba " +
    "en 21 y ningún documento nuevo lo llevaba. Cada reintento quemaría otro " +
    "número del rango autorizado por la DIAN");

  const d = db.prepare("SELECT consecutive, status FROM fe_documents WHERE id = ?").get(doc);
  assert.equal(d.consecutive, null, "y el documento sigue sin número");
  assert.equal(d.status, "BORRADOR", "y sigue en borrador, no a medio numerar");
});

test("tras el fallo, numerar otro documento toma el número que seguía", () => {
  // La mitad que prueba que la atomicidad no dejó el rango bloqueado: el
  // contador no se gastó, así que el siguiente documento toma 21... que está
  // ocupado por el de la prueba anterior. Se usa una resolución limpia para
  // medir solo esto.
  const res = resolucion({ actual: 30 });
  const doc = borrador(res);
  const r = fe.numberDocument(doc, { user: { id: jefe.id, username: jefe.username } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.consecutive, 31,
    "el rango sigue disponible desde donde estaba: la transacción revirtió, " +
    "no bloqueó");
});

test("un rechazo de `reserveNumber` no escribe nada", () => {
  // Rango agotado: la transacción corre, `reserveNumber` devuelve su rechazo y
  // no debe quedar ni contador movido ni documento tocado.
  const res = resolucion({ desde: 1, hasta: 5, actual: 5 });
  const doc = borrador(res);

  const r = fe.numberDocument(doc, { user: { id: jefe.id, username: jefe.username } });
  assert.equal(r.ok, false);
  assert.equal(r.error, "RANGE_EXHAUSTED", JSON.stringify(r));
  assert.equal(contador(res), 5, "el contador no se movió");
  assert.equal(
    db.prepare("SELECT status FROM fe_documents WHERE id = ?").get(doc).status,
    "BORRADOR");
});

// ─── GOS-275 · Y lo mismo en la caja menor ──────────────────────────────────
//
// `rechazar` hacía TRES escrituras sueltas: el estado del documento, la
// devolución de la plata al fondo, y la deuda de quien compró sin
// autorización. Si la segunda falla, el documento queda RECHAZADO y la plata
// no vuelve: el saldo del fondo deja de cuadrar con sus documentos y la
// próxima compra en campo falla por saldo insuficiente sin que nadie entienda
// por qué.
//
// POR QUÉ ESTA PRUEBA USA UN DISPARADOR
//
// Al envolver las tres en una transacción, el sabotaje —quitarla— NO puso
// ninguna prueba roja: nada medía la atomicidad, porque ninguna prueba hacía
// fallar la segunda escritura. Un arreglo sin medir es una afirmación.
//
// Así que el fallo se INYECTA con un disparador temporal sobre `cj_funds` que
// aborta el UPDATE. Es un fallo de base de datos de verdad —el mismo que
// produciría un disco lleno o una restricción— y se quita al terminar.
const cj = require("../services/cashDocuments");
const ts = require("../services/tenantScope");

// La firma real, leída de `routes/cash-documents.js` en vez de supuesta: el
// alcance se PASA —`ts.scope(user)`— y el segundo argumento es el id del
// usuario, no un objeto. La primera versión de esta prueba inventó las dos
// cosas y `rechazar` devolvía NO_ENCONTRADO, que mandaba a buscar el defecto a
// la siembra en vez de a la llamada.
const rechazarComo = (user, args) =>
  cj.rechazar({ ...args, alcance: ts.scope({ id: user.id, role: user.role }) }, user.id);

test("si la devolución al fondo FALLA, el documento NO queda rechazado", () => {
  const admin = H.seed("gos275_caja", "SUPER_ADMIN");

  const fondo = db.prepare(`INSERT INTO cj_funds
      (fund_code, name, area, assigned_amount, balance, currency, active,
       opened_at, organization_id, created_by)
    VALUES ('F275','Fondo GOS-275','OPERACIONES', 1000000, 1000000, 'COP', 1,
            '2026-09-01', ?, ?)`)
    .run(H.GLV, admin.id).lastInsertRowid;

  const doc = db.prepare(`INSERT INTO cj_documents
      (doc_number, doc_type, direction, organization_id, area, fund_id, concept,
       counterparty_name, doc_date, currency, amount, state, created_by)
    VALUES ('CJ-275','RECIBO_CAJA_MENOR','SALIDA', ?, 'OPERACIONES', ?, 'Papelería',
            'Proveedor menor', '2026-09-11', 'COP', 150000, 'PRESENTADO', ?)`)
    .run(H.GLV, fondo, admin.id).lastInsertRowid;

  const saldoAntes = db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fondo).balance;

  db.exec(`CREATE TRIGGER gos275_no_toca_fondo BEFORE UPDATE ON cj_funds
           BEGIN SELECT RAISE(ABORT, 'gos275: fallo inyectado en el fondo'); END`);
  try {
    assert.throws(() => rechazarComo(admin, { documentId: doc, reason: "No tiene soporte" }),
      /gos275/,
      "el disparador tiene que hacer fallar la devolución al fondo");
  } finally {
    db.exec("DROP TRIGGER IF EXISTS gos275_no_toca_fondo");
  }

  const d = db.prepare("SELECT state, rejection_reason FROM cj_documents WHERE id = ?").get(doc);
  assert.equal(d.state, "PRESENTADO",
    "ESTE es el defecto: con los UPDATE sueltos el documento quedaba RECHAZADO " +
    "y la plata no volvía al fondo, así que el saldo dejaba de cuadrar con sus " +
    "documentos");
  assert.equal(d.rejection_reason, null, "ni el motivo quedó escrito");
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fondo).balance,
    saldoAntes, "y el fondo quedó como estaba");
});

test("sin el fallo, rechazar devuelve la plata y marca el documento", () => {
  // La otra mitad: la transacción no puede haber dejado el rechazo inservible.
  const admin = H.seed("gos275_caja2", "SUPER_ADMIN");
  const fondo = db.prepare(`INSERT INTO cj_funds
      (fund_code, name, area, assigned_amount, balance, currency, active,
       opened_at, organization_id, created_by)
    VALUES ('F275B','Fondo GOS-275 B','OPERACIONES', 1000000, 1000000, 'COP', 1,
            '2026-09-01', ?, ?)`)
    .run(H.GLV, admin.id).lastInsertRowid;
  const doc = db.prepare(`INSERT INTO cj_documents
      (doc_number, doc_type, direction, organization_id, area, fund_id, concept,
       counterparty_name, doc_date, currency, amount, state, created_by)
    VALUES ('CJ-275B','RECIBO_CAJA_MENOR','SALIDA', ?, 'OPERACIONES', ?, 'Papelería',
            'Proveedor menor', '2026-09-11', 'COP', 150000, 'PRESENTADO', ?)`)
    .run(H.GLV, fondo, admin.id).lastInsertRowid;

  const r = rechazarComo(admin, { documentId: doc, reason: "No tiene soporte" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare("SELECT state FROM cj_documents WHERE id = ?").get(doc).state,
    "RECHAZADO");
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fondo).balance,
    1150000, "la plata del gasto rechazado vuelve al fondo");
});

test("volver un rechazado a BORRADOR: si el descuento FALLA, el estado no cambia", () => {
  // GOS-276 · El comentario de `transicionar` AFIRMABA que el descuento iba
  // dentro de la misma transacción que el cambio de estado. No había ninguna
  // transacción: eran dos UPDATE sueltos y un evento.
  //
  // Un comentario que describe el defecto correctamente y afirma que está
  // cerrado es peor que no decir nada: quien revisa lee la garantía y la da por
  // cumplida. Treinta líneas más abajo, `anular` sí la tenía.
  //
  // El fallo que dejaba: un documento rechazado que vuelve a BORRADOR queda
  // vivo —descontado del fondo— y si el descuento falla, el fondo muestra más
  // plata de la que tiene, así que la próxima compra se autoriza contra un
  // saldo que no existe.
  const admin = H.seed("gos276_caja", "SUPER_ADMIN");
  const fondo = db.prepare(`INSERT INTO cj_funds
      (fund_code, name, area, assigned_amount, balance, currency, active,
       opened_at, organization_id, created_by)
    VALUES ('F276','Fondo GOS-276','OPERACIONES', 1000000, 1000000, 'COP', 1,
            '2026-09-01', ?, ?)`).run(H.GLV, admin.id).lastInsertRowid;

  const doc = db.prepare(`INSERT INTO cj_documents
      (doc_number, doc_type, direction, organization_id, area, fund_id, concept,
       counterparty_name, doc_date, currency, amount, state, created_by)
    VALUES ('CJ-276','RECIBO_CAJA_MENOR','SALIDA', ?, 'OPERACIONES', ?, 'Papelería',
            'Proveedor menor', '2026-09-11', 'COP', 120000, 'RECHAZADO', ?)`)
    .run(H.GLV, fondo, admin.id).lastInsertRowid;

  const alcance = ts.scope({ id: admin.id, role: admin.role });
  const saldoAntes = db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fondo).balance;

  db.exec(`CREATE TRIGGER gos276_no_toca_fondo BEFORE UPDATE ON cj_funds
           BEGIN SELECT RAISE(ABORT, 'gos276: fallo inyectado en el fondo'); END`);
  try {
    assert.throws(() => cj.transicionar(
      { documentId: doc, to: "BORRADOR", alcance }, admin.id), /gos276/);
  } finally {
    db.exec("DROP TRIGGER IF EXISTS gos276_no_toca_fondo");
  }

  assert.equal(db.prepare("SELECT state FROM cj_documents WHERE id = ?").get(doc).state,
    "RECHAZADO",
    "ESTE es el defecto: el documento volvía a BORRADOR —o sea, vivo— sin que " +
    "el fondo se descontara, y el saldo mostraba plata que no estaba");
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fondo).balance,
    saldoAntes);

  // Y sin el fallo, la transición hace las dos cosas.
  const r = cj.transicionar({ documentId: doc, to: "BORRADOR", alcance }, admin.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare("SELECT state FROM cj_documents WHERE id = ?").get(doc).state,
    "BORRADOR");
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fondo).balance,
    saldoAntes - 120000, "vuelve a estar vivo, así que vuelve a estar descontado");
});
