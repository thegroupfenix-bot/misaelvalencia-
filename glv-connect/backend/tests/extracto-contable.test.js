"use strict";
// ─── GOS-153 · EL EXTRACTO PARA EL PROGRAMA CONTABLE ────────────────────────
//
// Su respuesta C6: GOS no lleva libro contable, la contabilidad vive en el
// programa contable y GOS produce los datos.
//
// El MAPEO a los campos de ese programa no está, y es a propósito: le pregunté
// dos veces qué programa y qué formato acepta. Lo que sí sale de lo que GOS
// tiene —qué movimientos y con qué campos— no depende de su respuesta.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-extracto";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const ex = require("../services/extractoContable");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const CONTADOR = H.seed("ext_contador", "SUPER_ADMIN");
const ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
              .get(CONTADOR.id).organization_id;
const OTRA = db.prepare("SELECT id FROM organizations WHERE code = 'GLVUS'").get().id;

let n = 0;
function venta({ org = ORG, fecha = "2026-06-15", estado = "ACEPTADA_DIAN" } = {}) {
  return db.prepare(`INSERT INTO fe_documents
    (doc_type, full_number, client_name, client_nit, issue_date, currency,
     subtotal, taxes, withholdings, total, status, organization_id)
    VALUES ('FACTURA_VENTA',?,?,'900123456',?,'COP',1000000,190000,0,1190000,?,?)`)
    .run(`SETP${++n}`, "Cliente Uno", fecha, estado, org).lastInsertRowid;
}

describe("El extracto contable entrega los datos, no un libro", () => {

test("GOS-153: las ventas salen con sus columnas en claro", () => {
  venta();
  const r = ex.ventas({ userId: CONTADOR.id });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.filas.length >= 1);
  assert.deepEqual(r.columnas, ex.COLUMNAS_VENTAS);
  const f = r.filas[0];
  // Nombres en claro, no los de la base: el contador no tiene por qué saber
  // cómo se llaman las columnas internas.
  assert.ok("documento" in f && "nit_cliente" in f && "impuestos" in f);
});

test("GOS-153: un BORRADOR no entra en el extracto", () => {
  // Un documento que todavía no se emitió no es un movimiento, y meterlo le
  // haría registrar al contador algo que puede no llegar a existir.
  venta({ estado: "BORRADOR" });
  const r = ex.ventas({ userId: CONTADOR.id });
  assert.equal(r.filas.some(f => f.estado === "BORRADOR"), false);
});

test("GOS-153: NO salen los movimientos de otra empresa del grupo", () => {
  venta({ org: OTRA });
  const r = ex.ventas({ userId: CONTADOR.id });
  const docs = r.filas.map(f => f.documento);
  const ajenos = db.prepare(
    "SELECT full_number FROM fe_documents WHERE organization_id = ?").all(OTRA)
    .map(x => x.full_number);
  for (const a of ajenos) {
    assert.equal(docs.includes(a), false,
      `el documento ${a} es de otra empresa y salió en el extracto`);
  }
});

test("GOS-153: el periodo acota, y una fecha mal escrita se rechaza", () => {
  venta({ fecha: "2026-01-10" });
  venta({ fecha: "2026-12-20" });
  const r = ex.ventas({ userId: CONTADOR.id, desde: "2026-12-01", hasta: "2026-12-31" });
  assert.equal(r.ok, true);
  assert.equal(r.filas.every(f => f.fecha_emision >= "2026-12-01"), true);

  assert.equal(ex.ventas({ userId: CONTADOR.id, desde: "15/03/2026" }).error,
    "FECHA_INVALIDA");
  assert.equal(ex.ventas({ userId: CONTADOR.id, desde: "2026-12-31",
    hasta: "2026-01-01" }).error, "RANGO_INVERTIDO");
});

test("GOS-153: el archivo DICE que no es un asiento contable", () => {
  // Es lo que impide que alguien trate el extracto como un libro. GOS no tiene
  // plan de cuentas y no me corresponde inventarle uno.
  const r = ex.ventas({ userId: CONTADOR.id });
  assert.match(r.aviso, /NO un asiento contable/);
  assert.match(r.aviso, /no lleva libro/);
  assert.match(r.aviso, /periodo/);
});

test("GOS-153: el extracto de compras AVISA que los importes van en centavos", () => {
  // `supplier_invoices` guarda `*_minor` y `fe_documents` guarda decimales.
  // Convertir sin decirlo haría que la misma columna signifique una cosa en un
  // archivo y otra en el otro, y esa diferencia nadie la ve hasta que una cifra
  // no cuadra.
  const r = ex.compras({ userId: CONTADOR.id });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.aviso, /UNIDADES MENORES/);
  assert.deepEqual(r.columnas, ex.COLUMNAS_COMPRAS);
  assert.ok(r.columnas.includes("constancias_tributarias"),
    "el contador tiene que ver de una qué compras tienen el trámite registrado");
});

test("GOS-153: el CSV se descarga, con BOM y sin fórmulas ejecutables", async () => {
  // Una celda que empieza con `=` la EJECUTA Excel al abrir el archivo. Acá se
  // mide por el camino real: una venta con un nombre de cliente así.
  db.prepare(`INSERT INTO fe_documents
    (doc_type, full_number, client_name, issue_date, currency, subtotal, taxes,
     withholdings, total, status, organization_id)
    VALUES ('FACTURA_VENTA','SETPX','=cmd|calc','2026-06-20','COP',1,0,0,1,
            'ACEPTADA_DIAN',?)`).run(ORG);

  const r = await call("GET", "/extracto-contable/ventas.csv", { token: CONTADOR.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.tipo, /text\/csv/);
  assert.match(r.disposicion, /attachment; filename="ventas-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.equal(r.bytes.slice(0, 3).toString("hex"), "efbbbf", "falta el BOM");
  assert.match(r.texto, /"'=cmd\|calc"/,
    "la celda que Excel ejecutaría tiene que quedar neutralizada");
});

test("GOS-153: la descarga queda en la bitácora con su periodo", async () => {
  // Un extracto se lleva los importes de un periodo completo: quién lo bajó y
  // con qué periodo es justo lo que una revisión pregunta.
  db.prepare("DELETE FROM audit_log WHERE action = 'EXTRACTO_CONTABLE_EXPORTADO'").run();
  await call("GET", "/extracto-contable/compras.csv?desde=2026-01-01&hasta=2026-12-31",
    { token: CONTADOR.token });

  const f = db.prepare(
    `SELECT * FROM audit_log WHERE action = 'EXTRACTO_CONTABLE_EXPORTADO'
      ORDER BY id DESC LIMIT 1`).get();
  assert.ok(f, "la descarga no quedó registrada");
  assert.equal(f.entity, "compras");
  const d = JSON.parse(f.details);
  assert.match(d.periodo, /2026-01-01 a 2026-12-31/);
  assert.equal(f.user_id, CONTADOR.id);
});

test("GOS-153: quien no puede exportar no baja el extracto", async () => {
  const ajeno = H.seed("ext_ajeno", "AGENTE");
  const r = await call("GET", "/extracto-contable/ventas.csv", { token: ajeno.token });
  assert.ok(r.status === 403 || r.status === 401,
    `un agente no debe bajar el extracto contable: respondió ${r.status}`);
});

});

// ─── GOS-154 · LA PANTALLA, PORQUE AFIRMÉ QUE EXISTÍA Y NO EXISTÍA ──────────
//
// En GOS-153 escribí en `docs/PREGUNTAS_ABIERTAS.md` que el extracto era
// «descargable desde la pantalla de facturación». NO LO ERA: no había una sola
// línea de frontend que llamara a esas rutas. Lo encontré al ir a releer lo que
// había afirmado.
//
// Es la tercera vez hoy que cazo esta clase en mi propio trabajo, y la segunda
// en un documento que el dueño usa para decidir. Estas pruebas hacen que la
// frase sea verdadera y que siga siéndolo.

const fsPantalla = require("node:fs");
const pathPantalla = require("node:path");
const PANEL = pathPantalla.join(__dirname, "..", "..", "frontend", "src",
                                "components", "ModulePanels.jsx");
const API = pathPantalla.join(__dirname, "..", "..", "frontend", "src", "api.js");

test("GOS-154: la pantalla de facturación llama a las dos rutas del extracto", () => {
  const panel = fsPantalla.readFileSync(PANEL, "utf8");
  for (const cual of ["ventas", "compras"]) {
    assert.match(panel, new RegExp(`extracto-contable/\\\$\\{cual\\}\\.csv|extracto-contable/${cual}`),
      `la pantalla no baja el extracto de ${cual}`);
  }
  assert.match(panel, /descargarArchivo/,
    "y lo baja con el ayudante de archivos, no con `apiFetch`: un CSV no se " +
    "puede leer con `res.json()`");
});

test("GOS-154: el periodo viaja como lo espera el servidor", () => {
  // Si la pantalla mandara `from`/`to` y el servidor lee `desde`/`hasta`, el
  // filtro se ignoraría EN SILENCIO y el contador bajaría todo el histórico
  // creyendo que bajó un mes. Es el defecto de los campos con otro nombre, del
  // lado de la escritura.
  const panel = fsPantalla.readFileSync(PANEL, "utf8");
  assert.match(panel, /q\.set\("desde"/);
  assert.match(panel, /q\.set\("hasta"/);
});

test("GOS-154: el ayudante de descarga lee BLOB y toma el nombre del servidor", () => {
  const api = fsPantalla.readFileSync(API, "utf8");
  assert.match(api, /res\.blob\(\)/,
    "un CSV se lee como blob: `res.json()` revienta con el archivo adentro");
  assert.match(api, /content-disposition/i,
    "el nombre lo pone el servidor, que ya lo nombra con su fecha: dos sitios " +
    "nombrando el mismo archivo es como empiezan a llamarse distinto");
  assert.match(api, /revokeObjectURL/,
    "y el blob se libera: un extracto de cincuenta mil filas no es pequeño");
});

test("GOS-154: el error del servidor llega al usuario, no un archivo roto", () => {
  // Cuando el servidor rechaza —rango invertido, sin permiso— responde JSON.
  // Bajar un archivo llamado «error» sería la peor forma de avisar.
  const api = fsPantalla.readFileSync(API, "utf8");
  const i = api.indexOf("export async function descargarArchivo");
  const cuerpo = api.slice(i, api.indexOf("export async function apiFetch", i));
  assert.match(cuerpo, /if \(!res\.ok\)/);
  assert.match(cuerpo, /res\.json\(\)/,
    "el error sí se lee como JSON, que es como responde el servidor");
});
