// ─── GOS-483 · LOS ARCHIVOS DE DESPLIEGUE SIGUEN SIENDO INSTALABLES ─────────
//
// DE DÓNDE SALIÓ
//
// `glv-connect/despliegue/` tiene los tres archivos con los que GOS se instala
// en el servidor propio del dueño: la unidad de systemd, el proxy de nginx y el
// instalador. Están escritos y verificados, y NINGUNA prueba los miraba.
//
// Eso importa más acá que en cualquier otro sitio del repositorio: un defecto
// en estos tres archivos no lo ve nadie hasta EL DÍA DE LA INSTALACIÓN, con el
// dueño delante y el servidor nuevo sobre la mesa. No hay pantalla que se vea
// rara ni prueba que se ponga roja: simplemente el servicio no arranca, o
// arranca y no puede escribir.
//
// EL ACOPLAMIENTO QUE SE ROMPE EN SILENCIO, Y ES EL MOTIVO DE ESTE ARCHIVO
//
// La unidad lleva `ProtectSystem=strict`, que deja TODO el sistema de archivos
// en solo lectura salvo lo que se declare en `ReadWritePaths`. GOS escribe su
// base de datos y sus respaldos. Si alguien agrega una ruta de escritura —un
// directorio de bitácoras, otra carpeta de respaldos— y no la declara, el
// servicio arranca normal y revienta al primer intento de escribir.
//
// Hoy está bien: el instalador fija `DB_PATH` dentro de `/var/lib/gos`, que sí
// está declarada. Esto no corrige nada; **fija** que siga siendo cierto.
//
// LO QUE ESTA PRUEBA NO PUEDE COMPROBAR, Y POR QUÉ SE DICE
//
// No instala nada. No hay systemd en este contenedor, el certificado real
// necesita el dominio apuntando a la IP del servidor, y el servidor todavía no
// existe. Lo que sí comprueba es todo lo que se puede comprobar sin eso, que es
// precisamente la parte que se rompe editando archivos.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = "glv-connect/despliegue";
const unidad = readFileSync(`${DIR}/gos.service`, "utf8");
const proxy = readFileSync(`${DIR}/gos.nginx.conf`, "utf8");
const instalador = readFileSync(`${DIR}/instalar.sh`, "utf8");

const sinComentar = (t) => t.split("\n").filter(l => !/^\s*#/.test(l)).join("\n");

describe("Los archivos de despliegue siguen siendo instalables", () => {

// ─── 1 · EL INSTALADOR AL MENOS COMPILA ────────────────────────────────────

test("el instalador no tiene un error de sintaxis", () => {
  // `bash -n` no ejecuta nada: solo analiza. Un instalador con un `fi` de más
  // falla en la línea 1 el día de la instalación.
  execFileSync("bash", ["-n", `${DIR}/instalar.sh`]);
});

test("el instalador para al primer error y no sigue a ciegas", () => {
  // Sin `set -e`, un paso que falla deja los siguientes corriendo sobre un
  // estado a medias, y el instalador termina diciendo que todo salió bien.
  assert.match(sinComentar(instalador), /set -[a-z]*e/,
    "el instalador tiene que abortar al primer error");
});

// ─── 2 · EL ACOPLAMIENTO DE LAS RUTAS DE ESCRITURA ─────────────────────────

const rutasEscribibles = [...unidad.matchAll(/^ReadWritePaths=(.+)$/gm)]
  .map(m => m[1].trim());

test("control positivo: la unidad declara rutas de escritura", () => {
  // Sin esto, si `ReadWritePaths` desapareciera de la unidad la comprobación
  // de abajo pasaría con la lista vacía: no habría ninguna ruta que revisar y
  // el `every` daría cierto. Es el error de afirmar contra la nada.
  assert.ok(rutasEscribibles.length > 0,
    "la unidad lleva ProtectSystem=strict y no declara NINGUNA ruta de " +
    "escritura: con eso GOS no puede ni guardar su base de datos");
  assert.match(unidad, /^ProtectSystem=strict$/m,
    "si se afloja ProtectSystem, esta prueba deja de medir lo que cree medir");
});

test("la base de datos cae dentro de una ruta declarada como escribible", () => {
  // EL DEFECTO QUE SOLO SE VE EL DÍA DE LA INSTALACIÓN. `database.js` cae por
  // defecto DENTRO del directorio de la aplicación, que con ProtectSystem=strict
  // es de solo lectura. Si el instalador no fija DB_PATH a una ruta escribible,
  // el servicio arranca y muere al primer intento de escribir.
  const m = instalador.match(/^DB_PATH=(.+)$/m);
  assert.ok(m, "el instalador no fija DB_PATH: GOS la pondría dentro de " +
                "/opt/gos, que es de solo lectura");
  // El instalador usa una variable, así que se resuelve con su definición.
  const datos = (instalador.match(/^DATOS=(.+)$/m) || [])[1];
  assert.ok(datos, "el instalador no define DATOS");
  const ruta = m[1].replace("$DATOS", datos).replace("${DATOS}", datos);
  assert.ok(rutasEscribibles.some(p => ruta.startsWith(p)),
    `la base de datos va a ${ruta}, que no está en ReadWritePaths ` +
    `(${rutasEscribibles.join(", ")}): el servicio no va a poder escribirla`);
});

test("el instalador crea cada ruta que la unidad declara escribible", () => {
  // Una ruta declarada y no creada hace que systemd se niegue a arrancar el
  // servicio, con un mensaje que no dice cuál falta.
  for (const p of rutasEscribibles) {
    assert.ok(instalador.includes(p),
      `la unidad declara ${p} como escribible y el instalador no la crea`);
  }
});

// ─── 3 · LA UNIDAD NO PIERDE SU BLINDAJE SIN QUERER ────────────────────────

test("la unidad conserva su blindaje y no corre como root", () => {
  // SE QUITAN LOS COMENTARIOS ANTES DE MIRAR. Buscar la subcadena a secas es
  // ciego a comentar la línea: `#NoNewPrivileges=true` CONTIENE
  // `NoNewPrivileges=true`, así que la comprobación daba verde con el blindaje
  // desactivado. Lo descubrí saboteándola —comenté la línea y la prueba siguió
  // verde—, y es exactamente la lección de GOS-180 que yo mismo dejé escrita y
  // volví a pisar en el mismo día.
  const activa = sinComentar(unidad);
  for (const d of ["NoNewPrivileges=true", "PrivateTmp=true",
                   "ProtectHome=true", "Restart=always"]) {
    assert.ok(new RegExp(`^${d.replace("=", "\\s*=\\s*")}$`, "m").test(activa),
      `desapareció ${d} de la unidad: quitarlo puede ser una decisión, pero ` +
      `tiene que ser una decisión y no un descuido`);
  }
  const user = (unidad.match(/^User=(.+)$/m) || [])[1];
  assert.ok(user && user.trim() !== "root",
    `el servicio quedó corriendo como ${user}: un proceso expuesto a internet ` +
    `no corre como root`);
});

// ─── 4 · EL DOMINIO NO SE ADIVINA ──────────────────────────────────────────

test("el proxy no trae un dominio inventado", () => {
  // El dueño todavía no eligió el nombre. Un dominio adivinado acá hace que
  // certbot emita el certificado para un nombre que nadie usa, y eso se
  // descubre cuando el navegador avisa que el sitio no es seguro.
  assert.ok(proxy.includes("__DOMINIO__"),
    "el marcador del dominio desapareció del proxy");
  const servidores = [...sinComentar(proxy).matchAll(/server_name\s+([^;]+);/g)]
    .map(m => m[1].trim());
  assert.ok(servidores.length > 0, "el proxy no declara server_name");
  for (const s of servidores) {
    assert.ok(s.includes("__DOMINIO__"),
      `server_name trae un dominio fijo (${s}) en vez del marcador`);
  }
});

test("GOS escucha solo en la máquina y no queda expuesto directo", () => {
  // El proxy es lo único que mira a internet. Si el `proxy_pass` apuntara a
  // 0.0.0.0, GOS quedaría alcanzable sin pasar por el certificado.
  const pases = [...sinComentar(proxy).matchAll(/proxy_pass\s+([^;]+);/g)]
    .map(m => m[1].trim());
  assert.ok(pases.length > 0, "el proxy no reenvía a ningún sitio");
  for (const p of pases) {
    assert.match(p, /127\.0\.0\.1|localhost/,
      `el proxy reenvía a ${p}: GOS tiene que escuchar solo en la máquina`);
  }
});

// ─── 5 · Y SI HAY NGINX, QUE LO DIGA NGINX ─────────────────────────────────

test("nginx acepta la configuración", (t) => {
  let hay = true;
  try { execFileSync("nginx", ["-v"], { stdio: "ignore" }); } catch { hay = false; }
  if (!hay) {
    // Un salto silencioso se ve igual que un éxito. Queda dicho en voz alta.
    t.skip("nginx no está instalado en esta máquina: lo de arriba ya comprobó " +
           "la forma del archivo, pero la sintaxis la dicta nginx");
    return;
  }

  const tmp = mkdtempSync(join(tmpdir(), "gos-ngx-"));
  // Un certificado de mentira, porque nginx exige que el archivo exista.
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", join(tmp, "k.pem"), "-out", join(tmp, "c.pem"),
    "-days", "1", "-subj", "/CN=gos.prueba"], { stdio: "ignore" });

  const sitio = proxy
    .replace(/__DOMINIO__/g, "gos.prueba")
    .replace(/\/etc\/letsencrypt\/live\/gos\.prueba\/fullchain\.pem/g, join(tmp, "c.pem"))
    .replace(/\/etc\/letsencrypt\/live\/gos\.prueba\/privkey\.pem/g, join(tmp, "k.pem"))
    // Este contenedor no tiene IPv6 y nginx falla al ENLAZAR, no al analizar.
    // Quitar la línea acá no cambia el archivo del repositorio: lo que se mide
    // es la sintaxis, y el propio proxy explica cuándo hay que quitarlas de
    // verdad.
    .replace(/^\s*listen\s+\[::\].*$/gm, "");
  writeFileSync(join(tmp, "sitio.conf"), sitio);
  writeFileSync(join(tmp, "todo.conf"),
    `events{}\nhttp{\n include ${join(tmp, "sitio.conf")};\n}\n`);

  // `nginx -t` escribe su veredicto en STDERR, también cuando todo está bien.
  // Con `execFileSync` —que solo devuelve stdout— la salida llegaba VACÍA al
  // pasar, y la prueba fallaba por no encontrar un texto que nginx sí había
  // dicho. Se leen los dos flujos.
  const r = spawnSync("nginx", ["-t", "-c", join(tmp, "todo.conf")],
    { encoding: "utf8" });
  const salida = `${r.stdout || ""}${r.stderr || ""}`;
  assert.match(salida, /syntax is ok/,
    `nginx rechazó la configuración:\n${salida}`);
});

});
