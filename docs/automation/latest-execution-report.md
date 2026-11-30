# Latest execution report — `#mobIOSBtn` usa `installAction` (PR #141)

- **SHA de partida:** 8a4d695 (rama `claude/gos-operations-cargo-evidence-integration`). Sin merge ni despliegue.
- **Entorno:** Node v24 (runner), Chromium del sistema en modo headless.
- **Archivos modificados:** `index.html`, `tests/pwa-browser.test.mjs`, este informe. `glv-connect/`, KYC y `registro-clientes.html` sin cambios.

## Cambios
- `index.html`: el botón móvil `#mobIOSBtn` ya no llama a `openGuide('ios')` directamente. Tras `closeMobMenu()` invoca `installAction()`: con `beforeinstallprompt` pendiente llama a `prompt()` (solo por clic); sin evento muestra la guía Safari no bloqueante (`isIOS` => modo `ios`).
- `tests/pwa-browser.test.mjs`: nuevo caso **P4b** (perfil iPhone + `beforeinstallprompt` sintético): al pulsar `#mobIOSBtn`, `prompt()` se llama exactamente una vez y la guía no aparece. Los casos P4 (Safari sin evento: iPhone, iPad 820 px, iPadOS escritorio) se conservan.
- Comprobado que P4b falla sin el arreglo ("prompt() not called once from #mobIOSBtn", 10/11) y pasa con él.

## Resultados reales
| Comando | Resultado |
|---|---|
| `npm run test:pwa` | **PASS** (2 pruebas, 0 fallos) |
| `node tests/pwa-browser.test.mjs` | **11/11 PASS** |

## Alcance de la emulación
- **Verificado solo en emulación:** Chromium headless con UA de iPhone/iPad/iPadOS, métricas y `maxTouchPoints` sobrescritos; `beforeinstallprompt` sintético con `prompt()` simulado; standalone simulado vía `matchMedia`.
- **Sin verificar:** Safari/WebKit real. Nota: Safari en iOS no suele disparar `beforeinstallprompt`; el caso P4b comprueba la lógica de despacho, no un comportamiento real de Safari. Tampoco se verificó el diálogo nativo real de instalación.
- No se reejecutaron las pruebas de backend de Logística (no se tocó `glv-connect/`; Node 24 no compila `better-sqlite3`). Workflows no modificados.
- `tests/pwa-browser.test.mjs` sigue sin enlazarse a `npm run test:pwa` (requiere Chromium).
