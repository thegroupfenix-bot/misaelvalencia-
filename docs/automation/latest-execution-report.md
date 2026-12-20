# Ejecución: GOS-510 · Bodegas responsivas (320 px y 390 px) — verificación completa

SHA verificado: `4acb6f9` (código de producto) + este commit, que solo cambia `tests/bodegas-con-su-moneda-browser.test.mjs` y este informe (un commit no puede citar su propio SHA).
Entorno: **Node 22.24.0** (`/opt/hostedtoolcache/node/22.24.0`), Chromium del sistema (`/usr/bin/chromium`), `playwright-core` instalado fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`).

## Causa real del fallo de `el-volumen-de-datos-esta-montado`

`better-sqlite3@9.6.0` (fijado `^9.4.3`) **no compila con Node 24** (`node-gyp` falla en `better_sqlite3.cc` por la API de V8 de Node 24). El entorno anterior usaba Node 24. CI del repositorio usa Node 20/22 (`.github/workflows`). Con Node 22, `npm ci` en `glv-connect/backend` instala y compila el módulo sin cambios en el repositorio. No se tocó ni se excluyó ninguna prueba.

## Por qué la contraprueba fallaba en escritorio, y qué se corrigió

Medido con anchos reales de cada control (código viejo `02af563` vs. corregido):

| Control | 1440 viejo | 1440 nuevo | 320 viejo | 320 nuevo |
|---|---|---|---|---|
| `declarar-moneda` (select) | 226 | 539 | **105** | 198 |
| resto de campos | ≥ 367 | 356–550 | 198–220 | 198–220 |

- El shell de la aplicación ya apila las rejillas en teléfono, así que el código viejo **no desborda horizontalmente** a 320/390; lo que sí hacía era dejar el selector de «Declarar» (fila `flex`) en ~105 px a 320 px.
- No se pudo reproducir el fallo en escritorio con una compilación limpia del código viejo (`VITE_API_URL=` vacío): el fallo anterior en 1440 no se reprodujo, y la causa más probable es una compilación con `VITE_API_URL` apuntando a Railway (las rutas simuladas abortan otros orígenes, y la pantalla de acceso no pasa). No se confirmó con la compilación original, que ya no existe.
- Ajuste: `medir()` ahora exige que todo `input`/`select` mida ≥ 140 px (un `COP — Peso colombiano` se corta por debajo). Es la regresión responsiva real, sin depender de factores ajenos al diseño.

## Comandos y resultados (todos con Node 22.24.0)

| Comando | Resultado |
|---|---|
| `cd glv-connect/backend && npm ci` | instala; `better_sqlite3.node` compilado |
| `cd glv-connect/frontend && npm ci && VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | compila sin errores |
| `npm run test:pwa` | **18/18** pasan, 0 fallos, 0 omitidas (incluye `el-volumen-de-datos-esta-montado`) |
| `DIST=/tmp/glv-dist node --test tests/bodegas-con-su-moneda-browser.test.mjs` (corregido) | **11/11**: pasa en 1440, 390 y 320 |
| Mismo test con `Bodegas.jsx` de `02af563` compilado aparte | 10 pasan, **falla solo «móvil 320»**: `data-declarar-moneda: 105px`; 1440 y 390 pasan. Fuente restaurado, no está en el diff |
| `DIST=/tmp/glv-dist npm run test:pwa-browser` | exit 0, 424 líneas PASS, 0 FAIL; incluye botón de instalación en escritorio y menú móvil, `beforeinstallprompt`, guía no bloqueante, Safari iPhone/iPad, controles ocultos al instalar, ausencia de capas de pantalla completa (incluido `registro-clientes.html`) y las pruebas de páginas modificadas |

## CI del commit `4acb6f9`

Los cuatro workflows (GLV forms validation, GOS release verification, Website validation, GLV-Connect PR Validation) quedaron `action_required` sin jobs; la consulta posterior los muestra como `failure` con **cero jobs** (no se ejecutó ningún job, no hay log que analizar). Eso **no es** evidencia de pruebas: se sustituye por las ejecuciones locales reproducibles de la tabla anterior. Aprobar/relanzar los workflows requiere a un propietario del repositorio; no se pudo hacer desde aquí.

## Omisiones

- Suite del backend no ejecutada. Sin verificar en Safari real (las pruebas de Safari son simuladas por user-agent). Sin merge ni despliegue.
