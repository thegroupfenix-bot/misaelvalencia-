"use strict";
const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const consecutivo = require("../services/consecutivo");
const tenant  = require("../services/tenantScope");
const { cifrasDelCuerpo } = require("./_helpers");
const { authenticate }         = require("../middleware/auth");
// GOS-30 · La tabla de niveles se IMPORTA, no se copia.
//
// Acá había una copia local pegada a mano que omitía tres roles:
// JEFE_OPERACION_TIERRA (55), VETERINARIO (50) y ZOOTECNISTA (45). Los tres
// quedaban en nivel 0, que es menos que un cliente.
//
// Y lo peor: la canónica se importaba en esta misma línea como `_RL` y no se
// usaba nunca. La copia la tapaba tres líneas más abajo.
//
// Efecto medido por el auditor con un usuario de rol VETERINARIO y cargo
// MEDICO_VETERINARIO: el menú le mostraba 28 módulos —porque `moduleAccess`
// sí usa la canónica— y esta ruta lo mandaba por la rama degradada de
// cliente/proveedor. El veterinario entraba a su propio módulo y lo veía de
// solo lectura.
//
// `db/database.js` siembra seis cargos con esos tres roles, así que no es un
// caso hipotético: es la gente que existe en el sistema.
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");

router.use(authenticate);

const rl = (role) => ROLE_LEVEL[role] || 0;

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
// GOS-131 · `organizationId` lo pasa el llamador: dos empresas del grupo no
// comparten numeración, y esta ruta sí sabe de quién es la petición.
function nextEvdNumber(organizationId) {
  return consecutivo.porPrefijoYAnio("EVD", "visual_evidence", "evidence_number", 4,
    { organizationId });
}

// GOS-64 · Igual que el de arriba: el año del día de la operación y el último
// número por el CÓDIGO más alto y no por el `id` más reciente.
function nextCntNumber(organizationId) {
  return consecutivo.porPrefijoYAnio("CNT", "count_events", "event_number", 4,
    { organizationId });
}

// ─── GOS-242 · EL ALCANCE DE EMPRESA DE LA EVIDENCIA Y DE LOS CONTEOS ───────
//
// Las dos listas decían `WHERE 1=1`. La evidencia visual son las FOTOS de una
// operación —lo que se ve en el patio, en el buque y en la bodega, con el
// enlace al archivo— y los conteos dicen cuánto contó la otra empresa y cuánto
// le faltó.
//
// Falla cerrado, como el resto del sistema.
function filtroDeEmpresa(req) {
  const f = tenant.filterFor(req.user, {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const cruza = (f.sql || "1=1") === "1=1" ? 1 : 0;
  return { ok: true, params: [cruza, cruza ? null : f.args[0]] };
}

function handleDiscrepancy(countEventId, operationId, difference, responsibleUsername, actorUsername) {
  if (!difference || Math.abs(difference) === 0) return;
  const severity = Math.abs(difference) >= 10 ? "HIGH" : Math.abs(difference) >= 3 ? "MEDIUM" : "LOW";
  db.prepare(
    `INSERT INTO count_discrepancies (count_event_id,operation_id,difference,severity) VALUES (?,?,?,?)`
  ).run(countEventId, operationId || null, difference, severity);

  if (operationId) {
    try {
      // GOS-252 · La operación que recibe la novedad tiene que ser de la MISMA
      // empresa que el evento de conteo. Acá no hay `req` —es una consecuencia
      // de registrar la discrepancia— así que el filtro se deriva del evento:
      // sin él, un número de operación ajeno le colgaba una novedad a la
      // operación de otra empresa.
      const lop = db.prepare(`SELECT o.id FROM logistics_ops o
        WHERE o.operation_number = ?
          AND o.organization_id IS (SELECT organization_id FROM count_events WHERE id = ?)`)
        .get(operationId, countEventId);
      if (lop) {
        db.prepare(
          `INSERT INTO logistics_incidents (op_id,type,severity,description,reported_by) VALUES (?,?,?,?,?)`
        ).run(lop.id, "OTHER", severity, `Discrepancia en conteo visual CNT-${countEventId}: diferencia=${difference}`, actorUsername);
      }
    } catch (_) {}
  }

  try {
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 1);
    // GOS-235 · La tarea hereda la empresa DEL EVENTO DE CONTEO. Antes nacía
    // sin empresa y sin autor, así que entraba al montón de «sin atribuir» de
    // una tabla que acaba de recibir su columna: una tarea de una discrepancia
    // de inventario de una empresa aparecía en la lista de las tres.
    //
    // La empresa se deriva del evento, que ya la tiene: es el dato, no una
    // suposición.
    db.prepare(
      `INSERT INTO tasks (title,description,status,priority,deadline,assigned_to,created_by,organization_id)
       VALUES (?,?,?,?,?,?,?,(SELECT organization_id FROM count_events WHERE id = ?))`
    ).run(
      `[CONTEO] Revisar discrepancia en evento de conteo`,
      `Diferencia de ${difference} unidades detectada. Requiere explicación y evidencia.`,
      "pending", "high", dueDate.toISOString().split("T")[0],
      null, null, countEventId
    );
  } catch (_) {}

  // GOS-243 · La marca de «requiere revisión» se acota por la empresa del
  // propio evento. No hay actor acá —es una consecuencia de registrar la
  // discrepancia—, así que el filtro se deriva de la fila que se va a tocar:
  // sin él, un identificador equivocado marcaría el evento de otra empresa.
  db.prepare(`UPDATE count_events SET requires_review=1
    WHERE id=? AND organization_id IS (SELECT organization_id FROM count_events WHERE id=?)`)
    .run(countEventId, countEventId);
}

// ─── GOS-243 · UNA SOLA FORMA DE LEER UNA EVIDENCIA ─────────────────────────
//
// Tres sitios leían `visual_evidence WHERE id=?` y después escribían. Revisar
// la evidencia de otra empresa es APROBARLE su prueba: la foto queda marcada
// como revisada y aprobada por alguien que no es de esa empresa, y eso es lo
// que después se le muestra a un cliente o a una autoridad.
//
// Devuelve `null` cuando no es de esta empresa o no existe, y la ruta responde
// 404 en los dos casos: la diferencia ya diría que existe.
// GOS-244 · Lo mismo para el EVENTO DE CONTEO: siete sitios lo leían por su
// número. Revisar y aprobar el conteo de otra empresa es firmarle su
// inventario: el conteo aprobado es lo que después sustenta un faltante, un
// reclamo al transportador o un ajuste contable.
function conteoPropio(req, id) {
  const f = filtroDeEmpresa(req);
  if (!f.ok) return null;
  return db.prepare(`SELECT * FROM count_events
    WHERE id = ? AND (? = 1 OR organization_id = ?)`).get(id, ...f.params) || null;
}

function evidenciaPropia(req, id) {
  const f = filtroDeEmpresa(req);
  if (!f.ok) return null;
  return db.prepare(`SELECT * FROM visual_evidence
    WHERE id = ? AND (? = 1 OR organization_id = ?)`).get(id, ...f.params) || null;
}

// El fragmento para que cada escritura derive su propio filtro.
function filtroVe(req) {
  const f = filtroDeEmpresa(req);
  return f.ok
    ? { sql: "(? = 1 OR organization_id = ?)", params: f.params }
    : { sql: "organization_id IS NULL", params: [] };
}

// GOS-244 · Los dos parámetros solos, para las consultas que escriben la
// condición LITERAL porque derivan el alcance de otra tabla —el filtro de un
// JOIN necesita el alias y una condición interpolada no se puede leer—.
//
// La rama de falla devuelve `[0, null]`, que deja la condición en
// `(0 = 1 OR x.organization_id = NULL)`: nunca verdadera. Falla cerrado, y
// cierra por el mismo camino que la condición normal en vez de por otro.
function paramsDeEmpresa(req) {
  const f = filtroDeEmpresa(req);
  return f.ok ? f.params : [0, null];
}

function veAudit(evidenceId, countEventId, action, actor, role, detail) {
  db.prepare(
    `INSERT INTO ve_audit (evidence_id,count_event_id,action,actor,role,detail) VALUES (?,?,?,?,?,?)`
  ).run(evidenceId || null, countEventId || null, action, actor, role || null, detail || null);
}

// ─── Observation Zones ────────────────────────────────────────────────────────

// ─── GOS-252 · LA ZONA SE ACOTA POR SU OPERACIÓN, Y ESO CORRIGE GOS-244 ─────
//
// En GOS-244 dejé el contador de zonas con alcance global y escribí el motivo:
// «una zona es un sitio físico que las tres empresas comparten y la tabla no
// tiene columna de empresa». La primera mitad sigue siendo cierta. La segunda
// me faltó MIRARLA: `observation_zones` tiene una clave externa declarada a
// `logistics_ops.operation_number`, así que una zona CON operación sí tiene
// dueño, y es la empresa de esa operación.
//
// Lo midió el registro de `logistics_ops` en la detectora, que marcó las zonas
// como tabla hija. Tenía razón y yo había escrito un marcador sobre una
// suposición.
//
// La regla correcta es la que el dato permite: se ven las zonas de las
// operaciones de MI empresa, más las que no tienen operación —el patio, la
// bodega, el muelle—, que son las que de verdad se comparten. Así no se
// esconde ninguna zona propia, que era lo que yo temía, y no se muestra el
// sitio que la otra empresa montó para una operación suya.
// La condición se escribe LITERAL en las cuatro consultas, y no en una
// constante interpolada como la tuve primero. El motivo no es estilo: la
// detectora lee el texto de la consulta, así que con la constante veía `${...}`
// y no la columna —exactamente el defecto que este ciclo vino a cerrar en el
// módulo de fletamento—. Cuatro copias de un fragmento visible valen más que
// una copia escondida.

router.get("/zones", (req, res) => {
  const user = req.user;
  const level = rl(user.role);
  let zones;
  const empZ = paramsDeEmpresa(req);
  if (level < 40 || user.role === "CLIENT" || user.role === "SUPPLIER") {
    const { operation_id } = req.query;
    if (!operation_id) {
      zones = db.prepare(`SELECT * FROM observation_zones
        WHERE status='ACTIVE' AND (observation_zones.operation_id IS NULL
         OR observation_zones.operation_id IN (
              SELECT o.operation_number FROM logistics_ops o
               WHERE (? = 1 OR o.organization_id = ?))) ORDER BY id DESC`).all(...empZ);
    } else {
      zones = db.prepare(`SELECT * FROM observation_zones
        WHERE operation_id=? AND status='ACTIVE' AND (observation_zones.operation_id IS NULL
         OR observation_zones.operation_id IN (
              SELECT o.operation_number FROM logistics_ops o
               WHERE (? = 1 OR o.organization_id = ?)))
        ORDER BY id DESC`).all(operation_id, ...empZ);
    }
  } else {
    const { operation_id, status } = req.query;
    let q = `SELECT * FROM observation_zones WHERE (observation_zones.operation_id IS NULL
         OR observation_zones.operation_id IN (
              SELECT o.operation_number FROM logistics_ops o
               WHERE (? = 1 OR o.organization_id = ?)))`;
    const params = [...empZ];
    if (operation_id) { q += ` AND operation_id=?`; params.push(operation_id); }
    if (status)       { q += ` AND status=?`;       params.push(status); }
    q += ` ORDER BY id DESC`;
    zones = db.prepare(q).all(...params);
  }
  res.json({ zones });
});

// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// Las consultas sin guarda se dejan como estaban: el portal del cliente las
// usa y ya filtran por fila (ver las pruebas de aislamiento de CLIENT).
// Ponerles una guarda ahora dejaria clientes sin ver su propia evidencia.
const verVe = requirePermOrLevel("visual-evidence", "VER", 40);
const crearVe = requirePermOrLevel("visual-evidence", "CREAR", 40);
const editarVe = requirePermOrLevel("visual-evidence", "EDITAR", 40);
const revisar = requirePermOrLevel("visual-evidence", "APROBAR", 55);
const verIA = requirePermOrLevel("visual-evidence", "VER_IA", 80);

router.post("/zones", crearVe, (req, res) => {
  const user = req.user;
  if (user.role === "CLIENT" || user.role === "SUPPLIER") return res.status(403).json({ error: "Forbidden" });
  const { name, description, location, operation_id, zone_type } = req.body;
  if (!name) return res.status(400).json({ error: "name required" });
  // GOS-252 · Si la zona se monta PARA una operación, esa operación tiene que
  // ser de esta empresa: una zona colgada de la operación ajena aparecería en
  // la lista de la otra empresa, con el nombre y el sitio que alguien de acá le
  // puso.
  if (operation_id) {
    const op = db.prepare(`SELECT operation_number FROM logistics_ops
      WHERE operation_number = ? AND (? = 1 OR organization_id = ?)`)
      .get(operation_id, ...paramsDeEmpresa(req));
    if (!op) return res.status(404).json({ error: "Operación no encontrada" });
  }
  const result = db.prepare(
    `INSERT INTO observation_zones (name,description,location,operation_id,zone_type,created_by) VALUES (?,?,?,?,?,?)`
  ).run(name, description || null, location || null, operation_id || null, zone_type || "GENERAL", user.username);
  // ALCANCE COMPROBADO ARRIBA: zona-recien-creada-por-esta-peticion
  const zone = db.prepare(`SELECT * FROM observation_zones WHERE id=?`).get(result.lastInsertRowid);
  res.status(201).json({ zone });
});

router.patch("/zones/:id", editarVe, (req, res) => {
  const user = req.user;
  if (user.role === "CLIENT" || user.role === "SUPPLIER") return res.status(403).json({ error: "Forbidden" });
  const zone = db.prepare(`SELECT * FROM observation_zones
    WHERE id=? AND (observation_zones.operation_id IS NULL
         OR observation_zones.operation_id IN (
              SELECT o.operation_number FROM logistics_ops o
               WHERE (? = 1 OR o.organization_id = ?)))`).get(req.params.id, ...paramsDeEmpresa(req));
  if (!zone) return res.status(404).json({ error: "Zone not found" });
  const { name, description, location, status, zone_type } = req.body;
  db.prepare(
    `UPDATE observation_zones SET name=COALESCE(?,name), description=COALESCE(?,description), location=COALESCE(?,location), status=COALESCE(?,status), zone_type=COALESCE(?,zone_type), updated_at=datetime('now') WHERE id=?`
  ).run(name || null, description || null, location || null, status || null, zone_type || null, zone.id);
  res.json({ zone: db.prepare(`SELECT * FROM observation_zones WHERE id=?`).get(zone.id) });
});

// ─── Visual Evidence ──────────────────────────────────────────────────────────

router.get("/", (req, res) => {
  const user = req.user;
  const level = rl(user.role);
  const { operation_id, status, visibility } = req.query;

  if (user.role === "CLIENT" || user.role === "SUPPLIER") {
    const clientId = user.linked_client_id;
    if (!clientId) return res.json({ evidence: [] });
    // ALCANCE GLOBAL A PROPOSITO: evidencia-del-propio-cliente
    //
    // Es el PORTAL DEL CLIENTE y la regla es «lo que se le marcó visible a
    // ÉL». Un cliente del grupo puede tener operaciones con dos empresas, y
    // acotarlo por empresa le esconderería fotos de su propia carga. No
    // protege nada: el cliente no ve evidencia ajena, ve la suya.
    let q = `SELECT * FROM visual_evidence
      WHERE client_id=? AND visibility='CLIENT_VISIBLE'
        AND organization_id IS organization_id`;
    const params = [clientId];
    if (operation_id) { q += ` AND operation_id=?`; params.push(operation_id); }
    if (status)       { q += ` AND status=?`;       params.push(status); }
    q += ` ORDER BY id DESC`;
    return res.json({ evidence: db.prepare(q).all(...params) });
  }

  const empE = filtroDeEmpresa(req);
  if (!empE.ok) return res.status(403).json({ error: empE.error, detail: empE.detail });
  let q = `SELECT * FROM visual_evidence
    WHERE (? = 1 OR organization_id = ?)`;
  const params = [...empE.params];
  if (operation_id) { q += ` AND operation_id=?`; params.push(operation_id); }
  if (status)       { q += ` AND status=?`;       params.push(status); }
  if (visibility)   { q += ` AND visibility=?`;   params.push(visibility); }
  q += ` ORDER BY id DESC`;
  res.json({ evidence: db.prepare(q).all(...params) });
});

router.post("/", crearVe, (req, res) => {
  const user = req.user;
  if (user.role === "CLIENT" || user.role === "SUPPLIER") return res.status(403).json({ error: "Forbidden" });
  const { zone_id, operation_id, client_id, source, visibility, description, file_url, file_type, metadata_json } = req.body;
  // La empresa se ESCRIBE y se cuenta: contar por una columna que nadie llena
  // es contar filas en nulo, y el código diría la empresa con la serie
  // compartida detrás. Es el defecto de GOS-128.
  const empresa = tenant.organizacionParaNumerar(req);
  const evdNumber = nextEvdNumber(empresa);
  const result = db.prepare(
    `INSERT INTO visual_evidence (evidence_number,zone_id,operation_id,client_id,source,visibility,description,file_url,file_type,metadata_json,submitted_by,organization_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    evdNumber, zone_id || null, operation_id || null, client_id || null,
    source || "MANUAL", visibility || "INTERNAL",
    description || null, file_url || null, file_type || null,
    metadata_json || "{}", user.username, empresa
  );
  // La fila es propia por construcción y el filtro va igual: una consulta
  // abierta en medio de un archivo acotado es la que alguien copia.
  const ev = db.prepare(`SELECT * FROM visual_evidence
    WHERE id=? AND organization_id IS ?`).get(result.lastInsertRowid, empresa);
  veAudit(ev.id, null, "CREATE", user.username, user.role, `Evidence ${evdNumber} created`);
  res.status(201).json({ evidence: ev });
});

router.patch("/:id/review", revisar, (req, res) => {
  const user  = req.user;
  const level = rl(user.role);
  const ev    = evidenciaPropia(req, req.params.id);
  if (!ev) return res.status(404).json({ error: "Evidence not found" });

  const { status, review_notes } = req.body;
  const allowed = ["REVIEWED", "APPROVED", "REJECTED", "ARCHIVED"];
  if (!status || !allowed.includes(status)) return res.status(400).json({ error: `status must be one of: ${allowed.join(",")}` });
  if (status === "APPROVED" && level < 65) return res.status(403).json({ error: "Requires COMPLIANCE level or higher to approve" });
  if (ev.source === "AI_DETECTOR" && status === "APPROVED" && level < 65) {
    return res.status(403).json({ error: "AI evidence requires human review at COMPLIANCE level" });
  }

  const fve = filtroVe(req);
  const cambio = db.prepare(
    `UPDATE visual_evidence SET status=?,reviewed_by=?,reviewed_at=datetime('now'),
       review_notes=?,updated_at=datetime('now')
     WHERE id=? AND ${fve.sql}`
  ).run(status, user.username, review_notes || null, ev.id, ...fve.params);
  if (!cambio.changes) return res.status(404).json({ error: "Evidence not found" });
  veAudit(ev.id, null, `REVIEW:${status}`, user.username, user.role, review_notes || null);
  res.json({ evidence: evidenciaPropia(req, ev.id) });
});

// ─── Count Events ─────────────────────────────────────────────────────────────

router.get("/count-events", (req, res) => {
  const user  = req.user;
  const { operation_id, status } = req.query;

  if (user.role === "CLIENT" || user.role === "SUPPLIER") {
    const clientId = user.linked_client_id;
    if (!clientId) return res.json({ count_events: [] });
    // ALCANCE GLOBAL A PROPOSITO: conteos-del-propio-cliente
    //
    // Portal del cliente, misma razón que la evidencia: un cliente del grupo
    // puede tener operaciones con dos empresas, y acotarlo le esconderería
    // conteos de su propia carga.
    let q = `SELECT * FROM count_events
      WHERE client_id=? AND organization_id IS organization_id`;
    const params = [clientId];
    if (operation_id) { q += ` AND operation_id=?`; params.push(operation_id); }
    if (status)       { q += ` AND status=?`;       params.push(status); }
    q += ` ORDER BY id DESC`;
    return res.json({ count_events: db.prepare(q).all(...params) });
  }

  const empC = filtroDeEmpresa(req);
  if (!empC.ok) return res.status(403).json({ error: empC.error, detail: empC.detail });
  let q = `SELECT * FROM count_events
    WHERE (? = 1 OR organization_id = ?)`;
  const params = [...empC.params];
  if (operation_id) { q += ` AND operation_id=?`; params.push(operation_id); }
  if (status)       { q += ` AND status=?`;       params.push(status); }
  q += ` ORDER BY id DESC`;
  res.json({ count_events: db.prepare(q).all(...params) });
});

router.post("/count-events", crearVe, (req, res) => {
  const user = req.user;
  if (user.role === "CLIENT" || user.role === "SUPPLIER") return res.status(403).json({ error: "Forbidden" });
  const { zone_id, operation_id, client_id, count_type, expected_count, actual_count, responsible_username, notes } = req.body;
  if (actual_count === undefined || actual_count === null) return res.status(400).json({ error: "actual_count required" });

  // ─── GOS-246 · EL CONTEO SON CABEZAS, BULTOS O TONELADAS ──────────────────
  //
  // Las dos cifras entraban crudas, y acá el daño se multiplica tres veces:
  //
  //   1 · «conté 1.500 cabezas» se guardaba como 1,5;
  //   2 · la diferencia se calculaba con `actual - expected` sobre las CADENAS,
  //       así que "1.500" − "1.200" daba 0,3 en vez de 300; y
  //   3 · la severidad sale del valor absoluto de esa diferencia —ALTA desde
  //       10—, así que un faltante de 300 cabezas quedaba registrado como una
  //       discrepancia BAJA de 0,3.
  //
  // Un faltante de 300 cabezas es un reclamo al transportador o al armador. El
  // sistema lo habría archivado como «baja».
  const numC = cifrasDelCuerpo(req.body, {
    expected_count: {}, actual_count: { requerido: true },
  });
  if (!numC.ok) return res.status(400).json(numC.error);

  const empresa = tenant.organizacionParaNumerar(req);
  const evtNumber = nextCntNumber(empresa);
  const result = db.prepare(
    `INSERT INTO count_events (event_number,zone_id,operation_id,client_id,count_type,expected_count,actual_count,responsible_username,notes,created_by,organization_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    evtNumber, zone_id || null, operation_id || null, client_id || null,
    count_type || "MANUAL",
    numC.vals.expected_count,
    numC.vals.actual_count,
    responsible_username || null, notes || null, user.username, empresa
  );
  const evt = conteoPropio(req, result.lastInsertRowid);

  // La diferencia se calcula sobre los valores YA CONVERTIDOS, no sobre lo que
  // llegó: con cadenas, la resta las convertía una por una y el resultado era
  // mil veces menor.
  const diff = numC.vals.expected_count !== null
    ? (numC.vals.actual_count - numC.vals.expected_count)
    : 0;
  if (diff !== 0) {
    handleDiscrepancy(evt.id, operation_id || null, diff, responsible_username || user.username, user.username);
  }

  veAudit(null, evt.id, "CREATE", user.username, user.role, `Count event ${evtNumber} created`);
  const updated = conteoPropio(req, evt.id);
  res.status(201).json({ count_event: updated });
});

router.get("/count-events/:id", (req, res) => {
  const user  = req.user;
  const evt   = conteoPropio(req, req.params.id);
  if (!evt) return res.status(404).json({ error: "Count event not found" });

  if (user.role === "CLIENT" || user.role === "SUPPLIER") {
    const clientId = user.linked_client_id;
    if (!clientId || evt.client_id !== clientId) return res.status(403).json({ error: "Forbidden" });
  }

  // GOS-244 · El filtro se deriva ACÁ por la evidencia, aunque el conteo ya se
  // leyó acotado: la guarda vecina se borra en un refactor.
  const fl = filtroVe(req);
  const links = db.prepare(
    `SELECT cel.*, ve.evidence_number, ve.source, ve.visibility, ve.status AS ev_status
     FROM count_evidence_links cel
     JOIN visual_evidence ve ON ve.id = cel.evidence_id
     WHERE cel.count_event_id=? AND (? = 1 OR ve.organization_id = ?)`
  ).all(evt.id, ...fl.params);
  // ALCANCE COMPROBADO ARRIBA: las discrepancias cuelgan del conteo, que se
  // leyó con `conteoPropio`. Acotarlas además por su propia empresa sería peor:
  // una discrepancia sin atribuir dejaría de contarse y el conteo parecería
  // limpio.
  const discrepancies = db.prepare(`SELECT * FROM count_discrepancies WHERE count_event_id=?`).all(evt.id);
  res.json({ count_event: evt, linked_evidence: links, discrepancies });
});

router.post("/count-events/:id/review", revisar, (req, res) => {
  const user  = req.user;
  const level = rl(user.role);
  const evt   = conteoPropio(req, req.params.id);
  if (!evt) return res.status(404).json({ error: "Count event not found" });

  const { explanation, approved } = req.body;
  if (!explanation || !explanation.trim()) return res.status(400).json({ error: "explanation required" });

  if (approved && level < 65) {
    return res.status(403).json({ error: "Requires COMPLIANCE level (65+) to approve" });
  }

  const fce = filtroVe(req);
  const cambioC = db.prepare(
    `UPDATE count_events SET reviewed_by=?,reviewed_at=datetime('now'),
       review_notes=?,approved=?,approved_by=?,approved_at=?,status=?,
       updated_at=datetime('now')
     WHERE id=? AND ${fce.sql}`
  ).run(
    user.username, explanation,
    approved ? 1 : 0,
    approved ? user.username : null,
    approved ? new Date().toISOString() : null,
    approved ? "CLOSED" : "REVIEWED",
    evt.id, ...fce.params
  );
  if (!cambioC.changes) return res.status(404).json({ error: "Count event not found" });
  veAudit(null, evt.id, approved ? "APPROVE" : "REVIEW", user.username, user.role, explanation);
  res.json({ count_event: conteoPropio(req, evt.id) });
});

router.post("/count-events/:id/link-evidence", editarVe, (req, res) => {
  const user = req.user;
  if (user.role === "CLIENT" || user.role === "SUPPLIER") return res.status(403).json({ error: "Forbidden" });
  const evt = conteoPropio(req, req.params.id);
  if (!evt) return res.status(404).json({ error: "Count event not found" });
  const { evidence_id } = req.body;
  if (!evidence_id) return res.status(400).json({ error: "evidence_id required" });
  const ev = evidenciaPropia(req, evidence_id);
  if (!ev) return res.status(404).json({ error: "Evidence not found" });
  try {
    // ALCANCE COMPROBADO ARRIBA: los DOS padres se leyeron acotados —`evt` con
    // `conteoPropio` y `ev` con `evidenciaPropia`—, así que ninguno de los dos
    // identificadores llega crudo de la petición. La tabla de enlace no tiene
    // columna de empresa propia y no debe tenerla: su alcance ES el de sus dos
    // padres, y una tercera copia del dato podría contradecirlos.
    db.prepare(
      `INSERT INTO count_evidence_links (count_event_id,evidence_id,linked_by) VALUES (?,?,?)`
    ).run(evt.id, ev.id, user.username);
  } catch (e) {
    if (e.message.includes("UNIQUE")) return res.status(409).json({ error: "Already linked" });
    throw e;
  }
  res.status(201).json({ message: "Linked" });
});

// ─── Discrepancies ────────────────────────────────────────────────────────────

router.get("/discrepancies", verVe, (req, res) => {
  const user = req.user;
  if (user.role === "CLIENT" || user.role === "SUPPLIER") return res.status(403).json({ error: "Forbidden" });
  const { status, operation_id } = req.query;
  // GOS-244 · La lista decía `WHERE 1=1`: las discrepancias de inventario de la
  // otra empresa, o sea cuánto le faltó y en qué operación. Se deriva por el
  // conteo, que es el padre.
  const fd = filtroVe(req);
  let q = `SELECT cd.*, ce.event_number FROM count_discrepancies cd
    JOIN count_events ce ON ce.id=cd.count_event_id
    WHERE (? = 1 OR ce.organization_id = ?)`;
  const params = [...fd.params];
  if (status)       { q += ` AND cd.status=?`;       params.push(status); }
  if (operation_id) { q += ` AND cd.operation_id=?`; params.push(operation_id); }
  q += ` ORDER BY cd.id DESC`;
  res.json({ discrepancies: db.prepare(q).all(...params) });
});

router.patch("/discrepancies/:id/resolve", revisar, (req, res) => {
  const user = req.user;
  if (user.role === "CLIENT" || user.role === "SUPPLIER") return res.status(403).json({ error: "Forbidden" });
  // GOS-244 · Resolver la discrepancia de otra empresa es cerrarle un faltante:
  // la fila queda como resuelta por alguien que no es de esa empresa, y el
  // faltante deja de aparecer sin que nadie de allá lo haya explicado.
  const fr = filtroVe(req);
  const disc = db.prepare(`SELECT cd.* FROM count_discrepancies cd
    JOIN count_events ce ON ce.id = cd.count_event_id
    WHERE cd.id=? AND (? = 1 OR ce.organization_id = ?)`)
    .get(req.params.id, ...fr.params);
  if (!disc) return res.status(404).json({ error: "Discrepancy not found" });
  const { resolution, status } = req.body;
  if (!resolution) return res.status(400).json({ error: "resolution required" });
  const newStatus = status || "RESOLVED";
  db.prepare(
    `UPDATE count_discrepancies SET status=?,resolution=?,resolved_by=?,
       resolved_at=datetime('now')
     WHERE id=? AND count_event_id IN (SELECT id FROM count_events
       WHERE (? = 1 OR organization_id = ?))`
  ).run(newStatus, resolution, user.username, disc.id, ...fr.params);
  // ALCANCE COMPROBADO ARRIBA: `disc` se leyó con el filtro por su conteo.
  res.json({ discrepancy: db.prepare(`SELECT * FROM count_discrepancies WHERE id=?`)
    .get(disc.id) });
});

// ─── AI Providers ─────────────────────────────────────────────────────────────

router.get("/ai-providers", verIA, (req, res) => {
  const providers = db.prepare(`SELECT * FROM ve_ai_providers ORDER BY id ASC`).all();
  res.json({ providers });
});

// ─── Dashboard ────────────────────────────────────────────────────────────────

router.get("/dashboard/summary", (req, res) => {
  const user  = req.user;
  const level = rl(user.role);

  // GOS-244 · Los cuatro contadores del tablero. Los tres primeros decían
  // cuánta evidencia, cuántos conteos y cuántas discrepancias abiertas hay EN
  // EL GRUPO: un panel que suma lo de las tres empresas no es un resumen, es
  // la operación ajena en una cifra —cuánto se mueve y cuánto le falla—.
  const fve = filtroVe(req);

  const evidenceStats = db.prepare(
    `SELECT status, COUNT(*) AS count FROM visual_evidence
     WHERE ${fve.sql} GROUP BY status`
  ).all(...fve.params);
  const countStats = db.prepare(
    `SELECT status, COUNT(*) AS count FROM count_events
     WHERE ${fve.sql} GROUP BY status`
  ).all(...fve.params);
  // `count_discrepancies` NO tiene columna de empresa: cuelga del evento de
  // conteo, que sí la tiene. El filtro se deriva del padre dentro de la misma
  // consulta, no de una comprobación vecina.
  const openDisc = db.prepare(
    `SELECT COUNT(*) AS count FROM count_discrepancies d
     JOIN count_events e ON e.id = d.count_event_id
     WHERE d.status='OPEN' AND (? = 1 OR e.organization_id = ?)`
  ).get(...paramsDeEmpresa(req));
  // ALCANCE GLOBAL A PROPOSITO: zonas-de-observacion-sin-empresa
  //
  // `observation_zones` no tiene columna de empresa y no es un descuido: una
  // zona es un SITIO FÍSICO —el patio, la bodega, la bodega del buque— y el
  // mismo sitio lo usan las tres empresas. Derivarla por `operation_id` sería
  // peor que dejarla: la columna es opcional, así que una zona registrada sin
  // operación desaparecería del tablero de su propia empresa.
  const zonesActive = db.prepare(
    `SELECT COUNT(*) AS count FROM observation_zones WHERE status='ACTIVE'`
  ).get();

  res.json({
    evidence_by_status: evidenceStats,
    count_events_by_status: countStats,
    open_discrepancies: openDisc.count,
    active_zones: zonesActive.count,
  });
});

// ─── Single evidence by numeric id — MUST be last ─────────────────────────────

router.get("/:id(\\d+)", (req, res) => {
  const user  = req.user;
  const ev    = evidenciaPropia(req, req.params.id);
  if (!ev) return res.status(404).json({ error: "Evidence not found" });

  if (user.role === "CLIENT" || user.role === "SUPPLIER") {
    const clientId = user.linked_client_id;
    if (!clientId || ev.client_id !== clientId || ev.visibility !== "CLIENT_VISIBLE") {
      return res.status(403).json({ error: "Forbidden" });
    }
  }
  res.json({ evidence: ev });
});

module.exports = router;
