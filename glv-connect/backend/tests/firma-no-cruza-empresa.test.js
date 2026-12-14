"use strict";
// GOS-157 · Una firma no cruza la frontera entre empresas del grupo.
//
// CÓMO LLEGUÉ ACÁ
//
// Arreglando otra fuga encontré que la detectora estricta de fugas no ve una
// consulta cuyo NOMBRE DE TABLA es una variable: `tablasDe(sql)` extrae el
// nombre con `(?:FROM|JOIN|UPDATE|INTO)\s+([a-zA-Z_]...)`, y ante
// `FROM ${tabla}` no extrae nada, así que la consulta se salta entera.
//
// Veintisiete consultas del sistema tienen esa forma. Quince no mencionan el
// alcance de ninguna manera. `services/firmas.js` tiene dos de ellas, y un
// `grep` de «organization» sobre ese archivo da CERO: el servicio de firma
// electrónica no sabía que el grupo tiene tres empresas.
//
// EL DEFECTO, MEDIDO
//
//   entidadExiste  → SELECT 1  FROM ${tabla} WHERE id = ?
//   documentoDe    → SELECT *  FROM ${tabla} WHERE id = ?
//
// `firmar` llama a la primera antes de cualquier otra guarda, y el id llega del
// CUERPO de la petición en `POST /sst/sign`. Con eso, alguien de una empresa
// firma el documento de otra con solo acertar un número.
//
// POR QUÉ PESA MÁS QUE OTRAS FUGAS DE ESTE SISTEMA
//
// En un permiso de trabajo en alturas la firma es lo único que separa a una
// persona de subirse a un andamio. La tabla cita la Ley 527 y el Decreto 2364
// —identidad, vínculo con el documento, detección de alteración—, y el vínculo
// con el documento incluye que el documento sea de la empresa de quien firma.
// Un permiso de la empresa A autorizado por un supervisor de la empresa B no
// es una firma inválida en el papel: es una firma que ante la autoridad
// aparenta ser válida.
//
// Y `documentoDe` devuelve `SELECT *`, así que el resumen de integridad se
// calculaba sobre la fila completa de la otra empresa.
//
// POR QUÉ UNA PRUEBA DE CONDUCTA Y NO SOLO LA DETECTORA
//
// La detectora mide la FORMA del código. Esta mide que el sistema se niegue.
// En este repositorio ya hubo dos pruebas que pasaban afirmando lo contrario
// de la realidad porque medían el texto del archivo.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-firma-frontera";

const db = require("../db/database");
const fm = require("../services/firmas");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'FIRB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('FIRB', 'Operadora del Pacifico', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let n = 0;
function usuario(org, { operador = 0 } = {}) {
  const u = `fnc_${++n}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,position,platform_operator)
    VALUES (?,'x','DIRECTOR',?,?,1,?,'DIRECTOR',?)`)
    .run(u, `Persona ${n}`, `${u}@t.glv`, org, operador).lastInsertRowid;
  return { id, role: "DIRECTOR", name: `Persona ${n}`,
           organization_id: org, platform_operator: operador };
}

let p = 0;
function permisoDe(org) {
  return db.prepare(`INSERT INTO sst_work_permits
      (permit_number, permit_type, task, valid_from, valid_until, status, organization_id)
    VALUES (?, 'ALTURAS', 'Soldadura en andamio', '2026-01-01', '2026-12-31', 'ABIERTO', ?)`)
    .run(`PT-FNC-${++p}`, org).lastInsertRowid;
}

const autenticar = (u) => fm.registrarReauth(u.id, {});

test("el documento de otra empresa no existe para quien no es de esa empresa", () => {
  const permisoB = permisoDe(ORG_B);
  const deA = usuario(ORG_A);

  const r = fm.entidadExiste("sst_work_permit", permisoB, deA);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "DOCUMENTO_NO_EXISTE",
    "la respuesta es la misma que para un id que no existe: un error distinto " +
    "confirmaría que ese id SÍ existe, y eso ya es información de la otra empresa");
});

test("y el suyo sí existe: el arreglo no cerró la puerta buena", () => {
  const permisoA = permisoDe(ORG_A);
  const deA = usuario(ORG_A);
  assert.equal(fm.entidadExiste("sst_work_permit", permisoA, deA).ok, true);
});

test("no se puede firmar el permiso de alturas de otra empresa", () => {
  // La prueba que más vale del archivo: es el caso completo, por el camino
  // real, con la reautenticación puesta para que lo único que falte sea la
  // frontera.
  const permisoB = permisoDe(ORG_B);
  const deA = usuario(ORG_A);
  autenticar(deA);

  const antes = db.prepare("SELECT COUNT(*) c FROM sig_signatures").get().c;

  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permisoB,
    cargo: "DIRECTOR", documentHash: "h" }, deA);

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "DOCUMENTO_NO_EXISTE");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM sig_signatures").get().c, antes,
    "y no quedó una firma registrada sobre el permiso de la otra empresa");
});

test("el resumen del documento de otra empresa no se calcula ni se devuelve", () => {
  // `documentoDe` hacía `SELECT *`: el resumen se calculaba sobre la fila
  // completa de la otra empresa, y quien llama recibe la fila.
  const permisoB = permisoDe(ORG_B);
  const deA = usuario(ORG_A);

  const r = fm.documentoDe("sst_work_permit", permisoB, deA);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "DOCUMENTO_NO_EXISTE");
  assert.equal(r.documento, undefined,
    "ni siquiera parcialmente: la fila de la otra empresa no sale de la consulta");
});

test("el operador de plataforma sigue firmando en las dos empresas", () => {
  // La marca del usuario es la única puerta que cruza a propósito, y tiene que
  // seguir abierta: sin ella, quien administra el grupo no puede arreglar nada.
  const permisoB = permisoDe(ORG_B);
  const operador = usuario(ORG_A, { operador: 1 });
  autenticar(operador);

  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permisoB,
    cargo: "DIRECTOR", documentHash: "h" }, operador);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("sin usuario, la existencia NO se acota, y es a propósito", () => {
  // La convención del sistema, ya fijada en GOS-153: LEER sin actor no se
  // acota, porque el motor se llama a sí mismo y devolver vacío convertiría un
  // defecto de llamada en datos desaparecidos. Lo que falla cerrado es FIRMAR,
  // que exige usuario autenticado desde antes.
  const permisoB = permisoDe(ORG_B);
  assert.equal(fm.entidadExiste("sst_work_permit", permisoB).ok, true,
    "sin actor se responde la verdad del sistema, no un vacío");

  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permisoB,
    cargo: "DIRECTOR", documentHash: "h" }, null);
  assert.equal(r.error, "FIRMANTE_NO_AUTENTICADO",
    "y firmar sin usuario sigue siendo imposible, que es donde importa");
});
