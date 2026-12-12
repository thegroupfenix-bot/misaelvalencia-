"use strict";
// GOS-223 · P3 · El libro propio: catálogo, períodos y comprobante de diario.
//
// LAS CINCO REGLAS QUE HACEN QUE UN LIBRO SE PUEDA FIRMAR
//
// 1. PARTIDA DOBLE. La suma de débitos iguala la de créditos. Un asiento
//    descuadrado no se contabiliza. Puede quedar en BORRADOR —se está
//    escribiendo— y el borrador no afecta ningún saldo. La diferencia importa:
//    prohibir guardar un borrador descuadrado obligaría a teclear el asiento
//    completo de una sola vez o perderlo.
//
// 2. SOLO SE IMPUTA A CUENTA DE IMPUTACIÓN. Imputar a un total de grupo es
//    como un balance deja de cuadrar sin que nadie vea dónde: el grupo suma a
//    sus hijas Y a lo que le cargaron directo, así que el total queda doble.
//
// 3. EL PERÍODO CERRADO NO RECIBE NADA. Es lo que impide que una corrección de
//    hoy cambie el impuesto que se pagó en marzo. Sin esto, la declaración de
//    marzo deja de poder defenderse ante la autoridad.
//
// 4. UN ASIENTO CONTABILIZADO NO SE EDITA NI SE BORRA: se reversa con otro.
//    Editarlo borra el rastro de lo que decía el libro cuando se declaró.
//
// 5. CADA EMPRESA, SU LIBRO. Tres empresas en tres países con tres marcos. Un
//    catálogo compartido haría que la misma cuenta signifique cosas distintas
//    y que el balance de una sume cuentas de otra.
//
// LO QUE NO HAGO, Y ES DELIBERADO
//
// No le siembro un plan de cuentas de 300 líneas. Se siembran las NUEVE CLASES
// del PUC colombiano (Decreto 2650 de 1993), que son estructura citable, y el
// contador trae SUS cuentas. Inventarle el detalle sería ponerle a firmar un
// catálogo que no es el suyo, y no sabría cuáles cuentas eligió él.

const db = require("../db/database");
const tenant = require("./tenantScope");
const money = require("./money");
const fecha = require("../utils/fechaLocal");
const consecutivo = require("./consecutivo");

// ─── Las nueve clases del PUC colombiano (Decreto 2650 de 1993) ─────────────
//
// Estructura, no detalle. La naturaleza de cada clase es la que decide si un
// saldo «normal» es débito o crédito, y es lo que permite que el balance de
// prueba sepa de qué lado presentar cada cuenta.
const CLASES_PUC = [
  { code: "1", name: "Activo",                      nature: "DEBITO"  },
  { code: "2", name: "Pasivo",                      nature: "CREDITO" },
  { code: "3", name: "Patrimonio",                  nature: "CREDITO" },
  { code: "4", name: "Ingresos",                    nature: "CREDITO" },
  { code: "5", name: "Gastos",                      nature: "DEBITO"  },
  { code: "6", name: "Costo de ventas",             nature: "DEBITO"  },
  { code: "7", name: "Costos de producción o de operación", nature: "DEBITO" },
  { code: "8", name: "Cuentas de orden deudoras",   nature: "DEBITO"  },
  { code: "9", name: "Cuentas de orden acreedoras", nature: "CREDITO" },
];

const BASE_PUC = "Decreto 2650 de 1993 (PUC comercial, Colombia)";

// ─── GOS-265 · DE QUÉ DOCUMENTO SALIÓ EL ASIENTO ────────────────────────────
//
// `source_kind` era TEXTO LIBRE. Dos asientos de la misma factura escritos
// «FACTURA» y «FACTURA_VENTA» no se reconocen como el mismo documento, así que
// el índice que impide contabilizar dos veces no los ve, y la trazabilidad
// —ir del asiento al documento que lo originó— depende de cómo lo tecleó cada
// quien.
//
// Lista cerrada, y NO INVENTA NINGUNA REGLA DE NEGOCIO: son los documentos que
// GOS ya emite, módulo por módulo. Lo que sí es decisión del contador es QUÉ
// CUENTA mueve cada uno, y eso no está acá ni lo decide el sistema.
//
// `MANUAL` existe para el asiento tecleado a mano, que no tiene documento de
// origen y por eso va sin `source_id`.
const ORIGENES_DE_ASIENTO = [
  "MANUAL",
  "FACTURA_ELECTRONICA",
  "NOTA_CREDITO",
  "NOTA_DEBITO",
  "DOCUMENTO_SOPORTE",
  // GOS-268 · CAJA MENOR VA POR DIRECCIÓN, Y NO ES UN CAPRICHO.
  //
  // Era un solo `CAJA_MENOR`, y no alcanza: en un gasto la caja se ACREDITA
  // —sale plata— y en una reposición del fondo se DEBITA. El papel `CAJA` de
  // la tabla de reglas lleva un solo lado, así que una sola regla no puede
  // decir las dos cosas y la segunda saldría invertida.
  //
  // Contablemente son dos documentos distintos, así que se nombran distinto.
  // El valor `CAJA_MENOR` se retira: estaba desde GOS-266, la tabla de reglas
  // nació vacía y nadie pudo configurar nada con él todavía.
  "CAJA_MENOR_SALIDA",
  "CAJA_MENOR_ENTRADA",
  "NOMINA",
  "LIQUIDACION_PORTUARIA",
  // GOS-270 · EL EXTRACTO VA POR DIRECCIÓN, igual que la caja menor y por el
  // mismo motivo: el papel de la regla lleva un solo lado, así que un gasto
  // bancario y una entrada no pueden compartir regla sin que una salga
  // invertida.
  "EXTRACTO_BANCARIO_SALIDA",
  "EXTRACTO_BANCARIO_ENTRADA",
  "FACTURA_DE_PROVEEDOR",
  // ─── GOS-292 · EL ANTICIPO DEL CLIENTE, EN SUS DOS MOMENTOS ───────────────
  //
  // Son dos hechos contables distintos y por eso son dos fuentes, igual que la
  // caja menor se partió por dirección:
  //
  //   RECIBIR el anticipo  ->  entra plata y nace un pasivo con el cliente
  //   ABONARLO a la factura ->  ese pasivo se cruza contra la cuenta por cobrar
  //
  // Con una sola fuente, la segunda saldría con los lados de la primera. Y sin
  // la segunda, el pasivo con el cliente quedaría abierto para siempre en el
  // libro aunque la factura ya esté cobrada.
  "ANTICIPO_DE_CLIENTE",
  "ABONO_DE_ANTICIPO",
  // ─── GOS-295 · EL ANTICIPO AL TRANSPORTADOR, QUE ES EL ESPEJO ─────────────
  //
  // El del cliente es plata que ENTRA y crea un pasivo; éste es plata que SALE
  // y crea un DERECHO: el transportador le debe a GLV el soporte del gasto.
  // Por eso no se reusa ninguno de los dos papeles del cliente —un pasivo y un
  // activo no se archivan bajo el mismo nombre—.
  //
  // Y otra vez dos momentos, por el mismo motivo que la caja menor se partió
  // por dirección: desembolsar saca plata del banco, legalizar cancela el
  // derecho contra el costo del flete. Con una sola fuente, la segunda saldría
  // con los lados de la primera.
  "ANTICIPO_DE_FLETE",
  "LEGALIZACION_DE_ANTICIPO",
];

// GOS-283 · `extra` es opcional y se fusiona. Antes la función aceptaba dos
// argumentos y un tercero se perdía EN SILENCIO: el que llamaba creía estar
// devolviendo el detalle estructurado y devolvía solo el texto.
function fail(error, detail, extra = null) {
  return extra ? { ok: false, error, detail, ...extra } : { ok: false, error, detail };
}

// El alcance de quien pide. Falla cerrado: sin empresa no se lee ni se escribe
// nada, que es la convención del resto del sistema.
function alcance(userId) {
  if (!userId) {
    return fail("USUARIO_REQUERIDO",
      "La contabilidad no tiene llamadas anónimas: cada asiento lleva autor.");
  }
  const s = tenant.scope({ id: userId });
  if (!s.ok) return fail(s.error, s.detail);
  if (s.crossOrg) {
    return fail("OPERADOR_DEBE_ELEGIR_EMPRESA",
      "Un operador que cruza empresas tiene que decir en qué libro escribe: " +
      "un asiento sin empresa no pertenece a ninguna contabilidad.");
  }
  return { ok: true, organizationId: s.organizationId };
}

// ─── Catálogo ───────────────────────────────────────────────────────────────

// Siembra las nueve clases para una empresa, si no están. Idempotente: se
// puede llamar en cada arranque y en cada alta de empresa.
function sembrarClases(organizationId, userId = null) {
  const ins = db.prepare(`INSERT OR IGNORE INTO acc_accounts
    (organization_id, code, name, account_class, nature, level, parent_code,
     postable, legal_basis, created_by)
    VALUES (?,?,?,?,?,1,NULL,0,?,?)`);
  let n = 0;
  for (const c of CLASES_PUC) {
    const r = ins.run(organizationId, c.code, c.name, c.code, c.nature,
                      BASE_PUC, userId);
    n += r.changes;
  }
  return { ok: true, sembradas: n };
}

function cuentas(userId, { soloImputables = false, incluirInactivas = false } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const filas = db.prepare(`SELECT * FROM acc_accounts
    WHERE organization_id = ?
      ${soloImputables ? "AND postable = 1" : ""}
      ${incluirInactivas ? "" : "AND active = 1"}
    ORDER BY code`).all(a.organizationId);
  return { ok: true, cuentas: filas, clases: CLASES_PUC };
}

// Crear una cuenta. La jerarquía del PUC es por LONGITUD del código, así que
// el nivel y la madre se DERIVAN del código en vez de pedirse: pedirlos deja
// que alguien declare una subcuenta como clase y el balance se desarma.
function crearCuenta(b = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const code = String(b.code ?? "").trim();
  if (!/^[0-9]{1,10}$/.test(code)) {
    return fail("CODIGO_INVALIDO",
      "El código de una cuenta son solo dígitos: la jerarquía del PUC se lee " +
      "de su longitud (1 clase, 2 grupo, 4 cuenta, 6 subcuenta).");
  }
  const name = String(b.name ?? "").trim();
  if (!name) return fail("NOMBRE_REQUERIDO", "Una cuenta sin nombre no se puede leer en un balance.");

  const clase = code[0];
  const dec = CLASES_PUC.find(c => c.code === clase);
  if (!dec) {
    return fail("CLASE_DESCONOCIDA",
      `El primer dígito del código tiene que ser una clase del 1 al 9. '${clase}' no lo es.`);
  }

  // La madre es el código sin su último tramo. Si no existe, se rechaza
  // NOMBRÁNDOLA: crear una subcuenta cuya cuenta no existe deja un árbol con
  // ramas sueltas, y el balance de prueba no sabe dónde sumarla.
  const parent = code.length > 1 ? code.slice(0, code.length - 1) : null;
  let parentCode = null;
  if (parent) {
    const candidatos = [];
    for (let i = code.length - 1; i >= 1; i--) candidatos.push(code.slice(0, i));
    parentCode = candidatos.find(p => db.prepare(
      "SELECT 1 FROM acc_accounts WHERE organization_id = ? AND code = ?")
      .get(a.organizationId, p)) || null;
    if (!parentCode) {
      return fail("CUENTA_MADRE_AUSENTE",
        `No existe ninguna cuenta madre para '${code}'. Cree primero la clase ` +
        `o la cuenta de la que depende: un árbol con ramas sueltas no se suma.`);
    }
  }

  // La naturaleza se HEREDA de la clase si no se declara. Declararla distinta
  // de su clase se permite —hay cuentas de naturaleza contraria, como una
  // provisión dentro del activo— pero queda escrito que fue una elección.
  const nature = b.nature === "DEBITO" || b.nature === "CREDITO"
    ? b.nature : dec.nature;

  // `postable` por omisión: una cuenta es imputable si NADIE depende de ella.
  // Y al crear una hija, la madre deja de ser imputable, porque si lo siguiera
  // siendo el total del grupo quedaría doble.
  const postable = b.postable === undefined ? 1 : (b.postable ? 1 : 0);

  const ya = db.prepare(
    "SELECT id FROM acc_accounts WHERE organization_id = ? AND code = ?")
    .get(a.organizationId, code);
  if (ya) {
    return fail("CUENTA_DUPLICADA",
      `La cuenta '${code}' ya existe en este catálogo. No se sobrescribe: ` +
      `cambiar el nombre de una cuenta que ya tiene movimientos cambia lo que ` +
      `dicen los asientos viejos.`);
  }

  const info = db.prepare(`INSERT INTO acc_accounts
    (organization_id, code, name, account_class, nature, level, parent_code,
     postable, requires_third_party, requires_cost_center, currency,
     legal_basis, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(a.organizationId, code, name, clase, nature, code.length, parentCode,
         postable, b.requires_third_party ? 1 : 0, b.requires_cost_center ? 1 : 0,
         b.currency || null, b.legal_basis || null, userId);

  // La madre pierde la imputabilidad. Se hace ACÁ y no en una tarea nocturna
  // porque entre la creación y la tarea cabe un asiento mal imputado.
  if (parentCode) {
    db.prepare(`UPDATE acc_accounts SET postable = 0
      WHERE organization_id = ? AND code = ?`).run(a.organizationId, parentCode);
  }

  return { ok: true, id: info.lastInsertRowid, code, parent_code: parentCode,
           nature, level: code.length, postable: !!postable,
           madre_dejo_de_ser_imputable: parentCode || null };
}

// ─── Períodos ───────────────────────────────────────────────────────────────

function periodoDe(organizationId, ymd) {
  const [y, m] = String(ymd).split("-").map(Number);
  return db.prepare(`SELECT * FROM acc_periods
    WHERE organization_id = ? AND year = ? AND month = ?`)
    .get(organizationId, y, m);
}

// GOS-284 · LOS MESES CERRADOS DE UNA EMPRESA, EN UNA SOLA CONSULTA.
//
// Las cuatro listas de pendientes marcan cada fila con «su mes está cerrado»,
// y preguntarlo fila por fila con `periodoDe` serían N consultas por pantalla.
function mesesCerrados(organizationId) {
  return new Set(db.prepare(`SELECT year, month FROM acc_periods
      WHERE organization_id = ? AND status = 'CERRADO'`)
    .all(organizationId)
    .map(r => `${r.year}-${String(r.month).padStart(2, "0")}`));
}

function periodos(userId, year = null) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const filas = db.prepare(`SELECT * FROM acc_periods
    WHERE organization_id = ? ${year ? "AND year = ?" : ""}
    ORDER BY year DESC, month DESC`)
    .all(...(year ? [a.organizationId, Number(year)] : [a.organizationId]));
  return { ok: true, periodos: filas };
}

// Un período que no existe se trata como ABIERTO: el primer mes de uso del
// sistema no puede quedar bloqueado porque nadie lo abrió. Cerrar es el acto
// explícito; abrir es el estado natural.
function cerrarPeriodo({ year, month }, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const y = Number(year), m = Number(month);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) {
    return fail("PERIODO_INVALIDO", "Año y mes son obligatorios, y el mes va de 1 a 12.");
  }

  // No se cierra un mes que todavía no terminó: quedarían asientos legítimos
  // sin dónde entrar.
  const hoy = fecha.hoy();
  const [hy, hm] = hoy.split("-").map(Number);
  if (y > hy || (y === hy && m >= hm)) {
    return fail("PERIODO_EN_CURSO",
      `No se cierra ${y}-${String(m).padStart(2, "0")} porque todavía no ha ` +
      `terminado: quedarían asientos legítimos sin dónde entrar.`);
  }

  // Un borrador sin contabilizar dentro del mes que se cierra se queda afuera
  // para siempre. Se avisa NOMBRANDO cuántos, y no se cierra: el que cierra
  // tiene que decidir qué hace con ellos.
  const pendientes = db.prepare(`SELECT COUNT(*) AS c FROM acc_vouchers
    WHERE organization_id = ? AND status = 'BORRADOR'
      AND substr(voucher_date,1,7) = ?`)
    .get(a.organizationId, `${y}-${String(m).padStart(2, "0")}`).c;
  if (pendientes > 0) {
    return fail("BORRADORES_SIN_CONTABILIZAR",
      `Quedan ${pendientes} comprobante(s) en borrador en ese mes. Si se cierra ` +
      `ahora, se quedan afuera del libro para siempre: contabilícelos o anúlelos.`);
  }

  // GOS-283 · Y LO MISMO CON LOS DOCUMENTOS DE ORIGEN, QUE ES EL HUECO QUE
  // DEJABA LA REGLA DE ARRIBA.
  //
  // El aviso de borradores solo mira `acc_vouchers`. Una factura emitida, un
  // gasto de caja menor autorizado, una factura de proveedor aprobada o una
  // línea de extracto SIN ASENTAR no son borradores: todavía no tienen
  // comprobante. Cerrar el mes los deja fuera del libro PARA SIEMPRE, porque
  // asentarlos después se niega con PERIODO_CERRADO. Reproducido antes de
  // escribir esto: cerrar mayo con una factura pendiente devolvía ok, y
  // asentarla devolvía PERIODO_CERRADO.
  //
  // La conducta no es nueva: es la decisión que ya se tomó para los borradores
  // —avisar NOMBRANDO cuántos y no cerrar— aplicada a lo que faltaba.
  //
  // Se cuenta llamando a LAS MISMAS listas que ve el contador, no con un
  // NOT EXISTS propio: dos definiciones de «sin asentar» se desincronizan, y
  // entonces el cierre avisaría de algo que la pantalla no muestra, o peor,
  // dejaría pasar algo que sí está pendiente.
  const TOPE = 500;
  const mes = `${y}-${String(m).padStart(2, "0")}`;
  const fuentes = [
    ["factura(s) de venta emitida(s)", documentosSinAsentar(userId, { mes, limit: TOPE }), "documentos"],
    ["documento(s) de caja menor",     cajaMenorSinAsentar(userId, { mes, limit: TOPE }),  "documentos"],
    ["factura(s) de proveedor",        proveedoresSinAsentar(userId, { mes, limit: TOPE }), "documentos"],
    ["línea(s) de extracto bancario",  lineasBancariasSinAsentar(userId, { mes, limit: TOPE }), "lineas"],
    // GOS-292 · Las dos fuentes nuevas entran ACÁ el mismo día que nacen. Si no,
    // cerrar el mes dejaría un anticipo recibido fuera del libro para siempre,
    // que es exactamente el defecto que GOS-283 cerró: una fuente nueva que no
    // se agrega a esta lista reabre el hueco sin que nada avise.
    ["anticipo(s) de cliente",         anticiposSinAsentar(userId, { mes, limit: TOPE }), "documentos"],
    ["abono(s) de anticipo",           abonosSinAsentar(userId, { mes, limit: TOPE }), "documentos"],
    // GOS-295 · Las dos del anticipo de flete, agregadas el mismo día que
    // nacen. Es la tercera vez que esta lista crece con una fuente nueva, y el
    // motivo es siempre el mismo: la fuente que no está acá queda fuera del
    // libro para siempre el día que se cierre su mes.
    ["anticipo(s) de flete",           anticiposDeFleteSinAsentar(userId, { mes, limit: TOPE }), "documentos"],
    ["legalización(es) de anticipo",   legalizacionesSinAsentar(userId, { mes, limit: TOPE }), "documentos"],
  ];
  // Una lista que no pudo responder NO cuenta como «nada pendiente»: eso
  // dejaría cerrar el mes justamente cuando el sistema no sabe qué hay dentro.
  //
  // GUARDA INALCANZABLE HOY, Y SE DICE PARA QUE NADIE LA CREA MEDIDA: las
  // cuatro listas reciben EL MISMO userId que ya pasó `alcance` arriba, así que
  // hoy no pueden devolver algo que no sea una lista. Queda por si una de ellas
  // adquiere su propio motivo de fallo —un filtro nuevo, otra fuente— porque
  // entonces el valor por omisión silencioso sería «cierre el mes, no encontré
  // nada», que es exactamente el defecto que GOS-283 cerró.
  for (const [que, r, campo] of fuentes) {
    if (!r || r.ok !== true || !Array.isArray(r[campo])) {
      return fail("PENDIENTES_NO_VERIFICABLES",
        `No se pudo comprobar si quedan ${que} sin asentar en ${mes}, así que no ` +
        `se cierra: cerrar sin saberlo dejaría documentos fuera del libro para siempre.`);
    }
  }
  const sinAsentar = fuentes
    .map(([que, r, campo]) => [que, r[campo]])
    .filter(([, filas]) => filas.length > 0);

  if (sinAsentar.length > 0) {
    const detalle = sinAsentar.map(([que, filas]) =>
      // El tope es del listado, no del mes: si se alcanza, se dice «al menos»
      // en vez de afirmar una cifra que puede ser menor que la real.
      `${filas.length >= TOPE ? "al menos " : ""}${filas.length} ${que}`).join(", ");
    return fail("DOCUMENTOS_SIN_ASENTAR",
      `En ${mes} queda sin asentar: ${detalle}. Si se cierra ahora, no entran al ` +
      `libro nunca: contabilícelos, anúlelos, o cierre después de hacerlo.`,
      { mes, pendientes: sinAsentar.map(([que, filas]) =>
          ({ que, cuantos: filas.length, tope_alcanzado: filas.length >= TOPE })) });
  }

  db.prepare(`INSERT INTO acc_periods (organization_id, year, month, status, closed_by, closed_at)
    VALUES (?,?,?,'CERRADO',?,datetime('now'))
    ON CONFLICT(organization_id, year, month)
    DO UPDATE SET status='CERRADO', closed_by=excluded.closed_by, closed_at=excluded.closed_at`)
    .run(a.organizationId, y, m, userId);

  return { ok: true, year: y, month: m, status: "CERRADO" };
}

// Reabrir exige MOTIVO ESCRITO, y queda con autor y fecha. Reabrir un mes
// declarado es una decisión que alguien tiene que poder explicar después.
function reabrirPeriodo({ year, month, reason }, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const motivo = String(reason ?? "").trim();
  if (motivo.length < 10) {
    return fail("MOTIVO_REQUERIDO",
      "Reabrir un período cerrado exige motivo escrito: es un mes que pudo " +
      "haberse declarado ya, y alguien tendrá que explicar por qué se tocó.");
  }
  const p = db.prepare(`SELECT * FROM acc_periods
    WHERE organization_id = ? AND year = ? AND month = ?`)
    .get(a.organizationId, Number(year), Number(month));
  if (!p) return fail("PERIODO_NO_CERRADO", "Ese período no está cerrado: ya se puede escribir en él.");
  if (p.status !== "CERRADO") return fail("PERIODO_NO_CERRADO", "Ese período ya está abierto.");

  // El filtro de empresa va ACÁ y no se apoya en que la fila se leyó acotada
  // unas líneas arriba: una guarda vecina se borra en un refactor y la
  // escritura queda abierta sin que nada avise. Lo pidió la detectora.
  db.prepare(`UPDATE acc_periods SET status='ABIERTO', reopened_by=?,
    reopened_at=datetime('now'), reopen_reason=?
    WHERE id = ? AND organization_id = ?`)
    .run(userId, motivo, p.id, a.organizationId);
  return { ok: true, year: Number(year), month: Number(month), status: "ABIERTO" };
}

// ─── Comprobante de diario ──────────────────────────────────────────────────

// Valida las líneas contra el catálogo y la partida doble. Se usa al guardar
// (para avisar) y al contabilizar (para bloquear), así que devuelve el detalle
// en vez de un sí o un no: el que teclea necesita saber QUÉ línea está mal.
function revisarLineas(organizationId, lineas, currency) {
  const problemas = [];
  let debe = 0n, haber = 0n;

  if (!Array.isArray(lineas) || lineas.length === 0) {
    return { problemas: [{ linea: null, error: "SIN_LINEAS",
      detalle: "Un comprobante sin líneas no dice nada." }], debe: 0n, haber: 0n };
  }
  if (lineas.length < 2) {
    problemas.push({ linea: null, error: "UNA_SOLA_LINEA",
      detalle: "Una partida doble necesita al menos dos líneas: de dónde sale " +
               "y a dónde entra." });
  }

  lineas.forEach((l, i) => {
    const n = i + 1;
    const code = String(l.account_code ?? "").trim();
    const c = db.prepare(`SELECT * FROM acc_accounts
      WHERE organization_id = ? AND code = ?`).get(organizationId, code);

    if (!c) {
      problemas.push({ linea: n, error: "CUENTA_INEXISTENTE",
        detalle: `La cuenta '${code}' no está en el catálogo de esta empresa.` });
    } else if (!c.active) {
      problemas.push({ linea: n, error: "CUENTA_INACTIVA",
        detalle: `La cuenta '${code}' está inactiva.` });
    } else if (!c.postable) {
      problemas.push({ linea: n, error: "CUENTA_NO_IMPUTABLE",
        detalle: `'${code}' es un total de grupo y no recibe imputación: ` +
                 `cargarle directo deja el total del grupo contado dos veces.` });
    } else {
      if (c.requires_third_party && !l.third_party_id) {
        problemas.push({ linea: n, error: "TERCERO_REQUERIDO",
          detalle: `La cuenta '${code}' exige tercero: un saldo por cobrar sin ` +
                   `saber de quién no se puede cobrar.` });
      }
      if (c.requires_cost_center && !l.cost_center) {
        problemas.push({ linea: n, error: "CENTRO_DE_COSTO_REQUERIDO",
          detalle: `La cuenta '${code}' exige centro de costo.` });
      }
    }

    // Los importes entran como texto decimal o como unidades menores, y se
    // convierten con el motor de dinero: un centavo en coma flotante se pierde
    // al sumar mil filas, y un balance descuadrado por un centavo no se firma.
    let d = 0n, h = 0n;
    try {
      d = l.debit_minor !== undefined
        ? BigInt(l.debit_minor || 0)
        : (l.debit ? BigInt(money.toMinor(money.fromDecimal(l.debit, currency))) : 0n);
      h = l.credit_minor !== undefined
        ? BigInt(l.credit_minor || 0)
        : (l.credit ? BigInt(money.toMinor(money.fromDecimal(l.credit, currency))) : 0n);
    } catch (e) {
      problemas.push({ linea: n, error: "IMPORTE_ILEGIBLE", detalle: e.message });
    }

    if (d < 0n || h < 0n) {
      problemas.push({ linea: n, error: "IMPORTE_NEGATIVO",
        detalle: "Un importe negativo es la otra columna: póngalo como débito " +
                 "o como crédito, no en negativo." });
    }
    if (d > 0n && h > 0n) {
      problemas.push({ linea: n, error: "DEBITO_Y_CREDITO",
        detalle: "La misma línea no puede tener débito y crédito: así se cuadra " +
                 "un asiento que está mal." });
    }
    if (d === 0n && h === 0n) {
      problemas.push({ linea: n, error: "IMPORTE_CERO",
        detalle: "Una línea en cero no mueve nada: quítela." });
    }
    debe += d; haber += h;
  });

  if (debe !== haber) {
    problemas.push({ linea: null, error: "NO_CUADRA",
      detalle: `Los débitos suman ${debe} y los créditos ${haber} (en unidades ` +
               `menores): la diferencia es ${debe - haber}.` });
  }

  return { problemas, debe, haber };
}

function crearComprobante(b = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const f = String(b.voucher_date ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) {
    return fail("FECHA_INVALIDA", "La fecha del comprobante va como AAAA-MM-DD.");
  }
  const descripcion = String(b.description ?? "").trim();
  if (!descripcion) {
    return fail("DESCRIPCION_REQUERIDA",
      "Un asiento sin descripción no se puede revisar seis meses después.");
  }
  const currency = String(b.currency || "COP").toUpperCase();

  // El período se comprueba ANTES de validar las líneas: si el mes está
  // cerrado, que el asiento esté bien no cambia nada, y el que teclea tiene
  // que enterarse antes de escribir veinte líneas.
  const p = periodoDe(a.organizationId, f);
  if (p && p.status === "CERRADO") {
    return fail("PERIODO_CERRADO",
      `El período ${f.slice(0, 7)} está cerrado. Un mes cerrado pudo haberse ` +
      `declarado ya: si hay que corregirlo, se reabre con motivo escrito o se ` +
      `asienta en el mes abierto.`);
  }

  // ─── GOS-265 · EL ENLACE AL DOCUMENTO DE ORIGEN ─────────────────────────
  //
  // Se valida ANTES de las líneas, por el mismo motivo que el período: si el
  // origen está mal, que las veinte líneas cuadren no cambia nada.
  const origen = b.source_kind == null || String(b.source_kind).trim() === ""
    ? null : String(b.source_kind).trim().toUpperCase();
  const origenId = b.source_id == null || String(b.source_id).trim() === ""
    ? null : Number(b.source_id);

  if (origen !== null && !ORIGENES_DE_ASIENTO.includes(origen)) {
    return { ok: false, error: "ORIGEN_INVALIDO", raw: String(b.source_kind),
      valid: ORIGENES_DE_ASIENTO,
      detail: "El tipo de documento de origen va de la lista. Con texto libre, " +
              "dos asientos de la MISMA factura escritos distinto no se " +
              "reconocen como el mismo documento, y el control que impide " +
              "contabilizarla dos veces deja de verlos." };
  }
  // Medio enlace es peor que ninguno: un asiento que dice «viene de una
  // factura» sin decir de cuál no se puede rastrear ni se puede proteger del
  // doble conteo.
  if (origen !== null && origen !== "MANUAL"
      && (!Number.isInteger(origenId) || origenId <= 0)) {
    return { ok: false, error: "ORIGEN_SIN_DOCUMENTO", source_kind: origen,
      detail: `Un asiento de tipo ${origen} tiene que decir de QUÉ documento ` +
              `sale. Sin el número, no se puede rastrear ni se puede impedir ` +
              `que el mismo documento se contabilice dos veces.` };
  }
  if (origenId !== null && origen === null) {
    return { ok: false, error: "DOCUMENTO_SIN_ORIGEN", source_id: origenId,
      detail: "Llegó el número del documento pero no su tipo. Medio enlace no " +
              "sirve para rastrear nada." };
  }

  // Y se avisa ANTES de escribir, en vez de dejar que el índice único reviente
  // con un error que la persona no puede interpretar.
  if (origen !== null && origen !== "MANUAL" && origenId) {
    const ya = db.prepare(`SELECT id, voucher_code, status FROM acc_vouchers
       WHERE organization_id = ? AND source_kind = ? AND source_id = ?
         AND reverses_id IS NULL AND status <> 'ANULADO'`)
      .get(a.organizationId, origen, origenId);
    if (ya) {
      return { ok: false, error: "DOCUMENTO_YA_CONTABILIZADO",
        voucher_id: ya.id, voucher_code: ya.voucher_code, status: ya.status,
        detail: `Este documento ya produjo el comprobante ${ya.voucher_code ?? ya.id} ` +
                `(${ya.status}). Contabilizarlo otra vez lo contaría dos veces en ` +
                `el estado de resultados. Si ese asiento está mal, anúlelo o ` +
                `revérselo y vuelva a contabilizar.` };
    }
  }

  const { problemas, debe, haber } = revisarLineas(a.organizationId, b.lines, currency);
  const contabilizar = b.post === true;

  // La diferencia que importa: un BORRADOR descuadrado se guarda, porque se
  // está escribiendo. CONTABILIZAR descuadrado no.
  if (contabilizar && problemas.length) {
    return { ok: false, error: "NO_SE_PUEDE_CONTABILIZAR",
      detail: "El comprobante no cumple la partida doble o tiene líneas mal " +
              "imputadas. Se detalla cada una; puede guardarlo como borrador.",
      problemas };
  }
  // Lo que ni un borrador admite: una cuenta que no existe no se puede guardar
  // ni como intención, porque la línea no significa nada.
  const fatales = problemas.filter(x =>
    x.error === "CUENTA_INEXISTENTE" || x.error === "SIN_LINEAS" ||
    x.error === "IMPORTE_ILEGIBLE" || x.error === "DEBITO_Y_CREDITO");
  if (fatales.length) {
    return { ok: false, error: "LINEAS_INVALIDAS",
      detail: "Hay líneas que no significan nada ni como borrador.",
      problemas: fatales };
  }

  // La serie es POR EMPRESA: dos empresas del grupo no comparten numeración de
  // comprobantes, porque el número de un asiento es su identidad ante la
  // autoridad.
  const code = consecutivo.porPrefijoYAnio("CD", "acc_vouchers", "voucher_code",
    5, { organizationId: a.organizationId });

  const tx = db.transaction(() => {
    const info = db.prepare(`INSERT INTO acc_vouchers
      (organization_id, voucher_code, voucher_type, voucher_date, description,
       currency, status, source_kind, source_id, created_by, posted_by, posted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(a.organizationId, code, b.voucher_type || "DIARIO", f, descripcion,
           currency, contabilizar ? "CONTABILIZADO" : "BORRADOR",
           origen, origen === "MANUAL" ? null : origenId, userId,
           contabilizar ? userId : null,
           contabilizar ? new Date().toISOString() : null);

    const ins = db.prepare(`INSERT INTO acc_voucher_lines
      (voucher_id, line_no, account_code, debit_minor, credit_minor,
       third_party_kind, third_party_id, cost_center, notes)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    (b.lines || []).forEach((l, i) => {
      const d = l.debit_minor !== undefined ? Number(l.debit_minor || 0)
        : (l.debit ? Number(money.toMinor(money.fromDecimal(l.debit, currency))) : 0);
      const h = l.credit_minor !== undefined ? Number(l.credit_minor || 0)
        : (l.credit ? Number(money.toMinor(money.fromDecimal(l.credit, currency))) : 0);
      ins.run(info.lastInsertRowid, i + 1, String(l.account_code).trim(), d, h,
              l.third_party_kind || null, l.third_party_id || null,
              l.cost_center || null, l.notes || null);
    });
    return info.lastInsertRowid;
  });

  const id = tx();
  return { ok: true, id, voucher_code: code,
           status: contabilizar ? "CONTABILIZADO" : "BORRADOR",
           debe: String(debe), haber: String(haber),
           cuadra: debe === haber,
           avisos: problemas.length ? problemas : undefined };
}

// Contabilizar un borrador. Vuelve a validar TODO: entre que se guardó y que se
// contabiliza pudieron inactivarse cuentas o cerrarse el período.
function contabilizar(id, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const v = db.prepare(`SELECT * FROM acc_vouchers
    WHERE id = ? AND organization_id = ?`).get(Number(id), a.organizationId);
  if (!v) return fail("NO_ENCONTRADO", "Ese comprobante no es de esta empresa o no existe.");
  if (v.status === "CONTABILIZADO") {
    return fail("YA_CONTABILIZADO",
      "Ya está en el libro. Si hay que corregirlo, se reversa con otro " +
      "comprobante: editar un asiento contabilizado borra el rastro.");
  }
  if (v.status === "ANULADO") return fail("ANULADO", "Un comprobante anulado no se contabiliza.");

  const p = periodoDe(a.organizationId, v.voucher_date);
  if (p && p.status === "CERRADO") {
    return fail("PERIODO_CERRADO",
      `El período ${v.voucher_date.slice(0, 7)} se cerró después de que este ` +
      `borrador se creó. Reabrirlo exige motivo escrito.`);
  }

  const lineas = db.prepare(`SELECT * FROM acc_voucher_lines
    WHERE voucher_id = ? ORDER BY line_no`).all(v.id);
  const { problemas, debe, haber } = revisarLineas(a.organizationId, lineas, v.currency);
  if (problemas.length) {
    return { ok: false, error: "NO_SE_PUEDE_CONTABILIZAR",
      detail: "El comprobante no cumple la partida doble o tiene líneas mal " +
              "imputadas.", problemas };
  }

  db.prepare(`UPDATE acc_vouchers SET status='CONTABILIZADO', posted_by=?,
    posted_at=datetime('now') WHERE id = ? AND organization_id = ?`)
    .run(userId, v.id, a.organizationId);

  return { ok: true, id: v.id, voucher_code: v.voucher_code,
           status: "CONTABILIZADO", debe: String(debe), haber: String(haber) };
}

// Reversar: el ÚNICO camino para deshacer algo contabilizado. Crea otro
// comprobante con las columnas invertidas, y los dos quedan en el libro. Así
// el libro sigue diciendo lo que decía, y además dice que se corrigió.
function reversar(id, { reason, voucher_date } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const motivo = String(reason ?? "").trim();
  if (motivo.length < 10) {
    return fail("MOTIVO_REQUERIDO",
      "Reversar exige motivo escrito: el libro tiene que decir por qué se " +
      "corrigió, no solo que se corrigió.");
  }

  const v = db.prepare(`SELECT * FROM acc_vouchers
    WHERE id = ? AND organization_id = ?`).get(Number(id), a.organizationId);
  if (!v) return fail("NO_ENCONTRADO", "Ese comprobante no es de esta empresa o no existe.");
  if (v.status !== "CONTABILIZADO") {
    return fail("NO_CONTABILIZADO",
      "Solo se reversa lo que está en el libro. Un borrador se corrige o se anula.");
  }
  const ya = db.prepare(`SELECT id, voucher_code FROM acc_vouchers
    WHERE reverses_id = ? AND organization_id = ?`).get(v.id, a.organizationId);
  if (ya) {
    return fail("YA_REVERSADO",
      `Este comprobante ya fue reversado por ${ya.voucher_code}. Reversarlo dos ` +
      `veces duplicaría el movimiento en sentido contrario.`);
  }

  // La reversión se asienta en un período ABIERTO. Si el original está en un
  // mes cerrado, la corrección va al mes abierto: así es como se corrige un
  // mes declarado sin tocarlo.
  const f = /^\d{4}-\d{2}-\d{2}$/.test(String(voucher_date || "")) ? voucher_date : fecha.hoy();
  const p = periodoDe(a.organizationId, f);
  if (p && p.status === "CERRADO") {
    return fail("PERIODO_CERRADO",
      `El período ${f.slice(0, 7)} está cerrado: ponga la reversión en un mes abierto.`);
  }

  const lineas = db.prepare(`SELECT * FROM acc_voucher_lines
    WHERE voucher_id = ? ORDER BY line_no`).all(v.id);

  // La serie es POR EMPRESA: dos empresas del grupo no comparten numeración de
  // comprobantes, porque el número de un asiento es su identidad ante la
  // autoridad.
  const code = consecutivo.porPrefijoYAnio("CD", "acc_vouchers", "voucher_code",
    5, { organizationId: a.organizationId });

  const tx = db.transaction(() => {
    const info = db.prepare(`INSERT INTO acc_vouchers
      (organization_id, voucher_code, voucher_type, voucher_date, description,
       currency, status, source_kind, source_id, reverses_id, created_by,
       posted_by, posted_at)
      VALUES (?,?,'REVERSION',?,?,?,'CONTABILIZADO',?,?,?,?,?,datetime('now'))`)
      .run(a.organizationId, code, f,
           `REVERSIÓN de ${v.voucher_code}: ${motivo}`, v.currency,
           v.source_kind || null, v.source_id || null, v.id, userId, userId);

    const ins = db.prepare(`INSERT INTO acc_voucher_lines
      (voucher_id, line_no, account_code, debit_minor, credit_minor,
       third_party_kind, third_party_id, cost_center, notes)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    lineas.forEach((l, i) => {
      // Invertidas: lo que era débito es crédito. NO se niegan los importes,
      // porque un débito negativo no existe en un libro.
      ins.run(info.lastInsertRowid, i + 1, l.account_code,
              l.credit_minor, l.debit_minor,
              l.third_party_kind, l.third_party_id, l.cost_center,
              `reversa línea ${l.line_no} de ${v.voucher_code}`);
    });
    return info.lastInsertRowid;
  });

  const id2 = tx();
  return { ok: true, id: id2, voucher_code: code, reversa_a: v.voucher_code,
           status: "CONTABILIZADO" };
}

// Anular un BORRADOR. Lo contabilizado no se anula: se reversa.
function anularBorrador(id, { reason } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const v = db.prepare(`SELECT * FROM acc_vouchers
    WHERE id = ? AND organization_id = ?`).get(Number(id), a.organizationId);
  if (!v) return fail("NO_ENCONTRADO", "Ese comprobante no es de esta empresa o no existe.");
  if (v.status === "CONTABILIZADO") {
    return fail("ESTA_CONTABILIZADO",
      "Lo que está en el libro no se anula: se reversa, y las dos puntas quedan.");
  }
  db.prepare(`UPDATE acc_vouchers SET status='ANULADO', voided_by=?,
    voided_at=datetime('now'), void_reason=? WHERE id = ? AND organization_id = ?`)
    .run(userId, String(reason ?? "").trim() || null, v.id, a.organizationId);
  return { ok: true, id: v.id, status: "ANULADO" };
}

function comprobantes(userId, { status = null, from = null, to = null, limit = 100 } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const cond = ["organization_id = ?"]; const args = [a.organizationId];
  if (status) { cond.push("status = ?"); args.push(status); }
  if (from) { cond.push("voucher_date >= ?"); args.push(from); }
  if (to) { cond.push("voucher_date <= ?"); args.push(to); }
  const filas = db.prepare(`SELECT v.*,
      (SELECT COALESCE(SUM(l.debit_minor),0) FROM acc_voucher_lines l
         JOIN acc_vouchers p ON p.id = l.voucher_id
        WHERE l.voucher_id = v.id AND p.organization_id = v.organization_id) AS debe,
      (SELECT COALESCE(SUM(l.credit_minor),0) FROM acc_voucher_lines l
         JOIN acc_vouchers p ON p.id = l.voucher_id
        WHERE l.voucher_id = v.id AND p.organization_id = v.organization_id) AS haber
    FROM acc_vouchers v WHERE ${cond.join(" AND ")}
    ORDER BY voucher_date DESC, id DESC LIMIT ?`).all(...args, Math.min(Number(limit) || 100, 500));
  return { ok: true, comprobantes: filas };
}

function comprobante(id, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const v = db.prepare(`SELECT * FROM acc_vouchers
    WHERE id = ? AND organization_id = ?`).get(Number(id), a.organizationId);
  if (!v) return fail("NO_ENCONTRADO", "Ese comprobante no es de esta empresa o no existe.");
  const lineas = db.prepare(`SELECT l.*, a.name AS account_name
    FROM acc_voucher_lines l
    LEFT JOIN acc_accounts a ON a.code = l.account_code AND a.organization_id = ?
    WHERE l.voucher_id = ? ORDER BY l.line_no`).all(a.organizationId, v.id);
  const reversion = db.prepare(`SELECT id, voucher_code FROM acc_vouchers
    WHERE reverses_id = ? AND organization_id = ?`)
    .get(v.id, a.organizationId) || null;
  return { ok: true, comprobante: v, lineas, reversion };
}

// ─── Balance de prueba ──────────────────────────────────────────────────────
//
// Solo lo CONTABILIZADO. Un balance que incluyera borradores no es un balance:
// es una intención.
function balanceDePrueba(userId, { from = null, to = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const cond = ["v.organization_id = ?", "v.status = 'CONTABILIZADO'"];
  const args = [a.organizationId];
  if (from) { cond.push("v.voucher_date >= ?"); args.push(from); }
  if (to) { cond.push("v.voucher_date <= ?"); args.push(to); }

  // ─── GOS-285 · LA MONEDA ENTRA EN EL AGRUPAMIENTO ─────────────────────────
  //
  // Antes la suma era `SUM(l.debit_minor)` agrupada SOLO por cuenta, y el
  // comprobante lleva su propia moneda. Reproducido: un asiento de 100 COP y
  // otro de 100 USD daban un balance de 20000 unidades menores, sin decir de
  // qué, y con «cuadra: true» — la forma más peligrosa de este defecto, porque
  // el número parece correcto y nada avisa.
  //
  // No se convierte: convertir exigiría inventarme de dónde sale la tasa y con
  // qué fecha, y el número convertido ES el balance que alguien firma. Se
  // separa, que es la misma decisión que ya se tomó para la valorización del
  // inventario en GOS-103.
  const filas = db.prepare(`SELECT v.currency AS moneda, l.account_code AS code,
      c.name, c.nature,
      SUM(l.debit_minor) AS debe, SUM(l.credit_minor) AS haber
    FROM acc_voucher_lines l
    JOIN acc_vouchers v ON v.id = l.voucher_id
    LEFT JOIN acc_accounts c ON c.code = l.account_code AND c.organization_id = v.organization_id
    WHERE ${cond.join(" AND ")}
    GROUP BY v.currency, l.account_code, c.name, c.nature
    ORDER BY v.currency, l.account_code`).all(...args);

  const porMoneda = new Map();
  for (const f of filas) {
    const mon = String(f.moneda || "COP").toUpperCase();
    if (!porMoneda.has(mon)) porMoneda.set(mon, []);
    porMoneda.get(mon).push(f);
  }

  const bloque = (moneda, propias) => {
    let debe = 0, haber = 0;
    for (const f of propias) { debe += f.debe; haber += f.haber; }
    return {
      moneda,
      filas: propias.map(f => ({
        code: f.code, name: f.name, nature: f.nature, debe: f.debe, haber: f.haber,
        // El saldo se presenta del lado de la NATURALEZA de la cuenta: un activo
        // con saldo crédito es una señal, no un formato, y así se ve.
        saldo: f.nature === "CREDITO" ? f.haber - f.debe : f.debe - f.haber,
      })),
      total_debe: debe, total_haber: haber, cuadra: debe === haber,
      // Si el libro no cuadra, es un defecto del sistema, no del contador: cada
      // asiento se validó al contabilizarse. Se dice en voz alta.
      aviso: debe === haber ? null :
        `EL LIBRO NO CUADRA en ${moneda}: débitos ${debe} contra créditos ${haber}. ` +
        `Cada asiento se validó al contabilizarse, así que esto es un defecto ` +
        `del sistema y hay que reportarlo, no corregirlo a mano.`,
    };
  };

  const monedas = [...porMoneda.entries()]
    .map(([mon, propias]) => bloque(mon, propias))
    .sort((x, y) => x.moneda.localeCompare(y.moneda));

  // UNA moneda: la forma de siempre, con el nombre de la moneda añadido. Las
  // pantallas que ya leían `filas` y `total_debe` siguen leyendo lo mismo.
  if (monedas.length <= 1) {
    const u = monedas[0] || { moneda: null, filas: [], total_debe: 0, total_haber: 0,
                              cuadra: true, aviso: null };
    return { ok: true, monedas, ...u };
  }

  // VARIAS monedas: NO se devuelve un total único. Sumarlos sería el defecto, y
  // devolverlos en cero sería peor —se leería como «el libro está vacío»—, así
  // que los totales van en `null` y las pantallas los presentan como «—».
  //
  // `filas` va VACÍA y no en `null` a propósito: lo probé con `null` y una
  // pantalla que todavía hiciera `filas.map` se cae, y una pantalla caída es
  // una pantalla en blanco, que es justo lo que no puede pasar. Vacía más el
  // aviso falla visible: la tabla no muestra nada y encima dice por qué.
  return { ok: true, monedas, filas: [], total_debe: null, total_haber: null,
    cuadra: monedas.every(m => m.cuadra),
    aviso: `Hay asientos en ${monedas.length} monedas (` +
      `${monedas.map(m => m.moneda).join(", ")}). Cada una cuadra por separado y ` +
      `se presenta por separado: sumarlas daría un número que no significa nada. ` +
      `Consolidar en una sola moneda exige decidir qué tasa se usa y con qué ` +
      `fecha, y eso lo decide el contador, no el sistema.` };
}

// GOS-266 · `module.exports` vive AL FINAL del archivo.
//
// SEGUNDO CICLO SEGUIDO con este error. En GOS-264 agregué entradas a un
// `module.exports` que estaba en el medio del archivo y el módulo reventó al
// cargarse, porque las constantes nuevas se declaran después. Escribí el
// comentario explicándolo en `animalHealth.js` y lo volví a cometer acá al día
// siguiente. `node --check` no lo ve: es sintaxis válida.

// ═══ GOS-266 · EL MOTOR QUE APLICA REGLAS QUE NO AUTORIZA ═══════════════════
//
// EL HUECO, MEDIDO EN GOS-265
//
// Nada en la aplicación creaba un comprobante: las únicas llamadas a
// `crearComprobante` estaban en las pruebas y en la ruta. La factura que GOS
// emite no producía su asiento, ni la nómina, ni la caja menor. El libro
// existía, cuadraba la partida doble y cerraba períodos — y había que
// teclearlo aparte, o sea dos trabajos de digitación que van a discrepar.
//
// LO QUE ESTE MOTOR NO HACE, Y ES LA MITAD QUE IMPORTA
//
// No decide qué cuenta mueve cada documento. Eso lo decide el contador —es la
// pregunta P29— y el sistema no lo puede inventar: una cuenta equivocada
// produce un balance que PARECE correcto y está mal, que es el peor resultado
// posible, porque nadie va a ir a revisarlo.
//
// Así que el motor aplica las reglas que alguien configuró, y cuando falta una
// SE NIEGA Y DICE CUÁL FALTA. Nunca adivina una cuenta, nunca usa una «cuenta
// por defecto», nunca deja el asiento a medias. Es el mismo patrón que el
// dueño pidió para los requisitos sanitarios en P2: la lista la llena quien
// sabe, y el sistema la aplica.

// Los papeles que puede tener una línea de un documento. Lista cerrada, y es
// ESTRUCTURAL, no contable: son las partes que los documentos de GOS ya
// calculan —subtotal, impuesto, retención, total— no un criterio de a qué
// cuenta va cada una, que es lo que decide el contador.
//
// Cerrada porque con texto libre un papel mal escrito no encuentra su regla y
// el motor diría «falta configurar RETENCIN_FUENTE», que manda a buscar un
// error de configuración donde hay un error de tecleo.
const PAPELES_DE_LINEA = [
  "SUBTOTAL",            // la base, antes de impuestos
  "IVA",
  "IMPUESTO_CONSUMO",
  // GOS-267 · AGREGADOS, Y EL MOTIVO IMPORTA.
  //
  // `fe_documents` guarda los impuestos en UNA columna (`taxes`) y las
  // retenciones en UNA columna (`withholdings`). No las desglosa por tipo.
  //
  // Mapear ese agregado al papel `IVA` sería afirmar que todo el impuesto del
  // documento es IVA, y puede traer impuesto al consumo. Lo mismo con las
  // retenciones: fuente, IVA e ICA van a cuentas distintas y el documento no
  // dice cuánto es cada una.
  //
  // Así que el documento se asienta con lo que de verdad sabe: un papel de
  // impuestos y uno de retenciones. Si la contabilidad necesita el desglose
  // —y para declarar probablemente sí— hay que desglosarlo en la FACTURA
  // primero, y eso cambia el documento. Queda como pregunta P37.
  "IMPUESTOS",
  "RETENCIONES",
  // GOS-269 · `supplier_invoices` guarda un solo `deductions_minor`, y el
  // total se calcula como subtotal + impuestos − deducciones. Qué ES esa
  // deducción —una retención que GLV practica, o un descuento del
  // proveedor— el documento no lo dice, y van a cuentas distintas: la
  // retención es un pasivo con la DIAN, el descuento baja el costo.
  //
  // Así que el papel se llama por lo que es y la regla decide la cuenta.
  // Mapearlo a RETENCIONES afirmaría que toda deducción es una retención.
  // Si hace falta separarlos, hay que separarlos en el DOCUMENTO: es la
  // misma pregunta P37, del lado de las compras.
  "DEDUCCIONES",
  "RETENCION_FUENTE",
  "RETENCION_IVA",
  "RETENCION_ICA",
  "DESCUENTO",
  // GOS-292 · DOS PAPELES Y NO UNO, por el mismo motivo que `INGRESO` existe
  // aparte de `SUBTOTAL`: recibir un anticipo CREA un pasivo con el cliente, y
  // abonarlo a una factura lo CANCELA contra la cuenta por cobrar. Son los dos
  // lados de cosas distintas, y archivar el primero bajo el nombre del segundo
  // es el mal etiquetado que esta lista cerrada existe para evitar.
  "ANTICIPO_RECIBIDO",   // el pasivo que nace al recibir la plata (respuesta C1)
  // GOS-295 · El DERECHO que nace al entregarle un anticipo al transportador:
  // es un activo, no un pasivo, así que no comparte nombre con el de arriba.
  // Aparece en las DOS fuentes del anticipo de flete, con el lado que le ponga
  // cada regla: al desembolsar nace, al legalizar se cancela.
  "ANTICIPO_ENTREGADO",
  "ANTICIPO_APLICADO",   // el anticipo del cliente que se abona (respuesta C1)
  "TOTAL_POR_COBRAR",    // la contrapartida en una venta
  "TOTAL_POR_PAGAR",     // la contrapartida en una compra
  "GASTO",
  "COSTO",
  // GOS-270 · La contrapartida de una ENTRADA que no es una venta: intereses
  // que abona el banco, un reintegro, un ingreso que no pasó por factura. Sin
  // este papel, lo único que quedaba para un abono bancario era `SUBTOTAL`, y
  // archivar unos intereses bajo «subtotal» es el mal etiquetado que la lista
  // cerrada existe para evitar. La CUENTA la sigue decidiendo la regla.
  "INGRESO",
  "BANCO",
  "CAJA",
  "DIFERENCIA_EN_CAMBIO",
];

/** Las reglas configuradas, opcionalmente de un solo tipo de documento. */
function reglasDeContabilizacion(userId, { sourceKind = null, incluirInactivas = false } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;
  const cond = [];
  const params = [a.organizationId];
  if (sourceKind) { cond.push("r.source_kind = ?"); params.push(String(sourceKind).toUpperCase()); }
  // `r.active`, calificado: `acc_accounts` también tiene una columna `active`,
  // y con el JOIN la condición sin prefijo es ambigua. SQLite lo rechaza en
  // tiempo de consulta, no al preparar, así que solo se ve al llamar.
  if (!incluirInactivas) cond.push("r.active = 1");
  const extra = cond.length ? ` AND ${cond.join(" AND ")}` : "";
  return { ok: true, rules: db.prepare(
    `SELECT r.*, c.name AS account_name
       FROM acc_posting_rules r
       LEFT JOIN acc_accounts c
         ON c.organization_id = r.organization_id AND c.code = r.account_code
      WHERE r.organization_id = ?${extra}
      ORDER BY r.source_kind, r.line_role`).all(...params) };
}

/** Configura —o reemplaza— la regla de un papel de un tipo de documento. */
function guardarRegla(b = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const kind = String(b.source_kind ?? "").trim().toUpperCase();
  if (!ORIGENES_DE_ASIENTO.includes(kind) || kind === "MANUAL") {
    return { ok: false, error: "ORIGEN_INVALIDO", raw: String(b.source_kind ?? ""),
      valid: ORIGENES_DE_ASIENTO.filter(o => o !== "MANUAL"),
      detail: "La regla es para un tipo de documento del sistema. MANUAL no " +
              "lleva reglas: es el asiento que alguien teclea a mano." };
  }

  const papel = String(b.line_role ?? "").trim().toUpperCase();
  if (!PAPELES_DE_LINEA.includes(papel)) {
    return { ok: false, error: "PAPEL_INVALIDO", raw: String(b.line_role ?? ""),
      valid: PAPELES_DE_LINEA,
      detail: "El papel de la línea va de la lista. Con texto libre, un papel " +
              "mal escrito no encuentra su regla y el motor reportaría que " +
              "falta configurar algo que sí está configurado." };
  }

  const lado = String(b.side ?? "").trim().toUpperCase();
  if (lado !== "DEBITO" && lado !== "CREDITO") {
    return { ok: false, error: "LADO_INVALIDO", raw: String(b.side ?? ""),
      detail: "El lado es DEBITO o CREDITO. Es la mitad de la regla: la misma " +
              "cuenta al lado contrario invierte el asiento." };
  }

  const motivo = String(b.justification ?? "").trim();
  if (motivo.length < 10) {
    return { ok: false, error: "JUSTIFICACION_REQUERIDA",
      detail: "Escriba por qué esta parte del documento va a esa cuenta. Es lo " +
              "que se le responde a un revisor, y una regla sin motivo escrito " +
              "es una cuenta que nadie puede defender seis meses después." };
  }

  // La cuenta tiene que EXISTIR, ser de esta empresa y ser IMPUTABLE. Una
  // regla que apunta a una cuenta de agrupación produce asientos que el libro
  // mayor no puede presentar, y el error aparecería al contabilizar la primera
  // factura del mes en vez de al configurar.
  const codigo = String(b.account_code ?? "").trim();
  const cuenta = db.prepare(
    `SELECT code, name, postable, active FROM acc_accounts
      WHERE organization_id = ? AND code = ?`).get(a.organizationId, codigo);
  if (!cuenta) {
    return { ok: false, error: "CUENTA_NO_EXISTE", raw: codigo,
      detail: `La cuenta ${codigo} no está en el catálogo de esta empresa. ` +
              `Créela antes de apuntarle una regla.` };
  }
  if (!cuenta.postable) {
    return { ok: false, error: "CUENTA_NO_IMPUTABLE", raw: codigo,
      detail: `${codigo} ${cuenta.name} es una cuenta de agrupación: no recibe ` +
              `movimientos. Apunte la regla a una cuenta imputable, o el error ` +
              `aparecería al contabilizar y no al configurar.` };
  }
  if (cuenta.active === 0) {
    return { ok: false, error: "CUENTA_INACTIVA", raw: codigo,
      detail: `${codigo} ${cuenta.name} está inactiva.` };
  }

  const activa = b.active === undefined ? 1 : (b.active ? 1 : 0);
  const ya = db.prepare(
    `SELECT id FROM acc_posting_rules
      WHERE organization_id = ? AND source_kind = ? AND line_role = ?`)
    .get(a.organizationId, kind, papel);

  if (ya) {
    db.prepare(`UPDATE acc_posting_rules
        SET account_code = ?, side = ?, active = ?, justification = ?,
            updated_by = ?, updated_at = datetime('now')
      WHERE id = ? AND organization_id = ?`)
      .run(codigo, lado, activa, motivo, userId, ya.id, a.organizationId);
    return { ok: true, id: ya.id, reemplazada: true,
             source_kind: kind, line_role: papel, account_code: codigo, side: lado };
  }

  const info = db.prepare(`INSERT INTO acc_posting_rules
      (organization_id, source_kind, line_role, account_code, side, active,
       justification, created_by)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(a.organizationId, kind, papel, codigo, lado, activa, motivo, userId);
  return { ok: true, id: info.lastInsertRowid, reemplazada: false,
           source_kind: kind, line_role: papel, account_code: codigo, side: lado };
}

/**
 * Convierte un documento en comprobante aplicando las reglas configuradas.
 *
 * `importes` es `{ PAPEL: importe_en_unidades_menores }`. Los papeles en cero
 * se omiten: una factura sin IVA no necesita regla de IVA.
 */
function asentarDocumento(b = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const kind = String(b.source_kind ?? "").trim().toUpperCase();
  if (!ORIGENES_DE_ASIENTO.includes(kind) || kind === "MANUAL") {
    return { ok: false, error: "ORIGEN_INVALIDO", raw: String(b.source_kind ?? ""),
      valid: ORIGENES_DE_ASIENTO.filter(o => o !== "MANUAL") };
  }
  const docId = Number(b.source_id);
  if (!Number.isInteger(docId) || docId <= 0) {
    return { ok: false, error: "ORIGEN_SIN_DOCUMENTO",
      detail: "Hay que decir de qué documento sale el asiento, o no se puede " +
              "rastrear ni impedir que se contabilice dos veces." };
  }

  const importes = b.importes && typeof b.importes === "object" ? b.importes : {};
  const papeles = Object.keys(importes)
    .map(k => String(k).trim().toUpperCase())
    .filter(k => Number(importes[k] ?? importes[k.toLowerCase()]) !== 0);

  if (papeles.length === 0) {
    return { ok: false, error: "DOCUMENTO_SIN_IMPORTES",
      detail: "El documento no trae ninguna cifra distinta de cero: no hay " +
              "asiento que hacer." };
  }

  const desconocidos = papeles.filter(p => !PAPELES_DE_LINEA.includes(p));
  if (desconocidos.length) {
    return { ok: false, error: "PAPEL_INVALIDO", raw: desconocidos,
      valid: PAPELES_DE_LINEA,
      detail: `El documento trae papeles que el sistema no reconoce: ` +
              `${desconocidos.join(", ")}.` };
  }

  // ─── LA NEGATIVA, QUE ES EL VALOR DE TODO ESTO ───────────────────────────
  //
  // Si falta la regla de un papel, el asiento NO se hace y se dice cuál falta.
  // La alternativa —usar una cuenta por defecto, o dejar la línea fuera— da un
  // balance que parece correcto y está mal, y nadie va a ir a revisarlo.
  const reglas = new Map(
    db.prepare(`SELECT line_role, account_code, side FROM acc_posting_rules
         WHERE organization_id = ? AND source_kind = ? AND active = 1`)
      .all(a.organizationId, kind).map(r => [r.line_role, r]));

  const faltan = papeles.filter(p => !reglas.has(p));
  if (faltan.length) {
    return { ok: false, error: "FALTAN_REGLAS", source_kind: kind, faltan,
      detail: `No se puede contabilizar: falta configurar a qué cuenta va ` +
              `${faltan.join(", ")} en un documento de tipo ${kind}. El sistema ` +
              `no elige la cuenta por su cuenta: una cuenta equivocada produce ` +
              `un balance que parece correcto y está mal.` };
  }

  const lineas = papeles.map(p => {
    const r = reglas.get(p);
    const monto = Math.abs(Math.trunc(Number(importes[p] ?? importes[p.toLowerCase()])));
    return {
      account_code: r.account_code,
      ...(r.side === "DEBITO" ? { debit_minor: monto } : { credit_minor: monto }),
      notes: p,
    };
  });

  const debe = lineas.reduce((s, l) => s + (l.debit_minor || 0), 0);
  const haber = lineas.reduce((s, l) => s + (l.credit_minor || 0), 0);
  if (debe !== haber) {
    // Esto NO es un error de tecleo: es la configuración la que no cuadra, y
    // decirlo así manda a revisar las reglas en vez del documento.
    return { ok: false, error: "LAS_REGLAS_NO_CUADRAN",
      source_kind: kind, debito_minor: debe, credito_minor: haber,
      diferencia_minor: debe - haber,
      detail: `Con las reglas configuradas para ${kind}, este documento da ` +
              `${debe} al débito y ${haber} al crédito. No es un error del ` +
              `documento: revise los lados de las reglas de ${kind}.` };
  }

  // Se delega en `crearComprobante`, que ya valida la partida doble, el
  // período cerrado y —desde GOS-265— que el mismo documento no se contabilice
  // dos veces. Un segundo camino de escritura sería un segundo sitio donde
  // esas tres reglas se desincronizan.
  return crearComprobante({
    voucher_date: b.voucher_date,
    description: b.description,
    currency: b.currency,
    voucher_type: b.voucher_type || "DIARIO",
    source_kind: kind, source_id: docId,
    lines: lineas,
    post: b.post === true,
  }, userId);
}


// ═══ GOS-267 · LOS DOCUMENTOS EMITIDOS QUE TODAVÍA NO ESTÁN EN EL LIBRO ═════
//
// LO QUE NO ASUMO, Y POR QUÉ NO HAY CONTABILIZACIÓN AUTOMÁTICA TODAVÍA
//
// El motor de GOS-266 convierte un documento en asiento, y la pieza que
// faltaba era llamarlo desde la facturación. Pero eso exige decidir **cuándo
// se reconoce contablemente una factura**: al numerarla, al enviarla, o cuando
// la DIAN la acepta. Son momentos distintos y la diferencia cae entre dos
// meses cuando la factura se numera el 31 y se acepta el 1.
//
// Eso lo decide el contador —es parte de la pregunta P29, y queda como P38—.
// Contabilizar en el momento que me parezca produciría asientos fechados en el
// mes equivocado, y un mes ya declarado no se corrige: se reabre con motivo
// escrito o se asienta en el siguiente.
//
// Así que lo que se construye es lo que no depende de esa decisión: la lista
// de documentos emitidos que todavía no están en el libro, **con su importe ya
// mapeado por el servidor**, y la acción de asentarlos. Nadie vuelve a teclear
// un asiento, y el momento lo elige quien tiene que elegirlo.
//
// POR QUÉ ES UNA LISTA DERIVADA Y NO UNA TABLA
//
// «Está contabilizado» se responde comparando el documento contra
// `acc_vouchers` por su enlace de origen. Una tabla de «pendientes por
// contabilizar» sería una segunda verdad que se desincroniza con la primera:
// anular un asiento dejaría el documento marcado como contabilizado para
// siempre. Así, anular el asiento lo devuelve a la lista por construcción.

/**
 * Lo que un documento de venta aporta a cada papel del asiento, EN UNIDADES
 * MENORES.
 *
 * ─── GOS-277 · ACÁ ESTABA UN DEFECTO MÍO, DE GOS-267, Y ERA DE CIEN VECES ───
 *
 * El comentario de la primera versión decía «las cifras de `fe_documents`
 * vienen en unidades menores enteras, como todo el dinero de GOS». **Es
 * falso.** Esas cuatro columnas son `REAL` y `computeTotals` las calcula con
 * `money.toDecimal`, o sea en PESOS: diez millones de pesos se guardan como
 * 10000000, no como 1000000000.
 *
 * Así que el asiento recibía pesos donde esperaba centavos y **toda factura
 * contabilizada quedaba cien veces menor**: una venta de diez millones entraba
 * al libro como cien mil.
 *
 * Y MI PRUEBA NO LO ATRAPÓ, QUE ES LA PARTE QUE IMPORTA. La siembra ponía
 * `subtotal: 10000000` *pensando en centavos* y la aserción comprobaba
 * `10000000` centavos: la siembra y la afirmación compartían mi error, así que
 * medía mi suposición en vez del sistema. Una prueba cuyo arnés y cuya
 * aserción vienen del mismo malentendido no mide nada.
 *
 * Lo encontré siguiendo el defecto 14 de la auditoría —las notas crédito— que
 * me obligó a leer de qué unidad son esas columnas.
 *
 * La factura de proveedor (GOS-269) NO tiene este defecto: sus columnas se
 * llaman `subtotal_minor` y son `INTEGER`. El nombre de la columna fue lo que
 * me hizo comprobarlo allá y no acá.
 */
function importesDeFactura(fe) {
  const moneda = String(fe.currency || "COP").toUpperCase();
  // La conversión se hace UNA VEZ y con el motor de dinero, que conoce el
  // exponente de cada moneda. Multiplicar por 100 a mano acierta en el peso y
  // falla en cualquier moneda sin dos decimales.
  const aMenor = (v) => {
    const n = Number(v) || 0;
    return n === 0 ? 0 : money.toMinor(money.fromDecimal(n, moneda));
  };
  const i = {};
  // Los papeles en cero no se incluyen: una factura sin retenciones no
  // necesita regla de retenciones.
  if (aMenor(fe.subtotal))     i.SUBTOTAL = aMenor(fe.subtotal);
  if (aMenor(fe.taxes))        i.IMPUESTOS = aMenor(fe.taxes);
  if (aMenor(fe.withholdings)) i.RETENCIONES = aMenor(fe.withholdings);
  if (aMenor(fe.total))        i.TOTAL_POR_COBRAR = aMenor(fe.total);
  return i;
}

/**
 * Documentos de venta con número legal que todavía no produjeron asiento.
 * Trae el importe por papel y qué reglas faltan, para que la pantalla pueda
 * decir por qué uno no se puede asentar todavía.
 */
function documentosSinAsentar(userId, { limit = 100, mes = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;

  // Solo los que YA tienen número legal: un borrador sin consecutivo no es un
  // documento emitido y no tiene nada que hacer en el libro.
  //
  // El filtro de empresa va EN esta consulta, junto a la que trae las filas,
  // y no en una comprobación previa: es la convención del repositorio.
  const docs = db.prepare(`
    SELECT f.id, f.doc_type, f.full_number, f.issue_date, f.currency,
           f.client_name, f.client_nit, f.subtotal, f.taxes, f.withholdings,
           f.total, f.status
      FROM fe_documents f
     WHERE f.organization_id IS ?
       AND f.full_number IS NOT NULL
       AND f.status <> 'ANULADO'
       AND NOT EXISTS (
         SELECT 1 FROM acc_vouchers v
          WHERE v.organization_id = ?
            AND v.source_kind = 'FACTURA_ELECTRONICA'
            AND v.source_id = f.id
            AND v.reverses_id IS NULL
            AND v.status <> 'ANULADO')
       AND (? IS NULL OR substr(f.issue_date,1,7) = ?)
     ORDER BY f.issue_date DESC, f.id DESC
     LIMIT ?`).all(a.organizationId, a.organizationId, mes, mes,
          Math.min(Number(limit) || 100, 500));

  const reglas = new Set(
    db.prepare(`SELECT line_role FROM acc_posting_rules
         WHERE organization_id = ? AND source_kind = 'FACTURA_ELECTRONICA'
           AND active = 1`).all(a.organizationId).map(r => r.line_role));

  const cerrados = mesesCerrados(a.organizationId);
  return { ok: true, documentos: docs.map(f => {
    const importes = importesDeFactura(f);
    const faltan = Object.keys(importes).filter(p => !reglas.has(p));
    return {
      id: f.id, doc_type: f.doc_type, full_number: f.full_number,
      issue_date: f.issue_date, currency: f.currency,
      client_name: f.client_name, client_nit: f.client_nit,
      status: f.status,
      // GOS-277 · `total_minor` y no `total`: la columna está en PESOS y la
      // pantalla formatea unidades menores, así que devolver el valor crudo
      // mostraba la factura cien veces más pequeña. El nombre dice la unidad
      // justamente para que no se pueda volver a confundir.
      total_minor: (Number(f.total) || 0) === 0 ? 0
        : money.toMinor(money.fromDecimal(Number(f.total), String(f.currency || "COP").toUpperCase())),
      importes,
      // Lo que impide asentarlo, dicho ANTES de que alguien pulse el botón.
      reglas_que_faltan: faltan,
      // GOS-284 · «SU MES ESTÁ CERRADO», DICHO ANTES DEL CLIC.
      //
      // El documento SÍ se puede asentar: `asentarDocumento` acepta otra fecha
      // de comprobante, y asentarlo en el mes abierto es el tratamiento
      // correcto de un documento que llegó tarde. Lo que no se podía era
      // enterarse antes: el botón mandaba la fecha del documento y volvía con
      // PERIODO_CERRADO. Por eso esto NO apaga `se_puede_asentar` —apagarlo
      // sería mentir al revés— : avisa, y la pantalla pide la fecha.
      periodo_cerrado: cerrados.has(String(f.issue_date || "").slice(0, 7)),
      se_puede_asentar: faltan.length === 0,
    };
  }) };
}

/**
 * Asienta un documento de venta tomando sus cifras DEL DOCUMENTO, no del
 * cuerpo de la petición: las cifras del asiento tienen que ser las mismas que
 * las de la factura, y si se tecleasen aparte podrían no serlo.
 */
function asentarFactura(documentId, { voucherDate = null, post = true } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const fe = db.prepare(`
    SELECT id, doc_type, full_number, issue_date, currency, client_name,
           subtotal, taxes, withholdings, total, status
      FROM fe_documents
     WHERE id = ? AND organization_id IS ?`).get(Number(documentId), a.organizationId);
  // 404 y no 403: decir «no tiene permiso» ya revela que el documento existe.
  if (!fe) return fail("DOCUMENTO_NO_ENCONTRADO");

  if (!fe.full_number) {
    return fail("DOCUMENTO_SIN_NUMERAR",
      "Un borrador sin consecutivo no es un documento emitido: no tiene nada " +
      "que hacer en el libro todavía.");
  }
  if (fe.status === "ANULADO") {
    return fail("DOCUMENTO_ANULADO",
      "Un documento anulado no se asienta. Si ya estaba contabilizado, lo que " +
      "corresponde es reversar su asiento o emitir la nota crédito.");
  }

  const importes = importesDeFactura(fe);
  if (Object.keys(importes).length === 0) {
    return fail("DOCUMENTO_SIN_IMPORTES",
      `La factura ${fe.full_number} no trae ninguna cifra distinta de cero.`);
  }

  return asentarDocumento({
    source_kind: "FACTURA_ELECTRONICA", source_id: fe.id,
    // La fecha del asiento es la de EMISIÓN del documento por omisión, no la
    // de hoy: un asiento fechado el día que alguien se acordó de
    // contabilizarlo pone la venta en el mes equivocado.
    voucher_date: voucherDate || fe.issue_date,
    description: `${fe.doc_type} ${fe.full_number} · ${fe.client_name || "sin cliente"}`,
    currency: fe.currency, importes, post,
  }, userId);
}


// ═══ GOS-268 · LA CAJA MENOR AL LIBRO ═══════════════════════════════════════
//
// DOS COSAS QUE DECIDEN EL DISEÑO, Y NINGUNA ES UNA REGLA DE NEGOCIO MÍA
//
// 1. EL IMPORTE ESTÁ EN COMA FLOTANTE. `cj_documents.amount` es REAL, y todo
//    el dinero de GOS va en unidades menores ENTERAS justamente porque «un
//    centavo en coma flotante se pierde al sumar mil filas». El asiento
//    necesita el entero, así que la conversión se hace UNA VEZ, acá, con el
//    motor de dinero y el exponente de la moneda — no multiplicando por 100 a
//    mano, que da 12345.999999 en los casos que importan.
//
//    Y se pasa un NÚMERO, no una cadena: `fromDecimal("0.005", "COP")` lee el
//    punto como separador de miles y devuelve 5, que es correcto para un campo
//    tecleado por una persona y desastroso para un valor que ya es numérico.
//
// 2. LA CAJA CAMBIA DE LADO SEGÚN LA DIRECCIÓN. En un gasto (SALIDA) la caja
//    se acredita; en una reposición del fondo (ENTRADA) se debita. Por eso hay
//    dos tipos de documento en la lista de orígenes y no uno.
//
// QUÉ ESTADOS VAN AL LIBRO, Y POR QUÉ NO LOS ELIJO YO DEL TODO
//
// Un BORRADOR no es un documento —misma razón que una factura sin
// consecutivo—. Entre PRESENTADO, AUTORIZADO y PAGADO, el que compromete el
// gasto es la AUTORIZACIÓN, así que se asientan AUTORIZADO y PAGADO. Es el
// mismo asunto que P38 —en qué momento se reconoce— un documento más abajo: si
// el contador dice otra cosa, se cambia acá en un sitio.

/** Lo que un documento de caja menor aporta a cada papel del asiento. */
function importesDeCajaMenor(doc) {
  const moneda = String(doc.currency || "COP").toUpperCase();
  // `Number(...)` y no la cadena: el valor ya es numérico en la base, y
  // pasarlo como texto lo haría leer con la convención de miles.
  const menor = money.toMinor(money.fromDecimal(Number(doc.amount) || 0, moneda));
  if (menor === 0) return {};
  return String(doc.direction).toUpperCase() === "ENTRADA"
    // Reposición del fondo: entra plata a la caja y sale del banco.
    ? { CAJA: menor, BANCO: menor }
    // Gasto: sale plata de la caja contra el gasto.
    : { GASTO: menor, CAJA: menor };
}

/** El tipo de origen que le corresponde a un documento de caja menor. */
function origenDeCajaMenor(doc) {
  return String(doc.direction).toUpperCase() === "ENTRADA"
    ? "CAJA_MENOR_ENTRADA" : "CAJA_MENOR_SALIDA";
}

const ESTADOS_DE_CAJA_ASENTABLES = ["AUTORIZADO", "PAGADO"];

/**
 * Documentos de caja menor autorizados o pagados que todavía no produjeron
 * asiento. Misma forma que la lista de facturas, y DERIVADA por el mismo
 * motivo: anular el asiento devuelve el documento a la lista.
 */
function cajaMenorSinAsentar(userId, { limit = 100, mes = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;

  // El filtro de empresa va EN esta consulta y escrito literalmente, junto a
  // las filas que trae: es la convención del repositorio y lo que la detectora
  // de aislamiento puede ver.
  const docs = db.prepare(`
    SELECT c.id, c.doc_number, c.doc_type, c.direction, c.doc_date, c.currency,
           c.amount, c.concept, c.counterparty_name, c.area, c.state
      FROM cj_documents c
     WHERE c.organization_id IS ?
       AND c.state IN ('AUTORIZADO','PAGADO')
       AND NOT EXISTS (
         SELECT 1 FROM acc_vouchers v
          WHERE v.organization_id = ?
            AND v.source_kind IN ('CAJA_MENOR_SALIDA','CAJA_MENOR_ENTRADA')
            AND v.source_id = c.id
            AND v.reverses_id IS NULL
            AND v.status <> 'ANULADO')
       AND (? IS NULL OR substr(c.doc_date,1,7) = ?)
     ORDER BY c.doc_date DESC, c.id DESC
     LIMIT ?`).all(a.organizationId, a.organizationId, mes, mes,
          Math.min(Number(limit) || 100, 500));

  const reglas = db.prepare(`SELECT source_kind, line_role FROM acc_posting_rules
       WHERE organization_id = ? AND active = 1
         AND source_kind IN ('CAJA_MENOR_SALIDA','CAJA_MENOR_ENTRADA')`)
    .all(a.organizationId);
  const porOrigen = new Map();
  for (const r of reglas) {
    if (!porOrigen.has(r.source_kind)) porOrigen.set(r.source_kind, new Set());
    porOrigen.get(r.source_kind).add(r.line_role);
  }

  const cerrados = mesesCerrados(a.organizationId);
  return { ok: true, documentos: docs.map(c => {
    const origen = origenDeCajaMenor(c);
    const importes = importesDeCajaMenor(c);
    const puestas = porOrigen.get(origen) || new Set();
    const faltan = Object.keys(importes).filter(p => !puestas.has(p));
    return {
      id: c.id, doc_number: c.doc_number, doc_type: c.doc_type,
      direction: c.direction, doc_date: c.doc_date, currency: c.currency,
      amount: c.amount, concept: c.concept,
      counterparty_name: c.counterparty_name, area: c.area, state: c.state,
      source_kind: origen, importes,
      reglas_que_faltan: faltan,
      // GOS-284 · «SU MES ESTÁ CERRADO», DICHO ANTES DEL CLIC.
      //
      // El documento SÍ se puede asentar: `asentarDocumento` acepta otra fecha
      // de comprobante, y asentarlo en el mes abierto es el tratamiento
      // correcto de un documento que llegó tarde. Lo que no se podía era
      // enterarse antes: el botón mandaba la fecha del documento y volvía con
      // PERIODO_CERRADO. Por eso esto NO apaga `se_puede_asentar` —apagarlo
      // sería mentir al revés— : avisa, y la pantalla pide la fecha.
      periodo_cerrado: cerrados.has(String(c.doc_date || "").slice(0, 7)),
      se_puede_asentar: faltan.length > 0 ? false : Object.keys(importes).length > 0,
    };
  }) };
}

/** Asienta un documento de caja menor tomando sus cifras DEL DOCUMENTO. */
function asentarCajaMenor(documentId, { voucherDate = null, post = true } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const c = db.prepare(`
    SELECT id, doc_number, doc_type, direction, doc_date, currency, amount,
           concept, counterparty_name, state
      FROM cj_documents
     WHERE id = ? AND organization_id IS ?`).get(Number(documentId), a.organizationId);
  // 404 y no 403: decir «no tiene permiso» ya revela que el documento existe.
  if (!c) return fail("DOCUMENTO_NO_ENCONTRADO");

  if (!ESTADOS_DE_CAJA_ASENTABLES.includes(String(c.state).toUpperCase())) {
    return { ok: false, error: "ESTADO_NO_ASENTABLE", state: c.state,
      valid: ESTADOS_DE_CAJA_ASENTABLES,
      detail: `El documento está en ${c.state}. Al libro van los AUTORIZADOS y ` +
              `los PAGADOS: un borrador no compromete el gasto, y uno anulado ` +
              `no lo comprometió nunca.` };
  }

  const importes = importesDeCajaMenor(c);
  if (Object.keys(importes).length === 0) {
    return fail("DOCUMENTO_SIN_IMPORTES",
      `El documento ${c.doc_number} no trae importe distinto de cero.`);
  }

  return asentarDocumento({
    source_kind: origenDeCajaMenor(c), source_id: c.id,
    // La fecha del DOCUMENTO, no la de hoy: un gasto fechado el día en que
    // alguien se acordó de contabilizarlo cae en el mes equivocado.
    voucher_date: voucherDate || String(c.doc_date || "").slice(0, 10),
    description: `${c.doc_type} ${c.doc_number} · ` +
                 `${c.concept || c.counterparty_name || "caja menor"}`,
    currency: c.currency, importes, post,
  }, userId);
}


// ═══ GOS-292 · EL ANTICIPO DEL CLIENTE AL LIBRO ═════════════════════════════
//
// GOS-291 construyó el anticipo con la respuesta C1 del dueño, y lo dejó fuera
// del libro: la plata entraba al sistema y la contabilidad no se enteraba.
//
// Son DOS hechos y por eso dos caminos. Recibir el anticipo hace entrar dinero
// y nacer un pasivo con el cliente; abonarlo a la factura cruza ese pasivo
// contra la cuenta por cobrar. Con un solo camino, el pasivo quedaría abierto
// para siempre aunque la factura ya esté cobrada.
//
// Las CUENTAS las sigue decidiendo el contador con sus reglas: acá solo se dice
// qué papel juega cada importe.

/** Los importes de un anticipo recibido, por papel de línea. */
function importesDeAnticipo(ant) {
  const menor = Number(ant.amount_minor) || 0;
  if (menor === 0) return {};
  // Entra plata al banco y nace el pasivo con el cliente. Los LADOS los pone la
  // regla: acá no se afirma cuál debita.
  return { BANCO: menor, ANTICIPO_RECIBIDO: menor };
}

/** Los importes de un abono de anticipo a una factura. */
function importesDeAbono(ab) {
  const menor = Number(ab.amount_minor) || 0;
  if (menor === 0) return {};
  // Se cancela el pasivo contra la cuenta por cobrar. No entra ni sale plata:
  // es una reclasificación, y por eso no toca banco.
  return { ANTICIPO_APLICADO: menor, TOTAL_POR_COBRAR: menor };
}

/**
 * Los anticipos de clientes que todavía no están en el libro.
 *
 * Derivada, como las otras cuatro: anular el asiento devuelve el anticipo a la
 * lista por construcción. Una tabla de pendientes sería una segunda verdad.
 */
function anticiposSinAsentar(userId, { limit = 100, mes = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const filas = db.prepare(`
    SELECT av.id, av.advance_code, av.received_at, av.currency, av.amount_minor,
           av.support_ref, av.concept, av.status, c.name AS client_name
      FROM client_advances av
      LEFT JOIN clients c ON c.id = av.client_id
     WHERE av.organization_id IS ?
       AND av.status NOT IN ('ANULADO','DEVUELTO')
       AND NOT EXISTS (
         SELECT 1 FROM acc_vouchers v
          WHERE v.organization_id = ?
            AND v.source_kind = 'ANTICIPO_DE_CLIENTE'
            AND v.source_id = av.id
            AND v.reverses_id IS NULL
            AND v.status <> 'ANULADO')
       AND (? IS NULL OR substr(av.received_at,1,7) = ?)
     ORDER BY av.received_at DESC, av.id DESC
     LIMIT ?`).all(a.organizationId, a.organizationId, mes, mes,
                   Math.min(Number(limit) || 100, 500));

  const reglas = new Set(
    db.prepare(`SELECT line_role FROM acc_posting_rules
         WHERE organization_id = ? AND source_kind = 'ANTICIPO_DE_CLIENTE'
           AND active = 1`).all(a.organizationId).map(r => r.line_role));
  const cerrados = mesesCerrados(a.organizationId);

  return { ok: true, documentos: filas.map(f => {
    const importes = importesDeAnticipo(f);
    const faltan = Object.keys(importes).filter(p => !reglas.has(p));
    return {
      id: f.id, advance_code: f.advance_code, received_at: f.received_at,
      client_name: f.client_name, currency: f.currency,
      support_ref: f.support_ref, concept: f.concept, status: f.status,
      total_minor: Number(f.amount_minor) || 0,
      importes, reglas_que_faltan: faltan,
      periodo_cerrado: cerrados.has(String(f.received_at || "").slice(0, 7)),
      se_puede_asentar: faltan.length === 0 && Object.keys(importes).length > 0,
    };
  }) };
}

function asentarAnticipo(advanceId, { voucherDate = null, post = true } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const av = db.prepare(`SELECT av.*, c.name AS client_name
      FROM client_advances av
      LEFT JOIN clients c ON c.id = av.client_id
     WHERE av.id = ? AND av.organization_id IS ?`)
    .get(Number(advanceId), a.organizationId);
  if (!av) return fail("DOCUMENTO_NO_ENCONTRADO");

  if (["ANULADO", "DEVUELTO"].includes(String(av.status).toUpperCase())) {
    return fail("ESTADO_NO_ASENTABLE",
      `El anticipo está ${av.status}: no entró plata que contabilizar, o salió.`);
  }

  const importes = importesDeAnticipo(av);
  if (Object.keys(importes).length === 0) {
    return fail("DOCUMENTO_SIN_IMPORTES",
      `El anticipo ${av.advance_code} no trae importe.`);
  }

  return asentarDocumento({
    source_kind: "ANTICIPO_DE_CLIENTE", source_id: av.id,
    // La fecha en que ENTRÓ la plata, no la de hoy: un anticipo fechado el día
    // en que alguien se acordó de contabilizarlo cae en el mes equivocado.
    voucher_date: voucherDate || String(av.received_at || "").slice(0, 10),
    description: `Anticipo ${av.advance_code} · ${av.client_name || "cliente"} · ` +
                 `soporte ${av.support_ref}`,
    currency: av.currency, importes, post,
  }, userId);
}

/** Los abonos de anticipo a facturas que todavía no están en el libro. */
function abonosSinAsentar(userId, { limit = 100, mes = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;

  // El alcance se deriva del anticipo, que sí tiene empresa: la tabla de
  // aplicaciones no la tiene, y apoyarse en una lectura previa es el patrón
  // «salvado por el vecindario».
  const filas = db.prepare(`
    SELECT ap.id, ap.amount_minor, ap.applied_at, av.advance_code, av.currency,
           av.support_ref, f.full_number
      FROM client_advance_applications ap
      JOIN client_advances av ON av.id = ap.advance_id
      LEFT JOIN fe_documents f ON f.id = ap.document_id
     WHERE av.organization_id IS ?
       AND ap.reversed_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM acc_vouchers v
          WHERE v.organization_id = ?
            AND v.source_kind = 'ABONO_DE_ANTICIPO'
            AND v.source_id = ap.id
            AND v.reverses_id IS NULL
            AND v.status <> 'ANULADO')
       AND (? IS NULL OR substr(ap.applied_at,1,7) = ?)
     ORDER BY ap.id DESC
     LIMIT ?`).all(a.organizationId, a.organizationId, mes, mes,
                   Math.min(Number(limit) || 100, 500));

  const reglas = new Set(
    db.prepare(`SELECT line_role FROM acc_posting_rules
         WHERE organization_id = ? AND source_kind = 'ABONO_DE_ANTICIPO'
           AND active = 1`).all(a.organizationId).map(r => r.line_role));
  const cerrados = mesesCerrados(a.organizationId);

  return { ok: true, documentos: filas.map(f => {
    const importes = importesDeAbono(f);
    const faltan = Object.keys(importes).filter(p => !reglas.has(p));
    return {
      id: f.id, advance_code: f.advance_code, full_number: f.full_number,
      applied_at: f.applied_at, currency: f.currency, support_ref: f.support_ref,
      total_minor: Number(f.amount_minor) || 0,
      importes, reglas_que_faltan: faltan,
      periodo_cerrado: cerrados.has(String(f.applied_at || "").slice(0, 7)),
      se_puede_asentar: faltan.length === 0 && Object.keys(importes).length > 0,
    };
  }) };
}

function asentarAbono(applicationId, { voucherDate = null, post = true } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const ap = db.prepare(`SELECT ap.*, av.advance_code, av.currency, av.support_ref,
        f.full_number
      FROM client_advance_applications ap
      JOIN client_advances av ON av.id = ap.advance_id
      LEFT JOIN fe_documents f ON f.id = ap.document_id
     WHERE ap.id = ? AND av.organization_id IS ?`)
    .get(Number(applicationId), a.organizationId);
  if (!ap) return fail("DOCUMENTO_NO_ENCONTRADO");

  if (ap.reversed_at) {
    return fail("ESTADO_NO_ASENTABLE",
      "Ese abono está reversado: contabilizarlo abonaría algo que se deshizo.");
  }

  const importes = importesDeAbono(ap);
  if (Object.keys(importes).length === 0) {
    return fail("DOCUMENTO_SIN_IMPORTES", "Ese abono no trae importe.");
  }

  return asentarDocumento({
    source_kind: "ABONO_DE_ANTICIPO", source_id: ap.id,
    voucher_date: voucherDate || String(ap.applied_at || "").slice(0, 10),
    description: `Abono del anticipo ${ap.advance_code} a la factura ` +
                 `${ap.full_number || "(sin número)"} · soporte ${ap.support_ref}`,
    currency: ap.currency, importes, post,
  }, userId);
}


// ═══ GOS-295 · EL ANTICIPO DE FLETE AL LIBRO ════════════════════════════════
//
// GOS-294 le dio al anticipo de flete el ciclo que su esquema declaraba
// —aprobar y desembolsar— y lo dejó fuera del libro, igual que GOS-291 dejó el
// del cliente. Es plata que SALE al transportador y la contabilidad no se
// enteraba.
//
// LOS DOS MOMENTOS, Y POR QUÉ SON DOS FUENTES
//
//   DESEMBOLSAR  ->  sale plata del banco y nace un DERECHO: el transportador
//                    le debe a GLV el soporte del gasto
//   LEGALIZAR    ->  ese derecho se cancela contra el COSTO del flete
//
// Es el espejo del anticipo del cliente, y por eso el papel es otro: aquél crea
// un pasivo, éste un activo, y archivar los dos bajo el mismo nombre es el mal
// etiquetado que la lista cerrada existe para evitar.
//
// LO QUE SOLO SE PUEDE ASENTAR DESEMBOLSADO
//
// Un anticipo SOLICITADO o APROBADO no movió plata todavía. Contabilizarlo
// sacaría del banco un dinero que no ha salido.

const ESTADOS_DE_FLETE_ASENTABLES = ["DESEMBOLSADO"];

/** Los importes de un anticipo de flete desembolsado, por papel de línea. */
function importesDeAnticipoDeFlete(a) {
  const moneda = String(a.currency || "COP").toUpperCase();
  const menor = money.toMinor(money.fromDecimal(Number(a.advance_value) || 0, moneda));
  if (menor === 0) return {};
  // Sale plata del banco y nace el derecho contra el transportador.
  return { BANCO: menor, ANTICIPO_ENTREGADO: menor };
}

/** Los importes de una legalización, por papel de línea. */
function importesDeLegalizacion(l, moneda) {
  const m = String(moneda || "COP").toUpperCase();
  const menor = money.toMinor(money.fromDecimal(Number(l.value) || 0, m));
  if (menor === 0) return {};
  // El derecho se cancela contra el costo del flete. No sale plata: lo que
  // cambia es qué era ese dinero.
  return { COSTO: menor, ANTICIPO_ENTREGADO: menor };
}

/** Los anticipos de flete desembolsados que todavía no están en el libro. */
function anticiposDeFleteSinAsentar(userId, { limit = 100, mes = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const filas = db.prepare(`
    SELECT av.id, av.advance_code, av.carrier_name, av.disbursed_at, av.currency,
           av.advance_value, av.concept, av.status
      FROM ct_advances av
     WHERE av.organization_id IS ?
       AND av.status = 'DESEMBOLSADO'
       AND NOT EXISTS (
         SELECT 1 FROM acc_vouchers v
          WHERE v.organization_id = ?
            AND v.source_kind = 'ANTICIPO_DE_FLETE'
            AND v.source_id = av.id
            AND v.reverses_id IS NULL
            AND v.status <> 'ANULADO')
       AND (? IS NULL OR substr(av.disbursed_at,1,7) = ?)
     ORDER BY av.disbursed_at DESC, av.id DESC
     LIMIT ?`).all(a.organizationId, a.organizationId, mes, mes,
                   Math.min(Number(limit) || 100, 500));

  const reglas = new Set(
    db.prepare(`SELECT line_role FROM acc_posting_rules
         WHERE organization_id = ? AND source_kind = 'ANTICIPO_DE_FLETE'
           AND active = 1`).all(a.organizationId).map(r => r.line_role));
  const cerrados = mesesCerrados(a.organizationId);

  return { ok: true, documentos: filas.map(f => {
    const importes = importesDeAnticipoDeFlete(f);
    const faltan = Object.keys(importes).filter(p => !reglas.has(p));
    return {
      id: f.id, advance_code: f.advance_code, carrier_name: f.carrier_name,
      disbursed_at: f.disbursed_at, currency: f.currency, concept: f.concept,
      status: f.status,
      total_minor: Object.values(importes)[0] ?? 0,
      importes, reglas_que_faltan: faltan,
      periodo_cerrado: cerrados.has(String(f.disbursed_at || "").slice(0, 7)),
      se_puede_asentar: faltan.length === 0 && Object.keys(importes).length > 0,
    };
  }) };
}

function asentarAnticipoDeFlete(advanceId, { voucherDate = null, post = true } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const av = db.prepare(`SELECT id, advance_code, carrier_name, disbursed_at,
        currency, advance_value, concept, status
      FROM ct_advances WHERE id = ? AND organization_id IS ?`)
    .get(Number(advanceId), a.organizationId);
  if (!av) return fail("DOCUMENTO_NO_ENCONTRADO");

  if (!ESTADOS_DE_FLETE_ASENTABLES.includes(String(av.status).toUpperCase())) {
    return fail("ESTADO_NO_ASENTABLE",
      `El anticipo está ${av.status}. Al libro va el DESEMBOLSADO: uno solicitado ` +
      `o aprobado todavía no movió plata, y asentarlo sacaría del banco un dinero ` +
      `que no ha salido.`,
      { status: av.status, valid: ESTADOS_DE_FLETE_ASENTABLES });
  }

  const importes = importesDeAnticipoDeFlete(av);
  if (Object.keys(importes).length === 0) {
    return fail("DOCUMENTO_SIN_IMPORTES", `El anticipo ${av.advance_code} no trae valor.`);
  }

  return asentarDocumento({
    source_kind: "ANTICIPO_DE_FLETE", source_id: av.id,
    // La fecha del DESEMBOLSO, no la de hoy: el dinero salió ese día.
    voucher_date: voucherDate || String(av.disbursed_at || "").slice(0, 10),
    description: `Anticipo de flete ${av.advance_code} · ` +
                 `${av.carrier_name || "transportador"} · ${av.concept || "sin concepto"}`,
    currency: av.currency || "COP", importes, post,
  }, userId);
}

/** Las legalizaciones que todavía no están en el libro. */
function legalizacionesSinAsentar(userId, { limit = 100, mes = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;

  // El alcance se deriva del anticipo, que sí tiene empresa: la tabla de
  // legalizaciones no la tiene, y apoyarse en una lectura previa es el patrón
  // «salvado por el vecindario» que esta semana ya costó dos arreglos.
  const filas = db.prepare(`
    SELECT l.id, l.value, l.evidence_ref, l.evidence_type, l.settled_at,
           av.advance_code, av.carrier_name, av.currency
      FROM ct_advance_settlements l
      JOIN ct_advances av ON av.id = l.advance_id
     WHERE av.organization_id IS ?
       AND NOT EXISTS (
         SELECT 1 FROM acc_vouchers v
          WHERE v.organization_id = ?
            AND v.source_kind = 'LEGALIZACION_DE_ANTICIPO'
            AND v.source_id = l.id
            AND v.reverses_id IS NULL
            AND v.status <> 'ANULADO')
       AND (? IS NULL OR substr(l.settled_at,1,7) = ?)
     ORDER BY l.id DESC
     LIMIT ?`).all(a.organizationId, a.organizationId, mes, mes,
                   Math.min(Number(limit) || 100, 500));

  const reglas = new Set(
    db.prepare(`SELECT line_role FROM acc_posting_rules
         WHERE organization_id = ? AND source_kind = 'LEGALIZACION_DE_ANTICIPO'
           AND active = 1`).all(a.organizationId).map(r => r.line_role));
  const cerrados = mesesCerrados(a.organizationId);

  return { ok: true, documentos: filas.map(f => {
    const importes = importesDeLegalizacion(f, f.currency);
    const faltan = Object.keys(importes).filter(p => !reglas.has(p));
    return {
      id: f.id, advance_code: f.advance_code, carrier_name: f.carrier_name,
      evidence_ref: f.evidence_ref, evidence_type: f.evidence_type,
      settled_at: f.settled_at, currency: f.currency,
      total_minor: Object.values(importes)[0] ?? 0,
      importes, reglas_que_faltan: faltan,
      periodo_cerrado: cerrados.has(String(f.settled_at || "").slice(0, 7)),
      se_puede_asentar: faltan.length === 0 && Object.keys(importes).length > 0,
    };
  }) };
}

function asentarLegalizacion(settlementId, { voucherDate = null, post = true } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const l = db.prepare(`SELECT l.*, av.advance_code, av.carrier_name, av.currency
      FROM ct_advance_settlements l
      JOIN ct_advances av ON av.id = l.advance_id
     WHERE l.id = ? AND av.organization_id IS ?`)
    .get(Number(settlementId), a.organizationId);
  if (!l) return fail("DOCUMENTO_NO_ENCONTRADO");

  const importes = importesDeLegalizacion(l, l.currency);
  if (Object.keys(importes).length === 0) {
    return fail("DOCUMENTO_SIN_IMPORTES", "Esa legalización no trae valor.");
  }

  return asentarDocumento({
    source_kind: "LEGALIZACION_DE_ANTICIPO", source_id: l.id,
    voucher_date: voucherDate || String(l.settled_at || "").slice(0, 10),
    description: `Legalización del anticipo ${l.advance_code} · ` +
                 `${l.carrier_name || "transportador"} · soporte ${l.evidence_ref}`,
    currency: l.currency || "COP", importes, post,
  }, userId);
}


// ═══ GOS-269 · LA FACTURA DE PROVEEDOR AL LIBRO ═════════════════════════════
//
// Esta ya guarda el dinero en unidades menores ENTERAS, así que no hay
// conversión que hacer —al contrario de la caja menor, que estaba en coma
// flotante—. Lo que sí hay que respetar es qué significa cada cifra.
//
// `total_minor = subtotal + impuestos − deducciones`, calculado por el propio
// servicio. Así que el asiento cuadra por construcción:
//
//   débito  = subtotal + impuestos
//   crédito = deducciones + total = deducciones + subtotal + impuestos − deducciones
//
// y los dos lados dan subtotal + impuestos. No es una coincidencia que haya
// que comprobar: es la identidad del documento, y la prueba la afirma para que
// si alguien cambia la fórmula del total, el asiento no empiece a descuadrar
// en silencio.
//
// QUÉ ESTADOS VAN AL LIBRO
//
// APROBADA y PAGADA. Una factura RECIBIDA o EN_REVISION no es todavía un
// pasivo aceptado —puede rechazarse— y una RECHAZADA no lo fue nunca. Mismo
// criterio que la caja menor: lo que compromete es la aprobación.

const ESTADOS_DE_PROVEEDOR_ASENTABLES = ["APROBADA", "PAGADA"];

/** Lo que una factura de proveedor aporta a cada papel del asiento. */
function importesDeFacturaDeProveedor(f) {
  const i = {};
  if (Number(f.subtotal_minor))   i.SUBTOTAL = Number(f.subtotal_minor);
  if (Number(f.taxes_minor))      i.IMPUESTOS = Number(f.taxes_minor);
  if (Number(f.deductions_minor)) i.DEDUCCIONES = Number(f.deductions_minor);
  if (Number(f.total_minor))      i.TOTAL_POR_PAGAR = Number(f.total_minor);
  return i;
}

/**
 * Facturas de proveedor aprobadas o pagadas que todavía no produjeron asiento.
 * DERIVADA, por el mismo motivo que las demás: anular el asiento devuelve el
 * documento a la lista.
 */
function proveedoresSinAsentar(userId, { limit = 100, mes = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;

  // El filtro de empresa va EN esta consulta y escrito literalmente, junto a
  // las filas que trae: convención del repositorio y lo que la detectora de
  // aislamiento puede ver.
  const docs = db.prepare(`
    SELECT f.id, f.supplier_number, f.issue_date, f.currency, f.subtotal_minor,
           f.taxes_minor, f.deductions_minor, f.total_minor, f.state,
           f.area_code, f.route, s.legal_name AS supplier_name
      FROM supplier_invoices f
      LEFT JOIN suppliers s ON s.id = f.supplier_id
     WHERE f.organization_id IS ?
       AND f.state IN ('APROBADA','PAGADA')
       AND NOT EXISTS (
         SELECT 1 FROM acc_vouchers v
          WHERE v.organization_id = ?
            AND v.source_kind = 'FACTURA_DE_PROVEEDOR'
            AND v.source_id = f.id
            AND v.reverses_id IS NULL
            AND v.status <> 'ANULADO')
       AND (? IS NULL OR substr(f.issue_date,1,7) = ?)
     ORDER BY f.issue_date DESC, f.id DESC
     LIMIT ?`).all(a.organizationId, a.organizationId, mes, mes,
          Math.min(Number(limit) || 100, 500));

  const reglas = new Set(
    db.prepare(`SELECT line_role FROM acc_posting_rules
         WHERE organization_id = ? AND source_kind = 'FACTURA_DE_PROVEEDOR'
           AND active = 1`).all(a.organizationId).map(r => r.line_role));

  const cerrados = mesesCerrados(a.organizationId);
  return { ok: true, documentos: docs.map(f => {
    const importes = importesDeFacturaDeProveedor(f);
    const faltan = Object.keys(importes).filter(p => !reglas.has(p));
    return {
      id: f.id, supplier_number: f.supplier_number,
      supplier_name: f.supplier_name, issue_date: f.issue_date,
      currency: f.currency, total_minor: Number(f.total_minor) || 0,
      state: f.state, area_code: f.area_code, route: f.route,
      importes, reglas_que_faltan: faltan,
      // GOS-284 · «SU MES ESTÁ CERRADO», DICHO ANTES DEL CLIC.
      //
      // El documento SÍ se puede asentar: `asentarDocumento` acepta otra fecha
      // de comprobante, y asentarlo en el mes abierto es el tratamiento
      // correcto de un documento que llegó tarde. Lo que no se podía era
      // enterarse antes: el botón mandaba la fecha del documento y volvía con
      // PERIODO_CERRADO. Por eso esto NO apaga `se_puede_asentar` —apagarlo
      // sería mentir al revés— : avisa, y la pantalla pide la fecha.
      periodo_cerrado: cerrados.has(String(f.issue_date || "").slice(0, 7)),
      se_puede_asentar: faltan.length === 0 && Object.keys(importes).length > 0,
    };
  }) };
}

/** Asienta una factura de proveedor tomando sus cifras DEL DOCUMENTO. */
function asentarFacturaDeProveedor(invoiceId, { voucherDate = null, post = true } = {}, userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const f = db.prepare(`
    SELECT f.id, f.supplier_number, f.issue_date, f.currency, f.subtotal_minor,
           f.taxes_minor, f.deductions_minor, f.total_minor, f.state,
           s.legal_name AS supplier_name
      FROM supplier_invoices f
      LEFT JOIN suppliers s ON s.id = f.supplier_id
     WHERE f.id = ? AND f.organization_id IS ?`)
    .get(Number(invoiceId), a.organizationId);
  // 404 y no 403: decir «no tiene permiso» ya revela que existe.
  if (!f) return fail("DOCUMENTO_NO_ENCONTRADO");

  if (!ESTADOS_DE_PROVEEDOR_ASENTABLES.includes(String(f.state).toUpperCase())) {
    return { ok: false, error: "ESTADO_NO_ASENTABLE", state: f.state,
      valid: ESTADOS_DE_PROVEEDOR_ASENTABLES,
      detail: `La factura está en ${f.state}. Al libro van las APROBADAS y las ` +
              `PAGADAS: una recibida o en revisión todavía puede rechazarse, y ` +
              `una rechazada no fue nunca un pasivo.` };
  }

  const importes = importesDeFacturaDeProveedor(f);
  if (Object.keys(importes).length === 0) {
    return fail("DOCUMENTO_SIN_IMPORTES",
      `La factura ${f.supplier_number} no trae ninguna cifra distinta de cero.`);
  }

  return asentarDocumento({
    source_kind: "FACTURA_DE_PROVEEDOR", source_id: f.id,
    // La fecha del documento del PROVEEDOR, no la de hoy ni la de recepción:
    // es la que el proveedor declara y la que cruza con su propia
    // contabilidad.
    voucher_date: voucherDate || String(f.issue_date || "").slice(0, 10),
    description: `Factura de proveedor ${f.supplier_number} · ` +
                 `${f.supplier_name || "sin proveedor"}`,
    currency: f.currency, importes, post,
  }, userId);
}


// ═══ GOS-270 · LAS LÍNEAS DEL EXTRACTO QUE NADIE REGISTRÓ ═══════════════════
//
// POR QUÉ ESTE DOCUMENTO NO SE PARECE A LOS OTROS TRES
//
// Una línea del extracto bancario **ya emparejada** con un asiento YA ESTÁ en
// el libro: eso es lo que hace la conciliación. Asentarla otra vez duplicaría
// el movimiento, que es exactamente el defecto que esta serie de ciclos viene
// cerrando. Así que acá solo entran las líneas SIN EMPAREJAR: los cargos que
// el banco hizo y que nadie registró —comisiones, el 4x1000, intereses, una
// transferencia que no pasó por ningún documento—.
//
// Y LA CUENTA DEL BANCO NO LA DECIDE UNA REGLA
//
// `acc_bank_accounts.gl_account_code` ya dice a qué cuenta contable
// corresponde cada cuenta bancaria, y es NOT NULL. Usar un papel `BANCO` con
// una sola regla mandaría TODOS los bancos a la misma cuenta, y con tres
// empresas y varias cuentas eso es un saldo bancario que no se puede conciliar
// con nada.
//
// Así que: el lado del banco sale de la cuenta bancaria, y la CONTRAPARTIDA
// —qué gasto, qué impuesto, qué ingreso es— sale de una regla que el contador
// configura, elegida por quien concilia entre las que ya existan.
//
// Se llama a `crearComprobante` y no a `asentarDocumento` porque este asiento
// no se arma solo con reglas: una de sus dos líneas viene de la cuenta
// bancaria. El camino de escritura al libro sigue siendo uno.

/**
 * Líneas del extracto sin emparejar y sin asiento propio.
 * Trae los papeles que YA tienen regla para esa dirección, que es entre lo que
 * puede elegir quien concilia.
 */
function lineasBancariasSinAsentar(userId, { statementId = null, limit = 200, mes = null } = {}) {
  const a = alcance(userId);
  if (!a.ok) return a;

  // El filtro de empresa va EN esta consulta, escrito literalmente, junto a
  // las filas que trae: convención del repositorio.
  const extra = statementId ? " AND e.id = ?" : "";
  const args = statementId
    ? [a.organizationId, a.organizationId, Number(statementId), mes, mes,
       Math.min(Number(limit) || 200, 500)]
    : [a.organizationId, a.organizationId, mes, mes,
       Math.min(Number(limit) || 200, 500)];

  const lineas = db.prepare(`
    SELECT l.id, l.line_no, l.value_date, l.description, l.reference,
           l.direction, l.amount_minor, e.id AS statement_id,
           e.currency, e.period_from, e.period_to, e.status AS statement_status,
           b.code AS bank_code, b.name AS bank_name, b.account_last4,
           b.gl_account_code
      FROM acc_bank_lines l
      JOIN acc_bank_statements e ON e.id = l.statement_id
      JOIN acc_bank_accounts  b ON b.id = e.bank_account_id
     WHERE e.organization_id IS ?
       AND l.matched_line_id IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM acc_vouchers v
          WHERE v.organization_id = ?
            AND v.source_kind IN ('EXTRACTO_BANCARIO_SALIDA','EXTRACTO_BANCARIO_ENTRADA')
            AND v.source_id = l.id
            AND v.reverses_id IS NULL
            AND v.status <> 'ANULADO')${extra}
       AND (? IS NULL OR substr(l.value_date,1,7) = ?)
     ORDER BY l.value_date DESC, l.id DESC
     LIMIT ?`).all(...args);

  const reglas = db.prepare(`SELECT source_kind, line_role, account_code, side
       FROM acc_posting_rules
      WHERE organization_id = ? AND active = 1
        AND source_kind IN ('EXTRACTO_BANCARIO_SALIDA','EXTRACTO_BANCARIO_ENTRADA')`)
    .all(a.organizationId);

  const cerrados = mesesCerrados(a.organizationId);
  return { ok: true, lineas: lineas.map(l => {
    const origen = origenDeLineaBancaria(l);
    const papeles = reglas.filter(r => r.source_kind === origen)
      .map(r => ({ line_role: r.line_role, account_code: r.account_code, side: r.side }));
    return {
      ...l, source_kind: origen,
      // Entre estos elige quien concilia. Si está vacío, no hay nada que
      // ofrecer y la pantalla dice que falta configurar reglas.
      papeles_disponibles: papeles,
      // GOS-284 · «SU MES ESTÁ CERRADO», DICHO ANTES DEL CLIC.
      //
      // El documento SÍ se puede asentar: `asentarDocumento` acepta otra fecha
      // de comprobante, y asentarlo en el mes abierto es el tratamiento
      // correcto de un documento que llegó tarde. Lo que no se podía era
      // enterarse antes: el botón mandaba la fecha del documento y volvía con
      // PERIODO_CERRADO. Por eso esto NO apaga `se_puede_asentar` —apagarlo
      // sería mentir al revés— : avisa, y la pantalla pide la fecha.
      periodo_cerrado: cerrados.has(String(l.value_date || "").slice(0, 7)),
      se_puede_asentar: papeles.length > 0,
    };
  }) };
}

function origenDeLineaBancaria(l) {
  return String(l.direction).toUpperCase() === "ENTRADA"
    ? "EXTRACTO_BANCARIO_ENTRADA" : "EXTRACTO_BANCARIO_SALIDA";
}

/**
 * Asienta una línea del extracto. `lineRole` dice QUÉ es el movimiento —un
 * gasto, un impuesto, un ingreso— y la regla configurada para ese papel dice a
 * qué cuenta va. El lado del banco sale de la cuenta bancaria.
 */
function asentarLineaBancaria(bankLineId, { lineRole, voucherDate = null, post = true } = {},
                              userId = null) {
  const a = alcance(userId);
  if (!a.ok) return a;

  const l = db.prepare(`
    SELECT l.id, l.line_no, l.value_date, l.description, l.direction,
           l.amount_minor, l.matched_line_id, e.currency, e.id AS statement_id,
           b.gl_account_code, b.name AS bank_name, b.account_last4
      FROM acc_bank_lines l
      JOIN acc_bank_statements e ON e.id = l.statement_id
      JOIN acc_bank_accounts  b ON b.id = e.bank_account_id
     WHERE l.id = ? AND e.organization_id IS ?`)
    .get(Number(bankLineId), a.organizationId);
  // 404 y no 403: decir «no tiene permiso» ya revela que existe.
  if (!l) return fail("LINEA_NO_ENCONTRADA");

  // LA GUARDA QUE IMPORTA: una línea emparejada ya está en el libro.
  if (l.matched_line_id) {
    return { ok: false, error: "LINEA_YA_CONCILIADA",
      matched_line_id: l.matched_line_id,
      detail: "Esta línea ya está emparejada con un asiento: ya está en el " +
              "libro. Asentarla otra vez duplicaría el movimiento. Si el " +
              "emparejamiento está mal, deshágalo primero." };
  }

  const origen = origenDeLineaBancaria(l);
  const papel = String(lineRole ?? "").trim().toUpperCase();
  if (!papel) {
    return { ok: false, error: "PAPEL_REQUERIDO",
      detail: "Diga QUÉ es este movimiento —una comisión, un impuesto, un " +
              "ingreso— y la regla configurada para ese papel decide la " +
              "cuenta. El sistema no lo adivina: una línea del extracto no " +
              "dice a qué cuenta va." };
  }

  const regla = db.prepare(`SELECT account_code, side FROM acc_posting_rules
       WHERE organization_id = ? AND source_kind = ? AND line_role = ? AND active = 1`)
    .get(a.organizationId, origen, papel);
  if (!regla) {
    return { ok: false, error: "FALTAN_REGLAS", source_kind: origen, faltan: [papel],
      detail: `No hay regla activa para ${papel} en ${origen}. Configúrela ` +
              `antes: el sistema no elige la cuenta por su cuenta.` };
  }

  // La cuenta del banco sale de la cuenta bancaria, no de una regla: con
  // varias cuentas bancarias, una sola regla las mandaría todas a la misma
  // cuenta contable y el saldo no se podría conciliar con ninguna.
  const cuentaBanco = db.prepare(
    `SELECT code, postable, active FROM acc_accounts
      WHERE organization_id = ? AND code = ?`).get(a.organizationId, l.gl_account_code);
  if (!cuentaBanco) {
    return { ok: false, error: "CUENTA_DEL_BANCO_NO_EXISTE", raw: l.gl_account_code,
      detail: `La cuenta bancaria está configurada contra ${l.gl_account_code}, ` +
              `que no está en el catálogo de esta empresa.` };
  }
  if (!cuentaBanco.postable) {
    return { ok: false, error: "CUENTA_DEL_BANCO_NO_IMPUTABLE", raw: l.gl_account_code,
      detail: `${l.gl_account_code} es una cuenta de agrupación: no recibe ` +
              `movimientos.` };
  }

  const monto = Math.abs(Math.trunc(Number(l.amount_minor) || 0));
  if (monto === 0) return fail("LINEA_SIN_IMPORTE");

  // SALIDA: sale plata del banco, así que el banco se ACREDITA. ENTRADA: se
  // debita. El lado de la contrapartida lo dice su regla, y por eso hay un
  // tipo de origen por dirección: si no, el gasto y el ingreso compartirían
  // regla y uno de los dos saldría invertido.
  const bancoAlCredito = String(l.direction).toUpperCase() === "SALIDA";
  const lineas = [
    { account_code: regla.account_code,
      ...(regla.side === "DEBITO" ? { debit_minor: monto } : { credit_minor: monto }),
      notes: papel },
    { account_code: cuentaBanco.code,
      ...(bancoAlCredito ? { credit_minor: monto } : { debit_minor: monto }),
      notes: `BANCO ${l.bank_name || ""} ${l.account_last4 || ""}`.trim() },
  ];

  const debe = lineas.reduce((s2, x) => s2 + (x.debit_minor || 0), 0);
  const haber = lineas.reduce((s2, x) => s2 + (x.credit_minor || 0), 0);
  if (debe !== haber) {
    // La regla puso la contrapartida del mismo lado que el banco. No es un
    // error de la línea: es la configuración, y decirlo así manda a revisar la
    // regla en vez del extracto.
    return { ok: false, error: "LA_REGLA_ESTA_DEL_LADO_EQUIVOCADO",
      source_kind: origen, line_role: papel, regla_side: regla.side,
      detail: `La regla de ${papel} está en ${regla.side}, y en una ${l.direction} ` +
              `del banco la contrapartida va al otro lado. Con esta regla el ` +
              `asiento no cuadra: revise el lado de la regla de ${origen}.` };
  }

  return crearComprobante({
    voucher_date: voucherDate || String(l.value_date || "").slice(0, 10),
    description: `Extracto ${l.statement_id} línea ${l.line_no} · ` +
                 `${l.description || papel}`,
    currency: l.currency,
    source_kind: origen, source_id: l.id,
    lines: lineas, post: post === true,
  }, userId);
}

module.exports = {
  CLASES_PUC, BASE_PUC, ORIGENES_DE_ASIENTO, PAPELES_DE_LINEA,
  reglasDeContabilizacion, guardarRegla, asentarDocumento,
  documentosSinAsentar, asentarFactura, importesDeFactura,
  cajaMenorSinAsentar, asentarCajaMenor, importesDeCajaMenor,
  origenDeCajaMenor, ESTADOS_DE_CAJA_ASENTABLES,
  proveedoresSinAsentar, asentarFacturaDeProveedor,
  importesDeFacturaDeProveedor, ESTADOS_DE_PROVEEDOR_ASENTABLES,
  lineasBancariasSinAsentar, asentarLineaBancaria, origenDeLineaBancaria,
  sembrarClases, cuentas, crearCuenta,
  periodos, cerrarPeriodo, reabrirPeriodo, periodoDe,
  anticiposSinAsentar, asentarAnticipo, abonosSinAsentar, asentarAbono,
  anticiposDeFleteSinAsentar, asentarAnticipoDeFlete,
  legalizacionesSinAsentar, asentarLegalizacion,
  revisarLineas, crearComprobante, contabilizar, reversar, anularBorrador,
  comprobantes, comprobante, balanceDePrueba,
};
