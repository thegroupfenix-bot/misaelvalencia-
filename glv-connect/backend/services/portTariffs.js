"use strict";
// Liquidación de tarifas portuarias.
//
// Dos reglas gobiernan el almacenaje escalonado:
//
//   Los días libres no se cobran, pero sí cuentan para ubicar la década. Con
//   15 días libres, el día 16 cae en la primera década, no reinicia el conteo.
//
//   Una década iniciada se cobra completa. Quien saca el producto el día 27
//   paga la segunda década entera, no siete décimas partes.
//
// Toda liquidación guarda copia de la tarifa usada. Renegociar una tarifa no
// debe cambiar lo ya facturado.

const db = require("../db/database");
const consecutivo = require("./consecutivo");
const M  = require("./money");
const fecha = require("../utils/fechaLocal");

const RATE_TYPES  = ["POR_TONELADA", "POR_EVENTO", "ESCALONADO", "PCT_CIF", "POR_DIA", "FIJO"];
const BASIS_TYPES = ["PESO_DESCARGADO", "VALOR_CIF", "SALDO_MAYOR", "EVENTO"];
const PRORATE     = ["PERIODO_COMPLETO", "PRORRATEADO"];

const round = (n, d = 2) => Number(Number(n).toFixed(d));

function daysBetween(from, to) {
  if (!from || !to) return null;
  const a = new Date(`${String(from).slice(0, 10)}T00:00:00Z`);
  const b = new Date(`${String(to).slice(0, 10)}T00:00:00Z`);
  if (isNaN(a) || isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

// Reparte los días de almacenaje en los escalones que correspondan.
// Devuelve una línea por escalón tocado, con la regla de período completo.
function splitBrackets({ storageDays, freeDays = 0, periodDays = 10, brackets, prorate = "PERIODO_COMPLETO" }) {
  const total = Number(storageDays);
  if (!Number.isFinite(total) || total <= 0) return [];
  const free = Number(freeDays) || 0;
  const billable = total - free;
  if (billable <= 0) return [];

  const sorted = [...brackets].sort((a, b) => a.sequence - b.sequence);
  const out = [];

  for (const b of sorted) {
    const from = b.period_from_day;
    const to   = b.period_to_day;          // nulo = escalón abierto al final
    if (total < from) break;               // no se alcanzó este escalón

    const lastDay = to == null ? total : Math.min(total, to);
    const daysInBracket = lastDay - from + 1;
    if (daysInBracket <= 0) continue;

    // Con período completo, tocar un día del escalón lo cobra entero.
    const periods = prorate === "PRORRATEADO"
      ? round(daysInBracket / periodDays, 4)
      : 1;

    out.push({
      sequence: b.sequence,
      label: b.label || `Escalón ${b.sequence}`,
      from_day: from,
      to_day: to,
      days_used: daysInBracket,
      periods,
      rate_value: b.rate_value,
      rate_type: b.rate_type,
      complete: to != null && total >= to,
    });

    if (to != null && total <= to) break;
  }
  return out;
}

// Liquida un concepto escalonado sobre el valor en aduana.
function settleStorage({ storageDays, freeDays, periodDays, brackets, cifValue, prorate,
                         currency = "USD" }) {
  const value = Number(cifValue);
  if (!Number.isFinite(value) || value <= 0) {
    return { ok: false, error: "CIF_VALUE_REQUIRED",
             detail: "El almacenaje por décadas se calcula sobre el valor en aduana." };
  }
  const slices = splitBrackets({ storageDays, freeDays, periodDays, brackets, prorate });

  // El importe de cada escalón, en aritmética entera. Antes se calculaba en
  // flotante y se sumaba en flotante: una liquidación portuaria de veinte
  // escalones acumulaba el error y luego no cuadraba contra la factura del
  // operador, sin que se supiera de dónde salía la diferencia.
  const lines = slices.map(s => {
    const amount = s.rate_type === "PCT_CIF"
      ? M.mul(M.percent(M.fromDecimal(value, currency), s.rate_value), s.periods)
      : M.mul(M.fromDecimal(s.rate_value, currency), s.periods);
    return { ...s, base_value: value, amount: M.toDecimal(amount), _m: amount };
  });
  return {
    ok: true,
    storage_days: Number(storageDays),
    free_days: Number(freeDays) || 0,
    billable_days: Math.max(0, Number(storageDays) - (Number(freeDays) || 0)),
    lines: lines.map(({ _m, ...l }) => l),
    total: M.toDecimal(M.sum(lines.map(l => l._m), currency)),
  };
}

// Liquida una operación completa contra una tarifa.
function settle({ tariffId, quantityT, cifValue, entryDate, exitDate, events = {}, services = null }) {
  const tariff = db.prepare("SELECT * FROM tariffs WHERE id = ?").get(tariffId);
  if (!tariff) return { ok: false, error: "TARIFF_NOT_FOUND" };
  if (tariff.status !== "VIGENTE") {
    return { ok: false, error: "TARIFF_NOT_CURRENT", status: tariff.status };
  }

  const qty = Number(quantityT);
  if (!Number.isFinite(qty) || qty <= 0) return { ok: false, error: "QUANTITY_REQUIRED" };

  // ─── GOS-119 · UNA FECHA QUE NO ES FECHA SE RECHAZA COMO FECHA ────────────
  //
  // Defecto 11 del informe. La comparación de abajo es de TEXTO, y en
  // JavaScript `"tampoco" > "2027-12-31"` es CIERTO: una fecha mal escrita
  // producía `TARIFF_EXPIRED` sobre una tarifa perfectamente vigente.
  //
  // El error apuntaba al sitio equivocado, y eso es peor que no avisar: quien
  // lo recibe busca el problema en la tarifa, que es donde no está, y la salida
  // obvia —renovarla— no arregla nada.
  //
  // Se lee con `fecha.leerDia`, que es el mismo lector de las nueve altas: una
  // segunda forma de leer un día acabaría aceptando en un módulo lo que el otro
  // rechaza.
  for (const [campo, valor] of [["entry_date", entryDate], ["exit_date", exitDate]]) {
    if (valor === null || valor === undefined || valor === "") continue;
    const leida = fecha.leerDia(valor, { campo });
    if (!leida.ok) return { ok: false, error: "FECHA_INVALIDA", campo, valor: String(valor),
                            detail: leida.detail };
  }

  // GOS-119 · La salida no puede ser anterior a la entrada. No es una regla de
  // negocio: es lo que significan las palabras, igual que un neto no puede
  // superar al bruto. Hoy los días salían NEGATIVOS, no se cobraba ningún
  // escalón de almacenaje, y la liquidación salía con 200: un cobro de cero
  // días sobre una estadía que sí existió, sin que nada lo señale.
  if (entryDate && exitDate && String(exitDate).slice(0, 10) < String(entryDate).slice(0, 10)) {
    return { ok: false, error: "SALIDA_ANTES_DE_LA_ENTRADA",
             entry_date: String(entryDate).slice(0, 10),
             exit_date: String(exitDate).slice(0, 10),
             detail: `La salida (${String(exitDate).slice(0, 10)}) es anterior a la ` +
                     `entrada (${String(entryDate).slice(0, 10)}). Con las fechas al ` +
                     `revés los días de almacenaje salen negativos y la liquidación ` +
                     `no cobra ninguno, así que una estadía que sí existió se cobra ` +
                     `en cero.` };
  }

  // Una tarifa vencida no debe usarse para una operación posterior a su vigencia.
  //
  // `fecha.hoy()` y no `new Date().toISOString()`: el día de la OPERACIÓN, no
  // el del servidor. Con el reloj en UTC, toda liquidación hecha después de las
  // 19:00 de Bogotá se comparaba contra el día siguiente.
  const refDate = (exitDate || entryDate || fecha.hoy()).slice(0, 10);
  if (tariff.valid_until && refDate > tariff.valid_until) {
    return { ok: false, error: "TARIFF_EXPIRED",
             valid_until: tariff.valid_until, operation_date: refDate };
  }

  const items = db.prepare(
    "SELECT * FROM tariff_items WHERE tariff_id = ? ORDER BY sort_order, id").all(tariffId);
  const wanted = services ? new Set(services) : null;

  const storageDays = daysBetween(entryDate, exitDate);
  const lines = [];
  let seq = 0;

  for (const it of items) {
    if (wanted && !wanted.has(it.service_code)) continue;

    // ─── GOS-76 · El importe de la línea lo calcula el motor de dinero ──────
    //
    // EL DEFECTO, MEDIDO
    //
    // Era `round(it.rate_value * qty)`, con `round = n => Number(n.toFixed(2))`.
    // Dos decimales fijos y multiplicación en coma flotante. Tres cosas
    // distintas salían mal, y esto es lo que se le cobra a un cliente:
    //
    //   dinar kuwaití, 1,375 × 3  ->  crudo 4,13    motor 4,125
    //   yen,         120,5 × 7    ->  crudo 843,5   motor 844
    //   dólar,       1,005 × 3    ->  crudo 3,01    motor 3,02
    //
    // Los dos primeros son el exponente de la moneda: el dinar tiene TRES
    // decimales y el yen CERO, y este sistema los maneja —son destinos de la
    // expansión MENA—. Redondear a dos le quita un dígito al dinar y le
    // inventa medio yen a una factura japonesa.
    //
    // El tercero es `toFixed` sobre un doble que ya es inexacto: 1,005 × 3 da
    // 3.0149999999999997 en coma flotante, y `toFixed(2)` lo deja en 3,01
    // cuando en dólares son 3,02. Es el mismo defecto que `routes/commercial.js`
    // ya tenía documentado para el total de una cotización.
    //
    // POR QUÉ IMPORTA QUE FUERA SOLO ESTE CAMINO
    //
    // El tramo ESCALONADO de abajo ya usaba `M.sum` con su moneda, y el total
    // de la liquidación también. O sea que el motor estaba puesto en los dos
    // extremos y faltaba en el medio: la clase del defecto 60 —«la retención
    // era el único importe que no pasaba por el motor de dinero»— otra vez.
    const moneda = it.currency || tariff.currency || "USD";

    if (it.rate_type === "POR_TONELADA") {
      const amount = M.lineTotal({ unitPrice: it.rate_value, quantity: qty,
                                   currency: moneda });
      // EL MÍNIMO SE COMPARA EN UNIDADES MENORES ENTERAS
      //
      // Era `amount < it.min_charge` entre flotantes: un importe exactamente
      // igual al mínimo puede quedar por debajo por un resto binario, y
      // entonces se cobra el mínimo donde correspondía el calculado. Es la
      // misma razón por la que el piso de precio de `commercial.js` se compara
      // en enteros.
      const minimo = it.min_charge == null || it.min_charge === ""
        ? null : M.fromDecimal(it.min_charge, moneda);
      const final = minimo && M.compare(amount, minimo) < 0 ? minimo : amount;
      lines.push({ sequence: ++seq, service_code: it.service_code, concept: it.name,
        detail: `${qty} t × ${it.rate_value}`, quantity: qty, uom: it.uom,
        rate_value: it.rate_value, rate_type: it.rate_type,
        amount: M.toDecimal(final), currency: moneda });
      continue;
    }

    if (it.rate_type === "POR_EVENTO") {
      const count = Number(events[it.service_code]) || 0;
      if (count <= 0) continue;
      lines.push({ sequence: ++seq, service_code: it.service_code, concept: it.name,
        detail: `${count} evento(s) × ${it.rate_value}`, quantity: count, uom: it.uom,
        rate_value: it.rate_value, rate_type: it.rate_type,
        amount: M.toDecimal(M.lineTotal({ unitPrice: it.rate_value, quantity: count,
                                          currency: moneda })),
        currency: moneda });
      continue;
    }

    if (it.rate_type === "ESCALONADO") {
      if (storageDays == null) continue;
      const brackets = db.prepare(
        "SELECT * FROM tariff_brackets WHERE item_id = ? ORDER BY sequence").all(it.id);
      if (!brackets.length) continue;
      const r = settleStorage({ storageDays, freeDays: it.free_days,
        periodDays: it.period_days || 10, brackets, cifValue, prorate: it.prorate,
        currency: moneda });
      if (!r.ok) return r;
      for (const l of r.lines) {
        lines.push({ sequence: ++seq, service_code: it.service_code,
          concept: `${it.name} — ${l.label}`,
          detail: `días ${l.from_day} a ${l.to_day ?? storageDays} · ${l.rate_value} % del valor en aduana`,
          quantity: l.days_used, uom: "DIA", rate_value: l.rate_value,
          rate_type: l.rate_type, amount: l.amount, currency: moneda });
      }
    }
  }

  // Suma exacta y por moneda.
  //
  // Antes se sumaba `amount` de todas las líneas en un solo número flotante, y
  // cada renglón lleva su propia moneda (`it.currency || tariff.currency`). Un
  // total que mezcla dólares y pesos no es un total: es un número sin
  // significado que luego no cuadra contra ninguna factura. Se suma por moneda
  // y, si hay más de una, se dice.
  const base = tariff.currency || "USD";
  const porMoneda = new Map();
  for (const l of lines) {
    const c = l.currency || base;
    porMoneda.set(c, M.add(porMoneda.get(c) || M.zero(c), M.fromDecimal(l.amount, c)));
  }

  const monedas = [...porMoneda.keys()];
  const totals_by_currency = Object.fromEntries(
    monedas.map(c => [c, M.toDecimal(porMoneda.get(c))]));

  return {
    ok: true,
    tariff: { id: tariff.id, code: tariff.code, name: tariff.name,
              provider: tariff.provider, currency: tariff.currency },
    quantity_t: qty,
    cif_value: cifValue ?? null,
    storage_days: storageDays,
    lines,
    total: M.toDecimal(porMoneda.get(base) || M.zero(base)),
    totals_by_currency,
    currency: base,
    // Mezclar monedas en una liquidación no es ilegal, pero `total` solo
    // responde por la moneda de la tarifa. Quien reciba esto tiene que mirar
    // totals_by_currency.
    mixed_currency: monedas.length > 1 ? monedas : null,
  };
}

// Copia de la tarifa en el momento de liquidar, para el histórico.
function snapshot(tariffId) {
  const t = db.prepare("SELECT * FROM tariffs WHERE id = ?").get(tariffId);
  if (!t) return null;
  const items = db.prepare("SELECT * FROM tariff_items WHERE tariff_id = ?").all(tariffId);
  return JSON.stringify({
    taken_at: new Date().toISOString(),
    tariff: { code: t.code, name: t.name, provider: t.provider,
              currency: t.currency, valid_from: t.valid_from, valid_until: t.valid_until },
    items: items.map(i => ({
      service_code: i.service_code, name: i.name, rate_type: i.rate_type,
      rate_value: i.rate_value, free_days: i.free_days, period_days: i.period_days,
      brackets: db.prepare("SELECT sequence, label, period_from_day, period_to_day, rate_value, rate_type FROM tariff_brackets WHERE item_id = ? ORDER BY sequence").all(i.id),
    })),
  });
}

// Cadena de servicios que una operación de importación a granel necesita
// cubrir de punta a punta. Si el terminal no presta uno, hay que contratarlo.
const SERVICE_CHAIN = [
  { code: "DESCARGUE",         name: "Descargue del buque",            required: true },
  { code: "PORTEO",            name: "Porteo del muelle a bodega",     required: false },
  { code: "ALMACENAJE",        name: "Almacenamiento",                 required: false },
  { code: "EMPAQUE",           name: "Ensacado o armado de big bag",   required: false },
  { code: "CARGUE_CAMION",     name: "Cargue a camión",                required: true },
  { code: "TRANSPORTE_INTERNO",name: "Transporte interno",             required: false },
  { code: "BASCULA",           name: "Pesaje en báscula",              required: true },
];

const TERMINAL_CAPABILITY = {
  DESCARGUE:          () => true,
  ALMACENAJE:         (t) => !!t.has_storage,
  EMPAQUE:            (t) => !!t.has_bagging,
  TRANSPORTE_INTERNO: (t) => !!t.has_inland_transport,
  CARGUE_CAMION:      (t) => !!t.has_direct_truck_load,
};

// Qué cubre el terminal y qué hay que contratar aparte para esta operación.
// Es la pregunta que se hace al elegir muelle: Monómeros solo descarga.
function coverageGaps({ terminalId, needed = null }) {
  const t = db.prepare("SELECT * FROM port_terminals WHERE id = ?").get(terminalId);
  if (!t) return { ok: false, error: "TERMINAL_NOT_FOUND" };

  const offers = new Set(JSON.parse(t.services_json || "[]"));
  const wanted = needed
    ? SERVICE_CHAIN.filter(s => needed.includes(s.code))
    : SERVICE_CHAIN.filter(s => s.required);

  const covered = [], gaps = [];
  for (const s of wanted) {
    const byFlag = TERMINAL_CAPABILITY[s.code];
    const has = offers.has(s.code)
      || [...offers].some(o => o.startsWith(s.code))
      || (byFlag ? byFlag(t) : false);
    (has ? covered : gaps).push(s);
  }

  return {
    ok: true,
    terminal: { id: t.id, code: t.code, name: t.name, operator: t.operator },
    offers: [...offers],
    covered,
    gaps,
    fully_covered: gaps.length === 0,
    warning: gaps.length
      ? `Este terminal no presta: ${gaps.map(g => g.name.toLowerCase()).join(", ")}. Hay que contratarlo aparte.`
      : null,
  };
}

// Compara terminales para una misma operación.
function compareTerminals({ portCode, needed = null }) {
  const terms = db.prepare(
    "SELECT id FROM port_terminals WHERE active = 1 AND (? IS NULL OR port_code = ?) ORDER BY name")
    .all(portCode ?? null, portCode ?? null);
  return terms.map(t => coverageGaps({ terminalId: t.id, needed })).filter(r => r.ok);
}

// GOS-64 · El año de la serie sale del día de la OPERACIÓN.
//
// Era el reloj del proceso, que en producción es UTC: el 31 de diciembre
// después de las 19:00 de Bogotá da el año siguiente, el consecutivo sale en la
// serie entrante y la serie que cierra queda con un hueco.
// GOS-126 · `organizationId` opcional: dos empresas del grupo no comparten
// numeración. Lo pasa el llamador, que es quien sabe de quién es la petición.
function nextCode(prefix, table, column, organizationId = null) {
  return consecutivo.porPrefijoYAnio(prefix, table, column, 4, { organizationId });
}

module.exports = {
  RATE_TYPES, BASIS_TYPES, PRORATE, SERVICE_CHAIN,
  coverageGaps, compareTerminals,
  daysBetween, splitBrackets, settleStorage, settle, snapshot, nextCode, round,
};
