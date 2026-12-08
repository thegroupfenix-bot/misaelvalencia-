"use strict";
// GOS-50 · Un valor de lista cerrada se comprueba contra su lista.
//
// EL DEFECTO QUE ESTO CIERRA
//
// Dieciséis listas de valores permitidos estaban declaradas y exportadas en los
// servicios, y NINGUNA se usaba para validar. `grep "ISSUE_TYPES.includes("` en
// todo el sistema daba cero. Las columnas tampoco tenían `CHECK` en la base, así
// que el camino completo aceptaba cualquier texto. Comprobado por el auditor
// divergente contra la ruta real:
//
//   POST /control-tower/issues  issue_type='PATATA_FRITA'  ->  200
//     guardado en BD: {"issue_code":"NOV-2026-00001","issue_type":"PATATA_FRITA"}
//
//   POST /control-tower/advances  concept='CONCEPTO_INVENTADO'  ->  200
//
// POR QUÉ IMPORTA Y NO ES COSMÉTICO
//
// `createIssue` valida con esmero las fechas, los positivos y la existencia del
// despacho, y no mira el tipo. Pero el TIPO es lo que decide la regla: una
// novedad de FALTANTE se compara contra la tolerancia de merma, una de AVERIA
// va contra el seguro, una de SAQUEO es un hecho punible que se denuncia.
//
// Un tipo escrito a mano —o con una errata— pasa, se guarda, y después:
//
//   - no entra en ningún conteo del tablero, porque los conteos agrupan por los
//     tipos conocidos. La novedad existe y es invisible;
//   - no dispara la regla que le correspondía;
//   - y el día que alguien agregue el `CHECK` a la columna, la base se niega a
//     migrar porque ya hay filas que no lo cumplen.
//
// Lo mismo con el concepto de un anticipo: COMBUSTIBLE, PEAJES y VIATICOS se
// legalizan con soportes distintos, y «OTROS» existe justamente para lo que no
// cabe en los tres. Un concepto inventado se salta esa decisión.
//
// POR QUÉ ACÁ Y NO EN CADA SERVICIO
//
// Son diez sitios. Escribir el `if` diez veces es cómo nació el problema de las
// siete copias de la condición de vigencia, que costó quince pruebas rojas
// cinco horas al día durante semanas. El error se devuelve con la lista
// completa adentro, para que quien llame sepa qué sí vale sin ir a leer el
// código.

// Comprueba un valor contra su lista.
//
//   valor       lo que llegó
//   permitidos  la lista declarada del servicio
//   campo       el nombre del campo, para el mensaje
//   requerido   si falta, ¿es error o se usa el valor por omisión?
//   porOmision  qué poner cuando no viene y no es requerido
//
// Devuelve `{ok:true, value}` o `{ok:false, error, campo, valid, detail}`, que
// es la misma forma que ya usan los demás servicios de este sistema.
// ─── CUÁNDO RECHAZAR Y CUÁNDO SOLO AVISAR ───────────────────────────────────
//
// GOS-50 · Esta distinción me la enseñó una prueba que se puso roja.
//
// Puse la validación de `ct_advances.concept` contra `ADVANCE_CONCEPTS`
// —COMBUSTIBLE, PEAJES, VIATICOS, OTROS— y rompió siete pruebas que crean un
// anticipo con `concept: "Flete"`.
//
// No es que las pruebas estuvieran mal. La tabla tiene `freight_value`,
// `advance_value` y un porcentaje de anticipo: su estructura entera describe un
// anticipo MEDIDO CONTRA EL FLETE, que es la forma más común del anticipo al
// transportador en Colombia. Y la lista declarada son gastos del conductor, que
// es otra cosa. La lista y la estructura de la tabla se contradicen.
//
// Cuál de las dos tiene razón es una decisión CONTABLE —determina con qué
// soporte se legaliza cada concepto— y no me la dieron. Así que:
//
//   RECHAZAR  donde la lista clasifica algo que dispara una regla y está
//             completa: el tipo de una novedad (FALTANTE va contra la merma,
//             AVERIA contra el seguro, SAQUEO es un hecho punible) y la
//             gravedad de un hallazgo (una NC_MAYOR obliga a acción correctiva).
//
//   AVISAR    donde la lista es dudosa y rechazar frenaría la operación. Un
//             anticipo rechazado por un dato de clasificación es un camión
//             detenido; un anticipo con aviso es un contador que lo revisa.
//
// La asimetría es a propósito y es la parte que importa: el costo de equivocarse
// no es el mismo en los dos lados. Cuando el dueño confirme la lista de
// conceptos, `avisa` se cambia por `requerido` en una línea.
function valorDeLista(valor, permitidos, campo, opciones = {}) {
  const { requerido = false, porOmision = null, avisa = false } = opciones;

  if (avisa && valor !== null && valor !== undefined && valor !== "") {
    const texto = String(valor).trim();
    const canonico = permitidos.find(p => p.toUpperCase() === texto.toUpperCase());
    if (canonico) return { ok: true, value: canonico };
    return { ok: true, value: texto,
             aviso: `"${texto}" no está en la lista de ${campo} del sistema ` +
                    `(${permitidos.join(", ")}). Se guarda, pero no va a entrar ` +
                    `en los conteos que agrupan por ${campo} ni a disparar la ` +
                    `regla de ninguno de esos conceptos. Revise si corresponde.` };
  }

  // GOS-67 · EL CÓDIGO DE ERROR SE HACE UN SLUG DEL CAMPO
  //
  // `campo` se usa para dos cosas a la vez: el código de error que lee una
  // máquina y el texto que lee una persona. Y los dos quieren cosas distintas:
  // el detalle se lee mejor con prosa —«no es una base de precio válida»— y el
  // código no puede llevar espacios ni tildes.
  //
  // Con `campo = "base de precio"` el código salía `BASE DE PRECIO_NO_VALIDO`:
  // un código con espacios, que ningún cliente puede comparar. Lo vi al
  // probar mi propio módulo de órdenes de servicio, y venía también de dos
  // llamadas que escribí en GOS-62.
  //
  // Arreglarlo acá lo arregla para los dieciséis llamadores en vez de para los
  // tres míos, y los que ya pasan el nombre de la columna no cambian: el slug
  // de «issue_type» es «ISSUE_TYPE».
  const CODIGO = String(campo)
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")   // quita tildes
    .toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");

  if (valor === null || valor === undefined || valor === "") {
    if (requerido) {
      return { ok: false, error: `${CODIGO}_REQUERIDO`, campo,
               valid: permitidos,
               detail: `Falta ${campo}. Valores válidos: ${permitidos.join(", ")}.` };
    }
    return { ok: true, value: porOmision };
  }

  const texto = String(valor).trim();

  // Se compara en mayúsculas porque todas estas listas son códigos en
  // mayúsculas y quien manda el formulario no tiene por qué saberlo. Se
  // devuelve el valor CANÓNICO de la lista, no el que llegó: así la columna
  // queda uniforme y los conteos que agrupan por ella no parten un tipo en dos.
  const canonico = permitidos.find(p => p.toUpperCase() === texto.toUpperCase());
  if (!canonico) {
    return { ok: false, error: `${CODIGO}_NO_VALIDO`, campo,
             valid: permitidos,
             detail: `"${texto}" no es un ${campo} válido. Los valores que el ` +
                     `sistema reconoce son: ${permitidos.join(", ")}. Un valor ` +
                     `fuera de la lista se guardaría pero no dispararía ninguna ` +
                     `regla y no aparecería en ningún conteo.` };
  }
  return { ok: true, value: canonico };
}

module.exports = { valorDeLista };
