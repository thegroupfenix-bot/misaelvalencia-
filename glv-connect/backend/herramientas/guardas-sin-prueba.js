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
];

function git(...args) {
  return execFileSync("git", args, { cwd: RAIZ, encoding: "utf8" });
}

function arbolLimpio() {
  return git("status", "--porcelain").trim() === "";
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

  if (!arbolLimpio()) {
    console.error("El árbol de git tiene cambios sin confirmar. Esta herramienta " +
      "edita el código fuente y restaura con `git checkout --`, así que se " +
      "niega a correr: confirme o guarde lo que tenga primero.");
    process.exit(1);
  }

  const sinPrueba = [];
  for (const c of CASOS) {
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
    if (!arbolLimpio()) {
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
  console.log(`Las ${CASOS.length} guardas del catálogo están defendidas por al menos una prueba.`);
}

main();
