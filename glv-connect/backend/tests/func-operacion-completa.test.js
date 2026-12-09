"use strict";
// Operaciones completas de punta a punta, con roles reales.
//
// Las pruebas que ya existen verifican cada módulo por separado. Esta recorre
// las ocho etapas de una operación con usuarios DISTINTOS en cada paso —el de
// cumplimiento aporta el KYC, el comercial la cotización, el de logística el
// embarque, el contador el costeo y el financiero el cierre— y comprueba que
// el expediente final sea coherente con lo que produjeron los otros módulos.
//
// Cuatro tipos de operación, porque cada uno toca módulos distintos:
// importación de fertilizante (agro + puerto + tarifas), exportación de carne
// a destino árabe (certificación halal), ganado en pie y operación de armador.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func-operacion-completa";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const { sembrarResolucion } = require("./helpers/resolucion");

let srv, call;
before(async () => {
  const app = H.makeApp();
  const s = await H.start(app);
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

// Un usuario por papel de la cadena. Los niveles importan: el eje de acciones
// en modo compatibilidad concede CREAR/EDITAR desde 40 y APROBAR desde 70.
const U = {
  admin:      H.seed("fo_admin",      "SUPER_ADMIN"),
  director:   H.seed("fo_director",    "DIRECTOR"),
  cfo:        H.seed("fo_cfo",         "CFO"),
  comercial:  H.seed("fo_comercial",   "COMMERCIAL_DIRECTOR"),
  compliance: H.seed("fo_compliance",  "COMPLIANCE"),
  logistica:  H.seed("fo_logistica",   "LOGISTICS"),
  contador:   H.seed("fo_contador",    "ACCOUNTING"),
  veterinario:H.seed("fo_veterinario", "VETERINARIO"),
  jefeTierra: H.seed("fo_jefe",        "JEFE_OPERACION_TIERRA"),
  agente:     H.seed("fo_agente",      "AGENTE"),
  media:      H.seed("fo_media",       "MEDIA_MANAGER"),
  cliente:    H.seed("fo_cliente",     "CLIENT"),
};

// La evidencia obligatoria de cada etapa, tal como la siembra el catálogo, y
// quién la aporta en la operación real. El recorrido completo es exactamente
// esta tabla: si el catálogo cambia y esta tabla no, la prueba lo acusa.
const CADENA = [
  ["CLIENTE_KYC", [["KYC", "compliance"], ["LISTA_RESTRICTIVA", "compliance"]]],
  ["COTIZACION",  [["COTIZACION", "comercial"], ["APROBACION_PRECIO", "comercial"]]],
  ["CONTRATO",    [["CONTRATO", "director"], ["PRESUPUESTO", "director"]]],
  ["COMPRA",      [["ORDEN_COMPRA", "logistica"]]],
  ["LOGISTICA",   [["BL", "logistica"], ["DECLARACION_IMPORTACION", "logistica"],
                   ["LEVANTE", "logistica"], ["TIQUETE_BASCULA", "jefeTierra"]]],
  ["ENTREGA",     [["ACTA_ENTREGA", "logistica"], ["FACTURA", "contador"]]],
  ["COSTOS",      [["COSTEO", "contador"], ["LIQUIDACION_PORTUARIA", "contador"],
                   ["CONCILIACION", "contador"]]],
  ["CIERRE",      [["MARGEN", "cfo"], ["EXPEDIENTE", "cfo"]]],
];

async function abrir(actor, body) {
  const r = await call("POST", "/operations-spine", { token: U[actor].token, body });
  assert.equal(r.status, 200, `apertura falló: ${JSON.stringify(r.body)}`);
  return r.body;
}

// Recorre la cadena aportando la evidencia obligatoria y avanzando. Devuelve
// la bitácora de lo que pasó en cada paso para poder afirmar sobre ella.
async function recorrer(opId, { extras = {} } = {}) {
  const pasos = [];
  for (const [stage, evidencias] of CADENA) {
    for (const [kind, actor] of evidencias) {
      const r = await call("POST", `/operations-spine/${opId}/evidence`, {
        token: U[actor].token,
        body: { stageCode: stage, evidenceKind: kind, ...(extras[kind] || {}) },
      });
      pasos.push({ stage, kind, actor, status: r.status, body: r.body });
      assert.equal(r.status, 200,
        `${actor} no pudo aportar ${kind} en ${stage}: ${JSON.stringify(r.body)}`);
    }
    if (stage !== "CIERRE") {
      const a = await call("POST", `/operations-spine/${opId}/advance`,
                           { token: U.logistica.token });
      pasos.push({ stage, advance: true, status: a.status, body: a.body });
      assert.equal(a.status, 200, `no avanzó desde ${stage}: ${JSON.stringify(a.body)}`);
    }
  }
  return pasos;
}

// ─── 1. Importación de fertilizante ──────────────────────────────────────────

describe("importación de fertilizante de punta a punta", () => {
  let opId, opCode, costeo, ticketId, netoBascula, facturaId, liquidacionId;

  test("el director abre la operación y nace en CLIENTE_KYC", async () => {
    const r = await abrir("director", {
      operationKind: "IMPORTACION", businessLine: "FERTILIZANTES",
      clientName: "Agroinsumos del Caribe SAS", supplierName: "Yara International",
      product: "Urea granulada", quantity: 30000, uom: "TM",
      originCountry: "RU", destinationCountry: "CO",
      portCode: "BAQ", incoterm: "CFR", currency: "USD",
    });
    opId = r.id; opCode = r.operation_code;
    assert.match(opCode, /^GLV-IMP-\d{4}-\d{5}$/);

    const d = await call("GET", `/operations-spine/${opId}/dossier`, { token: U.director.token });
    assert.equal(d.body.operation.stage, "CLIENTE_KYC");
    assert.equal(d.body.operation.status, "ABIERTA");
    assert.equal(d.body.stages.length, 8, "las ocho etapas nacen con la operación");
    assert.equal(d.body.mandatory_provided, 0);
  });

  test("el costeo de agro sale y se puede vincular a la operación", async () => {
    const r = await call("POST", "/agro/costing", { token: U.contador.token, body: {
      fobUsdT: 420, freightUsdT: 55, insurancePct: 0.35, incoterm: "CFR",
      trm: 4100, tariffPct: 0, vatPct: 19, vatExcluded: true,
      portCostCopT: 48000, storageCopT: 32000, shrinkagePct: 1.5,
      inlandFreightCopT: 95000, marginPct: 12,
    }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    costeo = r.body;
    // CFR trae el flete incluido: sumarlo otra vez inflaría el valor en aduana.
    assert.equal(costeo.freight_usd_t, 0);
    assert.ok(costeo.cif_usd_t > 420);
    assert.equal(costeo.vat_cop_t, 0, "la urea está excluida de IVA");
    assert.ok(costeo.sale_price_cop_t > costeo.total_cost_cop_t);
  });

  test("el tiquete de báscula del puerto da el peso neto", async () => {
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    // Ojo: este módulo recibe el cuerpo en minúscula_con_guiones mientras que
    // /operations-spine lo recibe en camelCase. No es un fallo de esta prueba:
    // es la inconsistencia de convención que queda anotada en el informe.
    const abierto = await call("POST", "/port-ops/tickets", { token: U.jefeTierra.token, body: {
      scale_id: scale.id, operation_kind: "CARGUE", weigh_type: "TARA", weight_kg: 15400,
      product: "Urea granulada", client_name: "Agroinsumos del Caribe SAS",
    }});
    assert.equal(abierto.status, 200, JSON.stringify(abierto.body));
    ticketId = abierto.body.id;

    const cerrado = await call("POST", `/port-ops/tickets/${ticketId}/close`, {
      token: U.jefeTierra.token, body: { weight_kg: 48300, driver_signed: true } });
    assert.equal(cerrado.status, 200, JSON.stringify(cerrado.body));
    netoBascula = cerrado.body.net_kg;
    assert.equal(netoBascula, 32900, "neto = bruto − tara");
  });

  test("la factura electrónica se emite y cuadra con la cotización", async () => {
    // La resolución se siembra a mano a propósito: NO hay ningún endpoint que
    // cree una resolución de la DIAN, así que en un despliegue nuevo no se
    // puede numerar ninguna factura desde la aplicación (defecto 3).
    // ─── GOS-105 · «HOY» ES EL DÍA DE LA OPERACIÓN, NO EL DEL SERVIDOR ─────
    //
    // Esta prueba calculaba `hoy` con `new Date().toISOString()`, que es UTC. El
    // servidor corre en UTC y la operación está en UTC−5, así que entre las
    // 19:00 y la medianoche de Bogotá el UTC ya es el día siguiente: la factura
    // salía con fecha de MAÑANA y, desde que el margen de adelanto es cero
    // (GOS-93, respuesta 17 del dueño), se rechaza con razón.
    //
    // La prueba falló a las 00:02 UTC, que son las 19:02 de Bogotá. No lo rompió
    // mi cambio: lo destapó. Es el MISMO defecto que GOS-45 cerró en el código
    // —el reloj del servidor contra el día de la operación— y estaba vivo dentro
    // de una prueba, lista para fallar cinco horas de cada día.
    const fl = require("../utils/fechaLocal");
    const hoy = fl.hoy();
    const dentroDeUnAnio = fl.diaLocalDe(
      new Date(Date.parse(`${hoy}T12:00:00Z`) + 300 * 86400000).toISOString());
    // GOS-133 · Con empresa titular, como en producción. Este archivo usaba
    // `INSERT OR IGNORE`, que es la razón por la que mi primer barrido no lo
    // encontró: busqué «INSERT INTO» y acá dice «INSERT OR IGNORE INTO». Lo
    // encontró la detectora nueva, que es para lo que está.
    sembrarResolucion(db, { prefijo: "FE", desde: 1, hasta: 5000,
      vigenteDesde: "2020-01-01", vigenteHasta: dentroDeUnAnio });
    const res = db.prepare("SELECT id FROM fe_resolutions WHERE active = 1 LIMIT 1").get();
    assert.ok(res, "la resolución de facturación debe existir para numerar");
    assert.ok(hoy);
    const r = await call("POST", "/einvoicing", { token: U.contador.token, body: {
      docType: "FACTURA_VENTA", resolutionId: res.id,
      clientName: "Agroinsumos del Caribe SAS", clientNit: "900123456",
      issueDate: hoy, currency: "COP",
      lines: [{ description: "Urea granulada", quantity: 32.9, uom: "TM",
                unit_price: costeo.sale_price_cop_t, tax_rate: 0 }],
    }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    facturaId = r.body.id;

    // El importe de la factura debe ser el precio de venta del costeo por las
    // toneladas de la báscula. Es el cruce que nadie hacía: el costeo vive en
    // agro, el peso en puerto y el importe en facturación.
    const esperado = Number((costeo.sale_price_cop_t * (netoBascula / 1000)).toFixed(2));
    assert.ok(Math.abs(r.body.subtotal - esperado) <= 0.5,
      `factura ${r.body.subtotal} vs costeo×báscula ${esperado}`);
    assert.equal(r.body.taxes, 0, "producto excluido: sin IVA en la factura");
  });

  test("la liquidación portuaria se crea y guarda copia de la tarifa", async () => {
    const t = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    assert.ok(t, "la base debe traer una tarifa vigente");
    const r = await call("POST", "/tariffs/settlements", { token: U.contador.token, body: {
      tariff_id: t.id, quantity_t: 32.9, cif_value: 1_500_000,
      entry_date: "2026-01-05", exit_date: "2026-01-28",
      client_name: "Agroinsumos del Caribe SAS", operation_ref: opCode,
    }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    liquidacionId = r.body.id;
  });

  test("las piezas de otros módulos se vinculan al expediente", async () => {
    const piezas = [
      ["port-ops",    "weight_tickets",    ticketId],
      ["einvoicing",  "fe_documents",      facturaId],
      ["tariffs",     "tariff_settlements", liquidacionId],
    ];
    for (const [moduleCode, entity, entityId] of piezas) {
      const r = await call("POST", `/operations-spine/${opId}/link`, {
        token: U.logistica.token,
        body: { moduleCode, entity, entityId, reference: opCode } });
      assert.equal(r.status, 200, `no vinculó ${entity}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.already_linked, false);
    }
    // Vincular dos veces lo mismo no duplica ni falla: es idempotente.
    const otra = await call("POST", `/operations-spine/${opId}/link`, {
      token: U.logistica.token,
      body: { moduleCode: "port-ops", entity: "weight_tickets", entityId: ticketId } });
    assert.equal(otra.body.already_linked, true);
  });

  test("las ocho etapas se recorren con la evidencia de cada responsable", async () => {
    await recorrer(opId, { extras: {
      TIQUETE_BASCULA: { sourceModule: "port-ops", sourceEntity: "weight_tickets",
                         sourceId: ticketId, notes: `neto ${netoBascula} kg` },
      FACTURA: { sourceModule: "einvoicing", sourceEntity: "fe_documents", sourceId: facturaId },
      LIQUIDACION_PORTUARIA: { sourceModule: "tariffs", sourceEntity: "tariff_settlements",
                               sourceId: liquidacionId },
    }});
    const d = await call("GET", `/operations-spine/${opId}/dossier`, { token: U.cfo.token });
    assert.equal(d.body.operation.stage, "CIERRE");
    assert.equal(d.body.progress_pct, 100, "toda la evidencia obligatoria está aportada");
    assert.equal(d.body.current_stage_ready, true);
  });

  test("quien abrió la operación no la cierra", async () => {
    const r = await call("POST", `/operations-spine/${opId}/close`, { token: U.director.token });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "SELF_CLOSE_FORBIDDEN");
  });

  test("el financiero sí la cierra, y el expediente queda coherente", async () => {
    const r = await call("POST", `/operations-spine/${opId}/close`, { token: U.cfo.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const d = await call("GET", `/operations-spine/${opId}/dossier`, { token: U.cfo.token });
    assert.equal(d.body.operation.status, "CERRADA");
    assert.ok(d.body.operation.closed_at);
    // Cada pieza vinculada sigue en el expediente después del cierre.
    const entidades = d.body.links.map(l => l.entity).sort();
    assert.deepEqual(entidades, ["fe_documents", "tariff_settlements", "weight_tickets"]);
    // Y la evidencia de báscula apunta al tiquete real, no a un texto libre.
    const tq = d.body.stages.find(s => s.stage_code === "LOGISTICA")
                 .evidence.find(e => e.evidence_kind === "TIQUETE_BASCULA");
    assert.equal(tq.source_entity, "weight_tickets");
    assert.equal(tq.source_id, ticketId);
    // La bitácora debe tener apertura, ocho etapas menos una de avance, y cierre.
    const log = await call("GET", `/operations-spine/${opId}/log`, { token: U.cfo.token });
    const kinds = log.body.log.map(l => l.event_kind);
    assert.ok(kinds.includes("APERTURA"));
    assert.ok(kinds.includes("CIERRE"));
    assert.equal(kinds.filter(k => k === "AVANCE").length, 7);
  });

  test("una operación cerrada no avanza ni se vuelve a cerrar", async () => {
    const a = await call("POST", `/operations-spine/${opId}/advance`, { token: U.cfo.token });
    assert.equal(a.body.error, "OPERATION_NOT_OPEN");
    const c = await call("POST", `/operations-spine/${opId}/close`, { token: U.admin.token });
    assert.equal(c.body.error, "ALREADY_CLOSED");
  });
});

// ─── 2. Exportación de carne a destino árabe ─────────────────────────────────

describe("exportación de carne a destino árabe", () => {
  let opId, opCode;

  test("el comercial abre la exportación", async () => {
    const r = await abrir("comercial", {
      operationKind: "EXPORTACION", businessLine: "CARNES",
      clientName: "Al Mawashi Trading LLC", product: "Lomo ancho bovino congelado",
      quantity: 24, uom: "TM", originCountry: "CO", destinationCountry: "AE",
      incoterm: "CFR", currency: "USD",
    });
    opId = r.id; opCode = r.operation_code;
    assert.match(opCode, /^GLV-EXP-/);
  });

  test("un embarque sin planta habilitada no se libera", async () => {
    const r = await call("POST", "/meat-export/release", { token: U.director.token, body: {
      destination: "AE", species: "BOVINO", thermal: "CONGELADO",
      plantCode: "PLANTA_QUE_NO_EXISTE", lotCode: "LOTE-AE-001",
    }});
    assert.ok([400, 409].includes(r.status),
      `una liberación imposible no puede responder 200: ${r.status}`);
    assert.notEqual(r.body.released, true);
  });

  test("la evaluación del embarque enumera TODOS los bloqueos, no el primero", async () => {
    const r = await call("POST", "/meat-export/evaluate", { token: U.comercial.token, body: {
      destination: "AE", species: "BOVINO", thermal: "REFRIGERADO",
      productCode: "BOV_LOMO_ANCHO",
    }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Array.isArray(r.body.blocking) || Array.isArray(r.body.warnings),
      "la consulta devuelve listas, no el primer error");
  });

  test("un destino que no acepta la especie bloquea el embarque", async () => {
    // Cerdo a un destino árabe: la especie no es admisible y el bloqueo debe
    // salir de la regla, no de que alguien se acuerde de mirarlo.
    const r = await call("POST", "/meat-export/evaluate", { token: U.comercial.token, body: {
      destination: "SA", species: "PORCINO", thermal: "CONGELADO",
    }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, false, "porcino a Arabia Saudita no puede salir admisible");
  });

  test("la cadena completa de la exportación se recorre y cierra", async () => {
    await recorrer(opId);
    const cerrar = await call("POST", `/operations-spine/${opId}/close`, { token: U.cfo.token });
    assert.equal(cerrar.status, 200, JSON.stringify(cerrar.body));
    const d = await call("GET", `/operations-spine/${opId}/dossier`, { token: U.cfo.token });
    assert.equal(d.body.operation.status, "CERRADA");
    assert.equal(d.body.progress_pct, 100);
  });
});

// ─── 3. Ganado en pie ────────────────────────────────────────────────────────

describe("ganado en pie", () => {
  let opId;

  test("se abre la operación de ganado en pie", async () => {
    const r = await abrir("director", {
      operationKind: "GANADO_EN_PIE", businessLine: "GANADO",
      clientName: "Livestock Transport Co", product: "Bovino en pie macho ceba",
      quantity: 2800, uom: "CABEZA", originCountry: "CO", destinationCountry: "EG",
    });
    opId = r.id;
    assert.match(r.operation_code, /^GLV-GAN-/);
  });

  test("la capacidad del vehículo y la densidad de embarque responden", async () => {
    const familia = db.prepare(
      "SELECT species_family FROM reg_density_rules LIMIT 1").get()?.species_family;
    assert.ok(familia, "la base debe traer reglas de densidad sembradas");

    const cap = await call("POST", "/livestock/capacity", { token: U.veterinario.token, body: {
      speciesFamily: familia, weightKg: 420, usableAreaM2: 3200 }});
    assert.equal(cap.status, 200, JSON.stringify(cap.body));
    assert.ok(cap.body.capacity_max > 0);
    // Lo recomendado nunca puede superar el máximo: si lo hiciera, la regla
    // estaría invertida y un embarque sobrecargado saldría como cómodo.
    assert.ok(cap.body.capacity_recommended <= cap.body.capacity_max);

    const st = await call("POST", "/livestock/stocking", { token: U.veterinario.token, body: {
      speciesFamily: familia, weightKg: 420, headCount: 2800, usableAreaM2: 3200 }});
    assert.equal(st.status, 200, JSON.stringify(st.body));
    assert.equal(typeof st.body.compliant, "boolean");
  });

  test("un lote por encima de la capacidad se marca sobrecargado", async () => {
    const familia = db.prepare(
      "SELECT species_family FROM reg_density_rules LIMIT 1").get().species_family;
    const r = await call("POST", "/livestock/stocking", { token: U.veterinario.token, body: {
      speciesFamily: familia, weightKg: 420, headCount: 99999, usableAreaM2: 50 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.compliant, false);
    assert.ok(r.body.excess_head > 0);
    assert.match(String(r.body.warning), /Sobrecarga/);
  });

  test("el plan de viaje parte el trayecto en tramos con descanso", async () => {
    const lim = db.prepare("SELECT species_family, weaned FROM reg_journey_limits LIMIT 1").get();
    assert.ok(lim, "la base debe traer límites de viaje sembrados");
    const j = await call("POST", "/livestock/journey", { token: U.veterinario.token, body: {
      speciesFamily: lim.species_family, weaned: !!lim.weaned, totalHours: 40 }});
    assert.equal(j.status, 200, JSON.stringify(j.body));
    assert.ok(Array.isArray(j.body.legs) && j.body.legs.length > 1,
      "cuarenta horas no caben en un solo tramo");
  });

  test("una especie sin regla de viaje se rechaza con un error claro, no con un cálculo inventado", async () => {
    const j = await call("POST", "/livestock/journey", { token: U.veterinario.token, body: {
      speciesFamily: "DRAGON", totalHours: 10 }});
    assert.equal(j.status, 400);
    assert.equal(j.body.error, "NO_JOURNEY_LIMIT");
  });

  test("la cadena del ganado se recorre y cierra", async () => {
    await recorrer(opId);
    const r = await call("POST", `/operations-spine/${opId}/close`, { token: U.admin.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
});

// ─── 4. Operación de armador ─────────────────────────────────────────────────

describe("operación de armador", () => {
  let opId, vesselId, voyageId, fixtureId;

  test("se abre la operación de armador", async () => {
    const r = await abrir("director", {
      operationKind: "ARMADOR", businessLine: "FLETAMENTO",
      clientName: "Oldendorff Carriers", product: "Granel sólido",
      quantity: 48000, uom: "TM", portCode: "BAQ", vesselName: "MV Santa Marta",
    });
    opId = r.id;
    assert.match(r.operation_code, /^GLV-ARM-/);
  });

  test("el buque, el fletamento y el viaje se registran por HTTP", async () => {
    const v = await call("POST", "/vessel-charter/vessels", { token: U.logistica.token, body: {
      // El tipo va en mayúsculas porque la tabla lo exige con un CHECK. En
      // minúsculas la ruta responde 500 en lugar de 400: defecto 7.
      imo_number: "9876543", vessel_name: "MV Santa Marta", vessel_type: "BULK_CARRIER",
      dwt: 52000, flag: "PA" }});
    assert.equal(v.status, 201, JSON.stringify(v.body));
    vesselId = v.body.id;

    // El fletamento exige nivel 70: el coordinador logístico (45) no lo fija.
    const noPuede = await call("POST", "/vessel-charter/fixtures", {
      token: U.logistica.token, body: { vessel_id: vesselId } });
    assert.equal(noPuede.status, 403, "un coordinador no debería fijar un fletamento");

    const f = await call("POST", "/vessel-charter/fixtures", { token: U.director.token, body: {
      vessel_id: vesselId, cargo_description: "Urea granulada", cargo_quantity: 48000,
      cargo_unit: "MT", freight_type: "RATE_PER_MT", freight_rate: 24.5, freight_currency: "USD",
      loading_port: "BAQ", discharge_port: "SPRB", laytime_type: "SHINC",
      demurrage_rate_usd_day: 18000, despatch_rate_usd_day: 9000 }});
    assert.equal(f.status, 201, JSON.stringify(f.body));
    fixtureId = f.body.id;

    const y = await call("POST", "/vessel-charter/voyages", { token: U.logistica.token, body: {
      fixture_id: fixtureId, vessel_id: vesselId,
      pol_port: "BAQ", pod_port: "SPRB" }});
    assert.equal(y.status, 201, JSON.stringify(y.body));
    voyageId = y.body.id;
    assert.ok(voyageId);
  });

  test("un viaje se consulta y trae su fletamento, sin romperse por falta de SOF", async () => {
    const r = await call("GET", `/vessel-charter/voyages/${voyageId}`, { token: U.director.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.vessel_name, "MV Santa Marta");
    assert.deepEqual(r.body.sof, []);
    assert.deepEqual(r.body.laytime_events, []);
  });

  test("el buque se vincula al expediente de la operación", async () => {
    const r = await call("POST", `/operations-spine/${opId}/link`, { token: U.logistica.token,
      body: { moduleCode: "vessel-charter", entity: "vessels", entityId: vesselId } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = await call("GET", `/operations-spine/${opId}/dossier`, { token: U.director.token });
    assert.ok(d.body.links.some(l => l.entity === "vessels" && l.entity_id === vesselId));
  });

  test("la cadena del armador se recorre y cierra", async () => {
    await recorrer(opId);
    const r = await call("POST", `/operations-spine/${opId}/close`, { token: U.cfo.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
});

// ─── Bloqueos de la cadena ───────────────────────────────────────────────────

describe("la cadena no se salta", () => {
  let opId;
  before(async () => {
    const r = await abrir("director", { operationKind: "VENTA_NACIONAL",
      clientName: "Cliente de bloqueo", product: "Mezcla NPK", quantity: 500 });
    opId = r.id;
  });

  test("sin la evidencia obligatoria de la etapa no se avanza", async () => {
    const r = await call("POST", `/operations-spine/${opId}/advance`, { token: U.director.token });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "EVIDENCE_MISSING");
    assert.deepEqual(r.body.missing.sort(),
      ["Consulta en listas restrictivas", "Verificación del cliente aprobada"]);
  });

  test("la evidencia opcional sola no habilita el avance", async () => {
    const ev = await call("POST", `/operations-spine/${opId}/evidence`, {
      token: U.compliance.token, body: { stageCode: "CLIENTE_KYC", evidenceKind: "CUPO" } });
    assert.equal(ev.status, 200);
    const a = await call("POST", `/operations-spine/${opId}/advance`, { token: U.director.token });
    assert.equal(a.body.error, "EVIDENCE_MISSING");
  });

  test("una etapa no acepta evidencia que no espera", async () => {
    const r = await call("POST", `/operations-spine/${opId}/evidence`, {
      token: U.compliance.token,
      body: { stageCode: "CLIENTE_KYC", evidenceKind: "BL" } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "EVIDENCE_NOT_EXPECTED");
  });

  test("la misma evidencia no se aporta dos veces", async () => {
    await call("POST", `/operations-spine/${opId}/evidence`, { token: U.compliance.token,
      body: { stageCode: "CLIENTE_KYC", evidenceKind: "KYC" } });
    const otra = await call("POST", `/operations-spine/${opId}/evidence`, {
      token: U.compliance.token, body: { stageCode: "CLIENTE_KYC", evidenceKind: "KYC" } });
    assert.equal(otra.body.error, "ALREADY_PROVIDED");
  });

  test("no se cierra una operación que no está en la última etapa", async () => {
    const r = await call("POST", `/operations-spine/${opId}/close`, { token: U.cfo.token });
    assert.equal(r.body.error, "NOT_IN_FINAL_STAGE");
    assert.equal(r.body.stage, "CLIENTE_KYC");
  });

  test("el panorama marca la operación como trabada y dice qué falta", async () => {
    const r = await call("GET", "/operations-spine/overview", { token: U.director.token });
    const o = r.body.operations.find(x => x.id === opId);
    assert.equal(o.blocked, true);
    assert.ok(o.missing.includes("Consulta en listas restrictivas"));
  });
});

// ─── Expediente con la evidencia incompleta ──────────────────────────────────

test("una operación con una sola etapa completa reporta el porcentaje real", async () => {
  const r = await abrir("director", { operationKind: "TRANSITO",
    clientName: "Tránsito parcial", product: "Fosfato diamónico", quantity: 1200 });
  for (const kind of ["KYC", "LISTA_RESTRICTIVA"]) {
    await call("POST", `/operations-spine/${r.id}/evidence`, { token: U.compliance.token,
      body: { stageCode: "CLIENTE_KYC", evidenceKind: kind } });
  }
  const d = await call("GET", `/operations-spine/${r.id}/dossier`, { token: U.director.token });
  // 2 de 18 obligatorias: el porcentaje no se inventa ni se redondea a cero.
  assert.equal(d.body.mandatory_provided, 2);
  assert.equal(d.body.mandatory_total, 18);
  assert.equal(d.body.progress_pct, 11.1);
});
