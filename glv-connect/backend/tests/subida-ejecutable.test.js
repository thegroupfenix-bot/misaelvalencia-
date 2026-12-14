"use strict";
// GOS-46 · Un archivo subido no puede ejecutarse en el origen de la aplicación.
//
// EL HALLAZGO BLOQUEANTE, Y LO QUE ENCONTRÉ DE MÁS AL VERIFICARLO
//
// El auditor de seguridad reportó que el escaneo de SVG mira solo los primeros
// 4096 bytes. Es cierto, y comprobado. Pero al reproducirlo aparecieron tres
// cosas más, y dos de ellas son peores que la reportada:
//
//   1. `application/octet-stream` estaba en la lista blanca de tipos MIME, y
//      la lista negra de extensiones no tenía `.html`. Resultado: un
//      `pagina.html` declarado como binario pasaba el filtro COMPLETO. Sin
//      ningún truco de SVG.
//
//   2. `GET /media/proxy` aceptaba cualquier host terminado en `.r2.dev` o
//      `.r2.cloudflarestorage.com`. Esos sufijos son de Cloudflare, no de GLV:
//      cualquiera abre un bucket ahí. El servidor traía el archivo del
//      atacante y lo servía desde el origen de la aplicación. No hacía falta
//      subir nada a GLV.
//
//   3. Ese mismo proxy reflejaba el `Content-Type` del almacenamiento, así que
//      quien controlara el archivo elegía con qué tipo lo servía el origen de
//      la aplicación. `text/html` ahí es ejecución de guion con la cookie de
//      sesión de quien abra el enlace.
//
// Las tres juntas son robo de sesión: el atacante actúa con el nivel de la
// víctima, y en este sistema eso llega a la cartera de clientes y a conceder
// permisos.
//
// CÓMO ESTÁ ORDENADA ESTA PRUEBA
//
// Tres capas, de afuera hacia adentro, porque así es como está el arreglo:
//
//   1. el filtro de subida rechaza lo que no es del negocio;
//   2. el escaneo de bytes rechaza un SVG con guion adentro;
//   3. y si algo se cuela por las dos, las cabeceras le quitan la capacidad
//      de ejecutarse.
//
// La tercera es la que cierra la CLASE. Las dos primeras son listas, y una
// lista siempre le falta algo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";

const RAIZ = path.join(__dirname, "..");

// Las tres piezas no están exportadas, y no las exporto solo para la prueba:
// ampliar la superficie pública de un archivo de rutas para poder medirlo es
// cambiar el código por la prueba. Se extraen por texto y se ejercitan tal
// como están escritas.
function extraer(nombreFuncion, extras = {}) {
  const t = fs.readFileSync(path.join(RAIZ, "routes", "media.js"), "utf8");
  const i = t.indexOf(`function ${nombreFuncion}`);
  assert.ok(i > 0, `no se encontró ${nombreFuncion} en routes/media.js`);
  // Hasta el primer cierre de función en la columna cero.
  const fin = t.indexOf("\n}", i);
  assert.ok(fin > i, `no se encontró el cierre de ${nombreFuncion}`);
  const src = t.slice(i, fin + 2);
  const nombres = ["path", ...Object.keys(extras)];
  const valores = [path, ...Object.values(extras)];
  return new Function(...nombres, `${src}; return ${nombreFuncion};`)(...valores);
}

function constante(nombre) {
  const t = fs.readFileSync(path.join(RAIZ, "routes", "media.js"), "utf8");
  const re = new RegExp(`const ${nombre} = new Set\\(\\[([\\s\\S]*?)\\]\\);`);
  const m = t.match(re);
  assert.ok(m, `no se encontró la constante ${nombre}`);
  return new Set(new Function(`return [${m[1]}]`)());
}

// ─── Capa 1 · El filtro de subida ───────────────────────────────────────────

test("un .html no entra, aunque se declare como binario", () => {
  const permitidas = constante("EXTENSIONES_PERMITIDAS");
  const bloqueadas = constante("BLOCKED_EXTENSIONS");

  // El ataque tal como funcionaba: extensión que no estaba en la lista negra
  // más el comodín `application/octet-stream` en la lista blanca de MIME.
  for (const ext of [".html", ".htm", ".xhtml", ".svgz", ".mjs", ".xml", ".php"]) {
    assert.ok(!permitidas.has(ext),
      `${ext} no puede estar en la lista blanca de extensiones`);
    assert.ok(bloqueadas.has(ext),
      `${ext} tiene que estar además en la lista negra`);
  }
});

test("el comodín de tipo MIME ya no decide nada", () => {
  // `application/octet-stream` quiere decir «un binario cualquiera». Mientras
  // estuvo en la lista que AUTORIZABA, autorizaba cualquier cosa.
  const t = fs.readFileSync(path.join(RAIZ, "routes", "media.js"), "utf8");
  const filtro = t.slice(t.indexOf("fileFilter("), t.indexOf("fileFilter(") + 1400);
  const codigo = filtro.split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  assert.ok(!/ALLOWED_MIMES\.has\(file\.mimetype\)/.test(codigo),
    "el tipo MIME lo declara el navegador: no puede ser lo que autoriza la subida");
  assert.match(codigo, /EXTENSIONES_PERMITIDAS\.has\(ext\)/,
    "la subida se autoriza por lista blanca de extensión");
});

test("lo que el negocio sí sube sigue entrando", () => {
  // La mitad que importa de un cierre: no romper lo que funciona. Estas son
  // las categorías que el propio Media Center declara.
  const permitidas = constante("EXTENSIONES_PERMITIDAS");
  for (const ext of [".jpg", ".jpeg", ".png", ".webp", ".gif", ".pdf",
                     ".mp4", ".mov", ".psd", ".ai", ".zip", ".svg"]) {
    assert.ok(permitidas.has(ext), `${ext} es de uso normal y tiene que entrar`);
  }
});

// ─── Capa 2 · El escaneo de bytes ───────────────────────────────────────────

test("el guion escondido más allá de 4096 bytes se detecta", () => {
  const validar = extraer("validateUploadSecurity");
  const relleno = "<!-- " + "a".repeat(4200) + " -->";

  const ataques = [
    ["guion detrás de relleno",
     `<svg>${relleno}<script>fetch("/clients").then(r=>r.text())</script></svg>`],
    ["manejador de evento detrás de relleno",
     `<svg>${relleno}<image onload="alert(1)"/></svg>`],
    ["barra como separador de atributo",
     `<svg/onload="fetch('/access/users')"></svg>`],
    ["HTML metido con foreignObject",
     `<svg><foreignObject><iframe src="x"></iframe></foreignObject></svg>`],
    ["entidades XML declaradas",
     `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg>&x;</svg>`],
    ["URI javascript",
     `<svg><a href="javascript:alert(1)"><rect/></a></svg>`],
  ];

  for (const [nombre, contenido] of ataques) {
    const r = validar(Buffer.from(contenido), "image/svg+xml", "logo.svg");
    assert.equal(r.ok, false, `pasó: ${nombre}`);
  }
});

test("un SVG legítimo y grande sigue entrando", () => {
  // Un logo vectorial de verdad pesa más de 4096 bytes. Si el escaneo
  // rechazara por tamaño en vez de por contenido, habría cambiado un defecto
  // de seguridad por uno de operación.
  const validar = extraer("validateUploadSecurity");
  const trazos = Array.from({ length: 400 },
    (_, i) => `<path d="M${i} ${i}L${i + 1} ${i + 2}" stroke="#0a0"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500">` +
              `<title>Logo GLV</title>${trazos}</svg>`;
  assert.ok(svg.length > 4096, "el montaje tiene que pasar de 4096 bytes");

  const r = validar(Buffer.from(svg), "image/svg+xml", "logo-glv.svg");
  assert.equal(r.ok, true, `un logo normal no puede rechazarse: ${r.reason}`);
});

test("los ejecutables y el calce de bytes siguen comprobándose", () => {
  // Lo que ya funcionaba antes de este cambio, para no haberlo roto.
  const validar = extraer("validateUploadSecurity");
  assert.equal(validar(Buffer.from([0x4D, 0x5A, 0x90, 0x00]), "image/png", "a.png").ok,
    false, "un ejecutable de Windows (MZ)");
  assert.equal(validar(Buffer.from([0x7F, 0x45, 0x4C, 0x46]), "image/png", "a.png").ok,
    false, "un binario de Linux (ELF)");
  assert.equal(validar(Buffer.from("no soy un png"), "image/png", "a.png").ok,
    false, "un .png que no empieza con los bytes de PNG");
  assert.equal(validar(Buffer.from([0x89, 0x50, 0x4E, 0x47, 1, 2, 3]), "image/png", "a.png").ok,
    true, "un PNG de verdad entra");
});

// ─── Capa 3 · Las cabeceras, que es lo que cierra la clase ──────────────────

test("un archivo servido no puede ejecutarse, cualquiera sea su contenido", () => {
  const aplicar = extraer("aplicarCabecerasDeArchivo", {
    TIPOS_MOSTRABLES: constante("TIPOS_MOSTRABLES"),
  });

  function cabeceras(tipo, nombre) {
    const puestas = {};
    aplicar({ setHeader: (k, v) => { puestas[k] = v; } }, tipo, nombre);
    return puestas;
  }

  // El caso del ataque: el almacenamiento devuelve text/html.
  const html = cabeceras("text/html", "pagina.html");
  assert.equal(html["Content-Type"], "application/octet-stream",
    "un tipo que no está en la lista no se refleja: se sirve como binario");
  assert.match(html["Content-Disposition"], /^attachment/,
    "y se descarga en vez de mostrarse");
  assert.equal(html["X-Content-Type-Options"], "nosniff",
    "sin esto el navegador adivina que es HTML y lo interpreta igual");
  assert.match(html["Content-Security-Policy"], /sandbox/);
  assert.match(html["Content-Security-Policy"], /default-src 'none'/);

  // El SVG se puede seguir MOSTRANDO, porque la CSP de sandbox le quita la
  // capacidad de ejecutar. Si se sirviera como descarga, los logos del Media
  // Center dejarían de verse: sería cerrar el defecto rompiendo el módulo.
  const svg = cabeceras("image/svg+xml", "logo.svg");
  assert.equal(svg["Content-Type"], "image/svg+xml");
  assert.match(svg["Content-Disposition"], /^inline/);
  assert.match(svg["Content-Security-Policy"], /sandbox/,
    "un SVG mostrable SOLO es seguro con la CSP de sandbox puesta");

  // Y una imagen normal se ve, como siempre.
  const png = cabeceras("image/png", "foto.png");
  assert.equal(png["Content-Type"], "image/png");
  assert.match(png["Content-Disposition"], /^inline/);
});

test("un nombre de archivo no puede partir la cabecera en dos", () => {
  const aplicar = extraer("aplicarCabecerasDeArchivo", {
    TIPOS_MOSTRABLES: constante("TIPOS_MOSTRABLES"),
  });
  const puestas = {};
  aplicar({ setHeader: (k, v) => { puestas[k] = v; } }, "image/png",
    'foto".png\r\nSet-Cookie: sesion=robada');

  const disp = puestas["Content-Disposition"];
  assert.ok(!/[\r\n]/.test(disp),
    `un salto de línea en el nombre inyecta cabeceras: ${JSON.stringify(disp)}`);
  assert.ok(!/Set-Cookie/i.test(puestas["Content-Type"] || ""));
});

// ─── El proxy, que traía archivos de buckets ajenos ─────────────────────────

test("el proxy solo acepta el almacenamiento configurado de este sistema", () => {
  // Se mide sobre la función que DERIVA los hosts, que es donde está la regla.
  const guardado = {
    dominio: process.env.R2_PUBLIC_DOMAIN,
    url: process.env.R2_PUBLIC_URL,
    cuenta: process.env.CLOUDFLARE_ACCOUNT_ID,
  };
  try {
    delete require.cache[require.resolve("../storage/r2")];
    process.env.R2_PUBLIC_DOMAIN = "media.glvservicesexp.com";
    delete process.env.R2_PUBLIC_URL;
    const r2 = require("../storage/r2");
    const hosts = r2.hostsPublicos();

    assert.ok(hosts.has("media.glvservicesexp.com"),
      "el dominio configurado tiene que estar permitido");
    assert.ok(!hosts.has("atacante.r2.dev"),
      "un bucket ajeno en .r2.dev NO puede estar permitido: ese sufijo es de " +
      "Cloudflare y cualquiera abre uno");
    assert.ok(!hosts.has("robo.r2.cloudflarestorage.com"),
      "ni un bucket ajeno en el otro sufijo compartido");

    for (const h of hosts) {
      assert.ok(!/^\*/.test(h), `un comodín volvería a abrir la puerta: ${h}`);
    }
  } finally {
    delete require.cache[require.resolve("../storage/r2")];
    if (guardado.dominio) process.env.R2_PUBLIC_DOMAIN = guardado.dominio;
    else delete process.env.R2_PUBLIC_DOMAIN;
    if (guardado.url) process.env.R2_PUBLIC_URL = guardado.url;
    if (guardado.cuenta) process.env.CLOUDFLARE_ACCOUNT_ID = guardado.cuenta;
  }
});

test("el sufijo compartido ya no aparece en el código del proxy", () => {
  // La forma exacta del defecto, para que no vuelva por otra ruta.
  const t = fs.readFileSync(path.join(RAIZ, "routes", "media.js"), "utf8");
  const codigo = t.split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  assert.ok(!/endsWith\(["']\.r2\.dev["']\)/.test(codigo),
    "aceptar cualquier host de .r2.dev es aceptar el bucket de cualquiera");
  assert.ok(!/endsWith\(["']\.r2\.cloudflarestorage\.com["']\)/.test(codigo),
    "lo mismo con el otro sufijo compartido");
});

// ─── Las cabeceras del servidor ─────────────────────────────────────────────

test("el servidor pone nosniff y no se deja meter en un marco", async () => {
  const request = require("supertest");
  const app = require("../server");
  const r = await request(app).get("/health");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["x-frame-options"], "DENY");
  assert.ok(r.headers["referrer-policy"]);
});
