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
    conditions.push("organization_id IS ?");
    params.push(alcance.organizationId ?? null);
  }

  // Optional filters — only COMPLIANCE+ (65) may filter by user/action to prevent
  // lower-level auditors from fishing through other users' activity.
  if ((ROLE_LEVEL[req.user.role] || 0) >= 65) {
    if (req.query.username) { conditions.push("username = ?");       params.push(req.query.username); }
    if (req.query.action)   { conditions.push("action LIKE ?");      params.push(`%${req.query.action}%`); }
    if (req.query.doc_id)   { conditions.push("doc_id = ?");         params.push(req.query.doc_id); }
    if (req.query.from)     { conditions.push("ts >= ?");            params.push(req.query.from); }
    if (req.query.to)       { conditions.push("ts <= ?");            params.push(req.query.to); }
  }
  return { conditions, params };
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

    const { conditions, params } = condicionesDe(req, alcance);

    const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
    const rows  = db.prepare(
      `SELECT * FROM audit_log ${where} ORDER BY ts DESC LIMIT ? OFFSET ?`
    ).all(...params, limit, offset);

    const total = db.prepare(
      `SELECT COUNT(*) AS c FROM audit_log ${where}`
    ).get(...params).c;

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

// ─── Las comillas, los saltos de línea y el riesgo de la hoja de cálculo ────
//
// `details` guarda JSON, así que trae comas y comillas: sin escapar, el archivo
// se desalinea y las columnas dejan de corresponder a sus encabezados.
//
// Y una celda que empieza con `=`, `+`, `-` o `@` la EJECUTA Excel al abrir el
// archivo. Un `action` o un `details` con esa forma convierte la bitácora en un
// vector de ejecución en la máquina del auditor. Se le antepone un apóstrofo,
// que es lo que la hoja de cálculo entiende como «esto es texto»; el dato no se
// altera —el apóstrofo no es parte del valor— y queda dicho en el encabezado.
function celdaCsv(valor) {
  if (valor === null || valor === undefined) return "";
  let t = String(valor);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
}

const COLUMNAS = ["id", "ts", "username", "user_id", "action", "entity", "entity_id",
                  "doc_id", "client_id", "ip", "organization_id", "details"];

const exportarAuditoria = requirePermOrLevel("audit", "EXPORTAR", 65);

router.get("/export.csv", exportarAuditoria, (req, res) => {
  try {
    const alcance = tenant.scope(req.user);
    if (!alcance.ok) {
      return res.status(403).json({ error: alcance.error, detail: alcance.detail });
    }
    const { conditions, params } = condicionesDe(req, alcance);
    const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";

    // Se pide UNA fila más que el tope para saber si quedó algo afuera, sin
    // tener que contar la tabla entera.
    const filas = db.prepare(
      `SELECT * FROM audit_log ${where} ORDER BY ts DESC LIMIT ?`)
      .all(...params, MAX_EXPORT + 1);
    const truncado = filas.length > MAX_EXPORT;
    const salida = truncado ? filas.slice(0, MAX_EXPORT) : filas;

    const lineas = [COLUMNAS.join(",")];
    for (const f of salida) lineas.push(COLUMNAS.map(c => celdaCsv(f[c])).join(","));
    if (truncado) {
      lineas.push(celdaCsv(
        `AVISO: la exportación se detuvo en ${MAX_EXPORT} filas y HAY MÁS. ` +
        `Acote el rango con los parámetros from y to y vuelva a exportar: este ` +
        `archivo NO es el rastro completo.`));
    }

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

    const nombre = `auditoria-${fecha.hoy()}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${nombre}"`);
    // El BOM para que Excel reconozca UTF-8: sin él, los nombres con tilde
    // salen partidos y un auditor ve «Rodrï¿½guez» en el rastro.
    res.send("\uFEFF" + lineas.join("\r\n") + "\r\n");
  } catch (e) {
    console.error("[audit/export] error:", e.message);
    res.status(500).json({ error: "Error interno" });
  }
});

module.exports = router;
