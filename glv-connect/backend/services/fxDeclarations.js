"use strict";
// GOS-68 · Declaración de cambio por exportación de bienes.
//
// El motivo largo y lo que NO pude confirmar de la norma están en
// `db/schema/fxDeclarations.js`. Acá importan tres decisiones:
//
//   1. EL VALOR DEL MÓDULO ES LA LISTA DE LO QUE FALTA.
//      El formulario lo diligencia el banco con los datos. Lo que no existe en
//      ninguna parte es la lista de exportaciones cuyo reintegro nadie declaró,
//      y es por eso que esto «se olvida».
//
//   2. EL PLAZO NO SE INVENTA.
//      No pude establecer el plazo vigente de reintegro: una fuente da seis
//      meses citando una resolución que pudo ser reemplazada, y otra habla de
//      cinco días hábiles para presentar el formulario. Son cosas distintas. Así
//      que el plazo es configurable y, sin configurar, el sistema ordena por
//      antigüedad y DICE que no hay plazo cargado.
//
//      Es la misma disciplina que GOS-52 aplicó al plazo del FURAT. Un
//      vencimiento inventado es peor que ninguno: se cumple a destiempo
//      creyendo que se cumplió a tiempo.
//
//   3. «NO APLICA» EXIGE MOTIVO.
//      Sin motivo, «no aplica» es indistinguible de «se olvidó», y la lista de
//      pendientes dejaría de servir en cuanto alguien la limpiara marcando todo.

const db = require("../db/database");
const M = require("./money");
const fecha = require("../utils/fechaLocal");
const listas = require("../utils/listas");
const tenant = require("./tenantScope");
const consecutivo = require("./consecutivo");

const ESTADOS = {
  PENDIENTE: ["DECLARADA", "NO_APLICA"],
  // Una declarada se puede corregir hasta que el banco la radica; después, la
  // corrección es del banco y no de este sistema.
  DECLARADA: ["PENDIENTE"],
  NO_APLICA: ["PENDIENTE"],
};

function numeralesActivos() {
  return db.prepare(
    `SELECT code, label, direction, applies_to, source, confirmed, note
       FROM fx_numerals WHERE active = 1 ORDER BY code`).all();
}

function ajustes(organizationId) {
  return db.prepare(
    "SELECT * FROM fx_settings WHERE organization_id IS ?").get(organizationId ?? null)
    || { organization_id: organizationId ?? null, reintegro_days: null, source: null };
}

function catalogos(user) {
  const alc = tenant.scope(user);
  const cfg = ajustes(alc.ok ? alc.organizationId : null);
  const numerales = numeralesActivos();
  return {
    numerals: numerales,
    // Que NINGUNO esté confirmado es información, no un detalle: quien va a
    // declarar tiene que saber que el numeral que el sistema le sugiere no lo
    // verificó nadie.
    numerals_sin_confirmar: numerales.filter(n => !n.confirmed).length,
    reintegro_days: cfg.reintegro_days,
    reintegro_source: cfg.source,
    estados: Object.keys(ESTADOS),
  };
}

// ─── El plazo de reintegro ──────────────────────────────────────────────────

function fijarPlazo({ days, source }, user) {
  const alc = tenant.scope(user);
  if (!alc.ok) return { ok: false, error: alc.error, detail: alc.detail };

  const n = Number(days);
  if (!Number.isInteger(n) || n <= 0 || n > 3650) {
    return { ok: false, error: "PLAZO_INVALIDO",
             detail: "El plazo va en días, entero y mayor que cero." };
  }
  // LA FUENTE ES OBLIGATORIA
  //
  // Un vencimiento sin norma que lo sostenga no se puede defender ante nadie, y
  // dentro de dos años nadie va a saber de dónde salió el número. Es la misma
  // exigencia que el calendario de festivos le pone a una excepción por decreto.
  const fuente = String(source || "").trim();
  if (fuente.length < 8) {
    return { ok: false, error: "FUENTE_REQUERIDA",
             detail: "Diga de dónde sale el plazo: «DCIP-83 capítulo 3, " +
                     "numeral 3.1», «confirmado con el IMC el 2026-12-08». Un " +
                     "vencimiento sin norma que lo sostenga no se puede " +
                     "defender, y el sistema no pudo establecerlo por su cuenta." };
  }

  db.prepare(`INSERT INTO fx_settings
      (organization_id, reintegro_days, source, set_by, set_at)
      VALUES (?,?,?,?,?)
    ON CONFLICT(organization_id) DO UPDATE SET
      reintegro_days = excluded.reintegro_days, source = excluded.source,
      set_by = excluded.set_by, set_at = excluded.set_at`)
    .run(alc.organizationId ?? null, n, fuente, user?.id ?? null, fecha.ahora());

  return { ok: true, reintegro_days: n, source: fuente,
    aviso: "Desde ahora el sistema calcula el vencimiento del reintegro con " +
           "este plazo. Los pendientes que ya existían lo usan también: el " +
           "plazo se cuenta desde la fecha de la declaración de exportación." };
}

// ─── Registrar la obligación ────────────────────────────────────────────────
//
// Se crea PENDIENTE al exportar. Es la pieza que hace que no se olvide: la
// obligación existe desde que la exportación existe, no desde que alguien se
// acuerda de declararla.
function abrir(datos, user) {
  const b = datos || {};
  const alc = tenant.scope(user);
  if (!alc.ok) return { ok: false, error: alc.error, detail: alc.detail };

  const moneda = String(b.currency || "").toUpperCase();
  if (!moneda) {
    return { ok: false, error: "MONEDA_REQUERIDA",
             detail: "Sin la moneda no se sabe qué se reintegra." };
  }

  // EL REINTEGRO EN PESOS NO ES UNA OPERACIÓN DE CAMBIO CUALQUIERA
  //
  // Hay un numeral específico para cuando el comprador del exterior paga en
  // pesos colombianos (1060). Si la moneda es COP y el numeral es el de
  // divisas, se avisa: no se bloquea, porque el numeral correcto depende de la
  // circular vigente y ninguno de los cuatro está confirmado.
  const numerales = numeralesActivos().map(n => n.code);
  const numeral = listas.valorDeLista(b.numeral, numerales, "numeral", {});

  let montoMenor;
  try {
    montoMenor = M.toMinor(M.fromDecimal(b.amount, moneda));
  } catch (e) {
    return { ok: false, error: "MONTO_INVALIDO",
             detail: `El valor a reintegrar no se entiende: ${e.message}` };
  }
  if (!Number.isInteger(montoMenor) || montoMenor <= 0) {
    return { ok: false, error: "MONTO_INVALIDO",
             detail: "El valor a reintegrar tiene que ser mayor que cero." };
  }

  const dex = b.export_declaration ? String(b.export_declaration).trim() : null;
  const dexFecha = b.export_declaration_date
    ? String(b.export_declaration_date).slice(0, 10) : null;
  if (dexFecha && !/^\d{4}-\d{2}-\d{2}$/.test(dexFecha)) {
    return { ok: false, error: "FECHA_INVALIDA",
             detail: "La fecha de la declaración de exportación va en formato " +
                     "AAAA-MM-DD. Es desde donde se cuenta el plazo de reintegro." };
  }
  // GOS-126 · Serie por empresa. Ver `services/consecutivo.js`.
  const code = consecutivo.porPrefijoYAnio(
    "DC", "fx_declarations", "declaration_code", 5,
    { organizationId: alc.organizationId ?? null });

  const info = db.prepare(`INSERT INTO fx_declarations
    (declaration_code, operation_id, export_declaration, export_declaration_date,
     numeral, currency, amount_minor, status, organization_id, created_by)
    VALUES (?,?,?,?,?,?,?,'PENDIENTE',?,?)`).run(
    code, b.operation_id ?? null, dex, dexFecha, numeral.value ?? "", moneda,
    montoMenor, alc.organizationId ?? null, user?.id ?? null);

  const avisos = [];
  if (numeral.aviso) avisos.push(numeral.aviso);
  if (!numeral.value) {
    avisos.push("Queda SIN numeral cambiario. El numeral es parte de los datos " +
      "mínimos que la declaración tiene que llevar: sin él, el banco no la " +
      "puede radicar.");
  }
  if (!dex) {
    avisos.push("Queda sin el número de la declaración de exportación (DEX). Es " +
      "el dato con el que el banco ata el reintegro a la exportación.");
  }
  const noConfirmados = numeralesActivos().filter(n => !n.confirmed).length;
  if (noConfirmados && numeral.value) {
    avisos.push(`El numeral ${numeral.value} está cargado SIN CONFIRMAR: la ` +
      `referencia se encontró en documentos del Banco de la República de 2016 a ` +
      `2023 y no se pudo verificar contra la circular vigente. Confírmelo antes ` +
      `de declarar.`);
  }

  const salida = { ok: true, id: info.lastInsertRowid, declaration_code: code,
    status: "PENDIENTE", currency: moneda,
    amount: M.toDecimal(M.fromMinor(montoMenor, moneda)),
    numeral: numeral.value || null,
    ...vencimiento(alc.organizationId, dexFecha) };
  if (avisos.length) salida.aviso = avisos.join(" ");
  return salida;
}

// El vencimiento, SI hay plazo configurado. Sin plazo no se afirma ninguna
// fecha: se dice que falta configurarlo.
function vencimiento(organizationId, dexDate) {
  const cfg = ajustes(organizationId);
  if (!cfg.reintegro_days) {
    return { vence_el: null,
      // EL TEXTO NO PROMETE UN PLAZO EN DÍAS HÁBILES
      //
      // Mi primera versión decía «otra fuente da cinco días HÁBILES», y el
      // detector `tests/plazos-habiles.test.js` la marcó: un módulo que
      // promete días hábiles en un mensaje y hace cuentas de fechas tiene que
      // usar el calendario de festivos, o está contándolos a mano.
      //
      // Y tenía razón en la forma aunque yo citara una fuente: el lector no
      // distingue «el sistema le promete días hábiles» de «una fuente habla de
      // días hábiles». Se dice sin prometer nada: las fuentes no coinciden ni
      // en la cantidad ni en la clase de día, y por eso no se calcula.
      plazo_nota: "No hay plazo de reintegro configurado, así que el sistema no " +
        "afirma ninguna fecha de vencimiento. El régimen cambiario lo fija y las " +
        "fuentes consultadas no coinciden ni en la cantidad de días ni en desde " +
        "cuándo se cuentan: una da seis meses desde la recepción de las divisas " +
        "citando una resolución que pudo ser reemplazada, y otra un plazo corto " +
        "para presentar el formulario. Confírmelo y cárguelo con su fuente." };
  }
  const desde = dexDate ? String(dexDate).slice(0, 10) : null;
  if (!desde) {
    return { vence_el: null,
      plazo_nota: `Hay un plazo de ${cfg.reintegro_days} días configurado, pero ` +
        `falta la fecha de la declaración de exportación: el plazo se cuenta ` +
        `desde ahí.` };
  }
  // Días CORRIDOS, y se dice. El régimen cambiario habla de días; no encontré
  // que sean hábiles, y usar hábiles sin poder citarlo movería el vencimiento a
  // favor del exportador, que es el lado peligroso.
  const vence = sumarCorridos(desde, cfg.reintegro_days);
  return { vence_el: vence, plazo_dias: cfg.reintegro_days,
    plazo_fuente: cfg.source,
    // Se dice que son CORRIDOS, sin nombrar la otra clase de día: nombrarla
    // haría leer que el sistema podría calcularla, y no puede porque no se
    // pudo establecer que el plazo cambiario lo sea. Contarlos de la otra forma
    // movería el vencimiento a favor del exportador, que es el lado peligroso.
    plazo_nota: "Días CORRIDOS desde la declaración de exportación, con el plazo " +
      "cargado y su fuente. El régimen cambiario no se pudo establecer con " +
      "precisión, así que el conteo es el más conservador." };
}

function sumarCorridos(iso, dias) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(dias));
  return d.toISOString().slice(0, 10);
}

// ─── Declarar ───────────────────────────────────────────────────────────────

function declarar(id, datos, user) {
  const b = datos || {};
  const o = propia(id, user);
  if (!o.ok) return o;
  const d = o.declaracion;

  const paso = transicion(d.status, "DECLARADA");
  if (!paso.ok) return paso;

  if (!d.numeral) {
    return { ok: false, error: "NUMERAL_REQUERIDO",
             detail: "El numeral cambiario es parte de los datos mínimos: sin " +
                     "él el banco no puede radicar la declaración." };
  }

  const cuando = b.reintegro_at ? String(b.reintegro_at).slice(0, 10) : fecha.hoy();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cuando)) {
    return { ok: false, error: "FECHA_INVALIDA",
             detail: "La fecha del reintegro va en formato AAAA-MM-DD." };
  }
  // Un reintegro en el futuro no ocurrió. Es el mismo cuidado que las fechas de
  // un reclamo: una fecha hacia adelante hace que todo plazo parezca cumplido.
  if (cuando > fecha.hoy()) {
    return { ok: false, error: "FECHA_FUTURA",
             detail: `El reintegro quedaría fechado el ${cuando}, que es futuro. ` +
                     `Un reintegro que no ha ocurrido no se declara.` };
  }

  const imc = String(b.imc_name || "").trim();
  if (imc.length < 3) {
    return { ok: false, error: "IMC_REQUERIDO",
             detail: "Diga por cuál intermediario del mercado cambiario entraron " +
                     "las divisas. Sin el IMC la declaración no se puede " +
                     "rastrear ante el Banco de la República." };
  }

  // LA TASA Y EL EQUIVALENTE EN PESOS
  //
  // Se guardan los dos y el equivalente se CALCULA de la tasa: recalcularlo
  // después con la tasa de hoy daría otro número, y el que se declaró es el de
  // ese día. La tasa se lee con `parseRate`, que no confunde «3.900» con 3,9.
  let tasa = null;
  let copMenor = null;
  if (b.exchange_rate !== undefined && b.exchange_rate !== null &&
      b.exchange_rate !== "") {
    const r = M.parseRate(b.exchange_rate, { convention: "COP" });
    if (!r.ok) return { ok: false, error: r.error, detail: r.detail };
    tasa = r.value;
    // `M.convert` y no `M.mul`: multiplicar por la tasa deja el resultado en
    // la moneda original. Convertir ajusta además la diferencia de exponentes
    // —el peso y el dólar tienen dos, el yen ninguno— que una multiplicación
    // ignora.
    copMenor = M.toMinor(M.convert(
      M.fromMinor(d.amount_minor, d.currency), "COP", tasa));
  }

  // ─── GOS-203 · EL FILTRO SE DERIVA ACÁ, NO EN `propia()` ────────────────
  //
  // El id ya venía de una consulta acotada, así que esto NO cerraba un hueco
  // —la prueba de conducta lo midió—. Pero «se salva por el vecindario» es el
  // defecto que este repositorio cerró ocho veces, y la última vez fue un
  // comentario de más el que alejó la guarda. Lo que se le responde al Banco de
  // la República sobre las divisas de una exportación no puede depender de que
  // una guarda siga estando cerca.
  const fd = tenant.filterFor(user);
  const hecho = db.prepare(`UPDATE fx_declarations
     SET status = 'DECLARADA', reintegro_at = ?, imc_name = ?,
         bank_reference = ?, exchange_rate = ?, amount_cop_minor = ?,
         updated_at = ? WHERE id = ? AND ${fd.sql || "1=1"}`)
    .run(cuando, imc, b.bank_reference ? String(b.bank_reference).trim() : null,
         tasa, copMenor, fecha.ahora(), d.id, ...(fd.args || []));
  // Puede no cambiar NADA si la fila dejó de estar en el alcance entre la
  // lectura y esta línea: la diferencia entre «se declaró» y una respuesta que
  // miente sobre un trámite ante el regulador.
  if (!hecho.changes) {
    return { ok: false, error: "NO_DISPONIBLE",
             detail: "Esa declaración dejó de estar disponible mientras se " +
                     "declaraba el reintegro." };
  }

  const salida = { ok: true, id: d.id, status: "DECLARADA",
    reintegro_at: cuando, exchange_rate: tasa,
    amount_cop: copMenor == null ? null : M.toDecimal(M.fromMinor(copMenor, "COP")) };
  const avisos = [];
  if (!b.bank_reference) {
    avisos.push("Queda sin el número que devuelve el banco al radicar. Es lo " +
      "único que prueba que la declaración se presentó: consígalo y cárguelo.");
  }
  if (tasa === null) {
    avisos.push("Queda sin tasa de cambio, así que sin equivalente en pesos. La " +
      "contabilidad registra el equivalente, no las divisas.");
  }
  if (avisos.length) salida.aviso = avisos.join(" ");
  return salida;
}

function noAplica(id, datos, user) {
  const o = propia(id, user);
  if (!o.ok) return o;
  const d = o.declaracion;

  const paso = transicion(d.status, "NO_APLICA");
  if (!paso.ok) return paso;

  // EL MOTIVO ES OBLIGATORIO, Y ES LO QUE SALVA LA LISTA DE PENDIENTES
  //
  // Sin motivo, «no aplica» es indistinguible de «se olvidó», y la lista
  // dejaría de servir en cuanto alguien la limpiara marcando todo.
  const motivo = String((datos || {}).reason || "").trim();
  if (motivo.length < 10) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Diga por qué esta exportación no obliga a declaración de " +
                     "cambio. Sin motivo, «no aplica» no se distingue de «se " +
                     "olvidó», y entonces la lista de pendientes deja de servir." };
  }

  const fn = tenant.filterFor(user);
  const marcado = db.prepare(`UPDATE fx_declarations
     SET status = 'NO_APLICA', exemption_reason = ?, updated_at = ?
   WHERE id = ? AND ${fn.sql || "1=1"}`)
    .run(motivo, fecha.ahora(), d.id, ...(fn.args || []));
  if (!marcado.changes) {
    return { ok: false, error: "NO_DISPONIBLE",
             detail: "Esa declaración dejó de estar disponible." };
  }

  return { ok: true, id: d.id, status: "NO_APLICA",
    aviso: "Queda registrado quién lo marcó y por qué. Si la exención era " +
           "equivocada, vuelva a ponerla en pendiente: el régimen cambiario lo " +
           "revisa la autoridad años después." };
}

function reabrir(id, datos, user) {
  const o = propia(id, user);
  if (!o.ok) return o;
  const d = o.declaracion;
  const paso = transicion(d.status, "PENDIENTE");
  if (!paso.ok) return paso;

  const motivo = String((datos || {}).reason || "").trim();
  if (motivo.length < 10) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Diga por qué vuelve a pendiente. Una declaración que se " +
                     "deshace sin explicación deja sin entender qué pasó con un " +
                     "reporte a una autoridad." };
  }

  const fr = tenant.filterFor(user);
  const reabierto = db.prepare(`UPDATE fx_declarations
     SET status = 'PENDIENTE',
         exemption_reason = COALESCE(exemption_reason || ' | ', '') || ?,
         updated_at = ? WHERE id = ? AND ${fr.sql || "1=1"}`)
    .run(`REABIERTA: ${motivo}`, fecha.ahora(), d.id, ...(fr.args || []));
  if (!reabierto.changes) {
    return { ok: false, error: "NO_DISPONIBLE",
             detail: "Esa declaración dejó de estar disponible." };
  }

  return { ok: true, id: d.id, status: "PENDIENTE" };
}

// Confirmar un numeral contra la circular vigente. Es lo que convierte una
// referencia que yo busqué en un dato que alguien verificó.
function confirmarNumeral(code, datos, user) {
  const b = datos || {};
  const n = db.prepare("SELECT * FROM fx_numerals WHERE code = ?").get(code);
  if (!n) {
    return { ok: false, error: "NO_EXISTE",
             detail: `El numeral ${code} no está cargado.` };
  }
  if (n.confirmed) {
    return { ok: false, error: "YA_CONFIRMADO", confirmed_at: n.confirmed_at,
             detail: `Ya se confirmó el ${n.confirmed_at}.` };
  }
  const fuente = String(b.source || "").trim();
  if (fuente.length < 8) {
    return { ok: false, error: "FUENTE_REQUERIDA",
             detail: "Diga contra qué lo confirmó: «DCIP-83 vigente desde " +
                     "noviembre de 2023, capítulo 3», «confirmado con el IMC». " +
                     "Confirmar sin decir contra qué deja el dato igual de " +
                     "incierto pero con apariencia de verificado." };
  }

  db.prepare(`UPDATE fx_numerals
     SET confirmed = 1, confirmed_by = ?, confirmed_at = ?, source = ?
   WHERE code = ?`).run(user?.id ?? null, fecha.ahora(), fuente, code);

  return { ok: true, code, confirmed: true, source: fuente };
}

// ─── Lo que falta, que es el punto del módulo ───────────────────────────────

function pendientes(user) {
  const f = tenant.filterFor(user, { alias: "d" });
  if (!f.ok) return { ok: false, error: f.error };
  const alc = tenant.scope(user);
  const cfg = ajustes(alc.ok ? alc.organizationId : null);

  const filas = db.prepare(`SELECT d.*, o.operation_code, o.client_name,
        o.destination_country, o.opened_at
     FROM fx_declarations d
     LEFT JOIN operations_spine o ON o.id = d.operation_id
    WHERE d.status = 'PENDIENTE' AND ${f.sql || "1=1"}
    ORDER BY COALESCE(d.export_declaration_date, ${fecha.diaLocalSql("d.created_at")})`)
    .all(...(f.args || []));

  const hoy = fecha.hoy();
  return { ok: true,
    total: filas.length,
    plazo_dias: cfg.reintegro_days,
    plazo_fuente: cfg.source,
    // Sin plazo configurado se dice UNA vez, en la respuesta, y no una vez por
    // fila: un aviso repetido en cada renglón se aprende a ignorar.
    plazo_nota: cfg.reintegro_days ? null
      : "No hay plazo de reintegro configurado: la lista va ordenada por " +
        "antigüedad y el sistema no afirma ninguna fecha de vencimiento. " +
        "Cárguelo con su fuente para que calcule vencimientos.",
    pendientes: filas.map(d => {
      const salida = { ...d,
        amount: M.toDecimal(M.fromMinor(d.amount_minor, d.currency)),
        dias_abierta: fecha.diasEntre(fecha.diaLocalDe(d.created_at), hoy) };
      // El vencimiento SOLO cuando hay plazo configurado Y fecha desde la que
      // contarlo. Las dos cosas, o no se afirma ninguna fecha.
      if (cfg.reintegro_days) {
        if (d.export_declaration_date) {
          salida.vence_el = sumarCorridos(d.export_declaration_date,
                                          cfg.reintegro_days);
          salida.vencido = salida.vence_el < hoy;
          salida.dias_para_vencer = fecha.diasEntre(hoy, salida.vence_el);
        } else {
          salida.vence_el = null;
          salida.vencimiento_nota =
            "Falta la fecha de la declaración de exportación: el plazo se " +
            "cuenta desde ahí y sin ella no se puede afirmar un vencimiento.";
        }
      }
      return salida;
    }) };
}

function listar({ status = null, limit = 100 } = {}, user) {
  const f = tenant.filterFor(user, { alias: "d" });
  if (!f.ok) return [];
  const extra = status ? " AND d.status = ?" : "";
  const args = status ? [String(status).toUpperCase()] : [];
  const tope = Math.min(Math.max(Number(limit) || 100, 1), 500);

  return db.prepare(`SELECT d.*, o.operation_code, o.client_name,
        n.label AS numeral_label, n.confirmed AS numeral_confirmado,
        u.username AS creada_por
     FROM fx_declarations d
     LEFT JOIN operations_spine o ON o.id = d.operation_id
     LEFT JOIN fx_numerals n ON n.code = d.numeral
     LEFT JOIN users u ON u.id = d.created_by
    WHERE ${f.sql || "1=1"}${extra}
    ORDER BY d.created_at DESC LIMIT ${tope}`)
    .all(...(f.args || []), ...args)
    .map(d => ({ ...d,
      amount: M.toDecimal(M.fromMinor(d.amount_minor, d.currency)),
      amount_cop: d.amount_cop_minor == null ? null
        : M.toDecimal(M.fromMinor(d.amount_cop_minor, "COP")),
      transiciones: ESTADOS[d.status] || [] }));
}

// ─── Lo compartido ──────────────────────────────────────────────────────────

function propia(id, user) {
  const f = tenant.filterFor(user);
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const declaracion = db.prepare(
    `SELECT * FROM fx_declarations WHERE id = ? AND ${f.sql || "1=1"}`)
    .get(id, ...(f.args || []));
  if (!declaracion) {
    return { ok: false, error: "NO_DISPONIBLE",
             detail: "Esa declaración no existe o no es de su organización." };
  }
  return { ok: true, declaracion };
}

function transicion(desde, hasta) {
  const permitidos = ESTADOS[desde] || [];
  if (!permitidos.includes(hasta)) {
    return { ok: false, error: "TRANSICION_INVALIDA", from: desde, to: hasta,
             valid: permitidos,
             detail: `Una declaración en ${desde} solo puede pasar a: ` +
                     `${permitidos.join(", ") || "ninguno"}.` };
  }
  return { ok: true };
}

module.exports = {
  ESTADOS, catalogos, numeralesActivos, ajustes, fijarPlazo,
  abrir, declarar, noAplica, reabrir, confirmarNumeral,
  pendientes, listar, vencimiento,
};
