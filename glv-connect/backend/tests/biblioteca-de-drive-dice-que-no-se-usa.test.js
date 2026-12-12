"use strict";
// GOS-304 · La biblioteca de Drive dice que sus imágenes no salen en documentos
//
// CÓMO APARECIÓ
//
// Barriendo los componentes exportados que nadie monta —la cara de pantalla del
// defecto «función sin camino»—. De **108 componentes**, solo **dos** están
// muertos, y uno de ellos destapó un camino entero:
//
//   `DriveImage`  ·  el componente que MOSTRARÍA las imágenes de Drive
//   `MediaCenterModal`  ·  ya nombrado en GOS-299
//
// LO QUE SE MIDIÓ
//
// Hay una pantalla de administración con **catorce** imágenes configurables
// —ovinos en planta, cortes de cordero, logos, buque ganadero— donde alguien
// pega el identificador de cada archivo de Google Drive. Se guardan bien en
// `image_library`. Y:
//
//   · `DriveImage`, el único componente que las mostraría, NO SE MONTA EN
//     NINGUNA PARTE;
//   · los documentos comerciales toman sus imágenes del **Media Center**
//     (`media_assets`, por el motor de binding), no de esta biblioteca.
//
// O sea que alguien puede pegar los catorce identificadores creyendo que
// configuró las imágenes de los documentos, y no aparecerían en ninguno.
//
// POR QUÉ NO SE BORRA
//
// Puede ser un camino a medio cablear —el dueño puede querer imágenes alojadas
// en Drive— y borrar una pantalla es una decisión sobre el producto, no el
// efecto colateral de un barrido. Queda como **P48**.
//
// LO QUE SÍ SE HACE SIN DECIDIR NADA
//
// Que nadie configure catorce imágenes creyendo algo que no pasa. El aviso está
// en la propia pantalla, dice dónde SÍ hay que cargarlas, y esta prueba existe
// para que no se caiga sin que nadie se entere.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const APP = path.join(__dirname, "..", "..", "frontend", "src", "App.jsx");
const SRC = fs.readFileSync(APP, "utf8");

test("la pantalla avisa que estas imágenes no salen en los documentos", () => {
  const i = SRC.indexOf("Instrucciones para subir imágenes");
  assert.ok(i > 0, "desapareció la pantalla de la biblioteca de Drive");
  const bloque = SRC.slice(i, i + 2600);

  assert.match(bloque, /NO salen hoy en los documentos/,
    "el aviso desapareció: alguien puede configurar catorce imágenes creyendo " +
    "que las puso en los documentos");
  assert.match(bloque, /Media Center/,
    "el aviso no dice DÓNDE sí hay que cargarlas, que es la mitad útil");
});

test("sigue siendo cierto que nadie monta `DriveImage`", () => {
  // El día que alguien lo cablee, este aviso sobra y hay que quitarlo. Si la
  // prueba no lo vigilara, el aviso quedaría mintiendo al revés —diciendo que
  // no se usan cuando sí—, que es la misma nota desactualizada de siempre.
  const dir = path.join(__dirname, "..", "..", "frontend", "src");
  const archivos = [];
  (function leer(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) leer(p);
      else if (/\.(js|jsx)$/.test(e.name)) archivos.push(p);
    }
  })(dir);

  const propio = archivos.find(f => f.endsWith("DriveImage.jsx"));
  assert.ok(propio, "desapareció `DriveImage.jsx`: si se borró, quite este aviso");

  // SIN COMENTARIOS, y me costó una corrida: el aviso que acabo de escribir en
  // `App.jsx` NOMBRA a `DriveImage` al explicar que nadie lo monta, así que mi
  // propio comentario hacía que el detector se contara a sí mismo. Es la cuarta
  // vez en esta sesión que un detector lee mis comentarios; la defensa es
  // siempre la misma y hay que ponerla desde el principio.
  const sinComentarios = (txt) => txt
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  const ajenos = archivos.filter(f => f !== propio)
    .map(f => sinComentarios(fs.readFileSync(f, "utf8"))).join("\n");
  const montado = /\bDriveImage\b/.test(ajenos);

  assert.equal(montado, false,
    "Alguien montó `DriveImage`: entonces las imágenes de Drive YA se muestran " +
    "en alguna parte y el aviso de la pantalla —«no salen en los documentos»— " +
    "pasó a ser falso. Revise el aviso antes de quitar esta prueba.");
});

test("los documentos comerciales siguen tomando sus imágenes del Media Center", () => {
  // La otra mitad de la afirmación del aviso. Si el PDF dejara de usar el
  // binding del Media Center, el aviso también quedaría viejo.
  const pdf = fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "src",
    "components", "GlvPDF.jsx"), "utf8");
  assert.match(pdf, /boundMedia/,
    "el PDF dejó de tomar las imágenes del binding del Media Center: el aviso " +
    "de la pantalla de Drive dice que ése es el camino bueno, y ya no lo sería");
});
