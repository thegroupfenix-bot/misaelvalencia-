"use strict";
const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate }          = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { cifrasDelCuerpo } = require("./_helpers");
const tenant = require("../services/tenantScope");

function roleLevel(role) { return ROLE_LEVEL[role] || 0; }
router.use(authenticate);

// ─── GOS-252 · EL ALCANCE DE EMPRESA DEL CÁLCULO DE CARGA ───────────────────
//
// EL RANGO NO ES LA FRONTERA. Es la quinta vez en esta sesión que aparece la
// misma forma, y acá estaba en las dos puertas:
//
//   · `canAccessCalculation` abría con `if (roleLevel(user.role) >= 65) return
//     true`, así que un director comercial de CUALQUIERA de las tres empresas
//     entraba a cualquier cálculo; y
//   · la lista hacía lo mismo: con nivel 65 devolvía TODOS los cálculos, de
//     todas las empresas.
//
// Lo que se veía con eso: las piezas de la carga con sus dimensiones y pesos, y
// el PLAN DE ESTIBA que sale de ellas. O sea qué está embarcando la otra
// empresa, cuánto, en qué equipo y cómo lo acomoda.
//
// El nivel dice hasta dónde llega alguien DENTRO de su empresa; la empresa dice
// hasta dónde llega. Las dos reglas conviven: primero la empresa, y dentro de
// ella el nivel y la fila.
function filtroDeEmpresa(req) {
  const f = tenant.filterFor(req.user, {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const cruza = (f.sql || "1=1") === "1=1" ? 1 : 0;
  return { ok: true, params: [cruza, cruza ? null : f.args[0]] };
}

// Los dos parámetros, fallando cerrado: `[0, null]` deja
// `(0 = 1 OR organization_id = NULL)`, que nunca es verdadera.
function paramsDeEmpresa(req) {
  const f = filtroDeEmpresa(req);
  return f.ok ? f.params : [0, null];
}

// Una sola forma de traer un cálculo, acotada. Devuelve `null` cuando no es de
// esta empresa o no existe, y la ruta responde 404 en los dos casos: la
// diferencia entre 403 y 404 ya diría que existe.
function calculoPropio(req, id) {
  return db.prepare(
    `SELECT * FROM cargo_calculations
      WHERE id = ? AND (? = 1 OR organization_id = ?)`
  ).get(id, ...paramsDeEmpresa(req)) || null;
}

function canAccessCalculation(user, calculation) {
  if (roleLevel(user.role) >= 65) return true;
  if (calculation.created_by === user.id) return true;
  if (roleLevel(user.role) < 40) return calculation.client_id === user.linked_client_id;
  if (!calculation.logistics_op_id) return false;
  // GOS-252 · La operación tiene que ser de la MISMA empresa que el cálculo, y
  // el filtro se deriva de la fila —no del `req`, que acá no hay—. Es más
  // fuerte que acotar por quien pregunta: también atrapa un cálculo cuya
  // operación quedó de otra empresa, que es un dato ya inconsistente.
  //
  // `IS` y no `=` a propósito: con `=`, un cálculo sin empresa atribuida no
  // igualaría a una operación sin empresa y la regla de responsabilidad
  // dejaría de aplicar justo en las filas que todavía no se pudieron atribuir.
  const operation = db.prepare(
    `SELECT responsible_username, created_by FROM logistics_ops
      WHERE id = ? AND organization_id IS ?`
  ).get(calculation.logistics_op_id, calculation.organization_id ?? null);
  return Boolean(operation && (operation.responsible_username === user.username || operation.created_by === user.username));
}

function requireCalculationAccess(req, res, next) {
  // GOS-252 · La empresa PRIMERO, y por eso con 404: si acotara después de
  // `canAccessCalculation`, el 403 de un cálculo ajeno ya diría que existe.
  const calculation = calculoPropio(req, req.params.id);
  if (!calculation) return res.status(404).json({ error: "Not found" });
  if (!canAccessCalculation(req.user, calculation)) return res.status(403).json({ error: "Forbidden" });
  req.cargoCalculation = calculation;
  next();
}

// ── Equipment Profiles ────────────────────────────────────────────────────────
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// El nivel 20 de consulta se conserva: `requireCalculationAccess` ya acota
// por fila cual calculo ve cada quien, y subir el nivel aqui no agregaria
// seguridad, solo quitaria el acceso a quien si debe consultar el suyo.
const verCalc = requirePermOrLevel("cargo-intelligence", "VER", 20);
const crearCalc = requirePermOrLevel("cargo-intelligence", "CREAR", 40);
const editarCalc = requirePermOrLevel("cargo-intelligence", "EDITAR", 40);
const confirmar = requirePermOrLevel("cargo-intelligence", "APROBAR", 45);

router.get("/equipment-profiles", verCalc, (req, res) => {
  const rows = db.prepare(
    "SELECT * FROM cargo_equipment_profiles WHERE active=1 ORDER BY type, code"
  ).all();
  res.json(rows);
});

// ── Cargo Types ───────────────────────────────────────────────────────────────
router.get("/cargo-types", verCalc, (req, res) => {
  const rows = db.prepare(
    "SELECT * FROM cargo_types WHERE active=1 ORDER BY category, code"
  ).all();
  res.json(rows);
});

// ── Calculations ──────────────────────────────────────────────────────────────
router.get("/calculations", verCalc, (req, res) => {
  const user = req.user;
  const lvl  = roleLevel(user.role);
  let rows;
  const emp = paramsDeEmpresa(req);
  if (lvl >= 65) {
    // El nivel 65 sigue viendo TODO lo de SU empresa: acotar no es apagar.
    rows = db.prepare(
      `SELECT c.*, u.name AS creator_name FROM cargo_calculations c
       LEFT JOIN users u ON c.created_by=u.id
       WHERE (? = 1 OR c.organization_id = ?)
       ORDER BY c.created_at DESC`
    ).all(...emp);
  } else if (lvl >= 40) {
    rows = db.prepare(
      `SELECT c.*, u.name AS creator_name FROM cargo_calculations c
       LEFT JOIN users u ON c.created_by=u.id
       LEFT JOIN logistics_ops o ON o.id=c.logistics_op_id
       WHERE (? = 1 OR c.organization_id = ?)
         AND (c.created_by=? OR o.responsible_username=? OR o.created_by=?)
       ORDER BY c.created_at DESC`
    ).all(...emp, user.id, user.username, user.username);
  } else {
    // El cliente ve lo suyo, y además acotado: un cliente del grupo puede
    // tener operaciones con dos empresas, pero el cálculo de estiba es un
    // documento interno de la empresa que lo hizo, no del cliente.
    rows = db.prepare(
      `SELECT c.*, u.name AS creator_name FROM cargo_calculations c
       LEFT JOIN users u ON c.created_by=u.id
       WHERE c.client_id=? AND (? = 1 OR c.organization_id = ?)
       ORDER BY c.created_at DESC`
    ).all(user.linked_client_id, ...emp);
  }
  // Lo que no se pudo atribuir NO se esconde: se marca. Una fila que
  // desaparece de la lista es trabajo que nadie va a terminar.
  res.json(rows.map(r => ({ ...r, ...(r.organization_id == null ? { sin_empresa: true } : {}) })));
});

// ─── GOS-253 · LAS HIJAS DEL CÁLCULO DERIVAN SU PROPIO ALCANCE ──────────────
//
// Catorce sentencias sobre `cargo_lines`, `cargo_placements` y `cargo_audit` se
// apoyaban en la guarda del enrutador: `requireCalculationAccess` trae el
// cálculo acotado, y de ahí sale `calc.id`.
//
// Funcionaba. Y es lo que no alcanza, por lo mismo que vengo cerrando todo el
// día: una guarda que vive en el llamador se borra en un refactor sin que nada
// avise, y lo que estas tablas guardan es el plan de estiba —las piezas con sus
// pesos y dónde va cada una—.
//
// Las tres formas, una por tipo de sentencia:
//
//   lectura   JOIN al cálculo con el filtro en la misma consulta
//   escritura INSERT ... SELECT que no escribe si el cálculo no es de la empresa
//   borrado   WHERE calculation_id IN (SELECT ... con el filtro)
//
// El filtro se escribe LITERAL y no interpolado, por lo medido en GOS-251: la
// detectora lee el texto de la consulta, así que una condición interpolada
// cierra bien y es invisible.
// La condición va LITERAL en cada sentencia y no en una constante: la tuve
// como constante y la detectora no la vio, porque lee el texto de la consulta
// y una constante interpolada le muestra `${...}`. Es el mismo defecto que
// GOS-251 midió en el fletamento y GOS-252 en las zonas; tercera vez que lo
// intento por brevedad y tercera vez que la detectora tiene razón.

router.get("/calculations/:id", verCalc, requireCalculationAccess, (req, res) => {
  const calc = req.cargoCalculation;
  const lvl = roleLevel(req.user.role);

  const lines = db.prepare(
    `SELECT l.*, t.code AS cargo_type_code, t.name AS cargo_type_name, t.category
       FROM cargo_lines l JOIN cargo_types t ON l.cargo_type_id=t.id
       JOIN cargo_calculations cc ON cc.id = l.calculation_id
      WHERE l.calculation_id=? AND (? = 1 OR cc.organization_id = ?)
      ORDER BY l.sort_order`
  ).all(calc.id, ...paramsDeEmpresa(req));

  const placements = db.prepare(
    `SELECT p.*, ep.code AS equip_code, ep.name AS equip_name, ep.int_length_m,
            ep.int_width_m, ep.int_height_m
       FROM cargo_placements p
       JOIN cargo_equipment_profiles ep ON p.equipment_profile_id=ep.id
       JOIN cargo_calculations cc ON cc.id = p.calculation_id
      WHERE p.calculation_id=? AND (? = 1 OR cc.organization_id = ?)`
  ).all(calc.id, ...paramsDeEmpresa(req));

  const showCost = lvl >= 60;
  res.json({ ...calc, lines, placements, show_cost: showCost });
});

// ─── GOS-248 · LAS DIMENSIONES Y EL PESO DE CADA PIEZA ──────────────────────
//
// Las cinco cifras de una línea de carga entraban crudas. De ellas sale el plan
// de estiba: cuántas piezas caben en el contenedor y cómo se reparte el peso.
//
// Un peso de 1.500 kg leído como 1,5 kg hace que el cálculo diga que cabe mil
// veces más carga de la que cabe, y el plan que sale de ahí es el que se le
// manda a la terminal. El contenedor sobrecargado se descubre en el pesaje del
// puerto —o no se descubre, y entonces el problema es la estabilidad del buque.
//
// Acá NO hay moneda ni unidad que resuelva la ambigüedad: son metros, kilos y
// piezas. Así que se aplica la doctrina de `utils/cifras.js` —negarse en vez de
// adivinar— y el error nombra la línea, porque una línea mala en medio de
// quince buenas es el caso que se cuela.
const CIFRAS_LINEA = {
  quantity: { permitirCero: false },
  length_m: { permitirCero: false },
  width_m:  { permitirCero: false },
  height_m: { permitirCero: false },
  weight_kg: { permitirCero: false },
};

function cifrasDeLineasDeCarga(lineas) {
  for (const [i, l] of (lineas || []).entries()) {
    const r = cifrasDelCuerpo(l, CIFRAS_LINEA);
    if (!r.ok) {
      return { ok: false, error: { ...r.error, line: i + 1,
        detail: `${r.error.detail} (línea ${i + 1}: ${l.description || "sin descripción"})` } };
    }
    l._num = r.vals;
  }
  return { ok: true };
}

router.post("/calculations", crearCalc, (req, res) => {
  const { reference, logistics_op_id, charter_fixture_id, mode, notes, client_id, lines = [] } = req.body;
  if (!reference || !mode) return res.status(400).json({ error: "reference and mode are required" });
  if (!["container","bulk"].includes(mode)) return res.status(400).json({ error: "Invalid mode" });
  const numL = cifrasDeLineasDeCarga(lines);
  if (!numL.ok) return res.status(400).json(numL.error);

  // ─── GOS-252 · LA EMPRESA SE ESTAMPA, Y LOS DOS PADRES SE COMPRUEBAN ──────
  //
  // La empresa es la de quien crea. Y los dos vínculos opcionales —la operación
  // logística y el fletamento— se comprueban contra ELLA: sin esto, un cálculo
  // de la empresa A podría quedar colgado de la operación de B, y entonces la
  // misma fila pertenecería a dos empresas según por dónde se la mire.
  const empresa = tenant.organizacionParaNumerar(req);
  const emp = paramsDeEmpresa(req);
  if (logistics_op_id) {
    const op = db.prepare(
      `SELECT id FROM logistics_ops WHERE id = ? AND (? = 1 OR organization_id = ?)`
    ).get(logistics_op_id, ...emp);
    if (!op) return res.status(404).json({ error: "Operación logística no encontrada" });
  }
  if (charter_fixture_id) {
    const fx = db.prepare(
      `SELECT id FROM charter_fixtures WHERE id = ? AND (? = 1 OR organization_id = ?)`
    ).get(charter_fixture_id, ...emp);
    if (!fx) return res.status(404).json({ error: "Fletamento no encontrado" });
  }

  const tx = db.transaction(() => {
    const result = db.prepare(
      `INSERT INTO cargo_calculations
         (reference,logistics_op_id,charter_fixture_id,mode,notes,created_by,client_id,organization_id)
       VALUES (?,?,?,?,?,?,?,?)`
    ).run(reference, logistics_op_id || null, charter_fixture_id || null, mode, notes || null,
          req.user.id, client_id || null, empresa);

    const calcId = result.lastInsertRowid;

    const insLine = db.prepare(
      "INSERT INTO cargo_lines (calculation_id,cargo_type_id,description,quantity,length_m,width_m,height_m,weight_kg,stackable,sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)"
    );
    lines.forEach((l, idx) => {
      insLine.run(calcId, l.cargo_type_id, l.description || null, l._num.quantity ?? 1,
        l._num.length_m, l._num.width_m, l._num.height_m, l._num.weight_kg,
        l.stackable ? 1 : 0, idx);
    });

    // ALCANCE COMPROBADO ARRIBA: calculo-recien-creado-con-la-empresa-del-actor
    //
    // `calcId` sale del `lastInsertRowid` de la fila que esta misma transacción
    // acaba de escribir con `empresa`, así que no viene de la petición. Acá no
    // hay nada que derivar: derivarlo sería preguntarle a la base por una fila
    // que acabamos de poner nosotros.
    db.prepare(
      "INSERT INTO cargo_audit (calculation_id,action,actor_id,delta_json) VALUES (?,?,?,?)"
    ).run(calcId, "CREATED", req.user.id, JSON.stringify({ reference, mode }));

    return calcId;
  });

  const calcId = tx();
  res.status(201).json({ id: calcId });
});

router.put("/calculations/:id", editarCalc, requireCalculationAccess, (req, res) => {
  const calc = req.cargoCalculation;
  if (calc.status !== "DRAFT") return res.status(409).json({ error: "Only DRAFT calculations can be edited" });

  const { reference, notes, lines } = req.body;
  // GOS-252 · La escritura deriva su propio filtro. `requireCalculationAccess`
  // ya acotó, y una guarda vecina se borra en un refactor sin que nada avise.
  const cambio = db.prepare(
    `UPDATE cargo_calculations SET reference=COALESCE(?,reference), notes=COALESCE(?,notes)
      WHERE id=? AND (? = 1 OR organization_id = ?)`
  ).run(reference || null, notes || null, calc.id, ...paramsDeEmpresa(req));
  if (!cambio.changes) return res.status(404).json({ error: "Not found" });

  if (Array.isArray(lines)) {
    // La edición es la puerta de atrás del alta: se crea bien y se edita mal.
    // Y acá es peor, porque BORRA las líneas antes de escribir las nuevas: un
    // rechazo a mitad de camino dejaría el cálculo sin líneas. Se valida ANTES
    // del DELETE.
    const numE = cifrasDeLineasDeCarga(lines);
    if (!numE.ok) return res.status(400).json(numE.error);
    db.prepare(`DELETE FROM cargo_lines
      WHERE calculation_id IN (SELECT cc.id FROM cargo_calculations cc WHERE cc.id = ? AND (? = 1 OR cc.organization_id = ?))`).run(calc.id, ...paramsDeEmpresa(req));
    const insLine = db.prepare(
      `INSERT INTO cargo_lines
         (calculation_id,cargo_type_id,description,quantity,length_m,width_m,height_m,weight_kg,stackable,sort_order)
       SELECT cc.id,?,?,?,?,?,?,?,?,? FROM cargo_calculations cc
        WHERE cc.id = ? AND (? = 1 OR cc.organization_id = ?)`
    );
    lines.forEach((l, idx) => {
      insLine.run(l.cargo_type_id, l.description || null, l._num.quantity ?? 1,
        l._num.length_m, l._num.width_m, l._num.height_m, l._num.weight_kg,
        l.stackable ? 1 : 0, idx,
        calc.id, ...paramsDeEmpresa(req));
    });
  }

  db.prepare(`INSERT INTO cargo_audit (calculation_id,action,actor_id)
    SELECT cc.id,?,? FROM cargo_calculations cc
     WHERE cc.id = ? AND (? = 1 OR cc.organization_id = ?)`)
    .run("UPDATED", req.user.id, calc.id, ...paramsDeEmpresa(req));

  res.json({ ok: true });
});

// ── Compute (backend bin-packing) ─────────────────────────────────────────────
router.post("/calculations/:id/compute", editarCalc, requireCalculationAccess, (req, res) => {
  const calc = req.cargoCalculation;
  if (calc.status !== "DRAFT") return res.status(409).json({ error: "Only DRAFT calculations can be computed" });

  const lines = db.prepare(
    `SELECT l.*, t.category FROM cargo_lines l
       JOIN cargo_types t ON l.cargo_type_id=t.id
       JOIN cargo_calculations cc ON cc.id = l.calculation_id
      WHERE l.calculation_id=? AND (? = 1 OR cc.organization_id = ?)
      ORDER BY l.sort_order`
  ).all(calc.id, ...paramsDeEmpresa(req));

  if (!lines.length) return res.status(400).json({ error: "No cargo lines to compute" });

  let result;
  if (calc.mode === "bulk") {
    result = computeBulk(calc, lines);
  } else {
    result = computeContainers(calc, lines);
  }

  db.prepare(
    `UPDATE cargo_calculations SET total_cbm=?, total_weight_kg=?, equipment_count=?, stowage_factor=?
      WHERE id=? AND (? = 1 OR organization_id = ?)`
  ).run(result.total_cbm, result.total_weight_kg, result.equipment_count, result.stowage_factor, calc.id, ...paramsDeEmpresa(req));

  db.prepare(`DELETE FROM cargo_placements
    WHERE calculation_id IN (SELECT cc.id FROM cargo_calculations cc WHERE cc.id = ? AND (? = 1 OR cc.organization_id = ?))`).run(calc.id, ...paramsDeEmpresa(req));
  if (result.placements.length) {
    const ins = db.prepare(
      `INSERT INTO cargo_placements
         (calculation_id,equipment_profile_id,equipment_index,cargo_line_id,piece_index,x_m,y_m,z_m,rotated)
       SELECT cc.id,?,?,?,?,?,?,?,? FROM cargo_calculations cc
        WHERE cc.id = ? AND (? = 1 OR cc.organization_id = ?)`
    );
    const empP = paramsDeEmpresa(req);
    result.placements.forEach(p => ins.run(
      p.equipment_profile_id, p.equipment_index,
      p.cargo_line_id, p.piece_index, p.x_m, p.y_m, p.z_m, p.rotated ? 1 : 0,
      calc.id, ...empP
    ));
  }

  db.prepare(`INSERT INTO cargo_audit (calculation_id,action,actor_id,delta_json)
    SELECT cc.id,?,?,? FROM cargo_calculations cc
     WHERE cc.id = ? AND (? = 1 OR cc.organization_id = ?)`)
    .run("COMPUTED", req.user.id,
         JSON.stringify({ total_cbm: result.total_cbm, equipment_count: result.equipment_count }),
         calc.id, ...paramsDeEmpresa(req));

  res.json(result);
});

// ── Confirm ────────────────────────────────────────────────────────────────────
router.post("/calculations/:id/confirm", confirmar, requireCalculationAccess, (req, res) => {
  const calc = req.cargoCalculation;
  if (calc.status !== "DRAFT") return res.status(409).json({ error: "Only DRAFT calculations can be confirmed" });
  if (!calc.total_cbm) return res.status(400).json({ error: "Run compute before confirming" });

  // Confirmar un cálculo es APROBAR el plan de estiba con el que se embarca.
  const conf = db.prepare(
    `UPDATE cargo_calculations SET status='CONFIRMED', confirmed_at=datetime('now'), confirmed_by=?
      WHERE id=? AND (? = 1 OR organization_id = ?)`
  ).run(req.user.id, calc.id, ...paramsDeEmpresa(req));
  if (!conf.changes) return res.status(404).json({ error: "Not found" });
  db.prepare(`INSERT INTO cargo_audit (calculation_id,action,actor_id)
    SELECT cc.id,?,? FROM cargo_calculations cc
     WHERE cc.id = ? AND (? = 1 OR cc.organization_id = ?)`)
    .run("CONFIRMED", req.user.id, calc.id, ...paramsDeEmpresa(req));

  res.json({ ok: true });
});

// ── New Version ────────────────────────────────────────────────────────────────
router.post("/calculations/:id/new-version", crearCalc, requireCalculationAccess, (req, res) => {
  const calc = req.cargoCalculation;
  if (calc.status !== "CONFIRMED") return res.status(409).json({ error: "Only CONFIRMED calculations can be versioned" });

  const lines = db.prepare(`SELECT l.* FROM cargo_lines l
    JOIN cargo_calculations cc ON cc.id = l.calculation_id
    WHERE l.calculation_id=? AND (? = 1 OR cc.organization_id = ?)`)
    .all(calc.id, ...paramsDeEmpresa(req));

  const tx = db.transaction(() => {
    const newRef = `${calc.reference}-v${calc.version + 1}`;
    // GOS-252 · La versión nueva hereda la empresa del cálculo del que sale, no
    // la de quien la crea: es la misma carga, en otra versión. Si las tomara de
    // quien versiona, un operador de plataforma —el único que cruza— movería el
    // cálculo de empresa sin que nadie lo decidiera.
    const result = db.prepare(
      `INSERT INTO cargo_calculations
         (reference,logistics_op_id,charter_fixture_id,mode,notes,created_by,client_id,version,parent_id,organization_id)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(newRef, calc.logistics_op_id, calc.charter_fixture_id, calc.mode, calc.notes,
          req.user.id, calc.client_id, calc.version + 1, calc.id, calc.organization_id);

    const newId = result.lastInsertRowid;
    // ALCANCE COMPROBADO ARRIBA: version-recien-creada-que-hereda-la-empresa
    //
    // `newId` sale del `lastInsertRowid` de la fila que esta transacción acaba
    // de escribir con `calc.organization_id`, así que no viene de la petición.
    const insLine = db.prepare(
      "INSERT INTO cargo_lines (calculation_id,cargo_type_id,description,quantity,length_m,width_m,height_m,weight_kg,stackable,sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)"
    );
    lines.forEach(l => insLine.run(newId, l.cargo_type_id, l.description, l.quantity, l.length_m, l.width_m, l.height_m, l.weight_kg, l.stackable, l.sort_order));

    db.prepare(`UPDATE cargo_calculations SET status='SUPERSEDED'
      WHERE id=? AND (? = 1 OR organization_id = ?)`).run(calc.id, ...paramsDeEmpresa(req));
    // ALCANCE COMPROBADO ARRIBA: version-recien-creada-que-hereda-la-empresa
    db.prepare("INSERT INTO cargo_audit (calculation_id,action,actor_id,delta_json) VALUES (?,?,?,?)")
      .run(newId, "NEW_VERSION", req.user.id, JSON.stringify({ parent_id: calc.id }));

    return newId;
  });

  res.status(201).json({ id: tx() });
});

// ── Placements (for viz) ──────────────────────────────────────────────────────
router.get("/calculations/:id/placements", verCalc, requireCalculationAccess, (req, res) => {
  const calc = req.cargoCalculation;

  const placements = db.prepare(
    `SELECT p.*, ep.code AS equip_code, ep.name AS equip_name,
       ep.int_length_m, ep.int_width_m, ep.int_height_m,
       l.length_m AS cargo_l, l.width_m AS cargo_w, l.height_m AS cargo_h,
       t.name AS cargo_type_name
     FROM cargo_placements p
     JOIN cargo_equipment_profiles ep ON p.equipment_profile_id=ep.id
     JOIN cargo_lines l ON p.cargo_line_id=l.id
     JOIN cargo_types t ON l.cargo_type_id=t.id
     JOIN cargo_calculations cc ON cc.id = p.calculation_id
     WHERE p.calculation_id=? AND (? = 1 OR cc.organization_id = ?)
     ORDER BY p.equipment_index, p.piece_index`
  ).all(calc.id, ...paramsDeEmpresa(req));

  res.json(placements);
});

// ── Internal: Bin-Packing Engine ──────────────────────────────────────────────

function computeContainers(calc, lines) {
  const equipProfiles = db.prepare(
    "SELECT * FROM cargo_equipment_profiles WHERE type IN ('container','truck') AND active=1 ORDER BY int_length_m DESC"
  ).all();

  const profile = equipProfiles.find(e => e.code === "40HC") || equipProfiles[0];
  if (!profile) return { total_cbm: 0, total_weight_kg: 0, equipment_count: 0, stowage_factor: null, placements: [] };

  const pieces = [];
  lines.forEach(line => {
    for (let i = 0; i < line.quantity; i++) {
      pieces.push({
        cargo_line_id: line.id,
        l: line.length_m, w: line.width_m, h: line.height_m,
        weight_kg: line.weight_kg,
        stackable: line.stackable,
      });
    }
  });

  pieces.sort((a, b) => (b.l * b.w * b.h) - (a.l * a.w * a.h));

  const containers = [];
  const allPlacements = [];
  const sinUbicar = [];

  for (const piece of pieces) {
    let placed = false;
    for (let ci = 0; ci < containers.length && !placed; ci++) {
      const c = containers[ci];
      const placement = tryFitLayer(c, piece, profile);
      if (placement) {
        c.usedWeight += piece.weight_kg;
        c.placements.push(placement);
        allPlacements.push({ ...placement, equipment_index: ci + 1, cargo_line_id: piece.cargo_line_id });
        placed = true;
      }
    }
    if (!placed) {
      const nc = { usedWeight: 0, layers: [], placements: [] };
      const placement = fitNewLayer(nc, piece, profile);
      if (placement) {
        containers.push(nc);
        nc.usedWeight += piece.weight_kg;
        nc.placements.push(placement);
        allPlacements.push({ ...placement, equipment_index: containers.length, cargo_line_id: piece.cargo_line_id });
      } else {
        // GOS-290 · No cabe ni en un equipo vacío. Antes se «ubicaba» igual y
        // el contenedor se contaba como si llevara la pieza. Se cuenta aparte
        // con el motivo, y el equipo NO se abre: contarlo haría que el plan
        // cobrara un contenedor que no transporta nada.
        sinUbicar.push({
          cargo_line_id: piece.cargo_line_id,
          largo_m: piece.l, ancho_m: piece.w, alto_m: piece.h,
          peso_kg: piece.weight_kg,
          motivo: piece.weight_kg > profile.max_weight_kg
            ? `pesa ${piece.weight_kg} kg y el máximo de ${profile.code} es ${profile.max_weight_kg} kg`
            : piece.h > profile.int_height_m
              ? `mide ${piece.h} m de alto y ${profile.code} tiene ${profile.int_height_m} m`
              : `mide ${piece.l} × ${piece.w} m y ${profile.code} tiene ` +
                `${profile.int_length_m} × ${profile.int_width_m} m, ni girada`,
        });
      }
    }
  }

  const total_cbm = pieces.reduce((s, p) => s + p.l * p.w * p.h, 0);
  const total_weight_kg = pieces.reduce((s, p) => s + p.weight_kg, 0);
  const equipment_count = containers.length;
  const containerVol = profile.int_length_m * profile.int_width_m * profile.int_height_m;
  const stowage_factor = equipment_count > 0 ? (equipment_count * containerVol) / (total_weight_kg / 1000) : null;

  return {
    total_cbm: Math.round(total_cbm * 1000) / 1000,
    total_weight_kg: Math.round(total_weight_kg * 10) / 10,
    equipment_count,
    stowage_factor: stowage_factor ? Math.round(stowage_factor * 100) / 100 : null,
    placements: allPlacements.map((p, idx) => ({
      ...p,
      equipment_profile_id: profile.id,
      piece_index: idx + 1,
    })),
    // GOS-290 · Las piezas que no caben en el equipo, nombradas con el motivo.
    // Devolverlas vacías cuando no hay ninguna evita que una pantalla tenga que
    // distinguir «no revisé» de «todas caben».
    sin_ubicar: sinUbicar,
    ...(sinUbicar.length ? {
      aviso: `${sinUbicar.length} pieza(s) no caben en ${profile.code} y NO ` +
             `están en este plan: ${sinUbicar.map(p => p.motivo).join("; ")}. ` +
             `Carga fuera de medida se mueve como break-bulk o en flat rack, ` +
             `y eso se cotiza aparte.`,
    } : {}),
  };
}

// ─── GOS-290 · LA PIEZA TIENE QUE CABER EN LAS DOS DIMENSIONES ──────────────
//
// Decía `||`: la pieza «cabía» si entraba a lo largo **O** a lo ancho. Con una
// pieza de 2,4 m de ancho en un contenedor de 2,35 m, que el largo alcance no
// la hace entrar. Ahora se exigen las dos, que es lo que significa caber.
function tryFitLayer(container, piece, profile) {
  const layers = container.layers;
  let z = 0;
  for (const layer of layers) {
    const fits = piece.l <= profile.int_length_m - layer.usedX && piece.w <= profile.int_width_m - layer.usedY;
    if (fits && z + piece.h <= profile.int_height_m && container.usedWeight + piece.weight_kg <= profile.max_weight_kg) {
      const x = layer.usedX;
      const y = layer.usedY;
      layer.usedX += piece.l;
      if (piece.w > layer.maxW) layer.maxW = piece.w;
      return { x_m: x, y_m: y, z_m: z, rotated: 0 };
    }
    z += layer.h;
  }
  return null;
}

// ─── GOS-290 · ABRIR UN EQUIPO NUEVO NO HACE QUE LA PIEZA QUEPA ─────────────
//
// EL DEFECTO, REPRODUCIDO POR LA RUTA REAL
//
// Esta función no comprobaba NADA: abría una capa y devolvía una ubicación,
// pasara lo que pasara. Con un 40HC de 12,03 × 2,35 × 2,69 y 26.460 kg:
//
//   pieza de 15 m   ->  ubicada en el contenedor 1, en x = 0
//   pieza de 30 t   ->  ubicada en el contenedor 2
//
// Y el plan respondía `equipment_count: 2` con las dos piezas ubicadas. O sea
// que decía «cabe en dos contenedores» cuando ninguna de las dos cabe en uno.
//
// Eso no es un número de pantalla: es el plan de estiba y la cotización. Una
// pieza más larga que el contenedor no entra, y una por encima del peso máximo
// la rechaza el terminal — y se descubre en el puerto, con el barco esperando.
//
// Devuelve `null` cuando no cabe, y quien llama la cuenta como SIN UBICAR en
// vez de inventarle un sitio. No bloquea el cálculo: una pieza fuera de medida
// es carga real —va como break-bulk o en flat rack— y bloquear obligaría a
// mentir en las medidas para poder cotizar.
function fitNewLayer(container, piece, profile) {
  // Se admite la pieza girada 90°, que es lo que hace cualquier estibador y lo
  // que el campo `rotated` de la ubicación ya preveía.
  const derecha = piece.l <= profile.int_length_m && piece.w <= profile.int_width_m;
  const girada  = piece.w <= profile.int_length_m && piece.l <= profile.int_width_m;
  if (!derecha && !girada) return null;
  if (piece.h > profile.int_height_m) return null;
  if (piece.weight_kg > profile.max_weight_kg) return null;

  const z = container.layers.reduce((s, l) => s + l.h, 0);
  const layer = derecha
    ? { usedX: piece.l, usedY: 0, maxW: piece.w, h: piece.h }
    : { usedX: piece.w, usedY: 0, maxW: piece.l, h: piece.h };
  container.layers.push(layer);
  return { x_m: 0, y_m: 0, z_m: z, rotated: derecha ? 0 : 1 };
}

function computeBulk(calc, lines) {
  const bulkProfiles = db.prepare(
    "SELECT * FROM cargo_equipment_profiles WHERE type='bulk' AND active=1"
  ).all();

  const profile = bulkProfiles[0];
  const total_weight_kg = lines.reduce((s, l) => s + l.weight_kg * l.quantity, 0);
  const total_cbm = lines.reduce((s, l) => s + l.length_m * l.width_m * l.height_m * l.quantity, 0);

  let stowage_factor = null;
  let equipment_count = 1;
  if (profile && total_weight_kg > 0) {
    stowage_factor = (profile.int_length_m * profile.int_width_m * profile.int_height_m) / (total_weight_kg / 1000);
    equipment_count = Math.ceil(total_cbm / (profile.int_length_m * profile.int_width_m * profile.int_height_m));
  }

  return {
    total_cbm: Math.round(total_cbm * 1000) / 1000,
    total_weight_kg: Math.round(total_weight_kg * 10) / 10,
    equipment_count,
    stowage_factor: stowage_factor ? Math.round(stowage_factor * 100) / 100 : null,
    placements: profile ? lines.map((l, i) => ({
      equipment_profile_id: profile.id,
      equipment_index: 1,
      cargo_line_id: l.id,
      piece_index: i + 1,
      x_m: 0, y_m: 0, z_m: 0, rotated: 0,
    })) : [],
  };
}

module.exports = router;
