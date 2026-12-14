"use strict";
// GOS-63 · El NIT, en una sola forma comparable.
//
// Defecto 51 de la auditoría de funcionalidad: el mismo NIT en dos clientes
// distintos. El comercial no encuentra al cliente buscando por nombre —está
// escrito «S.A.S.» y él busca «SAS»— y lo crea de nuevo. A partir de ahí hay
// dos expedientes, dos carteras y dos historiales del mismo contribuyente, y el
// KYC se hace sobre uno de los dos.
//
// POR QUÉ NORMALIZO EN VEZ DE INDEXAR EL TEXTO TAL COMO SE TECLEA
//
// La auditoría recomendó «índice único sobre `tax_id` cuando no es nulo». Eso
// no habría servido, y la razón es la misma por la que el defecto existe: el
// problema es que el MISMO dato se escribe de formas distintas.
//
//   890480181-1
//   890.480.181-1
//   8904801811
//   890480181 - 1
//
// Son el mismo contribuyente y un índice único sobre el texto las deja pasar
// todas. El índice tiene que ir sobre una forma canónica, y entonces las cuatro
// choca con la primera.
//
// QUÉ SE CONSERVA Y QUÉ SE COMPARA
//
// Lo que la persona escribió se guarda tal cual, porque es lo que aparece en
// los documentos y nadie quiere ver su NIT reformateado por el sistema. Lo que
// se COMPARA es la forma canónica, en una columna aparte.
//
// EL DÍGITO DE VERIFICACIÓN
//
// Un NIT colombiano termina en un dígito de verificación que se calcula sobre
// los demás. `digitoDeVerificacion` lo calcula con los factores del Estatuto
// Tributario, y sirve para AVISAR de un NIT mal copiado.
//
// Se avisa y NO se bloquea, por dos motivos que importan: el sistema también
// maneja clientes del exterior, cuyo identificador no es un NIT y no tiene ese
// dígito; y una cédula de ciudadanía usada como identificación tributaria
// tampoco lo lleva. Bloquear por el dígito dejaría sin poder registrar a un
// comprador de Medio Oriente, que es justo el negocio que este sistema hace.

// Solo los dígitos. Es lo único que todas las formas de escribir un NIT
// comparten: puntos, guiones y espacios son presentación.
function normalizar(valor) {
  if (valor === null || valor === undefined) return null;
  const solo = String(valor).replace(/\D+/g, "");
  return solo.length ? solo : null;
}

// ─── GOS-136 · EL DÍGITO DE VERIFICACIÓN NO VA EN LA FORMA CANÓNICA ─────────
//
// EL DEFECTO, MEDIDO EN GOS-86b Y CERRADO ACÁ
//
// `normalizar` quita todo lo que no sea dígito, así que el dígito de
// verificación quedaba PEGADO:
//
//   "900123456-1"  ->  "9001234561"
//   "900123456"    ->  "900123456"
//
// El mismo contribuyente, escrito con y sin su dígito, daba dos canónicos
// distintos. Y `tax_id_norm` es la columna del índice único, así que entraban
// dos expedientes: dos carteras, dos historiales y el KYC hecho sobre uno de
// los dos. En el proveedor lo que se parte en dos es la CUENTA POR PAGAR.
//
// LA REGLA, Y POR QUÉ NO ES MÁS ANCHA
//
// Se quita el último dígito SOLO cuando venía tras un separador —guión, punto
// o espacio—, que es la única señal de que ese dígito es el de verificación.
//
// `"9001234561"` escrito de corrido SIGUE siendo distinto de `"900123456"`, y
// eso es a propósito. Para unificarlo habría que suponer que el último dígito
// de todo número de diez cifras es un dígito de verificación, y una cédula
// colombiana de diez dígitos cuadra por casualidad una de cada once veces. Ese
// 9 % fusionaría dos contribuyentes DISTINTOS en un solo expediente, que es
// peor que partir uno en dos: partirlo se ve y se arregla; fusionarlos mezcla
// dos carteras y no se nota.
//
// Así que se cierra el caso humano —el que de verdad ocurre, porque la gente
// escribe el guión— y el otro se queda nombrado en vez de adivinado.
const SEPARADOR_ANTES_DEL_ULTIMO = /[-.\s]\s*\d\s*$/;

// ─── Y LAS FORMAS CON LAS QUE HAY QUE COMPARAR ──────────────────────────────
//
// MI PRIMERA VERSIÓN DE ESTE ARREGLO ROMPIÓ EL DEFECTO 51 QUE YA ESTABA CERRADO
//
// Con solo cambiar el canónico, `"890.903.938-8"` pasó a valer `"890903938"` y
// `"8909039388"` —el mismo NIT escrito de corrido, que es la otra mitad del
// defecto 51— se quedó en `"8909039388"`. Dejaron de chocar: dos expedientes
// del mismo contribuyente otra vez. Lo cazó la prueba «EL DEFECTO 51, TAL COMO
// PASABA», que esperaba 409 y recibió 201.
//
// POR QUÉ NO LO ARREGLÉ ADIVINANDO
//
// Lo cómodo era quitar el último dígito de todo número de diez cifras cuyo
// dígito cuadre. Eso FUSIONA dos contribuyentes distintos cuando una cédula de
// diez dígitos cuadra por casualidad —una de cada once—, y fusionar es peor que
// partir: partir se ve y se arregla, fusionar mezcla dos carteras y no se nota.
//
// LA SALIDA: NO SE ADIVINA EL DATO, SE AMPLÍA LA PREGUNTA
//
// El canónico que se GUARDA no cambia de criterio. Lo que cambia es con qué se
// COMPARA al registrar: las dos formas que ese mismo valor podría tener. Así
// el duplicado se detiene igual —que es lo que el dueño pidió en su respuesta
// C5, «mantener el primero y detener la activación del nuevo informando NIT en
// uso»— y ninguna fila se reescribe por una suposición.
function formasComparables(valor) {
  const digitos = normalizar(valor);
  if (!digitos) return [];
  const formas = new Set([digitos]);

  const canonico = canonicoDe(valor);
  if (canonico) formas.add(canonico);

  // ─── EL CUERPO DE UN VALOR DE DIEZ DÍGITOS, Y CAMBIÉ DE OPINIÓN ───────────
  //
  // Mi primera versión solo lo agregaba cuando el dígito CUADRABA, para no
  // "adivinar". Lo corrigió una prueba: `"901234567-8"` y `"9012345678"` —el
  // mismo NIT con un dígito mal copiado, escrito con y sin guión— dejaron de
  // chocar, y antes de este commit chocaban. Es decir: por no adivinar, perdí
  // un duplicado que el sistema YA detenía.
  //
  // POR QUÉ AHORA SÍ, Y POR QUÉ NO ES LA MISMA DECISIÓN QUE RECHACÉ
  //
  // Lo que rechacé fue adivinar para GUARDAR: reescribir `tax_id_norm`
  // quitándole el último dígito a todo número de diez cifras habría FUSIONADO
  // dos contribuyentes distintos, y una fusión mezcla dos carteras y no se nota.
  //
  // Esto es otra cosa: estas formas solo se usan para PREGUNTAR «¿ya está este
  // NIT?». La respuesta no reescribe ninguna fila: detiene el alta y nombra el
  // expediente que ya existe, que es exactamente lo que el dueño pidió —«NIT en
  // uso y registrado. Verificar informacion»—. El peor caso de un falso
  // positivo es que una persona lea un mensaje y confirme en segundos; el peor
  // caso de un falso negativo es una cartera partida en dos que nadie ve.
  //
  // Entre esos dos costos, el que se elige es el recuperable.
  if (digitos.length === 10) formas.add(digitos.slice(0, -1));
  // Y el cuerpo MÁS su dígito, para el caso inverso: se registró con el dígito
  // pegado y ahora se escribe sin él.
  if (digitos.length === 9) {
    const dv = digitoDeVerificacion(digitos);
    if (dv !== null) formas.add(`${digitos}${dv}`);
  }
  return [...formas];
}

function canonicoDe(valor) {
  const digitos = normalizar(valor);
  if (!digitos) return null;
  if (!SEPARADOR_ANTES_DEL_ULTIMO.test(String(valor))) return digitos;
  // Un valor que es solo el dígito tras un separador no tiene cuerpo que
  // quedarse: se devuelve tal cual en vez de dejar la cadena vacía.
  const cuerpo = digitos.slice(0, -1);
  return cuerpo.length ? cuerpo : digitos;
}

// Los factores del Estatuto Tributario, de derecha a izquierda sobre el número
// SIN el dígito de verificación.
const FACTORES = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];

function digitoDeVerificacion(nitSinDigito) {
  const n = normalizar(nitSinDigito);
  if (!n || n.length > FACTORES.length) return null;
  let suma = 0;
  // De derecha a izquierda: el dígito menos significativo lleva el factor 3.
  for (let i = 0; i < n.length; i++) {
    suma += Number(n[n.length - 1 - i]) * FACTORES[i];
  }
  const resto = suma % 11;
  return resto > 1 ? 11 - resto : resto;
}

// Qué se puede decir de un identificador tributario escrito a mano.
//
// Devuelve siempre la forma canónica —el sistema la necesita para comparar— y,
// cuando el valor TIENE la forma de un NIT colombiano con dígito de
// verificación, dice si ese dígito cuadra.
function revisar(valor, { pais = null } = {}) {
  // GOS-136 · El canónico YA NO lleva el dígito de verificación cuando venía
  // separado. Los dígitos completos se siguen necesitando acá abajo para poder
  // juzgar ese dígito.
  const digitos = normalizar(valor);
  const canonico = canonicoDe(valor);
  if (!canonico) return { canonico: null };

  // Solo se juzga el dígito cuando hay razón para esperarlo: el texto traía un
  // guión antes del último dígito —la forma en que se escribe un NIT— o el país
  // es Colombia. Calcularlo sobre una cédula o un VAT europeo daría un aviso
  // falso, y un aviso falso se aprende a ignorar.
  const conGuion = /-\s*\d\s*$/.test(String(valor));
  const esperaDigito = conGuion || (pais && String(pais).toUpperCase().startsWith("CO"));
  if (!esperaDigito || digitos.length < 6) return { canonico };

  // El juicio del dígito se hace sobre los DÍGITOS, no sobre el canónico: el
  // canónico ya no lo lleva cuando venía separado, y compararlo contra sí
  // mismo daría un aviso falso en todos los NIT bien escritos. Lo vi al correr
  // las pruebas del módulo: 24 avisos falsos de golpe.
  const cuerpo = digitos.slice(0, -1);
  const declarado = Number(digitos.slice(-1));
  const calculado = digitoDeVerificacion(cuerpo);
  if (calculado === null) return { canonico };
  if (calculado === declarado) return { canonico, digitoOk: true };

  return { canonico, digitoOk: false,
           aviso: `El dígito de verificación del NIT no cuadra: para ` +
                  `${cuerpo} debería ser ${calculado} y se escribió ` +
                  `${declarado}. Revise si hay un dígito mal copiado. Se ` +
                  `guarda como lo escribió: si es un identificador de otro ` +
                  `país o una cédula, este aviso no aplica.` };
}

module.exports = { normalizar, canonicoDe, formasComparables, digitoDeVerificacion, revisar };
