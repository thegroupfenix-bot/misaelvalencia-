"use strict";
// GOS-192 · Anular un tiquete de báscula: motivo en blanco, y lo que quedaba
// colgando sin que nadie lo dijera.
//
// EL TIQUETE DE BÁSCULA ES EL DOCUMENTO QUE DICE CUÁNTA CARGA HABÍA
//
// Anular uno es legítimo: un pesaje mal tomado hay que poder anularlo. Tenía
// dos huecos, los dos encontrados CONTANDO guardas entre módulos.
//
// 1 · EL MOTIVO EN BLANCO PASABA. Seis de los siete módulos con anulación
//     validan `!String(reason).trim()`; éste validaba `!reason`, así que un
//     motivo de un solo espacio entraba y quedaba guardado. Un tiquete anulado
//     con motivo en blanco es exactamente lo que alguien haría para esconder un
//     repesaje.
//
// 2 · LO QUE CUELGA DEL TIQUETE NO SE DECÍA. La planilla de despacho y el
//     movimiento de bodega COPIAN el peso del tiquete en su propia columna. Al
//     anularlo, esos documentos seguían citando un peso cuyo tiquete ya no
//     vale, y nada lo mencionaba.
//
// Y UNA LECCIÓN SOBRE LA TÉCNICA, que vale más que los dos arreglos:
//
// Contar por el NOMBRE del error decía que a este módulo le faltaba la guarda
// entera —usa `REASON_REQUIRED` y los otros `MOTIVO_REQUERIDO`— y eso era
// FALSO: la guarda estaba, con otro nombre. Contar nombres encuentra
// inconsistencias de nombre. La guarda hay que leerla.
//
// Lo que el conteo sí encontró, al leer, fue la variante fina: seis recortan
// espacios y uno no.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-anular-tiquete";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const po = require("../services/portOperations");

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const USUARIO = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('tiq_user','x','SUPER_ADMIN','Básculas','tq@t.glv',1,?)`)
  .run(ORG).lastInsertRowid;

let n = 0;
// Un tiquete de báscula sembrado con su empresa: `weight_tickets` está acotada,
// y uno sin empresa no se lee desde ninguna sesión.
function tiquete() {
  const i = ++n;
  // Las columnas obligatorias son las que la base nombró al primer intento:
  // `operation_kind`, `first_weigh_type`, `first_weight_kg`, `first_weigh_at` y
  // `driver_signed`. Escribí `gross_kg` y `tare_kg` de memoria y no existen: el
  // tiquete guarda el PRIMER pesaje y el segundo, no bruto y tara, porque un
  // camión puede entrar vacío o cargado y cuál es cuál depende de la operación.
  return db.prepare(`INSERT INTO weight_tickets
      (ticket_number, operation_kind, first_weigh_type, first_weight_kg,
       first_weigh_at, second_weight_kg, net_kg, driver_signed, status,
       organization_id)
    VALUES (?, 'CARGUE', 'TARA', 14000, '2026-12-07 08:00:00', 34000, 20000,
            1, 'CERRADO', ?)`)
    .run(`TQ-${String(i).padStart(5, "0")}`, ORG).lastInsertRowid;
}

describe("Anular un tiquete de báscula", () => {

test("un motivo en blanco NO pasa", () => {
  const id = tiquete();

  // El caso exacto del defecto: un solo espacio. `!reason` lo aceptaba porque
  // una cadena de un espacio es verdadera.
  const r = po.annulTicket({ ticketId: id, reason: " ", userId: USUARIO });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "REASON_REQUIRED",
    "un tiquete anulado con motivo en blanco es lo que alguien haría para " +
    "esconder un repesaje");
  assert.ok(/cuánto se despachó/i.test(r.detail),
    `el rechazo dice POR QUÉ importa: "${r.detail}"`);

  // Y el tiquete sigue vivo: un rechazo que deja el estado a medias es peor
  // que el rechazo.
  const t = db.prepare("SELECT status FROM weight_tickets WHERE id = ?").get(id);
  assert.equal(t.status, "CERRADO");
});

test("el motivo se guarda RECORTADO", () => {
  const id = tiquete();

  const r = po.annulTicket({ ticketId: id, reason: "   repesaje por tara mal tomada   ",
                             userId: USUARIO });
  assert.equal(r.ok, true, JSON.stringify(r));

  const t = db.prepare(
    "SELECT annulled_reason, annulled_by FROM weight_tickets WHERE id = ?").get(id);
  assert.equal(t.annulled_reason, "repesaje por tara mal tomada",
    "sin recortar, el motivo queda con los espacios que vinieron del " +
    "formulario y dos motivos iguales se ven distintos en un informe");
  assert.equal(t.annulled_by, USUARIO,
    "y queda quién anuló, desde la sesión");
});

test("si una planilla ya usó el tiquete, se DICE cuál", () => {
  const id = tiquete();

  // Una planilla de despacho que copió el peso de este tiquete. Es el caso
  // real: la planilla guarda `net_kg` en su propia columna.
  db.prepare(`INSERT INTO dispatch_sheets
      (sheet_number, weight_ticket_id, net_kg, dispatched_at, driver_signed,
       status, organization_id)
    VALUES ('PD-0001', ?, 20000, '2026-12-07 10:00:00', 1, 'EMITIDA', ?)`)
    .run(id, ORG);

  const r = po.annulTicket({ ticketId: id, reason: "pesaje mal tomado",
                             userId: USUARIO });

  assert.equal(r.ok, true,
    "NO se bloquea: un pesaje equivocado tiene que poder anularse aunque la " +
    "planilla ya esté impresa, y bloquear dejaría el tiquete malo vivo para " +
    "siempre");
  assert.ok(r.aviso,
    `pero se dice qué quedó colgando: ${JSON.stringify(r)}`);
  assert.ok(r.aviso.includes("PD-0001"),
    `y se NOMBRA la planilla, no «hay documentos afectados»: con cinco ` +
    `planillas, un aviso sin nombres obliga a buscarlas. "${r.aviso}"`);
  assert.deepEqual(r.afectados.dispatch_sheets, ["PD-0001"]);
  assert.ok(/no los corrige solo/i.test(r.aviso),
    `y dice que anular el tiquete NO corrige la planilla: "${r.aviso}"`);

  // El tiquete quedó anulado de verdad.
  const t = db.prepare("SELECT status FROM weight_tickets WHERE id = ?").get(id);
  assert.equal(t.status, "ANULADO");
});

test("un tiquete que nadie usó se anula sin aviso que estorbe", () => {
  const id = tiquete();

  const r = po.annulTicket({ ticketId: id, reason: "error de digitación",
                             userId: USUARIO });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.aviso, undefined,
    "sin documentos colgando no hay nada que advertir: un sistema que avisa " +
    "de todo enseña a ignorar los avisos");
  assert.equal(r.afectados, undefined);
});

test("un movimiento de bodega también cuenta", () => {
  const id = tiquete();

  db.prepare(`INSERT INTO warehouse_movements
      (movement_number, movement_type, qty_kg, weight_ticket_id, occurred_at,
       organization_id)
    VALUES ('MB-0001', 'ENTRADA', 20000, ?, '2026-12-07 11:00:00', ?)`)
    .run(id, ORG);

  const r = po.annulTicket({ ticketId: id, reason: "repesaje", userId: USUARIO });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.aviso, JSON.stringify(r));
  assert.equal(r.afectados.warehouse_movements, 1,
    "el movimiento de bodega copia el peso igual que la planilla: contar solo " +
    "las planillas habría dejado la mitad del expediente sin avisar");
});

test("no se anula dos veces", () => {
  const id = tiquete();
  assert.equal(po.annulTicket({ ticketId: id, reason: "uno",
                                userId: USUARIO }).ok, true);
  const otra = po.annulTicket({ ticketId: id, reason: "dos", userId: USUARIO });
  assert.equal(otra.ok, false);
  assert.equal(otra.error, "ALREADY_ANNULLED",
    "el doble clic no puede volver a correr la anulación ni pisar el motivo " +
    "de la primera");
});

test("un tiquete de otra empresa no se anula", () => {
  const OTRA = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1")
                 .get(ORG);
  assert.ok(OTRA, "este caso necesita una segunda empresa del grupo");

  const ajeno = db.prepare(`INSERT INTO weight_tickets
      (ticket_number, operation_kind, first_weigh_type, first_weight_kg,
       first_weigh_at, second_weight_kg, net_kg, driver_signed, status,
       organization_id)
    VALUES ('TQ-AJENO', 'CARGUE', 'TARA', 10000, '2026-12-07 08:00:00',
            30000, 20000, 1, 'CERRADO', ?)`)
    .run(OTRA.id).lastInsertRowid;

  const r = po.annulTicket({ ticketId: ajeno, reason: "no es mío",
                             userId: USUARIO });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "TICKET_NOT_FOUND",
    "un tiquete ajeno responde «no existe»: distinguirlo de «no es suyo» ya " +
    "diría que existe");

  const t = db.prepare("SELECT status FROM weight_tickets WHERE id = ?").get(ajeno);
  assert.equal(t.status, "CERRADO", "y sigue vivo");
});

});
