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

// ─── GOS-167 · Tres fugas que apareció al registrar `users` ─────────────────
//
// Registrar la tabla en `ORG_SCOPED` —el proyecto que aplacé tres ciclos— puso
// a las detectoras a mirarla por primera vez. Después de quitar el ruido
// —herencia por `created_by`, JOIN para resolver un nombre— quedaron 22
// consultas, y TRES eran fugas:
//
//   DELETE /admin/users/:id   borrar PERMANENTEMENTE a alguien de otra empresa
//   firmar a nombre de        firma asistida a nombre de una persona ajena
//   pedir firma               mandar MI documento a la bandeja de alguien ajeno
//
// La última es la más fina: GOS-157 cerró que se firmara el documento de otra
// empresa, y dejó abierto lo simétrico —mandar el PROPIO a alguien de otra—.
// El comentario de esa misma función ya decía que mandar a firmar deja el
// documento «legible para dos personas»; una de las dos podía ser de otra
// empresa.

test("GOS-167: no se borra a una persona de otra empresa", async () => {
  const antes = db.prepare("SELECT COUNT(*) c FROM users WHERE id = ?").get(AJENA).c;
  assert.equal(antes, 1);

  const r = await call("DELETE", `/admin/users/${AJENA}`, { token: DE_GLV.token });

  assert.equal(db.prepare("SELECT COUNT(*) c FROM users WHERE id = ?").get(AJENA).c, 1,
    `la persona de otra empresa quedó BORRADA (respuesta ${r.status}). Borrar ` +
    `es lo más irreversible que esta ruta puede hacer, y no miraba la empresa.`);
});

test("GOS-368: a una persona PROPIA tampoco se la borra, y el motivo es otro",
     async () => {
  // ESTA PRUEBA SE DIO VUELTA, y conserva lo que de verdad defendía.
  //
  // Afirmaba que borrar a alguien de la PROPIA empresa funciona —«la puerta
  // buena»— para que el aislamiento de GOS-167 no se leyera como «borrar está
  // roto para todos». Medía la frontera entre empresas, no el borrado.
  //
  // El dueño cerró el borrado: «borrar no es viable, hay que bloquearlo; y
  // desactivar es diferente: desactivar es para perder su ingreso y conservar
  // historial». Así que la puerta buena ya no es borrar.
  //
  // Lo que se conserva, y es el punto: LOS DOS RECHAZOS SON DISTINTOS. A una
  // persona ajena el sistema responde que no existe —la frontera—; a una propia,
  // que el borrado no está disponible —la regla—. Si los dos dieran el mismo
  // error, el aislamiento dejaría de poder comprobarse: no se sabría si la
  // negativa vino de la frontera o de la regla, y una frontera que no se puede
  // distinguir de otra cosa es una frontera que nadie puede defender.
  const sacrificable = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('aje_borrable','x','AGENTE','Borrable','b@t.glv',1,?)`)
    .run(GLV).lastInsertRowid;

  const r = await call("DELETE", `/admin/users/${sacrificable}`, { token: DE_GLV.token });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.error, "BORRADO_NO_DISPONIBLE",
    "a una persona propia el rechazo es LA REGLA, no la frontera");
  assert.match(String(r.body.detail), /DESACT[IÍ]VELA/,
    "y nombra la salida: desactivar");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM users WHERE id = ?")
    .get(sacrificable).c, 1, "la persona sigue ahí");
});

test("GOS-167: no se firma a nombre de alguien de otra empresa", () => {
  const fm = require("../services/firmas");
  const permiso = db.prepare(`INSERT INTO sst_work_permits
      (permit_number, permit_type, task, valid_from, valid_until, status, organization_id)
    VALUES (?, 'ALTURAS', 'Soldadura', '2026-01-01', '2030-12-31', 'ABIERTO', ?)`)
    .run(`PT-167-${Date.now()}`, GLV).lastInsertRowid;

  // Quien firma es de GLV y tiene el documento de GLV: lo único ajeno es la
  // persona a nombre de quien dice firmar.
  const dir = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id, position)
    VALUES ('aje_firmante','x','DIRECTOR','Firmante','f@t.glv',1,?,'DIRECTOR')`)
    .run(GLV).lastInsertRowid;
  fm.registrarReauth(dir, {});

  const r = fm.firmar({ entityType: "sst_work_permit", entityId: permiso,
    cargo: "DIRECTOR", documentHash: "h", method: "ASISTIDA",
    onBehalfOfUserId: AJENA },
    { id: dir, username: "aje_firmante", role: "DIRECTOR" });

  assert.equal(r.ok, false, JSON.stringify(r));
  // POR QUÉ SE AFIRMA EL MOTIVO Y NO SOLO EL RECHAZO: esta prueba pasó en su
  // primera versión, y tenía que saber si pasaba por la frontera de empresa o
  // por otra guarda —el cargo verificado del permiso de alturas, la
  // reautenticación—. Un rechazo por el motivo equivocado es un verde falso, y
  // en esta sesión ya me costó uno.
  // El código EXACTO, no un patrón flojo: mi primer patrón incluía `NO_EXISTE`
  // y habría casado con `DOCUMENTO_NO_EXISTE`, que es otro rechazo. Lo descubrí
  // con una sonda directa que mostró `{"ok":true}` donde la prueba decía verde.
  assert.equal(String(r.error), "A_NOMBRE_DE_OTRA_EMPRESA",
    `rechazó por «${r.error}», que no es la frontera de empresa: ` +
    JSON.stringify(r));
  assert.equal(db.prepare(
    "SELECT COUNT(*) c FROM sig_signatures WHERE on_behalf_of_user_id = ?")
    .get(AJENA).c, 0,
    "no quedó una firma a nombre de una persona de otra empresa");
});

test("GOS-167: no se le pide firma a alguien de otra empresa", () => {
  const fm = require("../services/firmas");
  const permiso = db.prepare(`INSERT INTO sst_work_permits
      (permit_number, permit_type, task, valid_from, valid_until, status, organization_id)
    VALUES (?, 'ALTURAS', 'Soldadura', '2026-01-01', '2030-12-31', 'ABIERTO', ?)`)
    .run(`PT-167B-${Date.now()}`, GLV).lastInsertRowid;

  const r = fm.pedirFirma({ entityType: "sst_work_permit", entityId: permiso,
    requestedRole: "DIRECTOR", requestedTo: AJENA, documentHash: "h" },
    { id: DE_GLV.id, username: "aje_glv", role: "SUPER_ADMIN" });

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(String(r.error), "DESTINATARIO_DE_OTRA_EMPRESA",
    `rechazó por «${r.error}», que no es la frontera de empresa: ` +
    JSON.stringify(r));
  assert.equal(db.prepare(
    "SELECT COUNT(*) c FROM sig_requests WHERE requested_to = ?").get(AJENA).c, 0,
    "GOS-157 cerró que se firmara el documento ajeno; esto es lo simétrico: " +
    "mandar el PROPIO a la bandeja de alguien de otra empresa, que lo deja " +
    "legible para esa persona");
});
