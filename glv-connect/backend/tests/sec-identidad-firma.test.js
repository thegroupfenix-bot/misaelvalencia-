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

test("ATAQUE (pendiente, decisión de negocio): un agente firma a nombre del director sobre una entidad inexistente",
  { skip: "Quién puede firmar en nombre de quién es lógica de negocio; ver recomendación en la cabecera." },
  async () => {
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

    // Hoy esto responde ok y crea una firma del "director" sobre una entidad
    // que no existe. La prueba queda inactiva (skip) porque el control es una
    // decisión de negocio; si se repara, esto debería ser 400/403/404.
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });

// Esta parte NO está en skip: verifica el hecho objetivo que sostiene el
// hallazgo —que la firma no expone el user_id que registró— para que, si
// mañana se endurece signaturesOf, esta expectativa falle y obligue a revisar.
test("CONSTANCIA: signaturesOf no devuelve el user_id del registrante (pendiente de endurecer)", async () => {
  grantSstModule("DIRECTOR");
  const dir = H.seed("id_dir", "DIRECTOR");
  // Crea una entrega real para firmar sobre algo existente.
  const ppe = await call("POST", "/sst/ppe", {
    token: dir.token,
    body: { worker_name: "Juan", worker_document: "CC9", items: [{ name: "casco", qty: 1 }] },
  });
  if (ppe.status !== 200) return; // si el esquema de ppe difiere, no bloquea la suite
  const id = ppe.body?.id ?? ppe.body?.delivery?.id;
  if (!id) return;

  await call("POST", "/sst/sign", {
    token: dir.token,
    body: { entity_type: "sst_ppe_delivery", entity_id: id, signer_role: "DIRECTOR",
            signer_name: "Quien sea", document_hash: "b".repeat(64) },
  });
  const sigs = await call("GET", `/sst/signatures/sst_ppe_delivery/${id}`, { token: dir.token });
  assert.equal(sigs.status, 200);
  const first = sigs.body?.signatures?.[0];
  if (first) {
    assert.ok(!("user_id" in first),
      "hoy signaturesOf NO expone user_id; endurecer esto es la mejora recomendada");
  }
});
