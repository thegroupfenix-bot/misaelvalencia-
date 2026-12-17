"use strict";
// ─── GOS-445 · EL ESTADO DE UN REGISTRO SOLO CAMBIA POR SU PROPIA RUTA ──────
//
// POR QUÉ EXISTE ESTA DETECTORA
//
// Dos ciclos seguidos encontraron el MISMO defecto en módulos distintos, y las
// dos veces por casualidad:
//
//   GOS-443 · `PATCH /admin/users/:id` —la ruta de EDITAR la ficha— escribía
//             `active`. Desactivar exige ANULAR. Un usuario con EDITAR y sin
//             ANULAR cortaba el acceso de cualquiera mandando un campo más.
//
//   GOS-444 · `PUT /clients/:id` —EDITAR, nivel 40— escribía `active`.
//             Archivar exige ARCHIVAR o nivel 75. Treinta y cinco niveles de
//             brecha, y el expediente quedaba A MEDIO ARCHIVAR: inactivo sin
//             marcar, fuera de las dos listas.
//
// Después de arreglar el segundo, barrí los 71 sitios donde el sistema edita y
// revisé los seis candidatos a mano. Cuatro estaban limpios, y por una razón
// que vale la pena encodear en vez de volver a verificarla a mano cada vez:
//
//   · `price-center` y `operations-logistics` arman el UPDATE desde una LISTA
//     BLANCA EXPLÍCITA, y ni `active` ni `status` están en ella.
//   · `documents` y `operations` cambian el estado por una ruta `/status`
//     propia, con su propia guarda.
//
// LA REGLA QUE ESTA PRUEBA DEFIENDE
//
// Cambiar el estado de un registro —darlo de baja, archivarlo, cerrarlo— es
// una facultad aparte de editar su ficha: tiene otra guarda, deja otra
// constancia, y a veces toca más de una columna. Así que una ruta que NO es de
// estado no escribe las columnas de estado.
//
// LO QUE ESTA DETECTORA NO PUEDE HACER, y conviene decirlo: no sabe qué guarda
// es «más fuerte» que otra. No compara permisos. Sólo exige que el cambio de
// estado viva en su propia ruta, que es lo que hace comparables las guardas en
// primer lugar.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RUTAS = path.join(__dirname, "..", "routes");

// Las columnas que mandan sobre la vida de un registro. No es cualquier
// booleano: son las que deciden si algo sigue existiendo para el sistema.
const COLUMNAS_DE_ESTADO = ["active", "status"];

// ─── POR QUÉ LA REGLA ES ÉSTA Y NO «EL CAMINO DICE EL ESTADO» ──────────────
//
// Mi primera versión exentaba las rutas cuyo camino contuviera una palabra de
// estado —`/active`, `/status`, `/archive`…— y marcó NUEVE sitios, de los que
// la mayoría eran la detectora siendo estrecha: `/review`, `/estado` en
// español, `/approve` y `/receipts` SON el acto de estado, y mi lista de
// palabras no los tenía. Una detectora con falsos positivos se apaga en una
// semana; esa iba camino a eso.
//
// La forma REAL de los dos defectos es otra, y no depende de adivinar verbos:
// los dos estaban en la ruta de edición GENERAL —el camino termina en el
// identificador y nada más: `/users/:id`, `/:id`—. Una ruta con un segmento
// después del identificador DECLARA en su nombre qué hace, sea cual sea la
// palabra; la general no declara nada y por eso es donde un campo de más pasa
// inadvertido.
//
// Un camino es GENERAL cuando tiene UN SOLO parámetro y está al final:
// `/:id`, `/:id(\d+)`, `/positions/:id`, `/users/:id`.
//
// No lo son `/:id/status` —hay un segmento después— ni
// `/:id/milestones/:mid`, que tiene DOS parámetros: ésa es la ruta del hito,
// y avanzar su estado es exactamente lo que vino a hacer. Mi primera versión
// sólo miraba el final del camino y las marcaba a las dos.
const CAMINO_GENERAL = (camino) => {
  const partes = camino.split("/").filter(Boolean);
  const parametros = partes.filter(p => p.startsWith(":"));
  return parametros.length === 1 && partes.length > 0 && partes[partes.length - 1].startsWith(":");
};

// Trocea un archivo de rutas en bloques, uno por manejador, para poder decir
// QUÉ ruta escribe qué. Sin esto la detectora sólo podría decir «en este
// archivo hay un UPDATE sospechoso», que no alcanza para actuar.
function bloques(fuente) {
  const re = /router\.(get|post|put|patch|delete)\(\s*(["'`])([^"'`]*)\2/g;
  const marcas = [];
  let m;
  while ((m = re.exec(fuente))) marcas.push({ verbo: m[1], camino: m[3], desde: m.index });
  return marcas.map((x, i) => ({
    ...x, cuerpo: fuente.slice(x.desde, i + 1 < marcas.length ? marcas[i + 1].desde : fuente.length),
  }));
}

// Escribir la columna desde la petición: `active = ?` o `active = COALESCE(?`.
// Un `active = 0` literal NO cuenta: eso es la ruta decidiendo, no el cuerpo
// de la petición mandando. La diferencia es justo la del defecto.
const escribeDesdeLaPeticion = (cuerpo, col) =>
  new RegExp(`\\b${col}\\s*=\\s*(COALESCE\\s*\\(\\s*)?\\?`, "i").test(cuerpo);

function infractores() {
  const malos = [];
  for (const archivo of fs.readdirSync(RUTAS).filter(f => f.endsWith(".js"))) {
    const fuente = fs.readFileSync(path.join(RUTAS, archivo), "utf8");
    for (const b of bloques(fuente)) {
      if (b.verbo === "get") continue;
      if (b.verbo === "delete") continue;            // borrar ES un acto de estado
      if (!CAMINO_GENERAL(b.camino)) continue;  // un segmento propio declara el acto
      for (const col of COLUMNAS_DE_ESTADO) {
        if (escribeDesdeLaPeticion(b.cuerpo, col)) {
          malos.push(`${archivo} · ${b.verbo.toUpperCase()} ${b.camino} escribe ${col}`);
        }
      }
    }
  }
  return malos;
}

// ─── LAS CUATRO REVISADAS Y ACEPTADAS, CON SU MOTIVO ────────────────────────
//
// La regla de arriba es MÁS ESTRICTA QUE EL DEFECTO, y conviene decirlo: lo
// malo no es escribir el estado en la ruta general, es SALTARSE UNA GUARDA MÁS
// FUERTE. Estas cuatro se revisaron una por una y ninguna se salta nada.
//
// Van por NOMBRE y no por número: un trinquete que sólo cuenta se satisface
// cambiando una por otra, y entonces un defecto nuevo entra mientras uno viejo
// se arregla, sin que nada avise.
const ACEPTADAS = {
  "access.js · PATCH /positions/:id escribe active":
    "Editar y borrar un cargo exigen LA MISMA guarda —nivel 90— así que no hay " +
    "guarda más fuerte que saltarse.",

  "price-center.js · PATCH /categories/:id escribe active":
    "No existe ruta de anular para categorías: desactivarla es el único camino, " +
    "no un atajo alrededor de otro.",

  "visual-evidence.js · PATCH /zones/:id escribe status":
    "Tampoco hay ruta de anular zonas; sólo existe la de editar.",

  "tasks.js · PATCH /:id escribe status":
    "El estado de una tarea es su campo principal —pendiente, hecha— y el " +
    "DELETE no cambia el estado: BORRA LA FILA. Son dos actos distintos, no el " +
    "mismo con dos guardas.",
};

test("ninguna ruta de edición escribe el estado, salvo las revisadas", () => {
  const malos = infractores();
  const nuevos = malos.filter(m => !(m in ACEPTADAS));
  assert.deepEqual(nuevos, [],
    "Una ruta de edición GENERAL escribe una columna de estado desde el cuerpo " +
    "de la petición, y no está en la lista de revisadas. Cambiar el estado suele " +
    "ser otra facultad que editar la ficha —con otra guarda y otra constancia—, " +
    "así que hay que mirar si acá se está saltando una.\n  " + nuevos.join("\n  "));
});

test("la lista de aceptadas no guarda entradas que ya no existen", () => {
  const malos = new Set(infractores());
  const fantasmas = Object.keys(ACEPTADAS).filter(k => !malos.has(k));
  assert.deepEqual(fantasmas, [],
    "La lista de aceptadas nombra rutas que ya no escriben el estado. Una " +
    "exención que sobra es permiso guardado para un defecto futuro: se quita.\n  " +
    fantasmas.join("\n  "));
});

// ─── LOS DOS TESTIGOS ───────────────────────────────────────────────────────
//
// Una detectora que nunca se ha puesto roja no se sabe si mira. Estos dos casos
// son los defectos REALES de GOS-443 y GOS-444, escritos tal como estaban, y
// los dos casos limpios tal como están. Si la detectora deja de distinguirlos,
// se detiene acá en vez de dar un verde que no significa nada.
test("la detectora reconoce los dos defectos que ya se cerraron", () => {
  const comoEstabaUsuarios = `
    router.patch("/users/:id", editarUsuario, (req, res) => {
      const { role, active, department } = req.body;
      db.prepare(\`UPDATE users SET role = COALESCE(?, role),
        active = COALESCE(?, active), department = COALESCE(?, department)
        WHERE id = ?\`).run(role, active, department, req.params.id);
    });`;
  const comoEstabaClientes = `
    router.put("/:id", editarCli, (req, res) => {
      const { name, active } = req.body;
      db.prepare(\`UPDATE clients SET name = COALESCE(?, name),
        active = COALESCE(?, active) WHERE id = ?\`).run(name, active, req.params.id);
    });`;

  for (const [nombre, fuente] of [["usuarios", comoEstabaUsuarios], ["clientes", comoEstabaClientes]]) {
    const b = bloques(fuente)[0];
    assert.ok(b, `la detectora no supo trocear el caso de ${nombre}`);
    assert.ok(CAMINO_GENERAL(b.camino),
      `el camino de ${nombre} no se reconoció como ruta de edición GENERAL, ` +
      "así que se habría exentado");
    assert.ok(escribeDesdeLaPeticion(b.cuerpo, "active"),
      `la detectora NO ve la escritura de active en el caso de ${nombre}: ` +
      "no miraría el defecto que vino a buscar");
  }
});

test("la detectora NO marca los cuatro casos que están bien", () => {
  // Ruta propia de estado: exenta por su camino.
  const porSuRuta = `router.patch("/:id/status", cambiarEstado, (req, res) => {
      const { status } = req.body;
      db.prepare("UPDATE documents SET status = ? WHERE id = ?").run(status, req.params.id);
    });`;
  const b1 = bloques(porSuRuta)[0];
  assert.ok(!CAMINO_GENERAL(b1.camino),
    "una ruta /:id/status se tomó por edición general: la detectora marcaría " +
    "justamente el diseño correcto");

  // Lista blanca explícita que no incluye la columna de estado.
  const conListaBlanca = `router.patch("/:id", editar, (req, res) => {
      const ALLOWED = ["name", "quantity", "unit"];
      const fields = [];
      for (const k of ALLOWED) if (req.body[k] !== undefined) fields.push(\`\${k} = ?\`);
      db.prepare(\`UPDATE logistics_ops SET \${fields.join(",")} WHERE id = ?\`).run();
    });`;
  const b2 = bloques(conListaBlanca)[0];
  assert.ok(!escribeDesdeLaPeticion(b2.cuerpo, "active") &&
            !escribeDesdeLaPeticion(b2.cuerpo, "status"),
    "la detectora marca una ruta con lista blanca explícita que no incluye el estado");

  // Y el literal: la RUTA decide, no el cuerpo de la petición. Esa es la
  // diferencia exacta entre el diseño correcto y el defecto.
  const literal = `router.post("/:id/retire", anular, (req, res) => {
      db.prepare("UPDATE pc_products SET active = 0 WHERE id = ?").run(req.params.id);
    });`;
  assert.ok(!escribeDesdeLaPeticion(bloques(literal)[0].cuerpo, "active"),
    "un `active = 0` literal se confunde con una escritura desde la petición");
});
