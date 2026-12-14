const express = require("express");
const db = require("../db/database");
const { bitacora } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const au = require("../services/authority");
const tenant = require("../services/tenantScope");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { requireLevel } = require("../middleware/rbac");

const router = express.Router();
// GOS-24 · Este router se queda en el eje de nivel, a proposito.
//
// `PATCH /:id/active` desactiva a una persona: le corta el acceso al sistema
// completo. El modulo `usuarios` declara VER y EXPORTAR, y nada mas, asi que
// no hay accion de funcion que corresponda a desactivar.
//
// Agregarle EDITAR seria facil y seria una decision que no me toca: hace
// falta saber si desactivar a un companero es una funcion que se concede
// —"coordinador de area puede dar de baja a su gente"— o un acto reservado a
// administracion. Las dos respuestas son defendibles y tienen consecuencias
// distintas el dia que alguien se vaya de la empresa.
//
// Queda como pregunta en docs/COLA_DE_TRABAJO.md.
// GOS-53 · El listado usa el eje aditivo; la desactivación sigue en nivel puro.
//
// `ADMIN_USUARIOS` concede `usuarios.VER`, y ninguna ruta lo exigía: la función
// se concedía y no abría nada.
//
// La DESACTIVACIÓN se queda en nivel 75 a propósito, y es la decisión que el
// comentario de arriba dejó pendiente: si dar de baja a un compañero es una
// función que se concede o un acto reservado a administración. Las dos
// respuestas son defendibles y no la decido yo. Mientras no haya respuesta,
// queda donde estaba.
const verListaUsuarios = requirePermOrLevel("usuarios", "VER", 75);

// ─── GOS-164 · El filtro de empresa de este router ──────────────────────────
//
// MISMA FORMA que en `routes/sst.js` y `routes/portOps.js`, y no una cuarta:
// `filtro(req, alias) -> { sql, params }`, derivado de `tenant.filterFor`.
// Escribir la condición a mano acá sería la copia número cuatro de lo que
// `services/tenantScope.js` existe para armar.
const filtro = (req, alias = "") => {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
};

// ─── GOS-164 · Y la guarda que va ANTES del filtro ──────────────────────────
//
// El `|| "1=1"` de arriba es la convención del sistema y está razonada en
// `tenantScope.filtroDeActor`: ante una llamada SIN actor no se devuelve vacío,
// porque eso convertiría un defecto de llamada en datos desaparecidos.
//
// Pero acá el actor EXISTE y está mal configurado —un usuario con
// `organization_id` nulo—, y para ese caso `scope()` contesta
// USUARIO_SIN_ORGANIZACION a propósito. Sin esta guarda, el `1=1` lo dejaba
// viendo el directorio completo de las tres empresas: lo medí.
//
// Los routers vecinos —`sst.js`, `portOps.js`— resuelven el alcance primero y
// contestan 403. Acá se hace igual, en vez de inventar un cuarto
// comportamiento para el mismo caso.
function alcance(req, res) {
  const a = tenant.scope(req.user);
  if (!a.ok) {
    res.status(403).json({ ok: false, error: a.error, detail: a.detail });
    return null;
  }
  return a;
}
router.use(authenticate);

router.get("/", verListaUsuarios, (req, res) => {
  // ─── GOS-164 · EL DIRECTORIO ES EL ORGANIGRAMA, Y SE ACOTA ───────────────
  //
  // Esta consulta no tenía filtro: cualquiera con la puerta del módulo veía el
  // nombre, el usuario, el cargo y el CORREO de toda la gente de las tres
  // empresas del grupo.
  //
  // No lo decido yo: este sistema ya tomó la decisión y la escribió. Cuando se
  // acotó `GET /authority/delegations` en GOS-84, el motivo quedó dicho —
  // devolver las delegaciones de todas las empresas era mostrar «el organigrama
  // de las otras empresas del grupo y quién está de turno en cada una»—. El
  // directorio es ese mismo organigrama, sin intermediarios.
  //
  // POR QUÉ NINGUNA DETECTORA LO VIO: `users` tiene la columna y NO está
  // registrada en `ORG_SCOPED`, así que la detectora estricta —que solo mira
  // las tablas del registro— nunca examinó la tabla de la que sale la empresa
  // de todos los demás. Registrarla pondría rojas 76 consultas directas de las
  // 143 que la tocan, la mayoría legítimas (buscar a UNA persona por su id), y
  // eso es un proyecto con su propia medición. Está en la cola, medido.
  if (!alcance(req, res)) return;
  const f = filtro(req);
  const rows = db.prepare(
    `SELECT id, username, role, name, email, active, created_at FROM users
      WHERE ${f.sql} ORDER BY role, username`).all(...f.params);
  res.json(rows);
});

// ─── GOS-349 · LA PREGUNTA QUE ESTE ARCHIVO DEJÓ ESCRITA, CONTESTADA ────────
//
// El comentario de arriba decía: «hace falta saber si desactivar a un compañero
// es una función que se concede —coordinador de área puede dar de baja a su
// gente— o un acto reservado a administración. Las dos respuestas son
// defendibles.»
//
// El dueño contestó: es una FUNCIÓN que se concede. Sus palabras: «créame un
// usuario de seguridad que tenga la facultad de agregar y eliminar usuarios,
// para asignar a una persona que solo active y desactive, sin quitarle poderes
// al superusuario; puede ser de recursos humanos o del área de seguridad».
//
// Así que la ruta pasa al eje aditivo Y CONSERVA EL PISO DE NIVEL 75. Las dos
// puertas conviven a propósito: traducir la guarda de nivel a una de función
// habría QUITADO el acceso a quien hoy desactiva por nivel, y eso es el error
// que GOS-53 tuvo el cuidado de no cometer al revés. Nadie pierde nada; se
// agrega un camino.
router.patch("/:id/active", requirePermOrLevel("admin-users", "ANULAR", 75), (req, res) => {
  const { active } = req.body;
  if (active === undefined) return res.status(400).json({ error: "active requerido" });

  // GOS-164 · Acotado también. Si el directorio se acota y la ACCIÓN sobre una
  // persona no, lo único que se logró es que haya que adivinar el id: medí que
  // una empresa desactivaba a alguien de otra y la respuesta era `{ok:true}`.
  //
  // 404 y no 403: el mismo mensaje que para un id que no existe, porque un
  // error distinto confirmaría que esa persona existe en otra empresa.
  if (!alcance(req, res)) return;
  const fT = filtro(req);
  const target = db.prepare(
    `SELECT id, username, name, department FROM users
      WHERE id = ? AND ${fT.sql}`).get(req.params.id, ...fT.params);
  if (!target) return res.status(404).json({ error: "Usuario no encontrado" });

  // ALCANCE COMPROBADO ARRIBA: `target.id` salió de la consulta acotada de
  // arriba. Se usa `target.id` y no `req.params.id` a propósito: el id crudo de
  // la petición no volvería a pasar por ninguna comprobación.
  db.prepare("UPDATE users SET active = ? WHERE id = ?").run(active ? 1 : 0, target.id);

  const action = active ? `user_activated:${target.username}` : `user_deactivated:${target.username}`;
  bitacora(req, { action: action, username: req.user.username, ip: req.ip });

  // ─── GOS-34 · Al coordinador del área le llega la alerta ──────────────────
  //
  // Le pregunté al dueño si desactivar a un compañero es una función que se
  // concede o un acto de administración. Respondió que reservado a
  // administración, y que al coordinador le llegue el aviso.
  //
  // Reservado es lo que ya estaba: este router exige nivel 75 y no se tocó. Lo
  // que faltaba era el aviso, y faltaba del todo: hasta ahora el jefe de un
  // área se enteraba de que a su gente le cortaron el acceso cuando la persona
  // llamaba a decir que no podía entrar.
  //
  // Los responsables salen de TEMIS —autoridad `JEFE_AREA` con alcance en el
  // departamento de la persona— en lugar de una columna «jefe» nueva: ese dato
  // ya está modelado y duplicarlo lo habría dejado desincronizado.
  //
  // Si el área no tiene jefe asignado, el aviso va a dirección en lugar de
  // perderse. Un aviso que cae en el vacío es peor que no tenerlo, porque
  // alguien cree que se envió.
  const aviso = (userId) => {
    // ALCANCE GLOBAL A PROPOSITO: el aviso va dirigido a una PERSONA, y el
    // destinatario sale de las autoridades de TEMIS —jefe del área, o dirección
    // si el área no tiene jefe—, no de la petición. No es una fila de negocio
    // de una empresa: es una notificación con dueño.
    db.prepare(`INSERT INTO authority_notices (user_id, notice_kind, title, body)
      VALUES (?,?,?,?)`).run(
      userId,
      active ? "USUARIO_ACTIVADO" : "USUARIO_DESACTIVADO",
      active ? `Se reactivó el acceso de ${target.name || target.username}`
             : `Se desactivó el acceso de ${target.name || target.username}`,
      `${req.user.name || req.user.username} ${active ? "reactivó" : "desactivó"} ` +
      `a ${target.name || target.username}` +
      (target.department ? ` (${target.department})` : "") +
      `. Si no corresponde, avise a administración.`);
  };

  try {
    const area = target.department || null;
    let responsables = area
      ? au.candidatesFor({ authorityCode: "JEFE_AREA", scope: area,
                           excludeUserId: req.user.id })
      : [];
    if (!responsables.length) {
      responsables = au.candidatesFor({ authorityCode: "DIRECCION", scope: "*",
                                        excludeUserId: req.user.id });
    }
    // Sin duplicados: alguien puede tener las dos autoridades y recibiría dos
    // avisos del mismo hecho.
    const vistos = new Set();
    for (const r of responsables) {
      if (vistos.has(r.user_id)) continue;
      vistos.add(r.user_id);
      aviso(r.user_id);
    }
  } catch (e) {
    // El aviso no puede impedir la desactivación: si alguien tiene que salir
    // del sistema hoy, sale, y el aviso se resuelve después. Pero no se calla:
    // un aviso que no se envió y nadie sabe es la mitad del defecto que esto
    // viene a cerrar.
    console.error(`[usuarios] no se pudo avisar la ${active ? "activación" : "desactivación"} ` +
                  `de ${target.username}: ${e.message}`);
  }

  res.json({ ok: true });
});

module.exports = router;
