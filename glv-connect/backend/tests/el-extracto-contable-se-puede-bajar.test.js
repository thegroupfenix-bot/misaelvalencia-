"use strict";
// GOS-323 · El extracto para el contador no se podía bajar de ninguna parte.
//
// DE DÓNDE SALIÓ
//
// Cerrado el frente de las escrituras sin pantalla, medí la clase INVERSA: las
// LECTURAS que ninguna pantalla pide. Diez. Y la más grande es ésta: cuatro
// rutas de `extracto-contable`, dos de ellas exportaciones CSV.
//
// POR QUÉ ÉSTA, Y NO OTRA DE LAS DIEZ
//
// Porque es **lo único que el dueño puede usar hoy sin contestar nada**. Su
// respuesta P3 fue: «no tenemos programa contable, trabajamos en excel, por eso
// deseo programa propio». Y el encabezado del módulo dice, escrito desde GOS-153:
//
//   «El MAPEO a los campos de ese programa no está acá y es a propósito […]. Lo
//    que sí sale de lo que GOS tiene no depende de su respuesta, no se pierde
//    cuando llegue, y su contador lo puede usar hoy.»
//
// Lo puede usar hoy — y no había dónde bajarlo. La ruta JSON incluso dice en su
// comentario «y en JSON, PARA LA PANTALLA»: una pantalla que nunca se construyó.
//
// Mientras P29 y el mapeo contable esperan, esto entrega los datos en el formato
// con el que de verdad trabajan.
//
// LO QUE LA PANTALLA TIENE QUE RESPETAR
//
// 1 · EL AVISO DE TRUNCADO. Un extracto grande se corta y el archivo lo dice; la
//     pantalla también tiene que decirlo. Un extracto truncado que parece
//     completo es peor que no tenerlo: se contabiliza un periodo al que le
//     faltan renglones y nada avisa.
//
// 2 · EL AVISO DE MONEDAS. El servicio NO convierte, a propósito, y lo dice en su
//     aviso. Sumar monedas con una tasa inventada cambiaría los importes del
//     periodo sin que nadie lo sepa.
//
// 3 · EL PERIODO VA EN LA DESCARGA. Quién bajó qué periodo queda en la bitácora
//     —el módulo ya lo registra—, y la pantalla no puede mandar un periodo
//     distinto del que muestra.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-extracto";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ExtractoContable.jsx");
const RUTA = path.join(__dirname, "..", "routes", "extracto-contable.js");
const SERVICIO = path.join(__dirname, "..", "services", "extractoContable.js");

function sinComentarios(texto) {
  const s = texto.replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

function pantalla() {
  assert.ok(fs.existsSync(PANTALLA),
    "no existe la pantalla del extracto contable: ninguna de estas pruebas " +
    "estaría midiendo nada");
  return sinComentarios(fs.readFileSync(PANTALLA, "utf8"));
}

test("el servicio sigue entregando el extracto con sus avisos", () => {
  const servicio = sinComentarios(fs.readFileSync(SERVICIO, "utf8"));
  for (const c of ["truncado", "columnas", "filas", "periodo"]) {
    assert.ok(servicio.includes(c), `el servicio dejó de entregar «${c}»`);
  }
});

test("la pantalla existe y está montada", () => {
  // LA RUTA SE ARMA DESDE UNA VARIABLE, y eso es lo CORRECTO: escribirla dos
  // veces es como se desincronizan la consulta y la descarga. Mi primera versión
  // buscaba el camino literal «extracto-contable/ventas» y acusó código bien
  // hecho — cuarta vez en cuatro ciclos que me pasa.
  //
  // Lo que sí se puede afirmar: que la pantalla pide ESE módulo, y que las dos
  // clases —ventas y compras— aparecen como valores que puede tomar.
  const p = pantalla();
  assert.match(p, /\/extracto-contable\//,
    "la pantalla no pide el módulo del extracto");
  for (const cual of ["ventas", "compras"]) {
    assert.ok(p.includes(`"${cual}"`),
      `la pantalla no ofrece el extracto de ${cual}`);
  }

  // Montada, no solo escrita. Se recorre TODO el frontend: una lista de sitios
  // donde «deberían» montarse las pantallas es una copia a mano del diseño y se
  // desfasa —me pasó en GOS-318—.
  const dir = path.join(__dirname, "..", "..", "frontend", "src");
  const archivos = [];
  (function recorrer(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) recorrer(f);
      else if (/\.jsx?$/.test(e.name) && e.name !== "ExtractoContable.jsx") archivos.push(f);
    }
  })(dir);
  // HAY DOS FORMAS VÁLIDAS DE MONTAR, y mi primera versión solo aceptaba una.
  //
  // Exigía `<ExtractoContable />`. Pero este panel monta sus pestañas en una
  // TABLA de componentes —`["extracto", "Etiqueta", Componente]`— que un
  // renderizador común pinta. Es una forma correcta, y la prueba la acusó.
  //
  // Lo que de verdad importa: que alguien la importe Y la use en algún sitio
  // distinto del import. Un import sin uso —que es el defecto real— no pasa,
  // porque el nombre solo aparecería en esa línea. Hay un sabotaje que lo mide.
  const montada = archivos.filter(f => {
    const t = sinComentarios(fs.readFileSync(f, "utf8"));
    if (!/from\s+["'][^"']*ExtractoContable\.jsx["']/.test(t)) return false;
    const fuera = t.split("\n")
      .filter(l => !/from\s+["'][^"']*ExtractoContable\.jsx["']/.test(l))
      .join("\n");
    return /\bExtractoContable\b/.test(fuera);
  });
  assert.ok(montada.length > 0,
    "la pantalla del extracto se importa y no se usa, o no la importa nadie: " +
    "sería un archivo que nadie abre, que es la clase de defecto que este " +
    "repositorio ya pagó diez veces");
});

test("se puede BAJAR el archivo, no solo ver la tabla", () => {
  // Ver los renglones en pantalla no sirve para lo que esto existe: el contador
  // trabaja en Excel y necesita el archivo.
  const p = pantalla();
  assert.match(p, /descargarArchivo/,
    "la pantalla muestra el extracto y no deja bajarlo: el contador trabaja en " +
    "Excel, así que mirar la tabla no le sirve de nada");
  // El nombre del archivo también sale de la variable: `${cual}.csv`. Lo que se
  // exige es que la descarga apunte al CSV y que se llame para las dos clases.
  assert.match(p, /\.csv\?/,
    "la descarga no apunta al archivo CSV, que es lo que el contador necesita");
  const llamadas = [...p.matchAll(/bajar\(\s*"(\w+)"\s*\)/g)].map(m => m[1]);
  assert.deepEqual([...new Set(llamadas)].sort(), ["compras", "ventas"],
    `no se bajan las dos clases: ${JSON.stringify(llamadas)}`);
});

test("el aviso de truncado se PINTA", () => {
  // Un extracto truncado que parece completo es peor que no tenerlo: se
  // contabiliza un periodo al que le faltan renglones y nada avisa.
  const p = pantalla();
  assert.match(p, /\{[^}]*\.truncado/,
    "la pantalla no lee si el extracto quedó truncado");
  assert.match(p, /truncad/i,
    "la pantalla no dice que el extracto quedó cortado");
});

test("el aviso de monedas del servicio se muestra tal como viene", () => {
  // El servicio NO convierte, a propósito, y su aviso lo explica. Reescribirlo
  // en la pantalla haría dos versiones de la misma advertencia, y una de las dos
  // se quedaría vieja.
  const servicio = sinComentarios(fs.readFileSync(SERVICIO, "utf8"));
  assert.match(servicio, /aviso/,
    "el servicio dejó de mandar su aviso: esta prueba mediría otra cosa");
  const p = pantalla();
  assert.match(p, /\{\s*\w+\.aviso\s*\}/,
    "la pantalla no PINTA el aviso del servicio: el campo puede estar leído y " +
    "no mostrarse");
});

test("el periodo que se baja es el que se muestra", () => {
  // La descarga queda en la bitácora con su periodo. Si la pantalla mostrara un
  // periodo y bajara otro, la bitácora diría una cosa y el archivo tendría otra.
  const p = pantalla();
  // HAY UNA SOLA LLAMADA A LA DESCARGA, parametrizada, que es lo correcto: dos
  // llamadas escritas aparte se desincronizan y entonces una baja un periodo y
  // la otra otro. Mi primera versión exigía DOS y acusó la forma buena.
  //
  // Lo que importa es que el periodo salga de UNA variable compartida con la
  // consulta: si la tabla y el archivo armaran su periodo por separado, la
  // bitácora registraría uno y el archivo traería otro.
  const descargas = [...p.matchAll(/descargarArchivo\(([\s\S]*?)\)/g)].map(m => m[1]);
  assert.equal(descargas.length, 1,
    `se esperaba UNA descarga parametrizada, se encontraron ${descargas.length}: ` +
    `varias llamadas escritas aparte se desincronizan`);
  assert.match(descargas[0], /periodo/,
    `la descarga no lleva el periodo compartido: «${descargas[0].slice(0, 80)}»`);
  assert.match(p, /const periodo =[\s\S]{0,160}desde=/,
    "el periodo no se arma en una sola variable");
  assert.match(p, /useDatos\(`\/extracto-contable\/\$\{cual\}\?\$\{periodo\}`\)/,
    "la consulta de la tabla no usa el MISMO periodo que la descarga");

  const ruta = sinComentarios(fs.readFileSync(RUTA, "utf8"));
  assert.match(ruta, /req\.query\.desde/,
    "la ruta dejó de aceptar el periodo, así que la pantalla no puede acotarlo");
});
