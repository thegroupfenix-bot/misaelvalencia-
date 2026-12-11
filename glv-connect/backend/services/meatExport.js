"use strict";
// Exportación de carnes: catálogo y verificación de certificación por destino.
//
// La regla que ordena este servicio, en el mismo espíritu que el resto de GOS:
// no advertir, bloquear. Un embarque de cordero a Arabia Saudita sin halal de
// una certificadora que Arabia acepte no se rechaza en Barranquilla: se
// rechaza en Yeda, con el contenedor ya allá. Lo mismo con China: un embarque
// de patas de pollo de una planta sin registro GACC no entra, y el costo del
// retorno no lo paga el destino.
//
// Por eso la verificación ocurre temprano. GACC se comprueba antes de
// cotizar, porque el registro de una planta tarda meses y no se consigue
// mientras el barco espera.
//
// Una decisión que conviene conocer: **que no haya registro de aceptación de
// una certificadora para un destino se trata como rechazo, no como permiso.**
// No saber si Arabia acepta a una certificadora no es lo mismo que que la
// acepte. El sistema dice qué falta cargar en lugar de dejar pasar.

const db = require("../db/database");
const cifras = require("../utils/cifras");
const fecha = require("../utils/fechaLocal");

const SPECIES = ["BOVINO", "BUFALINO", "OVINO", "CAPRINO", "PORCINO", "POLLO"];
const THERMAL = ["CONGELADO", "REFRIGERADO"];

// ─── Catálogo ────────────────────────────────────────────────────────────────

function catalog({ species, presentation, thermal, includeInactive = false } = {}) {
  const where = [];
  const args = [];

  if (species) { where.push("species = ?"); args.push(String(species).toUpperCase()); }
  if (presentation) { where.push("presentation = ?"); args.push(String(presentation).toUpperCase()); }
  if (thermal) {
    where.push("(thermal = ? OR thermal = 'AMBAS')");
    args.push(String(thermal).toUpperCase());
  }
  if (!includeInactive) where.push("active = 1");

  const sql = "SELECT * FROM meat_products" +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    " ORDER BY species, presentation, name_es";

  return db.prepare(sql).all(...args);
}

function product(code) {
  return db.prepare("SELECT * FROM meat_products WHERE code = ?").get(code) || null;
}

// Resumen por especie, para la vista ejecutiva.
function catalogSummary() {
  return db.prepare(`
    SELECT species,
           COUNT(*) AS total,
           SUM(CASE WHEN presentation = 'CORTE' THEN 1 ELSE 0 END) AS cortes,
           SUM(CASE WHEN presentation IN ('ENTERO','CARCASA','MEDIA_CARCASA') THEN 1 ELSE 0 END) AS enteros,
           SUM(CASE WHEN presentation = 'MENUDENCIA' THEN 1 ELSE 0 END) AS menudencias,
           SUM(CASE WHEN hs_verified = 1 THEN 1 ELSE 0 END) AS hs_verificadas
      FROM meat_products WHERE active = 1
     GROUP BY species ORDER BY species`).all();
}

// ─── Requisitos del destino ──────────────────────────────────────────────────

function requirementsFor({ destination, species = null }) {
  if (!destination) {
    return { ok: false, error: "DESTINO_REQUERIDO",
             detail: "La certificación depende del destino: sin país no hay requisito que evaluar." };
  }
  const dest = String(destination).toUpperCase();

  const rows = db.prepare(`
    SELECT r.*, s.name AS scheme_name, s.kind, s.binds_at, s.authority
      FROM destination_cert_requirements r
      JOIN export_cert_schemes s ON s.scheme_code = r.scheme_code
     WHERE r.destination_country = ?
       AND (r.species = '*' OR r.species = ?)
     ORDER BY s.binds_at, r.scheme_code`).all(dest, species ? String(species).toUpperCase() : "*");

  return {
    ok: true,
    destination: dest,
    species: species || null,
    requirements: rows,
    // Sin requisitos cargados no se concluye que el destino no exige nada: se
    // concluye que no se ha cargado. La diferencia importa.
    loaded: rows.length > 0,
    warning: rows.length === 0
      ? `No hay requisitos de certificación cargados para ${dest}. ` +
        "No significa que el destino no exija: significa que falta cargarlo."
      : null,
  };
}

function acceptedBodies({ scheme, destination }) {
  return db.prepare(`
    SELECT a.*, b.name AS body_name, b.country AS body_country
      FROM cert_body_acceptance a
      LEFT JOIN cert_bodies b
             ON b.scheme_code = a.scheme_code AND b.body_code = a.body_code
     WHERE a.scheme_code = ? AND a.destination_country = ? AND a.accepted = 1
     ORDER BY b.name`).all(String(scheme).toUpperCase(), String(destination).toUpperCase());
}

// ─── Registro de plantas ─────────────────────────────────────────────────────

function registerPlant({ plantCode, plantName, country, scheme, destination = null,
                         registrationNumber, species = [], status = "VIGENTE",
                         validFrom = null, validUntil = null, notes = null }) {
  if (!plantCode) return { ok: false, error: "PLANTA_REQUERIDA" };
  if (!scheme) return { ok: false, error: "ESQUEMA_REQUERIDO" };

  const sch = db.prepare("SELECT * FROM export_cert_schemes WHERE scheme_code = ?")
                .get(String(scheme).toUpperCase());
  if (!sch) return { ok: false, error: "ESQUEMA_DESCONOCIDO", scheme };

  const info = db.prepare(`
    INSERT INTO plant_registrations
      (plant_code, plant_name, country, scheme_code, destination_country,
       registration_number, species_json, status, valid_from, valid_until, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(plant_code, scheme_code, destination_country) DO UPDATE SET
      plant_name = excluded.plant_name,
      registration_number = excluded.registration_number,
      species_json = excluded.species_json,
      status = excluded.status,
      valid_from = excluded.valid_from,
      valid_until = excluded.valid_until,
      notes = excluded.notes`)
    .run(plantCode, plantName || null, country || null, sch.scheme_code,
         destination ? String(destination).toUpperCase() : "*",
         registrationNumber || null,
         JSON.stringify((species || []).map(s => String(s).toUpperCase())),
         status, validFrom, validUntil, notes);

  return { ok: true, changes: info.changes };
}

// Estado del registro de una planta para un destino y una especie.
function plantStatus({ plantCode, scheme, destination = null, species = null, asOf = null }) {
  const today = asOf || fecha.hoy();
  const sc = String(scheme).toUpperCase();
  const dest = destination ? String(destination).toUpperCase() : null;

  // Un registro específico para el destino manda sobre uno general.
  // Un registro para el destino concreto manda sobre uno general ('*').
  const row = db.prepare(`
    SELECT * FROM plant_registrations
     WHERE plant_code = ? AND scheme_code = ?
       AND (destination_country = ? OR destination_country = '*')
     ORDER BY CASE WHEN destination_country = '*' THEN 1 ELSE 0 END
     LIMIT 1`).get(plantCode, sc, dest || "*");

  if (!row) {
    return { ok: false, error: "PLANTA_SIN_REGISTRO",
             detail: `La planta ${plantCode} no tiene registro ${sc} cargado.` };
  }
  if (row.status !== "VIGENTE") {
    return { ok: false, error: "REGISTRO_NO_VIGENTE", status: row.status, registration: row,
             detail: `El registro ${sc} de la planta ${plantCode} está en estado ${row.status}.` };
  }
  if (row.valid_until && row.valid_until < today) {
    return { ok: false, error: "REGISTRO_VENCIDO", registration: row,
             detail: `El registro ${sc} de la planta ${plantCode} venció el ${row.valid_until}.` };
  }
  if (row.valid_from && row.valid_from > today) {
    return { ok: false, error: "REGISTRO_NO_INICIADO", registration: row,
             detail: `El registro ${sc} de la planta ${plantCode} rige desde el ${row.valid_from}.` };
  }

  if (species) {
    let authorized = [];
    try { authorized = JSON.parse(row.species_json || "[]"); } catch { authorized = []; }
    const want = String(species).toUpperCase();
    if (authorized.length && !authorized.includes(want)) {
      return { ok: false, error: "ESPECIE_NO_AUTORIZADA", registration: row,
               authorized,
               detail: `El registro ${sc} de la planta ${plantCode} no cubre ${want}. ` +
                       `Autorizadas: ${authorized.join(", ")}.` };
    }
  }

  return { ok: true, registration: row };
}

// ─── Certificados de lote ────────────────────────────────────────────────────

function recordCertificate({ lotCode, scheme, bodyCode = null, certificateNumber = null,
                             issuedAt = null, validUntil = null, plantCode = null,
                             species = null, productCode = null, quantityKg = null,
                             marblingScale = null, marblingGrade = null,
                             operationId = null, operationCode = null, userId = null }) {
  if (!lotCode) return { ok: false, error: "LOTE_REQUERIDO" };

  const sch = db.prepare("SELECT * FROM export_cert_schemes WHERE scheme_code = ?")
                .get(String(scheme).toUpperCase());
  if (!sch) return { ok: false, error: "ESQUEMA_DESCONOCIDO", scheme };

  // Halal y kosher no conviven en el mismo lote: son dos ritos de sacrificio
  // excluyentes. Se impide al registrar, no al embarcar, porque a esa altura
  // el lote ya existe y alguien tendría que explicar cuál de los dos miente.
  if (sch.scheme_code === "HALAL" || sch.scheme_code === "KOSHER") {
    const other = sch.scheme_code === "HALAL" ? "KOSHER" : "HALAL";
    const clash = db.prepare(`
      SELECT * FROM lot_certificates
       WHERE lot_code = ? AND scheme_code = ? AND status = 'VIGENTE'`).get(lotCode, other);
    if (clash) {
      return { ok: false, error: "HALAL_KOSHER_EXCLUYENTES",
               existing: clash,
               detail: `El lote ${lotCode} ya tiene certificado ${other}. ` +
                       "Un mismo lote no puede ser halal y kosher: son ritos de sacrificio distintos." };
    }
  }

  // ─── GOS-249 · LOS KILOS DEL CERTIFICADO DEL LOTE ─────────────────────────
  //
  // Es la cantidad que declara un certificado halal, kósher o GACC, y ese
  // papel viaja con el embarque: la autoridad del país de destino compara lo
  // que dice el certificado con lo que llega. Un certificado por 1,5 kg de
  // carne cuando llegan 1.500 es una discrepancia documental en el puerto de
  // destino, que es donde cuesta más caro descubrirla.
  const numCert = cifras.leerCifra(quantityKg, "quantity_kg", { permitirCero: true });
  if (!numCert.ok) return { ok: false, ...numCert };

  const info = db.prepare(`
    INSERT INTO lot_certificates
      (operation_id, operation_code, lot_code, scheme_code, body_code, certificate_number,
       issued_at, valid_until, plant_code, species, product_code, quantity_kg,
       marbling_scale, marbling_grade, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(operationId, operationCode, lotCode, sch.scheme_code, bodyCode, certificateNumber,
         issuedAt, validUntil, plantCode, species ? String(species).toUpperCase() : null,
         productCode, numCert.value, marblingScale, marblingGrade, userId);

  return { ok: true, id: info.lastInsertRowid };
}

function certificatesFor(lotCode) {
  return db.prepare(`
    SELECT c.*, s.name AS scheme_name, s.kind
      FROM lot_certificates c
      JOIN export_cert_schemes s ON s.scheme_code = c.scheme_code
     WHERE c.lot_code = ? AND c.status = 'VIGENTE'
     ORDER BY c.scheme_code`).all(lotCode);
}

// ─── La verificación que bloquea ─────────────────────────────────────────────
//
// Devuelve `ok: false` con la lista de bloqueos cuando el embarque no puede
// salir, y advertencias cuando puede salir pero hay algo que mirar.

function evaluateShipment({ destination, species, productCode = null,
                            thermal = "CONGELADO", plantCode = null, lotCode = null,
                            transitDays = null, marbling = null, asOf = null }) {
  const blocking = [];
  const warnings = [];
  const today = asOf || fecha.hoy();

  if (!destination) {
    return { ok: false, error: "DESTINO_REQUERIDO",
             detail: "Sin país de destino no hay certificación que verificar." };
  }
  const dest = String(destination).toUpperCase();
  const sp = species ? String(species).toUpperCase() : null;
  const th = String(thermal).toUpperCase();

  if (sp && !SPECIES.includes(sp)) {
    return { ok: false, error: "ESPECIE_DESCONOCIDA", species: sp, valid: SPECIES };
  }
  if (!THERMAL.includes(th)) {
    return { ok: false, error: "ESTADO_TERMICO_INVALIDO", thermal: th, valid: THERMAL };
  }

  // ── El producto ──
  let prod = null;
  if (productCode) {
    prod = product(productCode);
    if (!prod) {
      return { ok: false, error: "PRODUCTO_DESCONOCIDO", productCode };
    }
    if (!prod.active) {
      blocking.push({ code: "PRODUCTO_INACTIVO",
        detail: `${prod.name_es} está marcado como fuera del alcance comercial.` });
    }
    if (prod.thermal !== "AMBAS" && prod.thermal !== th) {
      blocking.push({ code: "ESTADO_TERMICO_NO_PREVISTO",
        detail: `${prod.name_es} se maneja como ${prod.thermal}, no como ${th}.` });
    }
    if (!prod.hs_verified) {
      warnings.push({ code: "SUBPARTIDA_SIN_VERIFICAR",
        detail: `La subpartida de ${prod.name_es} (${th === "CONGELADO" ? prod.hs_frozen : prod.hs_chilled}) ` +
                "proviene del Sistema Armonizado y no se ha confrontado con el arancel vigente. " +
                "Sirve para cotizar, no para declarar." });
    }

    // Wagyu sin grado de marmoleo declarado.
    //
    // En el wagyu el grado es el precio: el mismo corte con dos grados de
    // diferencia vale un múltiplo. Embarcar wagyu sin declarar el grado deja
    // al comprador definiéndolo en destino, que es exactamente donde no
    // conviene discutirlo. Se bloquea en lugar de advertir.
    if (prod.breed_line === "WAGYU") {
      const grade = marbling == null ? null : Number(marbling);
      if (grade == null || !Number.isFinite(grade)) {
        blocking.push({ code: "MARMOLEO_SIN_DECLARAR",
          detail: `${prod.name_es} es wagyu y no se declaró el grado de marmoleo ` +
                  `(escala ${prod.marbling_scale}). En el wagyu el grado es el precio.` });
      } else if (prod.marbling_min != null && grade < prod.marbling_min) {
        blocking.push({ code: "MARMOLEO_INSUFICIENTE",
          detail: `${prod.name_es} garantiza ${prod.marbling_scale} ${prod.marbling_min} ` +
                  `como mínimo y el lote declara ${grade}. No se puede vender como esta línea.` });
      }
    } else if (marbling != null) {
      warnings.push({ code: "MARMOLEO_EN_LINEA_COMERCIAL",
        detail: `Se declaró marmoleo para ${prod.name_es}, que es línea comercial, ` +
                "no wagyu. El dato se ignora en el precio." });
    }

    // Refrigerado con tránsito más largo que la vida útil: el contenedor
    // llega con producto vencido y el destino lo rechaza.
    const vu = prod.shelf_life_chilled_days;
    if (th === "REFRIGERADO" && transitDays != null && vu != null && Number(transitDays) > vu) {
      blocking.push({ code: "TRANSITO_EXCEDE_VIDA_UTIL",
        detail: `${Number(transitDays)} días de tránsito superan la vida útil en refrigerado ` +
                `de ${prod.name_es} (${vu} días). Con ese tránsito va congelado.` });
    }
  }

  // ── Los requisitos del destino ──
  const req = requirementsFor({ destination: dest, species: sp });
  if (req.warning) warnings.push({ code: "REQUISITOS_SIN_CARGAR", detail: req.warning });

  const certs = lotCode ? certificatesFor(lotCode) : [];
  const byScheme = new Map(certs.map(c => [c.scheme_code, c]));

  for (const r of req.requirements) {
    if (!r.mandatory) continue;

    // Registro de planta: se verifica contra el registro, no contra el lote.
    if (r.kind === "REGISTRO_PLANTA") {
      if (!plantCode) {
        blocking.push({ code: "PLANTA_REQUERIDA", scheme: r.scheme_code,
          detail: `${dest} exige registro ${r.scheme_code} de la planta. Falta indicar la planta.` });
        continue;
      }
      const st = plantStatus({ plantCode, scheme: r.scheme_code, destination: dest,
                               species: sp, asOf: today });
      if (!st.ok) {
        blocking.push({ code: st.error, scheme: r.scheme_code, detail: st.detail });
      }
      continue;
    }

    // Certificación por lote: halal, kosher.
    if (r.binds_at === "LOTE") {
      if (!lotCode) {
        blocking.push({ code: "LOTE_REQUERIDO", scheme: r.scheme_code,
          detail: `${dest} exige ${r.scheme_code} por lote. Falta indicar el lote.` });
        continue;
      }
      const c = byScheme.get(r.scheme_code);
      if (!c) {
        blocking.push({ code: "CERTIFICADO_FALTANTE", scheme: r.scheme_code,
          detail: `El lote ${lotCode} no tiene certificado ${r.scheme_code}, que ${dest} exige.` });
        continue;
      }
      if (c.valid_until && c.valid_until < today) {
        blocking.push({ code: "CERTIFICADO_VENCIDO", scheme: r.scheme_code,
          detail: `El certificado ${r.scheme_code} del lote ${lotCode} venció el ${c.valid_until}.` });
        continue;
      }
      if (!c.body_code) {
        blocking.push({ code: "CERTIFICADORA_SIN_INDICAR", scheme: r.scheme_code,
          detail: `El certificado ${r.scheme_code} del lote ${lotCode} no dice qué entidad lo emitió, ` +
                  `y ${dest} solo acepta algunas.` });
        continue;
      }

      // Aquí está la regla que más embarques salva: no basta un halal, hace
      // falta un halal que el destino acepte.
      const acc = db.prepare(`
        SELECT * FROM cert_body_acceptance
         WHERE scheme_code = ? AND body_code = ? AND destination_country = ?`)
        .get(r.scheme_code, c.body_code, dest);

      if (!acc) {
        blocking.push({ code: "ACEPTACION_NO_CARGADA", scheme: r.scheme_code,
          body: c.body_code,
          detail: `No hay constancia de que ${dest} acepte a ${c.body_code} para ${r.scheme_code}. ` +
                  "No saberlo no es lo mismo que que la acepte: cargar la carta de aceptación " +
                  "antes de embarcar." });
      } else if (!acc.accepted) {
        blocking.push({ code: "CERTIFICADORA_NO_ACEPTADA", scheme: r.scheme_code,
          body: c.body_code,
          detail: `${dest} no acepta a ${c.body_code} para ${r.scheme_code}.` });
      } else if (acc.valid_until && acc.valid_until < today) {
        blocking.push({ code: "ACEPTACION_VENCIDA", scheme: r.scheme_code,
          body: c.body_code,
          detail: `La aceptación de ${c.body_code} en ${dest} venció el ${acc.valid_until}.` });
      } else if (!acc.verified) {
        warnings.push({ code: "ACEPTACION_SIN_VERIFICAR", scheme: r.scheme_code,
          body: c.body_code,
          detail: `La aceptación de ${c.body_code} en ${dest} está cargada pero no verificada ` +
                  "contra la carta de la autoridad." });
      }
      continue;
    }

    // Certificado sanitario del embarque.
    if (r.binds_at === "EMBARQUE") {
      const c = byScheme.get(r.scheme_code);
      if (!c) {
        blocking.push({ code: "CERTIFICADO_FALTANTE", scheme: r.scheme_code,
          detail: `Falta el ${r.scheme_name.toLowerCase()} que ${dest} exige.` });
      } else if (c.valid_until && c.valid_until < today) {
        blocking.push({ code: "CERTIFICADO_VENCIDO", scheme: r.scheme_code,
          detail: `El ${r.scheme_name.toLowerCase()} venció el ${c.valid_until}.` });
      }
    }
  }

  // Halal y kosher sobre el mismo lote, por si entraron por otra vía.
  if (byScheme.has("HALAL") && byScheme.has("KOSHER")) {
    blocking.push({ code: "HALAL_KOSHER_EXCLUYENTES",
      detail: `El lote ${lotCode} tiene certificado halal y kosher a la vez. ` +
              "Son ritos de sacrificio excluyentes: uno de los dos no corresponde." });
  }

  return {
    ok: blocking.length === 0,
    destination: dest,
    species: sp,
    thermal: th,
    product: prod ? { code: prod.code, name: prod.name_es } : null,
    lot_code: lotCode || null,
    plant_code: plantCode || null,
    requirements: req.requirements.map(r => ({
      scheme: r.scheme_code, name: r.scheme_name, kind: r.kind,
      binds_at: r.binds_at, mandatory: !!r.mandatory, verified: !!r.verified })),
    blocking,
    warnings,
  };
}

// ─── Segregación de funciones, exigida al ejecutar ──────────────────────────
//
// El riesgo SOD_CERTIFICA_Y_LIBERA estaba registrado en el catálogo y el motor
// lo detectaba, pero eso es detección y aviso al CONCEDER funciones, no
// impedimento al EJECUTAR. Nada bloqueaba que la misma persona cargara el
// certificado y liberara el embarque.
//
// La distinción importa y se había presentado como más fuerte de lo que era:
// un control detectivo encuentra el problema después, uno preventivo lo
// impide. Para un certificado halal el momento de impedirlo es antes de
// embarcar, no en el informe del mes siguiente.
//
// El control es sobre la PERSONA y el LOTE concretos, no sobre las funciones
// que tenga: aunque alguien tenga las dos funciones por una razón legítima
// —una empresa pequeña, un turno de noche— no puede verificar su propio
// trabajo sobre el mismo lote.
function selfReleaseCheck({ lotCode, userId, userRole }) {
  if (!lotCode || userId == null) return { ok: true };

  const propios = db.prepare(`
    SELECT scheme_code, certificate_number FROM lot_certificates
     WHERE lot_code = ? AND created_by = ? AND status = 'VIGENTE'`)
    .all(lotCode, userId);

  if (!propios.length) return { ok: true };

  // El super usuario concentra todo por definición del rol. Se le permite,
  // pero queda señalado para que la auditoría lo vea: un permiso que no deja
  // rastro es indistinguible de un control que no existe.
  if (userRole === "SUPER_ADMIN") {
    return { ok: true, override: "SUPER_ADMIN",
             schemes: propios.map(c => c.scheme_code) };
  }

  return { ok: false, error: "CERTIFICA_Y_LIBERA",
           schemes: propios.map(c => c.scheme_code),
           detail: `Quien carga el certificado no lo libera. Usted registró ` +
                   `${propios.map(c => c.scheme_code).join(", ")} del lote ${lotCode}, ` +
                   `así que la liberación necesita otra persona.` };
}

// Vista previa para la etapa de cotización: qué haría falta para poder
// cotizar este destino, sin lote todavía.
function quotePrecheck({ destination, species, plantCode = null,
                         productCode = null, marbling = null }) {
  const r = evaluateShipment({ destination, species, plantCode, productCode, marbling,
                               lotCode: null });
  if (r.error) return r;

  // En la cotización todavía no hay lote, así que lo que falta por lote no es
  // un bloqueo: es una lista de lo que habrá que conseguir. Lo que sí bloquea
  // a esta altura es el registro de la planta, que tarda meses.
  const porLote = r.blocking.filter(b =>
    b.code === "LOTE_REQUERIDO" || b.code === "CERTIFICADO_FALTANTE");
  const dePlanta = r.blocking.filter(b => !porLote.includes(b));

  return {
    ok: dePlanta.length === 0,
    destination: r.destination,
    species: r.species,
    requirements: r.requirements,
    blocking: dePlanta,
    pending_at_lot: porLote.map(b => ({ scheme: b.scheme, detail: b.detail })),
    warnings: r.warnings,
  };
}

module.exports = {
  SPECIES, THERMAL,
  catalog, product, catalogSummary,
  requirementsFor, acceptedBodies,
  registerPlant, plantStatus,
  recordCertificate, certificatesFor,
  evaluateShipment, quotePrecheck, selfReleaseCheck,
};
