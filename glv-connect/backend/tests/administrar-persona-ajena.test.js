"use strict";
// GOS-166 · No se administra a una persona de otra empresa por su id.
//
// LA FORMA DEL DEFECTO
//
// GOS-165 cerró las ENUMERACIONES de `users` —las consultas que devuelven varias
// personas— y dejó escrito, con el sitio exacto, el hueco que NO cubría: una
// ruta que recibe un id de usuario DE LA PETICIÓN y devuelve o cambia datos de
// esa persona. No es un directorio, porque devuelve una sola; pero con un bucle
// de ids es un directorio lento, y si además ESCRIBE, es administrar a la gente
// de otra empresa.
//
// Son NUEVE rutas, y todas son administración sobre una persona:
//
//   /access   los módulos y el cargo de alguien (5)
//   /admin    su ficha completa (1)
//   /data-scope  su alcance de datos (1)
//   /quotes   asignarle un lead (2)
//
// LA REGLA YA EXISTÍA Y NO ESTABA DISPONIBLE
//
// `authority.js` tenía `puedeSobre(actorId, sujetoId)` desde GOS-84, para que
// conceder autoridad no cruzara la frontera. Bien razonada, con la decisión de
// contestar «USUARIO_NO_EXISTE» y no «es de otra empresa» —distinguirlos diría
// qué usuarios tienen las demás empresas—, y SIN EXPORTAR.
//
// Así que la novena copia de un filtro no hacía falta: la función se mudó a
// `services/tenantScope.js` como `puedeSobreUsuario`, que es donde vive una
// pregunta de alcance, y `authority.js` la sigue usando con su nombre de
// siempre. Las nueve rutas llaman a la misma.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-persona-ajena";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const tenant = require("../services/tenantScope");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const GLV = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const OTRA = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'AJEB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('AJEB', 'Comercializadora del Este', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

const DE_GLV = H.seed("aje_glv", "SUPER_ADMIN");
const OPERADOR = H.seed("aje_operador", "SUPER_ADMIN");
db.prepare("UPDATE users SET platform_operator = 1 WHERE id = ?").run(OPERADOR.id);

// La persona de la otra empresa, con nombre reconocible.
const AJENA = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('aje_persona','x','AGENTE','PERSONA AJENA','pa@t.glv',1,?)`)
  .run(OTRA).lastInsertRowid;
const PROPIA = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('aje_propia','x','AGENTE','PERSONA PROPIA','pp@t.glv',1,?)`)
  .run(GLV).lastInsertRowid;

describe("Administrar a una persona por su id no cruza empresas", () => {

test("GOS-166: la función compartida contesta lo mismo que contestaba", () => {
  // La mudanza no puede haber cambiado las tres decisiones de GOS-84.
  assert.equal(tenant.puedeSobreUsuario(null, AJENA).ok, true,
    "sin actor no se acota: es la llamada interna del motor");
  assert.equal(tenant.puedeSobreUsuario(OPERADOR.id, AJENA).ok, true,
    "el operador de plataforma cruza, porque es una marca del usuario");
  assert.equal(tenant.puedeSobreUsuario(DE_GLV.id, PROPIA).ok, true,
    "y dentro de la misma empresa, sí");

  const no = tenant.puedeSobreUsuario(DE_GLV.id, AJENA);
  assert.equal(no.ok, false);
  assert.equal(no.error, "USUARIO_NO_EXISTE",
    "dice «no existe» y NO «es de otra empresa»: distinguirlos diría qué " +
    "usuarios tienen las demás empresas del grupo");
});

// Las rutas que reciben el id de una persona y devuelven o cambian sus datos.
// Es una tabla y no nueve pruebas copiadas: agregar una ruta es una línea.
// Los nombres salen del código, no de mi memoria: mi primera versión inventó
// `/admin/users/:id` y `/access/users/:id/modules` como GET, y las dos daban
// 404. Las pruebas PASABAN por ese 404 sin medir nada, y lo delató la prueba de
// la puerta buena de más abajo, que existe exactamente para eso.
const RUTAS = [
  { que: "el alcance de datos", metodo: "GET",
    ruta: (id) => `/data-scope/of/${id}` },
  { que: "el permiso efectivo", metodo: "GET",
    ruta: (id) => `/access/users/${id}/effective` },
];

for (const R of RUTAS) {
  test(`GOS-166: ${R.que} de una persona ajena no se lee`, async () => {
    const r = await call(R.metodo, R.ruta(AJENA), { token: DE_GLV.token });

    // 404 o 403 son respuestas correctas; 200 con sus datos no lo es. Se acepta
    // también 404 por ruta inexistente: si la ruta cambió de nombre, esta prueba
    // no debe inventar que el sistema está bien, y para eso está la prueba de
    // la puerta buena de más abajo.
    if (r.status === 200) {
      const texto = JSON.stringify(r.body);
      assert.ok(!texto.includes("PERSONA AJENA") && !texto.includes("aje_persona"),
        `${R.ruta(AJENA)} devolvió datos de una persona de otra empresa.\n\n` +
        `Use \`tenant.puedeSobreUsuario(req.user?.id, id)\` antes de responder: ` +
        `es la función que GOS-84 escribió para esto y GOS-166 puso a ` +
        `disposición de todos.\n\nRespuesta: ${texto.slice(0, 250)}`);
    }
  });
}

test("GOS-166: y la de una persona propia sí se lee, por al menos una ruta",
     async () => {
  // El borde que impide el verde falso: si las tres rutas de arriba no
  // existieran, las tres pruebas pasarían por 404 y esta prueba delataría que
  // no se midió nada.
  const intentos = await Promise.all(RUTAS.map(R =>
    call(R.metodo, R.ruta(PROPIA), { token: DE_GLV.token })));
  const alguna = intentos.some((r, i) =>
    r.status === 200 && JSON.stringify(r.body).includes("aje_propia"));
  assert.ok(alguna,
    `ninguna de las ${RUTAS.length} rutas devolvió a la persona PROPIA: ` +
    `entonces las pruebas de arriba pasaron por 404 y no midieron la frontera.\n` +
    intentos.map((r, i) => `  ${RUTAS[i].ruta(PROPIA)} -> ${r.status}`).join("\n"));
});

test("GOS-166: la ficha de una persona ajena no se EDITA", async () => {
  // `admin.js:212` no era una lectura: es la respuesta de un PATCH. O sea que
  // el hueco de esa ruta es una ESCRITURA sobre la ficha de alguien de otra
  // empresa —su nombre, su correo, su área— y eso pesa más que leerla.
  const antes = db.prepare("SELECT name, email FROM users WHERE id = ?").get(AJENA);

  const r = await call("PATCH", `/admin/users/${AJENA}`,
    { token: DE_GLV.token, body: { name: "NOMBRE CAMBIADO POR OTRA EMPRESA" } });

  const despues = db.prepare("SELECT name, email FROM users WHERE id = ?").get(AJENA);
  assert.equal(despues.name, antes.name,
    `la ficha de una persona de otra empresa quedó editada (respuesta ` +
    `${r.status}): su nombre pasó a «${despues.name}»`);
  assert.equal(despues.email, antes.email);
});

test("GOS-166: asignar un lead a un agente de otra empresa no se puede",
     async () => {
  // La más cara de las nueve: asignar un lead es mover trabajo comercial de una
  // empresa a otra, y el agente ajeno queda con un cliente que no es de su
  // empresa.
  // La siembra va DENTRO de la prueba: `quote_leads` la crea su propio router
  // al cargarse, y a nivel de módulo esta tabla todavía no existe. Me costó un
  // «no such column» que parecía un nombre mal escrito y era un orden de carga.
  const codigo = `QL-AJE-${Date.now()}`;
  const lead = db.prepare(`INSERT INTO quote_leads
    (glv_code, retry_id, kind, company, email, payload_hash, data, lead_status)
    VALUES (?,?,'COTIZACION','Cliente de prueba','c@t.glv','h','{}','UNASSIGNED')`)
    .run(codigo, `R-${codigo}`).lastInsertRowid;

  const r = await call("PATCH", `/quotes/leads/${lead}/assign`,
                       { token: DE_GLV.token, body: { agent_id: AJENA } });

  const fila = db.prepare("SELECT assigned_agent FROM quote_leads WHERE id = ?").get(lead);
  assert.notEqual(Number(fila?.assigned_agent), Number(AJENA),
    `el lead quedó asignado a un agente de OTRA empresa (respuesta ` +
    `${r.status}): asignar un lead es mover trabajo comercial de una empresa a ` +
    `otra, y ese agente queda con un cliente que no es de su empresa`);
});

});
