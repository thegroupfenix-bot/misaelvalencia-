"use strict";
// GOS-318 · Los prospectos del formulario web no tenían ninguna pantalla.
//
// DE DÓNDE SALIÓ
//
// Última pareja real de las catorce escrituras sin pantalla, y resultó ser más
// que dos escrituras: **el módulo entero no tiene interfaz**. Cuatro rutas
// —listar, ver el detalle, asignar y reintentar el aviso— y cero pantallas.
//
// LO QUE PASA HOY
//
// El formulario del sitio web escribe en `quote_leads` por `POST
// /quotes/intake`. El sistema crea una tarea que pide revisar la solicitud. Y no
// hay dónde revisarla: un prospecto comercial entra y nadie puede verlo sin
// pegarle a la API a mano.
//
// LO QUE ESTA PANTALLA TIENE QUE RESPETAR, Y NO ES OBVIO
//
// 1 · LA LISTA NO TRAE CORREO NI TELÉFONO, a propósito: se ve con nivel 65 y los
//     datos de contacto solo con 70. La pantalla NO puede fingir que los tiene
//     —una columna vacía donde debería ir un correo se lee como «este prospecto
//     no dejó correo», que es lo contrario de lo que pasa—.
//
// 2 · LA ASIGNACIÓN ES MANUAL y el agente tiene que ser de la MISMA empresa, con
//     correo corporativo registrado. El servidor rechaza las tres cosas con
//     frases distintas, y la pantalla tiene que mostrarlas: «el usuario no es un
//     agente comercial activo» y «el agente no tiene correo corporativo» mandan
//     a arreglar cosas diferentes.
//
// 3 · EL ESTADO DEL AVISO AL AGENTE SE VE. Asignar dispara un correo que puede
//     quedar PENDING o FAILED, y hay una ruta para reintentarlo. Sin verlo, se
//     asigna un prospecto y nadie sabe si el agente se enteró — que es
//     exactamente el caso en que el prospecto se pierde.
//
// 4 · LOS AGENTES SALEN DEL SERVIDOR, acotados por empresa. `GET /quotes/agents`
//     ya los filtra; la pantalla no puede ofrecer un selector de usuarios
//     cualquiera.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-prospectos";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Prospectos.jsx");
const RUTA = path.join(__dirname, "..", "routes", "quotes.js");

function sinComentarios(texto) {
  const s = texto.replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")
                                && !l.trim().startsWith("*")).join("\n");
}

function pantalla() {
  assert.ok(fs.existsSync(PANTALLA),
    "no existe la pantalla de prospectos: ninguna de estas pruebas estaría " +
    "midiendo nada");
  return sinComentarios(fs.readFileSync(PANTALLA, "utf8"));
}

test("hoy no hay prospectos, y por eso esto se mide por la pantalla", () => {
  // El formulario web es el que los crea, así que en esta base están en cero.
  // Se deja dicho para que nadie lea las pruebas de abajo como si hubiera datos.
  const db = require("../db/database");
  const n = db.prepare("SELECT COUNT(*) c FROM quote_leads").get().c;
  assert.equal(n, 0,
    `aparecieron ${n} prospecto(s) en la base de prueba: conviene revisar de ` +
    `dónde salieron antes de confiar en el resto`);
});

test("la pantalla existe y está montada en la aplicación", () => {
  const p = pantalla();
  assert.match(p, /\/quotes\/leads/,
    "la pantalla no pide los prospectos");

  // MONTADA, no solo escrita: diez módulos de este repositorio ya tuvieron menú
  // y pantalla vacía, y un componente sin montar es exactamente eso.
  //
  // El montaje se busca EN TODO EL FRONTEND, no en una lista de archivos que yo
  // escriba. Mi primera versión miraba solo `App.jsx` y `ModulePanels.jsx`, la
  // monté en `CommercialWorkspace.jsx`, y la prueba acusó código correcto. Una
  // lista de sitios donde «deberían» montarse las pantallas es una copia a mano
  // del diseño, y se desfasa el día que haya un sitio más.
  const dir = path.join(__dirname, "..", "..", "frontend", "src");
  const archivos = [];
  (function recorrer(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) recorrer(f);
      else if (/\.jsx?$/.test(e.name) && e.name !== "Prospectos.jsx") archivos.push(f);
    }
  })(dir);

  const importa = archivos.filter(f => {
    const t = sinComentarios(fs.readFileSync(f, "utf8"));
    return /from\s+["'][^"']*Prospectos\.jsx["']/.test(t) && /<Prospectos\b/.test(t);
  });
  assert.ok(importa.length > 0,
    "la pantalla de prospectos no la importa y pinta ningún archivo: sería un " +
    "archivo que nadie abre, que es la clase de defecto que este repositorio " +
    "ya pagó diez veces");
});

test("la lista no finge tener el correo ni el teléfono", () => {
  // La ruta los OMITE a propósito —la lista se ve con nivel 65 y el contacto
  // solo con 70—. Una columna vacía donde debería ir un correo se lee como
  // «este prospecto no dejó correo», que es lo contrario de lo que pasa.
  const ruta = sinComentarios(fs.readFileSync(RUTA, "utf8"));
  const sel = ruta.slice(ruta.indexOf("FROM quote_leads") - 400,
                         ruta.indexOf("FROM quote_leads"));
  assert.ok(!/\bemail\b/.test(sel) && !/\bphone\b/.test(sel),
    "la lista del servidor empezó a traer correo o teléfono: esta prueba " +
    "mediría otra cosa");

  const p = pantalla();
  const lista = p.slice(0, p.indexOf("function DetalleDeProspecto") >= 0
    ? p.indexOf("function DetalleDeProspecto") : p.length);
  assert.ok(!/head=\{\[[^\]]*[Cc]orreo/.test(lista),
    "la lista muestra una columna de correo que el servidor no manda: saldría " +
    "vacía siempre y se leería como «no dejó correo»");
});

test("el estado del aviso al agente se ve, y se puede reintentar", () => {
  const p = pantalla();
  // SE EXIGE EL RENDERIZADO, no el nombre: `agent_notify_state` queda también
  // en el mapa de tonos y en la condición del botón de reintentar, así que
  // apagar la rama que lo pinta dejaba la prueba verde. Octava vez en esta
  // sesión, y la octava la encontró un sabotaje.
  assert.match(p, /\{\s*l\.agent_notify_state\s*\n/,
    "la pantalla no PINTA el estado del aviso: se asignaría un prospecto sin " +
    "saber si el agente se enteró, que es justo cuando se pierde");
  // Y que la condición que decide pintarlo salga del dato, no de una constante.
  assert.match(p, /\{l\.agent_notify_state\s*\n\s*\?\s*<Chip/,
    "la decisión de mostrar el estado dejó de depender del estado");
  assert.match(p, /notify-agent/,
    "la pantalla no deja reintentar el aviso, y la ruta existe para eso");
});

test("los agentes salen del servidor, acotados por empresa", () => {
  const ruta = sinComentarios(fs.readFileSync(RUTA, "utf8"));
  assert.match(ruta, /router\.get\("\/agents"/,
    "la ruta de agentes desapareció: esta prueba mediría otra cosa");

  const p = pantalla();
  assert.match(p, /\/quotes\/agents/,
    "la pantalla no pide los agentes al servidor: un selector de usuarios " +
    "cualquiera ofrecería agentes de otra empresa, y el servidor los rechaza");
});

test("el motivo del rechazo se muestra tal como lo escribe el servidor", () => {
  // Son tres rechazos distintos —no es agente, no es de la empresa, no tiene
  // correo corporativo— y mandan a arreglar cosas diferentes. Una frase propia
  // en la pantalla los volvería uno solo.
  const p = pantalla();
  assert.match(p, /\.error\b|\.detail\b/,
    "la pantalla no muestra el motivo que da el servidor: los tres rechazos de " +
    "la asignación mandan a arreglar cosas distintas");
});
