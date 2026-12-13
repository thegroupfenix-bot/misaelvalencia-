"use strict";
// Sanidad y bienestar animal.
//
// Dos decisiones de diseño que vienen de que GOS se usa en varios países:
//
//   Ninguna cifra regulatoria vive en el código. Densidades, tiempos de viaje
//   y documentos exigidos salen de tablas con vigencia y fuente citada. El
//   reglamento europeo es la base y cada país la sustituye con lo suyo.
//
//   Las cifras sembradas vienen marcadas como no verificadas. Antes de usarlas
//   como regla que bloquea un embarque hay que confirmarlas contra el texto
//   oficial, porque las versiones consolidadas difieren entre sí.

const db = require("../db/database");
const consecutivo = require("./consecutivo");
const fecha = require("../utils/fechaLocal");
const cifras = require("../utils/cifras");
// GOS-62 · La tarjeta profesional registrada y verificada, en vez de un número
// tecleado en cada dictamen.
const credenciales = require("./credentials");
const tenant = require("./tenantScope");

// GOS-74 · El alcance por empresa del lote. Este servicio recibe el ID del
// usuario y no la petición, igual que `controlTower` y `portOperations`: misma
// forma `{ sql, params }` y mismo `1=1` cuando no hay id, porque devolver «no
// hay nada» ante una llamada sin usuario convertiría un defecto de llamada en
// datos desaparecidos.
const filtroDeUsuario = tenant.filtroDeUsuario;

const UNFIT_REASONS = [
  "PRENEZ_AVANZADA", "PARTO_RECIENTE", "CRIA_OMBLIGO_NO_CICATRIZADO", "COJERA",
  "HERIDA_ABIERTA", "PROLAPSO", "DEBILIDAD_CAQUEXIA", "ENFERMEDAD_EVIDENTE",
  "DESHIDRATACION", "CEGUERA_BILATERAL", "ASTA_FRACTURADA", "SIN_IDENTIFICACION", "OTRO",
];

// ─── GOS-199 · LOS TIPOS DE PARADA, QUE VIVÍAN EN LA PANTALLA ───────────────
//
// `registrarParada` aceptaba cualquier texto como tipo de parada —hacía
// `String(stopKind).toUpperCase()` y nada más— y la pantalla que construí tenía
// la lista ESCRITA A MANO. O sea el defecto completo de GOS-50 otra vez: una
// pantalla ofreciendo valores que el servidor no reconoce, y un servidor que los
// guarda sin disparar ninguna regla ni entrar en ningún conteo.
//
// Lo marcó la detectora de listas cerradas. No la exenté: la lista vive acá, se
// expone por `GET /livestock/stop-kinds` igual que las causas de no aptitud, y
// se VALIDA. Una lista que no valida no sirve para nada.
//
// `OTRO` está a propósito para que ninguna parada real quede sin poder
// anotarse —el detalle va en las observaciones—, que es lo mismo que hace la
// lista de causas de no aptitud.
const STOP_KINDS = ["DESCANSO", "CONTROL_AUTORIDAD", "COMBUSTIBLE", "SANIDAD",
                    "TRANSBORDO", "OTRO"];

// Ítems del alistamiento del vehículo. Los bloqueantes impiden cargar.
const READINESS_ITEMS = [
  { code: "PISO_SANO",       label: "Piso sano, sin perforaciones ni tablas flojas", severity: "BLOQUEANTE" },
  { code: "ANTIDESLIZANTE",  label: "Superficie antideslizante sin zonas lisas",     severity: "BLOQUEANTE" },
  { code: "ALTURA_LIBRE",    label: "Altura libre para el animal más alto de pie",   severity: "BLOQUEANTE" },
  { code: "VENTILACION",     label: "Aberturas de ventilación operativas",           severity: "BLOQUEANTE" },
  { code: "DIVISIONES",      label: "Divisiones internas aseguradas y graduables",   severity: "MAYOR" },
  { code: "RAMPA",           label: "Rampa con antideslizante y barandas completas", severity: "BLOQUEANTE" },
  { code: "PUERTAS_SEGUROS", label: "Puertas y seguros traban y no se abren solos",  severity: "BLOQUEANTE" },
  { code: "SIN_CORTANTES",   label: "Sin bordes cortantes ni tornillos salientes",   severity: "BLOQUEANTE" },
  { code: "LIMPIEZA",        label: "Lavado y desinfección previos registrados",     severity: "BLOQUEANTE" },
  { code: "CERT_LAVADO",     label: "Certificado de lavado y desinfección vigente",  severity: "BLOQUEANTE" },
  { code: "CAMA",            label: "Cama o material absorbente suficiente",         severity: "MAYOR" },
  { code: "CONTINGENCIA",    label: "Agua, bebederos, botiquín y elementos de apoyo",severity: "MAYOR" },
  { code: "PRECINTOS",       label: "Precintos disponibles cuando se exijan",        severity: "MENOR" },
];

const round = (n, d = 2) => Number(Number(n).toFixed(d));

// ─── Perfil regulatorio ──────────────────────────────────────────────────────

// Devuelve el perfil vigente de un país, o la base si no hay uno propio.
//
// ─── GOS-195 · EL DÍA SALE DE LA OPERACIÓN, NO DEL RELOJ DEL PROCESO ────────
//
// El valor por omisión era `new Date().toISOString().slice(0, 10)`, que es UTC.
// Entre las 19:00 y la medianoche de Bogotá eso ya es MAÑANA, así que durante
// cinco horas de cada día el perfil que se aplicaba era el que empieza mañana
// —o se dejaba de aplicar el que vence hoy—.
//
// Y de este perfil cuelga lo que decide la carga de animales vivos: la densidad
// permitida por cabeza y los límites de viaje. Un perfil equivocado no se ve en
// ninguna pantalla: devuelve un número plausible.
//
// EL CONTRASTE ESTABA EN EL MISMO ARCHIVO. `densityRule`, dos funciones más
// abajo, ya usaba `fecha.hoy()` y `fecha.diaDeVigenciaSql`. Misma pregunta
// —¿qué regla rige hoy?— y dos relojes distintos a quince líneas de distancia.
// Así se ve este defecto cuando sobrevive a un arreglo: no es que nadie lo
// supiera, es que se arregló una función y no la de al lado.
function profileFor(countryCode, onDate = fecha.hoy()) {
  const own = db.prepare(`SELECT * FROM reg_profiles
    WHERE country_code = ? AND effective_from <= ?
      AND (effective_to IS NULL OR effective_to >= ?)
    ORDER BY effective_from DESC LIMIT 1`).get(countryCode, onDate, onDate);
  if (own) return { ...own, scope: "PAIS" };
  const base = db.prepare("SELECT * FROM reg_profiles WHERE country_code = 'EU'").get();
  return base ? { ...base, scope: "BASE", fallback_reason:
    `Sin perfil propio para ${countryCode}: se usa el reglamento base.` } : null;
}

// ─── Densidad de carga ───────────────────────────────────────────────────────

function densityRule({ speciesFamily, weightKg, scope = "BASE", mode = "TERRESTRE" }) {
  const w = Number(weightKg);
  const rows = db.prepare(`SELECT * FROM reg_density_rules
    WHERE profile_scope = ? AND species_family = ? AND transport_mode = ?
      AND (effective_to IS NULL OR ${fecha.diaDeVigenciaSql('effective_to')} >= '${fecha.hoy()}')
    ORDER BY weight_from_kg`).all(scope, speciesFamily, mode);
  if (!rows.length) return null;
  return rows.find(r =>
    (r.weight_from_kg == null || w >= r.weight_from_kg) &&
    (r.weight_to_kg == null || w <= r.weight_to_kg)) || rows[rows.length - 1];
}

// Capacidad de un vehículo. El factor climático aumenta el espacio por animal:
// con calor o viaje largo la norma permite ampliarlo hasta un 20 %.
function vehicleCapacity({ usableAreaM2, speciesFamily, weightKg, climateFactor = 0,
                           scope = "BASE", mode = "TERRESTRE" }) {
  const area = Number(usableAreaM2);
  if (!(area > 0)) return { ok: false, error: "USABLE_AREA_REQUIRED" };

  const rule = densityRule({ speciesFamily, weightKg, scope, mode });
  if (!rule) return { ok: false, error: "NO_DENSITY_RULE",
    detail: `Sin regla de densidad para ${speciesFamily} en modo ${mode}.` };

  const factor = 1 + (Number(climateFactor) || 0);
  const perHeadMin = round(rule.m2_min * factor, 4);
  const perHeadMax = round(rule.m2_max * factor, 4);

  return {
    ok: true,
    category: rule.category,
    m2_per_head_min: perHeadMin,
    m2_per_head_max: perHeadMax,
    capacity_max: Math.floor(area / perHeadMin),
    capacity_recommended: Math.floor(area / perHeadMax),
    source: rule.source_citation,
    verified: !!rule.verified,
    warning: rule.verified ? null
      : "Cifra sin verificar contra el texto oficial: confírmela antes de usarla como regla que bloquee un embarque.",
  };
}

// Valida que un lote no exceda la densidad permitida.
function checkStocking({ headCount, usableAreaM2, speciesFamily, weightKg,
                         climateFactor = 0, scope = "BASE" }) {
  const cap = vehicleCapacity({ usableAreaM2, speciesFamily, weightKg, climateFactor, scope });
  if (!cap.ok) return cap;

  const head = Number(headCount);
  if (!(head > 0)) return { ok: false, error: "HEAD_COUNT_REQUIRED" };

  const perHead = round(Number(usableAreaM2) / head, 4);
  const overCapacity = head > cap.capacity_max;

  return {
    ok: true,
    head_count: head,
    area_per_head: perHead,
    required_min: cap.m2_per_head_min,
    recommended: cap.m2_per_head_max,
    capacity_max: cap.capacity_max,
    capacity_recommended: cap.capacity_recommended,
    compliant: !overCapacity,
    comfortable: perHead >= cap.m2_per_head_max,
    excess_head: overCapacity ? head - cap.capacity_max : 0,
    source: cap.source,
    verified: cap.verified,
    warning: overCapacity
      ? `Sobrecarga: ${head - cap.capacity_max} animal(es) por encima de la capacidad.`
      : cap.warning,
  };
}

// ─── Plan de viaje ───────────────────────────────────────────────────────────

function journeyLimit({ speciesFamily, weaned = true, scope = "BASE" }) {
  return db.prepare(`SELECT * FROM reg_journey_limits
    WHERE profile_scope = ? AND species_family = ? AND weaned = ?
      AND (effective_to IS NULL OR ${fecha.diaDeVigenciaSql('effective_to')} >= '${fecha.hoy()}')
    ORDER BY effective_from DESC LIMIT 1`).get(scope, speciesFamily, weaned ? 1 : 0);
}

// Parte un viaje en tramos con sus descansos obligatorios.
function planJourney({ speciesFamily, weaned = true, totalHours, scope = "BASE" }) {
  const limit = journeyLimit({ speciesFamily, weaned, scope });
  if (!limit) return { ok: false, error: "NO_JOURNEY_LIMIT",
    detail: `Sin límite de viaje definido para ${speciesFamily}.` };

  const total = Number(totalHours);
  if (!(total > 0)) return { ok: false, error: "TOTAL_HOURS_REQUIRED" };

  const legs = [];
  let remaining = total, elapsed = 0;
  while (remaining > 0) {
    const leg = Math.min(remaining, limit.max_leg_hours);
    legs.push({ kind: "TRAMO", hours: round(leg), from_hour: round(elapsed),
                to_hour: round(elapsed + leg) });
    elapsed += leg; remaining -= leg;
    if (remaining > 0 && limit.rest_hours > 0) {
      legs.push({ kind: "DESCANSO", hours: limit.rest_hours, from_hour: round(elapsed),
                  to_hour: round(elapsed + limit.rest_hours),
                  requires: "Revisión, agua y alimento" });
      elapsed += limit.rest_hours;
    }
    if (legs.length > 40) break;   // viaje irreal: no seguir partiendo
  }

  const exceedsTotal = limit.max_total_hours != null && elapsed > limit.max_total_hours;

  return {
    ok: true,
    driving_hours: round(total),
    total_with_rest: round(elapsed),
    legs,
    rest_stops: legs.filter(l => l.kind === "DESCANSO").length,
    max_leg_hours: limit.max_leg_hours,
    max_total_hours: limit.max_total_hours,
    exceeds_total: exceedsTotal,
    source: limit.source_citation,
    verified: !!limit.verified,
    warning: exceedsTotal
      ? "El viaje supera el máximo permitido: exige descanso prolongado con descargue."
      : (limit.verified ? null
         : "Tiempos sin verificar contra el texto oficial: confírmelos antes de usarlos como regla dura."),
  };
}

// ─── Aptitud para el transporte ──────────────────────────────────────────────

function assessFitness({ lotId, assessments = [], userId = null,
                        inspectionKind = null, licenseNumber = null,
                        location = null }) {
  // ─── GOS-104 · EL BLOQUEO VA PRIMERO, ANTES DE VALIDAR EL FORMULARIO ─────
  //
  // Mi primera versión lo puso después de validar las evaluaciones, y una
  // prueba lo encontró: el veterinario con la tarjeta vencida recibía
  // «faltan las evaluaciones» y solo al corregirlas se enteraba de que estaba
  // bloqueado.
  //
  // Eso es el mismo defecto que cerré en los soportes de caja menor: un aviso
  // que llega después de llenar el formulario hace trabajar para nada. Y acá
  // además es una comprobación de AUTORIZACIÓN: quien no puede firmar no tiene
  // por qué aprender primero qué campos pide el dictamen.
  if (userId) {
    // GOS-107 · La MISMA función que el bloqueo general, con la disciplina como
    // parámetro. Antes esto repetía la comprobación con `habilitanteDe` y su
    // motivo, y por eso no heredó el arreglo del callejón sin salida: un
    // veterinario con renovación en trámite quedaba sin poder firmar Y el
    // mensaje decía «vencida», que ya no era cierto.
    //
    // Una regla escrita dos veces es una regla que alguien va a arreglar una
    // sola vez, y acá me pasó a mí en el mismo día.
    const b107 = credenciales.bloqueoPorVencimiento(userId, "MEDICINA_VETERINARIA");
    const hab104 = credenciales.habilitanteDe(userId, "MEDICINA_VETERINARIA");
    if (b107.bloqueado) {
      return { ok: false, error: "CREDENCIAL_VETERINARIA_VENCIDA",
               credential_id: hab104.credencial?.id,
               valid_until: hab104.credencial?.valid_until,
               detail: `${hab104.detalle} Un dictamen firmado con tarjeta vencida ` +
                       `no vale ante la autoridad sanitaria del país de destino: el ` +
                       `embarque parecería tener dictamen y no lo tendría. ` +
                       `Actualice la credencial, o que firme otro veterinario con ` +
                       `la suya vigente.` };
    }
  }

  if (!Array.isArray(assessments) || !assessments.length) {
    return { ok: false, error: "ASSESSMENTS_REQUIRED" };
  }
  const bad = assessments.filter(a =>
    a.decision === "NO_APTO" && !UNFIT_REASONS.includes(a.reason_code));
  if (bad.length) return { ok: false, error: "INVALID_UNFIT_REASON",
    valid: UNFIT_REASONS, tags: bad.map(b => b.tag_number) };

  const fit       = assessments.filter(a => a.decision === "APTO").length;
  const condition = assessments.filter(a => a.decision === "APTO_CONDICIONADO").length;
  const unfit     = assessments.filter(a => a.decision === "NO_APTO");

  const verdict = unfit.length === 0 ? "LOTE_APTO"
                : unfit.length === assessments.length ? "LOTE_RECHAZADO" : "APTO_PARCIAL";
  const detalle = unfit.map(u => ({ tag: u.tag_number, reason: u.reason_code, note: u.note }));

  const salida = {
    ok: true,
    inspected: assessments.length,
    fit, conditional: condition, unfit: unfit.length,
    unfit_detail: detalle,
    fit_pct: round(fit / assessments.length * 100, 1),
    verdict,
  };

  // ─── GOS-52 · El dictamen SE GUARDA ────────────────────────────────────────
  //
  // EL DEFECTO
  //
  // `vet_inspections` existe con `head_inspected`, `head_fit`, `head_unfit`,
  // `findings`, `verdict`, `veterinarian` y `license_number`: el molde exacto de
  // lo que esta función calcula. Y esta función no persistía nada.
  //
  // O sea: EL DICTAMEN QUE DECIDE SI UN LOTE EMBARCA SE CALCULABA, SE DEVOLVÍA
  // Y SE OLVIDABA. No era auditable ni reconstruible. Si mañana un animal llega
  // enfermo al destino, no hay forma de mostrar qué dijo el veterinario antes de
  // embarcar, ni quién lo dijo.
  //
  // De quince tablas de sanidad animal, siete no las tocaba ninguna consulta
  // —ni las pruebas—. Esta era una.
  //
  // LA IDENTIDAD DEL VETERINARIO SALE DEL USUARIO AUTENTICADO
  //
  // No del cuerpo de la petición. Es la lección de GOS-38, que se aprendió con
  // las firmas de SST: pasar `signerName` desde el cuerpo dejaba que cualquiera
  // firmara un permiso de alturas con el nombre de otro. Un dictamen veterinario
  // tiene el mismo peso: es el papel con el que un lote embarca.
  //
  // LA LICENCIA SALE DE LA CREDENCIAL REGISTRADA, NO DEL CUERPO (GOS-62)
  //
  // Acá decía que `users` no tenía columna de tarjeta profesional, que el
  // número lo escribía quien inspecciona y que el sistema NO lo verificaba, con
  // una pregunta pendiente para el dueño: «¿se registra la tarjeta profesional
  // en el perfil del veterinario?».
  //
  // Contestó que sí, y además pidió espacio para otras tarjetas de experto y
  // certificados. Así que la licencia se busca en `prof_credentials`:
  //
  //   si hay una credencial que habilite, está verificada por OTRA persona y no
  //   está vencida, el número sale de ahí y el dictamen lo dice;
  //
  //   si no la hay, se usa lo que venga en el cuerpo —no se pierde el dictamen
  //   por eso— pero el aviso dice exactamente qué falta: sin registrar, sin
  //   verificar o vencida.
  //
  // ─── GOS-104 · AHORA SÍ BLOQUEA, Y LA REGLA LA DIO EL DUEÑO ──────────────
  //
  // Acá decía, de mi puño: «Lo que NO se hace es bloquear. Si una credencial
  // vencida debe impedir firmar un dictamen es una regla del negocio y no la
  // tengo; está anotada como pregunta. Bloquear por una regla que no puedo
  // citar dejaría un embarque sin dictamen.»
  //
  // La respuesta 18 la dio: «Sí, debe bloquear el dictamen de ese
  // veterinario». Así que bloquea, y la frase de arriba queda acá como
  // constancia de qué se cambió y por qué.
  //
  // MI OBJECIÓN ERA REAL Y SIGUE SIENDO REAL: bloquear deja un embarque sin
  // dictamen. Lo que cambió es QUIÉN carga con eso. Un dictamen firmado con
  // tarjeta vencida no vale ante la autoridad sanitaria del país de destino:
  // el embarque que parecía tener dictamen no lo tiene, y eso se descubre en el
  // puerto de llegada. Entre un embarque detenido acá y uno rechazado allá, el
  // dueño eligió —con razón— el primero.
  //
  // Solo bloquea la VENCIDA. Sin credencial registrada o sin verificar sigue
  // pasando con su aviso, por lo mismo que el bloqueo general: si bastara con
  // no tener credencial, no se podría firmar ningún dictamen hasta que alguien
  // cargue y verifique todas las tarjetas, y el primer embarque urgente se
  // resolvería desactivando el control.
  if (lotId && userId) {
    // ALCANCE GLOBAL A PROPOSITO: resuelve el NOMBRE de una persona cuyo id ya se
  // tiene, para mostrarlo en un documento. Es lo mismo que un `LEFT JOIN users`
  // para traer `created_by_name`, escrito en dos pasos: acotar el nombre de una
  // persona por la empresa de la fila que escribió no quiere decir nada.
  const quien = db.prepare("SELECT name, username FROM users WHERE id = ?").get(userId);

    // GOS-62 · La credencial que habilita, si la hay.
    const hab = credenciales.habilitanteDe(userId, "MEDICINA_VETERINARIA");
    const licencia = hab.ok ? hab.credencial.number : (licenseNumber ?? null);
    const avisoLicencia = hab.ok ? null : hab.detalle;
    // La empresa del DICTAMEN es la del LOTE, no la de quien lo firma: el
    // `INSERT ... SELECT` de abajo ya exige que el lote sea de la empresa de
    // quien inspecciona, así que son la misma, y tomarla del lote es tomarla
    // del dato del negocio.
    const empresaDelLote = db.prepare(
      "SELECT organization_id FROM animal_lots WHERE id = ?").get(lotId)?.organization_id ?? null;
    const code = nextCode("INS", "vet_inspections", "inspection_code", empresaDelLote);
    // EL INSERT VA ACOTADO POR ORGANIZACIÓN, CON `INSERT ... SELECT`
    //
    // GOS-74 · Esto deducía la empresa de quién creó el lote, porque
    // `animal_lots` no tenía columna propia. Ya la tiene, así que usa el
    // filtro genérico: la deducción dependía de que el creador siguiera en la
    // misma empresa, y si lo trasladaban el lote se mudaba con él.
    //
    // Si el lote no es de la empresa de quien inspecciona, el SELECT no
    // devuelve fila y no se inserta nada. Sin esto, un `lotId` de otra empresa
    // —un dato mal copiado— dejaría un dictamen veterinario colgado del lote
    // ajeno: el peor resultado posible, porque ese lote embarcaría con un
    // dictamen que su veterinario nunca emitió.
    //
    // La forma `INSERT ... SELECT` se conserva: hace que la comprobación y la
    // escritura sean UNA sola sentencia, así que no hay ventana entre leer el
    // lote y colgarle el dictamen.
    //
    // Se pierde la rama `l.created_by IS NULL`, que existía porque un lote sin
    // autor no tenía de dónde deducir la empresa. Con columna propia no hay
    // lotes sin empresa: la migración rellena, y lo que no tiene origen cae en
    // la empresa propia con el motivo escrito.
    const fl = filtroDeUsuario(userId, "l");
    const info = db.prepare(`INSERT INTO vet_inspections
      (inspection_code, lot_id, inspection_kind, performed_at, veterinarian,
       license_number, location, head_inspected, head_fit, head_unfit,
       findings, verdict, created_by, organization_id)
      SELECT ?, l.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, l.organization_id
        FROM animal_lots l
       WHERE l.id = ? AND ${fl.sql}`)
      .run(
      code, inspectionKind || "PRE_EMBARQUE", fecha.ahora(),
      quien?.name || quien?.username || null,
      licencia, location ?? null,
      assessments.length, fit, unfit.length,
      // Los no aptos, con etiqueta y causa. Es el hallazgo: sin esto el
      // veredicto es un número sin explicación, y un número sin explicación no
      // se audita.
      detalle.length ? JSON.stringify(detalle) : null,
      verdict, userId, lotId, ...fl.params);

    if (!info.changes) {
      // El lote no existe o no es de esta empresa. NO se dice cuál de las dos:
      // distinguirlas le diría a quien pregunta qué ids de lote existen en las
      // otras empresas del grupo. Es la misma disciplina que se aplicó al
      // acotar la ficha de un cliente por encima de la consulta.
      return { ok: false, error: "LOTE_NO_DISPONIBLE", lot_id: lotId,
               detail: "El lote no existe o no es de su organización. El " +
                       "dictamen no se registró." };
    }

    salida.inspection_id = info.lastInsertRowid;
    salida.inspection_code = code;
    // GOS-62 · Tres casos distintos, y decirlos separados importa: «falta el
    // número» y «el número está sin verificar» se arreglan de formas distintas,
    // y un aviso que los junta no le dice a nadie qué hacer.
    if (hab.ok) {
      salida.licencia = licencia;
      salida.licencia_verificada = true;
      salida.licencia_verificada_el = hab.credencial.verified_at;
    } else if (licencia) {
      salida.licencia = licencia;
      salida.licencia_verificada = false;
      salida.aviso = `El número de licencia (${licencia}) se guardó TAL COMO SE ` +
        `DECLARÓ: el sistema no lo comprobó. ${avisoLicencia} Registre la ` +
        `credencial en su perfil y pídale a otra persona que la verifique: así ` +
        `el dictamen sale con una licencia comprobable.`;
    } else {
      salida.licencia_verificada = false;
      salida.aviso = "El dictamen queda registrado SIN número de tarjeta " +
        "profesional. Un dictamen veterinario sin la licencia de quien lo " +
        `emite no sirve ante una autoridad sanitaria. ${avisoLicencia}`;
    }
  } else if (lotId && !userId) {
    salida.aviso = "El dictamen NO quedó registrado: no se sabe quién lo emite. " +
      "Un dictamen veterinario sin veterinario no es un dictamen.";
  } else if (!lotId) {
    salida.aviso = "El dictamen NO quedó registrado: no se dijo de qué lote es. " +
      "El cálculo sirve para consultar, pero no queda en ningún expediente.";
  }

  return salida;
}

// ─── Alistamiento del vehículo ───────────────────────────────────────────────

function evaluateReadiness(items = []) {
  const byCode = new Map(items.map(i => [i.code, i]));
  const results = READINESS_ITEMS.map(def => {
    const got = byCode.get(def.code);
    return { ...def, result: got?.result ?? "SIN_EVALUAR",
             note: got?.note ?? null, evidence: got?.evidence ?? null };
  });

  const blocking = results.filter(r =>
    r.severity === "BLOQUEANTE" && r.result !== "OK" && r.result !== "NO_APLICA");
  const pending = results.filter(r => r.result === "SIN_EVALUAR");

  return {
    items: results,
    total: results.length,
    evaluated: results.length - pending.length,
    blocking_failures: blocking.length,
    blocking_detail: blocking.map(b => b.label),
    verdict: blocking.length ? "NO_APTO" : pending.length ? "INCOMPLETO" : "APTO",
    can_load: blocking.length === 0 && pending.length === 0,
  };
}

// ─── Requisitos de una ruta ──────────────────────────────────────────────────

// Qué exige el destino para traer animales de este origen.
function routeRequirements({ originCountry, destinationCountry, speciesCode }) {
  const reqs = db.prepare(`SELECT * FROM health_requirements
    WHERE origin_country = ? AND destination_country = ?
      AND (species_code = ? OR species_code = '*') AND active = 1
    ORDER BY mandatory DESC, lead_days DESC`).all(originCountry, destinationCountry, speciesCode);

  const originAuth = db.prepare(
    "SELECT * FROM vet_authorities WHERE country_code = ? AND active = 1").get(originCountry);
  const destAuth = db.prepare(
    "SELECT * FROM vet_authorities WHERE country_code = ? AND active = 1").get(destinationCountry);

  return {
    origin_authority: originAuth || null,
    destination_authority: destAuth || null,
    requirements: reqs,
    mandatory_count: reqs.filter(r => r.mandatory).length,
    max_lead_days: reqs.reduce((m, r) => Math.max(m, r.lead_days || 0), 0),
    configured: reqs.length > 0,
    warning: reqs.length === 0
      ? `Sin requisitos cargados para ${originCountry} hacia ${destinationCountry}. Consúltelos con la autoridad antes de embarcar.`
      : null,
  };
}

// ─── Mortalidad ──────────────────────────────────────────────────────────────

function mortalityRate(lotId, userId = null) {
  // GOS-74 · La mortalidad de un lote ajeno responde que no existe. Es la
  // cifra con la que se mide a un exportador y con la que una autoridad
  // sanitaria decide si vuelve a autorizar una ruta.
  const f = filtroDeUsuario(userId);
  const lot = db.prepare(
    `SELECT head_count FROM animal_lots WHERE id = ? AND ${f.sql}`)
    .get(lotId, ...f.params);
  if (!lot) return null;

  const rows = db.prepare(`SELECT stage, COALESCE(SUM(head_count),0) n
    FROM animal_events WHERE lot_id = ? AND event_kind = 'MORTALIDAD'
    GROUP BY stage`).all(lotId);

  const byStage = Object.fromEntries(rows.map(r => [r.stage, r.n]));
  const total = rows.reduce((s, r) => s + r.n, 0);

  return {
    head_shipped: lot.head_count,
    deaths_total: total,
    by_stage: byStage,
    rate_pct: lot.head_count > 0 ? round(total / lot.head_count * 100, 3) : null,
    surviving: lot.head_count - total,
  };
}

// GOS-64 · Esta era la ÚNICA de las doce copias que sacaba el año del día de
// la operación: GOS-52 lo arregló acá y el arreglo no llegó a las otras once.
// Ahora todas pasan por `services/consecutivo.js`, así que el próximo arreglo
// llega a todas por construcción.
// GOS-129 · `organizationId` opcional: dos empresas del grupo no comparten
// numeración, y el llamador lo pasa porque es quien sabe de quién es el lote.
// ─── GOS-187 · GUARDAR LO QUE SE EVALÚA ─────────────────────────────────────
//
// `evaluateReadiness` calculaba el veredicto del alistamiento del vehículo y la
// ruta lo devolvía; `vehicle_readiness` existía con sus columnas —certificado de
// lavado, producto, sellos, inspector—, sus índices, y nadie la escribía nunca.
//
// O sea que la inspección del camión ANTES de cargar animales se evaluaba y se
// descartaba. Una inspección que no queda escrita no se puede probar, y es
// justamente la que una autoridad sanitaria pide cuando algo sale mal en
// carretera.
//
// Lo mismo la bitácora del viaje. Y el vehículo: sin él un alistamiento no
// puede decir de qué camión habla, que es por lo que esto se construye como
// cadena y no como tres cosas sueltas.
//
// LO QUE NO DECIDO YO
//
// El veredicto no se teclea: lo calcula `evaluateReadiness` con los trece
// puntos del catálogo, y se guarda el que salió. Dejar que quien registra
// escriba «APTO» convertiría la inspección en una declaración, que es lo que un
// alistamiento existe para no ser.
//
// Y la autorización sanitaria vencida NO bloquea acá: se avisa. Que un camión
// con autorización vencida pueda o no cargar es una decisión del dueño —la
// pregunta 17—, y bloquear dejaría un lote sin transporte por una fecha que
// quizá ya se renovó en papel.
function registrarVehiculo({ plate, countryCode, vehicleType, internalLengthM,
                             internalWidthM, penCount, clearHeightM, floorType,
                             hasRamp = 1, sanitaryAuthNo, authExpiresAt,
                             speciesAllowed } = {}) {
  const placa = String(plate ?? "").trim().toUpperCase();
  if (!placa) {
    return { ok: false, error: "PLACA_REQUERIDA",
             detail: "Un vehículo sin placa no se puede volver a encontrar, y " +
                     "un alistamiento tiene que poder decir de qué camión habla." };
  }

  const previo = db.prepare("SELECT id FROM livestock_vehicles WHERE plate = ?")
                   .get(placa);
  if (previo) {
    return { ok: false, error: "PLACA_EN_USO", id: previo.id, plate: placa,
             detail: `La placa ${placa} ya está registrada. Dos filas para el ` +
                     `mismo camión dejan los alistamientos repartidos entre las ` +
                     `dos y ninguna con la historia completa.` };
  }

  // El área utilizable se DERIVA de las medidas, no se teclea: es largo por
  // ancho, y un número escrito a mano que no cuadre con las medidas haría que
  // la densidad permitida se calcule sobre un área que el camión no tiene.
  const largo = Number(internalLengthM), ancho = Number(internalWidthM);
  const area = Number.isFinite(largo) && Number.isFinite(ancho) && largo > 0 && ancho > 0
    ? round(largo * ancho, 2) : null;

  const info = db.prepare(`INSERT INTO livestock_vehicles
      (plate, country_code, vehicle_type, internal_length_m, internal_width_m,
       usable_area_m2, pen_count, clear_height_m, floor_type, has_ramp,
       sanitary_auth_no, auth_expires_at, species_allowed)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(placa, countryCode || null, vehicleType || null,
         Number.isFinite(largo) ? largo : null,
         Number.isFinite(ancho) ? ancho : null,
         area, penCount != null ? Number(penCount) : null,
         clearHeightM != null ? Number(clearHeightM) : null,
         floorType || null, hasRamp ? 1 : 0,
         sanitaryAuthNo || null, authExpiresAt || null, speciesAllowed || null);

  const vencida = authExpiresAt && String(authExpiresAt) < fecha.hoy();
  return { ok: true, id: info.lastInsertRowid, plate: placa, usable_area_m2: area,
           ...(vencida ? { aviso:
             `La autorización sanitaria de ${placa} venció el ${authExpiresAt}. ` +
             `No se bloquea el registro —la fecha puede estar renovada en papel— ` +
             `pero el alistamiento lo va a volver a decir.` } : {}) };
}

function vehiculos({ soloActivos = true } = {}) {
  return db.prepare(`SELECT * FROM livestock_vehicles
    ${soloActivos ? "WHERE active = 1" : ""} ORDER BY plate`).all();
}

// El alistamiento, con el veredicto CALCULADO y guardado.
function registrarAlistamiento({ vehicleId, lotId, items = [], inspectorName,
                                 washCertNo, washProduct, beddingType,
                                 seals, notes, userId = null,
                                 organizationId = null } = {}) {
  if (!Array.isArray(items)) {
    return { ok: false, error: "ITEMS_MUST_BE_ARRAY",
             detail: "Los puntos de alistamiento deben venir como una lista." };
  }

  const veh = vehicleId
    ? db.prepare("SELECT * FROM livestock_vehicles WHERE id = ?").get(vehicleId)
    : null;
  if (vehicleId && !veh) {
    return { ok: false, error: "VEHICULO_NO_EXISTE", vehicle_id: vehicleId };
  }
  // ─── GOS-187 · EL LOTE SE BUSCA ACOTADO, Y LO ATRAPÓ LA DETECTORA ────────
  //
  // Mi primera versión preguntaba `SELECT 1 FROM animal_lots WHERE id = ?` sin
  // filtro, y `animal_lots` está acotada por empresa: con el número de un lote
  // ajeno, alguien de otra empresa colgaba un alistamiento del lote de otra.
  //
  // La fuga la encontró la detectora de aislamiento con mi propio código, no yo
  // escribiéndolo. Es el tipo de guarda que uno «sabe» y omite igual cuando
  // está construyendo lo nuevo, y es la razón de que la detectora exista.
  //
  // Se responde LOTE_NO_EXISTE y no «de otra empresa»: distinguirlas ya
  // revelaría que el lote existe.
  if (lotId) {
    const fl = filtroDeUsuario(userId, "l");
    const suyo = db.prepare(`SELECT 1 FROM animal_lots l
      WHERE l.id = ? AND ${fl.sql}`).get(lotId, ...fl.params);
    if (!suyo) return { ok: false, error: "LOTE_NO_EXISTE", lot_id: lotId };
  }
  if (!String(inspectorName ?? "").trim()) {
    return { ok: false, error: "INSPECTOR_REQUERIDO",
             detail: "Una inspección sin inspector no es una inspección: lo " +
                     "que la hace valer es que alguien responda por ella." };
  }

  // El veredicto sale del evaluador, no del cuerpo de la petición.
  const evaluado = evaluateReadiness(items);
  const code = nextCode("ALI", "vehicle_readiness", "check_code", organizationId);

  const info = db.prepare(`INSERT INTO vehicle_readiness
      (check_code, vehicle_id, lot_id, performed_by, inspector_name,
       wash_cert_no, wash_product, bedding_type, seal_numbers, items_json,
       verdict, blocking_failures, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(code, vehicleId || null, lotId || null, userId,
         String(inspectorName).trim(), washCertNo || null, washProduct || null,
         beddingType || null,
         Array.isArray(seals) ? seals.join(", ") : (seals || null),
         JSON.stringify(evaluado.items ?? items),
         evaluado.verdict, evaluado.blocking_failures, notes || null);

  const avisos = [];
  if (veh?.auth_expires_at && String(veh.auth_expires_at) < fecha.hoy()) {
    avisos.push(`La autorización sanitaria del vehículo venció el ` +
                `${veh.auth_expires_at}.`);
  }
  if (!washCertNo) {
    avisos.push("El alistamiento quedó sin número de certificado de lavado, " +
                "que es el documento con el que se prueba que el camión venía " +
                "limpio.");
  }

  return { ok: true, id: info.lastInsertRowid, check_code: code,
           verdict: evaluado.verdict, can_load: evaluado.can_load,
           blocking_failures: evaluado.blocking_failures,
           blocking_detail: evaluado.blocking_detail,
           ...(avisos.length ? { aviso: avisos.join(" ") } : {}) };
}

function alistamientos({ vehicleId = null, lotId = null, limit = 50,
                         userId = null } = {}) {
  // El alistamiento SIN lote no es de ninguna empresa: es la inspección de un
  // camión, que es un activo compartido. Los que SÍ tienen lote se acotan por
  // la empresa de ese lote, porque ahí sí hay un expediente de alguien.
  const fl = filtroDeUsuario(userId, "l");
  const donde = [`(r.lot_id IS NULL OR EXISTS (
      SELECT 1 FROM animal_lots l WHERE l.id = r.lot_id AND ${fl.sql}))`];
  const params = [...fl.params];
  if (vehicleId) { donde.push("r.vehicle_id = ?"); params.push(vehicleId); }
  if (lotId) { donde.push("r.lot_id = ?"); params.push(lotId); }
  return db.prepare(`SELECT r.*, v.plate, u.name AS performed_by_name
       FROM vehicle_readiness r
       LEFT JOIN livestock_vehicles v ON v.id = r.vehicle_id
       LEFT JOIN users u ON u.id = r.performed_by
      WHERE ${donde.join(" AND ")}
      ORDER BY r.id DESC LIMIT ?`).all(...params, Number(limit) || 50);
}

// La bitácora de bienestar durante el viaje.
function registrarParada({ lotId, recordedAt, stopKind = "DESCANSO", location,
                           waterGiven = 0, feedGiven = 0, animalsDown = 0,
                           mortality = 0, temperatureC, humidityPct,
                           recordedBy, notes, userId = null } = {}) {
  // El lote, ACOTADO por la empresa de quien registra. Ver el motivo largo en
  // `registrarAlistamiento`: con el número de un lote ajeno se podía escribir
  // en la bitácora de otra empresa.
  const fl = filtroDeUsuario(userId, "l");
  const suyo = lotId && db.prepare(`SELECT 1 FROM animal_lots l
    WHERE l.id = ? AND ${fl.sql}`).get(lotId, ...fl.params);
  if (!suyo) {
    return { ok: false, error: "LOTE_NO_EXISTE", lot_id: lotId ?? null,
             detail: "Una parada es de un lote: sin el lote no se sabe de qué " +
                     "animales se está hablando." };
  }

  // GOS-199 · El tipo de parada se valida contra la lista del servidor, que es
  // la misma que la pantalla pide por su nombre. Sin esto, «DESCANZO» se
  // guardaba y la bitácora clasificaba esa parada como nada.
  const tipo = String(stopKind ?? "").trim().toUpperCase();
  if (!STOP_KINDS.includes(tipo)) {
    return { ok: false, error: "TIPO_DE_PARADA_INVALIDO", raw: String(stopKind),
             valid: STOP_KINDS,
             detail: "Una parada con un tipo que el sistema no reconoce queda " +
                     "sin clasificar en la bitácora, que es el documento con " +
                     "el que se responde ante la autoridad." };
  }

  // ─── GOS-193 · LAS CABEZAS NO SE LEEN CON `Number` ──────────────────────
  //
  // Esto es un defecto MÍO, de GOS-187: escribí `Number(mortality) || 0` y
  // `Number(animalsDown) || 0`. `Number("1.200")` es 1,2, así que una parada con
  // mil doscientos animales caídos quedaba registrada como 1,2 —y la
  // mortalidad del lote, que alimenta la tasa, con ella—.
  //
  // Lo encontré contando qué módulos usan la guarda compartida de números
  // ambiguos y cuáles no, y el mío estaba entre los que no. La misma cuenta que
  // destapó la cantidad en toneladas de la liquidación portuaria.
  //
  // Son CABEZAS: números enteros y sin moneda que los resuelva, que es
  // exactamente el caso que la guarda existe para rechazar.
  for (const [campo, valor] of [["animals_down", animalsDown],
                                ["mortality", mortality]]) {
    if (cifras.numeroAmbiguo(valor)) {
      return { ok: false, error: "CANTIDAD_AMBIGUA", field: campo,
               raw: String(valor),
               detail: `"${valor}" se puede leer de dos maneras y son cabezas de ` +
                       `ganado: no hay moneda con la que decidir. Escríbalo sin ` +
                       `separador de miles: 1200.` };
    }
  }

  // La hora la manda quien registra, porque una parada se anota después de que
  // pasó y la hora del servidor diría la del registro, no la de la parada. Sin
  // ella se usa la del servicio de fechas y NO `new Date()`, que es UTC.
  const cuando = String(recordedAt ?? "").trim() || `${fecha.hoy()} 00:00:00`;

  // ─── GOS-193 · EL INSERT SE ACOTA SOLO ───────────────────────────────────
  //
  // Era un INSERT normal, y el alcance venía de la consulta del lote unas
  // líneas más arriba. Al agregar el comentario de la guarda de cifras, el
  // INSERT quedó FUERA de la ventana de líneas que la detectora de alcance
  // mira, y lo marcó.
  //
  // La salida fácil era subirle el número a la deuda declarada. La correcta es
  // que la consulta se acote SOLA: `INSERT … SELECT` que no inserta nada si el
  // lote no está en el alcance. Así el alcance no depende de que una guarda
  // siga estando cerca, que es exactamente lo que el comentario acabó de
  // demostrar que se rompe.
  const fi = filtroDeUsuario(userId, "l");
  const info = db.prepare(`INSERT INTO journey_welfare_log
      (lot_id, recorded_at, stop_kind, location, water_given, feed_given,
       animals_down, mortality, temperature_c, humidity_pct, recorded_by, notes)
    SELECT l.id, ?,?,?,?,?,?,?,?,?,?,?
      FROM animal_lots l WHERE l.id = ? AND ${fi.sql}`)
    .run(cuando, tipo, location || null,
         waterGiven ? 1 : 0, feedGiven ? 1 : 0,
         Number(animalsDown) || 0, Number(mortality) || 0,
         temperatureC != null ? Number(temperatureC) : null,
         humidityPct != null ? Number(humidityPct) : null,
         recordedBy || null, notes || null, lotId, ...fi.params);

  // El INSERT acotado puede no insertar NADA: si el lote dejó de estar en el
  // alcance entre la comprobación y esta línea, no hay fila. Decirlo es la
  // diferencia entre «se guardó» y una respuesta que miente.
  if (!info.changes) {
    return { ok: false, error: "LOTE_NO_EXISTE", lot_id: lotId,
             detail: "El lote dejó de estar disponible mientras se registraba " +
                     "la parada." };
  }

  // Una parada de descanso sin agua es lo que una autoridad mira primero. No se
  // rechaza —puede ser una parada técnica de cinco minutos— pero se dice.
  const avisos = [];
  if (tipo === "DESCANSO" && !waterGiven) {
    avisos.push("La parada de descanso quedó registrada SIN agua, que es lo " +
                "primero que mira una autoridad en una bitácora de bienestar.");
  }
  // ─── GOS-264 · LA MORTALIDAD DE LA PARADA ENTRA EN LA HISTORIA ──────────
  //
  // Este aviso decía «eso entra en la tasa de mortalidad del lote» Y NO
  // ENTRABA: la tasa lee `animal_events` y acá solo se escribía
  // `journey_welfare_log`. El mensaje prometía lo contrario de lo que pasaba,
  // que es peor que no avisar: quien lo leía daba por registrado el dato.
  //
  // La etapa es VIAJE porque esto es, por definición, una parada de la
  // bitácora de viaje. Las muertes de las otras etapas entran por
  // `registrarEvento`, donde la etapa es obligatoria.
  if (Number(mortality) > 0) {
    const ev = registrarEvento({
      lotId, eventKind: "MORTALIDAD", occurredAt: cuando, stage: "VIAJE",
      headCount: Number(mortality), cause: `Parada de viaje: ${tipo}`,
      reportedBy: recordedBy || null, userId,
      sourceWelfareLogId: info.lastInsertRowid,
    });
    if (ev.ok) {
      avisos.push(`Quedaron ${mortality} animal(es) muerto(s) registrados en ` +
                  `esta parada, y entraron en la tasa de mortalidad del lote.`);
    } else {
      // La parada ya quedó guardada. Decir que la muerte NO entró en la tasa,
      // y por qué, en vez de dejar que el número siga diciendo otra cosa.
      avisos.push(`La parada quedó registrada con ${mortality} animal(es) ` +
                  `muerto(s), pero NO entraron en la tasa de mortalidad: ` +
                  `${ev.detail || ev.error}. Revise la cifra del lote.`);
    }
  }

  return { ok: true, id: info.lastInsertRowid, lot_id: lotId,
           ...(avisos.length ? { aviso: avisos.join(" ") } : {}) };
}

function bitacoraDeViaje(lotId, userId = null) {
  // El filtro va EN ESTA consulta y no en una comprobación previa: la bitácora
  // es hija del lote y se acota por él, derivado junto a la consulta.
  const fl = filtroDeUsuario(userId, "l");
  const paradas = db.prepare(`SELECT w.* FROM journey_welfare_log w
    WHERE w.lot_id = ? AND EXISTS (
      SELECT 1 FROM animal_lots l WHERE l.id = w.lot_id AND ${fl.sql})
    ORDER BY w.recorded_at, w.id`).all(lotId, ...fl.params);
  return {
    paradas,
    // El resumen sale de las filas, no de un contador aparte: dos sitios que
    // cuentan lo mismo se desincronizan, y acá el que importa es el de las
    // filas porque es el que se puede mostrar una por una.
    paradas_totales: paradas.length,
    con_agua: paradas.filter(p => p.water_given).length,
    mortalidad: paradas.reduce((s, p) => s + (Number(p.mortality) || 0), 0),
    caidos: paradas.reduce((s, p) => s + (Number(p.animals_down) || 0), 0),
  };
}

function nextCode(prefix, table, column, organizationId = null) {
  return consecutivo.porPrefijoYAnio(prefix, table, column, 5, { organizationId });
}

// GOS-264 · `module.exports` vive AL FINAL del archivo, no en el medio.
//
// Estaba a 300 líneas del final y le agregué las cuatro entradas nuevas: las
// constantes que exporta se declaran DESPUÉS, así que el módulo reventaba al
// cargarse con «Cannot access 'EVENT_KINDS' before initialization». `node
// --check` no lo ve, porque es sintaxis válida. Lo vi al cargar el módulo.

// ═══ GOS-264 · LA HISTORIA DEL LOTE, Y LA TASA DE MORTALIDAD QUE DECÍA CERO ══
//
// EL DEFECTO, MEDIDO
//
// `mortalityRate` —arriba en este archivo— calcula la tasa leyendo
// `animal_events` con `event_kind = 'MORTALIDAD'`, agrupada por etapa. Y
// **ninguna ruta, ningún servicio y ninguna prueba escribía `animal_events`**:
// cero INSERT en todo el repositorio.
//
// Mientras tanto la parada de bienestar SÍ registra muertes, en
// `journey_welfare_log.mortality`. Son dos tablas distintas. Consecuencia:
// alguien anota tres animales muertos en una parada, y
// `GET /lots/:id/mortality` responde `deaths_total: 0`, `rate_pct: 0` y
// «sobreviven todas». La propia función dice en su comentario que es «la cifra
// con la que se mide a un exportador y con la que una autoridad sanitaria
// decide si vuelve a autorizar una ruta», y reportaba cero con muertes
// registradas en el sistema.
//
// Es la misma clase que la dedicación de nómina: un cálculo correcto sobre una
// tabla que nadie puede llenar. Un cero que nadie puede cambiar es peor que no
// tener la función, porque parece un dato.
//
// POR QUÉ NO SE ARREGLA HACIENDO QUE LA TASA LEA LA BITÁCORA DE VIAJE
//
// Porque un animal no solo muere en la carretera: muere en cuarentena, en el
// puerto, y en el mar. Si la tasa leyera `journey_welfare_log`, las muertes de
// las otras etapas quedarían fuera y el número seguiría mintiendo, nada más
// que por menos. `animal_events` es la historia completa del lote; la parada
// de viaje es UNA de sus fuentes.
//
// Y LA MUERTE NO SE PUEDE CONTAR DOS VECES
//
// Si la parada escribe su mortalidad en la historia y además alguien la
// registra a mano, el mismo animal se cuenta dos veces y la tasa se infla. El
// evento que nace de una parada queda atado a ella con `source_welfare_log_id`
// ÚNICO: registrar la misma parada otra vez no agrega una muerte más.

// Las etapas en que se cuenta la mortalidad. Lista cerrada, porque la tasa se
// reporta POR ETAPA: una etapa escrita a mano —«viaje», «Viaje», «en ruta»—
// parte el mismo número en tres filas y el total por etapa deja de sumar.
//
// NO INVENTO CUÁLES SON LAS ETAPAS DE GLV. Éstas son las que el sistema puede
// defender: 'VIAJE' es la que ya usa el esquema por omisión y la que escribe la
// parada de bienestar; las otras son las fases que el propio esquema nombra al
// describir la tabla («entre la compra y el embarque»). Queda como pregunta
// abierta con el valor por omisión a la vista.
const EVENT_STAGES = ["ORIGEN", "CUARENTENA", "VIAJE", "PUERTO", "EMBARQUE", "DESTINO"];

// Los hechos que se registran. `MORTALIDAD` es el único que hoy alimenta un
// cálculo; los demás se guardan porque la historia del animal es el documento
// con el que se reconstruye qué le pasó, y se LEEN en `eventosDelLote`.
//
// Que estén en lista cerrada es la misma razón que las etapas: `GROUP BY
// event_kind` sobre texto libre no agrupa nada.
const EVENT_KINDS = ["MORTALIDAD", "VACUNACION", "TRATAMIENTO", "PESAJE",
                     "TRASLADO", "INSPECCION", "OTRO"];

/**
 * Registra un hecho del lote —o de un animal concreto del lote— en su
 * historia. Devuelve `{ ok, id }` o `{ ok: false, error, detail }`.
 */
function registrarEvento({ lotId, eventKind, occurredAt, stage, headCount = 1,
                           individualId = null, cause = null, reportedBy = null,
                           notes = null, userId = null, sourceWelfareLogId = null } = {}) {
  const lote = Number(lotId);
  if (!Number.isInteger(lote) || lote <= 0) {
    return { ok: false, error: "LOTE_REQUERIDO",
             detail: "Un hecho sin lote no se puede atribuir a ningún animal." };
  }

  const kind = String(eventKind ?? "").trim().toUpperCase();
  if (!EVENT_KINDS.includes(kind)) {
    return { ok: false, error: "TIPO_DE_EVENTO_INVALIDO", raw: String(eventKind),
             valid: EVENT_KINDS,
             detail: "Un hecho con un tipo que el sistema no reconoce no entra " +
                     "en ningún cálculo y queda invisible en la historia del lote." };
  }

  // La etapa NO tiene valor por omisión acá, aunque la columna lo tenga.
  //
  // El esquema trae `DEFAULT 'VIAJE'`, y aceptarlo en silencio significa que
  // una muerte en cuarentena o en el puerto quedaría contada como muerte en
  // carretera. La tasa se reporta por etapa justamente para separar eso: es la
  // diferencia entre un problema de transporte y un problema de origen, y es
  // lo que una autoridad mira para decidir si vuelve a autorizar la ruta.
  // Quien registra el hecho sabe en qué etapa pasó; el sistema no.
  const etapa = String(stage ?? "").trim().toUpperCase();
  if (!EVENT_STAGES.includes(etapa)) {
    return { ok: false, error: "ETAPA_REQUERIDA", raw: String(stage ?? ""),
             valid: EVENT_STAGES,
             detail: "La tasa de mortalidad se reporta POR ETAPA. Sin etapa, " +
                     "una muerte en cuarentena se contaría como muerte en " +
                     "carretera, que es la diferencia entre un problema de " +
                     "origen y un problema de transporte." };
  }

  // Son CABEZAS: enteros, sin moneda que resuelva la ambigüedad. Misma guarda
  // que la parada de bienestar, por el defecto de GOS-193.
  if (cifras.numeroAmbiguo(headCount)) {
    return { ok: false, error: "CANTIDAD_AMBIGUA", field: "head_count",
             raw: String(headCount),
             detail: `"${headCount}" se puede leer de dos maneras y son cabezas ` +
                     `de ganado. Escríbalo sin separador de miles: 1200.` };
  }
  // GOS-264 · `leerCifra` devuelve `{ ok, value }`, no un número, y su segundo
  // argumento es el NOMBRE DEL CAMPO, no las opciones. La primera versión de
  // esto trataba el resultado como número y pasaba las opciones en el lugar
  // del nombre: todo entero legítimo salía rechazado como «CANTIDAD_INVALIDA».
  // Lo adiviné en vez de leer la firma, y lo delataron cinco pruebas.
  const lectura = cifras.leerCifra(headCount, "head_count",
                                   { requerido: true, minimo: 1 });
  if (!lectura.ok) {
    return { ok: false, error: "CANTIDAD_INVALIDA", field: "head_count",
             raw: String(headCount), detail: lectura.detail };
  }
  const cabezas = lectura.value;
  if (!Number.isInteger(cabezas) || cabezas < 1) {
    return { ok: false, error: "CANTIDAD_INVALIDA", field: "head_count",
             raw: String(headCount),
             detail: "Las cabezas son un número entero de al menos 1: medio " +
                     "animal no existe." };
  }

  const f = filtroDeUsuario(userId);
  const lot = db.prepare(
    `SELECT id, head_count FROM animal_lots WHERE id = ? AND ${f.sql}`)
    .get(lote, ...f.params);
  if (!lot) {
    // 404 y no 403: decir «no tiene permiso» ya revela que el lote existe.
    return { ok: false, error: "LOTE_NO_ENCONTRADO" };
  }

  // Un animal concreto, si se envía, tiene que ser DE ESTE LOTE. Si no, el
  // hecho quedaría colgado del animal de otro embarque.
  if (individualId !== null && individualId !== undefined && individualId !== "") {
    // El alcance va DENTRO de esta consulta y no en la del lote de arriba. La
    // detectora de aislamiento marcó la primera versión y tiene razón: el id
    // viene de la petición, y una guarda que está unas líneas más arriba se
    // borra en un refactor sin que nada avise. Es la convención del
    // repositorio desde GOS-219, no un gusto.
    const fInd = filtroDeUsuario(userId, "l");
    const ind = db.prepare(
      `SELECT i.id FROM animal_individuals i
         JOIN animal_lots l ON l.id = i.lot_id
        WHERE i.id = ? AND i.lot_id = ? AND ${fInd.sql}`)
      .get(Number(individualId), lot.id, ...fInd.params);
    if (!ind) {
      return { ok: false, error: "ANIMAL_NO_ES_DE_ESTE_LOTE",
               detail: "El animal indicado no pertenece a este lote." };
    }
  }

  // No se puede perder más ganado del que se embarcó. No es una regla de
  // negocio: es aritmética del propio lote, y una tasa de mortalidad mayor al
  // 100 % no se puede presentar ante nadie.
  if (kind === "MORTALIDAD") {
    const yaMuertas = db.prepare(
      `SELECT COALESCE(SUM(head_count),0) n FROM animal_events
        WHERE lot_id = ? AND event_kind = 'MORTALIDAD'`).get(lot.id).n;
    if (lot.head_count > 0 && yaMuertas + cabezas > lot.head_count) {
      return { ok: false, error: "MORTALIDAD_SUPERA_EL_LOTE",
               embarcadas: lot.head_count, ya_registradas: yaMuertas,
               intento: cabezas,
               detail: `El lote embarcó ${lot.head_count} cabezas y ya hay ` +
                       `${yaMuertas} muertes registradas. ${cabezas} más daría ` +
                       `una mortalidad mayor que el lote.` };
    }
  }

  // La hora la manda quien registra: un hecho se anota después de que pasó, y
  // la hora del servidor diría la del registro. Sin ella, la del servicio de
  // fechas y NO `new Date()`, que es UTC.
  const cuando = String(occurredAt ?? "").trim() || `${fecha.hoy()} 00:00:00`;

  try {
    // `INSERT … SELECT` para que el alcance no dependa de que la consulta de
    // arriba siga estando cerca: convención del repositorio desde GOS-193.
    const fi = filtroDeUsuario(userId, "l");
    const info = db.prepare(`INSERT INTO animal_events
        (lot_id, individual_id, event_kind, occurred_at, stage, head_count,
         cause, reported_by, notes, source_welfare_log_id)
      SELECT l.id, ?, ?, ?, ?, ?, ?, ?, ?, ?
        FROM animal_lots l WHERE l.id = ? AND ${fi.sql}`)
      .run(individualId ? Number(individualId) : null, kind, cuando, etapa,
           cabezas, cause ?? null, reportedBy ?? null, notes ?? null,
           sourceWelfareLogId ?? null, lote, ...fi.params);
    if (info.changes === 0) return { ok: false, error: "LOTE_NO_ENCONTRADO" };
    return { ok: true, id: info.lastInsertRowid, lot_id: lot.id,
             event_kind: kind, stage: etapa, head_count: cabezas };
  } catch (e) {
    // El índice único de la parada de origen: la misma parada no agrega una
    // segunda muerte. No es un error del usuario, es idempotencia.
    if (/UNIQUE constraint failed: animal_events.source_welfare_log_id/.test(String(e.message))) {
      const ya = db.prepare(
        "SELECT id FROM animal_events WHERE source_welfare_log_id = ?")
        .get(sourceWelfareLogId);
      return { ok: true, id: ya?.id, duplicado_de_parada: true };
    }
    throw e;
  }
}

/** La historia del lote, del hecho más reciente al más antiguo. */
function eventosDelLote(lotId, userId = null) {
  const f = filtroDeUsuario(userId);
  const lot = db.prepare(
    `SELECT id, head_count FROM animal_lots WHERE id = ? AND ${f.sql}`)
    .get(Number(lotId), ...f.params);
  if (!lot) return null;

  const eventos = db.prepare(`SELECT e.*, i.tag_number, i.tag_kind
      FROM animal_events e
      LEFT JOIN animal_individuals i ON i.id = e.individual_id
     WHERE e.lot_id = ?
     ORDER BY e.occurred_at DESC, e.id DESC LIMIT 500`).all(lot.id);

  return {
    lot_id: lot.id,
    head_shipped: lot.head_count,
    events: eventos,
    // Para que la pantalla no tenga que sumar a mano lo que el servidor ya
    // sabe, y no quede una cuarta copia de la aritmética.
    por_tipo: eventos.reduce((a, e) => {
      a[e.event_kind] = (a[e.event_kind] || 0) + (e.head_count || 0); return a;
    }, {}),
  };
}

// ─── GOS-336 · LA IDENTIFICACIÓN INDIVIDUAL, QUE NO TENÍA CÓMO CARGARSE ─────
//
// `animal_individuals` estaba en CERO y **ninguna ruta, ningún servicio y
// ninguna prueba la escribía**: cero INSERT en todo el repositorio. Mientras
// tanto `healthRequirements.expedienteDeLote` cuenta esa tabla para el
// requisito de clase `IDENTIFICACION`:
//
//     identificados >= lote.head_count ? CUMPLE : FALTA
//
// O sea: un lote de 300 cabezas responde «Hay 0 animales identificados y el
// lote tiene 300: 300 sin identificar no pueden entrar en un certificado»
// PARA SIEMPRE, y si el destino declara ese requisito como obligatorio el
// certificado sanitario no se puede emitir nunca. El evaluador sabía
// comprobarlo y no había con qué alimentarlo — la misma clase que la
// mortalidad de arriba y que los maestros del puerto de GOS-335.
//
// Tres decisiones, y ninguna inventa una regla del negocio:
//
// 1. **Se carga en tanda, no de a uno.** 300 cabezas no se tipean una por una;
//    una pantalla que solo acepta de a uno es una pantalla que nadie usa y el
//    requisito se queda en FALTA igual. Se acepta una lista, o un rango
//    `desde`–`hasta` con prefijo, que es como vienen numeradas las caravanas.
// 2. **No se pueden identificar más animales que cabezas tiene el lote.** No
//    es regla de negocio: es aritmética del propio lote, igual que la
//    mortalidad que no puede superar el 100 %.
// 3. **Todo o nada.** Si la caravana 150 de 300 está repetida, una carga
//    parcial dejaría el lote a medio identificar sin que nadie sepa dónde se
//    cortó. La tanda va en transacción y el error dice CUÁL repitió.
//
// Lo que NO decido y queda preguntado: si la numeración es del ICA o propia de
// GLV, y cuáles de estos medios usa GLV de verdad. Por eso `tag_number` es
// texto libre sin formato impuesto —imponer uno rechazaría las caravanas
// reales— y la lista de medios lleva `OTRO`, igual que las causas de no
// aptitud y los tipos de parada.
const TAG_KINDS = [
  { code: "CARAVANA",     label: "Caravana o chapeta auricular" },
  { code: "BOLO_RUMINAL", label: "Bolo ruminal electrónico" },
  { code: "TATUAJE",      label: "Tatuaje" },
  { code: "MARCA_FUEGO",  label: "Marca a fuego" },
  { code: "MICROCHIP",    label: "Microchip subcutáneo" },
  { code: "OTRO",         label: "Otro medio (detallar en observaciones)" },
];

const SEXOS = ["MACHO", "HEMBRA"];

/**
 * Los animales de un lote, con el conteo que el requisito de identificación
 * mira. Devuelve `null` si el lote no es de esta empresa (404, no 403).
 */
function individuosDelLote(lotId, userId = null) {
  const f = filtroDeUsuario(userId);
  const lot = db.prepare(
    `SELECT id, lot_code, head_count FROM animal_lots WHERE id = ? AND ${f.sql}`)
    .get(Number(lotId), ...f.params);
  if (!lot) return null;

  const animales = db.prepare(
    `SELECT * FROM animal_individuals WHERE lot_id = ?
      ORDER BY tag_number`).all(lot.id);

  const noAptos = animales.filter(a => a.fit_for_transport === 0).length;
  return {
    lot_id: lot.id,
    lot_code: lot.lot_code,
    head_count: lot.head_count,
    identificados: animales.length,
    faltan_por_identificar: Math.max(0, (lot.head_count || 0) - animales.length),
    no_aptos: noAptos,
    // El mismo veredicto que lee `expedienteDeLote`, calculado en UN solo
    // sitio para que la pantalla no tenga que repetir la comparación y quede
    // una segunda copia que se desfase.
    identificacion_completa: (lot.head_count || 0) > 0 &&
                             animales.length >= lot.head_count,
    animales,
  };
}

/**
 * Registra animales de un lote. Acepta `individuos: [{tag_number, …}]` o un
 * rango `{ desde, hasta, prefijo, tag_kind }`. Todo o nada.
 */
function registrarIndividuos(lotId, b = {}, userId = null) {
  const f = filtroDeUsuario(userId);
  const lot = db.prepare(
    `SELECT id, head_count FROM animal_lots WHERE id = ? AND ${f.sql}`)
    .get(Number(lotId), ...f.params);
  // 404 y no 403: decir «no tiene permiso» ya revela que el lote existe.
  if (!lot) return { ok: false, error: "LOTE_NO_ENCONTRADO" };

  // ── Qué se va a crear: una lista explícita, o un rango expandido.
  let filas = [];
  const rangoPedido = b.desde !== undefined && b.desde !== null && b.desde !== "";

  if (Array.isArray(b.individuos) && b.individuos.length) {
    filas = b.individuos.map(x => ({ ...x }));
  } else if (rangoPedido) {
    const desde = Number(b.desde), hasta = Number(b.hasta ?? b.desde);
    if (!Number.isInteger(desde) || !Number.isInteger(hasta) ||
        desde < 0 || hasta < desde) {
      return { ok: false, error: "RANGO_INVALIDO",
        detail: "El rango va de un entero a otro mayor o igual: «desde 1 hasta " +
                "300». Al revés o con decimales no se puede expandir." };
    }
    const cuantos = hasta - desde + 1;
    // Un rango mal tecleado —un cero de más— generaría miles de filas antes de
    // que nadie lo note. El techo es el propio lote, que es el único número
    // que el sistema sabe con certeza.
    if (lot.head_count > 0 && cuantos > lot.head_count) {
      return { ok: false, error: "RANGO_SUPERA_EL_LOTE",
        cabezas: lot.head_count, pedidos: cuantos,
        detail: `El rango pide ${cuantos} animales y el lote tiene ` +
                `${lot.head_count} cabezas. Revise el «hasta»: un dígito de ` +
                `más crea miles de caravanas que después hay que borrar a mano.` };
    }
    const prefijo = String(b.prefijo ?? "").trim();
    const ancho = Number.isInteger(Number(b.ancho)) && Number(b.ancho) > 0
      ? Number(b.ancho) : String(hasta).length;
    for (let n = desde; n <= hasta; n++) {
      filas.push({ tag_number: prefijo + String(n).padStart(ancho, "0"),
                   tag_kind: b.tag_kind, sex: b.sex, breed: b.breed });
    }
  } else {
    return { ok: false, error: "NADA_QUE_REGISTRAR",
      detail: "Mande `individuos` con al menos un animal, o un rango con " +
              "`desde` y `hasta`." };
  }

  // ── Validación de cada fila ANTES de abrir la transacción, para que el
  // mensaje diga qué fila está mal y no «falló la carga».
  const limpias = [];
  for (let i = 0; i < filas.length; i++) {
    const x = filas[i];
    const tag = String(x.tag_number ?? "").trim();
    if (!tag) {
      return { ok: false, error: "MARCA_REQUERIDA", fila: i + 1,
        detail: `El animal ${i + 1} va sin número de marca. Un animal sin ` +
                `identificación no puede entrar en un certificado, que es ` +
                `justamente lo que este registro existe para poder afirmar.` };
    }
    const kind = String(x.tag_kind ?? "").trim().toUpperCase() || "CARAVANA";
    if (!TAG_KINDS.some(k => k.code === kind)) {
      return { ok: false, error: "MEDIO_INVALIDO", fila: i + 1,
        detail: "El medio de identificación va de una lista cerrada. Un texto " +
                "libre haría que «chapeta» y «CARAVANA» cuenten como medios " +
                "distintos en el mismo lote.",
        valid: TAG_KINDS.map(k => k.code) };
    }
    const sexo = x.sex === undefined || x.sex === null || x.sex === ""
      ? null : String(x.sex).trim().toUpperCase();
    if (sexo && !SEXOS.includes(sexo)) {
      return { ok: false, error: "SEXO_INVALIDO", fila: i + 1, valid: SEXOS };
    }
    const apto = x.fit_for_transport === undefined || x.fit_for_transport === null ||
                 x.fit_for_transport === "" ? null : (x.fit_for_transport ? 1 : 0);
    const causa = x.unfit_reason ? String(x.unfit_reason).trim().toUpperCase() : null;
    if (causa && !UNFIT_REASONS.includes(causa)) {
      return { ok: false, error: "CAUSA_INVALIDA", fila: i + 1,
        valid: UNFIT_REASONS };
    }
    // Un animal marcado no apto SIN causa deja el expediente sin con qué
    // explicarle a la autoridad por qué se bajó del camión.
    if (apto === 0 && !causa) {
      return { ok: false, error: "CAUSA_REQUERIDA", fila: i + 1,
        detail: `El animal ${tag} está marcado como no apto y sin causa. La ` +
                `causa es lo que se le muestra a la autoridad sanitaria.`,
        valid: UNFIT_REASONS };
    }
    limpias.push({
      tag_number: tag, tag_kind: kind, sex: sexo,
      age_months: Number.isFinite(Number(x.age_months)) && x.age_months !== null &&
                  x.age_months !== "" ? Math.trunc(Number(x.age_months)) : null,
      weight_kg: Number.isFinite(Number(x.weight_kg)) && x.weight_kg !== null &&
                 x.weight_kg !== "" ? Number(x.weight_kg) : null,
      breed: x.breed ? String(x.breed).trim() : null,
      fit_for_transport: apto, unfit_reason: causa,
      notes: x.notes ? String(x.notes).trim() : null,
    });
  }

  // Repetidos DENTRO de la misma tanda: el índice único los atraparía, pero el
  // mensaje saldría de SQLite y no diría nada útil.
  const vistos = new Set();
  for (const r of limpias) {
    if (vistos.has(r.tag_number)) {
      return { ok: false, error: "MARCA_REPETIDA_EN_LA_TANDA",
        marca: r.tag_number,
        detail: `La marca ${r.tag_number} viene dos veces en la misma carga.` };
    }
    vistos.add(r.tag_number);
  }

  // Más identificados que cabezas es imposible, igual que una mortalidad
  // mayor al 100 %. Se mide contra lo YA registrado, no solo contra la tanda.
  const ya = db.prepare(
    "SELECT COUNT(*) c FROM animal_individuals WHERE lot_id = ?").get(lot.id).c;
  if (lot.head_count > 0 && ya + limpias.length > lot.head_count) {
    return { ok: false, error: "SUPERA_LAS_CABEZAS_DEL_LOTE",
      cabezas: lot.head_count, ya_identificados: ya, intento: limpias.length,
      detail: `El lote tiene ${lot.head_count} cabezas y ya hay ${ya} ` +
              `identificadas. ${limpias.length} más daría ` +
              `${ya + limpias.length}, que es más animales de los que se ` +
              `embarcaron.` };
  }

  // `INSERT … SELECT` para que el alcance no dependa de que la consulta de
  // arriba siga estando cerca: convención del repositorio desde GOS-193.
  const fi = filtroDeUsuario(userId, "l");
  const ins = db.prepare(`INSERT INTO animal_individuals
      (lot_id, tag_number, tag_kind, sex, age_months, weight_kg, breed,
       fit_for_transport, unfit_reason, status, notes)
    SELECT l.id, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVO', ?
      FROM animal_lots l WHERE l.id = ? AND ${fi.sql}`);

  try {
    const ids = db.transaction(() => {
      const out = [];
      for (const r of limpias) {
        const info = ins.run(r.tag_number, r.tag_kind, r.sex, r.age_months,
                             r.weight_kg, r.breed, r.fit_for_transport,
                             r.unfit_reason, r.notes, lot.id, ...fi.params);
        if (info.changes === 0) throw new Error("LOTE_NO_ENCONTRADO");
        out.push(info.lastInsertRowid);
      }
      return out;
    })();

    const total = ya + ids.length;
    return {
      ok: true, lot_id: lot.id, creados: ids.length, ids,
      identificados: total,
      faltan_por_identificar: Math.max(0, (lot.head_count || 0) - total),
      // Lo que el requisito de identificación va a responder ahora, dicho acá
      // para que quien carga sepa si ya cerró el expediente o le falta.
      identificacion_completa: (lot.head_count || 0) > 0 && total >= lot.head_count,
    };
  } catch (e) {
    const m = String(e.message);
    if (m === "LOTE_NO_ENCONTRADO") return { ok: false, error: "LOTE_NO_ENCONTRADO" };
    if (/UNIQUE constraint failed: animal_individuals/.test(m)) {
      // Cuál repitió: sin esto el usuario tiene que adivinar entre 300.
      //
      // El alcance va DENTRO de esta consulta y no se apoya en que `lot.id`
      // venga de la consulta acotada de arriba. La detectora de aislamiento
      // marcó la primera versión y tiene razón: una guarda que está unas líneas
      // más arriba se borra en un refactor sin que nada avise. Convención del
      // repositorio desde GOS-219.
      const fr = filtroDeUsuario(userId, "l");
      const repetidas = limpias
        .map(r => r.tag_number)
        .filter(t => db.prepare(
          `SELECT 1 FROM animal_individuals i
             JOIN animal_lots l ON l.id = i.lot_id
            WHERE i.lot_id = ? AND i.tag_number = ? AND ${fr.sql}`)
          .get(lot.id, t, ...fr.params));
      return { ok: false, error: "MARCA_YA_REGISTRADA", marcas: repetidas,
        detail: `Ya está registrada en este lote: ${repetidas.join(", ")}. No ` +
                `se creó ninguno de los ${limpias.length}: una carga a medias ` +
                `dejaría el lote identificado hasta un punto que nadie sabe.` };
    }
    throw e;
  }
}

module.exports = {
  UNFIT_REASONS, READINESS_ITEMS, STOP_KINDS,
  profileFor, densityRule, vehicleCapacity, checkStocking,
  journeyLimit, planJourney, assessFitness, evaluateReadiness,
  routeRequirements, mortalityRate, nextCode, round,
  registrarVehiculo, vehiculos, registrarAlistamiento, alistamientos,
  registrarParada, bitacoraDeViaje,
  EVENT_KINDS, EVENT_STAGES, registrarEvento, eventosDelLote,
  TAG_KINDS, SEXOS, individuosDelLote, registrarIndividuos,
};
