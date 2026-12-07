"use strict";
// Segunda pasada — EL DOBLE CLIC, EL BOTÓN ATRÁS Y LA RED QUE SE CAYÓ.
//
// Nadie envía un formulario dos veces a propósito. Se envía dos veces porque
// el botón no dio señal de haber recibido el clic, porque la red tardó y se
// volvió a pulsar, porque se volvió atrás en el navegador y el navegador
// reenvió, o porque dos personas del mismo turno capturaron el mismo dato sin
// saber la una de la otra.
//
// Lo que se mide aquí no es si la segunda petición falla: es si el sistema
// queda con UN registro o con DOS. Un segundo registro idéntico es peor que
// un error, porque nadie lo busca: aparece semanas después, cuando los
// informes no cuadran y ya no se sabe cuál de los dos es el bueno.
//
// La regla con la que se juzga:
//
//   BLOQUEAR  — un consecutivo duplicado, una resolución repetida, un
//               documento de identidad en dos clientes distintos. Son cosas
//               que por definición solo pueden existir una vez.
//   AVISAR    — un segundo despacho de la misma placa el mismo día puede ser
//               un viaje de verdad. Hay que dejarlo pasar diciéndolo.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func2-doble";
process.env.NODE_ENV = "test";

// GOS-35 · Estas pruebas ejercitan la numeración PROPIA de GOS. El dueño decidió
// que en producción la asigna el proveedor tecnológico licenciado —«no vamos a
// registrar un programa de facturación»— así que el modo por omisión es
// PROVEEDOR y acá se pide PROPIA explícitamente.
//
// Se fija ANTES de requerir el servicio: el modo se lee al cargar el módulo.
process.env.FE_NUMERACION = "PROPIA";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("dbl_admin", "SUPER_ADMIN");
const CFO   = H.seed("dbl_cfo",   "CFO");
const DIR   = H.seed("dbl_dir",   "DIRECTOR");

function resolucion(prefijo = "DBL") {
  const ex = db.prepare("SELECT id FROM fe_resolutions WHERE prefix = ?").get(prefijo);
  if (ex) return ex.id;
  return db.prepare(`INSERT INTO fe_resolutions
    (resolution_no, prefix, number_from, number_to, current_number, valid_from, valid_until, active)
    VALUES (?,?,1,100000,0,'2020-01-01','2099-12-31',1)`)
    .run(`RES-${prefijo}`, prefijo).lastInsertRowid;
}

// El cuerpo de una factura, idéntico en los dos envíos: es el punto.
const FACTURA = (over = {}) => ({
  resolutionId: resolucion(), clientName: "Doble Clic SAS", clientNit: "900123456-1",
  currency: "COP", issueDate: "2026-05-01",
  lines: [{ description: "Urea granular", quantity: 30, uom: "TM",
            unit_price: 1850000, tax_rate: 0 }],
  ...over,
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. EL DOBLE CLIC EN «EMITIR FACTURA»
// ─────────────────────────────────────────────────────────────────────────────

describe("doble clic al emitir una factura electrónica", () => {
  test("DEFECTO 48: dos clics dejan DOS documentos con el mismo contenido", async () => {
    const a = await call("POST", "/einvoicing", { token: CFO.token, body: FACTURA() });
    const b = await call("POST", "/einvoicing", { token: CFO.token, body: FACTURA() });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.notEqual(a.body.id, b.body.id);

    // Y el sistema SABE que son el mismo documento: `payload_hash` se calcula
    // justo para esto —tipo, NIT, fecha, líneas y total— y sale idéntico. Se
    // guarda y no se consulta.
    const ha = db.prepare("SELECT payload_hash FROM fe_documents WHERE id = ?").get(a.body.id);
    const hb = db.prepare("SELECT payload_hash FROM fe_documents WHERE id = ?").get(b.body.id);
    assert.equal(ha.payload_hash, hb.payload_hash,
      "el sistema calcula la huella que los identifica como el mismo y no la usa");
  });

  test("DEFECTO 48: y numerar los dos consume DOS consecutivos de la resolución",
    async () => {
      // Esto es lo grave. Un consecutivo de la DIAN consumido por un
      // documento que no debía existir no se devuelve: hay que emitir una
      // nota crédito para anularlo, y mientras tanto el rango avanzó.
      const resId = resolucion("DB2");
      const antes = db.prepare("SELECT current_number FROM fe_resolutions WHERE id = ?")
                      .get(resId).current_number;

      const a = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ resolutionId: resId, clientName: "Consecutivo SAS" }) });
      const b = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ resolutionId: resId, clientName: "Consecutivo SAS" }) });

      const na = await call("POST", `/einvoicing/${a.body.id}/number`, { token: CFO.token });
      const nb = await call("POST", `/einvoicing/${b.body.id}/number`, { token: CFO.token });
      assert.equal(na.status, 200, JSON.stringify(na.body));
      assert.equal(nb.status, 200, JSON.stringify(nb.body));
      assert.notEqual(na.body.full_number, nb.body.full_number);

      const despues = db.prepare("SELECT current_number FROM fe_resolutions WHERE id = ?")
                        .get(resId).current_number;
      assert.equal(despues - antes, 2,
        "dos números de la DIAN por una sola venta");
    });

  test("un segundo envío idéntico no debería crear otro documento",
    { skip: "defecto 48 de la segunda pasada" }, async () => {
      const a = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ clientName: "Idempotente SAS" }) });
      const b = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ clientName: "Idempotente SAS" }) });
      // O responde con el mismo identificador —idempotencia— o avisa del
      // posible duplicado. Lo que no puede es crear otro en silencio.
      assert.ok(a.body.id === b.body.id || b.status === 409, JSON.stringify(b.body));
    });

  test("lo que SÍ se defiende: el doble clic en NUMERAR no consume dos consecutivos",
    async () => {
      const resId = resolucion("DB3");
      const d = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ resolutionId: resId, clientName: "Numerar Dos Veces SAS" }) });
      const antes = db.prepare("SELECT current_number FROM fe_resolutions WHERE id = ?")
                      .get(resId).current_number;

      const uno = await call("POST", `/einvoicing/${d.body.id}/number`, { token: CFO.token });
      const dos = await call("POST", `/einvoicing/${d.body.id}/number`, { token: CFO.token });
      assert.equal(uno.status, 200, JSON.stringify(uno.body));
      assert.equal(dos.status, 400, JSON.stringify(dos.body));
      assert.equal(dos.body.error, "NOT_IN_DRAFT");

      const despues = db.prepare("SELECT current_number FROM fe_resolutions WHERE id = ?")
                        .get(resId).current_number;
      assert.equal(despues - antes, 1, "un solo consecutivo consumido");
    });

  test("lo que SÍ se defiende: una resolución de la DIAN no se registra dos veces",
    async () => {
      const cuerpo = { resolution_no: "18764000012345", prefix: "DBX",
                       number_from: 1, number_to: 5000,
                       valid_from: "2026-01-01", valid_until: "2027-01-01" };
      const a = await call("POST", "/einvoicing/resolutions", { token: ADMIN.token, body: cuerpo });
      const b = await call("POST", "/einvoicing/resolutions", { token: ADMIN.token, body: cuerpo });
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal(b.status, 400, JSON.stringify(b.body));
      assert.equal(b.body.error, "RESOLUCION_DUPLICADA");
    });

  test("lo que SÍ se defiende: dos resoluciones del mismo prefijo con rangos solapados",
    async () => {
      // El error humano real: se recibe la resolución nueva de la DIAN y se
      // teclea el rango viejo. Dos rangos solapados producen números
      // repetidos, y un número repetido ante la DIAN se arregla anulando.
      await call("POST", "/einvoicing/resolutions", { token: ADMIN.token, body: {
        resolution_no: "SOL-A", prefix: "SOL", number_from: 1, number_to: 1000,
        valid_from: "2026-01-01", valid_until: "2027-01-01" }});
      const b = await call("POST", "/einvoicing/resolutions", { token: ADMIN.token, body: {
        resolution_no: "SOL-B", prefix: "SOL", number_from: 500, number_to: 2000,
        valid_from: "2026-01-01", valid_until: "2027-01-01" }});
      assert.equal(b.status, 400, JSON.stringify(b.body));
      assert.equal(b.body.error, "RANGO_SOLAPADO");
      assert.equal(b.body.with, "SOL-A");
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. EL BOTÓN ATRÁS Y EL REENVÍO
// ─────────────────────────────────────────────────────────────────────────────

describe("volver atrás y reenviar el mismo formulario", () => {
  test("DEFECTO 49: la operación se abre dos veces y consume dos consecutivos", async () => {
    const cuerpo = { operationKind: "IMPORTACION", clientName: "Reenvío SAS",
                     product: "Urea granular", quantity: 30, uom: "TM" };
    const a = await call("POST", "/operations-spine", { token: DIR.token, body: cuerpo });
    const b = await call("POST", "/operations-spine", { token: DIR.token, body: cuerpo });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.notEqual(a.body.operation_code, b.body.operation_code);

    // Y las dos nacen con sus ocho etapas y sus dieciocho evidencias. La
    // segunda se queda abierta para siempre en el panorama, porque nadie va a
    // aportar evidencia a un expediente que no sabe que existe.
    const ev = db.prepare("SELECT COUNT(*) n FROM operation_evidence WHERE operation_id = ?")
                 .get(b.body.id).n;
    assert.ok(ev > 0, "el expediente fantasma nace completo");
  });

  test("DEFECTO 49: y el panorama muestra las dos como bloqueadas", async () => {
    const r = await call("GET", "/operations-spine/overview", { token: DIR.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const repetidas = r.body.operations.filter(o => o.client_name === "Reenvío SAS");
    assert.equal(repetidas.length, 2);
  });

  test("DEFECTO 50: el mismo despacho se crea dos veces con la misma placa y el mismo día",
    async () => {
      const cuerpo = { carrier_name: "Transportes Reenvío", vehicle_plate: "DBL123",
                       origin: "Cartagena", destination: "Bogotá", planned_kg: 34000,
                       driver_document: "1098765432" };
      const a = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: cuerpo });
      const b = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: cuerpo });
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal(b.status, 200, JSON.stringify(b.body));
      // Este es el caso de AVISAR, no de bloquear: la misma placa puede hacer
      // dos viajes el mismo día. Pero los dos despachos se reportan al RNDC y
      // uno de los dos es un manifiesto que no existe.
      assert.notEqual(a.body.dispatch_code, b.body.dispatch_code);
    });

  test("un segundo despacho idéntico debería avisar del posible duplicado",
    { skip: "defecto 50 de la segunda pasada" }, async () => {
      const cuerpo = { carrier_name: "Transportes Aviso", vehicle_plate: "DBL456",
                       origin: "Cartagena", destination: "Bogotá", planned_kg: 34000 };
      await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: cuerpo });
      const b = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: cuerpo });
      assert.ok(Array.isArray(b.body.warnings) && b.body.warnings.length,
        "debería avisar de que ya hay un despacho igual hoy");
    });

  test("lo que SÍ se defiende: el código del despacho no se puede repetir a mano",
    async () => {
      // El alta acepta `dispatch_code` del cuerpo —lo que contradice su propia
      // regla de que el consecutivo lo genera el sistema— pero al menos
      // comprueba que no esté en uso. Quien pegue un código del portapapeles
      // no sobreescribe un despacho ajeno.
      const a = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
        dispatch_code: "DSP-PEGADO-1", carrier_name: "T", vehicle_plate: "DBL789",
        origin: "A", destination: "B" }});
      assert.equal(a.status, 200, JSON.stringify(a.body));
      const b = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
        dispatch_code: "DSP-PEGADO-1", carrier_name: "T", vehicle_plate: "DBL790",
        origin: "A", destination: "B" }});
      assert.equal(b.status, 400, JSON.stringify(b.body));
      assert.equal(b.body.error, "CODIGO_EN_USO");
    });

  test("lo que SÍ se defiende: vincular dos veces la misma pieza es idempotente", async () => {
    const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "IMPORTACION", clientName: "Vínculo SAS", product: "Urea" }});
    const cuerpo = { moduleCode: "control-tower", entity: "ct_dispatches", entityId: 1 };
    const a = await call("POST", `/operations-spine/${op.body.id}/link`,
      { token: DIR.token, body: cuerpo });
    const b = await call("POST", `/operations-spine/${op.body.id}/link`,
      { token: DIR.token, body: cuerpo });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.already_linked, true);
    const n = db.prepare("SELECT COUNT(*) n FROM operation_links WHERE operation_id = ?")
                .get(op.body.id).n;
    assert.equal(n, 1);
  });

  test("lo que SÍ se defiende: la misma evidencia no se aporta dos veces", async () => {
    const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "IMPORTACION", clientName: "Evidencia Doble SAS", product: "Urea" }});
    const ev = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? LIMIT 1`).get(op.body.id);
    const cuerpo = { stageCode: ev.stage_code, evidenceKind: ev.evidence_kind };
    const a = await call("POST", `/operations-spine/${op.body.id}/evidence`,
      { token: DIR.token, body: cuerpo });
    const b = await call("POST", `/operations-spine/${op.body.id}/evidence`,
      { token: DIR.token, body: cuerpo });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 400, JSON.stringify(b.body));
    assert.equal(b.body.error, "ALREADY_PROVIDED");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. EL MISMO DOCUMENTO DE IDENTIDAD EN DOS CLIENTES
// ─────────────────────────────────────────────────────────────────────────────

describe("el mismo NIT en dos clientes distintos", () => {
  test("DEFECTO 51: el NIT no es único y el mismo cliente entra dos veces", async () => {
    // El caso real: el comercial no encuentra al cliente buscando por nombre
    // —está escrito «S.A.S.» y él busca «SAS»— y lo crea de nuevo. A partir
    // de ahí hay dos expedientes, dos carteras y dos historiales del mismo
    // contribuyente.
    const a = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Agroinsumos del Caribe S.A.S.", country: "CO",
      tax_id: "901234567-8" }});
    const b = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Agroinsumos del Caribe SAS", country: "CO",
      tax_id: "901234567-8" }});
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(b.status, 201, JSON.stringify(b.body));
    assert.notEqual(a.body.id, b.body.id);

    const n = db.prepare("SELECT COUNT(*) n FROM clients WHERE tax_id = ?")
                .get("901234567-8").n;
    assert.equal(n, 2, "dos clientes con el mismo documento de identidad");
  });

  test("DEFECTO 51: el doble clic en «crear cliente» deja dos clientes idénticos",
    async () => {
      const cuerpo = { type: "buyer", name: "Doble Clic Comercial SAS",
                       country: "CO", tax_id: "902222222-1", email: "a@b.co" };
      const a = await call("POST", "/clients", { token: ADMIN.token, body: cuerpo });
      const b = await call("POST", "/clients", { token: ADMIN.token, body: cuerpo });
      assert.equal(a.status, 201);
      assert.equal(b.status, 201);
      const n = db.prepare("SELECT COUNT(*) n FROM clients WHERE name = ?")
                  .get("Doble Clic Comercial SAS").n;
      assert.equal(n, 2);
    });

  test("un segundo cliente con el mismo NIT debería bloquearse",
    { skip: "defecto 51 de la segunda pasada" }, async () => {
      await call("POST", "/clients", { token: ADMIN.token, body: {
        type: "buyer", name: "Único SAS", country: "CO", tax_id: "903333333-1" }});
      const b = await call("POST", "/clients", { token: ADMIN.token, body: {
        type: "buyer", name: "Único Repetido SAS", country: "CO", tax_id: "903333333-1" }});
      assert.equal(b.status, 409);
    });

  test("lo que SÍ se defiende: la entidad legal no se repite por nombre y país",
    async () => {
      const cuerpo = { legal_name: "GLV Global Trading", country_code: "CO" };
      const a = await call("POST", "/finance/legal-entities", { token: ADMIN.token, body: cuerpo });
      const b = await call("POST", "/finance/legal-entities", { token: ADMIN.token, body: cuerpo });
      assert.equal(a.status, 201, JSON.stringify(a.body));
      assert.equal(b.status, 400, JSON.stringify(b.body));
    });

  test("lo que SÍ se defiende: el código del documento de gestión es único", async () => {
    const cuerpo = { code: "PR-CAL-001", title: "Procedimiento de calidad" };
    const a = await call("POST", "/management/documents", { token: ADMIN.token, body: cuerpo });
    const b = await call("POST", "/management/documents", { token: ADMIN.token, body: cuerpo });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 400, JSON.stringify(b.body));
    assert.equal(b.body.error, "CODIGO_EN_USO");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. DOS PERSONAS EN EL MISMO REGISTRO
// ─────────────────────────────────────────────────────────────────────────────

describe("dos personas editando el mismo registro", () => {
  test("DEFECTO 52: el último que guarda gana y el primero no se entera", async () => {
    // Dos comerciales abren la ficha del mismo cliente. El primero corrige el
    // teléfono, el segundo corrige la dirección, y los dos tenían la pantalla
    // cargada desde antes. `PUT /clients/:id` usa COALESCE sobre cada campo,
    // así que lo que el segundo no tocó no se pierde —eso está bien— pero lo
    // que AMBOS tocaron se queda con el valor del segundo y nadie lo sabe.
    const c = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Concurrencia SAS", country: "CO", phone: "3001111111" }});
    assert.equal(c.status, 201);

    const a = await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
      body: { phone: "3002222222" } });
    const b = await call("PUT", `/clients/${c.body.id}`, { token: DIR.token,
      body: { phone: "3003333333" } });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(b.body.phone, "3003333333");

    // Y no hay forma de saber que hubo un cambio pisado: la petición no lleva
    // versión ni fecha de lectura, así que el servidor no puede distinguir
    // «quiero cambiarlo a esto» de «no sabía que ya había cambiado».
    assert.ok(!("version" in b.body), "la ficha no expone versión con la que detectarlo");
  });

  test("una edición sobre una versión vieja debería rechazarse",
    { skip: "defecto 52 de la segunda pasada" }, async () => {
      const c = await call("POST", "/clients", { token: ADMIN.token, body: {
        type: "buyer", name: "Optimista SAS", country: "CO", phone: "3004444444" }});
      await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
        body: { phone: "3005555555" } });
      const vieja = await call("PUT", `/clients/${c.body.id}`, { token: DIR.token,
        body: { phone: "3006666666", version: c.body.version } });
      assert.equal(vieja.status, 409);
    });

  test("DEFECTO 52: y el cambio pisado no queda en la bitácora de auditoría", async () => {
    const c = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Sin Rastro SAS", country: "CO", phone: "3007777777" }});
    const antes = db.prepare("SELECT COUNT(*) n FROM audit_log").get().n;
    await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
      body: { phone: "3008888888", address: "Calle nueva 123" } });
    const despues = db.prepare("SELECT COUNT(*) n FROM audit_log").get().n;
    assert.equal(despues, antes,
      "PUT /clients/:id no escribe una sola línea de auditoría");
  });

  test("lo que SÍ se defiende: dos cierres de la misma operación, uno solo pasa", async () => {
    // Aquí la concurrencia está resuelta por el estado, que es la forma
    // robusta de resolverla: el segundo encuentra la operación CERRADA.
    const op = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "VENTA_NACIONAL", clientName: "Cierre Doble SAS", product: "Urea" }});
    // Se lleva a la última etapa aportando toda la evidencia obligatoria.
    const evs = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
      WHERE operation_id = ? AND mandatory = 1`).all(op.body.id);
    for (const e of evs) {
      await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: DIR.token,
        body: { stageCode: e.stage_code, evidenceKind: e.evidence_kind } });
    }
    for (let i = 0; i < 10; i++) {
      const av = await call("POST", `/operations-spine/${op.body.id}/advance`,
        { token: DIR.token });
      if (av.status !== 200) break;
    }
    const uno = await call("POST", `/operations-spine/${op.body.id}/close`, { token: ADMIN.token });
    const dos = await call("POST", `/operations-spine/${op.body.id}/close`, { token: ADMIN.token });
    assert.equal(uno.status, 200, JSON.stringify(uno.body));
    assert.equal(dos.status, 400, JSON.stringify(dos.body));
    assert.equal(dos.body.error, "ALREADY_CLOSED");
  });

  test("lo que SÍ se defiende: el segundo pesaje del mismo tiquete no pasa", async () => {
    const v = db.prepare("INSERT INTO port_vehicles (plate) VALUES ('DBL999')")
                .run().lastInsertRowid;
    const visita = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: v, driver_name: "Doble" } });
    const t = await call("POST", "/port-ops/tickets", { token: ADMIN.token, body: {
      visit_id: visita.body.id, weigh_type: "TARA", weight_kg: 14000 }});
    const a = await call("POST", `/port-ops/tickets/${t.body.id}/close`,
      { token: ADMIN.token, body: { weight_kg: 34000 } });
    const b = await call("POST", `/port-ops/tickets/${t.body.id}/close`,
      { token: ADMIN.token, body: { weight_kg: 35000 } });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 400, JSON.stringify(b.body));
    assert.equal(b.body.error, "TICKET_NOT_OPEN");
    const fila = db.prepare("SELECT net_kg FROM weight_tickets WHERE id = ?").get(t.body.id);
    assert.equal(fila.net_kg, 20000, "el neto es el del primer cierre, no el del segundo");
  });

  test("lo que SÍ se defiende: anular dos veces el mismo tiquete avisa", async () => {
    const v = db.prepare("INSERT INTO port_vehicles (plate) VALUES ('DBL888')")
                .run().lastInsertRowid;
    const visita = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: v, driver_name: "Anular" } });
    const t = await call("POST", "/port-ops/tickets", { token: ADMIN.token, body: {
      visit_id: visita.body.id, weigh_type: "TARA", weight_kg: 14000 }});
    const a = await call("POST", `/port-ops/tickets/${t.body.id}/annul`,
      { token: ADMIN.token, body: { reason: "Tara mal tomada" } });
    const b = await call("POST", `/port-ops/tickets/${t.body.id}/annul`,
      { token: ADMIN.token, body: { reason: "Tara mal tomada" } });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 400, JSON.stringify(b.body));
    assert.equal(b.body.error, "ALREADY_ANNULLED");
  });
});
