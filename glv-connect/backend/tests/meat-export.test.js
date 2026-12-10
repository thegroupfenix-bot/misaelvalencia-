"use strict";
// Exportación de carnes — catálogo, alcance y certificación por destino.
//
// Lo que estas pruebas protegen no es el catálogo: es que el sistema no deje
// salir un embarque que el destino va a rechazar. Un halal que Arabia no
// acepta, una planta sin registro GACC o un refrigerado con más tránsito que
// vida útil son contenedores perdidos, y el costo del retorno no lo paga el
// destino.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-meat";

const db = require("../db/database");
const me = require("../services/meatExport");

const HOY = "2026-12-07";
const AYER = "2026-12-06";
const FUTURO = "2027-12-31";

// ─── Alcance del ganado en pie ───────────────────────────────────────────────

test("en pie hay bovinos, bufalinos, ovinos y caprinos activos", () => {
  const activas = db.prepare("SELECT code, name FROM animal_species WHERE active = 1").all();
  const familias = new Set(activas.map(s => s.code.slice(0, 3)));
  assert.deepEqual([...familias].sort(), ["BOV", "BUF", "CAP", "OVI"]);
});

test("los bufalinos son especie aparte, no una variedad de bovino", () => {
  // En vivo el búfalo lleva subpartida propia (0102.31 y 0102.39, frente a
  // 0102.21 y 0102.29 del vacuno), aunque su carne vaya con la de los bovinos
  // en el capítulo 2. Clasificarlo como bovino perdería esa distinción.
  const buf = db.prepare(
    "SELECT * FROM animal_species WHERE family = 'BUFALINO' AND active = 1").all();
  assert.ok(buf.length >= 3, `solo hay ${buf.length} especies bufalinas`);
  for (const b of buf) {
    assert.equal(b.scientific_name, "Bubalus bubalis");
    assert.notEqual(b.family, "BOVINO");
  }
});

test("están las especies que el propietario nombró", () => {
  const codes = db.prepare("SELECT code FROM animal_species WHERE active = 1").all()
                  .map(s => s.code);
  for (const c of ["BOV_NOVILLO", "BOV_VACA_LECHE", "BOV_VACA_GENETICA",
                   "OVI_OVEJA", "OVI_CORDERO"]) {
    assert.ok(codes.includes(c), `falta ${c}`);
  }
});

test("los caprinos quedan cargados para una operación futura", () => {
  const cap = db.prepare("SELECT * FROM animal_species WHERE code = 'CAP_ENGORDE'").get();
  assert.ok(cap, "los caprinos deben seguir cargados");
  assert.equal(cap.active, 1, "cargados y disponibles si llega la operación");
});

test("el cerdo y el caballo no se comercializan en pie", () => {
  for (const c of ["POR_ENGORDE", "EQU_CABALLO"]) {
    const s = db.prepare("SELECT * FROM animal_species WHERE code = ?").get(c);
    assert.ok(s, "se desactiva, no se borra: el histórico debe seguir legible");
    assert.equal(s.active, 0, `${c} debe estar inactivo`);
  }
});

test("no hay dos códigos activos para el mismo animal", () => {
  // BOV_ENGORDE y BOV_NOVILLO son el mismo novillo; OVI_ENGORDE y OVI_CORDERO
  // el mismo cordero. Tener los dos activos clasifica un lote de dos maneras.
  for (const c of ["BOV_ENGORDE", "BOV_CRIA", "OVI_ENGORDE", "OVI_CRIA"]) {
    assert.equal(db.prepare("SELECT active FROM animal_species WHERE code = ?").get(c).active, 0);
  }
});

test("las aves vivas y el camello quedan fuera del catálogo comercial", () => {
  // Esto estaba hecho con un UPDATE directo sobre la base, así que un
  // despliegue en una base nueva volvía a habilitarlas. Ahora va en el código,
  // y esta prueba lo verifica sobre una base recién creada.
  for (const c of ["POULTRY_LIVE", "CAMEL"]) {
    const p = db.prepare("SELECT * FROM product_catalog WHERE code = ?").get(c);
    assert.ok(p, `${c} debe seguir en el catálogo`);
    assert.equal(p.active, 0, `${c} debe estar inactivo`);
  }
  // El pollo congelado y el bufalino sí se comercializan.
  for (const c of ["POULTRY_FROZEN", "BUFFALO"]) {
    assert.equal(db.prepare("SELECT active FROM product_catalog WHERE code=?").get(c).active, 1,
      `${c} debería estar activo`);
  }
});

// ─── Catálogo de carnes ──────────────────────────────────────────────────────

test("están las cinco especies cárnicas del alcance", () => {
  const sp = me.catalogSummary().map(s => s.species).sort();
  assert.deepEqual(sp, ["BOVINO", "BUFALINO", "OVINO", "POLLO", "PORCINO"]);
});

test("del pollo se venden todas las partes", () => {
  const codes = me.catalog({ species: "POLLO" }).map(p => p.code);

  // Entero, en sus dos líneas de piel.
  for (const c of ["ENTERO_BLANCO", "ENTERO_AMARILLO", "ENTERO", "ENTERO_SM"]) {
    assert.ok(codes.includes(`POL_${c}`), `falta ${c}`);
  }
  // Cortes.
  for (const c of ["PECHUGA_CH", "PECHUGA_SH", "PIERNA_PERNIL", "MUSLO",
                   "CONTRAMUSLO", "ALA", "MEDIA_ALA", "PUNTA_ALA", "ESPINAZO"]) {
    assert.ok(codes.includes(`POL_${c}`), `falta el corte ${c}`);
  }
  // Menudencias y carne separada mecánicamente: son renglones de exportación.
  for (const c of ["PATAS", "HIGADO", "CORAZON", "MOLLEJA", "MDM"]) {
    assert.ok(codes.includes(`POL_${c}`), `falta ${c}`);
  }
  assert.equal(codes.length, 18);
});

test("blanco y amarillo son dos productos, no una variante del mismo", () => {
  // El color de la piel depende de la alimentación —el amarillo viene de
  // dietas con maíz y xantofilas— y define mercados distintos: algunos
  // destinos solo aceptan uno de los dos.
  const b = me.product("POL_ENTERO_BLANCO");
  const a = me.product("POL_ENTERO_AMARILLO");
  assert.ok(b && a);
  assert.notEqual(b.code, a.code);
  assert.equal(b.presentation, "ENTERO");
  assert.equal(a.presentation, "ENTERO");
});

test("el pollo se maneja congelado", () => {
  for (const p of me.catalog({ species: "POLLO" })) {
    assert.equal(p.thermal, "CONGELADO", `${p.code} debería ser congelado`);
  }
});

test("las patas de pollo llevan anotado que China exige registro de planta", () => {
  // Es el renglón de mayor margen hacia ese destino, y el registro GACC tarda
  // meses: conviene que esté dicho en el producto y no solo en la regla.
  assert.match(me.product("POL_PATAS").notes, /GACC/);
});

test("los orígenes del pollo son Colombia y Brasil", () => {
  for (const p of me.catalog({ species: "POLLO" })) {
    assert.deepEqual(JSON.parse(p.origin_countries), ["CO", "BR"],
      `${p.code} sin orígenes`);
  }
});

test("todo el pollo está activo, también en una base ya desplegada", () => {
  // Hubo una desactivación por una lectura equivocada del alcance: se leyó
  // "pollo blanco y amarillo entero" como el catálogo completo cuando era un
  // ejemplo. El esquema la revierte, y esto lo verifica.
  const inactivos = db.prepare(
    "SELECT code FROM meat_products WHERE species='POLLO' AND active=0").all();
  assert.deepEqual(inactivos, [], "no debería quedar pollo inactivo");

  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM meat_products WHERE species='POLLO' AND active=1").get().n,
    18);
});

test("el cerdo tiene entero y cortes", () => {
  const codes = me.catalog({ species: "PORCINO" }).map(p => p.code);
  assert.ok(codes.includes("POR_CANAL"), "falta la canal porcina");
  for (const c of ["PIERNA", "BRAZUELO", "LOMO", "COSTILLA", "PANCETA"]) {
    assert.ok(codes.includes(`POR_${c}`), `falta el corte ${c}`);
  }
});

test("el bovino tiene cortes en congelado y refrigerado", () => {
  const bov = me.catalog({ species: "BOVINO" });
  assert.ok(bov.length >= 20, "el bovino necesita el surtido completo de cortes");

  // Todos deben servir para las dos cadenas de frío, con subpartida distinta.
  for (const p of bov) {
    assert.equal(p.thermal, "AMBAS", `${p.code} debe poder ir congelado y refrigerado`);
    assert.ok(p.hs_frozen, `${p.code} sin subpartida de congelado`);
    assert.ok(p.hs_chilled, `${p.code} sin subpartida de refrigerado`);
    assert.notEqual(p.hs_frozen, p.hs_chilled,
      `${p.code}: congelado y refrigerado no comparten subpartida`);
  }

  const codes = bov.map(p => p.code);
  for (const c of ["LOMO_FINO", "LOMO_ANCHO", "BIFE_ANGOSTO", "PUNTA_ANCA",
                   "CENTRO_PIERNA", "BOLA_PIERNA", "MUCHACHO", "CADERA", "PECHO"]) {
    assert.ok(codes.includes(`BOV_${c}`), `falta el corte ${c}`);
  }
});

test("el cordero tiene carcasa y cortes", () => {
  const codes = me.catalog({ species: "OVINO" }).map(p => p.code);
  assert.ok(codes.includes("OVI_CARCASA"), "falta la canal de cordero");
  assert.ok(codes.includes("OVI_MEDIA_CARCASA"), "falta la media canal");
  assert.ok(codes.includes("OVI_CARCASA_OVEJA"), "la canal de oveja tiene otra subpartida que la de cordero");
  for (const c of ["PIERNA", "BRAZUELO", "COSTILLAR", "FRENCH_RACK", "LOMO", "CHULETA"]) {
    assert.ok(codes.includes(`OVI_${c}`), `falta el corte ${c}`);
  }
});

test("la canal de cordero y la de oveja no comparten subpartida", () => {
  const cordero = me.product("OVI_CARCASA");
  const oveja = me.product("OVI_CARCASA_OVEJA");
  assert.notEqual(cordero.hs_frozen, oveja.hs_frozen);
});

test("ninguna subpartida está marcada como verificada todavía", () => {
  // Las de seis dígitos del Sistema Armonizado son estables, pero el arancel
  // colombiano usa diez. Marcarlas verificadas sin confrontarlas sería
  // exactamente el dato falso con apariencia de dato cargado.
  const verificadas = db.prepare("SELECT COUNT(*) n FROM meat_products WHERE hs_verified = 1").get().n;
  assert.equal(verificadas, 0);
});

test("el catálogo se filtra por presentación y estado térmico", () => {
  const canales = me.catalog({ presentation: "CARCASA" });
  assert.ok(canales.length >= 3);
  assert.ok(canales.every(p => p.presentation === "CARCASA"));

  const refrigerados = me.catalog({ thermal: "REFRIGERADO" });
  assert.ok(refrigerados.every(p => p.thermal === "REFRIGERADO" || p.thermal === "AMBAS"));
  // El pollo es congelado, así que no aparece entre los refrigerados.
  assert.ok(!refrigerados.some(p => p.species === "POLLO"));
});

// ─── Requisitos por destino ──────────────────────────────────────────────────

test("los destinos árabes exigen halal", () => {
  for (const d of ["SA", "AE", "QA", "KW", "EG", "MA"]) {
    const r = me.requirementsFor({ destination: d });
    assert.ok(r.ok);
    assert.ok(r.requirements.some(x => x.scheme_code === "HALAL"),
      `${d} debería exigir halal`);
  }
});

test("China exige registro de planta, no certificación religiosa", () => {
  const r = me.requirementsFor({ destination: "CN" });
  const gacc = r.requirements.find(x => x.scheme_code === "GACC");
  assert.ok(gacc, "China debe exigir GACC");
  assert.equal(gacc.kind, "REGISTRO_PLANTA");
  assert.equal(gacc.binds_at, "PLANTA", "el registro se verifica antes de cotizar");
  assert.ok(!r.requirements.some(x => x.scheme_code === "HALAL"));
});

test("Israel exige kosher", () => {
  const r = me.requirementsFor({ destination: "IL" });
  assert.ok(r.requirements.some(x => x.scheme_code === "KOSHER"));
});

test("un destino sin requisitos cargados avisa en lugar de callar", () => {
  const r = me.requirementsFor({ destination: "ZZ" });
  assert.ok(r.ok);
  assert.equal(r.loaded, false);
  assert.match(r.warning, /falta cargarlo/);
});

test("sin destino no hay requisito que evaluar", () => {
  assert.equal(me.requirementsFor({}).error, "DESTINO_REQUERIDO");
});

test("halal y kosher están clasificados como requisitos religiosos por lote", () => {
  for (const s of ["HALAL", "KOSHER"]) {
    const row = db.prepare("SELECT * FROM export_cert_schemes WHERE scheme_code = ?").get(s);
    assert.equal(row.kind, "RELIGIOSA");
    assert.equal(row.binds_at, "LOTE");
  }
});

test("no se siembra ninguna aceptación de certificadora", () => {
  // La lista de certificadoras aceptadas cambia a menudo y se carga desde las
  // cartas reales. Sembrar una aceptación inventada haría pasar un embarque
  // que el destino rechazaría en puerto.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM cert_body_acceptance").get().n, 0);
  // Pero las certificadoras que existen sí están cargadas.
  assert.ok(db.prepare("SELECT COUNT(*) n FROM cert_bodies").get().n >= 7);
});

// ─── Registro de plantas ─────────────────────────────────────────────────────

test("una planta sin registro no pasa", () => {
  const r = me.plantStatus({ plantCode: "PLANTA_X", scheme: "GACC", destination: "CN" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "PLANTA_SIN_REGISTRO");
});

test("una planta registrada y vigente pasa", () => {
  me.registerPlant({ plantCode: "P001", plantName: "Frigorífico Uno", country: "CO",
    scheme: "GACC", destination: "CN", registrationNumber: "CN-0001",
    species: ["POLLO"], validFrom: "2026-01-01", validUntil: FUTURO });

  const r = me.plantStatus({ plantCode: "P001", scheme: "GACC", destination: "CN",
                             species: "POLLO", asOf: HOY });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.registration.registration_number, "CN-0001");
});

test("un registro vencido no pasa", () => {
  me.registerPlant({ plantCode: "P002", scheme: "GACC", destination: "CN",
    registrationNumber: "CN-0002", species: ["POLLO"], validUntil: AYER });
  const r = me.plantStatus({ plantCode: "P002", scheme: "GACC", destination: "CN", asOf: HOY });
  assert.equal(r.error, "REGISTRO_VENCIDO");
  assert.match(r.detail, /venció/);
});

test("un registro suspendido no pasa", () => {
  me.registerPlant({ plantCode: "P003", scheme: "GACC", destination: "CN",
    registrationNumber: "CN-0003", species: ["POLLO"], status: "SUSPENDIDO",
    validUntil: FUTURO });
  const r = me.plantStatus({ plantCode: "P003", scheme: "GACC", destination: "CN", asOf: HOY });
  assert.equal(r.error, "REGISTRO_NO_VIGENTE");
  assert.equal(r.status, "SUSPENDIDO");
});

test("un registro que no cubre la especie no pasa", () => {
  // La planta está registrada para pollo; quiere embarcar bovino.
  const r = me.plantStatus({ plantCode: "P001", scheme: "GACC", destination: "CN",
                             species: "BOVINO", asOf: HOY });
  assert.equal(r.error, "ESPECIE_NO_AUTORIZADA");
  assert.deepEqual(r.authorized, ["POLLO"]);
});

test("registrar la misma planta dos veces actualiza, no duplica", () => {
  me.registerPlant({ plantCode: "P004", scheme: "GACC", destination: "CN",
    registrationNumber: "CN-A", species: ["POLLO"], validUntil: FUTURO });
  me.registerPlant({ plantCode: "P004", scheme: "GACC", destination: "CN",
    registrationNumber: "CN-B", species: ["POLLO", "PORCINO"], validUntil: FUTURO });

  const rows = db.prepare(`SELECT * FROM plant_registrations
    WHERE plant_code='P004' AND scheme_code='GACC'`).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].registration_number, "CN-B");
});

test("un esquema desconocido no se registra", () => {
  const r = me.registerPlant({ plantCode: "P009", scheme: "INVENTADO" });
  assert.equal(r.error, "ESQUEMA_DESCONOCIDO");
});

// ─── Halal y kosher son excluyentes ──────────────────────────────────────────

test("un lote no puede ser halal y kosher a la vez", () => {
  me.recordCertificate({ lotCode: "L100", scheme: "HALAL", bodyCode: "CIRA",
    certificateNumber: "H-100", validUntil: FUTURO, species: "OVINO" });

  const r = me.recordCertificate({ lotCode: "L100", scheme: "KOSHER", bodyCode: "OU",
    certificateNumber: "K-100", validUntil: FUTURO, species: "OVINO" });

  assert.equal(r.ok, false);
  assert.equal(r.error, "HALAL_KOSHER_EXCLUYENTES");
  assert.match(r.detail, /ritos de sacrificio distintos/);
});

test("el bloqueo funciona en el otro orden también", () => {
  me.recordCertificate({ lotCode: "L101", scheme: "KOSHER", bodyCode: "OU",
    certificateNumber: "K-101", validUntil: FUTURO });
  const r = me.recordCertificate({ lotCode: "L101", scheme: "HALAL", bodyCode: "CIRA",
    certificateNumber: "H-101", validUntil: FUTURO });
  assert.equal(r.error, "HALAL_KOSHER_EXCLUYENTES");
});

test("el certificado sanitario conviven con el halal sin problema", () => {
  const r = me.recordCertificate({ lotCode: "L100", scheme: "CERT_SANITARIO",
    certificateNumber: "S-100", validUntil: FUTURO });
  assert.ok(r.ok);
});

// ─── La verificación que bloquea el embarque ─────────────────────────────────

test("un embarque a Arabia sin certificado halal se bloquea", () => {
  const r = me.evaluateShipment({ destination: "SA", species: "OVINO",
    productCode: "OVI_CARCASA", lotCode: "L200", asOf: HOY });

  assert.equal(r.ok, false);
  assert.ok(r.blocking.some(b => b.code === "CERTIFICADO_FALTANTE" && b.scheme === "HALAL"));
});

test("un halal de una certificadora sin aceptación cargada se bloquea", () => {
  // Esta es la regla que más embarques salva: no basta un halal, hace falta
  // un halal que el destino acepte.
  me.recordCertificate({ lotCode: "L201", scheme: "HALAL", bodyCode: "CIRA",
    certificateNumber: "H-201", validUntil: FUTURO, species: "OVINO" });
  me.recordCertificate({ lotCode: "L201", scheme: "CERT_SANITARIO",
    certificateNumber: "S-201", validUntil: FUTURO });

  const r = me.evaluateShipment({ destination: "SA", species: "OVINO",
    productCode: "OVI_CARCASA", lotCode: "L201", asOf: HOY });

  assert.equal(r.ok, false);
  const b = r.blocking.find(x => x.code === "ACEPTACION_NO_CARGADA");
  assert.ok(b, JSON.stringify(r.blocking));
  assert.match(b.detail, /No saberlo no es lo mismo/);
});

test("con la aceptación cargada el embarque pasa", () => {
  db.prepare(`INSERT INTO cert_body_acceptance
    (scheme_code, body_code, destination_country, accepted, valid_until, source, verified)
    VALUES ('HALAL','CIRA','SA',1,?,'Carta de aceptación 2026',1)`).run(FUTURO);

  const r = me.evaluateShipment({ destination: "SA", species: "OVINO",
    productCode: "OVI_CARCASA", lotCode: "L201", asOf: HOY });

  assert.equal(r.ok, true, JSON.stringify(r.blocking));
});

test("una certificadora explícitamente no aceptada se bloquea", () => {
  db.prepare(`INSERT INTO cert_body_acceptance
    (scheme_code, body_code, destination_country, accepted, source, verified)
    VALUES ('HALAL','CIU','SA',0,'Retiro de reconocimiento',1)`).run();

  me.recordCertificate({ lotCode: "L202", scheme: "HALAL", bodyCode: "CIU",
    certificateNumber: "H-202", validUntil: FUTURO });
  me.recordCertificate({ lotCode: "L202", scheme: "CERT_SANITARIO",
    certificateNumber: "S-202", validUntil: FUTURO });

  const r = me.evaluateShipment({ destination: "SA", species: "OVINO",
    productCode: "OVI_CARCASA", lotCode: "L202", asOf: HOY });

  assert.equal(r.ok, false);
  assert.ok(r.blocking.some(b => b.code === "CERTIFICADORA_NO_ACEPTADA"));
});

test("una aceptación vencida se bloquea", () => {
  db.prepare(`INSERT INTO cert_body_acceptance
    (scheme_code, body_code, destination_country, accepted, valid_until, verified)
    VALUES ('HALAL','CDIAL','AE',1,?,1)`).run(AYER);

  me.recordCertificate({ lotCode: "L203", scheme: "HALAL", bodyCode: "CDIAL",
    certificateNumber: "H-203", validUntil: FUTURO });
  me.recordCertificate({ lotCode: "L203", scheme: "CERT_SANITARIO",
    certificateNumber: "S-203", validUntil: FUTURO });

  const r = me.evaluateShipment({ destination: "AE", species: "BOVINO",
    productCode: "BOV_LOMO_FINO", lotCode: "L203", asOf: HOY });

  assert.ok(r.blocking.some(b => b.code === "ACEPTACION_VENCIDA"));
});

test("un certificado vencido se bloquea", () => {
  me.recordCertificate({ lotCode: "L204", scheme: "HALAL", bodyCode: "CIRA",
    certificateNumber: "H-204", validUntil: AYER });

  const r = me.evaluateShipment({ destination: "SA", species: "OVINO",
    productCode: "OVI_PIERNA", lotCode: "L204", asOf: HOY });

  assert.ok(r.blocking.some(b => b.code === "CERTIFICADO_VENCIDO" && b.scheme === "HALAL"));
});

test("un halal sin decir quién lo emitió se bloquea", () => {
  me.recordCertificate({ lotCode: "L205", scheme: "HALAL",
    certificateNumber: "H-205", validUntil: FUTURO });

  const r = me.evaluateShipment({ destination: "SA", species: "OVINO",
    productCode: "OVI_PIERNA", lotCode: "L205", asOf: HOY });

  assert.ok(r.blocking.some(b => b.code === "CERTIFICADORA_SIN_INDICAR"));
});

test("una aceptación cargada pero sin verificar avisa, no bloquea", () => {
  db.prepare(`INSERT INTO cert_body_acceptance
    (scheme_code, body_code, destination_country, accepted, verified)
    VALUES ('HALAL','FAMBRAS','QA',1,0)`).run();

  me.recordCertificate({ lotCode: "L206", scheme: "HALAL", bodyCode: "FAMBRAS",
    certificateNumber: "H-206", validUntil: FUTURO });
  me.recordCertificate({ lotCode: "L206", scheme: "CERT_SANITARIO",
    certificateNumber: "S-206", validUntil: FUTURO });

  const r = me.evaluateShipment({ destination: "QA", species: "BOVINO",
    productCode: "BOV_PECHO", lotCode: "L206", asOf: HOY });

  assert.equal(r.ok, true, JSON.stringify(r.blocking));
  assert.ok(r.warnings.some(w => w.code === "ACEPTACION_SIN_VERIFICAR"));
});

// ─── China y el registro GACC ────────────────────────────────────────────────

test("un embarque a China sin indicar planta se bloquea", () => {
  const r = me.evaluateShipment({ destination: "CN", species: "POLLO",
    productCode: "POL_ENTERO_BLANCO", lotCode: "L300", asOf: HOY });

  assert.equal(r.ok, false);
  assert.ok(r.blocking.some(b => b.code === "PLANTA_REQUERIDA"));
});

test("un embarque a China de una planta sin registro se bloquea", () => {
  const r = me.evaluateShipment({ destination: "CN", species: "POLLO",
    productCode: "POL_ENTERO_BLANCO", lotCode: "L301", plantCode: "SIN_REGISTRO", asOf: HOY });

  assert.ok(r.blocking.some(b => b.code === "PLANTA_SIN_REGISTRO"));
});

test("un embarque a China de una planta registrada y con sanitario pasa", () => {
  me.recordCertificate({ lotCode: "L302", scheme: "CERT_SANITARIO",
    certificateNumber: "S-302", validUntil: FUTURO });

  const r = me.evaluateShipment({ destination: "CN", species: "POLLO",
    productCode: "POL_ENTERO_BLANCO", lotCode: "L302", plantCode: "P001", asOf: HOY });

  assert.equal(r.ok, true, JSON.stringify(r.blocking));
});

test("China no exige halal: el pollo pasa sin certificación religiosa", () => {
  const r = me.evaluateShipment({ destination: "CN", species: "POLLO",
    productCode: "POL_ENTERO_BLANCO", lotCode: "L302", plantCode: "P001", asOf: HOY });
  assert.ok(!r.requirements.some(x => x.scheme === "HALAL"));
});

test("blanco y amarillo se distinguen por nombre, no solo por código", () => {
  assert.match(me.product("POL_ENTERO_BLANCO").name_es, /blanco/i);
  assert.match(me.product("POL_ENTERO_AMARILLO").name_es, /amarillo/i);
});

// ─── Cadena de frío y vida útil ──────────────────────────────────────────────

test("un refrigerado con más tránsito que vida útil se bloquea", () => {
  // Bovino al vacío sostiene unos 90 días; 120 días de tránsito lo entregan
  // vencido y el destino lo rechaza.
  const r = me.evaluateShipment({ destination: "SA", species: "BOVINO",
    productCode: "BOV_LOMO_FINO", thermal: "REFRIGERADO", transitDays: 120,
    lotCode: "L400", asOf: HOY });

  const b = r.blocking.find(x => x.code === "TRANSITO_EXCEDE_VIDA_UTIL");
  assert.ok(b, JSON.stringify(r.blocking));
  assert.match(b.detail, /va congelado/);
});

test("un refrigerado con tránsito dentro de la vida útil no se bloquea por eso", () => {
  const r = me.evaluateShipment({ destination: "SA", species: "BOVINO",
    productCode: "BOV_LOMO_FINO", thermal: "REFRIGERADO", transitDays: 30,
    lotCode: "L401", asOf: HOY });

  assert.ok(!r.blocking.some(b => b.code === "TRANSITO_EXCEDE_VIDA_UTIL"));
});

test("sin días de tránsito no se inventa un bloqueo", () => {
  const r = me.evaluateShipment({ destination: "SA", species: "BOVINO",
    productCode: "BOV_LOMO_FINO", thermal: "REFRIGERADO", lotCode: "L402", asOf: HOY });
  assert.ok(!r.blocking.some(b => b.code === "TRANSITO_EXCEDE_VIDA_UTIL"));
});

test("pedir pollo refrigerado se bloquea porque solo se vende congelado", () => {
  const r = me.evaluateShipment({ destination: "CN", species: "POLLO",
    productCode: "POL_ENTERO_BLANCO", thermal: "REFRIGERADO", plantCode: "P001",
    lotCode: "L403", asOf: HOY });

  assert.ok(r.blocking.some(b => b.code === "ESTADO_TERMICO_NO_PREVISTO"));
});

test("las patas de pollo a China pasan con la planta registrada", () => {
  // Es el renglón principal hacia ese destino.
  me.recordCertificate({ lotCode: "L404", scheme: "CERT_SANITARIO",
    certificateNumber: "S-404", validUntil: FUTURO });

  const r = me.evaluateShipment({ destination: "CN", species: "POLLO",
    productCode: "POL_PATAS", plantCode: "P001", lotCode: "L404", asOf: HOY });

  assert.equal(r.ok, true, JSON.stringify(r.blocking));
});

// ─── Producto y validaciones de entrada ──────────────────────────────────────

test("un producto inactivo se bloquea", () => {
  db.prepare("UPDATE meat_products SET active = 0 WHERE code = 'POR_PAPADA'").run();
  const r = me.evaluateShipment({ destination: "SA", species: "PORCINO",
    productCode: "POR_PAPADA", lotCode: "L500", asOf: HOY });
  assert.ok(r.blocking.some(b => b.code === "PRODUCTO_INACTIVO"));
  db.prepare("UPDATE meat_products SET active = 1 WHERE code = 'POR_PAPADA'").run();
});

test("la subpartida sin verificar avisa pero no bloquea", () => {
  const r = me.evaluateShipment({ destination: "CN", species: "POLLO",
    productCode: "POL_ENTERO_BLANCO", plantCode: "P001", lotCode: "L302", asOf: HOY });
  const w = r.warnings.find(x => x.code === "SUBPARTIDA_SIN_VERIFICAR");
  assert.ok(w);
  assert.match(w.detail, /para cotizar, no para declarar/);
});

test("un producto desconocido falla con código", () => {
  const r = me.evaluateShipment({ destination: "SA", species: "OVINO",
    productCode: "NO_EXISTE", lotCode: "L501" });
  assert.equal(r.error, "PRODUCTO_DESCONOCIDO");
});

test("una especie o estado térmico inválidos fallan", () => {
  assert.equal(me.evaluateShipment({ destination: "SA", species: "DRAGON" }).error,
               "ESPECIE_DESCONOCIDA");
  assert.equal(me.evaluateShipment({ destination: "SA", species: "OVINO", thermal: "TIBIO" }).error,
               "ESTADO_TERMICO_INVALIDO");
  assert.equal(me.evaluateShipment({ species: "OVINO" }).error, "DESTINO_REQUERIDO");
});

test("un destino que exige halal sin lote indicado se bloquea", () => {
  const r = me.evaluateShipment({ destination: "SA", species: "OVINO",
    productCode: "OVI_CARCASA", asOf: HOY });
  assert.ok(r.blocking.some(b => b.code === "LOTE_REQUERIDO"));
});

// ─── Verificación previa a la cotización ─────────────────────────────────────

test("en la cotización el registro GACC bloquea pero el certificado de lote no", () => {
  // El registro de una planta tarda meses y no se consigue mientras el barco
  // espera, así que se verifica antes de cotizar. El halal del lote todavía
  // no existe a esa altura: es pendiente, no bloqueo.
  const r = me.quotePrecheck({ destination: "CN", species: "POLLO", plantCode: "SIN_REG" });
  assert.equal(r.ok, false);
  assert.ok(r.blocking.some(b => b.code === "PLANTA_SIN_REGISTRO"));
});

test("con la planta registrada se puede cotizar a China", () => {
  const r = me.quotePrecheck({ destination: "CN", species: "POLLO", plantCode: "P001" });
  assert.equal(r.ok, true, JSON.stringify(r.blocking));
  // El sanitario queda como pendiente del embarque, no como bloqueo.
  assert.ok(r.pending_at_lot.some(p => p.scheme === "CERT_SANITARIO"));
});

test("se puede cotizar a Arabia con el halal pendiente del lote", () => {
  const r = me.quotePrecheck({ destination: "SA", species: "OVINO" });
  assert.equal(r.ok, true, JSON.stringify(r.blocking));
  const esquemas = r.pending_at_lot.map(p => p.scheme);
  assert.ok(esquemas.includes("HALAL"));
});

// ─── Registro del módulo ─────────────────────────────────────────────────────

test("el módulo está registrado con su nombre mitológico", () => {
  const m = db.prepare("SELECT * FROM modules WHERE code = 'meat-export'").get();
  assert.ok(m);
  assert.equal(m.mythic_name, "HÉRCULES");
  assert.match(m.mythic_meaning, /Gerión/);
});

test("el módulo tiene los seis permisos del eje de acciones", () => {
  const acts = db.prepare("SELECT action FROM permissions WHERE module_code='meat-export'")
                 .all().map(p => p.action).sort();
  assert.deepEqual(acts, ["ANULAR", "APROBAR", "CREAR", "EDITAR", "EXPORTAR", "VER"]);
});

test("quien carga la certificación no debería liberar el embarque", () => {
  const r = db.prepare("SELECT * FROM sod_risks WHERE code='SOD_CERTIFICA_Y_LIBERA'").get();
  assert.ok(r, "falta el riesgo de segregación");
  assert.equal(r.level, "ALTO");

  const sides = db.prepare(`
    SELECT f.code, rf.side FROM sod_risk_functions rf
      JOIN functions f ON f.id = rf.function_id
     WHERE rf.risk_id = ?`).all(r.id);
  assert.equal(sides.length, 2);
  assert.ok(sides.some(s => s.code === "CARNE_CERTIFICACION"));
  assert.ok(sides.some(s => s.code === "CARNE_LIBERACION"));
});

test("el motor de segregación detecta el conflicto al evaluar el conjunto", () => {
  const sod = require("../services/sodEngine");
  const fid = c => db.prepare("SELECT id FROM functions WHERE code = ?").get(c).id;

  const conflictos = sod.evaluateFunctionSet([fid("CARNE_CERTIFICACION"), fid("CARNE_LIBERACION")])
    .map(r => r.code);
  assert.ok(conflictos.includes("SOD_CERTIFICA_Y_LIBERA"), JSON.stringify(conflictos));
});

test("cada función por separado no produce conflicto", () => {
  const sod = require("../services/sodEngine");
  const fid = c => db.prepare("SELECT id FROM functions WHERE code = ?").get(c).id;

  for (const f of ["CARNE_CERTIFICACION", "CARNE_LIBERACION"]) {
    const codes = sod.evaluateFunctionSet([fid(f)]).map(r => r.code);
    assert.ok(!codes.includes("SOD_CERTIFICA_Y_LIBERA"),
      `${f} sola no debería disparar el riesgo`);
  }
});

// ─── Carne bufalina ──────────────────────────────────────────────────────────

test("la carne bufalina tiene canal y cortes", () => {
  const codes = me.catalog({ species: "BUFALINO" }).map(p => p.code);
  assert.ok(codes.includes("BUF_CARCASA"));
  for (const c of ["LOMO_FINO", "LOMO_ANCHO", "BIFE_ANGOSTO", "PUNTA_ANCA", "PECHO"]) {
    assert.ok(codes.includes(`BUF_${c}`), `falta el corte ${c}`);
  }
  // Las menudencias bufalinas son renglón propio en MENA y Asia.
  for (const c of ["HIGADO", "LENGUA", "RUMEN"]) {
    assert.ok(codes.includes(`BUF_${c}`), `falta ${c}`);
  }
});

test("la carne bufalina comparte subpartida con la bovina, y eso es correcto", () => {
  // En el capítulo 2 del Sistema Armonizado la carne de búfalo va con la de
  // los bovinos. La distinción existe en vivo, no en la carne.
  const buf = me.product("BUF_LOMO_FINO");
  const bov = me.product("BOV_LOMO_FINO");
  assert.equal(buf.hs_frozen, bov.hs_frozen);
  assert.equal(buf.hs_chilled, bov.hs_chilled);
  // Pero son productos distintos, con especie distinta.
  assert.equal(buf.species, "BUFALINO");
  assert.equal(bov.species, "BOVINO");
});

test("un embarque bufalino a Arabia sigue exigiendo halal", () => {
  const r = me.evaluateShipment({ destination: "SA", species: "BUFALINO",
    productCode: "BUF_CARCASA", lotCode: "BUF-L1", asOf: HOY });
  assert.equal(r.ok, false);
  assert.ok(r.blocking.some(b => b.code === "CERTIFICADO_FALTANTE" && b.scheme === "HALAL"));
});

// ─── Wagyu: el grado es el precio ────────────────────────────────────────────

test("el wagyu es línea genética de bovino, no una especie", () => {
  const wag = db.prepare("SELECT * FROM meat_products WHERE breed_line = 'WAGYU'").all();
  assert.ok(wag.length >= 8, `solo hay ${wag.length} cortes wagyu`);
  for (const w of wag) {
    assert.equal(w.species, "BOVINO", `${w.code} debería ser bovino`);
    assert.equal(w.marbling_scale, "BMS");
    assert.ok(w.marbling_min > 0, `${w.code} sin grado mínimo`);
  }
});

test("solo los cortes que de verdad se comercian como wagyu están catalogados", () => {
  // Catalogar los veintitrés cortes bovinos en versión wagyu sería inventar
  // surtido: un muchacho redondo wagyu no es un renglón de exportación.
  const codes = db.prepare("SELECT code FROM meat_products WHERE breed_line='WAGYU'")
                  .all().map(p => p.code);
  for (const c of ["WAG_LOMO_FINO", "WAG_LOMO_ANCHO", "WAG_BIFE_ANGOSTO", "WAG_PUNTA_ANCA"]) {
    assert.ok(codes.includes(c), `falta ${c}`);
  }
  assert.ok(!codes.includes("WAG_MUCHACHO"));
  assert.ok(!codes.includes("WAG_RINON"));
});

test("un embarque wagyu sin grado de marmoleo declarado se bloquea", () => {
  // El grado es el precio: sin declararlo, el comprador lo define en destino,
  // que es donde no conviene discutirlo.
  const r = me.evaluateShipment({ destination: "AE", species: "BOVINO",
    productCode: "WAG_LOMO_ANCHO", lotCode: "WAG-L1", asOf: HOY });

  const b = r.blocking.find(x => x.code === "MARMOLEO_SIN_DECLARAR");
  assert.ok(b, JSON.stringify(r.blocking));
  assert.match(b.detail, /el grado es el precio/);
});

test("un grado por debajo del mínimo de la línea se bloquea", () => {
  // El lomo ancho wagyu garantiza BMS 5. Un lote BMS 3 no se puede vender
  // como esa línea, aunque sea wagyu de verdad.
  const r = me.evaluateShipment({ destination: "AE", species: "BOVINO",
    productCode: "WAG_LOMO_ANCHO", marbling: 3, lotCode: "WAG-L2", asOf: HOY });

  const b = r.blocking.find(x => x.code === "MARMOLEO_INSUFICIENTE");
  assert.ok(b, JSON.stringify(r.blocking));
  assert.match(b.detail, /BMS 5/);
});

test("con el grado declarado y suficiente, el wagyu no se bloquea por marmoleo", () => {
  const r = me.evaluateShipment({ destination: "AE", species: "BOVINO",
    productCode: "WAG_LOMO_ANCHO", marbling: 8, lotCode: "WAG-L3", asOf: HOY });

  assert.ok(!r.blocking.some(b => b.code.startsWith("MARMOLEO")));
});

test("el grado en el límite exacto del mínimo pasa", () => {
  const r = me.evaluateShipment({ destination: "AE", species: "BOVINO",
    productCode: "WAG_LOMO_ANCHO", marbling: 5, lotCode: "WAG-L4", asOf: HOY });
  assert.ok(!r.blocking.some(b => b.code.startsWith("MARMOLEO")));
});

test("declarar marmoleo en un corte comercial avisa, no bloquea", () => {
  const r = me.evaluateShipment({ destination: "AE", species: "BOVINO",
    productCode: "BOV_LOMO_ANCHO", marbling: 8, lotCode: "WAG-L5", asOf: HOY });

  assert.ok(!r.blocking.some(b => b.code.startsWith("MARMOLEO")));
  assert.ok(r.warnings.some(w => w.code === "MARMOLEO_EN_LINEA_COMERCIAL"));
});

test("el wagyu a Arabia necesita halal igual que cualquier bovino", () => {
  // El precio no exime de la certificación.
  const r = me.evaluateShipment({ destination: "SA", species: "BOVINO",
    productCode: "WAG_LOMO_FINO", marbling: 9, lotCode: "WAG-L6", asOf: HOY });
  assert.equal(r.ok, false);
  assert.ok(r.blocking.some(b => b.scheme === "HALAL"));
});

test("el grado del lote se guarda con su escala", () => {
  // Un número sin su escala no dice nada: BMS 5 y AUS-MEAT 5 no son lo mismo.
  const r = me.recordCertificate({ lotCode: "WAG-L7", scheme: "HALAL", bodyCode: "CIRA",
    certificateNumber: "H-W7", validUntil: FUTURO, species: "BOVINO",
    productCode: "WAG_LOMO_FINO", marblingScale: "BMS", marblingGrade: 9 });
  assert.ok(r.ok);

  const row = db.prepare("SELECT * FROM lot_certificates WHERE id = ?").get(r.id);
  assert.equal(row.marbling_scale, "BMS");
  assert.equal(row.marbling_grade, 9);
});

// ─── Segregación exigida al ejecutar, no solo detectada ─────────────────────
//
// El riesgo SOD_CERTIFICA_Y_LIBERA estaba en el catálogo y el motor lo
// detectaba, pero eso es detección al CONCEDER funciones, no impedimento al
// EJECUTAR. Se había presentado como un bloqueo y no lo era. Estas pruebas
// fijan el bloqueo real.

test("quien carga el certificado no libera el mismo lote", () => {
  const u = db.prepare(`INSERT INTO users (username,password,role,name,email,active, organization_id)
    VALUES ('sod_ana','x','COMPLIANCE','Ana','ana@t.local',1, (SELECT id FROM organizations WHERE code='GLV'))`).run().lastInsertRowid;

  me.recordCertificate({ lotCode: "SOD-1", scheme: "HALAL", bodyCode: "CIRA",
    certificateNumber: "H-SOD1", validUntil: FUTURO, userId: u });

  const r = me.selfReleaseCheck({ lotCode: "SOD-1", userId: u, userRole: "COMPLIANCE" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "CERTIFICA_Y_LIBERA");
  assert.deepEqual(r.schemes, ["HALAL"]);
  assert.match(r.detail, /necesita otra persona/);
});

test("otra persona sí puede liberar ese lote", () => {
  const otro = db.prepare(`INSERT INTO users (username,password,role,name,email,active, organization_id)
    VALUES ('sod_beto','x','DIRECTOR','Beto','beto@t.local',1, (SELECT id FROM organizations WHERE code='GLV'))`).run().lastInsertRowid;

  assert.equal(me.selfReleaseCheck({ lotCode: "SOD-1", userId: otro,
                                     userRole: "DIRECTOR" }).ok, true);
});

test("el control es sobre la persona y el lote, no sobre las funciones", () => {
  // Aunque alguien tenga las dos funciones por una razón legítima —una
  // empresa pequeña, un turno de noche— no puede verificar su propio trabajo
  // sobre el mismo lote. Y sobre OTRO lote sí puede.
  const u = db.prepare("SELECT id FROM users WHERE username='sod_ana'").get().id;
  assert.equal(me.selfReleaseCheck({ lotCode: "SOD-OTRO", userId: u,
                                     userRole: "COMPLIANCE" }).ok, true);
});

test("un lote sin certificados propios no bloquea", () => {
  const u = db.prepare("SELECT id FROM users WHERE username='sod_beto'").get().id;
  assert.equal(me.selfReleaseCheck({ lotCode: "SOD-1", userId: u }).ok, true);
});

test("el super usuario puede, pero queda señalado", () => {
  // Concentra todo por definición del rol. Se le permite y se marca: un
  // permiso que no deja rastro es indistinguible de un control que no existe.
  const u = db.prepare(`INSERT INTO users (username,password,role,name,email,active, organization_id)
    VALUES ('sod_super','x','SUPER_ADMIN','Super','sup@t.local',1, (SELECT id FROM organizations WHERE code='GLV'))`).run().lastInsertRowid;

  me.recordCertificate({ lotCode: "SOD-2", scheme: "HALAL", bodyCode: "CIRA",
    certificateNumber: "H-SOD2", validUntil: FUTURO, userId: u });

  const r = me.selfReleaseCheck({ lotCode: "SOD-2", userId: u, userRole: "SUPER_ADMIN" });
  assert.equal(r.ok, true);
  assert.equal(r.override, "SUPER_ADMIN");
  assert.deepEqual(r.schemes, ["HALAL"]);
});

test("sin lote o sin usuario el control no inventa un bloqueo", () => {
  assert.equal(me.selfReleaseCheck({ lotCode: null, userId: 1 }).ok, true);
  assert.equal(me.selfReleaseCheck({ lotCode: "SOD-1", userId: null }).ok, true);
});
