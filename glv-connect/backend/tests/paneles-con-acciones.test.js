"use strict";
// Todo módulo activo tiene panel, y todo panel con backend de escritura tiene
// con qué escribir.
//
// LO QUE EL DUEÑO DIJO, Y TENÍA RAZÓN
//
//   «Todavía hay muchos módulos sin botones y sin funciones.»
//
// Medido: SIETE paneles eran pantallas de solo lectura sobre módulos con backend
// completo. Facturación electrónica —el módulo con más lógica del sistema— tenía
// doce estados, numeración por proveedor, notas crédito con todo su control de
// integridad, y la pantalla no tenía un solo botón que escribiera.
//
// POR QUÉ ES UNA PRUEBA Y NO SOLO UN ARREGLO
//
// Es una clase de defecto, no un caso. Un panel de solo lectura NO FALLA: carga,
// muestra datos, se ve terminado. La diferencia entre «esto está hecho» y «esto
// está a medias» no se ve mirándolo, y el trabajo que no se puede hacer desde la
// pantalla se hace por correo — que es justo lo que el dueño quiere evitar.
//
// Y pasa solo: lo natural es escribir primero el backend y la vista, y dejar las
// acciones «para después».
//
// LO QUE ESTA PRUEBA NO HACE
//
// No abre un navegador ni pulsa nada. Lee el texto de los archivos y cuenta
// llamadas que escriben. Un panel puede tener la llamada y el botón deshabilitado
// para siempre; eso no lo ve. Cubre lo que de verdad pasó: paneles sin NINGUNA
// escritura.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
const db = require("../db/database");

const FRONT = path.join(__dirname, "..", "..", "frontend", "src");
const COMPS = path.join(FRONT, "components");

// Paneles que a propósito NO escriben, con el motivo. Una lista de excepciones
// sin motivo es una lista que crece sola hasta que la prueba no comprueba nada.
const SOLO_LECTURA_A_PROPOSITO = {
  AccessControlPanel:
    "Lee el eje aditivo de permisos para explicarlo. Conceder y revocar vive en " +
    "el panel de cargos y accesos, que tiene sus propias acciones.",
  SecurityPanel:
    "Tablero de seguridad: lo que muestra son hechos ya registrados —intentos " +
    "de acceso, denegaciones de alcance— y no cosas que se cambien desde ahí.",
  ClientReportsPanel:
    "Arma y descarga reportes para el cliente. No modifica ningún dato de la " +
    "operación: solo lee y compone.",
  // GOS-54 · El motivo que había acá ERA FALSO, y eso es lo que impedía que
  // esta prueba notara el hueco.
  //
  // Decía: «Los documentos comerciales se crean y se emiten desde el motor
  // comercial, que es otro panel». No es cierto. `grep` de
  // `commercial-document` sobre todo el frontend da CERO, y el «motor
  // comercial» es otro módulo —`/commercial/quotes`, `/commercial/price-matrix`—
  // que no tiene nada que ver con `/finance/commercial-documents`.
  //
  // `FinanceView` llama a `/finance/summary`, `/finance/invoices` y
  // `/finance/by-country`: solo lectura, de verdad. Pero los cuatro endpoints
  // de escritura de ese módulo NO LOS LLAMA NINGUNA PANTALLA:
  //
  //   POST /finance/legal-entities
  //   POST /finance/commercial-documents
  //   POST /finance/commercial-documents/:id/issue
  //   POST /finance/commercial-documents/:id/cancel
  //
  // Es un motor de dinero completo —validación de línea, pesos, monedas,
  // emisión, anulación— que `tests/func2-captura-cruzada.test.js` ejercita a
  // fondo y al que no se puede llegar desde la aplicación.
  //
  // El propio encabezado de este archivo advierte que «una lista de excepciones
  // sin motivo es una lista que crece sola». El riesgo real resultó ser otro: el
  // motivo EQUIVOCADO. Una excepción con un motivo falso no crece, miente, y
  // nadie la revisa porque parece justificada.
  // GOS-57 · El motivo se actualiza porque el hueco se cerró.
  //
  // La versión anterior decía que los cuatro endpoints de escritura de este
  // módulo no tenían pantalla. Ya la tienen: `DocumentosComerciales.jsx`, que
  // este panel monta como pestaña. Dejar el motivo viejo lo habría convertido
  // en el tercer motivo falso de esta lista, que es el defecto que GOS-54
  // cerró: una excepción con un motivo equivocado no crece, MIENTE, y nadie la
  // revisa porque parece justificada.
  FinanceView:
    "Tablero financiero de solo lectura: llama a /finance/summary, " +
    "/finance/invoices y /finance/by-country. Las escrituras del módulo " +
    "—entes jurídicos, documentos comerciales, emisión y anulación— están en " +
    "DocumentosComerciales.jsx, que este panel monta como pestaña y que sí " +
    "escribe.",
  PriceCenterView:
    "El centro de precios se edita en PriceCenterModal, que es otro componente " +
    "del mismo módulo y sí escribe.",
  TasksView:
    "Vista de tareas y calidad. El alta y el cierre de cada tarea viven en el " +
    "flujo que la crea, no en la vista que las lista.",
  GosLeadsPanel:
    "Consulta de leads y estado de KYC. El registro y la aprobación de KYC " +
    "ocurren en el portal del cliente y en el flujo de clientes.",
  QuoteLeadsPanel:
    "Consulta de leads de cotización. La cotización se arma en el motor " +
    "comercial, que tiene sus acciones.",
  PortOpsPanel:
    "Tablero del sitio portuario. La operación se opera desde la torre de " +
    "control y desde los tiquetes de báscula, que sí escriben.",
  MeatExportPanel:
    "Consulta de exportación de carne: lotes, certificados y embarques que " +
    "otros módulos producen.",
  ModuloSinPanel:
    "Es el respaldo que muestra «en construcción» cuando un módulo registrado " +
    "no tiene pantalla. No es un panel: es la señal de que falta uno.",

  // Estas dos NO son pantallas de módulo: son secciones de un formulario. El
  // detector las agarró por el sufijo del nombre.
  MediaPanel:
    "Es el selector de imágenes DENTRO del formulario de un documento: elige y " +
    "el formulario que lo contiene es el que guarda. No es una pantalla de " +
    "módulo, es una sección.",
  OilsExportPanel:
    "Es la sección del formulario comercial para la categoría de aceites: " +
    "calcula y alimenta al formulario que la contiene, que es el que guarda. " +
    "No es una pantalla de módulo.",
};

function archivosJsx(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (["ui", "pdf"].includes(e.name)) continue;   // andamiaje, no paneles
      out.push(...archivosJsx(p));
    } else if (e.name.endsWith(".jsx")) out.push(p);
  }
  return out;
}

// ─── Contar las acciones DE VERDAD, incluidas las de los subcomponentes ────
//
// La primera versión contaba solo el cuerpo del panel y marcó cuatro falsos
// positivos. La torre de control escribe desde `CtDespacho`, declarado ANTES en
// el mismo archivo, y SST escribe desde `CeldaDeFirma`, que viene importada.
//
// Un detector con falsos positivos no sirve: la salida fácil es meter esos
// cuatro en la lista de excepciones, y entonces la prueba deja de ver a los que
// de verdad no tienen acciones. Así que se resuelve un nivel: las funciones del
// mismo archivo que el panel renderiza, y los componentes importados de rutas
// relativas.
//
// Un nivel y no más, y se dice: si mañana la acción está dos niveles abajo, esta
// prueba da un falso positivo y habrá que venir a leer esto. Prefiero eso a un
// detector que no encuentra nada.
const ESCRITURA = /method:\s*"(?:POST|PATCH|PUT|DELETE)"|\bapi\.(?:create|update|delete|save|post|patch|send|assign|approve)\w*\(/g;

const contar = (txt) => (txt.match(ESCRITURA) || []).length;

// Todas las funciones de un archivo, exportadas o no, con su cuerpo aproximado.
function funcionesDe(src) {
  const ms = [...src.matchAll(/(?:export (?:default )?)?function (\w+)\s*\(/g)];
  const out = new Map();
  ms.forEach((m, i) => {
    const fin = i + 1 < ms.length ? ms[i + 1].index : src.length;
    out.set(m[1], src.slice(m.index, fin));
  });
  return out;
}

// Los componentes importados de rutas relativas, con su archivo.
function importadosDe(src, archivo) {
  const out = new Map();
  for (const m of src.matchAll(/import\s+(?:\{([^}]+)\}|(\w+))\s+from\s+"(\.[^"]+)"/g)) {
    const nombres = m[1] ? m[1].split(",").map(x => x.trim().split(/\s+as\s+/).pop())
                         : [m[2]];
    const destino = path.resolve(path.dirname(archivo), m[3]);
    for (const n of nombres) out.set(n, destino);
  }
  return out;
}

const cacheArchivo = new Map();
function leer(base) {
  if (cacheArchivo.has(base)) return cacheArchivo.get(base);
  let txt = "";
  for (const ext of ["", ".jsx", ".js"]) {
    try { txt = fs.readFileSync(base + ext, "utf8"); break; } catch { /* siguiente */ }
  }
  cacheArchivo.set(base, txt);
  return txt;
}

// Las acciones del panel más las de lo que renderiza, un nivel.
function accionesDe(nombre, cuerpo, src, archivo) {
  let n = contar(cuerpo);
  const locales = funcionesDe(src);
  const importados = importadosDe(src, archivo);

  // Qué componentes usa en su JSX.
  const usados = new Set([...cuerpo.matchAll(/<([A-Z]\w+)/g)].map(m => m[1]));
  for (const u of usados) {
    if (u === nombre) continue;
    if (locales.has(u)) n += contar(locales.get(u));
    else if (importados.has(u)) n += contar(leer(importados.get(u)));
  }
  return n;
}

function panelesDe(archivo) {
  const src = fs.readFileSync(archivo, "utf8");
  if (path.basename(archivo) === "ModulePanels.jsx") {
    const ms = [...src.matchAll(/export function (\w+)/g)];
    return ms.map((m, i) => ({
      nombre: m[1], src, archivo,
      cuerpo: src.slice(m.index, i + 1 < ms.length ? ms[i + 1].index : src.length),
    }));
  }
  const m = /export (?:default )?function (\w*(?:Panel|View|Workspace|Desk|Portal))\b/.exec(src);
  return m ? [{ nombre: m[1], cuerpo: src, src, archivo }] : [];
}

test("ningún panel con nombre de panel se queda sin ninguna acción", () => {
  const mudos = [];
  for (const archivo of archivosJsx(COMPS)) {
    for (const p of panelesDe(archivo)) {
      const { nombre, cuerpo } = p;
      if (!/(Panel|View|Workspace|Desk|Portal)$/.test(nombre)) continue;
      if (SOLO_LECTURA_A_PROPOSITO[nombre]) continue;
      if (accionesDe(nombre, cuerpo, p.src, p.archivo) === 0) {
        mudos.push(`${nombre} (${path.relative(FRONT, archivo)})`);
      }
    }
  }

  assert.deepEqual(mudos, [],
    `${mudos.length} panel(es) sin una sola acción que escriba. Un panel de solo ` +
    `lectura no falla —carga, muestra datos, se ve terminado— y el trabajo que no ` +
    `se puede hacer ahí se hace por correo. Si es de solo lectura A PROPÓSITO, ` +
    `agréguelo a SOLO_LECTURA_A_PROPOSITO con el motivo:\n  ` +
    mudos.join("\n  "));
});

test("todo módulo activo tiene su panel registrado en el frontend", () => {
  // La otra mitad: un módulo que el menú muestra y no tiene pantalla deja la
  // vista en blanco. `VISTAS_CON_PANEL` existe para que muestre «en
  // construcción» en lugar de nada, pero un módulo activo debería tener panel.
  const app = fs.readFileSync(path.join(FRONT, "App.jsx"), "utf8");
  const conPanel = new Set([...app.matchAll(/view === "([a-z0-9-]+)"/g)].map(m => m[1]));
  const mods = db.prepare("SELECT code, name FROM modules WHERE active = 1").all();
  const sinPanel = mods.filter(m => !conPanel.has(m.code));

  assert.deepEqual(sinPanel.map(m => `${m.code} — ${m.name}`), [],
    "módulos activos sin panel en App.jsx: el menú los muestra y la pantalla " +
    "queda vacía");
});

test("la lista de excepciones tiene un motivo por cada entrada", () => {
  // Sin esto, la lista de excepciones crece sola hasta que la prueba no
  // comprueba nada: agregar un nombre es más rápido que agregar un botón.
  for (const [nombre, motivo] of Object.entries(SOLO_LECTURA_A_PROPOSITO)) {
    assert.ok(motivo && motivo.length > 30,
      `${nombre} está exceptuado sin un motivo que se pueda discutir`);
  }
});
