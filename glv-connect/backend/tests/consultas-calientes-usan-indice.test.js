"use strict";
// GOS-302 · Las consultas calientes no empiezan a barrer la tabla
//
// DE DÓNDE SALE ESTE TRINQUETE
//
// GOS-301 midió esta base con el volumen de un año y de diez. Resultado: nada
// pasa de 18 ms hoy. Pero el camino hasta ahí dejó un hallazgo que **nada
// mantiene**: el filtro de empresa escrito como `(? = 1 OR organization_id IS
// ?)` —la forma que falla cerrado por los PARÁMETROS— impide usar el índice.
//
//   (? = 1 OR organization_id IS ?)   ->  SCAN + TEMP B-TREE FOR ORDER BY
//   organization_id IS ?              ->  SEARCH USING INDEX
//
// Medir una vez no sirve de nada: lo que mantiene una propiedad es un
// trinquete. Sin esto, la próxima consulta caliente que alguien escriba con esa
// forma entra barriendo y nadie se entera hasta que la tabla crece.
//
// LO QUE ESTA PRUEBA NO HACE
//
// No exige que NINGUNA consulta barra. Dos de las calientes ya lo hacen, y
// **no se reescribieron a propósito**: el costo hoy son 18 ms en la tabla más
// grande, y cambiarlas sacrificaría la propiedad por la que se eligió esa
// forma. Están nombradas abajo con su motivo.
//
// Lo que exige es que **la lista no crezca**: un trinquete por NOMBRE, no por
// número, que es la disciplina del resto de este repositorio —con un número,
// arreglar una y romper otra deja el total igual y el cambio pasa inadvertido—.
//
// POR QUÉ LA SEGURIDAD NO DEPENDE DEL `OR`, Y ESO IMPORTA
//
// Dos de las cuatro consultas calientes usan `organization_id IS ?` a secas y
// **también fallan cerradas**: la garantía viene de la guarda del servicio
// —`alcance()` se niega sin empresa y rechaza al operador que cruza— y no de la
// forma del WHERE. O sea que la forma con `OR` no es la única manera de fallar
// cerrado, y el día que las 18 ms importen hay salida sin aflojar nada.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-planes";

const db = require("../db/database");

// Las consultas se copian de las rutas y los servicios, con su origen escrito.
// Copiarlas tiene un costo —si la ruta cambia, la copia se desfasa— y por eso
// cada una dice de dónde sale: el día que no coincidan, la prueba de abajo que
// comprueba que el texto siga existiendo en el archivo se pone roja.
const CALIENTES = [
  {
    nombre: "bitácora · lista",
    origen: "routes/audit.js",
    ancla: "ORDER BY ts DESC LIMIT ? OFFSET ?",
    sql: `SELECT * FROM audit_log
            WHERE (? = 1 OR organization_id IS ?)
            ORDER BY ts DESC LIMIT ? OFFSET ?`,
    args: [0, 1, 200, 0],
    // Barre A PROPÓSITO, por ahora: es la forma que falla cerrado por los
    // parámetros, y la tabla más grande del sistema. 18 ms con diez años.
    barre: true,
  },
  {
    nombre: "despachos · lista",
    origen: "routes/control-tower.js",
    ancla: "FROM ct_dispatches",
    sql: `SELECT * FROM ct_dispatches
            WHERE (? = 1 OR organization_id = ?)
            ORDER BY id DESC LIMIT ?`,
    args: [0, 1, 100],
    barre: true,
  },
  {
    nombre: "balance de prueba",
    origen: "services/accounting.js",
    ancla: "GROUP BY v.currency, l.account_code",
    sql: `SELECT v.currency AS moneda, l.account_code AS code, SUM(l.debit_minor) AS debe
            FROM acc_voucher_lines l JOIN acc_vouchers v ON v.id = l.voucher_id
           WHERE v.organization_id = ? AND v.status = 'CONTABILIZADO'
           GROUP BY v.currency, l.account_code`,
    args: [1],
    barre: false,
  },
  {
    nombre: "facturas sin asentar",
    origen: "services/accounting.js",
    ancla: "AND f.full_number IS NOT NULL",
    sql: `SELECT f.id FROM fe_documents f
           WHERE f.organization_id IS ? AND f.full_number IS NOT NULL
             AND f.status <> 'ANULADO'
           ORDER BY f.issue_date DESC LIMIT ?`,
    args: [1, 100],
    barre: false,
  },
];

// AL SABOTEAR ESTE ARCHIVO, OJO: es nuevo y git todavía no lo conoce, así que
// `git checkout --` NO lo restaura —me pasó dos veces en esta sesión, y la
// segunda el sabotaje se quedó aplicado y la prueba siguió roja después de
// «restaurar»—. Se deshace a mano o se copia antes.
const planDe = (sql, args) =>
  db.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(p => p.detail);

test("las consultas que usan índice NO empiezan a barrer", () => {
  const nuevas = [];
  for (const c of CALIENTES) {
    if (c.barre) continue;
    const plan = planDe(c.sql, c.args);
    if (plan.some(d => /^SCAN/.test(d))) {
      nuevas.push(`${c.nombre} (${c.origen})\n      ${plan.join("\n      ")}`);
    }
  }
  assert.deepEqual(nuevas, [],
    "Una consulta caliente que usaba índice empezó a BARRER la tabla. Con el " +
    "volumen de un año eso no se nota; con el de diez, sí. Revise si le " +
    "agregaron un filtro de la forma `(? = 1 OR columna = ?)`, que impide usar " +
    "el índice:\n  - " + nuevas.join("\n  - "));
});

test("las que barren siguen siendo LAS MISMAS, ni una más", () => {
  // Trinquete por nombre. Si una deja de barrer, hay que sacarla de la lista
  // —y celebrarlo—; si aparece otra, hay que decidir, no dejarla pasar.
  const barriendo = [];
  for (const c of CALIENTES) {
    const plan = planDe(c.sql, c.args);
    if (plan.some(d => /^SCAN/.test(d))) barriendo.push(c.nombre);
  }
  assert.deepEqual(barriendo.sort(), ["bitácora · lista", "despachos · lista"],
    "Cambió el conjunto de consultas calientes que barren la tabla. Si una " +
    "dejó de barrer, quítela de la lista con su commit. Si aparece una nueva, " +
    "es una decisión: o se escribe el filtro sin el `OR` —que también falla " +
    "cerrado, porque la garantía viene de la guarda del servicio— o se agrega " +
    "acá con su motivo.");
});

test("las consultas copiadas siguen existiendo en su archivo", () => {
  // Una copia que se desfasa mide otra cosa. No se compara el SQL entero
  // —el formato cambia— sino un ancla distintiva de cada una.
  const fs = require("node:fs");
  const path = require("node:path");
  const faltantes = [];
  for (const c of CALIENTES) {
    const src = fs.readFileSync(path.join(__dirname, "..", c.origen), "utf8");
    if (!src.includes(c.ancla)) faltantes.push(`${c.nombre}: no está «${c.ancla}» en ${c.origen}`);
  }
  assert.deepEqual(faltantes, [],
    "Una consulta caliente cambió en su archivo y la copia de esta prueba se " +
    "quedó vieja: el plan que se está midiendo ya no es el del sistema.\n  - " +
    faltantes.join("\n  - "));
});

test("el detector reconoce un barrido, y no acusa a un índice", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y este
  // repositorio ya tuvo dos de esos.
  const barrido = planDe("SELECT * FROM audit_log WHERE action = ?", ["x"]);
  assert.ok(barrido.some(d => /^SCAN/.test(d)),
    "el detector dejó de reconocer un barrido: " + JSON.stringify(barrido));

  const conIndice = planDe("SELECT * FROM audit_log WHERE organization_id IS ?", [1]);
  assert.ok(!conIndice.some(d => /^SCAN/.test(d)),
    "el detector acusa a una consulta que sí usa índice: " + JSON.stringify(conIndice));
});
