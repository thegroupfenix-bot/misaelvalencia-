"use strict";
// ARGOS — Torre de Control del transporte en ruta.
//
// El vigía de cien ojos: enturne, seguridad, cargue, tara y destara,
// cumplidos, novedades y anticipos, con la cola de reporte al RNDC.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const tenant  = require("../services/tenantScope");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
// GOS-72 · Fase 5 del alcance en `ct_dispatches`.
//
// Tres consultas de ruta y cuatro de servicio tocaban el despacho terrestre sin
// comprobar de qué empresa era. Un despacho lleva la placa, el conductor, el
// flete y la carga: verlo desde otra empresa del grupo es ver su operación
// entera.
//
// `tenant` ya estaba requerido más abajo en este archivo: declararlo otra vez
// da `SyntaxError: Identifier 'tenant' has already been declared`. Lo cazó el
// detector de carga de módulos, que para eso está.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}
const ct = require("../services/controlTower");
const ec = require("../services/entityCreate");

const M = "control-tower";

router.use(authenticate);

// ─── Alta de despacho ────────────────────────────────────────────────────────
//
// Faltaba. El tablero listaba despachos y no había forma de crear uno: un
// panel que muestra cosas que no pueden existir hace pensar que el sistema
// está roto, no que falta una pantalla.
router.post("/dispatches", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createDispatch(req.body, req.user?.id);
  if (r.ok) audit(req, "CT_DESPACHO_CREADO", "ct_dispatches", r.id,
                  { code: r.dispatch_code, placa: req.body?.vehicle_plate });
  send(res, r);
}));

router.post("/advances", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createAdvance(req.body, req.user?.id);
  if (r.ok) audit(req, "CT_ANTICIPO_CREADO", "ct_advances", r.id,
                  { code: r.advance_code, valor: req.body?.advance_value });
  send(res, r);
}));

router.post("/issues", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createIssue(req.body, req.user?.id);
  if (r.ok) audit(req, "CT_NOVEDAD_CREADA", "ct_delivery_issues", r.id,
                  { code: r.issue_code, tipo: req.body?.issue_type });
  send(res, r);
}));

// ─── Despachos ───────────────────────────────────────────────────────────────
// La máquina de estados del despacho, para que la pantalla no la adivine. Son
// dieciocho estados y veinte transiciones: una copia en el frontend se desfasa
// en la primera semana.
router.get("/transitions", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, transiciones: ct.TRANSITIONS,
    terminales: [...ct.ESTADOS_TERMINALES],
    tipos_novedad: ct.ISSUE_TYPES,
    // ─── GOS-212 · LOS CÓDIGOS DE ERROR TRANSITORIO, EXPUESTOS ─────────────
    //
    // `markRndcResult` decide con esta lista si un envío al RNDC vuelve a la
    // cola —error de red, servicio caído— o queda RECHAZADO. La lista vivía
    // solo en el servicio, así que una pantalla que ofreciera los códigos
    // tendría que copiarla, y una lista copiada se separa de la que decide: el
    // día que se agregue un código, la pantalla seguiría ofreciendo los
    // viejos y un error reintentable quedaría marcado como rechazo
    // definitivo.
    //
    // Es la misma razón por la que las causas de no aptitud del dictamen se
    // exponen (GOS-170) en vez de copiarse.
    errores_transitorios: ct.TRANSIENT_ERRORS,
    documentos_rndc: ct.RNDC_DOCUMENTS });
}));

router.get("/dispatches", requirePerm(M, "VER"), guard((req, res) => {
  const { state, carrier, operation_id, limit = 50, offset = 0 } = req.query;
  const where = [];
  const args  = [];
  if (state)        { where.push("state = ?");        args.push(state); }
  if (carrier)      { where.push("carrier_nit = ?");  args.push(carrier); }
  if (operation_id) { where.push("operation_id = ?"); args.push(Number(operation_id)); }

  // El alcance entra como una condición más del `where` dinámico: así el
  // conteo de abajo lo hereda sin repetirlo, y no hay forma de que uno acote y
  // el otro no.
  const a = filtro(req);
  where.push(a.sql);
  args.push(...a.params);

  // La variable se llama `whereSql` y no `w`, y no es estilo: el detector de
  // fugas reconoce una consulta como filtrada cuando interpola un fragmento
  // llamado `sql`. Con `${w}` el filtro estaba dentro y era invisible, que es
  // justo lo que un detector no puede distinguir de no estar.
  const whereSql = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const filas = db.prepare(`SELECT * FROM ct_dispatches${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
                  .all(...args, Math.min(Number(limit) || 50, 200), Number(offset) || 0);

  // Defecto 58 · Un despacho abandonado no se distinguía de uno activo.
  //
  // Quien abre un despacho y no sigue deja una fila en el estado inicial, sin
  // antigüedad ni alerta, contada igual que los despachos vivos. Se acumulan en
  // la torre de control y en todo informe que cuente despachos en curso.
  //
  // EL PATRÓN A IMITAR ESTABA EN EL MISMO REPOSITORIO, y la auditoría lo
  // señaló: `operationSpine.overview` calcula `days_open` y ORDENA POR ÉL, así
  // que lo abandonado sube solo a la cabeza de la lista. No hace falta un
  // estado nuevo ni un barrido: hace falta que la antigüedad se vea.
  //
  // NO DEFINO UN UMBRAL de abandono. «Cuántos días sin moverse es abandonado»
  // depende de la ruta —un viaje Barranquilla–Bogotá no es uno de ciudad— y eso
  // es de la operación. Lo que sí se puede decir sin decidir nada es cuántos
  // días lleva quieto y en qué estado: con eso quien mira la lista decide.
  const AHORA = Date.now();
  const diasDesde = (t) => {
    if (!t) return null;
    const ms = Date.parse(String(t).replace(" ", "T") + (String(t).includes("Z") ? "" : "Z"));
    return Number.isNaN(ms) ? null : Math.floor((AHORA - ms) / 86400000);
  };

  const dispatches = filas.map(d => ({
    ...d,
    dias_abierto: diasDesde(d.created_at),
    // La antigüedad del ÚLTIMO movimiento, no la del alta: un despacho creado
    // hace un mes que se movió ayer está vivo, y uno creado ayer que nunca se
    // movió también lo está. El que no se movió en diez días es el que importa.
    dias_sin_movimiento: diasDesde(d.updated_at || d.created_at),
    // Un despacho cerrado o anulado no está quieto: terminó. Marcarlo como
    // estancado llenaría la lista de falsos positivos y nadie volvería a mirar
    // la columna.
    //
    // La lista sale de la máquina de estados —los que no tienen salida— y no
    // escrita a mano. A mano puse ENTREGADO y está MAL: tiene transición a
    // CUMPLIDO_REMESA, así que un despacho entregado cuya remesa nunca se
    // cumplió sí está trabado, y es justo el caso que hay que ver, porque sin
    // remesa cumplida no se le paga al transportador.
    terminado: ct.ESTADOS_TERMINALES.has(d.state),
  }));

  res.json({ ok: true,
    // Lo quieto primero, como hace el panorama de operaciones. El orden es la
    // alerta: no hace falta que nadie busque.
    dispatches: dispatches.sort((a, b) => {
      if (a.terminado !== b.terminado) return a.terminado ? 1 : -1;
      return (b.dias_sin_movimiento ?? -1) - (a.dias_sin_movimiento ?? -1);
    }),
    total: db.prepare(`SELECT COUNT(*) n FROM ct_dispatches${whereSql}`).get(...args).n });
}));

router.get("/dispatches/:id", requirePerm(M, "VER"), guard((req, res) => {
  const a = filtro(req);
  const d = db.prepare(
    `SELECT * FROM ct_dispatches WHERE id = ? AND ${a.sql}`)
    .get(Number(req.params.id), ...a.params);
  if (!d) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  // GOS-114 · El cruce contra la báscula viaja con el despacho, que es donde
  // alguien mira antes de liquidar. Sin esto, la discrepancia solo aparecía en
  // la respuesta del pesaje —que ya pasó— y la liquidación se hacía con el
  // número que alguien copiara a mano.
  res.json({ ok: true, dispatch: d, times: ct.operationTimes(d),
    cruce_bascula: ct.cruceDePesos(d),
    // La tabla de eventos del despacho es `ct_events`: es la que crea el
    // esquema y la que escribe `ct.transition`. `ct_dispatch_events` no existe
    // en ninguna parte, así que consultar CUALQUIER despacho devolvía 500.
    events: db.prepare("SELECT * FROM ct_events WHERE dispatch_id = ? ORDER BY id DESC")
              .all(d.id) });
}));

// ─── Transiciones de estado ──────────────────────────────────────────────────
// Veintidós estados. El `source` distingue lo que reporta la transportadora
// por API de lo que registra alguien de GLV a mano, porque en una disputa
// importa quién dijo qué.
router.post("/dispatches/:id/transition", requirePerm(M, "EDITAR"), guard((req, res) => {
  const { toState, ...rest } = req.body || {};
  const r = ct.transition(Number(req.params.id), toState, { ...rest, userId: req.user?.id });
  if (r.ok) audit(req, "CT_TRANSICION", "ct_dispatches", req.params.id,
                  { to: toState, source: rest.source || "GLV" });
  send(res, r);
}));

// ─── Tara y destara ──────────────────────────────────────────────────────────
// El neto siempre es bruto menos tara, sin importar en qué orden se pesó.
router.post("/dispatches/:id/weights", requirePerm(M, "EDITAR"), guard((req, res) => {
  // ─── GOS-80 · El filtro de empresa estaba PUESTO Y SIN ALIMENTAR ──────────
  //
  // EL DEFECTO, PROBADO
  //
  // Esta línea era `ct.recordWeights({ ...req.body, dispatchId })`, sin
  // `userId`. `recordWeights` SÍ acota —`WHERE id = ? AND ${a.sql}`— pero su
  // filtro sale de `filtroDeUsuario(userId)`, y sin `userId` ese ayudante
  // devuelve `1=1` a propósito, para que una llamada interna sin usuario no se
  // quede sin datos.
  //
  // O sea: el filtro estaba escrito, se leía bien, y no filtraba nada. Medido
  // con un despacho de otra empresa:
  //
  //   sin userId          -> { ok: true, net_kg: 36000 }   escribió el pesaje
  //   con el userId real  -> { ok: false, DISPATCH_NOT_FOUND }
  //
  // Cualquiera con `control-tower.EDITAR` podía registrar tara y destara sobre
  // el despacho de otra empresa del grupo. El peso neto es lo que va a la
  // remesa y lo que decide el faltante que se le reclama a un transportador.
  //
  // Y POR QUÉ NO SE ESPARCE EL CUERPO
  //
  // `{ ...req.body }` metía en el servicio cualquier campo que mandara el
  // cliente, `userId` incluido: con el cuerpo se podía ELEGIR la empresa con
  // la que se acota. Los campos se nombran, y la identidad sale de la sesión y
  // nunca del cuerpo. Es la lección de GOS-38 con las firmas.
  //
  // La detectora de fugas no podía ver esto: la consulta menciona su filtro.
  // Lo que faltaba estaba en el llamador, y por eso GOS-80 agrega una
  // detectora que mira los llamadores.
  // Los nombres se dejan EXACTAMENTE como estaban: `tareKg` y `grossKg`, sin
  // aceptar además la forma con guion bajo.
  //
  // Mi primera versión agregó `b.tareKg ?? b.tare_kg` «de paso», y una prueba
  // la rechazó: hay una que FIJA la inconsistencia de las dos convenciones de
  // cuerpo entre módulos —el defecto 19 de la auditoría— y aceptar las dos acá
  // la habría cambiado de un lado solo, que es empeorar la inconsistencia en
  // vez de resolverla. Esa convención se decide para todo el sistema a la vez,
  // y no en el commit de otra cosa.
  const b = req.body || {};
  const r = ct.recordWeights({
    dispatchId: Number(req.params.id),
    tareKg: b.tareKg,
    grossKg: b.grossKg,
    userId: req.user.id,
  });
  if (r.ok) audit(req, "CT_PESAJE", "ct_dispatches", req.params.id,
                  { tare: req.body?.tareKg, gross: req.body?.grossKg, net: r.net_kg });
  send(res, r);
}));

// ─── Novedades de entrega ────────────────────────────────────────────────────
// El plazo para protestar sale del Código de Comercio: el mismo día si el
// daño es notorio, tres días si no.
router.post("/issues/evaluate", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ct.evaluateIssue(req.body || {}));
}));

router.get("/issues", requirePerm(M, "VER"), guard((req, res) => {
  // ─── GOS-73 · Acotada POR EL DESPACHO, y no con columna propia ───────────
  //
  // `ct_delivery_issues.dispatch_id` es NOT NULL: la empresa de una novedad es
  // la empresa de su despacho, siempre. Darle columna propia escribiría dos
  // veces el mismo hecho, y dos lugares para un hecho es cómo uno de los dos
  // se queda viejo —es el defecto que este repositorio ya pagó tres veces—.
  //
  // Una novedad dice que llegó carga de menos o dañada: es el papel con el que
  // se le reclama a un transportador, y el plazo para protestar corre.
  const f = filtro(req, "d");
  res.json({ ok: true, issues: db.prepare(
    `SELECT i.* FROM ct_delivery_issues i
       JOIN ct_dispatches d ON d.id = i.dispatch_id
      WHERE ${f.sql}
      ORDER BY i.id DESC LIMIT 200`).all(...f.params) });
}));

// ─── Anticipos ───────────────────────────────────────────────────────────────
router.get("/advances", requirePerm(M, "VER"), guard((req, res) => {
  // GOS-190 · `advances` se AGREGA al consolidado, no lo reemplaza: el
  // consolidado es la cifra con la que se cobra y la lista es la que permite
  // legalizar. Las dos salen de la misma aritmética.
  res.json({ ok: true, by_carrier: ct.advancesByCarrier(req.user.id),
             advances: ct.anticipos(req.user.id) });
}));

router.get("/advances/:id", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ct.advanceBalance(Number(req.params.id), req.user.id));
}));

// ─── GOS-197 · EL RASTRO DEL VIAJE Y LAS ALERTAS ────────────────────────────
//
// `ct_positions` y `ct_alerts` tenían tabla y nadie las escribía: la torre no
// podía decir dónde va el camión ni demostrar que avisó.
//
// Reportar posición pide CREAR —lo hace el proveedor de rastreo o el operador—
// y consultar pide VER. CUÁNDO se levanta una alerta sola es política del
// negocio y no está acá: queda como pregunta 20.

router.get("/dispatches/:id/positions", requirePerm(M, "VER"), guard((req, res) => {
  const r = ct.rastroDe(Number(req.params.id), req.user.id);
  if (!r) return res.status(404).json({ ok: false, error: "DISPATCH_NOT_FOUND" });
  res.json({ ok: true, ...r });
}));

router.post("/dispatches/:id/positions", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ct.registrarPosicion({
    dispatchId: Number(req.params.id), recordedAt: b.recorded_at,
    latitude: b.latitude, longitude: b.longitude, speedKmh: b.speed_kmh,
    heading: b.heading, odometerKm: b.odometer_km, ignition: b.ignition,
    provider: b.provider, userId: req.user?.id });
  // La posición NO se audita una por una: llegan cientos por viaje y la
  // bitácora quedaría llena de ruido en el que nadie encuentra nada. Lo que se
  // audita son las alertas, que son las decisiones.
  send(res, r);
}));

router.get("/dispatches/:id/alerts", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, alerts: ct.alertasDe(Number(req.params.id), req.user.id) });
}));

router.post("/dispatches/:id/alerts", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ct.levantarAlerta({
    dispatchId: Number(req.params.id), alertType: b.alert_type,
    severity: b.severity, latitude: b.latitude, longitude: b.longitude,
    detail: b.detail, userId: req.user?.id });
  if (r.ok) audit(req, "CT_ALERTA_LEVANTADA", "ct_alerts", r.id,
                  { despacho: Number(req.params.id), tipo: r.alert_type,
                    severidad: r.severity });
  send(res, r);
}));

router.patch("/alerts/:id", requirePerm(M, "EDITAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ct.atenderAlerta({
    alertId: Number(req.params.id), accion: b.accion,
    resultado: b.resultado, escalatedTo: b.escalated_to,
    userId: req.user?.id });
  if (r.ok) audit(req, `CT_ALERTA_${b.accion}`, "ct_alerts", Number(req.params.id),
                  { resultado: b.resultado ?? null, a: b.escalated_to ?? null });
  send(res, r);
}));

// ─── GOS-198 · LOS PUNTOS DE CONTROL DEL CORREDOR ───────────────────────────
//
// `ct_checkpoints` tenía tabla y nadie la escribía, y los cinco corredores de
// `ct_routes` están sembrados y nadie los leía: no había forma de verlos ni de
// ponerle puntos a ninguno. Sin puntos, la torre puede decir dónde va el camión
// y no si va tarde.
//
// Definir un punto es configurar el corredor, así que pide EDITAR y queda
// auditado. El PASO del camión por el punto no se declara: necesita el radio de
// la pregunta 21.

router.get("/routes", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, routes: ct.rutas() });
}));

router.get("/routes/:id(\\d+)/checkpoints", requirePerm(M, "VER"), guard((req, res) => {
  const r = ct.puntosDeRuta(Number(req.params.id));
  if (!r) return res.status(404).json({ ok: false, error: "RUTA_NO_EXISTE" });
  res.json({ ok: true, ...r });
}));

router.post("/routes/:id(\\d+)/checkpoints", requirePerm(M, "EDITAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ct.definirPuntoDeControl({
    routeId: Number(req.params.id), sequence: b.sequence, name: b.name,
    latitude: b.latitude, longitude: b.longitude,
    mandatory: b.mandatory === undefined ? true : !!b.mandatory,
    etaHours: b.eta_hours });
  if (r.ok) audit(req, "CT_PUNTO_DE_CONTROL_DEFINIDO", "ct_checkpoints", r.id,
                  { ruta: Number(req.params.id), orden: r.sequence, nombre: r.name });
  send(res, r);
}));

router.get("/dispatches/:id(\\d+)/route-plan", requirePerm(M, "VER"), guard((req, res) => {
  const r = ct.planDeRecorrido(Number(req.params.id), req.user.id);
  if (!r) return res.status(404).json({ ok: false, error: "DISPATCH_NOT_FOUND" });
  res.json({ ok: true, ...r });
}));

// ─── GOS-190 · LEGALIZAR EL ANTICIPO ────────────────────────────────────────
//
// `ct_advance_settlements` se leía en dos sitios y nadie la escribía: todo
// anticipo de flete quedaba eternamente pendiente, y el consolidado por
// transportadora —la cifra con la que se cobra— mostraba el anticipo completo
// como no legalizado aunque el conductor hubiera traído las facturas.
//
// Legalizar pide CREAR y consultar pide VER. El saldo lo recalcula el servicio:
// no viaja en el cuerpo.
// ─── GOS-294 · Aprobar y desembolsar un anticipo de flete ───────────────────
//
// Las dos escrituras que faltaban: medido, no había UN SOLO `UPDATE ct_advances`
// en el código, así que un anticipo nacía SOLICITADO y se quedaba ahí. Y como
// `disbursed_at` nunca se escribía, el aviso de 30 y 60 días del consolidado por
// transportadora no podía dispararse nunca.
//
// Aprobar exige APROBAR y no CREAR: es plata que sale, no un registro más.
router.post("/advances/:id(\\d+)/approve", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = ct.aprobarAnticipo({ advanceId: Number(req.params.id),
    note: req.body?.note, userId: req.user?.id });
  if (r.ok) audit(req, "CT_ANTICIPO_APROBADO", "ct_advances", r.id,
                  { codigo: r.advance_code });
  send(res, r);
}));

router.post("/advances/:id(\\d+)/disburse", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = ct.desembolsarAnticipo({ advanceId: Number(req.params.id),
    disbursedAt: req.body?.disbursed_at || null, userId: req.user?.id });
  if (r.ok) audit(req, "CT_ANTICIPO_DESEMBOLSADO", "ct_advances", r.id,
                  { codigo: r.advance_code, fecha: r.disbursed_at });
  send(res, r);
}));

router.get("/advances/:id/settlements", requirePerm(M, "VER"), guard((req, res) => {
  const r = ct.legalizacionesDe(Number(req.params.id), req.user.id);
  if (!r) return res.status(404).json({ ok: false, error: "ANTICIPO_NO_EXISTE" });
  res.json({ ok: true, ...r });
}));

router.post("/advances/:id/settlements", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ct.legalizarAnticipo({
    advanceId: Number(req.params.id),
    evidenceRef: b.evidence_ref, evidenceType: b.evidence_type,
    value: b.value, note: b.note, userId: req.user?.id });
  if (r.ok) audit(req, "CT_ANTICIPO_LEGALIZADO", "ct_advance_settlements", r.id,
                  { anticipo: Number(req.params.id), valor: b.value,
                    soporte: b.evidence_ref, pendiente: r.pendiente });
  send(res, r);
}));

// ─── Piso de flete ───────────────────────────────────────────────────────────
// Pactar por debajo del mínimo del SICE-TAC es una infracción, no un
// descuento: se verifica antes de cerrar el flete.
router.post("/freight/check-floor", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ct.checkFreightFloor(req.body || {}));
}));

// ─── Cola del RNDC ───────────────────────────────────────────────────────────
// Guardar y reenviar con idempotencia: si el RNDC no responde, el despacho
// no se detiene y el reporte se reintenta.
router.get("/rndc/queue", requirePerm(M, "VER"), guard((req, res) => {
  // GOS-73 · La cola es de una empresa: lleva el radicado del manifiesto, que
  // es con lo que el conductor responde en un puesto de control.
  const f = filtro(req);
  res.json({ ok: true, queue: db.prepare(
    `SELECT * FROM ct_rndc_queue WHERE ${f.sql}
      ORDER BY id DESC LIMIT 200`).all(...f.params) });
}));

router.post("/rndc/enqueue", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ct.enqueueRndc({ ...(req.body || {}), userId: req.user.id });
  if (r.ok && !r.duplicate) {
    audit(req, "CT_RNDC_ENCOLADO", "ct_rndc_queue", r.id,
      { process_id: req.body?.processId, document_kind: req.body?.documentKind ?? null });
  }
  send(res, r);
}));

// ─── GOS-51 · Registrar el resultado de una radicación ──────────────────────
//
// EL DEFECTO
//
// `markRndcResult` estaba definida y exportada, con la lógica completa:
// distingue un error TRANSITORIO —que se reintenta— de uno de VALIDACIÓN —que
// necesita que alguien corrija—, incrementa los intentos y guarda el radicado.
//
// Y NINGUNA RUTA LA LLAMABA. Siete referencias en las pruebas, cero en rutas.
// La cola del RNDC era de SOLO ESCRITURA:
//
//   - todo ítem quedaba PENDIENTE para siempre;
//   - `attempts` nunca subía y `error_kind` nunca se llenaba, así que la
//     distinción entre transitorio y validación —el corazón del diseño— era
//     inalcanzable;
//   - `ct_dispatches.rndc_remesa` y `rndc_manifiesto` no las escribía nadie, y
//     la pantalla SÍ las muestra en la ficha del despacho. Dos campos que nunca
//     podían tener valor.
//
// POR QUÉ IMPORTA EN LA OPERACIÓN
//
// El RNDC es obligatorio para el transporte terrestre de carga en Colombia, y
// el número de la remesa y el del manifiesto son con lo que el conductor
// responde en un puesto de control. Si el sistema no los tiene, nadie los puede
// consultar cuando el conductor llama desde la carretera, que es exactamente
// cuando se necesitan.
//
// POR QUÉ `EDITAR` Y NO `CREAR`
//
// El ítem de la cola ya existe; esto registra qué le respondió el RNDC. Es la
// misma distinción que en la evaluación de un ítem de auditoría.
router.post("/rndc/:id/result", requirePerm(M, "EDITAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ct.markRndcResult({
    queueId: Number(req.params.id),
    success: b.success === true || b.success === "true",
    radicationNo: b.radication_no ?? b.radicationNo ?? null,
    errorCode: b.error_code ?? b.errorCode ?? null,
    errorMessage: b.error_message ?? b.errorMessage ?? null,
    // El id del usuario acota el UPDATE sobre el despacho a su organización.
    userId: req.user.id,
  });
  if (r.ok) {
    audit(req, "CT_RNDC_RESULTADO", "ct_rndc_queue", req.params.id,
      { status: r.status, error_kind: r.error_kind ?? null,
        radicado: r.radication_no ?? null });
  }
  send(res, r);
}));

// Lo que falta por radicar y lo que quedó rechazado, que es la pregunta que
// hace quien tiene que ponerse al día con el RNDC. Sin esto la pantalla solo
// podía mostrar los últimos 200 de todo revueltos.
router.get("/rndc/pendientes", requirePerm(M, "VER"), guard((req, res) => {
  // ─── GOS-287 · EL ALCANCE SE ACOTA POR LA COLUMNA DE LA PROPIA COLA ───────
  //
  // ACÁ DECÍA que `ct_dispatches` no tiene columna de organización y que por eso
  // la empresa se deducía de quién creó el despacho. **La tiene**, y
  // `ct_rndc_queue` tiene la suya propia —está registrada en `tenantScope` con
  // el motivo escrito: `dispatch_id` es NULLABLE y de verdad llega nulo, así que
  // no se puede acotar por el padre—.
  //
  // LO QUE PRODUCÍA, MEDIDO
  //
  // Sembradas dos filas de esta empresa, una sin despacho y otra con despacho:
  // la consulta veía CERO. La de sin despacho porque el LEFT JOIN deja el
  // usuario en nulo, y la de con despacho porque `created_by` también puede ser
  // nulo. O sea que «qué me falta por radicar» salía VACÍO, y vacío ahí se lee
  // como «no hay nada pendiente»: el radicado del RNDC es con lo que el
  // conductor responde en un puesto de control.
  //
  // Ahora se acota por `q.organization_id`, que es la columna que existe
  // exactamente para esto.
  //
  // POR QUÉ ME TOMÉ EL TRABAJO EN VEZ DE SUBIR EL TRINQUETE
  //
  // Mi primera versión hacía `LEFT JOIN ct_dispatches` sin mirar el alcance, y
  // el detector de deuda heredada la cazó: la deuda subía de 63 a 65. Subir ese
  // número es la salida fácil y es la que vuelve inútil al detector: un
  // trinquete que cede cada vez que estorba no protege nada.
  //
  // Y acá importa de verdad: la cola del RNDC trae la placa, el conductor y el
  // flete de cada despacho. Es la operación de una empresa del grupo, y la
  // pantalla que va a consumir esto es «qué me falta por radicar».
  const alcance = tenant.scope(req.user);
  if (!alcance.ok) {
    return res.status(403).json({ ok: false, error: alcance.error, detail: alcance.detail });
  }

  // El filtro va escrito literalmente y falla cerrado por los PARÁMETROS, no
  // cambiando el texto: la detectora de fugas lee el texto de la consulta.
  const porEstado = (estado) => db.prepare(
    `SELECT q.*, d.dispatch_code FROM ct_rndc_queue q
       LEFT JOIN ct_dispatches d ON d.id = q.dispatch_id
      WHERE q.status = ?
        AND (? = 1 OR q.organization_id IS ?)
      ORDER BY q.id`)
    .all(estado, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);
  res.json({ ok: true,
    pendientes: porEstado("PENDIENTE"),
    // Un RECHAZADO no se reintenta solo: es un error de validación y alguien
    // tiene que corregir el dato. Van aparte justamente para que no se
    // confundan con los que sí se van a reintentar.
    rechazados: porEstado("RECHAZADO") });
}));

module.exports = router;
