"use strict";
// GOS-227 · P4 · Asignar a cada persona su cargo del catálogo.
//
// EL PROBLEMA, EN UNA LÍNEA
//
// Ninguna persona tiene cargo del catálogo asignado: lo tienen como TEXTO
// LIBRE escrito a mano. Y el costo de personal se calcula por cargo, así que
// el total de la nómina sale en CERO y el sistema lo marca como «piso, no
// nómina». No es un defecto del cálculo: es que falta el dato.
//
// EL DUEÑO CONTESTÓ P4: «está bien, si deben asignarse». Entonces hay que
// asignarlos, y la pregunta es CÓMO.
//
// ─── LO QUE NO HAGO, Y POR QUÉ ──────────────────────────────────────────────
//
// No los empareja el sistema por parecido de texto. Con seis cargos escritos a
// mano el parecido acierta casi siempre y **falla en silencio**, y el precio de
// ese fallo es el salario de un cargo asignado a la persona equivocada —que
// después se paga, se contabiliza y se declara—.
//
// ─── LO QUE SÍ HAGO, Y DÓNDE ESTÁ LA RAYA ───────────────────────────────────
//
// El sistema SUGIERE, y solo cuando el texto libre y el nombre del cargo son
// LA MISMA CADENA una vez normalizada: minúsculas, sin tildes, sin signos y
// sin espacios de más. Eso no es parecido: es el mismo texto escrito distinto.
// «Jefe de Operaciones » y «jefe de operaciones» son la misma cosa; «Jefe de
// Operaciones Portuarias» NO es «Jefe de Operaciones», y ahí el sistema no
// sugiere nada y la persona elige.
//
// Y la sugerencia NUNCA se aplica sola: exige un clic por persona. La media
// hora del dueño se vuelve cinco minutos y la decisión sigue siendo de un
// humano, que es lo que había que conservar.

const db = require("../db/database");
const tenant = require("./tenantScope");
const fecha = require("../utils/fechaLocal");

function fail(error, detail) { return { ok: false, error, detail }; }

// La normalización que define «el mismo texto escrito distinto». Deliberadamente
// conservadora: lo que quita son diferencias de escritura, no de significado.
function normalizar(t) {
  return String(t ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")  // tildes
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]+/g, " ")                      // signos
    .replace(/\s+/g, " ")
    .trim();
}

function panel(userId) {
  if (!userId) {
    return fail("USUARIO_REQUERIDO",
      "Asignar cargos es un acto con autor: de esto depende lo que cada " +
      "persona puede hacer y cuánto cuesta.");
  }
  const s = tenant.scope({ id: userId });
  if (!s.ok) return fail(s.error, s.detail);

  // El alcance de empresa, igual que en el resto del sistema: nadie asigna
  // cargos a la gente de otra empresa del grupo.
  const f = tenant.filterFor({ id: userId });
  const sql = f.ok ? (f.sql || "1=1") : "1=1";
  const args = f.ok ? (f.args || []) : [];

  const personas = db.prepare(`SELECT id, username, name, role, position, position_id,
      organization_id
    FROM users WHERE active = 1 AND ${sql} ORDER BY name`).all(...args);

  const cargos = db.prepare(`SELECT id, code, name, area, default_role
    FROM positions WHERE active = 1 ORDER BY name`).all();

  // Qué cargos tienen salario costeado PARA ESTA EMPRESA. Es lo que decide si
  // asignar a alguien mueve el total de la nómina o no, y por eso se muestra:
  // asignar diez personas a cargos sin costear deja el total igual en cero y
  // parecería que el sistema no funciona.
  const costeados = new Map();
  if (s.organizationId != null) {
    // La vigencia NO se compara contra el reloj del servidor: corre en UTC y la
    // operación está en Bogotá y en Brasil, así que cinco horas de cada día el
    // servidor ya cree que es mañana — y un salario que arranca hoy aparecería
    // vigente desde anoche. Lo marcó la detectora del reloj, que este
    // repositorio tiene precisamente porque el defecto volvió varias veces.
    for (const r of db.prepare(`SELECT position_id, monthly_minor, currency, risk_class
        FROM pr_position_salaries
        WHERE organization_id = ? AND ${fecha.vigenteSql()}`)
        .all(s.organizationId)) {
      costeados.set(r.position_id, r);
    }
  }

  // El índice de nombres normalizados. Si DOS cargos normalizan igual, ninguno
  // se sugiere: una sugerencia ambigua es peor que ninguna, porque el clic de
  // confirmación la vuelve una decisión sin que nadie haya decidido.
  const porNombre = new Map();
  const ambiguos = new Set();
  for (const c of cargos) {
    const k = normalizar(c.name);
    if (porNombre.has(k)) ambiguos.add(k);
    porNombre.set(k, c);
  }

  const filas = personas.map(p => {
    const actual = p.position_id
      ? cargos.find(c => c.id === p.position_id) || null : null;
    const k = normalizar(p.position);
    const candidato = k && !ambiguos.has(k) ? porNombre.get(k) || null : null;

    return {
      id: p.id, username: p.username, name: p.name, role: p.role,
      texto_libre: p.position || null,
      position_id: p.position_id || null,
      cargo_actual: actual ? { id: actual.id, code: actual.code, name: actual.name } : null,
      // La sugerencia solo existe cuando el texto normaliza EXACTO contra un
      // cargo, y solo si la persona todavía no tiene cargo asignado.
      sugerencia: !p.position_id && candidato
        ? { id: candidato.id, code: candidato.code, name: candidato.name,
            motivo: "El texto libre y el nombre del cargo son el mismo texto " +
                    "escrito distinto (sin tildes, sin signos, sin mayúsculas)." }
        : null,
      // Y se dice POR QUÉ no hay sugerencia, que es lo que evita que alguien
      // crea que el sistema no la buscó.
      sin_sugerencia: p.position_id ? null
        : !k ? "La persona no tiene cargo escrito a mano, así que no hay de dónde partir."
        : ambiguos.has(k) ? "Hay más de un cargo del catálogo con ese mismo nombre: " +
            "una sugerencia ambigua convertida en clic es una decisión que nadie tomó."
        : "El texto libre no coincide exactamente con ningún cargo del catálogo: " +
          `'${p.position}'. Elíjalo a mano — emparejar por parecido es cómo se le ` +
          `asigna a alguien el salario de otro cargo.`,
      costeado: !!(p.position_id && costeados.has(p.position_id)),
    };
  });

  const sinCargo = filas.filter(r => !r.position_id);

  return { ok: true,
    personas: filas,
    cargos: cargos.map(c => ({ ...c,
      costeado: costeados.has(c.id),
      // La clase de riesgo de ARL la decide quien contrata, por contrato, y el
      // dueño lo resolvió así en B1. Un cargo costeado sin clase sale con el
      // costo incompleto, y acá se ve antes de asignar a nadie.
      risk_class: costeados.get(c.id)?.risk_class ?? null,
      sin_clase_de_riesgo: costeados.has(c.id) && !costeados.get(c.id).risk_class,
    })),
    total: filas.length,
    sin_cargo: sinCargo.length,
    con_sugerencia: filas.filter(r => r.sugerencia).length,
    cargos_costeados: costeados.size,
    // El aviso nombra la consecuencia, no el conteo: «faltan 8» no dice qué
    // deja de funcionar.
    aviso: sinCargo.length
      ? `${sinCargo.length} de ${filas.length} personas activas no tienen cargo ` +
        `del catálogo. El costo de personal se calcula POR CARGO, así que ` +
        `mientras falten el total de la nómina sale en cero y el sistema lo ` +
        `marca como «piso, no nómina»: no es un error del cálculo, es que falta ` +
        `el dato.`
      : costeados.size === 0
        ? "Todas las personas tienen cargo, y ningún cargo tiene salario " +
          "costeado para esta empresa: el total seguirá en cero hasta que los " +
          "cargos tengan salario."
        : null };
}

module.exports = { normalizar, panel };
