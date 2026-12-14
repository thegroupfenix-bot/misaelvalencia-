"use strict";
// GOS-312 · El acta decía «faltan 300 kg» sin decir contra qué los comparó.
//
// DE DÓNDE SALIÓ
//
// Tercero de los seis avisos que ninguna pantalla lee. Es el más grave de los
// tres que quedaban, porque no es un aviso al lado de una cifra: es lo que
// decide si la cifra significa algo.
//
// LO QUE EL SERVICIO CALCULA Y LA PANTALLA TIRABA
//
//   comparado_contra        «REMISION» o «PLAN»
//   fuente_de_la_cantidad   de dónde salió la cantidad despachada
//   remission_code          cuál remisión, cuando la hay
//   aviso_comparacion       la frase, solo cuando se comparó contra el PLAN
//
// La tarjeta del acta muestra `diferencia_kg` y `diferencia_unidades` —el
// faltante— y nada de lo anterior.
//
// LO QUE PESA
//
// Hoy la tarjeta dice, textualmente:
//
//   «faltan 300 kg · despachado 5.000 kg · recibido 4.700 kg»
//
// y la palabra «despachado» es la que engaña. Cuando NO hay remisión, esos
// 5.000 salen del PLAN: nadie probó que se hayan despachado. Un faltante medido
// contra un plan **no prueba que el transportador entregó menos de lo que se le
// dio** — prueba que llegó menos de lo que se pensaba cargar, que es otra cosa y
// no se le puede cobrar a nadie.
//
// Es la diferencia entre un reclamo que se sostiene y uno que se cae, y la
// pantalla mostraba el número como si fuera un hecho.
//
// POR QUÉ NO BASTA CON MOSTRAR EL AVISO
//
// El aviso solo viaja cuando se comparó contra el plan. Si la pantalla mostrara
// únicamente el aviso, el caso bueno —hay remisión— no diría nada, y entonces
// «sin aviso» significaría a la vez «se comparó bien» y «esta pantalla no sabe
// mirar». Por eso se muestra SIEMPRE contra qué se comparó, y el aviso además.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ActaDeRecibo.jsx");
const SERVICIO = path.join(__dirname, "..", "services", "receptions.js");

// Los comentarios se quitan antes de buscar: en GOS-309 y GOS-310 un comentario
// mío satisfizo a un detector mío, dos ciclos seguidos.
function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

test("el servicio sigue diciendo contra qué comparó", () => {
  const servicio = sinComentarios(SERVICIO);
  for (const campo of ["comparado_contra", "fuente_de_la_cantidad",
                       "aviso_comparacion"]) {
    assert.ok(servicio.includes(campo),
      `el servicio dejó de producir «${campo}»: sin él la pantalla no tiene de ` +
      `dónde saber si el faltante se puede reclamar`);
  }
  // Y que el aviso siga siendo CONDICIONAL al plan: un aviso que saliera
  // siempre se aprende a ignorar, y uno que no saliera nunca no avisa.
  assert.match(servicio,
    /base\.contra === "PLAN"\s*\n?\s*\?\s*\{\s*aviso_comparacion/,
    "el aviso dejó de colgar de la comparación contra el PLAN");
});

test("la pantalla dice SIEMPRE contra qué se comparó", () => {
  // Siempre, no solo cuando hay aviso: si solo se mostrara el aviso, «sin
  // aviso» significaría a la vez «se comparó bien» y «esta pantalla no sabe
  // mirar», y no habría forma de distinguirlos.
  const pantalla = sinComentarios(PANTALLA);
  assert.ok(pantalla.includes("comparado_contra"),
    "la tarjeta del acta no dice contra qué se comparó el faltante");
  // SE EXIGE LO PINTADO, no el nombre: el nombre queda también en la guarda
  // `a.fuente_de_la_cantidad ? … : ""`, así que borrar el renglón que lo
  // muestra dejaba la prueba verde. Lo comprobé saboteando.
  assert.match(pantalla, /\$\{\s*a\.fuente_de_la_cantidad\s*\}/,
    "la tarjeta no PINTA de dónde salió la cantidad despachada: el campo puede " +
    "estar nombrado en la guarda y no mostrarse en ninguna parte");
});

test("la pantalla PINTA el aviso cuando se comparó contra el plan", () => {
  // Se exige la expresión que lo pinta, no el nombre del campo: el nombre
  // aparece también en la guarda, así que una prueba que solo lo busque sigue
  // verde cuando se borra el renglón que lo muestra. Lo aprendí en GOS-310,
  // saboteando.
  const pantalla = sinComentarios(PANTALLA);
  assert.match(pantalla, /\{\s*a\.aviso_comparacion\s*\}/,
    "la pantalla no PINTA la frase que explica por qué ese faltante no se " +
    "puede reclamar: el campo puede estar nombrado en la guarda y no mostrarse");
});

test("la palabra «despachado» no se afirma cuando sale del plan", () => {
  // Éste es el defecto entero. La tarjeta decía «despachado 5.000 kg» con una
  // cifra que, sin remisión, sale del plan: nadie probó que se despachara.
  //
  // El patrón busca la etiqueta SUELTA, es decir sin nada que la condicione
  // cerca. Si alguien la vuelve a escribir fija, esto se pone rojo.
  const pantalla = sinComentarios(PANTALLA);
  const sueltas = [...pantalla.matchAll(/"\s*·?\s*despachado\s*"/g)].map(m => m[0]);
  assert.deepEqual(sueltas, [],
    `la tarjeta afirma «despachado» con una cifra que puede salir del plan: ` +
    `${sueltas.join(", ")}. Sin remisión nadie probó que se haya despachado, y ` +
    `un faltante medido contra un plan no se le puede cobrar al transportador`);
});

test("las dos ramas de la etiqueta dicen cosas distintas", () => {
  // Una condición cuyas dos salidas son el mismo texto no distingue nada. Y el
  // patrón se ancla en la asignación, no en «el primer ternario que use la
  // variable»: en GOS-311 mi patrón casó el ternario de los colores de una
  // ficha y pasó sin medir.
  const pantalla = sinComentarios(PANTALLA);
  const asignacion = pantalla.match(/const\s+etiquetaOrigen\s*=\s*([\s\S]*?);/);
  assert.ok(asignacion,
    "la pantalla ya no arma una etiqueta para el origen de la cantidad: esta " +
    "prueba no está midiendo nada");
  // LAS DOS RAMAS SE COMPARAN POR LO QUE DICEN, no por su texto exacto.
  //
  // Mi primera versión partía el ternario con un patrón perezoso y la rama
  // verdadera podía contener su propio `:` —dentro de una plantilla con otro
  // ternario adentro—, así que las dos mitades salían distintas aunque dijeran
  // lo mismo, y el sabotaje que las iguala no se ponía rojo.
  //
  // Lo que de verdad importa no es que los textos difieran: es que una hable
  // del PLAN y la otra de la REMISIÓN. Eso es lo que la tarjeta tiene que
  // distinguir, y se afirma directamente.
  const corte = asignacion[1].indexOf("?");
  assert.ok(corte > 0, "la etiqueta ya no decide nada: esta prueba no mide nada");
  const cuerpo = asignacion[1].slice(corte + 1);
  const ramas = cuerpo.split(/\n\s*:\s*/);
  assert.equal(ramas.length, 2,
    `no se pudieron separar las dos ramas de la etiqueta: esta prueba no está ` +
    `midiendo nada`);
  const [siPlan, siRemision] = ramas.map(t => t.replace(/\s+/g, " ").trim());
  assert.match(siPlan, /plan/i,
    `la rama del plan no dice «plan»: «${siPlan}». Sin esa palabra, quien lee ` +
    `la tarjeta no sabe que la cantidad no está probada`);
  assert.doesNotMatch(siPlan, /seg[úu]n remisi/i,
    `la rama del plan afirma que hay remisión: «${siPlan}». Es el defecto ` +
    `entero escrito con otro nombre`);
  assert.match(siRemision, /remisi/i,
    `la rama de la remisión no la nombra: «${siRemision}»`);
});
