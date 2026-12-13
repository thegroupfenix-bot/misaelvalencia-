"use strict";
// GOS-332 · «Esta columna no se mueve»: el panel que lo confiesa y no hace nada.
//
// DE DÓNDE SALIÓ
//
// El dueño pidió, textualmente, que «los paneles sus botones estén activos […]
// necesito que esto esté funcional y podamos cargar información».
//
// Medí los 80 paneles buscando cuáles no pueden cargar nada. Mi primera medición
// marcó **30** y era falsa: no contaba los que guardan por el ayudante `api`.
// Corregida dio **diez**, y de ésas **seis eran falsos positivos míos** —visores
// de PDF, componentes controlados que guardan a través de su pantalla padre, y
// uno que sube archivos por `FormData` y no por el ayudante—.
//
// Queda UNA real, y es exactamente lo que el dueño describe.
//
// EL PANEL QUE LO CONFIESA
//
// `PostulacionesDeProveedor` tiene **un solo botón: «Ver»**. Y su propia pantalla
// lo dice, escrito en la celda del estado:
//
//     «esta columna no se mueve»
//
// Un proveedor se postula desde el sitio, el sistema crea una tarea pidiendo
// revisarla, alguien la abre… y no puede hacer nada.
//
// LO QUE EL SERVIDOR YA RESOLVIÓ, Y LA PANTALLA IGNORA
//
// Un ciclo anterior pensó esto con cuidado y lo dejó escrito en la ruta:
//
//   · `supplier_applications.status` nace en PENDING_REVIEW y **nada lo mueve**,
//     a propósito: qué estados son legítimos es una decisión del dueño.
//   · En cambio la respuesta trae **`ya_procesada`**, derivado de si existe un
//     proveedor creado desde esa postulación —leyendo `suppliers.application_id`—,
//     «porque entre una columna de estado que nadie mueve y la existencia real
//     del proveedor, el que no miente es el segundo».
//   · Y `registrar` acepta `application_id`, así que el proveedor puede quedar
//     ligado a la postulación de la que salió.
//
// O sea: la pantalla muestra **la columna que miente** y tira el dato derivado, y
// el botón que faltaba —crear el proveedor desde la postulación— tiene su camino
// servido en el servidor desde hace ciclos.
//
// LO QUE ESTA PRUEBA NO PIDE
//
// NO pide mover `status`. Esa decisión sigue siendo del dueño y no la invento: lo
// que se muestra es la verdad derivada, no una columna nueva.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-postulacion";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "PostulacionesDeProveedor.jsx");
const RUTA = path.join(__dirname, "..", "routes", "suppliers.js");
const SERVICIO = path.join(__dirname, "..", "services", "suppliers.js");

function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

test("el servidor sigue derivando la verdad en vez de copiarla", () => {
  // SE EXIGE EL CÁLCULO, no el alias. Reemplacé la subconsulta por un `0` y el
  // alias `AS ya_procesada` sobrevivió, así que la prueba pasó con la respuesta
  // mintiendo «ninguna procesada» para todas.
  const ruta = sinComentarios(RUTA);
  // SE AFIRMA LA PROPIEDAD, no el texto exacto. Mi primera versión clavaba la
  // subconsulta carácter por carácter, y al agregarle el filtro de empresa
  // —por una razón buena, que la detectora de fugas me señaló— mi propia prueba
  // se puso roja. Una prueba que se rompe cuando el código mejora pide que el
  // código no mejore.
  assert.match(ruta, /EXISTS \(SELECT 1 FROM suppliers s[\s\S]{0,160}application_id = a\.id/,
    "la ruta dejó de derivar si ya hay proveedor: devolvería el mismo valor para " +
    "todas las postulaciones, y la pantalla mostraría «pendiente» incluso para " +
    "las que ya se procesaron");

  const servicio = sinComentarios(SERVICIO);
  assert.match(servicio, /application_id/,
    "el proveedor dejó de poder ligarse a la postulación de la que salió");
});

test("la pantalla muestra la verdad derivada, no la columna que no se mueve", () => {
  // SE EXIGE LO QUE SE PINTA EN LA CELDA, no que el nombre aparezca: también se
  // usa para el color del chip, así que volver a poner `{a.status}` como texto
  // dejaba la prueba verde.
  const p = sinComentarios(PANTALLA);
  assert.match(p, /\{a\.ya_procesada \? "proveedor creado" : "pendiente de alta"\}/,
    "la celda no muestra si la postulación ya se procesó: volvería a mostrar la " +
    "columna de estado que nace en PENDING_REVIEW y nunca cambia");
  // Y que no quede el texto que confiesa el defecto: si sigue ahí, es que el
  // defecto sigue ahí.
  assert.doesNotMatch(p, /esta columna no se mueve/,
    "la pantalla todavía dice «esta columna no se mueve»: el aviso sobra cuando " +
    "ya se muestra el dato que sí se mueve");
});

test("se puede CREAR el proveedor desde la postulación", () => {
  // Es el botón que el dueño pidió: uno que sirva. El camino está servido en el
  // servidor desde hace ciclos y nadie lo llamaba.
  const p = sinComentarios(PANTALLA);
  assert.match(p, /method:\s*"POST"|api\.\w*[Ss]upplier/,
    "la pantalla no puede crear el proveedor: el panel se queda en «Ver», que es " +
    "el botón que el dueño señaló como inútil");
  assert.match(p, /application_id/,
    "el proveedor se crearía SIN ligarlo a su postulación, y entonces " +
    "`ya_procesada` seguiría diciendo que no se ha procesado");
});

test("no se ofrece crear dos veces el mismo proveedor", () => {
  // Si la postulación ya se procesó, ofrecer el botón invita al duplicado — y un
  // proveedor duplicado parte su historial de pagos y de documentos en dos.
  // LA GUARDA REAL es el `prov ? … : <alta>` del detalle: el alta solo se ofrece
  // cuando NO hay proveedor. Mi primer patrón casaba con el ternario del chip de
  // la lista, que no decide nada sobre el botón.
  const p = sinComentarios(PANTALLA);
  assert.match(p, /\{prov \?[\s\S]{0,600}<AltaDesdePostulacion/,
    "el alta no cuelga de que NO exista ya el proveedor: invitaría a crearlo dos " +
    "veces, y un duplicado parte en dos su historial de pagos y documentos");
});

test("la razón social llega llena, porque es lo único obligatorio", () => {
  // `registrar` exige `legal_name` y nada más. La postulación trae `company`, así
  // que el formulario puede venir con eso puesto en vez de hacer que alguien lo
  // vuelva a teclear mirando la pantalla de al lado.
  const servicio = sinComentarios(SERVICIO);
  assert.match(servicio, /\["legal_name"\]\.filter/,
    "cambió lo que el servicio exige: esta prueba mediría otra cosa");

  const p = sinComentarios(PANTALLA);
  assert.match(p, /legal_name/,
    "el formulario no manda la razón social, que es lo único que el servicio " +
    "exige");
  // SE EXIGE EL PRELLENADO, no que la palabra «company» aparezca —aparece en
  // los respaldos de lectura del contenido—. Lo que importa es que el valor
  // inicial del campo salga de la postulación.
  assert.match(p, /legal_name:\s*empresa/,
    "la razón social no se prellena con la empresa de la postulación: haría " +
    "teclear a mano un dato que ya está en pantalla, y ahí es donde se cambia " +
    "una letra sin querer y nace un proveedor que no se puede cruzar con su " +
    "postulación");
});

// ─── GOS-333 · Y QUE EL DATO DERIVADO NO CRUCE DE EMPRESA ───────────────────
//
// Al agregar `ya_procesada` a la lista NO le puse el filtro de empresa, y la
// detectora de fugas lo marcó con la línea exacta. Tenía razón, y el daño era
// de los dos lados:
//
//   · la empresa B habría visto «proveedor creado» por un alta que hizo la
//     empresa A —información de otra empresa—;
//   · y peor: a B se le habría ESCONDIDO el botón de dar de alta su propio
//     proveedor, porque la postulación figuraba ya procesada.
//
// El detalle ya lo resolvía con `filtro(req, "s")`. La regla estaba escrita una
// vez y yo escribí la segunda sin mirarla — el defecto que más veces he cerrado
// en este repositorio, cometido por mí.
//
// Esta prueba es de FORMA, y se dice: comprueba que el filtro esté DENTRO de la
// subconsulta. La de conducta la cubre `tenant-isolation`, que es la que lo
// encontró.
test("el dato derivado se filtra DENTRO de la subconsulta", () => {
  const ruta = sinComentarios(RUTA);
  const i = ruta.indexOf('router.get("/applications"');
  assert.ok(i > 0, "no se encontró la lista de postulaciones");
  const lista = ruta.slice(i, ruta.indexOf("});", i));

  assert.match(lista, /EXISTS \(SELECT 1 FROM suppliers s[\s\S]{0,120}AND \$\{fp\.sql\}\)/,
    "la subconsulta que deriva `ya_procesada` no filtra por empresa: la lista " +
    "diría «proveedor creado» por un alta de otra empresa del grupo, y le " +
    "escondería el botón a la empresa que todavía no lo creó");
  assert.match(lista, /\.all\(\.\.\.fp\.params\)/,
    "el filtro se arma y no se le pasan sus parámetros: la consulta compararía " +
    "contra un valor ausente, que en SQL no es igual a nada");
});
