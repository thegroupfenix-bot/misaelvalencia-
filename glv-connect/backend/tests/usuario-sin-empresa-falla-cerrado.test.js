"use strict";
// GOS-164 · Un usuario mal configurado no ve las tres empresas.
//
// LA CLASE DE DEFECTO
//
// `tenantScope.filtroDeActor` devuelve `1=1` cuando no puede resolver el
// alcance, y eso NO es un descuido: está razonado en su comentario —ante una
// llamada SIN actor, devolver «no hay nada» convertiría un defecto de llamada
// en datos desaparecidos, que es más difícil de diagnosticar que un error—.
//
// Pero hay DOS casos distintos detrás de «no se pudo resolver el alcance»:
//
//   1 · NO HAY ACTOR. El motor se llama a sí mismo. Acá el `1=1` es correcto.
//   2 · HAY ACTOR Y ESTÁ MAL CONFIGURADO: un usuario con `organization_id`
//       nulo. `scope()` contesta USUARIO_SIN_ORGANIZACION a propósito, con el
//       mensaje de que es configuración y no permisos.
//
// En el caso 2, un router que pega el filtro SIN resolver el alcance primero
// deja al usuario viendo TODAS las empresas. Lo medí en `GET /users`: el
// directorio completo de las tres.
//
// CÓMO LO ENCONTRÉ, Y POR QUÉ ESTA PRUEBA Y NO UN GREP
//
// Al cerrar el directorio conté los routers que usan el `1=1` y cuántos tienen
// la guarda, con un grep. Cuatro parecían no tenerla. Un grep de «¿aparece la
// palabra?» no prueba que la guarda CORRA en el manejador que importa —en
// `sst.js` aparece dieciocho veces y en otro puede aparecer una vez, en una
// ruta que nadie usa—.
//
// Así que la pregunta se le hace al sistema: se crea un usuario con
// `organization_id` nulo y se le pide cada listado. Lo que esta prueba fija no
// es la forma del código, es que ningún listado le entregue datos ajenos.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-sin-empresa";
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

// El usuario del caso: existe, está activo, tiene el rol más alto, y NO tiene
// empresa. Es lo que `scope()` llama USUARIO_SIN_ORGANIZACION, y el sistema los
// tiene: cualquiera creado antes de que la columna existiera.
const HUERFANO = H.seed("sinemp_huerfano", "SUPER_ADMIN");
db.prepare("UPDATE users SET organization_id = NULL WHERE id = ?").run(HUERFANO.id);
// Todos los módulos concedidos, para que lo único que lo detenga sea el
// alcance y no un permiso: si le faltara el módulo, la prueba pasaría por el
// motivo equivocado.
for (const m of db.prepare("SELECT code FROM modules").all()) {
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(HUERFANO.id, m.code);
}

const DUENO = H.seed("sinemp_dueno", "SUPER_ADMIN");

// Un dato reconocible en la empresa GLV, por cada listado que se prueba.
const PROVEEDOR = db.prepare(`INSERT INTO suppliers
  (supplier_code, legal_name, supplier_kind, activation, created_by, organization_id)
  VALUES (?, 'PROVEEDOR SOLO DE GLV', 'RECURRENTE', 'ACTIVO', ?, ?)`)
  .run(`PRV-SE-${Date.now()}`, DUENO.id, GLV).lastInsertRowid;

describe("Un usuario sin empresa falla cerrado en todos los listados", () => {

// Los listados que se prueban, con el nombre del dato que NO debe aparecer.
// Es una tabla y no seis pruebas copiadas: agregar un listado es una línea, y
// una prueba copiada seis veces es lo que este repositorio ya pagó.
const LISTADOS = [
  { que: "el directorio de usuarios", ruta: "/users", ajeno: "sinemp_dueno" },
  { que: "los proveedores", ruta: "/suppliers", ajeno: "PROVEEDOR SOLO DE GLV" },
  { que: "las delegaciones de autoridad", ruta: "/authority/delegations",
    ajeno: "sinemp_dueno" },
  { que: "las solicitudes de autorización", ruta: "/authority/requests",
    ajeno: "sinemp_dueno" },
];

for (const L of LISTADOS) {
  test(`GOS-164: ${L.que} no le entrega datos de ninguna empresa`, async () => {
    const r = await call("GET", L.ruta, { token: HUERFANO.token });

    // Se acepta 403 —la respuesta correcta y la que dan los routers que ya
    // resuelven el alcance— o un 200 VACÍO. Lo que no se acepta es un 200 con
    // datos de alguna empresa.
    assert.ok([200, 403].includes(r.status),
      `${L.ruta} contestó ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);

    if (r.status === 403) {
      assert.match(String(r.body?.error || ""), /SIN_ORGANIZACION|SIN_ALCANCE/,
        "si rechaza, tiene que decir que es configuración y no permisos, o " +
        "nadie sabe qué arreglar");
      return;
    }

    const texto = JSON.stringify(r.body);
    assert.ok(!texto.includes(L.ajeno),
      `${L.ruta} le entregó datos a un usuario sin empresa: encontré ` +
      `«${L.ajeno}» en la respuesta.\n\n` +
      `El \`1=1\` de \`filtroDeActor\` existe para la llamada SIN actor, no ` +
      `para un actor mal configurado. Resuelva el alcance ANTES de pegar el ` +
      `filtro, como hacen sst.js y portOps.js:\n\n` +
      `  if (!alcance(req, res)) return;\n\n` +
      `Respuesta: ${texto.slice(0, 300)}`);
  });
}

test("GOS-164: y el usuario BIEN configurado sí ve lo suyo", async () => {
  // El borde que importa: una prueba que solo mirara los rechazos quedaría
  // verde el día que estos listados dejen de funcionar para todo el mundo, y
  // ese es el daño que un arreglo de alcance hace con más facilidad.
  const r = await call("GET", "/suppliers", { token: DUENO.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(JSON.stringify(r.body).includes("PROVEEDOR SOLO DE GLV"),
    "su dueña ve su proveedor");
  assert.ok(PROVEEDOR > 0);
});

test("GOS-164: sin actor NO se acota, y es a propósito", () => {
  // La otra mitad de la convención, fijada para que un arreglo futuro no la
  // confunda con el caso de arriba: `filtroDeUsuario(null)` devuelve `1=1`
  // porque el motor se llama a sí mismo y devolver vacío convertiría un
  // defecto de llamada en datos desaparecidos.
  const tenant = require("../services/tenantScope");
  assert.equal(tenant.filtroDeUsuario(null).sql, "1=1",
    "sin actor se responde la verdad del sistema, no un vacío");
  assert.deepEqual(tenant.filtroDeUsuario(null).params, []);

  // Y con un actor mal configurado el filtro TAMBIÉN dice 1=1: por eso la
  // guarda tiene que estar en el manejador y no acá. Esta afirmación existe
  // para que quede claro dónde vive la responsabilidad.
  assert.equal(tenant.filtroDeUsuario(HUERFANO.id).sql, "1=1",
    "el filtro no distingue los dos casos: la guarda es del manejador");
});

});
