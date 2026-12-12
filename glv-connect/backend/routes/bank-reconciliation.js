"use strict";
// GOS-224 · P3 · Conciliación bancaria — rutas.
//
// Las reglas están en `services/bankReconciliation.js` con su motivo cada una.
// Acá va solo lo de una ruta: permiso, actor y códigos de respuesta.
//
// Conciliar es parte del libro —una cuenta bancaria se concilia contra una
// cuenta del catálogo— y lo que las mantiene juntas es el PERMISO: las dos
// piden el módulo `accounting`, así que nadie puede tener una sin la otra.
// El prefijo es propio porque el arnés compartido es un mapa de ruta a archivo
// y dos enrutadores sobre el mismo prefijo no se pueden representar ahí: estas
// rutas se habrían quedado sin que ninguna prueba las alcance.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const banco = require("../services/bankReconciliation");

const M = "accounting";

router.use(authenticate);

router.get("/bank-accounts", requirePerm(M, "VER"), guard((req, res) => {
  send(res, banco.cuentasBancarias(req.user?.id));
}));

router.post("/bank-accounts", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = banco.crearCuentaBancaria(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "BANCO_CUENTA_CREADA", "acc_bank_accounts", r.id,
                  { code: r.code, gl: r.gl_account_code });
  send(res, r);
}));

router.get("/bank-statements", requirePerm(M, "VER"), guard((req, res) => {
  send(res, banco.extractos(req.user?.id, req.query.bank_account_id || null));
}));

router.post("/bank-statements", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = banco.crearExtracto(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "BANCO_EXTRACTO_CARGADO", "acc_bank_statements", r.id,
                  { lineas: r.lineas });
  send(res, r);
}));

// El estado de la conciliación: los tres montones y lo que queda sin explicar.
router.get("/bank-statements/:id(\\d+)/status", requirePerm(M, "VER"), guard((req, res) => {
  const r = banco.estado(req.params.id, req.user?.id);
  if (!r.ok && r.error === "NO_ENCONTRADO") return res.status(404).json(r);
  send(res, r);
}));

// Los asientos de la cuenta de bancos que todavía nadie emparejó. Solo
// contabilizados: ofrecer un borrador sería enseñar un botón que el servidor
// va a rechazar.
router.get("/bank-statements/:id(\\d+)/candidates", requirePerm(M, "VER"), guard((req, res) => {
  const r = banco.candidatos(req.params.id, req.user?.id,
    { margenDias: Number(req.query.margen) || 5 });
  if (!r.ok && r.error === "NO_ENCONTRADO") return res.status(404).json(r);
  send(res, r);
}));

router.post("/bank-lines/:id(\\d+)/match", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = banco.emparejar({ bank_line_id: req.params.id,
    voucher_line_id: req.body?.voucher_line_id }, req.user?.id);
  if (r.ok) audit(req, "BANCO_EMPAREJADO", "acc_bank_lines", Number(req.params.id),
                  { voucher: r.voucher_code });
  send(res, r);
}));

router.patch("/bank-lines/:id(\\d+)/unmatch", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = banco.desemparejar(req.params.id, req.body || {}, req.user?.id);
  if (r.ok) audit(req, "BANCO_DESEMPAREJADO", "acc_bank_lines", Number(req.params.id),
                  { motivo: req.body?.reason });
  send(res, r);
}));

// Cerrar exige APROBAR: dar una conciliación por buena es afirmar que la plata
// de esa cuenta está donde el libro dice.
router.patch("/bank-statements/:id(\\d+)/close", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = banco.cerrar(req.params.id, req.user?.id);
  if (r.ok) audit(req, "BANCO_CONCILIADO", "acc_bank_statements",
                  Number(req.params.id), {});
  send(res, r);
}));

module.exports = router;
