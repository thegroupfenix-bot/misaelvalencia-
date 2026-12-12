"use strict";
// ─── GOS-95 · EL GENERADOR DE PROFORMA DE LA RESPUESTA 17 ───────────────────
//
// > «Necesitamos un generador de factura proforma para cada sede, es
// >  obligatorio el generador de facturas proforma en español, inglés, así no
// >  emitimos factura final para los anticipos: emitimos proforma. Adicional
// >  debe permitir agregar información del proyecto: textos, cifras, valores.»
//
// LO QUE MEDÍ ANTES DE ESCRIBIR CÓDIGO, Y POR QUÉ ESTÁ ACÁ
//
// El módulo ya existía —`commercial_documents` con PROFORMA, idioma 'es'/'en' y
// sede— y estaba INSERVIBLE: `legal_entities` arranca vacía y `legal_entity_id`
// es NOT NULL, así que en una instalación nueva no se podía emitir NINGUNA
// proforma hasta que alguien creara una sede llamando a la API a mano.
//
// Y las tres empresas del grupo ya existían en otra tabla. Había dos nociones
// de «la empresa» en paralelo y la que la proforma usaba era la vacía.
//
// La primera prueba de este archivo es esa medición convertida en vigilancia:
// si mañana alguien quita la siembra, falla acá y no en una instalación nueva
// del cliente.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-proforma-dueno";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("prof_admin", "SUPER_ADMIN");

describe("El generador de proforma del dueño", () => {

const cliente = () => {
  const c = db.prepare("SELECT id FROM clients WHERE active = 1 LIMIT 1").get();
  return c ? c.id
    : db.prepare(`INSERT INTO clients (type, name, created_by) VALUES ('buyer','Proyecto SA',?)`)
        .run(ADMIN.id).lastInsertRowid;
};

const LINEA = { description: "Urea granular", quantity: "25", unit: "TM",
                unit_price_minor: 42000 };

// ─── LA SEDE: «OBLIGATORIO PARA CADA SEDE» ──────────────────────────────────

test("las tres sedes existen sin que nadie las haya creado a mano", () => {
  // Es la medición que justificó el cambio. Antes esta consulta devolvía CERO
  // y el generador era inservible en una instalación nueva.
  const sedes = db.prepare(`SELECT legal_name, country_code, organization_id, seeded
    FROM legal_entities WHERE seeded = 1 ORDER BY organization_id`).all();
  assert.equal(sedes.length, 3, `se esperaban las tres empresas: ${JSON.stringify(sedes)}`);
  assert.deepEqual(sedes.map(s => s.legal_name), [
    "GLV Services SAS",
    "GLV Global Food Services LLC",
    "GLV Global Food Services Brasil Ltda",
  ]);
  assert.deepEqual(sedes.map(s => s.country_code), ["CO", "US", "BR"]);
});

test("cada sede apunta a su empresa del grupo, y no a una lista aparte", () => {
  // Es la mitad que impide que las dos listas vuelvan a separarse. Si la sede
  // no apuntara a la empresa, nadie notaría el día que una de las dos cambie
  // de razón social y la proforma saldría con la que quedó vieja.
  const filas = db.prepare(`SELECT e.legal_name AS sede, o.legal_name AS empresa
    FROM legal_entities e JOIN organizations o ON o.id = e.organization_id
    WHERE e.seeded = 1`).all();
  assert.equal(filas.length, 3);
  for (const f of filas) {
    assert.equal(f.sede, f.empresa,
      "la razón social de la sede tiene que ser la de su empresa, no una copia que se desfasa");
  }
});

test("la sede sembrada queda marcada como sembrada", async () => {
  // No la protege: la hace legible. Quien abra la lista tiene que poder
  // distinguir las tres que el sistema puso de una que alguien agregó.
  //
  // GOS-109 · ESTA PRUEBA CAMBIÓ DE REGLA, Y CONVIENE QUE SE VEA
  //
  // Afirmaba que una sede creada a mano NO pertenece a ninguna empresa del
  // grupo «hasta que se diga». Eso dejó de ser cierto, y a propósito: desde
  // que `legal_entities` tiene alcance de empresa, una sede sin empresa no la
  // ve NADIE —el filtro es `= ?` y nulo no iguala nada— así que crearla así
  // sería crear una sede perdida.
  //
  // Se crea por la API, que es el camino real, y lleva la empresa de quien la
  // crea. Lo que sigue distinguiéndola de las tres sembradas es `seeded`.
  const r = await call("POST", "/finance/legal-entities", { token: ADMIN.token,
    body: { legal_name: "Tercero Ajeno SAS", country_code: "PA" } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const f = db.prepare("SELECT seeded, organization_id FROM legal_entities WHERE id = ?")
    .get(r.body.id);
  assert.equal(f.seeded, 0, "no la puso el sistema: la agregó alguien");
  assert.equal(f.organization_id,
    db.prepare("SELECT organization_id FROM users WHERE id=?").get(ADMIN.id).organization_id,
    "la sede nueva es de la empresa de quien la creó, no de ninguna");
});

test("se emite una proforma usando una sede sembrada, en inglés", async () => {
  // La prueba de que el generador YA SIRVE sin preparar nada: se toma la sede
  // de Miami, que existe porque la empresa existe.
  const miami = db.prepare(`SELECT e.id FROM legal_entities e
    JOIN organizations o ON o.id = e.organization_id WHERE o.code = 'GLVUS'`).get();
  assert.ok(miami, "la sede de Miami tiene que existir sin que la prueba la cree");

  // GOS-109 · Quien emite con la sede de Miami es un usuario DE Miami. Desde
  // que la sede tiene alcance de empresa, el administrador colombiano no emite
  // con la razón social y el NIT de la empresa de Miami: la sede ES la empresa
  // del grupo, así que emitir con la suya es actuar como ella. La prueba de
  // que se rechaza está en tests/documento-comercial-de-una-empresa.test.js.
  const deMiami = H.seed("prof_admin_us", "SUPER_ADMIN",
    { orgId: db.prepare("SELECT id FROM organizations WHERE code='GLVUS'").get().id });
  const r = await call("POST", "/finance/commercial-documents", { token: deMiami.token, body: {
    document_type: "PROFORMA", legal_entity_id: miami.id, client_id: cliente(),
    currency_code: "USD", language: "en", issue_date: "2026-12-08",
    lines: [LINEA] }});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.language, "en");
  assert.equal(r.body.document_type, "PROFORMA");
  assert.match(r.body.document_number, /^GOS-PI-/);
  // El aviso de que no es fiscal viaja siempre: una proforma que se confunda
  // con una factura es el error que el dueño quiere evitar emitiendo proforma
  // para los anticipos.
  assert.match(r.body.fiscal_notice, /no fiscal/);
});

// ─── «TEXTOS, CIFRAS, VALORES» ──────────────────────────────────────────────

async function conProyecto(fields, over = {}) {
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get().id;
  return call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "PROFORMA", legal_entity_id: sede, client_id: cliente(),
    currency_code: "USD", issue_date: "2026-12-08", lines: [LINEA],
    project_fields: fields, ...over }});
}

test("las tres clases se guardan cada una en su tipo", async () => {
  const r = await conProyecto([
    { label: "Alcance", kind: "TEXTO", value: "Suministro FOB Cartagena" },
    { label: "Toneladas del proyecto", kind: "CIFRA", value: "12500.75" },
    // El importe llega en unidades menores enteras, como el precio de cada
    // línea y como el flete. Ver la prueba del lector único, más abajo.
    { label: "Anticipo acordado", kind: "VALOR", amount_minor: 125050 },
  ], { project_name: "Planta de alimentos Barranquilla" });

  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.project_name, "Planta de alimentos Barranquilla");

  const f = r.body.project_fields;
  assert.equal(f.length, 3, "los tres campos tienen que volver CON el documento");

  assert.equal(f[0].kind, "TEXTO");
  assert.equal(f[0].text_value, "Suministro FOB Cartagena");

  // Una CIFRA no es dinero: no pasa por el exponente de ninguna moneda. Si lo
  // hiciera, 12500.75 toneladas quedarían redondeadas a los centavos del
  // dólar, que para una cifra de tres decimales sería una pérdida de dato.
  assert.equal(f[1].kind, "CIFRA");
  assert.equal(f[1].number_value, "12500.75");
  assert.equal(f[1].amount_minor, null);

  // UN VALOR SÍ ES DINERO, Y ESTA ES LA ASERCIÓN QUE MÁS IMPORTA DEL ARCHIVO.
  //
  // Llega escrito como lo escribe un colombiano —«1.250,50»— y tiene que
  // quedar en unidades menores: 125050 centavos de dólar. Guardado como texto
  // sería una cifra que no se puede sumar ni comparar con el anticipo que
  // respalda, y que `Number()` leería como 1,25.
  assert.equal(f[2].kind, "VALOR");
  assert.equal(f[2].amount_minor, 125050);
  assert.equal(f[2].currency_code, "USD");
  assert.equal(f[2].number_value, null);
});

test("un valor en otra moneda guarda su moneda, y con su exponente", async () => {
  // El yen no tiene decimales. Si el campo heredara el exponente del dólar,
  // 1500 yenes quedarían como 150000 y la proforma diría cien veces más.
  const r = await conProyecto([
    { label: "Anticipo en yenes", kind: "VALOR", amount_minor: 1500, currency_code: "JPY" },
  ]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.project_fields[0].amount_minor, 1500);
  assert.equal(r.body.project_fields[0].currency_code, "JPY");
});

test("una cifra de proyecto en CERO entra: no es una tasa de cambio", async () => {
  // DEFECTO MÍO, ENCONTRADO ANTES DE EMPUJAR Y POR PROBAR LOS BORDES.
  //
  // La primera versión leía la CIFRA con `parseRate`, el lector de tasas de
  // cambio, porque ya sabía leer «12.500,75». Y `parseRate` rechaza el cero y
  // los negativos con razón: una tasa en cero es una división por cero
  // esperando a ocurrir.
  //
  // Una cifra de proyecto no tiene esa regla. «Días de demora: 0» es un dato,
  // y el mensaje habría dicho «una tasa de cambio debe ser mayor que cero» en
  // un campo que dice «Días». Tomar prestada una función por lo que sabe hacer
  // y heredarle de paso sus reglas es la clase de defecto que este repositorio
  // paga una y otra vez.
  const r = await conProyecto([
    { label: "Días de demora", kind: "CIFRA", value: "0" },
    // Con PUNTO decimal, no con coma. Una coma en una cifra sin moneda es
    // ambigua por la regla que este repositorio ya tenía —ver la prueba de la
    // cifra ambigua, más abajo— y mi primera versión de esta prueba la escribió
    // con coma, así que la regla la rechazó con razón. No fue el código el que
    // cedió: fue la prueba la que estaba usando el formato que la regla prohíbe.
    { label: "Variación sobre lo proyectado", kind: "CIFRA", value: "-3.5" },
  ]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.project_fields[0].number_value, "0");
  assert.equal(r.body.project_fields[1].number_value, "-3.5");
});

test("una cifra ambigua se rechaza en vez de adivinarse", async () => {
  // DEFECTO 44, la misma clase y por el mismo motivo: «una cantidad no tiene
  // moneda con la que resolver la ambigüedad». Un funcionario colombiano que
  // llena una proforma en dólares escribe «12.500» toneladas queriendo decir
  // doce mil quinientas, y con la convención del dólar eso es 12,5: la
  // proforma saldría por la milésima parte y cuadrando consigo misma.
  //
  // Lo encontré revisando mi propio cambio contra el defecto que el
  // repositorio ya tenía documentado, no porque algo fallara.
  const r = await conProyecto([
    { label: "Toneladas del proyecto", kind: "CIFRA", value: "12.500" }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /dos maneras/);
  assert.match(r.body.error, /12500/, "el mensaje tiene que mostrar cómo escribirla");
});

test("un campo sin etiqueta no entra", async () => {
  // Un número suelto en la proforma del cliente, sin decir de qué es, no es
  // información del proyecto: es un número suelto.
  const r = await conProyecto([{ label: "  ", kind: "CIFRA", value: "10" }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /etiqueta/);
});

test("un valor ilegible no entra, y dice cuál", async () => {
  const r = await conProyecto([
    { label: "Alcance", kind: "TEXTO", value: "ok" },
    { label: "Anticipo", kind: "VALOR", amount_minor: "mil dólares" },
  ]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  // El mensaje nombra la etiqueta y el número del campo: con tres campos en el
  // formulario, «un campo es inválido» obliga a adivinar cuál.
  assert.match(r.body.error, /campo 2 del proyecto/);
  assert.match(r.body.error, /Anticipo/);
});

test("UN SOLO LECTOR: el importe del proyecto llega en unidades menores", async () => {
  // DEFECTO MÍO, Y DE LOS CAROS. LO MEDÍ ANTES DE EMPUJAR.
  //
  // Mi primera versión aceptaba el importe como TEXTO y lo leía en el servidor
  // con el motor de dinero. Parecía una comodidad. Lo que hacía era poner un
  // SEGUNDO lector del mismo texto, porque la pantalla ya lo lee con
  // `frontend/src/money.js` para avisar antes de guardar. Y no coinciden:
  //
  //   «12.500» en un documento en dólares
  //       pantalla → 12.500,00   (tres dígitos no caben en los decimales del
  //                               dólar, así que el punto agrupa miles)
  //       servidor → 12,50       (con la convención del dólar el punto es el
  //                               separador decimal)
  //
  // Mil veces de diferencia, en silencio, con la pantalla mostrando una cifra
  // y el documento guardando otra. Yo mismo había escrito en el código de esa
  // pantalla que «dos lectores del mismo texto son dos resultados el día que
  // uno cambie»: el día era el mismo.
  //
  // La corrección no fue arreglar uno de los dos lectores, fue NO TENER DOS.
  // Este módulo ya lo había decidido en todas partes —`unit_price_minor`,
  // `freight_minor`, `insurance_minor`— y el campo nuevo se somete a la misma
  // convención en lugar de abrir una excepción.
  const texto = await conProyecto([
    { label: "Anticipo", kind: "VALOR", value: "12.500" }], { currency_code: "USD" });
  assert.equal(texto.status, 400, JSON.stringify(texto.body));
  assert.match(texto.body.error, /unidades menores enteras/);
  // Y el mensaje dice POR QUÉ, no solo qué: quien integra por API necesita
  // saber que la conversión es suya, o va a insistir con el texto.
  assert.match(texto.body.error, /dos lecturas del mismo texto/);

  // Y en unidades menores entra exacto, sin que ninguna convención opine.
  const menores = await conProyecto([
    { label: "Anticipo", kind: "VALOR", amount_minor: 1250000 }], { currency_code: "USD" });
  assert.equal(menores.status, 201, JSON.stringify(menores.body));
  assert.equal(menores.body.project_fields[0].amount_minor, 1250000);
});

test("una clase inventada no entra", async () => {
  const r = await conProyecto([{ label: "Algo", kind: "FECHA", value: "2026-01-01" }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /TEXTO, CIFRA o VALOR/);
});

test("un campo de proyecto malo NO gasta un consecutivo de documento", async () => {
  // Es la razón de que la validación vaya antes de abrir la transacción. Un
  // consecutivo gastado por un dato mal tecleado deja un hueco en la
  // numeración de los documentos comerciales, y el hueco no se puede devolver.
  const antes = db.prepare("SELECT last_seq FROM doc_id_sequences WHERE type = 'PROFORMA'").get().last_seq;
  const r = await conProyecto([{ label: "Anticipo", kind: "VALOR", value: "no es plata" }]);
  assert.equal(r.status, 400);
  const despues = db.prepare("SELECT last_seq FROM doc_id_sequences WHERE type = 'PROFORMA'").get().last_seq;
  assert.equal(despues, antes, "el consecutivo se movió con un documento que no se creó");
});

test("sin campos de proyecto la proforma sigue saliendo", async () => {
  // La respuesta dice «debe PERMITIR agregar», no «debe exigir». Volver
  // obligatorio el proyecto habría trabado la proforma de una venta normal,
  // que es la mayoría.
  const r = await conProyecto(undefined);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.project_fields, []);
});

test("project_fields que no es una lista se rechaza en vez de ignorarse", async () => {
  // Ignorarlo en silencio perdería los datos del proyecto sin avisar, y quien
  // los escribió creería que están en el documento.
  const r = await conProyecto({ label: "Alcance", kind: "TEXTO", value: "x" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /lista/);
});

// ─── GOS-96 · «ASÍ NO EMITIMOS FACTURA FINAL PARA LOS ANTICIPOS» ────────────

test("un anticipo con factura comercial se rechaza", async () => {
  // Es la frase de la respuesta 17 que explica PARA QUÉ pidió el generador, y
  // lo único de ella que se puede volver comprobación. Antes el documento no
  // distinguía un anticipo de una venta, así que nada impedía cobrar el
  // anticipo con una factura comercial: justo lo que él no quiere.
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get().id;
  const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "COMMERCIAL_INVOICE", purpose: "ANTICIPO",
    legal_entity_id: sede, client_id: cliente(),
    currency_code: "USD", issue_date: "2026-12-08", lines: [LINEA] }});
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /PROFORMA/);
  // El mensaje tiene que decir las DOS salidas: cambiar el tipo, o cambiar el
  // propósito si esto no era un anticipo. Un bloqueo con una sola salida se
  // resuelve mintiendo en el campo que el sistema no revisa.
  assert.match(r.body.error, /propósito a VENTA/);
});

test("el anticipo con proforma entra y queda marcado como anticipo", async () => {
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get().id;
  const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "PROFORMA", purpose: "ANTICIPO",
    legal_entity_id: sede, client_id: cliente(),
    currency_code: "USD", issue_date: "2026-12-08", lines: [LINEA],
    project_fields: [{ label: "Anticipo 40% acordado", kind: "VALOR",
                       amount_minor: 420000 }] }});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.purpose, "ANTICIPO");
  assert.equal(r.body.project_fields[0].amount_minor, 420000);
});

test("el documento que no dice propósito sigue siendo una venta", async () => {
  // La migración no puede cambiarle el significado a lo ya emitido. Si el
  // valor por omisión fuera otro, todos los documentos anteriores pasarían a
  // declarar algo que nadie dijo de ellos.
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get().id;
  const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "PROFORMA", legal_entity_id: sede, client_id: cliente(),
    currency_code: "USD", issue_date: "2026-12-08", lines: [LINEA] }});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.purpose, "VENTA");
});

test("un propósito inventado se rechaza", async () => {
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get().id;
  const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "PROFORMA", purpose: "ABONO", legal_entity_id: sede, client_id: cliente(),
    currency_code: "USD", issue_date: "2026-12-08", lines: [LINEA] }});
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /VENTA, ANTICIPO o SALDO/);
});

test("el saldo SÍ puede ser factura comercial", async () => {
  // El anticipo se pide con proforma; el SALDO es el cobro real de la venta y
  // no hay nada en la respuesta que lo mande a proforma. Bloquearlo también
  // habría sido extender la regla por simetría, que es inventar.
  const sede = db.prepare("SELECT id FROM legal_entities WHERE seeded = 1 LIMIT 1").get().id;
  const r = await call("POST", "/finance/commercial-documents", { token: ADMIN.token, body: {
    document_type: "COMMERCIAL_INVOICE", purpose: "SALDO",
    legal_entity_id: sede, client_id: cliente(),
    currency_code: "USD", issue_date: "2026-12-08", lines: [LINEA] }});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.purpose, "SALDO");
});

test("los campos del proyecto siguen con el documento después de emitirlo", async () => {
  // Emitir bloquea el contenido comercial. Si los campos se perdieran al
  // emitir, el cliente recibiría la proforma sin los datos del proyecto, que
  // es justo lo que el dueño pidió que llevara.
  const creada = await conProyecto([
    { label: "Alcance", kind: "TEXTO", value: "Suministro FOB Cartagena" }]);
  assert.equal(creada.status, 201, JSON.stringify(creada.body));
  const r = await call("POST", `/finance/commercial-documents/${creada.body.id}/issue`,
    { token: ADMIN.token, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.lifecycle_status, "ISSUED");
  assert.equal(r.body.project_fields.length, 1);
  assert.equal(r.body.project_fields[0].text_value, "Suministro FOB Cartagena");
});

});
