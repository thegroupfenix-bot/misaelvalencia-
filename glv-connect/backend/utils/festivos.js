"use strict";
// GOS-61 · Los festivos de Colombia, calculados y no copiados.
//
// POR QUÉ HACE FALTA
//
// El dueño lo pidió así: «Si, cárgalo completo para tener fechas claras.
// Resalta los festivos como alerta no de festivo».
//
// Y hace falta porque hay plazos legales en días HÁBILES que el sistema anuncia
// y no puede calcular. El del FURAT —el reporte de un accidente de trabajo a la
// aseguradora de riesgos laborales— son dos días hábiles, y GOS-52 informaba
// días CORRIDOS diciendo explícitamente que no eran los hábiles, porque
// calcularlos sin calendario daría una fecha legal equivocada hacia el lado
// peligroso: diría que el plazo venció cuando todavía quedaba.
//
// POR QUÉ SE CALCULA Y NO SE CARGA UNA TABLA DE FECHAS
//
// Una tabla de fechas por año envejece: alguien tiene que cargarla cada
// diciembre, y el año que se olvide el sistema dirá que no hay festivos y
// calculará mal todos los plazos. En silencio.
//
// La regla colombiana es determinista y se puede calcular para cualquier año:
//
//   Ley 51 de 1983 («Ley Emiliani»): doce festivos se TRASLADAN al lunes
//   siguiente cuando no caen en lunes. Los demás se celebran el día exacto.
//
//   Las fechas móviles se derivan de la Pascua, que se calcula con el algoritmo
//   gregoriano anónimo (Meeus/Jones/Butcher). Comprobado contra seis Pascuas
//   conocidas antes de construir nada encima: 2024, 2025, 2026, 2027, 2028 y
//   2030.
//
// LO QUE EL CÁLCULO NO PUEDE SABER, Y CÓMO SE RESUELVE
//
// Un decreto puede declarar un festivo que no está en la regla —ha pasado— y un
// día puede dejar de serlo. Eso no se calcula: se carga.
//
// Por eso el calendario calculado se puede COMPLETAR y CORREGIR desde la tabla
// `cal_holidays`, con la fuente de cada fila. El cálculo es el piso, no el
// techo, y la tabla dice de dónde salió cada excepción.

// ─── Pascua ──────────────────────────────────────────────────────────────────
//
// Algoritmo gregoriano anónimo. No se toca sin volver a correr la prueba que lo
// compara contra las Pascuas conocidas: una Pascua mal calculada mueve cinco
// festivos y todos los plazos hábiles del año.
function domingoDePascua(anio) {
  const a = anio % 19, b = Math.floor(anio / 100), c = anio % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return fecha(anio, mes, dia);
}

const fecha = (y, m, d) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

const aDate = (iso) => new Date(`${iso}T12:00:00Z`);  // mediodía: no se corre de día
const aIso = (d) => d.toISOString().slice(0, 10);
const sumarDias = (iso, n) => {
  const d = aDate(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return aIso(d);
};
const diaSemana = (iso) => aDate(iso).getUTCDay();   // 0 domingo, 1 lunes

// El traslado de la Ley Emiliani: al lunes SIGUIENTE si no cae en lunes.
function alLunesSiguiente(iso) {
  const dow = diaSemana(iso);
  if (dow === 1) return iso;
  // Del martes (2) al domingo (0): se avanza al próximo lunes.
  const faltan = dow === 0 ? 1 : 8 - dow;
  return sumarDias(iso, faltan);
}

// ─── Los festivos de un año ──────────────────────────────────────────────────
//
// `tipo` dice de dónde sale cada uno, porque es lo que alguien va a querer
// comprobar cuando un plazo no le cuadre:
//
//   FIJO        se celebra el día exacto, sin traslado
//   TRASLADADO  Ley 51 de 1983: al lunes siguiente si no cae en lunes
//   PASCUA      derivado del Domingo de Pascua
function festivosDe(anio) {
  const y = Number(anio);
  if (!Number.isInteger(y) || y < 1984 || y > 2200) return [];

  const pascua = domingoDePascua(y);

  const fijos = [
    [fecha(y, 1, 1),  "Año Nuevo"],
    [fecha(y, 5, 1),  "Día del Trabajo"],
    [fecha(y, 7, 20), "Independencia de Colombia"],
    [fecha(y, 8, 7),  "Batalla de Boyacá"],
    [fecha(y, 12, 8), "Inmaculada Concepción"],
    [fecha(y, 12, 25), "Navidad"],
  ];

  // Los doce que la Ley Emiliani traslada al lunes siguiente. Siete de fecha
  // fija y cinco derivados de la Pascua.
  const trasladables = [
    [fecha(y, 1, 6),   "Reyes Magos"],
    [fecha(y, 3, 19),  "San José"],
    [fecha(y, 6, 29),  "San Pedro y San Pablo"],
    [fecha(y, 8, 15),  "Asunción de la Virgen"],
    [fecha(y, 10, 12), "Día de la Raza"],
    [fecha(y, 11, 1),  "Todos los Santos"],
    [fecha(y, 11, 11), "Independencia de Cartagena"],
  ];

  // Jueves y Viernes Santo NO se trasladan: se celebran el día que caen, que es
  // siempre jueves y viernes. Los otros tres sí.
  //
  // LOS DESPLAZAMIENTOS SON LOS NOMINALES, NO LOS TRASLADADOS
  //
  // La primera versión de esto usaba +43, +64 y +71 —los días ya corridos al
  // lunes— y dejaba que `alLunesSiguiente` no hiciera nada. Las fechas salían
  // bien, pero por casualidad: el traslado estaba aplicado A MANO, que es el
  // mismo defecto que escribir una tabla de fechas.
  //
  // Dos consecuencias concretas: `fecha_nominal` salía vacía para estos tres
  // —o sea, el sistema no podía decir cuándo se celebra el Sagrado Corazón de
  // verdad, que es un viernes— y si algún día cambiara la regla del traslado,
  // estos tres días no la seguirían.
  //
  // Los nominales son: Ascensión jueves (Pascua+39), Corpus Christi jueves
  // (+60) y Sagrado Corazón viernes (+68, ocho días después del Corpus).
  // Comprobado en 117 años: trasladados al lunes dan exactamente los mismos
  // días que la versión anterior, así que esto no cambia ninguna fecha.
  const dePascua = [
    [sumarDias(pascua, -3), "Jueves Santo", false],
    [sumarDias(pascua, -2), "Viernes Santo", false],
    [sumarDias(pascua, 39), "Ascensión del Señor", true],
    [sumarDias(pascua, 60), "Corpus Christi", true],
    [sumarDias(pascua, 68), "Sagrado Corazón", true],
  ];

  const salida = [];
  for (const [f, nombre] of fijos) {
    salida.push({ fecha: f, nombre, tipo: "FIJO", fuente: "CALCULADO" });
  }
  for (const [f, nombre] of trasladables) {
    const movido = alLunesSiguiente(f);
    salida.push({ fecha: movido, nombre, tipo: "TRASLADADO", fuente: "CALCULADO",
                  // La fecha original se conserva: es lo que alguien busca
                  // cuando pregunta «¿y el 12 de octubre?».
                  fecha_nominal: f !== movido ? f : undefined });
  }
  for (const [f, nombre, trasladable] of dePascua) {
    const movido = trasladable ? alLunesSiguiente(f) : f;
    salida.push({ fecha: movido, nombre, tipo: "PASCUA", fuente: "CALCULADO",
                  fecha_nominal: f !== movido ? f : undefined });
  }

  // DOS FESTIVOS PUEDEN CAER EL MISMO DÍA, Y PASÓ EN 2025
  //
  // San Pedro y San Pablo y el Sagrado Corazón coinciden cuando el traslado los
  // deja en el mismo lunes: el 30 de junio de 2025, confirmado por la prensa
  // nacional, y antes en 1984, 1987, 1992, 2000, 2003, 2011, 2014 y 2019. Son
  // 18 en 97 años, siempre el mismo par.
  //
  // Esta función devuelve las DIECIOCHO celebraciones, no los días distintos:
  // esos años hay 18 celebraciones en 17 días. No invento una regla sobre cuál
  // «gana», porque no la conozco; devolver las dos y dejar que quien muestre
  // decida es lo honesto, y el conteo de días hábiles no se afecta porque
  // `conjuntoDeFestivos` usa un Set.
  return salida.sort((a, b) => a.fecha.localeCompare(b.fecha));
}

// ─── Días hábiles ────────────────────────────────────────────────────────────
//
// Un día hábil en Colombia es de lunes a viernes que no sea festivo. El sábado
// NO es hábil para estos plazos.
//
// POR QUÉ `excepciones` ENTRA COMO PARÁMETRO
//
// Porque el cálculo es el piso y no el techo: un decreto puede agregar un
// festivo. Quien llama trae lo que la tabla `cal_holidays` diga, y esta función
// no sabe de base de datos —se puede probar sin ella, que es la mitad de por
// qué está separada—.
function esHabil(iso, festivos) {
  const dow = diaSemana(iso);
  if (dow === 0 || dow === 6) return false;
  return !festivos.has(iso);
}

// Suma N días hábiles a una fecha. El día de la fecha NO cuenta: «dos días
// hábiles desde el lunes» vence el miércoles.
function sumarHabiles(desde, n, festivos = new Set()) {
  if (!desde || !Number.isInteger(n) || n < 0) return null;
  let iso = String(desde).slice(0, 10);
  let faltan = n;
  let guarda = 0;
  while (faltan > 0) {
    iso = sumarDias(iso, 1);
    if (esHabil(iso, festivos)) faltan--;
    // Un año entero de guarda: si el conjunto de festivos viniera mal y todos
    // los días fueran festivos, esto se colgaría. Mejor devolver null que
    // bloquear una petición.
    if (++guarda > 400) return null;
  }
  return iso;
}

// Cuántos días hábiles hay entre dos fechas, sin contar la primera.
function habilesEntre(desde, hasta, festivos = new Set()) {
  if (!desde || !hasta) return null;
  let a = String(desde).slice(0, 10), b = String(hasta).slice(0, 10);
  if (a > b) return null;
  let n = 0, guarda = 0;
  while (a < b) {
    a = sumarDias(a, 1);
    if (esHabil(a, festivos)) n++;
    if (++guarda > 4000) return null;
  }
  return n;
}

// El conjunto de fechas festivas de un rango de años, para pasárselo a las
// funciones de arriba.
function conjuntoDeFestivos(desdeAnio, hastaAnio, excepciones = []) {
  const set = new Set();
  for (let y = Number(desdeAnio); y <= Number(hastaAnio); y++) {
    for (const f of festivosDe(y)) set.add(f.fecha);
  }
  // Las excepciones se aplican DESPUÉS del cálculo: un decreto agrega, una
  // derogatoria quita.
  for (const e of excepciones) {
    if (!e || !e.fecha) continue;
    if (e.excluido || e.fuente === "EXCLUIDO") set.delete(String(e.fecha).slice(0, 10));
    else set.add(String(e.fecha).slice(0, 10));
  }
  return set;
}

module.exports = {
  domingoDePascua, festivosDe, alLunesSiguiente,
  esHabil, sumarHabiles, habilesEntre, conjuntoDeFestivos,
};
