# Latest execution report — bloqueo PWA del PR #141

- **SHA de partida:** a3371fb (rama `claude/gos-operations-cargo-evidence-integration`); referencia `origin/main` fe554dd. Sin merge ni reescritura de historial.
- **Entorno:** Node v24.22.3 (runner), Chromium del sistema (headless).
- **Recuperado desde `main` (copia literal, `git checkout origin/main -- …`):** `index.html`, `manifest.webmanifest`, `sw.js`, `.htaccess`, `PWA_INSTALL_GUIDE.md`, `assets/icons/*`, `tests/pwa-security.test.mjs`, `tests/deploy-htaccess.test.mjs`, `package.json` (script `test:pwa`), `.cpanel.yml` (lo exige `deploy-htaccess.test.mjs`), `.github/AI_AUTOMATION_PROTOCOL.md`.
- **Conservado:** toda la integración de Logística/Buques/Carga/Evidencia (`glv-connect/` sin cambios).
- **No recuperado a propósito:** `.github/workflows/*` (restricción de permisos), `assets/js/glv-forms.js` (cambio de verificación KYC fuera de alcance).
- **Añadido:** `tests/pwa-browser.test.mjs` (regresión de navegador vía CDP, sin dependencias nuevas; no se enlazó a `test:pwa` porque hoy falla).

## Resultados
| Comando | Resultado |
|---|---|
| `npm run test:pwa` | **PASS** (2 archivos, 0 fallos) |
| `node tests/pwa-browser.test.mjs` | **6/10 PASS, 4 FAIL** (ver abajo) |

Navegador, PASS: botón de escritorio visible + `prompt()` solo tras clic con `beforeinstallprompt`; botón dentro del menú móvil con prompt nativo; instrucciones iOS en iPhone alcanzables; controles ocultos en modo instalado (escritorio y móvil, simulado con override de `matchMedia`); sin overlay PWA a pantalla completa al cargar `index.html` y `registro-clientes.html`; `registro-clientes.html` sin UI PWA ni `position: fixed` + `inset: 0`.

## Fallos reales (también presentes en `main`; no se modificó `index.html` por quedar fuera del alcance «recuperar la implementación vigente»)
1. **P3** Sin `beforeinstallprompt` no hay control ni guía breve en escritorio (el botón queda `display:none`).
2. **P4 iPhone** La guía iOS es `.ios-guide-backdrop` (`position: fixed; inset: 0`, fondo oscuro): modal bloqueante, contra el protocolo.
3. **P4 iPad** (UA iPad, 820 px) y **iPadOS de escritorio** (UA Macintosh + `maxTouchPoints`): no hay entrada de instrucciones; el menú móvil no existe a ese ancho y `isIOS` no detecta iPadOS de escritorio.

## Sin verificar
- Safari/WebKit real y diálogo nativo real de instalación (Chromium emulado; el evento es sintético).
- Pruebas de backend/frontend de Logística no se reejecutaron (no se tocó `glv-connect/`; Node 24 no compila better-sqlite3).
- Workflows de GitHub no modificados ni ejecutados.

## Siguiente paso sugerido
Corregir en `main` (o en este PR si se autoriza) los puntos 1–3 y enlazar `tests/pwa-browser.test.mjs` a `test:pwa`.

---

# Latest execution report — revisión acotada LIVE_ANIMALS (PR #141)

- **SHA base revisado:** 4984a6032f26441f39b2a437e26c804416a9eb32 (rama `claude/gos-operations-cargo-evidence-integration`)
- **Nota:** `.github/AI_AUTOMATION_PROTOCOL.md` no existe en este checkout; no se pudo leer.
- **Entorno:** Node v20.20.2 (versión de CI en `validate-pr.yml`/`build-frontend.yml`), better-sqlite3 9.6.0 recompilado. Node 24 (default del runner) no compila better-sqlite3.

## Archivos revisados
`backend/db/database.js` (logistics_ops, product_master, pc_breeds, cargo_types, observation_zones), `backend/routes/{operations-logistics,vessel-charter,cargo-intelligence,visual-evidence}.js`, `frontend/src/App.jsx`, `frontend/src/components/{OperationsLogistics,VesselCharter,CargoIntelligence,VisualEvidence}.jsx`, tests de operaciones/buques/carga/evidencia/integración.

## Flujo LIVE_ANIMALS existente
- `product_master`: CATTLE/SHEEP/GOAT → LIVE_ANIMALS; `pc_breeds` (especie/raza/peso); documentos SCO/FCO/SPA con `headcount`/`avg_weight`.
- `logistics_ops`: product_code/name, quantity+unit, origen, destino, incoterm. Sin campos específicos de animales (se modela con `product_code` libre + `quantity` + `unit`).
- Cuarentena: solo como `zone_type='QUARANTINE'` en `observation_zones` (Evidencia); conteo con diferencia crea discrepancia + incidente + tarea.
- Embarque: hitos/viaje/contenedores en operaciones; fixtures en Buques (`operation_id`); `cargo_types` solo packaged/bulk (sin animales).
- Documentación sanitaria: no existe campo/tabla dedicada (solo texto en notas de Price Center). No se inventó ninguna obligación legal.

## Defectos demostrados y corregidos
1. Sidebar con dos entradas "Operaciones" (`operations` y `operations-logistics`) → la segunda ahora es "Logística".
2. Buques y Carga visibles a CLIENT/SUPPLIER aunque el backend les niega acceso (el PR indica nav solo interna) → ocultas con `!isExternal`.
3. `OperationsLogistics.jsx`: SUPPLIER recibía pestañas de personal (Panel/Proveedores) → ahora usa la vista "Mis Operaciones" como CLIENT.
4. Unidad "cabezas" ausente en el alta de operación (la cantidad de animales no era expresable) → añadida a `UNITS`.

## Pruebas (Node 20, ejecución por archivo con `node <archivo>`)
cargo-intelligence 20/20, commercial-engine 49/49, commercial-workspace 19/19, integration-cross-module 18/18, kyc-glv-atomic 37/37, **live-animals-flow 8/8 (nuevo)**, operations-logistics 21/21, phase0 17/17, startup-security 27/27, validation-preprod 41/41, vessel-charter 34/34, visual-evidence 25/25. 0 fallos.
- `node --test tests/` falló con "Unable to deserialize cloned data" (incompatibilidad del runner/entorno con el node temporal vía npx), no por las pruebas; por eso se ejecutó por archivo.
- Build frontend (`npm run build`): OK, 8.96 s; solo el warning de chunk >500 kB ya conocido.
- `test:pwa`: **no existe** en ningún package.json; no ejecutado.
- Las pruebas nuevas cubren: especie/cantidad/unidad/origen/destino, zona QUARANTINE, evidencia ligada, conteo→discrepancia→incidente, aislamiento CLIENT y SUPPLIER, evidencia INTERNAL, AI providers deshabilitados, ocultar costos/márgenes a LOGISTICS (CFO sí ve), y regresión estática de la navegación.

## Ruta de acceso en la interfaz
Sidebar → **Logística** (Panel → Operaciones → Nueva operación: producto, código SHEEP/CATTLE/GOAT, cantidad, unidad "cabezas", origen/destino); **Evidencia** (zona QUARANTINE, conteo); **Buques** (fixture vinculado). CLIENT/SUPPLIER: solo Logística → "Mis Operaciones" y Evidencia visible.

## Brechas funcionales priorizadas (siguiente entrega)
1. Campos estructurados LIVE_ANIMALS en `logistics_ops` (especie, raza, peso promedio/total) con validación, en vez de texto libre.
2. Registro de documentación sanitaria/cuarentena por operación (estado y fechas), definido por el área responsable; hoy no existe.
3. `cargo_types`/cálculo de carga sin categoría de animales vivos (espacio/densidad) — requiere criterio técnico del negocio.
4. Enlace directo desde el detalle de operación a zonas/evidencia/conteos y fixtures (hoy solo por número de operación).
5. Pre-poblar la operación desde SCO/FCO/SPA (headcount/avg_weight ya existen en `documents`).
6. Code-splitting del bundle (>500 kB) y script `test:pwa` inexistente.
