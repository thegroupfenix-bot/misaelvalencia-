# Ejecución: auditoría del PR 233 · GOS-518/519/520/521

SHA auditado: `0e4b7d51a6c0cc97ea369e9ccb6165c8bae54ab4` (cabeza de la rama antes de esta corrección). SHA final: el del commit sucesor que contiene este informe (un commit no puede citar su propio SHA; ver `git log -1` de `claude/glv-services-workflow-JDGxj`). Reemplaza el informe de GOS-514/PR 228, que ya no correspondía.
Entorno: **Node 22.24.0** (Node 24 no compila `better-sqlite3` 9.6.0 en este ejecutor), Chromium del sistema (`CHROME_PATH=/usr/bin/chromium`), `playwright-core` en `/tmp/pw`, `DIST=/tmp/glv-dist`.

## Hallazgos de la auditoría y su corrección

1. **Informe desactualizado** (describía GOS-514/PR 228): reescrito con GOS-518/519/520/521.
2. **`ModulePanels.jsx` sin evidencia de navegador**: nueva `tests/abrir-operacion-pwa-browser.test.mjs`, encadenada en `test:pwa-browser` (la guarda `toda-prueba-de-navegador-esta-encadenada` lo exige).

### Fallas encontradas durante la ejecución
- Primera corrida de la prueba nueva: falló mi aserción «guía breve» (< 600 caracteres, límite que inventé y que contaba espacios del HTML). Defecto de la prueba, no del producto: se mide el texto con espacios colapsados y límite 900. La guía real no cambió.
- Con Node 24 las suites no arrancaron (`Cannot find module 'better-sqlite3'`: falla `node-gyp`). Es del entorno; se usó Node 22.24.0.
- Sin `PLAYWRIGHT_CORE` en el entorno `test:pwa-browser` no encuentra `playwright-core`; se exportó la ruta.
- No hubo fallas del producto.

## Archivos del PR (12, sin contar este informe ni la prueba nueva de esta corrección)

| Archivo | GOS |
|---|---|
| `glv-connect/backend/db/database.js` | 518 (siembra Venezuela, región existente) |
| `glv-connect/backend/db/schema/controlTower.js` | 519 |
| `glv-connect/backend/db/schema/operationSpine.js` | 521 |
| `glv-connect/backend/services/entityCreate.js` | 519 |
| `glv-connect/backend/services/operationSpine.js` | 520/521 |
| `glv-connect/backend/tests/el-despacho-necesita-cantidad-para-salir.test.js` (nuevo) | 519 |
| `glv-connect/backend/tests/el-lote-sabe-en-que-buque-viajo.test.js` (nuevo) | 521 |
| `glv-connect/backend/tests/entity-create.test.js` | 519 (fixture) |
| `glv-connect/backend/tests/func2-despues-de-aprobar.test.js` | 519 (fixture) |
| `glv-connect/backend/tests/func2-doble-envio.test.js` | 519 (fixture) |
| `glv-connect/backend/tests/la-operacion-exige-pais-del-catalogo.test.js` (nuevo) | 520 |
| `glv-connect/frontend/src/components/ModulePanels.jsx` | 520 (`AbrirOperacion`: origen/destino del catálogo) |

Añadidos por esta corrección: `tests/abrir-operacion-pwa-browser.test.mjs` (nuevo), `package.json` (encadena la prueba), este informe.

## Prueba de navegador nueva (8 casos)

- **Escritorio 1440 y móvil 390**, formulario `AbrirOperacion` (Centro de Operación → Abrir): origen y destino son `<select>` (sin `<input>` ni `datalist`); cargan exactamente el catálogo servido; la primera opción es «— sin definir —»; ofrece Venezuela (`VE`); un valor ajeno («Katar») no se acepta; sin modal, `aria-modal`, overlay `fixed/sticky` ≥85 % del viewport, ni bloqueo de scroll; elegir no envía nada.
- **PWA** (los controles de instalación viven en `index.html`; el SPA no declara ninguno, verificado con grep en `glv-connect/frontend/src`): botón visible en escritorio; botón dentro del menú móvil; prompt nativo con `beforeinstallprompt` solo por clic explícito; guía breve no bloqueante sin él; instrucciones Safari en iPhone y en iPadOS modo escritorio; ambos botones y guía ocultos en modo standalone (escritorio y móvil); sin modal/overlay.
- **`registro-clientes.html`**: regresión conservada (controles presentes, sin capas a pantalla completa) en esta prueba y en `registro-clientes-pwa-browser.test.mjs`, que sigue en la suite.

Limitación declarada: la prueba del formulario simula la API con `route`; no ejercita el backend real (eso lo cubren las suites del backend).

## Comandos y resultados (Node 22.24.0)

| Comando | Resultado |
|---|---|
| `cd glv-connect/frontend && npm ci && VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | compila sin errores (solo aviso de tamaño de chunk) |
| `node tests/abrir-operacion-pwa-browser.test.mjs` | 8/8 PASS |
| `npm run test:pwa` | **18/18**, 0 fallos, 0 canceladas, 0 omitidas |
| `npm run test:pwa-browser` | exit 0; **432 líneas PASS, 0 FAIL** |
| `cd glv-connect/backend && npm test` (Bogotá) | **4893/4893**, 0 fallos |
| ídem Tokio (`Asia/Tokyo`) | **4893/4893**, 0 fallos |
| ídem GMT+12 (`Etc/GMT-12`) | **4893/4893**, 0 fallos |

## Bloqueos

Ninguno. No se hizo merge ni publicación.
