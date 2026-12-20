// GOS-168 · El consecutivo lleva el PREFIJO DE LA EMPRESA.
//
// Estas seis afirmaciones esperaban `DSP-2026-00001`, que es el formato de un
// usuario SIN empresa: el arnés sembraba el usuario sin `organization_id`, así
// que `consecutivo` no tenía empresa que poner y la prueba fijó ese formato
// como si fuera el del sistema.
//
// Con el usuario bien configurado el código real es `DSP-GLV-2026-00001`,
// porque la serie es POR EMPRESA desde GOS-126 —dos empresas del grupo no
// comparten numeración—. La expresión ahora acepta el segmento de la empresa y
// lo EXIGE: si algún día volviera a salir sin él, estaría numerando sin saber
// de quién es el documento.
"use strict";
// Altas de las entidades base.
//
// Defecto 3 de la auditoría de funcionalidad: ocho entidades no tenían forma
// de crearse por HTTP. Las rutas exponían lecturas y transiciones sobre
// registros existentes, pero nada creaba el registro.
//
// El efecto es peor que una funcionalidad ausente: los paneles listan cosas
// que no pueden existir. Quien abre un tablero de despachos sin forma de
// crear un despacho concluye que el sistema está roto, no que falta una
// pantalla.
//
// Estas pruebas cubren el alta y, sobre todo, lo que el alta debe RECHAZAR.
// Un endpoint de creación sin validación traslada el error a una restricción
// de la base, que sale como 500 y no dice qué campo corregir.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-create";

const db = require("../db/database");
const ec = require("../services/entityCreate");

const USER = db.prepare(`INSERT INTO users (username,password,role,name,email,active, organization_id)
  VALUES ('ec_u','x','LOGISTICS','EC','ec@t.local',1, (SELECT id FROM organizations WHERE code='GLV'))`).run().lastInsertRowid;

// ─── Despachos ───────────────────────────────────────────────────────────────

test("se crea un despacho y recibe consecutivo del sistema", () => {
  const r = ec.createDispatch({ carrier_name: "Transportes del Caribe",
    vehicle_plate: "ABC123", origin: "Barranquilla", destination: "Bogotá",
    planned_kg: 34000, freight_value: 4200000 }, USER);

  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.dispatch_code, /^DSP-[A-Z]+-\d{4}-\d{5}$/);
});

test("el consecutivo lo genera el sistema, no el cliente", () => {
  // Un código que viene del cuerpo de la petición lo puede repetir cualquiera.
  const a = ec.createDispatch({ carrier_name: "T", vehicle_plate: "X1",
    origin: "A", destination: "B", planned_kg: 1000 }, USER);
  const b = ec.createDispatch({ carrier_name: "T", vehicle_plate: "X2",
    origin: "A", destination: "B", planned_kg: 1000 }, USER);
  assert.notEqual(a.dispatch_code, b.dispatch_code);

  const na = Number(a.dispatch_code.split("-").pop());
  const nb = Number(b.dispatch_code.split("-").pop());
  assert.equal(nb, na + 1, "la serie avanza de uno en uno");
});

test("faltan campos y se dice CUÁLES, no un error genérico", () => {
  const r = ec.createDispatch({ carrier_name: "T" }, USER);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CAMPOS_REQUERIDOS");
  assert.deepEqual(r.fields.sort(), ["destination", "origin", "vehicle_plate"]);
});

test("un peso negativo se rechaza con el nombre del campo", () => {
  const r = ec.createDispatch({ carrier_name: "T", vehicle_plate: "X",
    origin: "A", destination: "B", planned_kg: -500 }, USER);
  assert.equal(r.error, "NO_PUEDE_SER_NEGATIVO");
  assert.equal(r.field, "planned_kg");
});

test("un número que no es número se rechaza antes de llegar a la base", () => {
  const r = ec.createDispatch({ carrier_name: "T", vehicle_plate: "X",
    origin: "A", destination: "B", freight_value: "mucho", planned_kg: 1000 }, USER);
  assert.equal(r.error, "NO_ES_NUMERO");
  assert.equal(r.field, "freight_value");
});

// ─── Anticipos ───────────────────────────────────────────────────────────────

test("se crea un anticipo", () => {
  const r = ec.createAdvance({ carrier_name: "Transportes del Caribe",
    freight_value: 4200000, advance_value: 2100000, advance_pct: 50 }, USER);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.advance_code, /^ANT-[A-Z]+-\d{4}-\d{5}$/);
});

test("un anticipo mayor que el flete se rechaza", () => {
  // No es un anticipo: es un préstamo sin respaldo en la operación, y quien lo
  // legalice nunca va a cuadrar.
  const r = ec.createAdvance({ carrier_name: "T",
    freight_value: 1000000, advance_value: 1500000 }, USER);
  assert.equal(r.error, "ANTICIPO_MAYOR_QUE_FLETE");
  assert.match(r.detail, /contra qué legalizarlo/);
});

test("un anticipo igual al flete sí se permite", () => {
  const r = ec.createAdvance({ carrier_name: "T",
    freight_value: 1000000, advance_value: 1000000 }, USER);
  assert.equal(r.ok, true);
});

// ─── Novedades ───────────────────────────────────────────────────────────────

test("una novedad se ata a un despacho que existe", () => {
  const d = ec.createDispatch({ carrier_name: "T", vehicle_plate: "N1",
    origin: "A", destination: "B", planned_kg: 1000 }, USER);
  const r = ec.createIssue({ dispatch_id: d.id, issue_type: "FALTANTE",
    detected_at: "2026-12-07", quantity_kg: 120 }, USER);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.issue_code, /^NOV-[A-Z]+-\d{4}-\d{5}$/);
});

test("una novedad sobre un despacho inexistente se rechaza", () => {
  const r = ec.createIssue({ dispatch_id: 999999, issue_type: "FALTANTE",
    detected_at: "2026-12-07" }, USER);
  assert.equal(r.error, "DESPACHO_NO_EXISTE");
});

test("una fecha que no es fecha se rechaza como fecha", () => {
  // Si pasa, acaba comparándose como texto y produce un resultado sin sentido:
  // un plazo de protesta calculado sobre "ayer" no es un plazo.
  for (const mala of ["ayer", "07/12/2026", "2026-13-45", ""]) {
    const r = ec.createIssue({ dispatch_id: 1, issue_type: "FALTANTE",
      detected_at: mala }, USER);
    assert.ok(r.error === "FECHA_INVALIDA" || r.error === "CAMPOS_REQUERIDOS",
      `"${mala}" debió rechazarse, dio ${r.error}`);
  }
});

// ─── Resoluciones de facturación ─────────────────────────────────────────────

test("se crea una resolución", () => {
  const r = ec.createResolution({ resolution_no: "18764001", prefix: "FE",
    number_from: 1, number_to: 5000,
    valid_from: "2026-01-01", valid_until: "2027-12-31" }, USER);
  assert.equal(r.ok, true, JSON.stringify(r));

  // El consecutivo actual arranca justo antes del inicio del rango, para que
  // el primero que se emita sea number_from.
  const row = db.prepare("SELECT * FROM fe_resolutions WHERE id = ?").get(r.id);
  assert.equal(row.current_number, 0);
});

test("dos resoluciones del mismo prefijo con rangos solapados se rechazan", () => {
  // Un número repetido ante la DIAN no se arregla con una corrección: hay que
  // anular y volver a emitir.
  const r = ec.createResolution({ resolution_no: "18764002", prefix: "FE",
    number_from: 4000, number_to: 9000,
    valid_from: "2026-01-01", valid_until: "2027-12-31" }, USER);
  assert.equal(r.error, "RANGO_SOLAPADO");
  assert.equal(r.with, "18764001");
});

test("un rango que no se solapa sí se acepta", () => {
  const r = ec.createResolution({ resolution_no: "18764003", prefix: "FE",
    number_from: 5001, number_to: 9000,
    valid_from: "2026-01-01", valid_until: "2027-12-31" }, USER);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("un rango invertido se rechaza", () => {
  const r = ec.createResolution({ resolution_no: "X1", prefix: "ZZ",
    number_from: 900, number_to: 100,
    valid_from: "2026-01-01", valid_until: "2027-01-01" }, USER);
  assert.equal(r.error, "RANGO_INVERTIDO");
});

test("una vigencia invertida se rechaza", () => {
  const r = ec.createResolution({ resolution_no: "X2", prefix: "YY",
    number_from: 1, number_to: 100,
    valid_from: "2027-01-01", valid_until: "2026-01-01" }, USER);
  assert.equal(r.error, "VIGENCIA_INVERTIDA");
});

test("una resolución duplicada se rechaza", () => {
  const r = ec.createResolution({ resolution_no: "18764001", prefix: "QQ",
    number_from: 1, number_to: 10,
    valid_from: "2026-01-01", valid_until: "2027-01-01" }, USER);
  assert.equal(r.error, "RESOLUCION_DUPLICADA");
});

// ─── Lotes de animales ───────────────────────────────────────────────────────

test("se crea un lote y el peso total se calcula solo", () => {
  const r = ec.createLot({ species_code: "BOV_NOVILLO", head_count: 400,
    avg_weight_kg: 420, origin_country: "CO", destination_country: "SA" }, USER);
  assert.equal(r.ok, true, JSON.stringify(r));

  const row = db.prepare("SELECT * FROM animal_lots WHERE id = ?").get(r.id);
  assert.equal(row.total_weight_kg, 400 * 420);
});

test("un lote de una especie fuera del alcance se rechaza", () => {
  // POR_ENGORDE está desactivada: el cerdo se exporta como canal y cortes.
  const r = ec.createLot({ species_code: "POR_ENGORDE", head_count: 10 }, USER);
  assert.equal(r.error, "ESPECIE_FUERA_DE_ALCANCE");
});

test("un lote de una especie que no existe se rechaza", () => {
  const r = ec.createLot({ species_code: "DRAGON", head_count: 10 }, USER);
  assert.equal(r.error, "ESPECIE_DESCONOCIDA");
});

test("un lote de cero o media cabeza se rechaza", () => {
  for (const n of [0, -5, 2.5, "muchas"]) {
    const r = ec.createLot({ species_code: "BOV_NOVILLO", head_count: n }, USER);
    assert.ok(r.error === "CABEZAS_INVALIDAS" || r.error === "CAMPOS_REQUERIDOS",
      `${n} cabezas debió rechazarse, dio ${r.error}`);
  }
});

// ─── Sistema de gestión ──────────────────────────────────────────────────────

test("se crean documento, auditoría y hallazgo", () => {
  const d = ec.createMgDocument({ code: "PR-001", title: "Procedimiento de compras" }, USER);
  assert.equal(d.ok, true, JSON.stringify(d));

  const a = ec.createAudit({ audit_type: "INTERNA", scope: "Proceso de compras",
    planned_from: "2027-02-01", planned_to: "2027-02-05" }, USER);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.match(a.audit_code, /^AUD-[A-Z]+-\d{4}-\d{5}$/);

  // GOS-50 · Decía `finding_type: "NO_CONFORMIDAD"`, que NO está en
  // `FINDING_TYPES` —NC_MAYOR, NC_MENOR, OBSERVACION, OPORTUNIDAD, FORTALEZA—.
  //
  // Pasaba porque nadie validaba contra esa lista: estaba declarada, exportada
  // y sin un solo `.includes` en todo el sistema, y la columna no tiene CHECK.
  //
  // Acá el tipo no es una etiqueta, es la GRAVEDAD, y es la escala de ISO
  // 19011: una NC_MAYOR obliga a acción correctiva con plazo y verificación de
  // eficacia; una OBSERVACION no. «NO_CONFORMIDAD» sin grado no existe en esa
  // escala, así que el hallazgo quedaba sin gravedad y por tanto sin la
  // obligación que le correspondía, en un módulo cuya razón de ser es
  // demostrarle a un auditor externo que los hallazgos se cierran.
  //
  // Se usa NC_MENOR, que es el grado más bajo de no conformidad: ante la duda,
  // el sistema no sube la gravedad de algo que nadie graduó.
  const h = ec.createFinding({ description: "No se evidencia evaluación de proveedores",
    finding_type: "NC_MENOR", audit_id: a.id, due_date: "2027-03-01" }, USER);
  assert.equal(h.ok, true, JSON.stringify(h));
  assert.match(h.finding_code, /^HAL-[A-Z]+-\d{4}-\d{5}$/);
});

test("un código de documento repetido se rechaza", () => {
  const r = ec.createMgDocument({ code: "PR-001", title: "Otro" }, USER);
  assert.equal(r.error, "CODIGO_EN_USO");
});

test("una auditoría que termina antes de empezar se rechaza", () => {
  const r = ec.createAudit({ scope: "Compras",
    planned_from: "2027-05-01", planned_to: "2027-04-01" }, USER);
  assert.equal(r.error, "FECHAS_INVERTIDAS");
});

test("una auditoría sin alcance se rechaza", () => {
  // La norma exige definir criterios y alcance antes de ejecutarla. Un
  // registro sin ellos solo sirve para que el programa anual parezca cumplido.
  const r = ec.createAudit({ audit_type: "INTERNA" }, USER);
  assert.equal(r.error, "CAMPOS_REQUERIDOS");
  assert.deepEqual(r.fields, ["scope"]);
});

test("un hallazgo sin descripción se rechaza", () => {
  const r = ec.createFinding({ finding_type: "OBSERVACION" }, USER);
  assert.equal(r.error, "CAMPOS_REQUERIDOS");
  assert.deepEqual(r.fields, ["description"]);
});

// ─── Costeo de agronegocios ──────────────────────────────────────────────────

test("se guarda un costeo con sus líneas", () => {
  // Sin líneas el costeo es un número sin explicación, y un número sin
  // explicación no se audita.
  const r = ec.saveCosting({ quantity_t: 15000, incoterm: "CFR" }, USER,
    { cif: 452.5, total_cost_cop_t: 2100000, sale_price_cop_t: 2625000,
      lines: [
        { concept: "Valor en aduana", category: "ORIGEN", amount_cop_t: 1900000 },
        { concept: "Puerto", category: "PUERTO", amount_cop_t: 200000 },
      ] });

  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.costing_code, /^COST-[A-Z]+-\d{4}-\d{5}$/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agro_costing_lines WHERE costing_id = ?")
                 .get(r.id).n, 2);
});

test("un costeo de cero toneladas se rechaza", () => {
  const r = ec.saveCosting({ quantity_t: 0 }, USER);
  assert.equal(r.error, "CANTIDAD_CERO");
});

test("un costeo sin cantidad se rechaza", () => {
  assert.equal(ec.saveCosting({}, USER).error, "CAMPO_REQUERIDO");
});

// ─── Ninguna alta revienta con un cuerpo vacío ───────────────────────────────

test("un cuerpo vacío devuelve un error de validación, nunca una excepción", () => {
  const altas = [ec.createDispatch, ec.createAdvance, ec.createIssue,
                 ec.createResolution, ec.createLot, ec.createMgDocument,
                 ec.createAudit, ec.createFinding, ec.saveCosting];
  for (const fn of altas) {
    const r = fn({}, USER);
    assert.equal(r.ok, false, `${fn.name} aceptó un cuerpo vacío`);
    assert.ok(r.error, `${fn.name} no dijo qué falta`);
  }
});

test("ninguna alta acepta undefined como cuerpo", () => {
  const altas = [ec.createDispatch, ec.createAdvance, ec.createIssue,
                 ec.createResolution, ec.createLot, ec.createMgDocument,
                 ec.createAudit, ec.createFinding, ec.saveCosting];
  for (const fn of altas) {
    const r = fn(undefined, USER);
    assert.equal(r.ok, false, `${fn.name} aceptó undefined`);
  }
});

// ─── El porcentaje del anticipo y su valor no pueden contradecirse ───────────
//
// `advance_pct` se guardaba tal como llegaba, sin ninguna relación con
// `advance_value` y `freight_value`. Con eso se podía guardar un flete de
// 1.000.000, un anticipo de 500.000 y un porcentaje de 5: el valor dice la
// mitad y el porcentaje dice la veinteava parte, y nada obligaba a que
// concordaran.
//
// NO SE ELIGE CUÁL ES EL DATO DE ENTRADA, y eso es deliberado: el acuerdo con
// la transportadora puede estar pactado en porcentaje ("50% de anticipo") o en
// valor ("dos millones por adelantado"), y cuál manda es una regla del negocio
// que nadie me ha dicho. Se reconcilia, que funciona bajo las dos lecturas.

// GOS-81 · El despacho nace con su EMPRESA, la del usuario 1 que estas
// pruebas usan como autor.
//
// Sembraba `created_by = 1` y ninguna empresa, y pasaba porque `createAdvance`
// no comprobaba el despacho. Al hacer que lo compruebe —como ya hacía
// `createIssue`— cuatro pruebas de este archivo se pusieron rojas y mostraron
// que sembraban una fila que el sistema no puede crear.
function despachoParaAnticipo(codigo) {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = 1")
    .get()?.organization_id ?? null;
  return db.prepare(
    "INSERT INTO ct_dispatches (dispatch_code,state,created_by,organization_id) VALUES (?,?,1,?)")
    .run(codigo, "CREADO", org).lastInsertRowid;
}
const anticipoBase = (dispatchId) => ({
  dispatch_id: dispatchId, carrier_name: "Transportes de prueba", concept: "Flete",
});

test("un porcentaje que contradice al valor se rechaza", () => {
  const d = despachoParaAnticipo("D-PCT-1");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 1000000, advance_value: 500000, advance_pct: 5 }, 1);
  assert.equal(r.ok, false);
  assert.equal(r.error, "PORCENTAJE_NO_CONCUERDA");
  // El mensaje tiene que traer los dos números: sin ellos, quien lo reciba no
  // sabe si corregir el porcentaje o el valor.
  assert.equal(r.porcentaje_enviado, 5);
  assert.equal(r.porcentaje_calculado, 50);
});

test("sin porcentaje, se deriva del valor y el flete", () => {
  const d = despachoParaAnticipo("D-PCT-2");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 1000000, advance_value: 500000 }, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare("SELECT advance_pct FROM ct_advances WHERE id=?").get(r.id).advance_pct, 50);
});

test("un porcentaje que concuerda se conserva tal como llegó", () => {
  const d = despachoParaAnticipo("D-PCT-3");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 1000000, advance_value: 500000, advance_pct: 50 }, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare("SELECT advance_pct FROM ct_advances WHERE id=?").get(r.id).advance_pct, 50);
});

test("un anticipo del 150% del flete se rechaza por el porcentaje", () => {
  // La regla del anticipo mayor que el flete ya existía y mira los valores.
  // Ésta mira el porcentaje, que es otra puerta a la misma incoherencia.
  const d = despachoParaAnticipo("D-PCT-4");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 1000000, advance_value: 500000, advance_pct: 150 }, 1);
  assert.equal(r.ok, false);
  assert.equal(r.error, "PORCENTAJE_IMPOSIBLE");
});

test("un tercio del flete se deriva con cuatro decimales, no dos", () => {
  // Guardar 33,33 perdería información que el valor sí tiene. Cuatro
  // decimales de punto porcentual conservan el tercio.
  const d = despachoParaAnticipo("D-PCT-5");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 1000000, advance_value: 333333 }, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare("SELECT advance_pct FROM ct_advances WHERE id=?").get(r.id).advance_pct,
    33.3333);
});

test("un 33,33 escrito a mano concuerda con el 33,3333 calculado", () => {
  // La tolerancia es una centésima de punto porcentual: suficiente para el
  // redondeo de quien lo escribe, y no para esconder un 5 contra un 50. Sin
  // ella, reconciliar habría convertido cada captura manual en un error.
  const d = despachoParaAnticipo("D-PCT-6");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 1000000, advance_value: 333333, advance_pct: 33.33 }, 1);
  assert.equal(r.ok, true, `rechazó un redondeo legítimo: ${JSON.stringify(r)}`);
});

test("la regla de anticipo mayor que flete sigue vigente", () => {
  // No regresión: la comprobación que ya existía no puede haberse perdido al
  // agregar la del porcentaje.
  const d = despachoParaAnticipo("D-PCT-7");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 1000000, advance_value: 1500000 }, 1);
  assert.equal(r.ok, false);
  assert.equal(r.error, "ANTICIPO_MAYOR_QUE_FLETE");
});

// ─── GOS-99 · DEFECTO 42 · EL ANTICIPO DEL 100 % DEL FLETE ──────────────────

test("DEFECTO 42: un anticipo del 100 % del flete avisa, y dice qué cuesta", () => {
  // «Legítimo en un caso excepcional, impagable como norma, porque si se
  // anticipa todo no queda saldo contra el que descontar una novedad de
  // entrega.» Pasaba sin una palabra.
  const d = despachoParaAnticipo("D-100-1");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 2000000, advance_value: 2000000 }, 1);

  // AVISA Y NO BLOQUEA: la auditoría dice «excepcional», no «prohibido». Un
  // transportador nuevo que no da crédito se paga así, y bloquearlo frenaría
  // un camión por una regla que nadie fijó.
  assert.equal(r.ok, true, `no debía bloquear: ${JSON.stringify(r)}`);
  assert.equal(r.saldo_contra_novedades, 0);
  assert.ok(r.aviso, "entra, pero no en silencio");
  // El aviso tiene que decir QUÉ CUESTA y no solo que es el 100 %. «Anticipo
  // del 100 %» es un dato que quien lo capturó ya sabe; lo que no sabe es que
  // se quedó sin con qué descontar un faltante.
  assert.match(r.aviso, /NO QUEDA SALDO/);
  assert.match(r.aviso, /faltantes|averías|demoras/);
});

test("DEFECTO 42: con saldo, aunque sea poco, NO avisa", () => {
  // La mitad que más importa de un aviso: que no salte donde no aplica. Un
  // aviso en cada anticipo enseña a ignorarlo en una semana.
  //
  // Y marca el límite de lo que decidí: avisa en el CERO exacto, que es un
  // hecho —no hay nada que descontar—, y no desde un 90 % o un 95 %, que sería
  // un número mío. Cuánto saldo hace falta depende de cuánto vale una novedad
  // típica, y ese dato es del negocio. Está preguntado.
  const d = despachoParaAnticipo("D-100-2");
  const r = ec.createAdvance({ ...anticipoBase(d),
    freight_value: 2000000, advance_value: 1999000 }, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.saldo_contra_novedades, undefined,
    "sin aviso de saldo no hay saldo que explicar");
  // NO se afirma que `aviso` sea undefined, y es una corrección a mi primera
  // versión de esta prueba: el anticipo de este arnés usa el concepto «Flete»,
  // que está fuera de la lista declarada y tiene su propio aviso desde GOS-50.
  // Afirmar que no hay NINGÚN aviso medía el arnés, no la conducta. Lo que
  // esta prueba sostiene es que el aviso del SALDO no sale.
  assert.ok(!(r.aviso || "").includes("NO QUEDA SALDO"),
    `el aviso del saldo no debía salir con saldo disponible: ${r.aviso}`);
});

test("DEFECTO 42: el aviso del 100 % y el del concepto conviven", () => {
  // Un anticipo puede tener a la vez un concepto fuera de la lista y el 100 %
  // del flete. Devolver solo uno dejaría el otro sin decir, que es como se
  // pierden los avisos cuando se agregan de a uno.
  const d = despachoParaAnticipo("D-100-3");
  const r = ec.createAdvance({ ...anticipoBase(d), concept: "Flete",
    freight_value: 2000000, advance_value: 2000000 }, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.avisos.length, 2, `se esperaban los dos avisos: ${JSON.stringify(r.avisos)}`);
  // `aviso` en singular se conserva porque ya hay pantallas y pruebas que lo
  // leen: mejorar sin dañar lo que funciona.
  assert.ok(r.aviso.includes(r.avisos[0]) && r.aviso.includes(r.avisos[1]));
});
