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
  // ─── GOS-75 · SE ORDENA POR EL NÚMERO, NO POR EL TEXTO ────────────────────
  //
  // EL DEFECTO, MEDIDO, Y AFECTABA A LOS ONCE MÓDULOS
  //
  // Era `ORDER BY ${columna} DESC`, o sea orden alfabético. Mientras todos los
  // códigos de la serie tienen el mismo ancho da lo mismo. En cuanto uno lo
  // pasa, no:
  //
  //   serie con 999   ->  siguiente CO-GR-2026-1000   correcto
  //   serie con 1000  ->  siguiente CO-GR-2026-1000   REPITE, y para siempre
  //
  // Porque "999" es alfabéticamente MAYOR que "1000" —compara "9" contra "1"—
  // así que el máximo se queda clavado en 999 y la serie nunca avanza. Con el
  // código como llave primaria, como en `operations`, el alta revienta; sin
  // llave, quedan dos documentos con el mismo consecutivo.
  //
  // No es teórico para los anchos pequeños: el código de operación usa TRES
  // dígitos, y mil operaciones es un año de trabajo.
  //
  // El `substr` arranca después del prefijo, cuya longitud ya conocemos, y el
  // LIKE de arriba garantiza que todas las filas lo llevan.
  const extra = filtroSql ? ` AND ${filtroSql}` : "";
  const last = db.prepare(
    // ALCANCE COMPROBADO ARRIBA: `extra` lleva el `filtroSql` que esta función
    // RECIBE de quien llama, porque la serie es por empresa y solo el llamador
    // sabe de cuál. Que los veintinueve llamadores lo manden es lo que mide
    // `tests/consecutivo-por-empresa.test.js`, contando sus argumentos.
    `SELECT ${columna} AS code FROM ${tabla}
      WHERE ${columna} LIKE ?${extra}
      ORDER BY CAST(substr(${columna}, ?) AS INTEGER) DESC LIMIT 1`)
    // EL ORDEN DE LOS PARÁMETROS, QUE ME COSTÓ UN DEFECTO
    //
    // Los `?` se enlazan por POSICIÓN EN EL SQL: primero el del LIKE, después
    // los de `filtroSql`, y de último el del `substr` del ORDER BY. Mi primera
    // versión pasaba el desplazamiento del substr ANTES de `filtroArgs`, así
    // que con un filtro puesto el número del substr se enlazaba al filtro.
    //
    // No lo cazó ninguna prueba porque `filtroSql` no tenía un solo llamador:
    // una opción sin usar es una opción sin comprobar. Ahora la usa
    // `operationSpine`, que era la última copia escrita a mano.
    .get(`${serie}%`, ...filtroArgs, serie.length + 1);

  // Y UN CÓDIGO ILEGIBLE SE DENUNCIA EN VEZ DE PROPAGARSE
  //
  // `Number("abc") + 1` es NaN, y `String(NaN).padStart(5,"0")` da "00NaN": el
  // sistema emitía un consecutivo con la palabra NaN dentro y lo guardaba. Si
  // una fila de esta serie tiene el sufijo corrompido, lo que corresponde es
  // detenerse y decir cuál, no inventar el siguiente número encima.
  let n = 1;
  if (last) {
    const ultimo = Number(String(last.code).slice(serie.length));
    if (!Number.isFinite(ultimo)) {
      throw new Error(
        `siguienteDeSerie: el código "${last.code}" de ${tabla}.${columna} no ` +
        `termina en un número, así que no se puede continuar la serie "${serie}". ` +
        `Corrija esa fila antes de emitir el siguiente.`);
    }
    n = ultimo + 1;
  }
  return `${serie}${String(n).padStart(ancho, "0")}`;
}

// ─── GOS-126 · DOS EMPRESAS DEL GRUPO NO COMPARTEN NUMERACIÓN ───────────────
//
// El dueño lo dijo con todas las palabras en el inventario de soportes:
// «consecutivo independiente por entidad y por tipo. Dos empresas del grupo no
// pueden compartir numeración».
//
// Medido: de los diecisiete sitios que piden un consecutivo, UNO numeraba por
// empresa —el expediente de operación, que ya pasaba `filtroSql`— y los otros
// dieciséis compartían la serie entre las tres empresas del grupo. Así que la
// remisión número 5 de Colombia y la de Miami eran la misma serie, y el acta,
// la orden de servicio, la declaración de cambio y el documento soporte igual.
//
// POR QUÉ LA EMPRESA VA EN EL CÓDIGO Y NO SOLO EN EL FILTRO
//
// Numerar por empresa con el mismo formato produce DOS documentos con el mismo
// código —`REM-2026-00001` en Colombia y en Miami— y varias de esas columnas
// son `UNIQUE` globales, así que el segundo no entraría. Las dos salidas eran:
//
//   quitar el UNIQUE global y hacerlo UNIQUE(organization_id, código), que
//   obliga a reconstruir cada tabla con los datos dentro;
//
//   o meter la empresa EN la serie, que es lo que se hace acá.
//
// La segunda además resuelve algo que la primera no: el código DICE qué empresa
// lo emitió. Un `REM-GLVUS-2026-00001` en un correo o en un reclamo se
// identifica solo, sin ir a buscar la fila.
//
// LO YA EMITIDO NO SE TOCA
//
// Los códigos viejos siguen como están. El prefijo nuevo es otra serie, así que
// cada empresa arranca en 00001 sin colisionar con nada: `LIKE 'REM-GLV-2026-%'`
// no ve a `REM-2026-00001`. No hay renumeración, que es lo que el dueño pidió
// conservar en la respuesta 14.
//
// Sin empresa —una tarea del sistema, un catálogo compartido— la serie queda
// como estaba. No se inventa una empresa para completar el formato.
function serieDeEmpresa(organizationId) {
  if (organizationId == null) return "";
  const o = db.prepare("SELECT code FROM organizations WHERE id = ?").get(organizationId);
  // Si la empresa no existe, no se adivina: la serie queda sin segmento, que es
  // el comportamiento anterior. Un código con el nombre de una empresa
  // inventada sería peor que uno sin empresa.
  return o?.code ? `${o.code}-` : "";
}

// La forma que usan ocho de los once módulos: PREFIJO-[EMPRESA-]AÑO-NNNNN.
//
// `organizationId` es opcional para no romper a los llamadores que todavía no
// lo pasan, y cada uno se migra con su prueba. Lo que NO se hace es derivarlo
// acá dentro del usuario: este módulo no sabe quién pregunta, y adivinarlo
// sería la clase de magia que después nadie puede explicar.
// ─── GOS-129 · LA EMPRESA DE UNA HIJA SIN COLUMNA PROPIA ────────────────────
//
// Hay tablas que NO tienen `organization_id` a propósito, y la decisión está
// escrita en `db/schema/tenancyFase5.js`: cuando la llave al padre es NOT NULL,
// la empresa de la hija es la empresa de su padre SIEMPRE, y darle columna
// propia sería escribir dos veces el mismo hecho —con el riesgo de que las dos
// copias dejen de coincidir, que es el defecto que este repositorio ya pagó
// siete veces con la condición de vigencia—.
//
// Pero numerar por empresa es CONTAR las filas de esa empresa, y sin columna no
// hay nada que contar: la serie se comparte entre las tres empresas. Las dos
// salidas malas eran agregar la columna duplicada, o dejar la serie compartida.
//
// Esta es la tercera: se cuenta con un filtro que pregunta al padre. El `IS` en
// vez de `=` es deliberado: compara bien contra nulo, así que una fila vieja
// cuyo padre no tiene empresa no se cuela en la serie de nadie.
//
// REQUISITO, Y NO ES NEGOCIABLE: la llave al padre tiene que ser NOT NULL. Con
// una llave nullable, la fila sin padre no tiene a quién preguntarle de qué
// empresa es, y quedaría fuera de toda serie —numerada aparte y en silencio—.
function porEmpresaDelPadre(prefijo, tabla, columna, ancho,
                            { padre, fk, organizationId }) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(padre) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(fk)) {
    throw new Error(`porEmpresaDelPadre: "${padre}"."${fk}" no es un identificador`);
  }
  if (organizationId == null) {
    // Sin empresa la serie queda como estaba: no se inventa un segmento ni se
    // acota por un padre que no se preguntó.
    return porPrefijoYAnio(prefijo, tabla, columna, ancho);
  }
  return porPrefijoYAnio(prefijo, tabla, columna, ancho, {
    organizationId,
    filtroSql: `${fk} IN (SELECT p.id FROM ${padre} p WHERE p.organization_id IS ?)`,
    filtroArgs: [organizationId],
  });
}

function porPrefijoYAnio(prefijo, tabla, columna, ancho = 5, opciones = {}) {
  const { organizationId, ...resto } = opciones;
  const empresa = serieDeEmpresa(organizationId);
  const filtro = organizationId != null
    // El filtro va ADEMÁS del prefijo. Es redundante hoy —el prefijo ya separa
    // las series— y es lo que impide que un cambio de formato futuro vuelva a
    // mezclar las numeraciones sin que nada avise.
    ? { filtroSql: "organization_id IS ?", filtroArgs: [organizationId] }
    : {};
  return siguienteDeSerie({
    serie: `${prefijo}-${empresa}${anioDeLaSerie()}-`,
    tabla, columna, ancho, ...filtro, ...resto });
}

module.exports = {
  anioDeLaSerie, siguienteDeSerie, porPrefijoYAnio, serieDeEmpresa,
  porEmpresaDelPadre,
};
