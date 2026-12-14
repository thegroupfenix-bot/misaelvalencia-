# Ejecución: Archivar/Reactivar en lote de ClientsView sin diálogo nativo

Base: `92713e7` más el cambio de esta entrega (el commit que lo contiene lo sigue en la rama). Node 24, Chromium del sistema, `playwright-core` fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`; `CHROME_PATH=/usr/bin/chromium`).

## Hallazgo

`ClientsView` (`glv-connect/frontend/src/App.jsx`) seguía con dos `window.confirm` bloqueantes en `bulkArchive` y `bulkReactivate` («Archivar/Reactivar N cliente(s)?»), disparados desde los botones de la barra de acciones en lote.

## Cambio

- `App.jsx`: importa `ConfirmacionEnLinea`. Archivar y Reactivar ya no escriben: guardan `pendienteLote = { accion, ids }` (los ids elegidos al pedir confirmación) y muestran bajo la barra una `ConfirmacionEnLinea` con la acción y la cantidad («¿Archivar 2 cliente(s)?», «Acción: Archivar · Cantidad: 2»). Confirmar (`ejecutarLote`) limpia el pendiente antes de la primera petición (el doble clic no duplica) y envía una `PATCH /clients/:id/lifecycle` por id guardado. Cancelar y Escape descartan sin escribir. Un `useEffect` cancela la confirmación si la selección deja de coincidir con los ids guardados; `load()` también la descarta.
- Sin cambios en permisos, en la navegación móvil de GOS-386 ni en los textos de las acciones (`reason` «Archivado/Reactivado en lote»).
- `tests/clientes-lote-confirmacion-en-linea-browser.test.mjs` (nuevo, encadenado en `test:pwa-browser` vía `package.json`): API simulada, datos ficticios, 1440 y 390 px, para Archivar y Reactivar: una confirmación en línea con acción y cantidad; sin `dialog`/`aria-modal` ni elemento `fixed` ≥85 % del viewport; ningún diálogo nativo (`page.on('dialog')`); Cancelar y Escape = 0 escrituras; cambiar la selección cancela con 0 escrituras; Confirmar con doble clic = exactamente una petición por cliente seleccionado, con la acción y el motivo correctos; sin errores de JavaScript.

## Comandos y resultados

| Comando | Resultado |
|---|---|
| `VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | construye |
| `npm run test:pwa` | 2 pasan, 0 fallan |
| `npm run test:pwa-browser` (incluye instalación y contraste de `registro-clientes.html`, la prueba nueva y las existentes) | exit 0; 306 PASS, 0 FAIL |
| Prueba nueva sola | «Todo OK» (primer intento: 4 FALLAS en «cambia la selección» por falta de espera al efecto; se añadió la espera y pasa) |

## Pendientes

- No se hizo sabotaje de la guarda (quitar el `useEffect` o el `dblclick` protegido) para comprobar que la prueba se pone roja.
- Suite del backend no ejecutada (sin cambios de backend). Sin verificar en Safari real de iPhone/iPad. Sin merge ni despliegue.
