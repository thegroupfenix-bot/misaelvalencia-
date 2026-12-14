"use strict";
// Toda plantilla que EXIGE firma tiene que poder firmarse.
//
// EL DEFECTO QUE ESTO IMPIDE
//
// `doc_templates` tiene catorce plantillas con `requires_signature = 1`: acta de
// recibo, acta de descargue, remesa terrestre, planilla de despacho, tiquete de
// báscula, pase de salida, permiso de trabajo. Ninguna se podía firmar: el tipo
// `doc_issuance` no estaba en la lista blanca del motor de firmas.
//
// POR QUÉ ES DE LOS PEORES DEFECTOS QUE HAY
//
// No falla. La plantilla AFIRMA que el documento necesita firma, el documento se
// emite sin ella, y nada dice que falta. Un acta de recibo sin firma no prueba
// que el cliente recibió conforme, y eso es lo único para lo que existe: el día
// que haya un faltante, el papel que iba a soportar el reclamo no soporta nada.
//
// Y no se ve leyendo ninguno de los dos archivos: la plantilla está bien escrita
// y la lista blanca está bien escrita. El hueco está entre las dos.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-soportes-firmables";

const db = require("../db/database");
const fm = require("../services/firmas");

test("toda plantilla que exige firma tiene un tipo firmable", () => {
  const exigen = db.prepare(
    "SELECT doc_kind, name FROM doc_templates WHERE requires_signature = 1 AND active = 1")
    .all();
  assert.ok(exigen.length >= 10, `se esperaban varias, hay ${exigen.length}`);

  // Las plantillas de CLÍO se emiten como `doc_issuances`, así que el tipo
  // firmable es uno para todas: `doc_issuance`.
  assert.ok(fm.FIRMABLES.doc_issuance,
    `${exigen.length} plantillas exigen firma y el tipo "doc_issuance" no es ` +
    `firmable. Ninguna de estas se puede firmar:\n  ` +
    exigen.map(t => `${t.doc_kind} — ${t.name}`).join("\n  "));

  assert.equal(fm.FIRMABLES.doc_issuance, "doc_issuances");
  assert.equal(fm.MODULO_DE.doc_issuance, "doc-support",
    "sin módulo declarado no se puede comprobar el permiso para leerla");
});

test("cada tipo firmable apunta a una tabla que existe", () => {
  // Ya hay una comprobación de esto al arrancar el módulo, que avisa por
  // consola. Acá FALLA, que es distinto: un aviso en consola durante el arranque
  // lo lee quien está mirando la consola en ese momento.
  //
  // La primera versión de la lista blanca tenía tres tablas inventadas, porque
  // adiviné sus nombres en lugar de mirarlos.
  const faltan = Object.entries(fm.FIRMABLES).filter(([, tabla]) =>
    !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(tabla));
  assert.deepEqual(faltan, [],
    "tipos firmables cuya tabla no existe: " +
    faltan.map(([t, tb]) => `${t} -> ${tb}`).join(", "));
});

test("cada tipo firmable declara a qué módulo pertenece", () => {
  // Sin módulo, la pantalla de firmas no sabe contra qué permiso preguntar para
  // dejar leer el documento, y el servidor no sabe contra qué comprobar.
  const sinModulo = Object.keys(fm.FIRMABLES).filter(t => !fm.MODULO_DE[t]);
  assert.deepEqual(sinModulo, [],
    `tipos firmables sin módulo en MODULO_DE: ${sinModulo.join(", ")}`);
});

test("se puede saber qué soportes emitidos les falta la firma que exigen", () => {
  // La consulta que vuelve útil el arreglo. Poder firmar no sirve si nadie sabe
  // cuáles están sin firmar: el acta de recibo sin firma se descubre el día del
  // reclamo, que es el único día en que ya no se puede conseguir.
  const sinFirma = db.prepare(`
    SELECT i.id, i.issuance_code, i.doc_kind
      FROM doc_issuances i
      JOIN doc_templates t ON t.doc_kind = i.doc_kind
     WHERE t.requires_signature = 1
       AND i.status = 'EMITIDO'
       AND NOT EXISTS (
         SELECT 1 FROM sig_signatures s
          WHERE s.entity_type = 'doc_issuance' AND s.entity_id = i.id
            AND s.revoked_at IS NULL)`).all();

  // En una base vacía son cero. Lo que se comprueba es que la consulta CORRE:
  // las tres tablas existen y se pueden relacionar, que es lo que hacía
  // imposible esta pregunta antes de que `doc_issuance` fuera firmable.
  assert.ok(Array.isArray(sinFirma));
});
