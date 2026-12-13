"use strict";
// GOS-341 · La llave del superusuario funciona, y no se distinguía de la regla.
//
// DE DÓNDE SALIÓ
//
// El dueño pidió un cuarto auditor que haga «las cosas indebidas que un
// funcionario haría»: saltar de un área a otra, darse alta en funciones,
// «despachar un camión y borrarlo del sistema y volver a ingresar el producto».
// Este ciclo recorrió esa pregunta por un camino concreto: **¿se puede devolver
// algo a un estado anterior para deshacer un hecho?**
//
// LO QUE ESTÁ BIEN, y es la mitad del resultado
//
//   · `documents` SÍ tiene máquina de transiciones y SÍ la aplica:
//     `Rechazado` y `Archivado` son terminales, `Activo` solo va a `Cancelado`.
//     El mapa no es un cálculo que nadie consulta.
//   · El rol se RELEE de la base en cada petición —`authenticate` hace
//     `role: user.role` sobre el payload—, así que un token viejo de alguien ya
//     degradado no abre la llave. Es la lección de GOS-97 y está aplicada.
//   · `tariffs` no tiene columna de empresa porque es catálogo del TERMINAL,
//     no de la empresa, así que la consulta sin filtro que vi no es fuga.
//
// EL DEFECTO
//
// Cuatro sitios exceptúan al superusuario, y la excepción es COHERENTE con la
// respuesta 16 del dueño —«solo un superusuario podrá hacerlo»—, así que no se
// quita. Lo que estaba mal es que el resultado queda en la bitácora **idéntico
// a un acto legítimo**:
//
//   1 · `POST /port-ops/loading-orders/:id/authorize` — quien crea la orden de
//       cargue no la autoriza, salvo el superusuario. La bitácora decía
//       `LOADING_ORDER_AUTHORIZE`, igual que cuando autoriza una segunda
//       persona.
//   2 · `POST /tariffs/:id/approve` — una tarifa en vigencia es el precio con el
//       que se le cobra al cliente.
//   3 · `POST /tariffs/settlements/:id/approve` — una liquidación aprobada es
//       lo que se le factura por el paso de su carga.
//   4 · `PATCH /documents/:id/status` — la línea salía `doc_status: Cancelado →
//       Activo`, exactamente igual que una transición permitida. Resucitar un
//       documento cancelado se leía como un cambio de estado cualquiera: el
//       caso que el dueño describió con el camión.
//
// El dato era DERIVABLE —`created_by` y `approved_by` están los dos en la
// fila— y nadie lo derivaba. Es la clase que este proyecto lleva cerrando
// entero: un hecho que el sistema sabe y no dice. La segregación de funciones
// existe para que un control quede por escrito, y una excepción que no se
// distingue de la regla no deja nada por escrito.
//
// NO SE BLOQUEA, SE NOMBRA. Bloquear iría contra la decisión del dueño, y la
// salida correcta es la que GOS-97 ya estableció: la llave abre y queda la
// marca con su nombre.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-llave-super";

const H = require("./helpers/func-harness");

const BASE_DOC = { client: "Comprador del Golfo", client_country: "DZ",
                   destination: "Argel", product: "Urea granulada",
                   product_category: "AGRO", price_per_kg: 0.41,
                   total_value: 10250000, date: "2027-01-15" };

test("ESTE es el defecto: resucitar un documento cancelado no se distinguía", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos341_a", "SUPER_ADMIN");
    const c = await pedir("POST", "/documents",
      { token: jefe.token, body: { ...BASE_DOC, type: "SCO" } });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const id = c.body.id;

    // Primero una transición PERMITIDA: Emitido → Cancelado.
    const cancelar = await pedir("PATCH", `/documents/${id}/status`,
      { token: jefe.token, body: { status: "Cancelado" } });
    assert.equal(cancelar.status, 200, JSON.stringify(cancelar.body));
    assert.ok(!cancelar.body.transicion_fuera_de_la_maquina,
      "Emitido → Cancelado SÍ está permitida: marcarla sería gritar en cada " +
      "transición normal y entonces la marca no significaría nada");

    // Y ahora la que la máquina NO permite: Cancelado no va a ninguna parte.
    const resucitar = await pedir("PATCH", `/documents/${id}/status`,
      { token: jefe.token, body: { status: "Activo" } });
    assert.equal(resucitar.status, 200,
      "la llave del superusuario SIGUE abriendo: bloquear iría contra la " +
      "respuesta 16 del dueño");
    assert.equal(resucitar.body.transicion_fuera_de_la_maquina, true,
      "ESTE es el defecto: la transición pasó y la respuesta no decía que " +
      "estaba fuera de la máquina");
    assert.deepEqual(resucitar.body.transiciones_permitidas, [],
      "y dice cuáles SÍ estaban permitidas: «ninguna, es terminal» es la " +
      "información que explica por qué hizo falta la llave");
    assert.match(String(resucitar.body.aviso_transicion), /superusuario/);

    // La bitácora tiene que decirlo EN LA LÍNEA: un campo que la pantalla no
    // muestra no le dice nada a quien revisa.
    const linea = H.db.prepare(
      `SELECT action FROM audit_log WHERE action LIKE 'doc_status%'
        ORDER BY id DESC LIMIT 1`).get();
    assert.ok(linea, "la transición tiene que dejar línea de bitácora");
    assert.match(linea.action, /FUERA DE LA MAQUINA/,
      `la línea decía «doc_status: Cancelado → Activo» igual que una ` +
      `transición legítima: ${linea.action}`);
  } finally { server.close(); }
});

test("una transición que la máquina prohíbe sigue bloqueada sin la llave", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    // CORPORATE_ADMIN tiene nivel para cambiar estados y NO es superusuario:
    // es el contraste que prueba que la máquina no se aflojó para todos.
    const jefe = H.seed("gos341_b", "SUPER_ADMIN");
    const admin = H.seed("gos341_badm", "CORPORATE_ADMIN");
    const c = await pedir("POST", "/documents",
      { token: jefe.token, body: { ...BASE_DOC, type: "SCO" } });
    const id = c.body.id;
    await pedir("PATCH", `/documents/${id}/status`,
      { token: jefe.token, body: { status: "Cancelado" } });

    const r = await pedir("PATCH", `/documents/${id}/status`,
      { token: admin.token, body: { status: "Activo" } });
    assert.equal(r.status, 400,
      "sin la llave del superusuario la máquina sigue cerrada: este cambio " +
      "agrega una marca, no afloja una regla");
    assert.match(String(r.body.error), /Transición inválida/);

    assert.equal(H.db.prepare("SELECT status FROM documents WHERE id = ?").get(id).status,
      "Cancelado", "y el documento siguió cancelado");
  } finally { server.close(); }
});

test("autorizar la orden de cargue que uno mismo creó queda anotado", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos341_c", "SUPER_ADMIN");

    // Los maestros del puerto, que GOS-335 hizo cargables.
    const defs = await pedir("GET", "/port-ops/masters", { token: jefe.token });
    assert.equal(defs.status, 200, JSON.stringify(defs.body));
    const cat = defs.body.maestros;
    assert.ok(cat && cat.carriers, "el registro de catálogos tiene que venir");

    // Los campos obligatorios salen del REGISTRO DEL SERVIDOR, no escritos a
    // mano. Mi primer intento puso `legal_name` y `document_id` de memoria y el
    // servidor contestó `REQUIRED_FIELDS: ["nit","name"]`. Es la misma lección
    // que la prueba de GOS-335 dejó escrita: la pantalla pide los campos en vez
    // de inventarlos, y la prueba tiene que hacer lo mismo o se desfasa el día
    // que el catálogo cambie.
    const crear = async (kind, extra = {}) => {
      const def = cat[kind];
      assert.ok(def, `el catálogo ${kind} tiene que estar en el registro`);
      const body = { ...extra };
      for (const campo of def.obligatorios) {
        if (body[campo] !== undefined) continue;
        body[campo] = /_id$/.test(campo) ? 1 : `GOS341-${campo}`;
      }
      const r = await pedir("POST", `/port-ops/masters/${kind}`,
        { token: jefe.token, body });
      assert.ok(r.status < 400,
        `${kind} falló con ${JSON.stringify(body)}: ${JSON.stringify(r.body)}`);
      return r.body.id ?? r.body.result?.id;
    };
    const carrier = await crear("carriers");
    const vehicle = await crear("vehicles", { carrier_id: carrier });
    const driver = await crear("drivers", { carrier_id: carrier });

    const orden = await pedir("POST", "/port-ops/loading-orders", {
      token: jefe.token,
      body: { carrier_id: carrier, vehicle_id: vehicle, driver_id: driver,
              product: "Urea granulada", authorized_kg: 34000 } });
    assert.ok(orden.status < 400, `la orden falló: ${JSON.stringify(orden.body)}`);
    const ordenId = orden.body.id ?? orden.body.result?.id;

    // El mismo que la creó la autoriza: pasa por la excepción, y se anota.
    const auth = await pedir("POST", `/port-ops/loading-orders/${ordenId}/authorize`,
      { token: jefe.token, body: {} });
    assert.ok(auth.status < 400, `autorizar falló: ${JSON.stringify(auth.body)}`);
    assert.equal(auth.body.autoaprobacion, true,
      "quien creó la orden es quien la autorizó: antes la bitácora decía " +
      "LOADING_ORDER_AUTHORIZE igual que con una segunda persona");
    assert.equal(auth.body.autoaprobacion_rol, "SUPER_ADMIN",
      "con el rol que usó la excepción, para no tener que leer el código del día");
    assert.match(String(auth.body.aviso_autoaprobacion), /no deja ningún control/);

    const fila = H.db.prepare(
      `SELECT details FROM audit_log WHERE action = 'LOADING_ORDER_AUTHORIZE'
        ORDER BY id DESC LIMIT 1`).get();
    assert.ok(fila, "la autorización tiene que dejar registro");
    assert.match(String(fila.details), /autoaprobacion/,
      `el registro tiene que llevar la marca: ${fila.details}`);
  } finally { server.close(); }
});

test("el ayudante no marca lo que no es autoaprobación", () => {
  // El contrapeso: si marcara de más, la marca dejaría de significar algo y en
  // dos semanas nadie la miraría. Es la misma razón por la que una detectora
  // con falsos positivos se apaga sola.
  const { marcaDeAutoaprobacion } = require("../routes/_helpers");
  const req = { user: { id: 7, role: "SUPER_ADMIN" } };

  assert.deepEqual(marcaDeAutoaprobacion(9, req), {},
    "otro creó, éste aprueba: eso es exactamente lo que la segregación pide");
  assert.deepEqual(marcaDeAutoaprobacion(null, req), {},
    "sin creador conocido no se puede afirmar autoaprobación, y afirmarla " +
    "sería acusar sin dato");
  assert.deepEqual(marcaDeAutoaprobacion(7, { user: {} }), {},
    "sin actor tampoco");

  const m = marcaDeAutoaprobacion(7, req);
  assert.equal(m.autoaprobacion, true);
  assert.equal(m.autoaprobacion_rol, "SUPER_ADMIN");

  // UN SABOTAJE QUE NO MORDIÓ, y por qué no se fabricó una prueba para él.
  //
  // Quitar la primera guarda —`creadorId == null || req.user.id == null`— deja
  // todo verde, y al medir por qué: `Number(null)` es 0 y ningún id de usuario
  // es 0 (SQLite empieza en 1), así que la comparación numérica rechaza igual.
  // La guarda solo cambiaría algo con un creador de id 0 y un actor sin id, que
  // no ocurre.
  //
  // Se queda porque documenta la intención y porque el día que un actor llegue
  // sin id —una llamada interna, un proceso de fondo— `NaN !== NaN` es cierto y
  // la marca no saldría, pero un `0 !== 0` sí la sacaría. Fabricar una prueba
  // de ese caso sería fijar la implementación en vez de la propiedad, así que
  // queda escrito acá y no inventado.

  // El id llega de la base como número y del cuerpo como texto en otros
  // sitios: comparar con === sobre tipos distintos daría «no es
  // autoaprobación» justo cuando lo es.
  assert.equal(marcaDeAutoaprobacion("7", req).autoaprobacion, true,
    "un id que llega como texto tiene que comparar igual: con === estricto " +
    "sobre tipos distintos la marca se perdería en silencio");
});
