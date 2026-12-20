# Ejecución: GOS-510 · Bodegas responsivas (320 px y 390 px)

Base: `02af563` (HEAD de la rama antes de este cambio; el commit con esta corrección lo sigue en la rama y no puede citar su propio SHA). Node 24, Chromium del sistema (`/usr/bin/chromium`), `playwright-core` fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`).

## Hallazgo

`Bodegas.jsx` usaba rejillas fijas (`1fr 2fr`, `1fr 1fr`, `1fr 1fr auto`) y una fila `flex` sin salto para declarar la moneda. En pantallas de 320 px los campos y botones podían quedar fuera del viewport.

## Cambio

- `glv-connect/frontend/src/components/Bodegas.jsx`: todas las rejillas pasan a `repeat(auto-fit, minmax(min(100%, 150px), 1fr))` (se apilan solas); los campos usan `width: 100%`, `minWidth: 0`, `box-sizing: border-box`. Sin modal, dialog, bloqueo de scroll ni overlay.
- `tests/bodegas-con-su-moneda-browser.test.mjs`: 3 escenarios nuevos (escritorio 1440, móvil 390, móvil 320) con crear bodega, declarar moneda y agregar ubicación. Verifican: 10 controles visibles dentro del viewport, `documentElement`/`body`/`main` sin desplazamiento horizontal, sin `dialog`/modal/`aria-modal`, sin `overflow:hidden` en html/body, sin capa fija/absoluta de pantalla completa, y que cada acción se envía (POST, PATCH, POST ubicación). Además se hizo asíncrono el envío esperado en la prueba de ubicaciones (carrera: leía `enviados` antes de que llegara).

## Comandos y resultados

| Comando | Resultado |
|---|---|
| `VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | compila sin errores |
| `DIST=/tmp/glv-dist node --test tests/bodegas-con-su-moneda-browser.test.mjs` | 11/11 pasan (8 anteriores + 3 nuevas) |
| Sabotaje: `Bodegas.jsx` de `02af563` compilado aparte | fallan «móvil 320» y «escritorio 1440»; 390 pasa. Fuente restaurado, no está en el diff |
| `npm run test:pwa` | 18 pruebas: 17 pasan, **1 falla** (ver omisiones) |
| `npm run test:pwa-browser` | exit 0, «Todo OK», 424 líneas PASS, 0 FAIL (incluye `pwa-install-browser`: botón de instalación en escritorio y en menú móvil, `beforeinstallprompt`, guía no bloqueante, Safari iPhone/iPad, ocultación en modo instalada, y `registro-clientes-pwa-browser` sin capas de pantalla completa) |

## Omisiones y fallos reales

- `npm run test:pwa`: falla `tests/el-volumen-de-datos-esta-montado.test.mjs` («en esta máquina la base ES efímera…») con `Cannot find module 'better-sqlite3'`. `npm ci` del backend no pudo compilar `better-sqlite3` (node-gyp) en este entorno. Es una dependencia nativa ausente, no un efecto de este cambio (no toca backend); no se verificó en un entorno con el módulo.
- El sabotaje también hizo fallar el caso de escritorio con el código viejo; no se investigó por qué (la versión corregida pasa en las ejecuciones realizadas).
- Suite del backend no ejecutada. Sin verificar en Safari real. Sin merge ni despliegue.
