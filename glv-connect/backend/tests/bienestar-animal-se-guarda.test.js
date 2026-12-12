"use strict";
// GOS-187 · El alistamiento del camión se evaluaba y se descartaba.
//
// EL DEFECTO
//
// `POST /livestock/readiness` calculaba el veredicto del alistamiento del
// vehículo con los trece puntos del catálogo y lo devolvía. La tabla
// `vehicle_readiness` existía con las columnas que PRUEBAN la inspección
// —certificado de lavado, producto usado, sellos, inspector—, con sus índices,
// y nada en el sistema la escribía nunca. Igual `journey_welfare_log` y
// `livestock_vehicles`.
//
// O sea que la inspección del camión antes de cargar animales se evaluaba y se
// descartaba. Una inspección que no queda escrita no se puede probar, y es
// justamente la que una autoridad pide cuando algo sale mal en carretera.
//
// Lo encontró el barrido de GOS-186 —tablas cuyo nombre no aparece en el
// código—, que a su vez nació del control de versiones muerto de GOS-183.
//
// LO QUE ESTE ARCHIVO FIJA
//
// 1 · EL VEREDICTO NO SE TECLEA. Lo calcula el evaluador y se guarda el que
//     salió. Hay prueba de que un «APTO» mandado en el cuerpo NO sobrescribe un
//     veredicto de NO_APTO: dejar que quien registra escriba el veredicto
//     convertiría la inspección en una declaración, que es lo que un
//     alistamiento existe para no ser.
// 2 · EL ÁREA UTILIZABLE SE DERIVA de largo por ancho. Un área escrita a mano
//     que no cuadre con las medidas haría que la densidad permitida se calcule
//     sobre un espacio que el camión no tiene.
// 3 · LO QUE AVISA Y NO BLOQUEA: la autorización sanitaria vencida, el
//     alistamiento sin certificado de lavado, la parada de descanso sin agua.
//     Los tres son decisiones del dueño —pregunta 17— y bloquear dejaría un
//     lote sin transporte por una fecha que quizá ya se renovó en papel.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-bienestar-animal";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const ah = require("../services/animalHealth");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("bien_jefe", "SUPER_ADMIN");

let n = 0;
const placa = () => `WGK${String(++n).padStart(3, "0")}`;

// Los trece puntos del catálogo, todos en OK. Se construyen DESDE el catálogo
// del servicio y no escritos a mano: una lista a mano se desfasa cuando se
// agrega un punto, y la prueba seguiría diciendo «completo» con doce de trece.
function todosOk() {
  return ah.READINESS_ITEMS.map(i => ({ code: i.code, result: "OK" }));
}

describe("El bienestar animal se guarda", () => {

test("el vehículo se registra y el área se DERIVA de las medidas", async () => {
  const t = { token: JEFE.token };
  const p = placa();

  const r = await call("POST", "/livestock/vehicles", { ...t, body: {
    plate: p, country_code: "CO", vehicle_type: "CAMION",
    internal_length_m: 12.5, internal_width_m: 2.4, pen_count: 3,
    clear_height_m: 2.1, floor_type: "ANTIDESLIZANTE",
    sanitary_auth_no: "ICA-12345", auth_expires_at: "2027-12-31",
    species_allowed: "BOV_NOVILLO" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.usable_area_m2, 30,
    `12,5 por 2,4 son 30 m². El área no se teclea: un número a mano que no ` +
    `cuadre con las medidas haría que la densidad permitida se calcule sobre ` +
    `un espacio que el camión no tiene. ${JSON.stringify(r.body)}`);

  const fila = db.prepare("SELECT * FROM livestock_vehicles WHERE plate = ?").get(p);
  assert.ok(fila, "la tabla que nadie escribía ahora tiene una fila");
  assert.equal(fila.usable_area_m2, 30);
});

test("la misma placa dos veces se rechaza", async () => {
  const t = { token: JEFE.token };
  const p = placa();

  const uno = await call("POST", "/livestock/vehicles",
    { ...t, body: { plate: p, internal_length_m: 10, internal_width_m: 2.4 } });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));

  // Minúsculas y espacios: la placa se normaliza, así que esto es el MISMO
  // camión y tiene que rechazarse igual.
  const dos = await call("POST", "/livestock/vehicles",
    { ...t, body: { plate: `  ${p.toLowerCase()} `, internal_length_m: 10,
                    internal_width_m: 2.4 } });
  assert.equal(dos.status, 400, JSON.stringify(dos.body));
  assert.equal(dos.body.error, "PLACA_EN_USO",
    "dos filas para el mismo camión dejan los alistamientos repartidos entre " +
    "las dos y ninguna con la historia completa");
});

test("el alistamiento se GUARDA, con su veredicto calculado", async () => {
  const t = { token: JEFE.token };
  const veh = await call("POST", "/livestock/vehicles",
    { ...t, body: { plate: placa(), internal_length_m: 12, internal_width_m: 2.4,
                    sanitary_auth_no: "ICA-999", auth_expires_at: "2028-01-01" } });
  assert.equal(veh.status, 200, JSON.stringify(veh.body));

  const r = await call("POST", "/livestock/readiness-records", { ...t, body: {
    vehicle_id: veh.body.id, items: todosOk(),
    inspector_name: "Pedro Ramírez", wash_cert_no: "LAV-2026-4455",
    wash_product: "Amonio cuaternario", bedding_type: "VIRUTA",
    seal_numbers: ["S-1001", "S-1002"] } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.verdict, "APTO");
  assert.equal(r.body.can_load, true);
  assert.ok(/^ALI-/.test(r.body.check_code),
    `el alistamiento lleva consecutivo propio: ${r.body.check_code}`);

  const fila = db.prepare("SELECT * FROM vehicle_readiness WHERE id = ?")
                 .get(r.body.id);
  assert.ok(fila, "la inspección quedó ESCRITA, que es lo que no pasaba");
  assert.equal(fila.wash_cert_no, "LAV-2026-4455",
    "el certificado de lavado es el documento con el que se prueba que el " +
    "camión venía limpio, y la columna existía sin que nadie la llenara");
  assert.equal(fila.seal_numbers, "S-1001, S-1002");
  assert.equal(fila.inspector_name, "Pedro Ramírez");
  assert.equal(fila.performed_by, JEFE.id,
    "y queda quién la hizo desde la sesión, no desde el cuerpo");
  assert.equal(fila.verdict, "APTO");

  // Y se puede volver a leer, que es la otra mitad: guardar sin poder consultar
  // deja a la persona registrando sin poder mostrar nada.
  const lista = await call("GET",
    `/livestock/readiness-records?vehicle_id=${veh.body.id}`, t);
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  assert.equal(lista.body.records.length, 1);
  assert.ok(lista.body.records[0].plate, "la consulta trae la placa del camión");
});

test("el veredicto NO se puede teclear", async () => {
  const t = { token: JEFE.token };
  const veh = await call("POST", "/livestock/vehicles",
    { ...t, body: { plate: placa(), internal_length_m: 12, internal_width_m: 2.4 } });

  // Un punto bloqueante en falla, y de paso un «APTO» mandado en el cuerpo.
  const items = todosOk();
  // `severity: "BLOQUEANTE"`, no `blocking`. Escribí `blocking` de memoria y la
  // prueba se declaró incapaz de medir en vez de medir mal, que es la forma
  // barata de este error: una afirmación sobre un campo inventado habría
  // pasado en verde.
  const bloqueante = ah.READINESS_ITEMS.find(i => i.severity === "BLOQUEANTE");
  assert.ok(bloqueante,
    "este caso necesita que exista al menos un punto bloqueante en el catálogo");
  items.find(i => i.code === bloqueante.code).result = "FALLA";

  const r = await call("POST", "/livestock/readiness-records", { ...t, body: {
    vehicle_id: veh.body.id, items, inspector_name: "Pedro Ramírez",
    wash_cert_no: "LAV-1", verdict: "APTO", can_load: true,
    blocking_failures: 0 } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.verdict, "NO_APTO",
    `el veredicto lo calcula el evaluador con los trece puntos, no el cuerpo ` +
    `de la petición. Si se pudiera teclear, la inspección sería una ` +
    `declaración: ${JSON.stringify(r.body)}`);
  assert.ok(r.body.blocking_failures >= 1);

  const fila = db.prepare("SELECT verdict, blocking_failures FROM vehicle_readiness WHERE id = ?")
                 .get(r.body.id);
  assert.equal(fila.verdict, "NO_APTO", "y se guardó el calculado, no el mandado");
  assert.ok(fila.blocking_failures >= 1);
});

test("sin inspector no hay inspección", async () => {
  const t = { token: JEFE.token };
  const r = await call("POST", "/livestock/readiness-records", { ...t, body: {
    items: todosOk(), wash_cert_no: "LAV-2" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "INSPECTOR_REQUERIDO",
    "lo que hace valer una inspección es que alguien responda por ella");
});

test("la autorización vencida y el lavado sin certificado AVISAN, no bloquean", async () => {
  const t = { token: JEFE.token };
  const veh = await call("POST", "/livestock/vehicles", { ...t, body: {
    plate: placa(), internal_length_m: 12, internal_width_m: 2.4,
    sanitary_auth_no: "ICA-VIEJO", auth_expires_at: "2020-01-01" } });
  assert.equal(veh.status, 200, JSON.stringify(veh.body));
  assert.ok(veh.body.aviso,
    "registrar un camión con autorización vencida avisa desde el registro");

  const r = await call("POST", "/livestock/readiness-records", { ...t, body: {
    vehicle_id: veh.body.id, items: todosOk(),
    inspector_name: "Pedro Ramírez" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.verdict, "APTO",
    "la autorización vencida NO cambia el veredicto del alistamiento: son dos " +
    "cosas distintas, y mezclarlas haría que un camión limpio salga NO APTO " +
    "por una fecha de papel");
  assert.ok(r.body.aviso.includes("2020-01-01"),
    `el aviso nombra la fecha: "${r.body.aviso}"`);
  assert.ok(/certificado de lavado/i.test(r.body.aviso),
    `y el certificado de lavado que falta: "${r.body.aviso}"`);
});

test("la bitácora del viaje se guarda y se resume", async () => {
  const t = { token: JEFE.token };

  const lote = await call("POST", "/livestock/lots", { ...t, body: {
    species_code: "BOV_NOVILLO", head_count: 40, origin_farm: "La Esperanza",
    operation_kind: "EXPORTACION" } });
  assert.equal(lote.status, 200, JSON.stringify(lote.body));

  const uno = await call("POST", `/livestock/lots/${lote.body.id}/welfare-log`,
    { ...t, body: { recorded_at: "2026-12-07 06:30:00", stop_kind: "DESCANSO",
      location: "Peaje Los Mangos", water_given: 1, feed_given: 1,
      temperature_c: 28.5 } });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));

  const dos = await call("POST", `/livestock/lots/${lote.body.id}/welfare-log`,
    { ...t, body: { recorded_at: "2026-12-07 12:00:00", stop_kind: "DESCANSO",
      location: "Variante de Ciénaga", water_given: 0, mortality: 1,
      animals_down: 2 } });
  assert.equal(dos.status, 200, JSON.stringify(dos.body));
  assert.ok(/SIN agua/i.test(dos.body.aviso),
    `una parada de descanso sin agua es lo primero que mira una autoridad: ` +
    `"${dos.body.aviso}"`);
  assert.ok(/muerto/i.test(dos.body.aviso),
    `y la mortalidad se nombra: "${dos.body.aviso}"`);

  const log = await call("GET", `/livestock/lots/${lote.body.id}/welfare-log`, t);
  assert.equal(log.status, 200, JSON.stringify(log.body));
  assert.equal(log.body.paradas_totales, 2);
  assert.equal(log.body.con_agua, 1);
  assert.equal(log.body.mortalidad, 1);
  assert.equal(log.body.caidos, 2);

  // El resumen sale de las filas y no de un contador aparte: dos sitios que
  // cuentan lo mismo se desincronizan, y el que importa es el de las filas
  // porque es el que se puede mostrar una por una.
  assert.equal(log.body.paradas.length, log.body.paradas_totales);
});

test("no se escribe en el expediente de un lote de OTRA empresa", async () => {
  // La detectora de aislamiento encontró esta fuga en mi propio código: la
  // primera versión preguntaba por el lote sin filtro de empresa, así que con
  // el número de un lote ajeno se podía colgar un alistamiento o una parada en
  // el expediente de otra empresa del grupo.
  //
  // Es el tipo de guarda que uno «sabe» y omite igual cuando está construyendo
  // lo nuevo, y es la razón de que la detectora exista. Esta prueba la fija por
  // el camino de la API, que es por donde entraría.
  const OTRA = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1")
    .get(db.prepare("SELECT organization_id FROM users WHERE id = ?").get(JEFE.id)
           .organization_id);
  assert.ok(OTRA, "este caso necesita una segunda empresa del grupo");
  const ajeno = H.seed("bien_ajeno", "DIRECTOR", { orgId: OTRA.id });

  const lote = await call("POST", "/livestock/lots", { token: JEFE.token, body: {
    species_code: "BOV_NOVILLO", head_count: 20, origin_farm: "La Esperanza",
    operation_kind: "EXPORTACION" } });
  assert.equal(lote.status, 200, JSON.stringify(lote.body));

  const alist = await call("POST", "/livestock/readiness-records",
    { token: ajeno.token, body: { lot_id: lote.body.id, items: todosOk(),
      inspector_name: "Alguien de otra empresa" } });
  assert.ok([400, 403, 404].includes(alist.status),
    `un lote de otra empresa no acepta alistamiento: ${alist.status} ` +
    `${JSON.stringify(alist.body)}`);

  const parada = await call("POST", `/livestock/lots/${lote.body.id}/welfare-log`,
    { token: ajeno.token, body: { stop_kind: "DESCANSO", water_given: 1 } });
  assert.ok([400, 403, 404].includes(parada.status),
    `ni parada en su bitácora: ${parada.status} ${JSON.stringify(parada.body)}`);

  // Y la bitácora del lote no se puede LEER desde la otra empresa.
  const log = await call("GET", `/livestock/lots/${lote.body.id}/welfare-log`,
                         { token: ajeno.token });
  if (log.status === 200) {
    assert.equal(log.body.paradas_totales, 0,
      `la bitácora de un lote ajeno sale vacía, no con sus filas: ` +
      `${JSON.stringify(log.body)}`);
  }
});

test("una parada de un lote que no existe se rechaza", async () => {
  const t = { token: JEFE.token };
  const r = await call("POST", "/livestock/lots/999999/welfare-log",
    { ...t, body: { stop_kind: "DESCANSO", water_given: 1 } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "LOTE_NO_EXISTE",
    "una parada es de un lote: sin el lote no se sabe de qué animales se " +
    "está hablando");
});

});
