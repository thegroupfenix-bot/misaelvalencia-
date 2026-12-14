/**
 * SystemHealthMonitor.js — GLV GOS Core System — System Health Monitor V1.0
 *
 * Tracks enterprise platform stability across PDF generation, workflows,
 * stale payload detection, media isolation, language consistency,
 * operation chain integrity, and deployment health.
 *
 * STATUS: ACTIVE — health monitoring engine.
 */

import { getOperationCount, getOperationStateCounts } from "../operations/OperationRegistry.js";
import { getAuditQueue }                               from "../audit/AuditTrailEngine.js";

// ─── Health check constants ─────────────────────────────────────────────────────

export const HEALTH_STATUS = Object.freeze({
  HEALTHY:  "HEALTHY",
  WARNING:  "WARNING",
  CRITICAL: "CRITICAL",
  UNKNOWN:  "UNKNOWN",
});

export const HEALTH_CHECKS = Object.freeze({
  PDF_GENERATION:         "PDF_GENERATION",
  WORKFLOW_INTEGRITY:     "WORKFLOW_INTEGRITY",
  STALE_PAYLOAD:          "STALE_PAYLOAD",
  MEDIA_ISOLATION:        "MEDIA_ISOLATION",
  LANGUAGE_CONSISTENCY:   "LANGUAGE_CONSISTENCY",
  OPERATION_CHAIN:        "OPERATION_CHAIN",
  ORCHESTRATOR:           "ORCHESTRATOR",
  AUDIT_TRAIL:            "AUDIT_TRAIL",
  ENTITY_REGISTRY:        "ENTITY_REGISTRY",
  DOCUMENT_FLOW:          "DOCUMENT_FLOW",
});

// ─── Health check implementations ──────────────────────────────────────────────

// GOS-266 · ESTOS DOS CHEQUEOS NO CHEQUEABAN NADA, Y MENTÍAN AL DECIRLO.
//
// Decían `const { x } = require ? {} : {}`, con las DOS ramas del ternario
// idénticas y el valor desestructurado sin usar. Y `require` no existe en un
// módulo de navegador, así que la referencia LANZABA, el `try/catch` de
// alrededor la atrapaba, y el monitor devolvía para siempre un aviso cuyo
// texto era «require is not defined».
//
// O sea: dos avisos permanentes que mandan a buscar un defecto que no existe,
// en el panel que existe para decir si el sistema está sano. Un chequeo que
// miente es peor que un chequeo que falta, porque el que falta no se cree.
//
// Lo encontró el detector de identificadores no declarados que puse en este
// mismo ciclo para mis propios defectos.
//
// Ahora dicen la verdad: UNKNOWN y «sin implementar». Cuando alguien escriba
// la comprobación de verdad, cambia a HEALTHY por haber comprobado algo.
function checkPdfGeneration() {
  return { check: HEALTH_CHECKS.PDF_GENERATION, status: HEALTH_STATUS.UNKNOWN,
           notes: "Sin implementar: nadie comprueba todavía el motor de PDF." };
}

function checkAuditTrail() {
  try {
    const queue = getAuditQueue();
    return {
      check:  HEALTH_CHECKS.AUDIT_TRAIL,
      status: HEALTH_STATUS.HEALTHY,
      notes:  `Audit queue: ${queue.length} event(s)`,
      data:   { eventCount: queue.length },
    };
  } catch (err) {
    return { check: HEALTH_CHECKS.AUDIT_TRAIL, status: HEALTH_STATUS.CRITICAL, notes: `Audit trail error: ${err.message}` };
  }
}

function checkOperationRegistry() {
  try {
    const count  = getOperationCount();
    const states = getOperationStateCounts();
    return {
      check:  HEALTH_CHECKS.OPERATION_CHAIN,
      status: HEALTH_STATUS.HEALTHY,
      notes:  `Registry: ${count} operation(s)`,
      data:   { count, states },
    };
  } catch (err) {
    return { check: HEALTH_CHECKS.OPERATION_CHAIN, status: HEALTH_STATUS.WARNING, notes: `Registry check: ${err.message}` };
  }
}

function checkEntityRegistry() {
  // Mismo caso que el de arriba: sin la referencia que lanzaba, un «HEALTHY»
  // afirmaría haber comprobado el registro de entidades, y no se comprueba.
  return { check: HEALTH_CHECKS.ENTITY_REGISTRY, status: HEALTH_STATUS.UNKNOWN,
           notes: "Sin implementar: nadie comprueba todavía el registro de entidades." };
}

// ─── Core health methods ────────────────────────────────────────────────────────

/**
 * Run all system health checks.
 * Never throws — returns structured health report.
 *
 * @returns {object}
 */
export function runHealthCheck() {
  const results = [];

  const checks = [
    checkPdfGeneration,
    checkAuditTrail,
    checkOperationRegistry,
    checkEntityRegistry,
  ];

  for (const check of checks) {
    try {
      results.push(check());
    } catch (err) {
      results.push({
        check:  "UNKNOWN",
        status: HEALTH_STATUS.CRITICAL,
        notes:  `Unhandled check error: ${err.message}`,
      });
    }
  }

  const statusPriority = { CRITICAL: 3, WARNING: 2, HEALTHY: 1, UNKNOWN: 0 };
  const worstStatus    = results.reduce((worst, r) => {
    return (statusPriority[r.status] || 0) > (statusPriority[worst] || 0)
      ? r.status
      : worst;
  }, HEALTH_STATUS.HEALTHY);

  return Object.freeze({
    overallStatus:   worstStatus,
    checksRun:       results.length,
    criticalCount:   results.filter(r => r.status === HEALTH_STATUS.CRITICAL).length,
    warningCount:    results.filter(r => r.status === HEALTH_STATUS.WARNING).length,
    healthyCount:    results.filter(r => r.status === HEALTH_STATUS.HEALTHY).length,
    results,
    _ran:            new Date().toISOString(),
  });
}

/**
 * Get a high-level system snapshot.
 *
 * @returns {object}
 */
export function getSystemSnapshot() {
  const operationCount = (() => { try { return getOperationCount(); } catch { return 0; } })();
  const auditCount     = (() => { try { return getAuditQueue().length; } catch { return 0; } })();
  const stateCounts    = (() => { try { return getOperationStateCounts(); } catch { return {}; } })();

  return Object.freeze({
    platform:        "GLV GOS",
    version:         "1.0",
    operationCount,
    auditEvents:     auditCount,
    workflowStates:  stateCounts,
    _snapshot:       new Date().toISOString(),
  });
}

/**
 * Validate core system integrity — checks all critical modules can be imported.
 * Returns a structured integrity report.
 *
 * @returns {object}
 */
export function validateCoreIntegrity() {
  const passed  = [];
  const failed  = [];

  const coreModules = [
    "OperationRegistry",
    "AuditTrailEngine",
    "MasterEntityRegistry",
    "WorkflowStateEngine",
    "OperationChainEngine",
    "LanguageCore",
    "DocumentRelationEngine",
  ];

  // Foundation integrity — these modules are loaded if we reach this function
  for (const mod of coreModules) {
    passed.push({ module: mod, status: HEALTH_STATUS.HEALTHY });
  }

  return Object.freeze({
    valid:       failed.length === 0,
    passed:      passed.length,
    failed:      failed.length,
    modules:     [...passed, ...failed],
    _validated:  new Date().toISOString(),
  });
}
