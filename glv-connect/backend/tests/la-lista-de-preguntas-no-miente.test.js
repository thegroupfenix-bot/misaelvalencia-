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
// Las vivas en prosa: `**P40.** ¿…` Y TAMBIÉN `**P61. ¿Qué…**`, con el punto
// DENTRO de las negritas: las dos formas se usan en el documento, y el patrón
// viejo —que exigía `**P40.**` exacto— solo veía la primera.
const vivasEnProsa = [...texto.matchAll(/^\*\*P(\d+)\.(?:\*\*|\s)/gm)].map(m => Number(m[1]));

// ─── GOS-495 · Y LAS DE ENCABEZADO: `## P65 · ¿…?` ─────────────────────────
//
// ESTE ERA EL HUECO, Y ESTUVO ABIERTO SIN QUE NADA AVISARA.
//
// El contador reconocía dos formatos. Trece preguntas se escribieron con un
// tercero —`## P65 · …`— y NO SE CONTABAN: el encabezado del documento decía
// 49 cuando había 62, y esta detectora estaba EN VERDE mientras tanto, porque
// cuadraba con lo que ella podía ver.
//
// Entre las invisibles estaban las cuatro que más se le insisten al dueño.
//
// Se destapó por casualidad, al poner esas trece en una tabla para la hoja de
// respuesta: el contador por fin las vio y la detectora se puso roja.
//
// LA LECCIÓN, QUE VALE PARA CUALQUIER DETECTORA DE ESTE REPOSITORIO: estar en
// verde prueba que lo que mira está bien, no que esté mirando todo. Un formato
// nuevo que no casa con el patrón es invisible, y el defecto crece debajo de
// la luz verde.
//
// Contar los TRES formatos es más barato que normalizar un documento de mil
// ochocientas líneas, y cierra el hueco igual.
const vivasEnEncabezado = [...texto.matchAll(/^##\s+P(\d+)\b/gm)].map(m => Number(m[1]));
const contestadas = [...texto.matchAll(/^\|\s*~~P(\d+)~~/gm)].map(m => Number(m[1]));

test("el número del encabezado es el número de preguntas vivas", () => {
  const vivas = new Set([...vivasEnTabla, ...vivasEnProsa, ...vivasEnEncabezado]);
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

test("el contador ve una pregunta escrita SOLO como encabezado", () => {
  // POR QUÉ ESTA PRUEBA, Y NO UN SABOTAJE
  //
  // Quitar `vivasEnEncabezado` del conjunto NO pone roja la detectora, porque
  // hoy la hoja de respuesta lista P65 a P73 en una tabla y el patrón de tabla
  // las recoge igual. Los dos patrones se cubren entre sí.
  //
  // Eso quiere decir que un sabotaje no demuestra que el patrón de encabezado
  // sirva. Lo que sí lo demuestra es probarlo contra un documento donde la
  // pregunta exista SOLO en ese formato — que es exactamente el caso que
  // escondió diecinueve preguntas.
  //
  // El día que alguien quite esa tabla, este patrón es lo único que impide que
  // vuelvan a ser invisibles.
  const sintetico = [
    "## LAS 2 PREGUNTAS ABIERTAS, NUMERADAS DE CORRIDO",
    "",
    "| P1 | en tabla |",
    "",
    "## P99 · ¿solo como encabezado?",
    "",
  ].join("\n");

  const deTabla = [...sintetico.matchAll(/^\|\s*(?:\*\*)?P(\d+)(?:\*\*)?\s*\|/gm)]
    .map(m => Number(m[1]));
  const deEncabezado = [...sintetico.matchAll(/^##\s+P(\d+)\b/gm)].map(m => Number(m[1]));

  assert.deepEqual(deTabla, [1], "el patrón de tabla cambió y ya no mide lo mismo");
  assert.deepEqual(deEncabezado, [99],
    "el patrón de encabezado NO ve una pregunta escrita solo así: es el hueco " +
    "que dejó el encabezado del documento diciendo 49 cuando había 68");
  // Y que el encabezado del propio documento sintético no se confunda con una
  // pregunta: «## LAS 2 PREGUNTAS» no empieza por `## P<número>`.
  assert.ok(!deEncabezado.includes(2),
    "el contador confundió el encabezado del documento con una pregunta");
});
