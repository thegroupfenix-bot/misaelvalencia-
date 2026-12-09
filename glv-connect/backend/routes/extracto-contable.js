"use strict";
// ─── GOS-153 · EL EXTRACTO PARA EL PROGRAMA CONTABLE ────────────────────────
//
// Su respuesta C6: GOS no lleva libro contable, la contabilidad vive en el
// programa contable y GOS produce los datos. Esto entrega los datos.
//
// El MAPEO a los campos de ese programa no está acá y es a propósito: le
// pregunté dos veces qué programa y qué formato acepta, y construir un archivo
// de importación contra una especificación que no tengo es adivinar. Lo que sí
// sale de lo que GOS tiene —qué movimientos y con qué campos— no depende de su
// respuesta, no se pierde cuando llegue, y su contador lo puede usar hoy.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { send, guard, bitacora } = require("./_helpers");
const ex = require("../services/extractoContable");
const csv = require("../utils/csv");
const fecha = require("../utils/fechaLocal");

const M = "einvoicing";

router.use(authenticate);

// El extracto es información financiera del grupo entero: va con el verbo de
// EXPORTAR del módulo de facturación, no con el de ver. Es la misma puerta que
// la exportación de la bitácora.
const exportar = requirePermOrLevel(M, "EXPORTAR", 65);

function entregar(res, req, r, cual) {
  if (!r.ok) return send(res, r);

  // La descarga queda en la bitácora: un extracto contable se lleva los
  // importes de un periodo completo, y quién lo bajó y con qué periodo es
  // justo lo que una revisión pregunta. Es la misma disciplina de GOS-142.
  bitacora(req, { action: "EXTRACTO_CONTABLE_EXPORTADO", entity: cual,
    details: { periodo: r.periodo, filas: r.filas.length, truncado: r.truncado } });

  csv.cabeceras(res, `${cual}-${fecha.hoy()}.csv`);
  res.send(csv.archivo(r.columnas, r.filas, { aviso: r.aviso }));
}

// Las rutas ESPECÍFICAS antes de cualquier paramétrica: es la trampa de orden
// que este repositorio documenta y que ya dejó un endpoint inalcanzable.
router.get("/ventas.csv", exportar, guard((req, res) => {
  entregar(res, req, ex.ventas({ userId: req.user?.id,
    desde: req.query.desde, hasta: req.query.hasta }), "ventas");
}));

router.get("/compras.csv", exportar, guard((req, res) => {
  entregar(res, req, ex.compras({ userId: req.user?.id,
    desde: req.query.desde, hasta: req.query.hasta }), "compras");
}));

// Y en JSON, para la pantalla: la misma consulta, sin el archivo.
router.get("/ventas", exportar, guard((req, res) => {
  send(res, ex.ventas({ userId: req.user?.id,
    desde: req.query.desde, hasta: req.query.hasta }));
}));

router.get("/compras", exportar, guard((req, res) => {
  send(res, ex.compras({ userId: req.user?.id,
    desde: req.query.desde, hasta: req.query.hasta }));
}));

module.exports = router;
