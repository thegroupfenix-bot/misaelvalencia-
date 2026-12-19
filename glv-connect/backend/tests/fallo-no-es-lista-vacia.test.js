"use strict";
// ─── GOS-111 · UN FALLO NO SE MUESTRA COMO «NO HAY NADA» ────────────────────
//
// EL DEFECTO, Y POR QUÉ ES DE LOS PEORES
//
// `GET /receptions` respondía 500 el CIEN POR CIENTO de las veces, para todo el
// mundo, desde que se escribió: `services/receptions.js` leía `f.params` de un
// resultado de `tenant.filterFor`, que devuelve `args`. El `...f.params` del
// final reventaba con «undefined is not iterable».
//
// Y `ActaDeRecibo.jsx` lo mostraba como «Sin actas todavía».
//
// Así que quien acababa de registrar un acta de recibo —el documento con el que
// se cierra una entrega y se mide el faltante que responde la transportadora—
// abría la lista y veía que no había nada. La conclusión razonable es que el
// acta se perdió, y la siguiente acción es volver a registrarla.
//
// Un error que la pantalla traduce a «no hay datos» es PEOR que un error
// visible: el visible se reporta, éste se interpreta mal.
//
// LAS TRES COSAS QUE ESTE ARCHIVO VIGILA
//
//  1. Que el listado de actas RESPONDA. Es la prueba del defecto concreto.
//  2. Que nadie vuelva a leer `.params` de un `filterFor`. Es la clase.
//  3. Que una pantalla que carga datos LEA su estado de error. Siete no lo
//     leían, y `useDatos` lo devolvía desde el principio.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-fallo-no-vacio";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

const RAIZ = path.join(__dirname, "..");
const COMPONENTES = path.join(RAIZ, "..", "frontend", "src", "components");

describe("Un fallo no se muestra como lista vacía", () => {

// ─── 1 · EL DEFECTO CONCRETO ────────────────────────────────────────────────

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const ADMIN = H.seed("fallo_admin", "SUPER_ADMIN");

test("GET /receptions responde, y antes fallaba SIEMPRE", async () => {
  const r = await call("GET", "/receptions?limit=50", { token: ADMIN.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(Array.isArray(r.body.actas), "la respuesta trae la lista de actas");
});

test("el servicio no revienta ni con filtros de fecha y lugar", async () => {
  // Los tres parámetros opcionales recorren la otra mitad de la función, que es
  // donde se armaban los argumentos.
  const r = await call("GET",
    "/receptions?desde=2026-01-01&hasta=2026-12-31&lugar=TRANSPORTE&limit=10",
    { token: ADMIN.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("un usuario sin empresa no recibe las actas de todas", async () => {
  // La mitad que impide que el arreglo del campo abra una fuga: la función
  // devolvía `[]` cuando el alcance no se resuelve, y eso se conserva.
  const sinOrg = H.seed("fallo_sin_org", "SUPER_ADMIN", { orgId: null });
  const r = await call("GET", "/receptions", { token: sinOrg.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.actas, []);
});

// ─── 2 · LA CLASE: DOS NOMBRES PARA LO MISMO ────────────────────────────────

test("nadie lee .params del resultado de filterFor", () => {
  // `tenant.filterFor` devuelve `{ ok, sql, args }`; los ayudantes
  // `filtroDeActor` y `filtroDeUsuario` devuelven `{ sql, params }`. Dos
  // nombres para lo mismo existen porque los dos ayudantes se escribieron por
  // separado, y GOS-74 ya pagó esta misma confusión con los nombres de las
  // funciones.
  //
  // Mientras conviven, equivocarse de nombre no da error de compilación: da un
  // `undefined` que revienta en ejecución, y solo cuando alguien abre esa
  // pantalla. Esta prueba lo convierte en una falla de la suite.
  const sospechas = [];
  const recorrer = (dir) => {
    for (const e of fs.readdirSync(path.join(RAIZ, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) { recorrer(rel); continue; }
      if (!e.name.endsWith(".js")) continue;
      const lineas = fs.readFileSync(path.join(RAIZ, rel), "utf8").split("\n")
        // Los comentarios se BLANQUEAN y no se quitan: quitarlos desalinearía
        // los números de línea, y este archivo y el propio servicio EXPLICAN el
        // defecto citando `f.params`. Una detectora que acusa a su propia
        // explicación se desactiva en una semana.
        .map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l));
      for (let i = 0; i < lineas.length; i++) {
        const m = /(?:const|let|var)\s+(\w+)\s*=\s*(?:\w+\.)?filterFor\s*\(/.exec(lineas[i]);
        if (!m) continue;
        const v = m[1];
        // La ventana se corta en la siguiente reasignación del mismo nombre,
        // que es lo que distingue el `f` de dentro de un envoltorio —`function
        // filtro(req) { const f = filterFor(...) }`— del `f` de fuera que sí
        // tiene `params`. Sin este corte, `routes/suppliers.js` salía marcado
        // teniendo el código correcto.
        for (let j = i + 1; j < Math.min(lineas.length, i + 25); j++) {
          if (new RegExp(`(?:const|let|var)\\s+${v}\\s*=`).test(lineas[j])) break;
          if (new RegExp(`\\b${v}\\.params\\b`).test(lineas[j])) {
            sospechas.push(`${rel}:${j + 1} lee ${v}.params, y filterFor devuelve args`);
            break;
          }
        }
      }
    }
  };
  for (const dir of ["routes", "services", "db", "utils"]) recorrer(dir);

  assert.deepEqual(sospechas, [],
    `El resultado de filterFor no tiene .params, tiene .args:\n  ` +
    sospechas.join("\n  "));
});

test("la detectora reconoce el defecto cuando está", () => {
  // Una detectora que nunca vio el defecto que busca no sirve de nada: esto
  // comprueba que el patrón casa con el código tal como estaba escrito.
  const malo = [
    'const f = tenant.filterFor(user, { alias: "r" });',
    'if (!f.ok) return [];',
    'return db.prepare(`SELECT 1 WHERE ${f.sql}`).all(...f.params);',
  ];
  const m = /(?:const|let|var)\s+(\w+)\s*=\s*(?:\w+\.)?filterFor\s*\(/.exec(malo[0]);
  assert.ok(m);
  assert.match(malo[2], new RegExp(`\\b${m[1]}\\.params\\b`));
});

// ─── 3 · LA PANTALLA QUE NO LEE SU ERROR ────────────────────────────────────

test("toda pantalla que carga datos dice cuando la carga falla", () => {
  // `useDatos` devuelve `{ datos, cargando, error, recargar }` desde el
  // principio. Siete pantallas no leían `error`, así que cualquier fallo del
  // servidor salía como la lista vacía de esa pantalla.
  //
  // Vale leerlo de dos formas: con el componente `Fallo`, o pasando `error` a
  // `PanelShell`, que ya lo mostraba. Las dos cuentan.
  const culpables = [];
  const recorrer = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { recorrer(p); continue; }
      if (!e.name.endsWith(".jsx")) continue;
      const src = fs.readFileSync(p, "utf8");
      if (!/useDatos\s*\(/.test(src)) continue;
      // `ui/Panel.jsx` es quien DEFINE el hook y la envoltura: ahí `error` se
      // produce, no se consume.
      if (p.endsWith(path.join("ui", "Panel.jsx"))) continue;
      // GOS-504c · LA CUARTA FORMA, que esta detectora no reconocía.
      //
      // `CosteoDeImportacion` desestructura `error` del hook y ramifica con
      // `if (error) return <…>`. Dice lo que tiene que decir, y la detectora
      // la acusaba igual: un FALSO POSITIVO. Reconocía tres formas --el
      // componente `Fallo`, `error=` o `error:` como propiedad, y `algo.error`
      // -- y no la de desestructurar y ramificar, que es la más directa.
      //
      // Se exigen las DOS cosas, no una: que `error` salga del hook Y que
      // algo lo use para decidir qué se dibuja. Desestructurarlo y no mirarlo
      // es exactamente el defecto que esta prueba persigue, y dejarlo pasar
      // habría cambiado un falso positivo por un falso negativo.
      const sacaError = /\{[^}]*\berror\b[^}]*\}\s*=\s*useDatos\s*\(/.test(src);
      const ramifica  = /\bif\s*\(\s*error\s*\)/.test(src)
                        || /\berror\s*\?/.test(src)
                        || /\berror\s*&&/.test(src);
      const lee = /<Fallo\b/.test(src) || /\berror\s*[=:]/.test(src) ||
                  /\.error\b/.test(src) || (sacaError && ramifica);
      if (!lee) culpables.push(path.relative(COMPONENTES, p));
    }
  };
  recorrer(COMPONENTES);

  assert.deepEqual(culpables, [],
    "Estas pantallas cargan datos y no dicen nada cuando la carga falla, " +
    "así que un 500 se ve como «no hay nada»:\n  " + culpables.join("\n  "));
});

test("la pantalla de actas dice el fallo donde antes decía «sin actas»", () => {
  // La pantalla concreta del hallazgo, porque es la que tradujo un 500 a «no
  // hay nada» sobre el documento con el que se defiende un reclamo.
  const src = fs.readFileSync(path.join(COMPONENTES, "ActaDeRecibo.jsx"), "utf8");
  assert.match(src, /actas\.error/, "lee el error de la consulta de actas");
  assert.match(src, /pendientes\.error/, "y el de las entregas sin acta");
  // El orden importa: el fallo se comprueba ANTES de concluir que la lista
  // está vacía, o la conclusión se saca igual.
  assert.ok(src.indexOf("actas.error") < src.indexOf("Sin actas todavía"),
    "el fallo se comprueba antes de mostrar «Sin actas todavía»");
});

});

// GOS-504c · LA CONTRAPRUEBA DE LA AMPLIACIÓN
//
// Ampliar una detectora es como se aflojan. Esto demuestra que las dos
// condiciones nuevas, juntas, siguen distinguiendo: una pantalla que
// desestructura `error` y NO lo mira sigue siendo culpable.
test("ampliar la detectora no la aflojó: desestructurar sin mirar sigue siendo defecto", () => {
  const sacaError = (src) => /\{[^}]*\berror\b[^}]*\}\s*=\s*useDatos\s*\(/.test(src);
  const ramifica  = (src) => /\bif\s*\(\s*error\s*\)/.test(src)
                             || /\berror\s*\?/.test(src)
                             || /\berror\s*&&/.test(src);
  const lee = (src) => /<Fallo\b/.test(src) || /\berror\s*[=:]/.test(src)
                       || /\.error\b/.test(src) || (sacaError(src) && ramifica(src));

  // El defecto que la prueba persigue: saca el error y lo ignora. Un 500 se
  // vería como «no hay nada».
  const ignora = 'const { datos, cargando, error } = useDatos("/x");\n' +
                 'return <ul>{(datos||[]).map(d => <li key={d.id}>{d.n}</li>)}</ul>;';
  assert.equal(lee(ignora), false, "desestructurar y no mirarlo sigue siendo culpable");

  // Ni siquiera saca el error: el caso original.
  const nada = 'const { datos } = useDatos("/x");\nreturn <ul/>;';
  assert.equal(lee(nada), false);

  // Y la forma legítima que antes se acusaba por error.
  const bien = 'const { datos, cargando, error } = useDatos("/x");\n' +
               'if (error) return <p>No se pudo consultar: {error}</p>;\n' +
               'return <ul/>;';
  assert.equal(lee(bien), true, "desestructurar Y ramificar sí dice cuando falla");
});
