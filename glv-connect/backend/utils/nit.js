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
  const canonico = normalizar(valor);
  if (!canonico) return { canonico: null };

  // Solo se juzga el dígito cuando hay razón para esperarlo: el texto traía un
  // guión antes del último dígito —la forma en que se escribe un NIT— o el país
  // es Colombia. Calcularlo sobre una cédula o un VAT europeo daría un aviso
  // falso, y un aviso falso se aprende a ignorar.
  const conGuion = /-\s*\d\s*$/.test(String(valor));
  const esperaDigito = conGuion || (pais && String(pais).toUpperCase().startsWith("CO"));
  if (!esperaDigito || canonico.length < 6) return { canonico };

  const cuerpo = canonico.slice(0, -1);
  const declarado = Number(canonico.slice(-1));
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

module.exports = { normalizar, digitoDeVerificacion, revisar };
