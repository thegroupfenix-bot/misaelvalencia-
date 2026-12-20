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
const { sembrarResolucion } = require("./helpers/resolucion");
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
  // GOS-133 · La resolución nace CON empresa titular, como en producción: la
  // DIAN la expide a un NIT. La siembra vive en un solo sitio desde GOS-133,
  // porque nueve archivos la insertaban sin titular y todos se equivocaban
  // igual.
  return sembrarResolucion(db, { prefijo, desde: 1, hasta: 100000 });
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

  // ─── GOS-113 · ESTA OMISIÓN ERA UNA ASPIRACIÓN DESCARTADA ────────────────
  //
  // El salto decía «defecto 48 de la segunda pasada» y la comprobación exigía
  // que dos envíos de CONTENIDO idéntico devolvieran el mismo documento.
  //
  // Eso se midió y se DESCARTÓ al cerrar el defecto 48, con motivo escrito:
  // dos ventas idénticas el mismo día son legítimas —el mismo producto, al
  // mismo cliente, por la misma cantidad— y deduplicar por contenido las
  // fundiría en una. Veintiséis pruebas lo delataron entonces.
  //
  // La forma que SÍ se implementó es una clave que el formulario genera una
  // vez y reenvía en cada intento. Así que el salto dejó de nombrar un defecto
  // abierto y pasó a nombrar un camino que nadie va a tomar, y un salto así no
  // se levanta nunca: se queda ahí pareciendo deuda.
  //
  // Encendida, afirmando la decisión real, con sus DOS mitades.
  test("dos envíos del MISMO formulario devuelven el mismo documento", async () => {
      const clave = "form-doble-clic-" + Date.now();
      const a = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ clientName: "Idempotente SAS", idempotencyKey: clave }) });
      const b = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ clientName: "Idempotente SAS", idempotencyKey: clave }) });
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal(b.body.id, a.body.id,
        "el segundo envío del mismo formulario no crea otro documento");
      assert.equal(b.body.deduplicated, true, "y lo dice, en vez de callarlo");
    });

  test("dos ventas IDÉNTICAS sin clave son dos documentos, y eso es correcto", async () => {
      // La otra mitad, y la que explica por qué no se deduplica por contenido:
      // el mismo producto, al mismo cliente, por la misma cantidad y el mismo
      // día es una venta real que se repite. Fundirlas perdería una factura.
      const a = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ clientName: "Dos Ventas Iguales SAS" }) });
      const b = await call("POST", "/einvoicing", { token: CFO.token,
        body: FACTURA({ clientName: "Dos Ventas Iguales SAS" }) });
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal(b.status, 200, JSON.stringify(b.body));
      assert.notEqual(b.body.id, a.body.id);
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
  // DEFECTO 49, REPARADO CON AVISO. Dos envíos idénticos creaban dos
  // operaciones, cada una con sus ocho etapas y sus dieciocho evidencias. La
  // segunda se quedaba ABIERTA para siempre, trabada por evidencia que nadie va
  // a aportar a un expediente que no sabe que existe, sumando en todo informe
  // de operaciones en curso.
  //
  // POR QUÉ AVISO Y NO UNA CLAVE DE IDEMPOTENCIA COMO EN LA FACTURA
  //
  // En la factura el duplicado cuesta un consecutivo de la DIAN, que solo se
  // devuelve con una nota crédito: ahí hay que IMPEDIRLO. Acá cuesta un
  // expediente que se puede cerrar, y el daño es que nadie se dé cuenta.
  // Avisar resuelve eso y no estorba al caso legítimo: dos embarques iguales
  // del mismo cliente el mismo día existen.
  test("REPARADO: la segunda operación idéntica del día avisa del duplicado", async () => {
    const cuerpo = { operationKind: "IMPORTACION", clientName: "Reenvío SAS",
                     product: "Urea granular", quantity: 30, uom: "TM" };
    const a = await call("POST", "/operations-spine", { token: DIR.token, body: cuerpo });
    const b = await call("POST", "/operations-spine", { token: DIR.token, body: cuerpo });

    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.aviso, undefined, "la primera no avisa de nada");

    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.ok(b.body.aviso, "la segunda sí");
    assert.ok(Array.isArray(b.body.posible_duplicado));
    assert.equal(b.body.posible_duplicado[0].operation_code, a.body.operation_code,
      "y dice CUÁL es la otra, que es lo que hay que ir a cerrar");
    assert.match(b.body.aviso, /trabado en el panorama/);

    // Y la segunda se crea: avisar no es bloquear.
    assert.notEqual(a.body.operation_code, b.body.operation_code);
  });

  test("REPARADO: una operación de otro cliente o producto NO avisa", async () => {
    // La mitad que importa de un aviso: que no salte cuando no debe. Si saltara
    // con cualquier operación del día, nadie volvería a leerlo.
    const base = { operationKind: "IMPORTACION", product: "Urea granular",
                   quantity: 30, uom: "TM" };
    const a = await call("POST", "/operations-spine", { token: DIR.token,
      body: { ...base, clientName: "Distinto Uno SAS" } });
    const b = await call("POST", "/operations-spine", { token: DIR.token,
      body: { ...base, clientName: "Distinto Dos SAS" } });
    const c = await call("POST", "/operations-spine", { token: DIR.token,
      body: { ...base, clientName: "Distinto Uno SAS", product: "DAP" } });

    assert.equal(a.body.aviso, undefined);
    assert.equal(b.body.aviso, undefined, "otro cliente no es duplicado");
    assert.equal(c.body.aviso, undefined, "ni otro producto");
  });

  test("REPARADO: una cantidad distinta tampoco es duplicado", async () => {
    const base = { operationKind: "IMPORTACION", clientName: "Cantidad Distinta SAS",
                   product: "Urea granular", uom: "TM" };
    await call("POST", "/operations-spine", { token: DIR.token,
      body: { ...base, quantity: 30 } });
    const b = await call("POST", "/operations-spine", { token: DIR.token,
      body: { ...base, quantity: 500 } });
    assert.equal(b.body.aviso, undefined);
  });

  // DEFECTO 50, REPARADO CON AVISO. Los dos despachos se reportan al RNDC y uno
  // de los dos es un manifiesto que no existe: un documento de transporte ante
  // el ministerio para un viaje que nadie hizo.
  test("REPARADO: el segundo despacho de la misma placa hoy avisa", async () => {
    const cuerpo = { carrier_name: "Transportes Reenvío", vehicle_plate: "DBL123",
                     origin: "Cartagena", destination: "Bogotá", planned_kg: 34000,
                     driver_document: "1098765432" };
    const a = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: cuerpo });
    const b = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: cuerpo });

    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.aviso, undefined);

    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.ok(b.body.aviso, "el segundo avisa");
    assert.equal(b.body.posible_duplicado[0].dispatch_code, a.body.dispatch_code);
    assert.match(b.body.aviso, /RNDC/,
      "el mensaje tiene que decir qué cuesta: un manifiesto de un viaje que nadie hizo");

    // Avisar no es bloquear: la misma placa puede hacer dos viajes el mismo día.
    assert.notEqual(a.body.dispatch_code, b.body.dispatch_code);
  });

  test("REPARADO: si el primer viaje ya está cerrado, el segundo no avisa", async () => {
    // Una ruta de dos vueltas es trabajo normal. Avisar también ahí llenaría la
    // pantalla de alarmas, y una alarma que salta siempre se aprende a ignorar.
    const cuerpo = { carrier_name: "Transportes Dos Vueltas", vehicle_plate: "DBL999",
                     origin: "Cartagena", destination: "Bogotá", planned_kg: 34000 };
    const a = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: cuerpo });
    db.prepare("UPDATE ct_dispatches SET state = 'CERRADO' WHERE id = ?").run(a.body.id);

    const b = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: cuerpo });
    assert.equal(b.body.aviso, undefined, "el segundo viaje no es un duplicado");
  });

  test("REPARADO: el aviso no revela el despacho de OTRA organización", async () => {
    // Lo atrapó el detector de fugas. `ct_dispatches` no tiene columna de
    // organización, así que la primera versión buscaba la placa en todas: una
    // empresa habría recibido el código de despacho de otra que usa el mismo
    // camión, y las placas se repiten entre transportadoras contratadas por
    // varias.
    const otra = db.prepare(
      "INSERT INTO organizations (code, name, kind) VALUES ('DUP_X','Otra X','CLIENTE')")
      .run().lastInsertRowid;
    const ajeno = db.prepare(`INSERT INTO users
      (username,password,role,name,email,active,organization_id)
      VALUES ('dup_ajeno','x','LOGISTICS','Ajeno','dup_ajeno@t.glv',1,?)`)
      .run(otra).lastInsertRowid;

    // La otra organización ya tiene un despacho abierto con esta placa hoy.
    //
    // GOS-82 · El despacho ajeno lleva SU EMPRESA, y sin eso esta prueba no
    // probaba nada. Sembrado con `organization_id` nulo, ese despacho no
    // coincide con NINGÚN filtro de empresa —ni con el de su propia
    // organización—, así que el aviso de placa duplicada no aparecía por una
    // razón que no es la que la prueba afirma. Habría pasado igual con el
    // acote roto.
    db.prepare(`INSERT INTO ct_dispatches
      (dispatch_code, carrier_name, vehicle_plate, origin, destination, state,
       created_by, organization_id)
      VALUES ('DSP-AJENO-1','Transportes Ajenos','CRUZ01','A','B','CREADO',?,?)`)
      .run(ajeno, otra);

    const mio = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
      carrier_name: "Transportes Mios", vehicle_plate: "CRUZ01",
      origin: "Cartagena", destination: "Bogotá", planned_kg: 34000 }});

    assert.equal(mio.status, 200, JSON.stringify(mio.body));
    assert.equal(mio.body.aviso, undefined,
      "el despacho de otra organización no es mi duplicado");
    assert.ok(!JSON.stringify(mio.body).includes("DSP-AJENO-1"),
      "y su código no viaja en la respuesta");
  });

  test("REPARADO: otra placa no avisa", async () => {
    const base = { carrier_name: "Transportes Otra", origin: "Cartagena",
                   destination: "Bogotá", planned_kg: 34000 };
    await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
      body: { ...base, vehicle_plate: "OTR111" } });
    const b = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
      body: { ...base, vehicle_plate: "OTR222" } });
    assert.equal(b.body.aviso, undefined);
  });

  test("lo que SÍ se defiende: el código del despacho no se puede repetir a mano",
    async () => {
      // El alta acepta `dispatch_code` del cuerpo —lo que contradice su propia
      // regla de que el consecutivo lo genera el sistema— pero al menos
      // comprueba que no esté en uso. Quien pegue un código del portapapeles
      // no sobreescribe un despacho ajeno.
      const a = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
        dispatch_code: "DSP-PEGADO-1", carrier_name: "T", vehicle_plate: "DBL789",
        origin: "A", destination: "B", planned_kg: 1000 }});
      assert.equal(a.status, 200, JSON.stringify(a.body));
      const b = await call("POST", "/control-tower/dispatches", { token: ADMIN.token, body: {
        dispatch_code: "DSP-PEGADO-1", carrier_name: "T", vehicle_plate: "DBL790",
        origin: "A", destination: "B", planned_kg: 1000 }});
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
  // DEFECTO 51 · CERRADO EN GOS-63.
  //
  // Acá vivían dos pruebas que AFIRMABAN el defecto —«el NIT no es único y el
  // mismo cliente entra dos veces», «el doble clic deja dos clientes
  // idénticos»— y una tercera saltada que exigía el bloqueo:
  //
  //   test("un segundo cliente con el mismo NIT debería bloquearse",
  //     { skip: "defecto 51 de la segunda pasada" }, ...)
  //
  // Las dos primeras fallaron al cerrarse el defecto, que es la señal de que
  // tenían que morir, y la saltada es la que ahora corre. Una prueba que
  // celebra un hueco tiene que morir cuando el hueco se cierra; dejarla
  // convertiría el arreglo en un fallo permanente y alguien acabaría
  // revirtiendo el arreglo para poner la suite verde.
  //
  // El detalle de la forma canónica —que es lo que de verdad cierra el
  // defecto, porque «890.903.938-8» y «8909039388» son el mismo
  // contribuyente— está en `tests/nit-unico.test.js`.

  test("un segundo cliente con el mismo NIT se bloquea", async () => {
    await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Único SAS", country: "CO", tax_id: "903333333-1" }});
    const b = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Único Repetido SAS", country: "CO", tax_id: "903333333-1" }});
    assert.equal(b.status, 409, JSON.stringify(b.body));
    assert.equal(b.body.error, "NIT_YA_REGISTRADO");
    // Y devuelve el expediente que ya existe, que es lo que la persona venía a
    // buscar: no quería crear un duplicado, quería encontrar a su cliente.
    assert.equal(b.body.cliente.name, "Único SAS");
  });

  test("el mismo NIT escrito de otra forma también se bloquea", async () => {
    // EL CASO REAL DE LA AUDITORÍA: el comercial no encuentra al cliente
    // buscando por nombre —está escrito «S.A.S.» y él busca «SAS»— y lo crea
    // de nuevo, con el NIT tecleado de otra manera.
    const a = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Agroinsumos del Caribe S.A.S.", country: "CO",
      tax_id: "901234567-8" }});
    assert.equal(a.status, 201, JSON.stringify(a.body));

    const b = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Agroinsumos del Caribe SAS", country: "CO",
      tax_id: "9012345678" }});
    assert.equal(b.status, 409,
      "un índice único sobre el TEXTO habría dejado pasar esta: es el mismo " +
      "NIT sin el guión");
    assert.equal(b.body.cliente.id, a.body.id);

    // GOS-136 · Se cuenta por el CUERPO, que es la forma de comparación desde
    // que el dígito de verificación dejó de pegarse: el primer alta llegó como
    // «901234567-8», así que su `tax_id_norm` es «901234567».
    //
    // Lo que la prueba defiende no cambia —un solo expediente por
    // contribuyente— y para que siga defendiéndolo se cuenta además por la
    // otra forma, que es la que el segundo alta habría dejado si hubiera
    // entrado.
    const n = db.prepare(
      "SELECT COUNT(*) n FROM clients WHERE tax_id_norm IN ('901234567','9012345678')")
                .get().n;
    assert.equal(n, 1, "un solo expediente para un solo contribuyente");
  });

  test("el doble clic en «crear cliente» no deja dos clientes idénticos",
    async () => {
      const cuerpo = { type: "buyer", name: "Doble Clic Comercial SAS",
                       country: "CO", tax_id: "902222222-1", email: "a@b.co" };
      const a = await call("POST", "/clients", { token: ADMIN.token, body: cuerpo });
      const b = await call("POST", "/clients", { token: ADMIN.token, body: cuerpo });
      assert.equal(a.status, 201);
      assert.equal(b.status, 409);
      const n = db.prepare("SELECT COUNT(*) n FROM clients WHERE name = ?")
                  .get("Doble Clic Comercial SAS").n;
      assert.equal(n, 1);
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
  // DEFECTO 52, REPARADO EN LAS DOS MITADES QUE RECOMENDÓ LA AUDITORÍA.
  //
  // Dos comerciales abren la ficha del mismo cliente con la pantalla cargada
  // desde antes. El COALESCE por campo salva lo que el segundo no tocó —eso
  // está bien pensado— pero lo que AMBOS tocaron se queda con el valor del
  // segundo y el primero no se entera.
  //
  // «Lo primero y barato, auditar el PUT. Lo segundo, `updated_at` como versión
  // optimista y 409 si no coincide.» Las dos están.

  test("REPARADO: el cambio queda en la bitácora, con quién y qué campos",
    async () => {
      const c = await call("POST", "/clients", { token: ADMIN.token, body: {
        type: "buyer", name: "Con Rastro SAS", country: "CO", phone: "3007777777" }});
      const antes = db.prepare("SELECT COUNT(*) n FROM audit_log").get().n;

      await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
        body: { phone: "3008888888", address: "Calle nueva 123", country: "BR" } });

      assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_log").get().n, antes + 1);

      const linea = db.prepare(`SELECT username, action, client_id, details
        FROM audit_log WHERE action = 'CLIENT_UPDATED' ORDER BY id DESC LIMIT 1`).get();
      assert.equal(linea.client_id, c.body.id);
      assert.ok(linea.username, "quién");

      const d = JSON.parse(linea.details);
      for (const campo of ["phone", "address", "country"]) {
        assert.ok(d.campos.includes(campo), `falta ${campo} en ${d.campos.join(", ")}`);
      }
    });

  test("REPARADO: la bitácora NO guarda una segunda copia del dato personal",
    async () => {
      // `audit_log` no está cifrada, y el teléfono, la dirección y el correo sí
      // se cifran en su tabla. Volcar los valores acá crearía una copia en claro
      // de exactamente lo que se cifró, y el cifrado de `clients` dejaría de
      // servir para nada.
      //
      // Queda la atribución —quién, cuándo, qué campo— sin el dato.
      const c = await call("POST", "/clients", { token: ADMIN.token, body: {
        type: "buyer", name: "Privacidad SAS", country: "CO", phone: "3001234567" }});
      await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
        body: { phone: "3009998888", email: "nuevo@ejemplo.com", country: "PE" } });

      const linea = db.prepare(`SELECT details FROM audit_log
        WHERE action = 'CLIENT_UPDATED' ORDER BY id DESC LIMIT 1`).get();

      assert.ok(!linea.details.includes("3009998888"), "el teléfono nuevo no se copia");
      assert.ok(!linea.details.includes("3001234567"), "ni el viejo");
      assert.ok(!linea.details.includes("nuevo@ejemplo.com"), "ni el correo");

      // Lo que NO es dato personal sí se guarda con su valor: reconstruir «le
      // cambiaron el país» o «lo pusieron inactivo» no expone a nadie.
      const d = JSON.parse(linea.details);
      assert.equal(d.diff.country.antes, "CO");
      assert.equal(d.diff.country.despues, "PE");
    });

  test("REPARADO: un guardado que no cambia nada no escribe en la bitácora",
    async () => {
      // Una línea por cada guardado inútil convierte la bitácora en ruido, y
      // entonces nadie la lee cuando hace falta.
      const c = await call("POST", "/clients", { token: ADMIN.token, body: {
        type: "buyer", name: "Sin Cambios SAS", country: "CO", phone: "3005550000" }});
      const antes = db.prepare("SELECT COUNT(*) n FROM audit_log").get().n;
      await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
        body: { phone: "3005550000", country: "CO" } });
      assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_log").get().n, antes);
    });

  test("REPARADO: editar sobre una versión vieja se rechaza con 409", async () => {
    const c = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Optimista SAS", country: "CO", phone: "3004444444" }});

    // El primero lee la ficha y guarda.
    const leida = await call("GET", `/clients/${c.body.id}`, { token: ADMIN.token });
    const versionLeida = leida.body.updated_at ?? "";
    await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
      body: { phone: "3005555555" } });

    // El segundo tenía la pantalla cargada de ANTES y manda la versión que leyó.
    const vieja = await call("PUT", `/clients/${c.body.id}`, { token: DIR.token,
      body: { phone: "3006666666", expected_updated_at: versionLeida } });

    assert.equal(vieja.status, 409, JSON.stringify(vieja.body));
    assert.equal(vieja.body.error, "CLIENTE_MODIFICADO");
    assert.ok(vieja.body.campos_en_conflicto.includes("phone"),
      "dice QUÉ campo choca, que es lo que hay que volver a escribir");
    assert.match(vieja.body.detail, /pisa la de ella/);

    // Y no pisó nada.
    assert.equal(db.prepare("SELECT phone FROM clients WHERE id = ?")
      .get(c.body.id).phone, "3005555555");
  });

  test("REPARADO: con la versión al día la edición pasa", async () => {
    const c = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Al Dia SAS", country: "CO", phone: "3004440000" }});
    const leida = await call("GET", `/clients/${c.body.id}`, { token: ADMIN.token });

    const r = await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
      body: { phone: "3004441111", expected_updated_at: leida.body.updated_at ?? "" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.phone, "3004441111");
    assert.ok(r.body.updated_at, "y la ficha queda con versión nueva");
  });

  test("la versión es OPCIONAL, y eso es a propósito", async () => {
    // Exigirla rompería a todo formulario que hoy no la manda, y el frontend
    // todavía no la envía. Sin ella el comportamiento es el de siempre —el
    // último gana— pero ahora queda auditado. Cuando el formulario la mande, la
    // protección se activa sola.
    const c = await call("POST", "/clients", { token: ADMIN.token, body: {
      type: "buyer", name: "Sin Version SAS", country: "CO", phone: "3002220000" }});
    const r = await call("PUT", `/clients/${c.body.id}`, { token: ADMIN.token,
      body: { phone: "3002221111" } });
    assert.equal(r.status, 200);
    assert.equal(r.body.phone, "3002221111");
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
