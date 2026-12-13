# Ejecución: Centro de Precios — la ficha de producto deja de ser capa de pantalla completa

Base: `94e38dd` más el cambio de esta entrega (el commit que lo contiene lo sigue en la rama). Node 24, Chromium del sistema, `playwright-core` fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`).

## Hallazgo

En `94e38dd` el contenedor exterior de la ficha ya era `PANEL_EN_LINEA`, pero `PriceCenterView.jsx` pasaba `isModal` a `ProductModal`, y este aplicaba `position: fixed; inset: 0; background: rgba(0,0,0,.6); z-index: 1200`. La capa persistía. La guarda estática no lo veía porque el estilo era condicional (`position: isModal ? "fixed" : ...`).

## Cambio

- `glv-connect/frontend/src/components/PriceCenterView.jsx`: `ProductModal` ya no recibe `isModal` y siempre se pinta en el flujo de la página (`position: relative`, sin fondo oscuro, sin `maxHeight: 92vh`/scroll interno). El botón de cierre ahora aparece siempre (antes solo con `isModal`), con `aria-label="Cerrar ficha del producto"` y `data-cerrar-detalle`. Se conservan: acciones de administrador (Editar, Duplicar, Historial, Archivar, solo `SUPER_ADMIN`/`CORPORATE_ADMIN`), aviso «SOLO REFERENCIA» y el botón «Copiar precios de referencia al portapapeles» (cuando hay `onSelectReference`).
- `tests/price-center-ficha-sin-capa-browser.test.mjs` (nuevo, encadenado en `test:pwa-browser`): en Chromium a 1440 y 390 px, con `SUPER_ADMIN` y `AGENTE`, abre una ficha desde la lista y mide estilos calculados en la ficha y en todos sus elementos internos (ni `position:fixed`, ni `top/left:0` fijos, ni `dialog`/`aria-modal`, ni capa ≥85 % del viewport), comprueba cierre accesible, aviso de referencia, acciones según rol, y cierra para volver a la lista. Guarda estática ampliada: rechaza `position` y `inset` también dentro de expresiones condicionales.
- `package.json`: se añade la prueba a `test:pwa-browser`.

## Comandos y resultados

| Comando | Resultado |
|---|---|
| `VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | construye |
| `npm run test:pwa` | 2 pasan, 0 fallan; «All PWA security tests passed» |
| `npm run test:pwa-browser` (incluye `registro-clientes-pwa-browser.test.mjs` y la prueba nueva) | exit 0; 211 PASS, 0 FAIL |
| `node tests/price-center-ficha-sin-capa-browser.test.mjs` | todo OK (4 combinaciones de viewport × rol + guarda estática) |
| Sabotaje: `PriceCenterView.jsx` de `94e38dd` + prueba nueva | 6 FAIL (capa detectada, cierre no accesible, guarda estática) |

## Pendientes

- La copia de precios de referencia se conserva en el código, pero la prueba de navegador no la ejercita (se llama sin `onSelectReference` desde la vista del módulo); solo se verifica el aviso «SOLO REFERENCIA».
- `AdminProductModal` y `PriceHistoryModal` ya eran secciones en la página; no se probaron en navegador aquí.
- Suite del backend no ejecutada (sin cambios de backend). Sin verificar en Safari real de iPhone/iPad. Sin merge ni despliegue.
