"use strict";
// Seguridad y Salud en el Trabajo.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
// GOS-64 · «Este año» es el año del día de la OPERACIÓN, no del reloj del
// proceso: en Bogotá el 31 de diciembre a las 19:00 el reloj UTC ya dice el
// año entrante, y quien pidiera «el plan de este año» recibiría el del
// siguiente, vacío.
const consecutivo = require("../services/consecutivo");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const sst = require("../services/occupationalSafety");
const fm = require("../services/firmas");
const { topeLimite, audit, ipDeLaPeticion, cifrasDelCuerpo } = require("./_helpers");
const pii = require("../utils/piiCrypto");
const tenant = require("../services/tenantScope");
// GOS-61 · El calendario de festivos, para decir la FECHA del plazo legal y no
// dejar la cuenta de días hábiles al lector.
const cal = require("../services/calendario");
const fechaLocal = require("../utils/fechaLocal");

// ─── GOS-56 · El alcance de organización, en un solo sitio ──────────────────
//
// EL DEFECTO
//
// Once tablas `sst_*` no tenían columna de organización, así que ninguna
// consulta la filtraba. Y eran INVISIBLES para las dos detectoras de fuga: la
// estricta exige `organization_id` en el SQL de las tablas con alcance, y una
// tabla SIN la columna nunca entra a su lista. El punto ciego era la ausencia
// de la columna, no la consulta.
//
// POR QUÉ PESA MÁS ACÁ QUE EN OTROS MÓDULOS
//
// Un permiso de trabajo en altura, un examen médico ocupacional y un accidente
// son de UNA empresa. Si el grupo opera dos, el responsable de SST de una no
// tiene por qué ver los accidentes de la otra, y menos los exámenes médicos de
// su gente —que además son dato sensible de salud, cifrado desde GOS-49—.
//
// POR QUÉ UN AYUDANTE Y NO LA CONDICIÓN ESCRITA EN CADA CONSULTA
//
// Son treinta consultas. Escribir la condición treinta veces es cómo nació el
// problema de las siete copias de la condición de vigencia, que costó quince
// pruebas rojas cinco horas al día durante semanas. Acá la regla vive en dos
// funciones y las treinta las llaman.
function alcance(req, res) {
  const a = tenant.scope(req.user);
  if (!a.ok) {
    res.status(403).json({ ok: false, error: a.error, detail: a.detail });
    return null;
  }
  return a;
}

// El fragmento de filtro y sus parámetros. `crossOrg` es el operador de
// plataforma, que es el único que puede cruzar la frontera: la marca está en el
// usuario y no se hereda de un rol.
// El parámetro se llama `alc` y no `a` a propósito.
//
// Un renombrado global de `a.organizationId` a `alc.organizationId` —que hice
// para quitar una colisión de nombres en los manejadores— alcanzó el INTERIOR de
// esta función, cuyo parámetro se llamaba `a`. Quedó leyendo una variable que
// acá no existe y toda consulta acotada reventaba con ReferenceError.
//
// Dos lecciones, y las dos me costaron una vuelta: una variable de una letra en
// código ajeno colisiona, y un renombrado global tiene radio de acción. Con el
// parámetro llamado igual que el argumento, las dos cosas dejan de poder pasar.
// DELEGA EN `tenant.filterFor`, QUE YA EXISTÍA PARA ESTO
//
// Mi primera versión armaba la condición acá. Era un duplicado:
// `services/tenantScope.js` tiene `filterFor(user, {alias})` desde antes,
// documentado como «arma el filtro de organización para una consulta», y estaba
// en mi propia lista de funciones que no necesitan ruta porque son mecánica.
//
// Escribirla dos veces es exactamente el problema de las siete copias de la
// condición de vigencia, que costó quince pruebas rojas cinco horas al día. Que
// la segunda copia fuera mía y escrita el mismo día en que arreglé la primera
// no la hace menos copia.
//
// Lo único que se adapta es la forma: `filterFor` devuelve `sql: ""` cuando el
// operador de plataforma cruza la frontera, y acá conviene `1=1` para que las
// plantillas de SQL no tengan que decidir si poner WHERE.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}


// ─── GOS-49 · Los datos de salud y de identidad van cifrados ────────────────
//
// EL DEFECTO (GRAVE 6 del auditor de seguridad)
//
// Once tablas `sst_*` guardaban en TEXTO PLANO el nombre y el documento de
// identidad de personas, y con ellos datos de salud: la aptitud de un examen
// médico, sus restricciones y recomendaciones, el tipo de lesión de un
// accidente y la parte del cuerpo afectada.
//
// Bajo la Ley 1581 de 2012 un dato de salud es DATO SENSIBLE, con protección
// reforzada: no basta con que el módulo tenga puerta, el dato no puede estar
// legible para quien llegue a la base.
//
// LO QUE HACE ESTE DEFECTO PARTICULAR
//
// El archivo YA rechaza guardar el diagnóstico, y lo explica bien: «es dato
// sensible y queda en custodia del médico, no en el sistema». O sea que quien
// lo escribió entendió perfectamente la sensibilidad. Pero la aptitud, las
// restricciones, las recomendaciones y el documento de identidad —que son del
// mismo expediente y de la misma persona— quedaron en claro.
//
// Es el patrón que lleva repitiéndose todo el proyecto: el principio correcto
// aplicado a un campo y no a los de al lado. Por eso la regla va en UNA tabla
// acá, y no en catorce sitios donde el número quince se olvida.
//
// POR QUÉ ESTAS COLUMNAS Y NO MÁS
//
// Se cifra lo que identifica a la persona y lo que habla de su cuerpo.
// Comprobado antes de tocarlas: ninguna de estas columnas aparece en un WHERE,
// un GROUP BY ni un condicional, así que cifrarlas no rompe ninguna consulta.
// El cifrado usa un vector distinto cada vez, así que una columna cifrada ya no
// se puede filtrar ni agrupar: hacerlo con una columna que SÍ se filtra
// rompería el módulo en silencio.
//
// `location`, `description`, `immediate_causes` y `basic_causes` NO se cifran:
// son el relato del hecho y la investigación, los lee el comité y alimentan los
// indicadores. Cifrarlos apagaría el módulo sin proteger a nadie más de lo que
// ya protege cifrar quién es la persona.
const COLUMNAS_CIFRADAS = {
  sst_medical_exams:   ["person_name", "person_document", "aptitude",
                        "restrictions", "recommendations"],
  sst_incidents:       ["person_name", "person_document", "injury_type",
                        "body_part", "witnesses"],
  sst_ppe_deliveries:  ["person_name", "person_document"],
};

// Cifra los campos de un objeto que correspondan a esa tabla.
// Se cifra solo si hay clave, igual que los otros seis archivos que ya usan
// este cifrador. No es laxitud: `pii.encrypt` LANZA cuando no hay clave, así
// que cifrar sin preguntar convierte la falta de una variable de entorno en un
// 500 en cada alta de examen médico. Lo probé: eso fue lo primero que pasó.
//
// La protección en producción NO está acá: está en `pii.bloqueaSinCifrado`, que
// responde 503 antes de guardar si falta la clave. La diferencia importa —el
// desarrollo sigue funcionando sin clave, y producción se niega a escribir en
// claro— y es la disciplina que GOS-31 ya fijó para los documentos de identidad.
function cifrarPara(tabla, datos) {
  const salida = { ...datos };
  if (!pii.isConfigured()) return salida;
  for (const c of COLUMNAS_CIFRADAS[tabla] || []) {
    if (salida[c] !== null && salida[c] !== undefined && salida[c] !== "") {
      salida[c] = pii.encrypt(String(salida[c]));
    }
  }
  return salida;
}

// Descifra una fila, o una lista de filas, que venga de esa tabla.
//
// `pii.decrypt` devuelve el valor tal cual si no tiene la forma de un texto
// cifrado, así que las filas que ya estaban guardadas en claro siguen
// leyéndose. Es lo que permite poner esto sin migrar la base: lo viejo se lee,
// lo nuevo se guarda cifrado.
function descifrarDe(tabla, filas) {
  const cols = COLUMNAS_CIFRADAS[tabla] || [];
  if (!cols.length) return filas;
  const una = (f) => {
    if (!f) return f;
    const salida = { ...f };
    for (const c of cols) if (salida[c]) salida[c] = pii.decrypt(salida[c]);
    return salida;
  };
  return Array.isArray(filas) ? filas.map(una) : una(filas);
}

const M = "sst";
const ok  = (res, d = {}) => res.json({ ok: true, ...d });
const bad = (res, code, extra = {}) => res.status(400).json({ ok: false, error: code, ...extra });

// La bitácora la escribe el andamiaje común. Esta ruta tenía su propia copia
// de `audit()`, idéntica a la de los otros cuatro módulos y con el mismo
// defecto: insertaba en columnas que no existían y omitía `username`, que es
// NOT NULL, así que la inserción fallaba siempre y el try/catch silencioso se
// lo tragaba. Cinco copias del mismo error es lo que pasa cuando se duplica
// una función en lugar de importarla.
const clientIp = (req) => ipDeLaPeticion(req);

router.use(authenticate);

// ─── Tablero ─────────────────────────────────────────────────────────────────
router.get("/dashboard", requirePerm(M, "VER"), (req, res) => {
  try {
    // ─── GOS-474 · EL MES DE LA OPERACIÓN, NO EL DE UTC ───────────────────
    //
    // Decía `new Date().toISOString().slice(0, 7)`, que es el mes en UTC. El
    // último día de cada mes, entre las 19:00 y la medianoche de Bogotá, UTC ya
    // es el mes siguiente: el tablero mostraba un mes que todavía no empezó.
    //
    // Y eso no sale como un número raro: `computeIndicators` acota por el rango
    // de ese mes, así que sale CERO accidentes, cero días perdidos, cero todo.
    // Se lee como un mes perfecto justo el día del cierre mensual.
    //
    // `fecha.hoy()` da el día de la operación; sus siete primeros caracteres son
    // su mes.
    const period = req.query.period || fechaLocal.hoy().slice(0, 7);
    const workers = Number(req.query.workers) || null;
    const exp = sst.upcomingExpirations(Number(req.query.days) || 30, req.user);
    const f = filtro(req);
    const plan = db.prepare(
      `SELECT id, year FROM sst_annual_plans WHERE ${f.sql}
        ORDER BY year DESC LIMIT 1`).get(...f.params);
    return ok(res, {
      period,
      indicadores: workers ? sst.computeIndicators({ period, workers }, req.user) : null,
      vencimientos: exp,
      permisos_abiertos: exp.permisos_abiertos.length,
      permisos_vencidos: exp.permisos_abiertos.filter(p => p.vencido).length,
      examenes_vencidos: exp.examenes.filter(e => e.vencido).length,
      plan: plan ? { ...plan, ...sst.planProgress(plan.id, undefined, req.user) } : null,
      peligros_no_aceptables: db.prepare(
        `SELECT COUNT(*) c FROM sst_hazards
          WHERE active = 1 AND risk_level IN ('I','II') AND ${f.sql}`).get(...f.params).c,
      accidentes_mes: db.prepare(
        `SELECT COUNT(*) c FROM sst_incidents WHERE incident_type = 'ACCIDENTE'
         AND strftime('%Y-%m', occurred_at) = ? AND ${f.sql}`)
        .get(period, ...f.params).c,
    });
  } catch (e) {
    console.error("[GET /sst/dashboard]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Matriz de peligros ──────────────────────────────────────────────────────
router.get("/hazards", requirePerm(M, "VER"), (req, res) => {
  const f = filtro(req, "h");
  return ok(res, { hazards: db.prepare(`SELECT h.*, p.name AS process_name
    FROM sst_hazards h LEFT JOIN mg_processes p ON p.id = h.process_id
    WHERE h.active = 1 AND ${f.sql}
    ORDER BY h.nr DESC NULLS LAST, h.code`).all(...f.params) });
});

router.post("/hazards", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.activity)    return bad(res, "ACTIVITY_REQUIRED");
    if (!b.hazard_desc) return bad(res, "HAZARD_DESC_REQUIRED");
    // ─── GOS-249 · LAS CIFRAS DE LA MATRIZ DE PELIGROS ───────────────────────
    //
    // `nd`, `ne` y `nc` son los niveles de deficiencia, exposición y
    // consecuencia de la GTC 45, y de ellos sale el NIVEL DE RIESGO y la
    // aceptabilidad: si un trabajo se puede hacer o no. Son escalas cortas
    // —la deficiencia va de 0 a 10— así que una cifra con separador de miles
    // no tiene lectura posible, y entraba igual.
    //
    // `exposed_count` es cuánta gente está expuesta. Una matriz que dice que
    // hay 1,5 personas expuestas a un riesgo alto no se puede presentar a
    // nadie, y es el documento que se le muestra al ministerio.
    const numPEL = cifrasDelCuerpo(b, {
      nd: {}, ne: {}, np: {}, nc: {}, nr: {}, exposed_count: {},
    });
    if (!numPEL.ok) return res.status(400).json({ ok: false, ...numPEL.error });
    const calc = (b.nd != null && b.ne != null && b.nc != null)
      ? sst.gtc45({ nd: b.nd, ne: b.ne, nc: b.nc }) : null;
    const alc = alcance(req, res);
    if (!alc) return;
    // GOS-126 · El consecutivo se pide DESPUÉS de resolver el alcance: la
    // serie es por empresa, así que necesita saber de cuál. Mi primera
    // versión lo pedía antes y usaba una variable que no existía todavía.
    const code = b.code || sst.nextCode("PEL", "sst_hazards", "code", alc.organizationId ?? null);
    const info = db.prepare(`INSERT INTO sst_hazards
      (code, process_id, activity, routine, hazard_class, hazard_desc, effects,
       existing_source, existing_medium, existing_person, nd, ne, np, nc, nr,
       risk_level, acceptability, exposed_count, proposed_controls, prepared_by, valid_from, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      code, b.process_id ?? null, b.activity, b.routine === false ? 0 : 1,
      b.hazard_class || "OTRO", b.hazard_desc, b.effects ?? null,
      b.existing_source ?? null, b.existing_medium ?? null, b.existing_person ?? null,
      numPEL.vals.nd, numPEL.vals.ne, calc?.np ?? numPEL.vals.np, numPEL.vals.nc, calc?.nr ?? numPEL.vals.nr,
      calc?.risk_level ?? null, calc?.acceptability ?? null, numPEL.vals.exposed_count,
      b.proposed_controls ?? null, req.user.id, b.valid_from ?? null, alc.organizationId ?? null);
    audit(req, "SST_HAZARD_CREATE", "sst_hazard", info.lastInsertRowid, { code, nr: calc?.nr });
    return ok(res, { id: info.lastInsertRowid, code, ...(calc || {}) });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "DUPLICATE_CODE" });
    console.error("[POST /sst/hazards]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Permisos de trabajo ─────────────────────────────────────────────────────
router.get("/permits", requirePerm(M, "VER"), (req, res) => {
  const { status, limit = 100 } = req.query;
  const alc = alcance(req, res);
  if (!alc) return;
  const f = filtro(req);
  let q = `SELECT * FROM sst_work_permits WHERE ${f.sql}`;
  // Los parámetros del filtro de organización van PRIMERO: su condición es la
  // primera del WHERE, y SQLite ata por posición. Arrancar con [] dejaría el
  // estado atado al organization_id y la consulta devolvería cualquier cosa.
  const p = [...f.params];
  if (status) { q += " AND status = ?"; p.push(status); }
  q += " ORDER BY id DESC LIMIT ?"; p.push(topeLimite(limit));
  const permits = db.prepare(q).all(...p).map(x => ({
    ...x, effective_status: sst.permitStatus(x),
    signatures: fm.firmasDe("sst_work_permit", x.id),
  }));
  return ok(res, { permits });
});

// Emitir un permiso exige permiso de aprobación: es autorización de un trabajo
// que puede matar a alguien, no un registro administrativo.
router.post("/permits", requirePerm(M, "APROBAR"), (req, res) => {
  try {
    const b = req.body || {};
    const errors = sst.validatePermit(b);
    if (errors.length) return bad(res, "PERMIT_INVALID", { errors });
    // GOS-246 · Las mediciones se guardan CONVERTIDAS. `validatePermit` ya
    // rechazó lo ambiguo y lo ilegible; esto es la otra mitad: sin convertir,
    // la cadena entra en una columna REAL por afinidad de SQLite y el permiso
    // queda con una palabra donde va la medición del oxígeno.
    const med = sst.leerMediciones(b).vals;
    const alc = alcance(req, res);
    if (!alc) return;
    // GOS-126 · El consecutivo se pide DESPUÉS de resolver el alcance: la
    // serie es por empresa, así que necesita saber de cuál. Mi primera
    // versión lo pedía antes y usaba una variable que no existía todavía.
    const number = sst.nextCode("PT", "sst_work_permits", "permit_number", alc.organizationId ?? null);
    const info = db.prepare(`INSERT INTO sst_work_permits
      (permit_number, permit_type, task, location, height_meters, atmosphere_o2,
       atmosphere_lel, atmosphere_h2s, atmosphere_co, atmosphere_at, hot_work_guard,
       rescue_plan, weather_note, checklist_json, valid_from, valid_until, issued_by, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      number, b.permit_type, b.task, b.location ?? null, med.height_meters,
      med.atmosphere_o2, med.atmosphere_lel, med.atmosphere_h2s,
      med.atmosphere_co, b.atmosphere_at ?? null, b.hot_work_guard ?? null,
      b.rescue_plan ?? null, b.weather_note ?? null,
      b.checklist ? JSON.stringify(b.checklist) : null,
      b.valid_from, b.valid_until, req.user.id, alc.organizationId ?? null);
    audit(req, "SST_PERMIT_ISSUE", "sst_work_permit", info.lastInsertRowid,
      { number, type: b.permit_type });
    return ok(res, { id: info.lastInsertRowid, permit_number: number });
  } catch (e) {
    console.error("[POST /sst/permits]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/permits/:id/close", requirePerm(M, "APROBAR"), (req, res) => {
  const f = filtro(req);
  const p = db.prepare(
    `SELECT * FROM sst_work_permits WHERE id = ? AND ${f.sql}`)
    .get(req.params.id, ...f.params);
  if (!p) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  if (p.status !== "ABIERTO") return bad(res, "NOT_OPEN", { status: p.status });
  db.prepare(`UPDATE sst_work_permits SET status = 'CERRADO', closed_at = datetime('now'),
    closed_by = ? WHERE id = ? AND ${f.sql}`).run(req.user.id, p.id, ...f.params);
  audit(req, "SST_PERMIT_CLOSE", "sst_work_permit", p.id, { number: p.permit_number });
  return ok(res);
});

router.post("/permits/:id/cancel", requirePerm(M, "ANULAR"), (req, res) => {
  const { reason } = req.body || {};
  if (!reason) return bad(res, "REASON_REQUIRED");
  const fAnular = filtro(req);
  const p = db.prepare(
    `SELECT id, status, closed_at, permit_number FROM sst_work_permits
      WHERE id = ? AND ${fAnular.sql}`)
    .get(req.params.id, ...fAnular.params);
  if (!p) return res.status(404).json({ ok: false, error: "NOT_FOUND" });

  // Defecto 56 · Un permiso CERRADO no se anula.
  //
  // `cancel` no miraba el estado. Un permiso cerrado —el trabajo se hizo y se
  // firmó la constancia— pasaba a ANULADO, que es el estado de lo que NUNCA se
  // ejecutó, y conservaba su `closed_at`: quedaba anulado y cerrado a la vez.
  //
  // Lo que desaparece con eso es el registro de que el trabajo se hizo, y es
  // justo el papel que se presenta en una investigación de accidente. Si se
  // cerró por error, el camino es una corrección anotada, no borrar el hecho.
  if (p.status === "CERRADO") {
    return res.status(409).json({ ok: false, error: "PERMISO_CERRADO",
      status: p.status, closed_at: p.closed_at,
      detail: `El permiso ${p.permit_number} está cerrado: el trabajo se hizo. ` +
              `Anularlo lo pondría en el estado de lo que nunca se ejecutó y ` +
              `borraría el registro que se presenta en una investigación. ` +
              `Si se cerró por error, corríjalo con una anotación.` });
  }
  if (p.status === "ANULADO") {
    return res.status(409).json({ ok: false, error: "YA_ANULADO", status: p.status });
  }

  db.prepare(`UPDATE sst_work_permits SET status = 'ANULADO', cancel_reason = ?
               WHERE id = ? AND ${fAnular.sql}`).run(reason, p.id, ...fAnular.params);
  audit(req, "SST_PERMIT_CANCEL", "sst_work_permit", p.id, { reason });
  return ok(res);
});

// ─── Inspecciones ────────────────────────────────────────────────────────────
router.get("/inspections", requirePerm(M, "VER"), (req, res) => {
  const alc = alcance(req, res);
  if (!alc) return;
  const f = filtro(req);
  const list = db.prepare(
    `SELECT * FROM sst_inspections WHERE ${f.sql} ORDER BY id DESC LIMIT 100`).all(...f.params);
  const items = db.prepare("SELECT * FROM sst_inspection_items").all();
  return ok(res, { inspections: list.map(i => {
    const own = items.filter(x => x.inspection_id === i.id);
    return { ...i, items: own,
      no_conformes: own.filter(x => x.result === "NO_CONFORME").length,
      abiertos: own.filter(x => x.result === "NO_CONFORME" && !x.closed_at).length };
  }) });
});

router.post("/inspections", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    // GOS-126 · El alcance se resuelve FUERA de la transacción y antes de pedir
    // el consecutivo: la serie es por empresa, así que necesita saber de cuál.
    // Estaba dentro del `db.transaction`, que además es el sitio equivocado
    // para responder un 403 —la respuesta se manda desde dentro de una
    // transacción abierta—.
    const alc = alcance(req, res);
    if (!alc) return;
    const code = sst.nextCode("INS", "sst_inspections", "inspection_code",
                              alc.organizationId ?? null);
    const items = Array.isArray(b.items) ? b.items : [];
    const id = db.transaction(() => {
      const r = db.prepare(`INSERT INTO sst_inspections
        (inspection_code, inspection_type, process_id, location, inspector_id, summary, organization_id)
        VALUES (?,?,?,?,?,?,?)`).run(code, b.inspection_type || "GENERAL", b.process_id ?? null,
        b.location ?? null, req.user.id, b.summary ?? null, alc.organizationId ?? null);
      const ins = db.prepare(`INSERT INTO sst_inspection_items
        (inspection_id, item, result, severity, observation, photo_ref, responsible_id, due_date)
        VALUES (?,?,?,?,?,?,?,?)`);
      items.forEach(it => ins.run(r.lastInsertRowid, it.item, it.result || "CONFORME",
        it.severity ?? null, it.observation ?? null, it.photo_ref ?? null,
        it.responsible_id ?? null, it.due_date ?? null));
      return r.lastInsertRowid;
    })();
    audit(req, "SST_INSPECTION_CREATE", "sst_inspection", id, { code, items: items.length });
    return ok(res, { id, inspection_code: code });
  } catch (e) {
    console.error("[POST /sst/inspections]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Entrega de elementos de protección ──────────────────────────────────────
router.get("/ppe", requirePerm(M, "VER"), (req, res) => {
  const alc = alcance(req, res);
  if (!alc) return;
  const f = filtro(req);
  const rows = descifrarDe("sst_ppe_deliveries",
    db.prepare(`SELECT * FROM sst_ppe_deliveries WHERE ${f.sql}
                ORDER BY id DESC LIMIT 200`).all(...f.params));
  return ok(res, { deliveries: rows.map(d => ({
    ...d, items: JSON.parse(d.items_json || "[]"),
    signatures: fm.firmasDe("sst_ppe_delivery", d.id) })) });
});

router.post("/ppe", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.person_name)     return bad(res, "PERSON_NAME_REQUIRED");
    if (!b.person_document) return bad(res, "PERSON_DOCUMENT_REQUIRED");
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) return bad(res, "ITEMS_REQUIRED");
    if (pii.bloqueaSinCifrado(res, "la entrega de dotación a una persona")) return;
    const c = cifrarPara("sst_ppe_deliveries", b);
    const alc = alcance(req, res);
    if (!alc) return;
    // GOS-126 · El consecutivo se pide DESPUÉS de resolver el alcance: la
    // serie es por empresa, así que necesita saber de cuál. Mi primera
    // versión lo pedía antes y usaba una variable que no existía todavía.
    const code = sst.nextCode("EPP", "sst_ppe_deliveries", "delivery_code", alc.organizationId ?? null);
    const info = db.prepare(`INSERT INTO sst_ppe_deliveries
      (delivery_code, person_name, person_document, position, process_id, delivered_by, reason, items_json, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(code, c.person_name, c.person_document,
      b.position ?? null, b.process_id ?? null, req.user.id, b.reason || "NUEVO",
      JSON.stringify(items), alc.organizationId ?? null);
    // GOS-49 · El documento de identidad SALE de la bitácora.
    //
    // Decía `person: b.person_document`. Cifrar la columna y dejar el mismo
    // dato en claro en `audit_log` —que cualquier auditor consulta con
    // buscador— no protege a nadie: es la misma fuga por la puerta de al lado.
    // Es el mismo defecto que apareció en el maestro de conductores.
    //
    // Queda el consecutivo de la entrega, que es por donde se llega a la fila
    // si hay que revisarla, con la puerta del módulo en el medio.
    audit(req, "SST_PPE_DELIVERY", "sst_ppe_delivery", info.lastInsertRowid,
      { code, items: items.length });
    return ok(res, { id: info.lastInsertRowid, delivery_code: code });
  } catch (e) {
    console.error("[POST /sst/ppe]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Accidentes e incidentes ─────────────────────────────────────────────────
router.get("/incidents", requirePerm(M, "VER"), (req, res) => {
  const { type, limit = 100 } = req.query;
  const alc = alcance(req, res);
  if (!alc) return;
  const f = filtro(req);
  let q = `SELECT * FROM sst_incidents WHERE ${f.sql}`;
  const p = [...f.params];
  if (type) { q += " AND incident_type = ?"; p.push(type); }
  q += " ORDER BY occurred_at DESC LIMIT ?"; p.push(topeLimite(limit));
  return ok(res, { incidents: descifrarDe("sst_incidents", db.prepare(q).all(...p)) });
});

router.post("/incidents", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.occurred_at)  return bad(res, "OCCURRED_AT_REQUIRED");
    if (!b.description)  return bad(res, "DESCRIPTION_REQUIRED");
    const TYPES = ["INCIDENTE", "ACCIDENTE", "ACCIDENTE_MORTAL", "ENFERMEDAD_LABORAL"];
    if (b.incident_type && !TYPES.includes(b.incident_type)) {
      return bad(res, "INVALID_INCIDENT_TYPE", { valid: TYPES });
    }
    // GOS-249 · Los días perdidos y los días cargados son los que entran en los
    // indicadores de frecuencia y severidad de la Resolución 0312, que se
    // reportan. Un accidente con 1,5 días perdidos en vez de 1.500 baja la
    // severidad del año entero.
    const numACC = cifrasDelCuerpo(b, { lost_days: {}, charged_days: {} });
    if (!numACC.ok) return res.status(400).json({ ok: false, ...numACC.error });
    if (pii.bloqueaSinCifrado(res, "un accidente de trabajo con la persona lesionada")) return;
    const c = cifrarPara("sst_incidents", b);
    const alc = alcance(req, res);
    if (!alc) return;
    // GOS-126 · El consecutivo se pide DESPUÉS de resolver el alcance: la
    // serie es por empresa, así que necesita saber de cuál. Mi primera
    // versión lo pedía antes y usaba una variable que no existía todavía.
    const code = sst.nextCode("ACC", "sst_incidents", "incident_code", alc.organizationId ?? null);
    const info = db.prepare(`INSERT INTO sst_incidents
      (incident_code, incident_type, occurred_at, process_id, location, person_name,
       person_document, position, description, injury_type, body_part, witnesses,
       lost_days, charged_days, created_by, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, b.incident_type || "INCIDENTE",
      b.occurred_at, b.process_id ?? null, b.location ?? null, c.person_name ?? null,
      c.person_document ?? null, b.position ?? null, b.description, c.injury_type ?? null,
      c.body_part ?? null, c.witnesses ?? null, numACC.vals.lost_days ?? 0, numACC.vals.charged_days ?? 0,
      req.user.id, alc.organizationId ?? null);
    audit(req, "SST_INCIDENT_REPORT", "sst_incident", info.lastInsertRowid,
      { code, type: b.incident_type });
    // GOS-61 · El aviso decía «vence en 2 días hábiles» y dejaba la cuenta al
    // lector, que es justo lo que se cuenta mal en Semana Santa. Ahora dice la
    // FECHA, calculada con el calendario de festivos.
    const vence = cal.sumarHabiles(
      fechaLocal.diaLocalDe(b.occurred_at), 2);
    return ok(res, { id: info.lastInsertRowid, incident_code: code,
      vence_el: vence,
      aviso: vence
        ? `El reporte a la aseguradora de riesgos laborales vence el ${vence} ` +
          `(dos días hábiles desde el accidente).`
        : "El reporte a la aseguradora de riesgos laborales vence en 2 días hábiles." });
  } catch (e) {
    console.error("[POST /sst/incidents]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── GOS-55 · La acción correctiva tiene que tener dueño ────────────────────
//
// EL DEFECTO
//
// `sst_incidents.finding_id` y `sst_inspection_items.finding_id` existen, con
// su clave externa a `mg_findings`, y NADIE las escribía: `grep "finding_id"`
// sobre `routes/` y `services/` daba cero.
//
// La investigación de un accidente guarda las causas y las acciones como TEXTO
// LIBRE y pone el estado en INVESTIGADO. Y ahí se acaba: esa acción no tiene
// responsable, no tiene plazo y nadie verifica que sirvió.
//
// `mg_findings` existe precisamente para eso —responsable, plazo, causa raíz y
// verificación de eficacia, y `closeFinding` se niega a cerrar sin las tres—
// y la columna que une las dos cosas estaba puesta y vacía.
//
// Así que la cadena era: accidente -> investigación -> prosa. Lo que la norma
// pide es accidente -> investigación -> acción correctiva con dueño y plazo ->
// verificación. El eslabón que faltaba es el que convierte una promesa en una
// obligación de alguien.
//
// POR QUÉ NO CREO EL HALLAZGO SOLO
//
// Lo mismo que con la no conformidad de auditoría: quién queda responsable y
// con qué plazo es una decisión que nadie me dio, y un hallazgo creado por la
// máquina sin responsable es un hallazgo que nadie cierra. Se avisa, se deja
// con qué prellenar la pantalla, y la persona lo levanta.
// ─── GOS-157 · Las dos consultas de esta fábrica van acotadas ───────────────
//
// Las dos buscaban `WHERE id = ?` y nada más, y las dos tablas tienen columna
// de organización. Por el id, la empresa A ligaba el accidente de B —una
// ESCRITURA en la fila de otra empresa, anotada a nombre del usuario de A—, o
// colgaba su propio accidente de un hallazgo de B, que B iba a cerrar sin saber
// qué más dependía de él. Y la respuesta devolvía el `finding_code` ajeno, así
// que el id ajeno servía de buscador de códigos de la otra empresa.
//
// `sst_inspection_items` NO tiene la columna: se acota por su inspección. Ese
// camino se escribe UNA vez acá, y no en cada consulta, porque una condición
// copiada es la que este sistema ya pagó siete veces.
const ALCANCE_DE = {
  sst_incidents: (req) => filtro(req, "t"),
  sst_inspection_items: (req) => {
    const p = filtro(req, "p");
    return { sql: `EXISTS (SELECT 1 FROM sst_inspections p
                            WHERE p.id = t.inspection_id AND ${p.sql})`,
             params: p.params };
  },
};

function ligarHallazgo(tabla, idColumna) {
  // Si alguien agrega una tercera tabla a esta fábrica sin decir cómo se acota,
  // revienta acá y no en producción. Un objeto consultado con una llave que no
  // existe devuelve `undefined` en silencio, y eso sería volver al defecto.
  const alcanceDeLaTabla = ALCANCE_DE[tabla];
  if (!alcanceDeLaTabla) {
    throw new Error(`ligarHallazgo: falta el alcance de ${tabla} en ALCANCE_DE`);
  }
  return (req, res) => {
    const fa = alcanceDeLaTabla(req);
    const fila = db.prepare(
      `SELECT t.id, t.finding_id FROM ${tabla} t WHERE t.id = ? AND ${fa.sql}`)
      .get(req.params[idColumna], ...fa.params);
    // 404 y no 403: un 403 sobre el id de otra empresa confirma que ese id
    // existe, y eso ya es información que no le toca.
    if (!fila) return res.status(404).json({ ok: false, error: "NOT_FOUND" });

    const findingId = Number(req.body?.finding_id ?? req.body?.findingId);
    if (!findingId) {
      return bad(res, "FINDING_ID_REQUERIDO",
        { detail: "Hay que decir qué hallazgo recoge la acción correctiva. " +
                  "Sin hallazgo la acción no tiene responsable ni plazo." });
    }

    const fh = filtro(req);
    const h = db.prepare(`SELECT id, finding_code, status FROM mg_findings
                           WHERE id = ? AND ${fh.sql}`)
      .get(findingId, ...fh.params);
    if (!h) {
      return bad(res, "HALLAZGO_NO_EXISTE",
        { detail: `No existe el hallazgo ${findingId}. Levántelo primero en ` +
                  `gestión, con responsable y plazo.` });
    }

    if (fila.finding_id && fila.finding_id !== findingId) {
      // Acotada también: una fila ligada ANTES del arreglo puede apuntar al
      // hallazgo de otra empresa, y este mensaje devolvería su código. Con el
      // filtro queda `null`, y el mensaje cae al id, que el usuario ya tenía.
      const previo = db.prepare(`SELECT finding_code FROM mg_findings
                                  WHERE id = ? AND ${fh.sql}`)
        .get(fila.finding_id, ...fh.params);
      return res.status(409).json({ ok: false, error: "YA_TIENE_HALLAZGO",
        finding_id: fila.finding_id, finding_code: previo?.finding_code ?? null,
        detail: `Ya está ligado al hallazgo ${previo?.finding_code ?? fila.finding_id}. ` +
                `Cambiarlo dejaría al primero sin el hecho que lo originó: si la ` +
                `acción correctiva cambió, eso se registra EN el hallazgo.` });
    }

    // ALCANCE COMPROBADO ARRIBA: `fila.id` salió de la consulta acotada del
    // comienzo de este manejador, con `ALCANCE_DE[tabla]`. Volver a filtrar acá
    // sería filtrar un id que ya se demostró de la empresa.
    db.prepare(`UPDATE ${tabla} SET finding_id = ? WHERE id = ?`).run(findingId, fila.id);
    audit(req, "SST_HALLAZGO_LIGADO", tabla, fila.id,
      { finding_id: findingId, finding_code: h.finding_code });
    return ok(res, { id: fila.id, finding_id: findingId, finding_code: h.finding_code });
  };
}

router.patch("/incidents/:id/finding", requirePerm(M, "EDITAR"),
             ligarHallazgo("sst_incidents", "id"));
router.patch("/inspection-items/:id/finding", requirePerm(M, "EDITAR"),
             ligarHallazgo("sst_inspection_items", "id"));

// Los accidentes investigados cuya acción correctiva no tiene dueño. Es la
// pregunta que hace quien responde por el sistema de gestión ante una
// auditoría, y no se podía hacer.
router.get("/incidents/sin-hallazgo", requirePerm(M, "VER"), (req, res) => {
  const f = filtro(req);
  const filas = db.prepare(`SELECT id, incident_code, incident_type, occurred_at,
      investigated_at, actions
     FROM sst_incidents
    WHERE investigated_at IS NOT NULL AND finding_id IS NULL AND ${f.sql}
    ORDER BY occurred_at`).all(...f.params);
  return ok(res, { pendientes: filas.map(f => ({
    ...f,
    nota: "La acción correctiva está escrita y no tiene responsable ni plazo. " +
          "Levante el hallazgo en gestión y lígelo con " +
          "PATCH /sst/incidents/" + f.id + "/finding.",
  })) });
});

router.patch("/incidents/:id/investigate", requirePerm(M, "EDITAR"), (req, res) => {
  const f = filtro(req);
  const i = db.prepare(
    `SELECT id, finding_id FROM sst_incidents WHERE id = ? AND ${f.sql}`)
    .get(req.params.id, ...f.params);
  if (!i) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  const b = req.body || {};
  if (!b.immediate_causes) return bad(res, "IMMEDIATE_CAUSES_REQUIRED");
  if (!b.basic_causes)     return bad(res, "BASIC_CAUSES_REQUIRED");
  if (!b.actions)          return bad(res, "ACTIONS_REQUIRED");
  db.prepare(`UPDATE sst_incidents SET investigated_at = datetime('now'),
    immediate_causes = ?, basic_causes = ?, method = ?, actions = ?, status = 'INVESTIGADO'
    WHERE id = ? AND ${f.sql}`)
    .run(b.immediate_causes, b.basic_causes, b.method ?? null, b.actions, i.id, ...f.params);
  audit(req, "SST_INCIDENT_INVESTIGATE", "sst_incident", i.id, {});

  // GOS-55 · Si la acción no está ligada a un hallazgo, se dice.
  //
  // Sin esto, la investigación queda "completa" con una acción que es prosa:
  // nadie la debe, nadie la vence y nadie verifica que sirvió. La norma pide
  // acción correctiva con responsable, plazo y verificación de eficacia, y eso
  // vive en `mg_findings`.
  if (!i.finding_id) {
    return ok(res, { aviso:
      "La investigación quedó registrada, pero la acción correctiva NO tiene " +
      "responsable ni plazo: es texto. Levante el hallazgo en gestión y lígelo " +
      `con PATCH /sst/incidents/${i.id}/finding, o ante una auditoría la acción ` +
      "no se puede demostrar." });
  }
  return ok(res);
});

// ─── Exámenes médicos ────────────────────────────────────────────────────────
router.get("/medical-exams", requirePerm(M, "VER"), (req, res) => {
  const f = filtro(req);
  return ok(res, { exams: descifrarDe("sst_medical_exams",
    db.prepare(`SELECT exam_code, person_name, person_document, position,
    exam_type, performed_at, valid_until, provider, aptitude, restrictions, acknowledged
    FROM sst_medical_exams WHERE ${f.sql}
    ORDER BY performed_at DESC LIMIT 200`).all(...f.params)) });
});

router.post("/medical-exams", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.person_name)     return bad(res, "PERSON_NAME_REQUIRED");
    if (!b.person_document) return bad(res, "PERSON_DOCUMENT_REQUIRED");
    if (!sst.EXAM_TYPES.includes(b.exam_type)) return bad(res, "INVALID_EXAM_TYPE", { valid: sst.EXAM_TYPES });
    if (!b.performed_at)    return bad(res, "PERFORMED_AT_REQUIRED");
    if (b.diagnosis) {
      return res.status(400).json({ ok: false, error: "DIAGNOSIS_NOT_ALLOWED",
        detail: "El diagnóstico es dato sensible y queda en custodia del médico, no en el sistema." });
    }
    if (pii.bloqueaSinCifrado(res, "un examen médico ocupacional")) return;
    const c = cifrarPara("sst_medical_exams", b);
    const alc = alcance(req, res);
    if (!alc) return;
    // GOS-126 · El consecutivo se pide DESPUÉS de resolver el alcance: la
    // serie es por empresa, así que necesita saber de cuál. Mi primera
    // versión lo pedía antes y usaba una variable que no existía todavía.
    const code = sst.nextCode("EMO", "sst_medical_exams", "exam_code", alc.organizationId ?? null);
    const info = db.prepare(`INSERT INTO sst_medical_exams
      (exam_code, person_name, person_document, position, exam_type, performed_at,
       valid_until, provider, aptitude, restrictions, recommendations, created_by, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, c.person_name, c.person_document,
      b.position ?? null, b.exam_type, b.performed_at, b.valid_until ?? null,
      b.provider ?? null, c.aptitude ?? null, c.restrictions ?? null,
      c.recommendations ?? null, req.user.id, alc.organizationId ?? null);
    audit(req, "SST_MEDICAL_EXAM", "sst_medical_exam", info.lastInsertRowid,
      { code, type: b.exam_type });
    return ok(res, { id: info.lastInsertRowid, exam_code: code });
  } catch (e) {
    console.error("[POST /sst/medical-exams]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Plan anual ──────────────────────────────────────────────────────────────
router.get("/plans", requirePerm(M, "VER"), (req, res) => {
  const alc = alcance(req, res);
  if (!alc) return;
  const f = filtro(req);
  const plans = db.prepare(
    `SELECT * FROM sst_annual_plans WHERE ${f.sql} ORDER BY year DESC`).all(...f.params);
  return ok(res, { plans: plans.map(p => ({ ...p, progress: sst.planProgress(p.id, undefined, req.user) })) });
});

router.get("/plans/:id/activities", requirePerm(M, "VER"), (req, res) => {
  // ─── GOS-160 · El PLAN se comprueba antes de listar sus actividades ──────
  //
  // Esta ruta leía `WHERE a.plan_id = ?` sin filtro y sin comprobar el plan,
  // así que con el número de un plan ajeno una empresa leía el plan de trabajo
  // anual de la otra: actividades, fechas, responsables por nombre y
  // evidencias.
  //
  // Es la hermana de lectura del defecto que cerré en GOS-159, que era de
  // escritura —`POST /activities/:id/execute`—. La escritura quedó cerrada y la
  // lectura de al lado abierta: media regla, otra vez.
  //
  // 404 y no una lista vacía: una lista vacía afirmaría que ese plan no tiene
  // actividades, y quien la lea concluiría que no hay nada que hacer. El plan
  // no es suyo, que es una cosa distinta.
  const fPlan = filtro(req);
  const plan = db.prepare(`SELECT id FROM sst_annual_plans WHERE id = ? AND ${fPlan.sql}`)
    .get(req.params.id, ...fPlan.params);
  if (!plan) return res.status(404).json({ ok: false, error: "PLAN_NOT_FOUND" });

  return ok(res, {
    // ALCANCE COMPROBADO ARRIBA: `plan.id` salió de la consulta acotada de
    // arriba, en este mismo manejador.
    activities: db.prepare(`SELECT a.*, u.name AS responsible_name
      FROM sst_plan_activities a LEFT JOIN users u ON u.id = a.responsible_id
      WHERE a.plan_id = ? ORDER BY a.planned_date, a.id`).all(plan.id),
    // `planProgress` recibe el usuario y resuelve su propio alcance: acá la
    // regla ya estaba.
    progress: sst.planProgress(plan.id, undefined, req.user),
  });
});

router.post("/plans", requirePerm(M, "CREAR"), (req, res) => {
  // GOS-249 · El presupuesto del plan anual de SST. Es la cifra con la que se
  // demuestra ante el ministerio que el sistema de gestión tiene recursos
  // asignados, y un presupuesto de 25 pesos en vez de 25.000.000 no se puede
  // presentar.
  const numPL = cifrasDelCuerpo(req.body || {}, { budget: {} });
  if (!numPL.ok) return res.status(400).json({ ok: false, ...numPL.error });
  try {
    const year = Number(req.body?.year) || consecutivo.anioDeLaSerie();
    const alc = alcance(req, res);
    if (!alc) return;
    const info = db.prepare("INSERT INTO sst_annual_plans (year, budget, organization_id) VALUES (?,?,?)")
      .run(year, numPL.vals.budget, alc.organizationId ?? null);
    audit(req, "SST_PLAN_CREATE", "sst_annual_plan", info.lastInsertRowid, { year });
    return ok(res, { id: info.lastInsertRowid, year });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "PLAN_EXISTS" });
    console.error("[POST /sst/plans]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/plans/:id/activities", requirePerm(M, "CREAR"), (req, res) => {
  const b = req.body || {};
  if (!b.description) return bad(res, "DESCRIPTION_REQUIRED");
  if (b.phva && !sst.PHVA.includes(b.phva)) return bad(res, "INVALID_PHVA", { valid: sst.PHVA });
  // GOS-249 · El peso de la actividad entra en el avance ponderado del plan,
  // que es el porcentaje de cumplimiento que se reporta.
  const numAC = cifrasDelCuerpo(b, { weight: {} });
  if (!numAC.ok) return res.status(400).json({ ok: false, ...numAC.error });
  const f = filtro(req);
  const p = db.prepare(`SELECT id FROM sst_annual_plans WHERE id = ? AND ${f.sql}`)
    .get(req.params.id, ...f.params);
  if (!p) return res.status(404).json({ ok: false, error: "PLAN_NOT_FOUND" });
  const alc = alcance(req, res);
  if (!alc) return;
  // ALCANCE COMPROBADO ARRIBA: la actividad cuelga de `p.id`, y el plan anual
  // se trajo acotado en este mismo manejador.
  const info = db.prepare(`INSERT INTO sst_plan_activities
    (plan_id, phva, requirement_id, description, responsible_id, financial_resource,
     human_resource, technical_resource, planned_date, weight)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(p.id, b.phva || "PLANEAR", b.requirement_id ?? null,
    b.description, b.responsible_id ?? null, b.financial_resource ?? null,
    b.human_resource ?? null, b.technical_resource ?? null, b.planned_date ?? null,
    numAC.vals.weight ?? 1);
  return ok(res, { id: info.lastInsertRowid });
});

// Una actividad no se da por ejecutada sin evidencia: es lo que revisa la inspección.
router.post("/activities/:id/execute", requirePerm(M, "EDITAR"), (req, res) => {
  // ─── GOS-159 · Acotada por su PLAN, que es de donde hereda la empresa ────
  //
  // Buscaba `WHERE id = ?` a secas. `sst_plan_activities` no tiene columna de
  // organización —se acota por `sst_annual_plans`, que sí la tiene y está
  // registrada— y la consulta no miraba ninguna de las dos.
  //
  // Con eso la empresa A marcaba como EJECUTADA una actividad del plan anual
  // de B y le escribía la referencia de evidencia. El plan anual es lo que se
  // presenta ante la ARL y ante el Ministerio, y su porcentaje de avance se
  // calcula sobre estas filas: A le subía el avance a B con una evidencia que
  // B no tiene, y B lo descubriría el día que le pidan el soporte.
  //
  // El filtro se deriva JUNTO a esta consulta y con alias propio. No se reusa
  // el `filtro(req)` del manejador vecino: justamente porque estaba cerca, la
  // detectora estricta dio esta consulta por acotada.
  const fAct = filtro(req, "p");
  const a = db.prepare(`SELECT t.id, t.status FROM sst_plan_activities t
     WHERE t.id = ?
       AND EXISTS (SELECT 1 FROM sst_annual_plans p
                    WHERE p.id = t.plan_id AND ${fAct.sql})`)
    .get(req.params.id, ...fAct.params);
  // 404 y no 403: un 403 sobre el id de otra empresa confirma que ese id existe.
  if (!a) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  const { evidence_ref, executed_date, note } = req.body || {};
  if (!evidence_ref) {
    return bad(res, "EVIDENCE_REQUIRED",
      { detail: "Una actividad sin evidencia no cuenta para el avance del plan." });
  }
  // ALCANCE COMPROBADO ARRIBA: `a.id` salió de la consulta acotada por el plan
  // anual, al comienzo de este manejador (GOS-159).
  db.prepare(`UPDATE sst_plan_activities SET status = 'EJECUTADA', evidence_ref = ?,
    executed_date = ?, note = ? WHERE id = ?`).run(evidence_ref,
    executed_date || fechaLocal.hoy(), note ?? null, a.id);   // GOS-195
  audit(req, "SST_ACTIVITY_EXECUTE", "sst_plan_activity", a.id, { evidence_ref });
  return ok(res, { progress: sst.planProgress(
    // ALCANCE COMPROBADO ARRIBA: mismo `a.id` ya acotado por su plan.
    db.prepare("SELECT plan_id FROM sst_plan_activities WHERE id = ?").get(a.id).plan_id,
    undefined, req.user) });
});

// ─── Autoevaluación ──────────────────────────────────────────────────────────
router.get("/assessments", requirePerm(M, "VER"), (req, res) => {
  const alc = alcance(req, res);
  if (!alc) return;
  const f = filtro(req);
  const list = db.prepare(
    `SELECT * FROM sst_self_assessments WHERE ${f.sql} ORDER BY year DESC`).all(...f.params);
  return ok(res, { assessments: list.map(a => ({ ...a, score: sst.assessmentScore(a.id, req.user) })) });
});

router.post("/assessments", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const year = Number(req.body?.year) || consecutivo.anioDeLaSerie();
    const alc = alcance(req, res);
    if (!alc) return;
    const info = db.prepare(`INSERT INTO sst_self_assessments (year, standard_set, performed_by, organization_id)
      VALUES (?,?,?,?)`).run(year, req.body?.standard_set || "60", req.user.id, alc.organizationId ?? null);
    audit(req, "SST_ASSESSMENT_CREATE", "sst_self_assessment", info.lastInsertRowid, { year });
    return ok(res, { id: info.lastInsertRowid, year });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "ASSESSMENT_EXISTS" });
    console.error("[POST /sst/assessments]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/assessments/:id/items", requirePerm(M, "EDITAR"), (req, res) => {
  // GOS-156 · El alcance se resuelve ARRIBA, no dentro de la transacción.
  //
  // Estaba dentro del `db.transaction`, y `alcance` contesta un 403 y devuelve
  // null. El `if (!alc) return` salía del ARROW, no del manejador: la
  // transacción confirmaba VACÍA —ningún ítem guardado— y el resto del
  // manejador seguía corriendo hasta mandar una segunda respuesta, que
  // revienta con ERR_HTTP_HEADERS_SENT.
  //
  // Quien llenaba sus sesenta estándares recibía «no tiene permiso», que no
  // era la causa, y perdía los sesenta en silencio.
  //
  // Es el MISMO defecto que GOS-126 cerró en `POST /inspections` y en
  // `POST /ppe`, en este archivo, con el comentario de que una transacción
  // abierta es el sitio equivocado para contestar un 403. Este manejador no
  // heredó el arreglo: la regla quedó aplicada en dos copias de tres.
  //
  // No lo BORRÉ, que fue lo primero que pensé al ver que `alc` no se usaba
  // para nada: `sst_self_assessment_items` no tiene columna de organización
  // —se acota por su padre, y la consulta del padre ya lleva el filtro—.
  // Borrarlo habría dejado al usuario sin organización escribiendo las filas
  // sin organización, que es lo que el 403 impedía por accidente. El orden
  // correcto es el de los vecinos: rechazar antes de tocar nada.
  // ─── GOS-249 · LOS PUNTAJES DE LA AUTOEVALUACIÓN ──────────────────────────
  //
  // `max_score` y `obtained` son los puntos de cada estándar mínimo de la
  // Resolución 0312, y de su suma sale la CALIFICACIÓN del sistema de gestión
  // —aceptable, moderadamente aceptable o crítico— que es lo que se reporta.
  //
  // Entraban con `Number(i.obtained) || 0`, que convierte cualquier texto en
  // cero: un estándar cumplido se registraba como cero puntos y la
  // calificación bajaba sin que nada avisara.
  //
  // VA ANTES DE RESOLVER EL ALCANCE, y no es solo orden: puesto después, la
  // detectora de fugas marcó las dos consultas de abajo —el INSERT de las
  // líneas y el UPDATE del puntaje— porque su ventana dejó de alcanzar el
  // filtro de empresa. El alcance seguía comprobado; lo que creció fue la
  // distancia. Mover la validación arriba es además lo correcto: se rechaza el
  // cuerpo malo antes de tocar la base, y son sesenta estándares, así que un
  // rechazo a mitad de camino dejaría la autoevaluación a medias.
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!items) return bad(res, "ITEMS_REQUIRED");
  for (const [i, it] of items.entries()) {
    const r = cifrasDelCuerpo(it, { max_score: {}, obtained: {} });
    if (!r.ok) {
      return res.status(400).json({ ok: false, ...r.error, item: i + 1,
        detail: `${r.error.detail} (estándar ${it.standard_code || i + 1})` });
    }
    it._num = r.vals;
  }
  const alc = alcance(req, res);
  if (!alc) return;
  const f = filtro(req);
  const a = db.prepare(`SELECT id FROM sst_self_assessments WHERE id = ? AND ${f.sql}`)
    .get(req.params.id, ...f.params);
  if (!a) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  db.transaction(() => {
    const ins = db.prepare(`INSERT INTO sst_self_assessment_items
      (assessment_id, standard_code, standard_name, cycle, max_score, obtained, complies, justification, evidence_ref)
      VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(assessment_id, standard_code) DO UPDATE SET
        obtained = excluded.obtained, complies = excluded.complies,
        justification = excluded.justification, evidence_ref = excluded.evidence_ref`);
    items.forEach(i => ins.run(a.id, i.standard_code, i.standard_name || i.standard_code,
      i.cycle ?? null, i._num.max_score ?? 0, i._num.obtained ?? 0,
      i.complies || "NO", i.justification ?? null, i.evidence_ref ?? null));
  })();
  const score = sst.assessmentScore(a.id, req.user);
  db.prepare(`UPDATE sst_self_assessments SET total_score = ?, rating = ?
               WHERE id = ? AND ${f.sql}`).run(score.total, score.rating, a.id, ...f.params);
  audit(req, "SST_ASSESSMENT_SCORE", "sst_self_assessment", a.id, score);
  return ok(res, { score });
});

// ─── Firma electrónica ───────────────────────────────────────────────────────
router.post("/sign", requirePerm(M, "CREAR"), (req, res) => {
  const b = req.body || {};
  // ─── GOS-38 · La identidad del firmante sale del usuario autenticado ──────
  //
  // Antes esto pasaba `signerName` y `signerRole` TAL COMO VENÍAN DEL CUERPO, y
  // `userId` era opcional en el servicio. Con eso cualquiera firmaba un permiso
  // de trabajo en alturas como «Juan Pérez, DIRECTOR» sin ser Juan Pérez ni
  // director. La tabla cita la Ley 527 y el Decreto 2364 —identidad, vínculo
  // con el documento, detección de alteración— y la identidad era texto libre.
  //
  // La reautenticación NO se recibe del cuerpo: el servidor la anota en
  // `POST /firmas/reauth` y el servicio la consulta. Recibirla del cliente
  // dejaba que cualquiera mandara la hora actual, y la guarda existía sin
  // guardar nada.
  //
  // `signer_name` del cuerpo YA NO SE USA. El nombre se lee de la base por el
  // id del usuario autenticado. Si alguien sigue mandándolo, se ignora en
  // silencio, y eso es a propósito: rechazar la petición rompería a los
  // clientes que todavía lo manden sin ganar nada, porque el valor ya no entra
  // a ninguna parte.
  //
  // EL PERMISO DE TRABAJO EXIGE CARGO VERIFICADO. En un permiso de alturas la
  // firma es lo único que separa a alguien de subirse a un andamio. Los demás
  // formatos admiten un cargo que el sistema no conoce —un contratista que
  // firma como contratista, un testigo— y ahí queda marcado como no verificado
  // en lugar de bloquear.
  // ─── GOS-158 · La disciplina se MUDÓ al servicio ────────────────────────
  //
  // Acá estaba `const exigeCargoVerificado = b.entity_type === "sst_work_permit"`,
  // y `POST /firmas/firmar` —la otra ruta que firma, LA QUE TIENE PANTALLA— lo
  // recibía del cuerpo con omisión FALSA. Dos reglas para la misma acción, y la
  // que exigía el cargo verificado era la que nadie puede usar.
  //
  // Ahora `fm.firmar` la deriva del tipo de documento, así que las dos rutas
  // dan el mismo veredicto y este archivo no puede volver a separarse de la
  // otra. Lo mismo la marca `signed = 1` de la entrega de dotación, que estaba
  // acá y no allá.
  //
  // ESTA RUTA SE CONSERVA, y no es indecisión: lo único que no puedo saber es
  // quién la está llamando. Retirarla rompería a ese cliente sin avisar, y
  // ahora que no tiene regla propia no hay nada que se pueda desincronizar.
  // Queda nombrada en `docs/COLA_DE_TRABAJO.md` para que sea una decisión del
  // dueño y no un accidente.

  const r = fm.firmar({
    entityType: b.entity_type, entityId: b.entity_id,
    cargo: b.signer_role,
    method: b.method, strokeRef: b.stroke_ref, documentHash: b.document_hash,
    templateVersion: b.template_version,
    onBehalfOfUserId: b.on_behalf_of_user_id, onBehalfOfName: b.on_behalf_of_name,
    onBehalfOfDocument: b.on_behalf_of_document,
    latitude: b.latitude, longitude: b.longitude,
    gpsAccuracy: b.gps_accuracy, deviceInfo: b.device_info, ip: ipDeLaPeticion(req),
    // La disciplina la pone el servicio por tipo de documento (GOS-158).
    // Esta ruta no manda el indicador: si lo mandara, volvería a tener regla
    // propia, que es el defecto que se acabó de cerrar.
  }, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, ...r });
  // La auditoría guarda el nombre REAL del firmante, no el que vino en el
  // cuerpo: si guardara el del cuerpo, el rastro repetiría la mentira que el
  // arreglo vino a impedir.
  audit(req, "SST_SIGN", b.entity_type, b.entity_id,
        { cargo: b.signer_role, firmante: r.firmante,
          cargo_verificado: r.cargo_verificado });
  return ok(res, r);
});

router.get("/signatures/:entityType/:entityId", requirePerm(M, "VER"), (req, res) => {
  // GOS-38 · Devuelve QUIÉN REGISTRÓ la firma, no solo el nombre firmado.
  //
  // Era la tercera recomendación de la auditoría de identidad y estaba
  // abierta: `signaturesOf` ocultaba el `user_id`, así que por la API una
  // firma fabricada era indistinguible de una legítima. Ahora vienen el
  // usuario, si el cargo se verificó, a nombre de quién se firmó cuando es
  // asistida, y si está anulada.
  return ok(res, { signatures: fm.firmasDe(req.params.entityType,
                                           Number(req.params.entityId)) });
});

// ─── Indicadores ─────────────────────────────────────────────────────────────
router.get("/indicators", requirePerm(M, "VER"), (req, res) => {
  // GOS-474 · El mes de la OPERACIÓN. Mismo defecto que el del tablero: el
  // último día del mes, cinco horas, los indicadores salían del mes siguiente
  // y por tanto en cero.
  const period  = req.query.period || fechaLocal.hoy().slice(0, 7);
  const workers = Number(req.query.workers);
  if (!(workers > 0)) return bad(res, "WORKERS_REQUIRED",
    { detail: "Indique el número de trabajadores del período." });
  return ok(res, sst.computeIndicators({ period, workers }, req.user));
});

// ─── GOS-52 · Registrar el reporte del accidente a la ARL ───────────────────
//
// `POST /sst/incidents` avisaba «el reporte a la aseguradora de riesgos
// laborales vence en 2 días hábiles», y las tres columnas para cerrar ese ciclo
// —furat_sent, furat_sent_at, furat_reference— aparecían UNA sola vez en todo el
// repositorio: en el CREATE TABLE.
//
// O sea: el sistema avisaba de un plazo legal y no tenía dónde registrar que se
// cumplió. Al día siguiente nadie podía saber cuáles ya se habían reportado, así
// que el aviso no servía para nada.
//
// EDITAR y no CREAR: el accidente ya existe; esto registra que se reportó.
router.post("/incidents/:id/furat", requirePerm(M, "EDITAR"), (req, res) => {
  const r = sst.registrarFurat({
    incidentId: Number(req.params.id),
    reference: req.body?.reference ?? req.body?.furat_reference,
    sentAt: req.body?.sent_at ?? req.body?.sentAt ?? null,
  }, req.user.id, req.user);
  if (!r.ok) {
    return res.status(r.error === "YA_REPORTADO" ? 409 : 400).json(r);
  }
  // La referencia SÍ entra en la bitácora: es el número con el que se demuestra
  // ante un inspector que el reporte se hizo. No entran los datos de la persona
  // lesionada, que van cifrados en su tabla.
  audit(req, "SST_FURAT_REPORTADO", "sst_incidents", req.params.id,
    { referencia: r.furat_reference, dias_corridos: r.dias_corridos });
  return ok(res, r);
});

// Lo que falta por reportar, del más viejo al más nuevo. Es la pregunta de quien
// tiene que ponerse al día, y no se podía hacer.
router.get("/furat/pendientes", requirePerm(M, "VER"), (req, res) => {
  return ok(res, { pendientes: sst.furatPendientes(req.user) });
});

module.exports = router;
