"use strict";
// ─── GOS-102 · NÓMINA Y COSTO DE UN EMPLEADO · COLOMBIA, BRASIL Y EE. UU. ────
//
// > «Construye módulo de nómina con normas vigentes colombianas y el lado
// >  Brasil y de Estados Unidos. Utiliza valores vigentes en cada zona para el
// >  salario base, desde ahí permite fijar valores, agregar salario a cada
// >  cargo y éste liquidar sobre esa base parafiscales y otros. Así podemos
// >  definir qué nos cuesta un empleado al mes, como los costos en la empresa y
// >  por operación.»                                        (el dueño, hoy)
//
// ─── LA DECISIÓN DE FONDO: LAS TARIFAS SON DATOS, NO CONSTANTES ─────────────
//
// Un salario mínimo, un porcentaje de parafiscales o un tope de la seguridad
// social cambian TODOS LOS AÑOS, y no cambian a la vez en los tres países.
// Escribirlos como constantes en el código tiene dos consecuencias y las dos
// son caras:
//
//   · en enero hay que desplegar código para liquidar la nómina de enero, y
//     mientras no se despliegue el sistema liquida con el valor del año
//     pasado sin decir nada;
//   · y lo PEOR: una nómina liquidada en marzo con la tarifa de marzo tiene
//     que seguir diciendo lo mismo dentro de tres años, cuando la tarifa ya
//     cambió dos veces. Con constantes, recalcular un mes viejo da otro
//     número, y entonces la nómina de marzo no se puede defender ante nadie.
//
// Por eso cada tarifa es UNA FILA con su vigencia —valid_from, valid_until— y
// con SU FUENTE escrita: el decreto, la ley o la publicación oficial de donde
// salió. Liquidar es preguntar «¿qué tarifa estaba vigente ese día?», no leer
// una constante.
//
// ─── Y POR QUÉ LA FUENTE ES OBLIGATORIA ─────────────────────────────────────
//
// Un porcentaje sin fuente es un número que nadie puede verificar y que nadie
// se atreve a cambiar. Con la fuente, quien revise en 2027 sabe si el 8,5 % de
// salud sigue siendo el 8,5 % o si alguien lo tecleó mal.
//
// Los valores sembrados acá los busqué hoy (2026-12-08) y cada uno lleva su
// norma. NO son una verdad eterna: son el mejor dato que encontré, con la
// fecha en que lo encontré, y la pantalla deja corregirlos sin tocar código.
// Donde las fuentes se contradicen, lo digo en las notas de la fila en vez de
// elegir en silencio.

module.exports = function payrollSchema(db, safeAlter) {
  db.exec(`
    -- ─── Las tarifas legales de cada país, con vigencia y fuente ───────────
    --
    -- Una fila por concepto y por periodo de vigencia. Nunca se EDITA una fila
    -- vigente para cambiar un valor: se le pone fin a la vigencia y se crea la
    -- siguiente. Es lo que permite recalcular diciembre del año pasado y
    -- obtener lo mismo que se liquidó entonces.
    CREATE TABLE IF NOT EXISTS pr_legal_rates (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      country_code  TEXT    NOT NULL,
      code          TEXT    NOT NULL,
      label         TEXT    NOT NULL,
      -- PORCENTAJE: se aplica sobre una base. VALOR: una cifra en la moneda
      -- del país. NUMERO: un multiplicador o un umbral en salarios mínimos.
      kind          TEXT    NOT NULL CHECK (kind IN ('PORCENTAJE','VALOR','NUMERO')),
      -- Texto decimal exacto, no REAL. Un 8.5 guardado como flotante y
      -- multiplicado por treinta nóminas deriva, y acá lo que deriva es plata.
      value         TEXT    NOT NULL,
      currency      TEXT,
      -- Sobre qué se aplica un PORCENTAJE. Importa de verdad: en Colombia el
      -- auxilio de transporte NO es base de salud ni de pensión, y SÍ es base
      -- de cesantías y prima. Confundirlo cambia el costo real.
      basis         TEXT,
      -- Quién lo paga. El costo de la empresa es la suma de lo que paga la
      -- empresa, y mezclar el aporte del trabajador lo infla.
      paid_by       TEXT    NOT NULL DEFAULT 'EMPLEADOR'
                    CHECK (paid_by IN ('EMPLEADOR','TRABAJADOR','NINGUNO')),
      -- Tope anual de la base, donde existe: la seguridad social de EE. UU. se
      -- deja de pagar pasado el tope, así que el costo mensual NO es constante
      -- a lo largo del año.
      annual_cap    TEXT,
      valid_from    TEXT    NOT NULL,
      valid_until   TEXT,
      source        TEXT    NOT NULL,
      source_url    TEXT,
      notes         TEXT,
      seeded        INTEGER NOT NULL DEFAULT 0,
      set_by        INTEGER REFERENCES users(id),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(country_code, code, valid_from)
    );

    CREATE INDEX IF NOT EXISTS idx_prlr_vigencia
      ON pr_legal_rates(country_code, code, valid_from);

    -- ─── El salario de cada CARGO, que es lo que el dueño pidió ────────────
    --
    -- «Agregar salario a cada cargo y éste liquidar sobre esa base.» El salario
    -- vive en el CARGO y no en la persona, y eso tiene una consecuencia buena:
    -- se puede costear un cargo VACANTE —qué nos costaría contratar un jefe de
    -- patio— sin que exista nadie en él.
    --
    -- Va por EMPRESA además de por cargo: el mismo cargo en Colombia, Miami y
    -- Brasil no cuesta lo mismo ni se paga en la misma moneda.
    --
    -- Y lleva vigencia por lo mismo que las tarifas: el aumento de enero no
    -- puede reescribir lo que costó diciembre.
    CREATE TABLE IF NOT EXISTS pr_position_salaries (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      position_id     INTEGER NOT NULL REFERENCES positions(id),
      -- Unidades menores ENTERAS, como todo el dinero de este sistema.
      monthly_minor   INTEGER NOT NULL,
      currency        TEXT    NOT NULL,
      -- ─── GOS-105 · La clase de riesgo de la ARL · respuesta B1 ──────────
      --
      -- > «Deseo que haya forma de poder asignarlo manual, de acuerdo a cada
      -- >  contrato, porque no deseo bloqueos. Solo deja que para cargos
      -- >  logísticos, operativos solo pueda seleccionar desde 4 en adelante.
      -- >  Para administrativos sin bloqueo, porque puede estar en oficina pero
      -- >  en zona portuaria eso cambia. Deja un desplegable y una casilla de
      -- >  observaciones obligatoria que diga agregar justificación del riesgo,
      -- >  eso nos daría el por qué se le asignó ese riesgo.»
      --
      -- La respuesta corrige mi planteamiento. Yo pedía una clase por grupo de
      -- cargos, y el dueño pide lo contrario: manual y por contrato, con un
      -- piso donde el riesgo es seguro y sin techo en ninguna parte.
      --
      -- El motivo que da es el que no se me habia ocurrido: un administrativo
      -- PUEDE ESTAR EN ZONA PORTUARIA, y entonces su riesgo no es el de una
      -- oficina. Una tabla de clases por area habria metido a ese auxiliar en
      -- clase I y la ARL habria cobrado lo que corresponde al dia del
      -- accidente, no antes.
      risk_class      TEXT,
      -- La justificacion, OBLIGATORIA al asignar la clase.
      --
      -- Es lo que vuelve esto auditable: la ARL puede preguntar por que un
      -- auxiliar administrativo esta en clase V, y la respuesta queda escrita
      -- EL DIA QUE SE ASIGNO y no reconstruida despues. Sin ella, «manual» se
      -- vuelve «a dedo».
      risk_justification TEXT,
      -- Lo que el dueño llamó «otros»: auxilios no salariales pactados, que
      -- entran en el costo de la empresa y NO son base de seguridad social.
      nonsalary_minor INTEGER NOT NULL DEFAULT 0,
      valid_from      TEXT    NOT NULL,
      valid_until     TEXT,
      notes           TEXT,
      set_by          INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(organization_id, position_id, valid_from)
    );

    CREATE INDEX IF NOT EXISTS idx_prps_cargo
      ON pr_position_salaries(organization_id, position_id, valid_from);

    -- ─── «Y por operación» ────────────────────────────────────────────────
    --
    -- Es la parte de la petición que NO se puede deducir de ningún dato que el
    -- sistema tenga hoy. Para repartir el costo de un empleado entre
    -- operaciones hace falta saber cuánto de su mes dedicó a cada una, y eso
    -- NADIE lo está registrando.
    --
    -- Hay dos caminos y elegí el que no inventa:
    --
    --   1. REPARTIR POR UNA REGLA —a partes iguales entre las operaciones
    --      abiertas, o por toneladas, o por valor facturado—. Da un número
    --      para todas las operaciones sin pedirle nada a nadie, y es un número
    --      INVENTADO: el costo de personal de una operación que necesitó tres
    --      días de un jefe de patio no se parece al de la que necesitó tres
    --      semanas.
    --   2. REGISTRAR LA DEDICACIÓN. Alguien dice cuántas horas —o qué
    --      porcentaje del mes— dedicó cada cargo a cada operación, y el costo
    --      sale de ahí.
    --
    -- Va el 2. Un costo por operación inventado es peor que no tenerlo: se
    -- mete en el margen, el margen se reporta, y nadie sabe que la cifra salió
    -- de una regla de reparto. Lo que el sistema puede hacer, y hace, es decir
    -- CUÁNTO DEL COSTO quedó sin asignar, que es la pregunta honesta.
    CREATE TABLE IF NOT EXISTS pr_operation_dedications (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      operation_id    INTEGER NOT NULL REFERENCES operations_spine(id),
      position_id     INTEGER NOT NULL REFERENCES positions(id),
      user_id         INTEGER REFERENCES users(id),
      period          TEXT    NOT NULL,
      -- La dedicación se registra en HORAS y el porcentaje se deriva, no al
      -- revés: quien la registra sabe cuántas horas trabajó en la operación, no
      -- qué fracción de un mes son. Pedirle el porcentaje lo obliga a hacer una
      -- división que el sistema puede hacer sola, y una división a mano es un
      -- dedo esperando.
      hours           TEXT    NOT NULL,
      notes           TEXT,
      registered_by   INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(operation_id, position_id, user_id, period)
    );

    CREATE INDEX IF NOT EXISTS idx_prod_operacion
      ON pr_operation_dedications(operation_id, period);
    CREATE INDEX IF NOT EXISTS idx_prod_periodo
      ON pr_operation_dedications(organization_id, period);
  `);

  // ─── Ajustes de nómina por empresa ────────────────────────────────────────
  //
  // Hay dos cosas que cambian el costo de forma brutal y que NO son tarifas
  // legales: son condiciones de la empresa. Van en la organización porque es
  // de la empresa de quien se predican, y van con su valor por omisión
  // DOCUMENTADO en lugar de asumido en el código.
  //
  // 1 · COLOMBIA · La exoneración del artículo 114-1 del Estatuto Tributario.
  //     Una sociedad declarante de renta NO paga SENA (2 %), ICBF (3 %) ni la
  //     salud del empleador (8,5 %) por los trabajadores que ganan menos de 10
  //     salarios mínimos. Son TRECE Y MEDIO PUNTOS del salario: aplicarla o no
  //     cambia el costo de un empleado en más del 10 %.
  //
  //     QUEDA EN 0, Y ESO CORRIGE EL VALOR QUE YO HABÍA PUESTO.
  //
  //     Lo dejé en 1 razonando que las tres son sociedades declarantes de
  //     renta. El dueño, preguntado, contestó: «No, actualmente no.» Así que
  //     se pagan SENA, ICBF y la salud del empleador, y el costo de cada
  //     empleado colombiano es 13,5 puntos del salario MÁS ALTO de lo que mi
  //     valor por omisión decía: 270.000 pesos al mes sobre dos millones.
  //
  //     Es el ejemplo exacto de por qué esto no se decide en el código: yo
  //     tenía un razonamiento defendible y el hecho era el contrario.
  //
  // 2 · BRASIL · El régimen tributario. Dentro del Simples Nacional los
  //     encargos patronales van dentro del DAS y el costo es mucho menor;
  //     fuera, se pagan INSS patronal, RAT y terceros aparte.
  //
  //     ES DENTRO DEL SIMPLES. Lo contestó el dueño: «dentro». Yo había tomado
  //     el más caro —fuera— con el criterio de no esconder un costo, y el
  //     costo real era el MENOR: baja de 7.812 a 6.372 sobre 5.000 reales.
  //
  //     El criterio que usé seguía siendo el correcto para no saber: de las
  //     dos equivocaciones posibles, la que avisa de un costo que no existe se
  //     descubre al revisar, y la que esconde uno que sí se descubre pagando.
  safeAlter("ALTER TABLE organizations ADD COLUMN payroll_exonerated INTEGER NOT NULL DEFAULT 0");
  safeAlter("ALTER TABLE organizations ADD COLUMN payroll_tax_regime TEXT");
  safeAlter("ALTER TABLE organizations ADD COLUMN payroll_rat_pct TEXT");

  // Las respuestas del dueño, sembradas donde no haya una decisión ya tomada.
  //
  // `WHERE payroll_tax_regime IS NULL` y no a secas: si alguien ya lo cambió en
  // la pantalla, su decisión gana. Una siembra que pisa lo que un humano
  // configuró es cómo se pierde una corrección el día de un despliegue.
  db.prepare(`UPDATE organizations SET payroll_tax_regime = 'SIMPLES_NACIONAL'
    WHERE country = 'BR' AND payroll_tax_regime IS NULL`).run();
  db.prepare(`UPDATE organizations SET payroll_rat_pct = '3'
    WHERE country = 'BR' AND payroll_rat_pct IS NULL`).run();

  // ─── La siembra de las tarifas vigentes ───────────────────────────────────
  //
  // Cada fila lleva la norma de donde sale. Lo que no encontré en fuente
  // oficial lo digo en las notas en vez de presentarlo como cierto.
  const ins = db.prepare(`INSERT OR IGNORE INTO pr_legal_rates
    (country_code, code, label, kind, value, currency, basis, paid_by,
     annual_cap, valid_from, source, source_url, notes, seeded)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1)`);

  const T = (...a) => ins.run(...a);

  // ═══════════════════ COLOMBIA ═══════════════════
  //
  // Salario mínimo y auxilio de transporte 2026. El auxilio NO es salario: no
  // es base de salud ni de pensión, y SÍ es base de cesantías y prima. Esa
  // distinción es la que más se equivoca al calcular a mano.
  T("CO", "SALARIO_MINIMO", "Salario mínimo mensual legal vigente", "VALOR",
    "1750905", "COP", null, "NINGUNO", null, "2026-01-01",
    "Decreto 1469 del 29 de diciembre de 2025",
    "https://www.hklaw.com/en/insights/publications/2025/12/colombia-decreta-aumento-del-salario-minimo-y-auxilio-de-transporte",
    "Hubo litigio sobre el decreto: se reportó su suspension y un Decreto 159 del 19 de " +
    "febrero de 2026 que fijo transitoriamente el mismo valor. El VALOR no cambio en " +
    "ninguna version, asi que la cifra es la misma; el estado juridico conviene " +
    "verificarlo en el Diario Oficial antes de una auditoria.");

  T("CO", "AUXILIO_TRANSPORTE", "Auxilio de transporte", "VALOR",
    "249095", "COP", null, "EMPLEADOR", null, "2026-01-01",
    "Decreto 1470 del 29 de diciembre de 2025",
    "https://www.hklaw.com/en/insights/publications/2025/12/colombia-decreta-aumento-del-salario-minimo-y-auxilio-de-transporte",
    "Se paga a quien gane hasta 2 SMMLV y no resida en el lugar de trabajo ni tenga " +
    "transporte provisto por el empleador. NO es base de seguridad social; SI es base " +
    "de cesantias, intereses y prima.");

  T("CO", "TOPE_AUXILIO_SMMLV", "Tope del auxilio de transporte, en SMMLV", "NUMERO",
    "2", null, null, "NINGUNO", null, "2026-01-01",
    "Artículo 2 del Decreto 1470 de 2025", null,
    "Por encima de dos salarios minimos no se paga auxilio de transporte.");

  T("CO", "SALUD_EMPLEADOR", "Salud — aporte del empleador", "PORCENTAJE",
    "8.5", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Ley 100 de 1993, art. 204, modificado por Ley 1122 de 2007, art. 10",
    "https://www.heinsohn.co/co/blog/aportes-seguridad-social/",
    "Exonerado por el art. 114-1 del Estatuto Tributario para sociedades declarantes " +
    "de renta, por trabajadores que ganen menos de 10 SMMLV.");

  T("CO", "PENSION_EMPLEADOR", "Pensión — aporte del empleador", "PORCENTAJE",
    "12", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Ley 100 de 1993, art. 20",
    "https://www.heinsohn.co/co/blog/aportes-seguridad-social/",
    "La pension NO se exonera: se paga siempre.");

  T("CO", "SALUD_TRABAJADOR", "Salud — descuento al trabajador", "PORCENTAJE",
    "4", null, "SALARIO", "TRABAJADOR", null, "2026-01-01",
    "Ley 100 de 1993, art. 204", null,
    "No es costo de la empresa: se descuenta del salario. Se registra para poder " +
    "mostrar el neto a pagar sin volver a buscarlo.");

  T("CO", "PENSION_TRABAJADOR", "Pensión — descuento al trabajador", "PORCENTAJE",
    "4", null, "SALARIO", "TRABAJADOR", null, "2026-01-01",
    "Ley 100 de 1993, art. 20", null, "No es costo de la empresa.");

  // ARL por clase de riesgo. Las cinco clases con su tarifa mínima: una
  // operación portuaria no está en la misma clase que un escritorio, y la
  // diferencia es de más de seis puntos del salario.
  for (const [clase, pct] of [["I", "0.522"], ["II", "1.044"], ["III", "2.436"],
                              ["IV", "4.350"], ["V", "6.960"]]) {
    T("CO", `ARL_CLASE_${clase}`, `ARL — clase de riesgo ${clase}`, "PORCENTAJE",
      pct, null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
      "Decreto 1772 de 1994, art. 13 (tarifas mínimas)",
      "https://blog.alegra.com/colombia/seguridad-social/",
      "La tarifa real la asigna la ARL dentro del rango de la clase. Esta es la minima " +
      "de la clase: si la ARL asigno otra, se corrige la fila.");
  }

  T("CO", "CAJA_COMPENSACION", "Caja de compensación familiar", "PORCENTAJE",
    "4", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Ley 21 de 1982", "https://loggro.com/blog/articulo/nomina-que-son-los-aportes-parafiscales/",
    "NO se exonera por el art. 114-1: la caja se paga siempre. Las fuentes consultadas " +
    "se contradicen en este punto y tome la lectura mas estricta, que es la que no " +
    "subestima el costo. Conviene confirmarlo con el contador.");

  T("CO", "SENA", "SENA", "PORCENTAJE",
    "2", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Ley 21 de 1982", "https://loggro.com/blog/articulo/nomina-que-son-los-aportes-parafiscales/",
    "Exonerado por el art. 114-1 del Estatuto Tributario.");

  T("CO", "ICBF", "ICBF", "PORCENTAJE",
    "3", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Ley 89 de 1988", "https://loggro.com/blog/articulo/nomina-que-son-los-aportes-parafiscales/",
    "Exonerado por el art. 114-1 del Estatuto Tributario.");

  T("CO", "EXONERACION_SMMLV", "Tope de la exoneración 114-1, en SMMLV", "NUMERO",
    "10", null, null, "NINGUNO", null, "2026-01-01",
    "Estatuto Tributario, art. 114-1 (Ley 1819 de 2016)", null,
    "Por encima de 10 SMMLV se pagan SENA, ICBF y la salud del empleador aunque la " +
    "sociedad sea declarante de renta.");

  // Prestaciones sociales. Son costo del mes aunque se paguen después: la
  // provisión es lo que hace que el costo de diciembre no sea el doble.
  T("CO", "CESANTIAS", "Cesantías", "PORCENTAJE",
    "8.33", null, "SALARIO_MAS_AUXILIO", "EMPLEADOR", null, "2026-01-01",
    "Código Sustantivo del Trabajo, art. 249", null,
    "Un mes de salario por año: 1/12 = 8,33 %. La base incluye el auxilio de transporte.");

  T("CO", "INTERESES_CESANTIAS", "Intereses sobre cesantías", "PORCENTAJE",
    "1", null, "SALARIO_MAS_AUXILIO", "EMPLEADOR", null, "2026-01-01",
    "Ley 52 de 1975", null,
    "12 % anual sobre las cesantias: aproximadamente 1 % mensual de la base.");

  T("CO", "PRIMA", "Prima de servicios", "PORCENTAJE",
    "8.33", null, "SALARIO_MAS_AUXILIO", "EMPLEADOR", null, "2026-01-01",
    "Código Sustantivo del Trabajo, art. 306", null,
    "Un mes de salario por año, en dos pagos. La base incluye el auxilio de transporte.");

  T("CO", "VACACIONES", "Vacaciones", "PORCENTAJE",
    "4.17", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Código Sustantivo del Trabajo, art. 186", null,
    "15 dias habiles por año: 1/24 = 4,17 %. NO incluye el auxilio de transporte, " +
    "porque en vacaciones no hay desplazamiento que auxiliar.");

  T("CO", "HORAS_MES", "Horas de trabajo al mes", "NUMERO",
    "210", null, null, "NINGUNO", null, "2026-07-15",
    "Ley 2101 de 2021 — jornada de 42 horas semanales desde el 15 de julio de 2026",
    "https://www.colombia.com/actualidad/nacionales/entra-en-aplicacion-ultima-reduccion-de-la-jornada-laboral-en-colombia-591981",
    "SOLO sirve para convertir horas dedicadas a una operacion en fraccion del mes. NO " +
    "cambia el salario: la Ley 2101 redujo la jornada SIN reducir la remuneracion, asi " +
    "que el costo mensual del cargo es el mismo. 210 es la referencia que usan los " +
    "calculos publicos con la jornada de 42 horas (42/6 x 30); 42 x 4,33 daria 182. La " +
    "cifra es una convencion y se corrige en pantalla si la empresa usa otra.");

  // ═══════════════════ BRASIL ═══════════════════
  T("BR", "SALARIO_MINIMO", "Salário mínimo", "VALOR",
    "1621.00", "BRL", null, "NINGUNO", null, "2026-01-01",
    "Salário mínimo nacional vigente desde 1 de enero de 2026",
    "https://razonet.com.br/contabilidade-digital/quanto-custa-um-empregado-clt-em-2026-para-a-empresa",
    "Verificado contra varias fuentes contables brasileñas el 2026-12-08. Conviene " +
    "confirmarlo en el Diario Oficial da Uniao.");

  T("BR", "INSS_PATRONAL", "INSS patronal", "PORCENTAJE",
    "20", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Lei 8.212/1991, art. 22, I",
    "https://razonet.com.br/contabilidade-digital/quanto-custa-um-empregado-clt-em-2026-para-a-empresa",
    "NO se paga dentro del Simples Nacional: alli va dentro del DAS. Depende del " +
    "regimen tributario de la empresa.");

  T("BR", "RAT", "RAT — riesgo ambiental del trabajo", "PORCENTAJE",
    "3", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Lei 8.212/1991, art. 22, II",
    "https://razonet.com.br/contabilidade-digital/quanto-custa-um-empregado-clt-em-2026-para-a-empresa",
    "Va de 1 a 3 % segun el CNAE de la empresa, y se multiplica por el FAP. Se sembro " +
    "en 3 —el maximo— porque transporte y manipulacion de carga son actividades de " +
    "riesgo alto, y porque equivocarse hacia arriba avisa de un costo que no existe " +
    "mientras equivocarse hacia abajo esconde uno que si. Se corrige por empresa.");

  T("BR", "TERCEIROS", "Terceros (Sistema S, INCRA, Salário-Educação)", "PORCENTAJE",
    "5.8", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Contribuições a terceiros — tabla del FPAS",
    "https://razonet.com.br/contabilidade-digital/quanto-custa-um-empregado-clt-em-2026-para-a-empresa",
    "El 5,8 % es el valor tipico; el exacto depende del codigo FPAS de la empresa. " +
    "Tampoco se paga dentro del Simples Nacional.");

  T("BR", "FGTS", "FGTS", "PORCENTAJE",
    "8", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Lei 8.036/1990, art. 15",
    "https://razonet.com.br/contabilidade-digital/quanto-custa-um-empregado-clt-em-2026-para-a-empresa",
    "SI se paga dentro del Simples Nacional. Es el encargo que no depende del regimen.");

  T("BR", "DECIMO_TERCEIRO", "Décimo terceiro salário", "PORCENTAJE",
    "8.33", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Lei 4.090/1962", null, "Un salario por año: 1/12 = 8,33 %.");

  T("BR", "FERIAS", "Férias", "PORCENTAJE",
    "8.33", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "CLT, art. 129", null, "30 dias por año: 1/12 = 8,33 %.");

  T("BR", "TERCO_FERIAS", "Terço constitucional de férias", "PORCENTAJE",
    "2.78", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "Constituição Federal, art. 7, XVII", null,
    "Un tercio de las ferias: 8,33 / 3 = 2,78 %.");

  T("BR", "HORAS_MES", "Horas de trabalho no mês", "NUMERO",
    "220", null, null, "NINGUNO", null, "2026-01-01",
    "CLT, art. 58 — 44 horas semanales", null,
    "220 es la base mensual estandar brasileña (44 x 5). Solo convierte horas " +
    "dedicadas en fraccion del mes.");

  // ═══════════════════ ESTADOS UNIDOS ═══════════════════
  //
  // Acá aparece algo que no existe en los otros dos países: TOPES ANUALES. La
  // seguridad social se deja de pagar pasado el tope y el desempleo federal
  // pasados los primeros 7.000 dólares del año, así que el costo mensual de un
  // empleado NO ES CONSTANTE: es más alto en enero que en noviembre. Un
  // promedio anual esconde eso, y por eso el cálculo recibe cuánto se le ha
  // pagado en el año.
  T("US", "SALARIO_MINIMO_FEDERAL", "Federal minimum wage (por hora)", "VALOR",
    "7.25", "USD", null, "NINGUNO", null, "2009-07-24",
    "Fair Labor Standards Act", null,
    "El federal no ha cambiado desde 2009. Donde el estado exige mas, manda el estado.");

  T("US", "SALARIO_MINIMO_FL", "Minimum wage de Florida (por hora)", "VALOR",
    "15.00", "USD", null, "NINGUNO", null, "2026-09-30",
    "Enmienda constitucional de Florida de 2020 — aumento del 30 de septiembre de 2026",
    "https://www.hrmorning.com/news/florida-minimum-wage/",
    "Subio de 14,00 a 15,00 el 2026-09-30. Desde 2027 el nuevo valor se publica el 30 " +
    "de septiembre y rige desde el 1 de enero siguiente. El minimo para personal de " +
    "propinas es 11,98.");

  T("US", "HORAS_MES", "Working hours per month", "NUMERO",
    "173.33", null, null, "NINGUNO", null, "2026-01-01",
    "40 horas semanales x 52 semanas / 12 meses", null,
    "Solo convierte horas dedicadas en fraccion del mes.");

  T("US", "SS_EMPLEADOR", "Social Security — employer", "PORCENTAJE",
    "6.2", null, "SALARIO", "EMPLEADOR", "184500", "2026-01-01",
    "FICA — Social Security wage base 2026 fijada por la SSA",
    "https://ustax.tools/social-security-wage-base-2026/",
    "Tope anual de 184.500 dolares, frente a 176.100 en 2025. Pasado el tope no se " +
    "paga mas en el año, asi que el costo mensual baja.");

  T("US", "MEDICARE_EMPLEADOR", "Medicare — employer", "PORCENTAJE",
    "1.45", null, "SALARIO", "EMPLEADOR", null, "2026-01-01",
    "FICA — Medicare", "https://www.payrolldetective.com/payroll-tax/2026-payroll-tax-rates",
    "Sin tope. El 0,9 % adicional sobre 200.000 dolares lo paga el trabajador, no la " +
    "empresa.");

  T("US", "FUTA", "FUTA — federal unemployment", "PORCENTAJE",
    "0.6", null, "SALARIO", "EMPLEADOR", "7000", "2026-01-01",
    "FUTA: 6,0 % con el crédito de 5,4 % por pagos de desempleo estatal",
    "https://www.payrolldetective.com/payroll-tax/2026-payroll-tax-rates",
    "Solo sobre los primeros 7.000 dolares del año: 42 dolares por empleado. El 0,6 % " +
    "supone el credito completo, que se pierde si el estado esta en mora.");

  T("US", "SUTA_FL", "Reemployment tax de Florida", "PORCENTAJE",
    "2.7", null, "SALARIO", "EMPLEADOR", "7000", "2026-01-01",
    "Florida Department of Revenue — tarifa inicial de empleador nuevo",
    "https://floridarevenue.com/taxes/taxesfees/Pages/rt_rate.aspx",
    "2,7 % es la tarifa del empleador NUEVO, y rige hasta haber reportado 10 " +
    "trimestres. Con experiencia va de 0,1 % a 5,4 % sobre los primeros 7.000 " +
    "dolares. Se corrige con la tarifa que el estado asigne a la empresa.");
};
