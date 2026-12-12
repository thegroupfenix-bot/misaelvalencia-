"use strict";
// Segunda pasada — EL NÚMERO PEGADO DEL PORTAPAPELES.
//
// En Colombia se escribe 1.234,56. En el sistema, casi todo el código lee los
// números con `Number()`, que espera 1234.56. Las dos convenciones conviven
// en la misma pantalla porque quien captura viene de una hoja de cálculo, de
// un correo del proveedor o de un chat.
//
// El peligro no es que `Number("1.234,56")` falle: es que no falla siempre.
//
//     Number("2.500.000")  ->  NaN      (se rechaza: bien)
//     Number("2.500")      ->  2.5      (se acepta: mil veces menos)
//
// Es decir: la cifra grande, la que más duele, se rechaza; y la mediana, que
// es la que más se teclea, entra con tres órdenes de magnitud de menos. Eso
// es lo peor de los dos mundos, porque enseña al usuario que "el sistema
// avisa cuando está mal".
//
// `services/money.js` sí sabe resolverlo, y lo hace bien: conoce la moneda y
// por tanto la convención del separador. Este archivo comprueba dos cosas
// distintas:
//
//   1. Que los importes que entran por HTTP de verdad pasan por money.js
//      (y nombra los que no).
//   2. Que donde NO hay moneda —kilos, cabezas, toneladas— el sistema se
//      niega a adivinar en lugar de elegir una lectura.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func2-formato";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const { sembrarResolucion } = require("./helpers/resolucion");
const db = H.db;
const M = require("../services/money");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("fmt_admin", "SUPER_ADMIN");

function resolucion(prefijo = "FMT") {
  const ex = db.prepare("SELECT id FROM fe_resolutions WHERE prefix = ?").get(prefijo);
  if (ex) return ex.id;
  // GOS-133 · La resolución nace CON empresa titular, como en producción: la
  // DIAN la expide a un NIT. La siembra vive en un solo sitio desde GOS-133,
  // porque nueve archivos la insertaban sin titular y todos se equivocaban
  // igual.
  return sembrarResolucion(db, { prefijo, desde: 1, hasta: 100000 });
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. LO QUE MONEY.JS DEFIENDE BIEN
// ─────────────────────────────────────────────────────────────────────────────
//
// Esto es una garantía que vale fijar: el motor de dinero resuelve la
// ambigüedad con la convención de la moneda, no adivinando.

describe("money.js lee las dos convenciones según la moneda", () => {
  test("en pesos, 1.234,56 y 1234.56 son el mismo importe", () => {
    assert.equal(M.toDecimal(M.fromDecimal("1.234,56", "COP")), 1234.56);
    assert.equal(M.toDecimal(M.fromDecimal("1234.56", "COP")), 1234.56);
    assert.equal(M.toDecimal(M.fromDecimal("1234,56", "COP")), 1234.56);
  });

  test("en dólares también, con la convención invertida", () => {
    assert.equal(M.toDecimal(M.fromDecimal("1,234.56", "USD")), 1234.56);
    assert.equal(M.toDecimal(M.fromDecimal("1.234,56", "USD")), 1234.56);
  });

  test("el caso ambiguo lo decide la moneda, que es lo único que puede decidirlo", () => {
    // "1.500" en pesos es mil quinientos; en dólares es uno con cinco. No hay
    // una respuesta universal, y por eso money.js pide la moneda.
    assert.equal(M.toDecimal(M.fromDecimal("1.500", "COP")), 1500);
    assert.equal(M.toDecimal(M.fromDecimal("1.500", "USD")), 1.5);
  });

  test("lo que no se puede leer como importe se rechaza, no se interpreta", () => {
    for (const malo of ["mil quinientos", "1.2.3", "1.23.456", "$$", "1e5x"]) {
      assert.throws(() => M.fromDecimal(malo, "COP"),
        e => e.name === "MoneyError", `"${malo}" debería rechazarse`);
    }
  });

  test("y por HTTP eso sale como 400 con el código, no como 500", async () => {
    const r = await call("POST", "/einvoicing/preview", { token: ADMIN.token,
      body: { lines: [{ description: "X", quantity: 1, unit_price: "mil pesos" }] } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.ok(String(r.body.error).startsWith("IMPORTE_"), r.body.error);
  });

  test("el precio unitario de la factura en pesos lee 1.234,56 correctamente", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Formato SAS", currency: "COP",
      issueDate: "2026-04-01",
      lines: [{ description: "Servicio", quantity: 1, unit_price: "1.234,56", tax_rate: 0 }] }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.subtotal, 1234.56);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. LA ASIMETRÍA ENTRE EL PRECIO Y LA CANTIDAD
// ─────────────────────────────────────────────────────────────────────────────

describe("el precio y la cantidad no se leen con la misma convención", () => {
  // DEFECTO 44, REPARADO EN DOS MITADES, Y LA SEGUNDA NO ERA OBVIA.
  //
  // `money.lineTotal` leía el precio con la convención de la MONEDA del
  // documento y la cantidad con la convención por omisión del módulo, que es la
  // del dólar. En una factura en pesos, «1.500» en el precio eran mil
  // quinientos y «1.500» en la cantidad era uno con cinco. Quien captura no
  // tenía forma de saber que las dos casillas de la misma línea hablan idiomas
  // distintos.
  //
  // PRIMERA MITAD: `lineTotal` lee las dos con la misma convención. No pierde
  // nada —«1.500» da 1500 y «1.5» sigue dando 1,5—, pero NO cierra el defecto.
  //
  // SEGUNDA MITAD: la cantidad ambigua se rechaza. La razón la dio el dueño:
  // «trabajamos en pesos pero vendemos en dólares». La moneda del documento NO
  // es la convención de quien teclea: un funcionario colombiano llena una
  // factura en dólares y escribe «1.500» toneladas queriendo decir mil
  // quinientas, y la convención del dólar lee 1,5. La factura sale por la
  // milésima parte y cuadra consigo misma.
  //
  // El PRECIO sigue admitiendo el formato local, y esa asimetría es ahora
  // deliberada: el precio es dinero y tiene moneda con la que resolver la
  // ambigüedad; la cantidad no tiene ninguna.
  test("REPARADO: la cantidad ambigua se rechaza en lugar de adivinarse", async () => {
    const r = await call("POST", "/einvoicing/preview", { token: ADMIN.token,
      body: { lines: [{ description: "X", quantity: "1.500", unit_price: 1 }] } });

    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "QUANTITY_AMBIGUOUS");
    assert.equal(r.body.line, 1, "dice QUÉ línea, que en una factura de veinte importa");
    assert.match(r.body.detail, /sin separador de miles/);
  });

  test("REPARADO: el precio SÍ admite el formato local, y es a propósito", async () => {
    // El precio es dinero: la moneda del documento resuelve la ambigüedad
    // legítimamente. Rechazarlo también habría sido coherente y peor: obligaría
    // a reescribir cifras que el sistema sabe leer bien.
    const r = await call("POST", "/einvoicing/preview", { token: ADMIN.token,
      body: { lines: [{ description: "X", quantity: 1, unit_price: "1.500" }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.subtotal, 1500);
  });

  test("REPARADO: y una cantidad decimal legítima sigue pasando", async () => {
    // La mitad que importa de la guarda: 1,5 toneladas es una cantidad normal y
    // «1.5» no es ambiguo —un dígito detrás del punto no agrupa miles—.
    const r = await call("POST", "/einvoicing/preview", { token: ADMIN.token,
      body: { lines: [{ description: "X", quantity: "1.5", unit_price: 1000 }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.subtotal, 1500);
  });

  test("REPARADO: el precio y la cantidad ya no usan dos reglas distintas", () => {
    // La primera mitad, medida directamente sobre la aritmética. En una factura
    // en pesos el mismo texto en las dos casillas tiene que dar lo mismo.
    const M = require("../services/money");
    const porPrecio   = M.toDecimal(M.lineTotal({ unitPrice: "1.500", quantity: 1, currency: "COP" }));
    const porCantidad = M.toDecimal(M.lineTotal({ unitPrice: 1, quantity: "1.500", currency: "COP" }));
    assert.equal(porPrecio, 1500);
    assert.equal(porCantidad, 1500, "antes daba 1,5: mil veces menos");

    // Y la lectura decimal legítima se conserva en las dos.
    assert.equal(M.toDecimal(M.lineTotal({ unitPrice: 1000, quantity: "1.5", currency: "COP" })), 1500);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. LOS IMPORTES QUE NO PASAN POR MONEY.JS
// ─────────────────────────────────────────────────────────────────────────────

describe("importes que entran por HTTP sin pasar por la aritmética de dinero", () => {
  test("REPARADO: una retención tecleada en formato colombiano ya no se vuelve cero",
    async () => {
      // `Number(withholdings) || 0` convertía "1.234,56" en NaN y el `|| 0`
      // lo volvía cero sin decir nada. El total salía MÁS alto de lo debido y
      // la retención desaparecía del documento: el cliente la practica
      // igualmente y la factura no cuadra con el pago.
      const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
        resolutionId: resolucion(), clientName: "Retención SAS", currency: "COP",
        issueDate: "2026-04-02", withholdings: "1.234,56",
        lines: [{ description: "Servicio", quantity: 1, unit_price: 1000000, tax_rate: 0 }] }});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const d = db.prepare("SELECT withholdings, total FROM fe_documents WHERE id = ?")
                  .get(r.body.id);
      assert.equal(d.withholdings, 1234.56, "se leyó con la convención del peso");
      assert.equal(d.total, 1000000 - 1234.56);
    });

  test("REPARADO: una retención ilegible se rechaza en lugar de valer cero", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Retención Mala SAS", currency: "COP",
      issueDate: "2026-04-03", withholdings: "cuatro mil",
      lines: [{ description: "Servicio", quantity: 1, unit_price: 1000000 }] }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "WITHHOLDINGS_INVALID");
  });

  test("REPARADO: una retención negativa, que inflaba el total, se rechaza", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Retención Negativa SAS", currency: "COP",
      issueDate: "2026-04-04", withholdings: -500000,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 1000000 }] }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "WITHHOLDINGS_NEGATIVE");
  });

  test("una retención numérica normal sigue restando como antes", async () => {
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Retención Normal SAS", currency: "COP",
      issueDate: "2026-04-05", withholdings: 50000,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 1000000, tax_rate: 19 }] }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = db.prepare("SELECT subtotal, taxes, withholdings, total FROM fe_documents WHERE id = ?")
                .get(r.body.id);
    assert.equal(d.total, d.subtotal + d.taxes - d.withholdings);
  });

  // DEFECTO 45, REPARADO. Era el último importe de la emisión que no pasaba por
  // el motor de dinero: solo se comprobaba que existiera. Un texto entraba tal
  // cual en la columna —SQLite acepta texto en una columna REAL sin quejarse— y
  // la conversión a pesos que se hiciera después daba NaN o cero según quién la
  // hiciera.
  //
  // Se lee con `money.parseRate` y NO con `money.fromDecimal`, que es lo que
  // recomendaba la auditoría. La mitad de esa recomendación era correcta —la
  // convención del peso resuelve «3.900»— y la otra no: `fromDecimal` redondea
  // al exponente de la moneda porque un importe se liquida, y una tasa no se
  // liquida, se multiplica.
  test("REPARADO: un texto que no es una tasa se rechaza en lugar de guardarse",
    async () => {
      const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
        resolutionId: resolucion(), clientName: "Divisa SAS", currency: "USD",
        issueDate: "2026-04-06", exchangeRate: "cuatro mil doscientos",
        lines: [{ description: "Servicio", quantity: 1, unit_price: 1000, tax_rate: 0 }] }});
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "EXCHANGE_RATE_INVALID");

      assert.equal(db.prepare(`SELECT COUNT(*) n FROM fe_documents
        WHERE client_name = 'Divisa SAS'`).get().n, 0,
        "y no quedó el documento creado con la tasa ilegible");
    });

  test("REPARADO: «3.900» en la tasa del documento son tres mil novecientos",
    async () => {
      const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
        resolutionId: resolucion(), clientName: "Divisa Buena SAS", currency: "USD",
        issueDate: "2026-04-07", exchangeRate: "3.900",
        lines: [{ description: "Servicio", quantity: 1, unit_price: 1000, tax_rate: 0 }] }});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(db.prepare("SELECT exchange_rate FROM fe_documents WHERE id = ?")
        .get(r.body.id).exchange_rate, 3900);
    });

  test("REPARADO: una tasa de seis decimales no se recorta", async () => {
    // La prueba que separa `parseRate` de `fromDecimal`: con el exponente del
    // peso esto quedaría en cero y toda conversión hecha con esa tasa daría
    // cero.
    const r = await call("POST", "/einvoicing", { token: ADMIN.token, body: {
      resolutionId: resolucion(), clientName: "Divisa Fina SAS", currency: "USD",
      issueDate: "2026-04-08", exchangeRate: 0.000234,
      lines: [{ description: "Servicio", quantity: 1, unit_price: 1000, tax_rate: 0 }] }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(db.prepare("SELECT exchange_rate FROM fe_documents WHERE id = ?")
      .get(r.body.id).exchange_rate, 0.000234);
  });

  // DEFECTO 46, REPARADO. Estas pruebas afirmaban la conducta rota y ahora
  // fijan la reparación: la TRM se lee con el motor de dinero y la convención
  // del peso colombiano.
  test("REPARADO: la TRM 3.900 se lee como tres mil novecientos", async () => {
    assert.equal(Number("3.900"), 3.9, "así la leía antes");

    const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
      fobUsdT: 420, freightUsdT: 55, incoterm: "FOB", trm: "3.900",
      tariffPct: 5, vatPct: 19, marginPct: 12 }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.trm, 3900);
  });

  test("REPARADO: la TRM con coma decimal también se lee, y antes era NaN", async () => {
    // La inconsistencia era lo peor: el error se detectaba o no según
    // cuántos separadores llevara la cifra, lo cual le enseña a quien captura
    // que el sistema avisa.
    assert.ok(Number.isNaN(Number("4.215,73")), "así la leía antes");

    const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
      fobUsdT: 420, incoterm: "CIF", trm: "4.215,73" }});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.trm, 4215.73);
  });

  test("las tres formas de escribir la misma tasa dan el mismo costeo", async () => {
    // Es la única defensa contra un error que es coherente consigo mismo.
    const cuerpo = (trm) => ({ fobUsdT: 420, freightUsdT: 55, incoterm: "FOB",
      trm, tariffPct: 5, vatPct: 19, marginPct: 12 });

    const a = await call("POST", "/agro/costing", { token: ADMIN.token, body: cuerpo("3900") });
    const b = await call("POST", "/agro/costing", { token: ADMIN.token, body: cuerpo("3.900") });
    const c = await call("POST", "/agro/costing", { token: ADMIN.token, body: cuerpo(3900) });

    assert.equal(b.body.sale_price_cop_t, a.body.sale_price_cop_t);
    assert.equal(c.body.sale_price_cop_t, a.body.sale_price_cop_t);
  });

  test("una tasa fuera de lo verosímil se bloquea y sugiere la correcta", async () => {
    // Se bloquea en vez de advertir porque el resultado erróneo NO se nota:
    // nada en el costeo delata que está mil veces fuera de escala, y una
    // advertencia sobre algo invisible se ignora.
    const r = await call("POST", "/agro/costing", { token: ADMIN.token, body: {
      fobUsdT: 420, incoterm: "CIF", trm: 3.9 }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "TRM_FUERA_DE_RANGO");
    assert.match(r.body.detail, /3900/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. LAS CIFRAS SIN MONEDA: KILOS, CABEZAS, TONELADAS
// ─────────────────────────────────────────────────────────────────────────────
//
// Aquí money.js no puede ayudar porque no hay moneda con la que resolver la
// ambigüedad. La única salida correcta es negarse a adivinar.

describe("cifras sin moneda: el sistema se niega a adivinar", () => {
  const dispatchBase = { carrier_name: "Transportes Formato", vehicle_plate: "FMT123",
                         origin: "Cartagena", destination: "Medellín" };

  test("REPARADO: un peso planeado escrito 2.500 ya no se guarda como 2,5", async () => {
    const r = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
      body: { ...dispatchBase, planned_kg: "2.500" } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "NUMERO_AMBIGUO");
    assert.equal(r.body.field, "planned_kg");
  });

  test("REPARADO: un flete escrito 1.800.000 ya no se rechaza con un mensaje confuso",
    async () => {
      // Antes daba NO_ES_NUMERO, que es cierto pero no dice qué hacer. Ahora
      // el error explica la ambigüedad y cómo escribirlo.
      const r = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
        body: { ...dispatchBase, planned_kg: 34000, freight_value: "1.800.000" } });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "NUMERO_AMBIGUO");
      assert.match(r.body.detail, /separador de\s+miles/);
    });

  test("REPARADO: un importe con coma decimal también se rechaza con explicación",
    async () => {
      const r = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
        body: { ...dispatchBase, planned_kg: "34000,5" } });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "NUMERO_AMBIGUO");
    });

  test("REPARADO: el anticipo y el flete, que se comparan entre sí, también", async () => {
    // Era el caso más peligroso de los nueve: con flete "2.000" (leído 2) y
    // anticipo "1.500" (leído 1,5), la comprobación «el anticipo no supera el
    // flete» se cumple y el anticipo queda registrado por 1,5 pesos.
    const r = await call("POST", "/control-tower/advances", { token: ADMIN.token, body: {
      carrier_name: "Transportes Formato", freight_value: "2.000", advance_value: "1.500" }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "NUMERO_AMBIGUO");
  });

  test("REPARADO: las cabezas de ganado también se niegan a adivinar", async () => {
    const r = await call("POST", "/livestock/lots", { token: ADMIN.token,
      body: { species_code: "BOV_NOVILLO", head_count: "1.500", avg_weight_kg: 410 } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "NUMERO_AMBIGUO");
    assert.equal(r.body.field, "head_count");
  });

  test("REPARADO: las toneladas del costeo guardado, también", async () => {
    const r = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
      quantity_t: "1.500", fobUsdT: 420, incoterm: "CIF", trm: 4200 }});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "NUMERO_AMBIGUO");
  });

  test("y las cifras escritas sin separador siguen entrando igual que antes", async () => {
    const r = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
      body: { ...dispatchBase, vehicle_plate: "FMT456",
              planned_kg: 34000, freight_value: 1800000, sicetac_minimum: 1600000 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = db.prepare("SELECT planned_kg, freight_value FROM ct_dispatches WHERE id = ?")
                .get(r.body.id);
    assert.equal(d.planned_kg, 34000);
    assert.equal(d.freight_value, 1800000);
  });

  test("y un decimal con punto que NO se puede leer como miles entra sin problema",
    async () => {
      // "32.95" tiene dos dígitos detrás del punto y "32.9555" tiene cuatro:
      // ninguno de los dos puede ser una agrupación de miles, así que no hay
      // ambigüedad que resolver y pasan.
      for (const q of ["32.95", "32.9555", "32", 32.955]) {
        const r = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
          quantity_t: q, fobUsdT: 420, incoterm: "CIF", trm: 4200 }});
        assert.equal(r.status, 200, `quantity_t ${q}: ${JSON.stringify(r.body)}`);
      }
    });

  test("el precio de negarse a adivinar: un decimal de tres cifras también se rechaza",
    async () => {
      // "32.955" como texto es indistinguible de treinta y dos mil
      // novecientos cincuenta y cinco. En toneladas lo primero es lo
      // probable, y aun así se rechaza: la alternativa es que el mismo texto
      // signifique una cosa en un campo y otra en el de al lado, que es
      // justo el defecto 44. Quien lo necesite lo manda como NÚMERO
      // —`32.955` sin comillas— y entra, porque un número de JSON no tiene
      // convención de separadores que interpretar.
      const texto = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
        quantity_t: "32.955", fobUsdT: 420, incoterm: "CIF", trm: 4200 }});
      assert.equal(texto.status, 400);
      assert.equal(texto.body.error, "NUMERO_AMBIGUO");

      const numero = await call("POST", "/agro/costings", { token: ADMIN.token, body: {
        quantity_t: 32.955, fobUsdT: 420, incoterm: "CIF", trm: 4200 }});
      assert.equal(numero.status, 200, JSON.stringify(numero.body));
      const c = db.prepare("SELECT quantity_t FROM agro_costings WHERE id = ?").get(numero.body.id);
      assert.equal(Number(c.quantity_t), 32.955);
    });

  test("y un texto que no es número en absoluto sigue dando NO_ES_NUMERO", async () => {
    // La reparación no debe tragarse el caso que ya funcionaba: distinguir
    // «no es un número» de «es un número ambiguo» importa, porque el primero
    // se corrige escribiendo una cifra y el segundo reescribiendo la misma.
    const r = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
      body: { ...dispatchBase, vehicle_plate: "FMT789", planned_kg: "mucho" } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "NO_ES_NUMERO");
  });

  // DEFECTO 47, REPARADO. La reparación del defecto 30 cubrió las nueve altas de
  // `entityCreate`, donde vivía `numeroAmbiguo`. El pesaje no pasa por ahí y
  // leía con `Number(tareKg)` directo —y en el puerto con `!(weightKg > 0)`,
  // que es peor: `"2.500" > 0` es verdadero porque JavaScript lo convierte a
  // 2,5, así que la cifra pasaba la guarda y la columna REAL la guardaba como
  // 2,5—.
  //
  // El resultado no se notaba: la única comprobación era que el bruto superara
  // la tara, que con 2,5 se cumple de sobra. El neto salía 33.997,5 kg en lugar
  // de 32.000 y el tiquete quedaba firmado. Dos toneladas de más facturadas,
  // con papel.
  //
  // `numeroAmbiguo` se mudó a `utils/cifras.js` y lo usan los tres sitios, que
  // es lo que recomendaba la auditoría: una regla copiada en tres se arregla en
  // uno.
  test("REPARADO: el pesaje de la torre de control se niega a adivinar",
    async () => {
      const d = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
        body: { ...dispatchBase, vehicle_plate: "FMT321", planned_kg: 20000 } });
      assert.equal(d.status, 200, JSON.stringify(d.body));
      const r = await call("POST", `/control-tower/dispatches/${d.body.id}/weights`,
        { token: ADMIN.token, body: { tareKg: "2.500", grossKg: 34000 } });

      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "NUMERO_AMBIGUO");
      assert.match(r.body.detail, /sin separador de miles/,
        "el mensaje tiene que decir CÓMO escribirlo, o la persona reintenta igual");

      // Y no quedó el pesaje a medias en la fila del despacho.
      const fila = db.prepare("SELECT tare_kg, gross_kg, net_kg FROM ct_dispatches WHERE id = ?")
                     .get(d.body.id);
      assert.equal(fila.tare_kg, null);
      assert.equal(fila.net_kg, null);
    });

  test("REPARADO: y una tara por debajo de lo creíble también se rechaza",
    async () => {
      // La segunda red. «2500» sin separadores no es ambiguo, así que pasa el
      // primer filtro; «2.5» tampoco es ambiguo y es absurdo. Ningún vehículo
      // de carga pesa 2,5 kg vacío.
      const d = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
        body: { ...dispatchBase, vehicle_plate: "FMT322", planned_kg: 20000 } });
      const r = await call("POST", `/control-tower/dispatches/${d.body.id}/weights`,
        { token: ADMIN.token, body: { tareKg: 2.5, grossKg: 34000 } });

      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.error, "POR_DEBAJO_DEL_MINIMO");
      assert.match(r.body.detail, /2500/,
        "sugiere la cifra que probablemente quiso escribir");
    });

  test("REPARADO: un pesaje normal sigue pasando", async () => {
    // La mitad que importa de cualquier guarda nueva: no puede haber trabado el
    // caso legítimo, que es casi todos.
    const d = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
      body: { ...dispatchBase, vehicle_plate: "FMT323", planned_kg: 20000 } });
    const r = await call("POST", `/control-tower/dispatches/${d.body.id}/weights`,
      { token: ADMIN.token, body: { tareKg: 14000, grossKg: 34000 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.net_kg, 20000);
  });

  test("REPARADO: el tiquete de báscula del puerto, igual", async () => {
    const v = db.prepare("INSERT INTO port_vehicles (plate) VALUES ('FMT999')")
                .run().lastInsertRowid;
    const visita = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: v, driver_name: "Formato" } });
    const t = await call("POST", "/port-ops/tickets", { token: ADMIN.token, body: {
      visit_id: visita.body.id, weigh_type: "TARA", weight_kg: "2.500" }});

    assert.equal(t.status, 400, JSON.stringify(t.body));
    // El código INVALID_WEIGHT se conserva porque es el que ya consume la ruta;
    // la causa viaja aparte para que se sepa QUÉ estuvo mal.
    assert.equal(t.body.error, "INVALID_WEIGHT");
    assert.equal(t.body.causa, "NUMERO_AMBIGUO");

    assert.equal(db.prepare("SELECT COUNT(*) n FROM weight_tickets WHERE visit_id = ?")
      .get(visita.body.id).n, 0, "y no se abrió el tiquete");
  });

  test("REPARADO: el puerto admite pesajes pequeños, que el camión no", () => {
    // El mínimo del puerto (30 kg) es MÁS BAJO que el de la torre de control
    // (500 kg) a propósito: una báscula de puerto pesa camiones y también sacos
    // y lotes sueltos. Un mínimo copiado de la torre habría trabado el pesaje
    // de un lote de cien kilos, que es trabajo normal.
    const { leerCifra } = require("../utils/cifras");
    assert.equal(leerCifra(100, "peso", { minimo: 30 }).ok, true);
    assert.equal(leerCifra(100, "peso", { minimo: 500 }).ok, false);
  });
});
