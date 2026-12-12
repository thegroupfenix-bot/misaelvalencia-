"use strict";
// GOS-232 · El documento comercial, visto desde la otra empresa.
//
// LA FUGA ESTABA CONFIRMADA ANTES DE ARREGLARLA
//
// Una versión anterior de esta prueba corrió contra el código sin arreglar y
// dio **seis afirmaciones rojas**: la lista, el detalle abierto por un director
// ajeno, el 404 contra el 403, el «acotar no es apagar», el estampado de la
// empresa al crear y la marca de lo no atribuido.
//
// EL PROBLEMA ERA MÁS PROFUNDO QUE EN OPERACIONES
//
// `documents` NO TENÍA columna de empresa. No era «la columna existe y nadie la
// filtra»: no había con qué filtrar. Y `canAccessDoc` devolvía «sí» a todo rol
// de nivel 70 o más sin mirar la empresa — **el rango no es la frontera**, otra
// vez.
//
// CÓMO SE ATRIBUYÓ LO VIEJO, SIN ADIVINAR
//
// Por su operación cuando la tiene, y si no, por el **agente que lo creó**: una
// persona pertenece a una empresa, así que es una derivación del dato. Medí la
// base antes de decidir: 4 documentos, ninguno con operación, así que el agente
// es el que hace el trabajo.
//
// Y LO QUE NO SE PUDO ATRIBUIR **NO SE ESCONDE**
//
// Un filtro estricto lo haría desaparecer de todas las listas, y eso rompe lo
// que funciona: alguien buscaría un documento que existe y concluiría que se
// perdió. Se ve, se marca y se cuenta en el arranque. Las filas nuevas nacen
// con su empresa, así que el hueco solo puede encoger.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-documentos-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/documents");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'DOB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('DOB', 'Otra del grupo', 'PROPIA')`).run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org, rol = "SUPER_ADMIN") {
  const u = `${nombre}_${++seq}`;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(u, rol, nombre, `${u}@t.glv`, org).lastInsertRowid;
  for (const m of ["sco", "fco", "spa"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(id, m);
  }
  const payload = { id, username: u, role: rol };
  return { ...payload, token: jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("doc_de_a", ORG_A);
const DE_B = usuario("doc_de_b", ORG_B);
// Un director de B: `canAccessDoc` le decía «sí» a cualquier documento.
const DIR_B = usuario("doc_dir_b", ORG_B, "CORPORATE_ADMIN");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/documents", router);
app.use((err, _req, res, _next) => {
  if (!res.headersSent) res.status(500).json({ error: "Error interno del servidor" });
});

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

// El corte es parte de la medición: un manejador sin red deja la petición
// esperando en vez de responder (GOS-230), y una suite que espera es peor que
// una que falla.
async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const BASE = { type: "SCO", client: "Comprador del Golfo", client_country: "DZ",
               destination: "Argel", product: "Urea granulada",
               product_category: "AGRO", price_per_kg: 0.41,
               total_value: 10250000, date: "2027-01-15" };

async function documentoDe(quien) {
  const r = await call("POST", "/documents", quien, BASE);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
}

test("el documento de una empresa no aparece en la lista de la otra", async () => {
  const mio = await documentoDe(DE_A);

  const propia = await call("GET", "/documents", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.some(d => d.id === mio),
    "la dueña lo ve, o esta prueba no estaría midiendo el cruce");

  const ajena = await call("GET", "/documents", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.some(d => d.id === mio),
    "el documento comercial de una empresa del grupo apareció en la lista de " +
    "otra: ahí está el cliente, el destino y el valor total");
});

test("un DIRECTOR de la otra empresa tampoco lo abre por su número", async () => {
  const mio = await documentoDe(DE_A);

  const propia = await call("GET", `/documents/${mio}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));

  const ajena = await call("GET", `/documents/${mio}`, DIR_B);
  assert.equal(ajena.status, 404,
    "un director de otra empresa abrió el documento ajeno: el rango no es la " +
    "frontera. " + JSON.stringify(ajena.body));
  assert.equal(ajena.body?.totalValue, undefined,
    "y no puede venir el valor dentro de una respuesta de rechazo");
});

test("404 y no 403: el número ajeno no se distingue del inexistente", async () => {
  const mio = await documentoDe(DE_A);
  const ajeno = await call("GET", `/documents/${mio}`, DE_B);
  const inexistente = await call("GET", "/documents/SCO-NO-EXISTE-999", DE_B);
  assert.equal(ajeno.status, inexistente.status,
    "si el ajeno respondiera 403 y el inexistente 404, la diferencia ya diría " +
    "que ese documento existe");
});

test("la empresa B no puede CAMBIARLE EL ESTADO al documento de A", async () => {
  const mio = await documentoDe(DE_A);
  const antes = db.prepare("SELECT status FROM documents WHERE id = ?").get(mio).status;

  const r = await call("PATCH", `/documents/${mio}/status`, DIR_B, { status: "Firmado" });
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const despues = db.prepare("SELECT status FROM documents WHERE id = ?").get(mio).status;
  assert.equal(despues, antes,
    "el estado del documento ajeno CAMBIÓ: no alcanza con responder error, la " +
    "escritura no puede haber ocurrido");
});

test("la empresa B no puede eliminar el documento de A", async () => {
  const mio = await documentoDe(DE_A);
  const r = await call("DELETE", `/documents/${mio}`, DIR_B);
  assert.equal(r.status, 404, JSON.stringify(r.body));
  const fila = db.prepare("SELECT deleted FROM documents WHERE id = ?").get(mio);
  assert.ok(!fila.deleted,
    "el documento ajeno quedó marcado como eliminado");
});

test("acotar no es apagar: cada empresa sigue viendo y tocando lo suyo", async () => {
  const deA = await documentoDe(DE_A);
  const deB = await documentoDe(DE_B);

  assert.equal((await call("GET", `/documents/${deA}`, DE_A)).status, 200);
  assert.equal((await call("GET", `/documents/${deB}`, DE_B)).status, 200);

  const listaB = await call("GET", "/documents", DE_B);
  assert.ok(listaB.body.some(d => d.id === deB),
    "la empresa B perdió sus propios documentos: el filtro acota, no apaga");
  assert.ok(!listaB.body.some(d => d.id === deA));

  // Y la dueña sí puede cambiarle el estado al suyo.
  const propio = await call("PATCH", `/documents/${deB}/status`, DE_B, { status: "Firmado" });
  assert.equal(propio.status, 200, JSON.stringify(propio.body));
});

test("el documento nuevo nace con su empresa estampada", async () => {
  const mio = await documentoDe(DE_A);
  const fila = db.prepare("SELECT organization_id FROM documents WHERE id = ?").get(mio);
  assert.equal(fila.organization_id, ORG_A,
    "si la empresa no se estampa al crear, el documento nace sin dueño y " +
    "ninguna lectura puede acotarlo después: eso es lo que dejó la tabla " +
    "entera abierta");
});

test("un documento sin empresa NO se esconde: se ve y se marca", async () => {
  const huerfano = `SCO-SIN-EMPRESA-${Date.now()}`;
  // `destination` y `product` son NOT NULL: el esquema me corrigió la siembra,
  // que es la forma barata de enterarse.
  db.prepare(`INSERT INTO documents
    -- La empresa va en NULO DECLARADO y no omitida: la fila SIN atribuir es el
    -- SUJETO de esta prueba, y la detectora de arneses pide que se diga en vez
    -- de parecer un olvido.
    (id, type, status, client, destination, product, date, agent, total_value,
     organization_id)
    VALUES (?,'SCO','Emitido','Cliente viejo','Argel','Urea','2026-01-01',
            'nadie_de_ninguna',500,NULL)`)
    .run(huerfano);

  const deA = await call("GET", "/documents", DE_A);
  const fila = deA.body.find(d => d.id === huerfano);
  assert.ok(fila,
    "el documento sin empresa desapareció de la lista: esconder lo que no se " +
    "pudo atribuir rompe lo que funciona —alguien buscaría un documento que " +
    "existe y concluiría que se perdió—");
  assert.equal(fila.sin_empresa, true,
    "y tiene que venir MARCADO, o el hueco deja de verse y nunca se cierra");

  // También se ve desde la otra empresa, porque no se sabe de quién es:
  // asignárselo a una sería inventar.
  const deB = await call("GET", "/documents", DE_B);
  assert.ok(deB.body.some(d => d.id === huerfano),
    "mientras no se sepa de quién es, no se le puede atribuir a una empresa");
});

test("las filas viejas quedaron atribuidas por su agente", async () => {
  // La siembra del sistema trae documentos de `agent.rodriguez` y otros, y la
  // migración los atribuye por la empresa de ese agente. Si esto saliera en
  // nulo, la atribución no corrió —o corrió antes de que existieran las
  // columnas de las que depende, que es el error de orden que ya cometí dos
  // veces en este repositorio—.
  const sembrados = db.prepare(`SELECT id, agent, organization_id FROM documents
    WHERE agent IN (SELECT username FROM users) AND id LIKE '%-2026-%'`).all();
  assert.ok(sembrados.length > 0, "hacen falta documentos sembrados para medir esto");
  const sinEmpresa = sembrados.filter(d => d.organization_id == null);
  assert.deepEqual(sinEmpresa, [],
    "quedaron documentos viejos sin empresa aunque su agente SÍ tiene una: " +
    JSON.stringify(sinEmpresa));
});

test("un usuario sin empresa no recibe documentos de nadie", async () => {
  // La empresa va en NULO DECLARADO, no omitida.
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('doc_sin_org','x','SUPER_ADMIN','Sin empresa','dso@t.glv',1,NULL)`)
    .run().lastInsertRowid;
  for (const m of ["sco", "fco", "spa"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(id, m);
  }
  const payload = { id, username: "doc_sin_org", role: "SUPER_ADMIN" };
  const huerfano = { ...payload,
    token: jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" }) };

  const r = await call("GET", "/documents", huerfano);
  assert.equal(r.status, 403,
    "un usuario cuya empresa no se resuelve está mal configurado: falla " +
    "cerrado, como el resto del sistema. " + JSON.stringify(r.body));
});
