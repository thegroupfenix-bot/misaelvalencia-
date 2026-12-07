# Auditoría de funcionalidad — 2026-12-07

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
- **Estado:** anotado sin reparar: qué campos son obligatorios en un fletamento
  es una decisión comercial.

### 14. Una nota crédito puede corregir por más de lo facturado — GRAVE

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
- **Estado:** anotado sin reparar: exige decidir cuál de los dos pesos manda.
  Lo que SÍ funciona bien y quedó cubierto: el neto no cambia con el orden del
  pesaje, un bruto por debajo de la tara se rechaza y no se guarda, y el neto
  fuera de la tolerancia de la orden de cargue queda marcado.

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

### 17. Las columnas `operation_id` que unen cada módulo con la operación no las escribe nadie — GRAVE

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

### 18. El costeo de agro se calcula y se descarta — GRAVE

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
