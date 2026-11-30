"use strict";
// Regresión del flujo LIVE_ANIMALS sobre módulos existentes (datos ficticios).
process.env.DB_PATH = ":memory:";
process.env.NODE_ENV = "test";
const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const request = require("supertest");
const bcrypt = require("bcryptjs");
const app = require("../server");
const db = require("../db/database");

describe("LIVE_ANIMALS flow (ficticio)", () => {
  let admin, cfo, logi, cli1, cli2, sup;
  let c1, c2, opId, opNumber, op2Id, zoneId, fixId;

  before(async () => {
    const h = (p) => bcrypt.hashSync(p, 10);
    const ins = db.prepare("INSERT INTO users (username,password,name,email,role,active) VALUES (?,?,?,?,?,1)");
    const a = ins.run("la_admin", h("Pass1!"), "LA Admin", "la_admin@t.com", "CORPORATE_ADMIN");
    ins.run("la_cfo", h("Pass1!"), "LA CFO", "la_cfo@t.com", "CFO");
    ins.run("la_logi", h("Pass1!"), "LA Logi", "la_logi@t.com", "LOGISTICS");
    const u1 = ins.run("la_cli1", h("Pass1!"), "LA C1", "la_c1@t.com", "CLIENT");
    const u2 = ins.run("la_cli2", h("Pass1!"), "LA C2", "la_c2@t.com", "CLIENT");
    const us = ins.run("la_sup", h("Pass1!"), "LA Sup", "la_s@t.com", "SUPPLIER");
    const ic = db.prepare("INSERT INTO clients (name,type,created_by) VALUES (?,?,?)");
    c1 = ic.run("Cliente Ficticio A", "exporter", a.lastInsertRowid).lastInsertRowid;
    c2 = ic.run("Cliente Ficticio B", "exporter", a.lastInsertRowid).lastInsertRowid;
    const lk = db.prepare("UPDATE users SET linked_client_id=? WHERE id=?");
    lk.run(c1, u1.lastInsertRowid); lk.run(c2, u2.lastInsertRowid); lk.run(c2, us.lastInsertRowid);
    const login = async (u) => (await request(app).post("/auth/login").send({ username: u, password: "Pass1!" })).headers["set-cookie"];
    admin = await login("la_admin"); cfo = await login("la_cfo"); logi = await login("la_logi");
    cli1 = await login("la_cli1"); cli2 = await login("la_cli2"); sup = await login("la_sup");
  });

  test("LA-1: operación SHEEP con cabezas, origen/destino y cuarentena se crea y persiste", async () => {
    const r = await request(app).post("/operations-logistics").set("Cookie", admin).send({
      source_type: "MANUAL", client_id: c1, product_code: "SHEEP", product_name: "Ovinos ficticios",
      quantity: 500, unit: "cabezas", incoterm: "FOB", origin_country: "Brazil", destination_country: "UAE",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    opId = r.body.id; opNumber = r.body.operation_number;
    const row = db.prepare("SELECT * FROM logistics_ops WHERE id=?").get(opId);
    assert.equal(row.product_code, "SHEEP");
    assert.equal(row.quantity, 500);
    assert.equal(row.unit, "cabezas");
    assert.equal(row.origin_country, "Brazil");
    assert.equal(row.destination_country, "UAE");
    const pm = db.prepare("SELECT category FROM product_master WHERE product_code='SHEEP'").get();
    assert.equal(pm.category, "LIVE_ANIMALS");
  });

  test("LA-2: zona QUARANTINE vinculada a la operación y evidencia ligada", async () => {
    const z = await request(app).post("/visual-evidence/zones").set("Cookie", admin)
      .send({ name: "Cuarentena ficticia", zone_type: "QUARANTINE", operation_id: opNumber });
    assert.equal(z.status, 201, JSON.stringify(z.body));
    zoneId = z.body.zone.id;
    assert.equal(z.body.zone.zone_type, "QUARANTINE");
    const e = await request(app).post("/visual-evidence").set("Cookie", admin).send({
      zone_id: zoneId, operation_id: opNumber, source: "MANUAL", visibility: "INTERNAL",
      description: "Foto lote ficticio", file_url: "https://example.com/x.jpg", file_type: "image/jpeg",
    });
    assert.equal(e.status, 201, JSON.stringify(e.body));
    const row = db.prepare("SELECT operation_id FROM visual_evidence WHERE id=?").get(e.body.evidence.id);
    assert.equal(row.operation_id, opNumber);
  });

  test("LA-3: conteo de embarque con diferencia crea discrepancia e incidente en la operación", async () => {
    const r = await request(app).post("/visual-evidence/count-events").set("Cookie", admin)
      .send({ zone_id: zoneId, operation_id: opNumber, count_type: "MANUAL", expected_count: 500, actual_count: 497 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = db.prepare("SELECT difference FROM count_discrepancies WHERE count_event_id=?").get(r.body.count_event.id);
    assert.equal(d.difference, -3);
    const inc = db.prepare("SELECT COUNT(*) c FROM logistics_incidents WHERE op_id=?").get(opId);
    assert.ok(inc.c >= 1);
  });

  test("LA-4: aislamiento CLIENT — otro cliente recibe 403; propio ve solo tras DOCUMENTOS sin campos internos", async () => {
    await request(app).patch(`/operations-logistics/${opId}/status`).set("Cookie", admin).send({ status: "DOCUMENTOS" });
    const hidden = await request(app).get(`/operations-logistics/${opId}`).set("Cookie", cli1);
    assert.equal(hidden.status, 403);
    await request(app).patch(`/operations-logistics/${opId}/status`).set("Cookie", admin).send({ status: "BOOKING" });
    const other = await request(app).get(`/operations-logistics/${opId}`).set("Cookie", cli2);
    assert.equal(other.status, 403);
    const own = await request(app).get(`/operations-logistics/${opId}`).set("Cookie", cli1);
    assert.equal(own.status, 200);
    assert.equal(own.body.quantity, 500);
    assert.equal(own.body.unit, "cabezas");
    for (const k of ["audit", "tasks", "assignments", "created_by", "responsible_username"])
      assert.equal(own.body[k], undefined, `CLIENT no debe ver ${k}`);
  });

  test("LA-5: aislamiento SUPPLIER — lista vacía de operaciones ajenas y sin acceso a buques/carga/IA/conteos", async () => {
    const list = await request(app).get("/operations-logistics").set("Cookie", sup);
    assert.equal(list.status, 200);
    assert.ok(list.body.every(o => o.client_id === c2), "SUPPLIER solo ve operaciones de su cliente vinculado");
    assert.equal((await request(app).get(`/operations-logistics/${opId}`).set("Cookie", sup)).status, 403);
    assert.equal((await request(app).get("/vessel-charter/fixtures").set("Cookie", sup)).status, 403);
    assert.equal((await request(app).post("/cargo-intelligence/calculations").set("Cookie", sup)
      .send({ reference: "X", logistics_op_id: opId, mode: "bulk" })).status, 403);
    assert.equal((await request(app).get("/visual-evidence/ai-providers").set("Cookie", sup)).status, 403);
    assert.equal((await request(app).post("/visual-evidence/count-events").set("Cookie", sup)
      .send({ zone_id: zoneId, operation_id: opNumber, count_type: "MANUAL", expected_count: 1, actual_count: 1 })).status, 403);
  });

  test("LA-6: evidencia INTERNAL no es visible para CLIENT; AI providers deshabilitados", async () => {
    const r = await request(app).get("/visual-evidence").set("Cookie", cli1);
    assert.ok([200, 403].includes(r.status));
    if (r.status === 200) {
      const rows = Array.isArray(r.body) ? r.body : (r.body.evidence || []);
      assert.ok(rows.every(e => e.visibility === "CLIENT_VISIBLE"));
    }
    assert.equal(db.prepare("SELECT COUNT(*) c FROM ve_ai_providers WHERE enabled=1").get().c, 0);
  });

  test("LA-7: fixture vinculado a la operación — LOGISTICS sin costos/márgenes, CFO con costos", async () => {
    const v = await request(app).post("/vessel-charter/vessels").set("Cookie", admin)
      .send({ imo_number: "IMO9900777", vessel_name: "MV Ficticio Livestock", vessel_type: "OTHER", flag: "PA", dwt: 9000, year_built: 2005 });
    assert.ok([200, 201].includes(v.status), JSON.stringify(v.body));
    const f = await request(app).post("/vessel-charter/fixtures").set("Cookie", admin).send({
      operation_id: opId, vessel_id: v.body.id, cargo_description: "Ovinos ficticios", cargo_quantity: 500,
      cargo_unit: "cabezas", loading_port: "Santos", discharge_port: "Jebel Ali",
    });
    assert.equal(f.status, 201, JSON.stringify(f.body));
    fixId = f.body.id;
    await request(app).patch(`/vessel-charter/fixtures/${fixId}`).set("Cookie", admin)
      .send({ voyage_cost_usd: 111111, expected_margin_usd: 2222 });
    const l = await request(app).get(`/vessel-charter/fixtures/${fixId}`).set("Cookie", logi);
    if (l.status === 200) {
      assert.equal(l.body.voyage_cost_usd, undefined);
      assert.equal(l.body.expected_margin_usd, undefined);
    } else assert.ok([403].includes(l.status));
    const c = await request(app).get(`/vessel-charter/fixtures/${fixId}`).set("Cookie", cfo);
    assert.equal(c.status, 200);
    assert.equal(c.body.voyage_cost_usd, 111111);
    const list = await request(app).get("/vessel-charter/fixtures").set("Cookie", logi);
    if (list.status === 200) assert.ok(JSON.stringify(list.body).indexOf("111111") === -1);
  });

  test("LA-8: navegación (estática) — etiqueta única, Buques/Carga ocultos a CLIENT/SUPPLIER, unidad cabezas", () => {
    const app_ = fs.readFileSync(path.join(__dirname, "../../frontend/src/App.jsx"), "utf8");
    const ops = fs.readFileSync(path.join(__dirname, "../../frontend/src/components/OperationsLogistics.jsx"), "utf8");
    const labels = [...app_.matchAll(/\{ id: "([\w-]+)",\s+icon: "[\w-]+",\s+label: "([^"]+)" \}/g)];
    const opLabels = labels.filter(m => ["operations", "operations-logistics"].includes(m[1])).map(m => m[2]);
    assert.equal(opLabels.length, 2);
    assert.notEqual(opLabels[0], opLabels[1], "etiquetas de navegación duplicadas");
    assert.match(app_, /!isMediaOnly && !isExternal \? \[\{ id: "vessel-charter"/);
    assert.match(app_, /!isMediaOnly && !isExternal \? \[\{ id: "cargo-intelligence"/);
    assert.match(ops, /const isClient = user\?\.role === "CLIENT" \|\| user\?\.role === "SUPPLIER"/);
    assert.match(ops, /UNITS\s*=\s*\[[^\]]*"cabezas"/);
  });
});
