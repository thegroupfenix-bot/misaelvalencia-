"use strict";
// GOS-61 · Quien PROMETE días hábiles tiene que usar el calendario.
//
// EL DEFECTO QUE ESTO IMPIDE QUE VUELVA
//
// GOS-52 dejó en `services/occupationalSafety.js` un mensaje que decía «el
// reporte vence en 2 días hábiles» y a su lado un conteo de días CORRIDOS, con
// una nota que avisaba de su propia imprecisión. Era honesto, pero el efecto
// práctico era que el sistema afirmaba un plazo legal que no sabía calcular.
//
// Ahora el calendario existe. El riesgo nuevo es el inverso y es peor: que
// alguien escriba «tres días hábiles» en un mensaje y lo calcule con
// `fecha.diasEntre` o con una multiplicación por 86400000, porque es más corto
// que importar el calendario. Eso no avisa de nada: da una fecha con pinta de
// correcta.
//
// Un plazo en días hábiles mal calculado mueve una fecha legal. En Semana Santa
// se corre cuatro días.
//
// CÓMO SE COMPRUEBA QUE ESTE DETECTOR SIRVE
//
// Una lista vacía es también lo que devuelve un detector roto, y en este
// repositorio ya hubo dos de esos. Así que antes de afirmar que no hay
// infracciones, este archivo comprueba que el barrido RECONOCE el defecto
// —contra un texto fabricado— y que VE los archivos que sí cumplen.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");

// Los dos archivos que SON el calendario. Hablan de días hábiles por oficio.
const EL_CALENDARIO = ["utils/festivos.js", "services/calendario.js"];

// EL PASO QUE SE ME HA OLVIDADO CINCO VECES EN ESTE REPOSITORIO
//
// Los archivos de este proyecto CITAN el patrón viejo en los comentarios para
// explicar el defecto que se corrigió. Un detector que no quita los comentarios
// se lee a sí mismo y a su propia documentación, y falla señalando la
// explicación de lo que ya está arreglado.
function sinComentarios(texto) {
  return texto
    .replace(/\/\*[\s\S]*?\*\//g, "")          // bloque
    .split("\n")
    .filter(l => !/^\s*(\/\/|\*)/.test(l))     // línea y continuación de bloque
    .join("\n");
}

function archivos() {
  const salida = [];
  for (const dir of ["routes", "services", "utils", "db/schema"]) {
    const d = path.join(RAIZ, dir);
    if (!fs.existsSync(d)) continue;
    for (const e of fs.readdirSync(d)) {
      if (!e.endsWith(".js")) continue;
      salida.push({ rel: `${dir}/${e}`, texto: fs.readFileSync(path.join(d, e), "utf8") });
    }
  }
  return salida;
}

// Promete días hábiles en un texto que llega al usuario: dentro de una cadena o
// de una plantilla, no en un comentario.
const PROMESA = /["'`][^"'`]{0,200}d[íi]as?\s+h[áa]biles/i;

// Y hace cuentas de fechas a mano. Esta segunda mitad es la que separa el
// defecto de un falso positivo, y la aprendí al escribir el detector:
//
// `utils/email.js` dice «nuestro equipo revisará su expediente en 3–7 días
// hábiles». Eso es un COMPROMISO DE SERVICIO, no un plazo con vencimiento: no
// hay ninguna fecha que calcular y exigirle el calendario sería ruido. Un
// detector que grita donde no hay defecto se aprende a ignorar, y entonces deja
// de servir para donde sí lo hay.
//
// El defecto es prometer días hábiles Y producir una fecha o un conteo con
// aritmética de días corridos. Eso fue exactamente GOS-52.
const CUENTA_A_MANO = /\b(diasEntre|sumarDias|setDate|setUTCDate)\b|86400000/;

function usaElCalendario(codigo) {
  // Vale por cualquiera de sus dos puertas: el servicio —que es la que debe
  // usarse— o la utilidad directa, para las pruebas y para quien ya traiga el
  // conjunto de festivos. El `require` puede ser relativo de tres formas según
  // la carpeta, y escribirlas a mano una por una es cómo se desincroniza un
  // detector: se acepta cualquier prefijo relativo.
  return /require\(["'][.\/]*(services\/)?calendario["']\)/.test(codigo)
      || /require\(["'][.\/]*(utils\/)?festivos["']\)/.test(codigo)
      || /\.(sumarHabiles|habilesEntre|esHabil)\s*\(/.test(codigo);
}

function infractores() {
  const malos = [];
  for (const { rel, texto } of archivos()) {
    if (EL_CALENDARIO.includes(rel)) continue;
    const codigo = sinComentarios(texto);
    if (!PROMESA.test(codigo)) continue;
    if (!CUENTA_A_MANO.test(codigo)) continue;
    if (!usaElCalendario(codigo)) malos.push(rel);
  }
  return malos;
}

test("el barrido ve los archivos del proyecto", () => {
  // Si esto da pocos archivos, el barrido dejó de encontrar las carpetas y
  // todo lo demás pasaría sin medir nada.
  const n = archivos().length;
  assert.ok(n > 60, `el barrido solo vio ${n} archivos del backend`);
});

test("el detector reconoce la promesa en código y la ignora en un comentario", () => {
  // La parte que importa de un detector: que distinga el defecto de su propia
  // explicación. Me ha fallado cinco veces en este repositorio por no hacerlo.
  const conDefecto = `const m = "vence en 3 días hábiles";`;
  assert.ok(PROMESA.test(sinComentarios(conDefecto)),
    "el detector tiene que ver una promesa escrita en una cadena");

  const soloComentario = `// el plazo son dos días hábiles, ver GOS-61\nconst x = 1;`;
  assert.ok(!PROMESA.test(sinComentarios(soloComentario)),
    "una mención en un comentario no es una promesa al usuario");

  const enBloque = `/* dos días hábiles */\nconst y = 2;`;
  assert.ok(!PROMESA.test(sinComentarios(enBloque)));
});

test("el detector reconoce el defecto histórico de GOS-52", () => {
  // EL CASO QUE ESTE DETECTOR EXISTE PARA CAZAR, TAL COMO ESTABA ESCRITO
  //
  // Así se veía `furatPendientes` antes de GOS-61: prometía un plazo en días
  // hábiles y lo contaba con `diasEntre`, que son días corridos. Si el detector
  // no reconoce esto, no sirve para nada.
  const comoEstaba = `
    const salida = {
      dias_corridos: fecha.diasEntre(i.occurred_at, hoy),
      nota: "El plazo legal son dos días HÁBILES: para calcularlo exacto hace " +
            "falta el calendario de festivos.",
    };`;
  const codigo = sinComentarios(comoEstaba);
  assert.ok(PROMESA.test(codigo), "tiene que ver la promesa");
  assert.ok(CUENTA_A_MANO.test(codigo), "tiene que ver la cuenta a mano");
  assert.ok(!usaElCalendario(codigo), "y que no usa el calendario");
});

test("el detector NO grita donde no hay nada que calcular", () => {
  // El compromiso de servicio de `utils/email.js`. No hay fecha que calcular:
  // exigirle el calendario sería un aviso que sale siempre.
  const compromiso = `"Nuestro equipo revisará su expediente en 3–7 días hábiles."`;
  assert.ok(PROMESA.test(compromiso));
  assert.ok(!CUENTA_A_MANO.test(compromiso),
    "una promesa sin aritmética de fechas no es un plazo mal calculado");
});

test("el detector ve que los dos archivos corregidos sí usan el calendario", () => {
  // Dos archivos que PROMETEN días hábiles, hacen cuentas y los calculan bien.
  // Si el detector no los reconociera como correctos, la prueba de abajo
  // fallaría siempre y se acabaría quitando.
  for (const rel of ["services/occupationalSafety.js", "routes/sst.js"]) {
    const codigo = sinComentarios(fs.readFileSync(path.join(RAIZ, rel), "utf8"));
    assert.ok(PROMESA.test(codigo),
      `${rel} tiene que prometer días hábiles en un mensaje: si dejó de hacerlo, ` +
      `esta prueba perdió su caso de control y hay que buscarle otro`);
    assert.ok(usaElCalendario(codigo),
      `${rel} promete días hábiles y tiene que usar el calendario`);
  }
});

test("nadie promete días hábiles sin usar el calendario", () => {
  const malos = infractores();
  assert.deepEqual(malos, [],
    `estos archivos le prometen al usuario un plazo en días HÁBILES y no usan ` +
    `el calendario de festivos, así que lo están contando a mano:\n  ` +
    malos.join("\n  ") + `\n\n` +
    `Un plazo en días hábiles calculado con días corridos da una fecha legal ` +
    `equivocada —y en Semana Santa se corre cuatro días—. Use ` +
    `services/calendario.js: sumarHabiles(desde, n).`);
});

test("el calendario de festivos no se copia a mano en ninguna otra parte", () => {
  // La lección que este repositorio ya pagó: una condición de vigencia correcta
  // escrita a mano en SIETE lugares, corregida en uno. Si alguien pega una
  // lista de festivos en otro archivo, se separa del cálculo en el primer
  // decreto.
  const nombres = ["Reyes Magos", "San Pedro y San Pablo", "Corpus Christi",
                   "Sagrado Corazón", "Independencia de Cartagena"];
  const malos = [];
  for (const { rel, texto } of archivos()) {
    if (EL_CALENDARIO.includes(rel)) continue;
    const codigo = sinComentarios(texto);
    // Dos o más nombres de festivo juntos no es una mención: es una tabla.
    if (nombres.filter(n => codigo.includes(n)).length >= 2) malos.push(rel);
  }
  assert.deepEqual(malos, [],
    `estos archivos tienen una lista de festivos escrita a mano: ${malos.join(", ")}. ` +
    `El calendario se calcula en utils/festivos.js y las excepciones se cargan ` +
    `en cal_holiday_exceptions.`);
});
