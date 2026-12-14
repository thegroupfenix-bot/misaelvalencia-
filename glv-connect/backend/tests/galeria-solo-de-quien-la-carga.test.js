"use strict";
// GOS-297 · La galería del Media Center se acota a quien la cargó
//
// CÓMO APARECIÓ
//
// Revisando un pendiente que la auditoría daba por «decisión tomada, pendiente
// de aplicar». Esa nota estaba DESACTUALIZADA —la decisión se aplicó en GOS-141
// sobre `image_library`— pero al medirlo apareció algo que no estaba visto:
// **hay dos bibliotecas de imágenes**, y la regla estaba en una sola.
//
//   `image_library`  ·  4 columnas, clave -> archivo  ·  acotada en GOS-141
//   `media_assets`   ·  33 columnas, el Media Center  ·  SIN ACOTAR
//
// `media_assets` tiene `uploaded_by` y `visibility` desde el principio y
// **ninguna consulta las usaba para filtrar nada**: cualquiera con acceso al
// módulo veía todo lo que cargó cualquiera. Son dos columnas del patrón de
// GOS-92 —puestas y sin leer— y son justamente las que la respuesta 9 necesita.
//
// LA RESPUESTA 9 DEL DUEÑO, ENTERA
//
//   «Esta galería solo ALGUNOS PERFILES deben tener acceso. El resto solo
//    recibir las imágenes en los documentos que emiten, pero la galería solo
//    quien la carga y el super usuario. Determina lo mejor.»
//
// La primera mitad ya estaba: el acceso al módulo exige rol de medios o la
// función. La segunda faltaba.
//
// POR QUÉ EL PERFIL DE MEDIOS SIGUE VIÉNDOLA ENTERA
//
// Medido antes de tocar: `PerfilDeImagenes` arma el perfil de un producto
// ELIGIENDO del catálogo, y ese perfil es justamente lo que pone las imágenes
// DENTRO de los documentos —la otra mitad de la respuesta—. Acotar por autor a
// secas dejaría esa pantalla sin candidatas y rompería la mitad que el dueño
// quiere que funcione.
//
// Así que el autor acota a quien entra por el NIVEL genérico, y el perfil de
// medios —el «algunos perfiles» de la respuesta— ve la biblioteca entera. Queda
// preguntado en P45 para que lo confirme, no asumido en silencio.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-galeria-autor";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const SUPER  = H.seed("gos297_super", "SUPER_ADMIN");
const MEDIOS = H.seed("gos297_medios", "MEDIA_MANAGER");
const UNO    = H.seed("gos297_uno", "COMMERCIAL_DIRECTOR");
const OTRO   = H.seed("gos297_otro", "COMMERCIAL_DIRECTOR");

let n = 0;
// El autor se siembra por NOMBRE DE USUARIO, que es lo que guarda la carga en
// sus cuatro sitios (`req.user.username`). Mi primera versión sembraba el id y
// la prueba pasaba con el filtro comparando ids: la siembra y la aserción
// compartían el mismo malentendido, y en producción la galería habría salido
// vacía para todos. Lo cazó la restricción NOT NULL de la columna.
function imagen(autor, nombre) {
  n += 1;
  return db.prepare(`INSERT INTO media_assets
      (filename, original_name, mime_type, extension, category, uploaded_by,
       upload_date, status, archived)
    VALUES (?, ?, 'image/jpeg', 'jpg', 'producto', ?, datetime('now'), 'active', 0)`)
    .run(`f${n}.jpg`, nombre, autor).lastInsertRowid;
}

const listar = async (token) => {
  const r = await call("GET", "/media/", { token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

describe("La galería se acota a quien la cargó", () => {

test("cada quien ve SOLO lo que cargó", async () => {
  const mia = imagen(UNO.username, "mia.jpg");
  const ajena = imagen(OTRO.username, "ajena.jpg");

  const r = await listar(UNO.token);
  const ids = r.assets.map(a => a.id);
  assert.ok(ids.includes(mia), "no ve su propia imagen: " + JSON.stringify(ids));
  assert.ok(!ids.includes(ajena),
    "ve la imagen que cargó otra persona, que es lo que la respuesta 9 cierra. " +
    JSON.stringify(ids));
  assert.equal(r.alcance, "PROPIAS", JSON.stringify(r.alcance));
});

test("el superusuario y el perfil de medios ven la biblioteca entera", async () => {
  // La otra mitad: sin esto, acotar por autor rompería el perfil de imágenes
  // del producto, que es lo que pone las imágenes DENTRO de los documentos.
  for (const quien of [SUPER, MEDIOS]) {
    const r = await listar(quien.token);
    const ids = r.assets.map(a => a.id);
    assert.ok(ids.length >= 2,
      `${quien.username ?? "ese perfil"} no ve la biblioteca entera: ` +
      JSON.stringify(ids));
    assert.equal(r.alcance, "TODAS");
  }
});

test("no puede haber una imagen sin autor, y eso se comprueba", () => {
  // MI PRIMERA VERSIÓN DE ESTA PRUEBA AFIRMABA LO CONTRARIO.
  //
  // Escribí que una imagen sin autor la ve solo el superusuario, copiando el
  // razonamiento de GOS-141 —que es de la OTRA biblioteca, donde la columna se
  // agregó después—. Acá `uploaded_by` es NOT NULL desde el principio, así que
  // esa fila no se puede crear: la prueba reventó al intentar sembrarla.
  //
  // Se queda como comprobación de la premisa: si alguien hiciera la columna
  // nullable, el filtro por autor dejaría filas invisibles para todos y esto se
  // pondría rojo en vez de descubrirse con una imagen perdida.
  const col = db.prepare("PRAGMA table_info(media_assets)").all()
    .find(c => c.name === "uploaded_by");
  assert.ok(col, "desapareció la columna de autor de la galería");
  assert.equal(col.notnull, 1,
    "`uploaded_by` dejó de ser NOT NULL: ahora pueden existir imágenes sin " +
    "autor, y el filtro por autor las dejaría invisibles para todo el mundo");
  assert.equal(String(col.type).toUpperCase(), "TEXT",
    "`uploaded_by` cambió de tipo: el filtro compara contra el NOMBRE de " +
    "usuario, y con otro tipo dejaría de casar y la galería saldría vacía");
});

test("el DETALLE se acota igual que la lista, o la regla se salta con un id", async () => {
  // GOS-298 · GOS-297 acotó la lista y dejó el detalle leyendo por id a secas:
  // la regla se saltaba adivinando un número. Es el mismo patrón de «dos
  // puertas al mismo cuarto» que GOS-297 encontró entre las dos bibliotecas,
  // ahora dentro del mismo módulo.
  const ajena = imagen(OTRO.username, "detalle-ajeno.jpg");

  const r = await call("GET", `/media/${ajena}`, { token: UNO.token });
  assert.equal(r.status, 404,
    "se lee la imagen de otra persona poniendo su id en la URL: la regla de la " +
    "lista no sirve de nada si el detalle está abierto. " + JSON.stringify(r.body));

  // 404 y no 403: decir «no tiene permiso» ya revela que esa imagen existe.
  assert.ok(!JSON.stringify(r.body ?? {}).match(/permiso|denegad/i),
    "la respuesta revela que la imagen existe: " + JSON.stringify(r.body));

  // Y la otra mitad: su dueño y quien ve todo SÍ la leen. Sin esto, un detalle
  // que devolviera 404 siempre también pasaría lo de arriba.
  for (const quien of [OTRO, SUPER, MEDIOS]) {
    const ok = await call("GET", `/media/${ajena}`, { token: quien.token });
    assert.equal(ok.status, 200,
      `quien debería verla no la ve: ${JSON.stringify(ok.body)}`);
  }
});

test("la TERCERA puerta —el match por categoría— también se acota", async () => {
  // GOS-299 · GOS-297 cerró la lista, GOS-298 el detalle, y ésta seguía
  // abierta: leía la biblioteca entera por categoría. Su comentario decía
  // «smart matching for SCO/FCO» —o sea, que alimentaba los documentos— y lo
  // medí: su único consumidor es un selector exportado que nadie importa.
  const mia = imagen(UNO.username, "match-mia.jpg");
  const ajena = imagen(OTRO.username, "match-ajena.jpg");
  // Las dos en la misma categoría a la que mapea LIVESTOCK.
  db.prepare("UPDATE media_assets SET category = 'products/live-animals' WHERE id IN (?,?)")
    .run(mia, ajena);

  const r = await call("GET", "/media/match/LIVESTOCK?limit=50", { token: UNO.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = (Array.isArray(r.body) ? r.body : []).map(a => a.id);
  assert.ok(ids.includes(mia), "no ve la suya: " + JSON.stringify(ids));
  assert.ok(!ids.includes(ajena),
    "la tercera puerta sigue abierta: devuelve la imagen de otra persona. " +
    JSON.stringify(ids));

  // Y quien ve todo las ve las dos: sin esto, devolver vacío siempre pasaría
  // la mitad de arriba.
  const todo = await call("GET", "/media/match/LIVESTOCK?limit=50", { token: MEDIOS.token });
  const idsTodo = (Array.isArray(todo.body) ? todo.body : []).map(a => a.id);
  assert.ok(idsTodo.includes(mia) && idsTodo.includes(ajena),
    "el perfil de medios dejó de ver la biblioteca entera: " + JSON.stringify(idsTodo));
});

test("la galería vacía DICE por qué, en vez de parecer rota", async () => {
  const nadie = H.seed("gos297_nadie", "COMMERCIAL_DIRECTOR");
  const r = await listar(nadie.token);
  assert.equal(r.assets.length, 0, JSON.stringify(r.assets));
  assert.ok(r.aviso,
    "una galería en blanco sin explicación es indistinguible de una rota: " +
    JSON.stringify(r));
  assert.match(r.aviso, /que usted cargó/i, r.aviso);
});

});
