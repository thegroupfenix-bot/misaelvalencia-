"use strict";
// ─── GOS-102 · Nómina y costo de personal ────────────────────────────────────
//
// Cuatro preguntas, que son las cuatro que el dueño hizo:
//
//   ¿qué tarifas legales rigen hoy en cada país?      GET  /payroll/rates
//   ¿qué cuesta este cargo al mes?                    GET  /payroll/positions
//   ¿qué nos cuesta la nómina de la empresa?          GET  /payroll/company-cost
//   ¿cuánto de eso es de esta operación?              GET  /payroll/operation-cost
//
// Y dos que escriben: fijar el salario de un cargo, y registrar la dedicación
// de un cargo a una operación.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const pr = require("../services/payroll");
const tenant = require("../services/tenantScope");

const M = "payroll";

router.use(authenticate);

// La empresa de quien pregunta, salvo que pida otra explícitamente y pueda
// verla. Una nómina es de UNA empresa.
function organizacionDe(req) {
  const pedida = Number(req.query.organization_id || req.body?.organization_id);
  const s = tenant.scope(req.user);
  if (!s.ok) return { ok: false, ...s };
  if (pedida) {
    // Solo quien ve varias empresas puede preguntar por otra. Si no, pedir el
    // id de otra empresa responde lo de la propia en lugar de un error: decir
    // «no puede ver esa» ya confirma que existe.
    if (s.crossOrg || Number(pedida) === Number(s.organizationId)) {
      return { ok: true, organizationId: pedida };
    }
  }
  return { ok: true, organizationId: s.organizationId ?? null };
}

// ─── Las tarifas legales ─────────────────────────────────────────────────────
//
// Se devuelven con su FUENTE y su vigencia, no solo con el número. Un
// porcentaje sin fuente es un dato que nadie puede verificar y que nadie se
// atreve a corregir.
router.get("/rates", requirePerm(M, "VER"), guard((req, res) => {
  const pais = String(req.query.country || "").toUpperCase();
  const dia = req.query.day || null;
  if (pais) {
    const t = pr.tarifas(pais, dia);
    return res.json({ ok: true, country: pais, day: dia,
      rates: [...t.values()].sort((a, b) => a.code.localeCompare(b.code)) });
  }
  // Sin país: las tres que el sistema cubre, para que la pantalla no tenga que
  // saber cuáles son.
  const paises = db.prepare(
    "SELECT DISTINCT country_code FROM pr_legal_rates ORDER BY country_code").all();
  return res.json({ ok: true,
    countries: paises.map(p => ({
      country: p.country_code,
      rates: [...pr.tarifas(p.country_code, dia).values()]
        .sort((a, b) => a.code.localeCompare(b.code)),
    })) });
}));

// Corregir o agregar una tarifa. Exige APROBAR y no EDITAR: cambiar el
// porcentaje de parafiscales mueve el costo de toda la nómina.
router.post("/rates", requirePerm(M, "APROBAR"), guard((req, res) => {
  const b = req.body || {};
  const faltan = ["country_code", "code", "label", "kind", "value", "valid_from", "source"]
    .filter(k => !String(b[k] ?? "").trim());
  if (faltan.length) {
    return res.status(400).json({ ok: false, error: "FALTAN_CAMPOS", faltan,
      detail: "Una tarifa legal necesita su país, su código, su valor, desde cuándo " +
              "rige y SU FUENTE. La fuente no es decoración: es lo que permite que " +
              "alguien la verifique en dos años." });
  }
  if (!["PORCENTAJE", "VALOR", "NUMERO"].includes(b.kind)) {
    return res.status(400).json({ ok: false, error: "TIPO_INVALIDO",
      validos: ["PORCENTAJE", "VALOR", "NUMERO"] });
  }
  if (!Number.isFinite(Number(b.value))) {
    return res.status(400).json({ ok: false, error: "VALOR_ILEGIBLE", value: b.value });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.valid_from))) {
    return res.status(400).json({ ok: false, error: "FECHA_INVALIDA",
      detail: `La vigencia debe ser AAAA-MM-DD, llegó "${b.valid_from}".` });
  }

  // La tarifa anterior del mismo código se CIERRA el día antes en lugar de
  // borrarse: una nómina liquidada con la tarifa vieja tiene que seguir
  // dando lo mismo cuando alguien la recalcule.
  const pais = String(b.country_code).toUpperCase();
  const antes = new Date(Date.parse(`${b.valid_from}T12:00:00Z`) - 86400000)
    .toISOString().slice(0, 10);
  const r = db.transaction(() => {
    db.prepare(`UPDATE pr_legal_rates SET valid_until = ?
      WHERE country_code = ? AND code = ? AND valid_until IS NULL
        AND substr(valid_from, 1, 10) < ?`).run(antes, pais, b.code, b.valid_from);
    return db.prepare(`INSERT INTO pr_legal_rates
      (country_code, code, label, kind, value, currency, basis, paid_by, annual_cap,
       valid_from, source, source_url, notes, seeded, set_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,?)`).run(pais, b.code, b.label, b.kind,
      String(b.value), b.currency ?? null, b.basis ?? null,
      b.paid_by || "EMPLEADOR", b.annual_cap ?? null, b.valid_from, b.source,
      b.source_url ?? null, b.notes ?? null, req.user.id).lastInsertRowid;
  })();
  audit(req, "PAYROLL_RATE_SET", "pr_legal_rates", r,
        { country: pais, code: b.code, value: b.value, from: b.valid_from });
  return res.json({ ok: true, id: Number(r), country: pais, code: b.code,
    detail: `Tarifa cargada desde ${b.valid_from}. La anterior quedó cerrada el ` +
            `${antes}: lo liquidado con ella sigue dando lo mismo.` });
}));

// ─── El costo de cada cargo ──────────────────────────────────────────────────
router.get("/positions", requirePerm(M, "VER"), guard((req, res) => {
  const o = organizacionDe(req);
  if (!o.ok) return res.status(403).json(o);
  const dia = req.query.day || null;

  const cargos = db.prepare(`SELECT id, code, name, area, default_role
    FROM positions WHERE active = 1 ORDER BY area, name`).all();

  return res.json({ ok: true, organization_id: o.organizationId, day: dia,
    positions: cargos.map(c => {
      const sal = pr.salarioDeCargo({ organizationId: o.organizationId,
                                      positionId: c.id, dia });
      const costo = pr.costoMensualDeCargo({ organizationId: o.organizationId,
                                             positionId: c.id, dia });
      return { ...c,
        salary: sal ? { monthly_minor: sal.monthly_minor, currency: sal.currency,
                        risk_class: sal.risk_class,
                        // GOS-105 · La justificación viaja a la pantalla:
                        // guardarla y no mostrarla la volvería un trámite.
                        risk_justification: sal.risk_justification,
                        valid_from: sal.valid_from,
                        nonsalary_minor: sal.nonsalary_minor } : null,
        cost: costo.ok ? costo : { ok: false, error: costo.error, detail: costo.detail } };
    }) });
}));

router.post("/positions/:id/salary", requirePerm(M, "APROBAR"), guard((req, res) => {
  const o = organizacionDe(req);
  if (!o.ok) return res.status(403).json(o);
  const r = pr.fijarSalario({ ...req.body, organizationId: o.organizationId,
                              positionId: Number(req.params.id), userId: req.user?.id });
  if (r.ok) audit(req, "PAYROLL_SALARY_SET", "pr_position_salaries", req.params.id,
                  { monthly_minor: req.body?.monthlyMinor, currency: r.currency,
                    from: r.valid_from });
  send(res, r);
}));

// ─── El costo de la empresa ──────────────────────────────────────────────────
router.get("/company-cost", requirePerm(M, "VER"), guard((req, res) => {
  const o = organizacionDe(req);
  if (!o.ok) return res.status(403).json(o);
  send(res, pr.costoDeLaEmpresa({ organizationId: o.organizationId,
                                  dia: req.query.day || null }));
}));

// ─── El costo por operación ──────────────────────────────────────────────────
router.get("/operation-cost", requirePerm(M, "VER"), guard((req, res) => {
  send(res, pr.costoDeOperacion({ operationId: Number(req.query.operation_id),
                                  period: req.query.period,
                                  userId: req.user?.id }));
}));

// Lo que NO quedó asignado a ninguna operación. Es la contraparte honesta del
// costo por operación: sin esto, un total por operaciones parece la nómina
// entera.
router.get("/unassigned", requirePerm(M, "VER"), guard((req, res) => {
  const o = organizacionDe(req);
  if (!o.ok) return res.status(403).json(o);
  send(res, pr.costoSinAsignar({ organizationId: o.organizationId,
                                 period: req.query.period }));
}));

router.post("/dedications", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = pr.registrarDedicacion({ ...req.body,
    operationId: Number(req.body?.operation_id ?? req.body?.operationId),
    positionId: Number(req.body?.position_id ?? req.body?.positionId),
    userId: req.user?.id });
  if (r.ok) audit(req, "PAYROLL_DEDICATION", "pr_operation_dedications", r.operation_id,
                  { period: r.period, hours: r.hours });
  send(res, r);
}));

// ─── Los ajustes de nómina de la empresa ─────────────────────────────────────
//
// Van acá y no en el módulo de empresas porque son decisiones de nómina: la
// exoneración del 114-1 y el régimen tributario brasileño. Cada uno mueve el
// costo más de diez puntos, así que exigen APROBAR.
router.get("/settings", requirePerm(M, "VER"), guard((req, res) => {
  const o = organizacionDe(req);
  if (!o.ok) return res.status(403).json(o);
  const org = db.prepare(`SELECT id, code, legal_name, country, base_currency,
      payroll_exonerated, payroll_tax_regime, payroll_rat_pct
    FROM organizations WHERE id = ?`).get(o.organizationId);
  return res.json({ ok: true, settings: org, regimenes: pr.REGIMENES_BR,
    clases_arl: pr.CLASES_ARL });
}));

router.post("/settings", requirePerm(M, "APROBAR"), guard((req, res) => {
  const o = organizacionDe(req);
  if (!o.ok) return res.status(403).json(o);
  const b = req.body || {};
  if (b.payroll_tax_regime && !pr.REGIMENES_BR.includes(b.payroll_tax_regime)) {
    return res.status(400).json({ ok: false, error: "REGIMEN_INVALIDO",
      validos: pr.REGIMENES_BR });
  }
  db.prepare(`UPDATE organizations SET
      payroll_exonerated = COALESCE(?, payroll_exonerated),
      payroll_tax_regime = COALESCE(?, payroll_tax_regime),
      payroll_rat_pct    = COALESCE(?, payroll_rat_pct),
      updated_at = datetime('now')
    WHERE id = ?`).run(
    b.payroll_exonerated === undefined ? null : (b.payroll_exonerated ? 1 : 0),
    b.payroll_tax_regime ?? null, b.payroll_rat_pct ?? null, o.organizationId);
  audit(req, "PAYROLL_SETTINGS", "organizations", o.organizationId, b);
  return res.json({ ok: true, organization_id: o.organizationId });
}));

module.exports = router;
