# Ejecución: GOS-512 · Recargar la lista borraba lo que el usuario estaba escribiendo — auditoría del PR 226

SHA auditado: `8109835` (encabezado al iniciar esta auditoría; lógica y pruebas de GOS-512 en `88a5b2d`). El commit sucesor cambia **únicamente** este informe; no altera la lógica ni debilita ninguna prueba (un commit no puede citar su propio SHA).
Entorno: **Node 22.24.0** (`/opt/hostedtoolcache/node/22.24.0`), Chromium del sistema (`CHROME_PATH=/usr/bin/chromium`), `playwright-core` instalado fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`), `DIST=/tmp/glv-dist`.

## Corrección de la evidencia anterior

El informe previo (GOS-511, PR 225) afirmaba que el commit sucesor cambiaba **únicamente** el informe de GOS-511. **Es obsoleto:** el PR 226 (GOS-512) cambia además los archivos listados abajo. Se retira esa afirmación.

## Archivos modificados por el PR 226

| Archivo | Cambio |
|---|---|
| `glv-connect/frontend/src/components/Bodegas.jsx` | Corrección GOS-512 (ver abajo) |
| `tests/bodegas-con-su-moneda-browser.test.mjs` | Prueba nueva (12.ª) |
| `glv-connect/docs/INFORME_2026-12-20_LA_UREA.md` | Renombrado desde `INFORME_2026-12-19…`; encabezado con la respuesta de fondo |
| `glv-connect/docs/INFORME_2026-12-18_CORRIDA_AUTONOMA.md` | Ajuste de una línea (referencia) |
| `glv-connect/docs/CEGUERA_DE_LAS_DETECTORAS.md` | De 27 a 31 lecciones |
| `glv-connect/docs/COLA_DE_TRABAJO.md` | Pregunta del redondeo cerrada por medición |
| `glv-connect/docs/PREGUNTAS_ABIERTAS.md` | P76 (despacho sin cantidad planeada) |
| `docs/automation/latest-execution-report.md` | Este informe |

## La corrección (GOS-512)

`Bodegas.jsx` hacía `lista.cargando ? <Cargando/> : <lista/>`: en una **recarga** sustituía la lista por un texto, React desmontaba las filas y con ellas los campos no controlados (el `select` de moneda con `required`). Tras elegir «USD» y crear una bodega, el select quedaba vacío y «Declarar» no enviaba nada, sin error visible. Ahora el texto de carga sale solo si no hay nada que mostrar: `lista.cargando && bodegas.length === 0` (lista de bodegas) y `ubic.cargando && lista.length === 0` (ubicaciones). Una recarga conserva las filas montadas y, con ellas, lo elegido o escrito.

## La prueba nueva

`tests/bodegas-con-su-moneda-browser.test.mjs`, prueba 12: «una recarga de la lista no borra lo que el usuario ya eligió». En el archivo existente, a ancho de escritorio y sin depender de una carrera: elige la moneda, provoca la recarga, comprueba que la selección sigue y que «Declarar» envía el PATCH.

## Comandos y resultados (Node 22.24.0, encabezado `8109835`)

| Comando | Resultado |
|---|---|
| `cd glv-connect/backend && npm ci` | instala sin error |
| `cd glv-connect/frontend && npm ci && VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | compila sin errores (solo aviso de tamaño de chunk) |
| `cd glv-connect/backend && npm test` (suite completa) | **4877/4877 pasan**, 0 fallos, 0 canceladas, 0 omitidas |
| `node --test tests/bodegas-con-su-moneda-browser.test.mjs` | **12/12**, 0 fallos, 0 omitidas |
| `npm run test:pwa` | **18/18**, 0 fallos, 0 omitidas |
| `npm run test:pwa-browser` | exit 0; **424 líneas PASS, 0 FAIL** |

(Variables para las pruebas de navegador: `PLAYWRIGHT_CORE=/tmp/pw/node_modules/playwright-core DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium`.)

## Bodegas confirmado (prueba de navegador)

- Pruebas 9, 10 y 11: escritorio 1440, móvil 390 y móvil 320; los tres formularios caben, se ven y se pueden accionar.
- Prueba 12: la selección se conserva tras la recarga y se envía el PATCH.
- Sin desplazamiento horizontal, sin modal, `dialog`, bloqueo de scroll ni overlay de pantalla completa en esos anchos (comprobaciones de esas pruebas y de `test:pwa-browser`).
- `registro-clientes.html`: controles presentes y sin capas a pantalla completa (`test:pwa-browser` y `test:pwa`).

## Requisitos PWA confirmados (`test:pwa` 18/18 y `test:pwa-browser` 424 PASS)

- Botón de instalación visible en escritorio.
- Botón dentro del menú móvil (320 y 390 px).
- `beforeinstallprompt`: prompt nativo solo con clic explícito.
- Guía breve y no bloqueante cuando no hay prompt nativo.
- Instrucciones Safari para iPhone, iPad e iPadOS en modo escritorio.
- Controles ocultos en modo instalado (`standalone` y tras `appinstalled`).

## CI

Se consulta tras publicar este commit; el estado de los cuatro workflows (GOS release verification, GLV-Connect PR Validation, GLV forms validation, Website validation) del encabezado final se registra en el comentario del PR, porque este archivo no puede citar su propio SHA. Si quedan en `action_required` sin jobs, un propietario debe aprobarlos o relanzarlos; no se puede forzar desde aquí.

## Omisiones

- Sin Safari real (las pruebas de Safari simulan el user-agent).
- No se repitió la puerta en las tres zonas horarias (Bogotá, Tokio, GMT+12) citada en la descripción del PR; se ejecutó una vez con la zona del runner.
- Sin merge ni despliegue.
