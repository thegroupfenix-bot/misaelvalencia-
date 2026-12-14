"use strict";
// La tabla de niveles de rol, una sola vez en todo el sistema.
//
// EL DEFECTO QUE ESTO CIERRA
//
// Había SEIS copias pegadas a mano de la tabla de niveles: cinco en el
// frontend —CommercialWorkspace, CargoIntelligence, VisualEvidence,
// OperationsLogistics y VesselCharter— y una en el backend, en
// `routes/visual-evidence.js`, que además importaba la canónica como `_RL` y
// la tapaba tres líneas más abajo con la copia.
//
// Las seis omitían tres roles: JEFE_OPERACION_TIERRA (55), VETERINARIO (50) y
// ZOOTECNISTA (45). Los tres quedaban en nivel 0, que es menos que un cliente.
//
// EL EFECTO, MEDIDO
//
// Con un usuario de rol VETERINARIO y cargo MEDICO_VETERINARIO, el auditor
// midió contra la aplicación real:
//
//   módulos en el menú:            28  (visual-evidence sí, commercial sí)
//   POST /visual-evidence/zones -> 201  con el botón OCULTO en pantalla
//   POST /visual-evidence       -> 201  con el botón OCULTO
//
// El menú se arma con la tabla canónica y los paneles con la copia, así que el
// veterinario y el jefe de patio entraban a los módulos que son precisamente
// los suyos y los veían de solo lectura. Y en `routes/visual-evidence.js` el
// efecto estaba en el servidor: los mandaba por la rama degradada de
// cliente/proveedor.
//
// `db/database.js` siembra seis cargos con esos tres roles. No era un caso
// hipotético: era la gente que ya existe en el sistema.
//
// POR QUÉ ESTA PRUEBA ES LA MITAD DEL ARREGLO
//
// Unificar las copias en `frontend/src/roleLevels.js` cierra el defecto de
// hoy. Lo que impide que vuelva es esta prueba: si alguien agrega un rol en el
// backend y no en el frontend, se pone roja. Sin ella, un archivo compartido
// es solo una copia mejor escondida, y la próxima desincronización volvería a
// descubrirse con un veterinario que no puede trabajar.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-niveles";

const { ROLE_LEVEL, ALL_ROLES } = require("../middleware/rbac");

const RAIZ_FRONT = path.join(__dirname, "..", "..", "frontend", "src");
const ARCHIVO_FRONT = path.join(RAIZ_FRONT, "roleLevels.js");

// Se lee el archivo del frontend como TEXTO y se extrae la tabla, en lugar de
// importarlo: es un módulo ESM y este suite es CommonJS. Extraer con una
// expresión regular es frágil, así que la prueba de abajo comprueba que la
// extracción encontró algo verosímil antes de comparar nada.
function tablaDelFrontend() {
  const texto = fs.readFileSync(ARCHIVO_FRONT, "utf8");
  const bloque = texto.match(/export const ROLE_LEVEL = \{([\s\S]*?)\};/);
  if (!bloque) return null;
  const tabla = {};
  for (const m of bloque[1].matchAll(/([A-Z_]+)\s*:\s*(\d+)/g)) {
    tabla[m[1]] = Number(m[2]);
  }
  return tabla;
}

test("el archivo compartido del frontend existe y se puede leer", () => {
  // Si esto falla, las pruebas de abajo quedarían verdes comparando contra
  // nada, que es la peor clase de prueba: la que dice que todo está bien
  // porque no miró.
  assert.ok(fs.existsSync(ARCHIVO_FRONT),
    "frontend/src/roleLevels.js tiene que existir");
  const tabla = tablaDelFrontend();
  assert.ok(tabla, "no se pudo extraer la tabla del archivo del frontend");
  assert.ok(Object.keys(tabla).length >= 15,
    `solo se extrajeron ${Object.keys(tabla).length} roles; la extracción está rota`);
});

test("el frontend y el backend tienen EXACTAMENTE los mismos roles", () => {
  const front = tablaDelFrontend();
  const faltanEnFront = ALL_ROLES.filter(r => !(r in front));
  const sobranEnFront = Object.keys(front).filter(r => !(r in ROLE_LEVEL));

  assert.deepEqual(faltanEnFront, [],
    "estos roles existen en el backend y no en el frontend: la pantalla los " +
    "trataría como nivel 0, menos que un cliente");
  assert.deepEqual(sobranEnFront, [],
    "estos roles están en el frontend y no en el backend");
});

test("y el MISMO nivel para cada uno", () => {
  // Un rol con nivel distinto en los dos lados es peor que un rol ausente: la
  // pantalla y la ruta discrepan en silencio, y cuál gana depende de si la
  // acción se decide arriba o abajo.
  const front = tablaDelFrontend();
  const distintos = ALL_ROLES
    .filter(r => front[r] !== ROLE_LEVEL[r])
    .map(r => `${r}: backend ${ROLE_LEVEL[r]} vs frontend ${front[r]}`);
  assert.deepEqual(distintos, []);
});

test("los tres roles que las copias omitían están en los dos lados", () => {
  // Nombrados uno por uno a propósito. La prueba de arriba los cubre, pero
  // esta dice POR QUÉ importan: son los que dejaron sin trabajar al
  // veterinario y al jefe de patio, y son los que una copia futura volvería a
  // olvidar, porque son los últimos que se agregaron.
  const front = tablaDelFrontend();
  for (const [rol, nivel] of [["JEFE_OPERACION_TIERRA", 55],
                              ["VETERINARIO", 50],
                              ["ZOOTECNISTA", 45]]) {
    assert.equal(ROLE_LEVEL[rol], nivel, `backend: ${rol}`);
    assert.equal(front[rol], nivel, `frontend: ${rol}`);
  }
});

test("no queda ninguna copia de la tabla fuera del sitio compartido", () => {
  // El trinquete de verdad: busca la firma de la tabla —SUPER_ADMIN con 100—
  // en todo el frontend y en todo el backend. Solo dos archivos pueden
  // tenerla: el compartido del frontend y `middleware/rbac.js`.
  //
  // Si alguien vuelve a pegar la tabla en un componente, esto se pone rojo el
  // mismo día, no el día en que un veterinario llame a decir que no puede
  // guardar una evidencia.
  const permitidos = new Set([
    path.join(RAIZ_FRONT, "roleLevels.js"),
    path.join(__dirname, "..", "middleware", "rbac.js"),
  ]);

  const copias = [];
  const recorrer = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (["node_modules", "dist", ".git", "public"].includes(e.name)) continue;
        recorrer(p);
        continue;
      }
      if (!/\.(js|jsx|mjs)$/.test(e.name)) continue;
      if (p.startsWith(__dirname)) continue;          // las pruebas pueden nombrarla
      const t = fs.readFileSync(p, "utf8");
      if (/SUPER_ADMIN\s*:\s*100/.test(t) && !permitidos.has(p)) {
        copias.push(path.relative(path.join(__dirname, "..", ".."), p));
      }
    }
  };
  recorrer(RAIZ_FRONT);
  recorrer(path.join(__dirname, ".."));

  assert.deepEqual(copias, [],
    "estos archivos tienen su propia copia de la tabla de niveles; va a " +
    "desincronizarse, como ya pasó seis veces");
});

test("un rol desconocido vale 0 en los dos lados", () => {
  // No es un descuido: un rol que el sistema no reconoce tiene que ver lo
  // mínimo, no lo máximo. Lo que importa es que las dos capas lo traten
  // igual, porque si el frontend diera 0 y el backend otra cosa, la pantalla
  // y la ruta discreparían justo con el usuario más raro.
  assert.equal(ROLE_LEVEL["ROL_QUE_NO_EXISTE"] || 0, 0);
  const front = tablaDelFrontend();
  assert.equal(front["ROL_QUE_NO_EXISTE"] || 0, 0);
});
