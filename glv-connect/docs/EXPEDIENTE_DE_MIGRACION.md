# Expediente de migración — GOS / GLV-Connect

Documento para quien tenga que montar este sistema en un servidor propio desde cero.
No es un resumen del proyecto: es el inventario de lo que hay, lo que falta y lo que
se rompe al moverlo.

**Fecha de medición:** 2026-12-07
**Rama medida:** `claude/glv-services-workflow-JDGxj`, commit `0ddda66`
**Node del entorno de medición:** v22.23.5

> **Advertencia sobre las cifras.** Todo número de este documento sale de ejecutar un
> comando, no de estimar. El comando está escrito junto al número para que se pueda
> repetir. Si una cifra no se pudo obtener, dice "no verificado" y por qué.
>
> **Estado del árbol de trabajo al medir:** la medición empezó con GOS-27 (condiciones
> comerciales por tipo de operación) sin confirmar y terminó con ese cambio ya
> confirmado en `0ddda66`. Las cifras finales corresponden a `0ddda66`. Sin GOS-27 las
> tablas son 240 en lugar de 242 (`operation_terms` y `operation_terms_history`), los
> módulos de esquema 15 en lugar de 16 y los servicios 21 en lugar de 22. Correr
> `git log -1` y `git status` antes de volver a medir: el repositorio estaba en
> movimiento.

---

## 1. Inventario de lo que existe

### 1.1 Cómo se cuentan las tablas (y el error que ya se cometió dos veces)

`backend/db/database.js` **no** crea todo el esquema. Varias tablas las crea el
archivo de ruta al cargarse por primera vez (`CREATE TABLE IF NOT EXISTS` en el
cuerpo del módulo). Si se cuenta requiriendo solo `./db/database`, faltan 15 tablas
y se concluye que "no existen". Ese error de medición ya se cometió dos veces en este
proyecto.

Medición correcta:

```js
// correr desde glv-connect/backend
process.env.DB_PATH = ":memory:";
const db = require("./db/database");
for (const m of ["procurement","customs","price-center","vessel-charter","commercial"]) {
  require("./routes/" + m);
}
db.prepare("SELECT count(*) c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get();
```

| Medición | Resultado |
|---|---|
| Tablas requiriendo **solo** `db/database` | **227** |
| Tablas requiriendo además las 5 rutas | **242** |
| Diferencia (tablas creadas por archivos de ruta) | **15** |
| Vistas | 2 (`v_kyc_pipeline`, `v_trade_by_country_product`) |
| Índices (no automáticos) | 151 |
| Disparadores (triggers) | 0 |

Las 15 tablas que crea una ruta, no el esquema:

- `routes/procurement.js` (12): `warehouses`, `warehouse_locations`, `inventory_items`,
  `inventory_lots`, `purchase_requests`, `purchase_request_items`, `purchase_orders`,
  `purchase_order_items`, `goods_receipts`, `goods_receipt_items`,
  `inventory_movements`, `inventory_reservations`.
- `routes/customs.js` (3): `entity_events`, `customs_cases`, `customs_requirements`.
- `routes/price-center.js`, `routes/vessel-charter.js`, `routes/commercial.js`: **ninguna**
  tabla nueva (su esquema ya está en `db/database.js`). Hay que requerirlas igual para
  comprobarlo; no es que sobren en la medición, es que el resultado es cero.

**Consecuencia operativa para la migración:** un volcado de esquema hecho antes de que
alguien abra `/procurement` o `/customs` sale incompleto. Antes de exportar el esquema
hay que arrancar el servidor completo (`node server.js`, que requiere las 43 rutas) o
requerir las rutas a mano. `entity_events` es especialmente grave: lo usa la auditoría
de varios módulos.

### 1.2 Módulos

La tabla `modules` los declara. **38 módulos, todos con `active = 1`.** Uno solo tiene
`route_path` en NULL (`dashboard`, que no tiene API propia: se arma con lo que exponen
los demás). Los 37 restantes declaran su ruta HTTP.

El código del módulo y su ruta no siempre coinciden, y eso es deliberado (renombrar los
códigos rompería `permissions`, `position_modules`, `role_modules` y `user_modules`, que
los referencian por texto). Las excepciones están declaradas en `db/database.js`
alrededor de la línea 3390:

| Código del módulo | `route_path` |
|---|---|
| `admin-users` | `/admin` |
| `admin-access`, `admin-security` | `/access` |
| `admin-images` | `/images` |
| `media-center` | `/media` |
| `usuarios` | `/users` |
| `gos-leads` | `/clients` |
| `quote-leads` | `/quotes` |
| `sco`, `fco`, `spa` | `/documents` (los tres comparten router) |
| `dashboard` | NULL |

Los demás módulos usan `'/' || code`.

Por categoría: OPERACIONES 10, COMERCIAL 8, CORE 5, ADMIN 5, GOBIERNO 4, DOCUMENTOS 3,
FINANZAS 2, MEDIA 1. (Derivado de la columna `category` de `modules`.)

### 1.3 Endpoints por archivo de ruta

43 archivos en `backend/routes/` (uno, `_helpers.js`, es andamiaje y no declara
endpoints). **477 endpoints** contados con
`grep -cE "^\s*router\.(get|post|put|patch|delete)\(" routes/*.js`.

| Archivo | Endpoints | | Archivo | Endpoints |
|---|---|---|---|---|
| `clients.js` | 40 | | `doc-support.js` | 9 |
| `vessel-charter.js` | 28 | | `customs.js` | 7 |
| `sst.js` | 27 | | `auth.js` | 7 |
| `portOps.js` | 27 | | `quotes.js` | 6 |
| `media.js` | 24 | | `client-portal.js` | 6 |
| `access.js` | 24 | | `admin.js` | 6 |
| `operations-logistics.js` | 18 | | `governance.js` | 5 |
| `visual-evidence.js` | 16 | | `documents.js` | 5 |
| `procurement.js` | 16 | | `backup.js` | 5 |
| `authority.js` | 16 | | `tasks.js` | 4 |
| `price-center.js` | 14 | | `operations.js` | 4 |
| `meat-export.js` | 14 | | `registration.js` | 3 |
| `management-core.js` | 14 | | `quotation.js` | 3 |
| `control-tower.js` | 14 | | `users.js` | 2 |
| `commercial.js` | 14 | | `suppliers.js` | 2 |
| `clientReports.js` | 14 | | `profile.js` | 2 |
| `tariffs.js` | 13 | | `images.js` | 2 |
| `livestock.js` | 12 | | `reports.js` | 1 |
| `operations-spine.js` | 11 | | `audit.js` | 1 |
| `einvoicing.js` | 11 | | `_helpers.js` | 0 |
| `finance.js` | 10 | | | |
| `cargo-intelligence.js` | 10 | | | |
| `agro.js` | 10 | | | |

A esos 477 hay que sumar 2 declarados en `server.js`: `GET /health` y el
atrapa-todo `GET *` que sirve el SPA.

### 1.4 Servicios y esquemas

- `backend/services/`: **22 archivos**. `agribusiness`, `animalHealth`, `authority`,
  `backup`, `clientReports`, `controlTower`, `documentSupport`, `einvoicing`,
  `entityCreate`, `managementCore`, `meatExport`, `mediaBinding`, `moduleAccess`,
  `money`, `occupationalSafety`, `operationSpine`, `operationTerms`,
  `permissionAccess`, `portOperations`, `portTariffs`, `sodEngine`, `tenantScope`.
  (`operationTerms` llegó con GOS-27, commit `0ddda66`; antes de ese commit son 21.)
- `backend/db/schema/`: **16 módulos de esquema**, cargados desde `db/database.js`
  (ver sección 5 para el orden, que importa).
- `backend/middleware/`: 4 (`auth`, `rbac`, `rateLimiter`, `requestLogger`).
- `backend/utils/`: 6 (`corsOrigin`, `docId`, `email`, `financeSchema`, `glvCode`, `piiCrypto`).
- `backend/tests/`: **69 archivos `*.test.js`**.
- `frontend/src/`: 178 archivos `.js`/`.jsx`.

Datos sembrados al arrancar una base vacía: 203 permisos, 57 funciones,
38 concesiones en `organization_modules` (los 38 módulos a la organización propia).

---

## 2. Dependencias reales

### 2.1 Backend (`glv-connect/backend/package.json`)

**Imprescindibles para que el servidor arranque y responda:**

| Paquete | Versión declarada | Para qué | Nota de instalación |
|---|---|---|---|
| `express` | ^4.18.3 | servidor HTTP | — |
| `better-sqlite3` | ^9.4.3 | **toda** la persistencia | **módulo nativo**: compila contra el binario de Node. Hay que recompilarlo si cambia la versión de Node (`npm rebuild better-sqlite3`). |
| `bcryptjs` | ^2.4.3 | hash de contraseñas | JS puro, no compila |
| `jsonwebtoken` | ^9.0.2 | emisión y verificación de sesión | — |
| `cors` | ^2.8.5 | política de origen | — |
| `cookie-parser` | ^1.4.7 | lectura de cookies | — |
| `dotenv` | ^16.4.5 | carga de `.env` | se invoca en la primera línea de `server.js` |
| `multer` | ^2.1.1 | subida de archivos (media, evidencia) | — |
| `sharp` | ^0.34.5 | miniaturas de imagen | **módulo nativo**: necesita `libvips`. El `nixpacks.toml` instala `vips` y `pkg-config` explícitamente por esto. |

**Imprescindibles solo si se usan esas funciones** (el sistema arranca sin ellas, pero
el módulo correspondiente responde 503 o queda inerte):

| Paquete | Para qué | Si falta la configuración |
|---|---|---|
| `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` | almacenamiento de medios y respaldos en Cloudflare R2 (API compatible con S3) | `/media` y `/backup` responden 503 "R2 not configured"; el programador de respaldos no arranca |
| `nodemailer` | correo: códigos de registro, invitaciones, avisos | el envío falla; el registro público no puede completar |
| `@anthropic-ai/sdk` | `ai/classifier.js` (clasificación de evidencia visual) | la clasificación queda sin proveedor |

**De desarrollo (no instalar en el servidor):** `nodemon` ^3.1.0, `supertest` ^7.3.1.
`supertest` lo usan las pruebas; si se quiere poder correr el suite en el servidor hay
que instalarlo, pero no hace falta para servir.

### 2.2 Frontend (`glv-connect/frontend/package.json`)

**Producción (van al bundle):** `react` ^18.3.1, `react-dom` ^18.3.1,
`react-router-dom` ^6.23.1, `@react-pdf/renderer` ^3.4.4 (generación de PDF en el
navegador: SCO, FCO, SPA).

**De desarrollo:** `vite` ^5.2.11, `@vitejs/plugin-react` ^4.3.1.

El frontend se compila a estáticos y se copia a `backend/public/`. **En el servidor de
producción no hace falta Node para el frontend una vez compilado**, pero sí para
compilarlo. Si se compila en otra máquina, basta con copiar `frontend/dist/` a
`backend/public/`.

### 2.3 Versión de Node

`package.json` declara `"engines": { "node": ">=18.0.0" }`. **Esa declaración es
demasiado permisiva para el suite de pruebas.** Lo medido:

- `node --test` (corredor de pruebas integrado) existe desde Node 18, pero
  `--experimental-test-isolation=none` **se añadió en Node 22**. Seis archivos de
  prueba documentan en su cabecera que hay que correrlos con ese flag
  (`validation-preprod`, `kyc-glv-atomic`, `kyc-idempotency`, `commercial-engine`,
  `commercial-workspace`, `gos-bridge`, `startup-security`). En Node 18 o 20 ese flag
  no existe y esos archivos no se pueden correr como están documentados.
- `BigInt` se usa intensamente en `services/money.js` (toda la aritmética de dinero en
  unidades menores enteras: 20+ usos, incluidos literales `10n`). BigInt existe desde
  Node 10, así que no es la restricción.
- El `Dockerfile` y el `nixpacks.toml` fijan **Node 20**.
- El entorno donde se midió este expediente corre **Node 22.23.5** y el suite pasa.

**Recomendación:** fijar **Node 22 LTS** en el servidor y corregir `engines` a
`">=22.0.0"`. Con Node 20 el sistema sirve, pero el suite de pruebas no es ejecutable
tal como está documentado, y un servidor al que no se le pueden correr las pruebas no
se puede verificar después de un cambio. Esta discrepancia entre `engines`, el
Dockerfile y lo que las pruebas necesitan **no está resuelta en el repositorio**: hay
que decidirla.

---

## 3. Variables de entorno y secretos

Obtenidas con:

```
grep -rhoE "process\.env\.[A-Z_0-9]+" --include=*.js backend/ | sort -u
```

29 variables en código de producción (excluyendo `tests/`). Las de abajo son todas.
**Este documento no contiene ningún valor; solo el nombre y para qué sirve.**
`PATH`, `RESULT_FILE`, `NODE_TEST_CONTEXT`, `REGISTRO_JOURNEYS` y
`JOURNEYS_PER_VARIANT` son del entorno o del andamiaje de pruebas y no se configuran
en el servidor.

### 3.1 Obligatorias en producción (el servidor no debe arrancar sin ellas)

| Variable | Qué hace | Qué pasa si falta |
|---|---|---|
| `JWT_SECRET` | firma y verifica el token de sesión | Con `NODE_ENV=production`: `server.js:16-21` imprime FATAL y hace `process.exit(1)`. Si además mide menos de 32 caracteres, también sale (`server.js:26`). **Fuera de producción genera uno efímero en memoria**, lo que invalida todas las sesiones en cada reinicio. |
| `NODE_ENV` | decide si corren las guardas de arranque | Si no vale `production`, se desactivan: la guarda de `JWT_SECRET`, la exigencia de `SEED_ADMIN_PASSWORD`, la exigencia de cifrado de PII en `/clients`, `/quotes` y `/suppliers`, y la política estricta de CORS. **Ponerla es el interruptor maestro de seguridad.** Ver el defecto de comparación en la sección 7.3. |
| `ALLOWED_ORIGINS` | lista de orígenes (coma separada) autorizados por CORS | Se valida al arrancar; si tiene formato inválido, FATAL y salida (`server.js:120-127`). Si está vacía en producción, el servidor arranca pero **rechaza toda petición de origen cruzado** (`server.js:131`). |
| `SEED_ADMIN_PASSWORD` | contraseña inicial del usuario super administrador, solo al sembrar una base vacía | Con `NODE_ENV=production` y base vacía, `db/database.js:1155` lanza `Error` y el arranque falla. Fuera de producción se genera una aleatoria que **solo se avisa por consola, sin imprimir el valor**, así que en una instalación nueva mal etiquetada nadie puede entrar. |
| `PII_ENCRYPTION_KEY` | clave AES-256-GCM (64 caracteres hexadecimales) para cifrar datos personales en reposo | `utils/piiCrypto.js:15-23` valida longitud **y** que sean hexadecimales de verdad. Tres rutas la exigen en producción (`clients.js:65`, `quotes.js:84`, `suppliers.js:56` → 503). **Pero `registration.js`, `client-portal.js` y `documents.js` no la exigen y guardan el dato en claro sin avisar.** Ver 7.2. |

### 3.2 Obligatorias si se usa la función

| Variable | Qué hace | Si falta |
|---|---|---|
| `KYC_BRIDGE_SECRET` | clave compartida del puente de KYC (`POST /clients/kyc-intake`), comparada en tiempo constante | el puente queda cerrado (fail-closed): toda petición se rechaza |
| `QUOTE_BRIDGE_SECRET` | igual, para `POST /quotes/intake` | puente cerrado |
| `SUPPLIER_BRIDGE_SECRET` | igual, para `POST /suppliers/intake` | puente cerrado |
| `REGISTRATION_CODE_SECRET` | clave HMAC del código de verificación de registro de clientes | **NO falla: cae a un valor literal escrito en el código fuente.** Ver 7.1. Es el hallazgo más grave de este expediente. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | servidor de correo saliente | no se envían códigos de registro ni invitaciones; el registro público no puede completarse |
| `MAIL_FROM` | remitente de los correos | el envío puede ser rechazado por el servidor SMTP |
| `MAIL_TO` | destinatario de los avisos internos | los avisos no llegan |
| `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | almacenamiento de objetos compatible con S3, para medios y respaldos | `/media` y `/backup` responden 503; **el programador de respaldos diario no arranca** (`server.js:288`) |
| `R2_PUBLIC_URL`, `R2_PUBLIC_DOMAIN` | dominio público de lectura de los objetos | las URL públicas de medios no se pueden construir |
| `CLOUDFLARE_ACCOUNT_ID`, `R2_API_TOKEN` | modo de autenticación alternativo contra R2 | solo afecta ese modo |
| `ANTHROPIC_API_KEY` | `ai/classifier.js` | la clasificación automática de evidencia visual queda sin proveedor |

### 3.3 Opcionales con valor por defecto

| Variable | Defecto | Nota |
|---|---|---|
| `PORT` | `8080` (`server.js:251`) | el mensaje de arranque dice "defaulting to 3001", que es **texto desactualizado**: el defecto real es 8080. Menor, pero confunde al depurar. |
| `JWT_EXPIRES_IN` | ver `routes/auth.js:131` | duración del token |
| `DB_PATH` | `backend/db/glvconnect.sqlite` | **lo pisa la detección de `/data`.** Ver 3.4. |
| `CLIENT_ORIGIN` | — | alternativa de un solo origen a `ALLOWED_ORIGINS`; se usa solo si esta está vacía |
| `KYC_PUBLIC_INTAKE` | — | abre el ingreso público de KYC; solo usado en pruebas en el código medido |

### 3.4 Trampa de `DB_PATH` que afecta directamente a la migración

`backend/db/database.js:9-11`:

```js
const VOLUME_PATH = "/data/glvconnect.sqlite";
const LOCAL_PATH  = process.env.DB_PATH || path.join(__dirname, "glvconnect.sqlite");
const DB_PATH = fs.existsSync("/data") ? VOLUME_PATH : LOCAL_PATH;
```

**Si en el servidor existe un directorio `/data` por cualquier motivo, `DB_PATH` se
ignora por completo** y la base se abre en `/data/glvconnect.sqlite`. Eso viene de la
plataforma de la que se va a migrar (un volumen montado en `/data`). En un Linux
propio, `/data` es un nombre que cualquiera puede haber creado. El síntoma sería una
base vacía recién sembrada mientras la real sigue en otro sitio.

En la migración: **o se replica el montaje en `/data` a propósito, o se corrige esta
lógica para que `DB_PATH` tenga prioridad.** No dejarlo al azar.

---

## 4. De SQLite a PostgreSQL: lo que se rompe

Esta es la sección más valiosa del expediente. No es un plan de migración de base de
datos: es el inventario de lo que hay que tocar si se decide hacerla. Es grande.

Resumen por grupo, medido sobre código de producción (`--exclude-dir=tests`):

| Grupo | Ocurrencias | Archivos afectados | Gravedad |
|---|---|---|---|
| `datetime('now')` | **327** | 53 | Alta — hay que reescribir cada una |
| `AUTOINCREMENT` | **220** | 21 | Alta — cambia el tipo de la columna |
| `INSERT OR IGNORE` | **163** | 22 | Alta — no existe en PostgreSQL |
| `lastInsertRowid` | **152** | 34 | Alta — no existe en PostgreSQL |
| `db.transaction(...)` (better-sqlite3) | **116** | 45 | **La más grave** — es un cambio de modelo de ejecución |
| `date('now')` | **15** | 9 | Media |
| `db.pragma(...)` | **3** | 1 | Baja — se eliminan |
| `julianday(...)` | **4** | 2 | Baja — se reescriben |
| `strftime(...)` | **1** | 1 | Baja |
| Comparación `IS ?` con parámetro | **4** | 3 | Media — silenciosamente distinta |
| `||` para concatenar | **4** | 2 | Baja — es SQL estándar |
| Columnas `REAL` sin restricción de tipo | **266** | — | Alta — ver 4.9 |
| `INSERT OR REPLACE` | **0** | — | No hay |
| `rowid` usado explícitamente | **0** | — | No hay |
| `WITHOUT ROWID` | **0** | — | No hay |
| `COLLATE NOCASE` | **0** | — | No hay |

Comandos de verificación:

```
grep -roF "datetime('now')" --include=*.js backend/ --exclude-dir=node_modules --exclude-dir=tests | wc -l
grep -rlF "db.transaction("  --include=*.js backend/ --exclude-dir=node_modules --exclude-dir=tests | wc -l
```

### 4.1 `db.pragma(...)` — 3 ocurrencias, todas en un archivo

| Archivo:línea | Pragma |
|---|---|
| `backend/db/database.js:21` | `journal_mode = WAL` |
| `backend/db/database.js:22` | `foreign_keys = OFF` (apagado durante las migraciones) |
| `backend/db/database.js:206` | `foreign_keys = ON` (reactivado después) |

(Hay 2 más en `backend/tests/registration.test.js:127,135`, que son de prueba.)

En PostgreSQL no existe ninguno de los tres. `journal_mode=WAL` es el mecanismo propio
de SQLite y desaparece. Pero **las dos líneas de `foreign_keys` son un aviso**: el
esquema se construye con las claves externas apagadas porque hay dependencias de orden
que no se respetan (ver sección 5). PostgreSQL **no permite apagar las claves externas
así**: lo más cercano es `SET CONSTRAINTS ... DEFERRED`, que solo funciona con
restricciones declaradas `DEFERRABLE`, o deshabilitar disparadores de tabla como
superusuario. En la práctica, migrar a PostgreSQL **obliga a arreglar el orden del
esquema primero**. No se puede llevar el truco.

### 4.2 `datetime('now')` — 327 ocurrencias en 53 archivos

Concentración:

| Archivo | Ocurrencias |
|---|---|
| `backend/db/database.js` | 103 |
| `backend/routes/procurement.js` | 15 |
| `backend/db/schema/portOperations.js` | 13 |
| `backend/db/schema/occupationalSafety.js` | 10 |
| `backend/db/schema/controlTower.js` | 10 |
| `backend/routes/registration.js` | 8 |
| resto (47 archivos) | 168 |

De esas, **203 son `DEFAULT (datetime('now'))` en definiciones de columna**
(medido sobre el esquema cargado). Las otras ~124 están en `INSERT` y `UPDATE`.

En PostgreSQL el equivalente no es uno solo, y la elección importa:

- `now()` / `CURRENT_TIMESTAMP` devuelven `timestamptz` con zona horaria y
  microsegundos. `datetime('now')` de SQLite devuelve **texto UTC con formato
  `YYYY-MM-DD HH:MM:SS`, sin zona y sin fracción de segundo**.
- Todas las columnas de fecha de este sistema son `TEXT`. Si se migran a `timestamptz`,
  cambia la representación que ve el frontend y hay que revisar cada comparación de
  cadenas (`WHERE expires_at < ?` con una fecha ISO del navegador, por ejemplo
  `routes/registration.js`).
- Si se migran a `text` en PostgreSQL para no cambiar nada, el reemplazo literal es
  `to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS')`, que es verboso y hay
  que escribirlo 327 veces.

**No es un buscar-y-reemplazar.** Es la partida de trabajo más grande de la migración.

### 4.3 `date('now')` — 15 ocurrencias en 9 archivos

| Archivo:línea |
|---|
| `backend/services/animalHealth.js:61`, `:134` |
| `backend/services/managementCore.js:54` |
| `backend/services/authority.js:22`, `:23` |
| `backend/routes/customs.js:88` |
| `backend/routes/reports.js:52` |
| `backend/routes/commercial.js:547`, `:548`, `:559`, `:560`, `:572`, `:573`, `:596`, `:597` |

Ocho de las quince están en `routes/commercial.js` y las cinco de servicios forman el
mismo patrón de vigencia: `(valid_from IS NULL OR valid_from <= date('now')) AND
(valid_until IS NULL OR valid_until >= date('now'))`. En `services/authority.js:22-23`
está extraído a una constante `VIGENTE`, que es la forma correcta: **si se centraliza
ese fragmento antes de migrar, 13 de las 15 ocurrencias se resuelven en un sitio.**
Equivalente en PostgreSQL: `current_date`.

### 4.4 `julianday(...)` y `strftime(...)` — 5 ocurrencias

| Archivo:línea | Uso |
|---|---|
| `backend/routes/governance.js:46` | `CAST(julianday('now')-julianday(t.deadline) AS INTEGER) late_days` |
| `backend/routes/reports.js:51` | `CAST(julianday('now')-julianday(o.expected_date) AS INTEGER) late_days` |
| `backend/routes/sst.js:45` | `strftime('%Y-%m', occurred_at) = ?` |

`julianday` no existe en PostgreSQL. La resta de dos fechas da un `interval`, así que
el equivalente es `(current_date - t.deadline::date)`, que ya devuelve entero de días
y hace innecesario el `CAST`. `strftime('%Y-%m', x)` se vuelve
`to_char(x::timestamp, 'YYYY-MM')`. Pocas y mecánicas.

### 4.5 `AUTOINCREMENT` — 220 ocurrencias en 21 archivos

| Archivo | Ocurrencias |
|---|---|
| `backend/db/database.js` | 84 |
| `backend/db/schema/portOperations.js` | 16 |
| `backend/db/schema/animalHealth.js` | 15 |
| `backend/db/schema/managementCore.js` | 14 |
| `backend/routes/procurement.js` | 13 |
| `backend/db/schema/occupationalSafety.js` | 12 |
| resto (15 archivos) | 66 |

Siempre en la forma `id INTEGER PRIMARY KEY AUTOINCREMENT`. En PostgreSQL se escribe
`id bigserial PRIMARY KEY` o `id bigint GENERATED BY DEFAULT AS IDENTITY`. Mecánico,
pero son 220 definiciones y **cada una lleva asociada su secuencia**: al importar datos
existentes hay que reiniciar cada secuencia al máximo id cargado (`setval`), o el
primer `INSERT` después de la importación choca contra la clave primaria. 220 secuencias
que hay que reiniciar. Eso **no está escrito en ninguna parte del repositorio** y es el
error clásico de este tipo de migración.

### 4.6 `lastInsertRowid` — 152 ocurrencias en 34 archivos

| Archivo | Ocurrencias |
|---|---|
| `backend/routes/portOps.js` | 18 |
| `backend/routes/sst.js` | 17 |
| `backend/routes/procurement.js` | 15 |
| `backend/routes/clients.js` | 11 |
| `backend/services/entityCreate.js` | 9 |
| `backend/routes/vessel-charter.js` | 8 |
| resto (28 archivos) | 74 |

`stmt.run(...).lastInsertRowid` es propiedad del objeto que devuelve better-sqlite3.
En PostgreSQL hay que cambiar el `INSERT` a `INSERT ... RETURNING id` y leer la fila
del resultado. Son 152 sitios de llamada y **cada uno cambia la forma del valor
devuelto** (de un número suelto a una fila), así que el código de alrededor cambia
también. `services/entityCreate.js` concentra 9 y es el punto por donde pasan las altas
de varias entidades: empezar por ahí.

Nota: `lastInsertRowid` puede devolver `BigInt` si se activa `safeIntegers`. No se
activa en este código (medido: `grep -r safeIntegers` no da resultados fuera de los
comentarios de `services/money.js`), así que hoy son números. No hay que preocuparse
por eso, pero conviene saberlo.

### 4.7 `INSERT OR IGNORE` — 163 ocurrencias en 22 archivos

| Archivo | Ocurrencias |
|---|---|
| `backend/db/database.js` | 115 |
| `backend/routes/access.js` | 7 |
| `backend/db/schema/meatExport.js` | 6 |
| `backend/db/schema/animalHealth.js` | 5 |
| `backend/db/schema/portTariffs.js` | 4 |
| `backend/db/schema/agribusiness.js` | 4 |
| resto (16 archivos) | 22 |

No existe en PostgreSQL. El equivalente es
`INSERT ... ON CONFLICT DO NOTHING`, **pero no es idéntico**: `OR IGNORE` de SQLite
ignora la violación de *cualquier* restricción (UNIQUE, NOT NULL, CHECK, clave externa),
mientras `ON CONFLICT DO NOTHING` solo ignora conflictos de índice único o de
restricción de exclusión. Una fila que hoy se descarta en silencio por un NOT NULL o una
clave externa huérfana **pasará a lanzar un error** en PostgreSQL.

115 de las 163 están en la siembra de `db/database.js`. Esa siembra es **exactamente
el sitio donde más se ha apoyado el sistema en que un fallo se tragara en silencio**
(ver sección 5 y el caso de `_helpers.js:36`, donde once módulos creían auditar y no
auditaban porque las columnas no existían y el `INSERT` fallaba callado). Migrar esto a
PostgreSQL **hará ruidosos defectos que hoy no se ven**. Eso es bueno a largo plazo y
caro el día de la migración: hay que presupuestarlo.

`INSERT OR REPLACE`: **0 ocurrencias.** Nada que hacer.

### 4.8 `db.transaction(...)` — 116 ocurrencias en 45 archivos. El problema de fondo.

> **GOS-275/276 · AUDITORÍA DE ATOMICIDAD HECHA, Y LO QUE ENCONTRÓ.**
>
> La conclusión de esta sección —migrar a PostgreSQL es una reescritura de la
> capa de datos— sigue en pie y es decisión del dueño. Lo que sí se hizo es
> buscar el riesgo que **ya existe hoy**: operaciones de varias escrituras sin
> transacción, donde un fallo intermedio deja medio estado.
>
> **Doce candidatos, tres reales:**
>
> - `einvoicing.numberDocument`: reservar el consecutivo de la DIAN y
>   estamparlo en el documento eran dos escrituras sueltas. Cerrado en GOS-275,
>   con prueba que provoca el fallo del estampado mediante el índice único.
>   Estaba **latente**: GOS solo numera con `FE_NUMERACION=PROPIA`.
> - `cashDocuments.rechazar`: estado, devolución al fondo y deuda de quien
>   compró sin autorización. Cerrado en GOS-275.
> - `cashDocuments.transicionar`: **el comentario afirmaba que el descuento iba
>   dentro de la misma transacción y no había ninguna.** Cerrado en GOS-276.
>
> **Los otros nueve eran falsos positivos del barrido**, y el motivo vale
> escrito: la expresión buscaba `UPDATE <palabra>` y las palabras españolas
> «que», «se» y «deriva» aparecen después de `UPDATE` en los comentarios.
> Además `credentials.proponer` tiene dos INSERT en un `if/else`, así que solo
> corre uno. Leer los doce uno por uno es lo que separó las tres reales del
> ruido; un barrido estático sirve para elegir dónde mirar, no para concluir.
>
> **Cómo se miden:** el fallo intermedio se **inyecta** con un disparador
> temporal que aborta el UPDATE del fondo. Es un fallo de base de datos de
> verdad —el mismo que produciría una restricción o un disco lleno— y se quita
> al terminar. Sin eso, quitar la transacción no ponía ninguna prueba roja.


| Archivo | Ocurrencias |
|---|---|
| `backend/db/database.js` | 23 |
| `backend/routes/access.js` | 9 |
| `backend/db/schema/meatExport.js` | 7 |
| `backend/db/schema/animalHealth.js` | 6 |
| `backend/services/authority.js` | 4 |
| `backend/routes/clients.js` | 4 |
| resto (39 archivos) | 63 |

**Esto no es una incompatibilidad de sintaxis. Es un cambio de modelo de ejecución.**

`db.transaction(fn)` de better-sqlite3 devuelve una función **sincrónica**: se invoca,
corre entera, y al volver la transacción está confirmada o revertida. El código de todo
este sistema está escrito encima de esa garantía. Patrón típico:

```js
const r = db.transaction(() => {
  const id = ins.run(...).lastInsertRowid;
  det.run(id, ...);
  return id;
})();
return res.json({ ok: true, id: r });
```

En PostgreSQL toda consulta es asíncrona. Eso significa que:

1. Cada una de las 116 funciones envueltas pasa a ser `async`.
2. Cada llamador de esas funciones pasa a ser `async` y necesita `await`.
3. Y cada llamador de los llamadores. **La asincronía se propaga hacia arriba por toda
   la pila**, hasta los manejadores de Express (que ya son muchos `async`, pero no
   todos) y hasta los 152 sitios de `lastInsertRowid`.
4. Las pruebas, 69 archivos, están escritas contra llamadas sincrónicas. Casi todas
   cambian.

Además hay un riesgo concreto y silencioso: better-sqlite3 usa una sola conexión, así
que una transacción es inequívoca. PostgreSQL usa un *pool*. Si se migra sin reservar
explícitamente un cliente del pool para cada transacción, **las sentencias de una
"transacción" pueden salir por conexiones distintas**: cada una se confirma sola y la
atomicidad desaparece sin que nada falle. Eso rompe en silencio cosas como el
consecutivo de `services/operationSpine.js` o la emisión numerada de facturación
electrónica.

**Conclusión honesta:** migrar de SQLite a PostgreSQL en este sistema **no es una
migración de base de datos, es una reescritura de la capa de acceso a datos.** Cualquier
plan que lo presente como un cambio de cadena de conexión está equivocado. Si el dueño
quiere PostgreSQL por el alquiler de módulos a empresas portuarias, la decisión
razonable es hacerlo **después** de cerrar la deuda de la sección 6, y presupuestarlo
como proyecto propio.

### 4.9 Afinidad de tipos: 266 columnas `REAL` que aceptan texto

> **GOS-274 · HERRAMIENTA HECHA, Y EL CONTEO ESTABA CORTO.**
>
> `backend/herramientas/cifras-sucias.js` hace el recorrido que esta sección
> prescribe. **Solo lee**, abre la base en modo de solo lectura y sin cargar
> `db/database`, porque cargar el módulo del sistema correría migraciones
> sobre la base de producción. Devuelve 1 si encuentra algo, para poder usarla
> en un paso de despliegue:
>
> ```
> DB_PATH=/ruta/produccion.sqlite node herramientas/cifras-sucias.js --ejemplos 3
> ```
>
> **No corrige nada, a propósito:** «12,5» puede ser doce con cinco o ciento
> veinticinco, y eso lo decide quien mire el documento.
>
> **Y el conteo de esta sección estaba corto: son 1.499 columnas numéricas en
> 296 tablas, no 266 en 86.** La diferencia es que acá se contaron solo las
> `REAL`, y las `INTEGER` tienen la misma afinidad — es donde va el dinero en
> unidades menores, o sea las que más importan quedaban fuera de la cuenta.
>
> La medición de «cero sucias» también era **de una sola vez**: nada la
> mantenía. Ahora `tests/cifras-sucias.test.js` la corre en cada suite,
> después de ejercer caminos reales de escritura, y está medida en la otra
> dirección: con una cifra sucia sembrada a propósito, el recorrido la
> encuentra y trae el valor.


SQLite tiene *afinidad* de tipos, no tipos. Una columna `REAL` acepta la cadena
`'no-es-un-numero'` y la guarda **como texto**, sin error. Verificado:

```js
const d = new Database(":memory:");
d.exec("CREATE TABLE t(x REAL, y INTEGER)");
d.prepare("INSERT INTO t(x,y) VALUES(?,?)").run("no-es-un-numero","abc");
// → { x: 'no-es-un-numero', tx: 'text', y: 'abc', ty: 'text' }
d.prepare("INSERT INTO t(x,y) VALUES(?,?)").run("12.5","7");
// → { x: 12.5, tx: 'real', y: 7, ty: 'integer' }
```

La segunda fila muestra el otro lado: una cadena numérica **sí** se convierte. Por eso
el defecto es intermitente: funciona con `"12.5"` y guarda basura con `"12,5"` (coma
decimal, que es lo que teclea un usuario colombiano). Ese es exactamente el defecto que
cerró el commit `c03fb61` ("la TRM 3.900 se leía como 3,9 y el costeo entero salía mil
veces menor").

Lo medido:

- **266 columnas con afinidad `REAL`, repartidas en 86 tablas.** Las concentraciones:
  `charter_fixtures` (13), `agro_costings` (11), `commercial_quotes` (10), `vessels` (8),
  `operation_terms` (8), `commercial_price_matrix` (7), `laytime_calculations` (7),
  `agro_presentations` (6), `fe_document_lines` (6), `ct_dispatches` (6),
  `operations` (5), `pc_products` (5).
  Son las tablas de dinero, peso, flete y tarifa: las que importan.
- **0 valores de tipo texto en columnas numéricas en la base recién sembrada.** Medido
  recorriendo todas las tablas con
  `SELECT count(*) FROM t WHERE typeof(col)='text'`. Los datos de siembra están limpios.
  Eso **no** dice que los datos de producción estén limpios: solo que el defecto no lo
  introduce la siembra.

**Acción obligatoria antes de migrar:** correr ese mismo recorrido contra la base de
**producción**, no contra la sembrada. En PostgreSQL, una columna `double precision` que
reciba `'no-es-un-numero'` aborta la transacción. Si hay una sola fila sucia en 266
columnas, la importación falla a medias. El recorrido es barato y hay que hacerlo:

```js
// contra la base real, en solo lectura
for (const t of tablas)
  for (const c of columnasNumericas(t))
    db.prepare(`SELECT count(*) n FROM "${t}" WHERE typeof("${c}")='text'`).get();
```

También hay 58 restricciones `CHECK` en el esquema. PostgreSQL las acepta, pero su
sintaxis de `CHECK(x IN (...))` con comparación de cadenas es sensible a mayúsculas
igual que SQLite sin `COLLATE NOCASE` (que no se usa: 0 ocurrencias). No debería haber
sorpresas ahí.

### 4.10 Comparaciones con NULL: 4 ocurrencias de `IS ?`, y el defecto que las originó

El antecedente está documentado en `backend/services/operationSpine.js:43-66`: la
consulta del consecutivo de operación decía `organization_id = ?` y recibía `null`.
En SQL, `NULL = NULL` no es verdadero: da NULL. El resultado salía siempre vacío, el
consecutivo volvía a 1 cada vez, y **la segunda operación sin organización del año
chocaba contra la restricción UNIQUE con un error 500**. Se corrigió usando `IS`.

Las cuatro ocurrencias actuales de `IS ?`:

| Archivo:línea | Consulta |
|---|---|
| `backend/services/operationSpine.js:68` | `WHERE operation_code LIKE ? AND organization_id IS ?` |
| `backend/services/managementCore.js:95` | `WHERE audit_id = ? AND requirement_id = ? AND (process_id IS ? OR process_id = ?)` |
| `backend/routes/quotes.js:190` | `WHERE id = ? AND agent_notify_for IS ?` |
| `backend/routes/quotes.js:200` | `WHERE id = ? AND agent_notify_for IS ?` |

**Las cuatro son correctas en SQLite y las cuatro se rompen en PostgreSQL.** `IS` con
un parámetro de valor **no es sintaxis válida de PostgreSQL**: allí `IS` solo admite
`NULL`, `TRUE`, `FALSE`, `UNKNOWN` o `DISTINCT FROM`. El equivalente es
`IS NOT DISTINCT FROM ?`. Si alguien "arregla" el error de sintaxis cambiándolo por `=`,
**reintroduce exactamente el defecto del consecutivo repetido**, y lo hará en silencio
porque ningún error salta.

Esas cuatro líneas merecen un comentario en el código antes de la migración.

Comparaciones `= NULL` restantes: se buscaron con
`grep -rnE "(=|<>|!=)\s*NULL"` filtrando `NOT NULL`, `DEFAULT NULL` e `IS NULL`.
Las que aparecen (`db/database.js:935-939`, `routes/clients.js:136-140`,
`routes/clients.js:728`, `routes/quotes.js:200,219`) están **todas en cláusulas `SET`
de un `UPDATE`**, donde `= NULL` es asignación y es portable. **No queda ninguna
comparación `= NULL` en una cláusula `WHERE` en código de producción.** La única que
había era la de `operationSpine.js` y ya está corregida.

### 4.11 `||` para concatenar — 4 ocurrencias, riesgo bajo

| Archivo:línea | Expresión |
|---|---|
| `backend/services/permissionAccess.js:29` | `p.module_code \|\| '.' \|\| p.action AS perm` |
| `backend/services/permissionAccess.js:88` | `module_code \|\| '.' \|\| action AS perm` |
| `backend/services/permissionAccess.js:305` | `fp.function_id, p.module_code \|\| '.' \|\| p.action AS perm` |
| `backend/db/database.js:3409` | `UPDATE modules SET route_path = '/' \|\| code WHERE route_path IS NULL` |

`||` es el operador de concatenación del SQL estándar y PostgreSQL lo tiene. **Las
cuatro concatenan solo texto, así que las cuatro funcionan igual.** La diferencia que
habría que vigilar es que en PostgreSQL `||` con un operando no textual exige una
conversión explícita; aquí no ocurre. Grupo de riesgo bajo: se verificó y no hay nada
que hacer.

### 4.12 El respaldo también se rompe

`backend/services/backup.js:48` hace `fs.readFileSync(DB_PATH)` sobre el archivo
SQLite **en caliente**, con `journal_mode = WAL` activo. Eso puede producir un respaldo
inconsistente: el WAL vive en un archivo aparte (`-wal`) que no se copia, así que las
transacciones confirmadas y no consolidadas se pierden. Debería usar la API `.backup()`
de better-sqlite3, que es consistente.

En PostgreSQL toda esta estrategia desaparece: el respaldo pasa a ser `pg_dump` o
replicación física, y `services/backup.js` se reescribe completo (son ~110 líneas más
`routes/backup.js`, 5 endpoints). Es trabajo acotado, pero hay que contarlo.

---

## 5. Orden de arranque

`backend/db/database.js` tiene **3.419 líneas** y construye el esquema de forma
imperativa, de arriba abajo, con un orden que **importa**. Las claves externas están
apagadas desde la línea 22 hasta la 206 precisamente porque el orden no se respeta
durante las migraciones.

### 5.1 Orden actual de los módulos de esquema

16 `require("./schema/...")`, en este orden exacto:

| # | Línea | Módulo |
|---|---|---|
| 1 | 2821 | `portOperations` |
| 2 | 2865 | `clientReports` |
| 3 | 2886 | `managementCore` |
| 4 | 2920 | `occupationalSafety` |
| 5 | 2954 | `agribusiness` |
| 6 | 2984 | `portTariffs` |
| 7 | 3012 | `einvoicing` |
| 8 | 3040 | `controlTower` |
| 9 | 3071 | `documentSupport` |
| 10 | 3088 | `animalHealth` |
| 11 | 3163 | `operationSpine` |
| 12 | 3194 | `meatExport` |
| 13 | 3237 | `tenancy` |
| 14 | 3242 | `authority` |
| 15 | 3315 | `permissionAxis` |
| 16 | 3322 | `operationTerms` *(añadido en `0ddda66`)* |

Entre ellos y después de ellos hay bloques de siembra sueltos que **también están
ordenados a propósito**:

- Alrededor de 3326-3356: registro del módulo `authority` en `modules`, sus permisos,
  sus funciones y su riesgo de segregación de funciones. Va **después** de
  `require("./schema/authority")` porque necesita las tablas.
- Alrededor de 3360-3375: **la concesión de todos los módulos a la organización
  propia.** Va al final, deliberadamente.
- Alrededor de 3380-3419: `ALTER TABLE modules ADD COLUMN route_path` y la declaración
  de las rutas. Va al final porque necesita que los 38 módulos ya estén registrados.

### 5.2 Los tres defectos de orden que ya ocurrieron

Están documentados en el propio código. Los tres comparten la misma forma y la misma
razón de haberse escondido.

**(a) La concesión de módulos corría antes de registrarse el último módulo.**
Comentario en `db/database.js`, justo antes del bloque de la organización propia:

> *"Va al FINAL a propósito, cuando ya están registrados todos. Estaba dentro de
> `schema/tenancy.js` y concedía solo los módulos existentes hasta ese punto del
> arranque, así que el último módulo registrado quedaba fuera."*

**(b) Un índice creado antes que su tabla.**
`db/schema/einvoicing.js:148-153`:

> *"Va al FINAL del esquema a propósito. Estaba al principio y la tabla todavía no
> existía: en una base nueva el ALTER y el índice fallaban en silencio, y en la de
> desarrollo funcionaba porque la tabla ya estaba de arranques anteriores."*

**(c) Una constante usada antes de declararse.** El tercer defecto de la serie está
citado en el repositorio como "el mismo error de orden", pero **no se encontró un
comentario que lo describa literalmente** (se buscó `TDZ`, `antes de declarar`,
`ReferenceError`, `usado antes`: sin resultados). **No verificado al detalle.** Lo que
sí está medido y es relevante: `db/database.js` tiene 3.419 líneas en el ámbito del
módulo, con `const` de nivel superior intercaladas entre bloques de ejecución. Un
`const` declarado después de un bloque que lo usa lanza `ReferenceError` (zona muerta
temporal) y mata el arranque, lo cual al menos es ruidoso. Es el menos peligroso de los
tres.

### 5.3 La advertencia que hay que leer antes de tocar `database.js`

**Los tres defectos fallaban en una instalación NUEVA y funcionaban en la de
desarrollo.** Esa es su firma común y la razón de que pasaran desapercibidos:

- La siembra vuelve a correr en cada arranque. Un bloque que depende de algo que se crea
  más abajo **falla la primera vez y acierta la segunda**, porque en el segundo arranque
  lo de más abajo ya existe de la vez anterior.
- La base de desarrollo lleva decenas de arranques encima. Nunca está en el estado del
  primer arranque.
- Muchos fallos son silenciosos: `safeAlter` (`db/database.js:209`) es
  `try { db.exec(sql); } catch (_) {}`, y hay 163 `INSERT OR IGNORE`. Un `ALTER` sobre
  una tabla inexistente o un `INSERT` contra una restricción no satisfecha **no dicen
  nada**.

**Regla para quien monte el servidor y para quien añada algo a `database.js`:**

1. **Agregar algo en el medio de `database.js` puede romper una instalación nueva sin
   romper la de desarrollo.** Es el modo de fallo propio de este archivo.
2. Lo nuevo va **al final**, salvo que haya una razón explícita para otra posición, y la
   razón se escribe en un comentario junto a la línea.
3. Toda verificación se hace **con base vacía**:
   `rm -f db/glvconnect.sqlite && node server.js`, y mirando que no haya avisos. O, sin
   tocar nada, con `DB_PATH=":memory:"`, que es siempre un primer arranque.
4. **Arrancar dos veces y comparar.** Si el primer arranque y el segundo producen
   esquemas distintos, hay un defecto de orden. Se compara contando tablas, índices y
   filas de las tablas de catálogo (`modules`, `permissions`, `functions`,
   `organization_modules`): hoy deben dar 242 / 151 / 38 / 203 / 57 / 38.
5. La prueba `backend/tests/seed-idempotence.test.js` existe para esto. Correrla.

---

## 6. Multi-organización: qué falta

El aislamiento por organización es la base para alquilar módulos a empresas portuarias.
**Está empezado, no terminado.**

### 6.1 Cuántas tablas tienen la columna

Medido recorriendo `PRAGMA table_info` de las 242 tablas:

| | Tablas |
|---|---|
| **Con** columna `organization_id` | **4** |
| **Sin** columna `organization_id` | **238** |

Las cuatro que la tienen: `users`, `operations_spine`, `organization_modules`,
`authorization_requests`.

Es decir: **el 1,7 % del esquema tiene aislamiento propio.** Las otras 238 tablas no
tienen forma de decir a qué organización pertenece una fila. Las que cuelgan de una
tabla con alcance lo heredan por clave externa, pero eso significa que **el filtro hay
que hacerlo en el código, con un `JOIN`, en cada consulta**, y es exactamente ahí donde
se olvida.

Las piezas de infraestructura **sí** están: `services/tenantScope.js` (con
`assertOwned`, `recentDenials`, `grantModule`, y un conjunto `ORG_SCOPED` que enumera
las tablas con alcance), `services/moduleAccess.js`, las tablas `organizations`,
`organization_modules` y `tenant_access_denials`, y el esquema `db/schema/tenancy.js`.
Lo que falta es aplicarlo tabla por tabla.

### 6.2 El detector de fugas y el número de deuda

`backend/tests/tenant-isolation.test.js` (677 líneas) tiene **dos** detectores
estáticos, y hay que distinguirlos:

**Detector directo** (`detectarFugas`, línea 153). Recorre `routes/`, `services/` y
`db/` buscando SQL que toque una tabla de `ORG_SCOPED` **sin mencionar
`organization_id`**. Su umbral es **cero** y pasa. Eso significa que las 4 tablas con
columna propia están filtradas en todas sus consultas. Es lo que hace seguro ir
añadiendo `organization_id` tabla por tabla.

**Detector heredado** (`detectarFugasHeredadas`, línea 125). Es el que encontró lo que
el primero no veía: las **tablas hijas** no tienen `organization_id`, así que su alcance
viene del padre por clave externa y hay que ir a buscarlo. Marca todo archivo de
`routes/` o `services/` que consulte una tabla hija **sin mencionar el alcance en
ninguna parte del archivo** (busca `organization_id`, `operationInScope`, `assertOwned`,
`tenantScope`, `ts.scope`, `scopeOf(`). Un archivo que no nombra el alcance en ningún
sitio no puede estar comprobándolo.

Ese segundo detector no puede exigir cero, porque la migración está planificada y aún no
hecha. En su lugar tiene un **trinquete**:

```js
const DEUDA_ALCANCE_HEREDADO = 64;   // tests/tenant-isolation.test.js:235
```

### 6.3 Qué significa el 64

**El número de deuda de aislamiento es 64.** Son 64 consultas, en 12 archivos, que
tocan una tabla cuyo alcance de organización se hereda del padre, y lo hacen en archivos
que **no mencionan el alcance en ninguna línea**. Cada una es una fuga potencial de datos
entre organizaciones el día que haya más de una organización real en la base.

Medido corriendo la prueba (`node --test tests/tenant-isolation.test.js`, 41 pruebas,
0 fallos). El inventario que imprime:

| Archivo | Consultas |
|---|---|
| `backend/routes/portOps.js` | 17 |
| `backend/services/einvoicing.js` | 11 |
| `backend/services/portOperations.js` | 9 |
| `backend/routes/clientReports.js` | 7 |
| `backend/routes/tariffs.js` | 4 |
| `backend/services/controlTower.js` | 4 |
| `backend/routes/control-tower.js` | 3 |
| `backend/routes/einvoicing.js` | 3 |
| `backend/services/entityCreate.js` | 3 |
| `backend/routes/livestock.js` | 1 |
| `backend/services/animalHealth.js` | 1 |
| `backend/services/clientReports.js` | 1 |
| **Total** | **64** |

**Cómo funciona el trinquete y por qué importa para el alquiler de módulos:**

- La prueba exige `fugas.length <= 64`. **La deuda no puede crecer.** Nadie puede añadir
  una consulta nueva sin alcance sin que la prueba lo diga.
- Si la deuda baja, la prueba imprime un aviso pidiendo que se actualice el número. Es
  deliberado: dejar el tope alto esconderia deuda nueva detrás de deuda saldada.
- Subir el tope tiene que costar. El archivo lleva un **historial de cambios del tope**
  con fecha y motivo (línea 226 y siguientes). Hoy tiene dos entradas: 63 en la medición
  inicial, y 64 con el motivo de la subida —una consulta en `routes/clientReports.js`
  cuya migración exige decidir antes si los perfiles del portal de clientes pertenecen a
  una organización. Se subió el tope en lugar de fingir que se arregló.
- Hay una tercera prueba de salvaguarda (línea 274): si el número de tablas hijas
  detectadas bajara de 10, el detector no estaría mirando nada y pasaría por bueno sin
  trabajar.

**Lo que esto significa para el dueño:** los dos módulos que más interesan para alquilar
a empresas portuarias, **operación portuaria (`portOps`, 17) y tarifario portuario
(`tariffs`, 4)**, están entre los que más deuda concentran. 21 de las 64. Y facturación
electrónica suma 14 más. **No se puede abrir el sistema a una segunda organización antes
de bajar esa deuda**, al menos en esos módulos: una empresa portuaria vería datos de la
otra. El detector dice exactamente dónde mirar.

El estado de la migración está en `glv-connect/docs/COLA_DE_TRABAJO.md` como "Fase 5".

---

## 7. Qué NO está listo para producción

Cada hallazgo con archivo y línea. **Ningún valor de secreto aparece en este
documento.**

### 7.1 Secreto de desarrollo escrito en el código, sin guarda de producción — GRAVE

`backend/routes/registration.js:24-26`

```js
function codeSecret() {
  return process.env.REGISTRATION_CODE_SECRET || "<valor literal en el código>";
}
```

El literal está escrito en el fuente (su propio texto dice que hay que cambiarlo en
producción) y **nada comprueba que se haya cambiado**. No hay guarda por `NODE_ENV`, al
contrario de lo que sí hacen los tres puentes (`KYC_BRIDGE_SECRET`,
`QUOTE_BRIDGE_SECRET`, `SUPPLIER_BRIDGE_SECRET`, todos fail-closed).

Esa clave es el HMAC con el que se guarda el código de verificación del **registro
público de clientes** (`routes/registration.js:28-32`, `hashCode`). El código es de 6
dígitos (`genCode`, línea 34): el espacio es de un millón. Con la clave conocida,
cualquiera que consiga leer una fila de `registration_codes` puede recuperar el código
por fuerza bruta de forma instantánea y completar un registro **a nombre del correo de
otra persona**. El límite de 5 intentos y el de peticiones por IP protegen el ataque
en línea, no el fuera de línea.

**Acción:** exigir `REGISTRATION_CODE_SECRET` al arrancar en producción, igual que se
exige `JWT_SECRET`, y quitar el literal. Si se despliega sin esto, el registro público
está comprometido desde el primer día.

### 7.2 Datos personales guardados en claro sin avisar, en tres rutas — GRAVE

El cifrado de datos personales en reposo es condicional: `pii.isConfigured() ?
pii.encrypt(x) : x`. Si `PII_ENCRYPTION_KEY` falta, **se guarda el texto en claro y no
pasa nada**.

Tres rutas **sí** se protegen rechazando la petición en producción:

- `backend/routes/clients.js:65` → 503
- `backend/routes/quotes.js:84` → 503
- `backend/routes/suppliers.js:56` → 503

Tres rutas **no** se protegen y escriben en claro:

| Archivo:línea | Qué guarda en claro |
|---|---|
| `backend/routes/registration.js:117` | `pending_data` del formulario de registro de clientes (datos completos del formulario público) |
| `backend/routes/registration.js:222` | `kyc_data` del cliente recién creado |
| `backend/routes/client-portal.js:75`, `:151` | `kyc_data` que el propio cliente edita desde el portal |
| `backend/routes/documents.js:279` | `client_id_doc_b64` — **el documento de identidad escaneado del cliente** |

`documents.js:279` es el peor de los cinco: un documento de identidad en base64 sin
cifrar. Y el camino de `registration.js` es justamente el **público**, el que usa alguien
que no tiene cuenta todavía.

**Acción:** o se exige `PII_ENCRYPTION_KEY` al arrancar en producción (lo más simple y
lo correcto: `utils/piiCrypto.js:15` ya tiene la validación, solo hay que llamarla en
`server.js` junto a la de `JWT_SECRET`), o se añade la guarda de 503 a esas tres rutas.
Lo primero.

> ### CERRADO por la segunda vía, y la recomendación de arriba quedó OBSOLETA
>
> **Estado (verificado 2026-12-11, GOS-258):** los cinco caminos tienen su guarda
> de 503 desde GOS-31 —`bloqueaSinCifrado`—, y hay un **trinquete** que exige que
> toda ruta que cifre datos personales la llame. Eso es la segunda vía, no la
> primera.
>
> **Y la primera vía NO debe implementarse. Lo intenté en GOS-258 y la deshice.**
>
> Escribí la guarda de arranque, la medí en los dos sentidos —el servidor se
> niega sin la llave y arranca con ella— y al correr la suite completa rompió
> **tres pruebas** cuyo sujeto es precisamente el modo degradado: con el servidor
> corriendo en producción y la llave ausente, las rutas de datos personales
> responden 503 y **el resto del sistema sigue trabajando**.
>
> Eso no es un detalle de pruebas: es la decisión correcta para una empresa que
> opera. Una llave de cifrado que falta **no debería detener los fletes, la
> facturación y la nómina**; debería detener solo los caminos que escribirían
> datos personales en claro. La guarda de arranque cambia disponibilidad por
> nada, porque las rutas ya están cubiertas y el trinquete impide que se
> descubran.
>
> Tampoco cierra el hueco que parecería cerrar: una ruta que escriba datos
> personales **sin cifrarlos en absoluto** no la detecta el trinquete —no llama a
> `encrypt`— ni la detiene la guarda de arranque, que solo exige que la llave
> exista, no que se use.
>
> Esta recomendación era correcta **cuando se escribió**: fue antes de GOS-31, o
> sea antes de que existieran las guardas de ruta y su trinquete. Queda anotada
> como obsoleta en vez de borrada, porque el expediente es también el registro de
> lo que se pensó y por qué cambió.

### 7.3 `NODE_ENV` se compara de dos maneras distintas — GRAVE

| Archivo:línea | Comparación |
|---|---|
| `backend/server.js:14` | `(process.env.NODE_ENV \|\| "").toLowerCase() === "production"` |
| `backend/server.js:111` | igual |
| `backend/routes/auth.js:21` | igual |
| `backend/routes/clients.js:24` | igual |
| `backend/routes/quotes.js:26` | igual |
| `backend/routes/suppliers.js:20` | igual |
| **`backend/db/database.js:1154`** | **`process.env.NODE_ENV === "production"`** (sin normalizar) |

Con `NODE_ENV=Production` o `NODE_ENV=PRODUCTION`, los siete primeros sitios dicen
"producción" y el octavo dice "no". El octavo es el que decide si **se exige
`SEED_ADMIN_PASSWORD` al sembrar una base vacía** (`db/database.js:1155`).

Resultado en una instalación nueva mal etiquetada: el servidor arranca en modo
producción, se siembra la base, y la contraseña del super administrador **se genera al
azar y no se imprime nunca** (`db/database.js:1162` solo avisa de que se generó). Nadie
puede entrar, y hay que reparar la base a mano.

**Acción:** normalizar `db/database.js:1154` igual que los demás. Es una línea.

### 7.4 Siete cuentas activas con una contraseña que nadie conoce

`backend/db/database.js:1165-1177`. Al sembrar una base vacía se crean 8 usuarios. Siete
de ellos (cinco agentes comerciales, uno de legal, uno de finanzas, con roles reales
`AGENTE`, `COMPLIANCE`, `ACCOUNTING`) comparten **una única contraseña aleatoria
generada en la línea 1165 que no se imprime, no se guarda y no se devuelve a nadie**.
Quedan con `active = 1`.

No es una fuga: la contraseña es aleatoria de 16 bytes, nadie puede adivinarla. Es un
problema distinto: **siete cuentas que existen, están activas, tienen rol, y son
irrecuperables salvo que un administrador las restablezca una por una.** En una
instalación nueva en el servidor propio eso es basura que hay que limpiar o restablecer
el primer día. Hay que decidir cuál de las dos antes de arrancar.

El octavo usuario (el super administrador) sí recibe `SEED_ADMIN_PASSWORD` cuando está
definida, y queda con `first_login = 0`; si se generó al azar, `first_login = 1`.

### 7.5 `console.log` en el camino caliente · CERRADO en GOS-262

> **GOS-262 · CERRADO.** El registro de llegada se cambió por el registrador
> estructurado que ya existía sin usarse (`middleware/requestLogger.js`): una
> línea JSON al TERMINAR, con estado, duración, id de petición y empresa.
> `LOG_PETICIONES=off` lo apaga. Se quitó la escritura por cada imagen servida
> del proxy. El defecto mayor no era el costo sino que la línea anunciaba la
> llegada y nunca el resultado: un registro sin estado no sirve para encontrar
> el 500, que es lo único que se hace con él. Medido en
> `tests/registro-de-peticiones.test.js` con cinco sabotajes.
>
> También se borró el `SENSITIVE_HEADERS` del registrador: seis encabezados
> «que nunca deben aparecer en los registros» y **ninguna línea del archivo lo
> leía**. Una constante con ese nombre no protege, enseña confianza falsa. La
> regla la hace cumplir la prueba, que manda un Authorization, una cookie y un
> token en la consulta y afirma que ninguno sale.


`backend/server.js:102-107`:

```js
if (!UNDER_TEST_RUNNER) {
  app.use((req, _res, next) => {
    console.log(`→ ${req.method} ${req.path}`);
    next();
  });
}
```

**Una línea de log sincrónica por cada petición HTTP, a stdout.** Está condicionada a no
estar bajo el corredor de pruebas (por una razón real y bien documentada en las líneas
85-101: corrompía la comunicación del corredor con sus procesos hijos), pero **no está
condicionada a `NODE_ENV`**, así que en producción corre siempre. `console.log` a una
tubería es sincrónico y bloquea el bucle de eventos. En una plataforma que recoge los
logs esto es un costo por petición y un crecimiento sin techo del disco en un servidor
propio.

Otros `console.log` en caminos de petición:

| Archivo:línea | Qué registra |
|---|---|
| `backend/routes/media.js:562` | `[proxy] Fetching R2 asset: <host>` — una línea por cada imagen servida por el proxy. **Es el camino más caliente del sistema** después del registro global. |
| `backend/routes/media.js:891-953` | 10 `console.log` en la reconciliación de medios. Es una tarea administrativa, no una petición normal: aceptable. |
| `backend/services/backup.js:62`, `:93` | una línea por respaldo subido y por respaldo purgado. Aceptable. |
| `backend/db/database.js` | 5, todos de arranque. Aceptable. |

Totales medidos en producción (sin `tests/`): 46 `console.log`, 136 `console.error`,
32 `console.warn`. Los `console.error` y `console.warn` no son el problema: son
arranque y errores. **El problema son dos líneas: `server.js:104` y `media.js:562`.**

**Acción:** envolver el registro global en `if (!IS_PRODUCTION)` o cambiarlo por un
registrador con niveles. Ya existe `backend/middleware/requestLogger.js`, que no se usa
en `server.js`: conviene revisar por qué.

### 7.6 Rutas sin autenticación

Medido comprobando qué archivos de `routes/` no tienen `router.use(authenticate)`.
De los 43, **38 llaman `router.use(authenticate)` y autentican todo el archivo**. Los 5
restantes son `_helpers.js` (andamiaje, 0 endpoints), `auth.js`, `quotation.js` y
`suppliers.js` (autentican endpoint por endpoint) y `registration.js` (no importa
`authenticate` en absoluto). Los endpoints públicos del sistema son estos:

| Endpoint | Archivo:línea | Protección que tiene |
|---|---|---|
| `POST /registration/request-code` | `registration.js:65` | límite de 8 peticiones / 15 min por IP. **Ninguna autenticación.** Público a propósito. |
| `POST /registration/verify-code` | `registration.js:149` | 15 / 15 min, 5 intentos por código. **Ninguna autenticación.** Ver 7.1. |
| `POST /registration/resend-code` | `registration.js:292` | 4 / 15 min, máximo 3 reenvíos |
| `POST /cotizacion/request` | `quotation.js:46` | límite de peticiones. Público a propósito (formulario web). |
| `POST /quotes/intake` | `quotes.js:79` | clave compartida `X-GLV-Bridge-Key`, fail-closed, ≥32 caracteres |
| `POST /suppliers/intake` | `suppliers.js:51` | clave compartida, fail-closed |
| `POST /auth/login` | `auth.js:97` | tiene que ser público |
| `POST /auth/forgot-password` | `auth.js:195` | límite de peticiones |
| `POST /auth/reset-password` | `auth.js:229` | el token del enlace. **Sin límite de peticiones propio** (solo el global `apiLimiter`) |
| **`GET /health`** | `server.js:168` | **ninguna** |

`routes/registration.js` **no importa `authenticate` en absoluto**: sus tres endpoints
son públicos por diseño. `quotation.js` y `suppliers.js` autentican por endpoint, no
globalmente, y se verificó que los endpoints de lectura (`/leads`, `/applications`) sí
llevan `authenticate` más un permiso.

**El hallazgo real aquí es `GET /health`** (`server.js:168-177`): sin autenticación,
devuelve el número de usuarios de la base, el número de activos de medios y el estado de
las migraciones (`db.getMigrationStatus()`). Es reconocimiento gratuito para un
atacante, y lo necesita la comprobación de salud de la plataforma. **Acción:** separar
un `/health` que devuelva solo `{ ok: true }` del endpoint con detalle, y poner este
último detrás de autenticación.

`POST /auth/reset-password` sin límite propio, teniendo `forgot-password` el suyo
(`authLimiter`), parece un olvido. Merece revisión.

### 7.7 `try/catch` vacíos que se tragan errores · CERRADO EN LO QUE IMPORTA (GOS-262)

> **GOS-262 · CERRADO en lo que importa.** `safeAlter` ya distingue: «duplicate
> column name» sigue en silencio —es el caso normal de cada arranque, y si
> gritara, 134 avisos taparían el que importa—; **cualquier otro error se
> registra y queda en `db.alteracionesRechazadas`**. Se agregaron `safeIndex`
> (un UNIQUE que no se crea por datos repetidos deja de garantizar lo que
> garantizaba, en silencio) y `safeRelleno` (un UPDATE de migración que falla
> deja filas a medio migrar). Los cinco `catch(_){}`  directos de
> `database.js` y el del índice de idempotencia de `einvoicing.js` pasan por
> ellos.
>
> La mitad que convierte esto en garantía es `tests/alter-silencioso.test.js`:
> afirma que **en una base nueva y completa esa lista queda VACÍA**. Un
> `console.error` que nadie lee es otra forma de silencio.
>
> **Y encontró un defecto real en su primer arranque.** Los cuatro
> `ALTER TABLE media_assets` de GOS-07A corrían **70 líneas antes del CREATE**,
> fallaban con «no such table», y el CREATE tampoco declara esas columnas: en
> cualquier instalación nueva `language`, `author_id`, `dam_version` y
> `dam_status` **no existían**, y como `DELETE /media/:id` y
> `POST /media/:id/restore` escriben `dam_status`, **borrar una imagen devolvía
> 500**. Es el defecto (b) de la sección 5.2, vivo. Movidos después del CREATE,
> con prueba de conducta.
>
> **El punto de `rbac.js:55` de la tabla de abajo estaba MAL REPORTADO.** Decía
> que si la consulta de permisos falla «la decisión de acceso cae al eje de
> nivel de rol». No es así: debajo del `catch` hay un 403. Falla cerrado. El
> expediente le creyó al comentario del archivo, que era el que mentía. Se
> corrigió el comentario, se agregó el `console.error` que faltaba —negar en
> silencio es correcto para la seguridad e inútil para el diagnóstico— y se
> escribió `tests/permiso-falla-cerrado.test.js`, porque `requirePermission`
> **no tenía una sola prueba**.
>
> Siguen abiertos, nombrados y sin medir uno por uno: `clients.js:866`,
> `governance.js:43`, `customs.js:28`, `tenantScope.js:177`, `_helpers.js:36`
> y los doce de la última fila.


Medido con dos patrones en código de producción: **23 ocurrencias de `catch (_) {}`**
(cuerpo totalmente vacío) y **12 de `catch { }`** con el cuerpo vacío o solo un
comentario. **35 `catch` que no hacen absolutamente nada**, repartidos en unos 20
archivos. Aparte hay unos 20 más que asignan un valor por defecto
(`catch { return null }`, `catch { cand = [] }`), que son legítimos y no se cuentan.

Comandos:

```
grep -roE "catch\s*\(\s*_?[a-zA-Z0-9_]*\s*\)\s*\{\s*\}" --include=*.js backend/ --exclude-dir=node_modules --exclude-dir=tests | wc -l   # 23
grep -roE "catch\s*\{\s*(/\*[^*]*\*/)?\s*\}"            --include=*.js backend/ --exclude-dir=node_modules --exclude-dir=tests | wc -l   # 12
```

Los que importan, por orden de daño posible:

| Archivo:línea | Código | Por qué importa |
|---|---|---|
| **`backend/db/database.js:209`** | `const safeAlter = (sql) => { try { db.exec(sql); } catch (_) {} };` | **El más peligroso del sistema.** Lo usan los 16 módulos de esquema para todos sus `ALTER TABLE`. Un `ALTER` sobre una tabla que no existe todavía **no dice nada**. Es el mecanismo exacto por el que se escondió el defecto (b) de la sección 5.2. El nombre lo justifica como "seguro" (añadir una columna que ya está), pero tapa dos cosas distintas con el mismo silencio. |
| **`backend/routes/_helpers.js:36`** | `catch { /* la auditoría nunca bloquea */ }` | La política es correcta: no se detiene un despacho porque falle la bitácora. Pero el comentario del propio archivo (líneas 18-24) documenta que ese `catch` **estuvo tapando que la inserción fallaba en TODAS las llamadas**: faltaban columnas y `username` es NOT NULL. **Once módulos creían dejar rastro y no dejaban ninguno.** Ya está corregido, pero el silencio sigue ahí para la próxima vez. |
| `backend/db/database.js:248`, `:257`, `:265` | `catch(_) {}` sobre `db.exec` de índices y un índice UNIQUE parcial sobre `clients(glv_code_permanent)` | si el índice único no se crea, la unicidad del código permanente de cliente deja de estar garantizada por la base y nadie se entera |
| `backend/db/database.js:932`, `:956` | `ALTER TABLE clients ADD COLUMN pii_cleared_at` / `name_pii_cleared_at` | columnas de borrado de datos personales. Si no se crean, el borrado no deja marca |
| `backend/db/schema/einvoicing.js:166` | `catch { /* el índice ya existe */ }` sobre el índice UNIQUE de idempotencia de `fe_documents` | el comentario del archivo dice que ese índice **es lo único que detiene un doble clic simultáneo** en la emisión de una factura. Si no se crea, se emiten dos |
| `backend/middleware/rbac.js:55` | `catch { /* table not ready yet — fall through to level check */ }` | **si la consulta de permisos falla por cualquier motivo, la decisión de acceso cae al eje de nivel de rol.** Es un camino de degradación en el control de acceso que no deja rastro |
| `backend/services/tenantScope.js:177` | `catch { /* el registro nunca bloquea la negación */ }` | el registro en `tenant_access_denials` es la auditoría del aislamiento multi-organización. Si falla, la negación funciona pero no queda prueba |
| `backend/routes/clients.js:866` | `catch (e) {}` sobre `r2.getSignedDownloadUrl` | la URL del documento queda sin definir y el cliente recibe algo incompleto sin explicación |
| `backend/routes/governance.js:43` | 2 `ALTER TABLE tasks` en una línea con `catch(_){}` | mismo riesgo que `safeAlter`, y encima está minificado en una línea |
| `backend/routes/customs.js:28` | `function audit(...)` con `catch(_){}` | copia local del patrón de `_helpers.js`, con el mismo riesgo y sin su comentario |
| `backend/server.js:166` | `catch (_) {}` sobre `getMigrationStatus()` | solo afecta al detalle del `/health` |
| `backend/routes/visual-evidence.js:54`, `:68`; `vessel-charter.js:66`; `operations.js:173`; `client-portal.js:28`; `clients.js:475`, `:533`; `auth.js:109`, `:219`; `commercial.js:714`, `:797`; `registration.js:319` | varios | sin revisar uno por uno. **No verificado** si alguno esconde un fallo activo |

**Acción mínima antes de pasar a producción:** cambiar `safeAlter` para que distinga
"la columna ya existe" (ignorar) de cualquier otro error (registrar con `console.error`
el SQL y el mensaje). Es una función de tres líneas y tapa el modo de fallo más costoso
que ha tenido este proyecto. Y correr `tests/seed-idempotence.test.js` sobre base vacía
después de cambiarla.

### 7.8 Otros que no entran en las categorías pedidas, pero bloquean

| Hallazgo | Archivo:línea | Impacto |
|---|---|---|
| Respaldo inconsistente | `backend/services/backup.js:48` | `fs.readFileSync` sobre SQLite en WAL caliente. El archivo `-wal` no se copia. **El respaldo puede estar corrupto y nadie se enteraría hasta restaurarlo.** Usar la API `.backup()`. |
| Limitador de peticiones en memoria | `backend/middleware/rateLimiter.js:16-18` | `Map<ip, timestamps[]>` en el proceso. **Con más de un proceso (cluster, PM2, varias réplicas) el límite se multiplica por el número de procesos** y deja de proteger. Y se pierde en cada reinicio. Si el servidor propio va a correr más de un worker, hay que cambiarlo. |
| Purga del limitador por azar | `backend/middleware/rateLimiter.js:24` | la limpieza de entradas viejas corre con `Math.random() < 0.001`. Con tráfico bajo el `Map` crece y no se purga casi nunca: fuga de memoria lenta. |
| Proxy del frontend en desarrollo incompleto | `glv-connect/frontend/vite.config.js` | el proxy de desarrollo solo reenvía 4 prefijos (`/auth`, `/documents`, `/audit`, `/users`) de los **43 montados** en `server.js`. Quien levante el frontend en desarrollo verá fallar casi todos los módulos y creerá que están rotos. Hay que completarlo o usar una regla comodín. |
| Texto de arranque desactualizado | `backend/server.js:253` | dice "defaulting to 3001" cuando el defecto real es 8080 (línea 251). Confunde al depurar el primer arranque. |
| Avisos de la plataforma anterior en el código | `backend/db/database.js:15-16`, `server.js:19`, `:25`, `:28`, `:133` | varios mensajes de error dicen qué hacer "en las variables de entorno de Railway" y "crear un volumen de Railway". En un servidor propio esas instrucciones son falsas y mandan a quien instale al sitio equivocado. Hay que reescribirlas. |

---

## 8. Pasos de instalación en un servidor Linux limpio

Probados mentalmente contra lo leído. **Donde un paso depende de algo que no se pudo
verificar, lo dice.**

### Paso 0 — Decisiones que hay que tomar antes de tocar el servidor

No son opcionales; cada una cambia los pasos siguientes.

1. **Base de datos.** SQLite (lo que hay) o PostgreSQL. Si es PostgreSQL, **leer la
   sección 4 completa antes de prometer una fecha**: son 116 transacciones sincrónicas,
   152 lecturas de `lastInsertRowid`, 327 `datetime('now')` y 220 secuencias. Esta guía
   asume SQLite.
2. **Multi-organización.** Si va a entrar una segunda organización (una empresa
   portuaria), **la deuda de 64 de la sección 6 tiene que bajar primero** en
   `portOps` (17), `tariffs` (4) y `einvoicing` (14) como mínimo. Con la deuda como
   está, una empresa portuaria vería datos de la otra.
3. **Los siete usuarios sembrados** (7.4): restablecerlos o desactivarlos. Decidirlo
   ahora, no después del primer arranque.
4. **Versión de Node:** 22 LTS (sección 2.3).

### Paso 1 — Sistema operativo y paquetes base

```bash
sudo apt update
sudo apt install -y build-essential python3 pkg-config libvips-dev git
```

- `build-essential` y `python3`: los necesita `node-gyp` para compilar
  `better-sqlite3`. Verificado contra `nixpacks.toml`, que instala `gcc`, `gnumake` y
  `python3` por este motivo.
- `libvips-dev` y `pkg-config`: los necesita `sharp` 0.34. El `nixpacks.toml` lo dice
  explícitamente. **No verificado:** `sharp` 0.34 publica binarios precompilados para
  linux-x64-glibc y puede que no compile nada, en cuyo caso `libvips-dev` sobra. Instalar
  igual: ocupa poco y si hace falta, falta.

### Paso 2 — Node 22

Instalar Node 22 LTS por el método que use la distribución (NodeSource, `nvm`, o el
paquete de la distribución si ofrece 22). Verificar:

```bash
node -v    # debe decir v22.x
npm -v
```

**No verificado:** no se probó una instalación limpia en este expediente. Lo que sí está
medido es que el suite pasa en Node 22.23.5 y que el `Dockerfile` fija Node 20.

### Paso 3 — Código

```bash
git clone <repositorio> /opt/gos
cd /opt/gos
git checkout <rama o etiqueta de producción>
git status      # tiene que estar limpio: ver la advertencia del encabezado
```

### Paso 4 — Dependencias

```bash
cd /opt/gos/glv-connect/backend
npm ci --omit=dev          # omite nodemon y supertest
npm rebuild better-sqlite3 # recompila el nativo contra este Node
```

`npm ci` requiere que `package-lock.json` esté presente y al día; lo está
(`backend/package-lock.json` existe). **Si se quiere poder correr las pruebas en el
servidor, usar `npm ci` sin `--omit=dev`**, porque `supertest` es dependencia de
desarrollo y 69 archivos de prueba lo necesitan. Recomendado: instalarlas. Un servidor
al que no se le puede correr el suite no se puede verificar.

El `npm rebuild` lo hace también el `nixpacks.toml` del repositorio, con el comentario
"recompilar el módulo nativo de SQLite contra el binario de Node actual". Es necesario
siempre que cambie la versión de Node.

### Paso 5 — Compilar el frontend

```bash
cd /opt/gos/glv-connect/frontend
npm ci
npm run build
mkdir -p ../backend/public
cp -r dist/. ../backend/public/
```

La última línea es la que importa y es fácil de olvidar: `server.js:202` busca el
frontend en `backend/public/index.html`. Si no está, **el servidor arranca igual** y
responde `{ ok: true, api: "GLV-Connect", hint: "Frontend not built" }` a todo
(`server.js:241`). Parece funcionar; no funciona.

Si el frontend se compila en otra máquina, basta con copiar `dist/` a
`backend/public/`. No hace falta Node para servirlo.

**No verificado:** el `Dockerfile` pasa `VITE_API_URL=""` al compilar, lo que hace que
el frontend llame a rutas relativas del mismo origen. Es lo correcto cuando el backend
sirve el frontend, que es este caso. Si en el servidor propio se van a separar en dos
dominios, hay que fijar `VITE_API_URL` **antes** de `npm run build` y ajustar
`ALLOWED_ORIGINS`. No se verificó cómo lee el frontend esa variable.

### Paso 6 — Generar los secretos

En el servidor, no en una máquina de desarrollo. **Los valores no se escriben en ningún
documento, ni en el historial de git, ni se pegan en un chat.**

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"  # JWT_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"  # PII_ENCRYPTION_KEY (64 hex exactos)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"  # REGISTRATION_CODE_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"  # cada *_BRIDGE_SECRET
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))" # SEED_ADMIN_PASSWORD
```

`PII_ENCRYPTION_KEY` **tiene que ser 64 caracteres hexadecimales exactos**:
`utils/piiCrypto.js:13` valida el patrón, no solo la longitud, precisamente porque una
cadena de 64 caracteres no hexadecimales pasaría una comprobación de longitud y
produciría una clave truncada.

### Paso 7 — Archivo `.env`

`server.js:1` hace `require("dotenv").config()`, así que lee `.env` del directorio de
trabajo del proceso. Crear `/opt/gos/glv-connect/backend/.env` con permisos `600` y
propietario del usuario del servicio:

```
NODE_ENV=production
PORT=8080
JWT_SECRET=
JWT_EXPIRES_IN=
ALLOWED_ORIGINS=
DB_PATH=/var/lib/gos/glvconnect.sqlite
SEED_ADMIN_PASSWORD=
PII_ENCRYPTION_KEY=
REGISTRATION_CODE_SECRET=
KYC_BRIDGE_SECRET=
QUOTE_BRIDGE_SECRET=
SUPPLIER_BRIDGE_SECRET=
SMTP_HOST=
SMTP_PORT=
SMTP_USER=
SMTP_PASS=
MAIL_FROM=
MAIL_TO=
R2_ENDPOINT=
R2_BUCKET_NAME=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_PUBLIC_URL=
ANTHROPIC_API_KEY=
```

`NODE_ENV=production` **en minúsculas exactas**: ver 7.3.

`ALLOWED_ORIGINS` lleva los orígenes `https://` separados por coma, sin ruta y sin
comodines (`utils/corsOrigin.js` los valida y el servidor se niega a arrancar si no
cumplen). Si el backend sirve el frontend desde el mismo dominio, el único origen es ese
dominio.

### Paso 8 — Directorio de datos y la trampa de `/data`

```bash
sudo mkdir -p /var/lib/gos
sudo chown <usuario-del-servicio>:<grupo> /var/lib/gos
sudo chmod 700 /var/lib/gos
ls -d /data 2>/dev/null && echo "ATENCION: /data existe y va a pisar DB_PATH"
```

**La última línea no es opcional.** `db/database.js:11` usa
`fs.existsSync("/data") ? "/data/glvconnect.sqlite" : (process.env.DB_PATH || ...)`.
Si `/data` existe, **`DB_PATH` se ignora**. Si el comando imprime el aviso, hay dos
opciones: usar `/data` a propósito (y entonces `DB_PATH` no sirve de nada y hay que
documentarlo), o corregir esa línea para que `DB_PATH` tenga prioridad. Elegir una. No
dejarlo.

El directorio necesita permiso de escritura **para el directorio, no solo para el
archivo**: SQLite en modo WAL crea `glvconnect.sqlite-wal` y `-shm` al lado.

### Paso 9 — Primer arranque y verificación del esquema

Antes de poner nada delante:

```bash
cd /opt/gos/glv-connect/backend
node server.js
```

Mirar la salida. Lo que **tiene** que aparecer:

- `[DB] path: /var/lib/gos/glvconnect.sqlite` — si dice otra cosa, volver al paso 8.
- `[CORS] mode=PRODUCTION` — si dice `DEVELOPMENT`, `NODE_ENV` no llegó.
- `GLV-Connect API en puerto 8080`.

Lo que **no** tiene que aparecer:

- `FATAL:` seguido de salida del proceso — falta o es corto `JWT_SECRET`, o
  `ALLOWED_ORIGINS` tiene formato inválido.
- `Error: SEED_ADMIN_PASSWORD is required for an empty production database` — falta ese
  valor.
- `[DB] Development bootstrap password generated` — **si aparece en producción, el
  defecto de 7.3 se activó**: `NODE_ENV` no se reconoció como producción en
  `database.js` y la contraseña del super administrador se generó al azar sin
  imprimirse. Parar, corregir `NODE_ENV`, borrar la base y empezar de nuevo.
- `WARNING: Frontend build not found` — volver al paso 5.
- `[DB] WARNING: /data volume not found` — este aviso es **normal y correcto** en un
  servidor propio sin `/data`; el texto es de la plataforma anterior (ver 7.8) y hay que
  reescribirlo para no asustar a quien instale.

Después, con el servidor **detenido**, verificar el esquema con los números de la
sección 1:

```js
// node, desde glv-connect/backend
process.env.DB_PATH = "/var/lib/gos/glvconnect.sqlite";
const db = require("./db/database");
for (const m of ["procurement","customs","price-center","vessel-charter","commercial"])
  require("./routes/" + m);
db.prepare("SELECT count(*) c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get();
// esperado: 242  (240 antes del commit 0ddda66 — ver el encabezado)
db.prepare("SELECT count(*) c FROM modules").get();               // 38
db.prepare("SELECT count(*) c FROM organization_modules").get();  // 38
db.prepare("SELECT count(*) c FROM permissions").get();           // 203
db.prepare("SELECT count(*) c FROM functions").get();             // 57
```

Si `organization_modules` no da 38, el defecto (a) de la sección 5.2 volvió: algún
módulo se registró después de la concesión.

**Arrancar una segunda vez y repetir el conteo.** Si cambia algo, hay un defecto de
orden (sección 5.3).

### Paso 10 — Pruebas

```bash
cd /opt/gos/glv-connect/backend
node --test tests/*.test.js
```

Son 69 archivos. Requiere que `supertest` esté instalado (paso 4) y Node 22
(sección 2.3). **No verificado:** no se ejecutó el suite completo en este expediente,
solo `tests/tenant-isolation.test.js` (41 pruebas, 0 fallos). Los 6 archivos que piden
`--experimental-test-isolation=none` en su cabecera pueden necesitar una corrida aparte;
el script `npm test` del `package.json` **no pasa ese flag**, así que el comando
documentado y el comando configurado no coinciden. Hay que resolverlo.

### Paso 11 — Servicio del sistema

Crear una unidad de systemd que corra `node server.js` con
`WorkingDirectory=/opt/gos/glv-connect/backend`, como usuario sin privilegios, con
`Restart=on-failure` y `EnvironmentFile` apuntando al `.env` (o dejando que `dotenv` lo
lea, pero no las dos cosas a la vez).

**Un solo proceso.** Dos razones medidas: (1) `better-sqlite3` es una conexión por
proceso y varios escritores sobre el mismo archivo se serializan por bloqueo, (2) el
limitador de peticiones es un `Map` en memoria del proceso y con N procesos el límite se
multiplica por N (7.8). No usar el modo cluster de PM2 sin resolver antes las dos cosas.

**No verificado:** no se escribió ni probó una unidad concreta de systemd.

### Paso 12 — Proxy inverso y TLS

Poner nginx (o Caddy) delante, con el certificado, reenviando a `127.0.0.1:8080`.

`server.js:156` hace `app.set("trust proxy", 1)`, que significa **exactamente un proxy
delante**. Con esa configuración Express toma la IP del cliente del último salto de
`X-Forwarded-For`. Si se encadenan dos proxies (por ejemplo un CDN delante de nginx),
`req.ip` será la del proxy intermedio y **el limitador de peticiones dejará de
distinguir clientes**: todas las peticiones contarán como una sola IP. Si hay CDN, hay
que ajustar ese número.

El proxy tiene que permitir cuerpos de petición de hasta 10 MB: `server.js:153-154`
fija ese límite en Express (`express.json({ limit: "10mb" })`), y nginx por defecto
limita a 1 MB (`client_max_body_size`). Las subidas de evidencia visual y de medios
fallarían con un 413 del proxy sin llegar a la aplicación.

### Paso 13 — Respaldos

El respaldo automático actual sube a almacenamiento compatible con S3 y **solo arranca
si R2 está configurado** (`server.js:288`, 5 segundos después del arranque). Si en el
servidor propio no se va a usar ese almacenamiento, **no hay respaldo de ningún tipo**.

Mientras eso se decida, un respaldo mínimo de SQLite correcto:

```bash
sqlite3 /var/lib/gos/glvconnect.sqlite ".backup '/var/backups/gos/gos-$(date -u +%Y%m%dT%H%M%SZ).sqlite'"
```

`.backup` es consistente con WAL. **`cp` del archivo no lo es**, y es lo que hace hoy
`services/backup.js:48` (ver 7.8). Programarlo con systemd timer o cron, con rotación.

Verificar que el respaldo sirve, no solo que existe: restaurarlo en una copia y correr
el conteo del paso 9. Un respaldo nunca restaurado no es un respaldo.

### Paso 14 — Primer inicio de sesión y limpieza

1. Entrar con el super administrador y la contraseña de `SEED_ADMIN_PASSWORD`.
2. Cambiarla.
3. Resolver los **siete usuarios sembrados** (7.4): restablecer su contraseña uno por
   uno o desactivarlos.
4. Revisar los 4 **documentos de ejemplo** y las 4 **entradas de auditoría** que siembra
   `db/database.js:1200-1215` (clientes, destinos e IP ficticios). En una instalación de
   producción son datos de demostración que hay que borrar.
5. Comprobar que `/health` ya no es público (7.6), si se aplicó la corrección.

### Lo que este plan NO cubre y hay que resolver aparte

- **Importar los datos existentes** de la instalación actual. Si el destino también es
  SQLite, en principio es copiar el archivo con el servidor detenido y verificar el
  esquema con el paso 9; **no verificado**, porque no se tuvo acceso a la base de
  producción. Si el destino es PostgreSQL, ver la sección 4 entera y el recorrido de
  afinidad de tipos de 4.9, que es **obligatorio** antes de intentar la importación.
- **Correo saliente.** `nodemailer` necesita un SMTP que acepte el dominio del
  remitente. Sin eso, el registro público de clientes no puede completarse: no llega el
  código. No se verificó ninguna configuración concreta.
- **Almacenamiento de medios.** O se mantiene el almacenamiento compatible con S3, o se
  reescriben `storage/r2.js`, `services/backup.js` y las 24 rutas de `routes/media.js`
  para disco local. Lo segundo es trabajo, no configuración.
- **Las correcciones de la sección 7.** Los puntos 7.1, 7.2 y 7.3 son de una o pocas
  líneas cada uno y **deberían estar hechos antes de que el servidor reciba tráfico
  real**. No son mejoras: 7.1 compromete el registro público, 7.2 puede dejar documentos
  de identidad en claro, y 7.3 puede dejar una instalación nueva sin acceso de
  administrador.
- **Monitorización y rotación de logs.** Con el registro por petición de `server.js:104`
  activo (7.5), el log crece sin techo. O se desactiva en producción o se rota.
