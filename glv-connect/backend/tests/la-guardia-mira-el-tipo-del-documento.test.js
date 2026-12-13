"use strict";
// GOS-339 · Las tres guardias de escritura pedían `sco` para cualquier tipo.
//
// DE DÓNDE SALIÓ
//
// Midiendo cuántos módulos están completos. El inventario de módulos decía
// «12 de 37 completos» desde el 7 de diciembre, y al volver a medirlo con la
// misma definición de cuatro capas salieron 31 de 43. Doce aparecían
// incompletos, y los doce con el MISMO patrón —sin ruta, sin pantalla, sin
// prueba—, que es la forma de un detector mío equivocado y no de doce defectos.
//
// Y lo era: mi barrido suponía que el código del módulo es el prefijo de la
// URL, y `admin-users` es un código de PERMISO cuyas rutas viven en
// `/admin/users`. Cuarto detector ancho del día. Pero al rehacerlo por el
// permiso —que es como el sistema los nombra de verdad— salió esto.
//
// EL DEFECTO
//
// `routes/documents.js` sirve los tres documentos comerciales: SCO
// —confirmación de pedido—, FCO —confirmación de venta en firme— y SPA —el
// contrato—. El tipo viaja en el cuerpo de la petición.
//
// `sco`, `fco` y `spa` son TRES módulos registrados, cada uno con sus seis
// permisos. Y las tres guardias de escritura pedían `sco`.<acción> para
// cualquier tipo:
//
//     const crearDoc      = requirePermOrLevel("sco", "CREAR", 40);
//     const cambiarEstado = requirePermOrLevel("sco", "APROBAR", 75);
//     const anularDoc     = requirePermOrLevel("sco", "ANULAR", 40);
//
// O sea: el sistema ofrece una llave por tipo y la cerradura era siempre la
// misma. Las dos direcciones:
//
//   1 · `fco.CREAR` no habilitaba nada. Quien lo concedía creía que habilitaba
//       la confirmación de venta, y el servidor seguía pidiendo `sco.CREAR`.
//       Peor: el 403 decía «Permiso requerido: sco.CREAR» al intentar crear un
//       FCO, así que el administrador iba a conceder el módulo EQUIVOCADO.
//   2 · `sco.CREAR` creaba los tres.
//
// LO QUE MEDÍ ANTES DE LLAMARLO GRAVE, y matiza la dirección 2
//
// La función `COMERCIAL_REGISTRO` lleva `sco.CREAR` **y** `fco.CREAR` juntas a
// propósito, así que para un usuario de la configuración sembrada la dirección
// 2 no cambia nada. La exposición es real pero depende de la configuración: el
// eje aditivo permite que un cargo lleve un módulo y no el otro, y ahí sí la
// llave de la puerta chica abría las tres.
//
// Y `spa.CREAR` NO LA LLEVA NINGUNA FUNCIÓN, así que crear un contrato sigue
// dependiendo del piso de nivel 75 que ya tenía, igual que antes. No se aflojó
// nada: las dos puertas —el eje aditivo y el nivel— conviven.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1 · Que el 403 nombre el módulo DEL TIPO que se intentó crear, porque es lo
//     que el administrador lee para conceder.
// 2 · Que el tipo de un documento que ya existe se lea de la BASE y no del
//     cuerpo: si viniera del cliente, cualquiera declararía «este es un SCO»
//     para que le pidieran la llave que sí tiene.
// 3 · Que el documento de otra empresa siga respondiendo 404 y no 400.
// 4 · Que la dueña siga pudiendo tocar el suyo — acotar no es apagar.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-guardia-tipo";

const H = require("./helpers/func-harness");

const BASE = { client: "Comprador del Golfo", client_country: "DZ",
               destination: "Argel", product: "Urea granulada",
               product_category: "AGRO", price_per_kg: 0.41,
               total_value: 10250000, date: "2027-01-15" };

// Un usuario SIN función y con nivel por DEBAJO del piso de 40: no tiene
// ninguna de las dos puertas, así que el 403 dice cuál le falta. Ese mensaje es
// lo que el administrador lee para conceder, y es la mitad visible del defecto.
//
// MEDIA_MANAGER está en 35 y es el único rol de personal por debajo del piso
// —CLIENT y SUPPLIER están en 20 pero son portales, con su propia rama de
// lectura—. Se elige por el NIVEL y no por lo que el cargo signifique: lo que
// esta prueba mide es la cerradura, no a quién se le da la llave.
function sinLlaves(nombre) {
  const u = H.seed(nombre, "MEDIA_MANAGER");
  const { ROLE_LEVEL } = require("../middleware/rbac");
  assert.ok(ROLE_LEVEL.MEDIA_MANAGER < 40,
    "este rol tiene que estar por debajo del piso de 40, o la prueba pasaría " +
    "por el eje de nivel y no mediría la cerradura del permiso");
  return u;
}

test("ESTE es el defecto: el 403 nombraba sco al intentar crear un FCO", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = sinLlaves("gos339_a");

    const fco = await pedir("POST", "/documents",
      { token: u.token, body: { ...BASE, type: "FCO" } });
    assert.equal(fco.status, 403, JSON.stringify(fco.body));
    assert.match(String(fco.body.error), /fco\.CREAR/,
      "ESTE es el defecto: al intentar crear un FCO el 403 decía «sco.CREAR», " +
      "así que el administrador concedía el módulo equivocado y la persona " +
      "seguía sin poder");
    assert.doesNotMatch(String(fco.body.error), /sco\.CREAR/,
      "y no puede seguir nombrando el módulo de otro tipo");

    const spa = await pedir("POST", "/documents",
      { token: u.token, body: { ...BASE, type: "SPA" } });
    assert.equal(spa.status, 403);
    assert.match(String(spa.body.error), /spa\.CREAR/);

    const sco = await pedir("POST", "/documents",
      { token: u.token, body: { ...BASE, type: "SCO" } });
    assert.equal(sco.status, 403);
    assert.match(String(sco.body.error), /sco\.CREAR/,
      "y el SCO sigue pidiendo el suyo: esto no es cambiar una cerradura por " +
      "otra, es que cada tipo pida la que le corresponde");
  } finally { server.close(); }
});

test("un tipo que el mapa no clasifica NO pasa con la llave de otro", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos339_b", "SUPER_ADMIN");
    const r = await pedir("POST", "/documents",
      { token: jefe.token, body: { ...BASE, type: "CONTRATO_RARO" } });
    assert.ok(r.status >= 400, "un tipo inventado no se crea");
    assert.ok(/TIPO_DESCONOCIDO|Tipo inválido/.test(JSON.stringify(r.body)),
      `tiene que decir que el tipo no se reconoce: ${JSON.stringify(r.body)}`);

    const cuantos = H.db.prepare(
      "SELECT COUNT(*) c FROM documents WHERE type = 'CONTRATO_RARO'").get().c;
    assert.equal(cuantos, 0,
      "y no se creó: sin módulo no hay permiso que comprobar, y dejarlo pasar " +
      "sería abrir la puerta justo en el caso que no se supo clasificar");
  } finally { server.close(); }
});

// Una persona con la llave de UN SOLO tipo. Sin esto, cualquier prueba con un
// superusuario pasa por el eje de nivel y no mide la cerradura: dos sabotajes
// —leer el tipo del cuerpo, y dejar pasar el tipo desconocido— se quedaron
// verdes la primera vez justo por eso.
//
// `COMERCIAL_REGISTRO`, la función sembrada, lleva `sco.CREAR` y `fco.CREAR`
// JUNTAS a propósito, así que no sirve para distinguir. La función se arma acá,
// que es exactamente lo que un superusuario concedería.
function conLlaveDeUnTipo(nombre, modulo, accion, sufijo) {
  const u = H.seed(nombre, "MEDIA_MANAGER");
  const fn = H.db.prepare(
    `INSERT INTO functions (code,name,description,area)
     VALUES ('GOS339_${sufijo}','Solo ${modulo}.${accion}','','COMERCIAL')`)
    .run().lastInsertRowid;
  const permId = H.db.prepare(
    "SELECT id FROM permissions WHERE module_code = ? AND action = ?")
    .get(modulo, accion).id;
  H.db.prepare("INSERT INTO function_permissions (function_id,permission_id) VALUES (?,?)")
    .run(fn, permId);
  H.grantFunction(u.id, `GOS339_${sufijo}`);
  return u;
}

test("la llave de un tipo NO abre la de otro", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    // Solo `fco.CREAR`, por el eje aditivo y con el nivel por debajo del piso.
    const soloFco = conLlaveDeUnTipo("gos339_solofco", "fco", "CREAR", "FCO");

    const fco = await pedir("POST", "/documents",
      { token: soloFco.token, body: { ...BASE, type: "FCO" } });
    assert.equal(fco.status, 201,
      `con fco.CREAR tiene que poder crear un FCO: ${JSON.stringify(fco.body)}. ` +
      `Antes de este cambio esa llave no abría NADA.`);

    const sco = await pedir("POST", "/documents",
      { token: soloFco.token, body: { ...BASE, type: "SCO" } });
    assert.equal(sco.status, 403,
      "y NO puede crear un SCO: la llave de la confirmación de venta no es la " +
      "de la confirmación de pedido");
    assert.match(String(sco.body.error), /sco\.CREAR/);

    const spa = await pedir("POST", "/documents",
      { token: soloFco.token, body: { ...BASE, type: "SPA" } });
    assert.equal(spa.status, 403, "ni el contrato, que además pide nivel 75");
  } finally { server.close(); }
});

test("un tipo desconocido no pasa aunque el actor tenga la llave de sco", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const soloSco = conLlaveDeUnTipo("gos339_solosco", "sco", "CREAR", "SCO");
    const r = await pedir("POST", "/documents",
      { token: soloSco.token, body: { ...BASE, type: "CONTRATO_RARO" } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "TIPO_DESCONOCIDO",
      "sin módulo no hay permiso que comprobar, y dejarlo pasar con la llave " +
      "de sco sería abrir la puerta justo en el caso que no se supo clasificar");
    assert.deepEqual(r.body.valid, ["SCO", "FCO", "SPA"],
      "y dice cuáles son, para que quien lo lea no tenga que adivinar");
  } finally { server.close(); }
});

test("el tipo de un documento que ya existe se lee de la BASE, no del cuerpo", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos339_c", "SUPER_ADMIN");
    const c = await pedir("POST", "/documents",
      { token: jefe.token, body: { ...BASE, type: "FCO" } });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const id = c.body.id;

    // Quien tiene SOLO `sco.APROBAR` declara en el cuerpo «este es un SCO»
    // sobre un documento que es FCO. Si la guardia le creyera, le pediría la
    // llave que sí tiene y le dejaría firmar la confirmación de venta ajena.
    const soloSco = conLlaveDeUnTipo("gos339_apsco", "sco", "APROBAR", "APSCO");
    const p = await pedir("PATCH", `/documents/${id}/status`, {
      token: soloSco.token, body: { status: "Firmado", type: "SCO" } });
    assert.equal(p.status, 403,
      `el tipo tiene que salir de la BASE: con el del cuerpo, declarar «este es ` +
      `un SCO» bastaría para firmar un FCO. ${JSON.stringify(p.body)}`);
    assert.match(String(p.body.error), /fco\.APROBAR/,
      "y el 403 nombra el módulo del tipo REAL del documento");
    assert.equal(H.db.prepare("SELECT type, status FROM documents WHERE id = ?")
      .get(id).type, "FCO", "el tipo guardado no lo cambia un campo del cuerpo");
    assert.notEqual(H.db.prepare("SELECT status FROM documents WHERE id = ?")
      .get(id).status, "Firmado", "y no quedó firmado");
  } finally { server.close(); }
});

test("el id del documento es TEXTO: la guardia no lo pasa por Number()", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos339_d", "SUPER_ADMIN");
    const c = await pedir("POST", "/documents",
      { token: jefe.token, body: { ...BASE, type: "SCO" } });
    const id = c.body.id;
    // Mi defecto del ciclo, y lo cazó la prueba de aislamiento: el id de un
    // documento comercial es el consecutivo con su empresa y su año
    // —`SCO-GLV-2026-003`—, y `Number(...)` de eso es NaN. La guardia buscaba
    // el documento por NaN, no encontraba ninguno y respondía 404 sobre los
    // PROPIOS. Se afirma la forma del id para que el defecto no vuelva por
    // otro lado.
    assert.match(String(id), /^[A-Z]{3}-[A-Z]+-\d{4}-\d+$/,
      `el id es texto con esta forma, no un número: ${id}`);
    assert.ok(Number.isNaN(Number(id)),
      "si algún día fuera numérico, esta prueba lo dirá en vez de dejar " +
      "pasar un Number() que vuelve a romper la guardia");

    const p = await pedir("PATCH", `/documents/${id}/status`,
      { token: jefe.token, body: { status: "Firmado" } });
    assert.equal(p.status, 200,
      `la dueña tiene que poder tocar el suyo: ${JSON.stringify(p.body)}`);
  } finally { server.close(); }
});

test("el documento de otra empresa responde 404, no 400 ni 403", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const otra = H.makeOrg("GOS339X", "Otra del grupo");
    const ajeno = H.seed("gos339_otra", "SUPER_ADMIN", { orgId: otra });
    const propio = H.seed("gos339_mio", "SUPER_ADMIN");

    const c = await pedir("POST", "/documents",
      { token: ajeno.token, body: { ...BASE, type: "SCO" } });
    assert.equal(c.status, 201, JSON.stringify(c.body));

    const p = await pedir("PATCH", `/documents/${c.body.id}/status`,
      { token: propio.token, body: { status: "Firmado" } });
    assert.equal(p.status, 404,
      "un 400 ahí diría «tu petición está mal formada» sobre una petición bien " +
      "formada contra un documento ajeno, y de paso lo distinguiría de un id " +
      "que no existe");

    const d = await pedir("DELETE", `/documents/${c.body.id}`,
      { token: propio.token, body: { reason: "prueba" } });
    assert.equal(d.status, 404);
  } finally { server.close(); }
});
