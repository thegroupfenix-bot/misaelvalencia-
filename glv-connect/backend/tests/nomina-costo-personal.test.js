"use strict";
// ─── GOS-102 · QUÉ CUESTA UN EMPLEADO · LAS TRES ZONAS ──────────────────────
//
// > «Construye módulo de nómina con normas vigentes colombianas y el lado
// >  Brasil y de Estados Unidos. Agregar salario a cada cargo y éste liquidar
// >  sobre esa base parafiscales y otros. Así podemos definir qué nos cuesta un
// >  empleado al mes, los costos en la empresa y por operación.»
//
// LO QUE ESTAS PRUEBAS VIGILAN, Y POR QUÉ CADA COSA
//
// Un módulo de costo de personal se puede equivocar de tres maneras distintas,
// y las tres son caras:
//
//   1. CON LA ARITMÉTICA. Un 8,33 % mal aplicado sobre cuarenta salarios y
//      doce meses no se nota en una pantalla y sí en el presupuesto del año.
//      Hay cifras exactas, calculadas a mano, para los tres países.
//   2. CON LAS BASES. En Colombia el auxilio de transporte NO es base de salud
//      ni de pensión y SÍ es base de cesantías y prima. Es el error más común
//      del cálculo a mano, y acá tiene prueba propia.
//   3. CON LO QUE NO DICE. Un total de nómina que no avise de la gente que
//      quedó fuera —cargos ocupados sin salario fijado— es un total que
//      alguien va a usar para presupuestar.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-nomina";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const pr = require("../services/payroll");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("nom_admin", "SUPER_ADMIN");

describe("Costo de personal en Colombia, Brasil y Estados Unidos", () => {

const orgDe = (code) =>
  db.prepare("SELECT id FROM organizations WHERE code = ?").get(code).id;
const cargo = (code) =>
  db.prepare("SELECT id FROM positions WHERE code = ?").get(code).id;

// Un cargo nuevo por prueba: así una prueba no hereda el salario que fijó otra,
// que es cómo una suite de nómina empieza a medir el arnés.
let n = 0;
function cargoNuevo(nombre) {
  const code = `PRU_NOMINA_${++n}`;
  return db.prepare(`INSERT INTO positions (code, name, description, default_role, area)
    VALUES (?,?,?,'AGENTE','FINANZAS')`).run(code, nombre, nombre).lastInsertRowid;
}

// ─── LAS TARIFAS SON DATOS CON FUENTE, NO CONSTANTES ───────────────────────

test("las tarifas de los tres países están cargadas, con su fuente", () => {
  for (const pais of ["CO", "BR", "US"]) {
    const t = pr.tarifas(pais, "2026-12-08");
    assert.ok(t.size >= 5, `${pais} tiene ${t.size} tarifas vigentes`);
    for (const [code, fila] of t) {
      // La fuente es obligatoria en el esquema, pero una fuente vacía pasaría
      // el NOT NULL. Un porcentaje sin fuente es un número que nadie puede
      // verificar y que nadie se atreve a corregir.
      assert.ok(String(fila.source || "").trim().length > 8,
        `${pais}/${code} no dice de dónde sale: "${fila.source}"`);
    }
  }
});

test("el salario mínimo colombiano de 2026 es el del decreto", () => {
  const t = pr.tarifas("CO", "2026-12-08");
  assert.equal(t.get("SALARIO_MINIMO").value, "1750905");
  assert.equal(t.get("AUXILIO_TRANSPORTE").value, "249095");
  assert.match(t.get("SALARIO_MINIMO").source, /Decreto 1469/);
});

test("una tarifa de otra fecha devuelve la que regía ESE día", () => {
  // Es la razón de ser de la tabla. El minimum wage de Florida subió el
  // 2026-09-30, así que preguntar por agosto y por octubre tiene que dar
  // valores distintos, y preguntar por agosto el año que viene tiene que
  // seguir dando el de agosto.
  const antes = pr.tarifas("US", "2026-08-01");
  const despues = pr.tarifas("US", "2026-10-01");
  assert.equal(antes.get("SALARIO_MINIMO_FL"), undefined,
    "antes del 30 de septiembre esa vigencia no había empezado");
  assert.equal(despues.get("SALARIO_MINIMO_FL").value, "15.00");
});

// ─── LAS DECISIONES DEL DUEÑO, FIJADAS ────────────────────────────────────
//
// Estas tres pruebas no miden aritmética: miden que lo SEMBRADO sea lo que el
// dueño contestó. Son las que impiden que un valor por omisión mío vuelva a
// colarse como si fuera un hecho, que es justo lo que pasó con la exoneración.

test("DUEÑO: las tres sociedades NO están exoneradas del 114-1", () => {
  // Yo lo había dejado en «sí» razonando que las tres son sociedades
  // declarantes de renta. El dueño contestó «no, actualmente no».
  //
  // Importa más de lo que parece: son 13,5 puntos del salario —270.000 pesos al
  // mes sobre dos millones— así que mi valor por omisión subestimaba el costo
  // de CADA empleado colombiano. Es el ejemplo de por qué esto no se decide en
  // el código: mi razonamiento era defendible y el hecho era el contrario.
  const propias = db.prepare(
    "SELECT code, payroll_exonerated FROM organizations WHERE kind = 'PROPIA'").all();
  assert.ok(propias.length >= 3);
  for (const o of propias) {
    assert.equal(o.payroll_exonerated, 0,
      `${o.code} quedó marcada como exonerada, y el dueño dijo que no lo está`);
  }
});

test("DUEÑO: Brasil está DENTRO del Simples Nacional, y el RAT es el máximo", () => {
  // Yo había tomado «fuera del Simples» —el más caro— con el criterio de no
  // esconder un costo. El real era el menor. El criterio sigue siendo el
  // correcto para cuando no se sabe: de las dos equivocaciones, la que avisa de
  // un costo que no existe se descubre al revisar, y la que esconde uno que sí
  // se descubre pagando.
  const br = db.prepare(
    `SELECT payroll_tax_regime, payroll_rat_pct FROM organizations
      WHERE country = 'BR' AND kind = 'PROPIA'`).get();
  assert.equal(br.payroll_tax_regime, "SIMPLES_NACIONAL");
  assert.equal(br.payroll_rat_pct, "3");
});

test("DUEÑO: con las respuestas aplicadas, el costo colombiano SUBE", () => {
  // La consecuencia medida de la respuesta B2, para que quede una cifra y no
  // una afirmación. Con la empresa como el dueño la dejó —no exonerada— un
  // salario de 2.000.000 con ARL clase I cuesta 270.000 más que con mi valor
  // por omisión.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Comparación con la respuesta del dueño");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 200000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });

  const comoQuedo = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                             dia: "2026-12-08" });
  assert.ok(comoQuedo.lines.some(l => l.code === "SALUD_EMPLEADOR"),
    "sin exoneración, la salud del empleador SÍ se liquida");
  assert.ok(comoQuedo.lines.some(l => l.code === "SENA"));
  assert.ok(comoQuedo.lines.some(l => l.code === "ICBF"));

  // 13,5 % de 2.000.000 = 270.000, que es lo que mi valor por omisión no
  // contaba.
  const salud = comoQuedo.lines.find(l => l.code === "SALUD_EMPLEADOR").amount;
  const sena = comoQuedo.lines.find(l => l.code === "SENA").amount;
  const icbf = comoQuedo.lines.find(l => l.code === "ICBF").amount;
  assert.equal(Number(salud) + Number(sena) + Number(icbf), 270000);
});

// ─── COLOMBIA · LA ARITMÉTICA, CIFRA POR CIFRA ─────────────────────────────

test("COLOMBIA: el costo de un cargo cuadra cifra por cifra", () => {
  // Salario de 2.000.000, empresa exonerada, ARL clase V (operación
  // portuaria). Calculado a mano:
  //
  //   salario                       2.000.000
  //   auxilio de transporte           249.095   (gana menos de 2 SMMLV)
  //   pensión 12 % de 2.000.000       240.000
  //   caja 4 % de 2.000.000            80.000
  //   ARL clase V 6,96 % de 2.000.000 139.200
  //   cesantías 8,33 % de 2.249.095   187.349,61
  //   intereses 1 % de 2.249.095       22.490,95
  //   prima 8,33 % de 2.249.095       187.349,61
  //   vacaciones 4,17 % de 2.000.000   83.400
  //                                 ───────────
  //                                 3.188.885,17
  const org = orgDe("GLV");
  db.prepare("UPDATE organizations SET payroll_exonerated = 1 WHERE id = ?").run(org);
  const pos = cargoNuevo("Operario de patio");
  const f = pr.fijarSalario({ organizationId: org, positionId: pos,
    monthlyMinor: 200000000, currency: "COP", riskClass: "V",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  assert.equal(f.ok, true, JSON.stringify(f));

  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-12-08" });
  assert.equal(c.ok, true, JSON.stringify(c));
  const de = (code) => c.lines.find(l => l.code === code);

  assert.equal(de("SALARIO").amount, 2000000);
  assert.equal(de("AUXILIO_TRANSPORTE").amount, 249095);
  assert.equal(de("PENSION_EMPLEADOR").amount, 240000);
  assert.equal(de("CAJA_COMPENSACION").amount, 80000);
  assert.equal(de("ARL_CLASE_V").amount, 139200);
  assert.equal(de("CESANTIAS").amount, 187349.61);
  assert.equal(de("INTERESES_CESANTIAS").amount, 22490.95);
  assert.equal(de("PRIMA").amount, 187349.61);
  assert.equal(de("VACACIONES").amount, 83400);
  assert.equal(c.total, 3188885.17);

  // El factor es la cifra que se mira primero: por cada peso de salario,
  // cuánto cuesta el empleado.
  assert.equal(c.factor, 1.5944);
});

test("COLOMBIA: el auxilio de transporte es base de prestaciones y NO de seguridad social", () => {
  // EL ERROR MÁS COMÚN DEL CÁLCULO A MANO, Y TIENE PRUEBA PROPIA.
  //
  // Si el auxilio entrara en la base de pensión, la pensión de un salario de
  // 2.000.000 sería 269.891 en vez de 240.000. Si NO entrara en la de
  // cesantías, serían 166.600 en vez de 187.349,61. Las dos equivocaciones son
  // del mismo tamaño y van en direcciones opuestas, así que un total correcto
  // por casualidad es posible: hay que mirar las líneas.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Auxiliar con auxilio");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 200000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-12-08" });
  const de = (code) => c.lines.find(l => l.code === code);

  // Pensión: 12 % de 2.000.000 SIN el auxilio.
  assert.equal(de("PENSION_EMPLEADOR").amount, 240000);
  // Cesantías: 8,33 % de 2.249.095 CON el auxilio.
  assert.equal(de("CESANTIAS").amount, 187349.61);
  // Vacaciones: sobre el salario, sin auxilio —en vacaciones no hay
  // desplazamiento que auxiliar—.
  assert.equal(de("VACACIONES").amount, 83400);
});

test("COLOMBIA: por encima de 2 salarios mínimos no hay auxilio, y lo dice", () => {
  const org = orgDe("GLV");
  const pos = cargoNuevo("Director sin auxilio");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 1000000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-12-08" });
  assert.equal(c.lines.find(l => l.code === "AUXILIO_TRANSPORTE"), undefined);
  assert.ok(c.avisos.some(a => /auxilio de transporte/.test(a)),
    `tenía que avisar por qué no lo incluyó: ${JSON.stringify(c.avisos)}`);
});

test("COLOMBIA: la exoneración del 114-1 vale TRECE PUNTOS Y MEDIO, y se ve", () => {
  // Es la decisión que más mueve el costo de un empleado colombiano, y por eso
  // NO se decide en el código: es una marca de la empresa. Esta prueba mide la
  // diferencia exacta entre tenerla y no tenerla.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Comparación de exoneración");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 200000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });

  db.prepare("UPDATE organizations SET payroll_exonerated = 1 WHERE id = ?").run(org);
  const con = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                       dia: "2026-12-08" });
  db.prepare("UPDATE organizations SET payroll_exonerated = 0 WHERE id = ?").run(org);
  const sin = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                       dia: "2026-12-08" });
  db.prepare("UPDATE organizations SET payroll_exonerated = 1 WHERE id = ?").run(org);

  // Salud 8,5 + SENA 2 + ICBF 3 = 13,5 % de 2.000.000 = 270.000.
  assert.equal(Number(sin.total) - Number(con.total), 270000);
  assert.ok(con.avisos.some(a => /114-1/.test(a)),
    "con exoneración hay que decir QUE se aplicó y cuánto vale");
  assert.ok(sin.lines.some(l => l.code === "SALUD_EMPLEADOR"));
  assert.ok(sin.lines.some(l => l.code === "SENA"));
  assert.ok(sin.lines.some(l => l.code === "ICBF"));
});

test("COLOMBIA: la exoneración NO vale por encima de 10 salarios mínimos", () => {
  // El tope del artículo 114-1. Una empresa marcada como exonerada SÍ paga los
  // tres conceptos por un salario alto, y el sistema lo dice en vez de
  // aplicarle la exoneración en silencio.
  const org = orgDe("GLV");
  db.prepare("UPDATE organizations SET payroll_exonerated = 1 WHERE id = ?").run(org);
  const pos = cargoNuevo("Gerente por encima del tope");
  // 10 SMMLV son 17.509.050. Veinte millones lo superan.
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 2000000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-12-08" });
  assert.ok(c.lines.some(l => l.code === "SENA"),
    "por encima de 10 SMMLV el SENA se paga aunque la empresa sea declarante");
  assert.ok(c.avisos.some(a => /supera/.test(a)));
});

test("COLOMBIA: un cargo sin clase de riesgo avisa que el costo está incompleto", () => {
  // La ARL va de 0,522 % a 6,96 %: en una operación portuaria es la diferencia
  // entre clase I y clase V. Adivinarla sería inventar un costo; callarla
  // sería dar un total incompleto como si estuviera completo.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Cargo sin ARL");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 200000000,
    currency: "COP", validFrom: "2026-01-01" });
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-12-08" });
  assert.equal(c.lines.some(l => l.code.startsWith("ARL")), false);
  assert.ok(c.avisos.some(a => /clase de riesgo/.test(a) && /0,522/.test(a)),
    `el aviso tiene que decir cuánto se está dejando de contar: ${JSON.stringify(c.avisos)}`);
});

// ─── BRASIL · EL RÉGIMEN TRIBUTARIO CAMBIA TODO ────────────────────────────

test("BRASIL: fuera del Simples se pagan INSS patronal, RAT y terceros", () => {
  // Salario de 5.000 reales fuera del Simples. A mano:
  //   FGTS 8 %           400
  //   13º 8,33 %         416,50
  //   férias 8,33 %      416,50
  //   terço 2,78 %       139
  //   INSS 20 %        1.000
  //   RAT 3 %            150
  //   terceros 5,8 %     290
  //                   ────────
  //   total          7.812,00
  const org = orgDe("GLVBR");
  db.prepare("UPDATE organizations SET payroll_tax_regime = 'FUERA_DEL_SIMPLES' WHERE id = ?")
    .run(org);
  const pos = cargoNuevo("Operador Brasil");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 500000,
    currency: "BRL", validFrom: "2026-01-01" });
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-12-08" });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.total, 7812);
  assert.equal(c.factor, 1.5624);
  assert.ok(c.lines.some(l => l.code === "INSS_PATRONAL"));
});

test("BRASIL: dentro del Simples el INSS patronal NO se suma, y se dice", () => {
  // Dentro del Simples esos encargos van dentro del DAS. Sumarlos acá los
  // cobraría dos veces, y es la clase de error que infla el costo de una
  // operación sin que nadie sepa de dónde salió.
  const org = orgDe("GLVBR");
  const pos = cargoNuevo("Operador Brasil Simples");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 500000,
    currency: "BRL", validFrom: "2026-01-01" });
  db.prepare("UPDATE organizations SET payroll_tax_regime = 'SIMPLES_NACIONAL' WHERE id = ?")
    .run(org);
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-12-08" });
  db.prepare("UPDATE organizations SET payroll_tax_regime = 'FUERA_DEL_SIMPLES' WHERE id = ?")
    .run(org);

  assert.equal(c.lines.some(l => l.code === "INSS_PATRONAL"), false);
  assert.equal(c.lines.some(l => l.code === "TERCEIROS"), false);
  // El FGTS sí se paga en los dos regímenes.
  assert.ok(c.lines.some(l => l.code === "FGTS"));
  assert.ok(c.avisos.some(a => /Simples/.test(a) && /DAS/.test(a)));
  // 5.000 + 400 + 416,50 + 416,50 + 139 = 6.372
  assert.equal(c.total, 6372);
});

// ─── ESTADOS UNIDOS · LOS TOPES ANUALES, QUE NO EXISTEN EN LOS OTROS DOS ───

test("EE. UU.: el primer mes es el más caro, y el sistema lo advierte", () => {
  // 6.000 dólares al mes, sin nada pagado antes en el año:
  //   SS 6,2 %        372
  //   Medicare 1,45 %  87
  //   FUTA 0,6 %       36
  //   SUTA FL 2,7 %   162
  //              ────────
  //   total       6.657
  const org = orgDe("GLVUS");
  const pos = cargoNuevo("Coordinator Miami");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 600000,
    currency: "USD", validFrom: "2026-01-01" });
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-03-15" });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.total, 6657);
  // El aviso es obligatorio: un costo mensual de EE. UU. sin decir que depende
  // del acumulado del año es una cifra que alguien va a multiplicar por doce.
  assert.ok(c.avisos.some(a => /MES MÁS CARO/.test(a)),
    JSON.stringify(c.avisos));
});

test("EE. UU.: pasado el tope de Social Security, el costo mensual BAJA", () => {
  // ES LA PARTE QUE UN CÁLCULO INGENUO SE COME, y la que no tiene equivalente
  // en Colombia ni en Brasil.
  //
  // Con 184.000 ya pagados y un tope de 184.500, este mes solo son gravables
  // 500 dólares: SS son 31 y no 372. Y FUTA y el desempleo estatal, cuyo tope
  // es 7.000, ya no se pagan.
  const org = orgDe("GLVUS");
  const pos = cargoNuevo("Executive Miami");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 600000,
    currency: "USD", validFrom: "2026-01-01" });
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
    dia: "2026-11-15", acumuladoAnualMinor: 18400000 });

  const de = (code) => c.lines.find(l => l.code === code);
  assert.equal(de("SS_EMPLEADOR").amount, 31, "6,2 % de los 500 que faltan para el tope");
  assert.match(de("SS_EMPLEADOR").nota, /tope anual/);
  assert.equal(de("FUTA").amount_minor, 0);
  assert.equal(de("SUTA_FL").amount_minor, 0);
  // Medicare NO tiene tope: se sigue pagando completo.
  assert.equal(de("MEDICARE_EMPLEADOR").amount, 87);
  assert.equal(c.total, 6118);
});

// ─── EL SALARIO VIVE EN EL CARGO, Y CON VIGENCIA ───────────────────────────

test("fijar un salario nuevo CIERRA el anterior y no lo borra", () => {
  // Es lo que permite recalcular diciembre después del aumento de enero. Sin
  // esto, el costo de un mes cerrado cambiaría con cada aumento.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Cargo con aumento");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 200000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  const r = pr.fijarSalario({ organizationId: org, positionId: pos,
    monthlyMinor: 250000000, currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-07-01" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.cerro_vigencia_anterior, "la vigencia anterior tiene que quedar cerrada");

  const enMarzo = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                           dia: "2026-03-15" });
  const enAgosto = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                            dia: "2026-08-15" });
  assert.equal(enMarzo.salary_minor, 200000000, "marzo sigue costando lo de marzo");
  assert.equal(enAgosto.salary_minor, 250000000);
});

test("un salario por debajo del mínimo AVISA y no bloquea", () => {
  // La decisión que conviene explicar: un salario bajo el mínimo es ilegal, así
  // que la tentación es rechazarlo. Pero el mínimo del sistema es un dato que
  // se carga a mano y puede estar viejo, y bloquear con una tarifa vieja
  // impediría registrar un salario legal. Con aviso, el que queda señalado es
  // el DATO y no la persona.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Cargo bajo el mínimo");
  const r = pr.fijarSalario({ organizationId: org, positionId: pos,
    monthlyMinor: 50000000, currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  assert.equal(r.ok, true, "avisa, no bloquea");
  assert.ok(r.avisos.some(a => /POR DEBAJO del mínimo/.test(a)), JSON.stringify(r));
});

test("un cargo sin salario no se estima: se dice que falta", () => {
  // La alternativa era estimarlo con el salario mínimo o con el promedio. Un
  // costo estimado se mete en el margen de una operación y nadie sabe que era
  // una estimación.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Cargo sin salario");
  const c = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                     dia: "2026-12-08" });
  assert.equal(c.ok, false);
  assert.equal(c.error, "CARGO_SIN_SALARIO");
  assert.match(c.detail, /no se estima/);
});

test("el salario de un cargo en una empresa NO se ve desde otra", () => {
  // El salario de los cargos de GLV Services SAS no se ve desde Miami. El mismo
  // cargo en dos empresas tiene dos salarios, y preguntar por el de una desde
  // la otra tiene que decir que falta, no devolver el ajeno.
  const co = orgDe("GLV");
  const us = orgDe("GLVUS");
  const pos = cargoNuevo("Cargo de dos empresas");
  pr.fijarSalario({ organizationId: co, positionId: pos, monthlyMinor: 300000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  const desdeMiami = pr.costoMensualDeCargo({ organizationId: us, positionId: pos,
                                              dia: "2026-12-08" });
  assert.equal(desdeMiami.ok, false);
  assert.equal(desdeMiami.error, "CARGO_SIN_SALARIO");
});

// ─── EL COSTO DE LA EMPRESA, Y LO QUE EL TOTAL NO INCLUYE ──────────────────

test("el total de la empresa avisa de la gente que quedó fuera", () => {
  // UN TOTAL DE NÓMINA QUE NO DIGA CUÁNTA GENTE QUEDÓ FUERA ES UN TOTAL QUE
  // ALGUIEN VA A USAR PARA PRESUPUESTAR.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Cargo ocupado sin salario");
  // Una persona en ese cargo, y el cargo sin salario fijado.
  db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,position_id,organization_id,
     first_login,profile_completed)
    VALUES (?,'x','AGENTE','Sin Costear','sincostear@t.glv',1,?,?,0,1)`)
    .run(`sin_costo_${pos}`, pos, org);

  const r = pr.costoDeLaEmpresa({ organizationId: org, dia: "2026-12-08" });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  const hueco = r.positions_without_salary.find(p => p.position_id === pos);
  assert.ok(hueco, "el cargo ocupado sin salario tiene que aparecer como hueco");
  assert.equal(hueco.headcount, 1);
  assert.match(r.aviso, /NO.*está en este total|no.*está en este total/);
});

test("un cargo con salario y sin nadie es una VACANTE costeada, no un hueco", () => {
  // La distinción importa: el costo de una vacante es justo lo que sirve para
  // decidir si se contrata, y meterlo en el total de la nómina del mes lo
  // inflaría con sueldos que nadie está cobrando.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Vacante costeada");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 400000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  const r = pr.costoDeLaEmpresa({ organizationId: org, dia: "2026-12-08" });
  const v = r.vacancies.find(x => x.position_id === pos);
  assert.ok(v, "tiene que aparecer como vacante con su costo");
  assert.equal(r.positions_without_salary.some(p => p.position_id === pos), false);
  // Y no suma al total, porque nadie lo ocupa.
  const fila = r.positions.find(p => p.position_id === pos);
  assert.equal(fila.headcount, 0);
  assert.equal(fila.total_minor, 0);
});

// ─── EL COSTO POR OPERACIÓN ────────────────────────────────────────────────

test("el costo por operación sale de la dedicación REGISTRADA, no de un reparto", () => {
  // LA DECISIÓN QUE MÁS CONVIENE EXPLICAR DE TODO EL MÓDULO.
  //
  // Repartir el costo del mes entre las operaciones abiertas da un número para
  // todas sin pedirle nada a nadie, y es un número inventado: el costo de la
  // operación que necesitó tres días de un jefe de patio no se parece al de la
  // que necesitó tres semanas. Un costo inventado se mete en el margen, el
  // margen se reporta, y nadie sabe que la cifra salió de una regla de reparto.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Jefe de patio");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 210000000,
    currency: "COP", riskClass: "IV",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });

  const op = db.prepare(`INSERT INTO operations_spine
    (operation_code, operation_kind, client_name, product, quantity, uom,
     organization_id, created_by)
    VALUES ('OP-NOM-1','IMPORTACION','Cliente Nómina','Urea',1000,'TM',?,?)`)
    .run(org, ADMIN.id).lastInsertRowid;

  // Sin dedicación registrada: cero, y lo DICE en vez de inventar.
  const vacio = pr.costoDeOperacion({ operationId: op, period: "2026-11" });
  assert.equal(vacio.ok, true, JSON.stringify(vacio));
  assert.equal(vacio.total_minor, 0);
  assert.match(vacio.aviso, /no reparte el costo por una regla/);

  // Con 105 horas de dedicación sobre 210 horas-mes: la mitad del costo.
  const d = pr.registrarDedicacion({ operationId: op, positionId: pos,
    period: "2026-11", hours: 105, userId: ADMIN.id });
  assert.equal(d.ok, true, JSON.stringify(d));

  const con = pr.costoDeOperacion({ operationId: op, period: "2026-11" });
  const mensual = pr.costoMensualDeCargo({ organizationId: org, positionId: pos,
                                           dia: "2026-11-28" });
  assert.equal(con.lines.length, 1);
  assert.equal(con.lines[0].share_pct, 50);
  assert.equal(con.total_minor, Math.round(mensual.total_minor / 2));
});

test("lo no asignado a ninguna operación se dice en voz alta", () => {
  // La contraparte honesta. Si la nómina del mes cuesta cien y las operaciones
  // tienen asignado treinta, hay setenta que alguien tiene que explicar: o es
  // personal de estructura, o es dedicación que nadie registró. El sistema no
  // adivina cuál de las dos, y lo dice así.
  //
  // MI PRIMERA VERSIÓN DE ESTA PRUEBA NO MEDÍA NADA, y lo que la delató fue
  // justo el hallazgo de abajo: afirmé que lo no asignado era mayor que cero
  // sin poner a NADIE en un cargo costeado, así que el total de la empresa era
  // cero y mi aserción solo probaba que 0 > 0 es falso. Hay que construir el
  // caso: una persona, en un cargo con salario.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Estructura sin operación");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 300000000,
    currency: "COP", riskClass: "I",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,position_id,organization_id,
     first_login,profile_completed)
    VALUES (?,'x','AGENTE','De Estructura','estructura@t.glv',1,?,?,0,1)`)
    .run(`estructura_${pos}`, pos, org);

  const r = pr.costoSinAsignar({ organizationId: org, period: "2026-11" });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.ok(Number(r.unassigned_minor) > 0,
    `con una persona costeada y sin dedicación registrada, lo no asignado tiene ` +
    `que ser mayor que cero: ${JSON.stringify(r)}`);
  assert.match(r.detail, /personal de estructura o dedicación que nadie registró/);
  // Y cuadra: asignado + sin asignar = total.
  assert.equal(Number(r.assigned_minor) + Number(r.unassigned_minor),
               Number(r.total_minor));
});

test("HALLAZGO: la gente sin cargo del catálogo NO está en el total, y se dice", () => {
  // MEDIDO AL CONSTRUIR ESTE MÓDULO: en el sistema NINGÚN usuario tiene
  // `position_id`. Seis de ocho tienen el cargo escrito como TEXTO LIBRE en
  // `users.position`, que no apunta al catálogo de cargos.
  //
  // Consecuencia: el total de la nómina sale CERO, como si la empresa no
  // tuviera costo de personal. Y un cero es la peor respuesta posible acá,
  // porque no parece un error: parece un hecho.
  //
  // No lo arreglé adivinando. Emparejar «Jefe de Operación» con
  // JEFE_OPERACION_TIERRA por parecido de texto es como se le asigna el salario
  // de un cargo a la persona equivocada. Lo que hace el sistema es CONTARLOS y
  // decirlo, que es lo que convierte un cero mudo en una tarea.
  const org = orgDe("GLV");
  const r = pr.costoDeLaEmpresa({ organizationId: org, dia: "2026-12-08" });
  assert.ok(r.people_without_position > 0,
    "el arnés tiene usuarios sin cargo asignado: si esto llega a cero, la " +
    "prueba dejó de medir el caso");
  assert.equal(r.completo, false,
    "mientras haya gente fuera, el total es un PISO y no la nómina");
  assert.ok(r.avisos.some(a => /SIN CARGO del catálogo/.test(a)),
    JSON.stringify(r.avisos));
});

test("más horas que las que tiene un mes avisa y no bloquea", () => {
  // Existen los meses con horas extras, y las horas-mes del sistema son una
  // convención, no un hecho. Bloquear impediría registrar un mes real.
  const org = orgDe("GLV");
  const pos = cargoNuevo("Jefe con extras");
  pr.fijarSalario({ organizationId: org, positionId: pos, monthlyMinor: 210000000,
    currency: "COP", riskClass: "IV",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" });
  const op = db.prepare(`INSERT INTO operations_spine
    (operation_code, operation_kind, client_name, product, quantity, uom,
     organization_id, created_by)
    VALUES ('OP-NOM-2','IMPORTACION','Cliente Extras','Urea',1000,'TM',?,?)`)
    .run(org, ADMIN.id).lastInsertRowid;
  const d = pr.registrarDedicacion({ operationId: op, positionId: pos,
    period: "2026-11", hours: 300, userId: ADMIN.id });
  assert.equal(d.ok, true);
  assert.match(d.aviso, /superan las 210 horas/);
});

// ─── LAS RUTAS ─────────────────────────────────────────────────────────────

test("la API devuelve las tarifas con su fuente", async () => {
  const r = await call("GET", "/payroll/rates?country=CO", { token: ADMIN.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const min = r.body.rates.find(x => x.code === "SALARIO_MINIMO");
  assert.equal(min.value, "1750905");
  assert.match(min.source, /Decreto/);
});

test("la API fija un salario y devuelve el costo del cargo", async () => {
  const pos = cargoNuevo("Cargo por API");
  const set = await call("POST", `/payroll/positions/${pos}/salary`,
    { token: ADMIN.token, body: { monthlyMinor: 300000000, currency: "COP",
                                  riskClass: "III",
    riskJustification: "Justificación de la prueba: la regla B1 la exige al asignar clase", validFrom: "2026-01-01" } });
  assert.equal(set.status, 200, JSON.stringify(set.body));

  const lista = await call("GET", "/payroll/positions?day=2026-12-08",
    { token: ADMIN.token });
  assert.equal(lista.status, 200);
  const fila = lista.body.positions.find(p => p.id === pos);
  assert.equal(fila.salary.monthly_minor, 300000000);
  assert.equal(fila.cost.ok, true);
  assert.ok(Number(fila.cost.total_minor) > 300000000,
    "el costo tiene que ser MAYOR que el salario: eso son los parafiscales");
});

test("un salario que no llega en unidades menores enteras se rechaza", async () => {
  // La misma convención que el resto del sistema. Mandar «3.000.000» como texto
  // pondría un segundo lector del mismo número, y dos lectores son dos
  // resultados el día que uno cambie. Es la lección de GOS-95.
  const pos = cargoNuevo("Cargo con texto");
  const r = await call("POST", `/payroll/positions/${pos}/salary`,
    { token: ADMIN.token, body: { monthlyMinor: "3.000.000", currency: "COP",
                                  validFrom: "2026-01-01" } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "SALARIO_INVALIDO");
});

test("una tarifa nueva sin fuente no entra", async () => {
  const r = await call("POST", "/payroll/rates", { token: ADMIN.token, body: {
    country_code: "CO", code: "INVENTADO", label: "Inventado",
    kind: "PORCENTAJE", value: "5", valid_from: "2027-01-01" } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.deepEqual(r.body.faltan, ["source"]);
  assert.match(r.body.detail, /verifique|verificar/i);
});

test("una tarifa nueva CIERRA la anterior y la vieja sigue respondiendo", async () => {
  // Es la prueba de que recalcular el pasado da el pasado. Se sube el salario
  // mínimo colombiano desde 2027 y diciembre de 2026 tiene que seguir diciendo
  // 1.750.905.
  const r = await call("POST", "/payroll/rates", { token: ADMIN.token, body: {
    country_code: "CO", code: "SALARIO_MINIMO", label: "Salario mínimo",
    kind: "VALOR", value: "1900000", currency: "COP", valid_from: "2027-01-01",
    paid_by: "NINGUNO", source: "Decreto hipotético de diciembre de 2026" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  assert.equal(pr.tarifas("CO", "2026-12-08").get("SALARIO_MINIMO").value, "1750905");
  assert.equal(pr.tarifas("CO", "2027-02-01").get("SALARIO_MINIMO").value, "1900000");
});

});

// ─── GOS-105 · LA CLASE DE ARL, MANUAL Y JUSTIFICADA · respuesta B1 ─────────
//
// > «Deseo que haya forma de poder asignarlo manual, de acuerdo a cada
// >  contrato, porque no deseo bloqueos. Solo deja que para cargos logísticos,
// >  operativos solo pueda seleccionar desde 4 en adelante. Para
// >  administrativos sin bloqueo, porque puede estar en oficina pero en zona
// >  portuaria eso cambia. Deja un desplegable y una casilla de observaciones
// >  obligatoria que diga agregar justificación del riesgo.»
//
// La respuesta CORRIGE mi planteamiento: yo pedía una clase por grupo de
// cargos, y él pide manual por contrato, con un piso donde el riesgo es seguro
// y sin techo en ninguna parte. El motivo que dio es el que no se me había
// ocurrido: un administrativo puede estar en zona portuaria.

describe("La clase de riesgo de ARL, manual y justificada", () => {

const orgCo = () => db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
let m = 0;
const cargoEn = (area, nombre) => db.prepare(
  `INSERT INTO positions (code, name, description, default_role, area)
   VALUES (?,?,?,'AGENTE',?)`).run(`PRU_ARL_${++m}`, nombre, nombre, area).lastInsertRowid;

test("asignar clase SIN justificación se rechaza, y dice para qué sirve", () => {
  const pos = cargoEn("FINANZAS", "Analista con clase sin justificar");
  const r = pr.fijarSalario({ organizationId: orgCo(), positionId: pos,
    monthlyMinor: 200000000, currency: "COP", riskClass: "V",
    validFrom: "2026-01-01" });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "JUSTIFICACION_DE_RIESGO_REQUERIDA");
  // El mensaje tiene que decir PARA QUÉ sirve la justificación, no solo que
  // falta: quien la escriba sabiendo que la ARL puede preguntar escribe otra
  // cosa que quien la llena para pasar el formulario.
  assert.match(r.detail, /ARL puede preguntar/);
});

test("un cargo SIN clase no necesita justificación", () => {
  // Obligatoria cuando se ASIGNA clase, no siempre: un cargo sin clase ya avisa
  // de que el costo sale incompleto, y pedirle además que justifique lo que no
  // asignó sería pedir que explique una ausencia.
  const pos = cargoEn("FINANZAS", "Analista sin clase");
  const r = pr.fijarSalario({ organizationId: orgCo(), positionId: pos,
    monthlyMinor: 200000000, currency: "COP", validFrom: "2026-01-01" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.avisos.some(a => /clase de riesgo/.test(a)));
});

test("un cargo de OPERACIONES no baja de clase IV", () => {
  // Es lo ÚNICO que el dueño pidió bloquear: «para cargos logísticos,
  // operativos solo pueda seleccionar desde 4 en adelante».
  const pos = cargoEn("OPERACIONES", "Coordinador de patio");
  const r = pr.fijarSalario({ organizationId: orgCo(), positionId: pos,
    monthlyMinor: 200000000, currency: "COP", riskClass: "I",
    riskJustification: "Está en oficina", validFrom: "2026-01-01" });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "CLASE_POR_DEBAJO_DEL_PISO_OPERATIVO");
  assert.equal(r.piso, "IV");
  // El mensaje dice por qué no es una decisión sino un error: la ARL lo cobra
  // el día del accidente.
  assert.match(r.detail, /día del accidente/);
});

test("y SÍ acepta IV o V, que es el rango que el dueño dejó", () => {
  for (const clase of ["IV", "V"]) {
    const pos = cargoEn("OPERACIONES", `Operativo clase ${clase}`);
    const r = pr.fijarSalario({ organizationId: orgCo(), positionId: pos,
      monthlyMinor: 200000000, currency: "COP", riskClass: clase,
      riskJustification: `Trabajo en muelle y bodega, clase ${clase} por contrato`,
      validFrom: "2026-01-01" });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
});

test("UN ADMINISTRATIVO SÍ PUEDE IR EN CLASE V, y es el punto de la respuesta", () => {
  // «Para administrativos sin bloqueo, porque puede estar en oficina pero en
  // zona portuaria eso cambia.»
  //
  // ES LA PRUEBA QUE MÁS IMPORTA DE ESTE BLOQUE. Una tabla de clases por área
  // —que es lo que yo había propuesto— habría metido a este auxiliar en clase I
  // y la ARL habría cobrado lo que corresponde el día del accidente, no antes.
  // El sistema no sabe que trabaja en el puerto; la persona que lo contrata sí.
  const pos = cargoEn("FINANZAS", "Auxiliar administrativo en puerto");
  const r = pr.fijarSalario({ organizationId: orgCo(), positionId: pos,
    monthlyMinor: 200000000, currency: "COP", riskClass: "V",
    riskJustification: "Trabaja en la oficina de la zona portuaria: entra a muelle " +
                       "a diario a verificar documentos de cargue",
    validFrom: "2026-01-01" });
  assert.equal(r.ok, true, JSON.stringify(r));

  const fila = db.prepare(`SELECT risk_class, risk_justification
    FROM pr_position_salaries WHERE position_id = ?`).get(pos);
  assert.equal(fila.risk_class, "V");
  // La justificación QUEDA GUARDADA, que es todo el punto: es lo que se le
  // responde a la ARL cuando pregunte por qué un administrativo está en V.
  assert.match(fila.risk_justification, /zona portuaria/);
});

test("la justificación en blanco no cuenta como justificación", () => {
  const pos = cargoEn("FINANZAS", "Analista con justificación vacía");
  const r = pr.fijarSalario({ organizationId: orgCo(), positionId: pos,
    monthlyMinor: 200000000, currency: "COP", riskClass: "III",
    riskJustification: "   ", validFrom: "2026-01-01" });
  assert.equal(r.error, "JUSTIFICACION_DE_RIESGO_REQUERIDA");
});

});
