"use strict";
const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const consecutivo = require("../services/consecutivo");
const tenant  = require("../services/tenantScope");
const { cifrasDelCuerpo } = require("./_helpers");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");

function roleLevel(role) { return ROLE_LEVEL[role] || 0; }

router.use(authenticate);

// ── helpers ──────────────────────────────────────────────────────────────────

function opAudit(opId, action, actor, role, before, after, detail) {
  db.prepare(
    `INSERT INTO logistics_audit (op_id,action,actor,role,before_state,after_state,detail)
     VALUES (?,?,?,?,?,?,?)`
  ).run(
    opId, action, actor, role,
    before ? JSON.stringify(before) : null,
    after  ? JSON.stringify(after)  : null,
    detail || null
  );
}

function canManageOperation(user, op) {
  // Logistics is the operational control desk. Other non-supervisory roles
  // are limited to operations they created or are responsible for.
  return user.role === "LOGISTICS" || roleLevel(user.role) >= 65 || op.responsible_username === user.username || op.created_by === user.username;
}

// ─── GOS-237 · LA GUARDA DE TODO EL MÓDULO NO MIRABA LA EMPRESA ─────────────
//
// Este middleware es la puerta de CADA ruta de logística que recibe un número
// de operación: leer, cambiar estado, agregar viaje, incidentes, contenedores,
// hitos. Leía `logistics_ops WHERE id=?` **sin filtro de empresa**, así que una
// empresa del grupo entraba a la operación logística de otra y, con el nivel
// suficiente, la modificaba.
//
// `canManageOperation` tampoco servía de frontera: devuelve «sí» a LOGISTICS y
// a todo nivel 65 o más. **El rango no es la frontera** — cuarta vez que el
// mismo patrón aparece en este sistema (operaciones, documentos, tareas, acá).
//
// Arreglar la guarda cierra el módulo entero de una vez, que es mejor que
// acotar veinte rutas a mano: una de las veinte se habría quedado sin filtro.
//
// 404 y no 403 para lo ajeno: la diferencia ya diría que esa operación existe.
// GOS-252 · Los dos parámetros del filtro de empresa, en un solo sitio.
//
// La forma `(? = 1 OR organization_id = ?)` ya estaba escrita a mano en
// `requireManagedOperation` y en media docena de consultas más; esto la saca de
// la copia. Falla cerrado: `[0, null]` deja `(0 = 1 OR organization_id = NULL)`,
// que nunca es verdadera, así que un alcance que no se puede resolver no
// devuelve nada en vez de devolverlo todo.
function paramsDeOrganizacion(req) {
  const f = tenant.filterFor(req.user, {});
  if (!f.ok) return [0, null];
  const cruza = (f.sql || "1=1") === "1=1" ? 1 : 0;
  return [cruza, cruza ? null : f.args[0]];
}

function requireManagedOperation(req, res, next) {
  const f = tenant.filterFor(req.user, {});
  if (!f.ok) return res.status(403).json({ error: f.error, detail: f.detail });
  const cruza = (f.sql || "1=1") === "1=1" ? 1 : 0;
  const op = db.prepare(`SELECT * FROM logistics_ops
    WHERE id = ? AND (? = 1 OR organization_id = ?)`)
    .get(req.params.id, cruza, cruza ? null : f.args[0]);
  if (!op) return res.status(404).json({ error: "Operación no encontrada" });
  if (!canManageOperation(req.user, op)) return res.status(403).json({ error: "Acceso denegado a esta operación" });
  req.logisticsOp = op;
  next();
}

const STATUS_TRANSITIONS = {
  PREPARACION: ["DOCUMENTOS", "CANCELADA"],
  DOCUMENTOS: ["BOOKING", "CANCELADA"],
  BOOKING: ["CARGA", "CANCELADA"],
  CARGA: ["EN_TRANSITO", "CANCELADA"],
  EN_TRANSITO: ["ARRIBO", "CANCELADA"],
  ARRIBO: ["NACIONALIZACION", "CANCELADA"],
  NACIONALIZACION: ["ENTREGA", "CANCELADA"],
  ENTREGA: ["CERRADA", "CANCELADA"],
  CERRADA: [],
  CANCELADA: [],
};

// GOS-64 · El consecutivo pasa por `services/consecutivo.js`.
//
// Dos cambios, y el segundo es una corrección:
//
//   el AÑO sale del día de la operación y no del reloj del proceso, que en UTC
//   adelanta el año el 31 de diciembre a las 19:00 de Bogotá; y
//
//   el último número se busca por el CÓDIGO más alto y no por el `id` más
//   reciente. Ordenar por `id` devuelve la última fila insertada, que no es la
//   del número mayor si alguna entró fuera de orden: ahí el consecutivo se
//   repite y choca contra la restricción UNIQUE, o peor, no choca.
//
// La serie y el ancho de cuatro dígitos se conservan: cambiarlos cambiaría
// códigos que ya están impresos en documentos.
// GOS-131 · La empresa la pasa el llamador: dos empresas del grupo no comparten
// numeración, y esta ruta sabe de quién es la petición.
function nextOpNumber(organizationId) {
  return consecutivo.porPrefijoYAnio("OPS", "logistics_ops", "operation_number", 4,
    { organizationId });
}

function autoCreateTasks(opId, newStatus, userId) {
  const templates = db.prepare(
    `SELECT * FROM logistics_task_templates WHERE trigger_status=? AND active=1`
  ).all(newStatus);
  for (const t of templates) {
    const due = new Date();
    due.setDate(due.getDate() + (t.default_due_days || 3));
    // GOS-237 · La tarea hereda la empresa DE LA OPERACIÓN LOGÍSTICA. Antes
    // nacía sin empresa, así que las tareas de plantilla de una empresa
    // aparecían en la lista de las tres cada vez que una operación cambiaba
    // de estado — y son las más numerosas del sistema.
    const taskRow = db.prepare(
      `INSERT INTO tasks (title, description, status, priority, deadline, created_by, logistics_op_id, organization_id)
       VALUES (?,?,?,?,?,?,?,(SELECT organization_id FROM logistics_ops WHERE id = ?))`
    ).run(
      `[OPS] ${t.title}`,
      t.description || "",
      "pending",
      "high",
      due.toISOString().split("T")[0],
      userId,
      opId,
      opId
    );
    db.prepare(
      `INSERT INTO logistics_op_tasks (op_id, task_id, template_id) VALUES (?,?,?)`
    ).run(opId, taskRow.lastInsertRowid, t.id);
  }
}

// ── PROVIDERS ────────────────────────────────────────────────────────────────

// GOS-24 · Eje aditivo con los niveles conservados. El módulo es
// `operations-logistics`; el detalle del motivo, en db/schema/permissionAxis.js.
//
// Los niveles 20 de consulta se conservan: proveedores, puertos y el listado
// de operaciones los lee también el portal del cliente, y subirlos ahora
// dejaría clientes sin ver su propia carga.
const M = "operations-logistics";
const ver20    = requirePermOrLevel(M, "VER",    20);
const ver40    = requirePermOrLevel(M, "VER",    40);
const crear40  = requirePermOrLevel(M, "CREAR",  40);
const crear42  = requirePermOrLevel(M, "CREAR",  42);
const crear45  = requirePermOrLevel(M, "CREAR",  45);
const editar42 = requirePermOrLevel(M, "EDITAR", 42);
const editar45 = requirePermOrLevel(M, "EDITAR", 45);

router.get("/providers", ver20, (req, res) => {
  const { type, status } = req.query;
  const p = [];
  let q = "SELECT * FROM logistics_providers WHERE 1=1";
  if (type)   { q += " AND type=?";   p.push(type); }
  if (status) { q += " AND status=?"; p.push(status); }
  q += " ORDER BY name";
  res.json(db.prepare(q).all(...p));
});

router.post("/providers", crear45, (req, res) => {
  const { name, type, country, contact_name, contact_email, contact_phone, scac_code, notes } = req.body;
  if (!name || !type) return res.status(400).json({ error: "name y type son obligatorios" });
  const r = db.prepare(
    `INSERT INTO logistics_providers (name,type,country,contact_name,contact_email,contact_phone,scac_code,notes)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(name, type, country||null, contact_name||null, contact_email||null, contact_phone||null, scac_code||null, notes||null);
  res.status(201).json({ id: r.lastInsertRowid });
});

router.patch("/providers/:id", editar45, (req, res) => {
  const allowed = ["name","status","contact_name","contact_email","contact_phone","notes"];
  const fields = []; const vals = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) { fields.push(`${k}=?`); vals.push(req.body[k]); }
  }
  if (!fields.length) return res.status(400).json({ error: "Nada que actualizar" });
  fields.push("updated_at=datetime('now')");
  db.prepare(`UPDATE logistics_providers SET ${fields.join(",")} WHERE id=?`).run(...vals, req.params.id);
  res.json({ ok: true });
});

// ── PORTS ────────────────────────────────────────────────────────────────────

router.get("/ports", ver20, (_req, res) => {
  res.json(db.prepare("SELECT * FROM op_ports WHERE status='ACTIVE' ORDER BY name").all());
});

// ── DASHBOARD SUMMARY ────────────────────────────────────────────────────────

router.get("/dashboard/summary", ver40, (req, res) => {
  if (req.user.role === "CLIENT" || req.user.role === "SUPPLIER")
    return res.status(403).json({ error: "Acceso denegado" });

  const ACTIVE = ["PREPARACION","DOCUMENTOS","BOOKING","CARGA","EN_TRANSITO","ARRIBO","NACIONALIZACION","ENTREGA"];
  const ph = ACTIVE.map(() => "?").join(",");
  const today = new Date().toISOString().split("T")[0];

  // ─── GOS-252 · EL TABLERO CONTABA LAS OPERACIONES DEL GRUPO ENTERO ────────
  //
  // Seis contadores y dos listas, ninguno con filtro de empresa. Una empresa
  // veía cuántas operaciones tiene la otra en el agua, cuántas van atrasadas,
  // cuántos contenedores mueve, y —en las dos listas— el NÚMERO de la operación
  // ajena con el nombre del buque y la fecha en que zarpa o llega.
  //
  // Es el TERCER tablero con esta misma forma: el de fletamento se cerró en
  // GOS-240 y el de evidencia visual en GOS-244. Un tablero es la forma más
  // silenciosa de la fuga, porque no muestra una fila y aun así dice cuánto se
  // mueve el vecino.
  //
  // Lo único que ya estaba acotado era el contador de tareas vencidas, de
  // GOS-237. Lo de al lado no lo heredó: la regla aplicada en una consulta de
  // ocho.
  const empD = paramsDeOrganizacion(req);
  const active = db.prepare(`SELECT COUNT(*) n FROM logistics_ops
    WHERE status IN (${ph}) AND (? = 1 OR organization_id = ?)`).get(...ACTIVE, ...empD);
  const delayed = db.prepare(
    `SELECT COUNT(*) n FROM logistics_voyages WHERE eta IS NOT NULL AND eta < ?
     AND op_id IN (SELECT id FROM logistics_ops WHERE status IN ('EN_TRANSITO','ARRIBO')
                     AND (? = 1 OR organization_id = ?))`
  ).get(today, ...empD);
  const containers = db.prepare(
    `SELECT COUNT(*) n FROM logistics_containers c
     JOIN logistics_ops o ON o.id=c.op_id
     WHERE o.status IN (${ph}) AND (? = 1 OR o.organization_id = ?)`
  ).get(...ACTIVE, ...empD);
  const upcoming_etd = db.prepare(
    `SELECT o.operation_number, v.vessel_name, v.etd FROM logistics_ops o
     JOIN logistics_voyages v ON v.op_id=o.id
     WHERE v.etd >= ? AND o.status IN ('BOOKING','CARGA')
       AND (? = 1 OR o.organization_id = ?) ORDER BY v.etd LIMIT 5`
  ).all(today, ...empD);
  const upcoming_eta = db.prepare(
    `SELECT o.operation_number, v.vessel_name, v.eta FROM logistics_ops o
     JOIN logistics_voyages v ON v.op_id=o.id
     WHERE v.eta >= ? AND o.status IN ('EN_TRANSITO','ARRIBO')
       AND (? = 1 OR o.organization_id = ?) ORDER BY v.eta LIMIT 5`
  ).all(today, ...empD);
  // GOS-237 · El tablero contaba las vencidas de TODO el grupo.
  const fdash = tenant.filterFor(req.user, {});
  const cruzaD = !fdash.ok || (fdash.sql || "1=1") === "1=1" ? 1 : 0;
  const overdue_tasks = db.prepare(
    `SELECT COUNT(*) n FROM tasks t JOIN logistics_op_tasks lot ON lot.task_id=t.id
     WHERE t.status='pending' AND t.deadline < ?
       AND (? = 1 OR t.organization_id = ? OR t.organization_id IS NULL)`
  ).get(today, cruzaD, cruzaD ? null : fdash.args[0]);
  // Las novedades abiertas también: una novedad grave dice que algo le salió
  // mal a alguien, y de qué tipo.
  const open_incidents = db.prepare(
    `SELECT COUNT(*) n FROM logistics_incidents i
     JOIN logistics_ops o ON o.id = i.op_id
     WHERE i.status IN ('OPEN','IN_PROGRESS') AND i.severity IN ('HIGH','CRITICAL')
       AND (? = 1 OR o.organization_id = ?)`
  ).get(...empD);

  res.json({
    active_operations:       active.n,
    delayed_shipments:       delayed.n,
    active_containers:       containers.n,
    upcoming_etd,
    upcoming_eta,
    overdue_tasks:           overdue_tasks.n,
    open_critical_incidents: open_incidents.n,
  });
});

// ── OPERATIONS LIST ───────────────────────────────────────────────────────────

router.get("/", ver20, (req, res) => {
  const u   = req.user;
  const lvl = roleLevel(u.role);
  const { status, client_id, responsible } = req.query;

  // GOS-242 · La lista decía `WHERE 1=1`: la operación logística completa de la
  // otra empresa. La guarda por número se arregló en GOS-237; la lista quedó.
  const empL = tenant.filterFor(u, { alias: "o" });
  if (!empL.ok) return res.status(403).json({ error: empL.error, detail: empL.detail });
  const cruzaL = (empL.sql || "1=1") === "1=1" ? 1 : 0;
  let q = `SELECT o.*, c.name as client_name
           FROM logistics_ops o LEFT JOIN clients c ON c.id=o.client_id
           WHERE (? = 1 OR o.organization_id = ?)`;
  const p = [cruzaL, cruzaL ? null : empL.args[0]];

  if (lvl < 40) {
    // CLIENT: only own operations visible after DOCUMENTOS
    // ALCANCE GLOBAL A PROPOSITO: busca a alguien por su NOMBRE DE USUARIO, que es
  // único en todo el sistema. Es resolver una identidad, no recorrer un
  // directorio: quien pregunta ya tiene el nombre exacto.
  const userRow = db.prepare("SELECT linked_client_id FROM users WHERE username=?").get(u.username);
    if (!userRow?.linked_client_id) return res.json([]);
    q += " AND o.client_id=? AND o.status NOT IN ('PREPARACION','DOCUMENTOS')";
    p.push(userRow.linked_client_id);
  } else if (u.role !== "LOGISTICS" && lvl < 65) {
    // Collection endpoints must filter in SQL. There is no single operation to
    // authorize here, and access is limited to assigned or created operations.
    q += " AND (o.responsible_username=? OR o.created_by=?)";
    p.push(u.username, u.username);
  }

  if (status)                        { q += " AND o.status=?";               p.push(status); }
  if (client_id  && lvl >= 45)       { q += " AND o.client_id=?";            p.push(client_id); }
  if (responsible && lvl >= 45)      { q += " AND o.responsible_username=?"; p.push(responsible); }
  q += " ORDER BY o.id DESC LIMIT 200";
  res.json(db.prepare(q).all(...p));
});

// ── OPERATION DETAIL ──────────────────────────────────────────────────────────

router.get("/:id", ver20, (req, res) => {
  const u   = req.user;
  const lvl = roleLevel(u.role);
  const op  = db.prepare(
    `SELECT o.*, c.name as client_name FROM logistics_ops o
     LEFT JOIN clients c ON c.id=o.client_id WHERE o.id=?`
  ).get(req.params.id);
  if (!op) return res.status(404).json({ error: "Operación no encontrada" });

  if (lvl < 40) {
    // ALCANCE GLOBAL A PROPOSITO: busca a alguien por su NOMBRE DE USUARIO, que es
  // único en todo el sistema. Es resolver una identidad, no recorrer un
  // directorio: quien pregunta ya tiene el nombre exacto.
  const userRow = db.prepare("SELECT linked_client_id FROM users WHERE username=?").get(u.username);
    if (!userRow?.linked_client_id || userRow.linked_client_id !== op.client_id)
      return res.status(403).json({ error: "Acceso denegado" });
    if (["PREPARACION","DOCUMENTOS"].includes(op.status))
      return res.status(403).json({ error: "Acceso denegado" });
  }

  const voyage = db.prepare(
    `SELECT v.*, p1.name pol_name, p2.name pod_name
     FROM logistics_voyages v
     LEFT JOIN op_ports p1 ON p1.id=v.pol_port_id
     LEFT JOIN op_ports p2 ON p2.id=v.pod_port_id
     WHERE v.op_id=?`
  ).get(op.id);
  const containers  = db.prepare("SELECT * FROM logistics_containers  WHERE op_id=? ORDER BY id").all(op.id);
  const milestones  = db.prepare("SELECT * FROM logistics_milestones  WHERE op_id=? ORDER BY id").all(op.id);
  const incidents   = db.prepare("SELECT * FROM logistics_incidents   WHERE op_id=? ORDER BY reported_at DESC").all(op.id);
  const assignments = db.prepare(
    `SELECT a.*, p.name provider_name, p.type provider_type
     FROM logistics_assignments a JOIN logistics_providers p ON p.id=a.provider_id WHERE a.op_id=?`
  ).all(op.id);
  // GOS-237 · El filtro se DERIVA ACÁ por el padre, aunque la operación ya se
  // leyó acotada en el middleware: subir el tope de la deuda del detector para
  // que esto pase sería aflojar el detector, que es lo contrario de usarlo.
  const tasks = lvl >= 40
    ? db.prepare(`SELECT t.* FROM tasks t
        JOIN logistics_op_tasks lot ON lot.task_id = t.id
        JOIN logistics_ops lo ON lo.id = lot.op_id
        WHERE lot.op_id = ? AND lo.organization_id IS ?`)
        .all(op.id, op.organization_id ?? null)
    : [];
  const audit = lvl >= 45
    ? db.prepare("SELECT * FROM logistics_audit WHERE op_id=? ORDER BY created_at DESC").all(op.id)
    : [];

  if (lvl < 40) {
    return res.json({
      id: op.id, operation_number: op.operation_number, status: op.status,
      product_name: op.product_name, quantity: op.quantity, unit: op.unit,
      incoterm: op.incoterm, origin_country: op.origin_country, destination_country: op.destination_country,
      estimated_delivery_date: op.estimated_delivery_date, actual_delivery_date: op.actual_delivery_date,
      voyage: voyage ? {
        vessel_name: voyage.vessel_name, etd: voyage.etd, eta: voyage.eta, ata: voyage.ata,
        pol_name: voyage.pol_name, pod_name: voyage.pod_name, bl_number: voyage.bl_number,
      } : null,
      containers: containers.map(c => ({
        container_number: c.container_number, container_type: c.container_type, gross_weight_kg: c.gross_weight_kg,
      })),
      milestones: milestones.filter(m => m.status === "COMPLETED").map(m => ({
        milestone_label: m.milestone_label, actual_date: m.actual_date,
      })),
      incidents: incidents.filter(i => i.severity !== "LOW").map(i => ({
        type: i.type, description: i.description, status: i.status, reported_at: i.reported_at,
      })),
    });
  }

  res.json({ ...op, voyage, containers, milestones, incidents, assignments, tasks, audit });
});

// ── CREATE OPERATION ──────────────────────────────────────────────────────────

router.post("/", crear40, (req, res) => {
  const u = req.user;
  if (u.role === "CLIENT" || u.role === "SUPPLIER")
    return res.status(403).json({ error: "Acceso denegado" });

  const {
    quote_id, doc_id, source_type, client_id, product_code, product_name,
    quantity, unit, incoterm, origin_country, destination_country, currency,
    responsible_username, estimated_start_date,
  } = req.body;

  if (!source_type)                          return res.status(400).json({ error: "source_type es obligatorio" });
  if (!origin_country || !destination_country) return res.status(400).json({ error: "origen y destino son obligatorios" });

  // Se ESCRIBE y se cuenta: contar por una columna en nulo da una serie
  // compartida con el nombre de la empresa encima. Defecto de GOS-128.
  const empresa = tenant.organizacionParaNumerar(req);
  const opNumber = nextOpNumber(empresa);
  const r = db.prepare(
    `INSERT INTO logistics_ops
     (operation_number,status,quote_id,doc_id,source_type,client_id,product_code,product_name,
      quantity,unit,incoterm,origin_country,destination_country,currency,responsible_username,
      estimated_start_date,created_by,organization_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    opNumber,"PREPARACION",quote_id||null,doc_id||null,source_type,client_id||null,
    product_code||null,product_name||null,quantity||null,unit||null,incoterm||null,
    origin_country,destination_country,currency||"USD",
    responsible_username||u.username,estimated_start_date||null,u.username,empresa
  );

  const opId = r.lastInsertRowid;
  opAudit(opId,"CREATED",u.username,u.role,null,{ status:"PREPARACION",operation_number:opNumber },"Operación creada");
  res.status(201).json({ id: opId, operation_number: opNumber });
});

// ── CHANGE STATUS ─────────────────────────────────────────────────────────────

router.patch("/:id/status", editar42, requireManagedOperation, (req, res) => {
  const u  = req.user;
  if (u.role === "CLIENT" || u.role === "SUPPLIER")
    return res.status(403).json({ error: "Acceso denegado" });

  const op = req.logisticsOp;

  const { status, reason } = req.body;
  const VALID = ["PREPARACION","DOCUMENTOS","BOOKING","CARGA","EN_TRANSITO","ARRIBO","NACIONALIZACION","ENTREGA","CERRADA","CANCELADA"];
  if (!VALID.includes(status)) return res.status(400).json({ error: "Estado inválido" });
  if (!STATUS_TRANSITIONS[op.status]?.includes(status)) return res.status(409).json({ error: `Transición no permitida: ${op.status} a ${status}` });
  if (status === "CERRADA") {
    // ALCANCE COMPROBADO ARRIBA: requireManagedOperation leyó la operación
    // acotada por empresa, y este conteo cuelga de `lot.op_id`, así que no
    // puede alcanzar tareas de otra empresa. Y acotarlo además por la tarea
    // sería PEOR: una tarea de la operación que quedara sin atribuir dejaría
    // de contar, y la operación se podría cerrar con trabajo pendiente.
    const openTasks = db.prepare(`SELECT COUNT(*) AS count FROM tasks t
      JOIN logistics_op_tasks lot ON lot.task_id = t.id
      JOIN logistics_ops lo ON lo.id = lot.op_id
      WHERE lot.op_id = ? AND lo.organization_id IS ?
      AND t.status NOT IN ('completed','approved','rejected')`)
      .get(op.id, op.organization_id ?? null).count;
    if (openTasks) return res.status(409).json({ error: "No se puede cerrar una operación con tareas logísticas pendientes" });
  }

  const extra = [];
  const eVals = [];
  if (status === "CERRADA")   { extra.push("closed_at=?");    eVals.push(new Date().toISOString()); }
  if (status === "CANCELADA") { extra.push("cancelled_at=?","cancellation_reason=?"); eVals.push(new Date().toISOString(), reason||null); }

  const setStr = ["status=?","updated_at=datetime('now')", ...extra].join(",");
  const changeStatus = db.transaction(() => {
    db.prepare(`UPDATE logistics_ops SET ${setStr} WHERE id=?`).run(status, ...eVals, op.id);
    autoCreateTasks(op.id, status, u.id);
    opAudit(op.id,"STATUS_CHANGED",u.username,u.role,{ status:op.status },{ status },reason||null);
  });
  try { changeStatus(); }
  catch (error) {
    console.error("[operations-logistics] status transaction failed:", error.message);
    return res.status(500).json({ error: "No fue posible actualizar el estado de la operación" });
  }

  res.json({ ok: true, status });
});

// ── UPDATE FIELDS ─────────────────────────────────────────────────────────────

router.patch("/:id", editar42, requireManagedOperation, (req, res) => {
  const u = req.user;
  if (u.role === "CLIENT" || u.role === "SUPPLIER")
    return res.status(403).json({ error: "Acceso denegado" });
  const op = req.logisticsOp;

  const ALLOWED = ["responsible_username","estimated_start_date","estimated_delivery_date","actual_delivery_date","product_name","product_code","quantity","unit"];
  const fields = []; const vals = [];
  for (const k of ALLOWED) {
    if (req.body[k] !== undefined) { fields.push(`${k}=?`); vals.push(req.body[k]); }
  }
  if (!fields.length) return res.status(400).json({ error: "Nada que actualizar" });
  fields.push("updated_at=datetime('now')");
  // GOS-252 · La escritura deriva su propio filtro. `requireManagedOperation` ya
  // acotó la lectura, y una guarda vecina se borra en un refactor sin que nada
  // avise: entre los campos editables está `quantity`, que es la cantidad de la
  // operación.
  const cambioOp = db.prepare(`UPDATE logistics_ops SET ${fields.join(",")}
    WHERE id=? AND (? = 1 OR organization_id = ?)`).run(...vals, op.id, ...paramsDeOrganizacion(req));
  if (!cambioOp.changes) return res.status(404).json({ error: "Operación no encontrada" });
  opAudit(op.id,"UPDATED",u.username,u.role,null,req.body,null);
  res.json({ ok: true });
});

// ── VOYAGE ────────────────────────────────────────────────────────────────────

router.post("/:id/voyage", crear42, requireManagedOperation, (req, res) => {
  const u  = req.user;
  const op = req.logisticsOp;

  const {
    naviera_id, vessel_name, imo_number, voyage_number, booking_number, booking_date,
    pol_port_id, pod_port_id, etd, eta, bl_number, bl_type, bl_date,
    freight_agent_id, port_agent_id, notes,
  } = req.body;

  // ALCANCE COMPROBADO ARRIBA: operacion-logistica-de-la-empresa
  //
  // `requireManagedOperation` trajo la operación con el filtro de empresa
  // puesto y responde 404 si es de otra, así que `op.id` NO viene crudo de la
  // petición. Y cada sentencia de abajo lleva además `op_id` —o el id que salió
  // de una lectura por `op_id`—, así que el hijo tiene que ser de ESA
  // operación: un id de contenedor, hito o novedad de otra empresa no casa.
  const existing = db.prepare("SELECT id FROM logistics_voyages WHERE op_id=?").get(op.id);
  let voyageId;
  if (existing) {
    db.prepare(
      `UPDATE logistics_voyages SET naviera_id=?,vessel_name=?,imo_number=?,voyage_number=?,
       booking_number=?,booking_date=?,pol_port_id=?,pod_port_id=?,etd=?,eta=?,
       bl_number=?,bl_type=?,bl_date=?,freight_agent_id=?,port_agent_id=?,notes=?,
       updated_at=datetime('now')
       WHERE id=? AND op_id IN (SELECT o.id FROM logistics_ops o
         WHERE o.id = ? AND (? = 1 OR o.organization_id = ?))`
    ).run(
      naviera_id||null,vessel_name||null,imo_number||null,voyage_number||null,
      booking_number||null,booking_date||null,pol_port_id||null,pod_port_id||null,
      etd||null,eta||null,bl_number||null,bl_type||null,bl_date||null,
      freight_agent_id||null,port_agent_id||null,notes||null,
      existing.id, op.id, ...paramsDeOrganizacion(req)
    );
    voyageId = existing.id;
  } else {
    const r = db.prepare(
      `INSERT INTO logistics_voyages
       (op_id,naviera_id,vessel_name,imo_number,voyage_number,booking_number,booking_date,
        pol_port_id,pod_port_id,etd,eta,bl_number,bl_type,bl_date,freight_agent_id,port_agent_id,notes,created_by)
       SELECT o.id,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM logistics_ops o
        WHERE o.id = ? AND (? = 1 OR o.organization_id = ?)`
    ).run(
      naviera_id||null,vessel_name||null,imo_number||null,voyage_number||null,
      booking_number||null,booking_date||null,pol_port_id||null,pod_port_id||null,
      etd||null,eta||null,bl_number||null,bl_type||null,bl_date||null,
      freight_agent_id||null,port_agent_id||null,notes||null,u.username,
      op.id, ...paramsDeOrganizacion(req)
    );
    if (!r.changes) return res.status(404).json({ error: "Operación no encontrada" });
    voyageId = r.lastInsertRowid;
  }
  opAudit(op.id,"VOYAGE_UPDATED",u.username,u.role,null,{ booking_number,etd,eta,bl_number },null);
  res.json({ ok: true, voyage_id: voyageId });
});

// ── CONTAINERS ────────────────────────────────────────────────────────────────

router.post("/:id/containers", crear42, requireManagedOperation, (req, res) => {
  const u  = req.user;
  const op = req.logisticsOp;
  const { container_number, container_type, seal_number, gross_weight_kg, vgm_kg, vgm_date, vgm_method, voyage_id, notes } = req.body;
  if (!container_number) return res.status(400).json({ error: "container_number es obligatorio" });
  // ─── GOS-246 · EL VGM ES UN PESO QUE SE DECLARA POR LEY ───────────────────
  //
  // El VGM —masa bruta verificada— es obligatorio desde el Convenio SOLAS: sin
  // él la naviera NO EMBARCA el contenedor, y el que se declara es el que la
  // terminal usa para estibar el buque. Las dos cifras entraban crudas, así que
  // un VGM de 28.000 kg tecleado «28.000» se guardaba como 28.
  //
  // Lo que eso significa no es un número feo en una pantalla: la terminal
  // estiba el buque con los pesos declarados, y un contenedor que pesa mil
  // veces más de lo declarado cambia la estabilidad del barco. Es la razón por
  // la que el VGM existe.
  // ALCANCE COMPROBADO ARRIBA: operacion-logistica-de-la-empresa
  //
  // `requireManagedOperation` trajo la operación con el filtro de empresa
  // puesto y responde 404 si es de otra, así que `op.id` NO viene crudo de la
  // petición. Y cada sentencia de abajo lleva además `op_id` —o el id que salió
  // de una lectura por `op_id`—, así que el hijo tiene que ser de ESA
  // operación: un id de contenedor, hito o novedad de otra empresa no casa.
  const numCt = cifrasDelCuerpo(req.body, { gross_weight_kg: {}, vgm_kg: {} });
  if (!numCt.ok) return res.status(400).json(numCt.error);
  const r = db.prepare(
    `INSERT INTO logistics_containers
     (op_id,voyage_id,container_number,container_type,seal_number,gross_weight_kg,vgm_kg,vgm_date,vgm_method,notes)
     SELECT o.id,?,?,?,?,?,?,?,?,? FROM logistics_ops o
      WHERE o.id = ? AND (? = 1 OR o.organization_id = ?)`
  ).run(voyage_id||null,container_number,container_type||null,seal_number||null,numCt.vals.gross_weight_kg,numCt.vals.vgm_kg,vgm_date||null,vgm_method||null,notes||null,
        op.id, ...paramsDeOrganizacion(req));
  opAudit(op.id,"CONTAINER_ADDED",u.username,u.role,null,{ container_number,container_type },null);
  res.status(201).json({ id: r.lastInsertRowid });
});

router.patch("/:id/containers/:cid", editar42, requireManagedOperation, (req, res) => {
  const u = req.user;
  const { seal_number, gross_weight_kg, vgm_kg, vgm_date, vgm_method, inspection_required, inspection_date, inspection_result, inspection_agency } = req.body;
  // ─── GOS-252 · LO QUE MI PROPIO BARRIDO DE CIFRAS SE DEJÓ ─────────────────
  //
  // En GOS-246 cerré el VGM del ALTA del contenedor y no toqué la EDICIÓN, que
  // es la puerta de atrás del alta y que yo mismo cerré en otros cuatro
  // módulos del mismo barrido. Acá se me pasó.
  //
  // El VGM es la masa bruta verificada que se declara por ley (SOLAS): la
  // terminal estiba el buque con ella, así que un contenedor que pesa mil veces
  // más de lo declarado cambia la estabilidad del barco.
  const numCtP = cifrasDelCuerpo(req.body, { gross_weight_kg: {}, vgm_kg: {} });
  if (!numCtP.ok) return res.status(400).json(numCtP.error);
  // ALCANCE COMPROBADO ARRIBA: contenedor-de-la-operacion
  db.prepare(
    `UPDATE logistics_containers SET
     seal_number=COALESCE(?,seal_number), gross_weight_kg=COALESCE(?,gross_weight_kg),
     vgm_kg=COALESCE(?,vgm_kg), vgm_date=COALESCE(?,vgm_date), vgm_method=COALESCE(?,vgm_method),
     inspection_required=COALESCE(?,inspection_required), inspection_date=COALESCE(?,inspection_date),
     inspection_result=COALESCE(?,inspection_result), inspection_agency=COALESCE(?,inspection_agency)
     WHERE id=? AND op_id IN (SELECT o.id FROM logistics_ops o
       WHERE o.id = ? AND (? = 1 OR o.organization_id = ?))`
  ).run(seal_number,numCtP.vals.gross_weight_kg,numCtP.vals.vgm_kg,vgm_date,vgm_method,inspection_required,inspection_date,inspection_result,inspection_agency,
        req.params.cid, req.params.id, ...paramsDeOrganizacion(req));
  opAudit(parseInt(req.params.id,10),"CONTAINER_UPDATED",u.username,u.role,null,req.body,null);
  res.json({ ok: true });
});

// ── MILESTONES ────────────────────────────────────────────────────────────────

router.post("/:id/milestones", crear42, requireManagedOperation, (req, res) => {
  const u  = req.user;
  const op = req.logisticsOp;
  const { milestone_key, milestone_label, planned_date, actual_date, responsible_username, evidence_note, status } = req.body;
  if (!milestone_key || !milestone_label) return res.status(400).json({ error: "milestone_key y milestone_label son obligatorios" });
  const r = db.prepare(
    `INSERT INTO logistics_milestones
     (op_id,milestone_key,milestone_label,planned_date,actual_date,responsible_username,evidence_note,status)
     SELECT o.id,?,?,?,?,?,?,? FROM logistics_ops o
      WHERE o.id = ? AND (? = 1 OR o.organization_id = ?)`
  ).run(milestone_key,milestone_label,planned_date||null,actual_date||null,responsible_username||u.username,evidence_note||null,status||"PENDING",
        op.id, ...paramsDeOrganizacion(req));
  opAudit(op.id,"MILESTONE_ADDED",u.username,u.role,null,{ milestone_key,milestone_label,planned_date },null);
  res.status(201).json({ id: r.lastInsertRowid });
});

router.patch("/:id/milestones/:mid", editar42, requireManagedOperation, (req, res) => {
  const u = req.user;
  const { actual_date, status, evidence_note, delay_days } = req.body;
  // GOS-252 · Los días de atraso del hito entran en el indicador de
  // cumplimiento de la operación y en lo que se le explica al cliente.
  const numHi = cifrasDelCuerpo(req.body, { delay_days: { permitirCero: true } });
  if (!numHi.ok) return res.status(400).json(numHi.error);
  // ALCANCE COMPROBADO ARRIBA: hito-de-la-operacion
  db.prepare(
    `UPDATE logistics_milestones SET
     actual_date=COALESCE(?,actual_date), status=COALESCE(?,status),
     evidence_note=COALESCE(?,evidence_note), delay_days=COALESCE(?,delay_days),
     updated_at=datetime('now')
     WHERE id=? AND op_id IN (SELECT o.id FROM logistics_ops o
       WHERE o.id = ? AND (? = 1 OR o.organization_id = ?))`
  ).run(actual_date,status,evidence_note,numHi.vals.delay_days,
        req.params.mid, req.params.id, ...paramsDeOrganizacion(req));
  opAudit(parseInt(req.params.id,10),"MILESTONE_UPDATED",u.username,u.role,null,{ status,actual_date },null);
  res.json({ ok: true });
});

// ── INCIDENTS ─────────────────────────────────────────────────────────────────

router.post("/:id/incidents", crear40, requireManagedOperation, (req, res) => {
  const u = req.user;
  if (u.role === "CLIENT" || u.role === "SUPPLIER")
    return res.status(403).json({ error: "Acceso denegado" });
  const op = req.logisticsOp;
  const { type, severity, description } = req.body;
  if (!type || !description) return res.status(400).json({ error: "type y description son obligatorios" });
  const r = db.prepare(
    `INSERT INTO logistics_incidents (op_id,type,severity,description,reported_by)
     SELECT o.id,?,?,?,? FROM logistics_ops o
      WHERE o.id = ? AND (? = 1 OR o.organization_id = ?)`
  ).run(type,severity||"MEDIUM",description,u.username,
        op.id, ...paramsDeOrganizacion(req));
  opAudit(op.id,"INCIDENT_REPORTED",u.username,u.role,null,{ type,severity,description },null);
  res.status(201).json({ id: r.lastInsertRowid });
});

router.patch("/:id/incidents/:iid", editar42, requireManagedOperation, (req, res) => {
  const u = req.user;
  const { status, resolution } = req.body;
  const resolved_at = (status === "RESOLVED" || status === "CLOSED") ? new Date().toISOString() : null;
  db.prepare(
    `UPDATE logistics_incidents SET status=COALESCE(?,status),resolution=COALESCE(?,resolution),
     resolved_at=COALESCE(?,resolved_at)
     WHERE id=? AND op_id IN (SELECT o.id FROM logistics_ops o
       WHERE o.id = ? AND (? = 1 OR o.organization_id = ?))`
  ).run(status,resolution,resolved_at,
        req.params.iid, req.params.id, ...paramsDeOrganizacion(req));
  opAudit(parseInt(req.params.id,10),"INCIDENT_UPDATED",u.username,u.role,null,{ status,resolution },null);
  res.json({ ok: true });
});

// ── ASSIGNMENTS ───────────────────────────────────────────────────────────────

router.post("/:id/assignments", crear45, requireManagedOperation, (req, res) => {
  const u  = req.user;
  const op = req.logisticsOp;
  const { provider_id, role, notes } = req.body;
  if (!provider_id || !role) return res.status(400).json({ error: "provider_id y role son obligatorios" });
  const r = db.prepare(
    `INSERT INTO logistics_assignments (op_id,provider_id,role,assigned_by,notes)
     SELECT o.id,?,?,?,? FROM logistics_ops o
      WHERE o.id = ? AND (? = 1 OR o.organization_id = ?)`
  ).run(provider_id,role,u.username,notes||null,
        op.id, ...paramsDeOrganizacion(req));
  opAudit(op.id,"PROVIDER_ASSIGNED",u.username,u.role,null,{ provider_id,role },null);
  res.status(201).json({ id: r.lastInsertRowid });
});

module.exports = router;
