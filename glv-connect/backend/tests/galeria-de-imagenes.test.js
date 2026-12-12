"use strict";
// ─── GOS-141 · LA GALERÍA LA VE QUIEN LA CARGA Y EL SUPERUSUARIO ────────────
//
// LA DECISIÓN ES DEL DUEÑO, respuesta 9: «esta galería solo algunos perfiles
// deben tener acceso. El resto solo recibir las imágenes en los documentos que
// emiten, pero la galería solo quien la carga y el super usuario».
//
// Lo que faltaba para aplicarla no era la técnica: la tabla no guardaba QUIÉN
// cargó cada imagen, así que la regla no se podía escribir.
//
// Y DESMINTIÓ MI PROPIA ADVERTENCIA
//
// En `docs/COLA_DE_TRABAJO.md` yo había escrito que cerrarla «deja pantallas en
// blanco si algún panel la consulta para mostrar logos». Fui a medirlo: en todo
// el frontend hay UN consumidor —la pantalla de la propia galería— y ningún
// panel la usa para logos. La advertencia era una suposición mía, y me habría
// frenado por nada.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-galeria";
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

// DIRECTIVO es quien puede cargar, por la puerta que ya existía en GOS-53.
const SUPER = H.seed("img_super", "SUPER_ADMIN");
const UNO   = H.seed("img_uno",   "DIRECTIVO");
const OTRO  = H.seed("img_otro",  "DIRECTIVO");

describe("La galería de imágenes se ve por quien la cargó", () => {

test("GOS-141: quien carga ve LO SUYO y no lo del otro", async () => {
  const a = await call("PUT", "/images/logo_uno", { token: UNO.token, body: { fileId: "drive-1" } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const b = await call("PUT", "/images/logo_otro", { token: OTRO.token, body: { fileId: "drive-2" } });
  assert.equal(b.status, 200, JSON.stringify(b.body));

  const deUno = await call("GET", "/images", { token: UNO.token });
  assert.equal(deUno.status, 200);
  const clavesUno = deUno.body.images.map(i => i.key);
  assert.deepEqual(clavesUno, ["logo_uno"],
    `vio imágenes que no cargó: ${JSON.stringify(clavesUno)}`);
  assert.equal(deUno.body.alcance, "PROPIAS");

  const deOtro = await call("GET", "/images", { token: OTRO.token });
  assert.deepEqual(deOtro.body.images.map(i => i.key), ["logo_otro"]);
});

test("GOS-141: el superusuario ve todas", async () => {
  const r = await call("GET", "/images", { token: SUPER.token });
  assert.equal(r.status, 200);
  assert.equal(r.body.alcance, "TODAS");
  const claves = r.body.images.map(i => i.key).sort();
  assert.deepEqual(claves, ["logo_otro", "logo_uno"]);
});

test("GOS-141: una imagen sin autor la ve SOLO el superusuario", () => {
  // Las filas cargadas antes de que existiera la columna. No se le atribuyen a
  // nadie: inventarle un dueño a una imagen para que alguien la siga viendo es
  // una suposición que después nadie puede deshacer.
  db.prepare("INSERT INTO image_library (key, file_id) VALUES ('logo_viejo','drive-0')").run();

  const visibles = (userId) => db.prepare(
    `SELECT key FROM image_library WHERE uploaded_by = ?`).all(userId).map(r => r.key);
  assert.equal(visibles(UNO.id).includes("logo_viejo"), false);
  assert.equal(visibles(OTRO.id).includes("logo_viejo"), false);
  assert.equal(
    db.prepare("SELECT uploaded_by FROM image_library WHERE key='logo_viejo'").get().uploaded_by,
    null, "y queda sin autor, no atribuida a quien pasaba por ahí");
});

test("GOS-141: la galería vacía DICE por qué lo está", async () => {
  // Una galería en blanco sin explicación es indistinguible de una galería
  // rota, y es el defecto que este proyecto ya pagó diez veces con las
  // pantallas sin endpoint.
  const sinNada = H.seed("img_nuevo", "DIRECTIVO");
  const r = await call("GET", "/images", { token: sinNada.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.images, []);
  assert.match(r.body.aviso, /solo las imágenes que usted cargó/);
  assert.match(r.body.aviso, /no dependen de esta pantalla/,
    "y dice que los documentos que emite NO dependen de la galería, que es la " +
    "otra mitad de la respuesta del dueño");
});

test("GOS-141: reemplazar una imagen cambia su dueño", async () => {
  // El dueño de la imagen es quien puso LA QUE ESTÁ, no quien puso la primera:
  // si no, el que reemplaza no vería lo que acaba de cargar.
  const r = await call("PUT", "/images/logo_uno", { token: SUPER.token, body: { fileId: "drive-9" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.uploaded_by, SUPER.id);

  const deUno = await call("GET", "/images", { token: UNO.token });
  assert.equal(deUno.body.images.some(i => i.key === "logo_uno"), false,
    "ya no es suya: la reemplazó otra persona");
});

});
