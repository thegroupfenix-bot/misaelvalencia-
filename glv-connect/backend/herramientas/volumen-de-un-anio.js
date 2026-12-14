"use strict";
// GOS-301 · Cómo se comporta esta base con el volumen de un año
//
// POR QUÉ ESTA HERRAMIENTA EXISTE
//
// El documento de puesta en marcha del servidor propio dice, en «lo que este
// documento no cubre»:
//
//   «El rendimiento con volumen real. Nunca he visto esta base con el volumen
//    de un año de operación: lo que sé es que las consultas están acotadas por
//    empresa y con índices, no cómo se comportan con cien mil filas.»
//
// Eso es una ignorancia que SÍ se puede quitar sin preguntarle nada al dueño, y
// conviene quitarla **antes** de migrar y no después: una consulta que tarda
// ocho segundos con un año de datos se descubre el día que alguien abre el
// balance, con la operación andando.
//
// QUÉ HACE, Y QUÉ NO
//
// Siembra una base NUEVA en disco —nunca la de desarrollo ni la de producción—
// con el volumen de un año de operación de las tres empresas, y mide las
// consultas más pesadas del sistema: el balance de prueba, las listas de
// documentos sin asentar, el consolidado de anticipos por transportadora y la
// bitácora de auditoría.
//
// NO mide concurrencia ni la red: mide el costo de las consultas sobre SQLite
// con datos. Es lo que se puede medir con honestidad desde acá, y es la parte
// que depende del código y no de la máquina.
//
// LAS CIFRAS DEL VOLUMEN NO SON UN INVENTO
//
// Salen de la operación que el propio sistema describe: tres empresas, un
// despacho terrestre por día hábil por empresa, una factura por despacho, el
// asiento de cada factura con sus cuatro líneas, un anticipo de flete cada tres
// despachos, y la bitácora que el sistema escribe en cada movimiento. Donde no
// hay un dato de la operación real se dice que es una suposición.
//
// CÓMO SE CORRE
//
//   node herramientas/volumen-de-un-anio.js [--filas=N] [--mantener]
//
// Por omisión usa un año (≈260 días hábiles). `--mantener` deja la base para
// inspeccionarla; si no, se borra al terminar.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const args = process.argv.slice(2);
const opt = (nombre, porOmision) => {
  const m = args.find(a => a.startsWith(`--${nombre}=`));
  return m ? m.split("=")[1] : porOmision;
};
const MANTENER = args.includes("--mantener");
const DIAS = Number(opt("dias", 260)) || 260;

// La base va a un archivo temporal propio. Nunca a `db/glvconnect.sqlite`: una
// herramienta de medición que escribe en la base de desarrollo es la forma más
// rápida de perder datos de trabajo, y este repositorio ya tiene una detectora
// que lo prohíbe en las pruebas.
const RUTA = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gos-volumen-")),
                       "volumen.sqlite");
process.env.DB_PATH = RUTA;
process.env.JWT_SECRET = process.env.JWT_SECRET || "medicion-de-volumen";
process.env.NODE_ENV = "test";

const db = require("../db/database");
const con = require("../services/accounting");

function ms(fn) {
  const t0 = process.hrtime.bigint();
  const r = fn();
  const t1 = process.hrtime.bigint();
  return { ms: Number(t1 - t0) / 1e6, r };
}

function filas(tabla) {
  try { return db.prepare(`SELECT COUNT(*) AS c FROM ${tabla}`).get().c; }
  catch { return 0; }
}

// ─── La siembra ─────────────────────────────────────────────────────────────

function sembrar() {
  const empresas = db.prepare(
    "SELECT id FROM organizations ORDER BY id LIMIT 3").all().map(r => r.id);
  if (!empresas.length) throw new Error("No hay empresas sembradas en la base nueva.");

  const jefe = db.prepare(`INSERT INTO users
      (username, password, role, name, email, active, first_login, profile_completed,
       organization_id)
    VALUES ('medicion', 'x', 'SUPER_ADMIN', 'Medición', 'medicion@local', 1, 0, 1, ?)`)
    .run(empresas[0]).lastInsertRowid;

  const cliente = db.prepare(
    "INSERT INTO clients (name, tax_id) VALUES ('Cliente de medición', '900000001')")
    .run().lastInsertRowid;

  // ─── EL LIBRO TIENE QUE TENER ASIENTOS, O NO SE MIDE NADA ─────────────────
  //
  // Mi primera versión sembró facturas y CERO comprobantes, así que el balance
  // de prueba —la consulta más pesada del sistema, la que recorre todas las
  // líneas de todos los asientos— se midió sobre un libro VACÍO y dio 0,1 ms.
  // Era una medición que no medía: el número parecía excelente justamente
  // porque no había nada que sumar.
  //
  // Para que haya asientos hace falta el catálogo de cuentas y las reglas de
  // contabilización, así que se siembran acá. Son las mismas que el contador
  // configuraría; acá valen solo para que el motor pueda asentar.
  con.sembrarClases(empresas[0], jefe);
  for (const [code, name, parent] of [["130505", "Clientes", "1"],
                                      ["413505", "Ventas", "4"],
                                      ["240805", "IVA por pagar", "2"]]) {
    con.crearCuenta({ code, name, parent_code: parent, postable: true }, jefe);
  }
  for (const [role, code, side] of [["SUBTOTAL", "413505", "CREDITO"],
                                    ["IMPUESTOS", "240805", "CREDITO"],
                                    ["TOTAL_POR_COBRAR", "130505", "DEBITO"]]) {
    con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA", line_role: role,
      account_code: code, side, justification: "Regla de la medición de volumen" },
      jefe);
  }

  // Todo dentro de UNA transacción: con una por fila, la siembra tarda más que
  // la medición y lo que se estaría midiendo es el commit de SQLite.
  const sembrarTodo = db.transaction(() => {
    const insFactura = db.prepare(`INSERT INTO fe_documents
        (doc_type, prefix, consecutive, full_number, client_name, client_nit,
         issue_date, currency, subtotal, taxes, withholdings, total, status,
         organization_id)
      VALUES ('FACTURA_VENTA','FE',?,?,'Cliente de medición','900000001',
              ?,'COP',?,?,0,?,'ACEPTADO',?)`);
    const insDespacho = db.prepare(`INSERT INTO ct_dispatches
        (dispatch_code, vehicle_plate, state, organization_id, created_by)
      VALUES (?,?,'EN_RUTA',?,?)`);
    const insAnticipo = db.prepare(`INSERT INTO ct_advances
        (advance_code, carrier_name, freight_value, advance_pct, advance_value,
         currency, status, created_by, organization_id, requested_at, disbursed_at)
      VALUES (?,?,?,30,?,'COP','DESEMBOLSADO',?,?,datetime('now'),?)`);
    const insBitacora = db.prepare(`INSERT INTO audit_log
        (ts, username, action, doc_id, ip, organization_id)
      VALUES (?, 'medicion', ?, ?, '127.0.0.1', ?)`);

    let n = 0;
    for (let d = 0; d < DIAS; d++) {
      // Un día hábil cada 1,4 días de calendario: 260 hábiles en 365.
      const fecha = new Date(Date.UTC(2026, 0, 1) + Math.round(d * 1.4) * 864e5)
        .toISOString().slice(0, 10);
      for (const empresa of empresas) {
        n += 1;
        const subtotal = 8000000 + (n % 97) * 50000;
        insFactura.run(n, `FE-${empresa}-${n}`, fecha, subtotal,
                       Math.round(subtotal * 0.19), Math.round(subtotal * 1.19), empresa);
        insDespacho.run(`DSP-${empresa}-${n}`, `ABC${(n % 900) + 100}`, empresa, jefe);
        if (n % 3 === 0) {
          insAnticipo.run(`ANT-${empresa}-${n}`, `Transportes ${n % 17}`,
                          6000000, 1800000, jefe, empresa, fecha);
        }
        // La bitácora: el sistema escribe varias por movimiento. Cuatro por
        // despacho es una SUPOSICIÓN conservadora —creación, dos cambios de
        // estado y el cierre—, y se dice que lo es.
        for (let k = 0; k < 4; k++) {
          insBitacora.run(`${fecha} 08:0${k}:00`, `DSP_EVENTO_${k}`,
                          `DSP-${empresa}-${n}`, empresa);
        }
      }
    }
  });
  sembrarTodo();

  // Asentar las facturas de LA EMPRESA del usuario que mide: el balance se
  // calcula por empresa, así que asentar las tres no haría el balance más
  // pesado —solo la tabla—. Lo que se quiere medir es un año de asientos de UNA
  // contabilidad, que es lo que un contador abre.
  const mias = db.prepare(`SELECT id FROM fe_documents
     WHERE organization_id IS ? ORDER BY id`).all(empresas[0]).map(r => r.id);
  let asentadas = 0, fallidas = 0;
  const asentarTodo = db.transaction(() => {
    for (const id of mias) {
      const r = con.asentarFactura(id, {}, jefe);
      if (r.ok) asentadas += 1; else fallidas += 1;
    }
  });
  asentarTodo();
  // Si no se asentó NADA, la medición del balance no vale y hay que decirlo en
  // vez de imprimir un número bonito sobre un libro vacío.
  if (asentadas === 0) {
    console.warn(`AVISO: no se pudo asentar ninguna factura (${fallidas} fallos). ` +
                 `La medición del balance NO es válida.`);
  }
  return { jefe, cliente, empresas, asentadas, fallidas };
}

// ─── La medición ────────────────────────────────────────────────────────────

function medir(jefe) {
  const pruebas = [
    ["balance de prueba (todo el año)", () => con.balanceDePrueba(jefe)],
    ["balance de prueba (un mes)", () =>
      con.balanceDePrueba(jefe, { from: "2026-06-01", to: "2026-06-30" })],
    ["facturas sin asentar (100)", () => con.documentosSinAsentar(jefe)],
    ["facturas sin asentar de un mes", () =>
      con.documentosSinAsentar(jefe, { mes: "2026-06" })],
    ["anticipos de flete sin asentar", () => con.anticiposDeFleteSinAsentar(jefe)],
    ["estados financieros: balance", () =>
      require("../services/financialStatements").balance(jefe, { hasta: "2026-12-31" })],
    ["consolidado de anticipos por transportadora", () =>
      require("../services/controlTower").advancesByCarrier(jefe)],
    // LA CONSULTA DE LA BITÁCORA SE COPIÓ DE LA RUTA, NO LA INVENTÉ. Y hay un
    // motivo medido: mi primera versión ordenaba por `id DESC` y dio 9,8 ms con
    // diez años de datos, con un salto de 12x por 10x de filas. Parecía un
    // hallazgo —«la bitácora no usa índice»— y el plan de consulta lo
    // confirmaba: «USE TEMP B-TREE FOR ORDER BY».
    //
    // Fui a mirar la ruta antes de arreglar nada: `routes/audit.js` ordena por
    // `ts DESC`, que el índice `(organization_id, ts)` SÍ cubre. O sea que el
    // hallazgo era de MI PROPIA SONDA, no del sistema. Medir una consulta que
    // uno mismo escribió y reportarla como defecto del código es la forma más
    // fácil de inventar trabajo.
    ["bitácora: últimos 200 (consulta real)", () => db.prepare(
      `SELECT * FROM audit_log
        WHERE (? = 1 OR organization_id IS ?)
        ORDER BY ts DESC LIMIT ? OFFSET ?`).all(0,
          db.prepare("SELECT organization_id o FROM users WHERE id = ?").get(jefe).o,
          200, 0)],
    // Y la de arriba se deja TAMBIÉN, marcada, porque muestra lo que cuesta
    // ordenar por una columna que el índice no cubre: es la diferencia entre
    // 0,8 ms y 9,8 ms con los mismos datos, y sirve de aviso para la próxima
    // consulta que alguien escriba.
    ["bitácora ordenada por id (NO es la del sistema)", () => db.prepare(
      `SELECT * FROM audit_log WHERE organization_id IS ?
        ORDER BY id DESC LIMIT 200`).all(
          db.prepare("SELECT organization_id o FROM users WHERE id = ?").get(jefe).o)],
    // La página PROFUNDA, que es la que de verdad duele: la pantalla de la
    // bitácora pagina con OFFSET, y con un SCAN cada página profunda vuelve a
    // recorrer y reordenar todo lo anterior.
    ["bitácora: página profunda (OFFSET 5000)", () => db.prepare(
      `SELECT * FROM audit_log
        WHERE (? = 1 OR organization_id IS ?)
        ORDER BY ts DESC LIMIT ? OFFSET ?`).all(0,
          db.prepare("SELECT organization_id o FROM users WHERE id = ?").get(jefe).o,
          200, 5000)],
    ["cierre de período (cuenta seis fuentes)", () =>
      con.cerrarPeriodo({ year: 2026, month: 3 }, jefe)],
  ];

  const resultados = [];
  for (const [nombre, fn] of pruebas) {
    // Dos corridas: la primera paga el `prepare` y el calentamiento de caché.
    try { fn(); } catch { /* la primera puede fallar por datos, se mide igual */ }
    let peor = 0, err = null;
    for (let i = 0; i < 3; i++) {
      try { const { ms: t } = ms(fn); if (t > peor) peor = t; }
      catch (e) { err = e.message; break; }
    }
    resultados.push({ nombre, ms: Math.round(peor * 10) / 10, error: err });
  }
  return resultados;
}

// ─── Informe ────────────────────────────────────────────────────────────────

function main() {
  console.log(`Base de medición: ${RUTA}`);
  console.log(`Días hábiles sembrados: ${DIAS}\n`);

  const t0 = Date.now();
  const { jefe, asentadas, fallidas } = sembrar();
  console.log(`Siembra: ${((Date.now() - t0) / 1000).toFixed(1)} s ` +
              `· facturas asentadas: ${asentadas}, fallidas: ${fallidas}\n`);

  console.log("Volumen:");
  for (const t of ["fe_documents", "ct_dispatches", "ct_advances", "audit_log",
                   "acc_vouchers", "acc_voucher_lines"]) {
    console.log(`  ${t.padEnd(20)} ${String(filas(t)).padStart(8)} filas`);
  }

  // ─── LO QUE ESTE NÚMERO NO ES ────────────────────────────────────────────
  //
  // Se mide el PEOR de tres corridas tras una de calentamiento, en la misma
  // máquina y en orden. Eso deja ruido de orden: medido, la página profunda de
  // la bitácora sale MÁS rápida que la primera porque corre después y aprovecha
  // la caché. Diferencias por debajo de unas dos veces no significan nada acá.
  //
  // Lo que sí significa es el ORDEN DE MAGNITUD y cómo crece al multiplicar las
  // filas, que es para lo que existe esta herramienta.
  console.log("\nTiempo de las consultas más pesadas (peor de 3, tras calentar):");
  const resultados = medir(jefe);
  let lentas = 0;
  for (const r of resultados) {
    const marca = r.error ? "  ERROR" : r.ms >= 1000 ? "  <-- LENTA" : "";
    console.log(`  ${r.nombre.padEnd(46)} ${String(r.ms).padStart(8)} ms${marca}`);
    if (r.error) console.log(`      ${r.error}`);
    if (!r.error && r.ms >= 1000) lentas += 1;
  }

  // El umbral de 1 segundo no es una norma: es el punto en que una pantalla
  // deja de sentirse viva. Se dice que es un criterio, no una medida.
  console.log(`\nConsultas por encima de 1 s: ${lentas}`);
  console.log(lentas === 0
    ? "Ninguna consulta medida pasa de un segundo con el volumen de un año."
    : "Hay consultas lentas: están nombradas arriba.");

  if (!MANTENER) {
    fs.rmSync(path.dirname(RUTA), { recursive: true, force: true });
    console.log("\nBase de medición borrada. Use --mantener para conservarla.");
  }
}

main();
