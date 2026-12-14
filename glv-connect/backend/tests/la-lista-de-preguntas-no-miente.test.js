"use strict";
// GOS-303 · El documento de preguntas no miente sobre cuántas quedan
//
// POR QUÉ ESTE TRINQUETE
//
// `docs/PREGUNTAS_ABIERTAS.md` es el documento que el dueño abre para
// contestar. Su encabezado decía **«LAS 33 PREGUNTAS ABIERTAS»** y afirmaba que
// ninguna bloquea «salvo P1 a P4» —cuando P1 a P4 **ya estaban contestadas** y
// se habían agregado trece preguntas nuevas desde entonces—.
//
// Es el mismo defecto que llevo persiguiendo en el código: una nota que
// describe un estado que ya cambió. Cometido en el documento que sirve para
// desbloquear todo lo demás, que es donde más caro sale: el dueño lee «solo
// cuatro me bloquean», contesta esas cuatro, y la lista real sigue ahí.
//
// Nueve notas desactualizadas van en esta sesión. Las dos veces que convertí el
// hallazgo en trinquete —el de las columnas y el del cierre de período— el
// defecto no volvió. Acordarse no funciona; esto sí.
//
// QUÉ MIDE
//
// Que el número del encabezado sea el número de preguntas vivas: las que están
// en la tabla sin tachar, más las que están escritas como párrafo. Una tachada
// —`| ~~P12~~ |`— está contestada y no cuenta.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const DOC = path.join(__dirname, "..", "..", "docs", "PREGUNTAS_ABIERTAS.md");
const texto = fs.readFileSync(DOC, "utf8");

// Las vivas de la tabla: filas que empiezan por `| P12 |` o `| **P12** |`,
// excluyendo las tachadas con `~~`.
const vivasEnTabla = [...texto.matchAll(/^\|\s*(?:\*\*)?P(\d+)(?:\*\*)?\s*\|/gm)]
  .map(m => Number(m[1]));
// Las vivas en prosa: `**P40.** ¿…`
const vivasEnProsa = [...texto.matchAll(/^\*\*P(\d+)\.\*\*/gm)].map(m => Number(m[1]));
const contestadas = [...texto.matchAll(/^\|\s*~~P(\d+)~~/gm)].map(m => Number(m[1]));

test("el número del encabezado es el número de preguntas vivas", () => {
  const vivas = new Set([...vivasEnTabla, ...vivasEnProsa]);
  const m = texto.match(/##\s+LAS\s+(\d+)\s+PREGUNTAS\s+ABIERTAS/i);
  assert.ok(m, "desapareció el encabezado con el número de preguntas abiertas");
  const declaradas = Number(m[1]);

  assert.ok(vivas.size >= 10,
    `solo reconoció ${vivas.size} preguntas vivas: la expresión dejó de casar ` +
    `con la forma del documento y esta prueba está verde sin medir nada`);

  assert.equal(declaradas, vivas.size,
    `El encabezado dice ${declaradas} preguntas abiertas y hay ${vivas.size}. ` +
    `Éste es el documento que el dueño abre para contestar: si el número miente, ` +
    `contesta las que cree que son y la lista real sigue ahí.\n` +
    `  vivas: ${[...vivas].sort((a, b) => a - b).join(", ")}`);
});

test("ninguna pregunta está viva y contestada a la vez", () => {
  // Una fila tachada y además una entrada en prosa con el mismo número sería
  // una contradicción dentro del mismo documento.
  const dobles = contestadas.filter(n => vivasEnProsa.includes(n));
  assert.deepEqual(dobles, [],
    "Hay preguntas marcadas como contestadas en la tabla y todavía escritas " +
    "como abiertas en el texto: " + dobles.join(", "));
});

test("las contestadas dicen QUÉ se hizo con la respuesta", () => {
  // Una pregunta tachada sin decir qué se hizo es peor que no tacharla: hace
  // creer que se aplicó algo que nadie puede verificar.
  const sinRastro = [];
  for (const linea of texto.split("\n")) {
    const m = linea.match(/^\|\s*~~P(\d+)~~/);
    if (!m) continue;
    if (!/CONTESTADA|hecho|HECHO|CERRAD/i.test(linea)) sinRastro.push(`P${m[1]}`);
  }
  assert.deepEqual(sinRastro, [],
    "Hay preguntas tachadas que no dicen qué se hizo con la respuesta: " +
    sinRastro.join(", "));
});

test("el detector reconoce las dos formas del documento", () => {
  // Una lista vacía es también lo que devuelve un detector roto.
  assert.ok(/^\|\s*(?:\*\*)?P(\d+)(?:\*\*)?\s*\|/m.test("| P5 | algo | — | algo |"),
    "dejó de reconocer una fila de la tabla");
  assert.ok(/^\*\*P(\d+)\.\*\*/m.test("**P40.** ¿Con qué tasa…"),
    "dejó de reconocer una pregunta en prosa");
  assert.ok(/^\|\s*~~P(\d+)~~/m.test("| ~~P31~~ | ~~algo~~ | **CONTESTADA** | hecho |"),
    "dejó de reconocer una pregunta contestada");
  // Y que no confunda una contestada con una viva.
  assert.ok(!/^\|\s*(?:\*\*)?P(\d+)(?:\*\*)?\s*\|/m.test("| ~~P31~~ | x | y | z |"),
    "cuenta como viva una pregunta tachada");
});
