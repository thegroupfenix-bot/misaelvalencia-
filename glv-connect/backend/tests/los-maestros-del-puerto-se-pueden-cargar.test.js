"use strict";
// GOS-335 · Operaciones portuarias no podía arrancar: faltaban sus maestros.
//
// DE DÓNDE SALIÓ
//
// El dueño pidió «que esto esté funcional y podamos cargar información». Después
// de verificar que no faltan botones a nivel de rutas y que no hay pantallas en
// blanco, cambié la pregunta: **¿qué tabla base está vacía y deja un módulo
// trabado?**
//
// De 298 tablas, 224 están vacías — y casi todas DEBEN estarlo: son
// transaccionales, se llenan cuando alguien trabaja. Las que importan son los
// catálogos a los que otras tablas apuntan: sin ellos no se puede cargar nada.
//
// EL HALLAZGO
//
// `port_carriers`, `port_vehicles` y `port_drivers` están en CERO, y son
// requisito de `loading_orders` y `truck_visits`. El servidor sí sabe crearlos
// —`POST /port-ops/masters/:kind`, una ruta genérica con su registro de campos
// obligatorios— y `api.js` tiene los ayudantes.
//
// Pero NINGUNA PANTALLA los llama: `getPortMasters` se usa para LEER, y
// `createPortMaster` y `updatePortMaster` no los usa nadie.
//
// O sea: el panel del puerto lista transportadoras, vehículos y conductores que
// nunca se pueden crear. Los selectores salen vacíos y una orden de cargue no se
// puede emitir. **El módulo completo no arranca.**
//
// POR QUÉ MIS BARRIDOS ANTERIORES NO LO VIERON, dicho sin excusas
//
// El de «escrituras sin pantalla» busca el camino de la ruta en el frontend — y
// el camino SÍ está, en `api.js`. El de «paneles que no cargan nada» cuenta si un
// panel usa ALGÚN ayudante de escritura de su módulo, y el panel del puerto usa
// varios —cierra tiquetes, autoriza órdenes—, así que contó como panel que sí
// carga.
//
// Los dos barridos miran el módulo y este defecto vive en una pieza: **un
// catálogo del módulo que no se puede cargar aunque el resto del módulo sí**. Es
// una clase que ninguno de mis dos barridos cubría.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1 · Que los seis catálogos se puedan crear desde la pantalla, no solo leer.
// 2 · Que los campos obligatorios salgan del registro del SERVIDOR, no de una
//     copia escrita a mano que se desfase.
// 3 · Que se pueda corregir uno ya creado: un conductor con la licencia mal
//     tecleada bloquea un cargue y nadie podría arreglarlo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-maestros-puerto";

const { sinComentarios: quitar } = require("./helpers/fuente");
const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "PortOpsPanel.jsx");
const API = path.join(__dirname, "..", "..", "frontend", "src", "api.js");
const RUTA = path.join(__dirname, "..", "routes", "portOps.js");

const leer = (f) => quitar(fs.readFileSync(f, "utf8"));

// El registro del servidor es la fuente: los nombres y los obligatorios se leen
// de ahí, nunca de una lista escrita en la prueba.
function registroDelServidor() {
  const ruta = leer(RUTA);
  const i = ruta.indexOf("carriers:");
  assert.ok(i > 0, "no se encontró el registro de catálogos: esta prueba no mide nada");
  const bloque = ruta.slice(i, ruta.indexOf("};", i));
  const out = {};
  for (const m of bloque.matchAll(/(\w+):\s*\{\s*table:\s*"(\w+)"[\s\S]*?required:\s*\[([^\]]*)\]/g)) {
    out[m[1]] = { tabla: m[2], obligatorios: [...m[3].matchAll(/"(\w+)"/g)].map(x => x[1]) };
  }
  assert.ok(Object.keys(out).length >= 5,
    `se esperaban los catálogos del puerto, salieron ${Object.keys(out).length}`);
  return out;
}

test("los tres maestros del cargue están vacíos, que es lo que traba el módulo", () => {
  // No es hipótesis: se mide contra la base. Si mañana tienen datos, el mensaje
  // lo dirá en vez de seguir afirmando un caso que dejó de existir.
  const db = require("../db/database");
  const vacios = ["port_carriers", "port_vehicles", "port_drivers"]
    .filter(t => db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c === 0);
  assert.deepEqual(vacios.sort(),
    ["port_carriers", "port_drivers", "port_vehicles"],
    "alguno de los maestros del puerto ya tiene datos: conviene revisar si esta " +
    "prueba sigue describiendo el problema real");
});

test("el servidor sí sabe crearlos: la ruta genérica existe", () => {
  const ruta = leer(RUTA);
  assert.match(ruta, /router\.post\("\/masters\/:kind"/,
    "desapareció la ruta que crea los maestros del puerto");
  assert.match(ruta, /router\.patch\("\/masters\/:kind\/:id/,
    "desapareció la ruta que corrige un maestro: un conductor con la licencia " +
    "mal tecleada bloquearía un cargue y nadie podría arreglarlo");

  // Y LA QUE EXPONE EL REGISTRO. Sin ella la pantalla no sabe qué campos lleva
  // cada catálogo: se quedaría sin pestañas y sin formulario, aunque las rutas
  // de escritura siguieran ahí. Lo encontré saboteando: le cambié el nombre a
  // esta ruta y ninguna prueba se quejó.
  assert.match(ruta, /router\.get\("\/masters",/,
    "desapareció la ruta que expone el registro de catálogos: la pantalla se " +
    "quedaría sin pestañas y sin formulario");
  // Y que vaya ANTES de la paramétrica: es la trampa de orden que este
  // repositorio ya pagó con un endpoint inalcanzable.
  assert.ok(ruta.indexOf('router.get("/masters",') < ruta.indexOf('router.get("/masters/:kind"'),
    "la ruta del registro quedó DESPUÉS de `/masters/:kind`, que la atraparía " +
    "tratando «masters» como si fuera un tipo de catálogo");
});

test("y la pantalla los CREA, no solo los lee", () => {
  // El defecto exacto: `getPortMasters` se usaba para leer y `createPortMaster`
  // no lo llamaba nadie, así que los selectores salían vacíos para siempre.
  const p = leer(PANTALLA);
  assert.match(p, /api\.createPortMaster\(/,
    "la pantalla del puerto lista transportadoras, vehículos y conductores que " +
    "nunca se pueden crear: los selectores salen vacíos y una orden de cargue no " +
    "se puede emitir");
  assert.match(p, /api\.updatePortMaster\(/,
    "no se puede corregir un maestro ya creado");

  // Y que los ayudantes sigan apuntando a la ruta real: las dos puntas.
  const api = leer(API);
  assert.match(api, /createPortMaster[\s\S]{0,120}port-ops\/masters/,
    "el ayudante de creación no apunta a la ruta de maestros");
});

test("los seis catálogos se pueden cargar, no solo tres", () => {
  // Transportadora, vehículo y conductor traban el cargue; báscula, ubicación y
  // equipo traban el pesaje y el patio. Dejar la mitad cargable es dejar el
  // módulo a medias.
  // SE EXIGE QUE LA PANTALLA RECORRA LOS QUE EL SERVIDOR DECLARA, no que tenga
  // sus nombres escritos.
  //
  // Mi primera versión pedía que los seis nombres aparecieran en el archivo — y
  // la pantalla los PIDE al servidor y recorre lo que venga, que es mejor
  // diseño: así un catálogo nuevo aparece solo, sin tocar la pantalla. Exigir
  // los nombres escritos obligaría a copiarlos, que es justo lo que se evitó.
  //
  // Decimotercera vez en esta sesión que afirmo la forma que imaginé en vez de
  // la propiedad.
  const reg = registroDelServidor();
  assert.ok(Object.keys(reg).length >= 5, "el registro del servidor se vació");
  const p = leer(PANTALLA);
  assert.match(p, /Object\.keys\(defs[^)]*\)\.map\(/,
    "la pantalla no recorre los catálogos que el servidor declara: tendría que " +
    "traerlos escritos a mano y se desfasaría el día que haya uno nuevo");
  assert.match(p, /api\.listPortMasterDefs\(/,
    "la pantalla no pide el registro al servidor");
});

test("los campos obligatorios salen del registro del servidor", () => {
  // Una copia a mano en la pantalla se desfasa el día que el servidor cambie un
  // obligatorio, y entonces el formulario deja mandar algo que va a ser
  // rechazado — o peor, exige algo que ya no hace falta.
  // IGUAL QUE ARRIBA: la pantalla pinta UN CAMPO POR CADA UNO que el servidor
  // declara, y marca los obligatorios leyendo la lista del servidor. Pedir que
  // `document_id` esté escrito en la pantalla sería pedir la copia que este
  // diseño existe para no tener.
  const reg = registroDelServidor();
  assert.ok(reg.drivers?.obligatorios?.length >= 1,
    "el servidor dejó de exigir campos en los conductores: esta prueba mediría otra cosa");
  const p = leer(PANTALLA);
  assert.match(p, /campos\.map\(/,
    "el formulario no pinta un campo por cada uno que el servidor declara");
  assert.match(p, /obligatorios\.includes\(c\)/,
    "el formulario no marca cuáles son obligatorios: quien lo llene no sabría " +
    "qué falta hasta que el servidor lo rechace");
  // Y que NO deje enviar sin los obligatorios: el servidor contesta
  // REQUIRED_FIELDS, y ofrecer el botón para que falle enseña que los botones
  // mienten.
  assert.match(p, /disabled=\{obrando \|\| faltan\.length > 0\}/,
    "el botón se ofrece aunque falten obligatorios");
});
