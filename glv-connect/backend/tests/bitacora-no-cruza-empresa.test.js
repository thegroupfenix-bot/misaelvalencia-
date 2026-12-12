"use strict";
// GOS-254 · El visor de la bitácora de auditoría, por empresa.
//
// POR QUÉ ESTA PRUEBA NO EXISTÍA, Y CÓMO LO DESCUBRÍ
//
// El filtro por empresa de este visor se cerró en GOS-47, y el comentario de
// `routes/audit.js` explica bien lo que estaba abierto: «cualquier auditor de
// una empresa del grupo leía y FILTRABA el rastro de las otras: quién creó qué
// cliente, a quién se le concedió qué permiso, qué documento se anuló y cuándo.
// Es el inventario de la operación ajena, con buscador».
//
// Hoy, al registrar `audit_log` en la detectora, saboteé ese filtro para medir
// qué prueba lo defendía. **No se puso roja ninguna.** La única que falló fue
// una de contrato de respuesta, y falló por el número de parámetros, no por la
// fuga: el defecto más grande que cerró el ciclo 47 estaba sostenido solo por
// el código.
//
// Lo que se afirma acá es la conducta, en los tres caminos del visor: la lista,
// el total y la exportación. Es la lectura más valiosa del sistema —el rastro
// completo, con buscador— y la que más barato sale filtrar.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-bitacora-empresa";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("BTB", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  // COMPLIANCE para que pueda además FILTRAR por usuario y acción: ese es el
  // «con buscador» del defecto original, y es el camino que más revela.
  DE_A = H.seed("bit_de_a", "COMPLIANCE");
  DE_B = H.seed("bit_de_b", "COMPLIANCE", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "audit");
  }
});
after(() => server && server.close());

async function call(metodo, ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { Cookie: `glv_token=${quien.token}` },
  });
  const texto = await res.text();
  let json = null; try { json = JSON.parse(texto); } catch {}
  return { status: res.status, body: json, texto };
}

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

// La siembra va por SQL porque lo que se mide es la LECTURA acotada: sembrar
// por la API haría que un defecto de escritura se confundiera con uno de
// lectura.
function evento(quien, accion) {
  return db.prepare(`INSERT INTO audit_log (ts, username, action, ip, organization_id)
    VALUES (datetime('now'), ?, ?, '10.0.0.1', ?)`)
    .run(quien.username, accion, orgDe(quien)).lastInsertRowid;
}

test("la lista de la bitácora no trae los eventos de la otra empresa", async () => {
  evento(DE_A, "PRUEBA_DE_A");
  evento(DE_B, "PRUEBA_DE_B");

  const r = await call("GET", "/audit?limit=200", DE_A);
  assert.equal(r.status, 200, r.texto.slice(0, 200));
  const acciones = (r.body.rows || []).map(x => x.action);
  assert.ok(acciones.includes("PRUEBA_DE_A"), "no veo mi propia bitácora: cerró de más");
  assert.ok(!acciones.includes("PRUEBA_DE_B"),
    "veo el rastro de la otra empresa: quién hizo qué, cuándo y desde qué IP");
});

test("el TOTAL tampoco cuenta los eventos de la otra empresa", async () => {
  // El total es la otra mitad y se olvida: una lista acotada con un total del
  // grupo dice cuánta actividad tiene el vecino sin mostrar una sola fila.
  evento(DE_B, "OTRO_DE_B");

  const [tA, tB] = await Promise.all([
    call("GET", "/audit?limit=1", DE_A),
    call("GET", "/audit?limit=1", DE_B),
  ]);
  assert.equal(tA.status, 200);
  assert.equal(tB.status, 200);
  const total = db.prepare("SELECT COUNT(*) n FROM audit_log").get().n;
  assert.ok(tA.body.total >= 1 && tB.body.total >= 1,
    `un total en cero no mide nada: ${tA.body.total} y ${tB.body.total}`);
  assert.ok(tA.body.total < total,
    `el total de A dice ${tA.body.total} de ${total}: está contando el grupo`);
  assert.ok(tB.body.total < total);
});

test("el buscador por acción no alcanza la bitácora ajena", async () => {
  // Es el «con buscador» del defecto original: filtrar por una acción concreta
  // es la forma de ir a buscar algo específico en el rastro del vecino.
  evento(DE_B, "SECRETO_DE_B");
  const r = await call("GET", "/audit?action=SECRETO_DE_B", DE_A);
  assert.equal(r.status, 200, r.texto.slice(0, 200));
  assert.equal((r.body.rows || []).length, 0,
    `el buscador trajo ${r.body.rows.length} fila(s) de la otra empresa`);
  assert.equal(r.body.total, 0, "y el total las contó");
});

test("el buscador por usuario tampoco", async () => {
  evento(DE_B, "POR_USUARIO_DE_B");
  const r = await call("GET", `/audit?username=${DE_B.username}`, DE_A);
  assert.equal(r.status, 200, r.texto.slice(0, 200));
  assert.equal((r.body.rows || []).length, 0,
    "se puede pedir la bitácora de una persona de la otra empresa por su nombre");
});

test("la exportación a CSV no se lleva la bitácora de la otra empresa", async () => {
  // Es el camino más peligroso de los tres: sale del sistema en un archivo.
  evento(DE_A, "EXPORTA_DE_A");
  evento(DE_B, "EXPORTA_DE_B");

  const r = await call("GET", "/audit/export.csv", DE_A);
  assert.equal(r.status, 200, r.texto.slice(0, 200));
  assert.ok(r.texto.includes("EXPORTA_DE_A"), "no exporta ni lo propio");
  assert.ok(!r.texto.includes("EXPORTA_DE_B"),
    "el archivo exportado se llevó el rastro de la otra empresa");
});

test("las filas sin empresa no se le entregan a nadie acotado", async () => {
  // Lo escrito antes de que existiera la columna tiene `organization_id` en
  // NULL, y no se puede atribuir hacia atrás sin falsear una bitácora. La
  // decisión de GOS-47 fue que esas filas las vea solo el operador de
  // plataforma. Queda fijada: si alguien «arreglara» el filtro para incluirlas,
  // estaría entregando rastro de origen desconocido a una empresa concreta.
  db.prepare(`INSERT INTO audit_log (ts, username, action, ip, organization_id)
    VALUES (datetime('now'), 'sistema', 'ANTIGUO_SIN_EMPRESA', '10.0.0.9', NULL)`).run();

  const r = await call("GET", "/audit?action=ANTIGUO_SIN_EMPRESA", DE_A);
  assert.equal(r.status, 200, r.texto.slice(0, 200));
  assert.equal((r.body.rows || []).length, 0,
    "una fila sin empresa se le entregó a una empresa concreta");
});
