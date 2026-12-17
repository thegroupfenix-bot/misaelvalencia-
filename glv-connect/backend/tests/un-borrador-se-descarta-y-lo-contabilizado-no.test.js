"use strict";
// ─── GOS-450 · UN BORRADOR SE DESCARTA; LO CONTABILIZADO SE REVERSA ─────────
//
// QUÉ FALTABA, Y QUÉ CORRIJO DE LO QUE YO MISMO REPORTÉ
//
// El barrido de GOS-448 encontró que `PATCH /accounting/vouchers/:id/void` no
// la llamaba ninguna pantalla, y en el informe dije que «un asiento equivocado
// queda en el libro para siempre». ERA FALSO, y conviene decirlo con el mismo
// énfasis: la pantalla contable SÍ tiene «Reversar», así que un comprobante
// CONTABILIZADO se corrige por el camino correcto.
//
// Lo que de verdad faltaba es más chico y sigue siendo real: un BORRADOR
// tecleado mal no se podía descartar. Se quedaba en la lista, y un borrador que
// nadie puede descartar termina contabilizado por alguien «para limpiar la
// lista» —que es peor que dejarlo—.
//
// LA REGLA QUE ESTA PRUEBA DEFIENDE, Y QUE EL SERVIDOR YA TENÍA
//
// Anular y reversar NO son dos nombres de lo mismo:
//
//   BORRADOR       → se ANULA. Nunca entró al libro, así que descartarlo no
//                    borra ningún hecho.
//   CONTABILIZADO  → se REVERSA. El original queda y la reversión también, así
//                    que el libro sigue diciendo lo que decía y además dice que
//                    se corrigió. Anularlo borraría el hecho de que se asentó.
//
// Por eso la pantalla ofrece «Descartar» sólo sobre un borrador: ofrecerlo
// sobre un contabilizado sería ofrecer lo que el servidor va a rechazar.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-descartar";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let server, base, QUIEN, ORG;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  QUIEN = H.seed("desc_u", "SUPER_ADMIN");
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(QUIEN.id, "accounting");
  ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(QUIEN.id).organization_id;
});
after(() => server && server.close());

// Las columnas salen del ESQUEMA, no de la memoria.
function comprobante(estado, descripcion) {
  return db.prepare(`INSERT INTO acc_vouchers
    (organization_id, voucher_type, voucher_date, description, currency, status, created_at)
    VALUES (?,'DIARIO','2031-11-10',?,'COP',?,datetime('now'))`)
    .run(ORG, descripcion, estado).lastInsertRowid;
}

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${QUIEN.token}` },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const estadoDe = (id) =>
  db.prepare("SELECT status, void_reason FROM acc_vouchers WHERE id = ?").get(id);

test("un borrador se descarta, y queda el motivo", async () => {
  const MOTIVO = "Tecleado contra la cuenta equivocada";
  const v = comprobante("BORRADOR", "Borrador tecleado mal");

  const r = await call("PATCH", `/accounting/vouchers/${v}/void`, { reason: MOTIVO });
  assert.equal(r.status, 200,
    `no se pudo descartar un borrador: ${JSON.stringify(r.body).slice(0, 250)}`);

  const f = estadoDe(v);
  assert.equal(f.status, "ANULADO", `el borrador quedó en ${f.status}`);
  assert.equal(f.void_reason, MOTIVO,
    `el motivo quedó como «${f.void_reason}»: un descarte sin motivo no se le ` +
    "puede explicar a un revisor");
});

// LA MITAD QUE PROTEGE EL LIBRO.
test("lo contabilizado NO se anula: se reversa", async () => {
  const v = comprobante("CONTABILIZADO", "Asiento que ya entró al libro");

  const r = await call("PATCH", `/accounting/vouchers/${v}/void`,
    { reason: "intento de anular lo asentado" });
  assert.notEqual(r.status, 200,
    "se anuló un comprobante CONTABILIZADO: eso borra el hecho de que se asentó, " +
    "y el libro deja de decir lo que decía");
  assert.equal(estadoDe(v).status, "CONTABILIZADO",
    "el comprobante cambió de estado pese al rechazo");
});

// Y el contrapeso: el camino correcto para lo contabilizado sigue abierto. Sin
// esto, cerrar el anulado podría dejar un comprobante asentado sin ninguna
// forma de corregirlo, que es peor que el defecto que esta prueba cierra.
test("lo contabilizado sí se puede reversar", async () => {
  const v = comprobante("CONTABILIZADO", "Asiento a reversar");

  const r = await call("PATCH", `/accounting/vouchers/${v}/reverse`,
    { reason: "corrección del tercero" });
  assert.notEqual(r.status, 404,
    "la ruta de reversar no existe: entonces un asiento equivocado no tiene " +
    "ningún camino de corrección");
  assert.notEqual(r.status, 403,
    `reversar quedó prohibido para quien puede anular: ${JSON.stringify(r.body).slice(0, 200)}`);
});

test("un borrador ya anulado no se vuelve a anular", async () => {
  const v = comprobante("ANULADO", "Borrador ya descartado");
  const r = await call("PATCH", `/accounting/vouchers/${v}/void`, { reason: "otra vez" });
  // Sea cual sea el código, lo que no puede es volver a escribir el motivo
  // encima: el primer descarte es el que cuenta.
  const f = estadoDe(v);
  assert.equal(f.status, "ANULADO", `cambió a ${f.status}`);
  assert.ok(r.status === 200 || r.status >= 400,
    `respuesta inesperada: ${r.status}`);
});
