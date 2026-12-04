// Presencia pública del registro GACC: número único, enlaces, cinco idiomas, alcance y sin overlays.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const N = "YA110000PDY110K805";
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const pages = ["index.html", "pollo.html", "pollo-colombiano.html"];

test("el identificador publicado es único y sin la variante histórica", () => {
  for (const f of [...pages, "estructura-corporativa.html", "cotizacion.html", "registro-clientes.html"]) {
    assert.ok(!read(f).includes("YA11000PDY110K805"), `${f} no debe llevar la variante con un cero menos`);
  }
  for (const f of pages) assert.ok(read(f).includes(N), `${f} muestra ${N}`);
});

test("enlaces a #china existen y el destino tiene ese id", () => {
  assert.match(read("pollo-colombiano.html"), /id="china"/);
  const home = read("index.html");
  const links = home.match(/href="\/pollo-colombiano\?v=\d+#china"/g) || [];
  assert.ok(links.length >= 3, "portada: menú escritorio, menú móvil y bloque destacado");
  assert.match(read("pollo.html"), /href="\/pollo-colombiano#china"/);
});

test("cinco idiomas en portada, sección avícola y bloque China", () => {
  const home = read("index.html");
  const block = home.slice(home.indexOf('id="gacc"'), home.indexOf("</section>", home.indexOf('id="gacc"')));
  for (const l of ["es", "en", "pt-br", "ar", "zh"]) assert.match(block, new RegExp(`lang-${l}>`), `portada ${l}`);
  const mob = home.match(/class="nav-gacc"[^>]*>(.*?)<\/a>/g) || [];
  assert.equal(mob.length, 2);
  for (const m of mob) for (const l of ["es", "en", "pt-br", "ar", "zh"]) assert.match(m, new RegExp(`lang-${l}>`));
  const pollo = read("pollo.html");
  for (const l of ["es", "en", "pt", "ar", "zh"]) assert.match(pollo, new RegExp(`${l}:\\{gaccT:`), `pollo.html ${l}`);
  const pc = read("pollo-colombiano.html");
  const alcance = pc.slice(pc.indexOf('id="gacc-alcance"'), pc.indexOf('id="mercados"'));
  for (const l of ["es", "en", "pt-br", "ar", "zh"]) assert.match(alcance, new RegExp(`lang-${l}>`), `alcance ${l}`);
});

test("alcance: registro corporativo, no aprobación sanitaria ni autorización general", () => {
  const pc = read("pollo-colombiano.html");
  assert.match(pc, /plantas certificadas únicamente con respaldo identificable/);
  for (const f of ["index.html", "pollo.html"]) {
    const t = read(f);
    assert.match(t, /plantas certificadas únicamente con respaldo identificable/);
    assert.match(t, /aprobación sanitaria de producto, origen o planta/);
  }
});

test("sin overlay ni modal en los bloques GACC", () => {
  const home = read("index.html");
  const css = home.slice(home.indexOf(".home-gacc{"), home.indexOf("</style>", home.indexOf(".home-gacc{")));
  assert.ok(!/position:\s*fixed|inset:\s*0/.test(css));
  const pollo = read("pollo.html");
  const st = pollo.slice(pollo.indexOf(".gacc-id{"), pollo.indexOf("</style>", pollo.indexOf(".gacc-id{")));
  assert.ok(!/position:\s*fixed|inset:\s*0/.test(st));
});
