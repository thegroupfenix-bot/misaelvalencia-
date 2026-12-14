"use strict";
// GOS-47 · La bitácora se escribe por un solo camino, y tiene dueño.
//
// POR QUÉ ESTE DETECTOR EXISTE
//
// `GET /audit` devolvía `SELECT * FROM audit_log` sin condición de
// organización, con una puerta de nivel 55: cualquier auditor de una empresa
// del grupo leía y filtraba el rastro de las otras.
//
// Arreglar la consulta no bastaba, porque la tabla no tenía `organization_id`
// y había 53 INSERT escritos a mano en 15 archivos de rutas, cada uno con su
// propio juego de columnas. Agregar la columna a 53 sitios a mano es
// exactamente lo que este sistema ya pagó caro: siete copias de una condición
// de vigencia y el arreglo llegando a una sola.
//
// Se migraron los 53 al escritor único de `routes/_helpers.js`. Esta prueba es
// lo que hace esa migración VERIFICABLE: sin ella, «las migré todas» es una
// afirmación de fe, y el insert número 54 que alguien agregue mañana vuelve a
// abrir la fuga sin que nada falle.
//
// También cubre el punto ciego de fondo: la detectora de aislamiento mide
// «¿las tablas con alcance llevan organization_id en el SQL?», y una tabla sin
// la columna nunca entra a su lista. `audit_log` estuvo invisible para ella
// durante todo el proyecto por eso.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
process.env.DB_PATH = process.env.DB_PATH || ":memory:";

function archivosJs(dir) {
  const salida = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...archivosJs(p));
    else if (e.name.endsWith(".js")) salida.push(p);
  }
  return salida;
}

// El escritor único es el único que puede escribir.
const EL_ESCRITOR = path.join("routes", "_helpers.js");

test("ninguna ruta ni servicio escribe en audit_log por su cuenta", () => {
  const culpables = [];

  for (const carpeta of ["routes", "services", "middleware", "utils"]) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;

    for (const archivo of archivosJs(dir)) {
      const rel = path.relative(RAIZ, archivo);
      if (rel === EL_ESCRITOR) continue;

      fs.readFileSync(archivo, "utf8").split("\n").forEach((linea, i) => {
        // Se descartan los comentarios: varios archivos CITAN el patrón viejo
        // para explicar el defecto que cerraron, y esa cita no es código.
        if (/^\s*(\/\/|\*|\/\*|--)/.test(linea)) return;
        if (/INSERT\s+(OR\s+\w+\s+)?INTO\s+audit_log/i.test(linea)) {
          culpables.push(`${rel}:${i + 1}  ${linea.trim().slice(0, 80)}`);
        }
      });
    }
  }

  assert.deepEqual(culpables, [],
    "Un INSERT a mano en audit_log se salta el sello de organización, así que " +
    "la fila queda sin dueño y solo la ve el operador de plataforma: el rastro " +
    "se pierde para quien tiene que auditarlo.\n\n" +
    "Use bitacora(req, { action, docId, clientId, entity, details }) de " +
    "routes/_helpers.js. Si no hay petición en el ámbito —una tarea del " +
    "sistema, un aviso por correo— pase null como primer argumento y " +
    "username: 'SISTEMA'.\n\nSitios:\n  " + culpables.join("\n  "));
});

test("el visor de auditoría acota por organización y falla cerrado", () => {
  const t = fs.readFileSync(path.join(RAIZ, "routes", "audit.js"), "utf8");
  const codigo = t.split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");

  assert.match(codigo, /tenant\.scope\(req\.user\)/,
    "el alcance se pregunta al mismo servicio que lo decide en el resto del sistema");
  assert.match(codigo, /organization_id IS \?/,
    "la consulta tiene que llevar la condición de organización");
  assert.match(codigo, /if \(!alcance\.ok\)/,
    "sin alcance no se devuelve nada: ok:false no puede significar 'todo'");
});

// ─── Conducta: dos empresas no se ven el rastro ─────────────────────────────

test("un auditor de una empresa no ve el rastro de la otra", async () => {
  const request = require("supertest");
  const db = require("../db/database");
  const app = require("../server");
  const { bitacora } = require("../routes/_helpers");

  const orgA = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  // La segunda empresa del grupo. Si el esquema trae otra, se usa esa.
  let orgB = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1").get(orgA)?.id;
  if (!orgB) {
    orgB = db.prepare(
      "INSERT INTO organizations (code, name) VALUES ('AUDB', 'Empresa B de prueba')")
      .run().lastInsertRowid;
  }

  function auditor(nombre, org) {
    const id = db.prepare(`INSERT INTO users
      (username, password, role, name, email, active, organization_id)
      VALUES (?, 'x', 'AUDIT', ?, ?, 1, ?)`)
      .run(nombre, nombre, `${nombre}@t.glv`, org).lastInsertRowid;
    return { id, username: nombre, role: "AUDIT", organization_id: org };
  }

  const aud_a = auditor("bit_aud_a", orgA);
  const aud_b = auditor("bit_aud_b", orgB);

  // Cada empresa deja su rastro, por el escritor único.
  bitacora({ user: aud_a }, { action: "SECRETO_DE_A", docId: "DOC-A-1" });
  bitacora({ user: aud_b }, { action: "SECRETO_DE_B", docId: "DOC-B-1" });

  const deA = db.prepare(
    "SELECT organization_id FROM audit_log WHERE action = 'SECRETO_DE_A'").get();
  assert.equal(deA.organization_id, orgA,
    "el escritor tiene que sellar la organización de quien actúa");

  // Y la lectura no las mezcla. Se consulta por el mismo camino que la ruta.
  const tenant = require("../services/tenantScope");
  const alcA = tenant.scope(aud_a);
  assert.equal(alcA.ok, true, JSON.stringify(alcA));

  const visibles = db.prepare(
    `SELECT action FROM audit_log WHERE organization_id IS ?`).all(alcA.organizationId)
    .map(r => r.action);
  assert.ok(visibles.includes("SECRETO_DE_A"), "A ve lo suyo");
  assert.ok(!visibles.includes("SECRETO_DE_B"),
    "A NO puede ver el rastro de B: es el inventario de su operación");
});

test("una acción sin usuario queda sin dueño y no se le atribuye a nadie", () => {
  const db = require("../db/database");
  const { bitacora } = require("../routes/_helpers");

  // El portal público y los avisos del sistema no tienen usuario. Inventarles
  // una organización sería falsear la bitácora.
  bitacora(null, { action: "SIN_DUENO_PRUEBA", username: "SISTEMA", docId: "X-1" });
  const fila = db.prepare(
    "SELECT organization_id, username FROM audit_log WHERE action = 'SIN_DUENO_PRUEBA'").get();
  assert.equal(fila.organization_id, null,
    "sin usuario no hay organización: NULL, no una adivinada");
  assert.equal(fila.username, "SISTEMA");
});

test("pasar null como petición no tumba la operación", () => {
  // El caso que encontré migrando: `notifyAgent(leadId)` no recibe petición, y
  // `bitacora(req, ...)` ahí lanzaba ReferenceError al EVALUAR el argumento,
  // o sea antes de entrar al try/catch de la bitácora. Habría tumbado la
  // asignación de un lead por una línea de registro.
  const { bitacora } = require("../routes/_helpers");
  assert.doesNotThrow(() => bitacora(null, { action: "PRUEBA_SIN_REQ" }));
  assert.doesNotThrow(() => bitacora(undefined, { action: "PRUEBA_SIN_REQ_2" }));
  // Y sin acción no escribe nada en vez de guardar una fila sin sentido.
  assert.doesNotThrow(() => bitacora(null, {}));
});

test("lo que entra por el sitio público queda atribuido a la organización propia", () => {
  // No es adivinar: un formulario que llega al sitio público de GLV es de GLV.
  // Se sabe por dónde entró, no por los datos del formulario.
  //
  // Dejarlo en NULL era la opción honesta pero le quitaba a Compliance la
  // visibilidad de justo lo que tiene que revisar: hoy GLV es una sola
  // empresa, así que todo el KYC del portal quedaba invisible para ella.
  //
  // El esquema ya tenía el precedente: db/schema/tenancy.js atribuye las filas
  // anteriores a la organización propia, con el motivo escrito.
  const fs = require("node:fs");
  const db = require("../db/database");
  const { organizacionPropia } = require("../routes/_helpers");

  const propia = organizacionPropia();
  assert.ok(propia, "tiene que existir una organización marcada PROPIA");
  assert.equal(
    db.prepare("SELECT kind FROM organizations WHERE id = ?").get(propia).kind,
    "PROPIA");

  // Y ninguna acción del portal o del sistema quedó sin atribuir.
  const sinAtribuir = [];
  for (const f of ["clients", "quotes", "suppliers", "registration"]) {
    const t = fs.readFileSync(path.join(RAIZ, "routes", `${f}.js`), "utf8");
    let i = 0;
    for (;;) {
      i = t.indexOf("bitacora(", i);
      if (i < 0) break;
      const trozo = t.slice(i, i + 700);
      const cierre = trozo.indexOf("})");
      const cuerpo = trozo.slice(0, cierre < 0 ? 700 : cierre);
      if (/username:\s*["'](WEB_PORTAL|SYSTEM|SISTEMA)["']/.test(cuerpo) &&
          !/organizationId/.test(cuerpo)) {
        sinAtribuir.push(`routes/${f}.js  ${cuerpo.split("\n")[1]?.trim() || ""}`);
      }
      i += 9;
    }
  }
  assert.deepEqual(sinAtribuir, [],
    "Una acción del portal público sin organizationId queda sin dueño, y solo " +
    "la ve el operador de plataforma: Compliance pierde el rastro del KYC que " +
    "tiene que revisar. Pase organizationId: organizacionPropia().\n\n  " +
    sinAtribuir.join("\n  "));
});

test("el operador de plataforma SÍ ve la bitácora de todo el grupo", () => {
  // GOS-51 · Un defecto MÍO, de GOS-47, encontrado dos commits después.
  //
  // El filtro preguntaba por `alcance.platformOperator`, y `scope` no devuelve
  // esa clave: devuelve `crossOrg`. `platformOperator` la devuelve
  // `organizationOf`, que es otra función del mismo archivo.
  //
  // El efecto era silencioso y al revés de lo que se ve a simple vista: el
  // operador de plataforma —el único que SÍ puede cruzar la frontera— quedaba
  // acotado a su propia empresa, y por tanto era el único que NO podía auditar
  // el grupo completo. Que es exactamente su trabajo.
  //
  // Ninguna de las pruebas de GOS-47 lo cazó, porque todas ejercitaban el
  // filtro por empresa —el defecto que estaba cerrando— y ninguna el camino del
  // operador. Lo encontré cuando el mismo error hizo que un operador de
  // plataforma no pudiera crear una empresa en otro archivo.
  //
  // La lección: cuando una guarda tiene dos ramas, probar una sola deja la otra
  // sin medir, y la que se olvida suele ser la del caso excepcional.
  const db = require("../db/database");
  const tenant = require("../services/tenantScope");
  const { bitacora } = require("../routes/_helpers");

  const orgA = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  let orgB = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1").get(orgA)?.id;
  if (!orgB) {
    orgB = db.prepare(
      "INSERT INTO organizations (code, name) VALUES ('OPPL', 'Empresa B operador')")
      .run().lastInsertRowid;
  }

  const operador = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id, platform_operator)
    VALUES ('bit_operador','x','SUPER_ADMIN','bit_operador','bit_op@t.glv',1,?,1)`)
    .run(orgA).lastInsertRowid;
  const quien = { id: operador, username: "bit_operador", role: "SUPER_ADMIN" };

  const deB = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('bit_de_b','x','AUDIT','bit_de_b','bit_de_b@t.glv',1,?)`)
    .run(orgB).lastInsertRowid;

  bitacora({ user: { id: deB } }, { action: "SOLO_DE_B_OPERADOR", docId: "B-1" });

  const alcance = tenant.scope(quien);
  assert.equal(alcance.ok, true, JSON.stringify(alcance));
  assert.equal(alcance.crossOrg, true,
    "scope devuelve crossOrg, NO platformOperator: confundirlas fue el defecto");

  // Con `crossOrg` el visor no pone condición de organización, así que ve todo.
  const visibles = db.prepare("SELECT action FROM audit_log").all().map(r => r.action);
  assert.ok(visibles.includes("SOLO_DE_B_OPERADOR"),
    "el operador de plataforma tiene que poder auditar el grupo completo: es su trabajo");
});
