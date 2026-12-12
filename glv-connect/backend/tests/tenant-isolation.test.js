"use strict";
// Aislamiento entre organizaciones.
//
// El propietario va a alquilar módulos a empresas portuarias. Cada una es una
// organización que no puede ver los datos de otra. Estas pruebas existen para
// que esa frase sea verificable y no una intención.
//
// La prueba más importante del archivo no comprueba datos: es el DETECTOR DE
// FUGAS, que lee el código y encuentra consultas sobre tablas con alcance que
// no filtran por organización. Importa más que las demás porque una columna
// sin filtro que la respete crea la ilusión de aislamiento, y nadie verifica
// lo que cree resuelto.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-tenancy";

const db = require("../db/database");
const ts = require("../services/tenantScope");

// ─────────────────────────────────────────────────────────────────────────────
// EL DETECTOR DE FUGAS
// ─────────────────────────────────────────────────────────────────────────────

const RAIZ = path.join(__dirname, "..");

// Archivos que legítimamente consultan sin filtrar, con el motivo. Cada
// entrada es una excepción razonada, no una forma de silenciar el detector.
const EXENTOS = {
  "services/tenantScope.js":
    "Es el módulo que implementa el alcance: resuelve la organización de una fila.",
  "db/database.js":
    "Esquema y siembra. Corre antes de que exista un usuario que preguntar.",
  "services/backup.js":
    "Respaldo de la base completa: por definición abarca todas las organizaciones.",

  // ─── GOS-167 · Dos archivos que son categorías completas ──────────────────
  //
  // Van como exención de ARCHIVO y no con marca por consulta porque TODAS sus
  // consultas sobre `users` son del mismo caso, y repetir el mismo motivo seis
  // y cuatro veces no lo hace más cierto.
  "routes/auth.js":
    "Autenticación. Se busca a alguien POR SU NOMBRE DE USUARIO para saber " +
    "quién es: acotar por empresa exigiría conocer la empresa antes de saber " +
    "quién pregunta, que es lo que esta ruta averigua. Las demás consultas del " +
    "archivo operan sobre `req.user.id` —la propia sesión— o sobre la fila de " +
    "un token de restablecimiento, que trae su propio dueño.",
  "routes/profile.js":
    "El perfil PROPIO. Las cuatro consultas usan `req.user.id`: una persona lee " +
    "y escribe su propio perfil, así que la frontera la da la sesión y no hay " +
    "empresa que filtrar. Si algún día este archivo recibe un id de la " +
    "petición, hay que quitar esta exención.",
};

function archivosJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(RAIZ, dir), { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...archivosJs(path.join(dir, e.name)));
    else if (e.name.endsWith(".js")) out.push(path.join(dir, e.name));
  }
  return out;
}

// Extrae las sentencias SQL de un archivo JavaScript. No es un analizador de
// SQL: busca literales que contengan las palabras clave y basta.
// Los comentarios de línea NO son código, y el detector los leía como si lo
// fueran.
//
// CÓMO SALIÓ
//
// Al documentar un arreglo escribí en un comentario la consulta que estaba
// reemplazando, entre acentos graves. El detector la extrajo como si fuera un
// literal de plantilla y reportó una fuga que no existe —cosió el `//` de la
// línea siguiente y hasta salió un `SELECT // status FROM ...` en el mensaje—.
//
// Lo preocupante no es el falso positivo. Es que un comentario pueda cambiar lo
// que el detector ve: quien quisiera callarlo tendría cómo, y un detector que se
// puede callar con un comentario no es una red de seguridad.
//
// Se vacían los comentarios que EMPIEZAN la línea, reemplazándolos por espacios
// para que los índices —y con ellos los números de línea del informe— no se
// muevan. No se tocan los de media línea: un `//` ahí puede estar dentro de una
// cadena —«https://…»— y borrarlo rompería ese literal. El estilo de este
// código pone los comentarios en su propia línea, así que alcanza.
function sinComentariosDeLinea(fuente) {
  return fuente.split("\n")
    .map(l => {
      const m = /^(\s*)\/\//.exec(l);
      return m ? m[1] + " ".repeat(l.length - m[1].length) : l;
    })
    .join("\n");
}

function sqlDe(fuenteCruda) {
  const fuente = sinComentariosDeLinea(fuenteCruda);
  const out = [];
  // Literales de plantilla y cadenas con comillas simples o dobles.
  const re = /`([^`]*)`|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(fuente)) !== null) {
    const txt = m[1] ?? m[2] ?? m[3] ?? "";
    if (/\b(SELECT|UPDATE|DELETE\s+FROM|INSERT\s+INTO)\b/i.test(txt)) {
      // La posición sirve para reportar la línea.
      out.push({ sql: txt, index: m.index });
    }
  }
  return out;
}

function lineaDe(fuente, index) {
  return fuente.slice(0, index).split("\n").length;
}

// Tablas que una sentencia toca en FROM, JOIN, UPDATE o DELETE FROM.
function tablasDe(sql) {
  const out = new Set();
  const re = /\b(?:FROM|JOIN|UPDATE|INTO)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi;
  let m;
  while ((m = re.exec(sql)) !== null) out.add(m[1].toLowerCase());
  return out;
}

// Tablas que heredan el alcance de un padre con alcance.
//
// ─── GOS-167 · Las tablas ACOTADAS que una consulta de verdad consulta ──────
//
// `tablasDe` devuelve toda tabla que aparece en el SQL. Para `users` eso no
// sirve: la mayoría de las consultas del sistema la mencionan en un
// `LEFT JOIN users` para resolver el NOMBRE de quien creó o subió algo, y
// exigir ahí un filtro de empresa sobre `users` pediría acotar el nombre de una
// persona por la empresa de la fila que escribió, que no quiere decir nada.
//
// Esto vive en UNA función porque las TRES reglas la necesitan —la estricta, la
// de `WHERE id = ?` y la de la llave del padre—. Lo descubrí al revés: la
// escribí dentro de la estricta y las otras dos siguieron marcando los mismos
// veinte sitios, que es la señal de que el fragmento estaba en el lugar
// equivocado.
function acotadasDe(sql) {
  return [...tablasDe(sql)].filter(t => {
    if (!ts.ORG_SCOPED.has(t)) return false;
    if (t !== "users") return true;
    // `users` solo cuenta cuando es la tabla PRINCIPAL de la consulta.
    return !/JOIN\s+users\b/i.test(sql) || /\bFROM\s+users\b/i.test(sql);
  });
}

// El detector original solo miraba las tablas registradas en ORG_SCOPED, y
// por eso NO vio una fuga real: `GET /operations-spine/:id/log` y
// `/:id/readiness/:stage` leían operation_log y operation_stages por id sin
// verificar la organización del padre, y un usuario de otra organización se
// llevaba la bitácora completa de una operación ajena.
//
// Esas tablas no tienen organization_id propio, así que para el detector eran
// invisibles. El detector se construyó justamente para no depender del
// criterio de quien escribe el código, y tenía un punto ciego de la misma
// clase que el defecto que buscaba.
//
// Se derivan de las claves externas y no de una lista escrita a mano: así la
// cobertura crece sola cuando alguien añade una tabla hija.
function tablasHijas() {
  const out = new Map();
  const tablas = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all().map(t => t.name);

  // ─── GOS-86 · UNA TABLA CON SU PROPIA COLUMNA NO HEREDA DE NADIE ─────────
  //
  // La heurística era «toda tabla con llave foránea a una tabla acotada hereda
  // su alcance». Eso es cierto para una hija de verdad —un evento de despacho,
  // una línea de factura— y FALSO para una tabla que tiene su propia
  // `organization_id`: esa no hereda nada, su empresa es la suya.
  //
  // CÓMO SE NOTÓ, Y FUE A LO BRUTO
  //
  // GOS-86 agregó `users.linked_supplier_id` para vincular una cuenta de
  // portal con su proveedor. Con eso el detector declaró a `users` «hija de
  // suppliers» y la deuda heredada saltó de 10 a 101: `users` se consulta en
  // casi todo el sistema.
  //
  // Ciento uno no es una medición, es un detector roto. Y la dirección de la
  // llave lo dice: un usuario REFERENCIA a su proveedor, no pertenece a él.
  //
  // Esto además limpia falsas atribuciones anteriores, que ya estaban anotadas
  // una por una en la nota del trinquete de GOS-83.
  const tieneColumnaPropia = (t) =>
    db.prepare(`PRAGMA table_info(${t})`).all().some(c => c.name === "organization_id");

  for (const t of tablas) {
    if (ts.ORG_SCOPED.has(t)) continue;
    if (tieneColumnaPropia(t)) continue;
    // ─── GOS-167 · UNA LLAVE A `users` NO CONFIERE HERENCIA ────────────────
    //
    // Es el caso simétrico del de GOS-86, y quedó fuera entonces. Al registrar
    // `users` en `ORG_SCOPED`, esta heurística declaró «hijas de users» a
    // decenas de tablas que solo la referencian por AUTORÍA: `clients`,
    // `tasks`, `tariffs`, `image_library`, cada una por su `created_by`.
    //
    // Y eso es falso: la empresa de una fila sale de su propia columna o de su
    // PADRE DE NEGOCIO, nunca de la persona que la escribió. Un cliente creado
    // por alguien de Colombia no es «del usuario»: es de la empresa que lo
    // registró, que está en su propia columna.
    //
    // POR QUÉ NO LO RESOLVÍ POR NOMBRE DE COLUMNA, QUE FUE MI PRIMERA IDEA
    //
    // Pensé distinguir el SUJETO de la fila (`user_id`) de su AUTOR
    // (`created_by`, `approved_by`, `uploaded_by`...) y lo MEDÍ: de 74 tablas
    // con llave a `users`, el `user_id` de las tablas de EVENTOS
    // —`operation_log`, `ct_events`, `dsc_events`, `truck_visit_events`,
    // `sig_signatures`— significa «quién actuó», no «de quién es la fila». Esas
    // filas pertenecen a la operación o al documento, no a la persona. La
    // heurística por nombre daba la respuesta equivocada en una docena de
    // tablas, así que no la usé.
    //
    // QUÉ PIERDE ESTA REGLA, DICHO
    //
    // Las tablas que SÍ pertenecen a una persona —`user_authorities`,
    // `user_modules`, `user_data_scopes`— dejan de contarse como heredadas. No
    // es una pérdida frente a antes: `users` no estaba registrada, así que
    // nunca se contaron. Y su frontera la defiende una conducta, no una forma:
    // `tenant.puedeSobreUsuario` guarda las rutas que las administran, con
    // pruebas en `tests/administrar-persona-ajena.test.js` (GOS-84 y GOS-166).
    const padres = db.prepare(`PRAGMA foreign_key_list(${t})`).all()
      .filter(f => ts.ORG_SCOPED.has(f.table) && f.table !== "users")
      .map(f => f.table);
    if (padres.length) out.set(t, [...new Set(padres)]);
  }
  return out;
}

// Señales de que un archivo comprueba el alcance de alguna forma. Es un
// análisis estático, así que no puede seguir la lógica: lo que detecta es que
// un archivo consulte tablas con alcance heredado SIN mencionar el alcance en
// ninguna parte, que es exactamente la forma del defecto encontrado.
const SENALES_DE_ALCANCE = [
  /organization_id/i,
  /operationInScope/,
  /assertOwned/,
  /tenantScope/,
  /\bts\.scope\b/,
  /scopeOf\s*\(/,
  // GOS-56 · El ayudante de filtro del propio sistema. `filterFor` vive en
  // tenantScope y `filtro(req)` es su envoltorio en las rutas: un archivo que
  // los usa SÍ está comprobando el alcance, y exigirle además la cadena
  // literal `organization_id` lo obligaría a escribir la condición a mano, que
  // es lo contrario de lo que hay que hacer.
  /\bfilterFor\s*\(/,
  /\bfiltro\s*\(\s*req\b/,
  // GOS-73 · El mismo ayudante, en los servicios que reciben el ID y no la
  // petición.
  //
  // `filtro(req, …)` estaba y `filtroDeUsuario(userId, …)` no, y son la misma
  // comprobación escrita para los dos llamadores que existen: la detectora
  // ESTRICTA ya aceptaba las dos y la HEREDADA solo una. Un servicio que
  // comprueba el alcance de verdad aparecía como fuga, y eso enseña a
  // desconfiar del número, que es como un trinquete deja de servir.
  //
  // El riesgo de agregar una señal es que excuse a las consultas VECINAS, no
  // solo a la comprobada, así que se midió una por una. Bajan TRES, y las tres
  // están acotadas de verdad:
  //
  //   `ct_events` en `transition` — el evento se inserta después de un UPDATE
  //   al despacho filtrado por empresa, y desde GOS-73 ese UPDATE en cero
  //   filas lanza y deshace la transacción en vez de dejar el evento suelto.
  //
  //   `ct_advance_settlements` en `advanceBalance` — el anticipo se leyó con
  //   el filtro y la consulta cuelga de su id.
  //
  //   `ct_advance_settlements` en `advancesByCarrier` — las legalizaciones se
  //   traen con `advance_id IN (…)` sobre los anticipos YA filtrados.
  //
  // Ninguna otra consulta del sistema cambió de lado.
  // Y en GOS-74 pasó a `\bfiltroDe\w*\(`, que cubre las DOS formas:
  // `filtroDeUsuario(userId)` y `filtroDeActor(user)`. No es que la señal se
  // haya aflojado: las dos salen ahora del mismo cuerpo en
  // `services/tenantScope.js`. Antes eran cinco copias bajo dos nombres y esta
  // lista reconocía uno, así que `services/portOperations.js` figuraba como
  // fuga teniendo el filtro puesto. La señal se arregló arreglando lo que
  // señalaba, no ensanchando la expresión.
  /\bfiltroDe\w*\s*\(/,
];

// Cuántas líneas alrededor de la consulta se consideran "cerca". Veinticinco
// cubre el cuerpo de una función normal de este código y no llega al vecino.
const VENTANA_DE_ALCANCE = 25;

// El trozo de código alrededor de una consulta. Se extrae aparte porque lo usan
// los dos detectores: el heredado busca señales de alcance y el estricto busca
// de dónde salió el fragmento de filtro que la consulta interpola.
function ventanaDe(fuente, index) {
  const lineas = fuente.split("\n");
  const linea = fuente.slice(0, index).split("\n").length - 1;
  const desde = Math.max(0, linea - VENTANA_DE_ALCANCE);
  const hasta = Math.min(lineas.length, linea + VENTANA_DE_ALCANCE + 1);
  return lineas.slice(desde, hasta).join("\n");
}

function alcanceCerca(fuente, index) {
  return SENALES_DE_ALCANCE.some(re => re.test(ventanaDe(fuente, index)));
}

function detectarFugasHeredadas() {
  const hijas = tablasHijas();
  const fugas = [];

  for (const dir of ["routes", "services"]) {
    for (const rel of archivosJs(dir)) {
      const norm = rel.split(path.sep).join("/");
      if (EXENTOS[norm]) continue;

      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");

      for (const { sql, index } of sqlDe(fuente)) {
        const tocadas = [...tablasDe(sql)].filter(t => hijas.has(t));
        if (!tocadas.length) continue;
        // La señal de alcance se busca CERCA de la consulta, no en cualquier
        // parte del archivo.
        //
        // Antes era por archivo: `if (señal en todo el fuente) continue`. Eso
        // tenía una consecuencia que descubrí arreglando un defecto mío.
        //
        // `services/einvoicing.js` tenía catorce consultas en deuda, once
        // preexistentes y tres que acabo de agregar. Al ir a comprobar el
        // alcance en MIS tres, el archivo pasaba a mencionar el alcance y el
        // detector dejaba de contar las catorce: mi arreglo habría tapado
        // once deudas ajenas y la deuda habría "bajado" de 64 a 53 sin que
        // nadie arreglara nada.
        //
        // Una ventana de líneas no es análisis de verdad —no sigue la lógica,
        // no sabe de funciones— pero vale mucho más que el archivo entero:
        // una comprobación de alcance que de verdad protege a una consulta
        // está escrita junto a ella, no cincuenta líneas más arriba.
        // ─── GOS-272 · LAS DOS DETECTORAS HONRAN LAS MISMAS MARCAS ────────
        //
        // La detectora ESTRICTA acepta `ALCANCE GLOBAL A PROPOSITO:` y
        // `ALCANCE COMPROBADO ARRIBA:` —cada una con su motivo escrito— y esta
        // no las aceptaba. Consecuencia medida: las tres consultas del barrido
        // de autorizaciones vencidas, que cruzan empresas A PROPÓSITO y están
        // marcadas como tal desde hace ciclos, contaban como deuda.
        //
        // Eso no es un detalle: una deuda que incluye casos intencionales NO
        // PUEDE LLEGAR A CERO, y mientras no llega a cero una fuga de verdad
        // se esconde entre ellas. Es la misma razón por la que los trinquetes
        // de este repositorio son listas de nombres y no números.
        //
        // La marca sigue exigiendo motivo —`\S+` después de los dos puntos—,
        // que es lo que distingue una exención revisable de una excusa.
        const marcada = /ALCANCE (GLOBAL A PROPOSITO|COMPROBADO ARRIBA):\s*\S+/
          .test(ventanaDe(fuente, index));
        if (alcanceCerca(fuente, index) || marcada) continue;

        fugas.push({
          archivo: norm,
          linea: lineaDe(fuente, index),
          tablas: tocadas,
          padres: [...new Set(tocadas.flatMap(t => hijas.get(t)))],
          sql: sql.replace(/\s+/g, " ").trim().slice(0, 110),
        });
      }
    }
  }
  return fugas;
}

function detectarFugas() {
  const fugas = [];
  const dirs = ["routes", "services", "db"];

  for (const dir of dirs) {
    for (const rel of archivosJs(dir)) {
      const norm = rel.split(path.sep).join("/");
      if (EXENTOS[norm]) continue;

      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");

      for (const { sql, index } of sqlDe(fuente)) {
        const tablas = acotadasDe(sql);
        if (!tablas.length) continue;

        // Un INSERT no necesita WHERE, pero sí necesita poner la columna.
        const esInsert = /^\s*INSERT\s+(OR\s+\w+\s+)?INTO/i.test(sql);

        // ─── GOS-56 · El filtro armado por el servicio también cuenta ───────
        //
        // El detector buscaba la cadena `organization_id` DENTRO del SQL. Eso
        // obliga a escribir la condición a mano en cada consulta, y es
        // justamente lo que no hay que hacer: `services/tenantScope.js` tiene
        // `filterFor` desde antes para armarla en un solo sitio, y escribirla
        // treinta veces es el problema de las siete copias de la condición de
        // vigencia con otro nombre.
        //
        // Así que una consulta que interpola el fragmento del servicio cuenta
        // como filtrada. Para que esto no se pueda fingir sin querer, se exige
        // LAS DOS cosas: que el SQL interpole `${...sql}` y que CERCA de la
        // consulta se vea de dónde salió ese fragmento —`filtro(req)` o
        // `filterFor(`—. Un `${x.sql}` cualquiera, sin el constructor al lado,
        // sigue contando como fuga.
        //
        // Lo descubrí al registrar las ocho tablas de SST: treinta y una
        // consultas legítimas salieron marcadas, y el patrón que marcaban era
        // el correcto.
        // Sin frontera de palabra y sin distinguir mayúsculas: el fragmento se
        // llama `f.sql` en unos sitios y `condSql` en otros, y `\bsql\b` no
        // casaba con el segundo. Lo descubrí porque dos consultas acotadas
        // seguían saliendo marcadas.
        const interpolaFiltro = /\$\{[^}]*sql[^}]*\}/i.test(sql);
        // GOS-70 · Se acepta también un constructor que recibe un ID y no la
        // petición.
        //
        // Las dos formas de arriba eran las que existían cuando esto se
        // escribió: `filtro(req)` en las rutas y `filterFor(` directo. Pero
        // `services/portOperations.js` NO recibe el objeto del usuario —solo
        // `userId` en las transiciones y `operatorId` en la báscula— así que su
        // constructor es `filtroDe(userId)` y no puede llamarse `filtro(req`.
        //
        // Es un límite del detector y no un hueco: lo que la regla pide es que
        // CERCA de la consulta se vea de dónde salió el fragmento, y
        // `filtroDe(operatorId)` lo muestra tan bien como `filtro(req)`. Lo que
        // sigue sin contar es un `${x.sql}` suelto sin constructor al lado, y
        // hay una prueba de eso más abajo.
        const constructorCerca =
          /\bfiltro\w*\s*\(/.test(ventanaDe(fuente, index)) ||
          /\bfilterFor\s*\(/.test(ventanaDe(fuente, index));

        // GOS-72 · LA EXENCIÓN POR CONSULTA, CON MOTIVO OBLIGATORIO
        //
        // `EXENTOS` es por ARCHIVO y eso es demasiado grueso:
        // `services/entityCreate.js` tiene veintitantas consultas que SÍ deben
        // acotarse y una que no puede.
        //
        // La que no puede es la comprobación de que un código de despacho no se
        // repita. Acotarla permitiría que dos empresas del grupo tuvieran el
        // MISMO `dispatch_code`, y ese código es el consecutivo con el que se
        // reporta un manifiesto al RNDC: dos manifiestos con el mismo número
        // es un problema ante la autoridad, no una comodidad interna.
        //
        // Así que se marca la consulta, no el archivo, y la marca EXIGE motivo:
        // una exención sin explicación es la que nadie revisa. Es la misma
        // forma que `SIN_CAMINO_A_PROPOSITO` usa para las funciones sin ruta.
        // GOS-157 · LA SEGUNDA MARCA: «el alcance se comprobó ARRIBA»
        //
        // `ALCANCE GLOBAL A PROPOSITO` dice «esta consulta NO se acota». Hay un
        // caso distinto y legítimo que esa marca describiría mal: la consulta
        // opera sobre una fila que YA se trajo acotada, o detrás de una guarda
        // que acabó de comprobar la empresa. Volver a filtrar un id ya
        // demostrado no agrega nada, y marcarlo como «global» sería mentir
        // sobre lo que pasa.
        //
        // Exige motivo igual que la otra, y por la misma razón: una exención
        // sin explicación es la que nadie revisa.
        const marcaGlobal = /ALCANCE (GLOBAL A PROPOSITO|COMPROBADO ARRIBA):\s*\S+/
          .test(ventanaDe(fuente, index));

        const mencionaAlcance = /organization_id/i.test(sql) ||
                                (interpolaFiltro && constructorCerca) ||
                                marcaGlobal;

        if (!mencionaAlcance) {
          fugas.push({
            archivo: norm,
            linea: lineaDe(fuente, index),
            tablas,
            tipo: esInsert ? "INSERT sin organization_id" : "consulta sin filtro de organización",
            sql: sql.replace(/\s+/g, " ").trim().slice(0, 120),
          });
        }
      }
    }
  }
  return fugas;
}

test("DETECTOR DE FUGAS: ninguna consulta toca una tabla con alcance sin filtrarla", () => {
  // Esta es la prueba que hace seguro agregar organization_id tabla por tabla.
  // Mientras pase, cada tabla en ORG_SCOPED está filtrada en todas sus
  // consultas. Cuando falle, dirá exactamente dónde.
  //
  // El analizador es estático y por tanto imperfecto: no sigue SQL construido
  // en trozos ni consultas armadas en tiempo de ejecución. No sustituye a las
  // pruebas de aislamiento de más abajo; las complementa encontrando lo que
  // esas no pueden, que es el sitio olvidado.
  const fugas = detectarFugas();

  const detalle = fugas.map(f =>
    `  ${f.archivo}:${f.linea}  [${f.tablas.join(", ")}]  ${f.tipo}\n    ${f.sql}`
  ).join("\n");

  assert.equal(fugas.length, 0,
    `${fugas.length} consulta(s) sin filtro de organización:\n${detalle}`);
});

// Deuda conocida de alcance heredado, con trinquete.
//
// Hoy solo operations_spine tiene alcance aplicado; las otras 233 tablas
// están pendientes y eso está documentado en docs/COLA_DE_TRABAJO.md. Sus
// tablas hijas arrastran la misma situación, así que exigir cero aquí
// bloquearía el suite por una migración ya planificada.
//
// En vez de eso, un trinquete: la deuda queda inventariada y NO PUEDE CRECER.
// Cada tabla que reciba alcance baja este número; nadie puede añadir una
// consulta nueva sin alcance sin que la prueba lo diga.
//
// El número sale de medir, no de estimar. Si baja, hay que bajarlo aquí
// también: dejarlo alto escondería deuda nueva detrás de deuda saldada.
//
// ─── Historial de cambios del tope ───────────────────────────────────────────
//
// Subirlo tiene que costar. Un trinquete que se afloja sin dejar rastro es
// decorativo, así que cada movimiento se anota con fecha y motivo. Si esta
// lista crece más rápido de lo que baja el número, el trinquete dejó de
// servir y hay que migrar en vez de seguir ajustando el tope.
//
//   63  2026-12-07  Medición inicial. Solo operations_spine tiene alcance;
//                   las otras 233 tablas están pendientes (Fase 5).
//   64  2026-12-07  +1 en routes/clientReports.js, de la auditoría de errores
//                   humanos. Migrar ese archivo exige decidir antes si los
//                   perfiles del portal de clientes pertenecen a una
//                   organización, que es parte de la Fase 5 y no un ajuste
//                   suelto. Se sube el tope en lugar de fingir que se arregló.
//   62  2026-12-07  BAJA, y por dos motivos que conviene separar.
//
//                   El primero: `services/einvoicing.js` pasó de 11 a 8.
//                   `recordProviderNumber` y `numberDocument` ahora comprueban
//                   el alcance contra `operations_spine`, que es de donde
//                   `fe_documents` lo hereda. Son dos comprobaciones de
//                   verdad, con prueba.
//
//                   El segundo: el detector CAMBIÓ. Antes eximía el archivo
//                   entero si mencionaba el alcance en cualquier parte; ahora
//                   lo busca a 25 líneas de la consulta.
//
//                   Lo cambié porque descubrí la trampa arreglando un defecto
//                   mío. Había agregado tres consultas en deuda a
//                   `services/einvoicing.js`, y al ir a protegerlas el archivo
//                   pasaba a mencionar el alcance: con la regla anterior el
//                   detector habría dejado de contar las CATORCE y la deuda
//                   habría "bajado" de 64 a 53 sin que nadie arreglara las
//                   once ajenas. Mi arreglo habría tapado deuda de otros.
//
//                   La regla nueva descubrió una consulta más en
//                   `services/operationSpine.js` que una mención distante
//                   estaba eximiendo, y de paso me mostró que mi propia
//                   comprobación estaba eximiendo por vecindad una consulta de
//                   `numberDocument` que yo no protegía. Preferí hacer
//                   verdadera esa exención —agregando ahí la comprobación— a
//                   discutir el tamaño de la ventana.
//
//                   La ventana de líneas no es análisis de verdad: no sigue la
//                   lógica ni sabe de funciones. Pero una comprobación que de
//                   verdad protege a una consulta está escrita junto a ella, y
//                   no cincuenta líneas más arriba.
//   62 -> 63  (2026-12-07, GOS-40) El tope del acumulado de notas crédito.
//
//                   Una sola consulta nueva: la suma de las notas crédito
//                   anteriores contra la misma factura, que es lo que impide que
//                   cinco notas de 300.000 devuelvan millón y medio sobre una
//                   factura de un millón. Sin ella el tope se comprueba nota por
//                   nota y el caso real se escapa.
//
//                   LO QUE SÍ HICE ANTES DE SUBIR EL TOPE
//
//                   El arreglo traía TRES consultas nuevas. Dos eran duplicados
//                   de una que ya existía: `SELECT id, status FROM fe_documents`
//                   se ensanchó a `SELECT *` y se reusa para la moneda, el NIT,
//                   la fecha y el total. De 65 quedó en 63.
//
//                   POR QUÉ ESTA SE QUEDA
//
//                   `fe_documents` no tiene columna de organización: la hereda de
//                   `operations_spine`, y `createDocument` no recibe el usuario.
//                   Pero la suma está acotada a `references_id = ?`, es decir a
//                   las notas de UNA factura, y a esa factura solo se llega
//                   pasando las comprobaciones de referencia. No hay forma de
//                   usarla para leer notas de otra organización.
//
//                   Es el caso en que la heurística tiene razón en general y la
//                   consulta es segura en particular. Lo subo con el motivo
//                   escrito en lugar de inventarle una comprobación de alcance
//                   que no protegería nada.
//   63 -> 38  (2026-12-08, GOS-70) Las cuatro tablas de operación portuaria.
//
//                   `loading_orders`, `truck_visits`, `weight_tickets` y
//                   `warehouse_movements` pasaron a tener columna propia y
//                   entraron en ORG_SCOPED, así que salen de la deuda heredada
//                   en lugar de administrarla: ahora las vigila el detector
//                   ESTRICTO, que exige el filtro en cada consulta.
//
//                   Eran VEINTICINCO fugas —diecisiete en `routes/portOps.js`,
//                   el archivo con más de todo el sistema, y ocho en
//                   `services/portOperations.js`—. La orden de cargue, la visita
//                   del camión, el tiquete de báscula y el movimiento de bodega:
//                   el centro del negocio.
//
//                   POR QUÉ NO SE ACOTARON POR EL PADRE
//
//                   Las cuatro tienen `operation_id` y `operations_spine` sí
//                   tiene organización. Pero el defecto 17 de la auditoría
//                   —nadie escribe `operation_id`— sigue abierto y están todas
//                   en nulo: acotar por el padre no habría protegido nada si el
//                   nulo se deja pasar, y habría apagado el módulo si se
//                   deniega. Lo comprobé antes de construir.
//
// BAJAR EL NÚMERO ES LO QUE PROTEGE LA BAJADA
//
// Si no se baja, la deuda puede volver a crecer hasta el viejo tope sin que
// nada falle. Es la misma disciplina del trinquete de endpoints sin pantalla.
//   38 -> 30  (2026-12-08, GOS-71) `client_operations`.
//
//                   Ocho consultas tocaban la operación que se le reporta al
//                   cliente sin comprobar de qué empresa era. De ella cuelgan
//                   los documentos que el cliente VE y las entregas que se le
//                   hacen, así que acotarla acota las dos: las hijas se
//                   alcanzan solo a través de ella.
//
//                   Mismo caso que el puerto: `client_operations.operation_id`
//                   ni siquiera entra en el INSERT, así que acotar por el padre
//                   no habría protegido nada. Columna propia.
//   30 -> 27  (2026-12-08, GOS-72) `ct_dispatches`, `tariff_settlements` y
//                   `ct_receptions`.
//
//                   Once fugas entre `routes/control-tower.js`,
//                   `services/controlTower.js`, `routes/tariffs.js` y
//                   `services/entityCreate.js`. Un despacho lleva la placa, el
//                   conductor, el flete y la carga: verlo desde otra empresa
//                   del grupo es ver su operación entera. Una liquidación de
//                   tarifa es lo que se le cobra a un cliente.
//
//                   `ct_receptions` ya tenía columna propia desde GOS-66 y sus
//                   consultas ya estaban filtradas: faltaba registrarla, y
//                   mientras no lo estuvo el detector la contaba como deuda
//                   heredada de `ct_dispatches`.
//
//                   LA BAJADA ES MENOR QUE LAS FUGAS CERRADAS, Y ESO ES
//                   CORRECTO: al registrar `ct_dispatches` sus tablas HIJAS
//                   —`ct_delivery_issues`, `ct_rndc_queue`— pasan a contar como
//                   deuda heredada. No es deuda nueva: es deuda que antes
//                   estaba invisible porque el padre tampoco tenía alcance.
//   27 -> 17  (2026-12-08, GOS-73) Las cuatro hijas del despacho terrestre.
//
//                   Diez fugas: el anticipo de flete (plata que sale), la cola
//                   del RNDC (el radicado con el que el conductor responde en
//                   un puesto de control), la novedad de entrega y el evento.
//
//                   DOS TÉCNICAS DISTINTAS, Y LA DIFERENCIA ES LA COLUMNA
//
//                   `ct_events` y `ct_delivery_issues` tienen `dispatch_id`
//                   NOT NULL: la empresa de un evento ES la de su despacho,
//                   siempre. Se acotan POR EL PADRE y no reciben columna
//                   propia, porque escribir el mismo hecho dos veces es cómo
//                   uno de los dos se queda viejo.
//
//                   `ct_advances` y `ct_rndc_queue` lo tienen NULLABLE y de
//                   verdad llega nulo —un anticipo de combustible se pide
//                   antes de que exista el despacho—. Una fila sin padre no
//                   tiene a quién preguntarle de qué empresa es: un JOIN la
//                   volvería invisible y un LEFT JOIN la dejaría visible para
//                   todos. Columna propia.
//
//                   LO QUE ENCONTRÉ DE PASO, Y ERA MÁS GRAVE QUE LA FUGA
//
//                   `enqueueRndc` no recibía el usuario, así que NUNCA
//                   comprobaba que el despacho fuera de quien encola. Con el
//                   número de un despacho ajeno se encolaba contra él, y el
//                   radicado que devolviera el RNDC se iba a escribir en el
//                   manifiesto de otra empresa.
//
//                   `advancesByCarrier` sumaba los anticipos de las cuatro
//                   empresas en una sola cifra por transportadora. Esa cifra
//                   es con la que se le cobra a un transportador lo que no ha
//                   legalizado: mezclarlas no es una fuga de lectura, es un
//                   cobro equivocado.
//
//                   Parte de la bajada es de la señal `filtroDeUsuario` que se
//                   agregó arriba, y está medida y explicada allí: tres
//                   consultas que SÍ comprobaban el alcance contaban como
//                   fuga porque la detectora heredada solo reconocía la forma
//                   de las rutas.
//   17 -> 13  (2026-12-08, GOS-74) El lote de animales, y la visita del
//                   camión. CON ESTO SOLO QUEDA LA FACTURACIÓN ELECTRÓNICA,
//                   que espera una respuesta del dueño: si todas las facturas
//                   que ya existen son de GLV. Una factura emitida no se
//                   reasigna de empresa sin más.
//
//                   `animal_lots` recibió columna propia. La detectora la
//                   contaba como hija de `operations_spine` aunque la tabla NI
//                   SIQUIERA TIENE `operation_id`: no había padre al que
//                   preguntarle. Un dictamen veterinario colgado del lote de
//                   otra empresa haría embarcar a ese lote con un dictamen que
//                   su veterinario nunca emitió.
//
//                   `truck_visit_events` se acota por su visita, que es NOT
//                   NULL, y se le cerró el mismo descuido que a `ct_events`:
//                   el evento se escribía aunque el UPDATE filtrado no tocara
//                   ninguna fila.
//
//                   Y LA CAUSA DE QUE ESTA ÚLTIMA FIGURARA COMO FUGA
//
//                   Tenía el filtro puesto. Lo que pasaba es que el ayudante
//                   estaba COPIADO en cinco servicios bajo dos nombres
//                   —`filtroDe` y `filtroDeUsuario`, mismo cuerpo— y esta
//                   lista de señales reconocía uno solo. Dos nombres para una
//                   cosa es una cosa que se vigila a medias. El cuerpo pasó a
//                   `services/tenantScope.js` y la señal cubre los dos.
//   13 -> 22  (2026-12-08, GOS-83) SUBE, y es la primera vez. Hay que
//                   justificarlo mejor que una bajada.
//
//                   LO QUE PASÓ
//
//                   `authorization_requests` entró en ORG_SCOPED, y con eso
//                   sus tablas HIJAS pasaron a contarse: `authority_notices`
//                   (6) y `authorization_steps` (3). No es deuda nueva: es
//                   deuda que estaba INVISIBLE porque el padre tampoco estaba
//                   registrado. Es el mismo efecto que GOS-72 documentó al
//                   registrar el despacho, solo que esta vez el padre traía
//                   más hijas que fugas cerradas.
//
//                   POR QUÉ NO ES EL TRINQUETE CEDIENDO
//
//                   Me negué a subirlo tres veces en esta sesión —GOS-41,
//                   GOS-51, GOS-52— y preferí acotar la escritura. La
//                   diferencia acá es que medí las nueve, una por una, y
//                   ninguna es una consulta que haya que acotar:
//
//                   SEIS son INSERT de un aviso DIRIGIDO A UNA PERSONA
//                   —`authority_notices.user_id`—, y cinco de las seis no
//                   tienen `request_id` en absoluto: son avisos de firma y de
//                   activación de usuario. La detectora las atribuye a
//                   `authorization_requests` por una clave externa que esas
//                   filas no usan. Acotar por empresa un aviso cuyo
//                   destinatario ya está nombrado no cierra nada.
//
//                   TRES son lecturas de `authorization_steps` dentro de
//                   `dossier` y `sweepOverdue`, alcanzadas DESPUÉS de leer la
//                   solicitud con el filtro puesto —que es justo lo que este
//                   commit agregó—.
//
//                   Lo que SÍ se cerró son las trece consultas de la propia
//                   `authorization_requests`, que la detectora estricta ahora
//                   exige en cada una. El número heredado sube; la superficie
//                   sin proteger baja.
//   22 -> 10  (2026-12-08, GOS-85) La factura electrónica, y CIERRA la deuda
//                   que esperaba al dueño.
//
//                   Diecisiete consultas de `fe_documents` entre
//                   `services/einvoicing.js` y `routes/einvoicing.js`. Era la
//                   última que necesitaba una respuesta que no me correspondía
//                   dar —una factura emitida no se reasigna de empresa sin
//                   más— y el dueño contestó: todas las que existen son de GLV
//                   Services SAS, no de la de Miami.
//
//                   Y al aplicarlo resultó más seguro de lo que parecía: en el
//                   sistema existe UNA sola empresa, así que no hay ninguna
//                   factura que pudiera ser de otra.
//
//                   TRES CONSULTAS SE QUEDAN GLOBALES, CON EL MOTIVO ESCRITO
//
//                   La clave del formulario y el número completo de la factura
//                   tienen UNIQUE de tabla: acotarlas haría que un valor ya
//                   usado por otra empresa no se encontrara, y el choque
//                   saldría como error de base de datos en vez de respuesta.
//                   Y `stuckDocuments` vigila documentos atascados de TODAS
//                   las empresas, porque un documento sin transmitir es una
//                   obligación vencida.
//
//                   LO QUE QUEDA: las diez de la nota de GOS-83, todas
//                   justificadas una por una. No hay ninguna consulta de
//                   tabla acotada sin filtro en todo el sistema.
//   10 -> 10  (2026-12-08, GOS-86) El número no se mueve, pero la REGLA sí, y
//                   eso hay que decirlo porque un trinquete que no se mueve
//                   suele significar que nadie lo miró.
//
//                   Al registrar `suppliers` y agregar
//                   `users.linked_supplier_id`, la detectora declaró a `users`
//                   «hija de suppliers» y la deuda saltó a CIENTO UNO: `users`
//                   se consulta en casi todo el sistema.
//
//                   Ciento uno no es una medición, es un detector roto. La
//                   regla pasó a ser: una tabla que tiene su PROPIA
//                   `organization_id` no hereda el alcance de nadie. `users`
//                   la tiene. La dirección de la llave lo dice: un usuario
//                   REFERENCIA a su proveedor, no pertenece a él.
//
//                   LA COMPOSICIÓN DE LAS DIEZ, HOY, TODAS MEDIDAS:
//
//                   `fe_events` (1) — la bitácora de la factura, escrita
//                   después de leerla con el filtro puesto.
//
//                   `authority_notices` (6) — INSERT de un aviso dirigido a
//                   UNA persona; cinco no tienen `request_id` en absoluto.
//
//                   `authorization_steps` (3) — lecturas alcanzadas después de
//                   leer la solicitud con el filtro puesto.
//
//                   Ninguna es una consulta que haya que acotar, y las diez
//                   están nombradas para que nadie tenga que volver a
//                   averiguarlo.
//   10 -> 11  (2026-12-08, GOS-90) UNA más, y es de la categoría que la nota
//                   de GOS-83 ya dejó medida y nombrada.
//
//                   `services/avisos.js` inserta un aviso en
//                   `authority_notices`, que la detectora atribuye a
//                   `authorization_requests` por una clave externa que esa fila
//                   NO USA: es un aviso de un gasto de caja menor rechazado, sin
//                   `request_id`. Son ya SIETE de esa forma, y las seis
//                   anteriores están nombradas una por una más arriba.
//
//                   POR QUÉ NO SE ACOTA, Y NO ES PEREZA
//
//                   El destinatario está nombrado: `authority_notices.user_id`.
//                   Y la lista de destinatarios se resuelve filtrando `users`
//                   POR EMPRESA antes de insertar —hay prueba de que el jefe de
//                   otra empresa no recibe el aviso—. O sea que el alcance está
//                   aplicado donde importa, en quién lo recibe, y la tabla de
//                   avisos no tiene ni necesita columna de empresa.
//
//                   Agregarle `organization_id = ?` al INSERT de un aviso cuyo
//                   destinatario ya está nombrado no cerraría nada, y haría
//                   creer que la bandeja se acota por empresa cuando se acota
//                   por PERSONA.
//
//                   Lo que la detectora no ve es que el filtro está en
//                   `users`, no en `authority_notices`. Su heurística mira la
//                   consulta y la ventana de líneas, y acá la verdad está una
//                   consulta más atrás. Queda dicho en vez de disimulado.
// ─── GOS-190 · SUBE A 12, Y NO ES UNA FUGA NUEVA ────────────────────────────
//
// La que sube es `ct_advance_settlements` en `legalizacionesDe`, la consulta
// que lista las legalizaciones de un anticipo. Cuelga del id del anticipo, y el
// anticipo se trajo ANTES con `advanceBalance`, que lleva el filtro de empresa
// —esa guarda es de GOS-73, cuando con el número de un anticipo ajeno se veía
// su flete y cuánto le faltaba por legalizar—. Si el anticipo no es de la
// empresa de quien pregunta, `advanceBalance` devuelve nulo y esta función sale
// antes de consultar.
//
// Es la misma forma que las otras dos de este archivo —`advanceBalance` y
// `advancesByCarrier`— y la razón por la que se sube el número en vez de
// ensanchar la heurística: la detectora mira la consulta y su ventana de
// líneas, y acá la verdad está una consulta más atrás. Queda dicho.
//
// Y NO SE QUEDA EN LA PALABRA: hay prueba, por el camino de la API, de que un
// anticipo de otra empresa no se legaliza y no deja nada escrito. Lo aprendí en
// GOS-181: quité una guarda para medir, el marcador que yo mismo había escrito
// encima la excusó, y lo único que lo atrapó fue la prueba de al lado. Un
// marcador es una promesa; la prueba es lo que la hace cierta.
// ─── GOS-251 · SUBE A 13, Y ES LA BITÁCORA DEL FLETAMENTO ───────────────────
//
// La que sube es `charter_audit` en `charterAudit`, de
// `routes/vessel-charter.js`. Entra en la lista porque el registro de
// `charter_fixtures` en `ORG_SCOPED` —hecho en este mismo ciclo— puso al módulo
// bajo vigilancia, y esta función escribe una tabla hija sin mencionar el
// alcance.
//
// POR QUÉ SE SUBE EL NÚMERO EN VEZ DE ACOTAR LA CONSULTA
//
// Es la BITÁCORA. Un `INSERT ... SELECT` acotado que no encuentre el padre no
// escribe la fila y no dice nada, así que un alcance que no se pueda resolver
// se traduciría en una acción hecha SIN RASTRO. Entre una bitácora que pueda
// tener una fila de más y una que pueda PERDER la fila de una operación que sí
// ocurrió, se elige la primera: la bitácora existe para que nadie pueda negar
// lo que hizo.
//
// Y LO QUE SOSTIENE EL MARCADOR ESTÁ MEDIDO, no prometido: las once llamadas
// pasan por `fixturePropio`, `viajePropio` o por el `lastInsertRowid` de una
// fila que la misma petición acaba de crear con la empresa de quien la crea. La
// única que tomaba el id del cuerpo sin comprobarlo era `POST /voyages` —una
// fuga de verdad, no un artefacto— y se cerró en este mismo ciclo con un
// `INSERT ... SELECT` acotado. La encontró esta detectora.
//
// La fila tampoco abre una puerta de lectura: `charter_audit` se lee en dos
// sitios y los dos están acotados por el viaje o el fletamento.
// ─── GOS-272 · LA DEUDA LLEGÓ A CERO ───────────────────────────────────────
//
// Las trece se cerraron así:
//
//   · 2 de `controlTower` —la legalización de un anticipo de flete y la
//     lectura de sus liquidaciones— estaban protegidas por el VECINDARIO: el
//     alcance venía de `advanceBalance`, en otra función. Ahora cada consulta
//     deriva el suyo con `INSERT … SELECT` y un JOIN acotado. Es plata, y una
//     guarda que está en otra función se borra en un refactor sin que nada
//     avise.
//   · 3 de `authority` y 1 de `vessel-charter` y 1 de `users` ya estaban
//     marcadas como globales a propósito, y esta detectora no honraba la
//     marca: ver el comentario de GOS-272 arriba.
//   · 5 de `firmas` y `avisos` son avisos al buzón por persona, y se marcaron
//     con el motivo REAL de cada una, verificado uno por uno: dos por
//     `puedeSobreUsuario`, dos porque una solicitud de firma no puede existir
//     entre empresas distintas —prueba en `administrar-persona-ajena`—, y una
//     porque `jefesDelArea` resuelve los destinatarios con el filtro en su
//     propia consulta.
//
// IGUALDAD ESTRICTA, Y NO `<=`. El trinquete comprobaba `<= 13` y avisaba por
// consola al bajar, igual que el de DDL en rutas que GOS-271 corrigió: nadie
// lee un aviso entre cuatro mil pruebas, así que la deuda podía volver a subir
// hasta el tope viejo sin que nada fallara.
const DEUDA_ALCANCE_HEREDADO = 0;

test("DETECTOR HEREDADO: la deuda de alcance no crece", () => {
  // La fuga que el detector original no vio: las tablas hijas no tienen
  // organization_id, así que su alcance viene del padre y hay que ir a
  // buscarlo. Un archivo que las consulta sin mencionar el alcance en ninguna
  // parte no puede estar comprobándolo.
  const fugas = detectarFugasHeredadas();
  const detalle = fugas.map(f =>
    `  ${f.archivo}:${f.linea}  [${f.tablas.join(", ")}] hija de ${f.padres.join(", ")}`
  ).join("\n");

  assert.equal(fugas.length, DEUDA_ALCANCE_HEREDADO,
    `hay ${fugas.length} consulta(s) sobre una tabla hija sin comprobar el ` +
    `alcance, y el tope es ${DEUDA_ALCANCE_HEREDADO}. Acote la consulta, o ` +
    `escriba la marca con su motivo:\n` +
    `  ALCANCE COMPROBADO ARRIBA: <qué consulta acotada trajo este id>\n` +
    `  ALCANCE GLOBAL A PROPOSITO: <por qué esta consulta no se acota>\n\n${detalle}`);

});

test("la marca de exención sigue exigiendo un MOTIVO", () => {
  // Reemplaza al inventario de planificación, que ya no tiene nada que listar.
  //
  // Lo que queda es la mitad que sostiene todo lo demás: una marca SIN motivo
  // no exime. Si eximiera, cerrar la deuda sería escribir trece comentarios
  // vacíos, y el trinquete pasaría a certificar que nadie escribió nada.
  const conMotivo = /ALCANCE (GLOBAL A PROPOSITO|COMPROBADO ARRIBA):\s*\S+/;
  assert.equal(conMotivo.test("// ALCANCE GLOBAL A PROPOSITO: barrido del sistema"), true);
  assert.equal(conMotivo.test("// ALCANCE COMPROBADO ARRIBA: el fletamento de la consulta"), true);
  assert.equal(conMotivo.test("// ALCANCE GLOBAL A PROPOSITO:"), false,
    "una marca sin motivo no puede eximir a nada");
  assert.equal(conMotivo.test("// ALCANCE GLOBAL A PROPOSITO:   "), false);
  assert.equal(conMotivo.test("// ALCANCE INVENTADO: lo que sea"), false,
    "y una marca que no es ninguna de las dos tampoco");
});

test("hay tablas hijas que vigilar, y se derivan de las claves externas", () => {
  // Si esto diera cero, el detector heredado no estaría mirando nada y
  // pasaría por bueno sin hacer trabajo.
  const hijas = tablasHijas();
  assert.ok(hijas.size >= 10,
    `solo ${hijas.size} tablas hijas: el detector no estaría cubriendo casi nada`);
  for (const t of ["operation_log", "operation_stages", "operation_evidence"]) {
    assert.ok(hijas.has(t), `${t} debería contarse como hija con alcance heredado`);
  }
});

test("el detector heredado reconoce una fuga de verdad", () => {
  // Un detector que nunca encuentra nada no prueba que no haya fugas: prueba
  // que no sabe buscar.
  const malo = 'db.prepare("SELECT * FROM operation_log WHERE operation_id = ?")';
  const sqls = sqlDe(malo);
  assert.equal(sqls.length, 1);
  assert.ok([...tablasDe(sqls[0].sql)].includes("operation_log"));
  assert.ok(!SENALES_DE_ALCANCE.some(re => re.test(malo)),
    "esta consulta no comprueba alcance y el detector debe notarlo");
});

test("el detector encuentra una fuga de verdad cuando la hay", () => {
  // Un detector que nunca encuentra nada no prueba que no haya fugas: prueba
  // que no sabe buscar. Se verifica con una consulta deliberadamente mala.
  const malo = 'db.prepare("SELECT * FROM operations_spine WHERE stage = ?")';
  const sqls = sqlDe(malo);
  assert.equal(sqls.length, 1);

  const tablas = [...tablasDe(sqls[0].sql)];
  assert.ok(tablas.includes("operations_spine"));
  assert.ok(!/organization_id/i.test(sqls[0].sql),
    "esta consulta no filtra, y el detector debe notarlo");
});

test("el detector reconoce el filtro cuando sí está", () => {
  const bueno = 'db.prepare("SELECT * FROM operations_spine WHERE organization_id = ?")';
  const sqls = sqlDe(bueno);
  assert.ok(/organization_id/i.test(sqls[0].sql));
});

test("GOS-70 · el constructor ensanchado no abrió un hueco", () => {
  // AL ACEPTAR `filtroDe(userId)` HAY QUE COMPROBAR QUE NO SE ACEPTA TODO
  //
  // El detector reconoce una consulta como filtrada cuando interpola un
  // fragmento llamado `sql` Y ve cerca de dónde salió. GOS-70 ensanchó la
  // segunda mitad de `filtro(req` a `filtro\w*(` porque
  // `services/portOperations.js` recibe un id y no la petición.
  //
  // Un detector que aprende una excepción puede quedarse ciego, así que se
  // comprueban las dos mitades con el mismo barrido real del archivo.
  const RE_CONSTRUCTOR = /\bfiltro\w*\s*\(/;
  const RE_INTERPOLA = /\$\{[^}]*sql[^}]*\}/i;

  // Las formas que SÍ cuentan: las tres que el sistema usa de verdad.
  for (const forma of ['filtro(req, "lo")', "filtro(req)", "filtroDe(operatorId)",
                       "filtroDe(userId, \"tv\")"]) {
    assert.ok(RE_CONSTRUCTOR.test(forma), `tendría que aceptar: ${forma}`);
  }

  // Y lo que NO cuenta: un fragmento interpolado SIN constructor al lado. Es el
  // caso que haría pasar por filtrada una consulta que no lo está.
  const sueltoSinConstructor = 'db.prepare(`SELECT * FROM truck_visits WHERE ${x.sql}`)';
  assert.ok(RE_INTERPOLA.test(sueltoSinConstructor),
    "interpola un fragmento, eso sí");
  assert.ok(!RE_CONSTRUCTOR.test(sueltoSinConstructor),
    "pero sin constructor al lado NO puede contar como filtrada: si contara, " +
    "cualquier `${x.sql}` fingiría un alcance que nadie construyó");

  // Y una consulta sin nada de eso sigue siendo una fuga evidente.
  const crudo = 'db.prepare("SELECT * FROM truck_visits WHERE id = ?")';
  assert.ok(!RE_INTERPOLA.test(crudo) && !/organization_id/i.test(crudo));
});

test("cada tabla con alcance tiene de verdad la columna", () => {
  // Registrar una tabla en ORG_SCOPED sin que tenga la columna haría que el
  // detector la declare cubierta y que assertOwned falle en ejecución.
  for (const t of ts.ORG_SCOPED) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    assert.ok(cols.includes("organization_id"),
      `${t} está en ORG_SCOPED y no tiene la columna organization_id`);
  }
});

test("las tablas declaradas globales existen y no están también con alcance", () => {
  for (const t of Object.keys(ts.GLOBAL_TABLES)) {
    const existe = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t);
    assert.ok(existe, `${t} se declara global y no existe`);
    assert.ok(!ts.ORG_SCOPED.has(t), `${t} está declarada global y con alcance a la vez`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// AISLAMIENTO CON DATOS
// ─────────────────────────────────────────────────────────────────────────────

let ORG_A, ORG_B, GLV;
let userA, userB, userSinOrg, userPlataforma;
let opA, opB;

function seedUser(username, role, orgId, platform = 0) {
  db.prepare(`INSERT OR IGNORE INTO users
    (username, password, role, name, email, active, organization_id, platform_operator)
    VALUES (?,'x',?,?,?,1,?,?)`)
    .run(username, role, username, `${username}@test.local`, orgId, platform);
  const u = db.prepare("SELECT id, username, role FROM users WHERE username = ?").get(username);
  db.prepare("UPDATE users SET organization_id = ?, platform_operator = ? WHERE id = ?")
    .run(orgId, platform, u.id);
  return u;
}

before(() => {
  GLV = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

  const a = ts.createOrganization({ code: "PUERTO_A", name: "Sociedad Portuaria A",
    country: "CO", kind: "OPERADOR_PORTUARIO" });
  const b = ts.createOrganization({ code: "PUERTO_B", name: "Sociedad Portuaria B",
    country: "CO", kind: "OPERADOR_PORTUARIO" });
  ORG_A = a.id; ORG_B = b.id;

  userA = seedUser("t_a", "SUPER_ADMIN", ORG_A);
  userB = seedUser("t_b", "SUPER_ADMIN", ORG_B);
  userSinOrg = seedUser("t_sin", "SUPER_ADMIN", null);
  userPlataforma = seedUser("t_plat", "DIRECTOR", GLV, 1);

  const ins = db.prepare(`INSERT INTO operations_spine
    (operation_code, organization_id, client_name, product, created_by)
    VALUES (?,?,?,?,?)`);
  opA = ins.run("OP-A-1", ORG_A, "Cliente de A", "Fertilizante", userA.id).lastInsertRowid;
  opB = ins.run("OP-B-1", ORG_B, "Cliente de B", "Cordero", userB.id).lastInsertRowid;
});

test("cada organización ve su propia operación", () => {
  const a = ts.assertOwned(userA, "operations_spine", opA);
  assert.equal(a.ok, true, JSON.stringify(a));
  const b = ts.assertOwned(userB, "operations_spine", opB);
  assert.equal(b.ok, true);
});

test("una organización NO ve la operación de otra", () => {
  const r = ts.assertOwned(userA, "operations_spine", opB);
  assert.equal(r.ok, false);
  assert.equal(r.error, "NOT_FOUND");
});

test("el cruce responde NOT_FOUND y no FORBIDDEN, a propósito", () => {
  // Un 403 confirma que el registro existe, y eso ya es información que no
  // corresponde: un competidor podría recorrer identificadores y saber cuántas
  // operaciones tiene el otro.
  const r = ts.assertOwned(userB, "operations_spine", opA);
  assert.equal(r.error, "NOT_FOUND");
  assert.notEqual(r.error, "FORBIDDEN");
});

test("SUPER_ADMIN de una portuaria NO cruza organizaciones", () => {
  // Es la confusión más probable y la más caras de este modelo: el eje de
  // permisos dice QUÉ puede hacer; el eje de inquilino, SOBRE QUÉ DATOS. El
  // administrador de una portuaria que alquila módulos es administrador de su
  // organización, no de la plataforma.
  assert.equal(userA.role, "SUPER_ADMIN");
  const s = ts.scope(userA);
  assert.equal(s.ok, true);
  assert.equal(s.crossOrg, false, "un SUPER_ADMIN de inquilino no debe cruzar");
  assert.equal(ts.assertOwned(userA, "operations_spine", opB).ok, false);
});

test("el operador de plataforma sí cruza, y queda marcado", () => {
  const s = ts.scope(userPlataforma);
  assert.equal(s.ok, true);
  assert.equal(s.crossOrg, true);
  // Marcado en el resultado para que quien audite sepa que la consulta no
  // estuvo acotada.
  assert.equal(ts.assertOwned(userPlataforma, "operations_spine", opA).crossOrg, true);
  assert.equal(ts.assertOwned(userPlataforma, "operations_spine", opB).ok, true);
});

test("el operador de plataforma es una columna aparte, no un rol", () => {
  // Si fuera un rol, cualquier portuaria que crease un usuario con ese rol
  // cruzaría la frontera.
  const cols = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
  assert.ok(cols.includes("platform_operator"));
  assert.ok(cols.includes("organization_id"));
  // Y empieza apagada para todos menos para quien se marque explícitamente.
  const n = db.prepare("SELECT COUNT(*) n FROM users WHERE platform_operator = 1").get().n;
  assert.equal(n, 1, "solo el usuario de prueba debería estar marcado");
});

// ─── Fallar cerrado ──────────────────────────────────────────────────────────

test("un usuario sin organización no ve nada, no ve todo", () => {
  // La alternativa —devolver todo cuando el alcance es dudoso— convierte un
  // error de configuración en una fuga entre clientes.
  const s = ts.scope(userSinOrg);
  assert.equal(s.ok, false);
  assert.equal(s.error, "USUARIO_SIN_ORGANIZACION");
  assert.match(s.detail, /no es un administrador/);

  assert.equal(ts.assertOwned(userSinOrg, "operations_spine", opA).ok, false);
  assert.equal(ts.assertOwned(userSinOrg, "operations_spine", opB).ok, false);
});

test("la base impide asignar una organización que no existe", () => {
  // Se intentó probar la rama ORGANIZACION_INEXISTENTE de scope() y resultó
  // inalcanzable: la clave externa de users.organization_id lo impide antes.
  //
  // Eso es una garantía más fuerte que la comprobación en código, así que se
  // prueba la garantía. La rama defensiva se conserva porque la clave externa
  // podría estar desactivada en otro despliegue, pero mientras esté activa es
  // la base la que sostiene el invariante.
  assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1,
    "las claves externas deben estar activas: sostienen este invariante");

  assert.throws(() => {
    db.prepare(`INSERT INTO users
      (username, password, role, name, email, active, organization_id)
      VALUES ('t_fantasma','x','SUPER_ADMIN','f','f@test.local',1,99999)`).run();
  }, /FOREIGN KEY/);
});

test("tampoco se puede borrar una organización con usuarios dentro", () => {
  // El otro lado del mismo invariante: si se pudiera borrar, sus usuarios
  // quedarían apuntando al vacío.
  assert.throws(() => {
    db.prepare("DELETE FROM organizations WHERE id = ?").run(ORG_A);
  }, /FOREIGN KEY/);
});

test("una organización suspendida no ve nada", () => {
  db.prepare("UPDATE organizations SET status = 'SUSPENDIDA' WHERE id = ?").run(ORG_B);
  try {
    const s = ts.scope(userB);
    assert.equal(s.ok, false);
    assert.equal(s.error, "ORGANIZACION_NO_ACTIVA");
    assert.equal(s.status, "SUSPENDIDA");
    // Y tampoco ve lo suyo: suspendida es suspendida.
    assert.equal(ts.assertOwned(userB, "operations_spine", opB).ok, false);
  } finally {
    db.prepare("UPDATE organizations SET status = 'ACTIVA' WHERE id = ?").run(ORG_B);
  }
});

test("un usuario inactivo no tiene alcance", () => {
  db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(userA.id);
  try {
    const s = ts.scope(userA);
    assert.equal(s.ok, false);
    assert.equal(s.error, "USUARIO_SIN_ALCANCE");
  } finally {
    db.prepare("UPDATE users SET active = 1 WHERE id = ?").run(userA.id);
  }
});

test("sin usuario no hay alcance", () => {
  for (const u of [null, undefined, {}, { id: null }]) {
    assert.equal(ts.scope(u).ok, false, `falló con ${JSON.stringify(u)}`);
  }
});

test("la organización se lee de la base, no del token", () => {
  // Igual que linked_client_id en middleware/auth.js, y por la misma razón: si
  // a un usuario se le retira la organización, debe surtir efecto de inmediato
  // y no cuando expire su sesión.
  const tokenMentiroso = { id: userA.id, username: "t_a", role: "SUPER_ADMIN",
                           organization_id: ORG_B, platform_operator: 1 };
  const s = ts.scope(tokenMentiroso);
  assert.equal(s.organizationId, ORG_A, "debe ganar la base, no el token");
  assert.equal(s.crossOrg, false, "platform_operator del token no debe surtir efecto");
});

// ─── Filtro para consultas ───────────────────────────────────────────────────

test("filterFor devuelve el fragmento de WHERE y su argumento", () => {
  const f = ts.filterFor(userA);
  assert.equal(f.ok, true);
  assert.equal(f.sql, "organization_id = ?");
  assert.deepEqual(f.args, [ORG_A]);

  const con = ts.filterFor(userA, { alias: "o" });
  assert.equal(con.sql, "o.organization_id = ?");
});

test("el filtro aplicado de verdad separa los datos", () => {
  const f = ts.filterFor(userA);
  const filas = db.prepare(
    `SELECT operation_code FROM operations_spine WHERE ${f.sql}`).all(...f.args);
  const codes = filas.map(r => r.operation_code);
  assert.ok(codes.includes("OP-A-1"));
  assert.ok(!codes.includes("OP-B-1"), "A no debería ver la operación de B");
});

test("el operador de plataforma recibe un filtro vacío, y eso es correcto", () => {
  const f = ts.filterFor(userPlataforma);
  assert.equal(f.ok, true);
  assert.equal(f.sql, "");
  assert.equal(f.crossOrg, true);
});

test("sin alcance no hay filtro que aplicar", () => {
  const f = ts.filterFor(userSinOrg);
  assert.equal(f.ok, false);
});

// ─── Registro de intentos ────────────────────────────────────────────────────

test("el intento de cruzar queda registrado", () => {
  const antes = ts.recentDenials({ limit: 500 }).length;
  ts.assertOwned(userA, "operations_spine", opB, { ip: "203.0.113.9" });
  const despues = ts.recentDenials({ limit: 500 });

  assert.ok(despues.length > antes);
  const d = despues[0];
  assert.equal(d.reason, "OTRA_ORGANIZACION");
  assert.equal(d.user_org_id, ORG_A);
  assert.equal(d.target_org_id, ORG_B);
  assert.equal(d.entity, "operations_spine");
  assert.equal(d.ip, "203.0.113.9");
});

test("registrar una tabla que no está en ORG_SCOPED falla en lugar de pasar", () => {
  // Si assertOwned aceptara cualquier tabla, filtraría por una columna que no
  // existe y la consulta reventaría en ejecución. Mejor fallar claro.
  assert.throws(() => ts.assertOwned(userA, "clients", 1),
    (e) => e.code === "TABLA_SIN_ALCANCE");
});

// ─── Suscripción de módulos: lo que se cobra ─────────────────────────────────

test("un módulo no contratado no se abre", () => {
  const r = ts.moduleActive({ organizationId: ORG_A, moduleCode: "meat-export" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "MODULO_NO_CONTRATADO");
});

test("un módulo contratado y vigente se abre", () => {
  assert.equal(ts.grantModule({ organizationId: ORG_A, moduleCode: "port-ops",
    validFrom: "2026-01-01", validUntil: "2027-12-31" }).ok, true);

  const r = ts.moduleActive({ organizationId: ORG_A, moduleCode: "port-ops",
                              asOf: "2026-12-07" });
  assert.equal(r.ok, true);
});

test("una suscripción vencida no abre el módulo", () => {
  ts.grantModule({ organizationId: ORG_A, moduleCode: "tariffs",
    validUntil: "2026-01-31" });
  const r = ts.moduleActive({ organizationId: ORG_A, moduleCode: "tariffs",
                              asOf: "2026-12-07" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "SUSCRIPCION_VENCIDA");
  assert.equal(r.valid_until, "2026-01-31");
});

test("una suscripción que aún no empieza no abre el módulo", () => {
  ts.grantModule({ organizationId: ORG_A, moduleCode: "agro",
    validFrom: "2027-06-01" });
  const r = ts.moduleActive({ organizationId: ORG_A, moduleCode: "agro",
                              asOf: "2026-12-07" });
  assert.equal(r.error, "SUSCRIPCION_NO_INICIADA");
});

test("un módulo suspendido no se abre aunque la fecha sirva", () => {
  ts.grantModule({ organizationId: ORG_A, moduleCode: "finance",
    validUntil: "2030-01-01" });
  db.prepare(`UPDATE organization_modules SET status = 'SUSPENDIDO'
    WHERE organization_id = ? AND module_code = 'finance'`).run(ORG_A);

  const r = ts.moduleActive({ organizationId: ORG_A, moduleCode: "finance",
                              asOf: "2026-12-07" });
  assert.equal(r.error, "MODULO_SUSPENDIDO");
});

test("conceder un módulo dos veces actualiza, no duplica", () => {
  ts.grantModule({ organizationId: ORG_B, moduleCode: "port-ops", validUntil: "2027-01-01" });
  ts.grantModule({ organizationId: ORG_B, moduleCode: "port-ops", validUntil: "2028-01-01" });

  const filas = db.prepare(`SELECT * FROM organization_modules
    WHERE organization_id = ? AND module_code = 'port-ops'`).all(ORG_B);
  assert.equal(filas.length, 1);
  assert.equal(filas[0].valid_until, "2028-01-01");
});

test("no se concede un módulo que no existe", () => {
  const r = ts.grantModule({ organizationId: ORG_A, moduleCode: "modulo-inventado" });
  assert.equal(r.error, "MODULO_DESCONOCIDO");
});

test("la organización propia tiene todos los módulos", () => {
  const mods = ts.modulesOf(GLV);
  const total = db.prepare("SELECT COUNT(*) n FROM modules").get().n;
  assert.equal(mods.length, total, "GLV debería tener los módulos de la plataforma");
});

// ─── Altas ───────────────────────────────────────────────────────────────────

test("no se crean dos organizaciones con el mismo código", () => {
  const r = ts.createOrganization({ code: "PUERTO_A", name: "Otra" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "CODIGO_EN_USO");
});

test("el código de organización se normaliza a mayúsculas", () => {
  const r = ts.createOrganization({ code: "puerto_c", name: "Sociedad Portuaria C" });
  assert.equal(r.ok, true);
  assert.equal(db.prepare("SELECT code FROM organizations WHERE id = ?").get(r.id).code,
               "PUERTO_C");
});

test("una organización necesita código y nombre", () => {
  assert.equal(ts.createOrganization({ name: "Sin código" }).error,
               "CODIGO_Y_NOMBRE_REQUERIDOS");
  assert.equal(ts.createOrganization({ code: "SIN_NOMBRE" }).error,
               "CODIGO_Y_NOMBRE_REQUERIDOS");
});

test("GLV es una organización como las demás, no un caso especial", () => {
  // Si GLV viviera fuera del modelo, el modelo no estaría probado por quien
  // más lo usa.
  const glv = db.prepare("SELECT * FROM organizations WHERE code = 'GLV'").get();
  assert.ok(glv);
  assert.equal(glv.kind, "PROPIA");
  assert.equal(glv.status, "ACTIVA");
});

test("el tope del trinquete está documentado con su historial", () => {
  // Si alguien sube el número sin anotar por qué, el trinquete deja de
  // significar algo. Esta prueba no puede comprobar la honestidad del motivo,
  // pero sí que exista uno y que la línea del tope actual esté registrada.
  const fs = require("node:fs");
  const fuente = fs.readFileSync(__filename, "utf8");

  const bloque = fuente.slice(fuente.indexOf("Historial de cambios del tope"),
                              fuente.indexOf("const DEUDA_ALCANCE_HEREDADO"));

  assert.ok(bloque.includes(String(DEUDA_ALCANCE_HEREDADO)),
    `el tope actual (${DEUDA_ALCANCE_HEREDADO}) no aparece en el historial: ` +
    "subirlo sin anotar por qué vacía de sentido el trinquete");

  const entradas = (bloque.match(/^\/\/\s+\d+\s+\d{4}-\d{2}-\d{2}/gm) || []).length;
  assert.ok(entradas >= 1, "el historial debe tener al menos la medición inicial");
});

// ─── GOS-157 · EL PUNTO CIEGO: EL NOMBRE DE LA TABLA EN UNA VARIABLE ────────
//
// CÓMO SE ENCONTRÓ
//
// Arreglando una fuga de SST —`ligarHallazgo` escribía en la fila de otra
// empresa— medí si la detectora de arriba la había visto. No la vio: 42 de 42
// en verde con el defecto puesto.
//
// La razón no fue la que supuse. `tablasDe(sql)` extrae el nombre de la tabla
// con `(?:FROM|JOIN|UPDATE|INTO)\s+([a-zA-Z_][a-zA-Z0-9_]*)`, y ante
// `FROM ${tabla}` no extrae NADA: `$` no entra en `[a-zA-Z_]`. La detectora
// concluye que la consulta no toca ninguna tabla acotada y la salta entera.
// No la excusó: no la vio.
//
// Veintisiete consultas del sistema tenían esa forma, y entre ellas había
// TRES FUGAS VIVAS, todas de escritura:
//
//   services/firmas.js        · se firmaba el documento de otra empresa
//   services/operationSpine.js· se metía la pieza de otra empresa al expediente
//   services/supplierInvoices.js · se recibía factura contra la orden de otra
//
// QUÉ PIDE ESTA REGLA
//
// Lo mismo que la de arriba, sin poder nombrar la tabla: que la consulta
// mencione el alcance, que interpole el fragmento con su constructor al lado, o
// que lleve una marca con motivo. No puede saber si la tabla está acotada, así
// que pide la evidencia a todas. Las catorce que quedaron están revisadas una
// por una, con su motivo escrito EN el sitio y no en una lista acá: la lista
// lejos del código es la que se desincroniza.
function tablaInterpoladaSinAlcance() {
  const sinAlcance = [];
  for (const dir of ["routes", "services", "db"]) {
    for (const rel of archivosJs(dir)) {
      const norm = rel.split(path.sep).join("/");
      if (EXENTOS[norm]) continue;
      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
      for (const { sql, index } of sqlDe(fuente)) {
        if (!/(?:FROM|JOIN|UPDATE|INTO)\s+\$\{/i.test(sql)) continue;
        const v = ventanaDe(fuente, index);
        const ok = /organization_id/i.test(sql) ||
                   (/\$\{[^}]*sql[^}]*\}/i.test(sql) &&
                    (/\bfiltro\w*\s*\(/.test(v) || /\bfilterFor\s*\(/.test(v))) ||
                   /ALCANCE (GLOBAL A PROPOSITO|COMPROBADO ARRIBA):\s*\S+/.test(v);
        if (!ok) {
          sinAlcance.push(`${norm}:${lineaDe(fuente, index)}  ` +
                          sql.replace(/\s+/g, " ").trim().slice(0, 100));
        }
      }
    }
  }
  return sinAlcance;
}

test("el detector de tabla interpolada reconoce la forma que ya costó", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y acá ya hubo
  // dos de esos. Antes de creerle el cero de abajo, hay que verlo marcar.
  //
  // Se mide con el CONTEO de sitios del sistema: si la forma dejara de
  // encontrarse, este número caería a cero y el cero de la otra prueba no
  // significaría nada.
  let conLaForma = 0;
  for (const dir of ["routes", "services", "db"]) {
    for (const rel of archivosJs(dir)) {
      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
      for (const { sql } of sqlDe(fuente)) {
        if (/(?:FROM|JOIN|UPDATE|INTO)\s+\$\{/i.test(sql)) conLaForma++;
      }
    }
  }
  assert.ok(conLaForma >= 20,
    `solo ${conLaForma} consultas con el nombre de tabla interpolado. Eran 27 ` +
    `cuando esto se escribió: si el número se derrumbó, o el sistema cambió de ` +
    `forma o este barrido dejó de encontrar las consultas, y en los dos casos ` +
    `hay que mirar antes de confiar en el cero de la prueba siguiente.`);
});

test("ninguna consulta con el nombre de tabla interpolado se queda sin alcance " +
     "ni sin motivo", () => {
  const sin = tablaInterpoladaSinAlcance();
  assert.deepEqual(sin, [],
    `${sin.length} consulta(s) con el nombre de la tabla en una variable, sin ` +
    `alcance y sin motivo. Esta forma es INVISIBLE para el detector de arriba ` +
    `—\`tablasDe\` no saca el nombre de \`FROM \${...}\`— y por ahí pasaron tres ` +
    `fugas de escritura entre empresas.\n\n` +
    `Acote la consulta, o escriba en el sitio una de las dos marcas CON motivo:\n` +
    `  ALCANCE GLOBAL A PROPOSITO: <por qué esta consulta no se acota>\n` +
    `  ALCANCE COMPROBADO ARRIBA: <qué guarda o consulta ya lo demostró>\n\n` +
    `Sitios:\n  ${sin.join("\n  ")}`);
});

// ─── GOS-159 · Una consulta por `id` no se salva con un vecino ajeno ────────
//
// EL DEFECTO QUE LA ORIGINA
//
// `POST /sst/activities/:id/execute` buscaba la actividad del plan anual con
// `WHERE id = ?` y nada más, y la detectora de arriba la dio por acotada: hay
// un `const f = filtro(req);` diecisiete líneas más arriba, en el manejador
// VECINO, que no tiene nada que ver con esa consulta. La regla pide que el
// constructor se vea «cerca», y cerca aceptó un vecino de otro manejador.
//
// Con eso, una empresa marcaba como EJECUTADA una actividad del plan anual de
// otra y le escribía la referencia de evidencia. El plan anual es lo que se
// presenta ante la ARL y el Ministerio.
//
// LA POBLACIÓN, MEDIDA
//
// Saqué todas las consultas que pasan SOLO por esa vecindad —su propio SQL no
// menciona el alcance ni interpola un fragmento—: 102. La mayoría son hijas
// consultadas por el id de su padre ya acotado, que es legítimo.
//
// Las acoté a las que buscan `WHERE id = ?`, que es la forma en que el id llega
// de la PETICIÓN y no de una fila ya traída: quedaron 8. De esas, dos eran
// fugas vivas —la del plan anual y la visibilidad de documentos al cliente, que
// es la única de todo el día que sale del grupo— y seis estaban bien y hoy lo
// dicen con la marca.
//
// POR QUÉ ESTA REGLA Y NO APRETAR LA VENTANA
//
// Apretar la vecindad marcaría consultas legítimas por todo el sistema: hay
// 102, y revisarlas todas es un trabajo con su propia medición. Esta regla
// ataca la forma PELIGROSA —`WHERE id = ?` sobre una tabla acotada— y deja la
// legítima en paz. Un detector que marca código bueno es un detector que
// alguien apaga.
function porIdSinAlcancePropio() {
  const hijas = tablasHijas();
  const sospechosas = [];
  for (const dir of ["routes", "services"]) {
    for (const rel of archivosJs(dir)) {
      const norm = rel.split(path.sep).join("/");
      if (EXENTOS[norm]) continue;
      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
      for (const { sql, index } of sqlDe(fuente)) {
        const toca = [...new Set([...acotadasDe(sql),
                                  ...[...tablasDe(sql)].filter(t => hijas.has(t))])];
        if (!toca.length) continue;
        // La forma peligrosa: la llave es `id`, así que viene de la petición.
        if (!/WHERE\s+(\w+\.)?id\s*=\s*\?/i.test(sql)) continue;
        // Evidencia en la consulta MISMA, no en el vecindario.
        if (/organization_id/i.test(sql)) continue;
        if (/\$\{[^}]*sql[^}]*\}/i.test(sql)) continue;
        // O una marca con motivo, que es una decisión escrita y no una
        // coincidencia de cercanía.
        if (/ALCANCE (GLOBAL A PROPOSITO|COMPROBADO ARRIBA):\s*\S+/
            .test(ventanaDe(fuente, index))) continue;
        sospechosas.push(`${norm}:${lineaDe(fuente, index)} [${toca.join(",")}]  ` +
                         sql.replace(/\s+/g, " ").trim().slice(0, 90));
      }
    }
  }
  return sospechosas;
}

test("hay consultas por id que medir, o esta detectora no mide nada", () => {
  // Sin esto, el cero de la prueba siguiente también sería lo que devuelve un
  // barrido roto. Se cuenta la forma ANTES de aplicar las excusas.
  const hijas = tablasHijas();
  let conLaForma = 0;
  for (const dir of ["routes", "services"]) {
    for (const rel of archivosJs(dir)) {
      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
      for (const { sql } of sqlDe(fuente)) {
        const toca = [...new Set([...acotadasDe(sql),
                                  ...[...tablasDe(sql)].filter(t => hijas.has(t))])];
        if (toca.length && /WHERE\s+(\w+\.)?id\s*=\s*\?/i.test(sql)) conLaForma++;
      }
    }
  }
  assert.ok(conLaForma >= 30,
    `solo ${conLaForma} consultas por id sobre tablas acotadas. Si el número se ` +
    `derrumbó, o el sistema cambió de forma o este barrido dejó de encontrarlas.`);
});

test("ninguna consulta por id sobre una tabla acotada se salva solo por el vecindario",
     () => {
  const sospechosas = porIdSinAlcancePropio();
  assert.deepEqual(sospechosas, [],
    `${sospechosas.length} consulta(s) con \`WHERE id = ?\` sobre una tabla ` +
    `acotada, sin alcance en su propio SQL y sin marca con motivo.\n\n` +
    `La detectora de arriba las da por buenas si hay un \`filtro(\` a menos de ` +
    `25 líneas, y ese constructor puede ser de OTRO manejador. Por ahí pasaron ` +
    `dos fugas de escritura entre empresas, una de ellas visible para el ` +
    `cliente de la otra empresa.\n\n` +
    `Acote la consulta, o escriba la marca con su motivo:\n` +
    `  ALCANCE COMPROBADO ARRIBA: <qué consulta acotada trajo este id>\n` +
    `  ALCANCE GLOBAL A PROPOSITO: <por qué esta consulta no se acota>\n\n` +
    `Sitios:\n  ${sospechosas.join("\n  ")}`);
});

// ─── GOS-161 · El id que llega de la petición, también por una variable ─────
//
// LO QUE ESTA REGLA AGREGA A LA DE GOS-159
//
// Aquella mira `WHERE id = ?`. Pero una consulta puede recibir de la petición
// la llave de su PADRE —`WHERE visit_id = ?`, `WHERE operation_id = ?`— y no
// comprobar ese padre en ninguna parte. Y el id no siempre llega como
// `req.params.id` en el mismo argumento: suele llegar en una variable
// —`const b = req.body` y después `b.visit_id`—, que es la forma en que se me
// pasó.
//
// LO QUE ENCONTRÓ, MEDIDO
//
// De las 94 consultas que pasaban solo por vecindad: con el barrido estrecho
// —`req.` literal en el argumento— salieron 2. Con el ancho —una variable
// asignada desde `req.` en las sesenta líneas de arriba— salieron 8.
//
// Y la del medio era una fuga de verdad por los DOS lados:
// `GET /port-ops/dispatch-sheets` listaba las planillas de las tres empresas
// sin un WHERE, y `POST /dispatch-sheets` colgaba la planilla de la visita de
// otra empresa. Su ruta hermana, el pase de salida, SÍ comprobaba la visita:
// la regla estaba aplicada en una de dos.
//
// SU LÍMITE, DICHO
//
// La heurística de «variable asignada desde req» es tosca: `const b = req.body`
// marca toda consulta que use `b`, aunque el valor venga de otra parte. Por eso
// las siete correctas llevan marca con MOTIVO y no una excepción muda: la marca
// es la decisión escrita de una persona, no una coincidencia del analizador.
function idDeLaPeticionSinPadreComprobado() {
  const hijas = tablasHijas();
  const sospechosas = [];
  for (const dir of ["routes", "services"]) {
    for (const rel of archivosJs(dir)) {
      const norm = rel.split(path.sep).join("/");
      if (EXENTOS[norm]) continue;
      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
      const lineas = fuente.split("\n");
      for (const { sql, index } of sqlDe(fuente)) {
        const toca = [...new Set([...acotadasDe(sql),
                                  ...[...tablasDe(sql)].filter(t => hijas.has(t))])];
        if (!toca.length) continue;
        if (/organization_id/i.test(sql)) continue;
        if (/\$\{[^}]*sql[^}]*\}/i.test(sql)) continue;
        if (/ALCANCE (GLOBAL A PROPOSITO|COMPROBADO ARRIBA):\s*\S+/
            .test(ventanaDe(fuente, index))) continue;

        const cola = fuente.slice(index, index + sql.length + 320);
        const llamada = cola.match(/\)\s*\n?\s*\.\s*(get|all|run|pluck)\s*\(([^;]{0,220})/);
        if (!llamada) continue;
        const args = llamada[2];

        let motivo = /\breq\.(params|body|query)\b/.test(args) ? "req. directo" : null;
        if (!motivo) {
          const ln = fuente.slice(0, index).split("\n").length - 1;
          const arriba = lineas.slice(Math.max(0, ln - 60), ln).join("\n");
          for (const m of args.matchAll(/\b([a-zA-Z_]\w*)\b/g)) {
            const v = m[1];
            if (["Number", "String", "req", "get", "all", "run", "pluck",
                 "params", "body", "query"].includes(v)) continue;
            const asig = new RegExp(
              `(const|let|var)\\s+(\\{[^}]*\\b${v}\\b[^}]*\\}|${v})\\s*=[^;\\n]*\\breq\\.`);
            if (asig.test(arriba)) { motivo = `la variable ${v} viene de req.`; break; }
          }
        }
        if (!motivo) continue;

        sospechosas.push(`${norm}:${lineaDe(fuente, index)} [${toca.join(",")}] ` +
                         `(${motivo})  ${sql.replace(/\s+/g, " ").trim().slice(0, 80)}`);
      }
    }
  }
  return sospechosas;
}

test("el barrido ancho encuentra consultas que medir, o no mide nada", () => {
  // Se cuenta la forma ANTES de las excusas: si el barrido dejara de reconocer
  // la forma de los archivos, el cero de abajo sería el cero de un detector
  // roto, y de esos ya hubo dos acá.
  const hijas = tablasHijas();
  let conLaForma = 0;
  for (const dir of ["routes", "services"]) {
    for (const rel of archivosJs(dir)) {
      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
      for (const { sql, index } of sqlDe(fuente)) {
        const toca = [...new Set([...acotadasDe(sql),
                                  ...[...tablasDe(sql)].filter(t => hijas.has(t))])];
        if (!toca.length) continue;
        const cola = fuente.slice(index, index + sql.length + 320);
        if (/\)\s*\n?\s*\.\s*(get|all|run|pluck)\s*\(/.test(cola)) conLaForma++;
      }
    }
  }
  assert.ok(conLaForma >= 80,
    `solo ${conLaForma} consultas sobre tablas acotadas con su llamada al lado. ` +
    `Eran más de cien cuando esto se escribió: si el número se derrumbó, hay ` +
    `que mirar antes de confiar en el cero de la prueba siguiente.`);
});

test("ninguna consulta recibe de la petición la llave de un padre sin comprobar",
     () => {
  const sospechosas = idDeLaPeticionSinPadreComprobado();
  assert.deepEqual(sospechosas, [],
    `${sospechosas.length} consulta(s) sobre una tabla acotada reciben de la ` +
    `PETICIÓN la llave de su padre, sin alcance en su propio SQL y sin marca ` +
    `con motivo.\n\n` +
    `Por ahí se colaba \`GET /port-ops/dispatch-sheets\`, que listaba las ` +
    `planillas de las tres empresas sin un WHERE, y su POST, que colgaba la ` +
    `planilla de la visita de otra empresa. La ruta hermana —el pase de ` +
    `salida— sí comprobaba la visita: la regla estaba en una de dos.\n\n` +
    `Compruebe el padre con el filtro, o escriba la marca con su motivo:\n` +
    `  ALCANCE COMPROBADO ARRIBA: <qué consulta acotada trajo esta llave>\n` +
    `  ALCANCE GLOBAL A PROPOSITO: <por qué esta consulta no se acota>\n\n` +
    `Sitios:\n  ${sospechosas.join("\n  ")}`);
});

// ─── GOS-165 · LAS ENUMERACIONES DE `users` ─────────────────────────────────
//
// POR QUÉ ESTA REGLA EXISTE, Y POR QUÉ NO REGISTRÉ LA TABLA
//
// `users` tiene `organization_id` y NO está en `ORG_SCOPED`, así que la
// detectora estricta nunca la examina: es la tabla de la que sale la empresa de
// todos los demás y era la única sin vigilancia.
//
// Lo PROBÉ: registrarla pone en rojo CUATRO detectoras y 76 consultas directas,
// de 143 que tocan la tabla. La enorme mayoría son legítimas —buscar a UNA
// persona por su id para poner su nombre en una firma, comprobar una
// contraseña, leer el cargo de quien aprueba— y el cambio toca el inicio de
// sesión, donde un error deja a todo el mundo afuera.
//
// Así que en vez de forzar 76 marcadores, la regla mide la forma PELIGROSA: la
// ENUMERACIÓN. Una consulta que busca a UNA persona por su id o por su nombre
// de usuario no es un directorio; una que devuelve VARIAS, sí.
//
// LO QUE ENCONTRÓ: trece enumeraciones. Dos eran directorios completos
// —`GET /admin/users` con área, país y teléfono, y `GET /firmas/destinatarios`
// con toda la gente activa— y una era un selector de asignación que permitía
// asignarle un lead de una empresa a un comercial de otra.
//
// LAS DEMÁS LLEVAN MARCA CON MOTIVO, y los motivos NO son todos iguales:
//
//   · Seis buscan a quién AVISARLE por su cargo: es la pregunta 12 del dueño,
//     porque acotarlas puede dejar un aviso sin destinatario. No las decido.
//   · El conteo de la guarda de borrado de cargos TIENE que ser global, y
//     acotarlo sería un defecto nuevo: una empresa borraría un cargo que la
//     gente de otra tiene puesto.
//   · El motor de segregación de funciones revisa el sistema entero por
//     definición.
//
// SU LÍMITE, DICHO: no mira los JOIN —`JOIN users` trae el nombre de alguien
// cuya fila ya se acotó— ni las búsquedas por id. Un `WHERE id = ?` con el id
// venido de la petición lo cubre la regla de GOS-161, pero solo para tablas
// REGISTRADAS, así que para `users` ese hueco sigue abierto y está escrito en
// la cola.
function enumeracionesDeUsuarios() {
  const sitios = [];
  for (const dir of ["routes", "services"]) {
    for (const rel of archivosJs(dir)) {
      const norm = rel.split(path.sep).join("/");
      if (EXENTOS[norm]) continue;
      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
      for (const { sql, index } of sqlDe(fuente)) {
        if (!/\bFROM\s+users\b/i.test(sql)) continue;
        // Un JOIN trae el nombre de alguien cuya fila ya se acotó.
        if (/JOIN\s+users/i.test(sql)) continue;
        // Identidad: devuelve UNA persona, no un directorio.
        if (/WHERE[^)]*\b(u\.)?(id|username)\s*=\s*\?/i.test(sql)) continue;
        if (/organization_id/i.test(sql)) continue;
        if (/\$\{[^}]*sql[^}]*\}/i.test(sql)) continue;
        if (/ALCANCE (GLOBAL A PROPOSITO|COMPROBADO ARRIBA):\s*\S+/
            .test(ventanaDe(fuente, index))) continue;
        sitios.push(`${norm}:${lineaDe(fuente, index)}  ` +
                    sql.replace(/\s+/g, " ").trim().slice(0, 88));
      }
    }
  }
  return sitios;
}

test("hay enumeraciones de users que medir, o esta regla no mide nada", () => {
  let conLaForma = 0;
  for (const dir of ["routes", "services"]) {
    for (const rel of archivosJs(dir)) {
      const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
      for (const { sql } of sqlDe(fuente)) {
        if (!/\bFROM\s+users\b/i.test(sql)) continue;
        if (/JOIN\s+users/i.test(sql)) continue;
        if (/WHERE[^)]*\b(u\.)?(id|username)\s*=\s*\?/i.test(sql)) continue;
        conLaForma++;
      }
    }
  }
  assert.ok(conLaForma >= 8,
    `solo ${conLaForma} enumeraciones de users. Eran trece cuando esto se ` +
    `escribió: si el número se derrumbó, hay que mirar antes de confiar en el ` +
    `cero de la prueba siguiente.`);
});

test("ninguna enumeración de users se queda sin alcance ni sin motivo", () => {
  const sitios = enumeracionesDeUsuarios();
  assert.deepEqual(sitios, [],
    `${sitios.length} consulta(s) enumeran la tabla \`users\` sin filtro de ` +
    `empresa y sin marca con motivo.\n\n` +
    `Por ahí salían DOS directorios completos del grupo —uno con área, país y ` +
    `teléfono— y un selector que permitía asignarle un lead de una empresa a ` +
    `un comercial de otra.\n\n` +
    `Acote la consulta, o escriba la marca CON motivo. Y cuide la FORMA de la ` +
    `marca: tiene que ser la cadena exacta seguida de dos puntos. Decorarla ` +
    `—«ALCANCE GLOBAL A PROPOSITO, Y ADEMÁS...:»— la rompe, y eso ya me pasó: ` +
    `un marcador es una cadena de protocolo, no prosa.\n\n` +
    `  ALCANCE GLOBAL A PROPOSITO: <por qué esta lista es del grupo>\n` +
    `  ALCANCE COMPROBADO ARRIBA: <qué fila acotada da la frontera>\n\n` +
    `Sitios:\n  ${sitios.join("\n  ")}`);
});

// ─── GOS-166 · ADMINISTRAR A UNA PERSONA POR SU ID ──────────────────────────
//
// LA FORMA, Y POR QUÉ LA REGLA DE GOS-165 NO LA CUBRÍA
//
// Aquella mide las ENUMERACIONES de `users` —las que devuelven varias personas—
// y deja fuera las búsquedas por id, porque buscar a UNA persona no es un
// directorio. Pero hay un caso que sí importa: la ruta recibe el id DE LA
// PETICIÓN y devuelve —o CAMBIA— datos de esa persona. Con un bucle de ids eso
// es un directorio lento, y si escribe, es administrar a la gente de otra
// empresa.
//
// LO QUE ENCONTRÓ: nueve rutas con esa forma, y CUATRO eran fugas vivas:
//
//   GET   /data-scope/of/:id            su alcance de datos y su nombre
//   GET   /access/users/:id/effective   su permiso efectivo
//   PATCH /admin/users/:id              ESCRITURA: su nombre, correo, área
//   PATCH /quotes/leads/:id/assign      asignarle un lead a un agente ajeno
//
// LA REGLA YA EXISTÍA Y NO ESTABA DISPONIBLE
//
// `authority.js` tenía `puedeSobre` desde GOS-84 y sin exportar. Se mudó a
// `tenantScope.puedeSobreUsuario` —«de qué empresa es esta persona» es una
// pregunta de alcance, no de autoridad— y las nueve rutas llaman a la misma.
// La copia número diez no hacía falta.
//
// SU LÍMITE, DICHO: solo mira lo que la consulta DEVUELVE. Una ruta que reciba
// un id y escriba sin seleccionar nada de la persona no aparece acá; para esas
// está la prueba de conducta `tests/administrar-persona-ajena.test.js`.
function administraPersonaSinGuarda() {
  // Columnas que identifican a una PERSONA. Un `SELECT id` o un `SELECT role`
  // no dicen quién es; un nombre, un usuario o un correo sí.
  const IDENTIFICA = /\b(name|username|email|phone|department|position|country)\b/i;
  const sitios = [];
  for (const rel of archivosJs("routes")) {
    const norm = rel.split(path.sep).join("/");
    if (EXENTOS[norm]) continue;
    const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
    const lineas = fuente.split("\n");
    for (const { sql, index } of sqlDe(fuente)) {
      if (!/\bFROM\s+users\b/i.test(sql)) continue;
      if (/JOIN\s+users/i.test(sql)) continue;
      if (!/WHERE[^)]*\b(u\.)?id\s*=\s*\?/i.test(sql)) continue;
      // Qué devuelve: solo lo que está antes del FROM.
      if (!IDENTIFICA.test(sql.split(/\bFROM\b/i)[0])) continue;
      if (/organization_id/i.test(sql)) continue;
      if (/\$\{[^}]*sql[^}]*\}/i.test(sql)) continue;
      const v = ventanaDe(fuente, index);
      if (/ALCANCE (GLOBAL A PROPOSITO|COMPROBADO ARRIBA):\s*\S+/.test(v)) continue;
      // La guarda compartida cuenta como alcance.
      if (/puedeSobreUsuario\s*\(/.test(v)) continue;

      // ¿El id viene de la petición?
      const cola = fuente.slice(index, index + sql.length + 300);
      const ll = cola.match(/\)\s*\n?\s*\.\s*(get|all)\s*\(([^;]{0,200})/);
      if (!ll) continue;
      let viene = /\breq\.(params|body|query)\b/.test(ll[2]) ? "req. directo" : null;
      if (!viene) {
        const ln = fuente.slice(0, index).split("\n").length - 1;
        const arriba = lineas.slice(Math.max(0, ln - 50), ln).join("\n");
        for (const m of ll[2].matchAll(/\b([a-zA-Z_]\w*)\b/g)) {
          const nom = m[1];
          if (["Number", "String", "req", "get", "all", "params", "body",
               "query", "user", "id"].includes(nom)) continue;
          if (new RegExp(
                `(const|let|var)\\s+(\\{[^}]*\\b${nom}\\b[^}]*\\}|${nom})\\s*=[^;\\n]*\\breq\\.`)
              .test(arriba)) { viene = `la variable ${nom}`; break; }
        }
      }
      if (!viene) continue;
      sitios.push(`${norm}:${lineaDe(fuente, index)} (${viene})  ` +
                  sql.replace(/\s+/g, " ").trim().slice(0, 76));
    }
  }
  return sitios;
}

test("hay rutas que administran personas por id, o esta regla no mide nada", () => {
  const IDENTIFICA = /\b(name|username|email|phone|department|position|country)\b/i;
  let conLaForma = 0;
  for (const rel of archivosJs("routes")) {
    const fuente = fs.readFileSync(path.join(RAIZ, rel), "utf8");
    for (const { sql } of sqlDe(fuente)) {
      if (!/\bFROM\s+users\b/i.test(sql)) continue;
      if (/JOIN\s+users/i.test(sql)) continue;
      if (!/WHERE[^)]*\b(u\.)?id\s*=\s*\?/i.test(sql)) continue;
      if (IDENTIFICA.test(sql.split(/\bFROM\b/i)[0])) conLaForma++;
    }
  }
  assert.ok(conLaForma >= 5,
    `solo ${conLaForma} consultas devuelven la identidad de una persona por su ` +
    `id. Eran nueve cuando esto se escribió: si el número se derrumbó, hay que ` +
    `mirar antes de confiar en el cero de la prueba siguiente.`);
});

test("ninguna ruta administra a una persona por su id sin comprobar la empresa",
     () => {
  const sitios = administraPersonaSinGuarda();
  assert.deepEqual(sitios, [],
    `${sitios.length} ruta(s) reciben un id de usuario DE LA PETICIÓN y ` +
    `devuelven datos de esa persona, sin comprobar su empresa.\n\n` +
    `Con un bucle de ids eso es un directorio lento, y si la ruta ESCRIBE es ` +
    `administrar a la gente de otra empresa: por ahí se editaba la ficha ajena ` +
    `—nombre, correo, área— y se le asignaba un lead a un agente de otra.\n\n` +
    `Use la función compartida, que es la de GOS-84 y contesta ` +
    `«USUARIO_NO_EXISTE» para no revelar qué gente tienen las demás:\n\n` +
    `  const puede = tenant.puedeSobreUsuario(req.user?.id, Number(req.params.id));\n` +
    `  if (!puede.ok) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });\n\n` +
    `Sitios:\n  ${sitios.join("\n  ")}`);
});
