"use strict";
// ─── GOS-124 · LOS ADJUNTOS DE LA REMISIÓN Y DEL ACTA ───────────────────────
//
// Lo pidió el dueño: «poder tener la opción de cargar archivos en PDF o JPG de
// recibos de campo o facturas de terceros».
//
// La remisión y el acta son los dos papeles que de verdad se firman —uno en el
// patio, el otro en la bodega del cliente— y la foto del papel firmado es la
// prueba: lo que el sistema guarda es el CÁLCULO, y lo que un transportador
// discute es la FIRMA.
//
// LO QUE ESTAS PRUEBAS DEFIENDEN, Y LO QUE NO PUEDEN
//
// No pueden comprobar una subida completa: en este entorno no hay
// almacenamiento de archivos configurado, y el sistema responde 503 a
// propósito en vez de registrar una fila que apunte a un archivo que no se
// guardó. Eso TAMBIÉN se comprueba, porque es la decisión que importa: un
// documento que dice tener su respaldo y no lo tiene es peor que uno sin
// respaldo.
//
// Lo que sí se comprueba del todo: que el endpoint existe en los dos módulos,
// que rechaza lo que no es un soporte, que no acepta un tipo de adjunto
// inventado, y que no se puede adjuntar al documento de otra empresa.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-adjuntos-firmados";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, base, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  base = s.base;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const ADMIN = H.seed("adj_admin", "SUPER_ADMIN");

let seq = 0;
function despacho() {
  const organization_id = db.prepare(
    "SELECT organization_id FROM users WHERE id = ?").get(ADMIN.id).organization_id;
  return db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, driver_name, client_name,
     product, cargo_measure, planned_kg, net_kg, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    `DSP-ADJ-${++seq}`, "CREADO", "Transportes Adjunto", "ADJ100", "Luis Díaz",
    "Cliente Adjunto", "Urea", "PESO", 32000, 31400, organization_id).lastInsertRowid;
}

// Sube un archivo de verdad por multipart. Se arma a mano y no con una librería
// porque el arnés tiene que mandar lo que manda un navegador: si lo armara de
// otra forma, estaría probando mi forma y no la del sistema.
async function subir(ruta, { token, nombre, tipo, contenido, kind }) {
  const limite = "----GOSPRUEBA" + Math.random().toString(36).slice(2);
  const partes = [];
  if (kind !== undefined) {
    partes.push(`--${limite}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n`);
  }
  if (nombre !== undefined) {
    partes.push(`--${limite}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${nombre}"\r\n` +
      `Content-Type: ${tipo}\r\n\r\n${contenido}\r\n`);
  }
  partes.push(`--${limite}--\r\n`);
  const res = await fetch(`${base}${ruta}`, {
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${limite}`,
               Cookie: `glv_token=${token}` },
    body: partes.join(""),
  });
  let body = null;
  try { body = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body };
}

describe("Los adjuntos del papel firmado", () => {

let remisionId, actaId;
before(async () => {
  const id = despacho();
  const rem = await call("POST", "/remissions",
    { token: ADMIN.token, body: { dispatch_id: id } });
  assert.equal(rem.status, 200, JSON.stringify(rem.body));
  remisionId = rem.body.id;

  const acta = await call("POST", "/receptions", { token: ADMIN.token,
    body: { dispatch_id: id, place: "BODEGA_CLIENTE", received_kg: 31400 } });
  assert.equal(acta.status, 201, JSON.stringify(acta.body));
  actaId = acta.body.id;
});

// ─── El endpoint existe en los dos módulos ──────────────────────────────────

for (const [que, ruta, kind] of [
  ["la remisión", () => `/remissions/${remisionId}/attachments`, "REMISION_FIRMADA"],
  ["el acta",     () => `/receptions/${actaId}/attachments`,     "ACTA_FIRMADA"],
]) {
  test(`${que} acepta la carga del papel firmado y la intenta guardar`, async () => {
    const r = await subir(ruta(), { token: ADMIN.token, kind,
      nombre: "firmado.pdf", tipo: "application/pdf", contenido: "%PDF-1.4 firmado" });
    // Sin almacenamiento configurado la respuesta correcta es 503: registrar la
    // fila sin el archivo haría creer al documento que tiene su respaldo.
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(r.body.error, "ALMACENAMIENTO_NO_CONFIGURADO");
    assert.match(r.body.detail, /respaldo/);
    // Y lo que de verdad importa: NO quedó fila.
    const tabla = que === "la remisión"
      ? "ct_remission_attachments" : "ct_reception_attachments";
    const n = db.prepare(`SELECT COUNT(*) n FROM ${tabla}`).get().n;
    assert.equal(n, 0, "sin archivo guardado no se registra el adjunto");
  });

  test(`${que} rechaza lo que no es un soporte, y con 400`, async () => {
    // GOS-124 · Esto destapó un defecto del ayudante COMPARTIDO, así que
    // afectaba también a caja menor y al documento soporte desde el principio:
    // cuando el filtro rechazaba un archivo, multer lanzaba y el cliente
    // recibía 500 «Error interno del servidor» con el motivo enterrado en
    // `_detail`.
    //
    // Dos cosas mal: el archivo inválido es del cliente —es un 400— y el
    // motivo, que es lo único que sirve para corregir, quedaba donde ninguna
    // pantalla lo lee.
    const r = await subir(ruta(), { token: ADMIN.token, kind,
      nombre: "virus.exe", tipo: "application/octet-stream", contenido: "MZ" });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "ARCHIVO_NO_ADMITIDO");
    assert.match(r.body.detail, /\.exe/,
      "el motivo va en la respuesta, no en el _detail de un 500");
  });

  test(`${que} rechaza un tipo que no es PDF ni foto`, async () => {
    const r = await subir(ruta(), { token: ADMIN.token, kind,
      nombre: "hoja.xlsx", tipo: "application/vnd.ms-excel", contenido: "PK" });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.detail, /PDF y fotos/);
  });

  test(`${que} rechaza un tipo de adjunto inventado`, async () => {
    const r = await subir(ruta(), { token: ADMIN.token, kind: "LO_QUE_SEA",
      nombre: "firmado.pdf", tipo: "application/pdf", contenido: "%PDF-1.4" });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "TIPO_DE_ADJUNTO_INVALIDO");
    assert.ok(Array.isArray(r.body.valid) && r.body.valid.includes(kind),
      "dice cuáles valen, que es lo que hace falta para corregir");
  });

  test(`${que} pide el archivo cuando no llega ninguno`, async () => {
    const r = await subir(ruta(), { token: ADMIN.token, kind });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "ARCHIVO_REQUERIDO");
  });
}

// ─── GOS-125 · EL TIPO, POR CONTENIDO Y NO POR LO QUE DIGA NADIE ───────────
//
// El inventario de soportes lo pedía —«tipo verificado por contenido, no por
// extensión: un .pdf puede ser cualquier cosa»— y NO estaba hecho. Yo marqué la
// fila como «tipo verificado» en el informe anterior, y era mi palabra contra
// el código: el filtro comprobaba el tipo que declara el NAVEGADOR y la
// extensión del nombre. Las dos las escribe quien sube.

test("un ejecutable renombrado a .pdf y declarado PDF se rechaza", async () => {
  // El caso completo: extensión correcta, tipo declarado correcto, contenido
  // de ejecutable. Antes pasaba las dos comprobaciones y quedaba guardado como
  // soporte contable de un gasto.
  const r = await subir(`/remissions/${remisionId}/attachments`,
    { token: ADMIN.token, kind: "REMISION_FIRMADA", nombre: "recibo.pdf",
      tipo: "application/pdf", contenido: "MZ\u0090\u0000 ejecutable disfrazado" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "CONTENIDO_NO_ES_UN_SOPORTE");
  assert.match(r.body.detail, /bytes del archivo/);
});

test("el PDF de verdad pasa la comprobación de contenido", async () => {
  // La otra mitad: si el guardia rechazara también lo legítimo, nadie podría
  // adjuntar nada. Llega al 503 del almacenamiento, que es pasar el contenido.
  const r = await subir(`/remissions/${remisionId}/attachments`,
    { token: ADMIN.token, kind: "REMISION_FIRMADA", nombre: "firmado.pdf",
      tipo: "application/pdf", contenido: "%PDF-1.4 esto sí es un pdf" });
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.equal(r.body.error, "ALMACENAMIENTO_NO_CONFIGURADO");
});

test("las firmas de los cinco formatos admitidos se reconocen", () => {
  // Se prueba la función directamente además del endpoint: por HTTP no se
  // puede mandar un HEIC de verdad sin traer un archivo binario al repositorio,
  // y las firmas son lo que decide.
  const { tipoPorContenido } = require("../routes/_adjuntos");
  const relleno = Buffer.alloc(16);
  const casos = [
    ["application/pdf", Buffer.concat([Buffer.from("%PDF-1.7"), relleno])],
    ["image/jpeg", Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), relleno])],
    ["image/png", Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), relleno])],
    ["image/webp", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4),
                                  Buffer.from("WEBP"), relleno])],
    ["image/heic", Buffer.concat([Buffer.alloc(4), Buffer.from("ftyp"),
                                  Buffer.from("heic"), relleno])],
  ];
  for (const [esperado, buffer] of casos) {
    assert.equal(tipoPorContenido(buffer), esperado);
  }
  // Y lo que no es ninguno de los cinco.
  assert.equal(tipoPorContenido(Buffer.concat([Buffer.from("MZ"), relleno])), null);
  assert.equal(tipoPorContenido(Buffer.from("corto")), null,
    "un archivo más corto que la firma más larga no se puede identificar");
});

test("el conteo de adjuntos por documento tiene tope", () => {
  // El inventario lo pedía —«tamaño máximo y conteo máximo por documento, o un
  // teléfono con la cámara en máxima resolución llena el disco en una semana»—
  // y faltaba el conteo. No se puede probar por HTTP sin almacenamiento, así
  // que se comprueba que el tope exista y sea un número de verdad.
  const { MAX_ADJUNTOS_POR_DOCUMENTO } = require("../routes/_adjuntos");
  assert.ok(Number.isInteger(MAX_ADJUNTOS_POR_DOCUMENTO) &&
            MAX_ADJUNTOS_POR_DOCUMENTO > 0 && MAX_ADJUNTOS_POR_DOCUMENTO <= 50,
    `el tope es ${MAX_ADJUNTOS_POR_DOCUMENTO}: un tope enorme no es un tope`);
});

// ─── El documento tiene que existir Y ser de la empresa ─────────────────────

test("no se adjunta a un documento que no existe", async () => {
  const r = await subir("/remissions/999999/attachments", { token: ADMIN.token,
    kind: "REMISION_FIRMADA", nombre: "x.pdf", tipo: "application/pdf",
    contenido: "%PDF" });
  assert.equal(r.status, 404, JSON.stringify(r.body));
});

test("no se adjunta a la remisión de otra empresa", async () => {
  // El orden importa y está medido: el documento se comprueba ANTES de guardar
  // el archivo. Al revés quedaría un archivo huérfano en el almacenamiento por
  // cada intento contra un documento ajeno.
  const otraOrg = db.prepare(`INSERT INTO organizations (code,name,kind,status,base_currency)
    VALUES ('ADJB','Empresa B adjuntos','PROPIA','ACTIVA','USD')`).run().lastInsertRowid;
  const deB = H.seed("adj_b", "SUPER_ADMIN", { orgId: otraOrg });

  const r = await subir(`/remissions/${remisionId}/attachments`, { token: deB.token,
    kind: "REMISION_FIRMADA", nombre: "x.pdf", tipo: "application/pdf",
    contenido: "%PDF" });
  assert.equal(r.status, 404, JSON.stringify(r.body),
    "404 y no 403: un 403 confirmaría que esa remisión existe");
});

// ─── La huella, que es para lo que sirve el adjunto ─────────────────────────

test("la tabla guarda la huella del archivo, no solo su nombre", () => {
  // No se puede comprobar con una subida real en este entorno, así que se
  // comprueba lo que hace que la subida sirva: que la columna exista y sea
  // obligatoria. Un adjunto que se puede reemplazar sin que se note no sirve
  // como soporte, y eso es lo que la huella impide.
  for (const t of ["ct_remission_attachments", "ct_reception_attachments"]) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all();
    const sha = cols.find(c => c.name === "sha256");
    assert.ok(sha, `${t} no guarda la huella del archivo`);
    assert.equal(sha.notnull, 1, `${t}.sha256 tiene que ser obligatoria`);
    const ref = cols.find(c => c.name === "storage_ref");
    assert.equal(ref.notnull, 1,
      `${t}.storage_ref obligatoria: una fila sin referencia es un adjunto que ` +
      `dice existir y no está`);
  }
});

test("el adjunto cuelga del documento con llave foránea", () => {
  // Es el motivo por el que son dos tablas y no una genérica con
  // `entity_type`: una tabla genérica no puede tener esta llave, y el día que
  // alguien borre un acta quedarían adjuntos apuntando a un número que ya no
  // existe. Un soporte huérfano es lo que no debe pasar con una prueba.
  for (const [t, padre] of [["ct_remission_attachments", "ct_remissions"],
                            ["ct_reception_attachments", "ct_receptions"]]) {
    const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
    assert.ok(fks.some(f => f.table === padre && f.from === "document_id"),
      `${t} no referencia ${padre}`);
  }
});

});
