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
// GOS-199 · `d` se AGREGÓ —la bitácora de bienestar leída—, y es la SEGUNDA vez
// que la lista se queda corta en esta misma pantalla. Medir en la otra dirección
// después de agregar un bloque dejó de ser un paso opcional de mi ciclo.
//
// Y `f` NO va, aunque la pantalla lo lea en todas sus pestañas: `f` es el ESTADO
// DEL FORMULARIO —`f.headCount`, `f.usableAreaM2`, `f.weaned`— y por diseño no
// viene en ninguna respuesta. Lo agregué, vi aparecer cinco campos legítimos
// como inexistentes, y la salida habría sido meterlos en PROPIOS: cinco
// excusas para que un detector mida menos. Esa es exactamente la maniobra que
// convierte un detector en un sello de goma, así que quité la raíz.
//
// La distinción vale escrita: esta prueba mide lo que la pantalla LEE DE UNA
// RESPUESTA. Lo que la pantalla ESCRIBE en un formulario no es su asunto; eso
// lo vigila la prueba de que ninguna pantalla ofrece un valor que el servidor
// no reconoce.
// GOS-264 · `tas` se AGREGÓ —la tasa de mortalidad leída por la pestaña de la
// historia del lote— y es la TERCERA vez que esta lista se queda corta en esta
// misma pantalla. Medir en la otra dirección después de agregar un bloque no es
// un paso opcional: la pestaña nueva lee seis campos de esa respuesta y sin la
// raíz ninguno se comparaba contra nada.
//
// De paso, la pantalla llamaba `t` a esa respuesta. Una letra que la detectora
// recorre por nombre no puede ser ambigua, así que se renombró en la pantalla a
// `tas` en vez de agregar una raíz de una letra que choca con todo.
const RECORRE = ["sp", "l", "p", "r", "v", "guardado", "d", "tas"];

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

  // ─── GOS-513 · El perfil normativo del destino ────────────────────────────
  //
  // La pestaña de requisitos sanitarios abre con el perfil del país, y lee sus
  // nueve campos. Sin estas dos llamadas ninguno se comparaba contra nada, que
  // es el mismo descuido que el comentario de `tas` ya dejó escrito arriba: una
  // pestaña nueva que lee una respuesta nueva obliga a ejercitar esa respuesta
  // acá, o la prueba la da por inexistente.
  //
  // Van DOS países a propósito, porque las dos ramas devuelven campos
  // distintos: BR tiene perfil propio y SA cae al base europeo, y solo esa
  // segunda trae `fallback_reason`.
  const perfilPropio = await call("GET", "/livestock/profile/BR", t);
  assert.equal(perfilPropio.status, 200, JSON.stringify(perfilPropio.body));
  assert.equal(perfilPropio.body.scope, "PAIS",
    "Brasil debería tener perfil propio: si no, la siembra de `reg_profiles` " +
    "cambió y esta prueba dejó de cubrir la rama del perfil propio");
  anotar(perfilPropio.body);

  const perfilPrestado = await call("GET", "/livestock/profile/SA", t);
  assert.equal(perfilPrestado.status, 200, JSON.stringify(perfilPrestado.body));
  assert.equal(perfilPrestado.body.scope, "BASE",
    "Arabia Saudita debería caer al perfil base: si ya tiene el suyo, cámbiese " +
    "acá por otro destino sin perfil, que de 61 países hay 56");
  assert.ok(perfilPrestado.body.fallback_reason,
    "el perfil prestado no trae el motivo, que es lo que la pantalla anuncia");
  anotar(perfilPrestado.body);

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

  // ─── GOS-199 · LA BITÁCORA DE BIENESTAR ─────────────────────────────────
  //
  // Sin esta llamada, los diez campos de la parada —`water_given`, `mortality`,
  // `animals_down`, `stop_kind`…— salían marcados como inexistentes, y lo que
  // faltaba era el DATO de la prueba, no los campos. La salida fácil habría
  // sido meterlos en PROPIOS: eso excusa el campo y deja de comprobar que el
  // servidor lo devuelve, que es lo único que la prueba mide.
  //
  // Se registra una parada de descanso SIN agua a propósito: es el caso que el
  // servidor avisa y el que una autoridad mira primero.
  const parada = await call("POST", `/livestock/lots/${lote.body.id}/welfare-log`,
    { ...t, body: { recorded_at: "2026-12-07 14:30:00", stop_kind: "DESCANSO",
                    location: "Km 50 vía Ciénaga", water_given: false,
                    feed_given: true, animals_down: 2, mortality: 1,
                    temperature_c: 32, humidity_pct: 70,
                    notes: "Parada técnica" } });
  assert.equal(parada.status, 200, JSON.stringify(parada.body));
  anotar(parada.body);
  assert.match(String(parada.body.aviso), /agua/i,
    "una parada de descanso sin agua no se rechaza —puede ser una parada " +
    "técnica de cinco minutos— pero se avisa, y la pantalla lo muestra");

  // GOS-199 · EL TIPO DE PARADA SE VALIDA, y la lista la sirve el servidor.
  // Antes `registrarParada` aceptaba cualquier texto y la pantalla tenía la
  // lista escrita a mano: «DESCANZO» se guardaba y esa parada quedaba sin
  // clasificar en el documento con el que se responde ante la autoridad.
  const tipos = await call("GET", "/livestock/stop-kinds", t);
  assert.equal(tipos.status, 200, JSON.stringify(tipos.body));
  assert.ok(tipos.body.kinds.includes("DESCANSO"),
    "la pantalla pide esta lista por su nombre en vez de copiarla: " +
    JSON.stringify(tipos.body));
  anotar(tipos.body);

  const malTipo = await call("POST",
    `/livestock/lots/${lote.body.id}/welfare-log`,
    { ...t, body: { stop_kind: "DESCANZO", water_given: true } });
  assert.equal(malTipo.body.error, "TIPO_DE_PARADA_INVALIDO",
    "un tipo que el servidor no reconoce se rechaza NOMBRANDO los válidos, en " +
    "vez de guardarse sin clasificar: " + JSON.stringify(malTipo.body));
  assert.deepEqual(malTipo.body.valid, tipos.body.kinds,
    "y los válidos que devuelve el rechazo son LOS MISMOS que sirve el " +
    "catálogo: dos listas que dicen lo mismo se desincronizan");
  anotar(malTipo.body);

  const bitacora = await call("GET",
    `/livestock/lots/${lote.body.id}/welfare-log`, t);
  assert.equal(bitacora.status, 200, JSON.stringify(bitacora.body));
  anotar(bitacora.body);
  anotar(bitacora.body.paradas?.[0] ?? {});
  assert.equal(bitacora.body.mortalidad, 1,
    "el resumen sale de las filas: un muerto registrado entra en la tasa del lote");
  assert.equal(bitacora.body.con_agua, 0);

  // UNA LLAMADA QUE FALLA A PROPÓSITO. `detail` solo viene en las respuestas de
  // error, y la pantalla lo muestra en su tarjeta roja: sin esto salía marcado
  // como campo inexistente, cuando lo que faltaba era ejercitar el camino del
  // error. Una pantalla que muestra errores también tiene que leer campos
  // reales, y es el camino que nadie prueba.
  // ─── GOS-264 · LA HISTORIA DEL LOTE Y SU TASA DE MORTALIDAD ─────────────
  //
  // `animal_events` existía, `mortalityRate` la leía y nadie la escribía: la
  // tasa respondía CERO siempre. Estas llamadas ejercitan el camino nuevo para
  // que los campos que la pestaña lee se comparen contra respuestas reales.
  const cats = await call("GET", "/livestock/event-catalogs", t);
  assert.equal(cats.status, 200, JSON.stringify(cats.body));
  assert.ok(cats.body.stages.includes("CUARENTENA"),
    "la pantalla pide esta lista por su nombre en vez de copiarla: " +
    JSON.stringify(cats.body));
  anotar(cats.body);

  const hecho = await call("POST", `/livestock/lots/${lote.body.id}/events`,
    { ...t, body: { event_kind: "VACUNACION", stage: "CUARENTENA",
                    head_count: 3, cause: "Aftosa" } });
  assert.equal(hecho.status, 200, JSON.stringify(hecho.body));
  anotar(hecho.body);

  const sinEtapa = await call("POST", `/livestock/lots/${lote.body.id}/events`,
    { ...t, body: { event_kind: "MORTALIDAD", head_count: 1 } });
  assert.equal(sinEtapa.body.error, "ETAPA_REQUERIDA",
    "la etapa no se toma del valor por omisión del esquema: una muerte en " +
    "cuarentena contada como muerte en carretera es la diferencia entre un " +
    "problema de origen y uno de transporte: " + JSON.stringify(sinEtapa.body));
  assert.deepEqual(sinEtapa.body.valid, cats.body.stages,
    "las etapas que nombra el rechazo son LAS MISMAS que sirve el catálogo");
  anotar(sinEtapa.body);

  const historia = await call("GET", `/livestock/lots/${lote.body.id}/events`, t);
  assert.equal(historia.status, 200, JSON.stringify(historia.body));
  anotar(historia.body);
  anotar(historia.body.events?.[0] ?? {});
  assert.ok(historia.body.events.length >= 1,
    "la historia tiene que devolver lo que se escribió, o la pestaña muestra " +
    "vacío sobre datos que existen");

  const tasaLote = await call("GET", `/livestock/lots/${lote.body.id}/mortality`, t);
  assert.equal(tasaLote.status, 200, JSON.stringify(tasaLote.body));
  anotar(tasaLote.body);
  assert.equal(tasaLote.body.deaths_total, 1,
    "el muerto de la parada de bienestar TIENE que estar en la tasa: ese era " +
    "el defecto, dos tablas distintas y la tasa en cero");
  assert.equal(tasaLote.body.by_stage.VIAJE, 1);

  // GOS-336 · La identificación individual. El detector marcó
  // `identificados` e `identificacion_completa` como campos que la pantalla
  // lee y la API no devuelve, y tenía razón: la ruta era nueva y el barrido no
  // pasaba por ella. Se agrega la ruta, no se exentan los campos — exentar un
  // campo para que una prueba pase es lo que convierte el detector en un sello
  // de goma.
  const medios = await call("GET", "/livestock/tag-kinds", t);
  assert.equal(medios.status, 200, JSON.stringify(medios.body));
  anotar(medios.body);
  anotar(medios.body.tag_kinds?.[0] ?? {});

  const cargados = await call("POST",
    `/livestock/lots/${lote.body.id}/individuals`,
    { ...t, body: { desde: 1, hasta: 2, tag_kind: "CARAVANA" } });
  assert.equal(cargados.status, 200, JSON.stringify(cargados.body));
  anotar(cargados.body);

  const animales = await call("GET",
    `/livestock/lots/${lote.body.id}/individuals`, t);
  assert.equal(animales.status, 200, JSON.stringify(animales.body));
  anotar(animales.body);
  anotar(animales.body.animales?.[0] ?? {});
  assert.equal(animales.body.identificados, 2,
    "los dos animales cargados tienen que contarse: ese conteo es el que el " +
    "requisito de identificación mira para pasar de FALTA a CUMPLE");

  // GOS-337 · La confirmación del catálogo de una ruta. Mismo criterio que la
  // identificación de arriba: la ruta se agrega al barrido, no se exentan los
  // campos. Se confirma de verdad, porque la fila confirmada es la única que
  // trae `confirmed_by_name` y `confirmed_at`.
  const reqRuta = await call("POST", "/livestock/health-requirements", { ...t, body: {
    // GOS-356 · «ZZ» pasó a ser «YE»: confirmar una ruta y cargarle requisitos
    // ahora exige que el país exista en el catálogo. «ZZ» no es un país, y una
    // ruta confirmada hacia un país inexistente deja una fila que dice
    // «habilitada» y que la cotización —validada desde GOS-354— nunca empareja.
    // Yemen es un país real del catálogo y sirve igual para lo que esta prueba
    // mide: que la pantalla lea campos que la API de verdad devuelve.
    origin_country: "CO", destination_country: "YE", species_code: "BOV_NOVILLO",
    requirement_kind: "IDENTIFICACION", name: "Identificación del barrido",
    legal_basis: "Prueba del barrido de campos" } });
  assert.equal(reqRuta.status, 200, JSON.stringify(reqRuta.body));

  const confirmada = await call("POST", "/livestock/requirement-routes", { ...t, body: {
    origin_country: "CO", destination_country: "YE", species_code: "BOV_NOVILLO",
    source: "Fuente del barrido de campos, 2026-12" } });
  assert.equal(confirmada.status, 200, JSON.stringify(confirmada.body));
  anotar(confirmada.body);

  const rutasConf = await call("GET", "/livestock/requirement-routes", t);
  assert.equal(rutasConf.status, 200, JSON.stringify(rutasConf.body));
  anotar(rutasConf.body);
  anotar(rutasConf.body.rutas?.[0] ?? {});
  assert.ok((rutasConf.body.rutas || []).length >= 1,
    "la ruta recién confirmada tiene que venir en la lista, o la pantalla " +
    "muestra vacío sobre una confirmación que existe");
  assert.ok(rutasConf.body.rutas[0].confirmed_by_name,
    "y tiene que traer el nombre de quien confirmó: «completo» sin decir " +
    "quién lo dice no se puede defender ante nadie");

  const falla = await call("POST", "/livestock/journey", { ...t, body: {
    speciesFamily: "ESPECIE_QUE_NO_EXISTE", totalHours: 10 } });
  assert.notEqual(falla.status, 200, JSON.stringify(falla.body));
  assert.ok(falla.body.detail,
    `la respuesta de error tiene que traer un detalle legible: ` +
    JSON.stringify(falla.body));
  anotar(falla.body);

  // ─── GOS-226 · P2 · LOS REQUISITOS SANITARIOS Y EL EXPEDIENTE ───────────
  //
  // Diecinueve campos nuevos salieron marcados como inexistentes, y lo que
  // faltaba era ejercitar estas rutas: la salida fácil habría sido meter los
  // diecinueve en PROPIOS, que es la maniobra que este archivo ya nombró como
  // la que convierte un detector en un sello de goma.
  const clases = await call("GET", "/livestock/health-requirement-kinds", t);
  assert.equal(clases.status, 200, JSON.stringify(clases.body));
  anotar(clases.body);
  (clases.body.clases || []).forEach(anotar);

  // Un requisito que el sistema SÍ puede comprobar, con su clave de
  // verificación: sin clave, `satisfies_with` no vendría y el campo saldría
  // marcado por falta del dato, no por no existir.
  const reqCreado = await call("POST", "/livestock/health-requirements", { ...t, body: {
    origin_country: "CO", destination_country: "PE",
    requirement_kind: "PRUEBA_DIAGNOSTICA", name: "Brucelosis para la pantalla",
    satisfies_with: "BRUCELOSIS", validity_days: 60, lead_days: 15,
    issued_by: "ICA", legal_basis: "Pendiente de citar con la autoridad" } });
  assert.equal(reqCreado.status, 200, JSON.stringify(reqCreado.body));
  anotar(reqCreado.body);

  // Y uno SIN clave, para que `avisos` venga de verdad: es lo que la pantalla
  // muestra al guardar.
  const sinClave = await call("POST", "/livestock/health-requirements", { ...t, body: {
    origin_country: "CO", destination_country: "PE",
    requirement_kind: "PRUEBA_DIAGNOSTICA", name: "Lengua azul para la pantalla" } });
  assert.equal(sinClave.status, 200, JSON.stringify(sinClave.body));
  anotar(sinClave.body);
  assert.ok((sinClave.body.avisos || []).length > 0,
    "un requisito automático sin clave de verificación tiene que avisar que " +
    "queda manual: " + JSON.stringify(sinClave.body));
  (sinClave.body.avisos || []).forEach(anotar);

  const reqs = await call("GET",
    "/livestock/health-requirements?origen=CO&destino=PE", t);
  assert.equal(reqs.status, 200, JSON.stringify(reqs.body));
  anotar(reqs.body);
  (reqs.body.requisitos || []).forEach(anotar);

  const autoridades = await call("GET", "/livestock/vet-authorities", t);
  assert.equal(autoridades.status, 200, JSON.stringify(autoridades.body));
  anotar(autoridades.body);
  (autoridades.body.autoridades || []).forEach(anotar);

  // EL EXPEDIENTE del lote creado arriba, que va a PE y ahora tiene requisitos.
  const dossier = await call("GET",
    `/livestock/lots/${lote.body.id}/health-dossier`, t);
  assert.equal(dossier.status, 200, JSON.stringify(dossier.body));
  anotar(dossier.body);
  (dossier.body.requisitos || []).forEach(anotar);
  assert.equal(dossier.body.verdicto, "INCOMPLETO",
    "el lote no tiene la prueba de brucelosis, así que el requisito OBLIGATORIO " +
    "falta y el expediente está incompleto: " + JSON.stringify(dossier.body.verdicto));
  const conClave = (dossier.body.requisitos || [])
    .find(r => r.satisfies_with === "BRUCELOSIS");
  assert.equal(conClave?.estado, "FALTA");
  const sinClaveEval = (dossier.body.requisitos || [])
    .find(r => r.name === "Lengua azul para la pantalla");
  assert.equal(sinClaveEval?.estado, "MANUAL",
    "y el que no declara con qué se cumple queda MANUAL, no FALTA: el sistema " +
    "no puede comprobarlo y tampoco puede acusarlo de faltar");

  // ─── Y LA PRUEBA REGISTRADA, que es la que produce la EVIDENCIA ──────────
  //
  // `evidencia` solo existe en un requisito que CUMPLE, y para que uno cumpla
  // hay que registrar la prueba. Al intentarlo salió el hallazgo del ciclo:
  // ninguna ruta escribía `health_tests`, así que la rama del expediente que
  // evalúa pruebas era inalcanzable y todo requisito diagnóstico habría
  // reportado FALTA para siempre.
  const llaves = await call("GET", `/livestock/lots/${lote.body.id}/test-keys`, t);
  assert.equal(llaves.status, 200, JSON.stringify(llaves.body));
  anotar(llaves.body);
  (llaves.body.claves || []).forEach(anotar);
  assert.ok((llaves.body.claves || []).some(c => c.satisfies_with === "BRUCELOSIS"),
    "el servidor tiene que ofrecer la clave que el requisito exige, o la " +
    "pantalla la haría teclear y «BRUCELOSSIS» quedaría en FALTA para siempre");

  const prueba = await call("POST", `/livestock/lots/${lote.body.id}/health-tests`,
    { ...t, body: { test_name: "Rosa de Bengala", disease: "BRUCELOSIS",
                    result: "NEGATIVO", sampled_at: "2026-12-01",
                    laboratory: "Laboratorio de prueba" } });
  assert.equal(prueba.status, 200, JSON.stringify(prueba.body));
  anotar(prueba.body);
  assert.ok(prueba.body.valid_until,
    "la vigencia se calcula de los días del requisito cuando no viene dada: " +
    "sin vencimiento, una prueba de hace dos años contaría como vigente");
  assert.equal(prueba.body.vigencia_calculada, true);

  const listaPruebas = await call("GET",
    `/livestock/lots/${lote.body.id}/health-tests`, t);
  assert.equal(listaPruebas.status, 200, JSON.stringify(listaPruebas.body));
  anotar(listaPruebas.body);
  (listaPruebas.body.pruebas || []).forEach(anotar);

  // Un resultado de texto libre se rechaza NOMBRANDO los válidos: «neg.» no
  // contaría como negativo y el requisito quedaría en FALTA sin explicación.
  const malResultado = await call("POST",
    `/livestock/lots/${lote.body.id}/health-tests`,
    { ...t, body: { test_name: "X", result: "neg." } });
  assert.equal(malResultado.body.error, "RESULTADO_INVALIDO",
    JSON.stringify(malResultado.body));
  assert.deepEqual(malResultado.body.valid, ["NEGATIVO", "POSITIVO", "NO_CONCLUYENTE"]);
  anotar(malResultado.body);

  const dossier2 = await call("GET",
    `/livestock/lots/${lote.body.id}/health-dossier`, t);
  assert.equal(dossier2.status, 200, JSON.stringify(dossier2.body));
  (dossier2.body.requisitos || []).forEach(anotar);
  const cumplido = (dossier2.body.requisitos || [])
    .find(r => r.satisfies_with === "BRUCELOSIS");
  assert.equal(cumplido?.estado, "CUMPLE", JSON.stringify(cumplido));
  assert.ok(cumplido.evidencia?.includes("Laboratorio"),
    "y el CUMPLE trae su evidencia: un «cumple» sin decir contra qué no se " +
    "puede auditar");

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
