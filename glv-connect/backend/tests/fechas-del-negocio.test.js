"use strict";
// GOS-195 · Seis fechas del negocio que salían del reloj del proceso.
//
// EL DEFECTO, Y POR QUÉ SOBREVIVIÓ A TRES ARREGLOS ANTERIORES
//
// `new Date().toISOString().slice(0, 10)` es el día en UTC. Entre las 19:00 y
// la medianoche de Bogotá eso ya es MAÑANA, así que durante cinco horas de cada
// día una vigencia que vence hoy se lee como vencida y una que empieza mañana
// como vigente.
//
// El sistema ya había cerrado esto tres veces —la resolución de la DIAN, las
// vigencias de funciones, la autoridad— y seguía vivo en seis sitios. El caso
// más claro estaba en el MISMO ARCHIVO que un arreglo anterior:
// `animalHealth.profileFor` usaba UTC y `densityRule`, quince líneas más abajo,
// ya usaba el día de la operación. Misma pregunta, dos relojes.
//
// Así se ve este defecto cuando sobrevive: no es que nadie lo supiera, es que
// se arregló una función y no la de al lado.
//
// QUÉ DECIDE CADA UNA DE LAS SEIS
//
//   perfil regulatorio animal   la densidad permitida y los límites de viaje
//   certificación de báscula    si el peso que respalda un despacho vale
//   registro de planta          si una planta puede exportar a ese destino
//   requisitos de destino       lo mismo, por el otro lado
//   avance de plan de SST       qué está vencido en el plan
//   antigüedad del anticipo     en qué tramo de mora cae lo no legalizado
//
// Ninguna se ve: todas devuelven un número o un sí plausible.
//
// LO QUE REVISÉ Y NO ERA DEFECTO
//
// `permitStatus` compara dos INSTANTES —`valid_until` guardado en UTC contra
// `new Date()`— y para eso no hace falta zona: los dos lados son el mismo
// reloj. Y los `*_at` de autoridad son sellos de auditoría, que el sistema deja
// en UTC a propósito porque de ellos importa el ORDEN. Queda afirmado abajo.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-fechas-negocio";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const fecha = require("../utils/fechaLocal");
const ah = require("../services/animalHealth");
const po = require("../services/portOperations");
const db = require("../db/database");

// El día en UTC, que es lo que estaba antes.
const diaUtc = () => new Date().toISOString().slice(0, 10);

describe("Las fechas del negocio salen de la operación", () => {

test("el perfil regulatorio animal usa el día de la OPERACIÓN", () => {
  // La prueba no puede esperar a las 19:00 de Bogotá. Lo que sí puede es
  // comprobar que la función consulta por el día de la operación: se le pone
  // una zona de operación al otro lado de la fecha y el día tiene que cambiar.
  const antes = process.env.GOS_TIMEZONE;
  try {
    // Kiritimati: UTC+14. Su día es el siguiente que el de UTC durante diez
    // horas de cada día, así que la diferencia se puede observar siempre que
    // la hora UTC sea 10:00 o más.
    process.env.GOS_TIMEZONE = "Pacific/Kiritimati";
    const diaOperacion = fecha.hoy();

    // Perfil que entra en vigor el día de la OPERACIÓN. Si la función
    // consultara por el día UTC, en la ventana en que los dos días difieren
    // este perfil no se encontraría.
    // Las columnas obligatorias son las que la base nombró al primer intento:
    // `country_name`, `permit_doc`, `permit_name` y `checkpoint_required`.
    // Escribí `name` de memoria y no existe.
    db.prepare(`INSERT OR REPLACE INTO reg_profiles
        (country_code, country_name, permit_doc, permit_name,
         checkpoint_required, effective_from, effective_to)
      VALUES ('KI', 'Kiritimati', 'DOC-PRUEBA', 'Permiso de prueba', 0, ?, NULL)`)
      .run(diaOperacion);

    const p = ah.profileFor("KI");
    assert.ok(p, "el perfil tiene que existir");

    if (diaOperacion !== diaUtc()) {
      // Estamos en la ventana: la diferencia es observable y es el defecto.
      assert.equal(p.scope, "PAIS",
        `el día de la operación es ${diaOperacion} y el de UTC ${diaUtc()}: ` +
        `con el reloj de UTC este perfil no se habría encontrado y se habría ` +
        `caído al reglamento base, que es OTRA densidad permitida`);
    } else {
      // Fuera de la ventana los dos días coinciden y no hay nada que
      // distinguir. Se dice en vez de afirmar algo que no se midió.
      assert.equal(p.scope, "PAIS",
        "fuera de la ventana horaria los dos relojes dan el mismo día: esta " +
        "corrida no distingue, y por eso la suite corre en tres zonas");
    }
  } finally {
    if (antes === undefined) delete process.env.GOS_TIMEZONE;
    else process.env.GOS_TIMEZONE = antes;
  }
});

test("la certificación de la báscula se mide con el día de la operación", () => {
  const antes = process.env.GOS_TIMEZONE;
  try {
    process.env.GOS_TIMEZONE = "Pacific/Kiritimati";
    const diaOperacion = fecha.hoy();

    // Una báscula cuya verificación vence HOY, en el día de la operación.
    // `port_scales` NO tiene columna de empresa: la báscula es del puerto, no
    // de una empresa del grupo. Lo supuse y la base me corrigió.
    const id = db.prepare(`INSERT INTO port_scales
        (code, name, next_verification)
      VALUES ('BAS-FECHA', 'Báscula de prueba', ?)`)
      .run(diaOperacion).lastInsertRowid;

    assert.equal(po.scaleCertValid(id), 1,
      `una báscula que vence hoy está VIGENTE hoy. Con el reloj de UTC, en la ` +
      `ventana en que UTC ya es otro día, se leía como vencida — y lo que ` +
      `decide esta función es si el peso que respalda un despacho vale ante ` +
      `alguien. Día de la operación ${diaOperacion}, día UTC ${diaUtc()}`);

    // Y una vencida de verdad sigue vencida: la guarda no se aflojó.
    const vieja = db.prepare(`INSERT INTO port_scales
        (code, name, next_verification)
      VALUES ('BAS-VIEJA', 'Báscula vencida', '2020-01-01')`)
      .run().lastInsertRowid;
    assert.equal(po.scaleCertValid(vieja), 0,
      "arreglar el día no puede volver vigente lo que está vencido de verdad");
  } finally {
    if (antes === undefined) delete process.env.GOS_TIMEZONE;
    else process.env.GOS_TIMEZONE = antes;
  }
});

test("ningún servicio calcula un DÍA del negocio con el reloj del proceso", () => {
  // El detector del ciclo, y lo que lo hace útil: la lista de sitios exentos es
  // por NOMBRE y con motivo. Un `new Date()` nuevo para un día del negocio pone
  // esto rojo; uno para un sello de auditoría o para comparar instantes se
  // declara acá y se explica.
  const fs = require("node:fs");
  const path = require("node:path");

  // Lo que se busca es el DÍA —`slice(0, 10)`— sacado del reloj del proceso.
  // No se busca `new Date()` a secas: comparar dos instantes con él es
  // correcto, y marcarlo haría que el detector acuse a lo que funciona.
  // ─── GOS-472 · DOS FORMAS, NO UNA ──────────────────────────────────────
  //
  // Este barrido buscaba solo `new Date().toISOString()` —con paréntesis
  // VACÍOS— y por eso dejó pasar el defecto que encontró GOS-472:
  //
  //     new Date(Date.now() + dias * 86400000).toISOString().slice(0, 10)
  //
  // en `routes/commercial.js`, calculando hasta cuándo queda fijado el precio
  // de una cotización. Misma falta, otra escritura: entre las 19:00 y la
  // medianoche de Bogotá una cotización a 30 días vencía a 31, o sea un día más
  // de precio fijado que nadie aprobó.
  //
  // Un barrido que busca UNA escritura de un defecto que tiene DOS da verde
  // sobre el defecto. Ahora busca las dos, y la segunda nace en VERDE: medido,
  // no quedaba ningún otro sitio en servicios, rutas ni utilidades.
  // GOS-474 · Y TAMBIÉN EL MES. Lo anterior buscaba `slice(0, 10)` —el DÍA— y
  // por eso dejó pasar dos sitios en `routes/sst.js` que sacaban el MES de UTC
  // con `slice(0, 7)`: el tablero de seguridad y sus indicadores.
  //
  // El último día de cada mes, entre las 19:00 y la medianoche de Bogotá, UTC ya
  // es el mes siguiente. Y no salía un número raro: el período acota la
  // consulta, así que salía CERO accidentes, cero días perdidos, cero todo. Se
  // leía como un mes perfecto justo el día del cierre mensual.
  //
  // Es la SEGUNDA vez que este barrido se amplía por el mismo motivo: su
  // expresión describía una escritura del defecto y el defecto tenía otra. La
  // lección queda acá: cuando este barrido deje pasar uno, lo que falta no es
  // una exención, es otra forma en la lista.
  const FORMAS = [
    /new Date\(\)\.toISOString\(\)\.slice\(0,\s*10\)/g,
    /new Date\(\s*Date\.now\(\)[^)]*\)\.toISOString\(\)\.slice\(0,\s*10\)/g,
    /new Date\(\)\.toISOString\(\)\.slice\(0,\s*7\)/g,
    /new Date\(\s*Date\.now\(\)[^)]*\)\.toISOString\(\)\.slice\(0,\s*7\)/g,
  ];

  const EXENTOS = {
    // Ninguno hoy. La lista existe para que el día que haga falta uno, el
    // motivo quede escrito al lado del nombre y no en la cabeza de nadie.
  };

  const hallados = [];
  for (const dir of ["services", "routes", "utils"]) {
    const d = path.join(__dirname, "..", dir);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d).filter(x => x.endsWith(".js"))) {
      const texto = fs.readFileSync(path.join(d, f), "utf8");
      // Los comentarios no cuentan: varios archivos EXPLICAN el defecto citando
      // la expresión, y contar esas citas haría que el detector marque la
      // documentación del arreglo. Es el mismo error que cometí en GOS-180 al
      // revés, y ahí me costó tres intentos.
      const codigo = texto.replace(/\/\*[\s\S]*?\*\//g, " ")
                          .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
      for (const re of FORMAS) {
        for (const _ of codigo.matchAll(re)) {
          const clave = `${dir}/${f}`;
          if (!(clave in EXENTOS)) hallados.push(clave);
        }
      }
    }
  }

  assert.deepEqual([...new Set(hallados)], [],
    `estos archivos sacan un DÍA del negocio del reloj del proceso, que es ` +
    `UTC:\n\n${[...new Set(hallados)].map(x => `  ${x}`).join("\n")}\n\n` +
    `Entre las 19:00 y la medianoche de Bogotá eso ya es mañana. Use ` +
    `fechaLocal.hoy(), o declare el archivo en EXENTOS con el motivo.`);
});

test("lo que NO es defecto, afirmado", () => {
  const fs = require("node:fs");
  const path = require("node:path");

  // `permitStatus` compara dos INSTANTES. `valid_until` se guarda en UTC y
  // `new Date()` es el instante actual: los dos lados son el mismo reloj, así
  // que no hay zona que aplicar. Cambiarlo no arreglaría nada y agregaría una
  // conversión que sí puede equivocarse.
  const sst = fs.readFileSync(path.join(__dirname, "..", "services",
    "occupationalSafety.js"), "utf8");
  assert.ok(/function permitStatus\(permit, now = new Date\(\)\)/.test(sst),
    "el permiso de trabajo compara instantes, no días: se deja como está");
  assert.ok(/valid_until.*replace\(" ", "T"\) \+ "Z"/.test(sst),
    "y el otro lado de la comparación es el mismo reloj, explícitamente en Z");

  // Los `*_at` de autoridad son sellos de auditoría. El sistema los deja en UTC
  // a propósito: de un sello importa el ORDEN, no en qué día calendario cayó.
  const aut = fs.readFileSync(path.join(__dirname, "..", "services",
    "authority.js"), "utf8");
  assert.ok(/const hoy = \(\) => new Date\(\)\.toISOString\(\)\.slice\(0, 19\)/.test(aut),
    "los sellos de auditoría se quedan en UTC, y por eso el detector de " +
    "arriba busca el DÍA —slice(0, 10)— y no el instante");
});

test("la antigüedad de un anticipo se ancla igual en los dos lados", () => {
  // `fecha.diasEntre` ancla los dos días al mediodía UTC. Antes se restaba un
  // INSTANTE de una medianoche, y eso corre la cuenta un día cerca del borde:
  // lo que decide es si el anticipo cae en el tramo de 30 o en el de 60.
  assert.equal(fecha.diasEntre("2026-12-01", "2026-12-31"), 30);
  assert.equal(fecha.diasEntre("2026-12-31", "2027-01-01"), 1,
    "el cruce de año no puede dar cero ni dos");
  assert.equal(fecha.diasEntre("2026-12-07", "2026-12-07"), 0);

  // Y con una hora pegada al borde del día, que es donde el cálculo viejo se
  // corría: el ancla al mediodía la absorbe.
  assert.equal(fecha.diasEntre("2026-12-01 23:59:00", "2026-12-02 00:01:00"), 1,
    "dos minutos de diferencia real son UN día de calendario, no dos ni cero");
});

});
