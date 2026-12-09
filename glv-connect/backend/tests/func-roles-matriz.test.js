"use strict";
// Matriz de rol × endpoint × acción.
//
// Las pruebas de cableado que ya existen comprueban dos usuarios: un super
// administrador que puede todo y un agente que no puede nada. Entre esos dos
// extremos hay veinte roles, y es ahí donde vive el problema real: un paso que
// un rol bajo logra ejecutar sin deber, y —igual de grave— un paso que un rol
// que SÍ debería poder no logra ejecutar, porque eso para la operación.
//
// La expectativa no se escribe a mano endpoint por endpoint: se DERIVA de la
// misma regla que el sistema dice aplicar en modo compatibilidad —nivel ≥ 40
// concede CREAR y EDITAR, ≥ 50 EXPORTAR, ≥ 70 APROBAR y ANULAR, sobre los
// módulos que el rol alcanza por `modules.min_level`—. Si la ruta y la regla
// no coinciden, una de las dos está mal y la prueba dice cuál.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func-roles";
process.env.NODE_ENV = "test";

// GOS-35 · Estas pruebas ejercitan la numeración PROPIA de GOS. El dueño decidió
// que en producción la asigna el proveedor tecnológico licenciado —«no vamos a
// registrar un programa de facturación»— así que el modo por omisión es
// PROVEEDOR y acá se pide PROPIA explícitamente.
//
// Se fija ANTES de requerir el servicio: el modo se lee al cargar el módulo.
process.env.FE_NUMERACION = "PROPIA";

const H = require("./helpers/func-harness");
const db = H.db;
const { ROLE_LEVEL, ALL_ROLES } = H;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

// Un usuario por rol, todos en la organización GLV.
const USERS = {};
for (const role of ALL_ROLES) {
  USERS[role] = H.seed(`mx_${role.toLowerCase()}`, role);
}

const MIN_LEVEL = Object.fromEntries(
  db.prepare("SELECT code, min_level FROM modules").all().map(m => [m.code, m.min_level]));

// La regla que el sistema declara en services/permissionAccess.js.
function deberiaPoder(role, moduleCode, action) {
  if (role === "SUPER_ADMIN") return true;
  const level = ROLE_LEVEL[role] || 0;
  const min = MIN_LEVEL[moduleCode];
  if (min === undefined) return false;          // módulo no registrado: nadie
  if (level < min) return false;                 // no alcanza el módulo
  if (action === "VER") return true;
  if (action === "CREAR" || action === "EDITAR") return level >= 40;
  if (action === "EXPORTAR") return level >= 50;
  if (action === "APROBAR" || action === "ANULAR") return level >= 70;
  return false;
}

// Endpoints con el permiso que declaran. Se escribe el permiso porque es lo
// que la ruta exige, no lo que uno supone que exige.
//
// Los cuerpos son mínimos a propósito: lo que se mide es la DECISIÓN de
// acceso, así que un 400 por cuerpo incompleto es un resultado válido para
// quien sí tiene permiso. Lo que no es válido nunca es un 500.
const MATRIZ = [
  // Lectura
  ["GET",  "/operations-spine/overview",      "operations-spine", "VER"],
  ["GET",  "/operations-spine/stages",        "operations-spine", "VER"],
  ["GET",  "/operations-spine/",              "operations-spine", "VER"],
  ["GET",  "/meat-export/catalog",            "meat-export",      "VER"],
  ["GET",  "/meat-export/schemes",            "meat-export",      "VER"],
  ["GET",  "/meat-export/plants",             "meat-export",      "VER"],
  ["GET",  "/einvoicing/",                    "einvoicing",       "VER"],
  ["GET",  "/einvoicing/resolutions",         "einvoicing",       "VER"],
  ["GET",  "/einvoicing/monitor/stuck",       "einvoicing",       "VER"],
  ["GET",  "/control-tower/dispatches",       "control-tower",    "VER"],
  ["GET",  "/control-tower/advances",         "control-tower",    "VER"],
  ["GET",  "/control-tower/issues",           "control-tower",    "VER"],
  ["GET",  "/control-tower/rndc/queue",       "control-tower",    "VER"],
  ["GET",  "/doc-support/templates",          "doc-support",      "VER"],
  ["GET",  "/doc-support/monitor/reprints",   "doc-support",      "VER"],
  ["GET",  "/management/documents",           "management",       "VER"],
  ["GET",  "/management/audits",              "management",       "VER"],
  ["GET",  "/management/indicators",          "management",       "VER"],
  ["GET",  "/agro/products",                  "agro",             "VER"],
  ["GET",  "/agro/costings",                  "agro",             "VER"],
  ["GET",  "/agro/price-index",               "agro",             "VER"],
  ["GET",  "/livestock/species",              "livestock",        "VER"],
  ["GET",  "/livestock/lots",                 "livestock",        "VER"],
  ["GET",  "/port-ops/loading-orders",        "port-ops",         "VER"],
  ["GET",  "/port-ops/visits",                "port-ops",         "VER"],
  ["GET",  "/port-ops/tickets",               "port-ops",         "VER"],
  ["GET",  "/port-ops/stock",                 "port-ops",         "VER"],
  ["GET",  "/tariffs/",                       "tariffs",          "VER"],
  ["GET",  "/tariffs/terminals",              "tariffs",          "VER"],
  ["GET",  "/tariffs/settlements/list",       "tariffs",          "VER"],
  ["GET",  "/sst/hazards",                    "sst",              "VER"],
  ["GET",  "/sst/permits",                    "sst",              "VER"],
  ["GET",  "/sst/incidents",                  "sst",              "VER"],
  ["GET",  "/sst/indicators",                 "sst",              "VER"],
  ["GET",  "/client-reports/catalog",         "client-reports",   "VER"],
  ["GET",  "/client-reports/profiles",        "client-reports",   "VER"],
  ["GET",  "/client-reports/operations",      "client-reports",   "VER"],

  // Creación
  ["POST", "/operations-spine",               "operations-spine", "CREAR", {}],
  ["POST", "/port-ops/tickets",               "port-ops",         "CREAR", {}],
  ["POST", "/port-ops/loading-orders",        "port-ops",         "CREAR", {}],
  ["POST", "/einvoicing",                     "einvoicing",       "CREAR", {}],
  ["POST", "/control-tower/rndc/enqueue",     "control-tower",    "CREAR", {}],
  ["POST", "/doc-support/issue",              "doc-support",      "CREAR", {}],
  ["POST", "/meat-export/plants",             "meat-export",      "CREAR", {}],
  ["POST", "/meat-export/certificates",       "meat-export",      "CREAR", {}],
  ["POST", "/tariffs/",                       "tariffs",          "CREAR", {}],
  ["POST", "/tariffs/settlements",            "tariffs",          "CREAR", {}],
  ["POST", "/sst/hazards",                    "sst",              "CREAR", {}],
  ["POST", "/sst/incidents",                  "sst",              "CREAR", {}],
  ["POST", "/client-reports/profiles",        "client-reports",   "CREAR", {}],
  ["POST", "/client-reports/operations",      "client-reports",   "CREAR", {}],

  // Edición
  ["POST", "/operations-spine/1/advance",     "operations-spine", "EDITAR", {}],
  ["POST", "/operations-spine/1/evidence",    "operations-spine", "EDITAR", {}],
  ["POST", "/operations-spine/1/link",        "operations-spine", "EDITAR", {}],
  ["POST", "/einvoicing/1/transition",        "einvoicing",       "EDITAR", {}],
  ["POST", "/einvoicing/1/files",             "einvoicing",       "EDITAR", {}],
  ["POST", "/control-tower/dispatches/1/weights", "control-tower","EDITAR", {}],
  ["POST", "/doc-support/issuances/1/reprint","doc-support",      "EDITAR", {}],
  ["POST", "/port-ops/tickets/1/close",       "port-ops",         "EDITAR", {}],

  // Aprobación — la frontera que separa registrar de autorizar
  ["POST", "/operations-spine/1/close",       "operations-spine", "APROBAR", {}],
  ["POST", "/einvoicing/1/number",            "einvoicing",       "APROBAR", {}],
  ["POST", "/meat-export/release",            "meat-export",      "APROBAR", {}],
  ["POST", "/tariffs/1/approve",              "tariffs",          "APROBAR", {}],
  ["POST", "/tariffs/settlements/1/approve",  "tariffs",          "APROBAR", {}],
  ["POST", "/management/versions/1/approve",  "management",       "APROBAR", {}],
  ["POST", "/management/findings/1/close",    "management",       "APROBAR", {}],
  ["POST", "/sst/permits",                    "sst",              "APROBAR", {}],
  ["POST", "/port-ops/loading-orders/1/authorize", "port-ops",    "APROBAR", {}],
  ["PUT",  "/client-reports/profiles/1/reports",   "client-reports", "APROBAR", {}],

  // Anulación
  ["POST", "/port-ops/tickets/1/annul",       "port-ops",         "ANULAR", { reason: "prueba" }],
  ["POST", "/doc-support/issuances/1/void",   "doc-support",      "ANULAR", { reason: "prueba" }],
  ["POST", "/sst/permits/1/cancel",           "sst",              "ANULAR", { reason: "prueba" }],

  // Exportación
  ["POST", "/client-reports/operations/1/deliveries", "client-reports", "EXPORTAR", {}],
];

describe("sin sesión ningún endpoint de la matriz responde", () => {
  for (const [method, path] of MATRIZ) {
    test(`${method} ${path} exige sesión`, async () => {
      const r = await call(method, path, { body: {} });
      assert.equal(r.status, 401, `${method} ${path} respondió ${r.status} sin sesión`);
    });
  }
});

describe("la decisión de acceso coincide con la regla declarada", () => {
  for (const [method, path, moduleCode, action, body] of MATRIZ) {
    test(`${method} ${path} (${moduleCode}.${action})`, async () => {
      const fallos = [];
      for (const role of ALL_ROLES) {
        const r = await call(method, path, { token: USERS[role].token, body });
        const esperado = deberiaPoder(role, moduleCode, action);
        const denegado = r.status === 403;

        if (r.status === 500) {
          fallos.push(`${role}: 500 — ${JSON.stringify(r.body)}`);
        } else if (esperado && denegado) {
          fallos.push(`${role} (nivel ${ROLE_LEVEL[role]}) debería poder y recibió 403`);
        } else if (!esperado && !denegado) {
          fallos.push(`${role} (nivel ${ROLE_LEVEL[role]}) NO debería poder y recibió ${r.status}`);
        }
      }
      assert.deepEqual(fallos, [], `${method} ${path}\n  - ${fallos.join("\n  - ")}`);
    });
  }
});

// ─── El cliente y el proveedor no entran a los módulos internos ──────────────

describe("CLIENT y SUPPLIER no alcanzan los módulos internos", () => {
  const INTERNOS = MATRIZ.filter(([, , m]) => (MIN_LEVEL[m] ?? 0) > 20);
  for (const rol of ["CLIENT", "SUPPLIER"]) {
    test(`${rol} recibe 403 en los ${INTERNOS.length} endpoints internos`, async () => {
      const colados = [];
      for (const [method, path, , , body] of INTERNOS) {
        const r = await call(method, path, { token: USERS[rol].token, body });
        if (r.status !== 403) colados.push(`${method} ${path} → ${r.status}`);
      }
      assert.deepEqual(colados, []);
    });
  }
});

// ─── Un usuario sin organización no ve nada ──────────────────────────────────

describe("el alcance de organización falla cerrado", () => {
  const SIN_ORG = H.seed("mx_sin_org", "DIRECTOR", { orgId: null });
  const OTRA = H.makeOrg("OTRAORG", "Otra Portuaria SA");
  const AJENO = H.seed("mx_ajeno", "DIRECTOR", { orgId: OTRA });

  test("un director sin organización no abre ni lista operaciones", async () => {
    const lista = await call("GET", "/operations-spine/", { token: SIN_ORG.token });
    assert.equal(lista.status, 403);
    assert.equal(lista.body.error, "USUARIO_SIN_ORGANIZACION");

    const abrir = await call("POST", "/operations-spine", { token: SIN_ORG.token,
      body: { clientName: "X", product: "Y" } });
    assert.equal(abrir.status, 403);
  });

  test("el panorama de un usuario sin organización viene vacío, no completo", async () => {
    // Que un usuario mal configurado lo viera TODO es exactamente el fallo que
    // el alcance cerrado evita. Aquí se comprueba el sentido de la falla.
    const r = await call("GET", "/operations-spine/overview", { token: SIN_ORG.token });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.operations, []);
  });

  test("una operación de otra organización no se ve ni se toca", async () => {
    const mia = await call("POST", "/operations-spine", { token: USERS.DIRECTOR.token,
      body: { clientName: "Cliente GLV", product: "Urea" } });
    assert.equal(mia.status, 200);

    const dossier = await call("GET", `/operations-spine/${mia.body.id}/dossier`,
                               { token: AJENO.token });
    assert.equal(dossier.status, 404, "al ajeno se le responde NOT_FOUND, no FORBIDDEN");

    const avance = await call("POST", `/operations-spine/${mia.body.id}/advance`,
                              { token: AJENO.token });
    assert.equal(avance.body.error, "OPERATION_NOT_FOUND");

    const cierre = await call("POST", `/operations-spine/${mia.body.id}/close`,
                              { token: AJENO.token });
    assert.equal(cierre.body.error, "OPERATION_NOT_FOUND");

    const vinculo = await call("POST", `/operations-spine/${mia.body.id}/link`,
      { token: AJENO.token, body: { moduleCode: "x", entity: "y", entityId: 1 } });
    assert.equal(vinculo.body.error, "OPERATION_NOT_FOUND");

    const lista = await call("GET", "/operations-spine/", { token: AJENO.token });
    assert.equal(lista.status, 200);
    assert.ok(!lista.body.operations.some(o => o.id === mia.body.id));
  });

  test("cada organización lleva su propia serie de consecutivos", async () => {
    const a = await call("POST", "/operations-spine", { token: USERS.DIRECTOR.token,
      body: { operationKind: "EXPORTACION", clientName: "Serie GLV", product: "Carne" } });
    const b = await call("POST", "/operations-spine", { token: AJENO.token,
      body: { operationKind: "EXPORTACION", clientName: "Serie ajena", product: "Carne" } });
    assert.match(a.body.operation_code, /^GLV-EXP-/);
    assert.match(b.body.operation_code, /^OTRAORG-EXP-/);
    // Y la serie de una no delata cuántas operaciones abrió la otra.
    assert.equal(b.body.operation_code.split("-").pop(), "00001");
  });

  test("una organización suspendida deja de ver sus propios datos", async () => {
    const SUSP = H.makeOrg("SUSPENDIDA", "Portuaria suspendida");
    const u = H.seed("mx_susp", "DIRECTOR", { orgId: SUSP });
    db.prepare("UPDATE organizations SET status = 'SUSPENDIDA' WHERE id = ?").run(SUSP);
    const r = await call("GET", "/operations-spine/", { token: u.token });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "ORGANIZACION_NO_ACTIVA");
  });
});

// ─── El eje de funciones ─────────────────────────────────────────────────────

// ─── Permisos que se conceden y ninguna ruta exige ───────────────────────────
//
// El catálogo de funciones declara separaciones que después nadie aplica. Si
// `livestock.APROBAR` no lo exige ningún endpoint, la función del veterinario
// no concede nada y la segregación entre registrar y certificar el ganado es
// una línea en una tabla, no un control.
describe("el catálogo de permisos y lo que las rutas exigen deben coincidir", () => {
  // ─── GOS-116 · LO QUE LAS RUTAS EXIGEN SE DERIVA, NO SE COPIA ────────────
  //
  // Acá había una tabla escrita a mano con lo que cada módulo exige. Es una
  // SEGUNDA VERDAD sobre el mismo hecho, y se desfasó: decía que `/livestock`
  // solo exige VER —y hoy `POST /livestock/fitness` exige APROBAR y
  // `POST /livestock/lots` exige CREAR— y que `/agro` solo exige VER, cuando
  // `POST /agro/costings` exige CREAR.
  //
  // Con esa tabla vieja, la prueba del defecto 9 habría seguido acusando a la
  // función del veterinario de no conceder nada mucho después de que empezara
  // a conceder. Un detector que compara el código contra una copia a mano del
  // código mide lo desactualizada que está la copia.
  //
  // Ahora se lee de los enrutadores, contando las TRES formas en que este
  // sistema declara un permiso de endpoint.
  const EXIGIDO = (() => {
    const fs = require("node:fs");
    const dir = `${__dirname}/../routes`;
    const mapa = {};
    const sumar = (mod, act) => {
      if (!mod || !act) return;
      mapa[mod] = mapa[mod] || new Set();
      mapa[mod].add(act);
    };
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith(".js"))) {
      // Los comentarios se BLANQUEAN: varios archivos CITAN una guarda al
      // explicar por qué la pusieron, y contar la cita como código haría que
      // un módulo pareciera exigir lo que solo documenta. Es la trampa que
      // este repositorio ya pagó cinco veces.
      const src = fs.readFileSync(`${dir}/${f}`, "utf8")
        .split("\n").map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l)).join("\n");
      const m = /^const M = "([^"]+)";/m.exec(src);
      const modDelArchivo = m ? m[1] : null;
      for (const a of src.matchAll(/requirePerm\(\s*M\s*,\s*"([A-Z_]+)"/g)) {
        sumar(modDelArchivo, a[1]);
      }
      for (const a of src.matchAll(/requirePermOrLevel\(\s*"([a-z0-9-]+)"\s*,\s*"([A-Z_]+)"/g)) {
        sumar(a[1], a[2]);
      }
      for (const a of src.matchAll(/requirePerm\(\s*"([a-z0-9-]+)"\s*,\s*"([A-Z_]+)"/g)) {
        sumar(a[1], a[2]);
      }
    }
    return Object.fromEntries(Object.entries(mapa).map(([k, v]) => [k, [...v].sort()]));
  })();

  test("la derivación encontró lo que las rutas exigen de verdad", () => {
    // Un mapa vacío es también lo que devuelve una derivación rota, y con él
    // la prueba de abajo pasaría siempre. Se fijan tres hechos comprobables
    // leyendo los enrutadores.
    assert.ok(Object.keys(EXIGIDO).length > 20,
      `solo ${Object.keys(EXIGIDO).length} módulos: la derivación dejó de reconocer la forma`);
    assert.ok(EXIGIDO.livestock?.includes("APROBAR"),
      "POST /livestock/fitness exige APROBAR: si esto falla, la derivación no lee bien");
    assert.ok(EXIGIDO.agro?.includes("CREAR"),
      "POST /agro/costings exige CREAR");
  });

  // ─── GOS-116 · EL TRINQUETE DE SEPARACIONES DECLARADAS Y NO APLICADAS ────
  //
  // Con el mapa derivado de los enrutadores, el defecto 9 se puede medir de
  // verdad, y quedan TRES funciones huérfanas. No las cierro inventando
  // endpoints: cada una necesita una decisión o un trabajo propio, y van
  // nombradas con lo que les falta.
  //
  //   AUDITORIA_CONSULTA   CERRADA en GOS-142: `GET /audit/export.csv` exige
  //                        `audit.EXPORTAR`, con el mismo alcance y los mismos
  //                        filtros que el listado, tope que avisa cuando trunca
  //                        y registro de la propia exportación. Construirla no
  //                        inventó regla: el permiso ya declaraba la capacidad.
  //
  //   AGRO_APRUEBA_PRECIO  concede `agro.APROBAR` y `agro.ANULAR`, y NO HAY
  //                        endpoint que apruebe un precio. Si un costeo tiene
  //                        que aprobarse antes de cotizar con él es una regla
  //                        del negocio: está en PREGUNTAS_ABIERTAS (E6).
  //
  //   IMAGENES_CONSULTA    La mitad de VER quedó cerrada en GOS-141 con la
  //                        regla del dueño: la galería la ve quien la carga y
  //                        el superusuario. Lo que SIGUE huérfano es EXPORTAR:
  //                        no existe exportación de la biblioteca. Y mi aviso
  //                        de que cerrarla «deja pantallas en blanco» RESULTÓ
  //                        FALSO al medirlo: `GET /images` tiene un solo
  //                        consumidor, la pantalla de la propia galería.
  //
  // El trinquete es una LISTA y no un número: un número deja cambiar una
  // huérfana por otra sin que nada avise.
  const HUERFANAS_CONOCIDAS = ["AGRO_APRUEBA_PRECIO", "IMAGENES_CONSULTA"];

  test("una función cuyo único permiso no se exige en ninguna ruta no concede nada", () => {
    const huerfanas = [];
    const fns = db.prepare(`SELECT f.code,
        group_concat(p.module_code || '.' || p.action) perms
      FROM functions f
      JOIN function_permissions fp ON fp.function_id = f.id
      JOIN permissions p ON p.id = fp.permission_id
      GROUP BY f.id`).all();

    for (const f of fns) {
      const perms = f.perms.split(",");
      const alcanzables = perms.filter(p => {
        const [mod, act] = p.split(".");
        return !EXIGIDO[mod] || EXIGIDO[mod].includes(act);
      });
      if (!alcanzables.length) huerfanas.push(f.code);
      // Una función que SOLO añade permisos que nadie exige, además de VER,
      // tampoco aporta nada por encima de la consulta.
      const utiles = alcanzables.filter(p => !p.endsWith(".VER"));
      if (!utiles.length && perms.some(p => !p.endsWith(".VER"))) huerfanas.push(f.code);
    }
    assert.deepEqual([...new Set(huerfanas)].sort(), HUERFANAS_CONOCIDAS,
      "La lista de funciones cuya separación ninguna ruta aplica CAMBIÓ. " +
      "Conceder una función así no abre nada, así que la segregación es una " +
      "línea en una tabla y no un control.\n" +
      "Si agregó una: la función declara algo que ninguna ruta exige.\n" +
      "Si cerró una: quítela de HUERFANAS_CONOCIDAS, con el motivo.");
  });

  test("la función del veterinario SÍ concede algo que una ruta exige", () => {
    // Era el ejemplo del defecto 9 y dejó de ser cierto: `GANADO_VETERINARIA`
    // concede `livestock.APROBAR`, y `POST /livestock/fitness` lo exige. La
    // separación entre registrar el lote y certificarlo la aplica una ruta.
    const perms = db.prepare(`SELECT p.module_code || '.' || p.action AS perm
      FROM functions f JOIN function_permissions fp ON fp.function_id = f.id
      JOIN permissions p ON p.id = fp.permission_id
      WHERE f.code = 'GANADO_VETERINARIA'`).all().map(r => r.perm);
    assert.ok(perms.includes("livestock.APROBAR"));
    assert.ok(EXIGIDO.livestock.includes("APROBAR"),
      "si /livestock dejara de exigir APROBAR, la función del veterinario " +
      "volvería a no separar nada");
  });
});

describe("eje de funciones: concesión por usuario", () => {
  // Al terminar se limpia: con filas de funciones el sistema deja de conceder
  // por nivel, y eso cambiaría el resultado de las otras pruebas del archivo.
  after(() => H.clearFunctionConfig());

  test("las funciones SUMAN sobre lo que el rol ya daba", async () => {
    // El modelo de accesos es aditivo, por indicación del propietario: el rol
    // da los módulos iniciales del área y las funciones concedidas se suman
    // encima. Antes era lo contrario y conceder una función hacía PERDER lo
    // que el rol daba.
    //
    // AGENTE es nivel 40: su base ya incluye CREAR, y nunca APROBAR, que
    // empieza en 70. Por eso APROBAR es lo que distingue a quien tiene la
    // función de quien no.
    const registra = H.seed("fn_registra", "AGENTE");
    const cierra   = H.seed("fn_cierra",   "AGENTE");
    H.grantFunction(registra.id, "OPERACION_GESTION");
    H.grantFunction(cierra.id,   "OPERACION_CIERRE");

    const abre = await call("POST", "/operations-spine", { token: registra.token,
      body: { clientName: "Por función", product: "DAP" } });
    assert.equal(abre.status, 200, JSON.stringify(abre.body));

    // El de cierre también abre: CREAR le viene de su nivel, no de la función.
    const tambienAbre = await call("POST", "/operations-spine", { token: cierra.token,
      body: { clientName: "También", product: "DAP" } });
    assert.notEqual(tambienAbre.status, 403,
      "CREAR viene de la base del rol y la función no se lo puede quitar");

    // Pero cerrar solo lo puede quien tiene OPERACION_CIERRE.
    const noCierra = await call("POST", `/operations-spine/${abre.body.id}/close`,
                                { token: registra.token });
    assert.equal(noCierra.status, 403,
      "APROBAR no viene del nivel 40 ni de OPERACION_GESTION");
  });

  test("una función revocada gana sobre la concedida", async () => {
    const u = H.seed("fn_revocado", "DIRECTOR");
    H.grantFunction(u.id, "OPERACION_GESTION");
    const antes = await call("GET", "/operations-spine/", { token: u.token });
    assert.equal(antes.status, 200);

    H.grantFunction(u.id, "OPERACION_GESTION", { granted: 0 });
    const despues = await call("GET", "/operations-spine/", { token: u.token });
    assert.equal(despues.status, 403, "la revocación debe ganar");
  });

  test("una concesión vencida deja de sumar, y la base del rol sigue", async () => {
    // Lo que vence es el EXTRA, no la base. Si vencer devolviera al usuario a
    // un estado distinto del que tenía antes de la concesión, el paso del
    // tiempo estaría cambiando accesos por su cuenta.
    const u = H.seed("fn_vencido", "AGENTE");

    const antes = await call("POST", "/operations-spine", { token: u.token,
      body: { clientName: "Antes", product: "DAP" } });
    assert.notEqual(antes.status, 403, "su nivel ya le daba CREAR");

    H.grantFunction(u.id, "OPERACION_CIERRE", { validUntil: "2020-01-01" });

    // El extra vencido no suma: APROBAR no aparece.
    const noCierra = await call("POST", `/operations-spine/${antes.body.id}/close`,
                                { token: u.token });
    assert.equal(noCierra.status, 403, "una concesión vencida no suma APROBAR");

    // Y la base sigue intacta.
    const despues = await call("POST", "/operations-spine", { token: u.token,
      body: { clientName: "Después", product: "DAP" } });
    assert.notEqual(despues.status, 403,
      "vencer un extra no puede quitarle lo que su rol le daba");
  });

  test("configurar a un usuario NO le quita el acceso a quien todavía no se ha configurado", async () => {
    // Antes bastaba UNA fila de funciones en todo el sistema para que
    // `systemHasFunctionConfig` fuera cierto y el sistema dejara de conceder
    // por nivel a TODOS los demás. Empezar a configurar el eje tumbaba a la
    // empresa entera en el mismo instante, CFO incluido.
    //
    // La pregunta es ahora por usuario, y eso es lo que permite migrar de a
    // uno en lugar de todos a la vez.
    const otro = H.seed("fn_tercero", "CFO");
    H.grantFunction(H.seed("fn_cualquiera", "AGENTE").id, "OPERACION_GESTION");
    const r = await call("GET", "/operations-spine/", { token: otro.token });
    assert.equal(r.status, 200,
      "un CFO sin funciones conserva su acceso: configurar a otro no lo puede tumbar");
  });
});

// ─── Roles que la operación real necesita y la regla de nivel no contempla ───
//
// El umbral de APROBAR es el nivel 70 para TODOS los módulos por igual. Eso
// funciona en finanzas, donde aprobar es un acto directivo, y no funciona en
// los módulos donde aprobar es un acto TÉCNICO: el veterinario es quien
// certifica el ganado, el jefe de operación en tierra es quien firma un
// permiso de trabajo en altura, y ninguno de los dos llega a 70. Hoy la
// operación se detiene hasta que firma un director que no estuvo allí.
// ─── GOS-116 · DEFECTO 8: NO ERA UN DEFECTO TÉCNICO, Y LO MEDÍ ─────────────
//
// La omisión decía que estos tres roles técnicos «deberían poder» ejecutar su
// paso y reciben 403. El umbral de APROBAR es el nivel 70 para todos los
// módulos, y un jefe de operación en tierra no llega a 70.
//
// Pero QUIÉN PUEDE APROBAR QUÉ es una regla de negocio, y la pregunta correcta
// no es «¿por qué no puede?» sino «¿puede el dueño CONCEDÉRSELO?». Lo medí:
//
//   sin conceder          → 403 «Permiso requerido: sst.APROBAR»
//   con SST_PERMISOS      → pasa la puerta (400 de validación del formulario)
//
// Así que el eje aditivo funciona: la aprobación técnica es concedible hoy,
// sin tocar el valor por omisión. Lo que falta no es código, es la decisión de
// a qué cargos se les concede, y eso está preguntado en
// docs/PREGUNTAS_ABIERTAS.md (E5) con el valor por omisión visible.
//
// Las tres pruebas afirman ahora las DOS mitades, que es lo que hace que la
// concesión no se rompa en silencio: por omisión NO pasa, concedida SÍ pasa.
describe("un rol técnico puede recibir su aprobación por el eje aditivo", () => {
  const BLOQUEOS = [
    ["JEFE_OPERACION_TIERRA", "POST", "/sst/permits", "SST_PERMISOS",
     "el jefe de operación en tierra autoriza el permiso de trabajo"],
    ["COMPLIANCE", "POST", "/meat-export/release", "CARNE_LIBERACION",
     "cumplimiento libera el embarque contra el certificado"],
    ["AUDIT", "POST", "/management/findings/1/close", "GESTION_APROBACION",
     "el auditor interno cierra el hallazgo que él abrió"],
  ];

  for (const [rol, method, path, funcion, porque] of BLOQUEOS) {
    // La mitad que conserva el valor por omisión: sin concesión explícita, el
    // rol técnico NO aprueba. Quitar esto abriría la aprobación a todo el
    // mundo sin que nadie lo haya decidido.
    test(`por omisión ${rol} recibe 403 en ${method} ${path}`, async () => {
      const u = H.seed(`om_${funcion.toLowerCase()}`, rol);
      const r = await call(method, path, { token: u.token, body: {} });
      assert.equal(r.status, 403, JSON.stringify(r.body));
    });

    // Y la mitad que importa: la concesión SURTE EFECTO. Es lo que el dueño
    // pidió del eje aditivo —«conceder una función debe abrir algo»— y lo que
    // durante mucho tiempo no funcionaba.
    test(`con ${funcion} concedida, ${rol} pasa la puerta: ${porque}`, async () => {
      const u = H.seed(`cn_${funcion.toLowerCase()}`, rol);
      H.grantFunction(u.id, funcion);
      const r = await call(method, path, { token: u.token, body: {} });
      assert.notEqual(r.status, 403,
        `${funcion} tiene que abrir ${path}: ${JSON.stringify(r.body)}`);
      // Un 401 querría decir que la sesión no se resolvió, no que el permiso
      // alcanzó: se descarta a propósito.
      assert.notEqual(r.status, 401);
    });
  }
});

// ─── El nivel declarado y el nivel aplicado ──────────────────────────────────
describe("el nivel que declara el middleware es el que la ruta aplica", () => {
  test("/vessel-charter/voyages declara nivel 20 y aplica 40", async () => {
    // El resultado final es correcto —el cliente recibe 403—, pero quien lea la
    // lista de rutas para saber quién puede qué va a leer 20 donde la regla es
    // 40, y /voyages/:id ejecuta cuatro consultas antes de negar. Defecto 27.
    const cliente = USERS.CLIENT;           // nivel 20: pasa el middleware
    const r = await call("GET", "/vessel-charter/voyages", { token: cliente.token });
    assert.equal(r.status, 403);
    const zoo = USERS.ZOOTECNISTA;          // nivel 45: pasa las dos puertas
    const ok = await call("GET", "/vessel-charter/voyages", { token: zoo.token });
    assert.equal(ok.status, 200);
  });
});

describe("eje de funciones por cargo", () => {
  after(() => H.clearFunctionConfig());

  // Un cargo con la función de gestión operativa, y un usuario con ese cargo.
  const pos = db.prepare("SELECT id FROM positions WHERE code = 'COORDINADOR_LOGISTICO'").get();

  test("la función del CARGO no se resuelve por HTTP", async () => {
    H.grantPositionFunction(pos.id, "OPERACION_GESTION");
    const u = H.seed("fn_cargo", "AGENTE", { positionCode: "COORDINADOR_LOGISTICO" });
    const r = await call("GET", "/operations-spine/", { token: u.token });
    assert.equal(r.status, 200,
      "el cargo concede operations-spine.VER y el token ya lleva position_id");
  });

  test("el cargo concede igual en el servicio y por HTTP", () => {
    // Antes no: `authenticate` no ponía position_id en req.user, así que el
    // servicio concedía y la petición no. La diferencia entre las dos capas
    // era el defecto, y esta prueba existe para que no vuelva.
    H.grantPositionFunction(pos.id, "OPERACION_GESTION");
    const u = H.seed("fn_cargo2", "AGENTE", { positionCode: "COORDINADOR_LOGISTICO" });
    const { userCan } = require("../services/permissionAccess");

    assert.equal(userCan({ id: u.id, role: "AGENTE", position_id: pos.id },
                         "operations-spine", "VER"), true);

    return call("GET", "/operations-spine/", { token: u.token })
      .then(r => assert.equal(r.status, 200,
        "lo que concede el servicio tiene que concederlo también la petición"));
  });
});
