"use strict";
// GOS-86 · El proveedor como ente aparte.
//
// LO QUE EL DUEÑO DECIDIÓ, Y QUE ESTABA PARANDO EL MÓDULO
//
// > «Un proveedor es un ente aparte. A estos se les debe pagar, cruzar
// >  cuentas, cumplidos, facturas, inspecciones de entregas, tareas cumplidas,
// >  informes, deducciones, anticipos y saldos.»
//
// Y el acceso depende del TIPO, no de ser proveedor:
//
// > «Los proveedores menores no tendrían acceso: son proveedores menores de un
// >  solo día o semana. Los recurrentes podemos darles acceso para que accedan
// >  a su información.»
//
// Estas pruebas fijan las reglas de él, no las mías. Donde hay una decisión
// técnica que difiere, está dicho en el comentario.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-proveedores";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const sp = require("../services/suppliers");

let seq = 0;
function organizacion(code) {
  return db.prepare(`INSERT INTO organizations
    (code, name, legal_name, kind, base_currency)
    VALUES (?,?,?,'PROPIA','COP')`)
    .run(code, `Empresa ${code}`, `${code} SAS`).lastInsertRowid;
}
function usuario(nombre, org) {
  const u = `pv_${nombre}_${++seq}`;
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`).run(u, nombre, `${u}@t.local`, org);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
const ORG_B = organizacion("PV86");
const ANA = usuario("ana", ORG_A);
const BETO = usuario("beto", ORG_B);

const base = (over = {}) => ({
  legal_name: "Transportes del Caribe SAS", email: "pagos@caribe.test",
  country: "CO", ...over });

// ─── El código y la empresa ─────────────────────────────────────────────────

test("el proveedor nace con su código de serie propia y su empresa", () => {
  const r = sp.registrar(base({ supplier_kind: "RECURRENTE" }), ANA);
  assert.ok(r.ok, JSON.stringify(r));

  // La serie que el dueño aprobó: «así diferenciamos del año del cliente y ya
  // tenemos el ISO 9001 coordinando».
  assert.match(r.supplier_code, /^GLV-CO-PRO-\d{4}-\d{5}$/);

  const fila = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(r.id);
  assert.equal(fila.organization_id, ORG_A);
  assert.equal(fila.activation, "POSTULADO");
});

test("la serie avanza y no repite", () => {
  const a = sp.registrar(base({ legal_name: "Uno" }), ANA);
  const b = sp.registrar(base({ legal_name: "Dos" }), ANA);
  assert.notEqual(a.supplier_code, b.supplier_code);
  // Y usa tabla de SECUENCIA, no el máximo de la serie: incrementar un
  // contador aguanta dos peticiones a la vez y leer el último código no.
  const n = (c) => Number(c.split("-").pop());
  assert.equal(n(b.supplier_code), n(a.supplier_code) + 1);
});

test("el año del código sale del día de la operación, no del reloj del proceso", () => {
  // Es el defecto que GOS-64 cerró en veintitrés sitios: en UTC, el 31 de
  // diciembre después de las 19:00 de Bogotá el consecutivo sale en la serie
  // del año entrante y la que cierra queda con un hueco.
  const fecha = require("../utils/fechaLocal");
  const r = sp.registrar(base({ legal_name: "Año" }), ANA);
  assert.ok(r.supplier_code.includes(`-${fecha.hoy().slice(0, 4)}-`));
});

// ─── El NIT, que es la cuenta por pagar ─────────────────────────────────────

test("dos proveedores con el mismo NIT se rechazan, no se avisan", () => {
  // Misma decisión que el alta de cliente para el defecto 51, y acá el daño es
  // la cuenta por PAGAR: dos expedientes del mismo contribuyente parten el
  // saldo en dos y el cruce de cuentas —que el dueño pidió— deja de cuadrar.
  const uno = sp.registrar(base({ legal_name: "Mismo NIT SAS", tax_id: "901111111-1" }), ANA);
  assert.ok(uno.ok, JSON.stringify(uno));

  const dos = sp.registrar(base({ legal_name: "Otro nombre SAS", tax_id: "901111111-1" }), ANA);
  assert.equal(dos.ok, false);
  assert.equal(dos.error, "NIT_YA_REGISTRADO");
  // La respuesta trae el que ya está: quien captura no estaba intentando
  // duplicar, estaba intentando encontrarlo.
  assert.equal(dos.proveedor.supplier_code, uno.supplier_code);
});

test("GOS-136: el mismo NIT con y sin dígito de verificación SÍ choca", () => {
  // ESTA PRUEBA ERA LO CONTRARIO, Y ESTABA PUESTA PARA QUE SE VOLTEARA
  //
  // Decía «HUECO MEDIDO: ... NO choca», con la instrucción de borrarla cuando
  // el arreglo llegara. Llegó: el canónico ya no se lleva el dígito de
  // verificación pegado, y además la comprobación pregunta por TODAS las formas
  // que ese NIT podría tener.
  //
  // Lo que desbloqueó el arreglo fue la respuesta C5 del dueño —«mantener el
  // primero y detener la activación del nuevo informando NIT en uso»—: lo que
  // faltaba no era la técnica, era saber cuál de los dos expedientes sobrevive.
  const conDV = sp.registrar(base({ legal_name: "Con DV SAS", tax_id: "902222222-3" }), ANA);
  assert.ok(conDV.ok, JSON.stringify(conDV));

  const sinDV = sp.registrar(base({ legal_name: "Sin DV SAS", tax_id: "902222222" }), ANA);
  assert.equal(sinDV.ok, false,
    "el mismo contribuyente escrito sin su dígito tiene que detenerse");
  assert.equal(sinDV.error, "NIT_YA_REGISTRADO");
  assert.equal(sinDV.proveedor.legal_name, "Con DV SAS",
    "y la respuesta trae el expediente que YA está, que es lo que el dueño " +
    "pidió: informar el NIT en uso y quién lo tiene");

  // Y al revés: registrado sin dígito, se escribe con dígito.
  const pelado = sp.registrar(base({ legal_name: "Pelado SA", tax_id: "811004530" }), ANA);
  assert.ok(pelado.ok, JSON.stringify(pelado));
  const vestido = sp.registrar(base({ legal_name: "Vestido SA", tax_id: "811004530-2" }), ANA);
  assert.equal(vestido.ok, false, "la forma inversa también tiene que detenerse");
  assert.equal(vestido.error, "NIT_YA_REGISTRADO");

  // Y el de corrido, que es la otra mitad del defecto 51.
  const corrido = sp.registrar(base({ legal_name: "Corrido SA", tax_id: "8110045302" }), ANA);
  assert.equal(corrido.ok, false, "«8110045302» es el mismo contribuyente");
});

test("GOS-136: dos contribuyentes DISTINTOS siguen pudiendo registrarse", () => {
  // El piso de la prueba de arriba, y la mitad que de verdad me preocupaba:
  // ampliar la comparación no puede fusionar a dos que no son el mismo. Con la
  // salida que descarté —quitarle el último dígito a todo número de diez
  // cifras cuyo dígito cuadre— una cédula de diez dígitos se habría comido el
  // expediente de un NIT una de cada once veces.
  assert.ok(sp.registrar(base({ legal_name: "Distinto Uno SA", tax_id: "900111111-1" }), ANA).ok);
  assert.ok(sp.registrar(base({ legal_name: "Distinto Dos SA", tax_id: "900222222-2" }), ANA).ok);
});

test("el NIT tiene índice único de TABLA, que es lo que justifica la consulta global", () => {
  // En GOS-85 justifiqué una exención igual citando un índice que no existía.
  // Esta prueba fija el de verdad, para que la justificación no vuelva a
  // apoyarse en una suposición.
  const indices = db.prepare("PRAGMA index_list(suppliers)").all();
  const unico = indices.some(i => i.unique === 1 &&
    db.prepare(`PRAGMA index_info(${i.name})`).all().some(c => c.name === "tax_id_norm"));
  assert.ok(unico,
    "`tax_id_norm` perdió su índice único: entonces la comprobación global del " +
    "NIT en `services/suppliers.js` ya no tiene motivo y hay que acotarla");
});

test("un proveedor sin NIT es legítimo y no choca con otro sin NIT", () => {
  // Personas naturales no obligadas, proveedores del exterior. El índice es
  // PARCIAL por eso, y en SQLite varios nulos no violan un único.
  assert.ok(sp.registrar(base({ legal_name: "Sin NIT A" }), ANA).ok);
  assert.ok(sp.registrar(base({ legal_name: "Sin NIT B" }), ANA).ok);
});

// ─── El tipo decide el acceso ───────────────────────────────────────────────

test("un tipo inventado se rechaza: dejaría el acceso sin decidir", () => {
  const r = sp.registrar(base({ supplier_kind: "GRANDE" }), ANA);
  assert.equal(r.ok, false);
  assert.equal(r.error, "TIPO_INVALIDO");
  assert.deepEqual(r.valid, ["RECURRENTE", "MENOR"]);
});

test("un proveedor MENOR activo NO tiene portal", () => {
  // «Los proveedores menores no tendrían acceso: son proveedores menores de un
  // solo día o semana.» Estar activo no alcanza: el tipo también manda.
  const r = sp.registrar(base({ legal_name: "Menor SAS", supplier_kind: "MENOR" }), ANA);
  sp.cambiarActivacion({ supplierId: r.id, hasta: "EN_REVISION", userId: ANA });
  sp.cambiarActivacion({ supplierId: r.id, hasta: "ACTIVO", userId: ANA });

  const p = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(r.id);
  const acceso = sp.accesoAlPortal(p);
  assert.equal(acceso.ok, false);
  assert.equal(acceso.error, "NO_RECURRENTE");
  // Y dice POR QUÉ: quien lo consulte está por explicárselo a alguien.
  assert.match(acceso.detail, /un día o una semana/);
});

test("un proveedor RECURRENTE sin revisar tampoco tiene portal", () => {
  // «El proveedor que ya tiene acceso al portal está revisado: sabemos su
  // actividad, códigos CIIU, todo.» La revisión va ANTES del acceso.
  const r = sp.registrar(base({ legal_name: "Sin revisar SAS", supplier_kind: "RECURRENTE" }), ANA);
  const p = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(r.id);
  const acceso = sp.accesoAlPortal(p);
  assert.equal(acceso.ok, false);
  assert.equal(acceso.error, "NO_ACTIVO");
});

test("RECURRENTE y ACTIVO sí tiene portal, y su usuario ES su código", () => {
  // Regla permanente del dueño: «el código asignado al cliente o proveedor
  // debe ser su usuario».
  const r = sp.registrar(base({ legal_name: "Recurrente SAS", supplier_kind: "RECURRENTE",
                                email: "pagos@recurrente.test" }), ANA);
  sp.cambiarActivacion({ supplierId: r.id, hasta: "EN_REVISION", userId: ANA });
  sp.cambiarActivacion({ supplierId: r.id, hasta: "ACTIVO", userId: ANA });

  const prov = sp.provisionarPortal({ supplierId: r.id, userId: ANA });
  assert.ok(prov.ok, JSON.stringify(prov));
  assert.equal(prov.username, r.supplier_code.toLowerCase());

  const cuenta = db.prepare("SELECT role, linked_supplier_id, active FROM users WHERE username = ?")
    .get(prov.username);
  assert.equal(cuenta.role, "SUPPLIER");
  assert.equal(cuenta.linked_supplier_id, r.id);
  assert.equal(cuenta.active, 1);
});

test("sin correo no se habilita el portal: no hay dónde entregar el enlace", () => {
  // La contraseña la define el proveedor con un enlace de un solo uso. Nunca
  // se envía una contraseña temporal, que es el patrón del cliente.
  const r = sp.registrar({ legal_name: "Sin correo SAS", supplier_kind: "RECURRENTE",
                           country: "CO" }, ANA);
  sp.cambiarActivacion({ supplierId: r.id, hasta: "EN_REVISION", userId: ANA });
  sp.cambiarActivacion({ supplierId: r.id, hasta: "ACTIVO", userId: ANA });
  assert.equal(sp.provisionarPortal({ supplierId: r.id, userId: ANA }).error,
    "CORREO_REQUERIDO");
});

// ─── La máquina de activación ───────────────────────────────────────────────

test("no se salta la revisión: POSTULADO no pasa directo a ACTIVO", () => {
  const r = sp.registrar(base({ legal_name: "Salto SAS" }), ANA);
  const x = sp.cambiarActivacion({ supplierId: r.id, hasta: "ACTIVO", userId: ANA });
  assert.equal(x.ok, false);
  assert.equal(x.error, "TRANSICION_INVALIDA");
  assert.deepEqual(x.allowed, ["EN_REVISION", "RECHAZADO"]);
});

test("rechazar y suspender exigen motivo; activar no", () => {
  // Cortarle el acceso a un proveedor sin decir por qué es lo que después
  // nadie puede explicar. El motivo de activar es que cumplió, y eso lo dice
  // el estado.
  const r = sp.registrar(base({ legal_name: "Motivo SAS", supplier_kind: "RECURRENTE" }), ANA);
  assert.equal(sp.cambiarActivacion({ supplierId: r.id, hasta: "RECHAZADO", userId: ANA }).error,
    "MOTIVO_REQUERIDO");

  sp.cambiarActivacion({ supplierId: r.id, hasta: "EN_REVISION", userId: ANA });
  assert.ok(sp.cambiarActivacion({ supplierId: r.id, hasta: "ACTIVO", userId: ANA }).ok,
    "activar no debería exigir motivo");

  assert.equal(sp.cambiarActivacion({ supplierId: r.id, hasta: "SUSPENDIDO", userId: ANA }).error,
    "MOTIVO_REQUERIDO");
});

test("un suspendido vuelve a ACTIVO; un rechazado no vuelve", () => {
  // No es lo mismo: uno entró y hay que cortarle el acceso sin perder su
  // historia de pagos, el otro nunca entró.
  const r = sp.registrar(base({ legal_name: "Suspendido SAS", supplier_kind: "RECURRENTE" }), ANA);
  sp.cambiarActivacion({ supplierId: r.id, hasta: "EN_REVISION", userId: ANA });
  sp.cambiarActivacion({ supplierId: r.id, hasta: "ACTIVO", userId: ANA });
  assert.ok(sp.cambiarActivacion({ supplierId: r.id, hasta: "SUSPENDIDO",
                                   nota: "póliza vencida", userId: ANA }).ok);
  assert.ok(sp.cambiarActivacion({ supplierId: r.id, hasta: "ACTIVO", userId: ANA }).ok);

  const otro = sp.registrar(base({ legal_name: "Rechazado SAS" }), ANA);
  sp.cambiarActivacion({ supplierId: otro.id, hasta: "RECHAZADO",
                         nota: "no cumple", userId: ANA });
  assert.deepEqual(sp.ACTIVACION.RECHAZADO, []);
});

test("el proveedor VE su propio cambio de estado, no las notas internas", () => {
  // Es lo que le dice si ya puede facturar.
  const r = sp.registrar(base({ legal_name: "Visible SAS" }), ANA);
  sp.cambiarActivacion({ supplierId: r.id, hasta: "EN_REVISION", userId: ANA });
  sp.registrarEvento(r.id, "NOTA_INTERNA", "revisar póliza con compras", { userId: ANA });

  const suyos = db.prepare(
    "SELECT event_kind FROM supplier_events WHERE supplier_id = ? AND visible_to_supplier = 1")
    .all(r.id).map(e => e.event_kind);
  assert.ok(suyos.includes("ACTIVACION_EN_REVISION"));
  assert.ok(!suyos.includes("NOTA_INTERNA"),
    "la nota interna de compras no se le muestra al proveedor");
});

// ─── La frontera entre empresas ─────────────────────────────────────────────

test("el proveedor de otra empresa responde que no existe", () => {
  // Con quién trabaja una empresa del grupo, qué le paga y qué le debe es
  // suyo. Y «no existe» en vez de «es de otra»: distinguirlo diría con quién
  // trabaja la otra.
  const r = sp.registrar(base({ legal_name: "De Beto SAS" }), BETO);
  assert.equal(sp.cambiarActivacion({ supplierId: r.id, hasta: "EN_REVISION", userId: ANA }).error,
    "PROVEEDOR_NO_EXISTE");
  assert.equal(sp.provisionarPortal({ supplierId: r.id, userId: ANA }).error,
    "PROVEEDOR_NO_EXISTE");

  // Y no se movió.
  assert.equal(db.prepare("SELECT activation FROM suppliers WHERE id = ?").get(r.id).activation,
    "POSTULADO");
});

test("una cuenta de portal que ya existe NO se le quita a su dueño", () => {
  // Es el defecto que GOS-78 cerró en el lado del cliente: si el usuario ya
  // pertenece a otro expediente, se detiene y se dice, en vez de re-apuntar la
  // cuenta y cambiarle el correo —con el que se pide la contraseña—.
  const r = sp.registrar(base({ legal_name: "Choque SAS", supplier_kind: "RECURRENTE",
                                email: "a@choque.test" }), ANA);
  sp.cambiarActivacion({ supplierId: r.id, hasta: "EN_REVISION", userId: ANA });
  sp.cambiarActivacion({ supplierId: r.id, hasta: "ACTIVO", userId: ANA });

  // Alguien ya tiene ese nombre de usuario, apuntando a OTRO proveedor.
  //
  // El otro proveedor tiene que EXISTIR: mi primera versión usaba el id 999999
  // y reventó con «FOREIGN KEY constraint failed». Un arnés que siembra una
  // fila que la base no admite no prueba nada, y es el defecto que el detector
  // de GOS-82 persigue.
  const otroProveedor = sp.registrar(base({ legal_name: "Dueño original SAS" }), ANA);
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,linked_supplier_id, organization_id)
    VALUES (?,'x','SUPPLIER','Otro','otro@t.local',1,?, (SELECT id FROM organizations WHERE code='GLV'))`)
    .run(r.supplier_code.toLowerCase(), otroProveedor.id);

  const x = sp.provisionarPortal({ supplierId: r.id, userId: ANA });
  assert.equal(x.ok, false);
  assert.equal(x.error, "USUARIO_EN_USO");

  // El correo del dueño original quedó intacto.
  assert.equal(db.prepare("SELECT email FROM users WHERE username = ?")
    .get(r.supplier_code.toLowerCase()).email, "otro@t.local");
});

// ─── Lo que esto corrige del sistema de antes ───────────────────────────────

test("el proveedor ya no es una fila en clients con tipo comprador", () => {
  // El defecto que la auditoría de portales dejó anotado: `POST /clients/kyc`
  // validaba `submission_type` contra CLIENT/SUPPLIER/BROKER, lo archivaba en
  // `kyc_submissions` y después insertaba con `type` fijo en 'buyer'.
  //
  // Ahora hay dónde ponerlo. Esta prueba fija que la tabla existe y que el
  // vínculo del usuario es PROPIO y no el del cliente: un proveedor no es un
  // cliente, y una transportadora que también nos compra tendría los dos.
  const cols = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
  assert.ok(cols.includes("linked_supplier_id"));
  assert.ok(cols.includes("linked_client_id"),
    "las dos columnas conviven: un tercero puede ser cliente Y proveedor");
});

test("la llave foránea a la postulación FUNCIONA, que no era obvio", () => {
  // `supplier_applications` se creaba dentro de `routes/suppliers.js`, o sea
  // un DDL que solo corre si la ruta se monta. Con `foreign_keys` en 1, toda
  // alta con `application_id` reventaba con «no such table», un error que no
  // dice nada de su causa. La definición pasó al esquema, idéntica.
  assert.equal(db.pragma("foreign_keys", { simple: true }), 1,
    "si las llaves dejan de aplicarse, esta prueba ya no mide nada");

  const app = db.prepare(`INSERT INTO supplier_applications
    (glv_code, retry_id, kind, company, email, payload_hash, data)
    VALUES (?,?,'supplier','Postulada','p@t.local','h','{}')`)
    .run(`APP-${++seq}`, `RETRY-${seq}`).lastInsertRowid;

  const r = sp.registrar(base({ legal_name: "Desde postulación SAS",
                                application_id: app }), ANA);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(db.prepare("SELECT application_id FROM suppliers WHERE id = ?")
    .get(r.id).application_id, app);
});
