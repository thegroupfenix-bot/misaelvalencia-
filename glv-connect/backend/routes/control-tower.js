"use strict";
// ARGOS — Torre de Control del transporte en ruta.
//
// El vigía de cien ojos: enturne, seguridad, cargue, tara y destara,
// cumplidos, novedades y anticipos, con la cola de reporte al RNDC.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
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
    tipos_novedad: ct.ISSUE_TYPES });
}));

router.get("/dispatches", requirePerm(M, "VER"), guard((req, res) => {
  const { state, carrier, operation_id, limit = 50, offset = 0 } = req.query;
  const where = [];
  const args  = [];
  if (state)        { where.push("state = ?");        args.push(state); }
  if (carrier)      { where.push("carrier_nit = ?");  args.push(carrier); }
  if (operation_id) { where.push("operation_id = ?"); args.push(Number(operation_id)); }

  const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const filas = db.prepare(`SELECT * FROM ct_dispatches${w} ORDER BY id DESC LIMIT ? OFFSET ?`)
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
    total: db.prepare(`SELECT COUNT(*) n FROM ct_dispatches${w}`).get(...args).n });
}));

router.get("/dispatches/:id", requirePerm(M, "VER"), guard((req, res) => {
  const d = db.prepare("SELECT * FROM ct_dispatches WHERE id = ?").get(Number(req.params.id));
  if (!d) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  res.json({ ok: true, dispatch: d, times: ct.operationTimes(d),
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
  const r = ct.recordWeights({ ...req.body, dispatchId: Number(req.params.id) });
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
  res.json({ ok: true, issues: db.prepare(
    "SELECT * FROM ct_delivery_issues ORDER BY id DESC LIMIT 200").all() });
}));

// ─── Anticipos ───────────────────────────────────────────────────────────────
router.get("/advances", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, by_carrier: ct.advancesByCarrier() });
}));

router.get("/advances/:id", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ct.advanceBalance(Number(req.params.id)));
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
  res.json({ ok: true, queue: db.prepare(
    "SELECT * FROM ct_rndc_queue ORDER BY id DESC LIMIT 200").all() });
}));

router.post("/rndc/enqueue", requirePerm(M, "CREAR"), guard((req, res) => {
  send(res, ct.enqueueRndc(req.body || {}));
}));

module.exports = router;
