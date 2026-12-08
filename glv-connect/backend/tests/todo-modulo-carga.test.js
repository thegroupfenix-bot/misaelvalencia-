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

// ─── GOS-66 · La trampa concreta, por quinta vez ────────────────────────────
//
// La prueba de arriba caza CUALQUIER módulo que no cargue, y por eso ya atrapó
// esto cinco veces. Pero el mensaje que da es un `SyntaxError: missing ) after
// argument list` apuntando a la línea del `db.exec(`, que no dice cuál es el
// problema.
//
// El problema siempre es el mismo: una comilla invertida dentro de un comentario
// SQL que vive en una plantilla de JavaScript. La comilla CIERRA la plantilla.
//
//   db.exec(`
//     -- La lista la valida `utils/listas.js`, no un CHECK.   <-- la rompe
//     CREATE TABLE ...
//   `);
//
// Pasa porque el estilo de comentar de este proyecto usa comillas invertidas
// para nombrar archivos y columnas, y dentro de un `db.exec` eso no se puede.
//
// Esta prueba lo dice por su nombre y señala el archivo y la línea, para que la
// sexta vez cueste un minuto y no diez.
test("ninguna plantilla de SQL tiene comillas invertidas en sus comentarios", () => {
  const malos = [];
  for (const carpeta of CARPETAS) {
   const dir = path.join(RAIZ, carpeta);
   if (!fs.existsSync(dir)) continue;
   for (const archivo of archivosJs(dir)) {
    const rel = path.relative(RAIZ, archivo);
    const texto = fs.readFileSync(archivo, "utf8");
    // Cada `db.exec(\`` ... hasta su cierre. Se buscan las comillas invertidas
    // en las líneas de comentario SQL de dentro.
    const lineas = texto.split("\n");
    let dentro = false;
    lineas.forEach((l, i) => {
      if (!dentro && /db\.(exec|prepare)\(`/.test(l)) { dentro = true; return; }
      if (dentro && /^\s*`\)/.test(l)) { dentro = false; return; }
      if (!dentro) return;
      // Solo los comentarios SQL: una comilla invertida en SQL de verdad
      // —un identificador citado— es otra cosa y no se juzga acá.
      if (/^\s*--/.test(l) && l.includes("`")) {
        malos.push(`${rel}:${i + 1}  ${l.trim().slice(0, 80)}`);
      }
    });
   }
  }

  assert.deepEqual(malos, [],
    "Acá hay una comilla invertida dentro de un comentario SQL que está dentro " +
    "de una plantilla de JavaScript. La comilla CIERRA la plantilla y el módulo " +
    "no carga, con un `SyntaxError: missing ) after argument list` que no dice " +
    "por qué.\n\nQuítelas: dentro de un db.exec no se pueden usar para nombrar " +
    "archivos ni columnas.\n\nSitios:\n  " + malos.join("\n  "));
});

// ─── GOS-71 · El `_req` que sí se usa, por SEXTA vez ────────────────────────
//
// Un manejador declarado `(_req, res)` promete que no usa la petición. Cuando
// alguien —yo, seis veces en esta sesión— le agrega algo que SÍ la usa y no le
// quita el guion bajo, el resultado es:
//
//   const counts = db.prepare(`... WHERE ${filtro(req).sql}`)   // req no existe
//
// Y lo peor es CUÁNDO falla. El módulo carga perfectamente: el cuerpo del
// manejador no se evalúa hasta que llega una petición. Así que la prueba de
// carga pasa, el arranque pasa, y revienta con `ReferenceError: req is not
// defined` en la primera llamada real a esa ruta.
//
// Las seis veces lo encontró una prueba de conducta o un 500 en una corrida
// manual. Esta prueba lo encuentra en el acto y dice dónde.
//
// NO se exige quitar el guion bajo de los manejadores que de verdad no usan la
// petición: ese guion es información útil y quitarlo sería ruido. Lo que se
// prohíbe es la contradicción.
test("ningún manejador declara `_req` y usa `req` en su cuerpo", () => {
  const malos = [];
  for (const carpeta of CARPETAS) {
    const dir = path.join(RAIZ, carpeta);
    if (!fs.existsSync(dir)) continue;
    for (const archivo of archivosJs(dir)) {
      const texto = fs.readFileSync(archivo, "utf8");
      const rel = path.relative(RAIZ, archivo);

      // Cada manejador que empieza con `(_req, res)` y su cuerpo hasta el
      // cierre de la llamada a `router.<verbo>(`. Se cuentan paréntesis para no
      // cortar en el primero que aparezca dentro.
      for (const m of texto.matchAll(/\(\s*_req\s*,\s*res\s*\)\s*=>\s*\{/g)) {
        // EL CUERPO TERMINA EN EL SIGUIENTE `router.`, Y NO CONTANDO LLAVES
        //
        // Mi primera versión contaba llaves. Las llaves dentro de cadenas, de
        // plantillas y de expresiones regulares la engañaron: en
        // `routes/media.js` se comió el final del manejador, siguió leyendo los
        // siguientes —que sí usan `req` legítimamente— y acusó a uno que no
        // tenía el defecto.
        //
        // Contar llaves bien exige un analizador de verdad. La frontera del
        // siguiente `router.<verbo>(` es tosca pero NO produce falsos
        // positivos, que es lo que importa en un detector: uno que acusa de más
        // se aprende a ignorar, y entonces deja de servir para el caso real.
        const desde = m.index + m[0].length;
        const siguiente = texto.slice(desde).search(/\n\s*router\.\w+\s*\(/);
        const hasta = siguiente === -1 ? texto.length : desde + siguiente;
        const cuerpo = texto.slice(desde, hasta)
          // Los comentarios no cuentan: este mismo archivo de pruebas y varios
          // módulos MENCIONAN `req` al explicar el defecto. Es la trampa que me
          // ha pillado cinco veces con otros detectores.
          .split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");

        if (/\breq\b(?!uire)/.test(cuerpo)) {
          const linea = texto.slice(0, m.index).split("\n").length;
          malos.push(`${rel}:${linea}`);
        }
      }
    }
  }

  assert.deepEqual(malos, [],
    "Acá un manejador se declara `(_req, res)` —el guion bajo promete que no " +
    "usa la petición— y su cuerpo usa `req`. El módulo CARGA igual, porque el " +
    "cuerpo no se evalúa hasta que llega una petición: revienta con " +
    "`ReferenceError: req is not defined` en la primera llamada real.\n\n" +
    "Quítele el guion bajo al parámetro.\n\nSitios:\n  " + malos.join("\n  "));
});

test("el detector de `_req` reconoce el defecto y no acusa al caso legítimo", () => {
  // Una lista vacía es también lo que devuelve un detector roto.
  const conDefecto = `router.get("/x", g, (_req, res) => {\n  const a = filtro(req);\n});`;
  const legitimo  = `router.get("/y", g, (_req, res) => {\n  return res.json({ ok: true });\n});`;
  const soloComentario = `router.get("/z", g, (_req, res) => {\n  // antes usaba req\n  return res.json({});\n});`;
  // Y `require` NO cuenta como uso de `req`: comparte las tres primeras letras.
  const conRequire = `router.get("/w", g, (_req, res) => {\n  const x = require("./x");\n  return res.json({});\n});`;

  const mide = (fuente) => {
    const m = /\(\s*_req\s*,\s*res\s*\)\s*=>\s*\{/.exec(fuente);
    if (!m) return false;
    const desde = m.index + m[0].length;
    const siguiente = fuente.slice(desde).search(/\n\s*router\.\w+\s*\(/);
    const hasta = siguiente === -1 ? fuente.length : desde + siguiente;
    const cuerpo = fuente.slice(desde, hasta)
      .split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");
    return /\breq\b(?!uire)/.test(cuerpo);
  };

  assert.equal(mide(conDefecto), true, "tiene que cazar el defecto");
  assert.equal(mide(legitimo), false, "y no acusar al que de verdad no usa req");
  assert.equal(mide(soloComentario), false, "ni a una mención en un comentario");
  assert.equal(mide(conRequire), false,
    "`require` no es `req`: si lo contara, acusaría a medio sistema");
});
