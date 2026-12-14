"use strict";
// GOS-317 · La retención estaba apagada entera y no había dónde encenderla.
//
// PRIMERO, LA CUENTA HONESTA DEL BARRIDO
//
// GOS-315 midió catorce escrituras sin pantalla. Verificándolas una por una,
// **cuatro resultaron falsos positivos**: dos entradas del formulario web
// —`/quotes/intake`, `/suppliers/intake`— que llama el sitio público y no la
// aplicación, y dos que SÍ se llaman pero con el camino separado del
// `method: "POST"` por un salto de línea, fuera de la ventana que mi barrido
// mira: `/purchase-support/:id/send` y `/firmas/integridad/...`.
//
// O sea que el barrido acierta la clase y no el caso: sirve para saber dónde
// mirar, no para contar hallazgos. Dicho antes de los números, porque un
// barrido que se reporta como lista de defectos infla el trabajo.
//
// LO QUE SÍ ES REAL, Y MEDIDO HOY
//
//   conceptos de retención: 1
//   ese único concepto: active = 0, confirmed = 0
//
// Su nota lo explica: es la compra de ganado en pie, tarifa 1,5 % sobre base de
// 70 UVT, y el régimen está en disputa —la suspensión del Decreto 572 de 2025 y
// lo que el Consejo de Estado hizo después—. Dice, textualmente, «confirmar con
// contador antes de activar».
//
// Así que la retención está APAGADA ENTERA, y no hay dónde encenderla ni dónde
// registrar lo que el contador responda. `POST /withholdings/concepts` no lo
// llama ninguna pantalla: el panel lee los conceptos, las retenciones, los
// certificados y las que faltan, y no puede crear ni uno.
//
// POR QUÉ ESTO NO ES LA P29, AUNQUE SE LE PAREZCA
//
// **Cuál** es la tarifa es una decisión del contador, y no me toca. **Poder
// registrarla** es una pantalla, y eso sí me toca. Estaban las dos juntas, y
// separarlas es lo que permite que el día que el dueño conteste, la respuesta
// tenga dónde entrar.
//
// LO QUE LA PANTALLA TIENE QUE DISTINGUIR
//
// Una tarifa SIN CONFIRMAR no puede verse igual que una confirmada. El campo
// existe —`confirmed`, que «lo pone quien lo registra y queda a su nombre en la
// bitácora»— y una pantalla que no lo muestre convierte una cifra por verificar
// en una cifra vigente. Un certificado de retención es el papel que el vendedor
// usa en su declaración de renta: emitirlo con una tarifa sin confirmar es
// firmarle a un tercero una cifra que nadie revisó.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-concepto-rt";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "WithholdingsPanel.jsx");
const RUTA = path.join(__dirname, "..", "routes", "withholdings.js");
const SERVICIO = path.join(__dirname, "..", "services", "withholdings.js");

function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

function bloque() {
  const todo = sinComentarios(PANTALLA);
  const i = todo.indexOf("function CrearConcepto");
  assert.ok(i >= 0,
    "no existe el componente que crea un concepto de retención: ninguna de " +
    "estas pruebas estaría midiendo nada");
  const resto = todo.slice(i + 1);
  const j = resto.search(/\nfunction |\nexport /);
  return todo.slice(i, j > 0 ? i + 1 + j : undefined);
}

test("hoy la retención está apagada: un concepto, sin confirmar y sin activar", () => {
  const db = require("../db/database");
  const filas = db.prepare("SELECT code, active, confirmed FROM rt_concepts").all();
  assert.ok(filas.length > 0, "sin conceptos esta prueba no mide nada");
  const vivos = filas.filter(f => f.active === 1 && f.confirmed === 1);
  assert.equal(vivos.length, 0,
    `ya hay ${vivos.length} concepto(s) activo(s) y confirmado(s): entonces el ` +
    `caso que esta prueba describe cambió y conviene revisar su texto`);
});

test("la aplicación puede CREAR un concepto de retención", () => {
  const b = bloque();
  assert.match(b, /apiFetch\(\s*["'`]\/withholdings\/concepts["'`]/,
    "ninguna pantalla crea un concepto: el panel lee los conceptos, las " +
    "retenciones, los certificados y las que faltan, y no puede crear ni uno, " +
    "así que no hay dónde registrar lo que el contador responda");
  assert.match(b, /method:\s*"POST"/,
    "la pantalla nombra la ruta y no la llama como escritura");
});

test("la tarifa y las dos bases mínimas viajan en la petición", () => {
  // La tarifa gobierna CADA retención que use el concepto. Una practicada por
  // menos de lo que manda la ley la responde GLV ante la DIAN con sanción; una
  // por más se le descontó de más a un tercero.
  const b = bloque();
  const cuerpo = b.slice(b.indexOf("body: {"), b.indexOf("} });") + 1);
  assert.ok(cuerpo.length > 40,
    "no se pudo leer el cuerpo de la petición: esta prueba no mide nada");
  for (const [campo, porque] of [
    ["code", "sin código el servidor lo rechaza"],
    ["name", "sin nombre el servidor lo rechaza"],
    ["tax_kind", "RENTA, IVA e ICA no se retienen igual"],
    ["rate_pct", "es la tarifa que gobierna cada retención del concepto"],
    ["min_base_uvt", "por debajo de la base mínima no se retiene"],
    ["source", "de dónde salió la tarifa; una cifra sin fuente no se puede " +
               "discutir ni defender ante la DIAN"],
  ]) {
    assert.match(cuerpo, new RegExp(`${campo}:`),
      `el formulario no manda «${campo}» en la petición: ${porque}`);
  }
});

test("sin confirmar NO se ve igual que confirmado", () => {
  // El campo existe en el servidor y lo pone quien registra. Una pantalla que no
  // lo muestre convierte una cifra por verificar en una cifra vigente.
  const ruta = sinComentarios(RUTA);
  assert.match(ruta, /confirmed/,
    "la ruta dejó de registrar si la tarifa está confirmada");

  const todo = sinComentarios(PANTALLA);
  assert.match(todo, /confirmed/,
    "la pantalla no distingue una tarifa confirmada de una sin confirmar: un " +
    "certificado de retención es el papel que el vendedor usa en su declaración " +
    "de renta, y emitirlo con una tarifa sin revisar es firmarle una cifra que " +
    "nadie miró");
  // Y que la distinción se PINTE, no solo que el nombre aparezca.
  //
  // MI PRIMER PATRÓN ACUSÓ CÓDIGO CORRECTO. La tabla ya distinguía los tres
  // estados —inactivo, activo y confirmado, activo SIN confirmar— y mi
  // expresión no casaba esa forma. Arreglé la prueba, no el código: un detector
  // que marca lo que está bien se desactiva en una semana, y entonces se pierde
  // también para lo que estaba mal.
  //
  // Lo que se exige es que las TRES salidas existan y digan cosas distintas.
  // SE BUSCAN DENTRO DE LA TABLA, no en todo el archivo. Reemplacé el chip de
  // «SIN confirmar» por el de «confirmado» y la prueba siguió verde, porque la
  // frase quedaba en el TEXTO DE AYUDA que yo mismo escribí en la casilla. Es
  // la misma trampa del comentario que satisface al detector, ahora disfrazada
  // de ayuda al usuario — y por eso se delimita el trozo que de verdad decide.
  const i = todo.indexOf("!c.active ?");
  assert.ok(i > 0,
    "la tabla ya no decide el estado del concepto: esta prueba no mide nada");
  const decision = todo.slice(i, i + 400);
  for (const e of ["inactivo", "confirmado", "SIN confirmar"]) {
    assert.ok(decision.includes(e),
      `la tabla no muestra el estado «${e}»: sin los tres, una tarifa por ` +
      `verificar se lee como una vigente`);
  }
});

test("los tipos de retención salen del servidor, no de la pantalla", () => {
  const servicio = sinComentarios(SERVICIO);
  const lista = servicio.match(/TIPOS\s*=\s*\[([^\]]*)\]/);
  assert.ok(lista, "no se pudo leer la lista de tipos: esta prueba no mide nada");
  const tipos = [...lista[1].matchAll(/"([A-Z]+)"/g)].map(m => m[1]);
  assert.ok(tipos.length >= 4,
    `se esperaban los tipos de retención, salieron ${tipos.length}: ${tipos}`);

  const ruta = sinComentarios(RUTA);
  assert.match(ruta, /rt\.TIPOS/,
    "la ruta no valida el tipo contra la lista del servicio");
  // Se exige que DEVUELVA la lista del servicio, no que la ruta exista: con la
  // respuesta vaciada, el selector no ofrece ningún tipo y la prueba pasaba.
  assert.match(ruta, /concept_kinds:\s*rt\.TIPOS/,
    "la ruta no devuelve la lista de tipos del servicio: el selector quedaría " +
    "vacío y no se podría elegir ninguno");
});

test("el botón no se habilita sin código, nombre ni tarifa", () => {
  // Esta prueba está desde el principio porque en GOS-316 el sabotaje del botón
  // pasó verde: no había nada que lo midiera. Un sabotaje que no muerde a veces
  // señala una prueba débil y a veces una que no escribí.
  const b = bloque();
  const des = b.match(/disabled=\{([^}]*)\}/g) || [];
  const gobierna = des.filter(d => /code/.test(d) && /name/.test(d));
  assert.ok(gobierna.length > 0,
    "el botón de crear no depende del código y el nombre: ofrecería mandar algo " +
    `que el servidor rechaza. Encontrado: ${des.join(" | ")}`);
});

test("«confirmado» y «activar» vienen apagados", () => {
  // Esta prueba FALTABA y el sabotaje que enciende «confirmado» pasó verde.
  //
  // Importa porque confirmar es decir «esto lo revisé» y queda a nombre de
  // quien registra: si viniera encendido, confirmar SIN MIRAR sería el camino de
  // menor resistencia, y un certificado de retención es el papel que el vendedor
  // usa en su declaración de renta.
  const b = bloque();
  const inicial = b.slice(b.indexOf("useState({"), b.indexOf("});"));
  assert.ok(inicial.length > 40,
    "no se pudo leer el estado inicial del formulario: esta prueba no mide nada");
  assert.match(inicial, /confirmed:\s*false/,
    "la casilla de confirmado viene encendida: confirmar sin mirar quedaría " +
    "como el camino de menor resistencia");
  assert.match(inicial, /active:\s*false/,
    "la casilla de activar viene encendida: el concepto empezaría a retener de " +
    "verdad sin que nadie lo decida");
});
