"use strict";
// GOS-41 · Recibos de caja, egresos, caja menor y legalización de viáticos.
//
// LOS CUATRO SON EL MISMO OBJETO
//
//   RECIBO_CAJA            ENTRADA
//   COMPROBANTE_EGRESO     SALIDA
//   RECIBO_CAJA_MENOR      SALIDA, de un fondo de área
//   LEGALIZACION_VIATICOS  SALIDA, contra un anticipo
//
// LA DIRECCIÓN SE DERIVA DEL TIPO Y NO SE CAPTURA
//
// Si fuera un campo, existiría un «recibo de caja» que saca dinero: el saldo
// bajaría y el papel diría ingreso. Derivarla hace imposible esa clase de error,
// igual que derivar los estados terminales del despacho de su máquina de estados
// en lugar de escribirlos a mano —donde puse ENTREGADO y estaba mal—.
//
// LAS DOS PROPIEDADES QUE ESTE ARCHIVO DEFIENDE
//
//   1. El saldo de un fondo NUNCA queda negativo. Un fondo en rojo no es un
//      fondo: es dinero que alguien puso de su bolsillo o que no está.
//   2. El saldo guardado CUADRA con la suma de sus movimientos. Se mantienen las
//      dos cosas por separado a propósito: un saldo que solo se calcula no se
//      puede comparar con nada, y la diferencia entre lo guardado y lo sumado es
//      justo lo que delata un movimiento perdido.

const crypto = require("node:crypto");
const db     = require("../db/database");
const M      = require("./money");
const cifras = require("../utils/cifras");
const fecha  = require("../utils/fechaLocal");
const consecutivo = require("./consecutivo");

// El tipo decide la dirección. Un tipo que no esté acá no existe.
const TIPOS = {
  RECIBO_CAJA:           { direction: "ENTRADA", deFondo: false, requiereAuth: false },
  COMPROBANTE_EGRESO:    { direction: "SALIDA",  deFondo: false, requiereAuth: true  },
  RECIBO_CAJA_MENOR:     { direction: "SALIDA",  deFondo: true,  requiereAuth: false },
  LEGALIZACION_VIATICOS: { direction: "SALIDA",  deFondo: false, requiereAuth: true  },
};

const PREFIJO = {
  RECIBO_CAJA: "RC", COMPROBANTE_EGRESO: "CE",
  RECIBO_CAJA_MENOR: "CM", LEGALIZACION_VIATICOS: "LV",
};

const TRANSICIONES = {
  BORRADOR:   ["PRESENTADO", "ANULADO"],
  PRESENTADO: ["AUTORIZADO", "RECHAZADO", "ANULADO"],
  RECHAZADO:  ["BORRADOR", "ANULADO"],
  AUTORIZADO: ["PAGADO", "ANULADO"],
  PAGADO:     ["ANULADO"],
  ANULADO:    [],
};
const ESTADOS_FINALES = new Set(
  Object.entries(TRANSICIONES).filter(([, s]) => s.length === 0).map(([e]) => e));

// Los estados en que el movimiento YA afecta el saldo del fondo. Un borrador no
// sacó plata; un documento anulado o rechazado la devolvió.
const ESTADOS_VIVOS = ["BORRADOR", "PRESENTADO", "AUTORIZADO", "PAGADO"];

const ALGO_HUELLA = "v1";

// ─── GOS-338 · Mover el saldo de un fondo, en un solo sitio ──────────────────
//
// Había CUATRO `UPDATE cj_funds SET balance = balance ± ?` repartidos por este
// archivo: el gasto que descuenta, el rechazo que devuelve, la transición que
// vuelve a descontar y la anulación que devuelve. Cuatro copias de la misma
// regla, y este repositorio ya pagó varias veces el precio de arreglar una de
// las copias y dejar las otras.
//
// Lo que cambia además de la repetición: la aritmética pasa a `balance_minor`,
// que es INTEGER. `balance = balance - ?` sobre REAL es coma flotante dentro de
// SQLite —300 gastos de 0,10 dejan 969,9999999999932 en vez de 970— y eso
// impide comparar el saldo por igualdad, que es lo que un fondo de caja menor
// necesita: tiene que coincidir con los billetes de la caja.
//
// `balance_minor = balance_minor ± ?` es entero: EXACTO y atómico a la vez. No
// se lee-y-escribe desde JavaScript a propósito, aunque el motor de dinero
// estuviera a mano: eso abriría una ventana entre el SELECT y el UPDATE, hoy no
// alcanzable —un proceso, better-sqlite3 síncrono— y alcanzable con PostgreSQL.
// Es el mismo error que GOS-48 tuvo que corregir en su segunda pasada.
//
// La columna REAL se mueve en el MISMO UPDATE para que nada de lo que la lee se
// rompa. Es un espejo, no la fuente: la conciliación compara los enteros.
function moverSaldo(fundId, signo, montoDecimal, currency, alcance) {
  const menor = M.toMinor(M.fromDecimal(montoDecimal, currency || M.DEFAULT_CURRENCY));
  const op = signo === "-" ? "-" : "+";
  return db.prepare(`UPDATE cj_funds
       SET balance_minor = COALESCE(balance_minor, 0) ${op} ?,
           balance       = balance ${op} ?
     WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .run(menor, montoDecimal, fundId,
         alcance?.crossOrg ? 1 : 0, alcance?.organizationId ?? null);
}

const numeroCanonico = (v) =>
  v === null || v === undefined || v === "" ? null : Number(v);

function huellaDe(doc) {
  return crypto.createHash("sha256").update(JSON.stringify({
    v: ALGO_HUELLA, t: doc.doc_type ?? null, n: doc.doc_number ?? null,
    d: doc.direction ?? null, f: doc.doc_date ?? null,
    c: doc.currency ?? null, a: numeroCanonico(doc.amount),
    p: doc.counterparty_name ?? null, con: doc.concept ?? null,
    fo: numeroCanonico(doc.fund_id), op: numeroCanonico(doc.operation_id),
  })).digest("hex");
}

// ─── La UVT y el límite de pagos en efectivo ────────────────────────────────
//
// LO QUE EL DUEÑO PIDIÓ, Y LA CORRECCIÓN QUE LE DEBO
//
//   «La caja estándar Colombia desde lo mínimo hasta lo máximo recomendado.»
//
// NO EXISTE una norma colombiana que fije un mínimo ni un máximo de caja menor.
// Eso es política interna de cada empresa. Lo que la norma SÍ limita es otra
// cosa: la DEDUCIBILIDAD de los pagos en efectivo, artículo 771-5 del Estatuto
// Tributario. Son dos asuntos distintos, y confundirlos haría creer que un tope
// de caja menor es obligatorio cuando es una recomendación.
//
// Y HAY UN HALLAZGO QUE LE SIRVE MÁS QUE EL TOPE
//
// El límite individual de 100 UVT para pagos en efectivo —unos 5,2 millones con
// la UVT de 2026— tiene una excepción que cubre justo a esta empresa: el
// Concepto DIAN 010383 de 2026 reconsideró la doctrina y precisó que los
// contribuyentes del parágrafo 5, entre ellos el SECTOR AGROPECUARIO, no están
// sujetos a ese tope individual.
//
// Eso importa porque GLV paga ganado en efectivo en la finca. Bloquear los pagos
// sobre 100 UVT habría trabado compras legítimas; ignorar el asunto habría
// perdido deducciones. Así que se AVISA, con la excepción dicha, y no se bloquea.
//
// Los topes AGREGADOS del artículo siguen aplicando y las fuentes que consulté
// discrepan en los porcentajes —35 %, 40 %, 45 %— así que ningún porcentaje se
// escribe acá: eso se calcula al cierre del año con el contador, no en el
// momento de cargar un gasto.
const UVT_ANO_POR_OMISION = 2026;

function uvtDe(ano) {
  const fila = db.prepare("SELECT * FROM cj_uvt WHERE year = ?").get(ano);
  if (fila) return fila;
  // Sin UVT del año se usa la última EN FIRME, nunca una propuesta: un límite
  // calculado con un proyecto de resolución es un límite inventado.
  return db.prepare(
    "SELECT * FROM cj_uvt WHERE confirmed = 1 ORDER BY year DESC LIMIT 1").get() || null;
}

// 100 UVT es el umbral del parágrafo 2 del artículo 771-5.
const UVT_PAGO_INDIVIDUAL = 100;

function avisoDeEfectivo({ amount, currency, paymentMethod, docDate }) {
  if (currency !== "COP") return null;
  if (!/efectivo|caja|cash/i.test(String(paymentMethod || ""))) return null;

  const ano = Number(String(docDate || "").slice(0, 4)) || UVT_ANO_POR_OMISION;
  const uvt = uvtDe(ano);
  if (!uvt) return null;

  const umbral = Number(uvt.value) * UVT_PAGO_INDIVIDUAL;
  if (Number(amount) <= umbral) return null;

  return `Este pago en efectivo (${amount}) pasa de 100 UVT ` +
         `(${umbral} con la UVT de ${uvt.year}, ${uvt.source}). El artículo 771-5 ` +
         `del Estatuto Tributario exige el sistema financiero para pagos ` +
         `individuales sobre ese monto —pero el Concepto DIAN 010383 de 2026 ` +
         `precisó que el SECTOR AGROPECUARIO no está sujeto a ese tope ` +
         `individual—. Si esta compra es agropecuaria, está cubierta; si no, el ` +
         `pago debería ir por banco o la deducción se pierde. Los topes agregados ` +
         `del artículo siguen aplicando y se revisan al cierre con el contador.` +
         (uvt.confirmed ? "" : ` ATENCIÓN: la UVT de ${uvt.year} usada todavía ` +
          `no está en firme.`);
}

// ─── El alcance ─────────────────────────────────────────────────────────────
//
// Como en el documento soporte: la comprobación vive en el servicio, donde se
// toca el dato, y no en la ruta. Puesta solo en las rutas, la que se escriba
// mañana entra por el costado — ya pasó dos veces hoy.
function documentoEnAlcance(documentId, alcance = {}) {
  return db.prepare(`SELECT * FROM cj_documents
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(documentId, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);
}

function fondoEnAlcance(fundId, alcance = {}) {
  return db.prepare(`SELECT * FROM cj_funds
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(fundId, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);
}

// ─── El consecutivo ─────────────────────────────────────────────────────────

function siguienteNumero(docType, organizationId) {
  const year = Number(fecha.hoy().slice(0, 4));
  return db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO cj_sequences
      (doc_type, organization_id, year, last_number) VALUES (?,?,?,0)`)
      .run(docType, organizationId ?? null, year);
    db.prepare(`UPDATE cj_sequences SET last_number = last_number + 1
      WHERE doc_type = ? AND organization_id IS ? AND year = ?`)
      .run(docType, organizationId ?? null, year);
    const { last_number } = db.prepare(`SELECT last_number FROM cj_sequences
      WHERE doc_type = ? AND organization_id IS ? AND year = ?`)
      .get(docType, organizationId ?? null, year);
    // GOS-480 · EL CÓDIGO LLEVA LA EMPRESA.
    //
    // La serie YA era por empresa —`cj_sequences` tiene su fila por empresa y
    // por año—, pero el código que se imprimía NO lo decía: las dos empresas
    // del grupo sacaban `RC-2026-000001`. Dos comprobantes de caja distintos
    // con el mismo número es exactamente lo que no se puede defender ante
    // nadie, y es el mismo defecto que el de los despachos, que ya se cerró
    // exigiendo el segmento.
    //
    // Este módulo se había escrito su propio consecutivo en vez de usar el
    // compartido —`porPrefijoYAnio`, que lo usan ocho de once módulos—, así que
    // la regla estaba escrita dos veces y se arregló una sola. No cambio el
    // mecanismo: la tabla de secuencias es MÁS robusta que derivar el número
    // del máximo de la tabla de documentos, porque borrar un documento no
    // reusa su número. Lo que tomo prestado es solo el segmento, del mismo
    // sitio, para que no vuelvan a divergir.
    //
    // Sin empresa el formato NO cambia: `serieDeEmpresa(null)` devuelve vacío,
    // así que los códigos ya emitidos siguen siendo legítimos y no hay que
    // reescribir ninguno.
    const empresa = consecutivo.serieDeEmpresa(organizationId);
    return `${PREFIJO[docType]}-${empresa}${year}-${
      String(last_number).padStart(6, "0")}`;
  })();
}

// ─── El fondo de caja menor ─────────────────────────────────────────────────

function abrirFondo({ fundCode, name, area, holderId, currency = "COP",
                      assignedAmount, organizationId, userId }) {
  if (!fundCode || !name) {
    return { ok: false, error: "CODIGO_Y_NOMBRE_REQUERIDOS" };
  }
  const monto = cifras.leerCifra(assignedAmount, "monto asignado", { requerido: true });
  if (!monto.ok) return monto;

  // El fondo arranca con su monto asignado como saldo: es la plata que se
  // entregó. Arrancar en cero y esperar un «recibo de caja» para cargarlo
  // sería más puro y menos cierto: la plata se entrega al abrirlo.
  try {
    // GOS-338 · El saldo va también en unidades menores ENTERAS, que es la
    // columna sobre la que se hace la aritmética. La REAL se mantiene como
    // espejo para lo que ya la lee.
    const menor = M.toMinor(M.fromDecimal(monto.value, currency));
    const info = db.prepare(`INSERT INTO cj_funds
      (fund_code, name, organization_id, area, holder_id, currency,
       assigned_amount, balance, assigned_amount_minor, balance_minor, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(fundCode, name, organizationId ?? null, area ?? null, holderId ?? null,
           currency, monto.value, monto.value, menor, menor, userId ?? null);
    return { ok: true, id: info.lastInsertRowid, balance: monto.value,
             balance_minor: menor };
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) {
      return { ok: false, error: "FONDO_YA_EXISTE", fund_code: fundCode };
    }
    throw e;
  }
}

// ¿El saldo guardado cuadra con la suma de sus movimientos?
//
// Es la comprobación que hace útil tener el saldo guardado. Un saldo que solo se
// calcula siempre «cuadra» consigo mismo y no delata nada; dos números que
// deberían coincidir sí delatan un movimiento perdido o aplicado dos veces.
function verificarFondo(fundId, alcance) {
  const f = fondoEnAlcance(fundId, alcance);
  if (!f) return { ok: false, error: "FONDO_NO_ENCONTRADO" };

  // La suma lleva su propio filtro de organización, aunque el fondo ya se
  // comprobó. Si faltara, el saldo «calculado» de un fondo podría incluir
  // movimientos de otra empresa que apuntaran al mismo número de fondo, y
  // entonces la comprobación que existe para detectar descuadres sería la que
  // los crea.
  // GOS-65 · EL SALDO DEL FONDO SE SUMA EN UNIDADES MENORES, NO EN SQL
  //
  // Acá iban dos `SUM(CASE ...)` sobre `amount`, que es REAL, y después el
  // motor de dinero restaba los dos resultados.
  //
  // Lo medí: SQLite 3.45 compensa la suma y la deriva no llegaba a medio
  // centavo, así que no había un descuadre falso saliendo hoy. Lo que había es
  // una dependencia de esa compensación, y la migración a PostgreSQL está en la
  // cola de trabajo: allí `SUM(double precision)` no compensa.
  //
  // De este número sale `cuadra`, o sea si el sistema reporta un descuadre de
  // caja. Un descuadre falso es una alarma que se aprende a ignorar, y entonces
  // el de verdad tampoco se mira: vale la pena que no dependa del motor.
  //
  // Mi primer detector de este commit NO vio este sitio: buscaba la palabra de
  // dinero pegada a `SUM(`, y acá lo que va pegado es `CASE`. Lo encontré al
  // ampliar el detector para que leyera todo el contenido del paréntesis.
  const movimientos = db.prepare(`SELECT direction, amount
    FROM cj_documents
   WHERE fund_id = ? AND (? = 1 OR organization_id IS ?)
     AND state IN (${ESTADOS_VIVOS.map(() => "?").join(",")})`)
    .all(fundId, alcance?.crossOrg ? 1 : 0, alcance?.organizationId ?? null,
         ...ESTADOS_VIVOS);

  const mov = {
    salidas: M.toDecimal(M.sumRates(
      movimientos.filter(m => m.direction === "SALIDA").map(m => m.amount ?? 0),
      f.currency, 2)),
    entradas: M.toDecimal(M.sumRates(
      movimientos.filter(m => m.direction === "ENTRADA").map(m => m.amount ?? 0),
      f.currency, 2)),
  };

  const esperado = M.toDecimal(M.sub(
    M.sumRates([f.assigned_amount, mov.entradas], f.currency, 2) >= 0
      ? M.fromDecimal(M.sumRates([f.assigned_amount, mov.entradas], f.currency, 2), f.currency)
      : M.zero(f.currency),
    M.fromDecimal(mov.salidas, f.currency)));

  // ─── GOS-338 · La comparación es EXACTA, sobre unidades menores enteras ────
  //
  // Acá había `Math.abs(Number(f.balance) - esperado) < 0.005`: una tolerancia
  // de medio centavo que existía porque `balance` es REAL y `balance = balance
  // - ?` acumula coma flotante dentro de SQLite. Demostrado: 300 gastos de 0,10
  // dejan 969,9999999999932 en vez de 970.
  //
  // Esa tolerancia hacía su trabajo —sin ella el fondo salía descuadrado por
  // 10⁻¹²— y al hacerlo TAPABA cualquier descuadre real menor que medio
  // centavo. Un fondo de caja menor es el único número del sistema que tiene
  // que coincidir con los billetes de la caja, así que medio centavo de margen
  // es medio centavo que nadie va a buscar.
  //
  // Con la aritmética en `balance_minor` la comparación es de enteros y no
  // necesita margen. Mientras una fila vieja no tenga su entero relleno
  // —`balance_minor` en nulo— se cae a la comparación con tolerancia y SE DICE
  // cuál se usó: una conciliación que no dice con qué precisión comparó no se
  // puede auditar.
  const esperadoMenor = M.toMinor(M.fromDecimal(esperado, f.currency));
  const exacta = f.balance_minor !== null && f.balance_minor !== undefined;

  // ─── Y LAS DOS COLUMNAS TIENEN QUE DECIR LO MISMO ─────────────────────────
  //
  // Esto salió de una prueba que se puso roja con mi propio cambio, y el
  // hallazgo vale más que el cambio: la prueba simula una corrección a mano
  // —`UPDATE cj_funds SET balance = 50`— y comprobaba que la conciliación la
  // detecte. Con la comparación pasada a enteros, `balance_minor` seguía
  // teniendo el valor bueno y la conciliación respondía «cuadra».
  //
  // O sea que al partir el saldo en dos columnas creé una invariante nueva
  // —«las dos dicen lo mismo»— y nada la comprobaba. Una invariante que nada
  // comprueba es una que se rompe: cualquier corrección a mano, respaldo
  // restaurado a medias o endpoint futuro que toque una sola columna dejaría
  // las dos en desacuerdo, y el espejo es lo que la pantalla muestra.
  //
  // Un desacuerdo entre las dos es un descuadre POR SÍ MISMO, y se nombra
  // aparte: no es «el saldo no coincide con los movimientos», es «el saldo no
  // coincide consigo mismo», y se arregla de otra forma.
  const espejoMenor = M.toMinor(M.fromDecimal(Number(f.balance || 0), f.currency));
  const espejoDeAcuerdo = !exacta || Number(f.balance_minor) === espejoMenor;

  const cuadra = (exacta
    ? Number(f.balance_minor) === esperadoMenor
    : Math.abs(Number(f.balance) - esperado) < 0.005) && espejoDeAcuerdo;
  return { ok: true, fund_id: fundId, balance_guardado: Number(f.balance),
           balance_calculado: esperado, asignado: Number(f.assigned_amount),
           balance_minor: exacta ? Number(f.balance_minor) : null,
           balance_calculado_minor: esperadoMenor,
           // Con qué se comparó, para que la respuesta se pueda auditar.
           comparacion: exacta ? "EXACTA_EN_UNIDADES_MENORES"
                               : "TOLERANCIA_DE_MEDIO_CENTAVO",
           ...(exacta ? {} : {
             aviso_comparacion:
               "Este fondo todavía no tiene su saldo en unidades menores " +
               "enteras, así que la comparación usó una tolerancia de medio " +
               "centavo y un descuadre menor que eso no se vería. Se rellena " +
               "solo en el próximo arranque.",
           }),
           salidas: Number(mov.salidas), entradas: Number(mov.entradas), cuadra,
           espejo_de_acuerdo: espejoDeAcuerdo,
           ...(espejoDeAcuerdo ? {} : { balance_espejo_minor: espejoMenor }),
           // Los dos descuadres se nombran APARTE porque se arreglan de forma
           // distinta: uno es revisar los movimientos, el otro es que alguien
           // escribió una sola de las dos columnas del saldo.
           ...(cuadra ? {} : {
             detail: !espejoDeAcuerdo
               ? "El saldo no coincide CONSIGO MISMO: la columna entera dice " +
                 `${Number(f.balance_minor)} y la decimal dice ${Number(f.balance)}. ` +
                 "Algo escribió una sola de las dos —una corrección a mano, un " +
                 "respaldo restaurado a medias—. No siga usando el fondo: hasta " +
                 "saber cuál de las dos es la buena, no se sabe cuánta plata hay."
               : "El saldo guardado no coincide con la suma de los movimientos. " +
                 "Alguno se aplicó dos veces o se perdió: hay que revisar los " +
                 "movimientos del fondo antes de seguir usándolo.",
           }) };
}

// ─── Crear ──────────────────────────────────────────────────────────────────

const porClaveDeFormulario = (clave, organizationId) => db.prepare(
  `SELECT id, doc_number, state FROM cj_documents
    WHERE idempotency_key = ? AND organization_id IS ?`)
  .get(String(clave), organizationId ?? null);

function crear({ docType, organizationId, area, fundId, counterpartyName,
                 counterpartyId, concept, expenseCategory, docDate, currency,
                 exchangeRate, amount, paymentMethod, bankAccount, reference,
                 operationId, advanceId, idempotencyKey = null, userId = null,
                 alcance = {} }) {

  const tipo = TIPOS[docType];
  if (!tipo) {
    return { ok: false, error: "TIPO_INVALIDO", valid: Object.keys(TIPOS),
             detail: `"${docType}" no es un tipo de documento de caja.` };
  }

  if (idempotencyKey) {
    const previo = porClaveDeFormulario(idempotencyKey, organizationId ?? null);
    if (previo) {
      return { ok: true, id: previo.id, doc_number: previo.doc_number,
               state: previo.state, deduplicado: true,
               detail: "Este formulario ya se había enviado. Se devuelve el " +
                       "documento que creó en lugar de registrar el gasto dos veces." };
    }
  }

  if (!counterpartyName) {
    return { ok: false, error: "CONTRAPARTE_REQUERIDA",
             detail: "Sin saber a quién se le pagó o de quién se recibió, el " +
                     "documento no soporta nada." };
  }
  if (!concept) {
    return { ok: false, error: "CONCEPTO_REQUERIDO",
             detail: "El concepto es lo que explica POR QUÉ se movió la plata. " +
                     "Sin él, en una revisión el movimiento no se puede defender." };
  }

  const hoy = fecha.hoy();
  docDate = docDate || hoy;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(docDate)) ||
      Number.isNaN(Date.parse(`${docDate}T00:00:00Z`))) {
    return { ok: false, error: "FECHA_INVALIDA",
             detail: `La fecha debe ser AAAA-MM-DD, llegó "${docDate}".` };
  }
  // Un movimiento de dinero con fecha futura no ocurrió. A diferencia de la
  // factura, acá no hay caso legítimo de adelanto.
  if (fecha.diasEntre(hoy, String(docDate).slice(0, 10)) > 0) {
    return { ok: false, error: "FECHA_FUTURA", doc_date: docDate, hoy,
             detail: "Un movimiento de caja con fecha futura no ocurrió todavía. " +
                     "La plata ya se movió o no hay nada que registrar." };
  }

  currency = currency || "COP";
  const monto = cifras.leerCifra(amount, "monto", { requerido: true });
  if (!monto.ok) return monto;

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

  // ─── El fondo, para la caja menor ─────────────────────────────────────────
  let fondo = null;
  if (tipo.deFondo) {
    if (!fundId) {
      return { ok: false, error: "FONDO_REQUERIDO",
               detail: "Un recibo de caja menor sale de un fondo de área: sin " +
                       "decir de cuál, el gasto no se le descuenta a nadie." };
    }
    fondo = fondoEnAlcance(fundId, alcance);
    if (!fondo) return { ok: false, error: "FONDO_NO_ENCONTRADO" };
    if (!fondo.active) {
      return { ok: false, error: "FONDO_CERRADO", closed_at: fondo.closed_at,
               detail: `El fondo ${fondo.fund_code} está cerrado: no se le puede ` +
                       `cargar un gasto nuevo.` };
    }
    if (String(fondo.currency) !== String(currency)) {
      return { ok: false, error: "MONEDA_DISTINTA_DEL_FONDO",
               fondo: fondo.currency, documento: currency,
               detail: `El fondo está en ${fondo.currency} y el gasto en ` +
                       `${currency}. Descontarlo exigiría una tasa, y el saldo del ` +
                       `fondo dependería de qué tasa usó cada quien.` };
    }

    // EL SALDO NO QUEDA NEGATIVO. Un fondo en rojo no es un fondo: es dinero
    // que alguien puso de su bolsillo o que no está.
    const resta = M.toDecimal(M.sub(M.fromDecimal(fondo.balance, currency),
                                    M.fromDecimal(monto.value, currency)));
    if (resta < 0) {
      return { ok: false, error: "SALDO_INSUFICIENTE",
               saldo: Number(fondo.balance), gasto: monto.value, quedaria: resta,
               detail: `El fondo ${fondo.fund_code} tiene ${fondo.balance} y el ` +
                       `gasto es de ${monto.value}: quedaría en ${resta}. Un fondo ` +
                       `en rojo es plata que alguien puso de su bolsillo o que no ` +
                       `está. Reponga el fondo con un recibo de caja antes.` };
    }
  }

  // ─── La legalización, contra su anticipo ──────────────────────────────────
  //
  // Es la misma forma del tope de la nota crédito que cerré antes: no se puede
  // legalizar más de lo que se anticipó, y las legalizaciones anteriores SE
  // SUMAN. Comprobar una sola deja pasar tres legalizaciones parciales que entre
  // todas pasan del anticipo.
  if (docType === "LEGALIZACION_VIATICOS") {
    if (!advanceId) {
      return { ok: false, error: "ANTICIPO_REQUERIDO",
               detail: "Una legalización de viáticos legaliza un anticipo: sin " +
                       "decir cuál, no se sabe contra qué se está rindiendo." };
    }
    const anticipo = documentoEnAlcance(advanceId, alcance);
    if (!anticipo) return { ok: false, error: "ANTICIPO_NO_ENCONTRADO" };
    if (anticipo.direction !== "SALIDA") {
      return { ok: false, error: "ANTICIPO_NO_ES_UNA_SALIDA",
               detail: "Lo que se legaliza es plata que SALIÓ. Un recibo de caja " +
                       "no es un anticipo." };
    }
    if (String(anticipo.currency) !== String(currency)) {
      return { ok: false, error: "MONEDA_DISTINTA_DEL_ANTICIPO",
               anticipo: anticipo.currency, legalizacion: currency };
    }
    if (String(docDate).slice(0, 10) < String(anticipo.doc_date).slice(0, 10)) {
      return { ok: false, error: "LEGALIZACION_ANTES_DEL_ANTICIPO",
               anticipo: anticipo.doc_date, legalizacion: docDate,
               detail: "No se puede legalizar un anticipo antes de recibirlo." };
    }

    // La suma lleva el filtro de organización aunque el anticipo ya se
    // comprobó: `cj_documents` SÍ tiene columna de organización —a diferencia de
    // `fe_documents`, que la hereda— así que acá no hay excusa para dejarla
    // fuera. Una consulta que se acota sola no depende de que la comprobación de
    // arriba siga estando.
    // GOS-65 · La suma, en unidades menores y no en SQL. `SUM` sobre columnas
    // REAL arrastra el error de cada término: medido, cien valores de
    // 1 234 567,89 dan 123 456 788,99999999. Pasar ESE resultado por el motor
    // de dinero no arregla nada, porque el error ya está dentro.
    const previasFilas = db.prepare(`SELECT amount
        FROM cj_documents
       WHERE advance_id = ? AND doc_type = 'LEGALIZACION_VIATICOS'
         AND state NOT IN ('ANULADO', 'RECHAZADO')
         AND (? = 1 OR organization_id IS ?)`)
      .all(advanceId, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);
    const previas = { acumulado: M.toDecimal(M.sumRates(
      previasFilas.map(f => f.amount), currency, 2)) };
    const acumulado = M.toDecimal(
      M.fromDecimal(M.sumRates([previas.acumulado, monto.value], currency, 2), currency));

    if (acumulado > Number(anticipo.amount)) {
      return { ok: false, error: "LEGALIZACION_EXCEDE_EL_ANTICIPO",
               anticipo: Number(anticipo.amount),
               legalizaciones_previas: Number(previas.acumulado),
               esta: monto.value, acumulado,
               detail: `El anticipo fue de ${anticipo.amount} y con esta ` +
                       `legalización el acumulado queda en ${acumulado}` +
                       (Number(previas.acumulado) > 0
                         ? ` (ya había ${previas.acumulado} legalizado)` : "") +
                       `. Lo que se gastó por encima del anticipo no se legaliza: ` +
                       `se pide como reembolso aparte, que es otro documento y ` +
                       `otra autorización.` };
    }
  }

  // ─── La regla de gasto de la organización, si existe ──────────────────────
  //
  // Si no hay regla registrada, NO se inventa un tope. Una tabla vacía dice
  // «falta decidir»; un valor por omisión diría «ya está decidido», y el día que
  // alguien rechace un gasto citando un tope que yo me inventé, el sistema
  // habría decidido una política de la empresa.
  let avisoRegla = null;
  if (expenseCategory) {
    const regla = db.prepare(`SELECT * FROM cj_expense_rules
      WHERE organization_id IS ? AND expense_category = ? AND currency = ? AND active = 1`)
      .get(organizationId ?? null, expenseCategory, currency);

    if (regla?.max_amount != null && monto.value > Number(regla.max_amount)) {
      return { ok: false, error: "GASTO_SOBRE_EL_TOPE",
               categoria: expenseCategory, tope: Number(regla.max_amount),
               monto: monto.value,
               detail: `El tope de ${expenseCategory} es ${regla.max_amount} y el ` +
                       `gasto es de ${monto.value}.` +
                       (regla.note ? ` ${regla.note}` : "") };
    }
    if (!regla) {
      avisoRegla = `No hay tope registrado para la categoría "${expenseCategory}": ` +
                   `el gasto entra sin comprobarse contra ninguno. Los topes por ` +
                   `categoría se fijan desde la configuración y están pendientes ` +
                   `de decidir.`;
    }
  }

  const numero = siguienteNumero(docType, organizationId ?? null);

  let id;
  try {
    id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO cj_documents
        (doc_number, doc_type, direction, organization_id, area, fund_id,
         counterparty_name, counterparty_id, concept, expense_category,
         doc_date, currency, exchange_rate, amount, payment_method, bank_account,
         reference, operation_id, advance_id, state, payload_hash_algo,
         idempotency_key, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'BORRADOR',?,?,?)`)
        .run(numero, docType, tipo.direction, organizationId ?? null, area ?? null,
             tipo.deFondo ? fundId : null, counterpartyName, counterpartyId ?? null,
             concept, expenseCategory ?? null, docDate, currency, exchangeRate,
             monto.value, paymentMethod ?? null, bankAccount ?? null,
             reference ?? null, operationId ?? null,
             docType === "LEGALIZACION_VIATICOS" ? advanceId : null,
             ALGO_HUELLA, idempotencyKey ? String(idempotencyKey) : null,
             userId ?? null);

      // El saldo del fondo se mueve DENTRO de la misma transacción que crea el
      // documento. Fuera de ella, un fallo entre las dos dejaría un gasto que no
      // se descontó o un descuento sin gasto.
      if (tipo.deFondo) {
        moverSaldo(fundId, "-", monto.value, currency, alcance);
      }
      return info.lastInsertRowid;
    })();
  } catch (e) {
    const choque = /UNIQUE/i.test(e.message) && /idempotency_key/i.test(e.message);
    const previo = choque && idempotencyKey &&
                   porClaveDeFormulario(idempotencyKey, organizationId ?? null);
    if (previo) {
      return { ok: true, id: previo.id, doc_number: previo.doc_number,
               state: previo.state, deduplicado: true, carrera: true,
               detail: "Este formulario se envió dos veces a la vez. Se devuelve " +
                       "el documento del primer envío." };
    }
    throw e;
  }

  const guardado = documentoEnAlcance(id, { organizationId: organizationId ?? null,
                                            crossOrg: false });
  const hash = huellaDe(guardado);
  db.prepare(`UPDATE cj_documents SET payload_hash = ?
    WHERE id = ? AND organization_id IS ?`).run(hash, id, organizationId ?? null);

  evento(id, "CREADO", null, "BORRADOR",
         `${numero} por ${monto.value} ${currency}`, userId, organizationId ?? null);

  const avisoEfectivo = tipo.direction === "SALIDA"
    ? avisoDeEfectivo({ amount: monto.value, currency, paymentMethod, docDate })
    : null;

  // GOS-288 · El aviso de la tasa ambigua entra en LA MISMA lista, no en un
  // campo paralelo: dos sitios donde mirar avisos es como se deja de mirar uno.
  const avisos = [avisoRegla, avisoEfectivo, avisoDeTasa].filter(Boolean);

  return { ok: true, id, doc_number: numero, doc_type: docType,
           direction: tipo.direction, state: "BORRADOR", amount: monto.value,
           requiere_autorizacion: tipo.requiereAuth,
           ...(tipo.deFondo && fondo
             ? { saldo_del_fondo: M.toDecimal(M.sub(
                   M.fromDecimal(fondo.balance, currency),
                   M.fromDecimal(monto.value, currency))) }
             : {}),
           // Los avisos van como lista: pueden salir dos a la vez —sin tope
           // registrado Y pago en efectivo alto— y quedarse con uno solo
           // ocultaría el otro. `aviso` se conserva para quien ya lo lee.
           ...(avisos.length ? { aviso: avisos.join(" "), avisos } : {}) };
}

// La bitácora del documento.
//
// POR QUÉ ES UN `INSERT ... SELECT` Y NO UN `INSERT ... VALUES`
//
// El detector de alcance marcó esta escritura: `cj_events` cuelga de
// `cj_documents` y el `INSERT` no comprobaba nada. La salida fácil era subir el
// trinquete con un motivo —ya lo hice una vez, por la suma de notas crédito— y
// hacerlo dos veces por la misma clase de cosa deja de ser una excepción y pasa
// a ser costumbre. Un trinquete que se sube cada vez que estorba no es un
// trinquete.
//
// Así que la escritura se acota: solo escribe si el documento existe Y está en
// la organización que se le pasa. Eso además arregla algo que el detector no
// buscaba: un `INSERT ... VALUES` podía dejar un evento apuntando a un documento
// de otra empresa, o a ninguno, y la bitácora es lo único que queda para
// reconstruir qué pasó con la plata.
const evento = (docId, kind, from, to, detail, userId, organizationId) => {
  try {
    const r = db.prepare(`INSERT INTO cj_events
        (document_id, event_kind, from_state, to_state, detail, user_id)
      SELECT d.id, ?, ?, ?, ?, ?
        FROM cj_documents d
       WHERE d.id = ? AND d.organization_id IS ?`)
      .run(kind, from, to, detail, userId ?? null, docId, organizationId ?? null);
    if (!r.changes) {
      // No se calla: un evento que no se escribió deja un hueco en la historia
      // del movimiento, y el hueco no se nota hasta que alguien va a buscarlo.
      console.error(`[cashDocuments] evento ${kind} NO escrito: el documento ` +
                    `${docId} no está en la organización ${organizationId}`);
    }
  } catch (e) {
    console.error(`[cashDocuments] documento ${docId} sin evento ${kind}: ${e.message}`);
  }
};

// ─── Autorizar ──────────────────────────────────────────────────────────────
//
// QUIEN CARGA UN GASTO NO LO AUTORIZA
//
// Es el control que un comprobante de egreso existe para dejar por escrito, y
// se comprueba acá y no solo con permisos: alguien puede tener las dos
// funciones concedidas por conveniencia, y aun así no debe firmar su propio
// gasto. Es la misma regla que ya rige en el cierre de operación
// —`SELF_CLOSE_FORBIDDEN`— y por el mismo motivo.
function autorizar({ documentId, alcance }, userId = null, userRole = null) {
  const d = documentoEnAlcance(documentId, alcance);
  if (!d) return { ok: false, error: "NO_ENCONTRADO" };
  if (d.state !== "PRESENTADO") {
    return { ok: false, error: "NO_ESTA_PRESENTADO", state: d.state,
             detail: `Solo se autoriza un documento PRESENTADO. ${d.doc_number} ` +
                     `está ${d.state}.` };
  }
  if (Number(d.created_by) === Number(userId) && userRole !== "SUPER_ADMIN") {
    return { ok: false, error: "NO_SE_AUTORIZA_A_SI_MISMO",
             detail: "Quien carga un gasto no lo autoriza. Es el control que un " +
                     "comprobante de egreso existe para dejar por escrito: si la " +
                     "misma persona hace las dos cosas, el documento no prueba " +
                     "nada que no sea su propia palabra." };
  }

  db.prepare(`UPDATE cj_documents SET state = 'AUTORIZADO',
      authorized_by = ?, authorized_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ? AND organization_id IS ?`)
    .run(userId ?? null, documentId, d.organization_id);
  evento(documentId, "AUTORIZACION", "PRESENTADO", "AUTORIZADO", null, userId,
         d.organization_id);
  return { ok: true, id: documentId, state: "AUTORIZADO" };
}

// ─── Rechazar, y quién paga lo que se gastó sin autorización ────────────────
//
//   «Si no hay gastos autorizados, los paga quien gastó sin autorización, como
//    define la norma.»
//
// Con `sinAutorizacion: true` el gasto rechazado queda como una CUENTA POR
// COBRAR a quien lo cargó.
//
// LO QUE NO HACE, Y HAY QUE DECIRLO
//
// No descuenta de la nómina. En Colombia descontar de un salario exige
// autorización ESCRITA del trabajador —Código Sustantivo del Trabajo— salvo los
// descuentos de ley. Un sistema que descontara solo porque alguien marcó una
// casilla crearía un descuento ilegal, y el papel que lo respalda sería este
// documento.
//
// Así que registra la deuda, dice a nombre de quién, y avisa de que el descuento
// necesita ese permiso. Cobrarla es un acto aparte.
function rechazar({ documentId, reason, sinAutorizacion = false, alcance },
                  userId = null) {
  if (!reason || !String(reason).trim()) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Rechazar un gasto sin decir por qué deja a quien lo cargó " +
                     "sin saber qué corregir, y vuelve a presentar lo mismo." };
  }
  const d = documentoEnAlcance(documentId, alcance);
  if (!d) return { ok: false, error: "NO_ENCONTRADO" };
  if (d.state !== "PRESENTADO") {
    return { ok: false, error: "NO_ESTA_PRESENTADO", state: d.state };
  }

  // ─── GOS-275 · RECHAZAR Y DEVOLVER LA PLATA SON UNA SOLA COSA ────────────
  //
  // EL DEFECTO: el cambio de estado y la devolución al fondo eran DOS UPDATE
  // sueltos. Si el segundo falla, el documento queda RECHAZADO y la plata no
  // vuelve: el saldo del fondo deja de cuadrar con sus documentos, y la
  // próxima compra en campo falla por saldo insuficiente sin que nadie
  // entienda por qué —que es exactamente lo que el comentario de abajo dice
  // que hay que evitar, y no estaba garantizado—.
  //
  // Y al revés es peor: si el estado no se guarda pero la plata sí vuelve, el
  // fondo queda abonado por un gasto que sigue pendiente de aprobación.
  //
  // En SQLite una sentencia es atómica, dos no. Con PostgreSQL y un pool,
  // menos todavía (expediente 4.8). Las tres escrituras —estado, fondo y la
  // deuda de quien compró sin autorización— van juntas o no van.
  // `deuda` se declara FUERA y se asigna dentro: la primera versión de esto la
  // dejó dentro del cuerpo de la transacción y diez pruebas fallaron con
  // «deuda is not defined». Envolver código en un bloque mueve el alcance de
  // sus variables, y eso hay que mirarlo al envolver, no después.
  let deuda = null;
  const rechazo = db.transaction(() => {
  db.prepare(`UPDATE cj_documents SET state = 'RECHAZADO', rejected_by = ?,
      rejected_at = datetime('now'), rejection_reason = ?, updated_at = datetime('now')
    WHERE id = ? AND organization_id IS ?`)
    .run(userId ?? null, String(reason).trim(), documentId, d.organization_id);

  // El gasto rechazado DEVUELVE la plata al fondo. Si no, el fondo quedaría
  // descontado por un gasto que nadie aprobó, y la próxima compra en campo
  // fallaría por saldo insuficiente sin que nadie entienda por qué.
  //
  // Qué pasa DESPUÉS con ese gasto —si se corrige y se vuelve a presentar, o si
  // lo paga la persona— es decisión del negocio y está en la cola. Lo que no
  // puede es quedarse descontado en el limbo.
  if (d.fund_id) {
    moverSaldo(d.fund_id, "+", d.amount, d.currency, alcance);
  }
  if (sinAutorizacion && d.created_by) {
    db.prepare(`UPDATE cj_documents SET owed_by_user_id = ?, owed_amount = ?
      WHERE id = ? AND organization_id IS ?`)
      .run(d.created_by, d.amount, documentId, d.organization_id);
    // ALCANCE GLOBAL A PROPOSITO: resuelve el NOMBRE de una persona cuyo id ya se
  // tiene, para mostrarlo en un documento. Es lo mismo que un `LEFT JOIN users`
  // para traer `created_by_name`, escrito en dos pasos: acotar el nombre de una
  // persona por la empresa de la fila que escribió no quiere decir nada.
  const quien = db.prepare("SELECT name, username FROM users WHERE id = ?")
                    .get(d.created_by);
    deuda = {
      owed_by_user_id: d.created_by,
      owed_by: quien?.name || quien?.username || null,
      owed_amount: Number(d.amount),
      aviso: `El gasto se rechazó por falta de autorización, así que queda como ` +
             `cuenta por cobrar a ${quien?.name || quien?.username || "quien lo cargó"} ` +
             `por ${d.amount}. ATENCIÓN: esto NO es un descuento de nómina. ` +
             `Descontar de un salario en Colombia exige autorización escrita del ` +
             `trabajador; sin ella, el descuento sería ilegal y este documento ` +
             `sería el papel que lo respalda. El cobro es un acto aparte.`,
    };
    evento(documentId, "COBRO_A_QUIEN_GASTO", null, null,
           `Queda a cargo de quien lo cargó: ${d.amount}`, userId, d.organization_id);
  }

  evento(documentId, "RECHAZO", "PRESENTADO", "RECHAZADO", String(reason).trim(), userId,
         d.organization_id);
  });

  // La transacción corre acá: estado, fondo, deuda y los dos eventos van juntos
  // o no va ninguno. `deuda` se arma dentro y se lee después, como antes.
  rechazo();

  // ─── GOS-90 · EL INFORME A RECURSOS HUMANOS Y A SEGURIDAD ─────────────────
  //
  // > «Las dos opciones, documento o nómina, pero debe generar informe a
  // >  recursos humanos y seguridad hasta pasar a descargos, y agregar
  // >  justificación en novedad si no fue autorizada.»         (respuesta 23)
  //
  // Un gasto sin autorización que queda a cargo de una persona no es solo una
  // cuenta por cobrar: es el inicio de un proceso disciplinario, y el dueño
  // pidió que esas dos áreas se enteren. Va por el buzón por persona que ya
  // existe, con el ayudante compartido de `services/avisos.js`.
  //
  // LAS DOS ÁREAS NO EXISTEN EN EL CATÁLOGO, Y NO LAS INVENTO
  //
  // Medido: el catálogo de cargos tiene DIRECCION, COMERCIAL, OPERACIONES,
  // FINANZAS, CUMPLIMIENTO, MEDIA y SANIDAD. No hay recursos humanos ni
  // seguridad.
  //
  // Crear un área es crear estructura de la empresa, no configuración, así que
  // es decisión del dueño. Lo que SÍ hago es dejar el informe construido y
  // DECIR que no llegó a nadie, con el motivo distinguido: el área no existe,
  // o existe y nadie ocupa el cargo. Son dos problemas que se arreglan
  // distinto.
  //
  // Un aviso que el sistema creyó enviar y no envió es peor que ninguno: nadie
  // lo va a buscar. Está en la respuesta para que quien rechaza el gasto lo
  // vea en el momento.
  let informe = null;
  if (sinAutorizacion && d.created_by) {
    const avisos = require("./avisos");
    // ALCANCE GLOBAL A PROPOSITO: resuelve el NOMBRE de una persona cuyo id ya se
  // tiene, para mostrarlo en un documento. Es lo mismo que un `LEFT JOIN users`
  // para traer `created_by_name`, escrito en dos pasos: acotar el nombre de una
  // persona por la empresa de la fila que escribió no quiere decir nada.
  const quienGasto = db.prepare("SELECT name, username FROM users WHERE id = ?")
                         .get(d.created_by);
    const nombre = quienGasto?.name || quienGasto?.username || "quien lo cargó";
    const cuerpo =
      `El gasto ${d.doc_number} de ${d.amount} ${d.currency} se rechazó por ` +
      `FALTA DE AUTORIZACIÓN y quedó a cargo de ${nombre}. ` +
      `Motivo del rechazo: ${String(reason).trim()}. ` +
      `Requiere justificación en novedad. Descontar de nómina exige ` +
      `autorización escrita del trabajador: el cobro es un acto aparte.`;

    informe = {};
    for (const area of ["RECURSOS_HUMANOS", "SEGURIDAD"]) {
      informe[area] = avisos.avisarAlArea({
        areaCode: area, organizationId: d.organization_id,
        kind: "CAJA_GASTO_SIN_AUTORIZACION",
        title: `Gasto sin autorización a cargo de ${nombre}`,
        body: cuerpo,
      });
    }
    evento(documentId, "INFORME_RH_SEGURIDAD", null, null,
           "Informe por gasto sin autorización", userId, d.organization_id);
  }

  const areasSinNadie = informe
    ? Object.entries(informe).filter(([, r]) => !r.notificados.length)
    : [];

  return { ok: true, id: documentId, state: "RECHAZADO",
           ...(d.fund_id ? { devuelto_al_fondo: Number(d.amount) } : {}),
           ...(deuda ? { deuda } : {}),
           ...(informe ? { informe } : {}),
           ...(areasSinNadie.length ? { aviso_informe:
             `El informe por gasto sin autorización NO llegó a: ` +
             areasSinNadie.map(([a, r]) => `${a} (${
               r.motivo === "AREA_NO_EXISTE"
                 ? "el área no existe en el catálogo de cargos"
                 : "el área existe pero nadie ocupa el cargo"})`).join(", ") +
             `. El dueño pidió informe a recursos humanos y seguridad: hay que ` +
             `crear esas áreas y asignar sus cargos, o el informe no llega a nadie.`
           } : {}) };
}

// ─── GOS-92 · Qué soportes le faltan a un gasto para poder pagarse ──────────
//
// Devuelve una LISTA y no un booleano: quien va a pagar necesita saber qué
// anexar, no solo que algo falta. Un «soportes incompletos» sin decir cuál
// obliga a adivinar, y adivinar con plata saliendo es cómo se paga sin soporte
// «porque el sistema no decía qué quería».
//
// LAS DOS CLASES NUEVAS DE ADJUNTO SON LAS QUE EL DUEÑO NOMBRÓ:
//
//   AUTORIZACION_JEFE_AREA   «autorización escrita o mail soporte del jefe de
//                            área». El correo cuenta: por eso la clase no se
//                            llama «carta».
//   AUTORIZACION_FINANCIERA  «SIEMPRE anexar el documento de autorización
//                            financiera que dice que se puede pagar con caja
//                            menor». El «siempre» es literal y por eso esta no
//                            depende de ninguna regla ni de ningún monto.
function soportesFaltantes(d) {
  const faltan = [];
  const kinds = new Set(db.prepare(
    "SELECT kind FROM cj_attachments WHERE document_id = ?").all(d.id).map(a => a.kind));

  const regla = db.prepare(`SELECT * FROM cj_expense_rules
     WHERE organization_id IS ? AND currency = ? AND active = 1
       AND expense_category IN (?, '*')
     ORDER BY CASE WHEN expense_category = '*' THEN 1 ELSE 0 END LIMIT 1`)
    .get(d.organization_id ?? null, d.currency, d.expense_category ?? "");

  // 1 · El soporte del gasto, si la regla lo exige. `requires_attachment` está
  //     en 1 por omisión en el esquema, así que exigir es la conducta que la
  //     tabla ya declaraba y que nadie aplicaba.
  const SOPORTES_DEL_GASTO = ["RECIBO", "FACTURA_TERCERO", "TIQUETE", "FOTO"];
  if (regla?.requires_attachment && !SOPORTES_DEL_GASTO.some(k => kinds.has(k))) {
    faltan.push({ kind: "RECIBO",
      detalle: `Falta el soporte del gasto (recibo, factura, tiquete o foto): ` +
               `la regla de ${d.expense_category || "este gasto"} lo exige.` });
  }

  // 2 · La autorización del jefe de área, por encima del umbral configurado.
  //     `requires_auth_above` y `authorizer_role` son las otras dos columnas
  //     que se guardaban sin leerse.
  const umbral = regla?.requires_auth_above;
  if (umbral != null && Number(d.amount) > Number(umbral)
      && !kinds.has("AUTORIZACION_JEFE_AREA")) {
    faltan.push({ kind: "AUTORIZACION_JEFE_AREA",
      detalle: `Falta la autorización escrita o el correo del ` +
               `${regla.authorizer_role || "jefe de área"}: el gasto es de ` +
               `${d.amount} y desde ${umbral} se exige.` });
  }

  // 3 · La autorización financiera, SIEMPRE. No depende de la regla ni del
  //     monto: el dueño dijo «siempre», y es el documento que dice que ESE
  //     motivo se puede pagar con caja menor.
  if (!kinds.has("AUTORIZACION_FINANCIERA")) {
    faltan.push({ kind: "AUTORIZACION_FINANCIERA",
      detalle: `Falta el documento de autorización financiera que permite pagar ` +
               `este motivo por caja menor. Si el motivo NO está cubierto, hace ` +
               `falta una autorización mayor: un director o el representante ` +
               `legal, y se anexa como AUTORIZACION_SUPERIOR.` });
  }

  // La autorización mayor REEMPLAZA a la financiera cuando el motivo no está
  // cubierto: es el camino que el dueño describió para ese caso, y si se exige
  // además la financiera el gasto queda trabado sin salida.
  if (kinds.has("AUTORIZACION_SUPERIOR")) {
    return faltan.filter(f => f.kind !== "AUTORIZACION_FINANCIERA");
  }
  return faltan;
}

function transicionar({ documentId, to, detail, alcance }, userId = null) {
  const d = documentoEnAlcance(documentId, alcance);
  if (!d) return { ok: false, error: "NO_ENCONTRADO" };
  if (ESTADOS_FINALES.has(d.state)) {
    return { ok: false, error: "ESTADO_FINAL", state: d.state };
  }
  if (!(TRANSICIONES[d.state] || []).includes(to)) {
    return { ok: false, error: "TRANSICION_INVALIDA", from: d.state, to,
             valid: TRANSICIONES[d.state] || [] };
  }
  // Un egreso no se paga sin autorización. Es el único paso que no se puede
  // saltar: lo demás es orden administrativo, esto es plata saliendo.
  if (to === "PAGADO" && TIPOS[d.doc_type]?.requiereAuth && !d.authorized_by) {
    return { ok: false, error: "SIN_AUTORIZACION",
             detail: `${d.doc_number} no tiene autorización registrada. Un egreso ` +
                     `se paga después de autorizarse, no antes.` };
  }

  // ─── GOS-92 · LOS SOPORTES DE CAJA MENOR, ANTES DE PAGAR ──────────────────
  //
  // > «Responsable quien paga por caja menor debe cumplir los soportes y
  // >  anexar autorización escrita o mail soporte del jefe de área, y SIEMPRE
  // >  anexar el documento de autorización financiera que dice que se puede
  // >  pagar con caja menor. Si el motivo no está cubierto debe haber una
  // >  autorización mayor: un director o el mismo representante legal debe
  // >  autorizarlo.»                                           (respuesta 3)
  //
  // TRES COLUMNAS DE `cj_expense_rules` SE ESCRIBÍAN Y NADIE LAS LEÍA
  //
  // Medido: de las cuatro palancas de esa tabla —`max_amount`,
  // `requires_attachment`, `requires_auth_above` y `authorizer_role`— solo la
  // primera se consultaba. Las otras tres se configuran desde la pantalla, se
  // guardan, y ninguna comprobación las mira.
  //
  // Es la clase del defecto 26 de la auditoría, «tres campos que se guardan y
  // nadie lee», y acá es peor que cosmético: la pantalla deja fijar que un
  // gasto exige soporte, quien lo fija cree que queda exigido, y no lo queda.
  //
  // Se conectan las tres, y van EN EL PAGO y no en el alta: cargar el gasto es
  // registrar lo que pasó —el almuerzo ya se compró— y lo que no puede pasar
  // sin soportes es que SALGA LA PLATA.
  if (to === "PAGADO") {
    const falta = soportesFaltantes(d);
    if (falta.length) {
      return { ok: false, error: "SOPORTES_INCOMPLETOS", faltan: falta.map(f => f.kind),
               detail: falta.map(f => f.detalle).join(" ") };
    }
  }

  // ─── GOS-189 · MEDIO MILLÓN QUE APARECÍA DE LA NADA ───────────────────────
  //
  // MEDIDO, con un fondo de 2.000.000 y un gasto de 500.000:
  //
  //   crear            saldo 1.500.000   (se descontó)
  //   rechazar         saldo 2.000.000   (`rechazar` lo devuelve al fondo)
  //   volver a BORRADOR saldo 2.000.000  ← el documento está VIVO otra vez
  //   anular           saldo 2.500.000   ← y `anular` lo devuelve OTRA VEZ
  //
  // El fondo terminaba con medio millón más del que tenía, con cuatro pasos
  // que el sistema permite y que la máquina de estados declara explícitamente
  // —el comentario de `RECHAZADO: ["BORRADOR"]` dice «se corrige y se
  // reenvía»—.
  //
  // LA CAUSA NO ES UN DELTA QUE FALTA, ES UN INVARIANTE ROTO
  //
  // `ESTADOS_VIVOS` codifica una afirmación: «vivo quiere decir descontado».
  // Toda la aritmética del fondo se apoya en ella —`anular` devuelve solo si el
  // estado era vivo, y el saldo calculado suma solo los vivos—. La transición
  // RECHAZADO → BORRADOR devolvía el documento a un estado vivo SIN volver a
  // descontar, y ahí el invariante dejaba de ser cierto: a partir de ese
  // momento los dos números del fondo —el guardado y el calculado— discrepan, y
  // cualquier paso siguiente aplica la aritmética sobre una premisa falsa.
  //
  // Por eso el arreglo es volver a descontar, y no quitarle el crédito a
  // `anular`: lo segundo taparía este camino y dejaría el invariante roto para
  // el siguiente.
  //
  // El sistema YA tenía la conciliación que detecta la deriva —compara el saldo
  // guardado con la suma de los movimientos y dice «alguno se aplicó dos veces
  // o se perdió»— y nada la corría. Un detector que nadie mira no evita nada.
  //
  // NO SE BLOQUEA POR SALDO. El almuerzo ya se compró: negarse a volver a
  // borrador por saldo insuficiente dejaría el gasto atrapado en RECHAZADO sin
  // forma de corregirlo. Se descuenta y se avisa si el fondo queda en rojo.
  let avisoSaldo = null;
  const vuelveAEstarVivo = d.state === "RECHAZADO" && to === "BORRADOR";
  if (vuelveAEstarVivo && d.fund_id && d.direction === "SALIDA") {
    // GOS-201 · El filtro va ACÁ aunque el fondo venga de un documento ya
    // acotado: «se salva por el vecindario» es el defecto que este repositorio
    // cerró siete veces, y la última vez fue un comentario de más el que alejó
    // la guarda. Con `cj_funds` en el registro, esto queda vigilado.
    const antes = db.prepare(
      `SELECT balance, currency, fund_code FROM cj_funds
        WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
      .get(d.fund_id, alcance?.crossOrg ? 1 : 0, alcance?.organizationId ?? null);
    // Sin fila en el alcance no se calcula un saldo: inventarlo con cero diría
    // que el fondo quedó en negativo cuando lo que pasa es que no se pudo leer.
    const queda = antes
      ? M.toDecimal(M.sub(M.fromDecimal(antes.balance, antes.currency),
                          M.fromDecimal(d.amount, antes.currency)))
      : null;
    if (queda !== null && queda < 0) {
      avisoSaldo = `El fondo ${antes.fund_code} queda en ${queda}: el gasto ` +
                   `volvió a descontarse porque vuelve a estar vivo, y el ` +
                   `dinero ya había salido en campo. Hay que reponer el fondo.`;
    }
  }

  // ─── GOS-276 · EL COMENTARIO AFIRMABA UNA TRANSACCIÓN QUE NO EXISTÍA ─────
  //
  // Acá decía, literal: «El descuento va DENTRO de la misma transacción que el
  // cambio de estado, por lo mismo que en el alta: fuera de ella, un fallo
  // entre los dos deja un documento vivo que no se descontó, que es
  // exactamente el defecto que esto cierra.»
  //
  // **No había ninguna transacción.** Eran dos UPDATE sueltos y un evento. El
  // comentario describía correctamente el defecto y afirmaba que estaba
  // cerrado, y eso es peor que no decir nada: quien revisa este código lee la
  // garantía y la da por cumplida. Es el mismo patrón que `anular`, treinta
  // líneas más abajo en este mismo archivo, donde la transacción SÍ está.
  //
  // El fallo concreto que dejaba: un documento rechazado que vuelve a BORRADOR
  // queda vivo —o sea, descontado del fondo— y si el descuento falla, el fondo
  // muestra más plata de la que tiene, así que la próxima compra se autoriza
  // contra un saldo que no existe.
  const mover = db.transaction(() => {
    db.prepare(`UPDATE cj_documents SET state = ?, updated_at = datetime('now')
      WHERE id = ? AND organization_id IS ?`).run(to, documentId, d.organization_id);

    if (vuelveAEstarVivo && d.fund_id && d.direction === "SALIDA") {
      moverSaldo(d.fund_id, "-", d.amount, d.currency, alcance);
    }
    evento(documentId, "TRANSICION", d.state, to, detail ?? null, userId, d.organization_id);
  });
  mover();
  return { ok: true, id: documentId, from: d.state, to,
           ...(vuelveAEstarVivo && d.fund_id && d.direction === "SALIDA"
               ? { descontado_de_nuevo: d.amount } : {}),
           ...(avisoSaldo ? { aviso: avisoSaldo } : {}) };
}

function anular({ documentId, reason, alcance }, userId = null) {
  if (!reason || !String(reason).trim()) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Un soporte de movimiento de dinero no se anula sin decir " +
                     "por qué." };
  }
  const d = documentoEnAlcance(documentId, alcance);
  if (!d) return { ok: false, error: "NO_ENCONTRADO" };
  if (d.state === "ANULADO") {
    return { ok: false, error: "YA_ANULADO", annulled_reason: d.annulled_reason };
  }

  db.transaction(() => {
    db.prepare(`UPDATE cj_documents SET state = 'ANULADO', annulled_at = datetime('now'),
        annulled_reason = ?, annulled_by = ?, updated_at = datetime('now')
      WHERE id = ? AND organization_id IS ?`)
      .run(String(reason).trim(), userId ?? null, documentId, d.organization_id);

    // Devuelve al fondo lo que había sacado, si estaba vivo. Un documento ya
    // rechazado no devuelve dos veces: eso infla el fondo.
    if (d.fund_id && ESTADOS_VIVOS.includes(d.state)) {
      moverSaldo(d.fund_id, "+", d.amount, d.currency, alcance);
    }
  })();
  evento(documentId, "ANULACION", d.state, "ANULADO", String(reason).trim(), userId,
         d.organization_id);
  return { ok: true, id: documentId, from: d.state };
}

// ─── Leer ───────────────────────────────────────────────────────────────────

function obtener(documentId, alcance) {
  const doc = documentoEnAlcance(documentId, alcance);
  if (!doc) return null;

  const events = db.prepare(
    "SELECT * FROM cj_events WHERE document_id = ? ORDER BY id DESC").all(documentId);
  const attachments = db.prepare(
    `SELECT id, kind, file_name, mime_type, size_bytes, sha256, uploaded_at
       FROM cj_attachments WHERE document_id = ? ORDER BY id`).all(documentId);

  const recalculada = huellaDe(doc);
  const integridad = !doc.payload_hash
    ? { estado: "SIN_HUELLA", cuadra: null,
        detail: "No tiene huella guardada: no se puede verificar. Eso NO quiere " +
                "decir que el contenido esté intacto." }
    : (doc.payload_hash_algo || null) !== ALGO_HUELLA
    ? { estado: "NO_VERIFICABLE", cuadra: null,
        detail: "La huella es de otra versión del algoritmo: no se puede " +
                "reproducir, y tampoco se le acusa de nada." }
    : doc.payload_hash === recalculada
    ? { estado: "CUADRA", cuadra: true }
    : { estado: "ALTERADO", cuadra: false,
        detail: "El monto, la fecha o el concepto cambiaron después de crearse." };

  return { document: doc, events, attachments, integridad };
}

module.exports = { soportesFaltantes,
  TIPOS, TRANSICIONES, ESTADOS_FINALES, ESTADOS_VIVOS, ALGO_HUELLA,
  huellaDe, documentoEnAlcance, fondoEnAlcance, siguienteNumero,
  uvtDe, avisoDeEfectivo, UVT_PAGO_INDIVIDUAL,
  abrirFondo, verificarFondo, crear, autorizar, rechazar, transicionar,
  anular, obtener,
};
