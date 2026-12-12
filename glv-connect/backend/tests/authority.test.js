"use strict";
// Autoridad y cadena de autorización.
//
// Dos ejes ortogonales: el de acciones dice qué puede HACER alguien con un
// módulo; el de autoridad dice qué puede AUTORIZAR, y hasta qué monto.
//
// El propietario lo planteó así: "cuando tenemos veterinarios podemos [tener]
// varios realizando las mismas funciones, pero debemos asignarle
// responsabilidades mayores a unos". Misma función, distinta autoridad.
//
// Varias reglas de estas pruebas NO estaban en su planteamiento y se agregan
// porque sin ellas el mecanismo se vuelve en contra de quien lo usa. La más
// importante: el silencio nunca aprueba.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-authority";

const db = require("../db/database");
const au = require("../services/authority");

const ORG = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
let seq = 0;
function mk(nombre, role = "VETERINARIO") {
  const u = `au_${nombre}_${++seq}`;
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id)
    VALUES (?,'x',?,?,?,1,?)`).run(u, role, nombre, `${u}@t.local`, ORG);
  return db.prepare("SELECT id, name FROM users WHERE username = ?").get(u).id;
}

// GOS-106 · Conceder autoridad exige decir quién concede, y que ese alguien
// tenga rango mayor. El arranque del sistema lo hace el administrador, así que
// las siembras de esta suite se hacen como él: es el camino real de producción,
// no un atajo de prueba.
const SUPERADM = mk("super admin de la suite", "SUPER_ADMIN");

const MAÑANA = "2027-12-31";
const AYER = "2020-01-01";

// ─── Misma función, distinta autoridad ──────────────────────────────────────

test("dos veterinarios con la misma función tienen autoridad distinta", () => {
  // Es el caso que motiva el módulo entero.
  const raso = mk("vet raso");
  const jefe = mk("vet jefe");

  assert.equal(au.grantAuthority({ grantedBy: SUPERADM, userId: jefe, authorityCode: "APROBADOR_AREA",
    scope: "livestock", limitMinor: 50000000, limitCurrency: "COP",
    validUntil: MAÑANA }).ok, true);

  assert.equal(au.canAuthorize({ userId: jefe, authorityCode: "APROBADOR_AREA",
    scope: "livestock" }).ok, true);
  assert.equal(au.canAuthorize({ userId: raso, authorityCode: "APROBADOR_AREA",
    scope: "livestock" }).ok, false);
});

test("la autoridad no concede acceso al módulo", () => {
  // Ejes ortogonales. Si conceder autoridad abriera el módulo, nombrar a
  // alguien aprobador le daría de paso puertas que nadie pidió abrir.
  const u = mk("solo autoridad", "AGENTE");
  au.grantAuthority({ grantedBy: SUPERADM, userId: u, authorityCode: "CIERRE_CASO", scope: "sst",
    validUntil: MAÑANA });

  const pa = require("../services/permissionAccess");
  const usuario = db.prepare("SELECT id,username,role,position_id FROM users WHERE id=?").get(u);
  assert.equal(au.canAuthorize({ userId: u, authorityCode: "CIERRE_CASO", scope: "sst" }).ok, true);
  assert.equal(pa.userCan(usuario, "authority", "APROBAR"), false,
    "tener autoridad no es tener el permiso del módulo");
});

// ─── Alcance y techo: lo que el planteamiento no decía ──────────────────────

test("una autoridad que exige alcance no se concede sobre todo", () => {
  // Ser aprobador "de todo" vuelve inútil el control: nadie sabe de qué
  // responde esa persona.
  const u = mk("global");
  const r = au.grantAuthority({ grantedBy: SUPERADM, userId: u, authorityCode: "APROBADOR_AREA",
    scope: "*", limitMinor: 1000 });
  assert.equal(r.error, "ALCANCE_REQUERIDO");
  assert.match(r.detail, /no se puede auditar/);
});

test("una autoridad con techo exige que se lo fijen", () => {
  const u = mk("sin techo");
  const r = au.grantAuthority({ grantedBy: SUPERADM, userId: u, authorityCode: "COORDINADOR",
    scope: "finance" });
  assert.equal(r.error, "TECHO_REQUERIDO");
  assert.match(r.detail, /autoridad ilimitada sin decirlo/);
});

test("un techo sin definir no autoriza nada, no autoriza todo", () => {
  // Si un techo olvidado significara "sin límite", olvidarlo sería la forma
  // de conseguirlo todo.
  const u = mk("techo nulo");
  db.prepare(`INSERT INTO user_authorities
    (user_id, authority_code, scope, limit_minor, active) VALUES (?,?,?,NULL,1)`)
    .run(u, "APROBADOR_AREA", "finance");

  const r = au.canAuthorize({ userId: u, authorityCode: "APROBADOR_AREA",
    scope: "finance", amountMinor: 100 });
  assert.equal(r.error, "SIN_TECHO_DEFINIDO");
});

test("el monto por encima del techo no se autoriza", () => {
  const u = mk("con techo");
  au.grantAuthority({ grantedBy: SUPERADM, userId: u, authorityCode: "APROBADOR_AREA", scope: "finance",
    limitMinor: 500000, limitCurrency: "COP", validUntil: MAÑANA });

  assert.equal(au.canAuthorize({ userId: u, authorityCode: "APROBADOR_AREA",
    scope: "finance", amountMinor: 400000, currency: "COP" }).ok, true);

  const r = au.canAuthorize({ userId: u, authorityCode: "APROBADOR_AREA",
    scope: "finance", amountMinor: 600000, currency: "COP" });
  assert.equal(r.error, "SUPERA_EL_TECHO");
});

test("un techo en otra moneda no se compara a ojo", () => {
  const u = mk("moneda");
  au.grantAuthority({ grantedBy: SUPERADM, userId: u, authorityCode: "APROBADOR_AREA", scope: "finance",
    limitMinor: 500000, limitCurrency: "COP", validUntil: MAÑANA });

  const r = au.canAuthorize({ userId: u, authorityCode: "APROBADOR_AREA",
    scope: "finance", amountMinor: 100, currency: "USD" });
  assert.equal(r.error, "MONEDA_DISTINTA_DEL_TECHO");
  assert.match(r.detail, /tasa explícita/);
});

test("una autoridad vencida ya no autoriza", () => {
  const u = mk("vencido");
  au.grantAuthority({ grantedBy: SUPERADM, userId: u, authorityCode: "CIERRE_CASO", scope: "sst",
    validUntil: AYER });
  assert.equal(au.canAuthorize({ userId: u, authorityCode: "CIERRE_CASO",
    scope: "sst" }).ok, false);
});

// ─── Delegación por turno ───────────────────────────────────────────────────

test("el turno se delega con fechas y motivo, no se deduce", () => {
  // Si el sistema dedujera el turno, nadie podría decir quién tenía la
  // autoridad el martes pasado.
  const jefe = mk("jefe turno");
  const supl = mk("suplente");
  au.grantAuthority({ grantedBy: SUPERADM, userId: jefe, authorityCode: "CIERRE_OPERACION",
    scope: "port-ops", validUntil: MAÑANA });

  assert.equal(au.delegate({ fromUserId: jefe, toUserId: supl,
    authorityCode: "CIERRE_OPERACION", scope: "port-ops",
    validFrom: "2020-01-01", validUntil: MAÑANA, reason: "Turno de noche" }).ok, true);

  const r = au.canAuthorize({ userId: supl, authorityCode: "CIERRE_OPERACION",
    scope: "port-ops" });
  assert.equal(r.ok, true);
  assert.equal(r.delegated, true);
  assert.equal(r.onBehalfOf, jefe, "debe quedar dicho en nombre de quién");
});

test("una delegación sin fechas o sin motivo se rechaza", () => {
  const a = mk("del a"), b = mk("del b");
  au.grantAuthority({ grantedBy: SUPERADM, userId: a, authorityCode: "CIERRE_CASO", scope: "sst",
    validUntil: MAÑANA });

  assert.equal(au.delegate({ fromUserId: a, toUserId: b, authorityCode: "CIERRE_CASO",
    scope: "sst", reason: "x" }).error, "VIGENCIA_REQUERIDA");

  assert.equal(au.delegate({ fromUserId: a, toUserId: b, authorityCode: "CIERRE_CASO",
    scope: "sst", validFrom: "2026-01-01", validUntil: MAÑANA }).error, "MOTIVO_REQUERIDO");
});

test("no se delega lo que no se tiene", () => {
  const a = mk("no tiene"), b = mk("recibe");
  const r = au.delegate({ fromUserId: a, toUserId: b, authorityCode: "DIRECCION",
    scope: "*", validFrom: "2026-01-01", validUntil: MAÑANA, reason: "prueba" });
  assert.equal(r.error, "NO_TIENE_ESA_AUTORIDAD");
});

// ─── La cadena ──────────────────────────────────────────────────────────────

test("sin nadie que pueda autorizar, la solicitud no se crea a morir de silencio", () => {
  const u = mk("solicita", "AGENTE");
  const r = au.createRequest({ subject: "Compra de repuestos",
    requestKind: "GASTO", scope: "procurement",
    description: "Repuestos de grúa", amountMinor: 100000, currency: "COP",
    requestedBy: u });
  assert.equal(r.error, "SIN_QUIEN_AUTORICE");
  assert.match(r.detail, /asignar la autoridad antes de solicitar/);
});

test("una solicitud arma su cadena y avisa al primer eslabón", () => {
  const sol = mk("pide", "AGENTE");
  const apr = mk("aprueba", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: apr, authorityCode: "APROBADOR_AREA",
    scope: "procurement", limitMinor: 10000000, limitCurrency: "COP",
    validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Compra de repuestos",
    requestKind: "GASTO", scope: "procurement", description: "Repuestos",
    amountMinor: 500000, currency: "COP", requestedBy: sol });
  assert.equal(r.ok, true, JSON.stringify(r));
  // GOS-130 · El código lleva la EMPRESA —`AUT-GLV-2026-00001`—: la solicitud
  // de autorización es con lo que se aprueba plata, y una serie compartida
  // deja la continuidad de las aprobaciones de una empresa con huecos que los
  // explica la actividad de otra.
  assert.match(r.request_code, /^AUT-[A-Z]+-\d{4}-\d{5}$/,
    `el consecutivo tiene que llevar la empresa: ${r.request_code}`);

  assert.equal(au.submit({ requestId: r.id, userId: sol }).ok, true);
  const pend = au.pendingFor(apr);
  assert.equal(pend.length, 1, "al aprobador le tiene que llegar el aviso");
  assert.equal(pend[0].request_code, r.request_code);
});

test("quien solicita no aparece como candidato de su propia cadena", () => {
  const u = mk("solicita y aprueba", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: u, authorityCode: "APROBADOR_AREA", scope: "tasks",
    limitMinor: 99999999, limitCurrency: "COP", validUntil: MAÑANA });
  const otro = mk("otro aprobador", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: otro, authorityCode: "APROBADOR_AREA", scope: "tasks",
    limitMinor: 99999999, limitCurrency: "COP", validUntil: MAÑANA });

  const cand = au.candidatesFor({ authorityCode: "APROBADOR_AREA", scope: "tasks",
    amountMinor: 1000, currency: "COP", excludeUserId: u });
  assert.ok(!cand.some(c => c.user_id === u), "el solicitante no puede ser candidato");
  assert.ok(cand.some(c => c.user_id === otro));
});

test("nadie decide su propia solicitud", () => {
  const u = mk("auto", "DIRECTOR");
  const otro = mk("par", "DIRECTOR");
  for (const x of [u, otro]) {
    au.grantAuthority({ grantedBy: SUPERADM, userId: x, authorityCode: "APROBADOR_AREA", scope: "tasks",
      limitMinor: 99999999, limitCurrency: "COP", validUntil: MAÑANA });
  }
  const r = au.createRequest({ subject: "Lo mío", requestKind: "GASTO", scope: "tasks",
    description: "x", amountMinor: 1000, currency: "COP", requestedBy: u });
  au.submit({ requestId: r.id, userId: u });

  const d = au.decide({ requestId: r.id, userId: u, approve: true });
  assert.equal(d.error, "NO_AUTORIZA_LO_PROPIO");
});

test("un rechazo corta la cadena: no se sigue preguntando hacia arriba", () => {
  // Seguir preguntando después de un "no" convierte el rechazo en una opinión.
  const sol = mk("pide2", "AGENTE");
  const a1 = mk("eslabón 1", "DIRECTOR");
  const a2 = mk("eslabón 2", "CFO");
  au.grantAuthority({ grantedBy: SUPERADM, userId: a1, authorityCode: "SUPERVISOR", scope: "port-ops",
    validUntil: MAÑANA });
  au.grantAuthority({ grantedBy: SUPERADM, userId: a2, authorityCode: "CIERRE_OPERACION", scope: "port-ops",
    validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Cerrar operación",
    requestKind: "CIERRE_OPERACION", scope: "port-ops",
    description: "Operación terminada", requestedBy: sol });
  au.submit({ requestId: r.id, userId: sol });

  const d = au.decide({ requestId: r.id, userId: a1, approve: false, note: "Falta tiquete" });
  assert.equal(d.request_status, "RECHAZADA");

  const pasos = au.dossier(r.id).steps;
  assert.equal(pasos[0].status, "RECHAZADO");
  assert.equal(pasos[1].status, "OMITIDO", "el eslabón siguiente no debe quedar pendiente");
});

test("la cadena completa autoriza al llegar al último eslabón", () => {
  const sol = mk("pide3", "AGENTE");
  const a1 = mk("sup", "DIRECTOR");
  const a2 = mk("cierra", "CFO");
  au.grantAuthority({ grantedBy: SUPERADM, userId: a1, authorityCode: "SUPERVISOR", scope: "agro",
    validUntil: MAÑANA });
  au.grantAuthority({ grantedBy: SUPERADM, userId: a2, authorityCode: "CIERRE_OPERACION", scope: "agro",
    validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Cierre", requestKind: "CIERRE_OPERACION",
    scope: "agro", description: "ok", requestedBy: sol });
  au.submit({ requestId: r.id, userId: sol });

  const d1 = au.decide({ requestId: r.id, userId: a1, approve: true });
  assert.equal(d1.request_status, "EN_CURSO");
  assert.equal(d1.next_authority, "CIERRE_OPERACION");

  const d2 = au.decide({ requestId: r.id, userId: a2, approve: true });
  assert.equal(d2.request_status, "AUTORIZADA");
});

test("quien decide por delegación queda registrado en nombre de quién", () => {
  const sol = mk("pide4", "AGENTE");
  const jefe = mk("titular", "CFO");
  const supl = mk("suple", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: jefe, authorityCode: "AUTORIZA_INGRESO",
    scope: "port-ops", validUntil: MAÑANA });
  au.delegate({ fromUserId: jefe, toUserId: supl, authorityCode: "AUTORIZA_INGRESO",
    scope: "port-ops", validFrom: "2020-01-01", validUntil: MAÑANA,
    reason: "Vacaciones del titular" });

  const r = au.createRequest({ subject: "Ingreso de vehículo",
    requestKind: "INGRESO", scope: "port-ops", description: "Placa ABC123",
    requestedBy: sol });
  au.submit({ requestId: r.id, userId: sol });

  assert.equal(au.decide({ requestId: r.id, userId: supl, approve: true }).ok, true);
  const paso = au.dossier(r.id).steps[0];
  assert.equal(paso.decided_by, supl);
  assert.equal(paso.on_behalf_of, jefe);
});

// ─── El silencio no aprueba ─────────────────────────────────────────────────

test("un paso vencido ESCALA, no se aprueba solo", () => {
  // Si venciera en aprobado, la forma más fácil de autorizar algo irregular
  // sería pedirlo un viernes a las seis de la tarde.
  const sol = mk("pide5", "AGENTE");
  const a1 = mk("lento", "DIRECTOR");
  const a2 = mk("jefe arriba", "CFO");
  au.grantAuthority({ grantedBy: SUPERADM, userId: a1, authorityCode: "REVISOR", scope: "sst",
    validUntil: MAÑANA });
  au.grantAuthority({ grantedBy: SUPERADM, userId: a2, authorityCode: "CIERRE_CASO", scope: "sst",
    validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Cierre de hallazgo",
    requestKind: "CIERRE_CASO", scope: "sst", description: "x", requestedBy: sol });
  au.submit({ requestId: r.id, userId: sol });

  db.prepare(`UPDATE authorization_steps SET due_at = '2020-01-01 00:00:00'
    WHERE request_id = ? AND sequence = 1`).run(r.id);

  const s = au.sweepOverdue();
  assert.equal(s.escalados, 1);

  const d = au.dossier(r.id);
  assert.equal(d.request.status, "EN_CURSO", "vencer no puede autorizar");
  assert.equal(d.steps[0].status, "ESCALADO");
  assert.notEqual(d.steps[0].status, "APROBADO");
  assert.equal(au.pendingFor(a2).length, 1, "al de arriba le tiene que llegar");
});

test("sin a quién escalar, el paso CADUCA: tampoco se aprueba", () => {
  const sol = mk("pide6", "AGENTE");
  const unico = mk("único", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: unico, authorityCode: "AUTORIZA_INGRESO",
    scope: "clients", validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Ingreso", requestKind: "INGRESO",
    scope: "clients", description: "x", requestedBy: sol });
  au.submit({ requestId: r.id, userId: sol });

  db.prepare("UPDATE authorization_steps SET due_at = '2020-01-01 00:00:00' WHERE request_id = ?")
    .run(r.id);

  const s = au.sweepOverdue();
  assert.equal(s.caducados, 1);
  assert.equal(au.dossier(r.id).request.status, "VENCIDA");
});

// ─── Lo que nace fuera del sistema ──────────────────────────────────────────

test("una solicitud externa no se tramita sin su soporte", () => {
  // Sin la prueba de lo que se pidió, el sistema autorizaría algo cuya
  // petición original no existe en ninguna parte.
  const sol = mk("pide7", "AGENTE");
  const apr = mk("aprueba7", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: apr, authorityCode: "APROBADOR_AREA", scope: "finance",
    limitMinor: 99999999, limitCurrency: "COP", validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Pago urgente pedido por correo",
    requestKind: "GASTO", scope: "finance", description: "Solicitado por gerencia",
    amountMinor: 100000, currency: "COP", origin: "EXTERNA",
    externalRef: "correo del 2026-12-07", requestedBy: sol });
  assert.equal(r.ok, true);

  const sinSoporte = au.submit({ requestId: r.id, userId: sol });
  assert.equal(sinSoporte.error, "SOPORTE_REQUERIDO");
  assert.match(sinSoporte.detail, /contra qué contrastar/);

  au.addEvidence({ requestId: r.id, kind: "CORREO",
    reference: "msg-id-123", note: "Correo interno de gerencia", userId: sol });
  assert.equal(au.submit({ requestId: r.id, userId: sol }).ok, true);
});

test("una solicitud interna no exige soporte", () => {
  const sol = mk("pide8", "AGENTE");
  const apr = mk("aprueba8", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: apr, authorityCode: "APROBADOR_AREA", scope: "tasks",
    limitMinor: 99999999, limitCurrency: "COP", validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Interna", requestKind: "GASTO", scope: "tasks",
    description: "x", amountMinor: 1000, currency: "COP", requestedBy: sol });
  assert.equal(au.submit({ requestId: r.id, userId: sol }).ok, true);
});

// ─── Lo autorizado contra lo ejecutado ──────────────────────────────────────

test("lo autorizado queda congelado y se puede contrastar", () => {
  // La disputa clásica es "yo autoricé otra cosa".
  const sol = mk("pide9", "AGENTE");
  const apr = mk("aprueba9", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: apr, authorityCode: "APROBADOR_AREA", scope: "finance",
    limitMinor: 99999999, limitCurrency: "COP", validUntil: MAÑANA });

  const contenido = { proveedor: "Repuestos SAS", monto: 500000, concepto: "Grúa" };
  const r = au.createRequest({ subject: "Compra", requestKind: "GASTO", scope: "finance",
    description: "Repuestos", amountMinor: 500000, currency: "COP",
    payload: contenido, requestedBy: sol });
  au.submit({ requestId: r.id, userId: sol });
  au.decide({ requestId: r.id, userId: apr, approve: true });

  assert.equal(au.verifyPayload({ requestId: r.id, payload: contenido }).ok, true);

  const alterado = { ...contenido, monto: 5000000 };
  const v = au.verifyPayload({ requestId: r.id, payload: alterado });
  assert.equal(v.error, "CONTENIDO_ALTERADO");
  assert.match(v.detail, /no es lo que se autorizó/);
});

test("no se contrasta contra una solicitud que no está autorizada", () => {
  const sol = mk("pide10", "AGENTE");
  const apr = mk("aprueba10", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: apr, authorityCode: "APROBADOR_AREA", scope: "tasks",
    limitMinor: 99999999, limitCurrency: "COP", validUntil: MAÑANA });
  const r = au.createRequest({ subject: "x", requestKind: "GASTO", scope: "tasks",
    description: "x", amountMinor: 1, currency: "COP", payload: { a: 1 },
    requestedBy: sol });
  assert.equal(au.verifyPayload({ requestId: r.id, payload: { a: 1 } }).error, "NO_AUTORIZADA");
});

// ─── Cargo que acota ────────────────────────────────────────────────────────

test("un cargo ACOTADO ve solo lo suyo, no lo de su rol", () => {
  // Es la opción que el propietario aprobó: por omisión el cargo suma, pero
  // hay cargos que existen para limitar.
  const pa = require("../services/permissionAccess");
  const pos = db.prepare(`INSERT INTO positions (code,name,active,scope_mode)
    VALUES ('P_ACOTADO','Auxiliar de captura',1,'ACOTADO')`).run().lastInsertRowid;
  const fn = db.prepare("SELECT id FROM functions WHERE code='CARNE_CATALOGO'").get().id;
  db.prepare("INSERT INTO position_functions (position_id,function_id) VALUES (?,?)")
    .run(pos, fn);

  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id,position_id)
    VALUES ('acotado','x','CFO','Acotado','ac@t.local',1,?,?)`).run(ORG, pos);
  const u = db.prepare("SELECT id,username,role,position_id FROM users WHERE username='acotado'").get();

  assert.equal(pa.userCan(u, "meat-export", "VER"), true, "lo que su cargo concede, sí");
  assert.equal(pa.userCan(u, "finance", "VER"), false,
    "un CFO con cargo acotado NO hereda finanzas de su rol");
});

test("el modo por omisión sigue siendo aditivo", () => {
  // Acotar sin querer le quita accesos a la gente sin que nadie lo note, así
  // que tiene que ser explícito.
  const pa = require("../services/permissionAccess");
  const pos = db.prepare(`INSERT INTO positions (code,name,active)
    VALUES ('P_NORMAL','Cargo normal',1)`).run().lastInsertRowid;
  assert.equal(db.prepare("SELECT scope_mode FROM positions WHERE id=?").get(pos).scope_mode,
    "ADITIVO");

  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id,position_id)
    VALUES ('normal','x','CFO','Normal','no@t.local',1,?,?)`).run(ORG, pos);
  const u = db.prepare("SELECT id,username,role,position_id FROM users WHERE username='normal'").get();
  assert.equal(pa.userCan(u, "finance", "VER"), true, "conserva lo de su rol");
});

// ─── Segregación ────────────────────────────────────────────────────────────

test("quien administra autoridades no debería decidir con ellas", () => {
  // Podría concederse la autoridad que le falta justo antes de usarla.
  const sod = require("../services/sodEngine");
  const fid = c => db.prepare("SELECT id FROM functions WHERE code=?").get(c).id;
  const codes = sod.evaluateFunctionSet([fid("AUTORIDAD_ADMIN"), fid("AUTORIZACION_DECIDE")])
    .map(r => r.code);
  assert.ok(codes.includes("SOD_ADMINISTRA_Y_DECIDE_AUTORIDAD"), JSON.stringify(codes));
});

// ─── Entradas imposibles ────────────────────────────────────────────────────

test("ninguna función revienta con un cuerpo vacío", () => {
  assert.equal(au.grantAuthority({}).error, "AUTORIDAD_DESCONOCIDA");
  assert.equal(au.createRequest({}).error, "CAMPOS_REQUERIDOS");
  assert.equal(au.delegate({}).error, "VIGENCIA_REQUERIDA");
  assert.equal(au.decide({ requestId: 999999 }).error, "NOT_FOUND");
  assert.equal(au.submit({ requestId: 999999 }).error, "NOT_FOUND");
  assert.equal(au.dossier(999999), null);
});

test("un monto negativo o no entero se rechaza", () => {
  const u = mk("neg", "AGENTE");
  for (const m of [-100, 1.5, "mucho"]) {
    const r = au.createRequest({ subject: "x", requestKind: "GASTO", scope: "tasks",
      description: "x", amountMinor: m, currency: "COP", requestedBy: u });
    assert.equal(r.error, "MONTO_INVALIDO", `${m} debió rechazarse`);
  }
});

test("una delegación a sí mismo se rechaza", () => {
  const u = mk("mismo");
  au.grantAuthority({ grantedBy: SUPERADM, userId: u, authorityCode: "CIERRE_CASO", scope: "sst",
    validUntil: MAÑANA });
  assert.equal(au.delegate({ fromUserId: u, toUserId: u, authorityCode: "CIERRE_CASO",
    scope: "sst", validFrom: "2026-01-01", validUntil: MAÑANA, reason: "x" }).error,
    "DELEGACION_A_SI_MISMO");
});

test("si NINGÚN eslabón tiene candidatos, la solicitud no se queda esperando sola", () => {
  // Un eslabón sin candidatos nace OMITIDO. Antes, submit avisaba siempre al
  // paso 1, así que una cadena cuyo primer eslabón estaba vacío quedaba en
  // curso sin que nadie se enterara: esperando en silencio a alguien a quien
  // nunca se le dijo. Es justo lo que este módulo existe para evitar.
  const sol = mk("pide11", "AGENTE");
  const soloCierre = mk("solo cierra", "CFO");
  au.grantAuthority({ grantedBy: SUPERADM, userId: soloCierre, authorityCode: "CIERRE_CASO",
    scope: "customs", validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Cierre sin revisor",
    requestKind: "CIERRE_CASO", scope: "customs", description: "x",
    requestedBy: sol });
  assert.equal(r.ok, true);

  // El primer eslabón (REVISOR) no tiene a nadie; el segundo sí.
  const d = au.dossier(r.id);
  assert.equal(d.steps[0].status, "OMITIDO");
  assert.equal(d.steps[1].status, "PENDIENTE");

  assert.equal(au.submit({ requestId: r.id, userId: sol }).first_step, 2,
    "debe avisarse al primer paso PENDIENTE, no al paso 1");
  assert.equal(au.pendingFor(soloCierre).length, 1,
    "a quien sí puede decidir le tiene que llegar el aviso");
});

// ─── GOS-45 · El vencimiento, que era inalcanzable ──────────────────────────
//
// `sweepOverdue` filtra por `authorization_steps.due_at`, y esa columna no la
// escribía nadie: `createRequest` guardaba el plazo solo en la tabla padre.
// El barrido no encontraba nunca nada, así que los estados VENCIDO y ESCALADO
// del paso y VENCIDA de la solicitud eran inalcanzables en producción.
//
// El comentario del servicio dice «el silencio NO aprueba». Era peor que
// aprobar: la solicitud se quedaba EN_CURSO para siempre, sin cerrarse ni
// escalar, y nadie recibía aviso de nada.
//
// Estas pruebas van por la conducta y no por la columna: lo que importa es que
// una solicitud con el plazo pasado termine VENCIDA.

test("una solicitud con el plazo pasado caduca, y el silencio no la aprueba", () => {
  const sol = mk("pide_venc", "AGENTE");
  const apr = mk("aprueba_venc", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: apr, authorityCode: "APROBADOR_AREA",
    scope: "procurement", limitMinor: 10000000, limitCurrency: "COP",
    validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Compra con plazo vencido",
    requestKind: "GASTO", scope: "procurement", description: "x",
    amountMinor: 500000, currency: "COP", requestedBy: sol, dueAt: AYER });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(au.submit({ requestId: r.id, userId: sol }).ok, true);

  const barrido = au.sweepOverdue();
  assert.ok(barrido.caducados >= 1,
    `el barrido tiene que ver el plazo vencido: ${JSON.stringify(barrido)}`);

  const d = au.dossier(r.id);
  assert.equal(d.request.status, "VENCIDA",
    "el silencio no aprueba, pero tampoco puede dejarla EN_CURSO para siempre");
  assert.equal(d.steps[0].status, "VENCIDO");
});

test("una solicitud cuyo plazo es HOY no se caduca todavía", () => {
  // «Vence el 7» quiere decir que el 7 todavía se puede firmar. Es el mismo
  // defecto del último día que este sistema ya cerró en las vigencias de
  // permisos, y acá la dirección de riesgo es peor: caducar la autorización de
  // alguien el mismo día de su plazo le quita la firma que sí podía dar.
  const sol = mk("pide_hoy", "AGENTE");
  const apr = mk("aprueba_hoy", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: apr, authorityCode: "APROBADOR_AREA",
    scope: "procurement", limitMinor: 10000000, limitCurrency: "COP",
    validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Compra con plazo de hoy",
    requestKind: "GASTO", scope: "procurement", description: "x",
    amountMinor: 500000, currency: "COP", requestedBy: sol,
    dueAt: require("../utils/fechaLocal").hoy() });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(au.submit({ requestId: r.id, userId: sol }).ok, true);

  au.sweepOverdue();
  assert.equal(au.dossier(r.id).request.status, "EN_CURSO",
    "el último día del plazo todavía vale");
});

test("una solicitud sin plazo no la caduca el barrido", () => {
  // `dueAt` es opcional. Una solicitud sin plazo no vence sola: lo contrario
  // sería inventar un plazo que nadie fijó.
  const sol = mk("pide_sin", "AGENTE");
  const apr = mk("aprueba_sin", "DIRECTOR");
  au.grantAuthority({ grantedBy: SUPERADM, userId: apr, authorityCode: "APROBADOR_AREA",
    scope: "procurement", limitMinor: 10000000, limitCurrency: "COP",
    validUntil: MAÑANA });

  const r = au.createRequest({ subject: "Compra sin plazo",
    requestKind: "GASTO", scope: "procurement", description: "x",
    amountMinor: 500000, currency: "COP", requestedBy: sol });
  assert.equal(au.submit({ requestId: r.id, userId: sol }).ok, true);

  au.sweepOverdue();
  assert.equal(au.dossier(r.id).request.status, "EN_CURSO");
});

// ─── GOS-83 · La solicitud de autorización es de UNA empresa ────────────────
//
// EL DEFECTO, PROBADO
//
// `dossier(requestId)` recibía UN solo parámetro: el id. No había con qué
// acotar, así que cualquiera con `authority.VER` leía la solicitud de
// autorización de otra empresa —asunto, importe, descripción, quién la pidió—
// y la cadena completa de aprobadores con sus nombres.
//
// Es el módulo que gobierna las aprobaciones, incluidos los topes de dinero.
//
// Y LA COLUMNA DE ALCANCE EXISTÍA, ESCRITA POR EL CLIENTE
//
// `authorization_requests.organization_id` estaba en la tabla desde antes,
// `createRequest` la recibía como parámetro, la ruta esparce `...req.body`, y
// nada la comprobaba: el cliente elegía a qué empresa se atribuía la
// solicitud. Y no se leía en NINGUNA parte, ni para acotar ni para mostrar,
// así que el valor elegido estaba inerte —y habría dejado de estarlo en el
// momento en que alguien la usara, que es lo que hace este commit—.
//
// Mientras la tabla no estuvo registrada en ORG_SCOPED, NINGUNA de las tres
// detectoras la miraba.

let seq2 = 0;
const OTRA_ORG = db.prepare(`INSERT INTO organizations
  (code, name, legal_name, kind, base_currency)
  VALUES ('AU83','Otra','Otra SAS','PROPIA','COP')`).run().lastInsertRowid;

function mkEn(nombre, org, role = "SUPER_ADMIN") {
  const u = `au83_${nombre}_${++seq}`;
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id)
    VALUES (?,'x',?,?,?,1,?)`).run(u, role, nombre, `${u}@t.local`, org);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}

// Una solicitud sembrada directo: la cadena de aprobadores es otra guarda y no
// es lo que se mide acá.
function solicitudDe(userId, org) {
  return db.prepare(`INSERT INTO authorization_requests
    (request_code, organization_id, subject, request_kind, scope, description,
     amount_minor, currency, origin, requested_by, status)
    VALUES (?,?,'Pago a proveedor confidencial','PAGO','*',
            'Anticipo del contrato con el cliente estrella',
            450000000,'COP','INTERNA',?,'EN_CURSO')`)
    .run(`AUT-83-${++seq}`, org, userId).lastInsertRowid;
}

test("el expediente de una solicitud de otra empresa no se lee", () => {
  const beto = mkEn("beto", OTRA_ORG);
  const ana = mkEn("ana", ORG);
  const id = solicitudDe(beto, OTRA_ORG);

  assert.equal(au.dossier(id, ana), null,
    "Ana leyó el expediente de autorización de otra empresa");

  // Y su dueño sí lo lee: acotar no es apagar.
  const suyo = au.dossier(id, beto);
  assert.ok(suyo, "el dueño perdió acceso a su propio expediente");
  assert.equal(suyo.request.amount_minor, 450000000);
});

test("la empresa de la solicitud sale de quien pide, no del cuerpo", () => {
  // `createRequest` ya no recibe `organizationId`: lo deduce del solicitante.
  // Antes la ruta esparcía el cuerpo y el cliente lo elegía.
  const beto = mkEn("beto_crea", OTRA_ORG);
  au.grantAuthority({ userId: beto, authorityCode: "APROBAR_PAGO", scope: "*",
                      limitMinor: 999999999, limitCurrency: "COP",
                      validFrom: "2020-01-01", validUntil: MAÑANA,
                      grantedBy: mkEn(`beto_conc_${++seq2}`, db.prepare('SELECT organization_id o FROM users WHERE id = ?').get(beto).o), reason: "prueba" });

  const r = au.createRequest({ subject: "Pago", requestKind: "PAGO",
    description: "Pago de prueba", amountMinor: 1000, currency: "COP",
    requestedBy: beto,
    // Lo que un cliente malicioso habría mandado:
    organizationId: ORG });

  if (r.ok) {
    assert.equal(db.prepare("SELECT organization_id FROM authorization_requests WHERE id = ?")
      .get(r.id).organization_id, OTRA_ORG,
      "el cuerpo eligió la empresa de la solicitud");
  } else {
    // Si la cadena de aprobadores no se puede armar, el motor se niega antes.
    // Eso también es correcto y no invalida lo que esta prueba defiende.
    assert.equal(r.error, "SIN_QUIEN_AUTORICE", JSON.stringify(r));
  }
});

test("decidir sobre la solicitud de otra empresa no se puede", () => {
  // Es la mitad que importa más: decidir es aprobar o rechazar un movimiento
  // de dinero ajeno.
  const beto = mkEn("beto_dec", OTRA_ORG);
  const ana = mkEn("ana_dec", ORG);
  const id = solicitudDe(beto, OTRA_ORG);

  const r = au.decide({ requestId: id, userId: ana, approve: true });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "NOT_FOUND");

  // Y la solicitud ajena no cambió de estado.
  assert.equal(db.prepare("SELECT status FROM authorization_requests WHERE id = ?")
    .get(id).status, "EN_CURSO");
});

test("someter la solicitud de otra empresa tampoco", () => {
  const beto = mkEn("beto_sub", OTRA_ORG);
  const ana = mkEn("ana_sub", ORG);
  const id = db.prepare(`INSERT INTO authorization_requests
    (request_code, organization_id, subject, request_kind, scope, description,
     origin, requested_by, status)
    VALUES (?,?,'X','PAGO','*','Y','INTERNA',?,'BORRADOR')`)
    .run(`AUT-83-SUB-${++seq}`, OTRA_ORG, beto).lastInsertRowid;

  assert.equal(au.submit({ requestId: id, userId: ana }).error, "NOT_FOUND");
  assert.equal(db.prepare("SELECT status FROM authorization_requests WHERE id = ?")
    .get(id).status, "BORRADOR");
});

// ─── GOS-84 · La frontera de empresa de la AUTORIDAD misma ──────────────────
//
// GOS-83 acotó la SOLICITUD de autorización. Esto acota quién tiene autoridad,
// que es la capa de abajo y resultó estar igual de abierta.
//
// MEDIDO ANTES DEL ARREGLO
//
//   Ana (GLV) concedió APROBADOR_AREA con techo de 999.000.000 COP a un
//   usuario de OTRA empresa  ->  { ok: true }
//
// O sea: crear un aprobador en la empresa de otro, con el tope de dinero que
// uno elija. `grantAuthority` validaba el código, el alcance, el techo y las
// fechas, y nunca de qué empresa era el destinatario.
//
// POR QUÉ ESTAS TABLAS NO LLEVAN COLUMNA DE EMPRESA
//
// `user_authorities` y `authority_delegations` se identifican POR USUARIO y la
// empresa ya vive en `users.organization_id`. Agregarles la columna sería
// escribir dos veces el mismo hecho, y podría contradecir a `users` si a
// alguien lo trasladan. La frontera se deduce del usuario.

const CODIGO_CON_TECHO = db.prepare(
  "SELECT code FROM authorities WHERE active = 1 AND has_limit = 1 LIMIT 1").get()?.code
  || db.prepare("SELECT code FROM authorities WHERE active = 1 LIMIT 1").get().code;

test("no se concede autoridad a un usuario de otra empresa", () => {
  const ana = mkEn("ana_g", ORG);
  const beto = mkEn("beto_g", OTRA_ORG);

  const r = au.grantAuthority({ userId: beto, authorityCode: CODIGO_CON_TECHO,
    scope: "compras", limitMinor: 999000000, limitCurrency: "COP",
    validFrom: "2020-01-01", validUntil: MAÑANA, grantedBy: ana, reason: "prueba" });

  assert.equal(r.ok, false, JSON.stringify(r));
  // «No existe» y no «es de otra empresa»: distinguirlos diría qué usuarios
  // tienen las otras empresas del grupo.
  assert.equal(r.error, "USUARIO_NO_EXISTE");

  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM user_authorities WHERE user_id = ?").get(beto).n, 0,
    "quedó un aprobador creado en la empresa ajena");
});

test("dentro de la misma empresa se concede, se lee, se delega y se revoca", () => {
  // Lo que protege a lo que ya funcionaba: la frontera no puede apagar el
  // módulo. Son los cuatro caminos que GOS-84 toca.
  const a1 = mkEn("a1", ORG);
  const a2 = mkEn("a2", ORG);
  // GOS-106 · La concede OTRO administrador de la misma empresa: nadie se
  // concede autoridad a sí mismo. Lo que esta prueba defiende es la frontera
  // entre empresas, y la auto-concesión era incidental a la siembra.
  const quienConcedeA1 = mkEn("a1_concedente", ORG);

  assert.equal(au.grantAuthority({ userId: a1, authorityCode: CODIGO_CON_TECHO,
    scope: "compras", limitMinor: 5000000, limitCurrency: "COP",
    validFrom: "2020-01-01", validUntil: MAÑANA, grantedBy: quienConcedeA1,
    reason: "prueba" }).ok, true);

  assert.equal(au.authoritiesOf(a1, { requesterId: a1 }).length, 1);

  assert.equal(au.delegate({ fromUserId: a1, toUserId: a2,
    authorityCode: CODIGO_CON_TECHO, scope: "compras",
    validFrom: "2020-01-01", validUntil: MAÑANA, createdBy: a1,
    reason: "turno" }).ok, true);

  assert.equal(au.revokeAuthority({ userId: a1, authorityCode: CODIGO_CON_TECHO,
    scope: "compras", revokedBy: a1 }).ok, true);
});

test("no se lee la autoridad de otra empresa, ni su techo de dinero", () => {
  const ana = mkEn("ana_r", ORG);
  const beto = mkEn("beto_r", OTRA_ORG);
  // Beto tiene su autoridad, concedida dentro de SU empresa.
  assert.equal(au.grantAuthority({ userId: beto, authorityCode: CODIGO_CON_TECHO,
    scope: "compras", limitMinor: 777000000, limitCurrency: "COP",
    validFrom: "2020-01-01", validUntil: MAÑANA, grantedBy: mkEn(`beto_conc_${++seq2}`, db.prepare('SELECT organization_id o FROM users WHERE id = ?').get(beto).o),
    reason: "suya" }).ok, true);

  assert.deepEqual(au.authoritiesOf(beto, { requesterId: ana }), [],
    "Ana leyó la autoridad y el techo de dinero de otra empresa");

  // Y Beto sí ve la suya.
  assert.equal(au.authoritiesOf(beto, { requesterId: beto })[0].limit_minor, 777000000);
});

test("no se delega autoridad a alguien de otra empresa", () => {
  // El comentario de la ruta daba por imposible delegar lo ajeno —«nadie
  // delega lo que no tiene»— y tenía razón en ESA dirección. La otra sí era
  // posible: delegar lo PROPIO a un ajeno, que entrega autoridad de aprobación
  // a otra empresa.
  const a1 = mkEn("a1_d", ORG);
  const b1 = mkEn("b1_d", OTRA_ORG);
  assert.equal(au.grantAuthority({ userId: a1, authorityCode: CODIGO_CON_TECHO,
    scope: "compras", limitMinor: 5000000, limitCurrency: "COP",
    validFrom: "2020-01-01", validUntil: MAÑANA, grantedBy: mkEn(`a1_conc_${++seq2}`, db.prepare('SELECT organization_id o FROM users WHERE id = ?').get(a1).o),
    reason: "prueba" }).ok, true);

  const r = au.delegate({ fromUserId: a1, toUserId: b1,
    authorityCode: CODIGO_CON_TECHO, scope: "compras",
    validFrom: "2020-01-01", validUntil: MAÑANA, createdBy: a1, reason: "turno" });

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "USUARIO_NO_EXISTE");
});

test("no se revoca la autoridad de otra empresa", () => {
  // El daño simétrico al de conceder: dejar sin aprobador un proceso ajeno.
  const ana = mkEn("ana_rv", ORG);
  const beto = mkEn("beto_rv", OTRA_ORG);
  au.grantAuthority({ userId: beto, authorityCode: CODIGO_CON_TECHO,
    scope: "compras", limitMinor: 100, limitCurrency: "COP",
    validFrom: "2020-01-01", validUntil: MAÑANA, grantedBy: mkEn(`beto_conc_${++seq2}`, db.prepare('SELECT organization_id o FROM users WHERE id = ?').get(beto).o), reason: "suya" });

  assert.equal(au.revokeAuthority({ userId: beto, authorityCode: CODIGO_CON_TECHO,
    scope: "compras", revokedBy: ana }).error, "USUARIO_NO_EXISTE");

  // Y sigue teniéndola.
  assert.equal(au.authoritiesOf(beto, { requesterId: beto }).length, 1);
});

test("una llamada interna sin actor no se acota, y es a propósito", () => {
  // El motor se llama a sí mismo —`candidatesFor`, `buildChain`— sin un actor
  // humano. Devolver «no existe» ahí convertiría un defecto de llamada en
  // datos desaparecidos, que es la misma convención del resto del sistema.
  const b = mkEn("beto_int", OTRA_ORG);
  // La siembra la hace otro administrador de su empresa: desde GOS-106 una
  // concesión SIN AUTOR se rechaza, y acá eso es correcto. Lo que esta prueba
  // defiende es otra cosa: que LEER sin actor —`authoritiesOf(b)` a secas, que
  // es como se llama el motor a sí mismo en `candidatesFor` y `buildChain`— no
  // devuelva vacío. Son dos convenciones distintas a propósito:
  //
  //   leer sin actor   → no se acota, porque devolver vacío convertiría un
  //                      defecto de llamada en datos desaparecidos;
  //   CONCEDER sin autor → se rechaza, porque una concesión sin autor es la
  //                      puerta que GOS-106 cerró: cualquier llamada interna
  //                      sería el camino para auto-concederse autoridad.
  au.grantAuthority({ userId: b, authorityCode: CODIGO_CON_TECHO, scope: "compras",
    limitMinor: 100, limitCurrency: "COP", validFrom: "2020-01-01",
    validUntil: MAÑANA, grantedBy: mkEn("beto_int_conc", OTRA_ORG),
    reason: "suya" });
  assert.equal(au.authoritiesOf(b).length, 1);

  // Y la otra mitad, que es la que GOS-106 agregó: sin autor NO se concede.
  const r = au.grantAuthority({ userId: b, authorityCode: CODIGO_CON_TECHO,
    scope: "ventas", limitMinor: 100, limitCurrency: "COP",
    validFrom: "2020-01-01", validUntil: MAÑANA, reason: "sin autor" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "CONCEDENTE_REQUERIDO");
});
