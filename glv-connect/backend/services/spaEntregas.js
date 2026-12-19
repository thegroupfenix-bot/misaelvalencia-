"use strict";
// GOS-494 · LAS ENTREGAS DE UN CONTRATO Y SU SALDO · las reglas
//
// El motivo largo está en `db/schema/spaEntregas.js`. Lo que importa acá:
//
//   1. SE REGISTRA Y SE MUESTRA, NO SE BLOQUEA. Ni entregar contra un contrato
//      que todavía no está activo, ni pasarse de lo contratado. Las dos cosas
//      SE AVISAN. Lo que el sistema deba hacer al pasarse es la única pregunta
//      que la respuesta del dueño dejó abierta (P72), y decidirla por él sería
//      inventarse una regla del negocio.
//
//   2. LO ANULADO NO CUENTA, y anular exige motivo.
//
//   3. SI NO HAY CANTIDAD CONTRATADA, NO HAY SALDO, Y SE DICE. Un saldo
//      calculado sobre una cantidad que nadie declaró es un número inventado
//      con cara de cifra.
//
//   4. ACOTADO POR EMPRESA.

const db = require("../db/database");
const fecha = require("../utils/fechaLocal");
const excesos = require("./spaExcesos");
const tenant = require("./tenantScope");

function alcance(user) {
  const a = tenant.scope(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  return { ok: true, cruza: a.crossOrg ? 1 : 0, orgId: a.organizationId ?? null };
}

const contratoEnAlcance = (id, a) => db.prepare(
  `SELECT * FROM documents
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`).get(String(id), a.cruza, a.orgId);

// La cantidad contratada y su unidad, tal como las guarda el documento.
// `headcount` es el número de cabezas en el ganado en pie; `custom_unit` deja
// que otro producto use la suya.
function contratado(doc) {
  const n = Number(doc.headcount);
  return {
    cantidad: Number.isFinite(n) && n > 0 ? n : null,
    unidad: doc.custom_unit || "cabezas",
  };
}

// ─── Imputar una entrega ────────────────────────────────────────────────────

function imputar({ documentId, cantidad, fecha: cuando, operationId, nota }, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };

  const doc = contratoEnAlcance(documentId, a);
  if (!doc) return { ok: false, error: "CONTRATO_NO_ENCONTRADO" };
  if (String(doc.type || "").toUpperCase() !== "SPA") {
    return { ok: false, error: "NO_ES_UN_CONTRATO", tipo: doc.type,
             detail: "Las entregas se imputan a un contrato. Una oferta no " +
                     "obliga a entregar nada." };
  }

  const q = Number(cantidad);
  if (!Number.isFinite(q) || q <= 0) {
    return { ok: false, error: "CANTIDAD_INVALIDA",
             detail: "La cantidad entregada va en número y mayor que cero. " +
                     "Una entrega de cero no es una entrega." };
  }

  // ─── GOS-501 · NI MÁS ALLÁ DE DONDE LA ARITMÉTICA ES FIABLE ──────────────
  //
  // Probando qué acepta esta función con valores absurdos --lo que intentaría
  // un empleado saboteando-- resultó que `1e21` entraba sin más: una entrega
  // de un trillón de cabezas, y el saldo del contrato quedaba en -1e21 para
  // siempre.
  //
  // Esto NO es una regla del negocio y por eso lo arreglo sin preguntar: por
  // encima de MAX_SAFE_INTEGER (9.007.199.254.740.991) los enteros de
  // JavaScript dejan de ser exactos EN SILENCIO --sumar uno puede no cambiar
  // nada-- así que cualquier saldo calculado con esos números es basura
  // aritmética, no una cifra grande. El límite es técnico, no comercial: no
  // dice cuánto se puede despachar, dice hasta dónde la máquina sabe sumar.
  //
  // Lo que sí sería una regla del negocio --cuánto es «demasiado» para un
  // contrato-- queda sin decidir, porque decidirlo yo sería inventárselo.
  if (q > Number.MAX_SAFE_INTEGER) {
    return { ok: false, error: "CANTIDAD_FUERA_DE_RANGO",
             detail: "Esa cantidad es mayor que el mayor número entero que el " +
                     "sistema puede sumar sin perder exactitud, así que el " +
                     "saldo que saldría no sería confiable. Revise la cifra: " +
                     "casi siempre es un error de tecleo o de unidad." };
  }

  // La fecha es del NEGOCIO —cuándo salió el embarque— y por omisión el día
  // LOCAL de la operación, no el del reloj del servidor, que corre en UTC: a
  // las siete de la noche en Bogotá, `new Date()` ya dice mañana.
  const dia = String(cuando ?? "").trim() || fecha.hoy();

  const { unidad } = contratado(doc);

  // ─── GOS-505 · PASARSE DE LO PACTADO BLOQUEA ─────────────────────────────
  //
  //   «Avisa, genera la novedad y bloquea hasta habilitación del funcionario
  //    que agregue y tenga esa facultad: un jefe, director o coordinador,
  //    agregando informe y trazabilidad de esto.»  (P72, contestada)
  //
  // Antes esto solo avisaba, y era el valor por omisión DECLARADO mientras la
  // pregunta estuviera abierta. Ya está contestada.
  //
  // LA TOLERANCIA ES CERO hasta que llegue la de la norma (P70, sin el
  // porcentaje todavía). No es un descuido: poner un 0,5 % «típico» dejaría
  // pasar 150 toneladas de urea sin que nadie las autorice.
  const bloqueo = excesos.revisarAntesDeImputar(
    { doc, cantidad: q, unidad, informe: nota, user, alcance: a });
  if (!bloqueo.ok) return bloqueo;

  const info = db.prepare(`INSERT INTO spa_entregas
      (document_id, operation_id, cantidad, unidad, fecha, nota, created_by,
       organization_id)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(String(documentId), operationId ? Number(operationId) : null,
         q, unidad, dia, nota || null, user?.id ?? null,
         doc.organization_id ?? null);

  // Si esta entrega iba contra una habilitación, queda GASTADA y atada a la
  // entrega. Una habilitación que sirviera dos veces no sería una excepción
  // autorizada: sería una puerta abierta.
  if (bloqueo.habilitacion_id) {
    excesos.marcarUsada(bloqueo.habilitacion_id, info.lastInsertRowid, a);
  }

  const s = saldo(documentId, user);
  const r = { ok: true, entrega_id: info.lastInsertRowid, saldo: s.ok ? s : null,
              habilitacion_usada: bloqueo.habilitacion_id ?? null };

  // ─── LOS DOS AVISOS, QUE NO BLOQUEAN ─────────────────────────────────────
  const avisos = [];
  if (doc.status !== "Activo") {
    avisos.push(`El contrato está en «${doc.status}», no activo. La entrega ` +
                `queda registrada igual: no bloqueo porque cuándo se puede ` +
                `empezar a despachar es una regla del negocio que nadie me ha ` +
                `dado. Pero conviene mirarlo.`);
  }
  if (s.ok && s.excedido) {
    avisos.push(`Con esta entrega lo despachado supera lo contratado: ` +
                `${s.entregado} de ${s.contratado} ${s.unidad}. ` +
                `En commodities suele haber una tolerancia pactada; mientras no ` +
                `esté cargada en el contrato, el sistema lo dice y no lo impide.`);
  }
  if (avisos.length) r.aviso = avisos.join(" ");
  return r;
}

// ─── El saldo ───────────────────────────────────────────────────────────────

function saldo(documentId, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  const doc = contratoEnAlcance(documentId, a);
  if (!doc) return { ok: false, error: "CONTRATO_NO_ENCONTRADO" };

  // Lo ANULADO no cuenta. Una entrega anulada que siguiera sumando dejaría el
  // saldo mintiendo justo después de corregir un error.
  const { total } = db.prepare(
    `SELECT COALESCE(SUM(cantidad), 0) AS total FROM spa_entregas
      WHERE document_id = ? AND anulada_en IS NULL
        AND (? = 1 OR organization_id IS ?)`)
    .get(String(documentId), a.cruza, a.orgId);

  const c = contratado(doc);
  const entregado = Number(total) || 0;

  // ─── GOS-500 · NO SE SUMAN CANTIDADES DE UNIDADES DISTINTAS ───────────────
  //
  // El `SUM(cantidad)` de arriba no mira la columna `unidad`. Hoy eso no hace
  // daño, y conviene decirlo sin inflarlo: la unidad se copia del contrato al
  // imputar, y NO existe ninguna ruta que permita cambiar `custom_unit`
  // después --lo verifiqué: solo hay INSERT--, así que todas las entregas de
  // un contrato llevan hoy la misma.
  //
  // Pero `unidad` se guarda y nunca se lee, y una columna que no decide nada
  // es exactamente como se veían las fugas entre empresas de los ciclos
  // pasados: la columna estaba llena y ninguna consulta la miraba. El
  // comentario del esquema ya anticipa el caso --«si mañana alguien corrige la
  // unidad del contrato, lo ya despachado se despachó en la unidad que decía
  // entonces»-- y lo deja sin guardar.
  //
  // Si esos datos llegan alguna vez --una ruta de edición futura, una
  // corrección directa en la base, una importación-- sumar 2.900 cabezas con
  // 500 kg da 3.400 contra un contrato de 4.000, y sobre ese número se
  // autoriza un embarque. Es la misma clase de defecto que mezclar monedas en
  // un total, y en esa se decidió no dar la cifra en vez de darla mal.
  //
  // Así que acá tampoco se adivina: si hay más de una unidad, o si la unidad
  // de lo despachado ya no es la del contrato, se dice y no se entrega saldo.
  const unidades = db.prepare(
    `SELECT DISTINCT COALESCE(unidad, '') AS u FROM spa_entregas
      WHERE document_id = ? AND anulada_en IS NULL
        AND (? = 1 OR organization_id IS ?)`)
    .all(String(documentId), a.cruza, a.orgId)
    .map((r) => r.u)
    .filter((u) => u !== "");

  const ajenas = unidades.filter((u) => u !== c.unidad);
  if (unidades.length > 1 || ajenas.length) {
    return {
      ok: true, contratado: c.cantidad, entregado: null, unidad: c.unidad,
      restante: null, pct: null, excedido: false,
      estado_contrato: doc.status,
      unidades_mezcladas: [...new Set([...unidades])].sort(),
      sin_saldo:
        `Lo despachado contra este contrato está registrado en ` +
        `${unidades.length > 1 ? "más de una unidad" : "una unidad distinta a la del contrato"} ` +
        `(${[...new Set(unidades)].sort().join(", ")}), y el contrato está en ` +
        `${c.unidad}. No se suma: un total que mezcla unidades se ve como un ` +
        `número correcto y no lo es. Revise las entregas antes de despachar ` +
        `contra este saldo.`,
    };
  }

  // SIN CANTIDAD CONTRATADA NO HAY SALDO, Y SE DICE. Devolver cero haría creer
  // que ya se entregó todo.
  if (c.cantidad === null) {
    return { ok: true, contratado: null, entregado, unidad: c.unidad,
             restante: null, pct: null, excedido: false,
             sin_saldo: "El contrato no declara una cantidad mayor que cero, " +
                        "así que no hay contra qué restar lo entregado. Lo " +
                        "despachado sí se ve." };
  }

  const restante = c.cantidad - entregado;
  return {
    ok: true,
    contratado: c.cantidad, entregado, unidad: c.unidad,
    restante,
    pct: Math.round((entregado / c.cantidad) * 1000) / 10,
    excedido: entregado > c.cantidad,
    estado_contrato: doc.status,
    sin_saldo: null,
  };
}

// ─── La lista, y anular ─────────────────────────────────────────────────────

function lista(documentId, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  const doc = contratoEnAlcance(documentId, a);
  if (!doc) return { ok: false, error: "CONTRATO_NO_ENCONTRADO" };
  const filas = db.prepare(
    `SELECT e.*, u.name AS registrada_por
       FROM spa_entregas e
       LEFT JOIN users u ON u.id = e.created_by
      WHERE e.document_id = ? AND (? = 1 OR e.organization_id IS ?)
      ORDER BY e.fecha DESC, e.id DESC`)
    .all(String(documentId), a.cruza, a.orgId);
  return { ok: true, entregas: filas };
}

function anular(entregaId, motivo, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };

  const e = db.prepare(
    `SELECT * FROM spa_entregas
      WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(Number(entregaId), a.cruza, a.orgId);
  if (!e) return { ok: false, error: "ENTREGA_NO_ENCONTRADA" };
  if (e.anulada_en) {
    return { ok: false, error: "YA_ESTABA_ANULADA", anulada_en: e.anulada_en };
  }

  const m = String(motivo ?? "").trim();
  if (m.length < 5) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Diga por qué se anula. Una entrega que desaparece del " +
                     "saldo sin motivo escrito es un descuadre que después " +
                     "nadie puede explicar." };
  }

  // EL FILTRO DE EMPRESA VA ADEMÁS, aunque hoy sea redundante: la fila se buscó
  // con filtro tres líneas arriba. Es correcta hoy y frágil mañana —el día que
  // alguien cambie cómo se busca, esto anula de otra empresa sin que nada
  // avise—. Mismo criterio que `consecutivo.js`, y la segunda vez que las
  // detectoras me lo señalan hoy: la primera fueron cuatro consultas del
  // costeo.
  db.prepare(`UPDATE spa_entregas
      SET anulada_en = datetime('now'), anulada_por = ?, anulada_motivo = ?
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .run(user?.id ?? null, m, e.id, a.cruza, a.orgId);

  // SE ANULA, NO SE BORRA: el rastro de que hubo una entrega y por qué se quitó
  // es justamente lo que hay que poder mostrar.
  return { ok: true, entrega_id: e.id, saldo: saldo(e.document_id, user) };
}

module.exports = { imputar, saldo, lista, anular, contratado };
