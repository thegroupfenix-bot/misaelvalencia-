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
const { canByEither } = require("./permissionAccess");

// ─── Los catálogos, desde la base ───────────────────────────────────────────
//
// No escritos acá: el dueño pidió que las listas puedan crecer desde la
// pantalla. Una lista copiada en el código se separa de la que valida, y este
// repositorio ya pagó eso con siete copias de otra condición.

// GOS-459 · `incluirRetirados` existe para que RETIRAR SEA REVERSIBLE.
//
// Estas dos listas devolvían solo ACTIVO y PROPUESTO, que es lo correcto para
// llenar un desplegable: un tipo retirado no debe ofrecerse al registrar una
// credencial.
//
// Pero al construir la pantalla que retira —`POST /catalogs/:cual/:code/estado`,
// que existía sin pantalla— eso convertía el botón en una TRAMPA: se retira por
// error, el tipo desaparece de la única lista que hay, y no queda forma de
// volverlo a activar desde la pantalla. El servidor sí acepta reactivarlo; lo
// que no había era cómo verlo para pedirlo.
//
// Un botón irreversible por un descuido de la lectura es peor que no tener
// botón. Con la bandera, la pantalla de administración los muestra con su
// estado y el desplegable de registro sigue pidiendo solo los vigentes.
function tiposActivos(incluirRetirados = false) {
  const estados = incluirRetirados
    ? "'ACTIVO','PROPUESTO','RETIRADO'" : "'ACTIVO','PROPUESTO'";
  return db.prepare(
    `SELECT code, label, habilita, status FROM prof_credential_kinds
      WHERE status IN (${estados}) ORDER BY habilita DESC, label`).all();
}

function disciplinasActivas(incluirRetirados = false) {
  const estados = incluirRetirados
    ? "'ACTIVO','PROPUESTO','RETIRADO'" : "'ACTIVO','PROPUESTO'";
  return db.prepare(
    `SELECT code, label, status FROM prof_disciplines
      WHERE status IN (${estados}) ORDER BY label`).all();
}

function catalogos({ incluirRetirados = false } = {}) {
  return { kinds: tiposActivos(incluirRetirados),
           disciplines: disciplinasActivas(incluirRetirados) };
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
    `SELECT label, habilita, status FROM prof_credential_kinds WHERE code = ?`)
    .get(c.kind);
  const vencida = c.valid_until ? fecha.vencido(c.valid_until) : false;
  // GOS-479 · UN TIPO RETIRADO NO HABILITA A FIRMAR.
  //
  // Esta consulta buscaba el tipo SOLO POR CÓDIGO y no miraba el estado, así
  // que retirar un tipo de credencial —acción guardada por management.APROBAR,
  // cuyo propio aviso dice «RETIRADO lo saca del menú»— lo sacaba del
  // desplegable y NO revocaba nada: las credenciales ya registradas bajo ese
  // tipo seguían habilitando firmas. El botón guardado no hacía lo que dice.
  //
  // Lo que NO cambia: las firmas YA PUESTAS siguen válidas. Eran válidas cuando
  // se pusieron, y reescribir el pasado por un cambio de catálogo de hoy es
  // justo lo que haría indefendible un dictamen viejo. Esto solo decide si se
  // puede firmar DE AQUÍ EN ADELANTE.
  //
  // PROPUESTO se deja habilitando a propósito: si un tipo propuesto cuenta
  // mientras espera aprobación es una REGLA DEL NEGOCIO, y el dueño dijo «no
  // asumas reglas sin antes preguntar». Queda anotada como pregunta abierta.
  const retirado = info?.status === "RETIRADO";
  return {
    ...c,
    kind_label: info?.label || c.kind,
    kind_status: info?.status || null,
    habilita: !!info?.habilita && !retirado,
    tipo_retirado: retirado,
    verificada: !!c.verified_at,
    vencida,
    // La afirmación que el resto del sistema consulta. Las tres condiciones
    // juntas, en un solo sitio: habilitar a firmar es lo que esta tabla existe
    // para decidir, y repartirlo en tres comprobaciones sueltas es cómo se
    // desincroniza.
    sirve_para_firmar: !!info?.habilita && !retirado
      && !!c.verified_at && !vencida && !!c.number,
  };
}

// LA PUERTA QUE USA EL RESTO DEL SISTEMA
//
// Devuelve la credencial con la que una persona puede firmar en una disciplina,
// o null con el motivo. Es lo que `animalHealth` llama en vez de recibir el
// número por el cuerpo de la petición.
function habilitanteDe(userId, discipline = null) {
  // ALCANCE GLOBAL A PROPOSITO: esta consulta no se acota por empresa porque no
  // recibe un id de la petición: busca las credenciales DE UNA PERSONA, y la
  // empresa la da la persona. Todos sus llamadores pasan el id de quien actúa
  // —`req.user.id`, o el `userId` que el dictamen veterinario ya trae del
  // actor—, así que exigir además que la empresa del actor coincida con la de
  // su propia credencial no agrega nada: es la misma condición dos veces. Es el
  // mismo caso que `routes/profile.js`, exento por archivo por lo mismo.
  //
  // SI ALGÚN DÍA un llamador le pasa el id de OTRA persona recibido por la
  // petición, hay que quitar esta marca y acotar: ahí sí decidiría sobre
  // alguien ajeno.
  const filas = db.prepare(`SELECT c.*, k.habilita, k.label
     FROM prof_credentials c
     JOIN prof_credential_kinds k ON k.code = c.kind
    WHERE c.user_id = ? AND c.active = 1 AND k.habilita = 1
      AND k.status <> 'RETIRADO'
      ${discipline ? "AND c.discipline = ?" : ""}
    ORDER BY c.verified_at IS NULL, c.id`)
    .all(...(discipline ? [userId, discipline] : [userId]));

  if (!filas.length) {
    // GOS-479 · Si lo único que tiene es una credencial de un tipo RETIRADO,
    // decirle «no tiene registrada ninguna» es FALSO: sí la tiene, y el motivo
    // es otro. Un motivo equivocado manda a la persona a registrar de nuevo lo
    // que ya registró, y el que decide no se entera de que el catálogo cambió.
    const porRetiro = db.prepare(`SELECT k.label, k.code
       FROM prof_credentials c
       JOIN prof_credential_kinds k ON k.code = c.kind
      WHERE c.user_id = ? AND c.active = 1 AND k.habilita = 1
        AND k.status = 'RETIRADO'
        ${discipline ? "AND c.discipline = ?" : ""}
      ORDER BY c.id DESC LIMIT 1`)
      .get(...(discipline ? [userId, discipline] : [userId]));
    if (porRetiro) {
      return { ok: false, motivo: "TIPO_RETIRADO", kind: porRetiro.code,
               detalle: `Su credencial es de tipo «${porRetiro.label}», que la ` +
                        `administración retiró del catálogo. La credencial sigue ` +
                        `registrada, pero ese tipo ya no habilita a firmar. ` +
                        `Esto se resuelve en el catálogo, no registrando otra vez.` };
    }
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
  // ALCANCE GLOBAL A PROPOSITO: catálogo del grupo sin columna de empresa, el
  // mismo de la ruta que cambia su estado. Y acá tiene que ser global por una
  // segunda razón: comprueba que el código no se repita, y acotarlo dejaría que
  // dos empresas registraran la MISMA clase de credencial con el mismo código.
  const ya = db.prepare(`SELECT code, status FROM ${tabla} WHERE code = ?`).get(limpio);
  if (ya) {
    return { ok: false, error: "YA_EXISTE", code: limpio, status: ya.status,
             detail: `«${limpio}» ya está en la lista.` };
  }
  // GOS-479 · `habilita` ES LA FACULTAD DE FIRMAR, NO UN ADORNO DEL CATÁLOGO.
  //
  // Proponer un tipo está abierto a propósito: quien está en campo y encuentra
  // una credencial que falta la agrega sin esperar, y otro la vuelve oficial.
  // Eso NO lo cambio, es diseño del negocio.
  //
  // Lo que sí era un defecto: `habilita` llegaba CRUDO del cuerpo de la
  // petición. Cualquier usuario autenticado podía crear un tipo que habilita a
  // firmar. No completaba la cadena —verificar exige management.APROBAR— pero
  // dejaba que quien no tiene autoridad DEFINIERA de qué depende la autoridad,
  // y quien después verifica ve ese tipo en el desplegable igual que cualquier
  // otro. Ahora solo lo pone quien podría aprobarlo, y al que no, se le dice.
  const puedeHabilitar = habilita
    ? canByEither(user, "management", "APROBAR", 65).ok : true;
  const habilitaFinal = habilita && puedeHabilitar ? 1 : 0;
  if (cual === "kind") {
    db.prepare(`INSERT INTO prof_credential_kinds
      (code, label, habilita, status, created_by) VALUES (?,?,?,'PROPUESTO',?)`)
      .run(limpio, texto, habilitaFinal, user?.id ?? null);
  } else {
    db.prepare(`INSERT INTO prof_disciplines (code, label, status, created_by)
      VALUES (?,?,'PROPUESTO',?)`).run(limpio, texto, user?.id ?? null);
  }
  return { ok: true, code: limpio, status: "PROPUESTO", habilita: habilitaFinal,
           aviso: `«${texto}» queda disponible marcado como PROPUESTO. Se puede ` +
                  `usar desde ya, y alguien de dirección decide después si pasa ` +
                  `a ser una categoría oficial del sistema.`
                  + (habilita && !puedeHabilitar
                    ? ` Pidió que este tipo HABILITE A FIRMAR y eso no se lo puedo `
                      + `dar: queda sin habilitar. Habilitar a firmar lo decide `
                      + `quien aprueba, al volverlo oficial.` : "") };
}

// ─── GOS-104 · EL BLOQUEO POR CREDENCIAL VENCIDA · respuesta 18 ─────────────
//
// > «Sí, debe bloquear el dictamen de ese veterinario. Enviar alertas antes de
// >  vencimiento, bloquear al veterinario el día de vencimiento, así no podrá
// >  cargar nada en sistema hasta que actualice credencial.»
//
// ESTO CAMBIA LO QUE EL SISTEMA HACE, Y LO QUE YO HABÍA ESCRITO
//
// En `services/animalHealth.js` dejé escrito, de mi puño: «Lo que NO se hace es
// bloquear. Si una credencial vencida debe impedir firmar un dictamen es una
// regla del negocio y no la tengo; está anotada como pregunta.» La respuesta 18
// la contesta, y contesta más de lo que pregunté: no es solo el dictamen.
//
// ─── BLOQUEA LA VENCIDA, NO LA QUE FALTA ───────────────────────────────────
//
// Es la distinción que decide si esto sirve o paraliza el sistema. El dueño
// dijo «bloquear al veterinario EL DÍA DE VENCIMIENTO»: habla de una credencial
// que existía y caducó.
//
// Quien NO tiene credencial registrada no entra acá, y no es una concesión: si
// bastara con no tener credencial para quedar bloqueado, el primer día se
// bloquearía todo el mundo —nadie tiene una registrada todavía— y lo primero
// que alguien haría es desactivar el control. La credencial que FALTA ya la
// reporta `habilitanteDe` donde se firma, con su aviso.
//
// Tampoco bloquea un certificado de curso vencido. Solo las credenciales que
// HABILITAN —las que permiten firmar algo con validez ante un tercero, marcadas
// `habilita = 1`—, que es de lo que habla la respuesta: la tarjeta profesional
// del veterinario. Un diploma de un curso de alturas caducado es otra
// conversación y tiene su propio aviso en SST.
function bloqueoPorVencimiento(userId, discipline = null) {
  if (!userId) return { bloqueado: false };
  // `discipline` existe para el DICTAMEN, que no pregunta lo mismo: un
  // veterinario con la tarjeta de medicina veterinaria vencida y un certificado
  // de SST vigente puede trabajar —no está bloqueado en general— y NO puede
  // firmar un dictamen veterinario. La regla es una sola y la disciplina es el
  // parámetro; tenerla escrita dos veces fue el defecto de GOS-104.
  const h = habilitanteDe(userId, discipline);
  if (h.ok || h.motivo !== "VENCIDA") return { bloqueado: false, motivo: h.motivo };

  // ─── GOS-107 · EL CALLEJÓN SIN SALIDA, QUE ERA MÍO ────────────────────────
  //
  // Mi primera versión se quedaba en el motivo de `habilitanteDe` y bloqueaba.
  // El auditor de uso real lo probó paso a paso y encontró lo que yo no:
  //
  //   1. el veterinario queda bloqueado;
  //   2. el mensaje le dice «registre la credencial actualizada, el bloqueo se
  //      levanta solo»;
  //   3. la registra… Y SIGUE BLOQUEADO.
  //
  // La causa: `habilitanteDe` exige que la credencial esté VERIFICADA POR OTRA
  // PERSONA para habilitar —regla correcta y anterior a esto—, así que la nueva
  // no contaba y la vieja seguía dictando el motivo. La persona no tenía NINGUNA
  // acción propia que levantara el bloqueo: tenía que esperar a que alguien de
  // nivel 65 se la verificara, y el mensaje no lo decía.
  //
  // Y MI PRUEBA NO LO ATRAPÓ, que es lo que más me importa de este arreglo.
  // Afirmaba que `POST /credentials` devuelve 200 con el bloqueo puesto —o sea,
  // que la exención existe— y daba por hecho que registrarla levantaba el
  // bloqueo. Probé la puerta, no la salida.
  //
  // LA CORRECCIÓN: una credencial habilitante NO VENCIDA levanta el bloqueo
  // aunque esté sin verificar. Y es coherente con lo que el sistema ya hacía:
  // quien NUNCA tuvo credencial no está bloqueado, así que quien acaba de
  // registrar la suya y espera verificación no puede estar peor que él.
  //
  // Lo que NO se afloja: el DICTAMEN sigue exigiendo la credencial verificada,
  // porque `habilitanteDe` no cambió. O sea, el veterinario vuelve a trabajar y
  // NO puede firmar dictámenes hasta que alguien se la verifique. Son las dos
  // mitades de la respuesta 18 y cada una en su sitio.
  // ALCANCE GLOBAL A PROPOSITO: mismo caso que `habilitanteDe`, del que esto es
  // la mitad que mira si hay una credencial vigente de la MISMA persona. No
  // llega ningún id por la petición.
  const enTramite = db.prepare(`SELECT c.id, c.valid_until
     FROM prof_credentials c
     JOIN prof_credential_kinds k ON k.code = c.kind
    WHERE c.user_id = ? AND c.active = 1 AND k.habilita = 1
      -- GOS-479 · HOY ESTA LÍNEA NO DECIDE NADA, Y QUEDA DICHO.
      --
      -- La escribí creyendo que cerraba el mismo agujero que las otras dos, la
      -- saboteé para comprobarlo, y la prueba siguió verde. El motivo: esta
      -- función sale temprano si habilitanteDe no dice VENCIDA (arriba), y con
      -- el tipo retirado el motivo ya es TIPO_RETIRADO, así que esta consulta
      -- NO SE ALCANZA con un tipo retirado.
      --
      -- Se queda por si esa salida temprana cambia. Pero se queda DICHO que no
      -- está defendiendo nada hoy: un filtro que parece protección y no lo es
      -- es peor que no tenerlo, porque nadie busca el agujero donde ya ve un
      -- candado. Si algún día alguien la hace alcanzable, la prueba que la
      -- acompaña dice exactamente qué habría que empezar a afirmar.
      AND k.status <> 'RETIRADO'
      AND (c.valid_until IS NULL OR substr(c.valid_until, 1, 10) >= ?)
      ${discipline ? "AND c.discipline = ?" : ""}
    ORDER BY c.id DESC LIMIT 1`)
    .get(...(discipline ? [userId, fecha.hoy(), discipline] : [userId, fecha.hoy()]));

  if (enTramite) {
    return { bloqueado: false, motivo: "RENOVACION_EN_TRAMITE",
             credencial_en_tramite: enTramite.id,
             detalle: "Tiene una credencial habilitante vigente pendiente de " +
                      "verificación. Puede trabajar; para FIRMAR DICTÁMENES hace " +
                      "falta que otra persona la verifique." };
  }

  return {
    bloqueado: true,
    credencial: h.credencial,
    detalle: `Su ${h.credencial.kind_label.toLowerCase()} N° ${h.credencial.number} ` +
             `está VENCIDA desde el ${h.credencial.valid_until}. Mientras esté ` +
             `vencida no puede registrar nada en el sistema. Registre la ` +
             `credencial actualizada —el módulo de credenciales sigue abierto— y ` +
             `el bloqueo se levanta al guardarla, sin esperar a que nadie la ` +
             `verifique. Para FIRMAR DICTÁMENES sí hace falta que otra persona la ` +
             `verifique. Consultar sigue abierto.`,
  };
}

// ─── Las alertas ANTES del vencimiento ──────────────────────────────────────
//
// «Enviar alertas antes de vencimiento.» `porVencer` ya listaba lo que caduca
// para el tablero, y un tablero es algo que alguien tiene que ir a mirar. Una
// alerta es algo que llega.
//
// Se avisa A LA PERSONA y a los jefes de RECURSOS HUMANOS, que es el área que
// el dueño creó para esto. A la persona porque es quien renueva; a recursos
// humanos porque es quien responde de que el equipo pueda trabajar, y porque
// el día del vencimiento esa persona queda bloqueada y alguien tiene que
// haberlo visto venir.
//
// LOS HITOS SON TRES Y NO UNO, y tiene motivo: una sola alerta a treinta días
// se lee, se posterga y se olvida. Sesenta días es para empezar el trámite
// —renovar una tarjeta profesional no es inmediato—, treinta para insistir y
// siete para el aviso que ya nombra el bloqueo.
//
// NO REPITE: cada hito avisa UNA vez por credencial. Un aviso diario de lo
// mismo es cómo se enseña a ignorar la bandeja, y esa bandeja es la misma donde
// llegan las autorizaciones de plata.
const HITOS_DE_AVISO = [60, 30, 7];

function avisarVencimientos({ hoy = null } = {}) {
  const avisos = require("./avisos");
  const dia = String(hoy || fecha.hoy()).slice(0, 10);

  // ─── POR QUÉ ESTE BARRIDO NO USA `porVencer` ──────────────────────────────
  //
  // Lo usaba, y una prueba lo encontró: `porVencer` acota por el usuario que
  // pregunta —`filterFor(user)` con usuario nulo devuelve «sin alcance»— así
  // que el barrido, que corre SIN usuario porque es un proceso del sistema,
  // recibía una lista VACÍA y no avisaba nunca. Un avisador que no avisa es el
  // peor defecto posible de un avisador: parece puesto.
  //
  // Esa conducta de `porVencer` es CORRECTA para lo que hace —alimentar el
  // tablero de alguien, que solo debe ver lo suyo— así que no se toca. Lo que
  // cambia es que el barrido tiene su propia consulta.
  //
  // ALCANCE GLOBAL A PROPOSITO: avisar de una credencial por vencer es
  // vigilancia, y tiene que ver las de TODAS las empresas del grupo. Acotarla
  // dejaría a los veterinarios de las otras empresas sin aviso y bloqueados de
  // golpe el día del vencimiento, que es exactamente lo que el dueño pidió
  // evitar. Es la misma decisión que `stuckDocuments` en facturación
  // electrónica, y por el mismo motivo.
  const limite = fecha.diaLocalDe(
    new Date(Date.parse(`${dia}T12:00:00Z`) + Math.max(...HITOS_DE_AVISO) * 86400000)
      .toISOString());
  const porVencerLista = db.prepare(`SELECT c.id, c.user_id, c.kind, c.title,
            c.number, c.valid_until, u.name, u.username
     FROM prof_credentials c
     JOIN prof_credential_kinds k ON k.code = c.kind
     JOIN users u ON u.id = c.user_id
    WHERE c.active = 1 AND u.active = 1 AND k.habilita = 1
      -- GOS-479 · Avisar «renueve» de un tipo RETIRADO es pedirle a alguien
      -- que renueve algo que ya no habilita nada: la misma clase que GOS-458,
      -- el aviso que ordenaba hacer lo imposible. Si el tipo vuelve a ACTIVO,
      -- el aviso vuelve solo, porque la clave es por credencial y por hito.
      AND k.status <> 'RETIRADO'
      AND c.valid_until IS NOT NULL AND c.valid_until <= ?
    ORDER BY c.valid_until`).all(limite);

  const enviados = [];
  for (const c of porVencerLista) {
    const dias = fecha.diasEntre(dia, c.valid_until);
    // Ya vencida: eso no es una alerta previa, es el bloqueo, y lo dice el
    // bloqueo. Avisar «va a vencer» de algo vencido sería mentir.
    if (dias < 0) continue;
    // El hito que corresponde: el más pequeño que todavía la cubre.
    const hito = HITOS_DE_AVISO.filter(h => dias <= h).sort((a, b) => a - b)[0];
    if (hito === undefined) continue;

    const kind = `CREDENCIAL_POR_VENCER_${hito}`;
    // Una vez por credencial y por hito. La clave del aviso lleva el id de la
    // credencial, así que renovarla y que la nueva se acerque a su vencimiento
    // vuelve a avisar, que es lo correcto.
    const ya = db.prepare(`SELECT id FROM authority_notices
      WHERE notice_kind = ? AND title LIKE ?`).get(kind, `%#${c.id}%`);
    if (ya) continue;

    const titulo = dias === 0
      ? `Su credencial VENCE HOY (#${c.id})`
      : `Su credencial vence en ${dias} día(s) (#${c.id})`;
    const cuerpo =
      `${c.title}${c.number ? ` N° ${c.number}` : ""} vence el ${c.valid_until}. ` +
      (hito === 7
        ? `El día del vencimiento NO podrá registrar nada en el sistema hasta ` +
          `actualizarla. Renuévela antes.`
        : `Empiece el trámite de renovación: el día del vencimiento queda ` +
          `bloqueado para registrar en el sistema.`);

    const aPersona = avisos.avisarAPersona({ userId: c.user_id,
      kind, title: titulo, body: cuerpo });

    // Y a recursos humanos, que es quien responde de que el equipo pueda
    // trabajar. Si el área no existe o no tiene jefe, `avisarAlArea` lo dice y
    // acá se devuelve: un aviso que no llegó a nadie no se cuenta como enviado.
    const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
      .get(c.user_id)?.organization_id ?? null;
    const aRh = avisos.avisarAlArea({ areaCode: "RECURSOS_HUMANOS",
      organizationId: org, kind,
      title: `${c.name || c.username}: credencial por vencer (#${c.id})`,
      body: cuerpo });

    enviados.push({ credential_id: c.id, user_id: c.user_id, dias, hito,
                    a_la_persona: aPersona.ok === true,
                    a_recursos_humanos: aRh.notificados.length,
                    ...(aRh.motivo ? { rh_motivo: aRh.motivo } : {}) });
  }
  return { ok: true, dia, hitos: HITOS_DE_AVISO, avisados: enviados };
}

module.exports = {
  catalogos, tiposActivos, disciplinasActivas,
  registrar, verificar, darDeBaja, dePersona, porVencer, habilitanteDe, proponer,
  bloqueoPorVencimiento, avisarVencimientos, HITOS_DE_AVISO,
};
