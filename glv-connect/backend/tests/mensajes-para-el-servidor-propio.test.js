"use strict";
// GOS-261 · Los avisos al operador dejan de mandar al sitio equivocado.
//
// EL DEFECTO, del expediente de migración (7.8)
//
// Veintidós mensajes del sistema decían qué hacer «en las variables de entorno
// de Railway» o «cree un Volumen de Railway». El sistema se va a un servidor
// propio, así que esas instrucciones son FALSAS: en un servidor Linux no hay
// ningún panel donde crear un volumen, hay un disco que se monta.
//
// Un aviso que manda a quien instala al sitio equivocado es peor que no tener
// aviso: el aviso se obedece. Y el peor de todos es el de `/data`, porque lo que
// está en juego es que **cada despliegue borra la base de datos** si ese
// directorio no persiste.
//
// LO QUE ESTA PRUEBA FIJA
//
// Que ningún mensaje que se le muestre a quien administra nombre una plataforma
// concreta, y que el de `/data` siga diciendo QUÉ hace falta. El cómo se deja a
// quien administre: es quien sabe si eso es un volumen, una partición o un
// montaje de red.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");

// Los archivos que le hablan a quien administra el servidor. Las pruebas y los
// documentos quedan fuera a propósito: ahí nombrar la plataforma anterior es
// historia, y la historia no se reescribe.
const CARPETAS = ["", "db", "routes", "services", "middleware", "utils", "storage", "ai"];

function fuentes() {
  const salida = [];
  for (const c of CARPETAS) {
    const dir = path.join(RAIZ, c);
    let entradas;
    try { entradas = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entradas) {
      if (!e.isFile() || !e.name.endsWith(".js")) continue;
      salida.push({ rel: path.join(c, e.name), texto: fs.readFileSync(path.join(dir, e.name), "utf8") });
    }
  }
  return salida;
}

test("ningún mensaje que INSTRUYE al operador nombra la plataforma anterior", () => {
  // MI PRIMERA VERSIÓN DE ESTA PRUEBA MARCÓ UNA LÍNEA QUE ESTÁ BIEN.
  //
  // Buscaba la palabra en cualquier `console.*` y señaló esta:
  //
  //   console.log("[CORS] auto-allowed in dev: localhost, 127.0.0.1, *.up.railway.app");
  //
  // Esa línea no manda a nadie a ninguna parte: DESCRIBE qué orígenes se
  // permiten en desarrollo, y uno de ellos de verdad es ése —está en
  // `utils/corsOrigin.js` y hay pruebas que lo afirman—. Nombrar la plataforma
  // ahí es decir la verdad.
  //
  // La distinción que importa es otra: el problema son los mensajes que
  // INSTRUYEN —«ponga esto allá», «cree aquello»— porque esos se obedecen. Un
  // detector que marca una afirmación verdadera enseña a ignorar al detector,
  // que es el peor resultado posible.
  const INSTRUYE = /\b(ACTION|ACTION REQUIRED|Set |Create |Fix |Replace |mount |variables)\b/;
  const malos = [];
  for (const { rel, texto } of fuentes()) {
    texto.split("\n").forEach((linea, i) => {
      if (!/console\.(log|warn|error)/.test(linea)) return;
      if (!/Railway/i.test(linea)) return;
      if (!INSTRUYE.test(linea)) return;
      malos.push(`${rel}:${i + 1}  ${linea.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(malos, [],
    "estos mensajes le dicen a quien instala que vaya a una plataforma que no " +
    "es la suya:\n" + malos.join("\n"));
});

test("el aviso del directorio de datos dice QUÉ hace falta, sin decir dónde hacerlo", () => {
  // Es el aviso que más cuesta si se ignora: sin un disco persistente en
  // `/data`, cada despliegue borra la base.
  const texto = fs.readFileSync(path.join(RAIZ, "db", "database.js"), "utf8");
  const aviso = texto.split("\n").find(l =>
    /console\.warn/.test(l) && /ACTION REQUIRED/.test(l) && /\/data/.test(l));
  assert.ok(aviso, "desapareció el aviso del directorio de datos");

  assert.match(aviso, /persistent|persista|persistente/i,
    "el aviso tiene que decir que el directorio debe PERSISTIR, que es el requisito");
  assert.ok(!/Railway/i.test(aviso),
    "el aviso sigue nombrando la plataforma anterior");
});

test("el mensaje del puerto dice el valor por omisión que de verdad usa", () => {
  // Decía «defaulting to 3001» y el valor real es 8080, tres líneas más arriba.
  // Es lo primero que se lee cuando el primer arranque no responde, así que un
  // mensaje que miente sobre el puerto manda a buscar al lugar equivocado.
  const texto = fs.readFileSync(path.join(RAIZ, "server.js"), "utf8");
  const defecto = texto.match(/const PORT = process\.env\.PORT \|\| (\d+)/);
  assert.ok(defecto, "no se encontró el valor por omisión del puerto");

  const mensaje = texto.split("\n").find(l => /PORT env:/.test(l));
  assert.ok(mensaje, "desapareció el mensaje del puerto");
  assert.ok(mensaje.includes(defecto[1]),
    `el mensaje anuncia un puerto distinto del que usa (${defecto[1]}): ${mensaje.trim()}`);
});

// ─── La purga del limitador, que dependía del azar ──────────────────────────

test("el limitador purga por TIEMPO y no por azar", () => {
  // La limpieza corría con `Math.random() < 0.001`: una vez cada mil
  // peticiones EN PROMEDIO, y sin cota. Con el tráfico de una empresa —no de un
  // sitio público— puede no correr en horas, y el mapa guarda una entrada por
  // cada IP que haya pedido algo. Fuga de memoria lenta.
  //
  // Esto se mide por CONDUCTA, con una ventana corta, no leyendo el código: que
  // la purga esté escrita no dice que corra.
  const { rateLimit } = require("../middleware/rateLimiter");
  const limitar = rateLimit(40, 100);
  const res = { status: () => ({ json: () => {} }) };

  for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"]) {
    limitar({ ip }, res, () => {});
  }
  assert.equal(limitar.tamanoDelMapa(), 4, "no se registraron las cuatro IPs");

  // Pasada la ventana, la primera petición que llegue tiene que limpiar las
  // cuatro viejas y dejar solo la suya.
  return new Promise((listo) => {
    setTimeout(() => {
      limitar({ ip: "9.9.9.9" }, res, () => {});
      assert.equal(limitar.tamanoDelMapa(), 1,
        `quedaron ${limitar.tamanoDelMapa()} entradas: la purga no corrió, así que ` +
        `el mapa crece una entrada por IP y no se vacía nunca`);
      listo();
    }, 70);
  });
});

test("y la purga no borra lo que todavía cuenta", () => {
  // La otra mitad. Una purga que limpie de más deja de limitar: borraría las
  // marcas dentro de la ventana y el tope no se alcanzaría nunca.
  const { rateLimit } = require("../middleware/rateLimiter");
  const limitar = rateLimit(60_000, 2);
  const res = { status: () => ({ json: () => ({}) }) };

  let pasaron = 0;
  for (let i = 0; i < 5; i++) limitar({ ip: "7.7.7.7" }, res, () => { pasaron++; });
  assert.equal(pasaron, 2,
    `pasaron ${pasaron} de 5 con un tope de 2: la purga está borrando marcas ` +
    `que todavía están dentro de la ventana`);
});
