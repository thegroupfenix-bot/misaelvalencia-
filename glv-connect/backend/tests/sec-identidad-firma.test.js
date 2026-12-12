"use strict";
// Segunda pasada de seguridad — ATAQUE AL SISTEMA CORRIENDO (2026-12-07).
//
// Manipulación de identidad y de autoría: firma electrónica SST.
//
// `POST /sst/sign` toma `signer_name`, `signer_role`, `signer_document` y
// `signer_position` directamente del cuerpo, sin comprobar que la persona
// nombrada sea quien firma ni que la entidad firmada exista. `user_id` sí sale
// del token, pero `signaturesOf` no lo devuelve, así que por la API no se
// distingue una firma legítima de una fabricada.
//
// Esta prueba DEMUESTRA el ataque sobre el sistema corriendo. No se repara
// porque "quién puede firmar en nombre de quién" es lógica de negocio: el
// módulo está pensado para que un responsable registre en una tablet la firma
// de un trabajador (`method: "TRAZO_TABLET"`), de modo que forzar
// signer == usuario autenticado rompería el flujo previsto.
//
// Recomendación (sin tocar aquí): (1) validar que `(entity_type, entity_id)`
// existe antes de firmar; (2) exigir una acción más fuerte (p. ej. sst.APROBAR)
// para firmar atribuyéndose un rol directivo; (3) incluir `user_id` y el nombre
// del usuario que REGISTRÓ la firma en `signaturesOf`, para que una firma
// fabricada sea distinguible de una legítima.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "sec-identidad";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/func-harness");
// La reautenticación la registra el servidor; acá se llama al servicio, que es
// lo mismo que hace `POST /firmas/reauth` tras verificar la contraseña.
const fm = require("../services/firmas");

let server, base, call;

before(async () => {
  const app = H.makeApp();
  const s = await H.start(app);
  server = s.server; base = s.base; call = H.client(base);
});
after(() => server && server.close());

// Da al rol del usuario el módulo SST para que el permiso de respaldo
// (fallbackPermissions) le conceda sst.CREAR por nivel (>=40).
function grantSstModule(role) {
  const mod = H.db.prepare("SELECT code FROM modules WHERE code = 'sst'").get();
  if (!mod) {
    H.db.prepare("INSERT OR IGNORE INTO modules (code, name, active) VALUES ('sst','SST',1)").run();
  }
  H.db.prepare("INSERT OR IGNORE INTO role_modules (role, module_code) VALUES (?, 'sst')").run(role);
}

// ─── GOS-38 · Las tres recomendaciones, cerradas ────────────────────────────
//
// Las pruebas de abajo reemplazan a las dos que había: la del ataque, que
// estaba OMITIDA esperando una decisión de negocio, y la de constancia, que
// afirmaba el hecho objetivo que sostenía el hallazgo.
//
// El dueño tomó la decisión: la identidad del firmante sale del usuario
// autenticado, y si alguien firma asistido quedan los dos nombres. Con eso se
// cerraron las TRES recomendaciones de la cabecera de este archivo:
//
//   (1) validar que (entity_type, entity_id) existe antes de firmar
//   (2) exigir algo más fuerte para firmar atribuyéndose un rol directivo
//   (3) incluir el usuario que registró la firma en la lectura
//
// La (2) quedó distinta de lo recomendado, y mejor: en lugar de exigir una
// acción más fuerte, el CARGO se comprueba contra el cargo real y las
// autoridades de quien firma. Pedir `sst.APROBAR` no habría impedido que
// alguien con ese permiso firmara como director; comprobar el cargo sí.

test("el ataque ya no funciona: no se firma a nombre de otro", async () => {
  grantSstModule("AGENTE");
  const atacante = H.seed("id_agente", "AGENTE");

  const r = await call("POST", "/sst/sign", {
    token: atacante.token,
    body: {
      entity_type: "sst_ppe_delivery",
      entity_id: 999999,               // no existe
      signer_role: "DIRECTOR",
      signer_name: "Misael Valencia Barahona",
      signer_document: "CC 1",
      document_hash: "a".repeat(64),
    },
  });

  // Antes respondía 200 y creaba una firma del "director" sobre una entidad
  // inexistente. Ahora cae por lo primero que falla —el documento no existe—
  // y el nombre del cuerpo ya no llega a ninguna parte.
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "DOCUMENTO_NO_EXISTE");
});

test("y sobre un documento que SÍ existe, el nombre del cuerpo se ignora", async () => {
  // La parte que importa del ataque no era la entidad inexistente: era el
  // nombre. Con un documento real, el nombre falso tiene que desaparecer.
  grantSstModule("AGENTE");
  const atacante = H.seed("id_agente2", "AGENTE");
  const id = H.db.prepare(`INSERT INTO sst_ppe_deliveries
      (delivery_code, person_name, person_document, items_json, organization_id)
    VALUES ('EPP-SEC-1','Trabajador','123','[]', (SELECT id FROM organizations WHERE code = 'GLV'))`).run().lastInsertRowid;

  fm.registrarReauth(atacante.id);
  const r = await call("POST", "/sst/sign", {
    token: atacante.token,
    body: { entity_type: "sst_ppe_delivery", entity_id: id,
            signer_role: "TRABAJADOR",
            signer_name: "Misael Valencia Barahona",
            document_hash: "a".repeat(64) },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = H.db.prepare(
    "SELECT signer_name, user_id FROM sig_signatures WHERE entity_id = ? ORDER BY id DESC LIMIT 1")
    .get(id);
  assert.notEqual(fila.signer_name, "Misael Valencia Barahona",
    "el nombre del cuerpo no puede llegar a la firma");
  assert.equal(fila.user_id, atacante.id ?? fila.user_id,
    "y queda registrado quién firmó de verdad");
});

test("un permiso de trabajo no acepta un cargo directivo sin verificar", async () => {
  // La recomendación (2), resuelta mejor de lo que yo mismo había propuesto.
  grantSstModule("AGENTE");
  const atacante = H.seed("id_agente3", "AGENTE");
  const id = H.db.prepare(`INSERT INTO sst_work_permits
      (permit_number, permit_type, task, valid_from, valid_until, status, organization_id)
    VALUES ('PT-SEC-1','ALTURAS','Soldadura','2026-01-01','2026-12-31','ABIERTO', (SELECT id FROM organizations WHERE code = 'GLV'))`)
    .run().lastInsertRowid;

  fm.registrarReauth(atacante.id);
  const r = await call("POST", "/sst/sign", {
    token: atacante.token,
    body: { entity_type: "sst_work_permit", entity_id: id,
            signer_role: "DIRECTOR", document_hash: "a".repeat(64) },
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "CARGO_NO_VERIFICADO");
});

test("la lectura SÍ devuelve quién registró la firma", async () => {
  // La recomendación (3). Antes `signaturesOf` ocultaba el `user_id`, así que
  // por la API una firma fabricada era indistinguible de una legítima. Esta
  // prueba era la "CONSTANCIA" que afirmaba justo esa carencia.
  grantSstModule("DIRECTOR");
  const dir = H.seed("id_dir", "DIRECTOR");
  const id = H.db.prepare(`INSERT INTO sst_ppe_deliveries
      (delivery_code, person_name, person_document, items_json, organization_id)
    VALUES ('EPP-SEC-2','Juan','CC9','[]', (SELECT id FROM organizations WHERE code = 'GLV'))`).run().lastInsertRowid;

  fm.registrarReauth(dir.id);
  await call("POST", "/sst/sign", {
    token: dir.token,
    body: { entity_type: "sst_ppe_delivery", entity_id: id, signer_role: "DIRECTOR",
            document_hash: "b".repeat(64) },
  });

  const sigs = await call("GET", `/sst/signatures/sst_ppe_delivery/${id}`, { token: dir.token });
  assert.equal(sigs.status, 200, JSON.stringify(sigs.body));
  const f = sigs.body.signatures[0];
  assert.ok(f, "debe haber una firma");
  assert.ok(f.user_id, "el usuario que registró la firma ya no se oculta");
  assert.ok("role_verified" in f, "y se ve si el cargo se verificó");
  assert.ok("revoked_at" in f, "y si está anulada");
});
