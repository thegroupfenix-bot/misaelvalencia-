"use strict";
// GOS-61 · El calendario de festivos de Colombia, por HTTP.
//
// El dueño lo pidió así: «Si, cárgalo completo para tener fechas claras.
// Resalta los festivos como alerta no de festivo». De ahí salen las dos cosas
// que esta ruta sirve:
//
//   - la lista de festivos de un año, para que la pantalla los resalte;
//   - si un día es hábil y cuándo vence un plazo de N días hábiles, para que
//     nadie tenga que contar a mano.
//
// QUIÉN PUEDE QUÉ
//
// Leer: cualquier usuario autenticado. Un festivo no es un dato reservado y
// todo el mundo necesita saber si el martes se trabaja. Poner un nivel acá
// solo conseguiría que quien no lo tiene cuente los días de memoria.
//
// Escribir una excepción: nivel 75 —dirección— o la función
// `CALENDARIO_FESTIVOS`. Agregar un festivo mueve TODOS los plazos legales que
// el sistema calcula hacia adelante, el del FURAT entre ellos. No es un dato
// de operación.
//
// POR QUÉ EL CALENDARIO NO ES POR EMPRESA
//
// Los festivos son de un país, no de una empresa del grupo. Una excepción
// cargada por GLV vale para todas, y eso es lo correcto: si el gobierno
// declara un día festivo, no lo es solo para una de las empresas. Por eso
// `cal_holiday_exceptions` tiene `country` y no `organization_id`.

const express = require("express");
const router  = express.Router();
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { guard, audit, bad } = require("./_helpers");
const cal = require("../services/calendario");
const fecha = require("../utils/fechaLocal");

router.use(authenticate);

// EL VERBO ES PROPIO Y NO `APROBAR`, Y ESO NO ES COSMÉTICA
//
// `management.APROBAR` guarda también la verificación de credenciales, que es
// nivel 65. Dos puertas con el mismo verbo y niveles distintos son una
// escalada: `canByEither` concede si la función trae el verbo y NO sabe cuál
// puerta se está cruzando, así que conceder la función para la de 65 abriría
// esta. Lo cazó `tests/un-verbo-una-puerta.test.js` en la misma tanda en que
// escribí las dos.
//
// El verbo se llama por el RECURSO que guarda, no por la acción: lo que está
// detrás de esta puerta es el calendario, y mover un festivo mueve todos los
// plazos legales que el sistema calcula.
const escribir = requirePermOrLevel("management", "EDITAR_CALENDARIO", 75);

// ─── Lectura ────────────────────────────────────────────────────────────────

// Los festivos de un año. Por omisión, el año de la operación —no el del reloj
// del servidor, que en Bogotá se adelanta cinco horas y el 31 de diciembre a
// las 19:00 devolvería el año siguiente—.
router.get("/festivos", guard((req, res) => {
  const anio = Number(req.query.anio) || Number(fecha.hoy().slice(0, 4));
  if (anio < 1984 || anio > 2200) {
    return bad(res, "ANIO_FUERA_DE_RANGO",
{ detail: `El calendario se calcula desde 1984 —cuando entró a regir la Ley 51 de ` +
      `1983— hasta 2200. Pidió ${anio}.` });
  }
  const festivos = cal.calendarioDe(anio);
  res.json({ ok: true, anio, festivos, total: festivos.length,
    // La regla, dicha, porque es lo que alguien va a querer comprobar cuando
    // un plazo no le cuadre.
    regla: "Ley 51 de 1983: doce festivos se trasladan al lunes siguiente. " +
           "Jueves y Viernes Santo se celebran el día que caen. " +
           "Las excepciones por decreto se cargan y se marcan como tal." });
}));

// ¿El día es hábil? Y, si se pide `mas`, cuándo vence un plazo de N días
// hábiles contados desde ahí.
router.get("/habil", guard((req, res) => {
  const dia = String(req.query.dia || fecha.hoy()).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) {
    return bad(res, "FECHA_INVALIDA",
{ detail: `«${dia}» no es una fecha AAAA-MM-DD.` });
  }
  const salida = { ok: true, dia, habil: cal.esHabil(dia) };
  if (req.query.mas !== undefined) {
    const n = Number(req.query.mas);
    if (!Number.isInteger(n) || n < 0 || n > 365) {
      return bad(res, "PLAZO_INVALIDO",
        { detail: "El plazo en días hábiles tiene que ser un entero entre 0 y 365." });
    }
    salida.mas_habiles = n;
    salida.vence_el = cal.sumarHabiles(dia, n);
  }
  res.json(salida);
}));

// Las excepciones cargadas, con su fuente. Separado de `/festivos` porque es
// lo que se administra, y lo que hay que poder revisar sin el ruido de los
// noventa días calculados.
router.get("/excepciones", guard((req, res) => {
  res.json({ ok: true, excepciones: db.prepare(
    `SELECT e.id, e.holiday_date, e.name, e.kind, e.source, e.created_at,
            u.username AS creado_por
       FROM cal_holiday_exceptions e
       LEFT JOIN users u ON u.id = e.created_by
      WHERE e.country = 'CO'
      ORDER BY e.holiday_date DESC`).all() });
}));

// ─── Escritura ──────────────────────────────────────────────────────────────

router.post("/excepciones", escribir, guard((req, res) => {
  const b = req.body || {};
  const dia = String(b.holiday_date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) {
    return bad(res, "FECHA_REQUERIDA",
 { detail: "La fecha va en formato AAAA-MM-DD." });
  }
  const kind = String(b.kind || "DECRETO").toUpperCase();
  if (!["DECRETO", "EXCLUIDO"].includes(kind)) {
    return bad(res, "TIPO_INVALIDO",
      { detail: "DECRETO agrega un festivo; EXCLUIDO quita uno que el cálculo puso." });
  }
  // La fuente es obligatoria y no tiene valor por omisión a propósito: un día
  // festivo sin fuente es un plazo legal movido por nadie sabe quién, y el que
  // tenga que defenderlo dentro de dos años no va a saber de dónde salió.
  const source = String(b.source || "").trim();
  if (source.length < 4) {
    return bad(res, "FUENTE_REQUERIDA",
      { detail: "Diga de dónde sale la excepción —«Decreto 1234 de 2026», por ejemplo—. " +
      "Mover un plazo legal sin poder citar la norma deja el plazo indefendible." });
  }
  const name = String(b.name || "").trim();
  if (!name) return bad(res, "NOMBRE_REQUERIDO",
 { detail: "Póngale nombre al día." });

  // Un EXCLUIDO que no quita nada es un error de quien lo carga, y conviene
  // decirlo: si no, queda una fila que parece hacer algo y no hace nada.
  if (kind === "EXCLUIDO" && !cal.festivos().has(dia)) {
    return bad(res, "NO_ERA_FESTIVO",
{ detail: `El ${dia} no es festivo en el calendario, así que excluirlo no cambia ` +
      `nada. Revise la fecha.` });
  }

  try {
    const info = db.prepare(`INSERT INTO cal_holiday_exceptions
      (holiday_date, name, kind, source, created_by)
      VALUES (?,?,?,?,?)`).run(dia, name, kind, source, req.user.id);
    // Sin esto la excepción quedaría guardada y el sistema seguiría calculando
    // con el conjunto viejo hasta que alguien reiniciara el servidor.
    cal.invalidar();
    audit(req, "CALENDARIO_EXCEPCION", "cal_holiday_exceptions",
      info.lastInsertRowid, { dia, kind, source });
    res.json({ ok: true, id: info.lastInsertRowid, holiday_date: dia, kind,
      aviso: "Los plazos en días hábiles que el sistema calcule desde ahora " +
             "usan esta excepción. Los ya calculados y guardados no cambian." });
  } catch (e) {
    if (/UNIQUE/.test(e.message)) {
      return bad(res, "YA_CARGADA",
{ detail: `Ya hay una excepción para el ${dia}. Bórrela antes de cargar otra.` });
    }
    throw e;
  }
}));

router.delete("/excepciones/:id", escribir, guard((req, res) => {
  const fila = db.prepare(
    `SELECT * FROM cal_holiday_exceptions WHERE id = ?`).get(req.params.id);
  if (!fila) {
    return res.status(404).json({ ok: false, error: "NO_EXISTE",
      detail: "Esa excepción no está." });
  }
  db.prepare(`DELETE FROM cal_holiday_exceptions WHERE id = ?`).run(req.params.id);
  cal.invalidar();
  audit(req, "CALENDARIO_EXCEPCION_BAJA", "cal_holiday_exceptions", fila.id,
    { dia: fila.holiday_date, kind: fila.kind });
  res.json({ ok: true, id: fila.id,
    aviso: `El ${fila.holiday_date} vuelve a lo que diga el cálculo.` });
}));

module.exports = router;
