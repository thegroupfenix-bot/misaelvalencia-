"use strict";
// GOS-41 · PLUTO — Caja y egresos.
//
//   «Crear módulos completos contables con todo por área, así quedará todo en el
//    sistema desde el inicio. Que las áreas puedan cargar información es bueno:
//    evita que envíen documentos por mail todo el tiempo.»
//
// Recibos de caja, comprobantes de egreso, caja menor por área y legalización de
// viáticos. Los cuatro por la misma puerta, porque son el mismo objeto con
// dirección distinta.
//
// DOS PERMISOS DISTINTOS, Y ESA ES LA FORMA DEL MÓDULO
//
// Cargar un gasto pide CREAR; autorizarlo pide APROBAR. Son funciones separadas
// —`CARGA_DE_GASTOS` y `AUTORIZA_GASTOS`— para que quien registra un gasto en
// campo no sea quien lo firma. Y aun teniendo las dos concedidas, el servicio
// impide autorizar lo propio: el permiso dice qué puede hacer una persona, no
// si puede hacerlo consigo misma.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
// GOS-64 · «Este año» es el año del día de la OPERACIÓN, no del reloj del
// proceso: en Bogotá el 31 de diciembre a las 19:00 el reloj UTC ya dice el
// año entrante, y quien pidiera «el plan de este año» recibiría el del
// siguiente, vacío.
const consecutivo = require("../services/consecutivo");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { audit, send, guard, topeLimite, cifrasDelCuerpo } = require("./_helpers");
const cj = require("../services/cashDocuments");
// GOS-463 · El motor de dinero, para reconstruir el saldo desde el entero en
// vez de entregar el REAL derivado.
const dinero = require("../services/money");
const { montarAdjuntos } = require("./_adjuntos");
const ts = require("../services/tenantScope");

const M = "cash-documents";

router.use(authenticate);

// El alcance se resuelve una vez por petición y se pasa al servicio. No se
// vuelve a derivar dentro de cada función: dos derivaciones del mismo alcance
// pueden diferir, y la que difiera es la que deja pasar algo.
const conAlcance = (req, res) => {
  const a = ts.scope(req.user);
  if (!a.ok) { res.status(403).json({ ok: false, ...a }); return null; }
  return a;
};

// ─── Qué se puede registrar ─────────────────────────────────────────────────
//
// La pantalla necesita los tipos y su dirección para no inventarlos, y sobre
// todo para no PEDIR la dirección: la deriva el servidor del tipo.
router.get("/types", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  res.json({ ok: true,
    tipos: Object.entries(cj.TIPOS).map(([tipo, t]) => ({ tipo, ...t })),
    transiciones: cj.TRANSICIONES });
}));

// ─── Los fondos de caja menor ───────────────────────────────────────────────

// ─── GOS-463 · EL SALDO QUE SALE DE ACÁ NO PUEDE ESTAR DERIVADO ─────────────
//
// `cj_funds` lleva DOS columnas del mismo saldo: `balance_minor`, que es
// INTEGER y es la verdad, y `balance`, que es REAL y se mueve en el mismo
// UPDATE para que lo que la lea no se quede atrás. Eso está explicado en
// `services/cashDocuments.js` y es deliberado.
//
// LO QUE NADIE HABÍA MEDIDO es que las dos SE SEPARAN. `balance = balance - ?`
// sobre REAL es coma flotante dentro de SQLite, así que acumula error mientras
// el entero no. Medido con el caso que el propio comentario cita: 300 gastos de
// 0,10 sobre un fondo de 1.000 dejan el entero en 97000 —970 exactos— y el REAL
// en 969,9999999999932.
//
// LA CONSECUENCIA, TAMBIÉN MEDIDA: un fondo vaciado a CERO deja el entero en 0
// y el REAL en 1,88e-14. La pantalla marca un fondo vacío con
// `Number(f.balance) <= 0`, y con ese residuo da FALSO: un fondo sin un peso no
// se marca vacío. El formateador muestra «$0,00», así que la persona ve cero
// pesos y ninguna señal de que el fondo se acabó.
//
// LO QUE NO PASA, y lo digo porque fue lo primero que sospeché y era falso: la
// decisión de si un gasto alcanza NO se equivoca. El guardia del servidor
// convierte el REAL con el motor de dinero y `fromDecimal(969,9999999999932)`
// da los mismos 97000 enteros. La deriva se absorbe al convertir.
//
// EL ARREGLO VA ACÁ Y NO EN LA PANTALLA porque el defecto es entregar un número
// derivado: cualquier pantalla que lo lea hereda el residuo, y hoy son tres
// —el marcador de vacío, la resta de «cuánto quedaría» y el propio importe—.
// Reconstruirlo desde el entero lo arregla para todas a la vez, y para
// cualquiera que se escriba después.
router.get("/funds", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const filas = db.prepare(`SELECT f.*, u.name AS holder_name FROM cj_funds f
      LEFT JOIN users u ON u.id = f.holder_id
     WHERE (? = 1 OR f.organization_id IS ?)
     ORDER BY f.active DESC, f.fund_code`)
    .all(a.crossOrg ? 1 : 0, a.organizationId);

  res.json({ ok: true, funds: filas.map(f => {
    // Las filas viejas pueden no tener el entero todavía: ahí se entrega el
    // REAL tal cual, que es lo único que hay. Reemplazarlo por cero sería
    // inventar un saldo, y un saldo inventado en caja menor es peor que uno
    // con un residuo de 1e-14.
    if (f.balance_minor == null) return f;
    return { ...f, balance: dinero.toDecimal(
      dinero.fromMinor(f.balance_minor, f.currency || "COP")) };
  }) });
}));

// Abrir un fondo es entregar plata, así que pide APROBAR y no CREAR: no es
// cargar un gasto, es decidir cuánto efectivo queda en manos de un área.
router.post("/funds", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  const r = cj.abrirFondo({ fundCode: b.fund_code, name: b.name, area: b.area,
    holderId: b.holder_id, currency: b.currency, assignedAmount: b.assigned_amount,
    organizationId: a.organizationId, userId: req.user?.id });
  if (r.ok) audit(req, "CJ_FONDO_ABIERTO", "cj_funds", r.id,
                  { codigo: b.fund_code, monto: b.assigned_amount });
  send(res, r);
}));

// ¿El saldo guardado cuadra con la suma de los movimientos?
//
// Se expone como consulta porque es el control que hace útil tener el saldo
// guardado: dos números que deberían coincidir delatan un movimiento perdido o
// aplicado dos veces, y uno solo no delata nada.
router.get("/funds/:id/verify", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.verificarFondo(Number(req.params.id), a);
  if (!r.ok) return res.status(404).json(r);
  if (!r.cuadra) {
    audit(req, "CJ_FONDO_DESCUADRADO", "cj_funds", req.params.id,
          { guardado: r.balance_guardado, calculado: r.balance_calculado });
  }
  res.json(r);
}));

// ─── La UVT y los límites que dependen de ella ──────────────────────────────
//
// La pantalla la necesita para mostrar el umbral en pesos y no en UVT: «100 UVT»
// no le dice nada a quien está pagando un ganado en una finca.
//
// Y dice si el valor está EN FIRME. El de 2027 está propuesto y no publicado: un
// límite calculado con un proyecto de resolución es un límite inventado.
router.get("/uvt", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const filas = db.prepare("SELECT * FROM cj_uvt ORDER BY year DESC").all();
  const ano = Number(req.query.year) || consecutivo.anioDeLaSerie();
  const vigente = cj.uvtDe(ano);
  res.json({ ok: true, uvt: filas, vigente,
    pago_individual_uvt: cj.UVT_PAGO_INDIVIDUAL,
    pago_individual_pesos: vigente ? Number(vigente.value) * cj.UVT_PAGO_INDIVIDUAL : null,
    nota: "El límite individual de 100 UVT del artículo 771-5 NO aplica al " +
          "sector agropecuario: el Concepto DIAN 010383 de 2026 reconsideró la " +
          "doctrina. Los topes agregados del artículo sí siguen aplicando y se " +
          "revisan al cierre con el contador.",
    ...(vigente && !vigente.confirmed ? {
      aviso: `El valor de ${vigente.year} que se está usando NO está en firme: ` +
             `${vigente.note || "pendiente de la resolución definitiva"}.`,
    } : {}) });
}));

// Lo que se le debe a la empresa por gastos sin autorización.
//
// Existe como consulta porque una deuda que solo queda escrita en el documento
// rechazado no la ve nadie: hay que poder preguntar «quién debe qué».
router.get("/owed", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  res.json({ ok: true,
    deudas: db.prepare(`SELECT d.id, d.doc_number, d.doc_type, d.concept, d.doc_date,
          d.owed_amount, d.currency, d.owed_settled_at, u.name AS debe_name,
          u.username AS debe_username
        FROM cj_documents d LEFT JOIN users u ON u.id = d.owed_by_user_id
       WHERE d.owed_by_user_id IS NOT NULL AND d.owed_settled_at IS NULL
         AND (? = 1 OR d.organization_id IS ?)
       ORDER BY d.doc_date DESC`).all(a.crossOrg ? 1 : 0, a.organizationId),
    nota: "Estas son cuentas por cobrar a personas, NO descuentos de nómina. " +
          "Descontar de un salario en Colombia exige autorización escrita del " +
          "trabajador: sin ella el descuento sería ilegal." });
}));

// ─── Los documentos ─────────────────────────────────────────────────────────

router.post("/", requirePermOrLevel(M, "CREAR", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  const r = cj.crear({
    docType: b.doc_type,
    organizationId: a.organizationId,
    // `direction` NO se lee del cuerpo. La deriva el servicio del tipo: si fuera
    // un campo, existiría un «recibo de caja» que saca dinero y nada en el
    // documento diría que está al revés.
    area: b.area, fundId: b.fund_id,
    counterpartyName: b.counterparty_name, counterpartyId: b.counterparty_id,
    concept: b.concept, expenseCategory: b.expense_category,
    docDate: b.doc_date, currency: b.currency, exchangeRate: b.exchange_rate,
    amount: b.amount, paymentMethod: b.payment_method, bankAccount: b.bank_account,
    reference: b.reference, operationId: b.operation_id, advanceId: b.advance_id,
    idempotencyKey: b.idempotency_key, userId: req.user?.id, alcance: a,
  });
  if (r.ok && !r.deduplicado) {
    audit(req, "CJ_DOCUMENTO_CREADO", "cj_documents", r.id,
          { tipo: b.doc_type, numero: r.doc_number, monto: r.amount });
  }
  send(res, r);
}));

router.get("/", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const { doc_type, state, fund_id, area, limit = 50, offset = 0 } = req.query;

  // El filtro de organización va LITERAL en la plantilla y no dentro de una
  // variable interpolada: un filtro que se arma por concatenación es un filtro
  // que alguien puede dejar de concatenar.
  const extra = [];
  const args = [a.crossOrg ? 1 : 0, a.organizationId];
  if (doc_type) { extra.push("doc_type = ?"); args.push(doc_type); }
  if (state)    { extra.push("state = ?");    args.push(state); }
  if (fund_id)  { extra.push("fund_id = ?");  args.push(Number(fund_id)); }
  if (area)     { extra.push("area = ?");     args.push(area); }
  const y = extra.length ? ` AND ${extra.join(" AND ")}` : "";

  res.json({ ok: true,
    documents: db.prepare(`SELECT * FROM cj_documents
        WHERE (? = 1 OR organization_id IS ?)${y}
        ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...args, topeLimite(limit), Number(offset) || 0),
    total: db.prepare(`SELECT COUNT(*) n FROM cj_documents
        WHERE (? = 1 OR organization_id IS ?)${y}`).get(...args).n });
}));

// LAS RUTAS ESPECÍFICAS VAN ANTES DE LA PARAMÉTRICA, Y NO ES ESTILO
//
// Las escribí al final y el módulo quedó con `/expense-rules` INALCANZABLE:
// Express compara en orden, así que `/:id` la capturaba primero, `Number(
// "expense-rules")` daba NaN y la respuesta era 404. La consulta de topes no
// existía para nadie.
//
// Lo dijo la prueba de la consulta de reglas. En producción habría sido una
// pantalla que no carga sin motivo visible, porque el 404 no distingue «no hay
// esa ruta» de «no existe ese documento».
// ─── Las reglas de gasto ────────────────────────────────────────────────────
//
// Están vacías a propósito: los topes por categoría son decisión del negocio.
// Se exponen para que se fijen sin tocar código, y la respuesta dice cuántas
// hay —cero— para que la pantalla no finja que existen.
router.get("/expense-rules", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const reglas = db.prepare(`SELECT * FROM cj_expense_rules
      WHERE (? = 1 OR organization_id IS ?) AND active = 1
      ORDER BY expense_category`).all(a.crossOrg ? 1 : 0, a.organizationId);
  // ─── GOS-88 · El aviso distingue el techo GENERAL de los de CATEGORÍA ─────
  //
  // Hasta hoy la tabla estaba vacía y el aviso decía «están pendientes de
  // fijar», que era cierto y correcto. El dueño fijó el techo GENERAL el
  // 2026-12-08 —200.000 COP, que es la misma frontera de la factura del
  // proveedor— así que la tabla ya no está vacía.
  //
  // Pero los topes POR CATEGORÍA siguen sin decidir, y eso no se puede
  // silenciar porque la tabla tenga una fila: un gasto de alojamiento o de
  // combustible entra sin comprobarse contra nada propio. El aviso se vuelve
  // preciso en lugar de desaparecer.
  const porCategoria = reglas.filter(r => r.expense_category !== "*");
  res.json({ ok: true, reglas,
    ...(porCategoria.length === 0 ? {
      aviso: reglas.length === 0
        ? "No hay topes de gasto registrados. Los gastos entran sin " +
          "comprobarse contra ninguno: los topes por categoría, desde qué " +
          "monto hace falta autorización y de quién son decisiones de la " +
          "empresa y están pendientes de fijar."
        : "El techo GENERAL está fijado, pero no hay topes POR CATEGORÍA. Un " +
          "gasto de alojamiento, combustible o viáticos entra comprobándose " +
          "solo contra el techo general: sus topes propios siguen siendo " +
          "decisiones de la empresa y están pendientes de fijar.",
    } : {}) });
}));

// ─── La recomendación de topes que el dueño pidió ───────────────────────────
//
//   «La caja estándar Colombia desde lo mínimo hasta lo máximo recomendado.»
//
// LO PRIMERO ES UNA CORRECCIÓN: NO HAY NORMA QUE FIJE ESO
//
// No existe en Colombia una norma que establezca un mínimo ni un máximo de caja
// menor para una empresa privada. Eso es política interna. Lo que la norma SÍ
// limita es la deducibilidad de los pagos en efectivo —artículo 771-5— que es
// otro asunto, y GOS ya avisa de él en cada gasto.
//
// Él pidió una recomendación, así que acá está, con el razonamiento y marcada
// como RECOMENDACION. Lo que NO se hace es sembrarla sola al arrancar: queda
// detrás de un endpoint que alguien tiene que llamar a propósito, porque una
// recomendación que aparece sembrada se lee al mes siguiente como una decisión
// que alguien tomó.
//
// EL ANCLA SON LAS UVT, NO LOS PESOS
//
// Un tope en pesos queda viejo cada enero. En UVT se actualiza solo, y la UVT es
// como está escrito todo límite tributario colombiano.
router.get("/expense-rules/recommended", requirePermOrLevel(M, "VER", 40),
  guard((req, res) => {
    const uvt = cj.uvtDe(consecutivo.anioDeLaSerie());
    const enPesos = (u) => (uvt ? Math.round(Number(uvt.value) * u) : null);

    res.json({ ok: true, origin: "RECOMENDACION",
      uvt_usada: uvt,
      advertencia:
        "NO existe una norma colombiana que fije un mínimo ni un máximo de caja " +
        "menor: eso es política interna de cada empresa. Lo que la norma limita " +
        "es la deducibilidad de los pagos en efectivo (artículo 771-5 del " +
        "Estatuto Tributario), que es otro asunto. Lo de abajo es una " +
        "RECOMENDACIÓN con su razonamiento, no una obligación.",
      recomendacion: {
        fondo_por_area: {
          minimo_uvt: 20, maximo_uvt: 100,
          minimo_pesos: enPesos(20), maximo_pesos: enPesos(100),
          razon:
            "Un fondo debe cubrir más o menos un mes de gastos pequeños del " +
            "área. Por debajo de 20 UVT se agota en una semana y alguien " +
            "termina poniendo de su bolsillo —que es justo lo que un fondo " +
            "existe para evitar—. Por encima de 100 UVT deja demasiado efectivo " +
            "en manos de una persona, y el riesgo deja de ser contable.",
        },
        gasto_individual: {
          maximo_uvt: 10, maximo_pesos: enPesos(10),
          razon:
            "Diez UVT deja el gasto individual MUY por debajo del umbral de 100 " +
            "UVT del artículo 771-5, así que la pregunta de la deducibilidad del " +
            "efectivo no se presenta nunca en caja menor. Un gasto más grande " +
            "que eso debería ir por banco de todas formas: no es caja menor, es " +
            "una compra.",
        },
        reposicion: {
          cuando_quede_en_pct: 30,
          razon:
            "Reponer al 30 % y no al cero: un fondo en cero detiene la operación " +
            "en campo, y reponerlo toma un día. GOS ya impide que el saldo quede " +
            "negativo, así que el límite duro existe; esto es para no llegar a él.",
        },
      },
      como_aplicarla:
        "Estas cifras no se aplican solas. Si está de acuerdo, se registran como " +
        "reglas con origin RECOMENDACION, y cualquiera puede ver que salieron de " +
        "una recomendación y no de una decisión de la empresa. Si quiere otras " +
        "cifras, se registran con origin EMPRESA y mandan sobre esto.",
    });
  }));

router.post("/expense-rules", requirePermOrLevel(M, "APROBAR", 70), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  if (!b.expense_category) {
    return res.status(400).json({ ok: false, error: "CATEGORIA_REQUERIDA" });
  }
  // ─── GOS-249 · LAS TRES PALANCAS DE LA REGLA DE GASTO ─────────────────────
  //
  // `max_amount` es el TOPE de un gasto de caja menor por categoría,
  // `max_uvt` el mismo tope expresado en UVT y `requires_auth_above` el monto
  // desde el cual se exige autorización. Son las tres cifras que deciden qué
  // se puede pagar sin pedir permiso.
  //
  // Entraban crudas. Un tope de 500.000 pesos tecleado con separador se
  // guardaba como 500, así que la regla bloqueaba todo —y un tope de 1.500 que
  // quedara en 1,5 bloquea hasta un café—. Al revés también: el monto desde el
  // que se exige autorización leído mil veces mayor deja pasar todo sin
  // autorizar, y eso no se nota hasta la auditoría.
  //
  // El cero es legítimo en `requires_auth_above`: significa «siempre exige
  // autorización», que es una regla real.
  const numRG = cifrasDelCuerpo(b, {
    max_amount: {}, max_uvt: {}, requires_auth_above: {},
  });
  if (!numRG.ok) return res.status(400).json({ ok: false, ...numRG.error });
  try {
    const info = db.prepare(`INSERT INTO cj_expense_rules
      (organization_id, expense_category, currency, max_amount, max_uvt,
       requires_auth_above, requires_attachment, authorizer_role, note, origin,
       created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(a.organizationId, b.expense_category, b.currency || "COP",
           numRG.vals.max_amount, numRG.vals.max_uvt, numRG.vals.requires_auth_above,
           b.requires_attachment === false ? 0 : 1, b.authorizer_role ?? null,
           b.note ?? null,
           // De dónde viene la regla. Una que yo sembré no puede parecer una que
           // fijó la empresa, ni una recomendación tener fuerza de norma.
           ["NORMA", "RECOMENDACION", "EMPRESA"].includes(b.origin) ? b.origin : "EMPRESA",
           req.user?.id);
    audit(req, "CJ_REGLA_DE_GASTO", "cj_expense_rules", info.lastInsertRowid, b);
    res.status(201).json({ ok: true, id: info.lastInsertRowid });
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) {
      return res.status(409).json({ ok: false, error: "REGLA_YA_EXISTE",
        detail: `Ya hay una regla activa para ${b.expense_category} en ` +
                `${b.currency || "COP"}. Desactive la anterior antes de crear otra: ` +
                `dos topes para la misma categoría dejarían al azar cuál se aplica.` });
    }
    throw e;
  }
}));

// GOS-180 · Las clases de adjunto, UNA vez. `montarAdjuntos` las usa para
// validar y el detalle las devuelve para que la pantalla las ofrezca. Escritas
// dos veces, el desplegable terminaría ofreciendo una clase que el servidor
// rechaza, o escondiendo una que acepta.
//
// Son las que el dueño nombró en su respuesta 3 sobre caja menor, más las
// corrientes del gasto.
const CLASES_DE_ADJUNTO = ["RECIBO", "FACTURA_TERCERO", "TIQUETE", "FOTO",
                           "AUTORIZACION_JEFE_AREA", "AUTORIZACION_FINANCIERA",
                           "AUTORIZACION_SUPERIOR", "OTRO"];

router.get("/:id", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const d = cj.obtener(Number(req.params.id), a);
  if (!d) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
  // `faltan` dice QUÉ soportes impiden pagar, no solo que algo falta. Un
  // «soportes incompletos» sin decir cuál obliga a adivinar, y adivinar con
  // plata saliendo es cómo se paga sin soporte.
  res.json({ ok: true, ...d, attachment_kinds: CLASES_DE_ADJUNTO,
             faltan: cj.soportesFaltantes(d.document).map(f => f.kind) });
}));

// ─── Presentar, autorizar, rechazar, pagar ──────────────────────────────────

router.post("/:id/present", requirePermOrLevel(M, "CREAR", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.transicionar({ documentId: Number(req.params.id), to: "PRESENTADO",
                              alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "CJ_PRESENTADO", "cj_documents", req.params.id, {});
  res.json(r);
}));

// Autorizar pide APROBAR, que la función de carga NO concede. Y el servicio
// comprueba además que no sea el propio: el permiso dice qué puede hacer una
// persona, no si puede hacerlo consigo misma.
router.post("/:id/authorize", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.autorizar({ documentId: Number(req.params.id), alcance: a },
                          req.user?.id, req.user?.role);
  if (!r.ok) {
    return res.status(r.error === "NO_ENCONTRADO" ? 404
                    : r.error === "NO_SE_AUTORIZA_A_SI_MISMO" ? 403 : 409).json(r);
  }
  audit(req, "CJ_AUTORIZADO", "cj_documents", req.params.id, {});
  res.json(r);
}));

router.post("/:id/reject", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  // `sin_autorizacion` marca el caso que el dueño definió: «si no hay gastos
  // autorizados, los paga quien gastó sin autorización». Es una casilla aparte y
  // no se deduce del motivo escrito: un rechazo por falta de un recibo no es lo
  // mismo que uno por haber gastado sin permiso, y confundirlos le cobraría a
  // alguien por un papel que falta.
  const r = cj.rechazar({ documentId: Number(req.params.id), reason: req.body?.reason,
                          sinAutorizacion: req.body?.sin_autorizacion === true,
                          alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "CJ_RECHAZADO", "cj_documents", req.params.id,
        { motivo: req.body?.reason, devuelto: r.devuelto_al_fondo,
          cobrado_a: r.deuda?.owed_by_user_id ?? null });
  res.json(r);
}));

router.post("/:id/pay", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.transicionar({ documentId: Number(req.params.id), to: "PAGADO",
                              detail: req.body?.reference, alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "CJ_PAGADO", "cj_documents", req.params.id, { ref: req.body?.reference });
  res.json(r);
}));

router.post("/:id/annul", requirePermOrLevel(M, "ANULAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.anular({ documentId: Number(req.params.id), reason: req.body?.reason,
                        alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "CJ_ANULADO", "cj_documents", req.params.id,
        { motivo: req.body?.reason, desde: r.from });
  res.json(r);
}));

// ─── Adjuntar un archivo ────────────────────────────────────────────────────
//
// La foto del recibo del almuerzo, la factura del hotel, el recibo de la compra
// en la finca. El endpoint es el MISMO que usa el documento soporte de compra
// —`routes/_adjuntos.js`— y no una copia: los dos módulos adjuntan lo mismo por
// el mismo motivo, y lo único que cambia es a qué tabla apunta.
//
// Se monta con permiso de CREAR y no de APROBAR: subir el recibo del almuerzo es
// parte de cargar el gasto, no de autorizarlo.
montarAdjuntos(router, {
  tabla: "cj_attachments", tablaPadre: "cj_documents",
  // GOS-92 · Las tres clases que el dueño nombró en la respuesta 3:
  //
  //   AUTORIZACION_JEFE_AREA   «autorización escrita o mail soporte del jefe
  //                            de área» — el correo cuenta, por eso no se
  //                            llama «carta».
  //   AUTORIZACION_FINANCIERA  «siempre anexar el documento de autorización
  //                            financiera que dice que se puede pagar con
  //                            caja menor».
  //   AUTORIZACION_SUPERIOR    «si el motivo no está cubierto debe haber una
  //                            autorización mayor: un director o el mismo
  //                            representante legal».
  kinds: CLASES_DE_ADJUNTO,
  buscar: (id, alcance) => cj.documentoEnAlcance(id, alcance),
  prefijo: "cash-documents",
  alcanceDe: conAlcance,
  guard, audit, permiso: requirePermOrLevel(M, "CREAR", 40),
});

module.exports = router;
