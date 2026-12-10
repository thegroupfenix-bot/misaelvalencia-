"use strict";
// GOS-170 · La pantalla de ganadería lee campos reales.
//
// LO QUE MÁS IMPORTA DE ESTE ARCHIVO
//
// Tres de las cuatro pestañas son CÁLCULOS que deciden si un lote sale: la
// densidad de carga, el plan de viaje y el alistamiento del vehículo. Si la
// pantalla lee un campo con otro nombre, no falla: muestra un guion donde iba
// la capacidad máxima, o una tabla de tramos vacía, y quien la mira concluye
// que el sistema no sabe. Con eso se carga de más o se viaja sin descansos.
//
// Y la cuarta es el DICTAMEN del veterinario, que sí se guarda.
//
// LA REGLA VIVE EN EL AYUDANTE
//
// `tests/helpers/campos-de-pantalla.js`, compartido desde GOS-163. Acá quedan
// solo las fixtures.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-ganaderia";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const H = require("./helpers/func-harness");
const C = require("./helpers/campos-de-pantalla");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const GLV = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const VET = H.seed("gan_vet", "SUPER_ADMIN");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Ganaderia.jsx");

// `sp` es una especie del desplegable, `l` un lote, `p` un punto de
// alistamiento, `r` el resultado de un cálculo. `e` no va: el ayudante lo
// rechaza porque es el evento del navegador.
// GOS-187 · `v` y `guardado` se AGREGARON, y el motivo importa: la pantalla
// creció con el bloque de registrar la inspección —el camión elegido y la
// respuesta guardada— y esta lista no los tenía. Inyecté un campo inventado en
// ese bloque y la prueba siguió VERDE: no lo veía porque no estaba mirando esas
// raíces.
//
// Una detectora que crece menos que la pantalla que vigila deja de vigilarla, y
// pasa igual la prueba de estar escrita. Lo descubrí midiendo en la otra
// dirección, que es lo único que distingue un detector de un sello de goma.
const RECORRE = ["sp", "l", "p", "r", "v", "guardado"];

const PROPIOS = [
  // Claves que la pantalla arma o que vienen de objetos anidados medidos aparte.
  "datos", "error", "species", "lots", "items", "legs", "ok",
  // `result` y `code` los pone la pantalla al marcar un punto, y vuelven en la
  // respuesta: se miden en la prueba del alistamiento.
  "result", "code",
  // GOS-187 · Las que la pantalla arma para el formulario de registrar.
  "vehicles",
];

describe("La pantalla de ganadería lee campos que la API devuelve", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 12,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: VET.token };
  const { anotar, vistas } = C.anotador();

  const sp = await call("GET", "/livestock/species", t);
  const especies = sp.body.species || [];
  assert.ok(especies.length > 0, "hace falta el catálogo de especies sembrado");
  especies.forEach(anotar);

  // Un lote real, por la ruta.
  const lote = await call("POST", "/livestock/lots", { ...t, body: {
    species_code: especies[0].code, head_count: 40, avg_weight_kg: 420,
    origin_country: "CO", destination_country: "PE",
    client_name: "Cliente de prueba", operation_kind: "EXPORTACION" } });
  assert.equal(lote.status, 200, JSON.stringify(lote.body));

  const lotes = await call("GET", "/livestock/lots", t);
  (lotes.body.lots || []).forEach(anotar);

  // Los tres cálculos.
  const dens = await call("POST", "/livestock/stocking", { ...t, body: {
    headCount: 40, usableAreaM2: 28, speciesFamily: especies[0].family,
    weightKg: 420 } });
  assert.equal(dens.status, 200, JSON.stringify(dens.body));
  anotar(dens.body);

  const viaje = await call("POST", "/livestock/journey", { ...t, body: {
    speciesFamily: especies[0].family, totalHours: 18, weaned: true } });
  assert.equal(viaje.status, 200, JSON.stringify(viaje.body));
  anotar(viaje.body);
  (viaje.body.legs || []).forEach(anotar);

  const alist = await call("POST", "/livestock/readiness", { ...t, body: { items: [] } });
  assert.equal(alist.status, 200, JSON.stringify(alist.body));
  anotar(alist.body);
  (alist.body.items || []).forEach(anotar);

  // GOS-187 · El camión y la inspección REGISTRADA, que es lo que la pantalla
  // lee ahora. Sin esto, los campos del bloque nuevo no se comparan contra
  // nada: el camión tiene que existir para que su placa y su área se midan.
  const camion = await call("POST", "/livestock/vehicles", { ...t, body: {
    plate: "WGK900", internal_length_m: 12, internal_width_m: 2.4,
    sanitary_auth_no: "ICA-777", auth_expires_at: "2028-06-30" } });
  assert.equal(camion.status, 200, JSON.stringify(camion.body));

  const camiones = await call("GET", "/livestock/vehicles", t);
  assert.equal(camiones.status, 200, JSON.stringify(camiones.body));
  const flota = camiones.body.vehicles || [];
  assert.ok(flota.length > 0, "el camión recién registrado tiene que aparecer");
  flota.forEach(anotar);

  const registrada = await call("POST", "/livestock/readiness-records", { ...t, body: {
    vehicle_id: camion.body.id,
    items: (alist.body.items || []).map(i => ({ code: i.code, result: "OK" })),
    inspector_name: "Pedro Ramírez", wash_cert_no: "LAV-1",
    seal_numbers: ["S-1"] } });
  assert.equal(registrada.status, 200, JSON.stringify(registrada.body));
  anotar(registrada.body);

  // EL DICTAMEN, que es la única de las cuatro pestañas que ESCRIBE. Sin esta
  // llamada, `inspected`, `unfit`, `inspection_id` y `detail` salían marcados
  // como campos inexistentes: lo que faltaba era el dato de la prueba.
  //
  // El veterinario NO tiene credencial registrada, y eso se puede: GOS-18
  // bloquea la credencial VENCIDA, no la que falta —si bastara con no tener
  // credencial, el primer día quedaría bloqueado todo el mundo—.
  const dictamen = await call("POST", "/livestock/fitness", { ...t, body: {
    lotId: lote.body.id,
    inspection_kind: "PREEMBARQUE",
    location: "Corral de origen",
    // EL CONTRATO REAL: `tag_number`, `decision` y `reason_code`. Mi primera
    // versión mandaba `{tag, fit, reason}` y el dictamen se guardaba contando
    // CERO no aptos, porque `decision` llegaba vacío: el animal con cojera
    // quedaba dictaminado como si no tuviera nada.
    assessments: [
      { tag_number: "CO-0001", decision: "APTO" },
      { tag_number: "CO-0002", decision: "NO_APTO", reason_code: "COJERA",
        note: "Pata trasera" },
    ] } });
  assert.equal(dictamen.status, 200, JSON.stringify(dictamen.body));
  anotar(dictamen.body);
  assert.equal(dictamen.body.verdict, "APTO_PARCIAL",
    "un lote con uno apto y uno no apto es PARCIAL, no apto ni rechazado: " +
    JSON.stringify(dictamen.body));
  assert.equal(dictamen.body.inspected, 2, JSON.stringify(dictamen.body));
  assert.equal(dictamen.body.unfit, 1,
    "el animal con cojera tiene que contar como NO apto: es lo que la pantalla " +
    "muestra en rojo y lo que separa al animal del embarque");

  // UNA LLAMADA QUE FALLA A PROPÓSITO. `detail` solo viene en las respuestas de
  // error, y la pantalla lo muestra en su tarjeta roja: sin esto salía marcado
  // como campo inexistente, cuando lo que faltaba era ejercitar el camino del
  // error. Una pantalla que muestra errores también tiene que leer campos
  // reales, y es el camino que nadie prueba.
  const falla = await call("POST", "/livestock/journey", { ...t, body: {
    speciesFamily: "ESPECIE_QUE_NO_EXISTE", totalHours: 10 } });
  assert.notEqual(falla.status, 200, JSON.stringify(falla.body));
  assert.ok(falla.body.detail,
    `la respuesta de error tiene que traer un detalle legible: ` +
    JSON.stringify(falla.body));
  anotar(falla.body);

  assert.ok(vistas.size > 20,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las rutas ` +
    `no devolvieron lo creado y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("ganadería", faltan,
              "tests/pantalla-ganaderia-lee-campos-reales.test.js"));
});

test("la lista de alistamiento sale del SERVIDOR, no de la pantalla", async () => {
  // La pantalla no trae su propia copia de los trece puntos: manda la lista
  // vacía y el servicio devuelve el catálogo con su etiqueta y su severidad.
  // Esta prueba fija ese contrato, porque es lo que evita una copia que se
  // desfase el día que alguien agregue un punto.
  const r = await call("POST", "/livestock/readiness",
                       { token: VET.token, body: { items: [] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const items = r.body.items || [];
  assert.ok(items.length >= 10,
    `el servicio devolvió ${items.length} puntos: la pantalla los usa como ` +
    `catálogo, así que si vienen vacíos la lista queda sin nada que marcar`);
  for (const campo of ["code", "label", "severity", "result"]) {
    assert.ok(campo in items[0],
      `falta ${campo} en el punto: ${JSON.stringify(items[0])}`);
  }
  assert.equal(items[0].result, "SIN_EVALUAR",
    "sin evaluar nada, los puntos tienen que venir SIN_EVALUAR: si vinieran " +
    "como CUMPLE, la pantalla mostraría un vehículo apto que nadie revisó");
  // EL SISTEMA ES MÁS ESTRICTO DE LO QUE YO HABÍA SUPUESTO, y tiene razón: un
  // punto BLOQUEANTE sin evaluar cuenta como incumplido, así que con la lista
  // en blanco el veredicto es NO_APTO y no INCOMPLETO. No se carga «a falta de
  // revisar el piso». Mi primera versión de esta prueba esperaba INCOMPLETO y
  // la corregí hacia la conducta real, no al revés.
  assert.equal(r.body.verdict, "NO_APTO",
    "con la lista en blanco los bloqueantes están sin evaluar, y eso ya " +
    "impide cargar");
  assert.equal(r.body.can_load, false);
});

test("un punto BLOQUEANTE incumplido impide cargar", async () => {
  // Que la lista se muestre no sirve si el veredicto no cambia. Esta prueba
  // ata lo que la pantalla pinta a la decisión que el servicio toma.
  const base = await call("POST", "/livestock/readiness",
                          { token: VET.token, body: { items: [] } });
  // `OK` y no `CUMPLE`: el servicio cuenta como incumplido todo lo que no sea
  // `OK` ni `NO_APLICA`. Escribí «CUMPLE» en la pantalla y en esta prueba, y
  // con ese valor un vehículo con los trece puntos marcados volvía NO APTO: la
  // pantalla parecía funcionar y no se podía declarar apto nada.
  const todos = (base.body.items || []).map(i => ({ code: i.code, result: "OK" }));
  assert.ok(todos.length > 0);

  const apto = await call("POST", "/livestock/readiness",
                          { token: VET.token, body: { items: todos } });
  assert.equal(apto.body.verdict, "APTO", JSON.stringify(apto.body).slice(0, 200));
  assert.equal(apto.body.can_load, true);

  const bloqueante = (base.body.items || []).find(i => i.severity === "BLOQUEANTE");
  assert.ok(bloqueante, "hace falta al menos un punto bloqueante en el catálogo");
  const conFalla = todos.map(i =>
    i.code === bloqueante.code ? { ...i, result: "NO_CUMPLE" } : i);

  const noApto = await call("POST", "/livestock/readiness",
                            { token: VET.token, body: { items: conFalla } });
  assert.equal(noApto.body.verdict, "NO_APTO", JSON.stringify(noApto.body).slice(0, 200));
  assert.equal(noApto.body.can_load, false);
  assert.ok((noApto.body.blocking_detail || []).includes(bloqueante.label),
    "el detalle tiene que nombrar el punto que falló, que es lo que la " +
    "pantalla lista para que alguien lo arregle");
});

test("la sobrecarga se dice con la cifra, no con un sí o un no", async () => {
  // La pantalla muestra «sobrecarga de N animales», y ese N viene del
  // servicio. Si solo viniera un booleano, la pantalla tendría que calcular la
  // diferencia y habría dos aritméticas del mismo exceso.
  const sp = await call("GET", "/livestock/species", { token: VET.token });
  const uno = (sp.body.species || [])[0];

  const r = await call("POST", "/livestock/stocking", { token: VET.token, body: {
    headCount: 500, usableAreaM2: 28, speciesFamily: uno.family, weightKg: 420 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.compliant, false);
  assert.ok(r.body.excess_head > 0,
    `con 500 animales en 28 m² el exceso tiene que venir con cifra: ` +
    JSON.stringify(r.body).slice(0, 200));
  assert.equal(r.body.excess_head, r.body.head_count - r.body.capacity_max,
    "y la cifra tiene que cuadrar con la capacidad que el mismo servicio " +
    "devuelve, o la pantalla mostraría dos números que no se explican entre sí");
  assert.ok(GLV > 0);
});

});
