"use strict";
// ─── GOS-396 · «EL ULTIMO INTENTO SALIO BIEN» NO ES «ESTAS PROTEGIDO» ────────
//
// El defecto que fija: la pantalla de respaldos muestra el ultimo intento con un
// sello verde si salio bien, y su fecha en crudo al lado. Si el ultimo respaldo
// correcto fue hace cuarenta dias, la pantalla dice «subido · integridad
// verificada» EN VERDE, y quien la mire de pasada lee que todo esta bien.
//
// El sello no miente: ESE intento si salio bien. Lo que no dice es que no ha
// habido otro desde entonces. Es una senial tecnicamente cierta que se lee como
// tranquilizadora mientras el estado real es malo — y el respaldo es el peor
// sitio posible para eso, porque es lo unico irrecuperable.
process.env.DB_PATH = ":memory:";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("../db/database");
const backup = require("../services/backup");

const limpiar = () =>
  db.prepare("DELETE FROM audit_log WHERE action = 'RESPALDO_INTENTO'").run();

// Se siembra por SQL con la forma exacta que escribe `anotarIntento`: lo que se
// mide es la lectura, no el camino de escritura.
//
// `organization_id` va EXPLICITAMENTE EN NULO y no omitida, y eso lo cobro la
// detectora de arneses: `audit_log` es una tabla acotada, y una fila sin empresa
// omitida parece un olvido. Aqui el nulo es correcto y deliberado --el respaldo
// es una accion del SISTEMA, sin usuario y por tanto sin empresa; es lo que
// `bitacora(null, ...)` escribe de verdad, con su motivo en backup.js-- asi que
// se declara. Es la convencion de este repositorio: la fila es la misma, pero
// una lo dice y la otra parece un descuido.
function sembrar(ts, ok, extra = {}) {
  db.prepare(
    `INSERT INTO audit_log (username, action, entity, details, ts, organization_id)
     VALUES ('sistema', 'RESPALDO_INTENTO', 'backup', ?, ?, NULL)`
  ).run(JSON.stringify({ ok, ...extra }), ts);
}

const haceHoras = (h) =>
  new Date(Date.now() - h * 3600000).toISOString().replace("T", " ").slice(0, 19);

test("sin ningun respaldo correcto, NO se declara al dia", () => {
  limpiar();
  const a = backup.antiguedadDelRespaldo();
  assert.equal(a.al_dia, false);
  assert.match(a.aviso, /No hay ningun respaldo correcto/);
});

test("un respaldo de hace 3 horas esta al dia", () => {
  limpiar();
  sembrar(haceHoras(3), true, { verificada: true });
  const a = backup.antiguedadDelRespaldo();
  assert.equal(a.al_dia, true);
  assert.equal(a.aviso, null);
  assert.ok(a.horas >= 2.5 && a.horas <= 3.5, `horas=${a.horas}`);
});

test("uno de hace 40 dias NO esta al dia, aunque haya salido bien", () => {
  // El caso del defecto, con su nombre: el intento fue correcto y la pantalla lo
  // pintaba en verde.
  limpiar();
  sembrar(haceHoras(40 * 24), true, { verificada: true });
  const a = backup.antiguedadDelRespaldo();
  assert.equal(a.al_dia, false, 'un respaldo de hace 40 dias no puede leerse como «al dia»');
  assert.match(a.aviso, /Hace 40 dia\(s\)/);
});

test("un fallo de anoche NO tapa el ultimo bueno, y al reves tampoco", () => {
  // Las dos mitades. El ultimo INTENTO fallo anoche; el ultimo BUENO fue hace
  // seis horas, asi que el sistema sigue al dia. Si la funcion mirara solo el
  // ultimo intento, diria que no hay respaldo.
  limpiar();
  sembrar(haceHoras(6), true, { verificada: true });
  sembrar(haceHoras(1), false, { etapa: "ALMACENAMIENTO_SIN_CONFIGURAR" });
  const a = backup.antiguedadDelRespaldo();
  assert.equal(a.al_dia, true, 'un fallo posterior no borra el respaldo bueno de hace 6 horas');

  // Y al reves: si lo unico reciente es un fallo y el bueno es viejo, NO esta al dia.
  limpiar();
  sembrar(haceHoras(50 * 24), true, { verificada: true });
  sembrar(haceHoras(1), false, { etapa: "VERIFICACION" });
  const b = backup.antiguedadDelRespaldo();
  assert.equal(b.al_dia, false, 'un fallo reciente sobre un bueno viejo no es estar al dia');
});

test("una fecha ilegible no se degrada a «al dia»", () => {
  // Un dato roto no puede convertirse en tranquilidad: ese es exactamente el
  // defecto que se vino a cerrar, en otra forma.
  limpiar();
  sembrar("no-es-una-fecha", true);
  const a = backup.antiguedadDelRespaldo();
  assert.equal(a.al_dia, false);
  assert.match(a.aviso, /no se pudo leer/);
});

test("el umbral es un valor por omision declarado, no un numero suelto", () => {
  // Para que se pueda cambiar en un sitio y se sepa cual es, en vez de estar
  // repartido por el codigo.
  assert.equal(typeof backup.HORAS_SIN_RESPALDO_PARA_AVISAR, "number");
  assert.ok(backup.HORAS_SIN_RESPALDO_PARA_AVISAR >= 24,
    "menos de 24 horas pondria el aviso en rojo cada dia antes del respaldo nocturno");
});
