"use strict";
// GOS-45 · Todo módulo del backend se puede cargar.
//
// POR QUÉ ESTA PRUEBA, QUE PARECE TRIVIAL
//
// Un error de sintaxis en un servicio no rompe una prueba: rompe TODAS las que
// lo importan, y el informe sale con cincuenta líneas rojas en veinte archivos
// que no tienen nada que ver. Me pasó tres veces seguidas, siempre por lo
// mismo: un comentario SQL con comillas invertidas adentro de una plantilla de
// JavaScript.
//
//   db.exec(`
//     -- el `DEFAULT` de esta columna ...   <- la comilla cierra la plantilla
//   `)
//
// Las tres veces el diagnóstico costó más que el arreglo, porque el síntoma
// estaba a veinte archivos de la causa. Esta prueba pone el síntoma en el
// mismo sitio que la causa: un solo renglón rojo con el nombre del archivo.
//
// Y cubre más que esa trampa: cualquier error de sintaxis, una dependencia
// circular que deja un export en `undefined`, un `require` de un archivo que
// se borró o se renombró. Todo lo que impide que el servidor arranque.
//
// NO mide conducta y no pretende hacerlo. Es un cortafuegos de diagnóstico.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
process.env.DB_PATH = process.env.DB_PATH || ":memory:";

// `db/` entra porque es donde vive el esquema, que es el archivo con más SQL
// dentro de plantillas y por tanto el más expuesto a la trampa.
const CARPETAS = ["services", "routes", "middleware", "utils", "db"];

// Un archivo que al cargarse hace algo más que definir cosas no entra: la
// prueba no puede tener efectos. Hoy no hay ninguno; la lista queda por si
// aparece, y con el motivo obligatorio para que no crezca sola.
const NO_SE_CARGAN = new Map([]);

function archivosJs(dir) {
  const salida = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...archivosJs(p));
    else if (e.name.endsWith(".js")) salida.push(p);
  }
  return salida;
}

test("todo módulo de services, routes, middleware, utils y db se carga", () => {
  const roto = [];
  let cargados = 0;

  for (const carpeta of CARPETAS) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;

    for (const archivo of archivosJs(dir)) {
      const rel = path.relative(RAIZ, archivo);
      if (NO_SE_CARGAN.has(rel)) continue;
      try {
        require(archivo);
        cargados++;
      } catch (e) {
        // Solo el mensaje y la primera línea del rastro: el rastro completo de
        // veinte archivos no se lee.
        const donde = String(e.stack || "").split("\n")
          .find(l => l.includes(rel)) || "";
        roto.push(`${rel}\n      ${e.name}: ${e.message}${donde ? `\n      ${donde.trim()}` : ""}`);
      }
    }
  }

  assert.deepEqual(roto, [],
    "Estos módulos no se pueden cargar, así que el servidor no arranca y toda " +
    "prueba que los importe falla por una causa que no es la suya.\n\n" +
    "Si el mensaje dice «missing ) after argument list» en una línea con " +
    "db.exec o db.prepare, es casi seguro un comentario SQL con comillas " +
    "invertidas adentro de la plantilla: la comilla del comentario cierra la " +
    "plantilla. Quítelas del comentario.\n\n  " + roto.join("\n  "));

  assert.ok(cargados > 60,
    `solo se cargaron ${cargados} módulos: la prueba dejó de encontrar los ` +
    "archivos y estaría pasando sin medir nada");
});
