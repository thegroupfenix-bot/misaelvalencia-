"use strict";
// GOS-90 · Avisar al área, en un solo sitio.
//
// POR QUÉ ESTE ARCHIVO EXISTE
//
// GOS-89 escribió `jefesDelArea` dentro de `services/supplierInvoices.js`,
// porque ahí era donde se necesitaba: contabilidad paga y le confirma al jefe
// del área.
//
// Ahora la caja menor necesita exactamente lo mismo —la respuesta 23 pide
// informe a recursos humanos y a seguridad cuando un gasto no estaba
// autorizado— y copiarlo sería la sexta vez que este repositorio paga la misma
// duplicación: siete copias de la condición de vigencia, veintitrés del año
// del consecutivo, cinco del filtro de alcance, seis sembradores de despacho.
//
// Así que se mueve ANTES de que haya dos, no después.
//
// ─── CÓMO SE RESUELVE «EL JEFE DEL ÁREA», Y LO QUE AHÍ FALTA ────────────────
//
// El sistema sabe ÁREAS —`positions.area`— y el rol de cada cargo, pero NADA
// marca quién es el jefe. Se deriva: los usuarios de esa área con el nivel de
// rol más alto.
//
// Lo que hace defendible la derivación es la respuesta 24 del dueño, que
// agrupa a los dos: «autorizaciones, los jefes o coordinadores según
// asignación en el sistema de usuarios». En el catálogo real
// `JEFE_OPERACIONES_PORTUARIAS` y `COORDINADOR_LOGISTICO` son los dos
// LOGISTICS, así que notificar al nivel más alto no elige entre ellos: los
// incluye.
//
// LO QUE NO SE INVENTA: si el área no resuelve a nadie —o no existe en el
// catálogo— quien llama recibe una lista vacía y TIENE QUE DECIRLO. Un aviso
// que el sistema creyó enviar y no envió es peor que ninguno, porque nadie lo
// va a buscar.

const db = require("../db/database");

function jefesDelArea(areaCode, organizationId) {
  if (!areaCode) return [];
  const { ROLE_LEVEL } = require("../middleware/rbac");

  const candidatos = db.prepare(`SELECT u.id, u.name, u.username, u.role
      FROM users u
      JOIN positions p ON p.id = u.position_id
     WHERE p.area = ? AND u.active = 1 AND u.organization_id IS ?`)
    .all(areaCode, organizationId ?? null);
  if (!candidatos.length) return [];

  const nivel = (u) => ROLE_LEVEL[u.role] || 0;
  const tope = Math.max(...candidatos.map(nivel));
  return candidatos.filter(u => nivel(u) === tope);
}

// ¿Existe el área en el catálogo de cargos?
//
// Se pregunta aparte de «¿hay alguien?» porque son dos problemas distintos y
// se arreglan distinto: un área que NO EXISTE hay que crearla —y eso es
// estructura de la empresa, no configuración—; un área que existe y no tiene
// a nadie necesita que alguien ocupe el cargo.
function areaExiste(areaCode) {
  if (!areaCode) return false;
  return !!db.prepare(
    "SELECT 1 FROM positions WHERE area = ? LIMIT 1").get(areaCode);
}

// ─── Avisar, por el buzón por persona que ya existe ─────────────────────────
//
// `authority_notices` es el buzón por persona del sistema. Su nombre viene del
// módulo de autoridad, pero seis sitios lo usan ya para avisos que no tienen
// nada que ver con autorizaciones —firmas, activación de usuarios— así que es
// el buzón general de hecho. Crear una tabla paralela sería dejar a la gente
// con dos bandejas.
//
// Devuelve a QUIÉNES se avisó y, cuando no se pudo avisar a nadie, POR QUÉ:
// que el área no existe, o que existe y está vacía.
function avisarAlArea({ areaCode, organizationId, kind, title, body }) {
  const jefes = jefesDelArea(areaCode, organizationId);

  if (jefes.length) {
    const ins = db.prepare(`INSERT INTO authority_notices
      (user_id, notice_kind, title, body) VALUES (?,?,?,?)`);
    for (const j of jefes) ins.run(j.id, kind, title, body);
  }

  return {
    notificados: jefes.map(j => ({ id: j.id, name: j.name || j.username })),
    ...(jefes.length ? {} : {
      motivo: !areaCode
        ? "SIN_AREA"
        : (areaExiste(areaCode) ? "AREA_SIN_JEFE" : "AREA_NO_EXISTE"),
    }),
  };
}

module.exports = { jefesDelArea, areaExiste, avisarAlArea };
