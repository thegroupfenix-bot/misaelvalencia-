"use strict";
// GOS-164 · El directorio de usuarios no muestra la gente de las otras empresas.
//
// CÓMO LLEGUÉ ACÁ
//
// Construyendo la pantalla de autoridades necesitaba la lista de personas para
// los desplegables de «a quién se le concede» y «a quién se le delega». Fui a
// leer `GET /users` y hacía esto:
//
//   SELECT id, username, role, name, email, active, created_at FROM users
//    ORDER BY role, username
//
// Sin filtro de empresa. Cualquiera con la puerta del módulo —permiso
// `usuarios.VER` o nivel 75— veía el nombre, el usuario, el cargo y el CORREO
// de toda la gente de las tres empresas del grupo.
//
// POR QUÉ ES UNA FUGA Y NO UNA COMODIDAD
//
// No lo decido yo: este sistema ya tomó esa decisión y la escribió. El
// comentario de `GET /authority/delegations`, cuando se acotó en GOS-84, dice
// que devolver las delegaciones de todas las empresas era mostrar «el
// organigrama de las otras empresas del grupo y quién está de turno en cada
// una». El directorio es ese mismo organigrama, sin intermediarios.
//
// POR QUÉ NINGUNA DETECTORA LO VIO
//
// `users` TIENE columna `organization_id` y NO está registrada en `ORG_SCOPED`.
// La detectora estricta solo mira las tablas del registro, así que esta tabla
// —la que sostiene todo el modelo de alcance, porque de ella sale la empresa de
// cada quien— era la única que nadie vigilaba.
//
// LO QUE NO HAGO ACÁ, Y ESTÁ MEDIDO
//
// Registrar `users` en `ORG_SCOPED` pondría roja la detectora en 76 consultas
// directas sin alcance, de 143 que tocan la tabla. La enorme mayoría son
// legítimas: buscar a UNA persona por su id para poner su nombre en una firma,
// comprobar una contraseña, leer el cargo de quien aprueba. Eso es un proyecto
// con su propia medición, no una línea al paso.
//
// Lo que sí se cierra es la ENUMERACIÓN, que es donde el directorio se filtra.
// Y queda una pregunta para el dueño que NO decido: seis consultas buscan
// personas POR CARGO para avisarles —cumplimiento, dirección comercial—, y
// acotarlas por empresa significa que si una empresa no tiene a nadie en ese
// cargo, el aviso no le llega a nadie. Hoy le llega a alguien de otra empresa.
// Cuál de las dos es peor es decisión suya, y está en PREGUNTAS_ABIERTAS.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-directorio";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const GLV = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const OTRA = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'DIRB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('DIRB', 'Agencia del Norte', 'OPERADOR_PORTUARIO')`).run().lastInsertRowid;
})();

const DE_GLV = H.seed("dir_glv", "SUPER_ADMIN");
const DE_OTRA = H.seed("dir_otra", "SUPER_ADMIN");
db.prepare("UPDATE users SET organization_id = ? WHERE id = ?").run(OTRA, DE_OTRA.id);

// Una persona en cada empresa, con nombre reconocible.
const EN_GLV = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('dir_persona_glv','x','AGENTE','PERSONA DE GLV','pg@t.glv',1,?)`)
  .run(GLV).lastInsertRowid;
const EN_OTRA = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('dir_persona_otra','x','AGENTE','PERSONA DE LA OTRA','po@t.glv',1,?)`)
  .run(OTRA).lastInsertRowid;

describe("El directorio de usuarios se acota por empresa", () => {

test("GOS-164: una empresa no ve a la gente de la otra", async () => {
  const r = await call("GET", "/users", { token: DE_GLV.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const nombres = (Array.isArray(r.body) ? r.body : r.body.users || [])
    .map(u => u.name);
  assert.ok(nombres.includes("PERSONA DE GLV"), "ve a su propia gente");
  assert.ok(!nombres.includes("PERSONA DE LA OTRA"),
    "y NO a la de la otra empresa: el directorio es el organigrama, y este " +
    "sistema ya decidió en GOS-84 que el organigrama ajeno no se muestra");

  assert.ok(!JSON.stringify(r.body).includes("po@t.glv"),
    "ni el correo, que es el dato con el que se contacta a la gente de otra " +
    "empresa por fuera del sistema");
});

test("GOS-164: y la otra ve la suya, no la de GLV", async () => {
  // El borde simétrico: una prueba que solo mirara una dirección quedaría
  // verde si el filtro acotara a la empresa equivocada.
  const r = await call("GET", "/users", { token: DE_OTRA.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const nombres = (Array.isArray(r.body) ? r.body : r.body.users || [])
    .map(u => u.name);
  assert.ok(nombres.includes("PERSONA DE LA OTRA"));
  assert.ok(!nombres.includes("PERSONA DE GLV"));
});

test("GOS-164: el operador de plataforma sí ve las tres empresas", async () => {
  // La única puerta que cruza, y tiene que seguir abierta: quien administra el
  // grupo necesita el directorio completo para poder arreglar algo.
  const op = H.seed("dir_operador", "SUPER_ADMIN");
  db.prepare("UPDATE users SET platform_operator = 1 WHERE id = ?").run(op.id);

  const r = await call("GET", "/users", { token: op.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const nombres = (Array.isArray(r.body) ? r.body : r.body.users || [])
    .map(u => u.name);
  assert.ok(nombres.includes("PERSONA DE GLV"));
  assert.ok(nombres.includes("PERSONA DE LA OTRA"),
    "el operador de plataforma cruza a propósito: es una marca del usuario");
});

test("GOS-164: un usuario sin empresa no ve a nadie, y no revienta", async () => {
  // Falla cerrado, que es la disciplina del resto del sistema. Y NO contesta
  // 403: la lista vacía de un usuario mal configurado es correcta —no tiene
  // gente— mientras el resto de las pantallas le digan que le falta
  // configuración. Lo que no puede es devolver todo.
  const huerfano = H.seed("dir_huerfano", "SUPER_ADMIN");
  db.prepare("UPDATE users SET organization_id = NULL WHERE id = ?").run(huerfano.id);

  const r = await call("GET", "/users", { token: huerfano.token });
  assert.ok(r.status === 200 || r.status === 403, JSON.stringify(r.body));
  if (r.status === 200) {
    const nombres = (Array.isArray(r.body) ? r.body : r.body.users || [])
      .map(u => u.name);
    assert.ok(!nombres.includes("PERSONA DE GLV"), "no ve nada ajeno");
    assert.ok(!nombres.includes("PERSONA DE LA OTRA"));
  }
});

test("GOS-164: desactivar a alguien de otra empresa no se puede", async () => {
  // La ruta vecina, por la misma puerta: si el directorio se acota y la acción
  // sobre una persona no, lo único que se logró es que haya que adivinar el id.
  const antes = db.prepare("SELECT active FROM users WHERE id = ?").get(EN_OTRA).active;
  const r = await call("PATCH", `/users/${EN_OTRA}/active`,
                       { token: DE_GLV.token, body: { active: 0 } });

  assert.notEqual(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT active FROM users WHERE id = ?").get(EN_OTRA).active,
    antes, "la persona de la otra empresa sigue activa");
});

test("GOS-164: y desactivar a alguien propio sí, que es la puerta buena",
     async () => {
  const r = await call("PATCH", `/users/${EN_GLV}/active`,
                       { token: DE_GLV.token, body: { active: 0 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT active FROM users WHERE id = ?").get(EN_GLV).active, 0);
  // Se restituye para no dejar el estado cambiado a las pruebas vecinas.
  db.prepare("UPDATE users SET active = 1 WHERE id = ?").run(EN_GLV);
});

});

// ─── GOS-165 · Los OTROS dos directorios ────────────────────────────────────
//
// CÓMO LOS ENCONTRÉ
//
// GOS-164 cerró `GET /users` y dejó medido que registrar `users` en `ORG_SCOPED`
// pondría rojas 76 consultas, la mayoría legítimas. Lo probé: cuatro detectoras
// en rojo y el cambio toca el inicio de sesión y la comprobación de contraseña,
// donde un error deja a todos afuera.
//
// Así que en vez de forzar 76 marcadores medí la forma PELIGROSA: las
// ENUMERACIONES de `users`, o sea las consultas que devuelven más de una
// persona —no las que buscan a UNA por su id, que es lo que hace la mayoría—.
// Son TRECE, y ahí sí está el directorio.
//
// Dos de las trece son directorios completos:
//
//   GET /admin/users       nombre, usuario, cargo, área, país, teléfono
//   GET /firmas/destinatarios  toda la gente activa, para elegir a quién pedirle firma
//
// La segunda además ofrece un callejón sin salida desde GOS-157: se puede elegir
// a alguien de otra empresa y el servicio de firma lo RECHAZA, porque un
// documento de otra empresa no es firmable. La lista ofrecía lo que el sistema
// no iba a permitir.
//
// LAS OTRAS ONCE, Y POR QUÉ NO SE TOCAN TODAS
//
// Seis buscan personas POR CARGO para avisarles —cumplimiento, dirección
// comercial— y acotarlas es la pregunta 12 del dueño: si una empresa no tiene a
// nadie en ese cargo, el aviso no le llega a nadie. No la decido.
//
// Y una tiene que quedar global, con su motivo: el conteo de `DELETE
// /access/positions/:id` comprueba si algún usuario tiene ese cargo antes de
// borrarlo. Acotarlo dejaría a una empresa borrando un cargo que la gente de
// otra tiene puesto, y eso sería un defecto nuevo, no un arreglo.

test("GOS-165: el directorio de administración tampoco cruza empresas", async () => {
  const r = await call("GET", "/admin/users", { token: DE_GLV.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const texto = JSON.stringify(r.body);
  assert.ok(texto.includes("PERSONA DE GLV"), "ve a su propia gente");
  assert.ok(!texto.includes("PERSONA DE LA OTRA"),
    "y NO a la de la otra empresa: este listado trae además área, país y " +
    "teléfono, así que es MÁS directorio que el de /users");
});

// Un DIRECTOR en cada empresa.
//
// `GET /firmas/destinatarios` filtra por NIVEL de rol —«una firma de
// autorización la da alguien de arriba»—, así que mis dos personas AGENTE
// quedaban fuera por nivel y no por empresa: mi primera versión de la prueba de
// abajo PASÓ con el defecto puesto, por el motivo equivocado. Es el verde falso
// que llevo toda la sesión cazando, cometido por mí.
const DIR_GLV = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('dir_jefe_glv','x','DIRECTOR','JEFE DE GLV','jg@t.glv',1,?)`)
  .run(GLV).lastInsertRowid;
const DIR_OTRA = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('dir_jefe_otra','x','DIRECTOR','JEFE DE LA OTRA','jo@t.glv',1,?)`)
  .run(OTRA).lastInsertRowid;

// Y los LLAMADORES de esa prueba son de IGUAL nivel que los destinatarios.
//
// `/firmas/destinatarios` solo ofrece a quien tiene nivel igual o MAYOR que
// quien pregunta —«una firma de autorización la da alguien de arriba»—, así que
// un llamador SUPER_ADMIN no ve a ningún DIRECTOR y la prueba fallaba por el
// nivel otra vez, ahora en la otra dirección. Con llamador y destinatario al
// mismo nivel, lo único que puede decidir es la EMPRESA, que es lo que la
// prueba afirma.
const PIDE_GLV = H.seed("dir_pide_glv", "DIRECTOR");
const PIDE_OTRA = H.seed("dir_pide_otra", "DIRECTOR");
db.prepare("UPDATE users SET organization_id = ? WHERE id = ?").run(OTRA, PIDE_OTRA.id);

test("GOS-165: y los destinatarios de firma, tampoco", async () => {
  const r = await call("GET", "/firmas/destinatarios", { token: PIDE_GLV.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const texto = JSON.stringify(r.body);
  assert.ok(texto.includes("JEFE DE GLV"),
    "la lista le sirve: ofrece a su propio director");
  assert.ok(!texto.includes("JEFE DE LA OTRA"),
    "ofrecer a alguien de otra empresa es un callejón sin salida: desde " +
    "GOS-157 el servicio de firma rechaza un documento de otra empresa, así " +
    "que la lista ofrecía lo que el sistema no iba a permitir");
  assert.ok(DIR_GLV > 0 && DIR_OTRA > 0);
});

test("GOS-165: los dos listados le siguen sirviendo a su dueña", async () => {
  // El borde: una prueba que solo mirara la ausencia quedaría verde el día que
  // estos listados dejen de devolver a nadie.
  const admin = await call("GET", "/admin/users", { token: DE_OTRA.token });
  assert.equal(admin.status, 200, JSON.stringify(admin.body));
  assert.ok(JSON.stringify(admin.body).includes("PERSONA DE LA OTRA"),
    "la otra empresa ve la suya");

  const dest = await call("GET", "/firmas/destinatarios", { token: PIDE_OTRA.token });
  assert.equal(dest.status, 200, JSON.stringify(dest.body));
  assert.ok(JSON.stringify(dest.body).includes("JEFE DE LA OTRA"),
    "y la otra empresa ve a su director, no al de GLV");
  assert.ok(!JSON.stringify(dest.body).includes("JEFE DE GLV"));
});
