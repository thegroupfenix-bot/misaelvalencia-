"use strict";
// GOS-53 · Una función que el super usuario concede tiene que abrir algo.
//
// EL DEFECTO (§3 del auditor divergente)
//
// Cuatro de las 63 funciones del sistema concedían permisos que NINGUNA ruta
// exigía. El super usuario las asignaba, la pantalla decía «concedida», y no
// abrían nada. Comprobado por el auditor con un usuario de nivel bajo y la
// función concedida por cargo:
//
//   userCan(media-center, VER)   = true
//   GET /media/  ->  HTTP 403 {"error":"Acceso al Media Center denegado"}
//
// El servicio concedía y la petición negaba. Es la misma clase que recorrió todo
// el proyecto —dos listas, cada una bien escrita, nada que las conecte— y acá la
// cara que da es la peor para quien administra: concede un permiso, le dice que
// quedó concedido, y el usuario sigue sin poder entrar. No hay forma de
// diagnosticarlo desde la pantalla.
//
// LA TRAMPA DE ESTE ARREGLO, QUE VALE MÁS QUE EL ARREGLO
//
// Las cuatro puertas que bloqueaban eran de ROL, no de nivel:
//
//   requireAdmin                   {SUPER_ADMIN, CORPORATE_ADMIN}
//   requireRole("DIRECTIVO")       ese rol y nadie más
//   requireMediaAccess             MEDIA_MANAGER **o** nivel >= 40
//
// Traducirlas a un nivel para poder usar `requirePermOrLevel` habría ampliado
// el acceso en silencio: el nivel de CORPORATE_ADMIN lo tienen otros roles que
// hoy no administran usuarios. Y en el Media Center es peor en las dos
// direcciones: MEDIA_MANAGER es nivel 35, por DEBAJO del 40 que la misma guarda
// admite, así que con nivel 40 el rol que existe para administrar el Media
// Center lo perdería, y con nivel 35 entrarían roles que hoy no entran.
//
// `canByEither` ya acepta una lista de roles como rama heredada —escrito y
// documentado en el servicio— así que se preserva EXACTAMENTE quién pasa hoy.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
process.env.DB_PATH = process.env.DB_PATH || ":memory:";
const db = require("../db/database");

const sinComentarios = (t) =>
  t.split("\n").filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

// Lo que las rutas y los middleware EXIGEN de verdad.
function permisosExigidos() {
  const exigidos = new Set();
  for (const carpeta of ["routes", "middleware", "services"]) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith(".js"))) {
      const t = sinComentarios(fs.readFileSync(path.join(dir, f), "utf8"));
      for (const re of [/requirePerm(?:OrLevel)?\(\s*"([^"]+)"\s*,\s*"([^"]+)"/g,
                        /userCan\([^,]+,\s*"([^"]+)"\s*,\s*"([^"]+)"/g,
                        /canByEither\([^,]+,\s*"([^"]+)"\s*,\s*"([^"]+)"/g]) {
        let m; while ((m = re.exec(t))) exigidos.add(`${m[1]}.${m[2]}`);
      }
      // La forma con la constante `M` del archivo, que es la más usada.
      const mm = t.match(/const M\s*=\s*"([^"]+)"/);
      if (mm) {
        let r; const re = /requirePerm(?:OrLevel)?\(\s*M\s*,\s*"([^"]+)"/g;
        while ((r = re.exec(t))) exigidos.add(`${mm[1]}.${r[1]}`);
      }
    }
  }
  return exigidos;
}

// ─── Funciones que a propósito no abren nada, con su motivo ─────────────────
//
// Cada entrada dice por qué, y la prueba exige que el motivo tenga sustancia.
// Una lista de excepciones sin motivo es una lista que crece sola.
const SIN_EFECTO_A_PROPOSITO = new Map([
  ["IMAGENES_CONSULTA",
   "GOS-141 · La mitad de VER ya quedó cerrada, y con la regla del dueño: la " +
   "galería la ve quien la carga y el superusuario (su respuesta 9). Antes el " +
   "código decía «todos pueden leer» y era literal. " +
   "Lo que SIGUE sin abrir nada es EXPORTAR: no existe exportación de la " +
   "biblioteca, así que ese verbo de la función no tiene endpoint. " +
   "Y mi advertencia de la cola de trabajo -«cerrarla rompe las pantallas que " +
   "muestran logos»- RESULTÓ FALSA al medirla: `GET /images` tiene un solo " +
   "consumidor, la pantalla de la propia galería. " +
   "PREGUNTA PARA EL DUEÑO, la que queda: o se retira EXPORTAR del catálogo, o " +
   "se construye la exportación que su nombre promete. Borrar un verbo que " +
   "usted ve en la pantalla de accesos no me toca decidirlo."],
]);

test("toda excepción de esta lista trae un motivo con sustancia", () => {
  for (const [code, motivo] of SIN_EFECTO_A_PROPOSITO) {
    assert.ok(motivo && motivo.length > 80,
      `la excepción de ${code} necesita un motivo que explique por qué esa ` +
      `función no abre nada y qué habría que hacer con ella`);
  }
});

test("el detector reconoce el caso que lo originó", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo dos de esos.
  const exigidos = permisosExigidos();

  // Los tres que se arreglaron: ahora alguna ruta los exige.
  for (const v of ["admin-users.VER", "admin-users.CREAR", "admin-users.EDITAR",
                   "usuarios.VER", "admin-images.EDITAR",
                   "media-center.VER", "media-center.EDITAR"]) {
    assert.ok(exigidos.has(v),
      `${v} tiene que ser exigido por alguna ruta: si deja de serlo, la función ` +
      `que lo concede vuelve a no abrir nada`);
  }

  // Y uno inventado no puede contarse como exigido.
  assert.ok(!exigidos.has("modulo-inventado.VER"));
  assert.ok(exigidos.size > 100, `solo ${exigidos.size} permisos exigidos: el ` +
    `barrido dejó de encontrar las guardas y pasaría sin medir`);
});

test("toda función concede algo que alguna ruta exige", () => {
  const exigidos = permisosExigidos();
  const fns = db.prepare("SELECT id, code, name FROM functions ORDER BY code").all();
  const q = db.prepare(`SELECT p.module_code || '.' || p.action AS v
     FROM function_permissions fp
     JOIN permissions p ON p.id = fp.permission_id
    WHERE fp.function_id = ?`);

  const sinEfecto = [];
  for (const fn of fns) {
    if (SIN_EFECTO_A_PROPOSITO.has(fn.code)) continue;
    const perms = q.all(fn.id).map(x => x.v);
    if (!perms.length) {
      sinEfecto.push(`${fn.code} — no concede NINGÚN permiso`);
      continue;
    }
    if (!perms.some(p => exigidos.has(p))) {
      sinEfecto.push(`${fn.code} — concede ${perms.join(", ")}, y ninguna ruta ` +
                     `exige ninguno`);
    }
  }

  assert.deepEqual(sinEfecto, [],
    "Estas funciones se le pueden conceder a alguien y no le abren nada. La " +
    "pantalla dice «concedida» y la petición sigue respondiendo 403, sin forma " +
    "de diagnosticarlo desde la aplicación.\n\n" +
    "Haga que alguna ruta exija lo que la función concede —`requirePermOrLevel` " +
    "acepta una LISTA DE ROLES como rama heredada, así que no hace falta " +
    "traducir una guarda de rol a un nivel y ampliar el acceso sin querer— o " +
    "agréguela a SIN_EFECTO_A_PROPOSITO con el motivo.\n\nFunciones:\n  " +
    sinEfecto.join("\n  "));
});

// ─── Y la otra mitad: que la migración no haya ampliado nada ────────────────

test("migrar a la unión de ejes no amplió quién pasa", () => {
  // La mitad que importa de este arreglo. `canByEither` usa
  // `grantedFunctionPermissions` y NO `userCan`, justamente para que el nivel no
  // entre por la segunda puerta: el servicio lo explica con el caso del centro
  // de precios, donde una línea escrita para no ampliar nada amplió nueve
  // endpoints.
  //
  // Acá se comprueba la forma del código: las guardas migradas tienen que
  // llevar la rama heredada ORIGINAL, no un nivel traducido.
  const admin = fs.readFileSync(path.join(RAIZ, "routes", "admin.js"), "utf8");
  assert.match(admin, /requirePermOrLevel\("admin-users",\s*"VER",\s*\[\.\.\.ADMINS\]\)/,
    "la rama heredada de admin.js tiene que seguir siendo la lista de roles " +
    "administradores, no un nivel: el nivel de CORPORATE_ADMIN lo tienen otros " +
    "roles que hoy no administran usuarios");

  const images = fs.readFileSync(path.join(RAIZ, "routes", "images.js"), "utf8");
  assert.match(images, /requirePermOrLevel\("admin-images",\s*"EDITAR",\s*\["DIRECTIVO"\]\)/,
    "requireRole(\"DIRECTIVO\") admite ESE rol y nadie más");

  const media = fs.readFileSync(path.join(RAIZ, "routes", "media.js"), "utf8");
  const codigo = sinComentarios(media);
  assert.match(codigo, /role === "MEDIA_MANAGER"\) return next\(\)/,
    "MEDIA_MANAGER es nivel 35, por debajo del 40 de su propia guarda: ningún " +
    "nivel lo cubre, así que el rol tiene que seguir comprobándose aparte");
  assert.match(codigo, /canByEither\(req\.user, "media-center", "VER", 40\)/,
    "y el nivel heredado tiene que seguir siendo 40, el real, para que la " +
    "medición del eje registre la regla verdadera");
});

test("las dos rutas destructivas de usuarios siguen exigiendo rol", () => {
  // Restablecer una contraseña y BORRAR un usuario no están en la descripción
  // de ADMIN_USUARIOS —«crear funcionarios y asignarles cargo»— así que
  // conceder la función NO las abre. Si la puerta del router fuera la única,
  // quien tenga solo `admin-users.VER` llegaría a las dos: es la escalada que
  // GOS-48 cerró en quince verbos.
  const admin = sinComentarios(
    fs.readFileSync(path.join(RAIZ, "routes", "admin.js"), "utf8"));

  for (const ruta of [
    /router\.post\("\/users\/:id\/reset-password",\s*requireAdmin/,
    /router\.delete\("\/users\/:id",\s*requireAdmin/,
  ]) {
    assert.match(admin, ruta,
      "esta ruta tiene que seguir exigiendo un rol administrador");
  }

  // Y las tres que sí corresponden a la función llevan su propio verbo, no la
  // puerta del router.
  assert.match(admin, /router\.post\("\/users",\s*crearUsuario/);
  assert.match(admin, /router\.patch\("\/users\/:id",\s*editarUsuario/);
});

test("desactivar a un compañero YA pasa por el eje: el dueño contestó", () => {
  // GOS-349 · ESTA PRUEBA ESTABA AL REVÉS Y SE DIO VUELTA, con el motivo dentro.
  //
  // Afirmaba que la desactivación «se queda en nivel puro hasta que el dueño
  // responda», apoyada en el comentario que `routes/users.js` llevaba escrito:
  // «hace falta saber si desactivar a un compañero es una función que se concede
  // o un acto reservado a administración».
  //
  // El dueño respondió: «o mejor créame un usuario de seguridad que tenga la
  // facultad de agregar y eliminar usuarios, para asignar a una persona que solo
  // active y desactive SIN QUITARLE PODERES AL SUPERUSUARIO». O sea: es una
  // función que se concede.
  //
  // Así que la prueba no se borró ni se aflojó: ahora exige lo CONTRARIO de lo
  // que exigía, y el piso de nivel se conserva dentro de la misma guarda para
  // que nadie que hoy puede desactivar pierda el acceso.
  const users = sinComentarios(
    fs.readFileSync(path.join(RAIZ, "routes", "users.js"), "utf8"));
  assert.match(users,
    /router\.patch\("\/:id\/active",\s*requirePermOrLevel\("admin-users",\s*"ANULAR",\s*75\)/,
    "la desactivación pasa por el eje aditivo CON el piso de 75 conservado: " +
    "migrar un verbo quitando el piso le corta el acceso a quien hoy lo tiene");
  assert.match(users, /router\.get\("\/",\s*verListaUsuarios/,
    "y el listado sigue usando la unión de ejes");
});
