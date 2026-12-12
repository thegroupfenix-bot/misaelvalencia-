"use strict";
// GOS-80 · Detector de CLASE: un filtro de empresa PUESTO Y SIN ALIMENTAR.
//
// EL DEFECTO, PROBADO, Y NINGUNA DETECTORA PODÍA VERLO
//
// `routes/control-tower.js` llamaba así al pesaje del despacho:
//
//   ct.recordWeights({ ...req.body, dispatchId: Number(req.params.id) })
//
// Sin `userId`. Y `recordWeights` SÍ acota: su consulta es
// `WHERE id = ? AND ${a.sql}`, con `a = filtroDeUsuario(userId)`. Pero ese
// ayudante devuelve `1=1` cuando no hay usuario —a propósito, para que una
// llamada interna sin usuario no se quede sin datos—.
//
// O sea: el filtro estaba escrito, se leía bien, y no filtraba nada. Medido
// contra un despacho de OTRA empresa:
//
//   sin userId          ->  { ok: true, net_kg: 36000 }   escribió el pesaje
//   con el userId real  ->  { ok: false, DISPATCH_NOT_FOUND }
//
// Cualquiera con `control-tower.EDITAR` podía registrar tara y destara sobre
// el despacho de otra empresa del grupo. El peso neto es lo que va a la remesa
// y lo que decide el faltante que se le reclama a un transportador.
//
// POR QUÉ LAS OTRAS DOS DETECTORAS SON CIEGAS A ESTO
//
// La ESTRICTA busca el filtro DENTRO de la consulta, y ahí estaba.
// La HEREDADA busca la señal de alcance CERCA de la consulta, y ahí estaba.
//
// Lo que faltaba no estaba en la consulta ni junto a ella: estaba en el
// LLAMADOR, un archivo más allá. Ninguna de las dos mira llamadores, y por eso
// esta mira exactamente eso.
//
// Y SE TAPABA CON UN DEFECTO DEL ARNÉS
//
// Cuatro pruebas de `func-coherencia` sembraban despachos sin empresa. Pasaban
// porque el filtro estaba inerte; y el filtro inerte no se notaba porque las
// filas sembradas tampoco tenían empresa. El arnés y el defecto se tapaban el
// uno al otro, que es la forma más difícil de encontrar.

process.env.DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");

// Se BLANQUEAN las líneas de comentario en vez de quitarlas.
//
// Quitarlas desalinea todos los números de línea, y es el defecto que cometí
// midiendo esto: cada hallazgo señalaba a una línea que no era. Lo descubrí
// porque fui a leer una de las líneas señaladas y ahí no había ningún INSERT.
function codigoDe(fuente) {
  return fuente.split("\n")
    .map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l))
    .join("\n");
}

const archivos = (dir) =>
  fs.readdirSync(path.join(RAIZ, dir)).filter(f => f.endsWith(".js"));

// ─── Y qué llamadores no se lo pasan ────────────────────────────────────────
//
// El argumento de la llamada se toma con paréntesis balanceados: cortar en el
// primer `)` partiría cualquier llamada que lleve `Number(req.params.id)`
// dentro, que son casi todas.
function argumentoDe(codigo, desde) {
  let i = codigo.indexOf("(", desde);
  if (i === -1) return "";
  let nivel = 0;
  for (let j = i; j < codigo.length && j < i + 2000; j++) {
    if (codigo[j] === "(") nivel++;
    else if (codigo[j] === ")") {
      nivel--;
      if (nivel === 0) return codigo.slice(i + 1, j);
    }
  }
  return codigo.slice(i + 1, i + 2000);
}

// ─── Qué servicios acotan por `userId` ──────────────────────────────────────
//
// Una función acota por usuario cuando recibe `userId` entre sus parámetros
// desestructurados Y su cuerpo lo usa para armar el filtro. Se mira el cuerpo
// hasta la siguiente declaración de función de primer nivel.
// La lista de parámetros se lee con paréntesis balanceados, NO solo el primero.
//
// Mi primera versión exigía que el objeto desestructurado fuera el PRIMER
// parámetro —`/^function NAME\s*\(\s*\{/`— y por eso no reconoció
// `transition(dispatchId, toState, { userId, ... })`, que es una de las dos
// funciones que el defecto tocó. La prueba de autocomprobación lo cazó, que es
// para lo que está: un detector que no reconoce el defecto real no sirve.
function funcionesQueAcotan() {
  const out = new Map(); // nombre -> archivo
  for (const f of archivos("services")) {
    const codigo = codigoDe(fs.readFileSync(path.join(RAIZ, "services", f), "utf8"));
    const re = /^function\s+([A-Za-z_$][\w$]*)\s*\(/gm;
    let m;
    while ((m = re.exec(codigo))) {
      const nombre = m[1];
      const firma = argumentoDe(codigo, m.index + m[0].length - 1);
      if (!/\buserId\b/.test(firma)) continue;

      const siguiente = codigo.slice(m.index + m[0].length).search(/^function\s/m);
      const cuerpo = siguiente === -1
        ? codigo.slice(m.index)
        : codigo.slice(m.index, m.index + m[0].length + siguiente);
      // El filtro sale de uno de los dos ayudantes de `tenantScope`.
      if (/\bfiltroDe\w*\s*\(\s*userId\b/.test(cuerpo)) out.set(nombre, `services/${f}`);
    }
  }
  return out;
}

// A QUÉ SERVICIO APUNTA CADA ALIAS DE UN ARCHIVO DE RUTA
//
// Sin esto el detector casa por NOMBRE, y `transition` existe en TRES
// servicios: torre de control, operación portuaria y facturación electrónica.
// Mi primera versión acusó a `fe.transition` —la de facturación, que no acota
// por usuario— diciendo que el filtro estaba en `portOperations`. Un detector
// que señala al archivo equivocado hace perder más tiempo que el defecto.
function aliasDeServicios(codigo) {
  const mapa = new Map();
  const re = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*["']\.\.\/(services\/[\w.-]+?)(?:\.js)?["']\s*\)/g;
  let m;
  while ((m = re.exec(codigo))) mapa.set(m[1], `${m[2]}.js`);
  return mapa;
}

// QUÉ CUENTA COMO «PASARLE EL USUARIO»
//
// No solo `userId:`. El sistema también lo pasa POSICIONALMENTE
// —`ct.advanceBalance(Number(req.params.id), req.user.id)`— y mi primera
// versión acusó a tres llamadas que sí lo pasaban así.
const PASA_EL_USUARIO = [
  /\buserId\b/,
  /\breq\.user\s*\??\.\s*id\b/,
  /\bquien\s*\??\.\s*id\b/,
];

function llamadasSinUsuario() {
  const acotan = funcionesQueAcotan();
  const fugas = [];
  for (const f of archivos("routes")) {
    const codigo = codigoDe(fs.readFileSync(path.join(RAIZ, "routes", f), "utf8"));
    const alias = aliasDeServicios(codigo);
    for (const [nombre, servicio] of acotan) {
      // `xx.nombre(` — la llamada a través del módulo de servicio.
      const re = new RegExp(`\\b([A-Za-z_$][\\w$]*)\\.${nombre}\\s*\\(`, "g");
      let m;
      while ((m = re.exec(codigo))) {
        // Solo cuenta si ese alias apunta AL servicio donde está el filtro.
        if (alias.get(m[1]) !== servicio) continue;
        const arg = argumentoDe(codigo, m.index + m[0].length - 1);
        if (PASA_EL_USUARIO.some(re2 => re2.test(arg))) continue;
        fugas.push({
          archivo: `routes/${f}`,
          linea: codigo.slice(0, m.index).split("\n").length,
          funcion: nombre,
          servicio,
        });
      }
    }
  }
  return fugas;
}

// ─── El detector se comprueba contra el defecto real ────────────────────────

test("el detector reconoce un servicio que acota por usuario", () => {
  const acotan = funcionesQueAcotan();
  // `recordWeights` y `transition` de torre de control son los dos casos que
  // el defecto tocó, y los dos tienen que estar reconocidos.
  assert.ok(acotan.has("recordWeights"),
    "no reconoció `recordWeights` como función que acota por usuario");
  assert.ok(acotan.has("transition"));
  assert.ok(acotan.size >= 3,
    `solo reconoció ${acotan.size} funciones; el sistema tiene más`);
});

test("el detector reconoce la llamada DEFECTUOSA, tal como estaba escrita", () => {
  // La línea exacta de `routes/control-tower.js` antes de GOS-80, contra el
  // mismo predicado que usa el detector y no contra uno más débil escrito
  // para la prueba: si el predicado se afloja, esta prueba tiene que caerse.
  const comoEstaba =
    'const r = ct.recordWeights({ ...req.body, dispatchId: Number(req.params.id) });';
  assert.equal(PASA_EL_USUARIO.some(re => re.test(comoEstaba)), false,
    "el detector cree que la llamada defectuosa pasaba el usuario");

  // Y la corregida sí pasa.
  const corregida =
    'ct.recordWeights({ dispatchId: Number(req.params.id), tareKg: b.tareKg, userId: req.user.id });';
  assert.equal(PASA_EL_USUARIO.some(re => re.test(corregida)), true);

  // Y la forma POSICIONAL también, que es la que el sistema usa en otras seis
  // llamadas y que mi primera versión acusaba en falso.
  const posicional = 'ec.createIssue(req.body, req.user?.id)';
  assert.equal(PASA_EL_USUARIO.some(re => re.test(posicional)), true);
});

test("el paréntesis balanceado no parte una llamada con Number(...) dentro", () => {
  // La primera versión de esto cortaba en el primer `)` y veía
  // `{ dispatchId: Number(req.params.id` como argumento completo. Casi todas
  // las llamadas del sistema llevan un `Number(...)`, así que habría dado
  // hallazgos y no-hallazgos al azar.
  const codigo = 'ct.algo({ dispatchId: Number(req.params.id), userId: req.user.id });';
  const arg = argumentoDe(codigo, codigo.indexOf("(") );
  assert.match(arg, /userId/,
    "cortó el argumento antes de llegar al userId");
});

test("una llamada que SÍ pasa el usuario no se cuenta", () => {
  const codigo = 'const r = ct.transition(id, to, { ...rest, userId: req.user?.id });';
  const arg = argumentoDe(codigo, codigo.indexOf("transition") + 10);
  assert.match(arg, /\buserId\b/);
});

// ─── Y contra el sistema entero ─────────────────────────────────────────────

test("toda ruta que llama a un servicio acotado por usuario le pasa el usuario", () => {
  const fugas = llamadasSinUsuario();
  const detalle = fugas.map(f =>
    `  ${f.archivo}:${f.linea}  ${f.funcion}()  — acota en ${f.servicio}`).join("\n");

  assert.deepEqual(fugas, [],
    "Estas rutas llaman a un servicio que ACOTA POR EMPRESA sin pasarle el " +
    "usuario. El filtro queda escrito y sin alimentar: `filtroDeUsuario(undefined)` " +
    "devuelve `1=1`, así que la consulta ve los datos de TODAS las empresas.\n\n" +
    "Ninguna de las otras dos detectoras puede ver esto: las dos miran la " +
    "consulta y el filtro está ahí. Lo que falta está en el llamador.\n\n" +
    "Pase `userId: req.user.id` y NO esparza `req.body` en un servicio que " +
    "recibe identidad: con el cuerpo se podría elegir la empresa con la que se " +
    `acota.\n\nLlamadas:\n${detalle}`);
});
