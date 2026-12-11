"use strict";
// GOS-44 · NÉMESIS — Retenciones practicadas y sus certificados.
//
// La que da a cada uno lo que le corresponde, sin más y sin menos.
//
// LAS TRES COSAS QUE ESTE MÓDULO HACE, EN ORDEN DE LO QUE CUESTA NO TENERLAS
//
//   1. DETECTAR LA RETENCIÓN QUE SE OLVIDÓ. Si GLV es agente retenedor y no
//      retiene, GLV responde por esa plata ante la DIAN —no el vendedor—. Con un
//      monto único de retención, una compra de veinte millones sin retención no
//      se distingue de una compra correcta.
//   2. PRODUCIR EL CERTIFICADO. El vendedor lo usa en su declaración de renta.
//      «Retuve 150.000» no es un certificado: hace falta sobre qué base y a qué
//      tarifa.
//   3. COMPROBAR LA ARITMÉTICA. Base por tarifa tiene que dar el monto. Si el
//      monto llega del formulario sin comprobarse, el certificado dice una cifra
//      que no corresponde a su propia base.
//
// LO QUE NO DECIDE, Y NO ES PRUDENCIA GENÉRICA
//
// Las tarifas. A la fecha el régimen colombiano está EN DISPUTA: el comunicado
// de prensa 070 de la DIAN describe la suspensión provisional del Decreto 572 de
// 2025 y dice que las bases y tarifas anteriores siguen aplicando desde el 8 de
// mayo de 2026 «hasta nuevo aviso», mientras otra fuente afirma que el Consejo
// de Estado revocó esa suspensión. El concepto de compra de ganado está sembrado
// INACTIVO y sin confirmar, así que no entra en ningún cálculo hasta que alguien
// lo revise.

const crypto = require("node:crypto");
const db     = require("../db/database");
const M      = require("./money");
const cifras = require("../utils/cifras");
const fecha  = require("../utils/fechaLocal");

const TIPOS = ["RENTA", "IVA", "ICA", "OTRO"];
const ORIGENES = ["FE_DOCUMENTO", "SOPORTE_COMPRA", "CAJA"];
const ALGO_HUELLA = "v1";

const PREFIJO = { RENTA: "CRF", IVA: "CRI", ICA: "CRA", OTRO: "CRO" };

// ─── La UVT ─────────────────────────────────────────────────────────────────
//
// Las bases mínimas están en UVT porque así las escribe la norma. Se usa la del
// AÑO del documento y, si no existe, la última en firme — nunca una propuesta:
// una base mínima calculada con un proyecto de resolución es una base inventada.
function uvtDe(ano) {
  return db.prepare("SELECT * FROM cj_uvt WHERE year = ?").get(ano) ||
         db.prepare("SELECT * FROM cj_uvt WHERE confirmed = 1 ORDER BY year DESC LIMIT 1")
           .get() || null;
}

const conceptoDe = (code, organizationId, taxKind = "RENTA") => db.prepare(
  `SELECT * FROM rt_concepts
    WHERE code = ? AND tax_kind = ? AND active = 1
      AND (organization_id IS ? OR organization_id IS NULL)
    ORDER BY organization_id IS NULL
    LIMIT 1`).get(code, taxKind, organizationId ?? null);

const conceptos = (organizationId) => db.prepare(
  `SELECT * FROM rt_concepts
    WHERE organization_id IS ? OR organization_id IS NULL
    ORDER BY active DESC, tax_kind, code`).all(organizationId ?? null);

// ─── Registrar una retención ────────────────────────────────────────────────

function registrar({ organizationId, conceptCode, taxKind = "RENTA",
                     subjectName, subjectIdType, subjectId,
                     sourceKind, sourceId, sourceNumber,
                     docDate, currency = "COP", baseAmount, ratePct, amount,
                     userId = null, alcance = {} }) {

  if (!TIPOS.includes(taxKind)) {
    return { ok: false, error: "TIPO_INVALIDO", valid: TIPOS };
  }
  if (!ORIGENES.includes(sourceKind)) {
    return { ok: false, error: "ORIGEN_INVALIDO", valid: ORIGENES,
             detail: "Una retención sale de un documento: una factura, un soporte " +
                     "de compra o un movimiento de caja. Sin origen no se puede " +
                     "comprobar contra qué se retuvo." };
  }
  if (!sourceId) return { ok: false, error: "DOCUMENTO_DE_ORIGEN_REQUERIDO" };

  // SIN IDENTIFICACIÓN NO HAY CERTIFICADO POSIBLE. El certificado va a nombre de
  // alguien y la DIAN lo cruza por documento: registrar una retención sin el
  // número del vendedor es registrar plata que nadie va a poder usar.
  if (!subjectName || !subjectId) {
    return { ok: false, error: "SUJETO_REQUERIDO",
             detail: "Hace falta el nombre Y el documento de quien se le retuvo. " +
                     "Sin identificación no se puede emitir el certificado, y la " +
                     "retención queda siendo plata que el vendedor no puede " +
                     "descontar en su declaración." };
  }

  const hoy = fecha.hoy();
  docDate = docDate || hoy;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(docDate))) {
    return { ok: false, error: "FECHA_INVALIDA",
             detail: `La fecha debe ser AAAA-MM-DD, llegó "${docDate}".` };
  }
  if (fecha.diasEntre(hoy, String(docDate).slice(0, 10)) > 0) {
    return { ok: false, error: "FECHA_FUTURA",
             detail: "Una retención con fecha futura no se practicó todavía." };
  }

  const base = cifras.leerCifra(baseAmount, "base", { requerido: true });
  if (!base.ok) return base;

  // La tarifa sale del concepto si no se manda, y el concepto es la única fuente
  // que alguien revisó. Mandarla en el cuerpo se permite —hay casos con tarifa
  // especial— pero entonces queda registrada la que se usó y no la del concepto.
  const concepto = conceptoDe(conceptCode, organizationId ?? null, taxKind);
  let tarifa = ratePct;
  if (tarifa === undefined || tarifa === null || tarifa === "") {
    if (!concepto) {
      return { ok: false, error: "CONCEPTO_NO_ACTIVO", concept_code: conceptCode,
               detail: `No hay un concepto activo "${conceptCode}" de ${taxKind}, ` +
                       `así que no hay tarifa de dónde sacar. Registre el concepto ` +
                       `con su tarifa confirmada, o mande la tarifa en esta ` +
                       `retención.` };
    }
    if (concepto.rate_pct === null || concepto.rate_pct === undefined) {
      return { ok: false, error: "CONCEPTO_SIN_TARIFA", concept_code: conceptCode };
    }
    tarifa = concepto.rate_pct;
  }
  const tar = cifras.leerCifra(tarifa, "tarifa", { requerido: true });
  if (!tar.ok) return tar;
  if (tar.value > 100) {
    return { ok: false, error: "TARIFA_IMPOSIBLE", rate_pct: tar.value,
             detail: `Una tarifa de ${tar.value} % retendría más de lo que se paga.` };
  }

  // ─── LA ARITMÉTICA SE COMPRUEBA, NO SE CREE ───────────────────────────────
  //
  // El monto se calcula de la base y la tarifa con el motor de dinero. Si además
  // llega uno en el cuerpo, se comparan: un certificado cuya cifra no
  // corresponde a su propia base es un papel que se cae en la primera revisión,
  // y el vendedor ya lo usó en su declaración.
  const calculado = M.toDecimal(M.percent(M.fromDecimal(base.value, currency), tar.value));
  let monto = calculado;

  if (amount !== undefined && amount !== null && amount !== "") {
    const dado = cifras.leerCifra(amount, "monto retenido", { requerido: true });
    if (!dado.ok) return dado;
    // Un peso de diferencia es redondeo; más que eso es otra cifra.
    if (Math.abs(dado.value - calculado) > 1) {
      return { ok: false, error: "MONTO_NO_CORRESPONDE",
               base: base.value, rate_pct: tar.value,
               calculado, recibido: dado.value,
               detail: `El ${tar.value} % de ${base.value} es ${calculado}, y llegó ` +
                       `${dado.value}. Un certificado cuya cifra no corresponde a su ` +
                       `propia base se cae en la primera revisión, y para entonces el ` +
                       `vendedor ya lo usó en su declaración.` };
    }
    monto = dado.value;
  }

  // ─── La base mínima: por debajo NO se retiene ─────────────────────────────
  //
  // Es lo que permite distinguir «no había que retener» de «se olvidó». Sin este
  // dato las dos cosas se ven igual, y una de las dos cuesta plata.
  const ano = Number(String(docDate).slice(0, 4));
  const uvt = uvtDe(ano);
  let avisoBase = null;
  if (concepto?.min_base_uvt && uvt) {
    const minimo = Number(concepto.min_base_uvt) * Number(uvt.value);
    if (base.value < minimo) {
      avisoBase =
        `La base (${base.value}) está por debajo del mínimo de ` +
        `${concepto.min_base_uvt} UVT (${minimo} con la UVT de ${uvt.year}). ` +
        `Por debajo del mínimo normalmente NO se retiene: revise si esta ` +
        `retención corresponde.` +
        (uvt.confirmed ? "" : ` Y la UVT de ${uvt.year} no está en firme.`);
    }
  }

  let id;
  try {
    id = db.prepare(`INSERT INTO rt_withholdings
      (organization_id, concept_id, concept_code, tax_kind, subject_name,
       subject_id_type, subject_id, source_kind, source_id, source_number,
       doc_date, period_year, period_month, currency, base_amount, rate_pct,
       amount, uvt_year, uvt_value, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(organizationId ?? null, concepto?.id ?? null, conceptCode, taxKind,
           subjectName, subjectIdType ?? null, String(subjectId).trim(),
           sourceKind, Number(sourceId), sourceNumber ?? null, docDate,
           ano, Number(String(docDate).slice(5, 7)), currency,
           base.value, tar.value, monto,
           uvt?.year ?? null, uvt?.value ?? null, userId ?? null)
      .lastInsertRowid;
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) {
      // La búsqueda de la previa también lleva la organización, por lo mismo
      // que el índice: sin ella devolvería el id de la retención de otra
      // empresa, y el mensaje señalaría un documento que quien pregunta no
      // puede ver.
      const previa = db.prepare(`SELECT id, amount FROM rt_withholdings
         WHERE source_kind = ? AND source_id = ? AND concept_code = ?
           AND organization_id IS ? AND annulled_at IS NULL`)
        .get(sourceKind, Number(sourceId), conceptCode, organizationId ?? null);
      return { ok: false, error: "YA_RETENIDO", withholding_id: previa?.id,
               amount: previa?.amount,
               detail: `Ya hay una retención de ${conceptCode} sobre ese documento. ` +
                       `La misma retención dos veces produce un certificado que dice ` +
                       `el doble de lo que se retuvo.` };
    }
    throw e;
  }

  return { ok: true, id, concept_code: conceptCode, tax_kind: taxKind,
           base_amount: base.value, rate_pct: tar.value, amount: monto,
           concepto_confirmado: concepto ? !!concepto.confirmed : null,
           ...(concepto && !concepto.confirmed ? {
             aviso: `El concepto ${conceptCode} está registrado SIN CONFIRMAR: ` +
                    `${concepto.note || "falta revisarlo con un contador"}`,
           } : {}),
           ...(avisoBase ? { aviso_base: avisoBase } : {}) };
}

// ─── Lo que de verdad cuesta: la retención que se olvidó ────────────────────
//
// Busca documentos cuya base supera el mínimo del concepto y NO tienen retención
// registrada. Si GLV es agente retenedor y no retiene, GLV responde por esa
// plata: el vendedor ya cobró el total.
//
// SOLO FUNCIONA CON EL CONCEPTO ACTIVO Y CON SU MÍNIMO, y eso es a propósito.
// Sin saber qué se debe retener y desde cuánto, no se puede decir que falte
// nada, y una lista de «posibles olvidos» calculada con una tarifa inventada
// haría perder el tiempo a alguien revisando compras correctas.
function faltantes({ organizationId, conceptCode = "AGRO_SIN_PROCESO",
                     taxKind = "RENTA", year = null, alcance = {} } = {}) {
  const concepto = conceptoDe(conceptCode, organizationId ?? null, taxKind);
  if (!concepto) {
    return { ok: true, concepto_activo: false, faltantes: [],
             detail: `El concepto ${conceptCode} no está activo, así que no se ` +
                     `puede decir que falte ninguna retención. Mientras no se ` +
                     `confirme la tarifa y la base mínima con un contador, esta ` +
                     `revisión NO dice que todo esté bien: dice que no se puede ` +
                     `saber.` };
  }
  if (!concepto.min_base_uvt) {
    return { ok: true, concepto_activo: true, faltantes: [],
             detail: `El concepto ${conceptCode} no tiene base mínima registrada, ` +
                     `así que no se puede distinguir una compra que no requería ` +
                     `retención de una a la que se le olvidó.` };
  }

  const ano = year || Number(fecha.hoy().slice(0, 4));
  const uvt = uvtDe(ano);
  if (!uvt) return { ok: false, error: "SIN_UVT", year: ano };
  const minimo = Number(concepto.min_base_uvt) * Number(uvt.value);

  // Los soportes de compra: es donde está la compra de ganado al productor.
  const filas = db.prepare(`SELECT d.id, d.doc_number, d.supplier_name, d.supplier_id,
        d.issue_date, d.total, d.currency
      FROM dsc_documents d
     WHERE d.state NOT IN ('ANULADO')
       AND d.total >= ?
       AND substr(d.issue_date, 1, 4) = ?
       AND (? = 1 OR d.organization_id IS ?)
       -- EL NOT EXISTS LLEVA EL ALCANCE, y esto lo encontró una prueba.
       --
       -- Sin comparar la organización, una retención registrada por OTRA empresa
       -- del grupo sobre un documento con el mismo número interno oculta la
       -- compra propia: source_id es un entero y los autoincrementos de cada
       -- empresa se pisan.
       --
       -- El efecto era el peor posible para este módulo: la empresa B nunca
       -- vería que le falta una retención, porque la empresa A tiene una con el
       -- mismo número. Y lo que esta consulta existe para evitar es justamente
       -- que una retención olvidada pase desapercibida: GLV responde por esa
       -- plata ante la DIAN.
       --
       -- (Sin acentos graves en este comentario a propósito: va dentro de una
       -- plantilla de texto de JavaScript, y un acento grave la corta. Ya me
       -- costó un error de sintaxis.)
       AND NOT EXISTS (
         SELECT 1 FROM rt_withholdings w
          WHERE w.source_kind = 'SOPORTE_COMPRA' AND w.source_id = d.id
            AND w.concept_code = ? AND w.annulled_at IS NULL
            AND w.organization_id IS d.organization_id)
     ORDER BY d.total DESC`)
    .all(minimo, String(ano), alcance.crossOrg ? 1 : 0,
         alcance.organizationId ?? null, conceptCode);

  return { ok: true, concepto_activo: true, concept_code: conceptCode,
           minimo_uvt: Number(concepto.min_base_uvt), minimo_pesos: minimo,
           uvt: { year: uvt.year, value: Number(uvt.value), confirmed: !!uvt.confirmed },
           faltantes: filas,
           ...(filas.length ? {
             aviso: `${filas.length} soporte(s) de compra por encima de ` +
                    `${minimo} sin retención de ${conceptCode} registrada. Si GLV ` +
                    `es agente retenedor y no retuvo, GLV responde por esa plata ` +
                    `ante la DIAN: el vendedor ya cobró el total.`,
           } : {}) };
}

// ─── El certificado ─────────────────────────────────────────────────────────

function huellaDe(cert, lineas) {
  const l = (lineas || []).map(x => [Number(x.withholding_id),
    Number(x.base_amount), Number(x.rate_pct), Number(x.amount)])
    .sort((a, b) => a[0] - b[0]);
  return crypto.createHash("sha256").update(JSON.stringify({
    v: ALGO_HUELLA, n: cert.cert_number, s: cert.subject_id, k: cert.tax_kind,
    y: cert.period_year, m: cert.period_month ?? null,
    tb: Number(cert.total_base), ta: Number(cert.total_amount), l,
  })).digest("hex");
}

function siguienteNumero(taxKind, organizationId, year) {
  return db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO rt_sequences
      (tax_kind, organization_id, year, last_number) VALUES (?,?,?,0)`)
      .run(taxKind, organizationId ?? null, year);
    db.prepare(`UPDATE rt_sequences SET last_number = last_number + 1
      WHERE tax_kind = ? AND organization_id IS ? AND year = ?`)
      .run(taxKind, organizationId ?? null, year);
    const { last_number } = db.prepare(`SELECT last_number FROM rt_sequences
      WHERE tax_kind = ? AND organization_id IS ? AND year = ?`)
      .get(taxKind, organizationId ?? null, year);
    return `${PREFIJO[taxKind] || "CR"}-${year}-${String(last_number).padStart(5, "0")}`;
  })();
}

function certificar({ organizationId, subjectId, taxKind = "RENTA", year,
                      month = null, userId = null, alcance = {} }) {
  if (!subjectId) return { ok: false, error: "SUJETO_REQUERIDO" };
  if (!TIPOS.includes(taxKind)) return { ok: false, error: "TIPO_INVALIDO", valid: TIPOS };
  year = Number(year) || Number(fecha.hoy().slice(0, 4));

  // Solo las retenciones que NO están ya certificadas y no están anuladas. Una
  // retención en dos certificados hace que el vendedor descuente dos veces, y la
  // diferencia aparece en el cruce de la DIAN a nombre de GLV.
  const extra = month ? " AND w.period_month = ?" : "";
  const args = month ? [Number(month)] : [];
  const lineas = db.prepare(`SELECT w.* FROM rt_withholdings w
     WHERE w.subject_id = ? AND w.tax_kind = ? AND w.period_year = ?
       AND w.annulled_at IS NULL
       AND (? = 1 OR w.organization_id IS ?)
       AND NOT EXISTS (SELECT 1 FROM rt_certificate_lines l
                        WHERE l.withholding_id = w.id)${extra}
     ORDER BY w.doc_date, w.id`)
    .all(String(subjectId).trim(), taxKind, year,
         alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null, ...args);

  if (!lineas.length) {
    return { ok: false, error: "NADA_QUE_CERTIFICAR", subject_id: subjectId,
             tax_kind: taxKind, period_year: year,
             detail: "No hay retenciones sin certificar para ese sujeto en ese " +
                     "periodo. Si ya se certificaron, el certificado anterior " +
                     "sigue siendo el válido: emitir otro con las mismas " +
                     "retenciones haría que el vendedor las descuente dos veces." };
  }

  // Una moneda por certificado: un certificado con pesos y dólares mezclados no
  // tiene un total que signifique algo.
  const monedas = [...new Set(lineas.map(l => l.currency))];
  if (monedas.length > 1) {
    return { ok: false, error: "MONEDAS_MEZCLADAS", monedas,
             detail: "Las retenciones del periodo están en más de una moneda. Un " +
                     "certificado por moneda: sumarlas daría un total que no " +
                     "significa nada." };
  }
  const currency = monedas[0];

  // Se suma con el motor de dinero: los montos salen de columnas REAL y sumarlos
  // en punto flotante arrastra el error de cada término. Un certificado que no
  // cuadra por un centavo de ruido binario es un certificado rechazado.
  const totalBase = M.toDecimal(M.sum(lineas.map(l => M.fromDecimal(l.base_amount, currency)), currency));
  const totalMonto = M.toDecimal(M.sum(lineas.map(l => M.fromDecimal(l.amount, currency)), currency));

  const numero = siguienteNumero(taxKind, organizationId ?? null, year);
  const primera = lineas[0];

  const id = db.transaction(() => {
    const info = db.prepare(`INSERT INTO rt_certificates
      (cert_number, organization_id, tax_kind, subject_name, subject_id,
       period_year, period_month, total_base, total_amount, currency,
       lines_count, payload_hash_algo, issued_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(numero, organizationId ?? null, taxKind, primera.subject_name,
           String(subjectId).trim(), year, month ? Number(month) : null,
           totalBase, totalMonto, currency, lineas.length, ALGO_HUELLA,
           userId ?? null);

    const certId = info.lastInsertRowid;
    const ins = db.prepare(`INSERT INTO rt_certificate_lines
      (certificate_id, withholding_id, base_amount, rate_pct, amount)
      VALUES (?,?,?,?,?)`);
    for (const l of lineas) {
      ins.run(certId, l.id, l.base_amount, l.rate_pct, l.amount);
    }
    return certId;
  })();

  // GOS-206 · El filtro va acá aunque el id lo acabe de generar este mismo
  // bloque: con `rt_certificates` en el registro de tablas acotadas, una
  // consulta sin alcance no pasa. Es el caso más débil de «se salva por el
  // vecindario» —el id no viene de la petición— y conformar el código a la
  // convención cuesta una línea; la excepción cuesta que la convención deje de
  // ser una.
  const cert = db.prepare(`SELECT * FROM rt_certificates
    WHERE id = ? AND organization_id IS ?`).get(id, organizationId ?? null);
  const ls = db.prepare(
    "SELECT * FROM rt_certificate_lines WHERE certificate_id = ?").all(id);
  const hash = huellaDe(cert, ls);
  db.prepare(`UPDATE rt_certificates SET payload_hash = ?
    WHERE id = ? AND organization_id IS ?`).run(hash, id, organizationId ?? null);

  return { ok: true, id, cert_number: numero, tax_kind: taxKind,
           subject_name: primera.subject_name, subject_id: subjectId,
           period_year: year, period_month: month ?? null,
           total_base: totalBase, total_amount: totalMonto, currency,
           lines_count: lineas.length, payload_hash: hash };
}

// ─── Leer un certificado, con su integridad ─────────────────────────────────
//
// La integridad importa más acá que en otros documentos: el certificado es un
// papel que el VENDEDOR usa en su declaración. Si una retención se anula después
// de emitirlo, el certificado deja de corresponder y el vendedor está
// descontando algo que ya no existe — y la diferencia aparece en el cruce de la
// DIAN a nombre de GLV.
function obtenerCertificado(id, alcance = {}) {
  const cert = db.prepare(`SELECT * FROM rt_certificates
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(id, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);
  if (!cert) return null;

  // GOS-241 · El filtro va ACÁ y no se apoya en que el certificado se leyó
  // acotado tres líneas arriba: la guarda vecina se borra en un refactor. Lo
  // pidió la detectora, y acá importa —una línea de certificado dice qué
  // retención se le practicó a quién y por cuánto—.
  const lineas = db.prepare(`SELECT l.*, w.concept_code, w.doc_date, w.source_kind,
        w.source_number, w.annulled_at AS retencion_anulada
      FROM rt_certificate_lines l
      JOIN rt_withholdings w ON w.id = l.withholding_id
     WHERE l.certificate_id = ?
       AND (? = 1 OR w.organization_id IS ?)
     ORDER BY w.doc_date, w.id`)
    .all(id, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);

  const anuladas = lineas.filter(l => l.retencion_anulada);
  const recalculada = huellaDe(cert, lineas);

  const integridad = !cert.payload_hash
    ? { estado: "SIN_HUELLA", cuadra: null,
        detail: "No tiene huella guardada: no se puede verificar. Eso NO quiere " +
                "decir que el contenido esté intacto." }
    : (cert.payload_hash_algo || null) !== ALGO_HUELLA
    ? { estado: "NO_VERIFICABLE", cuadra: null }
    : cert.payload_hash === recalculada
    ? { estado: "CUADRA", cuadra: true }
    : { estado: "ALTERADO", cuadra: false,
        detail: "Lo certificado cambió después de emitirse." };

  return { certificate: cert, lines: lineas, integridad,
           ...(anuladas.length ? {
             aviso: `${anuladas.length} de las retenciones de este certificado ` +
                    `fueron ANULADAS después de emitirlo. El certificado ya no ` +
                    `corresponde: el vendedor está descontando algo que no existe, ` +
                    `y la diferencia aparece en el cruce de la DIAN a nombre de ` +
                    `GLV. Hay que anular el certificado y emitir uno nuevo.`,
             retenciones_anuladas: anuladas.map(a => a.withholding_id),
           } : {}) };
}

function anularRetencion({ withholdingId, reason, alcance = {} }, userId = null) {
  if (!reason || !String(reason).trim()) {
    return { ok: false, error: "MOTIVO_REQUERIDO" };
  }
  const w = db.prepare(`SELECT * FROM rt_withholdings
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(withholdingId, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);
  if (!w) return { ok: false, error: "NO_ENCONTRADA" };
  if (w.annulled_at) return { ok: false, error: "YA_ANULADA" };

  // GOS-206 · El certificado afectado se busca DENTRO de la empresa de la
  // retención. Sin el filtro, una retención anulada podía nombrar el
  // certificado de otra empresa en su aviso —y ese aviso dice «el certificado
  // ya no corresponde», que es información de un papel ajeno—.
  const cert = db.prepare(`SELECT c.id, c.cert_number FROM rt_certificate_lines l
      JOIN rt_certificates c ON c.id = l.certificate_id
     WHERE l.withholding_id = ? AND c.annulled_at IS NULL
       AND c.organization_id IS ?`).get(withholdingId, w.organization_id);

  db.prepare(`UPDATE rt_withholdings SET annulled_at = datetime('now'),
      annulled_reason = ? WHERE id = ? AND organization_id IS ?`)
    .run(String(reason).trim(), withholdingId, w.organization_id);

  return { ok: true, id: withholdingId,
           ...(cert ? {
             certificado_afectado: cert.cert_number,
             aviso: `Esta retención estaba en el certificado ${cert.cert_number}, ` +
                    `que sigue emitido. El certificado ya NO corresponde a lo ` +
                    `retenido: anúlelo y emita uno nuevo, porque el vendedor lo ` +
                    `está usando en su declaración.`,
           } : {}) };
}

module.exports = {
  TIPOS, ORIGENES, ALGO_HUELLA, uvtDe, conceptoDe, conceptos,
  registrar, faltantes, certificar, obtenerCertificado, anularRetencion,
  huellaDe, siguienteNumero,
};
