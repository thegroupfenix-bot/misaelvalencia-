const express = require("express");
const fechaLocal = require("../utils/fechaLocal");
const db = require("../db/database");
const consecutivo = require("../services/consecutivo");
const { bitacora } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { ensureFinanceSchema } = require("../utils/financeSchema");
const M = require("../services/money");
const cifras = require("../utils/cifras");
const ds = require("../services/dataScope");
const tenant = require("../services/tenantScope");

const router = express.Router();
ensureFinanceSchema(db);
router.use(authenticate);

function totalsByCurrency(rows, field) {
  return rows.reduce((totals, row) => {
    const currency = row.currency || "USD";
    totals[currency] = (totals[currency] || 0) + (Number(row[field]) || 0);
    return totals;
  }, {});
}

const DOCUMENT_TYPES = new Set(["PROFORMA", "COMMERCIAL_INVOICE"]);
// GOS-96 · Para qué se emite el documento (respuesta 17).
const PURPOSES = new Set(["VENTA", "ANTICIPO", "SALDO"]);
const INCOTERMS = new Set(["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"]);

// GOS-24 · Las guardas de endpoint pasan al eje aditivo, con sus niveles
// conservados. Ver la tabla y el motivo en db/schema/permissionAxis.js.
const verFin    = requirePermOrLevel("finance", "VER_CONSOLIDADO",     60);
const verBasico = requirePermOrLevel("finance", "VER",     42);
const crearDoc  = requirePermOrLevel("finance", "CREAR",   42);
const crearEnte = requirePermOrLevel("finance", "CREAR_ENTE",   70);
const emitir    = requirePermOrLevel("finance", "APROBAR", 60);
const anular    = requirePermOrLevel("finance", "ANULAR",  60);

// GOS-34 · `financeManager` ahora pregunta por el ALCANCE DE DATOS.
//
// Antes mezclaba dos cosas en un número: el nivel 70 decidía a la vez «trabaja
// en finanzas» y «ve los documentos de los demás». Se lo pregunté al dueño y
// confirmó que son distintas.
//
// No cabían en el eje de acciones —sus seis verbos no incluyen «ve los
// registros ajenos»— y conflictuarlo con VER habría hecho que conceder acceso a
// la pantalla de finanzas diera de paso las facturas de toda la empresa.
//
// NADIE PIERDE NADA: sin concesión explícita el alcance sigue saliendo del
// nivel 70, igual que antes. La concesión SUMA.
function financeManager(user) {
  return ds.veTodo(user, "finance");
}

function canReadDocument(user, document) {
  return financeManager(user) || Number(document.created_by) === Number(user.id);
}

// ─── GOS-109 · El alcance de empresa, que es OTRO eje ───────────────────────
//
// `canReadDocument` decide si quien pregunta ve los documentos DE LOS DEMÁS, y
// eso es el eje de alcance de datos dentro de una empresa. No dice nada sobre
// de QUÉ empresa son, y por eso el auditor de seguridad pudo leer, emitir y
// anular la factura de otra empresa del grupo: era gerente financiero de la
// suya, y `financeManager` devolvía verdadero.
//
// Los dos ejes conviven y hacen falta los dos: el de empresa decide sobre qué
// datos, el de alcance decide sobre cuáles de esos datos.
//
// Falla cerrado, igual que en compras: en una ruta no hay llamada interna sin
// usuario, hay un usuario mal configurado, y traducirlo a `1=1` lo dejaría
// viendo la facturación entera del grupo.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  return { ok: true, sql: f.sql || "1=1", params: f.args || [],
           organizationId: f.crossOrg ? null : f.args[0] };
}

function empresaDestino(req) {
  const s = tenant.scope(req.user);
  if (!s.ok) return { ok: false, error: s.error, detail: s.detail };
  if (s.crossOrg) {
    const pedida = Number(req.body?.organization_id);
    if (!Number.isInteger(pedida) || pedida <= 0) {
      return { ok: false, error: "ORGANIZACION_DESTINO_REQUERIDA",
        detail: "Un operador de plataforma cruza empresas, así que tiene que " +
                "decir en cuál se emite esto: mande organization_id." };
    }
    return { ok: true, organizationId: pedida };
  }
  return { ok: true, organizationId: s.organizationId };
}

function rowWithLines(document) {
  if (!document) return null;
  const lines = db.prepare(`
    SELECT line_no, description, quantity, unit, unit_price_minor, line_total_minor,
           hs_code, country_of_origin, packages, gross_weight_kg, net_weight_kg
    FROM commercial_document_lines WHERE commercial_document_id = ? ORDER BY line_no
  `).all(document.id);
  // GOS-95 · Los campos de proyecto viajan CON el documento y no por una
  // consulta aparte: una ruta que hay que acordarse de llamar es una ruta que
  // la pantalla de impresión va a olvidar, y entonces la proforma del cliente
  // sale sin los datos del proyecto que el dueño pidió que llevara.
  const project_fields = db.prepare(`
    SELECT field_no, label, kind, text_value, number_value, amount_minor, currency_code
    FROM commercial_document_project_fields
    WHERE commercial_document_id = ? ORDER BY field_no`).all(document.id);
  // ─── GOS-112 · UN DOCUMENTO DE TOTAL CERO SE DICE, NO SE BLOQUEA ──────────
  //
  // Con la cantidad ya exigida positiva, la única forma de llegar a total cero
  // es un precio unitario de cero, y eso TIENE un caso legítimo en exportación:
  // la muestra sin valor comercial, que viaja con factura comercial a valor
  // cero o a valor estadístico.
  //
  // Bloquearlo sería fijar una regla de negocio que el dueño no ha dicho, y él
  // pidió expresamente que no se asuman. Dejarlo pasar en silencio tampoco
  // sirve: un total cero por un precio mal capturado es una factura que el
  // cliente no paga y que en aduana no declara valor.
  //
  // Así que el documento lo LLEVA ESCRITO, en la respuesta y por tanto en la
  // pantalla y en la impresión. Y la pregunta está en
  // docs/PREGUNTAS_ABIERTAS.md: si una muestra sin valor comercial debe
  // declararse como tal, el sistema lo exige el día que él lo diga.
  // ─── GOS-127 · El membrete que el documento lleva ─────────────────────────
  //
  // Si está EMITIDO, el de la foto: es el que salió impreso y el que el cliente
  // tiene. Si es borrador, el de la sede hoy, porque es con el que se va a
  // emitir. La respuesta DICE de dónde salió, que es lo que permite explicar
  // por qué dos facturas de la misma sede tienen direcciones distintas.
  const emitido = document.lifecycle_status !== "DRAFT";
  // La sede se lee acotada por la EMPRESA DEL DOCUMENTO. `rowWithLines` no
  // recibe usuario, así que el alcance sale del propio documento, que ya vino
  // acotado: sin esto, un documento cuyo `legal_entity_id` apuntara a otra
  // empresa mostraría el membrete ajeno. Lo marcó la detectora de fugas.
  const sede = emitido ? null : db.prepare(
    `SELECT legal_name, tax_id, address, city, phone, email, tax_regime,
            billing_authorization, zone_code
       FROM legal_entities WHERE id = ? AND organization_id = ?`)
    .get(document.legal_entity_id, document.organization_id);
  const membrete = emitido
    ? { legal_name: document.issuer_legal_name, tax_id: document.issuer_tax_id,
        address: document.issuer_address, city: document.issuer_city,
        phone: document.issuer_phone, email: document.issuer_email,
        tax_regime: document.issuer_tax_regime,
        billing_authorization: document.issuer_billing_authorization,
        zone_code: document.issuer_zone_code, origen: "EMISION" }
    : { ...(sede || {}), origen: "SEDE_HOY" };

  // Lo que falta del membrete se NOMBRA. El dueño pidió los seis campos
  // —razón social, NIT, dirección, teléfono, régimen y resolución— y tres
  // llegaron en nulo porque yo no los sé. Un membrete con un teléfono
  // inventado es peor que uno incompleto: el incompleto se nota y se corrige,
  // el inventado se imprime y se manda al cliente.
  const ESPERADOS = {
    legal_name: "la razón social", tax_id: "el NIT", address: "la dirección",
    phone: "el teléfono", tax_regime: "el régimen tributario",
    billing_authorization: "la resolución o autorización de facturación",
  };
  const faltan = Object.entries(ESPERADOS)
    .filter(([k]) => !membrete[k]).map(([, texto]) => texto);

  const totalCero = Number(document.total_minor) === 0;
  return { ...document,
    fiscal_notice: "Documento comercial no fiscal. No reemplaza una factura electrónica ni tributaria.",
    membrete,
    ...(faltan.length
      ? { membrete_incompleto: faltan,
          aviso_membrete:
            `El membrete de este documento no tiene ${faltan.join(", ")}. ` +
            `No se rellena con datos inventados: complételo en la sede ` +
            `(PATCH /finance/legal-entities/:id) antes de emitir, porque un ` +
            `documento que sale sin la resolución de facturación o con una ` +
            `dirección equivocada es el que el cliente archiva.` }
      : {}),
    ...(totalCero ? { aviso_total_cero:
      "Este documento tiene total CERO. Es legítimo para una muestra sin valor " +
      "comercial; si no es ese el caso, el precio unitario quedó mal capturado " +
      "y el cliente no va a pagar nada." } : {}),
    lines, project_fields };
}

function nextDocumentNumber(type) {
  const sequence = db.prepare(
    "UPDATE doc_id_sequences SET last_seq = last_seq + 1 WHERE type = ? RETURNING last_seq"
  ).get(type);
  if (!sequence) throw new Error(`Secuencia no disponible para ${type}`);
  const prefix = type === "PROFORMA" ? "GOS-PI" : "GOS-CI";
  // GOS-64 · El año de la serie, del día de la OPERACIÓN y no de `getUTCFullYear`.
  // Es el consecutivo de los documentos comerciales: el 31 de diciembre después
  // de las 19:00 de Bogotá salía con el año entrante.
  return `${prefix}-${consecutivo.anioDeLaSerie()}-${String(sequence.last_seq).padStart(6, "0")}`;
}

// ─── GOS-95 · «Agregar información del proyecto: textos, cifras, valores» ────
//
// Valida la lista abierta de campos de proyecto de la respuesta 17. Cada campo
// trae su ETIQUETA y su CLASE, y se guarda en el tipo que le corresponde.
//
// POR QUÉ UN VALOR NO SE GUARDA COMO TEXTO
//
// Sería lo fácil: una columna de texto y adentro «1.250,50». Y entonces la
// cifra que el cliente ve en la proforma no es sumable, no se puede comparar
// con el anticipo que respalda, y el día que alguien la lea con `Number()` dará
// 1,25 o NaN según cómo se escribió. Es el defecto que el motor de dinero
// existe para no repetir, así que un VALOR pasa por él y se guarda en unidades
// menores con su moneda, igual que el resto de este módulo.
//
// Una CIFRA no es dinero —toneladas, contenedores, días— así que NO pasa por el
// exponente de ninguna moneda: se guarda como texto decimal exacto, que es la
// misma decisión que ya tomaron las cantidades de las líneas.
function validateProjectFields(fields, currency = "USD") {
  if (fields === undefined || fields === null) return [];
  if (!Array.isArray(fields)) throw new Error("project_fields debe ser una lista.");
  const CLASES = new Set(["TEXTO", "CIFRA", "VALOR"]);
  return fields.map((f, i) => {
    const n = i + 1;
    if (!f || typeof f !== "object") throw new Error(`El campo ${n} del proyecto no es un objeto.`);
    const label = String(f.label ?? "").trim();
    // Una etiqueta vacía deja un dato que nadie puede interpretar: un número
    // suelto en la proforma del cliente sin decir de qué es.
    if (!label) throw new Error(`El campo ${n} del proyecto requiere etiqueta.`);
    const kind = String(f.kind ?? "").toUpperCase();
    if (!CLASES.has(kind)) {
      throw new Error(`El campo ${n} del proyecto («${label}») debe ser TEXTO, CIFRA o VALOR.`);
    }
    if (kind === "TEXTO") {
      const v = String(f.value ?? "").trim();
      if (!v) throw new Error(`El campo ${n} del proyecto («${label}») está vacío.`);
      return { field_no: n, label, kind, text_value: v,
               number_value: null, amount_minor: null, currency_code: null };
    }
    if (kind === "CIFRA") {
      // Se lee con el motor para rechazar lo ilegible, y se GUARDA el texto
      // decimal: una cifra de proyecto puede tener más decimales que una
      // moneda y redondearla al exponente del dólar la cambiaría.
      //
      // ES `parseDecimal` Y NO `parseRate`, Y ESO FUE UN DEFECTO MÍO.
      //
      // La primera versión de esto usaba `parseRate` porque ya leía
      // «12.500,75» con la convención correcta. Pero `parseRate` lee una TASA
      // DE CAMBIO y por eso rechaza el cero y los negativos: una tasa en cero
      // es una división por cero esperando a ocurrir. Una cifra de proyecto no
      // tiene esa regla —«días de demora: 0» es un dato legítimo, «variación:
      // -3» también— y el mensaje habría sido absurdo: «una tasa de cambio
      // debe ser mayor que cero» en un campo que dice «Toneladas».
      //
      // Lo vi probando el lector con valores de borde antes de empujar. La
      // corrección fue separar en el motor lo que de verdad se comparte —leer
      // el texto— de lo que es propio de una tasa.
      // ─── LA CIFRA AMBIGUA SE RECHAZA, COMO LA CANTIDAD DE LA LÍNEA ──────
      //
      // Defecto 44, y la misma razón: «una cantidad no tiene moneda con la que
      // resolver la ambigüedad». «12.500» puede ser doce mil quinientos o doce
      // con cinco, y un funcionario colombiano que llena una proforma en
      // dólares escribe «12.500» toneladas queriendo decir doce mil
      // quinientas. Leído con la convención del dólar sería 12,5: la proforma
      // sale por la milésima parte y cuadra consigo misma.
      //
      // Entre adivinar y pedir que la reescriban, se pide. Un VALOR sí admite
      // el formato local, porque es dinero y su moneda resuelve la ambigüedad.
      if (cifras.numeroAmbiguo(f.value)) {
        throw new Error(`La cifra "${f.value}" del campo ${n} del proyecto ` +
          `(«${label}») se puede leer de dos maneras y no hay moneda con la que ` +
          `decidir: escríbala sin separador de miles y con punto decimal ` +
          `(12500 o 12500.75). Un campo de VALOR sí admite el formato local, ` +
          `porque la moneda lo resuelve.`);
      }
      let leida;
      try { leida = M.parseDecimal(f.value, { convention: "USD" }); }
      catch { leida = { ok: false }; }
      if (!leida?.ok) {
        throw new Error(`El campo ${n} del proyecto («${label}») no se puede leer ` +
                        `como cifra: llegó "${f.value}".`);
      }
      return { field_no: n, label, kind, text_value: null,
               number_value: String(leida.value), amount_minor: null, currency_code: null };
    }
    // ─── VALOR: DINERO, Y LLEGA EN UNIDADES MENORES ENTERAS ───────────────
    //
    // ESTO CORRIGE UN DEFECTO QUE INTRODUJE YO, Y LO MEDÍ ANTES DE EMPUJAR.
    //
    // Mi primera versión aceptaba el importe como TEXTO —«1.250,50»— y lo leía
    // acá con el motor de dinero. Parecía una comodidad. Lo que hacía era
    // poner un SEGUNDO LECTOR del mismo texto, porque la pantalla ya lo lee
    // con `frontend/src/money.js` para avisar antes de guardar. Y los dos
    // lectores NO coinciden:
    //
    //   «12.500» en un documento en dólares
    //       pantalla  → 12.500,00   (tres dígitos no caben en los decimales
    //                                del dólar, así que el punto agrupa miles)
    //       servidor  → 12,50       (con la convención del dólar el punto es
    //                                el separador decimal)
    //
    // Mil veces de diferencia, en silencio, con la pantalla mostrando una
    // cifra y el documento guardando otra. Y yo había escrito en el código de
    // la pantalla, de mi puño, que «dos lectores del mismo texto son dos
    // resultados el día que uno cambie». El día era el mismo.
    //
    // LA CORRECCIÓN NO ES ARREGLAR UNO DE LOS DOS LECTORES: ES NO TENER DOS.
    //
    // Y este módulo ya había tomado esa decisión en todas partes:
    // `unit_price_minor`, `freight_minor` e `insurance_minor` llegan en
    // unidades menores ENTERAS, convertidas por quien captura. El importe de
    // un campo de proyecto es dinero igual que esos, así que llega igual. Una
    // excepción «por comodidad» en el campo nuevo es lo que vuelve dos
    // convenciones un sistema.
    //
    // Una CIFRA sí sigue llegando como texto, y es coherente: no es dinero, no
    // tiene exponente, y es exactamente lo que ya hace `quantity` en las
    // líneas de este mismo documento —con el mismo rechazo de la cifra
    // ambigua—.
    const moneda = String(f.currency_code ?? currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(moneda)) {
      throw new Error(`El campo ${n} del proyecto («${label}») tiene una moneda ` +
                      `inválida: "${f.currency_code}".`);
    }
    const menores = f.amount_minor ?? f.value;
    if (!Number.isSafeInteger(Number(menores)) || String(menores).trim() === "") {
      throw new Error(`El importe del campo ${n} del proyecto («${label}») debe ` +
        `llegar en unidades menores enteras —centavos— como el resto de los ` +
        `importes de este documento, y llegó "${f.amount_minor ?? f.value}". ` +
        `Quien captura hace la conversión, para que no haya dos lecturas del ` +
        `mismo texto.`);
    }
    return { field_no: n, label, kind, text_value: null, number_value: null,
             amount_minor: Number(menores), currency_code: moneda };
  });
}

function validateLines(lines, currency = "USD") {
  if (!Array.isArray(lines) || !lines.length) throw new Error("Se requiere al menos una línea comercial.");
  return lines.map((line, index) => {
    if (!line || typeof line.description !== "string" || !line.description.trim()) {
      throw new Error(`La línea ${index + 1} requiere descripción.`);
    }
    if (typeof line.quantity !== "string" && typeof line.quantity !== "number") {
      throw new Error(`La línea ${index + 1} requiere cantidad.`);
    }
    if (!line.unit || !Number.isSafeInteger(line.unit_price_minor) || line.unit_price_minor < 0) {
      throw new Error(`La línea ${index + 1} requiere unidad y precio entero en unidades menores.`);
    }
    // ─── GOS-112 · UNA CANTIDAD ES UNA MAGNITUD ─────────────────────────────
    //
    // Lo midió el auditor adversario y era peor de lo que decía su informe: con
    // `quantity: "-10"` el documento entraba con 201 y **total negativo**
    // —medido: −480.000 unidades menores— y con `quantity: "0"` entraba con
    // total cero. También pasaba una factura de dos líneas que se anulaban
    // entre sí.
    //
    // UNA FACTURA NEGATIVA NO ES UNA FACTURA
    //
    // Es una nota crédito, que es OTRO documento con otra numeración y otro
    // tratamiento ante la DIAN. Y una factura comercial negativa presentada en
    // aduana no significa nada: el valor en aduana es la base del arancel.
    //
    // Esto NO es una regla de negocio que yo esté fijando: una cantidad
    // embarcada es una magnitud física, y «menos diez toneladas» no es un
    // embarque. Lo mismo que el neto mayor que el bruto de más abajo.
    //
    // El precio unitario ya se exigía no negativo desde antes; faltaba la
    // cantidad, que es el otro factor del producto.
    // Se lee con la convención de la MONEDA del documento, que es la misma con
    // la que `M.lineTotal` lee esta misma casilla unas líneas más abajo. Dos
    // lecturas distintas de la misma casilla es el defecto 44, ya cerrado, y no
    // se vuelve a abrir acá: lo que se comprueba es el SIGNO, y el signo no
    // depende de la convención de separadores.
    const cant = M.parseDecimal(line.quantity, { convention: currency });
    if (!cant.ok) {
      throw new Error(`La línea ${index + 1} tiene una cantidad ilegible: ` +
        `${cant.detail || cant.error}`);
    }
    if (!(Number(cant.value) > 0)) {
      throw new Error(
        `La línea ${index + 1} declara una cantidad de ${line.quantity}. Una ` +
        `cantidad embarcada es una magnitud: no puede ser cero ni negativa. ` +
        `Si lo que quiere es descontar, eso es una NOTA CRÉDITO y es otro ` +
        `documento; una factura comercial con total negativo no significa nada ` +
        `en aduana, donde el valor es la base del arancel.`);
    }

    // El total de la línea lo CALCULA el servidor, no lo acepta del cliente.
    //
    // Antes llegaba del navegador y solo se comprobaba que fuera un entero no
    // negativo: nadie verificaba que fuera precio por cantidad. Veinticinco
    // toneladas a 420,00 son 10.500,00, y el documento guardaba un centavo
    // con subtotal y total coherentes con la cifra falsa. Quien lo revisara
    // vería un documento consistente consigo mismo.
    //
    // Se recalcula con el motor de dinero, en aritmética entera, y si el
    // cliente mandó otra cosa se rechaza en lugar de sobrescribir en
    // silencio: una diferencia aquí es un defecto del cliente o un intento de
    // manipulación, y las dos merecen enterarse.
    const calculado = M.toMinor(M.lineTotal({
      unitPrice: M.toDecimal(M.fromMinor(line.unit_price_minor, currency)),
      quantity: line.quantity,
      currency,
    }));

    if (line.line_total_minor !== undefined && line.line_total_minor !== null
        && Number(line.line_total_minor) !== calculado) {
      throw new Error(
        `La línea ${index + 1} dice ${line.line_total_minor} y el cálculo da ${calculado} ` +
        `(${line.quantity} × ${line.unit_price_minor}). El total de la línea lo calcula el servidor.`);
    }

    // ─── DEFECTO 32 · El neto no puede ser mayor que el bruto ───────────────
    //
    // Los dos pesos se guardaban tal como llegaban, sin compararse. Una línea
    // con 25.000 kg de bruto y 25.400 de neto declara 400 kg de carga que
    // pesan menos que el envase que los contiene.
    //
    // No es un detalle de pantalla: estos dos números van a la factura
    // comercial y al manifiesto. La aduana de destino compara bruto y neto
    // como primera verificación, y un neto mayor que el bruto es motivo de
    // devolución del embarque. El sistema no decía nada.
    //
    // Es física, no una regla de negocio: el bruto incluye al neto por
    // definición. Permitir que sean IGUALES sí es legítimo —carga a granel sin
    // envase, donde la tara es cero— así que la comparación es estrictamente
    // mayor.
    const bruto = line.gross_weight_kg;
    const neto  = line.net_weight_kg;
    for (const [campo, valor] of [["gross_weight_kg", bruto], ["net_weight_kg", neto]]) {
      if (valor === undefined || valor === null || valor === "") continue;
      const n = Number(valor);
      if (!Number.isFinite(n) || n < 0) {
        throw new Error(
          `La línea ${index + 1} tiene ${campo} = ${JSON.stringify(valor)}, ` +
          `que no es un peso en kilos.`);
      }
    }
    if (bruto !== undefined && bruto !== null && bruto !== "" &&
        neto !== undefined && neto !== null && neto !== "" &&
        Number(neto) > Number(bruto)) {
      throw new Error(
        `La línea ${index + 1} declara un neto de ${neto} kg sobre un bruto de ` +
        `${bruto} kg. El bruto incluye al neto, así que no puede ser menor: ` +
        `la aduana de destino devuelve el embarque por esto.`);
    }

    return { ...line, quantity: String(line.quantity), line_total_minor: calculado };
  });
}

// ─── GET /finance/summary — dashboard financiero ──────────────────────────────
router.get("/summary", verFin, (req, res) => {
  try {
    // GOS-233 · El tablero sumaba el valor de TODOS los documentos del grupo:
    // una empresa veía cuánto cotiza y factura la otra. El filtro de
    // operaciones ya se puso en GOS-228; el de documentos faltaba porque la
    // tabla todavía no tenía columna de empresa.
    const fd = filtro(req);
    if (!fd.ok) return res.status(403).json({ error: fd.error, detail: fd.detail });
    const docs = db.prepare(`
      SELECT type, status, total_value, currency, created_at, client, destination, agent
      FROM documents WHERE total_value IS NOT NULL AND ${fd.sql}
    `).all(...fd.params);

    // GOS-228 · El tablero sumaba el valor de contrato de TODAS las empresas
    // del grupo: una empresa veía cuánto factura la otra, que es el dato con
    // el que se negocia.
    const fo = filtro(req);
    if (!fo.ok) return res.status(403).json({ error: fo.error, detail: fo.detail });
    const ops = db.prepare(`
      SELECT status, contract_value, currency, created_at, destination_country
      FROM operations WHERE contract_value IS NOT NULL AND ${fo.sql}
    `).all(...fo.params);

    const docTotalsByCurrency = totalsByCurrency(docs, "total_value");
    const opTotalsByCurrency  = totalsByCurrency(ops, "contract_value");

    const byType = {};
    docs.forEach(d => {
      if (!byType[d.type]) byType[d.type] = { count: 0, byCurrency: {} };
      byType[d.type].count++;
      const currency = d.currency || "USD";
      byType[d.type].byCurrency[currency] = (byType[d.type].byCurrency[currency] || 0) + (Number(d.total_value) || 0);
    });

    const byStatus = {};
    ops.forEach(o => {
      if (!byStatus[o.status]) byStatus[o.status] = { count: 0, byCurrency: {} };
      byStatus[o.status].count++;
      const currency = o.currency || "USD";
      byStatus[o.status].byCurrency[currency] = (byStatus[o.status].byCurrency[currency] || 0) + (Number(o.contract_value) || 0);
    });

    const recent = db.prepare(`
      SELECT id, type, status, total_value, currency, client, agent, created_at
      FROM documents WHERE ${fd.sql} ORDER BY created_at DESC LIMIT 10
    `).all(...fd.params);

    res.json({ docTotalsByCurrency, opTotalsByCurrency, byType, byStatus, recent });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// ─── GET /finance/invoices — tabla de facturas/valores por operación ──────────
router.get("/invoices", verFin, (req, res) => {
  try {
    const fi = filtro(req, "o");
    if (!fi.ok) return res.status(403).json({ error: fi.error, detail: fi.detail });
    const rows = db.prepare(`
      SELECT o.id AS operation_id, o.status, o.contract_value, o.currency,
             o.destination_country, o.created_at,
             u.name AS agent_name,
             c.name AS client_name
      FROM operations o
      LEFT JOIN users u ON u.id = o.assigned_agent
      LEFT JOIN clients c ON c.id = o.client_id
      WHERE ${fi.sql}
      ORDER BY o.created_at DESC
    `).all(...fi.params);
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Legal entities for commercial documents. These are not tax registrations.
// ─── GOS-57 · La tabla de monedas, servida ──────────────────────────────────
//
// EL DEFECTO QUE ESTO CIERRA
//
// `services/money.js` tiene la tabla de monedas con DOS exponentes por moneda,
// y el comentario explica bien por qué son dos:
//
//   `exponent` es cuántos decimales tiene la unidad menor para el cálculo y el
//   almacenamiento. `displayExponent` es cuántos se MUESTRAN, que no siempre
//   es lo mismo: el peso colombiano se calcula con dos decimales porque un
//   precio por kilo los necesita, pero se factura y se muestra sin centavos,
//   porque en Colombia no circulan.
//
// El frontend no conocía esa tabla, así que mostraba el dinero dividiendo por
// 100 a mano -`p.amount_minor / 100` en `ModulePanels.jsx`-. Eso asume dos
// decimales para TODA moneda. Con una moneda de cero decimales mostraría la
// centésima parte del importe, y GLV cotiza en varias monedas.
//
// POR QUÉ SE SIRVE Y NO SE COPIA
//
// Copiar la tabla al frontend es la salida obvia y es el problema de las siete
// copias de la condición de vigencia otra vez: dos tablas de monedas se
// separan, y la que se queda atrás es la que redondea mal una factura.
//
// Sirviéndola, la pantalla no puede tener una idea distinta del exponente que
// el motor que calcula. Es la misma decisión que GOS-50 con las listas
// cerradas de hallazgos.
router.get("/currencies", verBasico, (_req, res) => {
  try {
    res.json({ ok: true, default: M.DEFAULT_CURRENCY, currencies: M.CURRENCIES });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/legal-entities", verBasico, (req, res) => {
  try {
    // GOS-109 · La sede también se acota. Ya tenía columna de organización
    // desde GOS-95 —las tres sedes sembradas apuntan a las tres empresas del
    // grupo— y nadie la leía: el desplegable mostraba las tres a todo el
    // mundo, así que una empresa podía emitir su proforma con la razón social
    // y el NIT de otra.
    const f = filtro(req);
    if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
    res.json(db.prepare(`SELECT id, legal_name, country_code, tax_id, address, active
      FROM legal_entities WHERE active=1 AND ${f.sql} ORDER BY legal_name`).all(...f.params));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── GOS-127 · POR QUÉ EL MEMBRETE SE FOTOGRAFÍA AL EMITIR ──────────────────
//
// El documento guardaba solo `legal_entity_id` y el membrete se leía de la sede
// al imprimir. Así que corregir la dirección o el teléfono de una sede
// reescribía el membrete de TODAS las facturas que esa sede emitió, incluidas
// las que el cliente ya tiene en PDF con otros datos.
//
// Es la regla que el dueño pidió —«lo emitido no cambia cuando cambia la
// plantilla»— y la misma que ya rige en el tarifario portuario: toda
// liquidación guarda copia de la tarifa con que se calculó.
//
// En BORRADOR no se copia: un borrador todavía se va a emitir con lo que la
// sede diga ese día.
//
// La nota vive acá y en la emisión queda una línea, porque un comentario largo
// dentro de la transacción empuja el UPDATE fuera de la ventana de la detectora
// de alcance. Es la quinta vez en esta sesión que me pasa; esta vez salió el
// texto en lugar de volver a derivar el filtro.

// ─── GOS-127 · Completar la identidad de una sede ───────────────────────────
//
// Hace falta porque las tres sedes se siembran con lo que el sistema SABE —razón
// social, NIT, país, moneda y zona, derivados de la empresa del grupo— y los
// tres campos que yo no sé quedan en nulo: teléfono, régimen tributario y
// resolución de facturación.
//
// Sin esta ruta, la única forma de completarlos sería crear la sede de nuevo, y
// eso duplicaría la sede sembrada: exactamente el defecto de las dos nociones de
// «la empresa» que ya costó un ciclo.
//
// NO se puede cambiar la razón social ni el NIT por acá, y es a propósito: los
// dos vienen de `organizations`, que es donde el grupo define quién es cada
// empresa. Cambiarlos en la sede dejaría dos verdades sobre el mismo hecho.
router.patch("/legal-entities/:id(\\d+)", crearEnte, (req, res) => {
  try {
    const f = filtro(req);
    if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
    const sede = db.prepare(
      `SELECT * FROM legal_entities WHERE id = ? AND ${f.sql}`)
      .get(Number(req.params.id), ...f.params);
    if (!sede) return res.status(404).json({ error: "Sede no encontrada." });

    const CAMPOS = ["phone", "email", "city", "tax_regime",
                    "billing_authorization", "zone_code", "port_code",
                    "working_currency", "address"];
    const cambios = [], valores = [];
    for (const c of CAMPOS) {
      if (!(c in (req.body || {}))) continue;
      const v = req.body[c];
      cambios.push(`${c} = ?`);
      // Un texto vacío BORRA el campo en vez de guardar "". Una cadena vacía en
      // el membrete imprime una línea en blanco donde debería ir el teléfono, y
      // nadie nota que falta.
      valores.push(v === null || String(v).trim() === "" ? null : String(v).trim());
    }
    if (!cambios.length) {
      return res.status(400).json({ error: "No llegó ningún campo que cambiar.",
        campos: CAMPOS });
    }
    if (req.body?.working_currency) {
      // La moneda se valida contra el motor de dinero y no contra una lista
      // propia: una segunda lista de monedas es cómo se separa de la que
      // calcula.
      try { M.currencyInfo(req.body.working_currency); }
      catch { return res.status(400).json({
        error: `La moneda "${req.body.working_currency}" no está registrada en el sistema.` }); }
    }

    // El alcance se deriva OTRA VEZ junto a la consulta que escribe. Entre la
    // lectura de arriba y esta línea hay cuarenta líneas de validación, y la
    // detectora de alcance pide que el filtro se vea en el sitio: tiene razón,
    // y es la quinta vez que me lo dice en esta sesión. Acá el código largo no
    // se puede sacar —es la validación de los campos— así que se vuelve a
    // derivar, que es lo que hace `transition` con su evento.
    const fw = filtro(req);
    if (!fw.ok) return res.status(403).json({ error: fw.detail, code: fw.error });
    db.prepare(`UPDATE legal_entities SET ${cambios.join(", ")}
       WHERE id = ? AND ${fw.sql}`).run(...valores, sede.id, ...fw.params);

    const actual = db.prepare(
      `SELECT * FROM legal_entities WHERE id = ? AND ${f.sql}`)
      .get(sede.id, ...f.params);
    bitacora(req, { action: "LEGAL_ENTITY_UPDATED", username: req.user.username,
                    docId: String(sede.id), ip: req.ip || "" });
    return res.json({ ok: true, entity: actual,
      // Lo ya emitido no cambia: la foto del membrete quedó en cada documento
      // al emitirse. Se dice acá porque es la pregunta que alguien se hace
      // justo después de corregir una dirección.
      aviso: "Los documentos YA EMITIDOS conservan el membrete con el que " +
             "salieron: esta corrección aplica a los que se emitan desde ahora." });
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
});

router.post("/legal-entities", crearEnte, (req, res) => {
  const { legal_name, country_code, tax_id = null, address = null } = req.body || {};
  if (!legal_name || !/^[A-Za-z]{2}$/.test(String(country_code || ""))) {
    return res.status(400).json({ error: "legal_name y country_code ISO de dos letras son obligatorios." });
  }
  try {
    const destino = empresaDestino(req);
    if (!destino.ok) return res.status(403).json({ error: destino.detail, code: destino.error });
    const result = db.prepare(`INSERT INTO legal_entities (legal_name, country_code, tax_id, address, created_by, organization_id) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(legal_name.trim(), country_code.toUpperCase(), tax_id || null, address || null, req.user.id, destino.organizationId);
    const entity = db.prepare("SELECT * FROM legal_entities WHERE id=? AND organization_id=?")
      .get(result.lastInsertRowid, destino.organizationId);
    bitacora(req, {
      action: 'LEGAL_ENTITY_CREATED',
      username: req.user.username,
      docId: String(entity.id),
      ip: req.ip || ""
    });
    res.status(201).json(entity);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ─── Commercial documents. Values are stored as integer minor units, never REAL.
router.get("/commercial-documents", verBasico, (req, res) => {
  try {
    const f = filtro(req, "d");
    if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
    // El filtro de empresa va SIEMPRE; el de autor se suma cuando quien
    // pregunta no es gerente financiero. Son dos ejes y los dos se aplican.
    const mio = financeManager(req.user) ? "" : " AND d.created_by = ?";
    const docs = db.prepare(`
      SELECT d.*, e.legal_name, e.country_code AS legal_entity_country, c.name AS client_name
      FROM commercial_documents d
      JOIN legal_entities e ON e.id=d.legal_entity_id
      JOIN clients c ON c.id=d.client_id
      WHERE ${f.sql}${mio} ORDER BY d.created_at DESC
    `).all(...f.params, ...(financeManager(req.user) ? [] : [req.user.id]));
    res.json(docs.map(rowWithLines));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/commercial-documents/:id", verBasico, (req, res) => {
  try {
    const f = filtro(req, "d");
    if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
    const document = db.prepare(`
      SELECT d.*, e.legal_name, e.country_code AS legal_entity_country, c.name AS client_name
      FROM commercial_documents d JOIN legal_entities e ON e.id=d.legal_entity_id
      JOIN clients c ON c.id=d.client_id WHERE d.id=? AND ${f.sql}
    `).get(req.params.id, ...f.params);
    if (!document) return res.status(404).json({ error: "Documento comercial no encontrado." });
    if (!canReadDocument(req.user, document)) return res.status(403).json({ error: "Acceso denegado." });
    return res.json(rowWithLines(document));
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/commercial-documents", crearDoc, (req, res) => {
  try {
    const body = req.body || {};
    const type = String(body.document_type || "").toUpperCase();
    const language = String(body.language || "es").toLowerCase();
    const currency = String(body.currency_code || "").toUpperCase();
    if (!DOCUMENT_TYPES.has(type)) return res.status(400).json({ error: "document_type debe ser PROFORMA o COMMERCIAL_INVOICE." });
    if (!["es", "en"].includes(language)) return res.status(400).json({ error: "language debe ser es o en." });
    // ─── GOS-96 · El anticipo NO se cobra con factura comercial ─────────────
    //
    // > «Así no emitimos factura final para los anticipos: emitimos proforma.»
    //
    // Es la frase que explica para qué pidió el generador, y la única parte de
    // ella que se puede volver una comprobación. Sin esto nada impedía emitir
    // una FACTURA COMERCIAL por el anticipo, que es exactamente lo que él no
    // quiere, y el documento ni distinguía un caso del otro.
    const purpose = String(body.purpose || "VENTA").toUpperCase();
    if (!PURPOSES.has(purpose)) {
      return res.status(400).json({
        error: `purpose debe ser VENTA, ANTICIPO o SALDO. Llegó "${body.purpose}".` });
    }
    if (purpose === "ANTICIPO" && type !== "PROFORMA") {
      return res.status(400).json({
        error: "Un anticipo se cobra con PROFORMA, no con factura comercial: para " +
               "los anticipos no se emite factura final. Cambie el tipo a PROFORMA, " +
               "o el propósito a VENTA si esto no es un anticipo." });
    }
    if (!/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: "currency_code debe ser ISO 4217 de tres letras." });
    if (!Number.isInteger(body.legal_entity_id) || !Number.isInteger(body.client_id)) {
      return res.status(400).json({ error: "legal_entity_id y client_id son obligatorios." });
    }
    if (body.incoterm && !INCOTERMS.has(String(body.incoterm).toUpperCase())) {
      return res.status(400).json({ error: "Incoterm inválido." });
    }
    // GOS-109 · La empresa que emite se resuelve ACÁ, antes de la primera
    // comprobación que la necesita. Mi primera versión la declaraba más abajo
    // —junto a la validación de líneas— y la sede ya la usaba: 400 con
    // «Cannot access 'destino' before initialization» en toda emisión de
    // proforma. Lo atraparon quince pruebas del generador de proforma al
    // primer intento.
    const destino = empresaDestino(req);
    if (!destino.ok) return res.status(403).json({ error: destino.detail, code: destino.error });
    // La sede tiene que ser de la empresa que emite: sin esto, la proforma de
    // una empresa del grupo sale con la razón social y el NIT de otra, que es
    // el documento con el que un cliente paga.
    const entity = db.prepare(
      "SELECT id FROM legal_entities WHERE id=? AND active=1 AND organization_id=?")
      .get(body.legal_entity_id, destino.organizationId);
    const client = db.prepare("SELECT id FROM clients WHERE id=? AND active=1").get(body.client_id);
    if (!entity || !client) return res.status(400).json({ error: "Entidad legal o cliente activo no encontrado." });
    if (body.operation_id) {
      // La operación tiene que ser DE ESTA EMPRESA: sin el filtro, se emitía
      // una proforma contra la operación de otra empresa del grupo, y el
      // documento habría quedado atado a un negocio ajeno.
      const fop = filtro(req);
      if (!fop.ok) return res.status(403).json({ error: fop.error, detail: fop.detail });
      const operation = db.prepare(`SELECT id, client_id FROM operations
        WHERE id = ? AND ${fop.sql}`).get(body.operation_id, ...fop.params);
      if (!operation || Number(operation.client_id) !== Number(body.client_id)) {
        return res.status(400).json({ error: "La operación debe existir y pertenecer al cliente seleccionado." });
      }
    }
    const lines = validateLines(body.lines, body.currency_code || "USD");
    // GOS-95 · Se valida ANTES de abrir la transacción, como las líneas: un
    // campo de proyecto ilegible no debe gastar un consecutivo de documento.
    const projectFields = validateProjectFields(body.project_fields, currency);
    const freight = Number.isSafeInteger(body.freight_minor) && body.freight_minor >= 0 ? body.freight_minor : 0;
    const insurance = Number.isSafeInteger(body.insurance_minor) && body.insurance_minor >= 0 ? body.insurance_minor : 0;
    // Suma exacta: son enteros, pero el motor comprueba además el desborde
    // del entero seguro en lugar de dejar que se degrade en silencio.
    const subtotal = M.toMinor(M.sum(
      lines.map(l => M.fromMinor(l.line_total_minor, body.currency_code || "USD")),
      body.currency_code || "USD"));
    if (!Number.isSafeInteger(subtotal + freight + insurance)) throw new Error("Total fuera del rango seguro.");
    const create = db.transaction(() => {
      const documentNumber = nextDocumentNumber(type);
      const result = db.prepare(`
        INSERT INTO commercial_documents
        (document_number, document_type, legal_entity_id, client_id, operation_id, language, currency_code,
         incoterm, origin_country, destination_country, payment_terms, issue_date, due_date,
         subtotal_minor, freight_minor, insurance_minor, total_minor, project_name,
         purpose, created_by, organization_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(documentNumber, type, body.legal_entity_id, body.client_id, body.operation_id || null, language, currency,
        body.incoterm ? String(body.incoterm).toUpperCase() : null, body.origin_country || null,
        body.destination_country || null, body.payment_terms || null, body.issue_date || fechaLocal.hoy(),   // GOS-195 · día de la operación
        body.due_date || null, subtotal, freight, insurance, subtotal + freight + insurance,
        body.project_name ? String(body.project_name).trim() : null, purpose, req.user.id,
        destino.organizationId);
      const insertLine = db.prepare(`
        INSERT INTO commercial_document_lines
        (commercial_document_id, line_no, description, quantity, unit, unit_price_minor, line_total_minor,
         hs_code, country_of_origin, packages, gross_weight_kg, net_weight_kg)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      lines.forEach((line, index) => insertLine.run(result.lastInsertRowid, index + 1, line.description.trim(), line.quantity,
        line.unit, line.unit_price_minor, line.line_total_minor, line.hs_code || null, line.country_of_origin || null,
        Number.isInteger(line.packages) ? line.packages : null, line.gross_weight_kg == null ? null : String(line.gross_weight_kg),
        line.net_weight_kg == null ? null : String(line.net_weight_kg)));
      if (projectFields.length) {
        const insField = db.prepare(`INSERT INTO commercial_document_project_fields
          (commercial_document_id, field_no, label, kind, text_value, number_value,
           amount_minor, currency_code)
          VALUES (?,?,?,?,?,?,?,?)`);
        projectFields.forEach(f => insField.run(result.lastInsertRowid, f.field_no,
          f.label, f.kind, f.text_value, f.number_value, f.amount_minor, f.currency_code));
      }
      bitacora(req, {
        action: 'COMMERCIAL_DOCUMENT_CREATED_NON_FISCAL',
        username: req.user.username,
        docId: documentNumber,
        ip: req.ip || ""
      });
      return result.lastInsertRowid;
    });
    const id = create();
    const document = db.prepare(
      "SELECT * FROM commercial_documents WHERE id=? AND organization_id=?")
      .get(id, destino.organizationId);
    return res.status(201).json(rowWithLines(document));
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
});

// Issuing locks commercial content. A fiscal adapter is deliberately out of scope.
router.post("/commercial-documents/:id/issue", emitir, (req, res) => {
  try {
    const f = filtro(req);
    if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
    const issue = db.transaction(() => {
      const document = db.prepare(
        `SELECT * FROM commercial_documents WHERE id=? AND ${f.sql}`)
        .get(req.params.id, ...f.params);
      if (!document) throw new Error("Documento comercial no encontrado.");
      if (document.lifecycle_status !== "DRAFT") throw new Error("Solo un borrador puede emitirse.");
      const lineCount = db.prepare("SELECT COUNT(*) AS count FROM commercial_document_lines WHERE commercial_document_id=?").get(document.id).count;
      if (!lineCount) throw new Error("El documento requiere líneas antes de emitirse.");
      // GOS-127 · La foto del membrete al EMITIR. Ver `fotoDelMembrete`.
      const sede = db.prepare(
        `SELECT legal_name, tax_id, address, city, phone, email, tax_regime,
                billing_authorization, zone_code
           FROM legal_entities WHERE id = ? AND organization_id = ?`)
        .get(document.legal_entity_id, document.organization_id);

      db.prepare(`UPDATE commercial_documents SET lifecycle_status='ISSUED',
          issued_by=?, issued_at=datetime('now'), updated_at=datetime('now'),
          issuer_legal_name=?, issuer_tax_id=?, issuer_address=?, issuer_city=?,
          issuer_phone=?, issuer_email=?, issuer_tax_regime=?,
          issuer_billing_authorization=?, issuer_zone_code=?
        WHERE id=? AND ${f.sql}`)
        .run(req.user.id,
          sede?.legal_name ?? null, sede?.tax_id ?? null, sede?.address ?? null,
          sede?.city ?? null, sede?.phone ?? null, sede?.email ?? null,
          sede?.tax_regime ?? null, sede?.billing_authorization ?? null,
          sede?.zone_code ?? null,
          document.id, ...f.params);
      bitacora(req, {
        action: 'COMMERCIAL_DOCUMENT_ISSUED_NON_FISCAL',
        username: req.user.username,
        docId: document.document_number,
        ip: req.ip || ""
      });
      return document.id;
    });
    const id = issue();
    return res.json(rowWithLines(db.prepare(
      `SELECT * FROM commercial_documents WHERE id=? AND ${f.sql}`).get(id, ...f.params)));
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
});

router.post("/commercial-documents/:id/cancel", anular, (req, res) => {
  const reason = String(req.body?.reason || "").trim();
  if (!reason) return res.status(400).json({ error: "reason es obligatorio para cancelar." });
  try {
    const f = filtro(req);
    if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
    const document = db.prepare(
      `SELECT * FROM commercial_documents WHERE id=? AND ${f.sql}`)
      .get(req.params.id, ...f.params);
    if (!document) return res.status(404).json({ error: "Documento comercial no encontrado." });
    if (document.lifecycle_status === "CANCELLED") return res.status(409).json({ error: "Documento ya cancelado." });
    db.prepare(`UPDATE commercial_documents SET lifecycle_status='CANCELLED', cancelled_by=?, cancelled_at=datetime('now'), cancel_reason=?, updated_at=datetime('now') WHERE id=? AND ${f.sql}`)
      .run(req.user.id, reason, document.id, ...f.params);
    bitacora(req, {
      action: 'COMMERCIAL_DOCUMENT_CANCELLED_NON_FISCAL',
      username: req.user.username,
      docId: document.document_number,
      ip: req.ip || ""
    });
    return res.json(rowWithLines(db.prepare(
      `SELECT * FROM commercial_documents WHERE id=? AND ${f.sql}`).get(document.id, ...f.params)));
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// ─── GET /finance/by-country — agrupado por país destino ─────────────────────
router.get("/by-country", verFin, (req, res) => {
  try {
    // GOS-65 · LA SUMA SE HACE EN UNIDADES MENORES, NO EN SQL
    //
    // Acá había un `SUM(contract_value)` con `roundAggregate` aplicado después,
    // y un comentario que decía que eso le ponía el redondeo que le faltaba.
    //
    // LA RAZÓN REAL, Y NO ES LA QUE CREÍ AL EMPEZAR
    //
    // Primero escribí que el paliativo —redondear el resultado de `SUM()`— no
    // servía. Lo medí y era FALSO: SQLite 3.45 suma con compensación de Kahan, la
    // deriva no pasa de 1,5e-5 ni con cien mil términos de siete cifras, y el
    // redondeo la recupera en todos los casos que probé. El paliativo aguantaba.
    //
    // Lo que sí justifica sacar la suma de SQL son dos cosas concretas:
    //
    //   1. DEPENDE DE LA COMPENSACIÓN DE SQLITE, que es una garantía de ESTE
    //      motor y de esta versión. La migración a PostgreSQL está en la cola de
    //      trabajo, y allí `SUM(double precision)` NO compensa: la deriva crece
    //      con el número de términos y puede pasar del medio centavo.
    //
    //   2. El valor queda EXACTO antes de cualquier comparación, no solo al
    //      mostrarlo. Un tope que decide si se acredita más de lo facturado no
    //      debería depender de que alguien se acuerde de redondear antes.
    //
    // O sea: no arreglé un error de plata que estuviera saliendo hoy. Quité una
    // dependencia de una garantía del motor de base de datos antes de cambiarlo.
    //
    // Lo que SÍ estaba bien y se conserva: agrupa POR MONEDA, así que nunca
    // suma dólares con pesos. Eso es lo que hace que la suma por grupo tenga
    // sentido, y es más importante que el redondeo.
    const fp = filtro(req);
    if (!fp.ok) return res.status(403).json({ error: fp.error, detail: fp.detail });
    const filas = db.prepare(`
      SELECT destination_country AS country, currency, contract_value
      FROM operations
      WHERE contract_value IS NOT NULL AND ${fp.sql}
    `).all(...fp.params);

    const porGrupo = new Map();
    for (const f of filas) {
      const clave = `${f.country ?? ""}|${f.currency ?? ""}`;
      if (!porGrupo.has(clave)) {
        porGrupo.set(clave, { country: f.country, currency: f.currency,
                              operations: 0, valores: [] });
      }
      const g = porGrupo.get(clave);
      g.operations++;
      g.valores.push(f.contract_value);
    }

    const salida = [...porGrupo.values()].map(g => ({
      country: g.country, currency: g.currency, operations: g.operations,
      // Cada grupo se suma con SU moneda. Una moneda desconocida no se
      // adivina: `sumRates` decide con el exponente que corresponda y, si no
      // la conoce, lo dice en vez de inventar dos decimales.
      total_value: M.toDecimal(M.sumRates(g.valores, g.currency || "USD", 2)),
    })).sort((a, b) => b.total_value - a.total_value);

    res.json(salida);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
