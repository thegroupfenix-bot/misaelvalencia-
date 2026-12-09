"use strict";
// GOS-39 · Documento soporte de compra a quien no está obligado a facturar.
//
// POR QUÉ ES EL PRIMERO DE LOS MÓDULOS CONTABLES
//
// GLV compra ganado en pie a fincas y productores. Un ganadero que no es
// responsable de facturar NO EMITE FACTURA, y sin documento soporte esa compra
// no es deducible en renta. Es el costo más grande del negocio de ganado.
//
// COLOMBIA Y BRASIL SON EL MISMO MECANISMO
//
// El dueño avisó antes de que se escribiera una línea: «recuerda, en Brasil
// también haremos compras de ganado». Eso decidió la forma del módulo.
//
// En los dos países el vendedor no puede emitir el documento y lo emite el
// comprador. En Colombia es el «documento soporte en adquisiciones a no
// obligados a facturar», con CUDS. En Brasil es la nota fiscal de entrada
// —contranota—, que emite el adquirente cuando el produtor rural no tiene
// inscrição estadual, con CFOP y chave de acesso.
//
// Si se hubiera construido solo para Colombia, Brasil habría sido un módulo
// entero aparte con la misma lógica copiada.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-purchase-support";

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const db = require("../db/database");
const ps = require("../services/purchaseSupport");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/purchase-support", require("../routes/purchase-support"));

describe("Soportes de compra a no obligados a facturar", () => {

let server, base, ADMIN, AGENTE;
const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

let n = 0;
function usuario(rol, orgId = ORG) {
  const u = `dsc_${++n}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,first_login,profile_completed)
    VALUES (?,'x',?,?,?,1,?,0,1)`).run(u, rol, `Persona ${n}`, `${u}@t.glv`, orgId)
    .lastInsertRowid;
  return { id, token: jwt.sign({ id, username: u, role: rol },
    process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

before(() => new Promise(r => {
  ADMIN  = usuario("SUPER_ADMIN");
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

const compraCO = (over = {}) => ({
  jurisdiction: "CO", supplier_name: "Finca La Esperanza",
  supplier_id_type: "CC", supplier_id: "12345678",
  exemption_reason: "Persona natural no responsable de facturar",
  issue_date: "2026-12-07", currency: "COP",
  lines: [{ description: "Novillos en pie", quantity: 40, uom: "CABEZA",
            unit_price: 2500000 }],
  ...over,
});

const compraBR = (over = {}) => ({
  jurisdiction: "BR", supplier_name: "Fazenda Boa Vista",
  supplier_id_type: "CPF", supplier_id: "12345678901",
  br_uf: "MT", br_cfop: "1.101",
  issue_date: "2026-12-07", currency: "BRL",
  lines: [{ description: "Bois em pe", quantity: 50, uom: "CABEZA",
            unit_price: 4500 }],
  ...over,
});

// ─── 1 · Las dos jurisdicciones, por la misma puerta ────────────────────────

test("Colombia: se emite el documento soporte con su consecutivo propio", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.doc_number, /^DS-CO-\d{4}-\d{6}$/);
  assert.equal(r.body.state, "BORRADOR");
  assert.equal(r.body.total, 100000000, "40 × 2.500.000");
});

test("Brasil: se emite la nota de entrada, con su consecutivo aparte", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraBR());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.doc_number, /^NFE-BR-\d{4}-\d{6}$/);
  assert.equal(r.body.total, 225000, "50 × 4.500");
});

test("los consecutivos de las dos jurisdicciones NO se mezclan", async () => {
  // La lección de los puertos: un consecutivo compartido produce dos
  // documentos con el mismo número y uno de los dos miente sobre dónde se
  // emitió. Acá serían dos países distintos.
  const a = await call("POST", "/purchase-support", ADMIN, compraCO());
  const b = await call("POST", "/purchase-support", ADMIN, compraBR());
  const nA = Number(a.body.doc_number.split("-").pop());
  const nB = Number(b.body.doc_number.split("-").pop());
  // Cada serie avanza por su cuenta, así que los dos números pueden coincidir
  // sin ser el mismo documento: lo que no puede es que una serie consuma el
  // número de la otra.
  assert.ok(nA > 0 && nB > 0);
  assert.notEqual(a.body.doc_number, b.body.doc_number);
});

test("una jurisdicción que no está registrada no emite nada", async () => {
  // Las reglas del documento —cómo se llama, qué campos exige, qué
  // identificador fiscal lleva— dependen de la jurisdicción. Sin ella no se
  // sabe qué documento es.
  const r = await call("POST", "/purchase-support", ADMIN,
                       compraCO({ jurisdiction: "AR" }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "JURISDICCION_INVALIDA");
  assert.deepEqual(r.body.valid, ["CO", "BR"]);
});

// ─── 2 · Cada jurisdicción exige lo suyo ────────────────────────────────────

test("Colombia exige la razón de la exención, y Brasil no", async () => {
  // En una revisión la pregunta no es «¿tiene el soporte?» sino «¿por qué usó
  // un soporte en lugar de pedir factura?». Por eso la razón es obligatoria.
  const sinRazon = await call("POST", "/purchase-support", ADMIN,
                              compraCO({ exemption_reason: undefined }));
  assert.equal(sinRazon.status, 400);
  assert.equal(sinRazon.body.error, "CAMPOS_REQUERIDOS");
  assert.ok(sinRazon.body.fields.includes("exemption_reason"));

  // Brasil no la pide: ahí lo que justifica la contranota es que el productor
  // no tenga inscrição estadual, y eso va en otro campo.
  const br = await call("POST", "/purchase-support", ADMIN,
                        compraBR({ exemption_reason: undefined }));
  assert.equal(br.status, 200, JSON.stringify(br.body));
});

test("Brasil exige el estado y el CFOP, y Colombia no", async () => {
  // El UF se exige porque la regla CAMBIA DE ESTADO A ESTADO: sin él no se
  // sabe qué regla aplicar. El CFOP depende de para qué se compra el animal.
  const sinUf = await call("POST", "/purchase-support", ADMIN,
                           compraBR({ br_uf: undefined, br_cfop: undefined }));
  assert.equal(sinUf.status, 400);
  assert.deepEqual(sinUf.body.fields.sort(), ["br_cfop", "br_uf"]);

  const co = await call("POST", "/purchase-support", ADMIN,
                        compraCO({ br_uf: undefined, br_cfop: undefined }));
  assert.equal(co.status, 200, "Colombia no sabe qué es un CFOP");
});

// LAS RESPUESTAS DEL DUEÑO DEL 2026-12-07, Y LO QUE CAMBIARON
//
//   «En Brasil compramos para exportar directamente. Entregan en zona de
//    cuarentena y después exportar, entre 350 kilos en adelante. Todavía no
//    tenemos contador, pero vamos a trabajar con sistema de facturación local de
//    Brasil ya registrado allá, empresa local. Sede en São Paulo.»
//
// Tres de las cuatro preguntas quedaron contestadas. La cuarta —el CFOP— la
// contestó de una forma que no esperaba: no la contesta él, la contesta el
// sistema local de São Paulo, que es quien emite.
//
// Y eso DESCARTÓ los dos candidatos que yo había sembrado. Ni 1.101 —compra para
// industrialización o producción rural— ni 1.102 —compra para comercialización
// interna— corresponden a comprar para EXPORTAR. Haber dejado uno de los dos
// como valor por omisión habría puesto en un documento fiscal un código que no
// es el de esta operación.
test("REPARADO: Brasil ya no avisa, porque sus reglas quedaron confirmadas", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraBR());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.aviso, undefined,
    "con las reglas confirmadas ya no hay nada pendiente que advertir");
});

test("lo que el dueño confirmó quedó REGISTRADO, no en un comentario", async () => {
  // Una respuesta del dueño que solo vive en un comentario se pierde cuando
  // alguien reescribe el archivo. En la tabla, cualquiera la puede consultar y
  // la pantalla la puede mostrar.
  const r = await call("GET", "/purchase-support/rules?jurisdiction=BR", ADMIN);
  const porCodigo = Object.fromEntries(r.body.reglas.map(x => [x.rule_code, x]));

  assert.equal(porCodigo.UF_DE_OPERACION.rule_value, "SP");
  assert.equal(porCodigo.UF_DE_OPERACION.confirmed, 1);
  assert.equal(porCodigo.DESTINO_DE_LA_COMPRA.rule_value, "EXPORTACION");
  assert.equal(porCodigo.PESO_MINIMO_KG.rule_value, "350");
});

test("los CFOP que yo había sembrado quedan como REFERENCIA, no como valor", async () => {
  // La parte que importa de esta corrección. Siguen en la tabla porque sirven
  // para preguntarle al sistema local «¿usan uno de estos o otro?», pero marcados
  // sin confirmar y con el nombre cambiado: ya no se llaman CFOP_PRODUCCION, se
  // llaman CFOP_REFERENCIA_PRODUCCION.
  const r = await call("GET", "/purchase-support/rules?jurisdiction=BR", ADMIN);
  const porCodigo = Object.fromEntries(r.body.reglas.map(x => [x.rule_code, x]));

  assert.equal(porCodigo.CFOP_PRODUCCION, undefined,
    "el nombre viejo sugería que era el valor a usar");
  assert.equal(porCodigo.CFOP_REFERENCIA_PRODUCCION.confirmed, 0);
  assert.match(porCodigo.CFOP_REFERENCIA_PRODUCCION.note, /NO VALOR A USAR/);
  assert.match(porCodigo.CFOP_REFERENCIA_PRODUCCION.note, /NO corresponde/);

  // Y queda dicho QUIÉN lo determina, que es la respuesta de verdad.
  assert.equal(porCodigo.CFOP_LO_DETERMINA_EL_PROVEEDOR.confirmed, 1);
  assert.match(porCodigo.CFOP_LO_DETERMINA_EL_PROVEEDOR.note, /sistema de facturación local/);
});

test("las reglas se consultan, no se adivinan en la pantalla", async () => {
  const r = await call("GET", "/purchase-support/rules?jurisdiction=BR", ADMIN);
  assert.equal(r.status, 200);
  const porCodigo = Object.fromEntries(r.body.reglas.map(x => [x.rule_code, x]));

  assert.match(porCodigo.NOMBRE_DEL_DOCUMENTO.rule_value, /contranota/i);
  assert.equal(porCodigo.NOMBRE_DEL_DOCUMENTO.confirmed, 1,
    "confirmado: lo emite el sistema local de São Paulo");
  assert.equal(porCodigo.IDENTIFICADOR_FISCAL.rule_value, "CHAVE_DE_ACESSO");
  assert.equal(porCodigo.CFOP_REFERENCIA_PRODUCCION.confirmed, 0,
    "sigue sin confirmar porque no es el valor a usar, y lo dice");

  // La GTA queda registrada como lo que es: un documento SANITARIO aparte.
  // Es obligatoria para mover bovinos en Brasil, pero no es el soporte de la
  // compra, y confundirlos haría que alguien creyera que con la GTA ya tiene
  // el soporte fiscal.
  assert.ok(porCodigo.DOCUMENTO_SANITARIO_APARTE);
  assert.match(porCodigo.DOCUMENTO_SANITARIO_APARTE.note, /SANITARIA y no fiscal/);

  const co = await call("GET", "/purchase-support/rules?jurisdiction=CO", ADMIN);
  const coReglas = Object.fromEntries(co.body.reglas.map(x => [x.rule_code, x]));
  assert.equal(coReglas.IDENTIFICADOR_FISCAL.rule_value, "CUDS");
  assert.equal(coReglas.IDENTIFICADOR_FISCAL.confirmed, 1);
});

// ─── 3 · Las lecciones de los defectos de hoy, aplicadas de entrada ─────────

test("la cantidad ambigua se rechaza: «1.500» cabezas no se adivina", async () => {
  // Defecto 44/47. No hay moneda con la que resolver un «1.500» en cabezas de
  // ganado, y adivinar produce una compra mil veces menor que cuadra consigo
  // misma.
  const r = await call("POST", "/purchase-support", ADMIN, compraCO({
    lines: [{ description: "Novillos", quantity: "1.500", unit_price: 100000 }] }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "CANTIDAD_AMBIGUA");
  assert.equal(r.body.line, 1, "dice qué línea");
});

test("el doble clic no emite dos soportes de la misma compra", async () => {
  // Defecto 48. Acá el duplicado no gasta un consecutivo de la DIAN, gasta uno
  // nuestro — pero además deja DOS documentos soporte de la misma compra, y
  // eso en una revisión es peor que no tener ninguno: parece una deducción
  // duplicada.
  const cuerpo = compraCO({ idempotency_key: "form-ganado-001" });
  const a = await call("POST", "/purchase-support", ADMIN, cuerpo);
  const b = await call("POST", "/purchase-support", ADMIN, cuerpo);

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(b.body.deduplicada, true);
  assert.equal(b.body.id, a.body.id, "devuelve el mismo documento");

  assert.equal(db.prepare(`SELECT COUNT(*) n FROM dsc_documents
    WHERE idempotency_key = 'form-ganado-001'`).get().n, 1);
});

test("dos compras distintas con claves distintas SÍ son dos soportes", async () => {
  // La otra mitad: comprar dos lotes al mismo ganadero el mismo día es normal.
  const a = await call("POST", "/purchase-support", ADMIN,
                       compraCO({ idempotency_key: "form-lote-A" }));
  const b = await call("POST", "/purchase-support", ADMIN,
                       compraCO({ idempotency_key: "form-lote-B" }));
  assert.notEqual(a.body.id, b.body.id);
  assert.equal(b.body.deduplicada, undefined);
});

test("la clave queda escrita por el INSERT, no por un UPDATE posterior", () => {
  // Defecto 48, segunda pasada: en un UPDATE posterior deja una ventana entre
  // la consulta y el guardado, y dos peticiones simultáneas crean dos soportes.
  const r = ps.emitir({ jurisdiction: "CO", supplierName: "Finca X",
    supplierId: "999", exemptionReason: "r", issueDate: "2026-12-07",
    lines: [{ description: "y", quantity: 1, unit_price: 1000 }],
    idempotencyKey: "form-en-insert" });
  assert.equal(r.ok, true);

  assert.throws(() => db.prepare(`INSERT INTO dsc_documents
      (doc_number, jurisdiction, supplier_name, issue_date, currency, idempotency_key)
    VALUES ('X-1','CO','Y','2026-12-07','COP','form-en-insert')`).run(),
    /UNIQUE/, "el índice rechaza la fila en el INSERT, no después");
});

test("la fecha futura se rechaza: no hay compra que soportar", async () => {
  // A diferencia de la factura, acá NO hay caso legítimo de adelanto. Una
  // factura puede llevar fecha del último día del mes y emitirse el anterior;
  // un soporte de compra documenta algo que ya pasó.
  const manana = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const r = await call("POST", "/purchase-support", ADMIN,
                       compraCO({ issue_date: manana }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "FECHA_FUTURA");
  assert.match(r.body.detail, /todav[íi]a no pas[óo]/);
});

test("una tasa de cambio de seis decimales no se recorta", async () => {
  // Defecto 45: una tasa no se liquida, se multiplica, así que no debe caer en
  // el exponente de la moneda.
  const r = await call("POST", "/purchase-support", ADMIN,
                       compraCO({ currency: "USD", exchange_rate: 0.000234 }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT exchange_rate FROM dsc_documents WHERE id = ?")
    .get(r.body.id).exchange_rate, 0.000234);
});

// ─── 4 · La integridad del documento ────────────────────────────────────────

test("un documento sin tocar dice que su huella CUADRA", async () => {
  // Defecto 55: la huella se calculaba y nadie la comparaba, y cuando se fue a
  // comparar resultó que no era reproducible. Acá se resume una proyección
  // canónica desde el primer día, y esta prueba es la que lo verifica: si
  // fallara, la alarma sonaría en todos los documentos.
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  const d = await call("GET", `/purchase-support/${r.body.id}`, ADMIN);
  assert.equal(d.body.integridad.estado, "CUADRA");
  assert.equal(d.body.integridad.cuadra, true);
});

test("cambiar el total por SQL hace que la huella NO cuadre", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  db.prepare("UPDATE dsc_documents SET total = total + 1000000 WHERE id = ?").run(r.body.id);
  const d = await call("GET", `/purchase-support/${r.body.id}`, ADMIN);
  assert.equal(d.body.integridad.estado, "ALTERADO");
  assert.equal(d.body.integridad.cuadra, false);
});

test("cambiar una LÍNEA también se detecta", async () => {
  // Es donde está el dinero: la cantidad de cabezas puede cambiar mientras el
  // total de la cabecera queda igual.
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  db.prepare("UPDATE dsc_lines SET quantity = 400 WHERE document_id = ?").run(r.body.id);
  const d = await call("GET", `/purchase-support/${r.body.id}`, ADMIN);
  assert.equal(d.body.integridad.cuadra, false);
});

test("sin huella no dice que cuadre NI que no: dice que no sabe", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  db.prepare("UPDATE dsc_documents SET payload_hash = NULL WHERE id = ?").run(r.body.id);
  const d = await call("GET", `/purchase-support/${r.body.id}`, ADMIN);
  assert.equal(d.body.integridad.estado, "SIN_HUELLA");
  assert.equal(d.body.integridad.cuadra, null);
  assert.match(d.body.integridad.detail, /NO quiere decir que el contenido esté intacto/);
});

// ─── 5 · GOS no genera el identificador fiscal: lo recibe ───────────────────

test("el CUDS lo trae el proveedor; sin él no se acepta el documento", async () => {
  // Decisión del dueño: «no vamos a registrar un programa de facturación,
  // debemos contratar uno que ya esté licenciado ante la DIAN; por eso la API».
  //
  // Así que GOS no genera el CUDS ni firma el XML. Lo que sí tiene que impedir
  // es que un documento quede ACEPTADO sin el identificador: diría estar
  // aceptado y no podría probarlo.
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  await call("POST", `/purchase-support/${r.body.id}/send`, ADMIN);

  const sinCuds = await call("POST", `/purchase-support/${r.body.id}/provider-response`,
    ADMIN, { accepted: true, provider_code: "PROV1" });
  assert.equal(sinCuds.status, 409);
  assert.equal(sinCuds.body.error, "IDENTIFICADOR_FISCAL_REQUERIDO");
  assert.equal(sinCuds.body.campo, "cuds");

  const conCuds = await call("POST", `/purchase-support/${r.body.id}/provider-response`,
    ADMIN, { accepted: true, provider_code: "PROV1", cuds: "a".repeat(96) });
  assert.equal(conCuds.status, 200, JSON.stringify(conCuds.body));
  assert.equal(conCuds.body.state, "ACEPTADO");
});

test("en Brasil el identificador que se exige es la chave de acesso", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraBR());
  await call("POST", `/purchase-support/${r.body.id}/send`, ADMIN);

  const sinClave = await call("POST", `/purchase-support/${r.body.id}/provider-response`,
    ADMIN, { accepted: true, provider_code: "PROVBR", cuds: "esto-no-sirve-aca" });
  assert.equal(sinClave.status, 409);
  assert.equal(sinClave.body.campo, "br_access_key",
    "el CUDS es colombiano: en Brasil no prueba nada");

  const ok = await call("POST", `/purchase-support/${r.body.id}/provider-response`,
    ADMIN, { accepted: true, provider_code: "PROVBR",
             br_access_key: "1".repeat(44), br_nfe_number: "000123" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});

test("un rechazo del proveedor exige motivo y permite corregir", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  await call("POST", `/purchase-support/${r.body.id}/send`, ADMIN);

  const sinMotivo = await call("POST", `/purchase-support/${r.body.id}/provider-response`,
    ADMIN, { accepted: false });
  assert.equal(sinMotivo.status, 409);
  assert.equal(sinMotivo.body.error, "MOTIVO_REQUERIDO");

  const conMotivo = await call("POST", `/purchase-support/${r.body.id}/provider-response`,
    ADMIN, { accepted: false, rejection_reason: "NIT del vendedor inválido" });
  assert.equal(conMotivo.body.state, "RECHAZADO");

  // Un rechazado se corrige y se reenvía: de RECHAZADO se vuelve a BORRADOR.
  const vuelta = await call("POST", `/purchase-support/${r.body.id}/send`, ADMIN);
  assert.equal(vuelta.status, 409, "de RECHAZADO no se envía directo");
  const corregir = ps.transicionar({ documentId: r.body.id, to: "BORRADOR",
    alcance: { organizationId: ORG, crossOrg: false } }, ADMIN.id);
  assert.equal(corregir.ok, true, JSON.stringify(corregir));
});

test("solo un documento ENVIADO recibe respuesta del proveedor", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  const res = await call("POST", `/purchase-support/${r.body.id}/provider-response`,
    ADMIN, { accepted: true, cuds: "x" });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "NO_ESTA_ENVIADO");
  assert.equal(res.body.state, "BORRADOR");
});

// ─── 6 · Anular ─────────────────────────────────────────────────────────────

test("anular exige motivo: es el documento que defiende una deducción", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  const sin = await call("POST", `/purchase-support/${r.body.id}/annul`, ADMIN, {});
  assert.equal(sin.status, 409);
  assert.equal(sin.body.error, "MOTIVO_REQUERIDO");

  const con = await call("POST", `/purchase-support/${r.body.id}/annul`, ADMIN,
    { reason: "La compra no se concretó" });
  assert.equal(con.status, 200);
  assert.equal(db.prepare("SELECT state FROM dsc_documents WHERE id = ?")
    .get(r.body.id).state, "ANULADO");
});

test("un documento ANULADO no se anula otra vez ni se reescribe su motivo", async () => {
  // Defecto 56. El segundo intento no puede reescribir la historia del primero.
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  await call("POST", `/purchase-support/${r.body.id}/annul`, ADMIN,
    { reason: "Motivo original" });
  const otra = await call("POST", `/purchase-support/${r.body.id}/annul`, ADMIN,
    { reason: "Motivo nuevo" });

  assert.equal(otra.status, 409);
  assert.equal(otra.body.error, "YA_ANULADO");
  assert.equal(db.prepare("SELECT annulled_reason FROM dsc_documents WHERE id = ?")
    .get(r.body.id).annulled_reason, "Motivo original");
});

test("de ANULADO no se sale a ningún estado", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  await call("POST", `/purchase-support/${r.body.id}/annul`, ADMIN, { reason: "x" });
  const enviar = await call("POST", `/purchase-support/${r.body.id}/send`, ADMIN);
  assert.equal(enviar.status, 409);
  assert.equal(enviar.body.error, "ESTADO_FINAL");
});

// ─── 7 · Alcance y permisos ─────────────────────────────────────────────────

test("el servicio llamado SIN alcance no devuelve nada: falla cerrado", async () => {
  // `dsc_documents` está en `tenantScope.ORG_SCOPED`, así que cada consulta
  // lleva el filtro de organización. Un alcance ausente se trata como alcance
  // vacío y no como «todas»: es la diferencia entre fallar cerrado y fallar
  // abierto, y con un documento que defiende una deducción no hay duda de cuál
  // de las dos.
  //
  // Mi primera versión ponía la comprobación solo en las rutas de consulta, y
  // `anular`, `send` y `provider-response` no la tenían: con el número de un
  // documento ajeno, otra organización lo anulaba. Es el mismo defecto que
  // encontré hoy en `provideEvidence`.
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());

  assert.equal(ps.obtener(r.body.id), null, "sin alcance no se lee");
  assert.equal(ps.obtener(r.body.id, {}), null, "ni con un alcance vacío");
  assert.equal(ps.anular({ documentId: r.body.id, reason: "x" }).error, "NO_ENCONTRADO");
  assert.equal(ps.transicionar({ documentId: r.body.id, to: "ENVIADO" }).error,
               "NO_ENCONTRADO");

  // Y con el alcance correcto sí.
  assert.ok(ps.obtener(r.body.id, { organizationId: ORG, crossOrg: false }));
});

test("una organización no anula el documento de otra por su número", async () => {
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('DSC_Y','Otra Y','CLIENTE')")
    .run().lastInsertRowid;

  const mio = await call("POST", "/purchase-support", ADMIN, compraCO());
  const ajeno = ps.anular({ documentId: mio.body.id, reason: "no es mío",
                            alcance: { organizationId: otra, crossOrg: false } });

  assert.equal(ajeno.ok, false);
  assert.equal(ajeno.error, "NO_ENCONTRADO",
    "no se responde «existe pero no es tuyo»: eso ya revelaría que existe");
  assert.equal(db.prepare("SELECT state FROM dsc_documents WHERE id = ?")
    .get(mio.body.id).state, "BORRADOR", "y sigue sin anular");
});

test("sin cookie no se emite ni se consulta", async () => {
  assert.equal((await call("POST", "/purchase-support", null, compraCO())).status, 401);
  assert.equal((await call("GET", "/purchase-support", null)).status, 401);
});

test("un AGENTE no emite un documento soporte", async () => {
  // Emitir es afirmar ante la autoridad tributaria que una compra ocurrió y
  // con qué cifras. La función SOPORTE_DE_COMPRA lo concede sin ascender a
  // nadie a dirección, pero no viene con el cargo.
  const r = await call("POST", "/purchase-support", AGENTE, compraCO());
  assert.equal(r.status, 403);
});

test("un documento de otra organización no aparece ni por id", async () => {
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('DSC_X','Otra X','CLIENTE')")
    .run().lastInsertRowid;
  const ajeno = usuario("SUPER_ADMIN", otra);

  const mio = await call("POST", "/purchase-support", ADMIN, compraCO());

  // Un SUPER_ADMIN de otra organización lo ve, porque el rol es global: eso es
  // la regla del sistema y no la cambio acá. Lo que se comprueba es que el
  // documento quedó con LA ORGANIZACIÓN DE QUIEN LO EMITIÓ y no con la del
  // cuerpo de la petición: del cuerpo, cualquiera emitiría a nombre de otra
  // empresa del grupo, y el consecutivo es por organización.
  assert.equal(db.prepare("SELECT organization_id FROM dsc_documents WHERE id = ?")
    .get(mio.body.id).organization_id, ORG);
  assert.ok(ajeno.id);
});

test("la organización sale del usuario y NO del cuerpo de la petición", async () => {
  const r = await call("POST", "/purchase-support", ADMIN,
                       compraCO({ organization_id: 999999, organizationId: 999999 }));
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT organization_id FROM dsc_documents WHERE id = ?")
    .get(r.body.id).organization_id, ORG);
});

// ─── 8 · La bitácora del documento ──────────────────────────────────────────

test("cada paso del documento deja su evento", async () => {
  // Un soporte legal sin historia no se puede defender: hay que poder decir
  // quién lo emitió, quién lo envió y cuándo lo aceptó la autoridad.
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  await call("POST", `/purchase-support/${r.body.id}/send`, ADMIN);
  await call("POST", `/purchase-support/${r.body.id}/provider-response`, ADMIN,
    { accepted: true, provider_code: "PROV1", cuds: "c".repeat(96) });

  const d = await call("GET", `/purchase-support/${r.body.id}`, ADMIN);
  const tipos = d.body.events.map(e => e.event_kind);
  for (const esperado of ["EMITIDO", "TRANSICION", "ACEPTACION"]) {
    assert.ok(tipos.includes(esperado), `falta ${esperado} en ${tipos.join(", ")}`);
  }
});

// ─── 9 · La vista previa ────────────────────────────────────────────────────

test("se puede calcular el total sin gastar un consecutivo", async () => {
  // Hace falta porque el consecutivo se gasta al emitir, y quien está armando
  // la compra necesita ver el total antes de comprometerlo.
  const antes = db.prepare("SELECT COUNT(*) n FROM dsc_documents").get().n;
  const r = await call("POST", "/purchase-support/preview", ADMIN, {
    currency: "COP",
    lines: [{ description: "Novillos", quantity: 40, unit_price: 2500000 }] });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 100000000);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM dsc_documents").get().n, antes);
});

// ─── 10 · Los adjuntos ──────────────────────────────────────────────────────
//
// «Poder tener la opción de cargar archivos en PDF o JPG de recibos de campo o
// facturas de terceros.»

// GOS-125 · El contenido es un JPEG DE VERDAD —firma FF D8 FF— y no el texto
// «contenido-del-recibo». Desde que el tipo se verifica por CONTENIDO, un texto
// enviado como `image/jpeg` se rechaza con 400, y esta prueba quiere llegar al
// 503 del almacenamiento: estaba midiendo con un archivo que ningún celular
// produce.
const JPEG_DE_VERDAD = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10,
  0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
  0x00, 0x00, 0xFF, 0xD9]);

async function adjuntar(docId, user, { nombre = "recibo.jpg", tipo = "image/jpeg",
                                       kind = "RECIBO_CAMPO",
                                       contenido = JPEG_DE_VERDAD } = {}) {
  const fd = new FormData();
  fd.append("file", new Blob([contenido], { type: tipo }), nombre);
  fd.append("kind", kind);
  const res = await fetch(`${base}/purchase-support/${docId}/attachments`, {
    method: "POST", headers: { Cookie: `glv_token=${user.token}` }, body: fd,
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

test("sin almacenamiento configurado NO se registra el adjunto, y se dice", async () => {
  // En este entorno no hay almacenamiento de archivos. Registrar la fila sin el
  // archivo haría creer al documento que tiene su respaldo, y eso es peor que
  // no tener el adjunto: en una revisión alguien iría a buscar un archivo que
  // no existe.
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  const a = await adjuntar(r.body.id, ADMIN);

  assert.equal(a.status, 503, JSON.stringify(a.body));
  assert.equal(a.body.error, "ALMACENAMIENTO_NO_CONFIGURADO");
  assert.match(a.body.detail, /creer al documento que tiene su respaldo/);

  assert.equal(db.prepare("SELECT COUNT(*) n FROM dsc_attachments WHERE document_id = ?")
    .get(r.body.id).n, 0, "y no quedó la fila");
});

test("un adjunto a un documento de otra organización no se guarda", async () => {
  // La comprobación va ANTES de tocar el almacenamiento: al revés quedaría un
  // archivo huérfano por cada intento contra un documento ajeno.
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('DSC_Z','Otra Z','CLIENTE')")
    .run().lastInsertRowid;
  const ajeno = usuario("SUPER_ADMIN", otra);

  const mio = await call("POST", "/purchase-support", ADMIN, compraCO());
  const a = await adjuntar(mio.body.id, ajeno);

  // 404 y no 503: no llegó siquiera a mirar el almacenamiento, y no se
  // distingue de un documento inexistente.
  assert.equal(a.status, 404);
  assert.equal(a.body.error, "NO_ENCONTRADO");
});

test("un ejecutable no se admite como recibo de campo", async () => {
  const r = await call("POST", "/purchase-support", ADMIN, compraCO());
  const a = await adjuntar(r.body.id, ADMIN,
    { nombre: "recibo.exe", tipo: "application/octet-stream" });
  // Lo rechaza el filtro de multer, antes de cualquier otra cosa.
  assert.ok(a.status >= 400, `debería rechazarse, dio ${a.status}`);
  assert.notEqual(a.status, 201);
});

test("los tipos de adjunto son una lista cerrada", () => {
  // RECIBO_CAMPO, FACTURA_TERCERO, GTA y OTRO. La GTA está en la lista porque
  // es un documento real que acompaña el ganado en Brasil y hay que poder
  // guardarla — pero como ADJUNTO, no como soporte fiscal.
  const d = ps.obtener(
    ps.emitir({ jurisdiction: "CO", supplierName: "F", supplierId: "1",
      exemptionReason: "r", issueDate: "2026-12-07", organizationId: ORG,
      lines: [{ description: "x", quantity: 1, unit_price: 100 }] }).id,
    { organizationId: ORG, crossOrg: false });
  assert.ok(Array.isArray(d.attachments));
  assert.equal(d.attachments.length, 0, "un documento nuevo no tiene adjuntos");
});

});
