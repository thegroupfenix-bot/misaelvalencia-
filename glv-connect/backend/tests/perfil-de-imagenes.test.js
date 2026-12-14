"use strict";
// GOS-184 · El perfil de imágenes de un producto: la guarda estaba solo en la
// imagen principal.
//
// EL DEFECTO
//
// `POST /media/product-profiles/:productCode` comprobaba `mainAssetId` por dos
// lados —que el activo exista y esté activo, y que no sea la foto de un producto
// hermano— y a `secondaryAssetIds` y `brandingAssetId` no les comprobaba nada.
//
// Así que la galería de GANADO admitía una foto de ovejas, y admitía el número
// de un activo archivado o borrado, que en pantalla es una imagen rota. La misma
// forma de defecto que ya cerré dos veces: la guarda en la puerta y la ruta de
// al lado entrando por el costado.
//
// LAS DOS COMPROBACIONES SON DISTINTAS Y LA DIFERENCIA IMPORTA
//
//   · que el activo exista y esté activo es INTEGRIDAD, no una regla de
//     negocio: un perfil que apunta a una imagen borrada muestra un hueco.
//   · que la imagen sea del producto SÍ es una regla, y es la que el módulo ya
//     tomó para la principal. Extenderla a la galería del mismo producto no
//     inventa nada: una foto de ovejas en la galería de ganado es el mismo
//     error, principal o secundaria.
//
// Y la comprobación es ESTRECHA: solo salta cuando la imagen coincide con la
// palabra clave de un producto HERMANO y con ninguna propia. Una foto de bodega
// o de camión pasa sin ruido, y hay prueba de eso — si no la hubiera, estaría
// afirmando que el filtro es estrecho sin haberlo medido.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-perfil-imagenes";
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

const JEFE = H.seed("perfil_jefe", "SUPER_ADMIN");

let n = 0;
// Un activo de media con el texto que la validación mira: etiquetas, relación
// de producto, nombre original y subcategoría.
function activo({ nombre = "foto.jpg", tags = [], producto = null,
                  archivado = 0, estado = "active" } = {}) {
  return db.prepare(`INSERT INTO media_assets
      (filename, original_name, mime_type, extension, category, product_relation,
       tags_json, status, archived, uploaded_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(`f${++n}.jpg`, nombre, "image/jpeg", "jpg", "PRODUCTO",
         producto, JSON.stringify(tags), estado, archivado, JEFE.id)
    .lastInsertRowid;
}

describe("El perfil de imágenes de un producto", () => {

test("una foto de un producto HERMANO se rechaza, aunque sea secundaria", async () => {
  const t = { token: JEFE.token };

  // Una foto de ovejas, por su etiqueta. GOAT y CATTLE son hermanos en la
  // familia de productos, así que esta foto no es de ganado.
  const oveja = activo({ nombre: "sheep-flock.jpg", tags: ["sheep"] });
  const buena = activo({ nombre: "cattle-pen.jpg", tags: ["cattle"] });

  // Como PRINCIPAL ya se rechazaba antes: esto confirma que la guarda que
  // existía sigue existiendo.
  const comoPrincipal = await call("POST", "/media/product-profiles/CATTLE",
    { ...t, body: { mainAssetId: oveja } });
  assert.equal(comoPrincipal.status, 409, JSON.stringify(comoPrincipal.body));

  // Como SECUNDARIA es el defecto: antes entraba sin que nada la mirara.
  const comoSecundaria = await call("POST", "/media/product-profiles/CATTLE",
    { ...t, body: { mainAssetId: buena, secondaryAssetIds: [oveja] } });

  assert.equal(comoSecundaria.status, 409, JSON.stringify(comoSecundaria.body));
  assert.equal(comoSecundaria.body.error, "PERFIL_INVALIDO");
  const p = comoSecundaria.body.problemas.find(x => x.asset_id === oveja);
  assert.ok(p, JSON.stringify(comoSecundaria.body));
  assert.equal(p.error, "IMAGEN_DE_OTRO_PRODUCTO");
  assert.ok(/secundaria/i.test(p.papel),
    `el rechazo tiene que decir QUÉ imagen de la galería es: con cinco ` +
    `secundarias, «una imagen está mal» obliga a adivinar. ${JSON.stringify(p)}`);
});

test("un activo archivado o inexistente se rechaza en cualquier papel", async () => {
  const t = { token: JEFE.token };
  const buena = activo({ nombre: "cattle-pen.jpg", tags: ["cattle"] });
  const archivado = activo({ nombre: "cattle-old.jpg", tags: ["cattle"],
                             archivado: 1 });

  const r = await call("POST", "/media/product-profiles/CATTLE", { ...t, body: {
    mainAssetId: buena,
    secondaryAssetIds: [archivado, 999999],
    brandingAssetId: 888888 } });

  assert.equal(r.status, 409, JSON.stringify(r.body));
  const errores = r.body.problemas.map(p => p.error);
  assert.equal(errores.filter(e => e === "ACTIVO_INEXISTENTE").length, 3,
    `los TRES —el archivado, el que no existe y la marca inventada— tienen ` +
    `que salir: ${JSON.stringify(r.body.problemas)}`);

  // Y salen TODOS a la vez, no el primero. Quien está curando una galería
  // necesita la lista para arreglarla de una vez, no un rechazo por intento.
  assert.ok(r.body.problemas.length >= 3,
    `se devuelven todos los incumplimientos juntos: ` +
    `${JSON.stringify(r.body.problemas)}`);
  assert.ok(r.body.problemas.some(p => /marca/i.test(p.papel)),
    "incluida la imagen de marca, que tampoco se comprobaba");
});

test("el filtro es ESTRECHO: una foto de bodega pasa sin ruido", async () => {
  const t = { token: JEFE.token };

  // Ninguna palabra de ningún producto. Si el filtro fuera amplio, esto se
  // rechazaría y la galería de cualquier producto quedaría limitada a fotos del
  // animal: sin esta prueba estaría afirmando que es estrecho sin medirlo.
  const buena = activo({ nombre: "cattle-pen.jpg", tags: ["cattle"] });
  const bodega = activo({ nombre: "warehouse-dock.jpg", tags: ["warehouse"] });
  const camion = activo({ nombre: "truck-loading.jpg", tags: ["truck"] });

  const r = await call("POST", "/media/product-profiles/CATTLE", { ...t, body: {
    mainAssetId: buena, secondaryAssetIds: [bodega, camion] } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
});

test("la galería repetida se guarda y el servidor avisa", async () => {
  const t = { token: JEFE.token };
  const buena = activo({ nombre: "cattle-pen.jpg", tags: ["cattle"] });
  const otra = activo({ nombre: "cattle-field.jpg", tags: ["cattle"] });

  const r = await call("POST", "/media/product-profiles/CATTLE", { ...t, body: {
    mainAssetId: buena, secondaryAssetIds: [otra, otra] } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.aviso,
    "la misma imagen dos veces no rompe nada, así que no se rechaza: pero en " +
    "pantalla se ve como un carrusel que se repite y nadie sabe por qué, así " +
    "que se dice");
  assert.ok(r.body.aviso.includes(String(otra)),
    `el aviso tiene que nombrar cuál se repite: "${r.body.aviso}"`);
});

test("el perfil se guarda y se puede volver a leer", async () => {
  const t = { token: JEFE.token };
  const principal = activo({ nombre: "cattle-pen.jpg", tags: ["cattle"] });
  const segunda = activo({ nombre: "cattle-field.jpg", tags: ["cattle"] });

  const puesto = await call("POST", "/media/product-profiles/CATTLE", { ...t, body: {
    mainAssetId: principal, secondaryAssetIds: [segunda] } });
  assert.equal(puesto.status, 200, JSON.stringify(puesto.body));

  const leido = await call("GET", "/media/product-profiles/CATTLE", t);
  assert.equal(leido.status, 200, JSON.stringify(leido.body));
  assert.equal(leido.body.main_asset_id, principal);
  assert.equal(JSON.parse(leido.body.secondary_asset_ids)[0], segunda,
    "las secundarias se guardan como JSON en una columna de texto, y la " +
    "pantalla las tiene que desarmar: está escrito en la pantalla por eso");
  assert.ok(leido.body.updated_by, "y queda quién lo cambió");
});

test("un producto que no está en el maestro se rechaza", async () => {
  const t = { token: JEFE.token };
  const buena = activo({ nombre: "cattle-pen.jpg", tags: ["cattle"] });

  const r = await call("POST", "/media/product-profiles/PRODUCTO_INVENTADO",
    { ...t, body: { mainAssetId: buena } });

  assert.equal(r.status, 404, JSON.stringify(r.body));
  // La pantalla ofrece los productos del maestro en un desplegable y no un
  // campo libre, por esto.
});

});
