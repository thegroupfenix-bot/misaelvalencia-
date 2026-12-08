"use strict";
// GOS-63 · Detector de CLASE: ninguna ruta queda tapada por un comodín.
//
// EL DEFECTO, QUE ACABO DE COMETER
//
// Declaré `GET /clients/nit-duplicados` DESPUÉS de `GET /clients/:id`. Express
// resuelve en orden, así que la petición se resolvió como «el cliente cuyo id
// es "nit-duplicados"» y respondió 404.
//
// La ruta existía, estaba escrita, estaba probada, y era INALCANZABLE. Lo vi
// porque la prueba de la ruta falló con 404; si no la hubiera escrito, el
// endpoint se habría quedado muerto y nadie se habría enterado hasta que
// alguien reportara que la pantalla no carga.
//
// POR QUÉ ES UNA CLASE Y NO UN DESCUIDO
//
// Porque unas funcionan y otras no, sin un patrón evidente a la vista:
//
//   GET /clients/por-nit/:taxId     funciona  (dos segmentos, no coincide con /:id)
//   GET /clients/catalog/countries  funciona  (no coincide con /:id/kyc-data)
//   GET /clients/nit-duplicados     MUERTA    (un segmento: /:id la captura)
//
// Quien agrega la siguiente ruta ve que `/catalog/...` está al final del
// archivo y funciona, y concluye que el orden no importa. Y en el caso de un
// solo segmento, importa.
//
// Este repositorio ya tiene el detector hermano de este —
// `tests/servicio-sin-camino.test.js`, funciones probadas que ninguna ruta
// llama—. Este cierra el mismo hueco un nivel más arriba: rutas probadas que
// ninguna petición alcanza.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RUTAS = path.join(__dirname, "..", "routes");

// ¿El patrón —que puede traer :params— captura la ruta literal?
//
// La comparación es por SEGMENTO y no por número de segmentos: un comodín de
// dos segmentos cuyo segundo es literal, como `/:id/kyc-data`, NO captura
// `/catalog/countries`. Mi primera versión del barrido solo contaba segmentos y
// acusó a cinco rutas que funcionan perfectamente.
function captura(patron, literal) {
  const p = patron.split("/").filter(Boolean);
  const l = literal.split("/").filter(Boolean);
  if (p.length !== l.length) return false;
  return p.every((s, i) => s.startsWith(":") || s === l[i]);
}

function declaraciones(texto) {
  const salida = [];
  texto.split("\n").forEach((linea, i) => {
    const m = linea.match(/^router\.(get|post|put|patch|delete)\(\s*"(\/[^"]*)"/);
    if (m) salida.push({ metodo: m[1], ruta: m[2], linea: i + 1 });
  });
  return salida;
}

function tapadas(decls) {
  const previas = [];
  const malas = [];
  for (const d of decls) {
    // Solo las rutas totalmente literales pueden quedar tapadas por completo.
    // Una ruta con parámetro propio puede quedar parcialmente solapada, y eso
    // es otro problema —y no siempre un defecto—: no se juzga acá para no
    // convertir el detector en un aviso que sale siempre.
    if (!d.ruta.includes("/:")) {
      const tapa = previas.find(p => p.metodo === d.metodo && captura(p.ruta, d.ruta));
      if (tapa) malas.push({ ...d, por: tapa });
    }
    previas.push(d);
  }
  return malas;
}

test("el barrido ve las rutas de los archivos de rutas", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo dos de esos.
  let n = 0;
  for (const f of fs.readdirSync(RUTAS).filter(x => x.endsWith(".js"))) {
    n += declaraciones(fs.readFileSync(path.join(RUTAS, f), "utf8")).length;
  }
  assert.ok(n > 300, `el barrido solo vio ${n} rutas: dejó de leer los archivos`);
});

test("el detector reconoce MI defecto y no acusa a las rutas que funcionan", () => {
  // EL DEFECTO REAL, copiado del orden que tenía `routes/clients.js` hace un
  // rato. Si el detector no lo reconoce, no sirve para nada.
  const comoEstaba = [
    { metodo: "get", ruta: "/", linea: 1 },
    { metodo: "get", ruta: "/leads", linea: 2 },
    { metodo: "get", ruta: "/:id", linea: 3 },
    { metodo: "get", ruta: "/:id/kyc-data", linea: 4 },
    { metodo: "get", ruta: "/por-nit/:taxId", linea: 5 },
    { metodo: "get", ruta: "/nit-duplicados", linea: 6 },
    { metodo: "get", ruta: "/catalog/countries", linea: 7 },
  ];
  const malas = tapadas(comoEstaba);
  assert.equal(malas.length, 1,
    `tenía que encontrar exactamente una ruta tapada y encontró ${malas.length}: ` +
    malas.map(m => m.ruta).join(", "));
  assert.equal(malas[0].ruta, "/nit-duplicados");
  assert.equal(malas[0].por.ruta, "/:id");

  // Y las dos que funcionan tienen que quedar fuera. `/catalog/countries` es la
  // que mi primer barrido acusó por contar solo segmentos.
  assert.ok(!malas.some(m => m.ruta === "/catalog/countries"),
    "una ruta de dos segmentos cuyo comodín tiene el segundo literal NO está tapada");
});

test("el detector ve que el orden corregido ya no tiene tapadas", () => {
  // El mismo conjunto, con la literal antes del comodín: cero.
  const corregido = [
    { metodo: "get", ruta: "/", linea: 1 },
    { metodo: "get", ruta: "/leads", linea: 2 },
    { metodo: "get", ruta: "/nit-duplicados", linea: 3 },
    { metodo: "get", ruta: "/:id", linea: 4 },
  ];
  assert.deepEqual(tapadas(corregido), []);
});

test("el método importa: un POST no tapa un GET", () => {
  // Si el detector ignorara el método, acusaría a medio sistema.
  const mezcla = [
    { metodo: "post", ruta: "/:id", linea: 1 },
    { metodo: "get", ruta: "/resumen", linea: 2 },
  ];
  assert.deepEqual(tapadas(mezcla), []);
});

test("ninguna ruta del sistema queda tapada por un comodín anterior", () => {
  const malas = [];
  for (const f of fs.readdirSync(RUTAS).filter(x => x.endsWith(".js"))) {
    const decls = declaraciones(fs.readFileSync(path.join(RUTAS, f), "utf8"));
    for (const m of tapadas(decls)) {
      malas.push(`${f}:${m.linea}  ${m.metodo.toUpperCase()} ${m.ruta}  ` +
                 `<- la captura ${m.por.ruta} de la línea ${m.por.linea}`);
    }
  }

  assert.deepEqual(malas, [],
    "Estas rutas están declaradas DESPUÉS de un comodín que las captura, así " +
    "que ninguna petición las alcanza: Express resuelve en orden y la primera " +
    "que coincide gana. Responden 404, o peor, lo que devuelva el comodín.\n\n" +
    "Mueva la ruta literal ARRIBA del comodín.\n\nTapadas:\n  " +
    malas.join("\n  "));
});
