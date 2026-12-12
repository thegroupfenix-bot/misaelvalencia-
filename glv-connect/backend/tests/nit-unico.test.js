"use strict";
// GOS-63 · Defecto 51 de la auditoría de funcionalidad: el mismo NIT en dos
// clientes distintos.
//
// EL DEFECTO
//
// El comercial no encuentra al cliente buscando por nombre —está escrito
// «S.A.S.» y él busca «SAS»— y lo crea de nuevo. A partir de ahí hay dos
// expedientes, dos carteras y dos historiales del mismo contribuyente, y el KYC
// se hace sobre uno de los dos sin que nadie sepa cuál.
//
// `legal_entities` tenía UNIQUE(legal_name, country_code) y se defendía. El
// maestro de clientes, que es el que más se teclea, era el que no lo tenía.
//
// POR QUÉ NO BASTABA EL ÍNDICE QUE RECOMENDÓ LA AUDITORÍA
//
// Recomendó «índice único sobre `tax_id` cuando no es nulo». No habría servido,
// y por la misma razón por la que el defecto existe: el mismo dato se escribe
// de formas distintas. 890480181-1, 890.480.181-1 y 8904801811 son el mismo
// contribuyente, y un índice sobre el texto las deja pasar todas.
//
// Por eso la comparación va sobre una forma canónica —solo los dígitos— y el
// texto tecleado se conserva, que es lo que aparece en los documentos.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-nit";

const db = require("../db/database");
const nit = require("../utils/nit");

// ─── El dígito de verificación, antes que nada ──────────────────────────────

test("el dígito de verificación reproduce NITs comprobables", () => {
  // COMPROBADO CONTRA FUENTE ANTES DE CONSTRUIR NADA ENCIMA
  //
  // El algoritmo son los factores primos del Estatuto Tributario aplicados de
  // DERECHA A IZQUIERDA, módulo 11, y el dígito es el resto si es 0 o 1 y
  // 11 − resto si es mayor.
  //
  // El sentido importa: hay documentación publicada que dice «de izquierda a
  // derecha» y da resultados distintos. Lo que fija el sentido es el ejemplo
  // trabajado de la DIAN —NIT 890903938, dígito 8— más estas entidades
  // públicas, cuyo NIT completo es verificable.
  const conocidos = {
    890903938: 8,   // el ejemplo publicado del cálculo
    899999061: 9,   // Ministerio de Hacienda
    860002964: 4,   // Banco de Bogotá
    899999115: 8,   // Universidad Nacional
    800197268: 4,
    830053105: 3,
  };
  for (const [cuerpo, esperado] of Object.entries(conocidos)) {
    assert.equal(nit.digitoDeVerificacion(cuerpo), esperado,
      `el dígito de ${cuerpo} tiene que ser ${esperado}`);
  }
});

test("las cuatro formas de escribir el mismo NIT dan la misma forma canónica", () => {
  // Este es el defecto, en una línea.
  const formas = ["890903938-8", "890.903.938-8", "8909039388", "890903938 - 8"];
  const canonicas = new Set(formas.map(nit.normalizar));
  assert.equal(canonicas.size, 1,
    `cuatro formas del mismo NIT dieron ${canonicas.size} valores distintos: ` +
    `${[...canonicas].join(", ")}. Un índice único sobre el texto tecleado las ` +
    `habría dejado pasar todas, que es justo lo que pasaba.`);
  assert.equal([...canonicas][0], "8909039388");
});

test("el aviso del dígito NO sale donde no corresponde", () => {
  // El sistema registra compradores del exterior, cuyo identificador no es un
  // NIT y no lleva ese dígito. Un aviso que sale siempre se aprende a ignorar,
  // y en este repositorio ya hubo uno así.
  const extranjero = nit.revisar("DE123456789", { pais: "DE" });
  assert.equal(extranjero.aviso, undefined,
    "un identificador extranjero no debe disparar el aviso del dígito");
  assert.equal(extranjero.canonico, "123456789");

  // Y sí sale cuando el NIT viene con la forma de un NIT y el dígito no cuadra.
  const malCopiado = nit.revisar("890903938-7");
  assert.equal(malCopiado.digitoOk, false);
  assert.match(malCopiado.aviso, /debería ser 8/);

  // Nunca bloquea: devuelve la forma canónica igual.
  //
  // GOS-136 · El canónico YA NO lleva el dígito de verificación cuando venía
  // tras un separador: es el arreglo del hueco que GOS-86b midió —el mismo
  // contribuyente escrito con y sin su dígito daba dos canónicos y entraba dos
  // veces—. El dígito se sigue JUZGANDO sobre los dígitos completos, que es de
  // donde sale el aviso de arriba.
  assert.equal(malCopiado.canonico, "890903938");
});

test("un NIT correcto no trae aviso", () => {
  const bueno = nit.revisar("890.903.938-8", { pais: "CO" });
  assert.equal(bueno.digitoOk, true);
  assert.equal(bueno.aviso, undefined);
});

// ─── Por HTTP ───────────────────────────────────────────────────────────────

let seq = 0;
function usuario(nombre, rol) {
  const glv = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, glv)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const COMERCIAL = usuario("nit_com", "SUPER_ADMIN");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/clients", require("../routes/clients"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("EL DEFECTO 51, TAL COMO PASABA: el mismo NIT escrito distinto", async () => {
  const primero = await call("POST", "/clients", COMERCIAL, {
    name: "Exportadora del Caribe S.A.S.", country: "CO",
    tax_id: "890.903.938-8", email: "uno@caribe.co" });
  assert.equal(primero.status, 201, JSON.stringify(primero.body));

  // El comercial busca «SAS», no lo encuentra, y lo crea de nuevo. El NIT lo
  // escribe sin puntos, que es la otra mitad del defecto.
  const segundo = await call("POST", "/clients", COMERCIAL, {
    name: "Exportadora del Caribe SAS", country: "CO",
    tax_id: "8909039388", email: "dos@caribe.co" });

  assert.equal(segundo.status, 409,
    "la segunda alta tiene que rechazarse: es el mismo contribuyente escrito " +
    "de otra forma");
  assert.equal(segundo.body.error, "NIT_YA_REGISTRADO");

  // Y la respuesta trae al cliente que YA existe. Es lo que la persona
  // necesitaba: no quería crear un duplicado, quería encontrar a su cliente.
  assert.equal(segundo.body.cliente.id, primero.body.id);
  assert.match(segundo.body.detail, /Exportadora del Caribe S\.A\.S\./);
});

test("el doble clic en «crear cliente» no deja dos expedientes", async () => {
  const cuerpo = { name: "Doble Clic SAS", country: "CO",
                   tax_id: "899999061-9", email: "dc@t.co" };
  const a = await call("POST", "/clients", COMERCIAL, cuerpo);
  const b = await call("POST", "/clients", COMERCIAL, cuerpo);
  assert.equal(a.status, 201);
  assert.equal(b.status, 409, "el segundo clic tiene que rechazarse");
  assert.equal(b.body.cliente.id, a.body.id);
});

test("el texto tecleado se conserva tal cual, y la comparación es aparte", async () => {
  // Nadie quiere ver su NIT reformateado por el sistema: es lo que sale en los
  // documentos. Lo que se normaliza es la columna de comparación.
  const fila = db.prepare(
    "SELECT tax_id, tax_id_norm FROM clients WHERE name = 'Exportadora del Caribe S.A.S.'").get();
  assert.equal(fila.tax_id, "890.903.938-8");
  // GOS-136 · La columna de comparación guarda el CUERPO, sin el dígito de
  // verificación, porque el valor lo traía separado. Lo tecleado no cambia, que
  // es lo que esta prueba defiende.
  assert.equal(fila.tax_id_norm, "890903938");
});

test("dos clientes SIN NIT se pueden crear: dos nulos no son un duplicado", async () => {
  // Un comprador del exterior puede no tener identificador tributario. Si el
  // índice no fuera parcial, el segundo cliente sin NIT se rechazaría y no se
  // podría registrar a nadie del exterior.
  const a = await call("POST", "/clients", COMERCIAL, {
    name: "Gulf Trading LLC", country: "AE", email: "a@gulf.ae" });
  const b = await call("POST", "/clients", COMERCIAL, {
    name: "Levant Foods", country: "LB", email: "b@levant.lb" });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(b.status, 201, JSON.stringify(b.body));
});

test("un NIT con el dígito mal copiado se registra, pero avisa", async () => {
  // No bloquea: podría ser una cédula o un identificador de otro país. Pero lo
  // dice, porque un dígito mal copiado es lo que hace que el mismo cliente
  // entre dos veces con dos NITs distintos.
  //
  // GOS-136 · EL NIT DE ESTA PRUEBA CAMBIÓ, Y EL MOTIVO IMPORTA
  //
  // Usaba «890903938-7», que es el CUERPO del cliente que la prueba de arriba
  // ya registró con su dígito correcto. Desde este commit las dos formas se
  // reconocen como el mismo contribuyente —es justo el arreglo—, así que el
  // alta se rechaza con NIT_YA_REGISTRADO y la prueba medía otra cosa.
  //
  // Lo correcto es un contribuyente que no esté registrado: así lo que se mide
  // vuelve a ser el AVISO del dígito, que es lo que esta prueba defiende.
  const r = await call("POST", "/clients", COMERCIAL, {
    name: "Dígito Dudoso SAS", country: "CO", tax_id: "811004530-7" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.aviso, /dígito de verificación/);
});

test("la búsqueda por NIT encuentra al cliente antes de dejar crear otro", async () => {
  // Es la mitad de pantalla que la auditoría pidió: «en la pantalla, búsqueda
  // por NIT antes de dejar crear».
  const r = await call("GET", "/clients/por-nit/8909039388", COMERCIAL);
  assert.equal(r.status, 200);
  assert.equal(r.body.encontrado, true);
  assert.equal(r.body.cliente.name, "Exportadora del Caribe S.A.S.");

  // Y busca igual escrito de cualquier forma.
  const conPuntos = await call("GET", "/clients/por-nit/890.903.938-8", COMERCIAL);
  assert.equal(conPuntos.body.cliente.id, r.body.cliente.id);
});

test("no encontrarlo responde 200 y no 404", async () => {
  // No encontrarlo es una respuesta legítima a la pregunta, no un error. Un 404
  // haría que el formulario mostrara un fallo donde lo que hay es vía libre.
  const r = await call("GET", "/clients/por-nit/900000000-1", COMERCIAL);
  assert.equal(r.status, 200);
  assert.equal(r.body.encontrado, false);
  assert.equal(r.body.cliente, null);
});

test("cambiar el NIT al de otro cliente se rechaza: la puerta de atrás", async () => {
  // Sin esto el defecto entra igual: se crea el cliente sin NIT —que el alta
  // permite— y después se le pone el NIT de otro.
  const sinNit = await call("POST", "/clients", COMERCIAL, {
    name: "Puerta Atrás SAS", country: "CO", email: "pa@t.co" });
  assert.equal(sinNit.status, 201);

  const r = await call("PUT", `/clients/${sinNit.body.id}`, COMERCIAL,
    { tax_id: "8909039388" });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "NIT_YA_REGISTRADO");
  assert.match(r.body.detail, /acción DUPLICATE/);
});

test("guardar la ficha sin tocar el NIT no la deja sin forma canónica", async () => {
  // EL DEFECTO QUE ESTO IMPIDE, Y QUE ES SUTIL
  //
  // Si el UPDATE escribiera la forma canónica recalculada sin COALESCE, un
  // guardado que no manda `tax_id` la pondría en nulo. La fila quedaría fuera
  // del índice único y el cliente podría volver a duplicarse: la protección se
  // apagaría sola al editar cualquier otra cosa.
  const antes = db.prepare(
    "SELECT id, tax_id_norm FROM clients WHERE name = 'Doble Clic SAS'").get();
  assert.ok(antes.tax_id_norm);

  const r = await call("PUT", `/clients/${antes.id}`, COMERCIAL,
    { phone: "+57 300 0000000" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const despues = db.prepare(
    "SELECT tax_id_norm FROM clients WHERE id = ?").get(antes.id);
  assert.equal(despues.tax_id_norm, antes.tax_id_norm,
    "guardar el teléfono no puede apagar la protección del NIT");
});

test("un cliente marcado como DUPLICATE libera su NIT para el canónico", async () => {
  // Los resueltos no cuentan: ya se decidieron a favor de otro registro, y
  // volver a tropezar con ellos impediría registrar al bueno.
  const viejo = await call("POST", "/clients", COMERCIAL, {
    name: "Resuelto SAS", country: "CO", tax_id: "830053105-3" });
  assert.equal(viejo.status, 201);

  db.prepare("UPDATE clients SET lifecycle_status = 'DUPLICATE' WHERE id = ?")
    .run(viejo.body.id);

  const nuevo = await call("POST", "/clients", COMERCIAL, {
    name: "Canónico SAS", country: "CO", tax_id: "830053105-3" });
  assert.equal(nuevo.status, 201,
    "el NIT de un registro ya marcado como duplicado tiene que quedar libre");
});

test("los NITs repetidos que ya estén en la base se pueden listar", async () => {
  // Es lo que hace falta para resolverlos con la acción DUPLICATE, y lo que el
  // arranque pide cuando el índice único no se pudo crear por tenerlos.
  const r = await call("GET", "/clients/nit-duplicados", COMERCIAL);
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.grupos, "number");
  // Con la protección puesta no debería haber ninguno nuevo.
  assert.equal(r.body.grupos, 0, JSON.stringify(r.body.duplicados));
  assert.match(r.body.nota, /índice único/);
});

test("el índice único de la base existe y es parcial", () => {
  // La protección de aplicación responde con un mensaje útil; el índice es el
  // que aguanta dos peticiones simultáneas, que es lo que de verdad pasa con un
  // doble clic rápido y lo que va a pasar con PostgreSQL.
  const idx = db.prepare("PRAGMA index_list(clients)").all()
    .find(i => i.name === "idx_clients_tax_id_norm");
  assert.ok(idx, "el índice único sobre el NIT normalizado tiene que existir");
  assert.equal(idx.unique, 1);
  assert.equal(idx.partial, 1,
    "tiene que ser parcial: dos clientes sin NIT no son un duplicado");
});

// ─── GOS-136 · EL HUECO DEL DÍGITO DE VERIFICACIÓN, CERRADO ─────────────────

test("GOS-136: el mismo contribuyente, en sus tres formas, choca", async () => {
  // Lo que GOS-86b midió y dejó anotado: «900123456-1» y «900123456» no
  // chocaban porque el canónico se llevaba el dígito pegado, así que entraban
  // dos expedientes del mismo contribuyente.
  //
  // Lo que desbloqueó el arreglo fue la respuesta C5 del dueño —«mantener el
  // primero y detener la activación del nuevo informando NIT en uso»—: lo que
  // faltaba no era la técnica, era saber cuál de los dos sobrevive.
  const a = await call("POST", "/clients", COMERCIAL, {
    name: "Tres Formas SAS", country: "CO", tax_id: "900373913-4" });
  assert.equal(a.status, 201, JSON.stringify(a.body));

  for (const forma of ["900373913", "9003739134", "900.373.913-4"]) {
    const r = await call("POST", "/clients", COMERCIAL, {
      name: `Tres Formas otra vez ${forma}`, country: "CO", tax_id: forma });
    assert.equal(r.status, 409, `«${forma}» es el mismo contribuyente: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "NIT_YA_REGISTRADO");
    assert.equal(r.body.cliente.id, a.body.id,
      "y la respuesta trae el expediente que YA existe, que es lo que la " +
      "persona venía a buscar");
  }
});

test("GOS-136: la búsqueda por NIT encuentra las tres formas", async () => {
  // La mitad de pantalla: «búsqueda por NIT antes de dejar crear». Si la
  // búsqueda no encuentra lo que el alta va a rechazar, la persona teclea el
  // expediente completo para que se lo nieguen al final.
  for (const forma of ["900373913", "9003739134", "900.373.913-4"]) {
    const r = await call("GET", `/clients/por-nit/${encodeURIComponent(forma)}`, COMERCIAL);
    assert.equal(r.status, 200);
    assert.equal(r.body.encontrado, true, `la búsqueda no encontró «${forma}»`);
    assert.equal(r.body.cliente.name, "Tres Formas SAS");
  }
});

test("GOS-136: dos contribuyentes DISTINTOS siguen entrando", () => {
  // El piso, y la mitad que me preocupaba: ampliar la comparación no puede
  // fusionar a dos que no son el mismo.
  const n = require("../utils/nit");
  const formasA = n.formasComparables("900111111-1");
  const formasB = n.formasComparables("900222222-2");
  assert.equal(formasA.some(f => formasB.includes(f)), false,
    "dos NITs distintos no pueden compartir una forma comparable");
});

test("GOS-136: el informe de duplicados agrupa por contribuyente", async () => {
  // EL DEFECTO: agrupaba por `tax_id_norm` exacto, así que el mismo
  // contribuyente escrito con y sin dígito aparecía como dos grupos de uno
  // —o sea, como ningún duplicado— y el informe decía «no hay repetidos» con
  // los repetidos adentro.
  //
  // Se siembran dos filas a mano porque el alta ya NO deja crear la segunda:
  // son las que el hueco dejó entrar antes de cerrarse, que es exactamente a
  // quienes este informe tiene que encontrar.
  db.prepare(`INSERT INTO clients (type, name, country, tax_id, tax_id_norm)
              VALUES ('buyer','Vieja Con DV','CO','830074848-7','8300748487')`).run();
  db.prepare(`INSERT INTO clients (type, name, country, tax_id, tax_id_norm)
              VALUES ('buyer','Vieja Sin DV','CO','830074848','830074848')`).run();

  const r = await call("GET", "/clients/nit-duplicados", COMERCIAL);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const grupo = r.body.duplicados.find(g => g.clientes.some(c => c.name === "Vieja Con DV"));
  assert.ok(grupo, `el informe no encontró la pareja: ${JSON.stringify(r.body.duplicados)}`);
  assert.equal(grupo.cuantos, 2);
  assert.deepEqual(grupo.escrito_como.sort(), ["830074848", "830074848-7"],
    "el informe dice CÓMO está escrito cada uno, que es lo que explica por qué " +
    "son el mismo");
});
