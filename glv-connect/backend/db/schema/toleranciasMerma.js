"use strict";
// GOS-507 · LA TOLERANCIA DE MERMA, POR ETAPA Y CON SU FUNDAMENTO
//
// DE DÓNDE SALE, Y ES LA RESPUESTA DEL DUEÑO A LA P70
//
// Él no dio un número: dio el marco legal completo, y eso cambió la forma de
// lo que yo había construido. Yo tenía `toleranciaPct()` devolviendo UN
// valor. Es la forma equivocada: la tolerancia depende de la ETAPA.
//
//   1 · PUERTO Y ADUANA. Decreto 1165 de 2019: para mercancía a granel la
//       DIAN admite hasta el 5 % de diferencia de peso --faltantes o
//       excesos-- contra lo manifestado en el documento de transporte. No
//       basta con estar dentro: hay que justificarlo técnicamente
//       --higroscopicidad, volatilidad, manipulación mecánica, condiciones
//       atmosféricas-- y certificarlo con báscula portuaria autorizada o
//       inspección de calados.
//
//   2 · TRANSPORTE TERRESTRE. Código de Comercio, artículos 1010 a 1035: el
//       transportador responde salvo merma natural. La ley NO fija número.
//       En la práctica se pacta entre 0,2 % y 0,5 % por trayecto.
//
//   3 · ENSACADO. Resolución SIC 32209 de 2020: no es un porcentaje único,
//       son las tablas de deficiencias tolerables T1 y T2 sobre el promedio
//       del lote.
//
// LO QUE ESTA TABLA HACE Y NO SE HACÍA: guardar el FUNDAMENTO junto al
// número. Cuando alguien pregunte de dónde sale ese 5 %, la respuesta está en
// la pantalla y no en la cabeza de quien lo configuró. En una diferencia de
// 150 toneladas de urea, esa frase es la diferencia entre sustentar y
// discutir.
//
// LO QUE NO SE INVENTA, Y ES LA MITAD DEL DISEÑO
//
// Dos de las tres etapas entran con el porcentaje en NULO:
//
//   · TERRESTRE porque el dueño dio un RANGO, y un rango no se puede
//     programar. Elegir 0,35 % por estar en medio sería inventarme una
//     condición comercial.
//   · ENSACADO porque T1/T2 no son un porcentaje: son tablas por peso
//     nominal, y reducirlas a un número sería decir algo falso.
//
// Un porcentaje nulo NO significa «sin control»: significa que el sistema
// DICE que no la tiene, con el motivo, en vez de dejar pasar en silencio.

module.exports = function (db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tolerancias_merma (
      etapa          TEXT PRIMARY KEY
                     CHECK(etapa IN ('PUERTO_ADUANA','TERRESTRE','ENSACADO')),
      nombre         TEXT NOT NULL,
      -- En nulo cuando la norma no fija un número único. No es lo mismo que
      -- cero: cero sería «no se admite ninguna diferencia».
      pct            REAL,
      -- El rango, cuando lo hay y no hay un valor único. Se guarda para que
      -- la pantalla pueda decir entre qué y qué se suele pactar, en vez de
      -- dejar al operador sin referencia.
      pct_min        REAL,
      pct_max        REAL,
      fundamento     TEXT NOT NULL,
      exige_soporte  TEXT,
      nota           TEXT,
      actualizada_en TEXT,
      actualizada_por INTEGER REFERENCES users(id)
    );
  `);

  // Se siembra con lo que el dueño entregó, textual, y solo si falta. Sus
  // correcciones posteriores no se pisan.
  const ins = db.prepare(`INSERT OR IGNORE INTO tolerancias_merma
      (etapa, nombre, pct, pct_min, pct_max, fundamento, exige_soporte, nota)
    VALUES (?,?,?,?,?,?,?,?)`);

  ins.run("PUERTO_ADUANA", "Descargue de buque y control aduanero",
    5, null, null,
    "Decreto 1165 de 2019 y normas reglamentarias. Para mercancía a granel la " +
    "DIAN admite hasta el 5 % de diferencia de peso, faltantes o excesos, " +
    "respecto a lo manifestado en el documento de transporte.",
    "Pesaje en báscula portuaria autorizada o inspección de calados (draft " +
    "survey), y justificación técnica de la merma por la naturaleza del " +
    "producto: higroscopicidad, volatilidad, manipulación mecánica o " +
    "condiciones atmosféricas.",
    "Estar dentro del 5 % no basta por sí solo: sin la justificación técnica " +
    "y la certificación, la diferencia puede generar sanción aduanera.");

  ins.run("TERRESTRE", "Transporte terrestre en camiones",
    null, 0.2, 0.5,
    "Código de Comercio, artículos 1010 a 1035. El transportador responde por " +
    "la pérdida total o parcial desde que recibe hasta que entrega, salvo " +
    "merma natural propia de la mercancía o vicio propio. La ley NO fija un " +
    "número para camiones.",
    "Tiquetes de báscula certificada en origen y en destino.",
    "Sin porcentaje cargado a propósito: lo que existe es un rango de " +
    "práctica, 0,2 % a 0,5 % por trayecto, que se pacta en el contrato y en " +
    "la póliza. Elegir uno por estar en medio sería inventar una condición " +
    "comercial.");

  ins.run("ENSACADO", "Ensacado y control de bultos",
    null, null, null,
    "Resolución 32209 de 2020 de la SIC, control metrológico de productos " +
    "preempacados: errores máximos permitidos, deficiencias tolerables T1 y " +
    "T2, para que el promedio del lote cumpla el peso nominal. Resolución ICA " +
    "150 de 2003 y NTC 1061 para empaque y composición garantizada.",
    "Registro de la línea de ensacado y verificación del promedio del lote.",
    "No es un porcentaje único: son tablas por peso nominal. Reducirlas a un " +
    "número sería decir algo falso, así que el control automático queda fuera " +
    "hasta que se carguen las tablas.");
};
