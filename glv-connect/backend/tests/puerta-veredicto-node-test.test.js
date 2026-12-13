"use strict";
// La puerta de calidad decide verde/rojo de cada prueba con veredicto-node-test.sh.
// Defecto que esto fija: con Node 24 `node --test` imprime el resumen `spec`
// («ℹ pass 1») y el filtro `^# (pass|fail)` dejaba en rojo una prueba que pasó.
// Aquí se corren archivos de prueba reales —válido, vacío, saltado, fallido,
// colgado, y uno que falla fuera de los casos— y se mide el veredicto.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const LIB = path.join(__dirname, "..", "herramientas", "veredicto-node-test.sh");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "puerta-veredicto-"));
const escribir = (n, c) => { const f = path.join(dir, n); fs.writeFileSync(f, c); return f; };
const T = "import {test} from 'node:test';\n";

// Dentro de `node --test`, NODE_TEST_CONTEXT hace que un `node --test` hijo
// emita su resultado al padre y no a stdout; se limpia para medir como la puerta.
function entorno() { const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; return e; }

function veredicto(archivo, seg = 20, env = {}) {
  const r = spawnSync("bash", ["-c", `. "${LIB}"; if correr_node_test "$1" ${seg}; then echo VERDE; else echo ROJO; fi; echo "$VEREDICTO_RESUMEN"`, "_", archivo],
    { encoding: "utf8", env: { ...entorno(), ...env } });
  const [v, ...resto] = r.stdout.trim().split("\n");
  return { v, resumen: resto.join(" ") };
}

test("acepta una ejecución válida", () => {
  const r = veredicto(escribir("ok.mjs", T + "test('a',()=>{});"));
  assert.equal(r.v, "VERDE", r.resumen);
  assert.match(r.resumen, /pass=1 fail=0 cancelled=0/);
});

test("un resumen en formato spec no se interpreta: sin TAP no hay verde", () => {
  const r = spawnSync("bash", ["-c", `. "${LIB}"; veredicto_de_salida 0 $'ℹ pass 1\nℹ fail 0\nℹ cancelled 0' && echo VERDE || echo ROJO`], { encoding: "utf8" });
  assert.equal(r.stdout.trim(), "ROJO");
});

test("rechaza una ejecución sin casos aprobados (todos saltados)", () => {
  const r = veredicto(escribir("skip.mjs", T + "test('a',{skip:true},()=>{});"));
  assert.equal(r.v, "ROJO", r.resumen);
  assert.match(r.resumen, /pass=0/);
});

test("rechaza una ejecución con un caso fallido aunque otro pase", () => {
  const r = veredicto(escribir("bad.mjs", T + "test('a',()=>{}); test('b',()=>{throw new Error('x')});"));
  assert.equal(r.v, "ROJO", r.resumen);
});

test("rechaza un archivo que termina con error de salida", () => {
  const r = veredicto(escribir("exit.mjs", "process.exit(3);"));
  assert.equal(r.v, "ROJO", r.resumen);
});

test("rechaza un archivo que no existe", () => {
  assert.equal(veredicto(path.join(dir, "no-existe.mjs")).v, "ROJO");
});

test("rechaza una ejecución que agota el tiempo", () => {
  const r = veredicto(escribir("hang.mjs", T + "test('a',()=>new Promise(()=>setInterval(()=>{},1000)));"), 2);
  assert.equal(r.v, "ROJO", r.resumen);
});

test("la puerta usa el veredicto y ya no filtra '^# (pass|fail)' en la sección de navegador", () => {
  const puerta = fs.readFileSync(path.join(__dirname, "..", "herramientas", "puerta-de-calidad.sh"), "utf8");
  assert.match(puerta, /veredicto-node-test\.sh/);
  const nav = puerta.slice(puerta.indexOf("═══ 3"));
  assert.doesNotMatch(nav, /grep -E '\^# \(pass\|fail\)'/);
  assert.match(nav, /correr_node_test/);
  assert.ok((puerta.match(/correr_node_test/g) || []).length >= 2);
});
