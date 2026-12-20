"use strict";
// GOS-66 · El acta de recibo, por HTTP.
//
// QUIÉN PUEDE QUÉ, Y POR QUÉ ASÍ
//
// Registrar el acta: nivel 40 o la función. Lo registra quien está en el
// destino —un operario de patio, un auxiliar en la bodega del cliente— y
// exigirle un nivel alto haría lo que este módulo viene a evitar: que el conteo
// se mande por correo y lo transcriba otro al día siguiente, de memoria.
//
// Leer: nivel 40. El transporte y el comercial necesitan ver qué llegó.
//
// CORREGIR un conteo: nivel 65 o la función. Cambiar la cifra de un descargue
// después del hecho es lo que decide un reclamo, y tiene que ser una decisión
// de alguien que responda por ella. No es lo mismo que registrarla.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePerm } = require("../services/permissionAccess");
const { guard, audit, bad } = require("./_helpers");
const rec = require("../services/receptions");
// GOS-514 · La tolerancia que le toca a cada lugar sale de ACÁ, del mismo
// servicio que la aplica al comparar. La ruta de compras que la publica
// (`/procurement/tolerancias-merma`) está tras permiso de COMPRAS, y quien
// levanta un acta tiene permisos de TORRE DE CONTROL: pedirla desde el acta le
// daría 403 a un operario de patio. Dos presentaciones, una sola fuente.
const tol = require("../services/toleranciaMerma");
const db = require("../db/database");
const ts = require("../services/tenantScope");
const { montarAdjuntos } = require("./_adjuntos");

// El alcance, resuelto una vez por petición. Ver el motivo en caja menor.
const conAlcance = (req, res) => {
  const a = ts.scope(req.user);
  if (!a.ok) { res.status(403).json({ ok: false, ...a }); return null; }
  return a;
};

router.use(authenticate);

// LAS PUERTAS SON LAS DEL MÓDULO, SIN EJE DE NIVEL
//
// Mi primera versión usaba `requirePermOrLevel(M, "CREAR", 40)`. El resto de
// `control-tower` usa `requirePerm(M, "CREAR")`, sin nivel de respaldo, así que
// el mismo verbo habría tenido DOS puertas y la mía la más permisiva:
// cualquiera con nivel 40 habría podido registrar un acta en un módulo donde
// crear un despacho requiere el permiso concedido.
//
// Eso es una escalada, y es el defecto que cerró GOS-48. Lo habría cazado
// `tests/un-verbo-una-puerta.test.js`; lo vi antes al mirar cómo gobierna el
// módulo sus propias rutas, que es lo que hay que mirar antes de agregar una.
const M = "control-tower";
const ver       = requirePerm(M, "VER");
const registrar = requirePerm(M, "CREAR");
const corregir  = requirePerm(M, "APROBAR");

// ─── Lectura ────────────────────────────────────────────────────────────────

// LAS RUTAS LITERALES VAN ANTES DE LAS DE PARÁMETRO
//
// Es la lección de GOS-63: `GET /:id` se come cualquier ruta de un segmento
// declarada después, y la ruta existe, se prueba y es inalcanzable. Lo vigila
// `tests/rutas-tapadas.test.js`.

router.get("/lugares", guard((req, res) => {
  // ─── GOS-514 · Y LA TOLERANCIA QUE LE TOCA A CADA LUGAR ────────────────────
  //
  // El lugar decide DOS cosas, y antes esta ruta solo decía una. Decía quién
  // responde por un faltante; callaba contra qué porcentaje se mide ese
  // faltante, que es lo que distingue «llegó corto» de «llegó dentro de lo que
  // la norma admite».
  //
  // No es un dato cosmético: en el puerto la DIAN admite hasta el 5 % del
  // Decreto 1165 PERO exige báscula autorizada o calados más justificación
  // técnica, y en el trayecto terrestre no hay porcentaje de ley —se pacta—.
  // Quien levanta el acta tiene que ver las dos cosas al elegir el lugar, no
  // enterarse después de que su acta no sirve de soporte.
  //
  // Sale del mismo servicio que la APLICA al comparar, no de una segunda tabla:
  // una copia de la tolerancia en la ruta es cómo la pantalla acaba mostrando
  // un número distinto del que el sistema usa.
  const tolerancias = {};
  for (const lugar of rec.LUGARES) {
    const etapa = tol.etapaDeLugar(lugar);
    tolerancias[lugar] = etapa ? { etapa, ...tol.de(etapa) } : null;
  }
  res.json({ ok: true, lugares: rec.LUGARES,
    // De qué sirve cada lugar, dicho: es lo que decide quién responde por un
    // faltante, y quien llena el formulario tiene que saberlo al elegir.
    responsable: { TRANSPORTE: "TRANSPORTADORA", BODEGA_CLIENTE: "CLIENTE",
                   PUERTO: null, BODEGA_PROPIA: null },
    tolerancias });
}));

// Los despachos entregados SIN acta. Es la pregunta de quien tiene que ponerse
// al día: una entrega sin acta es una entrega que no se puede defender.
router.get("/sin-acta", ver, guard((req, res) => {
  const lista = rec.sinActa(req.user);
  res.json({ ok: true, total: lista.length, despachos: lista });
}));

router.get("/", ver, guard((req, res) => {
  res.json({ ok: true, actas: rec.listar({
    desde: req.query.desde, hasta: req.query.hasta,
    place: req.query.lugar, limit: req.query.limit }, req.user) });
}));

router.get("/despacho/:dispatchId", ver, guard((req, res) => {
  const r = rec.deDespacho(Number(req.params.dispatchId), req.user);
  // 200 con `encontrado: false` y no 404: que un despacho no tenga acta todavía
  // es una respuesta legítima a la pregunta, no un error, y un 404 haría que la
  // pantalla mostrara un fallo donde lo que hay es trabajo por hacer.
  res.json({ ok: true, encontrado: !!r, acta: r || null });
}));

// ─── Escritura ──────────────────────────────────────────────────────────────

router.post("/", registrar, guard((req, res) => {
  const r = rec.registrar(req.body || {}, req.user);
  if (!r.ok) {
    const code = r.error === "YA_RECIBIDO" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "ACTA_RECIBO_REGISTRADA", "ct_reception", r.id,
    { dispatch: r.dispatch_code, lugar: r.place,
      diferencia: r.medida === "UNIDADES" ? r.diferencia_unidades : r.diferencia_kg,
      issue_id: r.issue_id ?? null });
  res.status(201).json(r);
}));

router.post("/:id/corregir", corregir, guard((req, res) => {
  const r = rec.corregir(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, ...r });
  audit(req, "ACTA_RECIBO_CORREGIDA", "ct_reception", Number(req.params.id),
    { reason: (req.body || {}).reason,
      unidades: (req.body || {}).received_units ?? null,
      kg: (req.body || {}).received_kg ?? null });
  res.json(r);
}));

// ─── GOS-124 · Los adjuntos del acta firmada ───────────────────────────────
//
// La foto del acta que firmó quien recibió. El acta guarda el conteo; lo que se
// discute en un reclamo es la firma de quien contó.
//
// Mismo ayudante compartido que la remisión, caja menor y el documento soporte.
montarAdjuntos(router, {
  tabla: "ct_reception_attachments", tablaPadre: "ct_receptions",
  kinds: ["ACTA_FIRMADA", "FOTO_DESCARGUE", "FOTO_NOVEDAD", "OTRO"],
  buscar: (id, alcance) => db.prepare(
    `SELECT id, organization_id FROM ct_receptions
      WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(id, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null) || null,
  prefijo: "receptions",
  alcanceDe: conAlcance,
  guard, audit, permiso: registrar,
});

module.exports = router;
