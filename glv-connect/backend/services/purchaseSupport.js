"use strict";
// GOS-39 · Documento soporte de compra a quien no está obligado a facturar.
//
// COLOMBIA Y BRASIL, EL MISMO MECANISMO
//
// El vendedor no puede emitir el documento, así que lo emite el comprador. En
// Colombia se llama «documento soporte en adquisiciones efectuadas a no
// obligados a facturar» y lleva CUDS; en Brasil es la «nota fiscal de entrada»
// —contranota— que emite el adquirente cuando el produtor rural no tiene
// inscrição estadual, y lleva CFOP y chave de acesso.
//
// Lo que GOS hace: reunir los datos completos y correctos, numerarlos, y
// conservar lo que devuelva el proveedor tecnológico. Lo que GOS NO hace:
// generar el CUDS, firmar el XML ni calcular la chave de acesso. Eso es del
// proveedor licenciado, por decisión del dueño.
//
// ESTE ARCHIVO APLICA, DE ENTRADA, LAS LECCIONES DE LOS DEFECTOS DE HOY
//
// No es ceremonia: cada una costó un defecto encontrado en otro módulo, y
// escribir el módulo nuevo sin ellas sería volver a pagarlas.
//
//   Defecto 44/47 · La cantidad ambigua se RECHAZA. «1.500» cabezas no se
//                   adivina: no hay moneda con la que resolverlo.
//   Defecto 45     · Las tasas se leen con `money.parseRate`, no con
//                   `fromDecimal`: una tasa no se liquida, se multiplica.
//   Defecto 48     · La clave de idempotencia va EN el INSERT, no en un UPDATE
//                   posterior. Un doble clic no puede crear dos soportes de la
//                   misma compra.
//   Defecto 55     · La huella se calcula sobre una proyección canónica
//                   reproducible desde la base, y lleva versión de algoritmo.
//   Defecto 56     · Un documento en estado final no se corrige: se anula con
//                   motivo, y se bloquea anular lo que ya está anulado.
//   Puertos        · El consecutivo es por jurisdicción Y organización, y la
//                   jurisdicción se VALIDA contra el registro de reglas.
//   Fase 5         · `organization_id` desde el primer día: la tabla nace con
//                   alcance en lugar de sumarse a la deuda de 238 tablas.

const crypto = require("node:crypto");
const db     = require("../db/database");
const M      = require("./money");
const cifras = require("../utils/cifras");
const fecha  = require("../utils/fechaLocal");

const JURISDICCIONES = ["CO", "BR"];

// Los estados y de dónde se sale. CERRADO no existe: un documento soporte
// aceptado por la autoridad no se cierra, queda. Lo que puede es anularse.
const TRANSICIONES = {
  BORRADOR:  ["ENVIADO", "ANULADO"],
  ENVIADO:   ["ACEPTADO", "RECHAZADO", "ANULADO"],
  RECHAZADO: ["BORRADOR", "ANULADO"],   // se corrige y se reenvía
  ACEPTADO:  ["ANULADO"],               // solo con nota de ajuste y motivo
  ANULADO:   [],
};
const ESTADOS_FINALES = new Set(
  Object.entries(TRANSICIONES).filter(([, s]) => s.length === 0).map(([e]) => e));

const ALGO_HUELLA = "v1";

// ─── La huella ──────────────────────────────────────────────────────────────
//
// Proyección canónica, no `JSON.stringify` de la fila. La lección del defecto
// 55: resumir el objeto calculado y verificar contra la fila guardada daba dos
// números distintos, y un documento intacto aparecía alterado. Se resume lo
// que está GUARDADO, con campos fijos en orden fijo.
const numeroCanonico = (v) =>
  v === null || v === undefined || v === "" ? null : Number(v);

function huellaDe(doc, lineas) {
  const l = (lineas || []).map(x => [
    numeroCanonico(x.sequence), x.code ?? null, x.description ?? null,
    numeroCanonico(x.quantity), x.uom ?? null, numeroCanonico(x.unit_price),
    numeroCanonico(x.discount), x.tax_code ?? null, numeroCanonico(x.tax_rate),
    numeroCanonico(x.tax_amount), numeroCanonico(x.line_total),
  ]).sort((a, b) => Number(a[0]) - Number(b[0]));

  return crypto.createHash("sha256").update(JSON.stringify({
    v: ALGO_HUELLA,
    j: doc.jurisdiction ?? null,
    n: doc.doc_number ?? null,
    p: doc.supplier_id ?? null,
    f: doc.issue_date ?? null,
    c: doc.currency ?? null,
    sub: numeroCanonico(doc.subtotal), imp: numeroCanonico(doc.taxes),
    ret: numeroCanonico(doc.withholdings), tot: numeroCanonico(doc.total),
    l,
  })).digest("hex");
}

// ─── Las reglas de la jurisdicción ──────────────────────────────────────────

const reglasDe = (jurisdiction) => db.prepare(
  "SELECT * FROM dsc_jurisdiction_rules WHERE jurisdiction = ?").all(jurisdiction);

function reglaDe(jurisdiction, ruleCode) {
  return db.prepare(`SELECT * FROM dsc_jurisdiction_rules
    WHERE jurisdiction = ? AND rule_code = ?`).get(jurisdiction, ruleCode);
}

// Qué campos exige la jurisdicción. Sale de la tabla y no de una lista en el
// código: para Brasil todavía está sin confirmar y va a cambiar cuando un
// contador brasileño la revise.
function camposObligatorios(jurisdiction) {
  const r = reglaDe(jurisdiction, "CAMPOS_OBLIGATORIOS");
  return r?.rule_value ? r.rule_value.split(",").map(s => s.trim()).filter(Boolean) : [];
}

// ─── El consecutivo ─────────────────────────────────────────────────────────
//
// Por jurisdicción, organización y año. La lección de los puertos: un
// consecutivo compartido produce dos documentos con el mismo número y uno de
// los dos miente sobre dónde se emitió. Y la jurisdicción se VALIDA: cualquier
// cadena habría arrancado una serie nueva en 1.
function siguienteNumero(jurisdiction, organizationId) {
  const year = Number(fecha.hoy().slice(0, 4));
  return db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO dsc_sequences
      (jurisdiction, organization_id, year, last_number) VALUES (?,?,?,0)`)
      .run(jurisdiction, organizationId ?? null, year);
    db.prepare(`UPDATE dsc_sequences SET last_number = last_number + 1
      WHERE jurisdiction = ? AND organization_id IS ? AND year = ?`)
      .run(jurisdiction, organizationId ?? null, year);
    const { last_number } = db.prepare(`SELECT last_number FROM dsc_sequences
      WHERE jurisdiction = ? AND organization_id IS ? AND year = ?`)
      .get(jurisdiction, organizationId ?? null, year);
    const prefijo = jurisdiction === "BR" ? "NFE" : "DS";
    return `${prefijo}-${jurisdiction}-${year}-${String(last_number).padStart(6, "0")}`;
  })();
}

// ─── Los totales ────────────────────────────────────────────────────────────

function calcularTotales(lines, currency) {
  if (!Array.isArray(lines)) {
    return { ok: false, error: "LINEAS_DEBEN_SER_LISTA",
             detail: "Las líneas del documento deben venir como una lista." };
  }
  if (!lines.length) return { ok: false, error: "LINEAS_REQUERIDAS" };

  // La cantidad ambigua se rechaza ANTES de calcular. Cabezas de ganado y kilos
  // en pie no tienen moneda con la que resolver un «1.500», y adivinar produce
  // una compra mil veces menor que cuadra consigo misma.
  for (const [i, l] of lines.entries()) {
    if (cifras.numeroAmbiguo(l?.quantity)) {
      return { ok: false, error: "CANTIDAD_AMBIGUA", line: i + 1,
               raw: String(l.quantity),
               detail: `La cantidad "${l.quantity}" de la línea ${i + 1} se puede ` +
                       `leer de dos maneras y no hay moneda con la que decidir: ` +
                       `escríbala sin separador de miles y con punto decimal.` };
    }
    if (!l?.description) {
      return { ok: false, error: "DESCRIPCION_REQUERIDA", line: i + 1,
               detail: `La línea ${i + 1} no dice qué se compró.` };
    }
    const q = cifras.leerCifra(l.quantity, `cantidad de la línea ${i + 1}`,
                               { requerido: true });
    if (!q.ok) return { ...q, line: i + 1 };
  }

  let subtotal = M.zero(currency);
  let taxes    = M.zero(currency);

  const computed = lines.map((l, i) => {
    const bruto = M.lineTotal({ unitPrice: l.unit_price, quantity: l.quantity, currency });
    const desc  = M.fromDecimal(l.discount || 0, currency);
    const base  = M.sub(bruto, desc);
    const tasa  = Number(l.tax_rate) || 0;
    const imp   = M.percent(base, tasa);

    subtotal = M.add(subtotal, base);
    taxes    = M.add(taxes, imp);

    return { sequence: l.sequence ?? i + 1, code: l.code ?? null,
             description: l.description, quantity: Number(l.quantity),
             uom: l.uom || "CABEZA", unit_price: M.toDecimal(M.coerce(l.unit_price, currency)),
             discount: M.toDecimal(desc), tax_code: l.tax_code ?? null,
             tax_rate: tasa, tax_amount: M.toDecimal(imp),
             line_total: M.toDecimal(M.add(base, imp)) };
  });

  return { ok: true, lines: computed,
           subtotal: M.toDecimal(subtotal), taxes: M.toDecimal(taxes),
           total: M.toDecimal(M.add(subtotal, taxes)) };
}

// ─── La retención, en UNA función ───────────────────────────────────────────
//
// `calcularTotales` devuelve el total ANTES de retención, y `emitir` le resta
// la retención después. Eso estaba bien mientras nadie más calculara: la vista
// previa mostraba `calcularTotales().total` y, con retención, mostraba un número
// MAYOR que el del documento que se iba a emitir. Quien armaba la compra veía
// un total y firmaba otro.
//
// La salida no es que la pantalla reste: restar en el frontend sería la octava
// regla duplicada de este sistema. La resta vive acá, y los dos caminos
// —emitir y previsualizar— llaman a lo mismo. Hay prueba de que los dos totales
// coinciden para la misma entrada.
function netoConRetencion(totalAntes, withholdings, currency) {
  let ret = 0;
  if (withholdings !== undefined && withholdings !== null && withholdings !== "" &&
      withholdings !== 0) {
    try {
      ret = M.toDecimal(M.fromDecimal(withholdings, currency));
    } catch {
      return { ok: false, error: "RETENCION_INVALIDA",
               detail: `No se puede leer "${withholdings}" como importe de retención.` };
    }
    if (ret < 0) {
      return { ok: false, error: "RETENCION_NEGATIVA",
               detail: "Una retención negativa suma al total en lugar de restar." };
    }
  }
  return { ok: true, withholdings: ret,
           total: M.toDecimal(M.sub(M.fromDecimal(totalAntes, currency),
                                    M.fromDecimal(ret, currency))) };
}

// Vista previa con retención: los mismos totales y la misma resta que al
// emitir, sin gastar consecutivo.
function previsualizar({ lines = [], currency = "COP", withholdings = 0 } = {}) {
  const t = calcularTotales(lines, currency);
  if (!t.ok) return t;
  const neto = netoConRetencion(t.total, withholdings, currency);
  if (!neto.ok) return neto;
  return { ...t, total_antes_de_retencion: t.total,
           withholdings: neto.withholdings, total: neto.total };
}

// ─── El alcance, en el servicio y no en la ruta ─────────────────────────────
//
// `dsc_documents` está registrada en `tenantScope.ORG_SCOPED`, así que el
// detector de fugas exige `organization_id` en cada consulta que la toque. Eso
// es MÁS estricto que la deuda heredada, y a propósito: un documento soporte es
// el papel con el que una empresa defiende una deducción, y no debe cruzar de
// una empresa del grupo a otra.
//
// POR QUÉ LA COMPROBACIÓN VIVE ACÁ
//
// Mi primera versión la tenía solo en las rutas de consulta, y `anular`,
// `send` y `provider-response` no la tenían: con el número de un documento
// ajeno, otra organización lo anulaba. Es el mismo defecto que encontré hoy en
// `provideEvidence` —la guarda en la puerta y la ruta nueva entrando por el
// costado— y por eso la guarda va donde se toca el dato, no donde se recibe la
// petición.
function documentoEnAlcance(documentId, alcance = {}) {
  const cross = alcance.crossOrg ? 1 : 0;
  return db.prepare(`SELECT * FROM dsc_documents
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(documentId, cross, alcance.organizationId ?? null);
}

// El documento que creó un envío anterior del MISMO formulario.
//
// Acotado por organización: la clave la genera el cliente, así que una clave
// adivinable habría devuelto el número y el estado del documento de otra
// empresa del grupo.
const porClaveDeFormulario = (clave, organizationId) => db.prepare(
  `SELECT id, doc_number, state FROM dsc_documents
    WHERE idempotency_key = ? AND organization_id IS ?`)
  .get(String(clave), organizationId ?? null);

// ─── Emitir ─────────────────────────────────────────────────────────────────

function emitir({ jurisdiction, organizationId, supplierName, supplierIdType,
                  supplierId, supplierCountry, supplierAddress, supplierCity,
                  exemptionReason, supplierStateReg, brUf, brCfop,
                  issueDate, currency, exchangeRate, withholdings = 0,
                  lines = [], operationId, animalLotId, purchaseOrderRef,
                  idempotencyKey = null, userId = null }) {

  if (!JURISDICCIONES.includes(jurisdiction)) {
    return { ok: false, error: "JURISDICCION_INVALIDA", valid: JURISDICCIONES,
             detail: `"${jurisdiction}" no es una jurisdicción registrada. Las ` +
                     `reglas del documento —cómo se llama, qué campos exige, qué ` +
                     `identificador fiscal lleva— dependen de ella.` };
  }

  // La idempotencia primero: si este formulario ya se envió, se devuelve su
  // documento y no se gasta otro consecutivo.
  if (idempotencyKey) {
    const previo = porClaveDeFormulario(idempotencyKey, organizationId ?? null);
    if (previo) {
      return { ok: true, id: previo.id, doc_number: previo.doc_number,
               state: previo.state, deduplicada: true,
               detail: "Este formulario ya se había enviado. Se devuelve el " +
                       "documento que creó en lugar de emitir otro." };
    }
  }

  if (!supplierName) {
    return { ok: false, error: "VENDEDOR_REQUERIDO",
             detail: "Sin el nombre de quien vende, el documento no soporta nada." };
  }

  const hoy = fecha.hoy();
  issueDate = issueDate || hoy;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(issueDate)) ||
      Number.isNaN(Date.parse(`${issueDate}T00:00:00Z`))) {
    return { ok: false, error: "FECHA_INVALIDA",
             detail: `La fecha debe ser AAAA-MM-DD, llegó "${issueDate}".` };
  }
  // Un soporte con fecha futura no documenta una compra que ocurrió. A
  // diferencia de la factura, acá no hay caso legítimo de adelanto: la compra
  // ya pasó o no hay nada que soportar.
  if (fecha.diasEntre(hoy, String(issueDate).slice(0, 10)) > 0) {
    return { ok: false, error: "FECHA_FUTURA", issue_date: issueDate, hoy,
             detail: "Un soporte de compra con fecha futura documenta algo que " +
                     "todavía no pasó. La compra ya ocurrió o no hay nada que " +
                     "soportar." };
  }

  currency = currency || (jurisdiction === "BR" ? "BRL" : "COP");

  // La tasa se lee con `parseRate`: una tasa no se liquida, se multiplica, así
  // que no debe caer en el exponente de la moneda.
  // GOS-288 · La declaración va FUERA del `if`: dentro, la variable muere al
  // cerrar el bloque y el `return` de abajo no la ve. Mi primera versión la
  // dejó adentro y treinta y cinco pruebas dijeron «avisoDeTasa is not
  // defined» — el intérprete lo caza, pero solo al ejecutar.
  let avisoDeTasa = null;
  if (exchangeRate !== undefined && exchangeRate !== null && exchangeRate !== "") {
  // GOS-288 · El aviso de la tasa ambigua VIAJA. `parseRate` devuelve el valor
  // decidido y, cuando el texto admitía la otra lectura, un aviso con cuál era.
  // Guardarlo y no mostrarlo lo convertiría en un aviso que no avisa, así que
  // sube con la respuesta: el enganche de acciones de la pantalla ya prefiere
  // `aviso` sobre el mensaje de éxito.
    const t = M.parseRate(exchangeRate, { convention: currency });
    if (!t.ok) return { ok: false, error: "TASA_INVALIDA", detail: t.detail };
    exchangeRate = t.value;
    if (t.aviso) avisoDeTasa = t.aviso;
  } else {
    exchangeRate = null;
  }

  const t = calcularTotales(lines, currency);
  if (!t.ok) return t;
  const neto = netoConRetencion(t.total, withholdings, currency);
  if (!neto.ok) return neto;
  const ret = neto.withholdings;
  const total = neto.total;

  // Los campos que exige la jurisdicción. Se comprueban contra la tabla, no
  // contra una lista en el código.
  const valores = { supplier_name: supplierName, supplier_id: supplierId,
                    issue_date: issueDate, total,
                    exemption_reason: exemptionReason,
                    br_uf: brUf, br_cfop: brCfop };
  const faltan = camposObligatorios(jurisdiction)
    .filter(c => valores[c] === undefined || valores[c] === null || valores[c] === "");
  if (faltan.length) {
    const r = reglaDe(jurisdiction, "CAMPOS_OBLIGATORIOS");
    return { ok: false, error: "CAMPOS_REQUERIDOS", fields: faltan,
             jurisdiction, regla_confirmada: !!r?.confirmed,
             detail: `Para ${jurisdiction} faltan: ${faltan.join(", ")}.` +
                     (r && !r.confirmed
                       ? " (La lista de campos de esta jurisdicción está PENDIENTE " +
                         "de confirmación con un contador local.)"
                       : "") };
  }

  const numero = siguienteNumero(jurisdiction, organizationId ?? null);

  let id;
  try {
    id = db.transaction(() => {
      // La clave va EN el INSERT. En un UPDATE posterior deja una ventana entre
      // la consulta y el guardado, y dos peticiones simultáneas crean dos
      // soportes de la misma compra.
      const info = db.prepare(`INSERT INTO dsc_documents
        (doc_number, jurisdiction, organization_id, supplier_name, supplier_id_type,
         supplier_id, supplier_country, supplier_address, supplier_city,
         exemption_reason, supplier_state_reg, br_uf, br_cfop,
         issue_date, currency, exchange_rate, subtotal, taxes, withholdings, total,
         operation_id, animal_lot_id, purchase_order_ref, state,
         payload_hash_algo, idempotency_key, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'BORRADOR',?,?,?)`)
        .run(numero, jurisdiction, organizationId ?? null, supplierName,
             supplierIdType ?? null, supplierId ?? null, supplierCountry ?? null,
             supplierAddress ?? null, supplierCity ?? null, exemptionReason ?? null,
             supplierStateReg ?? null, brUf ?? null, brCfop ?? null,
             issueDate, currency, exchangeRate, t.subtotal, t.taxes, ret, total,
             operationId ?? null, animalLotId ?? null, purchaseOrderRef ?? null,
             ALGO_HUELLA, idempotencyKey ? String(idempotencyKey) : null,
             userId ?? null);

      const docId = info.lastInsertRowid;
      const ins = db.prepare(`INSERT INTO dsc_lines
        (document_id, sequence, code, description, quantity, uom, unit_price,
         discount, tax_code, tax_rate, tax_amount, line_total)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const l of t.lines) {
        ins.run(docId, l.sequence, l.code, l.description, l.quantity, l.uom,
                l.unit_price, l.discount, l.tax_code, l.tax_rate, l.tax_amount,
                l.line_total);
      }
      return docId;
    })();
  } catch (e) {
    // Si el índice único rechazó la clave, el otro envío ganó la carrera: la
    // respuesta correcta es la misma que arriba.
    const choque = /UNIQUE/i.test(e.message) && /idempotency_key/i.test(e.message);
    const previo = choque && idempotencyKey &&
                   porClaveDeFormulario(idempotencyKey, organizationId ?? null);
    if (previo) {
      return { ok: true, id: previo.id, doc_number: previo.doc_number,
               state: previo.state, deduplicada: true, carrera: true,
               detail: "Este formulario se envió dos veces a la vez. Se devuelve " +
                       "el documento del primer envío." };
    }
    throw e;
  }

  const guardado = documentoEnAlcance(id, { organizationId: organizationId ?? null,
                                            crossOrg: false });
  const lineasGuardadas = db.prepare(
    "SELECT * FROM dsc_lines WHERE document_id = ? ORDER BY sequence").all(id);
  const hash = huellaDe(guardado, lineasGuardadas);
  db.prepare(`UPDATE dsc_documents SET payload_hash = ?
    WHERE id = ? AND organization_id IS ?`).run(hash, id, organizationId ?? null);

  evento(id, "EMITIDO", null, "BORRADOR",
         `${numero} emitido para ${supplierName}`, userId);

  const regla = reglaDe(jurisdiction, "CAMPOS_OBLIGATORIOS");
  return { ok: true, id, doc_number: numero, jurisdiction, state: "BORRADOR",
           subtotal: t.subtotal, taxes: t.taxes, withholdings: ret, total,
           payload_hash: hash,
           // GOS-288 · El aviso de la tasa ambigua se une al de las reglas sin
           // confirmar: quedarse con uno solo ocultaría el otro.
           ...(avisoDeTasa && !(regla && !regla.confirmed) ? { aviso: avisoDeTasa } : {}),
           ...(regla && !regla.confirmed ? {
             aviso: (avisoDeTasa ? avisoDeTasa + " " : "") +
                    `Las reglas de ${jurisdiction} para este documento están ` +
                    `PENDIENTES de confirmación con un contador local: el CFOP y ` +
                    `la lista de campos obligatorios varían por estado. El ` +
                    `documento se emitió con lo que hay registrado.`,
           } : {}) };
}

const evento = (docId, kind, from, to, detail, userId) => {
  try {
    db.prepare(`INSERT INTO dsc_events
      (document_id, event_kind, from_state, to_state, detail, user_id)
      VALUES (?,?,?,?,?,?)`).run(docId, kind, from, to, detail, userId ?? null);
  } catch (e) {
    // La bitácora no puede tumbar la emisión, pero tampoco callarse.
    console.error(`[purchaseSupport] documento ${docId} sin evento ${kind}: ${e.message}`);
  }
};

// ─── Cambiar de estado ──────────────────────────────────────────────────────

function transicionar({ documentId, to, detail, alcance }, userId = null) {
  const d = documentoEnAlcance(documentId, alcance);
  if (!d) return { ok: false, error: "NO_ENCONTRADO" };

  if (ESTADOS_FINALES.has(d.state)) {
    return { ok: false, error: "ESTADO_FINAL", state: d.state,
             detail: `${d.doc_number} está ${d.state} y de ahí no se sale. ` +
                     `Si hay que corregirlo, se emite un documento de ajuste.` };
  }
  if (!(TRANSICIONES[d.state] || []).includes(to)) {
    return { ok: false, error: "TRANSICION_INVALIDA", from: d.state, to,
             valid: TRANSICIONES[d.state] || [],
             detail: `De ${d.state} no se puede pasar a ${to}.` };
  }

  db.prepare(`UPDATE dsc_documents SET state = ?, updated_at = datetime('now')
    WHERE id = ? AND organization_id IS ?`).run(to, documentId, d.organization_id);
  evento(documentId, "TRANSICION", d.state, to, detail ?? null, userId);
  return { ok: true, id: documentId, from: d.state, to };
}

// ─── Lo que devuelve el proveedor ───────────────────────────────────────────
//
// GOS no genera el CUDS ni la chave de acesso: los RECIBE. Esta función es el
// único sitio por donde entran, y comprueba que venga el identificador que la
// jurisdicción exige. Sin eso, un documento quedaría ACEPTADO sin prueba de
// haberlo sido.
function registrarRespuestaDelProveedor({ documentId, providerCode, providerDocId,
                                          cuds, brAccessKey, brNfeNumber, xmlRef,
                                          accepted, rejectionReason, alcance },
                                        userId = null) {
  const d = documentoEnAlcance(documentId, alcance);
  if (!d) return { ok: false, error: "NO_ENCONTRADO" };
  if (d.state !== "ENVIADO") {
    return { ok: false, error: "NO_ESTA_ENVIADO", state: d.state,
             detail: `Solo un documento ENVIADO puede recibir respuesta del ` +
                     `proveedor. ${d.doc_number} está ${d.state}.` };
  }

  if (!accepted) {
    if (!rejectionReason) {
      return { ok: false, error: "MOTIVO_REQUERIDO",
               detail: "Un rechazo sin motivo deja a quien lo emitió sin saber " +
                       "qué corregir, y vuelve a enviar lo mismo." };
    }
    db.prepare(`UPDATE dsc_documents SET state = 'RECHAZADO', rejected_at = datetime('now'),
      rejection_reason = ?, provider_code = ?, provider_doc_id = ?,
      updated_at = datetime('now')
      WHERE id = ? AND organization_id IS ?`)
      .run(rejectionReason, providerCode ?? null, providerDocId ?? null, documentId,
           d.organization_id);
    evento(documentId, "RECHAZO_PROVEEDOR", "ENVIADO", "RECHAZADO", rejectionReason, userId);
    return { ok: true, state: "RECHAZADO" };
  }

  // El identificador que exige la jurisdicción tiene que venir. Aceptar sin él
  // dejaría un documento que dice estar aceptado y no puede probarlo.
  const regla = reglaDe(d.jurisdiction, "IDENTIFICADOR_FISCAL");
  const campo = regla?.requires_field;
  const recibido = { cuds, br_access_key: brAccessKey }[campo];
  if (campo && !recibido) {
    return { ok: false, error: "IDENTIFICADOR_FISCAL_REQUERIDO",
             jurisdiction: d.jurisdiction, campo,
             detail: `Para ${d.jurisdiction} la aceptación tiene que traer el ` +
                     `${regla.rule_value}. Un documento ACEPTADO sin él dice estar ` +
                     `aceptado y no puede probarlo.` };
  }

  db.prepare(`UPDATE dsc_documents SET state = 'ACEPTADO', accepted_at = datetime('now'),
    provider_code = ?, provider_doc_id = ?, cuds = ?, br_access_key = ?,
    br_nfe_number = ?, provider_xml_ref = ?, updated_at = datetime('now')
    WHERE id = ? AND organization_id IS ?`)
    .run(providerCode ?? null, providerDocId ?? null, cuds ?? null,
    brAccessKey ?? null, brNfeNumber ?? null, xmlRef ?? null, documentId,
    d.organization_id);
  evento(documentId, "ACEPTACION", "ENVIADO", "ACEPTADO",
         `${regla?.rule_value || "identificador"}: ${recibido}`, userId);
  return { ok: true, state: "ACEPTADO", [campo]: recibido };
}

// ─── Anular ─────────────────────────────────────────────────────────────────

function anular({ documentId, reason, alcance }, userId = null) {
  if (!reason || !String(reason).trim()) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Un soporte legal no se anula sin decir por qué: es el " +
                     "documento con el que se defiende una deducción." };
  }
  const d = documentoEnAlcance(documentId, alcance);
  if (!d) return { ok: false, error: "NO_ENCONTRADO" };
  if (d.state === "ANULADO") {
    return { ok: false, error: "YA_ANULADO", annulled_at: d.annulled_at,
             detail: `${d.doc_number} ya estaba anulado. El motivo original se ` +
                     `conserva: ${d.annulled_reason}` };
  }

  db.prepare(`UPDATE dsc_documents SET state = 'ANULADO', annulled_at = datetime('now'),
    annulled_reason = ?, annulled_by = ?, updated_at = datetime('now')
    WHERE id = ? AND organization_id IS ?`)
    .run(String(reason).trim(), userId ?? null, documentId, d.organization_id);
  evento(documentId, "ANULACION", d.state, "ANULADO", String(reason).trim(), userId);
  return { ok: true, id: documentId, from: d.state };
}

// ─── Leer ───────────────────────────────────────────────────────────────────

function obtener(documentId, alcance) {
  const doc = documentoEnAlcance(documentId, alcance);
  if (!doc) return null;

  // Todo lo que cuelga del documento se lee ACÁ, pegado a la comprobación de
  // alcance que acaba de autorizarlo, y no más abajo después del cálculo de
  // integridad.
  //
  // Lo pedía el detector de fugas: su heurística busca la señal de alcance
  // cerca de la consulta, y con el cálculo de la huella en medio quedaban a más
  // de veinticinco líneas. Pero la razón de fondo es mejor que la heurística:
  // una lectura escrita lejos de su guarda es una lectura que alguien puede
  // mover, copiar o reordenar sin darse cuenta de que dependía de ella.
  const lines = db.prepare(
    "SELECT * FROM dsc_lines WHERE document_id = ? ORDER BY sequence").all(documentId);
  const events = db.prepare(
    "SELECT * FROM dsc_events WHERE document_id = ? ORDER BY id DESC").all(documentId);
  const attachments = db.prepare(
    `SELECT id, kind, file_name, mime_type, size_bytes, sha256, uploaded_at
       FROM dsc_attachments WHERE document_id = ? ORDER BY id`).all(documentId);

  // La integridad se devuelve con el documento y no en una ruta aparte, por lo
  // mismo que en la factura: una ruta aparte hay que acordarse de llamarla.
  const recalculada = huellaDe(doc, lines);
  const integridad = !doc.payload_hash
    ? { estado: "SIN_HUELLA", cuadra: null,
        detail: "No tiene huella guardada: no se puede verificar. Eso NO quiere " +
                "decir que el contenido esté intacto." }
    : (doc.payload_hash_algo || null) !== ALGO_HUELLA
    ? { estado: "NO_VERIFICABLE", cuadra: null,
        algoritmo_guardado: doc.payload_hash_algo || "desconocido",
        algoritmo_actual: ALGO_HUELLA,
        detail: "La huella se calculó con otra versión del algoritmo: no se " +
                "puede reproducir, y tampoco se le acusa de nada." }
    : doc.payload_hash === recalculada
    ? { estado: "CUADRA", cuadra: true }
    : { estado: "ALTERADO", cuadra: false,
        huella_guardada: doc.payload_hash, huella_actual: recalculada,
        detail: "El contenido cambió después de emitirse. Si ya se envió al " +
                "proveedor, lo enviado y lo guardado no son lo mismo." };

  return { document: doc, lines, integridad, events, attachments,
           reglas: reglasDe(doc.jurisdiction) };
}

module.exports = {
  JURISDICCIONES, TRANSICIONES, ESTADOS_FINALES, ALGO_HUELLA,
  reglasDe, reglaDe, camposObligatorios, siguienteNumero, calcularTotales,
  huellaDe, documentoEnAlcance, netoConRetencion, previsualizar, emitir, transicionar, registrarRespuestaDelProveedor, anular, obtener,
};
