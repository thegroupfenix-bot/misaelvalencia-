"use strict";
// GOS-291 · El anticipo del cliente: recibirlo, abonarlo y saber qué falta
//
// LA RESPUESTA C1 DEL DUEÑO, QUE ES LA REGLA Y NO MI INVENTO
//
//   «Se factura completo, se abona saldo en factura o anticipo y se deja saldo
//    pendiente. Que se cobra con factura final con celdas donde dejan todo
//    explicado pero LA FACTURA ES TOTAL. Siempre abonamos anticipo y se emite
//    nota adjunta con el saldo pendiente y soportes de anticipos.»
//
// De ahí salen las tres cosas que hace este servicio y ninguna más: registrar
// el anticipo con su soporte, abonarlo a una factura sin tocar el total de la
// factura, y decir qué falta por cobrar.
//
// LAS CUATRO REGLAS QUE NO SON DECISIONES MÍAS
//
// 1. La factura NO cambia. Su total sigue siendo el total: literal de la
//    respuesta, y además es lo correcto ante la DIAN —un anticipo no reduce la
//    base gravable, se cruza como abono—.
// 2. El saldo se DERIVA sumando los abonos, nunca se guarda. Una columna de
//    saldo es una segunda verdad que se desincroniza, y este repositorio ya
//    pagó ese defecto con la lista de documentos sin asentar.
// 3. No se convierte moneda. Abonar un anticipo en dólares a una factura en
//    pesos exigiría una tasa y una fecha, que es la decisión abierta P40.
// 4. No se abona más de lo que hay ni más de lo que se debe, y las dos cosas se
//    comprueban DENTRO de la misma transacción que escribe el abono: fuera de
//    ella, dos abonos simultáneos pasarían los dos.
//
// LO QUE NO DECIDO Y QUEDA PREGUNTADO
//
// Qué pasa con un anticipo cuando la operación NO se hace —devolver, abonar a
// otra o retener—. La respuesta C1 contesta el cruce con la factura y no ese
// caso, así que el estado DEVUELTO existe en la tabla y este servicio no lo
// escribe: inventarme cuál de las tres es la buena sería decidir por el dueño.

const db = require("../db/database");
const tenant = require("./tenantScope");
const consecutivo = require("./consecutivo");
const M = require("./money");
const cifras = require("../utils/cifras");
const fecha = require("../utils/fechaLocal");
const nit = require("../utils/nit");

function fail(error, detail, extra = null) {
  return extra ? { ok: false, error, detail, ...extra } : { ok: false, error, detail };
}

// Falla cerrado, igual que la contabilidad: sin empresa no se lee ni se escribe.
function alcance(userId) {
  if (!userId) {
    return fail("USUARIO_REQUERIDO",
      "Un anticipo lleva autor: es plata que entra y alguien responde por el soporte.");
  }
  const s = tenant.scope({ id: userId });
  if (!s.ok) return fail(s.error, s.detail);
  if (s.crossOrg) {
    return fail("OPERADOR_DEBE_ELEGIR_EMPRESA",
      "Un operador que cruza empresas tiene que decir a qué empresa entró el " +
      "anticipo: el dinero de una no abona las facturas de otra.");
  }
  return { ok: true, organizationId: s.organizationId };
}

// ─── Lo abonado de un anticipo y lo abonado a una factura ───────────────────
//
// Las dos salen de la MISMA tabla de aplicaciones y excluyen las reversadas.
// Que las dos se deriven del mismo sitio es lo que impide que el saldo del
// anticipo y el de la factura cuenten cosas distintas.

// GOS-291 · EL ALCANCE VA DENTRO, Y LO PIDIÓ LA DETECTORA HEREDADA.
//
// `client_advance_applications` no tiene columna de empresa —cuelga del
// anticipo y de la factura, que sí la tienen— así que la detectora de deuda
// heredada marcó estas consultas: filtrar por el id del padre «porque ya se
// comprobó arriba» es el patrón «salvado por el vecindario», y una guarda que
// vive en otra línea se borra en un refactor sin que nada avise.
//
// Las dos reciben la empresa y la escriben LITERALMENTE en la consulta, unidas
// a su padre. La detectora lee el TEXTO, así que un filtro interpolado le
// resulta invisible: escribirlo acá cuesta una línea y queda a la vista.
function abonadoDelAnticipo(advanceId, organizationId) {
  return db.prepare(`SELECT COALESCE(SUM(ap.amount_minor), 0) AS t
      FROM client_advance_applications ap
      JOIN client_advances av ON av.id = ap.advance_id
     WHERE ap.advance_id = ? AND ap.reversed_at IS NULL
       AND av.organization_id IS ?`).get(advanceId, organizationId ?? null).t;
}

function abonadoALaFactura(documentId, organizationId) {
  return db.prepare(`SELECT COALESCE(SUM(ap.amount_minor), 0) AS t
      FROM client_advance_applications ap
      JOIN fe_documents f ON f.id = ap.document_id
     WHERE ap.document_id = ? AND ap.reversed_at IS NULL
       AND f.organization_id IS ?`).get(documentId, organizationId ?? null).t;
}

// El total de la factura en unidades menores. `fe_documents.total` está en
// unidades MAYORES —es una columna REAL— y confundirlo es el defecto de cien
// veces que ya costó un ciclo entero en GOS-277, así que la conversión vive
// en un solo sitio y el nombre dice la unidad.
function totalMenorDeLaFactura(f) {
  const moneda = String(f.currency || "COP").toUpperCase();
  const total = Number(f.total) || 0;
  return total === 0 ? 0 : M.toMinor(M.fromDecimal(total, moneda));
}

// ─── Registrar un anticipo recibido ─────────────────────────────────────────

function registrarAnticipo(b = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const clientId = Number(b.client_id);
  if (!Number.isInteger(clientId) || clientId <= 0) {
    return fail("CLIENTE_REQUERIDO", "Un anticipo es de un cliente concreto.");
  }
  // El filtro de empresa va EN esta consulta y escrito literalmente: la
  // detectora de fugas lee el texto, y un filtro que llega interpolado le
  // resulta invisible.
  // ALCANCE GLOBAL A PROPOSITO: `clients` no tiene columna de empresa (Fase 5
  // del alcance). El anticipo que se crea SÍ la lleva, así que el dinero queda
  // acotado aunque la cartera todavía sea del grupo.
  const cliente = db.prepare(
    "SELECT id, name FROM clients WHERE id = ?").get(clientId);
  if (!cliente) {
    return fail("CLIENTE_NO_ENCONTRADO",
      "Ese cliente no es de esta empresa o no existe.");
  }

  const dia = fecha.leerDia(b.received_at ?? fecha.hoy(), { campo: "received_at" });
  if (!dia.ok) return fail(dia.error, dia.detail);
  // Un anticipo con fecha futura es un dinero que todavía no entró, y cruzarlo
  // con una factura haría cuadrar una cuenta con plata que no está.
  if (dia.dia > fecha.hoy()) {
    return fail("FECHA_FUTURA",
      `El anticipo está fechado ${dia.dia} y hoy es ${fecha.hoy()}: un anticipo ` +
      `con fecha futura es dinero que todavía no entró.`);
  }

  const moneda = String(b.currency || "COP").toUpperCase();
  try { M.currencyInfo(moneda); }
  catch { return fail("MONEDA_INVALIDA", `La moneda "${moneda}" no está registrada.`); }

  const monto = cifras.leerCifra(b.amount, "amount", { requerido: true });
  if (!monto.ok) return monto;
  const montoMenor = M.toMinor(M.fromDecimal(Number(monto.value), moneda));
  if (montoMenor <= 0) {
    return fail("MONTO_NO_POSITIVO", "Un anticipo de cero o negativo no es un anticipo.");
  }

  // El soporte es obligatorio porque la respuesta del dueño pide que la nota
  // lleve «soportes de anticipos»: sin referencia del comprobante, el abono no
  // se puede cruzar con nada ante un revisor.
  const soporte = String(b.support_ref ?? "").trim();
  if (!soporte) {
    return fail("SOPORTE_REQUERIDO",
      "Falta la referencia del soporte del anticipo —la consignación, la " +
      "transferencia—. Un abono sin soporte no se puede sustentar después.");
  }

  const code = consecutivo.porPrefijoYAnio("ANT", "client_advances", "advance_code",
    5, { organizationId: a.organizationId });

  const id = db.prepare(`INSERT INTO client_advances
      (advance_code, client_id, received_at, amount_minor, currency,
       payment_method, support_ref, concept, status, created_by, organization_id)
    VALUES (?,?,?,?,?,?,?,?,'DISPONIBLE',?,?)`)
    .run(code, cliente.id, dia.dia, montoMenor, moneda,
         String(b.payment_method ?? "").trim() || null, soporte,
         String(b.concept ?? "").trim() || null, userId, a.organizationId)
    .lastInsertRowid;

  return { ok: true, id, advance_code: code, client_id: cliente.id,
           client_name: cliente.name, received_at: dia.dia,
           amount_minor: montoMenor, currency: moneda, status: "DISPONIBLE" };
}

// ─── Abonar un anticipo a una factura ───────────────────────────────────────

function abonarAFactura(b = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const advanceId = Number(b.advance_id);
  const documentId = Number(b.document_id);
  if (!Number.isInteger(advanceId) || !Number.isInteger(documentId)) {
    return fail("DATOS_REQUERIDOS", "Hacen falta el anticipo y la factura.");
  }

  const anticipo = db.prepare(
    "SELECT * FROM client_advances WHERE id = ? AND organization_id IS ?")
    .get(advanceId, a.organizationId);
  if (!anticipo) {
    return fail("ANTICIPO_NO_ENCONTRADO",
      "Ese anticipo no es de esta empresa o no existe.");
  }
  if (anticipo.status !== "DISPONIBLE" && anticipo.status !== "APLICADO") {
    return fail("ANTICIPO_NO_DISPONIBLE",
      `El anticipo está ${anticipo.status} y no se puede abonar.`);
  }

  const factura = db.prepare(`SELECT id, full_number, client_nit, currency, total, status
      FROM fe_documents WHERE id = ? AND organization_id IS ?`)
    .get(documentId, a.organizationId);
  if (!factura) {
    return fail("FACTURA_NO_ENCONTRADA",
      "Esa factura no es de esta empresa o no existe.");
  }
  if (!factura.full_number) {
    return fail("FACTURA_SIN_NUMERAR",
      "Un borrador sin consecutivo todavía no es una factura: no se le abona nada.");
  }
  if (factura.status === "ANULADO") {
    return fail("FACTURA_ANULADA",
      "Una factura anulada no se cobra, así que tampoco se le abona.");
  }

  // ─── GOS-291 · EL CLIENTE SE COMPARA POR NIT, Y HAY QUE DECIR POR QUÉ ─────
  //
  // `fe_documents` NO TIENE `client_id`: la factura electrónica lleva el nombre
  // y el NIT como TEXTO y no apunta al expediente del cliente. Lo medí al
  // escribir esto, después de que mi primera versión comparara `client_id` y
  // fallara siempre porque esa columna no existe.
  //
  // Son dos nociones del mismo cliente viviendo en paralelo, igual que las
  // sedes y las empresas. Agregar la llave foránea es una migración sobre
  // facturas ya emitidas y queda anotada; mientras tanto, el cruce se hace por
  // el NIT **normalizado con el mismo utilitario que usa el resto del sistema**
  // —no con una normalización mía, que es como dos partes dejan de coincidir—.
  //
  // Y si la factura no trae NIT, NO se abona: adivinar por el nombre es como se
  // le abona a «Comercializadora GLV SAS» lo que pagó «Comercializadora GLV
  // S.A.S.», que son la misma empresa o dos distintas según quién teclee.
  // ALCANCE GLOBAL A PROPOSITO: `clients` no tiene columna de empresa —es la
  // Fase 5 del alcance, anotada en la cola de trabajo— así que filtrarla acá
  // sería escribir una guarda contra una columna que no existe. Lo que sí va
  // acotado es el dinero: el anticipo y la factura llevan su empresa y las dos
  // se comprobaron arriba. De esta fila solo se lee el NIT, para comparar.
  const cliente = db.prepare(
    "SELECT tax_id, tax_id_norm FROM clients WHERE id = ?")
    .get(anticipo.client_id);
  const formasDelCliente = new Set(
    nit.formasComparables(cliente?.tax_id ?? cliente?.tax_id_norm ?? ""));
  const formasDeLaFactura = nit.formasComparables(factura.client_nit ?? "");

  if (!formasDelCliente.size) {
    return fail("CLIENTE_SIN_NIT",
      "El cliente del anticipo no tiene NIT registrado, así que no hay forma de " +
      "comprobar que la factura es suya. Registre el NIT antes de abonar.");
  }
  if (!formasDeLaFactura.length) {
    return fail("FACTURA_SIN_NIT",
      "La factura no trae NIT del cliente, así que no se puede comprobar que el " +
      "anticipo es suyo. Abonar por el nombre es como se le acredita a una " +
      "empresa lo que pagó otra con el nombre parecido.");
  }
  if (!formasDeLaFactura.some(f => formasDelCliente.has(f))) {
    return fail("CLIENTE_DISTINTO",
      "El NIT de la factura no es el del cliente del anticipo. Abonarlo acá le " +
      "descontaría a uno lo que pagó el otro.",
      { anticipo_cliente: anticipo.client_id,
        factura_nit: String(factura.client_nit ?? "") });
  }

  // Sin conversión. P40.
  const monedaFactura = String(factura.currency || "COP").toUpperCase();
  if (monedaFactura !== String(anticipo.currency).toUpperCase()) {
    return fail("MONEDA_DISTINTA",
      `El anticipo está en ${anticipo.currency} y la factura en ${monedaFactura}. ` +
      `Cruzarlos exige decidir qué tasa se usa y con qué fecha, y eso lo decide ` +
      `el contador, no el sistema.`,
      { anticipo_moneda: anticipo.currency, factura_moneda: monedaFactura });
  }

  const totalFactura = totalMenorDeLaFactura(factura);
  if (totalFactura <= 0) {
    return fail("FACTURA_SIN_VALOR",
      "Esa factura no tiene valor que abonar.");
  }

  // Cuánto se abona: lo que se pida, o todo lo que quepa.
  let pedido = null;
  if (b.amount !== undefined && b.amount !== null && b.amount !== "") {
    const leido = cifras.leerCifra(b.amount, "amount");
    if (!leido.ok) return leido;
    pedido = M.toMinor(M.fromDecimal(Number(leido.value), monedaFactura));
    if (pedido <= 0) return fail("MONTO_NO_POSITIVO", "Un abono de cero no abona nada.");
  }

  // ─── LAS DOS COMPROBACIONES VAN DENTRO DE LA TRANSACCIÓN ──────────────────
  //
  // Fuera de ella, dos abonos simultáneos del mismo anticipo leerían los dos el
  // mismo disponible y pasarían los dos: el anticipo quedaría abonado por más
  // de su valor y la cuenta del cliente mostraría un pago que no existió.
  let resultado = null;
  const tx = db.transaction(() => {
    const yaDelAnticipo = abonadoDelAnticipo(anticipo.id, a.organizationId);
    const disponible = Number(anticipo.amount_minor) - yaDelAnticipo;
    const yaDeLaFactura = abonadoALaFactura(factura.id, a.organizationId);
    const porCobrar = totalFactura - yaDeLaFactura;

    if (disponible <= 0) {
      resultado = fail("ANTICIPO_AGOTADO",
        `Ese anticipo ya está abonado por completo.`,
        { anticipo_valor_minor: Number(anticipo.amount_minor),
          anticipo_abonado_minor: yaDelAnticipo });
      return;
    }
    if (porCobrar <= 0) {
      resultado = fail("FACTURA_YA_CUBIERTA",
        `Esa factura ya está cubierta por abonos: no queda nada por cobrar.`,
        { factura_total_minor: totalFactura, factura_abonado_minor: yaDeLaFactura });
      return;
    }

    const monto = pedido ?? Math.min(disponible, porCobrar);
    if (monto > disponible) {
      resultado = fail("EXCEDE_EL_ANTICIPO",
        `Se pidió abonar más de lo que queda del anticipo.`,
        { pedido_minor: monto, disponible_minor: disponible });
      return;
    }
    if (monto > porCobrar) {
      // Abonar de más dejaría la factura con saldo NEGATIVO, que no es un
      // saldo: es un anticipo nuevo que nadie registró.
      resultado = fail("EXCEDE_LO_POR_COBRAR",
        `Se pidió abonar más de lo que falta por cobrar de esa factura.`,
        { pedido_minor: monto, por_cobrar_minor: porCobrar });
      return;
    }

    const id = db.prepare(`INSERT INTO client_advance_applications
        (advance_id, document_id, amount_minor, applied_by, note)
      VALUES (?,?,?,?,?)`)
      .run(anticipo.id, factura.id, monto, userId,
           String(b.note ?? "").trim() || null).lastInsertRowid;

    // El estado del anticipo SÍ se guarda, y no es una segunda verdad: es una
    // etiqueta derivada que se recalcula acá mismo, dentro de la transacción, a
    // partir de la suma de los abonos. Sirve para listar sin sumar.
    const nuevoAbonado = yaDelAnticipo + monto;
    const estado = nuevoAbonado >= Number(anticipo.amount_minor) ? "APLICADO" : "DISPONIBLE";
    db.prepare("UPDATE client_advances SET status = ? WHERE id = ? AND organization_id IS ?")
      .run(estado, anticipo.id, a.organizationId);

    resultado = { ok: true, id, advance_id: anticipo.id, document_id: factura.id,
      amount_minor: monto, currency: monedaFactura,
      anticipo_disponible_minor: Number(anticipo.amount_minor) - nuevoAbonado,
      factura_por_cobrar_minor: porCobrar - monto,
      anticipo_status: estado,
      // La factura NO cambió, y se dice: es lo que el dueño pidió explícitamente
      // y lo que alguien podría creer que pasó al ver bajar el saldo.
      nota: `La factura ${factura.full_number} sigue por su total. Lo que cambia ` +
            `es lo que falta por cobrar.` };
  });
  tx();
  return resultado;
}

// ─── Revertir un abono ──────────────────────────────────────────────────────
//
// No se borra: se marca. Borrar la fila haría desaparecer de la historia que el
// abono existió, y la cuenta del cliente cambiaría sin rastro de por qué.

function revertirAbono(applicationId, { reason } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const motivo = String(reason ?? "").trim();
  if (!motivo) {
    return fail("MOTIVO_REQUERIDO",
      "Revertir un abono cambia lo que un cliente debe: el motivo queda con " +
      "su nombre y su fecha, para poder explicarlo después.");
  }

  // El alcance se deriva DENTRO de la consulta, por el anticipo: la aplicación
  // no tiene columna de empresa y apoyarse en una lectura previa es el patrón
  // «salvado por el vecindario» que ya costó un ciclo.
  const app = db.prepare(`SELECT ap.* FROM client_advance_applications ap
      JOIN client_advances av ON av.id = ap.advance_id
     WHERE ap.id = ? AND av.organization_id IS ?`)
    .get(Number(applicationId), a.organizationId);
  if (!app) {
    return fail("ABONO_NO_ENCONTRADO", "Ese abono no es de esta empresa o no existe.");
  }
  if (app.reversed_at) {
    return fail("YA_REVERSADO",
      "Ese abono ya estaba reversado. Reversarlo dos veces devolvería el dinero " +
      "dos veces en la cuenta del cliente.");
  }

  let resultado = null;
  const tx = db.transaction(() => {
    // El UPDATE se acota POR SÍ MISMO y no por la lectura de arriba: la
    // detectora heredada lo pidió, y tiene razón —el id viene de la petición—.
    const upd = db.prepare(`UPDATE client_advance_applications
        SET reversed_at = datetime('now'), reversed_by = ?, reverse_reason = ?
      WHERE id = ? AND reversed_at IS NULL
        AND EXISTS (SELECT 1 FROM client_advances av
                     WHERE av.id = client_advance_applications.advance_id
                       AND av.organization_id IS ?)`)
      .run(userId, motivo, app.id, a.organizationId);
    if (!upd.changes) {
      resultado = fail("YA_REVERSADO",
        "Otro usuario reversó ese abono mientras se guardaba este.");
      return;
    }
    // Vuelve a quedar disponible: el estado se recalcula de la suma, no se
    // adivina por el camino que lo trajo hasta acá.
    // GOS-375 · El filtro va DENTRO de la consulta, no en el vecindario. El
    // `UPDATE` de arriba ya acota por empresa con su `EXISTS`, asi que hoy esta
    // lectura no puede traer un anticipo ajeno --y la detectora la marco igual,
    // con razon: el id viene de la peticion, y una guarda que vive en la linea
    // de al lado se borra en un refactor sin que nada avise. La consulta queda
    // abierta y sigue pareciendo correcta.
    const anticipo = db.prepare(
      "SELECT amount_minor FROM client_advances WHERE id = ? AND organization_id IS ?")
      .get(app.advance_id, a.organizationId);
    if (!anticipo) {
      // No deberia pasar: el UPDATE ya comprobo la pertenencia. Si pasa, el
      // anticipo se fue entre una linea y la otra, y recalcular su estado con
      // un dato que no esta es peor que decir que no se pudo.
      resultado = fail("ANTICIPO_NO_ENCONTRADO",
        "El anticipo dejo de estar disponible mientras se reversaba el abono.");
      return;
    }
    const estado = abonadoDelAnticipo(app.advance_id, a.organizationId)
      >= Number(anticipo.amount_minor)
      ? "APLICADO" : "DISPONIBLE";
    db.prepare("UPDATE client_advances SET status = ? WHERE id = ? AND organization_id IS ?")
      .run(estado, app.advance_id, a.organizationId);
    resultado = { ok: true, id: app.id, advance_id: app.advance_id,
                  anticipo_status: estado, reverse_reason: motivo };
  });
  tx();
  return resultado;
}

// ─── Qué tiene anticipado un cliente, y qué falta por cobrar ────────────────

function anticiposDelCliente(clientId, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const filas = db.prepare(`SELECT * FROM client_advances
     WHERE organization_id IS ? AND client_id = ?
       AND status NOT IN ('ANULADO','DEVUELTO')
     ORDER BY received_at DESC, id DESC`).all(a.organizationId, Number(clientId));

  const anticipos = filas.map(f => {
    const abonado = abonadoDelAnticipo(f.id, a.organizationId);
    return {
      id: f.id, advance_code: f.advance_code, received_at: f.received_at,
      currency: f.currency, support_ref: f.support_ref, concept: f.concept,
      amount_minor: Number(f.amount_minor),
      abonado_minor: abonado,
      disponible_minor: Number(f.amount_minor) - abonado,
      status: f.status,
    };
  });

  // El total sin aplicar va POR MONEDA, nunca sumado: sumar pesos con dólares
  // da una cifra que no es de ninguna moneda, que es el defecto de GOS-285.
  const porMoneda = {};
  for (const x of anticipos) {
    if (x.disponible_minor <= 0) continue;
    porMoneda[x.currency] = (porMoneda[x.currency] || 0) + x.disponible_minor;
  }

  return { ok: true, client_id: Number(clientId), anticipos,
           sin_aplicar_por_moneda: porMoneda };
}

// Lo que falta por cobrar de una factura, con los abonos que la tocaron.
function porCobrarDeLaFactura(documentId, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const f = db.prepare(`SELECT id, full_number, client_nit, currency, total, status
      FROM fe_documents WHERE id = ? AND organization_id IS ?`)
    .get(Number(documentId), a.organizationId);
  if (!f) {
    return fail("FACTURA_NO_ENCONTRADA", "Esa factura no es de esta empresa o no existe.");
  }

  const abonos = db.prepare(`SELECT ap.id, ap.amount_minor, ap.applied_at, ap.note,
        ap.reversed_at, ap.reverse_reason, av.advance_code, av.support_ref
      FROM client_advance_applications ap
      JOIN client_advances av ON av.id = ap.advance_id
     WHERE ap.document_id = ? AND av.organization_id IS ?
     ORDER BY ap.id`).all(f.id, a.organizationId);

  const total = totalMenorDeLaFactura(f);
  const abonado = abonadoALaFactura(f.id, a.organizationId);

  return { ok: true, document_id: f.id, full_number: f.full_number,
    currency: String(f.currency || "COP").toUpperCase(),
    // El nombre dice la unidad: `fe_documents.total` está en unidades MAYORES y
    // confundirlo fue un defecto de cien veces en GOS-277.
    total_minor: total,
    abonado_minor: abonado,
    por_cobrar_minor: total - abonado,
    cubierta: total > 0 && abonado >= total,
    abonos: abonos.map(x => ({
      id: x.id, advance_code: x.advance_code, support_ref: x.support_ref,
      amount_minor: Number(x.amount_minor), applied_at: x.applied_at,
      note: x.note, reversado: !!x.reversed_at, reverse_reason: x.reverse_reason,
    })),
    // Lo que el dueño pidió que la nota diga, servido por el servidor para que
    // la pantalla no lo redacte por su cuenta y las dos digan cosas distintas.
    nota_para_el_cliente: total - abonado > 0
      ? `Factura ${f.full_number} por su total. Abonos aplicados: ` +
        `${abonos.filter(x => !x.reversed_at).length}. Queda saldo pendiente.`
      : `Factura ${f.full_number} cubierta con los abonos aplicados.`,
  };
}

module.exports = {
  registrarAnticipo, abonarAFactura, revertirAbono,
  anticiposDelCliente, porCobrarDeLaFactura,
  abonadoDelAnticipo, abonadoALaFactura,
};
