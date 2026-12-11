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

// ─── GOS-145 · SE BARREN TODAS LAS PANTALLAS, NO SOLO EL PANEL GRANDE ───────
//
// La primera versión miraba solo `ModulePanels.jsx`, que es donde vivía el
// defecto del día. Lo medí entonces y las demás pantallas no tenían ninguna
// tabla con ruta resoluble, así que ampliar no habría agregado nada.
//
// Ya no es cierto: la pantalla de respaldos de GOS-144 tiene una. Y la escribí
// de forma que la detectora la alcance —`lista.datos?.backups`, que es la forma
// de las otras doce— en vez de ensanchar la detectora para que la viera.
const PANELES = (() => {
  const dir = path.join(__dirname, "..", "..", "frontend", "src", "components");
  return fs.readdirSync(dir).filter(f => f.endsWith(".jsx")).map(f => path.join(dir, f));
})();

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

function tablasDelPanel(archivo = PANEL) {
  const fuente = sinComentarios(fs.readFileSync(archivo, "utf8"));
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
    tablas.push({ ruta: rutaDe.get(ident), clave, campos: [...new Set(campos)],
                  archivo: path.basename(archivo) });
  }
  return tablas;
}

// Todas las pantallas, no solo el panel grande.
function todasLasTablas() {
  return PANELES.flatMap(a => tablasDelPanel(a));
}

describe("Las tablas del panel leen campos que la API devuelve", () => {

test("la extracción reconoce la forma del archivo", () => {
  // El piso de todo lo demás. Si el panel cambia de forma y la extracción deja
  // de encontrar tablas, la comprobación de abajo pasaría vacía y aprobaría
  // todo: es la tercera prueba vacua que este proyecto habría tenido.
  const tablas = todasLasTablas();
  assert.ok(tablas.length >= 13,
    `solo se resolvieron ${tablas.length} tablas del panel. Si la forma del ` +
    `archivo cambió, hay que arreglar la extracción antes de creerle a esta prueba.`);
});

test("cada campo que una tabla lee existe en la respuesta de SU ruta", async () => {
  const tablas = todasLasTablas();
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
        faltantes.push(`${t.archivo}: ${t.ruta} -> ${t.clave}: la tabla lee ` +
                       `«${campo}» y la respuesta no lo trae`);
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
  // ─── GOS-145 · LOS SALTOS SE NOMBRAN, NO SE CUENTAN ───────────────────────
  //
  // Un piso por CANTIDAD deja entrar un salto nuevo gratis: si mañana una tabla
  // deja de comprobarse y otra empieza, el número no se mueve y nadie se
  // entera. La lista por NOMBRE no: el salto nuevo aparece señalado.
  //
  // Es la misma razón por la que los demás trinquetes de este repositorio son
  // listas y no números.
  const SALTOS_CONOCIDOS = [
    // La ruta se arma con un ternario, así que no se puede llamar sin inventarle
    // un valor a la especie.
    "/meat-export/catalog${especie ?  (ruta armada)",
    // No hay respaldos en el entorno de pruebas: el almacenamiento remoto no
    // está configurado, así que `listBackups()` devuelve vacío. Sembrar uno
    // pediría sustituir el almacenamiento acá, y entonces esta detectora
    // dependería de mi doble en lugar de del sistema.
    "/backup/list -> backups (sin filas)",
    // GOS-223 · La lista de períodos nace VACÍA y eso es correcto: un mes que
    // no está en la tabla está abierto, porque cerrar es el acto explícito y
    // abrir es el estado natural. Sembrar un período cerrado para que esta
    // detectora tenga filas haría que la suite dependa de un mes cerrado que
    // nadie pidió, y el cierre tiene su propia prueba de conducta en
    // `tests/libro-contable.test.js`.
    "/accounting/periods -> periodos (sin filas)",
    // GOS-224 · La lista de cuentas bancarias nace vacía, y crear una exige
    // antes una cuenta del catálogo imputable: sembrar las dos acá haría que
    // esta detectora dependa de un catálogo de prueba en vez del sistema. La
    // conducta está medida en `tests/conciliacion-bancaria.test.js`.
    "/bank-reconciliation/bank-accounts -> cuentas (sin filas)",
  ];
  assert.deepEqual(saltadas.sort(), [...SALTOS_CONOCIDOS].sort(),
    "La lista de tablas que esta prueba NO comprueba cambió.\n" +
    "Si apareció una nueva: esa tabla dejó de estar vigilada y hay que ver por " +
    "qué —lo más probable es que su ruta responda mal o su colección esté " +
    "vacía—.\nSi desapareció una: quítela de SALTOS_CONOCIDOS.");

  assert.ok(comprobadas >= 12,
    `solo se comprobaron ${comprobadas} tablas de ${tablas.length}, y el piso ` +
    `es 12. Si bajó, la siembra se rompió.`);

  assert.deepEqual(faltantes, [],
    "Estas tablas del panel leen campos que su API no devuelve, así que esas " +
    "columnas salen EN BLANCO sin error ni registro:\n  " + faltantes.join("\n  ") +
    "\n\nEs el defecto de GOS-96 y el de los anticipos por transportadora: " +
    "una columna vacía se parece a «todavía no hay datos» y nadie sospecha." +
    `\n\n(Se saltaron ${saltadas.length}: ${saltadas.join("; ")})`);
});

});

// ─── GOS-140 · Y LAS VISTAS DE DETALLE, QUE ES DONDE VIVIÓ EL DEFECTO ───────
//
// GOS-96 encontró el defecto en una vista de DETALLE: `DocumentosComerciales`
// leía `status` donde la API devuelve `lifecycle_status`, y el botón de emitir
// no aparecía NUNCA. Dejó una prueba para esa pantalla.
//
// Las tablas ya están cubiertas —cinco columnas en blanco encontradas—, y
// faltaban las dos vistas de detalle del panel. Son solo dos, así que se
// enumeran en vez de inventar una extracción general: enumerar dos cosas que
// existen es más honesto que una maquinaria que parece cubrir todo.
//
// LOS CAMPOS SE EXTRAEN DEL ARCHIVO, NO SE COPIAN ACÁ. Una lista a mano se
// desfasa el día que alguien agrega un campo a la pantalla, y entonces la
// prueba defiende la lista y no la pantalla. Es la lección del detector que
// comparaba el código contra una copia del código.
const DETALLES = [
  { componente: "FeDocumento", objeto: "doc", clave: "document",
    ruta: (id) => `/einvoicing/${id}`,
    // Lo que la pantalla construye o recibe por otra vía.
    propios: new Set([]) },
  { componente: "CtDespacho", objeto: "x", clave: "dispatch",
    ruta: (id) => `/control-tower/dispatches/${id}`,
    propios: new Set([]) },
];

// ─── UN ANCLA DE UNA LETRA NO ES UN ANCLA, Y ME COSTÓ TRES HALLAZGOS FALSOS ──
//
// La primera versión de esta comprobación acusó a `CtDespacho` de leer tres
// campos que la ruta no devuelve: `terminado`, `dias_sin_movimiento` y
// `port_code`.
//
// LOS TRES ERAN FALSOS. El objeto del detalle se llama `x`, y `x` es también el
// parámetro de `lista.filter(x => ...)` y `lista.map(x => ...)` en el mismo
// componente: los tres campos salen del LISTADO, que sí los devuelve —lo
// comprobé en `routes/control-tower.js`—. Mi expresión no distinguía dos
// variables con el mismo nombre.
//
// Un detector que acusa en falso se desactiva en una semana, así que la regla
// se estrecha en vez de ensancharse: si el nombre del objeto se usa TAMBIÉN
// como parámetro de una función flecha en ese componente, el ancla es ambigua y
// la vista se SALTA, contada y con el motivo. Saltar y decirlo es honesto;
// acusar en falso no.
//
// Lo que queda sin comprobar queda dicho: `CtDespacho` lee su detalle con una
// variable de una letra, así que su vista no está cubierta. Cubrirla pide
// renombrar esa variable en la pantalla, y tocar la pantalla para que una
// prueba sea más fácil es al revés de como debe ser.
function anclaAmbigua(componente, objeto) {
  const fuente = sinComentarios(fs.readFileSync(PANEL, "utf8"));
  const i = fuente.indexOf(`function ${componente}`);
  if (i === -1) return false;
  const j = fuente.indexOf("\nfunction ", i + 10);
  const cuerpo = fuente.slice(i, j === -1 ? undefined : j);
  return new RegExp(`\\(?\\s*${objeto}\\s*(?:,[^)]*)?\\)?\\s*=>`).test(cuerpo);
}

function camposDeDetalle(componente, objeto) {
  const fuente = sinComentarios(fs.readFileSync(PANEL, "utf8"));
  const i = fuente.indexOf(`function ${componente}`);
  assert.notEqual(i, -1, `no se encontró el componente ${componente} en el panel`);
  const j = fuente.indexOf("\nfunction ", i + 10);
  const cuerpo = fuente.slice(i, j === -1 ? undefined : j);
  const re = new RegExp(`\\b${objeto}\\.([a-z_][a-z0-9_]*)`, "g");
  return [...new Set([...cuerpo.matchAll(re)].map(m => m[1]))];
}

describe("Las vistas de detalle leen campos que la API devuelve", () => {

test("GOS-140: la extracción encuentra campos en las dos vistas", () => {
  // El piso: si el panel cambia de forma y la extracción deja de encontrar
  // campos, la comprobación de abajo pasaría vacía.
  for (const d of DETALLES) {
    if (anclaAmbigua(d.componente, d.objeto)) continue;
    const campos = camposDeDetalle(d.componente, d.objeto);
    assert.ok(campos.length >= 10,
      `${d.componente}: solo se extrajeron ${campos.length} campos (${campos}). ` +
      `Si la forma del archivo cambió, arregle la extracción antes de creerle.`);
  }
});

test("GOS-140: cada campo del detalle existe en la respuesta de su ruta", async () => {
  const faltantes = [];

  // La factura electrónica: se crea una de verdad por el servicio, para que la
  // respuesta tenga la forma que tiene en producción.
  const fe = require("../services/einvoicing");
  const factura = fe.createDocument({ clientName: "Detalle SAS", clientNit: "900123456",
    issueDate: "2026-12-09", currency: "COP",
    lines: [{ description: "Urea", quantity: 10, unit_price: 100000, tax_rate: 19 }] });
  assert.equal(factura.ok, true, JSON.stringify(factura));

  // El despacho terrestre, por el mismo camino que lo crea el sistema.
  const ec = require("../services/entityCreate");
  const despacho = ec.createDispatch({
    carrier_name: "Transportes Detalle", vehicle_plate: "DET100",
    driver_name: "Luis Díaz", client_name: "Cliente", product: "Urea",
    cargo_measure: "PESO", planned_kg: 32000, origin: "Cartagena",
    destination: "Bogotá" }, ADMIN.id);
  assert.equal(despacho.ok, true, JSON.stringify(despacho));

  const ids = { FeDocumento: factura.id, CtDespacho: despacho.id };

  const saltadas = [];
  for (const d of DETALLES) {
    if (anclaAmbigua(d.componente, d.objeto)) {
      saltadas.push(`${d.componente} (el objeto se llama «${d.objeto}» y ese ` +
                    `nombre también es parámetro de una función flecha)`);
      continue;
    }
    const r = await call("GET", d.ruta(ids[d.componente]), { token: ADMIN.token });
    assert.equal(r.status, 200, `${d.ruta(ids[d.componente])} -> ${r.status}`);
    const obj = r.body?.[d.clave];
    assert.ok(obj && typeof obj === "object",
      `la respuesta de ${d.componente} no trae «${d.clave}»`);

    for (const campo of camposDeDetalle(d.componente, d.objeto)) {
      if (d.propios.has(campo)) continue;
      if (!Object.prototype.hasOwnProperty.call(obj, campo)) {
        faltantes.push(`${d.componente} lee «${d.objeto}.${campo}» y ` +
                       `${d.ruta(":id")} no lo trae`);
      }
    }
  }

  if (saltadas.length) console.log(`[detalle saltado] ${saltadas.join(" | ")}`);
  assert.ok(saltadas.length < DETALLES.length,
    `se saltaron las ${DETALLES.length} vistas de detalle, así que esta prueba ` +
    `no está comprobando ninguna`);

  assert.deepEqual(faltantes, [],
    "Estas vistas de detalle leen campos que su API no devuelve:\n  " +
    faltantes.join("\n  ") +
    "\n\nEs el defecto de GOS-96: en JavaScript un campo que no existe da " +
    "`undefined`, así que el dato sale vacío, una comparación con un estado " +
    "nunca es cierta y el botón que depende de ella NO APARECE NUNCA.");
});

});
