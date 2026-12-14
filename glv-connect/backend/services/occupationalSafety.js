"use strict";
// Cálculos y reglas de Seguridad y Salud en el Trabajo.
//
// Las fórmulas de los indicadores vienen del artículo 30 de la Resolución 0312
// de 2019. Se guardan numerador y denominador porque la auditoría pide poder
// rehacer el cálculo.

const db = require("../db/database");
const consecutivo = require("./consecutivo");
const fecha = require("../utils/fechaLocal");
const pii = require("../utils/piiCrypto");
// GOS-56 · El filtro de organización lo arma `tenantScope.filterFor`, que
// existe desde antes para esto. No se escribe la condición acá: es la lección
// de las siete copias de la condición de vigencia.
const tenant = require("./tenantScope");
// GOS-61 · El calendario de festivos, en un solo lugar.
const cal = require("./calendario");
const cifras = require("../utils/cifras");

const PERMIT_TYPES = ["ALTURAS", "ESPACIO_CONFINADO", "TRABAJO_CALIENTE", "ENERGIA_PELIGROSA"];
const EXAM_TYPES   = ["INGRESO", "PERIODICO", "EGRESO", "POST_INCAPACIDAD", "CAMBIO_OCUPACION"];
const PHVA         = ["PLANEAR", "HACER", "VERIFICAR", "ACTUAR"];

// Niveles de riesgo según GTC 45. El nivel de riesgo es NP × NC.
function gtc45({ nd, ne, nc }) {
  const ND = Number(nd), NE = Number(ne), NC = Number(nc);
  if (![ND, NE, NC].every(Number.isFinite)) return null;
  const np = ND * NE;
  const nr = np * NC;
  let level, acceptability;
  if (nr >= 600)      { level = "I";   acceptability = "NO_ACEPTABLE"; }
  else if (nr >= 150) { level = "II";  acceptability = "NO_ACEPTABLE_O_ACEPTABLE_CON_CONTROL"; }
  else if (nr >= 40)  { level = "III"; acceptability = "MEJORABLE"; }
  else                { level = "IV";  acceptability = "ACEPTABLE"; }
  return { np, nr, risk_level: level, acceptability };
}

// Un permiso de trabajo vence el mismo turno. No se reabre: se emite otro.
function permitStatus(permit, now = new Date()) {
  if (permit.status === "ANULADO") return "ANULADO";
  if (permit.status === "CERRADO") return "CERRADO";
  const until = permit.valid_until ? new Date(permit.valid_until.replace(" ", "T") + "Z") : null;
  if (until && now > until) return "VENCIDO";
  return "ABIERTO";
}

// Una medición que no se puede leer como número NO es una medición.
//
// Las comparaciones de abajo son numéricas, y JavaScript convierte el texto
// antes de comparar. `"20,9" < 19.5` no es falso porque el oxígeno esté bien:
// es falso porque la conversión da NaN y toda comparación con NaN es falsa.
// Resultado: una medición de oxígeno tecleada con coma decimal —que es como
// se escribe aquí— pasaba las DOS comprobaciones de rango y el permiso de
// espacio confinado se firmaba. Lo mismo con "1,5": un 1,5 % de oxígeno mata
// en segundos y el permiso salía ABIERTO sin un solo error.
//
// Esto no admite matices de negocio: si la cifra no se puede leer, no hay
// medición, y sin medición no se entra.
function medicionIlegible(v) {
  if (v === null || v === undefined) return false; // ausencia: la trata quien llama
  const n = Number(v);
  return !Number.isFinite(n);
}

// ─── GOS-246 · LA MEDICIÓN AMBIGUA, QUE `medicionIlegible` NO VEÍA ───────────
//
// `medicionIlegible` atrapa `"20,9"` porque `Number("20,9")` es NaN. NO atrapa
// `"1.500"`, porque `Number("1.500")` es 1,5: un número perfectamente finito,
// mil veces más chico que lo que quiso escribir quien lo tecleó.
//
// DÓNDE DUELE, Y POR QUÉ NO ES UN DETALLE DE FORMATO
//
// El H2S y el CO se miden en PARTES POR MILLÓN y sus cifras peligrosas están en
// los cientos y los miles. Una medición de H2S de 1.500 ppm —mortal en
// segundos— se guardaba como 1,5 ppm, que se lee como aire limpio. Y las dos
// columnas NO SE COMPROBABAN EN ABSOLUTO: `validatePermit` miraba el oxígeno y
// el LEL del espacio confinado, y nada más. El permiso salía ABIERTO.
//
// `leerMedicion` devuelve `{ ok, value }` con el número ya convertido, o el
// código del error para la lista que arma `validatePermit`. Se niega a adivinar
// en vez de elegir una lectura, que es lo único defendible cuando de la cifra
// depende si alguien entra a un tanque.
function leerMedicion(v, campo) {
  if (v === null || v === undefined || v === "") return { ok: true, value: null };
  if (cifras.numeroAmbiguo(v)) {
    return { ok: false, code: `${campo}_MEASUREMENT_AMBIGUOUS` };
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return { ok: false, code: `${campo}_MEASUREMENT_UNREADABLE` };
  if (n < 0) return { ok: false, code: `${campo}_MEASUREMENT_NEGATIVE` };
  return { ok: true, value: n };
}

// Las cinco mediciones de un permiso, leídas SIEMPRE y no según el tipo.
//
// Antes se comprobaban solo las del tipo que las exige, y eso deja dos agujeros
// a la vez: las que ningún tipo exige —H2S y CO— no se comprobaban nunca, y una
// medición cargada en un permiso de otro tipo entraba cruda y se MOSTRABA igual
// en la pantalla del permiso.
const MEDICIONES = {
  height_meters:  "HEIGHT",
  atmosphere_o2:  "OXYGEN",
  atmosphere_lel: "LEL",
  atmosphere_h2s: "H2S",
  atmosphere_co:  "CO",
};

function leerMediciones(body) {
  const vals = {}; const errors = [];
  for (const [campo, nombre] of Object.entries(MEDICIONES)) {
    const r = leerMedicion(body?.[campo], nombre);
    if (!r.ok) errors.push(r.code);
    else vals[campo] = r.value;
  }
  return { vals, errors };
}

// Un permiso de espacio confinado exige medición de atmósfera antes de entrar.
function validatePermit(body) {
  const errors = [];
  // GOS-246 · Las cinco mediciones se leen primero, para TODOS los tipos. Si
  // alguna es ambigua o ilegible el permiso no se emite: sin medición no se
  // entra, y una medición que no se puede leer no es una medición.
  errors.push(...leerMediciones(body).errors);
  if (!PERMIT_TYPES.includes(body.permit_type)) errors.push("INVALID_PERMIT_TYPE");
  if (!body.task) errors.push("TASK_REQUIRED");
  if (!body.valid_from || !body.valid_until) errors.push("VALIDITY_REQUIRED");
  if (body.valid_from && body.valid_until && body.valid_until <= body.valid_from) {
    errors.push("INVALID_VALIDITY_RANGE");
  }
  if (body.permit_type === "ESPACIO_CONFINADO") {
    if (body.atmosphere_o2 == null) errors.push("OXYGEN_MEASUREMENT_REQUIRED");
    else if (medicionIlegible(body.atmosphere_o2)) errors.push("OXYGEN_MEASUREMENT_UNREADABLE");
    else if (body.atmosphere_o2 < 19.5 || body.atmosphere_o2 > 23.5) errors.push("OXYGEN_OUT_OF_RANGE");
    if (body.atmosphere_lel != null && medicionIlegible(body.atmosphere_lel)) {
      errors.push("LEL_MEASUREMENT_UNREADABLE");
    } else if (body.atmosphere_lel != null && body.atmosphere_lel >= 10) errors.push("LEL_TOO_HIGH");
    if (!body.rescue_plan) errors.push("RESCUE_PLAN_REQUIRED");
  }
  if (body.permit_type === "ALTURAS") {
    if (body.height_meters == null) errors.push("HEIGHT_REQUIRED");
    else if (medicionIlegible(body.height_meters)) errors.push("HEIGHT_UNREADABLE");
    else if (body.height_meters < 1.5) errors.push("HEIGHT_BELOW_THRESHOLD");
    if (!body.rescue_plan) errors.push("RESCUE_PLAN_REQUIRED");
  }
  if (body.permit_type === "TRABAJO_CALIENTE" && !body.hot_work_guard) {
    errors.push("FIRE_GUARD_REQUIRED");
  }
  return errors;
}

// ─── Indicadores obligatorios (Resolución 0312, artículo 30) ─────────────────

function monthRange(period) {
  return { from: `${period}-01`, to: `${period}-31` };
}

function computeIndicators({ period, workers }, user = null) {
  if (!/^\d{4}-\d{2}$/.test(String(period || ""))) return { ok: false, error: "INVALID_PERIOD" };
  const n = Number(workers);
  if (!(n > 0)) return { ok: false, error: "WORKERS_REQUIRED" };

  const { from, to } = monthRange(period);
  // GOS-56 · Los accidentes del período son de UNA empresa. Sin el filtro, la
  // tasa de accidentalidad de una mezclaría los accidentes de la otra, y ese
  // indicador se reporta a la ARL y al Ministerio.
  const f = tenant.filterFor(user);
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const rows = db.prepare(`SELECT incident_type, lost_days, charged_days FROM sst_incidents
    WHERE date(occurred_at) BETWEEN ? AND ? AND ${f.sql || "1=1"}`)
    .all(from, to, ...(f.args || []));

  const accidents = rows.filter(r => r.incident_type === "ACCIDENTE");
  const lostDays = accidents.reduce((s, r) => s + (r.lost_days || 0), 0);
  const chargedDays = accidents.reduce((s, r) => s + (r.charged_days || 0), 0);

  const frecuencia = Number((accidents.length / n * 100).toFixed(4));
  const severidad  = Number(((lostDays + chargedDays) / n * 100).toFixed(4));

  return {
    ok: true, period, workers: n,
    frecuencia:  { numerator: accidents.length, denominator: n, result: frecuencia },
    severidad:   { numerator: lostDays + chargedDays, denominator: n, result: severidad },
    accidentes:  accidents.length,
    dias_perdidos: lostDays,
    dias_cargados: chargedDays,
  };
}

// ─── Plan anual ──────────────────────────────────────────────────────────────

// El avance pondera por peso y solo cuenta lo ejecutado con evidencia.
// Sin evidencia, la actividad no suma: es lo que revisa la inspección.
// GOS-56 · El alcance de una tabla HIJA entra por el padre.
//
// `sst_plan_activities` no tiene columna de organización —su alcance viene de
// `sst_annual_plans` por la clave externa— así que la condición va como EXISTS
// sobre el padre.
//
// El llamador YA trae el plan con el filtro puesto, así que esto no cambia
// ningún resultado hoy. Lo que hace es que deje de depender de que el llamador
// se acuerde: si mañana alguien llama a esta función con un `planId` de otra
// empresa, no devuelve nada en vez de devolver su avance.
//
// Preferí esto a subir el trinquete de deuda heredada. Es la cuarta vez que me
// niego a subirlo, y la cuarta vez el arreglo salió más corto que el argumento.
function planProgress(planId, asOf = fecha.hoy(), user = null) {
  const f = tenant.filterFor(user, { alias: "p" });
  if (!f.ok) return { total: 0, programadas: 0, ejecutadas: 0, avance_pct: null, sin_evidencia: 0 };
  const acts = db.prepare(`SELECT a.* FROM sst_plan_activities a
     WHERE a.plan_id = ?
       AND EXISTS (SELECT 1 FROM sst_annual_plans p
                    WHERE p.id = a.plan_id AND ${f.sql || "1=1"})`)
    .all(planId, ...(f.args || []));
  if (!acts.length) return { total: 0, programadas: 0, ejecutadas: 0, avance_pct: null, sin_evidencia: 0 };

  const due = acts.filter(a => !a.planned_date || a.planned_date <= asOf);
  const done = due.filter(a => a.status === "EJECUTADA" && a.evidence_ref);
  const sinEvidencia = due.filter(a => a.status === "EJECUTADA" && !a.evidence_ref).length;

  const pesoDue  = due.reduce((s, a) => s + (a.weight || 1), 0);
  const pesoDone = done.reduce((s, a) => s + (a.weight || 1), 0);

  const byPhva = {};
  for (const f of PHVA) {
    const sub = acts.filter(a => a.phva === f);
    byPhva[f] = { total: sub.length, ejecutadas: sub.filter(a => a.status === "EJECUTADA").length };
  }

  return {
    total: acts.length,
    programadas: due.length,
    ejecutadas: done.length,
    sin_evidencia: sinEvidencia,
    avance_pct: pesoDue > 0 ? Number((pesoDone / pesoDue * 100).toFixed(1)) : null,
    por_fase: byPhva,
    vencidas: due.filter(a => a.status !== "EJECUTADA" && a.planned_date && a.planned_date < asOf).length,
  };
}

// ─── Autoevaluación de estándares mínimos ────────────────────────────────────

// La calificación es la suma de lo obtenido sobre 100. Igual o menor a 85
// obliga plan de mejoramiento; menor a 60 es calificación crítica.
// La misma mecánica para los ítems de la autoevaluación, que son hijos de
// `sst_self_assessments`.
function assessmentScore(assessmentId, user = null) {
  const f = tenant.filterFor(user, { alias: "s" });
  if (!f.ok) return { total: null, rating: null, items: 0 };
  const items = db.prepare(
    `SELECT i.max_score, i.obtained, i.complies
       FROM sst_self_assessment_items i
      WHERE i.assessment_id = ?
        AND EXISTS (SELECT 1 FROM sst_self_assessments s
                     WHERE s.id = i.assessment_id AND ${f.sql || "1=1"})`)
    .all(assessmentId, ...(f.args || []));
  if (!items.length) return { total: null, rating: null, items: 0 };

  const max = items.reduce((s, i) => s + i.max_score, 0);
  const got = items.reduce((s, i) => s + i.obtained, 0);
  const total = Number(got.toFixed(2));

  let rating;
  if (total >= 86)      rating = "ACEPTABLE";
  else if (total >= 61) rating = "MODERADAMENTE_ACEPTABLE";
  else                  rating = "CRITICO";

  return {
    total, max_possible: Number(max.toFixed(2)), rating, items: items.length,
    requires_improvement_plan: total <= 85,
    no_cumple: items.filter(i => i.complies === "NO").length,
  };
}

// ─── Vencimientos ────────────────────────────────────────────────────────────

// Lo que vence y hay que avisar: exámenes médicos y permisos abiertos.
// ─── GOS-52 · El reporte del accidente a la ARL ──────────────────────────────
//
// EL DEFECTO
//
// `POST /sst/incidents` responde con «El reporte a la aseguradora de riesgos
// laborales vence en 2 días hábiles», y `sst_incidents` tiene las tres columnas
// para cerrar ese ciclo: `furat_sent`, `furat_sent_at` y `furat_reference`.
//
// Las tres aparecían UNA sola vez en todo el repositorio: en el CREATE TABLE.
// No había forma de decir «ya lo envié», ni de listar los que faltan, y
// `furat_sent` quedaba en 0 para siempre.
//
// O sea: el sistema avisaba de un plazo legal y no tenía dónde registrar que se
// cumplió. El aviso salía y no servía para nada, porque al día siguiente nadie
// podía saber cuáles ya se habían reportado.
//
// LA FECHA DE VENCIMIENTO, QUE YA SE PUEDE CALCULAR (GOS-61)
//
// El plazo son DOS DÍAS HÁBILES. GOS-52 dejó acá una pregunta para el dueño
// —«¿se carga el calendario de festivos?»— porque sin él solo se podían contar
// días CORRIDOS, y afirmar un vencimiento legal con días corridos se equivoca
// hacia el lado peligroso: diría que el plazo venció cuando todavía quedaba.
//
// El dueño contestó: «Si, cárgalo completo para tener fechas claras». El
// calendario existe ahora, calculado con la Ley 51 de 1983 y la Pascua, así que
// el plazo se calcula exacto por `services/calendario.js`.
//
// Se siguen informando los días corridos AL LADO del vencimiento, porque es lo
// que ordena por urgencia y porque es comprobable a ojo: si un día el
// calendario se rompiera, un vencimiento anterior al accidente se vería.

// Los tipos que sí se reportan en FURAT. El FURAT es el Formato Único de
// Reporte de ACCIDENTE de Trabajo: un «incidente» sin lesión no se reporta ahí.
//
// Se AVISA en vez de bloquear: el alcance exacto es regulatorio y no tengo la
// norma a la vista para afirmarlo. Si alguien reporta un incidente, se registra
// y se le dice que revise si correspondía; bloquear por una regla que no puedo
// citar sería peor.
// El plazo legal del FURAT: dos días HÁBILES desde el accidente (Decreto 1072
// de 2015). Está acá como constante y no escrito en cada cuenta, porque un
// plazo legal repetido a mano es un plazo que se corrige en un solo lugar.
const PLAZO_FURAT_HABILES = 2;

const TIPOS_REPORTABLES_FURAT = ["ACCIDENTE", "ACCIDENTE_MORTAL", "ENFERMEDAD_LABORAL"];

function registrarFurat({ incidentId, reference, sentAt = null }, userId = null, user = null) {
  // GOS-56 · El accidente tiene que ser de la empresa de quien reporta. Sin
  // esto, reportar el accidente de otra empresa a la ARL con la referencia de
  // uno deja a las dos sin poder demostrar su propio reporte.
  const f = tenant.filterFor(user || (userId ? { id: userId } : null));
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const inc = db.prepare(
    `SELECT * FROM sst_incidents WHERE id = ? AND ${f.sql || "1=1"}`)
    .get(incidentId, ...(f.args || []));
  if (!inc) return { ok: false, error: "INCIDENTE_NO_EXISTE", incident_id: incidentId };

  if (!reference) {
    return { ok: false, error: "REFERENCIA_REQUERIDA",
             detail: "Sin el número con el que la ARL recibió el reporte, decir " +
                     "que se envió no se puede demostrar ante nadie. Es el dato " +
                     "que pide un inspector." };
  }

  if (inc.furat_sent) {
    return { ok: false, error: "YA_REPORTADO", furat_reference: inc.furat_reference,
             furat_sent_at: inc.furat_sent_at,
             detail: `Este accidente ya se reportó con la referencia ` +
                     `${inc.furat_reference}. Un segundo reporte del mismo hecho ` +
                     `no reemplaza al primero: si hubo corrección, va con la ARL.` };
  }

  const cuando = sentAt || fecha.hoy();
  // La fila ya se trajo con el filtro de organización, pero el UPDATE se acota
  // igual: es barato y protege de que alguien quite el SELECT de arriba.
  db.prepare(`UPDATE sst_incidents
     SET furat_sent = 1, furat_sent_at = ?, furat_reference = ?
   WHERE id = ? AND ${f.sql || "1=1"}`)
    .run(cuando, String(reference).trim(), incidentId, ...(f.args || []));

  // GOS-61 · Si el envío entró en plazo o no. Es el dato que pide un inspector
  // y el que decide si hay que explicar un retraso, y se GUARDA calculado en la
  // respuesta en vez de dejar que cada pantalla lo reste a su manera.
  const diaDelHecho = fecha.diaLocalDe(inc.occurred_at);
  const venceEl = cal.sumarHabiles(diaDelHecho, PLAZO_FURAT_HABILES);
  const salida = { ok: true, id: incidentId, furat_reference: String(reference).trim(),
                   furat_sent_at: cuando,
                   dias_corridos: fecha.diasEntre(inc.occurred_at, cuando),
                   vence_el: venceEl,
                   en_plazo: venceEl ? cuando <= venceEl : null };

  if (salida.en_plazo === false) {
    // No se bloquea: el reporte tardío hay que registrarlo igual —peor es no
    // tenerlo—. Pero se dice, porque un reporte fuera de plazo que nadie
    // señaló es el que aparece en una inspección sin explicación preparada.
    salida.aviso_plazo =
      `El plazo legal eran dos días hábiles y vencía el ${venceEl}. Este ` +
      `reporte se registra con fecha ${cuando}, fuera de plazo. Queda ` +
      `registrado así: si la ARL lo recibió antes, corrija la fecha de envío.`;
  }

  if (!TIPOS_REPORTABLES_FURAT.includes(inc.incident_type)) {
    salida.aviso = `Este hecho está registrado como ${inc.incident_type}, y el ` +
      `FURAT es el reporte de un ACCIDENTE de trabajo. Se deja registrado el ` +
      `envío, pero revise si correspondía reportarlo o si el tipo del hecho ` +
      `está mal clasificado.`;
  }
  return salida;
}

// Los accidentes que todavía no se han reportado a la ARL, del más viejo al más
// nuevo. Es la pregunta que hace quien tiene que ponerse al día, y no se podía
// hacer.
function furatPendientes(user = null) {
  const hoy = fecha.hoy();
  const f = tenant.filterFor(user);
  if (!f.ok) return [];
  return db.prepare(`SELECT id, incident_code, incident_type, occurred_at, reported_at
     FROM sst_incidents
    WHERE furat_sent = 0 AND incident_type IN (${
      TIPOS_REPORTABLES_FURAT.map(() => "?").join(",")})
      AND ${f.sql || "1=1"}
    ORDER BY occurred_at`).all(...TIPOS_REPORTABLES_FURAT, ...(f.args || []))
    .map(i => {
      // GOS-61 · Dos días HÁBILES desde el accidente, con el calendario de
      // festivos de Colombia. Ya no son días corridos con una nota que avisaba
      // de su propia imprecisión.
      const dia = fecha.diaLocalDe(i.occurred_at);
      const vence = cal.sumarHabiles(dia, PLAZO_FURAT_HABILES);
      return {
        ...i,
        dias_corridos: fecha.diasEntre(i.occurred_at, hoy),
        vence_el: vence,
        // Negativo = se pasó el plazo. Se dice en días hábiles, que es la
        // unidad del plazo: «lleva 6 días» no significa nada si cuatro fueron
        // festivos de Semana Santa.
        // `habilesEntre` solo cuenta hacia adelante, así que si el plazo ya
        // pasó se cuenta al revés y se devuelve en negativo.
        habiles_restantes: !vence ? null
          : vence >= hoy ? cal.habilesEntre(hoy, vence)
          : -cal.habilesEntre(vence, hoy),
        vencido: vence ? vence < hoy : null,
      };
    });
}

function upcomingExpirations(days = 30, user = null) {
  // GOS-45 · Los tres valores de este tablero salían del reloj del servidor,
  // que es UTC, y la operación está en Bogotá (UTC−5) y en Brasil (UTC−3).
  //
  // Lo que eso hacía, de 19:00 a medianoche de Bogotá:
  //
  //   - un examen médico que vencía hoy aparecía como VENCIDO un día antes;
  //   - un permiso de trabajo en altura que vencía a las 14:00 seguía saliendo
  //     como VIGENTE hasta las 19:00, y de ese dato depende que alguien suba;
  //   - la ventana de «qué vence en 30 días» se corría un día.
  //
  // Los permisos se comparan contra el INSTANTE y los exámenes contra el DÍA,
  // porque un permiso de altura se da por horas y un examen médico vence el
  // día que dice: «vence el 7» quiere decir que el 7 todavía vale. Esa
  // distinción la hace `fecha.vencido`, no cada llamador.
  const limite = new Date(Date.now() + days * 86400000);
  const limit = fecha.diaLocalDe(limite.toISOString());

  // GOS-56 · Un examen médico y un permiso de trabajo son de UNA empresa.
  const f = tenant.filterFor(user);
  if (!f.ok) return { examenes: [], permisos_abiertos: [] };
  const condSql = f.sql || "1=1";
  const args = f.args || [];

  return {
    // GOS-49 · `person_name` viene cifrado de la tabla y se descifra acá.
    //
    // `pii.decrypt` devuelve el valor tal cual si no tiene forma de texto
    // cifrado, así que las filas que ya estaban en claro siguen leyéndose.
    // Es lo que permite poner el cifrado sin migrar la base.
    examenes: db.prepare(`SELECT exam_code, person_name, exam_type, valid_until
      FROM sst_medical_exams
      WHERE valid_until IS NOT NULL AND valid_until <= ? AND ${condSql}
      ORDER BY valid_until`).all(limit, ...args)
      .map(e => ({ ...e, person_name: pii.decrypt(e.person_name),
                   vencido: fecha.vencido(e.valid_until) })),
    permisos_abiertos: db.prepare(`SELECT permit_number, permit_type, task, valid_until
      FROM sst_work_permits WHERE status = 'ABIERTO' AND ${condSql}
      ORDER BY valid_until`).all(...args)
      .map(p => ({ ...p, vencido: fecha.vencido(p.valid_until) })),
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
// GOS-126 · `organizationId` opcional: dos empresas del grupo no comparten
// numeración. El llamador lo pasa porque es quien sabe de quién es la petición;
// este módulo no sabe quién pregunta, y adivinarlo sería magia que después
// nadie puede explicar. Sin empresa, la serie queda como estaba.
function nextCode(prefix, table, column, organizationId = null) {
  return consecutivo.porPrefijoYAnio(prefix, table, column, 4, { organizationId });
}

// ─── Firma electrónica ───────────────────────────────────────────────────────

// ─── GOS-51 · Acá vivía `signDocument`, y se borró ──────────────────────────
//
// Era el firmante VIEJO, con el defecto que GOS-38 cerró adentro: recibía
// `signerName` y `signerRole` TAL COMO VENÍAN del cuerpo de la petición, y
// `userId` era opcional. Con eso cualquiera firmaba un permiso de trabajo en
// alturas como «Juan Pérez, DIRECTOR» sin ser Juan Pérez ni director, y en un
// permiso de alturas la firma es lo único que separa a alguien de subirse a un
// andamio.
//
// GOS-38 arregló el camino REAL —`routes/sst.js` llama a `firmas.firmar`, que
// lee la identidad de la base por el id del usuario autenticado y exige volver
// a escribir la contraseña— y dejó esta función exportada, sin ruta, y con dos
// pruebas que la ejercitaban. O sea: código muerto con el defecto dentro, y
// «probado», que es lo que lo hacía parecer vivo.
//
// Lo encontró `tests/servicio-sin-camino.test.js`, que busca funciones
// exportadas que solo las pruebas alcanzan. Es la misma forma del `VIGENTE`
// muerto que se borró en `services/authority.js`: un fragmento sin usar con el
// defecto adentro es lo que el próximo copia y pega.
//
// Se borra en vez de dejarse: mientras esté exportada, montarle una ruta
// reintroduce el agujero en una línea.
// ─── GOS-434 · Y acá vivía `signaturesOf`, por la misma razón ───────────────
//
// Era la SEGUNDA función que leía `sig_signatures`, con una lista de columnas
// escrita a mano que OMITÍA `revoked_at`, `user_id` y `role_verified`. La otra
// —`firmas.firmasDe`— devuelve `s.*` más el nombre del usuario, así que las dos
// leían la misma tabla y NO decían lo mismo.
//
// GOS-38 arregló la ruta genérica de firmas para que usara la buena, y dejó el
// comentario diciendo que la brecha quedaba cerrada. Quedó cerrada en UNO de
// tres sitios: `GET /sst/permits` y `GET /sst/ppe` seguían usando ésta.
//
// Medido por la ruta real antes de tocar nada: un permiso de ALTURAS con la
// firma ANULADA devolvía la firma como si valiera, sin una sola señal. En un
// permiso de alturas la firma es lo único que separa a alguien de subirse a un
// andamio —lo dice el comentario de GOS-51, doce líneas más arriba, sobre el
// firmante viejo que se borró por este mismo motivo—.
//
// Se borra en vez de corregirse, igual que aquél: mientras esté exportada,
// montarle una ruta reintroduce el defecto en una línea. Las firmas se leen por
// `firmas.firmasDe` y por ninguna otra parte; si hace falta otra columna, se
// agrega allí. Trinquete en `tests/firma-anulada-se-ve-anulada.test.js`.

module.exports = {
  PERMIT_TYPES, EXAM_TYPES, PHVA,
  gtc45, permitStatus, validatePermit, leerMediciones, MEDICIONES,
  computeIndicators, planProgress, assessmentScore, upcomingExpirations,
  nextCode,
  registrarFurat, furatPendientes, TIPOS_REPORTABLES_FURAT,
};
