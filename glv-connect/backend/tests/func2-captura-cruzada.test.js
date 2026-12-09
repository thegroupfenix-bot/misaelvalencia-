"use strict";
// Segunda pasada — CASILLA EQUIVOCADA.
//
// El error que más veces se comete no es escribir una barbaridad: es escribir
// el dato bueno en la casilla de al lado. El bruto en la tara, la salida
// antes de la entrada, los kilos donde se esperan toneladas.
//
// Lo que distingue este archivo del barrido de casos límite de la primera
// pasada es que aquí TODOS los valores son plausibles. No hay un "abc" ni un
// objeto donde va un número: hay cifras y fechas perfectamente legibles,
// puestas en el sitio equivocado. Un validador de tipos no las ve, y por eso
// el sistema las acepta o no según si alguien pensó en la relación ENTRE dos
// campos, no en cada campo por separado.
//
// La regla con la que se juzga cada caso:
//
//   BLOQUEAR  — cuando ninguna lectura del dato es legítima: un neto
//               negativo, una cuarentena que termina antes de empezar.
//   AVISAR    — cuando la cifra podría ser verdad pero es rarísima: una
//               cantidad tres órdenes de magnitud fuera de lo normal.
//
// Un sistema que bloquea lo segundo es inusable en el turno de la noche. Uno
// que no bloquea lo primero guarda basura con cara de dato bueno.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func2-captura";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const { sembrarResolucion } = require("./helpers/resolucion");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("c2x_admin", "SUPER_ADMIN");
const JEFE  = H.seed("c2x_jefe",  "JEFE_OPERACION_TIERRA");

// ─── Utilidades de siembra ───────────────────────────────────────────────────

function vehiculo(placa = "CRZ123") {
  const v = db.prepare("SELECT id FROM port_vehicles WHERE plate = ?").get(placa);
  if (v) return v.id;
  return db.prepare("INSERT INTO port_vehicles (plate) VALUES (?)").run(placa).lastInsertRowid;
}

async function despacho(over = {}) {
  const r = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
    carrier_name: "Transportes Cruzados", vehicle_plate: "CRZ123",
    origin: "Barranquilla", destination: "Bogotá", planned_kg: 34000, ...over }});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id;
}

function resolucion(prefijo = "CRZ") {
  const ex = db.prepare("SELECT id FROM fe_resolutions WHERE prefix = ?").get(prefijo);
  if (ex) return ex.id;
  // GOS-133 · La resolución nace CON empresa titular, como en producción: la
  // DIAN la expide a un NIT. La siembra vive en un solo sitio desde GOS-133,
  // porque nueve archivos la insertaban sin titular y todos se equivocaban
  // igual.
  return sembrarResolucion(db, { prefijo, desde: 1, hasta: 100000 });
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. BRUTO Y TARA INTERCAMBIADOS
// ─────────────────────────────────────────────────────────────────────────────
//
// El caso más viejo de la báscula: el pesador llega con el camión cargado,
// teclea 34 000 donde dice "tara" y 14 000 donde dice "bruto". Si el sistema
// resta, el neto es −20 000 kg. Un neto negativo no admite interpretación:
// bloquear.

describe("el bruto y la tara en la casilla contraria", () => {
  test("la torre de control rechaza un bruto por debajo de la tara", async () => {
    const id = await despacho();
    const r = await call("POST", `/control-tower/dispatches/${id}/weights`,
      { token: JEFE.token, body: { tareKg: 34000, grossKg: 14000 } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "GROSS_BELOW_TARE");
  });

  test("y no deja el pesaje a medias: el despacho sigue sin pesos", async () => {
    // Importa tanto como el rechazo. Un rechazo que ya escribió la tara deja
    // el registro en un estado que nadie pidió, y el siguiente pesaje parte
    // de un dato inventado.
    const id = await despacho();
    await call("POST", `/control-tower/dispatches/${id}/weights`,
      { token: JEFE.token, body: { tareKg: 34000, grossKg: 14000 } });
    const d = db.prepare("SELECT tare_kg, gross_kg, net_kg FROM ct_dispatches WHERE id = ?").get(id);
    assert.equal(d.tare_kg, null);
    assert.equal(d.gross_kg, null);
    assert.equal(d.net_kg, null);
  });

  test("el tiquete de báscula del puerto tampoco cierra con un neto negativo", async () => {
    const visita = await call("POST", "/port-ops/visits", { token: JEFE.token,
      body: { vehicle_id: vehiculo(), driver_name: "Pedro" } });
    assert.equal(visita.status, 200, JSON.stringify(visita.body));
    const t = await call("POST", "/port-ops/tickets", { token: JEFE.token, body: {
      visit_id: visita.body.id, operation_kind: "CARGUE",
      weigh_type: "BRUTO", weight_kg: 14000 } });
    assert.equal(t.status, 200, JSON.stringify(t.body));

    // Primero pesó BRUTO 14 000 (venía vacío y se equivocó de botón) y ahora
    // cierra con 32 000: el segundo peso es la tara y sale mayor que el bruto.
    const cierre = await call("POST", `/port-ops/tickets/${t.body.id}/close`,
      { token: JEFE.token, body: { weight_kg: 32000 } });
    assert.equal(cierre.status, 400, JSON.stringify(cierre.body));
    assert.equal(cierre.body.error, "INVALID_NET");
  });

  test("el tiquete queda ABIERTO tras el rechazo, para volver a pesar", async () => {
    const visita = await call("POST", "/port-ops/visits", { token: JEFE.token,
      body: { vehicle_id: vehiculo("CRZ777"), driver_name: "Luis" } });
    const t = await call("POST", "/port-ops/tickets", { token: JEFE.token, body: {
      visit_id: visita.body.id, weigh_type: "BRUTO", weight_kg: 14000 } });
    await call("POST", `/port-ops/tickets/${t.body.id}/close`,
      { token: JEFE.token, body: { weight_kg: 32000 } });
    const fila = db.prepare("SELECT status, second_weight_kg, net_kg FROM weight_tickets WHERE id = ?")
                   .get(t.body.id);
    assert.equal(fila.status, "ABIERTO");
    assert.equal(fila.second_weight_kg, null);
    assert.equal(fila.net_kg, null);
  });

  test("con el orden correcto el neto es el mismo en los dos sentidos de pesaje", () => {
    // La garantía que vale fijar: el sistema no exige que se pese en un orden
    // concreto, y por eso mismo no puede confundirse con el orden.
    const po = require("../services/portOperations");
    const a = po.computeNet({ first_weigh_type: "TARA",  first_weight_kg: 14000, second_weight_kg: 34000 });
    const b = po.computeNet({ first_weigh_type: "BRUTO", first_weight_kg: 34000, second_weight_kg: 14000 });
    assert.equal(a, 20000);
    assert.equal(b, 20000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. EL PESO NETO MAYOR QUE EL BRUTO EN LA FACTURA COMERCIAL
// ─────────────────────────────────────────────────────────────────────────────

describe("neto y bruto cruzados en el documento comercial", () => {
  function entidadYCliente() {
    // GOS-109 · La sede se busca —y si hace falta se crea— DE LA EMPRESA del
    // autor. Desde que `legal_entities` tiene alcance, un `LIMIT 1` podía
    // devolver la sede de otra empresa del grupo y la emisión responder 400
    // «entidad legal no encontrada», que no es el defecto que esta prueba
    // vigila. Lo marcó la detectora de arneses irreales.
    const EMPRESA = db.prepare("SELECT organization_id FROM users WHERE id = ?")
      .get(ADMIN.id).organization_id;
    const e = db.prepare("SELECT id FROM legal_entities WHERE organization_id = ? LIMIT 1")
      .get(EMPRESA)
      ?? { id: db.prepare(`INSERT INTO legal_entities (legal_name, country_code, created_by, organization_id)
             VALUES ('GLV Global SAS','CO',?,?)`).run(ADMIN.id, EMPRESA).lastInsertRowid };
    const c = db.prepare("SELECT id FROM clients WHERE active = 1 LIMIT 1").get()
      ?? { id: db.prepare(`INSERT INTO clients (type, name, created_by) VALUES ('buyer','Cruzado SA',?)`)
             .run(ADMIN.id).lastInsertRowid };
    return { entidad: e.id, cliente: c.id };
  }

  // DEFECTO 32 — CERRADO el 2026-12-07.
  //
  // Los dos pesos se guardaban tal como llegaban, sin compararse: 25.000 kg de
  // bruto con 25.400 de neto declara 400 kg de carga que pesan menos que el
  // envase que los contiene.
  //
  // No es un detalle de pantalla. Los dos números van a la factura comercial y
  // al manifiesto, y la aduana de destino compara bruto y neto como primera
  // verificación: un neto mayor que el bruto es motivo de devolución del
  // embarque.
  //
  // Es física, no una regla de negocio: el bruto incluye al neto por
  // definición, así que no hubo nada que preguntar.
  test("DEFECTO 32 cerrado: un neto mayor que el bruto se rechaza", async () => {
    const { entidad, cliente } = entidadYCliente();
    const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
      document_type: "PROFORMA", legal_entity_id: entidad, client_id: cliente,
      currency_code: "USD", issue_date: "2026-03-01",
      lines: [{ description: "Urea granular", quantity: "25", unit: "TM",
                unit_price_minor: 42000, line_total_minor: 1050000,
                gross_weight_kg: 25000, net_weight_kg: 25400 }] }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, /neto/i);
    // El mensaje trae los dos números y dice la consecuencia: sin eso, quien
    // lo reciba corrige al azar uno de los dos.
    assert.match(r.body.error, /25400/);
    assert.match(r.body.error, /25000/);
  });

  test("DEFECTO 32 cerrado: bruto igual a neto SÍ se acepta", async () => {
    // Carga a granel sin envase: la tara es cero y los dos pesos coinciden.
    // Si el arreglo hubiera usado "mayor o igual", habría bloqueado el granel,
    // que es justamente lo que esta empresa mueve.
    const { entidad, cliente } = entidadYCliente();
    const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
      document_type: "PROFORMA", legal_entity_id: entidad, client_id: cliente,
      currency_code: "USD", issue_date: "2026-03-01",
      lines: [{ description: "Urea a granel", quantity: "25", unit: "TM",
                unit_price_minor: 42000, line_total_minor: 1050000,
                gross_weight_kg: 25000, net_weight_kg: 25000 }] }});
    assert.equal(r.status, 201, JSON.stringify(r.body));
  });

  test("DEFECTO 32 cerrado: un peso que no es número se rechaza", async () => {
    const { entidad, cliente } = entidadYCliente();
    const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
      document_type: "PROFORMA", legal_entity_id: entidad, client_id: cliente,
      currency_code: "USD", issue_date: "2026-03-01",
      lines: [{ description: "Urea", quantity: "25", unit: "TM",
                unit_price_minor: 42000, line_total_minor: 1050000,
                gross_weight_kg: "veinticinco mil", net_weight_kg: 24000 }] }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
  });

  test("el neto no debería poder superar al bruto",
    async () => {
      const { entidad, cliente } = entidadYCliente();
      const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
        document_type: "PROFORMA", legal_entity_id: entidad, client_id: cliente,
        currency_code: "USD", issue_date: "2026-03-01",
        lines: [{ description: "Urea granular", quantity: "25", unit: "TM",
                  unit_price_minor: 42000, line_total_minor: 1050000,
                  gross_weight_kg: 25000, net_weight_kg: 25400 }] }});
      assert.equal(r.status, 400);
    });

  // DEFECTO 33, REPARADO. Esta prueba afirmaba la conducta rota —que el
  // documento se emitía con el centavo— y ahora fija la reparación.
  //
  // El total lo calcula el servidor con el motor de dinero. Una discrepancia
  // se RECHAZA en lugar de sobrescribirse en silencio: es un defecto del
  // cliente o un intento de manipulación, y las dos merecen enterarse.
  test("un total de línea que no es precio por cantidad se rechaza",
    async () => {
      const { entidad, cliente } = entidadYCliente();
      const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
        document_type: "PROFORMA", legal_entity_id: entidad, client_id: cliente,
        currency_code: "USD", issue_date: "2026-03-02",
        lines: [{ description: "Urea granular", quantity: "25", unit: "TM",
                  unit_price_minor: 42000, line_total_minor: 1 }] }});

      assert.equal(r.status, 400, JSON.stringify(r.body));
      // El mensaje dice las dos cifras, para que quien captura vea qué
      // corregir en lugar de un "datos inválidos".
      assert.match(r.body.error, /1050000/);
      assert.match(r.body.error, /lo calcula el servidor/);
    });

  test("el total correcto sí se acepta y queda guardado", async () => {
      const { entidad, cliente } = entidadYCliente();
      const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
        document_type: "PROFORMA", legal_entity_id: entidad, client_id: cliente,
        currency_code: "USD", issue_date: "2026-03-02",
        lines: [{ description: "Urea granular", quantity: "25", unit: "TM",
                  unit_price_minor: 42000, line_total_minor: 1050000 }] }});
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.total_minor, 1050000);
    });

  test("sin total, el servidor lo calcula igual", async () => {
      // Lo deseable: que el cliente ni lo mande. El servidor es la única
      // fuente del importe.
      const { entidad, cliente } = entidadYCliente();
      const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
        document_type: "PROFORMA", legal_entity_id: entidad, client_id: cliente,
        currency_code: "USD", issue_date: "2026-03-02",
        lines: [{ description: "Urea granular", quantity: "25", unit: "TM",
                  unit_price_minor: 42000 }] }});
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.total_minor, 1050000);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. FECHAS EN LA CASILLA CONTRARIA
// ─────────────────────────────────────────────────────────────────────────────

describe("fechas invertidas entre dos casillas", () => {
  test("la resolución de la DIAN no se registra si vence antes de empezar", async () => {
    const r = await call("POST", "/einvoicing/resolutions", { token: ADMIN.token, body: {
      resolution_no: "INV-1", prefix: "INV1", number_from: 1, number_to: 1000,
      valid_from: "2027-12-31", valid_until: "2027-01-01" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "VIGENCIA_INVERTIDA");
  });

  test("ni con el rango de numeración al revés", async () => {
    const r = await call("POST", "/einvoicing/resolutions", { token: ADMIN.token, body: {
      resolution_no: "INV-2", prefix: "INV2", number_from: 5000, number_to: 1,
      valid_from: "2026-01-01", valid_until: "2027-01-01" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "RANGO_INVERTIDO");
  });

  test("la auditoría interna no se planifica para terminar antes de empezar", async () => {
    const r = await call("POST", "/management/audits", { token: ADMIN.token, body: {
      scope: "Proceso de exportación", planned_from: "2026-06-30", planned_to: "2026-06-01" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "FECHAS_INVERTIDAS");
  });

  test("REPARADO: la cuarentena del lote tampoco termina antes de empezar", async () => {
    // La comprobación existía en el alta de auditoría y faltaba aquí: dos
    // altas del mismo archivo con criterios distintos sobre el mismo error.
    const r = await call("POST", "/livestock/lots", { token: ADMIN.token, body: {
      species_code: "BOV_NOVILLO", head_count: 120, avg_weight_kg: 410,
      quarantine_start: "2026-05-20", quarantine_end: "2026-05-01" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "FECHAS_INVERTIDAS");
  });

  test("una cuarentena en el orden correcto sí se registra", async () => {
    const r = await call("POST", "/livestock/lots", { token: ADMIN.token, body: {
      species_code: "BOV_NOVILLO", head_count: 120, avg_weight_kg: 410,
      quarantine_start: "2026-05-01", quarantine_end: "2026-05-20" }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  // DEFECTO 34, REPARADO SIN DECIDIR LA REGLA DE NEGOCIO.
  //
  // Quien captura la novedad tiene dos fechas delante —cuándo se entregó y
  // cuándo se detectó el faltante— y las intercambia. El plazo de protesta del
  // artículo 1028 se cuenta desde la entrega, así que con las fechas al revés
  // la comparación se cumple de sobra y el reclamo salía SIEMPRE en plazo y
  // reclamable.
  //
  // Un reclamo presentado fuera de plazo con un papel que dice que estaba en
  // plazo es peor que no presentarlo: se pierde el derecho Y el tiempo de quien
  // lo tramitó creyendo lo que decía el sistema.
  //
  // La auditoría recomendaba bloquear para los tipos de novedad que solo se
  // detectan en la entrega y avisar en el resto, y decía que «quién va en cada
  // grupo es decisión de la operación». Esa lista no la invento. Lo que sí se
  // arregla es dejar de MENTIR: con las fechas incoherentes, `within_deadline`
  // queda en `null` —no sé— en lugar de `true`.
  test("REPARADO: con las fechas al revés no dice que esté en plazo", async () => {
    const ev = await call("POST", "/control-tower/issues/evaluate", { token: ADMIN.token,
      body: { deliveredAt: "2026-06-01", detectedAt: "2020-01-01",
              quantityKg: 500, tolerancePct: 0.5, plannedKg: 34000 } });

    assert.equal(ev.body.within_deadline, null,
      "ni true ni false: con estas fechas no se puede evaluar");
    assert.equal(ev.body.claimable, false,
      "y no sale reclamable, que era lo que costaba el derecho");
    assert.equal(ev.body.fechas_incoherentes, true);
    assert.match(ev.body.warning, /ANTES de la entrega/);
    assert.match(ev.body.warning, /se intercambiaron/,
      "el aviso dice qué revisar, no solo que algo está mal");
  });

  test("REPARADO: y el aviso contempla el caso legítimo", async () => {
    // Un robo en tránsito SÍ se detecta antes de entregar. Por eso no se
    // bloquea: el aviso dice que si de verdad se detectó antes, la fecha de
    // entrega es la que hay que corregir.
    const ev = await call("POST", "/control-tower/issues/evaluate", { token: ADMIN.token,
      body: { deliveredAt: "2026-06-01", detectedAt: "2026-05-20" } });
    assert.match(ev.body.warning, /robo en tránsito/);
  });

  test("una novedad con las fechas en orden se evalúa normalmente", async () => {
    // La mitad que importa: la guarda nueva no puede haber roto el caso normal.
    const ev = await call("POST", "/control-tower/issues/evaluate", { token: ADMIN.token,
      body: { deliveredAt: "2026-06-01", detectedAt: "2026-06-02",
              quantityKg: 500, tolerancePct: 0.5, plannedKg: 34000 } });
    assert.equal(ev.body.within_deadline, true);
    assert.equal(ev.body.fechas_incoherentes, undefined);
    assert.equal(ev.body.warning, null);
  });

  test("y una detectada tarde sigue saliendo fuera de plazo", async () => {
    const ev = await call("POST", "/control-tower/issues/evaluate", { token: ADMIN.token,
      body: { deliveredAt: "2026-06-01", detectedAt: "2026-07-15" } });
    assert.equal(ev.body.within_deadline, false);
    assert.match(ev.body.warning, /se pierde/);
  });

  // DEFECTO 35, REPARADO CON AVISO Y NO CON BLOQUEO.
  //
  // Un hallazgo con fecha de cierre pasada nace ABIERTO y ya incumplido, y
  // contamina todo indicador del plan de acción desde el primer día: un
  // compromiso que nació vencido no lo incumplió nadie.
  //
  // No se bloquea porque cargar un hallazgo viejo —una auditoría del año pasado
  // que se está digitalizando— con su fecha real es legítimo, y bloquearlo
  // obligaría a inventar una fecha falsa, que es peor que el defecto.
  test("REPARADO: un hallazgo con fecha de cierre vencida entra, pero avisa", async () => {
    const r = await call("POST", "/management/findings", { token: ADMIN.token, body: {
      description: "Falta el registro de calibración de la báscula 3",
      finding_type: "NC_MENOR" /* GOS-50: NO_CONFORMIDAD no está en FINDING_TYPES; es la escala de ISO 19011 */, due_date: "2019-01-01" }});

    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.aviso, "tiene que avisar");
    assert.match(r.body.aviso, /ya vencida/);
    assert.match(r.body.aviso, /hallazgo viejo/,
      "y contemplar el caso legítimo, o se lee como un error del sistema");

    const f = db.prepare("SELECT due_date, status FROM mg_findings WHERE id = ?").get(r.body.id);
    assert.equal(f.due_date, "2019-01-01", "la fecha real se conserva");
    assert.equal(f.status, "ABIERTO");
  });

  test("un hallazgo con plazo futuro no avisa de nada", async () => {
    const r = await call("POST", "/management/findings", { token: ADMIN.token, body: {
      description: "Calibrar la báscula 4", finding_type: "OBSERVACION",
      due_date: "2027-06-30" }});
    assert.equal(r.status, 200);
    assert.equal(r.body.aviso, undefined);
  });

  // DEFECTO 36, REPARADO: AVISA CERCA Y BLOQUEA LEJOS.
  //
  // `issueDate: "2031-01-01"` se guardaba sin una palabra. La DIAN la rechaza,
  // pero para entonces el consecutivo ya se consumió, y un consecutivo gastado
  // solo se devuelve con una nota crédito.
  //
  // GOS-93 · El margen YA NO ES UN DÍA, es cero, y lo decidió el dueño: «el
  // mismo día en que ocurre la venta o la prestación» (respuesta 17). Lo que
  // sigue valiendo de esta prueba es lo que cuesta el error, que es lo que el
  // mensaje tiene que decir.
  test("REPARADO: una factura con fecha de dentro de años se rechaza", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Futuro SAS", currency: "COP",
      issueDate: "2031-01-01",
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});

    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "ISSUE_DATE_TOO_FAR_AHEAD");
    assert.ok(r.body.dias > 1000);
    assert.match(r.body.detail, /consecutivo ya se gastó/,
      "el mensaje tiene que decir qué cuesta, o parece una traba de formato");

    assert.equal(db.prepare(`SELECT COUNT(*) n FROM fe_documents
      WHERE client_name = 'Futuro SAS'`).get().n, 0, "y no se creó el documento");
  });

  // GOS-93 · ESTA PRUEBA SE DIO VUELTA, Y DIGO POR QUÉ.
  //
  // Hasta ayer afirmaba lo contrario: que la factura de MAÑANA entraba con un
  // aviso. No era un descuido, era mi lectura de la auditoría —«hay
  // facturación con fecha del último día del mes emitida el día anterior»— y
  // sobre esa frase puse el margen en un día.
  //
  // Esa frase describía lo que la operación HACÍA. La respuesta 17 dice lo que
  // debe hacer: «generación y transmisión inmediata, el mismo día en que
  // ocurre la venta o la prestación». Así que el único argumento del uno se
  // cayó, y con él la prueba que lo defendía.
  //
  // El caso del cierre de mes no se queda sin lugar: lo que ahí se quería
  // registrar era un PLAZO, y el plazo va en la fecha de vencimiento.
  const manana = () => {
    // «Mañana» se cuenta desde el día de la OPERACIÓN y no desde el reloj del
    // servidor, que es UTC. De 19:00 a medianoche de Bogotá el servidor ya cree
    // que es mañana, así que esto pediría DOS días de adelanto. Es el mismo
    // defecto que estas pruebas vigilan, dentro de las pruebas (GOS-45).
    const fl = require("../utils/fechaLocal");
    return fl.diaLocalDe(
      new Date(Date.parse(`${fl.hoy()}T12:00:00Z`) + 86400000).toISOString());
  };

  test("GOS-93: la factura de mañana ya NO entra, ni con aviso", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Cierre de Mes SAS", currency: "COP",
      issueDate: manana(),
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});

    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "ISSUE_DATE_TOO_FAR_AHEAD");
    assert.equal(r.body.dias, 1);
    assert.equal(r.body.max_dias, 0);
    // Y el mensaje tiene que decir a dónde va el plazo. Un bloqueo que no dice
    // cuál es el campo correcto se resuelve poniendo cualquier fecha hasta que
    // el sistema deje de quejarse.
    assert.match(r.body.detail, /vencimiento/,
      "si se cierra la fecha de emisión hay que decir dónde va el plazo");
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM fe_documents
      WHERE client_name = 'Cierre de Mes SAS'`).get().n, 0);
  });

  test("GOS-93: la palanca sigue siendo una palanca, y el aviso sigue vivo", async () => {
    // El margen bajó a cero, y un cero convertiría en INALCANZABLE el camino
    // de «avisar sin bloquear». Código muerto que nadie puede comprobar es el
    // defecto que más veces hemos pagado en este repositorio, así que el
    // máximo se lee en cada llamada y esta prueba lo demuestra subiéndolo.
    const antes = process.env.FE_DIAS_FUTURO_MAX;
    process.env.FE_DIAS_FUTURO_MAX = "1";
    try {
      const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
        resolutionId: resolucion(), clientName: "Palanca SAS", currency: "COP",
        issueDate: manana(),
        lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(r.body.aviso, "con la palanca arriba entra, pero no en silencio");
      assert.match(r.body.aviso, /[Nn]o se puede transmitir antes/);
    } finally {
      if (antes === undefined) delete process.env.FE_DIAS_FUTURO_MAX;
      else process.env.FE_DIAS_FUTURO_MAX = antes;
    }
  });

  test("GOS-93: el plazo acordado SÍ puede ser futuro, y va en el vencimiento", async () => {
    // Es la otra mitad de la respuesta 17: «fecha de vencimiento sí puede ser
    // futura según lo acordado». Sin esta columna, cerrar la fecha de emisión
    // habría dejado el plazo sin ningún lugar donde escribirse, y habría
    // acabado metido en la fecha de emisión: el error que el bloqueo impide.
    const fl = require("../utils/fechaLocal");
    const en30 = fl.diaLocalDe(
      new Date(Date.parse(`${fl.hoy()}T12:00:00Z`) + 30 * 86400000).toISOString());
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Plazo SAS", currency: "COP",
      issueDate: fl.hoy(), dueDate: en30,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});

    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.aviso, undefined, "un plazo normal no es una anomalía");
    const d = db.prepare(`SELECT issue_date, due_date FROM fe_documents
      WHERE client_name = 'Plazo SAS'`).get();
    assert.equal(d.due_date, en30, "el plazo tiene que QUEDAR guardado, no solo pasar");
    assert.equal(d.issue_date, fl.hoy());
  });

  test("GOS-93: un vencimiento anterior a la emisión no es un plazo", async () => {
    const fl = require("../utils/fechaLocal");
    const ayer = fl.diaLocalDe(
      new Date(Date.parse(`${fl.hoy()}T12:00:00Z`) - 86400000).toISOString());
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Nace Vencida SAS", currency: "COP",
      issueDate: fl.hoy(), dueDate: ayer,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "DUE_DATE_BEFORE_ISSUE");
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM fe_documents
      WHERE client_name = 'Nace Vencida SAS'`).get().n, 0);
  });

  test("GOS-93: un vencimiento pegado de una hoja de cálculo se rechaza", async () => {
    // Por lo mismo que la fecha de emisión: "15/03/2026" entra como texto y
    // después el documento no aparece en ningún rango de fechas.
    const fl = require("../utils/fechaLocal");
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Pegado Venc SAS", currency: "COP",
      issueDate: fl.hoy(), dueDate: "15/03/2027",
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "DUE_DATE_INVALID");
  });

  test("una factura de hoy no avisa de nada", async () => {
    const hoy = require("../utils/fechaLocal").hoy();
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Hoy SAS", currency: "COP",
      issueDate: hoy,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.aviso, undefined, "el aviso es para la fecha futura, no para toda factura");
  });

  test("REPARADO: una fecha de emisión en formato de hoja de cálculo se rechaza", async () => {
    // "15/03/2026" pegado desde Excel entraba tal cual en una columna que
    // todo el sistema compara como texto ISO.
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Pegado SAS", currency: "COP",
      issueDate: "15/03/2026",
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000 }] }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "ISSUE_DATE_INVALID");
  });

  test("REPARADO: y la fecha ISO de siempre sigue pasando", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "ISO SAS", currency: "COP",
      issueDate: "2026-03-15",
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000 }] }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. LA UNIDAD EQUIVOCADA: KILOS DONDE SE ESPERAN TONELADAS
// ─────────────────────────────────────────────────────────────────────────────
//
// Esto es lo contrario de un dato inválido: 15 000 es un número perfecto. El
// problema es que el campo se llama `quantity_t` y 15 000 toneladas de urea
// no caben en el buque que la trae. Tres órdenes de magnitud.
//
// Aquí la respuesta correcta es AVISAR, no bloquear: hay operaciones de
// 15 000 toneladas, son las de un granelero completo. Lo que no debería es
// pasar en silencio junto a otra de 15.

describe("la cantidad en la unidad equivocada", () => {
  // DEFECTO 37 — CERRADO el 2026-12-07, con decisión del dueño.
  //
  // Era el único de su grupo que no se podía cerrar sin él, porque «fuera de lo
  // normal» depende del negocio: 15.000 toneladas es un granelero completo.
  // Aprobó avisar cuando una cantidad sea diez veces la habitual de los últimos
  // seis meses de ese producto.
  //
  // Tres cosas se hicieron distinto de su enunciado, y están probadas una por
  // una en tests/magnitud.test.js: mediana en lugar de promedio —el promedio se
  // lo lleva el mismo valor atípico que se busca—, aviso en las DOS direcciones
  // —diez veces menor es el mismo error con el cero del otro lado— y silencio
  // explícito cuando no hay historia suficiente.
  // Productos agro REALES de la siembra. Antes usaba id inventados —4242,
  // 4343— y violaban la clave externa con un 500: el aviso de magnitud exige
  // historia del MISMO producto, así que hacen falta productos distintos para
  // que las historias no se mezclen entre pruebas.
  const [PROD_A, PROD_B, PROD_C] = db.prepare(
    "SELECT id FROM agro_products ORDER BY id LIMIT 3").all().map(r => r.id);

  test("DEFECTO 37 cerrado: hay canal de avisos en la respuesta", async () => {
    // Lo que la prueba original afirmaba era la ausencia del canal:
    // `assert.ok(!("warnings" in r.body))`. Ahora existe.
    const r = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
      quantity_t: 15, fobUsdT: 420, freightUsdT: 55, incoterm: "FOB",
      trm: 4200, tariffPct: 5, vatPct: 19 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Array.isArray(r.body.warnings), "debe haber canal de avisos");
    assert.ok(r.body.magnitud, "y el detalle de la comparación, para poder explicarlo");
  });

  test("DEFECTO 37 cerrado: sin historia suficiente no inventa una alarma",
    async () => {
      // Con pocos costeos de un producto, cualquier estadística es ruido. Se
      // responde que no hay con qué comparar, que es distinto de decir que
      // está bien.
      const r = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
        quantity_t: 15000, fobUsdT: 420, freightUsdT: 55, incoterm: "FOB",
        trm: 4200, tariffPct: 5, vatPct: 19 }});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.warnings, [],
        "sin historia no se avisa: una alarma en el cuarto registro de un " +
        "producto nuevo enseña a ignorar las alarmas");
      assert.equal(r.body.magnitud.sin_historia, true);
    });

  test("DEFECTO 37 cerrado: con historia, una cantidad mil veces mayor avisa",
    async () => {
      // Seis costeos de ~22 toneladas y después uno de 22.000: el caso real
      // del dedo en la unidad.
      for (const q of [20, 25, 22, 24, 21, 23]) {
        await call("POST", "/agro/costings", { token: ADMIN.token, body: {
          product_id: PROD_A, quantity_t: q, fobUsdT: 420, freightUsdT: 55,
          incoterm: "FOB", trm: 4200, tariffPct: 5, vatPct: 19 }});
      }
      const r = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
        product_id: PROD_A, quantity_t: 22000, fobUsdT: 420, freightUsdT: 55,
        incoterm: "FOB", trm: 4200, tariffPct: 5, vatPct: 19 }});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.warnings.length, 1, JSON.stringify(r.body.magnitud));
      assert.equal(r.body.warnings[0].tipo, "CANTIDAD_MUY_ALTA");
    });

  test("DEFECTO 37 cerrado: el aviso NO bloquea, el costeo se guarda", async () => {
    // El dueño pidió avisar. Bloquear detendría la operación por un dato que
    // puede ser correcto: un granelero completo existe.
    for (const q of [20, 25, 22, 24, 21, 23]) {
      await call("POST", "/agro/costings", { token: ADMIN.token, body: {
        product_id: PROD_B, quantity_t: q, fobUsdT: 420, freightUsdT: 55,
        incoterm: "FOB", trm: 4200, tariffPct: 5, vatPct: 19 }});
    }
    const r = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
      product_id: PROD_B, quantity_t: 30000, fobUsdT: 420, freightUsdT: 55,
      incoterm: "FOB", trm: 4200, tariffPct: 5, vatPct: 19 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.id, "el costeo tiene que haberse guardado");
    assert.ok(r.body.warnings.length, "y con su aviso");
  });

  // DEFECTO 38 — CERRADO el 2026-12-07. `open` no miraba el campo, y una
  // cantidad negativa no tiene lectura legítima en ninguna unidad. De esa
  // operación cuelga toda la columna vertebral: etapas, documentos, costeo.
  test("DEFECTO 38 cerrado: una cantidad negativa no abre la operación", async () => {
    const r = await call("POST", "/operations-spine", { token: ADMIN.token, body: {
      operationKind: "IMPORTACION", clientName: "Negativa SAS",
      product: "Urea", quantity: -500, uom: "TM" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "QUANTITY_NOT_POSITIVE");
  });

  test("DEFECTO 38 cerrado: cero tampoco", async () => {
    // Una operación de cero toneladas no es una operación: es un borrador que
    // va a ocupar un consecutivo y a aparecer en los tableros como carga real.
    const r = await call("POST", "/operations-spine", { token: ADMIN.token, body: {
      operationKind: "IMPORTACION", clientName: "Cero SAS",
      product: "Urea", quantity: 0, uom: "TM" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
  });

  test("DEFECTO 38 cerrado: sin cantidad SÍ se puede abrir", async () => {
    // Una operación puede abrirse antes de saber el tonelaje definitivo, y eso
    // se conserva. Lo que no puede es venir y ser imposible. Si el arreglo
    // hubiera hecho obligatoria la cantidad, habría roto el flujo de apertura
    // temprana, que es como se trabaja de verdad.
    const r = await call("POST", "/operations-spine", { token: ADMIN.token, body: {
      operationKind: "IMPORTACION", clientName: "Sin Tonelaje SAS",
      product: "Urea", uom: "TM" }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  // Esta prueba estaba OMITIDA con el motivo «defecto 37 de la segunda pasada»,
  // esperando que el dueño fijara el umbral. Ya corre.
  //
  // El enunciado original decía «se guarda —puede ser un granelero completo—
  // pero con un aviso que obligue a mirarlo dos veces», y eso es exactamente lo
  // que hace. Lo que le faltaba era la historia: sin seis costeos previos del
  // mismo producto no hay con qué comparar, y por eso se siembran.
  test("una cantidad tres órdenes de magnitud fuera de lo normal se avisa",
    async () => {
      for (const q of [20, 25, 22, 24, 21, 23]) {
        await call("POST", "/agro/costings", { token: ADMIN.token, body: {
          product_id: PROD_C, quantity_t: q, fobUsdT: 420, freightUsdT: 55,
          incoterm: "FOB", trm: 4200, tariffPct: 5, vatPct: 19 }});
      }
      const r = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
        product_id: PROD_C, quantity_t: 15000, fobUsdT: 420, freightUsdT: 55,
        incoterm: "FOB", trm: 4200, tariffPct: 5, vatPct: 19 }});
      assert.equal(r.status, 200);
      assert.ok(Array.isArray(r.body.warnings) && r.body.warnings.length,
        `debería traer un aviso de magnitud: ${JSON.stringify(r.body.magnitud)}`);
    });

  test("lo que SÍ se defiende: el alta de lote exige cabezas enteras y positivas", async () => {
    for (const head of [0, -5, 1.5, "muchas"]) {
      const r = await call("POST", "/livestock/lots", { token: ADMIN.token,
        body: { species_code: "BOV_NOVILLO", head_count: head, avg_weight_kg: 400 } });
      assert.equal(r.status, 400, `head_count ${head} debería rechazarse`);
    }
  });

  // DEFECTO 39 — CERRADO el 2026-12-07.
  //
  // El alta calculaba el total cuando no venía, pero si venía lo creía sin
  // comparar. 120 cabezas de 410 kg son 49.200 kg; quien escribió 4.920 se
  // saltó un cero y el lote quedaba declarando una décima parte de su peso.
  //
  // Ese peso va al certificado zoosanitario, al manifiesto y al cálculo de la
  // bodega del buque: un lote que dice pesar la décima parte se carga mal.
  //
  // Se reconcilia, igual que el porcentaje del anticipo, y por la misma razón.
  // TAMPOCO se elige cuál manda: un lote se pesa en bruto en la balanza del
  // camión, o se estima por cabeza, según dónde se cargue.
  test("DEFECTO 39 cerrado: un total que contradice al promedio se rechaza", async () => {
    const r = await call("POST", "/livestock/lots", { token: ADMIN.token, body: {
      species_code: "BOV_NOVILLO", head_count: 120, avg_weight_kg: 410,
      total_weight_kg: 4920 }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "PESO_NO_CONCUERDA");
    assert.equal(r.body.total_calculado, 49200);
    assert.equal(r.body.total_declarado, 4920);
  });

  test("DEFECTO 39 cerrado: enviar solo uno de los dos sigue funcionando", async () => {
    const soloProm = await call("POST", "/livestock/lots", { token: ADMIN.token, body: {
      species_code: "BOV_NOVILLO", head_count: 120, avg_weight_kg: 410 }});
    assert.equal(soloProm.status, 200, JSON.stringify(soloProm.body));
    assert.equal(db.prepare("SELECT total_weight_kg FROM animal_lots WHERE id=?")
      .get(soloProm.body.id).total_weight_kg, 49200, "el total se deriva");

    const soloTotal = await call("POST", "/livestock/lots", { token: ADMIN.token, body: {
      species_code: "BOV_NOVILLO", head_count: 120, total_weight_kg: 49200 }});
    assert.equal(soloTotal.status, 200, JSON.stringify(soloTotal.body));
    assert.equal(db.prepare("SELECT avg_weight_kg FROM animal_lots WHERE id=?")
      .get(soloTotal.body.id).avg_weight_kg, 410, "el promedio se deriva");
  });

  test("DEFECTO 39 cerrado: el redondeo de la balanza no bloquea el alta", async () => {
    // El promedio por cabeza viene redondeado de la balanza, así que un total
    // pesado de verdad nunca cuadra al gramo con el promedio × cabezas. La
    // tolerancia es del uno por ciento: suficiente para ese redondeo, y no
    // para esconder un cero de diferencia, que es el error real.
    const r = await call("POST", "/livestock/lots", { token: ADMIN.token, body: {
      species_code: "BOV_NOVILLO", head_count: 120, avg_weight_kg: 410,
      total_weight_kg: 49500 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  test("sin total declarado, el alta lo deriva bien de cabezas por promedio", async () => {
    const r = await call("POST", "/livestock/lots", { token: ADMIN.token, body: {
      species_code: "BOV_NOVILLO", head_count: 120, avg_weight_kg: 410 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const l = db.prepare("SELECT total_weight_kg FROM animal_lots WHERE id = ?").get(r.body.id);
    assert.equal(l.total_weight_kg, 49200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. EL PORCENTAJE CON EL PUNTO CORRIDO
// ─────────────────────────────────────────────────────────────────────────────

describe("porcentajes fuera de escala", () => {
  // DEFECTO 40 — CERRADO el 2026-12-07.
  //
  // Quien quería 15 % escribe 150: es un dedo, no un caso raro. El despeje
  // del precio sobre el margen solo se aplicaba con `margen > 0 && margen <
  // 100`, y fuera de ese rango la función devolvía el COSTO como precio de
  // venta sin decir nada, guardando el 150 como si se hubiera aplicado. La
  // cotización salía sin un peso de utilidad y parecía correcta.
  //
  // La guarda del rango era correcta en lo que protege —la fórmula divide por
  // (100 - margen) y revienta en 100— pero el camino de salida estaba mal.
  // Ahora rechaza. El rango no cambió.
  test("DEFECTO 40 cerrado: un margen del 150 % se rechaza, no vende al costo",
    async () => {
      const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
        fobUsdT: 420, freightUsdT: 55, incoterm: "FOB", trm: 4200, marginPct: 150 }});
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "PORCENTAJE_FUERA_DE_RANGO");
      assert.equal(r.body.field, "marginPct",
        "el mensaje debe decir CUÁL de los dos porcentajes está mal");
    });

  test("DEFECTO 40 cerrado: un margen en letras no pasa como cero", async () => {
    // `Number("quince") || 0` daba 0 %, así que un margen escrito en letras
    // cotizaba al costo con la misma cara de normalidad.
    const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
      fobUsdT: 420, freightUsdT: 55, incoterm: "FOB", trm: 4200, marginPct: "quince" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "PORCENTAJE_ILEGIBLE");
  });

  test("DEFECTO 40 cerrado: un margen negativo se rechaza", async () => {
    const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
      fobUsdT: 420, freightUsdT: 55, incoterm: "FOB", trm: 4200, marginPct: -5 }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
  });

  test("un margen en escala correcta sí levanta el precio sobre el costo", async () => {
    const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
      fobUsdT: 420, freightUsdT: 55, incoterm: "FOB", trm: 4200, marginPct: 15 }});
    assert.equal(r.status, 200);
    assert.ok(r.body.sale_price_cop_t > r.body.total_cost_cop_t);
  });

  // DEFECTO 41 — CERRADO el 2026-12-07. Era el mismo defecto que el 40, en la
  // otra fórmula del mismo archivo: la merma también divide por (100 - p) y
  // fuera de rango devolvía CERO en lugar de rechazar. Una merma del 120 % no
  // costaba nada, y el 120 quedaba guardado.
  test("DEFECTO 41 cerrado: una merma del 120 % se rechaza, no cuesta cero",
    async () => {
      const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
        fobUsdT: 420, incoterm: "CIF", trm: 4200, shrinkagePct: 120 }});
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "PORCENTAJE_FUERA_DE_RANGO");
      assert.equal(r.body.field, "shrinkagePct");
    });

  test("DEFECTO 41 cerrado: una merma legítima sigue costando lo suyo", async () => {
    // No regresión: el arreglo no puede haber desactivado la merma. El 3 % se
    // reparte sobre la tonelada vendible, así que la merma tiene que costar
    // algo mayor que cero.
    const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
      fobUsdT: 420, incoterm: "CIF", trm: 4200, shrinkagePct: 3 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.shrinkage_cop_t > 0,
      `una merma del 3 % debe costar algo y costó ${r.body.shrinkage_cop_t}`);
  });

  test("REPARADO: un incoterm en minúscula ya no suma dos veces el flete", async () => {
    // El caso real: el incoterm se escribe a mano. "cif" no estaba en la
    // lista, así que el precio CIF se trataba como FOB y se le volvía a sumar
    // el flete y el seguro que ya traía dentro.
    const malo = await call("POST", "/agro/cif", { token: ADMIN.token,
      body: { fobUsdT: 400, freightUsdT: 60, insurancePct: 0.5, incoterm: "cif" } });
    assert.equal(malo.status, 200, JSON.stringify(malo.body));
    assert.equal(malo.body.cif, 400, "minúscula normalizada: el flete no se suma de nuevo");
    assert.equal(malo.body.freight_included, true);
  });

  test("REPARADO: un incoterm que no existe se rechaza en lugar de tratarse como FOB",
    async () => {
      const r = await call("POST", "/agro/cif", { token: ADMIN.token,
        body: { fobUsdT: 400, freightUsdT: 60, insurancePct: 0.5, incoterm: "CF" } });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "INCOTERM_DESCONOCIDO");
      assert.ok(Array.isArray(r.body.valid) && r.body.valid.includes("CFR"));
    });

  test("REPARADO: DPU se trata como condición con flete incluido, igual que DAP", () => {
    const ag = require("../services/agribusiness");
    const r = ag.toCif({ fobUsdT: 400, freightUsdT: 60, incoterm: "DPU" });
    assert.equal(r.ok, true);
    assert.equal(r.freight_included, true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. LA MEDICIÓN QUE NO SE PUEDE LEER EN UN PERMISO DE ALTO RIESGO
// ─────────────────────────────────────────────────────────────────────────────

describe("mediciones ilegibles en un permiso de trabajo", () => {
  test("REPARADO: un oxígeno tecleado con coma decimal ya no firma el permiso", async () => {
    // "20,9" no se comparaba con nada: `Number("20,9")` es NaN y toda
    // comparación con NaN es falsa, así que el valor pasaba las DOS
    // comprobaciones de rango. El permiso salía ABIERTO sin medición.
    const r = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "ESPACIO_CONFINADO", task: "Limpieza de tanque",
      valid_from: "2026-04-01T07:00", valid_until: "2026-04-01T15:00",
      atmosphere_o2: "20,9", rescue_plan: "Plan de rescate PR-02" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.ok(r.body.errors.includes("OXYGEN_MEASUREMENT_UNREADABLE"),
      JSON.stringify(r.body.errors));
  });

  test("REPARADO: un oxígeno mortal escrito con coma tampoco pasa", async () => {
    const r = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "ESPACIO_CONFINADO", task: "Inspección interior",
      valid_from: "2026-04-01T07:00", valid_until: "2026-04-01T15:00",
      atmosphere_o2: "1,5", rescue_plan: "Plan PR-02" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.ok(r.body.errors.includes("OXYGEN_MEASUREMENT_UNREADABLE"));
  });

  test("REPARADO: el explosímetro ilegible también detiene el permiso", async () => {
    const r = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "ESPACIO_CONFINADO", task: "Soldadura interior",
      valid_from: "2026-04-01T07:00", valid_until: "2026-04-01T15:00",
      atmosphere_o2: 20.9, atmosphere_lel: "cero coma cinco",
      rescue_plan: "Plan PR-02" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.ok(r.body.errors.includes("LEL_MEASUREMENT_UNREADABLE"));
  });

  test("REPARADO: una altura ilegible detiene el permiso de alturas", async () => {
    const r = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "ALTURAS", task: "Cambio de luminaria",
      valid_from: "2026-04-01T07:00", valid_until: "2026-04-01T15:00",
      height_meters: "4,5", rescue_plan: "Plan PR-07" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.ok(r.body.errors.includes("HEIGHT_UNREADABLE"));
  });

  test("y una medición bien escrita sigue abriendo el permiso", async () => {
    const r = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
      permit_type: "ESPACIO_CONFINADO", task: "Limpieza de tanque",
      valid_from: "2026-04-01T07:00", valid_until: "2026-04-01T15:00",
      atmosphere_o2: 20.9, atmosphere_lel: 0.5, rescue_plan: "Plan PR-02" }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  test("y un oxígeno fuera de rango sigue dando el error de rango, no el de lectura",
    async () => {
      const r = await call("POST", "/sst/permits", { token: ADMIN.token, body: {
        permit_type: "ESPACIO_CONFINADO", task: "Limpieza",
        valid_from: "2026-04-01T07:00", valid_until: "2026-04-01T15:00",
        atmosphere_o2: 15.2, rescue_plan: "Plan PR-02" }});
      assert.equal(r.status, 400);
      assert.ok(r.body.errors.includes("OXYGEN_OUT_OF_RANGE"));
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. EL ANTICIPO Y EL FLETE
// ─────────────────────────────────────────────────────────────────────────────

describe("anticipo contra flete", () => {
  test("un anticipo mayor que el flete se bloquea", async () => {
    const r = await call("POST", "/control-tower/advances", { token: ADMIN.token, body: {
      carrier_name: "Transportes Cruzados", freight_value: 2000000, advance_value: 3000000 }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "ANTICIPO_MAYOR_QUE_FLETE");
  });

  test("DEFECTO 42: un anticipo del 100 % del flete pasa sin aviso", async () => {
    // Legítimo en un caso excepcional, impagable como norma: si se anticipa
    // todo, no queda saldo contra el que descontar una novedad de entrega.
    // Es el caso de AVISAR, no de bloquear.
    const r = await call("POST", "/control-tower/advances", { token: ADMIN.token, body: {
      carrier_name: "Transportes Cruzados", freight_value: 2000000,
      advance_value: 2000000, advance_pct: 100 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  // DEFECTO 43 — CERRADO el 2026-12-07.
  //
  // Esta prueba afirmaba que el defecto EXISTÍA: dos casillas que dicen lo
  // mismo de dos formas y nadie las comparaba. El 30 % de 2.000.000 son
  // 600.000, no 1.800.000, y la legalización posterior usaba una u otra según
  // quién la mirara.
  //
  // Ahora los dos campos se reconcilian al crear el anticipo, así que la
  // prueba pasa a fijar el arreglo. Se conserva el enunciado del defecto
  // porque la razón por la que el arreglo es como es —reconciliar en lugar de
  // elegir cuál manda— solo se entiende sabiendo qué estaba roto.
  test("DEFECTO 43 cerrado: el porcentaje de anticipo tiene que cuadrar con el valor",
    async () => {
      const r = await call("POST", "/control-tower/advances", { token: ADMIN.token, body: {
        carrier_name: "Transportes Cruzados", freight_value: 2000000,
        advance_value: 1800000, advance_pct: 30 }});
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "PORCENTAJE_NO_CONCUERDA");
      // El mensaje trae los dos números: sin ellos, quien lo reciba no sabe si
      // corregir el porcentaje o el valor.
      assert.equal(r.body.porcentaje_enviado, 30);
      assert.equal(r.body.porcentaje_calculado, 90);
    });

  test("DEFECTO 43 cerrado: enviar solo uno de los dos sigue funcionando", async () => {
    // El arreglo no puede haber convertido en obligatorio un campo que antes
    // era opcional: quien capture solo el valor tiene que poder seguir.
    const r = await call("POST", "/control-tower/advances", { token: ADMIN.token, body: {
      carrier_name: "Transportes Cruzados", freight_value: 2000000,
      advance_value: 600000 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const a = db.prepare("SELECT advance_pct FROM ct_advances WHERE id = ?").get(r.body.id);
    assert.equal(a.advance_pct, 30, "el porcentaje se deriva en lugar de quedar vacío");
  });
// ─── GOS-42 · La fecha de entrega es un HECHO, no un campo ──────────────────
//
// LA CAUSA DEL DEFECTO 34, UN NIVEL MÁS ABAJO
//
// Cuando cerré el defecto 34 arreglé el síntoma: con las fechas invertidas el
// sistema decía que el reclamo estaba en plazo, y ahora dice que no se puede
// evaluar. Eso estaba bien y no era la causa.
//
// La causa es que la fecha de entrega SE VUELVE A TECLEAR en el formulario de la
// novedad, cuando el sistema ya la tiene: `STATE_STAMP` la sella en el despacho
// en el momento en que pasa a ENTREGADO. Pedirla otra vez es pedir que alguien
// la recuerde, y de ahí sale el error que el plazo del artículo 1028 convierte
// en un derecho perdido.
//
// Un campo que se puede teclear mal es un campo que no debería pedirse si el
// dato ya existe.

test("REPARADO: la fecha de entrega sale del despacho, no del formulario",
  async () => {
    const id = await despacho({ vehicle_plate: "ENT100" });
    // Se sella la entrega como lo hace la máquina de estados.
    db.prepare("UPDATE ct_dispatches SET state='ENTREGADO', delivered_at='2026-06-01' WHERE id=?")
      .run(id);

    // Y se escribe una fecha DISTINTA en el formulario, que es el error real.
    const r = await call("POST", "/control-tower/issues", { token: ADMIN.token, body: {
      dispatch_id: id, issue_type: "FALTANTE", detected_at: "2026-06-02",
      delivered_at: "2020-01-01", quantity_kg: 500 }});

    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.delivered_at, "2026-06-01", "manda la del despacho");
    assert.ok(r.body.aviso, "y avisa de que la tecleada era otra");
    assert.match(r.body.aviso, /no es la que tiene el despacho/);
    assert.match(r.body.aviso, /1028/);

    // En la base queda la del despacho, no la tecleada.
    assert.equal(db.prepare("SELECT delivered_at FROM ct_delivery_issues WHERE id = ?")
      .get(r.body.id).delivered_at, "2026-06-01");
  });

test("REPARADO: si coinciden no avisa de nada", async () => {
  // La mitad que importa: un aviso que sale siempre se aprende a ignorar.
  const id = await despacho({ vehicle_plate: "ENT200" });
  db.prepare("UPDATE ct_dispatches SET state='ENTREGADO', delivered_at='2026-06-01' WHERE id=?")
    .run(id);
  const r = await call("POST", "/control-tower/issues", { token: ADMIN.token, body: {
    dispatch_id: id, issue_type: "FALTANTE", detected_at: "2026-06-03",
    delivered_at: "2026-06-01", quantity_kg: 500 }});
  assert.equal(r.body.aviso, undefined);
});

test("REPARADO: un despacho sin entregar lo DICE en lugar de inventarla", async () => {
  // Sin entrega sellada y sin fecha escrita no hay desde cuándo contar el plazo.
  // La novedad se registra igual —hay que poder reportar rápido— pero queda
  // dicho que está incompleta.
  const id = await despacho({ vehicle_plate: "ENT300" });
  const r = await call("POST", "/control-tower/issues", { token: ADMIN.token, body: {
    dispatch_id: id, issue_type: "SAQUEO", detected_at: "2026-06-02",
    quantity_kg: 100 }});

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.aviso, /no tiene fecha de entrega sellada/);
  assert.match(r.body.aviso, /habrá que completarla/);
});

// ─── «Notoria» decide qué plazo aplica, así que no se deriva en silencio ────

test("marcar notoria una novedad detectada días después AVISA", async () => {
  // El artículo 1028 pide protesta EN EL ACTO si es notoria, y tres días en los
  // demás casos. O sea que esta casilla decide qué plazo aplica.
  const id = await despacho({ vehicle_plate: "NOT100" });
  db.prepare("UPDATE ct_dispatches SET state='ENTREGADO', delivered_at='2026-06-01' WHERE id=?")
    .run(id);
  const r = await call("POST", "/control-tower/issues", { token: ADMIN.token, body: {
    dispatch_id: id, issue_type: "AVERIA", detected_at: "2026-06-05",
    notorious: true, quantity_kg: 100 }});

  assert.match(r.body.aviso, /Se marcó como notoria/);
  assert.match(r.body.aviso, /tres días y no inmediato/);
});

test("y NO marcarla cuando se detectó el mismo día también avisa", async () => {
  const id = await despacho({ vehicle_plate: "NOT200" });
  db.prepare("UPDATE ct_dispatches SET state='ENTREGADO', delivered_at='2026-06-01' WHERE id=?")
    .run(id);
  const r = await call("POST", "/control-tower/issues", { token: ADMIN.token, body: {
    dispatch_id: id, issue_type: "FALTANTE", detected_at: "2026-06-01",
    notorious: false, quantity_kg: 100 }});

  assert.match(r.body.aviso, /no se marcó como notoria/);
  // Y contempla el caso legítimo: un daño interno hallado ese día no es notorio.
  assert.match(r.body.aviso, /daño interno no es aparente/);
});

test("la casilla NO se deriva de las fechas, y es a propósito", async () => {
  // Se podría derivar: detectado el mismo día es notoria. Pero «notoria» en la
  // norma quiere decir APARENTE a la vista, no detectada ese día. Derivarlo en
  // silencio sería decidir una calificación jurídica por cuenta propia, y la
  // consecuencia de equivocarse es perder el derecho a reclamar.
  const id = await despacho({ vehicle_plate: "NOT300" });
  db.prepare("UPDATE ct_dispatches SET state='ENTREGADO', delivered_at='2026-06-01' WHERE id=?")
    .run(id);
  const r = await call("POST", "/control-tower/issues", { token: ADMIN.token, body: {
    dispatch_id: id, issue_type: "AVERIA", detected_at: "2026-06-01",
    notorious: false, quantity_kg: 100 }});

  // Avisó, pero guardó lo que la persona dijo: no la sobreescribió.
  assert.equal(db.prepare("SELECT notorious FROM ct_delivery_issues WHERE id = ?")
    .get(r.body.id).notorious, 0);
});

});
