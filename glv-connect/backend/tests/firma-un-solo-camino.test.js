"use strict";
// GOS-158 · Dos caminos para firmar, con reglas distintas, y la regla seria
// vivía en el camino que no tiene pantalla.
//
// CÓMO LLEGUÉ ACÁ
//
// Iba a construir la pantalla de `POST /sst/sign`, que estaba en la lista de
// endpoints de escritura sin pantalla. Antes de escribirla fui a ver si la
// firma ya tenía pantalla por otro lado, y sí: `frontend/src/components/
// Firmas.jsx` usa `POST /firmas/firmar`. Los dos llaman a `fm.firmar`.
//
// Son DOS CAMINOS PARA LA MISMA ACCIÓN, y no hacían lo mismo. Si hubiera
// escrito la pantalla sin mirar, hoy habría dos pantallas para firmar, cada
// una con su propio juego de reglas.
//
// LAS TRES DIFERENCIAS
//
// 1 · EL CARGO VERIFICADO EN UN PERMISO DE ALTURAS.
//
//     /sst/sign:       exigeCargoVerificado = b.entity_type === "sst_work_permit"
//     /firmas/firmar:  exigirCargoVerificado = b.exigir_cargo_verificado === true
//
//     La ruta de SST lo IMPONE por tipo de documento. La otra lo recibe del
//     CUERPO, y por omisión es falso. Así que firmar un permiso de trabajo en
//     alturas por la ruta QUE TIENE PANTALLA no exigía cargo verificado, y la
//     guarda que GOS-38 construyó —«en un permiso de alturas la firma es lo
//     único que separa a alguien de subirse a un andamio»— no se aplicaba
//     nunca en la práctica, porque la ruta que la aplica no tiene pantalla.
//
//     Es la clase de defecto que más ha costado en este sistema: una regla
//     escrita en una de dos copias. Y acá con el agravante de que la copia sin
//     la regla es la única que alguien puede usar.
//
// 2 · LA MARCA DE FIRMADO EN LA ENTREGA DE DOTACIÓN.
//
//     `/sst/sign` pone `signed = 1` en `sst_ppe_deliveries`. `/firmas/firmar`
//     no. Una entrega firmada por la pantalla real se quedaba en `signed = 0`,
//     o sea, con la firma registrada y la entrega diciendo que nadie firmó.
//
// 3 · EL NOMBRE EN LA BITÁCORA: `SST_SIGN` contra `FIRMA_REGISTRADA`. Quien
//     audita filtrando por uno no ve las del otro.
//
// EL ARREGLO ES PONER LA REGLA EN EL SERVICIO, NO EN LAS RUTAS
//
// La disciplina de cargo verificado es una propiedad DEL TIPO DE DOCUMENTO, no
// de la ruta por la que entró la petición. Lo mismo la marca de firmado. Las
// dos se mudan a `fm.firmar`, que es el único sitio por el que pasan las dos
// rutas, y entonces ninguna ruta puede diferir de la otra.
//
// El indicador del cuerpo se conserva, pero SOLO PUEDE APRETAR: un tipo que la
// disciplina no exige puede pedirla, y uno que la exige no puede quitarla. Un
// indicador que puede aflojar una regla es la regla que no existe.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-un-solo-camino";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const fm = require("../services/firmas");

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

let n = 0;
// Un usuario con cargo que el sistema NO reconoce para firmar: es el caso de la
// guarda. `position` libre, sin autoridad declarada.
function usuario({ cargo = null, rol = "AGENTE" } = {}) {
  const u = `usc_${++n}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,position)
    VALUES (?,'x',?,?,?,1,?,?)`)
    .run(u, rol, `Persona ${n}`, `${u}@t.glv`, ORG, cargo).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'sst')")
    .run(id);
  const quien = { id, username: u, role: rol };
  return { ...quien, name: `Persona ${n}`,
           token: jwt.sign(quien, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

let p = 0;
const permiso = () => db.prepare(`INSERT INTO sst_work_permits
    (permit_number, permit_type, task, valid_from, valid_until, status, organization_id)
  VALUES (?, 'ALTURAS', 'Soldadura en andamio', '2026-01-01', '2026-12-31', 'ABIERTO', ?)`)
  .run(`PT-USC-${++p}`, ORG).lastInsertRowid;

let e = 0;
const entrega = () => db.prepare(`INSERT INTO sst_ppe_deliveries
    (delivery_code, person_name, person_document, items_json, organization_id)
  VALUES (?, 'Trabajador', '123', '[]', ?)`)
  .run(`EPP-USC-${++e}`, ORG).lastInsertRowid;

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/firmas", require("../routes/firmas"));
app.use("/sst", require("../routes/sst"));

let server, base;
test("arranca el servidor", () => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));

async function call(ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: JSON.stringify(cuerpo ?? {}),
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// La reautenticación la anota el SERVIDOR por su propia ruta, como lo hace la
// pantalla: pasarla por el cuerpo era el agujero que GOS-38 cerró.
const autenticar = (quien) => fm.registrarReauth(quien.id, {});

test("un permiso de alturas exige cargo verificado por LAS DOS rutas", async () => {
  // El defecto: por `/firmas/firmar`, sin el indicador en el cuerpo, pasaba.
  const quien = usuario({ cargo: "Auxiliar de patio" });
  const id = permiso();
  autenticar(quien);

  const r = await call("/firmas/firmar", quien, {
    entity_type: "sst_work_permit", entity_id: id,
    cargo: "SUPERVISOR DE ALTURAS", document_hash: "h",
  });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(String(r.body?.error || ""), /CARGO/,
    "la guarda del permiso de alturas no puede depender de un indicador del cuerpo");
});

test("y el indicador del cuerpo NO puede aflojarla", async () => {
  // Mandarlo en falso a propósito: es lo que haría un cliente viejo, y es la
  // forma en que una regla se vuelve opcional sin que nadie lo decida.
  const quien = usuario({ cargo: "Auxiliar de patio" });
  const id = permiso();
  autenticar(quien);

  const r = await call("/firmas/firmar", quien, {
    entity_type: "sst_work_permit", entity_id: id,
    cargo: "SUPERVISOR DE ALTURAS", document_hash: "h",
    exigir_cargo_verificado: false,
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

test("el indicador del cuerpo SÍ puede apretar donde la disciplina no exige",
     async () => {
  // La asimetría a propósito: una pantalla puede pedir más rigor del que el
  // tipo exige. Lo que no puede es pedir menos.
  const quien = usuario({ cargo: "Auxiliar de patio" });
  const id = entrega();
  autenticar(quien);

  const flojo = await call("/firmas/firmar", quien, {
    entity_type: "sst_ppe_delivery", entity_id: id,
    cargo: "Trabajador", document_hash: "h",
  });
  assert.equal(flojo.status, 201, JSON.stringify(flojo.body));

  const otra = entrega();
  autenticar(quien);
  const estricto = await call("/firmas/firmar", quien, {
    entity_type: "sst_ppe_delivery", entity_id: otra,
    cargo: "JEFE DE AREA", document_hash: "h",
    exigir_cargo_verificado: true,
  });
  assert.equal(estricto.status, 400, JSON.stringify(estricto.body));
});

test("la entrega de dotación queda marcada como firmada por las dos rutas",
     async () => {
  // El defecto 2: `/firmas/firmar` registraba la firma y dejaba la entrega en
  // `signed = 0`, así que la entrega decía que nadie la firmó.
  const quien = usuario({ cargo: "Trabajador" });
  const porFirmas = entrega();
  autenticar(quien);
  const a = await call("/firmas/firmar", quien, {
    entity_type: "sst_ppe_delivery", entity_id: porFirmas,
    cargo: "Trabajador", document_hash: "h" });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(db.prepare("SELECT signed FROM sst_ppe_deliveries WHERE id = ?")
    .get(porFirmas).signed, 1,
    "firmar por /firmas/firmar tiene que marcar la entrega, igual que /sst/sign");

  const porSst = entrega();
  autenticar(quien);
  const b = await call("/sst/sign", quien, {
    entity_type: "sst_ppe_delivery", entity_id: porSst,
    signer_role: "Trabajador", document_hash: "h" });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(db.prepare("SELECT signed FROM sst_ppe_deliveries WHERE id = ?")
    .get(porSst).signed, 1);
});

test("las dos rutas rechazan lo mismo con el mismo motivo", async () => {
  // La prueba que impide que las dos vuelvan a separarse: mismo cuerpo, mismo
  // veredicto. No compara el código HTTP —una contesta 400 y la otra 200 con
  // `ok:false`, y eso es una diferencia de forma vieja que no voy a cambiar
  // sin saber quién depende de ella— sino el MOTIVO.
  const quien = usuario({ cargo: "Auxiliar de patio" });
  autenticar(quien);
  const a = await call("/firmas/firmar", quien, {
    entity_type: "sst_work_permit", entity_id: permiso(),
    cargo: "SUPERVISOR DE ALTURAS", document_hash: "h" });
  autenticar(quien);
  const b = await call("/sst/sign", quien, {
    entity_type: "sst_work_permit", entity_id: permiso(),
    signer_role: "SUPERVISOR DE ALTURAS", document_hash: "h" });

  assert.equal(a.body?.error, b.body?.error,
    `las dos rutas tienen que dar el mismo motivo: ` +
    `/firmas/firmar dijo ${a.body?.error} y /sst/sign dijo ${b.body?.error}`);
});

test("cierra el servidor", () => new Promise(listo => server.close(listo)));
