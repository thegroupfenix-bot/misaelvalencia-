"use strict";
// GOS-69 · La columna `permissions.resource` por fin se usa.
//
// EL DEFECTO, QUE LA COLA DE TRABAJO LLAMÓ «LA CAUSA DE FONDO»
//
// `permissions` tiene tres columnas: `module_code`, `resource` y `action`.
// `resource` valía '*' en las 245 filas, sin excepción. Estaba puesta y nadie la
// leía: el resolvedor armaba `modulo.accion` y la descartaba.
//
// El efecto no era cosmético. Cinco guardas de `clients` —archivar un
// expediente, vincular empresas entre sí, agregar tipos de documento al catálogo
// y el borrado permanente— se quedaron en el eje de NIVEL porque migrarlas al
// eje de funciones habría concedido de más: `clients.CREAR` era un permiso solo,
// así que concederlo para dar de alta un cliente daba también el catálogo que
// afecta a todos.
//
// El dueño pidió que un super usuario pudiera sumarle funciones a un
// funcionario. Esas cinco no se le podían sumar a nadie sin abrir el resto.
//
// LAS DOS PROPIEDADES QUE ESTE ARCHIVO PROTEGE
//
//   1. HOY NO CAMBIA NADA PARA NADIE. Las filas por recurso existen pero nadie
//      las tiene concedidas, así que las cinco guardas deciden por el nivel
//      exactamente como decidían.
//
//   2. UN PERMISO CON RECURSO '*' NO SATISFACE UNA PUERTA POR RECURSO. Si lo
//      hiciera, cualquiera que hoy tenga `clients.CREAR` ganaría la puerta de
//      nivel 90 del catálogo el día de la migración, sin que nadie se lo
//      concediera. Un permiso otorgado ANTES de que los recursos existieran no
//      puede presumirse otorgado sobre un recurso que nadie había declarado.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-recursos";

const db = require("../db/database");
const pa = require("../services/permissionAccess");

// ─── La forma de la clave ───────────────────────────────────────────────────

test("la clave de un permiso con recurso '*' es la de siempre", () => {
  // Es lo que garantiza que las 245 filas actuales no cambien de clave. Si esto
  // cambiara, cada permiso concedido en el sistema se volvería otro.
  assert.equal(pa.clave("clients", "CREAR"), "clients.CREAR");
  assert.equal(pa.clave("clients", "CREAR", "*"), "clients.CREAR");
  assert.equal(pa.clave("clients", "CREAR", null), "clients.CREAR");
  // Y la acción se normaliza a mayúsculas, como antes.
  assert.equal(pa.clave("clients", "crear"), "clients.CREAR");
});

test("la clave con recurso concreto es DISTINTA, y eso es el punto", () => {
  assert.equal(pa.clave("clients", "CREAR", "catalogo"), "clients.CREAR.catalogo");
  assert.equal(pa.clave("clients", "CREAR", "vinculo"), "clients.CREAR.vinculo");
  assert.notEqual(pa.clave("clients", "CREAR", "catalogo"),
                  pa.clave("clients", "CREAR", "vinculo"));
  assert.notEqual(pa.clave("clients", "CREAR", "catalogo"),
                  pa.clave("clients", "CREAR"));
});

// ─── Los permisos por recurso existen en la base ────────────────────────────

test("las cinco guardas tienen su permiso por recurso declarado", () => {
  const filas = db.prepare(
    "SELECT module_code, resource, action FROM permissions WHERE resource != '*'").all();
  const claves = filas.map(f => `${f.module_code}.${f.action}@${f.resource}`).sort();
  assert.deepEqual(claves, [
    "clients.ARCHIVAR@expediente",
    "clients.BORRAR@expediente",
    "clients.BORRAR@vinculo",
    "clients.CREAR@catalogo",
    "clients.CREAR@vinculo",
  ]);
  // Y cada uno dice qué es, porque es lo que el super usuario lee al conceder.
  for (const f of filas) {
    const d = db.prepare(
      `SELECT description FROM permissions
        WHERE module_code = ? AND resource = ? AND action = ?`)
      .get(f.module_code, f.resource, f.action).description;
    assert.ok(d && d.length > 20,
      `${f.module_code}.${f.action} sobre ${f.resource} no dice qué concede`);
  }
});

test("las 245 filas de siempre siguen en '*'", () => {
  // Nada se migró de '*' a un recurso: las cinco filas nuevas se AGREGARON.
  // Migrar una habría cambiado la clave de un permiso ya concedido.
  const enEstrella = db.prepare(
    "SELECT COUNT(*) n FROM permissions WHERE resource = '*'").get().n;
  assert.ok(enEstrella >= 245,
    `solo ${enEstrella} filas en '*': alguna se migró y eso cambiaría la clave ` +
    `de un permiso que alguien ya tiene concedido`);
});

// ─── La conducta, por HTTP ──────────────────────────────────────────────────

let seq = 0;
function usuario(nombre, rol) {
  const glv = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, glv)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

// Conceder una función con exactamente un permiso, al usuario.
function conFuncion(user, { module_code, action, resource = "*" }) {
  const perm = db.prepare(
    `SELECT id FROM permissions
      WHERE module_code = ? AND action = ? AND resource = ?`)
    .get(module_code, action, resource);
  assert.ok(perm, `no existe el permiso ${module_code}.${action} sobre ${resource}`);

  const fn = db.prepare(
    `INSERT INTO functions (code, name, description, active)
     VALUES (?,?,?,1)`).run(
    `FN_PRUEBA_${++seq}`, `Prueba ${seq}`,
    `Concede ${module_code}.${action} sobre ${resource}`).lastInsertRowid;
  db.prepare("INSERT INTO function_permissions (function_id, permission_id) VALUES (?,?)")
    .run(fn, perm.id);
  db.prepare(`INSERT INTO user_functions (user_id, function_id, granted, valid_from)
    VALUES (?,?,1,date('now','-1 day'))`).run(user.id, fn);
  return fn;
}

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/clients", require("../routes/clients"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("UN PERMISO '*' NO ABRE LA PUERTA POR RECURSO", async () => {
  // ESTA ES LA PRUEBA QUE IMPORTA DE TODO EL ARCHIVO
  //
  // Si `clients.CREAR` con recurso '*' abriera el catálogo de tipos de
  // documento —nivel 90—, entonces cualquiera que ya tenga esa función ganaría
  // esa puerta el día de la migración, sin que nadie se lo concediera. Eso es la
  // escalada que esto viene a evitar.
  const agente = usuario("rec_agente", "AGENTE");
  conFuncion(agente, { module_code: "clients", action: "CREAR", resource: "*" });

  // Tiene `clients.CREAR` concedido explícitamente.
  assert.ok(pa.grantedFunctionPermissions(agente).has("clients.CREAR"),
    "el arnés tiene que haberle concedido clients.CREAR, o la prueba no mide nada");

  // Y NO pasa la puerta del catálogo, que pide el recurso.
  const r = await call("POST", "/clients/catalog/document-types", agente,
    { code: "INVENTADO", label: "Tipo inventado" });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  // Y el mensaje nombra el RECURSO: si dijera solo «falta clients.CREAR»,
  // alguien que lo tiene se quedaría buscando qué le falta.
  assert.match(r.body.error, /sobre catalogo/);
});

test("el permiso POR RECURSO sí la abre, y solo esa", async () => {
  const auxiliar = usuario("rec_aux", "AGENTE");
  conFuncion(auxiliar, { module_code: "clients", action: "CREAR",
                         resource: "catalogo" });

  // Pasa la puerta del catálogo aunque su nivel sea 40 y la puerta pida 90:
  // eso es el eje aditivo haciendo lo que el dueño pidió.
  const r = await call("POST", "/clients/catalog/document-types", auxiliar,
    { code: "PRUEBA_REC", label: "Tipo de prueba por recurso" });
  assert.notEqual(r.status, 403,
    `la función por recurso tiene que abrir su propia puerta; dio ${r.status}: ` +
    JSON.stringify(r.body));

  // Y NO gana ninguna otra: el vínculo entre empresas es otro recurso.
  const otra = await call("POST", "/clients/1/relationships", auxiliar,
    { related_client_id: 2, relationship_type: "MATRIZ" });
  assert.equal(otra.status, 403,
    "conceder el catálogo no puede conceder vincular empresas");
  assert.match(otra.body.error, /sobre vinculo/);

  // NI EL VERBO SIN RECURSO, Y ACÁ MI PRIMERA ASERCIÓN ESTABA MAL
  //
  // Escribí que `POST /clients` tenía que dar 403 y dio 201. No era un defecto:
  // la puerta del alta es `clients.CREAR` con nivel 40, y este usuario es
  // AGENTE, que ES nivel 40. Pasó por el eje de NIVEL, no por el permiso.
  //
  // Lo que de verdad hay que afirmar es la propiedad, no el resultado HTTP que
  // el nivel ya decide: tener `clients.CREAR.catalogo` NO pone
  // `clients.CREAR` en el conjunto de permisos concedidos.
  const concedidos = pa.grantedFunctionPermissions(auxiliar);
  assert.ok(concedidos.has("clients.CREAR.catalogo"),
    "tiene que tener el permiso por recurso");
  assert.ok(!concedidos.has("clients.CREAR"),
    "y NO el verbo sin recurso: el permiso sobre `catalogo` no es el permiso " +
    "sobre todo el módulo. Si lo fuera, conceder el catálogo daría de paso el " +
    "alta de clientes a quien no llegue por nivel.");
});

test("por NIVEL se pasa exactamente como antes", async () => {
  // La mitad que garantiza que nadie pierda acceso. Las cinco guardas
  // conservaron su nivel exacto: 75 archivar y vincular, 90 catálogo, 100
  // borrar.
  const direccion = usuario("rec_dir", "SUPER_ADMIN");
  const r = await call("POST", "/clients/catalog/document-types", direccion,
    { code: "PRUEBA_NIVEL", label: "Tipo por nivel" });
  assert.notEqual(r.status, 403,
    `quien pasaba por nivel tiene que seguir pasando; dio ${r.status}`);
});

test("sin función y sin nivel, sigue cerrada", async () => {
  const operario = usuario("rec_oper", "OPERADOR");
  for (const [metodo, ruta] of [
    ["POST", "/clients/catalog/document-types"],
    ["POST", "/clients/1/relationships"],
    ["PATCH", "/clients/1/archive"],
    ["DELETE", "/clients/1"],
  ]) {
    const r = await call(metodo, ruta, operario, { reason: "x" });
    assert.ok(r.status === 403 || r.status === 401,
      `${metodo} ${ruta} dio ${r.status}`);
  }
});

// ─── La medición distingue las puertas ──────────────────────────────────────

test("el registro de medición no junta dos puertas del mismo verbo", () => {
  // `permission_axis_usage` mide cuál eje decidió cada puerta. Si registrara
  // «clients.CREAR» para la del catálogo y para la del alta, las dos quedarían
  // en la misma fila y se perdería de vista cuál decidió qué, que es lo único
  // que esa tabla sirve para contestar.
  //
  // SE PRUEBA DONDE VIVE LA PROPIEDAD
  //
  // Mi primera versión miraba la tabla después de unas llamadas HTTP y falló
  // por una razón que no era el defecto: dependía de qué puertas hubieran
  // pasado antes en el archivo. La afirmación es sobre `canByEither`, así que
  // se le llama a él.
  const agente = usuario("rec_medir", "AGENTE");
  pa.canByEither(agente, "clients", "CREAR", 40);
  pa.canByEither(agente, "clients", "CREAR", 90, "catalogo");

  const filas = db.prepare(
    `SELECT action, legacy_rule FROM permission_axis_usage
      WHERE module_code = 'clients' AND role = ? AND action LIKE 'CREAR%'`)
    .all(agente.role);
  const acciones = filas.map(f => f.action).sort();

  assert.ok(acciones.includes("CREAR"),
    `el alta de un cliente se mide con el verbo pelado; se midió: ${acciones.join(", ")}`);
  assert.ok(acciones.includes("CREAR@catalogo"),
    `la puerta del catálogo se mide aparte; se midió: ${acciones.join(", ")}`);

  // Y cada una con SU rama heredada: es el dato que dice si una puerta todavía
  // depende del nivel o si ya la decide una función concedida.
  const porAccion = Object.fromEntries(filas.map(f => [f.action, f.legacy_rule]));
  assert.equal(porAccion["CREAR"], "nivel>=40");
  assert.equal(porAccion["CREAR@catalogo"], "nivel>=90");
});

// ─── Lo que NO se puede romper ──────────────────────────────────────────────

test("el conjunto de permisos de un usuario no cambió de forma", () => {
  // Las pruebas de accesos aditivos comparan el conjunto COMPLETO de un
  // usuario. Si las claves hubieran cambiado de forma, todas se pondrían rojas
  // —y peor: cada permiso concedido en producción se volvería otro—.
  const agente = usuario("rec_forma", "AGENTE");
  for (const p of pa.resolveUserPermissions(agente)) {
    assert.match(p, /^[a-z0-9-]+\.[A-Z_]+$/,
      `la clave «${p}» no tiene la forma de siempre: ninguna fila de permisos ` +
      `tiene recurso concedido a este usuario, así que ninguna clave puede ` +
      `llevar un tercer segmento`);
  }
});

test("conceder un permiso por recurso agrega UNA clave, no cambia las otras", () => {
  const aux = usuario("rec_suma", "AGENTE");
  const antes = [...pa.grantedFunctionPermissions(aux)].sort();
  conFuncion(aux, { module_code: "clients", action: "ARCHIVAR",
                    resource: "expediente" });
  const despues = [...pa.grantedFunctionPermissions(aux)].sort();

  const nuevas = despues.filter(x => !antes.includes(x));
  assert.deepEqual(nuevas, ["clients.ARCHIVAR.expediente"]);
  // Y nada de lo que tenía antes se perdió.
  for (const x of antes) assert.ok(despues.includes(x), `se perdió ${x}`);
});
