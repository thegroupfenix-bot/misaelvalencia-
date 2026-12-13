"use strict";
// GOS-352 · Cotizar a un destino que alguien CERRÓ.
//
// EL DEFECTO, MEDIDO ANTES DE ESCRIBIR UNA LÍNEA
//
// `health_requirement_routes` registra qué parejas origen-destino una persona
// confirmó y cuáles RETIRÓ —con fecha, autor y motivo—. Busqué quién consultaba
// esa tabla en todo el servidor: `routes/livestock.js`, y nadie más. La
// cotización comercial no la miraba.
//
// O sea que se podía emitir una cotización a un destino que alguien había
// cerrado a propósito. La nota de la cola de trabajo lo dice sin rodeos:
// «cotizar a un destino cerrado es exactamente el error que cuesta un contenedor
// devuelto». Y lo peor del caso es que el dato estaba ahí: no faltaba
// información, faltaba la pregunta.
//
// LAS TRES RESPUESTAS, Y POR QUÉ NO SON DOS
//
// La nota pedía «no avisar, BLOQUEAR». Aplicado tal cual sobre una tabla que
// está a medio cargar, mañana no se podría cotizar a NINGÚN destino. Eso no es
// mejorar, es romper lo que funciona.
//
//   RETIRADA  → BLOQUEA. Una persona afirmó que está cerrada.
//   SIN_DATO  → AVISA y queda en la bitácora. Nadie ha dicho nada, y el sistema
//               no puede distinguir «cerrada» de «todavía sin cargar».
//   CONFIRMADA→ pasa.
//
// Tratar el silencio como un cierre sería inventar una regla del negocio.
// Tratar un cierre declarado como un aviso sería desoír a quien lo declaró.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-destino-cerrado";

const H = require("./helpers/func-harness");
const hreq = require("../services/healthRequirements");

const COT = {
  quantity: 1000, unit: "kg", incoterm: "CIF", currency: "USD",
  product_code: "BOV-001",
};

function ruta(origen, destino, especie, { retirada = false } = {}) {
  const info = H.db.prepare(
    `INSERT INTO health_requirement_routes
       (origin_country, destination_country, species_code, source, confirmed_by,
        confirmed_at)
     VALUES (?, ?, ?, 'prueba', 1, '2026-01-01')`).run(origen, destino, especie);
  if (retirada) {
    H.db.prepare(
      `UPDATE health_requirement_routes
          SET withdrawn_at = '2026-06-01', withdrawn_by = 1,
              withdraw_reason = ?
        WHERE id = ?`)
      .run("brote de fiebre aftosa en la zona de origen", info.lastInsertRowid);
  }
  return info.lastInsertRowid;
}

test("una ruta RETIRADA bloquea la cotización, y dice por qué", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos352_com", "COMMERCIAL_DIRECTOR");
    ruta("CO", "DZ", "BOV_NOVILLO", { retirada: true });

    const r = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { ...COT, origin_country: "CO", destination_country: "DZ" },
    });

    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "RUTA_RETIRADA");

    // El motivo tiene que viajar: un bloqueo que no dice por qué se lee como
    // una falla del sistema, y alguien lo termina quitando «porque estorba».
    assert.match(String(r.body.detail), /fiebre aftosa/,
      "el motivo que escribió quien retiró la ruta tiene que llegar a quien cotiza");
    assert.match(String(r.body.detail), /Ganader/,
      "y tiene que decir DÓNDE se arregla, no solo que no se puede");

    assert.equal(
      H.db.prepare("SELECT COUNT(*) c FROM commercial_quotes WHERE destination_country='DZ'")
        .get().c, 0,
      "y no se guarda nada: un bloqueo que deja la fila creada no es un bloqueo");
  } finally { server.close(); }
});

test("una ruta VIGENTE deja cotizar sin aviso", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos352_com2", "COMMERCIAL_DIRECTOR");
    ruta("CO", "SA", "BOV_NOVILLO");

    const r = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { ...COT, origin_country: "CO", destination_country: "SA" },
    });

    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.aviso_ruta ?? null, null,
      "una ruta confirmada no debe avisar nada: un aviso que sale siempre deja " +
      "de leerse, y entonces el que importa tampoco se lee");
  } finally { server.close(); }
});

test("sin ningún dato de la ruta se cotiza, PERO queda en la bitácora", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos352_com3", "COMMERCIAL_DIRECTOR");
    // Ninguna fila para CO → EG. Nadie ha dicho nada.

    const r = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { ...COT, origin_country: "CO", destination_country: "EG" },
    });

    assert.equal(r.status, 201,
      "el silencio NO bloquea: con el catálogo a medio cargar, bloquear dejaría " +
      `al grupo sin poder cotizar a ningún destino. ${JSON.stringify(r.body)}`);
    assert.match(String(r.body.aviso_ruta), /Nadie ha confirmado/,
      "pero tiene que avisar");

    // LA MITAD QUE IMPORTA: el aviso queda guardado. Uno que solo se pinta se
    // pierde con el refresco, y después nadie puede decir si se cotizó a ciegas
    // o sobre una ruta comprobada.
    const linea = H.db.prepare(
      `SELECT action, result, detail FROM commercial_quote_audit
        WHERE quote_id = ? AND action = 'RUTA_SIN_CONFIRMAR'`).get(r.body.id);
    assert.ok(linea,
      "el aviso tiene que entrar a la bitácora de la cotización: el día que un " +
      "embarque se devuelva, es lo único que dice si se cotizó a ciegas");
    assert.equal(linea.result, "AVISO");
    assert.match(String(linea.detail), /sin verificar/);
  } finally { server.close(); }
});

test("una ruta retirada y OTRA vigente de la misma pareja deja cotizar", () => {
  // EL CONTRAPESO, y es el caso que hace que esto no sea un bloqueo tonto.
  //
  // Una pareja origen-destino tiene una fila POR ESPECIE. Que se cierre la ruta
  // del bovino no cierra la del ovino. Si el bloqueo mirara «¿hay alguna
  // retirada?» en vez de «¿queda alguna vigente?», cerrar una especie habría
  // cerrado el destino entero para todos los productos.
  ruta("UY", "CN", "BOV_NOVILLO", { retirada: true });
  ruta("UY", "CN", "OVI_CORDERO");

  const a = hreq.admisibilidadDeRuta("UY", "CN");
  assert.equal(a.estado, "CONFIRMADA",
    "queda una ruta vigente, así que el destino sigue abierto para algo");
  assert.equal(a.retiradas, 1, "y la retirada sigue contada, no desaparece");
});

test("la pregunta no distingue mayúsculas ni espacios", () => {
  // Los códigos de país llegan de un formulario. `co` y `CO ` son el mismo
  // país, y si la consulta no normaliza, el bloqueo se esquiva escribiendo el
  // destino en minúsculas: la peor clase de guarda, la que parece estar.
  ruta("BR", "QA", "BOV_NOVILLO", { retirada: true });
  assert.equal(hreq.admisibilidadDeRuta(" br ", "qa").estado, "RETIRADA",
    "normalizar no es cosmético: sin eso el bloqueo se esquiva con minúsculas");
});

test("sin origen o sin destino no inventa un veredicto", () => {
  assert.equal(hreq.admisibilidadDeRuta("", "DZ").estado, "SIN_DATO");
  assert.equal(hreq.admisibilidadDeRuta("CO", null).estado, "SIN_DATO");
});

// ─── GOS-353 · LA HABILITACIÓN QUE CADUCA ───────────────────────────────────
//
// El comentario de la tabla ya anticipaba el problema —«una ruta confirmada en
// 2024 no sigue confirmada cuando el destino cambia sus exigencias»— y la única
// salida era que una persona la retirara a mano. Un protocolo con fecha de
// vencimiento escrita en el papel quedaba confirmado para siempre hasta que
// alguien se acordara.
//
// Por qué ESTA sí bloquea, con el criterio de GOS-352: una fecha de caducidad
// solo existe si una persona la escribió, así que es una afirmación y no
// silencio. Una ruta SIN fecha no vence nunca.

function conVigencia(origen, destino, especie, hasta) {
  H.db.prepare(
    `INSERT INTO health_requirement_routes
       (origin_country, destination_country, species_code, source, confirmed_by,
        confirmed_at, valid_until)
     VALUES (?, ?, ?, 'prueba', 1, '2026-01-01', ?)`)
    .run(origen, destino, especie, hasta);
}

test("una habilitación VENCIDA bloquea, y dice que es el papel y no el país", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos353_com", "COMMERCIAL_DIRECTOR");
    conVigencia("CO", "KW", "BOV_NOVILLO", "2026-03-31");

    const r = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { ...COT, origin_country: "CO", destination_country: "KW" },
    });

    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "RUTA_VENCIDA",
      "tiene que ser VENCIDA y no RETIRADA: renovar un protocolo y averiguar " +
      "por qué cerró un país son dos tareas distintas, y un solo mensaje para " +
      "las dos manda a la persona a buscar el problema equivocado");
    assert.match(String(r.body.detail), /no está cerrado/,
      "y tiene que decirlo con todas las letras");
    assert.match(String(r.body.detail), /2026-03-31/,
      "con la fecha, que es lo que la persona necesita para renovar");
  } finally { server.close(); }
});

test("una ruta SIN fecha de vigencia no vence nunca", () => {
  // El contrapeso que impide que esto rompa lo que funciona: las rutas ya
  // confirmadas no tienen fecha, y si la ausencia contara como vencida, todas
  // habrían quedado bloqueadas el día del despliegue.
  ruta("AR", "MY", "BOV_NOVILLO");
  assert.equal(hreq.admisibilidadDeRuta("AR", "MY").estado, "CONFIRMADA",
    "sin fecha no hay afirmación de vencimiento, y la ausencia no se interpreta");
});

test("una vigencia futura deja cotizar", () => {
  const manana = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
  conVigencia("BR", "AE", "BOV_NOVILLO", manana);
  assert.equal(hreq.admisibilidadDeRuta("BR", "AE").estado, "CONFIRMADA");
});

test("una vigencia ILEGIBLE no declara vencida la ruta", () => {
  // Hereda el criterio de `fecha.vencido`, y es el mismo del silencio: no
  // interpretar lo que no se entiende. Un dato mal tecleado no puede cerrar un
  // destino abierto.
  conVigencia("UY", "EG", "BOV_NOVILLO", "no se sabe");
  assert.equal(hreq.admisibilidadDeRuta("UY", "EG").estado, "CONFIRMADA",
    "un valor ilegible no es una fecha vencida");
});

test("con una vencida y otra vigente, el destino sigue abierto", () => {
  conVigencia("CL", "CN", "BOV_NOVILLO", "2026-02-01");
  ruta("CL", "CN", "OVI_CORDERO");
  const a = hreq.admisibilidadDeRuta("CL", "CN");
  assert.equal(a.estado, "CONFIRMADA",
    "que caduque el papel del bovino no caduca el del ovino");
  assert.equal(a.vencidas, 1, "y la vencida sigue contada");
});

test("confirmar una ruta ACEPTA la vigencia, y rechaza una ilegible", () => {
  // Sin esto `valid_until` sería una columna que nadie puede llenar: el defecto
  // GOS-92, donde de cuatro columnas de reglas de gasto solo una se consultaba.
  const u = H.seed("gos353_vet", "VETERINARIO");
  H.db.prepare(`INSERT INTO health_requirements
      (origin_country, destination_country, species_code, requirement_kind, name,
       mandatory, active, created_by)
     VALUES ('CO','OM','BOV_NOVILLO','PRUEBA','Brucelosis',1,1,?)`).run(u.id);

  const mala = hreq.confirmarRuta(
    { origin_country: "CO", destination_country: "OM", species_code: "BOV_NOVILLO",
      source: "protocolo bilateral", valid_until: "31/12/2027" }, u.id);
  assert.equal(mala.ok, false);
  assert.equal(mala.error, "VIGENCIA_INVALIDA",
    "una fecha ilegible guardada tal cual dejaría la ruta vigente para siempre " +
    "pareciendo que tiene control de vencimiento");

  const vieja = hreq.confirmarRuta(
    { origin_country: "CO", destination_country: "OM", species_code: "BOV_NOVILLO",
      source: "protocolo bilateral", valid_until: "2020-01-01" }, u.id);
  assert.equal(vieja.error, "VIGENCIA_YA_VENCIDA",
    "y una ya vencida dejaría la ruta bloqueada desde el primer día");
  assert.match(String(vieja.detail ?? vieja.message ?? ""), /retírela/i,
    "diciendo cuál es el camino correcto si lo que quiere es cerrarla");

  const buena = hreq.confirmarRuta(
    { origin_country: "CO", destination_country: "OM", species_code: "BOV_NOVILLO",
      source: "protocolo bilateral", valid_until: "2030-06-30" }, u.id);
  assert.equal(buena.ok, true, JSON.stringify(buena));
  assert.equal(buena.valid_until, "2030-06-30");
  assert.equal(
    H.db.prepare(`SELECT valid_until FROM health_requirement_routes
       WHERE origin_country='CO' AND destination_country='OM'`).get().valid_until,
    "2030-06-30", "y se guarda de verdad, no solo se responde");
});

// ─── GOS-354 · EL ESCAPE DE MI PROPIO BLOQUEO ───────────────────────────────
//
// Nada validaba los códigos de país al cotizar. Lo encontré porque mis propias
// pruebas de GOS-352 usaban «DZ» como destino y pasaban, cuando Argelia NO
// estaba en el catálogo de países. Si el país no se valida, el bloqueo que
// acababa de construir se esquiva escribiendo el destino distinto.

test("el bloqueo NO se esquiva escribiendo el destino distinto", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos354_com", "COMMERCIAL_DIRECTOR");
    ruta("CO", "SD", "BOV_NOVILLO", { retirada: true });

    // Primero, que el bloqueo funcione con el código correcto.
    const bien = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      body: { ...COT, origin_country: "CO", destination_country: "SD" } });
    assert.equal(bien.body.error, "RUTA_RETIRADA", JSON.stringify(bien.body));

    // Y ahora el escape: tres formas de nombrar el mismo país.
    for (const variante of ["SDN", "Sudan", "sudán"]) {
      const r = await pedir("POST", "/commercial/quotes", {
        token: u.token,
        body: { ...COT, origin_country: "CO", destination_country: variante } });
      assert.equal(r.status, 400,
        `«${variante}» no es un código del catálogo y tiene que rechazarse. ` +
        `Si se acepta, la consulta no encuentra la ruta cerrada y el sistema ` +
        `responde «nadie ha confirmado» en vez de bloquear: una guarda cuya ` +
        `premisa nadie hace cumplir es una guarda que PARECE estar. ` +
        JSON.stringify(r.body));
      assert.equal(r.body.error, "PAIS_DESCONOCIDO");
    }

    // Acotado a ESTE destino: contar todas las de origen CO recogía las que
    // crearon las otras pruebas del archivo, porque comparten la base. Una
    // afirmación que mide de más falla por el motivo equivocado.
    assert.equal(
      H.db.prepare(`SELECT COUNT(*) c FROM commercial_quotes
         WHERE destination_country IN ('SD','SDN','Sudan','sudán')`).get().c, 0,
      "y ninguna de las variantes dejó una cotización guardada");
  } finally { server.close(); }
});

test("el código se guarda NORMALIZADO, no como lo tecleó el formulario", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos354_com2", "COMMERCIAL_DIRECTOR");

    const r = await pedir("POST", "/commercial/quotes", {
      token: u.token,
      // TN y no DZ: la primera prueba del archivo retira la ruta CO→DZ, y las
      // pruebas comparten la base. Elegir una pareja que otra prueba cerró hace
      // fallar por el motivo equivocado, que es lo que acaba de pasarme.
      body: { ...COT, origin_country: " co ", destination_country: "tn" } });

    assert.equal(r.status, 201, JSON.stringify(r.body));
    // Guardar lo que llegó del formulario y consultar lo normalizado deja las
    // dos cosas en desacuerdo: la fila diría «dz» y el bloqueo miraría «DZ».
    assert.equal(r.body.origin_country, "CO");
    assert.equal(r.body.destination_country, "TN");
  } finally { server.close(); }
});

test("Argelia y los otros diez árabes están en el catálogo", () => {
  // El dueño nombró Argelia y pidió «todos los árabes». De los 22 miembros de la
  // Liga Árabe el catálogo tenía 11.
  const faltan = ["DZ","TN","LY","SD","MR","SO","DJ","KM","YE","SY","PS"]
    .filter(c => !H.db.prepare(
      "SELECT 1 FROM country_catalog WHERE code = ? AND active = 1").get(c));
  assert.deepEqual(faltan, [], "estos once tienen que estar cargados");

  // Y el contrapeso que impide leer esto como «ya se puede exportar allá»:
  // cargar el país NO carga un solo requisito sanitario.
  const conRequisitos = H.db.prepare(
    `SELECT COUNT(*) c FROM health_requirements WHERE destination_country = 'DZ'`)
    .get().c;
  assert.equal(conRequisitos, 0,
    "cargar el país no finge que la ruta esté habilitada: el expediente sigue " +
    "diciendo que nadie cargó los requisitos, y para habilitarla hace falta que " +
    "una persona la confirme");
});

// ─── GOS-356 · LAS DOS MITADES TIENEN QUE HABLAR DEL MISMO PAÍS ─────────────
//
// `confirmarRuta` valida la ESPECIE contra su catálogo, con el motivo escrito:
// confirmar «CO→DZ (BOVINO)» mientras los lotes viajan como BOV_NOVILLO deja una
// fila que dice que la ruta está confirmada y un expediente que sigue
// advirtiendo, sin que nadie entienda por qué.
//
// El mismo argumento vale para el PAÍS, y nadie lo había aplicado. El formato
// admite dos o tres letras, así que «SDN» pasaba: quedaba una ruta «habilitada»
// que la cotización —validada contra el catálogo desde GOS-354— nunca empareja.

test("no se puede confirmar una ruta a un país que no existe", () => {
  const u = H.seed("gos356_vet", "VETERINARIO");
  for (const malo of ["SDN", "XX", "ZZZ"]) {
    const r = hreq.confirmarRuta(
      { origin_country: "CO", destination_country: malo,
        species_code: "BOV_NOVILLO", source: "protocolo" }, u.id);
    assert.equal(r.ok, false, `«${malo}» no debería aceptarse`);
    assert.equal(r.error, "PAIS_DESCONOCIDO",
      `«${malo}» pasa el formato —que admite tres letras— pero no es un país. ` +
      `Dejaría una ruta «habilitada» que la cotización nunca empareja. ` +
      JSON.stringify(r));
  }
});

test("tampoco se le pueden cargar requisitos a un país que no existe", () => {
  const u = H.seed("gos356_vet2", "VETERINARIO");
  const r = hreq.crearRequisito(
    { origin_country: "CO", destination_country: "SDN",
      species_code: "BOV_NOVILLO", requirement_kind: "CERTIFICADO",
      name: "Certificado sanitario" }, u.id);
  assert.equal(r.error, "PAIS_DESCONOCIDO",
    "si se aceptara, el expediente de CO→SD seguiría diciendo que nadie cargó " +
    `nada mientras los requisitos existen bajo otro nombre. ${JSON.stringify(r)}`);
});

test("con el código correcto las dos mitades quedan DE ACUERDO", async () => {
  // El contrapeso, y es lo que de verdad se está defendiendo: que lo que una
  // persona confirma sea exactamente lo que el bloqueo de la cotización mira.
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const u = H.seed("gos356_vet3", "VETERINARIO");
    const com = H.seed("gos356_com", "COMMERCIAL_DIRECTOR");

    const req = hreq.crearRequisito(
      { origin_country: "CO", destination_country: "LY",
        species_code: "BOV_NOVILLO", requirement_kind: "CERTIFICADO",
        name: "Certificado sanitario de exportación" }, u.id);
    assert.equal(req.ok, true, JSON.stringify(req));

    const conf = hreq.confirmarRuta(
      { origin_country: "CO", destination_country: "LY",
        species_code: "BOV_NOVILLO", source: "protocolo bilateral" }, u.id);
    assert.equal(conf.ok, true, JSON.stringify(conf));

    // Y la cotización la encuentra: mismo país, misma fila.
    assert.equal(hreq.admisibilidadDeRuta("CO", "LY").estado, "CONFIRMADA");
    const r = await pedir("POST", "/commercial/quotes", {
      token: com.token,
      body: { ...COT, origin_country: "CO", destination_country: "LY" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.aviso_ruta ?? null, null,
      "la ruta está confirmada, así que no debe avisar nada: si avisara, las " +
      "dos mitades estarían mirando cosas distintas");
  } finally { server.close(); }
});

// ─── GOS-360 · REABRIR UNA RUTA NO PUEDE BORRAR POR QUÉ SE CERRÓ ────────────
//
// Lo encontré haciendo de agente de lógica ilógica sobre lo que construí hoy:
// ¿cómo destrabaría una venta alguien que no quiere que se note?
//
// Reconfirmando la ruta. El `ON CONFLICT ... DO UPDATE` ponía `withdraw_reason`
// en NULO, así que «brote de fiebre aftosa en la zona de origen» desaparecía.
// Quedaba rastro de quién confirmó, pero no de QUÉ se borró.
//
// NO se bloquea la reapertura: una ruta se reabre de verdad cuando el brote
// termina, y bloquear dejaría el destino cerrado para siempre. Lo que se guarda
// es la HISTORIA, y se guarda EN LA FILA: un dato que solo vive en una bitácora
// que nadie consulta es un dato que en la práctica no existe.

test("reabrir una ruta CONSERVA el motivo por el que se cerró", () => {
  const u = H.seed("gos360_vet", "VETERINARIO");
  H.db.prepare(`INSERT INTO health_requirements
      (origin_country, destination_country, species_code, requirement_kind, name,
       mandatory, active, created_by)
     VALUES ('CO','YE','BOV_NOVILLO','CERTIFICADO','Certificado',1,1,?)`).run(u.id);

  assert.equal(hreq.confirmarRuta({ origin_country: "CO", destination_country: "YE",
    species_code: "BOV_NOVILLO", source: "protocolo bilateral 2026" }, u.id).ok, true);

  assert.equal(hreq.retirarRuta({ origin_country: "CO", destination_country: "YE",
    species_code: "BOV_NOVILLO",
    reason: "brote de fiebre aftosa en la zona de origen" }, u.id).ok, true);

  // Y ahora la reapertura, con una «fuente» que no explica nada: el servidor
  // solo le exige diez caracteres, así que esto entra.
  assert.equal(hreq.confirmarRuta({ origin_country: "CO", destination_country: "YE",
    species_code: "BOV_NOVILLO", source: "yo digo que ya pasó" }, u.id).ok, true,
    "reabrir NO se bloquea: una ruta se reabre de verdad cuando el brote termina");

  const r = H.db.prepare(
    `SELECT withdrawn_at, withdraw_reason, prev_withdraw_reason, prev_withdrawn_at,
            reopened_at, reopened_by
       FROM health_requirement_routes
      WHERE origin_country='CO' AND destination_country='YE'`).get();

  assert.equal(r.withdrawn_at, null, "la ruta queda activa, como debe");
  assert.match(String(r.prev_withdraw_reason), /fiebre aftosa/,
    "PERO el motivo del cierre tiene que sobrevivir: es lo que alguien querría " +
    "borrar al reconfirmar para destrabar una venta");
  assert.ok(r.prev_withdrawn_at, "con la fecha del cierre");
  assert.ok(r.reopened_at, "y la fecha de la reapertura");
  assert.equal(r.reopened_by, u.id, "y quién la reabrió");
});

test("la cotización AVISA que la ruta fue reabierta, y lo deja en la bitácora", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const vet = H.seed("gos360_vet2", "VETERINARIO");
    const com = H.seed("gos360_com", "COMMERCIAL_DIRECTOR");
    H.db.prepare(`INSERT INTO health_requirements
        (origin_country, destination_country, species_code, requirement_kind, name,
         mandatory, active, created_by)
       VALUES ('CO','TN','BOV_NOVILLO','CERTIFICADO','Certificado',1,1,?)`).run(vet.id);

    hreq.confirmarRuta({ origin_country: "CO", destination_country: "TN",
      species_code: "BOV_NOVILLO", source: "protocolo bilateral 2026" }, vet.id);
    hreq.retirarRuta({ origin_country: "CO", destination_country: "TN",
      species_code: "BOV_NOVILLO", reason: "suspensión sanitaria del destino" }, vet.id);
    hreq.confirmarRuta({ origin_country: "CO", destination_country: "TN",
      species_code: "BOV_NOVILLO", source: "se levantó la suspensión" }, vet.id);

    const r = await pedir("POST", "/commercial/quotes", {
      token: com.token,
      body: { ...COT, origin_country: "CO", destination_country: "TN" } });

    assert.equal(r.status, 201,
      `la ruta está habilitada, así que la cotización SE EMITE. ${JSON.stringify(r.body)}`);
    assert.match(String(r.body.aviso_ruta), /RETIRADA y se reabri/,
      "pero quien cotiza tiene que saber que ese destino estuvo cerrado");
    assert.match(String(r.body.aviso_ruta), /suspensión sanitaria/,
      "con el motivo del cierre anterior, que es el dato que importa");

    const linea = H.db.prepare(
      `SELECT result, detail FROM commercial_quote_audit
        WHERE quote_id = ? AND action = 'RUTA_REABIERTA'`).get(r.body.id);
    assert.ok(linea,
      "y queda en la bitácora de la cotización: un aviso que solo se pinta se " +
      "pierde con el refresco");
  } finally { server.close(); }
});

test("una ruta sin historia NO avisa nada", () => {
  // El contrapeso: si avisara siempre, el aviso dejaría de leerse y entonces el
  // de la ruta reabierta tampoco se leería.
  ruta("CO", "MR", "BOV_NOVILLO");
  const a = hreq.admisibilidadDeRuta("CO", "MR");
  assert.equal(a.estado, "CONFIRMADA");
  assert.equal(a.reabierta_tras ?? null, null,
    "una ruta que nunca se cerró no tiene nada que avisar");
});

// ─── GOS-361 · UNA CONFIRMACIÓN SIN REQUISITOS NO CONFIRMA NADA ─────────────
//
// Misma pregunta que GOS-360: ¿cómo haría esto alguien que no quiere que se
// note? Medido antes de afirmarlo: confirmar la ruta, desactivar su único
// requisito, y la ruta sigue CONFIRMADA con cero requisitos activos.
//
// `confirmarRuta` prohíbe confirmar con cero —«confirmar que el catálogo está
// completo cuando está vacío diría que el destino no exige nada, y eso no es
// cierto de ningún destino»— pero desactivar el último DESPUÉS llega al mismo
// estado, y nada lo notaba.
//
// LA DISTINCIÓN QUE SE APLICÓ, y es la mitad del arreglo: la ADMISIBILIDAD
// responde «¿alguien cerró este destino?», y una ruta que alguien confirmó es
// una afirmación de que está abierto aunque falte cargar el catálogo. El
// EXPEDIENTE afirma otra cosa: «el catálogo está completo». Solo la segunda se
// cae sin requisitos, así que solo esa se tocó.

test("una ruta confirmada SIN requisitos activos deja de sostener un COMPLETO", () => {
  const u = H.seed("gos361_vet", "VETERINARIO");
  const ins = H.db.prepare(`INSERT INTO health_requirements
      (origin_country, destination_country, species_code, requirement_kind, name,
       mandatory, active, created_by)
     VALUES ('CO','DJ','BOV_NOVILLO','CERTIFICADO','Certificado',1,1,?)`).run(u.id);

  assert.equal(hreq.confirmarRuta({ origin_country: "CO", destination_country: "DJ",
    species_code: "BOV_NOVILLO", source: "protocolo bilateral" }, u.id).ok, true);

  // Con el requisito puesto, la confirmación vale.
  assert.ok(hreq.confirmacionVigente("CO", "DJ", "BOV_NOVILLO"),
    "con al menos un requisito activo, la confirmación sostiene el COMPLETO");

  // Se desactiva el único requisito. ESTO NO SE BLOQUEA: quitar un requisito
  // que de verdad dejó de aplicar es legítimo.
  const d = hreq.desactivarRequisito(ins.lastInsertRowid,
    { reason: "el destino dejó de exigirlo segun consulta a la autoridad" }, u.id);
  assert.equal(d.ok, true, JSON.stringify(d));

  // Y ahora la confirmación ya no vale, aunque la fila siga ahí.
  assert.ok(H.db.prepare(
    `SELECT 1 FROM health_requirement_routes
      WHERE origin_country='CO' AND destination_country='DJ' AND withdrawn_at IS NULL`).get(),
    "la fila sigue sin retirar");
  assert.equal(hreq.confirmacionVigente("CO", "DJ", "BOV_NOVILLO"), null,
    "pero la confirmación NO puede sostener un «catálogo completo» cuando no " +
    "hay nada cargado: el expediente diría «cumple todo» porque no hay nada " +
    "contra qué compararlo, que es el peor resultado posible de este módulo");
});

test("la confirmación vuelve a valer sola al cargar un requisito", () => {
  // El contrapeso: no hace falta reconfirmar la ruta a mano. Si hiciera falta,
  // alguien tendría que acordarse, y lo que nadie recuerda no pasa.
  const u = H.seed("gos361_vet2", "VETERINARIO");
  H.db.prepare(`INSERT INTO health_requirements
      (origin_country, destination_country, species_code, requirement_kind, name,
       mandatory, active, created_by)
     VALUES ('CO','KM','BOV_NOVILLO','CERTIFICADO','Cert',1,1,?)`).run(u.id);
  hreq.confirmarRuta({ origin_country: "CO", destination_country: "KM",
    species_code: "BOV_NOVILLO", source: "protocolo bilateral" }, u.id);

  H.db.prepare(`UPDATE health_requirements SET active = 0
     WHERE destination_country = 'KM'`).run();
  assert.equal(hreq.confirmacionVigente("CO", "KM", "BOV_NOVILLO"), null);

  H.db.prepare(`UPDATE health_requirements SET active = 1
     WHERE destination_country = 'KM'`).run();
  assert.ok(hreq.confirmacionVigente("CO", "KM", "BOV_NOVILLO"),
    "al volver a haber requisitos, la confirmación vale otra vez sin que nadie " +
    "tenga que acordarse de reconfirmar");
});

test("una vigencia vencida tampoco sostiene un COMPLETO", () => {
  const u = H.seed("gos361_vet3", "VETERINARIO");
  H.db.prepare(`INSERT INTO health_requirements
      (origin_country, destination_country, species_code, requirement_kind, name,
       mandatory, active, created_by)
     VALUES ('CO','SY','BOV_NOVILLO','CERTIFICADO','Cert',1,1,?)`).run(u.id);
  hreq.confirmarRuta({ origin_country: "CO", destination_country: "SY",
    species_code: "BOV_NOVILLO", source: "protocolo bilateral" }, u.id);
  H.db.prepare(`UPDATE health_requirement_routes SET valid_until = '2026-01-01'
     WHERE destination_country = 'SY'`).run();

  assert.equal(hreq.confirmacionVigente("CO", "SY", "BOV_NOVILLO"), null,
    "el expediente de un lote no puede apoyarse en un protocolo caducado, igual " +
    "que la cotización no puede (GOS-353)");
});

test("el EXPEDIENTE de un lote deja de decir COMPLETO sin requisitos", () => {
  // ESTA PRUEBA EXISTE PORQUE UN SABOTAJE NO DIO ROJO.
  //
  // Las tres de arriba comprueban `confirmacionVigente` directamente. Cambié el
  // expediente para que volviera a usar la búsqueda CRUDA —el defecto— y las
  // tres siguieron verdes: medían la función, no su efecto. Es «probé la puerta,
  // no la salida», el mismo error que cometí esta misma jornada con la exención
  // de credenciales.
  //
  // Un cableado que ninguna prueba recorre se desconecta en el primer refactor
  // y nadie se entera.
  const u = H.seed("gos361_vet4", "VETERINARIO");
  const ins = H.db.prepare(`INSERT INTO health_requirements
      (origin_country, destination_country, species_code, requirement_kind, name,
       mandatory, active, created_by)
     VALUES ('CO','MR','BOV_NOVILLO','CERTIFICADO','Certificado',1,1,?)`).run(u.id);
  hreq.confirmarRuta({ origin_country: "CO", destination_country: "MR",
    species_code: "BOV_NOVILLO", source: "protocolo bilateral" }, u.id);

  const lote = H.db.prepare(`INSERT INTO animal_lots
      (lot_code, species_code, head_count, origin_country, destination_country,
       status, created_by, organization_id)
     VALUES ('L-GOS361', 'BOV_NOVILLO', 10, 'CO', 'MR', 'EN_PREPARACION', ?, ?)`)
    .run(u.id, H.GLV);

  const conReq = hreq.expedienteDeLote(lote.lastInsertRowid, u.id);
  assert.equal(conReq.ok, true, JSON.stringify(conReq));
  const antes = JSON.stringify(conReq);

  H.db.prepare("UPDATE health_requirements SET active = 0 WHERE id = ?")
    .run(ins.lastInsertRowid);

  const sinReq = hreq.expedienteDeLote(lote.lastInsertRowid, u.id);
  assert.equal(sinReq.ok, true, JSON.stringify(sinReq));

  // SOBRE EL CAMPO EXACTO que el cableado controla, y esto también lo aprendí de
  // un sabotaje: mi primera versión comparaba el expediente entero contra su
  // versión anterior, y seguía verde con el cableado roto, porque el expediente
  // CAMBIA de todos modos al desactivarse el requisito. Una comparación que
  // cambia por otro motivo no mide lo que uno cree.
  //
  // `catalogo_confirmado` es lo único que esa confirmación decide, y es
  // exactamente la afirmación que no se puede sostener sin requisitos.
  assert.equal(conReq.catalogo_confirmado, true,
    "con el requisito puesto, el catálogo sí está confirmado");
  assert.equal(sinReq.catalogo_confirmado, false,
    "sin un solo requisito cargado, el expediente NO puede declarar el catálogo " +
    "confirmado: diría «cumple todo» porque no hay nada contra qué compararlo, " +
    "que es el peor resultado posible de este módulo");
  assert.equal(sinReq.catalogo_confirmado_por ?? null, null,
    "ni nombrar a quien lo confirmó, porque esa persona confirmó otra cosa");
  assert.notEqual(JSON.stringify(sinReq), antes);
});
