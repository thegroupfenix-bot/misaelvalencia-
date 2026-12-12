"use strict";
// GOS-264 · La historia del lote, y la tasa de mortalidad que decía cero
//
// EL DEFECTO, MEDIDO ANTES DE TOCAR NADA
//
// `services/animalHealth.mortalityRate` calcula la tasa leyendo
// `animal_events` con `event_kind = 'MORTALIDAD'`, agrupada por etapa. Y en
// todo el repositorio había **cero INSERT** sobre `animal_events`: ninguna
// ruta, ningún servicio, ninguna prueba.
//
// Mientras tanto la parada de bienestar sí registra muertes, en
// `journey_welfare_log.mortality`. Dos tablas distintas. Consecuencia: se
// anotan tres animales muertos en una parada y `GET /lots/:id/mortality`
// responde `deaths_total: 0` y «sobreviven todas». La propia función dice que
// es «la cifra con la que se mide a un exportador y con la que una autoridad
// sanitaria decide si vuelve a autorizar una ruta».
//
// Y el aviso de la parada decía, literalmente, «eso entra en la tasa de
// mortalidad del lote». No entraba. Un mensaje que promete lo contrario de lo
// que pasa es peor que no avisar: quien lo lee da el dato por registrado.
//
// LO QUE ESTA PRUEBA AFIRMA
//
// 1. Que la parada con muertes SÍ mueve la tasa — el defecto de origen.
// 2. Que la misma muerte no se cuenta dos veces.
// 3. Que la etapa es OBLIGATORIA aunque la columna tenga valor por omisión:
//    aceptar 'VIAJE' en silencio contaría una muerte en cuarentena como
//    muerte en carretera, y la tasa se reporta por etapa justamente para
//    separar un problema de origen de un problema de transporte.
// 4. Que no se puede perder más ganado del que se embarcó.
// 5. Que lo que se escribe se puede LEER: un hecho guardado que ninguna ruta
//    devuelve es la misma clase de defecto que esto vino a cerrar.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-historia-lote";

const H = require("./helpers/func-harness");
const ah = require("../services/animalHealth");

function nuevoLote(cabezas = 100) {
  return H.db.prepare(`INSERT INTO animal_lots
      (lot_code, species_code, head_count, status, organization_id)
      VALUES (?, 'BOVINO', ?, 'ABIERTO', ?)`)
    .run(`L264-${Math.random().toString(36).slice(2, 9)}`, cabezas, H.GLV)
    .lastInsertRowid;
}

test("una parada con muertes MUEVE la tasa de mortalidad del lote", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos264_a", "SUPER_ADMIN");
    const lote = nuevoLote(100);

    const antes = await pedir("GET", `/livestock/lots/${lote}/mortality`, { token: jefe.token });
    assert.equal(antes.body.deaths_total, 0, "el lote arranca sin muertes");

    const parada = await pedir("POST", `/livestock/lots/${lote}/welfare-log`, {
      token: jefe.token,
      body: { stop_kind: "DESCANSO", water_given: true, mortality: 3,
              location: "Puerto Berrío" },
    });
    assert.ok(parada.status < 400, `la parada falló: ${JSON.stringify(parada.body)}`);

    const despues = await pedir("GET", `/livestock/lots/${lote}/mortality`, { token: jefe.token });
    assert.equal(despues.body.deaths_total, 3,
      "ESTE es el defecto: la parada registró 3 muertes y la tasa seguía en cero");
    assert.equal(despues.body.by_stage.VIAJE, 3, "una parada de viaje es etapa VIAJE");
    assert.equal(despues.body.surviving, 97);
    assert.equal(despues.body.rate_pct, 3);

    // Y el aviso ya no promete algo que no pasa.
    assert.match(String(parada.body.aviso || ""), /entraron en la tasa/i,
      "el aviso tiene que decir lo que de verdad ocurrió");
  } finally { server.close(); }
});

test("la misma muerte no se cuenta dos veces", () => {
  const lote = nuevoLote(50);
  const jefe = H.seed("gos264_b", "SUPER_ADMIN");

  const p1 = ah.registrarParada({ lotId: lote, stopKind: "DESCANSO",
    waterGiven: true, mortality: 2, userId: jefe.id });
  assert.ok(p1.ok);

  // El mismo evento, atado a la MISMA parada, no agrega una muerte más.
  const repetido = ah.registrarEvento({ lotId: lote, eventKind: "MORTALIDAD",
    stage: "VIAJE", headCount: 2, userId: jefe.id,
    sourceWelfareLogId: p1.id });
  assert.equal(repetido.ok, true, "re-registrar la misma parada no es un error del usuario");
  assert.equal(repetido.duplicado_de_parada, true);

  assert.equal(ah.mortalityRate(lote, jefe.id).deaths_total, 2,
    "dos paradas iguales contadas dos veces inflarían la tasa que presenta el exportador");
});

test("la etapa es OBLIGATORIA, aunque la columna tenga valor por omisión", () => {
  const lote = nuevoLote(10);
  const jefe = H.seed("gos264_c", "SUPER_ADMIN");

  const sin = ah.registrarEvento({ lotId: lote, eventKind: "MORTALIDAD",
    headCount: 1, userId: jefe.id });
  assert.equal(sin.ok, false);
  assert.equal(sin.error, "ETAPA_REQUERIDA");
  assert.ok(Array.isArray(sin.valid) && sin.valid.includes("CUARENTENA"),
    "el rechazo tiene que decir qué etapas valen, o nadie sabe qué mandar");

  // Y una etapa inventada tampoco entra: `GROUP BY stage` sobre texto libre
  // parte el mismo número en varias filas.
  assert.equal(ah.registrarEvento({ lotId: lote, eventKind: "MORTALIDAD",
    stage: "en ruta", headCount: 1, userId: jefe.id }).error, "ETAPA_REQUERIDA");

  // La mitad de verdad: una muerte en CUARENTENA se reporta en cuarentena, no
  // en carretera. Es la diferencia entre un problema de origen y uno de
  // transporte, que es lo que una autoridad mira.
  assert.ok(ah.registrarEvento({ lotId: lote, eventKind: "MORTALIDAD",
    stage: "CUARENTENA", headCount: 1, userId: jefe.id }).ok);
  const tasa = ah.mortalityRate(lote, jefe.id);
  assert.equal(tasa.by_stage.CUARENTENA, 1);
  assert.equal(tasa.by_stage.VIAJE, undefined,
    "si la etapa se hubiera aceptado por omisión, esta muerte saldría como de carretera");
});

test("no se puede perder más ganado del que se embarcó", () => {
  const lote = nuevoLote(5);
  const jefe = H.seed("gos264_d", "SUPER_ADMIN");

  assert.ok(ah.registrarEvento({ lotId: lote, eventKind: "MORTALIDAD",
    stage: "VIAJE", headCount: 4, userId: jefe.id }).ok);

  const r = ah.registrarEvento({ lotId: lote, eventKind: "MORTALIDAD",
    stage: "PUERTO", headCount: 2, userId: jefe.id });
  assert.equal(r.ok, false);
  assert.equal(r.error, "MORTALIDAD_SUPERA_EL_LOTE");
  assert.equal(r.embarcadas, 5);
  assert.equal(r.ya_registradas, 4);
  assert.equal(ah.mortalityRate(lote, jefe.id).rate_pct, 80,
    "una tasa mayor al 100 % no se puede presentar ante ninguna autoridad");

  // La quinta sí entra: la guarda es aritmética del lote, no un tope inventado.
  assert.ok(ah.registrarEvento({ lotId: lote, eventKind: "MORTALIDAD",
    stage: "PUERTO", headCount: 1, userId: jefe.id }).ok);
  assert.equal(ah.mortalityRate(lote, jefe.id).rate_pct, 100);
});

test("las cabezas no se leen con Number: «1.200» se rechaza", () => {
  const lote = nuevoLote(5000);
  const jefe = H.seed("gos264_e", "SUPER_ADMIN");
  const r = ah.registrarEvento({ lotId: lote, eventKind: "MORTALIDAD",
    stage: "EMBARQUE", headCount: "1.200", userId: jefe.id });
  assert.equal(r.ok, false);
  assert.equal(r.error, "CANTIDAD_AMBIGUA",
    "«1.200» como 1,2 es el defecto de GOS-193, y son cabezas de ganado");
});

test("lo que se escribe se puede LEER, y de otra empresa no se ve", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos264_f", "SUPER_ADMIN");
    const lote = nuevoLote(20);

    for (const [kind, stage] of [["VACUNACION", "ORIGEN"], ["PESAJE", "CUARENTENA"],
                                 ["MORTALIDAD", "PUERTO"]]) {
      const r = await pedir("POST", `/livestock/lots/${lote}/events`, {
        token: jefe.token, body: { event_kind: kind, stage, head_count: 2 } });
      assert.ok(r.status < 400, `${kind} falló: ${JSON.stringify(r.body)}`);
    }

    const hist = await pedir("GET", `/livestock/lots/${lote}/events`, { token: jefe.token });
    assert.equal(hist.body.events.length, 3,
      "un hecho guardado que ninguna ruta devuelve es el mismo defecto que esto vino a cerrar");
    assert.equal(hist.body.por_tipo.VACUNACION, 2);
    assert.equal(hist.body.por_tipo.MORTALIDAD, 2);

    // El catálogo viene del servidor, para que la pantalla no cargue su copia.
    const cat = await pedir("GET", "/livestock/event-catalogs", { token: jefe.token });
    assert.deepEqual(cat.body.stages, ah.EVENT_STAGES);
    assert.ok(cat.body.event_kinds.includes("MORTALIDAD"));

    // Otra empresa: el lote responde que no existe, no que no tiene permiso.
    const otra = H.makeOrg("GOS264-OTRA");
    const ajeno = H.seed("gos264_ajeno", "SUPER_ADMIN", { orgId: otra });
    const fuga = await pedir("GET", `/livestock/lots/${lote}/events`, { token: ajeno.token });
    assert.ok(fuga.status === 404 || fuga.body?.events === undefined,
      `la historia del lote de otra empresa se filtró: ${JSON.stringify(fuga.body).slice(0, 200)}`);

    const escritura = await pedir("POST", `/livestock/lots/${lote}/events`, {
      token: ajeno.token, body: { event_kind: "MORTALIDAD", stage: "VIAJE", head_count: 1 } });
    assert.ok(escritura.status >= 400,
      "una empresa ajena no puede escribir en la historia de este lote");
    assert.equal(ah.mortalityRate(lote, jefe.id).deaths_total, 2,
      "y la tasa del dueño del lote no cambió");
  } finally { server.close(); }
});
