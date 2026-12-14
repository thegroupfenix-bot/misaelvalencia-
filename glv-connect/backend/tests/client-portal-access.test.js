"use strict";
// Portal CLIENT: vínculo linked_client_id tomado de la BD (no del JWT), no vinculado/inactivo, aislamiento A/B,
// sesión vencida, y fallo parcial no ligado al perfil. SQLite :memory:, datos ficticios.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "client-portal-test-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const db = require("../db/database");

let n = 0;
const ip = () => `203.0.113.${(++n % 250) + 1}`;
const mkClient = (name, active = 1) => db.prepare("INSERT INTO clients (name, company, glv_code, email, active, kyc_status) VALUES (?,?,?,?,?, 'ACTIVE_CLIENT')")
  .run(name, name, `GLV-CL-2026-9${String(++n).padStart(5, "0")}`, `${name.replace(/\W/g, "")}@example.invalid`, active).lastInsertRowid;
const mkUser = (u, role, linked = null, active = 1) => db.prepare("INSERT INTO users (username, password, role, name, email, active, linked_client_id, organization_id) VALUES (?, 'x', ?, ?, ?, ?, ?, (SELECT id FROM organizations WHERE code='GLV'))")
  .run(u, role, u, `${u}@example.invalid`, active, linked).lastInsertRowid;
// El JWT se emite SIN linked_client_id (como un token anterior al vínculo).
const cookie = (id, username, role, extra = {}) => `glv_token=${jwt.sign({ id, username, role, ...extra }, process.env.JWT_SECRET, extra.exp ? {} : { expiresIn: "1h" })}`;
const get = (path, c) => request(app).get(path).set("X-Forwarded-For", ip()).set("Cookie", c);

test("vínculo posterior al login se refleja sin nuevo token", async () => {
  const cid = mkClient("Cliente Ficticio A");
  const uid = mkUser("cli_a", "CLIENT", null);
  const c = cookie(uid, "cli_a", "CLIENT");
  assert.equal((await get("/client-portal/me", c)).status, 403, "no vinculado");
  db.prepare("UPDATE users SET linked_client_id=? WHERE id=?").run(cid, uid);
  const r = await get("/client-portal/me", c);
  assert.equal(r.status, 200);
  assert.equal(r.body.client_id, cid);
});

test("JWT con linked_client_id ajeno/obsoleto no concede acceso: manda la BD", async () => {
  const a = mkClient("Cliente Ficticio B"), b = mkClient("Cliente Ficticio C");
  const ua = mkUser("cli_b", "CLIENT", a);
  mkUser("cli_c", "CLIENT", b);
  const r = await get("/client-portal/me", cookie(ua, "cli_b", "CLIENT", { linked_client_id: b }));
  assert.equal(r.status, 200);
  assert.equal(r.body.client_id, a, "aislamiento A/B: se ve el propio cliente");
  db.prepare("UPDATE users SET linked_client_id=NULL WHERE id=?").run(ua);
  assert.equal((await get("/client-portal/me", cookie(ua, "cli_b", "CLIENT", { linked_client_id: b }))).status, 403);
});

test("cliente inactivo → 404; usuario inactivo y sesión vencida → 401; no se activa nada", async () => {
  const cid = mkClient("Cliente Ficticio D", 0);
  const u = mkUser("cli_d", "CLIENT", cid);
  assert.equal((await get("/client-portal/me", cookie(u, "cli_d", "CLIENT"))).status, 404);
  assert.equal(db.prepare("SELECT active FROM clients WHERE id=?").get(cid).active, 0);
  const off = mkUser("cli_e", "CLIENT", mkClient("Cliente Ficticio E"), 0);
  assert.equal((await get("/client-portal/me", cookie(off, "cli_e", "CLIENT"))).status, 401);
  const expired = cookie(u, "cli_d", "CLIENT", { exp: Math.floor(Date.now() / 1000) - 60 });
  assert.equal((await get("/client-portal/me", expired)).status, 401);
  assert.equal((await get("/client-portal/me", "")).status, 401);
});

test("nombre-solicitudes aislado por cliente y usuario interno no usa el portal", async () => {
  const a = mkClient("Cliente Ficticio F"), b = mkClient("Cliente Ficticio G");
  const ua = mkUser("cli_f", "CLIENT", a);
  const r = await get("/client-portal/name-change-requests", cookie(ua, "cli_f", "CLIENT"));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, []);
  const admin = mkUser("admin_h", "SUPER_ADMIN");
  assert.equal((await get("/client-portal/me", cookie(admin, "admin_h", "SUPER_ADMIN"))).status, 403);
  assert.equal((await get("/auth/me", cookie(admin, "admin_h", "SUPER_ADMIN"))).status, 200, "acceso interno intacto");
  assert.ok(b);
});

test("fallo de la consulta de usuario en authenticate → 503 genérico y no se llega al controlador", async () => {
  const uid = mkUser("cli_fail", "CLIENT", mkClient("Cliente Ficticio H"));
  const c = cookie(uid, "cli_fail", "CLIENT", { linked_client_id: 1 });
  const adminJwt = cookie(uid, "cli_fail", "SUPER_ADMIN", { linked_client_id: 1 });
  const realPrepare = db.prepare.bind(db);
  const seen = [];
  db.prepare = (sql) => {
    seen.push(String(sql));
    if (/FROM users WHERE id = \?/.test(sql)) throw new Error("SQLITE_BUSY: detalle interno simulado");
    return realPrepare(sql);
  };
  try {
    for (const ck of [c, adminJwt]) {
      for (const path of ["/client-portal/me", "/client-portal/name-change-requests", "/auth/me"]) {
        seen.length = 0;
        const r = await get(path, ck);
        assert.equal(r.status, 503, path);
        assert.deepEqual(r.body, { error: "Servicio no disponible. Intente de nuevo." });
        assert.ok(!JSON.stringify(r.body).includes("SQLITE"), "sin detalle interno");
        assert.equal(seen.filter((s) => !/FROM users WHERE id = \?/.test(s)).length, 0, "el controlador no consultó la BD");
      }
    }
  } finally {
    db.prepare = realPrepare;
  }
  assert.equal((await get("/client-portal/me", c)).status, 200, "recupera al volver la BD");
});

// ─── GOS-79 · El cliente podía SUBIR y no podía VER ─────────────────────────
//
// EL DEFECTO
//
// `POST /clients/:id/documents/upload` tenía escrita a mano la excepción del
// cliente propio, así que un cliente SÍ podía subir documentos a su
// expediente. Pero el listado y la URL de descarga estaban guardadas con
// `verCli` —permiso interno, nivel 65—, que ningún cliente alcanza.
//
// Subía un documento y no lo volvía a ver nunca. Y el portal EXIGE el
// identificador de un documento para pedir el cambio de razón social, así que
// la única forma de conocerlo era la respuesta de la subida: recargar la
// página dejaba el trámite imposible.
//
// Un permiso asimétrico —escribir sí, leer no— no es una política, es un
// descuido, y que un cliente lea lo que él mismo subió a su propio expediente
// no es una decisión de negocio.

function docDe(clientId, { nombre = "camara-comercio.pdf" } = {}) {
  return db.prepare(`INSERT INTO client_documents
    (client_id, document_type, file_name, file_size, mime_type, r2_key, uploaded_by)
    VALUES (?, 'CHAMBER_OF_COMMERCE', ?, 1024, 'application/pdf', ?, NULL)`)
    .run(clientId, nombre, `client-docs/${clientId}/x.pdf`).lastInsertRowid;
}

test("el cliente ve la lista de documentos de SU expediente", async () => {
  const cid = mkClient("Cliente Docs Propio");
  const uid = mkUser("cli_docs", "CLIENT", cid);
  const did = docDe(cid);

  const r = await get(`/clients/${cid}/documents`, cookie(uid, "cli_docs", "CLIENT"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.some(d => d.id === did),
    "el cliente no ve el documento de su propio expediente");
});

test("y puede pedir la URL de descarga de ese documento", async () => {
  const cid = mkClient("Cliente Docs Descarga");
  const uid = mkUser("cli_desc", "CLIENT", cid);
  const did = docDe(cid);

  const r = await get(`/clients/${cid}/documents/${did}/url`,
    cookie(uid, "cli_desc", "CLIENT"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.file_name, "camara-comercio.pdf");
});

test("pero NO ve los documentos del expediente de otro cliente", async () => {
  // La frontera es lo que hace que abrir la lectura sea seguro. Sin esto, la
  // corrección habría sido peor que el defecto.
  const mio = mkClient("Cliente Docs Mio");
  const ajeno = mkClient("Cliente Docs Ajeno");
  const uid = mkUser("cli_frontera", "CLIENT", mio);
  const docAjeno = docDe(ajeno, { nombre: "secreto-ajeno.pdf" });

  const lista = await get(`/clients/${ajeno}/documents`,
    cookie(uid, "cli_frontera", "CLIENT"));
  assert.equal(lista.status, 403, JSON.stringify(lista.body));

  const url = await get(`/clients/${ajeno}/documents/${docAjeno}/url`,
    cookie(uid, "cli_frontera", "CLIENT"));
  assert.equal(url.status, 403, JSON.stringify(url.body));
});

test("un usuario sin vínculo no ve ningún expediente", async () => {
  const cid = mkClient("Cliente Docs Sin Vinculo");
  const uid = mkUser("cli_sin_v", "CLIENT", null);
  docDe(cid);

  const r = await get(`/clients/${cid}/documents`, cookie(uid, "cli_sin_v", "CLIENT"));
  assert.equal(r.status, 403, JSON.stringify(r.body));
});

test("el trámite de razón social es completable sin guardar el id a mano", async () => {
  // Es la consecuencia que hacía al defecto más que incómodo: el portal exige
  // `evidence_document_id` y lo valida contra `client_documents`. Con el
  // listado abierto, el cliente puede encontrar su documento y usarlo.
  const cid = mkClient("Cliente Razon Social");
  const uid = mkUser("cli_razon", "CLIENT", cid);
  docDe(cid);
  const c = cookie(uid, "cli_razon", "CLIENT");

  // 1. Lo encuentra en su lista —sin haber guardado nada de la subida—.
  const lista = await get(`/clients/${cid}/documents`, c);
  assert.equal(lista.status, 200);
  const evidencia = lista.body[0];
  assert.ok(evidencia, "sin lista no hay forma de llegar al identificador");

  // 2. Y lo usa para el trámite.
  const r = await request(app).post("/client-portal/name-change-requests")
    .set("X-Forwarded-For", ip()).set("Cookie", c)
    .send({ requested_name: "Razón Social Nueva SAS",
            reason: "Reforma estatutaria",
            evidence_document_id: evidencia.id });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, "PENDING");
});
