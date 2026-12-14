"use strict";
// ─── GOS-133 · SEMBRAR UNA RESOLUCIÓN DE LA DIAN, EN UN SOLO SITIO ──────────
//
// POR QUÉ ESTO EXISTE
//
// Nueve archivos de prueba insertaban resoluciones a mano, y los nueve las
// insertaban SIN empresa titular. En producción eso no pasa: `createResolution`
// le pone titular, porque la DIAN expide la resolución a UN NIT.
//
// La diferencia no era cosmética. Mientras la resolución no tuvo titular, la
// empresa de Brasil podía numerar su factura contra la resolución de Colombia y
// llevarse un número de SU rango autorizado —medido y reproducido—. Las pruebas
// no lo veían porque sus resoluciones no tenían de quién ser.
//
// Es la séptima vez en esta sesión que el arnés resulta menos realista que el
// sistema. Las seis anteriores se arreglaron en el archivo donde aparecieron;
// esta se arregla en UNO, porque nueve copias de la misma siembra es como
// empezaron las duplicaciones que este repositorio ya pagó.
//
// El titular por omisión es la empresa FUNDADORA, y no es una comodidad: la
// DIAN es la autoridad colombiana, así que una resolución de la DIAN no puede
// ser de la sede de Miami ni de la de Brasil.

let n = 0;

function sembrarResolucion(db, {
  prefijo,
  desde = 1,
  hasta = 100,
  actual = null,
  vigenteDesde = "2020-01-01",
  vigenteHasta = "2099-12-31",
  activa = 1,
  docType = "FACTURA_VENTA",
  organizationId,              // undefined -> fundadora; null -> sin titular, a propósito
} = {}) {
  const p = prefijo || `SETP${++n}`;
  const titular = organizationId === undefined
    ? db.prepare("SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1")
        .get()?.id ?? null
    : organizationId;

  return db.prepare(`INSERT INTO fe_resolutions
    (resolution_no, doc_type, prefix, number_from, number_to, current_number,
     valid_from, valid_until, active, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(`RES-${p}`, docType, p, desde, hasta,
         actual == null ? desde - 1 : actual,
         vigenteDesde, vigenteHasta, activa, titular)
    .lastInsertRowid;
}

module.exports = { sembrarResolucion };
