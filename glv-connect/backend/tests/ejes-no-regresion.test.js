"use strict";
// No regresión de la migración de ejes, derivada del código.
//
// POR QUÉ NO ESTÁ ESCRITA A MANO
//
// La migración de GOS-24 tocó dieciocho archivos y 180 endpoints. Escribir a
// mano "el nivel 45 conserva el acceso" ciento ochenta veces produce un
// archivo que nadie relee y que se desincroniza el primer día que alguien
// cambia un nivel: la prueba seguiría verde probando el nivel viejo.
//
// Así que las reglas se LEEN del código. Cada `requirePermOrLevel(modulo,
// accion, legado)` de cada ruta se extrae y se verifica contra la resolución
// de permisos real. Si alguien cambia un nivel, esta prueba lo prueba con el
// nivel nuevo sin que haya que tocarla. Si alguien agrega una guarda, queda
// cubierta sola.
//
// QUÉ FIJA, PARA CADA GUARDA
//
//   1. Un rol que alcanza la regla heredada sigue pasando. Es la promesa de
//      la migración: nadie pierde lo que tenía.
//   2. Un rol que NO la alcanza, pero tiene la función concedida, pasa. Es la
//      capacidad que el dueño pidió y que antes no existía.
//   3. Un rol que no alcanza ni tiene función, no pasa. La unión suma dos
//      puertas, no abre una tercera.
//
// Lo que esto NO prueba es el cableado HTTP de cada endpoint —que la guarda
// esté puesta en la ruta correcta—. Eso lo cubren las pruebas por módulo.
// Esto prueba que la REGLA de cada guarda es la que se quería.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-noreg";

const db = require("../db/database");
const { canByEither } = require("../services/permissionAccess");
const { ROLE_LEVEL } = require("../middleware/rbac");

// ─── Extracción de las guardas desde el código ──────────────────────────────

function guardas() {
  const dir = path.join(__dirname, "..", "routes");
  const out = [];
  for (const archivo of fs.readdirSync(dir).filter(n => n.endsWith(".js"))) {
    const texto = fs.readFileSync(path.join(dir, archivo), "utf8");
    const porConstante = (texto.match(/const M\s*=\s*"([^"]+)"/) || [])[1];

    // Nivel numérico: requirePermOrLevel("mod", "ACCION", 45)
    for (const m of texto.matchAll(
      /requirePermOrLevel\(\s*(?:"([^"]+)"|M)\s*,\s*"([^"]+)"\s*,\s*(\d+)\s*\)/g)) {
      out.push({ archivo, modulo: m[1] || porConstante, accion: m[2],
                 legado: Number(m[3]), tipo: "nivel" });
    }
    // Lista de roles: requirePermOrLevel("mod", "ACCION", ADMINS)
    for (const m of texto.matchAll(
      /requirePermOrLevel\(\s*(?:"([^"]+)"|M)\s*,\s*"([^"]+)"\s*,\s*([A-Z_]+)\s*\)/g)) {
      out.push({ archivo, modulo: m[1] || porConstante, accion: m[2],
                 legado: m[3], tipo: "roles" });
    }
    // Las comprobaciones dentro de los handlers cuentan igual.
    for (const m of texto.matchAll(
      /canByEither\([^,]+,\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*(\d+)\s*\)/g)) {
      out.push({ archivo, modulo: m[1], accion: m[2],
                 legado: Number(m[3]), tipo: "nivel" });
    }
  }
  return out;
}

const TODAS = guardas();

// ─── Usuarios de prueba, uno por nivel que haga falta ───────────────────────

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
let seq = 0;

function usuario(role, positionId = null) {
  const username = `nr_${++seq}`;
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,position_id,organization_id)
              VALUES (?,'x',?,?,?,1,?,?)`)
    .run(username, role, username, `${username}@t.local`, positionId, ORG);
  return db.prepare("SELECT id, username, role, position_id FROM users WHERE username = ?")
           .get(username);
}

// El rol de menor nivel que alcanza un nivel dado, para no probar siempre con
// SUPER_ADMIN, que pasaría por cualquier cosa y no probaría nada.
function rolQueAlcanza(nivel) {
  return Object.entries(ROLE_LEVEL)
    .filter(([r, l]) => l >= nivel && r !== "SUPER_ADMIN")
    .sort((a, b) => a[1] - b[1])[0]?.[0];
}
function rolQueNoAlcanza(nivel) {
  return Object.entries(ROLE_LEVEL)
    .filter(([, l]) => l < nivel)
    .sort((a, b) => b[1] - a[1])[0]?.[0];
}

// Un cargo que concede exactamente una acción de un módulo. Es lo que haría
// el super usuario para dar "lo justo".
const cargos = new Map();
function cargoCon(modulo, accion) {
  const clave = `${modulo}.${accion}`;
  if (cargos.has(clave)) return cargos.get(clave);

  const perm = db.prepare("SELECT id FROM permissions WHERE module_code=? AND action=?")
                 .get(modulo, accion);
  if (!perm) { cargos.set(clave, null); return null; }

  const fn = db.prepare(
    "INSERT INTO functions (code,name,description,area) VALUES (?,?,'','OPERACIONES')")
    .run(`NR_${clave.replace(/[^A-Z_]/gi, "_").toUpperCase()}`, `NR ${clave}`).lastInsertRowid;
  db.prepare("INSERT INTO function_permissions (function_id,permission_id) VALUES (?,?)")
    .run(fn, perm.id);
  const pos = db.prepare("INSERT INTO positions (code,name,active) VALUES (?,?,1)")
                .run(`NR_POS_${fn}`, `NR cargo ${clave}`).lastInsertRowid;
  db.prepare("INSERT INTO position_functions (position_id,function_id) VALUES (?,?)")
    .run(pos, fn);
  db.prepare("INSERT OR IGNORE INTO position_modules (position_id,module_code) VALUES (?,?)")
    .run(pos, modulo);
  cargos.set(clave, pos);
  return pos;
}

// ─── Que haya algo que probar ───────────────────────────────────────────────

test("se extrajeron las guardas del código, y son muchas", () => {
  // Si la extracción se rompe —alguien cambia el nombre del middleware, o el
  // formato— esta prueba quedaría verde probando cero guardas. Sería la peor
  // clase de prueba: la que dice que todo está bien porque no miró nada.
  assert.ok(TODAS.length >= 40,
    `solo se extrajeron ${TODAS.length} guardas; la extracción está rota`);

  const archivos = new Set(TODAS.map(g => g.archivo));
  assert.ok(archivos.size >= 15,
    `solo ${archivos.size} archivos con guardas migradas; se esperaban al menos 15`);

  for (const g of TODAS) {
    assert.ok(g.modulo, `guarda sin módulo resuelto en ${g.archivo}: ${g.accion}`);
  }
});

// ─── 1. Nadie pierde lo que tenía ───────────────────────────────────────────

test("todo rol que alcanzaba la regla heredada sigue pasando", () => {
  const roto = [];
  for (const g of TODAS.filter(x => x.tipo === "nivel")) {
    const role = rolQueAlcanza(g.legado);
    if (!role) continue;   // nivel por encima de todo rol salvo SUPER_ADMIN
    const u = usuario(role);
    if (!canByEither(u, g.modulo, g.accion, g.legado).ok) {
      roto.push(`${g.archivo} ${g.modulo}.${g.accion} nivel>=${g.legado}: ${role} quedó afuera`);
    }
  }
  assert.deepEqual(roto, [],
    "la migración le quitó acceso a roles que ya lo tenían");
});

test("la decisión por nivel queda registrada como SOLO_LEGADO", () => {
  // Si entrara registrando AMBOS sin tener función, el informe diría que el
  // endpoint es migrable y cerrarlo dejaría a esa gente afuera. Ya me pasó
  // una vez con el predicado equivocado; esto lo vigila.
  const g = TODAS.find(x => x.tipo === "nivel" && rolQueAlcanza(x.legado));
  assert.ok(g, "hace falta al menos una guarda por nivel para esta prueba");

  const role = rolQueAlcanza(g.legado);
  const u = usuario(role);
  const r = canByEither(u, g.modulo, g.accion, g.legado);
  assert.equal(r.ok, true);
  assert.equal(r.porFuncion, false,
    "sin función concedida, el eje de funciones no puede estar concediendo");
  assert.equal(r.porLegado, true);
});

// ─── 2. La capacidad nueva ──────────────────────────────────────────────────

test("la función concedida abre toda guarda, por debajo del nivel heredado", () => {
  // Es lo que el dueño pidió: "un super usuario pueda asignarle a un
  // funcionario funciones adicionales". Antes de GOS-24 esto fallaba en 180
  // endpoints en silencio.
  const cerrado = [];
  for (const g of TODAS.filter(x => x.tipo === "nivel")) {
    const role = rolQueNoAlcanza(g.legado);
    if (!role) continue;   // nivel 20: no hay rol por debajo
    const pos = cargoCon(g.modulo, g.accion);
    if (pos === null) continue;   // sin permiso declarado: ya lo cubre otra prueba

    const u = usuario(role, pos);
    const r = canByEither(u, g.modulo, g.accion, g.legado);
    if (!r.ok) {
      cerrado.push(`${g.archivo} ${g.modulo}.${g.accion}: ${role} con la función no entró`);
    } else if (!r.porFuncion) {
      cerrado.push(`${g.archivo} ${g.modulo}.${g.accion}: entró, pero no por la función`);
    }
  }
  assert.deepEqual(cerrado, [],
    "conceder la función no surte efecto en estas guardas");
});

test("la función también abre las guardas por lista de roles", () => {
  const cerrado = [];
  for (const g of TODAS.filter(x => x.tipo === "roles")) {
    const pos = cargoCon(g.modulo, g.accion);
    if (pos === null) continue;
    // AGENTE no está en ninguna lista de administradores.
    const u = usuario("AGENTE", pos);
    const r = canByEither(u, g.modulo, g.accion, ["SUPER_ADMIN", "CORPORATE_ADMIN"]);
    if (!r.ok || !r.porFuncion) {
      cerrado.push(`${g.archivo} ${g.modulo}.${g.accion}`);
    }
  }
  assert.deepEqual(cerrado, [],
    "con lista de roles, la función concedida debe abrir igual");
});

// ─── 3. No se abre una tercera puerta ───────────────────────────────────────

test("sin nivel y sin función, ninguna guarda concede", () => {
  // La prueba que detecta el defecto que yo mismo introduje: usar `userCan`
  // en lugar de la concesión explícita metía el nivel por la segunda puerta y
  // ampliaba las guardas más estrictas que la base derivada del rol.
  //
  // CLIENT es nivel 20 y no tiene cargo ni funciones. Solo debería pasar las
  // guardas cuya regla heredada sea 20 o menos.
  const abiertas = [];
  for (const g of TODAS.filter(x => x.tipo === "nivel" && x.legado > 20)) {
    const u = usuario("CLIENT");
    if (canByEither(u, g.modulo, g.accion, g.legado).ok) {
      abiertas.push(`${g.archivo} ${g.modulo}.${g.accion} nivel>=${g.legado}`);
    }
  }
  assert.deepEqual(abiertas, [],
    "un rol sin nivel ni función entró: la unión está abriendo de más");
});

test("una función revocada no concede, aunque el cargo la traiga", () => {
  // La revocación explícita tiene que ganarle al cargo. Si no, quitarle una
  // función a alguien exigiría quitarle el cargo entero, y eso le quitaría
  // además todo lo demás que el cargo le da.
  const g = TODAS.find(x => x.tipo === "nivel" && x.legado > 20
                            && cargoCon(x.modulo, x.accion) !== null);
  assert.ok(g, "hace falta una guarda con permiso declarado");

  const pos = cargoCon(g.modulo, g.accion);
  const u = usuario(rolQueNoAlcanza(g.legado), pos);
  assert.equal(canByEither(u, g.modulo, g.accion, g.legado).ok, true,
    "antes de revocar debería poder");

  const fnId = db.prepare("SELECT function_id FROM position_functions WHERE position_id=?")
                 .get(pos).function_id;
  db.prepare("INSERT INTO user_functions (user_id,function_id,granted,valid_from) VALUES (?,?,0,'2000-01-01')")
    .run(u.id, fnId);

  assert.equal(canByEither(u, g.modulo, g.accion, g.legado).ok, false,
    "la revocación explícita no tuvo efecto");
});

// ─── El inventario, para que se vea lo que se migró ─────────────────────────

test("inventario de guardas migradas por archivo", () => {
  const porArchivo = {};
  for (const g of TODAS) porArchivo[g.archivo] = (porArchivo[g.archivo] || 0) + 1;
  const lineas = Object.entries(porArchivo).sort((a, b) => b[1] - a[1])
    .map(([a, n]) => `  ${a.padEnd(26)} ${n}`);
  console.error(`[ejes] ${TODAS.length} guardas en ${Object.keys(porArchivo).length} ` +
    `archivos:\n${lineas.join("\n")}`);
  assert.ok(TODAS.length > 0);
});
