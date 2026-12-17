"use strict";
const express = require("express");
const db = require("../db/database");
const consecutivo = require("../services/consecutivo");
const tenant = require("../services/tenantScope");
const { bitacora, cifrasDelCuerpo } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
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
// ─── GOS-228 · EL ALCANCE DE EMPRESA, que acá faltaba ───────────────────────
//
// `operations` es la tabla del negocio: cliente, producto, cantidad, precio
// unitario y VALOR DEL CONTRATO. Es lo que una empresa no le muestra a otra ni
// dentro del mismo grupo.
//
// La escritura estampaba la empresa y NINGUNA lectura la filtraba. Y el agujero
// más grande estaba acá: `canViewOperation` devolvía «sí» a cualquier director
// y a cualquier rol de nivel 70 o más **sin mirar la empresa**, así que un
// director de una empresa del grupo leía el valor de contrato de otra con solo
// pedir el número.
//
// EL RANGO NO ES LA FRONTERA. Son dos cosas distintas y las dos hacen falta:
// el nivel dice cuánto alcanza alguien DENTRO de su empresa; la empresa dice
// hasta dónde llega. Por eso el filtro de empresa va PRIMERO y el de alcance de
// datos —de qué agente es— queda intacto: nadie pierde lo que ya tenía dentro
// de la suya.
//
// Falla cerrado: un usuario cuya empresa no se resuelve está mal configurado,
// no es un administrador del grupo.
function filtroDeEmpresa(req, alias = "o") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  return { ok: true, sql: f.sql || "1=1", params: f.args || [] };
}

function canViewOperation(op, user) {
  if (DIRECTORS.has(user.role)) return true;
  if ((ROLE_LEVEL[user.role] || 0) >= 70) return true;
  return op.assigned_agent === user.id || op.created_by === user.id;
}

// GET /operations
router.get("/", (req, res) => {
  // GOS-446 · `client_id` entra acá porque la pantalla ya lo mandaba y la ruta
  // lo ignoraba: la ficha de un cliente pedía SUS operaciones y recibía las de
  // todos, así que mostraba embarques de otro cliente bajo este nombre. No era
  // un dato de más: era un dato atribuido a quien no es.
  const { status, category, agent, client_id } = req.query;

  // La empresa PRIMERO: es una frontera, no una concesión.
  const emp = filtroDeEmpresa(req);
  if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });

  // EL FILTRO VA ESCRITO EN LA CONSULTA, no armado en un arreglo. La detectora
  // de fugas lee el TEXTO de la consulta, y un filtro que llega interpolado le
  // resulta invisible: marcó esta ruta y tiene razón en exigir que se vea. La
  // forma `(? = 1 OR o.organization_id = ?)` es la que deja el nombre de la
  // columna A LA VISTA y sigue dejando pasar al operador de plataforma, que
  // cruza empresas a propósito.
  const cruza = emp.sql === "1=1" ? 1 : 0;
  const idEmpresa = cruza ? null : emp.params[0];

  let q = `
    SELECT o.*,
           COALESCE(ua.name, ub.name) as agent_name,
           COALESCE(ua.username, ub.username) as agent_username,
           c.name as client_name
    FROM operations o
    LEFT JOIN users ua ON ua.id = o.assigned_agent
    LEFT JOIN users ub ON ub.id = o.created_by AND o.assigned_agent IS NULL
    LEFT JOIN clients c ON c.id = o.client_id
    WHERE (? = 1 OR o.organization_id = ?)
  `;
  const conditions = [];
  const params = [cruza, idEmpresa];
  if (status)   { conditions.push("o.status = ?");           params.push(status); }
  if (category) { conditions.push("o.product_category = ?"); params.push(category); }
  if (agent)    { conditions.push("o.assigned_agent = ?");   params.push(agent); }
  if (client_id) { conditions.push("o.client_id = ?");        params.push(Number(client_id)); }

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

  if (conditions.length) q += " AND " + conditions.join(" AND ");
  q += " ORDER BY o.created_at DESC";
  res.json(db.prepare(q).all(...params));
});

// GET /operations/:id
router.get("/:id", (req, res) => {
  const emp = filtroDeEmpresa(req);
  if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });
  const op = db.prepare(`
    SELECT o.*,
           COALESCE(ua.name, ub.name) as agent_name,
           COALESCE(ua.username, ub.username) as agent_username,
           c.name as client_name
    FROM operations o
    LEFT JOIN users ua ON ua.id = o.assigned_agent
    LEFT JOIN users ub ON ub.id = o.created_by AND o.assigned_agent IS NULL
    LEFT JOIN clients c ON c.id = o.client_id
    WHERE o.id = ? AND ${emp.sql}
  `).get(req.params.id, ...emp.params);

  // 404 y no 403 para lo ajeno: si el número de otra empresa respondiera 403 y
  // el inexistente 404, la diferencia ya diría que esa operación existe —y con
  // el número en la mano, de quién es—.
  if (!op) return res.status(404).json({ error: "Operación no encontrada" });

  if (!canViewOperation(op, req.user)) {
    return res.status(403).json({ error: "Acceso denegado" });
  }

  // GOS-233 · El filtro va acá dentro aunque la operación ya se leyó acotada
  // unas líneas arriba: la guarda vecina se borra en un refactor. Se deriva por
  // la propia columna del documento, que existe desde GOS-232.
  const docs = db.prepare(`SELECT id, type, status, date FROM documents
    WHERE operation_id = ? AND (? = 1 OR organization_id = ? OR organization_id IS NULL)
    ORDER BY date`)
    .all(req.params.id, emp.sql === "1=1" ? 1 : 0,
         emp.sql === "1=1" ? null : emp.params[0]);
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
  // ─── GOS-246 · LAS SEIS CIFRAS DE LA OPERACIÓN ────────────────────────────
  //
  // `contract_value` es el valor del contrato: de él salen el anticipo, la
  // cartera y el margen. Entraba crudo, así que un contrato de 2.400.000
  // tecleado con separador de miles se guardaba como 2,4 —y el anticipo del
  // 30 % que se le cobra al cliente, como 0,72—.
  //
  // El `||` de las tres líneas de abajo tampoco ayudaba: `"2.400.000" || x` es
  // la cadena, que entra tal cual en una columna REAL por afinidad de SQLite.
  //
  // Las cifras del resumen comercial (`cd.summary`) se leen IGUAL: llegan en el
  // mismo cuerpo, en un objeto anidado, y el middleware que acepta las dos
  // convenciones solo toca el primer nivel. Un cuerpo que manda el valor ahí
  // adentro entraría por el lado si solo se validara el nivel de arriba.
  const numO = cifrasDelCuerpo(req.body, {
    shipment_qty: {}, unit_price: {}, shipment_value: {},
    monthly_value: {}, contract_value: {}, num_shipments: {},
  });
  if (!numO.ok) return res.status(400).json(numO.error);
  const numR = cifrasDelCuerpo(cd.summary || {}, {
    shipmentValue: {}, monthlyValue: {}, contractValue: {},
  });
  if (!numR.ok) return res.status(400).json(numR.error);
  // Y las dos del nivel de arriba del resumen comercial, que eran los otros dos
  // respaldos. Las leo con el mismo lector en vez de con `Number(...)`: poner
  // una conversión cruda como respaldo del lector es dejar la puerta abierta al
  // lado de la puerta cerrada.
  const numC2 = cifrasDelCuerpo(cd, { unitPrice: {}, numShipments: {} });
  if (!numC2.ok) return res.status(400).json(numC2.error);

  const sv   = numO.vals.shipment_value ?? numR.vals.shipmentValue ?? null;
  const mv   = numO.vals.monthly_value  ?? numR.vals.monthlyValue  ?? null;
  const cv   = numO.vals.contract_value ?? numR.vals.contractValue ?? null;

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
    numO.vals.shipment_qty, unit_type || cd.unitType || null,
    numO.vals.unit_price ?? numC2.vals.unitPrice,
    sv, mv, cv,
    delivery_frequency || cd.deliveryFrequency || null,
    numO.vals.num_shipments ?? numC2.vals.numShipments,
    contract_duration || cd.contractDuration || null,
    client_id || null, assigned_agent || req.user.id, req.user.id, empresa
  );

  try {
    // El filtro va acá dentro aunque la fila se acabe de crear con la empresa
    // del actor: una escritura abierta en medio de un archivo acotado es la que
    // alguien copia para otra cosa. Lo pidió la detectora de fugas.
    db.prepare(`UPDATE operations SET counterpart_name = ?, product_name = ?,
      notes = ? WHERE id = ? AND organization_id IS ?`)
      .run(counterpart_name || null, product_name || null, notes || null, id, empresa);
  } catch (_) {}

  bitacora(req, { action: "operation_created", username: req.user.username, docId: id, ip: req.ip });

  // La fila es propia por construcción —se acaba de insertar con la empresa del
  // actor— y el filtro va igual: una consulta abierta en medio de un archivo
  // acotado es la que alguien copia para otra cosa.
  const empC = filtroDeEmpresa(req, "");
  res.status(201).json(empC.ok
    ? db.prepare(`SELECT * FROM operations WHERE id = ? AND ${empC.sql}`)
        .get(id, ...empC.params)
    : db.prepare("SELECT * FROM operations WHERE id = ? AND organization_id IS ?")
        .get(id, null));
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

  // GOS-228 · Acá la fuga era PEOR que leer: sin el filtro de empresa, una
  // empresa del grupo podía CAMBIARLE EL ESTADO a la operación de otra —
  // pasarla a CANCELLED, o a SHIPPED, sobre un embarque que no es suyo—. El
  // filtro va dentro de la consulta, no en una guarda vecina.
  const empE = filtroDeEmpresa(req, "");
  if (!empE.ok) return res.status(403).json({ error: empE.error, detail: empE.detail });
  const op = db.prepare(`SELECT id, status, assigned_agent, created_by
    FROM operations WHERE id = ? AND ${empE.sql}`)
    .get(req.params.id, ...empE.params);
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

  // La escritura deriva su propio filtro y no se apoya en la lectura acotada de
  // arriba: la guarda vecina se borra en un refactor y el UPDATE queda abierto
  // sin que nada avise.
  const cruzaE = empE.sql === "1=1" ? 1 : 0;
  const cambio = db.prepare(`UPDATE operations
    SET status = ?, updated_at = datetime('now')
    WHERE id = ? AND (? = 1 OR organization_id = ?)`)
    .run(normalized, req.params.id, cruzaE, cruzaE ? null : empE.params[0]);
  if (!cambio.changes) {
    return res.status(404).json({ error: "Operación no encontrada" });
  }

  bitacora(req, {
    action: `operation_status: ${currentStatus} → ${normalized}`,
    username: req.user.username,
    docId: req.params.id,
    ip: req.ip
  });

  res.json({ ok: true, id: req.params.id, status: normalized });
});

module.exports = router;
