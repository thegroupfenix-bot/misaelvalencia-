# Auditoría divergente — 2026-12-07

Punto de vista: conectores, compatibilidad y aplicación de uso final.
Rama `claude/glv-services-workflow-JDGxj`, suite en verde (2206/0).

Patrón buscado: **no se cae, acepta el dato malo, y queda coherente consigo
mismo.** Seis defectos verificados. Todo lo que está aquí se ejecutó o se cita
con archivo y línea; lo no verificado está marcado como tal.

---

## 1 · CRÍTICO — Numerar una factura destruye su clave de idempotencia

**Qué pasa.** `createDocument` deduplica por `idempotency_key`
(`services/einvoicing.js:242-245`). `numberDocument` **sobrescribe** esa
columna con `${full_number}:${payload_hash}` (`services/einvoicing.js:299-301`).
A partir de ese momento la clave que el formulario generó ya no está en la
base, y un reenvío del mismo formulario crea un documento nuevo y gasta un
segundo consecutivo de la DIAN.

Es exactamente el daño que el mecanismo se construyó para evitar. El comentario
de `createDocument:224-228` lo dice: *"un doble clic en 'emitir factura' creaba
DOS documentos, y numerar los dos gastaba dos consecutivos de la DIAN por una
sola venta. Un consecutivo gastado solo se devuelve con una nota crédito."*

**Caso que lo dispara.** Resolución SETP 1–1000. Factura de Frigorífico Peñón
S.A.S. por COP 1.000.000 + IVA, `idempotencyKey: "form-abc-123"`:

1. `POST /einvoicing` con la clave → documento 1.
2. `POST /einvoicing/1/number` → SETP1. La clave pasa a ser
   `SETP1:4e4067af…`.
3. El usuario reenvía el mismo formulario (respuesta lenta, F5, botón atrás):
   `POST /einvoicing` con `"form-abc-123"` → **documento 2**, no deduplicado.
4. `POST /einvoicing/2/number` → **SETP2**. `current_number` = 2.

Reproducido: dos facturas por COP 1.190.000 cada una, misma venta, dos
consecutivos quemados.

**Por qué la suite no lo ve.** `tests/einvoicing.test.js:510-525` prueba
create→create. `tests/einvoicing.test.js:557-570` se llama *"el documento
devuelto por deduplicación dice en qué estado está"* y su comentario dice *"Si
el primero ya se numeró, quien reenvía necesita saberlo"* — pero **nunca
numera**: afirma `status === "BORRADOR"`. Quien la escribió pensó en el caso
numerado y no lo llegó a probar. Ninguna prueba hace create→number→create.

**Gravedad.** Alta y con consecuencia fiscal. Cada repetición exige una nota
crédito ante la DIAN para devolver el consecutivo.

---

## 2 · CRÍTICO — La vigencia de la resolución DIAN se evalúa en UTC

**Qué pasa.** `services/einvoicing.js:60` —
`const today = new Date().toISOString().slice(0, 10)` — compara la fecha **UTC**
contra `valid_from` / `valid_until` de la resolución. El servidor corre en UTC
(Railway) y el usuario está en Bogotá (UTC-5) o São Paulo (UTC-3).

**Casos que lo disparan.** Resolución 18764, prefijo SETP, vigente
2026-01-01 → 2026-12-31. Con `TZ=America/Bogota` y el reloj congelado:

| Instante real | Hora en Bogotá | Resultado medido |
|---|---|---|
| 2027-01-01T00:30:00Z | mié 31-dic-2026 **19:30** | `RESOLUTION_EXPIRED` — **se niega a facturar 4,5 h antes de vencer** |
| 2026-01-01T00:30:00Z | mié 31-dic-2025 **19:30** | `{ok:true, full_number:"SETP1"}` — **numera un día antes de entrar en vigencia** |

Las dos direcciones están mal. La segunda es la peor: produce una factura
numerada fuera del rango de fechas de la resolución, que es causal de rechazo.

**Por qué la suite no lo ve.** `tests/einvoicing.test.js:17` usa
`validFrom: "2020-01-01", validUntil: "2099-12-31"` en todas las resoluciones de
prueba. Nunca se prueba un borde, y nunca con `TZ` distinto de UTC.

**La misma causa raíz, en ~30 sitios más.** No existe ninguna utilidad de zona
horaria en el backend (`grep -rln "Bogota\|America/\|timeZone" utils/ services/
routes/ db/` → vacío). Instancias con más consecuencia operativa:

- `routes/tariffs.js:85`, `services/portTariffs.js:117` — días de almacenaje
  facturables: un día de más o de menos por embarque.
- `routes/finance.js:314` — `issue_date` por omisión de una factura.
- `routes/vessel-charter.js:530,614` — laytime / demora.
- `services/meatExport.js:141,247`, `services/animalHealth.js:44` — vigencia de
  certificados sanitarios.
- `services/portOperations.js:12` y `services/entityCreate.js:27` usan
  `new Date().getFullYear()` (año **local**) mientras `created_at` se estampa con
  `datetime('now')` (**UTC**). El 31-dic a las 20:00 en Bogotá un documento sale
  numerado `OC-SPRB-2026-00001` con `created_at` en 2027.
- `components/ui/Panel.jsx:201` — `fmtFecha = String(v).slice(0, 10)` muestra la
  fecha UTC cruda. Todo lo creado después de las 19:00 en Bogotá se lista con la
  fecha de mañana.

Solo el caso de la resolución DIAN está ejecutado y reproducido; el resto
comparte la causa raíz y está citado por archivo y línea, no medido uno a uno.

---

## 3 · ALTO — La pantalla y la ruta usan tablas de nivel de rol distintas

**Qué pasa.** `middleware/rbac.js:1-8` es la tabla canónica. Hay **cuatro copias
pegadas a mano** que se quedaron atrás:

- `frontend/src/components/CommercialWorkspace.jsx:5`
- `frontend/src/components/CargoIntelligence.jsx:4`
- `frontend/src/components/VisualEvidence.jsx:4`
- `frontend/src/components/OperationsLogistics.jsx:5`
- y una **en el backend**: `routes/visual-evidence.js:11`, que además importa la
  canónica como `_RL` (línea 6) y acto seguido la tapa con la copia vieja. `_RL`
  no se usa en ninguna línea del archivo.

Las cinco copias omiten tres roles:

| rol | `middleware/rbac.js` | las copias |
|---|---|---|
| `JEFE_OPERACION_TIERRA` | 55 | **0** |
| `VETERINARIO` | 50 | **0** |
| `ZOOTECNISTA` | 45 | **0** |

No son roles hipotéticos: `db/database.js:3153-3158` siembra seis cargos cuyo
`default_role` es uno de los tres (Médico Veterinario, Veterinario Oficial de
Enlace, Zootecnista, Jefe de Operación en Tierra, Coordinador de Cuarentena,
Encargado de Bienestar Animal).

**Caso que lo dispara.** Usuario `vet`, rol `VETERINARIO`, cargo
`MEDICO_VETERINARIO`. Medido con la aplicación real:

```
login VETERINARIO -> 200
módulos en el menú: 28  | visual-evidence: sí | commercial: sí | operations-logistics: sí
POST /visual-evidence/zones  -> 201        (el botón está OCULTO en pantalla)
POST /visual-evidence        -> 201 EVD-2026-0001   (botón OCULTO)
POST /commercial/quotes      -> 400 (validación, no 403)  (botón OCULTO)
GET  /visual-evidence/zones  -> rama degradada de nivel<40
```

`services/moduleAccess.js:29` resuelve el menú con la tabla **canónica**, así
que el menú le muestra los 28 módulos; al entrar, el panel calcula nivel 0 y
esconde todo. El veterinario y el jefe de patio ven una pantalla de solo
lectura de los módulos que son precisamente los suyos, y el servidor habría
aceptado cada acción. Es capacidad pagada y no usada.

Y en `routes/visual-evidence.js` el efecto es en el servidor: `rl(user.role)`
devuelve 0 para los tres, así que `GET /visual-evidence/zones` (línea 81, sin
guarda) los manda por la rama de cliente/proveedor y solo les muestra zonas
`ACTIVE`.

**Por qué la suite no lo ve.** No hay ninguna prueba que inicie sesión con
`VETERINARIO`, `ZOOTECNISTA` ni `JEFE_OPERACION_TIERRA`, y el frontend no tiene
pruebas de permisos (solo `apiBase.test.mjs` y `portal-browser.test.mjs`).
Las dos tablas nunca se comparan entre sí.

---

## 4 · ALTO — `GET /sst/annual-plans` no existe, y el servidor responde 200 con el HTML del frontend

**Dos defectos encadenados.**

**(a) La ruta no existe.** `frontend/src/components/ModulePanels.jsx:822`
pide `/sst/annual-plans`. En `routes/sst.js` la ruta es `/plans`
(línea 308) y responde `{ok:true, plans:[…]}` — la clave que el panel lee
(`planes.datos?.plans`, línea 833) es la correcta; el **camino** está mal.
El autor dudaba: escribió `planes.datos?.plans ?? planes.datos?.annual_plans ?? []`,
y ninguna de las dos llega nunca.

Comprobado contra la tabla real de rutas de Express (485 rutas) frente a las
301 llamadas del frontend: **es la única ruta inexistente de todo el frontend.**
El resto de la superficie (método, camino, clave de la envoltura) está sano.

**(b) No hay manejador de 404 de API.** `server.js:231` registra el
`app.get("*")` del SPA **después** de todos los routers y **antes** de cualquier
404. Medido con `public/index.html` presente, como en producción:

```
GET    /sst/annual-plans   -> 200  text/html   <!doctype html>…
GET    /sst/plans          -> 200  application/json  {"ok":true,"plans":[]}
GET    /ruta/que/no/existe -> 200  text/html   <!doctype html>…
POST   /ruta/que/no/existe -> 404
PATCH  /ruta/que/no/existe -> 404
```

Cualquier GET de API mal escrito devuelve **200 con el HTML de index.html**.
`api.js:26` solo hace `res.json()` cuando `res.ok` es verdadero, y no lo
envuelve en try/catch, así que el error que llega al panel es
`SyntaxError: Unexpected token '<'`. `explicar()` (`ui/Panel.jsx:33`) no
reconoce el estado y muestra *"No se pudo cargar — Unexpected token '<'…"*.

Resultado: la tarjeta "Planes anuales" de HIGEA está muerta, y el panel entero
muestra un error que no dice nada de la causa. La asimetría es lo peligroso:
las escrituras fallan con un 404 honesto, las lecturas no fallan nunca.

**Por qué la suite no lo ve.** Las pruebas con supertest arrancan sin
`public/index.html` (`WARNING: Frontend build not found`), así que el
`app.get("*")` que se registra es la rama del `else` (`server.js:244`), que
responde `{ok:true, api:"GLV-Connect", hint:"Frontend not built"}`. El entorno
de pruebas nunca ejerce el camino de producción. Y ninguna prueba recorre los
caminos que el frontend pide.

---

## 5 · MEDIO — El último día de toda vigencia de permiso se pierde

**Qué pasa.** `services/permissionAccess.js:22-23`:

```sql
(valid_from  IS NULL OR valid_from  <= datetime('now'))
AND (valid_until IS NULL OR valid_until >= datetime('now'))
```

`datetime('now')` devuelve `'2026-12-07 14:03:36'`. `valid_until` lo escribe
`routes/access.js:414` con lo que llega del cuerpo, y la interfaz usa
`<input type="date">`, es decir `'2026-12-07'`. La comparación es de **texto**:
`'2026-12-07' >= '2026-12-07 14:03:36'` → **falso**, porque la cadena corta es
prefijo de la larga y por tanto menor.

**Caso que lo dispara.** Medido:

```
datetime('now') = 2026-12-07 14:03:36   date('now') = 2026-12-07
SQL: '2026-12-07' >= datetime('now')  ->  0

función COMERCIAL_REGISTRO concedida a Ana Peña, motivo "cubre vacaciones del tesorero"
  valid_until = HOY    (2026-12-07) -> ¿tiene gos-leads.VER?  false
  valid_until = MAÑANA (2026-12-08) -> ¿tiene gos-leads.VER?  true
```

Una concesión que vence hoy está muerta desde las 00:00:00 de hoy. Y
`routes/access.js:401` **exige** `valid_until` en toda concesión
(`EXPIRY_REQUIRED`), así que toda excepción del sistema pasa por aquí: siempre
dura un día menos de lo que dice.

La dirección inversa es la de riesgo: una **revocación** temporal
(`granted = 0`) con `valid_until` hoy deja de aplicarse a medianoche, y el
permiso que se quiso quitar vuelve un día antes de lo previsto.

`position_functions` no se ve afectada: `routes/access.js:376` nunca escribe
`valid_until`, así que queda NULL y siempre vigente.

**Por qué la suite no lo ve.** La única prueba de vencimiento
(`tests/accesos-aditivos.test.js:171`) usa `'2020-01-01'` — seis años en el
pasado. Las demás usan fechas lejanas en el futuro. El borde nunca se prueba.

**Alcance real, dicho con honestidad.** `api.js:157` define
`setUserFunctions`, pero **ningún componente la llama**
(`grep -rn setUserFunctions src/ | grep -v api.js` → vacío). Hoy el flujo de
concesión excepcional solo se alcanza por API, no por pantalla. El motor está
mal; la exposición es menor que la de los defectos 1 a 4. Dicho de paso: es
otro caso del eje 2 al revés — capacidad construida, con envoltura de cliente, y
sin pantalla que la use.

---

## 6 · MEDIO — La IP que se audita la pone el cliente

**Qué pasa.** `server.js:156` hace `app.set("trust proxy", 1)`, con lo cual
`req.ip` es correcto detrás del proxy de Railway. Pero nueve manejadores leen
la cabecera cruda y toman el valor **de más a la izquierda**, que es el que
manda el cliente:

```
routes/_helpers.js:35      routes/sst.js:22        routes/quotes.js:96
routes/suppliers.js:65     routes/clients.js:92    routes/access.js:38,73
routes/doc-support.js:55   routes/registration.js:208
```

`(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim()`

Cualquiera puede mandar `X-Forwarded-For: 1.2.3.4` y es eso lo que queda
grabado en `audit_log.ip`, en `kyc_submissions.ip_address` y en la bitácora de
permisos. `req.ip`, que ya está bien resuelto dos líneas más allá, se usa solo
como respaldo.

**Gravedad.** No se toma ninguna decisión con esa IP —lo verifiqué en los nueve
sitios: solo se registra—, así que no es una elusión de control. Es integridad
forense: la trazabilidad de un alta KYC o de una concesión de permiso apunta a
donde el atacante quiera.

---

## Áreas que salieron limpias

Vale saberlo para no volver a auditarlas.

- **Superficie de rutas frontend↔backend.** 301 llamadas del frontend
  (`request`, `apiFetch`, `useDatos`, `fetch`) contra la tabla real de 485 rutas
  de Express, normalizando parámetros. Una sola ruta inexistente (defecto 4).
  Métodos, nombres de campo del cuerpo y claves de la envoltura de respuesta:
  sin un solo desajuste encontrado.
- **Aritmética de dinero.** `services/money.js` resuelve bien
  `"1.234,56"`, `"1,234.56"`, `"R$ 1.234,56"`, `"US$ 1,234.56"`, `"1 234,56"`,
  `"(1.234,56)"`, y el caso ambiguo `"2.500"` con la convención de la moneda:
  2500 en COP y BRL, 2,5 en USD. Rechaza `"1.2.3"` y los dígitos de ancho
  completo en lugar de adivinar. Monedas de 0 y 3 decimales contempladas.
- **Concurrencia.** Es la zona mejor trabajada del sistema y el enfoque del
  encargo estaba algo desviado: `better-sqlite3` es sincrónico y Node de un solo
  hilo, así que una secuencia leer-decidir-escribir **sin `await` en medio** no
  se puede entrelazar dentro de un proceso. Busqué las ocho secuencias
  leer→`await`→escribir que sí pueden; todas están protegidas:
  `routes/registration.js:344` usa un `UPDATE … WHERE resend_count = ?`
  condicionado al estado leído dentro de `db.transaction`;
  `routes/quotes.js:213` usa `.immediate()` y compara con `IS`.
  `services/portOperations.js:12` y `services/operationSpine.js:52` ya están
  dentro de transacción y con `IS` para el `NULL`.
- **Unicidad de los consecutivos.** `visual_evidence.evidence_number` y
  `count_events.event_number` son `NOT NULL UNIQUE`; una colisión entre réplicas
  sería un 500 ruidoso, no corrupción silenciosa. `fe_documents` tiene
  `UNIQUE(prefix, consecutive)` y `UNIQUE(idempotency_key)`.
- **Acentos, ñ y apóstrofos.** No hay generación de XML en el backend (no existe
  UBL ni DIAN XML todavía: el proveedor tecnológico lo emite) ni exportación a
  CSV. Todo el SQL es con parámetros preparados, así que `Frigorífico Peñón
  S.A.S.` y `O'Brien` entran y salen intactos —verificado con las facturas de
  prueba—. El PDF usa `fontFamily: "Helvetica"`
  (`components/GlvPDF.jsx:269`), que es WinAnsi y cubre el latín acentuado; no
  hay `Font.register` con un subconjunto recortado.
- **Dependencias.** Nada abandonado, nada duplicado, ninguna versión instalada
  por debajo del rango declarado, Node 22 con `engines: >=18`. `npm audit` sí
  funcionó: 12 avisos en el backend (1 crítico `proxy-addr`, 6 altos —`sharp`
  vía libvips/libheif/librsvg, `nodemailer` en el parseo de direcciones—) y 11 en
  el frontend (`nanoid`, `postcss`, `source-map-js`, todos de la cadena de
  compilación de Vite, sin exposición en tiempo de ejecución). El crítico de
  `proxy-addr` se mitiga con `trust proxy, 1` ya puesto; exige una IPv6 con
  IPv4 embebida y una subred de confianza. Son avisos de dependencia, no
  defectos de este código; recomiendo `npm audit fix` (sin `--force`) en los que
  no son ruptura.

## Nota al margen, no un hallazgo

- `services/money.js:197` documenta a propósito que las **cantidades** (no
  importes) se leen en notación de programa: `quantity: "2.500"` en una factura
  en COP da 2,5, no 2500 (medido: `line_total` 25.000 con precio 10.000).
  Es una decisión escrita y defendida en el comentario, y hoy no hay pantalla de
  captura de facturas que mande una cantidad como texto, así que no la cuento
  como defecto. Pero `services/entityCreate.js:83` tiene un guardián
  (`numeroAmbiguo`) justo para esto y el camino de facturación no lo usa; el día
  que exista el formulario, conviene decidirlo a propósito y no por omisión.
- En el árbol de trabajo hay una edición en curso de otro agente
  (`routes/price-center.js`, `verHistorialPrecios` usado antes de declararse en
  la línea 179) que **impide que el servidor arranque**. No la toqué; medí todo
  contra un `git worktree` limpio de HEAD (`0ddda66`), ya retirado.
