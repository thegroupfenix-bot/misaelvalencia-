"use strict";
// GOS-61 · El calendario que usa el resto del sistema.
//
// `utils/festivos.js` calcula la regla y no sabe de base de datos —se puede
// probar sin ella—. Este archivo es el que pega las dos mitades: el cálculo más
// las excepciones de `cal_holiday_exceptions`, y es el ÚNICO lugar desde el que
// se piden días hábiles.
//
// POR QUÉ UN SOLO LUGAR
//
// Este repositorio ya pagó la lección: una condición de vigencia correcta
// escrita a mano en siete lugares, corregida en uno. Un plazo legal calculado a
// mano en cada módulo acabaría igual, y la diferencia se vería en una fecha de
// vencimiento ante un inspector.

const db = require("../db/database");
const f = require("../utils/festivos");
const consecutivo = require("./consecutivo");

// El conjunto de fechas es caro de rearmar en cada petición —cinco años son
// noventa festivos calculados— y cambia solo cuando alguien carga una
// excepción. Se guarda en memoria y se invalida al escribir.
let cache = null;

function invalidar() { cache = null; }

function excepciones() {
  try {
    return db.prepare(
      `SELECT holiday_date AS fecha, name AS nombre, kind, source
         FROM cal_holiday_exceptions WHERE country = 'CO'`).all()
      .map(e => ({ ...e, excluido: e.kind === "EXCLUIDO" }));
  } catch {
    // La tabla puede no existir todavía en una base vieja. El cálculo es el
    // piso: sin excepciones el calendario sigue siendo correcto para la regla,
    // que es muchísimo mejor que quedarse sin festivos.
    return [];
  }
}

// La ventana: el año pasado y los cuatro siguientes. Un plazo se cuenta hacia
// adelante desde un hecho reciente, y un informe mira hacia atrás un año.
function ventana() {
  // GOS-64 · El año del día de la operación. Acá el efecto sería menor —la
  // ventana abarca cinco años— pero dejarlo en el reloj del proceso mantendría
  // viva la forma que costó este commit, y un detector permanente la señalaría.
  const y = consecutivo.anioDeLaSerie();
  return [y - 1, y + 4];
}

// El conjunto de fechas festivas, para `sumarHabiles` y `habilesEntre`.
function festivos() {
  if (cache) return cache;
  const [desde, hasta] = ventana();
  cache = f.conjuntoDeFestivos(desde, hasta, excepciones());
  return cache;
}

// ─── Lo que llaman los módulos ───────────────────────────────────────────────

// Suma N días hábiles. El día de la fecha no cuenta: dos días hábiles desde el
// lunes vencen el miércoles.
function sumarHabiles(desde, n) { return f.sumarHabiles(desde, n, festivos()); }

function habilesEntre(desde, hasta) { return f.habilesEntre(desde, hasta, festivos()); }

function esHabil(iso) { return f.esHabil(String(iso).slice(0, 10), festivos()); }

// El calendario de un año, con las excepciones aplicadas y DICIENDO de dónde
// sale cada día. El dueño pidió resaltar los festivos como alerta, y para eso
// la pantalla necesita la lista, no solo poder preguntar día por día.
function calendarioDe(anio) {
  const y = Number(anio);
  const calculados = f.festivosDe(y);
  const exc = excepciones().filter(e => String(e.fecha).slice(0, 4) === String(y));

  // CUIDADO CON EL MAP: dos festivos pueden caer el mismo día
  //
  // San Pedro y San Pablo y el Sagrado Corazón coinciden cuando el traslado los
  // deja en el mismo lunes —el 30 de junio de 2025, entre otros—. Un
  // `new Map(lista.map(d => [d.fecha, d]))` se queda con el último y PIERDE el
  // otro nombre sin avisar. Lo tuve escrito así y lo habría perdido justo el
  // año pasado.
  //
  // Se juntan los nombres en vez de descartar uno: el día es uno solo, y las
  // dos celebraciones son ciertas.
  const porFecha = new Map();
  for (const d of calculados) {
    const previo = porFecha.get(d.fecha);
    if (!previo) { porFecha.set(d.fecha, d); continue; }
    porFecha.set(d.fecha, { ...previo, nombre: `${previo.nombre} y ${d.nombre}`,
                            coincidencia: true });
  }
  for (const e of exc) {
    const fe = String(e.fecha).slice(0, 10);
    if (e.excluido) porFecha.delete(fe);
    else porFecha.set(fe, { fecha: fe, nombre: e.nombre, tipo: "DECRETO",
                            fuente: e.source });
  }
  return [...porFecha.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
}

module.exports = {
  sumarHabiles, habilesEntre, esHabil, calendarioDe, festivos, invalidar,
};
