"use strict";
// GOS-284 · Un documento de un mes cerrado se puede asentar, y la pantalla lo dice
//
// LO QUE ESTABA ROTO
//
// GOS-283 cerró el camino de ida: no se cierra un mes con documentos sin
// asentar. Queda el de vuelta — un documento que LLEGA fechado en un mes ya
// cerrado, que es lo normal con una factura de proveedor que aparece tarde.
//
// Medido antes de tocar nada:
//
//   factura del 2026-05-20, mayo cerrado
//   asentarla con su fecha          →  PERIODO_CERRADO
//   asentarla con fecha de noviembre →  ok
//
// O sea: el sistema YA tenía la salida correcta —asentar en el mes abierto— y
// las cuatro pantallas no la ofrecían: mandaban `body: {}`, la lista decía
// «listo para asentar», y el botón volvía con el error.
//
// POR QUÉ ESTO NO ES UNA REGLA DE NEGOCIO INVENTADA
//
// No se elige ninguna fecha: `periodo_cerrado` avisa y la persona teclea la
// fecha. Poner hoy por omisión movería un ingreso de mes sin que nadie lo
// decidiera, y en qué mes cae un ingreso no es un detalle de presentación.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1. Que `periodo_cerrado` sea verdadero solo para el mes cerrado.
// 2. Que NO apague `se_puede_asentar`: el documento sí se puede asentar.
// 3. Que la marca no cruce de empresa: el mes cerrado de una no marca a la otra.
// 4. Que asentar con otra fecha funcione y con la propia se niegue.
// 5. Que las cuatro pantallas manden la fecha y no habiliten el botón sin ella.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-mes-cerrado";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const otra = H.makeOrg("GOS284-OTRA");
const jefe = H.seed("gos284_conta", "SUPER_ADMIN");
const ajeno = H.seed("gos284_ajeno", "SUPER_ADMIN", { orgId: otra });

for (const [u, org] of [[jefe, H.GLV], [ajeno, otra]]) {
  con.sembrarClases(org, u.id);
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
      justification: "Regla de la prueba del mes cerrado" }, u.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

let nDoc = 0;
function factura({ issue, org = H.GLV } = {}) {
  nDoc += 1;
  return H.db.prepare(`INSERT INTO fe_documents
      (doc_type, prefix, consecutive, full_number, client_name, client_nit,
       issue_date, currency, subtotal, taxes, withholdings, total, status,
       organization_id)
    VALUES ('FACTURA_VENTA','FE',?,?,'Cliente GOS-284','900284284',
            ?,'COP',10000000,1900000,0,11900000,'ACEPTADO',?)`)
    .run(9100 + nDoc, `FE${9100 + nDoc}`, issue, org).lastInsertRowid;
}

// Mayo se cierra ANTES de que llegue la factura de mayo, que es el caso real.
test("preparación: mayo 2026 queda cerrado en GLV, con el mes vacío", () => {
  const r = con.cerrarPeriodo({ year: 2026, month: 5 }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("la lista marca el mes cerrado SIN decir que no se puede asentar", () => {
  const tarde = factura({ issue: "2026-05-20" });   // llegó tarde
  const normal = factura({ issue: "2026-11-20" });  // mes abierto

  const l = con.documentosSinAsentar(jefe.id).documentos;
  const a = l.find(x => x.id === tarde);
  const b = l.find(x => x.id === normal);
  assert.ok(a && b, "faltan documentos en la lista: " + JSON.stringify(l));

  assert.equal(a.periodo_cerrado, true, "no marcó el mes cerrado: " + JSON.stringify(a));
  assert.equal(b.periodo_cerrado, false, "marcó un mes abierto como cerrado: " + JSON.stringify(b));

  // La mitad que importa: NO se apaga. Apagarlo diría que el documento no se
  // puede asentar, y sí se puede — con otra fecha de comprobante.
  assert.equal(a.se_puede_asentar, true,
    "el aviso apagó el botón: eso miente al revés. " + JSON.stringify(a));
});

test("asentarla con su propia fecha se niega; con la del mes abierto, entra", () => {
  const tarde = factura({ issue: "2026-05-20" });

  const conSuFecha = con.asentarFactura(tarde, {}, jefe.id);
  assert.equal(conSuFecha.ok, false, JSON.stringify(conSuFecha));
  assert.equal(conSuFecha.error, "PERIODO_CERRADO");

  const enElAbierto = con.asentarFactura(tarde, { voucherDate: "2026-11-30" }, jefe.id);
  assert.equal(enElAbierto.ok, true, JSON.stringify(enElAbierto));

  // Y el asiento queda en el mes que se eligió, no en el del documento: si
  // entrara en mayo, el mes cerrado habría cambiado después de declararse.
  const v = con.comprobante(enElAbierto.id, jefe.id).comprobante;
  assert.equal(String(v.voucher_date).slice(0, 7), "2026-11",
    "el asiento no quedó en el mes elegido: " + JSON.stringify(v));
});

test("el mes cerrado de una empresa no marca los documentos de la otra", () => {
  const suyo = factura({ issue: "2026-05-20", org: otra });   // otra empresa, mayo
  const l = con.documentosSinAsentar(ajeno.id).documentos;
  const d = l.find(x => x.id === suyo);
  assert.ok(d, "la otra empresa no ve su propio documento: " + JSON.stringify(l));
  assert.equal(d.periodo_cerrado, false,
    "el cierre de GLV marcó un documento de otra empresa: la consulta de meses " +
    "cerrados está cruzando de empresa. " + JSON.stringify(d));

  // Y la otra mitad: cerrado el mes en SU empresa, sí se marca. Sin esto, una
  // consulta que no encontrara nunca nada también pasaría la mitad de arriba.
  assert.equal(con.cerrarPeriodo({ year: 2026, month: 4 }, ajeno.id).ok, true);
  const abril = factura({ issue: "2026-04-15", org: otra });
  const m = con.documentosSinAsentar(ajeno.id).documentos.find(x => x.id === abril);
  assert.equal(m.periodo_cerrado, true, JSON.stringify(m));
});

test("todo panel que contabiliza usa la pieza compartida de la fecha", () => {
  // De FORMA, como las demás pruebas de pantalla de este repositorio: el suite
  // no ejecuta React. Mide que la pieza compartida esté usada en TODOS los
  // paneles que contabilizan, que es lo que se desincroniza cuando la regla se
  // copia.
  //
  // GOS-292 · ESTA PRUEBA CAMBIÓ DE NÚMERO, Y NO POR CONVENIENCIA.
  //
  // Decía «cuatro» y exigía exactamente cuatro usos. Al agregar los dos paneles
  // del anticipo del cliente se puso roja —que es exactamente para lo que
  // está—. Lo que cambió no es la regla: los dos paneles nuevos NO repiten la
  // tabla, van por un componente compartido —`SinAsentarGenerico`— que usa la
  // pieza una vez para los dos.
  //
  // Así que lo que se mide ahora no es un número de paneles sino la propiedad
  // que importa: que NINGÚN sitio que contabilice mande la fecha por su cuenta.
  // Se comprueba contando los `apiFetch` de contabilizar y exigiendo que todos
  // pasen por `fechaAsiento.cuerpo(`.
  // ─── GOS-516 · SIN COMENTARIOS, Y NO ES COSMÉTICO ─────────────────────────
  //
  // Esta prueba cuenta patrones en el fuente. Leyéndolo crudo, un COMENTARIO
  // que mencione `fechaAsiento.Celda` cuenta como un uso real.
  //
  // Eso falla en las dos direcciones. Me rompió la prueba cuando escribí el
  // patrón dentro de un comentario explicativo —molesto pero visible—. La
  // dirección peligrosa es la otra: un comentario puede SATISFACER la cuenta
  // sin que el aviso exista en pantalla, y entonces la prueba queda verde
  // defendiendo algo que no está.
  //
  // Quitar los comentarios antes de contar cierra las dos.
  const crudo = fs.readFileSync(
    path.join(__dirname, "..", "..", "frontend", "src", "components", "Contabilidad.jsx"),
    "utf8");
  const src = crudo
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

  assert.ok(/function useFechaDeAsiento\(\)/.test(src),
    "desapareció la pieza compartida de la fecha de asiento");

  // Todo POST a una ruta `/post` tiene que llevar el cuerpo de la pieza. Un
  // `body: {}` o un cuerpo propio es el defecto volviendo.
  const posts = [...src.matchAll(/apiFetch\(\s*`?[^`"')]*\/post`?,\s*\{[^}]*body:\s*([^,}]+)/g)]
    .map(m => m[1].trim());
  // CINCO Y NO SEIS, y la diferencia es el punto de este cambio: hay SEIS
  // paneles que contabilizan y CINCO sitios de código que lo hacen, porque los
  // dos del anticipo comparten uno. Puse seis y la prueba lo dijo.
  assert.ok(posts.length >= 5,
    `solo encontró ${posts.length} llamadas de contabilizar y hay al menos cinco: ` +
    `la expresión dejó de casar y esta prueba está verde sin medir nada`);
  const sueltas = posts.filter(b => !/fechaAsiento\.cuerpo\(/.test(b));
  assert.deepEqual(sueltas, [],
    "Hay paneles que contabilizan mandando un cuerpo propio en vez del de la " +
    "pieza compartida: con el mes cerrado, el botón volverá con PERIODO_CERRADO.\n  " +
    sueltas.join("\n  "));

  // Y que cada uso de la pieza venga con su freno y su aviso: recoger la fecha
  // sin frenar el botón manda una fecha vacía, que es peor que no ofrecerla.
  const usos = (src.match(/const fechaAsiento = useFechaDeAsiento\(\);/g) || []).length;
  assert.equal((src.match(/fechaAsiento\.falta\(/g) || []).length, usos,
    "hay usos de la pieza sin freno del botón");
  assert.equal((src.match(/<fechaAsiento\.Celda fila=\{/g) || []).length, usos,
    "hay usos de la pieza sin el aviso en pantalla");

  // Y lo que la pieza NO debe hacer: elegir la fecha por su cuenta.
  const i = src.indexOf("function useFechaDeAsiento()");
  const pieza = src.slice(i, src.indexOf("\n}\n", i));
  assert.ok(!/hoy\(\)|new Date\(/.test(pieza),
    "la pieza empezó a poner una fecha por omisión: eso mueve un ingreso de mes " +
    "sin que nadie lo decida");
});
