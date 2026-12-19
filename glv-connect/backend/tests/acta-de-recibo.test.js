"use strict";
// GOS-66 · El acta de recibo, y el caso de los 680 sacos.
//
// LO QUE EL DUEÑO PIDIÓ, LITERAL
//
// > «Si es en bodega cliente, si es transporte transportadora, para reclamos e
// > informes. Recuerda que hay despachos que son 680 sacos y deben llegar 680,
// > si no llegan este faltante responde la transportadora.»
//
// EL HUECO QUE ESTO CIERRA, Y NO ERA EL QUE PARECÍA
//
// La plantilla del acta existía con firma obligatoria. La evaluación del
// faltante existía: plazo del artículo 1028, tolerancia por medida de carga y
// responsable sugerido por el lugar. Lo que no había era el punto donde se
// registra CUÁNTO LLEGÓ.
//
// Así que el número que decide quién paga lo restaba una persona de cabeza y lo
// escribía en un formulario. Y lo despachado y lo recibido nunca quedaban en la
// misma fila, así que «llegó con menos» no tenía contra qué compararse.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-actas";

const db = require("../db/database");
const rec = require("../services/receptions");

let seq = 0;
function usuario(nombre, rol, { org = null } = {}) {
  const oid = org ?? db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, oid)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const PATIO = usuario("acta_patio", "SUPER_ADMIN");

// Un despacho CONTADO, que es el caso del dueño: 680 sacos.
function despachoContado({ unidades = 680, entregado = "2026-12-05 14:00",
                           creadoPor = PATIO.id } = {}) {
  const code = `DSP-ACTA-${++seq}`;
  // GOS-72 · El despacho nace con su EMPRESA.
  //
  // `ct_dispatches` tiene columna de organización desde GOS-72 y sus consultas
  // la exigen. Un arnés que siembra despachos sin empresa crea filas que el
  // código no puede ver: es la octava vez en esta sesión que una prueba resulta
  // menos realista que el sistema, y la octava que el sistema tiene razón.
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(creadoPor)?.organization_id ?? null;
  return db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, origin, destination,
     client_name, product, cargo_measure, planned_units, cargo_unit_name,
     planned_kg, delivered_at, created_by, organization_id)
    VALUES (?,'ENTREGADO','Transportes del Caribe','ABC123','Cartagena','Bogotá',
            'Molinos SAS','Maíz','UNIDADES',?,'sacos',?,?,?,?)`)
    .run(code, unidades, unidades * 50, entregado, creadoPor, org).lastInsertRowid;
}

// Un despacho a GRANEL, que sí tiene tolerancia de merma.
function despachoGranel({ kg = 30000, entregado = "2026-12-05 14:00" } = {}) {
  const code = `DSP-GRAN-${++seq}`;
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(PATIO.id)?.organization_id ?? null;
  return db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, origin, destination,
     client_name, product, cargo_measure, planned_kg, delivered_at, created_by,
     organization_id)
    VALUES (?,'ENTREGADO','Transportes del Caribe','ABC123','Cartagena','Bogotá',
            'Molinos SAS','Maíz a granel','PESO',?,?,?,?)`)
    .run(code, kg, entregado, PATIO.id, org).lastInsertRowid;
}

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/receptions", require("../routes/receptions"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// ─── EL CASO DEL DUEÑO ──────────────────────────────────────────────────────

test("680 sacos despachados, 674 recibidos en transporte: responde la transportadora",
  async () => {
    const d = despachoContado({ unidades: 680 });

    const r = await call("POST", "/receptions", PATIO, {
      dispatch_id: d, place: "TRANSPORTE", received_units: 674,
      received_at: "2026-12-05 16:30",
      receiver_name: "Jairo Peña", receiver_document: "80123456",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));

    // LA DIFERENCIA SE CALCULA, NO SE TECLEA. Es el punto de todo el módulo.
    assert.equal(r.body.despachado_unidades, 680);
    assert.equal(r.body.recibido_unidades, 674);
    assert.equal(r.body.diferencia_unidades, 6);
    assert.equal(r.body.hay_diferencia, true);
    assert.equal(r.body.falta, true);

    // Y de ahí sale la novedad, por la vía que ya existía.
    assert.ok(r.body.issue_id, "tiene que crear la novedad");
    assert.equal(r.body.responsable_sugerido, "TRANSPORTADORA",
      "revisado en TRANSPORTE: responde la transportadora, como pidió el dueño");

    // La novedad quedó con el tipo y la cantidad correctos, y CONTADA en
    // unidades: no en kilos, que es lo que haría perder la tolerancia cero.
    const n = db.prepare(
      "SELECT * FROM ct_delivery_issues WHERE id = ?").get(r.body.issue_id);
    assert.equal(n.issue_type, "FALTANTE");
    assert.equal(n.quantity_units, 6);
    assert.equal(n.detected_place, "TRANSPORTE");
    // La medida es del DESPACHO, no de la novedad: no se duplica una columna
    // que se puede unir. Mi primera versión de esta prueba la buscó en la
    // novedad y el esquema me corrigió.
    assert.equal(db.prepare(
      "SELECT cargo_measure FROM ct_dispatches WHERE id = ?").get(d).cargo_measure,
      "UNIDADES");
    // TOLERANCIA CERO en carga contada: 680 sacos despachados son 680
    // entregados. Los seis que faltan son seis, no «seis menos el 1% de merma».
    assert.equal(n.tolerance_units, 0,
      "una carga contada no tiene tolerancia de merma: aplicarle 1% a 680 sacos " +
      "sería regalarle casi siete a la transportadora");
    assert.equal(n.excess_units, 6);
  });

test("en bodega del cliente, el responsable sugerido es el cliente", async () => {
  const d = despachoContado({ unidades: 680 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 678,
    received_at: "2026-12-05 16:30",
    receiver_name: "Ana Ruiz", receiver_document: "52333111" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.responsable_sugerido, "CLIENTE",
    "revisado en bodega del cliente: responde el cliente, como pidió el dueño");
});

test("680 de 680: no hay novedad, y el acta se emite igual", async () => {
  // Una entrega completa también necesita acta: es el papel que prueba que
  // llegó completo, y es lo que defiende a GLV si el cliente reclama después.
  const d = despachoContado({ unidades: 680 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 680,
    receiver_name: "Ana Ruiz", receiver_document: "52333111" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.hay_diferencia, false);
  assert.equal(r.body.falta, false);
  assert.equal(r.body.sobra, false);
  assert.equal(r.body.issue_id, undefined, "sin diferencia no hay novedad");
  assert.ok(r.body.issuance_code, "el acta se emite de todos modos");
});

test("llegó MÁS de lo despachado: se registra como SOBRANTE", async () => {
  // Puede ser un error de conteo al cargar, carga de otro cliente, o un
  // despacho mal digitado. Las tres hay que verlas, y ninguna se descubre si el
  // sistema solo mira los faltantes.
  const d = despachoContado({ unidades: 680 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 683,
    receiver_name: "Ana Ruiz", receiver_document: "52333111" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.diferencia_unidades, -3);
  assert.equal(r.body.sobra, true);
  assert.equal(r.body.falta, false);
  const n = db.prepare(
    "SELECT issue_type FROM ct_delivery_issues WHERE id = ?").get(r.body.issue_id);
  assert.equal(n.issue_type, "SOBRANTE");
});

// ─── La medida de la carga decide qué se exige ──────────────────────────────

test("una carga contada sin el conteo se rechaza, y dice por qué", async () => {
  const d = despachoContado({ unidades: 680 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_kg: 33900 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "CONTEO_REQUERIDO");
  assert.match(r.body.detail, /680 sacos despachadas|680 sacos/);
});

test("una carga a granel se compara por peso, y sí tiene tolerancia", async () => {
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "TRANSPORTE", received_kg: 29850,
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.medida, "PESO");
  assert.equal(r.body.diferencia_kg, 150);
  assert.ok(r.body.issue_id);
  const n = db.prepare(
    "SELECT * FROM ct_delivery_issues WHERE id = ?").get(r.body.issue_id);
  assert.equal(n.quantity_kg, 150);
  // LA TOLERANCIA A GRANEL QUEDA NULA, Y ESO ES LO QUE HAY
  //
  // Mi primera versión de esta prueba exigía que viniera evaluada. No viene, y
  // la razón no es un defecto de este módulo: el porcentaje de merma SOLO puede
  // llegar por el cuerpo de la petición, porque el sistema no tiene de dónde
  // deducirlo. El tiquete de báscula tiene su columna y las condiciones
  // comerciales existen, pero ninguna está conectada.
  //
  // Se afirma lo que es cierto en vez de lo que me gustaría: sin porcentaje, no
  // hay tolerancia evaluada.
  assert.equal(n.tolerance_kg, null,
    "sin porcentaje de merma configurado no hay tolerancia que aplicar");
});

// ─── GOS-507b · LA TOLERANCIA SEGÚN EL LUGAR ───────────────────────────────
//
// La prueba de arriba decía «sin porcentaje configurado no hay tolerancia», y
// su comentario explicaba el motivo: el sistema no tenía de dónde deducirlo.
// Dejó de ser cierto cuando el dueño contestó la P70 con el marco legal.
//
// Sigue pasando igual, y eso es correcto: TRANSPORTE es trayecto terrestre, y
// ahí la ley NO fija número --el Código de Comercio habla de merma natural sin
// cifra-- así que no hay nada que aplicar. Lo que cambió es que ahora el
// sistema SABE por qué no aplica, en vez de no tener de dónde sacarlo.
//
// Lo que sigue prueba la otra mitad, y sin ella el cambio estaría verde por
// ausencia: que un recibo EN PUERTO sí reciba el 5 % de la DIAN.
test("un recibo en PUERTO sí trae la tolerancia de la DIAN", async () => {
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "PUERTO", received_kg: 29850,
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  assert.equal(r.status, 201, JSON.stringify(r.body));

  const n = db.prepare("SELECT * FROM ct_delivery_issues WHERE id = ?")
    .get(r.body.issue_id);

  // 5 % de 30.000 kg son 1.500. La diferencia de 150 kg cabe de sobra.
  assert.equal(n.tolerance_kg, 1500,
    "descargue de buque: el Decreto 1165 de 2019 admite hasta el 5 %");
  assert.equal(n.quantity_kg, 150);
});

test("y el MISMO despacho en TRANSPORTE no la trae: son normas distintas", async () => {
  // El contrapeso, y es el defecto que una prueba me atrapó: la primera
  // versión aplicaba el 5 % de PUERTO a toda recepción. En 30.000 kg eso
  // habría dejado pasar 1.500 kg como «dentro de tolerancia» cuando en tierra
  // se pacta entre 0,2 % y 0,5 %: hasta 1.350 kg de pérdida aceptada en
  // silencio por mirar la norma equivocada.
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "TRANSPORTE", received_kg: 29850,
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  const n = db.prepare("SELECT * FROM ct_delivery_issues WHERE id = ?")
    .get(r.body.issue_id);
  assert.equal(n.tolerance_kg, null,
    "trayecto terrestre: la ley no fija número, así que no se compara nada");
});

// ─── GOS-509 · EL 5 % NO PROTEGE SOLO ──────────────────────────────────────
//
// La respuesta del dueño a la P70 no se agota en el porcentaje:
//
//   «Para que la merma no genere sanción aduanera, debe justificarse
//    técnicamente por la naturaleza del producto y certificarse mediante el
//    pesaje en básculas portuarias autorizadas o inspección de calados.»
//
// El sistema aplicaba el 5 % y no capturaba NADA de eso. Un acta podía decir
// «dentro de tolerancia» sin que existiera la certificación que permite
// invocarla: la cifra se ve bien y no protege de nada.

test("un recibo en puerto SIN decir con qué se pesó lo advierte", async () => {
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "PUERTO", received_kg: 29850,
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  assert.equal(r.status, 201);

  // El acta SALE --bloquearla es decisión del dueño, no mía-- pero lo dice.
  assert.ok(r.body.aviso_sustento, "tiene que advertir que falta el sustento");
  assert.match(r.body.aviso_sustento, /1165/);
  assert.match(r.body.aviso_sustento, /calados|portuaria/i);
  assert.match(r.body.aviso_sustento, /sanci/i,
    "y decir qué se arriesga, no solo que falta un campo");
});

test("con el método de pesaje declarado, el aviso desaparece", async () => {
  // El contrapeso. Sin esto, un aviso que saliera SIEMPRE pasaría la prueba
  // de arriba, y un aviso que sale siempre se aprende a ignorar.
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "PUERTO", received_kg: 29850,
    weighing_method: "DRAFT_SURVEY",
    technical_justification: "Merma por higroscopicidad de la urea en travesía",
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  assert.equal(r.status, 201);
  assert.equal(r.body.aviso_sustento, undefined,
    "con el sustento declarado no hay nada que advertir");

  // Y queda GUARDADO con la novedad, que es lo que se muestra el día que
  // haya que sustentar la diferencia ante la DIAN.
  const n = db.prepare("SELECT * FROM ct_delivery_issues WHERE id = ?")
    .get(r.body.issue_id);
  assert.equal(n.weighing_method, "DRAFT_SURVEY");
  assert.match(n.technical_justification, /higroscopicidad/);
});

test("un recibo en TRANSPORTE no lleva ese aviso: la norma es otra", async () => {
  // El 5 % es de aduana. En carretera no aplica, así que advertir que falta
  // el sustento aduanero sería un aviso fuera de lugar en cada acta de
  // camión, y los avisos fuera de lugar se aprenden a ignorar.
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "TRANSPORTE", received_kg: 29850,
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  assert.equal(r.body.aviso_sustento, undefined);
});

test("un método de pesaje inventado se rechaza", async () => {
  // Texto libre acá dejaría el sustento en «lo que alguien escribió», que es
  // exactamente lo que la certificación existe para evitar.
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "PUERTO", received_kg: 29850,
    weighing_method: "A_OJO",
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  assert.equal(r.status, 400, JSON.stringify(r.body).slice(0, 200));
});

test("una carga a granel sin peso se rechaza", async () => {
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "TRANSPORTE", received_units: 600 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "PESO_REQUERIDO");
});

// ─── La cifra ambigua ───────────────────────────────────────────────────────

test("«2.500» sacos se RECHAZA: no hay moneda con la que desambiguar", async () => {
  // Defecto 44/47 de la auditoría. Con 680 da igual, pero con 2.500 la
  // diferencia entre 2500 y 2,5 es el reclamo entero. Y una cantidad de carga
  // no tiene moneda con la que decidir, así que no se adivina.
  const d = despachoContado({ unidades: 2500 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: "2.500" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "CANTIDAD_AMBIGUA");
  assert.match(r.body.detail, /sin puntos ni comas/);
});

test("medio saco no existe: el conteo es entero", async () => {
  const d = despachoContado({ unidades: 680 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 679.5 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "CANTIDAD_NO_ENTERA");
});

// ─── Un despacho se recibe UNA vez ──────────────────────────────────────────

test("el segundo acta del mismo despacho se rechaza", async () => {
  // Dos actas del mismo descargue con cifras distintas es exactamente lo que un
  // transportador usaría para discutir un reclamo.
  const d = despachoContado({ unidades: 680 });
  const a = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 674 });
  assert.equal(a.status, 201);

  const b = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 680 });
  assert.equal(b.status, 409);
  assert.equal(b.body.error, "YA_RECIBIDO");
  assert.equal(b.body.reception_code, a.body.reception_code);
  assert.match(b.body.detail, /corrija el acta/);
});

test("el doble clic no deja dos actas", async () => {
  const d = despachoContado({ unidades: 680 });
  const cuerpo = { dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 680 };
  const a = await call("POST", "/receptions", PATIO, cuerpo);
  const b = await call("POST", "/receptions", PATIO, cuerpo);
  assert.equal(a.status, 201);
  assert.equal(b.status, 409);
  const n = db.prepare(
    "SELECT COUNT(*) n FROM ct_receptions WHERE dispatch_id = ?").get(d).n;
  assert.equal(n, 1);
});

// ─── Lo que el acta dice de sí misma ────────────────────────────────────────

test("el acta se emite sin firmar, y LO DICE", async () => {
  // La firma solo se consigue en el destino. Decirlo al registrar es lo que da
  // la oportunidad; descubrirlo el día del reclamo es el único día en que ya no
  // se puede conseguir.
  const d = despachoContado({ unidades: 680 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 680,
    receiver_name: "Ana Ruiz", receiver_document: "52333111" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.aviso, /SIN FIRMAR/);

  // Y la emisión quedó ligada al acta, no colgando.
  const fila = db.prepare(
    "SELECT issuance_id FROM ct_receptions WHERE id = ?").get(r.body.id);
  assert.equal(fila.issuance_id, r.body.issuance_id);
});

test("sin nombre y documento de quien recibió, el acta avisa", async () => {
  const d = despachoContado({ unidades: 680 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 680 });
  assert.equal(r.status, 201);
  assert.match(r.body.aviso, /prueba que alguien escribió que recibió/);
});

// ─── La corrección ──────────────────────────────────────────────────────────

test("corregir un conteo exige motivo y conserva la cifra anterior", async () => {
  const d = despachoContado({ unidades: 680 });
  const a = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 674 });
  assert.equal(a.status, 201);

  const sinMotivo = await call("POST", `/receptions/${a.body.id}/corregir`,
    PATIO, { received_units: 680 });
  assert.equal(sinMotivo.status, 400);
  assert.equal(sinMotivo.body.error, "MOTIVO_REQUERIDO");

  const ok = await call("POST", `/receptions/${a.body.id}/corregir`, PATIO, {
    received_units: 680,
    reason: "se recontó con el conductor presente y estaban los 680" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.diferencia_unidades, 0);
  assert.equal(ok.body.hay_diferencia, false);

  // La cifra anterior NO se borra: dos cifras del mismo descargue hay que poder
  // explicarlas.
  const fila = db.prepare("SELECT * FROM ct_receptions WHERE id = ?").get(a.body.id);
  assert.equal(fila.previous_units, 674);
  assert.equal(fila.received_units, 680);
  assert.match(fila.correction_reason, /se recontó/);

  // Y LA NOVEDAD NO SE REESCRIBE SOLA. Puede tener un valor cobrado o un
  // reclamo radicado; cambiarla por detrás dejaría un reclamo cuyo soporte dice
  // otra cosa. Se dice qué quedó desalineado.
  assert.match(ok.body.aviso, /SIGUE con la cantidad anterior/);
  const n = db.prepare("SELECT quantity_units FROM ct_delivery_issues WHERE id = ?")
    .get(fila.issue_id);
  assert.equal(n.quantity_units, 6, "la novedad conserva su cantidad");
});

test("una tercera cifra del mismo descargue se rechaza", async () => {
  const d = despachoContado({ unidades: 680 });
  const a = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 674 });
  await call("POST", `/receptions/${a.body.id}/corregir`, PATIO, {
    received_units: 678, reason: "primer recuento con el cliente" });
  const tercera = await call("POST", `/receptions/${a.body.id}/corregir`, PATIO, {
    received_units: 680, reason: "segundo recuento, ahora sí" });
  assert.equal(tercera.status, 400);
  assert.equal(tercera.body.error, "YA_CORREGIDA");
  assert.match(tercera.body.detail, /no se puede defender ante nadie/);
});

// ─── Lo pendiente ───────────────────────────────────────────────────────────

test("los despachos entregados SIN acta se pueden consultar", async () => {
  // Es la pregunta de quien tiene que ponerse al día, y la que no se podía
  // hacer: una entrega sin acta es una entrega que no se puede defender.
  const d = despachoContado({ unidades: 680, entregado: "2026-11-20 10:00" });
  const r = await call("GET", "/receptions/sin-acta", PATIO);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const mio = r.body.despachos.find(x => x.id === d);
  assert.ok(mio, "el despacho entregado sin acta tiene que salir");
  assert.ok(mio.dias_sin_acta > 0);

  // Y sale de la lista al registrarla.
  await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "BODEGA_CLIENTE", received_units: 680 });
  const r2 = await call("GET", "/receptions/sin-acta", PATIO);
  assert.ok(!r2.body.despachos.some(x => x.id === d));
});

test("la ruta literal /sin-acta no la tapa una de parámetro", async () => {
  // Es la lección de GOS-63: declarar una literal después de una comodín la
  // deja inalcanzable aunque esté probada. Acá se comprueba por conducta.
  const r = await call("GET", "/receptions/sin-acta", PATIO);
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.despachos),
    "si una comodín la tapara, esto no sería una lista de despachos");

  const lugares = await call("GET", "/receptions/lugares", PATIO);
  assert.deepEqual(lugares.body.lugares, rec.LUGARES);
  assert.equal(lugares.body.responsable.TRANSPORTE, "TRANSPORTADORA");
});

test("un despacho sin acta responde 200 con encontrado:false, no 404", async () => {
  const d = despachoContado({ unidades: 680 });
  const r = await call("GET", `/receptions/despacho/${d}`, PATIO);
  assert.equal(r.status, 200);
  assert.equal(r.body.encontrado, false);
  assert.equal(r.body.acta, null);
});

// ─── La frontera entre empresas ─────────────────────────────────────────────

test("no se registra el acta de un despacho de otra empresa del grupo", async () => {
  // Es la frontera que GOS-56 cerró en SST. Acá sería peor: un acta colgada del
  // despacho de otra empresa le crearía una novedad a nombre de su
  // transportadora, con un conteo que su gente nunca hizo.
  const otra = db.prepare(`INSERT INTO organizations
    (code, name, legal_name, kind, base_currency)
    VALUES ('ACTX','Otra','Otra SAS','CLIENTE','COP')`).run().lastInsertRowid;
  const ajeno = usuario("acta_ajeno", "SUPER_ADMIN", { org: otra });
  const dAjeno = despachoContado({ unidades: 500, creadoPor: ajeno.id });

  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: dAjeno, place: "BODEGA_CLIENTE", received_units: 495 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "DESPACHO_NO_DISPONIBLE");
  // Y no se distingue «no existe» de «es de otra empresa».
  assert.match(r.body.detail, /no existe o no es de su organización/);

  // Y no quedó novedad colgando del despacho ajeno.
  const n = db.prepare(
    "SELECT COUNT(*) n FROM ct_delivery_issues WHERE dispatch_id = ?").get(dAjeno).n;
  assert.equal(n, 0);
});

// ─── El cálculo, sin HTTP ───────────────────────────────────────────────────

test("la resta de pesos no arrastra decimales de punto flotante", () => {
  // `planned_kg` y lo recibido son columnas REAL. 30000.1 - 29999.9 en punto
  // flotante no da 0.2 exacto, y esa diferencia es la que se reclama.
  const d = { cargo_measure: "PESO", planned_kg: 30000.1, planned_units: null };
  const r = rec.diferencia(d, null, 29999.9);
  assert.equal(r.diferencia_kg, 0.2,
    `dio ${r.diferencia_kg}: la resta cruda da 0.20000000291038305`);
});

test("sin una de las dos cifras, la diferencia es null y no cero", () => {
  // Cero significa «llegó completo». Null significa «no se sabe». Confundirlos
  // haría que un despacho sin conteo pareciera entregado completo.
  const d = { cargo_measure: "UNIDADES", planned_units: 680, planned_kg: 34000 };
  const r = rec.diferencia(d, null, null);
  assert.equal(r.diferencia_unidades, null);
  assert.equal(r.diferencia_kg, null);
  assert.equal(r.hay_diferencia, false);
  assert.equal(r.falta, false, "sin cifras no se afirma que falte nada");
});

test("a granel, con tolerancia aportada, el exceso se evalúa", async () => {
  // La contraparte de la prueba de arriba: cuando el porcentaje SÍ llega, el
  // evaluador lo aplica. Es lo que demuestra que el camino funciona y que lo
  // que falta es de dónde sacar el número, no el cálculo.
  //
  // 30 000 kg con 1% de tolerancia son 300 kg. Un faltante de 150 está DENTRO.
  const d = despachoGranel({ kg: 30000 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "TRANSPORTE", received_kg: 29850,
    tolerance_pct: 1,
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const n = db.prepare(
    "SELECT * FROM ct_delivery_issues WHERE id = ?").get(r.body.issue_id);
  assert.equal(n.tolerance_kg, 300);
  assert.equal(n.excess_kg, 0, "150 kg de faltante con 300 de tolerancia: no excede");
});

test("una carga CONTADA ignora la tolerancia aportada, y lo dice", async () => {
  // La regla del dueño: «hay despachos que son 680 sacos y deben llegar 680».
  // Si alguien manda una tolerancia en una carga contada, no se aplica —sería
  // regalarle sacos a la transportadora— y el sistema avisa de que la mandó.
  const d = despachoContado({ unidades: 680 });
  const r = await call("POST", "/receptions", PATIO, {
    dispatch_id: d, place: "TRANSPORTE", received_units: 674,
    tolerance_pct: 1,
    receiver_name: "Jairo Peña", receiver_document: "80123456" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const n = db.prepare(
    "SELECT * FROM ct_delivery_issues WHERE id = ?").get(r.body.issue_id);
  assert.equal(n.tolerance_units, 0, "tolerancia CERO en carga contada");
  assert.equal(n.excess_units, 6, "los seis sacos faltan completos");
  assert.match(r.body.aviso, /tolerancia del 1% y NO se aplicó|no se aplicó/,
    "si alguien manda una tolerancia donde no aplica, hay que decírselo");
});
