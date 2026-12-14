# Auditoría de seguridad — 2026-12-07

Alcance: `backend/` (Node 18 + Express 4 + better-sqlite3), con lectura completa de
`routes/`, `middleware/`, `services/`, `storage/`, `utils/`, `ai/` y los puntos de
`db/database.js` que tocan credenciales y semillas. No se modificó ningún archivo.

Quedan fuera por indicación previa: la autenticación solo por cookie `glv_token`,
el `fallbackPermissions` por nivel de rol, las 80 columnas de dinero en REAL y
`services/money.js`.

## Resumen

| Severidad | Hallazgos |
|-----------|-----------|
| CRÍTICO   | 0 |
| ALTO      | 2 |
| MEDIO     | 3 |
| BAJO      | 6 |
| **Total** | **11** |

**La frase que debería leer quien decide:** no hay inyección SQL —se revisó cada
plantilla de SQL con interpolación y todas usan listas blancas de columnas o
nombres de tabla literales—, pero sí hay dos caminos por los que una cuenta
interna de bajo privilegio se convierte en SUPER_ADMIN: `MEDIA_MANAGER` (nivel 35)
puede plantar JavaScript que se ejecuta en el origen de la aplicación a través de
`GET /media/proxy`, y `CORPORATE_ADMIN` puede ascenderse a sí mismo a `SUPER_ADMIN`
con una sola llamada a `PATCH /admin/users/:id`. Ambos anulan de golpe todo el eje
de permisos que el resto del sistema construye con cuidado.

## Hallazgos

### 1. `/media/proxy` sirve SVG subido por un usuario desde el origen de la aplicación — ALTO

- **Dónde:** `backend/routes/media.js:539-576` (el proxy), `backend/routes/media.js:71-78`
  (validación de SVG), `backend/routes/media.js:104-115` (MIME permitidos),
  `backend/routes/media.js:40-44` (`requireMediaWrite`)
- **Qué pasa:** el escáner anti-XSS de los SVG solo inspecciona los primeros 4096 bytes
  del archivo (`buffer.slice(0, 4096)`), y `GET /media/proxy` descarga cualquier objeto de
  R2 y lo reemite al navegador copiando el `Content-Type` original (`image/svg+xml`) sin
  `Content-Disposition`, sin `X-Content-Type-Options: nosniff` y sin CSP —el proyecto no
  usa `helmet` ni define cabeceras de seguridad en `server.js`. El resultado es un SVG
  arbitrario servido desde el mismo origen que la SPA.
- **Cómo se explota:**
  1. Con una cuenta `MEDIA_MANAGER` (nivel 35, el rol interno más bajo con escritura de
     medios; `requireMediaWrite` lo admite explícitamente), `POST /media/upload` con
     `category=branding/logos` y un fichero `logo.svg` de `Content-Type: image/svg+xml`
     construido así: `<svg xmlns="http://www.w3.org/2000/svg">` + un comentario XML de
     relleno de >4096 bytes + `<script>fetch('/admin/users')…</script>`. Pesa menos de 2 MB,
     así que no se reconvierte a WebP y se almacena tal cual. `validateUploadSecurity`
     no ve el `<script>` porque está más allá del byte 4096.
  2. La respuesta devuelve `public_url` (p. ej. `https://<bucket>.<cuenta>.r2.cloudflarestorage.com/branding/logos/2026/12/logo-ab12cd34.svg`).
  3. Se hace que una víctima autenticada —hasta `SUPER_ADMIN`— abra
     `GET /media/proxy?url=<esa URL codificada>` desde dentro de la aplicación (enlace en
     una nota, una tarea o un `file_ref`; al ser same-site la cookie `glv_token` viaja
     incluso con `sameSite=strict`). El proxy exige solo `requireMediaAccess` (nivel ≥ 40),
     que cualquier usuario interno cumple.
  4. El script corre en el origen de la aplicación: la cookie es `httpOnly`, pero el
     script no la necesita —hace peticiones autenticadas con las credenciales del
     navegador y puede, por ejemplo, llamar a `PATCH /admin/users/:id` con el rol de la
     víctima.
  Precondición: que los objetos de R2 sean legibles sin firmar, que es la razón de ser de
  `/media/proxy` según su propio comentario («bypasses browser CORS for PDF base64»).
- **Cómo se repara:** en `/media/proxy`, no copiar el `Content-Type` del upstream: forzar una
  lista blanca (`image/jpeg`, `image/png`, `image/webp`, `image/gif`, `application/pdf`) y
  responder 415 para cualquier otro; añadir `X-Content-Type-Options: nosniff` y
  `Content-Disposition: attachment` a esa respuesta. Dejar de aceptar `image/svg+xml` en
  `ALLOWED_MIMES`, o rasterizarlo con `sharp` antes de almacenarlo. Añadir `helmet` con una
  CSP restrictiva en `server.js`. Y, en todo caso, escanear el buffer completo en
  `validateUploadSecurity` en lugar de los primeros 4096 bytes.

### 2. `CORPORATE_ADMIN` se asciende a `SUPER_ADMIN` por `PATCH /admin/users/:id` — ALTO

- **Dónde:** `backend/routes/admin.js:62-77` (y el mismo defecto en `routes/admin.js:25-59`)
- **Qué pasa:** `/admin` está protegido por `requireAdmin`, que admite `SUPER_ADMIN` **y**
  `CORPORATE_ADMIN`. La única salvaguarda del endpoint (línea 67-70) impide *modificar* a un
  `SUPER_ADMIN` existente, pero no impide *asignar* el rol `SUPER_ADMIN`: `role` se valida
  únicamente contra `ALL_ROLES`, que lo incluye. `SUPER_ADMIN` es el rol que cortocircuita
  todas las comprobaciones posteriores (`rbac.requirePermission` línea 49,
  `permissionAccess.userCan` línea 87, `resolveUserModules`), además de los guardias de
  nivel 90/100 de `routes/access.js` y `DELETE /clients/:id`.
- **Cómo se explota:** con sesión de `CORPORATE_ADMIN` (id propio = 7):
  `PATCH /admin/users/7` con cuerpo `{"role":"SUPER_ADMIN"}`. El objetivo no es un
  `SUPER_ADMIN`, así que la condición de la línea 67 es falsa y el UPDATE se aplica.
  `middleware/auth.js` relee el rol de la BD en cada petición, de modo que el ascenso es
  efectivo en la petición siguiente, sin necesidad de volver a iniciar sesión. Variante
  equivalente: `POST /admin/users` con `{"role":"SUPER_ADMIN", …}` para crear una cuenta
  nueva con control total.
- **Cómo se repara:** en ambos manejadores, rechazar `role === "SUPER_ADMIN"` cuando
  `req.user.role !== "SUPER_ADMIN"`, y rechazar también que un usuario modifique su propio
  `role` (la rotación del propio rol no es una operación legítima de administración).
  Conviene además registrar el cambio de rol en `audit_log` con el valor anterior y el
  nuevo; hoy solo se guarda `updated_user:<username>` (línea 72-74), que no deja ver que
  hubo una escalada.

### 3. Firma electrónica SST atribuible a cualquier tercero — MEDIO

- **Dónde:** `backend/routes/sst.js:414-430`, `backend/services/occupationalSafety.js:182-207`
- **Qué pasa:** `POST /sst/sign` exige solo el permiso `sst.CREAR` y toma `signer_name`,
  `signer_role`, `signer_document`, `signer_position`, `entity_type` y `entity_id`
  directamente del cuerpo, sin validar que la persona nombrada sea quien firma ni que la
  entidad exista. `user_id` sí se toma de `req.user.id`, pero `signaturesOf`
  (`occupationalSafety.js:203-207`) no devuelve ese campo, así que por la API no se
  distingue una firma legítima de una fabricada.
- **Cómo se explota:** cualquier usuario con `sst.CREAR`:
  `POST /sst/sign` con `{"entity_type":"sst_ppe_delivery","entity_id":41,"signer_role":"DIRECTOR",
  "signer_name":"Misael Valencia Barahona","document_hash":"<sha256 cualquiera>"}`.
  La entrega queda marcada `signed = 1` (línea 423-425) y
  `GET /sst/signatures/sst_ppe_delivery/41` muestra la firma del director. En un módulo de
  seguridad y salud en el trabajo esto es prueba documental ante una autoridad.
- **Cómo se repara:** derivar `signer_name`, `signer_document` y `signer_position` del
  usuario autenticado (o de un registro de trabajador explícito que el usuario tenga
  autorización para representar), exigir `sst.APROBAR` para firmar en nombre de un rol
  directivo, validar que `(entity_type, entity_id)` existe en la tabla correspondiente, e
  incluir `user_id` y el nombre del usuario que registró la firma en la respuesta de
  `signaturesOf`.

### 4. El bloqueo de inicio de sesión se puede eludir rotando la IP de origen — MEDIO

- **Dónde:** `backend/routes/auth.js:91-112` (clave del bloqueo en la línea 97),
  `backend/middleware/rateLimiter.js:61-64`
- **Qué pasa:** el contador de intentos fallidos se guarda bajo `identifier = "<ip>:<username>"`,
  es decir **por par IP-usuario**, no por cuenta. `POST /auth/login` tampoco lleva
  `authLimiter` (sí lo lleva `/auth/forgot-password`, línea 181), y el único límite que
  aplica es el `apiLimiter` global de 500 peticiones por minuto y por IP.
- **Cómo se explota:** desde N orígenes distintos (proxies residenciales, Tor, o cualquier
  red con salida múltiple), 4 intentos de `POST /auth/login` por IP contra la misma cuenta
  —`{"username":"mvalencia","password":"…"}`— nunca alcanzan los 5 intentos que disparan el
  bloqueo de 15 minutos, y 500 req/min por IP dejan un presupuesto muy holgado. No existe
  ningún contador por cuenta que frene el relleno de credenciales distribuido, ni ninguna
  señal que lo delate: `LOGIN_BRUTE_FORCE_BLOCKED` solo se registra cuando el bloqueo
  dispara (línea 100-103), y nunca dispara.
- **Cómo se repara:** añadir un segundo contador con clave `username` únicamente (p. ej.
  bloqueo progresivo tras 10 fallos en 15 minutos, independientemente del origen), montar
  `authLimiter` también en `POST /auth/login`, y registrar en `audit_log` cada fallo con la
  IP para que el intento distribuido sea visible.

### 5. La IP del registro de auditoría se toma de `X-Forwarded-For` sin validar — MEDIO

- **Dónde:** `backend/routes/_helpers.js:21`, `backend/routes/portOps.js:23`,
  `backend/routes/clientReports.js:20`, `backend/routes/clients.js:91`,
  `backend/routes/registration.js:208`
- **Qué pasa:** estos puntos construyen la IP como
  `(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim()`, es decir el
  elemento **más a la izquierda** de la cadena, que es precisamente el que escribe el
  cliente. `server.js:155` configura `trust proxy: 1`, así que `req.ip` sí es correcto —pero
  no es el valor que se usa. El efecto es que todo el registro de auditoría de los módulos
  que pasan por `_helpers.audit` (operación portuaria, SST, aranceles, factura
  electrónica, torre de control, soporte documental, núcleo de gestión, columna de
  operaciones, agro, ganadería, reportes a cliente) lleva una IP elegida por quien actúa.
- **Cómo se explota:** cualquier acción de escritura con la cabecera
  `X-Forwarded-For: 203.0.113.9` —por ejemplo `POST /port-ops/loading-orders/12/annul`—
  queda asentada en `audit_log.ip` como `203.0.113.9`. El atacante se atribuye la acción a
  una IP de un compañero o de un tercero y la traza queda inservible para una
  investigación.
- **Cómo se repara:** usar `req.ip` en los cinco sitios (Express ya resuelve el salto de
  confianza correcto con `trust proxy: 1`). Si se quiere conservar la cadena completa, hay
  que guardarla en un campo aparte, marcada como no fiable, y nunca como la IP
  canónica del asiento.

### 6. `PUT /profile/me` acepta cualquier `email` y permite colisionarlo con el de otro usuario — BAJO

- **Dónde:** `backend/routes/profile.js:38-75` (líneas 67-74), tabla `users` sin índice
  único sobre `email`
- **Qué pasa:** el endpoint escribe `users.email` con el valor del cuerpo sin validar
  formato ni comprobar unicidad. `POST /auth/forgot-password`
  (`routes/auth.js:188`) resuelve la cuenta con
  `SELECT … FROM users WHERE email = ? AND active = 1` y un `.get()`, que devuelve una sola
  fila de las que coincidan.
- **Cómo se explota:** un usuario interno (p. ej. `agent.silva`, id bajo) hace
  `PUT /profile/me` con `{"email":"mvalencia@glvglobalfoodservices.com"}`. A partir de ahí,
  cuando el `SUPER_ADMIN` pide recuperar su contraseña, la consulta puede resolver la fila
  del atacante: el token se emite para la cuenta del atacante y el correo sale hacia el
  buzón del administrador, de modo que el administrador queda sin forma de recuperar su
  cuenta por este canal mientras la colisión exista. El mismo campo vacío queda
  sin validar (`email || null`), así que también se puede borrar el correo de la propia
  cuenta y perder la recuperación.
- **Cómo se repara:** validar el formato con la misma expresión que usa
  `routes/client-portal.js:62`, normalizar a minúsculas, comprobar que ningún otro
  `users.id` tiene ese correo antes de escribir (y añadir un índice
  `UNIQUE` sobre `users(email)` en una migración), y resolver
  `/auth/forgot-password` con `.all()` rechazando el caso de más de una coincidencia.

### 7. `REGISTRATION_CODE_SECRET` tiene un valor por defecto escrito en el código — BAJO

- **Dónde:** `backend/routes/registration.js:24-26`
- **Qué pasa:** `codeSecret()` cae a la cadena literal
  `"glv-reg-default-dev-secret-change-in-production"` si la variable no está puesta.
  A diferencia de `JWT_SECRET` (`server.js:16-30`), de `KYC_BRIDGE_SECRET`
  (`routes/clients.js:46-52`) y de los dos secretos del puente de Apps Script, aquí no hay
  ninguna comprobación de arranque que falle en producción: `.env.example` deja
  `REGISTRATION_CODE_SECRET=` vacío, de modo que un despliegue que copie el ejemplo
  arranca firmando los códigos de verificación del registro público con un secreto que está
  en el repositorio.
- **Cómo se explota:** no hay un camino directo de explotación —el hash HMAC vive en
  `registration_codes.code_hash` y la comparación es del lado del servidor— pero sí hay
  consecuencias reales si alguien obtiene lectura de la base (una copia de respaldo, el
  propio `GET /backup/list`): con el secreto conocido, los seis dígitos de cada código
  pendiente se recuperan por fuerza bruta local en milisegundos (10^6 HMAC) y se completa
  el registro de cualquier correo con código pendiente. Con un secreto aleatorio el hash no
  dice nada.
- **Cómo se repara:** quitar el valor por defecto y replicar el guardia de arranque de
  `JWT_SECRET`: si `NODE_ENV=production` y `REGISTRATION_CODE_SECRET` falta o mide menos de
  32 caracteres, abortar el proceso; en desarrollo, generar uno efímero y advertir.

### 8. `JSON.parse` sin `try/catch` sobre entrada del usuario deja peticiones sin respuesta — BAJO

- **Dónde:** `backend/routes/media.js:617`, `backend/routes/profile.js:28` y
  `backend/routes/profile.js:90`
- **Qué pasa:** en `POST /media/upload` el campo `tags` llega como cadena del formulario y se
  pasa a `JSON.parse` fuera de cualquier `try`. El manejador es `async`, y Express 4 no
  captura el rechazo de una promesa: el error acaba en el `process.on("unhandledRejection")`
  de `server.js:6-8` y **no se envía respuesta alguna**, por lo que el socket queda abierto
  hasta que expira. En `profile.js`, `languages` se guarda con
  `langsJson = Array.isArray(languages) ? JSON.stringify(languages) : (languages || "[]")`,
  de modo que una cadena que no sea JSON se persiste tal cual y rompe después todas las
  lecturas del propio perfil.
- **Cómo se explota:** `POST /media/upload` como `multipart/form-data` con un fichero válido y
  el campo `tags=no-es-json` → la petición nunca responde (se repite para agotar
  conexiones). `PUT /profile/me` con `{"languages":"no-es-json","phone":"1","signature_b64":"x"}`
  → a partir de ese momento `GET /profile/me` devuelve 500 de forma permanente para ese
  usuario, que ya no puede corregirlo porque `PUT /profile/me` también revienta en la
  línea 90 después de escribir.
- **Cómo se repara:** envolver los tres `JSON.parse` en `try/catch` devolviendo 400 (en
  `media.js`) o `[]` (en `profile.js`), validar en `profile.js` que `languages` es un array
  de cadenas antes de serializarlo, y envolver los manejadores `async` en el `guard()` que
  ya existe en `routes/_helpers.js:52-61` para que ningún rechazo quede sin respuesta.

### 9. Mensajes de error de la base de datos devueltos al cliente — BAJO

- **Dónde:** `backend/routes/finance.js:108,127,136,153,170,185,248,270,287,306`,
  `backend/routes/media.js:261,281,308`, `backend/routes/backup.js:25,44,57,102`,
  `backend/routes/procurement.js:322`, `backend/routes/auth.js:259`,
  `backend/routes/tasks.js:147`
- **Qué pasa:** estos manejadores responden `res.status(500).json({ error: e.message })`. En
  better-sqlite3 el mensaje de una excepción contiene el SQL o el nombre de la columna que
  falló.
- **Cómo se explota:** `GET /finance/commercial-documents` con nivel 42 y una columna
  ausente tras una migración parcial devuelve, por ejemplo,
  `{"error":"no such column: d.legal_entity_id"}`; `PATCH /tasks/:id` con un
  `supervisor_id` inexistente devuelve el texto de la restricción de clave externa con el
  nombre de la tabla. Es reconocimiento del esquema disponible para cualquier usuario
  autenticado, y en `/backup/*` también revela detalles de la configuración de R2.
- **Cómo se repara:** hacer lo que ya hacen `routes/clients.js` y `routes/portOps.js`:
  registrar el mensaje con `console.error` y devolver al cliente un código estable
  (`{"ok":false,"error":"SERVICE_ERROR"}`). El `app.use` de error de `server.js:242-245` ya
  aplica el criterio correcto; estos manejadores lo esquivan atrapando el error antes.

### 10. `/health` es público y expone inventario y estado de migraciones — BAJO

- **Dónde:** `backend/server.js:158-168`
- **Qué pasa:** la ruta se declara antes de `apiLimiter` y de cualquier router autenticado,
  y devuelve el número de usuarios, el número de activos de medios y el resultado de
  `db.getMigrationStatus()`.
- **Cómo se explota:** `curl https://<host>/health` sin credenciales devuelve
  `{"db":{"users":9,"media_assets":1432,"migrations":{…}}}`. El listado de migraciones
  aplicadas y pendientes dice qué versión del esquema corre y, por tanto, qué
  correcciones de seguridad están o no desplegadas; el número de usuarios acota el
  universo de cuentas a atacar.
- **Cómo se repara:** dejar en `/health` solo `{ok:true, ts}` —lo que necesita un
  comprobador de vida— y mover los recuentos y el estado de migraciones a
  `/media/health/media-center`, que ya exige administrador, o a una ruta nueva detrás de
  `authenticate` + `requireLevel(90)`.

### 11. Lecturas de `visual-evidence` sin nivel mínimo exponen metadatos internos a clientes — BAJO

- **Dónde:** `backend/routes/visual-evidence.js:80-101` (`GET /zones`) y
  `backend/routes/visual-evidence.js:352-377` (`GET /dashboard/summary`)
- **Qué pasa:** el router solo aplica `authenticate`. El resto del fichero distingue
  `CLIENT`/`SUPPLIER` con cuidado y los limita a su propio `linked_client_id` (líneas
  129-152, 248-266, 379-391), pero estas dos rutas no lo hacen: `GET /zones` sin
  `operation_id` devuelve **todas** las zonas de observación activas del sistema, y
  `GET /dashboard/summary` devuelve los agregados internos sin ningún filtro.
- **Cómo se explota:** con una sesión de rol `CLIENT`, `GET /visual-evidence/zones`
  devuelve el nombre, la descripción, la ubicación y el `operation_id` de las zonas de
  observación de todas las operaciones, incluidas las de otros clientes; y
  `GET /visual-evidence/dashboard/summary` devuelve el recuento de discrepancias de
  conteo abiertas y el reparto de evidencias por estado de toda la empresa.
- **Cómo se repara:** en `GET /zones`, exigir `operation_id` para `CLIENT`/`SUPPLIER` y
  unirlo contra `logistics_ops.client_id = linked_client_id` antes de devolver nada; en
  `GET /dashboard/summary`, añadir `requireLevel(40)` o calcular los agregados con el
  filtro por cliente que ya usa `GET /`.

## Revisado y sin hallazgos

**Inyección SQL (prioridad 1) — limpio.** Se revisó uno por uno cada punto del backend en
el que una plantilla literal entra en `db.prepare()` o `db.exec()`:

- Cláusulas `SET` dinámicas: `routes/vessel-charter.js:194,241,339,457`,
  `routes/price-center.js:134,226`, `routes/clients.js:394,396,600`,
  `routes/clientReports.js:85,167`, `routes/media.js:772`, `routes/tasks.js:141`,
  `routes/access.js:137`, `routes/commercial.js:148,237`,
  `routes/operations-logistics.js:118,334,362`, `routes/customs.js:49,70`,
  `services/einvoicing.js:248`, `services/controlTower.js:111`. Todas iteran una lista
  blanca de nombres de columna declarada en el propio fichero; los valores van siempre por
  parámetro. No hay forma de introducir un nombre de columna desde `req.body`.
- Nombres de tabla desde la ruta: `routes/portOps.js:42,54,71` resuelve `req.params.kind`
  contra el mapa `MASTERS` y devuelve 404 si no coincide; el nombre de tabla y la lista de
  campos salen del mapa, nunca de la petición.
- `${table}` / `${column}` en los generadores de código correlativo
  (`services/clientReports.js:121`, `animalHealth.js:286`, `managementCore.js:32`,
  `agribusiness.js:200`, `occupationalSafety.js:174`, `controlTower.js:309`,
  `portTariffs.js:290`): se verificaron **todas** las llamadas (`routes/sst.js`,
  `routes/tariffs.js`, `routes/clientReports.js`) y los tres argumentos son siempre
  literales en el código fuente.
- Cláusulas `WHERE` dinámicas: `routes/audit.js:33-40`, `routes/einvoicing.js:45-51`,
  `routes/operations-spine.js:40-48`, `routes/control-tower.js:28-32`,
  `routes/quotes.js:134-140`, `routes/finance.js:160-166`, `services/meatExport.js:28-43`,
  `services/moduleAccess.js:20`, `services/permissionAccess.js:104`. Los fragmentos se
  eligen de literales fijos; los valores del usuario van en `?`, incluidos los comodines
  de `LIKE` (`%${q}%` se pasa como parámetro, no se concatena en el SQL).
- `ORDER BY` y `LIMIT`: no se encontró ninguno construido con entrada del usuario. Los
  `LIMIT` dinámicos pasan por `?` o por `Math.min(Number(...), tope)`
  (`routes/clients.js:1022`, `routes/einvoicing.js:49`, `routes/audit.js:17`).
- Marcadores `IN (...)` generados por longitud de array: `routes/price-center.js:194-198`,
  `routes/clientReports.js:226`, `routes/vessel-charter.js:550,560`,
  `routes/operations-logistics.js:138,145`, `services/permissionAccess.js:32`,
  `services/managementCore.js:83`, `services/einvoicing.js:286`. En todos los casos lo que
  se interpola son los `?`, no los valores.
- `PRAGMA table_info(${table})` y `ALTER TABLE ${table}` en `db/database.js:2104,2107` y
  `utils/financeSchema.js:6-8`: el nombre de tabla es siempre un literal del código de
  migración, nunca alcanzable desde una petición HTTP.

**Autorización.** Se recorrieron los 43 ficheros de `routes/`. Todos montan
`authenticate` salvo los tres públicos por diseño (`registration.js` con verificación por
correo, `quotation.js` `POST /request`, `clients.js` `POST /kyc`). No se encontró ningún
endpoint que confíe en `req.body.userId`, `req.body.role` o equivalentes: el grep de
identidad desde el cuerpo no devolvió un solo resultado y el actor es siempre `req.user`.
El aislamiento por cliente (`linked_client_id`) se comprobó y es correcto en
`routes/client-portal.js` (`requireClient`, líneas 11-22), `routes/clients.js:234-240` y
`:288-295`, `routes/documents.js:32-38` y `:128-156`, `routes/commercial.js:251-304`
(incluye `sanitizeForClient` y el filtro por estado `APPROVED`),
`routes/operations-logistics.js:178-227`, `routes/cargo-intelligence.js:11-28` y `:45-67`,
`routes/operations.js:38-96`. Los endpoints de aprobación y anulación usan la acción que
les corresponde (`APROBAR`/`ANULAR`), con separación de funciones efectiva en
`routes/tasks.js:126-135` (quien crea o ejecuta no aprueba) y
`routes/customs.js:61-66` (el responsable no aprueba su propio requisito). La
administración del eje de permisos (`routes/access.js`) exige nivel 90 en todas sus
escrituras. `routes/clientReports.js` es superficie interna (todo bajo `requirePerm`), no
de cliente, y su filtro `visible_to_client` se aplica tanto en la entrega
(líneas 224-230) como en la vista de cliente (líneas 247-257). `routes/profile.js` opera
siempre sobre `req.user.id`; `agent_profiles.cargo` se puede autoasignar pese al
comentario de la línea 41, pero no participa en ninguna decisión de acceso (se verificó
que solo se lee para mostrarlo).

**Secretos.** `JWT_SECRET` se valida al arrancar y aborta en producción si falta o mide
menos de 32 caracteres (`server.js:16-30`). `KYC_BRIDGE_SECRET`, `QUOTE_BRIDGE_SECRET` y
`SUPPLIER_BRIDGE_SECRET` son fail-closed, exigen 32 caracteres y se comparan en tiempo
constante con `crypto.timingSafeEqual` sobre hashes SHA-256 de longitud fija
(`routes/clients.js:45-53`, `routes/quotes.js:62-68`, `routes/suppliers.js:40-46`), que es
la forma correcta: hashear antes evita la fuga de longitud y la excepción por buffers
desiguales. Las semillas de `db/database.js:1126-1168` usan `crypto.randomBytes` y exigen
`SEED_ADMIN_PASSWORD` en producción. `utils/piiCrypto.js` usa AES-256-GCM con IV aleatorio
por mensaje y valida que la clave sean 64 hex reales. `ai/classifier.js` toma la clave de
`ANTHROPIC_API_KEY`. No hay ninguna credencial literal en el código fuera del
hallazgo 7; `middleware/requestLogger.js` tiene una lista de cabeceras sensibles y no
registra cuerpos (aunque no está montado en `server.js`: el registro activo es el
`console.log` de `server.js:104-107`, que solo imprime método y `req.path`, sin query ni
cabeceras). `routes/media.js:289-371` (`/r2-raw-list`, `/r2-traverse-test`) devuelve
respuestas crudas de la API de Cloudflare pero no el token, y exige administrador.
`POST /auth/forgot-password` responde siempre igual para no enumerar usuarios
(línea 183-184) y guarda solo el SHA-256 del token.

**Archivos.** No hay path traversal: no existe ningún `res.sendFile`, `fs.readFile` ni
`createReadStream` con ruta derivada de la petición, y el único `express.static`
(`server.js:224`) sirve el `build` del frontend con `dotfiles: "ignore"`. Las claves de R2
se construyen con `buildR2Key` (`media.js:139-145`, saneando la categoría contra
`[^a-z0-9/_-]`) y `sanitizeFilename` (`:147-156`, que reduce el nombre a `[a-z0-9-]` y
añade 4 bytes aleatorios) sobre una categoría previamente validada contra
`ALLOWED_CATEGORY_PREFIXES` (`:589-604`); los documentos de cliente usan
`client-docs/<id>/<uuid><ext>` (`clients.js:752`). Ambos `multer` usan almacenamiento en
memoria con tope de tamaño (50 MB en medios, 20 MB en documentos de cliente) y lista
blanca de MIME, y `media.js` bloquea además 13 extensiones ejecutables y comprueba los
magic bytes de JPEG/PNG/GIF/WebP/PDF. `DELETE /backup/:encodedKey` exige que la clave
decodificada empiece por `backups/` antes de borrar (`backup.js:92-95`). La lista blanca de
destinos de `/media/proxy` (`media.js:547-553`) impide SSRF a hosts arbitrarios y
`https.get` no sigue redirecciones; el problema de esa ruta es el `Content-Type`
reemitido, recogido en el hallazgo 1.

**CORS y cabeceras.** `utils/corsOrigin.js` es sólido: exige HTTPS, rechaza comodines,
rutas, consulta y credenciales en los orígenes configurados, aborta el arranque en
producción si alguno es inválido, y las excepciones de `localhost`/`*.up.railway.app`
están condicionadas a `!isProd`. En producción con lista vacía se rechaza todo lo
cruzado. La cookie se emite con `httpOnly`, `secure` y `sameSite: strict` en producción
(`auth.js:44-52`). Falta `helmet`/CSP, lo que agrava el hallazgo 1 pero no es explotable
por sí solo. `trust proxy: 1` está bien puesto para que `req.ip` sea fiable —el problema
es que cinco sitios no lo usan (hallazgo 5).

**Otros puntos verificados.** `middleware/auth.js` relee rol y `linked_client_id` de la
base en cada petición y falla cerrado con 503 si la consulta revienta. El flujo de
restablecimiento de contraseña usa token de 32 bytes, guarda solo su SHA-256, es de un
solo uso y comprueba la expiración en SQL (`auth.js:215-247`); no necesita limitador
porque el token no es adivinable. El registro público tiene limitadores por IP, cinco
intentos por código, tres reenvíos y una guarda de concurrencia, y es idempotente por
`glv_code`. No se encontró ninguna redirección abierta: la única URL construida con
entrada externa es `resetUrl`, armada con `process.env.CLIENT_ORIGIN` (`auth.js:201`), y
el `app.get("*")` de `server.js:227` devuelve siempre el mismo `index.html`.
`services/permissionAccess.js` resuelve los permisos de cargo contra `user.position_id`,
que `buildPayload` no incluye en el JWT ni `authenticate` repone desde la base, de modo
que `positionFns` queda siempre vacío; eso hace que, en cuanto se configure la primera
fila de `position_functions`, los permisos de cargo dejen de concederse. Falla cerrado
—nadie gana acceso— así que no es un hallazgo de seguridad, pero conviene corregirlo
antes de activar el eje de funciones.

---

## Estado de reparación

Anotado el 2026-12-07, después de la auditoría.

### Reparado y verificado

**Hallazgo 2 — Escalada `CORPORATE_ADMIN` → `SUPER_ADMIN` (ALTO).**

Verificado de forma independiente antes de repararlo, con una prueba que
ejecuta el ataque. Era real, y tenía **tres puertas**, no una: ascenderse a sí
mismo, ascender a un cómplice, y crear directamente un `SUPER_ADMIN` nuevo.

La reparación no es un parche para `SUPER_ADMIN` sino una regla general:
**nadie concede un rol por encima del propio**, lo que cubre también cualquier
rol que se añada en el futuro por encima del de quien administra. Los intentos
quedan en `audit_log` con la acción `denied_role_grant`, porque una ráfaga de
esas filas es la señal de que alguien está probando el control de accesos.

Se distinguen a propósito los códigos de respuesta: un rol inexistente es 400
—error de quien pide— y un intento de escalada es 403. Confundirlos esconde el
segundo entre los primeros.

`backend/tests/admin-privilege-escalation.test.js`: 11 pruebas. Cuatro
reproducen el ataque por sus tres vías, y las demás verifican que la reparación
no deja al sistema sin forma de nombrar un administrador legítimo ni estorba la
administración corriente.

### Pendiente

**Hallazgo 1 — XSS almacenado vía SVG en `/media/proxy` (ALTO).** No reparado.
Necesita cabeceras de seguridad y política de contenido, que es un cambio de
alcance mayor que un ajuste de ruta y toca el servicio de archivos completo.

Los hallazgos MEDIO y BAJO quedan sin reparar y sin descartar.

### Nota sobre el alcance de esta auditoría

Se ejecutó desde una sesión de desarrollo, así que **vive mientras vivió esa
sesión**. No es un control permanente. Lo que falta construir es un auditor
dentro del repositorio, que corra en cada despliegue y de forma programada,
escriba hallazgos con severidad y alerte, sin depender de que alguien esté
conectado. Eso funcionaría igual en Railway y en el servidor propio.

---

# Segunda pasada: ataque al sistema corriendo

Anotado el 2026-12-07. A diferencia de la primera auditoría —lectura de
código—, esta pasada **monta la aplicación completa y la ataca por HTTP** con
el andamiaje `tests/helpers/func-harness.js`, que levanta todas las rutas de
`server.js` y siembra un usuario por rol. La regla de trabajo fue: **un
hallazgo que no se puede reproducir con una petición concreta no es un
hallazgo.** Cada punto de esta sección se verificó ejecutándolo antes de
tocar nada, y lo reparable quedó con una prueba que impide la regresión.

Quedan fuera por indicación previa: autenticación solo por cookie, las 80
columnas de dinero en REAL, y los archivos `services/permissionAccess.js` y
`middleware/auth.js`, que se estaban editando en otra sesión en paralelo.

## Resumen de la segunda pasada

| Severidad | Hallazgos nuevos | Estado |
|-----------|------------------|--------|
| ALTO      | 1 | Reparado y con prueba |
| MEDIO     | 3 | 2 reparados y con prueba; 1 verificado (ya era el hallazgo 4) |
| **Total nuevos** | **3** (+ 1 re-verificado) | |

**Los tres ataques que funcionaban al empezar esta pasada** (reproducidos en
vivo con una petición concreta):

1. **Escalada a SUPER_ADMIN por el eje de cargos.** Un `CORPORATE_ADMIN`
   (nivel 90) se ascendía a `SUPER_ADMIN` (nivel 100) con dos peticiones a
   `routes/access.js`. — **ALTO. Reparado.**
2. **Cruce entre organizaciones en `operations_spine`.** Un usuario de otra
   organización leía la bitácora completa y la preparación de etapa de una
   operación ajena pidiéndola por id. — **MEDIO. Reparado.**
3. **Enumeración de usuarios por temporización en `/auth/login`.** Una cuenta
   inexistente respondía en ~2 ms y una existente con contraseña errónea en
   ~45 ms, porque bcrypt solo corría si la cuenta existía. — **MEDIO.
   Reparado.**

## Hallazgos

### S1. Escalada `CORPORATE_ADMIN` → `SUPER_ADMIN` por el eje de cargos — ALTO · REPARADO

- **Dónde:** `backend/routes/access.js` — `POST /access/positions`,
  `PATCH /access/positions/:id` y `PATCH /access/users/:id/position`.
- **Qué pasa:** la primera auditoría cerró la escalada por `PATCH /admin/users/:id`
  en `routes/admin.js` con la regla *nadie concede un rol por encima del propio*.
  Esa regla **no se había replicado en `routes/access.js`**, que gestiona el
  mismo universo de usuarios con `requireLevel(90)` —alcanzable por
  `CORPORATE_ADMIN`—. El `default_role` de un cargo solo se validaba contra
  `ALL_ROLES`, que incluye `SUPER_ADMIN`.
- **Cómo se explota (verificado en vivo):** con sesión de `CORPORATE_ADMIN`:
  1. `POST /access/positions` con `{ "code":"PWN", "name":"x", "default_role":"SUPER_ADMIN" }` → `200 {ok:true, id:N}`.
  2. `PATCH /access/users/<su_id>/position` con `{ "position_id":N, "apply_default_role":true }` → `200`.
  3. `SELECT role FROM users WHERE id=<su_id>` → **`SUPER_ADMIN`**.
  Como `middleware/auth.js` relee el rol de la base en cada petición, el ascenso
  es efectivo en la petición siguiente. Variante: aplicar un cargo preexistente
  (sembrado) cuyo `default_role` ya fuera alto, sin pasar por el paso 1.
- **Impacto:** `SUPER_ADMIN` cortocircuita todo el eje de permisos
  (`userCan` devuelve `true` sin más) y anula los 21 riesgos de segregación.
  Es compromiso total del sistema desde una cuenta administrativa acotada.
- **Reparación:** se añadió en `routes/access.js` el mismo `roleGrantDenied`
  de `admin.js`, aplicado en **tres puntos**: al crear un cargo, al editarlo y
  —la guarda esencial— al **aplicarlo** a un usuario con `apply_default_role`.
  Un rol inexistente sigue siendo `400`; un intento de escalada es `403` y
  queda en `audit_log` como `denied_role_grant:<rol>:<detalle>`.
- **Prueba:** `backend/tests/sec-escalada-cargo.test.js` (5 pruebas: tres
  reproducen las vías de ataque y dos verifican que la administración legítima
  no queda rota).

### S2. Cruce entre organizaciones en `operations_spine` por rutas por id — MEDIO · REPARADO

- **Dónde:** `backend/routes/operations-spine.js` —
  `GET /operations-spine/:id/log` y `GET /operations-spine/:id/readiness/:stage`.
- **Qué pasa:** `operations_spine` es hoy la única tabla con alcance de
  organización (`ORG_SCOPED` en `services/tenantScope.js`). El listado y el
  expediente (`/:id/dossier`) filtran por organización en el servicio, pero
  estas dos rutas leían sus tablas hijas (`operation_log`, `operation_evidence`)
  **directamente, sin verificar que la operación padre fuera de la organización
  de quien pregunta**.
- **Cómo se explota (verificado en vivo):** se abrió una operación en la
  organización `GLV` y, con un usuario de una segunda organización `SEC_ORGB`:
  - `GET /operations-spine/<id>/dossier` → `404` (bien, ya filtraba).
  - `GET /operations-spine/<id>/log` → `200` con la bitácora completa:
    `operation_code`, `detail` ("Operación GLV-IMP-… abierta") y `user_name`
    del operario de la otra organización.
  - `GET /operations-spine/<id>/readiness/COMERCIAL` → `200` con la evidencia
    de etapa de la otra organización.
- **Impacto:** fuga de datos operativos entre inquilinos. Hoy hay un solo
  inquilino real, pero esto rompe la única garantía de alcance que el sistema
  afirma tener, y la rompe justo en la tabla que la publicita.
- **Reparación:** se añadió `operationInScope(req, id)` en la ruta, que verifica
  contra `operations_spine` filtrado por `ts.scope(req.user)` antes de leer la
  bitácora o la preparación; si la operación no es del alcance responde `404`
  (no `403`, para no confirmar que existe).
- **Prueba:** `backend/tests/sec-cruce-organizacion.test.js` (4 pruebas:
  dossier ya correcto, los dos ataques bloqueados, y el acceso legítimo de la
  misma organización intacto).

### S3. Enumeración de usuarios por temporización en `/auth/login` — MEDIO · REPARADO

- **Dónde:** `backend/routes/auth.js`, `POST /auth/login`.
- **Qué pasa:** el manejador hacía `if (!user || !bcrypt.compareSync(...))`. Por
  el cortocircuito de `||`, cuando el usuario **no existe** bcrypt no se ejecuta
  (respuesta ~2 ms); cuando **existe** con contraseña errónea, bcrypt corre
  (~45 ms). El texto del error es idéntico, pero el tiempo no: es un oráculo de
  enumeración de cuentas, explotable incluso de forma remota con medianas.
- **Cómo se explota (verificado en vivo):** 8 intentos contra cuentas
  inexistentes promediaron **2.2 ms**; 8 intentos contra una cuenta existente
  con contraseña errónea promediaron **47.2 ms** — una diferencia de >20x,
  estable y medible.
- **Reparación:** se compara **siempre**, exista o no el usuario: contra el hash
  real si existe, contra un `DUMMY_HASH` (un bcrypt válido calculado al cargar
  el módulo) si no. Así el camino criptográfico se ejecuta en ambos casos y el
  tiempo deja de depender de si la cuenta existe.
- **Prueba:** `backend/tests/sec-autenticacion.test.js`. La verificación es
  **determinista, no por reloj** (hay otra sesión cargando la CPU en paralelo y
  una aserción de milisegundos sería frágil): se espía `bcrypt.compareSync` y se
  exige que el login de un usuario inexistente lo ejecute al menos una vez.

### S4. Firma electrónica SST atribuible a un tercero — DOS TERCIOS CERRADOS · un tercio es decisión de negocio

**Revisado el 2026-12-14 contra el código, no contra este documento.** Lo que
decía arriba estaba desactualizado: el camino vulnerable ya no existe.

- **Lo que GOS-38 y GOS-51 ya cerraron.** `signDocument` —la función que tomaba
  `signerName` y `signerRole` tal como venían del cuerpo— **se borró**, no se
  corrigió: mientras estuviera exportada, montarle una ruta reabría el agujero
  en una línea. El camino real es `firmas.firmar`, que lee la identidad de la
  base por el id del usuario autenticado y **exige volver a escribir la
  contraseña**. La tabla guarda `user_id`, `on_behalf_of_user_id`, `reauth_at`,
  `role_verified` e `ip`.
- **Recomendación (3), cerrada hoy en GOS-434 y estaba cerrada a medias.** La
  ruta genérica `/sst/signatures/:tipo/:id` sí devolvía el registrante desde
  GOS-38, pero **las otras dos lecturas de firmas no lo heredaron**: los
  permisos de trabajo (`GET /sst/permits`) y las entregas de dotación
  (`GET /sst/ppe`) usaban `sst.signaturesOf`, una lista de columnas escrita a
  mano que omitía `user_id`, `role_verified` **y `revoked_at`**.

  Medido por la ruta real: un permiso de **ALTURAS** con la firma **anulada**
  devolvía la firma como si valiera. En un permiso de alturas la firma es lo
  único que separa a alguien de subirse a un andamio.

  La copia pobre se borró y las tres lecturas pasan por `firmas.firmasDe`.
  Prueba: `tests/firma-anulada-se-ve-anulada.test.js`, con el contrapeso de que
  la ruta genérica sigue bien —si las tres se pusieran rojas a la vez, el
  defecto sería de `firmasDe` y no de las copias— y un trinquete que se pone
  rojo si vuelve a aparecer una segunda consulta a `sig_signatures` fuera de
  `services/firmas.js`.
- **Recomendación (1), abierta y pequeña.** `firmar` valida que `entityType` y
  `entityId` vengan, no que la entidad **exista**. Se puede firmar sobre un
  `entity_id` que no corresponde a ningún documento. No la cierro en el mismo
  ciclo porque toca el camino de firma, que es el más delicado del módulo, y
  quiero el trinquete de arriba corriendo antes.
- **Recomendación (2), sigue siendo decisión del dueño.** Exigir `sst.APROBAR`
  para firmar atribuyéndose un cargo directivo. *Quién puede firmar en nombre
  de quién* es lógica de negocio: el módulo está pensado para que un responsable
  registre en una tablet la firma de un trabajador, así que forzar
  `firmante == usuario autenticado` rompería el flujo previsto. **Pero la
  urgencia bajó**: con (3) cerrada, una firma fabricada ya no es
  indistinguible de una legítima —el sistema dice quién la tecleó, si el cargo
  se verificó y a nombre de quién se firmó—.

### S5. Bloqueo de login eludible rotando IP de origen — CERRADO (este documento estaba desactualizado)

**Revisado el 2026-12-14 contra el código y contra las pruebas.** El hallazgo
describía la clave de bloqueo `<ip>:<usuario>`. **GOS-36 ya la cambió**: el
contador cuelga del **usuario**, normalizado a minúsculas, así que rotar de IP
no lo reinicia.

Y la solución que GOS-36 eligió es **mejor que la recomendación de este propio
documento**. El documento recomendaba bloqueo progresivo por cuenta más CAPTCHA,
y advertía que el bloqueo por cuenta abre una denegación de servicio: un
atacante bloquea a voluntad la cuenta de una víctima. Lo que hay es una **demora
progresiva, no un bloqueo**:

- Los dos primeros fallos no esperan: equivocarse es humano.
- Del tercero en adelante la respuesta se demora, y el escalón crece.
- **La contraseña correcta entra de inmediato aunque haya veinte fallos
  encima**, y el acierto limpia el contador. Por eso no hay denegación de
  servicio: quien le falle la contraseña a un compañero a propósito no le quita
  el acceso; lo único que logra es hacer más lento su propio ataque.
- La demora se aplica exista o no la cuenta, porque si sólo se demoraran las
  existentes la demora misma sería un oráculo de enumeración —el mismo defecto
  que el hash señuelo cierra por el otro lado—.
- Al cruzar el umbral se registra **una** línea en la bitácora con el usuario y
  la IP: una sola vez, porque un ataque de mil intentos llenaría la auditoría de
  mil líneas iguales y taparía todo lo demás.

Cubierto por nueve pruebas en `tests/sec-autenticacion.test.js`, entre ellas «el
contador cuelga de la CUENTA, no del par IP-usuario» y «la demora es igual
exista o no la cuenta». El ataque distribuido ya no está marcado como omitido.

**Lo que queda, y es menor:** `POST /auth/login` sigue sin `authLimiter`. Con la
demora progresiva por cuenta el relleno distribuido ya se frena y se registra,
así que esto es profundidad, no la brecha.

## Intentos que NO prosperaron (verificados en vivo, sin hallazgo)

- **Auto-asignación de `organization_id` o `platform_operator`.** Se recorrieron
  todas las rutas que escriben en `users`. Ninguna toma `organization_id` ni
  `platform_operator` del cuerpo; `PUT /profile/me` solo escribe campos de
  perfil + `email`/`preferred_lang`; `routes/users.js` solo conmuta `active`. No
  hay vía para cruzar la frontera de inquilino marcándose operador de plataforma.
- **Cruce de organización en el expediente, el avance y el cierre de
  operaciones.** `dossier`, `advance`, `close`, `link` y `provideEvidence`
  resuelven el alcance en `services/operationSpine.js` con
  `(? = 1 OR organization_id = ?)` y devuelven `NOT_FOUND` a otra organización.
  Confirmado: un usuario de `SEC_ORGB` recibe `404` en `/:id/dossier` de una
  operación de `GLV`. (El agujero estaba solo en `log` y `readiness` — ver S2.)
- **Agotar la numeración de una resolución DIAN en ráfaga.** `reserveNumber`
  (`services/einvoicing.js`) valida `active`, vigencia (`valid_from`/`valid_until`)
  y tope de rango (`next > number_to` → `RANGE_EXHAUSTED`) dentro de la
  transacción, y `POST /:id/number` exige `einvoicing.APROBAR` y un documento por
  número. No hay forma de numerar fuera del rango ni de saltarse la vigencia.
- **Inyección en los filtros opcionales de los listados.** `GET /operations-spine`
  y `GET /einvoicing` arman el `WHERE` concatenando fragmentos literales y pasan
  los valores por `?` (incluido el comodín de `LIKE`). Probado con cargas del
  tipo `'; DROP`/`%`/comillas en `client`, `status`, `stage`: se tratan como
  texto, sin efecto.

## Estado de `npm test`

La suite completa pasa: **1884 pruebas, 1857 ok, 0 fallos, 27 omitidas**
(las 27 incluyen las 2 nuevas con `{ skip }` de esta pasada). Las cuatro
pruebas nuevas viven en `backend/tests/sec-*.test.js`.

---

## 2026-12-07 · Centro de precios: dos hallazgos que son decisión del dueño

Encontrados al migrar `price-center` al eje aditivo. **No los resolví**, porque
los dos dependen de una regla de negocio que nadie me ha dicho y que no voy a
suponer.

### 1. Clientes y proveedores leen FOB y CIF de todo el catálogo

`GET /price-center/products` solo exige estar autenticado. La consulta es
`SELECT * FROM pc_products`, y esa tabla tiene `fob_price` y `cif_price`. Los
roles CLIENT y SUPPLIER son nivel 20 y pasan sin más.

Que un **cliente** vea la lista de precios probablemente es lo que se quiere:
para eso existe una lista de precios.

Que un **proveedor** vea el FOB y el CIF de lo que él mismo nos vende es otra
cosa: con el precio al que compramos —que él conoce— y el precio al que
vendemos, tiene nuestro margen exacto. Eso es información de negociación
entrando en manos de la contraparte, y entra por una pantalla de consulta que
nadie pensó como pública.

**Lo que haría falta decidir:** si el proveedor debe ver precios, y si el
cliente debe ver el catálogo completo o solo lo que se le cotiza.

**Lo técnico ya está listo para cualquiera de las respuestas:** las nueve
escrituras del módulo ya pasan por el eje aditivo, así que acotar la lectura es
cambiar una línea por `requirePermOrLevel("price-center","VER", 40)` o por
filtro según rol, sin tocar nada más.

### 2. `pc_products` no tiene `organization_id`

Treinta y seis columnas y ninguna de alcance. Hoy no importa porque hay una
sola organización operando.

El día que se alquilen módulos a empresas portuarias —que es el plan dicho— la
lista de precios de una empresa queda visible para la otra. Dentro de la deuda
de alcance de la Fase 5 (233 tablas pendientes), ésta no es una más: es la
tabla cuyo contenido vale dinero para un competidor. Debería ir primero en esa
cola, no por orden alfabético.

---

## Hallazgo del 2026-12-13 (GOS-341) · La llave del superusuario no dejaba marca

**Clase:** no es un escalamiento de privilegio. Es un **control que no quedaba
por escrito**, que a efectos de una revisión posterior es parecido.

**Qué se midió.** Cuatro sitios exceptúan al superusuario de una regla:

| Sitio | La regla que salta |
|---|---|
| `POST /port-ops/loading-orders/:id/authorize` | quien crea la orden de cargue no la autoriza |
| `POST /tariffs/:id/approve` | quien carga una tarifa no la pone en vigencia |
| `POST /tariffs/settlements/:id/approve` | quien liquida no aprueba su liquidación |
| `PATCH /documents/:id/status` | la máquina de transiciones del documento |

**La excepción es del dueño y se queda** (su respuesta 16: «solo un superusuario
podrá hacerlo»). Lo que estaba mal es que el resultado quedaba en la bitácora
**idéntico a un acto legítimo**: `TARIFF_APPROVE` sin una palabra sobre que el
que aprobó es el que cargó, y `doc_status: Cancelado → Activo` igual que una
transición permitida —resucitar un documento cancelado se leía como un cambio de
estado cualquiera—.

El dato era **derivable** —`created_by` y `approved_by` están los dos en la
fila— y nadie lo derivaba.

**Cerrado nombrándolo, no bloqueándolo.** Mismo patrón que GOS-97: la llave abre
y la marca queda. La regla vive en un solo ayudante,
`marcaDeAutoaprobacion`, y no en cuatro copias.

**Lo que se verificó y está BIEN**, porque un informe que solo trae problemas no
deja saber qué quedó cubierto:

- El rol se **relee de la base** en cada petición, así que un token viejo de
  alguien ya degradado no abre la llave.
- La máquina de transiciones **se aplica** a todos los demás: un
  `CORPORATE_ADMIN` sigue sin poder resucitar un documento cancelado, con
  prueba.
- `tariffs` no tiene columna de empresa porque es catálogo **del terminal**, no
  de la empresa: la consulta sin filtro de alcance que aparece ahí **no es
  fuga**.

**Queda abierto en este frente:** si la excepción debe seguir siendo del rol
`SUPER_ADMIN` a secas, o pasar al eje aditivo como una función concedible
—`SALTA_SEGREGACION`— que se pueda dar y quitar. Hoy es del rol, y un rol no se
puede retirar por un rato.

---

## 2026-12-13 · Pasada de lógica ilógica sobre el módulo de admisibilidad

El dueño pidió un cuarto agente que haga «todas esas cosas inverosímiles que uno
puede creer que alguien no haría». Esta pasada no buscó errores: buscó respuestas
a una sola pregunta, **¿cómo haría esto alguien que no quiere que se note?**, y
cada respuesta se MIDIÓ antes de afirmarla.

### El patrón que apareció dos veces

En los dos hallazgos reales, **la guarda estaba puesta en una puerta y al estado
prohibido se llegaba por otra**. Ninguno de los dos exige hacer algo indebido:
las dos operaciones son legítimas y tienen permiso legítimo. Lo que nadie había
pensado es su efecto lateral.

Vale escribirlo porque es una forma de buscar, no un defecto suelto: donde el
sistema prohíbe CREAR un estado, hay que preguntarse si se llega a ese estado
EDITANDO.

### Hallazgo 1 (GOS-360) · Reabrir una ruta borraba por qué se cerró

`confirmarRuta` ejecutaba `ON CONFLICT ... DO UPDATE SET withdrawn_at = NULL,
withdrawn_by = NULL, withdraw_reason = NULL`. Medido:

    confirmar → retirar («brote de fiebre aftosa») → reconfirmar
    withdraw_reason → NULL

Escenario: una ruta se cierra por un brote, una venta queda bloqueada por eso
(GOS-352), alguien con permiso de ganadería la reconfirma para destrabarla, y la
evidencia del cierre desaparece. Y la «fuente» que justifica la reapertura solo
se comprueba por LONGITUD: «yo digo que ya pasó» entra como justificación.

CERRADO conservando la historia —motivo, fecha, quién reabrió— en la FILA, no
solo en una bitácora: un dato que solo vive en un registro que nadie consulta es
un dato que en la práctica no existe. La reapertura NO se bloquea: una ruta se
reabre de verdad cuando el brote termina.

### Hallazgo 2 (GOS-361) · Una confirmación sin requisitos no confirma nada

`confirmarRuta` PROHÍBE confirmar con cero requisitos —«confirmar que el catálogo
está completo cuando está vacío diría que el destino no exige nada»— pero
desactivar el último requisito DESPUÉS llega al mismo estado. Medido: requisitos
activos 0, ruta SIGUE CONFIRMADA.

Efecto: `expedienteDeLote` declaraba `catalogo_confirmado` y la lista de
faltantes quedaba vacía, así que el expediente decía «cumple todo» PORQUE NO HAY
NADA contra qué compararlo.

CERRADO derivando la confirmación en vez de bloquear el desactivar: quitar un
requisito que de verdad dejó de aplicar es legítimo.

### Intentos que NO prosperaron (medidos, sin hallazgo)

Se anotan porque un negativo comprobado también sirve: dice qué quedó cubierto y
evita volver a gastar el tiempo.

1. **Marcar un requisito como NO OBLIGATORIO para esconderlo.** No funciona:
   sigue listado en el expediente con su estado, el campo `mandatory` viaja en
   cada fila, y la pantalla lo rotula «(opcional)».

2. **Cambiar el precio de una cotización aprobada.** No hay ninguna ruta de
   edición, y `calculate` exige `price_locked` libre Y estado DRAFT o REJECTED.

3. **Aprobar, rechazar y recalcular más barato.** Cerrado: `reject` solo admite
   `PENDING_APPROVAL` o `DRAFT`, así que una cotización APROBADA no se puede
   rechazar. Y el precio mínimo autorizado queda fotografiado en la cotización,
   de modo que cambiar la matriz después no altera lo aprobado.

### Lo que quedaba pendiente, ya cerrado

Las 14 funciones de servicio que escriben dos o más veces sin transacción se
revisaron LAS CATORCE: cero defectos reales. Tres son ramas excluyentes —ternario,
`if/else` o retorno temprano—, dos deliberadas con su motivo escrito, y el resto
pares «escritura + aviso» donde la transacción sería un error, porque desharía una
firma legítima por no haber podido notificar. El detalle está en
`docs/COLA_DE_TRABAJO.md`.
