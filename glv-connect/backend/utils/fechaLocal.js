"use strict";
// GOS-29 · La fecha de hoy donde está la operación, no donde está el servidor.
//
// EL DEFECTO QUE ESTO ARREGLA
//
// `new Date().toISOString().slice(0, 10)` da la fecha en UTC. El servidor
// corre en UTC y la operación está en Bogotá (UTC−5) y en Brasil (UTC−3), así
// que entre las 19:00 y la medianoche de Bogotá —cinco horas de cada día, que
// son horas de trabajo en un puerto— el servidor ya cree que es mañana.
//
// Reproducido por el auditor sobre la vigencia de una resolución de la DIAN
// vigente hasta el 31 de diciembre de 2026:
//
//   31-dic-2026 19:30 Bogotá  ->  RESOLUTION_EXPIRED
//                                 deja de facturar cuatro horas y media antes
//   31-dic-2025 19:30 Bogotá  ->  numera SETP1
//                                 un día ANTES de entrar en vigencia, que es
//                                 causal de rechazo de la DIAN
//
// Las dos direcciones son caras: la primera para la operación, la segunda para
// el cumplimiento.
//
// POR QUÉ ES CONFIGURABLE Y NO BOGOTÁ FIJO
//
// El dueño dijo que exportan la mayor parte desde Brasil y que el sistema lo
// van a usar funcionarios brasileños, puertos de Brasil y operadores navieros.
// Brasil no está en la misma hora que Colombia, así que fijar Bogotá sería
// trasladar el defecto a quien más va a usar el sistema.
//
// `GOS_TIMEZONE` fija la zona de la operación. Por omisión América/Bogotá,
// porque es donde está la DIAN, que es el único que exige una fecha legal.
//
// POR QUÉ SIN LIBRERÍA
//
// `Intl.DateTimeFormat` está en Node desde hace años y conoce las zonas, los
// cambios de horario de verano de Brasil incluidos. Una librería de fechas
// sería una dependencia más que mantener para resolver algo que la plataforma
// ya resuelve bien.
//
// El formato `en-CA` da exactamente AAAA-MM-DD, que es el mismo que usan las
// columnas de fecha de este sistema, así que la comparación de texto que ya
// hay por todo lado sigue sirviendo.

const ZONA_POR_OMISION = "America/Bogota";

function zonaDeOperacion() {
  return process.env.GOS_TIMEZONE || ZONA_POR_OMISION;
}

// Memoizado por zona: construir un `Intl.DateTimeFormat` no es gratis y esto
// se llama en cada reserva de consecutivo y en cada liquidación de almacenaje.
const formateadores = new Map();
function formateador(zona) {
  if (!formateadores.has(zona)) {
    formateadores.set(zona, new Intl.DateTimeFormat("en-CA", {
      timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit",
    }));
  }
  return formateadores.get(zona);
}

// AAAA-MM-DD en la zona de la operación.
function hoy(zona = zonaDeOperacion()) {
  try {
    return formateador(zona).format(new Date());
  } catch (e) {
    // Una zona mal escrita en la variable de entorno no puede tumbar la
    // facturación. Se avisa fuerte UNA vez y se sigue en la zona por omisión,
    // que es peor que la correcta y mucho mejor que UTC.
    if (!avisoZonaEmitido) {
      avisoZonaEmitido = true;
      console.error(`[fecha] GOS_TIMEZONE="${zona}" no es una zona horaria válida; ` +
                    `se usa ${ZONA_POR_OMISION}. Corríjala: las fechas legales ` +
                    `dependen de esto. (${e.message})`);
    }
    return formateador(ZONA_POR_OMISION).format(new Date());
  }
}
let avisoZonaEmitido = false;

// La fecha y la hora locales, para cuando hace falta el instante y no el día.
function ahora(zona = zonaDeOperacion()) {
  const d = new Date();
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const p = {};
  for (const { type, value } of f.formatToParts(d)) p[type] = value;
  // `hour` puede venir como "24" a medianoche en algunos entornos.
  const hora = p.hour === "24" ? "00" : p.hour;
  return `${p.year}-${p.month}-${p.day} ${hora}:${p.minute}:${p.second}`;
}

// Cuántos días calendario hay entre dos fechas AAAA-MM-DD, contando en la zona
// de la operación. Se usa para días de almacenaje y plazos de pago, donde un
// día de más o de menos es dinero.
//
// Se construye el mediodía UTC a propósito: cualquier hora cercana a la
// medianoche se desplazaría de día al cambiar de zona, y el mediodía está lo
// bastante lejos de los dos bordes en toda zona del continente.
function diasEntre(desde, hasta) {
  if (!desde || !hasta) return null;
  const a = Date.parse(`${String(desde).slice(0, 10)}T12:00:00Z`);
  const b = Date.parse(`${String(hasta).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

module.exports = { hoy, ahora, diasEntre, zonaDeOperacion, ZONA_POR_OMISION };
