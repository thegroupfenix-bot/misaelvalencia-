"use strict";
const express = require("express");
const db = require("../db/database");
const consecutivo = require("../services/consecutivo");
const tenant = require("../services/tenantScope");
const { bitacora } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const { authenticate } = require("../middleware/auth");
const { requireLevel, DIRECTORS, ROLE_LEVEL } = require("../middleware/rbac");
const ds = require("../services/dataScope");
const au = require("../services/authority");
const { requirePermOrLevel } = require("../services/permissionAccess");

const router = express.Router();
router.use(authenticate);

// ─── Valid operation status state machine ─────────────────────────────────────
// Only listed transitions are permitted. Terminals have no outgoing transitions.
const OP_STATUS_TRANSITIONS = {
  DRAFT:        ["NEGOTIATING", "CANCELLED"],
  NEGOTIATING:  ["ACTIVE", "CANCELLED"],
  ACTIVE:       ["NEGOTIATING", "PENDING_DOCS", "CANCELLED"],
  PENDING_DOCS: ["ACTIVE", "SIGNED", "CANCELLED"],
  SIGNED:       ["SHIPPED", "CANCELLED"],
  SHIPPED:      ["COMPLETED", "CANCELLED"],
  COMPLETED:    [],  // terminal
  CANCELLED:    [],  // terminal
};

// GOS-131 · La empresa entra en la serie, y acá NO es cosmético: este código
// es la LLAVE PRIMARIA de `operations`. Con la serie compartida, la cuarta
// exportación de animales vivos de Brasil de la segunda empresa choca con la de
// la primera y el alta REVIENTA. No es un código feo: es una operación que no
// se puede crear.
//
// Los códigos ya emitidos se quedan como están: la serie nueva lleva otro
// prefijo, así que el `LIKE` no los ve y ninguno se renumera. Es la misma
// disciplina que el comentario de abajo ya defendía.
function genOperationId(category, origin, organizationId) {
  const codes = {
    LIVE_ANIMALS: "AV", FROZEN_MEAT: "CM", COMMODITIES: "GR",
    OILS: "AC", FRUIT_PRODUCTS: "FR", EGGS: "HV",
  };
  const originCodes = { Brazil: "BR", Uruguay: "UY", Colombia: "CO", Argentina: "AR", Chile: "CL", USA: "US" };
  const cat  = codes[category] || "OP";
  const orig = originCodes[origin] || "XX";
  // ─── GOS-75 · Un consecutivo de verdad, no un conteo de filas ─────────────
  //
  // Era `COUNT(*) FROM operations` + 1. Eso no es un consecutivo, y tenía dos
  // consecuencias:
  //
  //   SI SE BORRA UNA OPERACIÓN, el siguiente código REPITE uno ya usado. El
  //   conteo baja y la serie no. Y `operations.id` es la llave primaria, así
  //   que el alta siguiente revienta contra la restricción con un error de
  //   base de datos en vez de emitir el código que sigue.
  //
  //   EL CONTEO ERA GLOBAL, así que el número no tenía relación con la serie
  //   del prefijo que lleva: la operación `BR-AV-2026-004` podía ser la
  //   primera exportación de animales vivos de Brasil del año.
  //
  // Ahora sale de `services/consecutivo.js`, que toma el MÁXIMO de la serie
  // —el prefijo y el año— en vez de contar filas. El formato no cambia:
  // mismo `ORIG-CAT-AÑO-NNN` con tres dígitos.
  //
  // LO QUE ESTO NO HACE, A PROPÓSITO
  //
  // No renumera nada. Los códigos ya emitidos se quedan como están y la serie
  // de cada prefijo arranca donde haya quedado, porque un código de operación
  // puede estar citado en correos y documentos. Renumerar es una decisión del
  // dueño y sigue preguntada en docs/COLA_DE_TRABAJO.md.
  //
  // Un prefijo que nunca se usó arranca en 001, que es lo correcto aunque se
  // vea «más bajo» que lo que daba el conteo global: no choca con nada, porque
  // el máximo se busca DENTRO de la serie.
  return consecutivo.porPrefijoYAnio(`${orig}-${cat}`, "operations", "id", 3,
    { organizationId });
}

// Helper: returns true if user can access this operation
// Directors+ see all; agents see only their own (assigned or created)
//
// GOS-24 · Las tres comprobaciones de nivel que quedan en este archivo NO se
// migraron al eje aditivo, y no es olvido. Ninguna decide si se entra a un
// endpoint; las tres son otra cosa:
//
//   1. Esta funcion y el filtro del listado deciden si alguien ve las
//      operaciones de OTROS o solo las propias. Es alcance de datos.
//   2. La comprobacion al actualizar decide si puede modificar una operacion
//      que no es suya. Tambien alcance.
//   3. La ultima permite a direccion saltarse la maquina de estados para
//      corregir. Esa es una regla de negocio —quien puede deshacer un estado
//      terminal— y no un permiso de modulo.
//
// Si usaran la union, conceder `operations.VER` para que alguien abra la
// pantalla le daria de paso las operaciones de toda la empresa, y conceder
// EDITAR le permitiria saltarse la maquina de estados. Son cosas distintas
// y unirlas seria decidir reglas que nadie me ha dicho. Quedan como pregunta
// en docs/COLA_DE_TRABAJO.md.
function canViewOperation(op, user) {
  if (DIRECTORS.has(user.role)) return true;
  if ((ROLE_LEVEL[user.role] || 0) >= 70) return true;
  return op.assigned_agent === user.id || op.created_by === user.id;
}

// GET /operations
router.get("/", (req, res) => {
  const { status, category, agent } = req.query;
  let q = `
    SELECT o.*,
           COALESCE(ua.name, ub.name) as agent_name,
           COALESCE(ua.username, ub.username) as agent_username,
           c.name as client_name
    FROM operations o
    LEFT JOIN users ua ON ua.id = o.assigned_agent
    LEFT JOIN users ub ON ub.id = o.created_by AND o.assigned_agent IS NULL
    LEFT JOIN clients c ON c.id = o.client_id
  `;
  const conditions = [];
  const params = [];
  if (status)   { conditions.push("o.status = ?");           params.push(status); }
  if (category) { conditions.push("o.product_category = ?"); params.push(category); }
  if (agent)    { conditions.push("o.assigned_agent = ?");   params.push(agent); }

  // GOS-34 · El alcance de datos decide si ve las de otros.
  //
  // Antes era el nivel 70 escrito a mano acá. El dueño confirmó que «quién ve
  // las operaciones de otros» es una pregunta aparte de «quién puede trabajar
  // en operaciones», así que ahora es un alcance concedible. Sin concesión
  // explícita sale del mismo nivel 70, o sea que nadie pierde nada.
  const filtro = ds.filtroSql(req.user, "operations", ["o.assigned_agent", "o.created_by"]);
  if (filtro.sql) {
    conditions.push(filtro.sql);
    params.push(...filtro.params);
  }

  if (conditions.length) q += " WHERE " + conditions.join(" AND ");
  q += " ORDER BY o.created_at DESC";
  res.json(db.prepare(q).all(...params));
});

// GET /operations/:id
router.get("/:id", (req, res) => {
  const op = db.prepare(`
    SELECT o.*,
           COALESCE(ua.name, ub.name) as agent_name,
           COALESCE(ua.username, ub.username) as agent_username,
           c.name as client_name
    FROM operations o
    LEFT JOIN users ua ON ua.id = o.assigned_agent
    LEFT JOIN users ub ON ub.id = o.created_by AND o.assigned_agent IS NULL
    LEFT JOIN clients c ON c.id = o.client_id
    WHERE o.id = ?
  `).get(req.params.id);

  if (!op) return res.status(404).json({ error: "Operación no encontrada" });

  if (!canViewOperation(op, req.user)) {
    return res.status(403).json({ error: "Acceso denegado" });
  }

  const docs = db.prepare("SELECT id, type, status, date FROM documents WHERE operation_id = ? ORDER BY date").all(req.params.id);
  res.json({ ...op, documents: docs });
});

// POST /operations
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
const crearOp = requirePermOrLevel("operations", "CREAR", 40);
const cambiarEstadoOp = requirePermOrLevel("operations", "EDITAR", 40);

router.post("/", crearOp, (req, res) => {
  const {
    product_category, product_detail, commercial_data,
    origin_country, destination_country, counterpart_country, incoterm, currency,
    shipment_qty, unit_type, unit_price,
    shipment_value, monthly_value, contract_value,
    delivery_frequency, num_shipments, contract_duration,
    client_id, assigned_agent,
    counterpart_name, product_name, notes, origin, destination,
  } = req.body;

  const cd  = commercial_data || {};
  const cat = product_category || cd.category;
  if (!cat) return res.status(400).json({ error: "Categoría de producto requerida" });

  const orig = origin_country || origin || null;
  const dest = destination_country || counterpart_country || destination || null;
  const cur  = currency || cd.currency || "USD";
  const sv   = shipment_value || cd.summary?.shipmentValue || null;
  const mv   = monthly_value  || cd.summary?.monthlyValue  || null;
  const cv   = contract_value || cd.summary?.contractValue || null;

  // Se ESCRIBE y se cuenta, por lo de GOS-128.
  const empresa = tenant.organizacionParaNumerar(req);
  const id = genOperationId(cat, orig, empresa);

  db.prepare(`
    INSERT INTO operations (
      id, status, product_category, product_detail, commercial_data,
      origin_country, destination_country, incoterm, currency,
      shipment_qty, unit_type, unit_price,
      shipment_value, monthly_value, contract_value,
      delivery_frequency, num_shipments, contract_duration,
      client_id, assigned_agent, created_by, organization_id
    ) VALUES (?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, cat,
    product_detail  ? JSON.stringify(product_detail)  : null,
    commercial_data ? JSON.stringify(commercial_data) : null,
    orig, dest,
    incoterm || cd.incoterm || "CFR", cur,
    shipment_qty || null, unit_type || cd.unitType || null, unit_price || cd.unitPrice || null,
    sv, mv, cv,
    delivery_frequency || cd.deliveryFrequency || null,
    num_shipments || cd.numShipments || null,
    contract_duration || cd.contractDuration || null,
    client_id || null, assigned_agent || req.user.id, req.user.id, empresa
  );

  try {
    db.prepare("UPDATE operations SET counterpart_name = ?, product_name = ?, notes = ? WHERE id = ?")
      .run(counterpart_name || null, product_name || null, notes || null, id);
  } catch (_) {}

  bitacora(req, { action: "operation_created", username: req.user.username, docId: id, ip: req.ip });

  res.status(201).json(db.prepare("SELECT * FROM operations WHERE id = ?").get(id));
});

// PATCH /operations/:id/status
router.patch("/:id/status", cambiarEstadoOp, (req, res) => {
  const { status } = req.body;
  if (!status || typeof status !== "string") {
    return res.status(400).json({ error: "status requerido" });
  }

  const normalized = status.toUpperCase().trim();
  if (!OP_STATUS_TRANSITIONS.hasOwnProperty(normalized)) {
    return res.status(400).json({
      error: `Estado inválido: "${normalized}". Estados válidos: ${Object.keys(OP_STATUS_TRANSITIONS).join(", ")}`,
    });
  }

  const op = db.prepare("SELECT id, status, assigned_agent, created_by FROM operations WHERE id = ?").get(req.params.id);
  if (!op) return res.status(404).json({ error: "Operación no encontrada" });

  // GOS-34 · Mismo alcance para modificar: si no ve las de otros, no las toca.
  if (!ds.veTodo(req.user, "operations")) {
    if (op.assigned_agent !== req.user.id && op.created_by !== req.user.id) {
      return res.status(403).json({ error: "Acceso denegado — solo puedes modificar tus propias operaciones" });
    }
  }

  const currentStatus = (op.status || "ACTIVE").toUpperCase();
  const allowed = OP_STATUS_TRANSITIONS[currentStatus] || [];

  // ─── GOS-34 · Saltarse la máquina de estados es AUTORIDAD, no alcance ─────
  //
  // Esta era la tercera de las tres preguntas que el nivel 70 decidía juntas, y
  // es de otra naturaleza: ver una operación ajena y deshacer un estado que ya
  // se declaró cerrado no se parecen en nada.
  //
  // Va por TEMIS. Iba a crear una autoridad nueva y al mirar el catálogo
  // resultó que ya estaba: `AUTORIZA_EXCEPCION`, descrita como «autoriza
  // apartarse de un procedimiento; es la autoridad que más rastro debe dejar,
  // porque es la que justifica lo que normalmente no se permite». Eso es
  // exactamente esto, así que no se agregó nada: dos autoridades para lo mismo
  // habrían hecho que conceder una no sirviera porque el código pregunta por la
  // otra.
  //
  // El nivel 70 se conserva como puerta heredada, igual que en todo lo demás de
  // hoy: quien la tenía sigue pudiendo, y ahora además se puede conceder a
  // quien corresponda sin ascenderlo.
  const puedeSaltarEstado =
    (ROLE_LEVEL[req.user.role] || 0) >= 70 ||
    au.authoritiesOf(req.user.id).some(a => a.authority_code === "AUTORIZA_EXCEPCION");

  if (!puedeSaltarEstado && !allowed.includes(normalized)) {
    return res.status(400).json({
      error: `Transición inválida: "${currentStatus}" → "${normalized}". Transiciones permitidas: ${allowed.join(", ") || "(ninguna — estado terminal)"}`,
    });
  }

  db.prepare("UPDATE operations SET status = ?, updated_at = datetime('now') WHERE id = ?")
    .run(normalized, req.params.id);

  bitacora(req, {
    action: `operation_status: ${currentStatus} → ${normalized}`,
    username: req.user.username,
    docId: req.params.id,
    ip: req.ip
  });

  res.json({ ok: true, id: req.params.id, status: normalized });
});

module.exports = router;
