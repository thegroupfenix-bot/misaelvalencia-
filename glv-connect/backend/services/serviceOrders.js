"use strict";
// GOS-67 · Órdenes de servicio.
//
// El motivo largo está en `db/schema/serviceOrders.js`. Lo que importa acá son
// tres decisiones:
//
//   1. EL TOTAL LO CALCULA EL SERVIDOR, SIEMPRE.
//      Nunca se guarda un total que venga del formulario. Es la lección de la
//      captura cruzada: un total enviado por el cliente es un total que alguien
//      puede cambiar sin cambiar el precio ni la cantidad, y entonces el
//      documento dice una cifra que sus propias líneas no sostienen.
//
//   2. LA APROBACIÓN VA POR EL MOTOR DE AUTORIDAD QUE YA EXISTE.
//      `authority.createRequest` con la cadena GASTO ya compara el monto contra
//      el techo de cada autoridad y, si no hay nadie que pueda responder, lo
//      dice en vez de dejar la solicitud muriendo de silencio. Inventar acá un
//      umbral —«más de un millón va a dirección»— sería inventar una regla del
//      negocio y además una octava copia de algo que ya está resuelto.
//
//   3. UNA ORDEN APROBADA NO SE EDITA.
//      Es la clase de los defectos 53, 54 y 56: escrituras sobre algo cerrado.
//      Lo que SÍ se puede es registrar que lo prestado difirió de lo
//      contratado, que es otra cosa y queda aparte.

const db = require("../db/database");
const M = require("./money");
const fecha = require("../utils/fechaLocal");
const cifras = require("../utils/cifras");
const listas = require("../utils/listas");
const nit = require("../utils/nit");
const tenant = require("./tenantScope");
const consecutivo = require("./consecutivo");
const authority = require("./authority");

// Cómo se cobra un servicio. Cerrada a propósito: de la base depende el total,
// así que una base inventada daría un compromiso de pago sin sentido.
const BASES = ["HORA", "TONELADA", "TURNO", "VIAJE", "UNIDAD", "FIJO"];

// FIJO es la única base que no lleva cantidad: es un precio por el servicio
// completo. Las demás multiplican.
const SIN_CANTIDAD = new Set(["FIJO"]);

const ESTADOS = {
  BORRADOR:   ["EN_APROBACION", "ANULADA"],
  EN_APROBACION: ["APROBADA", "RECHAZADA", "ANULADA"],
  RECHAZADA:  ["BORRADOR", "ANULADA"],
  APROBADA:   ["PRESTADA", "ANULADA"],
  // PRESTADA es «el servicio se prestó y alguien lo aceptó». De ahí solo se
  // sale anulando, y anular una orden ya aceptada exige motivo.
  PRESTADA:   ["ANULADA"],
  ANULADA:    [],
};

function categoriasActivas() {
  return db.prepare(
    `SELECT code, label, default_basis, status FROM svc_categories
      WHERE status IN ('ACTIVO','PROPUESTO') ORDER BY label`).all();
}

function catalogos() {
  return { categories: categoriasActivas(), bases: BASES,
           sin_cantidad: [...SIN_CANTIDAD] };
}

// ─── El cálculo ─────────────────────────────────────────────────────────────
//
// Separado y exportado para que se pueda probar sin base de datos, y para que
// la pantalla pueda mostrar el total ANTES de guardar sin reimplementarlo.
function calcular({ priceBasis, quantity, unitPrice, currency = "COP" }) {
  const base = listas.valorDeLista(priceBasis, BASES, "base de precio",
                                   { requerido: true });
  if (!base.ok) return base;

  // EL PRECIO SE LEE CON LA MONEDA, Y ACÁ SÍ HAY CON QUÉ DESAMBIGUAR
  //
  // Es la diferencia con una cantidad: «1.500» en pesos colombianos es mil
  // quinientos, porque el peso usa el punto como separador de miles. La moneda
  // resuelve la ambigüedad, así que se LEE en vez de rechazarse.
  //
  // Y eso ya lo hace `M.fromDecimal(texto, moneda)`: aplica la convención de
  // separadores de esa moneda. Comprobado: «1.500» en COP da 1500 y «1.500,75»
  // da 1500,75. Mi primera versión desviaba por `cifras.leerCifra`, que es para
  // cantidades SIN moneda y recibe un nombre de campo donde yo le pasaba la
  // moneda. Usar el lector que corresponde es más corto y es el correcto.
  let precioMenor;
  try {
    precioMenor = M.toMinor(M.fromDecimal(unitPrice, currency));
  } catch (e) {
    return { ok: false, error: "PRECIO_INVALIDO",
             detail: `El precio unitario no se entiende: ${e.message}` };
  }
  if (!Number.isInteger(precioMenor) || precioMenor < 0) {
    return { ok: false, error: "PRECIO_INVALIDO",
             detail: "El precio unitario tiene que ser un valor de cero en adelante." };
  }

  const necesitaCantidad = !SIN_CANTIDAD.has(base.value);
  let cant = null;
  if (necesitaCantidad) {
    // LA CANTIDAD DE LA BASE NO TIENE MONEDA QUE LA DESAMBIGÜE
    //
    // «2.500» toneladas puede ser dos mil quinientas o dos y media, y no hay
    // nada con qué decidir. Se rechaza, igual que en el acta de recibo.
    if (cifras.numeroAmbiguo(String(quantity))) {
      return { ok: false, error: "CANTIDAD_AMBIGUA",
               detail: `«${quantity}» se puede leer de dos formas y en una ` +
                       `cantidad no hay moneda con la que decidir. Escríbala ` +
                       `sin puntos ni comas de miles.` };
    }
    cant = Number(quantity);
    if (!Number.isFinite(cant) || cant <= 0) {
      return { ok: false, error: "CANTIDAD_REQUERIDA",
               detail: `Una orden por ${base.value.toLowerCase()} necesita ` +
                       `cuántas ${base.value === "HORA" ? "horas" : "unidades"} ` +
                       `son. Sin eso el total no se puede calcular, y «${
                         base.value}» sin cantidad no dice cuánto se va a pagar.` };
    }
  } else if (quantity !== null && quantity !== undefined && quantity !== "") {
    return { ok: false, error: "CANTIDAD_NO_APLICA",
             detail: "Una orden a precio FIJO no lleva cantidad: el precio es " +
                     "por el servicio completo. Si se cobra por unidades, " +
                     "elija la base que corresponda." };
  }

  // El total, en unidades menores enteras. `M.mul` redondea con el exponente de
  // la moneda; no se multiplica en punto flotante.
  const totalMenor = necesitaCantidad
    ? M.toMinor(M.mul(M.fromMinor(precioMenor, currency), cant))
    : precioMenor;

  return { ok: true, price_basis: base.value, quantity: cant,
           unit_price_minor: precioMenor, total_minor: totalMenor,
           currency,
           unit_price: M.toDecimal(M.fromMinor(precioMenor, currency)),
           total: M.toDecimal(M.fromMinor(totalMenor, currency)) };
}

// ─── Crear ──────────────────────────────────────────────────────────────────

function crear(datos, user) {
  const b = datos || {};
  const alc = tenant.scope(user);
  if (!alc.ok) return { ok: false, error: alc.error, detail: alc.detail };

  const proveedor = String(b.supplier_name || "").trim();
  if (proveedor.length < 3) {
    return { ok: false, error: "PROVEEDOR_REQUERIDO",
             detail: "Diga a quién se le contrata." };
  }

  const cats = categoriasActivas().map(c => c.code);
  const categoria = listas.valorDeLista(b.service_category, cats,
                                        "categoría de servicio", { requerido: true });
  if (!categoria.ok) return categoria;

  // EL ALCANCE ES OBLIGATORIO Y LA CATEGORÍA NO BASTA
  //
  // «CUADRILLA» no dice qué se contrató. «Cuadrilla de ocho hombres para
  // descargue de 680 sacos en bodega 3» sí, y es lo que se compara contra lo
  // que se prestó cuando alguien tiene que firmar la conformidad. Sin alcance,
  // la conformidad no tiene contra qué firmarse.
  const alcanceTexto = String(b.scope || "").trim();
  if (alcanceTexto.length < 10) {
    return { ok: false, error: "ALCANCE_REQUERIDO",
             detail: "Describa qué se contrató. La categoría sola no dice nada " +
                     "a quien tenga que aceptar el servicio, y sin alcance la " +
                     "conformidad no tiene contra qué firmarse." };
  }

  const moneda = String(b.currency || "COP").toUpperCase();
  const calc = calcular({ priceBasis: b.price_basis, quantity: b.quantity,
                          unitPrice: b.unit_price, currency: moneda });
  if (!calc.ok) return calc;

  // Las fechas del servicio, si vienen, en orden.
  const desde = b.service_from ? String(b.service_from).slice(0, 10) : null;
  const hasta = b.service_to ? String(b.service_to).slice(0, 10) : null;
  for (const [v, n] of [[desde, "service_from"], [hasta, "service_to"]]) {
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      return { ok: false, error: "FECHA_INVALIDA", campo: n,
               detail: `${n} va en formato AAAA-MM-DD.` };
    }
  }
  if (desde && hasta && hasta < desde) {
    // Es el defecto 34 de la auditoría en otra forma: dos fechas juntas en el
    // formulario se intercambian, y acá el periodo decide cuántos turnos se
    // facturan.
    return { ok: false, error: "PERIODO_INVERTIDO",
             detail: `El servicio terminaría el ${hasta}, antes de empezar el ` +
                     `${desde}. Revise si se intercambiaron: están juntas en el ` +
                     `formulario.` };
  }

  const revision = nit.revisar(b.supplier_tax_id, { pais: b.supplier_country });
  // GOS-126 · Serie por empresa. Ver `services/consecutivo.js`.
  const code = consecutivo.porPrefijoYAnio("OS", "svc_orders", "order_code", 5,
    { organizationId: alc.organizationId ?? null });

  const info = db.prepare(`INSERT INTO svc_orders
    (order_code, supplier_name, supplier_tax_id, supplier_tax_id_norm,
     service_category, scope, price_basis, quantity, unit_price_minor,
     currency, total_minor, service_from, service_to, cost_center,
     operation_id, status, organization_id, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'BORRADOR',?,?)`).run(
    code, proveedor,
    b.supplier_tax_id ? String(b.supplier_tax_id).trim() : null, revision.canonico,
    categoria.value, alcanceTexto, calc.price_basis, calc.quantity,
    calc.unit_price_minor, moneda, calc.total_minor, desde, hasta,
    b.cost_center ? String(b.cost_center).trim() : null,
    b.operation_id ?? null, alc.organizationId ?? null, user?.id ?? null);

  const salida = { ok: true, id: info.lastInsertRowid, order_code: code,
                   status: "BORRADOR", ...calc };
  const avisos = [];
  if (revision.aviso) avisos.push(revision.aviso);
  if (categoria.aviso) avisos.push(categoria.aviso);
  // Lo que falta para que la orden sirva, dicho de una vez.
  avisos.push("Queda en BORRADOR. Un borrador no compromete a nadie: envíela a " +
    "aprobación para que alguien con autoridad sobre el monto responda por ella.");
  salida.aviso = avisos.join(" ");
  return salida;
}

// ─── Enviar a aprobación ────────────────────────────────────────────────────

function enviarAAprobacion(id, user) {
  const o = propia(id, user);
  if (!o.ok) return o;
  const orden = o.orden;

  const paso = puedePasar(orden.status, "EN_APROBACION", orden);
  if (!paso.ok) return paso;

  // LA CADENA LA CONSTRUYE EL MOTOR DE AUTORIDAD, NO ESTE ARCHIVO
  //
  // `GASTO` es la cadena que corresponde: una orden de servicio es un
  // compromiso de gasto. El motor compara el monto contra el techo de cada
  // autoridad y, si nadie puede responder, lo dice.
  // EL ALCANCE DE LA SOLICITUD TIENE QUE COINCIDIR CON EL DE LA CONCESIÓN
  //
  // `candidatesFor` empareja con `ua.scope = ? OR ua.scope = '*'`, y las
  // autoridades que exigen alcance —APROBADOR_AREA entre ellas— no se pueden
  // conceder con «*»: ser aprobador «de todo» es lo que vuelve inútil el
  // control. Así que la solicitud tiene que decir SOBRE QUÉ.
  //
  // El alcance natural es el CENTRO DE COSTO, porque es el área que paga y es
  // como se conceden las autoridades. Sin centro de costo se usa el módulo,
  // que es el alcance más amplio que todavía significa algo: «quien aprueba
  // gastos de compras».
  //
  // Mi primera versión no pasaba alcance y quedaba en «*», que no empareja con
  // ninguna concesión por área: la orden habría dicho «no hay nadie con
  // autoridad» incluso con el aprobador del área concedido.
  const alcanceSolicitud = orden.cost_center || "procurement";

  const sol = authority.createRequest({
    subject: `Orden de servicio ${orden.order_code} · ${orden.supplier_name}`,
    requestKind: "GASTO",
    scope: alcanceSolicitud,
    description: `${orden.service_category}: ${orden.scope}`,
    amountMinor: orden.total_minor,
    currency: orden.currency,
    entity: "svc_order",
    entityId: orden.id,
    organizationId: orden.organization_id,
    requestedBy: user?.id ?? null,
    payload: { order_code: orden.order_code, price_basis: orden.price_basis,
               quantity: orden.quantity, total_minor: orden.total_minor },
  });

  if (!sol.ok) {
    // No se aprueba sola ni se queda en un limbo: se devuelve el motivo del
    // motor tal cual, que ya explica si falta a quién pedírselo.
    return { ok: false, error: sol.error,
             detail: sol.detail || (sol.authorities
               ? `No hay nadie con autoridad para un gasto de este monto. ` +
                 `Falta conceder: ${sol.authorities.join(", ")}.`
               : "La solicitud de autorización no se pudo crear."),
             authorities: sol.authorities, scope: alcanceSolicitud };
  }

  // ─── GOS-453 · CREAR LA SOLICITUD NO ES REPARTIRLA ────────────────────────
  //
  // Acá faltaba `submit`, y sin él todo el control de techo de gasto no
  // enrutaba a NADIE. `authority.createRequest` inserta SIEMPRE en estado
  // BORRADOR —está literal en su INSERT— y `pendingFor` exige
  // `r.status = 'EN_CURSO'` para mostrar algo. O sea que la solicitud quedaba
  // creada, con su número, enlazada a la orden… y en la bandeja de nadie.
  //
  // MEDIDO, NO DEDUCIDO: la orden llegaba a EN_APROBACION, la solicitud se
  // quedaba en BORRADOR, no aparecía en la bandeja de quien tenía la autoridad
  // concedida, y al intentar decidirla el motor respondía NO_ESTA_EN_CURSO.
  // Como la orden en aprobación tampoco se puede editar —el módulo lo impide, y
  // con razón—, quedaba atascada sin salida.
  //
  // POR QUÉ NO LO VIO LA PRUEBA QUE YA EXISTÍA: «con autoridad concedida, la
  // orden entra en aprobación» afirma `assert.ok(authorization_request_id)`, o
  // sea que la solicitud SE CREÓ. Eso pasa igual si nunca se reparte. Una
  // prueba que comprueba que algo se creó no comprueba que haya llegado.
  //
  // EL ENVÍO VA ANTES DEL UPDATE, A PROPÓSITO. Si falla, la orden NO se mueve
  // de BORRADOR: dejarla en EN_APROBACION con una solicitud sin repartir es
  // exactamente el atasco que vine a cerrar, y es peor que no haberlo
  // intentado, porque el estado dice que va en camino.
  const env = authority.submit({ requestId: sol.id, userId: user?.id ?? null });
  if (!env.ok) {
    return { ok: false, error: env.error,
             detail: env.detail ||
               `La solicitud ${sol.request_code} se creó pero no se pudo ` +
               `enviar (${env.error}), así que no le llegaría a nadie. La ` +
               `orden sigue en BORRADOR.`,
             authorization_request_id: sol.id, request_code: sol.request_code };
  }

  const fo = filtroDeOrden(user);
  db.prepare(`UPDATE svc_orders
     SET status = 'EN_APROBACION', authorization_request_id = ?,
         updated_at = ? WHERE id = ? AND ${fo.sql}`)
    .run(sol.id, fecha.ahora(), orden.id, ...fo.params);

  return { ok: true, id: orden.id, order_code: orden.order_code,
           status: "EN_APROBACION", authorization_request_id: sol.id,
           request_code: sol.request_code, scope: alcanceSolicitud,
           aviso: "La orden quedó en aprobación. Nadie puede contratar el " +
                  "servicio hasta que esté APROBADA: una orden en aprobación es " +
                  "una intención, no un compromiso." };
}

// Registrar el resultado de la autorización. Se consulta al motor en vez de
// recibir «aprobada: sí» del formulario: el estado de la autorización vive en
// `authorization_requests` y copiarlo a mano es cómo se desincronizan dos
// verdades.
function registrarAprobacion(id, user) {
  const o = propia(id, user);
  if (!o.ok) return o;
  const orden = o.orden;

  if (orden.status !== "EN_APROBACION") {
    return { ok: false, error: "NO_ESTA_EN_APROBACION", status: orden.status,
             detail: `La orden está en ${orden.status}.` };
  }
  if (!orden.authorization_request_id) {
    return { ok: false, error: "SIN_SOLICITUD",
             detail: "Esta orden no tiene solicitud de autorización ligada." };
  }

  // GOS-83 · Acotada por empresa. La orden ya pasó por `propia(id, user)`, así
  // que el vínculo es de esta empresa; el filtro acá defiende del vínculo
  // TORCIDO —una fila heredada, un dato copiado— en lugar de confiar en una
  // comprobación hecha veinte líneas más arriba, que es lo que dice la propia
  // detectora.
  const fSol = tenant.filterFor(user);
  const solSql = fSol.ok ? (fSol.sql || "1=1") : "1=1";
  const sol = db.prepare(
    `SELECT id, status FROM authorization_requests WHERE id = ? AND ${solSql}`)
    .get(orden.authorization_request_id, ...(fSol.ok ? (fSol.args || []) : []));
  if (!sol) {
    return { ok: false, error: "SOLICITUD_NO_EXISTE",
             detail: "La solicitud de autorización ligada no está." };
  }

  if (sol.status === "APROBADA") {
    const fa = filtroDeOrden(user);
    db.prepare(`UPDATE svc_orders
       SET status = 'APROBADA', approved_by = ?, approved_at = ?, updated_at = ?
     WHERE id = ? AND ${fa.sql}`)
      .run(user?.id ?? null, fecha.ahora(), fecha.ahora(), orden.id, ...fa.params);
    return { ok: true, id: orden.id, status: "APROBADA",
             aviso: "Aprobada. Desde ahora compromete a la empresa por " +
                    `${M.toDecimal(M.fromMinor(orden.total_minor, orden.currency))} ` +
                    `${orden.currency}.` };
  }
  if (["RECHAZADA", "VENCIDA", "ANULADA"].includes(sol.status)) {
    const fr = filtroDeOrden(user);
    db.prepare(`UPDATE svc_orders SET status = 'RECHAZADA', updated_at = ?
     WHERE id = ? AND ${fr.sql}`).run(fecha.ahora(), orden.id, ...fr.params);
    return { ok: true, id: orden.id, status: "RECHAZADA",
             motivo_autorizacion: sol.status,
             aviso: `La autorización quedó ${sol.status}. La orden vuelve a ` +
                    `poder editarse como borrador.` };
  }

  return { ok: false, error: "AUTORIZACION_EN_CURSO", request_status: sol.status,
           detail: `La solicitud está en ${sol.status}: todavía no hay nada que ` +
                   `registrar. Quien tenga que responderla la ve en sus ` +
                   `pendientes de autorización.` };
}

// ─── La conformidad ─────────────────────────────────────────────────────────

function aceptar(id, datos, user) {
  const b = datos || {};
  const o = propia(id, user);
  if (!o.ok) return o;
  const orden = o.orden;

  const paso = puedePasar(orden.status, "PRESTADA", orden);
  if (!paso.ok) return paso;

  // QUIEN ACEPTA NO PUEDE SER QUIEN CREÓ LA ORDEN
  //
  // Es el mismo control que las tres normas de gestión piden para aprobar un
  // procedimiento: quien lo preparó no lo aprueba. Acá importa más, porque
  // aceptar es lo que habilita el pago: si la misma persona contrata y acepta,
  // el servicio puede no haberse prestado y nadie lo sabría.
  if (orden.created_by && user?.id && orden.created_by === user.id) {
    return { ok: false, error: "NO_SE_AUTOACEPTA",
             detail: "Quien creó la orden no puede aceptar el servicio. " +
                     "Aceptar es lo que habilita el pago: si la misma persona " +
                     "contrata y acepta, nadie comprobó que el servicio se " +
                     "prestara." };
  }

  const nota = String(b.note || "").trim();
  if (nota.length < 6) {
    return { ok: false, error: "CONSTANCIA_REQUERIDA",
             detail: "Diga qué se verificó: «descargue completo de 680 sacos en " +
                     "bodega 3, turno de la tarde». Una conformidad sin " +
                     "constancia es una firma en blanco, y es el soporte con el " +
                     "que se paga." };
  }

  // LO REALMENTE PRESTADO, SI DIFIRIÓ
  //
  // Un servicio por horas contratado por 8 que tomó 11 se paga por 11. Eso NO
  // reescribe la orden autorizada: se guarda aparte, con su propio total, y se
  // dice que la diferencia necesita decisión. Reescribir el total aprobado
  // dejaría una orden autorizada por una cifra y pagada por otra, sin rastro.
  let realCantidad = null;
  let realTotal = null;
  const avisos = [];
  if (b.actual_quantity !== undefined && b.actual_quantity !== null &&
      b.actual_quantity !== "") {
    if (SIN_CANTIDAD.has(orden.price_basis)) {
      return { ok: false, error: "CANTIDAD_NO_APLICA",
               detail: "Esta orden es a precio FIJO: no hay cantidad prestada " +
                       "que registrar." };
    }
    if (cifras.numeroAmbiguo(String(b.actual_quantity))) {
      return { ok: false, error: "CANTIDAD_AMBIGUA",
               detail: `«${b.actual_quantity}» se puede leer de dos formas. ` +
                       `Escríbala sin puntos ni comas de miles.` };
    }
    realCantidad = Number(b.actual_quantity);
    if (!Number.isFinite(realCantidad) || realCantidad <= 0) {
      return { ok: false, error: "CANTIDAD_INVALIDA",
               detail: "La cantidad prestada tiene que ser mayor que cero." };
    }
    realTotal = M.toMinor(M.mul(
      M.fromMinor(orden.unit_price_minor, orden.currency), realCantidad));

    if (realTotal !== orden.total_minor) {
      const dif = realTotal - orden.total_minor;
      avisos.push(
        `Lo prestado (${realCantidad} ${orden.price_basis.toLowerCase()}) ` +
        `${dif > 0 ? "EXCEDE" : "queda por debajo de"} lo autorizado en ` +
        `${M.toDecimal(M.fromMinor(Math.abs(dif), orden.currency))} ` +
        `${orden.currency}. El total aprobado NO se reescribe: la diferencia ` +
        `queda registrada y necesita decisión de quien autoriza —un alcance de ` +
        `la autorización o una orden nueva—. Pagar por encima de lo autorizado ` +
        `sin eso es un pago sin soporte.`);
    }
  }

  const fp = filtroDeOrden(user);
  db.prepare(`UPDATE svc_orders
     SET status = 'PRESTADA', accepted_by = ?, accepted_at = ?,
         acceptance_note = ?, actual_quantity = ?, actual_total_minor = ?,
         updated_at = ? WHERE id = ? AND ${fp.sql}`)
    .run(user?.id ?? null, fecha.ahora(), nota, realCantidad, realTotal,
         fecha.ahora(), orden.id, ...fp.params);

  const salida = { ok: true, id: orden.id, status: "PRESTADA",
    total_autorizado: M.toDecimal(M.fromMinor(orden.total_minor, orden.currency)),
    total_prestado: realTotal == null ? null
      : M.toDecimal(M.fromMinor(realTotal, orden.currency)),
    currency: orden.currency };
  if (avisos.length) salida.aviso = avisos.join(" ");
  return salida;
}

// ─── Anular ─────────────────────────────────────────────────────────────────

function anular(id, datos, user) {
  const o = propia(id, user);
  if (!o.ok) return o;
  const orden = o.orden;

  const paso = puedePasar(orden.status, "ANULADA", orden);
  if (!paso.ok) return paso;

  const motivo = String((datos || {}).reason || "").trim();
  if (motivo.length < 6) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Diga por qué se anula. Una orden que desaparece sin " +
                     "motivo deja sin explicar un compromiso que el proveedor " +
                     "puede estar esperando." };
  }

  const fn = filtroDeOrden(user);
  db.prepare(`UPDATE svc_orders
     SET status = 'ANULADA', cancelled_at = ?, cancelled_by = ?,
         cancellation_reason = ?, updated_at = ? WHERE id = ? AND ${fn.sql}`)
    .run(fecha.ahora(), user?.id ?? null, motivo, fecha.ahora(), orden.id, ...fn.params);

  return { ok: true, id: orden.id, status: "ANULADA",
    aviso: orden.status === "PRESTADA"
      ? "Se anuló una orden ya ACEPTADA. El servicio se prestó y alguien lo " +
        "aceptó: si ya se pagó, la anulación no devuelve el dinero y hace falta " +
        "una nota del proveedor. Queda registrado quién anuló y por qué."
      : undefined };
}

// ─── Editar un borrador ─────────────────────────────────────────────────────

function editar(id, datos, user) {
  const o = propia(id, user);
  if (!o.ok) return o;
  const orden = o.orden;

  // UNA ORDEN APROBADA NO SE EDITA
  //
  // Es la clase de los defectos 53, 54 y 56: escrituras sobre algo cerrado. Una
  // orden aprobada es un compromiso que alguien autorizó por un monto; cambiarle
  // el precio después dejaría una autorización que no corresponde a lo que
  // dice la orden.
  if (orden.status !== "BORRADOR" && orden.status !== "RECHAZADA") {
    return { ok: false, error: "NO_EDITABLE", status: orden.status,
             detail: `Una orden en ${orden.status} no se edita: alguien autorizó ` +
                     `un monto y cambiarlo dejaría la autorización sin ` +
                     `corresponder con la orden. Anúlela y cree otra, o ` +
                     `registre aparte lo realmente prestado.` };
  }

  const b = datos || {};
  const cambios = {};
  if (b.supplier_name !== undefined) {
    const p = String(b.supplier_name).trim();
    if (p.length < 3) return { ok: false, error: "PROVEEDOR_REQUERIDO" };
    cambios.supplier_name = p;
  }
  if (b.scope !== undefined) {
    const s = String(b.scope).trim();
    if (s.length < 10) {
      return { ok: false, error: "ALCANCE_REQUERIDO",
               detail: "Describa qué se contrató." };
    }
    cambios.scope = s;
  }
  if (b.service_category !== undefined) {
    const c = listas.valorDeLista(b.service_category,
      categoriasActivas().map(x => x.code), "categoría de servicio",
      { requerido: true });
    if (!c.ok) return c;
    cambios.service_category = c.value;
  }

  // Si toca cualquier pieza del precio, se recalcula TODO: el total nunca se
  // deja a medias entre lo viejo y lo nuevo.
  const tocaPrecio = b.price_basis !== undefined || b.quantity !== undefined ||
                     b.unit_price !== undefined || b.currency !== undefined;
  if (tocaPrecio) {
    const moneda = String(b.currency ?? orden.currency).toUpperCase();
    const calc = calcular({
      priceBasis: b.price_basis ?? orden.price_basis,
      quantity: b.quantity !== undefined ? b.quantity : orden.quantity,
      unitPrice: b.unit_price !== undefined ? b.unit_price
        : M.toDecimal(M.fromMinor(orden.unit_price_minor, orden.currency)),
      currency: moneda });
    if (!calc.ok) return calc;
    cambios.price_basis = calc.price_basis;
    cambios.quantity = calc.quantity;
    cambios.unit_price_minor = calc.unit_price_minor;
    cambios.total_minor = calc.total_minor;
    cambios.currency = moneda;
  }

  if (!Object.keys(cambios).length) {
    return { ok: false, error: "SIN_CAMBIOS",
             detail: "No vino nada que cambiar." };
  }

  const sets = Object.keys(cambios).map(k => `${k} = ?`).join(", ");
  const fe = filtroDeOrden(user);
  db.prepare(`UPDATE svc_orders SET ${sets}, updated_at = ?
     WHERE id = ? AND ${fe.sql}`)
    .run(...Object.values(cambios), fecha.ahora(), orden.id, ...fe.params);

  return { ok: true, id: orden.id, cambios: Object.keys(cambios),
           ...(cambios.total_minor !== undefined ? {
             total: M.toDecimal(M.fromMinor(cambios.total_minor,
                                            cambios.currency ?? orden.currency)),
           } : {}) };
}

// ─── Lo compartido ──────────────────────────────────────────────────────────

// La orden, acotada por organización. En una función porque la usan seis
// caminos y escribir el filtro seis veces es cómo se olvida en el séptimo.
// ─── GOS-241 · CADA ESCRITURA DERIVA SU PROPIO FILTRO ───────────────────────
//
// Las seis escrituras de estado de una orden de servicio usaban el número que
// `propia()` ya había leído acotado. Funcionaba, y la detectora las marcó con
// razón: es «se salva por el vecindario», y la guarda vecina se borra en un
// refactor sin que nada avise. Una orden de servicio es un compromiso de pago,
// así que el UPDATE que la aprueba o la anula no debería depender de que la
// lectura de arriba siga estando.
function filtroDeOrden(user) {
  const f = tenant.filterFor(user);
  return f.ok
    ? { sql: f.sql || "1=1", params: f.args || [] }
    : { sql: "organization_id IS NULL", params: [] };
}

function propia(id, user) {
  const f = tenant.filterFor(user);
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const orden = db.prepare(
    `SELECT * FROM svc_orders WHERE id = ? AND ${f.sql || "1=1"}`)
    .get(id, ...(f.args || []));
  if (!orden) {
    // No se distingue «no existe» de «es de otra empresa».
    return { ok: false, error: "NO_DISPONIBLE",
             detail: "Esa orden no existe o no es de su organización." };
  }
  return { ok: true, orden };
}

function puedePasar(desde, hasta, orden) {
  const permitidos = ESTADOS[desde] || [];
  if (!permitidos.includes(hasta)) {
    return { ok: false, error: "TRANSICION_INVALIDA", from: desde, to: hasta,
             valid: permitidos,
             detail: permitidos.length
               ? `Una orden en ${desde} solo puede pasar a: ${permitidos.join(", ")}.`
               : `${desde} es un estado final: de ahí no se sale.` };
  }
  void orden;
  return { ok: true };
}

function listar({ status = null, supplier = null, limit = 100 } = {}, user) {
  const f = tenant.filterFor(user, { alias: "o" });
  if (!f.ok) return [];
  const extra = [];
  const args = [];
  if (status) { extra.push("o.status = ?"); args.push(String(status).toUpperCase()); }
  if (supplier) {
    const n = nit.normalizar(supplier);
    if (n) { extra.push("o.supplier_tax_id_norm = ?"); args.push(n); }
    else { extra.push("o.supplier_name LIKE ?"); args.push(`%${supplier}%`); }
  }
  const y = extra.length ? ` AND ${extra.join(" AND ")}` : "";
  const tope = Math.min(Math.max(Number(limit) || 100, 1), 500);

  return db.prepare(`SELECT o.*, c.label AS category_label,
        u.username AS creada_por, a.username AS aprobada_por,
        ac.username AS aceptada_por
     FROM svc_orders o
     LEFT JOIN svc_categories c ON c.code = o.service_category
     LEFT JOIN users u  ON u.id = o.created_by
     LEFT JOIN users a  ON a.id = o.approved_by
     LEFT JOIN users ac ON ac.id = o.accepted_by
    WHERE ${f.sql || "1=1"}${y}
    ORDER BY o.created_at DESC LIMIT ${tope}`)
    .all(...(f.args || []), ...args)
    .map(adornar);
}

function adornar(o) {
  return { ...o,
    unit_price: M.toDecimal(M.fromMinor(o.unit_price_minor, o.currency)),
    total: M.toDecimal(M.fromMinor(o.total_minor, o.currency)),
    total_prestado: o.actual_total_minor == null ? null
      : M.toDecimal(M.fromMinor(o.actual_total_minor, o.currency)),
    // La diferencia entre lo autorizado y lo prestado, calculada en un solo
    // lugar: es la cifra que decide si hace falta un alcance de la
    // autorización, y repartirla por pantalla es cómo se desincroniza.
    diferencia: o.actual_total_minor == null ? null
      : M.toDecimal(M.fromMinor(o.actual_total_minor - o.total_minor, o.currency)),
    editable: o.status === "BORRADOR" || o.status === "RECHAZADA",
    transiciones: ESTADOS[o.status] || [],
  };
}

function una(id, user) {
  const o = propia(id, user);
  if (!o.ok) return o;
  return { ok: true, orden: adornar(o.orden) };
}

// Agregar una categoría que no estaba. Entra como PROPUESTO: usable desde ya
// —si no, quien contrata se queda esperando— pero marcada.
function proponerCategoria({ code, label, default_basis = null }, user) {
  const limpio = String(code || "").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  if (limpio.length < 3) {
    return { ok: false, error: "CODIGO_REQUERIDO",
             detail: "El código son letras, números y guiones bajos: al menos tres." };
  }
  const texto = String(label || "").trim();
  if (texto.length < 3) {
    return { ok: false, error: "NOMBRE_REQUERIDO",
             detail: "Escriba cómo se llama el servicio." };
  }
  let base = null;
  if (default_basis) {
    const v = listas.valorDeLista(default_basis, BASES, "base de precio", {});
    if (!v.ok) return v;
    base = v.value;
  }
  const ya = db.prepare("SELECT code, status FROM svc_categories WHERE code = ?")
    .get(limpio);
  if (ya) {
    return { ok: false, error: "YA_EXISTE", code: limpio, status: ya.status,
             detail: `«${limpio}» ya está en la lista.` };
  }
  db.prepare(`INSERT INTO svc_categories (code, label, default_basis, status, created_by)
    VALUES (?,?,?,'PROPUESTO',?)`).run(limpio, texto, base, user?.id ?? null);
  return { ok: true, code: limpio, status: "PROPUESTO",
           aviso: `«${texto}» queda disponible marcado como PROPUESTO. Se puede ` +
                  `usar desde ya, y dirección decide después si pasa a ser una ` +
                  `categoría oficial.` };
}

module.exports = {
  BASES, SIN_CANTIDAD, ESTADOS, catalogos, categoriasActivas, calcular,
  crear, editar, enviarAAprobacion, registrarAprobacion, aceptar, anular,
  listar, una, proponerCategoria,
};
