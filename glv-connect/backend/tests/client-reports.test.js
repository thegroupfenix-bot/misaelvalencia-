"use strict";
// Reportes al cliente — qué aplica según tipo de carga y de operación.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-client-reports";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");
const cr = require("../services/clientReports");
const router = require("../routes/clientReports");

// GOS-128 · El usuario de prueba nace CON empresa, como nace en producción.
// Sin `organization_id` el alcance falla cerrado y el consecutivo sale sin
// empresa: el arnés era menos realista que el sistema, y por eso la prueba
// del consecutivo no estaba midiendo el camino que la gente recorre.
function seedUser(username, role) {
  const org = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  db.prepare(`INSERT OR IGNORE INTO users
                (username,password,role,name,email,active,organization_id)
              VALUES (?,'x',?,?,?,1,?)`).run(username, role, username, `${username}@t.local`, org);
  db.prepare("UPDATE users SET organization_id = ? WHERE username = ? AND organization_id IS NULL")
    .run(org, username);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(username).id;
}
const ADMIN_ID = seedUser("cr_admin", "SUPER_ADMIN");
const AGENT_ID = seedUser("cr_agente", "AGENTE");
const tok = (id, u, r) => jwt.sign({ id, username: u, role: r }, process.env.JWT_SECRET, { expiresIn: "1h" });
const ADMIN = tok(ADMIN_ID, "cr_admin", "SUPER_ADMIN");
const AGENT = tok(AGENT_ID, "cr_agente", "AGENTE");

const app = express();
app.use(express.json()); app.use(cookieParser());
app.use("/client-reports", router);
let server, base;
before(() => new Promise(r => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server.close());

async function call(method, path, token, body) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { "Content-Type": "application/json", Cookie: `glv_token=${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// ─── Coincidencia de especificación ──────────────────────────────────────────

test("el asterisco aplica a cualquier valor", () => {
  assert.equal(cr.matches("*", "CARGA_SUELTA"), true);
  assert.equal(cr.matches("*", "BARCO_COMPLETO"), true);
});

test("una especificación vacía aplica a cualquier valor", () => {
  assert.equal(cr.matches("", "CONTENEDOR"), true);
  assert.equal(cr.matches(null, "CONTENEDOR"), true);
});

test("una lista aplica solo a los suyos", () => {
  assert.equal(cr.matches("CARGA_SUELTA,CONTENEDOR", "CARGA_SUELTA"), true);
  assert.equal(cr.matches("CARGA_SUELTA,CONTENEDOR", "BARCO_COMPLETO"), false);
});

test("la lista tolera espacios alrededor de las comas", () => {
  assert.equal(cr.matches("CARGA_SUELTA, CONTENEDOR", "CONTENEDOR"), true);
});

// ─── Reportes aplicables por combinación ─────────────────────────────────────

test("carga suelta en venta incluye conciliación de pesos y merma", () => {
  const codes = cr.applicableReports("CARGA_SUELTA", "VENTA").map(r => r.code);
  assert.ok(codes.includes("CONCILIACION_PESOS"));
  assert.ok(codes.includes("INFORME_MERMA"));
  assert.ok(codes.includes("INVENTARIO_BODEGA"));
});

test("contenedores no recibe informe de merma ni inventario de bodega", () => {
  const codes = cr.applicableReports("CONTENEDOR", "VENTA").map(r => r.code);
  assert.ok(!codes.includes("INFORME_MERMA"));
  assert.ok(!codes.includes("INVENTARIO_BODEGA"));
});

test("contenedores sí recibe movimientos y control de sellos", () => {
  const codes = cr.applicableReports("CONTENEDOR", "VENTA").map(r => r.code);
  assert.ok(codes.includes("MOVIMIENTO_CONTENEDORES"));
  assert.ok(codes.includes("CONTROL_SELLOS"));
});

test("el armador recibe acta de hechos, calados y liquidación de plancha", () => {
  const codes = cr.applicableReports("BARCO_COMPLETO", "ARMADOR").map(r => r.code);
  assert.ok(codes.includes("SOF_ACTA_HECHOS"));
  assert.ok(codes.includes("DRAFT_SURVEY"));
  assert.ok(codes.includes("LIQUIDACION_PLANCHA"));
  assert.ok(codes.includes("RENDIMIENTO_DESCARGUE"));
});

test("una venta no recibe los reportes propios del armador", () => {
  const codes = cr.applicableReports("BARCO_COMPLETO", "VENTA").map(r => r.code);
  assert.ok(!codes.includes("SOF_ACTA_HECHOS"));
  assert.ok(!codes.includes("LIQUIDACION_PLANCHA"));
});

test("los reportes generales llegan a todas las combinaciones", () => {
  for (const cargo of cr.CARGO_TYPES) {
    for (const op of cr.OPERATION_TYPES) {
      const codes = cr.applicableReports(cargo, op).map(r => r.code);
      assert.ok(codes.includes("BL_COPIA"), `falta BL en ${cargo}/${op}`);
      assert.ok(codes.includes("EVIDENCIA_VISUAL"), `falta evidencia en ${cargo}/${op}`);
    }
  }
});

// Cada combinación debe producir al menos un reporte y ninguno repetido.
for (const cargo of cr.CARGO_TYPES) {
  for (const op of cr.OPERATION_TYPES) {
    test(`la combinación ${cargo}/${op} produce reportes sin repetir`, () => {
      const codes = cr.applicableReports(cargo, op).map(r => r.code);
      assert.ok(codes.length > 0);
      assert.equal(new Set(codes).size, codes.length);
    });
  }
}

// ─── Perfiles por HTTP ───────────────────────────────────────────────────────

test("sin sesión no se consulta el catálogo", async () => {
  const res = await fetch(`${base}/client-reports/catalog`);
  assert.equal(res.status, 401);
});

test("el catálogo devuelve tipos y etiquetas", async () => {
  const { status, body } = await call("GET", "/client-reports/catalog", ADMIN);
  assert.equal(status, 200);
  assert.deepEqual(body.cargo_types, cr.CARGO_TYPES);
  assert.equal(body.cargo_labels.BARCO_COMPLETO, "Barco completo");
});

test("el catálogo filtra por tipo cuando se le pide", async () => {
  const { body } = await call("GET",
    "/client-reports/catalog?cargo_type=CONTENEDOR&operation_type=VENTA", ADMIN);
  assert.ok(body.reports.some(r => r.code === "CONTROL_SELLOS"));
  assert.ok(!body.reports.some(r => r.code === "INFORME_MERMA"));
});

test("crear perfil exige nombre de cliente", async () => {
  const { status, body } = await call("POST", "/client-reports/profiles", ADMIN, {});
  assert.equal(status, 400);
  assert.equal(body.error, "CLIENT_NAME_REQUIRED");
});

test("crear perfil rechaza un tipo de carga inventado", async () => {
  const { status, body } = await call("POST", "/client-reports/profiles", ADMIN,
    { client_name: "Prueba", cargo_type: "INVENTADO" });
  assert.equal(status, 400);
  assert.equal(body.error, "INVALID_CARGO_TYPE");
  assert.deepEqual(body.valid, cr.CARGO_TYPES);
});

test("crear perfil rechaza un tipo de operación inventado", async () => {
  const { body } = await call("POST", "/client-reports/profiles", ADMIN,
    { client_name: "Prueba", operation_type: "INVENTADO" });
  assert.equal(body.error, "INVALID_OPERATION_TYPE");
});

test("el perfil informa cuántos reportes le aplican", async () => {
  await call("POST", "/client-reports/profiles", ADMIN,
    { client_name: "Naviera del Norte", cargo_type: "BARCO_COMPLETO", operation_type: "ARMADOR" });
  const { body } = await call("GET", "/client-reports/profiles", ADMIN);
  const p = body.profiles.find(x => x.client_name === "Naviera del Norte");
  assert.ok(p.applicable_reports >= 10);
  assert.equal(p.operation_label, "Armador — descargue");
});

test("no se repite el perfil de un mismo cliente", async () => {
  await call("POST", "/client-reports/profiles", ADMIN, { client_name: "Único", client_id: 7788 });
  const { status } = await call("POST", "/client-reports/profiles", ADMIN,
    { client_name: "Repetido", client_id: 7788 });
  assert.equal(status, 409);
});

// ─── Habilitar y deshabilitar reportes ───────────────────────────────────────

test("por defecto todos los aplicables quedan habilitados", async () => {
  const p = await call("POST", "/client-reports/profiles", ADMIN,
    { client_name: "Agro Caribe", cargo_type: "CARGA_SUELTA", operation_type: "VENTA" });
  const { body } = await call("GET", `/client-reports/profiles/${p.body.id}/reports`, ADMIN);
  assert.ok(body.reports.length > 0);
  assert.ok(body.reports.every(r => r.enabled));
});

test("se puede deshabilitar un reporte a un cliente concreto", async () => {
  const p = await call("POST", "/client-reports/profiles", ADMIN,
    { client_name: "Sin Merma SA", cargo_type: "CARGA_SUELTA", operation_type: "VENTA" });
  await call("PUT", `/client-reports/profiles/${p.body.id}/reports`, ADMIN,
    { disable: ["INFORME_MERMA"] });
  const { body } = await call("GET", `/client-reports/profiles/${p.body.id}/reports`, ADMIN);
  const merma = body.reports.find(r => r.code === "INFORME_MERMA");
  assert.equal(merma.enabled, false);
  assert.equal(merma.overridden, true);
});

test("un reporte no puede estar en las dos listas", async () => {
  const p = await call("POST", "/client-reports/profiles", ADMIN, { client_name: "Conflicto SA" });
  const { status, body } = await call("PUT", `/client-reports/profiles/${p.body.id}/reports`, ADMIN,
    { enable: ["BL_COPIA"], disable: ["BL_COPIA"] });
  assert.equal(status, 400);
  assert.equal(body.error, "REPORT_IN_BOTH_LISTS");
});

test("no se habilita un reporte que no existe", async () => {
  const p = await call("POST", "/client-reports/profiles", ADMIN, { client_name: "Inventa SA" });
  const { body } = await call("PUT", `/client-reports/profiles/${p.body.id}/reports`, ADMIN,
    { enable: ["NO_EXISTE"] });
  assert.equal(body.error, "UNKNOWN_REPORTS");
});

test("se avisa cuando se habilita un reporte que no aplica al tipo de cliente", async () => {
  const p = await call("POST", "/client-reports/profiles", ADMIN,
    { client_name: "Contenedores SA", cargo_type: "CONTENEDOR", operation_type: "VENTA" });
  await call("PUT", `/client-reports/profiles/${p.body.id}/reports`, ADMIN,
    { enable: ["LIQUIDACION_PLANCHA"] });
  const { body } = await call("GET", `/client-reports/profiles/${p.body.id}/reports`, ADMIN);
  assert.ok(body.unexpected.includes("LIQUIDACION_PLANCHA"));
});

// ─── Operaciones y merma ─────────────────────────────────────────────────────

test("la operación calcula la merma por etapa", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN,
    { client_name: "Agro Caribe", product: "Urea granular",
      declared_kg: 1000000, received_kg: 992000, delivered_kg: 988000 });
  const { body } = await call("GET", `/client-reports/operations/${o.body.id}`, ADMIN);
  assert.equal(body.operation.merma_descargue_pct, 0.8);
  assert.equal(body.operation.merma_total_pct, 1.2);
});

test("sin pesos no se inventa una merma", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Sin Pesos SA" });
  const { body } = await call("GET", `/client-reports/operations/${o.body.id}`, ADMIN);
  assert.equal(body.operation.merma_total_pct, null);
});

test("la operación nace con consecutivo del año", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Consecutivo SA" });
  // GOS-126 · El código lleva la EMPRESA —`PT-GLV-2026-0001`— porque dos
  // empresas del grupo no comparten numeración, y el código dice cuál lo
  // emitió sin tener que ir a buscar la fila.
  assert.match(o.body.operation_code, /^OPC-[A-Z]+-\d{4}-\d{5}$/,
    `el consecutivo tiene que llevar la empresa: ${o.body.operation_code}`);
});

test("la operación trae los reportes que le corresponden", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN,
    { client_name: "Armador SA", cargo_type: "BARCO_COMPLETO", operation_type: "ARMADOR" });
  const { body } = await call("GET", `/client-reports/operations/${o.body.id}`, ADMIN);
  assert.ok(body.reports.some(r => r.code === "SOF_ACTA_HECHOS"));
});

// ─── Documentos y visibilidad ────────────────────────────────────────────────

test("agregar documento exige tipo y título", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Docs SA" });
  const a = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN, { title: "x" });
  assert.equal(a.body.error, "DOC_TYPE_REQUIRED");
  const b = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN, { doc_type: "BL" });
  assert.equal(b.body.error, "TITLE_REQUIRED");
});

test("el tipo de medio se valida", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Medio SA" });
  const { body } = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
    { doc_type: "FOTO", title: "x", media_kind: "AUDIO" });
  assert.equal(body.error, "INVALID_MEDIA_KIND");
});

test("se aceptan fotos y videos como evidencia", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Evidencia SA" });
  for (const kind of ["DOCUMENTO", "FOTO", "VIDEO"]) {
    const r = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
      { doc_type: "EVIDENCIA", title: `prueba ${kind}`, media_kind: kind });
    assert.equal(r.status, 200, `falló ${kind}`);
  }
});

test("un documento interno no aparece en la vista del cliente", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Interno SA" });
  await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
    { doc_type: "BL", title: "Visible", visible_to_client: true });
  await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
    { doc_type: "COSTEO", title: "Margen interno", visible_to_client: false });
  const { body } = await call("GET", `/client-reports/operations/${o.body.id}/client-view`, ADMIN);
  assert.equal(body.documents.length, 1);
  assert.equal(body.documents[0].title, "Visible");
});

test("cambiar visibilidad exige un valor booleano", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Vis SA" });
  const d = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
    { doc_type: "BL", title: "x" });
  const { body } = await call("PATCH", `/client-reports/documents/${d.body.id}/visibility`, ADMIN,
    { visible_to_client: "si" });
  assert.equal(body.error, "VISIBLE_BOOLEAN_REQUIRED");
});

// ─── Entregas ────────────────────────────────────────────────────────────────

test("no se entrega sin seleccionar documentos", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Entrega SA" });
  const { status, body } = await call("POST", `/client-reports/operations/${o.body.id}/deliveries`,
    ADMIN, { document_ids: [] });
  assert.equal(status, 400);
  assert.equal(body.error, "NO_DOCUMENTS");
});

test("no se entrega un documento marcado como interno", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Fuga SA" });
  const d = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
    { doc_type: "COSTEO", title: "Margen", visible_to_client: false });
  const { status, body } = await call("POST", `/client-reports/operations/${o.body.id}/deliveries`,
    ADMIN, { document_ids: [d.body.id] });
  assert.equal(status, 409);
  assert.equal(body.error, "DOCUMENTS_NOT_VISIBLE");
});

test("se entrega lo que sí es visible y queda registrado", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "OK SA" });
  const d = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
    { doc_type: "BL", title: "Conocimiento de embarque" });
  const r = await call("POST", `/client-reports/operations/${o.body.id}/deliveries`, ADMIN,
    { document_ids: [d.body.id], channel: "CORREO", recipient: "cliente@ejemplo.com" });
  assert.equal(r.status, 200);
  assert.match(r.body.delivery_code, /^ENT-[A-Z]+-\d{4}-\d{5}$/,
    `el consecutivo tiene que llevar la empresa: ${r.body.delivery_code}`);
  const row = db.prepare("SELECT status, channel FROM client_deliveries WHERE id = ?").get(r.body.id);
  assert.equal(row.status, "ENVIADA");
  assert.equal(row.channel, "CORREO");
});

test("un agente no puede autorizar entregas", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Permiso SA" });
  const d = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
    { doc_type: "BL", title: "x" });
  const r = await call("POST", `/client-reports/operations/${o.body.id}/deliveries`, AGENT,
    { document_ids: [d.body.id] });
  assert.equal(r.status, 403);
});

test("un agente tampoco cambia la visibilidad de un documento", async () => {
  const o = await call("POST", "/client-reports/operations", ADMIN, { client_name: "Permiso2 SA" });
  const d = await call("POST", `/client-reports/operations/${o.body.id}/documents`, ADMIN,
    { doc_type: "BL", title: "x" });
  const r = await call("PATCH", `/client-reports/documents/${d.body.id}/visibility`, AGENT,
    { visible_to_client: false });
  assert.equal(r.status, 403);
});

test("operación, documento y entrega inexistentes devuelven 404", async () => {
  assert.equal((await call("GET", "/client-reports/operations/999999", ADMIN)).status, 404);
  assert.equal((await call("GET", "/client-reports/profiles/999999/reports", ADMIN)).status, 404);
  assert.equal((await call("PATCH", "/client-reports/documents/999999/visibility", ADMIN,
    { visible_to_client: true })).status, 404);
});

// ─── GOS-159 · La visibilidad para el cliente no cruza empresas ─────────────
//
// EL DEFECTO, Y ES EL MÁS GRAVE DE SU CLASE EN ESTE SISTEMA
//
//   router.patch("/documents/:id/visibility", ... (req, res) => {
//     const d = db.prepare("SELECT id, title FROM operation_documents
//                            WHERE id = ?").get(req.params.id);  ← sin alcance
//     ...
//     db.prepare("UPDATE operation_documents SET visible_to_client = ?
//                  WHERE id = ?").run(...)                        ← sin alcance
//
// `operation_documents` no tiene columna de empresa: se acota por su
// expediente, y `operations_spine` sí la tiene. Ninguna de las dos consultas
// miraba nada.
//
// POR QUÉ PESA MÁS QUE LAS OTRAS FUGAS DE ESCRITURA QUE CERRÉ HOY
//
// Las demás dejaban a una empresa VIENDO o ESCRIBIENDO en los datos de otra.
// Esta cambia lo que un TERCERO ve: con `visible_to_client` en verdadero, el
// documento aparece en el portal del cliente de ESA otra empresa. Así que la
// empresa A le publica a un cliente de B un documento que B no decidió
// publicar —o se lo esconde, poniéndolo en falso, después de que B se lo
// mostró—. La fuga sale del grupo.
//
// CÓMO LO ENCONTRÉ
//
// Arreglando el alcance de `POST /sst/activities/:id/execute` vi que la
// detectora estricta lo había dado por acotado por tener un `filtro(req)` del
// manejador VECINO a diecisiete líneas. Entonces saqué la población entera de
// consultas que pasan SOLO por esa vecindad: 102. Las acoté a las que buscan
// `WHERE id = ?` —la forma en que el id llega de la petición— y quedaron 8.
// Esta era la primera de las ocho.

const ORG_OTRA_CR = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'CRB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('CRB', 'Comercial del Istmo', 'OPERADOR_PORTUARIO')`).run().lastInsertRowid;
})();

// Un expediente de la OTRA empresa, con un documento marcado como NO visible.
// EL PADRE ES `client_operations`. Mi primera versión sembraba
// `operations_spine`, y la prueba igual «reproducía» la fuga —porque la
// consulta sin filtro NO MIRA al padre, así que daba lo mismo que el padre no
// existiera—. Una siembra con el padre equivocado demuestra el defecto por
// accidente y no sirve para defender el arreglo: al acotar la consulta, la
// prueba se habría puesto roja sin que nada estuviera mal en el código.
function documentoAjeno({ visible = 0 } = {}) {
  const op = db.prepare(`INSERT INTO client_operations
    (operation_code, client_name, cargo_type, operation_type, product,
     created_by, organization_id)
    VALUES (?, 'Cliente de la otra', 'CARGA_SUELTA', 'VENTA', 'Urea', ?, ?)`)
    .run(`OPC-CR-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
         ADMIN_ID, ORG_OTRA_CR).lastInsertRowid;
  const doc = db.prepare(`INSERT INTO operation_documents
    (operation_id, doc_type, title, visible_to_client, uploaded_by)
    VALUES (?, 'ACTA', 'Acta de la otra empresa', ?, ?)`)
    .run(op, visible, ADMIN_ID).lastInsertRowid;
  return { op, doc };
}

test("GOS-159: no se le publica al cliente de otra empresa un documento suyo",
     async () => {
  const { doc } = documentoAjeno({ visible: 0 });

  const r = await call("PATCH", `/client-reports/documents/${doc}/visibility`,
                       ADMIN, { visible_to_client: true });

  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT visible_to_client FROM operation_documents WHERE id = ?")
    .get(doc).visible_to_client, 0,
    "el documento de la otra empresa sigue sin publicarse a su cliente");
});

test("GOS-159: ni se le esconde uno que ya estaba publicado", async () => {
  // La otra dirección, que es igual de grave: esconderle a un cliente un
  // documento que su proveedor ya le había mostrado.
  const { doc } = documentoAjeno({ visible: 1 });

  const r = await call("PATCH", `/client-reports/documents/${doc}/visibility`,
                       ADMIN, { visible_to_client: false });

  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT visible_to_client FROM operation_documents WHERE id = ?")
    .get(doc).visible_to_client, 1);
});

test("GOS-159: y el documento propio sí cambia de visibilidad", async () => {
  // El borde: una prueba que solo mirara los 404 quedaría verde el día que la
  // ruta deje de funcionar para todo el mundo.
  // Por la RUTA, que es como nace un expediente de verdad: así la prueba no
  // puede volver a inventarse un padre que el sistema no crearía.
  const o = await call("POST", "/client-reports/operations", ADMIN,
                       { client_name: "Cliente propio" });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const creado = await call("POST", `/client-reports/operations/${o.body.id}/documents`,
                            ADMIN, { doc_type: "ACTA", title: "Acta propia",
                                     visible_to_client: false });
  assert.equal(creado.status, 200, JSON.stringify(creado.body));
  const doc = creado.body.id;

  const r = await call("PATCH", `/client-reports/documents/${doc}/visibility`,
                       ADMIN, { visible_to_client: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT visible_to_client FROM operation_documents WHERE id = ?")
    .get(doc).visible_to_client, 1);
});
