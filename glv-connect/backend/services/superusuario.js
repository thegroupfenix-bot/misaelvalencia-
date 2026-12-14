"use strict";
// ─── GOS-110 · QUIÉN ES SUPERUSUARIO, EN UN SOLO SITIO ──────────────────────
//
// Esta función vivía dentro de `services/operationSpine.js`, sin exportar,
// porque allí era la única excepción al cierre de un expediente. Ahora hace
// falta también en el pesaje de un despacho —que es la misma regla aplicada a
// otro documento— y copiarla es el defecto que este repositorio ya pagó cinco
// veces: siete copias de la condición de vigencia, veintitrés del año del
// consecutivo, dos nombres para el mismo filtro de alcance.
//
// Y acá copiarla sería peor que de costumbre, porque es la llave que abre lo
// cerrado: dos copias significan que el día que se endurezca —exigir además
// que el superusuario esté verificado, o registrar cada uso— una de las dos se
// queda blanda y nadie lo nota.
//
// POR QUÉ SE LEE DE LA BASE Y NO DEL ROL QUE LLEGA EN EL ARGUMENTO
//
// El motivo está escrito desde GOS-56 y se conserva palabra por palabra,
// porque es lo que hace que esta excepción no sea un hueco: una llave que se
// abre pasando un texto la puede abrir cualquier llamador interno que escriba
// "SUPER_ADMIN", hoy o dentro de un año, sin pasar por ninguna autenticación.
//
// Leerla de la base cuesta una consulta y no se puede falsificar desde el
// código que llama.
//
// Se exige `active = 1`: un superusuario desactivado es alguien que ya no
// trabaja acá.
const db = require("../db/database");

function esSuperusuario(userId) {
  if (userId == null) return false;
  // ALCANCE GLOBAL A PROPOSITO: el id es el de LA PROPIA SESIÓN, así que la
  // frontera la da el token y no hay empresa que filtrar. Acotar acá exigiría
  // conocer la empresa de quien pregunta para poder leer a quien pregunta.
  const u = db.prepare("SELECT role FROM users WHERE id = ? AND active = 1").get(userId);
  return u?.role === "SUPER_ADMIN";
}

module.exports = { esSuperusuario };
