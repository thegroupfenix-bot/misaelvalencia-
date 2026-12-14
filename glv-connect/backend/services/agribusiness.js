"use strict";
// Costeo de importación y formación de precio.
//
// La secuencia es la que exige la DIAN: FOB más flete y seguro da el valor en
// aduana; el arancel se calcula sobre ese valor; y la base del IVA es el valor
// en aduana más el arancel, no la factura.
//
// Dos advertencias que el código refleja:
//   La tasa de cambio para liquidar tributos es la del último día hábil de la
//   semana anterior, no la del día. Por eso se recibe y se congela aparte.
//   Muchos fertilizantes están excluidos de IVA. Cuando lo están, el IVA de los
//   servicios no es descontable y entra como costo, no como crédito.

const db = require("../db/database");
// GOS-196 · Para el día de la operación cuando la cotización no trae fecha.
const fechaLocal = require("../utils/fechaLocal");
const consecutivo = require("./consecutivo");
const M  = require("./money");
const { numeroAmbiguo } = require("../utils/cifras");

// Los once incoterms de la regla 2020. Antes faltaban FAS y DPU, que sí
// están en `routes/finance.js` y en `routes/commercial.js`: tres listas del
// mismo concepto y una de ellas más corta es una discrepancia esperando a que
// alguien cotice DPU.
const INCOTERMS = ["EXW", "FCA", "FAS", "FOB", "CFR", "CIF",
                   "CPT", "CIP", "DAP", "DPU", "DDP"];
const PRODUCT_TYPES = ["NITROGENADO", "FOSFATADO", "POTASICO", "COMPUESTO",
                       "SECUNDARIO", "MENOR", "ENMIENDA", "ORGANICO"];
const LINE_CATEGORIES = ["ORIGEN", "FLETE", "SEGURO", "TRIBUTO", "PUERTO",
                         "ALMACENAJE", "EMPAQUE", "MERMA", "TRANSPORTE", "FINANCIERO", "OTRO"];

const round = (n, d = 2) => Number(Number(n).toFixed(d));

// Paso 1 a 3: del precio cotizado al valor en aduana, en dólares.
//
// El incoterm dice qué trae ya incluido el precio del proveedor, y por eso
// determina qué falta sumar para llegar al valor en aduana:
//   FOB — faltan flete y seguro
//   CFR — el flete va incluido; falta el seguro
//   CIF — flete y seguro van incluidos; no se suma nada
//
// Sumar el seguro a un precio CIF lo contaría dos veces e inflaría el costo.
// La pertenencia a una de las dos listas de abajo es lo único que decide si
// el flete se suma, y un valor que no está en el catálogo NO significa "no
// incluye nada": significa que nadie sabe qué significa.
//
// El caso real: alguien escribe el incoterm en minúscula —"cif"— o se come
// una letra —"CF"—. `["CIF",...].includes("cif")` es falso, así que el precio
// CIF se trataba como FOB y se le volvía a sumar el flete y el seguro que ya
// traía dentro. Un costeo inflado sin un solo aviso, y el precio de venta
// sale de ahí. Normalizar el texto y rechazar lo que no se reconoce es lo
// único correcto: `routes/finance.js` ya valida el incoterm contra una lista,
// y aquí, donde el valor mueve cifras, no se validaba nada.
// ─── GOS-248 · CADA CIFRA DEL COSTEO SE LEE CON SU PROPIA CONVENCIÓN ───────
//
// LO QUE FALTABA, Y POR QUÉ NO SE VEÍA
//
// Este módulo ya defendía la TRM —se lee con el motor de dinero desde el
// defecto 45— y el rango de la merma y del margen. Pero el PRECIO FOB, el
// flete y los seis costos por tonelada se leían con `Number(x) || 0`, y la
// guarda del FOB es `Number.isFinite(price) && price > 0`, que 1,5 cumple de
// sobra. Así que un FOB de 1.500 dólares por tonelada entraba como 1,5 y TODO
// el costeo salía mil veces menor: valor en aduana, arancel, base del IVA,
// costo por tonelada y precio de venta. Coherente consigo mismo, como siempre
// en esta clase de defecto. Es el precio al que GLV compra y del que sale el
// precio al que vende.
//
// MI PRIMERA VERSIÓN DE ESTO ESTABA MAL, Y LA SUITE ME LO DIJO
//
// Empecé RECHAZANDO toda cifra con separador de miles, incluida la TRM. Cuatro
// pruebas se pusieron rojas, y tenían razón: una TRM escrita «3.900» NO es
// ambigua, porque este módulo declara la convención colombiana y con ella se
// lee tres mil novecientos. Hay pruebas que lo afirman desde el defecto 45,
// con el motivo escrito. Yo iba a romper algo que funciona.
//
// La distinción está escrita en `utils/cifras.js`: ese lector se niega a
// adivinar porque NO conoce la moneda —son kilos—. Acá sí se conoce, y está en
// el NOMBRE de cada campo: `...CopT` son pesos y `...UsdT` son dólares. Así
// que no se rechaza: se LEE con la convención que el campo declara.
//
//   "1.500" en un campo CopT  -> 1500   (en pesos el punto agrupa miles)
//   "1.500" en un campo UsdT  -> 1,5    (en dólares el punto es decimal)
//   "15,5"  en un porcentaje  -> 15,5   (convención colombiana)
//
// LO QUE NO SE TOCA: los códigos de error que ya existen —`FOB_REQUIRED`,
// `TRM_ILEGIBLE`, `TRM_FUERA_DE_RANGO`, `PORCENTAJE_ILEGIBLE`,
// `PORCENTAJE_FUERA_DE_RANGO`—. Acabo de renombrar tres errores con contrato
// sin querer (GOS-247); esto agrega un código nuevo solo para lo ilegible, y
// los rangos que ya existían siguen atrapando lo absurdo.
const CONVENCION_COP = { convention: "COP" };
const CONVENCION_USD = { convention: "USD" };

// LO ILEGIBLE SALE COMO NaN, Y NO COMO UN ERROR NUEVO.
//
// Segunda corrección que me hizo la suite en este mismo ciclo. Mi versión
// devolvía `CIFRA_ILEGIBLE` para un FOB de "abc", y ya había una prueba
// afirmando que eso responde `FOB_REQUIRED`. Otro error con contrato
// renombrado de paso, el cuarto del día.
//
// Devolver NaN deja que cada campo lo trate como lo trataba antes: el FOB
// tiene su `Number.isFinite` y responde `FOB_REQUIRED`; los porcentajes con
// rango responden `PORCENTAJE_ILEGIBLE`; los costos por tonelada con `|| 0`
// quedan en cero, igual que antes. Lo ÚNICO que cambia es cómo se lee una
// cifra válida, que es lo que este arreglo vino a cambiar.
function leerConConvencion(valor, opciones) {
  if (valor === undefined || valor === null || valor === "") return 0;
  if (typeof valor === "number") return valor;
  const r = M.parseDecimal(valor, opciones);
  return r.ok ? r.value : NaN;
}

// Las cifras del costeo, cada una con la convención de su propia unidad.
// Devuelve `{ ok: false, ... }` listo para responder, o los valores leídos.
// LOS CAMPOS EN DÓLARES SE NIEGAN A ADIVINAR; LOS DE PESOS LEEN.
//
// Y la diferencia no es un gusto, es cuál de las dos lecturas puede decidirse:
//
//   · en PESOS el punto agrupa miles, así que «25.000» solo puede ser
//     veinticinco mil. Se lee, igual que la TRM desde el defecto 45.
//
//   · en DÓLARES el punto es el separador DECIMAL, así que «1.500» vale uno
//     con cinco por la convención… y quien lo teclea es colombiano y
//     probablemente quiso mil quinientos. Las dos lecturas son plausibles y
//     ninguna regla las separa, así que adivinar sería elegir en silencio
//     entre un FOB de 1,5 y uno de 1.500 dólares por tonelada. Se rechaza y
//     se dice cómo escribirlo.
//
// Es la doctrina que ya está escrita en `utils/cifras.js`: leer cuando se
// conoce la convención, negarse cuando no. Y no invento un rango de
// plausibilidad para el FOB —«un FOB de 1,5 dólares por tonelada no existe»
// sería una regla de negocio mía—; lo que hago es no dejar que la forma
// ambigua entre sin que nadie la mire.
function cifrasDelCosteo(entradas) {
  const vals = {};
  for (const [campo, valor] of Object.entries(entradas)) {
    const enDolares = /UsdT$/.test(campo);
    if (enDolares && numeroAmbiguo(valor)) {
      return { _ambigua: { ok: false, error: "CIFRA_AMBIGUA", field: campo,
        raw: String(valor),
        detail: `"${valor}" en ${campo} se puede leer de dos maneras —mil ` +
                `quinientos o uno con cinco— y la diferencia es de mil veces ` +
                `en el costeo entero: valor en aduana, arancel, base del IVA, ` +
                `costo por tonelada y precio de venta. Está en dólares: ` +
                `escríbalo sin separador de miles y con punto decimal, 1500 o ` +
                `1500.75.` } };
    }
    vals[campo] = leerConConvencion(valor, enDolares ? CONVENCION_USD : CONVENCION_COP);
  }
  return vals;
}

function toCif({ fobUsdT, freightUsdT = 0, insurancePct = 0, incoterm = "FOB" }) {
  const leidasCif = cifrasDelCosteo({ fobUsdT, freightUsdT, insurancePct });
  if (leidasCif._ambigua) return leidasCif._ambigua;
  ({ fobUsdT, freightUsdT, insurancePct } = leidasCif);
  const price = Number(fobUsdT);
  if (!Number.isFinite(price) || price <= 0) return { ok: false, error: "FOB_REQUIRED" };

  const term = String(incoterm ?? "").trim().toUpperCase();
  if (!INCOTERMS.includes(term)) {
    return { ok: false, error: "INCOTERM_DESCONOCIDO", incoterm, valid: INCOTERMS,
             detail: `"${incoterm}" no es un incoterm reconocido. El incoterm ` +
                     `decide si el flete y el seguro ya van dentro del precio: ` +
                     `con uno que no se reconoce se sumarían dos veces.` };
  }

  const freightIncluded   = ["CIF", "CFR", "CPT", "CIP", "DAP", "DPU", "DDP"].includes(term);
  const insuranceIncluded = ["CIF", "CIP", "DDP"].includes(term);

  const freight = freightIncluded ? 0 : Number(freightUsdT) || 0;
  const base = price + freight;
  const insurance = insuranceIncluded ? 0 : round(base * (Number(insurancePct) || 0) / 100, 4);

  return {
    ok: true, price, freight, insurance,
    freight_included: freightIncluded,
    insurance_included: insuranceIncluded,
    fob: price,
    cif: round(base + insurance, 4),
  };
}

// Paso 4 en adelante: tributos y costos en pesos.
// La tasa de cambio se recibe explícita porque la aduanera no es la del día.
function computeCosting({
  fobUsdT, freightUsdT = 0, insurancePct = 0, incoterm = "CIF",
  trm, tariffPct = 0, vatPct = 0, vatExcluded = false,
  portCostCopT = 0, storageCopT = 0, packagingCopT = 0,
  shrinkagePct = 0, inlandFreightCopT = 0, financialCopT = 0, overheadCopT = 0,
  marginPct = 0,
}) {
  // Las doce cifras del costeo, cada una con su convención, antes de calcular
  // nada. La TRM NO va acá: tiene su propio lector desde el defecto 45 —el
  // mismo motor, con el rango de plausibilidad del par peso/dólar— y meterla
  // en este grupo le quitaría ese rango.
  const leidas = cifrasDelCosteo({
    fobUsdT, freightUsdT, insurancePct, tariffPct, vatPct,
    portCostCopT, storageCopT, packagingCopT, shrinkagePct,
    inlandFreightCopT, financialCopT, overheadCopT, marginPct,
  });
  if (leidas._ambigua) return leidas._ambigua;
  ({ fobUsdT, freightUsdT, insurancePct, tariffPct, vatPct,
     portCostCopT, storageCopT, packagingCopT, shrinkagePct,
     inlandFreightCopT, financialCopT, overheadCopT, marginPct } = leidas);

  const cifCalc = toCif({ fobUsdT, freightUsdT, insurancePct, incoterm });
  if (!cifCalc.ok) return cifCalc;

  // La TRM se lee con el motor de dinero, no con Number().
  //
  // Number("3.900") es 3,9 y pasa la validación de "mayor que cero". Con esa
  // tasa, el valor en aduana, el arancel, la base del IVA, el costo por
  // tonelada y el precio de venta salen TODOS divididos por mil, y el
  // resultado es coherente consigo mismo: quien lo revise no verá nada raro.
  //
  // Lo que lo volvía peor: Number("4.215,73") es NaN y sí daba error. El
  // fallo se detectaba o no según cuántos separadores llevara la cifra, lo
  // cual le enseña a quien captura que el sistema avisa.
  //
  // El motor lee las dos formas con la convención del peso colombiano:
  // "3.900" son tres mil novecientos y "4.215,73" son cuatro mil doscientos
  // quince con setenta y tres.
  // Se lee con `M.parseRate`, el mismo lector que usa la tasa del documento
  // electrónico (defecto 45). Antes era `M.fromDecimal(trm, "COP")`, que
  // desambigua bien pero REDONDEA AL EXPONENTE DEL PESO: una TRM queda en dos
  // decimales. Para el peso contra el dólar da igual —así se publica—, pero
  // tener dos lectores del mismo concepto es cómo uno de los dos se arregla
  // solo. La convención sigue siendo la del peso: es lo que resuelve «3.900».
  const leida = M.parseRate(trm, { convention: "COP" });
  if (!leida.ok) {
    return leida.error === "TASA_REQUERIDA" || leida.error === "TASA_NO_POSITIVA"
      ? { ok: false, error: "TRM_REQUIRED",
          detail: "Use la tasa del último día hábil de la semana anterior para tributos." }
      : { ok: false, error: "TRM_ILEGIBLE", detail:
          `No se puede leer "${trm}" como tasa de cambio. ${leida.detail || ""}`.trim() };
  }
  const rate = leida.value;

  // Rango de verosimilitud.
  //
  // Ninguna TRM real ha estado por debajo de cien ni por encima de cincuenta
  // mil. Un valor fuera de ahí es con casi total seguridad un error de
  // captura —el separador de miles tomado como decimal, o al revés—, y es
  // preferible frenar que producir un costeo coherente y equivocado.
  //
  // Se bloquea en vez de advertir porque el resultado erróneo NO se nota: no
  // hay nada en el costeo que delate que está mil veces fuera de escala.
  const TRM_MIN = 100, TRM_MAX = 50000;
  if (rate < TRM_MIN || rate > TRM_MAX) {
    return { ok: false, error: "TRM_FUERA_DE_RANGO", trm: rate,
             detail: `Una TRM de ${rate} está fuera de lo verosímil ` +
               `(entre ${TRM_MIN} y ${TRM_MAX}). Suele ser el separador de miles ` +
               `leído como decimal: revise si quiso escribir ${rate < TRM_MIN
                 ? Math.round(rate * 1000) : Math.round(rate / 1000)}.` };
  }

  const lines = [];
  let seq = 0;
  const push = (concept, category, amount, isTax = false, note = null) => {
    if (amount === 0 && category !== "ORIGEN") return;
    lines.push({ sequence: ++seq, concept, category, amount_cop_t: round(amount), is_tax: isTax ? 1 : 0, note });
  };

  const cifCop = round(cifCalc.cif * rate);
  push("Valor FOB", "ORIGEN", round(cifCalc.fob * rate));
  push("Flete marítimo", "FLETE", round(cifCalc.freight * rate));
  push("Seguro de la carga", "SEGURO", round(cifCalc.insurance * rate));

  const tariff = round(cifCop * (Number(tariffPct) || 0) / 100);
  push("Arancel", "TRIBUTO", tariff, true,
       tariffPct ? null : "Verificar la tarifa vigente del arancel de aduanas");

  // La base del IVA es el valor en aduana más el arancel, nunca la factura.
  const vatBase = round(cifCop + tariff);
  const vat = vatExcluded ? 0 : round(vatBase * (Number(vatPct) || 0) / 100);
  if (!vatExcluded && vat > 0) {
    push("IVA en importación", "TRIBUTO", vat, true, `Base: valor en aduana más arancel`);
  }

  push("Servicios portuarios", "PUERTO", Number(portCostCopT) || 0);
  push("Almacenaje", "ALMACENAJE", Number(storageCopT) || 0);
  push("Empaque", "EMPAQUE", Number(packagingCopT) || 0);

  // La merma encarece la tonelada vendible: lo que se pierde lo pagan las que quedan.
  // ─── DEFECTOS 40 y 41 · Un porcentaje fuera de rango costaba CERO ─────────
  //
  // La merma se aplicaba solo con `loss > 0 && loss < 100`, y el margen solo
  // con `margin > 0 && margin < 100`. Fuera de ese rango las dos fórmulas
  // devolvían el valor sin tocar, sin decir nada:
  //
  //   merma 120 %   ->  costo de merma CERO, y 120 guardado como si se
  //                     hubiera aplicado
  //   margen 150 %  ->  precio de venta IGUAL al costo —la cotización sale
  //                     sin un peso de utilidad y parece correcta— y 150
  //                     guardado como si se hubiera aplicado
  //
  // Quien quería 15 % escribe 150: es un dedo, no un caso raro. Y
  // `Number(x) || 0` convierte cualquier texto en 0 %, así que un "quince por
  // ciento" escrito en letras también pasaba como cero.
  //
  // Las dos guardas eran correctas en lo que protegen —las dos fórmulas
  // dividen por (100 - p) y revientan en 100— pero el camino de salida
  // estaba mal: devolver el valor sin aplicar nada es aceptar el error y
  // guardar un número que miente sobre sí mismo.
  //
  // El rango NO se cambia, solo el camino de salida. La fórmula es margen
  // sobre PRECIO, no sobre costo: con 20 % de margen el costo es el 80 % del
  // precio. Un margen de 100 o más es aritméticamente imposible en esa
  // fórmula, así que rechazarlo no es una regla de negocio nueva.
  for (const [campo, valor] of [["shrinkagePct", shrinkagePct],
                                ["marginPct", marginPct]]) {
    if (valor === undefined || valor === null || valor === "") continue;
    const n = Number(valor);
    if (!Number.isFinite(n)) {
      return { ok: false, error: "PORCENTAJE_ILEGIBLE", field: campo, value: valor,
               detail: `"${valor}" no es un número. Escriba ${campo} como 15 o 15.5.` };
    }
    if (n < 0 || n >= 100) {
      return { ok: false, error: "PORCENTAJE_FUERA_DE_RANGO", field: campo, value: n,
               detail: `${campo} = ${n} está fuera de 0 a 99.99. ` +
                       `El cálculo es sobre el precio, no sobre el costo: ` +
                       `un ${n} % dividiría por ${100 - n}.` };
    }
  }

  const subtotalAntesMerma = cifCop + tariff + vat +
    (Number(portCostCopT) || 0) + (Number(storageCopT) || 0) + (Number(packagingCopT) || 0);
  const loss = Number(shrinkagePct) || 0;
  const shrinkageCost = loss > 0 && loss < 100
    ? round(subtotalAntesMerma * (loss / (100 - loss)))
    : 0;
  push("Merma", "MERMA", shrinkageCost, false,
       loss ? `${loss} % de pérdida repartida sobre la tonelada vendible` : null);

  push("Transporte interno", "TRANSPORTE", Number(inlandFreightCopT) || 0);
  push("Costo financiero", "FINANCIERO", Number(financialCopT) || 0);
  push("Gastos de administración", "OTRO", Number(overheadCopT) || 0);

  // Suma exacta de las líneas del costeo. Antes se acumulaba en flotante, y
  // el resultado es el costo por tonelada del que sale el precio de venta: un
  // error de centavos aquí se multiplica por treinta mil toneladas.
  const totalCost = M.toDecimal(
    M.sum(lines.map(l => M.fromDecimal(l.amount_cop_t, "COP")), "COP"));

  // El IVA excluido vuelve no descontable el IVA de los servicios: queda como costo.
  const note = vatExcluded
    ? "Producto excluido de IVA: el IVA de los servicios no es descontable y entra como costo."
    : null;

  const margin = Number(marginPct) || 0;
  // El precio de venta se despeja del margen sobre el precio, no sobre el
  // costo: vender con 20 % de margen significa que el costo es el 80 % del
  // precio, no que se suma el 20 % al costo.
  const salePrice = margin > 0 && margin < 100
    ? M.toDecimal(M.div(M.fromDecimal(totalCost, "COP"), (100 - margin) / 100))
    : totalCost;

  return {
    ok: true,
    fob_usd_t: cifCalc.fob,
    freight_usd_t: cifCalc.freight,
    insurance_usd_t: cifCalc.insurance,
    cif_usd_t: cifCalc.cif,
    cif_cop_t: cifCop,
    trm: rate,
    tariff_cop_t: tariff,
    vat_base_cop_t: vatBase,
    vat_cop_t: vat,
    vat_excluded: !!vatExcluded,
    shrinkage_cop_t: shrinkageCost,
    total_cost_cop_t: totalCost,
    margin_pct: margin,
    sale_price_cop_t: salePrice,
    lines,
    note,
  };
}

// Convierte un precio por tonelada a la presentación en que se vende.
// ─── GOS-289 · LOS KILOS SALEN DEL CATÁLOGO, NO DEL CUERPO DE LA PETICIÓN ───
//
// EL DEFECTO
//
// Esta función recibía el OBJETO `presentation` y leía `kg_per_unit` de ahí.
// La pantalla manda la fila del catálogo y su propio comentario nombra el
// riesgo —«un kilo por bulto escrito a mano es el camino para cotizar un saco
// de 50 como si fuera de 5»—, pero el servidor aceptaba cualquier objeto, así
// que la garantía vivía solo en el cliente. Medido:
//
//   kg_per_unit: 1   ->  precio por unidad      3.000
//   kg_per_unit: 50  ->  precio por unidad    150.000
//
// Cincuenta veces, con el mismo precio por tonelada, y nada que lo note. Es el
// mismo defecto que ya se cerró dos veces en este repositorio: las cifras de un
// documento salen DEL DOCUMENTO y no de lo que teclea quien pide.
//
// LO QUE HACE AHORA
//
// Con `presentationId`, lee la presentación del catálogo y usa SUS kilos. Si
// además llega un objeto con otros kilos, manda el catálogo y lo DICE: así la
// pantalla puede mostrar que el número enviado no era el bueno, en vez de que
// la diferencia desaparezca.
//
// El camino del objeto suelto se conserva —hay un llamador que lo usa— pero
// marcado como `fuente: "peticion"`, para que una pantalla pueda distinguir un
// precio respaldado por el catálogo de uno que no lo está.
function priceByPresentation({ pricePerTonne, presentation, presentationId = null }) {
  let fila = null, avisos = [];
  const id = presentationId ?? presentation?.id ?? null;

  if (id != null && String(id).trim() !== "") {
    fila = db.prepare(
      "SELECT * FROM agro_presentations WHERE id = ? AND active = 1").get(Number(id));
    if (!fila) {
      return { ok: false, error: "PRESENTACION_NO_ENCONTRADA",
        detail: `No hay una presentación activa con el id ${id}. Un precio por ` +
                `unidad calculado sobre una presentación que no está en el ` +
                `catálogo no se puede defender después.` };
    }
    const enviados = Number(presentation?.kg_per_unit);
    if (Number.isFinite(enviados) && enviados !== Number(fila.kg_per_unit)) {
      avisos.push(`Se enviaron ${enviados} kg por unidad y el catálogo dice ` +
                  `${fila.kg_per_unit}: se usó el del catálogo. El precio por ` +
                  `unidad cambia en la misma proporción.`);
    }
  }

  const usada = fila || presentation;
  const kg = Number(usada?.kg_per_unit);
  // GOS-336 · Acá había un `return null` pelado, que el ayudante `send`
  // envolvía como **200 con el cuerpo vacío**. Una prueba de GOS-289 lo dejó
  // fijado, y su propio mensaje era una queja, no una bendición: «la pantalla
  // NO puede guiarse por el código de estado».
  //
  // Una presentación de 0 kg por unidad no es «no existe»: es un dato
  // inservible, y dividir por él daría un precio infinito o cero. Eso es 400 y
  // con el motivo escrito, para que la pantalla pueda decir QUÉ está mal en vez
  // de mostrar un precio en blanco sin explicación.
  if (!Number.isFinite(kg) || kg <= 0) {
    return { ok: false, error: "PRESENTACION_INSERVIBLE",
      kg_per_unit: usada?.kg_per_unit ?? null,
      detail: "La presentación no dice cuántos kilos trae por unidad, o dice " +
              "cero. Sin ese número no hay precio por unidad que calcular: " +
              "dividir el precio por tonelada entre cero no da un precio, da " +
              "un disparate que después alguien cotiza." };
  }

  const perUnit = round(Number(pricePerTonne) * kg / 1000);

  // Lo que el catálogo guarda y este cálculo NO aplica, dicho en vez de
  // omitido. `packaging_cost` y `process_loss_pct` existen en la tabla y
  // ninguna consulta los leía; aplicarlos acá sumaría el empaque dos veces,
  // porque el costeo ya lo recibe como `packagingCopT`. Dónde entra cada uno es
  // decisión del dueño y queda como pregunta abierta, no como un número que yo
  // meta en un precio.
  const noAplicado = {};
  if (fila) {
    if (Number(fila.packaging_cost) > 0) {
      noAplicado.packaging_cost = Number(fila.packaging_cost);
      noAplicado.packaging_cost_currency = fila.cost_currency || null;
    }
    if (Number(fila.process_loss_pct) > 0) {
      noAplicado.process_loss_pct = Number(fila.process_loss_pct);
    }
  }

  return {
    presentation: usada.name,
    kg_per_unit: kg,
    units_per_tonne: round(1000 / kg, 4),
    price_per_unit: perUnit,
    price_per_tonne: round(Number(pricePerTonne)),
    fuente: fila ? "catalogo" : "peticion",
    ...(Object.keys(noAplicado).length ? {
      no_aplicado: noAplicado,
      nota_no_aplicado:
        "Este precio es solo la conversión de tonelada a unidad. El costo de " +
        "empaque y la merma de proceso que el catálogo guarda para esta " +
        "presentación NO están incluidos: dónde entra cada uno es una decisión " +
        "del dueño y el sistema no la toma por su cuenta.",
    } : {}),
    ...(avisos.length ? { aviso: avisos.join(" ") } : {}),
  };
}

// Compara el análisis de un lote contra la especificación del producto.
function checkSpecs({ productId, analysis = {} }) {
  const specs = db.prepare("SELECT * FROM agro_specs WHERE product_id = ?").all(productId);
  if (!specs.length) return { ok: true, checked: 0, results: [], conforms: true };

  const results = specs.map(s => {
    const value = analysis[s.parameter];
    if (value === undefined || value === null) {
      return { parameter: s.parameter, value: null, status: "SIN_DATO" };
    }
    const v = Number(value);
    const belowMin = s.min_value != null && v < s.min_value;
    const aboveMax = s.max_value != null && v > s.max_value;
    return {
      parameter: s.parameter, unit: s.unit, value: v,
      min: s.min_value, max: s.max_value,
      status: (belowMin || aboveMax) ? "FUERA_DE_ESPECIFICACION" : "CONFORME",
      deviation: belowMin ? round(s.min_value - v, 4) : aboveMax ? round(v - s.max_value, 4) : 0,
    };
  });

  return {
    ok: true,
    checked: results.filter(r => r.status !== "SIN_DATO").length,
    results,
    conforms: results.every(r => r.status !== "FUERA_DE_ESPECIFICACION"),
    out_of_spec: results.filter(r => r.status === "FUERA_DE_ESPECIFICACION").map(r => r.parameter),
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
// ─── GOS-130 · Y un tercero igual ───────────────────────────────────────────
//
// Sin llamador: el código del costeo de agro (`COST-…`) lo emite
// `services/entityCreate.js`, con ancho 5; este usaba 4. Tres ayudantes
// muertos con la misma forma es lo que queda cuando una función se copia a
// once módulos: el arreglo llega a todos, y la copia que ya nadie usaba
// también lo recibe y sigue pareciendo viva.

// ─── GOS-196 · REGISTRAR UNA COTIZACIÓN DEL ÍNDICE DE PRECIOS ───────────────
//
// `agro_price_index` tenía tabla, tenía `GET /agro/price-index` que la LEE con
// su límite de doscientas filas, y nada que la escribiera. Así que esa consulta
// devolvía una lista vacía para siempre, y la pantalla de agro mostraba un
// índice de precios sin un solo precio.
//
// Lo encontró el barrido de tablas que nadie escribe (GOS-186). Es la más chica
// de las que quedaban y la única que no necesita ninguna decisión del dueño: la
// tabla se describe sola —un precio cotizado de un producto en una fecha, con
// su índice, su incoterm, su puerto, su moneda y su unidad—.
//
// DOS COSAS QUE SÍ DECIDÍ, Y POR QUÉ
//
// 1 · UNA COTIZACIÓN REPETIDA DEL MISMO DÍA NO SE SOBRESCRIBE: se rechaza
//     nombrando el valor que ya está. La clave única de la tabla ya lo impide a
//     nivel de base, y sobrescribir sería peor que rechazar: un precio de hoy
//     puede estar YA USADO en un costeo, y cambiarlo por debajo dejaría el
//     costeo apoyado en un número que ya no existe. Si hay que corregir una
//     cotización mal tomada, eso es una decisión —pregunta 19— y no un valor
//     por omisión mío.
//
// 2 · LA FUENTE NO ES OBLIGATORIA PERO SE AVISA. Un precio de mercado sin
//     fuente escrita es un número que nadie puede defender —«¿de dónde salió
//     este CIF?»— pero la columna admite nulo y exigirlo es una regla del
//     dueño. Mismo trato que el motivo del cambio en una versión de documento.
function registrarCotizacion({ indexName, productId, incoterm, port, value,
                               currency = "USD", unit = "TM", quotedAt,
                               source } = {}) {
  const nombre = String(indexName ?? "").trim();
  if (!nombre) {
    return { ok: false, error: "INDICE_REQUERIDO",
             detail: "La cotización necesita el nombre del índice del que sale " +
                     "—FOB Golfo, CFR Barranquilla, el que use el proveedor—: " +
                     "sin él, dos precios distintos del mismo día no se " +
                     "distinguen." };
  }

  const dia = String(quotedAt ?? "").trim() || fechaLocal.hoy();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) {
    return { ok: false, error: "FECHA_INVALIDA", raw: String(quotedAt),
             detail: `"${quotedAt}" no es una fecha. Escríbala como 2026-12-10.` };
  }

  // El precio es dinero, así que la ambigüedad SÍ la resuelve la moneda y el
  // motor de dinero —es la distinción que el sistema ya trazó: una cantidad no
  // tiene moneda con la que decidir, un precio sí—. Lo que no se admite es que
  // no sea un número o que no sea positivo.
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) {
    return { ok: false, error: "VALOR_INVALIDO", raw: String(value),
             detail: "El precio cotizado tiene que ser un número mayor que " +
                     "cero: un índice en cero no es una cotización." };
  }

  if (productId != null && productId !== "") {
    const existe = db.prepare("SELECT 1 FROM agro_products WHERE id = ?")
                     .get(Number(productId));
    if (!existe) {
      return { ok: false, error: "PRODUCTO_NO_EXISTE", product_id: productId };
    }
  }

  const previa = db.prepare(`SELECT id, value, currency, unit FROM agro_price_index
    WHERE index_name = ? AND product_id IS ? AND quoted_at = ?`)
    .get(nombre, productId != null && productId !== "" ? Number(productId) : null, dia);
  if (previa) {
    return { ok: false, error: "COTIZACION_YA_REGISTRADA",
             id: previa.id, valor_actual: previa.value,
             detail: `El índice "${nombre}" ya tiene una cotización del ${dia}: ` +
                     `${previa.value} ${previa.currency} por ${previa.unit}. No se ` +
                     `sobrescribe, porque ese precio puede estar ya usado en un ` +
                     `costeo y cambiarlo por debajo dejaría el costeo apoyado en ` +
                     `un número que ya no existe.` };
  }

  const info = db.prepare(`INSERT INTO agro_price_index
      (index_name, product_id, incoterm, port, value, currency, unit, quoted_at, source)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(nombre, productId != null && productId !== "" ? Number(productId) : null,
         incoterm ? String(incoterm).toUpperCase() : null, port || null,
         v, String(currency).toUpperCase(), String(unit).toUpperCase(),
         dia, source || null);

  return { ok: true, id: info.lastInsertRowid, index_name: nombre,
           quoted_at: dia, value: v,
           ...(source ? {} : { aviso:
             "La cotización quedó sin fuente. Un precio de mercado sin fuente " +
             "escrita es un número que nadie puede defender cuando alguien " +
             "pregunte de dónde salió el CIF." }) };
}

module.exports = {
  INCOTERMS, PRODUCT_TYPES, LINE_CATEGORIES,
  toCif, computeCosting, priceByPresentation, checkSpecs, round,
  registrarCotizacion,
};
