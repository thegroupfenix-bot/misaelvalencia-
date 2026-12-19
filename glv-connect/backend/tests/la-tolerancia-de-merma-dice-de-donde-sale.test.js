"use strict";
// GOS-507 · LA TOLERANCIA DE MERMA, POR ETAPA Y CON SU FUNDAMENTO
//
// DE DÓNDE SALE, Y ES LA RESPUESTA DEL DUEÑO A LA P70
//
// No dio un número: dio el marco legal, y eso cambió la FORMA de lo
// construido. Yo tenía `toleranciaPct()` devolviendo UN valor para todo. La
// tolerancia depende de la etapa:
//
//   · Puerto y aduana — 5 %, Decreto 1165 de 2019, con justificación técnica
//     y báscula portuaria o draft survey.
//   · Terrestre — sin número legal; 0,2 % a 0,5 % de práctica, pactado.
//   · Ensacado — tablas T1/T2 de la Resolución SIC 32209 de 2020.
//
// LO QUE ESTA PRUEBA DEFIENDE, Y NO ES «QUE DEVUELVA UN NÚMERO»:
//
//   1. Que el 5 % venga con su fundamento. Cuando alguien pregunte de dónde
//      sale, la respuesta tiene que estar en el sistema. En una diferencia de
//      150 toneladas de urea, esa frase es la diferencia entre sustentar y
//      discutir.
//   2. Que las dos etapas SIN número lo digan, con el motivo, en vez de
//      devolver cero o un valor «típico».
//   3. Que no se invente el punto medio de un rango.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-tolerancias";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const T = require("../services/toleranciaMerma");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv.close());
const USUARIO = H.seed("tol_user", "SUPER_ADMIN");

describe("La tolerancia de merma", () => {

test("puerto y aduana: 5 %, y DICE de dónde sale", () => {
  const r = T.de("PUERTO_ADUANA");
  assert.equal(r.ok, true);
  assert.equal(r.aplicable, true);
  assert.equal(r.pct, 5);

  // El fundamento es la mitad del valor de esto. Un 5 % sin norma detrás es
  // un número que alguien tecleó.
  assert.match(r.fundamento, /1165/);
  assert.match(r.fundamento, /granel/i);
  assert.match(r.fundamento, /faltantes o excesos/i);

  // Y el soporte que la norma exige, porque estar dentro del 5 % no basta:
  // sin la certificación la diferencia puede generar sanción.
  assert.match(r.exige_soporte, /b[aá]scula|calados|draft/i);
  assert.match(r.nota ?? r.por_que_no ?? "", /sanci/i);
});

test("terrestre: NO inventa el punto medio del rango", () => {
  // El dueño dio 0,2 % a 0,5 %. Elegir 0,35 por estar en medio sería
  // inventarse una condición comercial, y el número se vería igual de
  // correcto que uno pactado.
  const r = T.de("TERRESTRE");
  assert.equal(r.ok, true);
  assert.equal(r.aplicable, false, "sin porcentaje pactado no se aplica nada");
  assert.equal(r.pct, null);
  assert.equal(T.pctDe("TERRESTRE"), null);

  // Pero sí entrega el rango, para que quien configure tenga referencia en
  // vez de quedarse sin nada.
  assert.equal(r.pct_min, 0.2);
  assert.equal(r.pct_max, 0.5);
  assert.match(r.detail, /0\.2|0,2/);
  assert.match(r.fundamento, /1010|Código de Comercio/i);
});

test("ensacado: tampoco se reduce a un número", () => {
  // T1 y T2 son tablas por peso nominal. Convertirlas en un porcentaje sería
  // decir algo falso con forma de dato.
  const r = T.de("ENSACADO");
  assert.equal(r.aplicable, false);
  assert.equal(r.pct, null);
  assert.equal(r.pct_min, null, "y acá ni siquiera hay rango que ofrecer");
  assert.match(r.fundamento, /32209/);
  assert.match(r.por_que_no, /tablas|T1|T2/i);
});

test("nunca devuelve cero en lugar de «no sé»", () => {
  // Es la trampa de todo este trabajo. Cero significaría «no se admite
  // ninguna diferencia», que es falso y bloquearía cada acta de granel. El
  // nulo explicado es la única respuesta honesta.
  for (const e of T.ETAPAS) {
    const r = T.de(e);
    assert.notEqual(r.pct, 0, `${e} no puede devolver cero como tolerancia`);
    if (!r.aplicable) {
      assert.equal(r.pct, null);
      assert.ok((r.por_que_no || "").length > 20,
        `${e} no aplica y tiene que explicar por qué, no solo callarse`);
    }
  }
});

test("una etapa inventada se rechaza nombrando las tres", () => {
  const r = T.de("MARITIMO_INTERNO");
  assert.equal(r.ok, false);
  assert.equal(r.error, "ETAPA_DESCONOCIDA");
  assert.deepEqual(r.etapas, ["PUERTO_ADUANA", "TERRESTRE", "ENSACADO"]);
});

test("las tres etapas se pueden listar, y solo una es aplicable hoy", () => {
  // El contrapeso de todo lo anterior. Si mañana alguien «arregla» el
  // servicio devolviendo un número para las tres, esta prueba se pone roja y
  // obliga a mirar si de verdad llegaron los datos o si se inventaron.
  const todas = T.todas();
  assert.equal(todas.length, 3);
  const aplicables = todas.filter((x) => x.aplicable).map((x) => x.etapa);
  assert.deepEqual(aplicables, ["PUERTO_ADUANA"],
    "hoy solo el descargue de buque tiene porcentaje legal único; si esto " +
    "cambia es porque llegó un dato nuevo, y hay que comprobar de dónde salió");
});


test("por HTTP se pueden consultar las tres, con su fundamento", async () => {
  // Quien recibe un buque tiene derecho a ver de dónde sale el 5 % sin ir a
  // buscar un decreto. Y a ver que el trayecto terrestre NO tiene porcentaje,
  // en vez de suponer que el sistema está comparando algo que no compara.
  const r = await call("GET", "/procurement/tolerancias-merma",
                       { token: USUARIO.token });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.equal(r.body.tolerancias.length, 3);

  const puerto = r.body.tolerancias.find((x) => x.etapa === "PUERTO_ADUANA");
  assert.equal(puerto.pct, 5);
  assert.match(puerto.fundamento, /1165/);

  const terrestre = r.body.tolerancias.find((x) => x.etapa === "TERRESTRE");
  assert.equal(terrestre.aplicable, false);
  assert.ok(terrestre.por_que_no.length > 20,
    "y dice por qué no aplica, que es lo que evita suponer que sí");
});

});
