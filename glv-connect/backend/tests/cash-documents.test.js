"use strict";
// GOS-41 · Recibos de caja, egresos, caja menor y legalización de viáticos.
//
// LO QUE EL DUEÑO PIDIÓ
//
//   «Los recibos no solo aplican para transporte, aplican para compras en campo
//    cuando se está de viaje, viáticos de representación. Por eso te dije crear
//    módulos completos contables con todo por área. Que las áreas puedan cargar
//    información evita que envíen documentos por mail todo el tiempo.»
//
// LOS CUATRO SON EL MISMO OBJETO con dirección distinta, así que van en un
// módulo. Cuatro módulos habrían sido la misma lógica copiada cuatro veces.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-cash-documents";

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const db = require("../db/database");
const cj = require("../services/cashDocuments");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/cash-documents", require("../routes/cash-documents"));

describe("Caja, egresos, caja menor y viáticos", () => {

let server, base, ADMIN, JEFE, AGENTE;
const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const A = { organizationId: ORG, crossOrg: false };

let n = 0;
function usuario(rol, orgId = ORG) {
  const u = `cj_${++n}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,first_login,profile_completed)
    VALUES (?,'x',?,?,?,1,?,0,1)`).run(u, rol, `Persona ${n}`, `${u}@t.glv`, orgId)
    .lastInsertRowid;
  return { id, role: rol, token: jwt.sign({ id, username: u, role: rol },
    process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

before(() => new Promise(r => {
  ADMIN  = usuario("SUPER_ADMIN");
  JEFE   = usuario("CFO");
  AGENTE = usuario("AGENTE");
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

async function call(method, path, user, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json",
               ...(user ? { Cookie: `glv_token=${user.token}` } : {}) },
    ...(body !== undefined && method !== "GET" ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

let fondoSeq = 0;
const abrirFondo = (monto = 2000000) => cj.abrirFondo({
  fundCode: `CM-${++fondoSeq}`, name: `Caja menor ${fondoSeq}`, area: "GANADO",
  currency: "COP", assignedAmount: monto, organizationId: ORG, userId: ADMIN.id });

const gastoDeCampo = (fundId, over = {}) => ({
  doc_type: "RECIBO_CAJA_MENOR", fund_id: fundId,
  counterparty_name: "Tienda La Finca", concept: "Almuerzos de la cuadrilla",
  doc_date: "2026-12-07", currency: "COP", amount: 500000, ...over });

// ─── 1 · La dirección se DERIVA del tipo ────────────────────────────────────

test("la dirección la decide el tipo, no quien captura", async () => {
  // LA DECISIÓN QUE MÁS IMPORTA DEL MÓDULO.
  //
  // Si la dirección fuera un campo del formulario, existiría un «recibo de
  // caja» que SACA dinero: el saldo bajaría y el papel diría ingreso, y nada en
  // el documento diría que está al revés.
  //
  // Acá se manda `direction: "SALIDA"` en un recibo de caja a propósito, y se
  // ignora.
  const r = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", direction: "SALIDA",
    counterparty_name: "Cliente Agro", concept: "Abono a factura",
    doc_date: "2026-12-07", currency: "COP", amount: 100000 });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.direction, "ENTRADA", "un recibo de caja SIEMPRE entra");
  assert.equal(db.prepare("SELECT direction FROM cj_documents WHERE id = ?")
    .get(r.body.id).direction, "ENTRADA");
});

test("cada tipo tiene su dirección y su consecutivo", async () => {
  const t = await call("GET", "/cash-documents/types", ADMIN);
  assert.equal(t.status, 200);
  const porTipo = Object.fromEntries(t.body.tipos.map(x => [x.tipo, x]));
  assert.equal(porTipo.RECIBO_CAJA.direction, "ENTRADA");
  assert.equal(porTipo.COMPROBANTE_EGRESO.direction, "SALIDA");
  assert.equal(porTipo.RECIBO_CAJA_MENOR.direction, "SALIDA");
  assert.equal(porTipo.LEGALIZACION_VIATICOS.direction, "SALIDA");

  // Y los consecutivos no se mezclan: la lección de los puertos.
  const rc = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "X", concept: "y",
    doc_date: "2026-12-07", amount: 1000 });
  const ce = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "COMPROBANTE_EGRESO", counterparty_name: "X", concept: "y",
    doc_date: "2026-12-07", amount: 1000 });
  // GOS-480 · EXIGE EL SEGMENTO DE LA EMPRESA.
  //
  // Esta prueba fijaba `RC-2026-000001`, que es el formato de un comprobante
  // SIN empresa: el de un defecto de configuración, no el del sistema. Con esa
  // expresión habría seguido defendiendo que las dos empresas del grupo saquen
  // el MISMO número. Es el mismo error que cometieron nueve pruebas con el
  // consecutivo de despachos.
  //
  // Ahora exige el segmento, así que si un código volviera a salir sin él
  // —numerando sin decir de quién es el documento— esto se pone rojo.
  assert.match(rc.body.doc_number, /^RC-[A-Z]+-\d{4}-\d{6}$/,
    `el consecutivo tiene que llevar la empresa: ${rc.body.doc_number}`);
  assert.match(ce.body.doc_number, /^CE-[A-Z]+-\d{4}-\d{6}$/,
    `el consecutivo tiene que llevar la empresa: ${ce.body.doc_number}`);
});

// ─── 2 · El saldo del fondo nunca queda negativo ────────────────────────────

test("un gasto de campo descuenta del fondo de su área", async () => {
  const f = abrirFondo(2000000);
  assert.equal(f.balance, 2000000, "el fondo arranca con la plata que se entregó");

  const g = await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id));
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(g.body.saldo_del_fondo, 1500000);
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               1500000);
});

test("el saldo del fondo NO queda negativo", async () => {
  // Un fondo en rojo no es un fondo: es dinero que alguien puso de su bolsillo
  // o que no está.
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", ADMIN,
                       gastoDeCampo(f.id, { amount: 1500000 }));

  assert.equal(g.status, 400, JSON.stringify(g.body));
  assert.equal(g.body.error, "SALDO_INSUFICIENTE");
  assert.equal(g.body.quedaria, -500000);
  assert.match(g.body.detail, /alguien puso de su bolsillo/);
  assert.match(g.body.detail, /Reponga el fondo/,
    "el mensaje tiene que decir qué hacer, no solo que no");

  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               1000000, "y el saldo no se tocó");
});

test("un gasto por el saldo EXACTO sí pasa", () => {
  // El borde. Gastar el fondo completo es normal al final de un viaje; si el
  // límite fuera estricto, el último gasto se rechazaría sin razón.
  const f = abrirFondo(300000);
  const r = cj.crear({ ...{ docType: "RECIBO_CAJA_MENOR", fundId: f.id,
    counterpartyName: "T", concept: "c", docDate: "2026-12-07", currency: "COP",
    amount: 300000, organizationId: ORG, userId: ADMIN.id, alcance: A } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.saldo_del_fondo, 0);
});

test("el saldo guardado CUADRA con la suma de los movimientos", async () => {
  // Es el control que hace útil tener el saldo guardado. Un saldo que solo se
  // calcula siempre cuadra consigo mismo y no delata nada; dos números que
  // deberían coincidir sí delatan un movimiento perdido o aplicado dos veces.
  const f = abrirFondo(2000000);
  await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id, { amount: 300000 }));
  await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id, { amount: 450000 }));

  const v = await call("GET", `/cash-documents/funds/${f.id}/verify`, ADMIN);
  assert.equal(v.status, 200);
  assert.equal(v.body.cuadra, true);
  assert.equal(v.body.balance_guardado, 1250000);
  assert.equal(v.body.balance_calculado, 1250000);
  assert.equal(v.body.salidas, 750000);
});

// GOS-338 · Esta prueba se dio vuelta y quedó MÁS fuerte, con el motivo.
//
// Antes tocaba solo `cj_funds.balance` por SQL y exigía el mensaje de «los
// movimientos no cuadran». Al pasar la aritmética del fondo a unidades menores
// enteras —`balance_minor`— esta prueba se puso ROJA, y el hallazgo vale más
// que el cambio que lo produjo: con el saldo partido en dos columnas apareció
// una invariante nueva, «las dos dicen lo mismo», y NADA la comprobaba. Tocar
// una sola columna dejaba la conciliación diciendo «cuadra».
//
// Ahora se comprueban los DOS descuadres por separado, porque se arreglan de
// forma distinta: uno es revisar los movimientos, el otro es que alguien
// escribió una sola de las dos columnas.
test("un descuadre entre las DOS COLUMNAS del saldo se detecta y se nombra aparte", async () => {
  const f = abrirFondo(1000000);
  await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id, { amount: 100000 }));
  // Una corrección a mano, o un respaldo restaurado a medias: solo la decimal.
  db.prepare("UPDATE cj_funds SET balance = 50 WHERE id = ?").run(f.id);

  const v = await call("GET", `/cash-documents/funds/${f.id}/verify`, ADMIN);
  assert.equal(v.body.cuadra, false);
  assert.equal(v.body.espejo_de_acuerdo, false,
    "la columna entera dice 900000 y la decimal dice 50: no coinciden ENTRE SÍ");
  assert.equal(v.body.balance_guardado, 50);
  assert.equal(v.body.balance_calculado, 900000);
  assert.match(v.body.detail, /no coincide CONSIGO MISMO/,
    "el diagnóstico tiene que decir CUÁL de los dos descuadres es: revisar los " +
    "movimientos no arregla que alguien haya escrito una sola columna");
  assert.match(v.body.detail, /no se sabe cuánta plata hay/);
});

test("y un descuadre de los MOVIMIENTOS se detecta, que es para lo que existe", async () => {
  const f = abrirFondo(1000000);
  await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id, { amount: 100000 }));
  // Las DOS columnas movidas a la vez y de forma coherente: el saldo es
  // consistente consigo mismo y aun así no cuadra con los movimientos. Ése es
  // el descuadre que esta función existía para encontrar.
  db.prepare("UPDATE cj_funds SET balance = 50, balance_minor = 5000 WHERE id = ?")
    .run(f.id);

  const v = await call("GET", `/cash-documents/funds/${f.id}/verify`, ADMIN);
  assert.equal(v.body.cuadra, false);
  assert.equal(v.body.espejo_de_acuerdo, true,
    "las dos columnas concuerdan: el problema no es el saldo consigo mismo");
  assert.equal(v.body.comparacion, "EXACTA_EN_UNIDADES_MENORES",
    "y la comparación ya no usa la tolerancia de medio centavo, que tapaba " +
    "cualquier descuadre menor que eso");
  assert.match(v.body.detail, /se aplicó dos veces o se perdió/);
});

test("el saldo del fondo no deriva: 300 gastos de a 0,10 dejan el entero EXACTO", async () => {
  // ESTE es el defecto que GOS-338 cierra. Con `balance = balance - ?` sobre
  // REAL, 300 restas de 0,10 dejan 969,9999999999932 en vez de 970 —medido
  // sobre SQLite puro antes de empezar—, así que el saldo nunca se puede
  // comparar por igualdad y la conciliación necesitaba media tolerancia.
  //
  // Son 30 y no 300 para no tardar: con 30 la deriva ya aparece en la columna
  // REAL, y lo que se afirma es que el ENTERO no la tiene.
  const f = abrirFondo(1000);
  for (let i = 0; i < 30; i++) {
    const r = await call("POST", "/cash-documents", ADMIN,
      gastoDeCampo(f.id, { amount: 0.10 }));
    assert.ok(r.status < 400, `el gasto ${i + 1} falló: ${JSON.stringify(r.body)}`);
  }

  const fila = db.prepare("SELECT balance, balance_minor FROM cj_funds WHERE id = ?")
    .get(f.id);
  assert.equal(fila.balance_minor, 99700,
    "1000,00 menos treinta veces 0,10 son 997,00 exactos: 99700 centavos. Si " +
    "esto falla, la aritmética volvió a la coma flotante");

  const v = await call("GET", `/cash-documents/funds/${f.id}/verify`, ADMIN);
  assert.equal(v.body.cuadra, true,
    `el fondo tiene que cuadrar tras treinta gastos: ${JSON.stringify(v.body)}`);
  assert.equal(v.body.comparacion, "EXACTA_EN_UNIDADES_MENORES");
});

// GOS-338 · Un fondo VIEJO, sin su entero relleno, lo dice en vez de callarlo.
//
// Esta prueba existe por un sabotaje que NO mordió, y la razón conviene
// escribirla porque es una limitación de verdad y no una prueba floja:
//
// Volví el veredicto a la tolerancia de medio centavo dejando la etiqueta en
// «exacta», y la suite se quedó verde. Al medir por qué: la menor diferencia
// posible en unidades menores es UN CENTAVO, y la tolerancia de medio centavo
// también la caza. Las dos comparaciones dan la misma respuesta para cualquier
// descuadre alcanzable; solo difieren ante la deriva de la coma flotante, que
// necesita del orden de mil millones de operaciones para llegar a medio
// centavo. O sea que ese sabotaje es un no-op de conducta, y fabricar una
// prueba que lo cazara sería fijar la implementación en vez de la propiedad.
//
// Lo que sí se arregló por ese sabotaje es estructural: el modo y el veredicto
// salían de expresiones DISTINTAS, así que la respuesta podía afirmar que
// comparó al centavo mientras comparaba con margen. Ahora salen de la misma.
//
// Y lo que esta prueba defiende es que la etiqueta describa el ESTADO REAL del
// fondo: con el entero en nulo tiene que decir que comparó con tolerancia, y
// avisar, porque un descuadre menor que medio centavo no se vería.
test("un fondo sin su saldo entero DICE que comparó con tolerancia", async () => {
  const f = abrirFondo(1000);
  // Una fila como las que había antes de esta migración, o una que el relleno
  // de arranque no alcanzó a tocar.
  db.prepare("UPDATE cj_funds SET balance_minor = NULL WHERE id = ?").run(f.id);

  const v = await call("GET", `/cash-documents/funds/${f.id}/verify`, ADMIN);
  assert.equal(v.body.comparacion, "TOLERANCIA_DE_MEDIO_CENTAVO",
    "la etiqueta tiene que describir con qué se comparó DE VERDAD: decir " +
    "«exacta» sobre una fila sin entero es afirmar una precisión que no hubo");
  assert.equal(v.body.balance_minor, null);
  assert.match(String(v.body.aviso_comparacion), /no se vería/,
    "y tiene que avisar qué se pierde con esa tolerancia, no solo nombrarla");
  assert.equal(v.body.cuadra, true,
    "el fondo recién abierto cuadra igual: la tolerancia no lo rompe, solo " +
    "compara con menos precisión");
});

test("un gasto en otra moneda que el fondo se rechaza", async () => {
  // Descontarlo exigiría una tasa, y el saldo del fondo dependería de qué tasa
  // usó cada quien.
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", ADMIN,
    gastoDeCampo(f.id, { currency: "USD", exchange_rate: 4000, amount: 100 }));
  assert.equal(g.status, 400);
  assert.equal(g.body.error, "MONEDA_DISTINTA_DEL_FONDO");
});

test("un recibo de caja menor sin fondo no se le descuenta a nadie", async () => {
  const g = await call("POST", "/cash-documents", ADMIN,
                       gastoDeCampo(null, { fund_id: undefined }));
  assert.equal(g.status, 400);
  assert.equal(g.body.error, "FONDO_REQUERIDO");
});

test("un fondo cerrado no admite gastos nuevos", async () => {
  const f = abrirFondo(1000000);
  db.prepare("UPDATE cj_funds SET active = 0, closed_at = datetime('now') WHERE id = ?")
    .run(f.id);
  const g = await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id));
  assert.equal(g.status, 400);
  assert.equal(g.body.error, "FONDO_CERRADO");
});

test("dos fondos con el mismo código en la misma empresa no coexisten", () => {
  const a = cj.abrirFondo({ fundCode: "CM-DUP", name: "A", currency: "COP",
    assignedAmount: 100, organizationId: ORG, userId: ADMIN.id });
  const b = cj.abrirFondo({ fundCode: "CM-DUP", name: "B", currency: "COP",
    assignedAmount: 100, organizationId: ORG, userId: ADMIN.id });
  assert.equal(a.ok, true);
  assert.equal(b.ok, false);
  assert.equal(b.error, "FONDO_YA_EXISTE");
});

// ─── 3 · Quien carga un gasto no lo autoriza ────────────────────────────────

test("quien carga un gasto NO lo autoriza, ni con el permiso", async () => {
  // Es el control que un comprobante de egreso existe para dejar por escrito, y
  // se comprueba en el servicio y no solo con permisos: alguien puede tener las
  // dos funciones concedidas por conveniencia y aun así no debe firmar su propio
  // gasto. Es la misma regla del cierre de operación, y por el mismo motivo.
  const e = await call("POST", "/cash-documents", JEFE, {
    doc_type: "COMPROBANTE_EGRESO", counterparty_name: "Proveedor",
    concept: "Pago de flete", doc_date: "2026-12-07", amount: 2000000 });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  await call("POST", `/cash-documents/${e.body.id}/present`, JEFE);

  const propio = await call("POST", `/cash-documents/${e.body.id}/authorize`, JEFE);
  assert.equal(propio.status, 403, JSON.stringify(propio.body));
  assert.equal(propio.body.error, "NO_SE_AUTORIZA_A_SI_MISMO");
  assert.match(propio.body.detail, /su propia palabra/);
});

test("otra persona con el permiso sí lo autoriza", async () => {
  const otro = usuario("CFO");
  const e = await call("POST", "/cash-documents", JEFE, {
    doc_type: "COMPROBANTE_EGRESO", counterparty_name: "Proveedor",
    concept: "Pago de flete", doc_date: "2026-12-07", amount: 2000000 });
  await call("POST", `/cash-documents/${e.body.id}/present`, JEFE);

  const r = await call("POST", `/cash-documents/${e.body.id}/authorize`, otro);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fila = db.prepare("SELECT state, authorized_by, authorized_at FROM cj_documents WHERE id = ?")
                 .get(e.body.id);
  assert.equal(fila.state, "AUTORIZADO");
  assert.equal(fila.authorized_by, otro.id, "queda QUIÉN, no solo que sí");
  assert.ok(fila.authorized_at, "y cuándo");
});

test("un AGENTE no autoriza egresos", async () => {
  const e = await call("POST", "/cash-documents", JEFE, {
    doc_type: "COMPROBANTE_EGRESO", counterparty_name: "P", concept: "c",
    doc_date: "2026-12-07", amount: 1000 });
  await call("POST", `/cash-documents/${e.body.id}/present`, JEFE);
  const r = await call("POST", `/cash-documents/${e.body.id}/authorize`, AGENTE);
  assert.equal(r.status, 403);
});

test("un egreso no se paga sin autorización", async () => {
  // Es el único paso que no se puede saltar: lo demás es orden administrativo,
  // esto es plata saliendo.
  const e = await call("POST", "/cash-documents", JEFE, {
    doc_type: "COMPROBANTE_EGRESO", counterparty_name: "P", concept: "c",
    doc_date: "2026-12-07", amount: 1000 });
  await call("POST", `/cash-documents/${e.body.id}/present`, JEFE);

  const pago = await call("POST", `/cash-documents/${e.body.id}/pay`, ADMIN);
  assert.equal(pago.status, 409, JSON.stringify(pago.body));
  // De PRESENTADO no se pasa a PAGADO: la máquina de estados ya lo impide.
  assert.ok(["TRANSICION_INVALIDA", "SIN_AUTORIZACION"].includes(pago.body.error));
});

// ─── 4 · El gasto rechazado devuelve la plata al fondo ──────────────────────

test("rechazar un gasto de campo DEVUELVE la plata al fondo", async () => {
  // Si no la devolviera, el fondo quedaría descontado por un gasto que nadie
  // aprobó, y la próxima compra en campo fallaría por saldo insuficiente sin
  // que nadie entienda por qué.
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", AGENTE, gastoDeCampo(f.id, { amount: 400000 }));
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               600000);

  await call("POST", `/cash-documents/${g.body.id}/present`, AGENTE);
  const r = await call("POST", `/cash-documents/${g.body.id}/reject`, ADMIN,
    { reason: "Falta el recibo del almuerzo" });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.devuelto_al_fondo, 400000);
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               1000000);
});

test("rechazar exige motivo", async () => {
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", AGENTE, gastoDeCampo(f.id));
  await call("POST", `/cash-documents/${g.body.id}/present`, AGENTE);
  const r = await call("POST", `/cash-documents/${g.body.id}/reject`, ADMIN, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "MOTIVO_REQUERIDO");
  assert.match(r.body.detail, /vuelve a presentar lo mismo/);
});

test("anular un gasto rechazado NO devuelve la plata dos veces", async () => {
  // Devolverla dos veces infla el fondo, y un fondo inflado es peor que uno
  // descuadrado: deja gastar plata que no existe.
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", AGENTE, gastoDeCampo(f.id, { amount: 200000 }));
  await call("POST", `/cash-documents/${g.body.id}/present`, AGENTE);
  await call("POST", `/cash-documents/${g.body.id}/reject`, ADMIN, { reason: "no" });
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               1000000);

  await call("POST", `/cash-documents/${g.body.id}/annul`, ADMIN, { reason: "se descarta" });
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               1000000, "sigue en un millón, no en 1.200.000");
});

// ─── 5 · La legalización de viáticos, contra su anticipo ────────────────────

async function anticipo(monto = 1000000) {
  const a = await call("POST", "/cash-documents", JEFE, {
    doc_type: "COMPROBANTE_EGRESO", counterparty_name: "Funcionario",
    concept: "Anticipo de viáticos", doc_date: "2026-12-01", amount: monto });
  return a.body;
}

const legalizar = (advanceId, monto, over = {}) => ({
  doc_type: "LEGALIZACION_VIATICOS", advance_id: advanceId,
  counterparty_name: "Funcionario", concept: "Legalización de viaje",
  doc_date: "2026-12-07", currency: "COP", amount: monto, ...over });

test("una legalización no puede exceder el anticipo que legaliza", async () => {
  // La misma forma del tope de la nota crédito: lo que se gastó por encima del
  // anticipo no se legaliza, se pide como reembolso aparte — que es otro
  // documento y otra autorización.
  const a = await anticipo(1000000);
  const l = await call("POST", "/cash-documents", AGENTE, legalizar(a.id, 1500000));

  assert.equal(l.status, 400, JSON.stringify(l.body));
  assert.equal(l.body.error, "LEGALIZACION_EXCEDE_EL_ANTICIPO");
  assert.equal(l.body.anticipo, 1000000);
  assert.match(l.body.detail, /reembolso aparte/);
});

test("las legalizaciones anteriores SE SUMAN", async () => {
  // Comprobar una sola deja pasar tres legalizaciones parciales que entre todas
  // pasan del anticipo. Es el caso real de un viaje que se rinde por partes.
  const a = await anticipo(900000);
  for (let i = 0; i < 3; i++) {
    const p = await call("POST", "/cash-documents", AGENTE, legalizar(a.id, 300000));
    assert.equal(p.status, 200, `la parcial ${i + 1} debería pasar`);
  }
  const cuarta = await call("POST", "/cash-documents", AGENTE, legalizar(a.id, 1));
  assert.equal(cuarta.status, 400);
  assert.equal(cuarta.body.legalizaciones_previas, 900000);
});

test("una legalización por el total exacto del anticipo pasa", async () => {
  // El borde, y el caso más común: se gastó justo el anticipo.
  const a = await anticipo(500000);
  const l = await call("POST", "/cash-documents", AGENTE, legalizar(a.id, 500000));
  assert.equal(l.status, 200, JSON.stringify(l.body));
});

test("una legalización no puede ser anterior al anticipo", async () => {
  const a = await anticipo(500000);
  const l = await call("POST", "/cash-documents", AGENTE,
                       legalizar(a.id, 100000, { doc_date: "2026-11-01" }));
  assert.equal(l.status, 400);
  assert.equal(l.body.error, "LEGALIZACION_ANTES_DEL_ANTICIPO");
});

test("un recibo de caja no es un anticipo", async () => {
  // Lo que se legaliza es plata que SALIÓ.
  const rc = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "Cliente", concept: "Abono",
    doc_date: "2026-12-01", amount: 1000000 });
  const l = await call("POST", "/cash-documents", AGENTE, legalizar(rc.body.id, 100000));
  assert.equal(l.status, 400);
  assert.equal(l.body.error, "ANTICIPO_NO_ES_UNA_SALIDA");
});

test("una legalización sin anticipo no se sabe contra qué rinde", async () => {
  const l = await call("POST", "/cash-documents", AGENTE,
                       legalizar(undefined, 100000, { advance_id: undefined }));
  assert.equal(l.status, 400);
  assert.equal(l.body.error, "ANTICIPO_REQUERIDO");
});

// ─── 6 · Los topes de gasto NO se inventan ──────────────────────────────────

test("sin topes registrados el gasto entra, y el sistema lo DICE", async () => {
  // Una tabla vacía dice «falta decidir»; un valor por omisión diría «ya está
  // decidido». La diferencia importa el día que alguien rechace un gasto
  // citando un tope que yo me inventé.
  const f = abrirFondo(5000000);
  const g = await call("POST", "/cash-documents", ADMIN,
    gastoDeCampo(f.id, { expense_category: "ALIMENTACION", amount: 1000000 }));

  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.ok(g.body.aviso, "tiene que avisar de que no hay tope");
  assert.match(g.body.aviso, /No hay tope registrado/);
  assert.match(g.body.aviso, /pendientes de decidir/);
});

test("el techo general está fijado y los de categoría siguen pendientes", async () => {
  // GOS-88 · Esta prueba afirmaba que la tabla estaba VACÍA, y era correcto:
  // estaba vacía porque el dueño no había decidido, y `cashDocuments` tenía
  // escrito el motivo —«un valor por omisión diría ya está decidido»—.
  //
  // El 2026-12-08 el dueño fijó el techo GENERAL: 200.000 COP, que es la misma
  // frontera de la factura del proveedor. Así que la premisa cambió a medias y
  // la prueba se actualiza en consecuencia, no se borra:
  //
  //   el techo general SÍ está, con su fecha en la nota;
  //   los topes POR CATEGORÍA siguen sin decidir, y el aviso lo dice.
  const r = await call("GET", "/cash-documents/expense-rules", ADMIN);
  assert.equal(r.status, 200);

  const general = r.body.reglas.filter(x => x.expense_category === "*");
  assert.ok(general.length > 0, "el techo general tiene que estar sembrado");
  assert.ok(general.some(x => /2026-12-08/.test(x.note || "")),
    "la nota del techo dice cuándo lo decidió el dueño");

  const porCategoria = r.body.reglas.filter(x => x.expense_category !== "*");
  assert.equal(porCategoria.length, 0,
    "los topes por categoría siguen sin decidir");
  assert.match(r.body.aviso, /POR CATEGORÍA/,
    "el aviso tiene que seguir diciendo qué falta, no desaparecer porque la " +
    "tabla ya tenga una fila");
});

test("con un tope registrado, el gasto que lo pasa se rechaza", async () => {
  const creada = await call("POST", "/cash-documents/expense-rules", ADMIN, {
    expense_category: "ALOJAMIENTO", currency: "COP", max_amount: 400000,
    note: "Tope por noche." });
  assert.equal(creada.status, 201, JSON.stringify(creada.body));

  const f = abrirFondo(5000000);
  const malo = await call("POST", "/cash-documents", ADMIN,
    gastoDeCampo(f.id, { expense_category: "ALOJAMIENTO", amount: 600000 }));
  assert.equal(malo.status, 400);
  assert.equal(malo.body.error, "GASTO_SOBRE_EL_TOPE");
  assert.equal(malo.body.tope, 400000);
  assert.match(malo.body.detail, /Tope por noche/, "la nota de la regla llega al usuario");

  const bueno = await call("POST", "/cash-documents", ADMIN,
    gastoDeCampo(f.id, { expense_category: "ALOJAMIENTO", amount: 350000 }));
  assert.equal(bueno.status, 200);
  assert.equal(bueno.body.aviso, undefined, "con tope registrado no avisa");
});

test("dos topes activos para la misma categoría no coexisten", async () => {
  await call("POST", "/cash-documents/expense-rules", ADMIN, {
    expense_category: "TRANSPORTE_LOCAL", currency: "COP", max_amount: 100000 });
  const dos = await call("POST", "/cash-documents/expense-rules", ADMIN, {
    expense_category: "TRANSPORTE_LOCAL", currency: "COP", max_amount: 900000 });
  assert.equal(dos.status, 409);
  assert.match(dos.body.detail, /dejarían al azar cuál se aplica/);
});

// ─── 7 · Las lecciones de los defectos, aplicadas de entrada ────────────────

test("el doble clic no registra el gasto dos veces", async () => {
  const f = abrirFondo(2000000);
  const cuerpo = gastoDeCampo(f.id, { amount: 300000, idempotency_key: "form-gasto-1" });
  const a = await call("POST", "/cash-documents", ADMIN, cuerpo);
  const b = await call("POST", "/cash-documents", ADMIN, cuerpo);

  assert.equal(b.body.deduplicado, true);
  assert.equal(b.body.id, a.body.id);
  // Y el fondo se descontó UNA vez: es lo que de verdad costaría el duplicado.
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               1700000);
});

test("un monto ambiguo se rechaza en lugar de adivinarse", async () => {
  const f = abrirFondo(2000000);
  const g = await call("POST", "/cash-documents", ADMIN,
                       gastoDeCampo(f.id, { amount: "1.500" }));
  assert.equal(g.status, 400);
  assert.equal(g.body.error, "NUMERO_AMBIGUO");
});

test("un movimiento con fecha futura no ocurrió", async () => {
  const manana = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const g = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "X", concept: "y",
    doc_date: manana, amount: 1000 });
  assert.equal(g.status, 400);
  assert.equal(g.body.error, "FECHA_FUTURA");
});

test("sin concepto el movimiento no se puede defender", async () => {
  const g = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "X", doc_date: "2026-12-07",
    amount: 1000 });
  assert.equal(g.status, 400);
  assert.equal(g.body.error, "CONCEPTO_REQUERIDO");
  assert.match(g.body.detail, /POR QUÉ se movió la plata/);
});

test("la integridad del documento se devuelve con el documento", async () => {
  const r = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "X", concept: "y",
    doc_date: "2026-12-07", amount: 50000 });
  const d = await call("GET", `/cash-documents/${r.body.id}`, ADMIN);
  assert.equal(d.body.integridad.estado, "CUADRA");

  db.prepare("UPDATE cj_documents SET amount = 999999 WHERE id = ?").run(r.body.id);
  const d2 = await call("GET", `/cash-documents/${r.body.id}`, ADMIN);
  assert.equal(d2.body.integridad.cuadra, false);
  assert.match(d2.body.integridad.detail, /cambiaron después de crearse/);
});

// ─── 8 · Alcance ────────────────────────────────────────────────────────────

test("sin cookie no se registra ni se consulta nada", async () => {
  assert.equal((await call("GET", "/cash-documents", null)).status, 401);
  assert.equal((await call("POST", "/cash-documents", null, {})).status, 401);
});

test("el servicio llamado sin alcance no devuelve nada: falla cerrado", async () => {
  const r = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "X", concept: "y",
    doc_date: "2026-12-07", amount: 1000 });

  assert.equal(cj.obtener(r.body.id), null);
  assert.equal(cj.obtener(r.body.id, {}), null);
  assert.equal(cj.anular({ documentId: r.body.id, reason: "x" }).error, "NO_ENCONTRADO");
  assert.ok(cj.obtener(r.body.id, A));
});

test("un fondo de otra organización no se puede cargar", async () => {
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('CJ_X','Otra X','CLIENTE')")
    .run().lastInsertRowid;
  const f = cj.abrirFondo({ fundCode: "CM-AJENO", name: "Ajeno", currency: "COP",
    assignedAmount: 1000000, organizationId: otra, userId: ADMIN.id });

  const g = await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id));
  assert.equal(g.status, 400);
  assert.equal(g.body.error, "FONDO_NO_ENCONTRADO");
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               1000000, "y su saldo no se tocó");
});

test("la organización sale del usuario y no del cuerpo", async () => {
  const r = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "X", concept: "y",
    doc_date: "2026-12-07", amount: 1000, organization_id: 999999 });
  assert.equal(db.prepare("SELECT organization_id FROM cj_documents WHERE id = ?")
    .get(r.body.id).organization_id, ORG);
});

// ─── 9 · Los adjuntos, por el endpoint COMPARTIDO ───────────────────────────
//
// La foto del recibo del almuerzo, la factura del hotel. El endpoint es el mismo
// que usa el documento soporte de compra —`routes/_adjuntos.js`— y no una copia:
// los dos módulos adjuntan lo mismo por el mismo motivo, y lo único que cambia
// es a qué tabla apunta.
//
// Copiarlo habría sido la octava regla duplicada de este sistema, y en las siete
// anteriores siempre se quedó una copia sin el arreglo.

// GOS-125 · El contenido es un JPEG DE VERDAD —su firma son los bytes
// FF D8 FF— y no la palabra «foto». Desde que el tipo se verifica por
// CONTENIDO y no por lo que declara el navegador, un texto enviado como
// `image/jpeg` se rechaza con 400, y esta prueba quiere llegar al 503 del
// almacenamiento: estaba midiendo con un archivo que ningún celular produce.
//
// Es la sexta vez en esta sesión que el arnés resulta menos realista que el
// sistema, y la primera en que lo descubre un guardia nuevo en vez de una
// prueba en rojo por otra causa.
const JPEG_DE_VERDAD = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10,
  0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
  0x00, 0x00, 0xFF, 0xD9]);
async function adjuntar(docId, user, { nombre = "recibo.jpg", tipo = "image/jpeg",
                                       kind = "RECIBO",
                                       contenido = JPEG_DE_VERDAD } = {}) {
  const fd = new FormData();
  fd.append("file", new Blob([contenido], { type: tipo }), nombre);
  fd.append("kind", kind);
  const res = await fetch(`${base}/cash-documents/${docId}/attachments`, {
    method: "POST", headers: { Cookie: `glv_token=${user.token}` }, body: fd,
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

test("sin almacenamiento configurado no se registra el adjunto, y se dice", async () => {
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id));
  const a = await adjuntar(g.body.id, ADMIN);

  assert.equal(a.status, 503, JSON.stringify(a.body));
  assert.equal(a.body.error, "ALMACENAMIENTO_NO_CONFIGURADO");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM cj_attachments WHERE document_id = ?")
    .get(g.body.id).n, 0);
});

test("un adjunto a un movimiento de otra organización no se guarda", async () => {
  // La comprobación va ANTES de tocar el almacenamiento: al revés quedaría un
  // archivo huérfano por cada intento contra un documento ajeno. Por eso la
  // respuesta es 404 y no 503.
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('CJ_ADJ','Otra Adj','CLIENTE')")
    .run().lastInsertRowid;
  const ajeno = usuario("SUPER_ADMIN", otra);

  const mio = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "X", concept: "y",
    doc_date: "2026-12-07", amount: 1000 });
  const a = await adjuntar(mio.body.id, ajeno);

  assert.equal(a.status, 404);
  assert.equal(a.body.error, "NO_ENCONTRADO");
});

test("los tipos de adjunto de caja son los suyos, no los de compras", async () => {
  // El endpoint es compartido; la lista de tipos NO. En un soporte de compra
  // tiene sentido adjuntar una GTA; en un recibo de caja menor, no.
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id));
  const a = await adjuntar(g.body.id, ADMIN, { kind: "GTA" });

  assert.equal(a.status, 400);
  assert.equal(a.body.error, "TIPO_DE_ADJUNTO_INVALIDO");
  assert.ok(a.body.valid.includes("RECIBO"));
  assert.ok(!a.body.valid.includes("GTA"));
});

test("un ejecutable no se admite como recibo", async () => {
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", ADMIN, gastoDeCampo(f.id));
  const a = await adjuntar(g.body.id, ADMIN,
    { nombre: "recibo.exe", tipo: "application/octet-stream" });
  assert.ok(a.status >= 400);
  assert.notEqual(a.status, 201);
});

// ─── 10 · Las respuestas del dueño del 2026-12-07 ───────────────────────────
//
//   «La caja estándar Colombia desde lo mínimo hasta lo máximo recomendado. Y si
//    no hay gastos autorizados, los paga quien gastó sin autorización como
//    define la norma.»

test("NO hay norma que fije un tope de caja menor, y la respuesta lo dice",
  async () => {
    // La corrección que le debo. No existe en Colombia una norma que establezca
    // un mínimo ni un máximo de caja menor para una empresa privada: eso es
    // política interna. Lo que la norma limita es la deducibilidad de los pagos
    // en efectivo, que es otro asunto.
    //
    // Él pidió una recomendación, así que está — marcada como RECOMENDACION, con
    // su razonamiento, y con la advertencia primero.
    const r = await call("GET", "/cash-documents/expense-rules/recommended", ADMIN);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.origin, "RECOMENDACION");
    assert.match(r.body.advertencia, /NO existe una norma colombiana/);
    assert.match(r.body.advertencia, /no una obligación/);

    // Y las cifras vienen en UVT Y en pesos: «100 UVT» no le dice nada a quien
    // está pagando un ganado en una finca.
    assert.equal(r.body.recomendacion.gasto_individual.maximo_uvt, 10);
    assert.ok(r.body.recomendacion.gasto_individual.maximo_pesos > 0);
    assert.ok(r.body.recomendacion.fondo_por_area.minimo_pesos > 0);

    // Cada cifra trae su razón. Un número sin razón no se puede discutir ni
    // corregir: solo obedecer o ignorar.
    for (const k of ["fondo_por_area", "gasto_individual", "reposicion"]) {
      assert.ok(r.body.recomendacion[k].razon.length > 60, `${k} sin razón`);
    }
  });

test("la recomendación NO se siembra sola: hay que pedirla", async () => {
  // Una recomendación que aparece sembrada se lee al mes siguiente como una
  // decisión que alguien tomó. Las reglas activas siguen vacías hasta que
  // alguien las registre a propósito.
  const r = await call("GET", "/cash-documents/expense-rules", ADMIN);
  const sembradas = r.body.reglas.filter(x => x.origin === "RECOMENDACION");
  assert.equal(sembradas.length, 0);
});

test("una regla registrada dice de dónde viene", async () => {
  // Una regla que yo sembré no puede parecer una que fijó la empresa, ni una
  // recomendación tener fuerza de norma.
  const r = await call("POST", "/cash-documents/expense-rules", ADMIN, {
    expense_category: "VIATICOS_DIA", currency: "COP", max_uvt: 10,
    max_amount: 523740, origin: "RECOMENDACION", note: "Sugerido, 10 UVT." });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT origin FROM cj_expense_rules WHERE id = ?")
    .get(r.body.id).origin, "RECOMENDACION");

  // Un origen inventado no pasa: cae a EMPRESA, que es lo que es.
  const otra = await call("POST", "/cash-documents/expense-rules", ADMIN, {
    expense_category: "PAPELERIA", currency: "COP", max_amount: 100000,
    origin: "LEY_INVENTADA" });
  assert.equal(db.prepare("SELECT origin FROM cj_expense_rules WHERE id = ?")
    .get(otra.body.id).origin, "EMPRESA");
});

// ─── El límite de pagos en efectivo, con su excepción ───────────────────────

test("un pago en efectivo sobre 100 UVT avisa, y NO bloquea", async () => {
  // GLV paga ganado en efectivo en la finca. Bloquear los pagos sobre 100 UVT
  // habría trabado compras legítimas; ignorar el asunto habría perdido
  // deducciones.
  const e = await call("POST", "/cash-documents", JEFE, {
    doc_type: "COMPROBANTE_EGRESO", counterparty_name: "Ganadero",
    concept: "Compra de novillos", doc_date: "2026-12-07", currency: "COP",
    amount: 8000000, payment_method: "efectivo" });

  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.ok(e.body.aviso, "tiene que avisar");
  assert.match(e.body.aviso, /100 UVT/);
  assert.match(e.body.aviso, /771-5/);

  // LA PARTE QUE MÁS IMPORTA: el aviso nombra la excepción que cubre a esta
  // empresa. El Concepto DIAN 010383 de 2026 precisó que el sector agropecuario
  // no está sujeto al tope individual.
  assert.match(e.body.aviso, /SECTOR AGROPECUARIO/);
  assert.match(e.body.aviso, /010383/);
});

test("el aviso usa la UVT del AÑO del documento, no la de hoy", async () => {
  // Un límite calculado con la UVT del año equivocado es un límite equivocado, y
  // la UVT cambia cada enero por resolución de la DIAN.
  const uvt = await call("GET", "/cash-documents/uvt?year=2026", ADMIN);
  assert.equal(uvt.body.vigente.year, 2026);
  assert.equal(uvt.body.vigente.value, 52374);
  assert.equal(uvt.body.pago_individual_pesos, 5237400);
  assert.match(uvt.body.nota, /NO aplica al sector agropecuario/);
});

test("la UVT de 2027 NO está en firme, y el sistema lo dice", async () => {
  // Sembrar un proyecto de resolución como si fuera norma es la clase de dato
  // que después nadie vuelve a revisar.
  const r = await call("GET", "/cash-documents/uvt", ADMIN);
  const dosmilveintisiete = r.body.uvt.find(x => x.year === 2027);
  assert.equal(dosmilveintisiete.confirmed, 0);
  assert.match(dosmilveintisiete.note, /PROPUESTO, no en firme/);

  // Y para un año sin valor se usa la última EN FIRME, nunca la propuesta.
  const futuro = await call("GET", "/cash-documents/uvt?year=2030", ADMIN);
  assert.equal(futuro.body.vigente.year, 2026);
  assert.equal(futuro.body.vigente.confirmed, 1);
});

test("un pago por transferencia no avisa de nada", async () => {
  const e = await call("POST", "/cash-documents", JEFE, {
    doc_type: "COMPROBANTE_EGRESO", counterparty_name: "Ganadero",
    concept: "Compra", doc_date: "2026-12-07", currency: "COP",
    amount: 8000000, payment_method: "transferencia" });
  assert.equal(e.body.aviso, undefined);
});

test("y un recibo de caja tampoco: el límite es de PAGOS", async () => {
  const r = await call("POST", "/cash-documents", ADMIN, {
    doc_type: "RECIBO_CAJA", counterparty_name: "Cliente", concept: "Abono",
    doc_date: "2026-12-07", currency: "COP", amount: 9000000,
    payment_method: "efectivo" });
  assert.equal(r.body.aviso, undefined, "recibir en efectivo no limita ninguna deducción");
});

// ─── Quien gastó sin autorización lo paga ───────────────────────────────────

test("el gasto sin autorización queda a cargo de quien lo hizo", async () => {
  //   «Si no hay gastos autorizados, los paga quien gastó sin autorización.»
  const f = abrirFondo(2000000);
  const g = await call("POST", "/cash-documents", AGENTE,
                       gastoDeCampo(f.id, { amount: 700000 }));
  await call("POST", `/cash-documents/${g.body.id}/present`, AGENTE);

  const r = await call("POST", `/cash-documents/${g.body.id}/reject`, ADMIN,
    { reason: "Gastó sin pedir autorización", sin_autorizacion: true });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.deuda.owed_by_user_id, AGENTE.id);
  assert.equal(r.body.deuda.owed_amount, 700000);

  // Y la plata vuelve al fondo igual: el fondo no puede quedar descontado por un
  // gasto que nadie aprobó.
  assert.equal(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(f.id).balance,
               2000000);
});

test("NO es un descuento de nómina, y el sistema lo advierte", async () => {
  // LA PARTE QUE NO SE PUEDE OMITIR. Descontar de un salario en Colombia exige
  // autorización ESCRITA del trabajador (Código Sustantivo del Trabajo). Un
  // sistema que descontara solo porque alguien marcó una casilla crearía un
  // descuento ilegal, y el papel que lo respalda sería este documento.
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", AGENTE, gastoDeCampo(f.id, { amount: 100000 }));
  await call("POST", `/cash-documents/${g.body.id}/present`, AGENTE);
  const r = await call("POST", `/cash-documents/${g.body.id}/reject`, ADMIN,
    { reason: "sin permiso", sin_autorizacion: true });

  assert.match(r.body.deuda.aviso, /NO es un descuento de nómina/);
  assert.match(r.body.deuda.aviso, /autorización escrita del/);
  assert.match(r.body.deuda.aviso, /ilegal/);
});

test("un rechazo por otro motivo NO le cobra a nadie", async () => {
  // Un rechazo por falta de un recibo no es lo mismo que uno por haber gastado
  // sin permiso, y confundirlos le cobraría a alguien por un papel que falta.
  // Por eso es una casilla aparte y no se deduce del motivo escrito.
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", AGENTE, gastoDeCampo(f.id, { amount: 100000 }));
  await call("POST", `/cash-documents/${g.body.id}/present`, AGENTE);
  const r = await call("POST", `/cash-documents/${g.body.id}/reject`, ADMIN,
    { reason: "Falta el recibo" });

  assert.equal(r.body.deuda, undefined);
  assert.equal(db.prepare("SELECT owed_by_user_id FROM cj_documents WHERE id = ?")
    .get(g.body.id).owed_by_user_id, null);
});

test("las deudas se pueden consultar: quién debe qué", async () => {
  // Una deuda que solo queda escrita en el documento rechazado no la ve nadie.
  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", AGENTE, gastoDeCampo(f.id, { amount: 250000 }));
  await call("POST", `/cash-documents/${g.body.id}/present`, AGENTE);
  await call("POST", `/cash-documents/${g.body.id}/reject`, ADMIN,
    { reason: "sin permiso", sin_autorizacion: true });

  const d = await call("GET", "/cash-documents/owed", ADMIN);
  assert.equal(d.status, 200);
  const mia = d.body.deudas.find(x => x.id === g.body.id);
  assert.ok(mia, "la deuda aparece en la consulta");
  assert.equal(mia.owed_amount, 250000);
  assert.match(d.body.nota, /NO descuentos de nómina/);
});


// ─── GOS-90/91 · El informe a recursos humanos y a seguridad ───────────────
//
// > «Debe generar informe a recursos humanos y seguridad hasta pasar a
// >  descargos, y agregar justificación en novedad si no fue autorizada.»
//
// GOS-90 dejó el informe construido y DICIENDO que no llegaba, porque las dos
// áreas no existían en el catálogo de cargos. El dueño contestó «sí, crea las
// áreas», y GOS-91 las creó. Esta prueba mide el camino COMPLETO: rechazar por
// HTTP y ver el aviso en el buzón de cada jefe, no la función aislada.

test("rechazar sin autorización informa al jefe de RH y al de seguridad", async () => {
  // Alguien tiene que ocupar los cargos: el área existe, pero un cargo vacío
  // no recibe nada. Esa diferencia la distingue el servicio y queda probada.
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(ADMIN.id)?.organization_id ?? null;
  const cargoDe = (code) => db.prepare(
    "SELECT id FROM positions WHERE code = ?").get(code).id;
  const ocupar = (nombre, code, rol) => {
    const u = `cj_${nombre}`;
    db.prepare(`INSERT OR IGNORE INTO users
      (username,password,role,name,email,active,organization_id,position_id)
      VALUES (?,'x',?,?,?,1,?,?)`)
      .run(u, rol, nombre, `${u}@t.local`, org, cargoDe(code));
    return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
  };
  const dirRh = ocupar("dir_rh_e2e", "DIRECTOR_RECURSOS_HUMANOS", "DIRECTIVO");
  const jefeSeg = ocupar("jefe_seg_e2e", "JEFE_SEGURIDAD", "AGENTE");

  const f = abrirFondo(1000000);
  const g = await call("POST", "/cash-documents", AGENTE,
                       gastoDeCampo(f.id, { amount: 180000 }));
  await call("POST", `/cash-documents/${g.body.id}/present`, AGENTE);

  const r = await call("POST", `/cash-documents/${g.body.id}/reject`, ADMIN,
    { reason: "No pidió autorización al jefe de área", sin_autorizacion: true });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  // Ya NO debe venir el aviso de que el informe no llegó.
  assert.equal(r.body.aviso_informe, undefined,
    `el informe sigue sin llegar: ${r.body.aviso_informe}`);
  assert.ok(r.body.informe, "la respuesta no dice a quién se informó");

  for (const [area, quien] of [["RECURSOS_HUMANOS", dirRh], ["SEGURIDAD", jefeSeg]]) {
    assert.ok(r.body.informe[area].notificados.some(n => n.id === quien),
      `el jefe de ${area} no fue informado: ${JSON.stringify(r.body.informe[area])}`);

    const buzon = db.prepare(
      `SELECT title, body FROM authority_notices
        WHERE user_id = ? AND notice_kind = 'CAJA_GASTO_SIN_AUTORIZACION'`).get(quien);
    assert.ok(buzon, `no quedó el aviso en el buzón del jefe de ${area}`);
    // El cuerpo lleva lo que hace falta para actuar: monto, motivo, y que el
    // cobro es un acto aparte del descuento de nómina.
    assert.match(buzon.body, /180000/);
    assert.match(buzon.body, /No pidió autorización/);
    assert.match(buzon.body, /autorización escrita del trabajador/);
  }
});

test("si el cargo existe pero nadie lo ocupa, el rechazo lo DICE", async () => {
  // El área existe —GOS-91 la creó— pero un cargo vacío no recibe nada. Son
  // dos problemas distintos y se arreglan distinto: uno es crear el área, el
  // otro asignar a alguien. El servicio los distingue.
  const av = require("../services/avisos");
  const r = av.avisarAlArea({ areaCode: "SEGURIDAD", organizationId: 999999,
    kind: "X", title: "t", body: "b" });
  assert.deepEqual(r.notificados, []);
  assert.equal(r.motivo, "AREA_SIN_JEFE",
    "el área existe, así que el motivo no puede ser que no exista");
});

});
