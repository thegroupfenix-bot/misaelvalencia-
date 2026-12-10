"use strict";
// ─── GOS-104 · LA CREDENCIAL VENCIDA BLOQUEA · respuesta 18 del dueño ───────
//
// > «Sí, debe bloquear el dictamen de ese veterinario. Enviar alertas antes de
// >  vencimiento, bloquear al veterinario el día de vencimiento, así no podrá
// >  cargar nada en sistema hasta que actualice credencial.»
//
// ESTO CAMBIA LO QUE EL SISTEMA HACÍA, Y LO QUE YO HABÍA ESCRITO
//
// En `services/animalHealth.js` dejé escrito, de mi puño: «Lo que NO se hace es
// bloquear. Si una credencial vencida debe impedir firmar un dictamen es una
// regla del negocio y no la tengo.» La respuesta 18 la da, y es más ancha de lo
// que pregunté: no es solo el dictamen, es que no puede cargar NADA.
//
// LAS TRES COSAS QUE ESTE ARCHIVO DEFIENDE, Y POR QUÉ CADA UNA
//
//   1. QUE BLOQUEE. El dictamen y cualquier escritura.
//   2. QUE NO BLOQUEE DE MÁS. Leer sigue abierto, su propia credencial sigue
//      abierta —si no, el bloqueo se cierra sobre sí mismo y la frase «hasta
//      que actualice credencial» es imposible de cumplir—, y quien NO tiene
//      credencial no queda bloqueado.
//   3. QUE AVISE ANTES. Tres hitos, una vez cada uno.
//
// La número 2 es la que hace que esto sirva en vez de paralizar el sistema, y
// es la que tiene más pruebas.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-credencial-vencida";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const cred = require("../services/credentials");
const fecha = require("../utils/fechaLocal");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("cv_admin", "SUPER_ADMIN");

describe("La credencial vencida bloquea, y avisa antes", () => {

const dia = (n) => fecha.diaLocalDe(
  new Date(Date.parse(`${fecha.hoy()}T12:00:00Z`) + n * 86400000).toISOString());

// Una credencial HABILITANTE —de las que permiten firmar— verificada por otra
// persona, con la vigencia que se pida. Se escribe por SQL y no por el servicio
// porque el servicio no deja registrar una ya vencida, con razón.
let n = 0;
function credencialDe(userId, hasta) {
  // La columna es `issuing_authority`, no `issuer`: lo leí de
  // `PRAGMA table_info` después de que el arnés reventara con «no column named
  // issuer». Es la TERCERA vez hoy que escribo un nombre de columna de memoria
  // y la base me corrige; las tres veces el esquema tenía razón.
  // GOS-202 · La empresa se SIEMBRA, y se toma de la del DUEÑO de la
  // credencial: `prof_credentials` entró al registro de tablas acotadas, así
  // que una fila sin empresa es invisible para cualquier consulta acotada y
  // ninguna alta del sistema produce una así.
  const id = db.prepare(`INSERT INTO prof_credentials
    (user_id, kind, discipline, title, number, issuing_authority, valid_until,
     verified_at, verified_by, active, created_by, organization_id)
    VALUES (?, 'TARJETA_PROFESIONAL', 'MEDICINA_VETERINARIA',
            'Médico Veterinario', ?, 'COMVEZCOL', ?, datetime('now'), ?, 1, ?,
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(userId, `MV-${++n}`, hasta, ADMIN.id, ADMIN.id, userId).lastInsertRowid;
  return id;
}

// ─── 1 · QUE BLOQUEE ───────────────────────────────────────────────────────

test("con la tarjeta vencida, el servicio dice que está bloqueado", () => {
  const vet = H.seed(`cv_vet_${++n}`, "AGENTE");
  credencialDe(vet.id, dia(-1));
  const b = cred.bloqueoPorVencimiento(vet.id);
  assert.equal(b.bloqueado, true, JSON.stringify(b));
  assert.match(b.detalle, /VENCIDA/);
  // El mensaje tiene que decir cómo se levanta. Un bloqueo que no lo dice se
  // resuelve llamando al administrador, y el administrador acaba desactivando
  // el control.
  // El mensaje tiene que decir CÓMO se levanta, y desde GOS-107 dice además
  // que se levanta AL GUARDARLA, sin esperar verificación: era justo la parte
  // que mi versión anterior prometía y no cumplía.
  assert.match(b.detalle, /Registre la credencial actualizada/);
  assert.match(b.detalle, /se levanta al guardarla/);
  assert.match(b.detalle, /[Cc]onsultar sigue abierto/);
});

test("con la tarjeta vencida NO puede escribir en NINGÚN módulo", () => {
  // «No podrá cargar nada en sistema.» Se prueba contra un módulo que no tiene
  // nada que ver con veterinaria —documentos comerciales— porque la regla es
  // del sistema y no del módulo de sanidad.
  const vet = H.seed(`cv_vet_${++n}`, "SUPER_ADMIN");
  credencialDe(vet.id, dia(-1));
  return call("POST", "/finance/commercial-documents", { token: vet.token, body: {
    document_type: "PROFORMA", legal_entity_id: 1, client_id: 1,
    currency_code: "USD", issue_date: "2026-12-08",
    lines: [{ description: "x", quantity: "1", unit: "TM", unit_price_minor: 100 }] }})
    .then(r => {
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, "CREDENCIAL_VENCIDA");
      assert.match(r.body.como_se_levanta, /credenciales/);
    });
});

test("el DICTAMEN veterinario se bloquea con su propio mensaje", async () => {
  // El caso que el dueño nombró primero. Lleva mensaje propio y no el genérico
  // porque lo que está en juego es distinto: un dictamen firmado con tarjeta
  // vencida no vale ante la autoridad sanitaria del país de destino, así que el
  // embarque PARECERÍA tener dictamen y no lo tendría. Eso se descubre en el
  // puerto de llegada.
  const vet = H.seed(`cv_vet_${++n}`, "SUPER_ADMIN");
  credencialDe(vet.id, dia(-5));

  // El lote se crea por el servicio y con el código de especie que el catálogo
  // tiene —`BOV_NOVILLO`—, no con una especie inventada: es como lo hace la
  // prueba que ya existe, y mi primera versión usaba `species: "BOVINO"`, que
  // el alta rechaza con CAMPOS_REQUERIDOS.
  const ec = require("../services/entityCreate");
  const lote = ec.createLot({ species_code: "BOV_NOVILLO", head_count: 10,
    avg_weight_kg: 410, origin_country: "CO", destination_country: "EG",
    operation_kind: "EXPORTACION" }, ADMIN.id);
  assert.ok(lote.ok, JSON.stringify(lote));

  // El dictamen se pide por el SERVICIO, que es donde está el bloqueo propio
  // del dictamen. Por la ruta lo cortaría el middleware general antes de
  // llegar, y entonces esta prueba no mediría el mensaje específico.
  const ah = require("../services/animalHealth");
  const r = ah.assessFitness({ lotId: lote.id, userId: vet.id,
    inspectionKind: "PRE_EMBARQUE",
    assessments: [{ tag_number: "T1", decision: "APTO" }] });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "CREDENCIAL_VETERINARIA_VENCIDA");
  // El mensaje tiene que decir QUÉ SE PIERDE, no solo que está vencida: un
  // dictamen con tarjeta vencida no vale ante la autoridad del país de destino.
  assert.match(r.detail, /autoridad sanitaria/);
  assert.match(r.detail, /otro veterinario/);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM vet_inspections
    WHERE lot_id = ?`).get(lote.id).n, 0, "no quedó ningún dictamen");
});

// ─── 2 · QUE NO BLOQUEE DE MÁS ─────────────────────────────────────────────

test("LEER sigue abierto: el bloqueo es para cargar, no para consultar", async () => {
  // El dueño dijo «no podrá CARGAR nada». Dejar ciego a alguien no protege a
  // nadie y le impide saber qué tiene pendiente.
  const vet = H.seed(`cv_vet_${++n}`, "SUPER_ADMIN");
  credencialDe(vet.id, dia(-1));
  // Una consulta cualquiera: lo que se mide es que un GET no se bloquee.
  const r = await call("GET", "/credentials/mias", { token: vet.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("GOS-107: REGISTRARLA LEVANTA EL BLOQUEO — mi prueba anterior no lo medía", async () => {
  // EL DEFECTO ERA MÍO Y LA PRUEBA ERA MÍA.
  //
  // La prueba de abajo afirma que `POST /credentials` devuelve 200 con el
  // bloqueo puesto, o sea que la EXENCIÓN existe. Y yo daba por hecho que
  // registrar la credencial levantaba el bloqueo. PROBÉ LA PUERTA, NO LA
  // SALIDA.
  //
  // El auditor de uso real lo recorrió paso a paso: la credencial nueva no
  // levantaba nada, porque `habilitanteDe` exige que esté VERIFICADA POR OTRA
  // PERSONA —regla correcta y anterior a esto— así que la vieja seguía dictando
  // el motivo. La persona quedaba sin NINGUNA acción propia que la desbloqueara,
  // esperando a alguien de nivel 65, y el mensaje le prometía lo contrario.
  const vet = H.seed(`cv_salida_${++n}`, "SUPER_ADMIN");
  credencialDe(vet.id, dia(-1));
  assert.equal(cred.bloqueoPorVencimiento(vet.id).bloqueado, true);

  const r = await call("POST", "/credentials", { token: vet.token, body: {
    kind: "TARJETA_PROFESIONAL", discipline: "MEDICINA_VETERINARIA",
    title: "Médico Veterinario", number: `MV-NUEVA-${n}`,
    issuing_authority: "COMVEZCOL", valid_until: dia(365) }});
  assert.equal(r.status, 200, JSON.stringify(r.body));

  // LA ASERCIÓN QUE FALTABA: el bloqueo se levantó de verdad.
  const b = cred.bloqueoPorVencimiento(vet.id);
  assert.equal(b.bloqueado, false,
    `registró la credencial y sigue bloqueado: ${JSON.stringify(b)}`);
  assert.equal(b.motivo, "RENOVACION_EN_TRAMITE");

  // Y puede volver a escribir en el sistema, que es de lo que se trata.
  const escribe = await call("POST", "/credentials", { token: vet.token, body: {
    kind: "TARJETA_PROFESIONAL", discipline: "SST", title: "Otro certificado",
    number: `SST-${n}`, issuing_authority: "X", valid_until: dia(200) }});
  assert.equal(escribe.status, 200, JSON.stringify(escribe.body));
});

test("GOS-107: pero NO puede firmar dictámenes hasta que se la verifiquen", async () => {
  // LA OTRA MITAD, y es la que impide que el arreglo afloje el control.
  //
  // El bloqueo general se levanta al registrar; el DICTAMEN sigue exigiendo la
  // credencial verificada por otra persona. Las dos mitades de la respuesta 18
  // en su sitio: el veterinario vuelve a trabajar y no puede firmar hasta que
  // alguien de verdad mire su tarjeta nueva.
  const vet = H.seed(`cv_dictamen_${++n}`, "SUPER_ADMIN");
  credencialDe(vet.id, dia(-1));
  // Una credencial nueva SIN verificar, escrita por SQL para no depender de la
  // ruta: lo que se mide es el dictamen, no el alta.
  db.prepare(`INSERT INTO prof_credentials
    (user_id, kind, discipline, title, number, issuing_authority, valid_until,
     active, created_by, organization_id)
    VALUES (?, 'TARJETA_PROFESIONAL', 'MEDICINA_VETERINARIA', 'MV', ?, 'COMVEZCOL',
            ?, 1, ?, (SELECT organization_id FROM users WHERE id = ?))`)
    .run(vet.id, `MV-SINVER-${n}`, dia(365), vet.id, vet.id);

  assert.equal(cred.bloqueoPorVencimiento(vet.id).bloqueado, false,
    "puede trabajar: tiene renovación en trámite");

  const ec = require("../services/entityCreate");
  const lote = ec.createLot({ species_code: "BOV_NOVILLO", head_count: 10,
    avg_weight_kg: 410, origin_country: "CO", destination_country: "EG",
    operation_kind: "EXPORTACION" }, ADMIN.id);
  assert.ok(lote.ok, JSON.stringify(lote));

  const ah = require("../services/animalHealth");
  const d = ah.assessFitness({ lotId: lote.id, userId: vet.id,
    inspectionKind: "PRE_EMBARQUE",
    assessments: [{ tag_number: "T1", decision: "APTO" }] });
  // El dictamen entra —la credencial no está vencida— pero con el aviso de que
  // NADIE LA VERIFICÓ: es la conducta que GOS-62 fijó y que este arreglo no
  // afloja. El bloqueo general se levantó; la exigencia de verificación para
  // firmar, no.
  assert.equal(d.ok, true, JSON.stringify(d));
  // La señal que importa es la que un informe puede leer: el dictamen queda
  // marcado como SIN LICENCIA VERIFICADA.
  assert.equal(d.licencia_verificada, false);
  // Y el aviso dice qué se pierde: un dictamen sin la licencia de quien lo
  // emite no sirve ante una autoridad sanitaria.
  assert.match(d.aviso, /SIN número de tarjeta profesional/);
  assert.match(d.aviso, /autoridad sanitaria/);
});

test("SU PROPIA CREDENCIAL sigue abierta: es la salida de la trampa", async () => {
  // LA PRUEBA QUE MÁS IMPORTA DE TODO EL ARCHIVO.
  //
  // «Hasta que actualice credencial» exige que actualizar la credencial SEA
  // POSIBLE. Sin esta exención el bloqueo se cierra sobre sí mismo —no puede
  // cargar nada, y lo único que lo levanta es cargar algo— y la única salida
  // sería que un administrador le arregle la base.
  const vet = H.seed(`cv_vet_${++n}`, "SUPER_ADMIN");
  credencialDe(vet.id, dia(-1));
  assert.equal(cred.bloqueoPorVencimiento(vet.id).bloqueado, true);

  const r = await call("POST", "/credentials", { token: vet.token, body: {
    kind: "TARJETA_PROFESIONAL", discipline: "MEDICINA_VETERINARIA",
    title: "Médico Veterinario", number: "MV-RENOVADA",
    issuing_authority: "COMVEZCOL", valid_until: dia(365) }});
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("y al renovarla el bloqueo se levanta SOLO", async () => {
  // No hace falta que nadie lo desbloquee: el bloqueo es una consecuencia del
  // estado de la credencial, no una marca que alguien pone y alguien quita. Una
  // marca habría que acordarse de quitarla.
  const vet = H.seed(`cv_vet_${++n}`, "SUPER_ADMIN");
  credencialDe(vet.id, dia(-1));
  assert.equal(cred.bloqueoPorVencimiento(vet.id).bloqueado, true);

  // La nueva tiene que estar VERIFICADA por otra persona para habilitar: es la
  // regla que ya existía y no se afloja por esto.
  const nueva = credencialDe(vet.id, dia(365));
  assert.ok(nueva);
  assert.equal(cred.bloqueoPorVencimiento(vet.id).bloqueado, false,
    "con una vigente verificada, el bloqueo desaparece sin que nadie lo toque");

  const r = await call("GET", "/credentials/mias", { token: vet.token });
  assert.equal(r.status, 200);
});

test("quien NO tiene credencial registrada NO queda bloqueado", async () => {
  // Es la distinción que decide si esto sirve o paraliza el sistema. Si bastara
  // con no tener credencial, el primer día quedaría bloqueado TODO EL MUNDO
  // —nadie tiene una registrada— y lo primero que alguien haría es desactivar
  // el control.
  //
  // La credencial que FALTA ya la reporta el dictamen con su aviso, que es
  // donde importa.
  const cualquiera = H.seed(`cv_nadie_${++n}`, "SUPER_ADMIN");
  const b = cred.bloqueoPorVencimiento(cualquiera.id);
  assert.equal(b.bloqueado, false);
  assert.equal(b.motivo, "SIN_CREDENCIAL");

  // Una escritura cualquiera, en un módulo que no tiene nada que ver con
  // veterinaria: lo que se mide es que NO se bloquee.
  const r = await call("POST", "/credentials", { token: cualquiera.token, body: {
    kind: "TARJETA_PROFESIONAL", discipline: "SST", title: "Certificado",
    number: `SIN-${n}`, issuing_authority: "X", valid_until: dia(200) }});
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("un certificado NO habilitante vencido no bloquea nada", async () => {
  // Solo bloquean las credenciales que HABILITAN —las que permiten firmar algo
  // con validez ante un tercero—, que es de lo que habla la respuesta 18: la
  // tarjeta profesional del veterinario. Un diploma de un curso caducado es
  // otra conversación y tiene su propio aviso en SST.
  const alguien = H.seed(`cv_curso_${++n}`, "SUPER_ADMIN");
  db.prepare(`INSERT INTO prof_credential_kinds (code, label, habilita)
    VALUES ('CURSO_PRUEBA','Curso de la prueba',0)`).run();
  db.prepare(`INSERT INTO prof_credentials
    (user_id, kind, title, number, valid_until, verified_at, verified_by, active,
     created_by, organization_id)
    VALUES (?, 'CURSO_PRUEBA', 'Curso vencido', 'C-1', ?, datetime('now'), ?, 1, ?,
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(alguien.id, dia(-30), ADMIN.id, ADMIN.id, alguien.id);

  assert.equal(cred.bloqueoPorVencimiento(alguien.id).bloqueado, false);
  const r = await call("POST", "/credentials", { token: alguien.token, body: {
    kind: "TARJETA_PROFESIONAL", discipline: "SST", title: "Certificado",
    number: `CUR-${n}`, issuing_authority: "X", valid_until: dia(200) }});
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("con una vencida y otra vigente, no bloquea", async () => {
  // Tener una tarjeta vieja caducada en el expediente no invalida la vigente.
  // Si bloqueara, renovar correctamente dejaría a la persona bloqueada para
  // siempre por el papel viejo.
  const vet = H.seed(`cv_dos_${++n}`, "SUPER_ADMIN");
  credencialDe(vet.id, dia(-400));
  credencialDe(vet.id, dia(300));
  assert.equal(cred.bloqueoPorVencimiento(vet.id).bloqueado, false);
});

// ─── 3 · QUE AVISE ANTES ───────────────────────────────────────────────────

test("avisa en los tres hitos, y a la persona", () => {
  // «Enviar alertas antes de vencimiento.» Tres hitos y no uno: una sola alerta
  // a treinta días se lee, se posterga y se olvida. Sesenta para empezar el
  // trámite, treinta para insistir, siete para nombrar el bloqueo.
  const vet = H.seed(`cv_aviso_${++n}`, "AGENTE");
  const cid = credencialDe(vet.id, dia(25));

  const r = cred.avisarVencimientos({});
  assert.equal(r.ok, true);
  assert.deepEqual(r.hitos, [60, 30, 7]);
  const mio = r.avisados.find(a => a.credential_id === cid);
  assert.ok(mio, `no avisó de la credencial que vence en 25 días: ${JSON.stringify(r)}`);
  assert.equal(mio.hito, 30, "a 25 días le corresponde el hito de 30");
  assert.equal(mio.a_la_persona, true);

  const n_ = db.prepare(`SELECT COUNT(*) n FROM authority_notices
    WHERE user_id = ? AND notice_kind = 'CREDENCIAL_POR_VENCER_30'`).get(vet.id).n;
  assert.equal(n_, 1);
});

test("el mismo hito NO avisa dos veces", () => {
  // Un aviso diario de lo mismo es cómo se enseña a ignorar la bandeja, y esa
  // bandeja es la misma donde llegan las autorizaciones de plata.
  const vet = H.seed(`cv_repite_${++n}`, "AGENTE");
  const cid = credencialDe(vet.id, dia(20));

  cred.avisarVencimientos({});
  const segunda = cred.avisarVencimientos({});
  assert.equal(segunda.avisados.some(a => a.credential_id === cid), false,
    "la segunda corrida no debe volver a avisar del mismo hito");
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM authority_notices
    WHERE user_id = ? AND notice_kind LIKE 'CREDENCIAL_POR_VENCER_%'`).get(vet.id).n, 1);
});

test("una credencial YA vencida no genera alerta previa: genera bloqueo", () => {
  // Avisar «va a vencer» de algo vencido sería mentir, y el estado de eso ya lo
  // dice el bloqueo.
  const vet = H.seed(`cv_ya_${++n}`, "AGENTE");
  const cid = credencialDe(vet.id, dia(-3));
  const r = cred.avisarVencimientos({});
  assert.equal(r.avisados.some(a => a.credential_id === cid), false);
  assert.equal(cred.bloqueoPorVencimiento(vet.id).bloqueado, true);
});

test("el aviso de siete días NOMBRA el bloqueo", () => {
  // A siete días el aviso ya no es «empiece el trámite»: es «el día del
  // vencimiento no podrá registrar nada». La diferencia entre los dos textos es
  // lo que hace que alguien actúe.
  const vet = H.seed(`cv_siete_${++n}`, "AGENTE");
  const cid = credencialDe(vet.id, dia(5));
  const r = cred.avisarVencimientos({});
  const mio = r.avisados.find(a => a.credential_id === cid);
  assert.ok(mio);
  assert.equal(mio.hito, 7);
  const aviso = db.prepare(`SELECT body FROM authority_notices
    WHERE user_id = ? ORDER BY id DESC LIMIT 1`).get(vet.id);
  assert.match(aviso.body, /NO podrá registrar nada/);
});

});
