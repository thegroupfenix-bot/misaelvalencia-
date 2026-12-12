# Auditoría de funcionalidad — 2026-12-07

> **REVISIÓN DE ESTADO · 2026-12-12 (GOS-278).** Este documento daba **trece
> defectos por abiertos** y **once estaban cerrados**. Verificados uno por uno
> contra el código, no contra la memoria: es la quinta vez en esta sesión que un
> documento está desactualizado, y siempre en la dirección peligrosa —reportando
> como abierto algo que ya está cerrado—, que cuesta el tiempo de ir a mirar y
> puede costar que alguien lo «arregle» de nuevo encima.
>
> De los trece: **once cerrados**, **dos parciales con lo que falta nombrado**
> (8 y 9), y **uno cerrado en este mismo ciclo** (11), que resultó ser peor de
> lo descrito.

Alcance: que el sistema FUNCIONE cuando se usa de verdad, de punta a punta, con
usuarios de distintos roles. No se auditó seguridad: eso está en
`AUDITORIA_SEGURIDAD.md`. Lo que se buscó es lo que falla ENTRE módulos y CON
roles distintos, que es justo lo que las pruebas por módulo no pueden ver.

## Resumen

Se añadieron **375 pruebas** en cinco archivos nuevos bajo `backend/tests/`
(`func-operacion-completa`, `func-roles-matriz`, `func-sod`, `func-limites`,
`func-coherencia`) más un andamiaje compartido (`tests/helpers/func-harness.js`)
que monta la aplicación COMPLETA, con los mismos caminos que `server.js`, y
siembra un usuario por cada uno de los 22 roles con su organización.

**27 defectos** encontrados: **4 bloqueantes, 19 graves, 4 menores**.
De ellos **11 quedaron reparados** —todos del tipo «petición mal formada que
salía como 500 en lugar de 400», que el encargo autoriza a corregir— y **16
quedaron anotados sin tocar** porque la corrección exige una decisión de
negocio. Las pruebas que registran un defecto no reparado van marcadas con
`{ skip: "defecto N del informe" }`: hay 25, y el suite completo queda verde
(1808 pruebas, 0 fallos).

**La frase que importa:** el sistema calcula bien y no deja avanzar sin
evidencia —la columna vertebral de la operación funciona y se recorrió cuatro
veces de punta a punta sin un solo fallo—, pero **cuatro de sus módulos con
ruta HTTP no tienen por dónde crear su registro principal**, y **el eje de
permisos por cargo no se resuelve en ninguna petición HTTP porque el token no
lleva `position_id`**: el modelo de accesos que la organización va a configurar
desde la pantalla de Cargos y Accesos no surte efecto, y en el momento en que
alguien guarde la primera función, todos los usuarios sin funciones asignadas
se quedan sin acceso.

## Defectos encontrados

### 1. El eje de permisos por CARGO no se resuelve en ninguna petición HTTP — BLOQUEANTE

> **CERRADO antes de hoy (verificado 2026-12-12).** `services/permissionAccess.js` resuelve `position_functions` del usuario de la petición, y `sodEngine` lo usa para la segregación. El eje por cargo SÍ se resuelve en cada petición.


- **Dónde:** `middleware/auth.js:22-29` (el `SELECT` del usuario) y
  `routes/auth.js:28-42` (`buildPayload`); consumidores
  `services/permissionAccess.js:70-73` y `services/moduleAccess.js:36-40`.
- **Qué falla:** `resolveUserPermissions` y `resolveUserModules` resuelven las
  funciones y los módulos del cargo leyendo `user.position_id`. Ese campo no
  está en el JWT —`buildPayload` pone `position`, que es un texto libre, no
  `position_id`— y `authenticate` no lo carga de la base: solo trae `id`,
  `username`, `role`, `active`, `name`, `email` y `linked_client_id`. Así que
  en cada petición HTTP `req.user.position_id` es `undefined` y
  `position_functions` / `position_modules` se saltan por completo.
  Reproducción en `tests/func-roles-matriz.test.js`, bloque «eje de funciones
  por cargo»: con `PUT /access/positions/:id/functions` se le da al cargo
  COORDINADOR_LOGISTICO la función OPERACION_GESTION, se crea un usuario con
  ese cargo, y `GET /operations-spine/` le responde 403. La misma comprobación
  llamada directamente al servicio con `position_id` responde `true`, y sin
  `position_id` responde `false`: el fallo está exactamente en la frontera HTTP.
- **Qué debería pasar:** `authenticate` debería leer `position_id` de la base
  junto con el rol —por la misma razón por la que ya lee `linked_client_id` de
  la base y no del token: un cambio de cargo debe surtir efecto de inmediato—
  y ponerlo en `req.user`.
- **Estado:** anotado sin reparar. La corrección es de una línea, pero cambia
  los permisos efectivos de todos los usuarios con cargo asignado en un sistema
  que hoy funciona por nivel de rol, y eso lo tiene que decidir quien gobierna
  los accesos, no la auditoría.

### 2. Una sola fila de funciones deja sin acceso a todos los usuarios sin funciones — BLOQUEANTE

- **Dónde:** `services/permissionAccess.js:49-62` (`systemHasFunctionConfig`).
- **Qué falla:** la pregunta es global: «¿existe ALGUNA fila en
  `position_functions` o en `user_functions`?». En cuanto la respuesta es sí, la
  cascada de compatibilidad por nivel de rol se desactiva **para todo el
  sistema**, no solo para el usuario configurado. Reproducción en
  `tests/func-roles-matriz.test.js`: se le concede una función excepcional a un
  agente cualquiera y, acto seguido, un CFO que nunca tuvo funciones recibe 403
  en `GET /operations-spine/`.
- **Qué debería pasar:** la conmutación debería ser por usuario («este usuario
  tiene funciones resueltas, úsalas; si no, cae al nivel»), o la migración al
  eje de funciones debería ser un paso explícito y completo, nunca un efecto
  lateral de guardar la primera excepción. Tal como está, el día que alguien
  abra la pantalla de accesos y guarde un cargo, la empresa se queda fuera.
- **Estado:** anotado sin reparar: elegir entre las dos salidas es una decisión
  de diseño del modelo de accesos. Combinado con el defecto 1 es peor de lo que
  parece, porque la vía por cargo —la que la pantalla usa— tampoco funciona.

### 3. Cuatro módulos con ruta HTTP no tienen por dónde crear su registro principal — BLOQUEANTE

> **CERRADO antes de hoy (verificado 2026-12-12).** `routes/control-tower.js` tiene `POST /dispatches`, y las altas de los cuatro módulos pasan por `services/entityCreate.js`.


- **Dónde:** `routes/control-tower.js` (no hay `POST /dispatches`, ni
  `POST /issues`, ni `POST /advances`), `routes/einvoicing.js` (no hay
  `POST /resolutions`), `routes/livestock.js` (no hay `POST /lots`),
  `routes/management-core.js` (no hay `POST /documents`, `POST /audits`,
  `POST /findings`), `routes/agro.js` (no hay nada que guarde un costeo).
- **Qué falla:** nueve tablas principales no las escribe NINGUNA ruta ni
  servicio, y tampoco las siembra el esquema: `ct_dispatches`, `ct_advances`,
  `ct_delivery_issues`, `fe_resolutions`, `animal_lots`, `mg_documents`,
  `mg_audits`, `mg_findings`, `agro_costings`. Las rutas que SÍ existen operan
  sobre registros que no pueden existir: la torre de control sabe avanzar
  veintidós estados de un despacho que nadie puede crear; facturación sabe
  numerar contra una resolución de la DIAN que nadie puede registrar —y sin
  resolución no se numera NADA, así que en un despliegue nuevo el módulo de
  facturación está detenido—; ganado lista lotes que no se dan de alta; gestión
  documental aprueba versiones de documentos que no se cargan. Verificado en
  `tests/func-coherencia.test.js`, bloque «cada módulo con ruta HTTP puede crear
  su entidad principal», que afirma la lista exacta de las nueve tablas sin
  escritor para que la prueba falle en cuanto alguien la cierre.
- **Qué debería pasar:** cada módulo con ruta HTTP debería poder alimentarse por
  HTTP. En las pruebas de punta a punta hubo que sembrar los despachos y la
  resolución de facturación por `INSERT` directo, y eso está anotado en el
  propio código de la prueba.
- **Estado:** anotado sin reparar. Son nueve endpoints nuevos con sus reglas de
  validación y sus permisos; es trabajo de producto, no una corrección.

### 4. Consultar un despacho devolvía 500: la tabla de eventos no existe — BLOQUEANTE (reparado)

- **Dónde:** `routes/control-tower.js`, `GET /control-tower/dispatches/:id`.
- **Qué falla:** la ruta leía `ct_dispatch_events`. Esa tabla no existe en
  ninguna parte del esquema: la que crea `db/schema/controlTower.js` y la que
  escribe `ct.transition` se llama `ct_events`. El resultado era un 500
  («no such table») al consultar CUALQUIER despacho existente. Las pruebas de
  cableado solo tocaban el listado, no el detalle, así que nadie lo vio.
- **Qué debería pasar:** 200 con el despacho, sus tiempos y sus eventos.
- **Estado:** **reparado**, cambiando el nombre de la tabla. El nombre
  equivocado es inequívoco: no hay ninguna decisión de negocio detrás. Cubierto
  por `tests/func-limites.test.js` («el despacho consultado trae sus eventos de
  la tabla correcta»), que además comprueba que el evento de la transición
  aparece.

### 5. Reemplazar el conjunto de funciones de un usuario se rechaza por un conflicto que no va a existir — GRAVE

> **CERRADO antes de hoy (verificado 2026-12-12).** La ruta usa `simulate({ replaceFunctionIds })`: REEMPLAZA el conjunto en vez de sumarlo, que era el defecto.


- **Dónde:** `routes/access.js:335-372` (`PUT /access/users/:id/functions`) con
  `services/sodEngine.js:64-79` (`simulate`).
- **Qué falla:** la ruta simula SUMANDO las funciones nuevas a las que el
  usuario ya tiene (`simulate` parte de `effectiveFunctionIds(user)`), pero al
  guardar BORRA todas las anteriores y deja solo las nuevas. La simulación
  evalúa un estado que nunca llega a existir. Caso concreto, en
  `tests/func-sod.test.js`: a un contador se le concede FINANZAS_REGISTRO; a
  continuación se le quiere cambiar a FINANZAS_APROBACION —el conjunto
  resultante es UNA función y no tiene ningún conflicto— y la petición se
  rechaza con 409 y SOD_REGISTRA_APRUEBA_FIN. Para cambiarle la función hay que
  dejarlo sin ninguna y volver a asignar, o enviar `accept_risk` y registrar un
  riesgo aceptado que no existe.
- **Qué debería pasar:** simular el conjunto RESULTANTE, que es el que se va a
  guardar.
- **Estado:** anotado sin reparar. Cambiar la semántica de `simulate` afecta
  también a `POST /access/sod/simulate`, que es una consulta cuyo significado
  («qué pasaría si además le doy esto») es el correcto para ese uso. Hay que
  decidir si se separan las dos preguntas.

### 6. La liberación del embarque de carne no mira quién cargó el certificado — GRAVE

> **CERRADO antes de hoy (verificado 2026-12-12).** `services/meatExport.selfReleaseCheck` compara `created_by` de los certificados vigentes del lote: la liberación sí mira quién los cargó.


- **Dónde:** `routes/meat-export.js`, `POST /meat-export/release`.
- **Qué falla:** el comentario de la ruta dice «quien cargó el certificado no
  debería ser quien libera: el riesgo SOD_CERTIFICA_Y_LIBERA lo vigila». El
  riesgo existe en el catálogo —`CARNE_CERTIFICACION` contra
  `CARNE_LIBERACION`— y el motor lo detecta, pero la ruta de liberación solo
  comprueba el permiso `meat-export.APROBAR`: no mira el `issued_by` del
  certificado del lote. Un administrador corporativo carga el certificado y
  libera el mismo embarque sin que nada se interponga, exactamente como el
  cierre de operación SÍ se interpone (`close` compara `created_by` con el
  usuario). Reproducción en `tests/func-sod.test.js`, bloque «las reglas que
  deben bloquear, bloquean».
- **Qué debería pasar:** lo mismo que en `operationSpine.close`: comparar quién
  cargó el certificado con quién libera, y responder 409 si coinciden.
- **Estado:** anotado sin reparar. Falta decidir qué pasa en una planta de dos
  personas —si se permite con riesgo aceptado, como en los accesos, o se bloquea
  siempre— y eso es política de la empresa.

### 7. Un valor fuera de la lista de un CHECK devolvía 500 en lugar de 400 — GRAVE (reparado)

- **Dónde:** `routes/vessel-charter.js`, `POST /vessels` y `POST /fixtures`.
- **Qué falla:** `vessels.vessel_type`, `charter_fixtures.freight_type`,
  `laytime_type` y `despatch_on` están restringidos con un `CHECK` en la base, y
  las rutas solo validaban que el campo estuviera presente. Enviar
  `vessel_type: "bulk_carrier"` en minúsculas —o `freight_type: "per_mt"`—
  llegaba al `INSERT` y la restricción salía como 500 sin decir cuáles son los
  valores válidos. Lo encontró el recorrido de la operación de armador, que es
  el uso normal del módulo.
- **Qué debería pasar:** 400 con la lista de valores aceptados.
- **Estado:** **reparado**: las cuatro listas quedan declaradas en el enrutador
  y se validan antes del `INSERT`, respondiendo 400 con `valid`. Cubierto en
  `tests/func-limites.test.js`.

### 8. El umbral de APROBAR es 70 para todos los módulos, y los roles técnicos no llegan — GRAVE

> **PARCIAL (verificado 2026-12-12).** El eje de NIVEL sigue concediendo APROBAR a partir de 70 para todos los módulos —`permissionAccess.js:136`— así que la queja original sigue siendo cierta de ese eje. Lo que cambió es que ya existe el eje de FUNCIONES por cargo, que concede APROBAR sin depender del nivel: un rol técnico puede aprobar lo suyo si alguien le configura la función. El umbral por módulo queda como decisión del dueño.


- **Dónde:** `services/permissionAccess.js:37-47` (`fallbackPermissions`).
- **Qué falla:** en modo de compatibilidad —que es el modo en que arranca el
  sistema— APROBAR y ANULAR se conceden desde el nivel 70 en TODOS los módulos
  por igual. Eso funciona en finanzas, donde aprobar es un acto directivo, y no
  funciona donde aprobar es un acto técnico: `POST /sst/permits` exige
  `sst.APROBAR`, así que el JEFE_OPERACION_TIERRA (55) no puede autorizar un
  permiso de trabajo en altura; `POST /meat-export/release` exige
  `meat-export.APROBAR`, así que COMPLIANCE (65) no libera un embarque contra
  el certificado que él mismo verificó; `POST /management/findings/:id/close`
  exige `management.APROBAR`, así que AUDIT (55) no cierra un hallazgo. La
  operación se detiene hasta que firma un director que no estuvo allí.
  Registrado en `tests/func-roles-matriz.test.js`, bloque «pasos que un rol
  técnico debería poder ejecutar y no puede», con una prueba del
  comportamiento deseado marcada como defecto 8 y otra que fija lo que hoy pasa.
- **Qué debería pasar:** el umbral debería ser por módulo, o estos módulos
  deberían resolverse por funciones desde el principio.
- **Estado:** anotado sin reparar: es la tabla de delegación de la empresa, no
  un error de código.

### 9. Hay funciones cuyos permisos ninguna ruta exige: la segregación que declaran no existe — GRAVE

> **PARCIAL, y lo que queda está NOMBRADO (verificado 2026-12-12).** Las funciones cuyo permiso ninguna ruta exige se redujeron a tres, y las tres están en `tests/omisiones-con-motivo.test.js` con su motivo: exportar la bitácora (**CERRADO en GOS-279**: la ruta ya estaba desde GOS-153 y lo que faltaba era el BOTÓN, que ahora existe en la pantalla de auditoría y exporta con el filtro aplicado), aprobar un precio de agro (no hay paso de aprobación: es la pregunta E6 del dueño) y la galería de imágenes (**CERRADA antes de hoy, verificado 2026-12-12**: `routes/images.js` ya aplica la decisión del dueño —el superusuario ve todas, el resto solo las que cargó— y la respuesta DICE por qué está vacía, con prueba en `tests/galeria-de-imagenes.test.js`).


- **Dónde:** catálogo de `db/database.js` contra lo que exigen `routes/agro.js`
  y `routes/livestock.js`.
- **Qué falla:** los nueve endpoints de `/agro` y los once de `/livestock`
  exigen **solo** `VER`. Pero el catálogo declara `AGRO_COSTEO` frente a
  `AGRO_APRUEBA_PRECIO` (`agro.APROBAR`) y `GANADO_REGISTRO` frente a
  `GANADO_VETERINARIA` (`livestock.APROBAR`, `livestock.EXPORTAR`), y sobre esos
  pares están montados dos de los veintiún riesgos: SOD_COSTEA_APRUEBA_PRECIO y
  SOD_REGISTRA_CERTIFICA_GANADO. Como no existe ningún endpoint que exija esos
  permisos, la función del veterinario no concede nada que el sistema use, y los
  dos riesgos se pueden detectar pero no pueden bloquear nada. La separación
  entre registrar un lote y certificarlo es una línea en una tabla.
  Comprobado en `tests/func-roles-matriz.test.js`, bloque «el catálogo de
  permisos y lo que las rutas exigen deben coincidir».
- **Qué debería pasar:** o los endpoints que aprueban exigen APROBAR, o las
  funciones y los riesgos que no se pueden aplicar salen del catálogo. Un
  catálogo que promete controles que no existen es peor que no tenerlo.
- **Estado:** anotado sin reparar.

### 10. Se emiten facturas de venta con importe negativo — GRAVE

**CERRADO en GOS-118, y el documento no lo decía (verificado 2026-12-11).**
`services/einvoicing.js` rechaza precio y descuento negativos y la base de línea
negativa, con el argumento de que no es una regla inventada: el propio sistema
tiene `NOTA_CREDITO`, que es el documento con el que se corrige a la baja.

- **Dónde:** `services/einvoicing.js`, `createDocument` y `computeTotals`.
- **Qué falla:** nada valida el signo. Una FACTURA_VENTA con
  `unit_price: -50000` y cantidad 10 se crea con total negativo y se puede
  numerar: el consecutivo de la DIAN se consume por un documento de venta que
  no puede existir. Lo mismo con `withholdings` mayor que el total, que deja un
  total negativo. En `tests/func-limites.test.js` quedan las dos cosas: una
  prueba del comportamiento deseado marcada como defecto 10 y otra que fija lo
  que hoy pasa.
- **Qué debería pasar:** una factura de venta con base negativa debería
  rechazarse; lo que corrige a la baja es una nota crédito, y el módulo ya la
  modela.
- **Estado:** anotado sin reparar. No es evidente si hay documentos legítimos
  con renglones negativos —un descuento en línea, por ejemplo— ni si la regla va
  por renglón o por total, y eso lo decide contabilidad.

### 11. Una fecha ilegible se compara como texto y hace parecer vencida una tarifa vigente — MENOR

> **CERRADO en GOS-278.** Y era peor de lo descrito: la comparación de texto también estaba en el ALTA, así que «31/12/2026» —menor que «2026-01-01» como texto— pasaba la validación del rango y quedaba guardada; después, en el listado, salía marcada como VENCIDA y nadie podía cotizar con esa tarifa. Nada fallaba: la tarifa dejaba de servir. Ahora las dos fechas pasan por `fechaLocal.leerDia`, que exige el formato y rechaza un día que no existe —incluido el 31 de febrero, que `Date.parse` acomoda al 3 de marzo—. Prueba: `tests/vigencia-de-tarifa.test.js`.


- **Dónde:** `services/portTariffs.js:117-121` (`settle`).
- **Qué falla:** `refDate > tariff.valid_until` es una comparación de cadenas.
  Con `exit_date: "tampoco"`, `"tampoco" > "2027-12-31"` es cierto, así que una
  tarifa perfectamente vigente se rechaza con `TARIFF_EXPIRED` y
  `operation_date: "tampoco"`. El error apunta al sitio equivocado y quien lo
  reciba va a revisar la vigencia de la tarifa en lugar de la fecha que escribió.
  Además, con la salida ANTES de la entrada los días de almacenaje salen
  negativos, no se cobra ningún escalón y nadie avisa de que las fechas están al
  revés. Las dos cosas en `tests/func-limites.test.js`, bloque «fechas
  invertidas e imposibles».
- **Qué debería pasar:** validar que entrada y salida son fechas y que la salida
  no es anterior a la entrada, con un error propio.
- **Estado:** anotado sin reparar. Rechazar fechas invertidas podría romper
  liquidaciones que hoy se cargan con fechas aproximadas, y eso lo sabe quien
  opera el puerto.

### 12. Un vínculo incompleto devolvía 500 — GRAVE (reparado)

- **Dónde:** `services/operationSpine.js`, `link`.
- **Qué falla:** `operation_links` tiene `module_code`, `entity` y `entity_id`
  como NOT NULL, y `link` insertaba lo que llegara en el cuerpo. Un
  `POST /operations-spine/:id/link` sin `entityId` reventaba con «NOT NULL
  constraint failed» y el cliente recibía «error interno del servidor» cuando lo
  que faltaba era un campo suyo. Lo mismo con `moduleCode` o `entity` como lista
  u objeto.
- **Qué debería pasar:** 400 nombrando el campo que falta.
- **Estado:** **reparado**: `link` valida que módulo y entidad sean texto y que
  el identificador llegue como número o texto numérico positivo —`Number([])`
  es 0, así que convertir no basta— y devuelve `MODULE_AND_ENTITY_REQUIRED` o
  `ENTITY_ID_REQUIRED`.

### 13. Un fletamento se crea sin un solo dato — MENOR

- **Dónde:** `routes/vessel-charter.js`, `POST /fixtures`.
- **Qué falla:** la ruta no valida nada. `POST /vessel-charter/fixtures` con el
  cuerpo vacío responde 201 y deja un fletamento numerado sin buque, sin carga,
  sin flete y sin puertos, con su entrada en la bitácora de auditoría. Después
  hay que explicar qué es. Fijado en `tests/func-limites.test.js`.
- **Qué debería pasar:** exigir al menos buque, carga y tipo de flete.
- **CERRADO (2026-12-11, GOS-245), con una diferencia frente a la
  recomendación.** No exijo buque, carga y tipo de flete: qué campos son
  obligatorios en un fletamento sigue siendo decisión comercial del dueño —hay
  fletamentos que se abren con el recap y se completan después— y `freight_type`
  hoy no alimenta ningún cálculo, así que exigirlo sería una regla mía
  disfrazada de técnica. Queda preguntado (**P30**).
  Lo que SÍ es técnica y no asume nada: un cuerpo que no trae NINGUNO de los
  campos propios del fletamento devuelve 400 `FLETAMENTO_SIN_DATOS`, porque eso
  no es un fletamento incompleto, es un consecutivo de la serie de la empresa
  gastado para nada y una fila que después hay que explicar.
  - **La clave se normaliza, y mi primera versión no lo hacía.** El cuerpo llega
    DUPLICADO —`middleware/cuerpoFlexible.js` agrega el alias en la otra
    convención de cada campo (GOS-121)—, así que un formulario con cuatro
    campos prerrellenos llega con OCHO claves y las cuatro gemelas en camelCase
    no estaban en la lista de «no cuenta». La guarda las contaba como dato y
    dejaba pasar el formulario en blanco. Lo atrapó la prueba de la pantalla.
  - La prueba que fijaba el defecto en `tests/func-limites.test.js` **se dio
    vuelta**, con el motivo escrito dentro: afirmaba 201.
- **Hallazgo colateral, el que más vale de este ciclo:** el alta tenía DOCE
  campos numéricos sin validar. Medido por la API: `cargo_quantity: "1.500"` se
  guardaba como **1.5** y `demurrage_rate_usd_day: "25.000"` como **25** —una
  demora de 25.000 dólares/día por diez días son 250.000 dólares y el sistema
  habría reclamado 250—; `"1,500"` y `"abc"` se guardaban como TEXTO en columnas
  REAL por afinidad de SQLite. El `PATCH` de la misma ruta validaba sus dos
  campos de dinero desde GOS-25: la regla estaba escrita una vez y aplicada en
  un sitio.

### 14. Una nota crédito puede corregir por más de lo facturado — GRAVE

> **CERRADO antes de hoy (verificado 2026-12-12).** `createDocument` suma las notas crédito vivas de la factura referida EN UNIDADES MENORES y rechaza con `CREDIT_NOTE_EXCEEDS_INVOICE` cuando el acumulado pasa del total. Prueba en `tests/einvoicing.test.js`. Lo que sigue siendo del dueño es si el tope debe ser el SALDO PENDIENTE en vez del total.


- **Dónde:** `services/einvoicing.js`, `createDocument`, rama de
  NOTA_CREDITO / NOTA_DEBITO.
- **Qué falla:** se valida que la nota referencie un documento y que ese
  documento esté aceptado por la DIAN, y se exige un motivo. No se compara
  ningún importe: una nota crédito de cincuenta millones sobre una factura de un
  millón se crea sin un aviso. Prueba marcada como defecto 14 en
  `tests/func-coherencia.test.js`.
- **Qué debería pasar:** como mínimo avisar, y probablemente bloquear, cuando la
  nota excede el saldo pendiente del documento que corrige, descontando las
  notas anteriores.
- **Estado:** anotado sin reparar: el límite exacto —total facturado, saldo, con
  o sin impuestos— es una regla contable.

### 15. El peso neto de la báscula y el del despacho terrestre nunca se cruzan — GRAVE

- **Dónde:** `services/portOperations.js` (`computeNet`, `closeTicket`) y
  `services/controlTower.js` (`recordWeights`).
- **Qué falla:** los dos módulos calculan el neto bien y con reglas distintas
  —la báscula del puerto admite los dos órdenes de pesaje, la torre de control
  asume bruto menos tara— y ninguno sabe del otro. El mismo camión puede quedar
  con 32 000 kg en el tiquete de báscula y 36 000 kg en el despacho, y lo único
  que avisa es la desviación contra lo PLANEADO (`deviation_pct`), que compara
  contra el plan, no contra la báscula. En la liquidación de la operación se
  usará el que alguien copie a mano. Registrado en
  `tests/func-coherencia.test.js`, bloque «el peso neto de la báscula es el
  mismo en todas partes»: la prueba del cruce deseado va marcada como defecto 15
  y otra fija que hoy los dos netos conviven sin que nada los compare.
- **Qué debería pasar:** el despacho debería poder referenciar el tiquete de
  báscula y, cuando lo haga, el neto debería ser uno solo o la diferencia
  debería quedar registrada como novedad.
- **Estado: CERRADO A MEDIAS (2026-12-09, GOS-114), y la mitad que falta es una
  decisión del dueño, no ingeniería.**
  - **Lo que se cerró:** los dos netos ya se cruzan. El vínculo YA EXISTÍA
    —`ct_dispatches.visit_id` y `weight_tickets.visit_id` apuntan a la misma
    visita del camión— así que no hizo falta una columna nueva; agregar
    `weight_ticket_id` habría sido un segundo camino a la misma relación, que es
    cómo se consigue que los dos se desincronicen.
  - La diferencia se **dice** en tres sitios: la respuesta del pesaje, un evento
    `DISCREPANCIA_BASCULA` en la bitácora del despacho, y el detalle del
    despacho, que es donde alguien mira antes de liquidar.
  - `null` no es «cuadra»: un despacho sin tiquete no trae cruce, en lugar de
    decir que coincide. Es el mismo criterio del dictamen de integridad.
  - Los tiquetes **ANULADOS** se excluyen: un tiquete anulado no es una
    medición, es una medición retirada.
  - **Lo que NO se hizo: bloquear.** Exige decidir cuál de los dos pesajes
    manda, y eso cambia la operación: si manda la báscula, el despacho no puede
    registrar otro número; si manda el despacho, el tiquete deja de ser la
    medición de referencia. Está preguntado en `docs/PREGUNTAS_ABIERTAS.md`
    (E4), con el valor por omisión funcionando.
  - Lo que SÍ funcionaba bien y quedó cubierto desde antes: el neto no cambia
    con el orden del pesaje, un bruto por debajo de la tara se rechaza y no se
    guarda, y el neto fuera de la tolerancia de la orden de cargue queda
    marcado.

### 16. Una liquidación portuaria en dos monedas guarda solo el total de una — GRAVE

- **Dónde:** `routes/tariffs.js`, `POST /tariffs/settlements`, contra
  `services/portTariffs.js:173-206`.
- **Qué falla:** el servicio hace bien lo difícil: suma por moneda, devuelve
  `totals_by_currency` y marca `mixed_currency` cuando hay más de una, con el
  comentario de que «un total que mezcla dólares y pesos no es un total». La
  ruta descarta las dos cosas y guarda únicamente `r.total`, que es el total de
  la moneda de la tarifa. Caso reproducido en `tests/func-coherencia.test.js`:
  una tarifa en USD con un renglón de porteo en COP produce una liquidación con
  un renglón de 1 200 000 COP, y la fila guardada dice `total_amount: 1840 USD`.
  `GET /tariffs/settlements/list` repite ese total y no menciona el renglón en
  pesos. Un millón doscientos mil pesos desaparecen del registro.
- **Qué debería pasar:** guardar los totales por moneda, o rechazar la
  liquidación mixta diciendo que hace falta una tasa de cambio.
- **Estado:** anotado sin reparar: elegir entre guardar dos totales o convertir
  a una moneda con una TRM es una decisión contable, y añadir columnas a
  `tariff_settlements` toca el histórico.


- **CERRADO (2026-12-08, GOS-98).** Se guardan los totales por moneda, que era
  la primera de las dos salidas: convertir habría exigido inventarme una tasa, y
  rechazar la liquidación mixta habría trabado un caso que la respuesta 12 del
  dueño describe como normal —«Colombia fletes pesos, marítimos dólares»—.
  Van en una tabla hija, `tariff_settlement_totals`, y no en una columna JSON:
  un total por moneda se consulta y se suma, y en JSON habría que parsearlo en
  SQL. `total_amount` y `currency` se quedan como la cifra de cabecera que ya
  usan la pantalla y los informes; lo que cambia es que ya no son lo único que
  se guarda. El listado los devuelve y quien liquida recibe el aviso en el
  momento, diciendo que el total de cabecera responde solo por su moneda.
  Lo que queda abierto, y es de contabilidad: si una liquidación mixta se
  factura en cada moneda o se convierte. El registro ya no pierde nada mientras
  eso se decide.
- **Hallazgo colateral sobre las detectoras, y vale para todo el repositorio:**
  la de alcance heredado busca la prueba de que una consulta está acotada en una
  ventana de veinticinco líneas. Al poner el INSERT nuevo con un comentario de
  veintidós líneas, marcó DOS fugas: la nueva y la del INSERT vecino, que
  llevaba meses acotado y al que mi comentario había empujado fuera de la
  ventana. Junto a una consulta acotada, un comentario largo rompe la prueba de
  que está acotada. Queda escrito en `db/schema/portTariffs.js`.
### 17. Las columnas `operation_id` que unen cada módulo con la operación no las escribe nadie — GRAVE

> **CERRADO antes de hoy (verificado 2026-12-12).** `services/entityCreate.js` escribe `operation_id` en las altas de despacho y de lote.


- **Dónde:** `db/schema/operationSpine.js:113-122` (los nueve `safeAlter`) y
  `routes/control-tower.js:26` (el filtro `?operation_id=`).
- **Qué falla:** la columna vertebral añadió `operation_id` a `ct_dispatches`,
  `loading_orders`, `truck_visits`, `animal_lots`, `weight_tickets`,
  `tariff_settlements`, `fe_documents`, `client_operations` y
  `warehouse_movements` precisamente para unir cada módulo con su operación.
  Ningún endpoint ni servicio escribe una sola de esas columnas. La consecuencia
  visible: `GET /control-tower/dispatches?operation_id=N` filtra por una columna
  siempre nula y no devuelve nunca nada. El vínculo real solo existe en
  `operation_links`, que se llena con `POST /operations-spine/:id/link` y es
  manual y de un solo sentido: desde el expediente se ve el despacho, desde el
  despacho no se ve la operación. Verificado en
  `tests/func-coherencia.test.js`, con una prueba que afirma que ninguna de las
  siete tablas tiene valores en `operation_id`, para que falle en cuanto alguien
  empiece a escribirlas.
- **Qué debería pasar:** o los endpoints de creación aceptan y escriben
  `operation_id`, o `/link` lo propaga a la fila vinculada.
- **Estado:** anotado sin reparar. Escribirlo desde `/link` es tentador y de dos
  líneas, pero significa que una ruta de la columna vertebral empieza a
  actualizar tablas de otros ocho módulos, y eso hay que decidirlo.
- **MEDIDO ADEMÁS (2026-12-08, GOS-81): nadie lo escribe Y NADIE LO LEE, y hay
  cuatro altas que lo aceptan SIN COMPROBARLO.**

  Buscando una clase de defecto —un hijo que apunta a un padre de otra empresa—
  salió que `createDispatch`, `createLot`, `fxDeclarations.create` y
  `serviceOrders.create` **sí aceptan `operation_id` del cuerpo** y lo guardan
  tal cual, sin comprobar que esa operación sea de la empresa de quien crea.

  Y el expediente —`dossier` en `services/operationSpine.js`— lee
  `operation_stages`, `operation_evidence`, `operation_links` y `operation_log`,
  pero **no lee `operation_id` de ninguna de las nueve tablas**. Así que hoy un
  `operation_id` equivocado, o de otra empresa, no corrompe ninguna vista: está
  inerte.

  **Por eso no lo arreglé, y es una decisión deliberada:** comprobar una columna
  que nadie lee es defender algo que no se usa, y el diseño de cómo se llena
  —la pregunta de arriba— sigue abierto.

  **PERO QUEDA DICHO PARA QUIEN CIERRE ESTE DEFECTO:** hay que comprobar el
  alcance de `operation_id` EN EL MISMO COMMIT que empiece a escribirlo. Si no,
  el vínculo nace con enlaces entre empresas desde el primer día, y entonces sí
  corrompe el expediente. La forma correcta ya está escrita dos veces en
  `services/entityCreate.js`: `createIssue` y `createAdvance` comprueban el
  despacho con el filtro de empresa antes de colgarse de él.

### 18. El costeo de agro se calcula y se descarta — GRAVE

> **CERRADO antes de hoy (verificado 2026-12-12).** El costeo se persiste: `entityCreate.js` inserta en `agro_costings`.


- **Dónde:** `routes/agro.js`, `POST /agro/costing` contra
  `GET /agro/costings` y `GET /agro/costings/:id`.
- **Qué falla:** `POST /agro/costing` devuelve el costeo completo —valor en
  aduana, arancel, base del IVA, merma, costo por tonelada y precio de venta— y
  no lo guarda en ninguna parte. Las dos rutas de lectura consultan
  `agro_costings` y `agro_costing_lines`, que ninguna ruta escribe y el esquema
  no siembra: siempre responden vacío. La etapa COSTOS de la operación exige
  como evidencia obligatoria un «Costeo de desembarque» cuyo `source_id` no
  puede apuntar a nada real, así que la evidencia es un texto libre.
- **Qué debería pasar:** `POST /agro/costing` debería guardar el costeo con sus
  renglones y devolver su identificador, o las dos rutas de lectura no deberían
  existir.
- **Estado:** anotado sin reparar. Es el mismo problema del defecto 3 pero se
  anota aparte porque aquí el cálculo y el almacenamiento están a dos líneas de
  distancia, y porque rompe la trazabilidad de la evidencia obligatoria del
  expediente. Lo que SÍ está bien: el cálculo. Se comprobó que CFR no vuelve a
  sumar el flete, que la base del IVA es el valor en aduana más el arancel, que
  la urea excluida de IVA no lo liquida, que la merma se reparte sobre la
  tonelada vendible y que el precio de venta se despeja del margen sobre el
  precio y no sobre el costo.

### 19. Dos convenciones para el cuerpo de la petición conviven sin regla — MENOR

> **CERRADO antes de hoy (verificado 2026-12-12).** `middleware/cuerpoFlexible.js` está montado globalmente en `server.js`: hay una sola regla para el cuerpo de la petición.


- **Dónde:** `/operations-spine`, `/control-tower`, `/agro` y `/livestock`
  reciben camelCase; `/port-ops`, `/tariffs`, `/sst` y `/client-reports`
  reciben minúscula_con_guiones.
- **Qué falla:** el mismo concepto se nombra de dos maneras según el módulo.
  `POST /control-tower/dispatches/:id/weights` quiere `tareKg` y `grossKg`;
  `POST /port-ops/tickets/:id/close` quiere `weight_kg`.
  `POST /tariffs/settlements` con `tariffId` responde `TARIFF_REQUIRED` aunque
  el identificador vaya ahí. Quien integre la aplicación tiene que saberse de
  memoria qué módulo usa cuál, y el error que recibe cuando se equivoca —«falta
  la tarifa» cuando la tarifa está— no le dice que el problema es el nombre del
  campo. Fijado en `tests/func-coherencia.test.js`.
- **Qué debería pasar:** una convención, y durante la transición aceptar las dos
  en los módulos que ya publicaron la suya.
- **Estado:** anotado sin reparar: unificar rompe a quien ya consume la
  convención vieja.

### 20. `?limit=abc` devolvía 500 en nueve endpoints — GRAVE (reparado)

- **Dónde:** `routes/portOps.js` (órdenes de cargue, visitas, tiquetes,
  movimientos de bodega), `routes/sst.js` (permisos, incidentes),
  `routes/clientReports.js` (operaciones), `routes/media.js` (listado y
  `/match/:category`).
- **Qué falla:** esos nueve endpoints enlazaban `Number(limit)` directamente al
  `LIMIT` de la consulta. `Number("abc")` es NaN, y un NaN en el `LIMIT` de
  SQLite no es un cero: es un «datatype mismatch» que salía como 500. Los
  módulos que usaban `Math.min(Number(limit) || 50, 200)` estaban bien; estos
  nueve no. Lo encontró el barrido de parámetros de consulta absurdos sobre las
  193 rutas de lectura.
- **Qué debería pasar:** un parámetro de URL malo se corrige con el valor por
  defecto; no se convierte en un error del servidor.
- **Estado:** **reparado**: se añadieron `topeLimite` y `corrimiento` a
  `routes/_helpers.js` y se usan en los nueve sitios.

### 21. `PATCH /media/:id` sobre un activo inexistente devolvía 500 — GRAVE (reparado)

- **Dónde:** `routes/media.js`, `PATCH /:id`.
- **Qué falla:** el `UPDATE` no afectaba ninguna fila, el `SELECT` posterior
  devolvía `undefined` y `serializeAsset` reventaba al leer `public_url`.
- **Qué debería pasar:** 404.
- **Estado:** **reparado** con una comprobación de existencia antes del
  `UPDATE`.

### 22. `POST /price-center/products/:id/restore` sobre un producto inexistente devolvía 500 — GRAVE (reparado)

- **Dónde:** `routes/price-center.js`.
- **Qué falla:** el mismo patrón que el anterior; `formatProduct` reventaba al
  leer `origin_countries` de `undefined`. La ruta hermana `/duplicate` sí
  comprobaba la existencia; esta no.
- **Qué debería pasar:** 404.
- **Estado:** **reparado**.

### 23. Un campo de lista que llega como texto devolvía 500 — GRAVE (reparado)

- **Dónde:** `services/einvoicing.js` (`computeTotals`, `createDocument`) y
  `routes/livestock.js` (`POST /readiness`).
- **Qué falla:** `POST /einvoicing/preview` y `POST /einvoicing` con
  `lines: "texto"` pasaban la comprobación `!lines.length` —un texto no vacío
  tiene longitud— y reventaban en `lines.map is not a function`. Igual en
  `/livestock/readiness`, donde `req.body?.items || []` no protege de un texto.
- **Qué debería pasar:** 400 diciendo que el campo debe ser una lista.
- **Estado:** **reparado**: `LINES_MUST_BE_ARRAY` y `ITEMS_MUST_BE_ARRAY`.

### 24. Una fecha de entrega ilegible devolvía 500 al evaluar una novedad — MENOR (reparado)

- **Dónde:** `services/controlTower.js`, `protestDeadline`.
- **Qué falla:** con `deliveredAt` no legible, `new Date(...)` daba una fecha
  inválida y `toISOString()` lanzaba «Invalid time value». El cálculo del plazo
  de protesta del artículo 1028 salía como 500 por una fecha mal escrita.
- **Qué debería pasar:** una fecha que no se puede leer no es un plazo de cero,
  es la ausencia de plazo: `null`, igual que cuando no hay fecha.
- **Estado:** **reparado**.

### 25. Un identificador que no es escalar devolvía 500 — GRAVE (reparado)

- **Dónde:** `services/operationSpine.js` (`provideEvidence`) y
  `services/documentSupport.js` (`issue`).
- **Qué falla:** `stageCode`, `evidenceKind`, `docKind`, `title` y `docNumber`
  se enlazan a una consulta. Con una lista o un objeto, better-sqlite3 lanza
  «Too few parameter values were provided» y salía como 500.
- **Qué debería pasar:** 400 nombrando el campo mal tipado.
- **Estado:** **reparado** con validaciones de tipo en los dos servicios.

### 26. Un importe que desborda el entero seguro devolvía 500 — GRAVE (reparado)

- **Dónde:** `routes/_helpers.js`, `guard`, contra `services/money.js`.
- **Qué falla:** la aritmética de dinero es entera y se niega —con razón— a
  pasar de 2^53 o a leer un objeto como importe, lanzando un `MoneyError`. Pero
  `guard` lo pasaba al manejador final como cualquier excepción y salía como
  500: el cliente no tenía forma de saber qué número corregir. Un costeo con
  valores absurdos o una factura con `unit_price: {}` lo reproducían.
- **Qué debería pasar:** 400 con el código del error de importe. Un dato de
  entrada que no se puede leer como dinero es culpa de la petición.
- **Estado:** **reparado**: `guard` traduce `MoneyError` a 400 con
  `IMPORTE_<código>`. Es una corrección central: cubre todos los módulos que
  usan el motor de dinero.

### 27. Dos rutas declaran un nivel que después vuelven a comprobar — MENOR

- **Dónde:** `routes/vessel-charter.js`, `GET /voyages` y `GET /voyages/:id`,
  declarados con `requireLevel(20)` y con un `if (lvl < 40) return 403` dentro.
- **Qué falla:** el nivel declarado en el middleware no es el que la ruta
  aplica. El comportamiento final es correcto —el cliente recibe 403—, pero
  `GET /voyages/:id` ejecuta cuatro consultas, incluida la de auditoría, ANTES
  de negar el acceso, y cualquiera que lea la lista de rutas para saber quién
  puede qué va a leer 20 donde la regla es 40.
- **Qué debería pasar:** declarar 40 en el middleware y quitar la comprobación
  duplicada.
- **Estado:** anotado sin reparar: es cosmético y toca una ruta que otra
  auditoría está modificando.

## Flujos verificados sin defectos

Lo que se recorrió y salió bien. No hace falta repetirlo en la próxima
auditoría; está cubierto por pruebas.

**Las cuatro operaciones de punta a punta** (`func-operacion-completa`, 33
pruebas). Importación de fertilizante, exportación de carne a destino árabe,
ganado en pie y operación de armador, cada una abierta por un rol y recorrida
por las ocho etapas con un responsable DISTINTO en cada paso —cumplimiento
aporta el KYC y la lista restrictiva, el comercial la cotización y el precio, el
director el contrato y el presupuesto, logística la compra y el embarque, el
jefe de operación en tierra el tiquete de báscula, el contador la factura y el
costeo, el financiero el margen y el expediente—. Verificado: las ocho etapas y
sus dieciocho evidencias obligatorias nacen con la operación; el consecutivo
lleva el código de la organización y cada organización tiene su propia serie;
no se avanza sin la evidencia obligatoria de la etapa y la opcional no habilita
el avance; una etapa no acepta evidencia que no espera; la misma evidencia no se
aporta dos veces; no se cierra fuera de la última etapa; quien abre no cierra y
el super usuario es la excepción declarada; una operación cerrada no avanza ni
se vuelve a cerrar; el porcentaje de avance es el real (2 de 18 son 11,1 %) y no
se redondea a cero; la bitácora tiene apertura, siete avances y cierre; las
piezas vinculadas de otros módulos siguen en el expediente después del cierre, y
la evidencia de báscula apunta al tiquete real con su `source_entity` y
`source_id`, no a un texto libre; vincular dos veces la misma pieza es
idempotente.

**La matriz de rol × endpoint × acción** (`func-roles-matriz`, 169 pruebas). Los
22 roles contra 72 endpoints de doce módulos, con la expectativa DERIVADA de la
regla que el sistema declara en lugar de escrita a mano. Resultado: la decisión
de acceso coincide con la regla en los 1 584 cruces, nadie se cuela por encima
de su nivel, nadie que debería pasar recibe 403 por un error de cableado, y
ningún cruce devuelve 500. CLIENT y SUPPLIER reciben 403 en todos los endpoints
internos. Ningún endpoint de la matriz responde sin sesión.

**El alcance de organización, que falla cerrado.** Un director sin organización
no lista ni abre operaciones (403 `USUARIO_SIN_ORGANIZACION`) y su panorama
viene VACÍO, no completo —el sentido de la falla es el que debe ser—. Una
operación de otra organización no se ve, no avanza, no se cierra y no se
vincula, y se responde NOT_FOUND y no FORBIDDEN para no confirmar que existe.
Una organización suspendida deja de ver sus propios datos.

**El eje de funciones por USUARIO.** Con funciones configuradas el nivel del rol
deja de conceder; `OPERACION_GESTION` abre y no cierra, `OPERACION_CIERRE`
cierra y no abre; una revocación explícita gana sobre la concesión; una
concesión vencida ya no concede.

**Los veintiún riesgos de segregación** (`func-sod`, 52 pruebas). Cada riesgo
SOD tiene funciones en los dos lados y cada riesgo de acción crítica solo en
uno; para los diecinueve riesgos SOD se comprobó uno por uno que un solo lado no
dispara y los dos sí; los de acción crítica disparan con la función sola; tener
las cincuenta funciones dispara los veintiún riesgos; un riesgo desactivado deja
de detectarse; el conjunto vacío no dispara nada. La simulación no guarda nada,
clasifica como bloqueante solo lo CRÍTICO nuevo, no cuenta como nuevo lo que ya
estaba, y responde en lugar de reventar ante un usuario inexistente. El barrido
abre la violación, la cierra cuando deja de aplicar, no cuenta inactivos, no
abre violaciones contra el super usuario —que se reporta aparte como riesgo
estructural, no se esconde— y ordena por gravedad. Por HTTP: asignar a un cargo
dos funciones críticamente incompatibles se rechaza con 409 y no guarda nada;
con `accept_risk` se guarda y el motivo queda en `permission_audit`; un
conflicto MEDIO se guarda y solo se reporta; una excepción por usuario sin
motivo o sin vencimiento se rechaza; el nivel 75 no alcanza para asignar
accesos.

**Las máquinas de estados.** La visita del camión no salta de CITADO a SALIDO y
un estado inexistente se rechaza con la lista de los posibles; el despacho no
carga sin estudio de seguridad aprobado, no emite documentos sin peso neto y no
cumple el manifiesto antes de la remesa; una factura no salta de borrador a
aceptada por la DIAN, una transición sin destino se rechaza y un estado final no
admite más transiciones.

**La numeración de facturación.** Una resolución vencida no entrega consecutivo
y un rango agotado se avisa en lugar de repetir el número.

**La aritmética de dinero en la costura entre módulos** (`func-coherencia`).
El precio de venta del costeo por las toneladas es exactamente el subtotal de la
factura, calculado con la misma aritmética entera; lo guardado en la base es lo
que respondió la emisión; el total es subtotal más impuestos sin arrastre; la
suma de treinta y siete renglones guardados es el subtotal del documento y la de
sus IVA es el impuesto total; mil renglones de 0,333 × 3 333,33 suman exacto. En
la liquidación portuaria, el total guardado es la suma de los renglones
guardados de la misma moneda, los días de almacenaje son los correctos, y
renegociar la tarifa no cambia lo ya liquidado porque la copia congela lo
facturado.

**El barrido de casos límite** (`func-limites`, 88 pruebas). 203 rutas de
escritura con cuerpo vacío y sin cuerpo; 194 rutas con identificadores
`999999999`, `abc`, `-1`, `0`, `ñ` y una cadena de inyección SQL; 193 lecturas
con ocho juegos de parámetros absurdos. Después del barrido la tabla de usuarios
sigue existiendo. Diez y ocho casos de campos mal tipados. Texto de cincuenta
mil caracteres, emoji, árabe, japonés y un NUL sobreviven el viaje de ida y
vuelta y el filtro por nombre los encuentra. Una merma del 100 % no produce un
costo infinito, un margen del 100 % no produce un precio infinito, una TRM de
cero se rechaza en lugar de dividir por cero, un FOB negativo se rechaza.
Repetir una operación no la duplica: el reporte al RNDC es idempotente, anular
dos veces el mismo tiquete avisa, anular o reimprimir sin motivo se rechaza, y
un soporte anulado no se reimprime.

## Lo que no se pudo probar

- **El flujo real de la torre de control, de facturación, de ganado y de gestión
  documental.** Sin endpoint de creación (defecto 3) hubo que sembrar los
  despachos y la resolución de la DIAN por `INSERT` directo. Eso prueba las
  reglas de estado y de cálculo, que es lo que se probó, pero no prueba el
  camino que de verdad va a recorrer un usuario, porque ese camino no existe
  todavía.

- **El eje de permisos por cargo de punta a punta.** Por el defecto 1 no se
  puede ejercitar por HTTP. Se verificó en el servicio, con y sin `position_id`,
  para dejar probado dónde está exactamente la frontera que lo rompe.

- **Lo que depende de servicios externos.** La firma y el envío a la DIAN se
  hacen contra un proveedor autorizado por API y el módulo cubre emisión,
  numeración y seguimiento, no la firma; el reporte al RNDC se encola y se
  comprobó la idempotencia y la clasificación entre error transitorio y de
  validación, pero no el envío; el almacenamiento de medios en R2, el correo y
  las copias de respaldo quedaron fuera.

- **Concurrencia real.** Dos usuarios cerrando la misma operación, dos
  numeraciones simultáneas sobre la misma resolución, dos pesajes del mismo
  tiquete. Las pruebas corren sobre una base en memoria y en un proceso, así que
  lo que se verificó es que las operaciones críticas están dentro de una
  transacción (`nextNumber`, `reserveNumber`, `open`, `advance`, `close`), no que
  resistan carga concurrente. La numeración de la DIAN es el sitio donde esto
  importa más: un hueco en el consecutivo es sancionable.

- **La capa de presentación.** Se auditó el backend. Un endpoint que responde
  bien y una pantalla que no lo llama son dos cosas distintas, y durante esta
  auditoría se añadieron pantallas para diez módulos en otra rama de trabajo.

- **El rendimiento.** No se midió nada. `services/sodEngine.js` recarga el
  catálogo completo de riesgos y sus vínculos en cada llamada a
  `evaluateFunctionSet`, y `scanAll` lo hace una vez por usuario activo: con
  pocos usuarios no se nota y con varios miles habría que mirarlo.

---

**Nota sobre el estado del repositorio durante la auditoría.** Al empezar, el
árbol de trabajo tenía cinco pruebas de `tests/meat-export.test.js` en rojo por
un cambio en curso en el catálogo de pollo, ajeno a esta auditoría. Se resolvió
mientras esta auditoría estaba en marcha (`1b0c2a5`). Al cerrar, `npm test` pasa
completo: 1 808 pruebas, 0 fallos, 25 omitidas, todas ellas registrando un
defecto de este informe.

---

# Segunda pasada: errores humanos

Fecha: 2026-12-07. La primera pasada buscó lo que falla entre módulos y con
roles distintos. Esta busca otra cosa: **lo que pasa cuando se equivoca una
persona de verdad**, no cuando falla una máquina.

No se buscaron entradas inválidas —eso ya está barrido en `func-limites`— sino
los errores de quien tiene prisa, lleva ocho horas de turno, no leyó la
pantalla, pegó un dato del portapapeles equivocado, hizo doble clic, volvió
atrás en el navegador, o capturó la cifra en la casilla de al lado. Todos los
valores de estas pruebas son plausibles: son cifras y fechas perfectamente
legibles puestas en el sitio equivocado. Un validador de tipos no las ve.

## Resumen

**124 pruebas nuevas** en cuatro archivos:

| Archivo | Qué prueba | Pruebas |
|---|---|---|
| `func2-captura-cruzada` | la casilla equivocada: bruto por tara, fechas invertidas, unidades y porcentajes fuera de escala, mediciones ilegibles | 44 |
| `func2-formato-numerico` | el número pegado del portapapeles: 1.234,56 contra 1234.56, y qué importes pasan de verdad por `services/money.js` | 30 |
| `func2-doble-envio` | el doble clic, el botón atrás, el reenvío tras un error de red, el mismo NIT dos veces, dos personas en el mismo registro | 24 |
| `func2-despues-de-aprobar` | corregir después de aprobar o cerrar, y la sesión que se cae a mitad de una operación de varios pasos | 26 |

**34 defectos**: **5 bloqueantes, 20 graves, 9 menores**. **7 quedaron
reparados** y **27 anotados** con su recomendación. Las 18 pruebas que fijan el
comportamiento DESEADO de un defecto no reparado van marcadas con
`{ skip: "defecto N de la segunda pasada" }`; junto a cada una queda otra,
activa, que fija lo que hoy pasa, para que el día que se repare la prueba
omitida se encienda y la del comportamiento viejo falle.

**La frase que importa.** El sistema se defiende bien de lo imposible: un neto
negativo no se guarda, un tiquete no se cierra dos veces, una operación cerrada
no avanza, una resolución de la DIAN no se duplica ni se solapa, un consecutivo
no se numera dos veces. Lo que no tiene es **defensa contra lo plausible**: el
dato creíble pero equivocado entra sin una sola queja, y **la bitácora que
debía dejar constancia de ello no estaba escribiendo nada en once módulos**.

Tres cosas resumen el hallazgo entero:

1. **El doble clic en «emitir factura» consume dos consecutivos de la DIAN**
   (defecto 48). El sistema calcula la huella que identifica los dos
   documentos como el mismo —`payload_hash`, idéntica en ambos— y no la
   consulta.
2. **Una TRM tecleada «3.900» se lee como 3,9** (defecto 46). El costeo entero
   sale mil veces menor y es internamente coherente, que es lo que lo vuelve
   indetectable a ojo.
3. **El total de un documento comercial lo pone el navegador** (defecto 33).
   `line_total_minor` llega del cliente y nadie lo recalcula contra precio por
   cantidad.

## La regla con la que se juzgó cada caso

Un sistema que bloquea todo es inusable en el turno de la noche; uno que no
bloquea nada es inútil. Cada defecto dice cuál de las dos cosas corresponde:

- **BLOQUEAR** cuando ninguna lectura del dato es legítima: un neto negativo,
  un consecutivo duplicado, una cuarentena que termina antes de empezar, un
  documento de identidad en dos clientes, una medición de oxígeno que no se
  puede leer como número.
- **AVISAR** cuando la cifra podría ser verdad y es rarísima: 15 000 toneladas
  en lugar de 15 —existen los graneleros completos—, un segundo despacho de la
  misma placa el mismo día, un anticipo del 100 % del flete.

Hoy el sistema **no tiene canal de aviso en ninguna respuesta**: una petición
sale 200 o sale con error. Varios de los defectos de abajo se resuelven con lo
mismo: un campo `warnings` en la respuesta y una pantalla que lo muestre.

## Defectos reparados

### 28. La bitácora de auditoría no registraba nada en once módulos — BLOQUEANTE (reparado)

- **Dónde:** `routes/_helpers.js` (`audit`) contra la tabla `audit_log` de
  `db/database.js:26-33`, más cinco copias idénticas de la misma función en
  `routes/sst.js`, `routes/portOps.js`, `routes/tariffs.js`,
  `routes/clientReports.js` y `routes/access.js`.
- **Qué falla:** `audit()` inserta en
  `(action, entity, entity_id, user_id, details, ip)`. **Cuatro de esas seis
  columnas no existían** en `audit_log`, que solo tiene
  `id, ts, username, action, doc_id, ip, client_id`; y `username` es NOT NULL y
  no se enviaba. La inserción fallaba en **todas** las llamadas, y `audit()`
  la envuelve en un `try/catch` silencioso con el comentario «la auditoría
  nunca bloquea una operación». Lo que no bloqueaba tampoco registraba: la
  columna vertebral, la torre de control, facturación, ganado, gestión, agro,
  puerto, SST, tarifas, carne y soportes llevaban sin escribir una sola línea,
  y `GET /audit` los mostraba vacíos sin que nada indicara por qué.
- **Por qué es lo más grave de esta pasada:** es la forma pura del hallazgo que
  se buscaba. El sistema no falla, responde 200, y no guarda lo que dice
  guardar. Y de ello depende toda la pregunta de «¿queda rastro si alguien
  corrige después de aprobar?»: la respuesta era no, en once módulos.
- **Estado:** **reparado**. Se añadieron `entity`, `entity_id`, `user_id` y
  `details` con `safeAlter` —aditivo, no toca el histórico—, `audit()` completa
  ahora `username` y `doc_id` (que es por donde filtra el visor), y las cinco
  copias locales se sustituyeron por la importación del andamiaje compartido.
  Cubierto en `func2-despues-de-aprobar`, bloque «la bitácora de auditoría
  registra de verdad», que comprueba las columnas, que cada módulo escribe su
  línea con quién y sobre qué, y —importante— que la bitácora **sigue sin poder
  bloquear una operación** si falla.

### 29. Una medición ilegible firmaba un permiso de espacio confinado — BLOQUEANTE (reparado)

- **Dónde:** `services/occupationalSafety.js`, `validatePermit`.
- **Qué falla:** las comprobaciones de rango son numéricas y JavaScript
  convierte el texto antes de comparar. `"20,9" < 19.5` no es falso porque el
  oxígeno esté bien: es falso porque la conversión da NaN y **toda** comparación
  con NaN es falsa. Un oxígeno tecleado con coma decimal —que es como se
  escribe aquí— pasaba las DOS comprobaciones de rango y el permiso salía
  ABIERTO. Con `"1,5"` también: un 1,5 % de oxígeno mata en segundos y no
  había un solo error. Igual con el explosímetro y con la altura.
- **Estado:** **reparado**: si la cifra no se puede leer como número finito, no
  hay medición, y sin medición no se entra. Errores
  `OXYGEN_MEASUREMENT_UNREADABLE`, `LEL_MEASUREMENT_UNREADABLE` y
  `HEIGHT_UNREADABLE`. No admite matices de negocio, y por eso se reparó.
  Cubierto en `func2-captura-cruzada`, con la comprobación de que un oxígeno
  fuera de rango sigue dando el error de rango y no el de lectura.

### 30. «2.500» se leía como 2,5 en las nueve altas nuevas — GRAVE (reparado)

- **Dónde:** `services/entityCreate.js`, `positivo` y `createLot`.
- **Qué falla:** aquí se escribe 2.500 para dos mil quinientos, y
  `Number("2.500")` es 2,5. Lo peor es que el error se detecta o no según la
  magnitud: `Number("2.500.000")` es NaN y se rechaza, pero `Number("2.500")`
  entra con tres órdenes de magnitud de menos. Es decir, la cifra grande se
  atrapa y la mediana —la que más se teclea— pasa. Eso enseña a quien captura
  que «el sistema avisa cuando está mal». Afectaba a `planned_kg`,
  `freight_value`, `advance_value`, `quantity_kg`, `estimated_value`,
  `avg_weight_kg`, `head_count` y `quantity_t`. El caso más peligroso era el
  anticipo: con flete `"2.000"` (leído 2) y anticipo `"1.500"` (leído 1,5) la
  comprobación «el anticipo no supera el flete» se cumple y el registro queda
  con un flete de dos pesos.
- **Qué debería pasar:** **no adivinar**. `services/money.js` sí puede
  resolverlo porque conoce la moneda y por tanto la convención del separador;
  aquí no hay moneda —son kilos, cabezas y toneladas— así que no hay nada con
  lo que decidir. Entre guardar una cifra mil veces menor y pedir que la
  reescriban, se pide.
- **Estado:** **reparado**: `numeroAmbiguo()` rechaza con `NUMERO_AMBIGUO` y un
  mensaje que explica cómo escribirlo. Se mantiene `NO_ES_NUMERO` para lo que
  no es un número en absoluto, porque son dos correcciones distintas: una se
  arregla escribiendo una cifra y la otra reescribiendo la misma.
- **El precio de la reparación, anotado en la propia prueba:** `"32.955"` se
  rechaza aunque en toneladas lo probable sea el decimal, porque es
  indistinguible de treinta y dos mil novecientos cincuenta y cinco. Quien lo
  necesite lo manda como NÚMERO de JSON y entra, porque un número no tiene
  convención de separadores que interpretar. La alternativa —elegir una
  lectura— es exactamente el defecto 44.

### 31. Un incoterm en minúscula sumaba dos veces el flete y el seguro — GRAVE (reparado)

- **Dónde:** `services/agribusiness.js`, `toCif`.
- **Qué falla:** el incoterm decide si el flete y el seguro ya van dentro del
  precio, y la decisión se tomaba con `["CIF", ...].includes(incoterm)`, sin
  normalizar ni validar. `"cif"` no está en la lista, así que un precio CIF se
  trataba como FOB y se le volvía a sumar el flete y el seguro que ya traía
  dentro: con FOB 400 y flete 60, el valor en aduana salía 462,3 en lugar de
  400. Un costeo inflado un 15 % sin un solo aviso, y el precio de venta sale
  de ahí. Lo mismo con `"CF"`, que es el error de dedo más común.
- **Estado:** **reparado**: se normaliza (recorte y mayúsculas) y se valida
  contra el catálogo, con `INCOTERM_DESCONOCIDO` y la lista de válidos. De
  paso, el catálogo de `agribusiness` tenía nueve incoterms y los de
  `routes/finance.js` y `routes/commercial.js` once: faltaban FAS y DPU. Se
  igualó a los once de la regla 2020, y DPU pasó a tratarse como condición con
  flete incluido, igual que DAP.

### 59. La fecha de emisión de una factura electrónica no se validaba — GRAVE (reparado)

- **Dónde:** `services/einvoicing.js`, `createDocument`.
- **Qué falla:** solo se comprobaba que existiera. `"15/03/2026"` pegado desde
  una hoja de cálculo —o la fecha con el día primero, que es como se escribe
  aquí— entraba tal cual en una columna que todo el sistema compara como texto
  ISO: el documento no aparece en ningún filtro de fechas, la DIAN no lo
  admite, y para cuando se descubre ya consumió un consecutivo.
- **Estado:** **reparado** con `ISSUE_DATE_INVALID`.

### 60. La retención era el único importe que no pasaba por el motor de dinero — GRAVE (reparado)

- **Dónde:** `services/einvoicing.js`, `createDocument` (`Number(withholdings) || 0`).
- **Qué falla:** una retención tecleada `"1.234,56"` da NaN y el `|| 0` la
  convierte en **cero sin decir nada**. El total sale MÁS alto de lo debido y
  la retención desaparece del documento; el cliente la practica igualmente y la
  factura no cuadra con el pago. Una retención negativa, al contrario, inflaba
  el total.
- **Estado:** **reparado**: pasa por `money.fromDecimal` con la moneda del
  documento, así que `"1.234,56"` en pesos se lee bien, lo ilegible sale como
  `WITHHOLDINGS_INVALID` y lo negativo como `WITHHOLDINGS_NEGATIVE`.
  Con esto, **todos** los importes de la emisión pasan por `services/money.js`
  menos la tasa de cambio, que queda como defecto 45.

### 61. La cuarentena del lote podía terminar antes de empezar — MENOR (reparado)

- **Dónde:** `services/entityCreate.js`, `createLot`.
- **Qué falla:** `createAudit`, dos funciones más abajo en el mismo archivo,
  comprueba que `planned_to` no sea anterior a `planned_from`. `createLot` no
  lo hacía con las fechas de cuarentena. Dos altas del mismo archivo con
  criterios distintos sobre el mismo error.
- **Estado:** **reparado** con `FECHAS_INVERTIDAS`, el mismo código que usa el
  alta de auditoría.

## Defectos anotados sin reparar

### 33. El total de un documento comercial lo pone el navegador — BLOQUEANTE

- **Dónde:** `routes/finance.js`, `validateLines` y `POST /finance/commercial-documents`.
- **Qué falla:** `validateLines` exige que `line_total_minor` sea un entero no
  negativo y lo guarda tal cual. **Nunca lo recalcula** contra
  `unit_price_minor × quantity`. Un formulario con el total viejo en pantalla
  —el que quedó antes de corregir la cantidad— emite el documento con el
  importe anterior: 25 toneladas a 420,00 son 10 500,00 y el documento guardado
  dice un centavo, con su `subtotal_minor` y su `total_minor` coherentes con la
  cifra falsa. `routes/finance.js` no importa `services/money.js`.
- **Qué debería pasar:** el total de la línea se calcula, no se recibe; o si se
  recibe, se compara y se rechaza la discrepancia. Es el mismo principio que
  `POST /agro/costings` ya aplica bien: «se recalcula aquí en lugar de confiar
  en lo que mande el cliente».
- **Estado: CERRADO.** El total de la línea lo calcula `services/money.js` con
  `lineTotal`, en aritmética entera, y si el cliente manda otra cifra se
  rechaza con 400 nombrando las dos —lo recibido y lo calculado— en vez de
  sobrescribir en silencio. Una diferencia ahí es un defecto del cliente o un
  intento de manipulación, y las dos merecen enterarse. El caso legítimo sigue
  pasando: una línea que no manda total se calcula sola.
- **Al día (2026-12-08):** este estado decía «anotado» mucho después de estar
  cerrado, y lo encontré revisando la lista de pendientes del dueño. Un defecto
  BLOQUEANTE que figura abierto y está arreglado hace perder la mañana a quien
  lo vaya a atacar, y hace dudar del resto de la lista.
- **Recomendación:** recalcular con `money.lineTotal` y rechazar con 400 si lo
  recibido no coincide, durante una transición anunciada.

### 46. Una TRM tecleada «3.900» se lee como 3,9 y el costeo entero sale mil veces menor — BLOQUEANTE

- **Dónde:** `services/agribusiness.js`, `computeCosting` (`Number(trm)`).
- **Qué falla:** la validación pide `> 0` y 3,9 lo cumple. El valor en aduana,
  el arancel, la base del IVA, el costo por tonelada y el precio de venta salen
  todos divididos por mil, **y el resultado es coherente consigo mismo**, que es
  lo que lo vuelve indetectable al revisarlo. Y otra vez la asimetría: con
  `"4.215,73"` sí salta `TRM_REQUIRED`, porque `Number()` de eso es NaN. El
  error se detecta o no según cuántos separadores lleve la cifra.
- **Qué debería pasar:** la TRM es un importe y debería leerse con
  `money.fromDecimal(trm, "COP")`, que resuelve la ambigüedad con la convención
  del peso. Y además merece un rango de plausibilidad: una tasa de cambio de
  3,9 pesos por dólar no existe.
- **Estado: CERRADO.** La TRM se lee con la convención del peso y hay rango de
  verosimilitud (100 a 50.000), que **bloquea** en vez de avisar: un costeo mil
  veces fuera de escala es coherente consigo mismo y nadie lo nota al revisarlo.
- **Unificado (2026-12-07):** pasó a `money.parseRate`, el mismo lector del
  defecto 45. Antes era `fromDecimal(trm, "COP")`, que desambigua bien pero
  recorta a dos decimales. Para el peso contra el dólar da igual —así se
  publica—, pero dos lectores del mismo concepto es cómo uno de los dos se
  arregla solo. El rango se queda en `agribusiness`: vale para el peso contra el
  dólar y no para cualquier par —una tasa euro/dólar de 1,08 lo incumpliría—, así
  que es de quien conoce el par y no del lector.

### 48. El doble clic en «emitir factura» consume dos consecutivos de la DIAN — BLOQUEANTE

- **Dónde:** `services/einvoicing.js`, `createDocument` y `payloadHash`.
- **Qué falla:** dos envíos idénticos crean dos documentos. El sistema
  **calcula** la huella que los identifica como el mismo —`payload_hash` sobre
  tipo, NIT, fecha, líneas y total, idéntica en los dos— la guarda y **no la
  consulta**. Numerar los dos consume dos consecutivos: el rango de la
  resolución avanzó dos por una sola venta, y un consecutivo gastado no se
  devuelve, hay que emitir una nota crédito para anularlo.
- **Lo que SÍ está bien y quedó fijado:** el doble clic en NUMERAR no consume
  dos números (el segundo recibe `NOT_IN_DRAFT`), una resolución no se registra
  dos veces, y dos rangos solapados del mismo prefijo se bloquean.
- **Qué debería pasar:** antes de insertar, buscar un documento con la misma
  huella en estado BORRADOR; si existe, devolver su identificador. Es
  idempotencia, no deduplicación: la huella ya está calculada para esto.
- **Estado: CERRADO (2026-12-07).** La pregunta de la ventana no hubo que
  contestarla: deduplicar por CONTENIDO era el camino equivocado —dos ventas
  idénticas el mismo día son legítimas, y veintiséis pruebas lo delataron—. La
  forma correcta es una clave que el cliente genera una vez por formulario
  abierto y reenvía en cada intento: dos envíos del mismo formulario traen la
  misma clave, dos ventas distintas traen claves distintas por idénticas que
  sean sus cifras.
- **Segunda pasada (2026-12-07):** la clave se escribía en un UPDATE posterior
  a la transacción, dejando una ventana entre el SELECT y el guardado. Dos
  peticiones simultáneas insertaban las dos y la segunda reventaba AL PONER LA
  CLAVE, con su documento ya confirmado: borrador duplicado más error 500. No
  era alcanzable —un proceso, better-sqlite3 síncrono— y se vuelve alcanzable
  con PostgreSQL. La clave ahora viaja en el INSERT y el choque devuelve el
  documento del primer envío.

### 32. El peso neto puede superar al bruto en un documento comercial — GRAVE

**CERRADO antes de hoy, y el documento no lo decía (verificado 2026-12-11).**
`routes/finance.js` compara los dos pesos con el motivo escrito al lado, y
permite que sean IGUALES a propósito —carga a granel sin envase, donde la tara
es cero—. Se anota porque un defecto cerrado que el informe sigue dando por
abierto cuesta el tiempo de ir a mirar, y la próxima vez puede costar que
alguien lo «arregle» de nuevo encima. Es la segunda vez en este documento: el
defecto 43 ya tenía su propia nota igual.

- **Dónde:** `routes/finance.js`, `validateLines`.
- **Qué falla:** `gross_weight_kg` y `net_weight_kg` se guardan como texto sin
  compararse. Las dos casillas están una al lado de la otra y se intercambian:
  400 kg de carga que pesa menos que su envase. La aduana de destino lo
  devuelve; el sistema no dijo nada. **Debe BLOQUEARSE:** no hay lectura
  legítima de un neto mayor que el bruto.

### 34. Una novedad detectada antes de la entrega hace que el reclamo salga siempre en plazo — GRAVE

- **Dónde:** `services/entityCreate.js` (`createIssue`) y
  `services/controlTower.js` (`evaluateIssue`).
- **Qué falla:** las dos fechas —cuándo se entregó y cuándo se detectó el
  faltante— están juntas en el formulario y se intercambian. El plazo del
  artículo 1028 se calcula desde la entrega, así que con las fechas al revés
  `within_deadline` sale **siempre** verdadero y la novedad sale reclamable.
  Un reclamo presentado fuera de plazo con un papel que dice que estaba en
  plazo es peor que no presentarlo.
- **Estado: CERRADO (2026-12-07) SIN DECIDIR LA REGLA DE NEGOCIO.** La lista de
  «qué tipos de novedad solo se detectan en la entrega» es decisión de la
  operación y no se inventó.
- **Lo que se arregló es dejar de MENTIR.** Con `detected_at` anterior a
  `delivered_at`, `within_deadline` queda en `null` —no se puede evaluar— en
  lugar de `true`, y `claimable` sale `false`. Confundir «no sé» con «sí» es lo
  que hacía que el reclamo saliera reclamable con un papel que decía que estaba
  en plazo.
- El aviso nombra el caso legítimo —un robo en tránsito sí se detecta antes de
  entregar— y dice qué revisar: si de verdad se detectó antes, la fecha de
  entrega es la que hay que corregir.
- **Recomendación pendiente:** bloquear por tipo de novedad. Queda en
  `docs/COLA_DE_TRABAJO.md`.

### 37. Una cantidad tres órdenes de magnitud fuera de lo normal no produce ningún aviso — GRAVE

> **CERRADO antes de hoy (verificado 2026-12-12).** Existe `services/magnitud.js` y lo usan el costeo de agro y la columna vertebral de operaciones.


- **Dónde:** `routes/agro.js` (`POST /costings`), `services/operationSpine.js`
  (`open`), `services/entityCreate.js` (todas las altas).
- **Qué falla:** 15 000 es un número perfecto; el problema es que el campo se
  llama `quantity_t` y 15 000 toneladas de urea no caben en el buque que la
  trae. Un costeo de 15 000 t se guarda exactamente igual que uno de 15, y una
  operación se abre con `quantity: 32000` y `uom: "TM"` sin un parpadeo.
- **Debe AVISARSE, no bloquearse:** existen los graneleros completos. Lo que no
  debería es pasar en silencio junto a otra de 15.
- **Recomendación:** rango de plausibilidad por producto y unidad, y un campo
  `warnings` en la respuesta. Hoy no hay canal de aviso en ninguna respuesta
  del sistema, y es lo que hace falta para media docena de estos defectos.

### 38. Una cantidad negativa abre la operación sin una queja — GRAVE

- **Dónde:** `services/operationSpine.js`, `open`.
- **Qué falla:** `open` no mira `quantity`: `quantity ?? null`. Una cantidad
  negativa no tiene lectura legítima en ninguna unidad. **Debe BLOQUEARSE.**
- **Estado: CERRADO.** `open` rechaza `QUANTITY_NOT_POSITIVE` y, de paso,
  `QUANTITY_NOT_A_NUMBER`: una cantidad ilegible tampoco tenía queja. Cero
  también se rechaza —una operación de cero toneladas no es una operación, es
  un borrador que va a gastar un consecutivo y a aparecer en los tableros como
  carga real—. Y la cantidad AUSENTE se conserva: una operación se puede abrir
  antes de saber el tonelaje definitivo.

### 39. El peso total del lote puede contradecir al promedio por cabeza — GRAVE

- **Dónde:** `services/entityCreate.js`, `createLot`.
- **Qué falla:** el alta calcula `total_weight_kg` cuando no viene, pero si
  viene lo cree. 120 cabezas de 410 kg son 49 200 kg; quien escribió 4 920 se
  saltó un cero y el lote queda declarando una décima parte de su peso, con los
  otros dos campos contradiciéndolo en la misma fila.
- **Recomendación:** avisar cuando el total declarado se aparte más de un
  margen del que sale de cabezas × promedio. No bloquear: los pesos reales de
  un lote no son el promedio exacto.
- **Estado: CERRADO.** Si llegan los dos tienen que concordar, con tolerancia
  del uno por ciento —el promedio por cabeza viene redondeado de la balanza, así
  que un total pesado de verdad nunca cuadra al gramo—; si llega uno, se deriva
  el otro. No se elige cuál manda, a propósito: un lote se pesa en bruto en la
  balanza del camión o se estima por cabeza, según dónde se cargue, y declarar
  ganador a uno de los dos sería inventar la regla. El peso declarado va al
  certificado zoosanitario, al manifiesto y al cálculo de bodega del buque.

### 40. Un margen del 150 % vende AL COSTO, en silencio — GRAVE

- **Dónde:** `services/agribusiness.js`, `computeCosting`.
- **Qué falla:** el despeje del precio sobre el margen solo se aplica con
  `margen > 0 && margen < 100`. Fuera de ese rango la función devuelve el costo
  como precio de venta y guarda el 150 en `margin_pct` como si se hubiera
  aplicado. Quien quería 15 % y escribió 150 cotiza sin un peso de utilidad y
  la respuesta parece correcta.
- **Estado: CERRADO**, y se cerró junto con el 41, que era el mismo defecto en
  la merma: las dos fórmulas dividen por `(100 − p)` y las dos devolvían el
  valor sin tocar fuera de rango, guardando el porcentaje como si se hubiera
  aplicado. El rango NO se cambió —sigue siendo `0 ≤ p < 100`— porque es
  correcto: la fórmula es margen sobre PRECIO, así que 100 o más es
  aritméticamente imposible y rechazarlo no inventa ninguna regla de negocio.
  Lo que cambió es el camino de salida: `PORCENTAJE_FUERA_DE_RANGO` en vez de
  seguir en silencio. Y de paso cayó un tercer caso que nadie había nombrado:
  `Number(x) || 0` convertía «quince por ciento» escrito en letras en un 0 %,
  que ahora es `PORCENTAJE_ILEGIBLE`.
- **El conflicto que esto tenía, resuelto:** la primera
  pasada dejó fijada una prueba —`func-limites`, «un margen del cien por ciento
  no produce un precio infinito»— que exige `200` y un precio finito para
  `marginPct: 100`. Rechazar el margen imposible la rompe. Hay que decidir las
  dos cosas juntas.
- **Recomendación:** rechazar `margen >= 100` con un error propio y ajustar esa
  prueba, porque un precio igual al costo devuelto como si llevara margen es
  peor que un error.

### 43. El porcentaje de anticipo no tiene que cuadrar con el valor — GRAVE

> **CERRADO antes de hoy (verificado 2026-12-12).** `entityCreate.js` calcula el porcentaje desde el anticipo y el flete, lo compara con el enviado con tolerancia de 0,01 puntos y rechaza con `PORCENTAJE_NO_CONCUERDA` nombrando los dos números.


- **Dónde:** `services/entityCreate.js`, `createAdvance`.
- **Qué falla:** `advance_pct` y `advance_value` dicen lo mismo de dos formas y
  nadie las compara. El 30 % de 2 000 000 son 600 000, no 1 800 000, y la fila
  guarda las dos cifras. La legalización posterior usa una u otra según quién
  la mire.
- **Recomendación:** derivar una de la otra y guardar solo el valor, o
  bloquear la discrepancia. Dos casillas para el mismo dato es el defecto; la
  validación es el parche.

### 44. El mismo texto en dos casillas de la misma línea difiere mil veces — GRAVE

- **Dónde:** `services/money.js`, `lineTotal`: el precio se lee con la
  convención de la MONEDA del documento y la cantidad con la convención por
  omisión del módulo, que es la del dólar.
- **Qué falla:** en una factura en pesos, `"1.500"` en el precio son mil
  quinientos y `"1.500"` en la cantidad es uno con cinco. Quien captura no
  tiene forma de saber que las dos casillas de la misma línea hablan idiomas
  distintos.
- **Qué debería pasar:** la cantidad no es dinero y no tiene por qué heredar la
  convención del dólar. O se lee con la misma convención que el precio, o se
  rechaza la cifra ambigua como en el defecto 30, que es lo coherente: una
  cantidad no tiene moneda con la que resolver la ambigüedad.
- **Estado: CERRADO (2026-12-07), en dos mitades.**
- **Primera mitad:** `lineTotal` lee la cantidad con la misma convención que el
  precio. No pierde nada —«1.500» da 1500 porque el punto con tres dígitos
  detrás agrupa miles, y «1.5» sigue dando 1,5 porque con un dígito detrás no
  agrupa—, pero **no cierra el defecto por sí sola.**
- **Segunda mitad, y no era obvia:** la cantidad ambigua se **rechaza** en
  `computeTotals`. La razón la dio el dueño: «trabajamos en pesos pero vendemos
  en dólares». La moneda del documento NO es la convención de quien teclea. Un
  funcionario colombiano llena una factura en dólares y escribe «1.500»
  toneladas queriendo decir mil quinientas; con la convención del dólar eso es
  1,5, la factura sale por la milésima parte **y cuadra consigo misma**.
- **El precio sigue admitiendo el formato local, y esa asimetría ahora es
  deliberada.** Es la distinción que trazó la auditoría: el precio es dinero y
  tiene moneda con la que resolver la ambigüedad; la cantidad no tiene ninguna.
  Rechazar el precio también habría sido coherente y peor: obligaría a reescribir
  cifras que el sistema sabe leer bien.
- Es la misma regla que ya rige en las nueve altas de `entityCreate` y en los dos
  servicios de pesaje (defecto 47). Cuarto sitio, un solo `utils/cifras.js`.

### 45. La tasa de cambio del documento no se valida como número — GRAVE

- **Dónde:** `services/einvoicing.js`, `createDocument`.
- **Qué falla:** solo se comprueba que exista (`!exchangeRate`). Un texto entra
  tal cual en la columna, y la conversión a pesos que se haga después con ese
  valor da NaN o cero según quién la haga. Es el último importe de la emisión
  que no pasa por el motor de dinero.
- **Estado: CERRADO (2026-12-07).** Se lee con `money.parseRate`, un lector
  nuevo para tasas.
- **La recomendación era correcta a medias, y la otra mitad importa.** La
  convención del peso resuelve el único caso ambiguo —«3.900» son tres mil
  novecientos en pesos y tres con nueve en dólares— y eso es exactamente lo que
  hacía falta. Pero `fromDecimal` **redondea al exponente de la moneda**, porque
  un importe se liquida y no se puede facturar medio centavo. Una tasa no se
  liquida: se multiplica. Leída como importe en pesos queda en dos decimales, y
  una tasa de 0,000234 —el peso contra una moneda fuerte— quedaría en CERO.
- `parseRate` usa la convención para desambiguar y la escala de tasas (seis
  decimales) para no perder precisión. Son dos cosas distintas que `fromDecimal`
  junta porque para un importe coinciden. Es el mismo error que costó un precio
  de venta en cero al sumar costos unitarios con `sum` (ver `services/money.js`).

### 47. El pesaje sigue leyendo «2.500» como 2,5 — GRAVE

- **Dónde:** `services/controlTower.js` (`recordWeights`) y
  `services/portOperations.js` (`openTicket`, `closeTicket`).
- **Qué falla:** la reparación del defecto 30 cubrió las nueve altas de
  `entityCreate`; el pesaje no pasa por ahí y usa `Number(tareKg)` directo. Una
  tara de 2,5 kg para una tractomula no es creíble y nada la detiene, porque la
  única comprobación es que el bruto supere a la tara —que con 2,5 se cumple de
  sobra—. El neto sale 33 997,5 kg y el tiquete queda firmado.
- **Estado: CERRADO (2026-12-07).** `numeroAmbiguo` se mudó a `utils/cifras.js`
  —junto con un `leerCifra` que devuelve el error en lugar de lanzarlo— y lo usan
  los tres sitios: `entityCreate`, `controlTower.recordWeights` y
  `portOperations.openTicket/closeTicket`. Era exactamente la recomendación.
- **El puerto era PEOR de lo descrito.** `openTicket` leía con
  `!(weightKg > 0)`, y `"2.500" > 0` es verdadero porque JavaScript lo convierte
  a 2,5: la cifra pasaba la guarda y la columna REAL la guardaba como 2,5.
- **Y el sitio real estaba en la RUTA, no en el servicio.**
  `routes/portOps.js` hacía `weightKg: Number(b.weight_kg)` antes de llamar, así
  que la guarda de cifra ambigua nunca llegaba a ver el texto: la ruta ya había
  adivinado por ella. Se quitó la conversión; quien lee la cifra es
  `utils/cifras.js`, una sola vez.
- **Segunda red: mínimo creíble.** «Mayor que cero» no alcanza para un peso.
  `recordWeights` exige 500 kg —ningún vehículo de carga pesa menos vacío— y el
  tiquete de puerto 30 kg, **más bajo a propósito**: una báscula de puerto pesa
  camiones y también sacos y lotes sueltos, así que copiarle el mínimo a la torre
  habría trabado el pesaje de un lote de cien kilos, que es trabajo normal.
- **Y la ruta reenvía el detalle.** `bad(res, r.error)` devolvía
  `INVALID_WEIGHT` pelado, que deja a quien capturó «2.500» sin saber cómo
  escribirlo —y vuelve a escribir lo mismo—. Un rechazo correcto con un mensaje
  inútil es medio arreglo.

### 49. Volver atrás y reenviar abre dos expedientes completos — GRAVE

- **Dónde:** `services/operationSpine.js`, `open`.
- **Qué falla:** dos envíos idénticos crean dos operaciones con consecutivos
  distintos, **cada una con sus ocho etapas y sus dieciocho evidencias**. La
  segunda se queda abierta para siempre en el panorama, bloqueada por evidencia
  que nadie va a aportar a un expediente que no sabe que existe. Y suma en todo
  informe que cuente operaciones abiertas.
- **Estado: CERRADO (2026-12-07).** Avisa y no bloquea, como recomendaba: la
  respuesta trae `posible_duplicado` con el código de la otra operación y un
  aviso que explica qué cuesta —un expediente abierto que nadie va a atender se
  queda trabado en el panorama y suma en todo informe de operaciones en curso—.
- **Por qué aviso y no clave de idempotencia, que es lo que se hizo en la
  factura:** en la factura el duplicado cuesta un consecutivo de la DIAN, que
  solo se devuelve con nota crédito, así que ahí hay que IMPEDIRLO. Acá cuesta un
  expediente que se puede cerrar, y el daño es que nadie se dé cuenta.

### 51. El mismo NIT en dos clientes distintos — GRAVE

- **Dónde:** `routes/clients.js`, `POST /` contra `clients.tax_id` (sin UNIQUE).
- **Qué falla:** el comercial no encuentra al cliente buscando por nombre
  —está escrito «S.A.S.» y él busca «SAS»— y lo crea de nuevo. A partir de ahí
  hay dos expedientes, dos carteras y dos historiales del mismo contribuyente,
  y el KYC se hace sobre uno de los dos. El doble clic deja dos clientes
  idénticos en nombre, NIT y correo.
- **Lo que SÍ se defiende, y es el contraste:** `legal_entities` tiene
  `UNIQUE(legal_name, country_code)` y la segunda inserción se rechaza; el
  código del documento de gestión es único. El maestro de clientes, que es el
  que más se teclea, es el que no lo tiene.
- **Recomendación:** índice único sobre `tax_id` cuando no es nulo, y en la
  pantalla, búsqueda por NIT antes de dejar crear. Antes de ponerlo hay que
  limpiar los duplicados que ya existan, y de ahí que se anote en lugar de
  repararse.
- **CERRADO (2026-12-08, GOS-63), con una diferencia técnica frente a la
  recomendación.** El índice único sobre `tax_id` NO habría servido, y por la
  misma razón por la que el defecto existe: el mismo dato se escribe de formas
  distintas. `890480181-1`, `890.480.181-1`, `8904801811` y `890480181 - 1` son
  el mismo contribuyente, y un índice sobre el texto las deja pasar todas. La
  comparación va sobre una forma canónica —solo los dígitos— en una columna
  aparte, `tax_id_norm`, y el texto tecleado se conserva porque es lo que
  aparece en los documentos.
  - El índice es **parcial**: solo donde hay NIT y el registro no está marcado
    como `DUPLICATE`. Un comprador del exterior puede no tener identificador
    tributario, y dos nulos no son un duplicado; un registro ya resuelto a
    favor de otro tiene que liberar su NIT para el canónico.
  - **El arranque no se puede tumbar**, que era el motivo de anotarlo en vez de
    repararlo. La creación del índice va en un `try`: si la base trae
    duplicados, el índice no se crea, el sistema arranca igual y el aviso nombra
    los NITs y los ids. La validación de aplicación funciona de todos modos y no
    depende del índice. `GET /clients/nit-duplicados` los lista para resolverlos
    con la acción `DUPLICATE` que este módulo ya tenía.
  - **También al editar**, que era la puerta de atrás: se crea el cliente sin
    NIT —el alta lo permite— y después se le pone el NIT de otro.
  - **El dígito de verificación** se calcula y **avisa, no bloquea**. El
    algoritmo se comprobó contra el ejemplo publicado de la DIAN y cinco NITs de
    entidades públicas. No bloquea porque el sistema registra compradores del
    exterior, cuyo identificador no es un NIT: bloquear dejaría sin poder
    registrar a un comprador de Medio Oriente, que es el negocio que esto hace.
  - **Hallazgo colateral:** declaré `GET /clients/nit-duplicados` después de
    `GET /clients/:id` y Express la resolvió como «el cliente cuyo id es
    nit-duplicados»: la ruta existía, estaba probada y era **inalcanzable**. Lo
    vi porque su prueba falló con 404. Es una clase entera —las rutas de dos
    segmentos se salvan por casualidad y las de uno mueren— y queda
    `tests/rutas-tapadas.test.js` barriendo todos los archivos de rutas.

### 52. El último que guarda gana, sin versión y sin auditoría — GRAVE

- **Dónde:** `routes/clients.js`, `PUT /:id`.
- **Qué falla:** dos comerciales abren la ficha del mismo cliente con la
  pantalla cargada desde antes. El `COALESCE` por campo salva lo que el segundo
  no tocó —eso está bien pensado— pero lo que **ambos** tocaron se queda con el
  valor del segundo y el primero no se entera. La petición no lleva versión ni
  fecha de lectura, así que el servidor no puede distinguir «quiero cambiarlo a
  esto» de «no sabía que ya había cambiado». Y **`PUT /clients/:id` no escribe
  una sola línea de auditoría**, así que el cambio pisado no deja rastro ni
  para reconstruirlo después.
- **Lo que SÍ se defiende, y es el patrón a imitar:** el cierre de operación,
  el pesaje del tiquete y la anulación resuelven la concurrencia **por estado**:
  el segundo encuentra `ALREADY_CLOSED`, `TICKET_NOT_OPEN`, `ALREADY_ANNULLED`.
  Eso es robusto y no necesita versiones.
- **Estado: CERRADO (2026-12-07), las dos mitades que recomendaba.**
- **La bitácora:** `PUT /clients/:id` escribe `CLIENT_UPDATED` con quién, cuándo
  y qué campos cambiaron. Solo si algo cambió de verdad: una línea por cada
  guardado inútil convierte la bitácora en ruido y entonces nadie la lee.
- **La privacidad, que obligó a una decisión:** `audit_log` no está cifrada, y
  nombre, correo, teléfono, dirección y NIT sí se cifran en `clients`. Volcar los
  valores a la bitácora crearía una SEGUNDA COPIA EN CLARO de exactamente lo que
  se cifró, y el cifrado dejaría de servir. De los campos personales se registra
  qué cambió y no a qué; de los demás —país, idioma, activo, tipo— sí se guarda
  el valor, porque reconstruir «le cambiaron el país» no expone a nadie. La
  reconstrucción completa de un dato personal pisado no es posible, y es el
  precio correcto.
- **La versión optimista:** `updated_at` (columna nueva). Quien edita manda
  `expected_updated_at`; si no coincide, 409 con los campos en conflicto y no se
  pisa nada. Es **opcional** a propósito: exigirla rompería a todo formulario que
  hoy no la manda. Cuando el frontend la envíe, la protección se activa sola.

### 53. Se añade evidencia a una operación CERRADA, y sin rastro — GRAVE

- **Dónde:** `services/operationSpine.js`, `provideEvidence` (no mira
  `op.status`) y `link` (tampoco).
- **Qué falla:** se cierra el expediente y al día siguiente llega el
  certificado que faltaba; quien lo recibe lo carga «para que quede completo».
  El expediente cerrado cambia de contenido y la bitácora sigue diciendo que el
  último movimiento fue el cierre. Lo mismo con `link`: se vincula una factura
  nueva a una operación cerrada (defecto 54, MENOR).
- **Estado: CERRADO A MEDIAS, A PROPÓSITO (2026-12-07).** De las dos salidas se
  tomó la segunda: la evidencia posterior al cierre se registra y queda marcada
  con su propia clase de evento, `EVIDENCIA_TRAS_CIERRE`, y quien la aporta
  recibe el aviso. **Bloquear no se decidió**: detendría un caso legítimo que hoy
  funciona —el certificado que llega al día siguiente— y el margen ya liquidado
  es asunto del negocio. Queda en `docs/COLA_DE_TRABAJO.md`.
- **Hallazgo colateral, y mayor:** al leer el estado de la operación el detector
  de fugas marcó la consulta nueva sin filtro de organización. Yendo a ponerle el
  filtro se vio que **`provideEvidence` no comprobaba el alcance en ningún
  momento**: con el número de una operación ajena se le podía aportar evidencia y
  desbloquear su avance. `link`, treinta líneas más abajo y menos grave, sí lo
  comprobaba. Cerrado, con la comprobación ANTES de buscar la evidencia para que
  las respuestas no cuenten qué etapas tiene una operación ajena.
- **Qué debería pasar:** o se bloquea —el cierre es el cierre— o se permite
  dejando línea en la bitácora del expediente con quién y cuándo. Lo que no
  puede es cambiar en silencio: el margen de esa operación ya se liquidó contra
  el contenido anterior.
- **Recomendación:** permitirlo con línea de bitácora y marca de «aportado
  después del cierre». Bloquear sin más obliga a reabrir el expediente para
  archivar un papel que llegó tarde, y eso lleva a no archivarlo.
- **CERRADO DEL TODO (2026-12-08, GOS-97), y mi recomendación de arriba quedó
  derogada.** El dueño, respuesta 16: «no debe permitirse agregar información o
  borrar después de cerrado; solo un superusuario podrá hacerlo». Aportar
  evidencia o vincular una pieza a un expediente CERRADO devuelve 409
  `EXPEDIENTE_CERRADO`, y no escribe ni la fila ni una línea de bitácora: un
  intento rechazado no es un hecho del expediente. Un superusuario sí puede, y
  entonces la marca sigue intacta —`EVIDENCIA_TRAS_CIERRE`,
  `VINCULO_TRAS_CIERRE`— con su nombre en el detalle.
  Su salida es mejor que mi recomendación por una razón concreta: mi objeción
  era que bloquear pierde el papel tardío, y con la puerta del superusuario el
  papel no se pierde. La diferencia no es si se archiva, es **quién responde**
  de haberlo archivado después del cierre.
  El rol se lee de la base y no se recibe por parámetro, al contrario que en
  `cashDocuments` o `meatExport`: ésta es la única llave que abre un expediente
  cerrado, y una llave que se abre pasando el texto "SUPER_ADMIN" la puede
  abrir cualquier llamador interno sin pasar por ninguna autenticación. Se
  exige además `active = 1`, con prueba: un superusuario dado de baja no es la
  llave de todos los expedientes cerrados del sistema.

### 55. La huella del documento no se recalcula ni hay forma de verificarla — GRAVE

- **Dónde:** `services/einvoicing.js`, `payloadHash` y `GET /einvoicing/:id`.
- **Qué falla:** `payload_hash` existe para poder demostrar que lo guardado es
  lo que se envió a la DIAN. Solo se calcula al crear. Si el contenido cambia
  —por SQL, por una corrección manual, por un endpoint futuro— la huella sigue
  siendo la del contenido viejo y **ningún endpoint la compara con el
  contenido**, así que el mecanismo de integridad no detecta nada.
- **Estado: CERRADO (2026-12-07), y era PEOR de lo descrito.** Al escribir la
  comparación salió que la huella **no era reproducible**: se resumían las
  líneas CALCULADAS al crear, y verificar exige resumir las filas GUARDADAS, que
  traen además `id` y `document_id`. Un documento intacto daba «alterado». Lo
  encontró la primera prueba escrita —la del documento sin tocar—, no la del
  documento alterado.
- **Lo que se hizo:** la huella resume una proyección canónica —campos fijos, en
  orden fijo, números normalizados, líneas ordenadas por secuencia— que da lo
  mismo si vienen del cálculo o de la base. `GET /einvoicing/:id` devuelve
  `integridad` en cada consulta, con cuatro estados: CUADRA, ALTERADO,
  SIN_HUELLA (no hay nada que comparar) y NO_VERIFICABLE (huella de la versión
  anterior). Los dos últimos devuelven `cuadra: null` y no `false`: confundir
  «no sé» con «está mal» acusaría a documentos que nadie tocó, y un mecanismo
  de integridad que acusa en falso se desactiva en una semana.

### 56. Un permiso de trabajo CERRADO se puede anular después — GRAVE

- **Dónde:** `routes/sst.js`, `POST /permits/:id/cancel`.
- **Qué falla:** `cancel` no mira el estado. Un permiso cerrado —el trabajo se
  hizo y se firmó la constancia— pasa a ANULADO, que es el estado de lo que
  nunca se ejecutó, y conserva su `closed_at`: queda anulado Y cerrado a la vez.
  El registro del trabajo realizado desaparece, y es el que se presenta en una
  investigación de accidente.
- **Lo que SÍ está bien:** el motivo es obligatorio, queda guardado y la acción
  entra en la bitácora de auditoría (ahora que la bitácora escribe, defecto 28).
- **Estado: CERRADO (2026-12-07).** `POST /permits/:id/cancel` devuelve 409
  PERMISO_CERRADO y el permiso conserva estado CERRADO y su `closed_at`. Un
  permiso ya anulado devuelve 409 YA_ANULADO y no sobreescribe el motivo
  original. El caso legítimo —anular un permiso ABIERTO cuyo trabajo no se
  hizo— sigue funcionando, con motivo obligatorio.
- **Nota sobre el código de estado:** la auditoría esperaba 400. Es 409: el
  documento existe y la petición es válida; lo que impide la acción es el estado
  en que está, que es lo que significa un conflicto y no una petición mal
  formada.

### 35. Un hallazgo se abre con la fecha de cierre ya vencida — MENOR

`services/entityCreate.js`, `createFinding`: `due_date: "2019-01-01"` entra y el
hallazgo nace ABIERTO y ya incumplido, contaminando todo indicador de
cumplimiento del plan de acción. **Debe AVISARSE:** una fecha pasada puede ser
legítima al cargar un hallazgo viejo.

**CERRADO (2026-12-07).** Avisa y no bloquea, como recomendaba. Bloquear
obligaría a inventar una fecha falsa al digitalizar una auditoría vieja, que es
peor que el defecto. El aviso nombra ese caso para que no se lea como un error
del sistema. La fecha se compara contra el día de la OPERACIÓN y no contra
`new Date()`: el servidor corre en UTC y la operación en UTC−5.

### 36. Una factura se emite con fecha futura sin aviso — MENOR

`services/einvoicing.js`: `issueDate: "2031-01-01"` se guarda. La DIAN lo
rechaza, pero el consecutivo ya se consumió. **Debe AVISARSE** —hay facturación
con fecha del último día del mes emitida el día anterior— y bloquearse más allá
de un margen de días.

**CERRADO (2026-12-07).** Avisa cerca y bloquea lejos. El margen es
`FE_DIAS_FUTURO_MAX`, con **uno** por omisión: es el único adelanto que esta
auditoría documenta como real. Un año no es un adelanto, es un dedo, y numerarlo
cuesta un consecutivo que solo se devuelve con nota crédito. El número es
decisión del negocio y está preguntado en `docs/COLA_DE_TRABAJO.md`.

### 41. Una merma del 120 % no cuesta nada, en silencio — MENOR

`services/agribusiness.js`: `loss > 0 && loss < 100` deja el costo de merma en
cero fuera de ese rango. No produce un infinito, que es lo que la primera pasada
comprobó y está bien; lo que falta es decir que la cifra no se aplicó.

**CERRADO antes de hoy, junto con el defecto 40, y el informe no lo decía.** Lo
descubrí yendo a repararlo (2026-12-08). Un porcentaje fuera de 0 a 99,99 se
rechaza con `PORCENTAJE_FUERA_DE_RANGO` y uno ilegible con
`PORCENTAJE_ILEGIBLE`, así que ya no hay forma de guardar un 120 % como si se
hubiera aplicado. El rango no se cambió —las dos fórmulas dividen por
(100 − p)—: lo que se cambió fue el camino de salida, que devolvía el valor sin
aplicar nada.

Se anota porque es el segundo defecto que encuentro cerrado y marcado como
abierto en el mismo día (el otro es el 43). Un informe que da por abiertos
defectos ya cerrados cuesta el tiempo de ir a mirar, y la próxima vez puede
costar que alguien «arregle» encima de lo que ya funciona.

### 42. Un anticipo del 100 % del flete pasa sin aviso — MENOR

`services/entityCreate.js`, `createAdvance`: legítimo en un caso excepcional,
impagable como norma, porque si se anticipa todo no queda saldo contra el que
descontar una novedad de entrega. **Debe AVISARSE.**

**CERRADO (2026-12-08, GOS-99).** Avisa y no bloquea, como pedía: la auditoría
dice «excepcional», no «prohibido», y bloquear frenaría un camión por una regla
que nadie fijó. El aviso dice QUÉ CUESTA —«no queda saldo contra el que
descontar una novedad: ni faltantes, ni averías, ni demoras»— y no solo que es
el 100 %, que es un dato que quien lo capturó ya sabe.

**Salta en el cero exacto y no en un umbral.** El daño también lo tiene un
anticipo del 99 %, y avisar desde el 90 o el 95 sería más útil. Pero cuánto
saldo hace falta depende de cuánto vale una novedad típica, que es un dato del
negocio: preguntado en `docs/PREGUNTAS_ABIERTAS.md`, número 27. Lo que sí es un
hecho y no un juicio es que con el 100 % el saldo es CERO.

**Defecto de paso, encontrado por una prueba:** colgué el saldo del «hay algún
aviso», así que salía también cuando el único aviso era el del concepto, que no
tiene nada que ver con el saldo. Un dato que aparece junto a un aviso que no lo
explica es ruido. Ahora acompaña solo a su propio aviso.

### 43. El porcentaje de anticipo no cuadra con el valor — ESTABA CERRADO Y NO DECÍA

**CERRADO antes de hoy, y el documento no lo decía.** Lo descubrí yendo a
repararlo: `createAdvance` ya RECONCILIA el porcentaje con el valor —si llegan
los dos tienen que concordar con una centésima de punto de tolerancia, y si
llega uno solo se deriva el otro—, con el cálculo en enteros para que
333.333/1.000.000 no falle por representación.

Se anota acá porque un defecto cerrado que el informe sigue dando por abierto
cuesta el tiempo de ir a mirar, y la próxima vez puede costar que alguien lo
«arregle» de nuevo encima.

### 50. El mismo despacho se crea dos veces con la misma placa el mismo día — MENOR

`routes/control-tower.js`: los dos despachos se reportan al RNDC y uno de los
dos es un manifiesto que no existe. **Debe AVISARSE:** la misma placa puede
hacer dos viajes el mismo día.

**CERRADO (2026-12-07).** Avisa con el código del despacho anterior. Solo mira
despachos VIVOS: si el primer viaje ya está cerrado, el segundo no es un
duplicado, es el segundo viaje, y avisar ahí llenaría la pantalla en toda ruta de
dos vueltas.

**Hallazgo colateral:** la primera versión de la consulta buscaba la placa en
TODAS las organizaciones —`ct_dispatches` no tiene columna de organización—, así
que una empresa habría recibido el código de despacho de otra que usa el mismo
camión. Lo atrapó el detector de fugas. Ahora se acota por la organización de
quien crea, lo que además hace el aviso más exacto: un formulario enviado dos
veces lo envía la misma persona. Lo que SÍ se defiende, y quedó fijado: un
`dispatch_code` pegado del portapapeles que ya existe se rechaza con
`CODIGO_EN_USO`, así que nadie sobreescribe un despacho ajeno —aunque el alta
aceptando el código del cuerpo contradice su propia regla de que el consecutivo
lo genera el sistema—.

### 54. Se vincula una pieza nueva a una operación cerrada — MENOR

Lo mismo que el defecto 53, en `link`. Se anota aparte porque la decisión puede
ser distinta: vincular no cambia las cifras del expediente.

**CERRADO (2026-12-07).** Se registra con `VINCULO_TRAS_CIERRE` y el aviso vuelve
a quien vincula. Bloquear acá sería aún menos defendible que en la evidencia: la
factura de un servicio que llegó tarde pertenece a la operación aunque esté
cerrada, y no vincularla pierde el dato. Vincular dos veces lo mismo **no**
escribe una segunda línea: un doble clic no son dos hechos.

### 57. Aportar evidencia no entra en la bitácora del expediente — MENOR

`services/operationSpine.js`, `provideEvidence`: la bitácora del expediente
tiene APERTURA, AVANCE y CIERRE. Aportar evidencia —el acto por el que alguien
se hace responsable de un documento— no deja línea; queda en
`operation_evidence.provided_by`, que es un campo que se sobreescribe, no un
histórico. En la bitácora general sí queda, ahora que escribe; en la que mira
quien retoma el expediente, no.

**CERRADO (2026-12-07).** Deja línea `EVIDENCIA` con la etapa, la nota y quién.
La bitácora del expediente distingue ahora APERTURA, EVIDENCIA, AVANCE y CIERRE:
si las clases de evento se fundieran, la bitácora diría «pasó algo en esta etapa»
y no serviría para reconstruir el expediente, que es para lo que existe.

### 58. Un despacho abandonado no se distingue de uno activo — MENOR

`routes/control-tower.js`, `GET /dispatches`: quien abre un despacho y no sigue
deja una fila en el estado inicial, sin antigüedad ni alerta, contada igual que
los despachos vivos. El contraste está en el mismo repositorio:
`operationSpine.overview` calcula `days_open` y **ordena por él**, así que lo
abandonado sube solo. Eso es lo que debería hacer la torre de control.

**CERRADO (2026-12-07)** imitando ese patrón. El listado trae `dias_abierto`,
`dias_sin_movimiento` y `terminado`, y ordena lo quieto primero: **el orden es la
alerta**, no hace falta que nadie busque.

**No se define umbral de abandono.** «Cuántos días sin moverse es abandonado»
depende de la ruta —un viaje Barranquilla–Bogotá no es uno de ciudad— y es de la
operación. Decir cuántos días lleva quieto no decide nada.

**Un error propio en el camino:** escribí la lista de estados terminales a mano y
puse ENTREGADO. Está mal: ENTREGADO tiene transición a CUMPLIDO_REMESA, así que
un despacho entregado cuya remesa nunca se cumplió sí está trabado — y es justo el
caso que hay que ver, porque sin remesa cumplida no se le paga al transportador.
La lista se deriva ahora de la máquina de estados, lo que hace imposible esa
clase de error.

## Lo que el sistema SÍ defiende bien (pruebas de regresión)

Esto es la mitad del valor de la pasada: queda fijado para que no se pierda.

**En la báscula.** Un bruto por debajo de la tara se rechaza en los dos módulos
y **no deja el pesaje a medias**: el despacho sigue sin pesos y el tiquete
sigue ABIERTO, listo para volver a pesar. El neto es el mismo en los dos
sentidos de pesaje. El segundo cierre del mismo tiquete no pasa y el neto
guardado es el del primero. Anular dos veces avisa.

**En la numeración de la DIAN.** El doble clic en NUMERAR consume un solo
consecutivo. Una resolución no se registra dos veces. Dos rangos solapados del
mismo prefijo se bloquean nombrando la resolución con la que choca. Una
resolución que vence antes de empezar, o con el rango invertido, no se registra.

**En las máquinas de estados.** Una operación cerrada no avanza ni se vuelve a
cerrar. Una factura no salta de borrador a aceptada y una numerada no se vuelve
a numerar. Un permiso de trabajo cerrado no se vuelve a cerrar. Quien abre la
operación no la cierra.

**En la idempotencia que sí existe.** Vincular dos veces la misma pieza no
duplica el vínculo. La misma evidencia no se aporta dos veces.

**En la unicidad que sí existe.** `UNIQUE(legal_name, country_code)` en
entidades legales; código único en documentos de gestión y en despachos.

**En el trabajo a medias.** Una operación de varios pasos interrumpida se puede
retomar: cada paso es una petición completa en su propia transacción, así que
no hay estado intermedio del que no se pueda salir. Quien vuelva a entrar ve en
`readiness` qué falta por su nombre y en `overview` que está bloqueada y desde
cuándo. El costeo guarda cabecera y renglones en una transacción, así que no
quedan renglones huérfanos.

**En el motor de dinero.** `1.234,56` y `1234.56` son el mismo importe en pesos,
y `1,234.56` y `1.234,56` lo son en dólares; el caso ambiguo lo decide la
moneda, que es lo único que puede decidirlo; lo que no se puede leer se rechaza
con `MoneyError` y sale como 400 con su código, no como 500.

## Lo que no se pudo probar en esta pasada

- **Concurrencia real.** Igual que en la primera pasada: las pruebas corren en
  un proceso sobre una base en memoria. El defecto 52 se midió como «dos
  peticiones seguidas», que es el error humano —dos personas con la pantalla
  cargada desde antes— y no como una carrera de milisegundos. Las dos
  numeraciones simultáneas sobre la misma resolución siguen sin probarse, y es
  donde más importa.
- **La pantalla.** Varios de estos defectos tienen una mitad en el navegador:
  un botón que se deshabilita al primer clic elimina la mayoría de los
  duplicados antes de que lleguen al servidor. Eso no exime al servidor —un
  reenvío tras un error de red no pasa por el botón— pero cambia la prioridad.
- **El canal de aviso.** Media docena de defectos piden avisar en lugar de
  bloquear, y hoy **ninguna respuesta del sistema tiene campo de avisos**. Las
  pruebas que lo exigen están marcadas como omitidas; cuando exista el campo,
  se encienden.

---

**Nota sobre el estado del repositorio durante la segunda pasada.** El modelo
de accesos se estaba reescribiendo en paralelo —pasa a ser aditivo— y una
auditoría de seguridad trabajaba a la vez sobre `routes/access.js`,
`routes/auth.js` y `routes/operations-spine.js`. Al empezar, cinco pruebas de
accesos y una de temporización estaban en rojo por ese trabajo en curso; se
resolvieron solas mientras esta pasada estaba en marcha. No se tocó
`services/permissionAccess.js` ni `middleware/auth.js`, como se pidió. La única
edición en territorio compartido fue sustituir la copia local de `audit()` en
`routes/access.js` por la del andamiaje, que es parte de la reparación del
defecto 28 y no toca la lógica de accesos.

Los cuatro archivos de esta pasada pasan limpios por separado y en el suite
completo: **124 pruebas, 0 fallos, 18 omitidas**, todas ellas registrando un
defecto anotado de esta sección. En el suite completo —2 044 pruebas, 45
omitidas— quedan dos rojos **ajenos a esta pasada y en movimiento mientras se
escribía**:

- `tenant-isolation`, «la organización propia tiene todos los módulos»: espera
  38 módulos y el catálogo tiene 37, porque el modelo de autoridad nuevo está
  añadiendo uno. Es del trabajo en curso y se cierra con él.
- `quotes-journeys`, los recorridos aislados: fallan con `EADDRINUSE`, que es
  una colisión de puerto por tener dos sesiones corriendo `npm test` a la vez,
  no un defecto del sistema. Por separado el archivo pasa.

Dos pruebas de la PRIMERA pasada sí se ajustaron, y conviene saber por qué:
`func-sod` afirmaba «hay veintiún riesgos activos» y «tener todas las funciones
dispara los veintiún riesgos» con la cifra escrita a mano. El catálogo creció a
22 durante esta pasada. Ahora el número se deriva del catálogo activo, que es
lo que esas pruebas querían medir —que el motor carga todos los riesgos y que
no queda ninguna regla muerta—, y así un riesgo nuevo no las pone en rojo sin
señalar ningún defecto.

---

## GOS-113 · Revisión de las omisiones, medida una por una

El informe de arriba quedó desfasado: lo que la cola de trabajo nombraba como
pendiente —los duplicados por doble clic (48 a 51), las escrituras en estado
cerrado (53, 54, 56), los números ambiguos (44, 45, 47) y las fechas (34, 35,
36)— está **cerrado**, cada uno con su prueba.

La lista viva de defectos abiertos no es este documento: es
`tests/omisiones-con-motivo.test.js`, porque ahí una omisión que ya pasa hace
fallar la suite. Este documento explica; esa lista vigila.

### Lo que se midió el 2026-12-09

Las trece omisiones declaradas se corrieron **con el salto quitado**, las cuatro
a la vez:

| Omisión | Resultado |
|---|---|
| defectos 3, 15, 17, 18, 19 (coherencia) | siguen fallando, con razón |
| defectos 10, 11 (límites) | siguen fallando, con razón |
| defectos 8, 9 (matriz de roles) | siguen fallando, con razón |
| defectos 5, 6 (segregación) | siguen fallando, con razón |
| defecto 55 de la segunda pasada | **estaba de más**: la protección existía |
| defecto 48 de la segunda pasada | **estaba de más**: aspiración descartada |

Las once primeras son defectos abiertos de verdad. Las dos últimas se
levantaron, y una de ellas destapó un defecto real al encenderse: la huella de
integridad acusaba de ALTERADO a toda factura creada por el camino real.

### Lo que esto dice del método

Una omisión puede estar de más por dos motivos distintos, y conviene
distinguirlos:

- **la protección ya existe con otro nombre** (defecto 55): la prueba busca un
  campo que nunca existió. Se enciende apuntando al nombre real.
- **la aspiración se descartó con motivo** (defecto 48): la prueba exige un
  comportamiento que se midió y se decidió no implementar. Se reescribe para
  afirmar la decisión real, con sus dos mitades.

La segunda es la más traicionera: un salto que nombra un camino que nadie va a
tomar no se levanta nunca, y se queda ahí pareciendo deuda.

---

## GOS-115 · Defecto 3 cerrado, y la omisión que no podía levantarse nunca

El defecto 3 preguntaba si el registro principal de cada módulo se puede crear
por la API. Sus **nueve pruebas omitidas** buscaban la cadena literal
`INSERT INTO <tabla>` en `routes/`, y el código **no la contiene jamás**: las
nueve tablas se escriben con `insertar("<tabla>", …)` de
`services/entityCreate.js`, que interpola el nombre.

Así que la comprobación no podía dar positivo pase lo que pase, y la omisión
estaba condenada a quedarse puesta para siempre. Es la misma trampa que GOS-54
documentó para su gemela —la prueba que pasaba afirmando una falsedad— y quedó
la mitad sin arreglar: la que pasaba se invirtió, y estas nueve se dejaron
omitidas.

### Lo que miden ahora

Las nueve **crean** el registro por HTTP, con el cuerpo que cada ruta exige, y
comprueban que la fila quedó. Las nueve rutas existen y las nueve responden:
despacho, anticipo y novedad de la torre de control, resolución de la DIAN,
lote de animales, documento, auditoría y hallazgo de gestión, y costeo de agro.

Una prueba de cadenas no habría visto un 403 por permisos, ni un 400 por un
campo obligatorio nuevo, ni una ruta tapada por otra —que es un defecto que
este proyecto ya pagó dos veces—.

### Y una prueba vecina que medía el estado, no lo que afirma

«Esas tablas llegan vacías a un despliegue nuevo» contaba las filas **en el
momento de correr**, así que se puso roja en cuanto las nueve pruebas de arriba
empezaron a crear de verdad. El conteo se toma ahora **al cargar el archivo**
—después de la siembra y antes de cualquier prueba—, que es lo que la frase
afirma e inmune al orden.

---

## GOS-116 · Defectos 8 y 9: uno no era técnico, el otro medía una copia

### Defecto 8 · «un rol técnico debería poder ejecutar su paso»

**No era un defecto técnico, y lo medí antes de cambiar nada:**

```
sin conceder       → 403 «Permiso requerido: sst.APROBAR»
con SST_PERMISOS   → pasa la puerta
```

El eje aditivo ya permite conceder la aprobación técnica, sin tocar el valor
por omisión. Lo que falta no es código: es **a qué cargos se les concede**, y
eso es quién manda en la operación. Está en `docs/PREGUNTAS_ABIERTAS.md` (E5).

Las tres pruebas afirman ahora las **dos mitades** —por omisión no pasa, con la
función concedida sí—, que es lo que hace que una concesión no se rompa en
silencio: una prueba que solo comprobara el 403 se quedaría verde el día que la
concesión deje de surtir efecto.

### Defecto 9 · la prueba comparaba el código contra una copia a mano del código

La tabla de «lo que cada módulo exige» estaba escrita a mano y **se desfasó**:
decía que `/livestock` solo exige VER cuando `POST /livestock/fitness` exige
APROBAR, y que `/agro` solo exige VER cuando `POST /agro/costings` exige CREAR.

Con esa tabla vieja, la prueba habría seguido acusando a la función del
veterinario de no conceder nada mucho después de que empezara a conceder. **Un
detector que compara el código contra una copia del código mide lo
desactualizada que está la copia.**

El mapa se **deriva** de los enrutadores, contando las tres formas en que este
sistema declara un permiso de endpoint, y con una prueba que comprueba que la
derivación no está vacía —un mapa vacío haría pasar la de abajo siempre—.

### Lo que queda, nombrado

Con el mapa real quedan **tres** funciones cuya separación ninguna ruta aplica,
en un trinquete **por nombre** y no por número, para que no se pueda cambiar una
por otra:

| Función | Qué le falta |
|---|---|
| `AUDITORIA_CONSULTA` | falta la ruta que exporta la bitácora; el permiso existe |
| `AGRO_APRUEBA_PRECIO` | no hay paso de aprobar un costeo — decisión del dueño (E6) |
| `IMAGENES_CONSULTA` | `/images` no exige `admin-images.VER`: **ya decidido** por el dueño (respuesta 9), pendiente en la cola |

---

## GOS-117 · Defectos 5 y 6: uno real, el otro escondido por su propio arnés

### Defecto 5 · sumar o reemplazar no es lo mismo, y había uno solo — ARREGLADO

`PUT /access/users/:id/functions` **borra** las concesiones del usuario y
escribe las nuevas. La simulación de segregación evaluaba «lo que ya tiene» ∪
«lo que se le concede»: **un estado que nunca iba a existir.**

El efecto concreto: un contador que **registra** y pasa a **aprobar** —deja de
registrar— se rechazaba por «registra y aprueba», un conflicto que el conjunto
final no tiene.

Y lo que esto costaba de verdad no era la molestia: la única salida que el
error ofrecía era `accept_risk`, o sea **registrar un riesgo aceptado que no
existe**. El control enseñaba a saltárselo, que es como un control deja de
servir.

Ahora el llamador dice cuál de las dos cosas va a hacer: `addFunctionIds` suma
—el endpoint de simulación— y `replaceFunctionIds` reemplaza —el PUT—. Las
funciones del **cargo** entran en el conjunto final en los dos casos, porque el
PUT no las toca; sin eso se podría conceder por usuario la cara contraria a la
que el cargo ya da y el conflicto no se vería.

### Defecto 6 · ya estaba cerrado, y el arnés lo escondía

La omisión decía que la liberación del embarque «no mira quién cargó el
certificado». **La comprobación existe** —`selfReleaseCheck`, en la ruta, con el
usuario del token— y lo medí:

```
mismo usuario → 409 CERTIFICA_Y_LIBERA, nombrando el esquema y el lote
otro usuario  → pasa la segregación; se bloquea por requisitos si faltan
```

La prueba fallaba porque su arnés mandaba `schemeCode`, `certBodyCode` e
`issuedOn`, y el servicio lee `scheme`, `bodyCode` e `issuedAt`. **Nunca se creó
el certificado**, y sin certificado la segregación no tiene a quién comparar: el
409 que llegaba era por requisitos faltantes y la prueba lo leía como que el
control no existe.

Encima lo tapaba a propósito con `assert.ok([200, 400, 409].includes(status))`,
que acepta cualquier resultado. **Un arnés que acepta todo no mide nada**, y es
la quinta vez en esta sesión que el arnés resulta menos realista que el sistema.

---

## GOS-118 · Defecto 10 cerrado: un documento de venta no va en negativo

Una factura electrónica con `unit_price: -50000` se emitía con **200** y quedaba
un documento de venta con **total negativo**. Y una retención de 99.999.999
sobre una factura de 119.000 lo dejaba negativo por el otro camino.

### Por qué no es una regla de negocio que yo esté fijando

Lo prueba el propio sistema: existe el tipo **`NOTA_CREDITO`**, con referencia
obligatoria al documento que corrige y con el control de no exceder lo facturado
(defecto 40). Una factura en negativo es **una nota crédito escrita en el
formulario equivocado**: sin referencia, sin tope, y gastando un consecutivo de
factura de venta.

La retención es aritmética por el mismo razonamiento del defecto 40: se calcula
sobre una base que es **parte de esta factura**, así que no puede superarla.

### Una tercera puerta que la auditoría no nombró

Precio y descuento los **dos positivos**, con el descuento mayor que la línea:
la base sale negativa y el documento vuelve a tener un importe en negativo. Se
comprueba donde la resta ya está hecha.

### Los dos bordes, fijados a propósito

- **retención igual al total → entra**, y deja el documento en cero. Cero no es
  negativo, y una retención que se lleva todo el pago existe; bloquearla sería
  fijar una regla que nadie dijo.
- **retención normal → sigue restando**: 100.000 + 19 % − 2.500 = 116.500.

La comparación se hace **después** de la resta del motor de dinero y no entre los
dos números crudos: comparar con `>` volvería a meter coma flotante en la
decisión, que es el defecto que GOS-77 cerró en esa misma línea.

---

## GOS-119 · Defecto 11 cerrado, y dos puertas más del mismo tipo

### El defecto, y por qué apuntaba al sitio equivocado

La comparación de vigencia de una tarifa es de **texto**, y en JavaScript:

```
"tampoco" > "2027-12-31"   →  true
```

Así que una fecha mal escrita producía **`TARIFF_EXPIRED` sobre una tarifa
perfectamente vigente**. Eso es peor que no avisar: quien recibe el error busca
el problema en la tarifa, que es donde no está, y la salida obvia —renovarla—
no arregla nada.

### El lector de días, en un solo sitio

`services/entityCreate.js` ya tenía esta comprobación, escrita para la forma
`(body, campo)` de las nueve altas. Copiarla a la tarifa habría sido la **sexta
copia de una regla** en este repositorio: ya se pagaron cinco —siete copias de
la condición de vigencia, veintitrés del año del consecutivo, dos nombres del
filtro de alcance, dos del superusuario, y la huella del documento—.

El cuerpo se mudó a `utils/fechaLocal.leerDia`, que es donde vive la lógica de
fechas, y `fechaValida` se expresa **sobre** él, igual que `parseRate` sobre
`parseDecimal`.

### Dos puertas que la omisión no nombraba

- **El día que no existe.** `Date.parse("2026-02-31")` **no falla**: da el 3 de
  marzo. Comparar contra lo que se leyó es lo que distingue un día real de uno
  que el motor acomodó en silencio, y «31 de febrero» es exactamente lo que
  alguien teclea.
- **La salida anterior a la entrada.** Liquidaba con **200** y cero días de
  almacenaje: una estadía que sí existió se cobraba en cero, sin que nada lo
  señalara. No es una regla de negocio, es lo que significan las palabras.

Y de paso, el día de referencia pasó a ser el de la **operación** y no el del
servidor: con el reloj en UTC, toda liquidación hecha después de las 19:00 de
Bogotá se comparaba contra el día siguiente.

---

## GOS-120 · Defecto 17 cerrado: ocho módulos dejaron de ser ocho islas

### El defecto

El esquema de la columna vertebral le agregó `operation_id` a las tablas de cada
módulo **justamente para esto**, y los listados la **filtran**
—`GET /control-tower/dispatches?operation_id=…`—. Pero **ningún endpoint la
escribía**: `link` registraba la fila en `operation_links` y la columna de la
pieza se quedaba en nulo, así que el filtro no devolvía nunca nada.

El expediente encontraba la pieza y la pieza no encontraba el expediente: **media
relación**.

### El arreglo, y las dos cosas que la lista no nombraba

Vincular escribe la columna **en la misma transacción** que el vínculo. En dos
transacciones puede quedar el vínculo sin la columna —y el filtro sigue vacío— o
la columna sin el vínculo, que es peor: la pieza diría pertenecer a un
expediente que no la lista.

Y al escribirlo salieron dos puertas más:

- **vincular no comprobaba que la pieza existiera.** Quedaba un vínculo a un
  identificador inventado y el expediente lo listaba como si fuera un documento.
- **una pieza ya vinculada a otra operación se habría movido de expediente en
  silencio**, y el anterior se quedaría citando algo que ya no es suyo.

### La lista de tablas se deriva del esquema

`entity` llega en el **cuerpo de la petición**, así que interpolarlo en un SQL
sin lista sería inyección directa. Se busca en una lista derivada de
`sqlite_master` + `PRAGMA table_info`: si el nombre no está, no hay consulta. Y
derivarla en vez de escribirla a mano hace que una tabla nueva con la columna
entre sola.

---

## GOS-121 · La lista de defectos abiertos quedó en CERO

Las dos últimas omisiones, y con ellas las dieciocho que llegó a haber.

### Defecto 19 · las dos convenciones del cuerpo, aceptadas las dos

El **mismo concepto** con el mismo valor se aceptaba en un módulo y se
rechazaba en el otro: `{ tariffId, quantityT }` en `/tariffs` devolvía
`TARIFF_REQUIRED` —como si no se hubiera mandado la tarifa— y
`{ tareKg, grossKg }` en `/control-tower` funcionaba.

Y el error **no decía que el problema fuera el nombre**: decía que faltaba el
campo. Media hora buscando en el sitio equivocado, cada vez.

**Por qué se aceptan las dos y no se eligió una:** elegir una y migrar la otra
mitad es la decisión «limpia», y es la que daña lo que funciona — rompería a
todo cliente de la convención abandonada, la aplicación de GLV incluida, que
llama a los dos grupos.

Solo el **primer nivel**, a propósito: varios módulos guardan un campo del
cuerpo tal cual como JSON, y meter alias dentro ensuciaría lo guardado con
claves que nadie mandó.

### Defecto 18 · ya estaba cerrado, y el nombre de la ruta lo escondía

La omisión medía `POST /agro/costing` —**singular**—, que es la vista previa:
calcula y no guarda, igual que `/einvoicing/preview`. El que guarda es
`POST /agro/costings` —**plural**—, devuelve identificador y consecutivo
`COST-AAAA-NNNNN`, y `GET /agro/costings` lo lista.

El defecto era **una letra** en el nombre de la ruta.

### Las cuatro formas en que se cerraron las dieciocho

Ninguna se levantó bajando el estándar, y la distinción es lo que vale la pena
conservar:

| Forma | Defectos |
|---|---|
| **Era un defecto real** y se arregló | 5, 10, 11, 17, 19 |
| **La protección existía con otro nombre** y la prueba buscaba un campo inexistente | 55 (2.ª pasada) — al encenderla destapó un defecto de verdad |
| **El arnés era irreal** y lo escondía | 6 (nombres de campo), 18 (ruta en singular) |
| **Era una aspiración descartada** con motivo | 48 (2.ª pasada) |

### Lo que esto cambia de aquí en adelante

Con la lista vacía, **cualquier** `skip: "defecto …"` que alguien agregue hace
fallar la suite. Es el estado más estricto que ese archivo puede tener: una
omisión nueva tiene que declararse y explicarse, que es justo lo que no pasó con
las dieciocho anteriores.
