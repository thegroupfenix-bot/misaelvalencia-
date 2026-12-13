"use strict";
// GOS-336 · El requisito de identificación no se podía satisfacer nunca.
//
// DE DÓNDE SALIÓ
//
// La misma pregunta que destapó los maestros del puerto en GOS-335: **¿qué
// tabla base está vacía y deja un módulo trabado?** Pero el primer barrido que
// hice para contestarla estaba MAL y conviene dejarlo escrito: solo miraba
// `INSERT INTO <tabla>` literal dentro de `routes/`, y la mayoría de las
// escrituras del repositorio viven en `services/` y pasan por el creador
// genérico `insertar()` de `entityCreate.js`, que arma el INSERT con el nombre
// de tabla interpolado.
//
// Ese detector acusó a 39 tablas de no tener escritura. Al mirarlas una por
// una: 38 escriben perfectamente. Entre las acusadas estaban `cj_funds`,
// `agro_costings`, `operations_spine` y `suppliers`, cuyas pantallas construí
// yo mismo hace pocos ciclos — que es la señal de que el detector mentía, no
// el código.
//
// EL HALLAZGO, el único real de los 39
//
// `animal_individuals` no la escribe NADIE: cero INSERT en todo el backend,
// directo o por el creador genérico. Solo se lee, en tres sitios.
//
// Y uno de esos tres sitios es el que importa. `healthRequirements`
// ·`expedienteDeLote` cuenta esa tabla para el requisito de clase
// `IDENTIFICACION`:
//
//     identificados >= lote.head_count ? CUMPLE : FALTA
//
// O sea: un lote de 300 cabezas responde «Hay 0 animales identificados y el
// lote tiene 300 cabezas: 300 sin identificar no pueden entrar en un
// certificado» PARA SIEMPRE. Y si el destino declara ese requisito como
// obligatorio —que es lo normal en exportación de ganado en pie— el
// expediente nunca cierra y el certificado sanitario no se puede emitir.
//
// Es la clase exacta de la mortalidad de GOS-264 y de los eventos del lote: un
// evaluador que sabe comprobar algo, y nada con qué alimentarlo. La rama era
// inalcanzable.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1 · Que el requisito SE DÉ VUELTA. No que la ruta exista: que el expediente
//     pase de FALTA a CUMPLE cuando se cargan los animales. Una prueba que
//     solo comprobara el 201 de la ruta se quedaría verde el día que el
//     expediente deje de contar esa tabla.
// 2 · Que se cargue EN TANDA. Con 300 cabezas, de a uno no lo hace nadie y el
//     requisito se queda en FALTA igual.
// 3 · Que no se puedan identificar más animales que cabezas tiene el lote.
// 4 · Que una marca repetida no deje la carga a medias.
// 5 · Que el lote de otra empresa responda 404 y no 403.
// 6 · Que la pantalla llame estas rutas y no invente el medio de
//     identificación.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-identificacion";

const H = require("./helpers/func-harness");
const { sinComentarios: quitar } = require("./helpers/fuente");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Ganaderia.jsx");

function nuevoLote(cabezas, orgId = H.GLV) {
  return H.db.prepare(`INSERT INTO animal_lots
      (lot_code, species_code, head_count, status, origin_country,
       destination_country, organization_id)
      VALUES (?, 'BOVINO', ?, 'ABIERTO', 'CO', 'DZ', ?)`)
    .run(`L336-${Math.random().toString(36).slice(2, 9)}`, cabezas, orgId)
    .lastInsertRowid;
}

// El requisito de identificación, sembrado tal como lo declararía el
// superadministrador para un destino. Sin él la rama no se ejercita.
function exigirIdentificacion() {
  H.db.prepare(`INSERT INTO health_requirements
      (origin_country, destination_country, species_code, requirement_kind,
       name, mandatory, active, legal_basis)
      VALUES ('CO','DZ','BOVINO','IDENTIFICACION',
              'Identificación individual de cada animal', 1, 1,
              'Prueba GOS-336')`).run();
}

function requisitoDeIdentificacion(cuerpo) {
  const lista = cuerpo?.requisitos || cuerpo?.evaluados || cuerpo?.items || [];
  const r = lista.find(x => x.requirement_kind === "IDENTIFICACION");
  assert.ok(r, "el expediente no trae el requisito de identificación: esta " +
               `prueba no mide nada. Vino: ${JSON.stringify(Object.keys(cuerpo || {}))}`);
  return r;
}

test("ESTE es el defecto: el requisito de identificación pasa de FALTA a CUMPLE", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos336_a", "SUPER_ADMIN");
    exigirIdentificacion();
    const lote = nuevoLote(12);

    const antes = await pedir("GET", `/livestock/lots/${lote}/health-dossier`,
                              { token: jefe.token });
    assert.ok(antes.status < 400, `el expediente falló: ${JSON.stringify(antes.body)}`);
    const rAntes = requisitoDeIdentificacion(antes.body);
    assert.equal(rAntes.estado, "FALTA",
      "sin animales cargados el requisito tiene que salir en FALTA");
    assert.match(String(rAntes.motivo), /0 animales identificados/,
      "el motivo tiene que decir cuántos hay y cuántos faltan");

    // La tanda: doce animales de una sola vez, que es como se cargan.
    const carga = await pedir("POST", `/livestock/lots/${lote}/individuals`, {
      token: jefe.token,
      body: { desde: 1, hasta: 12, prefijo: "CO", tag_kind: "CARAVANA" },
    });
    assert.ok(carga.status < 400, `la carga falló: ${JSON.stringify(carga.body)}`);
    assert.equal(carga.body.creados, 12, "la tanda crea los doce de una vez");
    assert.equal(carga.body.identificacion_completa, true,
      "doce de doce cierra la identificación, y el servidor tiene que decirlo");

    const despues = await pedir("GET", `/livestock/lots/${lote}/health-dossier`,
                                { token: jefe.token });
    const rDespues = requisitoDeIdentificacion(despues.body);
    assert.equal(rDespues.estado, "CUMPLE",
      "ESTE es el defecto: se cargaron los doce animales y el requisito seguía " +
      "en FALTA, así que el certificado sanitario no se podía emitir nunca");
    assert.match(String(rDespues.evidencia), /12 de 12/,
      "la evidencia tiene que mostrar el conteo que la autoridad va a mirar");
  } finally { server.close(); }
});

test("el prefijo y el relleno arman la marca que va impresa", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos336_b", "SUPER_ADMIN");
    const lote = nuevoLote(5);
    await pedir("POST", `/livestock/lots/${lote}/individuals`, {
      token: jefe.token,
      body: { desde: 8, hasta: 11, prefijo: "CO", ancho: 4,
              tag_kind: "BOLO_RUMINAL", sex: "MACHO" },
    });
    const r = await pedir("GET", `/livestock/lots/${lote}/individuals`,
                          { token: jefe.token });
    const marcas = (r.body.animales || []).map(a => a.tag_number);
    assert.deepEqual(marcas, ["CO0008", "CO0009", "CO0010", "CO0011"],
      "el rango se expande con prefijo y relleno, que es como vienen numeradas");
    assert.equal(r.body.animales[0].tag_kind, "BOLO_RUMINAL",
      "el medio se guarda como se eligió: no se puede caer al CARAVANA del esquema");
    assert.equal(r.body.animales[0].sex, "MACHO");
    assert.equal(r.body.faltan_por_identificar, 1,
      "el lote tiene 5 cabezas y se cargaron 4: falta una");
  } finally { server.close(); }
});

test("no se pueden identificar más animales que cabezas tiene el lote", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos336_c", "SUPER_ADMIN");
    const lote = nuevoLote(3);

    // Un dígito de más en el «hasta»: el rango se rechaza antes de crear nada.
    const rango = await pedir("POST", `/livestock/lots/${lote}/individuals`, {
      token: jefe.token, body: { desde: 1, hasta: 300, tag_kind: "CARAVANA" } });
    assert.equal(rango.body.ok, false);
    assert.equal(rango.body.error, "RANGO_SUPERA_EL_LOTE");

    // Y la suma con lo ya registrado también: dos más dos en un lote de tres.
    await pedir("POST", `/livestock/lots/${lote}/individuals`, {
      token: jefe.token, body: { desde: 1, hasta: 2, tag_kind: "CARAVANA" } });
    const segunda = await pedir("POST", `/livestock/lots/${lote}/individuals`, {
      token: jefe.token, body: { desde: 5, hasta: 6, tag_kind: "CARAVANA" } });
    assert.equal(segunda.body.error, "SUPERA_LAS_CABEZAS_DEL_LOTE",
      "dos ya registrados más dos nuevos en un lote de tres es imposible");
    assert.equal(segunda.body.ya_identificados, 2,
      "el error dice cuántos había, para que el usuario sepa qué pasó");

    const quedan = H.db.prepare(
      "SELECT COUNT(*) c FROM animal_individuals WHERE lot_id = ?").get(lote).c;
    assert.equal(quedan, 2, "el rechazo no creó ninguno de los dos que pedía");
  } finally { server.close(); }
});

test("una marca repetida no deja la carga a medias, y dice cuál", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos336_d", "SUPER_ADMIN");
    const lote = nuevoLote(20);
    await pedir("POST", `/livestock/lots/${lote}/individuals`, {
      token: jefe.token, body: { desde: 5, hasta: 5, tag_kind: "CARAVANA" } });

    // Un rango que pisa la marca 5 ya registrada.
    const choque = await pedir("POST", `/livestock/lots/${lote}/individuals`, {
      token: jefe.token, body: { desde: 3, hasta: 7, tag_kind: "CARAVANA" } });
    assert.equal(choque.body.error, "MARCA_YA_REGISTRADA");
    assert.deepEqual(choque.body.marcas, ["5"],
      "el error dice CUÁL marca repitió: sin eso hay que adivinar entre 300");

    const total = H.db.prepare(
      "SELECT COUNT(*) c FROM animal_individuals WHERE lot_id = ?").get(lote).c;
    assert.equal(total, 1,
      "todo o nada: una carga a medias dejaría el lote identificado hasta un " +
      "punto que nadie sabe");

    // La lista cerrada VALIDA, no solo se expone.
    const medio = await pedir("POST", `/livestock/lots/${lote}/individuals`, {
      token: jefe.token, body: { desde: 30, hasta: 30, tag_kind: "chapeta" } });
    assert.equal(medio.body.error, "MEDIO_INVALIDO",
      "un texto libre haría que «chapeta» y «CARAVANA» cuenten como medios " +
      "distintos en el mismo lote");
  } finally { server.close(); }
});

test("el lote de otra empresa responde 404, no 403", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const otra = H.makeOrg("GOS336X", "Otra del grupo");
    const ajeno = nuevoLote(10, otra);
    const jefe = H.seed("gos336_e", "SUPER_ADMIN");

    const leer = await pedir("GET", `/livestock/lots/${ajeno}/individuals`,
                             { token: jefe.token });
    assert.equal(leer.status, 404,
      "decir «no tiene permiso» ya revela que el lote de la otra empresa existe");

    const crear = await pedir("POST", `/livestock/lots/${ajeno}/individuals`, {
      token: jefe.token, body: { desde: 1, hasta: 2, tag_kind: "CARAVANA" } });
    assert.equal(crear.body.error, "LOTE_NO_ENCONTRADO",
      "tampoco se le pueden colgar animales al lote de otra empresa");

    const colados = H.db.prepare(
      "SELECT COUNT(*) c FROM animal_individuals WHERE lot_id = ?").get(ajeno).c;
    assert.equal(colados, 0, "no se coló ninguno al lote ajeno");
  } finally { server.close(); }
});

test("la pantalla llama las rutas y pide el medio al servidor", () => {
  const p = quitar(fs.readFileSync(PANTALLA, "utf8"));

  const i = p.indexOf("function IdentificacionDelLote");
  assert.ok(i > 0,
    "no existe la pantalla de identificación: sin ella el requisito se queda " +
    "en FALTA aunque la ruta exista");
  const bloque = p.slice(i, p.indexOf("\nfunction ", i + 10));

  assert.match(bloque, /apiFetch\(`\/livestock\/lots\/\$\{lote\}\/individuals`/,
    "la pantalla no crea animales: volvería a ser una pantalla de solo lectura");
  assert.match(bloque, /useDatos\("\/livestock\/tag-kinds"\)/,
    "los medios de identificación tienen que venir del servidor, no de una " +
    "lista escrita acá que se desfase");
  assert.match(bloque, /cat\.datos\?\.tag_kinds \|\| \[\]/,
    "la pantalla tiene que recorrer la lista del servidor, no nombres fijos");

  // El medio NO se preselecciona: el esquema trae DEFAULT 'CARAVANA' y
  // aceptarlo registraría como caravana un lote marcado con bolo ruminal.
  assert.match(bloque, /tag_kind: ""/,
    "el medio arranca vacío a propósito: preseleccionarlo pondría en el " +
    "certificado un medio que nadie eligió");
  assert.match(bloque, /disabled=\{obrando \|\| cuantos === 0 \|\| !f\.tag_kind \|\| seExcede\}/,
    "el botón tiene que estar deshabilitado sin medio, sin rango o con un " +
    "rango que excede: el aviso llega antes de intentar, no después");
});
