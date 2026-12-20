# Ejecución: GOS-511 · Un acta que nadie revisó no puede leerse como un acta que cuadró — auditoría del PR 225

SHA auditado: `65ce4d1` (encabezado previo). Este commit sucesor cambia únicamente `glv-connect/backend/tests/el-acta-sin-base-no-dice-que-cuadro.test.js`, `tests/acta-de-recibo-sustento-browser.test.mjs` y este informe (un commit no puede citar su propio SHA).
Entorno: **Node 22.24.0** (`/opt/hostedtoolcache/node/22.24.0`), Chromium del sistema (`/usr/bin/chromium`), `playwright-core` instalado fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`), `DIST=/tmp/glv-dist`.

## Corrección de la evidencia anterior

El informe previo (GOS-510) afirmaba que el commit solo cambiaba la prueba de bodegas y el informe. **Es obsoleto:** el PR 225 es GOS-511 y cambia además `glv-connect/backend/services/receptions.js`, `glv-connect/frontend/src/components/ActaDeRecibo.jsx`, `glv-connect/frontend/src/components/ui/Kit.jsx` (`Chip`, `Field`, `Empty`, `Fallo` reenvían atributos), `tests/acta-de-recibo-sustento-browser.test.mjs`, `tests/bodegas-con-su-moneda-browser.test.mjs` y la prueba de backend nueva.

## Hallazgo de esta auditoría (corregido)

La suite completa del backend dio **1 fallo**: `pruebas-con-base-propia.test.js` → «ninguna prueba que cargue la base escribe en la de desarrollo». Causa: `el-acta-sin-base-no-dice-que-cuadro.test.js` cargaba `services/receptions` (y con él la base) sin fijar `DB_PATH`. Corrección: `process.env.DB_PATH = ":memory:";` antes de todo `require` (el commit remoto `0b048d3` aplicó la misma corrección en paralelo; se integró sin duplicarla). Tras la corrección, ambos archivos pasan 12/12.

## Ampliación de la prueba de ActaDeRecibo (320 px y 390 px)

`abrir()` acepta ahora `ancho`/`alto`. Por cada ancho (320 y 390) hay dos pruebas nuevas:

1. **Aviso, campos y botón visibles y accionables**: `[data-sin-base-de-comparacion]`, `[data-kg-recibido]` y `[data-enviar-acta]` son visibles, miden > 0, caben en el ancho y `elementFromPoint` en su centro devuelve el propio elemento (nada los tapa); el botón queda habilitado (con lugar y peso) y el clic **envía** el acta (1 petición). `documentElement`, `body` y `main` no tienen desplazamiento horizontal (`scrollWidth − clientWidth ≤ 1`).
2. **Sin capas**: 0 `dialog[open]`/`[role=dialog]`/`[role=alertdialog]`/`[aria-modal=true]`; ningún elemento `fixed`/`sticky` visible cubre ≥ 95 % del viewport; ni `html` ni `body` bloquean el scroll (`overflow:hidden`/`position:fixed`) ni llevan clase `modal-open`/`no-scroll`/`scroll-lock`.

## Comandos y resultados (todos con Node 22.24.0)

| Comando | Resultado |
|---|---|
| `cd glv-connect/backend && npm ci` | instala sin error |
| `cd glv-connect/frontend && npm ci && VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | compila sin errores |
| `cd glv-connect/backend && npm test` (antes de la corrección) | **4877 pruebas: 4876 pasan, 1 falla** (la descrita arriba), 0 omitidas, 0 canceladas |
| `node --test tests/el-acta-sin-base-no-dice-que-cuadro.test.js` (backend) | **5/5**, 0 fallos, 0 omitidas |
| `node --test tests/el-acta-sin-base-no-dice-que-cuadro.test.js tests/pruebas-con-base-propia.test.js` (tras corregir) | **12/12** |
| `DIST=/tmp/glv-dist node --test tests/acta-de-recibo-sustento-browser.test.mjs` | **10/10** (6 previas + 4 nuevas a 320/390), 0 fallos, 0 omitidas |
| `npm run test:pwa` | **18/18**, 0 fallos, 0 omitidas |
| `DIST=/tmp/glv-dist npm run test:pwa-browser` | exit 0; **424 líneas PASS, 0 FAIL**; último archivo (`todo-el-texto-se-lee-browser`) 6/6 |

La suite completa del backend **se re-ejecuta tras la corrección** en CI (`GLV-Connect PR Validation`); localmente solo se re-ejecutaron los dos archivos afectados (12/12), no las 4877 pruebas completas.

## Requisitos PWA confirmados en `test:pwa-browser` (encabezado final)

- Botón de instalación visible en escritorio (sin `beforeinstallprompt`, el clic muestra guía no modal y cerrable).
- Botón dentro del menú móvil a 320 y 390 px (hamburguesa visible, panel acotado sin overlay).
- `beforeinstallprompt`: el prompt nativo solo se usa con clic explícito; cancelar muestra guía; aceptar oculta botones.
- Guía breve y no bloqueante cuando no existe prompt nativo; no tapa WhatsApp (`elementFromPoint`).
- Instrucciones Safari para iPhone/iPad y iPadOS en modo escritorio (Macintosh + táctil); un Mac real recibe la guía genérica.
- Controles ocultos en modo `standalone` y tras `appinstalled`.
- `registro-clientes.html`: controles presentes y sin capas a pantalla completa.

## CI

Consulta intermedia sobre `65ce4d1`: Website validation, GLV forms validation y GLV-Connect PR Validation `success`; **GOS release verification `in_progress`** al momento de la consulta. El resultado final de los runs del commit sucesor se registra en el comentario del PR, porque este archivo no puede citar el resultado de su propio commit.

## Omisiones

- Sin verificar en Safari real (las pruebas de Safari son simuladas por user-agent).
- Suite completa del backend no re-ejecutada íntegra tras la corrección (ver arriba).
- Sin merge ni despliegue.
