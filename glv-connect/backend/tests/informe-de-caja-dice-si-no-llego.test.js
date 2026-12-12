"use strict";
// GOS-313 · El informe a RH y seguridad no llegaba a nadie, y nadie se enteraba.
//
// DE DÓNDE SALIÓ
//
// Cuarto de los seis avisos que ninguna pantalla lee.
//
// EL REQUISITO ES DEL DUEÑO, no mío: cuando un gasto de caja menor se rechaza
// por FALTA DE AUTORIZACIÓN, queda a cargo de quien lo gastó y **se informa a
// recursos humanos y a seguridad**. El servicio lo hace, y además comprueba si
// el informe llegó a alguien.
//
// LO QUE MEDÍ HOY, con las áreas tal como están:
//
//   RECURSOS_HUMANOS → notificados: 0 · motivo: AREA_SIN_JEFE
//   SEGURIDAD        → notificados: 0 · motivo: AREA_SIN_JEFE
//
// O sea que el informe que el dueño pidió **no le llega a nadie**, las dos
// áreas existen en el catálogo pero nadie ocupa el cargo —lo mismo que bloquea
// el costo de nómina, la P4— y el servicio lo dice campo por campo en
// `aviso_informe`.
//
// LA CAUSA ESTRUCTURAL, que es lo que de verdad se arregla acá
//
// El manejador de la pantalla hacía:
//
//   await apiFetch(path, { method: "POST", body });
//   setAviso({ t: "ok", m: exito });
//
// **Descarta la respuesta** y muestra una frase fija escrita en la pantalla. Así
// que no es que falte mostrar `aviso_informe`: es que NINGÚN campo que el
// servidor devuelva en una acción de caja menor podía llegar a la pantalla.
// Mueren los cuatro: `aviso_informe`, `informe`, `deuda` y `devuelto_al_fondo`.
//
// Arreglar solo el aviso dejaría la causa viva para el siguiente campo, así que
// lo que cambia es el manejador.
//
// POR QUÉ IMPORTA Y NO ES COSMÉTICO
//
// Quien no autoriza el gasto cree que informó. La pantalla le dice «No
// autorizado, y queda a cargo de quien lo gastó» —una frase fija, siempre la
// misma— y el informe se perdió. El día que haya que mostrar que se reportó, no
// hay nada que mostrar, y quien rechazó va a jurar que lo hizo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-informe-caja";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "CashDocumentsPanel.jsx");
const SERVICIO = path.join(__dirname, "..", "services", "cashDocuments.js");

// Los comentarios se quitan antes de buscar: cuatro veces en esta sesión un
// comentario mío satisfizo a un detector mío.
function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

test("el informe a RH y seguridad hoy NO llega a nadie, y el servicio lo dice", () => {
  // Esto no es una hipótesis: se mide contra el sistema tal como está. Si
  // mañana alguien ocupa esos cargos, la prueba lo dirá en su mensaje en vez de
  // seguir afirmando un caso que dejó de existir.
  const db = require("../db/database");
  const avisos = require("../services/avisos");
  const org = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

  const resultados = ["RECURSOS_HUMANOS", "SEGURIDAD"].map(area => ({
    area, ...avisos.avisarAlArea({ areaCode: area, organizationId: org,
      kind: "PRUEBA_GOS_313", title: "t", body: "b" }) }));

  const sinNadie = resultados.filter(r => !r.notificados.length);
  assert.ok(sinNadie.length > 0,
    "las dos áreas ya tienen quien reciba el informe: entonces este aviso dejó " +
    "de tener caso real y conviene revisar si esta prueba sigue midiendo algo");
  // Y que el motivo sea uno de los que el servicio sabe explicar: si apareciera
  // un código nuevo, el texto del aviso lo rotularía mal.
  for (const r of sinNadie) {
    assert.ok(["AREA_SIN_JEFE", "AREA_NO_EXISTE"].includes(r.motivo),
      `«${r.area}» devolvió el motivo «${r.motivo}», que el aviso de caja menor ` +
      `no sabe explicar: lo rotularía como «el área existe y nadie ocupa el cargo»`);
  }
});

test("el servicio sigue avisando cuando el informe no llegó", () => {
  const servicio = sinComentarios(SERVICIO);
  assert.ok(servicio.includes("aviso_informe"),
    "el servicio dejó de avisar que el informe no llegó a nadie");
  // Y que el aviso siga siendo CONDICIONAL: uno que saliera siempre se aprende
  // a ignorar, y uno que no saliera nunca no avisa.
  assert.match(servicio, /areasSinNadie\.length\s*\?\s*\{\s*aviso_informe/,
    "el aviso dejó de colgar de que haya áreas sin nadie");
});

test("el manejador de la pantalla NO descarta la respuesta del servidor", () => {
  // Ésta es la causa estructural, y es la que importa: con la respuesta
  // descartada, ningún campo que el servidor devuelva puede llegar nunca a la
  // pantalla, ni éste ni el siguiente que alguien agregue.
  const pantalla = sinComentarios(PANTALLA);
  assert.doesNotMatch(pantalla, /^\s*await apiFetch\(path/m,
    "el manejador llama al servidor y tira lo que responde: mostrar una frase " +
    "fija escrita en la pantalla hace creer que pasó algo que puede no haber " +
    "pasado");
  assert.match(pantalla, /const\s+\w+\s*=\s*await apiFetch\(path/,
    "el manejador no guarda la respuesta del servidor");
});

test("la pantalla PINTA el aviso y a quién llegó el informe", () => {
  // Se exige la expresión que lo pinta, no el nombre del campo: el nombre
  // aparece también en la guarda. Lo aprendí saboteando, dos ciclos seguidos.
  const pantalla = sinComentarios(PANTALLA);
  assert.match(pantalla, /\{\s*\w+\.aviso_informe\s*\}/,
    "la pantalla no PINTA la frase que dice que el informe no llegó a nadie");
  // SE EXIGE EL RECORRIDO, no el nombre: `respuesta.informe` queda también en
  // la guarda, así que vaciar la lista que se pinta dejaba la prueba verde.
  // Quinta vez en esta sesión que mido el nombre en vez de lo pintado; lo
  // encontré saboteando, igual que las cuatro anteriores.
  assert.match(pantalla, /Object\.entries\(\s*\w+\.informe\s*\)/,
    "la pantalla no recorre el informe para decir a quién SÍ llegó: sin eso, " +
    "«no llegó a recursos humanos» no se puede distinguir de «esta pantalla no " +
    "sabe mirar»");
  assert.match(pantalla, /notificados/,
    "la pantalla no lee a quién se notificó por área");

  // LÍMITE DE ESTA PRUEBA, DICHO EN VOZ ALTA
  //
  // Saboteé `r.notificados?.length` poniéndolo en `false` —con lo cual la
  // pantalla diría «nadie» siempre— y esta prueba SIGUIÓ VERDE: el nombre
  // queda en la rama que dejó de ejecutarse. Una prueba que lee el código
  // fuente no puede distinguir una rama viva de una muerta.
  //
  // No le agrego otro patrón para taparlo. Un patrón más la haría PARECER más
  // fuerte sin serlo, y ésa es la forma en que un detector se vuelve un sello
  // de goma. Lo que de verdad cerraría este hueco es pintar el componente y
  // mirar la salida, que es un trabajo aparte y está anotado en la cola.
});

test("también se ve la deuda y lo que volvió al fondo", () => {
  // Los otros dos campos que morían en el mismo sitio. La cuenta por cobrar a
  // quien gastó sin autorización es plata que alguien debe, y no verla al
  // rechazar hace creer que el rechazo no tuvo consecuencia.
  const pantalla = sinComentarios(PANTALLA);
  for (const campo of ["deuda", "devuelto_al_fondo"]) {
    assert.ok(pantalla.includes(campo),
      `la pantalla no muestra «${campo}», que el rechazo devuelve: el manejador ` +
      `se arregló y este campo sigue sin llegar a nadie`);
  }
});

test("los nombres de la deuda salen del servicio, no de mi memoria", () => {
  // Escribí `monto`, `moneda` y `a_cargo_de`; los reales son `owed_amount`,
  // `owed_by` y un `aviso` propio. Tres nombres inventados que en JavaScript no
  // fallan: habrían pintado una tarjeta vacía que se lee como «no hay deuda».
  //
  // Es la duodécima vez que escribo un nombre de campo de memoria en esta
  // sesión, así que esto no es una anécdota: es la clase de defecto que más
  // veces he cometido, y la que menos se nota.
  //
  // LOS CAMPOS SE DERIVAN DEL SERVICIO. Una lista escrita a mano acá se
  // desfasaría y mediría lo vieja que está la copia.
  const servicio = sinComentarios(SERVICIO);
  const bloque = servicio.slice(servicio.indexOf("deuda = {"));
  const campos = [...new Set([...bloque.slice(0, 420).matchAll(/^\s{6}([a-z_]+):/gm)]
    .map(m => m[1]))];
  assert.ok(campos.length >= 3,
    `se esperaban los campos de la deuda, salieron ${campos.length}: ${campos}`);

  const pantalla = sinComentarios(PANTALLA);
  const noLeidos = campos.filter(c => !pantalla.includes(`deuda.${c}`));
  // `owed_by_user_id` es el número interno de la persona y no se muestra: lo que
  // se lee es su nombre. Se exime POR NOMBRE y con el motivo escrito, no por
  // conteo, para que eximir el siguiente cueste decir por qué.
  const SOLO_INTERNOS = ["owed_by_user_id"];
  assert.deepEqual(noLeidos.filter(c => !SOLO_INTERNOS.includes(c)), [],
    `la deuda trae estos campos y la pantalla no los lee: ${noLeidos.join(", ")}. ` +
    `Un nombre que no existe no falla en JavaScript: pinta una tarjeta vacía ` +
    `que se lee como «no hay deuda»`);
});
