"use strict";
// GOS-27 · Condiciones comerciales por tipo de operación.
//
// El porqué de la tabla está en db/schema/operationTerms.js. Acá va lo que el
// sistema hace cumplir.
//
// LA REGLA QUE IMPORTA
//
// `margin_min_pct` es el único porcentaje que BLOQUEA. Los demás —objetivo,
// reserva, anticipo, plazo— son condiciones que el sistema propone y registra,
// no barreras. La diferencia es deliberada: un margen por debajo del mínimo
// significa que la empresa pierde dinero en esa operación, y eso necesita la
// firma de alguien. Un anticipo distinto del habitual es una negociación
// normal.
//
// Y LO QUE NO HACE
//
// No decide porcentajes. El dueño fue explícito en que quiere agregar tipos de
// operación y fijarles condiciones él mismo, sin tocar código. Así que acá no
// hay ningún número de negocio: los cuatro tipos sembrados traen los suyos de
// la siembra, y todo lo demás sale de la tabla.

const db = require("../db/database");
// GOS-179 · Los 90 y 120 días del dueño viven en UN sitio, no acá también.
const plazos = require("./plazosAcordados");

// Los campos de porcentaje, con su rango físico. No son reglas de negocio:
// son los límites fuera de los cuales el número no significa nada.
//
// El tope del margen es 99,99 y no 100 porque el precio se despeja como
// costo / (1 - margen): en 100 la división no tiene resultado. Es el mismo
// límite que ya rige en el costeo agro, y por la misma razón aritmética.
const PORCENTAJES = {
  margin_min_pct:        { min: 0, max: 99.99, requerido: true },
  margin_target_min_pct: { min: 0, max: 99.99 },
  margin_target_max_pct: { min: 0, max: 99.99 },
  reserve_min_pct:       { min: 0, max: 100 },
  reserve_max_pct:       { min: 0, max: 100 },
  advance_pct:           { min: 0, max: 100 },
  advance_pct_with_bl:   { min: 0, max: 100 },
  reserve_pct_with_bl:   { min: 0, max: 100 },
};

const TEXTOS = ["name", "description", "payment_method", "payment_trigger",
                "settlement_currency", "notes"];

function validar(t, { esNuevo = false } = {}) {
  if (esNuevo) {
    if (!t.code || !String(t.code).trim()) return "El tipo de operación necesita un código.";
    if (!/^[A-Z][A-Z0-9_]{2,39}$/.test(String(t.code).trim())) {
      // El código se usa en consultas y en el historial, así que no puede
      // tener espacios ni acentos. El nombre sí: es el que se lee en pantalla.
      return "El código va en mayúsculas, sin espacios ni acentos, de 3 a 40 " +
             "caracteres: VENTA_PRODUCTO, ARMADO_DESCARGUE.";
    }
    if (!t.name || !String(t.name).trim()) return "El tipo de operación necesita un nombre.";
  }

  for (const [campo, { min, max, requerido }] of Object.entries(PORCENTAJES)) {
    const v = t[campo];
    if (v === undefined || v === null || v === "") {
      if (requerido && esNuevo) return `${campo} es obligatorio: es el que bloquea.`;
      continue;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) {
      return `${campo} debe ser un número (llegó ${JSON.stringify(v)}).`;
    }
    if (v < min || v > max) return `${campo} = ${v} está fuera de ${min} a ${max}.`;
  }

  // Un rango invertido no es un rango. Pasaría desapercibido —los dos números
  // son válidos por separado— y la banda de negociación quedaría vacía.
  for (const [piso, techo, nombre] of [
    ["margin_target_min_pct", "margin_target_max_pct", "margen objetivo"],
    ["reserve_min_pct", "reserve_max_pct", "reserva"],
  ]) {
    const a = t[piso], b = t[techo];
    if (a != null && b != null && Number(a) > Number(b)) {
      return `El ${nombre} va del ${a} al ${b}, que está invertido.`;
    }
  }

  // El objetivo por debajo del mínimo deja una banda que el sistema va a
  // bloquear entera: se puede cotizar dentro del objetivo y quedar rechazado.
  if (t.margin_target_min_pct != null && t.margin_min_pct != null &&
      Number(t.margin_target_min_pct) < Number(t.margin_min_pct)) {
    return `El margen objetivo arranca en ${t.margin_target_min_pct} % y el mínimo ` +
           `es ${t.margin_min_pct} %: cotizar dentro del objetivo quedaría bloqueado.`;
  }

  // El plazo de pago sin el hecho que lo dispara no se puede liquidar: treinta
  // días desde cuándo.
  if (t.payment_term_days != null && t.payment_term_days !== "") {
    const d = Number(t.payment_term_days);
    if (!Number.isInteger(d) || d < 0 || d > 365) {
      return "payment_term_days debe ser un número entero de días entre 0 y 365.";
    }
    if (d > 0 && !t.payment_trigger && !existente(t.id)?.payment_trigger) {
      return `Un plazo de ${d} días necesita el momento que lo dispara ` +
             `(payment_trigger): contra documentos, contra descargue, contra entrega.`;
    }
  }
  return null;
}

const existente = (id) => id == null ? null
  : db.prepare("SELECT * FROM operation_terms WHERE id = ?").get(id);

// ─── Lectura ────────────────────────────────────────────────────────────────

function listar({ includeInactive = false } = {}) {
  return db.prepare(`SELECT * FROM operation_terms
                     ${includeInactive ? "" : "WHERE active = 1"}
                     ORDER BY seeded DESC, code`).all();
}

const porCodigo = (code) => db.prepare(
  "SELECT * FROM operation_terms WHERE code = ? AND active = 1").get(String(code || ""));

// ─── La regla que bloquea ───────────────────────────────────────────────────
//
// Devuelve si un margen alcanza el mínimo del tipo, y cuánto falta si no.
// No lanza y no decide qué hacer: quien la llame decide si bloquea o si manda
// la cotización a autorizar. Esa separación importa porque el mismo dato sirve
// para las dos cosas.
function evaluarMargen(codeTipo, marginPct) {
  const t = porCodigo(codeTipo);
  if (!t) {
    return { ok: false, error: "TIPO_DESCONOCIDO", code: codeTipo,
             detail: `No hay condiciones comerciales activas para "${codeTipo}". ` +
                     `Un usuario autorizado tiene que agregarlo antes de cotizar.` };
  }
  const m = Number(marginPct);
  if (!Number.isFinite(m)) {
    return { ok: false, error: "MARGEN_ILEGIBLE", value: marginPct };
  }
  const minimo = Number(t.margin_min_pct);
  const alcanza = m >= minimo;
  return {
    ok: true,
    alcanza,
    tipo: t.code,
    margen: m,
    minimo,
    faltante: alcanza ? 0 : Math.round((minimo - m) * 100) / 100,
    objetivo: t.margin_target_min_pct == null ? null
      : { desde: t.margin_target_min_pct, hasta: t.margin_target_max_pct },
    // Dentro del objetivo es distinto de "alcanza el mínimo": alcanzar es no
    // perder, estar en el objetivo es el negocio que se quería.
    en_objetivo: t.margin_target_min_pct != null &&
                 m >= Number(t.margin_target_min_pct) &&
                 (t.margin_target_max_pct == null || m <= Number(t.margin_target_max_pct)),
    detail: alcanza ? null
      : `El margen del ${m} % está ${Math.round((minimo - m) * 100) / 100} puntos ` +
        `por debajo del mínimo del ${minimo} % para ${t.name}.`,
  };
}

// El anticipo y la reserva que corresponden, según haya o no documento de
// embarque. El dueño lo dijo así: "el 40 % aplicando el 10 % de reserva cuando
// hay BL".
function condicionesDeAnticipo(codeTipo, { conBl = false } = {}) {
  const t = porCodigo(codeTipo);
  if (!t) return { ok: false, error: "TIPO_DESCONOCIDO", code: codeTipo };
  const anticipo = conBl && t.advance_pct_with_bl != null
    ? t.advance_pct_with_bl : t.advance_pct;
  const reserva = conBl && t.reserve_pct_with_bl != null
    ? t.reserve_pct_with_bl : null;
  return {
    ok: true, tipo: t.code, con_bl: !!conBl,
    anticipo_pct: anticipo ?? null,
    reserva_retenida_pct: reserva,
    forma_de_pago: t.payment_method,
    plazo_dias: t.payment_term_days,
    momento: t.payment_trigger,
    moneda: t.settlement_currency,
    // Para que quien cotiza vea, al pedir las condiciones, si el plazo de este
    // tipo de operación está dentro de lo que el dueño acordó.
    plazo: plazos.evaluarPlazo(t.payment_term_days),
  };
}

// ─── Escritura ──────────────────────────────────────────────────────────────

function crear(datos = {}, userId = null) {
  const malo = validar(datos, { esNuevo: true });
  if (malo) return { ok: false, error: "DATOS_INVALIDOS", detail: malo };

  const code = String(datos.code).trim().toUpperCase();
  if (db.prepare("SELECT 1 FROM operation_terms WHERE code = ?").get(code)) {
    return { ok: false, error: "CODIGO_EN_USO", code };
  }

  const campos = { code, name: String(datos.name).trim(), seeded: 0, created_by: userId };
  for (const c of Object.keys(PORCENTAJES)) if (datos[c] != null) campos[c] = datos[c];
  for (const c of TEXTOS) if (datos[c] != null && c !== "name") campos[c] = datos[c];
  if (datos.payment_term_days != null) campos.payment_term_days = Number(datos.payment_term_days);
  if (!campos.settlement_currency) campos.settlement_currency = "USD";

  const nombres = Object.keys(campos);
  const info = db.prepare(
    `INSERT INTO operation_terms (${nombres.join(",")})
     VALUES (${nombres.map(() => "?").join(",")})`).run(...nombres.map(n => campos[n]));

  // El aviso del plazo sale del servicio y no de la pantalla, por lo mismo que
  // los números: una pantalla que compare contra 90 y 120 por su cuenta es una
  // tercera copia de la respuesta C4 del dueño.
  const p = plazos.evaluarPlazo(campos.payment_term_days);
  return { ok: true, id: info.lastInsertRowid, code,
           ...(p ? { aviso: p.aviso, plazo: p } : {}) };
}

function actualizar(id, cambios = {}, userId = null, reason = null) {
  const previo = existente(id);
  if (!previo) return { ok: false, error: "NO_ENCONTRADO", id };

  // Se valida el estado FUSIONADO, no el cuerpo: cambiar solo el margen
  // objetivo tiene que validarse contra el mínimo que ya está guardado, porque
  // la coherencia es entre los dos.
  const fusionado = { ...previo, ...cambios, id };
  const malo = validar(fusionado);
  if (malo) return { ok: false, error: "DATOS_INVALIDOS", detail: malo };

  const permitidos = [...Object.keys(PORCENTAJES), ...TEXTOS,
                      "payment_term_days", "active"];
  const sets = [], vals = [], historia = [];
  for (const campo of permitidos) {
    if (cambios[campo] === undefined) continue;
    const antes = previo[campo];
    const despues = cambios[campo];
    if (String(antes ?? "") === String(despues ?? "")) continue;
    sets.push(`${campo} = ?`);
    vals.push(despues);
    historia.push([campo, antes, despues]);
  }
  // ─── GOS-179 · ESTA GUARDA IBA DESPUÉS, Y ASÍ NUNCA SE ALCANZABA ──────────
  //
  // El código NO se puede cambiar. Las cotizaciones y el historial lo
  // referencian por texto, y renombrarlo las dejaría apuntando a nada a cambio
  // de que la pantalla se leyera más bonito. Para eso está `name`.
  //
  // La comprobación estaba DEBAJO del `NADA_QUE_CAMBIAR`, y `code` no está en
  // `permitidos`, así que un PATCH que solo trae el código no produce ningún
  // `set`: la función se iba por «nada que cambiar» y no llegaba nunca acá.
  //
  // El efecto no era un hueco de seguridad —el código tampoco se cambiaba—
  // sino una respuesta que dice otra cosa: «nada que cambiar» hace pensar que
  // el renombre no hizo falta, cuando lo que pasó es que se rechazó. Y el caso
  // de renombrar A SECAS es el más probable de los dos.
  //
  // Es el mismo defecto de ORDEN que ya cerré en los soportes de caja menor y
  // en el dictamen veterinario: la guarda correcta, puesta después del camino
  // que se la come. Lo encontró una prueba que afirmaba el código exacto del
  // error en vez de solo que la respuesta fuera 400.
  if (cambios.code && String(cambios.code) !== String(previo.code)) {
    return { ok: false, error: "CODIGO_INMUTABLE",
             detail: `El código "${previo.code}" lo referencian las cotizaciones ` +
                     `y el historial. Cambie el nombre, que es el que se muestra.` };
  }

  if (!sets.length) return { ok: false, error: "NADA_QUE_CAMBIAR" };

  const insHist = db.prepare(`INSERT INTO operation_terms_history
    (terms_id, field, old_value, new_value, changed_by, reason) VALUES (?,?,?,?,?,?)`);

  db.transaction(() => {
    db.prepare(`UPDATE operation_terms SET ${sets.join(", ")},
                updated_by = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(...vals, userId, id);
    for (const [campo, antes, despues] of historia) {
      insHist.run(id, campo, antes == null ? null : String(antes),
                  despues == null ? null : String(despues), userId, reason);
    }
  })();

  const p = plazos.evaluarPlazo(fusionado.payment_term_days);
  return { ok: true, id, cambiados: historia.map(h => h[0]),
           ...(p ? { aviso: p.aviso, plazo: p } : {}) };
}

const historial = (id) => db.prepare(`
  SELECT h.*, u.name AS changed_by_name
    FROM operation_terms_history h
    LEFT JOIN users u ON u.id = h.changed_by
   WHERE h.terms_id = ? ORDER BY h.changed_at DESC, h.id DESC`).all(id);

module.exports = {
  listar, porCodigo, evaluarMargen, condicionesDeAnticipo,
  crear, actualizar, historial, validar,
};
