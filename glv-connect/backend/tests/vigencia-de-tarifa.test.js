"use strict";
// GOS-278 · Defecto 11 · La vigencia de una tarifa se LEE, no se compara como texto
//
// EL DEFECTO, Y POR QUÉ ES DE LOS QUE NO SE VEN
//
// `routes/tariffs.js` comparaba `b.valid_until < b.valid_from` entre cadenas
// crudas al dar de alta, y `t.valid_until < today` al listar. Con fechas bien
// formadas en AAAA-MM-DD la comparación lexicográfica es CORRECTA — el
// problema es que nadie comprobaba el formato.
//
// Consecuencia, medida: «31/12/2026» es menor que «2026-01-01» como texto, así
// que pasaba la validación del rango y quedaba guardada. Y después, en el
// listado, «31/12/2026» < hoy también es cierto como texto, **así que una
// tarifa vigente hasta fin de año salía marcada como VENCIDA** y nadie podía
// cotizar con ella.
//
// Nada fallaba, nada daba error: la tarifa simplemente dejaba de servir.
//
// LO QUE ESTA PRUEBA AFIRMA
//
// Que la fecha mal formada se RECHAZA al entrar —que es donde se corrige
// barato— y que la bien formada sigue entrando y no sale marcada como vencida.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-vigencia-tarifa";

const H = require("./helpers/func-harness");
const fechaLocal = require("../utils/fechaLocal");

let srv, pedir, jefe;

test("montaje", async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; pedir = H.client(s.base);
  jefe = H.seed("gos278_tarifas", "SUPER_ADMIN");
});

let n = 0;
const alta = (cuerpo) => {
  n += 1;
  return pedir("POST", "/tariffs", { token: jefe.token,
    body: { code: `T278-${n}`, name: "Tarifa GOS-278", provider: "Terminal X",
            currency: "COP", ...cuerpo } });
};

test("una fecha en formato colombiano se RECHAZA al entrar", async () => {
  const r = await alta({ valid_from: "2026-01-01", valid_until: "31/12/2026" });
  assert.equal(r.status, 400,
    `«31/12/2026» entró: como texto es MENOR que «2026-01-01», así que pasaba ` +
    `la validación del rango y después salía marcada como vencida`);
  assert.equal(r.body.error, "FECHA_INVALIDA");
  assert.equal(r.body.campo, "valid_until");
  assert.match(r.body.detail, /AAAA-MM-DD/,
    "el rechazo tiene que decir qué formato se espera");
});

test("un día que no existe en el calendario también", async () => {
  // `Date.parse("2026-02-31")` no falla: devuelve el 3 de marzo. Guardar eso
  // haría que la tarifa venciera dos días después de lo que alguien escribió.
  const r = await alta({ valid_from: "2026-02-31" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "FECHA_INVALIDA");
  assert.match(r.body.detail, /calendario/i);
});

test("la vigencia que termina antes de empezar se rechaza, con las dos fechas", async () => {
  const r = await alta({ valid_from: "2026-06-01", valid_until: "2026-05-31" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "INVALID_VALIDITY_RANGE");
  assert.equal(r.body.valid_from, "2026-06-01");
  assert.equal(r.body.valid_until, "2026-05-31",
    "el rechazo trae las dos fechas: sin ellas, quien lo lee no sabe cuál corregir");
});

test("una tarifa bien formada entra y NO sale marcada como vencida", async () => {
  // La otra mitad: rechazar lo mal formado no puede haber roto el alta normal
  // ni el cálculo de vencimiento.
  const futuro = "2099-12-31";
  const r = await alta({ valid_from: "2020-01-01", valid_until: futuro });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const lista = await pedir("GET", "/tariffs", { token: jefe.token });
  assert.equal(lista.status, 200);
  const mia = (lista.body.tariffs || lista.body || []).find(t => t.id === r.body.id);
  assert.ok(mia, `la tarifa no apareció: ${JSON.stringify(lista.body).slice(0, 200)}`);
  assert.equal(mia.expired, false,
    "una tarifa vigente hasta 2099 no puede salir vencida");
  assert.equal(mia.valid_until, futuro, "y la fecha se guarda normalizada");
});

test("sin fecha de fin, la tarifa entra y no está vencida", async () => {
  const r = await alta({ valid_from: "2020-01-01" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const lista = await pedir("GET", "/tariffs", { token: jefe.token });
  const mia = (lista.body.tariffs || lista.body || []).find(t => t.id === r.body.id);
  assert.equal(mia.valid_until, null, "sin fin es «sin vencimiento», no una cadena vacía");
  assert.equal(mia.expired, false);
});

test("el lector de días es el del sistema, no una copia", () => {
  // Si alguien escribiera otra validación de fechas acá, esta prueba no lo
  // notaría: lo que la ata al lector compartido es que el mensaje de error
  // venga de él.
  const r = fechaLocal.leerDia("31/12/2026", { campo: "valid_until" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "FECHA_INVALIDA");
  assert.equal(fechaLocal.leerDia("2026-02-31").ok, false,
    "el 31 de febrero no existe, aunque `Date.parse` lo acomode al 3 de marzo");
  assert.equal(fechaLocal.leerDia("2026-12-31").ok, true);
});

test("cierre", () => { srv?.close(); });
