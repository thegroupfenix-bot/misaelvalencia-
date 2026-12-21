"use strict";
// Qué reportes le corresponden a cada cliente.
//
// Un reporte aplica si su catálogo incluye el tipo de carga y el tipo de
// operación del cliente. '*' significa "cualquiera".
//
// Sobre eso, el perfil del cliente puede habilitar o deshabilitar reportes
// uno por uno: lo aplicable es el punto de partida, no la última palabra.

const db = require("../db/database");
// GOS-71 · El alcance por empresa de `client_operations`.
const tenant = require("./tenantScope");
const consecutivo = require("./consecutivo");

// ─── GOS-525 · LAS CARGAS QUE EL PORTAL TIENE QUE SABER MANEJAR ──────────────
//
// El dueño las nombró una por una: «este portal manejará operaciones de armado,
// de exportación, ANIMALES VIVOS, CONTENEDORES REFRIGERADOS Y SECOS».
//
// Faltaban dos, y no son un matiz: a un cliente de animales en pie no se le
// reporta merma —se le reporta MORTALIDAD, y el comprador paga lo que llega
// vivo—; a uno de refrigerado no se le reporta estadía sino CADENA DE FRÍO, y
// una ruptura de frío es la pérdida completa del contenedor, no una diferencia
// de peso.
//
// `CONTENEDOR` era y sigue siendo el seco: no se renombra, porque hay perfiles
// y operaciones ya escritos con ese valor y cambiarlo los dejaría huérfanos.
const CARGO_TYPES     = ["CARGA_SUELTA", "CONTENEDOR", "CONTENEDOR_REFRIGERADO",
                         "BARCO_COMPLETO", "ANIMALES_VIVOS"];
const OPERATION_TYPES = ["VENTA", "EXPORTACION", "IMPORTACION", "ARMADOR"];

const CARGO_LABEL = {
  CARGA_SUELTA:           "Carga suelta",
  CONTENEDOR:             "Contenedores secos",
  CONTENEDOR_REFRIGERADO: "Contenedores refrigerados",
  BARCO_COMPLETO:         "Barco completo",
  ANIMALES_VIVOS:         "Animales vivos",
};
const OPERATION_LABEL = {
  VENTA:       "Venta",
  EXPORTACION: "Exportación",
  IMPORTACION: "Importación",
  ARMADOR:     "Armador — descargue",
};

function matches(spec, value) {
  if (!spec || spec === "*") return true;
  return spec.split(",").map(s => s.trim()).includes(value);
}

// Reportes del catálogo que aplican a esta combinación.
function applicableReports(cargoType, operationType) {
  return db.prepare("SELECT * FROM report_catalog WHERE active = 1 ORDER BY sort_order, name")
    .all()
    .filter(r => matches(r.cargo_types, cargoType) && matches(r.operation_types, operationType));
}

// Reportes efectivos de un cliente: lo aplicable, ajustado por su perfil.
function clientReports(profileId) {
  const p = db.prepare("SELECT * FROM client_op_profiles WHERE id = ?").get(profileId);
  if (!p) return null;

  const overrides = new Map(
    db.prepare("SELECT report_code, enabled FROM client_enabled_reports WHERE profile_id = ?")
      .all(profileId).map(r => [r.report_code, r.enabled]));

  const applicable = applicableReports(p.cargo_type, p.operation_type);

  return {
    profile: p,
    reports: applicable.map(r => ({
      ...r,
      enabled: overrides.has(r.code) ? !!overrides.get(r.code) : true,
      overridden: overrides.has(r.code),
    })),
    // Un reporte habilitado a mano que no aplica a este tipo de cliente se
    // reporta aparte: suele ser un error de configuración.
    unexpected: [...overrides.entries()]
      .filter(([code, on]) => on && !applicable.some(r => r.code === code))
      .map(([code]) => code),
  };
}

function setClientReports(profileId, { enable = [], disable = [], userId }) {
  const p = db.prepare("SELECT id FROM client_op_profiles WHERE id = ?").get(profileId);
  if (!p) return { ok: false, error: "PROFILE_NOT_FOUND" };

  const known = new Set(db.prepare("SELECT code FROM report_catalog").all().map(r => r.code));
  const bad = [...enable, ...disable].filter(c => !known.has(c));
  if (bad.length) return { ok: false, error: "UNKNOWN_REPORTS", reports: bad };

  const both = enable.filter(c => disable.includes(c));
  if (both.length) return { ok: false, error: "REPORT_IN_BOTH_LISTS", reports: both };

  db.transaction(() => {
    db.prepare("DELETE FROM client_enabled_reports WHERE profile_id = ?").run(profileId);
    const ins = db.prepare(`INSERT OR IGNORE INTO client_enabled_reports
      (profile_id, report_code, enabled, enabled_by) VALUES (?,?,?,?)`);
    enable.forEach(c  => ins.run(profileId, c, 1, userId ?? null));
    disable.forEach(c => ins.run(profileId, c, 0, userId ?? null));
  })();
  return { ok: true };
}

// Documentos que el cliente puede ver de una operación.
function clientVisibleDocuments(operationId) {
  return db.prepare(`SELECT id, doc_type, title, file_ref, media_kind, issued_at, issuer, uploaded_at
                     FROM operation_documents
                     WHERE operation_id = ? AND visible_to_client = 1
                     ORDER BY media_kind, issued_at DESC, id DESC`).all(operationId);
}

// Resumen de pesos de una operación, con la merma calculada por etapa.
// GOS-71 · El resumen acotado por empresa.
//
// `userId` es OPCIONAL y eso es deliberado. Las cuatro rutas que lo llaman ya
// traen la operación acotada —la leyeron con el filtro antes— así que el
// resumen no es la primera barrera. Pero pasarlo cierra el caso de que alguien
// llame a esta función con un id suelto desde otro sitio, que es exactamente
// cómo se abrió este agujero en los otros módulos.
//
// Sin `userId` no acota, en vez de devolver nada: un resumen vacío ante una
// llamada sin usuario convertiría un defecto de llamada en datos
// desaparecidos, que es mucho más difícil de diagnosticar que un 404.
function operationSummary(operationId, userId = null) {
  const a = userId
    ? (() => {
        const f = tenant.filterFor({ id: userId });
        return { sql: f.ok ? (f.sql || "1=1") : "1=1", params: f.ok ? (f.args || []) : [] };
      })()
    : { sql: "1=1", params: [] };
  const op = db.prepare(
    `SELECT * FROM client_operations WHERE id = ? AND ${a.sql}`)
    .get(operationId, ...a.params);
  if (!op) return null;

  const pct = (from, to) =>
    (from && to && from > 0) ? Number(((from - to) / from * 100).toFixed(3)) : null;

  return {
    ...op,
    cargo_label: CARGO_LABEL[op.cargo_type] || op.cargo_type,
    operation_label: OPERATION_LABEL[op.operation_type] || op.operation_type,
    merma_descargue_pct: pct(op.declared_kg, op.received_kg),
    merma_despacho_pct:  pct(op.received_kg, op.delivered_kg),
    merma_total_pct:     pct(op.declared_kg, op.delivered_kg),
    documents: db.prepare(
      "SELECT COUNT(*) c FROM operation_documents WHERE operation_id = ?").get(operationId).c,
    documents_visible: db.prepare(
      "SELECT COUNT(*) c FROM operation_documents WHERE operation_id = ? AND visible_to_client = 1")
      .get(operationId).c,
  };
}

// GOS-64 · El año de la serie sale de `services/consecutivo.js`.
//
// Esta función estaba escrita a mano en once módulos y sacaba el año de
// `new Date().getFullYear()`, que es el reloj del proceso —UTC en producción—.
// El 31 de diciembre despues de las 19:00 de Bogotá eso da el año siguiente, y
// el consecutivo sale en la serie entrante: el primer documento real de enero
// queda 00002 y la serie del año que cierra termina con un hueco.
//
// GOS-52 lo arregló en `animalHealth` y el arreglo llegó a una de once copias.
// El ancho y la serie se conservan tal cual: cambiarlos cambiaría códigos que
// ya están impresos en documentos.
// GOS-126 · `organizationId` opcional: dos empresas del grupo no comparten
// numeración. Lo pasa el llamador, que es quien sabe de quién es la petición.
function nextCode(prefix, table, column, organizationId = null) {
  return consecutivo.porPrefijoYAnio(prefix, table, column, 5, { organizationId });
}

module.exports = {
  CARGO_TYPES, OPERATION_TYPES, CARGO_LABEL, OPERATION_LABEL,
  matches, applicableReports, clientReports, setClientReports,
  clientVisibleDocuments, operationSummary, nextCode,
};
