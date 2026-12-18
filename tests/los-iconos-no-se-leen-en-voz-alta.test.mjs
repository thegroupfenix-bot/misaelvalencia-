// GOS-496 · UN ICONO DECORATIVO NO SE ANUNCIA
//
// Por qué existe, y cómo apareció:
//
// Al dejar de pedir la fuente de iconos a internet (GOS-496), una prueba
// que llevaba meses en verde se puso roja: buscaba el botón «Aprobar» con
// el nombre anclado al principio y ya no lo encontraba.
//
// El motivo es que `<i className="ti ti-check" /> Aprobar` dibuja el icono
// con un `::before`, y el contenido generado SÍ entra en el nombre
// accesible. Mientras la fuente no cargaba, el `::before` no existía y el
// nombre era «Aprobar» a secas. Con la fuente cargada el nombre pasa a ser
// «\uea5e Aprobar»: un carácter del área de uso privado, sin significado,
// delante de la palabra.
//
// O sea: **en producción, con internet, eso ya pasaba.** La prueba estaba
// en verde porque el banco corría sin red, no porque la aplicación
// estuviera bien. Un lector de pantalla venía anunciando un glifo mudo
// antes de cada botón desde el primer día.
//
// El arreglo va en la aplicación, no en la prueba: `aria-hidden="true"` en
// los 129 iconos. Son decorativos —cada uno acompaña a un texto que ya
// dice lo mismo— así que esconderlos del árbol de accesibilidad es
// exactamente lo correcto, y de paso devuelve el nombre limpio.
//
// Esta prueba mide el CÓDIGO FUENTE y no el dist, a propósito: lo que hay
// que impedir es que alguien escriba el próximo icono sin la marca. En el
// dist ya está minificado y la causa no se ve.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = "glv-connect/frontend/src";

function jsx(dir, acc = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) jsx(p, acc);
    else if (p.endsWith(".jsx")) acc.push(p);
  }
  return acc;
}

// Una etiqueta <i ...> que lleve una clase de icono Tabler.
const ICONO = /<i\s[^>]*className="ti [^>]*>/g;

test("todo icono decorativo está marcado aria-hidden", () => {
  const desnudos = [];
  for (const f of jsx(SRC)) {
    const txt = readFileSync(f, "utf8");
    const lineas = txt.split("\n");
    lineas.forEach((l, i) => {
      ICONO.lastIndex = 0;
      let m;
      while ((m = ICONO.exec(l))) {
        if (!/aria-hidden/.test(m[0])) desnudos.push(`${f}:${i + 1}  ${m[0].slice(0, 70)}`);
      }
    });
  }

  assert.deepEqual(
    desnudos,
    [],
    "Hay iconos sin aria-hidden. El glifo del icono entra en el nombre " +
      "accesible del botón que lo lleva, así que un lector de pantalla " +
      "anuncia un carácter mudo antes de la palabra, y cualquier prueba " +
      'que busque el botón por su nombre anclado ("^Aprobar") deja de ' +
      "encontrarlo.\nEscriba: <i aria-hidden=\"true\" className=\"ti ...\" />\n" +
      desnudos.join("\n"),
  );
});

// Contraprueba. Sin ella, la de arriba estaría verde también el día que
// la expresión dejara de casar con nada —por ejemplo si alguien cambia
// `className` por `class`— o si la carpeta quedara vacía. Verde por no
// saber ver es el modo de falla más repetido de este repositorio.
test("la detectora sí reconoce un icono sin marcar", () => {
  const malo = '<i className="ti ti-check" style={{ fontSize: 13 }} /> Aprobar';
  const bueno = '<i aria-hidden="true" className="ti ti-check" /> Aprobar';

  ICONO.lastIndex = 0;
  const m1 = ICONO.exec(malo);
  assert.ok(m1, "Debe reconocer la etiqueta del icono");
  assert.ok(!/aria-hidden/.test(m1[0]), "Y debe acusarla por no tener la marca");

  ICONO.lastIndex = 0;
  const m2 = ICONO.exec(bueno);
  assert.ok(m2, "Debe reconocer también la bien escrita");
  assert.ok(/aria-hidden/.test(m2[0]), "Y dejarla pasar");
});

// LA OTRA MITAD, Y CASI LA OLVIDO.
//
// Esconder el icono con aria-hidden es lo correcto cuando acompaña a un
// texto. Pero hay botones que son SOLO el icono: el de borrar un
// documento, el de volver, el de cerrar. En esos, esconder el glifo deja
// el botón sin ningún nombre: el lector de pantalla anuncia «botón» y ya.
//
// Antes anunciaba un carácter mudo, que no servía de nada; después del
// arreglo no anunciaría nada, que es PEOR. Habría mejorado la mayoría
// empeorando un puñado, y eso es exactamente lo que no se puede hacer.
//
// Eran siete. Ahora llevan aria-label y title: el primero para el lector
// de pantalla, el segundo para que a cualquiera que dude le salga el
// rótulo al pasar el ratón — porque un recuadro rojo con un dibujito y
// sin explicación tampoco se entiende mirándolo.
const BOTON_SOLO_ICONO =
  /<button(?:(?!<\/button>|<button)[\s\S]){0,800}?>\s*<i aria-hidden="true" className="ti [a-z0-9 -]+"[^>]*\/>\s*<\/button>/g;

test("ningún botón de solo icono se queda sin nombre", () => {
  const mudos = [];
  for (const f of jsx(SRC)) {
    const txt = readFileSync(f, "utf8");
    BOTON_SOLO_ICONO.lastIndex = 0;
    let m;
    while ((m = BOTON_SOLO_ICONO.exec(txt))) {
      if (!/aria-label|title=/.test(m[0])) {
        mudos.push(`${f}:${txt.slice(0, m.index).split("\n").length}`);
      }
    }
  }
  assert.deepEqual(
    mudos,
    [],
    "Hay botones cuyo único contenido es un icono escondido con " +
      "aria-hidden. Para un lector de pantalla son «botón» a secas, y " +
      "para quien mira son un dibujito sin explicación. Póngales " +
      'aria-label="…" y title="…" con lo que hacen.\n' + mudos.join("\n"),
  );
});

test("la detectora de botones mudos sí reconoce uno", () => {
  const mudo = '<button onClick={x}><i aria-hidden="true" className="ti ti-trash" /></button>';
  const conNombre = '<button aria-label="Eliminar" title="Eliminar" onClick={x}><i aria-hidden="true" className="ti ti-trash" /></button>';
  const conTexto = '<button onClick={x}><i aria-hidden="true" className="ti ti-check" /> Aprobar</button>';

  BOTON_SOLO_ICONO.lastIndex = 0;
  assert.ok(BOTON_SOLO_ICONO.exec(mudo), "debe ver el botón mudo");
  BOTON_SOLO_ICONO.lastIndex = 0;
  const b = BOTON_SOLO_ICONO.exec(conNombre);
  assert.ok(b && /aria-label/.test(b[0]), "y dejar pasar el que sí tiene nombre");
  BOTON_SOLO_ICONO.lastIndex = 0;
  assert.equal(
    BOTON_SOLO_ICONO.exec(conTexto),
    null,
    "y NO acusar al que lleva texto al lado: ese ya se anuncia solo",
  );
});

// Y que de verdad haya iconos que vigilar. Si alguien borrara todos los
// iconos de la aplicación, la primera prueba quedaría verde sobre la nada.
test("hay iconos de verdad en la aplicación", () => {
  let n = 0;
  for (const f of jsx(SRC)) {
    const txt = readFileSync(f, "utf8");
    ICONO.lastIndex = 0;
    while (ICONO.exec(txt)) n++;
  }
  assert.ok(n > 100, `Se esperaban más de cien iconos y se contaron ${n}`);
});
