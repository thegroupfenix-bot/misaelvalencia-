# Ejecución: falso positivo de GOS-390 en la prueba de confirmación en línea de Comercial

Base: `01d6d8f` más el cambio de esta entrega (el commit que lo contiene lo sigue en la rama). Node 24, Chromium del sistema, `playwright-core` fuera del repo (`/tmp/pw`, vía `PLAYWRIGHT_CORE`; `CHROME_PATH=/usr/bin/chromium`).

## Hallazgo

En `tests/comercial-confirmacion-en-linea-browser.test.mjs`, el caso «tabla desplazada» tenía una rama «no aplica» que imprimía `PASS` sin abrir la confirmación si faltaba `.gos-tabla-ancha` o si la tabla cabía a 390 px. La prueba podía pasar sin medir nada.

## Cambio (solo la prueba; la interfaz no cambia)

- El contenedor se localiza con `.gos-tabla-ancha` que contiene la fila `COT-FICT-0007`, y su existencia se exige siempre (escritorio y móvil). Si falta, la prueba falla.
- El dato ficticio `product_code` se alargó para garantizar el desbordamiento a 390 px (medido: `scrollWidth` 853 sobre `clientWidth` menor).
- En móvil el desbordamiento es obligatorio. Se desplaza la tabla, se exige `scrollLeft > 0`, se abre Aprobar/Rechazar con el botón de esa fila y se comprueba que: la tabla sigue desplazada, `main.scrollLeft === 0`, el documento no se desplaza, `assertInFlow` pasa y no hubo envíos.
- Única omisión permitida: la tabla cabe en escritorio. Se imprime `SKIP`, se guarda aparte y no cuenta como PASS. Al final se exige 2 casos desplazados en móvil y 4 entre ejecutados y omitidos.

## Comandos y resultados

| Comando | Resultado |
|---|---|
| `VITE_API_URL= npx vite build --outDir /tmp/glv-dist` | construye |
| `node tests/comercial-confirmacion-en-linea-browser.test.mjs` | exit 0: 8 escenarios + 2 con tabla desplazada (móvil: tabla en 577 px de 853, `main.scrollLeft=0`) + 2 omitidos |
| Sabotaje temporal: quitar `className="gos-tabla-ancha"` de la cola de aprobaciones (`CommercialWorkspace.jsx`), recompilar en `/tmp/glv-dist-sab` | la prueba falla: «falta .gos-tabla-ancha con la fila COT-FICT-0007» (exit 1). Fuente restaurado; el diff no lo contiene |
| `npm run test:pwa` | 2 pasan, 0 fallan |
| `npm run test:pwa-browser` (incluye `registro-clientes.html`) | exit 0, «Todo OK»; 340 líneas PASS |

## Omisiones y pendientes

- `escritorio · tabla desplazada · approve` y `reject`: **omitidos (SKIP), no PASS**; a 1280 px la tabla cabe (936 ≤ 936).
- El sabotaje falló en el primer caso, el de escritorio (la comprobación de existencia corre antes que la de móvil), no en el móvil; la comprobación móvil queda cubierta por la misma exigencia de existencia y por el desbordamiento obligatorio.
- `test:pwa-browser` no encadena `comercial-confirmacion-en-linea-browser.test.mjs`; se ejecutó aparte (`test:comercial-browser`).
- Suite del backend no ejecutada (sin cambios de backend). Sin verificar en Safari real de iPhone/iPad. Sin merge ni despliegue.
