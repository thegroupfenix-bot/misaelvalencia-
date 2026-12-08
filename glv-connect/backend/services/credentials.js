"use strict";
// GOS-62 · Las credenciales profesionales de la gente.
//
// El motivo largo está en `db/schema/credentials.js`. Lo que importa acá es la
// regla de uso, que es una sola:
//
//   UNA CREDENCIAL NO VERIFICADA NO SE PRESENTA COMO VERIFICADA.
//
// Suena obvio y es justo lo que el sistema hacía mal: `animalHealth` recibía el
// número de tarjeta profesional en el cuerpo de la petición y lo escribía en el
// dictamen sin más. El dictamen salía con un número que nadie había comprobado y
// con la misma pinta que uno comprobado.
//
// LO QUE NO DECIDO ACÁ, Y POR QUÉ
//
// Si una credencial VENCIDA debe impedir firmar un dictamen es una regla del
// negocio, no una decisión técnica, y el dueño dijo «no asumas reglas sin antes
// preguntar». Así que se AVISA y no se bloquea, y queda la pregunta anotada en
// la cola de trabajo. Bloquear por una regla que no puedo citar dejaría a un
// veterinario sin poder dictaminar un embarque por una fecha que quizá no
// aplique.

const db = require("../db/database");
const fecha = require("../utils/fechaLocal");
const { valorDeLista } = require("../utils/listas");
const tenant = require("./tenantScope");

// ─── Los catálogos, desde la base ───────────────────────────────────────────
//
// No escritos acá: el dueño pidió que las listas puedan crecer desde la
// pantalla. Una lista copiada en el código se separa de la que valida, y este
// repositorio ya pagó eso con siete copias de otra condición.

function tiposActivos() {
  return db.prepare(
    `SELECT code, label, habilita, status FROM prof_credential_kinds
      WHERE status IN ('ACTIVO','PROPUESTO') ORDER BY habilita DESC, label`).all();
}

function disciplinasActivas() {
  return db.prepare(
    `SELECT code, label, status FROM prof_disciplines
      WHERE status IN ('ACTIVO','PROPUESTO') ORDER BY label`).all();
}

function catalogos() {
  return { kinds: tiposActivos(), disciplines: disciplinasActivas() };
}

// ─── Registrar ──────────────────────────────────────────────────────────────

function registrar(datos, user) {
  const b = datos || {};
  const alc = tenant.scope(user);
  if (!alc.ok) return { ok: false, error: alc.error, detail: alc.detail };

  // DE QUIÉN ES LA CREDENCIAL
  //
  // Por omisión, de quien la registra. Registrarla a nombre de otro es
  // distinto: es afirmar algo sobre un tercero, así que pide nivel y queda
  // dicho quién lo hizo. La puerta la pone la ruta; acá se resuelve el dueño.
  const userId = b.user_id ? Number(b.user_id) : user?.id;
  if (!userId) {
    return { ok: false, error: "SIN_DUENO",
             detail: "Una credencial es de una persona. No se sabe de quién." };
  }

  // Y tiene que ser alguien de la misma empresa: una credencial colgada de un
  // usuario de otra empresa del grupo quedaría fuera del alcance de quien la
  // tiene que revisar, y dentro del de quien no.
  const dueno = db.prepare(
    `SELECT id, name, username, organization_id FROM users WHERE id = ?`).get(userId);
  if (!dueno || (!alc.crossOrg && dueno.organization_id !== alc.organizationId)) {
    // No se distingue «no existe» de «es de otra empresa»: distinguirlas diría
    // qué ids de usuario existen en las otras empresas del grupo.
    return { ok: false, error: "USUARIO_NO_DISPONIBLE",
             detail: "Esa persona no existe o no es de su organización." };
  }

  const tipos = tiposActivos().map(t => t.code);
  const kind = valorDeLista(b.kind, tipos, "tipo de credencial",
                            { requerido: true });
  if (!kind.ok) return kind;

  const discs = disciplinasActivas().map(d => d.code);
  const disciplina = valorDeLista(b.discipline, discs, "disciplina",
                                  { requerido: false });
  if (!disciplina.ok) return disciplina;

  // EL TÍTULO ES OBLIGATORIO Y EL TIPO NO BASTA
  //
  // «CERTIFICADO» no le dice nada a quien lee una hoja de vida. «Auditor Líder
  // ISO 9001:2015» sí, y es lo que el dueño pidió: «certificados adicionales
  // que le den relevancia a lo que hace».
  const title = String(b.title || "").trim();
  if (title.length < 4) {
    return { ok: false, error: "TITULO_REQUERIDO",
             detail: "Escriba cómo se llama el papel —«Auditor Líder ISO " +
                     "9001:2015», «Médico Veterinario»—. El tipo solo no dice " +
                     "nada a quien lo lee." };
  }

  const info = tiposActivos().find(t => t.code === kind.value);
  const salida = { ok: true };

  // Una credencial que HABILITA a firmar sin número no sirve para lo único que
  // sirve. Se avisa y no se bloquea: puede estar en trámite, y perder el
  // registro de eso sería peor.
  const numero = b.number ? String(b.number).trim() : null;
  const avisos = [];
  if (info?.habilita && !numero) {
    avisos.push(`Una ${info.label.toLowerCase()} sin número no se puede ` +
      `comprobar ante una autoridad, y es justo para eso que sirve. Queda ` +
      `registrada, pero no va a usarse en ningún dictamen hasta que tenga ` +
      `número y verificación.`);
  }
  if (!b.evidence_media_id) {
    avisos.push("Queda SIN el soporte escaneado. Una credencial sin soporte " +
      "es una afirmación: cárguelo en el centro de medios y vuelva a ligarlo.");
  }
  if (disciplina.aviso) avisos.push(disciplina.aviso);

  const vence = b.valid_until ? String(b.valid_until).slice(0, 10) : null;
  if (vence && !/^\d{4}-\d{2}-\d{2}$/.test(vence)) {
    return { ok: false, error: "FECHA_INVALIDA",
             detail: "La fecha de vencimiento va en formato AAAA-MM-DD. " +
                     "Déjela vacía si la credencial no vence." };
  }

  try {
    const r = db.prepare(`INSERT INTO prof_credentials
      (user_id, kind, discipline, title, number, issuing_authority, issued_at,
       valid_until, evidence_media_id, organization_id, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      userId, kind.value, disciplina.value ?? null, title, numero,
      b.issuing_authority ? String(b.issuing_authority).trim() : null,
      b.issued_at ? String(b.issued_at).slice(0, 10) : null,
      vence, b.evidence_media_id ?? null,
      dueno.organization_id ?? alc.organizationId ?? null, user?.id ?? null);
    salida.id = r.lastInsertRowid;
  } catch (e) {
    if (/UNIQUE/.test(e.message)) {
      return { ok: false, error: "YA_REGISTRADA",
               detail: `Esa persona ya tiene registrada una ${info?.label || kind.value} ` +
                       `con el número ${numero}.` };
    }
    throw e;
  }

  salida.de = dueno.name || dueno.username;
  // Nunca nace verificada, ni cuando la registra quien la va a verificar: dos
  // actos distintos, dos registros distintos. Si naciera verificada, no habría
  // forma de saber si alguien la miró.
  salida.verificada = false;
  if (avisos.length) salida.aviso = avisos.join(" ");
  return salida;
}

// ─── Verificar ──────────────────────────────────────────────────────────────

function verificar(id, { note } = {}, user) {
  const f = tenant.filterFor(user);
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };

  const c = db.prepare(`SELECT * FROM prof_credentials
     WHERE id = ? AND ${f.sql || "1=1"}`).get(id, ...(f.args || []));
  if (!c) {
    return { ok: false, error: "NO_DISPONIBLE",
             detail: "Esa credencial no existe o no es de su organización." };
  }
  // NADIE VERIFICA SU PROPIA CREDENCIAL
  //
  // Probándolo vi que el veterinario podía verificar su propia tarjeta, y eso
  // no es una verificación: es la misma persona afirmando dos veces lo mismo.
  // El efecto práctico sería peor que no tener verificación, porque
  // `sirve_para_firmar` se pondría en verdadero y el dictamen saldría
  // presentando como comprobada una licencia que nadie miró.
  //
  // Es la misma lección de GOS-38 con las firmas de SST: pasar el nombre del
  // firmante por el cuerpo dejaba que cualquiera firmara con el nombre de otro.
  // Acá el riesgo es el inverso y el remedio es el mismo: la identidad manda.
  if (c.user_id === user?.id) {
    return { ok: false, error: "NO_SE_AUTOVERIFICA",
             detail: "Nadie verifica su propia credencial. Que la verifique " +
                     "otra persona de la organización: una credencial " +
                     "verificada por su propio dueño no está verificada." };
  }
  if (c.verified_at) {
    return { ok: false, error: "YA_VERIFICADA", verified_at: c.verified_at,
             detail: "Ya está verificada. Si la verificación estaba mal, hay " +
                     "que darla de baja y registrarla de nuevo: reescribir una " +
                     "verificación borra quién respondió por ella." };
  }
  // CONTRA QUÉ SE VERIFICÓ, OBLIGATORIO
  //
  // Es la mitad que sirve. «Verificado» sin decir contra qué es una firma en
  // blanco: dentro de dos años nadie sabrá si se llamó al COMVEZCOL o si
  // alguien miró una fotocopia.
  const nota = String(note || "").trim();
  if (nota.length < 6) {
    return { ok: false, error: "CONSTANCIA_REQUERIDA",
             detail: "Diga contra qué la verificó —«consultado en el registro " +
                     "del COMVEZCOL», «cotejado con el original físico»—. " +
                     "Una verificación sin constancia es una firma en blanco." };
  }
  if (!c.number) {
    return { ok: false, error: "SIN_NUMERO",
             detail: "No se puede verificar una credencial sin número: no hay " +
                     "nada que cotejar. Complete el número primero." };
  }

  db.prepare(`UPDATE prof_credentials
     SET verified_by = ?, verified_at = ?, verified_note = ?
   WHERE id = ? AND ${f.sql || "1=1"}`)
    .run(user?.id ?? null, fecha.ahora(), nota, id, ...(f.args || []));

  return { ok: true, id, verified_at: fecha.ahora() };
}

function darDeBaja(id, { reason } = {}, user) {
  const f = tenant.filterFor(user);
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const motivo = String(reason || "").trim();
  if (motivo.length < 6) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Diga por qué se da de baja. Una credencial que desaparece " +
                     "sin motivo deja sin explicar los dictámenes que la citaron." };
  }
  const r = db.prepare(`UPDATE prof_credentials
     SET active = 0, verified_note = COALESCE(verified_note || ' | ', '') || ?
   WHERE id = ? AND active = 1 AND ${f.sql || "1=1"}`)
    .run(`BAJA: ${motivo}`, id, ...(f.args || []));
  if (!r.changes) {
    return { ok: false, error: "NO_DISPONIBLE",
             detail: "Esa credencial no existe, no es de su organización o ya " +
                     "está dada de baja." };
  }
  return { ok: true, id };
}

// ─── Consultar ──────────────────────────────────────────────────────────────

function dePersona(userId, user) {
  const f = tenant.filterFor(user, { alias: "c" });
  if (!f.ok) return [];
  return db.prepare(`SELECT c.*, v.username AS verificada_por
     FROM prof_credentials c
     LEFT JOIN users v ON v.id = c.verified_by
    WHERE c.user_id = ? AND c.active = 1 AND ${f.sql || "1=1"}
    ORDER BY c.kind, c.title`).all(userId, ...(f.args || []))
    .map(adornar);
}

// Lo que el sistema puede afirmar de una credencial, calculado en UN lugar y no
// en cada pantalla: si está verificada, si venció y si sirve para firmar.
function adornar(c) {
  const info = db.prepare(
    `SELECT label, habilita FROM prof_credential_kinds WHERE code = ?`).get(c.kind);
  const vencida = c.valid_until ? fecha.vencido(c.valid_until) : false;
  return {
    ...c,
    kind_label: info?.label || c.kind,
    habilita: !!info?.habilita,
    verificada: !!c.verified_at,
    vencida,
    // La afirmación que el resto del sistema consulta. Las tres condiciones
    // juntas, en un solo sitio: habilitar a firmar es lo que esta tabla existe
    // para decidir, y repartirlo en tres comprobaciones sueltas es cómo se
    // desincroniza.
    sirve_para_firmar: !!info?.habilita && !!c.verified_at && !vencida && !!c.number,
  };
}

// LA PUERTA QUE USA EL RESTO DEL SISTEMA
//
// Devuelve la credencial con la que una persona puede firmar en una disciplina,
// o null con el motivo. Es lo que `animalHealth` llama en vez de recibir el
// número por el cuerpo de la petición.
function habilitanteDe(userId, discipline = null) {
  const filas = db.prepare(`SELECT c.*, k.habilita, k.label
     FROM prof_credentials c
     JOIN prof_credential_kinds k ON k.code = c.kind
    WHERE c.user_id = ? AND c.active = 1 AND k.habilita = 1
      ${discipline ? "AND c.discipline = ?" : ""}
    ORDER BY c.verified_at IS NULL, c.id`)
    .all(...(discipline ? [userId, discipline] : [userId]));

  if (!filas.length) {
    return { ok: false, motivo: "SIN_CREDENCIAL",
             detalle: discipline
               ? `No tiene registrada una credencial que habilite en ${discipline}.`
               : "No tiene registrada ninguna credencial que habilite a firmar." };
  }
  for (const c of filas) {
    const d = adornar(c);
    if (d.sirve_para_firmar) return { ok: true, credencial: d };
  }
  const primera = adornar(filas[0]);
  return { ok: false, motivo: !primera.number ? "SIN_NUMERO"
                            : !primera.verificada ? "SIN_VERIFICAR" : "VENCIDA",
           credencial: primera,
           detalle: !primera.number
             ? `Su ${primera.kind_label.toLowerCase()} está registrada sin número.`
             : !primera.verificada
               ? `Su ${primera.kind_label.toLowerCase()} N° ${primera.number} está ` +
                 `registrada pero NADIE la ha verificado.`
               : `Su ${primera.kind_label.toLowerCase()} N° ${primera.number} está ` +
                 `vencida desde el ${primera.valid_until}.` };
}

// Lo que vence, para el mismo tablero donde ya se avisa de exámenes médicos y
// permisos de altura.
function porVencer(days = 60, user = null) {
  const f = tenant.filterFor(user, { alias: "c" });
  if (!f.ok) return [];
  const limite = fecha.diaLocalDe(
    new Date(Date.now() + days * 86400000).toISOString());
  return db.prepare(`SELECT c.id, c.user_id, c.kind, c.title, c.number,
            c.valid_until, u.name, u.username
     FROM prof_credentials c
     JOIN users u ON u.id = c.user_id
    WHERE c.active = 1 AND c.valid_until IS NOT NULL
      AND c.valid_until <= ? AND ${f.sql || "1=1"}
    ORDER BY c.valid_until`).all(limite, ...(f.args || []))
    .map(c => ({ ...c, vencida: fecha.vencido(c.valid_until),
                 dias: fecha.diasEntre(fecha.hoy(), c.valid_until) }));
}

// ─── Agregar un tipo o una disciplina que no estaba ─────────────────────────
//
// El dueño lo pidió para los gastos y vale igual acá: «agregar otro si este no
// aparece en el menú, que se pueda agregar, así el sistema va tomando esos
// nuevos datos para una actualización».
//
// Entra como PROPUESTO. La diferencia importa: un tipo propuesto se puede usar
// desde ya —si no, la persona se queda sin registrar su certificado— pero sale
// marcado, y alguien decide después si se vuelve oficial. Así el sistema recoge
// la realidad sin que un dato suelto se convierta en categoría.
function proponer(cual, { code, label, habilita = 0 }, user) {
  const tabla = cual === "kind" ? "prof_credential_kinds" : "prof_disciplines";
  const limpio = String(code || "").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  if (limpio.length < 3) {
    return { ok: false, error: "CODIGO_REQUERIDO",
             detail: "El código son letras, números y guiones bajos: al menos tres." };
  }
  const texto = String(label || "").trim();
  if (texto.length < 3) {
    return { ok: false, error: "NOMBRE_REQUERIDO",
             detail: "Escriba cómo se llama, que es lo que va a ver la gente." };
  }
  const ya = db.prepare(`SELECT code, status FROM ${tabla} WHERE code = ?`).get(limpio);
  if (ya) {
    return { ok: false, error: "YA_EXISTE", code: limpio, status: ya.status,
             detail: `«${limpio}» ya está en la lista.` };
  }
  if (cual === "kind") {
    db.prepare(`INSERT INTO prof_credential_kinds
      (code, label, habilita, status, created_by) VALUES (?,?,?,'PROPUESTO',?)`)
      .run(limpio, texto, habilita ? 1 : 0, user?.id ?? null);
  } else {
    db.prepare(`INSERT INTO prof_disciplines (code, label, status, created_by)
      VALUES (?,?,'PROPUESTO',?)`).run(limpio, texto, user?.id ?? null);
  }
  return { ok: true, code: limpio, status: "PROPUESTO",
           aviso: `«${texto}» queda disponible marcado como PROPUESTO. Se puede ` +
                  `usar desde ya, y alguien de dirección decide después si pasa ` +
                  `a ser una categoría oficial del sistema.` };
}

module.exports = {
  catalogos, tiposActivos, disciplinasActivas,
  registrar, verificar, darDeBaja, dePersona, porVencer, habilitanteDe, proponer,
};
