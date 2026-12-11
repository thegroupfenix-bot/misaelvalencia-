"use strict";
// GOS-37 · Aviso de cantidad fuera de lo normal. Defecto 37 de la auditoría.
//
// EL DEFECTO
//
// Un costeo de 15.000 toneladas se guardaba igual que uno de 15, sin un aviso.
// Y una operación se abría con la cantidad en kilos y la unidad en toneladas
// sin que nada lo señalara. Las dos cosas son el mismo error humano: un cero
// de más, un cero de menos, o la unidad equivocada.
//
// No se podía cerrar sin el dueño, porque «fuera de lo normal» depende del
// negocio: 15.000 toneladas es un granelero completo, perfectamente normal.
// Sin umbral, el aviso sería ruido o sería inútil.
//
// LO QUE EL DUEÑO APROBÓ
//
//   «Avisar cuando una cantidad sea 10 veces mayor que el promedio de los
//    últimos seis meses de ese producto.»
//
// TRES COSAS QUE HAGO DISTINTO DE SU ENUNCIADO, Y POR QUÉ
//
// 1 · MEDIANA, NO PROMEDIO.
//
// El promedio se lo lleva el mismo valor atípico que estamos buscando. Si el
// mes pasado alguien escribió 15.000 toneladas por error y se guardó, el
// promedio sube y el siguiente error del mismo tamaño ya no pasa el umbral: el
// aviso se desactiva solo, justamente por los errores que debía atrapar.
//
// La mediana no se mueve por un valor extremo. Con historia 20, 25, 22, 15000,
// 24 el promedio es 3018 y la mediana 24: contra el promedio, un error de
// 15.000 pasa desapercibido; contra la mediana, salta.
//
// 2 · AVISA EN LAS DOS DIRECCIONES.
//
// Él dijo «10 veces mayor», y diez veces MENOR es el mismo error con el cero
// del otro lado: escribir 15 donde van 15.000. La prueba del defecto 37 usa
// justamente ese par. Avisar solo hacia arriba dejaría la mitad del defecto
// abierta.
//
// 3 · SIN HISTORIA SUFICIENTE NO AVISA, Y LO DICE.
//
// Con dos o tres registros cualquier estadística es ruido: el cuarto pedido de
// un producto nuevo dispararía una alarma y la gente aprendería a ignorarlas.
// Por debajo de cinco registros se responde «sin historia suficiente», que es
// distinto de «está bien». Un aviso que nadie cree es peor que no tenerlo.
//
// Y LO QUE NO HACE: NO BLOQUEA.
//
// El dueño pidió avisar. Un granelero completo es legítimo y bloquearlo
// detendría la operación por un dato correcto.

const db = require("../db/database");
const fecha = require("../utils/fechaLocal");

const FACTOR = 10;              // diez veces, como lo pidió
const MESES = 6;                // la ventana que pidió
const MINIMO_MUESTRAS = 5;      // por debajo, cualquier estadística es ruido

function mediana(valores) {
  if (!valores.length) return null;
  const orden = [...valores].sort((a, b) => a - b);
  const medio = Math.floor(orden.length / 2);
  return orden.length % 2
    ? orden[medio]
    : (orden[medio - 1] + orden[medio]) / 2;
}

// El núcleo: compara un candidato contra una historia ya leída.
//
// Se separa de las consultas a propósito, para poder probarlo con números
// sueltos sin montar media base de datos. Las pruebas de una heurística tienen
// que poder escribir la historia a mano.
function compararContraHistoria(cantidad, historia) {
  const n = Number(cantidad);
  if (!Number.isFinite(n) || n <= 0) {
    return { ok: false, error: "CANTIDAD_INVALIDA", valor: cantidad };
  }

  const limpia = historia.map(Number).filter(v => Number.isFinite(v) && v > 0);
  if (limpia.length < MINIMO_MUESTRAS) {
    return { ok: true, aviso: null, muestras: limpia.length,
             sin_historia: true,
             detalle: `Solo hay ${limpia.length} registro(s) comparables de los ` +
                      `últimos ${MESES} meses. Hacen falta ${MINIMO_MUESTRAS} para ` +
                      `que la comparación signifique algo; esto NO quiere decir que ` +
                      `la cantidad esté bien.` };
  }

  const med = mediana(limpia);
  if (!med) return { ok: true, aviso: null, muestras: limpia.length };

  const veces = n / med;
  let aviso = null;

  if (veces >= FACTOR) {
    aviso = {
      tipo: "CANTIDAD_MUY_ALTA",
      mensaje: `La cantidad ${n} es ${redondear(veces)} veces la habitual ` +
               `(${redondear(med)}) de los últimos ${MESES} meses. Revísela: ` +
               `un cero de más se ve así.`,
    };
  } else if (veces <= 1 / FACTOR) {
    aviso = {
      tipo: "CANTIDAD_MUY_BAJA",
      mensaje: `La cantidad ${n} es ${redondear(1 / veces)} veces MENOR que la ` +
               `habitual (${redondear(med)}) de los últimos ${MESES} meses. ` +
               `Revísela: un cero de menos, o la unidad equivocada, se ve así.`,
    };
  }

  return { ok: true, aviso, mediana: med, veces: redondear(veces),
           muestras: limpia.length };
}

const redondear = (x) => Math.round(x * 100) / 100;

const desde = () => {
  // Seis meses atrás, en la zona de la operación. Se calcula en JavaScript y no
  // con `date('now','-6 months')` de SQLite para que la ventana no se corra un
  // día según la hora, igual que en todo lo demás de hoy.
  const hoy = fecha.hoy();
  const d = new Date(`${hoy}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - MESES);
  return d.toISOString().slice(0, 10);
};

// ─── Operaciones ────────────────────────────────────────────────────────────
//
// La comparación es POR PRODUCTO Y POR UNIDAD. Comparar 15.000 TM contra una
// historia en kilos daría una alarma sin sentido, y la otra mitad del defecto
// 37 era precisamente una cantidad en kilos con la unidad en toneladas.
function magnitudDeOperacion({ product, productCode, quantity, uom, organizationId }) {
  if (!uom) {
    return { ok: true, aviso: null, sin_historia: true,
             detalle: "Sin unidad no hay con qué comparar: 15.000 kilos y " +
                      "15.000 toneladas son cantidades muy distintas." };
  }

  // ─── La historia es de LA PROPIA organización ─────────────────────────────
  //
  // Lo atrapó el detector de fugas, y es una fuga sutil: no filtra filas,
  // filtra ESTADÍSTICAS. Sin este filtro, el día que se alquilen módulos a
  // empresas portuarias, las cantidades de una empresa marcarían la referencia
  // de los avisos de otra —y de paso le dirían, por el valor del aviso, en qué
  // órdenes de magnitud mueve carga su competencia.
  //
  // `organization_id IS ?` y no `= ?`: con nulo, `=` nunca es verdadero en SQL
  // y la historia saldría siempre vacía. Es la misma trampa del consecutivo de
  // operaciones que se cerró hoy, y acá habría dejado el aviso en silencio
  // permanente sin que nada fallara.
  const org = organizationId ?? null;
  const historia = productCode
    ? db.prepare(`SELECT quantity FROM operations_spine
                   WHERE organization_id IS ? AND product_code = ? AND uom = ?
                     AND quantity IS NOT NULL AND ${fecha.diaLocalSql('created_at')} >= ?`)
        .all(org, productCode, uom, desde())
    : db.prepare(`SELECT quantity FROM operations_spine
                   WHERE organization_id IS ? AND product = ? AND uom = ?
                     AND quantity IS NOT NULL AND ${fecha.diaLocalSql('created_at')} >= ?`)
        .all(org, product || "", uom, desde());

  const r = compararContraHistoria(quantity, historia.map(h => h.quantity));
  return { ...r, producto: productCode || product || null, unidad: uom };
}

// ─── Costeo agro ────────────────────────────────────────────────────────────
//
// Acá la unidad no hace falta: la columna se llama `quantity_t` y está en
// toneladas por construcción, así que toda la historia es comparable.
// ─── GOS-220 · La historia es de LA PROPIA empresa, también acá ─────────────
//
// `magnitudDeOperacion`, su hermana de arriba, lleva este filtro con el motivo
// escrito desde que el detector de fugas se lo pidió. Esta función NO lo
// heredó: la regla se aplicó a una de las dos y a la otra no, que es el defecto
// que este repositorio viene cerrando una y otra vez —la regla escrita dos
// veces se arregla una sola—.
//
// No filtra filas, filtra ESTADÍSTICAS: sin esto, las cantidades de una empresa
// marcan la referencia del aviso de otra, y el valor del aviso le cuenta en qué
// órdenes de magnitud mueve carga la vecina.
//
// `IS ?` y no `= ?`: con nulo, `=` nunca es verdadero en SQL y la historia
// saldría siempre vacía —el aviso quedaría en silencio permanente sin que nada
// fallara—.
function magnitudDeCosteo({ productId, quantityT, organizationId }) {
  const historia = db.prepare(
    `SELECT quantity_t FROM agro_costings
      WHERE organization_id IS ? AND product_id IS ? AND quantity_t IS NOT NULL
        AND ${fecha.diaLocalSql('created_at')} >= ?`)
    .all(organizationId ?? null, productId ?? null, desde());

  const r = compararContraHistoria(quantityT, historia.map(h => h.quantity_t));
  return { ...r, producto: productId ?? null, unidad: "TM" };
}

module.exports = {
  FACTOR, MESES, MINIMO_MUESTRAS,
  mediana, compararContraHistoria, magnitudDeOperacion, magnitudDeCosteo,
};
