# Ejecución: GOS-514 · Contra qué se mide la merma, dicho al elegir el lugar — PR 228

Base auditada: `a80e779`. SHA final: el del commit sucesor que contiene este informe (un commit no puede citar su propio SHA; ver `git log -1` de la rama `claude/glv-services-workflow-JDGxj`). Reemplaza el informe de GOS-512 (SHA `8109835`), que ya no corresponde.
Entorno: **Node 22.24.0**, Chromium del sistema (`CHROME_PATH=/usr/bin/chromium`), `playwright-core` en `/tmp/pw`, `DIST=/tmp/glv-dist`.

## Archivos modificados en esta ejecución

| Archivo | Cambio |
|---|---|
| `glv-connect/frontend/src/components/ActaDeRecibo.jsx` | El responsable mostrado usa primero `srv.datos.responsable[lugar]`; `RESPONSABLE` queda solo como respaldo del primer dibujo (`quienResponde`, ancla `data-responsable`). El chip del rango «se pacta · uso normal 0,2–0,5 %» (`nowrap`) desbordaba `main` 5 px a 320 px: ahora el chip es «se pacta» y el rango va en texto que envuelve; la tarjeta lleva `overflowWrap: anywhere`. |
| `tests/acta-de-recibo-sustento-browser.test.mjs` | `abrir` acepta `responsable`; 7 pruebas nuevas (de 13 a 20). |
| `docs/automation/latest-execution-report.md` | Este informe. |

## Pruebas nuevas

- A **1440, 390 y 320 px**, tarjetas de **PUERTO** y de **TRANSPORTE** (6 pruebas): porcentaje o rango, fundamento, soporte («Exige:»), aviso aplicable («no basta» / «No se aplica sola:»), responsable servido por la API (valores `…-API`, distintos de la copia local), select, campo de kg y botón de enviar visibles, dentro del ancho y sin nada encima; sin desplazamiento horizontal en `document`, `body` y `main`; sin dialog/modal, sin bloqueo de scroll, sin overlay `fixed`/`sticky` de pantalla completa.
- **Contraprueba**: el servidor cambia el responsable (TRANSPORTE→«EL CONSIGNATARIO», BODEGA_CLIENTE→«EL ASEGURADOR») y la pantalla lo muestra; no aparece «la transportadora» ni «el cliente».

Hallazgo real: la prueba de 320 px en TRANSPORTE falló al principio (`main se desplaza 5px`); se corrigió en el componente, no en la prueba.

## Comandos y resultados (Node 22.24.0)

| Comando | Resultado |
|---|---|
| `cd glv-connect/frontend && npm ci && VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | compila sin errores (solo aviso de tamaño de chunk) |
| `cd glv-connect/backend && npm test` (Bogotá, Tokio `Asia/Tokyo`, GMT+12 `Etc/GMT-12`) | **4877/4877 pasan** en cada zona, 0 fallos, 0 canceladas, 0 omitidas |
| `node --test tests/acta-de-recibo-sustento-browser.test.mjs` | **20/20**, 0 fallos |
| `npm run test:pwa` | **18/18**, 0 fallos, 0 omitidas |
| `npm run test:pwa-browser` | exit 0; **424 líneas PASS, 0 FAIL** |

## Resultados por ancho (acta de recibo)

| Ancho | PUERTO | TRANSPORTE |
|---|---|---|
| 1440 px | pasa | pasa |
| 390 px | pasa | pasa |
| 320 px | pasa | pasa (tras la corrección del chip) |

## PWA (`npm run test:pwa` + `test:pwa-browser`)

Cubiertos por esas suites, todas verdes: botón de instalación visible en escritorio; botón dentro del menú móvil; `beforeinstallprompt` para el prompt nativo por acción explícita; guía breve y no bloqueante sin prompt; instrucciones Safari para iPhone e iPad; ambos botones ocultos en modo instalado; ausencia de modal u overlay en las páginas afectadas, incluida `registro-clientes.html` (`registro-clientes-pwa-browser.test.mjs`).

## Bloqueos

Ninguno local. Los cuatro workflows del SHA final se verifican tras el push (ver comentario del PR). No se hizo merge ni publicación.
