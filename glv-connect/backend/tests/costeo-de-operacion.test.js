"use strict";
// ─── GOS-491 · EL COSTEO DE UNA OPERACIÓN ───────────────────────────────────
//
// Cierra la Tarea 6 de la cola. El motivo largo de por qué es una tabla nueva y
// no una extensión de `agro_costings` está en el esquema; lo que se defiende
// acá son las reglas.
//
//   1. CONTROL POSITIVO · se abre, se agregan líneas y el total es la suma.
//      Sin esto, todo lo demás pasaría con el módulo devolviendo ceros: es el
//      error que ya cometí varias veces en esta corrida.
//
//   2. OTRA MONEDA EXIGE SU TASA, con fuente. Y EL TOTAL SUMA LO CONVERTIDO,
//      nunca los importes originales: sumar dólares con pesos da un número que
//      no es nada. Ésta es la que más plata distorsiona.
//
//   3. EL INCOTÉRMINO AVISA. A un CIF no se le suman flete ni seguro: ya los
//      trae. Ese defecto ya se cerró una vez en agro —«un costeo inflado sin un
//      solo aviso, y el precio de venta sale de ahí»— y acá se vuelve a cerrar.
//      AVISA Y NO BLOQUEA, porque a veces hay un flete interno ADEMÁS del
//      internacional, y bloquear sería inventar una regla del negocio.
//
//   4. EL COSTEO CERRADO NO SE TOCA. Es contra el que ya se cotizó.
//
//   5. NO CRUZA DE EMPRESA. Un costeo es la estructura de costo con la que se
//      compite: que una empresa del grupo vea la de otra es la fuga que más
//      cuesta.
//
//   6. EL COSTO POR UNIDAD SOLO CON CANTIDAD, y cuando no la hay SE DICE. Un
//      Infinity o un NaN se imprimen como si fueran una cifra.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-costeo-operacion";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const cst = require("../services/operationCosting");

let srv, call;
before(async () => {
  const x = await H.start(H.makeApp());
  srv = x.server; call = H.client(x.base);
});
after(() => srv.close());

const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'CSTB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('CSTB', 'Otra del grupo para costeo', 'PROPIA')`).run().lastInsertRowid;
})();

const DE_A = H.seed("cst_de_a", "SUPER_ADMIN");
const DE_B = H.seed("cst_de_b", "SUPER_ADMIN", { orgId: ORG_B });
const ORG_A = DE_A.organization_id;

let n = 0;
function operacion({ org = ORG_A, incoterm = "FOB", cantidad = 500,
                     moneda = "COP" } = {}) {
  return db.prepare(`INSERT INTO operations_spine
      (operation_code, organization_id, operation_kind, client_name, product,
       quantity, uom, incoterm, currency, stage, status, created_by)
    VALUES (?,?, 'IMPORTACION', 'Cliente', 'Urea', ?, 'TM', ?, ?, 'COSTOS',
            'ABIERTA', ?)`)
    .run(`OPC-${++n}`, org, cantidad, incoterm, moneda, DE_A.id).lastInsertRowid;
}

describe("El costeo de una operación", () => {

// ─── 1 · CONTROL POSITIVO ──────────────────────────────────────────────────

test("se abre, se agregan líneas y el total es la suma", () => {
  const op = operacion();
  const c = cst.abrir({ operationId: op }, DE_A);
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.currency, "COP");

  const l1 = cst.agregarLinea({ costingId: c.costing_id, category: "ORIGEN",
    concept: "Mercancía FOB", amount_minor: 100000000 }, DE_A);
  assert.equal(l1.ok, true, JSON.stringify(l1));
  const l2 = cst.agregarLinea({ costingId: c.costing_id, category: "PUERTO",
    concept: "Cargue y descargue", amount_minor: 5000000 }, DE_A);
  assert.equal(l2.ok, true, JSON.stringify(l2));

  const r = cst.resumen(c.costing_id, DE_A);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.total_minor, 105000000,
    `el control positivo falló: el total no es la suma: ${JSON.stringify(r.por_categoria)}`);
  assert.equal(r.por_categoria.ORIGEN, 100000000);
  assert.equal(r.por_categoria.PUERTO, 5000000);
  // 1.050.000,00 entre 500 TM = 2.100,00 por TM → 210000 en unidades menores.
  assert.equal(r.costo_por_unidad_minor, 210000,
    `el costo por tonelada no cuadra: ${r.costo_por_unidad_minor}`);
});

// ─── 2 · OTRA MONEDA EXIGE SU TASA, Y EL TOTAL SUMA LO CONVERTIDO ──────────

test("una línea en otra moneda sin tasa se rechaza, y dice por qué", () => {
  const c = cst.abrir({ operationId: operacion() }, DE_A);
  const r = cst.agregarLinea({ costingId: c.costing_id, category: "FLETE",
    concept: "Flete marítimo", amount_minor: 120000, currency: "USD" }, DE_A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "TASA_REQUERIDA", JSON.stringify(r));
  assert.match(r.detail, /volver a calcular/,
    "el motivo tiene que decir qué se pierde, no solo que falta un campo");
});

test("con tasa pero sin fuente tampoco: una tasa sin fuente no se audita", () => {
  const c = cst.abrir({ operationId: operacion() }, DE_A);
  const r = cst.agregarLinea({ costingId: c.costing_id, category: "FLETE",
    concept: "Flete", amount_minor: 120000, currency: "USD", rate: 4000 }, DE_A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "FUENTE_DE_TASA_REQUERIDA", JSON.stringify(r));
});

test("el total suma lo CONVERTIDO, no los importes originales", () => {
  // LA QUE MÁS PLATA DISTORSIONA. 1.200 dólares a 4.000 son 4.800.000 pesos.
  // Si el total sumara el importe original, daría 120.000 «pesos» —el número
  // en centavos de dólar— y el costeo saldría cuarenta veces más barato.
  const c = cst.abrir({ operationId: operacion() }, DE_A);
  cst.agregarLinea({ costingId: c.costing_id, category: "ORIGEN",
    concept: "Mercancía", amount_minor: 1000000 }, DE_A);
  const l = cst.agregarLinea({ costingId: c.costing_id, category: "FLETE",
    concept: "Flete marítimo", amount_minor: 120000, currency: "USD",
    rate: 4000, rate_source: "TRM del 2026-12-18" }, DE_A);
  assert.equal(l.ok, true, JSON.stringify(l));
  assert.equal(l.amount_target_minor, 480000000,
    `la conversión no cuadra: 1.200 USD a 4.000 son 4.800.000 COP`);

  const r = cst.resumen(c.costing_id, DE_A);
  assert.equal(r.total_minor, 1000000 + 480000000,
    `el total no suma lo convertido: ${r.total_minor}`);
  assert.notEqual(r.total_minor, 1000000 + 120000,
    "el total sumó dólares con pesos: ese número no es nada");

  // Y la conversión queda registrada, para que se pueda volver a calcular.
  assert.equal(r.conversiones.length, 1);
  assert.equal(r.conversiones[0].rate, 4000);
  assert.match(r.conversiones[0].rate_source, /TRM/);
  assert.deepEqual([...r.monedas_de_origen].sort(), ["COP", "USD"]);
});

// ─── 3 · EL INCOTÉRMINO AVISA ──────────────────────────────────────────────

test("a un CIF se le avisa que el flete ya va incluido", () => {
  const c = cst.abrir({ operationId: operacion({ incoterm: "CIF" }) }, DE_A);
  const r = cst.agregarLinea({ costingId: c.costing_id, category: "FLETE",
    concept: "Flete marítimo", amount_minor: 4000000 }, DE_A);
  // AVISA Y NO BLOQUEA: a veces hay un flete interno además del internacional.
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.aviso && /YA INCLUYE/.test(r.aviso),
    `no avisó del doble conteo: ${JSON.stringify(r)}`);
  assert.match(r.aviso, /precio de venta/,
    "el aviso tiene que decir la consecuencia, no solo el hecho");
});

test("a un FOB no se le avisa nada: el flete sí falta sumarlo", () => {
  const c = cst.abrir({ operationId: operacion({ incoterm: "FOB" }) }, DE_A);
  const r = cst.agregarLinea({ costingId: c.costing_id, category: "FLETE",
    concept: "Flete marítimo", amount_minor: 4000000 }, DE_A);
  assert.equal(r.ok, true);
  assert.equal(r.aviso, undefined,
    "avisó donde no correspondía: un aviso que sale siempre se aprende a ignorar");
});

test("un incotérmino desconocido se dice, y NO se trata como que no incluye nada", () => {
  // El defecto original en agro: «CF» o «cif» se trataban como FOB y se les
  // volvía a sumar lo que ya traían.
  const c = cst.abrir({ operationId: operacion({ incoterm: "CF" }) }, DE_A);
  const r = cst.agregarLinea({ costingId: c.costing_id, category: "FLETE",
    concept: "Flete", amount_minor: 1000 }, DE_A);
  assert.ok(r.aviso && /no está en el catálogo/.test(r.aviso),
    `no avisó del incotérmino desconocido: ${JSON.stringify(r)}`);
  assert.match(r.aviso, /NO significa que no/,
    "tiene que decir que el silencio no es un «no incluye nada»");
});

test("el incotérmino en minúscula se reconoce igual", () => {
  // Es el caso real que causó el defecto: `["CIF"].includes("cif")` es falso.
  const c = cst.abrir({ operationId: operacion({ incoterm: "cif" }) }, DE_A);
  const r = cst.agregarLinea({ costingId: c.costing_id, category: "SEGURO",
    concept: "Seguro", amount_minor: 500000 }, DE_A);
  assert.ok(r.aviso && /YA INCLUYE/.test(r.aviso),
    `un CIF en minúscula pasó como si no incluyera nada: ${JSON.stringify(r)}`);
});

// ─── 4 · EL COSTEO CERRADO NO SE TOCA ──────────────────────────────────────

test("un costeo cerrado no acepta líneas", () => {
  const c = cst.abrir({ operationId: operacion() }, DE_A);
  cst.agregarLinea({ costingId: c.costing_id, category: "OTRO",
    concept: "Algo", amount_minor: 1000 }, DE_A);
  const cierre = cst.cerrar(c.costing_id, DE_A);
  assert.equal(cierre.ok, true, JSON.stringify(cierre));

  const r = cst.agregarLinea({ costingId: c.costing_id, category: "PUERTO",
    concept: "Tardía", amount_minor: 9999 }, DE_A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "COSTEO_CERRADO", JSON.stringify(r));
});

test("un costeo sin líneas no se cierra: un cero que nadie puede cambiar", () => {
  const c = cst.abrir({ operationId: operacion() }, DE_A);
  const r = cst.cerrar(c.costing_id, DE_A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "COSTEO_SIN_LINEAS", JSON.stringify(r));
});

test("dos costeos abiertos de la misma operación, no", () => {
  const op = operacion();
  assert.equal(cst.abrir({ operationId: op }, DE_A).ok, true);
  const dos = cst.abrir({ operationId: op }, DE_A);
  assert.equal(dos.ok, false);
  assert.equal(dos.error, "YA_HAY_COSTEO_ABIERTO", JSON.stringify(dos));
});

// ─── 5 · NO CRUZA DE EMPRESA ───────────────────────────────────────────────

test("B no abre ni lee el costeo de una operación de A", () => {
  const op = operacion({ org: ORG_A });
  const c = cst.abrir({ operationId: op }, DE_A);
  assert.equal(c.ok, true, "el control positivo falló: A no pudo abrir el suyo");

  const deB = cst.abrir({ operationId: op }, DE_B);
  assert.equal(deB.ok, false);
  assert.equal(deB.error, "OPERACION_NO_ENCONTRADA",
    `B abrió un costeo sobre una operación de A: ${JSON.stringify(deB)}`);

  const leido = cst.resumen(c.costing_id, DE_B);
  assert.equal(leido.ok, false);
  assert.equal(leido.error, "COSTEO_NO_ENCONTRADO",
    "B leyó la estructura de costo de A, que es con la que A compite");
});

// ─── 7 · POR HTTP, QUE ES EL CONTRATO REAL ─────────────────────────────────
//
// El servicio puede estar perfecto y la ruta no llegar a él: un verbo mal
// escrito, una guarda de más, el orden de las rutas. Y el catálogo de
// categorías lo sirve el SERVIDOR para que la pantalla no lo copie: una lista
// escrita dos veces se desfasa, y entonces la pantalla ofrece una categoría
// que el servidor rechaza.

test("el ciclo completo funciona por HTTP", async () => {
  const op = operacion({ incoterm: "CIF" });
  const A = { token: DE_A.token };

  const abrir = await call("POST", `/operations-spine/${op}/costeo`, { ...A, body: {} });
  assert.equal(abrir.status, 200, JSON.stringify(abrir.body));
  const id = abrir.body.costing_id;
  assert.ok(id, `el control positivo falló: no devolvió el costeo: ${JSON.stringify(abrir.body)}`);

  const linea = await call("POST", `/operations-spine/costeo/${id}/lineas`,
    { ...A, body: { category: "FLETE", concept: "Flete marítimo",
                    amount_minor: 4000000 } });
  assert.equal(linea.status, 200, JSON.stringify(linea.body));
  // El aviso del doble conteo tiene que llegar hasta la pantalla.
  assert.match(String(linea.body.aviso || ""), /YA INCLUYE/,
    `el aviso del incotérmino no llegó por HTTP: ${JSON.stringify(linea.body)}`);

  const r = await call("GET", `/operations-spine/costeo/${id}`, A);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total_minor, 4000000);

  const cierre = await call("POST", `/operations-spine/costeo/${id}/cerrar`, { ...A, body: {} });
  assert.equal(cierre.status, 200, JSON.stringify(cierre.body));
});

test("el catálogo de categorías lo sirve el servidor", async () => {
  const r = await call("GET", "/operations-spine/costeo/catalogos",
                       { token: DE_A.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(Array.isArray(r.body.categorias) && r.body.categorias.includes("FLETE"),
    `el catálogo no llegó: ${JSON.stringify(r.body)}`);
  assert.ok(r.body.ya_traen_flete.includes("CIF"),
    "la pantalla necesita saber qué incotérminos ya traen flete para avisar " +
    "ANTES de que alguien escriba la línea");
});

test("B no lee por HTTP el costeo de A", async () => {
  const op = operacion({ org: ORG_A });
  const c = cst.abrir({ operationId: op }, DE_A);
  const r = await call("GET", `/operations-spine/costeo/${c.costing_id}`,
                       { token: DE_B.token });
  assert.notEqual(r.status, 200,
    `B leyó por HTTP la estructura de costo de A: ${JSON.stringify(r.body)}`);
});

// ─── 6 · EL COSTO POR UNIDAD SOLO CON CANTIDAD ─────────────────────────────

test("sin cantidad no hay costo por unidad, y se dice por qué", () => {
  const c = cst.abrir({ operationId: operacion({ cantidad: 0 }) }, DE_A);
  cst.agregarLinea({ costingId: c.costing_id, category: "ORIGEN",
    concept: "Mercancía", amount_minor: 5000000 }, DE_A);
  const r = cst.resumen(c.costing_id, DE_A);
  assert.equal(r.total_minor, 5000000, "el total sí tiene que salir");
  assert.equal(r.costo_por_unidad_minor, null,
    "dividió por cero: un Infinity se imprime como si fuera una cifra");
  assert.match(r.sin_costo_por_unidad, /cantidad/,
    "no dice por qué falta el costo por unidad");
});

});
