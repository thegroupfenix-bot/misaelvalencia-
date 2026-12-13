"use strict";
// GOS-340 · Un permiso tiene que abrir LO QUE NOMBRA, no «algo».
//
// DE DÓNDE SALIÓ
//
// `funciones-que-abren-algo.test.js` (GOS-53) defiende que toda función
// concedible abra algo, y su afirmación es literalmente ésa:
//
//     if (!perms.some(p => exigidos.has(p)))
//
// «ALGUNO de los permisos que concede lo exige alguna ruta.» Esa prueba estaba
// verde mientras el defecto de GOS-339 estaba vivo, y por una razón exacta:
// `COMERCIAL_REGISTRO` concede `sco.CREAR` y `fco.CREAR`, y como `sco.CREAR` sí
// lo exigía una ruta, la función «abría algo». Que `fco.CREAR` no abriera NADA
// quedaba tapado por su hermano.
//
// Esta prueba es la misma idea un nivel más estricta: cada permiso concedido,
// por separado, tiene que ser exigido por alguna ruta CON SU PROPIO NOMBRE.
//
// LO QUE MIDE HOY: 63 permisos inertes, repartidos así
//
//   EXPORTAR 25 · EDITAR 15 · VER 12 · ANULAR 10 · APROBAR 8 · CREAR 4
//
// No son 63 defectos independientes: son cuatro situaciones distintas, y
// mezclarlas haría que la lista no se pudiera reducir.
//
//   1 · EXPORTAR (25). Ya es una pregunta abierta registrada en
//       `funciones-que-abren-algo`: solo tres rutas exportan de verdad —la
//       bitácora de auditoría, el extracto contable y las entregas del informe
//       al cliente— y las tres SÍ exigen `EXPORTAR`. En los demás módulos el
//       verbo está en el catálogo y no hay exportación que abrir. La salida es
//       del dueño: o se retira del catálogo, o se construye lo que promete.
//
//   2 · VER (12). Más grave de lo que parece y conviene decirlo claro: en esos
//       módulos LEER NO PASA POR EL EJE ADITIVO. Comprobado: `GET /tasks` solo
//       exige estar autenticado, así que `tasks.VER` no abre nada y quitarlo
//       tampoco cierra nada. Lo mismo con la lectura de documentos
//       comerciales, que se gobierna por NIVEL de cargo y por empresa.
//       **No lo cambio por mi cuenta.** Ponerle la guardia a una lectura que
//       hoy está abierta RESTRINGE el acceso de gente que hoy trabaja, y es el
//       espejo del error que GOS-53 tuvo el cuidado de no cometer al revés
//       —traducir una guarda de rol a un nivel y ampliar sin querer—.
//
//   3 · EDITAR, ANULAR, APROBAR (33). Verbos del catálogo sin la ruta que les
//       corresponde: no hay endpoint para editar un costeo de agro, ni para
//       anular una tarifa. Cada uno es una función por construir, no un defecto
//       por reparar, y construirla es decisión del dueño sobre el producto.
//
//   4 · CREAR (4). Los más sospechosos de ser defectos de verdad, porque crear
//       sí tiene ruta en casi todos los módulos. Quedan anotados para mirarlos
//       uno por uno.
//
// POR QUÉ LA LISTA VA EXACTA Y NO SOLO EL NÚMERO
//
// Un tope numérico deja pasar el INTERCAMBIO: se cierra uno y se abre otro, y
// el contador no se mueve. El repositorio ya aprendió eso en el trinquete de
// endpoints sin pantalla —«no crece ni se intercambia»—. Así que la prueba
// compara el conjunto completo: si se cierra uno hay que quitarlo de acá, y si
// aparece uno nuevo la prueba lo nombra.
//
// EL LÍMITE DE ESTA PRUEBA, dicho y no escondido
//
// Lee el TEXTO de las rutas, así que un permiso exigido con el nombre del
// módulo en una VARIABLE le resulta invisible. Me pasó en este mismo frente:
// la guardia por tipo de documento de GOS-339 llamaba
// `requirePermOrLevel(modulo, action, legacy)` con el módulo calculado en la
// petición, y los nueve permisos de SCO, FCO y SPA desaparecían del barrido.
// Se arregló fabricando UNA guardia por tipo con el nombre literal, misma
// conducta y visible para quien lea el archivo. Si aparece otra guardia
// dinámica, hay que hacer lo mismo: un código que se deja auditar vale más que
// uno que solo funciona.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";

const RAIZ = path.join(__dirname, "..");
const { sinComentarios } = require("./helpers/fuente");
const db = require("../db/database");

// El mismo recolector que `funciones-que-abren-algo`, a propósito: si los dos
// midieran distinto, una prueba contradiría a la otra y no se sabría cuál
// creer.
function permisosExigidos() {
  const ex = new Set();
  for (const carpeta of ["routes", "middleware", "services"]) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith(".js"))) {
      const t = sinComentarios(fs.readFileSync(path.join(dir, f), "utf8"));
      for (const re of [/requirePerm(?:OrLevel)?\(\s*"([^"]+)"\s*,\s*"([^"]+)"/g,
                        /userCan\([^,]+,\s*"([^"]+)"\s*,\s*"([^"]+)"/g,
                        /canByEither\([^,]+,\s*"([^"]+)"\s*,\s*"([^"]+)"/g]) {
        let m; while ((m = re.exec(t))) ex.add(`${m[1]}.${m[2]}`);
      }
      const mm = t.match(/const M\s*=\s*"([^"]+)"/);
      if (mm) {
        let r; const re = /requirePerm(?:OrLevel)?\(\s*M\s*,\s*"([^"]+)"/g;
        while ((r = re.exec(t))) ex.add(`${mm[1]}.${r[1]}`);
      }
    }
  }
  return ex;
}

function inertes() {
  const exigidos = permisosExigidos();
  const filas = db.prepare(`SELECT DISTINCT p.module_code || '.' || p.action AS v
     FROM function_permissions fp
     JOIN permissions p ON p.id = fp.permission_id`).all().map(r => r.v);
  return filas.filter(v => !exigidos.has(v)).sort();
}

// La deuda de hoy, exacta. Se quita de acá cuando se cierra.
const INERTES = [
  "accounting.ANULAR", "accounting.EDITAR", "accounting.EXPORTAR",
  "admin-access.APROBAR", "admin-access.CREAR", "admin-access.VER",
  "admin-images.CREAR", "admin-images.EXPORTAR", "admin-images.VER",
  "admin-security.APROBAR", "admin-security.EDITAR",
  "admin-security.EXPORTAR", "admin-security.VER", "agro.ANULAR",
  "agro.APROBAR", "agro.EDITAR", "agro.EXPORTAR", "authority.EXPORTAR",
  "cash-documents.EDITAR", "control-tower.ANULAR",
  "control-tower.EXPORTAR", "customs.EXPORTAR", "dashboard.VER",
  "doc-support.EXPORTAR", "einvoicing.ANULAR", "fco.EDITAR", "fco.VER",
  "finance.EDITAR", "finance.EXPORTAR", "gos-leads.APROBAR",
  "gos-leads.CREAR", "gos-leads.EDITAR", "gos-leads.VER",
  "livestock.EDITAR", "livestock.EXPORTAR", "management.ANULAR",
  "management.EXPORTAR", "meat-export.ANULAR", "meat-export.EDITAR",
  "meat-export.EXPORTAR", "media-center.ANULAR", "media-center.CREAR",
  "media-center.EXPORTAR", "operations-logistics.APROBAR",
  "operations-spine.ANULAR", "operations-spine.EXPORTAR",
  "operations.APROBAR", "operations.VER", "payroll.EXPORTAR",
  "port-ops.EXPORTAR", "procurement.ANULAR", "purchase-support.EDITAR",
  "purchase-support.EXPORTAR", "quote-leads.APROBAR", "sco.EDITAR",
  "sco.VER", "sst.EXPORTAR", "tariffs.ANULAR", "tariffs.EDITAR",
  "tariffs.EXPORTAR", "tasks.APROBAR", "tasks.VER",
  "withholdings.EXPORTAR",
];

test("hay permisos que medir, o esta prueba no mide nada", () => {
  const exigidos = permisosExigidos();
  assert.ok(exigidos.size >= 60,
    `el recolector encontró ${exigidos.size} permisos exigidos. Con tan pocos, ` +
    `la lista de inertes saldría enorme por un fallo del barrido y no por el ` +
    `estado del sistema — que es como un detector se vuelve un sello de goma`);
});

test("la lista de permisos inertes no crece ni se intercambia", () => {
  const hoy = inertes();
  const esperada = [...INERTES].sort();

  const nuevos = hoy.filter(v => !esperada.includes(v));
  const cerrados = esperada.filter(v => !hoy.includes(v));

  assert.deepEqual(nuevos, [],
    "Estos permisos se conceden y NINGUNA ruta los exige con su nombre. La " +
    "pantalla de accesos dice «concedido» y no abre nada, que es la peor cara " +
    "para quien administra: concede, le dicen que quedó, y la persona sigue " +
    "sin poder.\n\nHaga que alguna ruta exija el permiso con SU nombre, o " +
    "agréguelo a INERTES con el motivo en el encabezado.\n\nNuevos:\n  " +
    nuevos.join("\n  "));

  assert.deepEqual(cerrados, [],
    "Estos permisos YA los exige alguna ruta y siguen anotados como inertes. " +
    "Quítelos de INERTES: una lista de deuda que no encoge cuando el trabajo " +
    "avanza deja de medir el trabajo.\n\nCerrados:\n  " + cerrados.join("\n  "));
});

test("el detector reconoce el caso que lo originó", () => {
  // GOS-339 · `fco.CREAR` era inerte y `sco.CREAR` no. La prueba hermana —que
  // pregunta si la función abre ALGO— no podía distinguirlos porque la misma
  // función concede los dos. Ésta sí: comprueba que hoy los dos estén exigidos,
  // y si alguien vuelve a poner una sola cerradura para los tres tipos, el
  // ausente aparecerá en `nuevos`.
  const exigidos = permisosExigidos();
  for (const p of ["sco.CREAR", "fco.CREAR", "spa.CREAR",
                   "sco.APROBAR", "fco.APROBAR", "spa.APROBAR",
                   "sco.ANULAR", "fco.ANULAR", "spa.ANULAR"]) {
    assert.ok(exigidos.has(p),
      `${p} dejó de estar exigido por su nombre. Eso es el defecto de GOS-339 ` +
      `otra vez: una sola cerradura para los tres tipos de documento comercial, ` +
      `así que la llave de uno no abre lo suyo y la de otro abre los tres.`);
  }
});

test("los tres que SÍ exportan de verdad exigen EXPORTAR", () => {
  // El contrapeso de la nota 1 del encabezado: decir que «EXPORTAR no abre
  // nada» sería falso. Donde la exportación existe, la guardia está.
  const exigidos = permisosExigidos();
  // El extracto contable NO tiene módulo propio: se guarda con
  // `einvoicing.EXPORTAR`, porque sus dos archivos son el libro de ventas y el
  // de compras de la facturación. El nombre lo leí del archivo y no lo supuse:
  // mi primer intento escribió «accounting-extract», que no existe, y la prueba
  // falló nombrándolo — que es para lo que sirve afirmar la cadena exacta.
  for (const p of ["audit.EXPORTAR", "einvoicing.EXPORTAR",
                   "client-reports.EXPORTAR"]) {
    assert.ok(exigidos.has(p),
      `${p} dejó de exigirse. La bitácora de auditoría, el extracto contable y ` +
      `las entregas del informe al cliente son las TRES exportaciones reales ` +
      `del sistema: si una deja de pedir EXPORTAR, cualquiera con VER se lleva ` +
      `los datos en un archivo.`);
  }
});
