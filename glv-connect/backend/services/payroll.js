"use strict";
// ─── GOS-102 · QUÉ CUESTA UN EMPLEADO · COLOMBIA, BRASIL Y EE. UU. ───────────
//
// > «Agregar salario a cada cargo y éste liquidar sobre esa base parafiscales y
// >  otros. Así podemos definir qué nos cuesta un empleado al mes, como los
// >  costos en la empresa y por operación.»                 (el dueño, hoy)
//
// ─── LO QUE ESTE MÓDULO NO HACE, DICHO PRIMERO ───────────────────────────────
//
// NO liquida una nómina. No calcula el pago de un trabajador concreto con sus
// horas extras, sus incapacidades, sus préstamos y su retención en la fuente.
// Eso es un programa de nómina y necesita datos que GOS no tiene: contratos,
// novedades, embargos, fechas de ingreso y retiro.
//
// Lo que hace es responder la pregunta que el dueño hizo: QUÉ CUESTA UN CARGO.
// Esa pregunta se contesta con el salario y las tarifas legales, y las dos
// cosas sí existen acá. Es la diferencia entre costear y pagar, y conviene que
// esté dicha: un número que se llame «nómina» y no sirva para pagar la nómina
// engaña a quien lo lea.
//
// ─── LA ARITMÉTICA ES ENTERA, Y ACÁ ESO NO ES UN DETALLE ────────────────────
//
// Todo pasa por `services/money.js` en unidades menores. Un 8,33 % en coma
// flotante sobre un salario, multiplicado por cuarenta empleados y doce meses,
// deriva lo suficiente para que el costo anual de la nómina no cuadre con la
// suma de los doce meses. Y el costo de personal entra en el margen de cada
// operación, que es lo que se le reporta al dueño.

const db = require("../db/database");
const M = require("./money");
const fecha = require("../utils/fechaLocal");
const { filtroDeUsuario, organizacionFundadora } = require("./tenantScope");

// Clases de riesgo de la ARL colombiana.
const CLASES_ARL = ["I", "II", "III", "IV", "V"];

// ─── GOS-105 · EL PISO DE RIESGO EN CARGOS OPERATIVOS · respuesta B1 ────────
//
// > «Solo deja que para cargos logísticos, operativos solo pueda seleccionar
// >  desde 4 en adelante. Para administrativos sin bloqueo, porque puede estar
// >  en oficina pero en zona portuaria eso cambia.»
//
// El piso aplica a las áreas donde el trabajo es operativo por definición. Un
// coordinador de patio no puede quedar en clase I ni por error de captura.
//
// NO HAY TECHO EN NINGUNA PARTE, y es deliberado: el dueño dio el motivo
// —«puede estar en oficina pero en zona portuaria eso cambia»—, así que un
// administrativo SÍ puede ir en clase V si así se pactó. Lo que se exige para
// eso es la justificación escrita, no un permiso.
//
// La lista de áreas operativas es ésta y no una deducción del nombre del cargo:
// deducirla de un texto es cómo un «Analista de Operaciones» queda con el piso
// de un estibador. Si el catálogo gana áreas, ésta se amplía a mano, y queda
// preguntado en docs/PREGUNTAS_ABIERTAS.md cuáles más cuentan.
const AREAS_OPERATIVAS = new Set(["OPERACIONES"]);
const PISO_ARL_OPERATIVO = "IV";
const ORDEN_ARL = { I: 1, II: 2, III: 3, IV: 4, V: 5 };
const REGIMENES_BR = ["SIMPLES_NACIONAL", "FUERA_DEL_SIMPLES"];

// ─── Las tarifas vigentes en un día ─────────────────────────────────────────
//
// «Vigente» es lo que arranca en o antes de ese día y no ha terminado. Se
// ordena por `valid_from` descendente y se toma la primera de cada código: si
// alguien sembró dos vigencias que se solapan, gana la más reciente, que es la
// lectura menos sorprendente.
//
// Se pregunta por DÍA y no por «hoy» a propósito. Recalcular marzo tiene que
// dar lo que se liquidó en marzo, y eso solo funciona si el día es un
// parámetro. Un `fecha.hoy()` metido acá adentro convertiría cada recálculo en
// un número nuevo.
function tarifas(countryCode, dia = null) {
  const d = String(dia || fecha.hoy()).slice(0, 10);
  const filas = db.prepare(`SELECT * FROM pr_legal_rates
    WHERE country_code = ?
      AND substr(valid_from, 1, 10) <= ?
      AND (valid_until IS NULL OR substr(valid_until, 1, 10) >= ?)
    ORDER BY valid_from DESC, id DESC`).all(String(countryCode).toUpperCase(), d, d);

  const porCodigo = new Map();
  for (const f of filas) if (!porCodigo.has(f.code)) porCodigo.set(f.code, f);
  return porCodigo;
}

const numeroDe = (fila) => (fila ? Number(fila.value) : null);

// ─── El salario vigente de un cargo ─────────────────────────────────────────
function salarioDeCargo({ organizationId, positionId, dia = null }) {
  const d = String(dia || fecha.hoy()).slice(0, 10);
  return db.prepare(`SELECT * FROM pr_position_salaries
    WHERE organization_id = ? AND position_id = ?
      AND substr(valid_from, 1, 10) <= ?
      AND (valid_until IS NULL OR substr(valid_until, 1, 10) >= ?)
    ORDER BY valid_from DESC, id DESC LIMIT 1`)
    .get(organizationId, positionId, d, d) ?? null;
}

function empresa(organizationId) {
  return db.prepare("SELECT * FROM organizations WHERE id = ?").get(organizationId) ?? null;
}

// ─── El costo mensual de un cargo ───────────────────────────────────────────
//
// Devuelve el desglose línea por línea y no solo el total. El total sin
// desglose no se puede discutir con un contador, y la primera cosa que hace
// cualquiera con una cifra de costo de personal es preguntar de dónde sale.
//
// `acumuladoAnualMinor` existe por Estados Unidos: la seguridad social tiene
// tope anual y el desempleo también, así que el costo de enero NO es el de
// noviembre. Quien pregunte por un mes concreto debe decir cuánto se le ha
// pagado antes en el año; si no lo dice, se asume cero —el mes más caro— y la
// respuesta lo advierte en vez de callarlo.
function costoMensualDeCargo({ organizationId, positionId, dia = null,
                               acumuladoAnualMinor = 0 } = {}) {
  const org = empresa(organizationId);
  if (!org) return { ok: false, error: "EMPRESA_NO_EXISTE" };

  const sal = salarioDeCargo({ organizationId, positionId, dia });
  if (!sal) {
    return { ok: false, error: "CARGO_SIN_SALARIO",
             detail: "Este cargo no tiene salario fijado en esta empresa para esa " +
                     "fecha. Sin salario no hay nada que liquidar: el costo de un " +
                     "cargo se calcula sobre su salario, no se estima." };
  }

  const pais = String(org.country || "").toUpperCase();
  const t = tarifas(pais, dia);
  if (!t.size) {
    return { ok: false, error: "PAIS_SIN_TARIFAS", country: pais,
             detail: `No hay tarifas legales cargadas para ${pais} en esa fecha. ` +
                     `Hoy el sistema trae Colombia, Brasil y Estados Unidos.` };
  }

  const moneda = sal.currency;
  const salario = M.fromMinor(sal.monthly_minor, moneda);
  const noSalarial = M.fromMinor(sal.nonsalary_minor || 0, moneda);

  const lineas = [];
  const avisos = [];
  const push = (code, label, valor, nota = null) => {
    if (valor === null) return;
    lineas.push({ code, label, amount_minor: M.toMinor(valor),
                  amount: M.toDecimal(valor), currency: moneda,
                  ...(nota ? { nota } : {}) });
  };

  // El salario es la primera línea del costo: sin él el resto no se entiende.
  push("SALARIO", "Salario base", salario);

  // ─── El auxilio de transporte colombiano ─────────────────────────────────
  //
  // Se paga hasta dos salarios mínimos y NO es base de seguridad social, pero
  // SÍ es base de cesantías, intereses y prima. Esa asimetría es la que más se
  // equivoca al calcular a mano, y es la razón de que las bases estén en la
  // tabla en vez de en el código.
  let auxilio = M.zero(moneda);
  if (pais === "CO") {
    const smmlv = numeroDe(t.get("SALARIO_MINIMO"));
    const tope = numeroDe(t.get("TOPE_AUXILIO_SMMLV"));
    const aux = t.get("AUXILIO_TRANSPORTE");
    if (aux && smmlv && tope) {
      const salarioDec = Number(M.toDecimal(salario));
      if (salarioDec <= smmlv * tope) {
        auxilio = M.fromDecimal(aux.value, moneda);
        push("AUXILIO_TRANSPORTE", aux.label, auxilio);
      } else {
        avisos.push(`No se incluye auxilio de transporte: el salario supera ` +
                    `${tope} salarios mínimos (${smmlv * tope}).`);
      }
    }
  }

  // Las dos bases que usan los porcentajes.
  const bases = {
    SALARIO: salario,
    SALARIO_MAS_AUXILIO: M.add(salario, auxilio),
  };

  // ─── Qué conceptos aplican, por país ─────────────────────────────────────
  //
  // La lista va POR PAÍS y explícita, no «todos los porcentajes de la tabla».
  // Barrer la tabla sumaría el aporte del trabajador al costo de la empresa, y
  // sumaría las cinco clases de ARL a la vez.
  let conceptos = [];
  if (pais === "CO") {
    const exonerada = Number(org.payroll_exonerated) === 1;
    const smmlv = numeroDe(t.get("SALARIO_MINIMO"));
    const topeExo = numeroDe(t.get("EXONERACION_SMMLV"));
    const salarioDec = Number(M.toDecimal(salario));
    // La exoneración del art. 114-1 solo vale por debajo de 10 SMMLV. Pasado
    // ese tope se pagan los tres conceptos aunque la sociedad sea declarante.
    const bajoElTope = smmlv && topeExo ? salarioDec < smmlv * topeExo : true;
    const exoneraEste = exonerada && bajoElTope;

    conceptos = ["PENSION_EMPLEADOR", "CAJA_COMPENSACION",
                 "CESANTIAS", "INTERESES_CESANTIAS", "PRIMA", "VACACIONES"];
    if (!exoneraEste) conceptos.push("SALUD_EMPLEADOR", "SENA", "ICBF");

    if (exoneraEste) {
      avisos.push("Se aplica la exoneración del artículo 114-1 del Estatuto " +
                  "Tributario: no se liquidan SENA, ICBF ni la salud del empleador. " +
                  "Son 13,5 puntos del salario. Si la empresa no es declarante de " +
                  "renta, quite la marca de exoneración y el costo sube.");
    } else if (exonerada && !bajoElTope) {
      avisos.push(`La empresa está marcada como exonerada, pero este salario supera ` +
                  `${topeExo} salarios mínimos, así que SÍ se liquidan SENA, ICBF y ` +
                  `salud del empleador.`);
    }

    // ARL por la clase del cargo. No se adivina.
    if (!sal.risk_class) {
      avisos.push("Este cargo no tiene clase de riesgo de ARL, así que el costo NO la " +
                  "incluye. Va de 0,522 % a 6,96 % del salario: en una operación " +
                  "portuaria es la diferencia entre clase I y clase V.");
    } else if (!CLASES_ARL.includes(String(sal.risk_class).toUpperCase())) {
      avisos.push(`La clase de riesgo "${sal.risk_class}" no es una de las cinco ` +
                  `(I a V), así que no se liquidó ARL.`);
    } else {
      conceptos.push(`ARL_CLASE_${String(sal.risk_class).toUpperCase()}`);
    }
  } else if (pais === "BR") {
    const regimen = org.payroll_tax_regime || "FUERA_DEL_SIMPLES";
    conceptos = ["FGTS", "DECIMO_TERCEIRO", "FERIAS", "TERCO_FERIAS"];
    if (regimen !== "SIMPLES_NACIONAL") {
      conceptos.push("INSS_PATRONAL", "RAT", "TERCEIROS");
      avisos.push("Se liquida fuera del Simples Nacional: INSS patronal, RAT y " +
                  "terceros se pagan aparte. Dentro del Simples van dentro del DAS y " +
                  "el costo baja mucho. El régimen de la empresa no estaba definido, " +
                  "así que se tomó el más caro para no esconder un costo.");
    } else {
      avisos.push("Se liquida dentro del Simples Nacional: INSS patronal, RAT y " +
                  "terceros van dentro del DAS y no se suman acá. El FGTS sí se paga.");
    }
    if (!REGIMENES_BR.includes(regimen)) {
      avisos.push(`El régimen "${regimen}" no es uno de los dos conocidos.`);
    }
  } else if (pais === "US") {
    conceptos = ["SS_EMPLEADOR", "MEDICARE_EMPLEADOR", "FUTA", "SUTA_FL"];
    if (!acumuladoAnualMinor) {
      avisos.push("El cálculo supone que al empleado no se le ha pagado nada antes " +
                  "este año, así que es el MES MÁS CARO: Social Security tiene tope " +
                  "anual y FUTA y el desempleo estatal solo aplican sobre los " +
                  "primeros dólares del año. Pasado el tope, el costo mensual baja.");
    }
  } else {
    return { ok: false, error: "PAIS_SIN_REGLAS", country: pais,
             detail: `No hay reglas de liquidación para ${pais}. Hoy el sistema cubre ` +
                     `Colombia (CO), Brasil (BR) y Estados Unidos (US).` };
  }

  // ─── La liquidación de cada concepto ─────────────────────────────────────
  for (const code of conceptos) {
    const r = t.get(code);
    if (!r) {
      avisos.push(`No hay tarifa vigente para ${code} en esa fecha: ese concepto no ` +
                  `se liquidó y el costo está INCOMPLETO.`);
      continue;
    }
    if (r.paid_by !== "EMPLEADOR") continue;

    const base = bases[r.basis] ?? salario;
    let gravable = base;

    // ─── EL TOPE ANUAL ────────────────────────────────────────────────────
    //
    // Es la parte de Estados Unidos que no tiene equivalente en los otros dos
    // países y la que un cálculo ingenuo se come. Si al empleado ya se le
    // pagaron 180.000 dólares y el tope de Social Security es 184.500, este
    // mes solo son gravables 4.500: cobrar el 6,2 % sobre el salario completo
    // inventa un costo que la empresa no va a pagar.
    if (r.annual_cap) {
      const tope = M.fromDecimal(r.annual_cap, moneda);
      const yaPagado = M.fromMinor(acumuladoAnualMinor || 0, moneda);
      const restante = M.sub(tope, yaPagado);
      if (M.compare(restante, M.zero(moneda)) <= 0) {
        lineas.push({ code, label: r.label, amount_minor: 0, amount: "0",
                      currency: moneda,
                      nota: `No se liquida: el tope anual de ${r.annual_cap} ya se ` +
                            `alcanzó con lo pagado en el año.` });
        continue;
      }
      if (M.compare(restante, base) < 0) gravable = restante;
    }

    const valor = M.percent(gravable, Number(r.value));
    push(code, r.label, valor,
         M.compare(gravable, base) !== 0
           ? `Base recortada por el tope anual: ${M.toDecimal(gravable)} de ` +
             `${M.toDecimal(base)}.`
           : null);
  }

  // Lo no salarial pactado entra al costo y no es base de nada.
  if (M.compare(noSalarial, M.zero(moneda)) > 0) {
    push("NO_SALARIAL", "Auxilios no salariales pactados", noSalarial,
         "No es base de seguridad social ni de prestaciones.");
  }

  const total = M.sum(lineas.map(l => M.fromMinor(l.amount_minor, moneda)), moneda);
  // El factor es la cifra que el dueño va a mirar primero: por cada peso de
  // salario, cuánto cuesta el empleado. Se calcula sobre el total y el salario,
  // los dos ya redondeados, para que cuadre con las líneas que se muestran.
  const salarioDec = Number(M.toDecimal(salario));
  const factor = salarioDec > 0
    ? Math.round((Number(M.toDecimal(total)) / salarioDec) * 10000) / 10000
    : null;

  return {
    ok: true,
    organization_id: organizationId, position_id: positionId,
    country: pais, currency: moneda, day: String(dia || fecha.hoy()).slice(0, 10),
    salary_minor: sal.monthly_minor,
    lines: lineas,
    total_minor: M.toMinor(total),
    total: M.toDecimal(total),
    // Lo que cuesta ADEMÁS del salario, que es la pregunta de «los parafiscales
    // y otros».
    overhead_minor: M.toMinor(M.sub(total, salario)),
    factor,
    avisos,
  };
}

// ─── El costo de la empresa al mes ──────────────────────────────────────────
//
// Suma el costo de cada cargo por la gente que de verdad lo ocupa. Y dice
// aparte las DOS cosas que faltan, en vez de dar un total que parezca completo:
//
//   · cargos con salario fijado y sin nadie —el costo de una vacante, que es
//     justo lo que sirve para decidir si se contrata—;
//   · personas cuyo cargo NO tiene salario fijado, que son el hueco del total.
//
// Un total de nómina que no diga cuánta gente quedó fuera es un total que
// alguien va a usar para presupuestar.
function costoDeLaEmpresa({ organizationId, dia = null } = {}) {
  const org = empresa(organizationId);
  if (!org) return { ok: false, error: "EMPRESA_NO_EXISTE" };

  const gente = db.prepare(`SELECT p.id AS position_id, p.code, p.name, p.area,
      COUNT(u.id) AS headcount
    FROM positions p
    LEFT JOIN users u ON u.position_id = p.id AND u.active = 1
                     AND u.organization_id = ?
    WHERE p.active = 1
    GROUP BY p.id ORDER BY p.area, p.name`).all(organizationId);

  const cargos = [];
  const sinSalario = [];
  const vacantes = [];
  let moneda = org.base_currency || "COP";
  let total = M.zero(moneda);

  for (const g of gente) {
    const r = costoMensualDeCargo({ organizationId, positionId: g.position_id, dia });
    if (!r.ok) {
      // Un cargo sin salario solo es un hueco si hay GENTE en él. Un cargo del
      // catálogo que nadie ocupa y nadie costeó no le falta a nadie.
      if (g.headcount > 0) {
        sinSalario.push({ position_id: g.position_id, code: g.code, name: g.name,
                          headcount: g.headcount, motivo: r.error });
      }
      continue;
    }
    moneda = r.currency;
    const porUno = M.fromMinor(r.total_minor, r.currency);
    const delCargo = M.mul(porUno, g.headcount);
    total = M.add(total, delCargo);

    const fila = { position_id: g.position_id, code: g.code, name: g.name, area: g.area,
                   headcount: g.headcount, currency: r.currency,
                   unit_minor: r.total_minor, unit_total: r.total,
                   total_minor: M.toMinor(delCargo), total: M.toDecimal(delCargo),
                   factor: r.factor, avisos: r.avisos };
    cargos.push(fila);
    if (g.headcount === 0) vacantes.push(fila);
  }

  // ─── LA GENTE QUE EL TOTAL NO PUEDE VER ─────────────────────────────────
  //
  // Medido al escribir esto: en el sistema NINGÚN usuario tiene `position_id`.
  // Seis de ocho tienen el cargo escrito como TEXTO en `users.position`, que es
  // un campo libre y no apunta al catálogo de cargos.
  //
  // Consecuencia: el total de la nómina sale CERO, como si no hubiera nadie. Y
  // un cero es la peor respuesta posible acá, porque no parece un error: parece
  // que la empresa no tiene costo de personal.
  //
  // No lo arreglo adivinando —emparejar «Jefe de Operación» con el cargo
  // JEFE_OPERACION_TIERRA por parecido de texto es como se asignan salarios a
  // la persona equivocada—. Lo que hago es CONTARLOS y decirlo en la misma
  // respuesta, que es lo que convierte un cero mudo en una tarea.
  const sinCargo = db.prepare(`SELECT COUNT(*) n FROM users
    WHERE active = 1 AND organization_id = ? AND position_id IS NULL`)
    .get(organizationId).n;

  const personasSinSalario = sinSalario.reduce((a, c) => a + c.headcount, 0);
  const avisos = [];
  if (sinCargo > 0) {
    avisos.push(`Hay ${sinCargo} persona(s) activa(s) SIN CARGO del catálogo ` +
                `asignado, así que no están en este total. El cargo de cada quien ` +
                `está escrito como texto libre y el costo se calcula sobre el ` +
                `catálogo: hasta que se les asigne el cargo, este total no es la ` +
                `nómina de la empresa.`);
  }
  if (personasSinSalario > 0) {
    avisos.push(`Hay ${sinSalario.length} cargo(s) OCUPADO(S) sin salario fijado, ` +
                `con ${personasSinSalario} persona(s): su costo NO está en este ` +
                `total. Fíjeles salario o el presupuesto va a quedar corto.`);
  }

  return {
    ok: true, organization_id: organizationId, currency: moneda,
    day: String(dia || fecha.hoy()).slice(0, 10),
    positions: cargos,
    total_minor: M.toMinor(total), total: M.toDecimal(total),
    headcount: cargos.reduce((a, c) => a + c.headcount, 0),
    // Lo que el total NO incluye, dicho en la misma respuesta.
    positions_without_salary: sinSalario,
    people_without_position: sinCargo,
    vacancies: vacantes.map(v => ({ position_id: v.position_id, code: v.code,
                                    name: v.name, unit_total: v.unit_total })),
    // `completo` es la palabra que la pantalla necesita para no mostrar el
    // total como si fuera la nómina: mientras sea false, es un piso y no un
    // total.
    completo: sinCargo === 0 && personasSinSalario === 0,
    avisos,
    aviso: avisos.length ? avisos.join(" ") : undefined,
  };
}

// ─── El costo de personal de una operación ──────────────────────────────────
//
// Sale de la dedicación REGISTRADA y de nada más. Lo explico porque la
// alternativa era tentadora: repartir el costo del mes entre las operaciones
// abiertas da un número para todas sin pedirle nada a nadie, y es un número
// inventado —el costo de la operación que necesitó tres días de un jefe de
// patio no se parece al de la que necesitó tres semanas—.
//
// Un costo inventado se mete en el margen, el margen se reporta, y nadie sabe
// que la cifra salió de una regla de reparto. Así que acá solo aparece lo que
// alguien registró, y la respuesta dice cuánto del costo del mes quedó SIN
// ASIGNAR, que es la pregunta honesta.
function costoDeOperacion({ operationId, period, userId = null } = {}) {
  if (!/^\d{4}-\d{2}$/.test(String(period || ""))) {
    return { ok: false, error: "PERIODO_INVALIDO",
             detail: "El periodo es el mes, en AAAA-MM." };
  }
  const f = filtroDeUsuario(userId, "o");
  const op = db.prepare(
    `SELECT o.id, o.organization_id, o.operation_code FROM operations_spine o
      WHERE o.id = ? AND ${f.sql}`).get(operationId, ...f.params);
  if (!op) return { ok: false, error: "OPERACION_NO_EXISTE" };

  // El día de referencia es el ÚLTIMO del mes del periodo: la tarifa y el
  // salario que valen para ese mes. Tomar `hoy()` haría que el costo de un mes
  // cerrado cambiara con cada consulta.
  const dia = `${period}-28`;

  // El filtro de empresa va EN ESTA consulta aunque la operación ya se leyó
  // acotada veinte líneas arriba. Lo pide la detectora de alcance y tiene
  // razón: un razonamiento que vive en otra consulta se rompe el día que
  // alguien mueva este bloque, y acá lo que se filtraría mal es el costo de
  // personal de otra empresa del grupo.
  const ded = db.prepare(`SELECT d.*, p.code AS position_code, p.name AS position_name
    FROM pr_operation_dedications d
    JOIN positions p ON p.id = d.position_id
    WHERE d.operation_id = ? AND d.period = ? AND d.organization_id = ?
    ORDER BY p.name`).all(op.id, period, op.organization_id);

  const org = empresa(op.organization_id);
  const t = tarifas(String(org?.country || "").toUpperCase(), dia);
  const horasMes = numeroDe(t.get("HORAS_MES"));

  let moneda = org?.base_currency || "COP";
  let total = moneda ? M.zero(moneda) : null;
  const lineas = [];
  const avisos = [];

  if (!horasMes) {
    avisos.push("No hay horas-mes cargadas para este país en esa fecha, así que la " +
                "dedicación no se puede convertir en fracción del mes.");
  }

  for (const d of ded) {
    const costo = costoMensualDeCargo({ organizationId: op.organization_id,
                                        positionId: d.position_id, dia });
    if (!costo.ok) {
      avisos.push(`${d.position_name}: ${costo.error}. Sus ${d.hours} horas no se ` +
                  `costearon.`);
      continue;
    }
    if (!horasMes) continue;
    moneda = costo.currency;
    const fraccion = Number(d.hours) / horasMes;
    const mensual = M.fromMinor(costo.total_minor, costo.currency);
    const parte = M.percent(mensual, fraccion * 100);
    total = M.add(total ?? M.zero(moneda), parte);
    lineas.push({ dedication_id: d.id, position_id: d.position_id,
                  position_code: d.position_code, position_name: d.position_name,
                  user_id: d.user_id, hours: d.hours,
                  share_pct: Math.round(fraccion * 10000) / 100,
                  monthly_minor: costo.total_minor,
                  amount_minor: M.toMinor(parte), amount: M.toDecimal(parte),
                  currency: costo.currency });
  }

  return {
    ok: true, operation_id: op.id, operation_code: op.operation_code, period,
    currency: moneda, hours_per_month: horasMes,
    lines: lineas,
    total_minor: total ? M.toMinor(total) : 0,
    total: total ? M.toDecimal(total) : "0",
    avisos,
    ...(ded.length === 0
      ? { aviso: "Nadie registró dedicación de personal a esta operación en ese mes, " +
                 "así que su costo de personal es CERO y eso casi seguro es falso. " +
                 "El sistema no reparte el costo por una regla: diría un número que " +
                 "nadie decidió." }
      : {}),
  };
}

// ─── Cuánto del costo del mes quedó sin asignar a ninguna operación ─────────
//
// Es la contraparte honesta de lo de arriba. Si la nómina del mes cuesta cien y
// las operaciones tienen asignado treinta, hay setenta que alguien tiene que
// explicar: o es personal de estructura —que no va a ninguna operación— o es
// dedicación que nadie registró.
function costoSinAsignar({ organizationId, period } = {}) {
  if (!/^\d{4}-\d{2}$/.test(String(period || ""))) {
    return { ok: false, error: "PERIODO_INVALIDO" };
  }
  const dia = `${period}-28`;
  const empresaTotal = costoDeLaEmpresa({ organizationId, dia });
  if (!empresaTotal.ok) return empresaTotal;

  const moneda = empresaTotal.currency;
  const ops = db.prepare(`SELECT DISTINCT operation_id FROM pr_operation_dedications
    WHERE organization_id = ? AND period = ?`).all(organizationId, period);

  let asignado = M.zero(moneda);
  for (const o of ops) {
    const r = costoDeOperacion({ operationId: o.operation_id, period });
    if (r.ok) asignado = M.add(asignado, M.fromMinor(r.total_minor, moneda));
  }

  const total = M.fromMinor(empresaTotal.total_minor, moneda);
  const sin = M.sub(total, asignado);

  // GOS-366 · SE ASIGNÓ MÁS DE LO QUE CUESTA LA NÓMINA.
  //
  // Medido: con un cargo dedicado 200 horas a cada una de tres operaciones en un
  // mes de 210, lo asignado da 9.514.643 sobre una nómina de 3.330.125 y «sin
  // asignar» sale en −6.184.518, SIN UN SOLO AVISO. El informe le decía al dueño
  // que «−6.184.518 no está asignado», que no significa nada.
  //
  // Y es peor que un número sin sentido: ESCONDE el problema. Lo que de verdad
  // pasa es que hay casi el triple de dedicación de la que existe, y un negativo
  // no dice eso: dice que alguien tiene que interpretar un signo.
  //
  // NO SE RECORTA A CERO. Recortar haría desaparecer la señal: el informe diría
  // «0 sin asignar», que se lee como «todo está asignado, perfecto», y la
  // sobre-asignación quedaría invisible justo en la pantalla que existe para
  // verla. El número se deja como está y se EXPLICA.
  //
  // El registro de cada dedicación ya avisa al pasarse del mes (GOS-365). Esto es
  // la otra mitad: el aviso de allá lo ve quien registra UNA operación; éste lo
  // ve quien mira el total de la empresa, que es quien puede notar que la suma
  // no cierra.
  const sobreAsignado = M.compare(asignado, total) > 0;

  return {
    ok: true, organization_id: organizationId, period, currency: moneda,
    total_minor: empresaTotal.total_minor,
    assigned_minor: M.toMinor(asignado), assigned: M.toDecimal(asignado),
    unassigned_minor: M.toMinor(sin), unassigned: M.toDecimal(sin),
    operations: ops.length,
    over_assigned: sobreAsignado,
    detail: sobreAsignado
      ? `SOBRE-ASIGNADO: en ${period} se repartieron ${M.toDecimal(asignado)} ` +
        `${moneda} entre ${ops.length} operación(es), pero el costo de personal ` +
        `de la empresa es ${empresaTotal.total}. Eso significa que algún cargo ` +
        `tiene más horas dedicadas que las que tiene el mes, así que su costo se ` +
        `está contando varias veces. El «sin asignar» sale en negativo por eso: ` +
        `no es personal de estructura, es una dedicación de más. Revise las ` +
        `horas del período antes de usar estas cifras.`
      : `De ${empresaTotal.total} ${moneda} de costo de personal en ${period}, ` +
        `${M.toDecimal(asignado)} está asignado a ${ops.length} operación(es) y ` +
        `${M.toDecimal(sin)} no. Lo no asignado es personal de estructura o ` +
        `dedicación que nadie registró, y el sistema no adivina cuál de las dos.`,
  };
}

// ─── Fijar el salario de un cargo ───────────────────────────────────────────
function fijarSalario({ organizationId, positionId, monthlyMinor, currency,
                        riskClass = null, riskJustification = null,
                        nonsalaryMinor = 0, validFrom = null,
                        notes = null, userId = null } = {}) {
  const org = empresa(organizationId);
  if (!org) return { ok: false, error: "EMPRESA_NO_EXISTE" };
  const pos = db.prepare("SELECT id, code FROM positions WHERE id = ?").get(positionId);
  if (!pos) return { ok: false, error: "CARGO_NO_EXISTE" };

  if (!Number.isSafeInteger(Number(monthlyMinor)) || Number(monthlyMinor) <= 0) {
    return { ok: false, error: "SALARIO_INVALIDO",
             detail: "El salario mensual llega en unidades menores enteras y tiene " +
                     "que ser mayor que cero, como el resto de los importes del " +
                     "sistema. Quien captura hace la conversión: un lector más del " +
                     "mismo texto es un resultado más." };
  }
  let moneda;
  try { moneda = M.currencyInfo(currency || org.base_currency).code; }
  catch { return { ok: false, error: "MONEDA_DESCONOCIDA", currency }; }

  if (riskClass && !CLASES_ARL.includes(String(riskClass).toUpperCase())) {
    return { ok: false, error: "CLASE_DE_RIESGO_INVALIDA", validas: CLASES_ARL };
  }

  // ─── GOS-105 · La justificación del riesgo, y el piso operativo ──────────
  //
  // > «Deja un desplegable y una casilla de observaciones obligatoria que diga
  // >  agregar justificación del riesgo, eso nos daría el por qué se le asignó
  // >  ese riesgo.»
  //
  // Obligatoria CUANDO SE ASIGNA CLASE, no siempre: un cargo sin clase ya
  // avisa de que el costo sale incompleto, y exigirle además una justificación
  // de lo que no asignó sería pedir que explique una ausencia.
  const claseNorm = riskClass ? String(riskClass).toUpperCase() : null;
  if (claseNorm && !String(riskJustification || "").trim()) {
    return { ok: false, error: "JUSTIFICACION_DE_RIESGO_REQUERIDA",
             detail: `Escriba por qué este cargo queda en clase ${claseNorm}. La ARL ` +
                     `puede preguntar por qué un cargo administrativo está en clase V, ` +
                     `y la respuesta tiene que quedar escrita el día que se asigna, no ` +
                     `reconstruida después. Sin justificación, «manual» se vuelve ` +
                     `«a dedo».` };
  }

  // El piso en las áreas operativas. Es lo ÚNICO que el dueño pidió bloquear.
  if (claseNorm) {
    const area = db.prepare("SELECT area FROM positions WHERE id = ?").get(positionId)?.area;
    if (AREAS_OPERATIVAS.has(String(area || "").toUpperCase())
        && ORDEN_ARL[claseNorm] < ORDEN_ARL[PISO_ARL_OPERATIVO]) {
      return { ok: false, error: "CLASE_POR_DEBAJO_DEL_PISO_OPERATIVO",
               area, clase: claseNorm, piso: PISO_ARL_OPERATIVO,
               detail: `Un cargo del área ${area} no puede quedar en clase ` +
                       `${claseNorm}: desde clase ${PISO_ARL_OPERATIVO} en adelante. ` +
                       `El trabajo operativo tiene riesgo por definición, y una clase ` +
                       `baja acá no es una decisión: es un error de captura que la ARL ` +
                       `cobra el día del accidente.` };
    }
  }

  const desde = String(validFrom || fecha.hoy()).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde)) {
    return { ok: false, error: "FECHA_INVALIDA",
             detail: `La vigencia debe ser AAAA-MM-DD, llegó "${validFrom}".` };
  }

  // ─── EL AVISO DEL SALARIO MÍNIMO ────────────────────────────────────────
  //
  // AVISA Y NO BLOQUEA, y conviene decir por qué: un salario por debajo del
  // mínimo legal es ilegal en los tres países, así que la tentación es
  // rechazarlo. Pero el mínimo del sistema puede estar desactualizado —es un
  // dato que se carga a mano— y bloquear con una tarifa vieja impediría
  // registrar un salario que es perfectamente legal. Con un aviso, el error
  // que avisa es el del DATO y no el de la persona.
  const avisos = [];
  const t = tarifas(String(org.country || "").toUpperCase(), desde);
  const min = t.get("SALARIO_MINIMO");
  if (min && min.currency === moneda) {
    const minimo = M.fromDecimal(min.value, moneda);
    if (M.compare(M.fromMinor(Number(monthlyMinor), moneda), minimo) < 0) {
      avisos.push(`El salario queda POR DEBAJO del mínimo legal cargado ` +
                  `(${min.value} ${moneda}, ${min.source}). Si el mínimo del sistema ` +
                  `está desactualizado, corríjalo en las tarifas; si no, el salario ` +
                  `no es legal.`);
    }
  }
  if (String(org.country || "").toUpperCase() === "CO" && !riskClass) {
    avisos.push("Sin clase de riesgo de ARL el costo de este cargo va a salir " +
                "INCOMPLETO: la ARL va de 0,522 % a 6,96 % del salario.");
  }

  // GOS-364 · UNA VIGENCIA HACIA ATRÁS CAMBIA LO QUE YA COSTÓ, Y SE DICE.
  //
  // Medido: con un salario vigente desde enero, fijar otro desde FEBRERO se
  // aceptaba sin un solo aviso, y el costo de marzo pasaba de 3.330.125 a
  // 7.592.600 —más del doble— para un mes que ya pasó.
  //
  // AVISA Y NO BLOQUEA, con el mismo criterio que el aviso del salario mínimo
  // veinte líneas más arriba: un aumento retroactivo es legítimo y frecuente —se
  // acuerda en marzo y se aplica desde enero—, así que bloquearlo impediría
  // registrar algo correcto. Lo que no puede es pasar en silencio: quien lo haga
  // tiene que enterarse de CUÁNTOS meses de costo ya calculado acaba de cambiar,
  // porque esas cifras pueden estar en un informe que ya se entregó.
  //
  // El día se compara con `fecha.hoy()` —el día de la OPERACIÓN— y no con el
  // reloj del servidor en UTC: en Bogotá son cinco horas menos, y en UTC el
  // primero del mes empieza cinco horas antes de que empiece en la oficina.
  if (desde < fecha.hoy()) {
    const d1 = new Date(Date.parse(`${desde}T12:00:00Z`));
    const d2 = new Date(Date.parse(`${fecha.hoy()}T12:00:00Z`));
    const meses = Math.max(1,
      (d2.getUTCFullYear() - d1.getUTCFullYear()) * 12
      + (d2.getUTCMonth() - d1.getUTCMonth()));
    avisos.push(
      `La vigencia empieza el ${desde}, que ya pasó: esto CAMBIA el costo de ` +
      `${meses} mes(es) ya calculado(s). Si alguna de esas cifras se entregó en ` +
      `un informe, el informe deja de coincidir con el sistema.`);
  }

  // La vigencia anterior se CIERRA en lugar de sobreescribirse. Es lo que
  // permite recalcular diciembre después del aumento de enero.
  const previa = salarioDeCargo({ organizationId, positionId, dia: desde });

  // GOS-364 · YA HAY UN SALARIO CON ESA MISMA FECHA DE VIGENCIA.
  //
  // Lo encontré sondeando si se puede cambiar retroactivamente lo que costó un
  // mes cerrado. La respuesta tranquilizadora es que NO: una restricción UNIQUE
  // sobre (empresa, cargo, valid_from) lo impide, y la transacción deshace el
  // cierre de la vigencia anterior cuando el INSERT falla, así que la historia
  // no queda corrupta. Eso ya estaba bien.
  //
  // Lo que estaba mal es CÓMO se entera quien lo intenta: la restricción salía
  // como SqliteError sin atrapar, así que la ruta responde 500 «Error interno» y
  // la persona no tiene idea de qué corregir. Un 500 por un dato repetido es un
  // defecto, no una validación: el sistema SÍ sabía lo que pasaba y no lo dijo.
  //
  // Se comprueba ANTES de la transacción y con su propio motivo, nombrando las
  // dos salidas reales: otra fecha, o cerrar la vigencia que ya existe.
  const mismaFecha = db.prepare(
    `SELECT monthly_minor, currency FROM pr_position_salaries
      WHERE organization_id = ? AND position_id = ? AND valid_from = ?`)
    .get(organizationId, positionId, desde);
  if (mismaFecha) {
    return { ok: false, error: "VIGENCIA_DUPLICADA",
      detail: `Ya hay un salario para este cargo con vigencia desde ${desde}. ` +
        `Dos salarios con la misma fecha de inicio harían que el costo de un mes ` +
        `dependiera de cuál se lea primero. Use otra fecha de inicio, o corrija ` +
        `el salario que ya existe desde ese día.`,
      valid_from: desde };
  }
  db.transaction(() => {
    if (previa && !previa.valid_until) {
      const diaAntes = new Date(Date.parse(`${desde}T12:00:00Z`) - 86400000)
        .toISOString().slice(0, 10);
      // El `organization_id` va en el UPDATE aunque el id venga de una consulta
      // ya acotada: cerrar la vigencia del salario de un cargo es tocar la
      // nómina de una empresa, y la detectora exige la comprobación JUNTO a la
      // consulta y no cien líneas arriba. La exigencia es correcta y esto es la
      // segunda vez hoy que me la hace cumplir.
      db.prepare(`UPDATE pr_position_salaries SET valid_until = ?
        WHERE id = ? AND organization_id = ?`)
        .run(diaAntes, previa.id, organizationId);
    }
    db.prepare(`INSERT INTO pr_position_salaries
      (organization_id, position_id, monthly_minor, currency, risk_class,
       risk_justification, nonsalary_minor, valid_from, notes, set_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(organizationId, positionId,
      Number(monthlyMinor), moneda, claseNorm,
      claseNorm ? String(riskJustification).trim() : null,
      Number(nonsalaryMinor) || 0, desde, notes ?? null, userId ?? null);
  })();

  return { ok: true, organization_id: organizationId, position_id: positionId,
           currency: moneda, valid_from: desde,
           cerro_vigencia_anterior: previa ? previa.id : null,
           ...(avisos.length ? { avisos, aviso: avisos.join(" ") } : {}) };
}

// ─── Registrar dedicación a una operación ───────────────────────────────────
function registrarDedicacion({ operationId, positionId, period, hours, userId = null,
                               forUserId = null, notes = null } = {}) {
  if (!/^\d{4}-\d{2}$/.test(String(period || ""))) {
    return { ok: false, error: "PERIODO_INVALIDO",
             detail: "El periodo es el mes, en AAAA-MM." };
  }
  const h = Number(hours);
  if (!Number.isFinite(h) || h <= 0) {
    return { ok: false, error: "HORAS_INVALIDAS",
             detail: "Las horas dedicadas tienen que ser un número mayor que cero." };
  }
  const f = filtroDeUsuario(userId, "o");
  const op = db.prepare(
    `SELECT o.id, o.organization_id FROM operations_spine o WHERE o.id = ? AND ${f.sql}`)
    .get(operationId, ...f.params);
  if (!op) return { ok: false, error: "OPERACION_NO_EXISTE" };
  if (!db.prepare("SELECT id FROM positions WHERE id = ?").get(positionId)) {
    return { ok: false, error: "CARGO_NO_EXISTE" };
  }

  // Más horas en un mes que las que tiene un mes es un dedo, y se avisa en vez
  // de bloquear: existen los meses con horas extras, y el tope de horas-mes es
  // una convención del sistema, no un hecho.
  // El país se guarda en una variable porque el aviso de abajo lo nombra: mi
  // primera versión escribió `org?.country` de memoria y `org` no existe en esta
  // función. Lo atrapó la sonda al EJECUTAR, no al cargar el módulo —cargar no
  // prueba nada de lo que vive dentro de una función—.
  const paisDeLaOperacion =
    String(empresa(op.organization_id)?.country || "").toUpperCase();
  const t = tarifas(paisDeLaOperacion, `${period}-28`);
  const horasMes = numeroDe(t.get("HORAS_MES"));
  // GOS-365 · DOS HUECOS EN ESTE MISMO AVISO, los dos silenciosos.
  //
  // 1 · CUANDO FALTAN LAS HORAS-MES, NO AVISABA NADA. La condición era
  //     `horasMes && h > horasMes`, así que con el dato ausente la comprobación
  //     simplemente no ocurría y nadie se enteraba de que no había ocurrido.
  //     Medido, y no es hipotético: `HORAS_MES` de COLOMBIA solo está cargada
  //     desde el 2026-07-15 —el escalón de la reforma laboral—, mientras Brasil
  //     y Estados Unidos la tienen desde enero. O sea que para todo el primer
  //     semestre colombiano este aviso estaba muerto.
  //
  //     `costoDeOperacion` ya resuelve esto bien treinta líneas más arriba: dice
  //     «no hay horas-mes cargadas para este país en esa fecha». La misma
  //     pregunta estaba contestada con honestidad en una función y en silencio
  //     en la otra.
  //
  // 2 · COMPARABA UN REGISTRO, NO LA SUMA. El tope se medía contra ESTA
  //     dedicación, no contra lo que el cargo ya lleva en el mes. Medido: 200
  //     horas en una operación y 200 en otra del mismo mes se aceptaban sin un
  //     aviso, con 400 horas en un mes de 210. La persona cuesta casi el doble
  //     de lo que cuesta, repartido entre operaciones, y cada operación por
  //     separado parece razonable.
  //
  // AVISA Y NO BLOQUEA, con el criterio del resto del archivo: existen los meses
  // con horas extras y existe el trabajo repartido entre varias operaciones, así
  // que bloquear impediría registrar algo correcto. Lo que no puede es callarse.
  const yaEnElMes = db.prepare(
    `SELECT COALESCE(SUM(hours), 0) AS s FROM pr_operation_dedications
      WHERE position_id = ? AND period = ? AND organization_id = ?
        AND NOT (operation_id = ? AND user_id IS ?)`)
    // `forUserId` y NO `userId`: la clave de conflicto es
    // (operation_id, position_id, user_id, period), y `user_id` sale de
    // `forUserId` —la persona dedicada—, mientras `userId` es quien REGISTRA.
    // Mi primera versión excluyó por el campo equivocado y la suma contaba dos
    // veces la fila que esta misma llamada reemplaza: corregir 200 por 100
    // avisaba de 300. Lo atrapó la prueba de corrección, que existe para eso.
    .get(positionId, period, op.organization_id, op.id, forUserId ?? null).s;
  const totalDelMes = Number(yaEnElMes) + h;

  let aviso;
  if (!horasMes) {
    aviso = `No hay horas-mes cargadas para ${paisDeLaOperacion || "este país"} ` +
      `en ${period}, así que NO se pudo comprobar si estas horas caben en el mes. ` +
      `El dato se carga en las tarifas legales.`;
  } else if (totalDelMes > horasMes) {
    aviso = yaEnElMes > 0
      ? `Con estas ${h} horas, el cargo acumula ${totalDelMes} horas en ${period} ` +
        `entre todas sus operaciones, y el mes tiene ${horasMes}. Su costo va a ` +
        `repartirse por más del 100 %: revise si son horas extras o si alguna ` +
        `dedicación está de más.`
      : `${h} horas superan las ${horasMes} horas que el sistema cuenta en un mes: la ` +
        `dedicación va a dar más del 100 % del costo del cargo. Revise si son horas ` +
        `extras o un dedo.`;
  }

  db.prepare(`INSERT INTO pr_operation_dedications
    (organization_id, operation_id, position_id, user_id, period, hours, notes,
     registered_by)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(operation_id, position_id, user_id, period) DO UPDATE SET
      hours = excluded.hours, notes = excluded.notes,
      registered_by = excluded.registered_by`)
    .run(op.organization_id, op.id, positionId, forUserId ?? null, period,
         String(h), notes ?? null, userId ?? null);

  return { ok: true, operation_id: op.id, period, hours: String(h),
           ...(aviso ? { aviso } : {}) };
}

module.exports = {
  CLASES_ARL, REGIMENES_BR, AREAS_OPERATIVAS, PISO_ARL_OPERATIVO,
  tarifas, salarioDeCargo, fijarSalario,
  costoMensualDeCargo, costoDeLaEmpresa,
  registrarDedicacion, costoDeOperacion, costoSinAsignar,
};
