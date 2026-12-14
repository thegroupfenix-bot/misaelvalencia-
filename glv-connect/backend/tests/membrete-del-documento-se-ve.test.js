"use strict";
// GOS-310 · El membrete del documento comercial no llegaba a la pantalla.
//
// DE DÓNDE SALIÓ
//
// GOS-309 cerró un aviso que se calculaba y no se mostraba, así que medí
// cuántos más hay: de las 59 claves de aviso que el backend produce, SEIS no
// las lee ninguna pantalla. Ésta es la más grave de las seis.
//
// LO QUE EL SERVICIO CALCULA Y NADIE VEÍA
//
//   fiscal_notice        «Documento comercial no fiscal. No reemplaza una
//                        factura electrónica ni tributaria.»
//   membrete             razón social, NIT, dirección, ciudad, teléfono,
//                        correo, régimen, resolución de facturación, zona
//   membrete_incompleto  la lista de lo que falta
//   aviso_membrete       la frase que dice qué falta y por qué importa
//
// LAS CUATRO. La pantalla de documentos comerciales lee `aviso_total_cero` y
// la información del proyecto, y ninguna de estas.
//
// LO QUE PESA, MEDIDO HOY
//
// Las tres sedes del grupo tienen CINCO de los seis campos en nulo:
//
//   GLV Services SAS · GLV Global Food Services LLC · GLV Global Food
//   Services Brasil Ltda  →  sin NIT, sin dirección, sin teléfono, sin
//   régimen tributario y SIN RESOLUCIÓN DE FACTURACIÓN.
//
// O sea que hoy se puede emitir un documento comercial y quien lo emite no
// tiene forma de enterarse de que sale sin NIT ni resolución. El servicio lo
// sabe, lo nombra campo por campo, y la frase muere en la respuesta.
//
// Y el aviso fiscal es peor que los otros, porque su ausencia INVIERTE el
// sentido: un documento que no dice «no reemplaza una factura» es exactamente
// el que el cliente archiva creyendo que sí.
//
// EL ORIGEN DEL MEMBRETE TAMBIÉN SE MUESTRA, Y NO ES UN DETALLE
//
// Para un documento ya emitido el membrete está CONGELADO como estaba el día de
// la emisión; para un borrador es el de la sede HOY. Son dos cosas distintas
// —«lo que el cliente recibió» contra «lo que diría si se emitiera ahora»— y
// mostrarlas sin distinguirlas haría creer que un documento viejo tiene los
// datos nuevos.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-membrete";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "DocumentosComerciales.jsx");
const RUTA = path.join(__dirname, "..", "routes", "finance.js");

// Los comentarios se quitan antes de buscar. Sin esto, el comentario que
// explica el arreglo satisface la prueba solo — me pasó en GOS-309, que es el
// ciclo anterior a éste, y es la cuarta vez en la sesión.
function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

test("la ruta sigue calculando el membrete y lo que le falta", () => {
  // Premisa: si la ruta dejara de producir estos campos, las pruebas de
  // pantalla de abajo estarían exigiendo que se lea algo que ya no llega.
  const ruta = sinComentarios(RUTA);
  for (const campo of ["fiscal_notice", "membrete", "membrete_incompleto",
                       "aviso_membrete"]) {
    assert.ok(ruta.includes(campo),
      `la ruta dejó de producir «${campo}», así que la pantalla estaría ` +
      `mostrando un hueco`);
  }
  // Y que de verdad CALCULE lo que falta, no que solo nombre el campo:
  // devolver la lista vacía siempre dejaría el aviso mudo con las tres sedes
  // incompletas que hay hoy. Lo comprobé saboteando y esta prueba no mordía.
  assert.match(ruta, /const faltan = Object\.entries\(ESPERADOS\)[\s\S]{0,160}\.filter\(/,
    "la ruta ya no deriva lo que falta de los campos esperados: un `faltan` " +
    "vacío deja el aviso mudo justo cuando hay algo que avisar");
});

test("el aviso fiscal se muestra: su ausencia invierte el sentido", () => {
  // Un documento que NO dice «no reemplaza una factura electrónica» es
  // exactamente el que el cliente archiva creyendo que sí. De los cuatro
  // campos, éste es el único cuya falta no es una omisión sino lo contrario de
  // lo que el papel afirma.
  // SE EXIGE LA EXPRESIÓN QUE LO PINTA, no el nombre del campo. El nombre
  // aparece también en la guarda `{detalle.fiscal_notice && (`, así que una
  // prueba que solo lo busque sigue verde cuando se borra el renglón que lo
  // muestra. Lo comprobé saboteando: siguió verde.
  const pantalla = sinComentarios(PANTALLA);
  assert.match(pantalla, /\{\s*detalle\.fiscal_notice\s*\}/,
    "la pantalla no PINTA que el documento NO reemplaza una factura: el campo " +
    "puede estar nombrado en la guarda y no mostrarse en ninguna parte");
});

test("el membrete se muestra campo por campo", () => {
  const pantalla = sinComentarios(PANTALLA);
  // Los campos se derivan de lo que la RUTA arma, no de una lista escrita a
  // mano: una copia a mano se desfasa y después mide lo vieja que está.
  const ruta = sinComentarios(RUTA);
  const bloque = ruta.slice(ruta.indexOf("const membrete = emitido"),
                            ruta.indexOf("const ESPERADOS"));
  // El patrón NO se ancla al principio de línea: varias claves van dos por
  // renglón, y anclarlo me dio 5 de 9 — un detector que ve la mitad es peor que
  // ninguno, porque la mitad que no ve parece cubierta.
  const campos = [...new Set([...bloque.matchAll(/([a-z_]+):/g)]
    .map(m => m[1]))].filter(c => c !== "origen" && !c.startsWith("issuer_"));
  assert.ok(campos.length >= 6,
    `se esperaban los campos del membrete, salieron ${campos.length}: ${campos}`);

  const faltantes = campos.filter(c => !pantalla.includes(c));
  assert.deepEqual(faltantes, [],
    `el membrete trae estos campos y la pantalla no los muestra: ` +
    `${faltantes.join(", ")}. Un documento que sale sin la resolución de ` +
    `facturación o con una dirección equivocada es el que el cliente archiva`);
});

test("lo que FALTA del membrete se muestra, y es lo que hoy pasa de verdad", () => {
  // Esta no es una hipótesis: las tres sedes del grupo tienen cinco de los seis
  // campos en nulo. Si la pantalla no lo dice, quien emite no se entera.
  const db = require("../db/database");
  const sedes = db.prepare(`SELECT legal_name, tax_id, address, phone,
      tax_regime, billing_authorization FROM legal_entities`).all();
  assert.ok(sedes.length > 0, "sin sedes esta prueba no mide nada");
  const incompletas = sedes.filter(s =>
    !s.tax_id || !s.address || !s.phone || !s.tax_regime || !s.billing_authorization);
  assert.ok(incompletas.length > 0,
    "ya no hay sedes incompletas: entonces este aviso dejó de tener caso real " +
    "y conviene revisar si esta prueba sigue midiendo algo");

  const pantalla = sinComentarios(PANTALLA);
  assert.match(pantalla, /\{\s*detalle\.aviso_membrete\s*\}/,
    "la pantalla no PINTA la frase que dice qué le falta al membrete");
  assert.match(pantalla, /detalle\.membrete_incompleto\.join\(/,
    "la pantalla no lista los campos que faltan uno por uno: una frase sin la " +
    "lista obliga a adivinar cuál de los seis es");
});

test("la pantalla distingue el membrete congelado del de hoy", () => {
  // Para un documento emitido el membrete está congelado como estaba el día de
  // la emisión; para un borrador es el de la sede hoy. Mostrarlos sin
  // distinguirlos haría creer que un documento viejo tiene los datos nuevos.
  const pantalla = sinComentarios(PANTALLA);
  assert.match(pantalla, /detalle\.membrete\.origen\s*===\s*"EMISION"/,
    "la pantalla no compara el origen del membrete");
  // Y que las dos ramas digan cosas DISTINTAS: una condición cuyas dos salidas
  // son el mismo texto no distingue nada.
  //
  // El ternario se lee COMPLETO con un solo patrón. Mi primer intento recogía
  // «los textos de 8 letras o más» después del `===`, y el patrón casaba los
  // HUECOS entre comillas en vez de los literales —empezaba a contar desde la
  // comilla de cierre de «EMISION»—, así que comparaba basura contra basura y
  // pasaba siempre. Lo vi porque el sabotaje que iguala las dos ramas no se
  // ponía rojo.
  const ternario = pantalla.match(
    /detalle\.membrete\.origen\s*===\s*"EMISION"\s*\?\s*"([^"]+)"\s*:\s*"([^"]+)"/);
  assert.ok(ternario,
    "no se pudo leer el ternario del origen del membrete, así que esta prueba " +
    "no está midiendo nada");
  assert.notEqual(ternario[1], ternario[2],
    "las dos ramas del origen dicen lo mismo, así que no distinguen el " +
    `membrete congelado del de hoy: «${ternario[1]}»`);
});
