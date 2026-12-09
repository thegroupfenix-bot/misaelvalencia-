"use strict";
// ─── GOS-137 · LA GENERALIZACIÓN QUE GOS-96 DEJÓ ANOTADA ────────────────────
//
// POR QUÉ EXISTE: LA TERCERA VEZ DEL MISMO DEFECTO
//
// GOS-96 encontró una pantalla que leía `status` donde la API devuelve
// `lifecycle_status`: el botón de emitir no aparecía NUNCA. Dejó una prueba
// para UNA pantalla y escribió que la versión general «es lo que de verdad hace
// falta y es un trabajo aparte».
//
// Hoy apareció la tercera: la tabla «Anticipos por transportadora» de
// `ModulePanels.jsx` leía `carrier_nit`, `carrier_name`, `advance_total`,
// `settled_total` y `balance`, y la API devolvía `carrier`, `total`, `settled`
// y `pending`. CINCO columnas en blanco, entre ellas el saldo —la cifra con la
// que alguien le cobra a un transportador— y la tabla parecía funcionar porque
// la columna del conteo sí coincidía de nombre.
//
// Un nombre de campo equivocado no produce error, ni excepción, ni registro:
// en JavaScript da `undefined`, y una columna vacía se parece lo bastante a
// «todavía no hay datos» como para que nadie sospeche.
//
// CÓMO FUNCIONA, Y QUÉ NO PRETENDE
//
// Las tablas de `ModulePanels.jsx` tienen una forma legible por máquina:
//
//   <Lista filas={<ident>.datos?.<clave>} cols={[["campo", "Título"], ...]} />
//
// y el identificador viene de un `const <ident> = useDatos("<ruta>")`. Con eso
// se resuelve qué ruta alimenta cada tabla, se llama de verdad y se comprueba
// que cada campo exista en la respuesta.
//
// LO QUE NO CUBRE, DICHO EN VOZ ALTA PARA QUE NO PAREZCA MÁS DE LO QUE ES:
//
//   · solo `ModulePanels.jsx`, que es donde vivió el defecto de hoy;
//   · solo las tablas cuya ruta es literal: las que la arman con `${...}`
//     quedan fuera y se CUENTAN, para que el hueco se vea;
//   · una colección vacía no puede demostrar que un campo exista, así que esas
//     tablas se saltan y también se cuentan. Saltarlas en silencio sería la
//     clase de prueba que aprueba todo.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-tablas-campos";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const ADMIN = H.seed("tablas_admin", "SUPER_ADMIN");
before(() => sembrarLoQueFalta());

const PANEL = path.join(__dirname, "..", "..", "frontend", "src",
                        "components", "ModulePanels.jsx");

// ─── GOS-139 · SE SIEMBRA UNA FILA POR TABLA QUE ESTABA VACÍA ───────────────
//
// La primera versión de esta prueba SALTABA siete tablas, seis de ellas por
// «sin filas»: una colección vacía no puede demostrar que un campo exista.
// Saltarlas estaba bien dicho —se contaban y se imprimían— pero seis de trece
// sin comprobar es la mitad del panel, y el defecto que esta prueba persigue
// es invisible justo donde no hay datos.
//
// Así que se siembran. Una fila mínima por tabla, con las columnas obligatorias
// de verdad: un arnés que siembra menos de lo que el esquema exige es la clase
// de defecto que este repositorio ya pagó siete veces.
function sembrarLoQueFalta() {
  const db = H.db;
  const org = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;

  // Planta de exportación de carne.
  //
  // `scheme_code` es llave foránea a `export_cert_schemes`, así que el esquema
  // tiene que ser uno REAL: mi primera versión puso «INVIMA», que no está en el
  // catálogo, y el gancho de siembra murió con FOREIGN KEY constraint failed. La
  // prueba no falló: quedó CANCELADA, que es más difícil de leer.
  db.prepare(`INSERT OR IGNORE INTO plant_registrations
    (plant_code, scheme_code, plant_name, destination_country, registration_number, status)
    VALUES ('P-TBL','CERT_SANITARIO','Planta de prueba','CO','REG-1','VIGENTE')`).run();

  // Resolución de la DIAN, por el ayudante compartido: con empresa titular,
  // como nace en producción (GOS-133).
  const { sembrarResolucion } = require("./helpers/resolucion");
  sembrarResolucion(db, { prefijo: "TBL", desde: 1, hasta: 100 });

  // Documento del sistema de gestión.
  db.prepare(`INSERT OR IGNORE INTO mg_documents (code, title, doc_type)
    VALUES ('DOC-TBL','Documento de prueba','PROCEDIMIENTO')`).run();

  // Plan anual de SST.
  db.prepare(`INSERT OR IGNORE INTO sst_annual_plans (year, status, organization_id)
    VALUES (2026,'BORRADOR',?)`).run(org);

  // Anticipo de flete con su despacho, para que el consolidado por
  // transportadora tenga una fila (y lleve su moneda, GOS-137).
  const d = db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, driver_name, client_name,
     product, cargo_measure, planned_kg, net_kg, freight_currency, organization_id)
    VALUES ('DSP-TBL','CREADO','Transportes Tabla','TBL100','Luis','Cliente',
            'Urea','PESO',32000,31400,'COP',?)`).run(org).lastInsertRowid;
  db.prepare(`INSERT INTO ct_advances
    (advance_code, dispatch_id, carrier_name, freight_value, advance_value,
     currency, organization_id)
    VALUES ('ANT-TBL',?,'Transportes Tabla',1000000,400000,'COP',?)`).run(d, org);

  // Una autoridad del eje TEMIS para el usuario de la prueba.
  db.prepare(`INSERT OR IGNORE INTO user_authorities
    (user_id, authority_code, scope, limit_minor, limit_currency, valid_from, valid_until)
    VALUES (?,'APROBADOR_AREA','*',500000000,'COP','2020-01-01','2099-12-31')`)
    .run(ADMIN.id);
}

// Los comentarios se BLANQUEAN y no se borran: este repositorio ya pagó seis
// veces el corrimiento de líneas, y además el panel CITA nombres de campo en
// los comentarios que explican defectos viejos.
function sinComentarios(fuente) {
  return fuente.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function tablasDelPanel() {
  const fuente = sinComentarios(fs.readFileSync(PANEL, "utf8"));
  const rutaDe = new Map();
  for (const m of fuente.matchAll(/const\s+(\w+)\s*=\s*useDatos\(\s*[`"']([^`"'),]+)/g)) {
    rutaDe.set(m[1], m[2]);
  }

  const tablas = [];
  for (const m of fuente.matchAll(/<Lista\s+filas=\{([^}]+)\}\s*cols=\{\[([\s\S]*?)\]\}/g)) {
    const fuenteDatos = /(\w+)\.datos\?\.(\w+)/.exec(m[1]);
    if (!fuenteDatos) continue;
    const [, ident, clave] = fuenteDatos;
    if (!rutaDe.has(ident)) continue;
    const campos = [...m[2].matchAll(/\[\s*"([a-z_][a-z0-9_]*)"\s*,/g)].map(x => x[1]);
    if (!campos.length) continue;
    tablas.push({ ruta: rutaDe.get(ident), clave, campos: [...new Set(campos)] });
  }
  return tablas;
}

describe("Las tablas del panel leen campos que la API devuelve", () => {

test("la extracción reconoce la forma del archivo", () => {
  // El piso de todo lo demás. Si el panel cambia de forma y la extracción deja
  // de encontrar tablas, la comprobación de abajo pasaría vacía y aprobaría
  // todo: es la tercera prueba vacua que este proyecto habría tenido.
  const tablas = tablasDelPanel();
  assert.ok(tablas.length >= 10,
    `solo se resolvieron ${tablas.length} tablas del panel. Si la forma del ` +
    `archivo cambió, hay que arreglar la extracción antes de creerle a esta prueba.`);
});

test("cada campo que una tabla lee existe en la respuesta de SU ruta", async () => {
  const tablas = tablasDelPanel();
  const faltantes = [];
  const saltadas = [];
  let comprobadas = 0;

  for (const t of tablas) {
    if (t.ruta.includes("${")) { saltadas.push(`${t.ruta} (ruta armada)`); continue; }
    const r = await call("GET", t.ruta, { token: ADMIN.token });
    if (r.status !== 200) { saltadas.push(`${t.ruta} (HTTP ${r.status})`); continue; }
    const filas = r.body?.[t.clave];
    if (!Array.isArray(filas) || !filas.length) {
      saltadas.push(`${t.ruta} -> ${t.clave} (sin filas)`);
      continue;
    }
    comprobadas++;
    for (const campo of t.campos) {
      // `in` y no una comparación de valor: un campo presente con valor nulo SÍ
      // existe, y exigirle valor convertiría «este dato no aplica» en defecto.
      if (!filas.some(f => f && Object.prototype.hasOwnProperty.call(f, campo))) {
        faltantes.push(`${t.ruta} -> ${t.clave}: la tabla lee «${campo}» y la ` +
                       `respuesta no lo trae`);
      }
    }
  }

  // Se imprime SIEMPRE lo que se saltó, no solo cuando algo falla: una lista de
  // saltos que solo aparece en el fallo es una lista que nadie lee el día que
  // todo pasa, y el hueco crece en silencio.
  if (saltadas.length) console.log(`[saltadas ${saltadas.length}] ${saltadas.join(" | ")}`);

  // GOS-139 · El piso sube a 12 de 13: con la siembra, lo único que se salta es
  // la tabla cuya ruta se arma con `${...}`. Dejarlo en 5 permitiría que la
  // siembra se rompiera y la prueba siguiera pasando con la mitad del panel sin
  // comprobar, que es el estado del que acabo de salir.
  assert.ok(comprobadas >= 12,
    `solo se comprobaron ${comprobadas} tablas de ${tablas.length}; el resto se ` +
    `saltó:\n  ${saltadas.join("\n  ")}\n\nCon tan pocas, esta prueba no está ` +
    `midiendo lo que dice medir.`);

  assert.deepEqual(faltantes, [],
    "Estas tablas del panel leen campos que su API no devuelve, así que esas " +
    "columnas salen EN BLANCO sin error ni registro:\n  " + faltantes.join("\n  ") +
    "\n\nEs el defecto de GOS-96 y el de los anticipos por transportadora: " +
    "una columna vacía se parece a «todavía no hay datos» y nadie sospecha." +
    `\n\n(Se saltaron ${saltadas.length}: ${saltadas.join("; ")})`);
});

});
