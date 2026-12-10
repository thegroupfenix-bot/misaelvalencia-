"use strict";
// GOS-34 · Alcance de datos, por HTTP.
//
// El porqué está en db/schema/dataScope.js. En corto: tres cosas que el nivel
// 70 decidía juntas y el dueño confirmó que son distintas —ver las facturas de
// otros, ver las operaciones de otros, y saltarse la máquina de estados—. Las
// dos primeras son alcance de datos y se conceden acá; la tercera es autoridad
// y va por TEMIS.
//
// QUIÉN PUEDE CONCEDER
//
// Nivel 75 —dirección— o la función `ALCANCE_DE_DATOS`. Ampliar el alcance de
// alguien le muestra datos de toda la empresa, así que no es una decisión de
// operación. Y la función existe para que el dueño pueda dársela a quien
// corresponda sin ascenderlo, que es para lo que se construyó el eje aditivo.
//
// Leer el propio alcance NO exige nada más que estar autenticado: una persona
// tiene derecho a saber qué está viendo y por qué, y negárselo solo produce
// llamadas preguntándolo.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const tenant = require("../services/tenantScope");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { guard, audit } = require("./_helpers");
const ds = require("../services/dataScope");

router.use(authenticate);

const administrar = requirePermOrLevel("admin-access", "EDITAR", 75);

// El alcance de quien pregunta, en todos los módulos que lo usan. Sale del
// token y no de la URL: nadie consulta el alcance de otro por esta vía.
router.get("/mine", guard((req, res) => {
  const modulos = Object.keys(ds.UMBRAL_POR_MODULO);
  res.json({ ok: true,
    scopes: modulos.map(m => ({ module_code: m, ...ds.alcanceDe(req.user, m) })) });
}));

// Quién tiene alcance ampliado. Un permiso que nadie revisa es un permiso que
// se queda para siempre, así que esto existe para poder mirarlo de un vistazo.
router.get("/granted", administrar, guard((_req, res) => {
  res.json({ ok: true, granted: ds.ampliados() });
}));

router.get("/of/:userId", administrar, guard((req, res) => {
  // GOS-166 · ¿Puede este actor TOCAR a esta persona?
  //
  // `tenant.puedeSobreUsuario` es la función que GOS-84 escribió para que
  // conceder autoridad no cruzara la frontera, mudada a `tenantScope` en
  // GOS-166 porque la misma pregunta la tenían nueve rutas más. Contesta
  // «USUARIO_NO_EXISTE» y no «es de otra empresa»: distinguirlos diría qué
  // usuarios tienen las demás empresas del grupo.
  const uid = Number(req.params.userId);
  const puede = tenant.puedeSobreUsuario(req.user?.id, uid);
  if (!puede.ok) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
  // ALCANCE COMPROBADO ARRIBA: `puedeSobreUsuario` ya comparó las empresas del
  // actor y del sujeto.
  const u = require("../db/database")
    .prepare("SELECT id, name, role FROM users WHERE id = ?").get(uid);
  if (!u) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
  res.json({ ok: true, user: u,
    scopes: Object.keys(ds.UMBRAL_POR_MODULO)
      .map(m => ({ module_code: m, ...ds.alcanceDe({ id: uid, role: u.role }, m) })),
    history: ds.historial(uid) });
}));

router.post("/grant", administrar, guard((req, res) => {
  const r = ds.conceder(req.body || {}, req.user?.id);
  if (!r.ok) return res.status(400).json(r);
  audit(req, "ALCANCE_CONCEDIDO", "user_data_scopes", req.body?.userId,
        { modulo: r.moduleCode, alcance: r.scope, anterior: r.anterior,
          hasta: req.body?.validUntil || null, motivo: req.body?.reason });
  res.json(r);
}));

router.post("/revoke", administrar, guard((req, res) => {
  const r = ds.revocar(req.body || {}, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_TENIA_CONCESION" ? 404 : 400).json(r);
  audit(req, "ALCANCE_REVOCADO", "user_data_scopes", req.body?.userId,
        { modulo: req.body?.moduleCode, motivo: req.body?.reason });
  res.json(r);
}));

module.exports = router;
