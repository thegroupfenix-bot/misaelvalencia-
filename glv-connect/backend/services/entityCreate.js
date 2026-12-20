"use strict";
// Altas de las entidades base.
//
// Defecto encontrado por la auditoría de funcionalidad: ocho entidades no
// tenían forma de crearse por HTTP. Las rutas exponían lecturas y
// transiciones sobre registros existentes, pero nada creaba el registro.
//
// El efecto es peor que una funcionalidad ausente: los paneles listan cosas
// que no pueden existir. Un tablero de despachos sin forma de crear un
// despacho, un panorama de hallazgos sin forma de abrir un hallazgo. Quien lo
// abre concluye que el sistema está roto, no que falta una pantalla.
//
// Todas las altas comparten tres reglas:
//
//   1. El consecutivo lo genera el sistema, no el cliente. Un código que
//      viene del cuerpo de la petición lo puede repetir cualquiera.
//   2. Los campos obligatorios se validan aquí y se responde 400 con el
//      nombre del campo, no 500 por una restricción de la base.
//   3. El autor sale del token. Nunca del cuerpo.

const db = require("../db/database");
// GOS-72 · El alcance por empresa de `ct_dispatches`.
const tenant = require("./tenantScope");

// GOS-72 · La empresa de un usuario, como ID.
//
// Este servicio recibe `userId` y no el objeto del usuario, así que `scope()`
// —que es lo que usan las rutas— no aplica directo. `organizationOf` sí, y
// devuelve un OBJETO: pasarlo tal cual a un INSERT guardaría «[object Object]»,
// que es el defecto que cometí en GOS-70 y cazó una prueba.
function organizacionDeUsuario(userId) {
  if (!userId) return null;
  return tenant.organizationOf({ id: userId })?.organizationId ?? null;
}

// Y el filtro, para las lecturas. Misma forma que `services/controlTower.js` y
// `services/portOperations.js`: estos servicios reciben el ID y no la petición.
const filtroDeUsuario = tenant.filtroDeUsuario;
const consecutivo = require("./consecutivo");
const fecha = require("../utils/fechaLocal");

// ─── Consecutivos ────────────────────────────────────────────────────────────

// GOS-64 · El año de la serie sale de `services/consecutivo.js`.
//
// Esta función estaba escrita a mano en once módulos y sacaba el año de
// `new Date().getFullYear()`, que es el reloj del proceso —UTC en producción—.
// El 31 de diciembre despues de las 19:00 de Bogotá eso da el año siguiente, y
// el consecutivo sale en la serie entrante: el primer documento real de enero
// queda 00002 y la serie del año que cierra termina con un hueco.
//
// GOS-52 lo arregló en `animalHealth` y el arreglo llegó a una de once copias.
// El ancho y la serie se conservan tal cual: cambiarlos cambiaría códigos que
// ya están impresos en documentos.
//
// El orden de los argumentos de ESTA copia es distinto —(tabla, columna,
// prefijo)— y se conserva: cambiarlo tocaría todos sus llamadores por un
// beneficio nulo, y un cambio así es cómo se cuela un defecto en un commit que
// solo pretendía ordenar.
//
// GOS-129 · `empresa` es OPCIONAL y el llamador la pasa, porque es quien sabe
// si SU tabla puede contar por empresa. Tres formas:
//
//   nextCode(t, c, p)                      -> serie compartida, como estaba
//   nextCode(t, c, p, { organizationId })  -> la tabla tiene la columna
//   nextCode(t, c, p, { organizationId, padre, fk })
//                                          -> la empresa la responde el padre
//
// No se resuelve acá adentro con `organizacionDeUsuario(userId)` para todas:
// de las siete tablas que usan esta función, tres tienen `organization_id`,
// una la hereda de un padre NOT NULL y tres no tienen ninguna de las dos. Una
// sola forma automática le pondría a esas tres un filtro sobre una columna que
// no existe y el alta reventaría —es exactamente lo que pasó con
// `client_deliveries` en GOS-128—.
function nextCode(tabla, columna, prefijo, empresa = null) {
  if (!empresa || empresa.organizationId == null) {
    return consecutivo.porPrefijoYAnio(prefijo, tabla, columna, 5);
  }
  if (empresa.padre) {
    return consecutivo.porEmpresaDelPadre(prefijo, tabla, columna, 5, empresa);
  }
  return consecutivo.porPrefijoYAnio(prefijo, tabla, columna, 5,
    { organizationId: empresa.organizationId });
}

// ─── Inserción que respeta los valores por omisión ───────────────────────────
//
// Pasar NULL explícito a una columna NOT NULL DEFAULT 'X' NO usa el valor por
// omisión: viola la restricción y revienta. Omitir la columna sí lo usa.
//
// Es una diferencia sutil y costó cuatro altas: ct_advances.concept,
// animal_lots.operation_kind, mg_documents.doc_type y agro_costings.tariff_pct
// son todas NOT NULL con valor por omisión, y la inserción las mandaba en NULL.
//
// Construir la sentencia solo con los campos que traen valor elimina la clase
// entera de error, en lugar de arreglar los cuatro casos conocidos.
function insertar(tabla, datos) {
  const campos = Object.keys(datos).filter(k => datos[k] !== undefined && datos[k] !== null);
  if (!campos.length) {
    throw new Error(`insertar(${tabla}) sin un solo campo con valor`);
  }
  // ALCANCE GLOBAL A PROPOSITO: es la MECÁNICA de insertar, no una consulta de
  // negocio. Las columnas —`organization_id` incluida— las decide quien llama, y
  // que la pongan es lo que miden las pruebas de cada entidad y la detectora de
  // tablas sembradas. Poner el alcance acá sería adivinar la empresa dentro de
  // una función que no sabe qué está creando.
  const sql = `INSERT INTO ${tabla} (${campos.join(", ")}) ` +
              `VALUES (${campos.map(() => "?").join(", ")})`;
  return db.prepare(sql).run(...campos.map(k => datos[k]));
}

// ─── Validación ──────────────────────────────────────────────────────────────

function faltantes(body, campos) {
  const falta = campos.filter(c => {
    const v = body?.[c];
    return v === undefined || v === null || v === "";
  });
  return falta.length
    ? { ok: false, error: "CAMPOS_REQUERIDOS", fields: falta,
        detail: `Faltan: ${falta.join(", ")}.` }
    : null;
}

// `numeroAmbiguo` se mudó a `utils/cifras.js` al cerrar el defecto 47: vivía
// acá y el pesaje, que no pasa por estas altas, leía con `Number()` directo.
// Se sigue reexportando porque nueve altas y sus pruebas lo nombran desde acá.
const { numeroAmbiguo } = require("../utils/cifras");
// GOS-50 · Las listas de valores permitidos viven en los servicios que las
// declaran; acá se usan para validar. No hay ciclo: controlTower y
// managementCore no importan este archivo.
const listas = require("../utils/listas");
const CT = require("./controlTower");
// GOS-519 · La facultad para despachar sin cantidad, del mismo motor que
// usan los excesos de contrato: una segunda forma de preguntar «¿puede?» es
// cómo se abre una puerta sin que nadie la vigile.
const authority = require("./authority");
const MG = require("./managementCore");

// Un número que debe ser positivo. Devuelve el error, no el valor, para que
// quien llama decida.
function positivo(body, campo, { requerido = false } = {}) {
  const v = body?.[campo];
  if (v === undefined || v === null || v === "") {
    return requerido
      ? { ok: false, error: "CAMPO_REQUERIDO", field: campo }
      : null;
  }
  if (numeroAmbiguo(v)) {
    return { ok: false, error: "NUMERO_AMBIGUO", field: campo,
             detail: `"${v}" se puede leer de dos maneras según de dónde sea ` +
                     `quien lo escribió. Escriba ${campo} sin separador de ` +
                     `miles y con punto decimal: 2500 o 2500.75.` };
  }
  const n = Number(v);
  if (!Number.isFinite(n)) {
    return { ok: false, error: "NO_ES_NUMERO", field: campo,
             detail: `${campo} debe ser un número, llegó "${v}".` };
  }
  if (n < 0) {
    return { ok: false, error: "NO_PUEDE_SER_NEGATIVO", field: campo,
             detail: `${campo} no puede ser negativo (${n}).` };
  }
  return null;
}

// GOS-119 · El cuerpo de esta comprobación se mudó a `utils/fechaLocal.leerDia`
// y acá queda solo la FORMA que las altas usan: `(body, campo)` y `null` cuando
// está bien. El motivo de la mudanza está escrito allá: la tarifa portuaria
// necesitaba la misma regla, y copiarla habría sido la sexta copia de una regla
// en este repositorio.
//
// El código de error y el nombre del campo se conservan: son el contrato de las
// nueve altas y de sus pruebas, y cambiarlos rompería a quien los lee sin
// arreglar nada.
function fechaValida(body, campo, { requerido = false } = {}) {
  const v = body?.[campo];
  if (!v) return requerido ? { ok: false, error: "CAMPO_REQUERIDO", field: campo } : null;
  const leida = fecha.leerDia(v, { campo });
  if (leida.ok) return null;
  return { ok: false, error: "FECHA_INVALIDA", field: campo, detail: leida.detail };
}

// ─── Torre de control ────────────────────────────────────────────────────────

function createDispatch(b = {}, userId = null) {
  const falta = faltantes(b, ["carrier_name", "vehicle_plate", "origin", "destination"]);
  if (falta) return falta;

  for (const c of ["planned_kg", "freight_value", "sicetac_minimum"]) {
    const e = positivo(b, c);
    if (e) return e;
  }

  const code = b.dispatch_code || nextCode("ct_dispatches", "dispatch_code", "DSP",
    { organizationId: organizacionDeUsuario(userId) });
  // ALCANCE GLOBAL A PROPOSITO: el consecutivo de un despacho es único en todo
  // el sistema, no por empresa. Acotar esta comprobación permitiría que dos
  // empresas del grupo tuvieran el MISMO dispatch_code, y ese código es el
  // número con el que se reporta un manifiesto al RNDC: dos manifiestos con el
  // mismo número es un problema ante la autoridad, no una comodidad interna.
  if (db.prepare("SELECT 1 FROM ct_dispatches WHERE dispatch_code = ?").get(code)) {
    return { ok: false, error: "CODIGO_EN_USO", code };
  }

  // ─── DEFECTO 50 · El mismo despacho dos veces con la misma placa ──────────
  //
  // Los dos despachos se reportan al RNDC y uno de los dos es un manifiesto que
  // no existe: un documento de transporte ante el ministerio para un viaje que
  // nadie hizo.
  //
  // AVISA Y NO BLOQUEA: la misma placa puede hacer dos viajes el mismo día, y
  // en una ruta corta es lo normal. Lo que no debería es que el segundo se cree
  // sin que nadie lo mencione.
  //
  // El aviso solo mira despachos VIVOS. Si el primer viaje ya está cerrado, el
  // segundo no es un duplicado: es el segundo viaje. Avisar también ahí llenaría
  // la pantalla de alarmas en toda ruta de dos vueltas, y una alarma que salta
  // siempre se aprende a ignorar.
  // GOS-287 · LA CONSULTA VA ACOTADA POR LA COLUMNA DEL DESPACHO
  //
  // Lo atrapó el detector de fugas: la primera versión buscaba la placa en
  // TODAS las empresas. Una empresa que crea un despacho habría recibido el
  // código de despacho de otra que usa el mismo camión —las placas se repiten
  // entre transportadoras contratadas por varias—, y eso es dato ajeno.
  //
  // ACÁ DECÍA que `ct_dispatches` no tiene columna de organización y que por eso
  // se acotaba por la de quien lo creó. **La tiene**, y la tabla está registrada
  // en `tenantScope`. El comentario se quedó viejo y el `JOIN users` con él.
  //
  // Y acotar por el creador hacía CALLAR el aviso: con `created_by` nulo el
  // JOIN no casa, y el segundo despacho de la misma placa no avisaba de nada.
  // Un avisador que no avisa es peor que no tenerlo, porque se confía en él.
  //
  // Acotar por la columna además lo hace más exacto en la otra dirección: un
  // duplicado capturado por OTRA persona de la misma empresa es un duplicado
  // igual, y antes no se veía.
  const mismaPlacaHoy = !userId ? [] : db.prepare(`SELECT d.id, d.dispatch_code, d.state
      FROM ct_dispatches d
     WHERE d.vehicle_plate = ?
       -- GOS-45 · created_at lo estampa SQLite en UTC y fecha.hoy es el día de
       -- la operación. Compararlos con un date pelado hacía que este aviso se
       -- callara entre las 19:00 y la medianoche de Bogotá: el segundo
       -- despacho de la misma placa en esas horas no avisaba de nada, y son
       -- horas de trabajo en un puerto. diaLocalSql corre el instante de UTC
       -- al día de la operación antes de comparar. Ojo: este SQL va dentro de
       -- una plantilla de JavaScript, así que el comentario no puede llevar
       -- comillas invertidas.
       AND ${fecha.diaLocalSql("d.created_at")} = ?
       AND d.state NOT IN ('CERRADO','ANULADO')
       AND d.organization_id IS (SELECT organization_id FROM users WHERE id = ?)
     ORDER BY d.id DESC LIMIT 5`).all(b.vehicle_plate, fecha.hoy(), userId);

  // ─── GOS-59 · Cómo se mide esta carga ──────────────────────────────────────
  //
  // 'PESO' por omisión, que es la conducta de hoy: ningún despacho ya
  // registrado ni ningún cliente del API cambia de comportamiento por existir
  // este campo.
  //
  // Se valida contra la lista porque el valor DECIDE si la tolerancia de merma
  // aplica, y un valor inventado haría que no aplicara ninguna de las dos
  // reglas: ni la del peso ni la de la cuenta.
  const medida = listas.valorDeLista(b.cargo_measure, CT.CARGO_MEASURES,
    "cargo_measure", { porOmision: "PESO" });
  if (!medida.ok) return medida;

  // Una carga contada sin cuántas unidades son no se puede verificar al
  // entregar, que es la única razón por la que se cuenta.
  if (medida.value === "UNIDADES" && !(Number(b.planned_units) > 0)) {
    return { ok: false, error: "UNIDADES_REQUERIDAS",
             detail: "Una carga que se cuenta por unidades necesita cuántas se " +
                     "despachan. Sin ese número no hay contra qué comparar lo " +
                     "que llegó, que es para lo que se cuenta." };
  }

  // ─── GOS-519 · LA CANTIDAD ES OBLIGATORIA PARA SALIR ──────────────────────
  //
  // Respuesta del dueño a la P76: «el despacho debe agregarse para salir, pero
  // debemos tener contingencias; algo de última hora podrá agregarse si es
  // autorizado y se agrega la autorización soporte».
  //
  // LA ASIMETRÍA QUE ESTO CORRIGE
  //
  // La carga CONTADA ya exigía su número —el bloque de arriba, desde GOS-59— y
  // la carga por PESO no exigía nada. El mismo despacho, medido de otra forma,
  // tenía dos exigencias distintas sin que nadie lo hubiera decidido.
  //
  // Y sin cantidad no hay control de merma: el acta compara contra ella, y sin
  // base el 5 % del Decreto 1165 no se puede invocar porque se mide contra el
  // documento de transporte. GOS-511 hizo que el acta DIJERA que no comparó;
  // esto evita que llegue a esa situación.
  //
  // LA CONTINGENCIA, Y POR QUÉ NO ES UNA CASILLA
  //
  // Se exige facultad —la misma lista y el mismo mecanismo que GOS-505 usa para
  // los excesos de contrato, no una inventada acá— y motivo escrito. Se guarda
  // CUÁL facultad valió y CUÁNDO: una persona puede perderla mañana, y el
  // despacho tiene que seguir diciendo con cuál salió.
  //
  // El alcance es `control-tower`, no `spa`: quien autoriza un despacho de
  // patio no es necesariamente quien autoriza un exceso de contrato, y darle
  // uno por el otro sería ampliar una facultad sin que nadie lo decidiera.
  let contingencia = null;
  if (medida.value === "PESO" && !(Number(b.planned_kg) > 0)) {
    const motivo = String(b.sin_cantidad_motivo ?? "").trim();
    if (motivo.length < 10) {
      return { ok: false, error: "CANTIDAD_REQUERIDA",
               detail: "Un despacho necesita la cantidad planeada para salir: " +
                       "es contra lo que el acta compara lo recibido, y sin " +
                       "ella no hay tolerancia de merma que invocar —se mide " +
                       "contra el documento de transporte—.\n\n" +
                       "Si es un caso de última hora, puede salir sin ella con " +
                       "AUTORIZACIÓN: escriba el motivo en " +
                       "`sin_cantidad_motivo`, con algo más que una palabra, y " +
                       "hágalo con una cuenta que tenga la facultad." };
    }
    let facultad = null;
    for (const f of ["COORDINADOR", "JEFE_AREA", "AUTORIZA_EXCEPCION", "DIRECCION"]) {
      if (authority.canAuthorize({ userId, authorityCode: f,
                                   scope: "control-tower" }).ok) {
        facultad = f;
        break;
      }
    }
    if (!facultad) {
      return { ok: false, error: "SIN_FACULTAD_PARA_DESPACHAR_SIN_CANTIDAD",
               facultades: ["COORDINADOR", "JEFE_AREA", "AUTORIZA_EXCEPCION", "DIRECCION"],
               alcance_requerido: "control-tower",
               detail: "Despachar sin cantidad planeada es una excepción y " +
                       "necesita una de estas facultades concedidas SOBRE la " +
                       "torre de control: coordinador, jefe de área, autorizado " +
                       "para excepciones o dirección. El motivo está escrito; " +
                       "lo que falta es quién responde por la excepción." };
    }
    contingencia = { por: userId ?? null, facultad, motivo,
                     en: new Date().toISOString() };
  }

  const info = insertar("ct_dispatches", {
    dispatch_code: code, carrier_name: b.carrier_name, carrier_id: b.carrier_id,
    vehicle_plate: b.vehicle_plate, trailer_plate: b.trailer_plate,
    driver_name: b.driver_name, driver_document: b.driver_document,
    driver_phone: b.driver_phone, origin: b.origin, destination: b.destination,
    client_name: b.client_name, product: b.product, lot_ref: b.lot_ref,
    cargo_measure: medida.value, planned_units: b.planned_units ?? null,
    cargo_unit_name: b.cargo_unit_name ?? null,
    planned_kg: b.planned_kg, freight_value: b.freight_value,
    // GOS-519 · La autorización soporte, si el despacho salió sin cantidad.
    // Nula cuando salió con ella, que es el caso normal.
    sin_cantidad_por: contingencia?.por ?? null,
    sin_cantidad_facultad: contingencia?.facultad ?? null,
    sin_cantidad_motivo: contingencia?.motivo ?? null,
    sin_cantidad_en: contingencia?.en ?? null,
    freight_currency: b.freight_currency || "COP",
    sicetac_minimum: b.sicetac_minimum, operation_id: b.operation_id,
    created_by: userId,
    // GOS-72 · La empresa del despacho, en su propia columna.
    //
    // Hasta ahora se deducía de `created_by` en cada consulta que lo
    // necesitaba —GOS-66 lo hizo así en el acta de recibo—. Deducirlo funciona
    // pero depende de que el usuario siga existiendo y en la misma empresa: si
    // lo trasladan, el despacho se muda con él.
    organization_id: organizacionDeUsuario(userId) });

  return { ok: true, id: info.lastInsertRowid, dispatch_code: code,
    ...(mismaPlacaHoy.length ? {
      posible_duplicado: mismaPlacaHoy.map(d => ({ id: d.id, dispatch_code: d.dispatch_code,
                                                   state: d.state })),
      aviso: `La placa ${b.vehicle_plate} ya tiene ${mismaPlacaHoy.length} despacho(s) ` +
             `sin cerrar de hoy: ${mismaPlacaHoy.map(d => d.dispatch_code).join(", ")}. ` +
             `Puede ser un segundo viaje legítimo. Si se envió el formulario dos ` +
             `veces, anule ${code} antes de reportarlo al RNDC: los dos se reportan ` +
             `y uno sería un manifiesto de un viaje que nadie hizo.`,
    } : {}) };
}

function createAdvance(b = {}, userId = null) {
  const falta = faltantes(b, ["carrier_name", "freight_value", "advance_value"]);
  if (falta) return falta;

  // GOS-50 · El concepto se comprueba contra `ADVANCE_CONCEPTS`, que también
  // estaba declarada y sin usar.
  //
  // COMBUSTIBLE, PEAJES y VIATICOS se legalizan con soportes distintos, y
  // «OTROS» existe justamente para lo que no cabe en los tres. Un concepto
  // inventado se saltaba esa decisión: el anticipo quedaba sin saber con qué
  // papel se legaliza, y la legalización es lo que cierra el anticipo.
  //
  // AVISA EN VEZ DE RECHAZAR, Y ESO LO DECIDIÓ UNA PRUEBA QUE SE PUSO ROJA
  //
  // Mi primera versión rechazaba, y rompió siete pruebas que crean un anticipo
  // con `concept: "Flete"`. Las pruebas no estaban mal: esta tabla tiene
  // `freight_value`, `advance_value` y un porcentaje, o sea que su estructura
  // entera describe un anticipo MEDIDO CONTRA EL FLETE, que es la forma más
  // común del anticipo al transportador en Colombia. La lista declarada
  // —COMBUSTIBLE, PEAJES, VIATICOS— son gastos del conductor, que es otra cosa.
  //
  // La lista y la estructura de la tabla se contradicen, y cuál tiene razón es
  // una decisión contable: determina con qué soporte se legaliza cada concepto.
  // No me la dieron, así que no la invento.
  //
  // Rechazar habría frenado un camión por un dato de clasificación. Avisar
  // deja pasar la operación y pone el dato frente a quien lo tiene que revisar.
  // Cuando el dueño confirme la lista, `avisa` se cambia por `requerido`.
  const concepto = listas.valorDeLista(b.concept, CT.ADVANCE_CONCEPTS, "concept",
    { avisa: true, porOmision: "OTROS" });
  if (!concepto.ok) return concepto;
  b = { ...b, concept: concepto.value ?? "OTROS" };
  const avisoConcepto = concepto.aviso || null;

  for (const c of ["freight_value", "advance_value"]) {
    const e = positivo(b, c, { requerido: true });
    if (e) return e;
  }

  // Un anticipo mayor que el flete no es un anticipo: es un préstamo sin
  // respaldo en la operación, y quien lo legalice nunca va a cuadrar.
  if (Number(b.advance_value) > Number(b.freight_value)) {
    return { ok: false, error: "ANTICIPO_MAYOR_QUE_FLETE",
             detail: `El anticipo (${b.advance_value}) supera el flete ` +
                     `(${b.freight_value}). No habría contra qué legalizarlo.` };
  }

  // ─── El porcentaje y el valor no pueden contradecirse ─────────────────────
  //
  // `advance_pct` se guardaba tal como llegaba, sin ninguna relación con
  // `advance_value` y `freight_value`. Con eso se podía guardar un flete de
  // 1.000.000, un anticipo de 500.000 y un porcentaje de 5: el valor dice la
  // mitad y el porcentaje dice la veinteava parte. Los dos campos describen lo
  // mismo y nada obligaba a que concordaran.
  //
  // NO SE ELIGE CUÁL ES EL DATO DE ENTRADA, y eso es a propósito: el acuerdo
  // con la transportadora puede estar pactado en porcentaje ("50% de
  // anticipo") o en valor ("dos millones por adelantado"), y cuál de los dos
  // manda es una regla del negocio que nadie me ha dicho.
  //
  // Así que se RECONCILIA, que funciona bajo las dos lecturas: si llegan los
  // dos, tienen que concordar; si llega uno solo, se deriva el otro. La
  // incoherencia deja de ser posible sin decidir nada por el dueño.
  //
  // El cálculo va en enteros y no en coma flotante: 500000/1000000 en
  // flotantes da 0.5 exacto, pero 333333/1000000 × 100 da 33.3333 con cola, y
  // de ahí sale una comparación que falla por un error de representación.
  const fleteN = Number(b.freight_value);
  const antN   = Number(b.advance_value);
  const pctCalculado = fleteN > 0
    // Cuatro decimales de punto porcentual. No dos: un anticipo de un tercio
    // del flete es 33,3333%, y guardar 33,33 perdería información que el
    // valor sí tiene. La tolerancia de abajo absorbe la diferencia con lo que
    // alguien escriba a mano como "33,33".
    ? Math.round((antN * 1000000) / fleteN) / 10000
    : null;

  let advancePct = pctCalculado;
  if (b.advance_pct !== undefined && b.advance_pct !== null && b.advance_pct !== "") {
    const e = positivo(b, "advance_pct");
    if (e) return e;
    const pctDado = Number(b.advance_pct);
    if (pctDado > 100) {
      return { ok: false, error: "PORCENTAJE_IMPOSIBLE",
               detail: `El anticipo no puede ser el ${pctDado}% del flete.` };
    }
    // Una centésima de punto porcentual de tolerancia: suficiente para que un
    // "33,33" escrito a mano concuerde con el 33,3333 calculado, y no para
    // esconder un 5 contra un 50.
    if (pctCalculado !== null && Math.abs(pctDado - pctCalculado) > 0.01) {
      return { ok: false, error: "PORCENTAJE_NO_CONCUERDA",
               detail: `El porcentaje dice ${pctDado}% pero el anticipo de ` +
                       `${antN} sobre un flete de ${fleteN} es ${pctCalculado}%. ` +
                       `Corrija uno de los dos, o envíe solo uno y se calcula el otro.`,
               porcentaje_enviado: pctDado, porcentaje_calculado: pctCalculado };
    }
    advancePct = pctDado;
  }

  // ─── GOS-99 · DEFECTO 42 · EL ANTICIPO DEL 100 % DEL FLETE ────────────────
  //
  // > «Legítimo en un caso excepcional, impagable como norma, porque si se
  // >  anticipa todo no queda saldo contra el que descontar una novedad de
  // >  entrega. Debe AVISARSE.»                      (auditoría, defecto 42)
  //
  // AVISA Y NO BLOQUEA, Y NO ES UNA CONCESIÓN
  //
  // La auditoría dice «excepcional», no «prohibido». Un anticipo del 100 % se
  // pacta: un transportador nuevo que no da crédito, un viaje que se paga
  // contra entrega del vehículo. Bloquearlo frenaría un camión por una regla
  // que nadie fijó.
  //
  // SE AVISA EN EL CERO EXACTO, Y NO EN UN UMBRAL QUE YO ME INVENTE
  //
  // Es la parte que más conviene explicar. El daño que la auditoría describe
  // —«no queda saldo contra el que descontar»— también lo tiene un anticipo del
  // 99 %: el saldo que queda no alcanza para absorber una novedad normal.
  // Avisar desde el 90 %, o el 95 %, sería más útil.
  //
  // Y sería un número mío. CUÁNTO saldo hace falta depende de cuánto vale una
  // novedad típica en esta operación, que es un dato del negocio que no tengo.
  // Lo que sí es un hecho y no un juicio es que con el 100 % el saldo es CERO:
  // no hay nada que descontar, no es que haya poco. Eso se avisa.
  //
  // El umbral por debajo del 100 % queda preguntado en
  // docs/PREGUNTAS_ABIERTAS.md. El día que llegue el número, esta comparación
  // cambia de `=== 0` a `< umbral` y el aviso ya está escrito.
  //
  // La comparación va contra el SALDO y no contra el porcentaje: el porcentaje
  // ya pasó por la reconciliación de arriba, pero el saldo es lo que de verdad
  // dice la frase de la auditoría, y se calcula con los dos valores que el
  // anticipo guarda.
  const saldoContraNovedades = fleteN - antN;
  const avisoSaldo = saldoContraNovedades === 0
    ? `El anticipo es el 100 % del flete (${antN}), así que NO QUEDA SALDO ` +
      `contra el que descontar una novedad de entrega: ni faltantes, ni ` +
      `averías, ni demoras. Es legítimo si así se pactó; si no, deje un saldo ` +
      `y confírmelo con quien negoció el flete.`
    : null;

  // ─── GOS-81 · El despacho del anticipo se COMPRUEBA, como en la novedad ───
  //
  // EL DEFECTO, PROBADO, Y ESTABA EN EL MISMO ARCHIVO QUE SU CONTRAEJEMPLO
  //
  // `dispatch_id` entraba tal como lo mandaba el cliente. Medido:
  //
  //   anticipo de Ana sobre el despacho de Beto  ->  ok: true
  //   novedad  de Ana sobre el MISMO despacho    ->  DESPACHO_NO_EXISTE
  //
  // `createIssue`, cincuenta líneas más abajo, comprueba el despacho con el
  // filtro de empresa; `createAdvance` no. Dos funciones del mismo archivo,
  // colgando de la misma tabla, con dos conductas distintas: es la misma
  // clase que GOS-74 cerró con las cinco copias del filtro.
  //
  // QUÉ COSTABA
  //
  // El anticipo queda a nombre de la empresa de quien lo crea, así que la otra
  // empresa no lo ve. El daño es que una empresa registra un anticipo de caja
  // contra un flete que no es suyo: la reconciliación de «qué anticipos hay
  // contra este despacho» queda falsa en las dos empresas, y la legalización
  // se haría contra el viaje equivocado.
  //
  // SIGUE SIENDO OPCIONAL, QUE ES POR LO QUE LA COLUMNA ES NULA
  //
  // Un anticipo de combustible se pide antes de que exista el despacho. Lo que
  // no puede es venir y apuntar al despacho de otra empresa.
  // GOS-137 · La moneda del anticipo sale del DESPACHO, que es el flete contra
  // el que se anticipa. No se inventa: `freight_currency` ya existe y ya se
  // escribe, y lo que faltaba era no perderla al pasar al anticipo.
  let monedaDelFlete = null;
  let despachoVerificado = null;
  if (b.dispatch_id !== undefined && b.dispatch_id !== null && b.dispatch_id !== "") {
    const a = filtroDeUsuario(userId);
    const d = db.prepare(
      `SELECT id, freight_currency FROM ct_dispatches WHERE id = ? AND ${a.sql}`)
      .get(b.dispatch_id, ...a.params);
    // Mismo código que la novedad, para que quien lo reciba no tenga que
    // aprender dos nombres para el mismo rechazo.
    if (!d) return { ok: false, error: "DESPACHO_NO_EXISTE", dispatch_id: b.dispatch_id };
    despachoVerificado = d.id;
    monedaDelFlete = d.freight_currency ?? null;
  }

  const code = nextCode("ct_advances", "advance_code", "ANT",
    { organizationId: organizacionDeUsuario(userId) });
  const info = insertar("ct_advances", {
    advance_code: code, dispatch_id: despachoVerificado, carrier_id: b.carrier_id,
    carrier_name: b.carrier_name, freight_value: b.freight_value,
    // Sin despacho queda NULA y no en COP: nulo dice «no se sabe», que es la
    // verdad —un anticipo de combustible se pide antes de que exista el
    // despacho—. Ponerle COP diría que alguien lo decidió.
    currency: monedaDelFlete,
    advance_pct: advancePct, advance_value: b.advance_value,
    concept: b.concept, payment_method: b.payment_method,
    beneficiary: b.beneficiary, requested_at: new Date().toISOString(),
    status: "SOLICITADO", created_by: userId,
    // GOS-73 · La empresa del anticipo, en su propia columna.
    //
    // No se hereda del despacho porque `dispatch_id` es opcional: un anticipo
    // de combustible se puede pedir antes de que el despacho exista. Una fila
    // sin padre no tiene a quién preguntarle de qué empresa es.
    organization_id: organizacionDeUsuario(userId) });

  // El aviso del concepto viaja en la respuesta. Un aviso que el servicio
  // calcula y no devuelve es un aviso que nadie ve, que es la clase de defecto
  // que este sistema ya cerró cuatro veces.
  return { ok: true, id: info.lastInsertRowid, advance_code: code,
           // Los dos avisos viajan juntos y en una lista: un anticipo puede
           // tener a la vez un concepto fuera de la lista y el 100 % del
           // flete, y devolver solo uno dejaría el otro sin decir. Se conserva
           // `aviso` en singular porque ya hay pantallas y pruebas que lo
           // leen —mejorar sin dañar lo que funciona—, y se agrega `avisos`
           // con todos.
           ...(avisoConcepto || avisoSaldo
               ? { aviso: [avisoConcepto, avisoSaldo].filter(Boolean).join(" "),
                   avisos: [avisoConcepto, avisoSaldo].filter(Boolean) }
               : {}),
           // El saldo acompaña a SU aviso y no a cualquiera. Lo tenía colgado
           // del «hay algún aviso» y salía también cuando el único aviso era el
           // del concepto, que no tiene nada que ver con el saldo. Un dato que
           // aparece junto a un aviso que no lo explica es ruido, y lo encontró
           // la prueba que afirma que sin aviso de saldo no hay saldo que
           // explicar.
           ...(avisoSaldo ? { saldo_contra_novedades: saldoContraNovedades } : {}) };
}

function createIssue(b = {}, userId = null) {
  const falta = faltantes(b, ["dispatch_id", "issue_type", "detected_at"]);
  if (falta) return falta;

  // GOS-50 · El tipo se comprueba contra `ISSUE_TYPES`, que estaba declarada,
  // exportada y sin usar: `grep "ISSUE_TYPES.includes("` daba cero en todo el
  // sistema, y la columna tampoco tiene CHECK. Esta función validaba con esmero
  // las fechas, los positivos y la existencia del despacho, y no miraba el tipo.
  //
  // El tipo es lo que DECIDE la regla: FALTANTE se compara contra la tolerancia
  // de merma, AVERIA va contra el seguro, SAQUEO es un hecho punible. Un tipo
  // inventado se guardaba, no disparaba nada, y no aparecía en ningún conteo
  // del tablero porque los conteos agrupan por los tipos conocidos: la novedad
  // existía y era invisible.
  const tipo = listas.valorDeLista(b.issue_type, CT.ISSUE_TYPES, "issue_type",
    { requerido: true });
  if (!tipo.ok) return tipo;
  b = { ...b, issue_type: tipo.value };

  for (const c of ["detected_at", "delivered_at"]) {
    const e = fechaValida(b, c);
    if (e) return e;
  }
  for (const c of ["quantity_kg", "estimated_value"]) {
    const e = positivo(b, c);
    if (e) return e;
  }

  // GOS-52 · `planned_kg` se pide ACÁ, en la consulta que ya existía.
  //
  // Mi primera versión agregaba una segunda consulta al mismo despacho más
  // abajo, y el detector de deuda de alcance heredado la contó como una fuga
  // nueva: subía de 63 a 64. Tenía razón —es una consulta más sobre una tabla
  // hija— y además era redundante: la fila ya estaba leída.
  //
  // Una columna más en la consulta que ya se hace no agrega deuda ni un viaje
  // a la base. El trinquete me hizo escribir mejor código, que es para lo que
  // está.
  // GOS-72 · Acotado por empresa. La novedad se cuelga de un despacho, y
  // colgarla del despacho de otra empresa le crearía un reclamo a nombre de su
  // transportadora con un conteo que su gente nunca hizo.
  const a = filtroDeUsuario(userId);
  const d = db.prepare(
    `SELECT id, delivered_at, state, planned_kg,
             cargo_measure, planned_units, cargo_unit_name
        FROM ct_dispatches WHERE id = ? AND ${a.sql}`)
    .get(b.dispatch_id, ...a.params);
  if (!d) return { ok: false, error: "DESPACHO_NO_EXISTE", dispatch_id: b.dispatch_id };

  // ─── GOS-42 · La fecha de entrega es un HECHO del sistema, no un campo ────
  //
  // La causa del defecto 34 no era que las fechas se pudieran invertir: era que
  // la fecha de entrega SE VOLVÍA A TECLEAR en el formulario de la novedad,
  // cuando el sistema ya la tiene.
  //
  // Cuando el despacho pasa a ENTREGADO, `STATE_STAMP` sella `delivered_at`.
  // Esa es la fecha de verdad, puesta por la máquina de estados en el momento en
  // que ocurrió. Pedirla otra vez en el formulario de la novedad es pedir que
  // alguien la recuerde, y de ahí sale el error que el plazo del artículo 1028
  // convierte en un derecho perdido.
  //
  // Así que si el despacho tiene fecha de entrega, MANDA ella, y se avisa si la
  // tecleada era distinta. No se bloquea: avisar y corregir es mejor que
  // rechazar el registro de una novedad, que es lo que hay que hacer rápido.
  let deliveredAt = b.delivered_at ?? null;
  let avisoEntrega = null;

  if (d.delivered_at) {
    const delSistema = String(d.delivered_at).slice(0, 10);
    if (deliveredAt && String(deliveredAt).slice(0, 10) !== delSistema) {
      avisoEntrega =
        `La fecha de entrega que se escribió (${String(deliveredAt).slice(0, 10)}) ` +
        `no es la que tiene el despacho (${delSistema}, sellada cuando pasó a ` +
        `ENTREGADO). Se usa la del despacho: el plazo de protesta del artículo ` +
        `1028 se cuenta desde la entrega real, y una fecha de más deja un reclamo ` +
        `fuera de plazo con un papel que dice que estaba en plazo.`;
    }
    deliveredAt = d.delivered_at;
  } else if (!deliveredAt) {
    // Sin entrega en el despacho y sin fecha escrita no hay desde cuándo contar
    // el plazo. No se inventa: se dice.
    avisoEntrega =
      `El despacho está en ${d.state} y no tiene fecha de entrega sellada, y no ` +
      `se escribió ninguna. Sin fecha de entrega no se puede calcular el plazo ` +
      `de protesta: la novedad queda registrada, pero habrá que completarla.`;
  }

  // ─── «Notoria» tiene consecuencia legal, así que no se deriva en silencio ─
  //
  // El artículo 1028 pide protesta EN EL ACTO de la entrega si el faltante o la
  // avería es notoria, y dentro de los tres días siguientes en los demás casos.
  // O sea que esta casilla decide qué plazo aplica.
  //
  // Se podría derivar: detectado el mismo día de la entrega es notoria. Pero
  // «notoria» en la norma quiere decir APARENTE a la vista, no detectada ese
  // día: un daño interno hallado el mismo día no es notorio. Derivarlo en
  // silencio sería decidir una calificación jurídica por cuenta propia.
  //
  // Así que se compara y se avisa cuando la casilla contradice las fechas.
  let avisoNotoria = null;
  if (deliveredAt && b.detected_at) {
    const mismoDia = String(b.detected_at).slice(0, 10) === String(deliveredAt).slice(0, 10);
    if (b.notorious && !mismoDia) {
      avisoNotoria =
        `Se marcó como notoria, pero se detectó el ${String(b.detected_at).slice(0, 10)} ` +
        `y la entrega fue el ${String(deliveredAt).slice(0, 10)}. Una novedad notoria ` +
        `es la que se ve en el acto de la entrega: si se detectó después, el plazo ` +
        `es de tres días y no inmediato. Revise la casilla o las fechas.`;
    } else if (!b.notorious && mismoDia) {
      avisoNotoria =
        `Se detectó el mismo día de la entrega y no se marcó como notoria. Puede ` +
        `ser correcto —un daño interno no es aparente aunque se halle ese día— ` +
        `pero si era visible al recibir, la protesta debía formularse en el acto.`;
    }
  }

  // ─── GOS-52 · La evaluación del reclamo SE GUARDA ──────────────────────────
  //
  // EL DEFECTO
  //
  // `ct_delivery_issues` tiene `protest_deadline`, `within_deadline`,
  // `tolerance_kg` y `excess_kg`: los cuatro campos exactos que
  // `controlTower.evaluateIssue` calcula. Y este INSERT ponía doce columnas, sin
  // ninguna de esas cuatro.
  //
  // O sea que `GET /control-tower/issues` devolvía siempre `protest_deadline`
  // y `within_deadline` en `null`, y la única puerta al cálculo
  // —`POST /issues/evaluate`— no la llamaba ningún panel del frontend.
  //
  // El arreglo del defecto 34 calculaba la respuesta correcta y la respuesta no
  // se guardaba nunca en el expediente al que pertenece.
  //
  // POR QUÉ IMPORTA
  //
  // El plazo del artículo 1028 del Código de Comercio son tres días desde la
  // entrega —el mismo día si la avería es notoria—. Pasado eso, el reclamo al
  // transportador se pierde. Si el plazo no queda escrito en la novedad, nadie
  // puede ordenar la lista por «lo que se vence primero», que es justamente la
  // pregunta que hace quien tiene que reclamar.
  //
  // POR QUÉ SE GUARDA EL CÁLCULO Y NO SOLO LOS INSUMOS
  //
  // Guardar solo las fechas y recalcular al leer parece más limpio, y acá no
  // sirve: el plazo depende de la ley vigente el día de la entrega. Si mañana
  // cambia el artículo 1028, recalcular reescribiría la historia de los
  // reclamos viejos. El plazo que se guarda es el que regía cuando se evaluó.
  // Es la misma razón por la que los documentos de este sistema guardan su
  // `payload_hash_algo`.
  //
  // LO QUE PUEDE QUEDAR EN NULL, Y NO ES UN OLVIDO
  //
  // `tolerance_kg` y `excess_kg` necesitan el porcentaje de tolerancia pactado,
  // que NO está guardado en el despacho: vive en el tiquete de báscula, que es
  // otro módulo, y en el contrato. Si quien registra la novedad no lo aporta,
  // los dos quedan en null y se avisa. Inventar una tolerancia sería inventar
  // una cláusula contractual.
  const tolPct = b.tolerance_pct ?? b.tolerancePct ?? null;

  const evaluacion = CT.evaluateIssue({
    deliveredAt: deliveredAt,
    detectedAt: b.detected_at,
    notorious: !!b.notorious,
    quantityKg: b.quantity_kg,
    tolerancePct: tolPct,
    plannedKg: d?.planned_kg ?? null,
    // GOS-59 · La medida sale del DESPACHO y no del formulario de la novedad.
    //
    // Es un hecho de la carga, no una opinión de quien reporta: el despacho ya
    // dijo si va en sacos o a granel cuando se creó. Dejarlo al formulario
    // permitiría que una novedad declarara «peso» sobre un despacho de sacos y
    // recuperara la tolerancia que no le corresponde.
    //
    // Es la misma disciplina del defecto 34, donde la fecha de entrega dejó de
    // teclearse porque el sistema ya la tenía.
    cargoMeasure: d?.cargo_measure ?? "PESO",
    quantityUnits: b.quantity_units,
    detectedPlace: b.detected_place,
  });

  // `ct_delivery_issues` NO tiene `organization_id` a propósito —su
  // `dispatch_id` es NOT NULL, así que la empresa de la novedad es la de su
  // despacho y duplicarla serían dos copias del mismo hecho—, así que la
  // serie se cuenta preguntándole al padre.
  const code = nextCode("ct_delivery_issues", "issue_code", "NOV",
    { organizationId: organizacionDeUsuario(userId),
      padre: "ct_dispatches", fk: "dispatch_id" });
  const info = insertar("ct_delivery_issues", {
    issue_code: code, dispatch_id: b.dispatch_id, issue_type: b.issue_type,
    notorious: b.notorious ? 1 : 0, detected_at: b.detected_at,
    delivered_at: deliveredAt, quantity_kg: b.quantity_kg,
    estimated_value: b.estimated_value,
    evidence: b.evidence, status: "ABIERTA", created_by: userId,
    protest_deadline: evaluacion.protest_deadline,
    // `within_deadline` puede ser `null` a propósito: con las fechas
    // incoherentes no se sabe, y guardar `0` diría «fuera de plazo», que es
    // otra afirmación. En SQLite el booleano va como 1/0.
    within_deadline: evaluacion.within_deadline === null
      ? null : (evaluacion.within_deadline ? 1 : 0),
    tolerance_kg: evaluacion.tolerance_kg,
    excess_kg: evaluacion.excess_kg,
    // GOS-66 · Y la tolerancia y el exceso CONTADOS, que GOS-59 calculaba y
    // devolvía en la respuesta sin guardarlos. Para una carga contada la fila
    // quedaba sin tolerancia ni exceso —las de kilos son nulas porque la medida
    // es unidades— así que el dato salía una vez y se perdía.
    tolerance_units: evaluacion.tolerance_units ?? null,
    excess_units: evaluacion.excess_units ?? null,
    quantity_units: b.quantity_units ?? null,
    detected_place: b.detected_place ?? null,
    // El responsable sugerido NO sobreescribe lo que escribió una persona: si
    // vino en el cuerpo, manda el cuerpo. El sistema deduce y propone; no
    // decide a quién se le cobra.
    responsible: b.responsible ?? evaluacion.responsable_sugerido,
    // GOS-509 · LA EVIDENCIA QUE PERMITE INVOCAR LA TOLERANCIA.
    //
    // El Decreto 1165 admite hasta el 5 % a granel, pero la respuesta del
    // dueño recuerda que estar dentro NO basta: hay que justificar la merma
    // técnicamente y certificar el pesaje con báscula portuaria autorizada o
    // inspección de calados.
    //
    // Se guarda CON la novedad y no aparte, porque la novedad es lo que se
    // muestra el día que haya que sustentar la diferencia. Esta línea faltaba
    // y lo atrapó la prueba: el acta recibía el método, lo validaba, dejaba
    // de avisar... y lo tiraba. Habría quedado un acta sin aviso y sin
    // sustento, que es peor que una con aviso.
    weighing_method: b.weighing_method ?? null,
    technical_justification: b.technical_justification ?? null });

  // POR QUÉ NO HAY AVISO CUANDO FALTA LA TOLERANCIA, Y ME LO ENSEÑÓ UNA PRUEBA
  //
  // Mi primera versión avisaba «no se aportó el porcentaje de tolerancia» en
  // toda novedad con peso. Rompió la prueba «REPARADO: si coinciden no avisa de
  // nada», cuyo comentario dice: «La mitad que importa: un aviso que sale
  // siempre se aprende a ignorar».
  //
  // Y tenía razón, por una razón que no había visto: la tolerancia pactada NO
  // se guarda en ninguna parte del sistema —vive en el tiquete de báscula, que
  // es otro módulo, y en el contrato—, así que ese aviso saldría SIEMPRE.
  // Siempre. Y el canal de avisos de esta misma respuesta lleva el de fechas
  // incoherentes, que es el que hace perder un reclamo. Llenarlo de ruido es
  // apagar el que importa.
  //
  // El dato se devuelve como campo —`tolerancia_pactada`— para que la pantalla
  // lo muestre donde corresponde, y el hueco de fondo queda como PREGUNTA PARA
  // EL DUEÑO: ¿dónde se registra la tolerancia de merma pactada con cada
  // cliente o transportador? Mientras no haya respuesta, `tolerance_kg` y
  // `excess_kg` quedan en null, que es la verdad, y no en un número inventado.
  const avisos = [avisoEntrega, avisoNotoria, evaluacion.warning].filter(Boolean);

  return { ok: true, id: info.lastInsertRowid, issue_code: code,
           delivered_at: deliveredAt,
           protest_deadline: evaluacion.protest_deadline,
           within_deadline: evaluacion.within_deadline,
           claimable: evaluacion.claimable,
           cargo_measure: evaluacion.cargo_measure,
           excess_units: evaluacion.excess_units,
           responsable_sugerido: evaluacion.responsable_sugerido,
           tolerancia_pactada: tolPct,
           ...(avisos.length ? { aviso: avisos.join(" "), avisos } : {}) };
}

// ─── Facturación ─────────────────────────────────────────────────────────────

function createResolution(b = {}, userId = null) {
  const falta = faltantes(b, ["resolution_no", "prefix", "number_from",
                              "number_to", "valid_from", "valid_until"]);
  if (falta) return falta;

  for (const c of ["valid_from", "valid_until"]) {
    const e = fechaValida(b, c, { requerido: true });
    if (e) return e;
  }
  if (String(b.valid_until) < String(b.valid_from)) {
    return { ok: false, error: "VIGENCIA_INVERTIDA",
             detail: "La resolución no puede vencer antes de empezar." };
  }

  const from = Number(b.number_from), to = Number(b.number_to);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1) {
    return { ok: false, error: "RANGO_INVALIDO",
             detail: "El rango de numeración debe ser de enteros positivos." };
  }
  if (to < from) {
    return { ok: false, error: "RANGO_INVERTIDO",
             detail: `El rango va de ${from} a ${to}: el final es menor que el inicio.` };
  }

  // ALCANCE GLOBAL A PROPOSITO: el número de resolución se comprueba contra
  // TODO el grupo, no solo contra la empresa que la registra.
  //
  // No es descuido y no es pereza: el número de resolución identifica el acto
  // administrativo de la DIAN. Dos filas con el mismo número en el sistema
  // —de la misma empresa o de dos— significan que alguien registró la misma
  // resolución dos veces, y el riesgo de eso es numerar dos facturas con el
  // mismo consecutivo. Acotarlo por empresa dejaría pasar el duplicado en
  // cuanto el usuario que registra sea de otra, que es exactamente el error
  // que comete quien tiene acceso a dos empresas del grupo.
  if (db.prepare("SELECT 1 FROM fe_resolutions WHERE resolution_no = ?").get(b.resolution_no)) {
    return { ok: false, error: "RESOLUCION_DUPLICADA", resolution_no: b.resolution_no };
  }

  // Dos resoluciones vigentes del mismo prefijo con rangos que se solapan
  // producen números repetidos, y un número repetido ante la DIAN no se
  // arregla con una corrección: hay que anular y volver a emitir.
  // GOS-133 · El solape se mira DENTRO de la empresa, al contrario que el
  // número de arriba, y la diferencia tiene motivo.
  //
  // El rango lo autoriza la DIAN a UN NIT. Dos empresas del grupo pueden tener
  // cada una su resolución con el mismo prefijo y el mismo rango, porque son
  // dos autorizaciones distintas y el consecutivo de cada una vive en su propia
  // numeración. Con la comprobación global, la segunda empresa no podía
  // registrar su resolución legítima: el sistema le decía que se solapaba con
  // una que no es suya.
  //
  // Lo que el solape de verdad impide —dos rangos de la MISMA empresa que
  // producen el mismo número— se sigue impidiendo.
  const empresaTitular = organizacionDeUsuario(userId);
  const solape = db.prepare(`SELECT resolution_no FROM fe_resolutions
    WHERE prefix = ? AND active = 1 AND number_from <= ? AND number_to >= ?
      AND organization_id IS ?`)
    .get(b.prefix, to, from, empresaTitular);
  if (solape) {
    return { ok: false, error: "RANGO_SOLAPADO", with: solape.resolution_no,
             detail: `El rango se solapa con la resolución ${solape.resolution_no} ` +
                     `del mismo prefijo. Dos rangos solapados producen números repetidos.` };
  }

  // GOS-133 · La resolución queda a nombre de UNA empresa: la DIAN la expide a
  // un NIT, y hasta ahora era un pozo común del que cualquiera numeraba.
  const info = insertar("fe_resolutions", {
    resolution_no: b.resolution_no, doc_type: b.doc_type || "FACTURA_VENTA",
    prefix: b.prefix, number_from: from, number_to: to, current_number: from - 1,
    valid_from: b.valid_from, valid_until: b.valid_until,
    technical_key: b.technical_key, active: 1, created_by: userId,
    organization_id: empresaTitular });

  return { ok: true, id: info.lastInsertRowid };
}

// ─── Animales vivos ──────────────────────────────────────────────────────────

function createLot(b = {}, userId = null) {
  const falta = faltantes(b, ["species_code", "head_count"]);
  if (falta) return falta;

  if (numeroAmbiguo(b.head_count)) {
    return { ok: false, error: "NUMERO_AMBIGUO", field: "head_count",
             detail: `"${b.head_count}" se puede leer de dos maneras. ` +
                     `Escriba las cabezas sin separador de miles: 1500.` };
  }
  const head = Number(b.head_count);
  if (!Number.isInteger(head) || head < 1) {
    return { ok: false, error: "CABEZAS_INVALIDAS",
             detail: `El lote debe tener al menos una cabeza, llegó "${b.head_count}".` };
  }
  const e = positivo(b, "avg_weight_kg");
  if (e) return e;

  const sp = db.prepare("SELECT code, active FROM animal_species WHERE code = ?")
               .get(b.species_code);
  if (!sp) return { ok: false, error: "ESPECIE_DESCONOCIDA", species_code: b.species_code };
  if (!sp.active) {
    return { ok: false, error: "ESPECIE_FUERA_DE_ALCANCE", species_code: b.species_code,
             detail: `${b.species_code} no está activa en el catálogo.` };
  }

  for (const c of ["quarantine_start", "quarantine_end"]) {
    const f = fechaValida(b, c);
    if (f) return f;
  }
  // La cuarentena no termina antes de empezar. `createAudit` ya hacía esta
  // misma comprobación sobre sus dos fechas; aquí faltaba, y una cuarentena
  // invertida pasa por buena: el lote queda con una cuarentena de días
  // negativos y nadie lo mira hasta que el país de destino pide el
  // certificado.
  if (b.quarantine_start && b.quarantine_end &&
      String(b.quarantine_end) < String(b.quarantine_start)) {
    return { ok: false, error: "FECHAS_INVERTIDAS",
             detail: "La cuarentena no puede terminar antes de empezar." };
  }

  const code = b.lot_code || nextCode("animal_lots", "lot_code", "LOT",
    { organizationId: organizacionDeUsuario(userId) });
  // ALCANCE GLOBAL A PROPOSITO: `lot_code` tiene UNIQUE a nivel de tabla, así
  // que «¿ya existe este código?» es una pregunta global por construcción.
  // Acotarla por empresa haría que un código de otra empresa no se encontrara
  // acá y el INSERT reventara contra el UNIQUE con un error de base de datos
  // en vez de un `CODIGO_EN_USO`. Lo que la respuesta NO dice es de quién es:
  // solo que ese código ya está tomado.
  if (db.prepare("SELECT 1 FROM animal_lots WHERE lot_code = ?").get(code)) {
    return { ok: false, error: "CODIGO_EN_USO", code };
  }

  // ─── DEFECTO 39 · El peso total no puede contradecir al promedio ──────────
  //
  // El alta calculaba el total cuando no venía, pero si venía lo creía sin
  // comparar. 120 cabezas de 410 kg son 49.200 kg; quien escribió 4.920 se
  // saltó un cero y el lote quedaba declarando una décima parte de su peso.
  //
  // Eso no se queda en la base: el peso declarado del lote va al certificado
  // zoosanitario, al manifiesto y al cálculo de la bodega del buque. Un lote
  // que dice pesar la décima parte se carga mal.
  //
  // Es la misma reconciliación que los anticipos de flete, y por la misma
  // razón: dos campos que describen lo mismo no pueden poder contradecirse.
  // Tampoco se elige cuál manda —un lote se pesa en bruto en la balanza del
  // camión, o se estima por cabeza, según dónde se cargue— así que si llegan
  // los dos tienen que concordar, y si llega uno se deriva el otro.
  const prom = b.avg_weight_kg === undefined || b.avg_weight_kg === null || b.avg_weight_kg === ""
    ? null : Number(b.avg_weight_kg);
  const totalDado = b.total_weight_kg === undefined || b.total_weight_kg === null ||
                    b.total_weight_kg === "" ? null : Number(b.total_weight_kg);

  for (const [campo, valor] of [["avg_weight_kg", prom], ["total_weight_kg", totalDado]]) {
    if (valor === null) continue;
    if (!Number.isFinite(valor) || valor <= 0) {
      return { ok: false, error: "PESO_INVALIDO", field: campo, value: b[campo],
               detail: `${campo} tiene que ser un peso en kilos mayor que cero.` };
    }
  }

  let total = totalDado;
  if (prom !== null && totalDado !== null) {
    const esperado = prom * head;
    // Tolerancia del uno por ciento: el promedio por cabeza viene redondeado
    // de la balanza, así que un total pesado de verdad nunca cuadra al gramo
    // con el promedio × cabezas. El uno por ciento cubre ese redondeo y no
    // alcanza para esconder un cero de diferencia, que es el error real.
    const desvio = Math.abs(totalDado - esperado) / esperado;
    if (desvio > 0.01) {
      return { ok: false, error: "PESO_NO_CONCUERDA",
               detail: `El total declarado (${totalDado} kg) no concuerda con ` +
                       `${head} cabezas de ${prom} kg, que son ${esperado} kg. ` +
                       `Corrija uno de los dos, o envíe solo uno y se calcula el otro.`,
               total_declarado: totalDado, total_calculado: esperado,
               desvio_pct: Math.round(desvio * 10000) / 100 };
    }
  } else if (prom !== null) {
    total = prom * head;
  } else if (totalDado !== null && head > 0) {
    // Si solo viene el total, el promedio se deriva: dejarlo nulo obligaría a
    // recalcularlo en cada pantalla que lo muestre, y cada una lo redondearía
    // a su manera.
    b.avg_weight_kg = Math.round((totalDado / head) * 100) / 100;
  }
  // ─── GOS-521 · EL VIAJE DEL LOTE, Y QUÉ BUQUE LO LLEVA ────────────────────
  //
  // Respuesta del dueño a la P77: «buque fletado de pie con espacio en buques
  // especializados, vivos, despiertos, comiendo y tomando agua; son buques
  // especializados». Fletado ⇒ `vessel_voyages`.
  //
  // El viaje es OPCIONAL: un lote nace en finca y se embarca después, así que
  // exigirlo al crearlo impediría registrarlo cuando todavía no hay buque.
  // Pero si se declara, tiene que EXISTIR: un identificador de viaje inventado
  // es peor que ninguno, porque parece trazabilidad y no lo es.
  //
  // AVISA Y NO BLOQUEA cuando el buque no es especializado, y la diferencia es
  // deliberada. El dueño dijo que son buques especializados y es importante;
  // pero bloquear impediría registrar un lote cuyo buque todavía no está dado
  // de alta con su tipo, y eso empujaría a no registrarlo —que es peor que
  // registrarlo con un aviso—. Queda preguntado si debe bloquear.
  let avisoBuque = null;
  if (b.voyage_id !== undefined && b.voyage_id !== null && b.voyage_id !== "") {
    // ─── EL VIAJE SE ACOTA POR LA EMPRESA DE SU FLETAMENTO ──────────────────
    //
    // `vessel_voyages` no lleva `organization_id`: cuelga de `charter_fixtures`,
    // que sí lo lleva. Mi primera versión consultaba el viaje SOLO por id, y
    // dos detectoras lo atraparon —«ninguna consulta por id sobre una tabla
    // acotada se salva solo por el vecindario»—.
    //
    // Tenían razón y el defecto era real: un lote de una empresa habría podido
    // atarse al buque de OTRA, y la existencia misma de ese viaje es
    // información que no le corresponde. El `JOIN` al fletamento es lo que lo
    // impide, y es el mismo patrón que usa el resto del módulo de fletamento.
    const empresaDelLote = organizacionDeUsuario(userId);
    const v = db.prepare(`SELECT v.id, ve.vessel_name, ve.vessel_type
      FROM vessel_voyages v
      JOIN charter_fixtures cf ON cf.id = v.fixture_id
      LEFT JOIN vessels ve ON ve.id = v.vessel_id
      WHERE v.id = ? AND cf.organization_id = ?`)
      .get(Number(b.voyage_id), empresaDelLote);
    if (!v) {
      return { ok: false, error: "VIAJE_NO_EXISTE", voyage_id: b.voyage_id,
               detail: "Ese viaje no existe. Un lote atado a un viaje inventado " +
                       "parece trazabilidad y no lo es: el día que haya que " +
                       "atribuir una mortalidad, no se sabría a cuál buque." };
    }
    if (v.vessel_type && v.vessel_type !== "LIVESTOCK_CARRIER") {
      avisoBuque = {
        tipo: "BUQUE_NO_ESPECIALIZADO",
        vessel_name: v.vessel_name, vessel_type: v.vessel_type,
        detail: `El buque de ese viaje está registrado como ${v.vessel_type}, ` +
                `no como transporte especializado de ganado. Los animales en ` +
                `pie viajan de pie, con espacio, despiertos, comiendo y ` +
                `tomando agua: eso exige un buque ganadero. Se registra el ` +
                `lote, pero quede dicho.` };
    }
  }

  const info = insertar("animal_lots", {
    voyage_id: b.voyage_id || null,
    lot_code: code, species_code: b.species_code, head_count: head,
    avg_weight_kg: b.avg_weight_kg, total_weight_kg: total,
    origin_country: b.origin_country, origin_farm: b.origin_farm,
    destination_country: b.destination_country, destination: b.destination,
    client_name: b.client_name, operation_kind: b.operation_kind,
    status: "ABIERTO", quarantine_start: b.quarantine_start,
    quarantine_end: b.quarantine_end, operation_id: b.operation_id,
    created_by: userId,
    // GOS-74 · La empresa del lote, en su propia columna. De ella cuelgan el
    // dictamen veterinario y la mortalidad.
    organization_id: organizacionDeUsuario(userId) });

  // GOS-521 · El aviso del buque viaja CON la respuesta: guardarlo solo en
  // auditoría sirve para explicar lo que pasó, no para evitarlo.
  return { ok: true, id: info.lastInsertRowid, lot_code: code,
           ...(avisoBuque ? { aviso: avisoBuque } : {}) };
}

// ─── Sistema de gestión ──────────────────────────────────────────────────────

function createMgDocument(b = {}, userId = null) {
  const falta = faltantes(b, ["code", "title"]);
  if (falta) return falta;
  if (db.prepare("SELECT 1 FROM mg_documents WHERE code = ?").get(b.code)) {
    return { ok: false, error: "CODIGO_EN_USO", code: b.code };
  }
  const info = insertar("mg_documents", {
    code: b.code, title: b.title, doc_type: b.doc_type, process_id: b.process_id,
    norms: b.norms, retention_years: b.retention_years, active: 1,
    created_by: userId });
  return { ok: true, id: info.lastInsertRowid };
}

function createAudit(b = {}, userId = null) {
  // Una auditoría interna sin alcance no es auditable: la norma exige definir
  // criterios y alcance antes de ejecutarla, y un registro sin ellos solo
  // sirve para que el programa anual parezca cumplido.
  const falta = faltantes(b, ["scope"]);
  if (falta) return falta;

  for (const c of ["planned_from", "planned_to"]) {
    const e = fechaValida(b, c);
    if (e) return e;
  }
  if (b.planned_from && b.planned_to && String(b.planned_to) < String(b.planned_from)) {
    return { ok: false, error: "FECHAS_INVERTIDAS",
             detail: "La auditoría no puede terminar antes de empezar." };
  }

  // Un auditor no audita su propio proceso. Es la independencia que la norma
  // exige, y sin ella el informe no vale: se deja anotar el motivo cuando no
  // hay más remedio, pero no se omite en silencio.
  if (b.lead_auditor_id && b.process_id && !b.independence_note) {
    const propio = db.prepare(`SELECT 1 FROM mg_processes
      WHERE id = ? AND owner_id = ?`).get(b.process_id, b.lead_auditor_id);
    if (propio) {
      return { ok: false, error: "AUDITOR_NO_INDEPENDIENTE",
               detail: "El auditor líder es dueño del proceso que auditaría. " +
                       "Si no hay alternativa, hay que declararlo en independence_note." };
    }
  }

  // GOS-130 · La empresa se ESCRIBE y se cuenta. Contar por una columna que
  // nadie llena es contar filas en nulo: el código diría la empresa y la
  // serie seguiría siendo una sola. Es el defecto de GOS-128, que tenía
  // mejor cara que el original.
  const empresa = organizacionDeUsuario(userId);
  const code = nextCode("mg_audits", "audit_code", "AUD", { organizationId: empresa });
  const info = insertar("mg_audits", {
    audit_code: code, program_id: b.program_id, audit_type: b.audit_type,
    norms: b.norms, scope: b.scope, lead_auditor_id: b.lead_auditor_id,
    team: b.team ? JSON.stringify(b.team) : undefined,
    independence_note: b.independence_note, planned_from: b.planned_from,
    planned_to: b.planned_to, status: "PLANIFICADA", created_by: userId,
    organization_id: empresa });

  return { ok: true, id: info.lastInsertRowid, audit_code: code };
}

function createFinding(b = {}, userId = null) {
  const falta = faltantes(b, ["description"]);
  if (falta) return falta;
  const e = fechaValida(b, "due_date");
  if (e) return e;

  // GOS-50 · El tipo de hallazgo se comprueba contra `FINDING_TYPES`, que
  // estaba declarada y sin usar.
  //
  // Acá el tipo no es una etiqueta: es la GRAVEDAD. Una NC_MAYOR obliga a
  // acción correctiva con plazo y verificación de eficacia; una OBSERVACION no.
  // Un tipo inventado dejaba el hallazgo sin gravedad, y por tanto sin la
  // obligación que le correspondía, en un módulo cuya razón de ser es demostrar
  // ante un auditor externo que los hallazgos se cierran.
  //
  // Por omisión OBSERVACION, que es el grado más bajo: si alguien no declara la
  // gravedad, el sistema no se la inventa hacia arriba ni la deja en blanco.
  const tipo = listas.valorDeLista(b.finding_type, MG.FINDING_TYPES, "finding_type",
    { porOmision: "OBSERVACION" });
  if (!tipo.ok) return tipo;
  b = { ...b, finding_type: tipo.value };

  // GOS-130 · La empresa se ESCRIBE y se cuenta. Contar por una columna que
  // nadie llena es contar filas en nulo: el código diría la empresa y la
  // serie seguiría siendo una sola. Es el defecto de GOS-128, que tenía
  // mejor cara que el original.
  const empresa = organizacionDeUsuario(userId);
  const code = nextCode("mg_findings", "finding_code", "HAL", { organizationId: empresa });
  const info = insertar("mg_findings", {
    finding_code: code, source: b.source ?? "AUDITORIA", audit_id: b.audit_id,
    process_id: b.process_id, requirement_id: b.requirement_id, norms: b.norms,
    finding_type: b.finding_type, description: b.description,
    objective_evidence: b.objective_evidence, responsible_id: b.responsible_id,
    due_date: b.due_date, status: "ABIERTO", created_by: userId,
    organization_id: empresa });

  // Defecto 35 · Un hallazgo nacía ABIERTO y ya incumplido.
  //
  // `due_date: "2019-01-01"` entraba sin una palabra, y el hallazgo contaminaba
  // todo indicador de cumplimiento del plan de acción desde el primer día: un
  // compromiso que nació vencido no lo incumplió nadie.
  //
  // AVISA Y NO BLOQUEA, como recomendó la auditoría: cargar un hallazgo viejo
  // —una auditoría del año pasado que se está digitalizando— con su fecha real
  // es legítimo, y bloquearlo obligaría a inventar una fecha falsa, que es peor.
  //
  // La fecha se compara contra el día de la OPERACIÓN y no contra `new Date()`:
  // el servidor corre en UTC y la operación está en UTC−5, así que durante las
  // cinco primeras horas del día UTC un plazo «para hoy» en Colombia aparecería
  // como vencido.
  let aviso = null;
  if (b.due_date) {
    const hoy = fecha.hoy();
    const vence = String(b.due_date).slice(0, 10);
    if (vence < hoy) {
      aviso = `El hallazgo nace con fecha de cierre ya vencida (${vence}, hoy ` +
              `es ${hoy}). Si es un hallazgo viejo que se está cargando, está ` +
              `bien; si no, el plazo de acción es el que hay que corregir, ` +
              `porque va a contar como incumplido desde el primer día.`;
    }
  }

  return { ok: true, id: info.lastInsertRowid, finding_code: code,
           ...(aviso ? { aviso } : {}) };
}

// ─── Agronegocios ────────────────────────────────────────────────────────────

function saveCosting(b = {}, userId = null, resultado = null) {
  const e = positivo(b, "quantity_t", { requerido: true });
  if (e) return e;
  if (Number(b.quantity_t) === 0) {
    return { ok: false, error: "CANTIDAD_CERO",
             detail: "Un costeo de cero toneladas no cuesta nada: revise la cantidad." };
  }

  // GOS-130 · La empresa se ESCRIBE y se cuenta. Contar por una columna que
  // nadie llena es contar filas en nulo: el código diría la empresa y la
  // serie seguiría siendo una sola. Es el defecto de GOS-128, que tenía
  // mejor cara que el original.
  const empresa = organizacionDeUsuario(userId);
  const code = nextCode("agro_costings", "costing_code", "COST", { organizationId: empresa });
  const r = resultado || {};

  const info = insertar("agro_costings", {
    costing_code: code, product_id: b.product_id, presentation_id: b.presentation_id,
    incoterm: b.incoterm, quantity_t: b.quantity_t,
    fob_usd_t: b.fobUsdT ?? b.fob_usd_t, freight_usd_t: b.freightUsdT ?? b.freight_usd_t,
    insurance_pct: b.insurancePct ?? b.insurance_pct, cif_usd_t: r.cif ?? b.cif_usd_t,
    trm: b.trm, trm_date: b.trm_date, tariff_pct: b.tariffPct ?? b.tariff_pct,
    vat_pct: b.vatPct ?? b.vat_pct, margin_pct: b.marginPct ?? b.margin_pct,
    total_cost_cop_t: r.total_cost_cop_t, sale_price_cop_t: r.sale_price_cop_t,
    status: "BORRADOR", created_by: userId, organization_id: empresa });

  const id = info.lastInsertRowid;

  // Las líneas del costeo, si el cálculo las produjo. Sin ellas el costeo es
  // un número sin explicación, y un número sin explicación no se audita.
  if (Array.isArray(r.lines) && r.lines.length) {
    const ins = db.prepare(`INSERT INTO agro_costing_lines
      (costing_id, sequence, concept, category, amount_cop_t, is_tax, note)
      VALUES (?,?,?,?,?,?,?)`);
    db.transaction(() => r.lines.forEach((l, i) =>
      ins.run(id, i + 1, l.concept, l.category, l.amount_cop_t,
              l.is_tax ? 1 : 0, l.note ?? null)))();
  }

  return { ok: true, id, costing_code: code };
}

module.exports = {
  nextCode, faltantes, positivo, fechaValida, numeroAmbiguo,
  createDispatch, createAdvance, createIssue,
  createResolution, createLot,
  createMgDocument, createAudit, createFinding,
  saveCosting,
};
