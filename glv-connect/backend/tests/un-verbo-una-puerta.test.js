"use strict";
// GOS-48 · Un verbo, una puerta. Ningún verbo guarda dos niveles distintos.
//
// EL DEFECTO QUE CIERRA (GRAVE 3 del auditor de seguridad)
//
// `requirePermOrLevel(modulo, ACCION, nivel)` une dos ejes: pasa quien tenga el
// nivel O quien tenga la función que concede `modulo.ACCION`. El eje de función
// se mira con `canByEither`, que concede si el verbo está concedido —y NO sabe
// cuál de las puertas se está cruzando, porque el verbo no lo dice.
//
// Así que mientras dos puertas de niveles distintos compartieran el verbo,
// conceder la función para la baja abría la alta. Quince verbos estaban así, en
// veinticuatro puertas. Lo que abrían de verdad:
//
//   CONSULTA_GENERAL    -> el expediente KYC completo, con documentos de identidad
//   COMERCIAL_REGISTRO  -> la matriz de precios, que fija el precio mínimo de
//                          toda cotización del sistema
//   COMPRAS_SOLICITUD   -> emitir una orden de compra. Quien pide no ordena:
//                          este sistema tiene un motor de segregación entero
//                          para eso, y el verbo compartido lo saltaba
//   OPERACION_REGISTRO  -> los financieros de una fijación de fletamento, y la
//                          configuración de proveedores de IA
//   FINANZAS_REGISTRO   -> crear entes jurídicos
//
// POR QUÉ UN DETECTOR Y NO SOLO EL ARREGLO
//
// Esto no se puede ver leyendo un archivo: las puertas que comparten verbo
// están en archivos distintos. `quote-leads.VER` lo usaban `quotation.js` y
// `quotes.js`, y `clients.VER` lo usaban `clients.js` y `suppliers.js`. Hace
// falta mirar el sistema entero a la vez, que es justo lo que una revisión
// humana de un cambio de una línea no hace.
//
// La próxima puerta que alguien agregue reusando un verbo a otro nivel la
// nombra esta prueba, con archivo y línea.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
process.env.DB_PATH = process.env.DB_PATH || ":memory:";

// Lee todas las puertas del eje aditivo del sistema.
//
// Descarta los comentarios antes de buscar, y no es un detalle: la primera
// versión de este barrido contó mi propio comentario de `routes/clients.js`
// —que CITA el patrón para explicar el defecto— como si fuera una puerta, y me
// hizo creer que `clients.VER` tenía dos cuando tiene una. Es la tercera vez
// que caigo en esa trampa en este proyecto.
function puertasDelSistema() {
  const puertas = [];
  for (const f of fs.readdirSync(path.join(RAIZ, "routes")).filter(x => x.endsWith(".js"))) {
    const lineas = fs.readFileSync(path.join(RAIZ, "routes", f), "utf8").split("\n");
    lineas.forEach((l, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(l)) return;
      // GOS-53 · Se leen las dos formas de rama heredada: un NIVEL y una LISTA
      // DE ROLES.
      //
      // La primera versión de este barrido solo reconocía el nivel
      // —`,\s*(\d+)`— y eso dejaba un hueco que descubrí al crear puertas con
      // lista de roles en `admin.js` y `images.js`: dos puertas podían
      // compartir un verbo, una por rol y otra por nivel, y el detector no veía
      // nada. La escalada sería la misma.
      //
      // Es la cuarta vez en este proyecto que un detector mío tiene un punto
      // ciego en la forma del código que no estaba cuando lo escribí. Por eso
      // la regla de abajo compara la rama heredada COMPLETA, como texto, y no
      // solo el número.
      const m = l.match(
        /requirePermOrLevel\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*(\d+|\[[^\]]*\])/);
      if (!m) return;
      const esNivel = /^\d+$/.test(m[3]);
      // GOS-69 · EL RECURSO, QUE ES LO QUE DISTINGUE DOS PUERTAS DEL MISMO VERBO
      //
      // `permissions.resource` existía con '*' en todas las filas y nadie la
      // leía, así que `clients.CREAR` era UN permiso y dos puertas con niveles
      // distintos sobre él eran, con razón, una escalada.
      //
      // Ahora el resolvedor usa el recurso: `clients.CREAR` sobre `catalogo` y
      // `clients.CREAR` sobre `vinculo` son permisos DISTINTOS, con claves
      // distintas, y conceder uno no concede el otro. Dos puertas así no son
      // una escalada: son la razón por la que la columna existe.
      //
      // Lo que sigue siendo escalada —y es lo que este detector tiene que
      // seguir cazando— es el mismo verbo y el MISMO recurso con ramas
      // heredadas distintas. Incluido el caso de los dos sin recurso, que es
      // el que cerró GOS-48.
      //
      // El recurso puede estar en la misma línea o en la siguiente: la llamada
      // se parte cuando es larga. Se mira un poco hacia adelante.
      const colaDeLaLlamada = l + " " + (lineas[i + 1] || "");
      const mr = colaDeLaLlamada.match(/resource\s*:\s*"([^"]+)"/);
      puertas.push({
        archivo: `routes/${f}`, linea: i + 1,
        modulo: m[1], accion: m[2],
        recurso: mr ? mr[1] : null,
        nivel: esNivel ? Number(m[3]) : null,
        // La rama heredada tal como está escrita. Dos puertas con la misma
        // rama son la misma capacidad montada dos veces, que es legítimo; dos
        // puertas con ramas DISTINTAS sobre el mismo verbo son una escalada.
        heredado: esNivel ? `nivel:${m[3]}` : `roles:${m[3].replace(/\s+/g, "")}`,
        nombre: (l.match(/const\s+(\w+)\s*=/) || [, "(en línea)"])[1],
      });
    });
  }
  return puertas;
}

function verbosCompartidos(puertas) {
  const porVerbo = new Map();
  for (const p of puertas) {
    // La clave de agrupación lleva el recurso: es la misma forma que la clave
    // del permiso en `services/permissionAccess.js`. Si no lo llevara, este
    // detector volvería a juntar dos permisos distintos en una sola fila.
    const k = `${p.modulo}.${p.accion}` +
              (p.recurso && p.recurso !== "*" ? ` sobre ${p.recurso}` : "");
    if (!porVerbo.has(k)) porVerbo.set(k, []);
    porVerbo.get(k).push(p);
  }
  const malos = [];
  for (const [verbo, lista] of [...porVerbo].sort()) {
    // Se comparan las ramas heredadas COMPLETAS y no solo los niveles: una
    // puerta por rol y otra por nivel sobre el mismo verbo es la misma
    // escalada, y el detector no la veía hasta GOS-53.
    const ramas = [...new Set(lista.map(p => p.heredado))].sort();
    if (ramas.length < 2) continue;
    malos.push(`${verbo}  ramas distintas: ${ramas.join(" | ")}\n      ` +
      lista.map(p => `${p.heredado}  ${p.archivo}:${p.linea}  ${p.nombre}`)
        .sort().join("\n      "));
  }
  return malos;
}

test("el detector encuentra un verbo compartido cuando lo hay", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo dos de esos: una prueba que hacía grep de una palabra y
  // pasaba con el defecto presente, y otra que buscaba `INSERT INTO <tabla>` en
  // código que arma el nombre por interpolación.
  //
  // Así que primero se le dan puertas inventadas con la forma exacta del
  // defecto, y tiene que cazarlas.
  const defectoReal = [
    { archivo: "routes/x.js", linea: 1, modulo: "visual-evidence", accion: "VER",
      heredado: "nivel:40", nombre: "verVe" },
    { archivo: "routes/x.js", linea: 2, modulo: "visual-evidence", accion: "VER",
      heredado: "nivel:80", nombre: "verIA" },
  ];
  assert.equal(verbosCompartidos(defectoReal).length, 1,
    "tiene que cazar dos puertas con el mismo verbo a niveles distintos");

  // GOS-53 · El hueco que descubrí al crear puertas con lista de roles: una
  // puerta por ROL y otra por NIVEL sobre el mismo verbo es la misma escalada,
  // y el detector no la veía porque solo leía niveles.
  const rolContraNivel = [
    { archivo: "routes/a.js", linea: 1, modulo: "admin-users", accion: "VER",
      heredado: "roles:[...ADMINS]", nombre: "verUsuarios" },
    { archivo: "routes/b.js", linea: 1, modulo: "admin-users", accion: "VER",
      heredado: "nivel:40", nombre: "otraPuerta" },
  ];
  assert.equal(verbosCompartidos(rolContraNivel).length, 1,
    "una puerta por rol y otra por nivel sobre el mismo verbo es escalada igual");

  // GOS-69 · LA EXCEPCIÓN QUE APRENDIÓ, Y LO QUE NO PUEDE DEJAR DE CAZAR
  //
  // Un detector que aprende una excepción puede quedarse ciego a lo que venía a
  // cazar. Así que se comprueban las dos mitades.
  //
  // Mitad uno: el mismo verbo con RECURSOS DISTINTOS no es escalada. Son
  // permisos distintos —`clients.CREAR.catalogo` y `clients.CREAR.vinculo`— y
  // conceder uno no concede el otro. Es la razón por la que la columna existe.
  const recursosDistintos = [
    { archivo: "routes/clients.js", linea: 1, modulo: "clients", accion: "CREAR",
      recurso: "catalogo", heredado: "nivel:90", nombre: "crearCatalogo" },
    { archivo: "routes/clients.js", linea: 2, modulo: "clients", accion: "CREAR",
      recurso: "vinculo", heredado: "nivel:75", nombre: "crearVinculo" },
  ];
  assert.deepEqual(verbosCompartidos(recursosDistintos), [],
    "dos puertas del mismo verbo sobre recursos distintos son permisos " +
    "distintos: acusarlas haría imposible usar la columna `resource`");

  // Mitad dos, que es la que importa: el mismo verbo y el MISMO recurso con
  // niveles distintos SIGUE siendo escalada. Si esto no se cazara, la excepción
  // de arriba habría abierto un hueco del tamaño del defecto original.
  const mismoRecurso = [
    { archivo: "routes/clients.js", linea: 1, modulo: "clients", accion: "CREAR",
      recurso: "catalogo", heredado: "nivel:90", nombre: "crearCatalogo" },
    { archivo: "routes/otro.js", linea: 1, modulo: "clients", accion: "CREAR",
      recurso: "catalogo", heredado: "nivel:40", nombre: "crearCatalogoFacil" },
  ];
  assert.equal(verbosCompartidos(mismoRecurso).length, 1,
    "el mismo verbo sobre el MISMO recurso a niveles distintos sigue siendo " +
    "una escalada: conceder el permiso para la puerta baja abre la alta");

  // Y el caso de los dos SIN recurso, que es el defecto que cerró GOS-48 y que
  // no puede dejar de verse por haber agregado la columna.
  const ambosSinRecurso = [
    { archivo: "routes/a.js", linea: 1, modulo: "management", accion: "APROBAR",
      recurso: null, heredado: "nivel:65", nombre: "atesta" },
    { archivo: "routes/b.js", linea: 1, modulo: "management", accion: "APROBAR",
      recurso: null, heredado: "nivel:75", nombre: "escribir" },
  ];
  assert.equal(verbosCompartidos(ambosSinRecurso).length, 1,
    "dos puertas sin recurso con niveles distintos es el defecto original");

  // Y no puede acusar al caso legítimo: el MISMO verbo con la MISMA rama
  // heredada en dos archivos es correcto —es la misma capacidad, montada dos
  // veces—.
  const legitimo = [
    { archivo: "routes/a.js", linea: 1, modulo: "clients", accion: "VER",
      heredado: "nivel:65", nombre: "verCli" },
    { archivo: "routes/b.js", linea: 1, modulo: "clients", accion: "VER",
      heredado: "nivel:65", nombre: "verProv" },
  ];
  assert.deepEqual(verbosCompartidos(legitimo), [],
    "el mismo verbo con la misma rama no es escalada: es la misma capacidad");

  // Lo mismo con dos puertas que comparten la misma lista de roles.
  const mismosRoles = [
    { archivo: "routes/a.js", linea: 1, modulo: "admin-users", accion: "CREAR",
      heredado: "roles:[...ADMINS]", nombre: "crearA" },
    { archivo: "routes/b.js", linea: 1, modulo: "admin-users", accion: "CREAR",
      heredado: "roles:[...ADMINS]", nombre: "crearB" },
  ];
  assert.deepEqual(verbosCompartidos(mismosRoles), []);
});

test("ningún verbo guarda dos puertas de niveles distintos", () => {
  const malos = verbosCompartidos(puertasDelSistema());

  assert.deepEqual(malos, [],
    "Dos puertas con el mismo verbo y niveles distintos son una escalada: " +
    "`canByEither` concede si la función trae el verbo y NO sabe cuál puerta " +
    "se está cruzando, así que conceder la función para la puerta baja abre " +
    "la alta.\n\n" +
    "Déle a la puerta alta su propio verbo, nombrado por el RECURSO que " +
    "guarda (VER_TARIFA, VER_INVENTARIO, VER_FINANCIERO), agréguelo a " +
    "VERBOS_DE_PUERTA_ALTA en db/database.js con su descripción, y concédalo " +
    "solo a la función cuya descripción cubra ese recurso.\n\n" +
    "La puerta más baja conserva el verbo simple, para que ninguna concesión " +
    "existente pierda nada.\n\nVerbos compartidos:\n    " + malos.join("\n    "));
});

test("todo verbo que una puerta exige existe en la tabla de permisos", () => {
  // La otra mitad: un verbo que las rutas exigen y la tabla no tiene degenera
  // la unión de ejes a solo-nivel SIN AVISAR, porque ninguna función puede
  // concederlo. Es el defecto que GOS-24 cerró con `price-center.ANULAR` y
  // `cargo-intelligence.APROBAR`, y los verbos nuevos pueden reintroducirlo si
  // alguien renombra una puerta y olvida sembrar el permiso.
  const db = require("../db/database");
  const existentes = new Set(
    db.prepare("SELECT module_code || '.' || action AS v FROM permissions").all()
      .map(r => r.v));

  const fantasmas = [];
  for (const p of puertasDelSistema()) {
    const v = `${p.modulo}.${p.accion}`;
    if (!existentes.has(v)) fantasmas.push(`${v}  ${p.archivo}:${p.linea}  ${p.nombre}`);
  }

  assert.deepEqual(fantasmas, [],
    "Estas puertas exigen un permiso que no está sembrado, así que ninguna " +
    "función puede concederlo y la puerta queda de solo-nivel en silencio. " +
    "Agréguelo a VERBOS_DE_PUERTA_ALTA o a MODULE_ACTIONS en db/database.js.\n\n  " +
    fantasmas.join("\n  "));
});

// ─── Conducta: las tres escaladas que de verdad importaban ──────────────────

test("la función de registro comercial ya no abre la matriz de precios", () => {
  // La más cara de las quince en términos de negocio: la matriz fija el precio
  // mínimo autorizado de toda cotización del sistema. Un auxiliar comercial de
  // nivel 40 con «Registro comercial» podía moverlo.
  const db = require("../db/database");
  const concede = (fn, modulo, accion) => !!db.prepare(
    `SELECT 1 FROM functions f
       JOIN function_permissions fp ON fp.function_id = f.id
       JOIN permissions p ON p.id = fp.permission_id
      WHERE f.code = ? AND p.module_code = ? AND p.action = ?`).get(fn, modulo, accion);

  assert.equal(concede("COMERCIAL_REGISTRO", "commercial", "CREAR_TARIFA"), false,
    "«Crear y editar leads, cotizaciones y documentos» no incluye la matriz de precios");
  assert.equal(concede("COMERCIAL_REGISTRO", "commercial", "EDITAR"), false,
    "ese verbo solo guarda PATCH /price-matrix y PATCH /rules, de nivel 70");

  // Y sí la abre quien debe: la función que se llama «configurar condiciones
  // comerciales», que es literalmente eso.
  assert.equal(concede("CONDICIONES_COMERCIALES", "commercial", "CREAR_TARIFA"), true,
    "la función cuyo nombre cubre la matriz tiene que poder configurarla");

  // Lo que la función de registro sí conserva: su propio trabajo.
  assert.equal(concede("COMERCIAL_REGISTRO", "commercial", "CREAR"), true,
    "crear cotizaciones es su materia y no puede perderlo");
});

test("pedir una compra no es poder ordenarla", () => {
  // Quien pide no ordena. Este sistema tiene un motor de segregación de
  // funciones entero para eso, y el verbo compartido lo saltaba: la función
  // «Solicitud de compra» concedía `procurement.CREAR`, y con ese verbo se
  // cruzaba también `POST /orders` (nivel 45) y `POST /warehouses` (65).
  const db = require("../db/database");
  const concede = (fn, modulo, accion) => !!db.prepare(
    `SELECT 1 FROM functions f
       JOIN function_permissions fp ON fp.function_id = f.id
       JOIN permissions p ON p.id = fp.permission_id
      WHERE f.code = ? AND p.module_code = ? AND p.action = ?`).get(fn, modulo, accion);

  assert.equal(concede("COMPRAS_SOLICITUD", "procurement", "CREAR_INVENTARIO"), false,
    "emitir la orden no es pedirla");
  assert.equal(concede("COMPRAS_SOLICITUD", "procurement", "CREAR_BODEGA"), false,
    "ni crear la bodega donde se guarda");
  assert.equal(concede("COMPRAS_SOLICITUD", "procurement", "CREAR"), true,
    "pero sigue pudiendo crear su solicitud, que es para lo que existe");

  assert.equal(concede("COMPRAS_APROBACION", "procurement", "CREAR_INVENTARIO"), true,
    "y quien aprueba órdenes sí tiene que poder emitirlas");
});

test("el registro operativo no abre el dinero de un fletamento ni la configuración de IA", () => {
  const db = require("../db/database");
  const concede = (fn, modulo, accion) => !!db.prepare(
    `SELECT 1 FROM functions f
       JOIN function_permissions fp ON fp.function_id = f.id
       JOIN permissions p ON p.id = fp.permission_id
      WHERE f.code = ? AND p.module_code = ? AND p.action = ?`).get(fn, modulo, accion);

  // «Registrar operaciones, buques, carga y evidencia». Buques sí; el dinero
  // del contrato no está en esa frase.
  assert.equal(concede("OPERACION_REGISTRO", "vessel-charter", "VER_FINANCIERO"), false);
  assert.equal(concede("OPERACION_REGISTRO", "vessel-charter", "CREAR_FINANCIERO"), false);
  assert.equal(concede("OPERACION_REGISTRO", "vessel-charter", "EDITAR_FIJACION"), false);
  assert.equal(concede("OPERACION_REGISTRO", "visual-evidence", "VER_IA"), false,
    "la configuración de proveedores de IA está en nivel 80 a propósito");

  // Lo que su descripción sí nombra lo conserva.
  assert.equal(concede("OPERACION_REGISTRO", "vessel-charter", "CREAR_BUQUE"), true,
    "«buques» está escrito en su descripción");
  assert.equal(concede("OPERACION_REGISTRO", "vessel-charter", "VER_DOCUMENTOS"), true);

  // Y quien aprueba y cierra operaciones sí llega al financiero.
  assert.equal(concede("OPERACION_APROBACION", "vessel-charter", "VER_FINANCIERO"), true);
});

test("la consulta general no abre el expediente KYC", () => {
  // «Ver tablero, clientes y documentos sin modificar» concedía `clients.VER`,
  // y ese verbo cruzaba la puerta de nivel 65: `/:id/kyc-data`,
  // `/:id/documents`, la historia de ciclo de vida y las notas. Documentos de
  // identidad de una persona, por una función llamada «consulta general».
  const db = require("../db/database");
  const concede = (fn, modulo, accion) => !!db.prepare(
    `SELECT 1 FROM functions f
       JOIN function_permissions fp ON fp.function_id = f.id
       JOIN permissions p ON p.id = fp.permission_id
      WHERE f.code = ? AND p.module_code = ? AND p.action = ?`).get(fn, modulo, accion);

  assert.equal(concede("CONSULTA_GENERAL", "clients", "CREAR_EXPEDIENTE"), false);
  assert.equal(concede("CONSULTA_GENERAL", "clients", "EDITAR_EXPEDIENTE"), false);

  // Quien aprueba el KYC sí: no se puede aprobar lo que no se puede leer, y
  // eso no es un supuesto sobre el negocio, es una necesidad de la función.
  assert.equal(concede("CLIENTES_APROBACION_KYC", "clients", "CREAR_EXPEDIENTE"), true);
});
