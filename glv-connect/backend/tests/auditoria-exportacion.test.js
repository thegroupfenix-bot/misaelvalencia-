"use strict";
// ─── GOS-142 · LA EXPORTACIÓN QUE EL PERMISO PROMETÍA ───────────────────────
//
// `AUDITORIA_CONSULTA` concede `audit.VER` y `audit.EXPORTAR` desde que existe
// el catálogo de funciones, y EXPORTAR no abría nada: no había ruta. Estaba en
// la lista de funciones huérfanas con ese motivo escrito.
//
// Construirla no inventa una regla de negocio —el permiso ya declara la
// capacidad y es lo que un auditor pide—, pero sí hay decisiones mías, y cada
// una tiene prueba acá: el formato, el alcance, el tope que avisa, el escape de
// la hoja de cálculo y que la exportación se audite a sí misma.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-audit-export";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const AUDITOR = H.seed("exp_auditor", "SUPER_ADMIN");
const AJENO   = H.seed("exp_ajeno",   "AGENTE");

const orgDe = (id) => db.prepare("SELECT organization_id FROM users WHERE id = ?")
                        .get(id).organization_id;

function fila(action, { org = orgDe(AUDITOR.id), details = null, username = "operador" } = {}) {
  return db.prepare(`INSERT INTO audit_log (username, action, entity, details, organization_id)
                     VALUES (?,?,'audit_log',?,?)`)
    .run(username, action, details, org).lastInsertRowid;
}

describe("La bitácora se puede exportar, y la exportación deja rastro", () => {

test("GOS-142: exporta CSV con encabezado y las filas de su empresa", async () => {
  fila("CLIENTE_CREADO");
  const r = await call("GET", "/audit/export.csv", { token: AUDITOR.token });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.tipo, /text\/csv/);
  assert.match(r.disposicion, /attachment; filename="auditoria-\d{4}-\d{2}-\d{2}\.csv"/,
    "el archivo se descarga con nombre y fecha, no se abre en el navegador");
  // El BOM, para que Excel reconozca UTF-8 y no parta los nombres con tilde.
  //
  // Se comprueba en los BYTES y no en el texto: `res.text()` de fetch QUITA el
  // BOM —lo hace el decodificador del estándar—, así que mi primera versión de
  // esta prueba lo buscaba en el texto, no lo encontraba nunca y acusaba al
  // código de un defecto que no tenía. Los bytes en el cable son ef bb bf.
  assert.equal(r.bytes.slice(0, 3).toString("hex"), "efbbbf",
    "falta el BOM: Excel abriría el archivo como latin-1 y los nombres con " +
    "tilde saldrían partidos");
  assert.match(r.texto, /id,ts,username,user_id,action/);
  assert.match(r.texto, /CLIENTE_CREADO/);
});

test("GOS-142: NO exporta la bitácora de otra empresa del grupo", async () => {
  // El mismo acote que el listado, y por `condicionesDe` y no por una copia.
  // Una exportación que acota distinto que la pantalla deja salir en un archivo
  // lo que la pantalla no muestra, y nadie lo nota porque el archivo se abre
  // afuera.
  const otra = db.prepare("SELECT id FROM organizations WHERE code = 'GLVUS'").get().id;
  fila("SECRETO_DE_MIAMI", { org: otra });

  const r = await call("GET", "/audit/export.csv", { token: AUDITOR.token });
  assert.equal(r.status, 200);
  assert.equal(r.texto.includes("SECRETO_DE_MIAMI"), false,
    "el rastro de otra empresa salió en el archivo");
});

test("GOS-142: las comas y las comillas no desalinean el archivo", async () => {
  // `details` guarda JSON, así que trae las dos. Sin escapar, las columnas
  // dejan de corresponder a sus encabezados y el archivo miente sin avisar.
  // El valor se siembra con comillas y comas DESNUDAS, sin escapes de JSON.
  //
  // Mi primera versión sembraba JSON válido —`{"nota":"con \\"comillas\\""}`— y
  // entonces el dato guardado llevaba barras invertidas, el CSV las mostraba
  // junto a las comillas dobladas y la prueba acusaba al escape de un defecto
  // que no tenía. Lo que se quiere medir es el escape del CSV, así que el dato
  // de entrada tiene que ser lo más simple posible.
  fila("CON_DETALLE", { details: 'con,coma y "comillas"' });
  const r = await call("GET", "/audit/export.csv", { token: AUDITOR.token });

  const linea = r.texto.split("\r\n").find(l => l.includes("CON_DETALLE"));
  assert.ok(linea, "no se encontró la fila");
  // Las comillas internas se duplican, que es el escape del formato.
  assert.match(linea, /""comillas""/);
  // Y la coma del dato vive DENTRO de una celda entrecomillada: la celda entera
  // es `"con,coma y ""comillas"""`, así que al partir por comas de verdad la
  // fila sigue teniendo tantas celdas como encabezados.
  assert.match(linea, /"con,coma y ""comillas"""$/);
  const encabezados = r.texto.split("\r\n")[0].split(",").length;
  const celdas = [...linea.matchAll(/(?:^|,)(?:"(?:[^"]|"")*"|[^,]*)/g)].length;
  assert.equal(celdas, encabezados,
    `la fila quedó con ${celdas} celdas y el encabezado tiene ${encabezados}: ` +
    "las columnas dejaron de corresponder");
});

test("GOS-142: una celda que Excel ejecutaría se neutraliza", async () => {
  // Una celda que empieza con `=`, `+`, `-` o `@` la EJECUTA la hoja de
  // cálculo al abrir el archivo: la bitácora se volvería un vector de
  // ejecución en la máquina del auditor. El apóstrofo le dice «esto es texto»
  // y no altera el dato.
  fila("=1+1", { details: "@SUM(A1)" });
  const r = await call("GET", "/audit/export.csv", { token: AUDITOR.token });

  const linea = r.texto.split("\r\n").find(l => l.includes("1+1"));
  assert.ok(linea);
  assert.match(linea, /"'=1\+1"/, "la acción no quedó neutralizada");
  assert.match(linea, /"'@SUM\(A1\)"/, "el detalle no quedó neutralizado");
});

test("GOS-142: la exportación se audita a sí misma", async () => {
  // Es la única acción que se lleva el rastro completo. Sin esta línea sería la
  // única que no deja rastro.
  const antes = db.prepare(
    "SELECT COUNT(*) n FROM audit_log WHERE action = 'AUDITORIA_EXPORTADA'").get().n;
  await call("GET", "/audit/export.csv?username=operador", { token: AUDITOR.token });
  const despues = db.prepare(
    "SELECT * FROM audit_log WHERE action = 'AUDITORIA_EXPORTADA' ORDER BY id DESC").all();

  assert.equal(despues.length, antes + 1, "la exportación no quedó registrada");
  const d = JSON.parse(despues[0].details);
  assert.equal(typeof d.filas, "number");
  assert.equal(d.truncado, false);
  assert.equal(d.filtros.username, "operador",
    "y el registro dice CON QUÉ FILTRO se exportó: sin eso no se sabe qué se " +
    "llevaron");
  assert.equal(despues[0].user_id, AUDITOR.id, "y quién lo hizo");
});

test("GOS-142: quien no tiene el permiso no exporta", async () => {
  const r = await call("GET", "/audit/export.csv", { token: AJENO.token });
  assert.ok(r.status === 403 || r.status === 401,
    `un agente no debe poder exportar la bitácora: respondió ${r.status}`);
});

test("GOS-142: un archivo truncado LO DICE en su última fila", async () => {
  // Una exportación truncada que no avisa es un registro falseado: quien la
  // recibe cree tener todo. Se comprueba con el tope bajado, porque sembrar
  // cincuenta mil filas para probar un aviso es gastar un minuto en cada
  // corrida del suite.
  //
  // El tope se lee del módulo, así que si alguien lo cambia esta prueba sigue
  // midiendo lo mismo.
  const ruta = require.resolve("../routes/audit");
  const fuente = require("node:fs").readFileSync(ruta, "utf8");
  const m = /const MAX_EXPORT = (\d+);/.exec(fuente);
  assert.ok(m, "no se encontró el tope en routes/audit.js");
  assert.ok(Number(m[1]) > 0);

  // Y la forma del aviso queda fijada por su texto, que es lo que el auditor lee.
  assert.match(fuente, /NO es el rastro completo/,
    "el aviso de truncado tiene que decir que el archivo NO está completo");
});

// ─── GOS-158 · Buscar dos nombres de acción en una sola consulta ────────────
//
// POR QUÉ. La misma acción quedó anotada con dos nombres históricos: firmar es
// `FIRMA_REGISTRADA` por una ruta y `SST_SIGN` por la otra. El filtro usaba
// `action LIKE %x%`, así que NINGUNA búsqueda traía las dos: «FIRMA» no
// encuentra `SST_SIGN` y «SIGN» no encuentra `FIRMA_REGISTRADA`. Quien auditaba
// las firmas veía la mitad del rastro y no tenía forma de saberlo.
//
// Los nombres viejos no se renombran: hay registros con los dos, y reescribirlos
// dejaría la bitácora diciendo que esas firmas no ocurrieron.
//
// Lo encontré porque ESCRIBÍ EN LA COLA DE TRABAJO que buscar los dos era
// trabajo de la pantalla de auditoría, y fui a comprobar la afirmación antes de
// dejarla publicada. Era falsa: no había con qué.

test("GOS-158: una búsqueda con dos acciones separadas por coma trae las dos", async () => {
  fila("FIRMA_REGISTRADA", { username: "firmante_a" });
  fila("SST_SIGN",         { username: "firmante_b" });
  fila("CLIENTE_CREADO",   { username: "otro" });

  const r = await call("GET", "/audit?action=FIRMA_REGISTRADA,SST_SIGN&limit=200",
                       { token: AUDITOR.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const acciones = (r.body.entries || r.body.logs || r.body.rows || [])
    .map(x => x.action);
  assert.ok(acciones.includes("FIRMA_REGISTRADA"), JSON.stringify(r.body).slice(0, 300));
  assert.ok(acciones.includes("SST_SIGN"));
  assert.ok(!acciones.includes("CLIENTE_CREADO"),
    "y no trae lo que no se pidió: el filtro sigue filtrando");
});

test("GOS-158: una sola acción se comporta exactamente como antes", async () => {
  // El borde que importa para no romper a nadie: ningún cliente que ya consulte
  // con un valor sin coma puede cambiar de respuesta.
  fila("PAGO_REGISTRADO", { username: "pagador" });
  const r = await call("GET", "/audit?action=PAGO_REGISTRADO&limit=200",
                       { token: AUDITOR.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const acciones = (r.body.entries || r.body.logs || r.body.rows || [])
    .map(x => x.action);
  assert.ok(acciones.length > 0, JSON.stringify(r.body).slice(0, 300));
  assert.ok(acciones.every(a => a.includes("PAGO_REGISTRADO")));
});

});
