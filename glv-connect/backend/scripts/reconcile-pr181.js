#!/usr/bin/env node
"use strict";
// Reconciliación manual (idempotente, sin correos) de envíos de PR 181 → Leads de cotización / solicitudes de proveedor de GOS.
// Uso: DB_PATH=/ruta/a/glv.db node scripts/reconcile-pr181.js   (hacer copia de la base antes). Imprime solo códigos y contadores.
const db = require("../db/database");
const { reconcileLegacy } = require("../utils/formIntake");
require("../routes/quotes"); require("../routes/suppliers");
console.log(JSON.stringify(reconcileLegacy(db), null, 2));
