# Ejecución: GOS-511 · Un acta que nadie revisó no puede leerse como un acta que cuadró — auditoría del PR 225

SHA auditado: `dfbaac9` (encabezado final de la lógica y las pruebas). Este commit sucesor cambia **únicamente** este informe; no altera la lógica de GOS-511 ni debilita ninguna prueba (un commit no puede citar su propio SHA).
Entorno: **Node 22.24.0** (`/opt/hostedtoolcache/node/22.24.0`), Chromium del sistema (`CHROME_PATH=/usr/bin/chromium`), `playwright-core` instalado fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`), `DIST=/tmp/glv-dist`.

## Corrección de la evidencia anterior

El informe previo (GOS-510) afirmaba que el commit solo cambiaba la prueba de bodegas y el informe. **Es obsoleto:** el PR 225 es GOS-511 y cambia además `glv-connect/backend/services/receptions.js`, `glv-connect/frontend/src/components/ActaDeRecibo.jsx`, `glv-connect/frontend/src/components/ui/Kit.jsx` (`Chip`, `Field`, `Empty`, `Fallo` reenvían atributos), `tests/acta-de-recibo-sustento-browser.test.mjs`, `tests/bodegas-con-su-moneda-browser.test.mjs` y la prueba de backend nueva.

## Hallazgo de esta auditoría (corregido)

La suite completa del backend dio **1 fallo**: `pruebas-con-base-propia.test.js` → «ninguna prueba que cargue la base escribe en la de desarrollo». Causa: `el-acta-sin-base-no-dice-que-cuadro.test.js` cargaba `services/receptions` (y con él la base) sin fijar `DB_PATH`. Corrección: `process.env.DB_PATH = ":memory:";` antes de todo `require` (el commit remoto `0b048d3` aplicó la misma corrección en paralelo; se integró sin duplicarla). Tras la corrección, ambos archivos pasan 12/12.

## Ampliación de la prueba de ActaDeRecibo (320 px y 390 px)

`abrir()` acepta ahora `ancho`/`alto`. Por cada ancho (320 y 390) hay dos pruebas nuevas:

1. **Aviso, campos y botón visibles y accionables**: `[data-sin-base-de-comparacion]`, `[data-kg-recibido]` y `[data-enviar-acta]` son visibles, miden > 0, caben en el ancho y `elementFromPoint` en su centro devuelve el propio elemento (nada los tapa); el botón queda habilitado (con lugar y peso) y el clic **envía** el acta (1 petición). `documentElement`, `body` y `main` no tienen desplazamiento horizontal (`scrollWidth − clientWidth ≤ 1`).
2. **Sin capas**: 0 `dialog[open]`/`[role=dialog]`/`[role=alertdialog]`/`[aria-modal=true]`; ningún elemento `fixed`/`sticky` visible cubre ≥ 95 % del viewport; ni `html` ni `body` bloquean el scroll (`overflow:hidden`/`position:fixed`) ni llevan clase `modal-open`/`no-scroll`/`scroll-lock`.

## Comandos y resultados posteriores a la corrección de DB_PATH (`dfbaac9`, Node 22.24.0)

| Comando | Resultado |
|---|---|
| `cd glv-connect/backend && npm ci` | instala sin error |
| `cd glv-connect/frontend && npm ci && VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | compila sin errores |
| `cd glv-connect/backend && npm test` (suite completa, íntegra) | **4877/4877 pasan**, 0 fallos, 0 canceladas, 0 omitidas |
| `PLAYWRIGHT_CORE=/tmp/pw/node_modules/playwright-core DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node --test tests/acta-de-recibo-sustento-browser.test.mjs` | **10/10**, 0 fallos, 0 omitidas |
| `npm run test:pwa` | **18/18**, 0 fallos, 0 omitidas |
| `(mismas variables) npm run test:pwa-browser` | exit 0; **424 líneas PASS, 0 FAIL** |

Resultados previos a la corrección (auditoría anterior, `65ce4d1`): backend 4876/4877 con 1 fallo (`pruebas-con-base-propia`, por falta de `DB_PATH` en la prueba nueva), ya corregido en `0f187ff`/`dfbaac9`.

Nota de ejecución: un primer intento de las pruebas de navegador sin `CHROME_PATH` falló al lanzar Chromium («Executable doesn't exist»); fue un error de entorno, no del código. Con `CHROME_PATH=/usr/bin/chromium` pasan completas.

## Requisitos PWA confirmados en `test:pwa-browser` (encabezado final)

- Botón de instalación visible en escritorio (sin `beforeinstallprompt`, el clic muestra guía no modal y cerrable).
- Botón dentro del menú móvil a 320 y 390 px (hamburguesa visible, panel acotado sin overlay).
- `beforeinstallprompt`: el prompt nativo solo se usa con clic explícito; cancelar muestra guía; aceptar oculta botones.
- Guía breve y no bloqueante cuando no existe prompt nativo; no tapa WhatsApp (`elementFromPoint`).
- Instrucciones Safari para iPhone/iPad y iPadOS en modo escritorio (Macintosh + táctil); un Mac real recibe la guía genérica.
- Controles ocultos en modo `standalone` y tras `appinstalled`.
- `registro-clientes.html`: controles presentes y sin capas a pantalla completa.

## CI

Los cuatro workflows de `dfbaac9` (GOS release verification, GLV-Connect PR Validation, GLV forms validation, Website validation) quedaron en **`action_required` con cero jobs**: no se ejecutaron. Los `success` vistos antes corresponden a un commit anterior, no a `dfbaac9`. **El PR debe seguir en borrador** hasta que un propietario apruebe o relance esos workflows y los cuatro terminen en `success`. Eso no se puede verificar ni forzar desde aquí.

## Omisiones

- Sin Safari real (las pruebas de Safari simulan el user-agent).
- Workflows de GitHub de `dfbaac9` sin ejecutar (`action_required`); pendientes de un propietario.
- Sin merge ni despliegue.
