"use strict";
// GOS-87 · Las tres empresas del grupo.
//
// LO QUE EL DUEÑO DIJO, LITERAL
//
// > «Colombia: GLV Services SAS. Miami: GLV Global Food Services LLC.
// >  Brasil: GLV Global Food Services Brasil Ltda.»
//
// Antes había UNA, y su razón social estaba mal: «GLV Services Export SAS».
// Él la escribió dos veces como «GLV Services SAS», y una razón social va
// impresa en la factura.
//
// POR QUÉ ESTE ARCHIVO EXISTE Y NO ES SOLO UNA SIEMBRA
//
// Crear las tres destapó que ocho sitios del sistema decían «la organización
// propia» en singular. Siete eran deterministas por llevar `ORDER BY`; uno no,
// y ese concedía los módulos. Con tres empresas habría dejado a Miami y Brasil
// SIN UN SOLO MÓDULO, y el síntoma habría sido «el sistema no funciona para
// Brasil»: los usuarios existen, el permiso existe, y el módulo está apagado
// para su empresa.

process.env.DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const tenant = require("../services/tenantScope");

const porCodigo = (c) => db.prepare(
  "SELECT * FROM organizations WHERE code = ?").get(c);

test("las tres empresas del grupo existen, con su país y su moneda", () => {
  const esperadas = [
    ["GLV",   "GLV Services SAS",                     "CO", "COP"],
    ["GLVUS", "GLV Global Food Services LLC",         "US", "USD"],
    ["GLVBR", "GLV Global Food Services Brasil Ltda", "BR", "BRL"],
  ];
  for (const [code, legal, pais, moneda] of esperadas) {
    const o = porCodigo(code);
    assert.ok(o, `falta la empresa ${code}`);
    assert.equal(o.legal_name, legal);
    assert.equal(o.country, pais);
    assert.equal(o.base_currency, moneda);
    assert.equal(o.kind, "PROPIA", "las tres son del grupo");
  }
});

test("la razón social de Colombia quedó corregida", () => {
  // Decía «GLV Services Export SAS». Va impresa en la factura, así que no era
  // un detalle: era el nombre con el que GLV responde ante la DIAN.
  assert.equal(porCodigo("GLV").legal_name, "GLV Services SAS");
  assert.notEqual(porCodigo("GLV").legal_name, "GLV Services Export SAS");
});

test("CADA empresa del grupo recibe sus módulos, no solo la primera", () => {
  // EL DEFECTO QUE ESTO IMPIDE, Y QUE MEDÍ ANTES DE CREAR LAS EMPRESAS
  //
  // La siembra decía `WHERE kind = 'PROPIA'` con un `.get()` y sin `ORDER BY`.
  // Con una empresa daba igual. Con tres habría concedido los módulos a la que
  // la base devolviera primero y las otras dos se quedaban sin ninguno.
  const total = db.prepare("SELECT COUNT(*) n FROM modules").get().n;
  assert.ok(total > 0, "sin módulos registrados esta prueba no mide nada");

  // Se lee la tabla directo y no un ayudante exportado: mi primera versión
  // exportó `organizacionesPropias()` para esto, y el detector de «probado e
  // inalcanzable» la encontró con cuatro usos en pruebas y cero en el sistema.
  // Exportar algo «por si acaso» es cómo se crea código que nadie llama.
  for (const o of db.prepare(
    "SELECT id, code FROM organizations WHERE kind = 'PROPIA' ORDER BY id").all()) {
    const suyos = db.prepare(
      "SELECT COUNT(*) n FROM organization_modules WHERE organization_id = ?")
      .get(o.id).n;
    assert.equal(suyos, total,
      `la empresa ${o.code} tiene ${suyos} de ${total} módulos: sus usuarios ` +
      `no podrían usar el sistema y el permiso no diría por qué`);
  }
});

test("la FUNDADORA es Colombia, y es a quien pertenece lo que no tiene autor", () => {
  // No es «la empresa por omisión para operar»: es «a quién pertenece lo que no
  // sabemos de quién es». Y la respuesta correcta es la fundadora, porque toda
  // fila que existe se creó operando como GLV Services SAS —lo confirmó el
  // dueño al decir que las facturas existentes son de Colombia y no de Miami—.
  assert.equal(tenant.organizacionFundadora(), porCodigo("GLV").id);
});

test("las tres quedan en orden estable, y la fundadora es la primera", () => {
  const propias = db.prepare(
    "SELECT code FROM organizations WHERE kind = 'PROPIA' ORDER BY id").all();
  assert.deepEqual(propias.map(o => o.code), ["GLV", "GLVUS", "GLVBR"]);
});

test("ningún sitio del sistema vuelve a escribir la consulta a mano", () => {
  // Siete copias de la misma regla es el defecto que este repositorio ya pagó
  // cinco veces. Las únicas dos que quedan están nombradas y tienen motivo:
  //
  //   db/schema/tenancyFase5.js  corre DENTRO de la inicialización de
  //                              `db/database`, así que requerir `tenantScope`
  //                              —que requiere `db/database`— sería un ciclo.
  //   db/database.js             la siembra de módulos, que recorre TODAS y
  //                              por eso no usa la de una sola.
  const fs = require("node:fs");
  const path = require("node:path");
  const raiz = path.join(__dirname, "..");
  // Los permitidos son TODOS módulos de esquema o el propio ayudante, y cada
  // uno tiene su motivo escrito en el archivo:
  //
  //   db/schema/tenancyFase5.js   corre DENTRO de la inicialización de
  //   db/schema/cashDocuments.js  `db/database`, así que requerir
  //                               `tenantScope` —que requiere `db/database`—
  //                               sería un ciclo.
  //   db/database.js              la siembra de módulos, que recorre TODAS las
  //                               empresas y por eso no usa la de una sola.
  //   services/tenantScope.js     es donde vive el cuerpo.
  //   db/schema/procurementInventory.js  igual: es un módulo de esquema, corre
  //                               dentro de la inicialización de `db/database`
  //                               y siembra la empresa de las filas de
  //                               inventario que ya existían.
  //   db/schema/operationTerms.js  GOS-378 · el mismo caso, y esta detectora me
  //                               lo cobró: en GOS-377 copié el patrón de
  //                               `procurementInventory.js` para sembrar la
  //                               empresa de los precios que ya existían, la
  //                               consulta escrita a mano incluida, PERO NO SU
  //                               EXENCIÓN. Comprobado antes de agregarlo, no
  //                               supuesto: `services/tenantScope.js:28` requiere
  //                               `db/database`, y `db/database.js:4231` carga
  //                               este archivo, así que requerir el ayudante
  //                               desde acá es un ciclo de verdad.
  const permitidos = new Set(["db/schema/tenancyFase5.js", "db/database.js",
                              "db/schema/cashDocuments.js",
                              "db/schema/procurementInventory.js",
                              "db/schema/operationTerms.js",
                              "services/tenantScope.js"]);
  const copias = [];

  const recorrer = (dir) => {
    for (const f of fs.readdirSync(path.join(raiz, dir), { withFileTypes: true })) {
      const rel = `${dir}/${f.name}`;
      if (f.isDirectory()) { recorrer(rel); continue; }
      if (!f.name.endsWith(".js")) continue;
      // Las líneas de comentario se BLANQUEAN, no se quitan: quitarlas
      // desalinearía los números de línea, y además `routes/_helpers.js`
      // MENCIONA la consulta en una nota explicativa sin ejecutarla. Un
      // detector que acusa a un comentario se desactiva en una semana, y es la
      // técnica que el resto de las detectoras de este repositorio ya usa.
      const src = fs.readFileSync(path.join(raiz, rel), "utf8")
        .split("\n").map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l)).join("\n");
      if (/kind\s*=\s*'PROPIA'/.test(src) && !permitidos.has(rel)) copias.push(rel);
    }
  };
  for (const d of ["services", "routes", "db"]) recorrer(d);

  assert.deepEqual(copias, [],
    "Estos archivos escriben a mano la consulta de «la empresa propia». Use " +
    "`tenant.organizacionFundadora()` —para el destinatario de lo que no tiene " +
    "autor— o `tenant.organizacionesPropias()` —para recorrer el grupo—.\n\n" +
    "Con tres empresas propias, una copia sin `ORDER BY` elige una distinta: " +
    `eso ya dejó a dos sin módulos.\n\nCopias: ${copias.join(", ")}`);
});

test("cada empresa factura distinto, y eso NO está construido", () => {
  // Queda fijado para que nadie lea «la empresa existe» como «la empresa puede
  // facturar». `services/einvoicing.js` solo sabe el régimen colombiano:
  // resolución, CUFE y estados de validación de la DIAN.
  //
  //   Miami   no pasa por la DIAN: otro régimen entero, no una variante.
  //   Brasil  NF-e modelo 55 con CFOP, y el dueño confirmó que todavía no se
  //           emite por ningún sistema.
  const monedas = db.prepare(
    "SELECT base_currency FROM organizations WHERE kind = 'PROPIA' ORDER BY id")
    .all().map(o => o.base_currency);
  assert.deepEqual(monedas, ["COP", "USD", "BRL"],
    "si las monedas cambian, revise que el régimen de facturación de cada " +
    "empresa siga siendo el que su país exige");
});
