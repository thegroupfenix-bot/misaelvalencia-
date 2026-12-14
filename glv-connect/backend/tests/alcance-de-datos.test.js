"use strict";
// Alcance de datos, y la alerta al coordinador.
//
// LAS TRES PREGUNTAS QUE EL NIVEL 70 DECIDÍA JUNTAS
//
// Se las hice al dueño porque las tres estaban en el mismo número y las tres
// son distintas. Respondió que sí a separarlas:
//
//   «¿Existe "ve todas las facturas" aparte de "trabaja en finanzas"?»
//   «¿Quién ve las operaciones de otros?»
//   «¿Quién puede saltarse la máquina de estados?»
//
// Las dos primeras son ALCANCE DE DATOS y van por `user_data_scopes`. La
// tercera es AUTORIDAD y va por TEMIS: ver una operación ajena y deshacer un
// estado que ya se declaró cerrado no se parecen en nada.
//
// Y la cuarta pregunta:
//
//   «¿Desactivar a un compañero es función que se concede o acto de
//    administración?»
//
// Respondió: reservado a administración, y que al coordinador le llegue la
// alerta. Lo reservado ya estaba —nivel 75— y lo que faltaba del todo era la
// alerta: hasta ahora el jefe de un área se enteraba de que a su gente le
// cortaron el acceso cuando la persona llamaba a decir que no podía entrar.
//
// POR QUÉ NO CABÍAN EN EL EJE DE ACCIONES
//
// Sus seis verbos —VER, CREAR, EDITAR, APROBAR, ANULAR, EXPORTAR— no incluyen
// «ve los registros de los demás». Conflictuarlo con VER habría hecho que
// conceder acceso a la pantalla de finanzas diera de paso las facturas de toda
// la empresa.

const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-alcance";

const db = require("../db/database");
const ds = require("../services/dataScope");
const au = require("../services/authority");
const fecha = require("../utils/fechaLocal");

describe("Alcance de datos", () => {

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
let n = 0;
function usuario(rol, departamento = null) {
  const u = `al_${++n}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,department)
    VALUES (?,'x',?,?,?,1,?,?)`)
    .run(u, rol, `Persona ${n}`, `${u}@t.glv`, ORG, departamento).lastInsertRowid;
  return { id, role: rol, department: departamento };
}
const dia = (d) =>
  new Date(Date.parse(`${fecha.hoy()}T12:00:00Z`) + d * 86400000).toISOString().slice(0, 10);

// ─── Nadie pierde lo que tenía ──────────────────────────────────────────────

test("el umbral heredado es PROPIO DE CADA MÓDULO", () => {
  // Casi me cuesta una regresión. Empecé con una constante global en 70 porque
  // `operations.js` usaba 70, y supuse que `finance.js` también. Usaba 60.
  //
  // Con el 70 global, ACCOUNTING y TREASURY habrían dejado de ver los
  // documentos comerciales de los demás, que es justamente su trabajo, el día
  // que esto se desplegara, y nadie lo habría relacionado con el cambio.
  assert.equal(ds.umbralDe("finance"), 60, "finance usaba 60, no 70");
  assert.equal(ds.umbralDe("operations"), 70);
  assert.equal(ds.umbralDe("modulo-que-no-existe"), 70,
    "un módulo sin umbral cae en el más restrictivo de los dos que existían");
});

test("contabilidad y tesorería conservan la vista de todas las facturas", () => {
  // La prueba de no regresión que nace del error de arriba. Son nivel 60: si
  // esto se pone rojo, el alcance les quitó su trabajo.
  for (const rol of ["ACCOUNTING", "TREASURY"]) {
    assert.equal(ds.alcanceDe(usuario(rol), "finance").scope, "TODAS", rol);
  }
});

test("y siguen sin ver las operaciones de otros, como antes", () => {
  // El otro lado de lo mismo: nivel 60 no alcanzaba el 70 de operaciones y
  // sigue sin alcanzarlo. Unificar los umbrales habría AMPLIADO esto.
  for (const rol of ["ACCOUNTING", "TREASURY"]) {
    assert.equal(ds.alcanceDe(usuario(rol), "operations").scope, "PROPIAS", rol);
  }
});

test("un agente ve lo propio y un director ve todo, en los dos módulos", () => {
  const agente = usuario("AGENTE");
  const dir = usuario("COMMERCIAL_DIRECTOR");
  for (const m of ["finance", "operations"]) {
    assert.equal(ds.alcanceDe(agente, m).scope, "PROPIAS", m);
    assert.equal(ds.alcanceDe(dir, m).scope, "TODAS", m);
  }
});

test("SUPER_ADMIN ve todo sin necesitar concesión", () => {
  const r = ds.alcanceDe(usuario("SUPER_ADMIN"), "finance");
  assert.equal(r.scope, "TODAS");
  assert.equal(r.origen, "SUPER_ADMIN");
});

// ─── La concesión ───────────────────────────────────────────────────────────

test("una concesión amplía el alcance por encima del nivel", () => {
  const u = usuario("AGENTE");
  assert.equal(ds.alcanceDe(u, "finance").scope, "PROPIAS");
  const r = ds.conceder({ userId: u.id, moduleCode: "finance", scope: "TODAS",
                          reason: "Cubre vacaciones del contador" }, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  const d = ds.alcanceDe(u, "finance");
  assert.equal(d.scope, "TODAS");
  assert.equal(d.origen, "CONCEDIDO", "la pantalla tiene que poder explicar de dónde sale");
});

test("el motivo es obligatorio", () => {
  // Es el campo que todo el mundo quiere omitir y el único que sirve en una
  // auditoría. Ampliar el alcance de alguien sin decir por qué es lo que
  // después nadie puede explicar.
  const u = usuario("AGENTE");
  const r = ds.conceder({ userId: u.id, moduleCode: "finance", scope: "TODAS" }, 1);
  assert.equal(r.ok, false);
  assert.equal(r.error, "MOTIVO_REQUERIDO");
});

test("un alcance inventado se rechaza y dice cuáles hay", () => {
  const u = usuario("AGENTE");
  const r = ds.conceder({ userId: u.id, moduleCode: "finance",
                          scope: "ALGUNAS", reason: "x" }, 1);
  assert.equal(r.error, "ALCANCE_INVALIDO");
  assert.deepEqual(r.valid, ["PROPIAS", "AREA", "TODAS"]);
});

test("una vigencia invertida se rechaza", () => {
  const u = usuario("AGENTE");
  const r = ds.conceder({ userId: u.id, moduleCode: "finance", scope: "TODAS",
                          validFrom: dia(5), validUntil: dia(1), reason: "x" }, 1);
  assert.equal(r.error, "FECHAS_INVERTIDAS");
});

test("una concesión que vence HOY vale hoy", () => {
  // El mismo borde que se acabó de cerrar en las vigencias de funciones:
  // comparar una fecha contra un instante como texto perdía el último día.
  const u = usuario("AGENTE");
  ds.conceder({ userId: u.id, moduleCode: "finance", scope: "TODAS",
                validUntil: dia(0), reason: "Cierre de mes" }, 1);
  assert.equal(ds.alcanceDe(u, "finance").scope, "TODAS");
});

test("al vencer cae al NIVEL, no a PROPIAS", () => {
  // Importa con un rol que por nivel ya vería todo: si una concesión vencida
  // lo bajara a PROPIAS, ampliar temporalmente a un contador y dejar que
  // venza lo dejaría con MENOS de lo que tenía antes de la concesión. Eso es
  // lo contrario de lo que se quiso.
  const contador = usuario("ACCOUNTING");      // nivel 60: en finance ve TODAS
  ds.conceder({ userId: contador.id, moduleCode: "finance", scope: "PROPIAS",
                validUntil: dia(-1), reason: "Restricción temporal vencida" }, 1);
  const d = ds.alcanceDe(contador, "finance");
  assert.equal(d.scope, "TODAS", "al vencer vuelve a lo que su cargo le da");
  assert.equal(d.origen, "NIVEL_TRAS_VENCER");
});

test("revocar devuelve al nivel, no a PROPIAS", () => {
  const contador = usuario("ACCOUNTING");
  ds.conceder({ userId: contador.id, moduleCode: "finance", scope: "PROPIAS",
                reason: "Restricción por investigación interna" }, 1);
  assert.equal(ds.alcanceDe(contador, "finance").scope, "PROPIAS");

  assert.equal(ds.revocar({ userId: contador.id, moduleCode: "finance",
                            reason: "Investigación cerrada" }, 1).ok, true);
  assert.equal(ds.alcanceDe(contador, "finance").scope, "TODAS",
    "quitar una concesión no puede dejar a alguien con menos de lo que su cargo da");
});

test("todo cambio queda con su valor anterior, su motivo y quién lo hizo", () => {
  const u = usuario("AGENTE");
  ds.conceder({ userId: u.id, moduleCode: "operations", scope: "TODAS",
                reason: "Reemplaza al coordinador" }, 1);
  ds.revocar({ userId: u.id, moduleCode: "operations", reason: "Volvió el coordinador" }, 1);

  const h = ds.historial(u.id);
  assert.equal(h.length, 2);
  assert.equal(h[0].old_scope, "TODAS");
  assert.equal(h[0].new_scope, null, "la revocación queda como paso a nulo");
  assert.equal(h[1].new_scope, "TODAS");
  assert.equal(h[1].reason, "Reemplaza al coordinador");
});

test("se puede ver de un vistazo quién tiene alcance ampliado", () => {
  // Un permiso que nadie revisa es un permiso que se queda para siempre.
  const u = usuario("AGENTE");
  ds.conceder({ userId: u.id, moduleCode: "finance", scope: "TODAS",
                reason: "Para listar" }, 1);
  const lista = ds.ampliados();
  assert.ok(lista.some(x => Number(x.user_id) === Number(u.id)));
  assert.ok(lista.every(x => x.scope !== "PROPIAS"),
    "la lista es de los ampliados, no de todos");
});

// ─── El filtro de las consultas ─────────────────────────────────────────────

test("el filtro acota por todas las columnas de dueño", () => {
  // Una operación es «mía» si la creé O si me la asignaron, y las dos cuentan.
  const u = usuario("AGENTE");
  const f = ds.filtroSql(u, "operations", ["o.created_by", "o.assigned_agent"]);
  assert.match(f.sql, /created_by = \?/);
  assert.match(f.sql, /assigned_agent = \?/);
  assert.deepEqual(f.params, [u.id, u.id]);
});

test("quien ve todo no lleva filtro", () => {
  const f = ds.filtroSql(usuario("CFO"), "operations", ["o.created_by"]);
  assert.equal(f.sql, "");
  assert.deepEqual(f.params, []);
});

test("pedir el filtro sin columnas de dueño LANZA", () => {
  // Devolver cadena vacía dejaría pasar todo en silencio, que es el modo de
  // fallo que más se repite en este sistema. Es un error de programación y
  // tiene que doler al escribirlo, no en producción.
  assert.throws(() => ds.filtroSql(usuario("AGENTE"), "operations", []),
    /necesita al menos una columna de dueño/);
});

// ─── Saltarse la máquina de estados es autoridad ────────────────────────────

test("la autoridad para saltarse un procedimiento YA EXISTÍA", () => {
  // Iba a crear `REABRE_ESTADO_TERMINAL` y al mirar el catálogo de TEMIS
  // resultó que `AUTORIZA_EXCEPCION` es exactamente eso: «autoriza apartarse
  // de un procedimiento; es la autoridad que más rastro debe dejar, porque es
  // la que justifica lo que normalmente no se permite».
  //
  // Dos autoridades para lo mismo habrían hecho que conceder una no sirviera
  // porque el código pregunta por la otra, y ese defecto es invisible hasta
  // que alguien no puede trabajar.
  const a = db.prepare("SELECT * FROM authorities WHERE code = ?")
              .get("AUTORIZA_EXCEPCION");
  assert.ok(a, "la autoridad tiene que existir");
  assert.equal(a.needs_scope, 1, "el alcance nombra el módulo");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM authorities WHERE code = ?")
    .get("REABRE_ESTADO_TERMINAL").n, 0, "no se agregó una autoridad duplicada");
});

test("un agente con la autoridad concedida puede saltarse el procedimiento", () => {
  const u = usuario("AGENTE");
  db.prepare(`INSERT INTO user_authorities (user_id, authority_code, scope, active)
              VALUES (?,?,?,1)`).run(u.id, "AUTORIZA_EXCEPCION", "operations");
  const suyas = au.authoritiesOf(u.id);
  assert.ok(suyas.some(a => a.authority_code === "AUTORIZA_EXCEPCION"),
    "la concesión tiene que aparecer en sus autoridades");
});

// ─── La alerta al coordinador ───────────────────────────────────────────────

test("los responsables de un área salen de TEMIS, no de una columna nueva", () => {
  // El dato de quién es jefe de qué área ya está modelado como autoridad
  // `JEFE_AREA` con alcance. Duplicarlo en una columna «jefe» lo habría dejado
  // desincronizado el primer día.
  const jefe = usuario("DIRECTOR", "LOGISTICA");
  db.prepare(`INSERT INTO user_authorities (user_id, authority_code, scope, active)
              VALUES (?,?,?,1)`).run(jefe.id, "JEFE_AREA", "LOGISTICA");

  const encontrados = au.candidatesFor({ authorityCode: "JEFE_AREA", scope: "LOGISTICA" });
  assert.ok(encontrados.some(c => Number(c.user_id) === Number(jefe.id)));

  const otraArea = au.candidatesFor({ authorityCode: "JEFE_AREA", scope: "COMERCIAL" });
  assert.ok(!otraArea.some(c => Number(c.user_id) === Number(jefe.id)),
    "el jefe de logística no es responsable del área comercial");
});

test("la tabla de avisos acepta los dos tipos de notificación nuevos", () => {
  // Se reutiliza `authority_notices`, que es el canal que ya existe, en lugar
  // de inventar otro: dos canales de aviso significan que alguien va a mirar
  // el que no tiene nada.
  const u = usuario("DIRECTOR", "LOGISTICA");
  for (const tipo of ["USUARIO_DESACTIVADO", "USUARIO_ACTIVADO"]) {
    db.prepare(`INSERT INTO authority_notices (user_id, notice_kind, title, body)
                VALUES (?,?,?,?)`).run(u.id, tipo, "Prueba", "Cuerpo");
  }
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM authority_notices WHERE user_id = ? AND notice_kind LIKE 'USUARIO_%'")
    .get(u.id).n, 2);
});

// ─── Las fechas de autoridad, que eran UTC ──────────────────────────────────

test("las vigencias de autoridad usan la fecha de la operación", () => {
  // Eran dos sitios más con `new Date().toISOString()`, que es UTC: una
  // autoridad que vence hoy desaparecía cinco horas antes en Bogotá y la
  // cadena de aprobación se armaba sin esa persona. Con la DIAN y las
  // funciones, van cuatro sitios con la misma causa.
  const fs = require("node:fs");
  const path = require("node:path");
  const texto = fs.readFileSync(
    path.join(__dirname, "..", "services", "authority.js"), "utf8");
  const codigo = texto.split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  assert.ok(!/new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/.test(codigo),
    "quedó una fecha en UTC decidiendo una vigencia");
});

});
