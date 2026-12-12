"use strict";
// GOS-75 · El código de operación es un consecutivo, no un conteo de filas.
//
// EL DEFECTO
//
// `routes/operations.js` numeraba con `COUNT(*) FROM operations` + 1. Eso no
// es un consecutivo. Si se borra una operación el conteo baja, la serie no, y
// el siguiente código REPITE uno ya usado. Y `operations.id` es la llave
// primaria: el alta siguiente revienta contra la restricción con un error de
// base de datos en vez de emitir el código que sigue.
//
// El conteo era además GLOBAL, así que el número no tenía relación con la serie
// del prefijo que lleva: `BR-AV-2026-004` podía ser la primera exportación de
// animales vivos de Brasil del año.
//
// LO QUE ESTO NO HACE, A PROPÓSITO
//
// No renumera nada: los códigos ya emitidos se quedan como están, porque un
// código de operación puede estar citado en correos y documentos. Renumerar es
// decisión del dueño y sigue preguntada en docs/COLA_DE_TRABAJO.md.
//
// ─── GOS-131 · EL FORMATO DE LOS CÓDIGOS NUEVOS SÍ CAMBIA, Y POR QUÉ ────────
//
// Las series del sistema pasaron a numerar por empresa, y acá no es cosmético:
// `operations.id` es la LLAVE PRIMARIA. Con la serie compartida, la cuarta
// exportación de granos de Colombia de la SEGUNDA empresa del grupo pide
// `CO-GR-2026-004`, que la primera ya emitió, y el alta REVIENTA contra la
// restricción. No es un código feo: es una operación que no se puede crear.
//
// Así que un código nuevo sale `CO-GR-GLV-2026-004`. La prueba de abajo se
// llamaba «el formato no cambió» y ahora afirma lo contrario, con el motivo
// adentro: lo que esa prueba protegía era que NO SE RENUMERARA lo ya emitido
// —porque un código de operación está citado en correos—, y eso se conserva
// intacto: la serie nueva lleva otro prefijo, así que el `LIKE` no ve a los
// códigos viejos y ninguno se toca.
//
// Si el dueño prefiere la empresa en otro lugar del código, o no quiere verla
// ahí, es un cambio de formato y está anotado en docs/PREGUNTAS_ABIERTAS.md.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-codop";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

const db = require("../db/database");
const consecutivo = require("../services/consecutivo");

const ANIO = consecutivo.anioDeLaSerie();

let seq = 0;
function usuario(nombre, rol) {
  const org = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, org)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const JEFE = usuario("op_jefe", "SUPER_ADMIN");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/operations", require("../routes/operations"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function crear(cuerpo) {
  const res = await fetch(`${base}/operations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${JEFE.token}` },
    body: JSON.stringify(cuerpo),
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const GRANO_CO = { product_category: "COMMODITIES", origin_country: "Colombia",
                   destination_country: "Egypt", currency: "USD" };

// ─── EL DEFECTO QUE ESTO CIERRA ─────────────────────────────────────────────

test("borrar una operación NO hace que el siguiente código repita uno usado", async () => {
  // Con el conteo de filas: se crean tres (001, 002, 003), se borra una, el
  // conteo vuelve a 2 y el siguiente código sale 003 —que ya existe—. Siendo
  // `id` la llave primaria, el alta revienta.
  const a = await crear(GRANO_CO);
  const b = await crear(GRANO_CO);
  const c = await crear(GRANO_CO);
  assert.equal(a.status, 201, JSON.stringify(a.body));
  const codigos = [a, b, c].map(r => r.body.operation?.id || r.body.id);
  assert.equal(new Set(codigos).size, 3, `códigos repetidos: ${codigos}`);

  // Se borra la del medio, que es el caso que rompía.
  db.prepare("DELETE FROM operations WHERE id = ?").run(codigos[1]);

  const d = await crear(GRANO_CO);
  assert.equal(d.status, 201, JSON.stringify(d.body));
  const nuevo = d.body.operation?.id || d.body.id;

  assert.ok(!codigos.includes(nuevo),
    `el código nuevo ${nuevo} repite uno ya emitido (${codigos}). El ` +
    `consecutivo está volviendo a contar filas.`);
  // Y sigue la serie: después de 003 va 004, no 003 otra vez.
  assert.equal(nuevo, `CO-GR-GLV-${ANIO}-004`);
});

test("cada prefijo lleva su propia serie, no un conteo global", async () => {
  // Con el conteo global, la primera operación de un prefijo nuevo heredaba el
  // número de todas las demás: la primera exportación de Brasil podía nacer
  // como 004.
  const br = await crear({ ...GRANO_CO, origin_country: "Brazil" });
  assert.equal(br.status, 201, JSON.stringify(br.body));
  assert.equal(br.body.operation?.id || br.body.id, `BR-GR-GLV-${ANIO}-001`,
    "una serie que nunca se usó arranca en 001");

  // Y la de Colombia sigue donde iba, sin que la de Brasil la mueva.
  const co = await crear(GRANO_CO);
  assert.equal(co.body.operation?.id || co.body.id, `CO-GR-GLV-${ANIO}-005`);
});

test("el formato: ORIGEN-CATEGORÍA-EMPRESA-AÑO-NNN con tres dígitos", async () => {
  // GOS-131 · La EMPRESA entra entre la categoría y el año, y el ancho de tres
  // dígitos se conserva. Lo que esta prueba protege sigue siendo el ancho y el
  // orden de los segmentos: cambiarlos otra vez, sin un motivo como el choque
  // de llave primaria, sería romper por gusto lo que ya funciona.
  const r = await crear({ ...GRANO_CO, product_category: "LIVE_ANIMALS",
                          origin_country: "Uruguay" });
  const id = r.body.operation?.id || r.body.id;
  assert.match(id, new RegExp(`^UY-AV-[A-Z]+-${ANIO}-\\d{3}$`),
    `el formato cambió: ${id}`);
});

test("una categoría o un origen que no están en la tabla dan OP y XX", async () => {
  // Conducta anterior que se conserva: el código sale igual en vez de fallar.
  // Un país nuevo no debe impedir abrir la operación.
  const r = await crear({ ...GRANO_CO, origin_country: "Senegal" });
  const id = r.body.operation?.id || r.body.id;
  assert.match(id, new RegExp(`^XX-GR-[A-Z]+-${ANIO}-\\d{3}$`), id);
});
