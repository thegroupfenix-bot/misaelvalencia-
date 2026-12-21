"use strict";
// Reportes al cliente — perfiles, operaciones, documentos y entregas.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const cr = require("../services/clientReports");
const hilos = require("../services/hilosDelCliente");
const { topeLimite, audit, cifrasDelCuerpo } = require("./_helpers");
// GOS-71 · Fase 5 del alcance en `client_operations`.
//
// Ocho consultas tocaban la operación que se le reporta al cliente sin
// comprobar de qué empresa era. De ella cuelgan los documentos que el cliente
// VE y las entregas que se le hacen, así que acotarla acota las dos.
//
// No se acota por el padre: `client_operations.operation_id` ni siquiera entra
// en el INSERT —defecto 17 de la auditoría, abierto— así que está en nulo.
const tenant = require("../services/tenantScope");

// La misma forma que `routes/sst.js` y `routes/portOps.js`. Una tercera forma
// propia del mismo fragmento es cómo se desincronizan.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}

function organizacionDe(req) {
  const s = tenant.scope(req.user);
  return s.ok ? (s.organizationId ?? null) : null;
}

const M = "client-reports";
const ok  = (res, d = {}) => res.json({ ok: true, ...d });
const bad = (res, code, extra = {}) => res.status(400).json({ ok: false, error: code, ...extra });

// La bitácora la escribe el andamiaje común. Esta ruta tenía su propia copia
// de `audit()`, idéntica a la de los otros cuatro módulos y con el mismo
// defecto: insertaba en columnas que no existían y omitía `username`, que es
// NOT NULL, así que la inserción fallaba siempre y el try/catch silencioso se
// lo tragaba. Cinco copias del mismo error es lo que pasa cuando se duplica
// una función en lugar de importarla.

router.use(authenticate);

// ─── Catálogo ────────────────────────────────────────────────────────────────
router.get("/catalog", requirePerm(M, "VER"), (req, res) => {
  const { cargo_type, operation_type } = req.query;
  const reports = (cargo_type || operation_type)
    ? cr.applicableReports(cargo_type || "CARGA_SUELTA", operation_type || "VENTA")
    : db.prepare("SELECT * FROM report_catalog WHERE active = 1 ORDER BY sort_order").all();
  return ok(res, { reports, cargo_types: cr.CARGO_TYPES, operation_types: cr.OPERATION_TYPES,
    cargo_labels: cr.CARGO_LABEL, operation_labels: cr.OPERATION_LABEL });
});

// ─── Perfiles de cliente ─────────────────────────────────────────────────────
router.get("/profiles", requirePerm(M, "VER"), (req, res) => {
  const profiles = db.prepare("SELECT * FROM client_op_profiles WHERE active = 1 ORDER BY client_name").all();
  // El conteo por perfil, acotado: sin esto el tablero de un cliente decía
  // cuántas operaciones tiene en TODAS las empresas del grupo.
  const a = filtro(req);
  const counts = db.prepare(
    `SELECT profile_id, COUNT(*) n FROM client_operations
      WHERE ${a.sql} GROUP BY profile_id`).all(...a.params);
  const byProfile = new Map(counts.map(c => [c.profile_id, c.n]));
  return ok(res, { profiles: profiles.map(p => ({
    ...p,
    cargo_label: cr.CARGO_LABEL[p.cargo_type] || p.cargo_type,
    operation_label: cr.OPERATION_LABEL[p.operation_type] || p.operation_type,
    operations_count: byProfile.get(p.id) || 0,
    applicable_reports: cr.applicableReports(p.cargo_type, p.operation_type).length,
  })) });
});

router.post("/profiles", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.client_name) return bad(res, "CLIENT_NAME_REQUIRED");
    if (b.cargo_type && !cr.CARGO_TYPES.includes(b.cargo_type)) {
      return bad(res, "INVALID_CARGO_TYPE", { valid: cr.CARGO_TYPES });
    }
    if (b.operation_type && !cr.OPERATION_TYPES.includes(b.operation_type)) {
      return bad(res, "INVALID_OPERATION_TYPE", { valid: cr.OPERATION_TYPES });
    }
    const info = db.prepare(`INSERT INTO client_op_profiles
      (client_id, client_name, cargo_type, operation_type, portal_access, contact_email, notes, created_by)
      VALUES (?,?,?,?,?,?,?,?)`).run(b.client_id ?? null, b.client_name,
      b.cargo_type || "CARGA_SUELTA", b.operation_type || "VENTA",
      b.portal_access ? 1 : 0, b.contact_email ?? null, b.notes ?? null, req.user.id);
    audit(req, "CLIENT_PROFILE_CREATE", "client_profile", info.lastInsertRowid, b);
    return ok(res, { id: info.lastInsertRowid });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "DUPLICATE_CLIENT" });
    console.error("[POST /client-reports/profiles]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.patch("/profiles/:id", requirePerm(M, "EDITAR"), (req, res) => {
  try {
    const p = db.prepare("SELECT id FROM client_op_profiles WHERE id = ?").get(req.params.id);
    if (!p) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const b = req.body || {};
    if (b.cargo_type && !cr.CARGO_TYPES.includes(b.cargo_type)) return bad(res, "INVALID_CARGO_TYPE");
    if (b.operation_type && !cr.OPERATION_TYPES.includes(b.operation_type)) return bad(res, "INVALID_OPERATION_TYPE");
    const cols = ["client_name","cargo_type","operation_type","portal_access","contact_email","notes","active"]
      .filter(c => b[c] !== undefined);
    if (!cols.length) return bad(res, "NO_FIELDS");
    db.prepare(`UPDATE client_op_profiles SET ${cols.map(c => `${c} = ?`).join(", ")} WHERE id = ?`)
      .run(...cols.map(c => typeof b[c] === "boolean" ? (b[c] ? 1 : 0) : b[c]), p.id);
    audit(req, "CLIENT_PROFILE_UPDATE", "client_profile", p.id, b);
    return ok(res);
  } catch (e) {
    console.error("[PATCH /client-reports/profiles]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.get("/profiles/:id/reports", requirePerm(M, "VER"), (req, res) => {
  const r = cr.clientReports(Number(req.params.id));
  if (!r) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  return ok(res, r);
});

router.put("/profiles/:id/reports", requirePerm(M, "APROBAR"), (req, res) => {
  const { enable = [], disable = [] } = req.body || {};
  if (!Array.isArray(enable) || !Array.isArray(disable)) return bad(res, "LISTS_REQUIRED");
  const r = cr.setClientReports(Number(req.params.id),
    { enable, disable, userId: req.user.id });
  if (!r.ok) return res.status(r.error === "PROFILE_NOT_FOUND" ? 404 : 400).json({ ok: false, ...r });
  audit(req, "CLIENT_REPORTS_SET", "client_profile", req.params.id, { enable, disable });
  return ok(res, cr.clientReports(Number(req.params.id)));
});

// ─── Operaciones ─────────────────────────────────────────────────────────────
router.get("/operations", requirePerm(M, "VER"), (req, res) => {
  const { status, profile_id, limit = 100 } = req.query;
  const a = filtro(req);
  let q = `SELECT * FROM client_operations WHERE ${a.sql}`;
  const p = [...a.params];
  if (status)     { q += " AND status = ?";     p.push(status); }
  if (profile_id) { q += " AND profile_id = ?"; p.push(profile_id); }
  q += " ORDER BY id DESC LIMIT ?"; p.push(topeLimite(limit));
  const rows = db.prepare(q).all(...p).map(o => cr.operationSummary(o.id, req.user?.id));
  return ok(res, { operations: rows });
});

router.get("/operations/:id", requirePerm(M, "VER"), (req, res) => {
  const summary = cr.operationSummary(Number(req.params.id), req.user?.id);
  if (!summary) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  // ALCANCE COMPROBADO ARRIBA: `summary` sale de `cr.operationSummary(id, userId)`,
  // que recibe el usuario y devuelve null si el expediente no es de su empresa
  // —hay prueba de que ni llamando directo al servicio se cruza—.
  const docs = db.prepare(
    "SELECT * FROM operation_documents WHERE operation_id = ? ORDER BY media_kind, id DESC").all(summary.id);
  const reports = cr.applicableReports(summary.cargo_type, summary.operation_type);
  const deliveries = db.prepare(
    "SELECT * FROM client_deliveries WHERE operation_id = ? ORDER BY id DESC").all(summary.id);
  return ok(res, { operation: summary, documents: docs, reports, deliveries });
});

router.post("/operations", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};

    // ─── GOS-525 · DE QUIÉN ES, Y A CUÁL OPERACIÓN REAL CORRESPONDE ─────────
    //
    // Dos enlaces que la tabla ya tenía columna para guardar y que esta ruta
    // NUNCA escribía: `client_id` y `operation_id`. Sin el primero el portal no
    // puede contestar «¿esta operación es de quien está mirando?» sin comparar
    // nombres escritos a mano. Sin el segundo, la cara que ve el cliente queda
    // suelta de la operación real, y entonces hay dos registros de la misma
    // operación que nadie garantiza que digan lo mismo.
    //
    // Los dos siguen siendo OPCIONALES: hay operaciones de informe que se
    // arman para un cliente que todavía no está dado de alta, y exigirlos de
    // golpe rompería lo que hoy funciona. Lo que NO se permite es escribirlos
    // mal.
    let clienteDelAlta = null;
    if (b.client_id != null && b.client_id !== "") {
      clienteDelAlta = db.prepare("SELECT id, name, active FROM clients WHERE id = ?")
        .get(Number(b.client_id));
      if (!clienteDelAlta) return bad(res, "CLIENT_NOT_FOUND");
      if (!clienteDelAlta.active) return bad(res, "CLIENT_INACTIVE");
    }

    let operacionReal = null;
    if (b.operation_id != null && b.operation_id !== "") {
      operacionReal = db.prepare(
        "SELECT id, client_id, organization_id FROM operations_spine WHERE id = ?")
        .get(Number(b.operation_id));
      if (!operacionReal) return bad(res, "OPERATION_NOT_FOUND");
      // De otra empresa del grupo no se enlaza: sería la puerta para que una
      // operación de GLVUS apareciera en el expediente de un cliente de GLV.
      if (operacionReal.organization_id != null
          && operacionReal.organization_id !== organizacionDe(req))
        return bad(res, "OPERATION_OF_ANOTHER_ORGANIZATION");
      // Y si la operación real ya dice de quién es, el expediente no puede
      // decir que es de otro. Esa contradicción es justo la que haría que un
      // cliente viera lo que no le toca.
      if (operacionReal.client_id != null && clienteDelAlta
          && operacionReal.client_id !== clienteDelAlta.id)
        return bad(res, "CLIENT_DOES_NOT_MATCH_OPERATION");
      // Si no vino cliente pero la operación lo sabe, se toma de ahí: un dato
      // derivado es mejor que uno escrito dos veces.
      if (operacionReal.client_id != null && !clienteDelAlta) {
        clienteDelAlta = db.prepare("SELECT id, name, active FROM clients WHERE id = ?")
          .get(operacionReal.client_id) || null;
      }
    }

    // El nombre se sigue guardando —es lo que va impreso en el informe— pero
    // cuando hay cliente identificado sale DE ÉL, no de lo que escribieron.
    const nombreCliente = clienteDelAlta ? clienteDelAlta.name : b.client_name;
    if (!nombreCliente) return bad(res, "CLIENT_NAME_REQUIRED");
    if (b.cargo_type && !cr.CARGO_TYPES.includes(b.cargo_type)) return bad(res, "INVALID_CARGO_TYPE");
    if (b.operation_type && !cr.OPERATION_TYPES.includes(b.operation_type)) return bad(res, "INVALID_OPERATION_TYPE");
    // ─── GOS-250 · LOS TRES PESOS DE LA OPERACIÓN DEL CLIENTE ────────────────
    //
    // Declarado, recibido y entregado. De ellos NO sale un dato informativo:
    // sale la MERMA que se le reporta al cliente —`merma_descargue_pct` y
    // `merma_total_pct` en `services/clientReports.js`— y la merma es lo que un
    // cliente discute y lo que sustenta o hunde un reclamo al transportador o
    // al armador.
    //
    // Entraban crudos, así que un declarado de 1.500 toneladas leído como 1,5
    // contra un recibido correcto da una merma de -99.900 %: un número que no
    // significa nada, en el informe que se le manda al cliente.
    const numOP = cifrasDelCuerpo(b, {
      declared_kg: {}, received_kg: {}, delivered_kg: {},
    });
    if (!numOP.ok) return res.status(400).json({ ok: false, ...numOP.error });
    const code = cr.nextCode("OPC", "client_operations", "operation_code", organizacionDe(req));
    const info = db.prepare(`INSERT INTO client_operations
      (operation_code, profile_id, client_id, operation_id, client_name, cargo_type,
       operation_type, vessel_name, voyage_ref, bl_reference, product,
       declared_kg, received_kg, delivered_kg,
       port_code, started_at, finished_at, created_by, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, b.profile_id ?? null,
      clienteDelAlta ? clienteDelAlta.id : null, operacionReal ? operacionReal.id : null,
      nombreCliente,
      b.cargo_type || "CARGA_SUELTA", b.operation_type || "VENTA", b.vessel_name ?? null,
      b.voyage_ref ?? null, b.bl_reference ?? null, b.product ?? null,
      numOP.vals.declared_kg, numOP.vals.received_kg, numOP.vals.delivered_kg,
      b.port_code ?? null, b.started_at ?? null, b.finished_at ?? null, req.user.id,
      organizacionDe(req));
    audit(req, "CLIENT_OPERATION_CREATE", "client_operation", info.lastInsertRowid,
      { code, client_id: clienteDelAlta ? clienteDelAlta.id : null,
        operation_id: operacionReal ? operacionReal.id : null });
    return ok(res, { id: info.lastInsertRowid, operation_code: code,
      client_id: clienteDelAlta ? clienteDelAlta.id : null,
      operation_id: operacionReal ? operacionReal.id : null });
  } catch (e) {
    console.error("[POST /client-reports/operations]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.patch("/operations/:id", requirePerm(M, "EDITAR"), (req, res) => {
  try {
    const a = filtro(req);
    const o = db.prepare(
      `SELECT id FROM client_operations WHERE id = ? AND ${a.sql}`)
      .get(req.params.id, ...a.params);
    // Una operación de otra empresa responde «no existe»: un 403 diría qué ids
    // existen en las otras empresas del grupo.
    if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const b = req.body || {};
    const cols = ["vessel_name","voyage_ref","bl_reference","product","declared_kg","received_kg",
                  "delivered_kg","port_code","started_at","finished_at","status"]
      .filter(c => b[c] !== undefined);
    if (!cols.length) return bad(res, "NO_FIELDS");
    // El UPDATE acotado igual, aunque la fila ya vino acotada.
    //
    // El filtro se vuelve a derivar ACÁ y no se reusa el de quince líneas
    // arriba. No es redundancia: este mismo archivo de pruebas dice que «una
    // comprobación que de verdad protege a una consulta está escrita junto a
    // ella, y no cincuenta líneas más arriba», y tiene razón —un filtro lejano
    // es un filtro que alguien borra sin notar qué protegía—.
    const u = filtro(req);
    // La cláusula SET se arma AFUERA, y no es estilo.
    //
    // Estaba como `${cols.map(c => `${c} = ?`).join(", ")}` —una plantilla
    // anidada dentro de la plantilla del SQL— y eso rompe la extracción del
    // detector de fugas: el analizador corta el SQL en la comilla interior, así
    // que no llegaba a ver el `${u.sql}` del final y marcaba la consulta como
    // sin filtro aunque lo tuviera.
    //
    // Se podría haber ensanchado el analizador. Preferí quitar el anidamiento:
    // un SQL que una herramienta no puede leer tampoco lo lee bien una persona.
    const asignaciones = cols.map(c => `${c} = ?`).join(", ");
    db.prepare(`UPDATE client_operations SET ${asignaciones}
       WHERE id = ? AND ${u.sql}`)
      .run(...cols.map(c => b[c]), o.id, ...u.params);
    audit(req, "CLIENT_OPERATION_UPDATE", "client_operation", o.id, b);
    return ok(res, { summary: cr.operationSummary(o.id, req.user?.id) });
  } catch (e) {
    console.error("[PATCH /client-reports/operations]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── GOS-525 · ASIGNAR EL CLIENTE A UN EXPEDIENTE QUE NO LO TIENE ────────────
//
// POR QUÉ UNA RUTA APARTE Y NO UNA COLUMNA MÁS EN EL PATCH DE ARRIBA
//
// La lista blanca del PATCH deja afuera `client_id`, `operation_id`,
// `client_name` y `profile_id`, y está BIEN que los deje afuera: mover un
// expediente de un cliente a otro no es editar un campo, es cambiar quién ve
// esos documentos. Si `client_id` entrara a esa lista, cualquiera con permiso
// de EDITAR podría pasarle a un cliente el expediente completo de otro.
//
// Pero los expedientes creados ANTES de este cambio nacieron sin cliente, y sin
// cliente el portal no se los puede mostrar a nadie. Quedarían invisibles para
// siempre.
//
// Entonces: se asigna UNA VEZ, cuando está vacío, con permiso de APROBAR —no de
// EDITAR—, y no se cambia nunca más. Reasignar exige corregir el dato en la
// base, que deja rastro de quién lo hizo; es a propósito.
router.patch("/operations/:id/client", requirePerm(M, "APROBAR"), (req, res) => {
  try {
    const a = filtro(req);
    const o = db.prepare(
      `SELECT id, client_id, operation_id, client_name FROM client_operations
       WHERE id = ? AND ${a.sql}`).get(req.params.id, ...a.params);
    if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    if (o.client_id != null) return bad(res, "CLIENT_ALREADY_ASSIGNED");

    const b = req.body || {};
    const cliente = db.prepare("SELECT id, name, active FROM clients WHERE id = ?")
      .get(Number(b.client_id));
    if (!cliente) return bad(res, "CLIENT_NOT_FOUND");
    if (!cliente.active) return bad(res, "CLIENT_INACTIVE");

    // El enlace a la operación real se puede completar en la misma asignación,
    // también una sola vez y con las mismas comprobaciones del alta.
    let opReal = null;
    if (b.operation_id != null && b.operation_id !== "") {
      if (o.operation_id != null) return bad(res, "OPERATION_ALREADY_LINKED");
      opReal = db.prepare(
        "SELECT id, client_id, organization_id FROM operations_spine WHERE id = ?")
        .get(Number(b.operation_id));
      if (!opReal) return bad(res, "OPERATION_NOT_FOUND");
      if (opReal.organization_id != null
          && opReal.organization_id !== organizacionDe(req))
        return bad(res, "OPERATION_OF_ANOTHER_ORGANIZATION");
      if (opReal.client_id != null && opReal.client_id !== cliente.id)
        return bad(res, "CLIENT_DOES_NOT_MATCH_OPERATION");
    }

    const u = filtro(req);
    if (opReal) {
      db.prepare(`UPDATE client_operations SET client_id = ?, operation_id = ?
        WHERE id = ? AND client_id IS NULL AND ${u.sql}`)
        .run(cliente.id, opReal.id, o.id, ...u.params);
    } else {
      db.prepare(`UPDATE client_operations SET client_id = ?
        WHERE id = ? AND client_id IS NULL AND ${u.sql}`)
        .run(cliente.id, o.id, ...u.params);
    }
    // Queda escrito contra qué nombre se asignó: si el expediente decía
    // «PROIMEX S.A.» y se asignó a otro cliente, el rastro lo muestra.
    audit(req, "CLIENT_OPERATION_ASSIGN_CLIENT", "client_operation", o.id,
      { client_id: cliente.id, client_name_previo: o.client_name,
        operation_id: opReal ? opReal.id : null });
    return ok(res, { id: o.id, client_id: cliente.id,
      operation_id: opReal ? opReal.id : o.operation_id });
  } catch (e) {
    console.error("[PATCH /client-reports/operations/:id/client]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Documentos y evidencia ──────────────────────────────────────────────────
router.post("/operations/:id/documents", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const a = filtro(req);
    const o = db.prepare(
      `SELECT id FROM client_operations WHERE id = ? AND ${a.sql}`)
      .get(req.params.id, ...a.params);
    if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const b = req.body || {};
    if (!b.doc_type) return bad(res, "DOC_TYPE_REQUIRED");
    if (!b.title)    return bad(res, "TITLE_REQUIRED");
    const MEDIA = ["DOCUMENTO", "FOTO", "VIDEO"];
    if (b.media_kind && !MEDIA.includes(b.media_kind)) return bad(res, "INVALID_MEDIA_KIND", { valid: MEDIA });
    // ALCANCE COMPROBADO ARRIBA: el documento cuelga de `o.id`, y `o` se trajo
    // acotado al comienzo de este manejador.
    const info = db.prepare(`INSERT INTO operation_documents
      (operation_id, doc_type, title, file_ref, media_kind, issued_at, issuer,
       visible_to_client, uploaded_by, notes) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      o.id, b.doc_type, b.title, b.file_ref ?? null, b.media_kind || "DOCUMENTO",
      b.issued_at ?? null, b.issuer ?? null,
      b.visible_to_client === false ? 0 : 1, req.user.id, b.notes ?? null);
    audit(req, "OPERATION_DOCUMENT_ADD", "operation_document", info.lastInsertRowid,
      { operation: o.id, type: b.doc_type });
    return ok(res, { id: info.lastInsertRowid });
  } catch (e) {
    console.error("[POST /client-reports/operations/:id/documents]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Cambiar la visibilidad de un documento es decisión de quien aprueba entregas.
router.patch("/documents/:id/visibility", requirePerm(M, "APROBAR"), (req, res) => {
  // ─── GOS-159 · Acotado por el EXPEDIENTE del documento ───────────────────
  //
  // Las dos consultas buscaban `WHERE id = ?` a secas. `operation_documents`
  // no tiene columna de empresa: se acota por `operations_spine`, que sí la
  // tiene.
  //
  // ES LA FUGA MÁS GRAVE DE SU CLASE EN ESTE SISTEMA, porque no se queda
  // adentro: con `visible_to_client` en verdadero el documento aparece en el
  // portal del CLIENTE de la otra empresa. Así que una empresa del grupo le
  // publicaba a un cliente ajeno un documento que su proveedor no decidió
  // publicar, o se lo escondía después de que ya lo había mostrado. Las demás
  // fugas dejaban a una empresa viendo lo de otra; esta cambia lo que ve un
  // tercero.
  // EL PADRE ES `client_operations`, NO `operations_spine`. Escribí
  // `operations_spine` de memoria y el EXISTS no encontraba nada, así que TODO
  // cambio de visibilidad respondía 404: el arreglo del alcance habría roto la
  // función para todos. Lo destapó la prueba vecina del valor booleano, que
  // recibió NOT_FOUND donde esperaba VISIBLE_BOOLEAN_REQUIRED.
  //
  // La clave foránea lo dice: `operation_id INTEGER NOT NULL REFERENCES
  // client_operations(id)`. Es la cuarta vez en esta sesión que escribo un
  // nombre de memoria en vez de leerlo, y lo que me salva siempre es que las
  // pruebas de borde existen.
  const fDoc = filtro(req, "o");
  const d = db.prepare(`SELECT t.id, t.title FROM operation_documents t
     WHERE t.id = ?
       AND EXISTS (SELECT 1 FROM client_operations o
                    WHERE o.id = t.operation_id AND ${fDoc.sql})`)
    .get(req.params.id, ...fDoc.params);
  // 404 y no 403: un 403 sobre el id ajeno confirma que ese documento existe.
  if (!d) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  const visible = req.body?.visible_to_client;
  if (typeof visible !== "boolean") return bad(res, "VISIBLE_BOOLEAN_REQUIRED");
  // ALCANCE COMPROBADO ARRIBA: `d.id` salió de la consulta acotada de arriba,
  // en este mismo manejador y sin consulta intermedia que lo cambie.
  db.prepare("UPDATE operation_documents SET visible_to_client = ? WHERE id = ?")
    .run(visible ? 1 : 0, d.id);
  audit(req, "DOCUMENT_VISIBILITY_SET", "operation_document", d.id, { visible, title: d.title });
  return ok(res);
});

// ─── Entregas ────────────────────────────────────────────────────────────────
router.post("/operations/:id/deliveries", requirePerm(M, "EXPORTAR"), (req, res) => {
  try {
    const a = filtro(req);
    const o = db.prepare(
      `SELECT id, client_name FROM client_operations WHERE id = ? AND ${a.sql}`)
      .get(req.params.id, ...a.params);
    if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const b = req.body || {};
    const docs = Array.isArray(b.document_ids) ? b.document_ids : [];
    if (!docs.length) return bad(res, "NO_DOCUMENTS", { detail: "Seleccione qué se entrega." });

    // Solo se entrega lo que está marcado visible para el cliente.
    const marks = docs.map(() => "?").join(",");
    const hidden = db.prepare(`SELECT id, title FROM operation_documents
      WHERE id IN (${marks}) AND operation_id = ? AND visible_to_client = 0`).all(...docs, o.id);
    if (hidden.length) {
      return res.status(409).json({ ok: false, error: "DOCUMENTS_NOT_VISIBLE", documents: hidden,
        detail: "Hay documentos marcados como internos." });
    }
    // GOS-128 · La empresa se escribe Y se cuenta. Contar por una columna que
    // nadie llena sería contar filas en nulo: el código diría `ENT-GLV-…` y la
    // serie seguiría siendo una sola para las tres empresas, o sea el defecto
    // con mejor apariencia.
    const empresa = organizacionDe(req);
    const code = cr.nextCode("ENT", "client_deliveries", "delivery_code", empresa);
    const info = db.prepare(`INSERT INTO client_deliveries
      (delivery_code, operation_id, report_code, channel, recipient, document_ids,
       sent_at, sent_by, status, organization_id)
      VALUES (?,?,?,?,?,?,datetime('now'),?,'ENVIADA',?)`).run(
      code, o.id, b.report_code ?? null, b.channel || "PORTAL", b.recipient ?? null,
      JSON.stringify(docs), req.user.id, empresa);
    audit(req, "CLIENT_DELIVERY", "client_delivery", info.lastInsertRowid,
      { code, client: o.client_name, documents: docs.length });
    return ok(res, { id: info.lastInsertRowid, delivery_code: code });
  } catch (e) {
    console.error("[POST /client-reports/operations/:id/deliveries]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Lo que vería el cliente: solo documentos visibles y reportes habilitados.
router.get("/operations/:id/client-view", requirePerm(M, "VER"), (req, res) => {
  const summary = cr.operationSummary(Number(req.params.id), req.user?.id);
  if (!summary) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  const enabled = summary.profile_id ? cr.clientReports(summary.profile_id) : null;
  return ok(res, {
    operation: summary,
    documents: cr.clientVisibleDocuments(summary.id),
    reports: enabled ? enabled.reports.filter(r => r.enabled)
                     : cr.applicableReports(summary.cargo_type, summary.operation_type),
  });
});

// ─── GOS-526 · EL LADO DE GLV DE LAS CONVERSACIONES CON EL CLIENTE ───────────
//
// Sin esto, el módulo de comunicaciones sería una bandeja donde el cliente
// escribe y nadie contesta: una solicitud abierta que no se puede responder es
// peor que no poder abrirla.
//
// El acotamiento acá es el de SIEMPRE en GOS —la empresa— y no el del portal.
// Son dos reglas distintas a propósito: el cliente es del grupo y ve todo lo
// suyo; un funcionario es de UNA empresa y ve lo de su empresa. El mismo hilo,
// mirado desde los dos lados, se acota distinto.

// GET /client-reports/threads
router.get("/threads", requirePerm(M, "VER"), (req, res) => {
  try {
    // Con alias `t`, que es como `filtro` lo sabe hacer. La primera versión
    // reemplazaba el nombre de la columna a mano sobre el SQL ya armado —y una
    // consulta cuyo filtro depende de un reemplazo de texto es una consulta a
    // la que alguien le cambia el alias y le apaga el acotamiento sin notarlo.
    const a = filtro(req, "t");
    const rows = db.prepare(`SELECT t.id, t.thread_code, t.kind, t.subject, t.status,
        t.opened_by_client, t.client_id, t.operation_id, t.created_at,
        t.answered_at, t.closed_at,
        (SELECT c.name FROM clients c WHERE c.id = t.client_id) AS client_name,
        (SELECT COUNT(*) FROM client_messages m WHERE m.thread_id = t.id
          AND m.from_client = 1 AND m.read_at IS NULL) AS sin_leer
      FROM client_threads t
      WHERE ${a.sql}
      ORDER BY (t.closed_at IS NOT NULL), t.created_at DESC
      LIMIT 200`).all(...a.params);
    return ok(res, { threads: rows });
  } catch (e) {
    console.error("[GET /client-reports/threads]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// GET /client-reports/threads/:id
router.get("/threads/:id", requirePerm(M, "VER"), (req, res) => {
  try {
    const a = filtro(req);
    const t = db.prepare(`SELECT * FROM client_threads
      WHERE id = ? AND ${a.sql}`).get(req.params.id, ...a.params);
    if (!t) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    // Abrir el hilo marca como leídos los mensajes DEL CLIENTE, igual que del
    // otro lado: una bandeja que no se marca al leer miente sobre lo pendiente.
    // ALCANCE COMPROBADO ARRIBA: la fila vino acotada por empresa.
    db.prepare(`UPDATE client_messages SET read_at = datetime('now')
      WHERE thread_id = ? AND from_client = 1 AND read_at IS NULL`).run(t.id);
    // ALCANCE COMPROBADO ARRIBA: ídem.
    const mensajes = db.prepare(`SELECT id, body, from_client, author_id, read_at,
      created_at FROM client_messages WHERE thread_id = ? ORDER BY created_at, id`)
      .all(t.id);
    return ok(res, { thread: t, mensajes });
  } catch (e) {
    console.error("[GET /client-reports/threads/:id]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// POST /client-reports/threads — GLV emite una comunicación o una alerta
router.post("/threads", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    const r = hilos.emitirComunicacion({
      clientId: b.client_id, userId: req.user.id,
      organizationId: organizacionDe(req),
      subject: b.subject, body: b.body, operationId: b.operation_id ?? null,
    });
    if (!r.ok) return bad(res, r.error);
    audit(req, "CLIENT_THREAD_EMIT", "client_thread", r.id,
      { thread_code: r.thread_code, client_id: b.client_id });
    return ok(res, { id: r.id, thread_code: r.thread_code });
  } catch (e) {
    console.error("[POST /client-reports/threads]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// POST /client-reports/threads/:id/messages — GLV responde
router.post("/threads/:id/messages", requirePerm(M, "EDITAR"), (req, res) => {
  try {
    const a = filtro(req);
    const t = db.prepare(`SELECT id, closed_at FROM client_threads
      WHERE id = ? AND ${a.sql}`).get(req.params.id, ...a.params);
    if (!t) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    if (t.closed_at) return bad(res, "THREAD_CLOSED");
    const texto = String((req.body || {}).body || "").trim();
    if (!texto) return bad(res, "BODY_REQUIRED");
    if (texto.length > 5000) return bad(res, "BODY_TOO_LONG");

    db.transaction(() => {
      // ALCANCE COMPROBADO ARRIBA: la fila vino acotada por empresa.
      db.prepare(`INSERT INTO client_messages (thread_id, body, from_client, author_id)
        VALUES (?,?,0,?)`).run(t.id, texto, req.user.id);
      // ALCANCE COMPROBADO ARRIBA: ídem.
      db.prepare(`UPDATE client_threads
        SET status = 'RESPONDIDA', answered_at = COALESCE(answered_at, datetime('now'))
        WHERE id = ?`).run(t.id);
    })();
    audit(req, "CLIENT_THREAD_ANSWER", "client_thread", t.id, {});
    return ok(res, { ok: true });
  } catch (e) {
    console.error("[POST /client-reports/threads/:id/messages]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// PATCH /client-reports/threads/:id/close
//
// Cerrar exige APROBAR y no EDITAR: cerrar un hilo deja al cliente SIN poder
// escribir en él, y eso no es editar un campo.
router.patch("/threads/:id/close", requirePerm(M, "APROBAR"), (req, res) => {
  try {
    const a = filtro(req);
    const t = db.prepare(`SELECT id, closed_at FROM client_threads
      WHERE id = ? AND ${a.sql}`).get(req.params.id, ...a.params);
    if (!t) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    if (t.closed_at) return bad(res, "THREAD_ALREADY_CLOSED");
    // ALCANCE COMPROBADO ARRIBA: la fila vino acotada por empresa.
    db.prepare(`UPDATE client_threads SET status = 'CERRADA',
      closed_at = datetime('now'), closed_by = ? WHERE id = ?`)
      .run(req.user.id, t.id);
    audit(req, "CLIENT_THREAD_CLOSE", "client_thread", t.id, {});
    return ok(res, { ok: true });
  } catch (e) {
    console.error("[PATCH /client-reports/threads/:id/close]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

module.exports = router;
