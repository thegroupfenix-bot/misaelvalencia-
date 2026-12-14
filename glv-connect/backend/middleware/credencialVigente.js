"use strict";
// ─── GOS-104 · «NO PODRÁ CARGAR NADA HASTA QUE ACTUALICE CREDENCIAL» ────────
//
// > «Sí, debe bloquear el dictamen de ese veterinario. Enviar alertas antes de
// >  vencimiento, bloquear al veterinario el día de vencimiento, así no podrá
// >  cargar nada en sistema hasta que actualice credencial.»
//                                                   (respuesta 18 del dueño)
//
// La primera mitad —el dictamen— se bloquea donde se firma el dictamen. Esta es
// la segunda, que es más ancha: NADA. Y una regla así se implementa en un solo
// sitio o no se implementa: repartida por los cuarenta módulos, el que se
// olvide es por donde se cuela.
//
// ─── TRES EXENCIONES, Y LAS TRES SON PARTE DE LA REGLA ─────────────────────
//
// 1 · LEER NO ES CARGAR. El dueño dijo «no podrá CARGAR nada». Un veterinario
//     con la tarjeta vencida tiene que poder seguir viendo los lotes y los
//     dictámenes que ya firmó: dejarlo ciego no protege a nadie y le impide
//     saber qué tiene pendiente. Se bloquean los métodos que escriben.
//
// 2 · SU PROPIA CREDENCIAL. Es la exención que hace que la frase funcione:
//     «hasta que actualice credencial» exige que actualizar la credencial SEA
//     POSIBLE. Sin esta exención el bloqueo se cierra sobre sí mismo —no puede
//     cargar nada, y lo único que levanta el bloqueo es cargar algo— y la
//     persona queda en un callejón donde la única salida es que un
//     administrador le arregle la base.
//
//     Y es estrecha: solo el módulo de credenciales. No «todo lo que se parezca
//     a un perfil».
//
// 3 · SALIR Y CAMBIAR SU CLAVE. Bloquear el cierre de sesión o el cambio de
//     contraseña obligatorio dejaría a la persona sin poder ni salir del
//     sistema. Eso no es un control, es una trampa.
//
// ─── BLOQUEA LA VENCIDA, NO LA QUE FALTA ───────────────────────────────────
//
// El motivo largo está en `services/credentials.js`, junto a la comprobación.
// En corto: si bastara con no tener credencial, el primer día quedaría
// bloqueado todo el mundo —nadie tiene una registrada— y lo primero que alguien
// haría es desactivar el control.

const credenciales = require("../services/credentials");

// Los métodos que escriben. GET y HEAD leen; OPTIONS es la negociación del
// navegador y bloquearla rompe la pantalla sin bloquear nada.
const ESCRIBEN = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Las rutas exentas, por prefijo. Se comparan contra la ruta ORIGINAL de la
// petición y no contra la relativa del router: un prefijo relativo coincidiría
// en módulos distintos.
const EXENTAS = [
  // La salida de la propia trampa: su credencial.
  "/credentials",
  // Autenticación: salir, renovar sesión, cambiar la clave obligatoria.
  "/auth",
  "/api/auth",
  // ─── GOS-107 · El perfil, que era la segunda trampa ───────────────────────
  //
  // Lo encontró el auditor de uso real: un usuario con el perfil sin completar
  // y la credencial vencida queda ENCERRADO. La pantalla de primer ingreso se
  // monta sobre todo lo demás y en el primer ingreso NO TIENE BOTÓN DE CERRAR;
  // guardar el perfil llamaba a una ruta bloqueada, así que no podía guardar,
  // no podía cerrar y no podía llegar al menú para abrir sus credenciales. Lo
  // único que le quedaba era cerrar sesión.
  //
  // Completar el propio perfil no es «cargar» nada del negocio: es poder entrar
  // a trabajar. Va exenta por la misma razón que la credencial propia.
  "/profile",
];

function credencialVigente(req, res, next) {
  if (!ESCRIBEN.has(req.method)) return next();
  if (!req.user?.id) return next();

  const ruta = req.originalUrl || req.url || "";
  if (EXENTAS.some(p => ruta === p || ruta.startsWith(`${p}/`) || ruta.startsWith(`${p}?`))) {
    return next();
  }

  let b;
  try {
    b = credenciales.bloqueoPorVencimiento(req.user.id);
  } catch {
    // Si la comprobación falla —la tabla no existe todavía en una instalación
    // a medio migrar— NO se bloquea. Un control de acceso que se cierra al
    // fallar deja el sistema inutilizable por un error de esquema, y acá el
    // riesgo que se protege es que alguien firme con la tarjeta caducada, no
    // que el sistema siga funcionando.
    return next();
  }
  if (!b.bloqueado) return next();

  return res.status(403).json({
    ok: false, error: "CREDENCIAL_VENCIDA",
    credential_id: b.credencial?.id,
    valid_until: b.credencial?.valid_until,
    detail: b.detalle,
    // La salida, nombrada. Un bloqueo que no dice cómo se levanta se resuelve
    // llamando al administrador, y el administrador acaba desactivando el
    // control.
    como_se_levanta: "Registre la credencial actualizada en el módulo de " +
                     "credenciales, que sigue abierto. El bloqueo se levanta solo.",
  });
}

module.exports = { credencialVigente, ESCRIBEN, EXENTAS };
