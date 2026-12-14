"use strict";
const express = require("express");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const tenant = require("../services/tenantScope");
// GOS-142 · El escritor único de la bitácora y el reloj de la operación.
const { bitacora } = require("./_helpers");
const fecha = require("../utils/fechaLocal");
const csv = require("../utils/csv");

const router = express.Router();
// Minimum level: AUDIT (55). Covers AUDIT, COMPLIANCE, ACCOUNTING, TREASURY, CFO, directors, admins.
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// La guarda es de router, no de endpoint: vale para todo lo que cuelgue de
// /audit. Conceder la funcion de auditoria ahora abre el registro sin tener
// que subirle el nivel de rol a un auditor, que es lo que habia que hacer
// antes y arrastraba consigo todo lo demas que el nivel 55 concede.
const verAuditoria = requirePermOrLevel("audit", "VER", 55);

router.use(authenticate, verAuditoria);

const MAX_LIMIT = 500;

// ─── GOS-142 · EL ALCANCE Y LOS FILTROS, EN UN SOLO SITIO ───────────────────
//
// Esto vivía dentro del manejador del listado. La exportación de abajo tiene
// que aplicar EXACTAMENTE las mismas reglas —el acote por empresa y el límite
// de quién puede filtrar por usuario—, y copiarlas habría sido la octava
// duplicación de una regla en este repositorio.
//
// Y acá el costo de que las dos copias se desfasen es peor que en otros sitios:
// una exportación que acota distinto que la pantalla deja salir en un archivo
// lo que la pantalla no muestra, y nadie lo nota porque el archivo se abre
// afuera.
function condicionesDe(req, alcance) {
  const conditions = [];
  const params     = [];

  // `crossOrg` y no `platformOperator`: es la clave que `scope` devuelve de
  // verdad. Lo escribí mal en GOS-47 y el efecto era silencioso y al revés de
  // lo que se ve a simple vista: el operador de plataforma —el único que SÍ
  // puede cruzar la frontera— quedaba acotado a su propia empresa, y por
  // tanto era el único que no podía auditar el grupo completo.
  //
  // No lo cazó ninguna de mis pruebas de GOS-47 porque todas ejercitaban el
  // filtro por empresa, que es el defecto que estaba cerrando, y ninguna
  // ejercitaba el camino del operador. Lo encontró una prueba de las rutas de
  // organizaciones, donde el mismo error hizo que el operador no pudiera
  // crear una empresa.
  // ─── GOS-254 · LA CONDICIÓN DE EMPRESA SALE DE LA LISTA Y SE ESCRIBE FIJA ─
  //
  // Estaba acotado desde GOS-47 y FUNCIONABA. Lo que cambia es dónde vive la
  // condición, y el motivo lo midió el registro de `audit_log` en la detectora:
  //
  //   · la detectora lee el TEXTO de la consulta, y acá el WHERE se armaba
  //     con `conditions.join(" AND ")` interpolado, así que veía `${where}` y
  //     no la columna. Tres consultas de la bitácora quedaban sin vigilancia
  //     aunque estuvieran bien; y
  //
  //   · la condición de empresa era UN elemento de una lista de condiciones
  //     opcionales. Nada en la forma del código decía que esa no es opcional.
  //     Un cambio en el armado de la lista —o un `return` temprano— la deja
  //     fuera sin que nada avise, y lo que se filtra es el rastro completo de
  //     la otra empresa: quién creó qué cliente, a quién se le dio qué
  //     permiso, qué documento se anuló y desde qué IP.
  //
  // Ahora el filtro de empresa va ESCRITO en cada consulta y lo opcional se
  // interpola aparte. La forma del código dice lo que la regla dice: la
  // empresa no se negocia, los demás filtros sí.
  //
  // `cruza` es 1 solo para el operador de plataforma, que es el único que ya
  // podía cruzar la frontera.
  if (!alcance.crossOrg) {
    // LAS FILAS VIEJAS QUEDAN FUERA, Y ES A PROPÓSITO
    //
    // Lo escrito antes de que existiera la columna tiene `organization_id`
    // en NULL, y no se puede atribuir hacia atrás sin inventar: el
    // `username` no dice de qué empresa era la operación, y un usuario pudo
    // haber cambiado de organización. Rellenarlas adivinando sería falsear
    // una bitácora, que es justo lo que una bitácora no puede permitirse.
    //
    // Así que las ve solo quien está marcado como operador de plataforma,
    // que es el único que ya podía cruzar la frontera. No se pierden, no se
    // falsean y no se filtran. Lo mismo vale para las acciones del portal
    // público y del sistema, que no tienen usuario y por tanto no tienen
    // organización a la que pertenecer.
  }

  // Optional filters — only COMPLIANCE+ (65) may filter by user/action to prevent
  // lower-level auditors from fishing through other users' activity.
  if ((ROLE_LEVEL[req.user.role] || 0) >= 65) {
    if (req.query.username) { conditions.push("username = ?");       params.push(req.query.username); }
    // GOS-158 · Varias acciones separadas por coma, en UNA búsqueda.
    //
    // POR QUÉ HACÍA FALTA. La misma acción puede estar anotada con dos nombres
    // históricos: firmar quedó como `FIRMA_REGISTRADA` por una ruta y como
    // `SST_SIGN` por la otra. Con `LIKE %x%` ninguna búsqueda traía las dos
    // —«FIRMA» no encuentra `SST_SIGN` y «SIGN» no encuentra
    // `FIRMA_REGISTRADA`—, así que quien auditaba las firmas veía la mitad y
    // no tenía forma de saberlo.
    //
    // Los nombres viejos NO se renombran: hay registros con los dos, y
    // reescribirlos dejaría la bitácora diciendo que esas firmas no ocurrieron.
    // Lo que se arregla es poder preguntar por los dos a la vez.
    //
    // Un valor sin coma se comporta EXACTAMENTE como antes, así que ningún
    // cliente que ya consulte cambia de respuesta.
    if (req.query.action) {
      const acciones = String(req.query.action).split(",")
        .map(a => a.trim()).filter(Boolean);
      if (acciones.length) {
        conditions.push(`(${acciones.map(() => "action LIKE ?").join(" OR ")})`);
        acciones.forEach(a => params.push(`%${a}%`));
      }
    }
    if (req.query.doc_id)   { conditions.push("doc_id = ?");         params.push(req.query.doc_id); }
    if (req.query.from)     { conditions.push("ts >= ?");            params.push(req.query.from); }
    if (req.query.to)       { conditions.push("ts <= ?");            params.push(req.query.to); }
  }
  // Los dos parámetros del filtro fijo van PRIMERO, porque su condición es la
  // primera del WHERE y SQLite ata por posición. Es la lección de GOS-233: los
  // puse al final una vez y la consulta devolvió cualquier cosa.
  const empresa = [alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null];
  return { conditions, params, empresa };
}

// Solo lo OPCIONAL se interpola. La condición de empresa va escrita en cada
// consulta, y no en una constante que se interpole: lo intenté así primero y la
// detectora siguió ciega, porque lee el texto de la consulta y una constante le
// muestra `${...}`. Es la cuarta vez en cuatro ciclos que intento ahorrarme la
// repetición y la cuarta vez que la detectora tiene razón; la repetición ES el
// punto, porque es lo que hace que el filtro se vea donde se usa.
//
// `organization_id IS ?` y no `= ?`: lo escrito antes de que existiera la
// columna tiene NULL, y `= NULL` no iguala nada. Por qué esas filas solo las ve
// el operador de plataforma está arriba, en GOS-47.
function extraDe(conditions) {
  return conditions.length ? `AND ${conditions.join(" AND ")}` : "";
}


router.get("/", (req, res) => {
  try {
    const rawLimit  = parseInt(req.query.limit,  10);
    const rawOffset = parseInt(req.query.offset, 10);
    const limit  = (!rawLimit  || rawLimit  < 1) ? 100 : Math.min(rawLimit,  MAX_LIMIT);
    const offset = (!rawOffset || rawOffset < 0) ? 0   : rawOffset;

    // ─── GOS-47 · La bitácora también tiene dueño ───────────────────────────
    //
    // EL DEFECTO
    //
    // Esto era `SELECT * FROM audit_log` sin ninguna condición de
    // organización, y la puerta de este router es nivel 55. Cualquier auditor
    // de una empresa del grupo leía y FILTRABA el rastro de las otras: quién
    // creó qué cliente, a quién se le concedió qué permiso, qué documento se
    // anuló y cuándo. Es el inventario de la operación ajena, con buscador.
    //
    // La detectora de aislamiento no podía verlo: su regla es «las tablas con
    // alcance llevan organization_id en el SQL», y `audit_log` no tenía la
    // columna, así que nunca entró a la lista. El punto ciego era la ausencia
    // de la columna, no la consulta.
    //
    // FALLA CERRADO
    //
    // `scope` devuelve `ok: false` cuando no puede determinar la organización,
    // y eso quiere decir «no se devuelve nada», nunca «se devuelve todo». Es
    // la misma disciplina del resto del sistema.
    const alcance = tenant.scope(req.user);
    if (!alcance.ok) {
      return res.status(403).json({ error: alcance.error, detail: alcance.detail });
    }

    const { conditions, params, empresa } = condicionesDe(req, alcance);

    const extra = extraDe(conditions);
    const rows  = db.prepare(
      `SELECT * FROM audit_log
        WHERE (? = 1 OR organization_id IS ?) ${extra}
        ORDER BY ts DESC LIMIT ? OFFSET ?`
    ).all(...empresa, ...params, limit, offset);

    const total = db.prepare(
      `SELECT COUNT(*) AS c FROM audit_log
        WHERE (? = 1 OR organization_id IS ?) ${extra}`
    ).get(...empresa, ...params).c;

    res.json({ rows, total, limit, offset });
  } catch (e) {
    console.error("[audit] error:", e.message);
    res.status(500).json({ error: "Error interno" });
  }
});

// ─── GOS-142 · LA EXPORTACIÓN QUE EL PERMISO PROMETÍA ───────────────────────
//
// `AUDITORIA_CONSULTA` concede `audit.VER` y `audit.EXPORTAR` desde que existe
// el catálogo de funciones, y EXPORTAR no abría nada: no había ruta. La función
// estaba en la lista de huérfanas de `tests/func-roles-matriz.test.js` con ese
// motivo escrito.
//
// Construirla no inventa ninguna regla de negocio: el permiso ya declara la
// capacidad, y lo que un auditor pide es precisamente poder llevarse el rastro.
// Lo que sí decido acá, y queda dicho:
//
//   · FORMATO CSV, que es lo que abre cualquier hoja de cálculo y lo que un
//     auditor externo puede leer sin el sistema;
//   · EL MISMO ALCANCE Y LOS MISMOS FILTROS que el listado, por `condicionesDe`
//     y no por una copia;
//   · UN TOPE, y si se alcanza el archivo LO DICE en su última fila. Una
//     exportación truncada que no avisa es un registro falseado: quien la
//     recibe cree tener todo;
//   · LA EXPORTACIÓN SE AUDITA A SÍ MISMA. Es la única acción que se lleva el
//     rastro completo, y sin esta línea sería la única que no deja rastro.
const MAX_EXPORT = 50000;

// ─── GOS-153 · EL ESCAPE SE MUDÓ A `utils/csv.js` ───────────────────────────
//
// Estaba acá, escrito para esta exportación. Al construir el extracto contable
// hizo falta el mismo escape, y copiarlo habría dejado la segunda copia sin las
// dos piezas que nadie recuerda: el entrecomillado que impide que un dato con
// comas desalinee el archivo, y el apóstrofo que impide que Excel EJECUTE una
// celda que empieza con `=`.
//
// El motivo completo de cada una está en ese archivo.
const COLUMNAS = ["id", "ts", "username", "user_id", "action", "entity", "entity_id",
                  "doc_id", "client_id", "ip", "organization_id", "details"];

const exportarAuditoria = requirePermOrLevel("audit", "EXPORTAR", 65);

router.get("/export.csv", exportarAuditoria, (req, res) => {
  try {
    const alcance = tenant.scope(req.user);
    if (!alcance.ok) {
      return res.status(403).json({ error: alcance.error, detail: alcance.detail });
    }
    const { conditions, params, empresa } = condicionesDe(req, alcance);
    const extra = extraDe(conditions);

    // Se pide UNA fila más que el tope para saber si quedó algo afuera, sin
    // tener que contar la tabla entera.
    const filas = db.prepare(
      `SELECT * FROM audit_log
        WHERE (? = 1 OR organization_id IS ?) ${extra}
        ORDER BY ts DESC LIMIT ?`)
      .all(...empresa, ...params, MAX_EXPORT + 1);
    const truncado = filas.length > MAX_EXPORT;
    const salida = truncado ? filas.slice(0, MAX_EXPORT) : filas;

    const contenido = csv.archivo(COLUMNAS, salida, {
      aviso: truncado
        ? `AVISO: la exportación se detuvo en ${MAX_EXPORT} filas y HAY MÁS. ` +
          `Acote el rango con los parámetros from y to y vuelva a exportar: ` +
          `este archivo NO es el rastro completo.`
        : null });

    // La exportación se audita. Queda ANTES de enviar el archivo: si el envío
    // falla a mitad, el intento ya está registrado, que es el lado correcto del
    // error para una bitácora.
    // La firma es `bitacora(req, campos)`: la petición va APARTE y no dentro
    // del objeto. Lo escribí al revés primero y el efecto habría sido silencioso
    // —`bitacora` se traga sus errores a propósito, para que la auditoría nunca
    // bloquee una operación—, así que la exportación habría quedado sin
    // registrar sin que nada avisara. Hay prueba que lo fija.
    bitacora(req, { action: "AUDITORIA_EXPORTADA", entity: "audit_log",
      details: { filas: salida.length, truncado, filtros: {
        username: req.query.username ?? null, action: req.query.action ?? null,
        from: req.query.from ?? null, to: req.query.to ?? null } } });

    csv.cabeceras(res, `auditoria-${fecha.hoy()}.csv`);
    res.send(contenido);
  } catch (e) {
    console.error("[audit/export] error:", e.message);
    res.status(500).json({ error: "Error interno" });
  }
});

module.exports = router;
