"use strict";
// Tarifario portuario — tarifas, escalones y liquidaciones.

const express = require("express");
const fechaLocal = require("../utils/fechaLocal");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const pt = require("../services/portTariffs");
const { numeroAmbiguo } = require("../utils/cifras");

// ─── GOS-193 · LA CANTIDAD EN TONELADAS NO SE LEE CON `Number` ──────────────
//
// `Number("1.500")` es 1,5. En un sistema donde se escribe «1.500 toneladas»
// queriendo decir mil quinientas, leer la cantidad con `Number` liquida la
// MILÉSIMA PARTE del movimiento y la cuenta cuadra consigo misma: el total es
// coherente con 1,5 toneladas, así que nada se ve raro hasta que el cliente
// compara con su propia báscula.
//
// Es el defecto 44-45-47 de la auditoría —números ambiguos— que el sistema ya
// resolvió en nueve módulos con la misma utilidad compartida, y faltaba
// justamente en el que produce el cobro al cliente. Lo encontré contando qué
// módulos reciben cantidades del cuerpo y cuáles usan la guarda: nueve de
// catorce.
//
// LO QUE NO SE RECHAZA: los decimales de verdad. `1250.5` toneladas es una
// cantidad legítima y pasa; lo que se rechaza es la FORMA con separador de
// miles, que es la que se puede leer de dos maneras. Rechazar los decimales
// dejaría sin poder liquidar media tonelada.
function leerToneladas(valor) {
  if (numeroAmbiguo(valor)) {
    return { ok: false, error: "CANTIDAD_AMBIGUA", raw: String(valor),
      detail: `La cantidad "${valor}" se puede leer de dos maneras —mil ` +
              `quinientas toneladas o una y media— y la diferencia es de mil ` +
              `veces en el cobro. Escríbala sin separador de miles y con punto ` +
              `decimal: 1500 o 1250.5.` };
  }
  // ─── LO QUE NO SE TOCA: EL CÓDIGO DE ERROR QUE YA EXISTÍA ────────────────
  //
  // Para una cantidad en cero, negativa o ilegible, el servicio ya respondía
  // `QUANTITY_REQUIRED` y había una prueba que lo afirmaba. Mi primera versión
  // de esta guarda devolvía `CANTIDAD_INVALIDA` y la interceptaba antes, así
  // que SIN QUERER le cambié el nombre a un error que ya tenía contrato — y la
  // suite me lo marcó al correrla completa.
  //
  // Esta guarda solo AGREGA el caso ambiguo. Lo demás se deja pasar al
  // servicio, que lo rechaza como siempre: ensanchar una guarda no es excusa
  // para renombrar lo que ya funcionaba.
  const n = Number(valor);
  return { ok: true, value: n };
}

const M = "tariffs";
const ok  = (res, d = {}) => res.json({ ok: true, ...d });
const bad = (res, code, extra = {}) => res.status(400).json({ ok: false, error: code, ...extra });

// La bitácora la escribe el andamiaje común. Esta ruta tenía su propia copia
// de `audit()`, idéntica a la de los otros cuatro módulos y con el mismo
// defecto: insertaba en columnas que no existían y omitía `username`, que es
// NOT NULL, así que la inserción fallaba siempre y el try/catch silencioso se
// lo tragaba. Cinco copias del mismo error es lo que pasa cuando se duplica
// una función en lugar de importarla.
const { audit, cifrasDelCuerpo, marcaDeAutoaprobacion } = require("./_helpers");
// GOS-72 · Fase 5 del alcance en `tariff_settlements`.
//
// Cuatro consultas tocaban la liquidación de tarifa portuaria sin comprobar de
// qué empresa era. Una liquidación es lo que se le cobra a un cliente: verla o
// aprobarla desde otra empresa del grupo es ver y mover plata ajena.
const tenant = require("../services/tenantScope");

// La misma forma que el resto del sistema. Una tercera propia es cómo se
// desincronizan.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}

function organizacionDe(req) {
  const s = tenant.scope(req.user);
  return s.ok ? (s.organizationId ?? null) : null;
}

router.use(authenticate);

// ─── Terminales ──────────────────────────────────────────────────────────────
// Un puerto tiene varios muelles y cada sociedad portuaria ofrece lo suyo.
router.get("/terminals", requirePerm(M, "VER"), (req, res) => {
  const { port_code } = req.query;
  let q = "SELECT * FROM port_terminals WHERE active = 1";
  const p = [];
  if (port_code) { q += " AND port_code = ?"; p.push(port_code); }
  q += " ORDER BY port_code, name";
  return ok(res, { terminals: db.prepare(q).all(...p).map(t => ({
    ...t, services: JSON.parse(t.services_json || "[]"),
    tariffs: db.prepare("SELECT COUNT(*) c FROM tariffs WHERE terminal_id = ?").get(t.id).c,
  })) });
});

router.post("/terminals", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.code)      return bad(res, "CODE_REQUIRED");
    if (!b.name)      return bad(res, "NAME_REQUIRED");
    if (!b.port_code) return bad(res, "PORT_CODE_REQUIRED");
    if (!b.operator)  return bad(res, "OPERATOR_REQUIRED");
    // GOS-247 · Las medidas de la terminal. El CALADO MÁXIMO es el dato con el
    // que se decide si un buque entra: un calado de 12,5 m tecleado «12.500»
    // se guardaba como 12.500 metros —absurdo pero aceptado— y al contrario,
    // una eslora de 1.200 m entraba como 1,2. La terminal que no admite el
    // buque se descubre con el buque llegando.
    const numT = cifrasDelCuerpo(b, {
      max_loa_m: {}, max_beam_m: {}, max_draft_m: {}, max_holds: {},
    });
    if (!numT.ok) return res.status(400).json({ ok: false, ...numT.error });
    const info = db.prepare(`INSERT INTO port_terminals
      (code, name, port_code, port_name, operator, terminal_kind, max_loa_m, max_beam_m,
       max_draft_m, max_holds, has_storage, has_bagging, has_inland_transport,
       has_direct_truck_load, services_json, notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(b.code, b.name, b.port_code,
      b.port_name ?? null, b.operator, b.terminal_kind || "MULTIPROPOSITO",
      numT.vals.max_loa_m, numT.vals.max_beam_m, numT.vals.max_draft_m, numT.vals.max_holds,
      b.has_storage ? 1 : 0, b.has_bagging ? 1 : 0, b.has_inland_transport ? 1 : 0,
      b.has_direct_truck_load ? 1 : 0, JSON.stringify(b.services || []), b.notes ?? null);
    audit(req, "TERMINAL_CREATE", "port_terminal", info.lastInsertRowid, { code: b.code });
    return ok(res, { id: info.lastInsertRowid });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "DUPLICATE_CODE" });
    console.error("[POST /tariffs/terminals]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── GOS-214 · LA CADENA DE SERVICIOS, EXPUESTA ─────────────────────────────
//
// `coverageGaps` compara lo que el terminal presta contra esta cadena —descargue,
// porteo, almacenaje, ensacado, cargue a camión, transporte interno, báscula— y
// la lista vivía solo en el servicio. Una pantalla que ofreciera los servicios
// a elegir tendría que copiarla, y una copia se separa de la que compara: el
// día que se agregue un eslabón, la pantalla seguiría ofreciendo los viejos y
// un faltante no se vería.
//
// Se expone con `required`, porque es lo que distingue «este terminal no presta
// algo que SIEMPRE hace falta» de «no presta algo que esta operación no
// necesita».
// GOS-455 · Devuelve también los VOCABULARIOS, no solo la cadena.
//
// La pantalla que carga una tarifa necesita saber qué clases de tarifa existen,
// sobre qué base se cobra y cómo se prorratea un período. Esas tres listas
// viven en `services/portTariffs.js` —RATE_TYPES, BASIS_TYPES, PRORATE— y el
// servidor las valida contra ellas: una clase de tarifa que no esté en
// RATE_TYPES la rechaza con INVALID_RATE_TYPE.
//
// Copiarlas al frontend sería la SEGUNDA COPIA, y una regla escrita dos veces
// se arregla una sola: el día que entre una clase nueva, el desplegable seguiría
// ofreciendo las viejas y nadie avisaría. Por eso la pantalla las pide acá.
router.get("/service-chain", requirePerm(M, "VER"), (req, res) => {
  return ok(res, { chain: pt.SERVICE_CHAIN,
                   rate_types: pt.RATE_TYPES,
                   basis_types: pt.BASIS_TYPES,
                   prorate_types: pt.PRORATE });
});

// Qué cubre el terminal y qué hay que contratar aparte.
router.post("/terminals/:id/coverage", requirePerm(M, "VER"), (req, res) => {
  const r = pt.coverageGaps({ terminalId: Number(req.params.id),
    needed: req.body?.needed || null });
  if (!r.ok) return res.status(404).json({ ok: false, ...r });
  return ok(res, r);
});

// Compara muelles para una misma operación: ayuda a elegir dónde atracar.
router.post("/terminals/compare", requirePerm(M, "VER"), (req, res) => {
  return ok(res, { comparison: pt.compareTerminals({
    portCode: req.body?.port_code || null, needed: req.body?.needed || null }) });
});

// ─── Tarifas ─────────────────────────────────────────────────────────────────
router.get("/", requirePerm(M, "VER"), (req, res) => {
  const { status } = req.query;
  let q = "SELECT * FROM tariffs WHERE 1=1";
  const p = [];
  if (status) { q += " AND status = ?"; p.push(status); }
  q += " ORDER BY valid_from DESC, id DESC";
  // GOS-195 · El día de la operación: `expired` decide si una tarifa se
  // muestra como vencida, y con el reloj de UTC una que vence hoy aparecía
  // vencida cinco horas antes de estarlo.
  const today = fechaLocal.hoy();
  const tariffs = db.prepare(q).all(...p).map(t => ({
    ...t,
    expired: !!(t.valid_until && t.valid_until < today),
    items: db.prepare("SELECT COUNT(*) c FROM tariff_items WHERE tariff_id = ?").get(t.id).c,
  }));
  return ok(res, { tariffs });
});

router.get("/:id", requirePerm(M, "VER"), (req, res) => {
  const t = db.prepare("SELECT * FROM tariffs WHERE id = ?").get(req.params.id);
  if (!t) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  const items = db.prepare(
    "SELECT * FROM tariff_items WHERE tariff_id = ? ORDER BY sort_order, id").all(t.id);
  return ok(res, { tariff: t, items: items.map(i => ({
    ...i,
    brackets: db.prepare(
      "SELECT * FROM tariff_brackets WHERE item_id = ? ORDER BY sequence").all(i.id),
  })) });
});

router.post("/", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.code)       return bad(res, "CODE_REQUIRED");
    if (!b.name)       return bad(res, "NAME_REQUIRED");
    if (!b.provider)   return bad(res, "PROVIDER_REQUIRED");
    // ─── GOS-278 · DEFECTO 11 · LA VIGENCIA SE LEE, NO SE COMPARA COMO TEXTO ──
    //
    // Acá se comparaba `b.valid_until < b.valid_from` entre cadenas crudas, y
    // el listado comparaba `t.valid_until < today` igual. Con fechas bien
    // formadas en AAAA-MM-DD la comparación lexicográfica es correcta — el
    // problema es que NADIE comprobaba el formato.
    //
    // Consecuencia medida: «31/12/2026» es menor que «2026-01-01» como texto,
    // así que pasaba la validación del rango y quedaba guardada. Y después, en
    // el listado, «31/12/2026» < hoy también es cierto como texto, **así que
    // una tarifa vigente hasta fin de año salía marcada como VENCIDA** y nadie
    // podía cotizar con ella.
    //
    // `fechaLocal.leerDia` es el lector que ya existía para esto: exige el
    // formato, rechaza un día que no está en el calendario, y rechaza el 31 de
    // febrero —que `Date.parse` acomoda en silencio al 3 de marzo—.
    const desde = fechaLocal.leerDia(b.valid_from, { campo: "valid_from" });
    if (!desde.ok) return bad(res, desde.error, desde);
    let hasta = null;
    if (b.valid_until !== undefined && b.valid_until !== null && b.valid_until !== "") {
      const h = fechaLocal.leerDia(b.valid_until, { campo: "valid_until" });
      if (!h.ok) return bad(res, h.error, h);
      hasta = h.dia;
      if (hasta < desde.dia) return bad(res, "INVALID_VALIDITY_RANGE",
        { valid_from: desde.dia, valid_until: hasta,
          detail: "La vigencia termina antes de empezar." });
    }
    const info = db.prepare(`INSERT INTO tariffs
      (code, name, provider, port_code, currency, valid_from, valid_until, document_ref, notes, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(b.code, b.name, b.provider, b.port_code ?? null,
      b.currency || "COP", desde.dia, hasta, b.document_ref ?? null,
      b.notes ?? null, req.user.id);
    audit(req, "TARIFF_CREATE", "tariff", info.lastInsertRowid, { code: b.code });
    return ok(res, { id: info.lastInsertRowid });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "DUPLICATE_CODE" });
    console.error("[POST /tariffs]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Poner una tarifa en vigencia es decisión de quien aprueba, no de quien la carga.
router.post("/:id/approve", requirePerm(M, "APROBAR"), (req, res) => {
  const t = db.prepare("SELECT id, code, status, created_by FROM tariffs WHERE id = ?").get(req.params.id);
  if (!t) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  if (t.status === "VIGENTE") return bad(res, "ALREADY_CURRENT");
  if (t.created_by === req.user.id && req.user.role !== "SUPER_ADMIN") {
    return res.status(403).json({ ok: false, error: "SELF_APPROVAL_FORBIDDEN",
      detail: "Quien carga una tarifa no la pone en vigencia." });
  }
  const items = db.prepare("SELECT COUNT(*) c FROM tariff_items WHERE tariff_id = ?").get(t.id).c;
  if (!items) return bad(res, "TARIFF_HAS_NO_ITEMS", { detail: "Cargue los conceptos antes de aprobar." });
  db.prepare(`UPDATE tariffs SET status = 'VIGENTE', approved_by = ?, approved_at = datetime('now')
              WHERE id = ?`).run(req.user.id, t.id);
  // GOS-341 · Quien carga una tarifa no la pone en vigencia, salvo el
  // superusuario. La excepción es del dueño y se queda; lo que se agrega es que
  // se DISTINGA de una aprobación de dos personas. Una tarifa en vigencia es el
  // precio con el que se le cobra al cliente.
  const marca = marcaDeAutoaprobacion(t.created_by, req);
  audit(req, "TARIFF_APPROVE", "tariff", t.id, { code: t.code, ...marca });
  return ok(res, marca);
});

// ─── Conceptos y escalones ───────────────────────────────────────────────────
router.post("/:id/items", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const t = db.prepare("SELECT id, status FROM tariffs WHERE id = ?").get(req.params.id);
    if (!t) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    if (t.status === "VIGENTE") {
      return bad(res, "TARIFF_IS_CURRENT",
        { detail: "Una tarifa vigente no se modifica: cree una nueva versión." });
    }
    const b = req.body || {};
    if (!b.service_code) return bad(res, "SERVICE_CODE_REQUIRED");
    if (!b.name)         return bad(res, "NAME_REQUIRED");
    if (!pt.RATE_TYPES.includes(b.rate_type || "POR_TONELADA")) {
      return bad(res, "INVALID_RATE_TYPE", { valid: pt.RATE_TYPES });
    }
    const brackets = Array.isArray(b.brackets) ? b.brackets : [];
    if ((b.rate_type === "ESCALONADO") && !brackets.length) {
      return bad(res, "BRACKETS_REQUIRED", { detail: "Un concepto escalonado necesita sus escalones." });
    }
    // GOS-247 · La TARIFA. `rate_value` es lo que se le cobra al cliente por
    // tonelada o por día, y `min_charge` el mínimo del concepto: una tarifa de
    // 25.000 pesos/tonelada tecleada con separador de miles se guardaba como
    // 25, y el cobro sale mil veces menor sobre cada tonelada de cada
    // liquidación que use esa tarifa. No es un error de un documento: queda
    // metido en la tarifa y se repite.
    const numI = cifrasDelCuerpo(b, {
      rate_value: {}, min_charge: {}, free_days: {}, period_days: {},
    });
    if (!numI.ok) return res.status(400).json({ ok: false, ...numI.error });

    // Y los escalones, uno por uno. Un escalón malo en medio de una lista
    // buena es el caso que se cuela: la tarifa queda creada y el escalón que
    // falta se descubre liquidando.
    for (const [i, br] of brackets.entries()) {
      const numB = cifrasDelCuerpo(br, {
        period_from_day: {}, period_to_day: {}, rate_value: {},
      });
      if (!numB.ok) {
        return res.status(400).json({ ok: false, ...numB.error,
          bracket: br.sequence ?? i + 1,
          detail: `${numB.error.detail} (escalón ${br.sequence ?? i + 1})` });
      }
      br._num = numB.vals;
    }

    const id = db.transaction(() => {
      const r = db.prepare(`INSERT INTO tariff_items
        (tariff_id, service_code, name, rate_type, rate_value, currency, uom, min_charge,
         free_days, period_days, basis, prorate, notes, sort_order)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(t.id, b.service_code, b.name,
        b.rate_type || "POR_TONELADA", numI.vals.rate_value, b.currency ?? null,
        b.uom || "TM", numI.vals.min_charge, numI.vals.free_days ?? 0, numI.vals.period_days,
        b.basis || "PESO_DESCARGADO", b.prorate || "PERIODO_COMPLETO", b.notes ?? null,
        b.sort_order ?? 100);
      const ins = db.prepare(`INSERT INTO tariff_brackets
        (item_id, sequence, label, period_from_day, period_to_day, rate_value, rate_type)
        VALUES (?,?,?,?,?,?,?)`);
      brackets.forEach((br, i) => ins.run(r.lastInsertRowid, br.sequence ?? i + 1,
        br.label ?? null, br._num.period_from_day, br._num.period_to_day,
        br._num.rate_value, br.rate_type || "PCT_CIF"));
      return r.lastInsertRowid;
    })();
    audit(req, "TARIFF_ITEM_CREATE", "tariff_item", id, { service: b.service_code });
    return ok(res, { id });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "DUPLICATE_SERVICE" });
    console.error("[POST /tariffs/:id/items]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Simulación y liquidación ────────────────────────────────────────────────

// Simular no guarda nada: sirve para cotizar antes de comprometerse.
router.post("/simulate", requirePerm(M, "VER"), (req, res) => {
  const b = req.body || {};
  if (!b.tariff_id) return bad(res, "TARIFF_REQUIRED");
  const q = leerToneladas(b.quantity_t);
  if (!q.ok) return res.status(400).json({ ok: false, ...q });
  // GOS-247 · El VALOR CIF y la TRM, que `leerToneladas` no cubría.
  //
  // Sobre el CIF se cobran los conceptos ad valorem —un porcentaje del valor
  // de la mercancía—, así que un CIF mil veces menor da un cobro mil veces
  // menor. Y la TRM es el defecto 46 del informe, BLOQUEANTE, cerrado en el
  // costeo de agro y vivo acá: «3.900» se lee 3,9 y la conversión a pesos sale
  // mil veces corta.
  const numS = cifrasDelCuerpo(b, { cif_value: {}, trm: {} });
  if (!numS.ok) return res.status(400).json({ ok: false, ...numS.error });
  const r = pt.settle({ tariffId: Number(b.tariff_id), quantityT: q.value,
    cifValue: numS.vals.cif_value, entryDate: b.entry_date, exitDate: b.exit_date,
    events: b.events || {}, services: b.services || null });
  if (!r.ok) return res.status(r.error === "TARIFF_NOT_FOUND" ? 404 : 400).json({ ok: false, ...r });
  return ok(res, r);
});

// `req` y no `_req`: esta ruta ahora usa la petición para acotar. Es la misma
// contradicción que el detector de GOS-71 encontró siete veces.
router.get("/settlements/list", requirePerm(M, "VER"), (req, res) => {
  const a = filtro(req);
  const rows = db.prepare(
    `SELECT * FROM tariff_settlements WHERE ${a.sql}
      ORDER BY id DESC LIMIT 100`).all(...a.params);
  return ok(res, { settlements: rows.map(s => {
    // GOS-98 · Los totales por moneda viajan CON la liquidación. Antes esta
    // consulta repetía `total_amount` —el de la moneda de la tarifa— y no
    // mencionaba los renglones en otra moneda, así que el informe heredaba la
    // misma pérdida que el registro.
    // El filtro de empresa va EN ESTA consulta y no se hereda de la de arriba,
    // aunque la fila ya venga de una consulta acotada. Lo pidió la detectora de
    // alcance heredado y tiene razón: un razonamiento que vive cien líneas más
    // arriba se podrá romper el día que alguien mueva este bloque a una función
    // propia, y entonces los totales de la liquidación de otra empresa saldrían
    // sin que nada avise. El filtro se deriva junto a la consulta.
    const t = filtro(req, "ts");
    const totals = db.prepare(`SELECT tst.currency, tst.amount, tst.is_base
      FROM tariff_settlement_totals tst
      JOIN tariff_settlements ts ON ts.id = tst.settlement_id
      WHERE tst.settlement_id = ? AND ${t.sql}
      ORDER BY tst.is_base DESC, tst.currency`).all(s.id, ...t.params);
    return {
      ...s,
      totals_by_currency: Object.fromEntries(totals.map(t => [t.currency, t.amount])),
      // Se deriva de lo GUARDADO y no se vuelve a calcular: si alguna vez el
      // cálculo cambia, esta consulta tiene que seguir contando lo que se
      // liquidó ese día.
      mixed_currency: totals.length > 1 ? totals.map(t => t.currency) : null,
      lines: db.prepare(
        "SELECT * FROM tariff_settlement_lines WHERE settlement_id = ? ORDER BY sequence").all(s.id),
    };
  }) });
});

router.post("/settlements", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.tariff_id) return bad(res, "TARIFF_REQUIRED");
    const q = leerToneladas(b.quantity_t);
    if (!q.ok) return res.status(400).json({ ok: false, ...q });
    // GOS-247 · El mismo lector que en `/simulate`, y acá es el que cobra: de
    // esta ruta sale la liquidación con su consecutivo. Simular con una cifra
    // buena y liquidar con una ambigua sería la puerta de atrás.
    const numS = cifrasDelCuerpo(b, { cif_value: {}, trm: {}, storage_days: {} });
    if (!numS.ok) return res.status(400).json({ ok: false, ...numS.error });
    const r = pt.settle({ tariffId: Number(b.tariff_id), quantityT: q.value,
      cifValue: numS.vals.cif_value, entryDate: b.entry_date, exitDate: b.exit_date,
      events: b.events || {}, services: b.services || null });
    if (!r.ok) return res.status(r.error === "TARIFF_NOT_FOUND" ? 404 : 400).json({ ok: false, ...r });

    // ─── GOS-191 · EL DOBLE CLIC NO COBRA DOS VECES ───────────────────────
    //
    // Liquidar crea un cobro con su consecutivo. Sin llave, dos clics seguidos
    // producían DOS liquidaciones del mismo movimiento, con dos consecutivos, y
    // dos cobros al cliente por lo mismo.
    //
    // Es el defecto 48-51 de la auditoría. El sistema ya lo resolvió así en
    // caja menor, documento soporte, facturación electrónica y anticipos: la
    // llave la genera la PANTALLA una vez por formulario abierto —no por
    // clic— así que dos envíos del mismo formulario traen la misma llave y dos
    // liquidaciones distintas traen llaves distintas.
    //
    // Se busca ANTES de gastar consecutivo, y la búsqueda va acotada por
    // empresa: una llave de otra empresa del grupo no puede devolver su
    // liquidación.
    const llave = typeof b.idempotency_key === "string" && b.idempotency_key.trim()
      ? b.idempotency_key.trim().slice(0, 100) : null;
    if (llave) {
      const fPrev = filtro(req);
      const previo = db.prepare(`SELECT id, settlement_code, total_amount, currency
          FROM tariff_settlements
         WHERE idempotency_key = ? AND ${fPrev.sql}`).get(llave, ...fPrev.params);
      if (previo) {
        return ok(res, { id: previo.id, settlement_code: previo.settlement_code,
          total: previo.total_amount, currency: previo.currency,
          deduplicado: true,
          detail: `Este formulario ya se había enviado y creó la liquidación ` +
                  `${previo.settlement_code}. Se devuelve esa, en lugar de ` +
                  `crear otra y cobrarle al cliente dos veces el mismo ` +
                  `movimiento.` });
      }
    }

    const code = pt.nextCode("LIQ", "tariff_settlements", "settlement_code", organizacionDe(req));
    const id = db.transaction(() => {
      const ins = db.prepare(`INSERT INTO tariff_settlements
        (settlement_code, tariff_id, client_name, operation_ref, product, lot_ref,
         quantity_t, cif_value, cif_currency, trm, entry_date, exit_date, storage_days,
         total_amount, currency, rate_snapshot, created_by, organization_id,
         idempotency_key)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, b.tariff_id,
        b.client_name ?? null, b.operation_ref ?? null, b.product ?? null, b.lot_ref ?? null,
        r.quantity_t, numS.vals.cif_value, b.cif_currency || "USD", numS.vals.trm,
        b.entry_date ?? null, b.exit_date ?? null, r.storage_days,
        r.total, r.currency, pt.snapshot(Number(b.tariff_id)), req.user.id,
        organizacionDe(req), llave);
      // GOS-98 · Defecto 16 · El total de cada moneda, pegado al INSERT del
      // padre: estas filas son de la liquidación que se acaba de crear tres
      // líneas arriba con `organizacionDe(req)`, y su id sale de
      // `lastInsertRowid`, no del cliente. El motivo largo —por qué esta tabla
      // existe y qué se perdía sin ella— está en su esquema, y por qué el
      // comentario es corto, en db/schema/portTariffs.js.
      const insT = db.prepare(`INSERT INTO tariff_settlement_totals
        (settlement_id, currency, amount, is_base) VALUES (?,?,?,?)`);
      for (const [moneda, importe] of Object.entries(r.totals_by_currency || {})) {
        insT.run(ins.lastInsertRowid, moneda, importe, moneda === r.currency ? 1 : 0);
      }

      const insL = db.prepare(`INSERT INTO tariff_settlement_lines
        (settlement_id, sequence, service_code, concept, detail, quantity, uom,
         rate_value, rate_type, amount, currency) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      r.lines.forEach(l => insL.run(ins.lastInsertRowid, l.sequence, l.service_code,
        l.concept, l.detail, l.quantity, l.uom, l.rate_value, l.rate_type, l.amount, l.currency));

      // ─── GOS-98 · DEFECTO 16 · EL TOTAL DE CADA MONEDA SE GUARDA ─────────
      //
      // El servicio ya hacía bien lo difícil: sumaba por moneda, devolvía
      // `totals_by_currency` y marcaba `mixed_currency`, con su comentario
      // escrito —«un total que mezcla dólares y pesos no es un total»—. Esta
      // ruta DESCARTABA las dos cosas y guardaba solo `r.total`, que es el
      // total de la moneda de la tarifa.
      //
      // Lo que eso costaba, medido por la auditoría: una tarifa en USD con un
      // renglón de porteo en COP deja la fila diciendo 1.840 USD, y el millón
      // doscientos mil pesos del porteo DESAPARECE del registro. La consulta
      // de liquidaciones repetía ese total sin mencionar el renglón en pesos.
      //
      // Es el defecto 26 de la auditoría en su forma más cara: un cálculo
      // correcto que nadie guarda. Y acá lo que no se guarda es plata.
      //
      // Se guardan TODAS las monedas, la de la tarifa incluida. Incluirla
      // cuesta una fila y hace que la tabla responda sola la pregunta «cuánto
      // se liquidó en cada moneda» sin que nadie tenga que acordarse de sumar
      // `total_amount` por aparte.
      return ins.lastInsertRowid;
    })();
    audit(req, "TARIFF_SETTLEMENT", "tariff_settlement", id, { code, total: r.total,
      totals_by_currency: r.totals_by_currency, mixed_currency: r.mixed_currency });
    // `totals_by_currency` y `mixed_currency` viajan en la respuesta, no solo a
    // la base: quien liquida tiene que ver en el momento que esta liquidación
    // tiene renglones en otra moneda, porque `total` no responde por ellos.
    return ok(res, { id, settlement_code: code, total: r.total, currency: r.currency,
      totals_by_currency: r.totals_by_currency,
      mixed_currency: r.mixed_currency,
      aviso: r.mixed_currency
        ? `Esta liquidación tiene renglones en ${r.mixed_currency.join(" y ")}. ` +
          `El total de cabecera (${r.total} ${r.currency}) responde SOLO por ` +
          `${r.currency}: los totales de cada moneda quedaron guardados aparte y ` +
          `vienen en totals_by_currency. Para cobrarla hace falta decidir si se ` +
          `factura en cada moneda o se convierte con una tasa.`
        : undefined,
      lines: r.lines });
  } catch (e) {
    console.error("[POST /tariffs/settlements]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/settlements/:id/approve", requirePerm(M, "APROBAR"), (req, res) => {
  const a = filtro(req);
  const s = db.prepare(
    `SELECT id, settlement_code, status, created_by FROM tariff_settlements
      WHERE id = ? AND ${a.sql}`).get(req.params.id, ...a.params);
  // Una liquidación de otra empresa responde «no existe»: un 403 diría qué
  // liquidaciones tienen las otras empresas del grupo.
  if (!s) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  if (s.status === "APROBADA") return bad(res, "ALREADY_APPROVED");
  if (s.created_by === req.user.id && req.user.role !== "SUPER_ADMIN") {
    return res.status(403).json({ ok: false, error: "SELF_APPROVAL_FORBIDDEN",
      detail: "Quien liquida no aprueba su propia liquidación." });
  }
  const u = filtro(req);
  db.prepare(`UPDATE tariff_settlements SET status = 'APROBADA', approved_by = ?,
    approved_at = datetime('now') WHERE id = ? AND ${u.sql}`)
    .run(req.user.id, s.id, ...u.params);
  // GOS-341 · La tercera del mismo patrón. Una liquidación aprobada es lo que
  // se le factura al cliente por el paso de su carga por el puerto.
  const marca = marcaDeAutoaprobacion(s.created_by, req);
  audit(req, "TARIFF_SETTLEMENT_APPROVE", "tariff_settlement", s.id,
        { code: s.settlement_code, ...marca });
  return ok(res, marca);
});

module.exports = router;
