"use strict";
// GOS-246 · El buque ganadero, de la base a la pantalla.
//
// Respuesta del dueño a P31: «agrega los buques ganaderos, es indispensable
// como la mayoría de las empresas que prestan este servicio».
//
// QUÉ SE MIDE ACÁ, Y POR QUÉ NO ALCANZA CON QUE LA BASE LO ACEPTE
//
// La lista de tipos estaba escrita TRES veces: en el CHECK de la tabla, en una
// constante del enrutador y en el `<select>` de la pantalla. Con las dos
// primeras corregidas, el tipo existe y NO HAY FORMA DE ELEGIRLO: es la clase
// de defecto que este proyecto ya pagó diez veces —la función que existe sin
// pantalla—.
//
// Así que la prueba recorre la cadena entera: la base lo acepta, la API lo
// acepta, el catálogo que consume la pantalla lo ofrece, y se puede fletar.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-ganadero";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;
const { valoresPermitidos } = require("../utils/listasDelEsquema");
const { agregarTiposDeBuque, TIPOS_NUEVOS } = require("../db/schema/tiposDeBuque");

let server, base, U;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  U = H.seed("ganadero", "SUPER_ADMIN");
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(U.id, "vessel-charter");
});
after(() => server && server.close());

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${U.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const imo = () => `IMO${Math.floor(Math.random() * 9_000_000) + 1_000_000}`;

test("la base acepta el tipo ganadero", () => {
  const tipos = valoresPermitidos("vessels", "vessel_type");
  for (const t of TIPOS_NUEVOS) {
    assert.ok(tipos.includes(t), `el CHECK no tiene ${t}: ${tipos.join(", ")}`);
  }
  // Y los diez de antes siguen ahí. Una migración que ensancha un CHECK puede
  // perder valores si se escribe la lista nueva a mano en vez de derivarla de
  // la vieja, y entonces los buques ya registrados dejan de poder editarse.
  for (const t of ["BULK_CARRIER", "CONTAINER", "TANKER", "GENERAL_CARGO", "REEFER",
                   "RORO", "LPG", "LNG", "OFFSHORE", "OTHER"]) {
    assert.ok(tipos.includes(t), `la migración perdió el tipo ${t}`);
  }
});

test("la migración es idempotente y no pierde los buques registrados", () => {
  // Corre en cada arranque: tiene que poder correr mil veces.
  const v = db.prepare(
    `INSERT INTO vessels (imo_number,vessel_name,vessel_type,dwt,created_by)
     VALUES (?,?,?,?,?)`).run(imo(), "M/V Antes", "BULK_CARRIER", 35000, "prueba_ganadero");
  const antes = db.prepare("SELECT COUNT(*) AS n FROM vessels").get().n;

  const r = agregarTiposDeBuque(db, () => {});
  assert.equal(r.hecho, false, "volvió a reconstruir la tabla sin necesidad");
  assert.equal(r.motivo, "el CHECK ya los tiene");

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM vessels").get().n, antes,
    "la segunda corrida perdió filas");
  const fila = db.prepare("SELECT vessel_name, dwt FROM vessels WHERE id=?").get(v.lastInsertRowid);
  assert.equal(fila.vessel_name, "M/V Antes");
  assert.equal(fila.dwt, 35000, "el dato se perdió en la reconstrucción");

  // El índice propio de la tabla sobrevive: sin él, buscar un buque por IMO
  // pasa a recorrer la tabla entera y nadie lo nota hasta que hay mil buques.
  assert.ok(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_vessels_imo'").get(),
    "la reconstrucción se llevó el índice de IMO");
  // Y el UNIQUE del IMO también: dos buques con el mismo IMO es un buque
  // duplicado, y el IMO es el identificador mundial del casco.
  assert.throws(() => db.prepare(
    `INSERT INTO vessels (imo_number,vessel_name,vessel_type,created_by)
     VALUES (?,?,?,?)`).run(
      db.prepare("SELECT imo_number FROM vessels WHERE id=?").get(v.lastInsertRowid).imo_number,
      "M/V Clon", "BULK_CARRIER", "prueba_ganadero"),
    /UNIQUE/, "se perdió el UNIQUE del número IMO");
});

test("las claves externas siguen aplicando después de reconstruir la tabla", () => {
  // `vessels` tiene cuatro tablas hijas y la reconstrucción APAGA las llaves
  // mientras corre. Si se quedaran apagadas, el sistema aceptaría un viaje de
  // un buque que no existe y nadie se enteraría.
  assert.equal(db.pragma("foreign_keys", { simple: true }), 1,
    "las claves externas quedaron apagadas tras la migración");
  // El fletamento tiene que ser REAL: `fixture_id` es NOT NULL, así que un nulo
  // revienta por NOT NULL antes de llegar a la clave externa y la prueba
  // acusaría a la llave de algo que no hizo. Mi primera versión lo hizo así y
  // el mensaje de la aserción lo delató.
  const fxReal = db.prepare(
    // GOS-251 · Con `charter_fixtures` registrada como tabla acotada, una
    // siembra sin empresa produce una fila que ninguna consulta acotada ve: la
    // prueba mediría contra algo invisible. La empresa se toma de la fundadora,
    // que es la que el arranque siembra.
    `INSERT INTO charter_fixtures (fixture_number,created_by,organization_id)
     VALUES (?,?,(SELECT id FROM organizations WHERE code='GLV'))`
  ).run(`FIX-FK-${Math.random().toString(36).slice(2, 8)}`, "prueba_ganadero").lastInsertRowid;
  assert.throws(() => db.prepare(
    `INSERT INTO vessel_voyages (fixture_id,vessel_id) VALUES (?,?)`).run(fxReal, 999_999),
    /FOREIGN KEY/, "se aceptó un viaje de un buque inexistente");
  assert.equal(db.pragma("foreign_key_check").length, 0,
    "quedaron referencias huérfanas");
});

test("se registra un buque ganadero por la API", async () => {
  const r = await call("POST", "/vessel-charter/vessels",
    { imo_number: imo(), vessel_name: "M/V Ganadero del Caribe",
      vessel_type: "LIVESTOCK_CARRIER", dwt: 18500, flag: "PA" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const v = db.prepare("SELECT vessel_type, dwt FROM vessels WHERE id=?").get(r.body.id);
  assert.equal(v.vessel_type, "LIVESTOCK_CARRIER");
  assert.equal(v.dwt, 18500);
});

test("el catálogo que consume la pantalla ofrece el tipo ganadero", async () => {
  // ESTA es la mitad que faltaba. Sin ella el tipo existe en la base y el
  // desplegable no lo ofrece, que para quien usa el sistema es lo mismo que no
  // existir.
  const r = await call("GET", "/vessel-charter/catalogs");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(Array.isArray(r.body.vessel_types), JSON.stringify(r.body));
  assert.ok(r.body.vessel_types.includes("LIVESTOCK_CARRIER"),
    `el catálogo de la pantalla no ofrece el ganadero: ${r.body.vessel_types.join(", ")}`);

  // El catálogo es el MISMO que aplica la base, no una lista aparte: si fueran
  // dos, la pantalla ofrecería un tipo que el INSERT rechaza.
  assert.deepEqual(r.body.vessel_types, valoresPermitidos("vessels", "vessel_type"));
  assert.deepEqual(r.body.freight_types, valoresPermitidos("charter_fixtures", "freight_type"));

  // Y ninguna lista llega vacía: un desplegable vacío sin explicación es una
  // pantalla en blanco pequeña.
  assert.equal(r.body.incompletos, undefined,
    `el servidor avisó que hay catálogos vacíos: ${JSON.stringify(r.body.incompletos)}`);
});

test("se puede fletar un buque ganadero y navegarlo", async () => {
  // Que el tipo entre al catálogo no sirve si el buque no puede hacer el
  // trabajo: lo que GLV vende es el embarque de ganado en pie.
  const v = await call("POST", "/vessel-charter/vessels",
    { imo_number: imo(), vessel_name: "M/V Ganadero II",
      vessel_type: "LIVESTOCK_CARRIER", dwt: 20000 });
  assert.equal(v.status, 201, JSON.stringify(v.body));

  const fx = await call("POST", "/vessel-charter/fixtures",
    { vessel_id: v.body.id, cargo_description: "4.200 bovinos en pie",
      cargo_quantity: 4200, cargo_unit: "HEAD", loading_port: "Cartagena",
      discharge_port: "Umm Qasr", freight_type: "LUMPSUM", lumpsum_amount: 2_400_000 });
  assert.equal(fx.status, 201, JSON.stringify(fx.body));

  const vy = await call("POST", "/vessel-charter/voyages",
    { fixture_id: fx.body.id, vessel_id: v.body.id,
      pol_port: "Cartagena", pod_port: "Umm Qasr" });
  assert.equal(vy.status, 201, JSON.stringify(vy.body));

  // Y las cifras quedaron como números, no como el texto que llegó.
  const f = db.prepare(
    "SELECT cargo_quantity q, lumpsum_amount l FROM charter_fixtures WHERE id=?").get(fx.body.id);
  assert.equal(typeof f.q, "number");
  assert.equal(f.q, 4200);
  assert.equal(f.l, 2_400_000);
});
