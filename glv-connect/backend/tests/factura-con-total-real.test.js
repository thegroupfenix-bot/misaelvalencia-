"use strict";
// ─── GOS-112 · UNA FACTURA COMERCIAL CON TOTAL NEGATIVO NO ES UNA FACTURA ───
//
// Lo midió el auditor adversario, y era peor que su informe. Medido por mí
// antes de tocar nada:
//
//   quantity "-10"  → 201, total_minor = −480.000
//   quantity "0"    → 201, total_minor = 0
//   dos líneas que se anulan → 201, total_minor = 0
//
// POR QUÉ ESTO NO ES UNA REGLA DE NEGOCIO QUE YO ESTÉ FIJANDO
//
// Una cantidad embarcada es una MAGNITUD. «Menos diez toneladas» no es un
// embarque, igual que un neto mayor que el bruto no es una carga: es el mismo
// criterio del defecto 32, que ya estaba cerrado en este mismo archivo unas
// líneas más abajo.
//
// Y una factura negativa, en el negocio, es una NOTA CRÉDITO: otro documento,
// con otra numeración y otro tratamiento ante la DIAN. Presentada en aduana no
// significa nada, porque el valor de la factura es la base del arancel.
//
// LO QUE NO SE BLOQUEÓ, Y POR QUÉ
//
// El total CERO. Con la cantidad ya exigida positiva, la única forma de llegar
// a cero es un precio unitario de cero, y eso tiene un caso legítimo en
// exportación: la muestra sin valor comercial. Bloquearlo sería fijar una
// regla que el dueño no ha dicho.
//
// Así que el documento lo lleva escrito —`aviso_total_cero`, que viaja en la
// respuesta y por tanto a la pantalla y a la impresión— y la pregunta quedó en
// docs/PREGUNTAS_ABIERTAS.md.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-total-real";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const ADMIN = H.seed("total_admin", "SUPER_ADMIN");

const SEDE = () => db.prepare(`SELECT e.id FROM legal_entities e
  JOIN organizations o ON o.id = e.organization_id WHERE o.code = 'GLV'`).get().id;

const CLIENTE = () => {
  const c = db.prepare("SELECT id FROM clients WHERE active = 1 LIMIT 1").get();
  return c ? c.id
    : db.prepare("INSERT INTO clients (type, name, created_by) VALUES ('buyer','Comprador SA',?)")
        .run(ADMIN.id).lastInsertRowid;
};

const emitir = (lines, extra = {}) => call("POST", "/finance/commercial-documents",
  { token: ADMIN.token, body: {
      document_type: "COMMERCIAL_INVOICE", legal_entity_id: SEDE(),
      client_id: CLIENTE(), currency_code: "USD", language: "es",
      issue_date: "2026-12-09", lines, ...extra } });

describe("Una factura comercial tiene un total que significa algo", () => {

test("una cantidad NEGATIVA se rechaza, y dice que eso es una nota crédito", async () => {
  const r = await emitir([{ description: "Carne bovina", quantity: "-10",
                            unit: "TM", unit_price_minor: 48000 }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /magnitud/);
  assert.match(r.body.error, /NOTA CRÉDITO/);
  // Y lo que de verdad importa: no quedó ningún documento con total negativo.
  const negativos = db.prepare(
    "SELECT COUNT(*) n FROM commercial_documents WHERE total_minor < 0").get().n;
  assert.equal(negativos, 0, "ninguna factura con total negativo entró a la base");
});

test("una cantidad en CERO se rechaza", async () => {
  const r = await emitir([{ description: "Carne bovina", quantity: "0",
                            unit: "TM", unit_price_minor: 48000 }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /cero ni negativa/);
});

test("dos líneas que se anulan entre sí se rechazan en la segunda", async () => {
  // Era el camino menos evidente del auditor: el total queda en cero y cada
  // línea parece normal por separado.
  const r = await emitir([
    { description: "Lote A", quantity: "10", unit: "TM", unit_price_minor: 48000 },
    { description: "Lote B", quantity: "-10", unit: "TM", unit_price_minor: 48000 },
  ]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /línea 2/);
});

test("una cantidad ilegible se rechaza en vez de leerse como cero", async () => {
  const r = await emitir([{ description: "Carne", quantity: "diez",
                            unit: "TM", unit_price_minor: 48000 }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /ilegible/);
});

test("la factura normal sigue entrando, y el total es el producto", async () => {
  // La mitad que impide que el control estorbe. 20 TM a 4.800,00 son 96.000,00.
  const r = await emitir([{ description: "Carne bovina deshuesada", quantity: "20",
                            unit: "TM", unit_price_minor: 480000 }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.total_minor, 9600000);
  assert.equal(r.body.aviso_total_cero, undefined);
});

test("una cantidad con decimales sigue valiendo", async () => {
  // 2,5 toneladas es un embarque real, y el guardia solo mira el signo.
  const r = await emitir([{ description: "Carne bovina", quantity: "2.5",
                            unit: "TM", unit_price_minor: 480000 }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.total_minor, 1200000);
});

test("el total CERO entra y lo DICE: no se bloquea una regla que nadie fijó", async () => {
  const r = await emitir([{ description: "Muestra sin valor comercial",
                            quantity: "1", unit: "KG", unit_price_minor: 0 }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.total_minor, 0);
  assert.match(r.body.aviso_total_cero, /total CERO/);
  assert.match(r.body.aviso_total_cero, /muestra sin valor comercial/,
    "dice cuál es el caso legítimo, para que quien lo vea sepa si es el suyo");
});

test("el aviso viaja también al leer el documento, no solo al crearlo", async () => {
  // Si solo apareciera en la creación, quien revisa la factura antes de
  // emitirla no lo vería, que es justo cuando sirve.
  const creado = await emitir([{ description: "Muestra", quantity: "1",
                                 unit: "KG", unit_price_minor: 0 }]);
  const leido = await call("GET", `/finance/commercial-documents/${creado.body.id}`,
    { token: ADMIN.token });
  assert.equal(leido.status, 200);
  assert.match(leido.body.aviso_total_cero, /total CERO/);
});

});
