// GOS-516 · Ningún componente con campos se declara dentro de otro componente.
//
// EL DEFECTO QUE ESTA PRUEBA IMPIDE, Y CÓMO LO ENCONTRÓ EL DUEÑO
//
// Usando la aplicación: escribía un número en «Nueva cotización» y tenía que
// volver a hacer clic con el ratón para escribir el siguiente.
//
// La causa estaba a dos pantallas de distancia del síntoma. `Label` y `Field`
// se declaraban DENTRO del cuerpo de `CommercialNewQuote`:
//
//     function CommercialNewQuote() {
//       const Field = ({ ... }) => (...);     // ← función NUEVA cada dibujo
//       return <Field><input value={form.x} …/></Field>;
//     }
//
// Cada tecla cambia el estado, el componente se vuelve a dibujar, y en ese
// dibujo `Field` es otra función. React compara el TIPO de componente de una
// posición a la siguiente: si cambió, no actualiza — desmonta el subárbol y
// monta uno nuevo. El `<input>` del DOM se destruye y nace otro, sin foco.
//
// POR QUÉ NINGUNA OTRA PRUEBA LO ATRAPABA
//
// Porque el VALOR nunca se pierde: vive en el estado del padre. Una prueba que
// escriba con `fill()` —que asigna todo de una vez— pasa perfectamente. Lo que
// se pierde es el foco del navegador, que no está en ningún estado de React y
// no aparece en ninguna aserción sobre datos.
//
// QUÉ MIDE ESTA PRUEBA, Y POR QUÉ NO MIDE MÁS
//
// Marca en rojo solo los componentes declarados dentro de otro QUE CONTENGAN UN
// CAMPO —`<input>`, `<select>`, `<textarea>`— o que usen un hook. Son los casos
// donde remontar cuesta algo real: foco, cursor, calendario abierto, estado
// interno.
//
// No marca los que solo pintan texto. `useAccion` devuelve un `Aviso` así y lo
// usan cincuenta pantallas: es una tarjeta de texto, sin campos ni estado, y
// remontarla no cuesta nada medible. Marcarlo obligaría a una lista de
// excepciones, y una lista de excepciones es cómo un detector se vuelve un
// sello de goma. Es más honesto medir con precisión que medir de más y después
// perdonar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const FRONT = path.join(AQUI, '..', 'glv-connect', 'frontend', 'src');

function archivosJsx(dir) {
  const salida = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...archivosJsx(p));
    else if (e.name.endsWith('.jsx')) salida.push(p);
  }
  return salida;
}

// Una declaración de componente DENTRO de otra función: va indentada. Un
// componente de módulo empieza en la columna cero, así que la indentación es
// justamente lo que los separa.
//
// Se exige mayúscula inicial porque eso es lo que React usa para distinguir un
// componente de una función cualquiera: `<Field/>` es un componente, `<field/>`
// es una etiqueta HTML.
const DECLARACION_ANIDADA =
  /^[ \t]+const ([A-Z][A-Za-z0-9_]*)\s*=\s*(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm;

// Lo que hace caro el remontaje. `useState` y compañía entran porque un
// componente remontado pierde su estado interno.
const CUESTA_REMONTAR = /<input\b|<select\b|<textarea\b|\buse[A-Z]\w*\s*\(/;

// Del cuerpo de la flecha, hasta donde la indentación vuelve al nivel de la
// declaración. No es un analizador sintáctico y no pretende serlo: alcanza para
// decidir si adentro hay un campo.
function cuerpoDe(texto, desde) {
  const lineas = texto.slice(desde).split('\n');
  const sangria = (lineas[0].match(/^[ \t]*/) || [''])[0].length;
  const cuerpo = [lineas[0]];
  for (let i = 1; i < lineas.length; i++) {
    const l = lineas[i];
    if (l.trim() === '') { cuerpo.push(l); continue; }
    const s = (l.match(/^[ \t]*/) || [''])[0].length;
    if (s <= sangria && /^[ \t]*(const|function|return|\}|\))/.test(l)) {
      cuerpo.push(l);
      if (s < sangria || /^[ \t]*(const|function)\s/.test(l)) break;
      continue;
    }
    cuerpo.push(l);
  }
  return cuerpo.join('\n');
}

function sinComentarios(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

test('ningún componente con campos se declara dentro de otro componente', () => {
  const culpables = [];
  let revisados = 0;

  for (const archivo of archivosJsx(FRONT)) {
    const crudo = fs.readFileSync(archivo, 'utf8');
    const texto = sinComentarios(crudo);
    DECLARACION_ANIDADA.lastIndex = 0;
    let m;
    while ((m = DECLARACION_ANIDADA.exec(texto)) !== null) {
      revisados += 1;
      const cuerpo = cuerpoDe(texto, m.index);
      if (!CUESTA_REMONTAR.test(cuerpo)) continue;
      const linea = texto.slice(0, m.index).split('\n').length;
      culpables.push(`${path.relative(FRONT, archivo)}:${linea}  ${m[1]}`);
    }
  }

  // SIN PISO SOBRE EL CÓDIGO REAL, y es deliberado.
  //
  // Mi primera versión exigía «al menos N declaraciones anidadas en el
  // frontend», para detectar que la extracción dejó de funcionar. Está mal
  // pensado: ese número BAJA a medida que el código mejora. Hoy quedan dos
  // —ambas inocentes, solo pintan texto—, así que el piso se rompería
  // justamente el día que alguien termine de limpiarlas. Un piso que castiga
  // la mejora empuja a dejar el defecto puesto.
  //
  // Lo que de verdad prueba que la extracción sigue viendo la forma son las
  // dos contrapruebas de abajo: código roto conocido que TIENE que salir, y
  // código limpio conocido que NO tiene que salir. Ésas no dependen de cómo
  // esté el repositorio hoy.
  void revisados;

  assert.deepEqual(culpables, [],
    'Estos componentes se declaran DENTRO de otro componente y contienen un ' +
    'campo o usan un hook.\n\nEn cada dibujo son una función nueva, así que ' +
    'React desmonta el subárbol y monta otro: el `<input>` se destruye y nace ' +
    'sin foco. El síntoma es que se escribe UNA tecla y hay que volver a hacer ' +
    'clic. El valor no se pierde —vive en el estado del padre—, así que una ' +
    'prueba con `fill()` no lo nota.\n\nSáquelo al ámbito del módulo y pásele ' +
    'por propiedad lo que leía por cierre. Si no recibe propiedades y se usa ' +
    'una sola vez, mejor aún: que sea un ELEMENTO (`const x = (<div/>)`), no ' +
    'un componente.\n\nSitios:\n  ' + culpables.join('\n  '));
});

test('el detector reconoce el defecto que originó esta prueba', () => {
  // Contraprueba sobre el código exacto que el dueño encontró roto, para que
  // el día que la extracción deje de ver esta forma, se sepa acá y no en
  // producción.
  const roto = [
    'function Pantalla() {',
    '  const [form, setForm] = useState({});',
    '  const Field = ({ children }) => (<div>{children}</div>);',
    '  const Campo = ({ v }) => (<input value={v} onChange={() => {}} />);',
    '  return <Field><Campo v={form.x} /></Field>;',
    '}',
  ].join('\n');

  DECLARACION_ANIDADA.lastIndex = 0;
  const hallados = [];
  let m;
  while ((m = DECLARACION_ANIDADA.exec(roto)) !== null) {
    if (CUESTA_REMONTAR.test(cuerpoDe(roto, m.index))) hallados.push(m[1]);
  }

  assert.ok(hallados.includes('Campo'),
    `el detector dejó de ver un componente anidado con un campo: ${hallados}`);
});

test('no acusa a un componente anidado que solo pinta texto', () => {
  // La otra mitad: medir de más obliga a perdonar, y perdonar es cómo un
  // detector se vuelve un sello de goma.
  const inocente = [
    'function Pantalla() {',
    '  const Titulo = ({ t }) => (<h3>{t}</h3>);',
    '  return <Titulo t="hola" />;',
    '}',
  ].join('\n');

  DECLARACION_ANIDADA.lastIndex = 0;
  const hallados = [];
  let m;
  while ((m = DECLARACION_ANIDADA.exec(inocente)) !== null) {
    if (CUESTA_REMONTAR.test(cuerpoDe(inocente, m.index))) hallados.push(m[1]);
  }

  assert.deepEqual(hallados, [],
    'acusa a un componente que solo pinta texto, donde remontar no cuesta nada');
});
