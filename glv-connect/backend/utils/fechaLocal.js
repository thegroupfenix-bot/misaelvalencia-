"use strict";
// GOS-29 · La fecha de hoy donde está la operación, no donde está el servidor.
//
// EL DEFECTO QUE ESTO ARREGLA
//
// `new Date().toISOString().slice(0, 10)` da la fecha en UTC. El servidor
// corre en UTC y la operación está en Bogotá (UTC−5) y en Brasil (UTC−3), así
// que entre las 19:00 y la medianoche de Bogotá —cinco horas de cada día, que
// son horas de trabajo en un puerto— el servidor ya cree que es mañana.
//
// Reproducido por el auditor sobre la vigencia de una resolución de la DIAN
// vigente hasta el 31 de diciembre de 2026:
//
//   31-dic-2026 19:30 Bogotá  ->  RESOLUTION_EXPIRED
//                                 deja de facturar cuatro horas y media antes
//   31-dic-2025 19:30 Bogotá  ->  numera SETP1
//                                 un día ANTES de entrar en vigencia, que es
//                                 causal de rechazo de la DIAN
//
// Las dos direcciones son caras: la primera para la operación, la segunda para
// el cumplimiento.
//
// POR QUÉ ES CONFIGURABLE Y NO BOGOTÁ FIJO
//
// El dueño dijo que exportan la mayor parte desde Brasil y que el sistema lo
// van a usar funcionarios brasileños, puertos de Brasil y operadores navieros.
// Brasil no está en la misma hora que Colombia, así que fijar Bogotá sería
// trasladar el defecto a quien más va a usar el sistema.
//
// `GOS_TIMEZONE` fija la zona de la operación. Por omisión América/Bogotá,
// porque es donde está la DIAN, que es el único que exige una fecha legal.
//
// POR QUÉ SIN LIBRERÍA
//
// `Intl.DateTimeFormat` está en Node desde hace años y conoce las zonas, los
// cambios de horario de verano de Brasil incluidos. Una librería de fechas
// sería una dependencia más que mantener para resolver algo que la plataforma
// ya resuelve bien.
//
// El formato `en-CA` da exactamente AAAA-MM-DD, que es el mismo que usan las
// columnas de fecha de este sistema, así que la comparación de texto que ya
// hay por todo lado sigue sirviendo.

const ZONA_POR_OMISION = "America/Bogota";

function zonaDeOperacion() {
  return process.env.GOS_TIMEZONE || ZONA_POR_OMISION;
}

// Memoizado por zona: construir un `Intl.DateTimeFormat` no es gratis y esto
// se llama en cada reserva de consecutivo y en cada liquidación de almacenaje.
const formateadores = new Map();
function formateador(zona) {
  if (!formateadores.has(zona)) {
    formateadores.set(zona, new Intl.DateTimeFormat("en-CA", {
      timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit",
    }));
  }
  return formateadores.get(zona);
}

// AAAA-MM-DD en la zona de la operación.
function hoy(zona = zonaDeOperacion()) {
  try {
    return formateador(zona).format(new Date());
  } catch (e) {
    // Una zona mal escrita en la variable de entorno no puede tumbar la
    // facturación. Se avisa fuerte UNA vez y se sigue en la zona por omisión,
    // que es peor que la correcta y mucho mejor que UTC.
    if (!avisoZonaEmitido) {
      avisoZonaEmitido = true;
      console.error(`[fecha] GOS_TIMEZONE="${zona}" no es una zona horaria válida; ` +
                    `se usa ${ZONA_POR_OMISION}. Corríjala: las fechas legales ` +
                    `dependen de esto. (${e.message})`);
    }
    return formateador(ZONA_POR_OMISION).format(new Date());
  }
}
let avisoZonaEmitido = false;

// La fecha y la hora locales, para cuando hace falta el instante y no el día.
function ahora(zona = zonaDeOperacion()) {
  const d = new Date();
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const p = {};
  for (const { type, value } of f.formatToParts(d)) p[type] = value;
  // `hour` puede venir como "24" a medianoche en algunos entornos.
  const hora = p.hour === "24" ? "00" : p.hour;
  return `${p.year}-${p.month}-${p.day} ${hora}:${p.minute}:${p.second}`;
}

// Cuántos días calendario hay entre dos fechas AAAA-MM-DD, contando en la zona
// de la operación. Se usa para días de almacenaje y plazos de pago, donde un
// día de más o de menos es dinero.
//
// Se construye el mediodía UTC a propósito: cualquier hora cercana a la
// medianoche se desplazaría de día al cambiar de zona, y el mediodía está lo
// bastante lejos de los dos bordes en toda zona del continente.
function diasEntre(desde, hasta) {
  if (!desde || !hasta) return null;
  const a = Date.parse(`${String(desde).slice(0, 10)}T12:00:00Z`);
  const b = Date.parse(`${String(hasta).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

// ─── Convertir lo que YA está guardado en UTC al día de la operación ─────────
//
// GOS-45 · El defecto que esto cierra, encontrado por la auditoría divergente.
//
// `hoy()` arregló el lado de la LECTURA en siete consultas. El lado de la
// ESCRITURA siguió con el reloj del servidor: `user_functions.valid_from`
// tenía `DEFAULT (datetime('now'))`, que es UTC. Entre las 19:00 y la
// medianoche de Bogotá el servidor estampaba la fecha de mañana y la lectura
// la comparaba contra hoy, así que:
//
//   - una función concedida a las 19:30 no servía hasta la medianoche;
//   - una REVOCACIÓN de acceso tardaba hasta cinco horas en morder;
//   - la pantalla decía «concedido» y la petición respondía 403.
//
// Y la suite entera se ponía roja todos los días a las 19:00 de Bogotá, lo
// que hizo que un «2592 pruebas, 0 fallas» fuera verdad solo media jornada.
//
// POR QUÉ HAY DOS FUNCIONES Y NO UNA
//
// En este sistema conviven dos cosas distintas en columnas que se parecen:
//
//   - un INSTANTE estampado por la máquina (`created_at`, `opened_at`,
//     `granted_at`), que se guarda en UTC por convención y está bien así;
//   - una FECHA de vigencia que escribe una persona (`valid_until`,
//     `valid_from` en las otras veinte tablas), que ya está en el calendario
//     de la operación.
//
// Desplazar la segunda sería el mismo defecto al revés: un permiso que vence
// «el 31 de diciembre» pasaría a vencer el 30. Por eso `diaLocalDe` deja
// pasar sin tocar lo que ya es AAAA-MM-DD, y solo convierte lo que trae hora.
function diaLocalDe(valor, zona = zonaDeOperacion()) {
  if (valor === null || valor === undefined || valor === "") return null;
  const s = String(valor).trim();
  // Ya es una fecha del calendario de la operación: no se toca.
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // SQLite guarda "AAAA-MM-DD HH:MM:SS" sin zona, y es UTC.
  const iso = /^\d{4}-\d{2}-\d{2} /.test(s) ? s.replace(" ", "T") + "Z" : s;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  try { return formateador(zona).format(new Date(t)); }
  catch { return formateador(ZONA_POR_OMISION).format(new Date(t)); }
}

// El desfase de la zona de la operación AHORA MISMO, escrito como modificador
// de SQLite ("-5 hours"), para las consultas que tienen que comparar el día de
// una columna estampada en UTC contra el día de la operación:
//
//   WHERE date(created_at, '-5 hours') = '2026-12-07'
//
// POR QUÉ SE CALCULA Y NO SE ESCRIBE "-5 hours" A MANO
//
// SQLite no conoce las zonas horarias: solo sabe sumar y restar horas. Poner
// −5 fijo sería volver a clavar Bogotá, y el dueño dijo que el sistema lo van
// a usar también en Brasil, que además tiene horario de verano. Se le pregunta
// a `Intl` cuánto vale el desfase hoy, y se usa eso.
//
// Es exacto para las consultas que preguntan por HOY, que son todas las que lo
// usan. Para una fecha histórica cercana a un cambio de horario de verano
// podría errar en una hora; cuando haga falta eso, se convierte en JS con
// `diaLocalDe` y no en SQL.
function desfaseSqlite(zona = zonaDeOperacion()) {
  const ahoraUtc = new Date();
  const local = Date.parse(`${diaLocalDe(ahoraUtc.toISOString(), zona)}T${ahora(zona).slice(11)}Z`);
  if (Number.isNaN(local)) return "-5 hours";
  // Se redondea al cuarto de hora: hay zonas a :30 y a :45 (India, Nepal,
  // Chatham), y ninguna a un minuto arbitrario.
  const minutos = Math.round((local - ahoraUtc.getTime()) / 60000 / 15) * 15;
  return `${minutos >= 0 ? "+" : "-"}${Math.abs(minutos)} minutes`;
}

// El mismo fragmento, ya armado, para incrustar en una consulta.
function diaLocalSql(columna) {
  return `date(${columna}, '${desfaseSqlite()}')`;
}

// `diaLocalDe` traducido a SQL, para una columna de VIGENCIA que puede traer
// las dos cosas: una fecha que escribió una persona o un instante que estampó
// la máquina en UTC.
//
// POR QUÉ HACE FALTA LA DISTINCIÓN DENTRO DEL SQL Y NO BASTA CON ARREGLAR AL
// QUE ESCRIBE
//
// Arreglar al que escribe deja las filas que YA se guardaron con la fecha de
// mañana, y son concesiones y revocaciones de acceso vivas. Además
// `CREATE TABLE IF NOT EXISTS` no cambia el `DEFAULT` de una base que ya
// existe, así que en las bases desplegadas el reloj del servidor seguiría
// gobernando si algún día alguien vuelve a omitir la columna.
//
// Con esto la lectura es correcta pase lo que pase del otro lado: diez
// caracteres es una fecha del calendario de la operación y se compara tal
// cual; más de diez es un instante en UTC y se corre al día de la operación
// antes de comparar. Las dos ramas terminan en AAAA-MM-DD.
function diaDeVigenciaSql(columna) {
  return `date(CASE WHEN length(${columna}) > 10 ` +
         `THEN datetime(${columna}, '${desfaseSqlite()}') ELSE ${columna} END)`;
}

// ─── UN SOLO fragmento de vigencia para todo el sistema ─────────────────────
//
// GOS-45 · Había SIETE copias de esta condición, cada una escrita a mano:
//
//   services/permissionAccess.js   services/sodEngine.js
//   services/authority.js          routes/commercial.js  (×4)
//
// Dos defectos se cerraron en una sola de las siete y siguieron vivos en las
// otras seis durante semanas:
//
//   1. `valid_until >= datetime('now')` compara una FECHA contra un INSTANTE.
//      El campo llega como '2026-12-07' y el instante como
//      '2026-12-07 14:03:36'; son dos textos y la cadena corta es prefijo de
//      la larga, por tanto menor. Toda vigencia duraba un día menos de lo que
//      decía, y una revocación temporal dejaba de aplicarse la medianoche
//      anterior: el permiso volvía antes de lo previsto.
//
//   2. `now` de SQLite es UTC. El día de la operación es UTC−5 (Bogotá) o
//      UTC−3 (Brasil), así que entre las 19:00 y la medianoche el servidor ya
//      creía que era mañana.
//
// Es el mismo problema que este repositorio ya nombró con otra tabla: siete
// copias de lo mismo y el arreglo llega a una. Por eso ahora es una función y
// vive acá, donde ya está la decisión de la zona, y los cinco archivos la
// llaman. Quien tenga que volver a arreglar esto lo arregla una vez.
//
// `prefijo` es el alias de la tabla en la consulta, con punto: "ua." o "".
//
// `dia` permite preguntar por OTRO día y no por hoy, que es lo que necesita
// `authoritiesOf({ asOf })`: «quién tenía esta autoridad el martes pasado» es
// una pregunta legítima y frecuente cuando alguien audita una aprobación. Se
// comprueba el formato siempre, también cuando lo manda un llamador, porque el
// valor se interpola en el SQL.
function vigenteSql(prefijo = "", dia = null) {
  const h = dia || hoy();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(h)) {
    throw new Error(`vigenteSql recibió "${h}", que no es una fecha AAAA-MM-DD`);
  }
  const desde = `${prefijo}valid_from`, hasta = `${prefijo}valid_until`;
  // El día se interpola en lugar de ir como parámetro porque este fragmento se
  // incrusta en consultas que ya tienen sus propios parámetros, y agregarlo
  // cambiaría el orden de los argumentos en todas. Es seguro porque el valor
  // lo produce `Intl`, NO viene de afuera, y se comprueba el formato arriba.
  return `(${desde} IS NULL OR ${diaDeVigenciaSql(desde)} <= '${h}')
      AND (${hasta} IS NULL OR ${diaDeVigenciaSql(hasta)} >= '${h}')`;
}

// ¿Ya venció? Para comparar en JavaScript y no en SQL.
//
// GOS-45 · Hay dos formas de `valid_until` guardadas en este sistema, y una
// comparación sola no sirve para las dos:
//
//   - un DÍA ('2026-12-07'), como en los exámenes médicos y las vigencias de
//     permisos: «vence el 7» quiere decir que el 7 todavía vale, así que está
//     vencido solo si la fecha es ANTERIOR a hoy;
//   - un INSTANTE ('2026-12-07 14:00:00'), como en los permisos de trabajo en
//     altura, que se dan por horas: ahí sí vence a la hora que dice.
//
// `sst_work_permits` comparaba el suyo contra `new Date().toISOString()`, que
// es UTC. Un permiso que vencía a las 14:00 de Bogotá salía como vigente hasta
// las 19:00, y de eso depende que alguien suba o no a trabajar en altura.
// El instante, en milisegundos, de un valor guardado por la base o por el
// sistema. Existe porque `new Date("2026-12-08 14:30:00")` —el formato que
// devuelve `datetime('now')` de SQLite— se interpreta como hora LOCAL del
// servidor, y entonces el mismo dato vale distinto según dónde corra:
//
//   en Bogotá (UTC−5) queda cinco horas en el futuro;
//   en Tokio (UTC+9), nueve horas en el pasado.
//
// Devuelve NaN si no se entiende, para que quien llame decida: declarar algo
// vencido por un dato ilegible es peor que dejarlo y que alguien lo revise.
function instanteDe(valor) {
  if (valor === null || valor === undefined || valor === "") return NaN;
  const s = String(valor).trim();
  return Date.parse(/^\d{4}-\d{2}-\d{2} /.test(s) ? s.replace(" ", "T") + "Z" : s);
}

function vencido(valor, ahoraMs = Date.now()) {
  if (valor === null || valor === undefined || valor === "") return false;
  const s = String(valor).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s < hoy();
  const t = instanteDe(s);
  // Un valor que no se entiende NO se declara vencido: cerrar un permiso de
  // trabajo por un dato ilegible es peor que dejarlo abierto y que alguien lo
  // revise. Se avisa en el dato, no en el silencio.
  if (Number.isNaN(t)) return false;
  return t < ahoraMs;
}

// ─── GOS-119 · LEER UN DÍA, EN UN SOLO SITIO ────────────────────────────────
//
// Defecto 11 del informe: una fecha que no es fecha se comparaba como TEXTO.
//
//   "tampoco" > "2027-12-31"   es CIERTO en JavaScript
//
// Así que una fecha mal escrita producía `TARIFF_EXPIRED` sobre una tarifa
// perfectamente vigente. El error apuntaba al sitio equivocado, y eso es peor
// que no avisar: quien lo recibe va a buscar el problema en la tarifa, que es
// donde no está, y la salida obvia —renovar la tarifa— no arregla nada.
//
// POR QUÉ VIVE ACÁ Y NO DONDE LA ENCONTRÉ
//
// `services/entityCreate.js` ya tenía esta comprobación, escrita para la forma
// `(body, campo)` de las altas. Copiarla a la tarifa sería la sexta copia de
// una regla en este repositorio, y ya pagué cinco: siete copias de la condición
// de vigencia, veintitrés del año del consecutivo, dos nombres del filtro de
// alcance, dos del superusuario, y la huella del documento.
//
// Así que el cuerpo queda acá —en el módulo de fechas, que es de donde es— y
// `fechaValida` se expresa SOBRE él, igual que `parseRate` se expresa sobre
// `parseDecimal` en el motor de dinero.
//
// Lo que comprueba: la FORMA —AAAA-MM-DD— y que el día EXISTA. Las dos hacen
// falta y por separado no alcanzan: "2026-13-45" tiene la forma correcta y no
// es un día, y `Date.parse` solo acepta de todo —"Dec 9 2026" pasa— así que sin
// la forma entraría texto que después no se puede comparar con otra fecha.
function leerDia(valor, { campo = "fecha" } = {}) {
  if (valor === null || valor === undefined || valor === "") {
    return { ok: false, error: "FECHA_REQUERIDA", campo,
             detail: `Falta ${campo}.` };
  }
  const texto = String(valor);
  if (!/^\d{4}-\d{2}-\d{2}/.test(texto)) {
    return { ok: false, error: "FECHA_INVALIDA", campo, valor: texto,
             detail: `${campo} debe tener formato AAAA-MM-DD, llegó "${texto}".` };
  }
  const dia = texto.slice(0, 10);
  // `Date.parse` de un día en formato ISO lo lee como UTC, que es lo correcto
  // acá: lo único que se comprueba es que el día exista en el calendario, no a
  // qué instante corresponde en la zona de la operación.
  const t = Date.parse(dia);
  if (Number.isNaN(t)) {
    return { ok: false, error: "FECHA_INVALIDA", campo, valor: texto,
             detail: `${campo} no es un día del calendario: "${texto}".` };
  }
  // Y que no se haya CORRIDO al normalizar: `Date.parse("2026-02-31")` no
  // falla, da el 3 de marzo. Comparar contra lo que se leyó es lo que
  // distingue un día que existe de uno que el motor acomodó en silencio.
  if (new Date(t).toISOString().slice(0, 10) !== dia) {
    return { ok: false, error: "FECHA_INVALIDA", campo, valor: texto,
             detail: `${campo} no existe en el calendario: "${texto}".` };
  }
  return { ok: true, dia };
}

module.exports = {
  hoy, ahora, diasEntre, zonaDeOperacion, ZONA_POR_OMISION,
  diaLocalDe, desfaseSqlite, diaLocalSql, diaDeVigenciaSql, vigenteSql, vencido,
  instanteDe, leerDia,
};
