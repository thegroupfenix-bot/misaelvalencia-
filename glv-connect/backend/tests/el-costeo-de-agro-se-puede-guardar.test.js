"use strict";
// GOS-319 · El costeo de agro se podía calcular y no se podía guardar.
//
// LA ÚLTIMA DE LAS CATORCE
//
// `POST /agro/costings` no lo llamaba ninguna pantalla. El panel calcula el
// VALOR EN ADUANA —FOB, flete, seguro, incoterm— y nada más: el costeo completo,
// que es el que lleva arancel, IVA, merma, costos en puerto, margen y precio de
// venta por tonelada, no se podía guardar.
//
// Y ésta es la escritura cuya ausencia rompe una cadena entera. El comentario de
// la ruta lo dice: «la etapa COSTOS de la cadena no tenía de dónde sacar el
// dato». Se podía calcular en pantalla, mirar el número, y perderlo.
//
// POR QUÉ NO BASTABA CON «AGREGAR UN BOTÓN DE GUARDAR»
//
// El panel calcula con `POST /agro/cif`, que toma CUATRO cifras. El costeo
// completo toma DOCE, y el servicio las lee todas con el lector de cifras —la
// TRM aparte, con su propio rango de plausibilidad del par peso/dólar—. Un botón
// de guardar sobre el formulario de cuatro campos habría guardado un costeo con
// ocho ceros: arancel cero, IVA cero, margen cero. Un costeo con margen cero no
// es un costeo incompleto, es uno que dice que se vende al costo.
//
// LO QUE LA PANTALLA TIENE QUE DECIR, Y NO ES OBVIO
//
// 1 · EL INCOTERM DECIDE QUÉ **NO** SE SUMA. En CIF el flete y el seguro ya
//     vienen en el precio del proveedor: sumarlos los cuenta dos veces. El
//     servicio ya lo resuelve; la pantalla tiene que decirlo, porque si no
//     alguien teclea el flete «para que quede completo».
//
// 2 · LAS CIFRAS GUARDADAS SON LAS DEL MOTOR, no las del formulario. La ruta
//     recalcula a propósito —«un costeo guardado con cifras que no salen del
//     motor no se puede auditar»—, así que la pantalla muestra lo que el
//     servidor devolvió y no lo que se escribió.
//
// 3 · EL AVISO DE MAGNITUD LLEGA AL GUARDAR. Compara la cantidad contra la
//     historia de ESTA empresa y avisa sin bloquear: 15.000 toneladas es un
//     granelero completo, y bloquearlo detendría la operación por un dato
//     correcto.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-costeo-agro";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ModulePanels.jsx");
const RUTA = path.join(__dirname, "..", "routes", "agro.js");
const SERVICIO = path.join(__dirname, "..", "services", "agribusiness.js");

// GOS-334 · El filtro compartido, que NO se come el código.
// La copia local usaba `replace(/\/\*…\*\//g, "")`, y en los archivos
// con una cadena que contiene «/*» eso borra miles de caracteres de
// código real. Esta prueba lee uno de esos archivos.
const { sinComentarios: quitar } = require("./helpers/fuente");
function sinComentarios(archivo) {
  return quitar(require("node:fs").readFileSync(archivo, "utf8"));
}

function bloque() {
  const todo = sinComentarios(PANTALLA);
  const i = todo.indexOf("function GuardarCosteo");
  assert.ok(i >= 0,
    "no existe el componente que guarda un costeo: ninguna de estas pruebas " +
    "estaría midiendo nada");
  const resto = todo.slice(i + 1);
  const j = resto.search(/\nfunction |\nexport /);
  return todo.slice(i, j > 0 ? i + 1 + j : undefined);
}

test("el motor sigue devolviendo el costeo completo", () => {
  // Premisa: si el motor dejara de calcular el margen o el precio de venta, las
  // pruebas de abajo exigirían mostrar algo que ya no llega.
  const ag = require("../services/agribusiness");
  const r = ag.computeCosting({ incoterm: "CIF", fobUsdT: 400, freightUsdT: 60,
    insurancePct: 0.5, trm: 4200, tariffPct: 5, vatPct: 19, marginPct: 12 });
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const c of ["cif_usd_t", "cif_cop_t", "tariff_cop_t", "vat_cop_t",
                   "total_cost_cop_t", "margin_pct", "sale_price_cop_t"]) {
    assert.ok(c in r, `el motor dejó de devolver «${c}»`);
  }
});

test("en CIF el flete y el seguro NO se suman otra vez", () => {
  // La mitad del módulo que importa: sumar a un precio CIF el flete que ya trae
  // lo cuenta dos veces, y el costo sale inflado sin que nada falle.
  const ag = require("../services/agribusiness");
  const base = { trm: 4200, fobUsdT: 400, freightUsdT: 60, insurancePct: 0.5 };
  const cif = ag.computeCosting({ ...base, incoterm: "CIF" });
  const fob = ag.computeCosting({ ...base, incoterm: "FOB" });
  assert.ok(cif.cif_usd_t < fob.cif_usd_t,
    `en CIF el valor en aduana (${cif.cif_usd_t}) debería ser menor que en FOB ` +
    `(${fob.cif_usd_t}), porque en FOB hay que sumarle el flete y el seguro`);
  assert.equal(cif.freight_usd_t, 0,
    "en CIF el flete se está sumando otra vez: ya viene en el precio");
  // EL SEGURO TAMBIÉN. Lo tenía sin defender: saboteé su lista y la prueba
  // siguió verde porque solo miraba el flete. Son dos reglas distintas —CFR
  // incluye flete y NO seguro— y una sola afirmación cubre media propiedad.
  assert.equal(cif.insurance_usd_t, 0,
    "en CIF el seguro se está sumando otra vez: ya viene en el precio");
  const cfr = ag.computeCosting({ ...base, incoterm: "CFR" });
  assert.equal(cfr.freight_usd_t, 0, "CFR incluye el flete");
  assert.ok(cfr.insurance_usd_t > 0,
    "CFR NO incluye el seguro, así que hay que sumarlo: si sale en cero, un " +
    "costeo CFR queda por debajo de lo que de verdad cuesta");

  // Y EL INCOTERM EN MINÚSCULA. Es el caso real que el propio código describe:
  // alguien escribe «cif», la comparación con la lista en mayúsculas falla, el
  // precio CIF se trata como FOB y se le vuelve a sumar lo que ya traía. Un
  // costeo inflado sin un solo aviso, y el precio de venta sale de ahí.
  const minuscula = ag.computeCosting({ ...base, incoterm: "cif" });
  assert.equal(minuscula.ok, true, JSON.stringify(minuscula));
  assert.equal(minuscula.cif_usd_t, cif.cif_usd_t,
    "«cif» en minúscula da un valor en aduana distinto que «CIF»: el texto " +
    "dejó de normalizarse y el precio CIF se está tratando como FOB");
});

test("la aplicación puede GUARDAR un costeo", () => {
  const b = bloque();
  assert.match(b, /apiFetch\(\s*["'`]\/agro\/costings["'`]/,
    "ninguna pantalla guarda un costeo: se podía calcular en pantalla, mirar el " +
    "número y perderlo, y la etapa COSTOS de la cadena se quedaba sin dato");
  assert.match(b, /method:\s*"POST"/,
    "la pantalla nombra la ruta y no la llama como escritura");
});

test("manda las doce cifras, no solo las cuatro del valor en aduana", () => {
  // Un botón de guardar sobre el formulario de cuatro campos guardaría un costeo
  // con arancel cero, IVA cero y margen cero. Un costeo con margen cero no es
  // incompleto: dice que se vende al costo.
  //
  // LOS CAMPOS SE DERIVAN DEL MOTOR, no de una lista escrita acá: una copia a
  // mano se desfasa y mide lo vieja que está.
  const servicio = sinComentarios(SERVICIO);
  const firma = servicio.slice(servicio.indexOf("function computeCosting({"),
                               servicio.indexOf("}) {", servicio.indexOf("function computeCosting({")));
  // SOLO LOS NOMBRES, no los valores por omisión. Mi primera versión casaba
  // también el `false` de `vatExcluded = false` y lo reportó como un campo que
  // el formulario no manda — otra vez una prueba mía acusando código correcto.
  // Ahora se parte la firma por comas y se toma lo que está a la IZQUIERDA del
  // igual, que es la definición de «nombre del parámetro».
  const campos = firma
    .slice(firma.indexOf("{") + 1)
    .split(",")
    .map(t => t.split("=")[0].trim())
    .filter(t => /^[a-zA-Z][a-zA-Z0-9]*$/.test(t));
  assert.ok(campos.length >= 12,
    `se esperaban las cifras del costeo, salieron ${campos.length}: ${campos}`);

  const b = bloque();
  const cuerpo = b.slice(b.indexOf("body: {"), b.indexOf("} });") + 1);
  assert.ok(cuerpo.length > 60,
    "no se pudo leer el cuerpo de la petición: esta prueba no mide nada");
  const faltan = campos.filter(c => !new RegExp(`\\b${c}\\b`).test(cuerpo));
  assert.deepEqual(faltan, [],
    `el formulario no manda estas cifras del costeo: ${faltan.join(", ")}. ` +
    `Las que falten entran en CERO, y un margen cero dice que se vende al costo`);
});

test("se muestran las cifras del MOTOR, no las del formulario", () => {
  // La ruta recalcula a propósito: «un costeo guardado con cifras que no salen
  // del motor no se puede auditar». Mostrar lo tecleado haría creer que se
  // guardó eso.
  // SE ANCLA EN LA RUTA QUE GUARDA, no en el archivo: `computeCosting` también
  // lo llama la ruta de PREVISUALIZACIÓN (`POST /costing`, en singular), así que
  // mi patrón suelto casaba esa y el sabotaje de la ruta que guarda pasaba
  // verde. Dos rutas que llaman al mismo motor y solo una guarda.
  const ruta = sinComentarios(RUTA);
  const i = ruta.indexOf('router.post("/costings"');
  assert.ok(i > 0,
    "no existe la ruta que guarda el costeo: esta prueba no mide nada");
  const guardar = ruta.slice(i, ruta.indexOf("}));", i));
  assert.match(guardar, /ag\.computeCosting\(req\.body/,
    "la ruta que GUARDA dejó de recalcular el costeo: guardaría lo que mande el " +
    "cliente y no se podría auditar");

  const b = bloque();
  assert.match(b, /sale_price_cop_t/,
    "la pantalla no muestra el precio de venta que calculó el motor, que es la " +
    "cifra para la que existe el costeo");
  assert.match(b, /total_cost_cop_t/,
    "la pantalla no muestra el costo total del motor");
});

test("el aviso de magnitud llega a quien guarda", () => {
  const ruta = sinComentarios(RUTA);
  assert.match(ruta, /warnings: magnitud\.aviso/,
    "la ruta dejó de devolver el aviso de magnitud");
  const b = bloque();
  assert.match(b, /\.warnings\b/,
    "la pantalla no lee los avisos que devuelve guardar: una cantidad rara " +
    "entraría sin que nadie la mire");
});

test("el botón no se habilita sin lo que el motor exige", () => {
  // Sin FOB ni TRM el motor no puede calcular nada, y ofrecer el botón para que
  // falle enseña que los botones mienten.
  const b = bloque();
  const des = b.match(/disabled=\{([^}]*)\}/g) || [];
  const gobierna = des.filter(d => /fob/i.test(d) && /trm/i.test(d));
  assert.ok(gobierna.length > 0,
    "el botón de guardar no depende del FOB y la TRM, que es lo mínimo que el " +
    `motor necesita. Encontrado: ${des.join(" | ")}`);
});
