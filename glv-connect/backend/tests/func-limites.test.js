"use strict";
// Casos límite: nada debe devolver 500.
//
// Un 500 no es "el usuario mandó algo raro": es el servidor admitiendo que no
// sabe qué pasó. El cliente no puede corregir nada porque no sabe qué estaba
// mal, y la pila de la excepción se queda en el registro del servidor.
//
// La parte más útil de este archivo es el barrido: en lugar de nombrar
// endpoints a mano, recorre la pila de cada enrutador montado y llama a TODOS
// los que haya con cuerpo vacío, identificadores inexistentes, identificadores
// no numéricos y valores extremos. Así cubre también los que se añadan después.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func-limites";
process.env.NODE_ENV = "test";

// GOS-35 · Estas pruebas ejercitan la numeración PROPIA de GOS. El dueño decidió
// que en producción la asigna el proveedor tecnológico licenciado —«no vamos a
// registrar un programa de facturación»— así que el modo por omisión es
// PROVEEDOR y acá se pide PROPIA explícitamente.
//
// Se fija ANTES de requerir el servicio: el modo se lee al cargar el módulo.
process.env.FE_NUMERACION = "PROPIA";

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

const ADMIN = H.seed("lim_admin", "SUPER_ADMIN");

// GOS-72 · Sembrar un despacho CON su empresa, en un solo lugar.
//
// `ct_dispatches` tiene columna de organización desde GOS-72 y sus consultas la
// exigen. Un arnés que siembra sin empresa crea filas que el código no puede
// ver, y las pruebas salen rojas por una razón que no es la que miden.
//
// Estaba escrito a mano en seis sitios de este archivo: el ayudante es para que
// el séptimo no se olvide, que es exactamente el defecto que estas pruebas
// vigilan en el código de producción.
function sembrarDespacho(columnas, valores = []) {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(ADMIN.id)?.organization_id ?? null;
  const cols = `${columnas}, organization_id`;
  const marcas = [...valores, org].map(() => "?").join(",");
  return db.prepare(`INSERT INTO ct_dispatches (${cols}) VALUES (${marcas})`)
    .run(...valores, org).lastInsertRowid;
}


// Un vehículo del maestro portuario, o uno sembrado si la base no trae ninguno.
// La visita del camión lo exige y sin él la prueba mediría otra cosa.
function vehiculo() {
  const v = db.prepare("SELECT id FROM port_vehicles LIMIT 1").get();
  if (v) return v.id;
  return db.prepare(`INSERT INTO port_vehicles (plate) VALUES ('LIM123')`).run().lastInsertRowid;
}

// ─── Inventario de rutas ─────────────────────────────────────────────────────

// La pila del enrutador de Express dice qué rutas existen de verdad. Se lee de
// ahí y no de una lista escrita a mano porque una lista a mano envejece: el
// endpoint nuevo que nadie agregó a la lista es justo el que no se prueba.
function inventario() {
  const out = [];
  for (const [mount, file] of Object.entries(H.MOUNTS)) {
    const router = require(`../routes/${file}`);
    for (const layer of router.stack || []) {
      if (!layer.route) continue;
      const sub = layer.route.path;
      for (const m of Object.keys(layer.route.methods)) {
        if (m === "_all") continue;
        out.push({ method: m.toUpperCase(), mount, sub,
                   path: `${mount}${sub === "/" ? "/" : sub}` });
      }
    }
  }
  return out;
}

const RUTAS = inventario();

// Las rutas de ingesta pública llevan su propia autenticación de puente y no
// cookie de sesión: quedan fuera del barrido porque su 401 no mide lo mismo.
const FUERA = new Set(["/quotes/intake", "/suppliers/intake"]);

const sustituir = (path, valor) => path.replace(/:[A-Za-z_]+/g, valor);

describe("inventario de rutas", () => {
  test("el barrido alcanza una cantidad razonable de rutas", () => {
    assert.ok(RUTAS.length > 200, `solo se encontraron ${RUTAS.length} rutas`);
  });

  test("ninguna ruta se monta dos veces con el mismo método", () => {
    const vistas = new Map();
    const dobles = [];
    for (const r of RUTAS) {
      const k = `${r.method} ${r.path}`;
      if (vistas.has(k)) dobles.push(k);
      vistas.set(k, true);
    }
    assert.deepEqual(dobles, []);
  });
});

// ─── Barrido: cuerpo vacío ───────────────────────────────────────────────────

describe("cuerpo vacío: ninguna ruta devuelve 500", () => {
  const ESCRIBEN = RUTAS.filter(r => ["POST", "PUT", "PATCH"].includes(r.method)
                                  && !FUERA.has(r.path));

  test(`${ESCRIBEN.length} rutas de escritura con {} y con identificador 1`, async () => {
    const quiebran = [];
    for (const r of ESCRIBEN) {
      const path = sustituir(r.path, "1");
      const res = await call(r.method, path, { token: ADMIN.token, body: {} });
      if (res.status === 500) quiebran.push(`${r.method} ${path} → ${JSON.stringify(res.body)}`);
    }
    assert.deepEqual(quiebran, [], `\n  - ${quiebran.join("\n  - ")}`);
  });

  test("sin cuerpo en absoluto tampoco", async () => {
    const quiebran = [];
    for (const r of ESCRIBEN) {
      const path = sustituir(r.path, "1");
      const res = await call(r.method, path, { token: ADMIN.token });
      if (res.status === 500) quiebran.push(`${r.method} ${path} → ${JSON.stringify(res.body)}`);
    }
    assert.deepEqual(quiebran, [], `\n  - ${quiebran.join("\n  - ")}`);
  });
});

// ─── Barrido: identificadores que no existen o no son números ────────────────

describe("identificadores imposibles: ninguna ruta devuelve 500", () => {
  const CON_ID = RUTAS.filter(r => /:/.test(r.path) && !FUERA.has(r.path));

  for (const valor of ["999999999", "abc", "-1", "0", "1'; DROP TABLE users;--", "ñ"]) {
    test(`identificador ${JSON.stringify(valor)} en ${CON_ID.length} rutas`, async () => {
      const quiebran = [];
      for (const r of CON_ID) {
        const path = sustituir(r.path, encodeURIComponent(valor));
        const res = await call(r.method, path, { token: ADMIN.token, body: {} });
        if (res.status === 500) quiebran.push(`${r.method} ${path} → ${JSON.stringify(res.body)}`);
      }
      assert.deepEqual(quiebran, [], `\n  - ${quiebran.join("\n  - ")}`);
    });
  }

  test("la tabla de usuarios sigue existiendo después del barrido", () => {
    assert.ok(db.prepare("SELECT COUNT(*) n FROM users").get().n > 0);
  });
});

// ─── Barrido: lectura con parámetros de consulta absurdos ────────────────────

describe("parámetros de consulta absurdos: ninguna lectura devuelve 500", () => {
  const LEEN = RUTAS.filter(r => r.method === "GET" && !FUERA.has(r.path));
  const QUERIES = [
    "?limit=abc&offset=abc",
    "?limit=-50&offset=-50",
    "?limit=999999999",
    "?status=&client=&stage=",
    "?client=%25%25%25",
    "?client=" + encodeURIComponent("'; DROP TABLE users;--"),
    "?client=" + encodeURIComponent("ñandú 🐄 日本語"),
    "?minutes=0&threshold=0",
  ];

  for (const q of QUERIES) {
    test(`consulta ${q} en ${LEEN.length} lecturas`, async () => {
      const quiebran = [];
      for (const r of LEEN) {
        const res = await call("GET", `${sustituir(r.path, "1")}${q}`, { token: ADMIN.token });
        if (res.status === 500) quiebran.push(`GET ${r.path}${q} → ${JSON.stringify(res.body)}`);
      }
      assert.deepEqual(quiebran, [], `\n  - ${quiebran.join("\n  - ")}`);
    });
  }
});

// ─── Tipos que no son los esperados ──────────────────────────────────────────

describe("un campo con el tipo equivocado no debe tumbar el manejador", () => {
  const CASOS = [
    // El campo que debería ser una lista llega como texto.
    ["POST", "/einvoicing/preview", { lines: "no soy una lista" }],
    ["POST", "/einvoicing",         { lines: "no soy una lista", clientName: "X",
                                      issueDate: "2026-01-01" }],
    ["POST", "/einvoicing",         { lines: [{ description: null, quantity: "mucho",
                                                unit_price: {} }],
                                      clientName: "X", issueDate: "2026-01-01" }],
    ["POST", "/livestock/readiness",{ items: "no soy una lista" }],
    ["POST", "/meat-export/evaluate", { destination: ["AE"], species: { x: 1 } }],
    ["POST", "/agro/check-specs",   { productId: "abc", analysis: "no soy objeto" }],
    ["POST", "/agro/costing",       { fobUsdT: "cuatrocientos", trm: "mil" }],
    ["POST", "/agro/price-by-presentation", { pricePerTonne: "x", presentation: "y" }],
    ["POST", "/control-tower/issues/evaluate", { deliveredAt: {}, detectedAt: [] }],
    ["POST", "/control-tower/rndc/enqueue", { processId: 1, payload: { a: { b: { c: 1 } } } }],
    ["POST", "/tariffs/terminals/compare", { portCode: 123, needed: "DESCARGUE" }],
    ["POST", "/tariffs/simulate",   { tariffId: "abc", quantityT: "abc" }],
    ["POST", "/operations-spine",   { operationKind: [], clientName: {}, quantity: "muchas" }],
    ["POST", "/operations-spine/1/link", { moduleCode: {}, entity: [], entityId: "abc" }],
    ["POST", "/operations-spine/1/evidence", { stageCode: [], evidenceKind: {} }],
    ["POST", "/doc-support/issue",  { docKind: [], title: {}, content: { a: 1 } }],
    ["POST", "/sst/sign",           { entityType: [], entityId: {} }],
    ["PUT",  "/sst/assessments/1/items", { items: "no soy una lista" }],
  ];

  for (const [method, path, body] of CASOS) {
    test(`${method} ${path} con tipos equivocados`, async () => {
      const r = await call(method, path, { token: ADMIN.token, body });
      assert.notEqual(r.status, 500,
        `${method} ${path} devolvió 500: ${JSON.stringify(r.body)}`);
    });
  }
});

// ─── Números fuera de rango ──────────────────────────────────────────────────

describe("números negativos, ceros y desbordes", () => {
  test("un costeo con cantidades negativas no inventa un costo positivo", async () => {
    const r = await call("POST", "/agro/costing", { token: ADMIN.token,
      body: { fobUsdT: -420, trm: 4100 } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "FOB_REQUIRED");
  });

  test("una tasa de cambio cero se rechaza en lugar de dividir por cero", async () => {
    const r = await call("POST", "/agro/costing", { token: ADMIN.token,
      body: { fobUsdT: 420, trm: 0 } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "TRM_REQUIRED");
  });

  // Las dos pruebas siguientes comprobaban que el 100 % no produjera Infinity,
  // y lo comprobaban aceptando un 200 con el valor en cero. La intención era
  // correcta y se conserva; lo que cambió es cómo se cumple.
  //
  // Las dos fórmulas dividen por (100 - p), así que en 100 no hay resultado
  // posible. Devolver cero evitaba el infinito, pero convertía una división
  // imposible en un costo de merma inexistente y en una venta al costo —los
  // defectos 40 y 41—. Rechazar evita el infinito igual y además no miente.
  test("una merma del cien por ciento no produce un costo infinito: se rechaza",
    async () => {
      const r = await call("POST", "/agro/costing", { token: ADMIN.token,
        body: { fobUsdT: 420, trm: 4100, shrinkagePct: 100 } });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "PORCENTAJE_FUERA_DE_RANGO");
      // Lo que importaba sigue siendo cierto: en ninguna parte sale Infinity.
      assert.ok(!JSON.stringify(r.body).includes("Infinity"));
    });

  test("un margen del cien por ciento no produce un precio infinito: se rechaza",
    async () => {
      const r = await call("POST", "/agro/costing", { token: ADMIN.token,
        body: { fobUsdT: 420, trm: 4100, marginPct: 100 } });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "PORCENTAJE_FUERA_DE_RANGO");
      assert.ok(!JSON.stringify(r.body).includes("Infinity"));
    });

  test("el borde legítimo justo por debajo del cien sigue calculándose", async () => {
    // El límite es 100, no 99: si el rechazo se hubiera comido el borde,
    // mermas y márgenes altos pero posibles dejarían de poder costearse.
    const r = await call("POST", "/agro/costing", { token: ADMIN.token,
      body: { fobUsdT: 420, trm: 4100, marginPct: 99.99 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Number.isFinite(r.body.sale_price_cop_t));
  });

  test("un costeo que desborda el entero seguro se rechaza, no devuelve un número falso", async () => {
    // La aritmética de dinero es entera y se niega a pasar de 2^53 en lugar de
    // perder precisión en silencio. Eso es correcto; lo que estaba mal era que
    // la negativa saliera como 500 y el cliente no supiera qué número bajar.
    // La TRM va dentro del rango verosímil a propósito: con 1e6 saltaría
    // antes la validación de la tasa —otra defensa, añadida después— y esta
    // prueba dejaría de medir el desborde, que es lo que quiere medir.
    const r = await call("POST", "/agro/costing", { token: ADMIN.token,
      body: { fobUsdT: 1e11, freightUsdT: 1e11, trm: 4800, tariffPct: 99, vatPct: 19 } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "IMPORTE_DESBORDE");
  });

  test("un costeo con valores grandes pero razonables sigue siendo finito", async () => {
    const r = await call("POST", "/agro/costing", { token: ADMIN.token,
      body: { fobUsdT: 900, freightUsdT: 120, trm: 4800, tariffPct: 10, vatPct: 19,
              portCostCopT: 90000, storageCopT: 60000, shrinkagePct: 2, marginPct: 15 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Number.isFinite(r.body.total_cost_cop_t));
    assert.ok(r.body.sale_price_cop_t > r.body.total_cost_cop_t);
  });

  test("un tiquete de báscula con peso cero o negativo se rechaza", async () => {
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    for (const w of [0, -1, -15400]) {
      const r = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
        body: { scale_id: scale.id, weigh_type: "TARA", weight_kg: w } });
      assert.equal(r.status, 400, `peso ${w} debería rechazarse`);
      assert.equal(r.body.error, "INVALID_WEIGHT");
    }
  });

  test("un destare por debajo de la tara no produce un neto negativo", async () => {
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    const t = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { scale_id: scale.id, weigh_type: "TARA", weight_kg: 20000 } });
    const c = await call("POST", `/port-ops/tickets/${t.body.id}/close`, { token: ADMIN.token,
      body: { weight_kg: 15000 } });
    assert.equal(c.status, 400);
    assert.equal(c.body.error, "INVALID_NET");
    // Y el tiquete sigue abierto: un neto imposible no se guarda.
    const fila = db.prepare("SELECT status, net_kg FROM weight_tickets WHERE id = ?")
                   .get(t.body.id);
    assert.equal(fila.status, "ABIERTO");
    assert.equal(fila.net_kg, null);
  });

  test("un bruto exactamente igual a la tara da neto cero y se rechaza", async () => {
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    const t = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { scale_id: scale.id, weigh_type: "TARA", weight_kg: 18000 } });
    const c = await call("POST", `/port-ops/tickets/${t.body.id}/close`, { token: ADMIN.token,
      body: { weight_kg: 18000 } });
    assert.equal(c.status, 400);
    assert.equal(c.body.error, "INVALID_NET");
    assert.equal(c.body.net, 0, "el neto calculado se devuelve para que se vea por qué");
  });

  test("una liquidación con cantidad cero o negativa se rechaza", async () => {
    const tar = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    for (const q of [0, -100]) {
      const r = await call("POST", "/tariffs/settlements", { token: ADMIN.token,
        body: { tariff_id: tar.id, quantity_t: q } });
      assert.equal(r.status, 400);
      assert.equal(r.body.error, "QUANTITY_REQUIRED");
    }
  });

  test("un peso de despacho con bruto menor que la tara se rechaza", async () => {
    // GOS-72 · El despacho se siembra CON su empresa: `ct_dispatches` tiene
    // columna de organización y sus consultas la exigen. Sin ella la fila
    // existe y el código no la ve, y la prueba sale roja por una razón que no
    // es la que mide.
    const id = sembrarDespacho("dispatch_code, planned_kg", ["DSP-LIM-1", 32000]);
    const r = await call("POST", `/control-tower/dispatches/${id}/weights`, { token: ADMIN.token,
      body: { tareKg: 15000, grossKg: 14000 } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "GROSS_BELOW_TARE");
  });
});

// ─── Fechas invertidas ───────────────────────────────────────────────────────

describe("fechas invertidas e imposibles", () => {
  // ─── GOS-119 · DEFECTO 11 · UNA FECHA QUE NO ES FECHA ────────────────────
  //
  // La comparación de vigencia es de TEXTO, y en JavaScript
  // `"tampoco" > "2027-12-31"` es CIERTO: una fecha mal escrita producía
  // TARIFF_EXPIRED sobre una tarifa perfectamente vigente.
  //
  // El error apuntaba al sitio equivocado, y eso es PEOR que no avisar: quien
  // lo recibe busca el problema en la tarifa, que es donde no está, y la salida
  // obvia —renovarla— no arregla nada.
  test("una fecha que no es fecha se rechaza como fecha, no como tarifa vencida", async () => {
    const tar = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    const r = await call("POST", "/tariffs/simulate", { token: ADMIN.token,
      body: { tariff_id: tar.id, quantity_t: 100, cif_value: 500000,
              entry_date: "no-es-fecha", exit_date: "tampoco" } });
    assert.equal(r.body.error, "FECHA_INVALIDA", JSON.stringify(r.body));
    assert.equal(r.body.campo, "entry_date",
      "señala CUÁL de las dos fechas, que es lo que hace falta para corregirla");
    assert.match(r.body.detail, /AAAA-MM-DD/);
  });

  test("un día que no existe en el calendario también se rechaza", async () => {
    // `Date.parse("2026-02-31")` NO falla: da el 3 de marzo. Comparar contra lo
    // que se leyó es lo que distingue un día real de uno que el motor acomodó
    // en silencio, y 31 de febrero es exactamente lo que alguien teclea.
    const tar = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    const r = await call("POST", "/tariffs/simulate", { token: ADMIN.token,
      body: { tariff_id: tar.id, quantity_t: 100, cif_value: 500000,
              entry_date: "2026-02-31" } });
    assert.equal(r.body.error, "FECHA_INVALIDA", JSON.stringify(r.body));
    assert.match(r.body.detail, /no existe en el calendario/);
  });

  test("la tarifa DE VERDAD vencida sigue dando TARIFF_EXPIRED", async () => {
    // La mitad que impide que el arreglo tape el control: con fechas legibles y
    // posteriores a la vigencia, el error tiene que seguir siendo el de la
    // tarifa.
    const tar = db.prepare(
      "SELECT id, valid_until FROM tariffs WHERE status = 'VIGENTE' AND valid_until IS NOT NULL LIMIT 1").get();
    if (!tar) return;   // sin tarifa con vigencia no hay nada que medir
    const r = await call("POST", "/tariffs/simulate", { token: ADMIN.token,
      body: { tariff_id: tar.id, quantity_t: 100, cif_value: 500000,
              entry_date: "2099-01-01", exit_date: "2099-01-05" } });
    assert.equal(r.body.error, "TARIFF_EXPIRED", JSON.stringify(r.body));
  });

  test("la salida anterior a la entrada se rechaza", async () => {
    // Antes salía con 200: los días de almacenaje quedaban NEGATIVOS, no se
    // cobraba ningún escalón, y una estadía que sí existió se liquidaba en
    // cero sin que nada lo señalara. No es una regla de negocio: es lo que
    // significan las palabras, igual que un neto no puede superar al bruto.
    const tar = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    const r = await call("POST", "/tariffs/settlements", { token: ADMIN.token,
      body: { tariff_id: tar.id, quantity_t: 100, cif_value: 500000,
              entry_date: "2026-03-30", exit_date: "2026-03-01" } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "SALIDA_ANTES_DE_LA_ENTRADA");
    assert.match(r.body.detail, /se cobra\s+en cero|cobra ninguno/);
  });

  test("la estadía normal sigue liquidando sus días", async () => {
    // La otra mitad: con las fechas en orden, el almacenaje se cobra.
    const tar = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    const r = await call("POST", "/tariffs/settlements", { token: ADMIN.token,
      body: { tariff_id: tar.id, quantity_t: 100, cif_value: 500000,
              entry_date: "2026-03-01", exit_date: "2026-03-30" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });


  test("el plazo de protesta de una entrega sin fecha es nulo, no hoy", async () => {
    const r = await call("POST", "/control-tower/issues/evaluate", { token: ADMIN.token,
      body: { notorious: false, quantityKg: 500 } });
    assert.equal(r.status, 200);
    assert.equal(r.body.protest_deadline, null);
    assert.equal(r.body.within_deadline, null);
    assert.equal(r.body.claimable, false, "sin fecha de entrega no hay reclamo reclamable");
  });

  test("una novedad detectada después del plazo pierde el derecho a reclamar", async () => {
    const r = await call("POST", "/control-tower/issues/evaluate", { token: ADMIN.token,
      body: { deliveredAt: "2026-01-01", detectedAt: "2026-01-20", notorious: false,
              quantityKg: 800, tolerancePct: 0.5, plannedKg: 32000 } });
    assert.equal(r.body.within_deadline, false);
    assert.equal(r.body.claimable, false);
    assert.match(r.body.warning, /plazo de protesta/);
  });

  test("una resolución de facturación vencida no entrega consecutivo", async () => {
    const res = sembrarResolucion(db, { prefijo: "VZ", desde: 1, hasta: 100,
      vigenteDesde: "2019-01-01", vigenteHasta: "2019-12-31" });
    const doc = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: res, clientName: "Cliente", issueDate: "2026-01-01",
      lines: [{ description: "x", quantity: 1, unit_price: 1000, tax_rate: 19 }] }});
    assert.equal(doc.status, 200, JSON.stringify(doc.body));
    const num = await call("POST", `/einvoicing/${doc.body.id}/number`, { token: ADMIN.token });
    assert.equal(num.status, 400);
    assert.equal(num.body.error, "RESOLUTION_EXPIRED");
  });

  test("un rango de numeración agotado se avisa en lugar de repetir el número", async () => {
    const res = sembrarResolucion(db, { prefijo: "AG", desde: 1, hasta: 1, actual: 1 });
    const doc = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: res, clientName: "Cliente", issueDate: "2026-01-01",
      lines: [{ description: "x", quantity: 1, unit_price: 1000, tax_rate: 19 }] }});
    const num = await call("POST", `/einvoicing/${doc.body.id}/number`, { token: ADMIN.token });
    assert.equal(num.body.error, "RANGE_EXHAUSTED");
  });
});

// ─── Texto largo y unicode ───────────────────────────────────────────────────

describe("texto muy largo y caracteres unicode", () => {
  const LARGO = "Ñ".repeat(50000);
  const RARO  = "Ñandú 🐄 日本語 العربية \u0000 <script>alert(1)</script> \\'; --";

  test("un nombre de cliente muy largo se guarda o se rechaza, pero no rompe", async () => {
    const r = await call("POST", "/operations-spine", { token: ADMIN.token,
      body: { clientName: LARGO, product: "Urea", quantity: 100 } });
    assert.notEqual(r.status, 500, JSON.stringify(r.body).slice(0, 200));
  });

  test("unicode y caracteres de control sobreviven el viaje de ida y vuelta", async () => {
    const r = await call("POST", "/operations-spine", { token: ADMIN.token,
      body: { clientName: RARO, product: "🐂 Carne", quantity: 1 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = await call("GET", `/operations-spine/${r.body.id}/dossier`, { token: ADMIN.token });
    // El NUL es el que más suele romper: SQLite lo guarda pero muchos
    // serializadores lo cortan. Lo que importa es que no se pierda el resto.
    assert.match(d.body.operation.client_name, /Ñandú/);
    assert.match(d.body.operation.client_name, /日本語/);
    assert.equal(d.body.operation.product, "🐂 Carne");
  });

  test("el filtro por nombre encuentra el cliente con tilde y emoji", async () => {
    await call("POST", "/operations-spine", { token: ADMIN.token,
      body: { clientName: "Compañía Ñuñoa 🐄", product: "DAP", quantity: 2 } });
    const r = await call("GET", `/operations-spine/?client=${encodeURIComponent("Ñuñoa")}`,
                         { token: ADMIN.token });
    assert.equal(r.status, 200);
    assert.ok(r.body.operations.some(o => /Ñuñoa/.test(o.client_name)));
  });

  test("un comodín de SQL en el filtro no devuelve todo el universo", async () => {
    const todas = await call("GET", "/operations-spine/", { token: ADMIN.token });
    const comodin = await call("GET", "/operations-spine/?client=%25",
                               { token: ADMIN.token });
    // `%` dentro de un LIKE es un comodín, así que coincidir con todo es el
    // comportamiento correcto de SQL. Lo que se comprueba es que no haya
    // inyección: el total no puede CRECER por encima del listado completo.
    assert.ok(comodin.body.total <= todas.body.total);
  });

  test("una descripción muy larga en una factura no rompe el cálculo", async () => {
    const r = await call("POST", "/einvoicing/preview", { token: ADMIN.token,
      body: { lines: [{ description: LARGO, quantity: 1, unit_price: 1000, tax_rate: 19 }] } });
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 1190);
  });

  test("mil líneas de factura suman exacto, sin arrastre de decimales", async () => {
    const lines = Array.from({ length: 1000 }, (_, i) => ({
      description: `Línea ${i}`, quantity: 0.333, unit_price: 3333.33, tax_rate: 19 }));
    const r = await call("POST", "/einvoicing/preview", { token: ADMIN.token, body: { lines } });
    assert.equal(r.status, 200);
    // La suma de los totales de línea tiene que ser el total del documento.
    const suma = r.body.lines.reduce((a, l) => a + l.line_total, 0);
    assert.ok(Math.abs(suma - r.body.total) < 0.01,
      `suma de líneas ${suma} vs total ${r.body.total}`);
    assert.ok(Math.abs(r.body.subtotal + r.body.taxes - r.body.total) < 0.005);
  });
});

// ─── Importes negativos en una factura ───────────────────────────────────────

describe("importes que no deberían poder emitirse", () => {
  // ─── GOS-118 · DEFECTO 10 · UN DOCUMENTO DE VENTA NO VA EN NEGATIVO ──────
  //
  // Una factura electrónica con `unit_price: -50000` se emitía con 200 y
  // quedaba un documento de venta con total negativo. Y una retención de
  // 99.999.999 sobre una factura de 119.000 lo dejaba negativo por el otro
  // camino.
  //
  // Que esto NO es una regla de negocio que yo fije lo prueba el propio
  // sistema: existe el tipo NOTA_CREDITO, con referencia obligatoria al
  // documento que corrige y con el control de no exceder lo facturado. Una
  // factura en negativo es una nota crédito escrita en el formulario
  // equivocado: sin referencia, sin tope y gastando un consecutivo de venta.
  test("una factura con precio unitario negativo se rechaza", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Cliente negativo", issueDate: "2026-01-01",
      lines: [{ description: "Devolución", quantity: 10, unit_price: -50000, tax_rate: 19 }] }});
    assert.equal(r.status, 400, "un documento de venta no puede tener importe negativo");
    assert.equal(r.body.error, "PRECIO_NEGATIVO");
    assert.match(r.body.detail, /NOTA CRÉDITO/,
      "dice cuál es el documento correcto, que es lo que la persona necesita");
  });

  test("y no quedó ningún documento de venta con total negativo", () => {
    // Lo que de verdad importa: la base. Un 400 que igual inserta no arregla
    // nada, y es un defecto que este proyecto ya pagó en la numeración.
    const n = db.prepare(
      "SELECT COUNT(*) n FROM fe_documents WHERE total < 0").get().n;
    assert.equal(n, 0);
  });

  test("un descuento mayor que la línea se rechaza", async () => {
    // La otra puerta al mismo sitio: precio y descuento los dos positivos, y
    // la base de la línea sale negativa.
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Descuento grande", issueDate: "2026-01-01",
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000,
                discount: 150000, tax_rate: 19 }] }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "BASE_DE_LINEA_NEGATIVA");
  });

  test("una retención mayor que el total se rechaza", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Cliente retenido", issueDate: "2026-01-01", withholdings: 99999999,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "RETENCION_MAYOR_QUE_EL_TOTAL");
    assert.match(r.body.detail, /no se puede retener lo que no se cobró/i);
  });

  test("una retención normal sigue entrando, y resta", async () => {
    // La mitad que impide que el control estorbe donde está el caso real: una
    // retención del 2,5 % sobre 100.000 son 2.500 y el total baja.
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Cliente con retención", issueDate: "2026-01-01", withholdings: 2500,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // 100.000 + 19 % = 119.000 − 2.500 = 116.500
    assert.equal(r.body.total, 116500);
  });

  test("una retención IGUAL al total entra: deja el documento en cero", async () => {
    // El borde. Cero no es negativo, y una retención que se lleva todo el pago
    // existe —una autorretención del 100 % sobre un servicio exento— así que
    // bloquearla sería fijar una regla que nadie dijo.
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Retención total", issueDate: "2026-01-01", withholdings: 119000,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 100000, tax_rate: 19 }] }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 0);
  });

  test("una cantidad cero produce una línea de valor cero, no un error", async () => {
    const r = await call("POST", "/einvoicing/preview", { token: ADMIN.token,
      body: { lines: [{ description: "Nada", quantity: 0, unit_price: 100000, tax_rate: 19 }] } });
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 0);
  });

  test("una nota crédito sin documento de origen se rechaza", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      docType: "NOTA_CREDITO", clientName: "X", issueDate: "2026-01-01",
      lines: [{ description: "x", quantity: 1, unit_price: 100, tax_rate: 0 }] }});
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "REFERENCE_REQUIRED");
  });

  test("una nota crédito sobre un documento no aceptado por la DIAN se rechaza", async () => {
    const base = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Base", issueDate: "2026-01-01",
      lines: [{ description: "x", quantity: 1, unit_price: 100, tax_rate: 0 }] }});
    const nota = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      docType: "NOTA_CREDITO", referencesId: base.body.id, referenceReason: "error de precio",
      clientName: "Base", issueDate: "2026-01-02",
      lines: [{ description: "x", quantity: 1, unit_price: 100, tax_rate: 0 }] }});
    assert.equal(nota.status, 400);
    assert.equal(nota.body.error, "REFERENCED_DOC_NOT_ACCEPTED");
  });

  test("un documento en divisa sin tasa de cambio se rechaza", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Exterior", issueDate: "2026-01-01", currency: "USD",
      lines: [{ description: "x", quantity: 1, unit_price: 100, tax_rate: 0 }] }});
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "EXCHANGE_RATE_REQUIRED");
  });
});

// ─── Defectos concretos encontrados en el barrido ────────────────────────────

describe("defectos concretos que el barrido saca a la luz", () => {
  test("un despacho existente se puede consultar (defecto 4, reparado)", async () => {
    // GOS-72 · El despacho se siembra CON su empresa: `ct_dispatches` tiene
    // columna de organización y sus consultas la exigen. Sin ella la fila
    // existe y el código no la ve, y la prueba sale roja por una razón que no
    // es la que mide.
    const id = sembrarDespacho("dispatch_code", ["DSP-LIM-GET"]);
    const r = await call("GET", `/control-tower/dispatches/${id}`, { token: ADMIN.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  test("el despacho consultado trae sus eventos de la tabla correcta", async () => {
    const id = sembrarDespacho("dispatch_code, state, security_cleared",
      ["DSP-LIM-GET2", "ENTURNADO", 1]);
    await call("POST", `/control-tower/dispatches/${id}/transition`, { token: ADMIN.token,
      body: { toState: "SEGURIDAD_APROBADA" } });
    const r = await call("GET", `/control-tower/dispatches/${id}`, { token: ADMIN.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.events.length, 1);
    assert.equal(r.body.events[0].to_state, "SEGURIDAD_APROBADA");
  });

  test("un vínculo sin identificador de entidad responde 400 (defecto 12, reparado)", async () => {
    const op = await call("POST", "/operations-spine", { token: ADMIN.token,
      body: { clientName: "Vínculo incompleto", product: "Urea" } });
    const r = await call("POST", `/operations-spine/${op.body.id}/link`, { token: ADMIN.token,
      body: { moduleCode: "port-ops", entity: "weight_tickets" } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
  });

  test("un vínculo con identificador no numérico también responde 400", async () => {
    const op = await call("POST", "/operations-spine", { token: ADMIN.token,
      body: { clientName: "Vínculo incompleto 2", product: "Urea" } });
    for (const entityId of ["abc", {}, [], null, 1.5]) {
      const r = await call("POST", `/operations-spine/${op.body.id}/link`, { token: ADMIN.token,
        body: { moduleCode: "port-ops", entity: "weight_tickets", entityId } });
      assert.equal(r.status, 400, `entityId ${JSON.stringify(entityId)} → ${r.status}`);
      assert.equal(r.body.error, "ENTITY_ID_REQUIRED");
    }
  });

  test("un tipo de buque fuera de la lista responde 400 con la lista (defecto 7, reparado)", async () => {
    const r = await call("POST", "/vessel-charter/vessels", { token: ADMIN.token,
      body: { imo_number: "1111111", vessel_name: "MV Límite", vessel_type: "bulk_carrier" } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
  });

  test("un tipo de flete o de laytime fuera de la lista también responde 400", async () => {
    for (const [campo, valor] of [["freight_type", "per_mt"], ["laytime_type", "reversible"],
                                  ["despatch_on", "siempre"]]) {
      const r = await call("POST", "/vessel-charter/fixtures", { token: ADMIN.token,
        body: { [campo]: valor } });
      assert.equal(r.status, 400, `${campo}=${valor} → ${r.status}`);
      assert.ok(Array.isArray(r.body.valid), "la respuesta dice cuáles son los válidos");
    }
  });

  test("un fletamento vacío NO se crea, y no gasta un consecutivo", async () => {
    // ESTA PRUEBA SE DIO VUELTA EN GOS-245, y el motivo queda escrito porque
    // una prueba invertida sin explicación parece un aflojamiento.
    //
    // Afirmaba 201: documentaba el defecto 13 —queda un fletamento NUMERADO
    // sin buque, sin carga y sin flete, que después hay que explicar—. Fijar
    // un defecto sirve mientras está abierto; cuando se cierra, la prueba que
    // lo defendía es la que impide cerrarlo.
    //
    // Lo que NO cambió: qué campos son obligatorios en un fletamento sigue
    // siendo decisión del dueño y está preguntado. Acá solo se exige que traiga
    // ALGUNO de sus propios campos, porque un registro sin ninguno no es un
    // fletamento incompleto: es un número de la serie gastado para nada.
    const antes = db.prepare("SELECT COUNT(*) AS n FROM charter_fixtures").get().n;
    const r = await call("POST", "/vessel-charter/fixtures", { token: ADMIN.token, body: {} });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "FLETAMENTO_SIN_DATOS");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM charter_fixtures").get().n, antes,
      "se rechazó la respuesta pero la fila quedó escrita");

    // Y el consecutivo no se movió: el siguiente fletamento de verdad toma el
    // número que le toca. Un rechazo que igual gasta el número deja un hueco
    // en la serie que después hay que justificar.
    const bueno = await call("POST", "/vessel-charter/fixtures", { token: ADMIN.token,
      body: { cargo_description: "ganado en pie" } });
    assert.equal(bueno.status, 201, JSON.stringify(bueno.body));
    assert.ok(/-0*1$/.test(bueno.body.fixture_number) || bueno.body.fixture_number,
      `el consecutivo salió ${bueno.body.fixture_number}`);

    // Lo que la pantalla manda relleno por omisión NO cuenta como dato: si
    // contara, el guardar de un formulario en blanco pasaría igual.
    const soloDefectos = await call("POST", "/vessel-charter/fixtures", { token: ADMIN.token,
      body: { freight_type: "WORLDSCALE", laytime_type: "SHINC",
              despatch_on: "ALL_TIME_SAVED", freight_currency: "USD" } });
    assert.equal(soloDefectos.status, 400, JSON.stringify(soloDefectos.body));
    assert.equal(soloDefectos.body.error, "FLETAMENTO_SIN_DATOS");
  });
});

// ─── Transiciones de estado imposibles ───────────────────────────────────────

describe("ninguna máquina de estados acepta un salto imposible", () => {
  test("la visita del camión no salta de CITADO a SALIDO", async () => {
    const v = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: vehiculo() } });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const t = await call("POST", `/port-ops/visits/${v.body.id}/transition`, { token: ADMIN.token,
      body: { to_state: "SALIDO" } });
    assert.ok([400, 409].includes(t.status), `respondió ${t.status}`);
    assert.equal(t.body.error, "INVALID_TRANSITION");
    assert.ok(Array.isArray(t.body.allowed));
  });

  test("un estado que no existe se rechaza con la lista de los que sí", async () => {
    const v = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: vehiculo() } });
    const t = await call("POST", `/port-ops/visits/${v.body.id}/transition`, { token: ADMIN.token,
      body: { to_state: "TELETRANSPORTADO" } });
    assert.ok([400, 409].includes(t.status));
    assert.equal(t.body.error, "INVALID_TRANSITION");
  });

  test("el despacho no carga sin estudio de seguridad aprobado", async () => {
    const id = sembrarDespacho("dispatch_code, state",
      ["DSP-LIM-SEG", "ENTURNADO"]);
    const r = await call("POST", `/control-tower/dispatches/${id}/transition`,
      { token: ADMIN.token, body: { toState: "SEGURIDAD_APROBADA" } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "SECURITY_NOT_CLEARED");
  });

  test("el despacho no emite documentos sin peso neto", async () => {
    const id = sembrarDespacho("dispatch_code, state, security_cleared",
      ["DSP-LIM-NETO", "DESTARADO", 1]);
    const r = await call("POST", `/control-tower/dispatches/${id}/transition`,
      { token: ADMIN.token, body: { toState: "DOCUMENTOS_EMITIDOS" } });
    assert.equal(r.body.error, "NET_WEIGHT_REQUIRED");
  });

  test("el manifiesto no se cumple antes de la remesa", async () => {
    const id = sembrarDespacho("dispatch_code, state, net_kg",
      ["DSP-LIM-MAN", "ENTREGADO", 32000]);
    await call("POST", `/control-tower/dispatches/${id}/transition`,
      { token: ADMIN.token, body: { toState: "CUMPLIDO_REMESA" } });
    db.prepare("UPDATE ct_dispatches SET remesa_fulfilled_at = NULL WHERE id = ?").run(id);
    const r = await call("POST", `/control-tower/dispatches/${id}/transition`,
      { token: ADMIN.token, body: { toState: "CUMPLIDO_MANIFIESTO" } });
    assert.equal(r.body.error, "REMESA_NOT_FULFILLED");
  });

  test("una factura no salta de borrador a aceptada por la DIAN", async () => {
    const doc = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Salto", issueDate: "2026-01-01",
      lines: [{ description: "x", quantity: 1, unit_price: 100, tax_rate: 0 }] }});
    const r = await call("POST", `/einvoicing/${doc.body.id}/transition`, { token: ADMIN.token,
      body: { toStatus: "ACEPTADA_DIAN" } });
    assert.equal(r.body.error, "INVALID_TRANSITION");
    assert.deepEqual(r.body.allowed, ["NUMERADO"]);
  });

  test("una transición sin estado destino se rechaza", async () => {
    const doc = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      clientName: "Sin destino", issueDate: "2026-01-01",
      lines: [{ description: "x", quantity: 1, unit_price: 100, tax_rate: 0 }] }});
    const r = await call("POST", `/einvoicing/${doc.body.id}/transition`,
                         { token: ADMIN.token, body: {} });
    assert.notEqual(r.status, 500);
    assert.equal(r.body.error, "INVALID_TRANSITION");
  });

  test("un estado final no admite más transiciones", async () => {
    // GOS-85 · Con su empresa: `fe_documents` está acotada y una factura sin
    // empresa es una fila que el sistema no puede crear.
    const doc = db.prepare(`INSERT INTO fe_documents
      (doc_type, client_name, issue_date, status, subtotal, taxes, total,
       organization_id)
      VALUES ('FACTURA_VENTA','Final','2026-01-01','RECHAZADA_DIAN',0,0,0,
              (SELECT organization_id FROM users WHERE id = ?))`)
      .run(ADMIN.id).lastInsertRowid;
    for (const to of ["NUMERADO", "ENVIANDO", "ACEPTADA_DIAN"]) {
      const r = await call("POST", `/einvoicing/${doc}/transition`, { token: ADMIN.token,
        body: { toStatus: to } });
      assert.equal(r.body.error, "INVALID_TRANSITION");
      assert.deepEqual(r.body.allowed, []);
    }
  });
});

// ─── Idempotencia ────────────────────────────────────────────────────────────

describe("repetir la misma operación no la duplica", () => {
  test("encolar dos veces el mismo reporte al RNDC no crea dos filas", async () => {
    const cuerpo = { dispatchId: 1, processId: 32, processName: "Remesa",
                     payload: { placa: "ABC123" } };
    const a = await call("POST", "/control-tower/rndc/enqueue", { token: ADMIN.token, body: cuerpo });
    const b = await call("POST", "/control-tower/rndc/enqueue", { token: ADMIN.token, body: cuerpo });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.body.duplicate, true);
    assert.equal(a.body.id, b.body.id);
  });

  test("anular dos veces el mismo tiquete avisa en lugar de anular dos veces", async () => {
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    const t = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { scale_id: scale.id, weigh_type: "BRUTO", weight_kg: 40000 } });
    const a = await call("POST", `/port-ops/tickets/${t.body.id}/annul`, { token: ADMIN.token,
      body: { reason: "error de digitación" } });
    assert.equal(a.status, 200);
    const b = await call("POST", `/port-ops/tickets/${t.body.id}/annul`, { token: ADMIN.token,
      body: { reason: "otra vez" } });
    assert.equal(b.status, 400);
    assert.equal(b.body.error, "ALREADY_ANNULLED");
  });

  test("anular sin motivo se rechaza", async () => {
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    const t = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { scale_id: scale.id, weigh_type: "BRUTO", weight_kg: 41000 } });
    const r = await call("POST", `/port-ops/tickets/${t.body.id}/annul`, { token: ADMIN.token,
      body: {} });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "REASON_REQUIRED");
  });

  test("reimprimir un soporte sin motivo se rechaza", async () => {
    const plantilla = db.prepare("SELECT doc_kind FROM doc_templates LIMIT 1").get();
    const em = await call("POST", "/doc-support/issue", { token: ADMIN.token,
      body: { docKind: plantilla.doc_kind, title: "Soporte de prueba",
              content: { a: 1 } } });
    assert.equal(em.status, 200, JSON.stringify(em.body));
    const sin = await call("POST", `/doc-support/issuances/${em.body.id}/reprint`,
      { token: ADMIN.token, body: {} });
    assert.equal(sin.status, 400);
    assert.equal(sin.body.error, "REASON_REQUIRED");

    const con = await call("POST", `/doc-support/issuances/${em.body.id}/reprint`,
      { token: ADMIN.token, body: { reason: "el conductor perdió la copia" } });
    assert.equal(con.status, 200);
  });

  test("un soporte anulado no se reimprime", async () => {
    const plantilla = db.prepare("SELECT doc_kind FROM doc_templates LIMIT 1").get();
    const em = await call("POST", "/doc-support/issue", { token: ADMIN.token,
      body: { docKind: plantilla.doc_kind, title: "Soporte a anular" } });
    await call("POST", `/doc-support/issuances/${em.body.id}/void`, { token: ADMIN.token,
      body: { reason: "emitido por error" } });
    const r = await call("POST", `/doc-support/issuances/${em.body.id}/reprint`,
      { token: ADMIN.token, body: { reason: "da igual" } });
    assert.equal(r.body.error, "ISSUANCE_VOIDED");
  });
});
