# Ejecución: diálogos bloqueantes de Tareas, ficha KYC, Detalle de cliente y Centro de Precios

Base: `5619e7a` más el cambio de esta entrega (el commit que lo contiene lo sigue en la rama). Node 24, Chromium del sistema, `playwright-core` fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`).

## Hallazgo

Tras GOS-384 persistían dos capas `position: fixed; inset: 0` (`CreateTaskModal` en `TasksView.jsx`, `KycModal` en `GosLeadsPanel.jsx`) y varios `window.confirm`/`prompt`/`alert` nativos en `TasksView.jsx`, `GosLeadsPanel.jsx`, `ClientDetailPage.jsx` y `PriceCenterView.jsx`. El contraste del acento (`--accent`/`--accent-fg`) no se tocó.

## Cambio

- `components/ConfirmacionEnLinea.jsx` (nuevo): `ConfirmacionEnLinea` (grupo en línea, sin `fixed`, sin `dialog`; campo opcional/obligatorio con validación; `codigo` exacto; Cancelar y Escape no confirman) y `AvisoEnLinea` (`role="alert"`, descartable).
- `TasksView.jsx`: «Nueva tarea» es una sección en línea que sustituye al listado, con «×», Cancelar y Escape que vuelven al listado. Eliminar tarea pide confirmación en línea.
- `GosLeadsPanel.jsx`: la ficha KYC es una `<section>` en línea que sustituye al listado, con «Volver al listado», «×» y Escape. Archivar KYC, ciclo de vida (archivar/suspender con motivo opcional, reactivar), duplicado (ID numérico validado + confirmación), eliminar documento, eliminar lead y eliminación permanente (dos pasos: aviso y luego código GLV exacto) son confirmaciones en línea. El `alert` de descarga es `AvisoEnLinea`. Se conservan los permisos por rol y los mensajes.
- `ClientDetailPage.jsx`: eliminar documento y eliminación permanente (código exacto `DELETE <código>`, solo `SUPER_ADMIN`) en línea.
- `PriceCenterView.jsx`: archivar (tarjeta y ficha) y acciones masivas piden confirmación en línea.
- Ajuste de maquetación en 390 px: las secciones nuevas alinean al inicio y los botones/rejilla envuelven; centradas desbordaban bajo la barra lateral.
- `tests/dialogos-en-linea-browser.test.mjs` (nuevo, encadenado en `test:pwa-browser`): guarda estática (sin `confirm/prompt/alert` ni `position:"fixed"` en las cuatro vistas) y Chromium a 1440 y 390 px con API simulada y datos ficticios: abre/cierra tarea y ficha KYC (cancelar, «×», Escape, volver), detecta diálogos nativos (`page.on('dialog')`) y capas por estilos calculados, y verifica que cancelar, un ID inválido y un código incorrecto no envían solicitudes de modificación, y que el código exacto envía un solo `DELETE`.
- `tests/contraste-del-acento-browser.test.mjs`: usa `CHROME_PATH` si existe (como las demás pruebas); sin él no lanzaba Chromium del sistema.

## Comandos y resultados

| Comando | Resultado |
|---|---|
| `VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | construye |
| `npm run test:pwa` | 2 pasan, 0 fallan |
| `npm run test:pwa-browser` (incluye instalación y contraste de `registro-clientes.html`, contraste del acento y la prueba nueva) | exit 0; 290 PASS, 0 FAIL |
| Sabotaje: comparación de código exacto desactivada | la prueba nueva falla («código incorrecto» y «sin solicitud de modificación»); restaurado |

## Pendientes

- La prueba de navegador no ejercita `ClientDetailPage` ni `PriceCenterView` (solo la guarda estática); sus confirmaciones se verificaron por compilación y código.
- Layout móvil preexistente: a 390 px la barra lateral (230 px) deja ~160 px al contenido y, p. ej., el título de `TaskCard` queda con ancho 0. No se corrigió (fuera del alcance).
- Suite del backend no ejecutada (sin cambios de backend). Sin verificar en Safari real de iPhone/iPad. Sin merge ni despliegue.
