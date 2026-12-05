# Entrega a GOS de los formularios públicos tras el PR 181 (PR 180)

- Fecha: 5 de diciembre de 2026. Rama: `claude/gos-verificacion-operativa`. Comparado primero con `origin/main` = `b4f5f53` (PR 181 integrado); la rama se fusionó con main sin conflictos. SHA de la fusión previa a esta corrección: `98749d9f8aed82b62c1055d0bdc236e3c40e2dd1` (el SHA del commit de esta ejecución figura en el historial de la rama).
- Instrucción: comentario del propietario con marcador `glv-ai-execution` (id 7439372122), verificado en el cuerpo original vía API.
- Entorno: runner de GitHub Actions, Node 22.23.5, GOS real sobre SQLite `:memory:`, correo simulado, datos ficticios `.invalid`. Sin acceso a Railway, Gmail, Apps Script, hoja ni Mailpit: **no se pudo rastrear ningún envío real**.

## Causa (comprobada en código y reproducida)
1. **Colisión de esquemas.** PR 181 añadió en `db/database.js` una tabla `quote_leads` (columnas `form_type`, `estado`, sin `retry_id`) y `routes/quotes.js` (GOS) crea otra `quote_leads` con `retry_id`, `lead_status`, asignación y aviso. `CREATE TABLE IF NOT EXISTS` no cambia la existente, y `routes/quotes.js` falla al crear su índice: **`SqliteError: no such column: lead_status`**, que es exactamente el fallo de *GOS release verification* del PR 181 (run 47475516280, excepción no capturada en todas las pruebas del backend). Con esa base, `/quotes/intake`, `/quotes/leads` y la asignación no pueden funcionar, y el arranque del servidor cae.
2. **Ruta directa fuera de GOS.** `/cotizacion/request` guardaba cotizaciones y proveedores en esa tabla antigua (los proveedores con código `GLV-PRV` en `quote_leads`, nunca en `supplier_applications`) y enviaba el correo. Por eso el visitante y el equipo recibían correos con código sin que apareciera nada en GOS.
3. **Vista.** `api.js` apuntaba `getQuoteLeads` a `/cotizacion/leads` (otro formato: `{ok, leads}`; `QuoteLeadsPanel` espera un arreglo) y no había lectura de proveedores.
4. `mailStatus: "SENT"` se devolvía sin haber enviado nada.

Clasificación: **no es fallo de guardado de los datos de origen** (la ruta directa sí escribió la fila de PR 181, y esa fila se conserva), **ni de permisos**: es un fallo de esquema/destino (entrega a la tabla equivocada) y de vista. Para alta de cliente, la ruta `/registration/request-code` → `/verify-code` crea el cliente solo tras verificar el código; un código recibido y no verificado no genera registro. Esto no puede confirmarse para el alta real sin acceso (ver bloqueos).

## Corrección
- `db/legacyPr181.js` + `db/database.js`: si existe `quote_leads` con el esquema de PR 181, se aparta a `quote_leads_pr181_legacy` (sin borrar datos) antes de que GOS cree el suyo.
- `routes/quotes.js`, `routes/suppliers.js`: la lógica de recepción se extrae a `receiveQuote`/`receiveSupplier` (mismo comportamiento y contrato del puente; compartida con la ruta directa).
- `utils/formIntake.js` + `routes/quotation.js`: `/cotizacion/request` arma el mismo cuerpo que Code.gs y escribe en `quote_leads` (GOS) o `supplier_applications`. Idempotente por `retry_id`; mismo `retry_id` con otro contenido → 409. Códigos nuevos desde la franja `>= 100000` para no chocar con la numeración de Apps Script. Correo solo en la primera recepción; `mailStatus` ahora es `QUEUED`/`NOT_CONFIGURED`/`ALREADY_SENT`. Se eliminaron las rutas paralelas `/cotizacion/leads`.
- Reconciliación (`reconcileLegacy`): al arrancar, y manualmente con `node scripts/reconcile-pr181.js`, se importan los originales con su código y hora de recepción, `retry_id` determinista, sin agente y **sin correos**; repetir no duplica. Imprime solo códigos y contadores.
- `cotizacion.html`, `registro-proveedores.html`: `retry_id` estable por contenido (doble clic o reintento = mismo registro). Sin cambios de diseño, PWA ni controles de instalación.
- `glv-connect/frontend/src/api.js`: `getQuoteLeads` vuelve a `/quotes/leads`; se añade `getSupplierApplications`.
- `/health` incluye `commit` (SHA de Railway, dato público) para comprobar qué código atiende los formularios.
- `tests/e2e/staging-bridge-rehearsal.mjs`: ahora también una solicitud de proveedor y su reintento.
- `tests/cotizacion.test.js` se sustituye por `tests/form-delivery-pr181.test.js`.

## Evidencia por formulario (local, GOS real, correo simulado)
| Formulario | Resultado |
|---|---|
| Cotización | `GLV-COT-2026-1xxxxx`: 1 fila en `quote_leads`, visible en `/quotes/leads` como `UNASSIGNED`; reintento con el mismo `retry_id` devuelve el mismo código (`duplicate`); otro contenido → 409 |
| Cotización, asignación manual | `agent_notify_state=ACCEPTED`, 1 aviso al agente; repetir la asignación no reenvía |
| Proveedor | `GLV-PRV-2026-1xxxxx`: 1 fila en `supplier_applications` (`PENDING_REVIEW`), visible en `/suppliers/applications`; 0 en `quote_leads` |
| Alta de cliente | código emitido → verificación → 1 cliente; visible en `/clients/leads`; el código no se reutiliza |
| Caso de referencia `GLV-COT-2026-000006` (sembrado ficticio con esquema PR 181) | tras reconciliar: 1 lead con su código y hora originales (`2026-12-05 03:00:00`), 3 ejecuciones seguidas sin duplicados y 0 correos |

## Resultados de pruebas
| Comando | Resultado |
|---|---|
| Antes de corregir: `node tests/quotes-intake.test.js` | `UNCAUGHT EXCEPTION: no such column: lead_status` (reproduce el fallo de GOS release verification) |
| `for t in tests/*.test.js; do node $t; done` (backend, como en CI, Node 22) | 27/27 archivos con `# fail 0` y sin excepciones (incluye `form-delivery-pr181` 6/6, `quotes-*`, `suppliers-intake`, `registro-clientes-e2e`, `gos-bridge`, `gos-gateway-e2e`) |
| `node --test tests/glv-forms.test.cjs` | 41/41 |
| `node --test tests/gos-bridge-gateway.test.mjs tests/pwa-security.test.mjs tests/deploy-htaccess.test.mjs` | aprobados |
| `npm run test:pwa` | 2/2 |
| `node tests/pwa-install-behavior.test.mjs` | **falla** (`desktop appinstalled: installed message`); falla igual sin los cambios de esta ejecución, proviene de main (PR 181) y no forma parte de `test:pwa` ni de CI. No se modificó |
| `test:pwa-browser`, `test:forms-browser` | no ejecutados: no hay Playwright en el runner. Los cambios en HTML se limitan al `retry_id` en el script de envío |
| Frontend build (`npm run build`) | no ejecutado localmente; el cambio en `api.js` solo reapunta una ruta y añade un método |

## Bloqueos y accesos que faltan
1. **Rastreo de los tres envíos reales** (alta, proveedor, `GLV-COT-2026-000006` y los demás): sin acceso. Se necesita (a) Railway: logs del servicio web y `GET /health` (SHA `commit` y hora), (b) lectura de la base de producción o ejecutar `node scripts/reconcile-pr181.js` con copia previa, (c) Gmail/Apps Script: hoja "Registro de envíos" y estado GOS (`CONFIG_MISSING`/`PENDING`/`SENT`/`REJECTED`) de cada código, (d) la hora de cada envío. Sin ello no se puede afirmar qué ruta (directa o respaldo) atendió cada uno ni si el alta llegó a verificarse.
2. **Recuperación de registros reales:** requiere desplegar esta rama (no se desplegó). Al arrancar con la base de producción, `quote_leads_pr181_legacy` + reconciliación recuperan lo guardado por la ruta directa. Lo que solo exista en la hoja de Apps Script (respaldo) se recupera con `retryPendingGOS`/`backfill*` del PR 179, tras autorizar el puente. El alta de cliente no verificada no existe en GOS; el visitante debe repetir la verificación.
3. **Staging (Railway GLV GOS Staging, Mailpit, Apps Script aislado):** sin credenciales. Ver `services/glv-forms/STAGING_CONFIG.md`; ejecutar `tests/e2e/staging-bridge-rehearsal.mjs`.
4. **Datos antiguos con PII sin cifrar:** `quote_leads_pr181_legacy` conserva `campos_json` en claro. Tras verificar la reconciliación, el propietario debe decidir su purga (no se borra automáticamente).
5. Residual: si el respaldo Apps Script y la ruta antigua emitieron el mismo código con otro contenido, la entrega de Apps Script responde 409 (`REJECTED`, visible); la reconciliación lo lista en `conflict`.
6. No hay panel de proveedores en el frontend; solo existe el endpoint `/suppliers/applications` (se añadió el método de API). Pendiente de producto.

No se hizo merge, despliegue ni cambios de webhooks o protecciones; no se registraron claves ni datos reales.

---

# Historial: validación operativa GOS posterior al PR 179 (ejecución anterior)

## Cambios
- `services/gos-bridge-gateway/` (server.js, Dockerfile, README): gateway HTTPS mínimo para staging. Solo `POST /quotes/intake`, `/clients/kyc`, `/suppliers/intake` y `GET /health`; el resto da 404 sin llegar a GOS. Exige `X-GLV-Bridge-Key` ≥ 32, JSON y cuerpo ≤ 256 KB. No guarda claves.
- `glv-connect/backend/tests/gos-gateway-e2e.test.js`: ensayo con HTTP real (Code.gs → gateway → GOS real).
- `tests/gos-bridge-gateway.test.mjs`: pruebas del gateway.
- `tests/e2e/staging-bridge-rehearsal.mjs`: ensayo remoto controlado (1 cotización ficticia + 1 reintento); rechaza hosts de producción.
- `services/glv-forms/STAGING_CONFIG.md`: configuración reproducible de Apps Script y Railway.
- `glv-connect/backend/tests/gos-bridge.test.js`: corregida la prueba 1, desactualizada tras el PR 179: sin puente aprobado no hay llamada, pero la fila queda `CONFIG_MISSING` y se registra `BRIDGE_NOT_ENABLED`/`BRIDGE_SECRET_MISSING`. El código de producción no cambió.

## Resultados
| Comando | Resultado |
|---|---|
| `node tests/gos-gateway-e2e.test.js` (backend) | 1/1 aprobado |
| `for t in tests/*.test.js; do node $t; done` (backend, como en CI; incluye quotes-e2e, registro-clientes-e2e con 300 recorridos, gos-bridge) | todos aprobados |
| `node --test tests/glv-forms.test.cjs tests/gos-bridge-gateway.test.mjs` | 42/42 |
| `npm run test:pwa` | 2/2 |
| `node tests/e2e/staging-bridge-rehearsal.mjs` sin variables | sale con código 2: BLOQUEADO (sin gateway ni clave de staging) |

## Evidencias del ensayo aislado
- Cotización: `GLV-COT-2026-008101`. Aviso interno primero; puente 503 y reintento idéntico; clave incorrecta → 401; 1 lead (`UNASSIGNED`, sin agente), el reenvío responde 200 `duplicate`; asignación manual → aviso al agente enviado (1).
- Alta: `GLV-CL-2026-008201`. Sin verificar no hay llamada a GOS; código → verificación → GLV único; 3 correos; Leads/KYC: 1 cliente, 1 expediente, 1 tarea tras 3 entregas; lo entregado no se reenvía.
- Gateway: `/clients/leads`, `/quotes/leads`, `/auth/login` y `/` → 404.
- Regresión PWA: `test:pwa` aprobado. No se modificó HTML ni PWA; las pruebas de navegador (`test:pwa-browser`) no se ejecutaron.

## Bloqueos concretos (no resueltos)
1. **Staging Railway:** el runner no tiene credenciales de Railway. Falta (a) desplegar `services/gos-bridge-gateway` como servicio público con `GOS_UPSTREAM_URL` apuntando a `gos-pr179-validacion-privada`, (b) claves nuevas de staging en GOS y en Apps Script. Mailpit real no fue accesible: el correo se simuló.
2. **Apps Script:** sin acceso a la copia aislada; falta la autorización `script.external_request` y las propiedades de `STAGING_CONFIG.md`.
3. **Producción:** no se envió ninguna solicitud. Requiere clave propia, `GLV_GOS_LIVE_APPROVED=YES` y aprobación expresa del propietario. Pendiente.
4. Una vez resueltos 1 y 2: ejecutar `tests/e2e/staging-bridge-rehearsal.mjs` y una solicitud por formulario.

No se hizo merge, despliegue, cambios de webhooks ni de protecciones.

---

# Ejecución: Portal de Clientes GLV

## Alcance añadido

- Al activar un KYC como `ACTIVE_CLIENT`, GOS crea o vincula la cuenta `CLIENT`.
- El usuario de acceso es el código GLV del cliente.
- El correo recibe un enlace de un solo uso, válido por una hora, para definir su contraseña.
- El portal permite actualizar correo, teléfono, WhatsApp y dirección.
- El portal exige un certificado comercial antes de enviar una solicitud de cambio de razón social.
- Las solicitudes quedan con estado `PENDING`, documento asociado y auditoría.

## Verificación requerida antes de integrar

1. Ejecutar `cd glv-connect/backend && npm test`.
2. Configurar en Railway `JWT_SECRET`, `PII_ENCRYPTION_KEY`, SMTP, `CLIENT_ORIGIN` y `ALLOWED_ORIGINS`.
3. Activar un cliente de prueba desde GOS Leads/KYC.
4. Confirmar que recibe el correo de activación, define contraseña y entra con su código GLV.
5. Confirmar que actualiza datos de contacto y que la solicitud de razón social adjunta el certificado.
6. Validar que la cuenta CLIENT no muestra los módulos operativos internos.

## Resultado de esta ejecución

Validación automática aprobada el 21 de noviembre de 2026. Website validation, GLV forms validation y GOS release verification finalizaron correctamente. No se hizo merge ni despliegue.

# Recuperación de altas públicas hacia GOS

## Estado

PR 167 creado el 21 de noviembre de 2026 para recuperar el ingreso de clientes públicos a GOS Leads y KYC.

El formulario público conserva su flujo actual con Apps Script durante esta etapa. El PR incorpora la ruta de GOS que registra y controla cada alta verificada.

## Cambios incluidos

- POST /registration/request-code crea un código temporal enviado por correo.
- POST /registration/verify-code crea un cliente en GOS con estado UNASSIGNED y PRE_REGISTRATION.
- Cada alta crea un expediente en kyc_submissions, una entrada en audit_log y una tarea de revisión para Compliance.
- POST /registration/resend-code conserva el código vigente si el correo falla y evita duplicados por reenvío concurrente.
- Los códigos GLV se generan en el servidor y los datos pendientes se cifran cuando existe PII_ENCRYPTION_KEY.

## Pruebas requeridas antes de integrar

- cd glv-connect/backend && npm test
- Confirmar REGISTRATION_CODE_SECRET, SMTP y los dominios públicos de GLV en ALLOWED_ORIGINS.
- Validar una alta ficticia completa con correo controlado.
- Conectar el formulario público al endpoint de GOS mediante un cambio posterior y verificar que cada alta aparezca una vez en Leads y KYC.

## Registro anterior

# Evidencia de ejecución automática

## PR 166, protección del registro KYC

- Rama: `fix/glv-forms-csp`.
- Producción, 21 de noviembre de 2026: dos registros controlados completaron el flujo KYC. Cada uno mostró un código único GLV y entregó el correo de confirmación.
- Tiempo observado de validación: aproximadamente 15 segundos.
- No se hizo merge ni despliegue desde esta ejecución.

## Control preventivo incorporado

1. `.cpanel.yml` ya no renombra `htaccess` como `.htaccess`.
2. El despliegue conserva el archivo `.htaccess` versionado, que contiene los dos orígenes requeridos por Apps Script en `connect-src`.
3. `tests/deploy-htaccess.test.mjs` falla si un cambio futuro toca `htaccess` sin punto durante el despliegue o si omite los dos orígenes de Apps Script.
4. `npm run test:pwa` ejecuta esa protección junto con la prueba PWA existente.

## Verificación pendiente de CI

- Ejecutar `npm run test:pwa` y las validaciones del sitio sobre el SHA final de esta rama.
- Revisar el diff, los checks y realizar una prueba controlada adicional antes de aprobar merge.
- No modificar Apps Script, Railway, registros de clientes ni la CSP validada sin una prueba de regresión KYC.

---

# Historial anterior

## Estado

Ejecución completada para el PR #163 (rama `fix/gos-audit-screen-white-page`). Sin merge ni despliegue.

- SHA base de la revisión: `44d3bb0d826054a520e9845c84f4849ae7f6f3e2` (el SHA del commit de esta ejecución es el commit siguiente de la rama).
- Instrucción atendida: comentario del propietario en el PR #163 (revisión, prueba automatizada, informe).

## Hallazgos de la revisión

1. `GET /audit` devuelve `{ rows, total, limit, offset }` (`glv-connect/backend/routes/audit.js`). `AuditLog` ahora lee `rows` y acepta listas antiguas: **confirmado**.
2. Respuesta inválida o fallo de red: la vista muestra `role="alert"` con botón «Reintentar»; no lanza excepción de render: **confirmado**.
3. Mejora añadida: la lógica se extrajo a `glv-connect/frontend/src/utils/auditResponse.js` (`normalizeAuditResponse`, `loadAuditState`) para poder probarla sin navegador.
4. Flujo inicio de sesión → dashboard → auditoría (revisión de código):
   - `AuthProvider.login` guarda `user`; `Portal` abre `dashboard` por defecto.
   - **Riesgo encontrado y corregido:** `Dashboard` hacía `docs.filter(...)` sobre lo que devolviera `/documents`, `/operations` o `/tasks`; una respuesta no-lista dejaba la app en blanco. Ahora cada respuesta se valida con `Array.isArray` y cae a `[]`.
   - `AuditLog` solo se monta con `hasAuditAccess`; el backend exige nivel ≥ 55 (`requireLevel(55)`).
   - **Pendiente (no cambiado):** no existe un `ErrorBoundary` global en `Portal`; un error de render en otra vista sigue pudiendo dejar la pantalla en blanco. Se recomienda como acción correctiva separada.

## Archivos modificados

- `glv-connect/frontend/src/App.jsx` (AuditLog usa `loadAuditState`; Dashboard valida listas)
- `glv-connect/frontend/src/utils/auditResponse.js` (nuevo)
- `glv-connect/backend/tests/audit-shape.test.js` (nuevo: contrato de `GET /audit`, requiere supertest y SQLite)
- `glv-connect/backend/tests/audit-view-recovery.test.js` (nuevo: normalización, error y reintento; sin BD)
- `docs/automation/latest-execution-report.md`

## Comandos y resultados

| Comando | Resultado |
|---|---|
| `cd glv-connect/frontend && npm ci && npm run build` | Correcto (solo aviso de tamaño de chunk) |
| `cd glv-connect/backend && node --test tests/audit-view-recovery.test.js` (Node 24) | 13/13 correctas |
| `cd glv-connect/backend && node --test tests/audit-shape.test.js` (Node 22.23.5) | 2/2 correctas |
| `npm run test:pwa` (raíz) | 1/1 correcta |
| `cd glv-connect/backend && npm test` (Node 22) | Resultado inestable: 6–9 archivos fallan por intermitencia, también sin estos cambios (línea base con los cambios retirados: 9 fallos) |

## Límites de prueba

- No hay prueba de renderizado (DOM/React Testing Library) ni de navegador: el frontend no tiene framework de pruebas. Se prueba la lógica pura que decide qué muestra la vista; el JSX de error/reintento se verificó por lectura y por build.
- `better-sqlite3@9` no compila con Node 24 en este entorno; la prueba de API se ejecutó con Node 22.
- La suite completa del backend es inestable en este entorno (`Unable to deserialize cloned data...` del ejecutor de Node cuando el servidor imprime logs, más fallos previos en otros módulos). No se atribuyen a este PR; no se investigaron.
- No se probó contra el backend desplegado ni con datos reales.

## Estado ISO 9001 / BASC

- **Evidencia:** pruebas automatizadas nuevas y este informe con comandos y resultados. Falta evidencia de prueba manual en un entorno con sesión real.
- **Trazabilidad:** `/audit` expone `ts`, `username`, `action`, `doc_id`, `ip`; la vista ahora muestra total y no oculta fallos. El registro de auditoría sigue limitado a lo que el backend inserta; no se auditó su completitud.
- **Control documental:** cambio acotado a una rama con PR; este informe se versiona en el repositorio. Pendiente aprobación y revisión humana antes del merge.
- **Acciones correctivas:** (1) causa raíz tratada: contrato `{ rows, total }` mal consumido; (2) añadidas validaciones en Dashboard; (3) abierta: `ErrorBoundary` global y estabilizar la suite backend.
- **Responsabilidades:** aprobación del merge y despliegue: propietario del repositorio. Corrección de las acciones abiertas: por asignar por el propietario.
- No se afirma cumplimiento ni certificación ISO 9001/BASC: este informe solo aporta evidencia técnica parcial.



## Portal CLIENT — carga infinita (PR 174, base HEAD b97bacf; producción 623e30d es ancestro, sin diferencias previas en frontend ni auth)

- **Causa:** `ClientPortal.jsx` usaba `Promise.all` (perfil + solicitudes); al fallar cualquiera, `catch` fijaba `error` pero `if(!profile)` seguía mostrando "Cargando…" sin salida ni cierre de sesión. Además `authenticate` usaba `linked_client_id` del JWT (token emitido antes del vínculo ⇒ 403 permanente), y `VITE_API_URL` vacío caía por `||` al host antiguo.
- **Cambios:** `ClientPortal.jsx` (estados loading/success/error/unlinked/expired, timeout 15 s, AbortController, reintento, "Cerrar sesión" siempre visible, fallo parcial de name-change-requests), `api.js` (status en errores, signal), `apiBase.js` nuevo (`""` = mismo origen; ausente = host heredado), `mediaAutoBinding.js`, `middleware/auth.js` (linked_client_id desde BD).
- **Pruebas (Node 22.23.5, datos `example.invalid`):** `client-portal-access` 4/4 (0/4 sin el cambio en auth.js); `registration` 4/4; `kyc-idempotency` 5/5; `kyc-glv-atomic` 37/37; `integration-cross-module` 18/18; `npm run test:pwa` 2/2; `vite build` correcto; `apiBase.test.mjs` 4/4; navegador (Chromium, API simulada con page.route, build same-origin) `portal-browser.test.mjs` 7/7: vinculado + fallo parcial + reintento, no vinculado, inactivo, sesión vencida, 500, red abortada con recuperación sin recargar, aislamiento A/B.
- **No probado:** producción, Railway, DB real, login con credenciales reales, timeout de 15 s en navegador (solo abortos), subida de documentos/contraseña en navegador. No toca el puente KYC ni animales vivos (se difirió). Sin despliegue ni cambios de secretos/DB.
- **Nota:** `portal-browser.test.mjs` requiere `npm i --no-save playwright-core` y no está en CI.


## Instalación PWA sin modal — index.html (PR 174, base dbd2e0e; portal CLIENT conservado)

- **Archivos:** `index.html`, `tests/pwa-security.test.mjs` (E6 ya no exige el modal), `tests/pwa-install-browser.test.mjs` (nuevo), `package.json` (script `test:pwa-browser`). No se tocaron `registro-clientes.html`, portal, KYC ni puente GOS.
- **Cambios:** se eliminó `#iosGuideBackdrop` (fondo fijo `inset:0`). Nueva guía `#pwaGuide`, sección en el flujo de la página (sin `fixed`, sin `aria-modal`), cerrable con ✕ o Escape. Botón de escritorio visible por defecto y botón estático en el menú móvil. Clic: prompt nativo (`beforeinstallprompt` diferido) si existe; sin prompt o tras cancelarlo, guía (iOS: Compartir → Agregar a pantalla de inicio, incluido iPadOS con identificador Macintosh y `maxTouchPoints > 1`; en otros, guía genérica). Botones y guía ocultos en standalone, con `appinstalled` y tras aceptar.
- **Comandos:** `npm run test:pwa` → 2/2 (E6 actualizado). Navegador: `npm i --no-save playwright-core && CHROME_PATH=/usr/bin/chromium npm run test:pwa-browser` → 5/5 en Chromium real (escritorio sin prompt, prompt nativo/cancelar/aceptar, iPhone, iPadOS escritorio vs Mac, standalone y `appinstalled`).
- **No probado:** Safari/iPad/Android reales; el nav a 390 px desborda en el sandbox sin red (el hamburguesa queda fuera de viewport, también en dbd2e0e), por eso la prueba abre el menú con clic programático. El menú móvil `#mobMenuOverlay` sigue siendo un panel de navegación a pantalla completa (no es de instalación; fuera de este alcance). Prueba de navegador no está en CI.

## Menú móvil acotado y acceso a instalación PWA a 320/390 px (PR 174, base 18c7853)

- **Archivos:** `index.html`, `tests/pwa-security.test.mjs`, `tests/pwa-install-browser.test.mjs`. No se tocaron `registro-clientes.html`, portal CLIENT, KYC ni puente GOS.
- **Cambios:** `#mobMenuOverlay` ya no es un overlay: pasa de `position:fixed; inset:0` con fondo `rgba(0,0,0,.5)` y `role="dialog" aria-modal` a un panel desplegable acotado (`top:68px; right:8px; width:min(320px,100vw-16px); max-height` ≈ viewport-80px, `role="navigation"`). Sin fondo bloqueante ni bloqueo de scroll; cierra con toque fuera, segundo toque en la hamburguesa, ✕, Escape o al elegir un enlace. Hamburguesa de 44 px con borde visible, `flex:0 0 auto` y `nav-right` reducible para que no quede fuera del viewport. Botón de escritorio, botón del menú, prompt nativo, guía no bloqueante iOS/iPadOS y ocultación en modo instalado se conservan.
- **Pruebas:** E6 de `pwa-security` exige además que el menú no sea diálogo, no use `inset:0` ni fondo de cobertura y no bloquee el scroll. La prueba de navegador ahora sirve los archivos reales del repositorio (CSS incluido), bloquea el tráfico externo (fuentes no disponibles) y a 320 y 390 px usa toques reales (`tap`, `touchscreen.tap`), sin invocación programática: comprueba hamburguesa dentro del viewport y no tapada, panel acotado, cierre por toque fuera/segundo toque/Escape, botón de instalar dentro del menú y guía iOS.
- **Comandos y resultados (Chromium del sistema, Node 24.x):** `npm run test:pwa` → 2/2. `NODE_PATH=/tmp/pw/node_modules PLAYWRIGHT_CORE=/tmp/pw/node_modules/playwright-core CHROME_PATH=/usr/bin/chromium npm run test:pwa-browser` → 6/6 (playwright-core instalado fuera del repo porque `npm i` en la raíz falla al compilar `better-sqlite3` con Node 24).
- **Límites:** Chromium emulando iPhone/iPad, no Safari ni dispositivos reales. A 320 px `scrollWidth` del documento es 341 (desborde horizontal de otro contenido de la página, ya existente; la barra de navegación sí cabe: hamburguesa en 260–304 px). El panel usa `position:fixed` acotado (no cubre la pantalla). Prueba de navegador no está en CI. Sin merge ni despliegue.

## authenticate fail-closed ante fallo de BD (PR 174, base a5f7717)

- **Archivos:** `glv-connect/backend/middleware/auth.js`, `glv-connect/backend/tests/client-portal-access.test.js`.
- **Cambio:** si la consulta de usuario falla, `authenticate` responde 503 `{"error":"Servicio no disponible. Intente de nuevo."}` (sin detalle interno; el error se registra solo en el servidor) y detiene la solicitud. Antes continuaba con rol y `linked_client_id` del JWT. 401 por token/usuario inactivo no cambia.
- **Prueba nueva:** en `client-portal-access.test.js`, simula el fallo de `db.prepare` sobre `users`, con JWT de CLIENT y con JWT que declara SUPER_ADMIN, en `/client-portal/me`, `/client-portal/name-change-requests` y `/auth/me`: espera 503, cuerpo genérico y que no se ejecute ninguna otra consulta (el controlador no se alcanza); luego confirma que se recupera al volver la BD. Las 4 pruebas de acceso de clientes se conservan sin cambios.
- **Resultados:** `npm run test:pwa` → 2/2. `node --check` de ambos archivos correcto.
- **NO EJECUTADO:** la suite backend `client-portal-access` (5 casos) no se pudo correr en este runner: Node 24.22.3 no compila `better-sqlite3` 9.6.0 (`npm ci` falla en node-gyp) y la descarga de Node 22 fue denegada. La prueba nueva está sin ejecutar; debe correr en CI/Node 22: `cd glv-connect/backend && node --test --experimental-test-isolation=none tests/client-portal-access.test.js`.
- Pendiente: validación en staging antes de producción. Sin merge ni despliegue.

## Validación en Node 20 de `5ddae23` (PR 174)

- **SHA validado:** `5ddae2306ce2f3c0f8ab717aa20b66f3d512a272`. No se modificó código: ninguna prueba demostró un fallo.
- **Runtime:** contenedor Docker `node:20` (Node v20.20.2, igual que ambos stages del Dockerfile), `npm ci` con el lockfile, `better-sqlite3` 9.6.0. Repo montado en `/w`, SQLite aislada y datos `example.invalid`.
- **Comando:** `cd glv-connect/backend && node tests/<suite>.test.js` (y `node --test tests/<suite>.test.js` donde se indica).
- **Resultados (Node 20):**
  - `client-portal-access`: 5/5 (incluye vínculo actual desde BD, cliente sin vínculo 403, inactivo 404, aislamiento A/B y 503 ante fallo de consulta de usuario sin llegar al controlador).
  - `registration`: 4/4. `kyc-idempotency`: 5/5. `gos-bridge`: 5/5.
  - `kyc-glv-atomic`: 37/37 y `integration-cross-module`: 18/18 ejecutados directamente con `node`.
  - Frontend `npx vite build`: correcto. `npm run test:pwa`: 2/2.
- **Nota de ejecutor:** con `node --test` en Node 20, `kyc-glv-atomic` (1 de 32) e `integration-cross-module` (1 de 17) dan un fallo a nivel de archivo, "Unable to deserialize cloned data due to invalid or unsupported version" (error del ejecutor al serializar la salida, no de una aserción). Ejecutados directamente pasan todos los casos. La bandera `--experimental-test-isolation=none` de entregas previas no existe en Node 20.
- **No ejecutado:** prueba de correo real, staging, Railway, producción, `alta-integration` (no está en esta rama) ni pruebas de navegador (requieren `playwright-core`). Sin despliegue.

## Recorrido integrado del alta sobre `87d512f` (PR 174) — SIN EJECUTAR

- **Estado:** el guion se escribió pero **no se ejecutó**. El clasificador de permisos denegó `bash tests/e2e/alta-journey.sh` (Docker con Node 20, Mailpit y Chromium). No se rodeó la denegación ni se ejecutó el recorrido por partes. No hay resultado funcional de este recorrido.
- **Archivos:** `tests/e2e/alta-journey.sh` (SHA-256 `2e7ddb2fd1582308bfd1dcb08e04484df2dbbbb0e2bbb7752e426914c880db40`) y `tests/e2e/alta-journey.mjs` (SHA-256 `dd240d439b688bda8f340ffda756a3cf45364da7996b583a030b6e3daf8c46cb`). Solo se comprobó sintaxis (`bash -n`, `node --check`).
- **Qué haría:** GOS en `node:20` con `better-sqlite3` del lockfile, SQLite de archivo y frontend compilado servido por el propio GOS; Mailpit como SMTP real. Registro con código pegado con espacios y reintento (1 cliente/expediente/tarea/evento por GLV), activación por `PATCH /clients/:id/kyc-status`, captura del correo de activación, contraseña definida en el navegador, ingreso con el código GLV, actualización de contacto y aislamiento A/B.
- **Comando:** `NODE_PATH=/tmp/pw/node_modules CHROME_PATH=/usr/bin/chromium bash tests/e2e/alta-journey.sh` (`npm i playwright-core` en `/tmp/pw`).
- **Limitación del diseño:** `registro-clientes.html` publica en Apps Script, no en `/registration/*`. El tramo de registro usa la API de GOS, no el formulario. El formulario real con Apps Script sigue sin ejecutarse.
- **Sospecha sin confirmar:** `routes/registration.js` aún usa `String(code).trim()`, así que un código con espacios internos (`123 456`) probablemente se rechaza. El guion lo cubre; no está corregido.
- **No ejecutado:** el recorrido, build, `npm run test:pwa` y el staging (deployment `3019e852…`, sin acceso). Sin merge ni despliegue.

## Verificación de correo en línea (sin `dialog`/`showModal`) — base b3a2d5f

- **Causa:** `assets/js/glv-forms.js` creaba un `<dialog>` con `showModal()` y `inset:0`: fondo modal sobre toda la página y foco atrapado.
- **Cambio:** el paso es ahora un `<section role="region" data-glv-verification>` en el flujo de la página (justo tras el formulario; dentro de la raíz si ésta ya es una capa fija, como `quoteModal`). Sin backdrop, sin foco atrapado, sin bloqueo de scroll. Foco inicial en el código; estado `role=status aria-live=polite`, `aria-invalid`/`aria-describedby` en errores; Escape y «Volver al formulario» cierran. Contrato con Apps Script, reenvío, expiración, intentos, reintento y confirmación GLV sin cambios. Versión de caché del script subida a `inline-verification-20261201` en los 4 HTML que lo cargan (index, cotizacion, registro-clientes, registro-proveedores).
- **Archivos:** `assets/js/glv-forms.js`, 4 HTML (solo la versión del script), `tests/pwa-security.test.mjs` (rechaza `showModal`, `createElement('dialog')`, `inset:0`, `::backdrop` en glv-forms.js), `tests/registro-clientes-verification-browser.test.mjs` (nuevo), `package.json` (`test:forms-browser`).
- **Comandos y resultados (Node 24.22.3, Chromium del sistema, playwright-core instalado fuera del repo en /tmp/pw):**
  - `PLAYWRIGHT_CORE=/tmp/pw/node_modules/playwright-core CHROME_PATH=/usr/bin/chromium npm run test:forms-browser`: 3/3 viewports (1280, 390, 320 px). HTML y JS reales de registro-clientes.html; Apps Script simulado con `page.route`; código incorrecto no confirma, reenvío, retorno al formulario, código correcto muestra `GLV-CL-2026-000001`; sin `dialog`, sin capa fija a pantalla completa, sin scroll bloqueado, sin recorte horizontal, foco inicial en el código y foco no atrapado.
  - `npm run test:pwa`: 2/2.
  - `npm run test:pwa-browser`: 6/6 (escritorio, prompt nativo, 320, 390, iPadOS, standalone).
  - `node --test tests/glv-forms.test.cjs`: 24/24 (backend Apps Script simulado, sin cambios).
  - Control: con el `glv-forms.js` anterior la prueba nueva falla.
- **No probado:** Safari/iPad/Android reales; otros formularios que usan el componente (cotizacion, registro-proveedores, home) solo por revisión de código (mismo `showVerification`), no en navegador; Apps Script y GOS reales; contenido en árabe (RTL) en navegador. Sin merge ni despliegue.

## Cotización del catálogo como panel en la página (PR 174, base 1250e84)

- **Cambio:** `#quoteModal` de `cotizacion.html` ya no es una capa fija (`.modal-bg` con `position:fixed; inset:0` y fondo). Ahora es un panel `role="region"` en el flujo, justo bajo `#catalogContainer`, sin fondo, sin bloqueo de scroll (se eliminó `body.style.overflow='hidden'`) y sin captura de foco. Se cierra con ✕ o Escape. Los datos se conservan al cerrar y reabrir el mismo producto. Validación, envío a Apps Script (`GLVForms.submit('catalog')`) y confirmación GLV sin cambios. La verificación de correo se inserta tras el panel.
- **Pruebas:** `tests/cotizacion-quote-panel-browser.test.mjs` (nueva, incluida en `test:forms-browser`) con HTML/JS reales y Apps Script simulado a 1280, 390 y 320 px: producto, validación sin envío vacío, envío y GLV, cierre/Escape, ausencia de capa fija, página desplazable. `pwa-security` E6 ahora rechaza `.modal-bg` fijo y bloqueo de scroll en `cotizacion.html`.
- **Comandos** (Node 24.22.3, Chromium del sistema, `playwright-core` fuera del repo): `PLAYWRIGHT_CORE=/tmp/pw/node_modules/playwright-core CHROME_PATH=/usr/bin/chromium npm run test:forms-browser`; `npm run test:pwa`; `NODE_PATH=/tmp/pw/node_modules ... npm run test:pwa-browser`; `node --test tests/glv-forms.test.cjs`.
- **Resultados:** forms-browser 3/3 (registro) + 3/3 (cotización); test:pwa y glv-forms sin fallos; pwa-browser 6/6. La prueba nueva falla contra el `cotizacion.html` anterior.
- **No probado:** Safari/iPad/Android reales, Apps Script real, RTL, otros idiomas. La prueba de navegador no está en CI.

## Cotización del catálogo: contexto inmutable A→B (PR 174, base c0fd0b5)

- **Causa:** `modalSendWA` leía `mProdName` y los campos mutables en el callback; con una respuesta demorada o la verificación de A visible, abrir B podía asociar el GLV de A a datos de B, y la verificación de A quedaba visible.
- **Cambio:** `cotizacion.html` captura una instantánea congelada (`modalSnapshot`: producto y campos) por envío; `modalMsg(snap)` y el callback usan solo esa captura. `openModal` con otro producto y `closeModal` incrementan un contexto (`mSeq`) y llaman a `GLVForms.cancelVerification()`. `assets/js/glv-forms.js`: nueva opción `isStale` (una respuesta PENDIENTE tardía de un contexto obsoleto no muestra verificación) y `GLVForms.cancelVerification()`. Contrato con Apps Script sin cambios. Sin modal, fondo ni captura de foco. Versión de caché del script en cotizacion.html: `inline-verification-20261201b`.
- **Pruebas:** `tests/cotizacion-quote-panel-browser.test.mjs` extendida (1280/390/320 px, respuestas demoradas simuladas): A→B durante el envío (sin verificación ajena), A→B con verificación visible (se retira), cerrar (sin verificación huérfana), A→B durante la verificación (WhatsApp solo con producto/datos/GLV de A; datos de B intactos), sin capa fija, página desplazable.
- **Comandos** (Node 24.22.3, Chromium del sistema, playwright-core en /tmp/pw): `npm run test:forms-browser` (registro 3/3, cotización 3/3 + 3/3 contexto); `npm run test:pwa` sin fallos; `npm run test:pwa-browser` 6/6; `node --test tests/glv-forms.test.cjs` sin fallos. Control: contra el cotizacion.html/glv-forms.js anteriores la prueba nueva falla ("sin verificación de A tras cambiar a B").
- **No probado:** Safari/iPad/Android reales, Apps Script real, RTL; navegador fuera de CI. Si se cierra el panel durante una verificación ya enviada, ese envío puede completarse y abrir WhatsApp con los datos de A (comportamiento intencional, vinculado a su captura). Sin merge ni despliegue.

## Cotización del catálogo: aislamiento del estado visible A→B (PR 174, base 1a8a3b7)

- **Causa:** `glv-forms.js` escribía `status(root,'success'|'review'|'error',…)` sobre `#quoteModal` tras respuestas demoradas (envío o verificación) de A, aunque el panel ya mostrara B; el GLV de A aparecía en `[data-glv-status]` de B.
- **Cambio:** `glv-forms.js`: `statusIf(options,…)` omite toda escritura de estado posterior a una espera cuando `options.isStale()` es verdadero (éxito, revisión, error, pendiente, setup), tanto en `submit` como en la verificación; `options.success` se sigue invocando, así que el resultado de A queda ligado a su captura (WhatsApp). Nueva `GLVForms.resetStatus(root)`. `cotizacion.html`: `openModal` (otro producto) y `closeModal` limpian el estado visible; caché del script `inline-verification-20261201c`. Los demás formularios no pasan `isStale`, su comportamiento no cambia.
- **Pruebas:** `tests/cotizacion-quote-panel-browser.test.mjs` extendida (1280/390/320 px): texto de `[data-glv-status]` de B vacío y sin el GLV de A tras la respuesta demorada de envío y de verificación, y tras cerrar/reabrir; respuestas tardías de revisión (con código) y de error durante el envío de A; WhatsApp solo con datos de A; sin dialog/capa fija/scroll bloqueado.
- **Comandos** (Node 24.22.3, Chromium del sistema, playwright-core en /tmp/pw): `npm run test:forms-browser` (registro 3/3, cotización 3/3, A→B 3/3); `npm run test:pwa` 2/2; `npm run test:pwa-browser` 6/6; `node --test tests/glv-forms.test.cjs` 24/24. Control: sin los cambios en `glv-forms.js`/`cotizacion.html` la prueba falla ("el estado de B no muestra nada de A…").
- **No probado:** Safari/iPad/Android reales, Apps Script real, RTL; navegador fuera de CI. Sin merge ni despliegue. SHA: el del commit publicado en la rama.


## Alta: puente LIVE y reintento durable, candidato revisado sobre f716521

Causa observada: el puente Apps Script estaba limitado a TEST y el manifiesto carecía de script.external_request. El candidato permite LIVE únicamente con activación explícita y host HTTPS exacto autorizado. Valida acuse JSON con código GLV y client_id, registra PENDING antes del envío, marca SENT tras acuse y permite reintentar pendientes verificados desde función privada o editor del propietario sin repetir correos ni importar históricos automáticamente. El modo TEST sigue rechazando el dominio productivo.

Pruebas locales: node --test tests/glv-forms.test.cjs, 26/26 con Google simulado; npm run test:pwa, 2/2. No prueba de alta real. La suite backend gos-bridge fue adaptada al nuevo acuse, pero no ejecutada en este entorno (Node 24, Docker ausente).

Bloqueos verificados por Railway: producción fe554dd1b0be8285c53cf798ec4541391afefa29, staging 87d512f747e003066c0cf0ccc6aaf78425ee58db. Producción no lista SMTP_HOST, SMTP_USER, SMTP_PASS ni CLIENT_ORIGIN. No se modificaron valores. El editor Apps Script y su despliegue activo no están accesibles aquí. No se activó el puente ni se desplegó este candidato.

Siguiente ejecución: revisar fallo silencioso de sendPasswordResetEmail cuando falta SMTP; probar que portal_invitation.sent no indique envío inexistente. Revisar OTP con espacios internos. Ejecutar integración backend en runtime compatible y recorrido de alta completo. El guion Docker previamente denegado no debe eludir restricciones.

Activación pendiente tras revisión y prueba: actualizar Apps Script conservando configuración existente, autorizar script.external_request con la cuenta propietaria, desplegar nueva versión conservando URL /exec, configurar destino HTTPS/host y aprobación LIVE. Instalar el reintento privado desde cuenta propietaria. Configurar CLIENT_ORIGIN=https://gos.glvservicesexp.com y SMTP mediante campos seguros de Railway. Verificar un registro controlado desde formulario público, correo, código GLV, un único expediente en Leads/KYC, aprobación interna, invitación, contraseña y acceso aislado al portal. Los registros históricos requieren revisión explícita, no se migran automáticamente.


## Alta: invitación de portal sin envío falso, OTP con espacios (PR 174, base b5f2f76)

- **Causa:** `sendPasswordResetEmail` retornaba sin error si faltaba `SMTP_USER`/`SMTP_PASS`, y `PATCH /clients/:id/kyc-status` informaba `portal_invitation.sent=true` sin envío. `registration/verify-code` usaba `trim()`: un código con espacios internos (`123 456`) fallaba (demostrado por el código; corregido con prueba).
- **Cambios:** `utils/email.js` lanza `SMTP_NOT_CONFIGURED`. `routes/clients.js`: ante SMTP ausente, `CLIENT_ORIGIN` ausente o fallo de transporte responde `portal_invitation {sent:false,pending:true}`, audita `CLIENT_PORTAL_INVITATION_PENDING` y borra el token no entregado; la activación del cliente se conserva. `routes/auth.js` (forgot-password) no cambia: ya ignora el error y mantiene respuesta uniforme (probado). `routes/registration.js`: `replace(/\s+/g,"")`.
- **Pruebas nuevas:** `tests/email-invitation.test.js` (5: SMTP ausente, transporte caído, envío correcto, activación pendiente/enviada con auditoría, antienumeración) y caso de espacios en `registration.test.js`. Transporte nodemailer simulado: NO es prueba de correo real.
- **Comandos** (Docker `node:20` v20.20.2, `npm ci` con lockfile): `node --test tests/<suite>.test.js` → email-invitation 5/5, registration 5/5, kyc-idempotency 5/5, gos-bridge 5/5, client-portal-access 5/5; `node tests/kyc-glv-atomic.test.js` e `integration-cross-module.test.js` salida 0; `node --test tests/glv-forms.test.cjs` 27/27; `vite build` correcto; `npm run test:pwa` salida 0.
- **Revisión del puente LIVE (`Code.gs`):** no modifiqué `Code.gs`; `gos-bridge` y `glv-forms` pasan con Google simulado. No encontré un defecto demostrado de duplicación; no hice auditoría línea a línea del patch ni prueba de concurrencia entre procesos.
- **No ejecutado:** `tests/e2e/alta-journey.sh` (denegado antes; no se intentó). Pendiente: `NODE_PATH=/tmp/pw/node_modules CHROME_PATH=/usr/bin/chromium bash tests/e2e/alta-journey.sh` con permiso. Tampoco: pruebas de navegador, Apps Script/Railway/SMTP reales. El código está preparado; el alta pública NO está verificada.
- **Activación (coordinador):** Railway GOS: definir `CLIENT_ORIGIN` (origen HTTPS del portal), `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`; verificar con un cliente ficticio que la activación devuelva `sent:true`. Apps Script: desplegar nueva versión conservando propiedades, autorizar `script.external_request` con la cuenta propietaria, fijar propiedades del puente LIVE y host HTTPS exacto, y probar el formulario con datos ficticios. Sin cambios de secretos hechos aquí.


## Proveedores: investigación del incidente del 2 de diciembre y reporte de pendientes (PR 174, base 62b9491)

- **Dónde persiste supplier/service/other (repositorio):** solo en la hoja `Proveedores` del Apps Script (`services/glv-forms/Code.gs`, `GLV_SCHEMA`). `registro-proveedores.html` publica en el endpoint de `assets/js/glv-forms-config.js`. GOS no tiene tabla ni ruta de proveedores y `gosBridge_` solo envía `kind === 'client'`.
- **Verificación:** la fila se guarda `PENDIENTE` antes de verificar. Los avisos internos (contabilidad y `GLV_OWNER`) salen solo tras confirmar el código; un proveedor que no completó el código no genera aviso y solo existe como fila en la hoja. Si falla un envío interno la fila queda `REVIEW` sin alerta. Hipótesis más probable del incidente, NO confirmada: registro sin código confirmado o fila en `REVIEW`.
- **Otro hallazgo:** `rateLimit_` aplica un tope global de 25 envíos/hora entre todos los formularios; excederlo devuelve `RATE_LIMIT` al visitante.
- **Cambio:** `pendingRegistrationsReport()` (solo cuenta propietaria, solo lectura, no envía correo): lista hoja, fila, tipo, estado de verificación/entrega/GOS y antigüedad, sin datos personales. Prueba nueva con 100 iteraciones (5 hojas x 20, por el tope de 25/h): 50 pendientes detectados, sin datos personales, sin correos, rechazo a no propietarios.
- **Comandos:** `node --test tests/glv-forms.test.cjs` → 28/28 (Node 24.22.3, Google simulado); `npm run test:pwa` → 2/2.
- **No ejecutado / sin acceso:** hoja `Proveedores`, `Registro de envíos`, buzones y sitios publicados (no se pudo identificar el envío del 2 de diciembre; acceso faltante: lectura de la hoja con la cuenta propietaria). Suites backend (requieren Node 20), pruebas de navegador, 100 iteraciones en backend, prueba con servicios reales. No se ejecutó nada contra producción.
- **Pendiente (no implementado):** recepción de proveedores en GOS (tabla, receptor idempotente, puente), aviso interno de pendientes sin verificar, asignación manual de agente y notificación. Alcance separado.
- **Despliegue/reversión (Apps Script):** pegar `Code.gs` como nueva versión conservando la URL /exec y propiedades; ejecutar `pendingRegistrationsReport` desde el editor con la cuenta propietaria. Reversión: volver a la versión anterior en Implementaciones. Cambio preparado, NO desplegado.

## Recepción de proveedores — auditoría del sitio publicado, receptor GOS y puente (PR 174, base d8c7b25)

**Base:** `d8c7b25`. Cambios preparados, NO desplegados. Sin merge, sin producción, sin secretos, sin tocar automatizaciones ni webhooks.

### Evidencia sobre el incidente (qué se probó y qué no)
- `glvservicesexp.com/assets/js/glv-forms.js` se descargó (solo lectura, 19 311 bytes): su SHA-256 `3094793b…6554` es **idéntico** al de `assets/js/glv-forms.js` en `origin/main` (`fe554dd`). El sitio publicado usa `fetch` (`?transport=json` para el desafío y POST `text/plain`), **no iframe ni postMessage**, y abre el código de verificación en un `<dialog>`+`showModal()`. `Bridge.html` (iframe/postMessage) ya no lo usa ningún formulario.
- CSP de `.htaccess`: `connect-src 'self' https://script.google.com https://script.googleusercontent.com` permite el transporte `fetch` (incluida la redirección de Apps Script a `script.googleusercontent.com`). No hay `frame-src` y no hace falta.
- Contrato de campos: todos los ids requeridos por `GLV_SCHEMA` (`supplier`, `service`, `other`) existen en `registro-proveedores.html`.
- Falsas confirmaciones: no hay ninguna. `completed()` exige `ok`, GLV con formato `GLV-(CL|PRV|COT)-` y `mailStatus==='SENT'`.
- **Reproducción aislada** (`tests/proveedores-reception-browser.test.mjs`): el HTML real y el JS publicado (`origin/main`) en Chromium, contra el `Code.gs` del repositorio en `vm`, guardan la fila en `Proveedores` como `PENDIENTE` y abren la verificación para los tres tipos. **No se reproduce un fallo de envío con este código.**
- **No se pudo reproducir con el código exacto de producción:** el Apps Script activo es la versión 4 del 30/09/2026 y su código no está en el repositorio ni accesible desde este runner. Por tanto **no se demuestra la causa del registro ausente**. Lo que el código sí permite concluir: un envío rechazado antes de guardar (`REQUIRED_FIELDS`, `INVALID_FIELDS`, `SPAM_REJECTED`, `RATE_LIMIT`, `INVALID_ORIGIN`, `TEST_ONLY`, campo >8000 caracteres, cuerpo >45 000) no deja fila en `Proveedores`; solo deja una línea con el código técnico en la hoja **`Errores técnicos`**, y el visitante ve el mensaje genérico «No se pudo confirmar el envío». Pendiente para la sesión propietaria: revisar `Errores técnicos` y `Registro de envíos` (fechas 2 dic) y comparar el código de la versión 4 con `services/glv-forms/Code.gs`. No se atribuye el incidente a OTP pendiente ni a REVIEW.

### Defectos demostrados y corregidos
1. **Sin persistencia ni visibilidad en GOS para proveedores** (el puente solo enviaba `client`). Nuevo receptor `glv-connect/backend/routes/suppliers.js` montado en `/suppliers`:
   - `POST /suppliers/intake`: autenticación fail-closed por `X-GLV-Bridge-Key` contra `SUPPLIER_BRIDGE_SECRET` (≥32 caracteres, comparación en tiempo constante, credencial propia, distinta de la de clientes). Sin configuración o credencial inválida → 401 antes de cualquier lectura/escritura.
   - Idempotente por `glv_code` y `retry_id` (UNIQUE): contenido idéntico → 200 `duplicate`; contenido distinto → 409; no duplica fila, evento de auditoría (`SUPPLIER_APPLICATION_RECEIVED`) ni tarea (`SUPPLIER REVIEW REQUIRED — GLV`).
   - La solicitud queda `PENDING_REVIEW`: **no aprueba, no activa, no crea usuario ni cliente**. Datos del formulario cifrados con `PII_ENCRYPTION_KEY`.
   - `GET /suppliers/applications` (COMPLIANCE nivel 65+) lista estado, GLV, tipo, empresa y país, sin correo ni datos del formulario.
2. **Puente `Code.gs` para `supplier`/`service`/`other`** (apagado por defecto; mismas condiciones que clientes: `GLV_GOS_BRIDGE=ENABLED`, TEST aislado o LIVE con `GLV_GOS_LIVE_APPROVED=YES`, URL HTTPS sin ruta y host permitido) más `GLV_GOS_BRIDGE_SECRET` (≥32). Sin secreto no hay llamada ni marcador. Estado `PENDING/SENT` en las columnas 25-27 de `Proveedores`; `retryPendingGOS_` y `pendingRegistrationsReport` ahora cubren `Proveedores`. El fallo de GOS no bloquea la confirmación al solicitante.
3. **Primer envío del código fallido → panel sin correo:** si el correo del código fallaba (`UNKNOWN`), reenviar el mismo registro devolvía `PENDIENTE` sin enviar nada. Ahora reintenta el envío (sujeto a la espera de 60 s). Con el código anterior, el paso 6 de la prueba falla.

### Pruebas (datos sintéticos `example.invalid`, Google simulado)
Runtimes: Node 20.20.2 en contenedor `node:20` con `npm ci` del lockfile (backend); Node 24.22.3 + Chromium del sistema + `playwright-core` en `/tmp/pw` (resto).

| Comando | Resultado |
|---|---|
| `node tests/proveedores-reception.test.mjs` (Code.gs real en `vm`) | 9 pasos × 100 = **900/900 aprobadas, 0 fallidas** |
| `node tests/suppliers-intake.test.js` en `node:20` | 6/6; incluye 100 reintentos idénticos, 100 solicitudes distintas, 100 recorridos Code.gs→receptor con 503 inicial |
| `npm run test:suppliers` (incluye reproducción en Chromium de los 3 formularios reales) | correcto |
| `gos-bridge` 5/5, `kyc-idempotency` 5/5, `registration` 5/5, `client-portal-access` 5/5, `email-invitation` 5/5 (`node:20`) | correcto |
| `kyc-glv-atomic`, `integration-cross-module` (`node tests/<x>.test.js`, `node:20`) | salida 0 |
| `node --test tests/glv-forms.test.cjs` | 28/28 |
| `npm run test:pwa` | 2/2 |
| `npm run test:forms-browser` | registro, cotización y A→B: 3 viewports cada uno, OK |
| `npm run test:pwa-browser` | 6/6 |

Los 9 pasos (×100): recepción PENDIENTE sin GLV ni avisos internos; código inválido; código correcto con GLV `PRV` y 3 correos; doble clic/reintento sin duplicados; correo interno fallido (GLV conservado, `REVIEW` visible, sin reenvío ciego); transporte del código caído y recuperación; código vencido y reenvío; puente GOS con 503 y recuperación; puente cerrado sin credencial.

### Qué NO está probado
- Apps Script versión 4, Gmail real, hoja real, Railway o producción: nada de esto se ejecutó. Todo lo de arriba usa mocks de Google y SQLite aislada.
- Concurrencia real entre procesos o ejecuciones simultáneas de Apps Script (el `vm` es síncrono).
- Safari/iPad/Android reales. No se modificó ningún HTML ni la PWA; las suites PWA se repitieron solo como regresión.
- No hay vista de detalle ni acción de aprobación de proveedores en GOS: pendiente de decisión del propietario (no se automatiza ninguna aprobación).

### Despliegue (preparado) y reversión — para staging
1. GOS staging (instancia aislada): desplegar este SHA y definir `SUPPLIER_BRIDGE_SECRET` (≥32, aleatorio, solo en Railway). La tabla `supplier_applications` se crea sola al arrancar. Comprobar `POST /suppliers/intake` sin encabezado → 401.
2. Copia de Apps Script de pruebas (no la activa): pegar `Code.gs`, usar el manifiesto con `script.external_request` y `urlFetchWhitelist` del host de staging, y fijar `GLV_GOS_BRIDGE=ENABLED`, `GLV_MODE=TEST`, `GLV_GOS_ISOLATED=YES`, `GLV_GOS_URL`, `GLV_GOS_ALLOWED_HOST`, `GLV_GOS_BRIDGE_SECRET` (mismo valor que `SUPPLIER_BRIDGE_SECRET`).
3. Enviar un proveedor ficticio desde el formulario, confirmar el código y repetir; contar en SQLite: 1 fila `PENDING_REVIEW`, 1 evento, 1 tarea.
4. Producción solo tras validar lo anterior y con aprobación explícita; la versión 4 sigue activa hasta entonces.
- **Reversión:** Apps Script → volver a la versión implementada anterior (la URL `/exec` no cambia); GOS → redeploy del SHA previo (la tabla nueva puede quedar vacía sin efecto) o quitar `SUPPLIER_BRIDGE_SECRET` (el receptor responde 401 y el puente no llama). Apagar el puente: `GLV_GOS_BRIDGE` distinto de `ENABLED`.

## Presencia pública del registro GACC (commit separado; base 0a9d3c1)

**Alcance:** solo sitio estático. GOS, alta, proveedores, formularios, secretos y workflows sin cambios.

### Validación del número y su alcance
- **Publicado:** `YA110000PDY110K805` (`pollo-colombiano.html#china`, 5 idiomas; `imagenes/pollo/fuentes.json`). **Variante histórica** `YA11000PDY110K805` (un cero menos) aparece en `glv-connect` (`App.jsx`, `GlvPDF.jsx`, `routes/documents.js`): GOS no se tocó; **pendiente de decisión del responsable** (documentos/PDF de GOS pueden estar emitiendo un número distinto del publicado).
- **Evidencia documental:** en el repositorio **no existe** certificado, carta, captura del portal GACC ni documento original que respalde el número, su alcance, vigencia ni plantas asociadas. La única referencia es `fuentes.json`: «supplied by owner; registration scope and validity require documentary confirmation before publication».
- **Decisión:** se conserva el identificador ya publicado **sin certificarlo de nuevo**. No se añadió vigencia, plantas, productos ni autorización. **Bloqueo de validación:** el responsable debe aportar el documento original (o consulta oficial GACC) y confirmar cuál de las dos grafías es la correcta.
- `estructura-corporativa.html` etiqueta la entidad de China como «GACC Registered»: no se modificó; requiere la misma confirmación.

### Cambios
- `index.html`: enlace «GACC» en la navegación de escritorio y «GACC · China» en el menú móvil (ambos a `/pollo-colombiano#china`); bloque destacado en portada (después de «Líneas de producción»), número legible, 5 idiomas, enlace al bloque existente.
- `pollo.html` (sección avícola): bloque `#gacc` con número, aviso y enlace, 5 idiomas.
- `pollo-colombiano.html#china`: párrafo `#gacc-alcance` (5 idiomas) bajo el aviso existente.
- Texto: es un **identificador de registro corporativo de GLV**; no es aprobación sanitaria de producto, origen o planta ni autoriza por sí solo pollo colombiano para China; se trabaja con plantas certificadas únicamente con respaldo identificable.
- `assets/js/agri-navigation.js`: **defecto hallado en la prueba**: reescribía todo enlace `/pollo-colombiano…` a `/pollo-colombiano/` y perdía `#china`. Ahora respeta los enlaces con ancla. Caché del script subida a `?v=20261204-gacc` en `index.html`.
- Pruebas nuevas: `tests/gacc-presence.test.mjs` (estático), `tests/gacc-presence-browser.test.mjs` (Chromium); script `npm run test:gacc`.

### Resultados (Node 24.22.3, Chromium del sistema, tráfico externo bloqueado)
- `node --test tests/gacc-presence.test.mjs`: 5/5.
- `PLAYWRIGHT_CORE=/tmp/pw/node_modules/playwright-core CHROME_PATH=/usr/bin/chromium node tests/gacc-presence-browser.test.mjs`: 18 grupos OK a 1280, 390 y 320 px (5 idiomas, número ≥17 px y dentro del viewport, enlaces con clic/toque real, alcance en 5 idiomas, sin capa fija a pantalla completa).
- `npm run test:pwa`: 2/2. `npm run test:pwa-browser`: 6/6. `tests/glv-forms.test.cjs`: 28/28.

### No probado / pendiente
- Safari/iPhone/iPad reales; el sitio publicado (no se desplegó). Árabe solo por visibilidad de texto, sin revisión nativa de traducciones (ar/zh/pt-br a revisar por hablantes).
- Documento original GACC y vigencia (ver bloqueo). Backend no ejecutado (no se tocó).

## Visibilidad GACC en /pollo-brasil y portada (PR 174, base 16a371b)

- **Archivos:** `pollo-brasil.html`, `index.html`, `tests/gacc-presence.test.mjs`, `tests/gacc-presence-browser.test.mjs`, este informe.
- **/pollo-brasil:** bloque `#gacc` con `YA110000PDY110K805` inmediatamente debajo del hero y antes del catálogo, 5 idiomas (es/en/pt-br/ar/zh), enlace de navegación «GACC» (ancla `#gacc`) y enlace al bloque `/pollo-colombiano#china`. Texto: identificador de registro corporativo del exportador GLV Services S.A.S.; no es aprobación sanitaria de producto/origen/planta ni habilitación específica de planta o producto; plantas certificadas solo con respaldo identificable. Sin certificados ni vigencia inventados.
- **Portada:** el bloque GACC pasó a estar inmediatamente debajo del hero (antes de «Líneas de producción»). Enlaces de menú de escritorio y móvil sin cambios.
- **Evidencia documental:** sin cambios; sigue sin certificado ni consulta oficial GACC en el repositorio (ver sección anterior). El número publicado se conserva sin certificarlo de nuevo.
- **Resultados (Node 24.22.3, Chromium, tráfico externo bloqueado):** `node --test tests/gacc-presence.test.mjs` 6/6; `tests/gacc-presence-browser.test.mjs` 24 grupos OK a 1280/390/320 px (incluye /pollo-brasil: idiomas, posición bajo el hero, ancla, enlace a #china, número legible dentro del viewport; portada: GACC bajo el hero; sin capa fija a pantalla completa en `/`, `/pollo`, `/pollo-colombiano`, `/pollo-brasil`); `npm run test:pwa` 2/2; `npm run test:pwa-browser` 6/6.
- **No probado:** Safari/iPhone/iPad reales, sitio publicado (sin despliegue), revisión nativa de traducciones. Backend no tocado ni ejecutado. `/pollo-brasil` es una variante con origen Brasil: el texto no atribuye autorización específica para pollo brasileño; falta confirmar documentalmente el alcance.


## Reparación posterior al merge del PR 174 — autenticación de /clients/kyc y alcance GACC (rama sucesora, base main 8648e50)

- **Rama:** `claude/pr-174-20261204-1748` (nueva, desde main `8648e50`). No es la rama fusionada. Nada de esto está desplegado.
- **Contrato real de `Code.gs` en main:** `gosBridge_` enviaba `X-GLV-Bridge-Key` solo para proveedores; para clientes llamaba sin credencial y `POST /clients/kyc` no autenticaba (hallazgo 2 del informe 224d3f3).
- **Consumidores de `/clients/kyc`:** el puente de `Code.gs` y las pruebas. `registro-clientes.html` contiene `sendToERP`, que haría POST anónimo, pero ninguna ruta del código la invoca (el formulario envía vía `GLVForms.submit` a Apps Script). Por eso no se habilitó ningún bypass público, ni siquiera opcional.
- **Corrección (`glv-connect/backend/routes/clients.js`):** middleware `kycBridgeAuth`: `X-GLV-Bridge-Key` contra `KYC_BRIDGE_SECRET` (>= 32 caracteres) con SHA-256 + `timingSafeEqual`; sin secreto, sin encabezado o inválido → 401 antes de leer o escribir. Una sesión de usuario sin clave tampoco sirve.
- **Puente (`services/glv-forms/Code.gs`):** ahora clientes también exigen `GLV_GOS_BRIDGE_SECRET` (>= 32): sin secreto no hay llamada ni marcador PENDING, y la clave va en el encabezado, nunca en el cuerpo.
- **Migración (corregida en PR179):** la redacción anterior la llamaba «compatible» aunque, sin la propiedad en Apps Script, el puente omitía el envío a GOS sin dejar rastro. Eso era incorrecto y se sustituye por la sección «PR 179» de abajo.
- **Pruebas** (Docker `node:20` 20.20.2, `npm ci` del lockfile, SQLite `:memory:`, datos `.invalid`): `tests/kyc-bridge-auth.test.js` nueva, 5/5 (sin secreto con y sin encabezado y con flag heredado `KYC_PUBLIC_INTAKE`; secreto corto; ausente/inválida/vacía/otra longitud/mayúsculas → 401 y 0 filas; clave válida 201 y 3 reintentos 200 `duplicate` con 1/1/1/1; sesión SUPER_ADMIN sin clave → 401). Antes del arreglo (receptor de main) la prueba falla (0 pasan). Las suites existentes se adaptaron para enviar la clave: `gos-bridge` 5/5, `kyc-idempotency` 5/5, `kyc-glv-atomic` 37/37 (`node tests/...`), `integration-cross-module` 18/18, `registration` 5/5, `suppliers-intake` 6/6, `client-portal-access` 5/5, `email-invitation` 5/5. `tests/glv-forms.test.cjs` 28/28 (un caso LIVE ahora fija la credencial del cliente).
- **Observación:** en una primera ejecución `gos-bridge` dio 4/1 y `client-portal-access` 1/1; no se reprodujo en 6 ejecuciones posteriores en contenedores limpios. Repetir `node --test` dentro del mismo contenedor reutiliza el archivo SQLite por defecto y falla `client-portal-access`; es artefacto de la ejecución, no de este cambio. Causa del primer fallo no determinada.
- **GACC (bloqueado):** web publica `YA110000PDY110K805`; GOS/PDF usan `YA11000PDY110K805` (`routes/documents.js:221`, `App.jsx:761,1024,2473`, `GlvPDF.jsx:1475,2448`). El repositorio no contiene certificado ni consulta oficial, así que **no se unificó ni centralizó el valor**. Desbloqueo: el responsable aporta el documento original del GACC y confirma grafía y alcance; luego se centraliza una constante y se corrige GOS/PDF con prueba.
- **`estructura-corporativa.html`:** se eliminó la etiqueta «GACC Registered» (sin respaldo documental). Prueba nueva en `tests/gacc-presence.test.mjs` (7/7; sin el cambio 6/1).
- **Regresión web/PWA (Node 24.22.3, Chromium, `playwright-core` en `/tmp/pw`):** `npm run test:pwa` 2/2; `test:pwa-browser` 6/6; formularios registro 3 viewports y cotización 3 viewports; `proveedores-reception` 900/900. No se tocaron páginas con instalación PWA salvo `estructura-corporativa.html` (sin overlay).
- **Pendiente real:** definir secretos en Railway/Apps Script y probar el alta contra staging; `tests/e2e/alta-journey.sh` sigue sin ejecutarse (denegado antes); Safari iPhone/iPad reales; documento GACC; concurrencia entre procesos. Todo lo anterior es evidencia local con servicios simulados, no despliegue.


## PR 179 — instalación PWA en estructura-corporativa.html y recuperación de altas sin clave del puente

- **Rama/SHA:** `claude/pr-174-20261204-1748`, sobre `1c57cb1`; el SHA del commit de esta entrega consta en el historial del PR. No hay merge, despliegue, cambio de secretos ni de automatizaciones/webhooks.
- **`estructura-corporativa.html`:** incorpora botón visible en escritorio (`#pwa-install-nav-btn`), botón en el menú móvil (`#mobInstallBtn`, hamburguesa `#navHamburger` y panel acotado `#mobMenuOverlay`, sin `position:fixed`), `beforeinstallprompt` diferido y usado solo tras clic, guía breve en el flujo (`#pwaGuide`, cerrable, no bloqueante) con instrucciones Safari iPhone/iPad/iPadOS de escritorio, y ocultación en standalone/`appinstalled`. Sin modal, backdrop ni overlay.
- **Prueba nueva:** `tests/estructura-corporativa-pwa-browser.test.mjs` (8/8, incluida en `npm run test:pwa-browser`; Chromium, tráfico externo bloqueado, 1280/390/320 px). Conserva `tests/pwa-install-browser.test.mjs` (6/6), `test:gacc` y `test:forms-browser` (regresión de portada y `registro-clientes.html`).
- **`services/glv-forms/Code.gs` (bloqueo de alta):** si el puente está habilitado y apuntado pero falta `GLV_GOS_BRIDGE_SECRET` (o mide < 32), `gosBridge_` ya no retorna en silencio: marca la fila verificada con `Estado GOS = CONFIG_MISSING` (durable, con `flush`) y registra `BRIDGE_SECRET_MISSING`; no hace ninguna solicitud sin credencial. `retryPendingGOS_` devuelve `{processed:0, configMissing:true}` mientras falte la clave y, una vez configurada, procesa filas `PENDING` y `CONFIG_MISSING`; `pendingRegistrationsReport` las lista. Una fila `SENT` nunca se reenvía; el receptor sigue siendo idempotente (cliente/expediente/tarea 1/1/1, probado en `kyc-idempotency`).
- **Prueba:** `tests/glv-forms.test.cjs` 29/29 (nueva: sin clave → `CONFIG_MISSING`, 0 llamadas, correo de alta intacto; reintento sin clave y con clave corta → 0 llamadas; clave válida → 1 envío con `X-GLV-Bridge-Key`, `SENT`; reintentos/reverificación → sin segundo envío ni segunda fila).
- **Secuencia coordinada (no ejecutada; Railway producción hoy no lista `KYC_BRIDGE_SECRET` ni `SUPPLIER_BRIDGE_SECRET`):**
  1. Generar dos secretos distintos (>= 32 caracteres), uno por entorno; no reutilizar el de producción en pruebas.
  2. Configurar en Railway `KYC_BRIDGE_SECRET` y `SUPPLIER_BRIDGE_SECRET` **antes** de publicar la versión de GOS que autentica `/clients/kyc` (sin ellos el receptor responde 401).
  3. Publicar GOS; verificar que `POST /clients/kyc` sin clave da 401.
  4. Configurar en Propiedades del script `GLV_GOS_BRIDGE_SECRET` con el valor correspondiente. Nota: hoy una sola propiedad sirve para clientes y proveedores; si Railway usa valores distintos para `KYC_BRIDGE_SECRET` y `SUPPLIER_BRIDGE_SECRET`, Code.gs necesita propiedades separadas o usar el mismo valor en ambos. Decisión pendiente del responsable.
  5. Publicar la versión de `Code.gs` y revisar la autorización `script.external_request`.
  6. Ejecutar `retryPendingGOS` (propietario) para recuperar filas `CONFIG_MISSING`/`PENDING`; comprobar en `pendingRegistrationsReport` que no quedan.
  7. Prueba integral en staging (alta verificada → cliente/expediente/tarea 1/1/1) antes de LIVE.
  Reversión: quitar `GLV_GOS_BRIDGE` o el secreto del script; las altas siguen registrándose y quedan `CONFIG_MISSING`.
- **Resultados locales** (Node 24.22.3, `playwright-core` en `/tmp/pw`): `npm run test:pwa` 2/2; `npm run test:pwa-browser` 6/6 + 8/8; `npm run test:gacc` 7/7 + navegador sin fallos; `node --test tests/glv-forms.test.cjs` 29/29. `npm run test:forms-browser` OK (registro-clientes y cotización, 3 viewports cada uno). Backend Node (`glv-connect/backend`) no se tocó en esta entrega y no se reejecutó.
- **Pendiente / no probado:** secretos en Railway/Apps Script; prueba en staging; Safari iPhone/iPad reales; número GACC contra documento oficial; revisión nativa de traducciones nuevas (ar/zh/pt-br); el comportamiento de `Estado GOS` en una hoja real de Apps Script (se probó con simulador).

## Cotizaciones → Leads GOS, avisos internos y aviso al agente (PR 179, base 470c92c, código en ebcc822)

**Instrucción atendida:** comentario del propietario con marcador `glv-ai-execution`, entrega integrada en la rama `claude/pr-174-20261204-1748`. Ejecución secuencial (sin subagentes). No se hizo merge, despliegue, cambio de secretos, automatizaciones, webhooks ni contacto con clientes reales; todos los datos de prueba son ficticios (`example.invalid`).

### Hallazgo reproducido (lectura de código y simulador de Apps Script)
- `quote`, `sheep`, `eggs`, `catalog` y `home` se guardaban solo en la hoja `Cotizaciones`; `gosBridge_` admitía únicamente `client` y proveedores y `retryPendingGOS_` excluía `Cotizaciones`. Sin ruta alternativa hacia GOS. El correo interno ya iba a `serviciosglvsas@gmail.com` pero después de contabilidad: si ese primer envío fallaba, el aviso a serviciosglvsas no se enviaba.
- No se reprodujo el recorrido en glvservicesexp.com real (sin acceso externo ni envíos reales).

### Cambios
- `glv-connect/backend/routes/quotes.js` (nuevo, montado en `/quotes`): `POST /quotes/intake` autenticado con `X-GLV-Bridge-Key` contra `QUOTE_BRIDGE_SECRET` (≥32 caracteres, tiempo constante, fail-closed). Tabla `quote_leads` (se crea sola). Idempotente por `glv_code` + `retry_id` con hash canónico (independiente del orden de claves): igual → 200 `duplicate`; distinto → 409. Guarda contacto, empresa, correo, teléfono, producto, cantidad, destino, origen/URL y UTM; el cuerpo completo se cifra con `PII_ENCRYPTION_KEY`. El lead nace `UNASSIGNED`, sin agente; una tarea sin datos personales para asignación manual.
- Asignación manual `PATCH /quotes/leads/:id/assign` (nivel ≥70; solo agentes `AGENTE`/`COMMERCIAL_AGENT` activos con correo). Notifica al correo del agente con los datos de la cotización. Estado del aviso: `PENDING → SENDING → ACCEPTED | FAILED`. `ACCEPTED` significa que SMTP aceptó el mensaje, no entrega en buzón. Reclamo atómico: reintentos concurrentes (`POST /quotes/leads/:id/notify-agent`) no duplican. Reasignar notifica al nuevo agente; repetir la misma asignación no reenvía. `GET /quotes/leads` (≥65, sin datos personales) y `GET /quotes/leads/:id` (≥70).
- `utils/email.js`: `sendQuoteAssignmentEmail` (falla explícito `SMTP_NOT_CONFIGURED`; nunca finge envío).
- `services/glv-forms/Code.gs`: cotizaciones entran en `gosBridge_` (`/quotes/intake`, misma `GLV_GOS_BRIDGE_SECRET`, mismos estados `PENDING`/`CONFIG_MISSING`/`SENT`; nuevo `REJECTED` para 400/409/413 definitivos, visible en `pendingRegistrationsReport`). Incluidas en `retryPendingGOS_`. Correos extraídos a `deliverMails_`: para cotizaciones el aviso a `serviciosglvsas@gmail.com` sale primero, luego contabilidad y solicitante, y GOS se llama después de los avisos, de modo que GOS caído/lento no afecta el aviso. Registro en `Registro de envíos`: «Aceptado por MailApp; recepción en buzón pendiente de comprobar» (no se atribuye entrega en buzón). Nuevo `retryPendingNotices()` (solo dueño): completa avisos diferidos por cuota (`WAIT_QUOTA`) enviando solo correos aún pendientes; `SENT` no se reenvía, `SENDING`/`UNKNOWN` quedan en revisión manual. Nuevo `backfillQuoteLeadsGOS({apply,limit})` (solo dueño; por defecto solo cuenta): marca cotizaciones anteriores sin estado GOS para entregarlas con `retryPendingGOS`, sin tocar estados de correo (no reenvía avisos ya aceptados).
- `assets/js/glv-forms.js`: para tipos de cotización añade `utm_*` de la URL cuando existen; `cotizacion.html` e `index.html` suben el parámetro de versión del script. `registro-clientes.html` no se modificó.
- No existe interfaz de GOS para esta lista (el repositorio no incluye el frontend de GOS): la asignación y consulta quedan disponibles por API. Decisión: tabla propia `quote_leads` en vez de insertar en `clients` (evita mezclar solicitudes comerciales con expedientes KYC).
- Sin cambios en KYC/proveedores, sus permisos ni sus claves.

### Pruebas (Node 24.22.3, Chromium, datos ficticios)
| Comando | Resultado |
|---|---|
| `node --test tests/glv-forms.test.cjs` | 38/38 (29 previas + 9 nuevas: 5 variantes, GOS caído, sin clave, rechazo definitivo, fallo de correo, cuota, backfill, backfill sin clave, concurrencia) |
| `cd glv-connect/backend && npm test` | 370/370, incluye `quotes-intake` (9) y `quotes-e2e` (Code.gs real → receptor real → asignación → aviso, 5 variantes) |
| `npm run test:pwa` | 2/2 |
| `npm run test:pwa-browser` | OK (`estructura-corporativa` 8/8 y regresión de portada) |
| `npm run test:forms-browser` | OK (registro-clientes y cotización) |
| `npm run test:gacc`, `npm run test:suppliers` | OK (GACC 7/7 + 24 grupos de navegador; proveedores 900/900 iteraciones) |

Nota de entorno: `better-sqlite3@9` no compila en Node 24 en este ejecutor; para correr el backend se instaló `better-sqlite3@12` con `--no-save` (sin cambios en `package.json`/lock). Para Chromium: `npm i --no-save playwright-core` en un directorio temporal y `PLAYWRIGHT_CORE`/`CHROME_PATH`.

### Requisitos de activación (no ejecutados)
**Railway (GOS)** — hoy producción no lista `KYC_BRIDGE_SECRET` ni `SUPPLIER_BRIDGE_SECRET`; esta entrega añade `QUOTE_BRIDGE_SECRET`:
1. Generar un secreto aleatorio ≥32 caracteres y definir `KYC_BRIDGE_SECRET`, `SUPPLIER_BRIDGE_SECRET` y `QUOTE_BRIDGE_SECRET`. Como `Code.gs` usa una sola propiedad (`GLV_GOS_BRIDGE_SECRET`), los tres deben llevar el mismo valor (o añadir propiedades separadas en `Code.gs`). Confirmar también `PII_ENCRYPTION_KEY`, `SMTP_HOST/PORT/USER/PASS`, `MAIL_FROM`.
2. Desplegar este SHA (la tabla `quote_leads` se crea al arrancar). Verificar: `POST /quotes/intake` sin encabezado → 401.
**Apps Script** (después de GOS):
3. Pegar `Code.gs`; propiedades `GLV_GOS_BRIDGE_SECRET` (mismo valor), `GLV_GOS_URL`, `GLV_GOS_ALLOWED_HOST`, `GLV_GOS_BRIDGE=ENABLED` y `GLV_GOS_ISOLATED=YES` (TEST) o `GLV_GOS_LIVE_APPROVED=YES` (LIVE); autorizar `script.external_request`.
4. Probar en TEST con una solicitud `PRUEBA TÉCNICA` desde la cuenta del dueño: fila en `Cotizaciones` con `Estado GOS=SENT`, lead `UNASSIGNED` en `GET /quotes/leads`, aviso en `Registro de envíos` y comprobar manualmente el buzón de serviciosglvsas@gmail.com.
5. Instalar disparadores temporales del dueño para `retryPendingGOS_` y `retryPendingNotices_`.
6. Recuperación histórica: ejecutar `backfillQuoteLeadsGOS()` (solo cuenta), revisar, luego `backfillQuoteLeadsGOS({apply:true,limit:50})` y `retryPendingGOS()`.
7. En GOS, asignar un agente de prueba con `PATCH /quotes/leads/:id/assign` y comprobar su buzón (la aceptación SMTP no prueba entrega).
**Orden:** configurar secretos → desplegar GOS → publicar `Code.gs` → prueba TEST → activar LIVE. Reversión: `GLV_GOS_BRIDGE` distinto de `ENABLED` (los avisos por correo continúan) o quitar `QUOTE_BRIDGE_SECRET` (401, el puente deja `PENDING`).

### No verificado / pendiente
Producción **no** declarada operativa. Sin probar: hoja y MailApp reales, SMTP real, entrega en buzón, staging, Railway real, interfaz de GOS para asignar (no existe en este repositorio), traducciones, mapeo exacto de cantidad/destino de `sheep`/`eggs`/`catalog` (se usan `_summary`/`_product` y claves candidatas; ajustar tras ver datos reales).

## Cobertura PWA de cotizacion.html (PR179, auditado af98ffb)

- **SHA del código:** `aa92a5b` (sobre `af98ffb`).
- **Archivos:** `cotizacion.html` (botón de escritorio en la barra, botón de hamburguesa con panel acotado y botón dentro del menú móvil, guía integrada en el flujo y cerrable, script de instalación), `tests/cotizacion-pwa-browser.test.mjs` (nuevo), `package.json` (`test:pwa-browser` incluye la prueba nueva).
- **Comportamiento:** el prompt nativo (`beforeinstallprompt`) solo se usa tras el clic. Sin prompt se muestra una guía breve no bloqueante: pasos de Safari para iPhone, iPad e iPadOS de escritorio, y una guía genérica en otros navegadores. En modo standalone y con `appinstalled` se ocultan ambos botones y la guía. Sin modal, backdrop ni capa fija a pantalla completa. El flujo de cotización (pestañas y formularios) no cambió.
- **Comandos** (Node 24.22.3, Chromium del sistema, `playwright-core` en `/tmp/pw`, fuera del repo): `npm run test:pwa` → 2/2. `npm run test:pwa-browser` → 6/6, 8/8 (estructura-corporativa) y 9/9 (cotizacion, a 1280, 390 y 320 px). `npm run test:forms-browser` → registro-clientes 3/3 viewports y cotización en panel 3/3 más cambio A→B 3/3. `npm run test:gacc` → sin fallos.
- **Nota:** un primer intento de la prueba nueva falló por una aserción mía (`overflow-x:hidden` previo del `body`); corregí la aserción para comprobar el estilo en línea. No hubo cambio de comportamiento.
- **Pendiente:** Safari real en iPhone/iPad, revisión nativa de las traducciones de la guía, `test:suppliers` y las pruebas del backend no se reejecutaron (sin cambios en ese código). Lo pendiente de activación sigue como en las secciones anteriores.
- No se hizo merge, despliegue, ni cambios en secretos, automatizaciones o webhooks.

## Validación del recorrido de registro-clientes.html (PR179, base 8646dda)

Base de código verificada: `8646dda` (incluye `ebcc822` cotizaciones/GOS, `aa92a5b` PWA en cotizacion.html). Este informe no se declara producción operativa; el SHA del commit que añade la prueba figura en el historial de la rama (`git log -1 -- glv-connect/backend/tests/registro-clientes-e2e.test.js`).

### Prueba nueva (archivo aparte, sin tocar los de cotización/PWA)
`glv-connect/backend/tests/registro-clientes-e2e.test.js`. Carga el `Code.gs` real en `vm` con hoja, MailApp, UrlFetchApp y cerrojo simulados (almacenamiento aislado por recorrido, contador `SEQ_CL_<año>` propio) y envía el payload exacto que produce `Code.gs` al receptor real `POST /clients/kyc` (SQLite en memoria). Los campos son los de los `id="k_*"` de `registro-clientes.html` (coinciden con `GLV_SCHEMA.client`). Datos `example.invalid`; ningún correo real.
Comando: `cd glv-connect/backend && RESULT_FILE=/tmp/r.json node --test tests/registro-clientes-e2e.test.js` (`REGISTRO_JOURNEYS` cambia el total).

Por recorrido se comprueba: formulario → PENDIENTE sin número, un solo correo (OTP), sin llamada al puente → confirmación → número `GLV-CL-<año>-<SEQ+1>` único → tres correos finales (interno, contabilidad, solicitante) con el número y sin el código → fila `Estado GOS=SENT` → reintentos del formulario y `retryPendingGOS_` sin envíos nuevos → receptor real: 201 y tres duplicados concurrentes 200 → exactamente 1 cliente, 1 expediente, 1 tarea y 1 evento por número. Autenticación: clave incorrecta responde 401 (cada 25 recorridos).

### Resultados (Node 24.22.3, mismo equipo, 1,9 s en total)
| Variante | Recorridos | Aprobados |
|---|---|---|
| normal | 50 | 50 |
| código inválido, código vencido y reenvío (con espera de 60 s simulada) | 50 | 50 |
| doble clic (mismo intento) y validación concurrente (cerrojo → `BUSY`) | 50 | 50 |
| fallo del puente (503) y recuperación idéntica | 50 | 50 |
| fallo del correo de confirmación (`DELIVERY_REVIEW`, mismo número, sin reenvío ciego, puente igualmente recuperado) | 50 | 50 |
| sin `GLV_GOS_BRIDGE_SECRET` (`CONFIG_MISSING`, sin llamadas) y configuración posterior | 50 | 50 |
| **Total** | **300** | **300**, 300 números únicos, 300 clientes `WEB_KYC`, 0 fallos |

Permisos (prueba adicional, aprobada): CLIENT sin vínculo recibe 403 en `/clients/leads`, `/clients/:id/kyc-data` y `/client-portal/me`; sin sesión 401; `POST /clients/kyc` sin clave 401; rol de dirección (nivel ≥65) sí consulta expediente y leads.

### Regresión (mismo código, `8646dda`)
- Backend completo `npm test`: 372/372 (incluye `quotes-intake`, `quotes-e2e`, `kyc-*` y las 2 nuevas).
- `tests/glv-forms.test.cjs` 38/38; `test:pwa` 2/2; `test:pwa-browser` 6/6, 8/8 y 9/9 (portada, estructura-corporativa, cotizacion); `test:forms-browser` OK (registro-clientes y cotización, sin capa que bloquee el formulario); `test:gacc` 7/7 + 24 grupos; `test:suppliers` OK (900/900 en los 9 escenarios de 100).
- Los tres comandos de navegador usan `PLAYWRIGHT_CORE=/tmp/pw/node_modules/playwright-core CHROME_PATH=/usr/bin/chromium` (playwright-core instalado fuera del repositorio).

### Bloqueos e impedimentos exactos
- **1500 recorridos de cotización (300 × 5): NO incluidos en este informe.** Los ejecuta la corrida 47450316073 sobre su propio archivo; al cerrar esta entrega no había commit suyo en la rama, así que no se reutilizan resultados ni se declaran conteos. Cuando publique su SHA, sus totales deben añadirse a su sección del informe.
- `better-sqlite3@9` no compila en Node 24 (`npm ci` falla): el backend se ejecutó con `better-sqlite3@12` instalado con `--no-save`; `package.json` y el lock no cambiaron. Falta confirmar en CI o con la versión de Node del proyecto.
- Apps Script real, MailApp, Railway, buzón real, Safari real y staging: sin acceso, no probados. Las pruebas son con simuladores.

### Pruebas controladas posteriores al despliegue (preparadas, NO ejecutadas)
Requisito previo: secuencia de secretos y publicación descrita en la sección de PR179 (`GLV_GOS_BRIDGE_SECRET` = `KYC_BRIDGE_SECRET` = `QUOTE_BRIDGE_SECRET` en Railway, `Code.gs` publicado y autorizado). Usar un único buzón controlado del propietario; no más de una solicitud por ruta.
1. **Alta** (`https://glvservicesexp.com/registro-clientes`): completar con datos ficticios y el correo del propietario → llega el código al buzón real → confirmarlo → anotar el número `GLV-CL-…`. Verificar: hoja `Clientes` con `Estado GOS=SENT`; en GOS `GET /clients/leads` muestra un solo cliente con ese número, expediente en `/clients/:id/kyc-data` y una tarea `KYC REVIEW REQUIRED — <número>`; llegaron en el buzón el aviso interno, el de contabilidad y la confirmación al solicitante (MailApp solo prueba aceptación, no entrega: confirmar visualmente).
2. **Cotización** (`/cotizacion`): enviar una con el mismo buzón → un lead `quote_leads` sin agente; aviso a `serviciosglvsas@gmail.com` visible en el buzón; asignar manualmente por `PATCH /quotes/leads/:id/assign` y comprobar el correo al agente (sin interfaz GOS en este repositorio todavía).
3. Si algo falta: `retryPendingGOS()` y `retryPendingNotices()` desde el editor; no repetir envíos a clientes reales.

## Validación del recorrido comercial completo de cotizaciones (PR179)

**Código:** `7731d04` (mapeo real de campos, 1500 recorridos, interfaz GOS) integrado con los commits de la ejecución PWA `aa92a5b`, `8646dda` y `5905268` mediante el merge `790b703`. Este informe se publica en el commit siguiente. Sin merge a `main`, sin despliegue, sin cambios de secretos, automatizaciones ni webhooks.

### Defecto encontrado al contrastar con los campos reales de los formularios
`GLV_QUOTE_MAP` de `Code.gs` buscaba claves que los formularios no envían (`ov_producto`, `ov_cantidad`, `ov_destino`, `ov_pais`, `eg_producto`, `eg_cantidad`, `eg_destino`, `eg_pais`, `m_cantidad`, `cantidad`). Los formularios reales envían `ov_a` (animales), `ov_d` (destino), `ov_r` (raza), `eg_fcl`, `eg_tipo`, `_summary` (con la línea «Mercado:»), `m_d`, `_product` y, en la portada, `division`/`destino`/`mensaje`. Con el mapeo anterior, en ovinos y huevos el lead llegaba sin cantidad ni destino. Corregido: ovinos `quantity=ov_a`, `destination=ov_d`; huevos `quantity=eg_fcl + " FCL"` y destino tomado de «Mercado:» en `_summary`; catálogo y portada usan `m_d`/`destino`. La portada y el catálogo no tienen campo de cantidad; la cantidad queda en `mensaje`/`m_d` (texto libre) y en el cuerpo cifrado completo del lead. No se modificó ningún HTML.

### Pruebas ejecutadas (Node 22.23.5, dependencias del lockfile con `npm ci`, Chromium del sistema; datos ficticios `example.invalid`; correo simulado)
`glv-connect/backend/tests/quotes-journeys.test.js`: **1500 recorridos aislados, 1500 aprobados, 0 fallos**.

| Variante | Recorridos | limpio | GOS 503 | GOS red | recibo perdido | cuota correo | clave ausente | correo interno falla |
|---|---|---|---|---|---|---|---|---|
| general (`quote`) | 300 | 43 | 43 | 43 | 43 | 43 | 43 | 42 |
| ovinos (`sheep`) | 300 | 43 | 43 | 43 | 43 | 43 | 43 | 42 |
| huevos (`eggs`) | 300 | 43 | 43 | 43 | 43 | 43 | 43 | 42 |
| catálogo (`catalog`) | 300 | 43 | 43 | 43 | 43 | 43 | 43 | 42 |
| inicio (`home`) | 300 | 43 | 43 | 43 | 43 | 43 | 43 | 42 |
| **Total** | **1500** | | | | | | | |

Cada recorrido, con una instancia nueva de `Code.gs` y claves de formulario verificadas contra el HTML publicado (`cotizacion.html`, `index.html`): firma y envío → fila única en `Cotizaciones` → un solo aviso interno a `serviciosglvsas@gmail.com` (nunca duplicado) → puente con la falla inducida y su recuperación → receptor real `POST /quotes/intake` (envíos que llegaron + repetición concurrente: exactamente una creación, el resto `duplicate`; contenido distinto → 409; clave incorrecta → 401) → **un único lead visible** en GOS, sin agente → permisos (COMPLIANCE ve el listado sin correo y no ve contacto ni asigna; agente sin correo rechazado) → asignación manual por el director con solicitudes concurrentes → exactamente un aviso al agente (cada 7.º recorrido con fallo SMTP inducido y recuperación por `notify-agent`) → un reintento posterior no duplica. Totales finales: 1500 leads únicos y 1500 avisos a agente (uno por lead). El 14 % de recorridos con «correo interno falla» deja el registro en REVISIÓN manual (no hay reenvío automático, por diseño) y el lead llega igualmente a GOS.

Otras suites en el árbol integrado: backend por archivo 376 aprobadas / 0 fallos (incluye `quotes-intake` 9, `quotes-e2e` 1, `registro-clientes-e2e` 2, `kyc-*`, proveedores); `tests/glv-forms.test.cjs` 38/38; `npm run test:pwa` 2/2; navegador: `pwa-install-browser` 6/6, `estructura-corporativa-pwa-browser` 8/8, `cotizacion-pwa-browser` 9/9, `gacc-presence-browser` 24 grupos, `registro-clientes-verification-browser` 3 viewports, `cotizacion-quote-panel-browser` 3 viewports. `vite build` del frontend OK.

### Interfaz GOS (antes solo API)
- Ruta: menú lateral **«Leads de cotización»** (vista `quote-leads`, `QuoteLeadsPanel.jsx`), visible para los roles GOS existentes.
- Consulta: COMPLIANCE y superiores (nivel 65+): listado con filtros por GLV/empresa, estado y tipo, sin correo ni teléfono. Detalle con contacto y asignación: nivel 70+ (`COMMERCIAL_DIRECTOR` y superiores).
- Asignación manual: seleccionar agente activo con correo corporativo → «Asignar y avisar» (`PATCH /quotes/leads/:id/assign`) → estado del aviso visible (Aceptado por SMTP / Falló) y botón «Reintentar aviso» (`POST …/notify-agent`). «Aceptado» no prueba entrega en el buzón.
- API añadida: `GET /quotes/leads?q=&status=&kind=` y `GET /quotes/agents` (nivel 70+). No se probó la pantalla en un navegador contra un backend real; solo compila (`vite build`) y su API se prueba por separado.

### Impedimentos y limitaciones exactos
- **Versión de Node:** el proyecto no fija `.nvmrc`; CI usa Node 20 (`validate-pr`, `build-frontend`) y 22 (`forms-validation`); `nixpacks.toml` usa `nodejs_20`. Node 20 no está en este ejecutor. En Node 24, `better-sqlite3@9.6.0` no compila; en Node 22.23.5 `npm ci` con el lockfile sí funciona y es lo usado aquí. La ejecución previa de Node 24 con `better-sqlite3@12 --no-save` queda sustituida por esta.
- `node --test tests/*.test.js` (ejecutor de Node 22) falla en siete archivos antiguos con «Unable to deserialize cloned data» por el volumen de registro de peticiones; no es un fallo de aserciones (ejecutados uno a uno pasan). La prueba nueva silencia ese registro para no agravar el problema.
- Apps Script, hoja, MailApp, SMTP y GOS son simulados: no se probó entrega real en buzón, ni staging, ni `glvservicesexp.com`. Safari real sigue sin probarse. Producción NO se declara operativa.

### Pasos verificables en staging (no ejecutados)
1. En Railway (staging): `QUOTE_BRIDGE_SECRET`, `KYC_BRIDGE_SECRET` y `SUPPLIER_BRIDGE_SECRET` con el mismo valor ≥32 caracteres que `GLV_GOS_BRIDGE_SECRET` de Apps Script, más SMTP y `PII_ENCRYPTION_KEY`. Publicar primero el backend GOS y después `Code.gs`.
2. Enviar UNA cotización controlada por cada variante (general, ovinos, huevos, catálogo, inicio) con datos ficticios y correo propio. Comprobar fila en `Cotizaciones`, estado GOS `SENT`, aviso en `serviciosglvsas@gmail.com` (la entrega en buzón se confirma mirando el buzón, no el registro).
3. Entrar a GOS → «Leads de cotización»: ver un único lead «Sin asignar» con producto, cantidad, destino y UTM; asignar un agente de prueba con correo propio; comprobar «Aceptado por SMTP» y el correo recibido; repetir «Asignar» y «Reintentar aviso» y confirmar que no llega un segundo correo.
4. Producción: solo una cotización controlada, sin envíos masivos, tras superar staging.

---

## Transición de despliegue Railway ↔ Apps Script (PR179)

Base: `fbf360e`. El SHA del commit de código se registra en el comentario del PR (un commit no puede contener su propio SHA). Archivos: `services/glv-forms/Code.gs`, `tests/glv-forms.test.cjs`, este informe. Los HTML, PWA y el backend no cambiaron en esta entrega.

### Cambios en el emisor (`Code.gs`)
- `gosBridge_` ya no retorna en silencio cuando el puente está apagado o sin aprobar (`GLV_GOS_BRIDGE`, modo, URL/host). Toda alta verificada (cliente/proveedor) y toda cotización queda en `CONFIG_MISSING` (columna Y) con motivo en «Registro de envíos»: `BRIDGE_NOT_ENABLED` o `BRIDGE_SECRET_MISSING`. No se hace ninguna llamada sin puente ni credencial. **No hay bypass de autenticación.**
- Receptor anterior sin la ruta nueva (404/405) o clave rechazada (401/403): la fila sigue `PENDING`, el motivo queda visible (`BRIDGE_ROUTE_UNAVAILABLE_HTTP_*`, `BRIDGE_AUTH_REJECTED_HTTP_*`) y `retryPendingGOS` reintenta con el cuerpo idéntico. El receptor es idempotente por `retry_id`, así que no duplica leads, expedientes ni tareas.
- `retryPendingGOS` devuelve `bridgeDisabled:true` / `configMissing:true` sin enviar nada y conserva las filas.
- Nueva `backfillRegistrationsGOS({apply,limit})` (solo propietario; por defecto solo cuenta): marca históricos sin estado GOS de Clientes/Proveedores **verificados** y Cotizaciones. Las altas sin verificar no entran. No toca el estado de correo: no reenvía avisos.
- El correo interno sigue independiente de GOS (en cotizaciones sale primero; GOS se llama después). Una prueba nueva lo comprueba con la red caída.
- Efecto a revisar: filas creadas mientras el puente estuvo apagado ahora quedan `CONFIG_MISSING` y se entregarán al activar el puente; antes eran históricos que no se importaban. Si algún alta antigua no debe ir a GOS, limpiar la columna Y antes de activar.

### Pruebas (Node 24.22.3; backend con `better-sqlite3@12` instalado con `--no-save`, sin tocar `package.json` ni el lock)
| Comando | Resultado |
|---|---|
| `node --test tests/glv-forms.test.cjs` | 41/41 (3 nuevas + 3 ajustadas) |
| `npm run test:pwa` | 2/2 |
| backend `quotes-journeys` (1500 recorridos) | 6/6 |
| backend `quotes-e2e`, `quotes-intake`, `registro-clientes-e2e`, `kyc-bridge-auth` | 1/1, 9/9, 2/2, 5/5 |

Pruebas nuevas: **orden A** (Code.gs primero: puente apagado → sin clave → receptor anterior 404 → clave rechazada 401 → receptor nuevo; 7 variantes, una entrada por solicitud, 0 correos extra); **orden B** (receptor primero: históricos sin estado, dry-run, `apply`, idempotencia, no verificados excluidos, permiso de propietario); aviso interno independiente.
Ajustadas: tres pruebas asumían que con el puente apagado la fila quedaba sin estado.
No reejecutadas en esta entrega (sin cambios en HTML/PWA): pruebas de navegador (`test:pwa-browser`, `test:forms-browser`, `test:gacc`) y `test:suppliers`.

### SMTP no habilitado (estado visible)
- Aviso al agente (GOS): sin `SMTP_USER`/`SMTP_PASS` la asignación se conserva, `agent_notify_state=FAILED` con `agent_notify_error=SMTP_NOT_CONFIGURED`; «Reintentar aviso» lo reenvía tras configurar SMTP. Nunca se muestra como enviado.
- Aviso interno y de solicitante (MailApp): `SENT` = aceptado por MailApp, no entrega en buzón; cuota agotada = `WAIT_QUOTA`, completado con `retryPendingNotices()`.

### Secuencia para staging y producción
1. Mismo valor ≥32 caracteres en Railway (`KYC_BRIDGE_SECRET`, `SUPPLIER_BRIDGE_SECRET`, `QUOTE_BRIDGE_SECRET`) y en Apps Script `GLV_GOS_BRIDGE_SECRET` (o añadir propiedades separadas). No pegar secretos en tickets ni logs.
2. **Camino recomendado:** publicar `Code.gs` primero con `GLV_GOS_BRIDGE` ≠ `ENABLED`: todo queda `CONFIG_MISSING`, nada se pierde. Después publicar GOS (Railway) y verificar `POST /quotes/intake` sin clave → 401. Luego configurar la clave, activar el puente y ejecutar `retryPendingGOS()` hasta `processed:0`.
3. **Si Railway va primero:** el Code.gs anterior no marca nada; tras publicar el nuevo, ejecutar `backfillRegistrationsGOS()` (dry-run), revisar conteos, luego `{apply:true}` y `retryPendingGOS()`.
4. Verificar con `pendingRegistrationsReport()` (sin datos personales) que no queden `PENDING`/`CONFIG_MISSING`/`REJECTED`, y en GOS «Leads de cotización» y Leads/KYC: una entrada por solicitud.
5. Prueba controlada: una cotización y un alta propias, verificando GOS y el buzón real.

### Reversión
Poner `GLV_GOS_BRIDGE` ≠ `ENABLED` (o retirar la clave): las filas pasan a `CONFIG_MISSING` y se conservan; no se pierden ni se envían. Volver a una versión anterior de Code.gs deja los registros en la hoja con su estado; recuperarlos con `backfillRegistrationsGOS`. Revertir Railway no borra leads ya recibidos; Code.gs recibe 404 y mantiene `PENDING`.

### Accesos faltantes / no probado
Apps Script real, MailApp, SMTP y buzón real, Railway y secretos (no consultados ni modificados), staging, producción, Safari real. Producción no se declara operativa. Sin cambios en webhooks ni automatizaciones; sin merge ni despliegue.

## Corrección de `tests/pwa-install-behavior.test.mjs` (PR 180)

- **Base:** 96f36ec. Marcador `glv-ai-execution` verificado en el cuerpo original del comentario 7439599254 (vía API; GitHub lo oculta en la vista).
- **Causa:** expectativa obsoleta, no defecto de comportamiento. El simulador `node:vm` modelaba el DOM antiguo de `index.html` (avisos `pwa-install-hint`/`pwa-ios-hint` creados dinámicamente, botón móvil inyectado y mensaje "ya está instalado"). El marcado actual (desde PR 179/181) usa `#pwa-install-nav-btn`, `#mobInstallBtn` en `#mob-pwa-slot`, una guía en el flujo `#pwaGuide` conmutada con `hidden` y, al instalar, oculta controles. El script de `index.html` es correcto, por lo que no se modificó. Los navegadores reales ya lo confirmaban.
- **Corrección:** se reescribió la prueba con un DOM simulado fiel al marcado actual, sin omitir cobertura: `appinstalled` en las 3 plataformas, guía abierta + instalación, inicio standalone (`display-mode` y `navigator.standalone`), escritorio (botón visible, guía genérica sin evento, prompt nativo solo tras clic, uso único, rechazo/aceptación, Esc), iPhone/iPad/iPadOS escritorio (pasos Safari), menú móvil (alternar, cerrar, Esc, clic exterior, botón de instalar, sin bloqueo de scroll) y análisis estático de ausencia de modal/backdrop/overlay completo en `index`, `cotizacion`, `registro-proveedores`, `registro-clientes`, `estructura-corporativa` y `portal-clientes`.
- **Archivos:** `tests/pwa-install-behavior.test.mjs`, este informe.

### Resultados (Node 24.22.3, Chromium del runner + playwright-core temporal fuera del repo)
| Comando | Resultado |
|---|---|
| `node tests/pwa-install-behavior.test.mjs` | aprobado (25 comprobaciones) |
| `npm run test:pwa` | 2/2 |
| `tests/pwa-install-browser.test.mjs` (index) | 6/6 |
| `tests/estructura-corporativa-pwa-browser.test.mjs` | 8/8 |
| `tests/cotizacion-pwa-browser.test.mjs` | 9/9 |
| `tests/proveedores-reception-browser.test.mjs` | ejecuta, 1 registro por envío en los 3 tipos |

Equivalente a `test:pwa-browser`: las tres pruebas del script se ejecutaron individualmente y pasaron.

### Limitaciones
- `registro-clientes-verification-browser.test.mjs` y `cotizacion-quote-panel-browser.test.mjs` (`test:forms-browser`, fuera del alcance pedido) agotan el tiempo de espera (`[data-glv-verification]`, `waitForFunction`). Fallan igual sin mis cambios (verificado con `git stash`), así que no proceden de este commit; quedan pendientes de análisis. La regresión de `registro-clientes.html` se cubrió con el análisis estático (sin overlay/fixed inset) y con `npm run test:pwa`.
- Playwright no está en el repo; se instaló `playwright-core` en `/tmp` y se usó `/usr/bin/chromium`.
- No hubo merge ni despliegue.

## PWA en Registro de Proveedores y registro-clientes.html

- **SHA base:** `412853d` (el SHA del commit resultante figura en el historial de la rama).
- **Entorno:** runner GitHub Actions, Node 22, `playwright-core` instalado en `/tmp` y `/usr/bin/chromium`. Sin datos reales ni correos.
- **Hallazgo:** ambas páginas carecían de botón, menú móvil y guía de instalación.

### Cambios
- `registro-proveedores.html` y `registro-clientes.html`: se reutiliza el patrón de `cotizacion.html`: botón `#pwa-install-nav-btn` en escritorio, `#navHamburger` con panel acotado `#mobMenuOverlay` y botón `#mobInstallBtn` en móvil, guía en el flujo `#pwaGuide` (genérica y pasos Safari iPhone/iPad/iPadOS), `beforeinstallprompt` solo mediante clic, y ocultación en modo instalado o con `appinstalled`. Sin modal, backdrop ni `position:fixed` propio. El formulario, el envío y la verificación no se tocaron.
- `tests/registro-pwa-browser.test.mjs` (nuevo, 18 comprobaciones, 9 por página) y agregado a `test:pwa-browser`.
- `tests/pwa-security.test.mjs`: la expectativa antigua prohibía `beforeinstallprompt` en `registro-clientes.html`; ahora exige el contrato de instalación en ambas páginas y rechaza modal, backdrop, `fixed`/`inset:0` y bloqueo de scroll.

### Resultados
| Comando | Resultado |
|---|---|
| `npm run test:pwa` | 2/2 |
| `node tests/registro-pwa-browser.test.mjs` | 18/18 (escritorio, 320 y 390 px, iPhone, iPadOS, standalone, appinstalled, sin overlay) |
| `node tests/pwa-install-behavior.test.mjs` | aprobado |
| `node tests/glv-forms.test.cjs` | aprobado |
| `pwa-install-browser`, `cotizacion-pwa-browser`, `estructura-corporativa-pwa-browser` | 6/6, 9/9, 8/8 |

### Limitaciones
- La prueba de navegador comprueba que el formulario sigue presente y operable con la guía abierta, pero no repite el envío completo: `registro-clientes-verification-browser` y `cotizacion-quote-panel-browser` ya agotaban el tiempo de espera antes de este cambio y no se reanalizaron.
- Playwright no está en el repo; la prueba requiere `PLAYWRIGHT_CORE` y `CHROME_PATH`.
- No hubo merge ni despliegue.

---

## Instalación PWA real en Registro de Clientes y Registro de Proveedores

- **SHA base:** `bdcfbbb` (el commit de esta ejecución se publica encima en la misma rama).
- **Entorno:** runner GitHub Actions, Node 24, Chromium del sistema (`/usr/bin/chromium`), `playwright-core` instalado en `/tmp`.
- **Hallazgo:** `registro-clientes.html` y `registro-proveedores.html` no enlazaban `/manifest.webmanifest` ni registraban el service worker, así que Chromium no las ofrecía como instalables; las pruebas anteriores usaban un `beforeinstallprompt` sintético y no lo acreditaban.

### Cambios
- Ambas páginas: `<link rel="manifest" href="/manifest.webmanifest">`, `<meta name="theme-color">` y registro de `/sw.js` con `scope: "/"` al evento `load`. Se reutilizan el manifiesto y el SW publicados, sin modificarlos.
- **Service worker:** sí hacía falta inicializarlo. Su alcance `/` cubre `/registro-clientes` y `/registro-proveedores`. No cachea HTML, ni rutas `/services/glv-forms/`, `/api/`, `/gos`, `/auth`, ni peticiones no GET o de otro origen; por eso el flujo y la caché de los formularios no cambian.
- `tests/registro-pwa-installability.test.mjs` (nuevo, agregado a `test:pwa-browser`): sirve el sitio en `localhost` (contexto seguro) y valida el manifiesto servido (200, tipo, `scope`, `display`, iconos), el enlace y el scope del SW, que Chromium no reporte errores vía CDP `Page.getInstallabilityErrors`, el manifiesto que Chromium resuelve y que la caché del SW no contenga HTML ni rutas de formularios. Usa contexto persistente, porque `newContext()` es incógnito y Chromium devuelve `in-incognito`.

### Resultados
| Comando | Resultado |
|---|---|
| `node tests/registro-pwa-installability.test.mjs` | 7/7 aprobadas (manifiesto + 3 por página) |
| `npm run test:pwa` | 2/2 |
| `node tests/registro-pwa-browser.test.mjs` | 18/18 (controles, guía Safari, sin overlay, formulario intacto) |
| `pwa-install-behavior`, `pwa-install-browser`, `cotizacion-pwa-browser` | aprobadas (6/6 y 9/9 en las de navegador) |

### Limitaciones
- La instalabilidad se comprobó en Chromium sobre `localhost` (contexto seguro), no sobre el dominio de producción en HTTPS; eso requiere verificarlo tras el despliegue. Chromium no muestra el prompt nativo automáticamente; la prueba verifica la ausencia de errores de instalabilidad.
- `registro-clientes-verification-browser` busca `playwright-core` en el repo y no se pudo ejecutar; el envío y la verificación se cubren con `registro-pwa-browser` (formulario presente y operable con la guía abierta). `cotizacion.html` tampoco enlaza el manifiesto; queda fuera de este alcance.
- No hubo merge ni despliegue.

---

## Instalación PWA real en Cotizaciones

- **SHA base:** `cbd7d14` (el commit de esta ejecución se publica encima en la misma rama). Marcador `glv-ai-execution` verificado en el cuerpo original del comentario 7439751378.
- **Entorno:** runner GitHub Actions, Node 24, Chromium del sistema, `playwright-core` instalado en `/tmp`.
- **Hallazgo:** `cotizacion.html` conservaba controles y `beforeinstallprompt`, pero no enlazaba `/manifest.webmanifest` ni registraba `/sw.js`.

### Cambios
- `cotizacion.html`: `<link rel="manifest">`, `<meta name="theme-color">` y registro de `/sw.js` con `scope: "/"` al evento `load`, igual que en los dos registros. No se tocó el flujo del formulario, el manifiesto ni el service worker (que no cachea HTML, formularios, API, GOS ni auth).
- `tests/registro-pwa-installability.test.mjs`: ahora cubre `cotizacion`, `registro-proveedores` y `registro-clientes` (manifiesto servido, enlace, scope del SW, sin errores de instalabilidad CDP en `localhost`, caché sin HTML ni rutas de formularios).

### Resultados
| Comando | Resultado |
|---|---|
| `node tests/registro-pwa-installability.test.mjs` | 10/10 (manifiesto + 3 por página) |
| `npm run test:pwa` | 2/2 |
| `cotizacion-pwa-browser` | 9/9 (escritorio, menú móvil, clic, guía Safari iPhone/iPad, modo instalado, sin overlay) |
| `registro-pwa-browser` | 18/18 |
| `pwa-install-browser`, `estructura-corporativa-pwa-browser` | 6/6 y 8/8 |
| `pwa-install-behavior` | aprobada |

### Limitaciones
- Instalabilidad comprobada en `localhost`, no en el dominio de producción con HTTPS; verificar tras el despliegue. Chromium no lanza el prompt nativo por sí solo.
- `registro-clientes-verification-browser` y `cotizacion-quote-panel-browser` siguen sin ejecutarse/analizarse (ya fallaban antes).
- Playwright no está en el repo; se requiere `PLAYWRIGHT_CORE` y `CHROME_PATH`.
- No hubo merge ni despliegue.

## Ejecución sobre c7ae5cc: desbloqueo de PR 180 (verificación local)

- Marcador `glv-ai-execution` verificado en el cuerpo original del comentario 7440627307 (API de GitHub).
- SHA base: `c7ae5cc`. Entorno: Node 22.23.5 (Node 24 no compila `better-sqlite3`), datos ficticios, correo simulado.
- No hubo cambios de código: no se encontró ningún fallo reproducible.

### Validaciones `action_required`
Las ejecuciones 47532002791 (GLV forms validation) y 47532002794 (Website validation) están en `action_required`: GitHub exige aprobación manual de un mantenedor para workflows de un PR de bot. Este runner no puede aprobarlas ni relanzarlas. Se ejecutaron localmente los checks afectados:

| Check | Resultado |
|---|---|
| `node --test tests/glv-forms.test.cjs tests/gos-bridge-gateway.test.mjs` | 42/42 |
| `node --check assets/js/glv-forms.js` y `glv-forms-config.js` | OK |
| `npm run test:pwa` | 2/2 |
| `tests/pwa-install-behavior.test.mjs` | aprobada |
| Backend `tests/*.test.js` (como en CI, tras `npm ci`) | todos aprobados |
| `form-delivery-pr181.test.js` | 6/6 |
| `gos-gateway-e2e.test.js` | aprobada |

No se ejecutaron localmente los pasos en línea de `website-validation.yml` ni `build-frontend`.

### Tres formularios y reconciliación
Cubiertos solo en entorno aislado local (SQLite temporal, SMTP simulado) por `form-delivery-pr181` y `gos-gateway-e2e`: un registro por envío en `quote_leads` (cotización), `supplier_applications` (proveedor) y clientes/KYC (alta); reintentos sin duplicados; aviso al agente tras asignación manual sin reenvío. La reconciliación se probó sobre una base temporal con fila ficticia: conserva código y hora originales, no duplica y no envía correos. No existe modo "dry-run" de solo lectura en `scripts/reconcile-pr181.js`; no se añadió en esta ejecución.

### Bloqueos exactos y pasos restantes
1. Un mantenedor debe aprobar las dos ejecuciones `action_required` en la pestaña Actions.
2. Staging real: faltan credenciales de Railway, Mailpit y la copia aislada de Apps Script (el runner no tiene ninguno). Después ejecutar `tests/e2e/staging-bridge-rehearsal.mjs`.
3. Reconciliación sobre datos reales: requiere una copia de la base de producción; sin ella no se verificó.
4. Instalabilidad PWA en HTTPS real y Safari: tras el despliegue autorizado.
5. No se hizo merge, despliegue ni cambios de webhooks o secretos.
