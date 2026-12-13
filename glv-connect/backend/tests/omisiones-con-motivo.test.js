"use strict";
// GOS-54 · Una prueba omitida que ya pasa es protección apagada.
//
// EL DEFECTO (§5 del auditor divergente)
//
// Había veinte pruebas marcadas `{ skip: "defecto N del informe" }`. Son
// pruebas escritas a propósito para que FALLEN mientras el defecto está abierto,
// y se omiten para que la suite no esté roja de forma permanente.
//
// El problema: cuando el defecto se cierra, nadie vuelve a levantar la omisión.
// La prueba queda escrita, correcta, afirmando la conducta buena, y APAGADA. Si
// el defecto reaparece, no avisa nadie.
//
// Lo midió el auditor y lo volví a medir sobre el árbol de hoy, corriendo las
// dieciocho una por una con `--test-name-pattern`: CUATRO ya pasaban.
//
//   defecto 14  una nota crédito no puede corregir por más de lo facturado
//   defecto 1   la función del CARGO no se resuelve por HTTP
//   defecto 32  el neto no debería poder superar al bruto
//   defecto 57  aportar evidencia debería dejar línea en la bitácora
//
// Las cuatro estaban cerradas desde hacía commits, con su prueba apagada al
// lado. La del defecto 32 tenía, inmediatamente antes, otra prueba llamada
// «DEFECTO 32 cerrado»: la prueba que celebra el arreglo encendida y la que lo
// vigila apagada.
//
// POR QUÉ UN TRINQUETE Y NO UNA COMPROBACIÓN AUTOMÁTICA
//
// Lo ideal sería que esta prueba corriera las omitidas y fallara si alguna pasa.
// Se puede —es lo que hice a mano— pero cuesta un proceso de node por prueba,
// unos treinta segundos en cada corrida de la suite, para una revisión que hace
// falta cuando se cierra un defecto y no cada vez que alguien corre las pruebas.
//
// Así que es un trinquete sobre la LISTA, que cuesta milisegundos: la lista está
// escrita acá, y cambiarla obliga a decir qué cambió. Es la misma técnica que el
// trinquete de deuda de alcance heredado, que ya me hizo escribir mejor código
// cuatro veces.
//
// CÓMO SE REVISA, CUANDO SE CIERRA UN DEFECTO
//
//   node --test --test-name-pattern="<el nombre de la prueba>" tests/<archivo>
//
// con el `{ skip: ... }` quitado. Si pasa, el defecto está cerrado: se levanta
// la omisión y se quita de la lista de abajo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");

// ─── GOS-121 · LA LISTA QUEDÓ VACÍA, Y ESO LA VUELVE MÁS ESTRICTA ───────────
//
// El 2026-12-09 se levantó la última omisión. De las dieciocho que llegó a
// haber, ninguna se levantó bajando el estándar: cada una se cerró de una de
// estas cuatro formas, y la distinción es lo que vale la pena conservar.
//
//   ERA UN DEFECTO REAL y se arregló —5, 10, 11, 17, 19—.
//
//   LA PROTECCIÓN YA EXISTÍA CON OTRO NOMBRE y la prueba buscaba un campo que
//   nunca existió —55 de la segunda pasada—. Al encenderla destapó un defecto
//   de verdad.
//
//   EL ARNÉS ERA IRREAL y lo escondía: nombres de campo que el servicio no lee
//   —6—, o una ruta en singular cuando la que guarda es la plural —18—.
//
//   ERA UNA ASPIRACIÓN DESCARTADA con motivo, y la prueba se reescribió para
//   afirmar la decisión real —48 de la segunda pasada—.
//
// Con la lista vacía, CUALQUIER `skip: "defecto …"` que alguien agregue hace
// fallar esta prueba. Es el estado más estricto que este archivo puede tener, y
// es a propósito: una omisión nueva ahora tiene que declararse y explicarse,
// que es justo lo que no pasó con las dieciocho anteriores.

// Las omisiones que siguen fallando CON RAZÓN, comprobadas una por una el
// 2026-12-08. Cada una es un defecto abierto del informe de funcionalidad.
//
// El número entre paréntesis es cuántas veces aparece ese motivo en ese archivo:
// el defecto 10 tiene dos pruebas, una por cada cara.
const OMISIONES_VIGENTES = {
  "func-coherencia.test.js": [
    // GOS-115 · El salto del defecto 3 se quitó, y NO podía levantarse nunca
    // como estaba escrito: las nueve pruebas buscaban la cadena literal
    // `INSERT INTO <tabla>` en `routes/`, y el código no la contiene jamás
    // porque las nueve se escriben con `insertar("<tabla>", …)`, que interpola
    // el nombre. La comprobación no podía dar positivo pase lo que pase.
    //
    // Las nueve pruebas CREAN ahora el registro por HTTP, con el cuerpo que
    // cada ruta exige, y comprueban que la fila quedó. Al escribirlas salieron
    // tres campos que yo había escrito de memoria —`number_from` y no
    // `range_from`, `BOV_NOVILLO` y no «BOVINO», y los nombres del costeo— que
    // una prueba de cadenas no habría visto nunca.
    // GOS-114 · El salto del defecto 15 se quitó. Los dos netos del mismo
    // camión ya se cruzan —por la visita, que es el vínculo que ya existía— y
    // la diferencia se dice en la respuesta, en la bitácora del despacho y en
    // su detalle.
    //
    // La mitad que NO se cerró es una decisión del dueño y está en
    // docs/PREGUNTAS_ABIERTAS.md (E4): cuál de los dos pesajes manda. Por eso
    // el sistema AVISA y no bloquea, y por eso la prueba levantada afirma
    // exactamente eso en vez de seguir esperando un bloqueo que nadie decidió.
    // GOS-98 · El defecto 16 se cerró y su prueba dejó de estar saltada, así que
    // sale de esta lista. Este registro falló al quitar el `skip` y eso es
    // justo su trabajo: la lista y el código tienen que decir lo mismo, o la
    // lista pasa a ser una colección de omisiones que ya nadie sabe si siguen
    // vigentes.
    // GOS-120 · El salto del defecto 17 se quitó: ERA EL DEFECTO QUE CONVERTÍA
    // OCHO MÓDULOS EN OCHO ISLAS, y está arreglado. El esquema le agregó
    // `operation_id` a las tablas de cada módulo para esto, y los listados la
    // FILTRAN, pero ningún endpoint la escribía: el vínculo quedaba solo en
    // `operation_links` y el filtro del módulo no devolvía nunca nada. El
    // expediente encontraba la pieza y la pieza no encontraba el expediente.
    //
    // Ahora `link` escribe la columna en la MISMA transacción que el vínculo, y
    // la lista de tablas se deriva del esquema —`entity` llega en el cuerpo de
    // la petición, así que interpolarlo sin lista sería inyección—.
    //
    // Y salieron dos cosas que la omisión no nombraba: vincular NO comprobaba
    // que la pieza existiera —quedaba un vínculo a un id inventado y el
    // expediente lo listaba— y una pieza ya vinculada a otra operación se
    // habría movido de expediente en silencio.
    // GOS-121 · El salto del defecto 18 se quitó: YA ESTABA CERRADO y el
    // NOMBRE DE LA RUTA lo escondía. La omisión medía `POST /agro/costing`
    // —SINGULAR—, que es la vista previa: calcula y no guarda, igual que
    // `/einvoicing/preview`. El que guarda es `POST /agro/costings` —PLURAL—,
    // devuelve identificador y consecutivo `COST-AAAA-NNNNN`, y
    // `GET /agro/costings` lo lista.
    //
    // El defecto era UNA LETRA de diferencia en el nombre de la ruta. Las dos
    // pruebas afirman ahora las dos conductas nombrando cuál es cuál, para que
    // nadie vuelva a medir la previa creyendo que mide el guardado.
    // GOS-121 · El salto del defecto 19 se quitó: ERA UN DEFECTO REAL y está
    // arreglado. Dos convenciones para nombrar los campos del cuerpo convivían
    // —camelCase en cuatro módulos, minúscula_con_guión en otros cuatro— y el
    // MISMO concepto con el mismo valor se aceptaba en uno y se rechazaba en el
    // otro. Peor: el error no decía que el problema fuera el nombre, decía que
    // faltaba el campo.
    //
    // Se aceptan LAS DOS, en un middleware que corre antes de todos los
    // routers. Elegir una y migrar la otra mitad habría roto a todo cliente de
    // la convención abandonada, la aplicación de GLV incluida, que llama a los
    // dos grupos.
    //
    // Solo el primer nivel, a propósito: varios módulos guardan un campo del
    // cuerpo TAL CUAL como JSON, y meter alias dentro ensuciaría lo guardado
    // con claves que nadie mandó.
  ],
  "func-limites.test.js": [
    // GOS-118 · Las dos omisiones del defecto 10 se quitaron: ERA UN DEFECTO
    // REAL y está arreglado. Una factura electrónica con precio unitario
    // negativo se emitía con 200 y quedaba un documento de venta con total
    // negativo; una retención de 99.999.999 sobre una factura de 119.000 lo
    // dejaba negativo por el otro camino.
    //
    // Que no es una regla de negocio que yo fije lo prueba el propio sistema:
    // existe NOTA_CREDITO, con referencia obligatoria y con el control de no
    // exceder lo facturado. Una factura en negativo es una nota crédito escrita
    // en el formulario equivocado.
    //
    // Al escribirlo salió una TERCERA puerta al mismo sitio que la auditoría no
    // nombró: precio y descuento los dos positivos, con el descuento mayor que
    // la línea. Y los dos bordes quedan fijados: retención igual al total entra
    // —cero no es negativo— y una retención normal sigue restando.
    // GOS-119 · El salto del defecto 11 se quitó: ERA UN DEFECTO REAL y está
    // arreglado. La comparación de vigencia es de TEXTO, y `"tampoco" >
    // "2027-12-31"` es cierto en JavaScript: una fecha mal escrita producía
    // TARIFF_EXPIRED sobre una tarifa perfectamente vigente, o sea que el
    // error apuntaba al sitio equivocado.
    //
    // El lector de días se mudó a `utils/fechaLocal.leerDia` —donde vive la
    // lógica de fechas— y `fechaValida` de las nueve altas se expresa SOBRE él,
    // igual que `parseRate` sobre `parseDecimal`. Copiarlo habría sido la sexta
    // copia de una regla en este repositorio.
    //
    // De paso quedaron cerradas dos cosas que la omisión no nombraba: el día
    // que no existe —`Date.parse("2026-02-31")` da el 3 de marzo, no falla— y
    // la salida anterior a la entrada, que liquidaba con 200 y cero días de
    // almacenaje sobre una estadía que sí existió.
  ],
  // ─── GOS-116 · LAS DOS OMISIONES DE LA MATRIZ DE ROLES, LEVANTADAS ───────
  //
  //   defecto 8 · NO ERA UN DEFECTO TÉCNICO, y lo medí: el eje aditivo ya
  //     permite conceder la aprobación técnica. Sin conceder, el jefe de
  //     operación en tierra recibe 403; con `SST_PERMISOS` concedida, pasa la
  //     puerta. Lo que falta no es código, es a qué cargos se les concede, y
  //     eso es una regla de negocio: está en PREGUNTAS_ABIERTAS (E5). Las tres
  //     pruebas afirman ahora las DOS mitades —por omisión no, concedida sí—,
  //     que es lo que hace que la concesión no se rompa en silencio.
  //
  //   defecto 9 · La prueba comparaba el código contra una COPIA A MANO del
  //     código —una tabla de lo que cada módulo exige— y la copia se desfasó:
  //     decía que `/livestock` solo exige VER cuando hoy `POST
  //     /livestock/fitness` exige APROBAR. Con esa tabla vieja habría seguido
  //     acusando a la función del veterinario de no conceder nada mucho
  //     después de que empezara a conceder. El mapa se DERIVA de los
  //     enrutadores, y con él quedan tres huérfanas de verdad, en un trinquete
  //     por NOMBRE —no por número— para que no se pueda cambiar una por otra.
  // ─── GOS-117 · LAS DOS OMISIONES DE SEGREGACIÓN, LEVANTADAS ──────────────
  //
  //   defecto 5 · ERA UN DEFECTO REAL y está arreglado. `PUT
  //     /access/users/:id/functions` REEMPLAZA el conjunto de concesiones y la
  //     simulación de segregación SUMABA al anterior, así que evaluaba un
  //     estado que nunca iba a existir: un contador que deja de registrar y
  //     pasa a aprobar se rechazaba por «registra y aprueba». Y la única
  //     salida que el error ofrecía era `accept_risk` —registrar un riesgo
  //     aceptado inexistente—, o sea que el control enseñaba a saltárselo.
  //
  //   defecto 6 · YA ESTABA CERRADO y el arnés lo escondía. `selfReleaseCheck`
  //     existe y responde 409 CERTIFICA_Y_LIBERA nombrando el esquema. La
  //     prueba fallaba porque mandaba `schemeCode`/`certBodyCode`/`issuedOn` y
  //     el servicio lee `scheme`/`bodyCode`/`issuedAt`: nunca se creó el
  //     certificado, y sin certificado la segregación no tiene a quién
  //     comparar. Encima lo tapaba con un `assert.ok([200,400,409]...)`, que
  //     acepta cualquier resultado.
  // ─── GOS-113 · LAS DOS ÚLTIMAS OMISIONES DE LA SEGUNDA PASADA, LEVANTADAS ─
  //
  // Las dos estaban de más, por motivos distintos, y las dos salen de esta
  // lista porque este archivo exige que cada omisión declarada EXISTA en el
  // código:
  //
  //   defecto 55 · La protección YA ESTABA PUESTA desde el 2026-12-07: el
  //     dictamen viaja en `integridad`, en la raíz de la respuesta y en
  //     español, y la prueba apagada buscaba `payload_hash_valid` o
  //     `integrity` dentro de `document`, nombres que nunca existieron.
  //     Encenderla destapó un defecto REAL: la huella se resumía sobre las
  //     líneas CALCULADAS mientras el INSERT aplica `uom || "TM"`, así que toda
  //     factura creada por el camino real —el formulario no manda unidad—
  //     nacía acusada de ALTERADO. Un mecanismo de integridad que acusa a
  //     todos es un mecanismo apagado.
  //
  //   defecto 48 · Era una ASPIRACIÓN DESCARTADA. Exigía deduplicar por
  //     CONTENIDO, y eso se midió y se descartó al cerrar el defecto 48: dos
  //     ventas idénticas el mismo día son legítimas y fundirlas perdería una
  //     factura. Un salto que nombra un camino que nadie va a tomar no se
  //     levanta nunca, se queda pareciendo deuda. Las dos pruebas nuevas
  //     afirman la decisión real: misma clave de formulario, mismo documento;
  //     dos ventas iguales sin clave, dos documentos.
  "func2-doble-envio.test.js": [
    // GOS-63 · El salto del defecto 51 se quitó: la prueba corre.
    //
    // Decía «un segundo cliente con el mismo NIT debería bloquearse» y estaba
    // saltada porque no se bloqueaba. Ahora se bloquea —índice único sobre el
    // NIT normalizado más validación de aplicación— así que la prueba dejó de
    // ser una aspiración y pasó a ser una afirmación.
    //
    // Quitarlo de esta lista es obligatorio: este archivo exige que cada
    // omisión declarada EXISTA en el código, para que la lista no se vuelva un
    // inventario de saltos que ya nadie tiene.
  ],
};

// Este archivo se excluye de su propio barrido, y las líneas de comentario se
// descartan antes de buscar.
//
// LA TRAMPA, POR QUINTA VEZ EN ESTE PROYECTO
//
// La primera versión de esta función leía el archivo completo, comentarios
// incluidos, y se acusó A SÍ MISMA: el encabezado de acá arriba CITA la forma
// del marcador para explicar el defecto, y esa cita no es código.
//
// Es exactamente la trampa que ya me mordió en el detector de vigencias, en el
// de la bitácora, en el de listas cerradas y en el de funciones sin camino. Y
// esta vez dentro del detector escrito para cazar protecciones apagadas, que
// tiene su gracia.
//
// Un detector que acusa al que documentó bien se desactiva, y un detector
// desactivado es peor que ninguno, porque parece que vigila.
const ESTE_ARCHIVO = path.basename(__filename);
const sinComentarios = (t) =>
  t.split("\n").filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

function omisionesReales() {
  const porArchivo = {};
  for (const f of fs.readdirSync(path.join(RAIZ, "tests")).filter(x => x.endsWith(".test.js"))) {
    if (f === ESTE_ARCHIVO) continue;
    const t = sinComentarios(fs.readFileSync(path.join(RAIZ, "tests", f), "utf8"));
    const re = /skip:\s*"(defecto[^"]*)"/g;
    let m;
    while ((m = re.exec(t))) {
      porArchivo[f] = porArchivo[f] || {};
      porArchivo[f][m[1]] = (porArchivo[f][m[1]] || 0) + 1;
    }
  }
  return porArchivo;
}

test("la lista de omisiones vigentes coincide con el código", () => {
  const reales = omisionesReales();
  const esperadas = {};
  for (const [f, lista] of Object.entries(OMISIONES_VIGENTES)) {
    esperadas[f] = {};
    for (const [motivo, n] of lista) esperadas[f][motivo] = n;
  }

  const sobran = [], faltan = [];
  for (const [f, motivos] of Object.entries(reales)) {
    for (const [motivo, n] of Object.entries(motivos)) {
      const esp = esperadas[f]?.[motivo] ?? 0;
      if (n > esp) sobran.push(`${f}  ${motivo}  (${n} en el código, ${esp} en la lista)`);
    }
  }
  for (const [f, motivos] of Object.entries(esperadas)) {
    for (const [motivo, n] of Object.entries(motivos)) {
      const real = reales[f]?.[motivo] ?? 0;
      if (real < n) faltan.push(`${f}  ${motivo}  (${real} en el código, ${n} en la lista)`);
    }
  }

  assert.deepEqual(sobran, [],
    "Hay omisiones en el código que no están en la lista de este archivo. Una " +
    "prueba omitida sin registrar es una protección que se apaga sin que nadie " +
    "lo note.\n\nSi acaba de agregar una omisión porque encontró un defecto " +
    "nuevo, agréguela a OMISIONES_VIGENTES con su motivo en una frase.\n\n  " +
    sobran.join("\n  "));

  assert.deepEqual(faltan, [],
    "La lista dice que estas omisiones existen y en el código ya no están. Si " +
    "las levantó porque el defecto se cerró —bien hecho— quítelas de la lista " +
    "de este archivo.\n\n  " + faltan.join("\n  "));
});

test("ninguna omisión se queda sin decir qué defecto espera", () => {
  // El marcador tiene que nombrar el defecto. `{ skip: true }` a secas o
  // `{ skip: "pendiente" }` es una prueba apagada sin forma de saber cuándo
  // volver a encenderla.
  const culpables = [];
  for (const f of fs.readdirSync(path.join(RAIZ, "tests")).filter(x => x.endsWith(".test.js"))) {
    if (f === ESTE_ARCHIVO) continue;
    fs.readFileSync(path.join(RAIZ, "tests", f), "utf8").split("\n").forEach((l, i) => {
      if (/^\s*(\/\/|\*)/.test(l)) return;
      if (!/\bskip\s*:/.test(l)) return;
      if (/skip:\s*"defecto/.test(l)) return;
      // ─── GOS-345 · UN `skip:true` DENTRO DE UNA CADENA NO ES UNA OMISIÓN ───
      //
      // `puerta-veredicto-node-test.test.js` escribe archivos de prueba de
      // mentira para comprobar que el veredicto de la puerta rechaza una
      // corrida sin casos aprobados, y uno de ellos es el TEXTO
      // `"test('a',{skip:true},()=>{});"`. Eso es un maniquí que se escribe a
      // disco, no una prueba de esta suite apagada.
      //
      // ESTE CAMBIO LA HACE MÁS PRECISA, NO MÁS LAXA, y la diferencia importa
      // porque ensanchar una detectora para que una prueba pase es lo que la
      // convierte en un sello de goma. Lo que se corrige es QUÉ mira: estaba
      // midiendo TEXTO y tiene que medir CÓDIGO.
      //
      // No se resuelve quitando las cadenas de la línea, que fue mi primera
      // idea: la forma BUENA es `skip: "motivo largo"`, con el motivo DENTRO de
      // una cadena, así que borrarlas dejaría de marcar un motivo demasiado
      // corto —que sí es un defecto—. Lo que se comprueba es si el `skip:`
      // MISMO cae dentro de una cadena: comillas sin cerrar antes de él.
      const antes = l.slice(0, l.search(/\bskip\s*:/));
      const impar = (q) => (antes.split(q).length - 1) % 2 === 1;
      if (impar('"') || impar("'") || impar("`")) return;
      // Otros motivos valen, siempre que sean una frase y no `true`.
      const m = l.match(/skip:\s*(true|"([^"]*)")/);
      if (!m) return;
      if (m[1] === "true" || (m[2] || "").length < 15) {
        culpables.push(`tests/${f}:${i + 1}  ${l.trim().slice(0, 80)}`);
      }
    });
  }
  assert.deepEqual(culpables, [],
    "Una omisión sin motivo es una prueba apagada sin forma de saber cuándo " +
    "volver a encenderla. Escriba qué defecto espera o por qué no corre.\n\n  " +
    culpables.join("\n  "));
});

test("las cuatro omisiones que se levantaron siguen levantadas", () => {
  // Las cuatro que ya pasaban. Si alguien les vuelve a poner el marcador, la
  // protección se apaga otra vez y esta prueba lo dice.
  const esperado = [
    ["func-coherencia.test.js",
     "una nota crédito no puede corregir por más de lo facturado"],
    ["func-roles-matriz.test.js",
     "la función del CARGO no se resuelve por HTTP"],
    ["func2-captura-cruzada.test.js",
     "el neto no debería poder superar al bruto"],
    ["func2-despues-de-aprobar.test.js",
     "aportar evidencia debería dejar línea en la bitácora"],
  ];

  for (const [archivo, nombre] of esperado) {
    const t = fs.readFileSync(path.join(RAIZ, "tests", archivo), "utf8");
    const i = t.indexOf(nombre);
    assert.ok(i > 0, `no se encontró la prueba «${nombre}» en ${archivo}`);
    // Los 200 caracteres siguientes al nombre no pueden traer el marcador.
    const trozo = t.slice(i, i + 200);
    assert.ok(!/skip\s*:/.test(trozo),
      `«${nombre}» volvió a quedar omitida en ${archivo}. Ya pasaba: apagarla ` +
      `es dejar el defecto sin vigilancia.`);
  }
});
