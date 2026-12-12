// GOS-57 · El dinero en pantalla, con el exponente que diga el servidor.
//
// EL DEFECTO QUE ESTO CIERRA
//
// El frontend mostraba importes dividiendo por 100 a mano:
//
//   fmtMoneda(p.amount_minor / 100, { currency: p.currency })
//
// Eso asume dos decimales para TODA moneda. El motor de dinero del servidor
// tiene una tabla con dos exponentes por moneda, y su comentario explica por
// qué son dos:
//
//   `exponent` es cuántos decimales tiene la unidad menor para el cálculo y el
//   almacenamiento. `displayExponent` es cuántos se MUESTRAN, que no siempre es
//   lo mismo: el peso colombiano se calcula con dos decimales porque un precio
//   por kilo los necesita, pero se factura y se muestra sin centavos, porque en
//   Colombia no circulan.
//
// Dividir por 100 se come esa distinción. Con el peso muestra centavos que no
// existen, y con una moneda de cero decimales mostraría la centésima parte del
// importe.
//
// POR QUÉ LA TABLA SE PIDE Y NO SE COPIA
//
// Copiarla acá es la salida obvia y es el problema de las siete copias de la
// condición de vigencia otra vez: dos tablas de monedas se separan, y la que se
// queda atrás es la que redondea mal una factura.
//
// `GET /finance/currencies` la sirve desde el mismo módulo que calcula. La
// pantalla no puede tener una idea distinta del exponente que el motor.
//
// MIENTRAS LA TABLA NO HA LLEGADO
//
// Se usa un exponente de 2, que es el de casi toda moneda, y NO se finge que la
// cifra es exacta: `formatear` devuelve el importe con una marca de que la
// tabla no llegó. Es mejor que mostrar un número con autoridad que no se puede
// sostener.

// La tabla la carga `cargarMonedas` una vez y la deja acá. No es un caché con
// vencimiento: los exponentes de las monedas no cambian durante una sesión.
let TABLA = null;

export async function cargarMonedas(request) {
  if (TABLA) return TABLA;
  try {
    const r = await request("GET", "/finance/currencies");
    if (r && r.currencies) TABLA = r.currencies;
  } catch {
    // Sin la tabla se sigue trabajando con el supuesto de dos decimales, y las
    // funciones de abajo lo DICEN en lugar de disimularlo.
    TABLA = null;
  }
  return TABLA;
}

export function monedasConocidas() {
  return TABLA ? Object.keys(TABLA).sort() : [];
}

export function infoDeMoneda(moneda) {
  const c = String(moneda || "").toUpperCase();
  return (TABLA && TABLA[c]) || null;
}

// Cuántos decimales tiene la unidad menor para CALCULAR, que es con lo que se
// convierte a y desde el entero que viaja al servidor.
export function exponente(moneda) {
  const i = infoDeMoneda(moneda);
  return i ? i.exponent : 2;
}

// Cuántos decimales se MUESTRAN. Para el peso colombiano son cero.
export function exponenteVisible(moneda) {
  const i = infoDeMoneda(moneda);
  return i ? i.displayExponent : 2;
}

// ─── De lo que escribe una persona al entero que viaja al servidor ───────────
//
// POR QUÉ ESTO NO ADIVINA
//
// El sistema ya tiene un defecto cerrado por adivinar: «1.500» es mil quinientos
// en la convención colombiana y uno punto cinco en la anglosajona, y el backend
// RECHAZA una cifra ambigua cuando no tiene moneda con la que resolverla
// (`utils/cifras.js`).
//
// Acá sí hay moneda, así que la ambigüedad se puede resolver, y se resuelve con
// una regla explícita en vez de con una heurística:
//
//   - el ÚLTIMO separador —punto o coma— es el DECIMAL si lo que le sigue cabe
//     en los decimales de la moneda;
//   - si lo que le sigue tiene MÁS dígitos que los decimales de la moneda, es
//     separador de MILES, porque como decimal no podría existir;
//   - cualquier separador anterior es de miles y se descarta.
//
// LA MONEDA ES LO QUE DESAMBIGUA, Y ESO ES EL PUNTO
//
// Mi primera versión usaba «uno o dos dígitos» fijo en lugar del exponente, y
// una prueba lo encontró con «10,999» en dólares: con la regla fija eso se leía
// como diez mil novecientos noventa y nueve, y yo esperaba diez con tres
// decimales. Las dos lecturas son defendibles mirando solo el texto.
//
// Mirando la MONEDA no: el dólar tiene dos decimales, así que tres dígitos
// detrás del separador no pueden ser decimales. Con el exponente la regla deja
// de ser una corazonada y pasa a ser una deducción.
//
// Con eso «1.500» es 1500, «1.500,25» es 1500,25, «1,500.25» es 1500,25,
// «420,00» es 420 y «10,999» son 10.999 dólares. Y lo que no se pueda leer
// devuelve `null` en vez de cero: un cero silencioso en un precio es una
// factura de regalo.
export function aMenores(texto, moneda) {
  if (texto === null || texto === undefined) return null;
  const crudo = String(texto).trim();
  if (!crudo) return null;

  const negativo = /^-/.test(crudo);
  let s = crudo.replace(/^[-+]/, "").replace(/\s/g, "");
  // Se permite el símbolo de la moneda pegado al número.
  s = s.replace(/[^\d.,]/g, "");
  if (!s || !/\d/.test(s)) return null;

  const exp = exponente(moneda);
  const ultimo = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));

  let entero = s, decimales = "";
  if (ultimo >= 0) {
    const cola = s.slice(ultimo + 1);
    // La MONEDA decide: si la cola cabe en sus decimales, es el separador
    // decimal; si no cabe, no puede ser decimal y es de miles.
    if (/^\d+$/.test(cola) && cola.length <= exp && exp > 0) {
      entero = s.slice(0, ultimo);
      decimales = cola;
    }
    // Si no, era separador de miles y el número no se parte.
  }
  entero = entero.replace(/[.,]/g, "");
  if (!/^\d*$/.test(entero) || !/^\d*$/.test(decimales)) return null;
  if (!entero && !decimales) return null;
  // Se rellena o se recorta a los decimales de la moneda. Recortar es truncar y
  // no redondear a propósito: redondear acá y en el servidor con reglas
  // distintas produce diferencias de un centavo que nadie sabe explicar. El
  // servidor es el que redondea.
  const dec = (decimales + "0".repeat(exp)).slice(0, exp);
  const menores = Number(`${entero || "0"}${dec}`);
  if (!Number.isSafeInteger(menores)) return null;
  return negativo ? -menores : menores;
}

// ─── Del entero del servidor a lo que ve una persona ────────────────────────
export function deMenores(menores, moneda) {
  if (menores === null || menores === undefined || menores === "") return null;
  const n = Number(menores);
  if (!Number.isFinite(n)) return null;
  return n / Math.pow(10, exponente(moneda));
}

export function formatear(menores, moneda) {
  const v = deMenores(menores, moneda);
  if (v === null) return "—";
  const info = infoDeMoneda(moneda);
  const dec = exponenteVisible(moneda);
  const texto = v.toLocaleString("es-CO", {
    minimumFractionDigits: dec, maximumFractionDigits: dec,
  });
  const simbolo = info ? info.symbol : "";
  // Sin la tabla se marca con un interrogante: el importe puede estar en otra
  // escala y decirlo es mejor que mostrarlo con autoridad.
  const marca = info ? "" : " (?)";
  return `${simbolo}${simbolo ? " " : ""}${texto} ${String(moneda || "").toUpperCase()}${marca}`.trim();
}

// El total de una línea, para que la pantalla muestre lo MISMO que va a
// calcular el servidor.
//
// POR QUÉ SE CALCULA ACÁ TAMBIÉN, SI EL SERVIDOR LO RECALCULA
//
// El servidor recalcula y RECHAZA si el cliente mandó otra cosa —es el defecto
// que `validateLines` cerró: antes aceptaba el total del navegador sin
// comprobar que fuera precio por cantidad—. Así que esto NO es la fuente de
// verdad: es para que la persona vea el total antes de guardar y note un cero
// de más en el precio.
//
// Por eso el total calculado acá NO se manda: se muestra. Mandarlo solo abre la
// posibilidad de que difiera y la petición se rechace por una diferencia de
// redondeo entre dos implementaciones.
export function totalDeLinea({ precioMenores, cantidad, moneda }) {
  const p = Number(precioMenores);
  const q = Number(String(cantidad).replace(",", "."));
  if (!Number.isFinite(p) || !Number.isFinite(q)) return null;
  // Redondeo a la unidad menor, como el servidor.
  return Math.round(p * q);
}
