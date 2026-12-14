"use strict";
// GOS-242 · Barrido de aislamiento: tres listas de las que quedaban.
//
// POR QUÉ UN BARRIDO Y NO UN CICLO POR TABLA
//
// Las doce tablas que quedaban tienen todas la misma forma: una lista que
// devuelve filas y un `WHERE 1=1`. Medirlas de una en una habría costado doce
// ciclos para encontrar el mismo defecto doce veces, así que esta prueba las
// ejerce juntas.
//
// LA SIEMBRA SE DERIVA DEL ESQUEMA, Y ES A PROPÓSITO
//
// En esta sesión escribí nombres de columna de memoria **nueve veces**. Así que
// acá la fila de prueba no lleva nombres escritos a mano: se leen las columnas
// OBLIGATORIAS de la tabla con `PRAGMA table_info` y se rellenan según su tipo.
//
// No es comodidad: una siembra con un nombre inventado falla con error de SQL y
// la prueba no mide nada, o —peor— pasa midiendo otra cosa. Derivarla del
// esquema la hace inmune a mi propio defecto recurrente.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-barrido";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("BAR", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  DE_A = H.seed("bar_de_a", "SUPER_ADMIN");
  DE_B = H.seed("bar_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    for (const m of ["visual-evidence", "operations-logistics", "livestock"]) {
      db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
        .run(u.id, m);
    }
  }
});
after(() => server && server.close());

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    signal: AbortSignal.timeout(8000),
    headers: { Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// La fila se arma leyendo las columnas obligatorias de la tabla. Un entero
// obligatorio recibe 1, un texto recibe una marca única, y la empresa recibe la
// del usuario: así la siembra no depende de que yo recuerde ningún nombre.
let marca = 0;
function sembrar(tabla, orgId) {
  const sello = `BAR-${tabla}-${++marca}-${Date.now()}`;
  const cols = db.prepare(`PRAGMA table_info(${tabla})`).all();
  const valores = new Map([["organization_id", orgId]]);
  for (const c of cols) {
    if (c.name === "id" || valores.has(c.name)) continue;
    if (!c.notnull || c.dflt_value !== null) continue;
    valores.set(c.name, /INT|REAL|NUM/i.test(c.type) ? 1 : sello);
  }
  const nombres = [...valores.keys()];
  const info = db.prepare(`INSERT INTO ${tabla} (${nombres.join(",")})
    VALUES (${nombres.map(() => "?").join(",")})`).run(...valores.values());
  return { id: info.lastInsertRowid, sello };
}

const CASOS = [
  { tabla: "visual_evidence", ruta: "/visual-evidence",
    campo: "evidence",
    porque: "Las fotos de una operación: lo que se ve en el patio, en el buque " +
            "y en la bodega de otra empresa, con el enlace al archivo." },
  { tabla: "count_events", ruta: "/visual-evidence/count-events",
    campo: "count_events",
    porque: "Los conteos de inventario: cuánto contó la otra empresa y cuánto " +
            "le faltó." },
  { tabla: "logistics_ops", ruta: "/operations-logistics",
    campo: null,
    porque: "La operación logística completa de la otra empresa." },
];

for (const caso of CASOS) {
  test(`${caso.tabla}: la fila de una empresa no sale en la lista de la otra`, async () => {
    const orgA = db.prepare("SELECT organization_id FROM users WHERE id = ?")
      .get(DE_A.id).organization_id;
    const { id } = sembrar(caso.tabla, orgA);

    const propia = await call(caso.ruta, DE_A);
    assert.equal(propia.status, 200, JSON.stringify(propia.body));
    const filasA = caso.campo ? propia.body[caso.campo] : propia.body;
    assert.ok(Array.isArray(filasA) && filasA.some(f => f.id === id),
      `la dueña no ve su propia fila de ${caso.tabla}, así que esta prueba no ` +
      `estaría midiendo el cruce: ` + JSON.stringify(propia.body).slice(0, 180));

    const ajena = await call(caso.ruta, DE_B);
    assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
    const filasB = caso.campo ? ajena.body[caso.campo] : ajena.body;
    assert.ok(Array.isArray(filasB) && !filasB.some(f => f.id === id),
      `la fila de ${caso.tabla} de una empresa apareció en la lista de otra. ` +
      caso.porque);
  });
}

test("acotar no es apagar: cada empresa ve sus propias filas", async () => {
  // La forma más fácil de pasar las tres de arriba es devolver la lista vacía
  // siempre. Esto las vuelve una medición.
  const orgB = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(DE_B.id).organization_id;
  for (const caso of CASOS) {
    const { id } = sembrar(caso.tabla, orgB);
    const suya = await call(caso.ruta, DE_B);
    const filas = caso.campo ? suya.body[caso.campo] : suya.body;
    assert.ok(Array.isArray(filas) && filas.some(f => f.id === id),
      `la empresa B perdió su propia fila de ${caso.tabla}: el filtro acota, ` +
      `no apaga`);
  }
});

test("la siembra se derivó del esquema y no de nombres escritos a mano", () => {
  // Este resguardo existe porque el valor de la prueba depende de eso: si
  // alguien reemplaza `sembrar` por INSERT con columnas escritas, vuelve el
  // defecto que esta prueba evita —y que yo cometí nueve veces en esta sesión—.
  const fuente = require("node:fs").readFileSync(__filename, "utf8");
  assert.ok(/PRAGMA table_info/.test(fuente),
    "la siembra dejó de leer el esquema: entonces depende de que alguien " +
    "recuerde los nombres de columna, que es exactamente lo que falla");
  // El patrón se parte en dos para que esta comprobación NO SE ACUSE A SÍ
  // MISMA: el repositorio ya tuvo dos detectoras que marcaban su propia
  // documentación, y una detectora que señala su explicación enseña a
  // ignorarla.
  const aMano = new RegExp("INSERT" + " INTO (?!\\$\\{)", "g");
  const insertsAMano = fuente.split("\n")
    .filter(l => aMano.test(l) && !/aMano|RegExp/.test(l));
  assert.deepEqual(insertsAMano, [],
    "apareció un INSERT con la tabla escrita a mano: la siembra de este " +
    "barrido se arma desde el esquema, a propósito");
});
