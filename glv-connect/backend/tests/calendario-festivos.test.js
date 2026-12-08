"use strict";
// GOS-61 · El calendario de festivos y los plazos en días hábiles.
//
// POR QUÉ ESTE ARCHIVO PESA LO QUE PESA
//
// El calendario no es un dato bonito: de él sale la fecha de vencimiento del
// reporte de un accidente de trabajo a la ARL, que son dos días HÁBILES y que
// un inspector puede pedir. Si el cálculo se equivoca, el sistema afirma un
// plazo legal falso —y en la dirección peligrosa: diría que todavía queda
// cuando ya venció, o al revés—.
//
// LA PIEZA QUE SE PRUEBA PRIMERO Y NO ES OBVIA: LA PASCUA
//
// Cinco de los dieciocho festivos colombianos se derivan del Domingo de
// Pascua. Una Pascua mal calculada mueve esos cinco y, con ellos, todos los
// plazos hábiles del año. Por eso la primera prueba de este archivo compara el
// algoritmo contra Pascuas conocidas y verificables, y es la que hay que
// volver a correr si alguien toca `domingoDePascua`.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-calendario";

const f = require("../utils/festivos");

// ─── La Pascua, antes que nada ───────────────────────────────────────────────

test("el algoritmo de Pascua reproduce las Pascuas conocidas", () => {
  // Fechas verificables del Domingo de Pascua (rito gregoriano). Si alguien
  // «optimiza» el algoritmo, esto es lo que lo caza.
  const conocidas = {
    2024: "2024-03-31", 2025: "2025-04-20", 2026: "2026-04-05",
    2027: "2027-03-28", 2028: "2028-04-16", 2030: "2030-04-21",
    2032: "2032-03-28", 2038: "2038-04-25",
  };
  for (const [anio, esperada] of Object.entries(conocidas)) {
    assert.equal(f.domingoDePascua(Number(anio)), esperada,
      `la Pascua de ${anio} tiene que ser ${esperada}`);
  }
});

test("la Pascua siempre cae en domingo, y dentro de su ventana", () => {
  // Dos invariantes que valen para cualquier año y que no dependen de una
  // tabla: la Pascua es un DOMINGO y está entre el 22 de marzo y el 25 de
  // abril. Un error aritmético rompe una de las dos.
  for (let y = 1984; y <= 2200; y++) {
    const p = f.domingoDePascua(y);
    const dow = new Date(`${p}T12:00:00Z`).getUTCDay();
    assert.equal(dow, 0, `la Pascua de ${y} (${p}) no cae en domingo`);
    assert.ok(p >= `${y}-03-22` && p <= `${y}-04-25`,
      `la Pascua de ${y} salió en ${p}, fuera de la ventana posible`);
  }
});

// ─── El traslado de la Ley Emiliani ─────────────────────────────────────────

test("los doce festivos trasladables caen todos en lunes", () => {
  // La Ley 51 de 1983 los mueve al lunes siguiente. Si esto falla, el traslado
  // dejó de aplicarse —o se aplicó al lunes ANTERIOR, que es el error típico—.
  for (let y = 2024; y <= 2035; y++) {
    const trasladados = f.festivosDe(y).filter(d => d.tipo !== "FIJO" &&
      !["Jueves Santo", "Viernes Santo"].includes(d.nombre));
    assert.equal(trasladados.length, 10,
      `${y}: tienen que ser 10 trasladables además de Jueves y Viernes Santo`);
    for (const d of trasladados) {
      const dow = new Date(`${d.fecha}T12:00:00Z`).getUTCDay();
      assert.equal(dow, 1, `${y}: ${d.nombre} quedó en ${d.fecha}, que no es lunes`);
    }
  }
});

test("Jueves y Viernes Santo no se trasladan", () => {
  for (let y = 2024; y <= 2035; y++) {
    const dias = f.festivosDe(y);
    const pascua = f.domingoDePascua(y);
    const jueves = dias.find(d => d.nombre === "Jueves Santo");
    const viernes = dias.find(d => d.nombre === "Viernes Santo");
    // Tres y dos días antes de la Pascua, sin mover: por eso siempre son
    // jueves y viernes.
    assert.equal(new Date(`${jueves.fecha}T12:00:00Z`).getUTCDay(), 4, `${y} jueves`);
    assert.equal(new Date(`${viernes.fecha}T12:00:00Z`).getUTCDay(), 5, `${y} viernes`);
    assert.ok(jueves.fecha < pascua && viernes.fecha < pascua);
    assert.equal(jueves.fecha_nominal, undefined,
      "un día que no se movió no debe anunciar fecha nominal");
  }
});

test("ningún festivo de fecha fija se mueve", () => {
  // El 1 de mayo es el 1 de mayo aunque caiga en domingo. Trasladarlo sería el
  // error inverso del anterior, y es igual de caro.
  const fijos = { "Año Nuevo": "01-01", "Día del Trabajo": "05-01",
    "Independencia de Colombia": "07-20", "Batalla de Boyacá": "08-07",
    "Inmaculada Concepción": "12-08", "Navidad": "12-25" };
  for (let y = 2024; y <= 2035; y++) {
    for (const d of f.festivosDe(y).filter(x => x.tipo === "FIJO")) {
      assert.equal(d.fecha, `${y}-${fijos[d.nombre]}`,
        `${d.nombre} de ${y} se movió a ${d.fecha} y es de fecha fija`);
    }
  }
});

test("cada año tiene 18 celebraciones, y los años de coincidencia tienen 17 días", () => {
  // MI PRIMERA VERSIÓN DE ESTA PRUEBA EXIGÍA 18 DÍAS DISTINTOS Y FALLÓ EN 1992
  //
  // No era un fallo de la prueba: es que San Pedro y San Pablo y el Sagrado
  // Corazón coinciden cuando el traslado los deja en el mismo lunes. Pasa 18
  // veces en 97 años, y la última fue el 30 DE JUNIO DE 2025 —confirmado por la
  // prensa nacional—, o sea el año pasado.
  //
  // Lo que esto protege son dos cosas distintas:
  //   - siempre hay 18 celebraciones (si salieran 17, una se perdió);
  //   - los días DISTINTOS son 17 o 18, y 17 solo por ese par.
  const coincidencias = [];
  for (let y = 1984; y <= 2080; y++) {
    const dias = f.festivosDe(y);
    assert.equal(dias.length, 18,
      `${y} dio ${dias.length} celebraciones y tienen que ser 18`);
    const fechas = new Set(dias.map(d => d.fecha));
    assert.ok(fechas.size === 18 || fechas.size === 17,
      `${y} dio ${fechas.size} días distintos`);
    if (fechas.size === 17) {
      const repetida = dias.map(d => d.fecha)
        .find((fe, i, a) => a.indexOf(fe) !== i);
      const nombres = dias.filter(d => d.fecha === repetida).map(d => d.nombre).sort();
      assert.deepEqual(nombres, ["Sagrado Corazón", "San Pedro y San Pablo"],
        `${y}: coincidieron ${nombres.join(" + ")}, y el único par que puede ` +
        `coincidir es San Pedro y San Pablo con el Sagrado Corazón. Otro par ` +
        `significa que un traslado se está aplicando mal.`);
      coincidencias.push(y);
    }
  }
  // Una lista vacía sería también lo que devuelve un barrido roto, y en este
  // repositorio ya hubo detectores así.
  assert.ok(coincidencias.includes(2025),
    "2025 tiene que salir como año de coincidencia: es el caso comprobable");
  assert.equal(coincidencias.length, 18,
    `salieron ${coincidencias.length} años de coincidencia en 1984-2080 y son 18`);
});

test("el traslado de los tres festivos de Pascua se calcula, no viene aplicado a mano", () => {
  // EL DEFECTO QUE ESTO CAZA, Y QUE TUVE ESCRITO
  //
  // La primera versión usaba los desplazamientos YA trasladados (+43, +64,
  // +71), con lo que `alLunesSiguiente` no hacía nada. Las fechas salían bien
  // por casualidad del calendario, no por la regla, y dos cosas se rompían:
  // `fecha_nominal` quedaba vacía —el sistema no podía decir que el Sagrado
  // Corazón se celebra un viernes— y si cambiara la regla del traslado, estos
  // tres no la seguirían.
  //
  // Los nominales son jueves, jueves y viernes. Si alguien vuelve a poner los
  // desplazamientos trasladados, los nominales desaparecen y esto falla.
  for (let y = 2024; y <= 2060; y++) {
    const dias = f.festivosDe(y);
    const esperado = { "Ascensión del Señor": 4, "Corpus Christi": 4,
                       "Sagrado Corazón": 5 };
    for (const [nombre, dow] of Object.entries(esperado)) {
      const d = dias.find(x => x.nombre === nombre);
      assert.ok(d.fecha_nominal,
        `${y}: ${nombre} no dice su fecha nominal, así que el traslado está ` +
        `aplicado a mano en vez de calculado`);
      assert.equal(new Date(`${d.fecha_nominal}T12:00:00Z`).getUTCDay(), dow,
        `${y}: la fecha nominal de ${nombre} (${d.fecha_nominal}) no cae en el ` +
        `día de la semana que le corresponde`);
    }
  }
});

test("cambiar a los desplazamientos nominales no movió ninguna fecha", () => {
  // La corrección de arriba no debía cambiar un solo día festivo, y eso hay
  // que demostrarlo y no afirmarlo: una «mejora» que mueve un festivo mueve
  // todos los plazos legales de ese año.
  const trasladados = { "Ascensión del Señor": 43, "Corpus Christi": 64,
                        "Sagrado Corazón": 71 };
  for (let y = 1984; y <= 2100; y++) {
    const pascua = f.domingoDePascua(y);
    for (const d of f.festivosDe(y)) {
      if (!(d.nombre in trasladados)) continue;
      const viejo = new Date(`${pascua}T12:00:00Z`);
      viejo.setUTCDate(viejo.getUTCDate() + trasladados[d.nombre]);
      assert.equal(d.fecha, viejo.toISOString().slice(0, 10),
        `${y}: ${d.nombre} cambió de día al pasar a los desplazamientos nominales`);
    }
  }
});

test("el año 2026 sale exactamente como se puede comprobar en un calendario", () => {
  // Un año concreto y completo, porque los invariantes de arriba pasarían con
  // un calendario entero corrido una semana.
  const d = new Map(f.festivosDe(2026).map(x => [x.fecha, x.nombre]));
  const esperado = {
    "2026-01-01": "Año Nuevo",
    "2026-01-12": "Reyes Magos",              // del 6 (martes) al lunes 12
    "2026-03-23": "San José",                 // del 19 (jueves) al lunes 23
    "2026-04-02": "Jueves Santo",
    "2026-04-03": "Viernes Santo",
    "2026-05-01": "Día del Trabajo",
    "2026-05-18": "Ascensión del Señor",
    "2026-06-08": "Corpus Christi",
    "2026-06-15": "Sagrado Corazón",
    "2026-06-29": "San Pedro y San Pablo",    // ya cae lunes: no se mueve
    "2026-07-20": "Independencia de Colombia",
    "2026-08-07": "Batalla de Boyacá",
    "2026-08-17": "Asunción de la Virgen",    // del 15 (sábado) al lunes 17
    "2026-10-12": "Día de la Raza",           // ya cae lunes
    "2026-11-02": "Todos los Santos",         // del 1 (domingo) al lunes 2
    "2026-11-16": "Independencia de Cartagena", // del 11 (miércoles) al lunes 16
    "2026-12-08": "Inmaculada Concepción",
    "2026-12-25": "Navidad",
  };
  assert.deepEqual(Object.fromEntries([...d.entries()].sort()), esperado);
});

test("el día movido conserva su fecha nominal, y el que no se movió no la inventa", () => {
  // Es lo que alguien busca cuando pregunta «¿y el 12 de octubre?».
  const dias = f.festivosDe(2026);
  const cartagena = dias.find(d => d.nombre === "Independencia de Cartagena");
  assert.equal(cartagena.fecha, "2026-11-16");
  assert.equal(cartagena.fecha_nominal, "2026-11-11");
  const raza = dias.find(d => d.nombre === "Día de la Raza");
  assert.equal(raza.fecha, "2026-10-12");
  assert.equal(raza.fecha_nominal, undefined);
});

// ─── Días hábiles ───────────────────────────────────────────────────────────

test("un día hábil es de lunes a viernes y no festivo", () => {
  const fest = f.conjuntoDeFestivos(2026, 2026);
  assert.equal(f.esHabil("2026-04-01", fest), true,  "miércoles normal");
  assert.equal(f.esHabil("2026-04-02", fest), false, "Jueves Santo");
  assert.equal(f.esHabil("2026-04-03", fest), false, "Viernes Santo");
  assert.equal(f.esHabil("2026-04-04", fest), false, "sábado");
  assert.equal(f.esHabil("2026-04-05", fest), false, "domingo");
  assert.equal(f.esHabil("2026-04-06", fest), true,  "lunes de Pascua: hábil en Colombia");
});

test("dos días hábiles desde un miércoles normal vencen el viernes", () => {
  const fest = f.conjuntoDeFestivos(2026, 2026);
  // El día de partida NO cuenta: es la convención del plazo.
  assert.equal(f.sumarHabiles("2026-02-11", 2, fest), "2026-02-13");
});

test("el plazo salta el fin de semana", () => {
  const fest = f.conjuntoDeFestivos(2026, 2026);
  // Jueves + 2 hábiles = lunes, no sábado. Esto es la mitad de por qué el
  // conteo en días corridos daba fechas legales equivocadas.
  assert.equal(f.sumarHabiles("2026-02-12", 2, fest), "2026-02-16");
});

test("el plazo salta la Semana Santa, que es el caso que motivó todo esto", () => {
  const fest = f.conjuntoDeFestivos(2026, 2026);
  // Un accidente el miércoles 1 de abril de 2026. Jueves y Viernes Santo son
  // festivos, sábado y domingo no son hábiles: el plazo vence el MARTES 7.
  //
  // En días corridos el sistema habría dicho «vence el 3 de abril» —Viernes
  // Santo— y habría marcado como vencido un reporte hecho el lunes, que estaba
  // en plazo. Eso es un plazo legal afirmado en falso.
  assert.equal(f.sumarHabiles("2026-04-01", 2, fest), "2026-04-07");
});

test("un decreto agrega un festivo y el plazo se corre; una exclusión lo devuelve", () => {
  // El cálculo es el piso y no el techo: esto es la razón de que la tabla de
  // excepciones exista.
  const base = f.conjuntoDeFestivos(2026, 2026);
  assert.equal(f.sumarHabiles("2026-02-11", 2, base), "2026-02-13");

  const conDecreto = f.conjuntoDeFestivos(2026, 2026,
    [{ fecha: "2026-02-13", nombre: "Día inventado por decreto", fuente: "DECRETO" }]);
  assert.equal(f.sumarHabiles("2026-02-11", 2, conDecreto), "2026-02-16");

  // Y al revés: quitar uno que el cálculo puso.
  const sinReyes = f.conjuntoDeFestivos(2026, 2026,
    [{ fecha: "2026-01-12", nombre: "Reyes", fuente: "EXCLUIDO" }]);
  assert.equal(sinReyes.has("2026-01-12"), false);
});

test("sumarHabiles no se cuelga si el conjunto de festivos viniera mal", () => {
  // Si todos los días fueran festivos, un bucle sin guarda colgaría la
  // petición. Devolver null es peor que una fecha y mucho mejor que un
  // servidor trabado.
  const todos = new Set();
  for (let i = 0; i < 500; i++) {
    const d = new Date(Date.UTC(2026, 0, 1 + i));
    todos.add(d.toISOString().slice(0, 10));
  }
  assert.equal(f.sumarHabiles("2026-01-01", 2, todos), null);
});

test("habilesEntre cuenta hábiles, no corridos", () => {
  const fest = f.conjuntoDeFestivos(2026, 2026);
  // Del miércoles 1 al martes 7 de abril hay 6 días corridos y 2 hábiles.
  assert.equal(f.habilesEntre("2026-04-01", "2026-04-07", fest), 2);
  // Hacia atrás no cuenta: lo dice devolviendo null, no un número negativo que
  // alguien tomaría por bueno.
  assert.equal(f.habilesEntre("2026-04-07", "2026-04-01", fest), null);
});

// ─── El servicio, con la base de datos ──────────────────────────────────────

const db = require("../db/database");
const cal = require("../services/calendario");

test("el servicio aplica las excepciones de la base y las invalida al escribir", () => {
  const anio = new Date().getUTCFullYear() + 1;
  const dia = `${anio}-02-17`;  // un día cualquiera, no festivo por cálculo
  assert.equal(cal.festivos().has(dia), false,
    "el día elegido para la prueba no debía ser festivo por cálculo");

  db.prepare(`INSERT INTO cal_holiday_exceptions
    (holiday_date, name, kind, source) VALUES (?,?,?,?)`)
    .run(dia, "Día de prueba", "DECRETO", "Decreto de prueba 0 de 0000");
  // Sin invalidar, el servicio seguiría con el conjunto viejo. Que esto haga
  // falta es deliberado: el conjunto se calcula una vez y no en cada petición.
  cal.invalidar();
  assert.equal(cal.festivos().has(dia), true,
    "la excepción cargada en la base tiene que entrar al conjunto");
  assert.equal(cal.esHabil(dia), false);

  const enCalendario = cal.calendarioDe(anio).find(d => d.fecha === dia);
  assert.equal(enCalendario.tipo, "DECRETO");
  assert.equal(enCalendario.fuente, "Decreto de prueba 0 de 0000",
    "el calendario tiene que decir de dónde salió el día");

  db.prepare(`DELETE FROM cal_holiday_exceptions WHERE holiday_date = ?`).run(dia);
  cal.invalidar();
  assert.equal(cal.festivos().has(dia), false);
});

// ─── Por HTTP ───────────────────────────────────────────────────────────────

let seq = 0;
function usuario(nombre, rol) {
  const glv = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, glv)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DIRECCION = usuario("cal_dir", "SUPER_ADMIN");
const OPERARIO  = usuario("cal_oper", "OPERADOR");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/calendario", require("../routes/calendario"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("cualquier usuario autenticado puede leer el calendario", async () => {
  // A propósito sin nivel: un festivo no es un dato reservado, y si hubiera que
  // tener nivel para consultarlo, quien no lo tenga contaría los días de
  // memoria. Eso es exactamente lo que este módulo viene a evitar.
  const r = await call("GET", "/calendario/festivos?anio=2026", OPERARIO);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 18);
  assert.ok(r.body.festivos.some(d => d.fecha === "2026-11-16"));
  assert.match(r.body.regla, /Ley 51 de 1983/);
});

test("el año fuera de rango se rechaza diciendo por qué", async () => {
  const r = await call("GET", "/calendario/festivos?anio=1800", OPERARIO);
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "ANIO_FUERA_DE_RANGO");
  // El detalle tiene que llegar como texto, no deshecho en letras numeradas:
  // `bad` recibe un objeto y pasarle una cadena suelta produce
  // {"0":"u","1":"n",...}. Me pasó al escribir esta ruta.
  assert.equal(typeof r.body.detail, "string");
  assert.match(r.body.detail, /1984/);
});

test("el plazo en días hábiles se consulta por HTTP", async () => {
  const r = await call("GET", "/calendario/habil?dia=2026-04-01&mas=2", OPERARIO);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.habil, true);
  assert.equal(r.body.vence_el, "2026-04-07");
});

test("un operario no puede cargar una excepción", async () => {
  // Agregar un festivo mueve TODOS los plazos legales que el sistema calcula.
  const r = await call("POST", "/calendario/excepciones", OPERARIO, {
    holiday_date: "2027-03-01", name: "Día inventado", kind: "DECRETO",
    source: "Decreto 1 de 2027" });
  assert.ok(r.status === 403 || r.status === 401, `dio ${r.status}`);
});

test("la excepción sin fuente se rechaza", async () => {
  const r = await call("POST", "/calendario/excepciones", DIRECCION, {
    holiday_date: "2027-03-01", name: "Día sin norma", kind: "DECRETO" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "FUENTE_REQUERIDA");
});

test("dirección carga una excepción, el plazo se corre y se puede quitar", async () => {
  const r = await call("POST", "/calendario/excepciones", DIRECCION, {
    holiday_date: "2027-03-04", name: "Día de prueba por decreto",
    kind: "DECRETO", source: "Decreto 1234 de 2027" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  // 2027-03-04 es jueves. Dos hábiles desde el miércoles 3 caerían el viernes
  // 5; con el jueves festivo, caen el lunes 8.
  const plazo = await call("GET", "/calendario/habil?dia=2027-03-03&mas=2", OPERARIO);
  assert.equal(plazo.body.vence_el, "2027-03-08",
    "la excepción cargada por HTTP tiene que afectar el cálculo sin reiniciar");

  const lista = await call("GET", "/calendario/excepciones", OPERARIO);
  assert.ok(lista.body.excepciones.some(e => e.holiday_date === "2027-03-04" &&
    e.source === "Decreto 1234 de 2027"));

  const baja = await call("DELETE", `/calendario/excepciones/${r.body.id}`, DIRECCION);
  assert.equal(baja.status, 200);
  const despues = await call("GET", "/calendario/habil?dia=2027-03-03&mas=2", OPERARIO);
  assert.equal(despues.body.vence_el, "2027-03-05");
});

test("excluir un día que no era festivo se rechaza en vez de guardar una fila inútil", async () => {
  const r = await call("POST", "/calendario/excepciones", DIRECCION, {
    holiday_date: "2027-03-10", name: "No era festivo", kind: "EXCLUIDO",
    source: "Decreto 9 de 2027" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "NO_ERA_FESTIVO");
});
