"use strict";
// Facturación electrónica — numeración, estados y conciliación.
//
// Reglas que protegen contra sanción:
//
//   El consecutivo lo asigna el ERP dentro de una transacción. Si lo asignan
//   el ERP y el proveedor a la vez, se duplica o se salta, y un hueco en la
//   numeración es sancionable.
//
//   Una factura rechazada por la DIAN consume su consecutivo. Hay que corregir
//   y emitir uno nuevo, nunca reusar el rechazado.
//
//   No existe anular. Se corrige con nota crédito que referencia el documento
//   original. Por eso este módulo no expone ninguna operación de anulación.
//
//   El XML firmado se guarda aquí. La obligación de conservarlo cinco años es
//   del facturador, no del proveedor tecnológico.

const crypto = require("node:crypto");
const db = require("../db/database");
const fecha = require("../utils/fechaLocal");
const cifras = require("../utils/cifras");
const contingencia = require("./feContingencia");

// ─── GOS-93 · CUÁNTOS DÍAS HACIA ADELANTE SE ADMITE UNA FECHA DE EMISIÓN ────
//
// CERO. Y el cero lo decidió el dueño, no yo:
//
// > «Generación y transmisión inmediata: el mismo día en que ocurre la venta o
// >  la prestación.»                                           (respuesta 17)
//
// ESTO CORRIGE UN VALOR QUE YO HABÍA PUESTO EN UNO
//
// El defecto 36 de la auditoría dejó el margen en un día, y el único argumento
// para ese uno era una frase de la propia auditoría: «hay facturación con fecha
// del último día del mes emitida el día anterior». Eso describía lo que la
// operación HACÍA, no lo que debía hacer, y yo lo tomé por regla. La respuesta
// 17 lo descarta expresamente, así que el caso que sostenía el uno ya no
// sostiene nada y el margen baja a cero.
//
// Lo escribo así, nombrando mi propio valor anterior, porque el cambio no se
// entiende leyendo solo el número nuevo.
//
// SE LEE EN CADA LLAMADA Y NO UNA VEZ AL CARGAR EL MÓDULO
//
// Antes era una constante resuelta al arrancar. Con el margen en cero eso
// habría vuelto INALCANZABLE el aviso de fecha futura —el camino de avisar sin
// bloquear— y el código muerto es el defecto que más veces hemos pagado acá:
// nadie puede comprobar si una rama sigue funcionando. Leyéndolo en cada
// llamada, la palanca es de verdad una palanca: si la operación necesita
// adelanto, se sube y el aviso vuelve a existir. Y tiene prueba.
const diasFuturoMax = () => {
  const v = Number(process.env.FE_DIAS_FUTURO_MAX);
  return Number.isFinite(v) && v >= 0 ? v : 0;
};

// ─── GOS-35 · QUIÉN ASIGNA EL NÚMERO DE LA FACTURA ──────────────────────────
//
// LO QUE EL DUEÑO ACLARÓ
//
//   «Nosotros no solicitaremos resolución ante la DIAN para facturar. Debes
//    comprender: una cosa es seguir la norma, otra es que no vamos a registrar
//    un programa de facturación. Debemos contratar uno que ya esté licenciado
//    ante la DIAN, por eso la API: así nuestros datos migran a su formato para
//    emitir facturas.»
//
// EN QUÉ ME EQUIVOQUÉ YO
//
// En `docs/SOPORTES_LEGALES_Y_FACTURACION.md` escribí que «la resolución es de
// GLV, no del proveedor», y confundí dos cosas distintas:
//
//   · HABILITAR UN SOFTWARE propio ante la DIAN —convertirse en facturador con
//     desarrollo informático propio—, que es lo que GLV NO va a hacer y por eso
//     contrata un proveedor ya licenciado.
//   · La RESOLUCIÓN DE NUMERACIÓN, que es otro trámite.
//
// Las junté en una sola afirmación y por eso sonaba a que le estaba discutiendo
// una decisión que ya estaba bien tomada. La decisión del dueño es la correcta
// y es la que menos riesgo tiene: GOS prepara los datos, el proveedor emite.
//
// LA CONSECUENCIA TÉCNICA
//
// En modo PROVEEDOR, GOS NO reserva ni asigna consecutivos. Guarda el número
// que el proveedor devuelve. Asignar uno propio en ese modo sería peor que no
// asignar nada: dos numeraciones paralelas que nadie puede conciliar.
//
// POR QUÉ ES UN MODO Y NO UN BORRADO
//
// La maquinaria de resoluciones y rangos no se arranca por tres razones:
//
//   1. Si algún día GLV tramita resolución propia —o una empresa del grupo ya
//      la tiene— vuelve a hacer falta, y reconstruirla costaría más que
//      conservarla apagada.
//   2. El rango y la vigencia del PROVEEDOR también se agotan y vencen, y
//      tener dónde anotarlos permite avisar antes de que rechace una factura.
//   3. Arrancar código que funciona para cumplir una instrucción que se puede
//      cumplir con una bandera es dañar lo que funciona.
// ─── GOS-150 · El plazo de pago que el dueño acordó ─────────────────────────
//
// Su respuesta C4: «90 días máximo normal, pero hay casos de 120 días». Son
// DATOS del negocio y no constantes inventadas: salen de lo que él dijo, y por
// eso están acá con su cita y no escondidos en una comparación.
//
// GOS-179 · Y ahora viven en `services/plazosAcordados.js`, porque la pantalla
// de condiciones comerciales también los necesita. Escribirlos dos veces habría
// sido la segunda copia de una regla del dueño, que es exactamente cómo
// nacieron siete defectos de este sistema.
const { PLAZO_NORMAL, PLAZO_EXCEPCIONAL } = require("./plazosAcordados");

const MODO_NUMERACION = (process.env.FE_NUMERACION || "PROVEEDOR").toUpperCase();
const NUMERA_EL_PROVEEDOR = MODO_NUMERACION !== "PROPIA";
const M  = require("./money");
const tenant = require("./tenantScope");

// GOS-85 · El alcance por empresa de la factura electrónica.
const filtroDeUsuario = tenant.filtroDeUsuario;

// La empresa del emisor. `organizationOf` devuelve un OBJETO: pasarlo tal cual
// a un INSERT guardaría «[object Object]», que es el defecto que cometí en
// GOS-70 y cazó una prueba.
// ─── GOS-134 · El régimen de facturación de cada empresa del grupo ──────────
//
// No es una regla de negocio inventada: sale del PAÍS que cada empresa tiene
// registrado en `organizations`, y de un hecho que no requiere decisión —la
// DIAN es la autoridad tributaria colombiana, así que una empresa que no está
// en Colombia no emite factura electrónica ante ella—.
//
// Lo que NO afirma es qué debería hacer esa empresa en su lugar: para Brasil
// eso es NF-e y está preguntado; para Miami, pendiente de la respuesta del
// dueño. Por eso el texto dice qué hay que confirmar, no qué hacer.
function avisoDeRegimen(organizationId) {
  if (organizationId == null) return null;
  const o = db.prepare("SELECT code, name, country FROM organizations WHERE id = ?")
              .get(organizationId);
  if (!o || !o.country || String(o.country).toUpperCase() === "CO") return null;
  return `${o.name} (${o.code}) está registrada en ${o.country}, así que NO ` +
         `factura ante la DIAN: este documento usa la vía colombiana ` +
         `—resolución, CUFE y estados de la DIAN— y no se va a transmitir. ` +
         `Confirme el régimen de esa empresa antes de entregarlo al cliente.`;
}

function organizacionDeEmisor(userId) {
  // GOS-87 · Igual que en el resto: el cuerpo está en `tenantScope`.
  //
  // Y acá importa más que en otros sitios, porque las TRES empresas facturan
  // distinto: Colombia por la DIAN, Miami fuera de ella y Brasil con NF-e.
  // Una factura que cae en la empresa equivocada cae en el régimen equivocado.
  if (!userId) return tenant.organizacionFundadora();
  return tenant.organizationOf({ id: userId })?.organizationId
      ?? tenant.organizacionFundadora();
}

// ─── GOS-132 · `NOMINA_ELECTRONICA` SALE DE LA LISTA, Y POR QUÉ ─────────────
//
// Estaba aceptado como tipo válido y NADA más: la cadena aparecía UNA sola vez
// en todo el repositorio, justo acá. Ni una ruta, ni una prueba, ni la
// pantalla la usaban, y el módulo no tiene una línea de contenido de nómina
// —empleado, periodo, devengados, deducciones—, que es de lo que ese documento
// se compone ante la DIAN.
//
// Así que el sistema ACEPTABA crear un «soporte de pago de nómina electrónica»
// que pasaba la validación, se numeraba, se le calculaba la huella de
// integridad y quedaba guardado sin un solo dato de nómina. Quien lo emitiera
// creería que cumplió, y lo que tendría es un documento vacío con número
// propio consumido de la serie.
//
// Un tipo aceptado y no implementado es PEOR que uno ausente: el ausente se
// rechaza con un error claro y se nota el mismo día. Este decía «sí».
//
// Se quita en vez de construirse porque la nómina electrónica es un documento
// de la DIAN con su propio régimen —y el dueño todavía no dijo si la empresa
// la transmite ni con qué proveedor—, así que construirla ahora sería inventar
// reglas. Queda nombrada en la tabla de `docs/SOPORTES_LEGALES_Y_FACTURACION.md`
// con el motivo, y el día que se construya vuelve a la lista con su contenido.
//
// Se midió que no rompe nada: la cadena no tiene un solo llamador en el
// repositorio, frontend incluido.
const DOC_TYPES = ["FACTURA_VENTA", "NOTA_CREDITO", "NOTA_DEBITO",
                   "DOCUMENTO_SOPORTE"];

// Estados finales: no admiten más transiciones.
const STATUS = {
  BORRADOR:        ["NUMERADO"],
  NUMERADO:        ["ENVIANDO", "DESCARTADO"],
  ENVIANDO:        ["EN_VALIDACION", "ACEPTADA_DIAN", "RECHAZADA_DIAN", "ERROR_TRANSPORTE"],
  ERROR_TRANSPORTE:["ENVIANDO"],
  EN_VALIDACION:   ["ACEPTADA_DIAN", "RECHAZADA_DIAN"],
  ACEPTADA_DIAN:   ["NOTIFICADA"],
  NOTIFICADA:      ["ACUSADA"],
  ACUSADA:         ["ACEPTADA_TACITA", "ACEPTADA_EXPRESA", "RECLAMADA"],
  ACEPTADA_TACITA: [],
  ACEPTADA_EXPRESA:[],
  RECLAMADA:       [],
  RECHAZADA_DIAN:  [],
  DESCARTADO:      [],
};
const FINAL_STATUSES = Object.entries(STATUS).filter(([, v]) => v.length === 0).map(([k]) => k);

const round = (n, d = 2) => Number(Number(n).toFixed(d));

function canTransition(from, to) {
  return (STATUS[from] || []).includes(to);
}

// ─── Numeración ──────────────────────────────────────────────────────────────

// Reserva el siguiente consecutivo dentro de una transacción. Devuelve el
// número reservado; si falla el envío, el número queda consumido igual, que es
// el comportamiento correcto ante la DIAN.
// ─── GOS-133 · DE QUIÉN ES LA RESOLUCIÓN, Y POR QUÉ IMPORTA ACÁ ─────────────
//
// `organizationId` es OPCIONAL y el llamador la pasa. Cuando la pasa, se exige
// que la resolución sea de esa empresa: la DIAN expide la resolución a UN NIT,
// y un número de ese rango gastado por otra empresa es un hueco que el titular
// no puede explicar. Los huecos en la numeración son sancionables.
//
// MEDIDO ANTES DE ESCRIBIR ESTO: con `FE_NUMERACION=PROPIA`, la empresa de
// Brasil numeraba su factura contra la resolución de la DIAN de Colombia y se
// llevaba el número SETP1 del rango colombiano. Sin una palabra de aviso.
//
// Sin `organizationId` se comporta como antes, porque `resolutionHealth` y los
// avisos de rango solo LEEN y no gastan nada.
function reserveNumber(resolutionId, { organizationId = null } = {}) {
  // ALCANCE GLOBAL A PROPOSITO: se lee por id SIN filtro y el titular se
  // compara en la línea siguiente. Filtrar acá daría RESOLUTION_NOT_FOUND
  // —«no existe»— donde lo que pasa es «es de otra empresa», y quien factura
  // se quedaría buscando una resolución que sí existe. La comparación explícita
  // deniega igual y además dice por qué.
  const r = db.prepare("SELECT * FROM fe_resolutions WHERE id = ?").get(resolutionId);
  if (!r) return { ok: false, error: "RESOLUTION_NOT_FOUND" };
  if (organizationId != null && Number(r.organization_id) !== Number(organizationId)) {
    // Una resolución SIN titular tampoco se puede usar, y no es rigor por
    // rigor: el titular es lo único que impide que vuelva a ser un pozo común,
    // así que tolerar el nulo deja la puerta que acabo de cerrar. La migración
    // le pone titular a todas las que ya existen, y `createResolution` se lo
    // pone a las nuevas; una sin él viene de un INSERT a mano.
    return { ok: false, error: "RESOLUCION_DE_OTRA_EMPRESA",
             resolution_no: r.resolution_no,
             titular: r.organization_id ?? null,
             detail: r.organization_id == null
               ? "Esa resolución no tiene empresa titular, así que no se sabe " +
                 "a qué NIT la expidió la DIAN. Hay que asignarla antes de " +
                 "numerar con ella."
               : "Esa resolución la expidió la DIAN a otra empresa del grupo. " +
                 "Numerar con ella le consume un número de SU rango autorizado, " +
                 "y el hueco que queda en la numeración del titular es " +
                 "sancionable." };
  }
  if (!r.active) return { ok: false, error: "RESOLUTION_INACTIVE" };

  // ─── GOS-29 · La vigencia se evalúa donde está la DIAN, no donde está el
  // servidor ────────────────────────────────────────────────────────────────
  //
  // Esto decía `new Date().toISOString().slice(0, 10)`, que es la fecha en
  // UTC. El servidor corre en UTC y la operación está en Bogotá (UTC−5), así
  // que entre las 19:00 y la medianoche —cinco horas de cada día, que son
  // horas de trabajo en un puerto— el servidor ya creía que era mañana.
  //
  // Reproducido con una resolución vigente hasta el 31 de diciembre de 2026:
  //
  //   31-dic-2026 19:30 Bogotá  ->  RESOLUTION_EXPIRED: deja de facturar
  //                                 cuatro horas y media antes
  //   31-dic-2025 19:30 Bogotá  ->  numera SETP1 un día ANTES de entrar en
  //                                 vigencia, que es causal de rechazo DIAN
  //
  // Las dos direcciones son caras, y la segunda es peor: la factura sale, el
  // cliente la recibe, y el rechazo llega después.
  const today = fecha.hoy();
  if (today < r.valid_from) return { ok: false, error: "RESOLUTION_NOT_YET_VALID", valid_from: r.valid_from };
  if (today > r.valid_until) return { ok: false, error: "RESOLUTION_EXPIRED", valid_until: r.valid_until };

  const next = r.current_number + 1;
  if (next > r.number_to) {
    return { ok: false, error: "RANGE_EXHAUSTED", number_to: r.number_to,
             detail: "Solicite una nueva resolución a la DIAN." };
  }

  // GOS-133 · El UPDATE que GASTA el número va acotado, aunque la comprobación
  // de titular esté treinta líneas arriba. Es la sentencia que consume el rango
  // autorizado de una empresa: si algún día alguien mueve la comprobación o
  // añade un camino nuevo a esta función, lo que no puede pasar es que el gasto
  // quede sin acotar. Con `organizationId` nulo se comporta como antes.
  const gasto = organizationId == null
    // ALCANCE GLOBAL A PROPOSITO: la rama sin empresa es la del operador de
    // plataforma, que cruza empresas por una marca explícita en su usuario, y
    // la del llamador interno que no pasa empresa. Acotar acá con un nulo
    // dejaría `organization_id IS NULL`, que no numeraría NINGUNA resolución
    // real y apagaría la facturación entera.
    ? db.prepare("UPDATE fe_resolutions SET current_number = ? WHERE id = ?")
        .run(next, resolutionId)
    : db.prepare(
        "UPDATE fe_resolutions SET current_number = ? WHERE id = ? AND organization_id IS ?")
        .run(next, resolutionId, organizationId);
  if (!gasto.changes) {
    return { ok: false, error: "RESOLUCION_DE_OTRA_EMPRESA",
             resolution_no: r.resolution_no,
             detail: "La resolución cambió de titular mientras se numeraba." };
  }
  return { ok: true, prefix: r.prefix, consecutive: next, full_number: `${r.prefix}${next}` };
}

// Avisa antes de quedarse sin rango o sin vigencia.
// GOS-133 · `organizationId` opcional, y acá sí filtra en la consulta.
//
// EL DEFECTO QUE DESTAPÓ EL DETECTOR: `GET /einvoicing/resolutions/:id/health`
// recibe CUALQUIER id. Sin acotar, desde una empresa del grupo se leía el
// estado de la resolución de otra: su rango, cuánto lleva consumido y cuándo
// vence. Eso es su relación con la DIAN y su volumen de facturación.
//
// Acá sí se filtra en el SQL, al contrario que en `reserveNumber`: esto solo
// LEE, así que «no existe» es la respuesta correcta —no hay nada que explicarle
// a quien pregunta por una resolución que no es suya, y distinguir «no existe»
// de «es de otra empresa» le diría qué resoluciones tienen las demás—.
function resolutionHealth(resolutionId, { organizationId = null } = {}) {
  const r = organizationId == null
    // ALCANCE GLOBAL A PROPOSITO: igual que arriba, es la rama del operador de
    // plataforma. Solo LEE el estado del rango y de la vigencia.
    ? db.prepare("SELECT * FROM fe_resolutions WHERE id = ?").get(resolutionId)
    : db.prepare("SELECT * FROM fe_resolutions WHERE id = ? AND organization_id IS ?")
        .get(resolutionId, organizationId);
  if (!r) return null;

  const total = r.number_to - r.number_from + 1;
  const used = Math.max(0, r.current_number - r.number_from + 1);
  const usedPct = total > 0 ? round(used / total * 100, 1) : null;

  // GOS-35 · Los días que faltan se cuentan sobre días calendario, no sobre
  // instantes. Antes restaba `new Date()` —que es ahora, con hora— de la
  // medianoche UTC de la fecha de vencimiento, así que el resultado se corría
  // un día según la hora a la que alguien abriera el tablero. Un aviso de
  // "quedan 15 días" que a las 7 de la noche dice 14 hace dudar del tablero.
  const daysLeft = fecha.diasEntre(fecha.hoy(), r.valid_until);

  const alerts = [];
  if (usedPct != null && usedPct >= 80) {
    alerts.push({ level: usedPct >= 95 ? "CRITICO" : "ALTO",
      message: `Rango consumido al ${usedPct} %. Solicite una nueva resolución.` });
  }
  if (daysLeft <= 30) {
    alerts.push({ level: daysLeft <= 0 ? "CRITICO" : daysLeft <= 15 ? "ALTO" : "MEDIO",
      message: daysLeft <= 0
        ? "La resolución está vencida."
        : `La resolución vence en ${daysLeft} día(s).` });
  }

  return { resolution: r, total, used, available: total - used,
           used_pct: usedPct, days_left: daysLeft, alerts };
}

// ─── Documentos ──────────────────────────────────────────────────────────────

// Totales de un documento, en aritmética entera.
//
// El plan maestro prohíbe el punto flotante en cálculos financieros, y este es
// el sitio donde más dolía: `subtotal += base` acumulaba decimales línea a
// línea, y el resultado es el total de una factura que va a la DIAN. Con mil
// líneas el error deja de ser teórico.
//
// La forma de la respuesta no cambia: siguen saliendo decimales, porque las
// columnas de la base todavía guardan decimales. La conversión ocurre en la
// frontera y el cálculo intermedio es entero.
// Se lanza y se atrapa en `computeTotals` porque la comprobación vive dentro
// del `map` que calcula cada línea, donde no se puede devolver el error del
// resultado. Es el mismo recurso que usa el INSERT de la recepción de
// mercancía, y la clase propia es lo que impide atrapar un error ajeno.
class TotalNegativo extends Error {
  constructor(detail, error) { super(detail); this.detail = detail; this.error = error; }
}

function computeTotals(lines, currency = "COP") {
  // `lines` tiene que ser una lista. Si llega un texto, `lines.length` es
  // verdadero y `lines.map` no existe: la vista previa de una factura salía
  // como 500 por un campo mal tipado del cliente.
  if (!Array.isArray(lines)) {
    return { ok: false, error: "LINES_MUST_BE_ARRAY",
             detail: "Las líneas del documento deben venir como una lista." };
  }
  // Defecto 44 · La cantidad ambigua se rechaza; el precio NO.
  //
  // La distinción es la que trazó la auditoría: «una cantidad no tiene moneda
  // con la que resolver la ambigüedad». El precio sí la tiene —es dinero— y
  // `money.js` lo resuelve legítimamente con la convención de la moneda del
  // documento.
  //
  // La cantidad no. Y no alcanza con leerla con la convención del documento,
  // porque la moneda del documento no es la convención de quien teclea: el
  // dueño lo dijo —«trabajamos en pesos pero vendemos en dólares»—, así que un
  // funcionario colombiano llena facturas en dólares y escribe «1.500»
  // toneladas queriendo decir mil quinientas. Con la convención del dólar eso
  // es 1,5: la factura sale por la milésima parte y cuadra consigo misma.
  //
  // Entre adivinar y pedir que la reescriban, se pide. Es la misma regla que ya
  // rige en las nueve altas de `entityCreate` y en el pesaje, y ahora en la
  // cuarta.
  for (const [i, l] of lines.entries()) {
    if (cifras.numeroAmbiguo(l?.quantity)) {
      return { ok: false, error: "QUANTITY_AMBIGUOUS", line: i + 1,
               raw: String(l.quantity),
               detail: `La cantidad "${l.quantity}" de la línea ${i + 1} se puede ` +
                       `leer de dos maneras y no hay moneda con la que decidir: ` +
                       `escríbala sin separador de miles y con punto decimal ` +
                       `(1500 o 1500.75). El precio sí admite el formato local, ` +
                       `porque la moneda del documento lo resuelve.` };
    }
  }

  // ─── GOS-118 · UN DOCUMENTO DE VENTA NO TIENE IMPORTES NEGATIVOS ─────────
  //
  // Defecto 10 del informe. Una factura electrónica con `unit_price: -50000`
  // se emitía con 200 y quedaba un documento de venta con total NEGATIVO.
  //
  // Esto NO es una regla de negocio que yo esté fijando, y la prueba de que no
  // lo es está en el propio sistema: existe el tipo `NOTA_CREDITO`, que es el
  // documento con el que se corrige a la baja, con su referencia obligatoria al
  // documento que corrige y su propio control de no exceder lo facturado
  // (defecto 14). Una factura en negativo es una nota crédito escrita en el
  // formulario equivocado: sin referencia, sin control del tope y gastando un
  // consecutivo de factura de venta.
  //
  // Y la nota crédito TAMPOCO los necesita: sus líneas van en positivo y lo que
  // resta es el tipo de documento. Así que la regla vale para los dos.
  //
  // El descuento se comprueba aparte abajo: un descuento mayor que el bruto de
  // la línea deja la línea en negativo por otro camino.
  for (const [i, l] of lines.entries()) {
    const precio = Number(l?.unit_price);
    if (Number.isFinite(precio) && precio < 0) {
      return { ok: false, error: "PRECIO_NEGATIVO", line: i + 1,
               detail: `La línea ${i + 1} tiene un precio unitario de ${l.unit_price}. ` +
                       `Un documento de venta no lleva importes negativos: lo que ` +
                       `corrige a la baja es una NOTA CRÉDITO, que referencia el ` +
                       `documento que corrige y no puede exceder lo facturado. Una ` +
                       `factura en negativo gasta un consecutivo de venta y se salta ` +
                       `ese control.` };
    }
    const descuento = Number(l?.discount);
    if (Number.isFinite(descuento) && descuento < 0) {
      return { ok: false, error: "DESCUENTO_NEGATIVO", line: i + 1,
               detail: `La línea ${i + 1} tiene un descuento de ${l.discount}. Un ` +
                       `descuento negativo es un recargo escrito al revés: súbalo al ` +
                       `precio o póngalo como otra línea.` };
    }
  }

  let subtotal = M.zero(currency);
  let taxes    = M.zero(currency);

  let computed;
  try {
  computed = lines.map((l, i) => {
    // Precio por cantidad en una sola operación: el precio unitario lleva más
    // decimales que el importe, y redondear antes de multiplicar los pierde.
    const gross = M.lineTotal({ unitPrice: l.unit_price, quantity: l.quantity, currency });
    const disc  = M.fromDecimal(l.discount || 0, currency);
    const base  = M.sub(gross, disc);

    const rate = Number(l.tax_rate) || 0;
    const tax  = M.percent(base, rate);

    subtotal = M.add(subtotal, base);
    taxes    = M.add(taxes, tax);

    // GOS-118 · El descuento no puede superar el bruto de la línea: con
    // precio y descuento los dos positivos, la base saldría negativa y el
    // documento volvería a tener un importe en negativo por la puerta de al
    // lado. Se comprueba acá, donde la resta ya está hecha.
    if (M.compare(base, M.zero(currency)) < 0) {
      throw new TotalNegativo(
        `La línea ${i + 1} queda en ${M.toDecimal(base)} después del descuento: ` +
        `el descuento no puede superar el valor de la línea.`, "BASE_DE_LINEA_NEGATIVA");
    }

    return { ...l, sequence: l.sequence ?? i + 1,
             discount: M.toDecimal(disc),
             tax_rate: rate,
             tax_amount: M.toDecimal(tax),
             line_total: M.toDecimal(M.add(base, tax)) };
  });
  } catch (e) {
    // Solo la clase propia: un error de otro origen no se convierte en un 400
    // con un mensaje de importes, que sería esconder un defecto distinto.
    if (e instanceof TotalNegativo) return { ok: false, error: e.error, detail: e.detail };
    throw e;
  }

  return { lines: computed,
           subtotal: M.toDecimal(subtotal),
           taxes:    M.toDecimal(taxes),
           total:    M.toDecimal(M.add(subtotal, taxes)) };
}

// ─── La huella del documento ────────────────────────────────────────────────
//
// Defecto 55, y resultó peor de lo que decía la auditoría. Ésta decía que la
// huella se calculaba y nadie la comparaba. Al escribir la comparación salió
// que la huella NO ERA REPRODUCIBLE: un documento intacto daba «alterado».
//
// La causa: al crear se resumían las líneas CALCULADAS —los objetos que
// `computeTotals` devuelve— y al verificar había que resumir las filas
// GUARDADAS, que traen además `id` y `document_id`, con las columnas en el
// orden del esquema y los números como los devuelve SQLite. Dos objetos
// distintos del mismo documento, dos huellas distintas.
//
// Así que el campo no era «integridad sin consultar». Era un número que no
// correspondía a nada verificable, y agregar la comparación sin probar el caso
// normal habría puesto una alarma que suena en TODOS los documentos. La
// encontró la primera prueba que escribí: la del documento sin tocar.
//
// Ahora se resume una PROYECCIÓN CANÓNICA: campos fijos, en orden fijo, con los
// números normalizados. Da lo mismo si las líneas vienen del cálculo o de la
// base.
const ALGO_HUELLA = "v3";

const numeroCanonico = (v) =>
  v === null || v === undefined || v === "" ? null : Number(v);

const lineaCanonica = (l) => [
  // `id` y `document_id` quedan FUERA a propósito: no son parte del contenido
  // del documento y cambian entre el cálculo y la fila guardada.
  numeroCanonico(l.sequence),
  l.code ?? null,
  l.description ?? null,
  numeroCanonico(l.quantity),
  l.uom ?? null,
  numeroCanonico(l.unit_price),
  numeroCanonico(l.discount),
  l.tax_code ?? null,
  numeroCanonico(l.tax_rate),
  numeroCanonico(l.tax_amount),
  numeroCanonico(l.line_total),
];


// ─── La retención del documento, en UNA función ─────────────────────────────
//
// `computeTotals` devuelve el total ANTES de retención; `createDocument` le
// resta la retención después. La ruta de vista previa devolvía `computeTotals`
// tal cual, y además SIN la moneda, así que la previa de una factura con
// retención mostraba más de lo que se iba a emitir. Es el mismo defecto que
// GOS-175 cerró en el documento soporte, en el otro módulo de facturación.
//
// La resta pasa por el motor de dinero y NO por coma flotante: `round` fijo en
// dos decimales le quitaba un dígito al total de toda factura en una moneda de
// tres decimales, con o sin retención (GOS-77). Esa medición sigue valiendo y
// por eso la aritmética no cambió de forma al mudarse acá.
function netoConRetencion(totalAntes, withholdings, currency) {
  // GOS-248 · La retención del documento de venta era el ÚNICO importe de esta
  // función que no pasaba por el motor de dinero: `Number("1.500") || 0` da
  // 1,5. Es plata que se le descuenta al cliente de lo que paga, así que una
  // retención mil veces menor deja la factura cobrando de más —y una mil veces
  // mayor, cobrando de menos—.
  //
  // Se lee con la convención de la MONEDA del documento, que es la que este
  // módulo conoce y la razón por la que acá sí se puede leer en vez de
  // negarse: en pesos «1.500» es mil quinientos.
  const leida = M.parseDecimal(withholdings, { convention: currency || "COP" });
  const ret = withholdings === undefined || withholdings === null || withholdings === ""
    ? 0
    : (leida.ok ? leida.value : Number(withholdings) || 0);
  const total = M.toDecimal(M.sub(M.fromDecimal(totalAntes, currency),
                                  M.fromDecimal(ret, currency)));

  // No se puede retener lo que no se cobró. Se comprueba DESPUÉS de la resta y
  // con el motor, no comparando los dos crudos: comparar crudos volvería a
  // meter coma flotante en la decisión.
  if (M.compare(M.fromDecimal(total, currency), M.zero(currency)) < 0) {
    return { ok: false, error: "RETENCION_MAYOR_QUE_EL_TOTAL",
             total_documento: totalAntes, retencion: ret,
             detail: `La retención de ${withholdings} supera el total facturado de ` +
                     `${totalAntes}, así que el documento quedaría en ${total}. No se ` +
                     `puede retener lo que no se cobró: revise la base y la tarifa, ` +
                     `o si lo que quiere es devolver, eso es una NOTA CRÉDITO.` };
  }
  return { ok: true, withholdings: ret, total };
}

// Vista previa: los mismos totales, la misma resta y la misma guarda que al
// crear, sin gastar consecutivo de la resolución.
function previsualizar({ lines = [], currency = "COP", withholdings = 0 } = {}) {
  const t = computeTotals(lines, currency);
  if (t.ok === false) return t;
  const neto = netoConRetencion(t.total, withholdings, currency);
  if (!neto.ok) return neto;
  return { ok: true, ...t, currency, total_antes_de_retencion: t.total,
           withholdings: neto.withholdings, total: neto.total };
}

function payloadHash(doc) {
  const lineas = (doc.lines || [])
    .map(lineaCanonica)
    // El orden tiene que ser el mismo: la consulta las trae por `sequence` y el
    // cálculo las produce en el orden del formulario. Si coincidieran por
    // casualidad hoy, dejarían de coincidir el día que alguien agregue un
    // ORDER BY distinto.
    .sort((a, b) => Number(a[0]) - Number(b[0]));

  return crypto.createHash("sha256")
    .update(JSON.stringify({
      v: ALGO_HUELLA,
      t: doc.doc_type ?? null,
      c: doc.client_nit ?? null,
      d: doc.issue_date ?? null,
      // GOS-93 · El vencimiento entra en la huella porque es contenido del
      // documento: cambiarlo cambia lo que el cliente debe y cuándo. Por eso
      // la versión sube a v3, que es para lo que existe `payload_hash_algo`:
      // los documentos anteriores quedan «no verificables» —la verdad— en vez
      // de ser acusados de alterados por un cambio que nadie hizo sobre ellos.
      venc: doc.due_date ?? null,
      cur: doc.currency ?? null,
      tot: numeroCanonico(doc.total),
      sub: numeroCanonico(doc.subtotal),
      imp: numeroCanonico(doc.taxes),
      ret: numeroCanonico(doc.withholdings),
      l: lineas,
    })).digest("hex");
}

// El documento que creó un envío anterior del MISMO formulario.
//
// Una sola consulta para los dos sitios que la necesitan —la comprobación
// previa y el choque contra el índice único—, y no por ahorrar tres líneas: el
// detector de alcance heredado cuenta cada consulta sobre una tabla hija sin
// comprobación de organización, y una regla escrita dos veces es una regla que
// alguien va a arreglar una sola vez.
//
// ALCANCE PENDIENTE —y lo anoto en lugar de arreglarlo a medias—
//
// Esta búsqueda es global: la clave viene del cliente, así que una clave
// adivinable podría devolver el número y el estado de la factura de OTRA
// organización. Es deuda anterior a este cambio y arreglarla necesita decidir
// de dónde sale la organización de un documento que todavía no existe —hoy el
// vínculo con `operations_spine` se establece después—. Queda en
// docs/COLA_DE_TRABAJO.md y no lo decido yo.
// ALCANCE GLOBAL A PROPOSITO: `idempotency_key` tiene UNIQUE a nivel de tabla,
// así que «¿ya se envió este formulario?» es una pregunta global por
// construcción. Acotarla haría que una clave de otra empresa NO se encontrara
// acá y el INSERT reventara contra el índice con un error de base de datos en
// vez de devolver el documento del primer envío. Es la misma decisión que la
// cola del RNDC (GOS-73), y como allá, la empresa se compara DESPUÉS.
const porClaveDeFormulario = (clave) => db.prepare(
  "SELECT id, full_number, status FROM fe_documents WHERE idempotency_key = ?")
  .get(String(clave));

function createDocument({ docType = "FACTURA_VENTA", resolutionId, clientName, clientNit,
                          issueDate, dueDate = null, currency = "COP", exchangeRate, lines = [],
                          withholdings = 0, referencesId, referenceReason,
                          operationRef, userId, idempotencyKey = null }) {
  if (!DOC_TYPES.includes(docType)) return { ok: false, error: "INVALID_DOC_TYPE", valid: DOC_TYPES };
  if (!clientName) return { ok: false, error: "CLIENT_NAME_REQUIRED" };
  if (!issueDate)  return { ok: false, error: "ISSUE_DATE_REQUIRED" };
  // La fecha de emisión no se validaba de ninguna forma: cualquier texto
  // entraba. Quien pega "15/03/2026" desde una hoja de cálculo —o teclea el
  // día primero, que es como se escribe la fecha aquí— deja una factura
  // electrónica con una fecha que la DIAN no admite y que el resto del
  // sistema compara como texto ISO, así que el documento no aparece en
  // ningún rango de fechas. Y para entonces ya consumió un consecutivo.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(issueDate)) ||
      Number.isNaN(Date.parse(`${issueDate}T00:00:00Z`))) {
    return { ok: false, error: "ISSUE_DATE_INVALID",
             detail: `La fecha de emisión debe ser AAAA-MM-DD, llegó "${issueDate}".` };
  }

  // Defecto 36 · Una factura con fecha futura se guardaba sin una palabra.
  //
  // `issueDate: "2031-01-01"` entraba. La DIAN la rechaza, pero para entonces el
  // consecutivo ya se consumió, y un consecutivo gastado solo se devuelve con
  // una nota crédito.
  //
  // AVISA CERCA Y BLOQUEA LEJOS, y el límite entre las dos cosas es lo único
  // que no decido yo.
  //
  // La auditoría nombra el caso legítimo: «hay facturación con fecha del último
  // día del mes emitida el día anterior». Eso es un día de adelanto. Un año no
  // es un adelanto, es un dedo o una fecha copiada de otra parte, y numerarla
  // cuesta un consecutivo.
  //
  // GOS-93 · EL MARGEN YA NO ES UNO: ES CERO, Y LO DECIDIÓ EL DUEÑO.
  //
  // «Generación y transmisión inmediata: el mismo día en que ocurre la venta o
  // la prestación» (respuesta 17). El caso del cierre de mes que yo había
  // tomado de la auditoría para justificar un día de adelanto queda descartado
  // por esa respuesta. El plazo acordado va ahora en `due_date`, que es su
  // sitio: ver el bloque de la fecha de vencimiento, más abajo.
  //
  // El margen sigue en `FE_DIAS_FUTURO_MAX` por si la operación algún día lo
  // necesita, y se lee en cada llamada para que el camino del aviso siga vivo
  // y comprobable en vez de quedar como código muerto.
  //
  // El día se compara con el de la OPERACIÓN y no con `new Date()`: el servidor
  // corre en UTC y la operación está en UTC−5, así que durante las cinco
  // primeras horas del día UTC una factura emitida «hoy» en Colombia parecería
  // del futuro.
  let organizacionDelDocumento = null;
  let avisoPlazo = null;
  const maxFuturo = diasFuturoMax();
  const diasFuturo = fecha.diasEntre(fecha.hoy(), String(issueDate).slice(0, 10));
  let avisoFecha = null;
  if (diasFuturo > 0) {
    if (diasFuturo > maxFuturo) {
      return { ok: false, error: "ISSUE_DATE_TOO_FAR_AHEAD",
               issue_date: issueDate, hoy: fecha.hoy(), dias: diasFuturo,
               max_dias: maxFuturo,
               detail: `La fecha de emisión está ${diasFuturo} día(s) en el futuro ` +
                       `y el máximo es ${maxFuturo}: la factura se emite el mismo ` +
                       `día en que ocurre la venta o la prestación. La DIAN la ` +
                       `rechaza, y para entonces el consecutivo ya se gastó: ` +
                       `devolverlo exige una nota crédito. Si lo que quiere ` +
                       `registrar es el PLAZO acordado, va en la fecha de ` +
                       `vencimiento (dueDate), que sí puede ser futura.` };
    }
    avisoFecha =
      `La factura queda con fecha futura (${issueDate}, ${diasFuturo} día(s) ` +
      `adelante). No se puede transmitir antes de esa fecha.`;
  }

  // ─── GOS-93 · LA FECHA DE VENCIMIENTO ─────────────────────────────────────
  //
  // > «Fecha de vencimiento sí puede ser futura según lo acordado.»
  //
  // Es la otra mitad de la respuesta 17 y la razón de que el bloqueo de arriba
  // no trabe facturación real: la fecha que de verdad vive en el futuro tiene
  // ahora su propia columna.
  //
  // LO QUE SÍ SE COMPROBA, Y LO QUE NO
  //
  // Se comprueba el formato —por lo mismo que la de emisión: «15/03/2026»
  // pegado de una hoja de cálculo entra como texto y después no aparece en
  // ningún rango— y que no sea ANTERIOR a la emisión, que no es un plazo sino
  // una factura nacida vencida.
  //
  // NO se le pone techo. Un vencimiento a diez años es casi seguro un dedo,
  // pero «según lo acordado» no fija ningún máximo y el techo sería una regla
  // de negocio que yo me inventaría. Queda preguntado en
  // docs/PREGUNTAS_ABIERTAS.md.
  if (dueDate !== undefined && dueDate !== null && String(dueDate) !== "") {
    const dv = String(dueDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate)) ||
        Number.isNaN(Date.parse(`${dv}T00:00:00Z`))) {
      return { ok: false, error: "DUE_DATE_INVALID",
               detail: `La fecha de vencimiento debe ser AAAA-MM-DD, llegó "${dueDate}".` };
    }
    if (dv < String(issueDate).slice(0, 10)) {
      return { ok: false, error: "DUE_DATE_BEFORE_ISSUE",
               due_date: dv, issue_date: String(issueDate).slice(0, 10),
               detail: `El vencimiento (${dv}) es anterior a la emisión ` +
                       `(${String(issueDate).slice(0, 10)}): eso no es un plazo, ` +
                       `es una factura que nace vencida.` };
    }
    dueDate = dv;

    // ─── GOS-150 · EL PLAZO DE PAGO, QUE EL DUEÑO YA HABÍA CONTESTADO ───────
    //
    // Su respuesta C4, textual: «90 días máximo normal, pero hay casos de 120
    // días».
    //
    // ESTABA CONTESTADA Y NO APLICADA. Lo escribí en
    // `docs/RESPUESTAS_DEL_DUENO.md` —«por encima de 90 se avisa, y por encima
    // de 120 se avisa más fuerte»— y en el código no quedó nada: un vencimiento
    // tecleado a 2099 entraba igual que uno a treinta días, que es exactamente
    // lo que yo le había dicho que pasaría antes de que contestara.
    //
    // NO BLOQUEA, Y ESO ES DE ÉL, NO MÍO. Su respuesta no dice «rechace»: dice
    // que 90 es el normal y 120 el excepcional. Un caso excepcional que el
    // sistema rechaza es un caso que alguien resuelve por fuera del sistema.
    const dias = fecha.diasEntre(String(issueDate).slice(0, 10), dv);
    if (dias > PLAZO_EXCEPCIONAL) {
      avisoPlazo =
        `El plazo de pago es de ${dias} días, y el máximo que GLV ha acordado ` +
        `—incluso en los casos excepcionales— es de ${PLAZO_EXCEPCIONAL}. ` +
        `Revise la fecha de vencimiento: un plazo así no corresponde a ningún ` +
        `acuerdo conocido.`;
    } else if (dias > PLAZO_NORMAL) {
      avisoPlazo =
        `El plazo de pago es de ${dias} días. Lo normal son ${PLAZO_NORMAL}: ` +
        `este es uno de los casos excepcionales, y queda registrado como tal.`;
    }
  } else {
    dueDate = null;
  }
  // La retención era el único importe del documento que NO pasaba por la
  // aritmética de dinero: `Number(withholdings) || 0`. Una retención tecleada
  // "1.234,56" da NaN y el `|| 0` la convierte en cero sin decir nada, así
  // que el total queda MÁS alto de lo que debía y el cliente paga la
  // retención dos veces. Una retención negativa, en cambio, inflaba el total.
  if (withholdings !== undefined && withholdings !== null && withholdings !== "" &&
      withholdings !== 0) {
    let wh;
    try {
      wh = M.toDecimal(M.fromDecimal(withholdings, currency));
    } catch {
      return { ok: false, error: "WITHHOLDINGS_INVALID",
               detail: `No se puede leer "${withholdings}" como importe de retención.` };
    }
    if (wh < 0) {
      return { ok: false, error: "WITHHOLDINGS_NEGATIVE",
               detail: "Una retención negativa suma al total en lugar de restar." };
    }
    withholdings = wh;
  }
  if (!Array.isArray(lines)) {
    return { ok: false, error: "LINES_MUST_BE_ARRAY",
             detail: "Las líneas del documento deben venir como una lista." };
  }
  if (!lines.length) return { ok: false, error: "LINES_REQUIRED" };
  // Defecto 45 · La tasa del documento era el último importe de la emisión que
  // NO pasaba por el motor de dinero: solo se comprobaba que existiera. Un
  // texto entraba tal cual en la columna, y la conversión a pesos que se
  // hiciera después daba NaN o cero según quién la hiciera.
  //
  // Se lee con `M.parseRate` y no con `M.fromDecimal`: una tasa no se liquida,
  // se multiplica, así que no debe caer en el exponente de la moneda. La
  // convención es la del peso porque la tasa de un documento se registra en
  // pesos por unidad de divisa, y es la que resuelve «3.900».
  if (currency !== "COP") {
    const tasa = M.parseRate(exchangeRate, { convention: "COP" });
    if (!tasa.ok) {
      return tasa.error === "TASA_REQUERIDA"
        ? { ok: false, error: "EXCHANGE_RATE_REQUIRED",
            detail: "Un documento en divisa debe registrar la tasa usada." }
        : { ok: false, error: "EXCHANGE_RATE_INVALID",
            causa: tasa.error, detail: tasa.detail };
    }
    exchangeRate = tasa.value;
  } else if (exchangeRate !== undefined && exchangeRate !== null && exchangeRate !== "") {
    // Un documento en pesos con tasa registrada es raro pero no imposible —una
    // nota que corrige una factura en divisa—. Si llega, se lee igual: lo que
    // no puede es entrar sin leerse solo por estar en la moneda local.
    const tasa = M.parseRate(exchangeRate, { convention: "COP" });
    if (!tasa.ok) return { ok: false, error: "EXCHANGE_RATE_INVALID", detail: tasa.detail };
    exchangeRate = tasa.value;
  }

  // La factura referida se lee UNA vez y se reusa en las comprobaciones de la
  // nota y en el tope del acumulado.
  let facturaReferida = null;

  // Una nota crédito o débito siempre referencia el documento que corrige.
  if (["NOTA_CREDITO", "NOTA_DEBITO"].includes(docType)) {
    if (!referencesId) {
      return { ok: false, error: "REFERENCE_REQUIRED",
               detail: "Una nota debe referenciar el documento que corrige." };
    }
    // `SELECT *` y no `id, status`: las comprobaciones de abajo necesitan la
    // moneda, el NIT y la fecha de la factura. Una consulta que trae todo lo que
    // hace falta en lugar de tres que traen un campo cada una — y el detector de
    // alcance heredado cuenta consultas, así que tres habrían sido tres deudas.
    // GOS-85 · Acotado por empresa, y es la fuga que más importaba de las
  // diecisiete: una nota crédito referida a la factura de OTRA empresa le
  // bajaría el valor a un documento que ya está ante la DIAN a nombre de
  // alguien más.
  const fRef = filtroDeUsuario(userId);
  const ref = db.prepare(
    `SELECT * FROM fe_documents WHERE id = ? AND ${fRef.sql}`)
    .get(referencesId, ...fRef.params);
    if (!ref) return { ok: false, error: "REFERENCED_DOC_NOT_FOUND" };
    facturaReferida = ref;
    if (!["ACEPTADA_DIAN", "NOTIFICADA", "ACUSADA", "ACEPTADA_TACITA",
          "ACEPTADA_EXPRESA", "RECLAMADA"].includes(ref.status)) {
      return { ok: false, error: "REFERENCED_DOC_NOT_ACCEPTED", status: ref.status,
               detail: "Solo se corrige un documento ya aceptado por la DIAN." };
    }
    if (!referenceReason) return { ok: false, error: "REFERENCE_REASON_REQUIRED" };

    // ─── GOS-40 · Lo que una nota NO puede hacerle a su factura ─────────────
    //
    // Lo que había: la nota exige referencia, que el documento exista, que esté
    // aceptado y que haya un motivo. Todo correcto, y nada relaciona las dos
    // CIFRAS. Medido antes de escribir esto, las cuatro cosas pasaban:
    //
    //   · una nota crédito de 99.999.999 contra una factura de 1.000.000
    //   · una nota en dólares contra una factura en pesos
    //   · una nota a nombre de otro cliente
    //   · una nota con fecha ANTERIOR a la factura que corrige
    //
    // Las cuatro se bloquean, y ninguna es una regla de negocio que me toque
    // inventar: son aritmética y son identidad.
    // LA MONEDA. Una nota en otra moneda no corrige nada: la nota dice 100 y la
    // factura 1.000.000, y no hay nada que relacione las dos cifras. Se podría
    // convertir con la tasa, y sería peor: la corrección quedaría dependiendo de
    // qué tasa usó quien la emitió.
    if (String(currency) !== String(ref.currency)) {
      return { ok: false, error: "NOTE_CURRENCY_MISMATCH",
               note_currency: currency, invoice_currency: ref.currency,
               detail: `La nota va en ${currency} y la factura que corrige en ` +
                       `${ref.currency}. Una nota corrige en la misma ` +
                       `moneda: convertirla dejaría la corrección dependiendo de ` +
                       `qué tasa usó quien la emitió.` };
    }

    // EL CLIENTE. Se compara el NIT y no el nombre: el nombre cambia por un
    // error de dedo o una razón social nueva, el NIT no. Si la factura no tiene
    // NIT —hay ventas sin él— no se bloquea, porque no habría con qué comparar.
    if (ref.client_nit && clientNit &&
        String(ref.client_nit).trim() !== String(clientNit).trim()) {
      return { ok: false, error: "NOTE_CLIENT_MISMATCH",
               note_nit: clientNit, invoice_nit: ref.client_nit,
               detail: `La nota está a nombre de ${clientNit} y la factura de ` +
                       `${ref.client_nit}. Una nota crédito a otro cliente ` +
                       `le abona a quien no le facturaron.` };
    }

    // LA FECHA. Una corrección no puede ser anterior a lo que corrige. Se
    // compara con la fecha de la OPERACIÓN, no con el reloj del servidor, que
    // corre en UTC mientras la operación está en UTC−5.
    if (String(issueDate).slice(0, 10) < String(ref.issue_date).slice(0, 10)) {
      return { ok: false, error: "NOTE_BEFORE_INVOICE",
               note_date: issueDate, invoice_date: ref.issue_date,
               detail: `La nota tiene fecha ${issueDate} y la factura que corrige ` +
                       `es del ${ref.issue_date}. Una corrección no puede ` +
                       `ser anterior a lo que corrige.` };
    }
  }

  // Doble envío: la clave de idempotencia.
  //
  // El problema real, encontrado por la auditoría de errores humanos: un
  // doble clic en "emitir factura" creaba DOS documentos, y numerar los dos
  // gastaba dos consecutivos de la DIAN por una sola venta. Un consecutivo
  // gastado solo se devuelve con una nota crédito.
  //
  // El primer intento de arreglo fue deduplicar por el CONTENIDO del
  // documento, y estaba mal: dos ventas idénticas el mismo día son
  // perfectamente legítimas, y el sistema las habría fundido en una. Veintiséis
  // pruebas lo delataron de inmediato.
  //
  // La forma correcta es una clave que el cliente genera UNA VEZ por
  // formulario abierto y reenvía en cada intento. Dos envíos del mismo
  // formulario traen la misma clave; dos ventas distintas traen claves
  // distintas, por idénticas que sean sus cifras. Es el patrón que este
  // mismo sistema ya usa en cotizaciones y proveedores.
  //
  // Sin clave no se deduplica: adivinar sería volver al error anterior.
  if (idempotencyKey) {
    const previo = porClaveDeFormulario(idempotencyKey);

    if (previo) {
      return { ok: true, id: previo.id, deduplicated: true,
               full_number: previo.full_number, status: previo.status,
               detail: "Este formulario ya se había enviado. Se devuelve el " +
                       "documento que creó, en lugar de crear otro y gastar un " +
                       "consecutivo de la resolución." };
    }
  }

  const t = computeTotals(lines, currency);
  if (t.ok === false) return t;
  // ─── GOS-77 · El total del documento se resta con el motor de dinero ──────
  //
  // Era `round(t.total - (Number(withholdings) || 0))`, con `round` fijo en DOS
  // decimales. El subtotal, los impuestos y la retención ya pasan cada uno por
  // el motor —eso lo arregló el defecto 60— y la ÚLTIMA operación, la que
  // produce el número que se transmite, volvía a coma flotante y a dos
  // decimales.
  //
  // Medido, con una moneda de tres decimales:
  //
  //   total 4,125 − retención 1,001  ->  crudo 3,12    motor 3,124
  //
  // O sea el total de la factura pierde un dígito. `money.js` maneja cuatro
  // monedas de tres decimales —dinar kuwaití, bareiní, omaní y jordano— y dos
  // sin decimales, y son las de la expansión MENA que está en la cola.
  //
  // Y ERA MÁS ANCHO DE LO QUE PARECÍA: no hacía falta retención.
  //
  // `round(4.125 - 0)` también daba 4,13. Al comprobar las pruebas contra el
  // código viejo, la que falló además de la de la retención fue la del
  // documento SIN retención: el total de TODA factura en una moneda de tres
  // decimales estaba mal, no solo el de las que llevan retención. Lo supe
  // porque corrí las pruebas nuevas contra la línea anterior antes de darla
  // por arreglada, y no por haberlo razonado.
  //
  // Es la misma clase del defecto 60 y la misma que GOS-76 cerró en la tarifa
  // portuaria: el motor puesto en todos los pasos menos el último. Un total
  // que no es reproducible es un problema con la autoridad tributaria, no de
  // estética.
  const neto = netoConRetencion(t.total, withholdings, currency);
  if (!neto.ok) return neto;
  const total = neto.total;

  // ─── GOS-118 · LA RETENCIÓN NO PUEDE SUPERAR LO FACTURADO ─────────────────
  //
  // Defecto 10, la otra mitad. Una retención de 99.999.999 sobre una factura de
  // 119.000 se aceptaba y el documento quedaba con total NEGATIVO.
  //
  // Es aritmética, no una regla de negocio, y es el mismo razonamiento que el
  // defecto 40 ya fijó para la nota crédito: no se puede retener lo que no se
  // cobró. La retención se calcula sobre una base que es PARTE de esta factura,
  // así que no puede ser mayor que ella.
  //
  // Se comprueba DESPUÉS de la resta y no antes, a propósito: la resta pasa por
  // el motor de dinero y es la que produce el número que se transmite. Comparar
  // los dos crudos con `>` volvería a meter coma flotante en la decisión, que
  // es el defecto que GOS-77 cerró dos líneas más arriba.
  // La guarda de la retención mayor que el total vive dentro de
  // `netoConRetencion`, que ya corrió arriba: así la vista previa la aplica
  // también, en vez de mostrar un total imposible que el emisor va a rechazar.

  // ─── GOS-40 · Una nota crédito no puede devolver más de lo facturado ──────
  //
  // Es aritmética y no una regla de negocio: no se puede acreditar lo que no se
  // cobró. Una nota crédito de 99.999.999 contra una factura de 1.000.000 deja
  // el saldo de esa factura noventa y nueve millones NEGATIVO, y la
  // contabilidad muestra una deuda con el cliente que no existe.
  //
  // SE SUMAN LAS NOTAS ANTERIORES, y es la mitad que importa.
  //
  // Comprobar solo esta nota contra el total de la factura deja pasar el caso
  // real: cinco notas de 300.000 contra una factura de 1.000.000. Cada una pasa
  // sola y entre todas devuelven millón y medio. El tope es sobre lo ACUMULADO.
  //
  // La nota DÉBITO no lleva tope: sube el valor de la factura, y un flete que
  // subió o una diferencia de peso en el puerto pueden sumar cualquier cifra.
  // Poner un tope ahí sí sería inventar una regla.
  if (docType === "NOTA_CREDITO") {
    const ref = facturaReferida;   // ya leída arriba: no se consulta otra vez

    // Solo cuentan las notas que siguen vivas. Una nota anulada o rechazada no
    // acredita nada, y contarla bloquearía una corrección legítima por culpa de
    // un intento fallido anterior.
    // GOS-65 · LA SUMA SE HACE EN UNIDADES MENORES, NO EN SQL
    //
    // Acá decía `SELECT COALESCE(SUM(total), 0)` y después pasaba ese resultado
    // por el motor de dinero, con un comentario que decía que así no se
    // arrastraba el error de punto flotante.
    //
    // LO MEDÍ Y EL COMENTARIO NO ERA DEL TODO FALSO, PERO CASI
    //
    // `SUM` lo hace SQLite antes de que el motor de dinero vea nada, así que la
    // mitigación llegaba un paso tarde. Pero SQLite 3.45 suma con compensación
    // de Kahan: la deriva no pasa de 1,5e-5 ni con cien mil términos y el
    // redondeo la recuperaba. No había un error de plata saliendo hoy.
    //
    // Lo que sí hay es una DEPENDENCIA de esa compensación, que es una garantía
    // de este motor. La migración a PostgreSQL está en la cola, y allí
    // `SUM(double precision)` no compensa.
    //
    // Y acá el número decide si se acredita más de lo facturado, así que
    // conviene que sea exacto antes de la comparación y no solo al mostrarlo.
    // Se leen los totales uno a uno y se suman en unidades menores: son las
    // notas de una factura, nunca son muchas filas.
    // GOS-85 · Acotado por empresa. Hasta ahora estaba en la deuda heredada con
    // el motivo escrito —se llega a la factura solo pasando las comprobaciones
    // de referencia— y ya no hace falta ese razonamiento: la tabla tiene
    // columna propia y la comprobación está junto a la consulta.
    const fPrev = filtroDeUsuario(userId);
    const previasFilas = db.prepare(`SELECT total
        FROM fe_documents
       WHERE references_id = ? AND doc_type = 'NOTA_CREDITO'
         AND status NOT IN ('ANULADA', 'RECHAZADA_DIAN')
         AND ${fPrev.sql}`).all(referencesId, ...fPrev.params);
    const previas = { acumulado: M.toDecimal(M.sumRates(
      previasFilas.map(f => f.total), ref.currency, 2)) };

    const acumulado = M.toDecimal(M.sumRates([previas.acumulado, total], ref.currency, 2));

    if (acumulado > Number(ref.total)) {
      return { ok: false, error: "CREDIT_NOTE_EXCEEDS_INVOICE",
               invoice_total: Number(ref.total),
               notas_previas: Number(previas.acumulado),
               esta_nota: total, acumulado,
               detail: `Esta nota crédito deja el acumulado en ${acumulado} sobre ` +
                       `una factura de ${ref.total}` +
                       (Number(previas.acumulado) > 0
                         ? ` (ya había ${previas.acumulado} en notas anteriores)`
                         : "") +
                       `. No se puede acreditar más de lo que se cobró: el saldo ` +
                       `de la factura quedaría negativo y la contabilidad mostraría ` +
                       `una deuda con el cliente que no existe.` };
    }
  }

  // LA CLAVE SE ESCRIBE DENTRO DEL INSERT, Y NO DESPUÉS
  //
  // Estaba en un UPDATE posterior a la transacción, y eso dejaba abierta una
  // ventana entre el SELECT de arriba y el momento en que la clave queda
  // guardada. Dos peticiones simultáneas: las dos consultan y no ven nada, las
  // dos insertan, y la segunda revienta contra el índice único AL PONER LA
  // CLAVE —cuando su documento ya está confirmado—. Queda un borrador duplicado
  // sin clave y el usuario ve un error 500, que es peor que las dos cosas que
  // el arreglo original vino a evitar.
  //
  // NO ES ALCANZABLE HOY, y lo digo para no inflar el hallazgo: better-sqlite3
  // es síncrono y el servidor corre un solo proceso, así que dos peticiones no
  // se intercalan. Se vuelve alcanzable el día que haya un segundo proceso o
  // con PostgreSQL —que el expediente de migración ya señala—, y cuesta mover
  // una columna de sitio. Un índice único que atrapa el duplicado DESPUÉS de
  // crearlo no es una garantía, es un informe de daños.
  let id;
  try {
    id = db.transaction(() => {
    // GOS-85 · La empresa que EMITE, en su propia columna.
    //
    // No sale del cuerpo de la petición: sale de quién emite. Una factura
    // pertenece a la empresa que la expide, y la empresa que expide es la de
    // quien la firma en el sistema.
    //
    // Lo que queda sin usuario cae en la PROPIA con el motivo escrito: dejarlo
    // en nulo volvería la factura INVISIBLE para `organization_id = ?`, y
    // esconder una factura emitida es mucho peor que el defecto que esto
    // cierra —es un documento ante la DIAN—.
    const organizationId = organizacionDeEmisor(userId);
    // Se guarda fuera de la transacción para poder avisar al final: la empresa
    // del documento es la que decide el régimen, y el aviso se arma cuando ya
    // está todo guardado.
    organizacionDelDocumento = organizationId;

    const info = db.prepare(`INSERT INTO fe_documents
      (doc_type, resolution_id, client_name, client_nit, issue_date, due_date, currency,
       exchange_rate, subtotal, taxes, withholdings, total, references_id,
       reference_reason, operation_ref, created_by, idempotency_key,
       organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(docType, resolutionId ?? null,
      clientName, clientNit ?? null, issueDate, dueDate, currency, exchangeRate ?? null,
      t.subtotal, t.taxes, Number(withholdings) || 0, total,
      referencesId ?? null, referenceReason ?? null, operationRef ?? null, userId ?? null,
      idempotencyKey ? String(idempotencyKey) : null, organizationId);

    const ins = db.prepare(`INSERT INTO fe_document_lines
      (document_id, sequence, code, description, quantity, uom, unit_price,
       discount, tax_code, tax_rate, tax_amount, line_total)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    t.lines.forEach(l => ins.run(info.lastInsertRowid, l.sequence, l.code ?? null,
      l.description, l.quantity, l.uom || "TM", l.unit_price, l.discount,
      l.tax_code ?? null, l.tax_rate, l.tax_amount, l.line_total));
    return info.lastInsertRowid;
    })();
  } catch (e) {
    // Si el índice único rechaza la clave, el otro envío ganó la carrera. La
    // respuesta correcta es la MISMA que arriba: devolver su documento. La
    // transacción se deshizo entera, así que no quedó ningún borrador a medias.
    //
    // Se comprueba que la fila exista de verdad antes de darla por buena: un
    // `UNIQUE` de otra columna no debe devolver un documento ajeno ni tragarse
    // el error.
    const choque = /UNIQUE/i.test(e.message) && /idempotency_key/i.test(e.message);
    const previo = choque && idempotencyKey && porClaveDeFormulario(idempotencyKey);
    if (previo) {
      return { ok: true, id: previo.id, deduplicated: true, carrera: true,
               full_number: previo.full_number, status: previo.status,
               detail: "Este formulario se envió dos veces a la vez. Se devuelve " +
                       "el documento que creó el primer envío; el segundo no " +
                       "creó nada y no gastó consecutivo." };
    }
    throw e;
  }

  // GOS-85 · Acotado por empresa, aunque el documento se acabe de crear en
  // esta misma función: el filtro se deriva JUNTO a la consulta y no se confía
  // en una comprobación de cien líneas más arriba, que es lo que dice la
  // propia detectora.
  const fHash = filtroDeUsuario(userId);
  const doc = db.prepare(
    `SELECT * FROM fe_documents WHERE id = ? AND ${fHash.sql}`).get(id, ...fHash.params);
  // ─── GOS-113 · LA HUELLA SE CALCULA SOBRE LAS FILAS GUARDADAS ─────────────
  //
  // Acá iba `payloadHash({ ...doc, lines: t.lines })`: las líneas CALCULADAS.
  // La proyección canónica de `lineaCanonica` resolvió las diferencias de forma
  // —`id`, `document_id`, el orden de las columnas— pero NO las diferencias de
  // VALOR que introduce el propio INSERT, y hay una: `l.uom || "TM"`.
  //
  // Una línea capturada sin unidad se resumía con `uom: null` al crear y se
  // guardaba con `"TM"`. Verificarla daba ALTERADO en un documento que nadie
  // había tocado, y por el camino REAL —el formulario no manda `uom`—, así que
  // toda factura creada por la API nacía acusada.
  //
  // La prueba que defendía esto llamaba al servicio con `uom: "TM"` escrito a
  // mano, así que nunca vio el camino que importa. Es el arnés más realista que
  // el sistema, otra vez al revés.
  //
  // Se resumen las filas GUARDADAS. Deja de depender de que el cálculo y el
  // INSERT coincidan campo por campo —hoy difieren en uno y mañana en otro— y
  // pasa a ser reproducible por construcción: lo que se verifica es lo mismo
  // que se resumió.
  const lineasGuardadas = db.prepare(
    "SELECT * FROM fe_document_lines WHERE document_id = ? ORDER BY sequence").all(id);
  const hash = payloadHash({ ...doc, lines: lineasGuardadas });
  // La huella sí va en un UPDATE: se calcula sobre la fila GUARDADA y no es una
  // garantía de unicidad, así que no hay carrera que proteger. La clave sí lo
  // era, y por eso se movió al INSERT.
  const fHash2 = filtroDeUsuario(userId);
  db.prepare(`UPDATE fe_documents SET payload_hash = ?, payload_hash_algo = ?
    WHERE id = ? AND ${fHash2.sql}`)
    .run(hash, ALGO_HUELLA, id, ...fHash2.params);

  logEvent(id, "CREADO", null, `Documento ${docType} creado`);

  // ─── GOS-134 · EL EMISOR QUE NO ESTÁ BAJO LA DIAN, AVISADO ────────────────
  //
  // MEDIDO: las empresas de MIAMI y de BRASIL crean una factura por esta vía
  // —que es la de la DIAN: resoluciones, CUFE, estados ACEPTADA_DIAN— sin una
  // palabra. El comentario de `organizacionDeEmisor` ya decía que «las TRES
  // empresas facturan distinto: Colombia por la DIAN, Miami fuera de ella y
  // Brasil con NF-e», y nada lo comprobaba.
  //
  // POR QUÉ AVISA Y NO BLOQUEA, Y NO ES TIBIEZA
  //
  // Bloquear sería inventar una regla de negocio que el dueño no dio. Hoy la
  // sede de Miami puede estar usando este módulo a propósito como factura
  // comercial —no toda factura es electrónica ante la DIAN—, y pararlo
  // detendría trabajo que funciona. Lo que NO puede pasar es que nadie se
  // entere: una factura de Miami con estados de la DIAN parece transmitida y
  // no lo está.
  //
  // Lo que SÍ está bloqueado, desde GOS-133, es lo que de verdad cuesta plata:
  // numerar con la resolución de otra empresa. El aviso cubre el resto.
  //
  // La pregunta queda en `docs/PREGUNTAS_ABIERTAS.md`.
  const avisoRegimen = avisoDeRegimen(organizacionDelDocumento);

  // Los avisos viajan con la respuesta. Un aviso que no sale del servicio es un
  // aviso que nadie lee. Van en lista porque pueden coincidir —una factura de
  // Miami con fecha futura tiene los dos— y antes el segundo habría tapado al
  // primero.
  const avisos = [avisoFecha, avisoRegimen, avisoPlazo].filter(Boolean);
  return { ok: true, id, ...t, total, payload_hash: hash,
           ...(avisos.length ? { aviso: avisos.join(" "), avisos } : {}) };
}

// Numerar es un paso aparte: separa preparar de comprometer un consecutivo.
// Registra el número que el PROVEEDOR asignó. Es el camino normal según la
// decisión del dueño: él emite, nosotros anotamos.
//
// No se valida contra ningún rango propio a propósito: el rango es del
// proveedor y GOS no lo conoce. Lo que sí se valida es que no llegue vacío y
// que no se pise un número ya usado, porque dos documentos con el mismo número
// es un problema con la DIAN sin importar quién lo asignó.
function recordProviderNumber(documentId, { fullNumber, prefix = null,
                                            consecutive = null, cufe = null,
                                            user = null } = {}) {
  // ─── El alcance de organización, comprobado acá mismo ─────────────────────
  //
  // `fe_documents` no tiene `organization_id` propia: la hereda de
  // `operations_spine` por `operation_id`. Sin esta comprobación, alguien de
  // otra organización que conozca el id podría escribir el número sobre un
  // documento ajeno —y el día que se alquilen módulos a empresas portuarias
  // eso deja de ser teórico.
  //
  // Se escribe JUNTO a la consulta y no al principio del archivo a propósito:
  // el detector de fugas busca la señal de alcance cerca de la consulta, y
  // ponerla lejos la habría eximido sin protegerla. Lo descubrí al arreglar
  // esto: con la regla anterior, por archivo, mi arreglo habría tapado once
  // deudas ajenas en este mismo archivo.
  //
  // `user` es opcional porque hay llamadas internas sin usuario —un barrido,
  // una conciliación programada— y exigirlo las rompería. Cuando viene, se
  // comprueba; cuando no, queda el camino interno, que no está expuesto por
  // HTTP.
  // GOS-85 · `recordProviderNumber` recibe el OBJETO del usuario, así que usa
  // la variante de `tenantScope` que lo toma. Las dos comparten cuerpo desde
  // GOS-74, que es la razón de haberlas unificado.
  const fProv = tenant.filtroDeActor(user);
  const d = db.prepare(
    `SELECT * FROM fe_documents WHERE id = ? AND ${fProv.sql}`)
    .get(documentId, ...fProv.params);
  if (!d) return { ok: false, error: "DOCUMENT_NOT_FOUND" };

  if (user && d.operation_id) {
    const padre = db.prepare(
      "SELECT organization_id FROM operations_spine WHERE id = ?").get(d.operation_id);
    const miOrg = user.organization_id ?? null;
    if (padre && padre.organization_id != null && miOrg != null &&
        Number(padre.organization_id) !== Number(miOrg)) {
      return { ok: false, error: "FUERA_DE_ALCANCE",
               detail: "El documento pertenece a otra organización." };
    }
  }

  if (d.status !== "BORRADOR") return { ok: false, error: "NOT_IN_DRAFT", status: d.status };

  const numero = String(fullNumber || "").trim();
  if (!numero) {
    return { ok: false, error: "PROVIDER_NUMBER_REQUIRED",
             detail: "El proveedor no devolvió número. Sin número el documento " +
                     "sigue en borrador: dejarlo pasar como numerado lo haría " +
                     "invisible para el reintento." };
  }

  const repetido = db.prepare(
    // ALCANCE GLOBAL A PROPOSITO: la unicidad del número es de TODA la tabla.
    //
    // Y el motivo exacto importa, porque me lo equivoqué primero:
    //
    // Escribí que `full_number` tenía UNIQUE de tabla. NO LO TIENE —lo cazó
    // una prueba que escribí para fijar ese índice y no lo encontró—. El
    // UNIQUE está en el PAR `(prefix, consecutive)`, y `full_number` es su
    // concatenación.
    //
    // Eso hace esta comprobación MÁS necesaria, no menos: es la única que
    // habla en términos del número como lo ve una persona, y respalda a mano
    // una restricción que la base aplica sobre otras dos columnas. Si se
    // acotara por empresa dejaría pasar un número ya usado por otra, y el
    // choque saldría como error de base de datos desde el par en vez de como
    // una respuesta. La DIAN no admite dos documentos con el mismo prefijo y
    // consecutivo, sea de la empresa que sea.
    //
    // Lo que la respuesta NO dice es de quién es el número.
    "SELECT id FROM fe_documents WHERE full_number = ? AND id != ?").get(numero, documentId);
  if (repetido) {
    return { ok: false, error: "PROVIDER_NUMBER_DUPLICATED",
             full_number: numero, other_document_id: repetido.id,
             detail: `El número ${numero} ya está en el documento ${repetido.id}. ` +
                     `Dos documentos con el mismo número es un problema con la ` +
                     `DIAN sin importar quién lo asignó.` };
  }

  const fNum2 = tenant.filtroDeActor(user);
  db.prepare(`UPDATE fe_documents SET prefix = ?, consecutive = ?, full_number = ?,
      status = 'NUMERADO', cufe = COALESCE(?, cufe), updated_at = datetime('now')
    WHERE id = ? AND ${fNum2.sql}`)
    .run(prefix, consecutive, numero, cufe, documentId, ...fNum2.params);

  logEvent(documentId, "NUMERADO", null, `Consecutivo ${numero} asignado por el proveedor`);
  return { ok: true, full_number: numero, prefix, consecutive,
           asignado_por: "PROVEEDOR", idempotency_key: d.idempotency_key };
}

function numberDocument(documentId, { user = null } = {}) {
  // GOS-85 · Numerar es gastar un consecutivo de la resolución. Hacerlo sobre
  // el documento de otra empresa le consume un número de SU rango, y un hueco
  // en la numeración es sancionable.
  const fNum = tenant.filtroDeActor(user);
  const d = db.prepare(
    `SELECT * FROM fe_documents WHERE id = ? AND ${fNum.sql}`)
    .get(documentId, ...fNum.params);
  if (!d) return { ok: false, error: "DOCUMENT_NOT_FOUND" };

  // El mismo alcance de organización que en `recordProviderNumber`, y por la
  // misma razón: numerar el documento de otra organización es la misma fuga.
  //
  // Lo agregué porque el detector de fugas lo estaba eximiendo por cercanía a
  // la comprobación de la función de arriba —la ventana de 25 líneas lo
  // alcanzaba— y una exención por vecindad es una exención falsa. Es mejor
  // hacerla verdadera que discutir la heurística.
  if (user && d.operation_id) {
    const padre = db.prepare(
      "SELECT organization_id FROM operations_spine WHERE id = ?").get(d.operation_id);
    const miOrg = user.organization_id ?? null;
    if (padre && padre.organization_id != null && miOrg != null &&
        Number(padre.organization_id) !== Number(miOrg)) {
      return { ok: false, error: "FUERA_DE_ALCANCE",
               detail: "El documento pertenece a otra organización." };
    }
  }

  if (d.status !== "BORRADOR") return { ok: false, error: "NOT_IN_DRAFT", status: d.status };

  // GOS-35 · En modo PROVEEDOR, GOS no asigna: anota lo que el proveedor
  // devolvió. Asignar un número propio acá crearía dos numeraciones paralelas
  // que nadie puede conciliar, y el error aparecería en la DIAN y no acá.
  if (NUMERA_EL_PROVEEDOR) {
    return { ok: false, error: "NUMBERING_IS_PROVIDERS",
             modo: MODO_NUMERACION,
             detail: "La numeración la asigna el proveedor tecnológico. Use " +
                     "`recordProviderNumber` con el número que devolvió su API. " +
                     "Para que GOS numere, FE_NUMERACION debe ser PROPIA." };
  }

  if (!d.resolution_id) return { ok: false, error: "RESOLUTION_REQUIRED" };

  // GOS-133 · La empresa del DOCUMENTO es la que tiene que ser titular de la
  // resolución. No se toma del usuario: un operador de plataforma cruza
  // empresas a propósito, y entonces la comprobación dependería de quién
  // teclea en vez de de quién factura.
  // ─── GOS-275 · RESERVAR EL NÚMERO Y ESTAMPARLO SON UNA SOLA COSA ─────────
  //
  // EL DEFECTO: `reserveNumber` gasta el consecutivo con un UPDATE sobre
  // `fe_resolutions`, y el UPDATE que lo ESTAMPA en el documento iba aparte,
  // sin transacción. Si el segundo falla, el número queda consumido y NINGÚN
  // documento lo lleva: un hueco en la numeración de la DIAN, que este mismo
  // archivo llama sancionable unas líneas más arriba.
  //
  // Y hay un caso que lo hace peor: `fe_documents` tiene índice único sobre
  // (prefijo, consecutivo). Si por un fallo anterior ya existe un documento
  // con ese número, el estampado revienta —y el contador YA avanzó—, así que
  // cada reintento quema otro número.
  //
  // En SQLite una sola sentencia es atómica, pero DOS no lo son. Y lo son
  // menos todavía con PostgreSQL y un pool, donde cada sentencia podría salir
  // por una conexión distinta y confirmarse sola (sección 4.8 del expediente).
  //
  // La transacción envuelve las dos escrituras Y la bitácora: si el estampado
  // falla, no queda ni número gastado ni evento que diga que se numeró.
  let r;
  const numerar = db.transaction(() => {
    r = reserveNumber(d.resolution_id, { organizationId: d.organization_id });
    if (!r.ok) return r;

  // ─── NUMERAR NO TOCA LA CLAVE DE IDEMPOTENCIA ─────────────────────────────
  //
  // Acá estaba el defecto, y era mío, del mismo día en que construí la
  // deduplicación. Esta línea hacía:
  //
  //     idempotency_key = `${r.full_number}:${d.payload_hash}`
  //
  // con lo cual SOBRESCRIBÍA la clave que había mandado el formulario, que es
  // justo la que `createDocument` consulta para deduplicar. Reproducido:
  //
  //   1. El formulario manda la clave "form-abc-123"  -> documento 1
  //   2. Se numera                                     -> SETP1, y la clave
  //                                                       "form-abc-123" deja
  //                                                       de existir
  //   3. El usuario reenvía el mismo formulario        -> documento 2, SETP2
  //
  // Dos facturas por una venta y DOS consecutivos de la DIAN quemados, que
  // solo se devuelven con nota crédito. Es literalmente el daño que este
  // mecanismo se construyó para evitar.
  //
  // La clave pertenece al ENVÍO DEL FORMULARIO. Numerar es otro evento y no
  // tiene por qué tocarla. Y re-numerar ya estaba bloqueado dos líneas arriba
  // por `status !== "BORRADOR"`, así que la sobrescritura no protegía nada: solo
  // rompía la deduplicación.
    const fNum3 = tenant.filtroDeActor(user);
    db.prepare(`UPDATE fe_documents SET prefix = ?, consecutive = ?, full_number = ?,
      status = 'NUMERADO', updated_at = datetime('now')
      WHERE id = ? AND ${fNum3.sql}`)
      .run(r.prefix, r.consecutive, r.full_number, documentId, ...fNum3.params);

    logEvent(documentId, "NUMERADO", null, `Consecutivo ${r.full_number}`);
    return { ok: true };
  });

  const hecho = numerar();
  // `reserveNumber` devuelve su propio rechazo —resolución vencida, rango
  // agotado, de otra empresa— y la transacción no escribió nada en ese caso.
  if (!hecho.ok) return hecho;
  // Se devuelve la clave del documento tal como está, sin inventar otra: quien
  // numeró puede necesitarla para correlacionar, y tiene que ser la misma con
  // la que el formulario se identificó.
  return { ok: true, ...r, idempotency_key: d.idempotency_key };
}

function transition(documentId, toStatus, { code, message, raw, cufe, providerDocId,
                                            userId = null } = {}) {
  // GOS-85 · Transicionar es mover el estado de un documento ante la DIAN.
  //
  // La función no recibía usuario, así que hubo que agregarlo. Sin él,
  // `filtroDeUsuario` devuelve `1=1` —conducta documentada para las llamadas
  // internas del propio motor, que son varias acá— y con él acota.
  const fTr = filtroDeUsuario(userId);
  const d = db.prepare(
    `SELECT id, status, full_number, issue_date, organization_id
       FROM fe_documents WHERE id = ? AND ${fTr.sql}`)
    .get(documentId, ...fTr.params);
  if (!d) return { ok: false, error: "DOCUMENT_NOT_FOUND" };
  if (!canTransition(d.status, toStatus)) {
    return { ok: false, error: "INVALID_TRANSITION", from: d.status, to: toStatus,
             allowed: STATUS[d.status] || [] };
  }

  // ─── GOS-94 · AL TRANSMITIR SE DICTAMINA LA OPORTUNIDAD ───────────────────
  //
  // > «Generación y transmisión inmediata: el mismo día en que ocurre la venta
  // >  o la prestación. Excepción por contingencia: solo con falla tecnológica
  // >  comprobada, 48 horas calendario después de restablecido el servicio.»
  //
  // ENVIANDO es el momento exacto en que la factura sale hacia el proveedor, y
  // es el único sitio del sistema donde se puede saber si salió el mismo día.
  //
  // NO BLOQUEA, Y ES LA DECISIÓN QUE MÁS CONVIENE EXPLICAR
  //
  // Negarse a transmitir una factura por llegar tarde no cumple la norma: la
  // deja incumplida PARA SIEMPRE, y sin rastro de que alguien lo intentara.
  // Transmitir tarde es una falta; no transmitir nunca es la misma falta más la
  // imposibilidad de corregirla. Así que se transmite y queda escrito: qué día
  // se emitió, cuántos días tarde va, y si había contingencia comprobada que lo
  // ampare. El motivo largo está en services/feContingencia.js.
  //
  // El evento se escribe SIEMPRE que no esté a tiempo, incluso si el envío
  // fracasa después: lo que se registra es que se transmitió tarde, y eso ya
  // pasó cuando se intentó.
  let oportunidad = null;
  if (toStatus === "ENVIANDO" && d.issue_date) {
    oportunidad = contingencia.dictamen({ issueDate: d.issue_date,
                                          organizationId: d.organization_id });
    if (!oportunidad.a_tiempo) {
      logEvent(documentId, "TRANSMISION_TARDIA", oportunidad.estado, oportunidad.detail,
               oportunidad);
    }
  }

  db.transaction(() => {
    const sets = ["status = ?", "updated_at = datetime('now')"];
    const vals = [toStatus];
    if (cufe)          { sets.push("cufe = ?");            vals.push(cufe); }
    if (providerDocId) { sets.push("provider_doc_id = ?"); vals.push(providerDocId); }
    if (toStatus === "ENVIANDO") sets.push("attempts = attempts + 1");
    if (toStatus === "ERROR_TRANSPORTE" || toStatus === "RECHAZADA_DIAN") {
      sets.push("last_error = ?"); vals.push(message ?? code ?? "sin detalle");
    }
    vals.push(documentId);
    const fTr2 = filtroDeUsuario(userId);
    db.prepare(`UPDATE fe_documents SET ${sets.join(", ")} WHERE id = ? AND ${fTr2.sql}`)
      .run(...vals, ...fTr2.params);
  })();

  logEvent(documentId, toStatus, code, message, raw);
  return { ok: true, from: d.status, to: toStatus, full_number: d.full_number,
           ...(oportunidad && !oportunidad.a_tiempo ? { oportunidad } : {}) };
}

function logEvent(documentId, eventType, code, message, raw) {
  try {
    db.prepare(`INSERT INTO fe_events (document_id, event_type, code, message, raw_payload)
                VALUES (?,?,?,?,?)`).run(documentId, eventType, code ?? null,
      message ?? null, raw ? JSON.stringify(raw) : null);
  } catch { /* el registro de eventos nunca bloquea */ }
}

// El facturador conserva el XML firmado: la obligación es suya, no del proveedor.
function storeFiles({ documentId, xmlSigned, pdfRef, appResponse, userId = null }) {
  // GOS-85 · Guardar el XML firmado del documento de otra empresa es escribir
  // en su archivo legal: la obligación de conservarlo cinco años es del
  // facturador.
  const fSf = filtroDeUsuario(userId);
  const d = db.prepare(
    `SELECT id FROM fe_documents WHERE id = ? AND ${fSf.sql}`).get(documentId, ...fSf.params);
  if (!d) return { ok: false, error: "DOCUMENT_NOT_FOUND" };
  if (!xmlSigned) return { ok: false, error: "XML_REQUIRED",
    detail: "Sin el XML firmado no se cumple la obligación de conservación." };

  const sha = crypto.createHash("sha256").update(xmlSigned).digest("hex");
  db.prepare(`INSERT INTO fe_document_files (document_id, xml_signed, xml_sha256, pdf_ref, app_response)
    VALUES (?,?,?,?,?)
    ON CONFLICT(document_id) DO UPDATE SET
      xml_signed = excluded.xml_signed, xml_sha256 = excluded.xml_sha256,
      pdf_ref = excluded.pdf_ref, app_response = excluded.app_response,
      stored_at = datetime('now')`).run(documentId, xmlSigned, sha, pdfRef ?? null,
      appResponse ?? null);
  return { ok: true, xml_sha256: sha };
}

// Documentos atascados: no llegaron a estado final y llevan tiempo quietos.
function stuckDocuments(minutes = 15) {
  const marks = FINAL_STATUSES.map(() => "?").join(",");
  // ALCANCE GLOBAL A PROPOSITO: `stuckDocuments` es la vigilancia de
  // documentos atascados y tiene que ver los de TODAS las empresas: un
  // documento trabado sin transmitir es una obligación vencida, y acotar esta
  // consulta dejaría las de las demás empresas sin vigilar.
  return db.prepare(`SELECT id, full_number, doc_type, status, attempts, last_error, updated_at
    FROM fe_documents
    WHERE status NOT IN (${marks}) AND status != 'BORRADOR'
      AND updated_at <= datetime('now', ?)
    ORDER BY updated_at`).all(...FINAL_STATUSES, `-${Number(minutes)} minutes`);
}

module.exports = {
  DOC_TYPES, STATUS, FINAL_STATUSES,
  canTransition, reserveNumber, resolutionHealth, computeTotals,
  netoConRetencion, previsualizar,
  createDocument, numberDocument, recordProviderNumber, transition, logEvent, storeFiles,
  MODO_NUMERACION, NUMERA_EL_PROVEEDOR,
  stuckDocuments, payloadHash, ALGO_HUELLA, round, diasFuturoMax,
  PLAZO_NORMAL, PLAZO_EXCEPCIONAL,
  avisoDeRegimen,
};
