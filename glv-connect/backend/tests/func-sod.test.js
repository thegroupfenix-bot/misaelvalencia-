"use strict";
// Segregación de funciones: los veintiún riesgos, y si de verdad bloquean.
//
// Hay dos preguntas distintas y el sistema las trata como una sola:
//
//   ¿DETECTA el motor la combinación prohibida? — es lo que hace sodEngine.
//   ¿BLOQUEA el sistema la acción? — es lo que tendría que hacer la ruta.
//
// Detectar sin bloquear deja un informe de riesgos bonito y la operación
// expuesta. Esta prueba recorre los veintiún riesgos por el primer camino y
// después busca, uno por uno, si el segundo existe.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func-sod";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const sod = require("../services/sodEngine");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("sod_admin", "SUPER_ADMIN");
const CORP  = H.seed("sod_corp",  "CORPORATE_ADMIN");
const DIR   = H.seed("sod_dir",   "DIRECTOR");

const RIESGOS = sod.loadRisks();
const fid = (code) => db.prepare("SELECT id FROM functions WHERE code = ?").get(code).id;

// ─── El catálogo ─────────────────────────────────────────────────────────────

describe("el catálogo de riesgos está completo y bien formado", () => {
  // El número exacto se deriva del catálogo activo, no se escribe a mano: el
  // catálogo de riesgos crece —durante la segunda pasada pasó de 21 a 22— y
  // una cifra fija convierte cada riesgo nuevo en una prueba en rojo que no
  // señala ningún defecto. Lo que importa afirmar es que el motor carga
  // TODOS los riesgos activos y ninguno inactivo, que es lo que esta prueba
  // mide de verdad.
  const ACTIVOS = db.prepare("SELECT COUNT(*) n FROM sod_risks WHERE active = 1").get().n;

  test("el motor carga todos los riesgos activos del catálogo, y solo esos", () => {
    assert.ok(ACTIVOS >= 21, `el catálogo tiene ${ACTIVOS} riesgos activos`);
    assert.equal(RIESGOS.length, ACTIVOS);
    assert.ok(RIESGOS.every(r => r.active !== 0));
  });

  test("cada riesgo SOD tiene funciones en los DOS lados", () => {
    const mal = RIESGOS.filter(r => r.risk_type === "SOD")
      .filter(r => !r.sideA.length || !r.sideB.length)
      .map(r => r.code);
    // Un riesgo SOD con un solo lado nunca se dispara: es una regla muerta.
    assert.deepEqual(mal, []);
  });

  test("cada riesgo de acción crítica tiene lado A y no tiene lado B", () => {
    const mal = RIESGOS.filter(r => r.risk_type === "ACCION_CRITICA")
      .filter(r => !r.sideA.length || r.sideB.length).map(r => r.code);
    assert.deepEqual(mal, []);
  });

  test("todos los niveles son de la escala conocida", () => {
    const raros = RIESGOS.filter(r => !["CRITICO", "ALTO", "MEDIO", "BAJO"].includes(r.level));
    assert.deepEqual(raros.map(r => r.code), []);
  });
});

// ─── Detección: un riesgo por vez ────────────────────────────────────────────

describe("el motor detecta cada combinación prohibida", () => {
  for (const r of RIESGOS.filter(x => x.risk_type === "SOD")) {
    test(`${r.code}: un solo lado no dispara, los dos sí`, () => {
      const soloA = sod.evaluateFunctionSet([r.sideA[0]]).map(x => x.code);
      const soloB = sod.evaluateFunctionSet([r.sideB[0]]).map(x => x.code);
      const ambos = sod.evaluateFunctionSet([r.sideA[0], r.sideB[0]]).map(x => x.code);

      assert.ok(!soloA.includes(r.code), `${r.code} se disparó con solo el lado A`);
      assert.ok(!soloB.includes(r.code), `${r.code} se disparó con solo el lado B`);
      assert.ok(ambos.includes(r.code), `${r.code} NO se disparó con los dos lados`);
    });
  }

  for (const r of RIESGOS.filter(x => x.risk_type === "ACCION_CRITICA")) {
    test(`${r.code}: basta tener la función`, () => {
      assert.ok(sod.evaluateFunctionSet([r.sideA[0]]).map(x => x.code).includes(r.code));
    });
  }

  test("un conjunto vacío no dispara ningún riesgo de combinación", () => {
    assert.deepEqual(sod.evaluateFunctionSet([]).map(r => r.code), []);
  });

  test("tener TODAS las funciones dispara TODOS los riesgos del catálogo", () => {
    // Igual que arriba: el número sale del catálogo. Lo que se afirma es que
    // no queda ni un riesgo que, teniéndolo todo, no se dispare —esos son las
    // reglas muertas—.
    const todas = db.prepare("SELECT id FROM functions").all().map(f => f.id);
    const activos = db.prepare("SELECT COUNT(*) n FROM sod_risks WHERE active = 1").get().n;
    assert.equal(sod.evaluateFunctionSet(todas).length, activos);
  });

  test("un riesgo desactivado deja de detectarse", () => {
    const r = RIESGOS.find(x => x.code === "SOD_COTIZA_APRUEBA");
    db.prepare("UPDATE sod_risks SET active = 0 WHERE id = ?").run(r.id);
    try {
      const d = sod.evaluateFunctionSet([r.sideA[0], r.sideB[0]]).map(x => x.code);
      assert.ok(!d.includes("SOD_COTIZA_APRUEBA"));
    } finally {
      db.prepare("UPDATE sod_risks SET active = 1 WHERE id = ?").run(r.id);
    }
  });
});

// ─── Funciones efectivas del usuario ─────────────────────────────────────────

describe("las funciones efectivas respetan vigencia y revocación", () => {
  after(() => H.clearFunctionConfig());

  test("una concesión vencida no cuenta para el riesgo", () => {
    const u = H.seed("sod_vencido", "ACCOUNTING");
    H.grantFunction(u.id, "FINANZAS_REGISTRO");
    H.grantFunction(u.id, "FINANZAS_APROBACION", { validUntil: "2019-12-31" });
    const v = sod.violationsForUser({ id: u.id, role: "ACCOUNTING" }).map(r => r.code);
    assert.ok(!v.includes("SOD_REGISTRA_APRUEBA_FIN"),
      "la función vencida no debería sostener el conflicto");
  });

  test("una revocación explícita deshace el riesgo", () => {
    const u = H.seed("sod_revocado", "ACCOUNTING");
    H.grantFunction(u.id, "FINANZAS_REGISTRO");
    H.grantFunction(u.id, "FINANZAS_APROBACION");
    const antes = sod.violationsForUser({ id: u.id, role: "ACCOUNTING" }).map(r => r.code);
    assert.ok(antes.includes("SOD_REGISTRA_APRUEBA_FIN"));

    H.grantFunction(u.id, "FINANZAS_APROBACION", { granted: 0 });
    const despues = sod.violationsForUser({ id: u.id, role: "ACCOUNTING" }).map(r => r.code);
    assert.ok(!despues.includes("SOD_REGISTRA_APRUEBA_FIN"));
  });

  test("el super usuario se reporta como riesgo estructural, no se esconde", () => {
    const v = sod.violationsForUser({ id: ADMIN.id, role: "SUPER_ADMIN" });
    assert.ok(v.length > 0, "concentrar todo tiene que quedar reportado");
    assert.ok(v.every(r => r.risk_type === "ACCION_CRITICA"));
    assert.ok(v.every(r => /super usuario/i.test(r.note)));
  });

  test("un usuario que no existe no tiene funciones ni violaciones", () => {
    assert.deepEqual(sod.effectiveFunctionIds({ id: 999999 }), []);
    assert.deepEqual(sod.violationsForUser({ id: 999999 }), []);
    assert.deepEqual(sod.effectiveFunctionIds(null), []);
    assert.deepEqual(sod.effectiveFunctionIds({}), []);
  });
});

// ─── Simulación preventiva ───────────────────────────────────────────────────

describe("la simulación preventiva no modifica nada y clasifica bien", () => {
  after(() => H.clearFunctionConfig());

  test("simular un conflicto crítico lo marca como bloqueante", () => {
    const u = H.seed("sod_sim", "ACCOUNTING");
    const s = sod.simulate({ userId: u.id,
      addFunctionIds: [fid("FINANZAS_REGISTRO"), fid("FINANZAS_APROBACION")] });
    assert.equal(s.ok, true);
    assert.ok(s.conflicts.map(c => c.code).includes("SOD_REGISTRA_APRUEBA_FIN"));
    assert.ok(s.blocking.map(c => c.code).includes("SOD_REGISTRA_APRUEBA_FIN"));
    // Y no guardó nada: simular es mirar, no asignar.
    assert.equal(db.prepare("SELECT COUNT(*) n FROM user_functions WHERE user_id = ?")
                   .get(u.id).n, 0);
  });

  test("un conflicto de nivel medio sale como conflicto pero no bloquea", () => {
    const u = H.seed("sod_sim_medio", "LOGISTICS");
    const s = sod.simulate({ userId: u.id,
      addFunctionIds: [fid("OPERACION_REGISTRO"), fid("OPERACION_APROBACION")] });
    const codigos = s.conflicts.map(c => c.code);
    assert.ok(codigos.includes("SOD_OPERA_APRUEBA"));
    assert.ok(!s.blocking.map(c => c.code).includes("SOD_OPERA_APRUEBA"),
      "SOD_OPERA_APRUEBA es MEDIO: se reporta, no se bloquea");
  });

  test("un conflicto que ya existía no se cuenta como nuevo", () => {
    const u = H.seed("sod_sim_previo", "ACCOUNTING");
    H.grantFunction(u.id, "FINANZAS_REGISTRO");
    H.grantFunction(u.id, "FINANZAS_APROBACION");
    const s = sod.simulate({ userId: u.id, addFunctionIds: [fid("PROVEEDORES_ALTA")] });
    const nuevos = s.newConflicts.map(c => c.code);
    assert.ok(!nuevos.includes("SOD_REGISTRA_APRUEBA_FIN"), "ese ya estaba");
    assert.ok(nuevos.includes("SOD_PROV_PAGO"), "este es nuevo y es crítico");
  });

  test("simular sobre un usuario inexistente responde, no revienta", () => {
    assert.deepEqual(sod.simulate({ userId: 999999 }), { ok: false, error: "USER_NOT_FOUND" });
  });
});

// ─── Barrido detectivo ───────────────────────────────────────────────────────

describe("el barrido registra y cierra las violaciones", () => {
  after(() => { H.clearFunctionConfig(); db.prepare("DELETE FROM sod_violations").run(); });

  test("el barrido abre la violación y la cierra cuando deja de aplicar", () => {
    const u = H.seed("sod_barrido", "TREASURY");
    H.grantFunction(u.id, "PROVEEDORES_ALTA");
    H.grantFunction(u.id, "FINANZAS_APROBACION");

    sod.scanAll();
    const abiertas = db.prepare(`SELECT r.code FROM sod_violations v
      JOIN sod_risks r ON r.id = v.risk_id
      WHERE v.user_id = ? AND v.status = 'ABIERTA'`).all(u.id).map(r => r.code);
    assert.ok(abiertas.includes("SOD_PROV_PAGO"));

    // Se retira una de las dos funciones y el barrido debe cerrar la violación.
    db.prepare("DELETE FROM user_functions WHERE user_id = ? AND function_id = ?")
      .run(u.id, fid("FINANZAS_APROBACION"));
    sod.scanAll();
    const sigue = db.prepare(`SELECT r.code FROM sod_violations v
      JOIN sod_risks r ON r.id = v.risk_id
      WHERE v.user_id = ? AND v.status = 'ABIERTA'`).all(u.id).map(r => r.code);
    assert.ok(!sigue.includes("SOD_PROV_PAGO"), "la violación resuelta debe cerrarse");
  });

  test("el barrido no abre violaciones contra el super usuario", () => {
    sod.scanAll();
    const n = db.prepare("SELECT COUNT(*) n FROM sod_violations WHERE user_id = ?")
                .get(ADMIN.id).n;
    assert.equal(n, 0, "el super usuario se reporta aparte, no como violación abierta");
  });

  test("el barrido no cuenta usuarios inactivos", () => {
    const u = H.seed("sod_inactivo", "TREASURY");
    H.grantFunction(u.id, "PROVEEDORES_ALTA");
    H.grantFunction(u.id, "FINANZAS_APROBACION");
    db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(u.id);
    sod.scanAll();
    const n = db.prepare("SELECT COUNT(*) n FROM sod_violations WHERE user_id = ? AND status='ABIERTA'")
                .get(u.id).n;
    assert.equal(n, 0);
  });

  test("las violaciones abiertas salen ordenadas por gravedad", () => {
    const u1 = H.seed("sod_ord_critico", "TREASURY");
    H.grantFunction(u1.id, "PROVEEDORES_ALTA");
    H.grantFunction(u1.id, "FINANZAS_APROBACION");
    const u2 = H.seed("sod_ord_medio", "LOGISTICS");
    H.grantFunction(u2.id, "OPERACION_REGISTRO");
    H.grantFunction(u2.id, "OPERACION_APROBACION");
    sod.scanAll();

    const niveles = sod.openViolations().map(v => v.level);
    const orden = { CRITICO: 1, ALTO: 2, MEDIO: 3 };
    for (let i = 1; i < niveles.length; i++) {
      assert.ok((orden[niveles[i - 1]] ?? 4) <= (orden[niveles[i]] ?? 4),
        `el orden de gravedad se rompe en ${niveles[i - 1]} → ${niveles[i]}`);
    }
  });
});

// ─── Las rutas de accesos: el control preventivo de verdad ───────────────────

describe("asignar funciones por HTTP respeta la segregación", () => {
  after(() => H.clearFunctionConfig());

  test("asignar a un cargo dos funciones críticamente incompatibles se rechaza", async () => {
    const pos = db.prepare("SELECT id FROM positions WHERE code = 'CONTADOR'").get();
    const r = await call("PUT", `/access/positions/${pos.id}/functions`, {
      token: CORP.token,
      body: { functions: [fid("FINANZAS_REGISTRO"), fid("FINANZAS_APROBACION")],
              reason: "prueba de segregación" } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "SOD_CONFLICT");
    assert.ok(r.body.blocking.map(b => b.code).includes("SOD_REGISTRA_APRUEBA_FIN"));
    // Y no guardó nada.
    assert.equal(db.prepare("SELECT COUNT(*) n FROM position_functions WHERE position_id = ?")
                   .get(pos.id).n, 0);
  });

  test("con el riesgo aceptado se guarda y queda constancia del motivo", async () => {
    const pos = db.prepare("SELECT id FROM positions WHERE code = 'TESORERO'").get();
    const r = await call("PUT", `/access/positions/${pos.id}/functions`, {
      token: CORP.token,
      body: { functions: [fid("FINANZAS_REGISTRO"), fid("FINANZAS_APROBACION")],
              reason: "empresa de dos personas, control compensatorio mensual",
              accept_risk: true } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.conflicts.map(c => c.code).includes("SOD_REGISTRA_APRUEBA_FIN"));
    const nota = db.prepare(`SELECT sod_note, reason FROM permission_audit
      WHERE target_type = 'position' AND target_id = ? ORDER BY id DESC LIMIT 1`)
      .get(String(pos.id));
    assert.match(nota.sod_note, /SOD_REGISTRA_APRUEBA_FIN/);
    assert.match(nota.reason, /dos personas/);
  });

  test("un conflicto de nivel medio se guarda y solo se reporta", async () => {
    const pos = db.prepare("SELECT id FROM positions WHERE code = 'COORDINADOR_LOGISTICO'").get();
    const r = await call("PUT", `/access/positions/${pos.id}/functions`, {
      token: CORP.token,
      body: { functions: [fid("OPERACION_REGISTRO"), fid("OPERACION_APROBACION")],
              reason: "operación pequeña" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.conflicts.map(c => c.code).includes("SOD_OPERA_APRUEBA"));
  });

  test("una excepción por usuario sin motivo ni vencimiento se rechaza", async () => {
    const u = H.seed("sod_http_user", "ACCOUNTING");
    const sinMotivo = await call("PUT", `/access/users/${u.id}/functions`, {
      token: CORP.token, body: { grant: [fid("FINANZAS_REGISTRO")] } });
    assert.equal(sinMotivo.status, 400);
    assert.equal(sinMotivo.body.error, "REASON_REQUIRED");

    const sinFecha = await call("PUT", `/access/users/${u.id}/functions`, {
      token: CORP.token, body: { grant: [fid("FINANZAS_REGISTRO")], reason: "turno" } });
    assert.equal(sinFecha.status, 400);
    assert.equal(sinFecha.body.error, "EXPIRY_REQUIRED");
  });

  test("conceder a un usuario las dos caras de un riesgo crítico se rechaza", async () => {
    const u = H.seed("sod_http_critico", "ACCOUNTING");
    const r = await call("PUT", `/access/users/${u.id}/functions`, {
      token: CORP.token, body: { grant: [fid("PROVEEDORES_ALTA"), fid("FINANZAS_APROBACION")],
                                 reason: "reemplazo de vacaciones",
                                 valid_until: "2027-12-31" } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.ok(r.body.blocking.map(b => b.code).includes("SOD_PROV_PAGO"));
  });

  test("solo el administrador corporativo asigna funciones", async () => {
    const pos = db.prepare("SELECT id FROM positions WHERE code = 'CONTADOR'").get();
    const r = await call("PUT", `/access/positions/${pos.id}/functions`, {
      token: DIR.token, body: { functions: [], reason: "x" } });
    assert.equal(r.status, 403, "el nivel 75 no alcanza: asignar accesos exige 90");
  });

  // ─── GOS-117 · DEFECTO 5 · SUMAR O REEMPLAZAR NO ES LO MISMO ─────────────
  //
  // `PUT /access/users/:id/functions` BORRA las concesiones del usuario y
  // escribe las nuevas, y la simulación de segregación evaluaba «lo que ya
  // tiene» ∪ «lo que se le concede»: un estado que nunca iba a existir.
  //
  // Lo que costaba: un contador que registra y pasa a aprobar —deja de
  // registrar— se rechazaba por «registra y aprueba». Y la única salida que el
  // error ofrecía era `accept_risk`, o sea registrar un riesgo aceptado que no
  // existe. El control enseñaba a saltárselo.
  test("reemplazar la función de un usuario por la contraria se puede", async () => {
    const u = H.seed("sod_reemplazo", "ACCOUNTING");
    const alta = await call("PUT", `/access/users/${u.id}/functions`, {
      token: CORP.token, body: { grant: [fid("FINANZAS_REGISTRO")],
                                 reason: "registra", valid_until: "2027-12-31" } });
    assert.equal(alta.status, 200, JSON.stringify(alta.body));

    // Deja de registrar y pasa a aprobar: el conjunto RESULTANTE es una sola
    // función y no tiene ningún conflicto.
    const cambio = await call("PUT", `/access/users/${u.id}/functions`, {
      token: CORP.token, body: { grant: [fid("FINANZAS_APROBACION")],
                                 reason: "ahora aprueba", valid_until: "2027-12-31" } });
    assert.equal(cambio.status, 200,
      `el conjunto final no tiene conflicto: ${JSON.stringify(cambio.body)}`);

    // Y quedó de verdad con una sola: si el guardado sumara, el reemplazo no
    // sería un reemplazo y esta prueba pasaría sin que nada cambiara.
    const fns = db.prepare(
      "SELECT function_id FROM user_functions WHERE user_id = ? AND granted = 1")
      .all(u.id).map(r => r.function_id);
    assert.deepEqual(fns, [fid("FINANZAS_APROBACION")]);
  });

  test("el reemplazo que SÍ crea el conflicto sigue rechazándose", async () => {
    // La mitad que impide que el arreglo apague el control: pedir las dos
    // caras del riesgo en el mismo reemplazo tiene que seguir dando 409.
    const u = H.seed("sod_reemplazo_malo", "ACCOUNTING");
    const r = await call("PUT", `/access/users/${u.id}/functions`, {
      token: CORP.token, body: {
        grant: [fid("FINANZAS_REGISTRO"), fid("FINANZAS_APROBACION")],
        reason: "las dos a la vez", valid_until: "2027-12-31" } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.ok(r.body.blocking.map(b => b.code).includes("SOD_REGISTRA_APRUEBA_FIN"));
  });

  test("lo que el CARGO concede sigue contando en el conjunto final", async () => {
    // El PUT borra `user_functions` y NO toca lo que concede el cargo, así que
    // el cargo tiene que entrar en el conjunto que se evalúa. Si no entrara,
    // se podría conceder por usuario la cara contraria a la que el cargo ya
    // da y el conflicto no se vería: el agujero que abre un reemplazo mal
    // simulado por el otro lado.
    const pos = db.prepare("SELECT id FROM positions WHERE active = 1 LIMIT 1").get().id;
    H.grantPositionFunction(pos, "FINANZAS_REGISTRO");
    const u = H.seed("sod_cargo_registra", "ACCOUNTING", { positionCode:
      db.prepare("SELECT code FROM positions WHERE id = ?").get(pos).code });
    const r = await call("PUT", `/access/users/${u.id}/functions`, {
      token: CORP.token, body: { grant: [fid("FINANZAS_APROBACION")],
                                 reason: "aprueba, y el cargo ya registra",
                                 valid_until: "2027-12-31" } });
    assert.equal(r.status, 409,
      `el cargo concede REGISTRO y se concede APROBACION: ${JSON.stringify(r.body)}`);
    H.clearFunctionConfig();
  });
});

// ─── Lo que bloquea de verdad ────────────────────────────────────────────────

describe("las reglas que deben bloquear, bloquean", () => {
  test("quien abre la operación no la cierra, aunque sea el dueño del módulo", async () => {
    const dueno = H.seed("sod_dueno", "CFO");
    const otro  = H.seed("sod_otro",  "CFO");
    const op = await call("POST", "/operations-spine", { token: dueno.token,
      body: { clientName: "Cierre propio", product: "Urea" } });

    // Se completa la cadena para llegar a CIERRE.
    const CADENA = [
      ["CLIENTE_KYC", ["KYC", "LISTA_RESTRICTIVA"]],
      ["COTIZACION", ["COTIZACION", "APROBACION_PRECIO"]],
      ["CONTRATO", ["CONTRATO", "PRESUPUESTO"]],
      ["COMPRA", ["ORDEN_COMPRA"]],
      ["LOGISTICA", ["BL", "DECLARACION_IMPORTACION", "LEVANTE", "TIQUETE_BASCULA"]],
      ["ENTREGA", ["ACTA_ENTREGA", "FACTURA"]],
      ["COSTOS", ["COSTEO", "LIQUIDACION_PORTUARIA", "CONCILIACION"]],
      ["CIERRE", ["MARGEN", "EXPEDIENTE"]],
    ];
    for (const [stage, kinds] of CADENA) {
      for (const k of kinds) {
        await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: dueno.token,
          body: { stageCode: stage, evidenceKind: k } });
      }
      if (stage !== "CIERRE") {
        await call("POST", `/operations-spine/${op.body.id}/advance`, { token: dueno.token });
      }
    }

    const propio = await call("POST", `/operations-spine/${op.body.id}/close`,
                              { token: dueno.token });
    assert.equal(propio.status, 409);
    assert.equal(propio.body.error, "SELF_CLOSE_FORBIDDEN");

    const ajeno = await call("POST", `/operations-spine/${op.body.id}/close`,
                             { token: otro.token });
    assert.equal(ajeno.status, 200, JSON.stringify(ajeno.body));
  });

  test("el super usuario SÍ puede cerrar su propia operación: es la excepción declarada", async () => {
    const op = await call("POST", "/operations-spine", { token: ADMIN.token,
      body: { clientName: "Cierre de super usuario", product: "DAP" } });
    const CADENA = [
      ["CLIENTE_KYC", ["KYC", "LISTA_RESTRICTIVA"]],
      ["COTIZACION", ["COTIZACION", "APROBACION_PRECIO"]],
      ["CONTRATO", ["CONTRATO", "PRESUPUESTO"]],
      ["COMPRA", ["ORDEN_COMPRA"]],
      ["LOGISTICA", ["BL", "DECLARACION_IMPORTACION", "LEVANTE", "TIQUETE_BASCULA"]],
      ["ENTREGA", ["ACTA_ENTREGA", "FACTURA"]],
      ["COSTOS", ["COSTEO", "LIQUIDACION_PORTUARIA", "CONCILIACION"]],
      ["CIERRE", ["MARGEN", "EXPEDIENTE"]],
    ];
    for (const [stage, kinds] of CADENA) {
      for (const k of kinds) {
        await call("POST", `/operations-spine/${op.body.id}/evidence`, { token: ADMIN.token,
          body: { stageCode: stage, evidenceKind: k } });
      }
      if (stage !== "CIERRE") {
        await call("POST", `/operations-spine/${op.body.id}/advance`, { token: ADMIN.token });
      }
    }
    const r = await call("POST", `/operations-spine/${op.body.id}/close`, { token: ADMIN.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  // ─── GOS-117 · DEFECTO 6 YA ESTABA CERRADO, Y EL ARNÉS LO ESCONDÍA ───────
  //
  // La omisión decía que la liberación «no mira quién cargó el certificado».
  // La comprobación EXISTE —`selfReleaseCheck`, en la ruta, con el usuario del
  // token— y lo medí:
  //
  //   mismo usuario → 409 CERTIFICA_Y_LIBERA, nombrando el esquema y el lote
  //   otro usuario  → pasa la segregación y se bloquea por requisitos, si falta
  //
  // Por qué la prueba fallaba: su arnés mandaba `code`, `schemeCode`,
  // `certBodyCode` e `issuedOn`, y el servicio lee `plantCode`, `scheme`,
  // `bodyCode` e `issuedAt`. Así que NUNCA se creó un certificado, y sin
  // certificado la segregación no tiene a quién comparar: el 409 que llegaba
  // era por requisitos faltantes y la prueba lo leía como que el control no
  // existe.
  //
  // Encima lo tapaba a propósito: `assert.ok([200,400,409].includes(...))`
  // acepta cualquier resultado. Un arnés que acepta todo no mide nada, y es la
  // QUINTA vez en esta sesión que el arnés resulta menos realista que el
  // sistema.
  test("quien carga el certificado no libera el embarque", async () => {
    const quienCertifica = H.seed("sod_certifica", "CORPORATE_ADMIN");
    const cert = await call("POST", "/meat-export/certificates", {
      token: quienCertifica.token,
      body: { lotCode: "LOTE-SOD-1", scheme: "HALAL", bodyCode: "HALAL",
              issuedAt: "2026-01-01", validUntil: "2027-01-01", species: "BOVINO" } });
    assert.equal(cert.status, 200, `el certificado TIENE que quedar: ${JSON.stringify(cert.body)}`);

    const lib = await call("POST", "/meat-export/release", { token: quienCertifica.token,
      body: { destination: "AE", species: "BOVINO", lotCode: "LOTE-SOD-1" } });
    assert.equal(lib.status, 409, JSON.stringify(lib.body));
    assert.equal(lib.body.error, "CERTIFICA_Y_LIBERA");
    assert.deepEqual(lib.body.schemes, ["HALAL"],
      "dice QUÉ esquema cargó, que es lo que la persona necesita para saber a quién pedirle la liberación");
  });

  test("otra persona SÍ pasa la segregación del certificado", async () => {
    // La mitad que impide que el control se vuelva un bloqueo general: si
    // nadie pudiera liberar, el embarque no sale y el control estorba en vez
    // de separar. El 409 que llega acá es por requisitos del destino, no por
    // segregación, y eso es exactamente la diferencia que importa.
    const quienCertifica = H.seed("sod_certifica2", "CORPORATE_ADMIN");
    await call("POST", "/meat-export/certificates", { token: quienCertifica.token,
      body: { lotCode: "LOTE-SOD-2", scheme: "HALAL", bodyCode: "HALAL",
              issuedAt: "2026-01-01", validUntil: "2027-01-01", species: "BOVINO" } });

    const otro = H.seed("sod_libera", "CORPORATE_ADMIN");
    const lib = await call("POST", "/meat-export/release", { token: otro.token,
      body: { destination: "AE", species: "BOVINO", lotCode: "LOTE-SOD-2" } });
    assert.notEqual(lib.body.error, "CERTIFICA_Y_LIBERA",
      `otra persona no puede ser rechazada por segregación: ${JSON.stringify(lib.body)}`);
  });
});
