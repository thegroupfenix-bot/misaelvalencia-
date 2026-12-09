"use strict";
// GOS-123 · La remisión, por HTTP.
//
// QUIÉN PUEDE QUÉ, Y POR QUÉ ASÍ
//
// Las puertas son las del módulo `control-tower`, con `requirePerm` y SIN eje
// de nivel de respaldo. Es la lección de GOS-48 y la misma decisión que tomó el
// acta de recibo: el resto del módulo gobierna así, y agregar una puerta con
// nivel de respaldo haría que el mismo verbo tuviera dos puertas y la nueva
// fuera la más permisiva. Eso es una escalada.
//
//   emitir   CREAR   · la emite quien despacha, en el patio
//   firmar   CREAR   · es el mismo acto: el papel se imprime y se firma ahí
//   anular   APROBAR · deshacer el papel con el que se entregó la carga es una
//                      decisión de alguien que responda por ella, igual que
//                      corregir un conteo
//   leer     VER     · el transporte y el comercial necesitan ver qué viajó

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePerm } = require("../services/permissionAccess");
const { guard, audit } = require("./_helpers");
const rem = require("../services/remissions");
const db = require("../db/database");
const ts = require("../services/tenantScope");
const { montarAdjuntos } = require("./_adjuntos");

// El alcance se resuelve UNA vez por petición y se pasa. No se vuelve a derivar
// dentro de cada función: dos derivaciones del mismo alcance pueden diferir, y
// la que difiera es la que deja pasar algo. Es la forma que usa caja menor.
const conAlcance = (req, res) => {
  const a = ts.scope(req.user);
  if (!a.ok) { res.status(403).json({ ok: false, ...a }); return null; }
  return a;
};

router.use(authenticate);

const M = "control-tower";
const ver      = requirePerm(M, "VER");
const emitir   = requirePerm(M, "CREAR");
const aprobar  = requirePerm(M, "APROBAR");

const send = (res, r) => res.status(r.ok ? 200 : (r.error === "REMISION_NO_DISPONIBLE" ||
                                                  r.error === "DESPACHO_NO_DISPONIBLE"
                                                  ? 404 : 400)).json(r);

// ─── Lectura ────────────────────────────────────────────────────────────────
//
// Las rutas literales van ANTES de las de parámetro: `GET /:id` se come
// cualquier ruta de un segmento declarada después, y la ruta existe, se prueba
// y es inalcanzable. Es la lección de GOS-63 y lo vigila
// `tests/rutas-tapadas.test.js`.

router.get("/", ver, guard((req, res) => {
  res.json({ ok: true, remissions: rem.listar({
    desde: req.query.desde, hasta: req.query.hasta, limit: req.query.limit }, req.user) });
}));

router.get("/despacho/:dispatchId", ver, guard((req, res) => {
  const lista = rem.deDespacho(Number(req.params.dispatchId), req.user);
  // 200 con la lista vacía y no 404: que un despacho no tenga remisión todavía
  // es una respuesta legítima a la pregunta, no un error. Es el mismo criterio
  // del acta.
  res.json({ ok: true, total: lista.length, remissions: lista,
             viva: rem.vivaDeDespacho(Number(req.params.dispatchId), req.user) });
}));

// ─── Escritura ──────────────────────────────────────────────────────────────

router.post("/", emitir, guard((req, res) => {
  const r = rem.emitir(req.body || {}, req.user);
  if (r.ok) audit(req, "REMISION_EMITIDA", "ct_remissions", r.id,
                  { code: r.remission_code, dispatch: r.dispatch_code,
                    fuente: r.quantity_source });
  send(res, r);
}));

router.post("/:id/firmar", emitir, guard((req, res) => {
  const r = rem.firmar(Number(req.params.id), req.body || {}, req.user);
  if (r.ok) audit(req, "REMISION_FIRMADA", "ct_remissions", req.params.id,
                  { recibe: r.received_by_name, documento: r.received_by_document });
  send(res, r);
}));

router.post("/:id/anular", aprobar, guard((req, res) => {
  const r = rem.anular(Number(req.params.id), req.body || {}, req.user);
  if (r.ok) audit(req, "REMISION_ANULADA", "ct_remissions", req.params.id,
                  { motivo: req.body?.reason || null });
  send(res, r);
}));

// ─── GOS-124 · Los adjuntos del papel firmado ──────────────────────────────
//
// La foto del papel que firmó el conductor. Lo que el sistema guarda es el
// cálculo; lo que un transportador discute es la firma.
//
// Usa el ayudante COMPARTIDO: la huella SHA-256, el rechazo de ejecutables, el
// doble clic del mismo archivo, el 503 cuando no hay almacenamiento y el INSERT
// acotado por empresa son los mismos de caja menor y del documento soporte. Lo
// único propio son los tipos y a qué tabla apunta.
montarAdjuntos(router, {
  tabla: "ct_remission_attachments", tablaPadre: "ct_remissions",
  // REMISION_FIRMADA es el caso central: el papel con la firma del conductor.
  // Las otras son las que de verdad llegan de un patio: la foto del camión
  // cargado, la del sello, el manifiesto que entrega la transportadora.
  kinds: ["REMISION_FIRMADA", "FOTO_CARGA", "FOTO_SELLO", "MANIFIESTO", "OTRO"],
  buscar: (id, alcance) => db.prepare(
    `SELECT id, organization_id FROM ct_remissions
      WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(id, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null) || null,
  prefijo: "remissions",
  alcanceDe: conAlcance,
  guard, audit, permiso: emitir,
});

module.exports = router;
