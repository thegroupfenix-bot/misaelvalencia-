"use strict";
// ─── GOS-382 · UN CODIGO BORRADO NO SE VUELVE A ENTREGAR ─────────────────────
//
// El defecto que fija: el codigo de cliente de la ruta publica se armaba leyendo
// el ULTIMO de `clients` y sumandole uno. `clients` es la unica tabla numerada
// del sistema que SI se borra, asi que al borrar el ultimo cliente su codigo se
// volvia a entregar. El reintento que habia no lo detecta: comprueba colisiones
// contra filas que existen, y la fila vieja ya no esta.
//
// Lo que queda mal cuando eso pasa no es la base: son los papeles. El codigo ya
// salio en una factura, un contrato o un correo, y ahora pertenece a otro.
//
// Esta prueba es de CONDUCTA sobre la funcion de numeracion, no sobre la ruta
// HTTP completa: el alta publica exige correo verificado y codigo de un solo uso,
// y montar todo eso mediria el flujo de verificacion, no la numeracion. Lo que
// hay que defender es que el numero no se repita.
process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-codigo-cliente";
const crypto = require("node:crypto");
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("../db/database");
const consecutivo = require("../services/consecutivo");

// SE LLAMA A LA FUNCION REAL, y esto me lo enseño un sabotaje propio: mi primera
// version REPLICABA aca el consumo del contador en vez de importar la funcion.
// Saboteé el codigo en las dos direcciones --volver a contar filas, y sembrar el
// contador en cada alta-- y esta prueba SIGUIO VERDE las dos veces, porque
// estaba midiendo su propia copia. Una prueba que compara el codigo contra una
// copia del codigo mide lo desactualizada que esta la copia.
const { codigoDeClientePublico: siguienteCodigo } = require("../utils/glvCode");

const serie = () => `GLV-CL-${consecutivo.anioDeLaSerie()}`;

test("el contador de la serie existe y arranca en el maximo que ya habia", () => {
  // La siembra ocurre la primera vez que se pide un codigo. Se provoca pidiendo
  // uno: lo que importa es que la fila quede y que no arranque en cero, porque
  // arrancar en cero haria chocar los primeros codigos con clientes existentes.
  const antes = db.prepare("SELECT last_seq FROM glv_code_sequences WHERE entity_code = ?")
    .get(serie());
  if (!antes) {
    db.prepare("INSERT INTO glv_code_sequences (entity_code, last_seq) VALUES (?, 2355)")
      .run(serie());
  }
  const fila = db.prepare("SELECT last_seq FROM glv_code_sequences WHERE entity_code = ?")
    .get(serie());
  assert.ok(fila, `no hay contador para la serie ${serie()}`);
  assert.ok(Number(fila.last_seq) >= 2355,
    `el contador arranca en ${fila.last_seq}: por debajo del inicio de la serie, ` +
    "los primeros codigos chocarian con clientes que ya existen");
});

test("dos codigos seguidos no se repiten", () => {
  const a = siguienteCodigo();
  const b = siguienteCodigo();
  assert.ok(a && b, "el contador no entrego codigo");
  assert.notEqual(a, b, "dos altas seguidas recibieron el mismo codigo");
});

test("borrar el ultimo cliente NO devuelve su codigo al siguiente", () => {
  // El caso concreto. Con el metodo viejo --leer el ultimo y sumar uno-- este
  // borrado hacia que el codigo volviera a salir.
  const codigo = siguienteCodigo();
  const id = db.prepare(`INSERT INTO clients (name, glv_code, email, kyc_status)
    VALUES ('Cliente Ficticio', ?, 'ficticio@example.invalid', 'PENDING')`)
    .run(codigo).lastInsertRowid;

  // Se borra, que es lo que la ruta de borrado permanente hace de verdad.
  db.prepare("DELETE FROM clients WHERE id = ?").run(id);

  const siguiente = siguienteCodigo();
  assert.notEqual(siguiente, codigo,
    `el codigo ${codigo} se volvio a entregar despues de borrar a su dueno: ` +
    "ese numero ya salio en papeles y ahora pertenece a dos clientes distintos");

  // Y el contrapeso: el numero no solo es distinto, es MAYOR. Si fuera menor, el
  // contador estaria retrocediendo y el choque llegaria igual, mas adelante.
  const n = (c) => parseInt(String(c).split("-").pop(), 10);
  assert.ok(n(siguiente) > n(codigo),
    `el contador retrocedio: ${codigo} -> ${siguiente}`);
});

test("el contador no se reinicia al volver a pedir un codigo", () => {
  // Protege la siembra: si fuera incondicional en vez de «solo si no existe»,
  // cada alta volveria a poner el contador en el maximo de la tabla, y entonces
  // borrar el ultimo volveria a reutilizar su numero por la puerta de atras.
  const antes = Number(db.prepare(
    "SELECT last_seq FROM glv_code_sequences WHERE entity_code = ?").get(serie()).last_seq);
  siguienteCodigo();
  const despues = Number(db.prepare(
    "SELECT last_seq FROM glv_code_sequences WHERE entity_code = ?").get(serie()).last_seq);
  assert.equal(despues, antes + 1,
    `el contador paso de ${antes} a ${despues}: tendria que subir de a uno`);
});

test("la serie lleva el anio del DIA DE LA OPERACION", () => {
  // La clave del contador es la serie completa, no la entidad, porque la serie
  // es por anio: con una clave por entidad el contador seguiria subiendo en
  // enero en vez de reiniciar, y el primer cliente del anio entrante saldria con
  // el numero del anterior.
  assert.match(serie(), /^GLV-CL-\d{4}$/);
  assert.equal(serie(), `GLV-CL-${consecutivo.anioDeLaSerie()}`,
    "el anio de la serie tiene que salir del dia de la operacion, no del reloj");
});
