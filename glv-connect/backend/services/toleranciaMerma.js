"use strict";
// GOS-507 · CONSULTAR LA TOLERANCIA DE MERMA DE UNA ETAPA
//
// El dueño contestó la P70 con el marco legal, no con un número, y eso es lo
// correcto: la tolerancia depende de la etapa. Este servicio la entrega junto
// con SU FUNDAMENTO, que es la parte que antes vivía en la cabeza de alguien.
//
// LA REGLA QUE GOBIERNA TODO ESTE ARCHIVO: cuando no hay porcentaje, se DICE
// que no lo hay y POR QUÉ. Nunca se devuelve un número de relleno.
//
// Un cero significaría «no se admite ninguna diferencia», que es falso y
// bloquearía cada acta. Un valor «típico» inventado dejaría pasar diferencias
// que nadie autorizó: en 30.000 toneladas de urea, medio punto son 150
// toneladas. El nulo explicado es la única respuesta honesta de las tres.

const db = require("../db/database");

const ETAPAS = ["PUERTO_ADUANA", "TERRESTRE", "ENSACADO"];

// ─── GOS-507b · QUÉ ETAPA LE CORRESPONDE A CADA LUGAR DE RECIBO ────────────
//
// Esto lo encontró una prueba, y era un defecto caro. La primera versión
// aplicaba la tolerancia de PUERTO --el 5 % de la DIAN-- a TODA recepción,
// incluidas las de camión. En un despacho de 30.000 kg eso habría dejado
// pasar 1.500 kg como «dentro de tolerancia» cuando en tierra lo que se
// pacta es entre 0,2 % y 0,5 %: hasta 1.350 kg de pérdida aceptada en
// silencio por mirar la norma equivocada.
//
// La correspondencia es factual, no comercial: PUERTO es descargue de buque
// y por tanto control aduanero; los otros tres son llegada por carretera y
// por tanto transporte terrestre. Si algún lugar debiera ir a otra norma, se
// cambia acá y en un solo sitio.
const ETAPA_POR_LUGAR = {
  PUERTO: "PUERTO_ADUANA",
  TRANSPORTE: "TERRESTRE",
  BODEGA_CLIENTE: "TERRESTRE",
  BODEGA_PROPIA: "TERRESTRE",
};

function etapaDeLugar(lugar) {
  return ETAPA_POR_LUGAR[String(lugar || "").toUpperCase()] || null;
}

// El porcentaje que le toca a un lugar de recibo, o nulo. Nulo cuando el
// lugar no se reconoce y cuando su etapa no tiene porcentaje cargado: en los
// dos casos lo correcto es no comparar, no comparar contra algo inventado.
function pctDeLugar(lugar) {
  const e = etapaDeLugar(lugar);
  return e ? pctDe(e) : null;
}

function de(etapa) {
  const e = String(etapa || "").toUpperCase();
  if (!ETAPAS.includes(e)) {
    return { ok: false, error: "ETAPA_DESCONOCIDA", etapas: ETAPAS,
             detail: `«${etapa}» no es una etapa del control de mermas. Son ` +
                     `tres y cada una tiene su propia norma: el descargue de ` +
                     `buque, el trayecto terrestre y el ensacado.` };
  }
  const t = db.prepare("SELECT * FROM tolerancias_merma WHERE etapa = ?").get(e);
  if (!t) return { ok: false, error: "ETAPA_NO_CARGADA", etapa: e };

  if (t.pct === null) {
    // No es «sin control»: es el sistema diciendo qué le falta y por qué.
    return {
      ok: true, etapa: e, nombre: t.nombre, pct: null,
      pct_min: t.pct_min, pct_max: t.pct_max,
      fundamento: t.fundamento, exige_soporte: t.exige_soporte,
      aplicable: false,
      por_que_no: t.nota,
      detail: t.pct_min != null
        ? `Esta etapa no tiene un porcentaje único cargado. Lo que existe es ` +
          `un rango de práctica, ${t.pct_min} % a ${t.pct_max} %, que se pacta ` +
          `en el contrato y en la póliza. Mientras no se cargue el pactado, ` +
          `el sistema no compara nada automáticamente y lo dice.`
        : `Esta etapa no se controla con un porcentaje único. ${t.nota}`,
    };
  }

  return {
    ok: true, etapa: e, nombre: t.nombre, pct: t.pct,
    pct_min: null, pct_max: null,
    fundamento: t.fundamento, exige_soporte: t.exige_soporte,
    aplicable: true, por_que_no: null,
    // LA NOTA VIAJA TAMBIÉN CUANDO SÍ APLICA, y no es decorativa: la del
    // puerto dice que estar dentro del 5 % NO basta sin la justificación
    // técnica y la certificación, porque la diferencia puede generar sanción
    // aduanera. Devolver el número y callar eso sería dar media respuesta en
    // la mitad que cuesta plata.
    nota: t.nota,
    detail: `${t.pct} % según ${t.fundamento.split(".")[0]}.`,
  };
}

// El porcentaje aplicable, o nulo. Para los sitios que solo necesitan el
// número y ya tienen su propio camino para explicar la ausencia.
function pctDe(etapa) {
  const r = de(etapa);
  return r.ok && r.aplicable ? r.pct : null;
}

function todas() {
  return ETAPAS.map((e) => de(e));
}

module.exports = { de, pctDe, todas, ETAPAS,
                   etapaDeLugar, pctDeLugar, ETAPA_POR_LUGAR };
