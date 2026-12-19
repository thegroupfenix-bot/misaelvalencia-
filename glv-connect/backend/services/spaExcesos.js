"use strict";
// GOS-505 · PASARSE DE LO PACTADO: AVISA, ABRE NOVEDAD Y BLOQUEA
//
// DE DÓNDE SALE, Y ES LA RESPUESTA DEL DUEÑO A LA P72
//
//   «Avisa, genera la novedad y bloquea hasta habilitación del funcionario
//    que agregue y tenga esa facultad: un jefe, director o coordinador,
//    agregando informe y trazabilidad de esto.»
//
// LAS FACULTADES NO SE INVENTAN: YA EXISTEN EN EL CATÁLOGO
//
// COORDINADOR (rango 40), JEFE_AREA (50), AUTORIZA_EXCEPCION (60,
// «Autorizado para excepciones») y DIRECCION (90). Son exactamente los tres
// cargos que nombró el dueño más la facultad genérica de excepción, que es
// literalmente lo que es pasarse de lo pactado. Crear un quinto código
// habría sido un segundo vocabulario para lo mismo.
//
// Y nótese que él dijo «el funcionario que TENGA ESA FACULTAD», no «que tenga
// ese cargo». Por eso se consulta la facultad concedida y no el rol: un
// director sin la facultad no habilita, y un coordinador con ella sí.

const db = require("../db/database");
const authority = require("./authority");

// Las cuatro que pueden habilitar un exceso, de menor a mayor rango. El orden
// importa para el mensaje: se nombra la que el usuario TIENE, no la primera
// de la lista.
const FACULTADES = ["COORDINADOR", "JEFE_AREA", "AUTORIZA_EXCEPCION", "DIRECCION"];

// EL ALCANCE DE LA FACULTAD, y no es un detalle.
//
// Tres de las cuatro --todas menos DIRECCION-- exigen decir SOBRE QUÉ se
// concede: el propio motor lo rechaza con «una autoridad sin alcance no se
// puede auditar», y tiene razón. Se usa el módulo de contratos, que existe en
// el catálogo con ese código.
//
// Eso hace la regla más precisa de lo que yo iba a construir: un coordinador
// de bodega no habilita un exceso de contrato por ser coordinador. Hay que
// concederle la facultad SOBRE contratos. `canAuthorize` acepta además el
// comodín, así que una concesión global sigue valiendo.
const ALCANCE = "spa";

// Lo entregado hasta ahora, sin lo anulado. Es la misma cuenta que hace
// `saldo()`, y vive acá para que la decisión de bloquear no dependa de que
// alguien pase el saldo correcto desde fuera.
function entregadoHasta(documentId, a) {
  const { total } = db.prepare(
    `SELECT COALESCE(SUM(cantidad), 0) AS total FROM spa_entregas
      WHERE document_id = ? AND anulada_en IS NULL
        AND (? = 1 OR organization_id IS ?)`)
    .get(String(documentId), a.cruza, a.orgId);
  return Number(total) || 0;
}

function contratadoDe(doc) {
  const n = Number(doc.headcount ?? doc.head_count ?? 0);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// LA TOLERANCIA. El dueño contestó que sale de LA NORMA y que la agregarán al
// contrato cuando lo reestructuren (P70); falta el porcentaje. Mientras no
// esté, es CERO y cualquier exceso bloquea.
//
// Poner un 0,5 % «típico» dejaría pasar 150 toneladas de urea sin que nadie
// las autorice, y el sistema no diría nada: exactamente la clase de número
// que parece correcto y no lo es.
function toleranciaPct(_doc) {
  return 0;
}

// ─── La decisión, llamada desde `imputar` antes de escribir ────────────────
//
// Devuelve `{ok:true}` cuando no hay exceso o cuando hay una habilitación
// vigente que lo cubre. Devuelve `{ok:false}` con la novedad creada cuando
// hay que bloquear.
function revisarAntesDeImputar({ doc, cantidad, unidad, informe, user, alcance }) {
  const contratado = contratadoDe(doc);

  // SIN CANTIDAD CONTRATADA NO HAY CONTRA QUÉ PASARSE. No se bloquea: no se
  // puede exceder un límite que el contrato no declara, y bloquear acá
  // impediría despachar contra contratos viejos que nunca la trajeron.
  if (contratado === null) return { ok: true };

  const antes = entregadoHasta(doc.id, alcance);
  const pct = toleranciaPct(doc);
  const techo = contratado * (1 + pct / 100);
  const resultante = antes + cantidad;

  if (resultante <= techo) return { ok: true };

  const exceso = resultante - techo;

  // ¿Hay una habilitación vigente que cubra ESTA cantidad? Una habilitación
  // vale para un embarque, no para el contrato: si valiera para el contrato,
  // la primera abriría la puerta a todos los excesos que vengan después, y
  // eso no se deduce de la respuesta del dueño. Queda anotado en
  // PREGUNTAS_ABIERTAS para que lo corrija si debía ser al revés.
  const hab = db.prepare(
    `SELECT id, cantidad_intentada FROM spa_excesos
      WHERE document_id = ? AND estado = 'HABILITADA'
        AND (? = 1 OR organization_id IS ?)
      ORDER BY resuelta_en DESC`)
    .all(String(doc.id), alcance.cruza, alcance.orgId)
    .find((h) => Number(h.cantidad_intentada) >= cantidad);

  if (hab) return { ok: true, habilitacion_id: hab.id };

  // No hay: se abre la novedad y se bloquea.
  //
  // La novedad se crea AUNQUE el intento no prospere, y a propósito: el hecho
  // de que alguien intentara despachar de más es información, y perderla
  // dejaría el bloqueo sin rastro de por qué existió.
  const n = db.prepare(`INSERT INTO spa_excesos
      (document_id, contratado, entregado_antes, cantidad_intentada, exceso,
       unidad, tolerancia_pct, intentada_por, informe, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(String(doc.id), contratado, antes, cantidad, exceso, unidad || null,
         pct, user?.id ?? null, informe || null, doc.organization_id ?? null);

  return {
    ok: false,
    error: "EXCESO_SIN_HABILITAR",
    novedad_id: n.lastInsertRowid,
    contratado, entregado_antes: antes, cantidad_intentada: cantidad,
    exceso, unidad: unidad || null, tolerancia_pct: pct,
    detail:
      `Con esta entrega lo despachado llegaría a ${resultante} ${unidad || ""} ` +
      `contra ${contratado} contratados: ${exceso} de más. Queda abierta la ` +
      `novedad n.º ${n.lastInsertRowid} y la entrega NO se registró. Para ` +
      `despacharla, un coordinador, jefe de área o la dirección tiene que ` +
      `habilitarla escribiendo el motivo.` +
      (pct === 0
        ? " La tolerancia está en cero porque todavía no se ha cargado la de la norma."
        : ` La tolerancia aplicada es ${pct} %.`),
  };
}

// ─── Habilitar o rechazar una novedad ──────────────────────────────────────

function resolver({ novedadId, decision, motivo, user, alcance }) {
  const n = db.prepare(
    `SELECT * FROM spa_excesos WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .get(Number(novedadId), alcance.cruza, alcance.orgId);
  if (!n) return { ok: false, error: "NOVEDAD_NO_ENCONTRADA" };

  if (n.estado !== "PENDIENTE") {
    return { ok: false, error: "NOVEDAD_YA_RESUELTA", estado: n.estado,
             detail: `Esta novedad ya está en «${n.estado}». Una habilitación ` +
                     `no se reabre: si hace falta despachar de más otra vez, ` +
                     `se intenta de nuevo y se abre una novedad nueva, que es ` +
                     `lo que deja el rastro de cuántas veces pasó.` };
  }

  // EL MOTIVO ES OBLIGATORIO, incluso para rechazar. «Agregando informe y
  // trazabilidad de esto» fue literal en la respuesta del dueño, y una
  // habilitación sin motivo escrito no se puede defender después ante nadie.
  const texto = String(motivo ?? "").trim();
  if (texto.length < 10) {
    return { ok: false, error: "MOTIVO_OBLIGATORIO",
             detail: "Hace falta escribir por qué se habilita o se rechaza, y " +
                     "con algo más que una palabra. Sin motivo, dentro de seis " +
                     "meses nadie puede explicar por qué salió ese embarque." };
  }

  if (!["HABILITADA", "RECHAZADA"].includes(decision)) {
    return { ok: false, error: "DECISION_INVALIDA" };
  }

  // LA FACULTAD, no el cargo. Se prueban las cuatro y se guarda la que valió:
  // una persona puede perderla mañana, y la novedad tiene que seguir diciendo
  // con cuál se autorizó entonces.
  let facultad = null;
  for (const f of FACULTADES) {
    if (authority.canAuthorize({ userId: user?.id, authorityCode: f,
                                 scope: ALCANCE }).ok) {
      facultad = f;
      break;
    }
  }
  if (!facultad) {
    return { ok: false, error: "SIN_FACULTAD_PARA_HABILITAR",
             facultades: FACULTADES,
             alcance_requerido: ALCANCE,
             detail: "Para habilitar un exceso hace falta una de estas " +
                     "facultades concedidas SOBRE contratos: coordinador, " +
                     "jefe de área, autorizado para excepciones o dirección. " +
                     "Tener el cargo no basta: la facultad se concede, y se " +
                     "concede sobre algo." };
  }

  // EL FILTRO VA DENTRO DEL UPDATE, no solo en el SELECT de arriba.
  // «Ya se comprobó el alcance unas líneas más arriba» es el patrón
  // «salvado por el vecindario», y una guarda que vive en otra línea
  // desaparece en el primer refactor sin que nada avise. Lo atrapó la
  // detectora de fugas antes de que esto llegara a `main`.
  db.prepare(`UPDATE spa_excesos
      SET estado = ?, resuelta_por = ?, resuelta_en = datetime('now'),
          resuelta_facultad = ?, motivo = ?
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`)
    .run(decision, user?.id ?? null, facultad, texto, n.id,
         alcance.cruza, alcance.orgId);

  return { ok: true, novedad_id: n.id, estado: decision, facultad,
           detail: decision === "HABILITADA"
             ? "Habilitada. Vale para UN embarque de hasta " +
               `${n.cantidad_intentada} ${n.unidad || ""}: al imputarlo queda ` +
               "gastada y no sirve otra vez."
             : "Rechazada. La entrega sigue sin poderse registrar." };
}

// Recibe el alcance a propósito: gastar la habilitación es una escritura, y
// una escritura sin filtro de empresa es una fuga aunque el id venga de una
// lectura que sí estaba acotada.
function marcarUsada(novedadId, entregaId, alcance) {
  db.prepare(`UPDATE spa_excesos SET estado = 'USADA', entrega_id = ?
               WHERE id = ? AND estado = 'HABILITADA'
                 AND (? = 1 OR organization_id IS ?)`)
    .run(Number(entregaId), Number(novedadId), alcance.cruza, alcance.orgId);
}

function listar(documentId, alcance) {
  return db.prepare(
    `SELECT e.*, i.name AS intentada_por_nombre, r.name AS resuelta_por_nombre
       FROM spa_excesos e
       LEFT JOIN users i ON i.id = e.intentada_por
       LEFT JOIN users r ON r.id = e.resuelta_por
      WHERE e.document_id = ? AND (? = 1 OR e.organization_id IS ?)
      ORDER BY e.intentada_en DESC`)
    .all(String(documentId), alcance.cruza, alcance.orgId);
}

module.exports = { revisarAntesDeImputar, resolver, marcarUsada, listar,
                   FACULTADES, ALCANCE, toleranciaPct };
