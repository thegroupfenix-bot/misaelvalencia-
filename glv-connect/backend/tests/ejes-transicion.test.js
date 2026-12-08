"use strict";
// Los dos ejes de permiso durante la transición.
//
// EL DEFECTO QUE CIERRA
//
// El dueño pidió que un super usuario pueda sumarle funciones a un
// funcionario: "deseo que un super usuario pueda asignarle a un funcionario
// funciones adicionales". Eso está construido y funciona... en catorce
// archivos de ruta. En los otros veinticuatro —doscientos cuarenta y ocho
// endpoints, entre ellos clientes, compras, centro de precios, fletamento y
// logística— la ruta pregunta el NIVEL DEL ROL y no mira las funciones.
//
// Conceder una función ahí no hacía nada. No fallaba: la pantalla mostraba la
// función concedida, la base la tenía concedida, y la puerta seguía cerrada
// por una razón que la pantalla no nombraba. Es la forma de fallo que más se
// repite en este sistema: no se cae, acepta y queda incoherente consigo mismo.
//
// POR QUÉ NO SE MIGRA Y SE ACABA
//
// Los dos ejes no coinciden, y no coinciden en ambas direcciones:
//
//   El eje de funciones deriva APROBAR del nivel 70. COMPLIANCE es 65 y hoy
//   aprueba solicitudes de compra por `requireLevel(65)`. Migrar esa línea
//   se lo quita. Eso es una regresión disfrazada de mejora, y la orden es
//   mejorar sin dañar lo que funciona.
//
//   Y al revés: CREAR se deriva del nivel 40, así que migrar un
//   `requireLevel(45)` dejaría entrar a AGENTE, que hoy no entra.
//
// Así que `requirePermOrLevel` concede si cualquiera de los dos concede, y
// registra cuál decidió. El eje de funciones empieza a surtir efecto; nadie
// pierde lo que tenía; y la discrepancia queda MEDIDA, con nombre de rol,
// para que cerrar la puerta del nivel sea una decisión con datos y no un
// salto de fe.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-ejes";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel, permissionAxisReport } = require("../services/permissionAccess");

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

// Un módulo propio de la prueba: así lo que se mide es el middleware y no el
// estado de permisos de un módulo real, que otras pruebas pueden cambiar.
const MOD = "ejes-prueba";

function usuario(username, role, positionId = null) {
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,position_id,organization_id)
              VALUES (?,'x',?,?,?,1,?,?)`)
    .run(username, role, username, `${username}@t.local`, positionId, ORG);
  return db.prepare("SELECT id, username, role FROM users WHERE username = ?").get(username);
}
const tok = (u) => jwt.sign({ id: u.id, username: u.username, role: u.role },
                            process.env.JWT_SECRET, { expiresIn: "1h" });

let compliance, agenteConFuncion, agenteSinNada, admin, server, base;

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(authenticate);

// Réplica de los dos casos que hay en el código real: un nivel mínimo, y una
// lista de roles (el `requireAdmin` del centro de precios).
app.get(`/t/aprobar`, requirePermOrLevel(MOD, "APROBAR", 65), (_q, r) => r.json({ ok: true }));
app.get(`/t/solo-admin`,
  requirePermOrLevel(MOD, "ANULAR", ["SUPER_ADMIN", "CORPORATE_ADMIN"]),
  (_q, r) => r.json({ ok: true }));

before(() => new Promise(done => {
  db.prepare(`INSERT OR IGNORE INTO modules (code,name,icon,category,sort_order,min_level)
              VALUES (?,'Prueba de ejes','ti-test','CORE',98,40)`).run(MOD);
  db.prepare("UPDATE modules SET route_path = NULL WHERE code = ?").run(MOD);
  const insP = db.prepare(
    "INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES (?,'*',?,?)");
  for (const a of ["VER", "CREAR", "EDITAR", "APROBAR", "ANULAR", "EXPORTAR"]) {
    insP.run(MOD, a, `Prueba ${a}`);
  }

  // Una función que concede APROBAR del módulo de prueba, y un cargo que la
  // lleva. Es exactamente lo que un super usuario concedería.
  const fn = db.prepare(
    "INSERT INTO functions (code,name,description,area) VALUES ('EJES_APRUEBA','Aprueba prueba','','OPERACIONES')")
    .run().lastInsertRowid;
  const permId = db.prepare("SELECT id FROM permissions WHERE module_code=? AND action='APROBAR'")
                   .get(MOD).id;
  db.prepare("INSERT INTO function_permissions (function_id,permission_id) VALUES (?,?)")
    .run(fn, permId);
  const cargo = db.prepare("INSERT INTO positions (code,name,active) VALUES ('P_EJES','Aprobador de prueba',1)")
                  .run().lastInsertRowid;
  db.prepare("INSERT INTO position_functions (position_id,function_id) VALUES (?,?)").run(cargo, fn);
  // El cargo tiene que traer el módulo, porque el eje de funciones concede
  // sobre los módulos que la persona tiene, no sobre todos.
  db.prepare("INSERT OR IGNORE INTO position_modules (position_id,module_code) VALUES (?,?)")
    .run(cargo, MOD);

  compliance       = usuario("ej_compliance", "COMPLIANCE");          // nivel 65
  agenteConFuncion = usuario("ej_agente_fn", "AGENTE", cargo);         // nivel 40 + función
  agenteSinNada    = usuario("ej_agente", "AGENTE");                  // nivel 40
  admin            = usuario("ej_admin", "CORPORATE_ADMIN");          // nivel 90

  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; done(); });
}));
after(() => server.close());

async function call(path, user) {
  const res = await fetch(`${base}${path}`, {
    headers: user ? { Cookie: `glv_token=${tok(user)}` } : {},
  });
  let body = null;
  try { body = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body };
}

const medicion = (action, role) => db.prepare(
  `SELECT decided_by, hits FROM permission_axis_usage
    WHERE module_code = ? AND action = ? AND role = ?`).all(MOD, action, role);

// ─── Ninguna guarda puede ser imposible de satisfacer ───────────────────────

test("todo par módulo.acción usado en una guarda existe en permissions", () => {
  // La prueba que encontró un defecto real en la migración de hoy.
  //
  // `DELETE /price-center/products/:id` quedó guardado con
  // `price-center.ANULAR`, y esa acción no existía en la tabla: el centro de
  // precios tenía VER, CREAR, EDITAR y EXPORTAR, sin ANULAR.
  //
  // El efecto es el peor de todos los posibles, porque no se ve: la guarda
  // funciona, nadie recibe un error, y el eje de funciones simplemente NUNCA
  // puede conceder ese permiso. La unión degenera a solo-nivel y el borrado
  // de productos se queda reservado a los dos administradores para siempre,
  // con el código diciendo que es concedible.
  //
  // Es exactamente la forma de fallo que más se repite en este sistema: no se
  // cae, acepta, y queda incoherente consigo mismo.
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = path.join(__dirname, "..", "routes");

  const faltantes = [];
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith(".js"))) {
    const texto = fs.readFileSync(path.join(dir, f), "utf8");
    // El módulo puede ir literal o por la constante `M` del archivo.
    const porConstante = (texto.match(/const M\s*=\s*"([^"]+)"/) || [])[1];
    const pares = [
      ...[...texto.matchAll(/requirePermOrLevel\(\s*"([^"]+)"\s*,\s*"([^"]+)"/g)]
        .map(m => [m[1], m[2]]),
      ...[...texto.matchAll(/requirePermOrLevel\(\s*M\s*,\s*"([^"]+)"/g)]
        .map(m => [porConstante, m[1]]),
      ...[...texto.matchAll(/canByEither\([^,]+,\s*"([^"]+)"\s*,\s*"([^"]+)"/g)]
        .map(m => [m[1], m[2]]),
    ];
    for (const [mod, accion] of pares) {
      if (!mod) { faltantes.push(`${f}: módulo sin resolver para ${accion}`); continue; }
      const existe = db.prepare("SELECT 1 FROM permissions WHERE module_code=? AND action=?")
                       .get(mod, accion);
      if (!existe) faltantes.push(`${f}: ${mod}.${accion}`);
    }
  }

  assert.deepEqual(faltantes, [],
    "estas guardas no se pueden satisfacer por función: el permiso no existe");
});

// ─── Nadie pierde lo que tenía ───────────────────────────────────────────────

test("COMPLIANCE conserva el acceso que le daba el nivel 65", async () => {
  // Es LA prueba de no regresión. El eje de funciones le niega APROBAR
  // porque lo deriva del nivel 70. Si esta prueba se pone roja, la migración
  // le quitó a COMPLIANCE la aprobación de compras.
  const r = await call("/t/aprobar", compliance);
  assert.equal(r.status, 200,
    `COMPLIANCE aprueba hoy por nivel y respondió ${r.status}: ${JSON.stringify(r.body)}`);
});

test("y queda registrado que entró SOLO por el nivel", async () => {
  // No basta con que entre: hay que poder saber que entró por la puerta que
  // algún día se va a cerrar, o cerrarla será a ciegas.
  await call("/t/aprobar", compliance);
  const filas = medicion("APROBAR", "COMPLIANCE");
  assert.deepEqual(filas.map(f => f.decided_by), ["SOLO_LEGADO"],
    "cerrar la puerta del nivel dejaría a COMPLIANCE sin aprobar compras");
});

test("el administrador entra, y entra SOLO por la lista de roles", async () => {
  // Esto parecía que debía dar AMBOS y no da: CORPORATE_ADMIN está en la
  // lista de administradores, pero nadie le configuró ninguna función. El
  // eje de funciones aquí cuenta solo lo concedido EXPLÍCITAMENTE, así que
  // para él la única puerta abierta es la heredada.
  //
  // Mi primera versión sí daba AMBOS, porque el predicado usaba `userCan`,
  // que incluye la base derivada del nivel del rol. Con eso la unión metía
  // el nivel por la segunda puerta y ampliaba todo endpoint cuya regla
  // heredada fuera más estricta que esa base —nueve endpoints del centro de
  // precios, de dos roles administradores a cualquier AGENTE—. Lo encontró
  // una prueba del centro de precios, no yo.
  //
  // Que esto diga SOLO_LEGADO es la prueba de que la unión suma funciones y
  // no reabre el nivel.
  const r = await call("/t/solo-admin", admin);
  assert.equal(r.status, 200, "el administrador no puede perder la escritura");
  const filas = medicion("ANULAR", "CORPORATE_ADMIN");
  assert.deepEqual(filas.map(f => f.decided_by), ["SOLO_LEGADO"],
    "sin función configurada, un administrador entra por la puerta heredada");
});

test("AMBOS aparece cuando la función está de verdad concedida", async () => {
  // El caso que sí debe dar AMBOS: la misma persona con la función encima.
  // Es el estado que hay que alcanzar antes de poder cerrar la puerta del
  // nivel sin quitarle el acceso a nadie.
  const fn = db.prepare(
    "INSERT INTO functions (code,name,description,area) VALUES ('EJES_ANULA','Anula prueba','','OPERACIONES')")
    .run().lastInsertRowid;
  const permId = db.prepare("SELECT id FROM permissions WHERE module_code=? AND action='ANULAR'")
                   .get(MOD).id;
  db.prepare("INSERT INTO function_permissions (function_id,permission_id) VALUES (?,?)")
    .run(fn, permId);
  const u = usuario("ej_admin_fn", "CORPORATE_ADMIN");
  db.prepare("INSERT INTO user_functions (user_id,function_id,granted,valid_from) VALUES (?,?,1,'2000-01-01')")
    .run(u.id, fn);

  assert.equal((await call("/t/solo-admin", u)).status, 200);
  const filas = db.prepare(
    `SELECT decided_by FROM permission_axis_usage
      WHERE module_code=? AND action='ANULAR' AND role='CORPORATE_ADMIN'`).all(MOD);
  assert.ok(filas.some(f => f.decided_by === "AMBOS"),
    "con la función concedida los dos ejes coinciden");
});

// ─── La capacidad nueva, funcionando ─────────────────────────────────────────

test("una función concedida abre una puerta que el nivel cerraba", async () => {
  // Esto es lo que el dueño pidió y lo que no pasaba: AGENTE es nivel 40,
  // muy por debajo del 65 que exige la ruta. Entra porque su cargo le trae
  // la función que concede APROBAR.
  const r = await call("/t/aprobar", agenteConFuncion);
  assert.equal(r.status, 200,
    `la función concede APROBAR y la ruta respondió ${r.status}: ${JSON.stringify(r.body)}`);

  const filas = medicion("APROBAR", "AGENTE");
  assert.ok(filas.some(f => f.decided_by === "SOLO_FUNCION"),
    "debe quedar registrado que entró por la función y no por el nivel");
});

test("sin función y sin nivel, se niega", async () => {
  const r = await call("/t/aprobar", agenteSinNada);
  assert.equal(r.status, 403);
});

test("el mensaje de negación nombra las DOS puertas", async () => {
  // Quien lea el registro tiene que poder decidir si le falta la función o
  // le falta el nivel. Un "permisos insuficientes" obliga a adivinar, y
  // adivinar en permisos termina en conceder de más.
  const r = await call("/t/aprobar", agenteSinNada);
  assert.match(r.body.error, new RegExp(`${MOD}\\.APROBAR`),
    "debe nombrar el permiso que falta");
  assert.match(r.body.error, /nivel>=65/,
    "debe nombrar la regla heredada que tampoco se cumple");
});

test("sin autenticar responde 401, no 403", async () => {
  // 403 dice "te identifiqué y no puedes". Con la cookie ausente eso es
  // falso, y mandar a alguien a pedir permisos cuando lo que le falta es
  // iniciar sesión hace perder el día a dos personas.
  const r = await call("/t/aprobar", null);
  assert.equal(r.status, 401);
});

// ─── La medición no miente ───────────────────────────────────────────────────

test("la negación por ambos ejes también se registra", async () => {
  await call("/t/solo-admin", agenteSinNada);
  const filas = medicion("ANULAR", "AGENTE");
  assert.ok(filas.some(f => f.decided_by === "NINGUNO"),
    "un permiso mal configurado y un intento de acceso se distinguen por esto");
});

test("repetir la misma petición suma, no duplica filas", async () => {
  const antes = medicion("APROBAR", "COMPLIANCE");
  const hitsAntes = antes.find(f => f.decided_by === "SOLO_LEGADO").hits;
  await call("/t/aprobar", compliance);
  await call("/t/aprobar", compliance);
  const despues = medicion("APROBAR", "COMPLIANCE");
  assert.equal(despues.length, antes.length, "no debe crear filas nuevas");
  assert.equal(despues.find(f => f.decided_by === "SOLO_LEGADO").hits, hitsAntes + 2);
});

test("el informe separa lo que se rompe de lo que ya es seguro migrar", async () => {
  await call("/t/aprobar", compliance);
  await call("/t/solo-admin", admin);
  const inf = permissionAxisReport();

  assert.ok(inf.soloLegado.some(f => f.module_code === MOD && f.role === "COMPLIANCE"),
    "soloLegado es la lista de a quién se le quita el acceso al cerrar");
  assert.ok(inf.soloFuncion.some(f => f.module_code === MOD && f.role === "AGENTE"),
    "soloFuncion es la capacidad nueva, en uso");

  // APROBAR tiene filas SOLO_LEGADO y SOLO_FUNCION, así que NO es migrable
  // todavía por mucho que también tenga coincidencias.
  assert.ok(!inf.migrables.includes(`${MOD}.APROBAR`),
    "un endpoint con discrepancia no puede figurar como migrable");
});

test("un endpoint con acceso solo por la puerta heredada NO es migrable", async () => {
  // La prueba que me corrigió el criterio. Yo esperaba que /t/solo-admin
  // saliera migrable porque el administrador entra y nadie más. Pero entra
  // POR EL NIVEL, sin función: cerrar esa puerta lo dejaría afuera.
  //
  // Un endpoint es migrable cuando quien entra lo hace por la función. Que
  // "solo entren los administradores" no alcanza: hay que haberles dado la
  // función. Si esto hubiera dicho migrable, la migración habría dejado sin
  // escribir en el centro de precios a los dos únicos roles que podían.
  await call("/t/solo-admin", admin);
  assert.ok(!permissionAxisReport().migrables.includes(`${MOD}.ANULAR`),
    "quien entra solo por el nivel se queda afuera al cerrar esa puerta");
});

test("la lista de migrables no inventa: con solo negaciones no hay nada que migrar", async () => {
  // NINGUNO no es discrepancia —los dos ejes concuerdan en negar— pero
  // tampoco es permiso para migrar: nadie ha ejercido el endpoint. Migrar
  // sobre cero uso es migrar a ciegas con cara de tener datos.
  const inf = permissionAxisReport();
  for (const clave of inf.migrables) {
    const filas = inf.filas.filter(f => `${f.module_code}.${f.action}` === clave);
    assert.ok(filas.some(f => f.decided_by === "AMBOS"),
      `${clave} figura como migrable sin una sola entrada por los dos ejes`);
  }
});
