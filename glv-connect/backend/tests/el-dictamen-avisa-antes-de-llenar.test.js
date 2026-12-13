"use strict";
// GOS-325 · El veterinario llenaba el dictamen entero para enterarse al final.
//
// DE DÓNDE SALIÓ
//
// Segunda de las diez lecturas que ninguna pantalla pide:
// `GET /credentials/puedo-firmar`. Contesta, antes de empezar, si quien va a
// firmar puede hacerlo — y si no, por qué, con CUATRO motivos distintos y una
// frase propia para cada uno:
//
//   SIN_CREDENCIAL  no tiene ninguna que habilite a firmar
//   SIN_NUMERO      la tiene registrada sin número
//   SIN_VERIFICAR   está registrada y NADIE la ha verificado
//   VENCIDA         venció, y dice desde cuándo
//
// Ninguna pantalla la consulta.
//
// POR QUÉ IMPORTA, Y POR QUÉ ES UN DEFECTO DE ORDEN
//
// El bloqueo existe porque el dueño lo pidió en su respuesta 18: una credencial
// vencida no puede firmar un dictamen, porque un dictamen firmado con tarjeta
// vencida NO VALE ante la autoridad sanitaria del país de destino — el embarque
// parecería tener dictamen y no lo tendría, y eso se descubre en el puerto de
// llegada.
//
// Pero la pantalla valida **el formulario** —que cada animal marcado no apto
// tenga su causa— y recién al final el servidor rechaza por la credencial. O sea
// que el veterinario llena el lote completo, aprieta «Firmar el dictamen», y ahí
// se entera.
//
// Es exactamente el defecto que ya cerré una vez en los soportes de caja menor:
// **el bloqueo estaba después de validar el formulario**. Y lo anoté entonces
// como lección. Volvió, en otro módulo.
//
// LO QUE ESTA PRUEBA NO PIDE
//
// NO pide que la pantalla bloquee por su cuenta. El servidor ya decide, y una
// pantalla que decide por separado se desincroniza. Lo que pide es que PREGUNTE
// antes y MUESTRE el motivo del servidor, para que nadie llene un formulario que
// va a ser rechazado.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-puedo-firmar";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Ganaderia.jsx");
const RUTA = path.join(__dirname, "..", "routes", "credentials.js");
const SERVICIO = path.join(__dirname, "..", "services", "credentials.js");

// GOS-334 · El filtro compartido, que NO se come el código.
// La copia local usaba `replace(/\/\*…\*\//g, "")`, y en los archivos
// con una cadena que contiene «/*» eso borra miles de caracteres de
// código real. Esta prueba lee uno de esos archivos.
const { sinComentarios: quitar } = require("./helpers/fuente");
function sinComentarios(archivo) {
  return quitar(require("node:fs").readFileSync(archivo, "utf8"));
}

test("el servicio sigue distinguiendo los cuatro motivos", () => {
  // Si se redujeran a uno, la pantalla mostraría «no puede firmar» sin decir qué
  // hacer: registrar la credencial, ponerle el número, pedir que la verifiquen o
  // renovarla son cuatro acciones distintas.
  const servicio = sinComentarios(SERVICIO);
  for (const m of ["SIN_CREDENCIAL", "SIN_NUMERO", "SIN_VERIFICAR", "VENCIDA"]) {
    assert.ok(servicio.includes(m), `el servicio dejó de distinguir «${m}»`);
  }
  // Y que cada motivo venga con su frase: un código en mayúsculas no le dice a
  // nadie qué hacer.
  assert.match(servicio, /detalle:/,
    "el servicio dejó de mandar la frase que explica el motivo");
});

test("la ruta contesta antes de firmar", () => {
  const ruta = sinComentarios(RUTA);
  assert.match(ruta, /router\.get\("\/puedo-firmar"/,
    "desapareció la ruta que contesta si se puede firmar");
  assert.match(ruta, /motivo|detalle/,
    "la ruta ya no devuelve el motivo, así que la pantalla no podría explicarlo");
});

test("la pantalla PREGUNTA antes de que se llene el formulario", () => {
  const p = sinComentarios(PANTALLA);
  assert.match(p, /puedo-firmar/,
    "la pantalla del dictamen no pregunta si quien firma puede hacerlo: el " +
    "veterinario llena el lote completo y se entera al apretar el botón, que es " +
    "el mismo defecto de orden que ya se cerró en los soportes de caja menor");
});

test("muestra el motivo del servidor, no una frase propia", () => {
  // Tres rechazos mandan a arreglar cosas distintas. Una frase escrita en la
  // pantalla los volvería uno solo, y además se quedaría vieja el día que el
  // servicio agregue un quinto motivo.
  // SE ACOTA A LA TARJETA DE LA CREDENCIAL. El archivo pinta `{a.detalle}` en
  // otros DOS componentes —los avisos de otras pantallas— y mi patrón suelto
  // casaba ésos: cambié la frase de la credencial por una propia y la prueba
  // siguió verde.
  //
  // Es el MISMO error que acabo de cometer con `puede` en este mismo archivo y
  // en este mismo ciclo: un nombre que vive en varios componentes y un patrón
  // que toma el primero que encuentra. Dos veces seguidas, así que no es
  // descuido: es que buscar por nombre en un archivo de mil líneas no sirve, y
  // hay que delimitar el trozo antes de afirmar nada.
  const p = sinComentarios(PANTALLA);
  const j = p.indexOf("Usted no puede firmar");
  assert.ok(j > 0,
    "no se encontró la tarjeta que avisa que no puede firmar: esta prueba no " +
    "mide nada");
  const tarjeta = p.slice(j, j + 700);
  assert.match(tarjeta, /\{\s*firma\.datos\.detalle\s*\}/,
    "la tarjeta no PINTA la frase del servidor: mostraría un código en " +
    "mayúsculas, o una frase propia que se desfasa el día que el servicio " +
    "agregue un quinto motivo");
});

test("el botón de firmar no se ofrece cuando el servidor ya dijo que no", () => {
  // Ofrecer un botón que va a ser rechazado enseña que los botones mienten. Y la
  // comprobación de la credencial va JUNTO a la del formulario, no en vez de
  // ella: el formulario incompleto también se rechaza.
  const p = sinComentarios(PANTALLA);
  const i = p.indexOf("Firmar el dictamen");
  assert.ok(i > 0, "no se encontró el botón de firmar: esta prueba no mide nada");
  // SE SIGUE LA VARIABLE, no se exige que la credencial se nombre dentro del
  // `disabled`. El botón usa `!puede`, y `puede` incluye la credencial: eso es
  // CORRECTO —una sola condición que reúne todo lo que impide firmar—, y exigir
  // el nombre ahí obligaría a escribirlo dos veces solo para contentar a la
  // prueba.
  //
  // Quinta vez en cinco ciclos que una prueba mía iba a acusar código correcto
  // por afirmar una forma en vez de la propiedad. Esta vez lo vi antes de tocar
  // el código.
  const bloque = p.slice(Math.max(0, i - 1200), i);
  const cond = bloque.match(/disabled=\{([^}]*)\}/g) || [];
  assert.ok(cond.length > 0,
    "el botón de firmar no tiene condición de habilitado: esta prueba no mide nada");
  const nombres = [...new Set(cond.flatMap(c =>
    [...c.matchAll(/[a-zA-Z_$][\w$]*/g)].map(m => m[0])))];
  // La cadena tiene que llegar hasta la credencial: o el `disabled` la nombra,
  // o nombra una variable que la incluye.
  // LA DEFINICIÓN SE BUSCA DENTRO DEL COMPONENTE DEL BOTÓN, no en el archivo.
  //
  // `Ganaderia.jsx` tiene TRES variables llamadas `puede`, en tres componentes
  // distintos —capacidad, horas, dictamen—, y mi patrón tomaba la PRIMERA: la de
  // capacidad, que no sabe nada de credenciales. Es el mismo error que ya cometí
  // con el ternario de los colores: `match` devuelve la primera coincidencia del
  // archivo, no la del sitio que estoy mirando.
  //
  // El trozo va desde la función que contiene el botón hasta el botón.
  const inicioComp = p.lastIndexOf("function ", i - 1200 > 0 ? i - 1200 : 0) >= 0
    ? p.lastIndexOf("function ", i)
    : 0;
  const componente = p.slice(inicioComp, i);
  const llega = nombres.some(n => {
    if (/firma|credencial/i.test(n)) return true;
    const def = componente.match(new RegExp(`const\\s+${n}\\s*=([\\s\\S]*?);`));
    return !!def && /firma|credencial/i.test(def[1]);
  });
  assert.ok(llega,
    `ninguna condición del botón llega hasta la credencial: ${cond.join(" | ")}. ` +
    `El servidor lo va a rechazar y la pantalla lo ofrece igual`);
});

test("no se duplica la regla: la pantalla no decide por su cuenta", () => {
  // Una pantalla que recalcula si la credencial sirve se desincroniza del
  // servidor, y entonces una de las dos miente. Lo que puede hacer es PREGUNTAR.
  const p = sinComentarios(PANTALLA);
  assert.doesNotMatch(p, /valid_until\s*[<>]/,
    "la pantalla compara fechas de vencimiento por su cuenta: la regla ya vive " +
    "en el servidor y dos copias se desincronizan");
  assert.doesNotMatch(p, /sirve_para_firmar\s*=/,
    "la pantalla recalcula si la credencial sirve, en vez de preguntarlo");
});
