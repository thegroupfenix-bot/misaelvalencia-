"use strict";
const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const consecutivo = require("../services/consecutivo");
const tenant  = require("../services/tenantScope");
// GOS-245 · `camposNumericos` se retira de este archivo porque ya no lo usa
// ninguna ruta: una importación que nadie usa es cómo se escondió el defecto
// de GOS-30 en `visual-evidence.js`, donde la tabla canónica se importaba y una
// copia local la tapaba tres líneas más abajo.
const { cifrasDelCuerpo } = require("./_helpers");
const { aGuion } = require("../middleware/cuerpoFlexible");
const { fueraDeLista, valoresPermitidos } = require("../utils/listasDelEsquema");
const fecha   = require("../utils/fechaLocal");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const M = require("../services/money");

function roleLevel(role) { return ROLE_LEVEL[role] || 0; }

// Los valores que la base acepta en cada columna con CHECK. Están aquí para
// poder responder 400 con la lista en lugar de dejar que la restricción de la
// base salga como 500: un CHECK violado es un dato malo del cliente, y el
// cliente necesita saber cuáles son los valores buenos.
// GOS-245 · Las cuatro listas de este módulo estaban escritas a mano. Hoy
// coinciden con el esquema —lo medí una por una— y eso es lo que hace que el
// cambio sea seguro y que valga la pena: la próxima vez que alguien agregue un
// tipo de flete al CHECK, el enrutador lo acepta solo, y si lo quita, el
// enrutador lo rechaza solo. Una lista copiada tiene dos verdades y gobierna la
// del esquema.
const FREIGHT_TYPES = () => valoresPermitidos("charter_fixtures", "freight_type") || [];
const LAYTIME_TYPES = () => valoresPermitidos("charter_fixtures", "laytime_type") || [];
const DESPATCH_ON   = () => valoresPermitidos("charter_fixtures", "despatch_on") || [];

router.use(authenticate);

// ── helpers ───────────────────────────────────────────────────────────────────

// ─── GOS-251 · LA BITÁCORA DEL FLETAMENTO ───────────────────────────────────
//
// ALCANCE COMPROBADO ARRIBA: bitacora-del-fletamento
//
// QUÉ SE COMPROBÓ, Y DÓNDE, PORQUE UN MARCADOR ES UNA PROMESA
//
// Esta función solo escribe, y el `fixtureId` que recibe sale SIEMPRE de una
// lectura acotada del llamador: las once llamadas de este archivo pasan por
// `fixturePropio`, `viajePropio` o por el `lastInsertRowid` de una fila que la
// misma petición acaba de crear con la empresa de quien la crea. No hay
// ninguna que tome el id del cuerpo sin comprobarlo — la que lo hacía era
// `POST /voyages`, y se cerró en este mismo ciclo.
//
// POR QUÉ NO DERIVA SU PROPIO FILTRO, que es lo que he hecho en todo lo demás:
// porque es la BITÁCORA. Un `INSERT ... SELECT` acotado que no encuentre el
// padre no escribe la fila y no dice nada, así que un alcance que no se pueda
// resolver se traduciría en una acción hecha SIN RASTRO. Entre una bitácora
// que pueda tener una fila de más y una que pueda perder la fila de una
// operación que sí ocurrió, se elige la primera: la bitácora existe para que
// nadie pueda negar lo que hizo.
//
// Y la fila no abre ninguna puerta de lectura: `charter_audit` se lee en dos
// sitios, los dos acotados por el viaje o el fletamento con su filtro literal.
function charterAudit(fixtureId, voyageId, action, actor, role, before, after, detail) {
  db.prepare(
    `INSERT INTO charter_audit (fixture_id,voyage_id,action,actor,role,before_state,after_state,detail)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(
    fixtureId || null, voyageId || null, action, actor, role,
    before ? JSON.stringify(before) : null,
    after  ? JSON.stringify(after)  : null,
    detail || null
  );
}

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
// numeración, y el fletamento es un contrato —el número se cita en el recap y
// en la póliza, así que tiene que decir de quién es—.
function nextFixtureNumber(organizationId) {
  return consecutivo.porPrefijoYAnio("FIX", "charter_fixtures", "fixture_number", 4,
    { organizationId });
}

function sanitizeFixture(f, level) {
  if (level >= 60) return f;
  const out = { ...f };
  delete out.voyage_cost_usd;
  delete out.expected_margin_usd;
  delete out.actual_margin_usd;
  return out;
}

function autoAlert(fixtureId, voyageId, vesselId, type, severity, message) {
  try {
    db.prepare(
      `INSERT INTO charter_alerts (fixture_id,voyage_id,vessel_id,alert_type,severity,message)
       VALUES (?,?,?,?,?,?)`
    ).run(fixtureId || null, voyageId || null, vesselId || null, type, severity, message);
  } catch (_) {}
}

// ─── GOS-251 · EL CÁLCULO DE DEMORA DERIVA SU PROPIO ALCANCE ────────────────
//
// Leía el viaje y su fletamento SIN filtro de empresa. Funcionaba, porque el
// único que la llama comprueba el viaje con `viajePropio` tres líneas antes.
// Y eso es exactamente lo que no alcanza: una guarda que vive en el llamador
// se borra en un refactor sin que nada avise, y lo que esta función devuelve es
// la LIQUIDACIÓN DE DEMORA —horas concedidas, horas usadas y el importe que se
// cobra o se paga—.
//
// Recibe los parámetros de empresa en vez del `req` porque es un ayudante de
// módulo sin acceso a la petición; quien la llama se los pasa con
// `paramsDeEmpresa(req)`, que falla cerrado.
function calculateLaytime(voyageId, paramsEmpresa = [0, null]) {
  const voyage = db.prepare(
    `SELECT vv.*, cf.loading_rate_mt_day, cf.discharging_rate_mt_day,
      cf.laytime_type, cf.demurrage_rate_usd_day, cf.despatch_rate_usd_day, cf.despatch_on,
      cf.cargo_quantity
     FROM vessel_voyages vv
     JOIN charter_fixtures cf ON cf.id = vv.fixture_id
     WHERE vv.id = ? AND (? = 1 OR cf.organization_id = ?)`
  ).get(voyageId, ...paramsEmpresa);
  if (!voyage) return [];

  const quantity = voyage.bl_quantity || voyage.cargo_quantity || 0;
  const results  = [];

  for (const portType of ["LOADING", "DISCHARGE"]) {
    const rate = portType === "LOADING"
      ? voyage.loading_rate_mt_day
      : voyage.discharging_rate_mt_day;
    if (!rate || rate <= 0) continue;

    const allowedHours = (quantity / rate) * 24;

    const events = db.prepare(
      `SELECT * FROM laytime_events WHERE voyage_id=? AND port_type=? ORDER BY event_time`
    ).all(voyageId, portType);
    const excludedHours = events
      .filter(e => e.is_excluded)
      .reduce((s, e) => s + (e.duration_hours || 0), 0);

    let usedHours = 0;
    const startEvent = portType === "LOADING"
      ? (voyage.nor_accepted_at || voyage.berthed_at)
      : (voyage.nor_discharge_tendered_at || voyage.berthed_discharge_at);
    const endEvent = portType === "LOADING"
      ? voyage.completed_loading_at
      : voyage.completed_discharge_at;

    if (startEvent && endEvent) {
      usedHours = (new Date(endEvent) - new Date(startEvent)) / 3_600_000;
    }

    const netHours     = Math.max(0, usedHours - excludedHours);
    const balanceHours = allowedHours - netHours;

    let demurrageAmount = 0;
    let despatchAmount  = 0;

    if (balanceHours < 0) {
      demurrageAmount = (Math.abs(balanceHours) / 24) * (voyage.demurrage_rate_usd_day || 0);
    } else if (balanceHours > 0 && voyage.despatch_rate_usd_day) {
      const despatchHours = voyage.despatch_on === "WORKING_TIME_SAVED"
        ? balanceHours * 0.5
        : balanceHours;
      despatchAmount = (despatchHours / 24) * voyage.despatch_rate_usd_day;
    }

    const existing = db.prepare(
      `SELECT id FROM laytime_calculations WHERE voyage_id=? AND port_type=?`
    ).get(voyageId, portType);

    if (existing) {
      db.prepare(
        `UPDATE laytime_calculations
         SET allowed_hours=?,used_hours=?,excluded_hours=?,net_hours=?,balance_hours=?,
             demurrage_amount=?,despatch_amount=?,calculation_date=datetime('now')
         WHERE id=?`
      ).run(allowedHours, usedHours, excludedHours, netHours, balanceHours,
            demurrageAmount, despatchAmount, existing.id);
    } else {
      db.prepare(
        `INSERT INTO laytime_calculations
         (voyage_id,port_type,allowed_hours,used_hours,excluded_hours,net_hours,
          balance_hours,demurrage_amount,despatch_amount)
         VALUES (?,?,?,?,?,?,?,?,?)`
      ).run(voyageId, portType, allowedHours, usedHours, excludedHours, netHours,
            balanceHours, demurrageAmount, despatchAmount);
    }

    results.push({ port_type: portType, allowed_hours: allowedHours, used_hours: usedHours,
      excluded_hours: excludedHours, net_hours: netHours, balance_hours: balanceHours,
      demurrage_amount: demurrageAmount, despatch_amount: despatchAmount });
  }

  return db.prepare(`SELECT * FROM laytime_calculations WHERE voyage_id=?`).all(voyageId);
}

// ── Vessels ───────────────────────────────────────────────────────────────────

// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// UNA LIMITACION QUE HAY QUE SABER. El eje de funciones tiene UNA sola
// accion CREAR por modulo, y este modulo pedia niveles distintos para
// crear cosas distintas: 45 para registrar un buque y 70 para fijar un
// fletamento. Conceder CREAR concederia las dos, y fijar un fletamento es
// el acto que compromete a la empresa con un armador.
// 
// Por eso `POST /fixtures` quedo en APROBAR y no en CREAR: es la unica
// forma de que se pueda conceder registrar buques sin conceder de paso
// comprometer plata. El nivel 70 se conserva igual, asi que nadie pierde
// nada; lo que cambia es que ahora se puede separar.
const ver20 = requirePermOrLevel("vessel-charter", "VER", 20);
const ver40 = requirePermOrLevel("vessel-charter", "VER_FLETAMENTO", 40);
const ver42 = requirePermOrLevel("vessel-charter", "VER_LAYTIME", 42);
const ver45 = requirePermOrLevel("vessel-charter", "VER_DOCUMENTOS", 45);
const ver60 = requirePermOrLevel("vessel-charter", "VER_FINANCIERO", 60);
const crear42 = requirePermOrLevel("vessel-charter", "CREAR", 42);
const crear45 = requirePermOrLevel("vessel-charter", "CREAR_BUQUE", 45);
const crear60 = requirePermOrLevel("vessel-charter", "CREAR_FINANCIERO", 60);
const editar40 = requirePermOrLevel("vessel-charter", "EDITAR", 40);
const editar42 = requirePermOrLevel("vessel-charter", "EDITAR_VIAJE", 42);
const editar45 = requirePermOrLevel("vessel-charter", "EDITAR_BUQUE", 45);
const editar60 = requirePermOrLevel("vessel-charter", "EDITAR_FIJACION", 60);
const fijar = requirePermOrLevel("vessel-charter", "APROBAR", 70);

// ─── GOS-246 · LOS CATÁLOGOS, UNA SOLA VEZ Y DERIVADOS DEL ESQUEMA ──────────
//
// La lista de tipos de buque estaba escrita TRES veces: en el CHECK de la
// tabla, en una constante del enrutador y en el `<select>` de la pantalla. Lo
// descubrí al agregar el buque ganadero que pidió el dueño: con la base y el
// enrutador ya corregidos, la pantalla **seguía sin ofrecerlo**, así que el
// tipo existía y no había forma de elegirlo. Es la clase de defecto que este
// proyecto ya pagó diez veces —la función que existe sin pantalla—.
//
// La copia del enrutador se quitó en GOS-245. Ésta es la de la pantalla: en vez
// de corregirla, se le quita. La pantalla pregunta, el servidor responde con lo
// que la BASE acepta, y el próximo tipo que entre al CHECK aparece solo en el
// desplegable sin tocar una línea de código.
router.get("/catalogs", ver20, (req, res) => {
  const catalogos = {
    vessel_types:  valoresPermitidos("vessels", "vessel_type"),
    vessel_status: valoresPermitidos("vessels", "status"),
    freight_types: FREIGHT_TYPES(),
    laytime_types: LAYTIME_TYPES(),
    despatch_on:   DESPATCH_ON(),
  };
  // Una lista vacía no se devuelve en silencio: la pantalla no puede saber si
  // el catálogo está vacío o si no lo encontró, y un desplegable vacío sin
  // explicación es una pantalla en blanco pequeña.
  const vacios = Object.entries(catalogos)
    .filter(([, v]) => !Array.isArray(v) || !v.length).map(([k]) => k);
  res.json({ ...catalogos, incompletos: vacios.length ? vacios : undefined });
});

router.get("/vessels", ver20, (req, res) => {
  const { type, status } = req.query;
  let q = `SELECT * FROM vessels WHERE 1=1`;
  const p = [];
  if (type)   { q += ` AND vessel_type=?`; p.push(type); }
  if (status) { q += ` AND status=?`;      p.push(status); }
  q += ` ORDER BY vessel_name`;
  res.json(db.prepare(q).all(...p));
});

router.get("/vessels/:id", ver20, (req, res) => {
  const v = db.prepare(`SELECT * FROM vessels WHERE id=?`).get(req.params.id);
  if (!v) return res.status(404).json({ error: "Buque no encontrado" });
  res.json(v);
});

router.post("/vessels", crear45, (req, res) => {
  const u = req.user;
  if (roleLevel(u.role) < 45) return res.status(403).json({ error: "Acceso denegado" });
  const { imo_number, vessel_name, vessel_type, flag, year_built, dwt, grt, nrt, loa, beam,
    draft_max, holds_count, hatches_count, grain_capacity, bale_capacity, teu_capacity,
    classification_society, class_expiry, p_and_i_club, p_and_i_expiry, notes } = req.body;
  if (!imo_number || !vessel_name || !vessel_type)
    return res.status(400).json({ error: "imo_number, vessel_name y vessel_type son obligatorios" });
  // La tabla restringe el tipo con un CHECK. Sin esta comprobación un tipo
  // fuera de la lista —"bulk_carrier" en minúsculas, por ejemplo— llegaba al
  // INSERT y salía como 500 sin decir cuáles son los válidos.
  const malTipo = fueraDeLista("vessels", "vessel_type", vessel_type);
  if (malTipo) return res.status(400).json(malTipo);
  // GOS-245 · Las medidas del buque. El porte (`dwt`) decide cuánta carga
  // cabe y se cotiza contra él: un "35.000" leído como 35 toneladas convierte
  // un granelero en una lancha, y el calado máximo mal leído es el dato con el
  // que se decide si entra al canal.
  const numV = leerCifras(req.body, {
    year_built: {}, dwt: {}, grt: {}, nrt: {}, loa: {}, beam: {}, draft_max: {},
    holds_count: {}, hatches_count: {},
    grain_capacity: {}, bale_capacity: {}, teu_capacity: {},
  });
  if (!numV.ok) return res.status(400).json(numV.error);
  try {
    const r = db.prepare(
      `INSERT INTO vessels (imo_number,vessel_name,vessel_type,flag,year_built,dwt,grt,nrt,loa,beam,
       draft_max,holds_count,hatches_count,grain_capacity,bale_capacity,teu_capacity,
       classification_society,class_expiry,p_and_i_club,p_and_i_expiry,notes,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(imo_number,vessel_name,vessel_type,flag||null,numV.vals.year_built,numV.vals.dwt,numV.vals.grt,
      numV.vals.nrt,numV.vals.loa,numV.vals.beam,numV.vals.draft_max,numV.vals.holds_count,numV.vals.hatches_count,
      numV.vals.grain_capacity,numV.vals.bale_capacity,numV.vals.teu_capacity,classification_society||null,
      class_expiry||null,p_and_i_club||null,p_and_i_expiry||null,notes||null,u.username);
    res.status(201).json({ id: r.lastInsertRowid });
  } catch (e) {
    if (e.message && e.message.includes("UNIQUE")) {
      return res.status(409).json({ error: `El número IMO ${imo_number} ya existe` });
    }
    throw e;
  }
});

router.patch("/vessels/:id", editar45, (req, res) => {
  const allowed = ["vessel_name","flag","year_built","dwt","grt","classification_society",
    "class_expiry","p_and_i_club","p_and_i_expiry","notes","status"];
  const fields = []; const vals = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) { fields.push(`${k}=?`); vals.push(req.body[k]); }
  }
  // GOS-245 · Tres de los once campos editables son cifras, y la edición es la
  // puerta de atrás del alta: se crea el buque con el porte bien y se le edita
  // después con "35.000".
  const numVP = leerCifras(req.body, { year_built: {}, dwt: {}, grt: {} });
  if (!numVP.ok) return res.status(400).json(numVP.error);
  for (const k of ["year_built", "dwt", "grt"]) {
    const i = fields.indexOf(`${k}=?`);
    if (i >= 0) vals[i] = numVP.vals[k];
  }
  if (!fields.length) return res.status(400).json({ error: "Nada que actualizar" });
  fields.push("updated_at=datetime('now')");
  db.prepare(`UPDATE vessels SET ${fields.join(",")} WHERE id=?`).run(...vals, req.params.id);
  res.json({ ok: true });
});

router.get("/vessels/:id/documents", ver45, (req, res) => {
  res.json(db.prepare(`SELECT * FROM vessel_documents WHERE vessel_id=? ORDER BY id DESC`).all(req.params.id));
});

router.post("/vessels/:id/documents", crear45, (req, res) => {
  const { doc_type, doc_number, issued_date, expiry_date, issuing_authority, file_ref } = req.body;
  if (!doc_type) return res.status(400).json({ error: "doc_type es obligatorio" });
  const r = db.prepare(
    `INSERT INTO vessel_documents (vessel_id,doc_type,doc_number,issued_date,expiry_date,issuing_authority,file_ref)
     VALUES (?,?,?,?,?,?,?)`
  ).run(req.params.id,doc_type,doc_number||null,issued_date||null,expiry_date||null,issuing_authority||null,file_ref||null);
  res.status(201).json({ id: r.lastInsertRowid });
});

// ── Charter Parties ───────────────────────────────────────────────────────────

router.get("/charter-parties", ver40, (req, res) => {
  const { type } = req.query;
  let q = `SELECT * FROM charter_parties WHERE 1=1`;
  const p = [];
  if (type) { q += ` AND type=?`; p.push(type); }
  q += ` ORDER BY name`;
  res.json(db.prepare(q).all(...p));
});

router.post("/charter-parties", crear45, (req, res) => {
  const { name, type, country, contact_name, contact_email, contact_phone, address } = req.body;
  if (!name || !type) return res.status(400).json({ error: "name y type son obligatorios" });
  const r = db.prepare(
    `INSERT INTO charter_parties (name,type,country,contact_name,contact_email,contact_phone,address)
     VALUES (?,?,?,?,?,?,?)`
  ).run(name,type,country||null,contact_name||null,contact_email||null,contact_phone||null,address||null);
  res.status(201).json({ id: r.lastInsertRowid });
});

router.patch("/charter-parties/:id", editar45, (req, res) => {
  const allowed = ["name","status","contact_name","contact_email","contact_phone","address"];
  const fields = []; const vals = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) { fields.push(`${k}=?`); vals.push(req.body[k]); }
  }
  if (!fields.length) return res.status(400).json({ error: "Nada que actualizar" });
  fields.push("updated_at=datetime('now')");
  db.prepare(`UPDATE charter_parties SET ${fields.join(",")} WHERE id=?`).run(...vals, req.params.id);
  res.json({ ok: true });
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

router.get("/fixtures", ver40, (req, res) => {
  const u   = req.user;
  const lvl = roleLevel(u.role);
  if (lvl < 40) return res.status(403).json({ error: "Acceso denegado" });
  const { status } = req.query;
  const emp = filtroDeEmpresa(req);
  if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });
  let q = `SELECT cf.*, v.vessel_name, v.imo_number FROM charter_fixtures cf
           LEFT JOIN vessels v ON v.id=cf.vessel_id
           WHERE (? = 1 OR cf.organization_id = ?)`;
  const p = [...emp.params];
  if (status) { q += ` AND cf.status=?`; p.push(status); }
  q += ` ORDER BY cf.id DESC LIMIT 200`;
  const rows = db.prepare(q).all(...p);
  res.json(rows.map(f => sanitizeFixture(f, lvl)));
});

// ─── GOS-238 · EL ALCANCE DE EMPRESA DEL FLETAMENTO ─────────────────────────
//
// Un fixture lleva buque, puerto, laycan, **tarifa de flete**, demora y
// despacho: es el contrato con el que se mueve un barco entero, y quien conoce
// la tarifa de otra empresa conoce su costo de transporte.
//
// `charter_fixtures` TIENE columna de empresa y ninguna lectura la filtraba
// —el caso de `operations`, no el de documentos—: la columna estaba llena y no
// decidía nada. Y la puerta es el nivel 40, casi cualquiera del área comercial.
//
// Va UNA función para leer y un fragmento para los UPDATE: acotar cada sitio a
// mano es cómo uno se queda sin el filtro.
//
// Falla cerrado, y 404 para lo ajeno: la diferencia con «no existe» ya diría
// que existe.
function filtroDeEmpresa(req) {
  const f = tenant.filterFor(req.user, {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const cruza = (f.sql || "1=1") === "1=1" ? 1 : 0;
  return { ok: true,
    sql: "(? = 1 OR organization_id = ?)",
    sqlAlias: "(? = 1 OR cf.organization_id = ?)",
    params: [cruza, cruza ? null : f.args[0]] };
}

// ─── GOS-251 · EL CIERRE PASA DEL TEXTO A LOS PARÁMETROS ────────────────────
//
// Estas tres escrituras decían
// `${fu.ok ? fu.sql : "organization_id IS NULL"}`: con el alcance resuelto
// filtraban por empresa y sin resolver caían a una condición que no iguala
// nada. Cerraba bien y era INVISIBLE para la detectora de fugas, que lee el
// TEXTO de la consulta y solo veía `${...}`.
//
// Ahora la condición se escribe literal y el cierre va en los parámetros:
// `[0, null]` deja `(0 = 1 OR organization_id = NULL)`, que nunca es verdadera.
// Cierra por el mismo camino que la condición normal, en vez de por otro.
function paramsDeEmpresa(req) {
  const f = filtroDeEmpresa(req);
  return f.ok ? f.params : [0, null];
}

// ─── GOS-239 · EL VIAJE SE ACOTA POR SU FIXTURE ─────────────────────────────
//
// `vessel_voyages` y sus satélites —acta de hechos, eventos de laytime,
// cálculos de demora, financieros del viaje— NO tienen columna de empresa:
// cuelgan del fixture, que sí la tiene.
//
// Acotar la LECTURA DEL VIAJE cierra la cadena entera, porque el acta, los
// eventos y los cálculos se piden por el número del viaje ya leído. Es la misma
// forma que funcionó en la guarda de logística: arreglar la puerta en vez de
// veinte consultas.
function viajePropio(req, id) {
  const f = filtroDeEmpresa(req);
  if (!f.ok) return null;
  return db.prepare(`SELECT vv.* FROM vessel_voyages vv
    JOIN charter_fixtures cf ON cf.id = vv.fixture_id
    WHERE vv.id = ? AND (? = 1 OR cf.organization_id = ?)`).get(id, ...f.params) || null;
}

function fixturePropio(req, id) {
  const f = filtroDeEmpresa(req);
  if (!f.ok) return null;
  return db.prepare(`SELECT * FROM charter_fixtures
    WHERE id = ? AND (? = 1 OR organization_id = ?)`).get(id, ...f.params) || null;
}

router.get("/fixtures/:id", ver40, (req, res) => {
  const u   = req.user;
  const lvl = roleLevel(u.role);
  if (lvl < 40) return res.status(403).json({ error: "Acceso denegado" });
  const empD = filtroDeEmpresa(req);
  if (!empD.ok) return res.status(403).json({ error: empD.error, detail: empD.detail });
  const f = db.prepare(
    `SELECT cf.*, v.vessel_name, v.imo_number FROM charter_fixtures cf
     LEFT JOIN vessels v ON v.id=cf.vessel_id
     WHERE cf.id=? AND (? = 1 OR cf.organization_id = ?)`
  ).get(req.params.id, ...empD.params);
  if (!f) return res.status(404).json({ error: "Fixture no encontrado" });
  const versions = db.prepare(`SELECT * FROM charter_fixture_versions WHERE fixture_id=? ORDER BY version DESC`).all(f.id);
  res.json({ ...sanitizeFixture(f, lvl), versions });
});

// ─── GOS-245 · DEFECTO 47 EN EL MÓDULO QUE MUEVE LAS CIFRAS MÁS GRANDES ─────
//
// LO MEDIDO, por el camino de la API, antes de tocar nada:
//
//   cargo_quantity        "1.500"  se guardó como  1.5
//   demurrage_rate_usd_day "25.000" se guardó como  25
//   lumpsum_amount        "1,500"  se guardó como el TEXTO "1,500"
//   freight_rate          "abc"    se guardó como el TEXTO "abc"
//
// Las dos primeras son el error de captura más caro del sistema: quien teclea
// en Colombia escribe «25.000» para veinticinco mil, y `Number("25.000")` es
// 25. Una demora de 25.000 dólares/día por diez días son 250.000 dólares, y el
// sistema reclamaría 250.
//
// Las dos últimas son peor de otra manera: SQLite acepta texto en una columna
// REAL por afinidad, así que la fila queda con una palabra donde va una cifra y
// revienta más tarde, en otra pantalla, lejos de donde se tecleó.
//
// POR QUÉ ESTABA ABIERTO: la regla estaba escrita UNA VEZ y aplicada en UN
// SITIO. El `PATCH /fixtures/:id` ya validaba sus dos campos de dinero desde
// GOS-25 —y el alta, con doce campos numéricos, no validaba ninguno—. Es la
// misma forma que vengo cerrando todo el día: la regla escrita dos veces y
// arreglada una sola, acá entre dos rutas del mismo archivo.
//
// POR QUÉ `cifras.leerCifra` Y NO `camposNumericos`:
//
// `camposNumericos` exige un número de JavaScript y rechaza TODA cadena. La
// pantalla de fletamentos manda lo que da un `<input>`, que es cadena siempre,
// así que aplicarlo al alta rompería una pantalla que hoy funciona. `leerCifra`
// rechaza lo AMBIGUO y lo que no es número, acepta "25000" y "12.5", y
// CONVIERTE: la columna REAL no vuelve a recibir texto.
//
// Una sola lectura para todo el módulo. Dos convenciones para lo mismo es el
// defecto 19 de la auditoría, y no lo voy a sembrar yo.
// GOS-246 · El lector SUBIÓ a `routes/_helpers.js` porque el barrido de cifras
// alcanza a otros módulos. Acá queda el nombre local apuntando al compartido:
// una segunda copia es lo que este mismo ciclo vino a cerrar.
const leerCifras = cifrasDelCuerpo;

// Las cifras del fletamento. `permitirCero` va heredado del lector: una
// comisión del 0 % y una tolerancia del 0 % son reales, y decidir que no lo son
// sería inventar una regla comercial.
const CIFRAS_FIXTURE = {
  cargo_quantity: {}, cargo_tolerance_pct: {}, freight_rate: {},
  lumpsum_amount: {}, commission_pct: {}, address_commission_pct: {},
  loading_rate_mt_day: {}, discharging_rate_mt_day: {},
  demurrage_rate_usd_day: {}, despatch_rate_usd_day: {},
  voyage_cost_usd: {},
  // El margen ESPERADO puede ser negativo igual que el real: hay fletamentos
  // que se toman a pérdida para no perder el barco de la temporada.
  expected_margin_usd: { permitirNegativo: true },
};

router.post("/fixtures", fijar, (req, res) => {
  const u = req.user;
  const {
    vessel_id, shipowner_id, operator_id, broker_id, operation_id,
    cargo_description, cargo_quantity, cargo_unit, cargo_tolerance_pct,
    freight_type, freight_rate, freight_currency, lumpsum_amount,
    commission_pct, address_commission_pct,
    laycan_start, laycan_end, cancelling_date, loading_port, discharge_port,
    loading_rate_mt_day, discharging_rate_mt_day, laytime_type,
    demurrage_rate_usd_day, despatch_rate_usd_day, despatch_on,
    recap_text, cp_form, cp_signed_date,
    voyage_cost_usd, expected_margin_usd,
  } = req.body;

  for (const [campo, valor, validos] of [
    ["freight_type", freight_type, FREIGHT_TYPES()],
    ["laytime_type", laytime_type, LAYTIME_TYPES()],
    ["despatch_on",  despatch_on,  DESPATCH_ON()],
  ]) {
    if (valor != null && !validos.includes(valor)) {
      return res.status(400).json({ error: `${campo} no es de la lista`, valid: validos });
    }
  }

  const num = leerCifras(req.body, CIFRAS_FIXTURE);
  if (!num.ok) return res.status(400).json(num.error);

  // ─── DEFECTO 13 · Un fletamento con el cuerpo vacío ───────────────────────
  //
  // `POST /vessel-charter/fixtures` con `{}` respondía 201 y dejaba un
  // fletamento NUMERADO, con su entrada en la bitácora, sin buque, sin carga,
  // sin flete y sin puertos. Después hay que explicar qué es, y el consecutivo
  // de la serie de la empresa ya se gastó.
  //
  // LO QUE NO HAGO, Y ES LA DIFERENCIA CON LA RECOMENDACIÓN DE LA AUDITORÍA:
  // la auditoría proponía exigir buque, carga y tipo de flete. No lo aplico
  // porque QUÉ campos son obligatorios en un fletamento es una decisión
  // comercial del dueño —hay fletamentos que se abren con el recap y se
  // completan después—, y `freight_type` hoy no alimenta ningún cálculo, así
  // que exigirlo sería una regla mía disfrazada de técnica. Queda preguntado.
  //
  // Lo que SÍ es técnica y no asume nada: un registro que no trae NINGUNO de
  // sus propios campos no es un fletamento incompleto, es un número gastado.
  // Los cuatro que NO cuentan son los que la pantalla trae ya rellenos
  // (`freight_type`, `laytime_type`, `despatch_on`, `freight_currency`). Si
  // contaran, el guardar de un formulario en blanco pasaría igual, que es el
  // mismo defecto entrando por la puerta de la pantalla en vez de por la API.
  //
  // Y LA CLAVE SE NORMALIZA, que es lo que mi primera versión no hacía.
  //
  // El cuerpo llega DUPLICADO: `middleware/cuerpoFlexible.js` agrega el alias
  // en la otra convención de cada campo (GOS-121, defecto 19), así que un
  // cuerpo de cuatro campos prerrellenos llega con OCHO claves y las cuatro
  // gemelas en camelCase no estaban en la lista. Mi guarda las contaba como
  // dato y dejaba pasar el formulario en blanco.
  //
  // Lo medí porque la prueba de la pantalla en blanco falló, y la normalización
  // usa `aGuion` del propio middleware en vez de una copia a mano: una regla
  // copiada es la que se arregla en un sitio y no en el otro.
  const PRERRELLENOS = new Set(["freight_currency", "freight_type", "laytime_type", "despatch_on"]);
  const traeAlgo = Object.keys(req.body || {}).some(
    k => !PRERRELLENOS.has(aGuion(k)) && req.body[k] !== undefined
      && req.body[k] !== null && req.body[k] !== "");
  if (!traeAlgo) {
    return res.status(400).json({ error: "FLETAMENTO_SIN_DATOS",
      detail: "Un fletamento sin un solo dato gastaría un consecutivo de la " +
              "serie y quedaría sin forma de identificarlo. Indique al menos " +
              "el buque, la carga o los puertos." });
  }

  // Se ESCRIBE y se cuenta, por lo de GOS-128.
  const empresa = tenant.organizacionParaNumerar(req);
  const fixNum = nextFixtureNumber(empresa);
  const r = db.prepare(
    `INSERT INTO charter_fixtures
     (fixture_number,operation_id,vessel_id,shipowner_id,operator_id,broker_id,
      cargo_description,cargo_quantity,cargo_unit,cargo_tolerance_pct,
      freight_type,freight_rate,freight_currency,lumpsum_amount,
      commission_pct,address_commission_pct,
      laycan_start,laycan_end,cancelling_date,loading_port,discharge_port,
      loading_rate_mt_day,discharging_rate_mt_day,laytime_type,
      demurrage_rate_usd_day,despatch_rate_usd_day,despatch_on,
      recap_text,cp_form,cp_signed_date,voyage_cost_usd,expected_margin_usd,
      created_by,organization_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(fixNum,operation_id||null,vessel_id||null,shipowner_id||null,operator_id||null,broker_id||null,
    cargo_description||null,num.vals.cargo_quantity,cargo_unit||null,num.vals.cargo_tolerance_pct,
    freight_type||null,num.vals.freight_rate,freight_currency||"USD",num.vals.lumpsum_amount,
    num.vals.commission_pct,num.vals.address_commission_pct,
    laycan_start||null,laycan_end||null,cancelling_date||null,loading_port||null,discharge_port||null,
    num.vals.loading_rate_mt_day,num.vals.discharging_rate_mt_day,laytime_type||null,
    num.vals.demurrage_rate_usd_day,num.vals.despatch_rate_usd_day,despatch_on||null,
    recap_text||null,cp_form||null,cp_signed_date||null,num.vals.voyage_cost_usd,num.vals.expected_margin_usd,
    u.username, empresa);

  const fixId = r.lastInsertRowid;
  charterAudit(fixId, null, "FIXTURE_CREATED", u.username, u.role, null, { fixture_number: fixNum }, null);

  // Auto-alert if laycan within 7 days
  if (laycan_start) {
    // GOS-245 · El reloj del proceso corre en UTC y la operación en UTC−5, así
    // que a las 19:00 de Bogotá el servidor ya está en el día siguiente: un
    // laycan que empieza hoy daba −1 día y el aviso NO salía, justo el día en
    // que más importa. `diasEntre` compara dos días, no dos instantes.
    const daysToLaycan = fecha.diasEntre(fecha.hoy(), laycan_start);
    if (daysToLaycan !== null && daysToLaycan <= 7 && daysToLaycan >= 0) {
      autoAlert(fixId, null, vessel_id, "LAYCAN_APPROACHING", "HIGH",
        `Laycan de ${fixNum} comienza en ${Math.ceil(daysToLaycan)} días (${laycan_start})`);
    }
  }

  res.status(201).json({ id: fixId, fixture_number: fixNum });
});

router.patch("/fixtures/:id", editar60, (req, res) => {
  const u = req.user;
  const f = fixturePropio(req, req.params.id);
  if (!f) return res.status(404).json({ error: "Fixture no encontrado" });

  const allowed = ["status","recap_text","cp_signed_date","cp_form","actual_margin_usd",
    "voyage_cost_usd","cancelling_date","laycan_start","laycan_end"];
  const fields = []; const vals = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) { fields.push(`${k}=?`); vals.push(req.body[k]); }
  }
  // GOS-25 · El POST de fletamentos valida sus listas; este PATCH no validaba
  // nada, y permite dos campos de dinero: el margen real y el costo del viaje.
  // Un texto ahí se guarda como texto en una columna REAL por afinidad de
  // SQLite, y revienta más tarde en otra pantalla.
  //
  // GOS-245 · Pasa al MISMO lector que el alta, y no es cosmética: con
  // `camposNumericos` este PATCH rechazaba "25000" —una cadena, que es lo que
  // manda un `<input>`— y aceptaba... nada más, porque no convertía. Ahora
  // rechaza lo ambiguo y lo que no es número, y además CONVIERTE, así que la
  // columna REAL no recibe texto por ningún camino. El margen y el costo
  // pueden ser negativos: un viaje puede dar pérdida.
  const numP = leerCifras(req.body, {
    actual_margin_usd: { permitirNegativo: true },
    voyage_cost_usd:   { permitirNegativo: true },
  });
  if (!numP.ok) return res.status(400).json(numP.error);
  for (const k of ["actual_margin_usd", "voyage_cost_usd"]) {
    const i = fields.indexOf(`${k}=?`);
    if (i >= 0) vals[i] = numP.vals[k];
  }

  if (!fields.length) return res.status(400).json({ error: "Nada que actualizar" });
  fields.push("updated_at=datetime('now')");
  // La escritura deriva su propio filtro: la guarda vecina se borra en un
  // refactor y el UPDATE queda abierto sin que nada avise.
  const fu = filtroDeEmpresa(req);
  const cambio = db.prepare(`UPDATE charter_fixtures SET ${fields.join(",")}
    WHERE id=? AND (? = 1 OR organization_id = ?)`)
    .run(...vals, f.id, ...paramsDeEmpresa(req));
  if (!cambio.changes) return res.status(404).json({ error: "Fixture no encontrado" });
  charterAudit(f.id, null, "FIXTURE_UPDATED", u.username, u.role, null, req.body, null);
  res.json({ ok: true });
});

router.post("/fixtures/:id/versions", crear60, (req, res) => {
  const u = req.user;
  const f = fixturePropio(req, req.params.id);
  if (!f) return res.status(404).json({ error: "Fixture no encontrado" });
  const { recap_text, change_note } = req.body;
  const newVersion = (f.cp_version || 1) + 1;
  // GOS-251 · El INSERT DERIVA el alcance del padre con `INSERT ... SELECT`, en
  // vez de confiar en que `fixturePropio` se comprobó arriba. Es una sola
  // sentencia, así que no hay ventana entre comprobar el fletamento y colgarle
  // la versión — y la versión del recap es el documento que dice qué se acordó.
  const insVer = db.prepare(
    `INSERT INTO charter_fixture_versions (fixture_id,version,recap_text,changed_by,change_note)
     SELECT cf.id, ?, ?, ?, ? FROM charter_fixtures cf
      WHERE cf.id = ? AND (? = 1 OR cf.organization_id = ?)`
  ).run(newVersion, recap_text || f.recap_text, u.username, change_note || null,
        f.id, ...paramsDeEmpresa(req));
  if (!insVer.changes) return res.status(404).json({ error: "Fixture no encontrado" });
  if (recap_text) {
    const fv = filtroDeEmpresa(req);
    db.prepare(`UPDATE charter_fixtures SET recap_text=?,cp_version=?,
      updated_at=datetime('now')
      WHERE id=? AND (? = 1 OR organization_id = ?)`)
      .run(recap_text, newVersion, f.id, ...paramsDeEmpresa(req));
  }
  charterAudit(f.id, null, "CP_VERSION_SAVED", u.username, u.role, null, { version: newVersion }, change_note || null);
  res.status(201).json({ ok: true, version: newVersion });
});

// ── Financials ────────────────────────────────────────────────────────────────

router.get("/fixtures/:id/financials", ver60, (req, res) => {
  // GOS-240 · El número del fixture viene de la PETICIÓN. Sin comprobarlo, los
  // financieros del viaje de otra empresa se leían enteros: cada partida con su
  // importe, su moneda y su contraparte.
  const fp = fixturePropio(req, req.params.id);
  if (!fp) return res.status(404).json({ error: "Fixture no encontrado" });
  res.json(db.prepare(
    `SELECT vf.*, cp.name as counterparty_name FROM voyage_financials vf
     LEFT JOIN charter_parties cp ON cp.id=vf.counterparty_id
     JOIN charter_fixtures cf ON cf.id = vf.fixture_id
     WHERE vf.fixture_id=? AND (? = 1 OR cf.organization_id = ?)
     ORDER BY vf.created_at DESC`
  ).all(fp.id, ...paramsDeEmpresa(req)));
});

router.post("/fixtures/:id/financials", crear60, (req, res) => {
  const u = req.user;
  // GOS-240 · Acá era PEOR que leer: sin comprobar el fixture, una empresa le
  // metía una partida de plata —con importe, moneda y contraparte— al
  // fletamento de otra.
  const fp = fixturePropio(req, req.params.id);
  if (!fp) return res.status(404).json({ error: "Fixture no encontrado" });
  const { item_type, description, amount, currency, direction, due_date, voyage_id, counterparty_id, status } = req.body;
  if (!item_type) return res.status(400).json({ error: "item_type es obligatorio" });
  // GOS-245 · `amount` es LA cifra de esta tabla: la partida de plata del
  // fletamento. Entraba cruda, así que "1.500" dólares se guardaban como 1,5 y
  // "abc" se guardaba como la palabra en una columna REAL.
  const numF = leerCifras(req.body, { amount: { permitirNegativo: true } });
  if (!numF.ok) return res.status(400).json(numF.error);
  const r = db.prepare(
    `INSERT INTO voyage_financials (fixture_id,voyage_id,item_type,description,amount,currency,direction,due_date,counterparty_id,status,created_by)
     SELECT cf.id,?,?,?,?,?,?,?,?,?,? FROM charter_fixtures cf
      WHERE cf.id = ? AND (? = 1 OR cf.organization_id = ?)`
  ).run(voyage_id||null,item_type,description||null,numF.vals.amount,currency||"USD",direction||null,due_date||null,counterparty_id||null,status||"PENDING",u.username,
        fp.id, ...paramsDeEmpresa(req));
  if (!r.changes) return res.status(404).json({ error: "Fixture no encontrado" });
  res.status(201).json({ id: r.lastInsertRowid });
});

// ── Voyages ───────────────────────────────────────────────────────────────────

router.get("/voyages", ver20, (req, res) => {
  const u   = req.user;
  const lvl = roleLevel(u.role);
  const { status, fixture_id } = req.query;
  let q = `SELECT vv.*, cf.fixture_number, cf.loading_port, cf.discharge_port,
    v.vessel_name, v.imo_number
    FROM vessel_voyages vv
    JOIN charter_fixtures cf ON cf.id=vv.fixture_id
    JOIN vessels v ON v.id=vv.vessel_id
    WHERE (? = 1 OR cf.organization_id = ?)`;
  const empV = filtroDeEmpresa(req);
  if (!empV.ok) return res.status(403).json({ error: empV.error, detail: empV.detail });
  const p = [...empV.params];
  // CLIENT sees nothing here — they shouldn't call /voyages
  if (lvl < 40) return res.status(403).json({ error: "Acceso denegado" });
  if (status)     { q += ` AND vv.status=?`;     p.push(status); }
  if (fixture_id) { q += ` AND vv.fixture_id=?`; p.push(fixture_id); }
  q += ` ORDER BY vv.id DESC LIMIT 200`;
  res.json(db.prepare(q).all(...p));
});

router.get("/voyages/:id", ver20, (req, res) => {
  const u   = req.user;
  const lvl = roleLevel(u.role);
  const empVd = filtroDeEmpresa(req);
  if (!empVd.ok) return res.status(403).json({ error: empVd.error, detail: empVd.detail });
  const vv = db.prepare(
    `SELECT vv.*, cf.fixture_number, cf.demurrage_rate_usd_day, cf.despatch_rate_usd_day,
      cf.loading_rate_mt_day, cf.discharging_rate_mt_day, cf.laytime_type,
      v.vessel_name, v.imo_number
     FROM vessel_voyages vv
     JOIN charter_fixtures cf ON cf.id=vv.fixture_id
     JOIN vessels v ON v.id=vv.vessel_id
     WHERE vv.id=? AND (? = 1 OR cf.organization_id = ?)`
  ).get(req.params.id, ...empVd.params);
  if (!vv) return res.status(404).json({ error: "Viaje no encontrado" });

  const sof      = db.prepare(`SELECT * FROM statements_of_facts WHERE voyage_id=? ORDER BY id`).all(vv.id);
  const events   = db.prepare(`SELECT * FROM laytime_events WHERE voyage_id=? ORDER BY event_time`).all(vv.id);
  const calcs    = db.prepare(`SELECT * FROM laytime_calculations WHERE voyage_id=?`).all(vv.id);
  const audit    = lvl >= 45 ? db.prepare(`SELECT * FROM charter_audit WHERE voyage_id=? ORDER BY created_at DESC`).all(vv.id) : [];

  // CLIENT: strip internal fields
  if (lvl < 40) return res.status(403).json({ error: "Acceso denegado" });

  res.json({ ...vv, sof, laytime_events: events, laytime_calculations: calcs, audit });
});

router.post("/voyages", crear45, (req, res) => {
  const u = req.user;
  const { fixture_id, operation_id, vessel_id, pol_port, pod_port, pol_etd, pod_eta } = req.body;
  if (!fixture_id || !vessel_id)
    return res.status(400).json({ error: "fixture_id y vessel_id son obligatorios" });
  // ─── GOS-251 · UNA FUGA DE VERDAD, NO UN ARTEFACTO DE LA DETECTORA ────────
  //
  // `fixture_id` llega en el CUERPO y no se comprobaba en ninguna parte, así
  // que la empresa B podía crear un viaje sobre el fletamento de A: un buque
  // que no es suyo, en la lista de viajes de quien no lo fletó, y con todo lo
  // que cuelga del viaje —acta de hechos, eventos de laytime, cálculo de
  // demora, partidas de plata— colgando del fletamento ajeno.
  //
  // Es la misma forma que GOS-240 cerró en los financieros del fletamento, y
  // quedó abierta acá. La encontró el registro de `charter_fixtures` en la
  // detectora: la marca decía «la variable fixture_id viene de req.», y tenía
  // razón.
  //
  // El INSERT deriva el alcance del padre en UNA sentencia. Si el fletamento no
  // es de esta empresa no se escribe nada y la respuesta es 404, igual que si
  // no existiera: la diferencia entre 403 y 404 ya diría que existe.
  const r = db.prepare(
    `INSERT INTO vessel_voyages (fixture_id,operation_id,vessel_id,pol_port,pod_port,pol_etd,pod_eta)
     SELECT cf.id,?,?,?,?,?,? FROM charter_fixtures cf
      WHERE cf.id = ? AND (? = 1 OR cf.organization_id = ?)`
  ).run(operation_id||null,vessel_id,pol_port||null,pod_port||null,pol_etd||null,pod_eta||null,
        fixture_id, ...paramsDeEmpresa(req));
  if (!r.changes) return res.status(404).json({ error: "Fixture no encontrado" });
  const voyId = r.lastInsertRowid;
  charterAudit(fixture_id, voyId, "VOYAGE_CREATED", u.username, u.role, null, { pol_port, pod_port, pol_etd, pod_eta }, null);
  res.status(201).json({ id: voyId });
});

router.patch("/voyages/:id", editar42, (req, res) => {
  const u = req.user;
  const vv = viajePropio(req, req.params.id);
  if (!vv) return res.status(404).json({ error: "Viaje no encontrado" });

  const allowed = ["pol_etd","pol_atd","pod_eta","pod_ata","nor_tendered_at","nor_accepted_at",
    "berthed_at","commenced_loading_at","completed_loading_at","sailed_at",
    "nor_discharge_tendered_at","berthed_discharge_at","commenced_discharge_at",
    "completed_discharge_at","draft_survey_loading","draft_survey_discharge",
    "bl_date","bl_quantity","master_name","status"];
  const fields = []; const vals = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) { fields.push(`${k}=?`); vals.push(req.body[k]); }
  }
  // GOS-245 · Las tres cifras del viaje son las que se le facturan a alguien:
  // la cantidad del conocimiento de embarque (`bl_quantity`) es lo que el
  // armador cobra, y los calados son la medición con la que se discute un
  // faltante en destino.
  const numVV = leerCifras(req.body, {
    draft_survey_loading: {}, draft_survey_discharge: {}, bl_quantity: {},
  });
  if (!numVV.ok) return res.status(400).json(numVV.error);
  for (const k of ["draft_survey_loading", "draft_survey_discharge", "bl_quantity"]) {
    const i = fields.indexOf(`${k}=?`);
    if (i >= 0) vals[i] = numVV.vals[k];
  }
  if (!fields.length) return res.status(400).json({ error: "Nada que actualizar" });
  fields.push("updated_at=datetime('now')");
  // La escritura deriva su propio filtro por el fixture: la guarda vecina se
  // borra en un refactor y el UPDATE queda abierto.
  const fvv = filtroDeEmpresa(req);
  const cambio = db.prepare(`UPDATE vessel_voyages SET ${fields.join(",")}
    WHERE id=? AND fixture_id IN (SELECT id FROM charter_fixtures
      WHERE (? = 1 OR organization_id = ?))`)
    .run(...vals, vv.id, ...paramsDeEmpresa(req));
  if (!cambio.changes) return res.status(404).json({ error: "Viaje no encontrado" });
  charterAudit(vv.fixture_id, vv.id, "VOYAGE_UPDATED", u.username, u.role, null, req.body, null);

  // ETA overdue alert
  if (req.body.pod_eta) {
    // GOS-245 · Mismo reloj, efecto contrario y peor: `new Date().toISOString()`
    // en UTC adelanta el día desde las 19:00 de Bogotá, así que una ETA de HOY
    // se marcaba como vencida cinco horas antes de vencer, y la torre de
    // control recibía una alerta de retraso de un barco que llega a tiempo.
    const today = fecha.hoy();
    if (req.body.pod_eta < today && req.body.status && !["COMPLETED","CANCELLED"].includes(req.body.status)) {
      autoAlert(vv.fixture_id, vv.id, null, "ETA_DELAY", "HIGH",
        `ETA ${req.body.pod_eta} superada para viaje ID ${vv.id}`);
    }
  }

  res.json({ ok: true });
});

// ── SOF ───────────────────────────────────────────────────────────────────────

router.post("/voyages/:id/sof", crear42, (req, res) => {
  const u = req.user;
  // GOS-239 · El número del viaje viene de la PETICIÓN y hay que comprobarlo:
  // estas rutas escribían y leían directo con `req.params.id`, sin pasar por
  // ninguna lectura acotada, así que la empresa B le cargaba un acta o un
  // evento de laytime al viaje de A —y el evento de laytime alimenta el
  // cálculo de demora, que es plata que se cobra o se paga—.
  const vvp = viajePropio(req, req.params.id);
  if (!vvp) return res.status(404).json({ error: "Viaje no encontrado" });
  const { port_type, sof_text, agent_name, signed_by, signed_date } = req.body;
  if (!port_type) return res.status(400).json({ error: "port_type es obligatorio" });
  const malPuertoSof = fueraDeLista("statements_of_facts", "port_type", port_type);
  if (malPuertoSof) return res.status(400).json(malPuertoSof);
  const r = db.prepare(
    `INSERT INTO statements_of_facts (voyage_id,port_type,sof_text,agent_name,signed_by,signed_date,created_by)
     VALUES (?,?,?,?,?,?,?)`
  ).run(vvp.id,port_type,sof_text||null,agent_name||null,signed_by||null,signed_date||null,u.username);
  res.status(201).json({ id: r.lastInsertRowid });
});

router.get("/voyages/:id/sof", ver20, (req, res) => {
  // GOS-239 · El número del viaje viene de la PETICIÓN y hay que comprobarlo:
  // estas rutas escribían y leían directo con `req.params.id`, sin pasar por
  // ninguna lectura acotada, así que la empresa B le cargaba un acta o un
  // evento de laytime al viaje de A —y el evento de laytime alimenta el
  // cálculo de demora, que es plata que se cobra o se paga—.
  const vvp = viajePropio(req, req.params.id);
  if (!vvp) return res.status(404).json({ error: "Viaje no encontrado" });
  res.json(db.prepare(`SELECT * FROM statements_of_facts WHERE voyage_id=? ORDER BY id`).all(vvp.id));
});

// ── Laytime ───────────────────────────────────────────────────────────────────

router.post("/voyages/:id/laytime-events", crear42, (req, res) => {
  const u = req.user;
  // GOS-239 · El número del viaje viene de la PETICIÓN y hay que comprobarlo:
  // estas rutas escribían y leían directo con `req.params.id`, sin pasar por
  // ninguna lectura acotada, así que la empresa B le cargaba un acta o un
  // evento de laytime al viaje de A —y el evento de laytime alimenta el
  // cálculo de demora, que es plata que se cobra o se paga—.
  const vvp = viajePropio(req, req.params.id);
  if (!vvp) return res.status(404).json({ error: "Viaje no encontrado" });
  const { port_type, event_type, event_time, duration_hours, is_excluded, exclusion_reason, notes } = req.body;
  if (!port_type || !event_type || !event_time)
    return res.status(400).json({ error: "port_type, event_type y event_time son obligatorios" });
  // GOS-245 · MEDIDO: `port_type: "LOAD"` respondía 500 con el mensaje de la
  // base asomando —«CHECK constraint failed»—. Es el defecto 7 de la auditoría
  // vivo en una ruta escrita después de cerrarlo. La lista se deriva del propio
  // CHECK, así que no puede desfasarse de lo que la base acepta.
  const malPuerto = fueraDeLista("laytime_events", "port_type", port_type);
  if (malPuerto) return res.status(400).json(malPuerto);
  // GOS-245 · `duration_hours` ALIMENTA EL CÁLCULO DE DEMORA: las horas usadas
  // menos las concedidas, por la tarifa diaria. Es la cadena más cara del
  // módulo, y entraba cruda por los dos extremos —las horas acá y la tarifa en
  // el alta del fletamento—.
  const numL = leerCifras(req.body, { duration_hours: {} });
  if (!numL.ok) return res.status(400).json(numL.error);
  const r = db.prepare(
    `INSERT INTO laytime_events (voyage_id,port_type,event_type,event_time,duration_hours,is_excluded,exclusion_reason,notes,created_by)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(vvp.id,port_type,event_type,event_time,numL.vals.duration_hours,is_excluded?1:0,exclusion_reason||null,notes||null,u.username);
  res.status(201).json({ id: r.lastInsertRowid });
});

router.get("/voyages/:id/laytime-events", ver42, (req, res) => {
  // GOS-239 · El número del viaje viene de la PETICIÓN y hay que comprobarlo:
  // estas rutas escribían y leían directo con `req.params.id`, sin pasar por
  // ninguna lectura acotada, así que la empresa B le cargaba un acta o un
  // evento de laytime al viaje de A —y el evento de laytime alimenta el
  // cálculo de demora, que es plata que se cobra o se paga—.
  const vvp = viajePropio(req, req.params.id);
  if (!vvp) return res.status(404).json({ error: "Viaje no encontrado" });
  res.json(db.prepare(`SELECT * FROM laytime_events WHERE voyage_id=? ORDER BY event_time`).all(vvp.id));
});

router.post("/voyages/:id/calculate-laytime", editar42, (req, res) => {
  const u = req.user;
  const vv = viajePropio(req, req.params.id);
  if (!vv) return res.status(404).json({ error: "Viaje no encontrado" });
  const results = calculateLaytime(parseInt(req.params.id, 10), paramsDeEmpresa(req));
  charterAudit(vv.fixture_id, vv.id, "LAYTIME_CALCULATED", u.username, u.role, null,
    results.map(r => ({ port_type: r.port_type, balance_hours: r.balance_hours,
      demurrage_amount: r.demurrage_amount, despatch_amount: r.despatch_amount })), null);
  res.json(results);
});

// ── Alerts ────────────────────────────────────────────────────────────────────

router.get("/alerts", ver40, (req, res) => {
  const { acknowledged } = req.query;
  // GOS-240 · Las alertas de un fletamento ajeno decían su número y su motivo.
  const empA = filtroDeEmpresa(req);
  if (!empA.ok) return res.status(403).json({ error: empA.error, detail: empA.detail });
  let q = `SELECT ca.*, cf.fixture_number FROM charter_alerts ca
    LEFT JOIN charter_fixtures cf ON cf.id=ca.fixture_id
    WHERE (? = 1 OR cf.organization_id = ?)`;
  const p = [...empA.params];
  if (acknowledged !== undefined) { q += ` AND ca.acknowledged=?`; p.push(acknowledged === "true" ? 1 : 0); }
  q += ` ORDER BY ca.created_at DESC LIMIT 100`;
  res.json(db.prepare(q).all(...p));
});

router.patch("/alerts/:id/acknowledge", editar40, (req, res) => {
  const u = req.user;
  // GOS-240 · Reconocer una alerta ajena la APAGA para su dueño: la alerta
  // queda marcada como vista por alguien de otra empresa, y quien tenía que
  // actuar deja de verla. No es una lectura de más: es apagarle el aviso.
  const fa = filtroDeEmpresa(req);
  if (!fa.ok) return res.status(403).json({ error: fa.error, detail: fa.detail });
  const cambio = db.prepare(
    `UPDATE charter_alerts SET acknowledged=1,acknowledged_by=?,
       acknowledged_at=datetime('now')
     WHERE id=? AND fixture_id IN (SELECT id FROM charter_fixtures WHERE (? = 1 OR organization_id = ?))`
  ).run(u.username, req.params.id, ...fa.params);
  if (!cambio.changes) return res.status(404).json({ error: "Alerta no encontrada" });
  res.json({ ok: true });
});

// ── Dashboard ─────────────────────────────────────────────────────────────────

router.get("/dashboard/summary", ver40, (req, res) => {
  const u   = req.user;
  const lvl = roleLevel(u.role);
  if (u.role === "CLIENT" || u.role === "SUPPLIER")
    return res.status(403).json({ error: "Acceso denegado" });

  // GOS-245 · El tercer sitio del mismo reloj, y el que se ve: el contador de
  // «ETA vencida» del tablero. Desde las 19:00 de Bogotá contaba como atrasados
  // los barcos que llegan HOY, así que el tablero de la tarde mostraba retrasos
  // que no existen y quien lo mira aprende a no creerle.
  const today = fecha.hoy();
  const ACTIVE = ["PENDING","AT_LOAD_PORT","LOADING","LADEN","AT_DISCHARGE_PORT","DISCHARGING"];
  const placeholders = ACTIVE.map(() => "?").join(",");

  // ─── GOS-240 · EL TABLERO CONTABA LA FLOTA DEL GRUPO ENTERO ───────────────
  //
  // Siete contadores y la suma de demoras, todos sin filtro de empresa: una
  // empresa veía cuántos buques tiene la otra en el agua, cuántos atrasados y
  // **cuánta demora está pagando**. El filtro se deriva por el fixture, que es
  // el padre de los viajes y de las alertas.
  const empT = filtroDeEmpresa(req);
  if (!empT.ok) return res.status(403).json({ error: empT.error, detail: empT.detail });
  const DEL_FIXTURE = `fixture_id IN (SELECT id FROM charter_fixtures WHERE (? = 1 OR organization_id = ?))`;

  const activeVoyages    = db.prepare(`SELECT COUNT(*) AS n FROM vessel_voyages
    WHERE status IN (${placeholders}) AND ${DEL_FIXTURE}`).get(...ACTIVE, ...empT.params);
  const atLoadPort       = db.prepare(`SELECT COUNT(*) AS n FROM vessel_voyages
    WHERE status IN ('AT_LOAD_PORT','LOADING') AND ${DEL_FIXTURE}`).get(...empT.params);
  const ladenInTransit   = db.prepare(`SELECT COUNT(*) AS n FROM vessel_voyages
    WHERE status='LADEN' AND ${DEL_FIXTURE}`).get(...empT.params);
  const atDischarge      = db.prepare(`SELECT COUNT(*) AS n FROM vessel_voyages
    WHERE status IN ('AT_DISCHARGE_PORT','DISCHARGING') AND ${DEL_FIXTURE}`).get(...empT.params);
  const etaOverdue       = db.prepare(`SELECT COUNT(*) AS n FROM vessel_voyages
    WHERE pod_eta < ? AND status NOT IN ('COMPLETED','CANCELLED')
      AND ${DEL_FIXTURE}`).get(today, ...empT.params);
  const activeFixtures   = db.prepare(`SELECT COUNT(*) AS n FROM charter_fixtures
    WHERE status='FIXED' AND (? = 1 OR organization_id = ?)`).get(...empT.params);
  const openAlerts       = db.prepare(`SELECT COUNT(*) AS n FROM charter_alerts
    WHERE acknowledged=0 AND ${DEL_FIXTURE}`).get(...empT.params);
  // GOS-65 · La suma se hace en unidades menores, no en SQL.
  //
  // LA RAZÓN REAL, Y NO ES LA QUE CREÍ AL EMPEZAR
  //
  // Primero escribí que el paliativo —redondear el resultado de `SUM()`— no
  // servía. Lo medí y era FALSO: SQLite 3.45 suma con compensación de Kahan, la
  // deriva no pasa de 1,5e-5 ni con cien mil términos de siete cifras, y el
  // redondeo la recupera en todos los casos que probé. El paliativo aguantaba.
  //
  // Lo que sí justifica sacar la suma de SQL son dos cosas concretas:
  //
  //   1. DEPENDE DE LA COMPENSACIÓN DE SQLITE, que es una garantía de ESTE
  //      motor y de esta versión. La migración a PostgreSQL está en la cola de
  //      trabajo, y allí `SUM(double precision)` NO compensa: la deriva crece
  //      con el número de términos y puede pasar del medio centavo.
  //
  //   2. El valor queda EXACTO antes de cualquier comparación, no solo al
  //      mostrarlo. Un tope que decide si se acredita más de lo facturado no
  //      debería depender de que alguien se acuerde de redondear antes.
  //
  // O sea: no arreglé un error de plata que estuviera saliendo hoy. Quité una
  // dependencia de una garantía del motor de base de datos antes de cambiarlo.
  //
  // Las demoras se liquidan en dólares por construcción —la tarifa se llama
  // `demurrage_rate_usd_day`— así que el exponente es el del dólar.
  const demoras = db.prepare(
    `SELECT lc.demurrage_amount AS v FROM laytime_calculations lc
     JOIN vessel_voyages vv ON vv.id=lc.voyage_id
     JOIN charter_fixtures cf ON cf.id = vv.fixture_id
     WHERE vv.status IN (${placeholders}) AND (? = 1 OR cf.organization_id = ?)`
  ).all(...ACTIVE, ...empT.params);
  const totalDemurrage = { total: M.toDecimal(
    M.sumRates(demoras.map(d => d.v ?? 0), "USD", 2)) };
  // GOS-240 · Los laycan que vienen también eran del grupo entero: esa lista
  // dice qué buques va a cargar la otra empresa, en qué puerto y qué día.
  const upcomingLaycan = db.prepare(
    `SELECT fixture_number,laycan_start,laycan_end,loading_port FROM charter_fixtures
     WHERE laycan_start BETWEEN ? AND date(?,'+14 days')
       AND status NOT IN ('CANCELLED','COMPLETED') AND (? = 1 OR organization_id = ?)
     ORDER BY laycan_start LIMIT 10`
  ).all(today, today, ...empT.params);

  res.json({
    active_voyages:      activeVoyages.n,
    at_load_port:        atLoadPort.n,
    laden_in_transit:    ladenInTransit.n,
    at_discharge_port:   atDischarge.n,
    eta_overdue:         etaOverdue.n,
    active_fixtures:     activeFixtures.n,
    open_alerts:         openAlerts.n,
    total_demurrage_usd: totalDemurrage.total,
    upcoming_laycan:     upcomingLaycan,
  });
});

module.exports = router;
