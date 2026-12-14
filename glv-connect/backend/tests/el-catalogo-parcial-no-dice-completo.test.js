"use strict";
// GOS-337 · Un catálogo PARCIAL decía COMPLETO.
//
// DE DÓNDE SALIÓ
//
// El dueño contestó la P2 así: «debemos trabajar requisitos reales que exigen
// […] podrías trabajar los que hoy exigen toda la zona MENA, Argelia, China,
// los del golfo pérsico», y los de origen de Brasil, Colombia, Uruguay,
// Argentina y Chile.
//
// Antes de cargar un solo requisito medí qué hace el expediente con lo que ya
// hay, y ahí estaba el defecto:
//
//   · Con CERO requisitos, el expediente responde `SIN_REQUISITOS` y avisa:
//     «Eso NO quiere decir que el destino no exija nada: quiere decir que
//     nadie los ha cargado. Consúltelos con la autoridad antes de embarcar.»
//     Eso está BIEN y conviene dejarlo escrito, porque es lo que el cambio de
//     este ciclo protege.
//
//   · Con UN requisito cargado de los doce que una ruta real exige, y ese uno
//     satisfecho, respondía `verdicto: "COMPLETO"` con `aviso: null`.
//
// O SEA: cargar los requisitos reales a medias habría sido PEOR que no
// cargarlos. Sin catálogo el sistema manda a consultar a la autoridad; con
// tres de doce habría dicho «completo» sin una sola salvedad, y alguien
// embarca contra ese verde.
//
// Por eso este ciclo va antes del que el dueño pidió, y la diferencia se le
// explica: su encargo sigue en pie, lo que cambia es el orden.
//
// POR QUÉ LA CONFIRMACIÓN ES DE UNA PERSONA Y NO UN CONTEO
//
// El sistema no puede saber cuántos requisitos faltan que nadie cargó. No hay
// número de filas, ni porcentaje, ni heurística que lo sepa: la información no
// está en la base. Solo alguien que miró la fuente puede afirmarlo, y por eso
// la fuente es obligatoria y queda escrita junto a su nombre en el expediente.
//
// Es la misma razón por la que un requisito de clase no automática sale MANUAL
// en vez de darse por cumplido, y por la que el dictamen no se firma solo.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1 · Que un catálogo parcial NO lea COMPLETO, y que lo diga con su propio
//     nombre en vez de un sinónimo de «completo».
// 2 · Que confirmar la ruta sí lo lleve a COMPLETO — si no, el estado nuevo
//     sería un callejón sin salida y nadie podría cerrar un expediente.
// 3 · Que no se pueda confirmar una ruta VACÍA, que diría «no exige nada».
// 4 · Que la confirmación exija fuente: es la fila que APAGA el aviso.
// 5 · Que retirar la confirmación vuelva a poner la advertencia.
// 6 · Que el caso de cero requisitos siga avisando como antes.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-catalogo-ruta";

const H = require("./helpers/func-harness");
const { sinComentarios: quitar } = require("./helpers/fuente");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Ganaderia.jsx");

// Cada caso usa su propio destino para no pisar las filas del vecino: el
// catálogo de requisitos es COMÚN a las tres empresas a propósito.
function sembrarRuta(destino, cuantos = 1) {
  for (let i = 0; i < cuantos; i++) {
    H.db.prepare(`INSERT INTO health_requirements
        (origin_country, destination_country, species_code, requirement_kind,
         name, mandatory, active, legal_basis)
        VALUES ('CO', ?, 'BOV_NOVILLO', 'IDENTIFICACION', ?, 1, 1, 'fuente x')`)
      .run(destino, `Identificación ${i + 1}`);
  }
}

function nuevoLote(destino, cabezas = 2) {
  return H.db.prepare(`INSERT INTO animal_lots
      (lot_code, species_code, head_count, status, origin_country,
       destination_country, organization_id)
      VALUES (?, 'BOV_NOVILLO', ?, 'ABIERTO', 'CO', ?, ?)`)
    .run(`L337-${Math.random().toString(36).slice(2, 9)}`, cabezas, destino, H.GLV)
    .lastInsertRowid;
}

test("ESTE es el defecto: con un requisito de doce decía COMPLETO", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos337_a", "SUPER_ADMIN");
    sembrarRuta("DZ", 1);
    const lote = nuevoLote("DZ");
    await pedir("POST", `/livestock/lots/${lote}/individuals`,
      { token: jefe.token, body: { desde: 1, hasta: 2, tag_kind: "CARAVANA" } });

    const exp = await pedir("GET", `/livestock/lots/${lote}/health-dossier`,
                            { token: jefe.token });
    assert.equal(exp.body.cumplen, 1, "el requisito cargado se cumple");
    assert.equal(exp.body.faltan, 0, "y no falta ninguno de los cargados");

    assert.notEqual(exp.body.verdicto, "COMPLETO",
      "ESTE es el defecto: todo lo CARGADO se cumple, nadie confirmó que lo " +
      "cargado sea todo lo que el destino exige, y el veredicto decía COMPLETO");
    assert.equal(exp.body.verdicto, "CUMPLE_LO_CARGADO",
      "y lo dice con su propio nombre: un sinónimo de «completo» sería la " +
      "mentira que este cambio existe para no decir");
    assert.equal(exp.body.catalogo_confirmado, false);
    assert.match(String(exp.body.aviso), /nadie ha confirmado/,
      "antes el aviso venía en NULO, que es lo que hacía el verde creíble");
  } finally { server.close(); }
});

test("confirmar la ruta sí lleva el expediente a COMPLETO", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos337_b", "SUPER_ADMIN");
    sembrarRuta("MA", 2);
    const lote = nuevoLote("MA");
    await pedir("POST", `/livestock/lots/${lote}/individuals`,
      { token: jefe.token, body: { desde: 1, hasta: 2, tag_kind: "CARAVANA" } });

    const conf = await pedir("POST", "/livestock/requirement-routes", {
      token: jefe.token,
      body: { origin_country: "CO", destination_country: "MA",
              species_code: "BOV_NOVILLO",
              source: "Certificado bilateral ICA, revisión de 2026-03" } });
    assert.ok(conf.status < 400, `la confirmación falló: ${JSON.stringify(conf.body)}`);
    assert.equal(conf.body.requisitos_al_confirmar, 2,
      "la respuesta dice CUÁNTOS requisitos había al confirmar: eso es lo que " +
      "se confirmó, y mañana se puede comparar contra lo que hay");

    const exp = await pedir("GET", `/livestock/lots/${lote}/health-dossier`,
                            { token: jefe.token });
    assert.equal(exp.body.verdicto, "COMPLETO",
      "sin este camino el estado nuevo sería un callejón sin salida y nadie " +
      "podría cerrar un expediente nunca");
    assert.equal(exp.body.catalogo_confirmado, true);
    assert.match(String(exp.body.catalogo_fuente), /Certificado bilateral/,
      "la fuente viaja al expediente: es lo que se le responde a quien " +
      "pregunte por qué el lote salió");
    assert.equal(exp.body.aviso, null, "y el aviso se apaga, pero solo acá");
  } finally { server.close(); }
});

test("no se confirma una ruta vacía, ni sin decir contra qué", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos337_c", "SUPER_ADMIN");

    // Vacía: confirmarla diría «este destino no exige nada».
    const vacia = await pedir("POST", "/livestock/requirement-routes", {
      token: jefe.token,
      body: { origin_country: "CO", destination_country: "SA",
              species_code: "BOV_NOVILLO",
              source: "Consulta telefónica del 2026-03-04" } });
    assert.equal(vacia.body.error, "RUTA_SIN_REQUISITOS",
      "confirmar un catálogo vacío diría que el destino no exige nada, y eso " +
      "no es cierto de ningún destino");

    sembrarRuta("SA", 1);

    // Sin fuente: esta fila es la que APAGA el aviso del expediente.
    const sinFuente = await pedir("POST", "/livestock/requirement-routes", {
      token: jefe.token,
      body: { origin_country: "CO", destination_country: "SA",
              species_code: "BOV_NOVILLO", source: "ok" } });
    assert.equal(sinFuente.body.error, "FUENTE_REQUERIDA",
      "un requisito sin fuente se carga y queda MARCADO; esta confirmación no " +
      "admite esa excepción, porque es la que hace callar la advertencia");

    // Y sin especie: lo que exige Argelia para bovino no es lo de ovino.
    const sinEspecie = await pedir("POST", "/livestock/requirement-routes", {
      token: jefe.token,
      body: { origin_country: "CO", destination_country: "SA",
              source: "Certificado bilateral de 2026, anexo II" } });
    assert.equal(sinEspecie.body.error, "RUTA_INCOMPLETA");

    // Y con una especie que no existe en el catálogo. Esto lo encontré al
    // escribir la prueba: mis propios casos usaban «BOVINO», que NO es un
    // código del catálogo —los reales son BOV_NOVILLO, OVI_CORDERO…— y la
    // confirmación lo aceptaba, mientras que cargar un requisito con esa
    // especie sí se rechazaba desde antes.
    //
    // La consecuencia: quedaría una fila diciendo que CO→DZ (BOVINO) está
    // confirmada, ningún lote viaja con esa especie, y el expediente seguiría
    // advirtiendo sin que nadie entienda por qué. Una confirmación que no
    // confirma nada es peor que ninguna.
    const especieInventada = await pedir("POST", "/livestock/requirement-routes", {
      token: jefe.token,
      body: { origin_country: "CO", destination_country: "SA",
              species_code: "BOVINO",
              source: "Certificado bilateral de 2026, anexo II" } });
    assert.equal(especieInventada.body.error, "ESPECIE_DESCONOCIDA",
      "la especie va contra el catálogo, igual que al cargar un requisito: una " +
      "confirmación sobre una especie que no existe no la aplica ningún lote");
  } finally { server.close(); }
});

test("retirar la confirmación vuelve a poner la advertencia", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos337_d", "SUPER_ADMIN");
    sembrarRuta("EG", 1);
    const lote = nuevoLote("EG");
    await pedir("POST", `/livestock/lots/${lote}/individuals`,
      { token: jefe.token, body: { desde: 1, hasta: 2, tag_kind: "CARAVANA" } });
    await pedir("POST", "/livestock/requirement-routes", {
      token: jefe.token,
      body: { origin_country: "CO", destination_country: "EG",
              species_code: "BOV_NOVILLO",
              source: "Protocolo sanitario bilateral, versión 2026" } });

    const antes = await pedir("GET", `/livestock/lots/${lote}/health-dossier`,
                              { token: jefe.token });
    assert.equal(antes.body.verdicto, "COMPLETO");

    // Sin motivo no se retira: el expediente vuelve a advertir y quien lo lea
    // tiene que saber qué cambió.
    const pelado = await pedir("POST", "/livestock/requirement-routes/withdraw", {
      token: jefe.token,
      body: { origin_country: "CO", destination_country: "EG",
              species_code: "BOV_NOVILLO" } });
    assert.equal(pelado.body.error, "MOTIVO_REQUERIDO");

    const quitada = await pedir("POST", "/livestock/requirement-routes/withdraw", {
      token: jefe.token,
      body: { origin_country: "CO", destination_country: "EG",
              species_code: "BOV_NOVILLO",
              reason: "Egipto publicó exigencias nuevas en octubre de 2026" } });
    assert.ok(quitada.status < 400, JSON.stringify(quitada.body));

    const despues = await pedir("GET", `/livestock/lots/${lote}/health-dossier`,
                                { token: jefe.token });
    assert.equal(despues.body.verdicto, "CUMPLE_LO_CARGADO",
      "una ruta confirmada en 2024 no sigue confirmada cuando el destino " +
      "cambia lo que exige");
    assert.equal(despues.body.catalogo_confirmado, false);
  } finally { server.close(); }
});

test("el caso de CERO requisitos sigue avisando, que es lo que esto protege", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos337_e", "SUPER_ADMIN");
    const lote = nuevoLote("KW");

    const exp = await pedir("GET", `/livestock/lots/${lote}/health-dossier`,
                            { token: jefe.token });
    assert.equal(exp.body.verdicto, "SIN_REQUISITOS");
    assert.match(String(exp.body.aviso), /nadie los ha cargado/,
      "este aviso es el que el cambio de este ciclo protege: sin él, cargar " +
      "tres requisitos de doce habría sido mejor que no cargar ninguno, y es " +
      "al revés");
  } finally { server.close(); }
});

// El catálogo de rutas es COMÚN a las tres empresas a propósito: lo que exige
// Argelia no cambia según quién exporte, y separarlo haría que cada empresa
// mantuviera su copia —y la copia que nadie actualiza es la que embarca mal—.
//
// Pero el NOMBRE de quien confirmó no es común. Es el mismo defecto que cerré
// en la bitácora del cliente en GOS-221: la empresa B viendo quién de la A hizo
// qué. Queda la procedencia —alguien confirmó, y contra qué fuente— sin nombrar
// a una persona ajena.
//
// POR QUÉ ESTA PRUEBA EXISTE Y NO ENSANCHÉ LA DETECTORA DE FUGAS
//
// La detectora cazó mi primera versión del nombre en el expediente
// —`SELECT name FROM users WHERE id = ?` sin filtro— pero NO caza la misma fuga
// cuando viene por un `LEFT JOIN users`. Sabotear el JOIN de la lista la deja
// verde.
//
// Medí el hueco antes de decidir: 95 JOIN sobre tablas acotadas sin filtro en
// la misma línea. Revisé tres a mano y dos NO son fuga —la convención del
// repositorio alía el filtro de alcance a la tabla unida, `filtro(req, "f")`, y
// eso aparece en la línea siguiente—. O sea que ensanchar la detectora daría
// decenas de acusaciones falsas, y a la tercera acusación falsa nadie vuelve a
// leerla. Así que la propiedad se defiende acá, con conducta, que es lo que
// importa.
test("el nombre de quien confirmó no cruza de empresa, la fuente sí", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const otra = H.makeOrg("GOS337X", "Otra del grupo");
    const ajeno = H.seed("gos337_otra", "SUPER_ADMIN", { orgId: otra });
    const propio = H.seed("gos337_mia", "SUPER_ADMIN");
    sembrarRuta("OM", 1);

    const conf = await pedir("POST", "/livestock/requirement-routes", {
      token: ajeno.token,
      body: { origin_country: "CO", destination_country: "OM",
              species_code: "BOV_NOVILLO",
              source: "Protocolo del Sultanato, anexo de 2026" } });
    assert.ok(conf.status < 400, JSON.stringify(conf.body));

    // Quien confirmó lo ve con su nombre.
    const suya = await pedir("GET", "/livestock/requirement-routes",
                             { token: ajeno.token });
    const laSuya = suya.body.rutas.find(r => r.destination_country === "OM");
    assert.equal(laSuya.confirmed_by_name, "gos337_otra");

    // La otra empresa ve que está confirmada y contra qué, sin el nombre.
    const vista = await pedir("GET", "/livestock/requirement-routes",
                              { token: propio.token });
    const laVista = vista.body.rutas.find(r => r.destination_country === "OM");
    assert.ok(laVista, "la ruta confirmada tiene que verse: el catálogo es común");
    assert.match(String(laVista.source), /Sultanato/,
      "la fuente SÍ cruza: es lo que hace defendible el veredicto");
    assert.equal(laVista.confirmed_by_name, "otra empresa del grupo",
      "el nombre del empleado de otra empresa no es asunto de quien lee, y un " +
      "«—» a secas haría creer que nadie la confirmó");

    // Y lo mismo en el expediente, que es donde se lee el veredicto.
    const lote = nuevoLote("OM");
    await pedir("POST", `/livestock/lots/${lote}/individuals`,
      { token: propio.token, body: { desde: 1, hasta: 2, tag_kind: "CARAVANA" } });
    const exp = await pedir("GET", `/livestock/lots/${lote}/health-dossier`,
                            { token: propio.token });
    assert.equal(exp.body.verdicto, "COMPLETO");
    assert.equal(exp.body.catalogo_confirmado_por, "otra empresa del grupo");
    assert.match(String(exp.body.catalogo_fuente), /Sultanato/);
  } finally { server.close(); }
});

test("la pantalla ofrece confirmar y muestra quién confirmó", () => {
  const p = quitar(fs.readFileSync(PANTALLA, "utf8"));

  // LA TRAMPA DEL SUBCADENA, por decimocuarta vez en esta sesión: buscar
  // `"function RutasConfirmadas"` encaja DENTRO de `function RutasConfirmadasX`,
  // así que el sabotaje que le cambia el nombre al componente —y con él la
  // llamada que lo monta— dejaba la prueba verde. Se busca el nombre COMPLETO,
  // con su paréntesis, y se comprueba aparte que algo lo monte.
  const i = p.indexOf("function RutasConfirmadas()");
  assert.ok(i > 0,
    "no existe la pantalla de confirmación: sin ella ningún expediente podría " +
    "leer COMPLETO nunca, y el estado nuevo sería un callejón sin salida");
  assert.match(p, /<RutasConfirmadas \/>/,
    "el componente existe y nadie lo monta: una pantalla que no se pinta es " +
    "exactamente igual a una pantalla que no existe");
  const bloque = p.slice(i, p.indexOf("\nfunction ", i + 10));

  assert.match(bloque, /apiFetch\("\/livestock\/requirement-routes",/,
    "la pantalla no confirma: la ruta existiría sin camino");
  assert.match(bloque, /apiFetch\("\/livestock\/requirement-routes\/withdraw"/,
    "no se puede retirar una confirmación: una ruta confirmada en 2024 " +
    "quedaría confirmada para siempre");
  assert.match(bloque, /f\.source\.trim\(\)\.length < 10/,
    "el botón tiene que exigir la fuente antes de intentar: el aviso llega " +
    "antes, no después del rechazo del servidor");
  assert.match(bloque, /\{r\.source\}/,
    "la fuente tiene que verse en la lista: guardarla sin mostrarla la " +
    "vuelve un trámite");

  // Y el expediente dice quién confirmó, no solo que está confirmado.
  assert.match(p, /d\.catalogo_confirmado_por/,
    "el expediente tiene que nombrar a quien confirmó: «completo» sin decir " +
    "quién lo dice no se puede defender ante nadie");
  assert.match(p, /d\.catalogo_fuente/,
    "y contra qué fuente se confirmó");
});
