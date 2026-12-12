"use strict";
// GOS-224 · P3 · Conciliación bancaria.
//
// QUÉ ES CONCILIAR, DICHO SIN ADORNO
//
// Explicar la diferencia entre lo que dice el banco y lo que dice el libro. No
// es «hacer que cuadre»: es poder nombrar cada peso de diferencia. Lo que no se
// puede nombrar es lo que hay que investigar, y es ahí donde aparecen el cobro
// que nadie registró, el cheque que no se cobró y —la razón por la que esto
// existe— la plata que salió sin asiento.
//
// LAS CUATRO REGLAS
//
// 1. EL SIGNO SE EXIGE EN PALABRAS. Un «crédito» del banco es plata que ENTRA,
//    y en el libro eso es un DÉBITO a la cuenta de bancos. Invertirlo es el
//    error clásico y es silencioso. Así que una ENTRADA solo se casa con un
//    débito a la cuenta de bancos, y una SALIDA solo con un crédito.
//
// 2. UN MOVIMIENTO, UN EMPAREJAMIENTO. Una línea del extracto se casa con UNA
//    línea de comprobante, y esa línea no puede estar casada con otra. Dos
//    emparejamientos contra el mismo asiento cuentan el mismo movimiento dos
//    veces, que es lo que una conciliación existe para impedir.
//
// 3. SOLO LO QUE ESTÁ EN EL LIBRO. Un borrador no es un asiento: casarlo con
//    el banco diría que el libro registra algo que el libro no registra.
//
// 4. LA CUENTA Y LA MONEDA TIENEN QUE SER LAS MISMAS. Casar un movimiento en
//    dólares con un asiento en pesos es inventar una tasa de cambio.
//
// LO QUE NO HACE, Y ES A PROPÓSITO
//
// No crea asientos solo. Lo que el banco tiene y el libro no —un cobro de
// comisión, un impuesto financiero— se registra con un comprobante de diario
// como cualquier otra cosa, y recién entonces se puede casar. Un sistema que
// asienta solo lo que no entiende es un sistema que mete cifras al libro sin
// que nadie las haya decidido.

const db = require("../db/database");
const tenant = require("./tenantScope");

function fail(error, detail) { return { ok: false, error, detail }; }

function alcance(userId) {
  if (!userId) {
    return fail("USUARIO_REQUERIDO",
      "Conciliar es un acto con autor: cada emparejamiento queda con nombre.");
  }
  const s = tenant.scope({ id: userId });
  if (!s.ok) return fail(s.error, s.detail);
  if (s.crossOrg) {
    return fail("OPERADOR_DEBE_ELEGIR_EMPRESA",
      "Un operador que cruza empresas tiene que decir en qué libro concilia.");
  }
  return { ok: true, organizationId: s.organizationId };
}

// ─── Cuentas bancarias ──────────────────────────────────────────────────────

function cuentasBancarias(userId) {
  const a = alcance(userId);
  if (!a.ok) return a;
  return { ok: true, cuentas: db.prepare(`SELECT b.*, c.name AS gl_account_name
    FROM acc_bank_accounts b
    LEFT JOIN acc_accounts c ON c.code = b.gl_account_code
      AND c.organization_id = b.organization_id
    WHERE b.organization_id = ? ORDER BY b.code`).all(a.organizationId) };
}

function crearCuentaBancaria(b = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const code = String(b.code ?? "").trim();
  const name = String(b.name ?? "").trim();
  const bank = String(b.bank_name ?? "").trim();
  const gl = String(b.gl_account_code ?? "").trim();
  if (!code || !name || !bank) {
    return fail("DATOS_REQUERIDOS", "Código, nombre y banco son obligatorios.");
  }

  // La cuenta contable TIENE que existir, estar activa y ser imputable. Una
  // cuenta bancaria apuntando a un total de grupo haría que la conciliación
  // compare el extracto contra la suma de medio balance.
  const c = db.prepare(`SELECT * FROM acc_accounts
    WHERE organization_id = ? AND code = ?`).get(a.organizationId, gl);
  if (!c) {
    return fail("CUENTA_CONTABLE_AUSENTE",
      `La cuenta '${gl}' no está en el catálogo de esta empresa. Créela antes: ` +
      `una cuenta bancaria se concilia contra una cuenta del libro.`);
  }
  if (!c.active) return fail("CUENTA_CONTABLE_INACTIVA", `La cuenta '${gl}' está inactiva.`);
  if (!c.postable) {
    return fail("CUENTA_CONTABLE_NO_IMPUTABLE",
      `'${gl}' es un total de grupo. Apuntar ahí compararía el extracto contra ` +
      `la suma de varias cuentas.`);
  }

  // Dos cuentas bancarias contra la misma cuenta contable dejarían el saldo del
  // libro sin poder atribuirse a ninguna de las dos.
  const ya = db.prepare(`SELECT code FROM acc_bank_accounts
    WHERE organization_id = ? AND gl_account_code = ?`).get(a.organizationId, gl);
  if (ya) {
    return fail("CUENTA_CONTABLE_YA_USADA",
      `La cuenta '${gl}' ya la concilia la cuenta bancaria '${ya.code}'. Cada ` +
      `cuenta bancaria necesita la suya, o el saldo del libro no se puede ` +
      `atribuir a ninguna.`);
  }

  const dup = db.prepare(`SELECT 1 FROM acc_bank_accounts
    WHERE organization_id = ? AND code = ?`).get(a.organizationId, code);
  if (dup) return fail("CUENTA_BANCARIA_DUPLICADA", `Ya existe la cuenta bancaria '${code}'.`);

  // Solo los últimos cuatro dígitos. El número completo de una cuenta bancaria
  // no hace falta para conciliar y sí sirve para defraudar: guardarlo porque
  // «podría servir» es cómo se filtra.
  const last4 = String(b.account_last4 ?? "").replace(/\D/g, "").slice(-4) || null;

  const info = db.prepare(`INSERT INTO acc_bank_accounts
    (organization_id, code, name, bank_name, account_last4, currency,
     gl_account_code, created_by)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(a.organizationId, code, name, bank, last4,
         String(b.currency || c.currency || "COP").toUpperCase(), gl, userId);

  return { ok: true, id: info.lastInsertRowid, code, gl_account_code: gl };
}

// ─── Extractos ──────────────────────────────────────────────────────────────

function crearExtracto(b = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const cuenta = db.prepare(`SELECT * FROM acc_bank_accounts
    WHERE id = ? AND organization_id = ?`)
    .get(Number(b.bank_account_id), a.organizationId);
  if (!cuenta) return fail("CUENTA_BANCARIA_NO_ENCONTRADA",
    "Esa cuenta bancaria no es de esta empresa o no existe.");

  const desde = String(b.period_from ?? "").trim();
  const hasta = String(b.period_to ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) {
    return fail("PERIODO_INVALIDO", "Las fechas del extracto van como AAAA-MM-DD.");
  }
  if (hasta < desde) return fail("PERIODO_INVERTIDO", "La fecha final es anterior a la inicial.");

  const op = enteroDe(b.opening_minor, b.opening);
  const cl = enteroDe(b.closing_minor, b.closing);
  if (op === null || cl === null) {
    return fail("SALDOS_REQUERIDOS",
      "El saldo inicial y el final son DEL EXTRACTO: conciliar es explicar la " +
      "diferencia contra el libro, así que calcularlos haría que siempre cuadre.");
  }

  const dup = db.prepare(`SELECT id FROM acc_bank_statements
    WHERE organization_id = ? AND bank_account_id = ? AND period_from = ? AND period_to = ?`)
    .get(a.organizationId, cuenta.id, desde, hasta);
  if (dup) {
    return fail("EXTRACTO_DUPLICADO",
      `Ya hay un extracto de esa cuenta para ese período (número ${dup.id}). ` +
      `Cargarlo dos veces duplicaría cada movimiento.`);
  }

  const lineas = Array.isArray(b.lines) ? b.lines : [];
  const problemas = [];
  lineas.forEach((l, i) => {
    const n = i + 1;
    if (l.direction !== "ENTRADA" && l.direction !== "SALIDA") {
      problemas.push({ linea: n, error: "DIRECCION_REQUERIDA",
        detalle: "Cada movimiento dice ENTRADA o SALIDA en palabras. Un importe " +
                 "con signo deja pasar el error de invertirlo, y ese error es " +
                 "silencioso." });
    }
    const m = enteroDe(l.amount_minor, l.amount);
    if (m === null || m <= 0) {
      problemas.push({ linea: n, error: "IMPORTE_INVALIDO",
        detalle: "El importe va positivo; el sentido lo dice `direction`." });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(l.value_date ?? ""))) {
      problemas.push({ linea: n, error: "FECHA_INVALIDA", detalle: "Fecha como AAAA-MM-DD." });
    }
    if (!String(l.description ?? "").trim()) {
      problemas.push({ linea: n, error: "DESCRIPCION_REQUERIDA",
        detalle: "Sin descripción, una línea sin emparejar no se puede investigar." });
    }
  });
  if (problemas.length) {
    return { ok: false, error: "LINEAS_INVALIDAS",
      detail: "El extracto tiene líneas que no se pueden interpretar.", problemas };
  }

  const tx = db.transaction(() => {
    const info = db.prepare(`INSERT INTO acc_bank_statements
      (organization_id, bank_account_id, period_from, period_to, opening_minor,
       closing_minor, currency, created_by)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run(a.organizationId, cuenta.id, desde, hasta, op, cl, cuenta.currency, userId);
    const ins = db.prepare(`INSERT INTO acc_bank_lines
      (statement_id, line_no, value_date, description, reference, direction, amount_minor)
      VALUES (?,?,?,?,?,?,?)`);
    lineas.forEach((l, i) => {
      ins.run(info.lastInsertRowid, i + 1, l.value_date,
              String(l.description).trim(), l.reference || null, l.direction,
              enteroDe(l.amount_minor, l.amount));
    });
    return info.lastInsertRowid;
  });

  const id = tx();
  return { ok: true, id, lineas: lineas.length };
}

// Acepta el importe en unidades menores o en decimal. Devuelve entero o null.
function enteroDe(menores, decimal) {
  if (menores !== undefined && menores !== null && menores !== "") {
    const n = Number(menores);
    return Number.isInteger(n) ? n : null;
  }
  if (decimal === undefined || decimal === null || decimal === "") return null;
  const t = String(decimal).replace(/\./g, "").replace(",", ".").trim();
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

function extractos(userId, bankAccountId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const filas = db.prepare(`SELECT s.*, b.code AS bank_code, b.name AS bank_account_name,
      (SELECT COUNT(*) FROM acc_bank_lines l WHERE l.statement_id = s.id) AS lineas,
      (SELECT COUNT(*) FROM acc_bank_lines l WHERE l.statement_id = s.id
         AND l.matched_line_id IS NOT NULL) AS emparejadas
    FROM acc_bank_statements s
    JOIN acc_bank_accounts b ON b.id = s.bank_account_id
    WHERE s.organization_id = ? ${bankAccountId ? "AND s.bank_account_id = ?" : ""}
    ORDER BY s.period_to DESC, s.id DESC`)
    .all(...(bankAccountId ? [a.organizationId, Number(bankAccountId)] : [a.organizationId]));
  return { ok: true, extractos: filas };
}

// ─── El emparejamiento ──────────────────────────────────────────────────────

// Los asientos de la cuenta de bancos que todavía no están casados, dentro del
// período del extracto más un margen: un movimiento del 31 puede aparecer en el
// extracto del 1, y exigir la misma fecha dejaría sin emparejar lo que sí
// corresponde.
function candidatos(statementId, userId = null, { margenDias = 5 } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const s = db.prepare(`SELECT s.*, b.gl_account_code, b.currency AS bank_currency
    FROM acc_bank_statements s JOIN acc_bank_accounts b ON b.id = s.bank_account_id
    WHERE s.id = ? AND s.organization_id = ?`).get(Number(statementId), a.organizationId);
  if (!s) return fail("NO_ENCONTRADO", "Ese extracto no es de esta empresa o no existe.");

  const desde = corrido(s.period_from, -margenDias);
  const hasta = corrido(s.period_to, margenDias);

  const filas = db.prepare(`SELECT l.id, l.debit_minor, l.credit_minor, l.notes,
      v.voucher_code, v.voucher_date, v.description, v.currency
    FROM acc_voucher_lines l
    JOIN acc_vouchers v ON v.id = l.voucher_id
    WHERE v.organization_id = ? AND v.status = 'CONTABILIZADO'
      AND l.account_code = ?
      AND v.voucher_date BETWEEN ? AND ?
      AND l.id NOT IN (SELECT matched_line_id FROM acc_bank_lines
                        WHERE matched_line_id IS NOT NULL)
    ORDER BY v.voucher_date, v.id`)
    .all(a.organizationId, s.gl_account_code, desde, hasta);

  return { ok: true, candidatos: filas, gl_account_code: s.gl_account_code,
           margen_dias: margenDias };
}

function corrido(ymd, dias) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function emparejar({ bank_line_id, voucher_line_id }, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const bl = db.prepare(`SELECT l.*, s.status AS statement_status, s.organization_id,
      s.currency AS statement_currency, b.gl_account_code
    FROM acc_bank_lines l
    JOIN acc_bank_statements s ON s.id = l.statement_id
    JOIN acc_bank_accounts b ON b.id = s.bank_account_id
    WHERE l.id = ? AND s.organization_id = ?`)
    .get(Number(bank_line_id), a.organizationId);
  if (!bl) return fail("LINEA_NO_ENCONTRADA",
    "Esa línea de extracto no es de esta empresa o no existe.");
  if (bl.statement_status === "CONCILIADO") {
    return fail("EXTRACTO_CONCILIADO",
      "Ese extracto ya se cerró. Cambiar un emparejamiento después de cerrar " +
      "cambia una conciliación que ya se firmó: reábralo con motivo.");
  }
  if (bl.matched_line_id) {
    return fail("LINEA_YA_EMPAREJADA",
      "Esa línea del extracto ya está emparejada. Deshaga el emparejamiento " +
      "primero, con motivo.");
  }

  const vl = db.prepare(`SELECT l.*, v.status, v.currency, v.voucher_code, v.organization_id
    FROM acc_voucher_lines l JOIN acc_vouchers v ON v.id = l.voucher_id
    WHERE l.id = ? AND v.organization_id = ?`)
    .get(Number(voucher_line_id), a.organizationId);
  if (!vl) return fail("ASIENTO_NO_ENCONTRADO",
    "Esa línea de comprobante no es de esta empresa o no existe.");

  // Regla 3 · solo lo que está en el libro.
  if (vl.status !== "CONTABILIZADO") {
    return fail("ASIENTO_NO_CONTABILIZADO",
      "Un borrador no es un asiento: casarlo con el banco diría que el libro " +
      "registra algo que el libro no registra.");
  }

  // La cuenta tiene que ser la de bancos. Casar el extracto contra cualquier
  // otra cuenta hace que el saldo conciliado no sea el de la cuenta bancaria.
  if (vl.account_code !== bl.gl_account_code) {
    return fail("CUENTA_DISTINTA",
      `Esa línea mueve la cuenta '${vl.account_code}' y esta cuenta bancaria se ` +
      `concilia contra '${bl.gl_account_code}'.`);
  }

  // Regla 4 · la moneda.
  if (String(vl.currency).toUpperCase() !== String(bl.statement_currency).toUpperCase()) {
    return fail("MONEDA_DISTINTA",
      `El extracto está en ${bl.statement_currency} y el asiento en ${vl.currency}: ` +
      `casarlos inventaría una tasa de cambio.`);
  }

  // ─── Regla 1 · EL SIGNO ───────────────────────────────────────────────────
  //
  // Lo que entra al banco es un DÉBITO a la cuenta de bancos. Invertirlo es el
  // error clásico de la conciliación y no se nota: los dos lados tienen
  // números.
  const esperado = bl.direction === "ENTRADA" ? "debit" : "credit";
  const tiene = vl.debit_minor > 0 ? "debit" : "credit";
  if (esperado !== tiene) {
    return fail("SENTIDO_INVERTIDO",
      bl.direction === "ENTRADA"
        ? "El banco dice que esa plata ENTRÓ, y el asiento la saca de la cuenta " +
          "de bancos. Lo que entra al banco es un DÉBITO a bancos."
        : "El banco dice que esa plata SALIÓ, y el asiento la mete a la cuenta " +
          "de bancos. Lo que sale del banco es un CRÉDITO a bancos.");
  }

  const importeAsiento = vl.debit_minor > 0 ? vl.debit_minor : vl.credit_minor;
  if (importeAsiento !== bl.amount_minor) {
    return fail("IMPORTE_DISTINTO",
      `El extracto dice ${bl.amount_minor} y el asiento ${importeAsiento} (en ` +
      `unidades menores). Un emparejamiento por importe distinto esconde la ` +
      `diferencia en vez de explicarla: si la diferencia es real, regístrela.`);
  }

  // Regla 2 · un movimiento, un emparejamiento. El índice único lo garantiza
  // en la base; acá se comprueba para poder decir CON QUIÉN está casado.
  // El filtro de empresa va acá dentro aunque la línea ya se leyó acotada: lo
  // pidió la detectora y tiene razón. Y acá importa más de lo habitual —si la
  // consulta cruzara empresas, diría «ya está emparejado» señalando un extracto
  // de otra empresa, y quien lo lea no podría ni verlo para resolverlo—.
  const otra = db.prepare(`SELECT l.line_no, s.id AS statement_id
    FROM acc_bank_lines l JOIN acc_bank_statements s ON s.id = l.statement_id
    WHERE l.matched_line_id = ? AND s.organization_id = ?`)
    .get(vl.id, a.organizationId);
  if (otra) {
    return fail("ASIENTO_YA_EMPAREJADO",
      `Ese asiento ya está emparejado con la línea ${otra.line_no} del extracto ` +
      `${otra.statement_id}. Dos emparejamientos contra el mismo asiento cuentan ` +
      `el mismo movimiento dos veces.`);
  }

  db.prepare(`UPDATE acc_bank_lines SET matched_line_id = ?, matched_by = ?,
    matched_at = datetime('now'), unmatch_reason = NULL
    WHERE id = ? AND statement_id IN (SELECT id FROM acc_bank_statements
                                       WHERE organization_id = ?)`)
    .run(vl.id, userId, bl.id, a.organizationId);

  return { ok: true, bank_line_id: bl.id, voucher_line_id: vl.id,
           voucher_code: vl.voucher_code };
}

function desemparejar(bankLineId, { reason } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const motivo = String(reason ?? "").trim();
  if (motivo.length < 5) {
    return fail("MOTIVO_REQUERIDO",
      "Deshacer un emparejamiento exige motivo: alguien ya dio ese movimiento " +
      "por explicado.");
  }
  const bl = db.prepare(`SELECT l.*, s.status AS statement_status
    FROM acc_bank_lines l JOIN acc_bank_statements s ON s.id = l.statement_id
    WHERE l.id = ? AND s.organization_id = ?`).get(Number(bankLineId), a.organizationId);
  if (!bl) return fail("LINEA_NO_ENCONTRADA", "Esa línea no es de esta empresa o no existe.");
  if (bl.statement_status === "CONCILIADO") {
    return fail("EXTRACTO_CONCILIADO", "Ese extracto ya se cerró.");
  }
  if (!bl.matched_line_id) return fail("NO_EMPAREJADA", "Esa línea no está emparejada.");

  db.prepare(`UPDATE acc_bank_lines SET matched_line_id = NULL, matched_by = ?,
    matched_at = datetime('now'), unmatch_reason = ?
    WHERE id = ? AND statement_id IN (SELECT id FROM acc_bank_statements
                                       WHERE organization_id = ?)`)
    .run(userId, motivo, bl.id, a.organizationId);
  return { ok: true, bank_line_id: bl.id };
}

// ─── El estado de la conciliación ───────────────────────────────────────────
//
// Lo que esto tiene que decir no es «cuadra o no cuadra»: es DÓNDE está la
// diferencia. Tres montones, y cada uno significa algo distinto:
//
//   · del banco sin asiento  → alguien movió plata y el libro no lo sabe
//   · del libro sin extracto → un cheque que no se cobró, o un asiento inventado
//   · la diferencia de saldo → lo que falta por explicar
function estado(statementId, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const s = db.prepare(`SELECT s.*, b.gl_account_code, b.code AS bank_code,
      b.name AS bank_account_name
    FROM acc_bank_statements s JOIN acc_bank_accounts b ON b.id = s.bank_account_id
    WHERE s.id = ? AND s.organization_id = ?`).get(Number(statementId), a.organizationId);
  if (!s) return fail("NO_ENCONTRADO", "Ese extracto no es de esta empresa o no existe.");

  const lineas = db.prepare(`SELECT l.*, v.voucher_code, v.voucher_date
    FROM acc_bank_lines l
    LEFT JOIN acc_voucher_lines vl ON vl.id = l.matched_line_id
    LEFT JOIN acc_vouchers v ON v.id = vl.voucher_id
      AND v.organization_id = ?
    WHERE l.statement_id = ? ORDER BY l.line_no`).all(a.organizationId, s.id);

  // El saldo del libro, SOLO contabilizado, a dos cortes: el día anterior al
  // inicio del período y la fecha de cierre. Hacen falta los dos, por el
  // arrastre que se explica más abajo.
  const saldoLibroA = (hasta) => db.prepare(`SELECT
      COALESCE(SUM(l.debit_minor),0) - COALESCE(SUM(l.credit_minor),0) AS saldo
    FROM acc_voucher_lines l JOIN acc_vouchers v ON v.id = l.voucher_id
    WHERE v.organization_id = ? AND v.status = 'CONTABILIZADO'
      AND l.account_code = ? AND v.voucher_date <= ?`)
    .get(a.organizationId, s.gl_account_code, hasta).saldo;

  const libro = saldoLibroA(s.period_to);
  const libroInicial = saldoLibroA(corrido(s.period_from, -1));

  const sinAsiento = lineas.filter(l => !l.matched_line_id);

  // Asientos del libro en el período que ningún extracto explica.
  const sinExtracto = db.prepare(`SELECT l.id, l.debit_minor, l.credit_minor,
      v.voucher_code, v.voucher_date, v.description
    FROM acc_voucher_lines l JOIN acc_vouchers v ON v.id = l.voucher_id
    WHERE v.organization_id = ? AND v.status = 'CONTABILIZADO'
      AND l.account_code = ? AND v.voucher_date BETWEEN ? AND ?
      AND l.id NOT IN (SELECT matched_line_id FROM acc_bank_lines
                        WHERE matched_line_id IS NOT NULL)
    ORDER BY v.voucher_date`)
    .all(a.organizationId, s.gl_account_code, s.period_from, s.period_to);

  const diferencia = s.closing_minor - libro;

  // Lo que los dos montones explican de esa diferencia. Si lo explican entero,
  // la conciliación está completa aunque el saldo no coincida —y es lo normal:
  // un cheque sin cobrar hace que no coincidan y la conciliación es correcta—.
  const delBanco = sinAsiento.reduce((t, l) =>
    t + (l.direction === "ENTRADA" ? l.amount_minor : -l.amount_minor), 0);
  const delLibro = sinExtracto.reduce((t, l) =>
    t + (l.debit_minor - l.credit_minor), 0);
  // ─── EL ARRASTRE, y por qué tiene que ser su propio montón ───────────────
  //
  // La identidad de una conciliación no es «extracto menos libro igual a lo no
  // emparejado». Es:
  //
  //   (saldo banco final − saldo libro final)
  //     − (saldo banco inicial − saldo libro inicial)      ← EL ARRASTRE
  //     = movimientos del banco sin asiento − asientos sin movimiento
  //
  // Mi primera versión omitía el arrastre, y entonces TODO lo anterior al
  // período aparecía como «sin explicar»: una conciliación de enero salía
  // descuadrada por lo que había pasado en diciembre. La prueba del cobro de
  // comisión lo destapó con una cifra absurda, no con un error.
  //
  // Y el arrastre no se esconde dentro de la cuenta: si el saldo inicial del
  // extracto no coincide con el libro al arrancar, ESO ES UN HALLAZGO —el
  // período anterior no se conció o quedó mal—, y tiene que decirse por su
  // nombre en vez de disolverse en el total.
  const arrastre = s.opening_minor - libroInicial;
  const sinExplicar = diferencia - arrastre - delBanco + delLibro;

  return { ok: true,
    extracto: s,
    lineas,
    saldo_libro: libro,
    saldo_extracto: s.closing_minor,
    diferencia,
    del_banco_sin_asiento: sinAsiento,
    del_libro_sin_extracto: sinExtracto,
    saldo_libro_inicial: libroInicial,
    saldo_extracto_inicial: s.opening_minor,
    arrastre,
    explicado_por_el_banco: delBanco,
    explicado_por_el_libro: delLibro,
    sin_explicar: sinExplicar,
    // ─── QUÉ ES «COMPLETA», Y ES MÁS FINO QUE «CUADRA» ──────────────────────
    //
    // Que la identidad cierre NO quiere decir que el trabajo esté hecho. Los
    // dos montones no valen lo mismo:
    //
    //   · un movimiento del BANCO sin asiento es plata que se movió y el libro
    //     no lo sabe. Eso NO se «explica»: se REGISTRA. Dejarlo así y cerrar
    //     sería declarar conciliado un cobro que nadie contabilizó.
    //
    //   · un asiento sin movimiento en el extracto es una partida en tránsito
    //     —el cheque que no se cobró—. Es legítimo, es la razón normal por la
    //     que los saldos no coinciden, y la conciliación se cierra con él.
    //
    // La primera versión de esto medía solo la identidad, y con eso el cobro de
    // comisión del extracto habría pasado como «explicado» sin que nadie lo
    // asentara. Lo destapó la prueba del cierre.
    completa: sinExplicar === 0 && arrastre === 0 && sinAsiento.length === 0,
    partidas_en_transito: sinExtracto.length,
    // El aviso nombra el montón, no solo la cifra: «faltan 240.000» obliga a
    // buscar; «hay 3 movimientos del banco sin asiento» dice dónde mirar.
    aviso: sinExplicar === 0 ? null :
      `Quedan ${sinExplicar} (unidades menores) sin explicar. Hay ` +
      `${sinAsiento.length} movimiento(s) del banco sin asiento y ` +
      `${sinExtracto.length} asiento(s) sin movimiento en el extracto: revise ` +
      `esos antes de dar la conciliación por buena.`,
    // El arrastre se avisa APARTE, porque no se arregla emparejando nada: el
    // saldo inicial del extracto no coincide con el libro, y eso quiere decir
    // que el período anterior no quedó conciliado.
    aviso_arrastre: arrastre === 0 ? null :
      `El saldo inicial del extracto (${s.opening_minor}) no coincide con el del ` +
      `libro al arrancar el período (${libroInicial}): hay un arrastre de ` +
      `${arrastre}. Esto no se resuelve emparejando movimientos de este ` +
      `extracto —viene de antes—: concilie el período anterior.`,
  };
}

// Cerrar la conciliación. Solo si no queda nada sin explicar: cerrar con
// diferencia es firmar que la plata cuadra cuando no se sabe.
function cerrar(statementId, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const e = estado(statementId, userId);
  if (!e.ok) return e;
  if (e.extracto.status === "CONCILIADO") {
    return fail("YA_CONCILIADO", "Ese extracto ya está conciliado.");
  }
  if (!e.completa) {
    const porQue = e.del_banco_sin_asiento.length
      ? `Hay ${e.del_banco_sin_asiento.length} movimiento(s) del banco SIN ASIENTO: ` +
        `es plata que se movió y el libro no lo sabe. Eso no se explica, se ` +
        `registra con un comprobante y después se empareja.`
      : (e.aviso_arrastre || e.aviso);
    return { ok: false, error: "QUEDA_SIN_EXPLICAR",
      detail: porQue + " Cerrar así sería firmar que la plata cuadra cuando no " +
              "se sabe.",
      sin_explicar: e.sin_explicar,
      del_banco_sin_asiento: e.del_banco_sin_asiento.length,
      del_libro_sin_extracto: e.del_libro_sin_extracto.length };
  }
  db.prepare(`UPDATE acc_bank_statements SET status='CONCILIADO', closed_by=?,
    closed_at=datetime('now') WHERE id = ? AND organization_id = ?`)
    .run(userId, e.extracto.id, a.organizationId);
  return { ok: true, id: e.extracto.id, status: "CONCILIADO" };
}

module.exports = {
  cuentasBancarias, crearCuentaBancaria,
  crearExtracto, extractos,
  candidatos, emparejar, desemparejar,
  estado, cerrar,
};
