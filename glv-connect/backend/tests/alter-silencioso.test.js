"use strict";
// GOS-262 · Los `catch` vacíos del esquema (expediente de migración 7.7)
//
// EL DEFECTO, Y POR QUÉ ERA EL MÁS CARO DEL PROYECTO
//
// `db/database.js` definía:
//
//   const safeAlter = (sql) => { try { db.exec(sql); } catch (_) {} };
//
// y los 16 módulos de esquema lo usan para sus 134 `ALTER TABLE`. El nombre
// lo justificaba —añadir una columna que ya existe es inocuo— pero tapaba dos
// cosas distintas con el mismo silencio:
//
//   · «duplicate column name»  → de verdad inocuo.
//   · «no such table: X»       → el ALTER corre ANTES de que la tabla exista,
//                                la columna NUNCA se agrega, y el código que
//                                la consulta falla mucho después, lejos, con
//                                un mensaje que no apunta a este archivo.
//
// Lo segundo es el mecanismo exacto por el que se escondió el defecto (b) de
// la sección 5.2, y la trampa de orden que `database.js` documenta tres veces
// porque la cometí tres veces.
//
// LO QUE ESTA PRUEBA AFIRMA, Y LAS DOS MITADES
//
// La mitad que importa no es que el mensaje exista: es que ALGUIEN LO LEA. Un
// `console.error` que nadie mira es otra forma de silencio. Así que el
// arreglo deja la lista en `db.alteracionesRechazadas` y esta prueba afirma
// que en una base NUEVA Y COMPLETA esa lista queda VACÍA — o sea, que ningún
// ALTER, índice ni relleno de los 134 está fallando hoy sin que se note.
//
// Y la otra mitad: que «la columna ya existe» siga en silencio, porque si
// también gritara, el arranque normal escupiría 134 avisos y el aviso que
// importa se perdería entre ellos.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-alter";

const db = require("../db/database");

test("en una base nueva y completa, NINGÚN alter quedó rechazado", () => {
  assert.ok(Array.isArray(db.alteracionesRechazadas),
    "la lista tiene que ser legible desde fuera: un console.error que nadie mira es otro silencio");

  const detalle = db.alteracionesRechazadas
    .map(a => `  · ${a.error}\n      ${a.sql.replace(/\s+/g, " ").slice(0, 140)}`)
    .join("\n");

  assert.equal(db.alteracionesRechazadas.length, 0,
    `hay ${db.alteracionesRechazadas.length} alteración(es) de esquema que fallaron en silencio.\n` +
    `Si dice «no such table», el ALTER corre antes del CREATE y la columna NO EXISTE:\n${detalle}`);
});

test("«la columna ya existe» sigue siendo silencio, a propósito", () => {
  // Un ALTER repetido es el caso normal en cada arranque: la base ya tiene la
  // columna de la vez anterior. Si esto gritara, el arranque escupiría 134
  // avisos y el que importa se perdería entre ellos.
  const antes = db.alteracionesRechazadas.length;
  db.exec("CREATE TABLE IF NOT EXISTS prueba_alter_dup (id INTEGER PRIMARY KEY, a TEXT)");

  // Se usa el MISMO `safeAlter` que corre el esquema, no una copia: una copia
  // mediría lo desactualizada que está la copia.
  db.safeAlter("ALTER TABLE prueba_alter_dup ADD COLUMN a TEXT");   // ya existe
  assert.equal(db.alteracionesRechazadas.length, antes,
    "un ALTER sobre una columna que ya está no debe ensuciar la lista");
});

test("un ALTER sobre una tabla que no existe SÍ queda registrado", () => {
  assert.ok(typeof db.safeAlter === "function",
    "sin acceso al mismo `safeAlter` que usa el esquema, esta prueba compararía una copia");

  const antes = db.alteracionesRechazadas.length;
  db.safeAlter("ALTER TABLE tabla_que_no_existe_jamas ADD COLUMN x TEXT");

  assert.equal(db.alteracionesRechazadas.length, antes + 1,
    "esto es el defecto 5.2(b): el ALTER no corrió y nadie se enteró");
  const ultima = db.alteracionesRechazadas[db.alteracionesRechazadas.length - 1];
  assert.match(ultima.error, /no such table/i);
  assert.match(ultima.sql, /tabla_que_no_existe_jamas/);

  // Se deja la lista como estaba, para no contaminar a quien corra después.
  db.alteracionesRechazadas.length = antes;
});

test("un índice UNIQUE que no se puede crear por datos repetidos queda registrado", () => {
  // Es el caso del código permanente de cliente y de la clave de idempotencia
  // de la factura electrónica. Con `IF NOT EXISTS` un índice que ya está no
  // lanza nada, así que lo único que puede lanzar es esto — y entonces la
  // unicidad DEJA DE ESTAR GARANTIZADA por la base sin que nadie se entere.
  assert.ok(typeof db.safeIndex === "function",
    "los módulos de esquema necesitan este ayudante colgado de `db`");

  db.exec("DROP TABLE IF EXISTS prueba_unico");
  db.exec("CREATE TABLE prueba_unico (id INTEGER PRIMARY KEY, codigo TEXT)");
  db.exec("INSERT INTO prueba_unico (codigo) VALUES ('REPETIDO'), ('REPETIDO')");

  const antes = db.alteracionesRechazadas.length;
  db.safeIndex("CREATE UNIQUE INDEX IF NOT EXISTS idx_prueba_unico ON prueba_unico(codigo)");

  assert.equal(db.alteracionesRechazadas.length, antes + 1,
    "el índice no se creó y la unicidad no está garantizada: eso no puede pasar en silencio");

  // Y la comprobación de verdad: el índice NO quedó, así que un tercer
  // repetido entra. Esto es lo que se emite dos veces en la factura.
  db.exec("INSERT INTO prueba_unico (codigo) VALUES ('REPETIDO')");
  const n = db.prepare("SELECT COUNT(*) c FROM prueba_unico WHERE codigo='REPETIDO'").get().c;
  assert.equal(n, 3, "sin el índice no hay unicidad — y por eso tiene que avisar");

  db.alteracionesRechazadas.length = antes;
  db.exec("DROP TABLE prueba_unico");
});

test("el índice de idempotencia de la factura electrónica EXISTE", () => {
  // La mitad que de verdad protege el doble clic. El arreglo de arriba sirve
  // para enterarse de que falta; esto afirma que hoy está.
  const idx = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_fedoc_idem'"
  ).get();
  assert.ok(idx, "sin este índice UNIQUE, un doble clic simultáneo emite dos facturas");
});

// ─── La mitad visible: lo que el defecto rompía de verdad ───────────────────
//
// Las cuatro columnas que faltaban no son adorno. `DELETE /media/:id` y
// `POST /media/:id/restore` escriben `dam_status`, así que en cualquier
// instalación NUEVA borrar una imagen devolvía 500. Acá no se afirma que la
// columna exista —eso ya está arriba— sino que la operación FUNCIONA, que es
// lo que ve la persona.
const H = require("./helpers/func-harness");

test("en una base nueva se puede BORRAR y RESTAURAR una imagen", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos262_media", "SUPER_ADMIN");

    const id = H.db.prepare(`
      INSERT INTO media_assets (filename, original_name, mime_type, uploaded_by, upload_date)
      VALUES ('a.png', 'a.png', 'image/png', ?, datetime('now'))
    `).run(String(jefe.id)).lastInsertRowid;

    const borrado = await pedir("DELETE", `/media/${id}`, { token: jefe.token });
    assert.equal(borrado.status, 200,
      `borrar una imagen devolvió ${borrado.status}: ${JSON.stringify(borrado.body)}`);

    const fila = H.db.prepare("SELECT status, dam_status FROM media_assets WHERE id = ?").get(id);
    assert.equal(fila.status, "deleted");
    assert.equal(fila.dam_status, "DELETED",
      "sin la columna el borrado no deja marca en el eje DAM, que es el que lee la galería");

    const vuelto = await pedir("POST", `/media/${id}/restore`, { token: jefe.token });
    assert.equal(vuelto.status, 200, `restaurar devolvió ${vuelto.status}: ${JSON.stringify(vuelto.body)}`);
    assert.equal(
      H.db.prepare("SELECT dam_status FROM media_assets WHERE id = ?").get(id).dam_status,
      "ACTIVE");
  } finally {
    server.close();
  }
});
