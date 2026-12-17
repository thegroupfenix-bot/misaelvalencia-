"use strict";
// GOS-453 · Una orden «en aprobación» tiene que llegarle a alguien.
//
// ESTO SALIÓ DE BUSCARLE PANTALLA A `POST /authority/requests/:id/submit`.
// Al mirar quién crea una solicitud de autorización encontré que `createRequest`
// la inserta SIEMPRE en estado BORRADOR —está escrito literal en el INSERT— y
// que `pendingFor` exige `r.status = 'EN_CURSO'` para mostrarla. O sea que una
// solicitud en borrador no aparece en la bandeja de NADIE.
//
// Y la orden de servicio llama a `createRequest` y no llama a `submit`: lo
// busqué en el servicio y en la ruta, y no está en ninguno de los dos.
//
// LO QUE ESO SIGNIFICA, SI ES CIERTO: una orden de servicio enviada a
// aprobación pasa a EN_APROBACION, obtiene su `authorization_request_id`, y la
// solicitud se queda en borrador sin llegarle a nadie. La orden no se puede
// editar —el módulo lo impide, con razón— y no la puede aprobar nadie porque
// nadie la ve. Queda atascada, y el control de techo de gasto que el módulo
// cree estar aplicando no enruta a ninguna persona.
//
// POR QUÉ NO LO DABA POR CIERTO: la prueba que ya existe —«con autoridad
// concedida, la orden entra en aprobación»— afirma que la solicitud SE CREA
// (`assert.ok(r.body.authorization_request_id)`), que es justo lo que pasa
// igual si nunca se reparte. Una prueba que comprueba que algo se creó no
// comprueba que haya llegado. Por eso esta mide el REPARTO y no la creación.
//
// LO QUE AFIRMA:
//   1. la orden sí entra en aprobación y sí obtiene su solicitud —el camino
//      feliz existe y no lo estoy acusando de no existir—;
//   2. esa solicitud le aparece a quien tiene la autoridad, en su bandeja;
//   3. y la puede decidir: aprobarla deja la solicitud autorizada.
//
// La 2 es la que importa. Si se pone roja, el control no enruta.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-reparto-453";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const authority = require("../services/authority");

let seq = 0;
function usuario(nombre, rol) {
  const oid = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, oid)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const SOLICITANTE = usuario("rep_solicita", "SUPER_ADMIN");
const APROBADOR   = usuario("rep_aprueba", "SUPER_ADMIN");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/service-orders", require("../routes/service-orders"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    // La autoridad va a nombre del APROBADOR y con alcance concreto: una
    // autoridad «de todo» la rechaza el motor, y con razón. «procurement» es el
    // alcance que la orden usa cuando no tiene centro de costo.
    const g = authority.grantAuthority({
      userId: APROBADOR.id, authorityCode: "APROBADOR_AREA", scope: "procurement",
      limitMinor: 500000000, currency: "COP", grantedBy: SOLICITANTE.id });
    assert.equal(g.ok, true, `no se pudo conceder la autoridad: ${JSON.stringify(g)}`);
    listo();
  });
}));
after(() => server && server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: {
      "Content-Type": "application/json",
      ...(quien ? { Cookie: `glv_token=${quien.token}` } : {}),
    },
    ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
  });
  let json = null;
  try { json = JSON.parse(await res.text()); } catch { /* no es JSON */ }
  return { status: res.status, body: json };
}

const ORDEN = {
  supplier_name: "Cuadrillas del Caribe SAS",
  supplier_tax_id: "890.903.938-8",
  service_category: "CUADRILLA",
  scope: "Cuadrilla de ocho hombres para descargue de 680 sacos en bodega 3",
  price_basis: "TURNO", quantity: 3, unit_price: "450.000", currency: "COP",
};

async function ordenEnAprobacion() {
  const a = await call("POST", "/service-orders", SOLICITANTE, ORDEN);
  assert.equal(a.status, 201, `no se creó la orden: ${JSON.stringify(a.body)}`);
  const r = await call("POST", `/service-orders/${a.body.id}/aprobacion`, SOLICITANTE);
  assert.equal(r.status, 200, `no entró en aprobación: ${JSON.stringify(r.body)}`);
  return r.body;
}

test("la orden entra en aprobación y obtiene su solicitud", async () => {
  const o = await ordenEnAprobacion();
  assert.equal(o.status, "EN_APROBACION");
  assert.ok(o.authorization_request_id,
    "sin solicitud de autorización no hay nada que repartir, y las otras dos " +
    "afirmaciones medirían el vacío.");
});

test("esa solicitud le aparece a quien tiene la autoridad", async () => {
  const o = await ordenEnAprobacion();

  const bandeja = authority.pendingFor(APROBADOR.id);
  const lista = bandeja?.pending ?? bandeja ?? [];
  const mia = lista.filter(p => p.request_id === o.authorization_request_id
                             || p.id === o.authorization_request_id);

  const estado = db.prepare("SELECT status FROM authorization_requests WHERE id = ?")
    .get(o.authorization_request_id)?.status;

  assert.ok(mia.length > 0,
    `la orden quedó EN_APROBACION y su solicitud no le aparece a quien tiene ` +
    `la autoridad. Estado de la solicitud: ${estado}.\n\n` +
    `Si dice BORRADOR, es lo que vine a medir: createRequest inserta siempre ` +
    `en BORRADOR y pendingFor exige EN_CURSO, así que la solicitud no está en ` +
    `la bandeja de nadie. La orden no se puede editar —el módulo lo impide— y ` +
    `no la puede aprobar nadie porque nadie la ve: el techo de gasto no ` +
    `enruta a ninguna persona.`);
});

test("y quien tiene la autoridad la puede decidir", async () => {
  const o = await ordenEnAprobacion();

  const d = authority.decide({ requestId: o.authorization_request_id,
                               userId: APROBADOR.id, approve: true,
                               note: "el monto corresponde al turno contratado" });

  assert.equal(d.ok, true,
    `quien tiene la autoridad no pudo decidir: ${JSON.stringify(d)}. Sin esto, ` +
    `cerrar el reparto dejaría la solicitud visible y aun así indecidible.`);

  const estado = db.prepare("SELECT status FROM authorization_requests WHERE id = ?")
    .get(o.authorization_request_id)?.status;
  assert.ok(["AUTORIZADA", "EN_CURSO"].includes(estado),
    `tras aprobar, la solicitud quedó en ${estado}. Se aceptan las dos porque ` +
    `una cadena de varios pasos sigue EN_CURSO hasta el último, y con un solo ` +
    `paso queda AUTORIZADA: lo que no puede es seguir en BORRADOR.`);
});
