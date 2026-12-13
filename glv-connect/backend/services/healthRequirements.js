"use strict";
// GOS-226 · P2 · Requisitos sanitarios: abiertos, y aplicados a cada lote.
//
// LO QUE EL DUEÑO PIDIÓ, Y SON DOS COSAS
//
//   1. Que los requisitos se puedan agregar según el destino, desde el
//      superadministrador, y se apliquen en cada operación. Eso es ingeniería
//      y es lo que hay acá.
//
//   2. Que se carguen los que hoy exigen la zona MENA, Argelia, China y el
//      Golfo Pérsico, y los de origen de Brasil, Colombia, Uruguay, Argentina
//      y Chile.
//
// SOBRE LO SEGUNDO, LA TÉCNICA ES DISTINTA DE LO QUE EL PEDIDO SUGIERE, Y
// CONVIENE QUE QUEDE ESCRITO
//
// No se teclea un protocolo sanitario de memoria. Un requisito inventado hace
// que un lote PAREZCA apto: el dictamen se firma, el embarque sale, y el
// rechazo ocurre en el puerto de llegada, con los animales a bordo. Entre no
// tener el requisito cargado —que el sistema avisa— y tenerlo mal, lo segundo
// es peor, porque no avisa nada.
//
// Así que la columna `legal_basis` es el eje: un requisito que trae el sistema
// SIEMPRE dice de dónde salió. Uno que teclea una persona puede no citar
// fuente —su veterinario sabe cosas que no están en un decreto a mano— pero el
// sistema lo MARCA en la lista y en el expediente, para que al revisar se vea
// cuáles están respaldados y cuáles son de palabra. No se bloquea: se
// distingue.
//
// ─── Y EL EMPAREJAMIENTO ES EXPLÍCITO, NUNCA POR PARECIDO ───────────────────
//
// Para decir si un lote cumple un requisito hay que saber qué dato lo
// satisface. El requisito lo declara en `satisfies_with`. Emparejar por
// parecido entre «Brucelosis (Rosa de Bengala)» y una prueba llamada
// «brucella» es exactamente cómo se da por cumplido un requisito con la prueba
// equivocada. Un requisito sin clave queda como DE VERIFICACIÓN MANUAL, que es
// la verdad, y no como cumplido ni como incumplido.

const db = require("../db/database");
const tenant = require("./tenantScope");
const fecha = require("../utils/fechaLocal");

function fail(error, detail) { return { ok: false, error, detail }; }

// Las clases de requisito, y cuáles puede comprobar el sistema solo.
//
// Declarar como automática una clase que el sistema no sabe comprobar sería
// peor que dejarla manual: el expediente diría «cumple» sin haber mirado nada.
const CLASES = {
  PRUEBA_DIAGNOSTICA: { nombre: "Prueba diagnóstica", automatica: true,
    como: "Se busca una prueba del lote cuya enfermedad o nombre coincida " +
          "EXACTO con la clave del requisito, con resultado negativo y vigente " +
          "a la fecha de embarque." },
  CUARENTENA: { nombre: "Cuarentena", automatica: true,
    como: "Se comparan los días entre el inicio y el fin de cuarentena del " +
          "lote contra los días que exige el requisito." },
  IDENTIFICACION: { nombre: "Identificación individual", automatica: true,
    como: "Se cuenta que haya un animal identificado por cada cabeza del lote." },
  VACUNACION:   { nombre: "Vacunación", automatica: false },
  TRATAMIENTO:  { nombre: "Tratamiento", automatica: false },
  INSPECCION:   { nombre: "Inspección oficial", automatica: false },
  CERTIFICADO:  { nombre: "Certificado sanitario", automatica: false },
  TRANSPORTE:   { nombre: "Condición de transporte", automatica: false },
  DOCUMENTO:    { nombre: "Documento", automatica: false },
};

// Los requisitos NO son de una empresa: son lo que exige una autoridad. Las
// tres empresas del grupo que exporten de Colombia a Argelia enfrentan los
// mismos. Separarlos por empresa haría que cada una mantuviera su copia, y la
// copia que nadie actualiza es la que embarca mal.
//
// Lo que sí se exige es un actor: quién agregó o desactivó un requisito queda
// registrado, porque de eso depende un dictamen.
function actor(userId) {
  if (!userId) {
    return fail("USUARIO_REQUERIDO",
      "Agregar o quitar un requisito sanitario es un acto con autor: de esto " +
      "depende si un lote sale o no.");
  }
  const s = tenant.scope({ id: userId });
  if (!s.ok) return fail(s.error, s.detail);
  return { ok: true, userId };
}

// ─── Mantenimiento ──────────────────────────────────────────────────────────

function clases() {
  return { ok: true, clases: Object.entries(CLASES).map(([code, c]) => ({
    code, ...c })) };
}

function requisitos({ origen = null, destino = null, especie = null,
                      incluirInactivos = false } = {}) {
  const cond = [];
  const args = [];
  if (origen) { cond.push("origin_country = ?"); args.push(origen); }
  if (destino) { cond.push("destination_country = ?"); args.push(destino); }
  if (especie) { cond.push("(species_code = ? OR species_code = '*')"); args.push(especie); }
  if (!incluirInactivos) cond.push("active = 1");

  const filas = db.prepare(`SELECT * FROM health_requirements
    ${cond.length ? "WHERE " + cond.join(" AND ") : ""}
    ORDER BY destination_country, origin_country, mandatory DESC, name`).all(...args);

  return { ok: true,
    requisitos: filas.map(r => ({ ...r,
      clase: CLASES[r.requirement_kind]?.nombre || r.requirement_kind,
      automatica: !!CLASES[r.requirement_kind]?.automatica,
      // Lo que distingue un requisito respaldado de uno de palabra. No se
      // bloquea el segundo: se ve.
      sin_fuente: !r.legal_basis,
      sin_clave_de_verificacion: !!CLASES[r.requirement_kind]?.automatica && !r.satisfies_with,
    })),
    total: filas.length,
    sin_fuente: filas.filter(r => !r.legal_basis).length };
}

// GOS-356 · ¿EXISTE ESE PAÍS? El argumento ya estaba escrito, una columna al lado.
//
// `confirmarRuta` valida la ESPECIE contra su catálogo, con el motivo explicado:
// «se podría confirmar CO→DZ (BOVINO) mientras los lotes viajan como
// BOV_NOVILLO, y la confirmación no se aplicaría a ningún lote: quedaría una
// fila que dice que la ruta está confirmada y un expediente que sigue
// advirtiendo, sin que nadie entienda por qué».
//
// El mismo argumento, palabra por palabra, vale para el PAÍS, y nadie lo hizo.
// Hoy se puede confirmar «CO→SDN» o cargarle requisitos: el formato lo acepta
// —admite dos o tres letras— y queda una fila diciendo que la ruta está
// habilitada que la cotización, ya validada contra el catálogo (GOS-354), nunca
// va a emparejar. Los dos lados en desacuerdo, cada uno convencido de tener
// razón, y el expediente de «CO→SD» seguiría diciendo que nadie cargó nada
// mientras los requisitos existen bajo otro nombre.
//
// Va en una sola función y no copiada en cada sitio: la regla escrita dos veces
// es lo que se arregla una sola vez, y es el defecto que más veces he cerrado en
// este repositorio.
function paisDelCatalogo(code) {
  return db.prepare(
    "SELECT 1 FROM country_catalog WHERE code = ? AND active = 1").get(code);
}

function fallaDePais(origen, destino) {
  for (const [campo, valor] of [["origen", origen], ["destino", destino]]) {
    if (!paisDelCatalogo(valor)) {
      return fail("PAIS_DESCONOCIDO",
        `«${valor}» no es un país del catálogo (${campo}). Use el código de dos ` +
        `letras: CO, DZ, SA. Un país que no está en el catálogo deja una fila ` +
        `que dice que la ruta está habilitada y que la cotización nunca va a ` +
        `emparejar, porque ella sí valida contra el catálogo.`);
    }
  }
  return null;
}

function crearRequisito(b = {}, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;

  const origen = String(b.origin_country ?? "").trim().toUpperCase();
  const destino = String(b.destination_country ?? "").trim().toUpperCase();
  const especie = String(b.species_code ?? "*").trim().toUpperCase() || "*";
  const clase = String(b.requirement_kind ?? "").trim().toUpperCase();
  const nombre = String(b.name ?? "").trim();

  if (!/^[A-Z]{2,3}$/.test(origen) || !/^[A-Z]{2,3}$/.test(destino)) {
    return fail("PAIS_INVALIDO",
      "El origen y el destino van como código de país (CO, BR, DZ, CN, AE).");
  }
  {
    // El formato no alcanza: admite tres letras, así que «SDN» pasaba.
    const mal = fallaDePais(origen, destino);
    if (mal) return mal;
  }
  if (!CLASES[clase]) {
    return fail("CLASE_INVALIDA",
      `'${clase}' no es una clase de requisito. Son: ${Object.keys(CLASES).join(", ")}.`);
  }
  if (!nombre) {
    return fail("NOMBRE_REQUERIDO",
      "Un requisito sin nombre no se puede exigir ni explicar al veterinario.");
  }
  if (especie !== "*" && !db.prepare(
      "SELECT 1 FROM animal_species WHERE code = ? AND active = 1").get(especie)) {
    return fail("ESPECIE_DESCONOCIDA",
      `'${especie}' no es una especie activa. Use '*' si el requisito aplica a todas.`);
  }

  // Los días no se inventan: si vienen, tienen que ser números enteros no
  // negativos. Un `lead_days` de «15 días» escrito como texto se convertiría
  // en cero y el requisito dejaría de avisar con antelación.
  const dias = (v, campo) => {
    if (v === undefined || v === null || v === "") return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) return { error: campo };
    return n;
  };
  const lead = dias(b.lead_days, "lead_days");
  const vig = dias(b.validity_days, "validity_days");
  if (lead?.error || vig?.error) {
    return fail("DIAS_INVALIDOS",
      "Los días de antelación y de vigencia van como número entero de días.");
  }

  const ya = db.prepare(`SELECT id, active FROM health_requirements
    WHERE origin_country = ? AND destination_country = ? AND species_code = ?
      AND requirement_kind = ? AND name = ?`)
    .get(origen, destino, especie, clase, nombre);
  if (ya) {
    return fail("REQUISITO_DUPLICADO",
      ya.active
        ? `Ese requisito ya está cargado para ${origen}→${destino}.`
        : `Ese requisito existe pero está desactivado (número ${ya.id}): ` +
          `reactívelo en vez de crear otro, o el histórico queda partido en dos.`);
  }

  const info = db.prepare(`INSERT INTO health_requirements
    (origin_country, destination_country, species_code, requirement_kind, name,
     description, mandatory, lead_days, validity_days, issued_by, legal_basis,
     satisfies_with, source_kind, created_by, created_at, active)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`)
    .run(origen, destino, especie, clase, nombre,
         b.description || null, b.mandatory === false ? 0 : 1,
         lead, vig, b.issued_by || null, b.legal_basis || null,
         b.satisfies_with ? String(b.satisfies_with).trim() : null,
         b.source_kind || "MANUAL", userId, fecha.hoy());

  return { ok: true, id: info.lastInsertRowid,
    // El aviso viaja con la respuesta para que la pantalla lo muestre al
    // guardar, no en una revisión posterior que nadie hace.
    avisos: [
      !b.legal_basis && { tipo: "SIN_FUENTE",
        detalle: "El requisito quedó SIN fuente citada. Vale igual, y aparece " +
                 "marcado en la lista y en el expediente: al revisar se verá " +
                 "cuáles están respaldados y cuáles son de palabra." },
      CLASES[clase].automatica && !b.satisfies_with && { tipo: "SIN_CLAVE",
        detalle: `'${CLASES[clase].nombre}' es una clase que el sistema puede ` +
                 `comprobar solo, pero sin clave de verificación queda MANUAL. ` +
                 `${CLASES[clase].como}` },
    ].filter(Boolean) };
}

// ─── GOS-337 · La confirmación de que el catálogo de una ruta está completo ──
//
// `health_requirements` dice qué se cargó, y NADA decía si lo cargado es todo
// lo que el destino exige. Medido: con UN requisito de los doce que una ruta
// real exige, satisfecho, `expedienteDeLote` respondía `verdicto: "COMPLETO"`
// y `aviso: null`.
//
// O sea que cargar un catálogo PARCIAL era peor que no cargar nada: sin
// requisitos el sistema avisa «nadie los ha cargado, consúltelos con la
// autoridad antes de embarcar», y con tres de doce decía «completo» sin una
// sola salvedad. El dueño pidió en P2 que se carguen los requisitos reales de
// la zona MENA, Argelia, China y el golfo pérsico; cargarlos ENCIMA de este
// defecto habría convertido un aviso honesto en un verde falso.
//
// Por eso la confirmación es de una PERSONA y contra una FUENTE, y no un
// recuento de filas: el sistema no puede saber si faltan requisitos que nadie
// cargó. Es exactamente la misma razón por la que un requisito de clase no
// automática sale MANUAL en vez de darse por cumplido.
// GOS-361 · UNA CONFIRMACIÓN SIN REQUISITOS NO CONFIRMA NADA.
//
// Lo encontré con la misma pregunta que GOS-360 —¿cómo haría esto alguien que no
// quiere que se note?— y lo medí antes de afirmarlo:
//
//   confirmar ruta CO→LY           → ok (1 requisito)
//   desactivar ese requisito       → ok
//   requisitos activos: 0 · ruta SIGUE CONFIRMADA: true
//
// `confirmarRuta` PROHÍBE confirmar con cero requisitos, y el motivo está
// escrito: «confirmar que el catálogo está completo cuando está vacío diría que
// el destino no exige nada, y eso no es cierto de ningún destino». Pero
// desactivar el último requisito DESPUÉS llega al mismo estado prohibido, y
// nada lo notaba. La guarda estaba en una puerta y al estado se llegaba por
// otra: exactamente el patrón de GOS-360.
//
// Lo que eso rompe: `expedienteDeLote` usa la confirmación para decir COMPLETO,
// y con cero requisitos la lista de faltantes está vacía. O sea que el
// expediente diría «cumple todo» porque NO HAY NADA contra qué compararlo. Un
// expediente que parece en regla por ausencia de exigencias es el peor resultado
// posible de este módulo.
//
// SE DERIVA, no se bloquea el desactivar: quitar un requisito que de verdad dejó
// de aplicar es legítimo, y bloquearlo amurallaría una acción correcta. Lo que
// cambia es que la confirmación deja de valer mientras no haya nada que
// confirmar, y vuelve a valer sola en cuanto se cargue un requisito.
//
// NO va dentro de `rutaConfirmada` —que es la búsqueda cruda de la fila— porque
// `retirarRuta` la usa para comprobar que hay algo que retirar: si devolviera
// nulo, no se podría retirar una ruta para dejar escrito su motivo, que es
// justamente lo que uno querría poder hacer en este caso.
function confirmacionVigente(origen, destino, especie) {
  const fila = rutaConfirmada(origen, destino, especie);
  if (!fila) return null;
  if (fecha.vencido(fila.valid_until)) return null;

  const cuantos = db.prepare(`SELECT COUNT(*) c FROM health_requirements
     WHERE origin_country = ? AND destination_country = ?
       AND (species_code = ? OR species_code = '*') AND active = 1`)
    .get(String(origen || "").toUpperCase(),
         String(destino || "").toUpperCase(),
         String(especie || "").toUpperCase()).c;
  if (cuantos === 0) return null;

  return fila;
}

function rutaConfirmada(origen, destino, especie) {
  return db.prepare(`SELECT * FROM health_requirement_routes
     WHERE origin_country = ? AND destination_country = ?
       AND species_code = ? AND withdrawn_at IS NULL`)
    .get(String(origen || "").toUpperCase(),
         String(destino || "").toUpperCase(),
         String(especie || "").toUpperCase()) || null;
}

// GOS-352 · ¿Se puede COTIZAR a este destino?
//
// EL DEFECTO QUE CIERRA
//
// `health_requirement_routes` dice qué parejas origen-destino alguien confirmó y
// cuáles retiró, y NADA fuera del módulo de ganadería la consultaba. Medido: la
// única referencia a esta tabla en todo el servidor estaba en
// `routes/livestock.js`. O sea que hoy se puede emitir una cotización a un
// destino cuya ruta una persona RETIRÓ a propósito, y nadie se entera hasta el
// puerto de llegada. La nota de la cola lo dice sin rodeos: «cotizar a un
// destino cerrado es exactamente el error que cuesta un contenedor devuelto».
//
// LAS TRES RESPUESTAS, Y POR QUÉ NO SON DOS
//
// La nota pedía «no avisar, BLOQUEAR». Aplicado tal cual sobre una tabla que
// está a medio cargar, mañana no se podría cotizar a NINGÚN destino: el catálogo
// tiene 50 países y las rutas confirmadas son muchas menos. Eso no es mejorar,
// es romper lo que funciona, y se habría revertido en un día.
//
// La distinción que lo resuelve sin decidir nada que no me toque:
//
//   RETIRADA  · una PERSONA afirmó que esa ruta está cerrada, con fecha, autor y
//               motivo. Eso es una afirmación, y se BLOQUEA.
//   SIN_DATO  · nadie ha dicho nada. Eso es silencio, no una afirmación, y el
//               sistema no puede saber si la ruta está cerrada o si solo falta
//               cargarla. Se AVISA y queda registrado, no se bloquea.
//   CONFIRMADA· alguien respondió por ella y sigue vigente. Pasa.
//
// Tratar el silencio como un cierre sería inventar una regla de negocio; tratar
// un cierre declarado como un aviso sería desoír a quien lo declaró. Son dos
// errores distintos y cada uno tiene su respuesta.
//
// POR ESPECIE, NO: medido y dicho. `pc_products` —de donde sale el producto de
// una cotización— NO declara especie, así que no hay forma honesta de resolver
// qué especie se está cotizando. Por eso la pregunta se hace por PAREJA
// origen-destino: si alguna ruta de esa pareja sigue vigente, el destino está
// abierto para algo; si TODAS fueron retiradas, está cerrado. Inventar un puente
// de categoría a especie habría puesto un bloqueo sobre una equivalencia que
// nadie confirmó, y un bloqueo mal fundado se desactiva entero a la primera
// queja, con lo cual el que sí estaba bien se va con él.
function admisibilidadDeRuta(origen, destino) {
  const o = String(origen || "").trim().toUpperCase();
  const d = String(destino || "").trim().toUpperCase();
  if (!o || !d) return { estado: "SIN_DATO", vigentes: 0, retiradas: 0 };

  // ALCANCE GLOBAL A PROPOSITO: el catálogo de rutas es común a las tres
  // empresas, y es la decisión de diseño que ya está escrita veinte líneas más
  // abajo: lo que exige Argelia no cambia según quién exporte.
  const filas = db.prepare(
    `SELECT withdrawn_at, withdraw_reason, species_code, withdrawn_by, valid_until,
            prev_withdraw_reason, prev_withdrawn_at, reopened_at
       FROM health_requirement_routes
      WHERE origin_country = ? AND destination_country = ?`).all(o, d);

  const retiradas = filas.filter(f => f.withdrawn_at);
  const noRetiradas = filas.filter(f => !f.withdrawn_at);

  // GOS-353 · LA HABILITACIÓN QUE CADUCÓ.
  //
  // `fecha.vencido` compara contra el día LOCAL de la operación y no contra el
  // reloj del servidor, que corre en UTC: en Bogotá son cinco horas menos, y una
  // comparación en UTC declara vencido un papel que todavía vale durante cinco
  // horas de cada día. Es el mismo defecto del reloj que esta sesión ya cerró
  // tres veces, así que se usa el ayudante y no `new Date()`.
  //
  // Y hereda de ahí otra cosa que importa: un `valid_until` ILEGIBLE no se
  // declara vencido. Es el mismo criterio que el silencio de GOS-352 — no
  // interpretar lo que no se entiende— y evita que un dato mal tecleado cierre
  // un destino abierto.
  const vigentes  = noRetiradas.filter(f => !fecha.vencido(f.valid_until));
  const vencidas  = noRetiradas.filter(f =>  fecha.vencido(f.valid_until));

  if (vigentes.length) {
    // GOS-360 · Si alguna de las vigentes fue REABIERTA tras un cierre, se dice.
    // La ruta está habilitada —no se bloquea— pero quien cotiza merece saber que
    // ese destino estuvo cerrado y por qué: es la diferencia entre una ruta que
    // nunca tuvo problema y una que se reabrió después de un brote.
    const reabierta = vigentes.find(f => f.prev_withdraw_reason);
    return { estado: "CONFIRMADA", vigentes: vigentes.length,
             retiradas: retiradas.length, vencidas: vencidas.length,
             ...(reabierta ? {
               reabierta_tras: reabierta.prev_withdraw_reason,
               reabierta_el: reabierta.reopened_at ?? null,
             } : {}) };
  }

  // VENCIDA antes que RETIRADA cuando hay de las dos: quien lo lea tiene que
  // saber que el papel caducó —se renueva— y no que el destino se cerró, que es
  // otro problema y se busca en otro lado.
  if (vencidas.length) {
    const u = vencidas[vencidas.length - 1];
    return { estado: "VENCIDA", vigentes: 0, retiradas: retiradas.length,
             vencidas: vencidas.length, vencio: u.valid_until || null };
  }
  if (retiradas.length) {
    const u = retiradas[retiradas.length - 1];
    return { estado: "RETIRADA", vigentes: 0, retiradas: retiradas.length,
             vencidas: vencidas.length,
             // El motivo viaja con la respuesta: un bloqueo que no dice por qué
             // se lee como una falla del sistema y alguien lo termina quitando.
             motivo: u.withdraw_reason || null, desde: u.withdrawn_at || null };
  }
  return { estado: "SIN_DATO", vigentes: 0, retiradas: 0 };
}

/** Las rutas con catálogo confirmado, para que la pantalla muestre cuáles. */
function rutasConfirmadas(userId = null) {
  // El nombre del confirmador va acotado: un LEFT JOIN pelado sobre `users`
  // nombra al personal de otra empresa, que es el defecto que cerré en la
  // bitácora del cliente en GOS-221. El catálogo de rutas SÍ es común a las
  // tres —esa es la decisión de diseño, porque lo que exige Argelia no cambia
  // según quién exporte— pero el nombre de quien confirmó no lo es.
  const f = tenant.filterFor({ id: userId }, { alias: "u" });
  const sql = f.ok ? (f.sql || "1=1") : "1=1";
  const args = f.ok ? (f.args || []) : [];
  const filas = db.prepare(`SELECT r.*, u.name AS confirmed_by_name
      FROM health_requirement_routes r
      LEFT JOIN users u ON u.id = r.confirmed_by AND ${sql}
     ORDER BY r.origin_country, r.destination_country, r.species_code`).all(...args);
  return { ok: true,
    // Queda la procedencia sin nombrar a una persona ajena: «confirmado» sin
    // decir por quién no se puede defender, y el nombre del empleado de otra
    // empresa no es asunto de quien lee.
    rutas: filas.map(r => ({ ...r,
      confirmed_by_name: r.confirmed_by_name
        ?? (r.confirmed_by ? "otra empresa del grupo" : null) })) };
}

/** Una persona afirma que el catálogo de una ruta está completo. */
function confirmarRuta(b = {}, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;

  const origen = String(b.origin_country ?? "").trim().toUpperCase();
  const destino = String(b.destination_country ?? "").trim().toUpperCase();
  const especie = String(b.species_code ?? "").trim().toUpperCase();
  if (!origen || !destino || !especie) {
    return fail("RUTA_INCOMPLETA",
      "La confirmación va por origen, destino y especie: lo que exige Argelia " +
      "para bovino no es lo que exige para ovino.");
  }

  // GOS-356 · El país, con el mismo argumento que la especie de veinte líneas
  // más abajo: confirmar «CO→SDN» dejaría una fila que dice que la ruta está
  // habilitada y que la cotización —que sí valida contra el catálogo— nunca va a
  // emparejar, mientras el expediente de «CO→SD» sigue diciendo que nadie cargó
  // nada.
  {
    const mal = fallaDePais(origen, destino);
    if (mal) return mal;
  }

  // La especie va contra el catálogo, igual que al cargar un requisito. Sin
  // esto se podría confirmar «CO→DZ (BOVINO)» mientras los lotes viajan como
  // BOV_NOVILLO, y la confirmación no se aplicaría a ningún lote: quedaría una
  // fila que dice que la ruta está confirmada y un expediente que sigue
  // advirtiendo, sin que nadie entienda por qué. Una confirmación que no
  // confirma nada es peor que ninguna. Lo encontré escribiendo la prueba: mis
  // propios casos usaban «BOVINO», que no es un código del catálogo, y la
  // confirmación lo aceptaba mientras que cargar un requisito con esa especie
  // ya se rechazaba desde antes.
  if (especie !== "*" && !db.prepare(
      "SELECT 1 FROM animal_species WHERE code = ? AND active = 1").get(especie)) {
    return fail("ESPECIE_DESCONOCIDA",
      `'${especie}' no es una especie activa del catálogo. Use el código tal ` +
      `como lo trae 'GET /livestock/species', o '*' si la confirmación cubre ` +
      `todas.`);
  }

  // Sin fuente no hay confirmación. Es la misma regla que el requisito «de
  // palabra», pero acá no admite excepción: el requisito sin fuente se carga y
  // queda MARCADO, mientras que esta fila es la que APAGA el aviso del
  // expediente. Una afirmación que apaga un aviso tiene que poder defenderse.
  const fuente = String(b.source ?? "").trim();
  if (fuente.length < 10) {
    return fail("FUENTE_REQUERIDA",
      "Diga contra qué se confirmó: el certificado bilateral, la resolución, " +
      "la consulta a la autoridad y su fecha. Esta fila es la que hace que el " +
      "expediente deje de advertir, así que tiene que poder defenderse ante " +
      "quien pregunte por qué el lote salió.");
  }

  // Confirmar una ruta SIN requisitos cargados diría «completo: no exige
  // nada», que de ningún destino es cierto.
  const cuantos = db.prepare(`SELECT COUNT(*) c FROM health_requirements
     WHERE origin_country = ? AND destination_country = ?
       AND (species_code = ? OR species_code = '*') AND active = 1`)
    .get(origen, destino, especie).c;
  if (cuantos === 0) {
    return fail("RUTA_SIN_REQUISITOS",
      `No hay un solo requisito cargado para ${origen}→${destino} (${especie}). ` +
      `Confirmar que el catálogo está completo cuando está vacío diría que el ` +
      `destino no exige nada, y eso no es cierto de ningún destino.`);
  }

  const ya = rutaConfirmada(origen, destino, especie);
  if (ya) {
    return fail("RUTA_YA_CONFIRMADA",
      `La ruta ${origen}→${destino} (${especie}) ya está confirmada desde el ` +
      `${ya.confirmed_at}. Retírela si cambió lo que el destino exige.`);
  }

  // GOS-353 · HASTA CUÁNDO vale la confirmación, opcional y validada.
  //
  // Es la palanca que hace útil a la columna. Sin esto, `valid_until` sería una
  // columna que nadie puede llenar: exactamente el defecto GOS-92, donde de
  // cuatro columnas de reglas de gasto solo una se consultaba y quien
  // configuraba las otras creía haber configurado algo.
  //
  // OPCIONAL a propósito: no todo protocolo trae fecha de caducidad, y exigirla
  // obligaría a inventar una. Una ruta sin fecha no vence nunca, que es el
  // comportamiento de hoy y no empeora nada.
  //
  // Pero si viene, se VALIDA. Una fecha ilegible guardada tal cual haría que el
  // día de mañana `fecha.vencido` no la entienda, no la declare vencida —ése es
  // su criterio, y es el correcto— y la ruta quedara vigente para siempre
  // pareciendo que tiene control de vigencia. Un control que parece estar y no
  // está es peor que no tenerlo.
  let validUntil = null;
  if (b.valid_until !== undefined && b.valid_until !== null && String(b.valid_until).trim() !== "") {
    const v = String(b.valid_until).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) {
      return fail("VIGENCIA_INVALIDA",
        `«${v}» no es una fecha. La vigencia va en formato AAAA-MM-DD. Una fecha ` +
        `ilegible dejaría la ruta vigente para siempre pareciendo que tiene ` +
        `control de vencimiento.`);
    }
    // Una vigencia que YA venció al escribirla es casi siempre un error de
    // tecleo, y guardarla dejaría la ruta bloqueada desde el primer día sin que
    // nadie entienda por qué. Se rechaza nombrando el caso legítimo.
    if (fecha.vencido(v)) {
      return fail("VIGENCIA_YA_VENCIDA",
        `Esa vigencia (${v}) ya está vencida hoy, así que la ruta quedaría ` +
        `bloqueada desde el primer día. Si lo que quiere es cerrar la ruta, ` +
        `retírela con su motivo en vez de confirmarla vencida.`);
    }
    validUntil = v;
  }

  // GOS-360 · Si esta confirmación REABRE una ruta retirada, el motivo del
  // cierre se CONSERVA en vez de borrarse.
  //
  // El DO UPDATE ponía `withdraw_reason` en nulo, así que «brote de fiebre
  // aftosa» desaparecía: alguien que reconfirma para destrabar una venta
  // bloqueada borraba la evidencia de por qué estaba bloqueada. No se impide
  // reabrir —una ruta se reabre de verdad cuando el brote termina— pero la
  // historia queda, y queda EN LA FILA para que salga en la lista sin que nadie
  // tenga que ir a buscar una bitácora aparte.
  //
  // `COALESCE` y no asignación directa: una ruta que se reabre por segunda vez
  // no puede perder el primer cierre si el segundo vino sin motivo.
  const info = db.prepare(`INSERT INTO health_requirement_routes
      (origin_country, destination_country, species_code, source,
       confirmed_by, confirmed_at, valid_until)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(origin_country, destination_country, species_code) DO UPDATE SET
      source = excluded.source, confirmed_by = excluded.confirmed_by,
      confirmed_at = excluded.confirmed_at, valid_until = excluded.valid_until,
      prev_withdrawn_at = COALESCE(health_requirement_routes.withdrawn_at,
                                   health_requirement_routes.prev_withdrawn_at),
      prev_withdraw_reason = COALESCE(health_requirement_routes.withdraw_reason,
                                      health_requirement_routes.prev_withdraw_reason),
      reopened_by = CASE WHEN health_requirement_routes.withdrawn_at IS NOT NULL
                         THEN excluded.confirmed_by
                         ELSE health_requirement_routes.reopened_by END,
      reopened_at = CASE WHEN health_requirement_routes.withdrawn_at IS NOT NULL
                         THEN excluded.confirmed_at
                         ELSE health_requirement_routes.reopened_at END,
      withdrawn_at = NULL, withdrawn_by = NULL, withdraw_reason = NULL`)
    .run(origen, destino, especie, fuente, userId, fecha.hoy(), validUntil);

  return { ok: true, id: info.lastInsertRowid,
    origin_country: origen, destination_country: destino,
    species_code: especie, requisitos_al_confirmar: cuantos,
    valid_until: validUntil };
}

/** Retira la confirmación: el destino cambió lo que exige. */
function retirarRuta(b = {}, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;

  const origen = String(b.origin_country ?? "").trim().toUpperCase();
  const destino = String(b.destination_country ?? "").trim().toUpperCase();
  const especie = String(b.species_code ?? "").trim().toUpperCase();
  const motivo = String(b.reason ?? "").trim();
  if (motivo.length < 10) {
    return fail("MOTIVO_REQUERIDO",
      "Retirar la confirmación vuelve a poner el expediente en advertencia: " +
      "diga por qué, para que quien lo lea sepa qué cambió.");
  }
  const ya = rutaConfirmada(origen, destino, especie);
  if (!ya) return fail("RUTA_NO_CONFIRMADA", "Esa ruta no está confirmada.");

  db.prepare(`UPDATE health_requirement_routes
     SET withdrawn_at = ?, withdrawn_by = ?, withdraw_reason = ?
     WHERE id = ?`).run(fecha.hoy(), userId, motivo, ya.id);
  return { ok: true, id: ya.id };
}

function desactivarRequisito(id, { reason } = {}, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;
  const motivo = String(reason ?? "").trim();
  if (motivo.length < 10) {
    return fail("MOTIVO_REQUERIDO",
      "Quitar un requisito sanitario exige motivo escrito: a partir de ahora " +
      "los lotes van a salir sin él, y alguien tendrá que poder explicar por qué.");
  }
  const r = db.prepare("SELECT * FROM health_requirements WHERE id = ?").get(Number(id));
  if (!r) return fail("NO_ENCONTRADO", "Ese requisito no existe.");
  if (!r.active) return fail("YA_INACTIVO", "Ese requisito ya está desactivado.");

  // Se desactiva, NO se borra: un lote que se embarcó cumpliéndolo tiene que
  // seguir pudiendo mostrar contra qué se midió.
  db.prepare(`UPDATE health_requirements SET active = 0, deactivated_by = ?,
    deactivated_at = ?, deactivate_reason = ? WHERE id = ?`)
    .run(userId, fecha.hoy(), motivo, r.id);
  return { ok: true, id: r.id };
}

function reactivarRequisito(id, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;
  const r = db.prepare("SELECT * FROM health_requirements WHERE id = ?").get(Number(id));
  if (!r) return fail("NO_ENCONTRADO", "Ese requisito no existe.");
  db.prepare(`UPDATE health_requirements SET active = 1, deactivated_by = NULL,
    deactivated_at = NULL, deactivate_reason = NULL WHERE id = ?`).run(r.id);
  return { ok: true, id: r.id };
}

// ─── Autoridades ────────────────────────────────────────────────────────────

function autoridades({ pais = null } = {}) {
  return { ok: true, autoridades: db.prepare(`SELECT * FROM vet_authorities
    ${pais ? "WHERE country_code = ?" : ""} ORDER BY country_code`)
    .all(...(pais ? [pais] : [])) };
}

function crearAutoridad(b = {}, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;
  const pais = String(b.country_code ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2,3}$/.test(pais)) return fail("PAIS_INVALIDO", "País como código (CO, BR, DZ).");
  const nombre = String(b.authority_name ?? "").trim();
  if (!nombre) return fail("NOMBRE_REQUERIDO", "La autoridad necesita nombre.");
  const papel = ["ORIGEN", "DESTINO", "AMBAS"].includes(b.role_kind) ? b.role_kind : "AMBAS";

  try {
    const info = db.prepare(`INSERT INTO vet_authorities
      (country_code, country_name, authority_name, acronym, role_kind, website, notes)
      VALUES (?,?,?,?,?,?,?)`)
      .run(pais, String(b.country_name ?? pais).trim(), nombre,
           b.acronym ? String(b.acronym).trim().toUpperCase() : null,
           papel, b.website || null, b.notes || null);
    return { ok: true, id: info.lastInsertRowid };
  } catch (e) {
    if (/UNIQUE/.test(e.message)) {
      return fail("AUTORIDAD_DUPLICADA",
        `Ya hay una autoridad de ${pais} con esa sigla.`);
    }
    throw e;
  }
}

// ─── EL EXPEDIENTE DE UN LOTE ───────────────────────────────────────────────
//
// Acá es donde los requisitos dejan de ser una lista y se vuelven una decisión.
// Cada requisito se evalúa contra lo que el lote tiene registrado, y el
// resultado dice una de cuatro cosas:
//
//   CUMPLE   · el sistema lo comprobó contra un dato
//   FALTA    · el sistema lo comprobó y no está
//   MANUAL   · el sistema NO puede comprobarlo, y lo dice
//   VENCIDO  · estaba y ya no sirve para la fecha de embarque
//
// La diferencia entre FALTA y MANUAL es la que importa: decir «cumple» de algo
// que no se miró es cómo un lote sale con un expediente que no vale.
function expedienteDeLote(lotId, userId = null, { fechaEmbarque = null } = {}) {
  const a = actor(userId);
  if (!a.ok) return a;

  const f = tenant.filterFor({ id: userId });
  const sql = f.ok ? (f.sql || "1=1") : "1=1";
  const args = f.ok ? (f.args || []) : [];
  const lote = db.prepare(`SELECT * FROM animal_lots WHERE id = ? AND ${sql}`)
    .get(Number(lotId), ...args);
  if (!lote) return fail("NO_ENCONTRADO", "Ese lote no es de esta empresa o no existe.");

  if (!lote.origin_country || !lote.destination_country) {
    return { ok: true, lote, requisitos: [], verificables: 0,
      verdicto: "SIN_RUTA",
      aviso: "El lote no tiene país de origen o de destino, así que no hay " +
             "requisitos que aplicarle. Complete la ruta antes de armar el " +
             "expediente: sin ella, «sin requisitos» no significa «no exige nada»." };
  }

  const reqs = db.prepare(`SELECT * FROM health_requirements
    WHERE origin_country = ? AND destination_country = ?
      AND (species_code = ? OR species_code = '*') AND active = 1
    ORDER BY mandatory DESC, requirement_kind, name`)
    .all(lote.origin_country, lote.destination_country, lote.species_code);

  const corte = fechaEmbarque || lote.shipped_at?.slice(0, 10) || fecha.hoy();

  const pruebas = db.prepare(`SELECT * FROM health_tests WHERE lot_id = ?`).all(lote.id);
  const identificados = db.prepare(
    "SELECT COUNT(*) AS c FROM animal_individuals WHERE lot_id = ?").get(lote.id).c;

  const evaluados = reqs.map(r => {
    const clase = CLASES[r.requirement_kind];
    const base = { ...r, clase: clase?.nombre || r.requirement_kind,
                   sin_fuente: !r.legal_basis };

    if (!clase?.automatica) {
      return { ...base, estado: "MANUAL",
        motivo: `El sistema no puede comprobar esta clase: la verifica una ` +
                `persona y lo deja registrado.` };
    }
    if (!r.satisfies_with && r.requirement_kind === "PRUEBA_DIAGNOSTICA") {
      return { ...base, estado: "MANUAL",
        motivo: "El requisito no declara con qué prueba se cumple, así que no " +
                "se puede emparejar sin adivinar. Agregue la clave de " +
                "verificación para que el sistema lo compruebe." };
    }

    if (r.requirement_kind === "PRUEBA_DIAGNOSTICA") {
      // Emparejamiento EXACTO contra la clave declarada, nunca por parecido.
      const clave = String(r.satisfies_with).trim().toUpperCase();
      const propias = pruebas.filter(p =>
        String(p.disease ?? "").trim().toUpperCase() === clave ||
        String(p.test_name ?? "").trim().toUpperCase() === clave);
      if (!propias.length) {
        return { ...base, estado: "FALTA",
          motivo: `No hay ninguna prueba del lote para '${r.satisfies_with}'.` };
      }
      // Un resultado que no sea negativo no cumple: una prueba hecha con
      // resultado positivo es lo contrario de cumplir.
      const negativas = propias.filter(p =>
        /^(NEGATIVO|NEGATIVE|APTO)$/i.test(String(p.result ?? "").trim()));
      if (!negativas.length) {
        return { ...base, estado: "FALTA",
          motivo: `Hay ${propias.length} prueba(s) para '${r.satisfies_with}' y ` +
                  `ninguna con resultado negativo: ` +
                  propias.map(p => p.result || "sin resultado").join(", ") + "." };
      }
      const vigentes = negativas.filter(p => !p.valid_until || p.valid_until >= corte);
      if (!vigentes.length) {
        return { ...base, estado: "VENCIDO",
          motivo: `La prueba de '${r.satisfies_with}' venció el ` +
                  `${negativas.map(p => p.valid_until).sort().pop()} y el embarque ` +
                  `es el ${corte}.` };
      }
      return { ...base, estado: "CUMPLE",
        evidencia: `prueba del ${vigentes[0].sampled_at || "?"}, ` +
                   `laboratorio ${vigentes[0].laboratory || "no indicado"}` };
    }

    if (r.requirement_kind === "CUARENTENA") {
      if (!lote.quarantine_start || !lote.quarantine_end) {
        return { ...base, estado: "FALTA",
          motivo: "El lote no tiene cuarentena registrada (inicio y fin)." };
      }
      const dias = Math.round(
        (new Date(`${lote.quarantine_end}T12:00:00Z`) -
         new Date(`${lote.quarantine_start}T12:00:00Z`)) / 86400000);
      const exige = r.lead_days ?? r.validity_days ?? null;
      if (exige === null) {
        return { ...base, estado: "MANUAL",
          motivo: `La cuarentena está registrada (${dias} días) y el requisito no ` +
                  `dice cuántos exige, así que no hay contra qué compararla.` };
      }
      return dias >= exige
        ? { ...base, estado: "CUMPLE", evidencia: `${dias} días de cuarentena` }
        : { ...base, estado: "FALTA",
            motivo: `La cuarentena duró ${dias} días y se exigen ${exige}.` };
    }

    if (r.requirement_kind === "IDENTIFICACION") {
      return identificados >= lote.head_count
        ? { ...base, estado: "CUMPLE",
            evidencia: `${identificados} de ${lote.head_count} animales identificados` }
        : { ...base, estado: "FALTA",
            motivo: `Hay ${identificados} animales identificados y el lote tiene ` +
                    `${lote.head_count} cabezas: ${lote.head_count - identificados} ` +
                    `sin identificar no pueden entrar en un certificado.` };
    }

    return { ...base, estado: "MANUAL", motivo: "Clase sin comprobación automática." };
  });

  const faltan = evaluados.filter(e => e.estado === "FALTA" || e.estado === "VENCIDO");
  const obligatoriosQueFaltan = faltan.filter(e => e.mandatory);
  const manuales = evaluados.filter(e => e.estado === "MANUAL");

  // GOS-337 · Con el nombre de quien confirmó, para que el expediente no diga
  // solo «confirmado» sino quién lo confirmó y contra qué.
  const confirmada = (() => {
    // GOS-361 · La DERIVADA: una confirmación cuyo catálogo quedó vacío —o cuya
    // vigencia caducó— no puede sostener un «COMPLETO».
    const f = confirmacionVigente(lote.origin_country, lote.destination_country,
                             lote.species_code);
    if (!f) return null;
    // La detectora de fugas marcó mi primera versión —`SELECT name FROM users
    // WHERE id = ?` sin filtro— y tiene razón. Acotarlo a secas dejaría
    // «COMPLETO» sin decir quién lo dice, que es lo que lo hace defendible, así
    // que el nombre sale solo cuando es de la propia empresa y si no se dice
    // que fue otra del grupo.
    let nombre = null;
    if (f.confirmed_by) {
      const fu = tenant.filterFor({ id: userId });
      const sqlU = fu.ok ? (fu.sql || "1=1") : "1=1";
      const argsU = fu.ok ? (fu.args || []) : [];
      const u = db.prepare(`SELECT name FROM users WHERE id = ? AND ${sqlU}`)
        .get(f.confirmed_by, ...argsU);
      nombre = u?.name ?? "otra empresa del grupo";
    }
    return { ...f, confirmed_by_name: nombre };
  })();

  return { ok: true, lote,
    fecha_de_corte: corte,
    requisitos: evaluados,
    cumplen: evaluados.filter(e => e.estado === "CUMPLE").length,
    faltan: faltan.length,
    manuales: manuales.length,
    sin_fuente: evaluados.filter(e => e.sin_fuente).length,
    // GOS-337 · Quién afirmó que el catálogo de esta ruta está completo. Sin
    // esa afirmación, el veredicto NO puede leer COMPLETO: con un requisito de
    // los doce que una ruta real exige, satisfecho, decía «completo» y sin
    // aviso. El sistema no puede saber si faltan requisitos que nadie cargó.
    catalogo_confirmado: !!confirmada,
    catalogo_confirmado_por: confirmada?.confirmed_by_name ?? null,
    catalogo_confirmado_el: confirmada?.confirmed_at ?? null,
    catalogo_fuente: confirmada?.source ?? null,
    // El veredicto NO dice «apto»: dice si hay algo obligatorio que falte. Un
    // expediente con requisitos de verificación manual pendientes no es apto
    // por omisión, y el sistema no se puede atribuir esa firma.
    verdicto: reqs.length === 0 ? "SIN_REQUISITOS"
      : obligatoriosQueFaltan.length ? "INCOMPLETO"
      : manuales.length ? "FALTA_VERIFICACION_HUMANA"
      // Todo lo cargado se cumple, pero nadie afirmó que lo cargado sea todo.
      // Es un estado distinto de COMPLETO y se dice con su propio nombre: un
      // sinónimo de «completo» acá sería la mentira que este cambio existe
      // para no decir.
      : !confirmada ? "CUMPLE_LO_CARGADO"
      : "COMPLETO",
    aviso: reqs.length === 0
      ? `No hay requisitos cargados para ${lote.origin_country}→` +
        `${lote.destination_country}. Eso NO quiere decir que el destino no ` +
        `exija nada: quiere decir que nadie los ha cargado. Consúltelos con la ` +
        `autoridad antes de embarcar.`
      : manuales.length
        ? `${manuales.length} requisito(s) los tiene que verificar una persona: ` +
          `el sistema no puede comprobarlos y no se los da por cumplidos.`
      : !confirmada
        ? `Se cumple ${reqs.length === 1 ? "el único requisito CARGADO" :
             `los ${reqs.length} requisitos CARGADOS`}, y nadie ha ` +
          `confirmado que ${reqs.length === 1 ? "ese sea el único" : "esos sean todos"} ` +
          `que ${lote.destination_country} ` +
          `exige para ${lote.species_code}. Mientras la ruta no esté ` +
          `confirmada contra su fuente, esto no es un expediente completo: es ` +
          `un expediente que cumple lo que alguien alcanzó a cargar.`
        : null };
}

// ─── Registrar una prueba del lote ──────────────────────────────────────────
//
// POR QUÉ ESTO ESTÁ ACÁ Y NO EN OTRO CICLO
//
// El expediente evalúa los requisitos de clase PRUEBA_DIAGNOSTICA contra
// `health_tests`, y NINGUNA ruta escribía esa tabla. O sea: la rama que
// comprueba las pruebas era inalcanzable, y todo requisito diagnóstico habría
// reportado FALTA para siempre —sin forma de arreglarlo—. Es media función, y
// la encontró la detectora de campos de la pantalla al no poder producir una
// sola evidencia.
//
// ─── LA CLAVE SE ELIGE DE UNA LISTA, NO SE TECLEA ───────────────────────────
//
// `clavesDeLaRuta` devuelve las claves que los requisitos de ESA ruta exigen.
// La pantalla las ofrece, así que la prueba se registra con la clave que el
// requisito espera y el emparejamiento no puede fallar por una letra. Teclear
// la clave a mano sería dejar que «BRUCELOSSIS» se guarde y el requisito
// quede en FALTA para siempre sin que nadie entienda por qué.
const RESULTADOS = ["NEGATIVO", "POSITIVO", "NO_CONCLUYENTE"];

function clavesDeLaRuta(lotId, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;
  const f = tenant.filterFor({ id: userId });
  const sql = f.ok ? (f.sql || "1=1") : "1=1";
  const args = f.ok ? (f.args || []) : [];
  const lote = db.prepare(`SELECT * FROM animal_lots WHERE id = ? AND ${sql}`)
    .get(Number(lotId), ...args);
  if (!lote) return fail("NO_ENCONTRADO", "Ese lote no es de esta empresa o no existe.");

  const filas = db.prepare(`SELECT name, satisfies_with, validity_days
    FROM health_requirements
    WHERE origin_country = ? AND destination_country = ?
      AND (species_code = ? OR species_code = '*')
      AND requirement_kind = 'PRUEBA_DIAGNOSTICA' AND active = 1
      AND satisfies_with IS NOT NULL
    ORDER BY name`)
    .all(lote.origin_country, lote.destination_country, lote.species_code);

  return { ok: true, resultados: RESULTADOS, claves: filas,
    aviso: filas.length ? null
      : "La ruta de este lote no tiene requisitos de prueba con clave de " +
        "verificación, así que no hay ninguna clave que ofrecer. Agregue la " +
        "clave al requisito para que el sistema pueda comprobarlo." };
}

function registrarPrueba(lotId, b = {}, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;

  const f = tenant.filterFor({ id: userId });
  const sql = f.ok ? (f.sql || "1=1") : "1=1";
  const args = f.ok ? (f.args || []) : [];
  const lote = db.prepare(`SELECT * FROM animal_lots WHERE id = ? AND ${sql}`)
    .get(Number(lotId), ...args);
  if (!lote) return fail("NO_ENCONTRADO", "Ese lote no es de esta empresa o no existe.");

  const nombre = String(b.test_name ?? "").trim();
  if (!nombre) {
    return fail("NOMBRE_REQUERIDO",
      "La prueba necesita nombre: es lo que va impreso en el certificado.");
  }
  const resultado = String(b.result ?? "").trim().toUpperCase();
  if (!RESULTADOS.includes(resultado)) {
    return { ok: false, error: "RESULTADO_INVALIDO",
      detail: "El resultado va de una lista cerrada. Un texto libre haría que " +
              "«neg.» no cuente como negativo y el requisito quede en FALTA sin " +
              "que nadie entienda por qué.",
      valid: RESULTADOS };
  }
  const muestreo = String(b.sampled_at ?? "").trim();
  if (muestreo && !/^\d{4}-\d{2}-\d{2}$/.test(muestreo)) {
    return fail("FECHA_INVALIDA", "La fecha de muestreo va como AAAA-MM-DD.");
  }

  // La clave se compara contra lo que la ruta exige, y si no coincide con
  // ninguna se AVISA sin bloquear: puede ser una prueba que el destino no
  // exige y el cliente sí pidió. Lo que no se puede es que pase inadvertido.
  const clave = b.disease ? String(b.disease).trim().toUpperCase() : null;
  const exigidas = db.prepare(`SELECT DISTINCT satisfies_with FROM health_requirements
    WHERE origin_country = ? AND destination_country = ?
      AND (species_code = ? OR species_code = '*')
      AND requirement_kind = 'PRUEBA_DIAGNOSTICA' AND active = 1
      AND satisfies_with IS NOT NULL`)
    .all(lote.origin_country, lote.destination_country, lote.species_code)
    .map(r => String(r.satisfies_with).trim().toUpperCase());

  const avisos = [];
  if (clave && exigidas.length && !exigidas.includes(clave)) {
    avisos.push({ tipo: "CLAVE_QUE_NADIE_EXIGE",
      detalle: `Ningún requisito de ${lote.origin_country}→` +
               `${lote.destination_country} se cumple con '${clave}'. La prueba ` +
               `se guarda —puede ser una que pidió el cliente— pero no va a ` +
               `satisfacer ningún requisito. Las que se exigen: ` +
               `${exigidas.join(", ")}.` });
  }
  if (!clave) {
    avisos.push({ tipo: "SIN_CLAVE",
      detalle: "La prueba quedó sin clave de verificación, así que no va a " +
               "emparejarse con ningún requisito: queda como dato suelto." });
  }

  // La vigencia se CALCULA de los días que el requisito exige, si no viene
  // dada. Dejarla en nulo haría que una prueba de hace dos años cuente como
  // vigente, que es peor que no tenerla.
  let vence = b.valid_until ? String(b.valid_until).trim() : null;
  let vigenciaCalculada = false;
  if (!vence && clave && muestreo) {
    const req = db.prepare(`SELECT validity_days FROM health_requirements
      WHERE origin_country = ? AND destination_country = ?
        AND (species_code = ? OR species_code = '*')
        AND requirement_kind = 'PRUEBA_DIAGNOSTICA' AND active = 1
        AND UPPER(TRIM(satisfies_with)) = ? AND validity_days IS NOT NULL
      ORDER BY validity_days LIMIT 1`)
      .get(lote.origin_country, lote.destination_country, lote.species_code, clave);
    if (req) {
      const d = new Date(`${muestreo}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + req.validity_days);
      vence = d.toISOString().slice(0, 10);
      vigenciaCalculada = true;
    }
  }
  if (!vence) {
    avisos.push({ tipo: "SIN_VIGENCIA",
      detalle: "La prueba quedó sin fecha de vencimiento: va a contar como " +
               "vigente para cualquier fecha de embarque. Póngale la vigencia " +
               "o déle días de vigencia al requisito." });
  }

  // La inserción se acota sola por el lote, no por la guarda de arriba.
  const info = db.prepare(`INSERT INTO health_tests
    (lot_id, test_name, disease, sampled_at, result_at, result, laboratory,
     valid_until, file_ref, notes)
    SELECT l.id,?,?,?,?,?,?,?,?,? FROM animal_lots l
     WHERE l.id = ? AND ${sql}`)
    .run(nombre, clave, muestreo || null, b.result_at || null, resultado,
         b.laboratory || null, vence, b.file_ref || null, b.notes || null,
         lote.id, ...args);
  if (!info.changes) {
    return fail("NO_ENCONTRADO", "Ese lote no es de esta empresa o no existe.");
  }

  return { ok: true, id: info.lastInsertRowid, valid_until: vence,
    vigencia_calculada: vigenciaCalculada,
    avisos: avisos.length ? avisos : undefined };
}

function pruebasDeLote(lotId, userId = null) {
  const a = actor(userId);
  if (!a.ok) return a;
  const f = tenant.filterFor({ id: userId });
  const sql = f.ok ? (f.sql || "1=1") : "1=1";
  const args = f.ok ? (f.args || []) : [];
  const lote = db.prepare(`SELECT id FROM animal_lots WHERE id = ? AND ${sql}`)
    .get(Number(lotId), ...args);
  if (!lote) return fail("NO_ENCONTRADO", "Ese lote no es de esta empresa o no existe.");
  return { ok: true, pruebas: db.prepare(`SELECT * FROM health_tests
    WHERE lot_id = ? ORDER BY sampled_at DESC, id DESC`).all(lote.id) };
}

module.exports = {
  CLASES, clases, requisitos, crearRequisito, desactivarRequisito,
  reactivarRequisito, autoridades, crearAutoridad, expedienteDeLote,
  RESULTADOS, clavesDeLaRuta, registrarPrueba, pruebasDeLote,
  rutaConfirmada, confirmacionVigente, rutasConfirmadas, confirmarRuta, retirarRuta,
  admisibilidadDeRuta,
};
