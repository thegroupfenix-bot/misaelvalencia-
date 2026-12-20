"use strict";
// Centro de Operación — el hilo que une los módulos.
//
// El plan maestro lo exige así: "No se debe permitir avanzar cuando falte una
// aprobación o una evidencia marcada como obligatoria."
//
// Antes cada módulo era una isla. Un despacho no sabía de qué operación era,
// y nadie podía responder "qué falta para cerrar" sin abrir ocho pantallas.

const db = require("../db/database");
const { esSuperusuario } = require("./superusuario");
const consecutivo = require("./consecutivo");
const ts = require("./tenantScope");
const fecha = require("../utils/fechaLocal");
const cifras = require("../utils/cifras");

const STAGES = ["CLIENTE_KYC", "COTIZACION", "CONTRATO", "COMPRA",
                "LOGISTICA", "ENTREGA", "COSTOS", "CIERRE"];

const OPERATION_KINDS = ["IMPORTACION", "EXPORTACION", "VENTA_NACIONAL",
                         "ARMADOR", "TRANSITO", "GANADO_EN_PIE"];

// El consecutivo es POR ORGANIZACIÓN y el código la lleva en el prefijo.
//
// Dos cosas obligaban a esto, y las dos las sacó a la luz el detector:
//
//   1. `operation_code` es único global. Dos portuarias que abrieran una
//      importación el mismo año calcularían las dos IMP-2026-00001 y la
//      segunda fallaría al insertar.
//   2. Una secuencia global filtra información entre inquilinos: por los
//      huecos en su propia numeración, una portuaria deduce cuántas
//      operaciones abrió la otra.
//
// Con el código de la organización en el prefijo cada una tiene su serie
// independiente y la unicidad global se conserva sin rehacer la tabla.
function nextCode(kind = "IMPORTACION", organizationId = null) {
  // GOS-64 · El año de la serie, del día de la OPERACIÓN y no del reloj del
  // proceso. Era `new Date().getFullYear()`, que en UTC adelanta el año el 31
  // de diciembre a las 19:00 de Bogotá: el consecutivo saldría en la serie
  // entrante y la que cierra quedaría con un hueco. El resto de esta función
  // —su acotamiento por organización o por sitio— se conserva tal cual.
  const year = consecutivo.anioDeLaSerie();
  const prefix = { IMPORTACION: "IMP", EXPORTACION: "EXP", VENTA_NACIONAL: "VTA",
                   ARMADOR: "ARM", TRANSITO: "TRA", GANADO_EN_PIE: "GAN" }[kind] || "OPE";

  const org = organizationId == null ? null
    : db.prepare("SELECT code FROM organizations WHERE id = ?").get(organizationId);
  const orgCode = org ? org.code : "SIN_ORG";

  const serie = `${orgCode}-${prefix}-${year}-`;

  // ─── `organization_id = NULL` nunca es verdadero ──────────────────────────
  //
  // Esta consulta decía `(? = 1 OR organization_id = ?)` y el primer parámetro
  // se pasaba siempre en 0, así que la rama OR era código muerto —un
  // interruptor de "todas las organizaciones" que nunca se cableó— y quedaba
  // `organization_id = ?`.
  //
  // Con `organizationId` nulo eso es `organization_id = NULL`, y en SQL NULL
  // no es igual a NULL: la comparación da NULL, que no es verdadero. Así que
  // `last` salía vacío SIEMPRE y el consecutivo volvía a 1 cada vez.
  //
  // El efecto: toda operación sin organización recibía el código 00001, y la
  // SEGUNDA chocaba contra la restricción UNIQUE con un 500. Una sola
  // operación sin organización por año y por tipo.
  //
  // Hoy eso afecta a cualquier camino que no fije la organización. Cuando la
  // multi-organización esté completa el parámetro vendrá siempre lleno y el
  // defecto se volvería invisible sin haberse arreglado, que es la peor forma
  // de que desaparezca.
  //
  // `IS` en SQLite compara con NULL de verdad, a diferencia de `=`. Es la
  // misma trampa que obligó a usar el centinela '*' en las claves UNIQUE de
  // este sistema.
  // ─── GOS-75 · La última copia escrita a mano, al ayudante común ───────────
  //
  // Esta era la única de las once que conservaba su propio incremento, y la
  // razón estaba escrita arriba: necesita `IS` en vez de `=` para comparar con
  // nulo. `siguienteDeSerie` ya tenía `filtroSql` justo para eso y no tenía un
  // solo llamador, así que la excepción se mantenía por costumbre.
  //
  // Mantenerla costaba: esta copia también ordenaba por el código COMO TEXTO,
  // así que al pasar de 99999 la serie se quedaba repitiendo el mismo código
  // para siempre. El arreglo del ayudante no la habría alcanzado.
  //
  // Y al darle su primer llamador salió un defecto MÍO en el ayudante: pasaba
  // el parámetro del ORDER BY antes que los del filtro, así que se enlazaban
  // cruzados. Una opción sin usar es una opción sin comprobar.
  return consecutivo.siguienteDeSerie({
    serie, tabla: "operations_spine", columna: "operation_code", ancho: 5,
    filtroSql: "organization_id IS ?", filtroArgs: [organizationId ?? null],
  });
}

// ─── Alcance de organización ─────────────────────────────────────────────────
//
// Toda consulta sobre operations_spine lo lleva. La columna existía desde que
// se creó la columna vertebral y NINGUNA consulta la filtraba: diez sitios. Es
// exactamente la ilusión de aislamiento que el detector de fugas encontró, y
// estaba en código recién escrito.
//
// El filtro se escribe LITERAL en el SQL, con esta forma:
//
//   AND (? = 1 OR organization_id = ?)
//
// El primer parámetro es la marca de operador de plataforma. Podría resolverse
// concatenando el fragmento, pero entonces `organization_id` no aparecería en
// el literal y el detector de fugas no vería el filtro. Que el filtro sea
// visible en el texto de la consulta es lo que mantiene honesto al detector.
function scopeOf(userId) {
  // Falta el usuario: eso NO es una decisión de acceso, es que quien llama se
  // olvidó de pasarlo. Devolver "sin alcance" lo volvería indistinguible de
  // "no tiene permiso", y en `dossier` indistinguible de "no existe": el
  // llamador recibiría null y lo leería como un 404. Mejor ruidoso.
  if (userId == null) {
    throw new ts.TenantError("USER_ID_REQUERIDO",
      "Las funciones con alcance de organización necesitan el id del usuario. " +
      "Sin él no se puede resolver qué puede ver, y devolver vacío escondería el error.");
  }
  const s = ts.scope({ id: userId });
  if (!s.ok) return s;
  return { ok: true, cross: s.crossOrg ? 1 : 0, orgId: s.organizationId ?? null };
}

// ─── GOS-97 · CERRADO SE CONSULTA, NO SE ESCRIBE —SALVO UN SUPERUSUARIO ─────
//
// > «Se permite con marca, podemos volver a necesitar información. Cuando se
// >  cierra igual podemos necesitar información. NO DEBE PERMITIRSE AGREGAR
// >  INFORMACIÓN O BORRAR DESPUÉS DE CERRADO; SOLO UN SUPERUSUARIO PODRÁ
// >  HACERLO.»                                               (respuesta 16)
//
// ESTO CAMBIA UNA DECISIÓN QUE LA AUDITORÍA HABÍA RECOMENDADO AL CONTRARIO
//
// Los defectos 53 y 54 quedaron «cerrados a medias, a propósito»: la evidencia
// y los vínculos posteriores al cierre SE REGISTRABAN, marcados con su propia
// clase de evento. El argumento para no bloquear era bueno y lo escribí yo:
// «bloquear sin más obliga a reabrir el expediente para archivar un papel que
// llegó tarde, y eso lleva a no archivarlo».
//
// La respuesta 16 resuelve el empate, y lo resuelve mejor que mi recomendación:
// bloquea, Y deja una puerta con nombre. El caso legítimo —el certificado que
// llega al día siguiente— no se pierde: pasa por una persona con autoridad para
// responder por él, en lugar de entrar en silencio marcado por el sistema. La
// diferencia entre las dos salidas no es si el papel se archiva, es QUIÉN
// responde de que se archivó después del cierre.
//
// EL ROL SE LEE DE LA BASE Y NO SE RECIBE POR PARÁMETRO
//
// En otros servicios de este sistema —`cashDocuments`, `managementCore`,
// `meatExport`— la excepción del superusuario llega como argumento `userRole`.
// Acá no, y es deliberado: esta es la ÚNICA llave que abre un expediente
// cerrado, y el motivo completo quedó escrito en `services/superusuario.js`,
// que es donde vive ahora esta función: hizo falta también en el pesaje de un
// despacho, y la llave que abre lo cerrado no puede estar escrita dos veces.

// El dictamen sobre escribir en un expediente cerrado. Devuelve `null` cuando
// no hay nada que impedir, y el error ya armado cuando sí.
//
// Es UNA función y no la misma comprobación escrita en `provideEvidence` y en
// `link`: una regla escrita dos veces es una regla que alguien va a arreglar
// una sola vez, y esta es la que protege el cierre de todos los expedientes.
function cierreImpideEscribir(op, userId, { que }) {
  const cerrada = op.status === "CERRADA" || !!op.closed_at;
  if (!cerrada) return { trasCierre: false, error: null };
  if (esSuperusuario(userId)) return { trasCierre: true, error: null };
  return { trasCierre: true, error: {
    ok: false, error: "EXPEDIENTE_CERRADO",
    status: op.status, closed_at: op.closed_at,
    detail: `El expediente está CERRADO${op.closed_at ? ` desde ${op.closed_at}` : ""} ` +
            `y ${que} después del cierre solo lo puede hacer un superusuario. ` +
            `El margen de esta operación ya se liquidó contra lo que había. Si ` +
            `el documento pertenece de verdad a esta operación, pídale a un ` +
            `superusuario que lo cargue: queda marcado como posterior al cierre ` +
            `y con su nombre.` } };
}

// Se lanza para deshacer la transacción entera: si el vínculo quedara escrito y
// la columna no, el filtro del módulo seguiría sin encontrar la pieza, que es
// justo el defecto 17. La clase propia es lo que impide atrapar un error ajeno
// y convertirlo en un 400 con un mensaje que no le corresponde.
class PiezaInexistente extends Error {
  constructor(detail, error) { super(detail); this.detail = detail; this.error = error; }
}

// Abrir una operación crea sus ocho etapas con la evidencia que cada una exige.
function open({ operationKind = "IMPORTACION", clientName, product, quantity, uom,
                originCountry, destinationCountry, portCode, terminalId, vesselName,
                blReference, incoterm, currency, businessLine, supplierName,
                organizationId, ownerId, userId }) {
  if (!OPERATION_KINDS.includes(operationKind)) {
    return { ok: false, error: "INVALID_OPERATION_KIND", valid: OPERATION_KINDS };
  }
  if (!clientName) return { ok: false, error: "CLIENT_NAME_REQUIRED" };

  // ─── GOS-520 · EL PAÍS SALE DEL CATÁLOGO, COMO EN LA COTIZACIÓN ───────────
  //
  // Respuesta del dueño cuando le reporté que solo cotizaciones y clientes
  // exigían catálogo y las operaciones aceptaban cualquier país: «sí, bajo la
  // lógica, sin salir de la lógica».
  //
  // QUÉ ACEPTABA ANTES, Y NO ES UNA EXAGERACIÓN
  //
  // La pantalla del esqueleto pide origen y destino con CAMPOS DE TEXTO LIBRE.
  // «Qatar», «QA», «qatar» y «Katar» entraban como cuatro países distintos, y
  // ninguno servía para nada: lo que conecta un destino con sus requisitos
  // sanitarios es el catálogo, y un texto escrito a mano no está en él.
  //
  // POR QUÉ SE VALIDA ACÁ Y NO EN `/operations`
  //
  // Medido: `operations` tiene CERO filas —ninguna pantalla la llena— y
  // `operations_spine` tiene las operaciones de verdad. Validar la ruta muerta
  // habría sido trabajo sin efecto; y además recibe NOMBRES de país, no códigos
  // de dos letras, así que exigirle el catálogo la habría roto.
  //
  // El país es OPCIONAL —no toda operación tiene los dos lados desde el
  // principio—, pero si viene, tiene que existir. Es la misma regla de la
  // cotización: lo que no se puede comprobar no se acepta en silencio.
  for (const [campo, valor] of [["originCountry", originCountry],
                                ["destinationCountry", destinationCountry]]) {
    if (valor === undefined || valor === null || String(valor).trim() === "") continue;
    const code = String(valor).trim().toUpperCase();
    const hay = db.prepare(
      "SELECT code FROM country_catalog WHERE code = ? AND active = 1").get(code);
    if (!hay) {
      return { ok: false, error: "PAIS_FUERA_DEL_CATALOGO", campo, valor,
               detail: `«${valor}» no es un país del catálogo. Use el código de ` +
                       `dos letras (CO, VE, BR). Un país que no está en el ` +
                       `catálogo deja la operación con una ruta cuyos requisitos ` +
                       `nadie puede comprobar.` };
    }
  }

  // ─── DEFECTO 38 · La cantidad no se miraba ────────────────────────────────
  //
  // `open` guardaba `quantity` tal como llegaba. Una cantidad negativa abría
  // la operación sin una queja: -500 TM de urea, y toda la columna vertebral
  // —etapas, documentos, costeo— cuelga de ahí.
  //
  // No es cuestión de magnitud ni de unidad: una cantidad negativa no tiene
  // lectura legítima en ninguna unidad. Tampoco cero: una operación de cero
  // toneladas no es una operación, es un borrador que va a ocupar un
  // consecutivo y a aparecer en los tableros como carga real.
  //
  // La cantidad SÍ puede faltar —una operación puede abrirse antes de saber
  // el tonelaje definitivo— y eso se conserva: lo que no puede es venir y ser
  // imposible.
  if (quantity !== undefined && quantity !== null && quantity !== "") {
    // ─── GOS-194 · Y TAMPOCO SE MIRABA LA AMBIGÜEDAD ────────────────────────
    //
    // El defecto 38 cerró la cantidad negativa y la de cero. Faltaba la que es
    // peor de las tres porque NO se ve: `Number("1.500")` es 1,5, así que una
    // operación de mil quinientas toneladas se abría con una y media, pasaba
    // las dos validaciones de arriba —es finita y es mayor que cero— y de ahí
    // cuelga toda la columna vertebral: etapas, documentos, costeo y tableros,
    // todos coherentes con la milésima parte de la carga.
    //
    // Una cantidad negativa se nota en el primer tablero. Ésta no se nota en
    // ninguno, porque cuadra consigo misma.
    if (cifras.numeroAmbiguo(quantity)) {
      return { ok: false, error: "QUANTITY_AMBIGUOUS", value: String(quantity),
               detail: `"${quantity}" se puede leer de dos maneras —mil ` +
                       `quinientas o una y media— y de esta cantidad cuelga ` +
                       `toda la operación. Escríbala sin separador de miles y ` +
                       `con punto decimal: 1500 o 1500.5.` };
    }
    const q = Number(quantity);
    if (!Number.isFinite(q)) {
      return { ok: false, error: "QUANTITY_NOT_A_NUMBER", value: quantity,
               detail: `"${quantity}" no es una cantidad. Escríbala como 500 o 500.5.` };
    }
    if (q <= 0) {
      return { ok: false, error: "QUANTITY_NOT_POSITIVE", value: q,
               detail: `La cantidad es ${q}. Una operación necesita una cantidad ` +
                       `mayor que cero, o ninguna si todavía no se conoce.` };
    }
  }

  // ─── DEFECTO 49 · Volver atrás y reenviar abría dos expedientes ───────────
  //
  // Dos envíos idénticos creaban dos operaciones con consecutivos distintos,
  // cada una con sus ocho etapas y sus dieciocho evidencias. La segunda se
  // quedaba ABIERTA para siempre en el panorama, trabada por evidencia que
  // nadie va a aportar a un expediente que no sabe que existe, y sumando en
  // todo informe que cuente operaciones abiertas.
  //
  // AVISA Y NO BLOQUEA, como recomendó la auditoría: que existan dos
  // operaciones iguales del mismo cliente el mismo día es posible —dos
  // embarques, dos buques—; lo que no debería es que se abran sin que nadie lo
  // mencione.
  //
  // POR QUÉ NO USO UNA CLAVE DE IDEMPOTENCIA ACÁ, QUE ES LO QUE HICE EN LA
  // FACTURA
  //
  // En la factura el duplicado cuesta un consecutivo de la DIAN, que solo se
  // devuelve con una nota crédito: ahí hay que IMPEDIRLO, y la clave del
  // formulario lo impide sin confundir dos ventas iguales. Acá el duplicado
  // cuesta un expediente que se puede cerrar, y el daño es que nadie se dé
  // cuenta. Avisar resuelve eso y no estorba al caso legítimo. Si más adelante
  // el formulario manda clave, se puede endurecer.
  const parecidas = db.prepare(`SELECT id, operation_code, opened_at
      FROM operations_spine
     WHERE status = 'ABIERTA'
       AND organization_id IS ?
       AND client_name = ?
       AND product IS ?
       AND (quantity IS ? OR (quantity IS NOT NULL AND ? IS NOT NULL AND quantity = ?))
       -- GOS-45 · Lo mismo que en entityCreate: opened_at va en UTC y el día
       -- de la operación es UTC−5. El aviso de «hay una operación idéntica
       -- abierta hoy» se callaba de 19:00 a medianoche. Sin comillas
       -- invertidas: el SQL va dentro de una plantilla de JavaScript.
       AND ${fecha.diaLocalSql("opened_at")} = ?
     ORDER BY id DESC LIMIT 5`)
    .all(organizationId ?? null, clientName, product ?? null,
         quantity ?? null, quantity ?? null, quantity ?? null, fecha.hoy());

  const code = nextCode(operationKind, organizationId ?? null);
  const id = db.transaction(() => {
    const info = db.prepare(`INSERT INTO operations_spine
      (operation_code, organization_id, operation_kind, business_line, client_name,
       supplier_name, product, quantity, uom, origin_country, destination_country,
       port_code, terminal_id, vessel_name, bl_reference, incoterm, currency,
       owner_id, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, organizationId ?? null,
      operationKind, businessLine ?? null, clientName, supplierName ?? null,
      product ?? null, quantity ?? null, uom || "TM", originCountry ?? null,
      destinationCountry ?? null, portCode ?? null, terminalId ?? null,
      vesselName ?? null, blReference ?? null, incoterm ?? null, currency || "USD",
      ownerId ?? null, userId ?? null);

    const opId = info.lastInsertRowid;
    const cat = db.prepare("SELECT * FROM operation_stage_catalog ORDER BY sequence").all();
    const insStage = db.prepare(`INSERT INTO operation_stages
      (operation_id, stage_code, sequence, name) VALUES (?,?,?,?)`);
    const insEv = db.prepare(`INSERT INTO operation_evidence
      (operation_id, stage_code, evidence_kind, name, mandatory) VALUES (?,?,?,?,?)`);

    for (const s of cat) {
      insStage.run(opId, s.stage_code, s.sequence, s.name);
      for (const e of JSON.parse(s.evidence_json || "[]")) {
        insEv.run(opId, s.stage_code, e.kind, e.name, e.mandatory ? 1 : 0);
      }
    }
    db.prepare(`INSERT INTO operation_log (operation_id, event_kind, detail, user_id)
                VALUES (?,'APERTURA',?,?)`).run(opId, `Operación ${code} abierta`, userId ?? null);
    return opId;
  })();

  return { ok: true, id, operation_code: code,
    ...(parecidas.length ? {
      posible_duplicado: parecidas.map(p => ({ id: p.id, operation_code: p.operation_code })),
      aviso: `Ya hay ${parecidas.length} operación(es) ABIERTA(S) de hoy para este ` +
             `mismo cliente, producto y cantidad: ` +
             `${parecidas.map(p => p.operation_code).join(", ")}. Si se envió el ` +
             `formulario dos veces, cierre o anule ${code}: un expediente abierto ` +
             `que nadie va a atender se queda trabado en el panorama para siempre ` +
             `y suma en todo informe de operaciones en curso.`,
    } : {}) };
}

// Qué falta para cerrar una etapa.
function stageReadiness(operationId, stageCode) {
  const ev = db.prepare(`SELECT * FROM operation_evidence
    WHERE operation_id = ? AND stage_code = ? ORDER BY mandatory DESC, name`)
    .all(operationId, stageCode);
  const missing = ev.filter(e => e.mandatory && !e.provided);
  return {
    evidence: ev,
    total: ev.length,
    provided: ev.filter(e => e.provided).length,
    missing_mandatory: missing,
    can_advance: missing.length === 0,
  };
}

// Avanzar exige que la etapa actual tenga toda su evidencia obligatoria.
function advance({ operationId, userId }) {
  const sc = scopeOf(userId);
  if (!sc.ok) return { ok: false, ...sc };

  const op = db.prepare(
    "SELECT * FROM operations_spine WHERE id = ? AND (? = 1 OR organization_id = ?)")
    .get(operationId, sc.cross, sc.orgId);
  if (!op) return { ok: false, error: "OPERATION_NOT_FOUND" };
  if (op.status !== "ABIERTA") return { ok: false, error: "OPERATION_NOT_OPEN", status: op.status };

  const idx = STAGES.indexOf(op.stage);
  if (idx === -1) return { ok: false, error: "UNKNOWN_STAGE", stage: op.stage };
  if (idx === STAGES.length - 1) {
    return { ok: false, error: "LAST_STAGE",
             detail: "La operación está en la última etapa: use el cierre." };
  }

  const ready = stageReadiness(operationId, op.stage);
  if (!ready.can_advance) {
    return { ok: false, error: "EVIDENCE_MISSING",
             stage: op.stage,
             missing: ready.missing_mandatory.map(m => m.name),
             detail: "No se avanza sin la evidencia obligatoria de la etapa." };
  }

  const next = STAGES[idx + 1];
  db.transaction(() => {
    db.prepare(`UPDATE operation_stages SET status = 'COMPLETADA', completed_at = datetime('now')
                WHERE operation_id = ? AND stage_code = ?`).run(operationId, op.stage);
    db.prepare(`UPDATE operation_stages SET status = 'EN_CURSO', started_at = datetime('now')
                WHERE operation_id = ? AND stage_code = ?`).run(operationId, next);
    db.prepare(`UPDATE operations_spine SET stage = ?, updated_at = datetime('now')
                WHERE id = ? AND (? = 1 OR organization_id = ?)`)
      .run(next, operationId, sc.cross, sc.orgId);
    db.prepare(`INSERT INTO operation_log (operation_id, event_kind, stage_code, detail, user_id)
                VALUES (?,'AVANCE',?,?,?)`).run(operationId, next,
      `De ${op.stage} a ${next}`, userId ?? null);
  })();

  return { ok: true, from: op.stage, to: next };
}

// Registrar evidencia. Puede venir de otro módulo o de un soporte emitido.
// Un identificador que no es texto no se puede enlazar a una consulta:
// better-sqlite3 rechaza listas y objetos con "Too few parameter values were
// provided", que salía como 500. Un campo mal tipado es un 400.
const esTexto = (v) => typeof v === "string" || typeof v === "number";

function provideEvidence({ operationId, stageCode, evidenceKind, sourceModule,
                           sourceEntity, sourceId, issuanceId, userId, notes }) {
  if (!esTexto(stageCode) || !esTexto(evidenceKind)) {
    return { ok: false, error: "STAGE_AND_KIND_REQUIRED",
             detail: "La etapa y el tipo de evidencia deben ser texto." };
  }
  // El alcance, que no estaba. `provideEvidence` no lo comprobaba en ningún
  // momento: con el número de una operación ajena se le podía aportar evidencia
  // y desbloquear su avance. Va PRIMERO porque EVIDENCE_NOT_EXPECTED y
  // ALREADY_PROVIDED ya cuentan qué etapas tiene y qué le falta.
  const sc = scopeOf(userId);
  if (!sc.ok) return { ok: false, ...sc };

  const op = db.prepare(`SELECT status, closed_at FROM operations_spine
    WHERE id = ? AND (? = 1 OR organization_id = ?)`)
    .get(operationId, sc.cross, sc.orgId);
  if (!op) return { ok: false, error: "OPERATION_NOT_FOUND" };

  const e = db.prepare(`SELECT * FROM operation_evidence
    WHERE operation_id = ? AND stage_code = ? AND evidence_kind = ?`)
    .get(operationId, stageCode, evidenceKind);
  if (!e) return { ok: false, error: "EVIDENCE_NOT_EXPECTED",
    detail: `La etapa ${stageCode} no espera evidencia de tipo ${evidenceKind}.` };
  if (e.provided) return { ok: false, error: "ALREADY_PROVIDED" };

  // Defectos 53 y 57, y ahora la respuesta 16: después del cierre solo escribe
  // un superusuario, y cuando lo hace queda marcado. Ver `cierreImpideEscribir`.
  const cierre = cierreImpideEscribir(op, userId, { que: "aportar evidencia" });
  if (cierre.error) return cierre.error;
  const trasCierre = cierre.trasCierre;

  db.transaction(() => {
    // ALCANCE COMPROBADO ARRIBA: la evidencia se trajo por `operationId`, y el
    // expediente se comprobó acotado al comienzo de esta función.
    db.prepare(`UPDATE operation_evidence SET provided = 1, provided_at = datetime('now'),
      provided_by = ?, source_module = ?, source_entity = ?, source_id = ?,
      issuance_id = ?, notes = ? WHERE id = ?`).run(userId ?? null, sourceModule ?? null,
      sourceEntity ?? null, sourceId ?? null, issuanceId ?? null, notes ?? null, e.id);

    db.prepare(`INSERT INTO operation_log
        (operation_id, event_kind, stage_code, detail, user_id)
      VALUES (?,?,?,?,?)`).run(operationId,
      trasCierre ? "EVIDENCIA_TRAS_CIERRE" : "EVIDENCIA",
      stageCode,
      `${evidenceKind} aportada en ${stageCode}` +
        (trasCierre ? ` DESPUÉS del cierre del expediente, por un superusuario` : "") +
        (sourceModule ? ` desde ${sourceModule}` : "") +
        (notes ? `: ${notes}` : ""),
      userId ?? null);
  })();

  const ready = stageReadiness(operationId, stageCode);
  return { ok: true, can_advance: ready.can_advance,
           tras_cierre: trasCierre || undefined,
           aviso: trasCierre
             ? "El expediente estaba CERRADO y esto lo autorizó su condición de " +
               "superusuario. La evidencia quedó marcada como posterior al cierre " +
               "y con su nombre: el margen de esta operación ya se liquidó contra " +
               "lo que había."
             : undefined,
           still_missing: ready.missing_mandatory.map(m => m.name) };
}

// Vincula lo que produce un módulo con la operación.
// ─── GOS-120 · VINCULAR TIENE QUE ESCRIBIR LA COLUMNA DE LA OPERACIÓN ───────
//
// Defecto 17 del informe, y es el que convierte ocho módulos en ocho islas.
//
// El esquema de la columna vertebral le agregó `operation_id` a las tablas de
// cada módulo justamente para esto, y los listados la FILTRAN
// —`GET /control-tower/dispatches?operation_id=…`—. Pero NINGÚN endpoint la
// escribía: `link` registraba la fila en `operation_links` y la columna de la
// pieza se quedaba en nulo, así que el filtro no devolvía nunca nada.
//
// Vincular es el acto que establece la relación. Que la relación quede escrita
// en un sitio y no en el otro es tener media relación: el expediente encuentra
// la pieza y la pieza no encuentra el expediente.
//
// LA LISTA DE TABLAS SE DERIVA DEL ESQUEMA, Y NO ES SOLO POR COMODIDAD
//
// `entity` llega en el CUERPO de la petición. Interpolar ese texto en un SQL
// sería inyección directa, así que la tabla se busca en una lista derivada de
// `sqlite_master` + `PRAGMA table_info`: si el nombre no está ahí, no hay
// consulta. Y derivarla en vez de escribirla a mano es lo que hace que una
// tabla nueva con la columna entre sola, sin que nadie se acuerde.
let _tablasConOperacion = null;
function tablasConOperacion() {
  if (_tablasConOperacion) return _tablasConOperacion;
  const tablas = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  const con = new Set();
  for (const { name } of tablas) {
    // El nombre viene de `sqlite_master`, no del cliente: acá la interpolación
    // es la única forma de leer el esquema y el valor no es del usuario.
    const cols = db.prepare(`PRAGMA table_info(${name})`).all();
    if (cols.some(c => c.name === "operation_id")) con.add(name);
  }
  _tablasConOperacion = con;
  return con;
}

// La columna `operation_id` de la pieza, escrita DENTRO de la transacción del
// vínculo. En dos transacciones puede quedar el vínculo sin la columna —y el
// filtro del módulo sigue sin encontrar nada, que es el defecto 17— o la
// columna sin el vínculo, que es peor: la pieza diría pertenecer a un
// expediente que no la lista.
//
// Va en una función aparte y no dentro de `link` por una razón medida: el
// bloque de treinta líneas empujó el INSERT vecino de `operation_log` fuera de
// la ventana de veinticinco líneas de la detectora de alcance heredado, y la
// consulta salió marcada teniendo el filtro al lado. Es la CUARTA vez en este
// proyecto —GOS-98, el kardex de GOS-108 y el cruce de GOS-114—, así que esta
// vez el código largo sale del medio en vez de acortar el comentario.
// ─── GOS-157 · La pieza y el expediente son de la MISMA empresa ─────────────
//
// Las dos consultas de abajo llevan el nombre de la tabla en una variable, y
// por eso eran invisibles para las detectoras de fuga: `tablasDe(sql)` extrae
// el nombre con `(?:FROM|UPDATE)\s+([a-zA-Z_]...)` y ante `FROM ${entity}` no
// extrae nada. Buscaban `WHERE id = ?` y nada más.
//
// Con eso, la empresa A vinculaba a su expediente una pieza de B y le ESCRIBÍA
// `operation_id` en la fila. El expediente de A —que es lo que se presenta—
// citaba una pieza ajena, y B perdía la suya: la guarda de «una pieza
// pertenece a UNA operación» le contestaba «ya pertenece a la operación N»,
// con el número de expediente de A dentro del mensaje.
//
// LA INVARIANTE NO ES «LA PIEZA ES DEL ACTOR»
//
// Mi primera versión la acotaba al actor, y eso dejaba al operador de
// plataforma metiendo la pieza de B en el expediente de A, porque él cruza la
// frontera a propósito. Cruzar es permiso para VER las dos empresas, no
// licencia para mezclar sus expedientes: una vez mezclados, ninguna de las dos
// tiene un expediente defendible. La regla vale para todos.
//
// LAS TABLAS SIN COLUMNA DE EMPRESA SE SALTAN, Y SE DERIVAN DEL ESQUEMA
//
// Trece de las treinta y cinco tablas con `operation_id` no tienen
// `organization_id`: son las hijas del propio expediente —`operation_stages`,
// `operation_log`, `operation_links`— y tablas sin noción de empresa, que se
// acotan por el expediente y no por sí mismas. La lista se saca con `PRAGMA`
// como la de arriba, porque una lista a mano se desincroniza y este sistema ya
// pagó eso.
let _tablasConEmpresa = null;
function tablasConEmpresa() {
  if (_tablasConEmpresa) return _tablasConEmpresa;
  const con = new Set();
  for (const t of tablasConOperacion()) {
    // El nombre viene de `sqlite_master` a través de `tablasConOperacion`, no
    // del cliente.
    if (db.prepare(`PRAGMA table_info(${t})`).all()
          .some(c => c.name === "organization_id")) con.add(t);
  }
  _tablasConEmpresa = con;
  return con;
}

function apuntarLaPieza(entity, entityId, operationId, organizationIdDelExpediente) {
  if (!tablasConOperacion().has(entity)) return;

  // UNA SOLA CONSULTA, ACOTADA. Mi primera versión preguntaba primero por la
  // empresa y después por la existencia, y con eso una pieza que NO EXISTE
  // recibía «no es de la misma empresa que el expediente»: una afirmación
  // sobre una fila que no está, y además la confirmación de que ese id existe
  // en alguna parte. Lo destapó `func-coherencia`, que vincula el id 999999.
  //
  // Acá se pregunta una sola cosa —«hay una pieza con este id al alcance de
  // este expediente»— y la respuesta es la misma en los dos casos, como el 404
  // del resto del sistema: un error distinto para «existe pero es de otra
  // empresa» es un buscador de ids ajenos.
  const conEmpresa = tablasConEmpresa().has(entity);
  const actual = conEmpresa
    ? db.prepare(`SELECT operation_id FROM ${entity}
                   WHERE id = ? AND organization_id IS ?`)
        .get(entityId, organizationIdDelExpediente ?? null)
    : db.prepare(`SELECT operation_id FROM ${entity} WHERE id = ?`).get(entityId);

  if (!actual) {
    throw new PiezaInexistente(
      `No existe ${entity} #${entityId} al alcance de este expediente, así que ` +
      `no hay nada que vincular. Si la pieza existe, revise que sea de la misma ` +
      `empresa: una pieza de otra empresa dentro de este expediente lo vuelve ` +
      `indefendible para las dos.`,
      "PIEZA_INEXISTENTE");
  }
  // Una pieza pertenece a UNA operación. Repuntarla en silencio la movería de
  // expediente, y el anterior se quedaría citando algo que ya no es suyo.
  if (actual.operation_id != null && Number(actual.operation_id) !== Number(operationId)) {
    throw new PiezaInexistente(
      `${entity} #${entityId} ya pertenece a la operación ${actual.operation_id}. ` +
      `Una pieza no se mueve de expediente vinculándola a otro: desvincúlela ` +
      `primero, o revise si es la pieza correcta.`, "PIEZA_DE_OTRA_OPERACION");
  }
  // ALCANCE COMPROBADO ARRIBA: mismo id que la guarda de misma empresa acabó de
  // comprobar, en la misma función y sin consulta intermedia que lo cambie.
  db.prepare(`UPDATE ${entity} SET operation_id = ? WHERE id = ?`)
    .run(operationId, entityId);
}

function link({ operationId, moduleCode, entity, entityId, reference, userId }) {
  // Las tres columnas del vínculo son NOT NULL. Sin esta validación un cuerpo
  // incompleto llegaba al INSERT y la restricción salía como 500: el cliente
  // recibía "error interno" cuando lo que faltaba era un campo suyo.
  if (!esTexto(moduleCode) || !esTexto(entity)) {
    return { ok: false, error: "MODULE_AND_ENTITY_REQUIRED",
             detail: "El vínculo necesita el módulo y la entidad como texto." };
  }
  // `Number([])` es 0, así que no basta con convertir: hay que exigir que el
  // valor llegue como número o como texto numérico.
  const eid = esTexto(entityId) ? Number(entityId) : NaN;
  if (!Number.isInteger(eid) || eid <= 0) {
    return { ok: false, error: "ENTITY_ID_REQUIRED",
             detail: "El vínculo necesita el identificador numérico de la pieza vinculada." };
  }
  entityId = eid;

  const sc = scopeOf(userId);
  if (!sc.ok) return { ok: false, ...sc };

  // GOS-157 · `organization_id` entra al SELECT porque la pieza se compara
  // contra la empresa DEL EXPEDIENTE, no contra la del actor.
  const op = db.prepare(
    "SELECT id, status, closed_at, organization_id FROM operations_spine WHERE id = ? AND (? = 1 OR organization_id = ?)")
    .get(operationId, sc.cross, sc.orgId);
  if (!op) return { ok: false, error: "OPERATION_NOT_FOUND" };

  // Defecto 54 · lo mismo que el 53, en `link`, y con la misma regla de la
  // respuesta 16. Yo había escrito que acá bloquear sería «aún menos
  // defendible» porque vincular no cambia las cifras. El dueño no hizo esa
  // distinción, y tiene razón en no hacerla: un vínculo nuevo cambia QUÉ
  // CONTIENE el expediente cerrado, y el expediente es lo que se presenta. La
  // puerta del superusuario atiende igual el caso legítimo.
  const cierre = cierreImpideEscribir(op, userId, { que: "vincular una pieza" });
  if (cierre.error) return cierre.error;
  const trasCierre = cierre.trasCierre;

  let yaEstaba = false;
  try {
    db.transaction(() => {
      db.prepare(`INSERT INTO operation_links
        (operation_id, module_code, entity, entity_id, reference, linked_by)
        VALUES (?,?,?,?,?,?)`).run(operationId, moduleCode, entity, entityId,
        reference ?? null, userId ?? null);

      // GOS-120 · La columna de la pieza. Ver `tablasConOperacion`.
      apuntarLaPieza(entity, entityId, operationId, op.organization_id);

      if (trasCierre) {
        // El alcance se deriva OTRA VEZ junto a esta consulta, por lo mismo que
        // lo hace `recordWeights` con su evento: no se confía en la
        // comprobación de treinta líneas más arriba. Hoy no es alcanzable —un
        // proceso, better-sqlite3 síncrono— y se vuelve alcanzable con
        // PostgreSQL y dos peticiones a la vez, que es cuando una línea de
        // bitácora podría quedar escrita sobre un expediente que ya no es de
        // quien escribe.
        const scLog = scopeOf(userId);
        const suyo = db.prepare(
          "SELECT 1 FROM operations_spine WHERE id = ? AND (? = 1 OR organization_id = ?)")
          .get(operationId, scLog.cross ? 1 : 0, scLog.orgId);
        if (!suyo) throw new PiezaInexistente(
          "El expediente dejó de estar al alcance de quien vincula.",
          "OPERATION_NOT_FOUND");
        db.prepare(`INSERT INTO operation_log
            (operation_id, event_kind, detail, user_id)
          VALUES (?,'VINCULO_TRAS_CIERRE',?,?)`).run(operationId,
          `${moduleCode}/${entity} #${entityId} vinculado DESPUÉS del cierre ` +
          `por un superusuario` +
            (reference ? ` (${reference})` : ""),
          userId ?? null);
      }
    })();
  } catch (e) {
    // Vincular dos veces lo mismo no es un error: es el doble clic. Devuelve el
    // vínculo que ya estaba y NO escribe una segunda línea en la bitácora, que
    // es lo que convertiría un doble clic en dos hechos distintos.
    if (e instanceof PiezaInexistente) return { ok: false, error: e.error, detail: e.detail };
    if (String(e.message).includes("UNIQUE")) yaEstaba = true;
    else throw e;
  }
  if (yaEstaba) return { ok: true, already_linked: true };

  return { ok: true, already_linked: false,
           tras_cierre: trasCierre || undefined,
           aviso: trasCierre
             ? "El expediente estaba CERRADO. El vínculo se registró y quedó " +
               "marcado como posterior al cierre."
             : undefined };
}

// El expediente: todo lo que la operación produjo, de todos los módulos.
function dossier(operationId, userId) {
  const sc = scopeOf(userId);
  if (!sc.ok) return null;  // sin alcance no hay expediente

  const op = db.prepare(
    "SELECT * FROM operations_spine WHERE id = ? AND (? = 1 OR organization_id = ?)")
    .get(operationId, sc.cross, sc.orgId);
  if (!op) return null;

  const stages = db.prepare(
    "SELECT * FROM operation_stages WHERE operation_id = ? ORDER BY sequence").all(operationId);
  const evidence = db.prepare(
    "SELECT * FROM operation_evidence WHERE operation_id = ? ORDER BY stage_code").all(operationId);

  const byStage = stages.map(s => {
    const ev = evidence.filter(e => e.stage_code === s.stage_code);
    const missing = ev.filter(e => e.mandatory && !e.provided);
    return { ...s, evidence: ev, missing_mandatory: missing.length,
             complete: missing.length === 0 };
  });

  const totalMandatory = evidence.filter(e => e.mandatory).length;
  const providedMandatory = evidence.filter(e => e.mandatory && e.provided).length;

  return {
    operation: op,
    stages: byStage,
    links: db.prepare(
      "SELECT * FROM operation_links WHERE operation_id = ? ORDER BY linked_at").all(operationId),
    log: db.prepare(
      "SELECT * FROM operation_log WHERE operation_id = ? ORDER BY id DESC LIMIT 50").all(operationId),
    progress_pct: totalMandatory > 0
      ? Number((providedMandatory / totalMandatory * 100).toFixed(1)) : null,
    mandatory_total: totalMandatory,
    mandatory_provided: providedMandatory,
    current_stage_ready: stageReadiness(operationId, op.stage).can_advance,
  };
}

// Cerrar exige que TODAS las etapas tengan su evidencia obligatoria.
function close({ operationId, userId, userRole }) {
  const sc = scopeOf(userId);
  if (!sc.ok) return { ok: false, ...sc };

  const op = db.prepare(
    "SELECT * FROM operations_spine WHERE id = ? AND (? = 1 OR organization_id = ?)")
    .get(operationId, sc.cross, sc.orgId);
  if (!op) return { ok: false, error: "OPERATION_NOT_FOUND" };
  if (op.status === "CERRADA") return { ok: false, error: "ALREADY_CLOSED" };
  if (op.stage !== "CIERRE") return { ok: false, error: "NOT_IN_FINAL_STAGE", stage: op.stage };

  const pending = db.prepare(`SELECT stage_code, name FROM operation_evidence
    WHERE operation_id = ? AND mandatory = 1 AND provided = 0`).all(operationId);
  if (pending.length) {
    return { ok: false, error: "EVIDENCE_MISSING",
             missing: pending.map(p => `${p.stage_code}: ${p.name}`),
             detail: "El expediente no se cierra incompleto." };
  }

  if (op.created_by === userId && userRole !== "SUPER_ADMIN") {
    return { ok: false, error: "SELF_CLOSE_FORBIDDEN",
             detail: "Quien abre la operación no la cierra: el margen necesita revisión independiente." };
  }

  db.transaction(() => {
    db.prepare(`UPDATE operations_spine SET status = 'CERRADA', closed_at = datetime('now'),
      updated_at = datetime('now')
      WHERE id = ? AND (? = 1 OR organization_id = ?)`)
      .run(operationId, sc.cross, sc.orgId);
    db.prepare(`UPDATE operation_stages SET status = 'COMPLETADA', completed_at = datetime('now')
      WHERE operation_id = ? AND stage_code = 'CIERRE'`).run(operationId);
    db.prepare(`INSERT INTO operation_log (operation_id, event_kind, detail, user_id)
      VALUES (?,'CIERRE','Expediente cerrado',?)`).run(operationId, userId ?? null);
  })();

  return { ok: true, operation_code: op.operation_code };
}

// Panorama: dónde está atascada cada operación.
function overview(userId) {
  const sc = scopeOf(userId);
  if (!sc.ok) return [];  // sin alcance no se devuelve nada, nunca todo

  const ops = db.prepare(
    `SELECT * FROM operations_spine
      WHERE status = 'ABIERTA' AND (? = 1 OR organization_id = ?)`)
    .all(sc.cross, sc.orgId);
  return ops.map(o => {
    const r = stageReadiness(o.id, o.stage);
    return {
      id: o.id, operation_code: o.operation_code, client_name: o.client_name,
      product: o.product, stage: o.stage, opened_at: o.opened_at,
      blocked: !r.can_advance,
      missing: r.missing_mandatory.map(m => m.name),
      days_open: Math.floor(
        (Date.now() - new Date(`${String(o.opened_at).slice(0, 10)}T00:00:00Z`)) / 86400000),
    };
  }).sort((a, b) => b.days_open - a.days_open);
}

module.exports = {
  STAGES, OPERATION_KINDS, nextCode, open, stageReadiness, advance,
  provideEvidence, link, dossier, close, overview,
};
