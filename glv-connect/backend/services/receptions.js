"use strict";
// GOS-66 · Registrar lo que llegó, y que de ahí salga el reclamo.
//
// El motivo largo está en `db/schema/receptions.js`. Lo que importa acá es la
// decisión de diseño, que es una sola:
//
//   LA NOVEDAD NO SE CREA DE NUEVO: SE CREA POR LA VÍA QUE YA EXISTE.
//
// `entityCreate.createIssue` ya valida el tipo contra la lista cerrada,
// comprueba las fechas, evalúa el plazo del artículo 1028, aplica la tolerancia
// según la medida de la carga y sugiere el responsable por el lugar. Escribir
// una segunda ruta a `ct_delivery_issues` desde acá sería la octava copia de una
// regla, y este repositorio ya sabe cómo acaba eso.
//
// Lo que esta capa aporta es el DATO que faltaba: cuánto llegó. La diferencia
// se calcula, no se teclea.
//
// LO QUE NO DECIDO, Y POR QUÉ
//
// Un faltante NO bloquea el registro del acta ni el cierre del despacho. Si
// debería es una regla del negocio: puede haber un acuerdo con la
// transportadora, una tolerancia pactada por cliente, o una instrucción de
// recibir bajo protesta. Bloquear por una regla que no puedo citar dejaría una
// entrega sin acta, que es peor que una entrega con acta y novedad.
//
// Y un SOBRANTE —llegó más de lo despachado— se registra igual. Puede ser un
// error de conteo al cargar, carga de otro cliente, o un despacho mal digitado.
// Las tres hay que verlas; cuál de ellas obliga a devolver mercancía es decisión
// del dueño.

const db = require("../db/database");
const toleranciaMerma = require("./toleranciaMerma");
const fecha = require("../utils/fechaLocal");
const cifras = require("../utils/cifras");
const listas = require("../utils/listas");
const tenant = require("./tenantScope");
const consecutivo = require("./consecutivo");

// GOS-72 · El filtro de alcance, derivable junto a cada consulta.
//
// `registrar` es larga y su `tenant.filterFor` del principio queda a más de cien
// líneas de los UPDATE del final. Un filtro lejano es un filtro que alguien
// borra sin notar qué protegía, y el detector lo marca por eso mismo.
//
// Misma forma que el resto del sistema: `{ sql, params }`.
// GOS-74 · El cuerpo vive en `services/tenantScope.js`. Esta es la variante
// que recibe el OBJETO del usuario y no su ID, que es la otra forma de llamar
// que existe de verdad; las dos comparten cuerpo.
const filtroDe = tenant.filtroDeActor;
const ec = require("./entityCreate");
const ds = require("./documentSupport");

// Los lugares donde se revisa una carga, y qué se deduce de cada uno. La
// deducción del responsable la hace `controlTower.evaluateIssue`: acá solo se
// valida que el lugar sea uno de los que esa regla conoce, para que no entre un
// lugar que no dispare nada.
const LUGARES = ["TRANSPORTE", "BODEGA_CLIENTE", "PUERTO", "BODEGA_PROPIA"];

// ─── GOS-509 · CON QUÉ SE PESÓ ─────────────────────────────────────────────
//
// Los dos que nombra la norma que dio el dueño, más uno para lo demás:
//
//   «...certificarse mediante el pesaje en básculas portuarias autorizadas o
//    inspección de calados (draft survey).»
//
// No son una lista inventada: son los dos medios que el Decreto 1165 acepta
// para sustentar una diferencia a granel. OTRO existe porque un acta de
// bodega se pesa con la báscula de la bodega y obligarla a mentir diciendo
// «portuaria» sería peor que admitir que fue otra cosa.
const METODOS_PESAJE = ["BASCULA_PORTUARIA", "DRAFT_SURVEY", "BASCULA_CAMIONERA", "OTRO"];

// Lo que llegó, leído con cuidado.
//
// Defecto 44/47 de la auditoría: «2.500» se leía como 2,5. Una cantidad de
// carga NO tiene moneda con la que desambiguar, así que no se adivina: se
// rechaza y se pide el número sin separadores. Con 680 sacos da igual, pero con
// 2.500 sacos la diferencia entre 2500 y 2,5 es el reclamo entero.
function cantidad(valor, campo, { entero = false } = {}) {
  if (valor === null || valor === undefined || valor === "") {
    return { ok: true, value: null };
  }
  if (cifras.numeroAmbiguo(String(valor))) {
    return { ok: false, error: "CANTIDAD_AMBIGUA", campo,
             detail: `«${valor}» se puede leer de dos formas y en una cantidad ` +
                     `de carga no hay moneda con la que decidir: «2.500» puede ` +
                     `ser dos mil quinientos o dos y medio. Escríbalo sin ` +
                     `puntos ni comas de miles.` };
  }
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 0) {
    return { ok: false, error: "CANTIDAD_INVALIDA", campo,
             detail: `${campo} tiene que ser un número de cero en adelante.` };
  }
  if (entero && !Number.isInteger(n)) {
    return { ok: false, error: "CANTIDAD_NO_ENTERA", campo,
             detail: `${campo} se cuenta en unidades enteras: no hay medio saco.` };
  }
  return { ok: true, value: n };
}

// ─── Registrar el acta ──────────────────────────────────────────────────────

function registrar(datos, user) {
  const b = datos || {};
  const alc = tenant.scope(user);
  if (!alc.ok) return { ok: false, error: alc.error, detail: alc.detail };

  // DOS FILTROS, Y LA RAZÓN NO ES ESTÉTICA
  //
  // El del despacho lleva alias `d` porque su consulta usa `FROM ct_dispatches d`.
  // El del acta NO lleva alias, porque su consulta no lo tiene. Usar el mismo
  // para las dos produce `d.organization_id` sobre `ct_receptions` y un
  // `no such column` en ejecución. Me pasó: la prueba del acta lo cazó.
  const fd = filtroDe(user, "d");   // para `ct_dispatches d`
  const f  = filtroDe(user);        // para `ct_receptions`

  // GOS-72 · El despacho, acotado por SU COLUMNA.
  //
  // Esto deducía la empresa de `created_by` con una subconsulta, porque
  // `ct_dispatches` no tenía columna de organización. Ya la tiene, así que el
  // filtro es el genérico.
  //
  // No es solo más corto: deducir por el creador depende de que el usuario siga
  // existiendo y en la misma empresa. Si lo trasladan, el despacho se mudaba
  // con él y el acta dejaba de verse.
  const d = db.prepare(
    `SELECT d.* FROM ct_dispatches d WHERE d.id = ? AND ${fd.sql}`)
    .get(b.dispatch_id, ...fd.params);
  if (!d) {
    // No se distingue «no existe» de «es de otra empresa»: distinguirlas diría
    // qué ids de despacho existen en las otras empresas del grupo.
    return { ok: false, error: "DESPACHO_NO_DISPONIBLE",
             detail: "Ese despacho no existe o no es de su organización." };
  }

  // Acotada por empresa igual que el despacho: el despacho ya vino acotado,
  // pero el filtro junto a la consulta es lo que la protege de un refactor.
  const ya = db.prepare(
    `SELECT id, reception_code, received_at FROM ct_receptions
      WHERE dispatch_id = ? AND ${f.sql}`)
    .get(d.id, ...f.params);
  if (ya) {
    return { ok: false, error: "YA_RECIBIDO", reception_id: ya.id,
             reception_code: ya.reception_code, received_at: ya.received_at,
             detail: `Este despacho ya tiene acta (${ya.reception_code}, del ` +
                     `${String(ya.received_at).slice(0, 10)}). Un despacho se ` +
                     `recibe una vez: si el conteo estaba mal, corrija el acta ` +
                     `con su motivo. Dos actas del mismo descargue con cifras ` +
                     `distintas es lo que un transportador usaría para discutir ` +
                     `el reclamo.` };
  }

  const lugar = listas.valorDeLista(b.place, LUGARES, "lugar de recibo",
                                    { requerido: true });
  if (!lugar.ok) return lugar;

  // El método es OPCIONAL: exigirlo bloquearía todas las actas de bodega, y
  // qué actas deben exigirlo es decisión del dueño, no mía. Pero si viene,
  // tiene que ser uno de los que la norma reconoce: un texto libre acá
  // volvería a dejar el sustento en «lo que alguien escribió».
  const metodo = b.weighing_method
    ? listas.valorDeLista(b.weighing_method, METODOS_PESAJE, "método de pesaje",
                          { requerido: false })
    : { ok: true, value: null };
  if (!metodo.ok) return metodo;

  const cuando = b.received_at ? String(b.received_at) : fecha.ahora();
  if (Number.isNaN(fecha.instanteDe(cuando))) {
    return { ok: false, error: "FECHA_INVALIDA",
             detail: "La fecha y hora de recibo no se entiende." };
  }

  const unidades = cantidad(b.received_units, "unidades recibidas", { entero: true });
  if (!unidades.ok) return unidades;
  const kilos = cantidad(b.received_kg, "kilos recibidos");
  if (!kilos.ok) return kilos;

  // LA MEDIDA DE LA CARGA DECIDE QUÉ SE EXIGE
  //
  // Es la lección de GOS-59: una carga contada por unidades no tiene tolerancia
  // de merma —680 sacos despachados son 680 entregados— y una a granel sí. Si
  // la carga se cuenta y el acta no trae el conteo, el acta no sirve para lo
  // único que sirve.
  const contada = d.cargo_measure === "UNIDADES";
  if (contada && unidades.value === null) {
    return { ok: false, error: "CONTEO_REQUERIDO",
             detail: `Este despacho se cuenta por unidades (${d.planned_units ?? "?"} ` +
                     `${d.cargo_unit_name || "unidades"} despachadas). El acta ` +
                     `necesita cuántas llegaron: sin ese número no hay contra ` +
                     `qué comparar, que es para lo que se cuenta.` };
  }
  if (!contada && kilos.value === null) {
    return { ok: false, error: "PESO_REQUERIDO",
             detail: `Este despacho se mide por peso (${d.planned_kg ?? "?"} kg ` +
                     `despachados). El acta necesita el peso recibido.` };
  }

  // ─── La diferencia, calculada y no tecleada ───────────────────────────────
  //
  // GOS-123 · Contra la REMISIÓN si el despacho tiene una viva, que es el papel
  // que dice qué se entregó. Sin remisión, contra el plan, y el acta lo dice.
  const remision = require("./remissions").vivaDeDespacho(d.id, user);
  const dif = diferencia(d, unidades.value, kilos.value, remision);

  // GOS-126 · Serie por empresa. Ver `services/consecutivo.js`.
  const code = consecutivo.porPrefijoYAnio(
    "ACT", "ct_receptions", "reception_code", 5,
    { organizationId: alc.organizationId ?? null });

  const info = db.prepare(`INSERT INTO ct_receptions
    (reception_code, dispatch_id, received_at, place, received_units, received_kg,
     receiver_name, receiver_document, observations, organization_id, created_by,
     remission_id, compared_against)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    code, d.id, cuando, lugar.value, unidades.value, kilos.value,
    b.receiver_name ? String(b.receiver_name).trim() : null,
    b.receiver_document ? String(b.receiver_document).trim() : null,
    b.observations ? String(b.observations).trim() : null,
    alc.organizationId ?? null, user?.id ?? null,
    // Se GUARDA contra qué se comparó, no se vuelve a deducir al leer: si la
    // remisión se anula mañana, el acta tiene que seguir diciendo la cifra
    // contra la que se levantó.
    remision ? remision.id : null, dif.comparado_contra);

  const salida = { ok: true, id: info.lastInsertRowid, reception_code: code,
                   dispatch_code: d.dispatch_code, place: lugar.value,
                   ...dif };
  const avisos = [];
  if (!b.receiver_name || !b.receiver_document) {
    avisos.push("El acta queda SIN el nombre y documento de quien recibió. Así " +
      "no prueba que alguien recibió: prueba que alguien escribió que recibió, " +
      "y eso se descubre el día del reclamo.");
  }

  // ─── La novedad, por la vía que ya existe ─────────────────────────────────
  if (dif.hay_diferencia) {
    const tipo = dif.falta ? "FALTANTE" : "SOBRANTE";
    const novedad = ec.createIssue({
      dispatch_id: d.id,
      issue_type: tipo,
      detected_at: cuando,
      // La fecha de entrega sale del despacho, no del formulario: es de donde
      // se cuenta el plazo del artículo 1028, y tecleada a mano es la que se
      // intercambia con la de detección —defecto 34 de la auditoría—.
      delivered_at: d.delivered_at || d.arrived_at || cuando,
      detected_place: lugar.value,
      quantity_kg: dif.diferencia_kg ?? undefined,
      quantity_units: dif.diferencia_unidades ?? undefined,
      // LA TOLERANCIA DE MERMA, SI SE CONOCE
      //
      // Solo aplica a la carga a granel: una carga contada no tiene tolerancia
      // —680 sacos despachados son 680 entregados—, y el evaluador ya lo sabe.
      //
      // GOS-507 · YA NO HAY QUE TECLEARLA: el sistema la sabe. Y la sabe
      // SEGÚN EL LUGAR, que es lo que fallaba en la primera versión.
      //
      // El comentario anterior decía «el sistema no tiene de dónde deducirlo»,
      // y era cierto hasta que el dueño contestó la P70 con el marco legal.
      // Un acta de recepción de buque es la etapa PUERTO_ADUANA, y ahí la
      // DIAN fija el 5 % por el Decreto 1165 de 2019.
      //
      // El cuerpo manda sobre el catálogo, a propósito: si en una operación
      // concreta se pactó otra cosa, la pactada gana. Lo que cambia es el
      // valor por omisión: antes era «nada» y ahora es la norma.
      //
      // Si la etapa no tiene porcentaje --el trayecto terrestre y el
      // ensacado-- se sigue sin comparar, y se sigue sin avisar: un aviso que
      // sale en cada acta de granel se aprende a ignorar.
      // LA ETAPA SALE DEL LUGAR DE RECIBO. Mi primera versión ponía la de
      // PUERTO para todo, y una prueba lo atrapó: un recibo en TRANSPORTE
      // habría usado el 5 % de la DIAN en vez de lo pactado en tierra, y en
      // 30.000 kg eso son 1.350 kg de pérdida aceptada en silencio por
      // mirar la norma equivocada.
      tolerance_pct: b.tolerance_pct
        ?? toleranciaMerma.pctDeLugar(lugar.value) ?? undefined,
      // GOS-509 · La evidencia que la norma exige para poder INVOCAR la
      // tolerancia. Se guarda con la novedad y no aparte: el día que haya
      // que sustentar la diferencia, lo que se muestra es la novedad.
      weighing_method: metodo.value,
      technical_justification: b.technical_justification
        ? String(b.technical_justification).trim() : null,
      evidence: `Acta ${code}. Despachado: ` +
        `${contada ? `${d.planned_units} ${d.cargo_unit_name || "unidades"}`
                   : `${d.planned_kg} kg`}. Recibido: ` +
        `${contada ? `${unidades.value} ${d.cargo_unit_name || "unidades"}`
                   : `${kilos.value} kg`}. Revisado en ${lugar.value}.`,
    }, user?.id ?? null);

    if (novedad.ok) {
      const fi = filtroDe(user);
      db.prepare(
        `UPDATE ct_receptions SET issue_id = ? WHERE id = ? AND ${fi.sql}`)
        .run(novedad.id, info.lastInsertRowid, ...fi.params);
      salida.issue_id = novedad.id;
      salida.issue_code = novedad.issue_code;
      salida.responsable_sugerido = novedad.responsable_sugerido;
      salida.en_plazo = novedad.within_deadline;

      // ─── GOS-509 · EL 5 % NO PROTEGE SOLO ────────────────────────────────
      //
      //   «Para que la merma no genere sanción aduanera, debe justificarse
      //    técnicamente... y certificarse mediante el pesaje en básculas
      //    portuarias autorizadas o inspección de calados.»
      //
      // Cuando se está aplicando la tolerancia de aduana y NO hay
      // certificación, el acta sale igual --bloquearla es decisión del
      // dueño-- pero lo DICE. Sin este aviso, el acta diría «dentro de
      // tolerancia» y quien la lea creería que está sustentada.
      //
      // El aviso sale SOLO en recibos de puerto, que es donde la tolerancia
      // de aduana aplica. En una bodega sería un aviso que sale siempre, y
      // un aviso que sale siempre se aprende a ignorar.
      if (toleranciaMerma.etapaDeLugar(lugar.value) === "PUERTO_ADUANA"
          && !metodo.value) {
        salida.aviso_sustento =
          "Esta acta aplica el 5 % que admite el Decreto 1165 de 2019, pero " +
          "no dice con qué se pesó. Estar dentro de la tolerancia NO basta: " +
          "para invocarla hace falta pesaje en báscula portuaria autorizada " +
          "o inspección de calados, y la justificación técnica de la merma. " +
          "Sin eso, la diferencia puede generar sanción aduanera.";
      }
      if (novedad.aviso) avisos.push(novedad.aviso);
      if (novedad.warning) avisos.push(novedad.warning);
    } else {
      // La novedad falló y el acta ya está. NO se calla: un acta con diferencia
      // y sin novedad es una diferencia que nadie va a reclamar, y es el peor
      // resultado posible de esta función.
      salida.novedad_no_creada = novedad.error;
      avisos.push(`HAY DIFERENCIA Y LA NOVEDAD NO SE PUDO CREAR ` +
        `(${novedad.error}). El acta quedó registrada, pero sin novedad nadie ` +
        `va a reclamar este faltante. Créela a mano desde torre de control: ` +
        `${novedad.detail || ""}`);
    }
  }

  // ─── El acta, por la vía que ya existe ────────────────────────────────────
  //
  // La plantilla `ACTA_DESCARGUE` ya trae su diseño de copias, sus áreas y la
  // firma obligatoria. No se reimplementa nada: se emite.
  const emision = ds.issue({
    docKind: "ACTA_DESCARGUE",
    docNumber: code,
    sourceModule: "control-tower",
    sourceEntity: "ct_reception",
    sourceId: info.lastInsertRowid,
    title: `Acta de descargue ${code} · despacho ${d.dispatch_code}`,
    content: JSON.stringify({
      acta: code, despacho: d.dispatch_code, lugar: lugar.value,
      recibido_el: cuando,
      medida: d.cargo_measure,
      despachado: contada ? d.planned_units : d.planned_kg,
      recibido: contada ? unidades.value : kilos.value,
      diferencia: contada ? dif.diferencia_unidades : dif.diferencia_kg,
      recibe: b.receiver_name ?? null,
      documento: b.receiver_document ?? null,
      observaciones: b.observations ?? null,
    }),
    userId: user?.id ?? null,
  });

  if (emision.ok) {
    const fe = filtroDe(user);
    db.prepare(
      `UPDATE ct_receptions SET issuance_id = ? WHERE id = ? AND ${fe.sql}`)
      .run(emision.id, info.lastInsertRowid, ...fe.params);
    salida.issuance_id = emision.id;
    salida.issuance_code = emision.issuance_code;
    // La plantilla exige firma y el acta nace sin ella. Decirlo acá es lo que
    // da la oportunidad de conseguirla EN EL DESTINO, que es el único momento
    // en que se puede.
    avisos.push(`El acta ${emision.issuance_code} está emitida y SIN FIRMAR. ` +
      `Un acta de recibo sin firma no prueba que el cliente recibió conforme, ` +
      `y la firma solo se consigue en el destino, no después.`);
  } else {
    salida.acta_no_emitida = emision.error;
    avisos.push(`El registro quedó, pero el ACTA no se pudo emitir ` +
      `(${emision.error}). Sin acta no hay papel con el que reclamar.`);
  }

  if (avisos.length) salida.aviso = avisos.join(" ");
  return salida;
}

// ─── La diferencia ──────────────────────────────────────────────────────────
//
// Se calcula sobre la medida que corresponda, y las dos se informan cuando las
// dos existen: el peso sirve de contraste de un conteo y al revés. Lo que
// decide si hay novedad es la medida de la carga.
// ─── GOS-123 · CONTRA QUÉ SE COMPARA LO RECIBIDO ───────────────────────────
//
// Esto comparaba contra `planned_kg` / `planned_units`: lo PLANEADO. Y lo
// planeado no es lo que salió.
//
// Un despacho se planea con 32.000 kg, la báscula da 31.400 —el camión no cargó
// más— y llegan 31.400. Contra el plan eso es un faltante de 600 kg que se le
// reclama al transportador, y el transportador entregó exactamente lo que
// recibió. Al revés también: se planean 30.000, se cargan 32.000 y llegan
// 31.400; contra el plan SOBRAN 1.400 y lo que hay es un faltante de 600 que
// nadie ve.
//
// Así que cuando el despacho tiene REMISIÓN viva se compara contra ella, que es
// el papel que dice qué se entregó. Sin remisión se sigue comparando contra el
// plan —no hay otra cosa— y el acta lo DICE en `compared_against`, porque un
// reclamo contra un plan es un reclamo más débil y quien lo presente tiene que
// saberlo.
//
// `rem` es la remisión o nulo. No se le pide al llamador que elija: la función
// usa la remisión si la hay, que es la única respuesta correcta.
function baseDeComparacion(d, rem) {
  if (rem) {
    return { contra: "REMISION", remission_id: rem.id,
             remission_code: rem.remission_code,
             units: rem.units, kg: rem.net_kg,
             fuente_cantidad: rem.quantity_source };
  }
  return { contra: "PLAN", remission_id: null, remission_code: null,
           units: d.planned_units ?? null, kg: d.planned_kg ?? null,
           fuente_cantidad: "PLAN" };
}

// La remisión CONTRA LA QUE SE COMPARÓ el acta, leída de la propia acta y no
// de la remisión viva de hoy.
//
// La diferencia importa: si la remisión se anuló y se emitió otra después, el
// acta tiene que seguir diciendo la cifra contra la que se levantó. Un acta que
// cambia de número porque alguien reemitió el papel no sirve en un reclamo.
function remisionDelActa(acta, user) {
  if (!acta?.remission_id) return null;
  const f = filtroDe(user);
  return db.prepare(
    `SELECT * FROM ct_remissions WHERE id = ? AND ${f.sql}`)
    .get(acta.remission_id, ...f.params) || null;
}

function diferencia(d, recibidasUnidades, recibidosKg, rem = null) {
  const contada = d.cargo_measure === "UNIDADES";
  const base = baseDeComparacion(d, rem);

  const difUnidades = (base.units != null && recibidasUnidades != null)
    ? Number(base.units) - Number(recibidasUnidades) : null;
  // El peso se resta con cuidado de decimales: `planned_kg` y lo recibido son
  // columnas REAL, y 1000.1 - 999.9 en punto flotante no da 0.2 exacto. Se
  // redondea a tres decimales, que es el gramo.
  const difKg = (base.kg != null && recibidosKg != null)
    ? Number((Number(base.kg) - Number(recibidosKg)).toFixed(3)) : null;

  const laQueManda = contada ? difUnidades : difKg;
  const hay = laQueManda != null && laQueManda !== 0;

  // ─── GOS-511 · LA AUSENCIA DE CONTROL NO PUEDE LEERSE COMO CONTROL ────────
  //
  // Nada obliga a poner la cantidad planeada de un despacho: ni el servidor ni
  // el formulario. Y sin remisión, esa cantidad ES la base de comparación. Con
  // ella nula, `difKg` sale nulo, `hay` sale false, y el acta reportaba
  // `hay_diferencia: false` —exactamente lo mismo que un acta donde el peso
  // cuadró al gramo—.
  //
  // O sea que un acta donde NADIE REVISÓ el peso se leía igual que una donde el
  // peso coincidió. Quien la firma cree que cuadró.
  //
  // Y el aviso de abajo lo empeoraba: decía «se comparó contra lo PLANEADO»
  // cuando no había nada planeado contra qué comparar. Un aviso que afirma una
  // comparación que no ocurrió es peor que no avisar.
  //
  // Esto NO bloquea el acta: si se puede despachar sin cantidad es decisión del
  // dueño y está preguntada. Lo que hace es que el acta diga la verdad sobre lo
  // que el sistema hizo y lo que no.
  //
  // Importa para la tolerancia de merma: el 5 % del Decreto 1165 se invoca
  // contra el documento de transporte. Sin cantidad de referencia no hay nada
  // que invocar, y el acta tiene que decirlo donde se firma, no callarlo.
  const baseQueManda = contada ? base.units : base.kg;
  const sinBase = baseQueManda == null;

  return {
    medida: d.cargo_measure,
    // Contra qué se comparó, y de dónde salió esa cantidad. Las dos cosas
    // viajan con el acta: son lo que decide si el reclamo se sostiene.
    comparado_contra: base.contra,
    remission_id: base.remission_id,
    remission_code: base.remission_code,
    fuente_de_la_cantidad: base.fuente_cantidad,
    // El aviso depende de CONTRA QUÉ se comparó, y «contra nada» es un caso
    // propio: no es una comparación débil, es la falta de comparación.
    ...(sinBase
      ? { aviso_comparacion:
            "Este despacho no tiene remisión NI cantidad planeada, así que lo " +
            "recibido NO SE COMPARÓ CONTRA NADA: el sistema no revisó este " +
            (contada ? "conteo" : "peso") + " y no puede decir si falta o " +
            "sobra. Tampoco se puede invocar la tolerancia de merma, que se " +
            "mide contra el documento de transporte. Para que esta acta sirva " +
            "de soporte, registre la cantidad del despacho o emita la remisión." }
      : base.contra === "PLAN"
      ? { aviso_comparacion:
            "No hay remisión de este despacho, así que lo recibido se comparó " +
            "contra lo PLANEADO. Un faltante medido contra un plan no prueba " +
            "que el transportador haya entregado menos de lo que se le dio: " +
            "emita la remisión antes de que salga el camión." }
      : {}),
    // La bandera va aparte del aviso porque el aviso es para quien lee y esto
    // es para quien decide: un tablero que cuente actas «sin diferencia» tiene
    // que poder descontar las que ni siquiera se revisaron.
    sin_base_de_comparacion: sinBase,
    despachado_unidades: base.units,
    recibido_unidades: recibidasUnidades,
    diferencia_unidades: difUnidades,
    despachado_kg: base.kg,
    recibido_kg: recibidosKg,
    diferencia_kg: difKg,
    hay_diferencia: hay,
    // `falta` solo tiene sentido si hay diferencia. Con cero, ni falta ni sobra.
    falta: hay ? laQueManda > 0 : false,
    sobra: hay ? laQueManda < 0 : false,
  };
}

// ─── Corregir un conteo ─────────────────────────────────────────────────────

function corregir(id, datos, user) {
  const b = datos || {};
  const f = filtroDe(user);

  const r = db.prepare(
    `SELECT * FROM ct_receptions WHERE id = ? AND ${f.sql}`)
    .get(id, ...f.params);
  if (!r) {
    return { ok: false, error: "NO_DISPONIBLE",
             detail: "Esa acta no existe o no es de su organización." };
  }

  const motivo = String(b.reason || "").trim();
  if (motivo.length < 10) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Diga por qué cambia el conteo: «se recontó con el cliente " +
                     "presente y había 680», «el primer conteo omitió un pallet». " +
                     "Dos cifras distintas del mismo descargue sin explicación es " +
                     "lo que un transportador usaría para discutir el reclamo." };
  }
  if (r.corrected_at) {
    return { ok: false, error: "YA_CORREGIDA", corrected_at: r.corrected_at,
             detail: `Esta acta ya se corrigió el ${r.corrected_at}. Una tercera ` +
                     `cifra del mismo descargue no se puede defender ante nadie: ` +
                     `si el conteo sigue en duda, hace falta un recuento con la ` +
                     `transportadora presente y un acta nueva del hecho.` };
  }

  const unidades = cantidad(b.received_units, "unidades recibidas", { entero: true });
  if (!unidades.ok) return unidades;
  const kilos = cantidad(b.received_kg, "kilos recibidos");
  if (!kilos.ok) return kilos;
  if (unidades.value === null && kilos.value === null) {
    return { ok: false, error: "SIN_CAMBIO",
             detail: "Para corregir hay que traer el conteo nuevo." };
  }

  const fc = filtroDe(user);
  db.prepare(`UPDATE ct_receptions
     SET previous_units = received_units, previous_kg = received_kg,
         received_units = COALESCE(?, received_units),
         received_kg = COALESCE(?, received_kg),
         corrected_at = ?, corrected_by = ?, correction_reason = ?
   WHERE id = ? AND ${fc.sql}`)
    .run(unidades.value, kilos.value, fecha.ahora(),
         user?.id ?? null, motivo, id, ...fc.params);

  const fp = filtroDe(user);
  const despues = db.prepare(
    `SELECT * FROM ct_receptions WHERE id = ? AND ${fp.sql}`)
    .get(id, ...fp.params);
  // GOS-72 · El despacho, acotado. Ya venía acotado por el acta, pero el
  // filtro junto a la consulta es lo que lo protege de un refactor.
  const d = db.prepare(
    `SELECT * FROM ct_dispatches WHERE id = ? AND ${f.sql}`)
    .get(r.dispatch_id, ...f.params);
  const dif = diferencia(d, despues.received_units, despues.received_kg,
                         remisionDelActa(r, user));

  return { ok: true, id, reception_code: r.reception_code, ...dif,
    // LA NOVEDAD NO SE REESCRIBE SOLA, Y ESO ES A PROPÓSITO
    //
    // `ct_delivery_issues` puede tener ya un valor cobrado, una nota débito
    // ligada o un reclamo radicado ante la transportadora. Cambiarle la
    // cantidad por detrás dejaría un reclamo cuyo soporte dice otra cosa.
    //
    // Se dice qué quedó desalineado y quién tiene que decidir. Si debe
    // reescribirse, anularse o quedar como está es una regla del negocio.
    aviso: r.issue_id
      ? `El conteo quedó corregido. La novedad ${r.issue_id} SIGUE con la ` +
        `cantidad anterior: puede tener un valor cobrado, una nota débito o un ` +
        `reclamo ya radicado, así que no se reescribe sola. Revísela en torre ` +
        `de control.`
      : "El conteo quedó corregido. No había novedad ligada." };
}

// ─── Consultar ──────────────────────────────────────────────────────────────

function deDespacho(dispatchId, user) {
  const f = filtroDe(user);
  const r = db.prepare(
    `SELECT * FROM ct_receptions WHERE dispatch_id = ? AND ${f.sql}`)
    .get(dispatchId, ...f.params);
  if (!r) return null;
  const d = db.prepare(
    `SELECT * FROM ct_dispatches WHERE id = ? AND ${f.sql}`)
    .get(dispatchId, ...f.params);
  return { ...r, ...diferencia(d, r.received_units, r.received_kg,
                              remisionDelActa(r, user)) };
}

// Los despachos ENTREGADOS que no tienen acta. Es la pregunta de quien tiene que
// ponerse al día, y la que no se podía hacer: una entrega sin acta es una
// entrega que no se puede defender.
function sinActa(user) {
  const alc = tenant.scope(user);
  if (!alc.ok) return [];

  // GOS-72 · `ct_dispatches` YA TIENE COLUMNA DE ORGANIZACIÓN
  //
  // En GOS-66 no la tenía, y esta consulta deducía la empresa de `created_by`
  // con una subconsulta. Mi primera versión de aquello usó el filtro genérico
  // sin darse cuenta y la ruta respondía 500 con «no such column»; lo cazó su
  // propia prueba.
  //
  // Ahora el filtro genérico es el correcto, y deja de depender de que el
  // usuario que creó el despacho siga existiendo y en la misma empresa.
  const fd = tenant.filterFor(user, { alias: "d" });
  // Se llama `propiaSql` y no `propia`: el detector reconoce el fragmento por
  // el nombre, y un filtro invisible para una herramienta es indistinguible de
  // uno ausente.
  const propiaSql = fd.ok ? (fd.sql || "1=1") : "1=1";
  const args = fd.ok ? (fd.args || []) : [];

  return db.prepare(`SELECT d.id, d.dispatch_code, d.client_name, d.destination,
        d.cargo_measure, d.planned_units, d.cargo_unit_name, d.planned_kg,
        d.delivered_at, d.arrived_at, d.state
     FROM ct_dispatches d
    WHERE d.state NOT IN ('ANULADO')
      AND (d.delivered_at IS NOT NULL OR d.arrived_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM ct_receptions r WHERE r.dispatch_id = d.id)
      AND ${propiaSql}
    ORDER BY COALESCE(d.delivered_at, d.arrived_at)`)
    .all(...args)
    .map(d => ({ ...d,
      dias_sin_acta: fecha.diasEntre(
        fecha.diaLocalDe(d.delivered_at || d.arrived_at), fecha.hoy()) }));
}

// ─── GOS-111 · ESTA CONSULTA FALLABA SIEMPRE, Y LA PANTALLA LO TAPABA ───────
//
// Lo encontró el auditor de uso real. `tenant.filterFor` devuelve
// `{ ok, sql, args }` y acá se leía `f.params`, que no existe: el `...f.params`
// del final reventaba con «undefined is not iterable» en TODA llamada, así que
// `GET /receptions` respondía 500 el 100 % de las veces, para todo el mundo,
// desde que se escribió.
//
// Y LO PEOR NO ERA EL 500
//
// `ActaDeRecibo.jsx` mostraba el fallo como «Sin actas todavía». Así que quien
// acababa de registrar un acta de recibo —el documento con el que se cierra una
// entrega y se mide el faltante— abría la lista y veía que no había nada. La
// conclusión razonable es que el acta se perdió, y la siguiente acción es
// volver a registrarla.
//
// Un error que la pantalla traduce a «no hay datos» es peor que un error
// visible: el visible se reporta, éste se interpreta mal.
//
// LAS DOS COSAS QUE SE ARREGLAN ACÁ
//
// El nombre del campo, y el `sql` VACÍO que `filterFor` devuelve para un
// operador de plataforma: pegado en un `WHERE` produce `WHERE ` y un error de
// sintaxis. Se traduce a `1=1`, que es lo que hace `filtroDeActor`.
//
// No se usa `filtroDeActor` directamente a propósito: esa función traduce
// también el alcance IRRESOLUBLE a `1=1` —razonado para las llamadas internas
// sin usuario— y acá eso significaría mostrar las actas de todas las empresas
// a un usuario mal configurado. El `return []` de abajo se conserva.
function listar({ desde = null, hasta = null, place = null, limit = 100 } = {}, user) {
  const f = tenant.filterFor(user, { alias: "r" });
  if (!f.ok) return [];
  // El nombre lleva `sql` a propósito: la detectora de fugas comprueba que la
  // consulta interpole un fragmento de alcance, y lo reconoce por el nombre.
  // Mi primera versión lo llamó `alcance` y la consulta salió marcada teniendo
  // el filtro puesto, que es lo mismo que me pasó hoy con el kardex.
  const sqlAlcance = f.sql || "1=1";
  const argsAlcance = f.args || [];
  const extra = [];
  const args = [];
  if (desde) { extra.push("date(r.received_at) >= ?"); args.push(String(desde).slice(0, 10)); }
  if (hasta) { extra.push("date(r.received_at) <= ?"); args.push(String(hasta).slice(0, 10)); }
  if (place) { extra.push("r.place = ?"); args.push(String(place).toUpperCase()); }
  const y = extra.length ? ` AND ${extra.join(" AND ")}` : "";
  const tope = Math.min(Math.max(Number(limit) || 100, 1), 500);

  return db.prepare(`SELECT r.*, d.dispatch_code, d.client_name, d.cargo_measure,
        d.planned_units, d.cargo_unit_name, d.planned_kg, d.carrier_name
     FROM ct_receptions r JOIN ct_dispatches d ON d.id = r.dispatch_id
    WHERE ${sqlAlcance}${y}
    ORDER BY r.received_at DESC LIMIT ${tope}`)
    .all(...argsAlcance, ...args)
    .map(r => ({ ...r, ...diferencia(r, r.received_units, r.received_kg,
                                     remisionDelActa(r, user)) }));
}

module.exports = { LUGARES, registrar, corregir, deDespacho, sinActa, listar,
                   diferencia };
