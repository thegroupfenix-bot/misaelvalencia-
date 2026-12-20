"use strict";
// PALES — Animales vivos: sanidad, bienestar y alistamiento multipaís.
//
// La deidad protectora de los rebaños. El modelo de espacio es alométrico
// (Área = k × Peso^0,66), no una tabla de cifras fijas, porque la norma
// cambia por país y una tabla quemada en el código envejece mal. El perfil
// base es el europeo y cada país tiene el suyo; cuando no hay perfil propio
// el servicio lo dice en lugar de callarlo.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const ah = require("../services/animalHealth");
const hreq = require("../services/healthRequirements");
const ec = require("../services/entityCreate");
const tenant = require("../services/tenantScope");

// GOS-74 · El alcance por empresa del lote. Misma forma que en torre de
// control y en puerto: `{ sql, params }`, para que una tercera forma no sea
// por donde los filtros se desincronizan.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}

const M = "livestock";

router.use(authenticate);

// ─── Catálogos ───────────────────────────────────────────────────────────────
router.get("/species", requirePerm(M, "VER"), guard((req, res) => {
  const all = req.query.all === "1";
  res.json({ ok: true, species: db.prepare(
    `SELECT * FROM animal_species${all ? "" : " WHERE active = 1"} ORDER BY family, code`).all() });
}));

router.get("/authorities", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, authorities: db.prepare(
    "SELECT * FROM vet_authorities ORDER BY country_code").all() });
}));

// El perfil normativo del país. Si cae al base europeo, lo advierte.
//
// ─── GOS-513 · LOS CAMPOS SE NOMBRAN, NO SE ESPARCEN ────────────────────────
//
// Esto era `{ ok: true, ...ah.profileFor(...) }`. El esparcido tenía dos
// costos, y el segundo lo cobró una detectora:
//
//   1. DEVOLVÍA LA FILA ENTERA. Lo que la tabla tenga, la API lo expone: el
//      día que `reg_profiles` gane una columna, esa columna sale publicada sin
//      que nadie lo decida. Un contrato de API no se declara por omisión.
//
//   2. NINGUNA DETECTORA PODÍA MEDIRLO. `pantalla-ganaderia-lee-campos-reales`
//      comprueba que la pantalla no lea campos que ninguna respuesta devuelve,
//      y lo hace buscando nombres LITERALES en las rutas. Con el esparcido no
//      hay nombres que buscar, así que los nueve campos del perfil salían como
//      inexistentes y la prueba se ponía roja.
//
// La salida fácil era meter los nueve en la lista de excepciones de esa prueba.
// El propio archivo advierte contra eso: «excusas para que un detector mida
// menos… la maniobra que convierte un detector en un sello de goma». Así que se
// nombran acá, que además arregla el primer costo.
//
// `scope` y `fallback_reason` los pone el servicio, no la tabla: dicen si el
// perfil es del país o prestado del base europeo, y es lo que la pantalla
// anuncia en rojo.
router.get("/profile/:country", requirePerm(M, "VER"), guard((req, res) => {
  const p = ah.profileFor(req.params.country, req.query.on_date);
  if (!p) return res.json({ ok: true, scope: null });
  res.json({
    ok: true,
    scope: p.scope,
    fallback_reason: p.fallback_reason ?? null,
    country_code: p.country_code,
    country_name: p.country_name,
    permit_doc: p.permit_doc,
    permit_name: p.permit_name,
    issuing_body: p.issuing_body,
    checkpoint_required: p.checkpoint_required,
    id_scheme: p.id_scheme,
    norm_refs: p.norm_refs,
    effective_from: p.effective_from,
    effective_to: p.effective_to,
    source_citation: p.source_citation,
    notes: p.notes,
  });
}));

// ─── Capacidad y densidad ────────────────────────────────────────────────────
// El factor climático importa: la misma área lleva menos cabezas en travesía
// cálida, y la ruta a los países árabes lo es.
router.post("/capacity", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.vehicleCapacity(req.body || {}));
}));

router.post("/stocking", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.checkStocking(req.body || {}));
}));

// ─── Plan de viaje ───────────────────────────────────────────────────────────
// Parte el trayecto en tramos con sus descansos. Un animal sin destetar
// tiene límites más estrictos.
router.post("/journey", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.planJourney(req.body || {}));
}));

// ─── Requisitos de la ruta ───────────────────────────────────────────────────
// Qué exige la pareja origen-destino para esta especie.
router.get("/route-requirements", requirePerm(M, "VER"), guard((req, res) => {
  const { origin, destination, species } = req.query;
  send(res, ah.routeRequirements({ originCountry: origin, destinationCountry: destination,
                                   speciesCode: species }));
}));

// ─── GOS-226 · P2 · Los requisitos sanitarios, mantenidos y aplicados ───────
//
// El dueño pidió que se puedan agregar según el destino desde el
// superadministrador y que se apliquen en cada operación. Las reglas están en
// `services/healthRequirements.js`; acá va solo el permiso y el actor.
//
// Agregar o quitar un requisito exige APROBAR y no CREAR: de esto depende si un
// lote sale o no, y quien registra una prueba no debería poder cambiar la regla
// contra la que se mide su prueba.
router.get("/health-requirement-kinds", requirePerm(M, "VER"), guard((req, res) => {
  send(res, hreq.clases());
}));

router.get("/health-requirements", requirePerm(M, "VER"), guard((req, res) => {
  send(res, hreq.requisitos({
    origen: req.query.origen || null, destino: req.query.destino || null,
    especie: req.query.especie || null,
    incluirInactivos: req.query.inactivos === "1" }));
}));

router.post("/health-requirements", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = hreq.crearRequisito(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "SANIDAD_REQUISITO_CREADO", "health_requirements", r.id,
                  { ruta: `${req.body?.origin_country}->${req.body?.destination_country}`,
                    clase: req.body?.requirement_kind,
                    con_fuente: !!req.body?.legal_basis });
  send(res, r);
}));

router.patch("/health-requirements/:id(\\d+)/deactivate", requirePerm(M, "APROBAR"),
  guard((req, res) => {
    const r = hreq.desactivarRequisito(req.params.id, req.body || {}, req.user?.id);
    if (r.ok) audit(req, "SANIDAD_REQUISITO_DESACTIVADO", "health_requirements",
                    Number(req.params.id), { motivo: req.body?.reason });
    send(res, r);
  }));

router.patch("/health-requirements/:id(\\d+)/reactivate", requirePerm(M, "APROBAR"),
  guard((req, res) => {
    const r = hreq.reactivarRequisito(req.params.id, req.user?.id);
    if (r.ok) audit(req, "SANIDAD_REQUISITO_REACTIVADO", "health_requirements",
                    Number(req.params.id), {});
    send(res, r);
  }));

router.get("/vet-authorities", requirePerm(M, "VER"), guard((req, res) => {
  send(res, hreq.autoridades({ pais: req.query.pais || null }));
}));

router.post("/vet-authorities", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = hreq.crearAutoridad(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "SANIDAD_AUTORIDAD_CREADA", "vet_authorities", r.id,
                  { pais: req.body?.country_code });
  send(res, r);
}));

// Las pruebas del lote. La clase PRUEBA_DIAGNOSTICA del expediente se evalúa
// contra esta tabla, y hasta GOS-226 NINGUNA ruta la escribía: la rama era
// inalcanzable y todo requisito diagnóstico habría reportado FALTA para
// siempre, sin forma de arreglarlo.
//
// Registrar una prueba exige CREAR y no APROBAR: es un dato de laboratorio,
// no una regla. Cambiar la regla contra la que se mide sí exige APROBAR, y son
// permisos distintos a propósito.
router.get("/lots/:id(\\d+)/test-keys", requirePerm(M, "VER"), guard((req, res) => {
  const r = hreq.clavesDeLaRuta(req.params.id, req.user?.id);
  if (!r.ok && r.error === "NO_ENCONTRADO") return res.status(404).json(r);
  send(res, r);
}));

router.get("/lots/:id(\\d+)/health-tests", requirePerm(M, "VER"), guard((req, res) => {
  const r = hreq.pruebasDeLote(req.params.id, req.user?.id);
  if (!r.ok && r.error === "NO_ENCONTRADO") return res.status(404).json(r);
  send(res, r);
}));

router.post("/lots/:id(\\d+)/health-tests", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = hreq.registrarPrueba(req.params.id, req.body || {}, req.user?.id);
  if (r.ok) audit(req, "SANIDAD_PRUEBA_REGISTRADA", "health_tests", r.id,
                  { lote: Number(req.params.id), clave: req.body?.disease,
                    resultado: req.body?.result });
  send(res, r);
}));

// El expediente del lote: cada requisito contra lo que el lote tiene
// registrado. Devuelve CUMPLE, FALTA, VENCIDO o MANUAL por requisito, y nunca
// da por cumplido lo que no pudo comprobar.
router.get("/lots/:id(\\d+)/health-dossier", requirePerm(M, "VER"), guard((req, res) => {
  const r = hreq.expedienteDeLote(req.params.id, req.user?.id,
    { fechaEmbarque: req.query.embarque || null });
  if (!r.ok && r.error === "NO_ENCONTRADO") return res.status(404).json(r);
  send(res, r);
}));

// ─── Aptitud y alistamiento ──────────────────────────────────────────────────
// Trece puntos de alistamiento, siete de ellos bloqueantes. No embarca el
// lote al que le falte uno de esos siete.
// ─── GOS-52 · La aptitud pasa de VER a APROBAR, y queda registrada ──────────
//
// DOS DEFECTOS, Y EL SEGUNDO SOLO IMPORTA POR EL PRIMERO
//
// 1. El dictamen no se guardaba. `vet_inspections` existe con las columnas
//    exactas que `assessFitness` calcula, y la función no persistía nada: el
//    dictamen que decide si un lote embarca se calculaba, se devolvía y se
//    olvidaba. Si mañana un animal llega enfermo al destino, no hay forma de
//    mostrar qué dijo el veterinario antes de embarcar ni quién lo dijo.
//
// 2. La puerta era `VER`. Para un acto que decide si un lote embarca. Cualquier
//    usuario con lectura del módulo producía un dictamen veterinario.
//
// Mientras nada se guardaba, el segundo defecto no dejaba rastro. Al persistir,
// pasa a ser una vulnerabilidad de verdad: un dictamen firmado por quien no
// podía dictaminar, en la base, con nombre y apellido. Así que los dos se
// arreglan juntos; persistir primero y guardar después habría CREADO el agujero.
//
// `APROBAR` no lo elegí yo: `GANADO_VETERINARIA` —«un veterinario puede
// certificar si el super usuario le da la función», como dice la prueba del eje
// aditivo— es la única función del sistema que concede `livestock.APROBAR`. El
// verbo ya estaba declarado para esto.
//
// Es la misma observación que GOS-24 hizo en evidencia visual: «revisar una
// evidencia y resolver una discrepancia de conteo son decisiones, no ediciones.
// Quien cuenta no es quien declara que el conteo está bien».
// ─── GOS-170 · Las causas de NO aptitud, expuestas ──────────────────────────
//
// `UNFIT_REASONS` es una lista VALIDADA: `assessFitness` rechaza un dictamen
// cuyo `reason_code` no esté en ella, y hasta ahora la única forma de conocerla
// era provocar ese rechazo —el error devuelve `valid`—. Una pantalla que
// aprende las opciones equivocándose primero es una pantalla que hace trabajar
// para nada.
//
// La alternativa era copiar las trece causas en el frontend, y una lista
// validada copiada es la que se desfasa el día que se agregue una: el servidor
// rechazaría una causa que la pantalla ofrece. Se expone, y la lista sigue
// viviendo en un solo sitio.
router.get("/unfit-reasons", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, reasons: ah.UNFIT_REASONS });
}));

// Los puntos del alistamiento, por lo mismo: la pantalla los usa como catálogo
// y hasta ahora los obtenía mandando una lista vacía a `POST /readiness`, que
// funciona y es un rodeo. Acá se piden por su nombre.
router.get("/readiness-items", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, items: ah.READINESS_ITEMS });
}));

// GOS-199 · Los tipos de parada de la bitácora de bienestar, por lo mismo: la
// pantalla los tenía ESCRITOS A MANO y el servidor no validaba ninguno, así que
// «DESCANZO» se guardaba y esa parada quedaba sin clasificar. Ahora la lista
// vive en el servicio, se expone acá y `registrarParada` la valida.
router.get("/stop-kinds", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, kinds: ah.STOP_KINDS });
}));

router.post("/fitness", requirePerm(M, "APROBAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ah.assessFitness({
    lotId: b.lotId ?? b.lot_id,
    assessments: b.assessments,
    // La identidad del veterinario sale del usuario autenticado, NO del cuerpo.
    // Es la lección de GOS-38 con las firmas de SST: pasar el nombre desde el
    // cuerpo dejaba que cualquiera firmara con el nombre de otro.
    userId: req.user?.id,
    inspectionKind: b.inspection_kind ?? b.inspectionKind ?? null,
    licenseNumber: b.license_number ?? b.licenseNumber ?? null,
    location: b.location ?? null,
  });
  if (r.ok) {
    audit(req, "LOTE_APTITUD", "vet_inspections", r.inspection_id ?? null,
      { lot_id: b.lotId ?? b.lot_id, verdict: r.verdict,
        inspeccionados: r.inspected, no_aptos: r.unfit });
  }
  send(res, r);
}));

router.post("/readiness", requirePerm(M, "VER"), guard((req, res) => {
  // Un `items` que no es lista pasaba el `|| []` —un texto no vacío es
  // verdadero— y reventaba en `.map`. Se responde 400, no 500.
  const items = req.body?.items ?? [];
  if (!Array.isArray(items)) {
    return res.status(400).json({ ok: false, error: "ITEMS_MUST_BE_ARRAY",
      detail: "Los puntos de alistamiento deben venir como una lista." });
  }
  res.json({ ok: true, ...ah.evaluateReadiness(items) });
}));

// ─── GOS-187 · GUARDAR EL ALISTAMIENTO, Y EL CAMIÓN ─────────────────────────
//
// `POST /readiness` de arriba evalúa y responde, y eso sigue sirviendo para
// mirar antes de registrar. Lo que faltaba es dejar constancia: la tabla
// `vehicle_readiness` existía con sus columnas y nadie la escribía nunca, así
// que la inspección del camión antes de cargar animales se evaluaba y se
// descartaba.
//
// Registrar pide CREAR y consultar pide VER. El veredicto no viaja en el
// cuerpo: lo calcula el servicio con los trece puntos del catálogo.

router.get("/vehicles", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, vehicles: ah.vehiculos({
    soloActivos: req.query.all !== "1" }) });
}));

router.post("/vehicles", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ah.registrarVehiculo({
    plate: b.plate, countryCode: b.country_code, vehicleType: b.vehicle_type,
    internalLengthM: b.internal_length_m, internalWidthM: b.internal_width_m,
    penCount: b.pen_count, clearHeightM: b.clear_height_m,
    floorType: b.floor_type, hasRamp: b.has_ramp,
    sanitaryAuthNo: b.sanitary_auth_no, authExpiresAt: b.auth_expires_at,
    speciesAllowed: b.species_allowed });
  if (r.ok) audit(req, "VEHICULO_GANADO_REGISTRADO", "livestock_vehicles", r.id,
                  { placa: r.plate, area_m2: r.usable_area_m2 });
  send(res, r);
}));

router.get("/readiness-records", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, records: ah.alistamientos({
    vehicleId: req.query.vehicle_id ? Number(req.query.vehicle_id) : null,
    lotId: req.query.lot_id ? Number(req.query.lot_id) : null,
    userId: req.user?.id }) });
}));

router.post("/readiness-records", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ah.registrarAlistamiento({
    vehicleId: b.vehicle_id ? Number(b.vehicle_id) : null,
    lotId: b.lot_id ? Number(b.lot_id) : null,
    items: b.items ?? [], inspectorName: b.inspector_name,
    washCertNo: b.wash_cert_no, washProduct: b.wash_product,
    beddingType: b.bedding_type, seals: b.seal_numbers, notes: b.notes,
    userId: req.user?.id });
  if (r.ok) audit(req, "ALISTAMIENTO_REGISTRADO", "vehicle_readiness", r.id,
                  { codigo: r.check_code, veredicto: r.verdict,
                    bloqueos: r.blocking_failures });
  send(res, r);
}));

// ─── Bitácora de bienestar del viaje ────────────────────────────────────────

router.get("/lots/:id/welfare-log", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, ...ah.bitacoraDeViaje(Number(req.params.id),
                                            req.user?.id) });
}));

router.post("/lots/:id/welfare-log", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ah.registrarParada({
    lotId: Number(req.params.id), recordedAt: b.recorded_at,
    stopKind: b.stop_kind, location: b.location,
    waterGiven: b.water_given, feedGiven: b.feed_given,
    animalsDown: b.animals_down, mortality: b.mortality,
    temperatureC: b.temperature_c, humidityPct: b.humidity_pct,
    recordedBy: b.recorded_by || req.user?.name || null, notes: b.notes,
    userId: req.user?.id });
  if (r.ok) audit(req, "PARADA_BIENESTAR_REGISTRADA", "journey_welfare_log", r.id,
                  { lote: r.lot_id, tipo: b.stop_kind, mortalidad: b.mortality });
  send(res, r);
}));

// ─── Lotes ───────────────────────────────────────────────────────────────────
router.get("/lots", requirePerm(M, "VER"), guard((req, res) => {
  const f = filtro(req);
  res.json({ ok: true, lots: db.prepare(
    `SELECT * FROM animal_lots WHERE ${f.sql}
      ORDER BY id DESC LIMIT 100`).all(...f.params) });
}));

// Alta de lote. Faltaba: se podía consultar la mortalidad de un lote que no
// había forma de crear.
router.post("/lots", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createLot(req.body, req.user?.id);
  if (r.ok) audit(req, "LOTE_CREADO", "animal_lots", r.id,
                  { code: r.lot_code, especie: req.body?.species_code,
                    cabezas: req.body?.head_count });
  send(res, r);
}));

router.get("/lots/:id/mortality", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.mortalityRate(Number(req.params.id), req.user?.id));
}));

// ─── GOS-264 · La historia del lote ──────────────────────────────────────────
//
// `animal_events` existía con sus columnas y su índice, `mortalityRate` la
// leía, y NINGUNA ruta la escribía: la tasa de mortalidad respondía cero
// siempre, con muertes registradas en las paradas de viaje. Estas dos rutas
// son el camino que faltaba.
router.get("/lots/:id/events", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.eventosDelLote(Number(req.params.id), req.user?.id));
}));

router.post("/lots/:id/events", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ah.registrarEvento({
    lotId: Number(req.params.id), eventKind: b.event_kind,
    occurredAt: b.occurred_at, stage: b.stage, headCount: b.head_count ?? 1,
    individualId: b.individual_id ?? null, cause: b.cause,
    reportedBy: b.reported_by || req.user?.name || null, notes: b.notes,
    userId: req.user?.id });
  if (r.ok) audit(req, "EVENTO_DE_LOTE_REGISTRADO", "animal_events", r.id,
                  { lote: r.lot_id, tipo: r.event_kind, etapa: r.stage,
                    cabezas: r.head_count });
  send(res, r);
}));

// Las dos listas cerradas van del servidor a la pantalla, para que la pantalla
// no cargue una tercera copia que se desfase. Misma decisión que los tipos de
// buque en GOS-246 y las claves de prueba sanitaria en GOS-226.
router.get("/event-catalogs", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, event_kinds: ah.EVENT_KINDS, stages: ah.EVENT_STAGES });
}));

// ─── GOS-336 · La identificación individual ─────────────────────────────────
//
// Mismo defecto que los eventos de arriba, una tabla más allá:
// `animal_individuals` tenía sus columnas y su índice único,
// `expedienteDeLote` la contaba para el requisito de IDENTIFICACION, y
// ninguna ruta la escribía. Un lote de 300 cabezas respondía «0 identificados»
// para siempre y el certificado sanitario no se podía cerrar nunca.
//
// Va ANTES de que nada la necesite: sin estas rutas el requisito existe y no
// hay con qué satisfacerlo.
// ─── GOS-337 · Confirmar que el catálogo de una ruta está completo ──────────
//
// Sin esta afirmación el expediente no puede leer COMPLETO. Va antes de las
// rutas de `/lots/:id/...` por el mismo motivo que `GET /masters` en GOS-335:
// una paramétrica vecina se come un segmento literal si queda después.
router.get("/requirement-routes", requirePerm(M, "VER"), guard((req, res) => {
  send(res, hreq.rutasConfirmadas(req.user?.id));
}));

router.post("/requirement-routes", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = hreq.confirmarRuta(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "RUTA_SANITARIA_CONFIRMADA", "health_requirement_routes",
                  r.id, { ruta: `${r.origin_country}→${r.destination_country}`,
                          especie: r.species_code,
                          requisitos: r.requisitos_al_confirmar });
  send(res, r);
}));

router.post("/requirement-routes/withdraw", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = hreq.retirarRuta(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "RUTA_SANITARIA_RETIRADA", "health_requirement_routes",
                  r.id, { motivo: req.body?.reason });
  send(res, r);
}));

router.get("/tag-kinds", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, tag_kinds: ah.TAG_KINDS, sexes: ah.SEXOS,
             unfit_reasons: ah.UNFIT_REASONS });
}));

router.get("/lots/:id(\\d+)/individuals", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.individuosDelLote(Number(req.params.id), req.user?.id));
}));

router.post("/lots/:id(\\d+)/individuals", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ah.registrarIndividuos(Number(req.params.id), req.body || {},
                                   req.user?.id);
  if (r.ok) audit(req, "ANIMALES_IDENTIFICADOS", "animal_individuals", r.ids?.[0],
                  { lote: r.lot_id, creados: r.creados,
                    identificados: r.identificados,
                    completa: r.identificacion_completa });
  send(res, r);
}));

module.exports = router;
