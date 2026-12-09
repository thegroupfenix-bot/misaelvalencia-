"use strict";
// GOS-158 · Una pantalla no usa de React lo que no importó.
//
// EL DEFECTO QUE LA ORIGINA, Y ES MÍO, DE HACE DIEZ MINUTOS
//
// Agregando el buscador de la bitácora escribí `<React.Fragment>` en `App.jsx`.
// Ese archivo NO importa `React`: importa solo los hooks por nombre
// —`import { useState, useEffect, ... } from "react"`—. Así que `React` es
// `undefined` en ese ámbito y `React.Fragment` revienta AL RENDERIZAR.
//
// `npx vite build` pasó limpio las dos veces. Para el empaquetador
// `React.Fragment` es una expresión válida sobre un identificador libre, y el
// error solo existe cuando el navegador ejecuta esa rama.
//
// POR QUÉ ESTO ES UNA PANTALLA EN BLANCO, Y NO UN ERROR CUALQUIERA
//
// Un componente que lanza durante el render desmonta el árbol: el usuario no
// ve un mensaje, ve la pantalla vacía. Es exactamente lo que el dueño pidió que
// no pasara, y es la tercera vez en este proyecto que aparece por una vía
// distinta —diez módulos con menú y sin pantalla, una pantalla que leía un
// campo con otro nombre, y ahora un identificador sin importar—.
//
// Y LA RAMA PUEDE TARDAR DÍAS EN EJECUTARSE
//
// Lo mío estaba dentro de `{buscado && ...}`: solo se renderiza cuando alguien
// filtra. Una prueba de humo que abre la pantalla no lo habría encontrado.
//
// QUÉ MIDE
//
// Para cada archivo del frontend: si usa `React.algo`, que importe `React`; y
// si usa por nombre una exportación de React —`useState`, `Fragment`,
// `memo`...—, que esté en la lista de lo que importa de "react".
//
// Los nombres se comparan solo contra las exportaciones CONOCIDAS de React. Un
// `useDatos` o un `useAccion` de este repositorio no entran, porque son de
// otros módulos y no tienen por qué venir de "react".

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FRONT = path.join(__dirname, "..", "..", "frontend", "src");

// Exportaciones de React que se usan por nombre en este repositorio o que son
// candidatas razonables. La lista es cerrada a propósito: con una heurística
// abierta —«todo lo que empiece por use»— el detector marcaría los hooks
// propios del proyecto, que es un falso positivo, y un detector que marca
// código bueno es un detector que alguien apaga.
const DE_REACT = new Set([
  "Fragment", "StrictMode", "Suspense", "Component", "PureComponent",
  "createContext", "createElement", "cloneElement", "forwardRef", "memo",
  "lazy", "useState", "useEffect", "useLayoutEffect", "useRef", "useMemo",
  "useCallback", "useContext", "useReducer", "useId", "useTransition",
  "useDeferredValue", "useSyncExternalStore", "useImperativeHandle",
  "useDebugValue", "useInsertionEffect",
]);

function archivos(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) archivos(p, acc);
    else if (/\.(jsx?|tsx?)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

// Lo que el archivo trae de "react": el nombre por omisión y los nombrados.
function importaDeReact(texto) {
  const porOmision = new Set();
  const nombrados = new Set();
  const re = /import\s+([^;]*?)\s+from\s+["']react["']/g;
  for (const m of texto.matchAll(re)) {
    const clausula = m[1];
    // `import React, { useState } from "react"` → las dos partes.
    const llaves = clausula.match(/\{([^}]*)\}/);
    if (llaves) {
      llaves[1].split(",").map(x => x.trim()).filter(Boolean).forEach(x => {
        // `useState as useEstado` cuenta por el nombre LOCAL, que es el que se
        // usa en el cuerpo.
        const partes = x.split(/\s+as\s+/);
        nombrados.add((partes[1] || partes[0]).trim());
      });
    }
    const antes = clausula.replace(/\{[^}]*\}/, "").replace(/,/g, " ").trim();
    if (antes && !antes.startsWith("*")) porOmision.add(antes);
    if (/\*\s+as\s+(\w+)/.test(clausula)) {
      porOmision.add(clausula.match(/\*\s+as\s+(\w+)/)[1]);
    }
  }
  return { porOmision, nombrados };
}

// Quita cadenas y comentarios: un `React.Fragment` dentro de un comentario
// —como los de este mismo archivo— no es código.
function sinTextoMuerto(t) {
  return t
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:[^`\\]|\\.)*`/g, "``")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
}

function faltantes(texto, etiqueta = "(texto)") {
  const codigo = sinTextoMuerto(texto);
  const { porOmision, nombrados } = importaDeReact(texto);
  const malos = [];

  // 1 · `React.algo` sin traer `React`.
  for (const m of codigo.matchAll(/\bReact\.(\w+)/g)) {
    if (!porOmision.has("React")) {
      malos.push(`${etiqueta}: usa React.${m[1]} y no importa React`);
      break;
    }
  }

  // 2 · Un nombre de React usado sin estar en la lista de importados. Se busca
  // como llamada —`useMemo(`— o como etiqueta JSX —`<Fragment`—, que son las
  // dos formas en que estos nombres aparecen.
  for (const nombre of DE_REACT) {
    if (nombrados.has(nombre)) continue;
    // Con `React` importado, `React.useMemo(...)` es legítimo y no cuenta.
    const usoDirecto = new RegExp(`(?<!\\.)\\b${nombre}\\s*\\(`).test(codigo) ||
                       new RegExp(`<\\s*${nombre}[\\s/>]`).test(codigo);
    if (!usoDirecto) continue;
    // Puede estar definido o importado de otra parte en el mismo archivo.
    const propio = new RegExp(
      `(function|const|let|class)\\s+${nombre}\\b|\\b${nombre}\\b[^\\n]*from\\s+["'](?!react["'])`)
      .test(codigo);
    if (propio) continue;
    malos.push(`${etiqueta}: usa ${nombre} y no lo importa de "react"`);
  }
  return malos;
}

// ─── Control: tiene que marcar MI defecto ───────────────────────────────────
//
// Una lista vacía es también lo que devuelve un detector roto, y en este
// repositorio ya hubo dos de esos. Antes de creerle el cero de abajo, se le da
// de comer el defecto exacto que originó este archivo.
test("el detector marca el defecto que originó este archivo", () => {
  const miDefecto = `
import { useState, useEffect } from "react";
function Pantalla() {
  const [x] = useState("");
  return <React.Fragment>{x}</React.Fragment>;
}`;
  const m = faltantes(miDefecto, "defectuoso.jsx");
  assert.ok(m.some(x => /React\.Fragment/.test(x)),
    `no vio el \`React.Fragment\` sin importar React:\n${m.join("\n")}`);

  // La otra mitad: un hook usado y no importado.
  const hookSuelto = `
import { useState } from "react";
function P() { const v = useMemo(() => 1, []); return <b>{v}</b>; }`;
  assert.ok(faltantes(hookSuelto, "x.jsx").some(x => /useMemo/.test(x)),
    "no vio el hook usado sin importar");

  // Y el arreglo NO se marca, o la detectora obligaría a deshacerlo.
  const correcto = `
import { useState, Fragment } from "react";
function P() { const [x] = useState(""); return <Fragment>{x}</Fragment>; }`;
  assert.deepEqual(faltantes(correcto, "correcto.jsx"), []);

  // Ni la forma con React por omisión.
  const conReact = `
import React from "react";
function P() { return <React.Fragment><b>a</b></React.Fragment>; }`;
  assert.deepEqual(faltantes(conReact, "conreact.jsx"), []);

  // Ni un hook PROPIO del repositorio, que no viene de react.
  const propio = `
import { useDatos } from "./ui/Panel.jsx";
function P() { const d = useDatos("/x"); return <b>{d.datos}</b>; }`;
  assert.deepEqual(faltantes(propio, "propio.jsx"), []);
});

test("hay archivos de frontend que medir, o el detector no mide nada", () => {
  const todos = archivos(FRONT);
  assert.ok(todos.length >= 50,
    `solo ${todos.length} archivos de frontend. Si el número se derrumbó, o el ` +
    `proyecto cambió de forma o este barrido dejó de encontrarlos, y en los dos ` +
    `casos hay que mirar antes de confiar en el cero de la prueba siguiente.`);
});

test("ninguna pantalla usa de React algo que no importó", () => {
  const malos = [];
  for (const f of archivos(FRONT)) {
    malos.push(...faltantes(fs.readFileSync(f, "utf8"),
                            path.relative(FRONT, f).split(path.sep).join("/")));
  }
  assert.deepEqual(malos, [],
    `${malos.length} uso(s) de React sin importar.\n\n` +
    `Esto NO lo atrapa \`vite build\`: para el empaquetador es una expresión ` +
    `válida sobre un identificador libre, y revienta cuando el navegador ` +
    `ejecuta esa rama. Un componente que lanza al renderizar desmonta el árbol, ` +
    `así que el usuario ve la PANTALLA EN BLANCO, no un mensaje.\n\n` +
    `Y la rama puede tardar días en ejecutarse: la mía estaba dentro de un ` +
    `condicional que solo se cumple cuando alguien filtra.\n\n` +
    `Sitios:\n  ${malos.join("\n  ")}`);
});

test("este archivo no perdió ninguna prueba por el camino", () => {
  // Borrar una prueba de más es silencioso: nada se pone rojo.
  const texto = fs.readFileSync(__filename, "utf8");
  assert.equal((texto.match(/^test\(/gm) || []).length, 4);
});
