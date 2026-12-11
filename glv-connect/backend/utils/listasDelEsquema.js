"use strict";
// ─── GOS-245 · LA LISTA DE VALORES SE DERIVA DEL ESQUEMA, NO SE COPIA ───────
//
// EL DEFECTO QUE CIERRA, medido: `POST /voyages/:id/laytime-events` con
// `port_type: "LOAD"` respondía **500**, con el mensaje de la base de datos
// asomando —«CHECK constraint failed: port_type IN ('LOADING','DISCHARGE')»—.
// Quien integra recibe un error del servidor donde debería recibir «ese valor
// no es de la lista, los válidos son estos». Es el defecto 7 de la auditoría,
// vivo en las rutas que se escribieron después de cerrarlo.
//
// POR QUÉ DERIVADA Y NO ESCRITA A MANO
//
// La solución fácil es copiar la lista en el enrutador, como hace
// `VESSEL_TYPES` unas líneas más arriba. Y ya me costó caro en este proyecto:
//
//   · en GOS-58 escribí a mano la lista de estados terminales de un despacho y
//     metí ENTREGADO, que NO es terminal —tiene transición a CUMPLIDO_REMESA—,
//     así que un despacho entregado con la remesa sin cumplir se contaba como
//     cerrado, y es justo el caso que hay que ver porque sin remesa cumplida no
//     se le paga al transportador; y
//
//   · en GOS-234 una prueba comparaba el código contra una copia A MANO del
//     código, y la copia se había desfasado: el detector medía lo
//     desactualizada que estaba la copia.
//
// Una lista copiada tiene dos verdades —la del esquema y la del enrutador— y la
// que gobierna es la del esquema. Derivarla deja una sola.
//
// SE LEE DEL DDL Y NO DE OTRO SITIO porque SQLite no expone los CHECK en
// ningún `PRAGMA`: `table_info` da columnas y tipos, no restricciones. El texto
// de `sqlite_master` es la única fuente, y es la misma que la base aplica.
const db = require("../db/database");

const cache = new Map();

// Devuelve el arreglo de valores que el CHECK de esa columna admite, o `null`
// cuando la columna no tiene CHECK de lista.
//
// `null` y lista vacía NO son lo mismo, y la diferencia importa: `null`
// significa «acá no hay nada que validar» y una lista vacía significaría «no
// se admite ningún valor». Confundirlas haría que una columna sin CHECK
// rechazara todo.
function valoresPermitidos(tabla, columna) {
  const llave = `${tabla}.${columna}`;
  if (cache.has(llave)) return cache.get(llave);

  let valores = null;
  try {
    // El nombre de la tabla va por parámetro, no interpolado: acá el valor
    // puede venir de quien llama.
    const fila = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(tabla);
    if (fila && fila.sql) {
      // `CHECK(port_type IN ('LOADING','DISCHARGE'))`, con o sin espacios, y
      // tolerando que el nombre venga calificado con la tabla.
      const re = new RegExp(
        `CHECK\\s*\\(\\s*(?:\\w+\\.)?${columna}\\s+IN\\s*\\(([^)]*)\\)`, "i");
      const m = fila.sql.match(re);
      if (m) {
        const lista = m[1].match(/'([^']*)'/g);
        if (lista && lista.length) valores = lista.map(s => s.slice(1, -1));
      }
    }
  } catch (_) {
    // Un fallo acá no puede tumbar una ruta: se devuelve `null`, la ruta no
    // valida y la base sigue defendiendo la columna. Peor que validar, mejor
    // que un 500 en el arranque.
    valores = null;
  }

  cache.set(llave, valores);
  return valores;
}

// El ayudante que usan las rutas: devuelve el error listo para responder 400, o
// `null` si el valor está bien.
//
// Un valor ausente NO es un error acá: si el campo es obligatorio lo dice la
// ruta, que es la que sabe. Mezclar las dos cosas haría que un PATCH que no
// toca el campo lo exigiera.
function fueraDeLista(tabla, columna, valor) {
  if (valor === undefined || valor === null || valor === "") return null;
  const validos = valoresPermitidos(tabla, columna);
  if (!validos) return null;
  if (validos.includes(valor)) return null;
  return {
    error: "VALOR_FUERA_DE_LISTA", field: columna, raw: String(valor),
    valid: validos,
    detail: `${columna} no admite "${valor}". Valores válidos: ${validos.join(", ")}.`,
  };
}

module.exports = { valoresPermitidos, fueraDeLista };
