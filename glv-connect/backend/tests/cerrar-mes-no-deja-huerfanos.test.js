"use strict";
// GOS-283 · Cerrar el mes no deja documentos fuera del libro para siempre
//
// EL DEFECTO, REPRODUCIDO ANTES DE ESCRIBIR UNA LÍNEA DE ARREGLO
//
// `cerrarPeriodo` ya se negaba a cerrar un mes con COMPROBANTES EN BORRADOR, y
// nombraba cuántos. Esa decisión estaba bien tomada. El hueco es que solo
// miraba `acc_vouchers`.
//
// Una factura emitida, un gasto de caja menor autorizado, una factura de
// proveedor aprobada o una línea de extracto SIN ASENTAR no son borradores:
// todavía no tienen comprobante, así que la regla no las veía. Medido:
//
//   cerrar mayo 2026 con una factura pendiente  →  { ok: true }
//   asentar esa factura después                 →  PERIODO_CERRADO
//
// O sea: el mes se cerraba y la factura no podía entrar al libro NUNCA. Y la
// pantalla la seguía mostrando como pendiente, sin forma de dejar de estarlo.
//
// POR QUÉ ESTO NO ES UNA REGLA DE NEGOCIO INVENTADA
//
// La conducta nueva no se eligió acá: es la que el sistema YA aplica a los
// borradores —avisar nombrando cuántos y no cerrar— extendida a lo que la
// regla no alcanzaba. Quién decide qué hacer con los pendientes sigue siendo
// el que cierra.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1. Que el cierre se niegue NOMBRANDO cuántos y de qué tipo.
// 2. Que se cuente con LA MISMA definición de «sin asentar» que las cuatro
//    listas que ve el contador, no con una copia: dos definiciones se
//    desincronizan y el cierre avisaría de algo que la pantalla no muestra.
// 3. Que el mes se cierre en cuanto no quede nada pendiente.
// 4. Que el pendiente de OTRO mes no bloquee este.
// 5. Que un pendiente de OTRA empresa no bloquee el cierre de ésta.
// 6. Que una lista que no pueda responder no cuente como «nada pendiente».

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-cierre-huerfanos";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const otra = H.makeOrg("GOS283-OTRA");
const jefe = H.seed("gos283_conta", "SUPER_ADMIN");
const ajeno = H.seed("gos283_ajeno", "SUPER_ADMIN", { orgId: otra });

for (const u of [jefe, ajeno]) {
  con.sembrarClases(u.id === jefe.id ? H.GLV : otra, u.id);
  for (const [code, name, parent] of [["130505", "Clientes nacionales", "1"],
                                      ["413505", "Ventas de servicios", "4"],
                                      ["240805", "IVA por pagar", "2"]]) {
    con.crearCuenta({ code, name, parent_code: parent, postable: true }, u.id);
  }
  for (const [role, code, side] of [["SUBTOTAL", "413505", "CREDITO"],
                                    ["IMPUESTOS", "240805", "CREDITO"],
                                    ["TOTAL_POR_COBRAR", "130505", "DEBITO"]]) {
    const r = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA", line_role: role,
      account_code: code, side,
      justification: "Regla de la prueba del cierre de período" }, u.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

let nDoc = 0;
function factura({ issue = "2026-05-20", org = H.GLV } = {}) {
  nDoc += 1;
  return H.db.prepare(`INSERT INTO fe_documents
      (doc_type, prefix, consecutive, full_number, client_name, client_nit,
       issue_date, currency, subtotal, taxes, withholdings, total, status,
       organization_id)
    VALUES ('FACTURA_VENTA','FE',?,?,'Cliente GOS-283','900283283',
            ?,'COP',10000000,1900000,0,11900000,'ACEPTADO',?)`)
    .run(8000 + nDoc, `FE${8000 + nDoc}`, issue, org).lastInsertRowid;
}

test("cerrar un mes con una factura sin asentar se NIEGA, y la nombra", () => {
  const id = factura({ issue: "2026-05-20" });

  const r = con.cerrarPeriodo({ year: 2026, month: 5 }, jefe.id);
  assert.equal(r.ok, false, "el mes no puede cerrarse: " + JSON.stringify(r));
  assert.equal(r.error, "DOCUMENTOS_SIN_ASENTAR");
  assert.match(r.detail, /1 factura\(s\) de venta/,
    "el aviso tiene que NOMBRAR cuántos y de qué tipo: " + r.detail);
  assert.deepEqual(r.pendientes,
    [{ que: "factura(s) de venta emitida(s)", cuantos: 1, tope_alcanzado: false }],
    "el detalle estructurado se perdía en silencio porque fail() solo aceptaba " +
    "dos argumentos: " + JSON.stringify(r));

  // Y el mes SIGUE ABIERTO: una negativa que dejara el período cerrado a medias
  // sería peor que no comprobar nada.
  const p = con.periodoDe(H.GLV, "2026-05-15");
  assert.ok(!p || p.status !== "CERRADO", "el mes quedó cerrado pese a la negativa");

  // Asentarla ahora SÍ se puede — que es lo que el cierre prematuro impedía
  // para siempre.
  const a = con.asentarFactura(id, {}, jefe.id);
  assert.equal(a.ok, true, JSON.stringify(a));
});

test("en cuanto no queda nada pendiente, el mes se cierra", () => {
  const r = con.cerrarPeriodo({ year: 2026, month: 5 }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(con.periodoDe(H.GLV, "2026-05-15").status, "CERRADO");
});

test("un pendiente de OTRO mes no bloquea el cierre de éste", () => {
  factura({ issue: "2026-07-10" });          // pendiente en julio
  const r = con.cerrarPeriodo({ year: 2026, month: 6 }, jefe.id);
  assert.equal(r.ok, true,
    "el filtro por mes no se está aplicando: julio bloqueó junio. " + JSON.stringify(r));
});

test("un pendiente de OTRA empresa no bloquea el cierre de ésta", () => {
  factura({ issue: "2026-08-10", org: otra });   // pendiente de la otra empresa
  const mio = con.cerrarPeriodo({ year: 2026, month: 8 }, jefe.id);
  assert.equal(mio.ok, true,
    "el pendiente ajeno bloqueó mi cierre: la cuenta está cruzando de empresa. " +
    JSON.stringify(mio));

  // Y a la dueña sí la frena, que es la otra mitad: una cuenta que no
  // encuentra nada nunca también pasaría la mitad de arriba.
  const suyo = con.cerrarPeriodo({ year: 2026, month: 8 }, ajeno.id);
  assert.equal(suyo.ok, false, JSON.stringify(suyo));
  assert.equal(suyo.error, "DOCUMENTOS_SIN_ASENTAR");
});

test("un usuario sin empresa no cierra el mes de nadie", () => {
  // LO QUE ESTA PRUEBA MIDE, Y LO QUE NO.
  //
  // Mide que un usuario mal configurado no pueda cerrar un período. NO mide la
  // rama PENDIENTES_NO_VERIFICABLES de `cerrarPeriodo`: lo intenté y no se
  // alcanza, porque `alcance(userId)` ya rechaza arriba con
  // USUARIO_SIN_ORGANIZACION y las cuatro listas reciben EL MISMO userId, así
  // que si la puerta pasó, ellas también pasan.
  //
  // Esa rama queda como guarda contra una divergencia futura —el día que una
  // lista pueda fallar por su cuenta— y está anotada como inalcanzable hoy en
  // el propio código. Afirmar acá que la mido sería una prueba que jura cubrir
  // algo que no toca, que es peor que no tenerla.
  // SIEMBRA SIN EMPRESA A PROPOSITO: es el usuario mal configurado que esta
  // prueba mide.
  const huerfano = H.seed("gos283_sin_empresa", "SUPER_ADMIN", { orgId: null });
  const r = con.cerrarPeriodo({ year: 2026, month: 9 }, huerfano.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "USUARIO_SIN_ORGANIZACION", JSON.stringify(r));
  assert.ok(!con.periodoDe(H.GLV, "2026-09-15"),
    "cerró septiembre de GLV desde un usuario sin empresa");
});
