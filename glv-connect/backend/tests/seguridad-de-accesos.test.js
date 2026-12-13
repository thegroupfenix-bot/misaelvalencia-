"use strict";
// GOS-349 · La función de seguridad de accesos, y qué NO puede hacer.
//
// LA RESPUESTA DEL DUEÑO, que contesta una pregunta que el código dejó escrita
//
// `routes/users.js` llevaba ciclos con este comentario: «hace falta saber si
// desactivar a un compañero es una función que se concede —coordinador de área
// puede dar de baja a su gente— o un acto reservado a administración. Las dos
// respuestas son defendibles y tienen consecuencias distintas el día que alguien
// se vaya de la empresa.»
//
// El dueño contestó: «la pantalla de usuarios debe listar y también eliminar y
// dar de alta; a esa pantalla solo tiene acceso el superadministrador con esas
// funciones, el resto solo puede ver pero no hacer nada. O mejor, créame un
// usuario de seguridad que tenga la facultad de agregar y eliminar usuarios,
// para asignar a una persona que solo active y desactive sin quitarle poderes al
// superusuario; puede ser de recursos humanos o del área de seguridad.»
//
// POR QUÉ UNA FUNCIÓN Y NO UN ROL NUEVO
//
// Porque él mismo lo dijo: «sin quitarle poderes al superusuario». Una función
// del eje aditivo se CONCEDE a una persona y no toca a nadie más. Un rol nuevo
// habría que insertarlo en la escala de niveles, y eso reparte poder en sitios
// que él no pidió tocar.
//
// LO QUE LA FUNCIÓN NO LLEVA, Y ES LA MITAD DEL DISEÑO
//
// No lleva `EDITAR`. Editar un usuario permite cambiarle el ROL, así que quien
// solo debe activar y desactivar podría ascenderse a sí mismo o ascender a otro.
// Ésa es la diferencia entre «seguridad de accesos» y «administración de
// usuarios», y es lo que hace que las dos funciones existan por separado en vez
// de una sola más cómoda.
//
// Y NO LLEVA ELIMINAR. El dueño escribió «agregar y eliminar» y después, en la
// misma frase, «que solo active y desactive». Se aplicó lo segundo para esta
// función y lo primero se queda en el superusuario, por lo que mide el último
// caso de este archivo.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-seguridad-accesos";

const H = require("./helpers/func-harness");

const PERSONA = {
  username: "gos349_nueva", name: "Persona Ficticia",
  email: "ficticia@example.invalid", role: "AGENTE",
  temporary_password: "Temporal-2026-xyz",
};

test("la función existe y concede EXACTAMENTE lo que debe", () => {
  const perms = H.db.prepare(`SELECT p.module_code AS m, p.action AS a
      FROM function_permissions fp
      JOIN functions f ON f.id = fp.function_id
      JOIN permissions p ON p.id = fp.permission_id
     WHERE f.code = 'SEGURIDAD_DE_ACCESOS'
     ORDER BY p.module_code, p.action`).all().map(r => `${r.m}.${r.a}`);

  assert.deepEqual(perms,
    ["admin-users.ANULAR", "admin-users.CREAR", "admin-users.VER", "usuarios.VER"],
    "la función tiene que conceder VER para entrar, CREAR para dar de alta y " +
    "ANULAR para desactivar");

  assert.ok(!perms.includes("admin-users.EDITAR"),
    "NO puede llevar EDITAR: editar un usuario permite cambiarle el ROL, así " +
    "que quien solo debe activar y desactivar podría ascenderse a sí mismo. Es " +
    "la razón por la que esta función existe aparte de ADMIN_USUARIOS");

  const fn = H.db.prepare("SELECT name, area FROM functions WHERE code = ?")
    .get("SEGURIDAD_DE_ACCESOS");
  assert.ok(fn, "la función tiene que estar sembrada");
  assert.equal(fn.area, "CUMPLIMIENTO",
    "el dueño la describió como de recursos humanos o de seguridad, no de " +
    "administración del sistema, y el área es lo que agrupa la pantalla de accesos");
});

test("con la función concedida se puede dar de alta y desactivar", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    // COMPLIANCE (65) está BAJO el piso de 75 y fuera del conjunto de
    // administración, así que si pudiera sin la función esta prueba no mediría
    // la función sino el nivel. Y está POR ENCIMA de AGENTE (40), que es lo que
    // va a dar de alta: `roleGrantDenied` no deja conceder un rol superior al
    // propio, y ese techo se respeta —cierra una escalada real— en vez de
    // aflojarlo para que la prueba pase.
    const seg = H.seed("gos349_seg", "COMPLIANCE");
    const { ROLE_LEVEL, ADMINS } = require("../middleware/rbac");
    assert.ok(ROLE_LEVEL.COMPLIANCE < 75 && !ADMINS.has("COMPLIANCE"),
      "el rol de la prueba tiene que estar bajo el piso y fuera de administración");
    assert.ok(ROLE_LEVEL.COMPLIANCE > ROLE_LEVEL[PERSONA.role],
      "y por encima del rol que da de alta, o el rechazo vendría del techo");

    const sinNada = await pedir("POST", "/admin/users",
      { token: seg.token, body: PERSONA });
    assert.equal(sinNada.status, 403,
      `sin la función no puede dar de alta: ${JSON.stringify(sinNada.body)}`);

    H.grantFunction(seg.id, "SEGURIDAD_DE_ACCESOS");

    const alta = await pedir("POST", "/admin/users",
      { token: seg.token, body: PERSONA });
    assert.ok(alta.status < 400,
      `con la función SÍ puede dar de alta: ${JSON.stringify(alta.body)}`);

    const creada = H.db.prepare(
      "SELECT id, active, organization_id FROM users WHERE username = ?")
      .get(PERSONA.username);
    assert.ok(creada, "la persona tiene que quedar en la base");
    assert.equal(creada.active, 1, "nace activa");

    // GOS-349 · LA EMPRESA. La ruta no la estampaba, y sin ella la persona
    // recién creada queda FUERA del alcance de la pantalla que la creó: el
    // filtro de empresa no la encuentra y desactivarla responde «Usuario no
    // encontrado». Así se descubrió: por el PATCH de la línea de abajo.
    assert.equal(creada.organization_id, H.GLV,
      "tiene que nacer con la empresa del creador. Sin empresa no se la puede " +
      "desactivar ni editar, sus consecutivos salen sin el segmento de la " +
      "empresa y la nómina no la cuenta");

    const baja = await pedir("PATCH", `/users/${creada.id}/active`,
      { token: seg.token, body: { active: false } });
    assert.ok(baja.status < 400,
      `con la función SÍ puede desactivar: ${JSON.stringify(baja.body)}`);
    assert.equal(
      H.db.prepare("SELECT active FROM users WHERE id = ?").get(creada.id).active, 0,
      "desactivar le corta el acceso de verdad, que es el punto de la función");
  } finally { server.close(); }
});

test("la función NO deja cambiar el rol de nadie", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const seg = H.seed("gos349_seg2", "COMPLIANCE");
    H.grantFunction(seg.id, "SEGURIDAD_DE_ACCESOS");
    const otra = H.seed("gos349_otra", "AGENTE");

    const ascender = await pedir("PATCH", `/admin/users/${otra.id}`,
      { token: seg.token, body: { role: "SUPER_ADMIN" } });
    assert.equal(ascender.status, 403,
      "ESTE es el punto del diseño: quien solo activa y desactiva no puede " +
      "ascender a nadie. Con EDITAR en la función, podría ascenderse a sí mismo " +
      `y la separación no serviría de nada: ${JSON.stringify(ascender.body)}`);

    assert.equal(H.db.prepare("SELECT role FROM users WHERE id = ?").get(otra.id).role,
      "AGENTE", "y el rol no cambió");
  } finally { server.close(); }
});

test("ELIMINAR NO ESTÁ DISPONIBLE PARA NADIE, y el rechazo dice por qué", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos349_jefe", "SUPER_ADMIN");
    const conHistoria = H.seed("gos349_historia", "AGENTE");

    // Una sola fila a su nombre alcanza: es lo que un «quién lo creó» significa.
    H.db.prepare(`INSERT INTO tasks (title, status, created_by, organization_id)
      VALUES ('Tarea de la prueba', 'PENDIENTE', ?, ?)`)
      .run(conHistoria.id, H.GLV);

    const r = await pedir("DELETE", `/admin/users/${conHistoria.id}`,
      { token: jefe.token });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "BORRADO_NO_DISPONIBLE",
      "GOS-368 · el dueño cerró el borrado del todo: «borrar no es viable, hay " +
      "que bloquearlo; y desactivar es diferente: desactivar es para perder su " +
      "ingreso y conservar historial»");
    assert.ok(r.body.referencias >= 1,
      "la respuesta tiene que decir CUÁNTAS referencias hay: sin el número, " +
      "quien lo lea no sabe si es una fila o diez mil");
    assert.match(String(r.body.detail), /DESACT[IÍ]VELA/,
      "y tiene que decir la salida, no solo el problema");
    assert.ok(H.db.prepare("SELECT 1 FROM users WHERE id = ?").get(conHistoria.id),
      "la persona sigue existiendo: el rechazo no borró nada a medias");
  } finally { server.close(); }
});

test("tampoco se elimina una cuenta SIN historia: esta prueba se dio vuelta", async () => {
  // GOS-368 · ESTA PRUEBA AFIRMABA LO CONTRARIO Y SE DIO VUELTA, con el motivo.
  //
  // Decía: «una cuenta tecleada mal, sin una sola fila a su nombre, se borra y
  // está bien», y la defendía como contrapeso de no convertir una instrucción
  // del dueño en algo imposible.
  //
  // El dueño cerró el borrado del todo, y el motivo es el que yo no había visto:
  // «sin historia» es una FOTO DE HOY. Una cuenta recién creada puede no tener
  // una sola fila a su nombre y aparecer mañana en la bitácora de accesos, en un
  // correo enviado, en una sesión registrada. Mi condición no era falsa: era una
  // verdad con fecha de vencimiento, y el borrado es irreversible.
  //
  // Y hay un segundo motivo que vale escrito: `contarHistoria` recorre las
  // tablas que apuntan a `users`, y nadie garantiza que las recorra TODAS para
  // siempre. Una tabla nueva que nadie registre convierte «sin historia» en una
  // respuesta equivocada que borra de verdad. Una comprobación que tiene que
  // estar completa para ser segura es una que un día va a estar incompleta.
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos349_jefe2", "SUPER_ADMIN");
    const recienCreada = H.seed("gos349_vacia", "AGENTE");

    const r = await pedir("DELETE", `/admin/users/${recienCreada.id}`,
      { token: jefe.token });
    assert.equal(r.status, 409,
      `ni siquiera una cuenta sin historia se elimina. ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "BORRADO_NO_DISPONIBLE");
    assert.match(String(r.body.detail), /DESACT[IÍ]VELA/,
      "y el rechazo tiene que nombrar la salida, que es desactivar");
    assert.ok(H.db.prepare("SELECT 1 FROM users WHERE id = ?").get(recienCreada.id),
      "la cuenta sigue ahí: el rechazo no borra nada a medias");
  } finally { server.close(); }
});

test("la pantalla NO ofrece eliminar, ni al superusuario", async () => {
  // Si `puedo.eliminar` siguiera en true para administración, la pantalla
  // pintaría un botón que el servidor rechaza siempre. Botones que mienten.
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos368_jefe", "SUPER_ADMIN");
    const r = await pedir("GET", "/admin/users/puedo", { token: jefe.token });
    assert.ok(r.status < 400, JSON.stringify(r.body));
    assert.equal(r.body.eliminar, false,
      "ni el superusuario puede eliminar: el dueño lo cerró para todos");
    assert.equal(r.body.desactivar, true,
      "pero desactivar SÍ, que es la salida que su mensaje nombra");
    assert.match(String(r.body.aviso_eliminar), /DESACTIVAR es la salida/,
      "y el aviso tiene que explicar la diferencia entre las dos cosas");
  } finally { server.close(); }
});

test("la función no alcanza para eliminar: eso se queda en el superusuario", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const seg = H.seed("gos349_seg3", "COMPLIANCE");
    H.grantFunction(seg.id, "SEGURIDAD_DE_ACCESOS");
    const otra = H.seed("gos349_otra3", "AGENTE");

    const r = await pedir("DELETE", `/admin/users/${otra.id}`, { token: seg.token });
    assert.ok(r.status === 403 || r.status === 404,
      `la función concede activar y desactivar, no borrar para siempre: ` +
      JSON.stringify(r.body));
    assert.ok(H.db.prepare("SELECT 1 FROM users WHERE id = ?").get(otra.id),
      "y la persona sigue ahí");
  } finally { server.close(); }
});

test("el servidor dice QUÉ puede hacer quien pregunta, y no se contradice", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos349_jefe3", "SUPER_ADMIN");
    const mirona = H.seed("gos349_mirona", "COMPLIANCE");

    const delJefe = await pedir("GET", "/admin/users/puedo", { token: jefe.token });
    assert.ok(delJefe.status < 400, JSON.stringify(delJefe.body));
    assert.equal(delJefe.body.crear, true);
    // GOS-368 · `eliminar` pasó a false PARA TODOS. Esta línea afirmaba que el
    // superusuario podía, y el dueño cerró el borrado: «borrar no es viable,
    // hay que bloquearlo».
    assert.equal(delJefe.body.eliminar, false);
    assert.equal(delJefe.body.desactivar, true,
      "desactivar sigue disponible: es la salida, no una versión suave del borrado");

    const deLaMirona = await pedir("GET", "/admin/users/puedo", { token: mirona.token });
    // Sin función y bajo el piso: no puede nada, y la pantalla lo refleja en vez
    // de ofrecer botones que el servidor va a rechazar.
    assert.equal(deLaMirona.body?.crear ?? false, false);
    assert.equal(deLaMirona.body?.eliminar ?? false, false);
    assert.equal(deLaMirona.body?.desactivar ?? false, false,
      "sin función y bajo el piso, tampoco desactiva");

    // Y LA COHERENCIA, que es el punto de que exista este endpoint: lo que dice
    // tiene que ser lo que las rutas hacen. Dos cálculos distintos de lo mismo
    // es cómo la pantalla y el servidor se desincronizan.
    H.grantFunction(mirona.id, "SEGURIDAD_DE_ACCESOS");
    const tras = await pedir("GET", "/admin/users/puedo", { token: mirona.token });
    assert.equal(tras.body.crear, true,
      "concedida la función, el endpoint tiene que decir que sí");
    const alta = await pedir("POST", "/admin/users", {
      token: mirona.token,
      body: { ...PERSONA, username: "gos349_coherencia",
              email: "coherencia@example.invalid" } });
    assert.ok(alta.status < 400,
      "y la ruta tiene que dejarla: si el endpoint dice que sí y la ruta dice " +
      `que no, la pantalla miente. ${JSON.stringify(alta.body)}`);
  } finally { server.close(); }
});

test("la función llega a una base QUE YA EXISTE, sin tocarla a mano", () => {
  // POR QUÉ ESTA PRUEBA
  //
  // El dueño va a migrar GOS a un servidor propio. Si el catálogo de funciones
  // solo se sembrara al CREAR la base, la función nueva no llegaría nunca a una
  // instalación que ya está corriendo: el día de la actualización la pantalla
  // tendría el botón y la persona de recursos humanos no podría usarlo, y haría
  // falta que alguien entrara a la base a insertar filas a mano.
  //
  // Lo comprobé con dos arranques contra el mismo archivo —uno sin la función y
  // otro con ella— y la función aparece con sus cuatro permisos. Esto lo deja
  // fijado: si alguien cambia la siembra a «solo al crear», se pone roja.
  const ins = require("node:fs")
    .readFileSync(require("node:path").join(__dirname, "../db/database.js"), "utf8");
  const i = ins.indexOf("INSERT OR IGNORE INTO functions");
  assert.ok(i > 0,
    "el catálogo de funciones tiene que sembrarse con INSERT OR IGNORE, que " +
    "corre en CADA arranque. Con un INSERT a secas, o con una guarda de «solo " +
    "si la base está vacía», una función nueva no llegaría a una instalación " +
    "que ya está corriendo");

  // Y la contraparte, que es lo que de verdad importa: que en ESTA base —que el
  // arnés ya creó— la función exista con sus permisos puestos.
  const f = H.db.prepare("SELECT id FROM functions WHERE code = ?")
    .get("SEGURIDAD_DE_ACCESOS");
  assert.ok(f, "la función tiene que estar");
  assert.equal(
    H.db.prepare("SELECT COUNT(*) c FROM function_permissions WHERE function_id = ?")
      .get(f.id).c, 4,
    "con sus cuatro permisos: sembrar la función sin sus permisos la deja " +
    "inerte, que es el defecto que el trinquete de permisos inertes vigila");
});

test("DESACTIVAR conserva el historial: la otra mitad de la regla", async () => {
  // GOS-369 · Lo señaló la auditoría del PR y es un hueco REAL: se probaba que
  // desactivar corta el acceso, y NO que conserva el rastro.
  //
  // La regla del dueño tiene dos mitades —«desactivar es para perder su ingreso
  // Y CONSERVAR HISTORIAL»— y solo la primera estaba defendida. Media regla
  // probada es media regla: el día que alguien «limpie» al desactivar, las dos
  // pruebas de acceso seguirían verdes mientras los documentos se quedan sin
  // autor.
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos369_jefe", "SUPER_ADMIN");
    const quienSeVa = H.seed("gos369_sale", "AGENTE");

    // Deja rastro: una fila que dice que esta persona la creó.
    const tarea = H.db.prepare(`INSERT INTO tasks (title, status, created_by, organization_id)
      VALUES ('Tarea de quien se va', 'PENDIENTE', ?, ?)`)
      .run(quienSeVa.id, H.GLV).lastInsertRowid;

    const baja = await pedir("PATCH", `/users/${quienSeVa.id}/active`,
      { token: jefe.token, body: { active: false } });
    assert.ok(baja.status < 400, JSON.stringify(baja.body));

    // MITAD UNO: pierde el ingreso.
    assert.equal(
      H.db.prepare("SELECT active FROM users WHERE id = ?").get(quienSeVa.id).active, 0,
      "desactivar tiene que cortarle el acceso");

    // MITAD DOS, la que faltaba: el rastro queda, y el autor sigue teniendo
    // NOMBRE. Una fila que apunta a una persona borrada deja un número sin
    // nombre, y un documento sin autor no se puede defender ante nadie.
    const fila = H.db.prepare(
      `SELECT t.created_by, u.username, u.name
         FROM tasks t JOIN users u ON u.id = t.created_by
        WHERE t.id = ?`).get(tarea);
    assert.ok(fila, "la fila tiene que seguir existiendo tras la desactivación");
    assert.equal(fila.created_by, quienSeVa.id, "con la misma persona como autora");
    assert.equal(fila.username, "gos369_sale",
      "y el autor sigue teniendo nombre: ÉSE es el motivo por el que se " +
      "desactiva en vez de borrar");
  } finally { server.close(); }
});
