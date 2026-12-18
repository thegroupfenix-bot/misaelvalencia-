"use strict";
// GOS-494 · LAS ENTREGAS DE UN CONTRATO, Y SU SALDO
//
// DE DÓNDE SALE, Y ES UNA RESPUESTA DEL DUEÑO
//
//   «Vendemos sí por contrato UNA SOLA ENTREGA y POR VARIAS ENTREGAS, así
//    vendemos actualmente.»
//
// LO QUE FALTABA, MEDIDO
//
// El contrato existe como documento —cliente, producto, cabezas, precio, valor
// total— y no había NADA que dijera cuántas de esas cabezas ya salieron. O sea
// que la cifra que decide si hay que salir a comprar ganado —CUÁNTO QUEDA POR
// DESPACHAR— vivía en la cabeza de alguien o en un Excel aparte.
//
// Una entrega sola no es un caso distinto: es un contrato con un embarque. Por
// eso no hay dos mecanismos, hay uno.
//
// LO QUE ESTA TABLA NO TRAE TODAVÍA, Y POR QUÉ
//
// NO LLEVA TOLERANCIA. En commodities casi siempre se pacta un margen —más o
// menos 5 %, o 10 %— y quien embarca decide dentro de él. Pero el dueño dijo
// que «no siempre son las mismas condiciones», así que la tolerancia es un
// término DE CADA CONTRATO, no un ajuste del sistema; y lo que el sistema debe
// HACER cuando un embarque se pasa —bloquear, avisar, o abrir una novedad— es
// la única pregunta que su respuesta dejó abierta (P72).
//
// Construir la tolerancia ahora obligaría a decidir esa conducta por él.
// El saldo vale por sí solo y no la necesita: se registra lo despachado, se
// muestra lo que queda, y SI SE PASA SE DICE. Decirlo es información; decidir
// qué hacer con eso es del negocio.
//
// NO SE BLOQUEA NADA, tampoco entregar contra un contrato que todavía no está
// activo. Que en la práctica no se embarque contra un contrato sin firmar es
// cierto, pero es una regla del negocio que el dueño no ha dado, y bloquear por
// una regla que no puedo citar paraliza embarques que hoy salen. Se avisa.

module.exports = function spaEntregas(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS spa_entregas (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id     TEXT    NOT NULL,
      -- El embarque, cuando está en la columna vertebral de operaciones. Es
      -- opcional a propósito: una entrega puede registrarse antes de que
      -- exista el expediente, y exigirlo obligaría a inventar uno.
      operation_id    INTEGER,
      cantidad        REAL    NOT NULL,
      -- La unidad se COPIA del contrato al imputar, no se consulta cada vez.
      -- Si mañana alguien corrige la unidad del contrato, lo ya despachado se
      -- despachó en la unidad que decía entonces.
      unidad          TEXT,
      -- Fecha DEL NEGOCIO, no del reloj: cuándo salió el embarque. El patrón de
      -- la casa agrupa por fecha de negocio y nunca por created_at, que se
      -- guarda en UTC y mueve el cierre de mes cinco horas.
      fecha           TEXT    NOT NULL,
      nota            TEXT,
      anulada_en      TEXT,
      anulada_por     INTEGER,
      anulada_motivo  TEXT,
      created_by      INTEGER,
      created_at      TEXT    DEFAULT (datetime('now')),
      organization_id INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_spa_entregas_contrato
      ON spa_entregas(organization_id, document_id, fecha);
  `);
};
