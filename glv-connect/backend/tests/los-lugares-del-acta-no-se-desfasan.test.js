"use strict";
// GOS-328 · Las dos copias de los lugares del acta, atadas por un trinquete.
//
// LO QUE ENCONTRÉ, Y LO QUE **NO** ES
//
// Quinta de las diez lecturas sin pantalla: `GET /receptions/lugares`. Devuelve
// los lugares donde se puede recibir Y **quién responde por un faltante en cada
// uno** —transporte: la transportadora; bodega del cliente: el cliente; puerto y
// bodega propia: nadie en particular—. Su comentario dice que eso «es lo que
// decide quién responde por un faltante, y quien llena el formulario tiene que
// saberlo al elegir».
//
// La pantalla del acta **sí lo dice**. Pero con una COPIA LOCAL de la regla, no
// con la del servidor: tiene su propio `RESPONSABLE` y su propio
// `ETIQUETA_LUGAR`, y nunca llama a esa ruta.
//
// **No hay defecto vivo.** Las medí y coinciden: los cuatro lugares son los
// mismos y los dos responsables son los mismos. Lo digo así de claro porque
// reportar esto como un defecto encontrado sería inflar el trabajo.
//
// POR QUÉ UN TRINQUETE Y NO UNA REESCRITURA
//
// La regla del dueño es «mejorar, no dañar lo que funciona». Reescribir una
// pantalla que anda bien para que consuma una ruta cuesta, y el beneficio llega
// el día que alguien agregue un quinto lugar. Lo que ese día sale mal:
//
//   · el lugar nuevo NO aparecería en el selector, así que un sitio real de
//     recepción quedaría inalcanzable;
//   · y si tuviera responsable, la pantalla no diría quién responde — que es lo
//     único para lo que ese dato existe.
//
// Un trinquete cuesta este archivo y atrapa ese día. Es la proporción correcta.
//
// LO QUE ESTE TRINQUETE NO HACE
//
// No obliga a que las etiquetas sean iguales: el servidor manda códigos y la
// pantalla escribe frases para la gente («En bodega del cliente»). Eso es
// correcto y no se toca. Lo que ata son los CÓDIGOS y los RESPONSABLES.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-lugares-acta";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ActaDeRecibo.jsx");

function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

// Los dos lados se LEEN, ninguno se escribe a mano acá: una tercera copia dentro
// de la prueba sería el mismo defecto que la prueba vigila.
function lugaresDelServidor() {
  const rec = require("../services/receptions");
  assert.ok(Array.isArray(rec.LUGARES) && rec.LUGARES.length >= 2,
    "el servicio dejó de exponer los lugares: esta prueba no mide nada");
  return rec.LUGARES;
}

function responsablesDelServidor() {
  const ruta = sinComentarios(path.join(__dirname, "..", "routes", "receptions.js"));
  const m = ruta.match(/responsable:\s*\{([\s\S]*?)\}/);
  assert.ok(m, "la ruta dejó de declarar quién responde por lugar");
  const out = {};
  for (const par of m[1].matchAll(/([A-Z_]+):\s*(?:"([^"]*)"|null)/g)) {
    out[par[1]] = par[2] ?? null;
  }
  return out;
}

function pantallaLugares() {
  const p = sinComentarios(PANTALLA);
  const m = p.match(/ETIQUETA_LUGAR\s*=\s*\{([\s\S]*?)\}/);
  assert.ok(m, "la pantalla dejó de declarar los lugares");
  return [...m[1].matchAll(/([A-Z_]+):/g)].map(x => x[1]);
}

function pantallaResponsables() {
  const p = sinComentarios(PANTALLA);
  const m = p.match(/RESPONSABLE\s*=\s*\{([\s\S]*?)\}/);
  assert.ok(m, "la pantalla dejó de declarar quién responde");
  return [...m[1].matchAll(/([A-Z_]+):/g)].map(x => x[1]);
}

test("la pantalla ofrece todos los lugares que el servidor acepta", () => {
  // Un lugar que el servidor acepta y la pantalla no ofrece es un sitio real de
  // recepción que nadie puede elegir.
  const servidor = lugaresDelServidor();
  const pantalla = pantallaLugares();
  const faltan = servidor.filter(l => !pantalla.includes(l));
  assert.deepEqual(faltan, [],
    `el servidor acepta estos lugares y la pantalla no los ofrece: ` +
    `${faltan.join(", ")}. Son sitios reales de recepción que nadie puede elegir`);
});

test("la pantalla no ofrece lugares que el servidor rechaza", () => {
  // Al revés es peor: se llena el acta entera y el servidor la rechaza al final.
  const servidor = lugaresDelServidor();
  const pantalla = pantallaLugares();
  const sobran = pantalla.filter(l => !servidor.includes(l));
  assert.deepEqual(sobran, [],
    `la pantalla ofrece lugares que el servidor rechaza: ${sobran.join(", ")}. ` +
    `Se llenaría el acta completa para que la rechacen al final`);
});

test("los responsables son los mismos de los dos lados", () => {
  // Este dato decide QUIÉN RESPONDE por un faltante. Dos copias que digan cosas
  // distintas harían que la pantalla prometa un responsable y el expediente
  // diga otro.
  const servidor = responsablesDelServidor();
  const conResponsable = Object.entries(servidor)
    .filter(([, v]) => v != null).map(([k]) => k);
  assert.ok(conResponsable.length > 0,
    "el servidor ya no declara ningún responsable: esta prueba no mide nada");

  const pantalla = pantallaResponsables();
  const faltan = conResponsable.filter(l => !pantalla.includes(l));
  assert.deepEqual(faltan, [],
    `el servidor dice que en estos lugares responde alguien y la pantalla no lo ` +
    `nombra: ${faltan.join(", ")}. Quien llena el acta elige el lugar sin saber ` +
    `a quién le está atribuyendo el faltante`);

  // Y al revés: la pantalla no puede nombrar un responsable donde el servidor
  // dice que no hay ninguno. Prometer que responde la transportadora en el
  // puerto sería peor que no decir nada.
  const inventados = pantalla.filter(l => !conResponsable.includes(l));
  assert.deepEqual(inventados, [],
    `la pantalla nombra un responsable donde el servidor dice que no hay: ` +
    `${inventados.join(", ")}. Prometer un responsable que el expediente no ` +
    `sostiene es peor que no decir nada`);
});

test("este trinquete no ata las etiquetas, y es a propósito", () => {
  // El servidor manda códigos; la pantalla escribe frases para la gente. Atar
  // también los textos obligaría a que el servidor supiera cómo se le habla al
  // usuario, que no es su trabajo.
  const p = sinComentarios(PANTALLA);
  const m = p.match(/ETIQUETA_LUGAR\s*=\s*\{([\s\S]*?)\}/);
  // SE EXIGEN TODAS, no «alguna». Mi primera versión pedía que existiera UNA
  // etiqueta de ocho letras o más, y con cuatro etiquetas eso se cumple aunque
  // tres se vuelvan códigos pelados: cambié una por «TRANS» y la prueba siguió
  // verde. «Al menos una» casi nunca es la propiedad que uno quiere.
  const etiquetas = [...m[1].matchAll(/([A-Z_]+):\s*"([^"]*)"/g)]
    .map(x => ({ codigo: x[1], texto: x[2] }));
  assert.ok(etiquetas.length >= 2,
    "no se pudieron leer las etiquetas: esta prueba no mide nada");
  const pelados = etiquetas.filter(e => e.texto.trim().length < 8
                                     || e.texto === e.codigo
                                     || /^[A-Z_]+$/.test(e.texto.trim()));
  assert.deepEqual(pelados.map(e => e.codigo), [],
    `estas etiquetas dejaron de ser frases para la gente: ` +
    `${pelados.map(e => `${e.codigo}="${e.texto}"`).join(", ")}. La pantalla ` +
    `mostraría el código pelado a quien llena el acta`);
});
