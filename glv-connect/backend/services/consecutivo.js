"use strict";
// GOS-64 · El consecutivo de un documento, en UN solo lugar.
//
// EL DEFECTO, QUE ESTÁ VIVO Y DISPARA EL 31 DE DICIEMBRE
//
// `nextCode` estaba escrita a mano ONCE veces: animalHealth, entityCreate,
// documentSupport, occupationalSafety, operationSpine, clientReports,
// agribusiness, managementCore, authority, controlTower y purchaseSupport.
//
// GOS-52 arregló UNA de las once. Su comentario lo decía:
//
//   «El año sale del día de la OPERACIÓN y no del reloj del servidor. Era
//    `new Date().getFullYear()`, que es UTC. El 31 de diciembre a las 19:00 de
//    Bogotá el servidor ya cree que es el año siguiente, así que un consecutivo
//    expedido esa tarde saldría numerado con el año entrante.»
//
// Las otras diez siguieron con `new Date().getFullYear()`. Medido:
//
//   instante UTC                         2027-01-01T00:30:00Z
//   día de la operación en Bogotá        2026-12-31
//   new Date(...).getFullYear()          2027
//
// Así que el 31 de diciembre de 2026 a las 19:30 de Bogotá, diez módulos
// emitirían `AUT-2027-00001`, `OPE-2027-...`, `HAL-2027-...`.
//
// Y ES PEOR QUE UN NÚMERO FEO
//
// El siguiente consecutivo se busca con `LIKE 'AUT-2027-%'`. Ese documento
// prematuro ya está en la serie de 2027, así que el primer documento real de
// enero sale 00002 y la serie de 2026 termina con un hueco. Una autoridad que
// revise continuidad de consecutivos ve un salto que nadie puede explicar.
//
// Es la misma clase que costó siete copias de la condición de vigencia: la
// regla correcta escrita a mano en N sitios y corregida en uno.
//
// QUÉ HACE ESTE ARCHIVO Y QUÉ NO
//
// Centraliza las DOS cosas que todas las copias comparten: de dónde sale el año
// y cómo se incrementa. No centraliza el formato: cada módulo tiene su ancho
// —cuatro, cinco o seis dígitos— y su serie, y unificarlos cambiaría códigos
// que ya están impresos en documentos. Cada módulo conserva su `nextCode` como
// envoltura delgada de tres líneas.

const db = require("../db/database");
const fecha = require("../utils/fechaLocal");

// EL AÑO DE LA SERIE
//
// Del día de la operación, no del reloj del proceso. Es la única línea que de
// verdad importa de todo este archivo, y es la que estaba mal en diez sitios.
function anioDeLaSerie() {
  return Number(fecha.hoy().slice(0, 4));
}

// El siguiente número de una serie.
//
//   serie      el prefijo completo, incluido el guión final: "AUT-2026-"
//   tabla      de dónde se lee el último
//   columna    la columna del código
//   ancho      dígitos con que se rellena
//   filtroSql  condición extra, ya con sus `?` —por ejemplo acotar por
//              organización—. Va en AND con el LIKE de la serie.
//   filtroArgs los argumentos de esa condición
//
// La tabla y la columna se interpolan porque son nombres de identificador y no
// pueden ir como parámetro. Se validan contra la forma de un identificador:
// sin eso, un nombre de tabla que viniera de fuera sería inyección.
function siguienteDeSerie({ serie, tabla, columna, ancho = 5,
                            filtroSql = "", filtroArgs = [] }) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tabla) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(columna)) {
    throw new Error(`siguienteDeSerie: "${tabla}"."${columna}" no es un identificador`);
  }
  const extra = filtroSql ? ` AND ${filtroSql}` : "";
  const last = db.prepare(
    `SELECT ${columna} AS code FROM ${tabla}
      WHERE ${columna} LIKE ?${extra}
      ORDER BY ${columna} DESC LIMIT 1`).get(`${serie}%`, ...filtroArgs);
  const n = last ? Number(String(last.code).split("-").pop()) + 1 : 1;
  return `${serie}${String(n).padStart(ancho, "0")}`;
}

// La forma que usan ocho de los once módulos: PREFIJO-AÑO-NNNNN.
function porPrefijoYAnio(prefijo, tabla, columna, ancho = 5, opciones = {}) {
  return siguienteDeSerie({
    serie: `${prefijo}-${anioDeLaSerie()}-`, tabla, columna, ancho, ...opciones });
}

module.exports = { anioDeLaSerie, siguienteDeSerie, porPrefijoYAnio };
