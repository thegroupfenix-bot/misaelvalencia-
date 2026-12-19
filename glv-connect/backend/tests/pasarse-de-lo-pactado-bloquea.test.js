"use strict";
// GOS-505 · PASARSE DE LO PACTADO: AVISA, ABRE NOVEDAD Y BLOQUEA
//
// DE DÓNDE SALE, Y ES LA RESPUESTA DEL DUEÑO A LA P72, DEL 19-12-2026
//
//   «Avisa, genera la novedad y bloquea hasta habilitación del funcionario
//    que agregue y tenga esa facultad: un jefe, director o coordinador,
//    agregando informe y trazabilidad de esto.»
//
// Las tres cosas, y ninguna sobra: avisar sin bloquear deja salir el
// embarque; bloquear sin novedad no deja rastro de que pasó; y habilitar sin
// informe no se puede defender después ante nadie.
//
// LAS FACULTADES NO SE INVENTARON. El catálogo ya traía COORDINADOR (40),
// JEFE_AREA (50), AUTORIZA_EXCEPCION (60, «Autorizado para excepciones») y
// DIRECCION (90): los tres cargos que nombró el dueño más la facultad
// genérica de excepción, que es literalmente lo que es pasarse de lo pactado.
//
// Y él dijo «el funcionario que TENGA ESA FACULTAD», no «que tenga ese
// cargo». Por eso se consulta la facultad concedida: un director sin ella no
// habilita, y un coordinador con ella sí. Eso lo defiende una prueba de acá.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-excesos";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const ent = require("../services/spaEntregas");
const exc = require("../services/spaExcesos");
const authority = require("../services/authority");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("exc_admin", "SUPER_ADMIN");
const ORG = ADMIN.organization_id;
const ALC = { ok: true, orgId: ORG, cruza: 0 };

let n = 0;
function contrato({ cabezas = 1000 } = {}) {
  const id = `SPA-EXC-${++n}`;
  db.prepare(`INSERT INTO documents
      (id, type, status, client, agent, date, destination, product,
       headcount, organization_id)
    VALUES (?, 'SPA', 'Activo', 'Comprador del Golfo', 'Agente', '2026-12-19',
            'AE', 'Urea granulada', ?, ?)`).run(id, cabezas, ORG);
  return id;
}

function conFacultad(usuario, codigo) {
  authority.grantAuthority({
    // SOBRE CONTRATOS, no en general: tres de las cuatro facultades exigen
    // alcance, y el motor lo rechaza sin él. Es más preciso así: un
    // coordinador de bodega no habilita un exceso de contrato por serlo.
    userId: usuario.id, authorityCode: codigo, scope: exc.ALCANCE,
    // EL TECHO DE MONTO lo exige el motor de autoridades: «dejarlo abierto
    // equivale a autoridad ilimitada sin decirlo». Acá se pone alto a
    // propósito, porque lo que esta prueba mide es la FACULTAD, no el techo.
    //
    // Y abre una pregunta que no decido yo: un exceso tiene valor en plata
    // --las toneladas de más por su precio-- y hoy el techo NO se compara
    // contra él. Un coordinador con techo de cincuenta millones puede
    // habilitar un exceso de dos mil. Queda como P75.
    limitMinor: 9_999_999_999_00, limitCurrency: "COP",
    grantedBy: ADMIN.id, organizationId: ORG,
  });
}

describe("Pasarse de lo pactado", () => {

// ─── 1 · BLOQUEA, Y NO DEJA LA ENTREGA ESCRITA ─────────────────────────────

test("bloquea, abre la novedad y NO escribe la entrega", () => {
  const id = contrato({ cabezas: 1000 });
  const r = ent.imputar({ documentId: id, cantidad: 1200,
                          nota: "El barco cargó de más en origen" }, ADMIN);

  assert.equal(r.ok, false);
  assert.equal(r.error, "EXCESO_SIN_HABILITAR");
  assert.equal(r.exceso, 200);
  assert.ok(r.novedad_id);
  assert.match(r.detail, /no se registró/i);

  // Lo que más importa: un bloqueo que igual inserta es PEOR que no
  // bloquear, porque deja el dato y además dice que no lo dejó.
  assert.equal(ent.saldo(id, ADMIN).entregado, 0);

  // Y el informe de quien intentó queda guardado. Se pide al intentar y no
  // después: quien despacha es el que sabe por qué viene de más, y
  // preguntárselo a otro más tarde produce una explicación inventada.
  const nov = exc.listar(id, ALC)[0];
  assert.equal(nov.estado, "PENDIENTE");
  assert.match(nov.informe, /cargó de más/);
  assert.equal(nov.contratado, 1000);
  assert.equal(nov.entregado_antes, 0);
});

test("dentro de lo pactado NO bloquea ni abre novedad", () => {
  // El contrapeso. Sin esto, un bloqueo que se disparara SIEMPRE pasaría la
  // prueba de arriba sin problema, y nadie podría despachar nada.
  const id = contrato({ cabezas: 1000 });
  const r = ent.imputar({ documentId: id, cantidad: 1000 }, ADMIN);
  assert.equal(r.ok, true, "justo lo contratado tiene que entrar");
  assert.equal(exc.listar(id, ALC).length, 0, "y no abre ninguna novedad");
});

test("un contrato sin cantidad contratada no se puede exceder", () => {
  // No hay contra qué pasarse. Bloquear acá impediría despachar contra
  // contratos viejos que nunca trajeron la cantidad, y eso sí paralizaría
  // embarques que hoy salen.
  const id = `SPA-EXC-SIN-${++n}`;
  db.prepare(`INSERT INTO documents
      (id, type, status, client, agent, date, destination, product, organization_id)
    VALUES (?, 'SPA', 'Activo', 'C', 'A', '2026-12-19', 'AE', 'Urea', ?)`)
    .run(id, ORG);
  assert.equal(ent.imputar({ documentId: id, cantidad: 500 }, ADMIN).ok, true);
});

// ─── 2 · QUIÉN PUEDE HABILITAR: LA FACULTAD, NO EL CARGO ───────────────────

test("sin facultad concedida no se habilita, aunque sea superusuario", () => {
  const id = contrato({ cabezas: 1000 });
  const nov = ent.imputar({ documentId: id, cantidad: 1200 }, ADMIN).novedad_id;

  const sinNada = H.seed("exc_sin_facultad", "DIRECTOR");
  const r = exc.resolver({ novedadId: nov, decision: "HABILITADA",
                           motivo: "Lo autorizo porque sí, sin facultad",
                           user: sinNada, alcance: ALC });
  assert.equal(r.ok, false);
  assert.equal(r.error, "SIN_FACULTAD_PARA_HABILITAR");
  assert.match(r.detail, /se concede/,
    "tiene que explicar que el cargo no basta: la facultad se concede");
});

test("con la facultad concedida sí habilita, y queda cuál se usó", () => {
  const id = contrato({ cabezas: 1000 });
  const nov = ent.imputar({ documentId: id, cantidad: 1200 }, ADMIN).novedad_id;

  const coord = H.seed("exc_coordinador", "LOGISTICS");
  conFacultad(coord, "COORDINADOR");

  const r = exc.resolver({ novedadId: nov, decision: "HABILITADA",
                           motivo: "El proveedor embarcó 1.200 y el buque ya zarpó",
                           user: coord, alcance: ALC });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.facultad, "COORDINADOR");

  // Guardar la facultad y no solo el nombre importa: la persona puede
  // perderla mañana, y la novedad tiene que seguir diciendo con cuál se
  // autorizó entonces.
  const guardada = exc.listar(id, ALC)[0];
  assert.equal(guardada.resuelta_facultad, "COORDINADOR");
  assert.equal(guardada.resuelta_por, coord.id);
  assert.match(guardada.motivo, /zarpó/);
});

test("el motivo es obligatorio, también para rechazar", () => {
  // «Agregando informe y trazabilidad de esto» fue literal. Sin motivo
  // escrito, dentro de seis meses nadie puede explicar por qué salió ese
  // embarque.
  const id = contrato({ cabezas: 1000 });
  const nov = ent.imputar({ documentId: id, cantidad: 1200 }, ADMIN).novedad_id;
  const jefe = H.seed("exc_jefe_motivo", "LOGISTICS");
  conFacultad(jefe, "JEFE_AREA");

  for (const decision of ["HABILITADA", "RECHAZADA"]) {
    const r = exc.resolver({ novedadId: nov, decision, motivo: "ok",
                             user: jefe, alcance: ALC });
    assert.equal(r.ok, false, `${decision} sin motivo tiene que rechazarse`);
    assert.equal(r.error, "MOTIVO_OBLIGATORIO");
  }
});

// ─── 3 · LA HABILITACIÓN SE GASTA ──────────────────────────────────────────

test("habilitada, la entrega entra una vez y la habilitación queda gastada", () => {
  const id = contrato({ cabezas: 1000 });
  const nov = ent.imputar({ documentId: id, cantidad: 1200 }, ADMIN).novedad_id;
  const jefe = H.seed("exc_jefe_gasta", "LOGISTICS");
  conFacultad(jefe, "JEFE_AREA");
  exc.resolver({ novedadId: nov, decision: "HABILITADA",
                 motivo: "Sobrepeso de origen aceptado por el cliente",
                 user: jefe, alcance: ALC });

  const primera = ent.imputar({ documentId: id, cantidad: 1200 }, ADMIN);
  assert.equal(primera.ok, true, "con la habilitación, entra");
  assert.equal(primera.habilitacion_usada, nov);
  assert.equal(exc.listar(id, ALC).find((x) => x.id === nov).estado, "USADA");

  // Y el segundo intento vuelve a bloquear. Una habilitación que sirviera dos
  // veces no sería una excepción autorizada: sería una puerta abierta.
  const segunda = ent.imputar({ documentId: id, cantidad: 500 }, ADMIN);
  assert.equal(segunda.ok, false, "la habilitación gastada no sirve otra vez");
  assert.equal(segunda.error, "EXCESO_SIN_HABILITAR");
});

test("una novedad ya resuelta no se reabre", () => {
  const id = contrato({ cabezas: 1000 });
  const nov = ent.imputar({ documentId: id, cantidad: 1200 }, ADMIN).novedad_id;
  const jefe = H.seed("exc_jefe_reabrir", "LOGISTICS");
  conFacultad(jefe, "JEFE_AREA");
  exc.resolver({ novedadId: nov, decision: "RECHAZADA",
                 motivo: "No se acepta el sobrepeso, se devuelve en origen",
                 user: jefe, alcance: ALC });

  const otra = exc.resolver({ novedadId: nov, decision: "HABILITADA",
                              motivo: "Me arrepentí y ahora sí la habilito",
                              user: jefe, alcance: ALC });
  assert.equal(otra.ok, false);
  assert.equal(otra.error, "NOVEDAD_YA_RESUELTA");
  assert.match(otra.detail, /novedad nueva/,
    "y explica el camino correcto: intentar otra vez abre otra novedad, que " +
    "es lo que deja el rastro de cuántas veces pasó");
});

// ─── 4 · LA TOLERANCIA, HOY EN CERO Y DECLARADA ────────────────────────────

test("la tolerancia es CERO mientras no llegue la de la norma", () => {
  // El dueño contestó que sale de la norma (P70) y falta el porcentaje.
  // Poner un 0,5 % «típico» dejaría pasar 150 toneladas de urea sin que nadie
  // las autorice. Esta prueba fija que el cero es deliberado: el día que
  // llegue el porcentaje, se pondrá roja y habrá que actualizarla a
  // conciencia, en vez de que el cambio pase inadvertido.
  assert.equal(exc.toleranciaPct({}), 0);

  const id = contrato({ cabezas: 1000 });
  const r = ent.imputar({ documentId: id, cantidad: 1000.5 }, ADMIN);
  assert.equal(r.ok, false, "medio punto de más también bloquea hoy");
  assert.match(r.detail, /tolerancia está en cero/i,
    "y la respuesta tiene que DECIR que la tolerancia está sin cargar");
});


// ─── 5 · EL CICLO COMPLETO POR HTTP, QUE ES COMO SE VA A USAR ──────────────

test("por HTTP: se bloquea, se habilita y entonces entra", async () => {
  const id = contrato({ cabezas: 1000 });
  const A = { token: ADMIN.token };

  // 1 · El intento se bloquea y devuelve 400 con la novedad.
  const primera = await call("POST", `/documents/${id}/entregas`,
    { ...A, body: { cantidad: 1200, nota: "Sobrepeso de origen" } });
  assert.equal(primera.status, 400, JSON.stringify(primera.body).slice(0, 250));
  assert.equal(primera.body.error, "EXCESO_SIN_HABILITAR");

  // 2 · La novedad se puede VER. Sin esto, quien tiene que habilitar no sabe
  //     qué hay pendiente ni por qué: el bloqueo sería invisible.
  const vistas = await call("GET", `/documents/${id}/excesos`, A);
  assert.equal(vistas.status, 200);
  assert.equal(vistas.body.excesos.length, 1);
  const nov = vistas.body.excesos[0];
  assert.equal(nov.estado, "PENDIENTE");
  assert.match(nov.informe, /Sobrepeso/);

  // 3 · Sin facultad, 403 aunque sea superusuario.
  const sinFacultad = await call("POST", `/documents/excesos/${nov.id}/resolver`,
    { ...A, body: { decision: "HABILITADA", motivo: "Lo autorizo sin facultad" } });
  assert.equal(sinFacultad.status, 403);
  assert.equal(sinFacultad.body.error, "SIN_FACULTAD_PARA_HABILITAR");

  // 4 · Con facultad, se habilita.
  const jefe = H.seed("exc_http_jefe", "LOGISTICS");
  conFacultad(jefe, "JEFE_AREA");
  const hab = await call("POST", `/documents/excesos/${nov.id}/resolver`,
    { token: jefe.token,
      body: { decision: "HABILITADA",
              motivo: "El buque ya zarpó con 1.200 y el cliente lo acepta" } });
  assert.equal(hab.status, 200, JSON.stringify(hab.body).slice(0, 250));
  assert.equal(hab.body.facultad, "JEFE_AREA");

  // 5 · Y ahora sí entra.
  const segunda = await call("POST", `/documents/${id}/entregas`,
    { ...A, body: { cantidad: 1200 } });
  assert.equal(segunda.status, 200, JSON.stringify(segunda.body).slice(0, 250));
  assert.equal(segunda.body.habilitacion_usada, nov.id);

  // 6 · Y la habilitación quedó gastada: el siguiente exceso vuelve a
  //     bloquear. Sin esta comprobación, una habilitación reutilizable
  //     pasaría por buena y sería una puerta abierta, no una excepción.
  const tercera = await call("POST", `/documents/${id}/entregas`,
    { ...A, body: { cantidad: 100 } });
  assert.equal(tercera.status, 400);
  assert.equal(tercera.body.error, "EXCESO_SIN_HABILITAR");
});

});
