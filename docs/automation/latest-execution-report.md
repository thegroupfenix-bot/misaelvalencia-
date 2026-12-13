# Ejecución: «Mi Perfil» deja de ser una capa de pantalla completa (instrucción sobre `3753578`)

SHA base probado: `3753578` más el cambio de esta entrega (el commit que lo contiene lo sigue en la rama del PR). Node 24, Chromium del sistema (`/usr/bin/chromium`), `playwright-core` instalado con `npm i --no-save --ignore-scripts playwright-core`, frontend compilado con `VITE_API_URL= npx vite build --outDir /tmp/glv-dist`.

## Defecto

El botón «Mi Perfil» del menú lateral montaba `ProfileModal` en modo edición con `position: fixed; inset: 0`, fondo oscuro y `zIndex: 9999`: una capa de pantalla completa que contradice el protocolo PWA (sin modal, backdrop ni overlay).

## Cambio

- `glv-connect/frontend/src/components/ProfileModal.jsx`: con `editMode` el contenedor es un bloque normal del flujo (`data-testid="profile-panel"`, `role="region"`, `aria-label="Mi Perfil"`), sin `fixed`, sin fondo de cobertura, sin `maxHeight`/scroll propio. Campos, validación, `api.updateProfile` y `onComplete` no cambian. El primer acceso (perfil obligatorio, sin `editMode`) sigue como estaba: no es lo que se pidió.
- `glv-connect/frontend/src/App.jsx`: el panel de edición se renderiza al inicio de `<main>` (antes era hermano de `<aside>`/`<main>`); el guardado sigue haciendo `refreshProfile()` y cerrando el panel.
- Nueva `tests/mi-perfil-sin-capa-browser.test.mjs` (datos simulados, sin datos reales), añadida a `npm run test:pwa-browser`. Para escritorio 1440×900 y móvil 390×844, desde «Seguridad» (`admin-security`) y «Indicadores» (`management`): abre «Mi Perfil»; exige panel visible dentro de `<main>`, ningún ancestro `position: fixed`, ningún `dialog`/`[role=dialog]`/`[aria-modal]`, ningún elemento fijo que cubra ≥85 % del viewport, ítem del menú alcanzable (`elementFromPoint`) y pulsable con el panel abierto, y cero errores de JavaScript. Además edita teléfono, sube firma, guarda, verifica `PUT /profile/me` con esos datos y que el perfil se vuelve a pedir y el panel se cierra.
- **Sabotaje:** compilando el código anterior (`3753578`), la prueba nueva da 4 FALLAS (en cada combinación: panel `fixed` y capa de viewport); con el cambio, 0.

## Comandos y resultados

| Comando | Resultado |
|---|---|
| `npm run test:pwa` | 2 pasan, 0 fallas (incluye el análisis de `registro-clientes.html`: sin `position: fixed` + `inset: 0` ni fondos de cobertura) |
| `npm run test:pwa-browser` | exit 0: `pwa-install-browser` (incluye `registro-clientes.html`), `estructura-corporativa-pwa-browser`, `cotizacion-pwa-browser` y `mi-perfil-sin-capa-browser` («Todo OK», 0 FAIL) |
| `DIST=/tmp/glv-dist-old node tests/mi-perfil-sin-capa-browser.test.mjs` (código anterior) | 4 FALLAS, como se esperaba |

## Pendientes y bloqueos

- `tests/app-sin-pantallas-en-blanco-browser.test.mjs` sigue en rojo, **igual en `3753578` y con este cambio**: la aplicación se desmonta tras «procurement» (`Cannot read properties of undefined (reading 'length')`). Es la «roja nombrada» de la puerta de calidad (GOS-346) y no se tocó: está fuera de lo pedido.
- El primer acceso obligatorio al perfil (`needsProfileSetup`) y otros diálogos operativos de `App.jsx` (`position: fixed`) no se modificaron; no pertenecen a «Mi Perfil» desde el menú.
- No se ejecutó la suite de backend ni la prueba en Safari real de iPhone/iPad. Sin merge ni despliegue.
