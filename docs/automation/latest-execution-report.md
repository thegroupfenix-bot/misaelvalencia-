# Ejecución: cobertura PWA desactualizada (instrucción sobre `140bd54`)

SHA base probado: `140bd54` más el cambio de esta entrega (el commit que lo contiene lo sigue en la rama del PR). Node 24, Chromium del sistema (`/usr/bin/chromium`), `playwright-core` instalado fuera del repositorio (`/tmp/pw`) y apuntado con `PLAYWRIGHT_CORE` / `CHROME_PATH`.

## Cambio

- Se retiran `tests/playwright-pwa.test.mjs` (importaba `playwright`, que no resuelve) y `tests/pwa-install-behavior.test.mjs` (exigía el mensaje «ya está instalado» y avisos retirados; el flujo vigente oculta ambos controles al instalar y usa la guía en línea `pwaGuide`). Ninguno estaba en `npm run test:pwa` ni en `test:pwa-browser`.
- Su cobertura útil se consolida en `tests/pwa-install-browser.test.mjs` (suite vigente, `playwright-core` reproducible): se añaden (a) `registro-clientes.html` sin controles de instalación, sin `fixed`+`inset:0` en línea y sin elemento `fixed` ≥85 % del viewport; (b) con la guía abierta, WhatsApp sigue siendo el elemento superior en su punto (`elementFromPoint`).
- Ya cubiertos por la suite vigente: botón en escritorio, botón en menú móvil (320/390 px), prompt nativo solo con clic, guía breve sin bloqueo, Safari en iPhone e iPadOS escritorio, controles ocultos en standalone y `appinstalled`, ausencia de overlays (también en `estructura-corporativa` y `cotizacion`).

## Comandos y resultados

| Comando | Resultado |
|---|---|
| `npm run test:pwa` | 2 pruebas, 0 fallas |
| `npm run test:pwa-browser` | exit 0: 8/8, 8/8, 9/9 |

**Sabotaje:** añadir `<div style="position:fixed;inset:0">` a `registro-clientes.html` pone roja la prueba nueva (`AssertionError`); restaurado.

## Simulado

`beforeinstallprompt` (evento sintético con `prompt()` y `userChoice`), modo standalone (`matchMedia` sustituido), `appinstalled`, iPhone/iPadOS (user agent, `maxTouchPoints` y `platform` falseados en Chromium). Hosts externos bloqueados.

## No ejecutado

Safari real en iPhone/iPad, suite backend GOS. Sin merge ni despliegue.
