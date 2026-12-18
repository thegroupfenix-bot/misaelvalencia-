"use strict";
// GOS-493 · LA REVISIÓN LEGAL DEL CONTRATO, QUE NO EXISTÍA
//
// DE DÓNDE SALE ESTO, Y ES UNA RESPUESTA DEL DUEÑO, NO UNA SUPOSICIÓN MÍA
//
//   «Vendemos sí por contrato una sola entrega y por varias entregas, así
//    vendemos actualmente pero EN LA PARTE LEGAL SIEMPRE EL ABOGADO DEBERÁ
//    REVISAR EL CONTRATO SIEMPRE DEBERÁ HACERLO, hay detalles que se ajustan
//    NO SIEMPRE SON LAS MISMAS CONDICIONES. Eso debe quedar claro.»
//
// EL DEFECTO QUE ESA FRASE CONVIERTE EN DEFECTO
//
// Medido en `routes/documents.js`: un SCO y un FCO nacen «Emitido» y tienen que
// recorrer la máquina de estados —Emitido, Pendiente, Firmado, Activo—. Un SPA
// nacía con `status = "Activo"` de una sola línea.
//
// Es decir: EL CONTRATO QUEDABA ACTIVO EN EL INSTANTE EN QUE ALGUIEN LO CREABA,
// sin que ningún abogado lo hubiera visto, y sin que quedara rastro de nada.
//
// POR QUÉ ESTO SÍ BLOQUEA, CUANDO CASI TODO LO DEMÁS AVISA
//
// En esta sesión la regla ha sido avisar y no bloquear cuando el dueño no ha
// dado la regla: la credencial vencida avisa, el halal avisa, el destino sin
// datos avisa. Acá la dio, y la dio con énfasis y repetida: «siempre», dos
// veces, y «eso debe quedar claro». Bloquear es implementar lo que pidió.
//
// LA HUELLA, QUE SALE DE «HAY DETALLES QUE SE AJUSTAN»
//
// Una revisión aprueba UNAS CONDICIONES, no un número de documento. Si después
// se ajusta un detalle —el precio, la cantidad, el plazo, la garantía— lo que
// el abogado leyó ya no es lo que dice el contrato, y esa revisión no puede
// seguir sirviendo de permiso.
//
// Por eso cada revisión guarda la HUELLA de las condiciones que se revisaron.
// Si las condiciones cambian, la huella deja de coincidir y la revisión queda
// VENCIDA: no se borra —el rastro de que alguien revisó y qué dijo es
// justamente lo que hay que conservar— pero deja de habilitar la activación.
//
// Es el mismo mecanismo que `cashDocuments` usa para que un comprobante
// autorizado no se pueda editar y seguir pareciendo autorizado.
//
// LO QUE NO DECIDE ESTE ESQUEMA: quién es «el abogado». La facultad existe
// (`spa.REVISION_LEGAL`); a quién se le da es decisión del dueño.

module.exports = function spaLegal(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS spa_revisiones_legales (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id     TEXT    NOT NULL,
      -- CONFORME habilita la activación; CON_OBSERVACIONES no, y exige decir
      -- cuáles. Una observación sin texto es un rechazo sin motivo, y quien
      -- tiene que corregir el contrato se queda sin saber qué.
      veredicto       TEXT    NOT NULL,
      observaciones   TEXT,
      -- La huella de las condiciones TAL COMO ESTABAN al revisarlas. Si el
      -- contrato se ajusta después, deja de coincidir y esta revisión ya no
      -- habilita nada. No se borra: el rastro se conserva.
      huella          TEXT    NOT NULL,
      revisado_por    INTEGER,
      revisado_en     TEXT    DEFAULT (datetime('now')),
      organization_id INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_spa_rev_documento
      ON spa_revisiones_legales(organization_id, document_id, id DESC);
  `);
};
