"use strict";
// GOS-215 · Detector de CLASE: una acción que se llama mal no funciona, y
// ninguna detectora lo veía.
//
// EL DEFECTO QUE LO ORIGINA
//
// `useAccion` expone `correr(fn, exito)` y hace `await fn()`. La pantalla de
// proveedores le pasaba una RUTA como primer argumento en SEIS sitios:
// registrar un proveedor, mover su activación, habilitarle el portal, cambiar
// el estado de una factura, registrar un pago y registrar una constancia
// tributaria. Las seis lanzaban «fn is not a function», el try/catch de
// `correr` lo atrapaba y la pantalla mostraba ese mensaje en rojo.
//
// Seis acciones muertas en el módulo de cuentas por pagar, y **ninguna de mis
// detectoras lo vio**: comprueban nombres de campo, rutas, valores de listas y
// endpoints sin pantalla —todo eso estaba bien— y no la FORMA DE LA LLAMADA.
// Lo encontré leyendo `useAccion` para escribir otra cosa.
//
// QUÉ MIDE ESTE ARCHIVO
//
// Que nadie le pase una cadena o una plantilla donde el ayudante espera una
// función. Es estrecho a propósito: no comprueba que la función haga lo
// correcto, solo que haya una función. Eso es lo que distingue «esta acción
// hace algo discutible» de «esta acción no puede funcionar nunca».
//
// LA LECCIÓN, PARA LA PRÓXIMA
//
// Un ayudante que recibe `fn` y otro que recibe `path` no se distinguen al
// leer la llamada, y el error solo aparece al hacer clic. Donde haya dos
// convenciones vivas, hace falta un detector; si algún día todos los paneles
// usan la misma, este archivo se puede borrar.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FRONT = path.join(__dirname, "..", "..", "frontend", "src");

function archivos(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...archivos(p));
    else if (/\.jsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

// Los comentarios NO cuentan. Mi propio comentario del arreglo cita la forma
// rota para explicarla, y un detector que se dispara con su propia
// documentación es el que enseña a ignorarlo. Me pasó al escribir esto.
function sinComentarios(fuente) {
  return fuente.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

// Los ayudantes que reciben una FUNCIÓN como primer argumento.
const RECIBEN_FUNCION = ["correr"];

function llamadasMalFormadas() {
  const malas = [];
  for (const f of archivos(FRONT)) {
    const codigo = sinComentarios(fs.readFileSync(f, "utf8"));
    for (const ayudante of RECIBEN_FUNCION) {
      const re = new RegExp(`\\b${ayudante}\\(\\s*["'\`]`, "g");
      let m;
      while ((m = re.exec(codigo))) {
        const linea = codigo.slice(0, m.index).split("\n").length;
        malas.push(`${path.relative(FRONT, f)}:${linea}  ${ayudante}(…) ` +
                   `recibe una cadena donde espera una función`);
      }
    }
  }
  return malas;
}

test("ninguna pantalla le pasa una ruta a un ayudante que espera una función", () => {
  const malas = llamadasMalFormadas();
  assert.deepEqual(malas, [],
    `${malas.length} llamada(s) con la forma equivocada. El ayudante hace ` +
    `\`await fn()\`, así que una cadena lanza «fn is not a function» y la ` +
    `acción NO FUNCIONA NUNCA —el error se ve en rojo en la pantalla, no en ` +
    `una prueba—.\n\n` +
    `Envuélvala: \`correr(() => apiFetch(ruta, opciones), "mensaje")\`.\n\n` +
    `Sitios:\n  ${malas.join("\n  ")}`);
});

test("el detector reconoce la forma rota, o no está midiendo nada", () => {
  // La forma que de verdad apareció en `Proveedores.jsx`, con plantilla y con
  // cadena. Si esto dejara de marcarse, el detector quedaría de adorno.
  const conPlantilla = 'onClick={() => correr(`/suppliers/${p.id}/portal`, { method: "POST" })}';
  const conCadena = 'correr("/suppliers", { method: "POST" })';
  const buena = 'correr(() => apiFetch("/suppliers", { method: "POST" }), "listo")';

  const re = /\bcorrer\(\s*["'`]/;
  assert.ok(re.test(conPlantilla), "la forma con plantilla tiene que marcarse");
  assert.ok(re.test(conCadena), "la forma con cadena tiene que marcarse");
  assert.ok(!re.test(buena),
    "y la forma correcta NO: un detector que marca lo que funciona enseña a " +
    "ignorarlo");
});

test("hay pantallas que usan el ayudante, o el barrido no mira nada", () => {
  // Una lista vacía es también lo que devuelve un barrido roto: si nadie usa
  // `correr`, el cero de arriba no significa nada.
  const usos = archivos(FRONT)
    .filter(f => /\bcorrer\(/.test(sinComentarios(fs.readFileSync(f, "utf8"))));
  assert.ok(usos.length >= 5,
    `solo ${usos.length} archivo(s) usan \`correr\`: el barrido dejó de ` +
    `encontrar las pantallas y pasaría sin medir nada`);
});
