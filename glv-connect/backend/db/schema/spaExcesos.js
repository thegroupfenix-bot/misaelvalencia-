"use strict";
// GOS-505 · PASARSE DE LO PACTADO: LA NOVEDAD QUE BLOQUEA
//
// DE DÓNDE SALE, Y ES LA RESPUESTA DEL DUEÑO A LA P72
//
//   «Avisa, genera la novedad y bloquea hasta habilitación del funcionario
//    que agregue y tenga esa facultad: un jefe, director o coordinador,
//    agregando informe y trazabilidad de esto.»
//
// Las tres cosas, en ese orden, y ninguna sobra: avisar sin bloquear deja el
// embarque salir; bloquear sin novedad no deja rastro de que pasó; y una
// habilitación sin informe no se puede defender después ante nadie.
//
// LO QUE HABÍA: el sistema AVISABA y dejaba pasar. Era el valor por omisión
// declarado mientras la P72 estuviera sin contestar, y ya está contestada.
//
// POR QUÉ UNA TABLA PROPIA Y NO `logistics_incidents`
//
// Esa tabla cuelga de `op_id`, una operación logística, y no tiene empresa
// propia. Pasarse de lo pactado es un hecho del CONTRATO --puede ocurrir sin
// que haya una operación logística abierta-- y meterlo ahí sería guardar el
// dato en el sitio equivocado para ahorrarse una tabla. Lo mismo vale para
// `mg_findings` y `sst_incidents`, que son del sistema de gestión y de
// seguridad en el trabajo.
//
// LAS FACULTADES NO SE INVENTAN: YA EXISTEN
//
// El catálogo de autoridades ya trae COORDINADOR (rango 40), JEFE_AREA (50),
// AUTORIZA_EXCEPCION (60, «Autorizado para excepciones») y DIRECCION (90).
// Son exactamente los tres cargos que nombró el dueño, más la facultad
// genérica de excepción, que es literalmente lo que es pasarse de lo pactado.
// Crear un quinto código habría sido un segundo vocabulario para lo mismo.
//
// UNA HABILITACIÓN VALE PARA UN EMBARQUE, NO PARA EL CONTRATO
//
// El dueño no dijo cuál de las dos, así que se tomó la restrictiva y queda
// anotado en PREGUNTAS_ABIERTAS para que lo corrija. Que valga para el
// contrato entero significaría que la primera habilitación abre la puerta a
// todos los excesos que vengan después, y eso no se deduce de su respuesta.
//
// LA TOLERANCIA ES CERO HASTA QUE LLEGUE LA DE LA NORMA
//
// El dueño contestó que la tolerancia de merma sale de la norma, y falta el
// porcentaje (P70). Mientras no esté, cualquier exceso bloquea. No es un
// descuido: poner un 0,5 % «típico» dejaría pasar 150 toneladas de urea sin
// que nadie las autorice.

module.exports = function (db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS spa_excesos (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id         TEXT    NOT NULL,

      -- Las cifras del momento del intento, COPIADAS y no consultadas luego.
      -- Si el contrato cambia después, la novedad tiene que seguir diciendo
      -- contra qué se pasó cuando se pasó: eso es la trazabilidad.
      contratado          REAL,
      entregado_antes     REAL    NOT NULL,
      cantidad_intentada  REAL    NOT NULL,
      exceso              REAL    NOT NULL,
      unidad              TEXT,
      tolerancia_pct      REAL    NOT NULL DEFAULT 0,

      -- El informe de quien INTENTA. Se pide al intentar, no después: quien
      -- despacha es el que sabe por qué viene de más, y preguntárselo a otro
      -- más tarde produce una explicación inventada.
      intentada_por       INTEGER REFERENCES users(id),
      intentada_en        TEXT    NOT NULL DEFAULT (datetime('now')),
      informe             TEXT,

      estado              TEXT    NOT NULL DEFAULT 'PENDIENTE'
                          CHECK(estado IN ('PENDIENTE','HABILITADA','RECHAZADA','USADA')),

      -- El informe de quien HABILITA, y con qué facultad lo hizo. Guardar la
      -- facultad y no solo el nombre importa: una persona puede perder la
      -- facultad mañana, y la novedad tiene que seguir diciendo con cuál se
      -- autorizó entonces.
      resuelta_por        INTEGER REFERENCES users(id),
      resuelta_en         TEXT,
      resuelta_facultad   TEXT,
      motivo              TEXT,

      -- La entrega que finalmente se imputó con esta habilitación. Es lo que
      -- impide reutilizarla: una habilitación gastada no sirve dos veces.
      entrega_id          INTEGER,

      organization_id     INTEGER REFERENCES organizations(id)
    );
    CREATE INDEX IF NOT EXISTS ix_spa_excesos_doc
      ON spa_excesos(document_id, estado);
    CREATE INDEX IF NOT EXISTS ix_spa_excesos_org
      ON spa_excesos(organization_id);
  `);
};
