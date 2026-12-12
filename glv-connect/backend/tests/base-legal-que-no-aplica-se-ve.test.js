"use strict";
// GOS-309 · El aviso de que la base legal no aplica no llegaba a la pantalla.
//
// DE DÓNDE SALIÓ
//
// Barrido de las siete tablas que no aparecían por nombre en ninguna prueba.
// `doc_template_overrides` resultó estar bien construida —se lee acotada, la
// excepción hereda lo que no declara, y el servicio calcula si la base legal de
// la plantilla aplica a la empresa que emite—. El hueco estaba después:
//
//   plantilla_origen · aviso_base_legal · base_legal_aplica · override_id
//   pais_entidad
//
// Los CINCO campos se calculan, la ruta los devuelve, y NINGUNA pantalla los
// lee. El panel muestra el nombre de la plantilla y «exige firma», nada más.
//
// LO QUE PESA, MEDIDO
//
// Con las tres empresas del grupo tal como están hoy —GLV en Colombia, GLVUS en
// Estados Unidos, GLVBR en Brasil— y las 14 plantillas activas:
//
//   GLV   (CO): 0 de 14 con base legal que no le aplica
//   GLVUS (US): 4 de 14
//   GLVBR (BR): 4 de 14
//
// O sea que quien emite desde Miami o desde Brasil tiene cuatro soportes cuya
// base legal es colombiana, y el sistema **lo sabe y no lo dice**. El papel se
// emite igual y parece respaldado por una norma que no rige donde se emitió —y
// eso se descubre el día del reclamo, que es el único día en que ya no se puede
// arreglar.
//
// Es el mismo defecto que GOS-305 cerró en el aviso de régimen de facturación:
// un servicio que avisa, una ruta que lo devuelve, y nadie que lo muestre.
//
// POR QUÉ TAMBIÉN `plantilla_origen`
//
// Sin él, quien registra la plantilla de su empresa no puede saber si quedó
// aplicada. Es la misma clase de defecto que GOS-92: una palanca configurable
// que no se puede comprobar es una palanca que nadie sabe si está puesta.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-base-legal";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const ds = require("../services/documentSupport");
const router = require("../routes/doc-support");

const PANEL = path.join(__dirname, "..", "..", "frontend", "src",
                        "components", "ModulePanels.jsx");

function orgDe(code) {
  return db.prepare("SELECT id, country FROM organizations WHERE code = ?").get(code);
}

let seq = 0;
function usuario(org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`basel_${++seq}`, `Base ${seq}`, `basel${seq}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'doc_support')")
    .run(id);
  const u = { id, username: `basel_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/doc-support", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function plantillasDe(quien) {
  const res = await fetch(`${base}/doc-support/templates`, {
    headers: { Cookie: `glv_token=${quien.token}` } });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// ─── 1 · El servicio avisa, y avisa SOLO donde corresponde ──────────────────

test("el servicio marca la base legal ajena, y no la propia", () => {
  const co = ds.listTemplates(orgDe("GLV").id);
  const br = ds.listTemplates(orgDe("GLVBR").id);

  assert.ok(co.length >= 10, `se esperaban las plantillas activas, salieron ${co.length}`);

  const malasCO = co.filter(t => t.base_legal_aplica === false);
  const malasBR = br.filter(t => t.base_legal_aplica === false);

  // La empresa colombiana no debe tener NINGUNA: un aviso que salta siempre se
  // aprende a ignorar, y esta mitad es la que lo vuelve una medición.
  assert.deepEqual(malasCO.map(t => t.doc_kind), [],
    "la empresa colombiana salió con base legal que no le aplica, así que el " +
    "aviso no está distinguiendo nada");
  assert.ok(malasBR.length > 0,
    "ninguna plantilla quedó marcada para la empresa brasileña, así que esta " +
    "prueba no mide el aviso");
  for (const t of malasBR) {
    assert.ok(t.aviso_base_legal, `${t.doc_kind} quedó marcada sin decir por qué`);
    assert.match(t.aviso_base_legal, /NO le aplica/);
  }
});

test("cada plantilla dice si viene de la general o de la entidad", () => {
  // GOS-92 en otra forma: una palanca configurable que no se puede comprobar es
  // una palanca que nadie sabe si está puesta.
  const br = orgDe("GLVBR").id;
  const antes = ds.listTemplates(br);
  const kind = antes[0].doc_kind;
  assert.equal(antes.find(t => t.doc_kind === kind).plantilla_origen, "GENERAL");

  const r = ds.registrarPlantillaDeEntidad({
    docKind: kind, organizationId: br,
    cambios: { name: "Nombre de la entidad brasileña" } });
  assert.ok(r.ok, JSON.stringify(r));

  const t = ds.listTemplates(br).find(x => x.doc_kind === kind);
  assert.equal(t.plantilla_origen, "ENTIDAD");
  assert.equal(t.override_id, r.id);
  assert.equal(t.name, "Nombre de la entidad brasileña");
});

// ─── 2 · La ruta lo devuelve ────────────────────────────────────────────────

test("la ruta devuelve el aviso y el origen, no solo el nombre", async () => {
  const quien = usuario(orgDe("GLVUS").id);
  const r = await plantillasDe(quien);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ts = r.body.templates;
  assert.ok(Array.isArray(ts) && ts.length > 0, "la ruta no devolvió plantillas");

  for (const t of ts) {
    assert.ok("plantilla_origen" in t, `${t.doc_kind} sin plantilla_origen`);
    assert.ok("base_legal_aplica" in t, `${t.doc_kind} sin base_legal_aplica`);
    assert.ok("pais_entidad" in t, `${t.doc_kind} sin pais_entidad`);
  }
  const malas = ts.filter(t => t.base_legal_aplica === false);
  assert.ok(malas.length > 0 && malas.every(t => t.aviso_base_legal),
    "la empresa de Miami no recibió el aviso por la ruta");
});

// ─── 3 · Y LLEGA A LA PANTALLA ──────────────────────────────────────────────

// LOS COMENTARIOS SE QUITAN ANTES DE BUSCAR, y no es un detalle: la primera
// versión de esta prueba buscaba el nombre del campo en el archivo entero, así
// que el COMENTARIO que explica el arreglo la satisfacía sola. Lo descubrí
// saboteando el único sitio donde el aviso se pinta y viendo que seguía verde.
// Es la cuarta vez en esta sesión que un comentario mío satisface a un detector
// mío.
function panelSinComentarios() {
  const s = fs.readFileSync(PANEL, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

test("la pantalla lee el aviso, el origen y el país de la entidad", () => {
  const panel = fs.readFileSync(PANEL, "utf8");
  // Premisa: que sea ESTE panel el que pide las plantillas. Sin esto, lo de
  // abajo pasaría leyendo un archivo que no tiene nada que ver.
  assert.match(panel, /useDatos\("\/doc-support\/templates"\)/,
    "este panel ya no es el que pide las plantillas");

  const codigo = panelSinComentarios();
  for (const campo of ["base_legal_aplica", "aviso_base_legal",
                       "plantilla_origen", "pais_entidad"]) {
    assert.ok(codigo.includes(campo),
      `la ruta devuelve «${campo}» y la pantalla no lo lee: el sistema sabe ` +
      `que la base legal no aplica y no se lo dice a nadie`);
  }
});

test("el aviso se pinta en los DOS sitios, no en uno", () => {
  // La tarjeta de arriba las lista todas; el renglón bajo el selector es para
  // quien YA eligió una y no debería tener que volver a buscarla en la lista.
  // Sin esta prueba, borrar uno de los dos deja el otro y nada avisa — lo
  // comprobé saboteando, y la prueba anterior siguió verde.
  const codigo = panelSinComentarios();
  assert.match(codigo, /cols=\{\[[\s\S]*?\["aviso_base_legal"/,
    "la tarjeta dejó de listar el aviso de cada plantilla");
  assert.match(codigo, /\{t\.aviso_base_legal\}/,
    "el renglón bajo el selector dejó de mostrar el aviso de la plantilla " +
    "elegida, así que quien ya eligió una no se entera");
});

test("la palabra del aviso es la misma en el servicio, la ruta y la pantalla", () => {
  // Tres pruebas que miran cada punta por separado pasan aunque el nombre no
  // coincida entre ellas, y ése es exactamente el defecto que ya costó una
  // pantalla con el botón de emitir invisible.
  const servicio = fs.readFileSync(path.join(__dirname, "..", "services",
    "documentSupport.js"), "utf8");
  const panel = fs.readFileSync(PANEL, "utf8");
  for (const campo of ["aviso_base_legal", "base_legal_aplica", "plantilla_origen"]) {
    assert.ok(servicio.includes(campo), `el servicio no nombra «${campo}»`);
    assert.ok(panel.includes(campo), `la pantalla no nombra «${campo}»`);
  }
});
