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
const { filtroDeUsuario } = require("./tenantScope");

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
    // ALCANCE COMPROBADO ARRIBA: `jefesDelArea(areaCode, organizationId)`
    // resuelve los destinatarios con `u.organization_id IS ?` en su propia
    // consulta, así que la lista ya viene de UNA empresa. El aviso va solo a
    // esos ids.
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

// ─── GOS-104 · Avisar a UNA persona ─────────────────────────────────────────
//
// `avisarAlArea` escribe en `authority_notices` y resuelve a quién. Esto es la
// mitad simple: avisarle a alguien concreto. Va en el mismo archivo y usando la
// misma tabla a propósito —una segunda forma de avisar es una bandeja que nadie
// mira—, y devuelve si escribió, para que quien llame pueda decirlo en vez de
// suponerlo.
function avisarAPersona({ userId, kind, title, body, actorId = null }) {
  if (!userId) return { ok: false, motivo: "SIN_DESTINATARIO" };

  // ─── EL ALCANCE, QUE LA DETECTORA ME HIZO PONER ──────────────────────────
  //
  // Mi primera versión leía al destinatario por id a secas. La detectora de
  // alcance heredado lo marcó y tenía razón, por un motivo que no había
  // pensado: un aviso lleva TÍTULO Y CUERPO, y el cuerpo dice cosas de la
  // operación. Escribirle a alguien de otra empresa del grupo no es solo
  // molestarlo: es ponerle en su bandeja el nombre de un cliente, una
  // credencial o una cifra de otra empresa.
  //
  // Con `actorId` el destinatario se busca DENTRO del alcance de quien avisa, y
  // si está fuera no se escribe. Sin `actorId` —las llamadas internas del
  // propio motor, como el barrido de vencimientos— `filtroDeUsuario` devuelve
  // `1=1`, que es su conducta documentada: un proceso del sistema sí puede
  // avisarle a cualquiera, y quien decide a quién es la consulta que ya trajo
  // la lista acotada.
  const f = filtroDeUsuario(actorId, "u");
  const u = db.prepare(
    `SELECT u.id FROM users u WHERE u.id = ? AND u.active = 1 AND ${f.sql}`)
    .get(userId, ...f.params);

  // Una persona inactiva no recibe avisos: la bandeja de alguien que ya no
  // trabaja acá es un aviso que nadie va a leer, y contarlo como enviado haría
  // creer que se avisó. Fuera de alcance, lo mismo y por otro motivo.
  if (!u) {
    // ALCANCE GLOBAL A PROPOSITO: el id es el de LA PROPIA SESIÓN, así que la
  // frontera la da el token y no hay empresa que filtrar. Acotar acá exigiría
  // conocer la empresa de quien pregunta para poder leer a quien pregunta.
  const existe = db.prepare("SELECT id, active FROM users WHERE id = ?").get(userId);
    return { ok: false,
             motivo: !existe ? "DESTINATARIO_NO_EXISTE"
                   : !existe.active ? "DESTINATARIO_INACTIVO"
                   : "DESTINATARIO_FUERA_DE_ALCANCE" };
  }
  db.prepare(`INSERT INTO authority_notices (user_id, notice_kind, title, body)
    VALUES (?,?,?,?)`).run(userId, kind, title, body ?? null);
  return { ok: true, user_id: userId };
}

module.exports = { jefesDelArea, areaExiste, avisarAlArea, avisarAPersona };
