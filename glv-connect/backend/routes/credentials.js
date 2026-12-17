"use strict";
// GOS-62 · Credenciales profesionales, por HTTP.
//
// QUIÉN PUEDE QUÉ, Y POR QUÉ ASÍ
//
// Ver y registrar LAS PROPIAS: cualquier usuario autenticado. Es su hoja de
// vida. Exigir nivel para que alguien registre su propia tarjeta profesional
// solo conseguiría que no se registre y que el número lo siga tecleando a mano
// quien firma el dictamen, que es el defecto que esto cierra.
//
// Registrar a nombre de OTRO: nivel 65 o la función. Es afirmar algo sobre un
// tercero.
//
// VERIFICAR: nivel 65 o la función, y nunca la propia. La verificación es lo
// que convierte una credencial declarada en una credencial utilizable para
// firmar un dictamen, así que es el acto que más pesa de este módulo.
//
// Dar de baja: igual que verificar, y con motivo obligatorio.

const express = require("express");
const router  = express.Router();
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel, canByEither } = require("../services/permissionAccess");
const { guard, audit, bad } = require("./_helpers");
const cred = require("../services/credentials");
const tenant = require("../services/tenantScope");

router.use(authenticate);

const atesta = requirePermOrLevel("management", "APROBAR", 65);

// ─── Catálogos ──────────────────────────────────────────────────────────────

router.get("/catalogs", guard((req, res) => {
  // GOS-459 · `?retirados=1` para la pantalla que administra el catálogo. Sin
  // ella, retirar un tipo lo saca de la única lista que hay y no queda forma de
  // reactivarlo: el botón de retirar sería irreversible por un descuido de la
  // lectura, no por una decisión. El desplegable de registro NO la manda, así
  // que ahí se siguen ofreciendo solo los vigentes, que es lo correcto.
  res.json({ ok: true, ...cred.catalogos({
    incluirRetirados: req.query.retirados === "1" }) });
}));

// ─── Lectura ────────────────────────────────────────────────────────────────

// Las propias. Sin nivel: es la hoja de vida de quien pregunta.
router.get("/mias", guard((req, res) => {
  res.json({ ok: true, credenciales: cred.dePersona(req.user.id, req.user) });
}));

// Las de otra persona. El servicio ya acota por organización.
router.get("/de/:userId", atesta, guard((req, res) => {
  res.json({ ok: true,
    credenciales: cred.dePersona(Number(req.params.userId), req.user) });
}));

// Lo que vence, para el mismo tablero de exámenes médicos y permisos.
router.get("/por-vencer", atesta, guard((req, res) => {
  const dias = Math.min(Math.max(Number(req.query.dias) || 60, 1), 365);
  res.json({ ok: true, dias, credenciales: cred.porVencer(dias, req.user) });
}));

// Si quien pregunta puede firmar en una disciplina, y si no, POR QUÉ no. Es lo
// que una pantalla necesita para no ofrecerle emitir un dictamen a quien va a
// salir con un aviso.
router.get("/puedo-firmar", guard((req, res) => {
  const r = cred.habilitanteDe(req.user.id, req.query.disciplina || null);
  res.json({ ok: true, puede: r.ok, motivo: r.motivo || null,
             detalle: r.detalle || null,
             credencial: r.ok ? r.credencial : null });
}));

// ─── Escritura ──────────────────────────────────────────────────────────────

router.post("/", guard((req, res) => {
  const b = req.body || {};
  // Registrar a nombre de otro exige la puerta alta; la propia no. Se resuelve
  // acá y no en el servicio porque es una decisión de acceso, y el servicio no
  // debe saber de niveles.
  // Registrar a nombre de otro exige la puerta alta; la propia no. Se comprueba
  // con `canByEither`, que devuelve la decisión, y NO invocando el middleware a
  // mano: un middleware llamado dentro de un handler deja la respuesta a medias
  // si cambia su forma, y acá hace falta la decisión, no el desvío.
  const ajena = b.user_id && Number(b.user_id) !== req.user.id;
  if (ajena) {
    const puerta = canByEither(req.user, "management", "APROBAR", 65);
    if (!puerta.ok) {
      return res.status(403).json({ ok: false, error: "PERMISO_INSUFICIENTE",
        detail: `Registrar una credencial a nombre de otra persona es afirmar ` +
                `algo sobre ella. Requiere management.APROBAR o ${puerta.regla}. ` +
                `Su propia credencial sí la puede registrar usted.` });
    }
  }
  const r = cred.registrar(b, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail });
  audit(req, "CREDENCIAL_REGISTRO", "prof_credentials", r.id,
    { kind: b.kind, de: r.de });
  res.json(r);
}));

router.post("/:id/verificar", atesta, guard((req, res) => {
  const r = cred.verificar(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail });
  audit(req, "CREDENCIAL_VERIFICADA", "prof_credentials", Number(req.params.id),
    { note: (req.body || {}).note });
  res.json({ ...r,
    aviso: "Desde ahora esta credencial habilita a firmar. Usted respondió " +
           "por ella: queda registrado quién verificó y contra qué." });
}));

router.post("/:id/baja", atesta, guard((req, res) => {
  const r = cred.darDeBaja(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail });
  audit(req, "CREDENCIAL_BAJA", "prof_credentials", Number(req.params.id),
    { reason: (req.body || {}).reason });
  res.json(r);
}));

// Agregar un tipo o una disciplina que no estaba en el menú. El dueño lo pidió
// así: «agregar otro si este no aparece en el menú, que se pueda agregar, así
// el sistema va tomando esos nuevos datos para una actualización».
//
// No pide nivel alto a propósito: si pidiera, la persona se quedaría sin
// registrar su certificado esperando que alguien le abra la categoría. Entra
// marcado como PROPUESTO, que es lo que evita que un dato suelto se vuelva
// categoría oficial.
router.post("/catalogs/:cual", guard((req, res) => {
  const cual = req.params.cual === "kind" ? "kind"
             : req.params.cual === "discipline" ? "discipline" : null;
  if (!cual) {
    return bad(res, "CATALOGO_DESCONOCIDO",
      { detail: "Solo «kind» (tipo de credencial) o «discipline» (disciplina)." });
  }
  const r = cred.proponer(cual, req.body || {}, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, code: r.code });
  audit(req, "CREDENCIAL_CATALOGO_PROPUESTO", `prof_${cual}`, null,
    { code: r.code, label: (req.body || {}).label });
  res.json(r);
}));

// Aprobar o retirar un tipo propuesto. Sin esto, lo propuesto se quedaría
// propuesto para siempre y la marca dejaría de significar algo.
router.post("/catalogs/:cual/:code/estado", atesta, guard((req, res) => {
  const tabla = req.params.cual === "kind" ? "prof_credential_kinds"
              : req.params.cual === "discipline" ? "prof_disciplines" : null;
  if (!tabla) {
    return bad(res, "CATALOGO_DESCONOCIDO",
      { detail: "Solo «kind» o «discipline»." });
  }
  const estado = String((req.body || {}).status || "").toUpperCase();
  if (!["ACTIVO", "RETIRADO"].includes(estado)) {
    return bad(res, "ESTADO_INVALIDO",
      { detail: "ACTIVO lo vuelve oficial; RETIRADO lo saca del menú. Lo que " +
                "ya esté registrado con él no se borra." });
  }
  // ALCANCE GLOBAL A PROPOSITO: `prof_credential_kinds` y `prof_disciplines`
  // son catálogos del GRUPO y no tienen columna de empresa —lo comprobé con
  // `PRAGMA table_info`—. Las clases de tarjeta profesional y las disciplinas
  // son las mismas para las tres empresas: una tarjeta profesional no cambia de
  // tipo según quién contrate.
  const r = db.prepare(`UPDATE ${tabla} SET status = ? WHERE code = ?`)
    .run(estado, req.params.code);
  if (!r.changes) {
    return res.status(404).json({ ok: false, error: "NO_EXISTE",
      detail: `«${req.params.code}» no está en la lista.` });
  }
  audit(req, "CREDENCIAL_CATALOGO_ESTADO", tabla, null,
    { code: req.params.code, status: estado });
  res.json({ ok: true, code: req.params.code, status: estado });
}));

module.exports = router;
