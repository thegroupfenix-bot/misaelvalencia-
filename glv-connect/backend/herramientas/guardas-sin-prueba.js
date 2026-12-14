#!/usr/bin/env node
"use strict";
// ─── GOS-255 · ¿QUÉ GUARDA ESTÁ SOSTENIDA SOLO POR EL CÓDIGO? ───────────────
//
// POR QUÉ EXISTE ESTA HERRAMIENTA
//
// En GOS-254 saboteé el filtro de empresa del visor de la bitácora para medir
// qué prueba lo defendía. No se puso roja ninguna. O sea: el defecto más grande
// que cerró el ciclo 47 —cualquier auditor de una empresa leía y filtraba el
// rastro de las otras— estuvo doscientos ciclos sostenido únicamente por el
// código. Una línea mal editada lo reabría y nada lo habría dicho.
//
// Una suite verde no dice que lo cerrado siga cerrado. Dice que las pruebas que
// existen pasan. La única forma de saber si una guarda está DEFENDIDA es
// romperla a propósito y ver si algo se queja.
//
// CÓMO SE USA
//
//   node herramientas/guardas-sin-prueba.js            # corre el catálogo
//   node herramientas/guardas-sin-prueba.js --listar    # solo lista los casos
//
// Cada caso nombra un archivo y una sustitución que APAGA la guarda. La
// herramienta aplica una, corre la suite, anota si algo se puso rojo, y
// restaura el archivo con `git checkout`.
//
// LAS TRES SEGURIDADES, porque esto edita el código fuente:
//
//   1 · se niega a correr si el árbol de git tiene cambios sin confirmar, para
//       que un fallo a mitad de camino no se lleve trabajo de nadie;
//   2 · restaura con `git checkout --` después de CADA caso, y vuelve a
//       comprobar que el árbol quedó limpio antes de seguir; y
//   3 · si la sustitución no aparece exactamente una vez, salta el caso en vez
//       de adivinar. Un sabotaje que no se aplica y se reporta como «defendido»
//       sería peor que no medir.
//
// QUÉ SE AGREGA ACÁ, Y QUÉ NO
//
// Se agregan las guardas cuya rotura cuesta plata, un documento legal o la
// frontera entre empresas. No se agrega una validación de formulario: el
// catálogo tiene que poder correrse entero, y cada caso cuesta una suite.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");

// ─── El catálogo ────────────────────────────────────────────────────────────
//
// Cada entrada: qué defecto cierra la guarda, el archivo, y el texto que la
// apaga. El `viejo` tiene que ser único en el archivo.
const CASOS = [
  { nombre: "10 · documento de venta con importe negativo",
    archivo: "services/einvoicing.js",
    viejo: '      return { ok: false, error: "PRECIO_NEGATIVO", line: i + 1,',
    nuevo: '      if (false) return { ok: false, error: "PRECIO_NEGATIVO", line: i + 1,' },

  { nombre: "14 · nota crédito que excede lo facturado",
    archivo: "services/einvoicing.js",
    viejo: "    if (acumulado > Number(ref.total)) {",
    nuevo: "    if (false) {" },

  { nombre: "32 · neto mayor que el bruto en el documento comercial",
    archivo: "routes/finance.js",
    viejo: "        Number(neto) > Number(bruto)) {",
    nuevo: "        false) {" },

  { nombre: "29 · medición de oxígeno fuera de rango firma un permiso",
    archivo: "services/occupationalSafety.js",
    viejo: '    else if (body.atmosphere_o2 < 19.5 || body.atmosphere_o2 > 23.5) errors.push("OXYGEN_OUT_OF_RANGE");',
    nuevo: '    else if (false) errors.push("OXYGEN_OUT_OF_RANGE");' },

  { nombre: "43 · porcentaje de anticipo que contradice al valor",
    archivo: "services/entityCreate.js",
    viejo: "    if (pctCalculado !== null && Math.abs(pctDado - pctCalculado) > 0.01) {",
    nuevo: "    if (false) {" },

  { nombre: "48 · doble clic que gasta dos consecutivos de la DIAN",
    archivo: "services/einvoicing.js",
    viejo: '  "SELECT id, full_number, status FROM fe_documents WHERE idempotency_key = ?")',
    nuevo: '  "SELECT id, full_number, status FROM fe_documents WHERE idempotency_key = ? AND 1=0")' },

  { nombre: "53/56 · escritura en un expediente CERRADO",
    archivo: "services/operationSpine.js",
    viejo: "  if (!cerrada) return { trasCierre: false, error: null };",
    nuevo: "  if (true) return { trasCierre: false, error: null };" },

  { nombre: "libro · partida doble que no cuadra se contabiliza",
    archivo: "services/accounting.js",
    viejo: "  if (debe !== haber) {",
    nuevo: "  if (false) {" },

  { nombre: "libro · la reversión entra a un mes CERRADO",
    archivo: "services/accounting.js",
    viejo: '    return fail("PERIODO_CERRADO",\n      `El período ${f.slice(0, 7)} está cerrado: ponga la reversión en un mes abierto.`);',
    nuevo: '    if (false) return fail("PERIODO_CERRADO",\n      `El período ${f.slice(0, 7)} está cerrado: ponga la reversión en un mes abierto.`);' },

  { nombre: "bitácora · el visor entrega el rastro de otra empresa",
    archivo: "routes/audit.js",
    viejo: "        WHERE (? = 1 OR organization_id IS ?) ${extra}\n        ORDER BY ts DESC LIMIT ? OFFSET ?`\n    ).all(...empresa, ...params, limit, offset);",
    nuevo: "        WHERE 1=1 ${extra}\n        ORDER BY ts DESC LIMIT ? OFFSET ?`\n    ).all(...params, limit, offset);" },

  { nombre: "bitácora · la exportación se lleva el rastro de otra empresa",
    archivo: "routes/audit.js",
    viejo: "        WHERE (? = 1 OR organization_id IS ?) ${extra}\n        ORDER BY ts DESC LIMIT ?`)\n      .all(...empresa, ...params, MAX_EXPORT + 1);",
    nuevo: "        WHERE 1=1 ${extra}\n        ORDER BY ts DESC LIMIT ?`)\n      .all(...params, MAX_EXPORT + 1);" },

  { nombre: "fletamento · un viaje sobre el fletamento de otra empresa",
    archivo: "routes/vessel-charter.js",
    viejo: "     SELECT cf.id,?,?,?,?,?,? FROM charter_fixtures cf\n      WHERE cf.id = ? AND (? = 1 OR cf.organization_id = ?)`",
    nuevo: "     SELECT cf.id,?,?,?,?,?,? FROM charter_fixtures cf\n      WHERE cf.id = ?`" },

  // ─── GOS-256 · Las cinco que faltaban por medir ───────────────────────────
  { nombre: "51 · el mismo NIT en dos clientes (alta)",
    archivo: "routes/clients.js",
    viejo: `    const ya = clienteConNit(tax_id);
    if (ya) {`,
    nuevo: `    const ya = clienteConNit(tax_id);
    if (false) {` },

  { nombre: "51 · el mismo NIT por la puerta de atrás (edición)",
    archivo: "routes/clients.js",
    viejo: `    const ya = clienteConNit(tax_id, Number(req.params.id));
    if (ya) {`,
    nuevo: `    const ya = clienteConNit(tax_id, Number(req.params.id));
    if (false) {` },

  { nombre: "libro · imputación directa a una cuenta de GRUPO",
    archivo: "services/accounting.js",
    viejo: "    } else if (!c.postable) {",
    nuevo: "    } else if (false) {" },

  { nombre: "31 · incoterm desconocido en el costeo",
    archivo: "services/agribusiness.js",
    viejo: "  if (!INCOTERMS.includes(term)) {",
    nuevo: "  if (false) {" },

  { nombre: "37 · aviso de magnitud del costeo",
    archivo: "services/magnitud.js",
    viejo: "  if (veces >= FACTOR) {",
    nuevo: "  if (false) {" },

  { nombre: "110 · peso de bodega que rompe la suma del saldo",
    archivo: "routes/portOps.js",
    viejo: "    if (!Number.isFinite(gramos) || Math.abs(gramos) > Number.MAX_SAFE_INTEGER) {",
    nuevo: "    if (false) {" },
];

function git(...args) {
  return execFileSync("git", args, { cwd: RAIZ, encoding: "utf8" });
}

// ─── GOS-422 · LA COMPROBACIÓN MIRA EL ARCHIVO QUE SE TOCÓ, NO EL ÁRBOL ────
//
// Antes preguntaba `git status --porcelain` SIN RUTA, o sea por el árbol
// entero. Lo que esta herramienta necesita saber es una cosa mucho más
// estrecha: «el archivo que acabo de sabotear, ¿volvió a su sitio?». Cualquier
// otra cosa en el árbol —un archivo nuevo que alguien esté escribiendo mientras
// esto corre— no dice nada sobre eso.
//
// Y la consecuencia era cara: la corrida aborta en la PRIMERA guarda de
// dieciocho, después de una suite completa, y no mide nada. Me pasó: cree una
// prueba nueva mientras el catálogo corría y lo dio por fallido, cuando el
// archivo saboteado se había restaurado perfectamente.
//
// Se mantiene la prudencia —si el archivo NO volvió, se detiene— pero acotada a
// lo que de verdad importa. Una guarda que se dispara por algo que no vigila es
// una guarda que enseña a no correrla.
// El ARRANQUE sí mira el árbol entero, y debe seguir haciéndolo: esta
// herramienta restaura con `git checkout --`, que BORRA cambios sin confirmar.
// Negarse a empezar con el árbol sucio protege el trabajo de quien la corre.
// Son dos preguntas distintas: «¿es seguro empezar?» mira todo; «¿volvió lo que
// toqué?» mira una sola ruta.
function arbolLimpio() {
  return git("status", "--porcelain").trim() === "";
}

function archivoRestaurado(archivo) {
  return git("status", "--porcelain", "--", archivo).trim() === "";
}

function suite() {
  try {
    const salida = execFileSync("npm", ["test"], {
      cwd: RAIZ, encoding: "utf8", env: { ...process.env, TZ: "America/Bogota" },
      maxBuffer: 64 * 1024 * 1024,
    });
    return { fallas: contar(salida), rojas: rojasDe(salida) };
  } catch (e) {
    const salida = `${e.stdout || ""}${e.stderr || ""}`;
    return { fallas: contar(salida), rojas: rojasDe(salida) };
  }
}

const contar = (s) => {
  const l = s.split("\n").find(x => x.startsWith("# fail"));
  return l ? Number(l.split(/\s+/).pop()) : NaN;
};
const rojasDe = (s) => s.split("\n").filter(x => x.startsWith("not ok")).slice(0, 3);

function main() {
  if (process.argv.includes("--listar")) {
    CASOS.forEach((c, i) => console.log(`${String(i + 1).padStart(2)} · ${c.nombre}  [${c.archivo}]`));
    return;
  }

  // ─── GOS-257 · `--verificar`: ¿sigue aplicando cada sabotaje? ─────────────
  //
  // La fragilidad de esta herramienta no es medir: es que cada caso guarda un
  // TEXTO del código fuente, y ese texto se desactualiza en cuanto alguien
  // reformatea la línea. Un caso que ya no casa se SALTA —eso está bien— pero
  // si nadie mira la salida, el catálogo se vacía en silencio y la herramienta
  // sigue diciendo que todo está defendido.
  //
  // `--verificar` comprueba en segundos que los dieciocho textos siguen
  // apareciendo exactamente una vez, sin correr ninguna suite. Es lo que se
  // corre seguido; la medición completa cuesta una hora y se corre cuando hay
  // tiempo o en integración continua.
  if (process.argv.includes("--verificar")) {
    let malos = 0;
    for (const [i, c] of CASOS.entries()) {
      const fuente = fs.readFileSync(path.join(RAIZ, c.archivo), "utf8");
      const veces = fuente.split(c.viejo).length - 1;
      if (veces !== 1) {
        malos++;
        console.log(`DESFASADO  ${String(i + 1).padStart(2)} · ${c.nombre}  ` +
          `(el texto aparece ${veces} veces en ${c.archivo})`);
      }
    }
    if (malos) {
      console.log(`\n${malos} caso(s) desfasado(s): la herramienta los saltaría ` +
        `y el catálogo mediría menos de lo que dice. Actualice el texto en ` +
        `${path.basename(__filename)}.`);
      process.exit(4);
    }
    console.log(`Los ${CASOS.length} casos del catálogo siguen aplicando.`);
    return;
  }

  // ─── GOS-256 · `--desde` y `--hasta`, para correrlo por tramos ────────────
  //
  // Cada caso cuesta una corrida completa de la suite —unos tres minutos— y el
  // catálogo tiene dieciocho, así que la corrida entera pasa de una hora. En
  // este entorno un trabajo de fondo se corta antes, y una corrida cortada a
  // la mitad deja un archivo saboteado: el rango permite partirla en tramos que
  // sí terminan, y cada tramo restaura lo suyo.
  const arg = (n) => {
    const i = process.argv.indexOf(n);
    return i >= 0 ? Number(process.argv[i + 1]) : null;
  };
  const desde = arg("--desde") ?? 1;
  const hasta = arg("--hasta") ?? CASOS.length;
  const tramo = CASOS.slice(desde - 1, hasta);
  if (!tramo.length) {
    console.error(`El tramo ${desde}-${hasta} está vacío: el catálogo tiene ${CASOS.length} casos.`);
    process.exit(1);
  }
  if (desde !== 1 || hasta !== CASOS.length) {
    console.log(`Tramo ${desde}-${hasta} de ${CASOS.length}.\n`);
  }

  if (!arbolLimpio()) {
    console.error("El árbol de git tiene cambios sin confirmar. Esta herramienta " +
      "edita el código fuente y restaura con `git checkout --`, así que se " +
      "niega a correr: confirme o guarde lo que tenga primero.");
    process.exit(1);
  }

  const sinPrueba = [];
  for (const c of tramo) {
    const ruta = path.join(RAIZ, c.archivo);
    const fuente = fs.readFileSync(ruta, "utf8");
    const veces = fuente.split(c.viejo).length - 1;
    if (veces !== 1) {
      console.log(`SALTADO     ${c.nombre}  (el texto aparece ${veces} veces; ` +
        `actualice el caso en ${path.basename(__filename)})`);
      continue;
    }

    fs.writeFileSync(ruta, fuente.replace(c.viejo, c.nuevo));
    const { fallas, rojas } = suite();
    git("checkout", "--", c.archivo);
    if (!archivoRestaurado(c.archivo)) {
      console.error(`No se pudo restaurar ${c.archivo}. Se detiene acá para no ` +
        `dejar el árbol sucio.`);
      process.exit(2);
    }

    if (Number.isNaN(fallas)) {
      console.log(`SALTADO     ${c.nombre}  (la suite no reportó conteo)`);
      continue;
    }
    if (fallas > 0) {
      console.log(`DEFENDIDO   ${c.nombre}  → ${fallas} falla(s)`);
      rojas.forEach(r => console.log(`              ${r}`));
    } else {
      console.log(`SIN PRUEBA  ${c.nombre}  → la suite siguió VERDE`);
      sinPrueba.push(c.nombre);
    }
  }

  console.log("");
  if (sinPrueba.length) {
    console.log(`${sinPrueba.length} guarda(s) sostenida(s) solo por el código:`);
    sinPrueba.forEach(n => console.log(`  · ${n}`));
    console.log("\nCada una necesita una prueba de conducta. No es una falla del " +
      "código: es una falla de la suite.");
    process.exit(3);
  }
  console.log(`Las ${tramo.length} guardas medidas están defendidas por al menos una prueba.`);
}

main();
