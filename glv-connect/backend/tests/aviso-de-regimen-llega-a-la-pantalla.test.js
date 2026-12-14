"use strict";
// GOS-305 · El aviso de régimen llega hasta la pantalla
//
// QUÉ AVISA, Y POR QUÉ IMPORTA
//
// GLV tiene tres empresas: Colombia, Miami y Brasil. La facturación electrónica
// del sistema es la **colombiana** —resolución de la DIAN, CUFE, estados
// ACEPTADA_DIAN—. Una empresa que no está en Colombia **no factura ante la
// DIAN**, así que un documento suyo emitido por esta vía no se transmite a
// ninguna autoridad.
//
// El aviso dice exactamente eso: «este documento usa la vía colombiana y no se
// va a transmitir; confirme el régimen de esa empresa antes de entregarlo al
// cliente». Si ese aviso no llega, alguien le entrega a un cliente un documento
// que cree válido ante una autoridad y no lo es ante ninguna.
//
// POR QUÉ ESTA PRUEBA EXISTE
//
// La prueba del servicio decía en un comentario que «la ruta tiene su propia
// prueba de pantalla en `vista-nunca-en-blanco`». **Era falso**: ese archivo no
// menciona ni el aviso ni este módulo. El camino de la respuesta a la pantalla
// estaba sin defender y el comentario hacía creer lo contrario.
//
// LAS TRES PUNTAS DEL CAMINO
//
//   1. el servicio produce el aviso para una empresa fuera de Colombia;
//   2. la ruta de consulta lo devuelve con el nombre `aviso_regimen`;
//   3. la pantalla lee EXACTAMENTE ese nombre.
//
// Las tres, porque romper cualquiera deja el aviso sin llegar y las otras dos
// seguirían verdes.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-aviso-regimen";

const db = require("../db/database");
const fe = require("../services/einvoicing");

test("1 · el servicio avisa para una empresa fuera de Colombia, y no para la colombiana", () => {
  const fuera = db.prepare(
    "SELECT id, country FROM organizations WHERE country IS NOT NULL AND UPPER(country) <> 'CO' LIMIT 1").get();
  assert.ok(fuera, "no hay ninguna empresa registrada fuera de Colombia: esta " +
    "prueba dejó de medir el caso que existe");

  const aviso = fe.avisoDeRegimen(fuera.id);
  assert.ok(aviso, "no avisa para una empresa de " + fuera.country);
  assert.match(aviso, /no se va a transmitir/i,
    "el aviso no dice lo que importa —que el documento no se transmite—: " + aviso);

  const co = db.prepare(
    "SELECT id FROM organizations WHERE UPPER(country) = 'CO' LIMIT 1").get();
  if (co) assert.equal(fe.avisoDeRegimen(co.id), null,
    "avisa para la colombiana, que sí factura ante la DIAN: un aviso que salta " +
    "siempre se aprende a ignorar");
});

test("2 · la ruta de consulta lo devuelve con el nombre que la pantalla lee", () => {
  // De forma sobre el enrutador: el suite no levanta el servidor acá, y lo que
  // se protege es el NOMBRE del campo, que es donde se rompe el camino.
  const src = fs.readFileSync(path.join(__dirname, "..", "routes", "einvoicing.js"), "utf8");
  const codigo = src.split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");

  assert.match(codigo, /aviso_regimen:\s*avisoRegimen/,
    "la ruta de consulta dejó de devolver `aviso_regimen`: el aviso se queda " +
    "en el servidor y la pantalla muestra una factura de Brasil o de Miami como " +
    "si fuera una factura DIAN normal");
});

test("3 · la pantalla lee EXACTAMENTE ese nombre", () => {
  const panel = fs.readFileSync(path.join(__dirname, "..", "..", "frontend",
    "src", "components", "ModulePanels.jsx"), "utf8");
  const codigo = panel.split("\n").filter(l => !/^\s*(\/\/|\*|\{\/\*)/.test(l)).join("\n");

  assert.match(codigo, /\.aviso_regimen\b/,
    "la pantalla dejó de leer `aviso_regimen`: el servidor lo manda y nadie lo " +
    "muestra, que es un aviso que no existe");
});

test("el nombre del campo es el MISMO en las tres puntas", () => {
  // La comprobación que de verdad cierra el camino: que los tres usen la misma
  // palabra. Tres pruebas que miran cada punta por separado pasan aunque el
  // nombre no coincida entre ellas — es el defecto que ya costó una pantalla
  // con el botón de emitir invisible.
  const ruta = fs.readFileSync(path.join(__dirname, "..", "routes", "einvoicing.js"), "utf8");
  const panel = fs.readFileSync(path.join(__dirname, "..", "..", "frontend",
    "src", "components", "ModulePanels.jsx"), "utf8");

  const enRuta = [...ruta.matchAll(/\b(aviso_\w+):/g)].map(m => m[1]);
  assert.ok(enRuta.includes("aviso_regimen"),
    "la ruta ya no nombra `aviso_regimen`: " + JSON.stringify([...new Set(enRuta)]));

  const enPanel = [...panel.matchAll(/\.(aviso_\w+)\b/g)].map(m => m[1]);
  assert.ok(enPanel.includes("aviso_regimen"),
    "la pantalla ya no lee `aviso_regimen`: " + JSON.stringify([...new Set(enPanel)]));
});
