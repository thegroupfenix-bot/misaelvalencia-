# Latest execution report — corrección de los 4 escenarios PWA (PR #141)

- **SHA de partida:** ac2addd (rama `claude/gos-operations-cargo-evidence-integration`). Sin merge ni despliegue.
- **Entorno:** Node v24 (runner), Chromium del sistema en modo headless.
- **Archivos modificados:** `index.html`, `tests/pwa-browser.test.mjs`, este informe. `glv-connect/` (Logística) y KYC (`registro-clientes.html`, `assets/js/glv-forms.js`) sin cambios.

## Cambios en `index.html`
- Botón `#pwa-install-nav-btn` visible en escritorio (>768 px) siempre que la PWA no esté instalada, con o sin `beforeinstallprompt`.
- Botón dentro del menú móvil (`#mob-pwa-slot`): `#mobInstallBtn`, o `#mobIOSBtn` en iOS/iPadOS.
- Al pulsar: si existe el evento se llama a `prompt()` (solo por clic); si no, se muestra una guía breve.
- La guía (`#iosGuideBackdrop`, id conservado por compatibilidad) pasó de modal con fondo `position: fixed; inset: 0` a una tarjeta no bloqueante en la esquina inferior (sin fondo, sin `aria-modal`, sin bloqueo de scroll), cerrable con ✕ o Escape. Modo `ios` (pasos de Safari) o `generic`.
- `isIOS` ahora detecta iPadOS con UA de escritorio (`Macintosh` + `maxTouchPoints > 1`); iPad de 820 px accede por el botón del navbar.
- En modo instalado (standalone / `navigator.standalone`) todos los controles se ocultan.

## Cambios en `tests/pwa-browser.test.mjs`
- P4: la entrada es `#mobIOSBtn` si el menú móvil existe, o el botón del navbar en anchos >768 px (iPad 820 px, iPadOS escritorio); además comprueba que la guía se cierra.
- Corregido el override de `matchMedia` para standalone (`Object.assign` sobre un getter lanzaba excepción y rompía el script; ahora usa `Proxy`). Antes P5 pasaba solo porque el botón estaba oculto por defecto.

## Resultados reales
| Comando | Resultado |
|---|---|
| `npm run test:pwa` | **PASS** (2 pruebas, 0 fallos) |
| `node tests/pwa-browser.test.mjs` | **10/10 PASS** |

Escenarios: P1 escritorio + prompt nativo; P2 menú móvil + prompt nativo; P3 sin `beforeinstallprompt` con guía; P4 iPhone, iPad 820 px, iPadOS escritorio; P5 instalado; P6 sin overlay en `/` y en `/registro-clientes.html` (escritorio y móvil); P7 `registro-clientes.html` sin UI PWA ni `fixed` + `inset: 0`.

## Emulación vs. Safari real
- **Verificado solo en emulación:** Chromium headless con UA, métricas y `maxTouchPoints` sobrescritos, `beforeinstallprompt` sintético y standalone simulado vía `matchMedia`.
- **Sin verificar:** Safari/WebKit real en iPhone, iPad e iPadOS; el diálogo nativo real de instalación; la detección de iPadOS depende de `maxTouchPoints` real del dispositivo.
- No se reejecutaron las pruebas de backend de Logística (no se tocó `glv-connect/`; Node 24 no compila `better-sqlite3`). Workflows no modificados.
- `tests/pwa-browser.test.mjs` no está enlazado a `npm run test:pwa` (no se solicitó; requiere Chromium).
