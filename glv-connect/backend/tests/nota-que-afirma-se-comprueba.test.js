"use strict";
// GOS-287 · Una nota que afirma que una columna no existe se comprueba sola
//
// POR QUÉ EXISTE ESTE DETECTOR
//
// La nota desactualizada es la clase de defecto que más veces ha aparecido en
// este repositorio —nueve—, y siempre se equivoca en la misma dirección: hace
// creer que falta un dato que sí está, y entonces el código se escribe sin
// usarlo. Dos ejemplos medidos:
//
//   · GOS-286 · «`inventory_movements` no tiene columna de moneda» · la tenía
//     desde nueve ciclos antes, y el costo que valora cada salida de inventario
//     sumaba dos monedas.
//   · GOS-287 · «`ct_dispatches` no tiene columna de organización» · la tenía,
//     y por eso la cola del RNDC se acotaba por el creador del despacho: «qué
//     me falta por radicar» salía VACÍO.
//
// Encontrarlas a mano funciona una vez. Esta prueba lo vuelve permanente: lee
// las afirmaciones del propio código y las comprueba contra el esquema vivo.
//
// QUÉ MIDE, Y QUÉ NO
//
// Mide las afirmaciones con la forma «`tabla` no tiene columna de X» para X en
// empresa / organización / moneda, que son las tres que han hecho daño. No
// entiende prosa libre, y no pretende hacerlo: un detector que intenta leerlo
// todo da falsos positivos y se desactiva en una semana.
//
// LO QUE APRENDÍ DE MIS PROPIOS DETECTORES: éste tiene que ignorar los
// comentarios que CITAN una afirmación ya corregida («acá decía que…»), porque
// si no, cada corrección que explique lo que arregló se convierte en un fallo.
// Me pasó tres veces en esta sesión con otros detectores.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-notas-afirman";

const db = require("../db/database");

const RAIZ = path.join(__dirname, "..");
const CARPETAS = ["services", "routes", "db", "utils", "middleware"];

// La palabra de la nota y la columna que nombra.
const COLUMNA_DE = {
  "empresa": "organization_id",
  "organización": "organization_id",
  "organizacion": "organization_id",
  "moneda": "currency",
};

// Una afirmación citada como ya corregida no es una afirmación: es la historia
// de un arreglo. Se reconoce por estas marcas en la MISMA línea o en las dos
// anteriores.
const CITA = /ac[áa] dec[íi]a|dec[íi]a,? en un comentario|estaba desactualizad|se qued[óo] viejo/i;

function archivos(dir) {
  const salida = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...archivos(p));
    else if (e.name.endsWith(".js")) salida.push(p);
  }
  return salida;
}

function existeColumna(tabla, columna) {
  let cols;
  try { cols = db.prepare(`PRAGMA table_info(${tabla})`).all(); }
  catch { return null; }                 // tabla con nombre no consultable
  if (!cols.length) return null;         // la tabla no existe: la nota no miente
  return cols.some(c => c.name === columna);
}

test("ninguna nota afirma que falta una columna que YA existe", () => {
  const AFIRMA = /`?([a-z][a-z0-9_]{2,})`?\s+no\s+tiene\s+columna\s+(?:de\s+|propia\s+de\s+)?([a-záéíóúñ]+)/gi;
  const desactualizadas = [];
  let revisadas = 0;

  for (const carpeta of CARPETAS) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;
    for (const archivo of archivos(dir)) {
      const lineas = fs.readFileSync(archivo, "utf8").split("\n");
      for (let i = 0; i < lineas.length; i += 1) {
        const linea = lineas[i];
        if (!/^\s*(\/\/|--|\*)/.test(linea)) continue;   // solo comentarios
        // La frase puede partirse al final de la línea, así que se mira la
        // línea con la siguiente pegada: «no tiene columna de\n// empresa».
        const texto = (linea + " " + (lineas[i + 1] || "")).replace(/^\s*(\/\/|--|\*)\s?/g, " ");
        const contexto = lineas.slice(Math.max(0, i - 3), i + 1).join(" ");
        if (CITA.test(contexto) || CITA.test(texto)) continue;

        for (const m of texto.matchAll(AFIRMA)) {
          const columna = COLUMNA_DE[m[2].toLowerCase()];
          if (!columna) continue;
          revisadas += 1;
          const existe = existeColumna(m[1], columna);
          if (existe === true) {
            desactualizadas.push(
              `${path.relative(RAIZ, archivo)}:${i + 1} · dice que «${m[1]}» no tiene ` +
              `columna de ${m[2]}, y «${columna}» SÍ existe`);
          }
        }
      }
    }
  }

  // Que el detector esté mirando algo: si dejara de reconocer la forma de la
  // frase, pasaría verde sin revisar nada y nadie se enteraría.
  assert.ok(revisadas >= 8,
    `solo reconoció ${revisadas} afirmaciones y se esperaban al menos 8: la ` +
    `expresión dejó de casar con la forma de la frase, así que esta prueba ` +
    `está verde sin medir nada`);

  assert.deepEqual(desactualizadas, [],
    "Hay notas que afirman que falta una columna que ya existe. Esta clase de " +
    "nota hace que el código se escriba sin usar un dato que sí tiene, que es " +
    "como aparecieron GOS-286 y GOS-287:\n  - " + desactualizadas.join("\n  - "));
});
