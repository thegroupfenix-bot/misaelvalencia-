"use strict";
// GOS-188 · El sistema pedía revisar una postulación y no había dónde revisarla.
//
// EL DEFECTO
//
// La postulación de proveedor entra por el puente del sitio web, se guarda
// cifrada, y el propio sistema **crea una tarea** que dice «SUPPLIER REVIEW
// REQUIRED». O sea que GOS le pedía a alguien revisar una postulación y:
//
//   · ninguna línea del frontend llamaba a `GET /suppliers/applications`, y
//   · esa ruta devuelve el RESUMEN —empresa, país, estado— y NO el contenido.
//
// Así que ni con la lista a la vista se podía ver el NIT, el teléfono o la
// dirección que el proveedor escribió: había que volver a pedírselos, teniendo
// el dato guardado.
//
// Lo encontró el barrido de rutas de lectura sin pantalla, que es el otro punto
// ciego que dejé escrito cuando la deuda de pantallas llegó a cero.
//
// LO QUE ESTE ARCHIVO FIJA
//
// 1 · El contenido se puede leer, descifrado, y la ruta no lo sirve si el
//     entorno no tiene cifrado configurado: es dato personal.
// 2 · EL ESTADO SE DERIVA. `status` nace en PENDING_REVIEW y nada lo mueve
//     nunca, así que la respuesta dice si YA EXISTE un proveedor creado desde
//     esta postulación, leyendo `suppliers.application_id`. Hay prueba de las
//     dos mitades: que el estado sigue pendiente y que el derivado cambia.
// 3 · Un contenido ilegible SE DICE. Devolver la postulación sin su contenido y
//     sin avisar haría creer que el proveedor no escribió nada.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-postulacion-proveedor";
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

const REVISOR = H.seed("post_revisor", "SUPER_ADMIN");

let n = 0;
// La postulación se siembra en la tabla y NO por el puente: el puente exige la
// clave compartida, que es justamente lo que no debe estar en una prueba ni en
// el frontend. Lo que se mide acá es la lectura, no el puente.
function postulacion({ empresa = "Transportes del Norte SAS", datos = null } = {}) {
  const i = ++n;
  const contenido = JSON.stringify(datos ?? {
    empresa, nit: `900${100000 + i}`, email: `prov${i}@ejemplo.com`,
    telefono: "+57 300 1234567", direccion: "Calle 100 # 20-30",
    ciudad: "Barranquilla", pais: "CO",
    representante: "Ana Gómez", servicio_ofrecido: "Transporte de carga seca",
  });
  return db.prepare(`INSERT INTO supplier_applications
      (glv_code, retry_id, kind, company, email, country, payload_hash, data)
    VALUES (?, ?, 'TRANSPORTE', ?, ?, 'CO', ?, ?)`)
    .run(`GLV-PRV-2026-${String(100000 + i).slice(0, 6)}`,
         `${"a".repeat(8)}-${"b".repeat(4)}-${"c".repeat(4)}-${"d".repeat(4)}-${String(i).padStart(12, "0")}`,
         empresa, `prov${i}@ejemplo.com`, `hash${i}`, contenido)
    .lastInsertRowid;
}

describe("Postulación de proveedor", () => {

test("la lista existe y trae lo que la pantalla muestra", async () => {
  const t = { token: REVISOR.token };
  postulacion({ empresa: "Agropecuaria del Caribe SAS" });

  const r = await call("GET", "/suppliers/applications", t);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fila = (Array.isArray(r.body) ? r.body : [])
    .find(x => x.company === "Agropecuaria del Caribe SAS");
  assert.ok(fila, JSON.stringify(r.body).slice(0, 200));

  for (const campo of ["glv_code", "kind", "company", "country", "status",
                       "received_at", "receipts"]) {
    assert.ok(campo in fila,
      `la lista tiene que traer ${campo}: ${Object.keys(fila).join(", ")}`);
  }

  // Y NO trae el contenido, que es la mitad del defecto: con esta lista a la
  // vista no se podía ver nada de lo que el proveedor escribió.
  assert.equal(fila.data, undefined,
    "la lista nunca trajo el contenido, y por eso hacía falta la ruta de " +
    "detalle: revisar sin ver lo que escribieron no es revisar");
});

test("el contenido de la postulación se puede LEER", async () => {
  const t = { token: REVISOR.token };
  const id = postulacion();

  const r = await call("GET", `/suppliers/applications/${id}`, t);
  assert.equal(r.status, 200, JSON.stringify(r.body));

  assert.ok(r.body.contenido,
    `el contenido es lo que no se podía ver: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.ok(r.body.contenido.nit,
    "el NIT estaba guardado y había que volver a pedírselo al proveedor");
  assert.ok(r.body.contenido.telefono);
  assert.ok(r.body.contenido.direccion);

  // Un campo que yo no conozco también llega: la pantalla los muestra todos
  // porque esconder lo que no conozco sería decidir por el revisor.
  assert.ok(r.body.contenido.servicio_ofrecido,
    "los campos que no están en la lista de conocidos también tienen que " +
    "llegar: una postulación puede traer lo que el formulario del sitio pida");

  // Y el resumen viene sin la columna cruda.
  assert.equal(r.body.application.data, undefined,
    "el contenido va en `contenido`, parseado; la columna cruda no se sirve");
});

test("el estado NO se mueve, y por eso se deriva de los datos reales", async () => {
  const t = { token: REVISOR.token };
  const id = postulacion({ empresa: "Fletes del Magdalena SAS" });

  const antes = await call("GET", `/suppliers/applications/${id}`, t);
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  assert.equal(antes.body.application.status, "PENDING_REVIEW");
  assert.equal(antes.body.ya_procesada, false);
  assert.equal(antes.body.proveedor, null);

  // Se crea el proveedor LIGADO a la postulación, que es lo que `POST
  // /suppliers` ya aceptaba y nadie usaba.
  const prov = await call("POST", "/suppliers", { ...t, body: {
    supplier_kind: "RECURRENTE", legal_name: "Fletes del Magdalena SAS",
    country: "CO", tax_id: "900123456", application_id: id } });
  assert.equal(prov.status, 200, JSON.stringify(prov.body));

  const despues = await call("GET", `/suppliers/applications/${id}`, t);
  assert.equal(despues.status, 200, JSON.stringify(despues.body));

  assert.equal(despues.body.application.status, "PENDING_REVIEW",
    "EL DEFECTO QUE JUSTIFICA DERIVAR: la columna de estado sigue diciendo " +
    "«pendiente de revisión» con el proveedor ya creado. Nada la mueve, y " +
    "agregarle un camino para moverla es una decisión del dueño");
  assert.equal(despues.body.ya_procesada, true,
    "el derivado sí cambia, porque lee la existencia real del proveedor. " +
    "Entre una columna que nadie mueve y el proveedor que existe, el que no " +
    "miente es el segundo");
  assert.equal(despues.body.proveedor.legal_name, "Fletes del Magdalena SAS");
  assert.ok(despues.body.proveedor.supplier_code);
});

test("un contenido ilegible se DICE, no se esconde", async () => {
  const t = { token: REVISOR.token };
  const id = postulacion();

  // Se rompe el contenido a mano: es lo que pasaría con una fila cifrada con
  // otra llave.
  db.prepare("UPDATE supplier_applications SET data = ? WHERE id = ?")
    .run("{esto no es json", id);

  const r = await call("GET", `/suppliers/applications/${id}`, t);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.contenido, null);
  assert.ok(r.body.ilegible,
    "devolver la postulación sin su contenido y sin avisar haría creer que el " +
    "proveedor no escribió nada, que es lo contrario de lo que pasó");
  assert.ok(/llave|cifrad/i.test(r.body.ilegible),
    `el aviso dice la causa probable: "${r.body.ilegible}"`);
});

test("el proveedor de OTRA empresa no se ve, y la consecuencia está dicha", async () => {
  // La detectora de fugas marcó mi primera versión: preguntaba por el proveedor
  // sin filtro de empresa, así que quien revisa en una empresa veía el nombre y
  // el código del proveedor que otra empresa del grupo creó.
  //
  // Acotarlo tiene una consecuencia real y la prueba la deja escrita: si la
  // empresa de al lado ya dio de alta al postulante, acá dice que todavía no
  // hay proveedor. Entre mostrar el proveedor ajeno y arriesgar un duplicado
  // dentro de cada empresa, el aislamiento manda.
  const miOrg = db.prepare("SELECT organization_id FROM users WHERE id = ?")
                  .get(REVISOR.id).organization_id;
  const OTRA = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1")
                 .get(miOrg);
  assert.ok(OTRA, "este caso necesita una segunda empresa del grupo");
  const otro = H.seed("post_otra_emp", "SUPER_ADMIN", { orgId: OTRA.id });

  const id = postulacion({ empresa: "Logística Compartida SAS" });

  // La OTRA empresa crea el proveedor desde la postulación.
  const prov = await call("POST", "/suppliers", { token: otro.token, body: {
    supplier_kind: "RECURRENTE", legal_name: "Logística Compartida SAS",
    country: "CO", tax_id: "900777888", application_id: id } });
  assert.equal(prov.status, 200, JSON.stringify(prov.body));

  // Quien revisa en MI empresa no lo ve.
  const mio = await call("GET", `/suppliers/applications/${id}`,
                         { token: REVISOR.token });
  assert.equal(mio.status, 200, JSON.stringify(mio.body));
  assert.equal(mio.body.proveedor, null,
    "el proveedor de otra empresa no se asoma: ni su nombre ni su código");
  assert.equal(mio.body.ya_procesada, false,
    "y por eso la respuesta se llama `ya_procesada` y no «ya existe»: la " +
    "pregunta que contesta es si EN SU EMPRESA ya se procesó");

  // Y la otra empresa sí lo ve, que es la otra mitad: si no lo viera nadie, el
  // derivado no serviría para nada.
  const suyo = await call("GET", `/suppliers/applications/${id}`,
                          { token: otro.token });
  assert.equal(suyo.body.ya_procesada, true);
  assert.equal(suyo.body.proveedor.legal_name, "Logística Compartida SAS");
});

test("una postulación que no existe responde 404", async () => {
  const r = await call("GET", "/suppliers/applications/999999",
                       { token: REVISOR.token });
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(r.body.error, "NO_ENCONTRADA");
});

test("quien no puede ver postulaciones no las ve", async () => {
  const ajeno = H.seed("post_ajeno", "AGENTE");
  const id = postulacion();

  const lista = await call("GET", "/suppliers/applications", { token: ajeno.token });
  assert.equal(lista.status, 403, JSON.stringify(lista.body));

  const detalle = await call("GET", `/suppliers/applications/${id}`,
                             { token: ajeno.token });
  assert.equal(detalle.status, 403, JSON.stringify(detalle.body),
    "el detalle pide el MISMO permiso que la lista: si pidiera menos, bastaría " +
    "con adivinar un número para leer el expediente de un postulante");
});

});
