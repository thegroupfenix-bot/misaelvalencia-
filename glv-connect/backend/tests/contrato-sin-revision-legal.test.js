"use strict";
// ─── GOS-493 · UN CONTRATO NO SE ACTIVA SIN QUE EL ABOGADO LO REVISE ────────
//
// DE DÓNDE SALE, Y ES UNA RESPUESTA DEL DUEÑO
//
//   «Vendemos sí por contrato una sola entrega y por varias entregas, así
//    vendemos actualmente pero EN LA PARTE LEGAL SIEMPRE EL ABOGADO DEBERÁ
//    REVISAR EL CONTRATO SIEMPRE DEBERÁ HACERLO, hay detalles que se ajustan
//    NO SIEMPRE SON LAS MISMAS CONDICIONES. Eso debe quedar claro.»
//
// EL DEFECTO QUE ESA FRASE CONVIRTIÓ EN DEFECTO
//
// Un SCO y un FCO nacían «Emitido» y recorrían la máquina de estados. Un SPA
// nacía con `status = "Activo"` de una sola línea: EL CONTRATO QUEDABA ACTIVO
// EN EL INSTANTE EN QUE ALGUIEN LO CREABA, sin que ningún abogado lo hubiera
// visto y sin que quedara rastro.
//
// LO QUE ESTE ARCHIVO DEFIENDE
//
//   1. CONTROL POSITIVO · el contrato NACE «Pendiente», no «Activo».
//   2. SIN REVISIÓN NO SE ACTIVA, y el motivo dice cómo se levanta.
//   3. CON REVISIÓN CONFORME SÍ SE ACTIVA. Sin esto, lo de arriba pasaría con
//      la activación rota por cualquier otra razón.
//   4. SI EL CONTRATO SE AJUSTA DESPUÉS, LA REVISIÓN SE VENCE. Es «hay
//      detalles que se ajustan» hecho regla: lo que el abogado leyó ya no es
//      lo que dice el contrato.
//   5. CON OBSERVACIONES NO HABILITA, y una observación sin texto se rechaza.
//   6. LA FACULTAD DEL ABOGADO ES PROPIA, no la de aprobar comercialmente.
//   7. NI EL SUPERUSUARIO LA SALTA. La máquina de estados sí la salta —eso es
//      de GOS-341 y se queda—; esta es una regla del NEGOCIO pedida sin
//      excepciones, y un superusuario que se la salta la vuelve un consejo.
//   8. NO CRUZA DE EMPRESA.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-revision-legal";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const legal = require("../services/spaLegal");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv.close());

const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'LEGB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('LEGB', 'Otra del grupo para legal', 'PROPIA')`).run().lastInsertRowid;
})();

const ADMIN   = H.seed("leg_admin", "SUPER_ADMIN");
const ABOGADO = H.seed("leg_abogado", "COMPLIANCE");
const AGENTE  = H.seed("leg_agente", "AGENTE");
const DE_B    = H.seed("leg_de_b", "SUPER_ADMIN", { orgId: ORG_B });
const ORG_A   = ADMIN.organization_id;

let n = 0;
function contrato({ org = ORG_A, precio = 4.5 } = {}) {
  const id = `SPA-TEST-${++n}`;
  // Las obligatorias salen de `PRAGMA table_info` de una vez: type, status,
  // client, agent, date, destination, product. Descubrirlas de a una cuesta
  // una corrida por columna, y ya me pasó dos veces en esta sesión.
  db.prepare(`INSERT INTO documents
      (id, type, status, client, agent, date, destination, product,
       headcount, avg_weight, price_per_kg, total_value, currency,
       organization_id)
    VALUES (?, 'SPA', 'Pendiente', 'Comprador de prueba', 'Agente de prueba',
            '2026-12-18', 'SA', 'Bovino en pie', 500, 420, ?, ?, 'USD', ?)`)
    .run(id, precio, 500 * 420 * precio, org);
  return id;
}

const activar = (id, quien) =>
  call("PATCH", `/documents/${id}/status`,
       { token: quien.token, body: { status: "Activo" } });

describe("Un contrato no se activa sin revisión legal", () => {

// ─── 1 · CONTROL POSITIVO · NACE PENDIENTE ─────────────────────────────────

test("un contrato nuevo nace Pendiente, no Activo", async () => {
  // Es el defecto exacto que esto cierra: `status = type === "SPA" ? "Activo"`.
  const r = await call("POST", "/documents",
    { token: ADMIN.token, body: {
      type: "SPA", client: "Comprador", product: "Bovino en pie",
      destination: "SA", agent: "Agente de prueba",
      headcount: 500, avg_weight: 420, price_per_kg: 4.5, currency: "USD" } });
  // 201, no 200: la ruta devuelve «creado». Lo comprobé contra la respuesta
  // real en vez de suponerlo.
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const fila = db.prepare("SELECT type, status FROM documents WHERE id = ?")
    .get(r.body.id);
  assert.ok(fila, `no se creó el contrato: ${JSON.stringify(r.body)}`);
  assert.equal(fila.status, "Pendiente",
    "el contrato nació ACTIVO sin que nadie lo revisara, que es justo lo que " +
    "el dueño dijo que no puede pasar");
});

// ─── 2 y 3 · SIN REVISIÓN NO SE ACTIVA; CON REVISIÓN SÍ ────────────────────

test("sin revisión legal no se activa, y dice cómo se levanta", async () => {
  const id = contrato();
  const r = await activar(id, ADMIN);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.error, "SIN_REVISION_LEGAL");
  assert.equal(r.body.motivo, "SIN_REVISION");
  assert.match(r.body.como_se_levanta, /jur/i,
    "un bloqueo que no dice cómo se levanta se resuelve llamando al " +
    "administrador, y el administrador acaba desactivando el control");
});

test("con la revisión CONFORME sí se activa", async () => {
  const id = contrato();
  const rev = await call("POST", `/documents/${id}/revision-legal`,
    { token: ABOGADO.token, body: { veredicto: "CONFORME" } });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));

  const r = await activar(id, ADMIN);
  assert.equal(r.status, 200,
    `el control positivo falló: con revisión conforme tiene que activarse: ${
      JSON.stringify(r.body)}`);
  assert.equal(db.prepare("SELECT status FROM documents WHERE id = ?").get(id).status,
    "Activo");
});

// ─── 4 · SI SE AJUSTA DESPUÉS, LA REVISIÓN SE VENCE ────────────────────────

test("ajustar el contrato después de revisarlo vence la revisión", async () => {
  // «Hay detalles que se ajustan, no siempre son las mismas condiciones.»
  // Una revisión aprueba UNAS CONDICIONES, no un número de documento.
  const id = contrato({ precio: 4.5 });
  await call("POST", `/documents/${id}/revision-legal`,
    { token: ABOGADO.token, body: { veredicto: "CONFORME" } });

  // Control positivo: antes del ajuste, habilita.
  assert.equal(legal.revisionVigente(id, ADMIN).habilita, true,
    "el control positivo falló: la revisión recién hecha tiene que habilitar");

  // Se le mueve el precio. Nada más.
  db.prepare("UPDATE documents SET price_per_kg = ? WHERE id = ?").run(5.2, id);

  const v = legal.revisionVigente(id, ADMIN);
  assert.equal(v.habilita, false,
    "la revisión siguió habilitando después de cambiarle el precio: lo que el " +
    "abogado leyó ya no es lo que dice el contrato");
  assert.equal(v.motivo, "REVISION_VENCIDA");

  const r = await activar(id, ADMIN);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.motivo, "REVISION_VENCIDA");
});

test("cambiar solo el ESTADO no vence la revisión", async () => {
  // La huella lleva las CONDICIONES, no el estado. Si llevara el estado, la
  // revisión se vencería por su propio efecto y nunca se podría activar nada.
  const id = contrato();
  await call("POST", `/documents/${id}/revision-legal`,
    { token: ABOGADO.token, body: { veredicto: "CONFORME" } });
  db.prepare("UPDATE documents SET status = 'Firmado' WHERE id = ?").run(id);
  assert.equal(legal.revisionVigente(id, ADMIN).habilita, true,
    "la revisión se venció por un cambio que no es de condiciones");
});

// ─── 5 · CON OBSERVACIONES ─────────────────────────────────────────────────

test("con observaciones no habilita, y exige decir cuáles", async () => {
  const id = contrato();
  const vacia = await call("POST", `/documents/${id}/revision-legal`,
    { token: ABOGADO.token, body: { veredicto: "CON_OBSERVACIONES" } });
  assert.equal(vacia.status, 400, JSON.stringify(vacia.body));
  assert.equal(vacia.body.error, "OBSERVACIONES_REQUERIDAS");

  const con = await call("POST", `/documents/${id}/revision-legal`,
    { token: ABOGADO.token, body: { veredicto: "CON_OBSERVACIONES",
      observaciones: "La cláusula de arbitraje no fija sede." } });
  assert.equal(con.status, 200, JSON.stringify(con.body));

  const r = await activar(id, ADMIN);
  assert.equal(r.status, 409);
  assert.equal(r.body.motivo, "CON_OBSERVACIONES");
  assert.match(r.body.detail, /arbitraje/,
    "el motivo tiene que traer la observación: quien corrige el contrato " +
    "necesita saber qué corregir");
});

// ─── 6 · LA FACULTAD DEL ABOGADO ES PROPIA ─────────────────────────────────

test("un agente no puede revisar legalmente", async () => {
  const id = contrato();
  const r = await call("POST", `/documents/${id}/revision-legal`,
    { token: AGENTE.token, body: { veredicto: "CONFORME" } });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.error, "PERMISO_INSUFICIENTE");
  assert.match(r.body.detail, /aparte de la de aprobar/,
    "el motivo tiene que decir que es una facultad distinta, no solo que falta");
});

// ─── 7 · NI EL SUPERUSUARIO LA SALTA ───────────────────────────────────────

test("ni un superusuario activa un contrato sin revisión", async () => {
  // La máquina de estados SÍ la salta el superusuario (GOS-341) y eso se
  // queda. Ésta es una regla del NEGOCIO pedida sin excepciones: un
  // superusuario que se la salta la convierte en un consejo.
  const id = contrato();
  const r = await activar(id, ADMIN);
  assert.equal(r.status, 409,
    `un superusuario activó un contrato que nadie revisó: ${JSON.stringify(r.body)}`);
});

// ─── 8 · NO CRUZA DE EMPRESA ───────────────────────────────────────────────

test("B no revisa ni consulta el contrato de A", () => {
  const id = contrato({ org: ORG_A });
  const r = legal.registrar({ documentId: id, veredicto: "CONFORME" }, DE_B);
  assert.equal(r.ok, false);
  assert.equal(r.error, "DOCUMENTO_NO_ENCONTRADO",
    `B revisó un contrato de A: ${JSON.stringify(r)}`);

  const v = legal.revisionVigente(id, DE_B);
  assert.equal(v.ok, false);
  assert.equal(v.error, "DOCUMENTO_NO_ENCONTRADO");
});

// ─── El rastro, que es la mitad del valor ──────────────────────────────────

test("el historial dice cuál revisión sigue valiendo y cuál no", async () => {
  const id = contrato({ precio: 4.0 });
  await call("POST", `/documents/${id}/revision-legal`,
    { token: ABOGADO.token, body: { veredicto: "CON_OBSERVACIONES",
      observaciones: "Falta la sede del arbitraje." } });
  db.prepare("UPDATE documents SET price_per_kg = ? WHERE id = ?").run(4.3, id);
  await call("POST", `/documents/${id}/revision-legal`,
    { token: ABOGADO.token, body: { veredicto: "CONFORME" } });

  const h = legal.historial(id, ADMIN);
  assert.equal(h.revisiones.length, 2, JSON.stringify(h));
  // La última corresponde a las condiciones de hoy; la primera, a unas que ya
  // se ajustaron. Sin esa marca, el historial muestra dos veredictos y nadie
  // sabe cuál vale.
  assert.equal(h.revisiones[0].vigente, true);
  assert.equal(h.revisiones[1].vigente, false);
});

});
