"use strict";
process.env.DB_PATH = ":memory:";

// GOS-525 · El cliente ve su expediente, y SOLO el suyo.
//
// LO QUE EL DUEÑO PIDIÓ, de su mensaje:
//
//   «NO verá otros clientes, otras operaciones de otros clientes, información
//    de la empresa. Solo lo que le compete.»
//
// POR QUÉ ESTA PRUEBA ES LA MÁS IMPORTANTE DEL PORTAL
//
// Un portal de clientes que filtra mal no falla: MUESTRA. Nadie ve un error, el
// cliente ve la operación de otro, y el daño está hecho antes de que nadie se
// entere. No hay pantalla roja que avise.
//
// Y este repositorio ya encontró dos fugas reales donde la columna de empresa
// estaba llena y NINGUNA lectura la filtraba. La diferencia entre acotar y
// creer que se acota no se ve leyendo el código: se ve probándolo con dos
// clientes de verdad, que es lo que hace esta prueba.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. cada cliente ve SUS operaciones y ninguna más;
//   2. pedir la operación de otro por su número devuelve NADA —no un error que
//      confirme que existe: ni siquiera eso, porque la existencia ya es
//      información—;
//   3. el expediente de la operación ajena tampoco sale por la puerta de atrás;
//   4. NO salen los campos internos: a quién le compra GLV, la empresa, quién
//      la creó;
//   5. un documento marcado como NO visible para el cliente no aparece;
//   6. una foto INTERNA no aparece —nace interna, y solo sale si alguien
//      decidió mostrarla—;
//   7. y los recibos de descargue salen por los despachos de SU operación, que
//      es el camino largo donde es más fácil perder el acotamiento.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const portal = require("../services/portalDelCliente");

// Dos clientes de verdad, cada uno con su operación. Es la única forma de
// probar que no se cruzan.
const ORG = db.prepare("SELECT id FROM organizations LIMIT 1").get().id;
const USER = db.prepare("SELECT id FROM users WHERE active=1 LIMIT 1").get().id;

function crearCliente(nombre) {
  return db.prepare(`INSERT INTO clients (type, name, country, active, created_by)
    VALUES ('buyer', ?, 'CO', 1, ?)`).run(nombre, USER).lastInsertRowid;
}

function crearOperacion(clientId, codigo) {
  return db.prepare(`INSERT INTO operations_spine
    (operation_code, organization_id, operation_kind, client_name, client_id,
     supplier_name, product, quantity, uom, stage, status, created_by)
    VALUES (?, ?, 'IMPORTACION', ?, ?, 'Proveedor Secreto SA', 'Urea', 30000,
            'TM', 'CLIENTE_KYC', 'ABIERTA', ?)`)
    .run(codigo, ORG, "Cliente " + clientId, clientId, USER).lastInsertRowid;
}

const CLIENTE_A = crearCliente("Cliente A");
const CLIENTE_B = crearCliente("Cliente B");
const OP_A = crearOperacion(CLIENTE_A, "OP-A-001");
const OP_B = crearOperacion(CLIENTE_B, "OP-B-001");

test("cada cliente ve SUS operaciones y ninguna más", () => {
  const a = portal.misOperaciones(CLIENTE_A);
  const b = portal.misOperaciones(CLIENTE_B);

  assert.deepEqual(a.map(o => o.operation_code), ["OP-A-001"]);
  assert.deepEqual(b.map(o => o.operation_code), ["OP-B-001"]);
});

test("pedir la operación de otro por su número no devuelve nada", () => {
  // Ni siquiera un error que confirme que existe: la EXISTENCIA de la
  // operación de otro cliente ya es información que no le corresponde.
  assert.equal(portal.operacionDelCliente(CLIENTE_A, OP_B), null,
    "el cliente A alcanzó la operación del cliente B");
  assert.equal(portal.operacionDelCliente(CLIENTE_B, OP_A), null,
    "el cliente B alcanzó la operación del cliente A");
});

test("el expediente ajeno tampoco sale por la puerta de atrás", () => {
  assert.equal(portal.expediente(CLIENTE_A, OP_B), null);
  assert.equal(portal.expediente(CLIENTE_B, OP_A), null);
  // Y el propio sí sale, para que la prueba no pase por estar todo roto.
  assert.ok(portal.expediente(CLIENTE_A, OP_A), "el cliente no ve ni lo suyo");
});

test("no salen los campos internos de la casa", () => {
  const e = portal.expediente(CLIENTE_A, OP_A);
  const campos = Object.keys(e.operacion);

  for (const prohibido of ["supplier_name", "organization_id", "owner_id",
                           "created_by", "legal_entity"]) {
    assert.ok(!campos.includes(prohibido),
      `el cliente ve «${prohibido}», que es información de la empresa: a quién ` +
      `le compra GLV y cómo está organizada por dentro no le competen`);
  }
  // Y el dato que sí le compete sigue saliendo.
  assert.equal(e.operacion.operation_code, "OP-A-001");
  assert.equal(e.operacion.product, "Urea");
});

// ─── EL EXPEDIENTE: DE DÓNDE CUELGAN DE VERDAD LOS DOCUMENTOS ───────────────
//
// `operation_documents.operation_id` NO es la operación: es el expediente
// (`client_operations`). Escribí el servicio creyendo lo contrario y la llave
// foránea me corrigió. Por eso estas filas existen: sin ellas la prueba pasaría
// contra un camino que no es el que corre en producción.
function crearExpediente(clientId, operationId, cargo = "CARGA_SUELTA", tipo = "IMPORTACION") {
  return db.prepare(`INSERT INTO client_operations
    (operation_code, client_id, operation_id, client_name, cargo_type,
     operation_type, declared_kg, received_kg, delivered_kg, created_by, organization_id)
    VALUES (?, ?, ?, ?, ?, ?, 30000000, 29985000, 29985000, ?, ?)`)
    .run("OPC-" + operationId + "-" + clientId, clientId, operationId,
         "Cliente " + clientId, cargo, tipo, USER, ORG).lastInsertRowid;
}

const EXP_A = crearExpediente(CLIENTE_A, OP_A);

test("un documento NO visible para el cliente no aparece", () => {
  db.prepare(`INSERT INTO operation_documents
    (operation_id, doc_type, title, visible_to_client, uploaded_by)
    VALUES (?, 'BL', 'Conocimiento de embarque', 1, ?)`).run(EXP_A, USER);
  db.prepare(`INSERT INTO operation_documents
    (operation_id, doc_type, title, visible_to_client, uploaded_by)
    VALUES (?, 'INTERNO', 'Margen de la operación', 0, ?)`).run(EXP_A, USER);

  const titulos = portal.expediente(CLIENTE_A, OP_A).documentos.map(d => d.title);
  assert.ok(titulos.includes("Conocimiento de embarque"), "no muestra el BL");
  assert.ok(!titulos.includes("Margen de la operación"),
    "muestra un documento marcado como NO visible para el cliente");
});

test("un expediente de OTRO cliente sobre la MISMA operación no filtra nada", () => {
  // La trampa que de verdad importa: dos condiciones, no una.
  //
  // Si el servicio buscara los documentos solo por `e.operation_id = ?`, le
  // bastaría a alguien crear un expediente apuntando a esta operación —a nombre
  // de otro cliente— para que sus documentos salieran en el portal del primero.
  // No hace falta mala fe: basta un expediente duplicado por error.
  const ajeno = crearExpediente(CLIENTE_B, OP_A);
  db.prepare(`INSERT INTO operation_documents
    (operation_id, doc_type, title, visible_to_client, uploaded_by)
    VALUES (?, 'BL', 'BL del cliente B', 1, ?)`).run(ajeno, USER);

  const titulos = portal.expediente(CLIENTE_A, OP_A).documentos.map(d => d.title);
  assert.ok(!titulos.includes("BL del cliente B"),
    "el cliente A ve un documento de un expediente del cliente B sobre su misma operación");
  // Y el suyo sigue saliendo: la prueba no pasa por estar todo vacío.
  assert.ok(titulos.includes("Conocimiento de embarque"));
});

test("una foto interna no aparece; una marcada visible, sí", () => {
  // `visibility` nace INTERNAL: una foto solo sale cuando alguien DECIDIÓ
  // mostrarla. Es el criterio contrario al de los documentos, y los dos se
  // respetan tal como la tabla los declara.
  //
  // `operation_id` va en NULO a propósito: esa columna apunta a `logistics_ops`
  // —otra operación, no la del espinazo— y escribirle el id del espinazo sería
  // escribir un enlace falso en la prueba para que cuadre.
  db.prepare(`INSERT INTO visual_evidence
    (evidence_number, client_id, source, visibility, status,
     description, submitted_by, organization_id)
    VALUES ('EV-1', ?, 'CAMERA', 'INTERNAL', 'APPROVED', 'Foto interna', ?, ?)`)
    .run(CLIENTE_A, USER, ORG);
  db.prepare(`INSERT INTO visual_evidence
    (evidence_number, client_id, source, visibility, status,
     description, submitted_by, organization_id)
    VALUES ('EV-2', ?, 'CAMERA', 'CLIENT_VISIBLE', 'APPROVED', 'Descargue', ?, ?)`)
    .run(CLIENTE_A, USER, ORG);
  // Y una del cliente B, marcada visible PARA ÉL: no puede aparecerle al A.
  db.prepare(`INSERT INTO visual_evidence
    (evidence_number, client_id, source, visibility, status,
     description, submitted_by, organization_id)
    VALUES ('EV-3', ?, 'CAMERA', 'CLIENT_VISIBLE', 'APPROVED', 'Carga del B', ?, ?)`)
    .run(CLIENTE_B, USER, ORG);

  const bloque = portal.expediente(CLIENTE_A, OP_A).evidencia;
  const vistas = bloque.items.map(v => v.description);
  assert.ok(vistas.includes("Descargue"), "no muestra la foto marcada visible");
  assert.ok(!vistas.includes("Foto interna"), "muestra una foto interna");
  assert.ok(!vistas.includes("Carga del B"), "le muestra al cliente A una foto del cliente B");
  // El alcance va declarado: estas fotos son del CLIENTE, no de esta operación,
  // porque la tabla no tiene cómo atarlas a la operación del espinazo. La
  // pantalla tiene que poder decirlo y por eso el dato viaja con el bloque.
  assert.equal(bloque.alcance, "CLIENTE");
});

test("los reportes son los de ESTA operación, no una lista fija", () => {
  // «Cada operación es diferente, por eso los requisitos solo aplican a cada
  // operación». Un expediente de animales vivos no muestra conciliación de
  // pesos; uno de carga suelta no muestra mortalidad.
  const cAnimales = crearCliente("Ganadero");
  const opAnimales = crearOperacion(cAnimales, "OP-GAN-001");
  crearExpediente(cAnimales, opAnimales, "ANIMALES_VIVOS", "EXPORTACION");

  const codigos = portal.expediente(cAnimales, opAnimales).reportes.map(r => r.code);
  assert.ok(codigos.includes("MORTALIDAD_VIAJE"),
    "a un embarque de animales vivos no le muestra la mortalidad del viaje");
  assert.ok(!codigos.includes("CONCILIACION_PESOS"),
    "a un embarque de animales vivos le muestra conciliación de pesos, que no aplica");

  const deUrea = portal.expediente(CLIENTE_A, OP_A).reportes.map(r => r.code);
  assert.ok(!deUrea.includes("MORTALIDAD_VIAJE"),
    "a un embarque de urea le muestra una casilla de mortalidad");
});

test("sin expediente se dice que no hay, en vez de inventar los reportes", () => {
  // Una operación sin expediente no tiene tipo de carga, y de ahí no se puede
  // deducir qué reportes aplican. Devolver los de carga suelta «por omisión»
  // sería mostrarle al cliente casillas que nadie decidió.
  const cSolo = crearCliente("Sin expediente");
  const opSola = crearOperacion(cSolo, "OP-SIN-001");

  const e = portal.expediente(cSolo, opSola);
  assert.deepEqual(e.reportes, []);
  assert.equal(e.reportes_motivo, "SIN_EXPEDIENTE");
  assert.equal(e.pesos, null, "inventa pesos para una operación sin expediente");
});

test("los recibos salen por los despachos de SU operación", () => {
  // El camino más largo del expediente —operación → despacho → acta— y por eso
  // el más fácil de perder el acotamiento: las actas no tienen `operation_id`.
  const dA = db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, operation_id, carrier_name, origin, destination, planned_kg,
     organization_id) VALUES ('DSP-A', ?, 'T', 'A', 'B', 1000, ?)`)
    .run(OP_A, ORG).lastInsertRowid;
  const dB = db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, operation_id, carrier_name, origin, destination, planned_kg,
     organization_id) VALUES ('DSP-B', ?, 'T', 'A', 'B', 2000, ?)`)
    .run(OP_B, ORG).lastInsertRowid;

  db.prepare(`INSERT INTO ct_receptions (reception_code, dispatch_id, received_at,
    place, received_kg, organization_id)
    VALUES ('REC-A', ?, '2026-12-01 10:00:00', 'PUERTO', 1000, ?)`).run(dA, ORG);
  db.prepare(`INSERT INTO ct_receptions (reception_code, dispatch_id, received_at,
    place, received_kg, organization_id)
    VALUES ('REC-B', ?, '2026-12-01 11:00:00', 'PUERTO', 2000, ?)`).run(dB, ORG);

  const e = portal.expediente(CLIENTE_A, OP_A);
  assert.deepEqual(e.despachos.map(d => d.dispatch_code), ["DSP-A"]);
  assert.deepEqual(e.recibos.map(r => r.reception_code), ["REC-A"],
    "el cliente A ve un acta de un despacho que no es de su operación");
});
