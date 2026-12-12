"use strict";
// GOS-86 · El proveedor: alta, tipo, activación y acceso al portal.
//
// LAS REGLAS SON DEL DUEÑO, NO MÍAS. Las tres que gobiernan este archivo:
//
//   «Un proveedor es un ente aparte.»                           (respuesta 2)
//   «El código asignado debe ser su usuario.»                   (regla permanente)
//   «Los proveedores menores no tendrían acceso; los recurrentes
//    podemos darles acceso para que accedan a su información.»  (respuesta 10)

const db = require("../db/database");
const tenant = require("./tenantScope");
const nit = require("../utils/nit");
const fecha = require("../utils/fechaLocal");

const filtroDeUsuario = tenant.filtroDeUsuario;

// ─── Los dos tipos, y lo que cada uno puede ─────────────────────────────────
//
// RECURRENTE  transportadora, contratista de servicio continuo de bajo valor.
//             Portal, a SU propia información.
// MENOR       de un solo día o una semana. Sin acceso.
const TIPOS = ["RECURRENTE", "MENOR"];

// ─── La máquina de activación ───────────────────────────────────────────────
//
// «Un proceso de activación completo, como lo maneja Shell, Móvil, algo
//  similar pero no tan complejo.» Y de la respuesta 3: el proveedor que ya
// tiene acceso al portal ESTÁ REVISADO, o sea que la revisión va antes del
// acceso y no es un trámite posterior.
//
// SUSPENDIDO no es RECHAZADO: uno nunca entró, el otro entró y hay que
// cortarle el acceso sin perder su historia de pagos. Por eso se vuelve a
// ACTIVO y RECHAZADO no.
const ACTIVACION = {
  POSTULADO:   ["EN_REVISION", "RECHAZADO"],
  EN_REVISION: ["ACTIVO", "RECHAZADO"],
  ACTIVO:      ["SUSPENDIDO"],
  SUSPENDIDO:  ["ACTIVO", "RECHAZADO"],
  RECHAZADO:   [],
};

function puedeActivar(desde, hasta) {
  return (ACTIVACION[desde] || []).includes(hasta);
}

// ─── El código: GLV-CO-PRO-<año>-<n> ────────────────────────────────────────
//
// El dueño aprobó esta serie: «así diferenciamos del año del cliente y ya
// tenemos el ISO 9001 coordinando».
//
// POR QUÉ CON TABLA DE SECUENCIA Y NO LEYENDO EL ÚLTIMO CÓDIGO
//
// Leer el máximo de la serie es lo que hace `services/consecutivo.js`, y es
// correcto para once módulos. Acá se usa la tabla de secuencia —como el código
// del cliente— porque incrementar un contador aguanta dos peticiones a la vez
// y leer el último no: dos altas simultáneas leerían el mismo máximo.
//
// El año sale del día de la OPERACIÓN y no del reloj del proceso. Es el
// defecto que GOS-64 cerró en veintitrés sitios: en UTC, el 31 de diciembre
// después de las 19:00 de Bogotá el consecutivo sale en la serie del año
// entrante y la que cierra queda con un hueco.
function siguienteCodigo() {
  const anio = Number(fecha.hoy().slice(0, 4));
  const fila = db.prepare(
    `UPDATE glv_code_sequences SET last_seq = last_seq + 1, updated_at = ?
      WHERE entity_code = 'GLV-CO-PRO' RETURNING last_seq`)
    .get(fecha.ahora());
  if (!fila) throw new Error(
    "GLV-CO-PRO: falta la secuencia en glv_code_sequences");
  return `GLV-CO-PRO-${anio}-${String(fila.last_seq).padStart(5, "0")}`;
}

// La empresa de quien registra. `organizationOf` devuelve un OBJETO: pasarlo
// tal cual a un INSERT guardaría «[object Object]», que es el defecto que
// cometí en GOS-70.
function organizacionDe(userId) {
  // GOS-87 · La fundadora como destinatario de lo que no tiene autor. El
  // cuerpo vive en `tenantScope`: estaba copiado acá y en seis sitios más, y
  // con tres empresas del grupo «la propia» dejó de querer decir «la única».
  if (!userId) return tenant.organizacionFundadora();
  return tenant.organizationOf({ id: userId })?.organizationId
      ?? tenant.organizacionFundadora();
}

function registrar(b = {}, userId = null) {
  const falta = ["legal_name"].filter(c => !b[c]);
  if (falta.length) return { ok: false, error: "CAMPOS_REQUERIDOS", fields: falta };

  const tipo = b.supplier_kind || "MENOR";
  if (!TIPOS.includes(tipo)) {
    return { ok: false, error: "TIPO_INVALIDO", valid: TIPOS,
             detail: "El tipo decide el acceso: RECURRENTE tiene portal y " +
                     "MENOR no. Un tipo inventado dejaría el acceso sin decidir." };
  }

  // ─── EL NIT, ANTES DE INSERTAR ────────────────────────────────────────────
  //
  // Se RECHAZA, no se avisa, y es la misma decisión que el alta de cliente
  // tomó para el defecto 51. Acá el daño es la cuenta por PAGAR: dos
  // expedientes del mismo contribuyente parten el saldo en dos y el cruce de
  // cuentas —que el dueño pidió explícitamente— deja de cuadrar.
  const revision = nit.revisar(b.tax_id, { pais: b.country });
  if (revision.canonico) {
    // ALCANCE GLOBAL A PROPOSITO: tax_id_norm tiene índice único de TABLA
    // —idx_suppliers_tax_norm, parcial sobre los no nulos—, así que «¿ya está
    // este NIT?» es una pregunta global por construcción. Acotarla por empresa
    // haría que un NIT de otra no se encontrara acá y el INSERT reventara
    // contra el índice con un error de base de datos, en vez de un
    // NIT_YA_REGISTRADO que dice qué hacer.
    //
    // EL ÍNDICE ESTÁ COMPROBADO, NO SUPUESTO: en GOS-85 justifiqué una
    // exención igual citando un índice que no existía, y lo cazó una prueba
    // que escribí para fijarlo. Este lo crea el esquema de este mismo commit y
    // tiene prueba que lo fija.
    //
    // La respuesta devuelve el código y la razón social del que ya está,
    // porque es lo que necesita quien captura: no estaba intentando duplicar,
    // estaba intentando encontrarlo.
    // GOS-136 · Contra TODAS las formas que ese NIT podría tener, no solo
    // contra su canónico: el mismo contribuyente se escribe «890.903.938-8»,
    // «8909039388» y «890903938». Acá el daño de no encontrarlo es la cuenta
    // por PAGAR partida en dos.
    const formas = nit.formasComparables(b.tax_id);
    const ya = db.prepare(
      `SELECT id, supplier_code, legal_name FROM suppliers
        WHERE tax_id_norm IN (${formas.map(() => "?").join(",")})
        ORDER BY id LIMIT 1`).get(...formas);
    if (ya) {
      return { ok: false, error: "NIT_YA_REGISTRADO", proveedor: ya,
               detail: `El NIT ${b.tax_id} ya está registrado como ` +
                       `${ya.legal_name}, código ${ya.supplier_code}. Es el mismo ` +
                       `contribuyente: use ese expediente en vez de abrir otro. ` +
                       `Dos expedientes del mismo proveedor parten su saldo en dos.` };
    }
  }

  const code = siguienteCodigo();
  const info = db.prepare(`INSERT INTO suppliers
    (supplier_code, supplier_kind, activation, legal_name, trade_name,
     tax_id, tax_id_norm, country, email, phone, address, ciiu_codes,
     organization_id, application_id, created_by)
    VALUES (?,?, 'POSTULADO', ?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(code, tipo, b.legal_name, b.trade_name ?? null,
         b.tax_id ?? null, revision.canonico ?? null, b.country || "CO",
         b.email ?? null, b.phone ?? null, b.address ?? null,
         b.ciiu_codes ?? null, organizacionDe(userId),
         b.application_id ?? null, userId);

  registrarEvento(info.lastInsertRowid, "POSTULADO",
    `Registrado como ${tipo}`, { userId });

  return { ok: true, id: info.lastInsertRowid, supplier_code: code,
           supplier_kind: tipo, activation: "POSTULADO",
           // El aviso del NIT no bloquea, pero viaja: un aviso que el servicio
           // calcula y no devuelve es un aviso que nadie ve.
           ...(revision.aviso ? { aviso: revision.aviso } : {}) };
}

function registrarEvento(supplierId, kind, detail, { userId = null, visible = 0 } = {}) {
  db.prepare(`INSERT INTO supplier_events
    (supplier_id, event_kind, detail, visible_to_supplier, user_id)
    VALUES (?,?,?,?,?)`).run(supplierId, kind, detail ?? null, visible ? 1 : 0, userId);
}

// ─── Mover la activación ────────────────────────────────────────────────────

function cambiarActivacion({ supplierId, hasta, nota = null, userId = null }) {
  const f = filtroDeUsuario(userId);
  const p = db.prepare(
    `SELECT id, supplier_code, activation, supplier_kind FROM suppliers
      WHERE id = ? AND ${f.sql}`).get(supplierId, ...f.params);
  // Un proveedor de otra empresa responde «no existe»: distinguirlo diría con
  // quién trabaja la otra empresa del grupo.
  if (!p) return { ok: false, error: "PROVEEDOR_NO_EXISTE" };

  if (!ACTIVACION[hasta]) {
    return { ok: false, error: "ESTADO_INVALIDO", valid: Object.keys(ACTIVACION) };
  }
  if (!puedeActivar(p.activation, hasta)) {
    return { ok: false, error: "TRANSICION_INVALIDA", from: p.activation, to: hasta,
             allowed: ACTIVACION[p.activation] || [],
             detail: `Un proveedor ${p.activation} no pasa a ${hasta}.` };
  }

  // Rechazar y suspender exigen motivo. Activar no: el motivo de activar es
  // que cumplió, y eso ya lo dice el estado. Cortarle el acceso a un
  // proveedor sin decir por qué es lo que después nadie puede explicar.
  if ((hasta === "RECHAZADO" || hasta === "SUSPENDIDO") && !nota) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: `Pasar a ${hasta} exige motivo: queda en el expediente y ` +
                     `es lo que se le explica al proveedor.` };
  }

  const fu = filtroDeUsuario(userId);
  db.prepare(`UPDATE suppliers SET activation = ?, activation_note = ?,
      activated_at = CASE WHEN ? = 'ACTIVO' THEN ? ELSE activated_at END,
      activated_by = CASE WHEN ? = 'ACTIVO' THEN ? ELSE activated_by END,
      updated_at = ?
    WHERE id = ? AND ${fu.sql}`)
    .run(hasta, nota ?? null, hasta, fecha.ahora(), hasta, userId,
         fecha.ahora(), supplierId, ...fu.params);

  // El proveedor VE su propio cambio de estado: es lo que le dice si ya puede
  // facturar. Las notas internas de compras no se le muestran.
  registrarEvento(supplierId, `ACTIVACION_${hasta}`, nota, { userId, visible: 1 });

  return { ok: true, supplier_code: p.supplier_code, from: p.activation, to: hasta };
}

// ─── Quién tiene portal ─────────────────────────────────────────────────────
//
// LAS DOS CONDICIONES SON DEL DUEÑO Y SON DISTINTAS:
//
//   ACTIVO       porque «el proveedor que ya tiene acceso al portal está
//                revisado» (respuesta 3);
//   RECURRENTE   porque «los proveedores menores no tendrían acceso»
//                (respuesta 10).
//
// Un proveedor menor ACTIVO no tiene portal, y un recurrente en revisión
// tampoco. Se devuelve el MOTIVO y no solo un falso: quien lo consulte está
// por explicarle a alguien por qué no entra.
function accesoAlPortal(proveedor) {
  if (!proveedor) return { ok: false, error: "PROVEEDOR_NO_EXISTE" };
  if (proveedor.activation !== "ACTIVO") {
    return { ok: false, error: "NO_ACTIVO", activation: proveedor.activation,
             detail: "El acceso al portal exige estar ACTIVO: el proveedor con " +
                     "portal ya pasó la revisión." };
  }
  if (proveedor.supplier_kind !== "RECURRENTE") {
    return { ok: false, error: "NO_RECURRENTE", supplier_kind: proveedor.supplier_kind,
             detail: "Solo los proveedores RECURRENTES tienen portal. Un " +
                     "proveedor menor —de un día o una semana— no accede al " +
                     "sistema." };
  }
  return { ok: true };
}

// ─── El usuario del portal ES el código ─────────────────────────────────────
//
// Regla permanente del dueño, y el mismo patrón que el cliente: contraseña
// aleatoria que nadie conoce, y el proveedor la define con un enlace de un
// solo uso. NUNCA se envía una contraseña temporal.
//
// Y la cuenta que ya existe NO se re-apunta en silencio, que es el defecto que
// GOS-78 cerró en el lado del cliente: si el nombre de usuario ya pertenece a
// otro expediente, se detiene y se dice.
function provisionarPortal({ supplierId, userId = null }) {
  const f = filtroDeUsuario(userId);
  const p = db.prepare(
    `SELECT * FROM suppliers WHERE id = ? AND ${f.sql}`).get(supplierId, ...f.params);
  if (!p) return { ok: false, error: "PROVEEDOR_NO_EXISTE" };

  const puede = accesoAlPortal(p);
  if (!puede.ok) return puede;

  if (!p.email) {
    return { ok: false, error: "CORREO_REQUERIDO",
             detail: "El enlace para definir la contraseña va al correo del " +
                     "proveedor. Sin correo no hay forma de entregarlo." };
  }

  const username = String(p.supplier_code).toLowerCase();
  const ya = db.prepare(
  // ALCANCE GLOBAL A PROPOSITO: busca a alguien por su NOMBRE DE USUARIO, que es
  // único en todo el sistema. Es resolver una identidad, no recorrer un
  // directorio: quien pregunta ya tiene el nombre exacto.
    "SELECT id, role, linked_supplier_id FROM users WHERE username = ?").get(username);
  if (ya && ya.linked_supplier_id !== p.id) {
    return { ok: false, error: "USUARIO_EN_USO",
             detail: `El usuario de portal "${username}" ya pertenece a ` +
                     `${ya.linked_supplier_id == null
                        ? `una cuenta interna con rol ${ya.role}`
                        : `el proveedor ${ya.linked_supplier_id}`}. No se ` +
                     `reasigna la cuenta existente, porque eso le quitaría el ` +
                     `portal y el correo a su dueño.` };
  }

  const crypto = require("node:crypto");
  const bcrypt = require("bcryptjs");
  // Una contraseña que nadie conoce: el proveedor define la suya con el enlace.
  const hash = bcrypt.hashSync(crypto.randomBytes(32).toString("hex"), 10);

  if (ya) {
    db.prepare(`UPDATE users SET role = 'SUPPLIER', email = ?, active = 1,
        linked_supplier_id = ? WHERE id = ?`)
      .run(String(p.email).toLowerCase(), p.id, ya.id);
  } else {
    db.prepare(`INSERT INTO users
      (username, password, role, name, email, first_login, profile_completed,
       linked_supplier_id, active, organization_id)
      VALUES (?,?,'SUPPLIER',?,?,1,1,?,1,?)`)
      .run(username, hash, p.legal_name, String(p.email).toLowerCase(),
           p.id, p.organization_id);
  }

  registrarEvento(p.id, "PORTAL_HABILITADO",
    `Usuario ${username}`, { userId, visible: 1 });

  return { ok: true, username, supplier_code: p.supplier_code };
}

module.exports = {
  TIPOS, ACTIVACION, puedeActivar,
  registrar, cambiarActivacion, accesoAlPortal, provisionarPortal,
  registrarEvento, siguienteCodigo,
};
