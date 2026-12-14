"use strict";
// GOS-223 · P3 · EL LIBRO PROPIO — rutas.
//
// El dueño contestó que no hay programa contable —trabajan en Excel— y que
// quiere programa propio para el grupo. Las reglas que hacen que un libro se
// pueda firmar están en `services/accounting.js`, con su motivo cada una.
//
// Acá va solo lo que es de una ruta: el permiso, el actor y los códigos de
// respuesta. Las reglas NO se repiten en el enrutador: una regla escrita dos
// veces se arregla una sola, y este repositorio ya pagó eso cuatro veces.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const con = require("../services/accounting");
const ef  = require("../services/financialStatements");

const M = "accounting";

router.use(authenticate);

// ─── Catálogo de cuentas ────────────────────────────────────────────────────

// GOS-265 · La lista cerrada de documentos de origen, servida por el servidor
// para que la pantalla no cargue su propia copia. `source_kind` era texto
// libre: dos asientos de la misma factura escritos distinto no se reconocen
// como el mismo documento y el control del doble conteo deja de verlos.
router.get("/voucher-origins", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, origins: con.ORIGENES_DE_ASIENTO });
}));

// ─── GOS-266 · Las reglas de contabilización ────────────────────────────────
//
// Nada en la aplicación creaba un comprobante: el libro existía y había que
// teclearlo aparte. Acá se configura a qué cuenta va cada parte de cada
// documento —lo decide el contador, no el sistema— y el motor las aplica.
//
// VER para leerlas; APROBAR para cambiarlas, porque una regla decide a qué
// cuenta entra la plata de todas las facturas siguientes: es una decisión de
// más peso que teclear un asiento, y el sistema de funciones separa crear de
// aprobar justamente para esto.
router.get("/posting-rules", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.reglasDeContabilizacion(req.user?.id, {
    sourceKind: req.query.source_kind || null,
    incluirInactivas: req.query.inactivas === "1" }));
}));

router.get("/posting-roles", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, roles: con.PAPELES_DE_LINEA,
             origins: con.ORIGENES_DE_ASIENTO.filter(o => o !== "MANUAL") });
}));

router.post("/posting-rules", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = con.guardarRegla(req.body, req.user?.id);
  if (r.ok) audit(req, r.reemplazada ? "REGLA_CONTABLE_REEMPLAZADA"
                                     : "REGLA_CONTABLE_CREADA",
                  "acc_posting_rules", r.id,
                  { documento: r.source_kind, papel: r.line_role,
                    cuenta: r.account_code, lado: r.side });
  send(res, r);
}));

// Contabilizar un documento aplicando las reglas. Es también el camino para
// reintentar cuando la primera vez faltaba una regla: el rechazo dice cuál
// falta, alguien la configura, y se vuelve a pedir.
// ─── GOS-267 · Los documentos emitidos que no están en el libro ─────────────
//
// Lista DERIVADA: «está contabilizado» se responde comparando el documento
// contra los comprobantes por su enlace de origen. Una tabla de pendientes
// sería una segunda verdad, y anular un asiento dejaría el documento marcado
// como contabilizado para siempre.
router.get("/pending-documents", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.documentosSinAsentar(req.user?.id, { limit: req.query.limit }));
}));

// Asienta una factura tomando las cifras DEL DOCUMENTO, no del cuerpo de la
// petición: las del asiento tienen que ser las mismas que las de la factura.
router.post("/invoices/:id(\\d+)/post", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarFactura(Number(req.params.id),
    { voucherDate: req.body?.voucher_date || null }, req.user?.id);
  if (r.ok) audit(req, "FACTURA_CONTABILIZADA", "acc_vouchers", r.id,
                  { factura: Number(req.params.id) });
  send(res, r);
}));

// ─── GOS-268 · Caja menor ───────────────────────────────────────────────────
//
// Misma forma que las facturas: lista derivada y la acción toma las cifras del
// documento. La caja menor cambia de lado según la dirección —en un gasto se
// acredita, en una reposición se debita— así que hay dos tipos de origen.
router.get("/pending-cash", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.cajaMenorSinAsentar(req.user?.id, { limit: req.query.limit }));
}));

router.post("/cash-documents/:id(\\d+)/post", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarCajaMenor(Number(req.params.id),
    { voucherDate: req.body?.voucher_date || null }, req.user?.id);
  if (r.ok) audit(req, "CAJA_MENOR_CONTABILIZADA", "acc_vouchers", r.id,
                  { documento: Number(req.params.id) });
  send(res, r);
}));

// ─── GOS-269 · Facturas de proveedor ────────────────────────────────────────
//
// Misma forma que las demás. Esta ya guarda el dinero en unidades menores
// enteras, así que no hay conversión: lo que importa es que el total del
// documento es subtotal + impuestos − deducciones, y por eso el asiento cuadra
// por construcción.
router.get("/pending-supplier-invoices", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.proveedoresSinAsentar(req.user?.id, { limit: req.query.limit }));
}));

router.post("/supplier-invoices/:id(\\d+)/post", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarFacturaDeProveedor(Number(req.params.id),
    { voucherDate: req.body?.voucher_date || null }, req.user?.id);
  if (r.ok) audit(req, "FACTURA_DE_PROVEEDOR_CONTABILIZADA", "acc_vouchers", r.id,
                  { factura: Number(req.params.id) });
  send(res, r);
}));

// ─── GOS-292 · El anticipo del cliente y su abono, sin asiento ──────────────
//
// GOS-291 construyó el anticipo y lo dejó fuera del libro: la plata entraba al
// sistema y la contabilidad no se enteraba. Son dos fuentes porque son dos
// hechos —recibir crea un pasivo con el cliente, abonar lo cruza contra la
// cuenta por cobrar— y con una sola la segunda saldría con los lados de la
// primera.
router.get("/pending-client-advances", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.anticiposSinAsentar(req.user?.id, { limit: req.query.limit }));
}));

router.post("/client-advances/:id(\\d+)/post", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarAnticipo(Number(req.params.id),
    { voucherDate: req.body?.voucher_date || null }, req.user?.id);
  if (r.ok) audit(req, "ANTICIPO_CLIENTE_CONTABILIZADO", "acc_vouchers", r.id,
                  { anticipo: Number(req.params.id) });
  send(res, r);
}));

router.get("/pending-advance-applications", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.abonosSinAsentar(req.user?.id, { limit: req.query.limit }));
}));

router.post("/advance-applications/:id(\\d+)/post", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarAbono(Number(req.params.id),
    { voucherDate: req.body?.voucher_date || null }, req.user?.id);
  if (r.ok) audit(req, "ABONO_DE_ANTICIPO_CONTABILIZADO", "acc_vouchers", r.id,
                  { abono: Number(req.params.id) });
  send(res, r);
}));

// ─── GOS-295 · El anticipo de FLETE y su legalización, sin asiento ──────────
//
// El espejo del anticipo del cliente: aquél es plata que entra y crea un
// pasivo, éste es plata que SALE y crea un derecho contra el transportador. Dos
// fuentes por los dos momentos, igual que arriba.
router.get("/pending-freight-advances", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.anticiposDeFleteSinAsentar(req.user?.id, { limit: req.query.limit }));
}));

router.post("/freight-advances/:id(\\d+)/post", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarAnticipoDeFlete(Number(req.params.id),
    { voucherDate: req.body?.voucher_date || null }, req.user?.id);
  if (r.ok) audit(req, "ANTICIPO_DE_FLETE_CONTABILIZADO", "acc_vouchers", r.id,
                  { anticipo: Number(req.params.id) });
  send(res, r);
}));

router.get("/pending-advance-settlements", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.legalizacionesSinAsentar(req.user?.id, { limit: req.query.limit }));
}));

router.post("/advance-settlements/:id(\\d+)/post", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarLegalizacion(Number(req.params.id),
    { voucherDate: req.body?.voucher_date || null }, req.user?.id);
  if (r.ok) audit(req, "LEGALIZACION_DE_ANTICIPO_CONTABILIZADA", "acc_vouchers", r.id,
                  { legalizacion: Number(req.params.id) });
  send(res, r);
}));

// ─── GOS-270 · Líneas del extracto sin asiento ──────────────────────────────
//
// Solo las SIN EMPAREJAR: una línea conciliada ya está en el libro, y
// asentarla otra vez duplicaría el movimiento. La cuenta del banco sale de la
// cuenta bancaria —que ya la tiene configurada— y la contrapartida de una
// regla, porque una línea del extracto no dice a qué cuenta va.
router.get("/pending-bank-lines", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.lineasBancariasSinAsentar(req.user?.id, {
    statementId: req.query.statement_id || null, limit: req.query.limit }));
}));

router.post("/bank-lines/:id(\\d+)/post", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarLineaBancaria(Number(req.params.id),
    { lineRole: req.body?.line_role, voucherDate: req.body?.voucher_date || null },
    req.user?.id);
  if (r.ok) audit(req, "LINEA_BANCARIA_CONTABILIZADA", "acc_vouchers", r.id,
                  { linea: Number(req.params.id), papel: req.body?.line_role });
  send(res, r);
}));

router.post("/post-document", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.asentarDocumento(req.body, req.user?.id);
  if (r.ok) audit(req, "DOCUMENTO_CONTABILIZADO", "acc_vouchers", r.id,
                  { documento: req.body?.source_kind, numero: req.body?.source_id });
  send(res, r);
}));

router.get("/accounts", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.cuentas(req.user?.id, {
    soloImputables: req.query.imputables === "1",
    incluirInactivas: req.query.inactivas === "1",
  }));
}));

// Sembrar las nueve clases del PUC. Es idempotente, así que el botón se puede
// apretar dos veces sin consecuencia: una siembra que duplicara el catálogo
// sería peor que no tener botón.
router.post("/accounts/seed", requirePerm(M, "CREAR"), guard((req, res) => {
  const a = con.cuentas(req.user?.id);
  if (!a.ok) return send(res, a);
  const empresa = require("../services/tenantScope").scope(req.user);
  if (!empresa.ok || empresa.crossOrg || empresa.organizationId == null) {
    return res.status(403).json({ ok: false, error: "EMPRESA_REQUERIDA",
      detail: "Un catálogo de cuentas pertenece a una empresa concreta." });
  }
  const r = con.sembrarClases(empresa.organizationId, req.user?.id);
  if (r.ok) audit(req, "CONTA_CLASES_SEMBRADAS", "acc_accounts", null,
                  { sembradas: r.sembradas, base: con.BASE_PUC });
  send(res, r);
}));

router.post("/accounts", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.crearCuenta(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "CONTA_CUENTA_CREADA", "acc_accounts", r.id,
                  { code: r.code, parent: r.parent_code });
  send(res, r);
}));

// ─── Períodos ───────────────────────────────────────────────────────────────

router.get("/periods", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.periodos(req.user?.id, req.query.year || null));
}));

// Cerrar es lo que impide que alguien toque un mes ya declarado, así que exige
// APROBAR y no CREAR: no es un registro más, es un candado.
router.post("/periods/close", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = con.cerrarPeriodo(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "CONTA_PERIODO_CERRADO", "acc_periods", null,
                  { year: r.year, month: r.month });
  send(res, r);
}));

router.post("/periods/reopen", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = con.reabrirPeriodo(req.body || {}, req.user?.id);
  // El motivo queda EN LA AUDITORÍA además de en la fila: reabrir un mes
  // declarado es lo que alguien tendrá que explicar después.
  if (r.ok) audit(req, "CONTA_PERIODO_REABIERTO", "acc_periods", null,
                  { year: r.year, month: r.month, motivo: req.body?.reason });
  send(res, r);
}));

// ─── Comprobante de diario ──────────────────────────────────────────────────

router.get("/vouchers", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.comprobantes(req.user?.id, {
    status: req.query.status || null,
    from: req.query.from || null,
    to: req.query.to || null,
    limit: req.query.limit,
  }));
}));

router.get("/vouchers/:id(\\d+)", requirePerm(M, "VER"), guard((req, res) => {
  const r = con.comprobante(req.params.id, req.user?.id);
  // 404 y no 403: un número que no es de esta empresa no debe distinguirse de
  // uno que no existe, porque la diferencia ya dice que existe y de quién.
  if (!r.ok && r.error === "NO_ENCONTRADO") return res.status(404).json(r);
  send(res, r);
}));

// Guardar. Con `post: true` entra al libro de una vez; sin él queda borrador.
// Un borrador descuadrado se guarda Y avisa, porque se está escribiendo.
router.post("/vouchers", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.crearComprobante(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "CONTA_COMPROBANTE_GUARDADO", "acc_vouchers", r.id,
                  { code: r.voucher_code, status: r.status, cuadra: r.cuadra });
  send(res, r);
}));

// Contabilizar exige APROBAR: meter un asiento al libro no es teclear, es
// afirmar que el libro dice eso.
router.patch("/vouchers/:id(\\d+)/post", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = con.contabilizar(req.params.id, req.user?.id);
  if (r.ok) audit(req, "CONTA_COMPROBANTE_CONTABILIZADO", "acc_vouchers",
                  Number(req.params.id), { code: r.voucher_code });
  send(res, r);
}));

router.patch("/vouchers/:id(\\d+)/reverse", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = con.reversar(req.params.id, req.body || {}, req.user?.id);
  if (r.ok) audit(req, "CONTA_COMPROBANTE_REVERSADO", "acc_vouchers",
                  Number(req.params.id),
                  { reversion: r.voucher_code, motivo: req.body?.reason });
  send(res, r);
}));

router.patch("/vouchers/:id(\\d+)/void", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = con.anularBorrador(req.params.id, req.body || {}, req.user?.id);
  if (r.ok) audit(req, "CONTA_BORRADOR_ANULADO", "acc_vouchers",
                  Number(req.params.id), { motivo: req.body?.reason });
  send(res, r);
}));

// ─── Balance de prueba ──────────────────────────────────────────────────────
//
// Solo lo contabilizado. Un balance que incluyera borradores no es un balance:
// es una intención.
router.get("/trial-balance", requirePerm(M, "VER"), guard((req, res) => {
  send(res, con.balanceDePrueba(req.user?.id, {
    from: req.query.from || null, to: req.query.to || null,
  }));
}));

// ─── Estados financieros ────────────────────────────────────────────────────
//
// GOS-225 · Se derivan del libro y NO se guardan: un estado financiero
// guardado es una cifra que dejó de corresponder a sus asientos, y entonces
// nadie sabe cuál de los dos manda.
//
// El balance recibe UNA fecha y el de resultados DOS, y no comparten firma a
// propósito: «cuánto tengo» arrastra todo lo anterior y «cuánto gané» no.
router.get("/balance-sheet", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ef.balance(req.user?.id, { hasta: req.query.hasta || null }));
}));

router.get("/income-statement", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ef.resultados(req.user?.id, {
    desde: req.query.desde || null, hasta: req.query.hasta || null }));
}));

module.exports = router;
