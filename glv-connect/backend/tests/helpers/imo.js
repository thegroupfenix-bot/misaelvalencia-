"use strict";

// ─── GOS-420 · UN IMO ÚNICO POR CONSTRUCCIÓN, NO POR SUERTE ─────────────────
//
// EL DEFECTO, y lo que se midió antes de tocarlo:
//
// Cinco archivos de prueba generaban el número IMO así:
//
//     `IMO${Math.floor(Math.random() * 9_000_000) + 1_000_000}`
//
// `vessels.imo_number` es UNIQUE, así que dos sorteos iguales hacen que el
// segundo registro devuelva 409 y la prueba se ponga roja sin que nada esté mal
// en el sistema.
//
// LO MEDIDO:
//   · `buque-ganadero.test.js` pasa 30 de 30 corriendo SOLA;
//   · dentro de la suite completa falló 1 de cada 3 corridas, siempre con
//     «El número IMO ... ya existe».
//
// Y ESO NO CUADRA CON EL AZAR. Ese archivo hace TRES sorteos sobre nueve
// millones: la probabilidad de que dos coincidan es de unas 3 en diez millones.
// Observado: una de cada tres. Un millón de veces más frecuente.
//
// NO ESTABLECÍ EL MECANISMO, y lo digo en vez de inventar una explicación. La
// sospecha —que V8 reparta la misma secuencia de `Math.random()` a procesos
// nacidos en el mismo instante, y el corredor de pruebas lanza cerca de
// trescientos a la vez— es plausible y NO la comprobé.
//
// LO QUE SÍ ES CORRECTO SEA CUAL SEA EL MECANISMO: una prueba no debe depender
// de que dos sorteos no coincidan. El identificador se construye único:
//   · el PID distingue procesos —el corredor da un archivo por proceso, y cada
//     uno tiene su propia base en memoria—;
//   · un contador distingue las llamadas dentro del mismo archivo.
// Con eso no hay dos iguales en la misma base, y deja de depender de la suerte.
//
// Se pone en UN solo sitio a propósito: la fórmula estaba escrita cinco veces y
// arreglarla en el archivo que falló habría dejado los otros cuatro esperando
// su turno. Es el defecto que esta sesión lleva todo el día encontrando.

let n = 0;

/**
 * Número IMO irrepetible dentro de la base de este proceso.
 * Formato: IMO + 7 dígitos, como el real.
 */
function imoUnico() {
  n += 1;
  // El contador ocupa los TRES últimos dígitos y el PID el resto. La primera
  // versión le dejaba UNO solo —`n % 10`— y la llamada número once repetía la
  // primera: un generador «único» que vuelve a empezar a las diez es el mismo
  // defecto que vino a cerrar, con otra cara. Lo vi al imprimir nueve seguidos
  // y mirar el último dígito.
  //
  // Dentro de un proceso, `n` crece y no se repite hasta la llamada 1.000, muy
  // por encima de las tres que hace el archivo más grande. El PID separa
  // procesos por si alguna prueba comparte base en archivo.
  const bruto = (process.pid % 9_000) * 1_000 + (n % 1_000);
  return `IMO${String(1_000_000 + (bruto % 9_000_000)).padStart(7, "0")}`;
}

module.exports = { imoUnico };
