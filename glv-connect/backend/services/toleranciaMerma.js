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

module.exports = { de, pctDe, todas, ETAPAS };
