# Cola de trabajo de GOS

Este documento existe para una regla concreta del propietario del sistema:

> *"Mejorar, no dañar lo que funciona. Mejorarlo, agregar en tareas, no cambiar
> el orden ya establecido. Agregar a cola y dejar informe para ejecutar al
> llegar a su momento."*

Por lo tanto: **nada de lo que entra aquí se adelanta.** Una tarea nueva se
anota al final con su informe de ejecución completo, y se ejecuta cuando le
llega el turno. El orden solo lo cambia el propietario.

Cada tarea lleva un informe suficiente para que quien la ejecute —otra sesión,
otro desarrollador, GPT— no tenga que reconstruir el contexto desde cero.

---

## ESTADO AL 2026-12-13 · lo que ya NO hay que hacer

Esta sección se escribe para que nadie —ni yo en el próximo ciclo— vuelva a
empezar por trabajo terminado. Cada punto está MEDIDO, no supuesto.

**Las cinco deudas estructurales están en CERO.** Endpoints sin pantalla,
servicios sin camino HTTP, módulos sin pantalla, módulos sin cobertura y tablas
que nadie escribe: las cinco listas quedaron vacías. Todo endpoint que escribe
tiene pantalla o es una exención declarada con su motivo (páginas públicas y la
restauración de respaldo).

**Los dieciséis defectos de la auditoría de funcionalidad están cerrados** — los
de doble clic (48-51), escritura en estado cerrado (53, 54, 56), números
ambiguos (44, 45, 47), fechas (34, 35, 36), y 52, 55, 57, 58. Verificados uno
por uno contra `docs/AUDITORIA_FUNCIONALIDAD.md`.

**El documento soporte en adquisiciones a no obligados a facturar YA ESTÁ
construido**: seis tablas propias —documentos, líneas, eventos, adjuntos,
consecutivos y reglas por jurisdicción—, servicio, rutas y pantalla. Y
`doc_issuances` existe, contra lo que este documento decía antes.

**La tarea 8 (admisibilidad MENA) quedó SUPERADA, y el modelo que proponía era
un duplicado.** La propuesta de crear `market_admissibility` habría dejado dos
nociones de «este destino está abierto» viviendo en paralelo: ya existían
`health_requirements` —origen, destino, especie, clase, obligatoriedad, días de
antelación, vigencia, quién emite, base legal— y `health_requirement_routes`, la
pareja origen-destino-especie CON quién la confirmó y cuándo. Lo que faltaba de
verdad se cerró entre GOS-352 y GOS-358:

- la cotización no consultaba la habilitación: se podía cotizar a un destino que
  una persona había cerrado a propósito (GOS-352);
- la habilitación no podía caducar (GOS-353);
- el bloqueo se esquivaba escribiendo el país distinto, «SDN» por «SD»
  (GOS-354), y entraron los once miembros de la Liga Árabe que faltaban,
  Argelia incluida;
- confirmar una ruta o cargarle requisitos no validaba el país (GOS-356);
- no había forma de agregar un país desde la aplicación (GOS-357);
- la pantalla pedía texto libre donde el servidor ya exigía catálogo, enseñaba
  un código de especie inválido y no tenía campo para la vigencia (GOS-358).

**Lo que NO se hizo, con su motivo.** No se validó el país en
`legal_entities.country_code` ni en el país de un proveedor logístico: una
sociedad puede estar constituida en cualquier jurisdicción y un transportador
puede ser de cualquier país, así que validar contra un catálogo PARCIAL
convertiría «país que todavía no cargamos» en «país inválido». La validación se
queda donde un código equivocado ANULA UN BLOQUEO DE SEGURIDAD.

**Una medición CERRADA, que no hace falta repetir.** De 603 funciones de
servicio, 14 escriben dos o más veces sin envolver en `db.transaction`. Se
revisaron LAS CATORCE, una por una, y el resultado es CERO defectos reales:

- **3 son excluyentes**: `reserveNumber` (dos UPDATE en las ramas de un
  ternario), `proponer` (un `if/else` por tipo de catálogo) y `guardarRegla`
  (un `if (ya) { UPDATE; return }` seguido del INSERT). Solo una corre por
  llamada.
- **2 son DELIBERADAS**, con el motivo en el código: conservar el acta de
  recepción aunque falle la novedad —borrarla sería peor, la mercancía llegó— y
  el rechazo de caja menor, que YA está envuelto.
- **Las demás son pares «escritura + AVISO»** (`sig_requests` +
  `authority_notices`, y equivalentes). Ahí la transacción sería un ERROR:
  desharía una firma legítima porque no se pudo notificar. El aviso que no sale
  es una notificación degradada, no un registro corrupto.

CONCLUSIÓN PARA LA MIGRACIÓN AL SERVIDOR PROPIO: las secuencias genuinamente
acopladas de este repositorio ya están en transacción. Y la conclusión sobre el
INSTRUMENTO: contar escrituras por texto es mal predictor —3 de 14 eran ramas que
nunca corren juntas—, así que un trinquete estático aquí marcaría falsos
positivos y se desactivaría en una semana. Por eso no se construyó.

---

## Orden establecido

| # | Tarea | Estado | Razón de su posición |
|---|-------|--------|----------------------|
| 1 | Precisión monetaria: las columnas de dinero en `REAL` | **Medida y en gran parte cerrada (GOS-338)** | El número «89» era de un barrido ancho. Medido bien: **41** columnas son dinero sin discusión, y el riesgo resultó estar casi todo cerrado — la contabilidad ya usa `INTEGER` con `BigInt`, y la factura, la retención y el certificado suman con el motor de dinero entero. **Ninguna suma de dinero del backend esquiva ese motor.** El único sitio que hacía aritmética de dinero fuera de él era `UPDATE cj_funds SET balance = balance ± ?`, coma flotante dentro de SQLite, y ya está en unidades menores enteras. Lo que queda son columnas que solo ALMACENAN decimales, con el cálculo entero: migrar cada una es trabajo sin defecto detrás, así que se hace cuando su módulo se toque, no en una migración de 41 columnas que arriesga lo que funciona. |
| 2 | `organization_id` en las tablas operativas | **Medida y cerrada en lo técnico (GOS-482/485, 2026-12-18)** | Remedido contra la base: de 300 tablas, **85 llevan la columna y las 85 están registradas como acotadas** —ninguna registrada sin columna—. De las 215 sin columna, **78 son hijas de una acotada** con llave NOT NULL al padre, así que su empresa la da el padre SIEMPRE y darles columna propia sería escribir dos veces el mismo hecho. Las 137 restantes son catálogos del grupo (`country_catalog`, `product_catalog`, `entity_types`, `pc_*`), tablas de infraestructura (`login_attempts`, `rate_limit_hits`, secuencias) y **el grupo del cliente**, que no lleva columna A PROPÓSITO: el maestro de clientes es del grupo y lo que cada empresa hizo con ese cliente sí va acotado — está escrito encima de la tabla en `db/database.js` y preguntado como **P69**. Y desde GOS-482 **las 85 tienen prueba de CONDUCTA**, no solo la detectora que comprueba que la columna exista: las dos fugas reales de esta corrida tenían la columna llena y ninguna lectura la filtraba. Lo que queda de esta tarea es la decisión de P69, que es del negocio. |
| 3 | Informes ejecutivos: gráficos, tablas dinámicas, exportación a PDF | **CERRADA (GOS-487/488/489, 2026-12-18)** | **Gráficos:** el valor por bodega en barras y la tendencia por mes en líneas, una por moneda. **Tablas dinámicas:** cada gráfico tiene su vista de tabla. **Exportación a PDF:** el informe ejecutivo se descarga con las cifras, las dos gráficas, la empresa, quién lo generó y cuándo, siguiendo la identidad de los documentos de la casa. Reusa `@react-pdf/renderer`, que ya era dependencia, y se carga SOLO al pulsar el botón para no engordar el paquete de todos. Las reglas que quedaron fijadas y valen para todo informe futuro: **nunca mezclar monedas en un mismo eje**; **nunca sumar la proforma con su factura**, que son el mismo embarque en dos momentos; los meses salen de la **fecha del negocio**, no de `created_at`, que es UTC; los colores de serie **salen del validador**; y **una cifra que no tiene una sola moneda se muestra sin símbolo**, con la advertencia al lado. Lo que NO se hizo, y es del dueño: qué MÁS debería decir el informe —si lleva firma, si lleva comparativo contra presupuesto—. Hoy exporta exactamente lo que está en pantalla, que no inventa nada. |
| 4 | Control de mermas | **Construido; bloqueado en la tolerancia (remedido 2026-12-18, GOS-486)** | La merma YA está: se calcula y se le reporta al cliente por etapa (`merma_descargue_pct`, `merma_despacho_pct`, `merma_total_pct`), tiene regla de signo en el puerto —un ajuste por merma resta, y eso es a propósito—, encarece la tonelada vendible en agro («lo que se pierde lo pagan las que quedan») y el control de torre distingue la carga CONTADA, que **no** tiene tolerancia: 680 sacos despachados son 680 entregados (GOS-59). Lo único que falta es **la tolerancia a granel**: cuál es, si cambia por producto o por cliente, de dónde sale —contrato o norma, que son dos construcciones distintas— y qué pasa al pasarse. Hoy entra a mano por `tolerance_pct` en cada acta, y está bien que así sea mientras no haya respuesta: un aviso que sale en cada acta de granel se aprende a ignorar. Es **P70**, y estuvo archivada por error bajo «preguntas ya contestadas» — el código la seguía citando como pendiente y el dueño nunca la vio en la lista abierta. |
| 5 | Contratos de commodities | **Construida la parte que no dependía de nadie (GOS-493/494, 2026-12-18)** | **El contrato no se activa sin que el abogado lo revise.** Nacía «Activo» de una sola línea: quedaba vinculante en el instante en que alguien lo creaba, sin que nadie lo leyera. Y si se le ajusta algo después de revisado, **la revisión se vence** —aprueba unas condiciones, no un número de documento—. Es GOS-493, y sale de la respuesta del dueño: «siempre el abogado deberá revisar el contrato siempre deberá hacerlo, hay detalles que se ajustan». **Y el saldo: cuánto queda por despachar.** El contrato existía como documento y nada decía cuántas de esas cabezas ya salieron — la cifra que decide si hay que salir a comprar vivía en la cabeza de alguien. Una entrega sola no es un caso aparte: es un contrato con un embarque, así que hay **un solo mecanismo**. Lo anulado no cuenta y anular exige motivo. **Lo que NO se construyó, y es a propósito: la tolerancia de cantidad.** El dueño dijo que «no siempre son las mismas condiciones», así que es un término de cada contrato y no un ajuste del sistema; y lo que el sistema deba HACER cuando un embarque se pasa —bloquear, avisar o abrir novedad— es lo único que su respuesta dejó abierto (**P72**). Construirla ahora sería decidir esa conducta por él. Mientras tanto **se avisa del exceso y no se bloquea**, igual que con la credencial vencida y el halal. |
| 6 | Costeo de desembarque | **CERRADA (GOS-491, 2026-12-18)** | Hasta ahora la etapa COSTOS avanzaba cuando alguien marcaba la evidencia: una casilla, no un costeo. Ahora hay un costeo por operación, **agnóstico de moneda y de país**, con su costo por unidad. **Tabla nueva y no extensión de `agro_costings`**, porque esa lleva el país y las monedas en los nombres de sus columnas (`fob_usd_t`, `trm`, `tariff_pct`, `total_cost_cop_t`) y conectarla a las ocho etapas le aplicaría tributos colombianos a una exportación desde Brasil. **Y no es escribir la regla dos veces:** la secuencia tributaria se queda donde está, en `agribusiness`; los tributos entran como UNA LÍNEA MÁS, de categoría TRIBUTO, calculados por quien sepa de esa jurisdicción. El contenedor no sabe de aranceles y no tiene por qué. **Las cuatro reglas que hace cumplir:** la plata en unidades menores con su moneda al lado —nada de `_usd_t`—; una línea en otra moneda exige **tasa, fuente y fecha**, y el total suma lo convertido, nunca los importes originales; **el incotérmino avisa del doble conteo** —a un CIF no se le suman flete ni seguro, y avisa sin bloquear, porque a veces hay un flete interno además del internacional—; y todo acotado por empresa, que un costeo es la estructura de costo con la que se compite. **Lo que NO decide, y es del dueño:** si una línea se le cobra al cliente o la absorbe GLV. |
| 7 | Transporte marítimo de animales vivos | **Las dos mitades existen; falta el cruce (remedido GOS-490)** | **El lado del buque está:** `vessels`, `vessel_voyages`, `charter_parties`, `charter_fixtures`, `charter_alerts`, `charter_audit`. **El lado del ganado está:** `animal_species`, `animal_lots`, `animal_individuals`, `animal_events`, `lot_certificates`, `livestock_vehicles`. **REMEDIDO EL 2026-12-20 (GOS-512): esta nota describía un hueco que en buena parte YA ESTABA LLENO.** `journey_welfare_log` existe con `mortality`, `water_given`, `feed_given`, `animals_down`, `temperature_c` y `humidity_pct`, y `animal_events` la referencia con llave foránea; y `reg_journey_limits` tiene SEIS filas sembradas con su citación del Reglamento (CE) 1/2005. Quien leyera la nota iba a construir de nuevo lo que ya estaba. **Lo que el remedido sí confirma, y es más fino:** las seis filas son límites de transporte TERRESTRE —horas de tramo, descanso, intervalo de agua—, no marítimos, y las seis están marcadas «sin verificar»; **`animal_lots` no enlaza a ningún viaje** —tiene `operation_id` pero ni `voyage_id` ni `vessel_id`, así que con varios viajes por operación no se sabe qué lote fue en qué buque—; **la densidad por cabeza SÍ EXISTE para transporte TERRESTRE y falta para el MARÍTIMO** —`reg_density_rules` tiene 10 filas con su citación y su bandera `verified`, resueltas por `densityRule({speciesFamily, weightKg, scope, mode})`, y las diez son `TERRESTRE` y están «sin verificar»; mi primera versión de esta corrección decía que no existía en ninguna parte, y era falso: lo busqué como columna de las tablas que ya tenía abiertas y nunca como tabla propia. El hueco de la tarea 7 es real porque es marítimo, no porque no haya nada; y `journey_welfare_log` tampoco enlaza a un viaje, con vocabulario (`stop_kind`, `location`) de paradas en carretera. **Y antes de enlazar hay que decidir a QUÉ se enlaza:** existen TRES tablas de viaje —`logistics_voyages`, `vessel_voyages` y los fletamentos de `charter_fixtures`—, y cuál es la canónica es la misma redundancia de la P62 sobre cuál tabla es «la operación». Elegir a ojo sembraría el problema más hondo, así que va preguntado como **P77**. Eso es exactamente lo que falta, y se parte en dos: **el vínculo y el registro de a bordo son estructura** —se construyen sin preguntar—; **los umbrales son norma** y NO se inventan. La densidad máxima por cabeza, las raciones de agua y alimento y la mortalidad que obliga a reportar cambian por destino y por bandera del buque, y un número inventado acá es un embarque rechazado o un animal muerto. Mismo reparto que el halal (P67): estructura ahora, dato del dueño. **Por qué importa la plata y no solo el bienestar:** el comprador paga lo que llega vivo, y la mortalidad a bordo es lo que decide si el viaje ganó o perdió. |

### Fuera de la cola, ya ejecutado como corrección

El módulo de exportación de carnes (GOS-21, HÉRCULES) **no entró en cola**:
corrigió el catálogo de ganado en pie, que estaba mal, y cargó el alcance real
de producto que el propietario definió. Una corrección se arregla, no se
encola. Queda documentado en `docs/ESTADO_Y_ENTORNO.md`, sección 7.

---

## Tarea 8 — Expansión de destinos MENA y resto del mundo

### Por qué existe esta tarea

Instrucción del propietario (2026-12-07):

> *"Exportamos a la zona MENA, a todo el mundo donde haya admisibilidad del
> país desde donde armamos la exportación desde Sudamérica. Por lo tanto es
> importante que manejemos países árabes, China, Rusia a futuro, India, Asia,
> Europa, pero el fuerte es algunos países árabes y todos los árabes. Orígenes
> ya los tienes en el sistema."*

Dos cosas de esa frase definen el alcance, y conviene no perderlas:

1. **"donde haya admisibilidad del país desde donde armamos la exportación"** —
   el destino no se habilita solo. Se habilita la **pareja origen-destino**.
   Colombia puede estar habilitada para bovino en pie a Egipto y no a Arabia
   Saudita; Brasil puede estarlo a los dos. El modelo de datos tiene que
   representar la pareja, no una lista plana de destinos.
2. **"el fuerte es algunos países árabes y todos los árabes"** — la Liga Árabe
   completa es el objetivo, con prioridad en los que ya se operan.

### REMEDIDO EL 2026-12-18 · GOS-484 · esta tarea está casi toda hecha

**Léase esto antes que lo de abajo, que quedó viejo en cuatro datos.** Lo
remedí contra el código y la base, no contra esta nota, y el resultado cambia
qué queda por hacer. La nota original se conserva íntegra después, porque
explica POR QUÉ existe la tarea y eso sigue valiendo.

**1 · El catálogo ya no tiene 50 países: tiene 61.** Y `country_catalog` **no
tiene columna de moneda** —son `code, name, name_es, region, subregion,
latitude, longitude, active`—, así que la línea «cargar los 32 países con
región, subregión y moneda» pide algo que el esquema no tiene.

**2 · Todo lo que el dueño pidió por su nombre YA ESTÁ CARGADO.** Él contestó
la pregunta así: «podrías trabajar los que hoy exigen toda la zona mena,
argelia, china, los del golfo persico. también agregar los de origen de los
países brasil, colombia, uruguay, argentina, chile». Medido hoy:

| Lo que pidió | Estado |
|---|---|
| Golfo Pérsico (SA, AE, QA, KW, BH, OM, IQ, IR) | **8 de 8** |
| MENA resto (EG, DZ, MA, TN, LY, JO, LB, YE, SY, TR, PS, SD, MR) | **13 de 13** |
| China (CN) | **presente** |
| Orígenes (BR, CO, UY, AR, CL) | **5 de 5** |

Argelia (DZ) está. No falta ninguno de los que nombró.

**3 · LAS REGLAS DE BLOQUEO ESTÁN CONSTRUIDAS, y mejor de lo que esta nota
pedía.** `services/healthRequirements.js` las tiene, verificadas en los tres
caminos que deciden:

- **Cotizar** → `admisibilidadDeRuta`. La nota pedía «no avisar, bloquear».
  Aplicado tal cual sobre una tabla a medio cargar, mañana no se podría cotizar
  a NINGÚN destino. Por eso son **cuatro** estados y no dos: `RETIRADA`
  bloquea, `VENCIDA` bloquea y dice que el papel caducó —que se renueva, no es
  lo mismo que un cierre—, `SIN_DATO` avisa y queda en bitácora, `CONFIRMADA`
  pasa. Tratar el silencio como un cierre habría sido inventar una regla del
  negocio.
- **Evaluar el lote** → `confirmacionVigente`, que comprueba la caducidad y
  devuelve nulo.
- **Confirmar y retirar** → `rutaConfirmada`, la búsqueda CRUDA de la fila, sin
  mirar caducidad **a propósito**: si devolviera nulo no se podría retirar una
  ruta vencida para dejar escrito su motivo.

Y la caducidad se compara contra el **día local de la operación**, no contra el
reloj del servidor: en UTC un papel que todavía vale cinco horas sale vencido.

**4 · NO SE DEBE CONSTRUIR `market_admissibility`.** El modelo que esta nota
propone ya existe, con otro nombre y **más rico**:
`health_requirement_routes` lleva origen, destino, especie, fuente, hasta
cuándo vale, **quién** confirmó y cuándo, **quién** retiró, con qué motivo, y si
se reabrió después de un cierre. La tabla propuesta no tiene nada de eso.

Y el halal no va como dos columnas: `health_requirements` ya guarda requisitos
por pareja con `requirement_kind`, `mandatory`, `issued_by` y `legal_basis`, que
es exactamente la forma que el problema pide —Arabia Saudita y Malasia no
aceptan los mismos certificadores, así que un certificador es un EMISOR de un
requisito, no una bandera—.

Construir la tabla propuesta sería escribir la misma regla dos veces, que es el
defecto que esta sesión ha encontrado más veces: se arregla una y se olvida la
otra.

**LO QUE DE VERDAD QUEDA DE ESTA TAREA, Y ES POCO:**

- **Cargar qué certificador halal acepta cada destino.** Es un dato del
  negocio, no técnico, y queda como pregunta abierta. La estructura para
  guardarlo ya está.
- **Cargar las parejas origen-destino reales** con sus protocolos firmados. La
  nota de abajo ya lo decía y sigue siendo cierto: eso no se puede hacer sin el
  negocio, y mientras tanto el sistema funciona porque `SIN_DATO` avisa en vez
  de bloquear.

De las 24 horas estimadas abajo, quedan las 10 de carga de datos, y las dos
partidas dependen del dueño. Las 14 de construcción están hechas.

---

### Estado verificado del sistema (auditado el 2026-12-07)

El catálogo `country_catalog` tiene **50 países**. No está vacío ni es un
esbozo: los orígenes están completos y los destinos principales también.

**Orígenes sudamericanos — completos, no hay nada que agregar:**
AR, BO, BR, CL, CO, EC, PY, PE, UY. Más CA, US, MX en Norteamérica.

**Destinos de Medio Oriente ya presentes (10):**
SA Arabia Saudita · BH Baréin · QA Catar · AE Emiratos Árabes Unidos ·
IQ Irak · IR Irán · JO Jordania · KW Kuwait · LB Líbano · OM Omán

**Rusia (RU) ya está en el catálogo**, en la región Europe. La instrucción la
menciona como destino "a futuro", de modo que no hace falta crearla: cuando
llegue el momento solo hay que cargar sus requisitos sanitarios.

**Asia ya presente (8):** CN, PH, IN, ID, MY, PK, TH, VN
**Europa ya presente (9):** incluye ES, IT, NL, GB, DE, FR, TR, UA, RU
**África ya presente (10):** EG, MA, NG, GH, CI, SN, KE, TZ, ET, ZA

### Lo que falta (32 países)

Agrupados por para qué sirven, porque no todos valen lo mismo.

**Bloque A — Liga Árabe, los que faltan (11).** Prioridad alta: la instrucción
pide "todos los árabes" y estos son los que no están.

| Código | País | Nota operativa |
|--------|------|----------------|
| SY | Siria | Verificar sanciones antes de habilitar comercialmente. |
| YE | Yemen | Importador histórico de ovino en pie; situación de puertos variable. |
| LY | Libia | Importador relevante de bovino y ovino en pie. |
| DZ | Argelia | Mercado grande de carne y de ganado en pie. |
| TN | Túnez | — |
| SD | Sudán | Es más origen que destino en ganado; revisar el sentido del flujo. |
| MR | Mauritania | — |
| SO | Somalia | Más origen que destino; igual revisar el sentido. |
| DJ | Yibuti | Puerto de tránsito hacia Etiopía y la península arábiga. |
| KM | Comoras | Volumen menor; se incluye por completitud de la Liga Árabe. |
| PS | Palestina | Requiere definir la vía de ingreso efectiva. |

Con estos once, más los diez ya presentes, Egipto, Marruecos y Jordania, la
cobertura de la Liga Árabe queda completa.

**Bloque B — Asia y Eurasia (10).** Mercados de la instrucción que faltan:
KR Corea del Sur · JP Japón · SG Singapur · HK Hong Kong · TW Taiwán ·
BD Bangladés · LK Sri Lanka · KZ Kazajistán · UZ Uzbekistán · AZ Azerbaiyán

Corea del Sur y Japón exigen protocolos sanitarios de los más estrictos del
mundo; Singapur y Hong Kong funcionan sobre todo como reexportadores.

**Bloque C — Europa, los que faltan (5):**
PT, GR, BE, PL, RO

**Bloque D — Otros (6):**
IL Israel · GE Georgia · AM Armenia · AF Afganistán · AO Angola · MZ Mozambique

### Lo que hay que construir, no solo cargar

Agregar 32 filas al catálogo es media hora de trabajo y no resuelve el problema
real. El problema real es la admisibilidad por pareja origen-destino. Propuesta
de modelo, para que quien ejecute no tenga que inventarlo:

```
market_admissibility
  origin_country       TEXT NOT NULL    -- CO, BR, UY, ...
  destination_country  TEXT NOT NULL    -- SA, EG, DZ, ...
  product_category     TEXT NOT NULL    -- BOVINO_VIVO, OVINO_VIVO,
                                        -- CARNE_BOVINA, FERTILIZANTE, ...
  status               TEXT NOT NULL    -- HABILITADO | SUSPENDIDO |
                                        -- EN_TRAMITE | NO_HABILITADO
  authority            TEXT             -- autoridad del destino que habilita
  protocol_reference   TEXT             -- número del protocolo o acuerdo
  halal_required       INTEGER          -- 1 en la mayoría de destinos árabes
  halal_certifier      TEXT             -- entidad certificadora aceptada
  valid_from           TEXT
  valid_until          TEXT
  notes                TEXT
  UNIQUE(origin_country, destination_country, product_category)
```

Reglas que debe hacer cumplir, en el mismo espíritu que el resto de GOS —no
avisar, **bloquear**:

- Una operación cuya pareja origen-destino-producto no esté `HABILITADO` no
  debe poder pasar de la etapa `COTIZACION`. Cotizar a un destino cerrado es
  exactamente el error que cuesta un contenedor devuelto.
- Si `halal_required` es 1, el expediente no se cierra sin certificado halal de
  una entidad que el destino acepte. No basta "un" certificado halal: Arabia
  Saudita y Malasia no aceptan los mismos certificadores.
- La habilitación caduca. `valid_until` vencido debe tratarse igual que
  `NO_HABILITADO`, no como una advertencia.

### Lo que NO debe hacer quien ejecute esta tarea

- **No tocar los 50 países ya cargados.** Están en uso. Solo agregar.
- **No renombrar ni recodificar** regiones ni subregiones existentes: los
  perfiles sanitarios de animales vivos (`animalHealth.js`) resuelven por país
  y caen al perfil base de la UE cuando no encuentran uno propio. Cambiar las
  claves rompería esa resolución en silencio.
- **No cargar cifras sanitarias inventadas.** El patrón establecido es perfil
  base más perfiles por país, con advertencia explícita cuando se está usando
  el base. Un dato falso con apariencia de dato cargado es peor que un hueco
  declarado.
- **No adelantar esta tarea** por encima de las siete anteriores.

### Esfuerzo estimado

| Parte | Horas |
|-------|-------|
| Cargar los 32 países con región, subregión y moneda | 1 |
| Tabla `market_admissibility`, migración e índices | 3 |
| Bloqueo en la etapa `COTIZACION` y en el cierre del expediente | 4 |
| Reglas de certificación halal por destino | 4 |
| Carga inicial de parejas origen-destino para los destinos árabes que ya se operan | 6 |
| Pruebas | 6 |
| **Total** | **24** |

La carga inicial de parejas es la parte que no se puede hacer sin el negocio:
requiere los protocolos reales firmados con cada autoridad. Quien ejecute debe
pedirlos antes de empezar esa parte, y dejar el resto funcionando con las
parejas en `EN_TRAMITE` mientras llegan.

---

## GOS-64b · El código de operación se numera CONTANDO filas, no con un consecutivo

**Encontrado de paso** al unificar el año de las series (GOS-64), en
`routes/operations.js`:

```js
const count = db.prepare("SELECT COUNT(*) AS c FROM operations").get().c + 1;
return `${orig}-${cat}-${year}-${String(count).padStart(3, "0")}`;
```

Eso no es un consecutivo, es un **conteo de filas**. Tres consecuencias, de
menor a mayor:

1. **Si se borra una operación, el siguiente código repite uno ya usado.** El
   conteo baja; la serie no.
2. **El conteo es global**, así que el número no tiene relación con la serie del
   prefijo que lleva: la operación `BR-EXP-2026-004` puede ser la primera
   exportación de Brasil del año.
3. **Tres dígitos.** A la operación 1000 el código deja de tener el ancho que
   anuncia.

No lo arreglé en GOS-64 porque **cambia el formato de los códigos ya emitidos** y
porque la numeración correcta —por serie, acotada por organización— es una
decisión sobre cómo se identifican las operaciones, no un cambio mecánico.
Merece su propio commit y conviene preguntar antes:

**PREGUNTA PARA EL DUEÑO:** ¿los códigos de operación ya emitidos se conservan
tal como están —y la serie nueva arranca de donde vaya— o prefiere renumerar?
Renumerar cambia una referencia que puede estar en correos y documentos.

### ESTADO (2026-12-08, GOS-75): los puntos 1 y 2 están CERRADOS. El 3 no era lo que decía.

La pregunta de arriba **sigue abierta y no hacía falta contestarla** para cerrar
los dos defectos de integridad, porque ninguno de los dos exigía renumerar:

**El punto 1 era el grave y no era una decisión.** Un código de operación
repetido está mal bajo cualquier política, y `operations.id` es la llave
primaria: el alta siguiente reventaba contra la restricción con un error de
base de datos. Ahora el número sale de `services/consecutivo.js`, que toma el
MÁXIMO de la serie en vez de contar filas. Formato idéntico, nada renumerado, y
una serie que nunca se usó arranca en 001 —que es correcto aunque se vea «más
bajo» que lo que daba el conteo global: no choca con nada, porque el máximo se
busca DENTRO de la serie—.

**El punto 2 se cerró con el mismo cambio:** cada prefijo lleva su serie.

**El punto 3 —«tres dígitos»— era PEOR de lo escrito, y no por el ancho.** Al
medirlo salió que `siguienteDeSerie` ordenaba por el código **como texto**, y
eso afectaba a los ONCE módulos, no solo a este. Medido:

| estado de la serie | siguiente que daba |
|---|---|
| con 999 | 1000 — correcto |
| con 1000 | **1000 otra vez, y para siempre** |

Porque `"999"` es alfabéticamente mayor que `"1000"` —compara `9` contra `1`—
así que el máximo se quedaba clavado en 999 y la serie no volvía a avanzar. Con
el código como llave primaria el alta revienta; sin llave, quedan dos documentos
con el mismo consecutivo, que es justo lo que una autoridad busca al revisar
continuidad. **Y tres dígitos son mil operaciones: un año de trabajo, no un
caso remoto.** Ya ordena por el número.

**Lo que NO se tocó:** el ancho sigue en tres dígitos. Ensancharlo cambiaría
cómo se ven los códigos nuevos, y a partir de 1000 el código simplemente lleva
cuatro cifras sin romper nada.

Lo que sí quedó cerrado ahí: el **año** de ese código ya sale del día de la
operación y no del reloj UTC.

## GOS-65b · Tres preguntas de integridad financiera que no decidí

Salieron de sacar las sumas de dinero de SQL (GOS-65). Las tres son decisiones
suyas o de su contador, no técnicas.

### 1 · ¿El redondeo va por línea o al final? — **CERRADO (2026-12-20, GOS-511)**

**No había nada que decidir: cada uno ya hace lo que esta nota decía que debía
hacer.** Lo medí en el código en vez de volver a preguntarlo.

**La factura electrónica redondea POR LÍNEA.** `services/einvoicing.js:453`
calcula cada línea con `M.lineTotal(...)`, que divide la escala de tasa y
redondea a la unidad menor de la moneda de la factura. El subtotal se arma
sumando esas líneas **ya redondeadas** (`subtotal = M.add(subtotal, base)`,
donde `base = gross - disc` y `gross` es el total de línea redondeado). Eso es
redondeo por línea, que es justamente lo que hace una factura electrónica.

**Los informes y la valorización de inventario redondean AL FINAL**, con
`M.sumRates(...)` y `M.roundAggregate(...)`, que es lo que corresponde ahí: un
informe de valor no emite un documento por renglón.

La pregunta quedó escrita cuando el comportamiento aún no estaba diferenciado, y
nadie la cerró cuando se diferenció. No hay cambio que hacer, y por lo tanto no
hay totales que se muevan.

### Lo que decía esta nota, por historia

Medido con cuatro líneas: **33,35 redondeando al final, 33,37 redondeando por
línea.** Dos centavos.

El sistema venía redondeando **al final** y así se conservó. Pero una factura
normalmente redondea **por línea** —es lo que hace la factura electrónica— y un
informe de valor de inventario normalmente no.

Si su contador lo quiere por línea, el cambio es de una línea de código. Lo digo
porque **mueve totales ya calculados**, y eso no se cambia sin avisar.

### 2 · Dos columnas de dinero SIN columna de moneda — **CERRADO (2026-12-09, GOS-137)**

**La nota estaba a medias, y lo medí antes de tocar nada:**
`inventory_movements` **ya tenía** `currency` y **ya se escribía**, desde la
moneda de la bodega. Esa mitad estaba hecha y esta nota no lo sabía.

La que de verdad faltaba era `ct_advances`. Ya tiene `currency`, y **sale del
despacho**: el anticipo es contra ese flete, así que su moneda es la del flete
—`ct_dispatches.freight_currency` ya existía y ya se escribía; lo que faltaba
era no perderla al pasar al anticipo—. No es una regla nueva.

Cuando no se sabe —un anticipo viejo, o uno pedido antes de que exista el
despacho— la columna queda **nula** y la respuesta **lo dice**: nulo significa
«no se sabe», que es la verdad; ponerle COP diría que alguien lo decidió.

**Y apareció uno peor al abrirlo:** el consolidado por transportadora agrupaba
solo por nombre, así que mil dólares y mil pesos daban **dos mil de algo que no
existe** — y con esa cifra alguien le cobra a un transportador. Ahora hay una
fila por transportadora **y moneda**. Antes de este commit no se podía ni
detectar, porque el anticipo no tenía moneda.

### Lo que decía esta nota, por historia


- `ct_advances.freight_value` y `.advance_value` — el anticipo de flete
- `inventory_movements.unit_cost` — el costo de cada entrada de bodega

En un sistema que maneja COP, USD y BRL, un monto sin moneda es un número que no
se sabe qué vale. Hoy se asume el peso en el anticipo —el anticipo de ruta del
transporte terrestre colombiano se da en efectivo— y dos decimales en el
inventario, **y la respuesta del inventario lo dice** en vez de callarlo.

`routes/reports.js` sí deduce la moneda del inventario, por la orden de compra
que originó el movimiento. Agregarle la columna a los movimientos es una
decisión sobre datos que ya existen: **¿qué moneda tienen los movimientos que ya
están cargados?**

### 3 · Las 106 columnas de dinero en REAL: NO hay que migrarlas con urgencia

Esto lo escribo porque la deuda estaba anotada como grave y **medí que no lo
es** por donde se creía:

- **guardar y leer** un decimal en una columna REAL es seguro: 1 234 567,89 sale
  igual que entró, comprobado con cuatro valores;
- **sumar** en SQLite 3.45 tampoco deriva de forma peligrosa, porque compensa
  la suma (Kahan): cien mil términos de siete cifras derivan 1,5e-5 y el
  redondeo lo recupera.

Lo que sí importa es que esa garantía **es de SQLite**. La migración a
PostgreSQL está en esta cola, y allí `SUM(double precision)` no compensa. Por eso
GOS-65 sacó las nueve sumas de dinero de SQL: no para arreglar un error que
estuviera saliendo, sino para que el cambio de motor no lo cause.

**La migración de las 106 columnas sigue valiendo la pena, pero por orden y no
por urgencia**, y después de PostgreSQL, no antes.

## GOS-70b · Lo que queda de la Fase 5 del alcance, medido

Deuda de alcance heredado: 63 → 38 (GOS-70) → 30 (GOS-71) → 27 (GOS-72) →
17 (GOS-73) → **13** (GOS-74).

**Las trece que quedan son TODAS de facturación electrónica** —diez en
`services/einvoicing.js` y tres en `routes/einvoicing.js`— y esperan una
respuesta del dueño: **¿todas las facturas que ya existen son de GLV?** Una
factura emitida no se reasigna de empresa sin más, así que el relleno de esa
columna no lo decido yo. Todo el resto del sistema ya está acotado.

**Por qué 27 y no menos:** GOS-72 cerró once fugas, pero al registrar
`ct_dispatches` sus tablas HIJAS —`ct_delivery_issues`, `ct_rndc_queue`— pasaron
a contar como deuda heredada. No es deuda nueva: es deuda que estaba invisible
porque el padre tampoco tenía alcance. El número baja menos de lo que se cierra,
y eso es correcto.

Los archivos que faltan, en orden de tamaño:

| Archivo | Fugas | Tablas |
|---|---|---|
| `services/einvoicing.js` | 10 | `fe_documents`, `fe_document_lines` |
| ~~`routes/clientReports.js`~~ | ~~7~~ | **cerrado en GOS-71** |
| ~~`routes/tariffs.js`~~ | ~~4~~ | **cerrado en GOS-72** |
| ~~`services/controlTower.js`~~ | ~~4~~ | **cerrado en GOS-72** |
| ~~`routes/control-tower.js`~~ | ~~3~~ | **cerrado en GOS-72** |
| `routes/einvoicing.js` | 3 | facturación electrónica |
| `services/entityCreate.js` | 3 | varias |
| resto | 4 | livestock, animalHealth, clientReports |

**El patrón que funcionó en GOS-70 y que sirve para los demás:**

1. **Comprobar primero si el padre sirve.** Las cuatro tablas del puerto tienen
   `operation_id` y parecía que bastaba acotar por `operations_spine`. No
   servía: el defecto 17 —nadie escribe `operation_id`— sigue abierto y están
   todas en nulo. Medirlo antes de construir evitó un arreglo que no habría
   protegido nada.
2. **Columna propia + registro en `ORG_SCOPED`.** Eso las saca de la deuda
   heredada en lugar de administrarla, porque pasa a vigilarlas el detector
   estricto.
3. **Rellenar lo que ya está, y no dejar nulos.** Primero por `created_by`;
   lo que queda sin autor se asigna a la empresa propia **con el motivo
   escrito**. Una fila en nulo es invisible al filtro, y esconder datos que hoy
   se ven es peor que el problema original.
4. **Una sola forma del filtro.** `filtro(req, alias) -> { sql, params }` en las
   rutas; `filtroDe(userId, alias)` en los servicios que reciben un id y no la
   petición. Una tercera forma propia es cómo se desincronizan.

**El caso de `einvoicing`, que es el que más fugas tiene, necesita decisión:**
`fe_documents` hereda la organización de `operations_spine` y `createDocument`
**no recibe el usuario**. Darle columna propia es lo correcto, pero una factura
ya emitida no se puede reasignar de empresa sin más: **¿todas las facturas que ya
existen son de GLV?** Si hay alguna emitida a nombre de otra empresa del grupo,
el relleno tiene que distinguirlas y no lo puedo adivinar.

## GOS-86b · El defecto 51 tenía un hueco: el dígito de verificación — **CERRADO (2026-12-09, GOS-136)**

**El hueco medido en GOS-86b:** `utils/nit.js` normalizaba quitando todo lo que
no fuera dígito, así que el de verificación quedaba **pegado** y el mismo
contribuyente escrito con y sin él daba dos canónicos: dos expedientes, dos
carteras, y en el proveedor la **cuenta por pagar partida en dos**.

**Lo que desbloqueó el arreglo fue su respuesta C5** —«mantener el primero y
detener la activación del nuevo informando NIT en uso. Verificar
informacion»—. Lo que faltaba no era la técnica: era saber cuál de los dos
expedientes sobrevive, y eso no lo decidía yo.

### Cómo quedó

- La forma de comparación guarda el **cuerpo**, sin el dígito, cuando el valor
  lo trae separado.
- Y la comprobación del alta pregunta por **todas las formas** que ese NIT
  podría tener, así que las tres escrituras —`811.004.530-2`, `8110045302`,
  `811004530`— se encuentran entre sí, en clientes y en proveedores.
- El informe de NITs repetidos **agrupa por contribuyente** y no por texto de la
  columna: antes decía «no hay repetidos» con los repetidos adentro.

### La decisión que cambié a mitad de camino, y por qué

Primero me negué a tratar el último dígito de un número de diez cifras como
dígito de verificación, para no «adivinar». **Una prueba me corrigió:** al no
adivinar, `901234567-8` y `9012345678` dejaron de chocar y antes **sí** chocaban
— perdí un duplicado que el sistema ya detenía.

La distinción que me faltaba: adivinar para **guardar** fusiona dos
contribuyentes y eso no se ve; adivinar para **preguntar** solo detiene un alta y
nombra el expediente que ya existe, y el peor caso es que una persona lea un
mensaje y confirme en segundos. Entre los dos costos se elige el recuperable.

### Lo que NO se hizo, y queda dicho

Las filas que ya existen **no se recalcularon**. No hace falta para que el
duplicado se detenga —la comprobación cubre las dos formas— y recalcular
obligaría a decidir sobre **datos reales**: qué se hace con los duplicados que
el hueco ya dejó entrar. El informe de NITs repetidos ahora los encuentra, que es
el paso que su respuesta pide: «verificar información».

## Cómo se agrega algo a esta cola

Al final, con su informe, sin mover el resto. El informe tiene que contestar
cuatro preguntas: por qué existe la tarea, qué hay ya en el sistema (verificado,
no supuesto), qué hay que construir, y qué no se debe tocar.


---

## Tarea 10 — Ambiente señuelo para intrusos

Agregada el 2026-12-07 por instrucción del propietario, que pidió dejarla en
cola y preguntó si es técnicamente posible.

### ¿Es posible? Sí, y además es una disciplina establecida

El propietario planteó que quizá nadie había pensado en esto. Conviene ser
exacto en lugar de halagador: **se piensa desde hace décadas y tiene nombre
propio.** Se llama *deception technology*, y las piezas que describió
corresponden una a una a técnicas conocidas:

| Lo que pidió | Cómo se llama |
|---|---|
| Ambiente falso que parezca el real | *honeypot* de alta interacción |
| Datos falsos que delaten al que los use | *honeytokens* / *canary tokens* |
| Credenciales falsas sembradas a propósito | *honeycredentials* |
| Entretener al intruso mientras se actúa | *tarpitting*, demoras deliberadas |
| Alerta al momento del primer contacto | lo propio del señuelo: cero falsos positivos |
| Rastro para las autoridades | cadena de custodia del registro |

Hay productos comerciales dedicados a esto. Que exista el campo no resta valor
a la idea: **la aplicada a un ERP multi-inquilino es poco común y encaja
especialmente bien aquí**, por una razón concreta que se explica más abajo.

### Lo que lo hace especialmente adecuado para GOS

Un señuelo tiene un problema clásico: distinguir al intruso del usuario
despistado. En GOS ese problema está resuelto de antemano por el modelo
multi-organización que ya existe.

Un usuario legítimo **nunca** consulta un registro de otra organización: el
alcance se lo impide y la interfaz no se lo ofrece. Así que un intento de
cruzar la frontera entre organizaciones es, por construcción, **o un ataque o
un defecto del sistema**, y las dos cosas hay que saberlas.

Esa señal ya se está registrando: la tabla `tenant_access_denials` guarda cada
intento con usuario, organización propia, organización ajena, entidad e IP.
**El cimiento del señuelo ya está puesto**, sin haberlo diseñado para eso.

### Lo que hay que construir

1. **Organización señuelo.** Una organización `kind = 'SEÑUELO'` con datos
   verosímiles y enteramente ficticios: operaciones, clientes, importes,
   documentos. Verosímil importa: un señuelo vacío se delata en diez segundos.
2. **Desvío en lugar de rechazo.** Hoy un cruce responde `NOT_FOUND`, que es
   correcto y no revela nada. El señuelo invierte eso para una sesión marcada:
   responde **datos falsos** de la organización señuelo, de modo que el intruso
   crea que entró.
3. **Marca de sesión.** Qué dispara el desvío: N intentos de cruce en una
   ventana de tiempo, uso de un honeytoken, o marca manual.
4. **Honeytokens.** Registros cebo en la organización propia que ningún flujo
   legítimo lee. Cualquier lectura es, sin ambigüedad, acceso no autorizado.
5. **Aislamiento real.** Y aquí está el riesgo que hay que mirar de frente.

### El riesgo, dicho sin adornos

**Un señuelo de alta interacción mal aislado es una vía de entrada, no una
defensa.** Si el ambiente falso corre en el mismo proceso y la misma base que
el real, basta un defecto en el desvío —una consulta que se escape del filtro,
un identificador que no se traduzca— para que el intruso llegue a los datos
verdaderos desde dentro, con sesión válida y creyéndose en un juego.

Por eso el señuelo **no puede compartir base de datos con el sistema real**.
Tiene que ser un proceso aparte, con su propia base, sin credenciales del
entorno real, sin acceso de red hacia él, y con el desvío ocurriendo en la capa
de entrada —no dentro de la lógica de negocio.

Dicho de otro modo: el señuelo es un servicio separado que se parece a GOS, no
un modo de GOS.

### Sobre el rastreo por las autoridades

Lo que el sistema puede aportar de forma legítima: registro con hora exacta,
dirección IP, agente de usuario, credenciales usadas, qué se tocó y en qué
orden, todo con integridad verificable para que sirva como prueba.

Lo que **no** debe hacer, y conviene decirlo antes de que alguien lo pida:
contraatacar, intentar identificar al atacante por medios propios, o acceder a
sus sistemas. Es ilegal en Colombia y en casi todas las jurisdicciones, y
convierte a la víctima en parte acusada. El sistema recoge pruebas; identificar
y perseguir es de la Fiscalía y la policía judicial.

### Qué se requiere antes de empezar

Esta tarea va **después** de que el aislamiento entre organizaciones esté
completo en todas las tablas, no antes. El señuelo se apoya en ese alcance: si
el alcance real tiene fugas, el desvío del señuelo también las tendrá, y
entonces el señuelo es el agujero.

### Esfuerzo estimado

| Parte | Horas |
|---|---|
| Servicio señuelo separado, con su base | 10 |
| Generador de datos verosímiles | 8 |
| Marca de sesión y desvío en la capa de entrada | 10 |
| Honeytokens y su detección | 6 |
| Registro con integridad verificable | 8 |
| Alertas | 4 |
| Pruebas de aislamiento, incluido intentar escapar del señuelo | 16 |
| **Total** | **62** |

Las 16 horas de pruebas no son adorno: son la parte que determina si el
señuelo protege o expone.

---

## GOS-24 · Terminar la migración de los dos ejes de permiso

**Estado:** empezado. Tres módulos migrados, veintiuno pendientes.
**Encontrado:** 2026-12-07, midiendo cobertura de pruebas por módulo.

### El defecto

El dueño pidió que un super usuario pueda sumarle funciones a un funcionario.
Eso está construido y funciona en catorce archivos de ruta. En los otros
veinticuatro —doscientos cuarenta y ocho endpoints— la ruta pregunta el
**nivel del rol** y no mira las funciones.

Conceder una función ahí no hacía nada. No fallaba: la pantalla mostraba la
función concedida, la base la tenía concedida, y la puerta seguía cerrada por
una razón que la pantalla no nombraba.

### Por qué no se migra de una vez

Los dos ejes no coinciden, y la diferencia va en ambas direcciones:

| Regla heredada | Al migrar | Efecto |
|---|---|---|
| `requireLevel(65)` → `APROBAR` | APROBAR se deriva del nivel 70 | **quita** acceso a COMPLIANCE (65) |
| `requireLevel(45)` → `CREAR` | CREAR se deriva del nivel 40 | **abre** a AGENTE (40) y COMMERCIAL_AGENT (42) |
| `requireAdmin` → `CREAR` | la base por nivel concede CREAR | **abre** de 2 roles a todo nivel 40 con el módulo |

La tercera fila la descubrió una prueba, no yo: mi primera versión del
middleware de unión usaba `userCan`, que incluye la base derivada del nivel, y
con eso amplió los nueve endpoints de escritura del centro de precios de dos
roles administradores a cualquier AGENTE. Una línea escrita para no ampliar
nada, ampliando nueve endpoints. Está corregido: la unión cuenta solo con lo
concedido **explícitamente**.

### Lo hecho

`requirePermOrLevel(modulo, accion, legado)` concede si cualquiera de los dos
ejes concede, y registra en `permission_axis_usage` cuál decidió, **con nombre
de rol**. Migrados: `customs` (7 endpoints), `procurement` (16),
`price-center` (9 de escritura) — los tres que además no tenían una sola
prueba HTTP.

### Migrados — dieciocho archivos, 180 endpoints

`customs` 7 · `procurement` 16 · `price-center` 9 · `finance` 10 ·
`operations-logistics` 18 · `commercial` 14 · `quotes` 5 · `quotation` 2 ·
`suppliers` 1 · `reports` 1 · `tasks` 3 · `cargo-intelligence` 10 ·
`visual-evidence` 10 · `vessel-charter` 28 · `documents` 3 · `operations` 2 ·
`audit` 1 · `clients` 31

En todos se conservó el nivel exacto que ya exigían. **La migración está
completa:** lo que queda sin migrar es solo lo que no debe migrarse.

### Lo que se queda en el eje de nivel, a propósito

| Archivo | Endpoints | Por qué |
|---|---|---|
| `access` | 24 | gobierno de los permisos mismos: si conceder permisos fuera concedible por función, quien reciba esa función podría concederse el resto |
| `governance` | 5 | igual que el anterior |
| `auth` | 7 | no pertenece a ningún módulo; darle permiso de módulo obliga a tener permiso para poder autenticarse |
| `backup` | 5 | restaurar reemplaza la base entera, incluida la tabla de permisos: concedible por función es conceder todo con un paso intermedio |
| `admin` | 6 | crea usuarios y reinicia contraseñas; ya se cerraron cuatro vías de escalada por ahí |
| `users` | 2 | `PATCH /:id/active` corta el acceso de una persona, y el módulo `usuarios` solo declara VER y EXPORTAR — **pregunta pendiente** |

Y cinco guardas dentro de `clients`, por una razón distinta: archivar (75),
vincular empresas entre sí (75), agregar tipos de documento del catálogo (90)
y el borrado permanente (100, con ADR propio).

### Tres preguntas pendientes para el dueño

Ninguna la decidí yo. Las tres salieron de mirar código y las tres cambian
quién puede qué.

1. **¿Existe "ve todas las facturas" aparte de "trabaja en finanzas"?**
   `financeManager` decide si alguien ve los documentos comerciales de otros o
   solo los propios. Si se une al eje, conceder `finance.VER` para abrir la
   pantalla da de paso las facturas de todo el mundo.
2. **¿Desactivar a un compañero es una función que se concede o un acto de
   administración?** Un coordinador de área podría dar de baja a su gente, o
   podría ser reservado. Las dos son defendibles y cambian qué pasa el día que
   alguien se va.
3. **¿Quién puede ver las operaciones de otros, y quién puede saltarse la
   máquina de estados?** Hoy las dos cosas son el nivel 70, y son preguntas
   distintas.
4. **¿En qué moneda se valoriza el inventario? — CERRADO (2026-12-08, GOS-103).**
   `inventory_movements` no guardaba moneda, así que la valorización sumaba
   pesos con dólares y el número no significaba nada.

   Lo cerró la **respuesta 12** del dueño: «inventarios en dólares; en Colombia
   debemos tener una sección de inventario en pesos». Las dos cosas a la vez, y
   eso no es una contradicción: es que **la moneda es de la BODEGA**. La bodega
   la declara, el movimiento la hereda y la valorización se agrupa por moneda.
   `inventory_value` solo trae cifra cuando hay UNA moneda; con dos trae las dos
   por separado y lo dice.

   De las dos salidas que quedaban anotadas —convertir con una TRM, o separar
   por moneda— se tomó **separar**: convertir habría exigido inventarme de dónde
   sale la tasa y con qué fecha, y el número convertido entra en el valor del
   inventario, que es patrimonio.

   **Lo que NO se hizo, a propósito:** deducir la moneda del país de la bodega
   —CO daría COP— porque la respuesta dice las dos cosas sobre Colombia y
   deducirlo elegiría una lectura y la escribiría en la base como si el dueño la
   hubiera dicho. Y declarar la moneda de una bodega **no reescribe** sus
   movimientos viejos: un costo capturado en dólares no se vuelve pesos porque
   alguien declare después la moneda, y reescribirlo cambiaría una valorización
   que ya se reportó. Los viejos se cuentan aparte y se dicen.

### La causa de fondo de la limitación de granularidad

La tabla `permissions` tiene tres columnas: `module_code`, `resource` y
`action`. **`resource` vale `'*'` en todas las filas, sin excepción.** Está
puesta y nadie la usa.

Con ella, `clients.CREAR` sobre el recurso `cliente` y `clients.CREAR` sobre
`catalogo` serían permisos distintos, y las cinco guardas que hoy se quedan en
el eje de nivel dentro de `clients` podrían migrarse sin conceder de más. Lo
mismo en `vessel-charter`, donde registrar un buque y fijar un fletamento
comparten el verbo CREAR y tuvieron que separarse usando APROBAR para el
segundo —que funciona, pero es un nombre prestado.

Es la diferencia entre seis verbos por módulo y seis verbos por recurso. El
esquema ya lo soporta; el resolvedor de permisos, no.

### HECHO en GOS-69 — el resolvedor ya lo soporta

La clave de un permiso lleva el recurso cuando el recurso **no** es `'*'`:

```
resource = '*'         ->  "clients.CREAR"            (como siempre)
resource = 'catalogo'  ->  "clients.CREAR.catalogo"
```

Las 245 filas que había son todas `'*'`, así que **ninguna clave existente
cambió**. Es aditivo por construcción, y hay una prueba que lo afirma: si una
clave hubiera cambiado de forma, cada permiso concedido en producción se habría
vuelto otro.

**La decisión fina, y es la que hace esto seguro:** un permiso con recurso `'*'`
**NO** satisface una puerta por recurso. Sería lo cómodo y es exactamente la
escalada que esto viene a evitar: si `clients.CREAR` sobre `'*'` abriera la
puerta del catálogo de tipos de documento —nivel 90—, cualquiera que ya tenga
`clients.CREAR` ganaría esa puerta el día de la migración sin que nadie se lo
concediera. Un permiso otorgado **antes** de que los recursos existieran no se
puede presumir otorgado sobre un recurso que nadie había declarado.

La consecuencia práctica es la que importa: **hoy nadie tiene ninguna clave con
recurso**, así que las cinco guardas de `clients` deciden por el nivel
exactamente como decidían. Lo que se gana es que ahora **se pueden conceder**,
que era el pedido original del dueño.

**Las cinco migradas, con su nivel exacto conservado:**

| Guarda | Nivel | Permiso por recurso |
|---|---|---|
| archivar expediente | 75 | `clients.ARCHIVAR` sobre `expediente` |
| vincular empresas | 75 | `clients.CREAR` sobre `vinculo` |
| deshacer vínculo | 75 | `clients.BORRAR` sobre `vinculo` |
| catálogo de tipos de documento | 90 | `clients.CREAR` sobre `catalogo` |
| borrado permanente | 100 | `clients.BORRAR` sobre `expediente` |

**El detector tuvo que aprender la distinción.** `un-verbo-una-puerta` marcaba
`clients.CREAR` con tres niveles como una escalada, y con razón bajo su regla
vieja. Ahora agrupa por verbo **y recurso**, y hay dos pruebas que comprueban las
dos mitades: que recursos distintos no son escalada, y que el mismo verbo con el
**mismo** recurso a niveles distintos **sigue** siéndolo.

**Lo que NO se hizo:** `vessel-charter` sigue usando `APROBAR` como nombre
prestado para fijar un fletamento. Migrarlo a `CREAR` sobre el recurso `fijacion`
es posible ahora, pero **cambiaría qué permiso hay que tener** para algo que hoy
alguien ya tiene concedido, y eso no es un cambio mecánico. Queda anotado.

| Parte | Horas |
|---|---|
| `resolveUserPermissions` y `userCan` con recurso, compatibles con `'*'` | 10 |
| Declarar los recursos de los módulos que hoy no alcanzan | 6 |
| Pantalla de Cargos y Accesos mostrando recurso | 8 |
| Pruebas: que `'*'` siga valiendo para todo y que lo acotado no se desborde | 12 |
| **Total** | **36** |

### Cómo decidir cuándo cerrar la puerta del nivel

No por calendario. `permissionAxisReport()` separa tres cosas:

- **`soloLegado`** — entró por nivel; el eje de funciones lo habría negado.
  Cada fila es un rol que se queda afuera el día que se cierre.
- **`soloFuncion`** — entró por una función concedida. Es la capacidad nueva,
  en uso.
- **`migrables`** — endpoints donde los dos ejes siempre coincidieron. Esos se
  pueden pasar a `requirePerm` puro y nadie lo nota.

Un endpoint se cierra cuando lleva un ciclo completo de operación —cierre de
mes incluido, porque contabilidad usa roles que no aparecen el resto del
mes— sin una sola fila `soloLegado`. Antes de eso, cerrarlo es adivinar.

### Esfuerzo estimado

| Parte | Horas |
|---|---|
| Migración de endpoints | hecho |
| Pruebas HTTP de no regresión de los módulos migrados | 14 |
| Pantalla que lea `permissionAxisReport()` para que el dueño vea la discrepancia | 6 |
| Cierre de la puerta del nivel, endpoint por endpoint, con datos | 12 |
| **Total restante** | **32** |

Las pruebas de no regresión están hechas para `customs`, `procurement` y
`price-center`. Faltan para los quince módulos del segundo y tercer lote: la
suite completa pasa, pero pasar no es lo mismo que estar fijado.


---

## GOS-26 · Tres campos que se guardan y nadie lee

**Encontrado:** 2026-12-07, auditando dónde quedaba aritmética de dinero.
**Estado:** medido y documentado. No tocado, porque la decisión es del dueño.

Son campos que el sistema valida al crear, guarda en la base, y ningún código
vuelve a consultar. Ni una ruta, ni un servicio, ni una pantalla del frontend.

| Campo | Tabla | Qué se le hace hoy |
|---|---|---|
| `max_discount_pct` | `commercial_rules` | se valida entre 0 y 100 al crear y al actualizar, y no se lee |
| `advance_pct` | `ct_advances` | se reconcilia contra el valor y el flete, y no se lee |
| `target_margin` | `commercial_price_matrix` | **sí** se lee: deriva el precio de venta. No está en esta lista, se nombra para contraste |

### Por qué importa y no es limpieza cosmética

Un campo así significa una de dos cosas, y son opuestas:

1. **Falta la funcionalidad.** Alguien diseñó el descuento máximo por regla
   comercial y el flujo que lo aplicaría nunca se construyó. Entonces hoy un
   agente puede dar cualquier descuento y la regla que lo limitaría está ahí,
   llena, sin efecto. Eso es peor que no tener el campo: da la impresión de
   que el límite existe.

2. **El campo sobra.** Se pensó y se descartó, y quedó el rastro. Entonces
   alguien lo va a ver en la pantalla de reglas, lo va a llenar creyendo que
   hace algo, y no va a hacer nada.

**La pregunta para el dueño, por cada uno:** ¿se aplica o se quita? No es una
pregunta técnica: las dos respuestas son fáciles de implementar y tienen
consecuencias comerciales distintas.

### Lo que sí se hizo, que no necesitaba preguntar

`advance_pct` podía contradecir a `advance_value`: un flete de 1.000.000 con
un anticipo de 500.000 y un porcentaje de 5. Los dos campos describen lo mismo
y nada obligaba a que concordaran.

Se reconcilia: si llegan los dos tienen que concordar, si llega uno se deriva
el otro. **No se elige cuál es el dato de entrada** —el acuerdo con la
transportadora puede estar pactado en porcentaje o en valor, y cuál manda es
regla del negocio— y la reconciliación funciona bajo las dos lecturas.

Eso vale aunque el campo termine quitándose: mientras exista, no puede mentir.


---

## GOS-33 · Soportes legales, contables y de operación

**Documento propio:** `docs/SOPORTES_LEGALES_Y_FACTURACION.md`
**Estado:** investigado y diseñado, no implementado. 232 horas estimadas.

Pedido por el dueño el 2026-12-07: todos los soportes legales digitales
contables, con diseño corporativo por empresa y zona, y carga de PDF o JPG de
recibos de campo y facturas de terceros.

### Lo que corrige una premisa

La resolución de numeración de la DIAN **es de GLV, no del proveedor
tecnológico**. El proveedor tiene una habilitación; los rangos y prefijos están
a nombre del emisor, y el emisor sigue siendo responsable aunque contrate a un
tercero. Por eso el control de resoluciones y consecutivos que GOS ya tiene **no
es redundante**: es el único sitio donde se ve cuántos números quedan y si GLV y
el proveedor se desincronizaron.

### Los tres hallazgos que el dueño no había nombrado

1. **Documento soporte en adquisiciones a no obligados a facturar.** GLV compra
   ganado a productores que no facturan. Sin ese documento —XML, firma digital y
   CUDS— **esa compra no es deducible en renta**, y es el costo más grande del
   negocio de ganado.
2. **Nota débito.** Nombró solo la nota crédito, y son opuestas: sin la débito,
   un flete que subió o una diferencia de peso en el puerto no se pueden cobrar
   sobre la factura ya emitida.
3. **Brasil no se parece a Colombia.** La exportación exige NF-e modelo 55 con
   CFOP 7.x, y **la mercancía no puede despacharse sin la NF-e autorizada**: no
   es un requisito contable posterior, es requisito para que el contenedor
   salga. El motor de documentos tiene que nacer con jurisdicción, o hay que
   rehacerlo cuando entre Brasil.

### Cuatro preguntas que quedan abiertas

- ¿El proveedor tecnológico asigna el consecutivo o lo recibe?
- ¿Descuentan facturas? (decide si hace falta RADIAN)
- ¿La operación de Brasil ya factura por algún sistema?
- ¿Los metadatos de GPS y fecha de los JPG se conservan o se borran?

---

## GOS-38 · Preguntas que dejó la pantalla de firmas (2026-12-07)

### ¿Quién puede firmar QUÉ? — decisión de negocio, pendiente

La pantalla ofrece como destinatarios a quien tenga nivel igual o mayor que
quien envía, y la firma valida que la calidad declarada sea una que la persona
tenga (rol, cargo o autoridad de TEMIS). Eso es **orden de una lista y
comprobación de identidad**, no una regla de autorización.

Lo que falta decidir: si un permiso de trabajo en alturas lo puede firmar
cualquiera cuyo cargo el sistema reconozca, o si hay cargos concretos por tipo
de documento. Hoy el único formato con exigencia es el permiso de trabajo, y
exige que la calidad sea **comprobada** —no cuál—.

No lo asumo: las dos respuestas son defendibles y la segunda necesita una tabla
de «qué cargo firma qué formato» que nadie ha pedido todavía.

### Alcance de la búsqueda por clave de formulario — deuda anterior

`services/einvoicing.js`, `porClaveDeFormulario`. La clave de idempotencia la
genera el cliente y la búsqueda es global: una clave adivinable devolvería el
número y el estado de la factura de otra organización.

Arreglarlo necesita decidir de dónde sale la organización de un documento que
todavía no existe. El vínculo con `operations_spine` se establece después de
crear el documento, así que en el momento de la comprobación no hay a qué
compararlo. Las salidas posibles: exigir `operationRef` al crear, o pasar la
organización del usuario y guardarla en `fe_documents`. La segunda es la que se
parece al resto del sistema, y es un cambio de esquema.

### Numeración de la huella del documento electrónico — resuelto, pero con historia

Los documentos creados antes de hoy tienen huella `v1`, que no es reproducible
desde lo guardado. `GET /einvoicing/:id` los reporta `NO_VERIFICABLE` en lugar
de acusarlos. Si alguna vez hace falta verificar los viejos, hay que recalcular
su huella con el algoritmo nuevo y anotar que se hizo —lo cual **destruye** la
poca garantía que tuvieran—. No se hace sin que alguien lo pida por escrito.

---

## Defectos 53 y 54 · ¿Se bloquea tocar un expediente CERRADO? — RESPONDIDO

**Sí, y con una puerta.** El dueño, respuesta 16: «no debe permitirse agregar
información o borrar después de cerrado; solo un superusuario podrá hacerlo».

Yo había dejado las tres salidas posibles y elegido la primera —aceptarlo
marcado— con este argumento: bloquear detendría un caso legítimo que hoy
funciona. El dueño eligió la segunda **más una excepción nombrada**, que es
cerca de la tercera que yo llamaba «defendible» pero más simple: no hace falta
un eje de autorización, basta el rol que ya existe.

Y su salida resuelve mi objeción en lugar de ignorarla: el papel que llega
tarde no se pierde, pasa por alguien con autoridad para responder por él.

Cerrado en **GOS-97**, con el bloqueo en 409, la marca intacta cuando lo hace
el superusuario, y el rol leído de la base para que no se pueda conceder
pasando un texto.

**Lo que esto NO alcanzó todavía,** y queda acá: la misma regla de la respuesta
16 vale para cualquier otro registro que tenga estado de cierre. Hecho sobre el
expediente de operación. Falta revisar, uno por uno y midiendo primero, los
demás módulos con un estado CERRADO o final que admitan escrituras después:
caja menor, despachos, auditorías, permisos de trabajo —éste ya lo cerró el
defecto 56— y las novedades. No es una búsqueda y reemplazo: cada uno tiene su
propio cierre y su propio caso legítimo tardío.

## Rango de verosimilitud de las tasas de cambio

`money.parseRate` no lleva rango: solo rechaza cero y negativos.
`services/agribusiness.js` tiene el suyo para la TRM, 100 a 50.000, y bloquea.

Falta decidir si la tasa del documento electrónico —que puede ser de cualquier
par de monedas, no solo peso/dólar— merece rango propio, y cuál. Una tasa
euro/dólar de 1,08 incumpliría el rango de la TRM, así que el rango tiene que
conocer el par. Es lo que de verdad atraparía una cifra mal tecleada que no sea
ambigua.

---

# Puntos del dueño del 2026-12-07 (tarde)

## 1 · Puertos y sociedades portuarias — PARCIAL

> «Recuerda que en Colombia hay varios puertos y sociedades portuarias:
> Cartagena, Santa Marta, Buenaventura. En Brasil también existen diversos
> puertos y sociedades portuarias. En todo el mundo existen muchos puertos.»

**Lo que se arregló ya (es técnica, no datos).** El consecutivo de los
documentos portuarios ya era por sitio —la llave de `port_doc_sequences` es
(tipo, sitio, año)— y eso estaba bien. Lo que estaba mal eran dos cosas:

- `nextNumber(docType, siteCode = "SPRB")`: un tiquete pesado en Cartagena sin
  declarar el sitio salía numerado «TQ-SPRB-2026-00001». El número no se repite;
  **miente** sobre dónde ocurrió, y es el número del papel que firma el conductor.
  El valor por omisión ahora sale de `GOS_PUERTO_POR_OMISION` y no de una cadena
  enterrada en una firma.
- **Cualquier cadena valía como sitio.** `INSERT OR IGNORE` creaba la serie en el
  momento, así que un código mal tecleado arrancaba otra serie en 1: dos
  documentos 00001, uno de ellos nombrando un puerto que nadie registró. Ahora se
  valida contra `port_terminals` y el error dice qué códigos existen.

**Lo que falta, y es dato del negocio.** El registro de terminales tiene **cinco,
todas de Barranquilla**: SPRB, MONOMEROS, BITCO, RIOGRANDE, ZF-BAQ. El registro
mundial `op_ports` tiene Cartagena (COCTG) y Santos (BRSST) pero **le faltan
Santa Marta y Buenaventura**.

No las agrego yo. Cada sociedad portuaria se registra con su operador, sus
servicios (¿presta descargue directo? ¿almacenaje? ¿ensacado?) y sus límites de
nave, y eso es información operativa: una terminal a la que yo le atribuya
ensacado terminaría citada en una oferta a un cliente.

**Preguntas:**

- ¿Qué sociedades portuarias de Cartagena, Santa Marta y Buenaventura usan, y
  qué presta cada una?
- ¿Cuáles de Brasil? El sistema ya sabe que exportan desde allá.
- ¿Cada puerto es una organización distinta en GOS, o son sitios de la misma?
  Cambia quién ve qué: hoy el alcance es por organización.

Hay una prueba que **falla a propósito** el día que se registre una terminal de
otro puerto (`tests/port-operations.test.js`, «el registro de terminales solo
conoce Barranquilla»). Es la medida del trabajo que falta, no una afirmación de
que esté bien.

## 2 · Módulos sin botones ni funciones

> «Todavía hay muchos módulos sin botones y sin funciones.»

Confirmado y pendiente de inventario. La pantalla de firmas de hoy era un caso
exacto de esto: el flujo existía completo por API y no tenía dónde hacerse clic.

Falta recorrer módulo por módulo y listar qué tiene pantalla, qué tiene pantalla
sin acciones, y qué no tiene nada. Va después de los defectos de la auditoría,
según el orden que el dueño fijó.

## 3 · Auditoría de formularios — PEDIDA PARA DESPUÉS, SIN TOCAR NADA

> «Para después auditar formularios: cotizaciones, clientes, proveedores.
> Verificar rutas recurrentes, envíos y demás. No tocar nada, no alterar nada,
> solo presentar informe y contestar.»

Encargo explícito: **informe, sin cambios.** Las preguntas que hay que contestar,
tal como las planteó:

- Cuando un cliente solicita una cotización, ¿hasta dónde llega hoy? Debe llegar
  a **leads cotizaciones**.
- Clientes, a **leads clientes**.
- Proveedores debe llegar también a **un módulo de contabilidad que diga
  proveedores**.

Y el correo:

- Todos → `serviciosglvsas@gmail.com`
- Clientes y proveedores → además `contabilidad@glvservicesexp.com`

**Lo que hay que resolver antes de que el correo funcione, y no es una decisión
mía:** enviar correo necesita credenciales de un servicio de envío, y la regla
permanente de esta sesión es que no van credenciales en el código. Van en
variables de entorno del servidor final. Así que el envío queda escrito y
desactivado hasta que esas variables existan, o se usa la cuenta de Google que
ya está conectada —y eso es decisión del dueño, porque implica que el ERP mande
correo en nombre de esa cuenta.

---

## Defecto 34 · ¿Qué novedades solo se detectan en la entrega?

Pregunta pendiente. Hoy, con la fecha de detección anterior a la de entrega, el
sistema dice «no se puede evaluar el plazo» y la novedad no sale reclamable.
Antes decía que estaba en plazo, siempre.

Lo que falta decidir: para qué tipos de novedad esas fechas invertidas son
imposibles y por tanto deben **bloquearse**. Un FALTANTE o una AVERIA se
detectan al recibir; un SAQUEO o una DEMORA en tránsito, antes. Los tipos que
hay son FALTANTE, SOBRANTE, AVERIA, RECHAZO_CLIENTE, DEMORA y SAQUEO.

## Defecto 36 · ¿Cuántos días de adelanto admite una fecha de factura? — RESPONDIDO

**Cero.** El dueño, respuesta 17: «generación y transmisión inmediata, el mismo
día en que ocurre la venta o la prestación».

Yo lo tenía en **uno**, y el único argumento de ese uno era una frase de la
auditoría: «hay facturación con fecha del último día del mes emitida el día
anterior». Esa frase describía lo que la operación **hacía**, no lo que debía
hacer, y la tomé por regla. La respuesta 17 la descarta.

Cerrado en GOS-93, junto con la otra mitad de la respuesta: el plazo acordado
—que sí vive en el futuro— pasa a tener su propia columna, `due_date`.

---

## GOS-96 · Generalizar la detectora de «la pantalla lee un campo que no existe»

`tests/pantalla-lee-campos-reales.test.js` compara los campos que
`DocumentosComerciales.jsx` lee del documento contra los que la API devuelve de
verdad. Nació de un defecto real: la pantalla leía `status` y la columna se
llama `lifecycle_status`, así que **el botón de emitir no aparecía nunca** y
nadie podía emitir un documento comercial. No fallaba nada: en JavaScript un
campo que no existe da `undefined`, y la pantalla se comporta como si el dato
no aplicara.

Cubre **una** pantalla. La versión que de verdad hace falta es toda pantalla
contra la respuesta de su propia ruta, y el trabajo está en resolver qué ruta
alimenta cada panel: varios reciben datos de tres distintas, y algunos arman el
objeto que muestran a partir de dos respuestas. Mientras eso no se resuelva,
generalizarla a medias daría una falsa sensación de cobertura, que es peor que
no tenerla.

---

## Defecto 52 · El frontend todavía no manda la versión de la ficha

`PUT /clients/:id` ya acepta `expected_updated_at` y responde 409 si otro guardó
entremedio. Es **opcional**: sin ella el comportamiento es el de siempre —el
último gana— pero ahora queda auditado.

Falta que el formulario de cliente lea `updated_at` al abrir la ficha y lo
reenvíe al guardar. Son dos líneas en el frontend y activan la protección sin
tocar el backend.

## Defecto encontrado de paso, no auditado: un campo de cliente no se puede borrar

`PUT /clients/:id` usa `campo || null` con `COALESCE`, así que un correo o un
teléfono enviado como cadena vacía se convierte en null y el COALESCE **conserva
el valor anterior**. El servidor responde 200 y devuelve el dato viejo: quien
quiso borrar un teléfono cree que lo borró.

No lo arreglé porque el arreglo es riesgoso a ciegas: si algún formulario manda
cadenas vacías para los campos que no tocó, distinguir «no lo mandé» de «lo
quiero vacío» borraría datos reales. Hay que ver qué manda cada formulario antes.

Es también un asunto de datos personales: si alguien pide que le borren el
teléfono, hoy el sistema dice que lo borró y no lo borró.

---

# GOS-39 · Documento soporte de compra — preguntas para el dueño

Está construido y funcionando para Colombia y Brasil. Lo que falta no es
código: son datos y confirmaciones que no me tocan.

## 1 · BRASIL: el CFOP y los campos obligatorios están SIN CONFIRMAR

Esto es lo más importante de la lista.

El mecanismo está claro y es el mismo que en Colombia: el **produtor rural
pessoa física** que no tiene **inscrição estadual** no puede emitir su nota de
saída, así que **la emite el comprador** — allá le dicen *contranota* o *nota de
entrada*.

Lo que **no** está claro, y por eso quedó marcado como pendiente en la base:

- **El CFOP.** Las fuentes que consulté son de **tres estados distintos y no
  dicen lo mismo**: São Paulo orienta 1.101 para gado magro de engorde porque es
  actividad productiva y no reventa; Minas Gerais trata un caso donde el
  comprador lanza la nota con 1.101 *después del abate*; Acre tiene una
  instrucción normativa de 2024 donde el frigorífico emite con 1.101 al abatir y
  antes escritura con 1.949.
- **La lista completa de campos obligatorios**, que también cambia por estado.

Escribir «1.101» en el código sería decidir por un contador brasileño que nadie
ha consultado, y ese número va en un documento fiscal. El sistema emite con lo
que hay registrado **y avisa** de que está pendiente.

**Preguntas:**

- ¿En qué estado o estados de Brasil van a comprar ganado? La regla cambia por
  UF y sin eso no se puede fijar.
- ¿Tienen contador en Brasil? Si no, es la primera contratación que hace falta
  para que el módulo sirva allá.
- ¿Compran para engorde, para reventa o para abate? Es lo que decide el CFOP.

## 2 · El proveedor tecnológico, en los dos países

GOS **no genera** el CUDS colombiano ni la chave de acesso brasileña: los
**recibe** del proveedor y los guarda, según su decisión de contratar uno ya
licenciado. El endpoint donde se llamará a su API ya existe
(`POST /purchase-support/:id/send`) y hoy solo marca que el documento salió.

**Preguntas:**

- ¿Qué proveedor tecnológico van a contratar en Colombia?
- ¿El mismo puede emitir NF-e en Brasil, o hace falta otro? Son dos
  habilitaciones distintas ante dos autoridades distintas.

## 3 · La GTA brasileña NO es el soporte de la compra

Lo aclaro porque es fácil confundirlo y sale caro. La **Guia de Trânsito
Animal** es obligatoria para mover bovinos en Brasil, pero es **sanitaria**: la
emite el órgano de sanidad del estado y acompaña el transporte. No reemplaza la
nota de entrada.

Quedó registrada como documento aparte, con esa nota, para que nadie crea que
teniendo la GTA ya tiene el soporte fiscal. Se puede adjuntar al documento como
respaldo, y el módulo ya lo admite.

## 4 · Lo que el módulo ya tiene (cerrado el 2026-12-07)

- **Pantalla.** Emitir, listar, abrir, enviar al proveedor, anular con motivo,
  ver la historia y firmar. Los campos se derivan de las reglas que da el
  servidor, así que el día que un contador brasileño confirme el CFOP la
  pantalla cambia sola, sin tocar el frontend.
- **La carga de archivos.** PDF y fotos, con huella SHA-256 del archivo y
  rechazo del mismo archivo dos veces. En un entorno sin almacenamiento
  configurado **no registra la fila**: una fila que apunta a un archivo que no se
  guardó haría creer al documento que tiene su respaldo.
- **Firma.** El soporte entró en la lista de documentos firmables, con la misma
  celda del resto del ERP.

### La pregunta del GPS en las fotos: resuelta, y al contrario de lo que esperaba

Dejé abierto si se quitan los datos de GPS y fecha de las fotos JPG. Al escribir
la carga se resolvió: **un recibo de campo es una prueba.** Quitarle metadatos
cambia el archivo, y un archivo alterado —aunque sea para bien— ya no es el que
se tomó; la huella SHA-256 que se guarda no serviría de nada si lo que se
guarda no es lo que se recibió.

Así que **se conserva tal cual**. Si alguna vez hay que quitar los metadatos, el
camino correcto es guardar las dos cosas: el original intacto y una copia limpia
para compartir. No mutilar la prueba.

Si usted prefiere otra cosa, dígalo y se cambia — pero sabiendo que el precio es
el valor probatorio del adjunto.

---

# GOS-41 · Caja, egresos, caja menor y viáticos — preguntas para el dueño

Construido y funcionando: recibos de caja, comprobantes de egreso, caja menor
por área y legalización de viáticos. Los cuatro son el mismo objeto con dirección
distinta, así que están en un módulo.

Lo que falta son **decisiones de la empresa**, no código. La tabla de reglas está
**vacía a propósito**: una tabla vacía dice «falta decidir», un valor por omisión
diría «ya está decidido», y la diferencia importa el día que alguien rechace un
gasto citando un tope que yo me inventé.

## 1 · Los topes por categoría de gasto

Hoy un gasto con categoría entra **sin comprobarse contra ningún tope**, y el
sistema lo dice en la respuesta. Con una regla registrada, el gasto que la pasa
se rechaza citando la nota de la regla.

**Preguntas:**

- ¿Qué categorías de gasto maneja? Alimentación, alojamiento, transporte local,
  combustible, compras en finca, representación…
- ¿Cuánto es el tope de cada una, y por día o por evento?
- ¿Los topes son iguales para toda la empresa o cambian por área o por cargo?

## 2 · Desde qué monto hace falta autorización, y de quién

La estructura está (`requires_auth_above` y `authorizer_role`) y **no se usa
todavía**: hoy el comprobante de egreso y la legalización siempre piden
autorización, y la caja menor nunca.

**Pregunta:** ¿un gasto de caja menor de cien mil pesos necesita que alguien lo
firme, o solo desde cierto monto? Y si es desde cierto monto, ¿quién firma?

## 3 · El valor del fondo de caja menor de cada área

El fondo se abre con el monto que se entrega, y ese monto es el saldo inicial.
Falta saber **cuánto** lleva cada área y **quién responde** por él.

**Pregunta:** ¿qué áreas manejan caja menor, con cuánto, y quién es el
responsable de cada fondo?

## 4 · Qué pasa con un gasto rechazado

Hoy: el gasto rechazado **devuelve la plata al fondo** —si no lo hiciera, el
fondo quedaría descontado por un gasto que nadie aprobó y la próxima compra en
campo fallaría sin motivo visible— y el motivo le llega a quien lo cargó, que
puede corregirlo y volverlo a presentar.

Lo que **no** decidí: si un gasto rechazado definitivamente **lo paga la
persona**. Eso es un descuento de nómina o un cobro, y es otro documento con otra
autorización.

**Pregunta:** ¿un gasto que se rechaza y no se puede justificar lo asume la
empresa o se le descuenta a quien lo hizo?

## 5 · El reembolso: lo que se gastó por encima del anticipo

Hoy una legalización **no puede exceder el anticipo** que legaliza, y el mensaje
dice que el exceso se pide como reembolso aparte. Ese documento de reembolso
**no existe todavía**.

**Pregunta:** ¿quiere un tipo de documento de reembolso, o el exceso se maneja
como un comprobante de egreso normal a nombre del funcionario?

## 6 · Lo que el módulo ya tiene (cerrado el 2026-12-07)

- **Pantalla.** Cargar los cuatro tipos, ver los fondos con su saldo, cuadrar un
  fondo, presentar, autorizar, no autorizar con motivo, pagar y anular.
  Pensada para usarse **desde el campo**: «cargan en tiempo real casi todo»,
  dijo usted, y eso quiere decir de pie al lado de una tienda de pueblo con el
  teléfono. Por eso el formulario de gasto es corto y **el saldo que quedaría se
  ve antes de guardar**: de nada sirve enterarse de que no alcanza después de
  escribir todo.
- **Carga de adjuntos**, por el **mismo** endpoint que usa el documento soporte
  de compra. No una copia: se extrajo a `routes/_adjuntos.js` y lo usan los dos.
  Copiarlo habría sido la octava regla duplicada de este sistema, y en las siete
  anteriores siempre se quedó una copia sin el arreglo.

  Los **tipos** de adjunto sí son distintos por módulo: en un soporte de compra
  tiene sentido adjuntar una GTA; en un recibo de caja menor, no.

---

# Respuestas del dueño del 2026-12-07 (noche), aplicadas

## Brasil — tres preguntas contestadas y la cuarta, mejor

> «En Brasil compramos para exportar directamente. Entregan en zona de
> cuarentena y después exportar, entre 350 kilos en adelante. Todavía no tenemos
> contador, pero vamos a trabajar con sistema de facturación local de Brasil ya
> registrado allá, empresa local. Sede en São Paulo.»

Registrado en `dsc_jurisdiction_rules` como **confirmado**, no en un comentario:
una respuesta que solo vive en un comentario se pierde cuando alguien reescribe
el archivo.

| Regla | Valor |
|---|---|
| `UF_DE_OPERACION` | SP (São Paulo) |
| `DESTINO_DE_LA_COMPRA` | EXPORTACION |
| `PESO_MINIMO_KG` | 350 |
| `CFOP_LO_DETERMINA_EL_PROVEEDOR` | el sistema local de São Paulo |

**Y descartó los dos CFOP que yo había sembrado.** Ni 1.101 —compra para
industrialización o producción rural— ni 1.102 —compra para comercialización
interna— corresponden a comprar para **exportar**. Haber dejado uno de los dos
como valor por omisión habría puesto en un documento fiscal un código que no es
el de esta operación.

Siguen en la tabla, **renombrados** a `CFOP_REFERENCIA_*` y marcados sin
confirmar, para poder preguntarle al sistema local «¿usan uno de estos o otro?».

**Lo que queda abierto, y es corto:** preguntarle al sistema de facturación de
São Paulo qué CFOP usa para compra de ganado destinada a exportación. Es una
pregunta para ellos, no para el dueño.

## Caja Colombia — la corrección que le debo

> «La caja estándar Colombia desde lo mínimo hasta lo máximo recomendado.»

**NO existe una norma colombiana que fije un mínimo ni un máximo de caja menor**
para una empresa privada. Eso es política interna. Lo que la norma sí limita es
otra cosa: la **deducibilidad de los pagos en efectivo**, artículo 771-5 del
Estatuto Tributario.

Él pidió una recomendación, así que está en
`GET /cash-documents/expense-rules/recommended`, anclada a **UVT** —un tope en
pesos queda viejo cada enero—, con el razonamiento de cada cifra y marcada
`origin: RECOMENDACION`. **No se siembra sola:** una recomendación que aparece
sembrada se lee al mes siguiente como una decisión que alguien tomó.

| Qué | Recomendado | Por qué |
|---|---|---|
| Fondo por área | 20 a 100 UVT | Menos de 20 se agota en una semana y alguien pone de su bolsillo. Más de 100 deja demasiado efectivo en una sola persona. |
| Gasto individual | hasta 10 UVT | Muy por debajo de las 100 UVT del 771-5, así que la pregunta de la deducibilidad no se presenta nunca en caja menor. |
| Reponer | al quedar en 30 % | Un fondo en cero detiene la operación en campo y reponerlo toma un día. |

## El hallazgo que le sirve más que el tope

El límite individual de **100 UVT** para pagos en efectivo —$5.237.400 con la UVT
de 2026— **no aplica al sector agropecuario**: el **Concepto DIAN 010383 de 2026**
reconsideró la doctrina y precisó que los contribuyentes del parágrafo 5, entre
ellos el sector agropecuario, no están sujetos a ese tope individual.

Eso importa porque GLV paga ganado en efectivo en la finca. Bloquear esos pagos
habría trabado compras legítimas; ignorar el asunto habría perdido deducciones.
Así que el sistema **avisa y no bloquea**, y el aviso nombra la excepción.

Los topes **agregados** del artículo sí siguen aplicando, y las fuentes que
consulté discrepan en los porcentajes —35 %, 40 %, 45 %— así que **ningún
porcentaje está escrito en el código**: eso se calcula al cierre del año con el
contador, no al cargar un gasto.

**La UVT es una tabla, no una constante.** 2026 = $52.374 (Resolución DIAN 000238
de 2025), en firme. 2027 = $55.673 **propuesto y no en firme**: la DIAN publicó el
proyecto y el periodo de comentarios cerró el 4 de diciembre de 2026. Sembrar un
proyecto como si fuera norma es la clase de dato que después nadie revisa.
**Pendiente: confirmar contra la resolución definitiva.**

## El gasto sin autorización

> «Si no hay gastos autorizados, los paga quien gastó sin autorización como
> define la norma.»

Implementado: el rechazo con `sin_autorizacion: true` deja el gasto como **cuenta
por cobrar** a quien lo cargó, consultable en `GET /cash-documents/owed`. La plata
vuelve al fondo igual, porque el fondo no puede quedar descontado por un gasto
que nadie aprobó.

**Lo que NO hace, y hay que decirlo:** no descuenta de la nómina. En Colombia
descontar de un salario exige **autorización escrita del trabajador** (Código
Sustantivo del Trabajo), salvo los descuentos de ley. Un sistema que descontara
solo porque alguien marcó una casilla crearía un descuento ilegal, y el papel que
lo respalda sería este documento. El sistema registra la deuda y avisa; cobrarla
es un acto aparte.

Y es una **casilla aparte**, no se deduce del motivo escrito: un rechazo por
falta de un recibo no es lo mismo que uno por haber gastado sin permiso, y
confundirlos le cobraría a alguien por un papel que falta.

---

# GOS-44 · Retenciones — la decisión que le toca al dueño

## La tarifa está EN DISPUTA y no la fijé

El concepto que cubre la compra de ganado en pie está sembrado **inactivo y sin
confirmar**. Mientras siga así, el sistema no calcula ninguna retención y la
consulta de «retenciones que faltan» **dice que no se puede saber** en lugar de
decir que todo está bien.

Lo que encontré:

- La tarifa aparece como **1,5 %** sobre productos agropecuarios sin
  procesamiento industrial, con base mínima de **70 UVT** ($3.666.180 con la UVT
  de 2026). A opción del agente retenedor, no es obligatorio retener cuando el
  pago no supera 70 UVT.
- **Pero el régimen está en litigio.** El comunicado de prensa 070 de la DIAN
  describe la suspensión provisional del Decreto 572 de 2025 y dice que las bases
  y tarifas anteriores siguen aplicando desde el 8 de mayo de 2026 «hasta nuevo
  aviso». Otra fuente afirma que el Consejo de Estado revocó esa suspensión el 2
  de junio de 2026 con vigencia desde el 1 de julio. **Las fuentes no coinciden.**

Sembrar una tarifa en ese estado habría puesto en un certificado tributario un
número en litigio — y el certificado es el papel que el **vendedor** usa en su
declaración de renta.

**Preguntas:**

1. ¿GLV actúa como **agente retenedor** en las compras de ganado? Si sí, el
   módulo hay que activarlo; si no, el concepto se queda inactivo y ya.
2. ¿Qué tarifa y qué base confirma su contador, con el régimen como está hoy?
3. ¿Practican otras retenciones — reteICA, reteIVA — y en qué municipios?

Mientras eso no se confirme, lo que el módulo SÍ hace: registrar retenciones con
tarifa explícita, comprobar que base × tarifa dé el monto, impedir la misma
retención dos veces sobre el mismo documento, emitir certificados que agrupan por
sujeto y año, y avisar cuando una retención certificada se anula —porque el
certificado deja de corresponder y el vendedor lo está usando—.

## Dos defectos de alcance que encontró su propia prueba

Los dos salieron de que los números internos de documento de dos empresas se
pisaran. `source_id` es un autoincremento **por empresa**, así que la empresa A y
la empresa B tienen cada una su documento número 1.

1. **El `NOT EXISTS` de «faltantes» no comparaba la organización.** Una retención
   de la empresa A sobre su documento 1 hacía desaparecer de la lista el documento
   1 de la empresa B. Era el peor efecto posible: la empresa B **nunca** vería que
   le falta una retención, y esa consulta existe precisamente para que una
   retención olvidada no pase desapercibida.
2. **El índice único tampoco**, y eso era peor: no solo ocultaba el olvido,
   **impedía** que la segunda empresa registrara la retención que legalmente debe
   registrar.

Los dos quedaron con prueba de regresión.

---

# ENCARGO DEL DUEÑO — Portales de cliente y de proveedor

Recibido el 2026-12-08. **Orden explícita: hacerlo DESPUÉS de terminar todas las
tareas en curso** (defectos de seguridad pendientes y módulos contables).

Se registra acá y no solo en la conversación porque un encargo que vive en un
hilo de chat se pierde con el contexto, y este tiene varias partes.

## Lo que pidió, en sus palabras

> Portal clientes y proveedores: investiga qué tiene el portal actual y qué
> debemos agregar a cada portal, qué documentos normalmente se cargan, qué deben
> ver ellos, y qué comunicación deben tener con nosotros a través del portal de
> cada uno. Revísalos, corrígelos, complementa que tenga suficientes ítems cada
> uno. Proveedores que nos puedan cargar facturas y otros. Clientes poder
> compartirles información de su operación, sea exportación, importación,
> transporte, armado de puerto, etc. Que el número asignado —código cliente y
> proveedor— sea su usuario. Mejora todo, investiga y mejora esto.

## Las cinco piezas del encargo

1. **Inventario de lo que YA tiene cada portal.** No suponer: leer
   `routes/client-portal.js`, el frontend del portal y las pruebas de
   aislamiento, y escribir qué hay hoy.
2. **Carga de documentos por el proveedor**, facturas incluidas. Conecta con el
   documento soporte en adquisiciones y con el módulo de proveedores de
   contabilidad que el dueño pidió aparte.
3. **Información de la operación visible para el cliente**, en los cuatro tipos:
   exportación, importación, transporte y armado de puerto.
4. **Comunicación en los dos sentidos** por el portal, no por correo suelto.
5. **El código asignado como nombre de usuario.** Hoy el portal del cliente ya
   usa el código GLV como usuario (`routes/clients.js`, al activar el KYC
   vincula una cuenta CLIENT). Hay que comprobar si el de proveedor hace lo
   mismo, y unificarlo.

## Lo que NO se puede decidir sin preguntarle

Se anota para preguntar en bloque cuando toque el encargo, no antes:

- **Qué documentos exige GLV a un proveedor** y cuáles son obligatorios para
  poder facturar. Es una regla de negocio y de cumplimiento, no se inventa.
- **Qué puede ver un cliente de su operación y qué no.** Un expediente lleva
  costos, márgenes y datos de terceros; «información de su operación» no dice
  dónde está la línea.
- **Si un mensaje del portal obliga a respuesta**, con qué plazo y a quién
  escala si nadie contesta.
- **Si el proveedor puede corregir una factura ya cargada**, o si eso exige
  nota crédito como en el resto del sistema.

## Restricción técnica que ya está decidida

El envío de correo a `serviciosglvsas@gmail.com` y
`contabilidad@glvservicesexp.com` que el dueño pidió **necesita credenciales
SMTP**, y esas van en variables de entorno del servidor, nunca en el código.
Hasta que existan, el sistema registra el envío pendiente y no afirma que
entregó: la misma disciplina que ya tiene `notifyAgent`, que distingue
«el servidor SMTP aceptó» de «llegó al buzón».

---

# RESPUESTAS DEL DUEÑO — 2026-12-08

Nueve respuestas a las nueve preguntas abiertas. Se registran literalmente
porque varias traen regla de negocio nueva, y una regla que vive en un hilo de
chat se pierde con el contexto.

**Orden que dio: primero el alcance de organización en SST, después las
pantallas.** Eso invierte lo que yo había propuesto; manda él.

## 1 · Retención en la fuente: SÍ somos agentes de retención

> «Si hacemos retenciones en la fuente y otros. Retenemos desde el 1% hasta el
> 14% depende del asunto y categoría del proveedor o cliente o servicio. Según
> la regla.»

**Queda confirmado que GLV es agente retenedor.** El rango es 1% a 14% según
concepto y categoría del sujeto.

**Lo que NO queda resuelto:** la tabla concepto→tarifa→base. El dueño no la
tiene a mano. Hay que investigarla y presentarla **para que su contador la
confirme**, y sembrarla con `confirmed = 0` —la columna ya existe en
`rt_concepts` justamente para esto—. Un certificado de retención lo usa el
VENDEDOR en su declaración de renta: una tarifa que yo investigue y nadie
confirme no puede salir impresa como confirmada.

## 2 · Caja: categorías por investigar, y un mecanismo para lo que falte

> «Es muy amplia no la tengo toda, investiga que en internet encuentras todas
> las categorías y agrégalas, manejamos todas y no podemos dejar por fuera
> ninguno. Agrega un menú desplegable por categoría y un menú desplegable por
> motivo, adicional un menú para asignar rango del gasto —ejecutivo, operativo,
> logístico—, tipo de gasto, y agregar otro si este no aparece en el menú que se
> pueda agregar, así el sistema va tomando esos nuevos datos para una
> actualización.»

Lo que pide, en cuatro ejes desplegables:

1. **categoría** del gasto
2. **motivo**
3. **rango**: ejecutivo / operativo / logístico
4. **tipo de gasto**

Más un **«otro»** que permita agregar un valor nuevo, y que el sistema lo
acumule para revisarlo después.

**Lo que hay que decirle, y no es una objeción al encargo:** «no podemos dejar
por fuera ninguno» no se puede garantizar investigando. Ninguna lista de
categorías de gasto está completa, y una que lo parezca envejece. El mecanismo
de «agregar otro» que él mismo pide ES la respuesta correcta a eso: la lista
arranca con lo que se investigue y crece con lo que la operación encuentre.

Lo que sí hay que cuidar: un «otro» libre degenera en cincuenta formas de
escribir «combustible». Los valores nuevos tienen que entrar como PROPUESTOS y
que alguien los apruebe para que pasen al menú, o el menú deja de servir para
agrupar.

## 3 · Anticipos y FLOTA GLV — dos modelos distintos

> «Esta bien la descripción, eso es para vehículos propios, debe quedar como
> flota GLV. Asignar un código a cada vehículo de la flota, sea cual sea el tipo
> de carro. Para terceros si solo es anticipo valor flete total incluye todo y se
> da un anticipo de ruta con excedente después de cumplido, esto funciona de esta
> forma. Así que debes complementar para flota propia o alquilada: debemos darles
> combustible, peajes, mantenimiento, pagar conductor, y si es alquilado pagar el
> alquiler. Si es propio debemos tener claro que sea propio sin deuda o se paga
> cuota mensual del carro.»

Esto resuelve la contradicción que yo había encontrado entre la lista
`COMBUSTIBLE/PEAJES/VIATICOS` y la estructura de la tabla. **Son dos modelos y
el sistema tenía uno solo:**

**A · Transportador TERCERO**
- valor del flete total, que **incluye todo**
- anticipo de ruta
- excedente se paga **después de cumplido**
- la lista de conceptos de gasto NO aplica acá

**B · FLOTA GLV (propia o alquilada)**
- GLV entrega: combustible, peajes, mantenimiento, pago del conductor
- si es **alquilada**: además el alquiler
- si es **propia**: hay que saber si está libre de deuda o si paga **cuota
  mensual del vehículo**
- acá sí aplican los conceptos de gasto

**Y un requisito nuevo:** cada vehículo de la flota lleva un **código**, sea cual
sea el tipo de carro.

## 4 · Expediente cerrado — NO ENTENDIÓ LA PREGUNTA

> «No tengo esa información porque no tengo operaciones actuales, vamos a
> empezar y no comprendo a qué hace referencia.»

La pregunta estaba mal formulada por mí. Hay que reexplicarla en términos de
operación, no de sistema. Mientras tanto, el valor por omisión seguro es
**bloquear la escritura sobre un expediente cerrado y permitir reapertura
registrada por alguien autorizado**: es el que no permite reescribir la historia
y el que se puede revertir si él prefiere otro.

## 5 · Calendario de festivos: SÍ, completo

> «Si, cárgalo completo para tener fechas claras. Resalta los festivos como
> alerta no de festivo.»

Cargar el calendario de festivos de Colombia completo. Y cuando una fecha o un
plazo cae en festivo, **que salga como ALERTA** y no como una etiqueta pasiva de
«festivo»: el punto es que la persona lo note.

### HECHO en GOS-61

**No se cargó: se calcula.** Una tabla de fechas por año envejece —alguien tiene
que cargarla cada diciembre, y el año que se olvide el sistema dirá que no hay
festivos y calculará mal todos los plazos, en silencio—. La regla colombiana es
determinista: Ley 51 de 1983 (Emiliani) traslada doce festivos al lunes
siguiente, y cinco se derivan de la Pascua, que se calcula con el algoritmo
gregoriano anónimo. `backend/utils/festivos.js`.

Lo que el cálculo no puede saber —un decreto que declara un festivo nuevo, o un
día que deja de serlo— se carga en `cal_holiday_exceptions` **con su fuente
obligatoria**: un día festivo sin fuente es un plazo legal movido por nadie sabe
quién.

Resaltado como alerta, tal cual se pidió: `CalendarioFestivos.jsx`, en el panel
de gestión, con borde y fondo de aviso y no de celebración, y los días ya
pasados apagados para que el aviso siga significando algo.

**Lo que esto desbloqueó, que es el motivo real:** el plazo del reporte de un
accidente a la ARL son dos días HÁBILES. El sistema decía «vence en 2 días
hábiles» y dejaba la cuenta al lector. Un accidente el miércoles 1 de abril de
2026 vence el **martes 7**, no el viernes 3: contado en días corridos el sistema
habría marcado como vencido un reporte hecho el lunes, que estaba en plazo.

**Tres cosas que encontré y no esperaba:**

1. **San Pedro y San Pablo y el Sagrado Corazón caen el mismo lunes algunos
   años** —el 30 de junio de 2025, o sea el año pasado—. Esos años tienen 18
   celebraciones en 17 días, un festivo menos. Pasa 18 veces en 97 años, siempre
   el mismo par. Mi primera versión del servicio armaba un Map por fecha y
   **perdía uno de los dos nombres en silencio**.
2. **Tenía el traslado de los tres festivos de Pascua aplicado a mano** (+43,
   +64, +71 en vez de los nominales +39, +60, +68). Las fechas salían bien por
   casualidad del calendario, no por la regla, y el sistema no podía decir que
   el Sagrado Corazón se celebra un viernes. Corregido y comprobado: no movió
   ninguna fecha en 117 años.
3. **Un defecto de zona horaria DORMIDO en el alta de clientes.** Corriendo la
   suite entera en `Asia/Tokyo` para verificar el calendario, tres pruebas de
   alta fallaban. La causa: `expires_at` se guarda en UTC sin la marca de zona
   —«2026-12-08 14:30:00»— y `new Date(...)` lo lee como hora LOCAL del
   servidor. En Tokio el código de verificación nacía vencido; **en Bogotá vivía
   cinco horas de más**, que es la dirección peligrosa. Dos sitios en
   `routes/registration.js`. No se ve en un servidor UTC, que es donde corre
   esto hoy: está dormido hasta que alguien cambie la zona del contenedor.
   Cerrado con `fecha.instanteDe` y un detector permanente para la clase.

## 6 · Faltantes: quién responde, y la tolerancia CERO en unidades

> **CERRADO (verificado en el código el 2026-12-14).** Esta sección describía
> las dos reglas como pendientes y las dos están implementadas desde GOS-59. Se
> anota porque un defecto cerrado que un documento sigue dando por abierto
> cuesta el tiempo de ir a mirar, y la próxima vez puede costar que alguien lo
> «arregle» de nuevo encima. Es la tercera vez que este repositorio lo paga.
>
> - **Regla B, tolerancia cero en carga contada:** `services/controlTower.js`,
>   con el caso del dueño citado al lado. Si quien registra la novedad teclea el
>   porcentaje del contrato, el sistema **no lo aplica y lo dice**: «una unidad
>   no se evapora». Con 680 sacos y un 1 % pactado, la versión anterior
>   declaraba no reclamable un faltante de seis sacos, en cada despacho.
> - **Regla A, quién responde según dónde se detectó:** el responsable se deduce
>   del lugar y viaja como `responsable_sugerido`. Y **no sobrescribe lo que
>   escribió una persona** —`services/entityCreate.js`—, que es lo correcto: el
>   sistema sugiere, no decide por encima de quien estuvo ahí.


> «Si es en bodega cliente, si es transporte transportadora, para reclamos e
> informes. Recuerda que hay despachos que son 680 sacos y deben llegar 680, si
> no llegan este faltante responde la transportadora.»

Dos reglas:

**A · Quién responde depende de DÓNDE se detectó**
- en bodega del cliente → el cliente
- en transporte → la transportadora

**B · La carga contada por UNIDADES no tiene tolerancia de merma**
680 sacos despachados son 680 sacos entregados. El faltante lo responde la
transportadora, completo, sin tolerancia.

Eso es distinto de la carga a granel, donde la merma por peso sí existe. **El
sistema tiene que distinguir las dos**, y hoy no lo hace: aplica una tolerancia
porcentual a todo. Aplicarle 1% a 680 sacos sería regalarle 6 sacos a la
transportadora en cada despacho.

## 7 · Tarjeta profesional: SÍ, y además certificados adicionales

> «Si hay que hacerlo, como también tener espacio para registrar otra tarjeta de
> experto, certificados adicionales que le den relevancia a lo que hace. Esto con
> los profesionales zootecnistas, experto en auditoría y otros relevantes.»

En el perfil del profesional:
- tarjeta profesional
- **otras** tarjetas o credenciales de experto
- certificados adicionales que acrediten lo que hace

Aplica a veterinarios, zootecnistas, auditores y cualquier perfil cuya firma o
dictamen tenga peso.

### HECHO en GOS-62

`prof_credentials` en el perfil de cada persona, con las tres cosas separadas:
la **tarjeta profesional** y la **tarjeta de experto**, que habilitan a firmar, y
los **certificados** y **acreditaciones**, que acreditan sin habilitar. Las
listas de tipos y disciplinas son tablas, no código, y se les puede agregar desde
la pantalla —lo nuevo entra marcado como `PROPUESTO`, usable desde ya, y
dirección decide después si se vuelve oficial: es la misma forma que pidió para
los gastos—.

**El defecto que cerró, que era el motivo:** el dictamen veterinario pedía el
número de tarjeta en el cuerpo de la petición y lo guardaba sin comprobar nada.
Un dígito mal copiado viajaba al documento con el que un lote embarca. Ahora el
número sale de la credencial registrada **y verificada**, y aunque quien llame
mande otro, gana el registrado.

**La pieza que hace que esto sirva es la verificación por OTRA persona.** Una
credencial registrada dice «esta persona afirma tener esto»; una verificada dice
«otra la cotejó contra el registro del gremio». Solo la segunda habilita a
firmar, la verificación exige decir **contra qué** se verificó, y nadie puede
verificar la suya propia —lo encontré probándolo: el veterinario podía
verificarse a sí mismo, y eso habría hecho que el dictamen presentara como
comprobada una licencia que nadie miró—.

### PREGUNTA PENDIENTE que no contesté por mi cuenta

**¿Una credencial vencida, o sin verificar, debe IMPEDIR firmar un dictamen?**

Hoy **avisa y no bloquea**, y el aviso dice exactamente qué falta —sin
registrar, sin número, sin verificar o vencida—, que son cuatro arreglos
distintos. No bloqueo porque es una regla del negocio y usted dijo «no asumas
reglas sin antes preguntar»: bloquear por una regla que no puedo citar dejaría un
embarque sin dictamen, que es peor que un dictamen con un aviso.

Si la respuesta es que sí debe bloquear, hace falta saber **qué pasa con el
embarque mientras la credencial se renueva**: ¿lo firma otro?, ¿espera?

## 8 · Desactivar un usuario — NO ENTENDIÓ LA PREGUNTA

> «No comprendo esta pregunta a qué hace referencia.»

También mal formulada por mí. Hay que reexplicarla sin vocabulario de permisos.

## 9 · Galería de imágenes: acceso restringido

> «Aquí haz lo mejor posible, pero esta galería solo algunos perfiles deben tener
> acceso. El resto solo recibir las imágenes en los documentos que emiten, pero
> la galería solo quien la carga y el super usuario. Determina lo mejor.»

Decisión del dueño:
- **la galería** la ve quien la carga y el super usuario
- **todos los demás** no ven la galería; reciben las imágenes **dentro de los
  documentos que emiten**

**HECHO (2026-12-09, GOS-141).** `GET /images` devuelve solo lo que cargó quien
pregunta, y todo al superusuario. Hacía falta una columna que la tabla no tenía
—quién cargó cada imagen— y de ahí venía el «determina lo mejor».

**Y mi propia advertencia resultó falsa.** Acá yo había escrito: «cuidado,
cerrarla de golpe deja pantallas en blanco si algún panel la consulta para
mostrar logos». Fui a medirlo antes de frenarme: en todo el frontend hay **un
solo consumidor** —la pantalla de la propia galería— y **ningún panel la usa para
logos**. El membrete y el logo de los documentos salen de la sede
(`legal_entities`), que es otro camino y sigue abierto, así que la otra mitad de
su respuesta ya estaba cumplida.

Las imágenes cargadas antes de que existiera la columna quedan **sin autor**, y
entonces las ve solo el superusuario. No se las atribuí a nadie: inventarle un
dueño a una imagen para que alguien la siga viendo es una suposición que después
nadie puede deshacer.

Queda **una** pregunta suya, más chica: la función `IMAGENES_CONSULTA` concede
también **EXPORTAR**, y no existe ninguna exportación de la biblioteca. O se
retira ese verbo del catálogo, o se construye lo que su nombre promete.

---

## GOS-108 · Lo que el alcance del inventario dejó abierto

Cerrado en GOS-108: la bodega, el artículo, el movimiento, la solicitud de
compra, la orden y la recepción tienen `organization_id` y todas sus consultas
lo filtran. Queda esto, dicho y no disimulado:

### a. `warehouses.code` e `inventory_items.sku` son UNIQUE GLOBALES

No por empresa. Dos empresas del grupo no pueden tener cada una su bodega
«BOD01», y el 409 revela que el código ya existe en otra. Cambiar un `UNIQUE`
en SQLite obliga a **reconstruir la tabla con los datos dentro**, así que es una
migración propia y no entra dentro del commit de otra cosa.

Lo mismo aplica a `purchase_requests.code`, `purchase_orders.code` y
`goods_receipts.code`, aunque ahí el consecutivo global molesta menos: un
número de orden que no se repita en todo el grupo es defendible.

### b. Las tablas cuyo esquema vive dentro de un archivo de ruta

GOS-108 sacó el esquema del inventario de `routes/procurement.js` a
`db/schema/procurementInventory.js`, y eso **cerró de paso** la deuda anotada en
`services/supplierInvoices.js`: `purchase_orders` ya existe cuando se carga el
esquema, así que la factura de proveedor puede tener por fin llave foránea a la
orden en vez de una comprobación en el servicio.

Agregar esa llave sigue siendo una migración —otra reconstrucción de tabla— y
quedan **las demás tablas en la misma situación**, en los otros archivos de
ruta. El inventario de las diecinueve está arriba, en su propia entrada.

### c. El resto del tablero ejecutivo

`GET /reports/executive` ya acota el inventario y las compras. **No acota**
`operational_alerts`, `tasks` ni los conteos que cuelgan de ellas: esas tablas
no tienen columna de organización todavía, así que las alertas y las tareas
abiertas de todo el grupo se siguen viendo en un solo tablero. Es la misma
clase de fuga, en tablas que aún no entraron.

---

## GOS-109 · Lo que el alcance del documento comercial dejó abierto

Cerrado: `commercial_documents` y `legal_entities` tienen alcance de empresa, y
las dos están registradas, así que la detectora estricta exige el filtro en
cada consulta nueva que las toque.

### a. Una sola persona que facture por las tres empresas

Hoy no se puede: la sede es la empresa del grupo, así que emitir con la sede de
Miami es actuar como Miami, y para eso el usuario tiene que ser de Miami. Las
dos salidas son un usuario por empresa, o marcar a esa persona como operador de
plataforma, que es la columna que cruza la frontera a propósito y queda
registrada en cada consulta que cruza.

**No lo decidí yo**: si el dueño quiere que una sola persona facture por las
tres, es una decisión suya y hay que preguntarla. Lo que no se puede dejar es
que cruce sin que nadie lo haya decidido, que es como estaba.

### b. `document_number` sigue siendo un consecutivo global del grupo

A diferencia del código de bodega, acá es defendible: un número de documento
que no se repita en todo el grupo evita que dos empresas emitan la misma
referencia. Queda anotado para que sea una decisión y no un accidente.

---

## GOS-112 · Los dos ejes de acceso del navegador, sin unificar

`App.jsx` decide qué pantalla pinta con un conjunto de ROLES —`isDirector`,
`isAdmin`, `hasFinanceAccess`, `hasAuditAccess`, `hasSupplyAccess`,
`GOS_ROLES`— y el servidor decide con el eje ADITIVO: módulo más acción, más
el cargo. Son dos verdades sobre el mismo acceso.

Hoy, cuando el cargo concede el módulo y el rol no está en el conjunto, la
pantalla **dice por qué** y qué pedir, en vez de quedarse en blanco —que era el
defecto, y está cerrado con prueba—. Pero el acceso sigue decidiéndose dos
veces.

**Lo que falta, y por qué no lo hice dentro de este commit:** quitar las
guardas del navegador y dejar que cada pantalla muestre lo que el servidor
responda. No se puede hacer a ciegas: hay que comprobar, pantalla por pantalla,
que su ruta está acotada con el mismo criterio que la guarda que se quita. Una
guarda de navegador retirada sobre una ruta que no comprueba nada es una fuga,
no una simplificación.

Mientras tanto, la detectora `tests/vista-nunca-en-blanco.test.js` impide que
vuelva a aparecer una vista que niega sin explicar.

---

## GOS-158 · Dos caminos para firmar, y la regla seria vivía en el que no tiene pantalla

### Cómo apareció

Iba a construir la pantalla de `POST /sst/sign`, que estaba en la lista de
endpoints de escritura sin pantalla. **Antes de escribirla fui a ver si la firma
ya tenía pantalla por otro lado**, y sí: `frontend/src/components/Firmas.jsx`
usa `POST /firmas/firmar`. Los dos llaman a `fm.firmar`.

Si hubiera escrito la pantalla sin mirar, hoy habría **dos pantallas para
firmar**, cada una con su propio juego de reglas. La deuda de pantallas mide
endpoints sin pantalla, y no sabe distinguir un hueco de un duplicado.

### Las tres diferencias que tenían

| | `/sst/sign` | `/firmas/firmar` (la que tiene pantalla) |
|---|---|---|
| Cargo verificado en permiso de alturas | lo IMPONE por tipo | lo recibe **del cuerpo**, omisión **falsa** |
| `signed = 1` en entrega de dotación | sí | **no** |
| Nombre en la bitácora | `SST_SIGN` | `FIRMA_REGISTRADA` |

La primera es la grave: la guarda que GOS-38 construyó —«en un permiso de
alturas la firma es lo único que separa a alguien de subirse a un andamio»—
**no se aplicaba nunca en la práctica**, porque la única ruta que la aplicaba es
la que nadie puede usar.

### El arreglo

Las dos reglas se mudaron a `fm.firmar`, que es por donde pasan las dos rutas.
El indicador del cuerpo se conserva y **solo puede apretar**: una pantalla puede
pedir más rigor del que el tipo exige, ninguna puede pedir menos. Un indicador
que afloja una regla es la regla que no existe.

### Lo que queda como DECISIÓN del dueño, no como deuda técnica

**`POST /sst/sign` se conserva.** Lo único que no puedo saber es quién la está
llamando, y retirarla rompería a ese cliente sin avisar. Ahora que no tiene
regla propia no hay nada que se pueda desincronizar, así que el costo de dejarla
es un camino de más y no una regla de menos.

Si el dueño quiere una sola puerta, se retira en dos líneas.

### Y la tercera diferencia sigue abierta a propósito

Los dos nombres de bitácora —`SST_SIGN` y `FIRMA_REGISTRADA`— **no los unifiqué**:
hay registros históricos con los dos, y renombrar uno dejaría la bitácora
diciendo que esas firmas no ocurrieron. Lo que hace falta es que quien consulte
busque los dos, y eso es trabajo de la pantalla de auditoría, no del registro.

---

## GOS-159 · La vecindad de 25 líneas acepta un vecino ajeno

### Qué es

La detectora estricta de fugas da una consulta por acotada si ve un
constructor `filtro(` o `filterFor(` a menos de 25 líneas. Ese constructor
**puede ser de otro manejador**. Lo encontré porque
`POST /sst/activities/:id/execute` buscaba `WHERE id = ?` a secas y la
detectora la daba por buena: el `filtro(req)` que la salvaba estaba diecisiete
líneas arriba, en el manejador vecino.

### La población, medida

| | |
|---|---|
| Consultas que pasan **solo** por la vecindad | **102** |
| De esas, con `WHERE id = ?` (el id viene de la petición) | **8** |
| Fugas vivas entre esas ocho | **2** |
| Correctas, hoy con marca y motivo | **6** |

Las dos fugas quedaron cerradas en este commit. Las seis correctas llevan la
marca `ALCANCE COMPROBADO ARRIBA` con el motivo escrito en el sitio.

### Lo que queda, y por qué no lo hice ahora

Las **94 restantes** son hijas consultadas por el id de su padre
—`WHERE operation_id = ?`, `WHERE document_id = ?`—, que es la forma legítima.
Apretar la regla de vecindad las marcaría todas, y revisar 94 sitios es un
trabajo con su propia medición, no una línea en un commit sobre otra cosa.

Lo que sí entró es una **regla nueva** que ataca la forma peligrosa sin tocar la
legítima: una consulta `WHERE id = ?` sobre una tabla acotada necesita el
alcance **en su propio SQL** o una marca con motivo. La vecindad no le sirve.

Un detector que marca código bueno es un detector que alguien apaga.

---

## GOS-161 · El barrido de las 94 quedó cerrado, y `dispatch_sheets` necesita su columna

### El barrido, medido

| Barrido | Criterio | Sospechosas | Fugas |
|---|---|---|---|
| Estrecho (GOS-159) | `WHERE id = ?` | 8 | 2 |
| Estrecho (GOS-161) | `req.` literal en el argumento | 2 | 1 |
| Ancho (GOS-161) | variable asignada desde `req.` arriba | 8 | 1 |

Las 94 están cubiertas: las que reciben la llave de la petición quedaron
revisadas una por una, y las demás —hijas leídas por el id de su padre ya
comprobado— llevan la marca con su motivo o están acotadas. Las dos reglas
nuevas de `tests/tenant-isolation.test.js` impiden que entre una nueva.

### Lo que queda, y es de esquema

`dispatch_sheets` **no tiene columna de empresa**. Hoy se acota por la visita
del camión, y eso funciona porque la ruta de creación EXIGE la visita
(`VISIT_REQUIRED`). Pero las tres llaves foráneas de la tabla —visita, orden de
cargue, tiquete— son **nulables** en el esquema: el alcance depende de una
validación de ruta y no de la forma de los datos.

Lo correcto es darle su propia `organization_id`, como a las doce tablas que la
recibieron en la fase de aislamiento, con backfill desde la visita. No lo hice
en el mismo commit que cierra la fuga porque es un cambio de esquema con
migración, y mezclarlo habría dejado dos cosas a medias en vez de una cerrada.

Mientras no la tenga: **si alguien quita el `VISIT_REQUIRED`, la fuga vuelve y
la detectora no lo va a notar**, porque la consulta seguirá teniendo su JOIN.
Eso es lo que hace falta escribir acá y no en un comentario del código.

### CERRADO en GOS-162

`dispatch_sheets` y `exit_passes` tienen su propia `organization_id`, rellenada
desde la visita para lo que ya existía y registrada en `ORG_SCOPED` para que las
detectoras las vigilen. El alcance ya no depende de que la ruta exija la visita,
y hay prueba de lo contrario de antes: se le quita la visita a una planilla y su
dueña la sigue viendo —con el JOIN de GOS-161 habría desaparecido para todos—.

`exit_passes` entró junto con ella aunque no tenía fuga: es la hija hermana de
la misma visita y con la misma forma, y dejar una con columna y la otra sin ella
es la media regla que este sistema ya pagó muchas veces.

---

## GOS-164 · `users` no está en el registro de alcance, y es la tabla base

### El hallazgo, medido

`users` **tiene** `organization_id` y **no está** en `ORG_SCOPED`. La detectora
estricta solo examina las tablas del registro, así que la tabla de la que sale
la empresa de todos los demás era la única que nadie vigilaba.

| | |
|---|---|
| Consultas que tocan `users` | **143** |
| Por JOIN (traen el nombre de alguien) | 51 |
| Directas | 92 |
| Directas **sin alcance** | **76** |

### Lo que se cerró ahora

La **enumeración**, que es donde el directorio se filtra de verdad:

- `GET /users` devolvía nombre, usuario, cargo y **correo** de la gente de las
  tres empresas. Acotado.
- `PATCH /users/:id/active` desactivaba a alguien de otra empresa y contestaba
  `{ok:true}`. Acotado, con 404 y no 403.
- `GET /suppliers` entregaba el listado completo a un usuario sin empresa,
  porque el `1=1` de `filtroDeActor` —correcto para una llamada sin actor— es un
  hueco cuando el actor existe y está mal configurado. Guarda puesta.

### Lo que NO se hizo, y por qué

Registrar `users` en `ORG_SCOPED` pondría roja la detectora en esas 76
consultas. La mayoría son legítimas: buscar a UNA persona por su id para poner
su nombre en una firma, comprobar una contraseña, leer el cargo de quien
aprueba. Revisarlas una por una es un proyecto con su propia medición, y el
patrón de esta sesión dice que de cada ocho revisadas salen una o dos fugas
reales.

**Mientras no esté registrada, ninguna detectora vigila la tabla base del
modelo de alcance.** Eso es lo que hace falta escribir acá.

### Y una decisión del dueño que apareció en el camino

Seis consultas buscan personas **por cargo** para avisarles, sin mirar la
empresa. Acotarlas significa que si una empresa no tiene a nadie en ese cargo,
el aviso no le llega a nadie. Está en `docs/PREGUNTAS_ABIERTAS.md` como la 12.

---

## GOS-165 · Las enumeraciones de `users`, cerradas; la tabla sigue sin registrar

### Lo que se probó y se descartó

Registrar `users` en `ORG_SCOPED`: **cuatro detectoras en rojo y 76 consultas
directas**, de 143 que tocan la tabla. La mayoría legítimas —buscar a UNA
persona por su id— y el cambio toca el inicio de sesión y la comprobación de
contraseña, donde un error deja a todos afuera. No es un arreglo al paso.

### Lo que se hizo en su lugar

Medir la forma **peligrosa**: la ENUMERACIÓN. Una consulta que busca a una
persona por su id no es un directorio; una que devuelve varias, sí. Son **trece**
en todo el sistema.

| Qué | Cuántas | Qué se hizo |
|---|---|---|
| Directorios completos | 2 | acotados |
| Selector de asignación de leads | 1 | acotado |
| «A quién avisarle» por cargo | 6 | marcadas — **pregunta 12 del dueño** |
| Guardas del catálogo de cargos | 2 | marcadas: acotarlas sería un defecto |
| Motor de segregación de funciones | 1 | marcada: revisa el sistema entero |
| Conteo del respaldo | 1 | archivo ya exento por definición |

`tests/tenant-isolation.test.js` tiene la regla permanente, medida en las dos
direcciones.

### Lo que QUEDA abierto, y es importante

La regla nueva **no cubre** las búsquedas por id. La regla de GOS-161 —que sí
mira un id venido de la petición— solo se aplica a tablas **registradas**, y
`users` no lo está.

Entonces: **una ruta que reciba un id de usuario de la petición y devuelva su
nombre o su correo sigue sin vigilancia.** `routes/data-scope.js:49` tiene esa
forma. No es un directorio —devuelve una persona— pero con un bucle de ids es un
directorio lento.

Cerrar eso de verdad exige registrar la tabla y revisar las 76. Es el proyecto
pendiente y la razón por la que esta línea está escrita acá.

---

## GOS-167 · `users` quedó REGISTRADA. Lo que queda es la deuda de los arneses

### El proyecto que llevaba tres ciclos aplazado, cerrado

`users` está en `ORG_SCOPED`. Lo que me hacía aplazarlo era el miedo a romper el
inicio de sesión, y resultó infundado: **registrar la tabla no cambia la
conducta** —`ORG_SCOPED` lo leen las detectoras y `assertOwned`, que no tiene un
solo llamador vivo—. Lo comprobé antes de tocarla.

### El triaje, de 90 a 0

| Paso | Marcadas |
|---|---|
| Al registrar la tabla | ~90 |
| Quitando la herencia por `created_by` | 49 |
| Quitando el `JOIN users` que solo trae un nombre | 22 |
| Exentando `auth.js` y `profile.js` (categorías completas) | 19 |
| Marcadas una por una, con su motivo | 3 fugas + 16 marcas |

Las tres fugas: borrar permanentemente a alguien de otra empresa, firmar a
nombre de una persona ajena, y pedirle firma a una persona ajena.

### Lo que QUEDA, y está ratcheteado

**47 sitios de siembra en 31 archivos de prueba** crean usuarios sin empresa.
La detectora de arneses los cubre desde ahora, y están en `USERS_PENDIENTES`
—por archivo, no por línea, porque un número de línea se mueve—. La lista **solo
puede encoger**: hay una prueba que falla si un archivo ya dejó de sembrar sin
empresa y sobra en la lista.

No los arreglé en el mismo commit por tamaño: son 47 ediciones que necesitan
cada una la empresa correcta de su caso. En GOS-166 arreglé cuatro de esos
archivos y cada uno pidió entender qué esperaba su prueba.

### CERRADO en GOS-168 · la deuda quedó en cero

Los 48 sitios de los 32 archivos quedaron con su empresa, y la lista
`USERS_PENDIENTES` **se eliminó entera**: una lista vacía es un sitio donde
alguien vuelve a escribir un nombre «mientras arregla algo».

Lo que la bajada destapó, y es lo que vale de haberla hecho: **nueve pruebas
afirmaban un formato de consecutivo que solo sale cuando el usuario no tiene
empresa**. Esperaban `DSP-2026-00001` y el código real de un usuario bien
configurado es `DSP-GLV-2026-00001`, porque la serie es por empresa desde
GOS-126. Esas nueve habían fijado como formato del sistema el formato de un
defecto de configuración. Ahora exigen el segmento de la empresa.

---

## GOS-173 · La cifra de pantallas que yo reporté estaba inflada

Vengo reportando el trinquete de endpoints sin pantalla como si cada número
fuera deuda: 50 → 42 → 38 → 34 → 30 → 27 → 24. **No lo era.** De esos 24, SIETE
**no deben tener pantalla nunca**, y seguían contados como si algún día hubiera
que construirlas:

- los tres `/registration/*` y `/cotizacion/request`, que son públicos y sin
  sesión: su «pantalla» es el formulario público, no un módulo del menú;
- `/quotes/intake`, que entra con llave de puente desde otro sistema;
- `/sst/sign`, duplicado documentado que firma por el camino de `/firmas`;
- `/backup/restore/:encodedKey`, que responde **501 NO IMPLEMENTADO** con las
  instrucciones manuales — restaurar un respaldo desde un botón del navegador
  es justo lo que no se quiere.

Un número que mezcla «falta construir esto» con «esto no se construye» no sirve
para decidir nada, y empuja a cerrar la cuenta construyendo pantallas que nadie
debe usar. Ahora son **dos listas**: `SIN_PANTALLA` (deuda real) y
`SIN_PANTALLA_A_PROPOSITO`, que es un mapa `{endpoint: motivo}` donde el motivo
es texto y tiene que explicar algo —hay prueba de que un endpoint no puede estar
en las dos listas, de que los deliberados siguen sin pantalla, y de que un
motivo de menos de 40 caracteres no pasa: «porque sí» no es un motivo—.

Deuda real: **15** (24 menos los siete deliberados, menos los dos que esta
pantalla cerró).

**Y aquí me equivoqué otra vez, en el mismo sitio.** El commit de GOS-173 dice
«seis» y «deuda real 16», y la lista que él mismo enumera tiene siete entradas:
los tres de registro son tres, no uno. O sea que en el ciclo cuyo punto era que
mi cuenta estaba inflada, volví a contar a mano y volví a inflarla en uno. La
cuenta que vale es la que saca la prueba del código, no la que yo escribo en
prosa: `SIN_PANTALLA` tiene 15 entradas y `SIN_PANTALLA_A_PROPOSITO` tiene 7.
De aquí en adelante la cifra del informe sale de contar las listas, no de
restar de memoria.

### Hallazgo al medir: se puede conceder un alcance que nadie consulta

`POST /data-scope/grant` acepta **cualquier** nombre de módulo. Pero el motor
solo consulta el alcance de los módulos de `UMBRAL_POR_MODULO`, que hoy son
`finance` y `operations`. Conceder «ver todas las operaciones del área» para el
módulo `clientes` **se guarda y no hace nada**: ni amplía ni restringe, y la
consulta de `/of/:userId` tampoco lo devuelve, así que no hay forma de ver que
quedó escrito.

Lo encontré porque mi propia prueba lo sufrió: sembré la concesión en
`clientes`, no apareció en la respuesta, y el defecto parecía ser de la
pantalla. La pantalla no lo permite —el desplegable de módulos sale de la
respuesta del servidor, no de una lista escrita a mano—, pero la API sí.

No lo cierro en este ciclo porque hay dos salidas y no son equivalentes:
rechazar un módulo fuera de la lista, o devolver también los módulos sin umbral
para que la concesión se vea aunque no decida nada. La primera es más honesta;
la segunda no rompe a quien ya tenga filas escritas así. Hay que mirar primero
si existen.

---

## GOS-174 · La pantalla de agro, y dos respuestas que dicen «bien» sin serlo

Cierra `POST /agro/price-by-presentation` y `POST /agro/check-specs`. Deuda real
de pantallas: **13** (contadas de las listas, no restadas de memoria).

Lo que vale de este ciclo no es la pantalla, son dos respuestas que ya estaban
y que leídas de corrido engañan:

**«Conforme» sin haber comparado nada.** `checkSpecs` de un producto sin
especificación declarada devuelve `{ ok: true, conforms: true, checked: 0 }`.
Eso se lee como un lote aprobado, y lo que pasó es que no había contra qué
compararlo. **Hoy solo 3 de los 27 productos tienen especificación**, así que es
el caso de la gran mayoría. Un análisis fuera de especificación es un rechazo en
puerto: la pantalla no pinta verde con cero parámetros comparados, lo pinta como
«no hay especificación declarada» y dice que eso no es una aprobación.

**Y `SIN_DATO` no cuenta para el veredicto.** Un análisis que trae un parámetro
de cinco vuelve «conforme», porque los que faltan salen `SIN_DATO` y no pesan.
La pantalla cuenta cuántos quedaron sin dato y lo dice sobre el resultado.

**Una presentación inservible responde 200.** Con `kg_per_unit` en 0, nulo o
texto, el servicio devuelve `null` y `send()` lo envuelve como
`{ ok: true, result: null }`: éxito con las manos vacías. La pantalla no se guía
por el código de estado, mira si vino el precio. Probado con los tres casos.

### Lo que NO hice, y es una pregunta, no una omisión

El precio por presentación **no suma el costo de ensacar**: es precio × kg ÷
1000 y nada más. No usa `packaging_cost` —null en las cuatro presentaciones—, ni
la merma, ni la tara. O sea que el kilo en saco vale lo mismo que a granel.

No lo sumo: un costo de empaque inventado por mí entra a una cotización real, y
quién lo absorbe es decisión comercial. Queda como pregunta 13. La prueba fija
la aritmética exacta para que el día que alguien lo sume, se entere de que está
cambiando un precio que ya se cotiza.

---

## GOS-175 · La vista previa mostraba un total y se emitía otro

Cierra `POST /purchase-support/preview`. Deuda real de pantallas: **12**.

El dueño pidió empezar los módulos contables por el documento soporte en
adquisiciones a no obligados a facturar. El módulo ya está construido; lo que le
faltaba era esto, y no era solo una pantalla.

**El defecto.** `calcularTotales` devuelve el total ANTES de retención, y
`emitir` le resta la retención después. La ruta de vista previa devolvía
`calcularTotales` tal cual, así que **con retención la previa mostraba un número
mayor que el del documento que se iba a emitir**. Medido con una compra real de
dos líneas: la previa decía 95.309.000 y el documento quedaba en 93.429.000 —la
diferencia era exactamente la retención de 1.880.000—. Se revisaba un total y se
firmaba otro, y la razón de existir de esa ruta es justamente revisar antes de
gastar el consecutivo.

**Lo fácil era restar la retención en la pantalla.** Habría sido la octava regla
duplicada de este sistema, y en las siete anteriores siempre quedó una copia sin
el arreglo. La resta vive ahora en una sola función —`netoConRetencion`— y los
dos caminos la llaman. La prueba emite un documento de verdad, previsualiza la
misma entrada y exige que los totales sean iguales: si alguien separa los dos
caminos, se pone roja. Medido en la otra dirección —repuesta la ruta vieja, tres
pruebas en rojo—.

**Y el formulario no mandaba la retención.** La columna existe, el servicio la
resta, y la pantalla nunca la enviaba: ningún soporte emitido desde la pantalla
podía llevar retención, había que escribirla por API. Ahora hay campo, y dice
con esas palabras que **qué retención aplica lo decide el contador**: el sistema
la resta, no la elige. Eso no lo asumo yo.

### Mi defecto del ciclo

Mi primera versión de la prueba emitía sin `exemption_reason` y el servicio la
rechazó con 400. El dato estaba incompleto, no el sistema: Colombia exige el
motivo de exención y el servicio lo comprueba contra su tabla de reglas. Es la
duodécima vez en la sesión que mi arnés resulta menos realista que el sistema
que vengo a probar.

---

## GOS-176 · El mismo defecto de la previa, en la factura electrónica

Cierra `POST /einvoicing/preview`. Deuda real de pantallas: **11**.

Es el defecto de GOS-175 sin cerrar en el otro módulo de facturación.
`computeTotals` devuelve el total ANTES de retención, `createDocument` le resta
la retención después, y la ruta de vista previa devolvía `computeTotals` tal
cual. Medido: la previa decía 9.639.000 y la factura quedaba en 9.526.500 —la
diferencia, exactamente la retención de 112.500—.

**Y acá era más ancho: la ruta tampoco pasaba la moneda.** Llamaba a
`computeTotals(lines)`, el parámetro caía en su valor por omisión —COP— y el
total que se estaba revisando se redondeaba con la convención del peso. Para la
misma línea: 4,13 en pesos, **4,125 en dinar kuwaití**, 4 en yen. Hoy GLV
factura en pesos y en dólares, los dos de dos decimales, así que **este no
muerde todavía**; se cierra igual porque la expansión MENA está en la cola y
porque un total que depende de un valor por omisión escondido no es
reproducible.

**Tercera cosa, y esta sí muerde:** la previa mostraba alegremente un total
NEGATIVO con una retención mayor que lo facturado, y el rechazo solo llegaba al
emitir. La guarda vive ahora dentro de la misma función, así que la previa falla
donde va a fallar el documento. Una previa que no falla donde falla el documento
no sirve para revisar.

Por qué importa que esta ruta sea exacta y no solo útil: emitir gasta un
consecutivo de la resolución de la DIAN y no se devuelve —un documento creado
por error se corrige con una nota crédito que lo referencia, nunca se borra—. Una
previa que no coincide da confianza para comprometer un número.

### Mi defecto del ciclo, y van dos del mismo tipo

**Mi prueba de la moneda no pasaba por donde estaba el defecto.** Afirmaba que
tres monedas dan tres totales distintos llamando al servicio **directamente**,
así que seguía verde con la ruta vieja —la que no pasaba la moneda—. Lo vi al
medir en la otra dirección: de siete pruebas, cuatro se pusieron rojas y ésa no.
Agregué la que llama a la RUTA, y con el defecto puesto sale 4,13 donde debía
salir 4,125.

Es la misma lección de siempre en forma nueva: un detector que no pasa por donde
vive el defecto no lo detecta, y pasa la prueba de estar escrito.

Y dos nombres inventados de campo en el arnés —`docType: "FACTURA"` cuando es
`FACTURA_VENTA`, y `customerName` cuando es `clientName`—. Los dos los corrigió
el servidor en el mensaje de error, que para eso los enumera.

---

## GOS-177 · La pregunta que quedó sin responder dos ciclos seguidos

GOS-175 y GOS-176 arreglaron el mismo defecto en dos módulos: una vista previa
que mostraba un total distinto del que se emitía. Las dos veces lo cerré en su
módulo y las dos veces quedó la misma pregunta sin responder: **¿en cuántos
sitios más está?**

La respondí mirando, no suponiendo. Hay **cinco** rutas que calculan sin
comprometer. Tres producen un número que después se emite, y la tercera —la
**simulación de tarifa portuaria**— ya estaba bien: llama a `settle` con
exactamente los mismos argumentos que la liquidación de verdad. Eso se verifica
ahora contra las RUTAS, con una operación de 1.250,5 toneladas y almacenaje por
décadas, no contra la función.

Las otras dos no tienen contraparte y van en lista aparte con su motivo: la
simulación de segregación de funciones produce un sí o un no, no un importe; y
la previa de atado de imágenes no tiene importe ni consecutivo.

**El trinquete.** Una ruta de previa nueva que nadie haya emparejado con la
prueba de su coincidencia pone el archivo rojo. Y lo que se afirma es el
NÚMERO, no que los dos caminos llamen a la misma función: los dos defectos
llamaban a la misma función —`computeTotals`— y uno le pasaba la moneda y el
otro no. Una regla sobre la función se habría cumplido con el defecto puesto.

### Mi defecto, y este es el bueno del ciclo

**El detector pasó en verde sin ver una de las cinco rutas.** Mi expresión
buscaba un solo segmento —`/preview`, `/simulate`— y `/sod/simulate` tiene dos,
así que era invisible. Y lo peor no es que faltara: esa ruta **estaba en mi lista
de exentas**, así que la lista parecía cubrirla cuando la verdad es que nunca se
buscó. Un exento que nadie buscó es un exento que no exime de nada.

Lo encontré **imprimiendo lo que el detector encontraba** en vez de creerle al
verde, que es lo único que distingue un detector de un sello de goma. Con la
expresión arreglada la cuenta subió de cuatro a cinco, y la prueba exige cinco:
si vuelve a bajar, dejó de ver algo.

Es el mismo punto ciego de dos segmentos que ya me costó una ruta entera —
`GET /contingencies` devolvía 404 porque `GET /:id`, declarado más arriba, la
atrapaba, y la ruta vecina no lo sufría por tener dos segmentos.

### Y una regla propia que rompí

Restauré un archivo con `git checkout`, que es exactamente lo que me prohibí en
GOS-160 después de que ese comando se llevara todo mi trabajo sin confirmar de
un archivo. Esta vez no se llevó nada —ese archivo no tenía cambios míos y lo
comprobé— pero salió bien por suerte, no por cuidado. Las copias con `cp` son
para eso.

---

## GOS-178 · Mantenimiento de firmas, y dos puentes que yo contaba como deuda

Deuda real de pantallas: **7**. Bajó de 11 por dos vías que conviene no
confundir.

**Dos no eran deuda.** Antes de construirle pantalla al KYC de clientes fui a
ver cómo se autentica, y resultó que **no es una ruta de usuario**: es un
puente del formulario web, autenticado con una clave compartida contra
`KYC_BRIDGE_SECRET` y comparada en tiempo constante. Lo mismo el intake de
proveedores. Son idénticos a `/quotes/intake`, que ya estaba marcado como
deliberado, y yo tenía dos de los tres contados como pantallas que faltan.

Una pantalla para estos sería una pantalla **que no puede funcionar**: el
navegador de un empleado no tiene la clave, y ponerla ahí para que la tuviera
sería publicar el secreto del puente en el frontend.

**Van tres veces que mi cuenta estaba inflada**, y el patrón es siempre el
mismo: conté endpoints sin mirar cómo se autentican. La cuenta ahora sale de
contar las dos listas de la prueba.

**Dos sí se cerraron:** la pantalla de mantenimiento de firmas. Vencer las
solicitudes sin respuesta —el silencio no firma— y preguntar si un documento
cambió después de firmarse, que es la pregunta de una auditoría.

Tres cosas que la pantalla dice y el servicio no:

- **El barrido alcanza a las tres empresas.** `barrerVencidas` vence por fecha y
  no filtra por empresa, a propósito: una solicitud con el plazo cumplido lo
  está en cualquier sede. Pero quien aprieta el botón tiene que saber que toca
  expedientes de Colombia, Brasil y Miami. Hay prueba con dos empresas: si
  alguien lo acota, se pone roja y habrá que decidirlo a conciencia.
- **Cero firmas NO es integridad comprobada.** Un documento sin firmas devuelve
  `alterado: false`, que pintado en verde dice «verificado». Es la misma trampa
  de GOS-174 en agro, y la pantalla la desarma igual: eso no es integridad, es
  ausencia de firma, y es lo que hay que ir a arreglar.
- **`fuente` decide qué significa «intacto».** Comparar contra el documento
  guardado vale ante una auditoría; contra el que entrega quien pregunta, solo
  dice que su pantalla y la firma concuerdan. La pantalla escribe una frase
  distinta según el valor, así que la prueba afirma el valor exacto.

**Y una decisión que dejé escrita en el archivo:** la pantalla no esconde los
botones según el nivel. El frontend no sabe el nivel —la sesión trae el ROL, y
la tabla que traduce rol a nivel vive en el servidor— así que esconderlos
exigiría copiar esa tabla al navegador. Entre un botón que se intenta y una
tabla de permisos duplicada, la copia es peor: el botón se explica, la copia se
desfasa en silencio.

### Mis defectos del ciclo, cuatro, todos del arnés

1. Busqué el documento firmable como «el primero que haya en alguna tabla» y en
   una base en memoria **no hay ninguno sembrado**: la prueba se declaraba
   incapaz de medir. Ahora lo emite por su ruta real.
2. La tabla de firmas es `sig_signatures`, no `signatures`. **Catorceava vez**
   en la sesión que escribo un nombre de memoria.
3. `sig_requests.hash_at_request` es obligatoria y mi INSERT la omitía. La
   columna tiene razón de ser: guarda el resumen del documento tal como estaba
   al pedir la firma, para que quien firma no firme algo distinto de lo que se
   le mandó.
4. **La más interesante:** mi prueba de campos pasaba sin medir la mitad de lo
   que la pantalla lee. Sin una firma DESAJUSTADA, `desajustadas` viene vacío y
   los cuatro campos de esa tabla —firmante, cargo, firmado el, resumen
   firmado— no se comparan contra nada. Ahora firma con un resumen que no
   corresponde, a propósito, y exige que la verificación diga que no cuadra.

---

## GOS-179 · Condiciones comerciales, y una corrección a lo que dije ayer

Cierra `POST /operation-terms` y `PATCH /operation-terms/:id`. Deuda real de
pantallas: **5**.

Es el espacio que el dueño pidió por escrito —«así se fijan porcentajes,
anticipos, forma de pago, adicional tiempos de pago, en qué momento»—. El
servidor lo tenía completo, con historial y validaciones, y **no había una línea
de frontend que lo usara**: el margen mínimo, que es lo que decide qué
cotizaciones se autorizan solas en toda la empresa, solo se podía cambiar por
API.

Va en el espacio comercial y no en administración, a propósito: quien cotiza
necesita VER el margen que lo va a bloquear. Leer lo autoriza el servidor desde
nivel 40; escribir pide 75, y la pantalla lo dice.

### Lo que encontré de camino, y es un defecto del servidor

**La guarda que impide renombrar un código nunca se alcanzaba.** `code` no está
entre los campos actualizables, así que un PATCH que solo trae el código no
produce ningún cambio y la función se iba por `NADA_QUE_CAMBIAR` antes de llegar
a `CODIGO_INMUTABLE`.

No era un hueco —el código tampoco se cambiaba— sino **una respuesta que dice
otra cosa**: «nada que cambiar» hace pensar que el renombre no hizo falta,
cuando lo que pasó es que se rechazó. Y renombrar a secas es el caso más
probable de los dos. Es el mismo defecto de ORDEN que ya cerré en los soportes
de caja menor y en el dictamen veterinario: la guarda correcta puesta después
del camino que se la come.

Lo encontró una prueba que afirmaba **el código exacto del error** en vez de
solo que la respuesta fuera 400. Medido en la otra dirección: repuesto el orden
viejo, vuelve a rojo con `NADA_QUE_CAMBIAR` escrito en el mensaje.

### Los 90 y 120 días, antes de la segunda copia

La respuesta C4 —«90 días máximo normal, pero hay casos de 120»— vivía dentro de
`services/einvoicing.js`. Escribirla también en la pantalla de condiciones
habría sido la segunda copia de una regla del dueño, que es exactamente cómo
nacieron siete defectos de este sistema. Ahora vive en
`services/plazosAcordados.js` y la leen los dos.

Tres tramos y no dos: normal, **excepcional** —que él nombró— y fuera de lo
acordado. Juntar los dos últimos haría que un plazo de 120 se viera igual que
uno de 300, y uno de ellos él lo dijo. Y **no bloquea**: un plazo de 150 días no
es un error de digitación, es un acuerdo que él no ha mencionado; bloquear
pondría al sistema a decidir una condición comercial que no le corresponde.

### CORRECCIÓN a lo que escribí en GOS-178

Ayer escribí, en la pantalla y en este documento, que el frontend **no podía
saber el nivel** del cargo y que esconder los botones exigiría copiar al
navegador la tabla que traduce rol a nivel.

**Era falso.** `frontend/src/roleLevels.js` ya tiene esa tabla, es la única copia
del frontend —GOS-30 juntó cinco— y `backend/tests/niveles-de-rol.test.js` la
compara con `middleware/rbac.js` rol por rol, así que no se puede desfasar en
silencio. Usarla no crea una copia: la copia existe y está vigilada.

Lo descubrí al abrir otro panel para ver dónde montar esta pantalla, y ver que
ya importaba `roleLevel`. O sea: afirmé que algo no existía sin buscarlo, y el
argumento que construí encima —elegante y bien escrito— defendía una decisión
tomada sobre un hecho falso.

Corregido: la pantalla de mantenimiento de firmas ahora avisa antes de intentar.
Lo que sigue sin hacer, a propósito, es **esconder** el bloque: quien no tiene el
nivel ve que la tarea existe y por qué no le corresponde, en vez de una pantalla
a la que le falta un pedazo sin explicación.

---

## GOS-180 · Una regla correcta que no se podía cumplir, y un trinquete que un comentario satisfacía

Este ciclo no bajó la deuda: la **subió** de 5 a 7, y eso es la noticia.

### 1 · El pago se bloqueaba y no había forma de desbloquearlo

El pago de un gasto de caja menor se **bloquea** cuando falta un soporte que la
regla del gasto exige: el servicio devuelve `SOPORTES_INCOMPLETOS` y nombra
cuáles faltan. La única ruta para adjuntarlo pide `multipart/form-data`, y el
ayudante de red del frontend convertía **todo** con `JSON.stringify` —y
`JSON.stringify` de un `FormData` da `{}`—.

O sea: **un gasto que exigía soporte no se podía pagar nunca desde la
aplicación.** El bloqueo era correcto, la regla era correcta, y no había manera
de satisfacerla. Esa combinación es peor que un bloqueo mal puesto, porque
parece que falta un papel y lo que falta es el camino.

Cerrado: el ayudante de red reconoce un archivo y **no le pone `Content-Type`**
—lo pone el navegador, con el límite entre partes que él genera; escribirlo a
mano produce una petición que el servidor no puede separar—, y hay una pantalla
de soportes, una sola, que los dos módulos montan con su prefijo.

Las clases de adjunto salen ahora del servidor en el detalle del documento, no
escritas en la pantalla, y hay prueba de que **la lista que el detalle ofrece y
la que la subida acepta son la misma**. Escritas dos veces, el desplegable
termina ofreciendo una clase que el servidor rechaza.

### 2 · El trinquete de pantallas lo daba por cubierto, y peor

El contador de deuda leía los archivos del frontend **completos, comentarios
incluidos**, y preguntaba si el texto menciona la ruta. Cada pantalla que
escribí abre con un bloque «QUÉ CUBRE» que lista sus rutas. **O sea que el
trinquete daba una ruta por cubierta porque yo había escrito su nombre en un
comentario de la pantalla.** Todo el avance que vengo reportando —de 50 a 5— se
apoyaba en una búsqueda de texto que un comentario satisface.

Lo descubrí desconectando la pantalla de adjuntos a propósito y viendo que
seguía verde. **Y me costó tres intentos arreglarlo:**

1. Exigir el trozo estático de la ruta: verde, porque `/cash-documents` ya
   estaba por el detalle del documento.
2. Exigir la palabra `attachments`: verde, porque el detalle devuelve un campo
   que se llama igual.
3. Exigir el prefijo y `/attachments` por separado: verde para los **cuatro**
   módulos que montan adjuntos, aunque la pantalla esté en dos — una pantalla
   genérica arma la ruta con el prefijo interpolado, así que el nombre del
   módulo nunca aparece pegado a `attachments` en ningún archivo.

Una pantalla genérica no se detecta buscando su ruta. Lo que sí se comprueba es
que **alguien la monte con ese prefijo**, que es exactamente la pregunta: ¿puede
este módulo subir un soporte? Medido: desmontada la de caja menor, vuelve a
rojo nombrándola.

Y al dejar de contar los comentarios surgieron **solo las cuatro rutas de
adjuntos**. El resto del avance aguanta, y eso también es un dato.

### 3 · Dos que quedan anotadas, y por qué no las cerré hoy

`POST /receptions/:id/attachments` y `POST /remissions/:id/attachments` —fotos
de descargue, de novedad, de sello, manifiesto— no tienen pantalla. **No las
cerré en el mismo ciclo a propósito:** estos dos módulos no tienen ninguna ruta
que devuelva los adjuntos de un acta o de una remisión, así que una pantalla de
subida dejaría al usuario cargando fotos sin poder ver nunca qué cargó, ni el
sistema respetar el tope de veinte. Media pantalla es peor que la deuda anotada.

Deuda real: **7**.

### Mi defecto del ciclo, además del trinquete

Una falsa alarma que detuve antes de reportarla: creí que `operational_alerts`
no existía en una base nueva y que el barrido de gobernanza reventaba. **Las
tablas las crea el propio enrutador al cargarse**, y mi sonda no lo cargaba. El
sistema estaba bien; mi medición estaba mal.

Y el arnés menos realista que el sistema, por decimosexta vez: omití el tipo de
documento válido, la contraparte —«sin saber a quién se le pagó, el documento no
soporta nada»— y el fondo de área —«sin decir de cuál, el gasto no se le
descuenta a nadie»—. Las tres reglas son del servicio y las tres tienen razón.

---

## GOS-181 · Las fotos del descargue y del sello, y la lectura que faltaba

Cierra `POST /receptions/:id/attachments` y `POST /remissions/:id/attachments`
—las dos que GOS-180 dejó anotadas a propósito—. Deuda real: **5**.

**Primero la lectura, que era el motivo de no cerrarlas ayer.** Caja menor y el
documento soporte devuelven sus adjuntos dentro del detalle del documento; las
actas de recibo y las remisiones **no tienen ruta de detalle** —devuelven
listas— así que sus adjuntos no se podían ver desde ninguna parte. Una pantalla
de subida sin lectura deja a la persona cargando fotos sin poder ver nunca qué
cargó, y al sistema sin poder mostrar cuántas van contra el tope.

`GET /:id/attachments` se montó **en el ayudante compartido**, no en cada
módulo: los cuatro la tienen de una vez y uno nuevo la hereda sin que nadie se
acuerde de agregarla. Hay prueba de que los cuatro responden, y está escrita
contra un id que no existe a propósito: lo que mide es que la RUTA esté montada,
no que el documento exista.

Lo que la lectura **no** devuelve es `storage_ref`. La referencia al archivo en
el almacenamiento no la necesita quien lista, y publicarla invita a construir
una URL directa que se salte el alcance por empresa.

**Y la pantalla de soportes ahora se trae sus propios datos.** Antes los recibía
del padre, lo que la ataba a que el detalle del documento los devolviera —por eso
no servía en actas ni remisiones—. Con eso desapareció también la copia del tope
de veinte que tenía escrita en el frontend: el número viaja con la lista.

Las fotos quedan en el acta de recibo —descargue y novedad— y en la remisión
—carga, sello y manifiesto—. El acta prueba QUÉ llegó; las fotos prueban EN QUÉ
ESTADO.

### Lo que aprendí midiendo, y vale más que la pantalla

Quité la guarda de alcance de la lectura nueva para comprobar que algo lo
marcaba. **La detectora de fugas entre empresas se quedó verde**, porque yo había
escrito encima el marcador `ALCANCE COMPROBADO ARRIBA:` y con la guarda quitada
ese marcador **miente**. Lo atrapó la prueba dedicada de fuga, que sí se puso
roja con el cuerpo de la respuesta en el mensaje.

O sea: un marcador es una promesa, y una promesa no se verifica sola. Donde hay
un marcador tiene que haber una prueba al lado que afirme lo que el marcador
promete. Los que puse hoy la tienen.

### Mi defecto del ciclo

Escribí `organizationId` donde la opción del arnés se llama `orgId`. El arnés
**ignoró** la opción desconocida, el usuario quedó en la misma empresa, y mi
prueba acusó de fuga a una ruta que estaba bien. Alcancé a verificar antes de
reportarlo.

Es la clase de error más peligrosa de todas las que llevo en la sesión: **un
nombre de opción inventado no falla, deja la prueba midiendo otra cosa.** Un
nombre de columna inventado revienta y se ve; éste pasa en verde o acusa a un
inocente. Decimoséptima vez que el arnés resulta menos realista que el sistema.

---

## GOS-182 · Gobernanza operativa, y un módulo entero que nadie llamaba

Cierra `POST /governance/sweep` y `POST /governance/integrations`. Deuda real:
**3**.

Y de paso deja de estar invisible **todo lo que el módulo ya leía** —la
vigilancia de tareas, los dueños de cada módulo, los conectores—: **ninguna
línea del frontend llamaba a este módulo.** El contador de deuda no lo decía
porque solo mira verbos de escritura.

Esa limitación es deliberada —un GET sin pantalla es peso muerto, no una promesa
incumplida— pero tiene una consecuencia que conviene tener escrita: **un módulo
entero de solo lectura puede quedar sin pantalla sin que nada avise.** Queda
anotado como límite conocido, no arreglado: contar GETs convertiría el trinquete
en una lista de deseos.

### El conector, y por qué este formulario era el riesgo

`auth_mode` queda en `api_key_reference`: una **referencia** a la clave, no la
clave. El registro guarda con quién se habla y por dónde; el secreto vive en las
variables de entorno del servidor.

La pantalla **no ofrece el campo**, y lo dice en una tarjeta roja. Es el error
que un formulario de integración invita a cometer: hay un campo libre y una
clave a mano. Una clave pegada ahí quedaría en la base, en las copias de
respaldo y a la vista de cualquiera que pueda abrir la pantalla. Hay prueba de
que el modo por omisión es la referencia, de que la respuesta no trae ningún
campo que huela a secreto, y de que la pantalla no tiene una casilla para la
clave.

La dirección tiene que ser **HTTPS** y lo exige el servidor —probado por los dos
lados: rechaza `http://` y acepta `https://`—. La pantalla lo avisa antes de
intentar porque mandar credenciales por HTTP a un proveedor no se puede deshacer
después.

### El barrido

Escala y **no cierra**: crea una alerta por tarea vencida y deja la tarea como
estaba. Hay prueba de que el estado de la tarea no cambia, porque una pantalla
que dijera «resuelto» después de barrer describiría algo que no pasó. Y de que
barrer dos veces **no duplica** la alerta: dos barridos de la misma tarea son un
doble clic, no dos avisos.

También alcanza a las tres empresas —la tabla de tareas no tiene columna de
empresa— y la pantalla lo advierte con esas palabras.

### Lo que no cerré, y queda anotado

Las **tareas no están separadas por empresa**. Hoy eso hace que el barrido
escale lo de las tres, lo cual es coherente con que el plazo es por fecha, pero
significa que un supervisor de Colombia ve en la vigilancia las tareas abiertas
de Miami. No lo cambio porque es una decisión del dueño: si las tareas deben
quedar separadas por empresa, hay que decidir qué pasa con las que ya existen
sin empresa.

---

## GOS-183 · El control de documentos aprobaba versiones que nunca podían existir

Cierra `POST /management/versions/:id/approve`. Deuda real: **2**.

**El hallazgo es más grande que la pantalla.** `mg_document_versions` tenía
tabla, tenía la aprobación con su regla de que quien redacta no aprueba, y tenía
la consulta de «cuál es la versión vigente». Lo que **no existía en ninguna parte
del sistema era un INSERT**: lo busqué en servicios, rutas y siembra y no hay
uno solo.

O sea que el control documental estaba **estructuralmente muerto**: nunca podía
haber una versión que aprobar, y «cuál es la vigente» respondía que ninguna,
para siempre. En un sistema de gestión documental eso no es una pantalla que
falta, es la mitad del módulo. Y una pantalla para el botón de aprobar habría
sido un botón para algo que no puede pasar.

**El contador de deuda no podía verlo:** mide endpoints sin pantalla, no
endpoints que nadie puede alcanzar. Queda anotado como límite, junto con el de
los GETs: son las dos cosas que este trinquete no mide, y conviene tenerlas
escritas en vez de creerle de más.

Construido: crear una versión —nace en **borrador**, siempre, porque nacer
vigente se saltaría la aprobación— y listarlas con quién preparó y quién aprobó.
Aprobar deja **obsoleta** la anterior en la misma transacción, con la fecha en
que dejó de regir: sin eso el historial no puede decir cuál regía en una fecha
dada. Hay prueba de las dos cosas, medida quitando la transición.

La pantalla **no ofrece el botón** sobre un borrador que usted mismo preparó, y
dice por qué: no es un papel que falte, es una firma de alguien más. Y advierte,
antes de aprobar, qué versión va a quedar obsoleta.

### Dos cosas que NO decidí, y son preguntas 14 y 15

**El esquema de numeración.** La versión se teclea; no la genero —«1.0», «A»,
«01»— porque el control documental de GLV puede usar letras y una numeración
inventada por mí quedaría escrita en cada procedimiento firmado. La base impide
la repetida, y el rechazo dice **en qué estado está la que ya hay**: «ya existe»
sin más deja a la persona sin saber si la suya se perdió.

**Si el motivo del cambio es obligatorio** (pregunta 14). La columna admite
nulo, así que no lo bloqueo: exigirlo es una regla del dueño. Pero una versión
sin motivo escrito es lo primero que pregunta una auditoría documental, así que
el servidor devuelve un aviso que lo dice con esas palabras, y el aviso viaja en
el campo que la pantalla muestra **por encima** del mensaje de éxito.

Y la pregunta 15, de GOS-182: **si las tareas deben quedar separadas por
empresa.**

---

## GOS-184 · La guarda de imágenes estaba solo en la principal

Cierra `POST /media/product-profiles/:productCode`. Deuda real: **1**.

**El defecto no era la pantalla.** El servidor comprobaba `mainAssetId` por dos
lados —que el activo exista y esté activo, y que no sea la foto de un producto
hermano— y a `secondaryAssetIds` y a `brandingAssetId` **no les comprobaba
nada**.

Así que la galería de GANADO admitía una foto de ovejas, y admitía el número de
un activo archivado o borrado, que en pantalla es una imagen rota, mientras la
principal quedaba vigilada. Es la misma forma que ya cerré dos veces: la guarda
en la puerta y la ruta de al lado entrando por el costado.

Y pesa porque el perfil es el camino **preferido** para resolver la imagen de un
producto: sin él, el sistema cae a una resolución por palabras clave, que es la
que puede poner la foto de un animal en la ficha de otro. Curar el perfil es lo
que apaga esa adivinanza — y la galería sucia la mantenía encendida por dentro.

### Las dos comprobaciones son distintas, y la diferencia es el argumento

- **Que el activo exista y esté activo** no es una regla de negocio: es
  integridad. Un perfil que apunta a una imagen borrada muestra un hueco.
- **Que la imagen sea del producto** sí es una regla, y es la que el módulo ya
  tomó para la principal. Extenderla a la galería del mismo producto no inventa
  nada: una foto de ovejas en la galería de ganado es el mismo error con la
  misma consecuencia.

Y la comprobación es **estrecha**: solo salta cuando la imagen coincide con la
palabra clave de un producto HERMANO y con ninguna propia. Una foto de bodega o
de camión pasa sin ruido, **y hay prueba de eso** — sin ella estaría afirmando
que el filtro es estrecho sin haberlo medido, y el riesgo de extender una regla
es justamente que agarre lo que no debía.

Se devuelven **todos** los incumplimientos de una vez, con el papel de cada
imagen: con cinco secundarias, «una imagen está mal» obliga a adivinar. Medido
en la otra dirección: repuesta la guarda vieja, tres pruebas en rojo.

### Mis defectos del ciclo: tres nombres inventados, y el tercero es el peor

1. `product_code` donde el informe dice `product`.
2. `media_status` y `profile_count` donde dice `mediaStatus` y `profileCount`
   —el informe nació en inglés y nombra en camello—.
3. **`PROFILE_OK`, un valor de estado que no existe.** Los reales son
   `FULLY_CONFIGURED`, `PARTIAL`, `FALLBACK_ONLY` y `NO_MEDIA`. Con el inventado,
   **todo** habría salido en amarillo, incluido lo que está bien.

Y esa es la diferencia que vale: un CAMPO inventado deja una columna vacía, que
se ve. Un VALOR inventado deja una columna que **miente en el color** — pinta de
advertencia lo que está correcto, y quien mira va a curar perfiles que ya
estaban curados. Es la tercera vez en la sesión que un valor inventado pesa más
que un campo inventado.

---

## GOS-185 · La última pantalla, y el nombre del cliente que se perdía

Cierra `PATCH /client-portal/admin/name-change-requests/:id/review`. **Deuda de
pantallas: 0.**

El cliente podía pedir el cambio de su razón social desde su portal y **nadie
podía responderle** sin llamar a la API a mano. Una solicitud que entra y no
tiene dónde atenderse se queda pendiente para siempre, y el cliente sigue
facturado con un nombre que él mismo dijo que estaba mal.

### El defecto que apareció de camino

**Aprobar un cambio de nombre perdía el nombre anterior.** El movimiento
sobrescribe `clients.company` y reescribe el KYC cifrado con el nombre nuevo; la
solicitud guarda el nombre PEDIDO, no el que había, y la bitácora registra la
acción, el usuario y el id del cliente pero **no los nombres**.

En un expediente de conocimiento del cliente eso pesa: con quién se contrató
antes es parte del expediente. Sin el nombre anterior no se puede explicar una
factura vieja que dice otra razón social, ni revisar al cliente contra una lista
por el nombre que usaba.

Se guarda ahora en la solicitud, que es donde ya vive el rastro de quién aprobó
y cuándo: el antes, el después, el autor y la fecha en la misma fila. También al
**rechazar** —el nombre no cambia, pero dejar escrito cuál era en el momento de
la decisión es lo que permite entender la decisión después—. Medido quitando la
captura: dos pruebas en rojo.

### Lo que no bloqueé, y es la pregunta 16

**Rechazar sin escribir por qué.** La columna admite nulo y no lo cierro:
exigirlo es una regla del dueño. La pantalla lo pide y avisa, porque un «no» sin
explicación le llega al cliente igual y vuelve como una llamada.

### La deuda llegó a cero, y conviene decir qué NO significa

Arrancó en 50 hace veinte ciclos. Por el camino la cuenta se corrigió **tres
veces hacia arriba**, porque yo la había inflado o porque el contador no veía
algo: siete endpoints que no deben tener pantalla, dos puentes con llave
compartida, y cuatro rutas de adjuntos que un comentario daba por cubiertas.

**Cero no quiere decir que todo esté alcanzable.** Este contador mide endpoints
de ESCRITURA sin pantalla. No mide:

- **los GET** — gobernanza estuvo entera sin pantalla y el contador no lo dijo;
- **los endpoints que nadie puede alcanzar** — aprobar una versión de documento
  era inalcanzable porque nada en el sistema creaba versiones.

Las dos limitaciones están escritas en los ciclos que las encontraron, y la
lista vacía no las cierra. Un trinquete en cero al que se le cree de más es
peor que no tenerlo.

---

## GOS-186 · Veintiocho tablas cuyo nombre no aparece en el código

Ayer la deuda de pantallas llegó a cero y dije que eso **no** quiere decir que
todo esté alcanzable. Esto lo mide.

En GOS-183 encontré que el control de versiones de documentos tenía tabla,
aprobación y consulta de la vigente, y **nada que insertara una versión**. El
contador de pantallas no podía verlo: mide endpoints sin pantalla, no endpoints
que nadie puede alcanzar. Así que lo busqué a mano, y **no es un caso aislado**.

De **294 tablas**, hay **28 cuyo nombre no aparece ni una vez** en `services/`,
`routes/`, `utils/` ni en la siembra. No es que les falte un INSERT: es que el
código no sabe que existen, y aun así tienen columnas, llaves e índices. Una
tabla así se lee como una función que existe.

### El grupo que más pesa: bienestar y sanidad animal

Nueve de las 28. La pantalla de ganadería que construí en GOS-170 **calcula** la
densidad, el viaje, el alistamiento del vehículo y el dictamen del lote — y no
guarda ninguno: `POST /livestock/readiness` evalúa y responde.

- **`vehicle_readiness`** es el alistamiento del vehículo antes de cargar
  animales, y tiene justo las columnas que lo probarían: certificado de lavado,
  producto usado, sellos, inspector. Hoy la inspección se evalúa y se descarta.
  **Una inspección que no queda escrita no se puede probar.**
- **`journey_welfare_log`** es la bitácora del viaje: paradas, agua, alimento,
  animales caídos, mortalidad, temperatura. Es lo que pide una autoridad
  sanitaria y no tiene una sola fila.
- **`livestock_vehicles`**, sin la cual un alistamiento no puede decir de qué
  camión habla; más el animal individual, el certificado sanitario, las pruebas
  de laboratorio, los hechos del animal, los requisitos por destino y la
  aceptación del organismo certificador.

### Y tres que probablemente hay que BORRAR, no construir

- **`delegations`**: el módulo de autoridad ya tiene delegación y la guarda en
  otra tabla. Ésta es con mucha probabilidad una duplicada anterior.
- **`ct_connectors`**: gobernanza tiene su propia tabla de conectores y sí se
  escribe.
- **`user_roles`, `role_group_members`, `workflow_templates`, `workflow_steps`**:
  el sistema resuelve permisos con el rol único y el eje aditivo de funciones, y
  las tareas se asignan y escalan sin plantilla. Diseño anterior que quedó sin
  borrar.

Borrar también es cerrar. Lo que no es legítimo es dejarlas: cada una invita a
construir encima de algo que nadie decidió.

### Uno chico y concreto

**`agro_price_index`**: hay una consulta que lo LEE —`GET /agro/price-index`— y
nada que lo escriba. Esa lista va a salir vacía para siempre.

### Lo que el detector NO acusa, y por qué

Dieciséis tablas sin `INSERT` literal quedan **fuera** a propósito: se escriben
con un constructor genérico que interpola el nombre —`mg_documents` por
`entityCreate`, las cuatro de adjuntos por `montarAdjuntos`—. Hay una prueba
que defiende esa exclusión nombrándolas: un detector que marca como muerto algo
que está vivo por otro camino se vuelve un detector que nadie lee. A la tercera
acusación falsa, nadie lo abre.

La lista **solo puede encoger**, y una tabla que deje de estar huérfana tiene que
salir de ella. Cada entrada exige una DECISIÓN —construir el escritor o borrar la
tabla— y cada motivo tiene que decir qué queda sin registrar, porque es lo que
permite decidir entre las dos. Medido en la otra dirección dentro del propio
archivo: se crea una tabla que nadie nombra y el barrido la ve.

### Lo que sigue, y por qué no lo hice en este ciclo

La cadena de bienestar animal es el siguiente bloque: registrar el vehículo,
guardar el alistamiento con su veredicto —reusando el evaluador que ya existe— y
la bitácora del viaje. **No lo empecé hoy a propósito:** son tres escrituras
encadenadas y media cadena deja al usuario registrando alistamientos de camiones
que no existen. Media función es peor que la deuda anotada, y eso ya lo aprendí
dos veces esta semana.

---

## GOS-187 · La inspección del camión se evaluaba y se descartaba

Cierra tres de las 28 tablas huérfanas de GOS-186, y son las que tenían peso
ante una autoridad.

`POST /livestock/readiness` calculaba el veredicto del alistamiento con los
trece puntos del catálogo y lo devolvía. `vehicle_readiness` existía con las
columnas que **prueban** la inspección —certificado de lavado, producto usado,
sellos, inspector—, con sus índices, y nada la escribía nunca. Igual
`journey_welfare_log` y `livestock_vehicles`.

**Una inspección que no queda escrita no se puede probar**, y es justamente la
que piden cuando algo sale mal en carretera.

Ahora la pantalla tiene dos pasos y los separa a propósito: **evaluar** mira
antes de comprometerse y no deja rastro —sirve para corregir el camión y volver
a mirar—; **registrar** deja constancia con consecutivo, inspector y sellos.

### Lo que el servidor decide y el formulario no

**El veredicto no se teclea.** Lo calcula el evaluador y se guarda el que salió.
Hay prueba de que un «APTO» mandado en el cuerpo **no** sobrescribe un
`NO_APTO`: dejar que quien registra escriba el veredicto convertiría la
inspección en una declaración, que es lo que un alistamiento existe para no ser.

**El área utilizable se deriva** de largo por ancho. Un área escrita a mano que
no cuadre con las medidas haría que la densidad permitida se calcule sobre un
espacio que el camión no tiene.

**Tres cosas avisan y no bloquean:** la autorización sanitaria vencida, el
alistamiento sin certificado de lavado y la parada de descanso sin agua.
Bloquear por la primera dejaría un lote sin transporte por una fecha que quizá
ya se renovó en papel — es la pregunta 17.

### Mis dos defectos, y el primero lo encontró una detectora mía

**Fuga entre empresas en mi propio código.** Mi primera versión preguntaba
`SELECT 1 FROM animal_lots WHERE id = ?` sin filtro, y esa tabla está acotada
por empresa: con el número de un lote ajeno, alguien de otra empresa **colgaba
un alistamiento o una parada en el expediente de otra**. La encontró la
detectora de aislamiento, no yo escribiéndolo. Es el tipo de guarda que uno
«sabe» y omite igual cuando está construyendo lo nuevo, y es exactamente la
razón de que la detectora exista. Cerrada, y con prueba por el camino de la API.

Una decisión fina de ahí: un alistamiento **sin lote** no es de ninguna empresa
—es la inspección de un camión, que es un activo compartido—, así que esos se
ven siempre; los que tienen lote se acotan por la empresa de ese lote. Acotar
los dos igual habría escondido la hoja de vida del camión a media empresa.

**Y la detectora de campos de la pantalla no crecía con la pantalla.** Inyecté
un campo inventado en el bloque nuevo y siguió **verde**: su lista de raíces no
incluía el camión elegido ni la respuesta guardada, así que no estaba mirando
esa mitad. Una detectora que crece menos que lo que vigila deja de vigilarlo y
pasa igual la prueba de estar escrita. Extendida y re-medida: ahora marca.

### Quedan seis del grupo de ganadería

El expediente sanitario del animal: el animal individual, el certificado, las
pruebas de laboratorio, los hechos del animal, los requisitos por destino y la
aceptación del organismo certificador. **Ninguna se puede llenar sin decisiones
suyas:** qué pruebas exige cada destino, qué organismo certifica, cómo se
identifica cada animal.

---

## GOS-188 · El sistema pedía revisar una postulación y no había dónde revisarla

No borré las tablas duplicadas: borrar es irreversible y el dueño no ha
contestado. Medí en cambio el otro punto ciego que dejé escrito cuando la deuda
de pantallas llegó a cero: **rutas de LECTURA que ninguna pantalla llama.**

De 64 rutas de lectura, diez salieron sin pantalla. **Dos eran falso positivo
mío** y conviene decirlo: el extracto contable se descarga con una ruta armada
por plantilla —`/extracto-contable/${cual}.csv`— así que mi búsqueda literal no
la encontraba. La pantalla existe y funciona.

La que sí valía: **`GET /suppliers/applications`**.

### Lo que encontré

La postulación de proveedor entra por el puente del sitio web, se guarda
cifrada, y el propio sistema **crea una tarea** que dice «SUPPLIER REVIEW
REQUIRED». O sea que GOS le pedía a alguien revisar una postulación y no había
dónde revisarla.

Y aunque la hubiera: esa ruta devuelve el resumen —empresa, país, estado— y
**no el contenido**. Ni con la lista a la vista se podía ver el NIT, el teléfono
o la dirección que el proveedor escribió. **Había que volver a pedírselos
teniendo el dato guardado.**

Cerrado: una ruta de detalle que devuelve el contenido descifrado, con la misma
guarda de cifrado que el puente usa al guardarlo, y una pantalla en compras.

### El estado se DERIVA, y es lo que más importa del ciclo

`supplier_applications.status` nace en `PENDING_REVIEW` y **nada lo mueve
nunca**: la postulación sigue «pendiente» incluso después de que el proveedor
quedó creado. No le agregué un camino para moverlo —qué estados son legítimos es
decisión del dueño, **pregunta 18**— y en cambio la respuesta dice si ya existe
un proveedor creado desde esta postulación, leyendo `suppliers.application_id`,
que es el dato de verdad y que ya existía sin que nadie lo usara.

Entre una columna de estado que nadie mueve y la existencia real del proveedor,
el que no miente es el segundo. La pantalla pinta el derivado en grande y el
`status` crudo en pequeño con la nota «esta columna no se mueve», para que la
diferencia se vea en vez de esconderse. Hay prueba de las dos mitades: que el
estado sigue pendiente con el proveedor creado, y que el derivado sí cambia.

### Mis dos defectos, y los dos los encontró una herramienta y no yo

**`node --check` pasa y el módulo revienta al cargar.** Puse la ruta nueva junto
a las otras de postulaciones, que están ARRIBA del `require` de los ayudantes:
«Cannot access 'guard' before initialization». La sintaxis estaba bien y el
servidor no arrancaba. **Comprobar la sintaxis no es comprobar la carga**, y lo
vi porque cargué el módulo a propósito en vez de confiar en el `--check`.

**Otra fuga entre empresas en mi propio código**, la segunda en dos ciclos: la
consulta del proveedor no filtraba por empresa, así que quien revisa en una
empresa veía el nombre y el código del proveedor que otra del grupo creó. La
marcó la detectora de aislamiento.

Y acotarlo tiene una consecuencia que dejé dicha en el código y en la prueba: si
la empresa de al lado ya dio de alta al postulante, acá va a decir que todavía
no hay proveedor, y alguien puede darlo de alta otra vez. **Entre mostrar el
proveedor de otra empresa y arriesgar un duplicado dentro de cada empresa, el
aislamiento manda**: la postulación es del grupo, el proveedor es de una
empresa. Por eso la respuesta se llama `ya_procesada` y no «ya existe».

### Lo que NO hice, a propósito

Crear el proveedor desde esta pantalla. `POST /suppliers` ya acepta
`application_id` y el alta tiene su propia pantalla con sus reglas —tipo,
activación, régimen—; duplicar ese formulario acá sería la segunda copia de un
alta.

---

## GOS-189 · Medio millón de pesos que aparecía de la nada en la caja menor

Defecto de integridad financiera, que es la prioridad uno de la orden de
trabajo. Lo encontré buscando **estados de los que un documento no puede salir**,
y lo que apareció fue otra cosa y peor.

**Medido**, con un fondo de 2.000.000 y un gasto de 500.000:

| paso | saldo |
|---|---|
| crear el gasto | 1.500.000 — se descontó |
| rechazarlo | 2.000.000 — `rechazar` lo devuelve al fondo |
| volver a BORRADOR para corregirlo | 2.000.000 — **el documento está vivo otra vez** |
| anularlo | **2.500.000** — y `anular` lo devuelve otra vez |

El fondo terminaba con **medio millón más del que tenía**, con cuatro pasos que
el sistema permite y que la máquina de estados declara explícitamente: el
comentario de `RECHAZADO: ["BORRADOR"]` dice «se corrige y se reenvía».

### La causa no era un delta que falta: era un invariante roto

`ESTADOS_VIVOS` codifica una afirmación — **vivo quiere decir descontado** — y
toda la aritmética del fondo se apoya en ella: `anular` devuelve solo si el
estado era vivo, y el saldo calculado suma solo los vivos. La transición
RECHAZADO → BORRADOR devolvía el documento a un estado vivo **sin volver a
descontar**, y desde ese momento los dos números del fondo discrepaban y
cualquier paso siguiente operaba sobre una premisa falsa.

Por eso el arreglo es **volver a descontar**, y no quitarle el crédito a
`anular`: lo segundo taparía este camino y dejaría el invariante roto para el
siguiente. Es la diferencia entre cerrar un caso y cerrar la clase.

**No bloquea por saldo.** El almuerzo ya se compró: negarse a volver a borrador
por saldo insuficiente dejaría el gasto atrapado en RECHAZADO sin forma de
corregirlo. Se descuenta, el fondo puede quedar en rojo, y el aviso dice que hay
que reponerlo. Esconder el rojo haría que la próxima compra en campo falle sin
que nadie entienda por qué.

### Lo que el sistema ya tenía, y por qué no sirvió

`verificarFondo` compara el saldo guardado con la suma de los movimientos vivos
y dice, con esas palabras, «alguno se aplicó dos veces o se perdió». Existía,
estaba bien escrita, y **nada la corría**. Un detector que nadie mira no evita
nada — así que ahora se usa como aserción en la prueba, que es la forma de que
sí mire.

### Lo que la prueba cubre, más allá del caso

- Dos rondas del ciclo: **un delta mal puesto suele cuadrar en la primera vuelta
  y desviarse en la segunda.**
- El fondo corto: avisa y no bloquea.
- Una **ENTRADA** —una reposición del fondo— **no** se descuenta al volver a
  borrador: el arreglo mira la dirección del documento, no solo que vuelva a
  estar vivo. Sin esa prueba, una reposición corregida restaría en vez de sumar.

Medido en la otra dirección: repuesto el defecto, cuatro de cinco pruebas en
rojo.

### Mi defecto del ciclo

Llamé `conciliarFondo` a una función que se llama `verificarFondo`. Reventó al
primer intento con el nombre exacto, que es la forma barata de este error — van
tres nombres escritos de memoria en los últimos tres ciclos, y los tres los
corrigió la máquina en segundos.

Y una nota sobre el método: mi sonda inicial pasó los argumentos como los nombra
la ruta —`doc_type`, `fund_id`— cuando el servicio los recibe en camello. La
sonda respondió «tipo inválido» y por un momento pareció que el sistema estaba
bien. Una medición que falla por el arnés se lee igual que una medición que sale
limpia, y esa es la trampa: hay que leer el error, no solo el resultado.

---

## GOS-190 · GLV le cobraba a cada transportadora el anticipo completo

Segundo defecto de plata en dos ciclos, encontrado con la misma técnica: seguir
el dinero por la máquina de estados y por las tablas que nadie escribe.

`ct_advance_settlements` se **leía en dos sitios** y nadie la escribía nunca:

- **El saldo de cada anticipo** suma esa tabla para decidir `fully_settled`, así
  que **todo anticipo de flete quedaba eternamente pendiente**.
- **El consolidado por transportadora**, que es —lo dice el comentario de esa
  misma función— «una cifra que alguien usa para cobrar», mostraba el anticipo
  **completo** como no legalizado.

La plata salía al conductor para combustible y peajes, volvía en facturas, y no
había dónde registrarlo. **GLV seguía diciendo que la transportadora debía
todo.**

Cerrado: legalizar un anticipo contra sus soportes, consultar sus
legalizaciones, y la lista de anticipos uno por uno —que tampoco existía: el
consolidado no trae ids, así que se podía ver cuánto debe cada transportadora y
no se podía legalizar ninguno—. Más la pantalla en la torre de control.

### Lo que decide el servidor y no el formulario

**El saldo lo recalcula el servicio.** La pantalla no suma nada: si sumara,
habría un tercer sitio diciendo cuánto falta. Y hay prueba de que mandar
`fully_settled: true` o `settled_value` en el cuerpo **no legaliza nada**: si se
pudiera teclear, el consolidado con el que se cobra sería una declaración.

**No se puede legalizar más de lo entregado**, y no es una regla de negocio: es
aritmética. Un anticipo de un millón legalizado con 1.200.000 no es un anticipo
legalizado, es un **reembolso de doscientos mil que necesita su propio
documento**, y el rechazo lo dice con esas palabras. El borde exacto sí se
admite: si se rechazara, ningún anticipo podría quedar legalizado y la función
no serviría.

**El tipo de soporte es libre**, a propósito: un peaje y un tanqueo no siempre
traen factura, y cerrar la lista dejaría al conductor sin poder legalizar lo que
sí trajo. Se normaliza a mayúsculas para que «factura» y «FACTURA» no sean dos
tipos en un informe.

### Una segunda fuente del mismo número, que NO alimenté

`ct_advances.settled_value` es una columna NOT NULL que guarda el monto
legalizado… y **nadie la lee**: el número real sale de sumar las legalizaciones.
La dejé en cero y sin mantener, porque mantenerla sería crear el segundo sitio
que dice lo mismo — que es exactamente el defecto que el ciclo anterior cerró en
la caja menor. Queda como candidata a borrarse.

### Mis defectos del ciclo

**Una prueba que podía pasar sola.** Escribí `antes.pending ?? antes.balance ??
0` para leer el consolidado, y con los dos campos inexistentes eso da 0, así que
la comparación «bajó o quedó en cero» se cumplía sin medir nada. El campo real
es `balance`. Es el mismo defecto de la prueba de la nómina: afirmar que algo
bajó sin que haya nada distinto de cero. Corregido a los campos exactos, con el
antes y el después afirmados.

Y dos columnas obligatorias que mi siembra omitía —`freight_value`,
`settled_value`—, que la base rechazó al primer intento con su nombre.

### La deuda de alcance heredado sube a 12, y está dicho por qué

La consulta que lista las legalizaciones cuelga del id del anticipo, y el
anticipo se trajo antes con el filtro de empresa. Subí el número en vez de
ensanchar la heurística, **y puse la prueba al lado**: hay dos casos entre
empresas —escribir y leer— por el camino de la API. Lo aprendí en GOS-181,
cuando quité una guarda para medir y el marcador que yo mismo había escrito
encima la excusó ante la detectora: un marcador es una promesa, la prueba es lo
que la hace cierta.

---

## GOS-191 · El doble clic en «Liquidar» cobraba dos veces

Tercer frente de plata. Antes de este hallazgo revisé **las facturas de
proveedor y no encontré nada**, y conviene decirlo: el total se **calcula** y no
se recibe del navegador, la misma factura dos veces se rechaza con un mensaje
que nombra la que ya existe, el pago exige referencia del soporte, y una factura
pagada no se puede volver a pagar. Ese frente está bien construido. Reportar un
defecto inventado ahí habría sido peor que reportar que está limpio.

El defecto estaba al lado: **liquidar una tarifa portuaria no tenía llave de
idempotencia.** Dos envíos del mismo formulario —un doble clic, o un reintento
después de una red lenta— producían **dos liquidaciones del mismo movimiento,
con dos consecutivos, y dos cobros al cliente por lo mismo.**

Es el defecto 48-51 de la auditoría, el de los duplicados por doble clic. **Lo
encontré contando qué módulos de plata usan llave: cuatro de cinco.** Caja
menor, documento soporte, facturación electrónica y anticipos la tenían; la
liquidación portuaria no. Cuatro de cinco es la forma que tiene este defecto de
esconderse — con cero de cinco alguien lo habría visto, y con cinco de cinco no
existiría.

### La llave la pone la pantalla, y eso no es un detalle

Se genera **una vez al abrir el formulario**, no en cada clic. Es toda la
diferencia: dos envíos del mismo formulario traen la misma llave y el servidor
devuelve la liquidación que ya creó; dos liquidaciones distintas traen llaves
distintas y son dos cobros. **Si el servidor la generara, no podría distinguir
el doble clic de dos liquidaciones legítimas iguales.**

Y se renueva al limpiar el formulario después de liquidar: si se quedara la
misma, la segunda operación del día devolvería la primera. Hay prueba de que la
pantalla la genera en el estado inicial **y no dentro del manejador del clic**,
porque generarla en el clic es el error natural de este cambio y dejaría la
guarda sin servir para nada.

### Cuatro cosas más que la prueba fija

- El **consecutivo no se gasta** en el envío repetido: un hueco en una serie de
  cobros es algo que alguien pregunta.
- El envío repetido devuelve **el total guardado**, no uno recalculado: si la
  tarifa hubiera cambiado entre los dos clics, recalcular devolvería un número
  distinto del que quedó cobrado.
- La llave **no cruza de empresa**: no le devuelve a una empresa el consecutivo,
  el total ni el cliente de la liquidación de otra.
- **Sin llave el comportamiento viejo sigue**, y queda afirmado para que se vea
  que es deliberado: hay caminos que no son la pantalla —una carga histórica, un
  script— y romperlos para cerrar este defecto sería dañar lo que funciona.

Medido en la otra dirección: quitada la guarda, tres de seis pruebas en rojo.

### Mi defecto del ciclo

Ninguno nuevo. Lo que sí hice fue aplicar por adelantado dos lecciones de los
ciclos anteriores: afirmé que el total de la primera liquidación es **mayor que
cero** antes de compararlo con el segundo —si fuera cero, la igualdad se
cumpliría sola, que es el defecto de la prueba de la nómina y el del consolidado
de anticipos de ayer— y conté las **filas de la tabla** y no solo la respuesta,
porque el cobro sale de las filas.

---

## GOS-192 · Anular un tiquete de báscula: dos huecos, y una lección sobre la técnica

El tiquete de báscula es el documento que dice **cuánta carga había**. Anular
uno es legítimo —un pesaje mal tomado hay que poder anularlo— y tenía dos
huecos.

**El motivo en blanco pasaba.** Seis de los siete módulos con anulación validan
el motivo recortando espacios; éste validaba solo que no fuera vacío, así que un
motivo de **un solo espacio** entraba y quedaba guardado. Un tiquete anulado con
motivo en blanco es exactamente lo que alguien haría para esconder un repesaje.

**Y lo que cuelga del tiquete no se decía.** La planilla de despacho y el
movimiento de bodega **copian el peso** del tiquete en su propia columna. Al
anularlo, esos documentos seguían citando un peso cuyo tiquete ya no vale, y
nada lo mencionaba.

**No se bloquea**, y es deliberado: un pesaje equivocado tiene que poder
anularse aunque la planilla ya esté impresa, y bloquear dejaría el tiquete malo
vivo para siempre. Lo que se hace es **nombrar** los documentos que quedaron
colgando —la planilla por su número, no «hay documentos afectados»— y decir que
anular el tiquete **no los corrige solo**. Entre bloquear y callar, la tercera
salida es decir qué quedó inconsistente.

### La lección sobre la técnica, que vale más que los dos arreglos

**Contar por el nombre del error dio un falso positivo.** Este módulo usa
`REASON_REQUIRED` y los otros `MOTIVO_REQUERIDO`, así que el conteo decía que le
faltaba **la guarda entera** — y era falso: la guarda estaba, con otro nombre.
Lo verifiqué leyéndola antes de reportar nada.

Contar nombres encuentra inconsistencias de nombre. **La guarda hay que
leerla.** Y al leerla apareció la diferencia real, que era más fina de lo que el
conteo sugería: seis recortan espacios y uno no.

### Mi defecto del ciclo, y van dos del mismo tipo

**La detectora de aislamiento marcó mis dos consultas nuevas**, la tercera vez
en cuatro ciclos que encuentra una fuga en código que acabo de escribir: conté
las planillas y los movimientos por el id del tiquete **sin filtro de empresa**.
El tiquete ya venía acotado y sus hijas cuelgan de él, así que el razonamiento
era defendible — y lo cambié igual, porque apoyarse en un argumento que vive dos
consultas más arriba es lo que se rompe el día que alguien mueva el bloque a una
función propia. En GOS-181 ya aprendí que un marcador que promete «el alcance se
comprobó arriba» no se verifica solo.

Y cinco nombres de columna escritos de memoria en la siembra de la prueba
—`gross_kg`, `tare_kg`—: el tiquete no guarda bruto y tara sino el **primer**
pesaje y el segundo, porque un camión puede entrar vacío o cargado y cuál es
cuál depende de la operación. La base los nombró al primer intento.

---

## GOS-193 · «1.500» toneladas se cobraban como 1,5

`Number("1.500")` es **1,5**. En un sistema donde se escribe «1.500 toneladas»
queriendo decir mil quinientas, leer la cantidad con `Number` liquida **la
milésima parte** del movimiento — y la cuenta cuadra consigo misma: el total es
coherente con 1,5 toneladas, así que nada se ve raro hasta que el cliente
compara con su propia báscula.

Es el defecto 44-45-47 de la auditoría. El sistema ya lo había resuelto en
**nueve módulos** con la misma utilidad compartida, y faltaba justamente en el
que **produce el cobro al cliente**.

Lo encontré contando: catorce módulos reciben cantidades del cuerpo de la
petición y nueve usan la guarda. De los cinco que no, el de las tarifas
portuarias era el que cobra.

**Lo que no se rechaza son los decimales de verdad:** 1250,5 toneladas es
legítimo y pasa; lo que se rechaza es la forma con separador de miles, que es la
que se puede leer de dos maneras. Hay prueba de eso — sin ella estaría afirmando
que la guarda es estrecha sin haberlo medido, y una guarda que rechaza media
tonelada sería peor que el defecto.

### Uno de los cinco era MÍO, de ayer

En la bitácora de bienestar escribí `Number(mortality) || 0`, así que una parada
con **mil doscientos animales caídos** quedaba registrada como 1,2 — y la
mortalidad del lote, que alimenta la tasa, con ella. Son cabezas de ganado:
números enteros y sin moneda que resuelva la ambigüedad, el caso exacto que la
guarda existe para rechazar.

### Dos cosas que la suite me atrapó, y las dos valen

**Le cambié el nombre a un error que ya tenía contrato.** Mi guarda interceptaba
la cantidad en cero antes del servicio y devolvía un código nuevo; había una
prueba vieja que afirmaba el de siempre. **Ensanchar una guarda no es excusa
para renombrar lo que ya funcionaba**: la guarda ahora solo agrega el caso
ambiguo y deja pasar el resto al servicio, que lo rechaza como siempre. Queda
fijado desde los dos lados.

**Y mi comentario alejó una guarda de su consulta.** Al documentar la guarda de
cifras en la bitácora de bienestar, el INSERT quedó **fuera de la ventana de
líneas** que la detectora de alcance mira, y subió la deuda de 12 a 13. La
salida fácil era subirle el número. La correcta era que la consulta **se acote
sola**: ahora es un `INSERT … SELECT` que no inserta nada si el lote no está en
el alcance, y si no inserta, lo dice. Así el alcance no depende de que una
guarda siga estando cerca — que es exactamente lo que el comentario acabó de
demostrar que se rompe.

### Y lo que revisé y está bien

La **huella de integridad** no hacía falta ampliarla: los documentos que deben
poder probarse después están cubiertos por la firma, que guarda su propio
resumen. Y el **tiquete de báscula** no se puede editar después de cerrado — el
cierre exige estado abierto, así que un peso cerrado solo se cambia anulando,
que ahora deja rastro y nombra lo que queda colgando.

El **costeo de agro** ya rechazaba la cantidad ambigua. Lo afirmé igual, porque
el conteo dice qué archivo usa la guarda y no en qué campo: un conteo por
archivo no distingue «la usa donde importa» de «la usa en otro lado».

---

## GOS-194 · La cantidad de la que cuelga toda la operación

Cierra el último módulo con el defecto de números ambiguos: el alta de la
operación en la columna vertebral.

El defecto 38 de la auditoría ya había cerrado ahí la cantidad **negativa** y la
de **cero**. Faltaba la tercera, que es **la peor de las tres porque no se ve**:
`Number("1.500")` es 1,5, así que una operación de mil quinientas toneladas se
abría con una y media, **pasaba las dos validaciones que ya estaban** —es finita
y es mayor que cero— y de esa cantidad cuelga toda la columna vertebral: etapas,
documentos, costeo y tableros, todos coherentes con la milésima parte de la
carga.

Una cantidad negativa se nota en el primer tablero. Ésta no se nota en ninguno,
porque cuadra consigo misma.

**Y las dos validaciones viejas quedaron con sus códigos**, afirmados en la
prueba. Es la lección de GOS-193 aplicada antes de que la suite tuviera que
marcármela: ensanchar una guarda no renombra lo que ya funcionaba.

### Dos candidatos del conteo que NO eran defecto

Esto queda escrito para que el próximo no los vuelva a abrir, y es la mitad del
valor del ciclo:

- **Remisiones** lee la cantidad con `Number`, pero de una **fila de la base**,
  no del cuerpo de la petición. Una columna REAL de SQLite ya es un número: no
  pasa por la forma «1.500» nunca. **El conteo por archivo no distingue de dónde
  viene el dato.**
- **Exportación de carne** no recibe cantidades del cuerpo: su cálculo es de
  requisitos y certificados, no de tonelaje.

Las dos quedan con prueba, porque una afirmación de que algo NO es defecto
necesita respaldo igual que una de que sí lo es.

### El cierre del frente

Catorce módulos reciben cantidades del cuerpo. Ahora los que las leen sin la
guarda compartida son **cero**: nueve la tenían, tres eran falsos candidatos
—remisiones, carne y el costeo de agro, que ya estaba cubierto— y dos se
cerraron: la liquidación portuaria en GOS-193 y ésta.

Medido en la otra dirección: desactivada la guarda, la prueba vuelve a rojo.

---

## GOS-195 · Once fechas del negocio que salían del reloj del proceso

Cierra el frente de fechas, defectos 34-35-36 de la auditoría.

`new Date().toISOString().slice(0, 10)` es el día en **UTC**. Entre las 19:00 y
la medianoche de Bogotá eso ya es **mañana**, así que durante cinco horas de
cada día una vigencia que vence hoy se lee como vencida y una que empieza mañana
como vigente.

### Por qué sobrevivió a tres arreglos anteriores

El sistema ya había cerrado esto **tres veces** —la resolución de la DIAN, las
vigencias de funciones, la autoridad— y seguía vivo en **once sitios**. El caso
más claro estaba en el **mismo archivo** que un arreglo anterior:
`animalHealth.profileFor` usaba UTC y `densityRule`, quince líneas más abajo, ya
usaba el día de la operación. Misma pregunta —¿qué regla rige hoy?— y dos
relojes a quince líneas de distancia.

Así se ve este defecto cuando sobrevive: no es que nadie lo supiera, es que se
arregló una función y no la de al lado.

### Qué decidía cada una

| sitio | lo que decide |
|---|---|
| perfil regulatorio animal | la densidad permitida por cabeza y los límites de viaje |
| certificación de báscula | si el peso que respalda un despacho vale ante alguien |
| registro de planta de carne | si una planta puede exportar a ese destino |
| requisitos del destino | lo mismo, por el otro lado |
| avance del plan de SST | qué está vencido en el plan |
| antigüedad del anticipo | en qué tramo de mora cae lo no legalizado |
| **suscripción de módulo** | **si un módulo pagado se abre** |
| vigencia de tarifa | si una tarifa se muestra vencida |
| fecha de emisión en finanzas | el día que queda escrito en el documento |
| fecha de ejecución en SST | el día en que se dice que se hizo |
| código de caso de aduanas y de compras | la fecha dentro del propio código |

**Ninguna se ve:** todas devuelven un número o un sí plausible.

### El detector encontró cinco que yo no había visto

Arreglé seis a mano leyendo, escribí el detector, y **marcó cinco más** —entre
ellas la suscripción de módulo, en el archivo de aislamiento, que es el último
sitio donde lo habría buscado leyendo—. La diferencia entre leer con cuidado y
medir es exactamente esos cinco.

El detector busca **el día** —`slice(0, 10)`— y no `new Date()` a secas, porque
comparar dos instantes con el reloj del proceso es correcto y marcarlo haría que
acuse a lo que funciona. Y no cuenta los comentarios: varios archivos
**explican** el defecto citando la expresión, y contarlos haría que el detector
marque la documentación del arreglo. Es el error que ya me costó tres intentos
en GOS-180, aplicado al revés y evitado de entrada.

### Lo que revisé y NO era defecto, con prueba

- **`permitStatus`** compara dos **instantes** —`valid_until` guardado en UTC
  contra el reloj— y para eso no hace falta zona: los dos lados son el mismo
  reloj. Cambiarlo no arreglaría nada y agregaría una conversión que sí puede
  equivocarse.
- Los **`*_at` de autoridad** son sellos de auditoría, que el sistema deja en
  UTC a propósito porque de un sello importa el **orden**, no en qué día
  calendario cayó.

### Mi defecto del ciclo

`node --check` pasó con un `require` que faltaba, **dos veces**: el módulo
compila y revienta cuando la función corre. Las dos las atraparon las pruebas, y
es el mismo aprendizaje de GOS-188 en otra forma — comprobar la sintaxis no es
comprobar que funciona.

Y cuatro nombres de columna de memoria en las siembras: `reg_profiles` no tiene
`name` sino `country_name`, y `port_scales` **no tiene columna de empresa**,
porque la báscula es del puerto y no de una empresa del grupo. Esa última la
supuse por costumbre y la base me corrigió.

### Lo que midió una zona de operación fuera del continente, y por qué NO lo arreglé

Después de cerrar el frente corrí la suite con `GOS_TIMEZONE=Pacific/Kiritimati`
—UTC+14, el extremo opuesto del mundo— por si el arreglo había dejado algo
apoyado en Bogotá. **Fallan 19 pruebas**, y fui a ver si era el sistema.

**No lo es: es la aritmética de mis propios ayudantes de prueba.** Varios
construyen «ayer» así: toman el día de la operación, lo anclan a las 12:00 UTC,
suman o restan días y vuelven a convertir al día local. Medido:

| zona | hoy | «ayer» calculado | ¿es anterior a hoy? |
|---|---|---|---|
| America/Bogota | 2026-12-10 | 2026-12-09 | sí |
| Pacific/Kiritimati | 2026-12-11 | 2026-12-11 | **no** |

En UTC+14 las 12:00 UTC ya son las 02:00 del día siguiente, así que el viaje de
ida y vuelta se corre un día y «ayer» cae en hoy: la credencial no está vencida
y la prueba falla con razón — **la prueba, no el código**.

**No lo arreglo**, y el motivo no es pereza: el ancla al mediodía está elegida y
documentada en `utils/fechaLocal.js` para «toda zona **del continente**», y GLV
opera en Colombia, Brasil y Miami —UTC-3 a UTC-5—. Reescribir 19 pruebas para
una zona en la que el negocio no opera es trabajo que nadie pidió sobre un
supuesto que el código ya declara.

Queda medido y escrito porque el día que GLV abra en Asia, esto es lo primero
que hay que arreglar, y porque la alternativa —no decirlo— dejaría a cualquiera
creyendo que la suite pasa en cualquier zona.

---

## GOS-196 · El índice de precios se leía y nadie lo escribía

Antes de esto revisé los cuatro puntos que quedaban de la orden de trabajo
—**52, 55, 57 y 58**— y **los cuatro están cerrados**, tres desde el 7 de
diciembre y el cuarto levantado como falso positivo. No me quedé con lo que dice
el documento: lo comprobé en el código —la bitácora `CLIENT_UPDATED` de la ficha
de cliente, la línea `EVIDENCIA_APORTADA` del expediente y el `dias_abierto` del
listado de despachos están los tres puestos—. Con eso, **el punto (1) de la
orden de trabajo está completo.**

Del punto (2), los módulos contables, **lo único que falta es Brasil —NF-e y
NFS-e—**, y está bloqueado en una decisión suya: qué proveedor tecnológico.
Construir contra un proveedor genérico produce una capa de abstracción que no le
sirve a ninguno.

Así que seguí con la lista de tablas huérfanas, y cerré la más chica y la única
que no necesitaba ninguna decisión: `agro_price_index` tenía tabla, tenía una
consulta que la **lee** con su límite de doscientas filas, y nada que la
escribiera. Esa lista salía **vacía para siempre** y la pantalla de agro mostraba
un índice de precios sin un solo precio.

### Las dos cosas que sí decidí, y por qué

**Una cotización repetida del mismo día no se sobrescribe:** se rechaza nombrando
el valor que ya está. La clave única ya lo impide en la base, y sobrescribir
sería peor que rechazar — ese precio **puede estar ya usado en un costeo**, y
cambiarlo por debajo dejaría el costeo apoyado en un número que ya no existe.
Corregir una cotización mal tomada es la **pregunta 19**, no un valor por omisión
mío.

**La fuente no es obligatoria pero se avisa.** Un precio de mercado sin fuente
escrita es un número que nadie puede defender cuando pregunten de dónde salió el
CIF. La columna admite nulo y exigirlo es decisión suya — mismo trato que el
motivo del cambio en una versión de documento.

Y la clave es por **índice, producto y día**, no solo por día: dos índices
distintos cotizan el mismo lunes, y eso es lo normal. Hay prueba, porque una
guarda solo por día habría impedido registrar el FOB y el CFR del mismo día.

### Mis dos defectos, los dos ya conocidos y los dos medidos

**Un `require` que faltaba, tercera vez en dos ciclos.** `node --check` pasa, el
módulo carga, y falla **solo cuando esa rama se ejecuta** — en este caso la de
«sin fecha, usa el día de la operación». Lo encontré ejercitando ese camino a
propósito, no leyendo.

**Y la detectora de campos de agro no crecía con la pantalla**, segunda vez: le
inyecté un campo inventado en el bloque nuevo y siguió verde, porque su lista de
raíces no lo miraba. La diferencia con la primera vez es que **esta vez lo
busqué**: medir en la otra dirección después de agregar un bloque ya no es un
paso opcional del ciclo.

---

## GOS-197 · Una torre de control que no podía decir dónde va el camión

`ct_positions` y `ct_alerts` tenían tabla, con sus columnas completas —la
posición con velocidad, rumbo, odómetro e ignición; la alerta con contacto,
escalamiento y resolución— y **nadie las escribía nunca**.

Una torre de control sin posiciones no puede decir dónde va el camión, y sin
alertas registradas no puede explicar después por qué avisó **ni demostrar que
avisó**.

### Lo que NO decidí, y es la parte importante

**Cuándo se levanta una alerta sola** —a qué velocidad, cuántos metros fuera de
ruta, cuántos minutos detenido— es política del negocio: depende de lo que GLV
haya acordado con sus clientes y sus transportadoras. Un umbral inventado por mí
haría que la torre avise de lo que no importa y calle lo que sí, **y a la tercera
alerta falsa nadie vuelve a mirar la pantalla**. Es la pregunta 20.

Lo construido es lo mecánico: registrar la posición que llega, levantar la
alerta cuando el operador ve algo, y los tres pasos que una torre hace con ella
—contactar, escalar, cerrar—, que son justo las columnas que la tabla ya tenía
sin llenar. Cada paso exige decir en qué quedó: registrar un contacto sin
resultado es anotar que se llamó, no que se verificó.

### Tres decisiones que conviene conocer

**«Sin rastro» no es «sin novedad».** Un despacho sin posiciones responde
`sin_rastro: true` y la pantalla lo pinta en amarillo. Un vacío presentado como
normalidad es lo que hace que nadie pregunte por el camión que dejó de reportar
— y un camión que dejó de reportar se ve igual que uno que nunca reportó: las
dos hay que ir a mirarlas.

**La última posición es la más reciente del camión, no la que llegó de último.**
Las posiciones llegan por red y no siempre en orden; se ordenan por la hora del
reporte. Hay prueba que las manda desordenadas a propósito.

**Una posición imposible se rechaza y no entra al rastro.** Fuera del rango de
latitud o longitud pone el camión en un sitio que no existe, y guardarla
ensuciaría el rastro de todas las demás.

### Mi defecto del ciclo: la detectora me corrigió dos veces seguidas

Las tres escrituras de la alerta las marcó el detector de alcance **dos veces**:

1. La primera porque el filtro de empresa vivía solo en la consulta previa — «se
   salva por el vecindario».
2. La segunda porque lo puse en una variable declarada quince líneas más arriba,
   y la convención del detector es que el filtro **se derive al lado de la
   consulta**.

**Conformé el código a la convención en vez de ensanchar el detector**, que es la
regla de este proyecto: un detector que se ensancha para que una prueba pase deja
de detectar. Las tres llamadas iguales se ven repetitivas y son exactamente lo
que la convención compra — el día que alguien mueva uno de esos bloques, se lleva
su filtro puesto.

---

## GOS-198 · Una torre que sabía dónde va el camión y no si va tarde

`ct_checkpoints` tenía tabla —secuencia, nombre, coordenadas, obligatorio y la
hora prevista de paso— y **nadie la escribía nunca**. Y los cinco corredores de
`ct_routes` están sembrados desde el primer arranque y **tampoco los leía
nadie**: no había forma de verlos ni de ponerle puntos a ninguno.

GOS-197 cerró el «dónde va»: las posiciones. Lo que seguía faltando es contra
qué comparar, y eso es el plan del recorrido. Sin puntos de control, la pregunta
que hace el cliente —«¿va tarde?»— no tiene respuesta posible.

### Lo que NO se construye, y es a propósito

El sistema **no declara que el camión pasó** por un punto. Decidirlo exige un
radio —a cuántos metros de la coordenada cuenta como paso— y ese radio es la
misma decisión del dueño que quedó abierta en la **pregunta 21**. Con un radio
inventado, un camión que pasa por la vía de al lado quedaría registrado como que
llegó, y el retraso se mediría contra un paso que no ocurrió. La pantalla lo
dice en vez de dejar creer que una columna vacía significa «no pasó».

### Cuatro decisiones que conviene conocer

**La hora prevista sale de la salida real.** Un despacho que no ha salido muestra
los puntos y ninguna hora de reloj, y lo dice. Calcularla desde la creación del
despacho diría que el camión va tarde por haberse creado ayer, y ésa es la clase
de cifra inventada que hace que nadie crea en la pantalla.

**«Sin corredor» y «corredor sin puntos» son dos cosas distintas** y no se
juntan: una se arregla asignándole ruta al despacho y la otra configurando el
corredor. Una pantalla que las confunda manda a arreglar lo que no es.

**El plan imposible se rechaza nombrando con qué choca:** dos puntos con la misma
secuencia dejan el recorrido sin orden; un punto previsto después de que el viaje
entero termine significa que la hora o el tránsito están mal; y el punto 3 no
puede estar previsto antes que el 2 —se comprueba contra los vecinos guardados,
no contra el orden en que se teclearon—.

**Un punto sin coordenada se guarda y avisa:** sirve para el orden del recorrido
y no se puede cruzar con el rastro, que viene en coordenadas. Se dice al
guardar, no se descubre el día que alguien intente compararlos.

---

## GOS-199 · Doce endpoints que el contador daba por cubiertos

El trinquete de endpoints sin pantalla marcaba **cero deuda**, y no porque no
hubiera: medía cada endpoint por el **trozo estático** de su ruta, y doce pasaban
porque **otra** pantalla del mismo módulo contenía ese trozo.

El que más pesaba era mío. `POST /livestock/lots/:id/welfare-log` lo construí en
GOS-187 y **ninguna pantalla lo llamaba**: la bitácora de bienestar —el documento
con el que se responde ante una autoridad sanitaria qué pasó con los animales
entre el cargue y el destino: si comieron, si bebieron, cuántos se cayeron,
cuántos murieron— no se podía llenar desde el sistema. El barrido lo daba por
cubierto porque el frontend contiene `/livestock/lots`, que la pantalla de
ganadería usa para listar lotes.

Es el **mismo defecto del «intento 1»** que este mismo archivo ya tenía
documentado para los adjuntos en GOS-180, vivo en la otra mitad del barrido.

### Cómo lo medí, y por qué no es ensanchar un detector

Rompí a propósito la llamada de la pantalla nueva —cambié la ruta por una
inventada— y **el barrido siguió verde**. Un detector que queda verde con la
llamada rota no está midiendo esa llamada. Después del arreglo, la misma rotura
lo pone rojo nombrando el endpoint.

Lo que se exige ahora: si la ruta tiene segmentos estáticos **después** del
parámetro —`/welfare-log`, `/checklist`, `/active`— cada uno tiene que aparecer
en el frontend. No inventa una convención: la plantilla del frontend ya los
escribe literalmente.

### Lo que quedó

**La bitácora de bienestar tiene pantalla**, dentro de ganadería, con su lote,
sus paradas en orden y el resumen —cuántas paradas, cuántas con agua, cuántos
caídos, cuántos muertos— sacado de las filas que se ven y no de un contador
aparte. Las cabezas se mandan **como las escribió la persona**, sin `Number`:
son cabezas de ganado y el servidor rechaza «1.200» por ambiguo, así que
convertirlo en la pantalla mandaría 1,2 y el rechazo no llegaría nunca.

**Los otros once quedaron nombrados en el trinquete**, comprobados a mano uno por
uno: busqué cada segmento final en todo el frontend y ninguno aparece ni una vez.
La lista pasó de 0 a 11 porque el detector dejó de darlos por cubiertos, no
porque alguien agregara lógica inalcanzable.

### Y un defecto mío que destapó la pantalla nueva

La detectora de listas cerradas marcó la pantalla de la bitácora: yo había
escrito **la lista de tipos de parada a mano**, y `registrarParada` aceptaba
cualquier texto —hacía `toUpperCase()` y nada más—. O sea el defecto completo de
GOS-50 otra vez: un «DESCANZO» se guardaba, quedaba **sin clasificar** en el
documento con el que se responde ante la autoridad, y no disparaba ninguna regla
ni entraba en ningún conteo.

No exenté la detectora. La lista vive en el servicio, se expone por
`GET /livestock/stop-kinds` —igual que las causas de no aptitud del dictamen, que
es el precedente del propio módulo— y **se valida**, nombrando los válidos en el
rechazo. `OTRO` existe a propósito para que ninguna parada real quede sin poder
anotarse, con el detalle en las observaciones.

Y el tipo **arranca vacío** en la pantalla: dejar uno preseleccionado sería
volver a tener un valor del servidor escrito en el frontend, en una línea en vez
de en un arreglo.

Dos cosas más de este ciclo, las dos mías. La detectora de campos de ganadería
**se quedó corta por segunda vez** en la misma pantalla. Y al ensancharla metí
una raíz equivocada —`f`, que es el estado del formulario— y aparecieron cinco
campos legítimos como inexistentes: la salida habría sido excusarlos en la lista
de exenciones, que es la maniobra que convierte un detector en un sello de goma.
Quité la raíz y dejé escrita la distinción: esta prueba mide lo que la pantalla
**lee de una respuesta**, no lo que escribe en un formulario.

### Los otros once

Los dos que más pesan: **generar la lista de verificación de una auditoría** —la
pantalla responde ítems y nada los crea, así que una auditoría nueva muestra una
lista vacía para siempre— y **numerar la factura electrónica y adjuntarle sus
archivos**, que son los dos pasos que convierten un documento en una factura
entregable. Y uno es con mucha probabilidad un **duplicado**: `PATCH
/users/:id/active`, porque la pantalla de administración desactiva por otra ruta.

---

## GOS-200 · La auditoría interna de una empresa la podía vaciar la otra

`mg_audits` y `mg_findings` **tienen** columna de organización y el alta la
sella. Lo que no filtraba por empresa era la lectura ni la escritura. Con el
número de una auditoría ajena se podía:

- leer su **porcentaje de cumplimiento**, que es el dato con el que esa empresa
  se presenta ante un certificador;
- **responderle los ítems**, y el resultado queda firmado como si fuera de la
  auditada;
- y **regenerarle la lista de verificación**, que **borra los ítems sin
  responder**. Eso no es una lectura indebida: es vaciarle el trabajo a otra
  empresa.

Y las dos listas —auditorías y hallazgos— salían completas, sin filtro, así que
el panel de una empresa mostraba las **no conformidades** de las otras dos del
grupo.

### Por qué el detector de fugas no lo vio, y la medición que importa

Porque `mg_audits` y `mg_findings` no estaban en `ORG_SCOPED`, el registro con el
que el detector decide qué vigilar. Una tabla con columna propia tampoco entra a
la deuda heredada —se descarta justamente por tenerla—, así que quedaban **en el
hueco entre las dos detectoras**.

**Medido: hay 31 tablas con columna de organización fuera del registro.** No
afirmo que las 31 sean huecos: muchos servicios filtran a mano, y el registro es
una lista curada, no un inventario. Lo que sí es cierto es que en esas 31 nada
comprueba que el filtro esté. La lista, para revisarlas una por una:

```
audit_log            operations            logistics_ops        charter_fixtures
visual_evidence      count_events          client_deliveries    mg_audits ✔
mg_findings ✔        agro_costings         doc_template_overrides
doc_issuances        vet_inspections       organization_modules dsc_sequences
cj_funds             cj_sequences          cj_expense_rules     rt_concepts
rt_withholdings      rt_certificates       rt_sequences         prof_credentials
ct_remissions        svc_orders            fx_declarations      fx_settings
purchase_requests    purchase_orders       goods_receipts       si_tax_events
```

Las dos marcadas quedan cerradas y registradas en este ciclo. Las que más pesan
de las que siguen, a ojo: `cj_funds` (el saldo de caja menor), `prof_credentials`
(las credenciales profesionales), `fx_declarations` (declaraciones de cambio) y
`purchase_orders`. Hay que comprobarlas con **pruebas de conducta**, no leyendo:
el detector mide la forma del código y una prueba de cruce mide lo que el sistema
hace.

### Cómo se cerró

Cada consulta deriva su filtro **al lado**, que es la convención que este
repositorio pagó con GOS-193: el alcance no puede depender de que una guarda siga
estando cerca, porque un comentario de más la aleja. Los dos `UPDATE` se acotan
solos y **dicen si no cambiaron nada** —si la fila dejó de estar en el alcance
entre la lectura y la escritura, la diferencia entre «se guardó» y una respuesta
que miente—. El ítem de auditoría no tiene columna de empresa: es hijo de su
auditoría y se acota por ella con un `EXISTS` en la misma consulta.

Y una auditoría ajena responde **404, no un resumen vacío**: un cero presentado
como respuesta válida dice «esta auditoría no tiene nada pendiente», cuando lo
que pasa es que es de otra empresa. Las dos cosas se ven igual en la pantalla y
se arreglan distinto.

Las dos tablas entran a `ORG_SCOPED` **después** de que sus consultas filtran,
que es la regla de esa lista. Medido en las dos direcciones: quité un filtro a
propósito y el detector volvió a marcarlo por nombre.

### Y el hueco de pantalla del mismo módulo

`POST /management/audits/:id/checklist` era el peor de los once de GOS-199. La
pantalla pintaba el visto verde de **«todos los requisitos respondidos»** cuando
no había ítems, así que **una auditoría recién creada salía como cumplida sin una
sola pregunta contestada** — y no había forma de generar la lista. Ahora cero
ítems se ve como «sin empezar», con el botón que la genera, y con los ítems ya
generados se ofrece volver a generar diciendo que **borra los que están sin
responder** y conserva los respondidos, que es lo que el servidor hace.

Quedan **diez** en el trinquete.

---

## GOS-201 · El saldo de caja menor: medir antes de alarmar

GOS-200 midió **31 tablas con columna de organización fuera del registro** que
el detector de fugas vigila, y dije que no afirmaría que las 31 fueran huecos.
`cj_funds` —el saldo de caja menor, la primera de la lista por lo que pesa— era
una de ésas. **No era un hueco**, y el resultado vale escrito: de ocho consultas,
siete filtraban. La octava —la lectura del saldo para el aviso de reactivación—
**se salvaba por el vecindario**: el fondo llegaba de un documento ya acotado.

Es el defecto que este repositorio cerró siete veces, y la última vez fue **un
comentario de más** el que alejó la guarda. Así que lo que se hizo no es cerrar
un agujero: es poner bajo vigilancia una convención que hoy se cumple a mano.
`cj_funds` entra al registro, esa consulta deriva su filtro al lado, y si la fila
no está en el alcance **no se inventa un saldo cero** —diría que el fondo quedó
en negativo cuando lo que pasa es que no se pudo leer—.

### Y una prueba mía que no medía nada, atrapada por su propia guarda

La prueba de conducta afirmaba que la empresa B no puede cargar un gasto contra
el fondo de A. Pasó. Y no medía nada: mi tipo de documento —«GASTO»— **no
existe**, así que el rechazo era `TIPO_INVALIDO` y no tenía nada que ver con el
alcance. Lo atrapó la afirmación que puse al lado: **que la misma petición hecha
por la dueña SÍ funcione**. Sin ella, la prueba habría dicho «aislado» para
siempre.

Es la tercera vez que el mismo patrón aparece en este proyecto —la nómina
afirmando que algo era mayor que cero sin que nadie tuviera un cargo costeado,
el saldo del anticipo comparado contra dos campos inexistentes— y la lección es
la misma: **una prueba de que algo se rechaza no vale sin la prueba de que lo
legítimo se acepta.** Después hubo un segundo nombre escrito de memoria en la
misma prueba, `third_party_name` por `counterparty_name`; los dos los leí del
servidor.

Medida también en la otra dirección: quité el filtro del fondo a propósito y la
prueba se puso roja nombrando el caso.

### Lo que queda de la lista de 31

Siguen por comprobar, en orden de lo que pesan: `prof_credentials` (las
credenciales profesionales, que bloquean firmar un dictamen), `fx_declarations`
(declaraciones de cambio), `purchase_orders` y `rt_certificates`. **Con pruebas
de conducta, no leyendo**: este ciclo acaba de mostrar que leer el código habría
dado la respuesta equivocada en las dos direcciones —`cj_funds` parecía un hueco
y no lo era; mi prueba parecía medir y no medía—.

---

## GOS-202 · La credencial profesional: tampoco era un hueco, y por qué se mide igual

Segunda de la lista de 31 de GOS-200, y la que más pesa después del dinero: una
credencial **verificada** es lo que habilita a firmar un dictamen veterinario, y
una **vencida o de baja** bloquea al profesional. Verificar la credencial de otra
empresa es decidir quién firma allá; darla de baja es bloquear a un profesional
ajeno en plena operación. Y una credencial verificada por quien no debía **no
vale ante la autoridad sanitaria del destino**: el embarque parecería tener
dictamen y no lo tendría.

**No era un hueco.** Las tres consultas que reciben un id de la petición
—verificar, dar de baja, ver las de una persona— filtran, y las tres quedan
medidas **en las dos direcciones**: quitando cada filtro a propósito, la prueba
de conducta se pone roja nombrando el caso. La tercera la tuve que medir aparte
porque mi primer sabotaje no tocaba su consulta: tiene un `AND active = 1` en
medio y el reemplazo no casaba. Un sabotaje que no llega a la línea que quiere
medir deja la prueba sin medir y a mí creyendo que la medí.

### Dos consultas que NO se acotan, y la marca dice por qué

`habilitanteDe` y su mitad de «¿hay una vigente?» buscan las credenciales **de
una persona**, y la empresa la da la persona: todos sus llamadores pasan el id de
**quien actúa**. Exigir además que la empresa del actor coincida con la de su
propia credencial es la misma condición dos veces. Quedan con la marca
`ALCANCE GLOBAL A PROPOSITO` y su motivo escrito —es el mismo caso que
`routes/profile.js`, exento por archivo por lo mismo— y con la condición de
retirada anotada: **si algún día un llamador le pasa el id de otra persona
recibido por la petición, hay que quitar la marca y acotar.**

### Dos defectos míos en la misma prueba

**Un nombre de campo escrito de memoria, el cuarto del día:** `motivo` por
`reason`. Lo atrapó —otra vez— la afirmación de que lo legítimo SÍ funciona.

**Y una prueba que podía no afirmar nada:** envolví dos comprobaciones en
`if (status === 200)`, así que si esa ruta hubiera contestado 404 —o cambiado de
nombre— la prueba habría seguido verde sin medir. Es la trampa del `?? 0` del
saldo del anticipo con otra cara: **un respaldo que convierte «no medí» en «medí
y salió bien»**. Ahora afirma primero que el jefe de la propia empresa las ve, y
que traen el número de la tarjeta, que es el dato que no debe cruzar.

### Lo que queda de la lista de 31

`fx_declarations`, `purchase_orders`, `rt_certificates` y `doc_issuances`. El
patrón de los tres ciclos es consistente: las tablas **ya estaban acotadas a
mano**, y lo que faltaba era que algo lo vigilara. Dos de tres tenían además una
consulta salvándose por el vecindario.

---

## GOS-203 · La declaración de cambio, y la medición que explica la convención

Tercera de la lista de 31, y la primera que no es un dato interno: una
declaración de cambio es lo que se le responde al **Banco de la República** por
las divisas de una exportación. Declarar la de otra empresa afirma ante el
regulador que esa empresa reintegró lo que no reintegró, con un intermediario del
mercado cambiario y una referencia bancaria que no son suyos. Marcarla «no
aplica» la hace desaparecer del pendiente de reintegro de la otra sin que lo
sepa. Y **reabrirla** le deshace un trámite ya cerrado.

**Tampoco era un hueco:** `propia()` acota la lectura y la prueba de conducta lo
midió —la empresa B no pudo en ninguno de los tres caminos—. Lo que pasaba es que
las **tres escrituras se salvaban por el vecindario**.

### La medición que vale escrita

Quité el filtro propio del `UPDATE` **dejando `propia()` intacta** y corrí las
dos capas por separado:

| | prueba de conducta | detector de fugas |
|---|---|---|
| con el filtro | verde | verde |
| **sin el filtro propio** | **verde** | **rojo** |

Es la demostración exacta de por qué la convención existe: **la prueba de
conducta no puede ver este riesgo**. Hoy el vecindario protege, así que nada
falla; el día que alguien mueva ese bloque —o le meta un comentario en medio, que
es como pasó en GOS-193— se abre en silencio y ninguna prueba de comportamiento
se da cuenta. El detector sí.

Las tres escrituras derivan ahora su filtro al lado y **dicen si no cambiaron
nada**: la diferencia entre «se declaró» y una respuesta que miente sobre un
trámite ante el regulador.

### Mi defecto: un sabotaje mal armado mide tan poco como no sabotear

La primera medición dio **rojo en la conducta**, que no era lo que esperaba.
Antes de escribirlo como hallazgo fui a ver por qué: había quitado el filtro del
SQL **y dejado sus parámetros** en el `.run()`, así que la consulta reventaba con
un 500. El rojo era mi sabotaje roto, no una señal.

Es la **segunda vez hoy**: en GOS-202 el sabotaje no llegó a la línea que quería
medir porque el texto no casaba. Las dos veces el síntoma fue el mismo —un
resultado que no cuadraba con lo que el código dice— y la regla que saco es:
**un sabotaje es un programa, y hay que comprobar que es válido antes de creerle
su rojo.** Un rojo por una excepción no dice nada sobre el alcance.

### Lo que queda de la lista de 31

`purchase_orders`, `rt_certificates`, `doc_issuances`. El patrón se mantiene en
cuatro de cuatro: **las tablas estaban acotadas a mano y lo que faltaba era que
algo lo vigilara**, con una o varias consultas salvándose por el vecindario.

---

## GOS-204 · El tablero ejecutivo sumaba las compras de las otras empresas

Las dos últimas con peso de dinero de la lista de 31. **Y acá sí había
defecto**, por primera vez en cuatro ciclos.

El informe ejecutivo calcula su filtro de empresa, lo usa para el inventario, y
**tres de sus cifras lo ignoraban**:

- **las solicitudes de compra pendientes** y **las órdenes de compra
  pendientes**: cifras de otras empresas presentadas como las suyas. No es un
  dato faltante, es un número equivocado, y sobre él se decide;
- **la lista de órdenes vencidas**, que es la peor: traía el código de la orden,
  la fecha y el **nombre del proveedor** de las órdenes vencidas de las otras dos
  empresas del grupo.

Las tres acotadas, con prueba de conducta en las dos direcciones y las dos tablas
registradas en el detector. La prueba afirma además que **una orden propia sí
mueve la cifra**: sin eso, pasaría igual con un tablero que devuelve siempre el
mismo número.

### Lo que NO se acotó, y es decisión suya

La cifra de **alertas operativas** cuelga de `tasks`, que **no tiene columna de
empresa**. Que un supervisor vea las tareas de las tres es el comportamiento
declarado mientras usted contesta la **pregunta 15**. Acotarla acá habría
decidido esa pregunta por usted, en una cifra de un tablero y sin decirlo.

### Dos defectos míos, y uno es de una detectora

**Un falso positivo que yo creé.** Al registrar `purchase_orders`, el barrido de
arneses acusó de «sembrar sin empresa» a esta línea:

```js
existe: () => /INSERT INTO purchase_orders/.test(leer("routes/procurement.js"))
```

Eso no siembra nada: es una detectora preguntando si el código tiene ese INSERT.
El barrido ya excusaba el INSERT dentro de una **cadena**, pero una expresión
regular no es una cadena. Lo acoté con la misma disciplina que el caso anterior
—la regla es estrecha a propósito, porque una ancha excusaría una siembra de
verdad que tenga una barra en algún valor— y **la exención quedó con prueba en
las dos direcciones**: que esa forma no cuente, y que una siembra auténtica con
una fecha `2026/01/15` en la misma línea sí.

**Y cinco nombres de campo o requisitos de columna escritos de memoria en esta
prueba**: `title` es obligatorio en la solicitud, las cifras viven bajo `kpis` y
se llaman `pending_purchase_orders`… Mi primera versión las buscaba en la raíz
con dos nombres inventados: los dos daban `undefined`, y sin la afirmación de
tipo que puse al lado, las comparaciones habrían sido `undefined === undefined`
—verdes y sin medir nada—.

También tropecé con algo que ya me había pasado en esta sesión: el informe
reventaba con un 500 en mi arnés porque `operational_alerts` **la crea el
enrutador de gobernanza al cargarse**, y mi prueba no lo cargaba. El 500 no tenía
nada que ver con el alcance.

### Cierre de la lista de 31

Quedan `rt_certificates` y `doc_issuances`, las dos sin peso de dinero. El
balance de los cuatro ciclos: **tres tablas estaban bien y una no**, y la que no
lo estaba no era un camino de escritura sino un **tablero** — el sitio donde una
cifra equivocada se lee como un hecho.

---

## GOS-205 · El soporte emitido de una empresa lo podía anular la otra

`doc_issuances` es el registro de los soportes que GOS emite: el acta de recibo
de un descargue, la entrega de dotación, el informe de operación. La tabla tiene
columna de organización y la emisión la sella. **Nada más la filtraba.**

Medido con prueba de conducta **antes de tocar el código**: la empresa B
**anuló** y **reimprimió** un soporte de A, y lo leyó completo con su número, su
título y su huella de contenido.

Anular el soporte de otra empresa le deja una operación **sin el papel con el que
se defiende** —el acta de un recibo, la entrega de dotación con la que se
responde en una inspección de trabajo— y el sistema lo muestra **anulado con
motivo**, así que parece una decisión de esa empresa y no lo fue.

Y era más ancho de lo que la prueba buscaba: **las cuatro listas también
cruzaban** —todos los soportes emitidos, los de una entidad, lo pendiente de
acusar por área y las reimpresiones sospechosas—. El acuse de recibo también, que
habría dejado registrado que un área de otra empresa recibió el papel.

Cerrado: nueve consultas acotadas, cada una con el filtro al lado; la anulación y
el acuse se acotan solos y **dicen si no cambiaron nada**. `doc_issuances` entra
al registro del detector. Medido en las dos direcciones, y con el sabotaje
comprobado como programa válido antes de creerle el rojo —la lección de GOS-203—.

### El balance de este frente, que es lo que importa

Cinco ciclos, cinco tablas de la lista de 31:

| tabla | ¿había hueco? |
|---|---|
| `cj_funds` (caja menor) | no — una consulta salvándose por el vecindario |
| `prof_credentials` | no — dos consultas con alcance global legítimo |
| `fx_declarations` | no — tres escrituras salvándose por el vecindario |
| `purchase_orders` / `purchase_requests` | **sí** — tres cifras de un tablero |
| `doc_issuances` | **sí, y el peor** — leer, reimprimir y **anular** |

Dos de cinco eran huecos de verdad, y **ninguno de los dos estaba donde yo
habría mirado primero**: uno era un tablero y el otro un módulo de papelería.
Los tres que no lo eran tenían todos una consulta apoyada en su vecina.

La conclusión práctica: **el método es el que encuentra, no la intuición.** Prueba
de conducta primero, sabotaje después, y registrar la tabla para que la
convención quede vigilada.

### Lo que queda

De la lista de 31 queda `rt_certificates` —los certificados de retención, que
tienen dos consultas por id sin filtro, con `propia()` arriba— y las que no son
de dinero: `audit_log`, `operations`, `logistics_ops`, `visual_evidence`,
`count_events`, `client_deliveries`, `agro_costings`, `vet_inspections`,
`organization_modules`, las cuatro de consecutivos, `rt_concepts`,
`rt_withholdings`, `ct_remissions`, `svc_orders`, `fx_settings`,
`goods_receipts`, `si_tax_events`, `doc_template_overrides`, `charter_fixtures`.

---

## GOS-206 · Los certificados de retención, y por qué este cierre es corto

Última de la lista de 31 con peso contable. **No era un hueco y no le hice
prueba de conducta**, y el motivo vale escrito porque es una decisión de
proporción, no un descuido:

Las dos consultas que el detector marcó **no reciben un id de la petición**. Una
lee el certificado que acaba de insertar el mismo bloque, tres líneas arriba; la
otra busca el certificado afectado por una retención que ya se leyó acotada. No
hay forma de que llegue el id de otra empresa, así que una prueba de cruce no
tendría qué cruzar — y una prueba que no puede fallar es la que enseña a ignorar
las que sí.

Lo que sí hice: conformar las cuatro consultas a la convención y registrar la
tabla. Una de ellas **borra filas** —las líneas del certificado anulado, para
que sus retenciones se puedan volver a certificar— y ésa se acota sola contra su
certificado padre: que un borrado dependa de que la guarda siga estando cerca es
exactamente lo que el detector existe para no permitir.

Y una que sí cambia lo que el sistema dice: el aviso de «esta retención estaba en
el certificado X, que sigue emitido» podía nombrar **el certificado de otra
empresa**. El aviso es correcto y el número que citaba podía no ser suyo.

### Cierre del frente de aislamiento

Seis ciclos. **Dos huecos de verdad** —el tablero ejecutivo y los soportes
emitidos—, cuatro tablas que ya estaban bien pero sin vigilancia, y **siete
tablas nuevas en el registro del detector**: `mg_audits`, `mg_findings`,
`cj_funds`, `prof_credentials`, `fx_declarations`, `purchase_orders`,
`purchase_requests`, `doc_issuances` y `rt_certificates`.

De las 31 quedan las que no tocan dinero ni documentos con valor probatorio.
Las reviso cuando no haya nada de más valor por delante: hoy lo hay —diez huecos
de pantalla y diecinueve tablas que nadie escribe—.

---

## GOS-207 · Una factura emitida sin su XML firmado de este lado

`POST /einvoicing/:id/files` existía sin pantalla. **El XML firmado ES la
factura** ante la DIAN —el PDF es solo la copia legible—, así que un documento
emitido sin su XML guardado tiene la factura allá y **el respaldo en ninguna
parte**. El día que la DIAN o el cliente pidan el soporte, no está.

Y había una segunda mitad del hueco: **el detalle del documento no decía si
estaba guardado**, así que tampoco había forma de saber a qué facturas les falta.
Un hueco que no se puede ver desde ninguna pantalla no se cierra nunca.

Ahora el detalle devuelve si está, su huella SHA-256, el tamaño del XML, la
referencia del PDF y si trae el acuse de la DIAN. **No devuelve el XML**: son
cientos de kilobytes por documento y lo que se mira es que esté. Un documento ya
emitido sin respaldo se pinta en amarillo diciéndolo.

Tres decisiones que conviene conocer:

**El XML es obligatorio y el PDF no alcanza.** Guardar solo el PDF dejaría el
documento pareciendo respaldado.

**Guardar otra vez REEMPLAZA**, y la pantalla lo advierte antes: si el proveedor
reenvió un XML corregido es lo que se quiere, y si no, se pierde el que
respaldaba lo emitido. Hay prueba de que la huella cambia cuando el XML cambia,
que es para lo único que una huella sirve.

**La huella que devuelve el guardado y la que muestra el detalle son la misma**,
con prueba: dos sitios que calculan lo mismo por separado se desincronizan.

### El botón de numeración propia, condicionado a propósito

`POST /einvoicing/:id/number` también estaba sin pantalla. Su botón **solo
aparece cuando la numeración es PROPIA**: con la numeración en PROVEEDOR —el modo
que usted eligió, y el que viene por omisión— el servidor **se niega a numerar**,
así que un botón visible siempre sería un botón que contesta «acá no se numera».
Hay prueba de ese rechazo, que es lo que justifica la condición: si algún día
respondiera 200, la pantalla estaría escondiendo algo que funciona.

### Mis defectos: siete nombres de memoria en una sesión

En esta prueba fueron tres más: `issueDate` obligatorio, las líneas en
`snake_case` —escribí `unitPrice` y la base reventó con «NOT NULL constraint
failed»— y `issue_date` obligatorio también al sembrar por SQL. Van **siete en el
día**, y el patrón es claro: **escribo el nombre que tendría sentido, no el que
el servidor usa.** Las siete veces el servidor tenía razón y las siete las
encontró el primer intento de correr la prueba, no una revisión.

Y dos veces lancé el build desde la carpeta equivocada y leí el error como si
fuera del código. La segunda ya la reconocí al leerlo.

Quedan **ocho** huecos de pantalla en el trinquete.

---

## GOS-208 · Recibir mercancía, y un hueco que no se podía cerrar

`POST /procurement/orders/:id/receipts` es la entrada de mercancía al
inventario: crea el movimiento de la bodega, crea o reusa el lote y marca cuánto
se recibió de cada línea. Estaba sin pantalla.

**Y la pantalla no se podía construir**, por una razón anterior: **ninguna
consulta devolvía las líneas con lo que falta por recibir**. El listado de
órdenes leía cantidad y costo solo para calcular el total. Dos piezas bien
escritas y nada que las conecte, igual que la factura sin su XML de GOS-207 — y
es un patrón que vale nombrar: **un endpoint de escritura sin la lectura que lo
acompaña es un hueco que no se cierra solo con una pantalla.**

Así que el ciclo trae las dos: el detalle de la orden —acotado por empresa, con
sus líneas, lo recibido y **lo pendiente calculado en el servidor**— y la
pantalla que recibe.

### Cuatro decisiones de la pantalla

**Lo pendiente lo calcula el servidor.** Si cada pantalla lo resta por su
cuenta, una lo redondea distinto y el recibo se pasa de lo pedido — y el
servidor lo rechaza con un error que parece un misterio.

**La cantidad va vacía, no en cero ni prellenada con lo pendiente.** Lo que entra
al inventario es lo que de verdad llegó al muelle, no lo que se pidió.
Prellenarla invita a confirmar sin contar. Hay un botón «todo» que copia lo que
falta, que es distinto de que venga puesto.

**Una orden que no está emitida no muestra el formulario**, porque el servidor la
rechaza con un 409 y el detalle lo dice antes: ofrecer el formulario para que
falle enseña que los botones mienten.

**El lote y el vencimiento son del renglón**, no del recibo: dos líneas del mismo
recibo pueden venir en lotes distintos.

### Lo que la prueba midió, además de lo obvio

Que el recibo **escribe el movimiento del inventario** —sin eso la bodega no sabe
que la mercancía llegó, y la orden quedaría marcada como recibida sobre un
inventario que no se movió—, que el lote queda con su código, y que **un renglón
que se pasa de lo pedido no entra y no entra nada del recibo**: un recibo a
medias deja la bodega diciendo una cantidad que nadie recibió.

### Mis defectos

**Dos nombres más de memoria**, van ocho en el día: el artículo se identifica por
`sku` y no por `code`, y `fmtMoneda(valor, FILA)` recibe la fila y no la moneda
—ése lo cacé **leyendo el ayudante antes de compilar**, que es la primera vez hoy
que lo atrapo antes de que lo atrape una prueba—.

Y una regla del sistema que yo no conocía y que es correcta: **quien crea la
orden no la puede emitir.** Mi prueba la creaba y la emitía con el mismo usuario;
hubo que meter una segunda persona, igual que en la operación real. El rechazo
del sistema me enseñó la regla.

Quedan **siete** huecos de pantalla.

---

## GOS-209 · Doce indicadores sembrados y ninguno medible

`POST /management/indicators/:id/record` existía sin pantalla, y la pantalla no
se podía construir: la consulta del catálogo devolvía código, nombre, meta y
periodicidad, y **ninguna devolvía los valores**. Un indicador con su meta y sin
un valor con el que compararse no indica nada, y desde la pantalla no había forma
de saber a cuáles les falta.

**Tercer ciclo seguido con el mismo patrón** —la factura sin su XML, la orden sin
lo pendiente, el indicador sin sus valores—. Ya no es una coincidencia: **cuando
este sistema dejó un endpoint de escritura sin pantalla, muy a menudo también le
falta la lectura**, y por eso el hueco sobrevivió. Lo anoto como regla de
búsqueda: al cerrar uno de los que quedan, mirar primero si hay de dónde leer.

### Cuatro decisiones

**«Sin medir» no es «en cero»**, y la tira de arriba cuenta cuántos están sin
medir porque es lo primero que mira una auditoría de certificación.

**Si cumple la meta lo dice el servidor**, con la dirección del indicador: en
unos «mejor» es más alto y en otros más bajo. Una pantalla que lo decida por su
cuenta se equivoca en la mitad de los casos — hay prueba con los dos sentidos y
el mismo número.

**La última medición es la del período más reciente**, no la que se escribió de
último: nada obliga a medir en orden y un cierre atrasado se registra después del
siguiente. Hay prueba que los escribe desordenados.

**Medir el mismo período reemplaza**, y la pantalla lo advierte antes de guardar:
el mismo período no puede tener dos resultados distintos.

### Mi defecto: una afirmación tautológica, cazada al releer

Escribí `assert.equal(v.recorded_name, JEFE.name ?? v.recorded_name)`. Si
`JEFE.name` fuera indefinido, eso **compara el campo contra sí mismo**: verde
para siempre, midiendo nada. Es el defecto del `?? 0` del saldo del anticipo
cometido otra vez, y esta vez lo atrapé **releyendo antes de empujar** en vez de
que lo atrapara otra detectora. Ahora lee el nombre de la base y afirma primero
que el arnés lo sembró.

Y un descuido mío de máquina: un comando suelto sin `DB_PATH` creó una base de
**66 MB** en el repositorio. Está ignorada por git, así que no habría llegado al
commit, pero el disco de esta sesión es una cuota fija. Borrada.

### Una pregunta nueva, la 23

`mg_indicators` y `mg_indicator_values` **no tienen columna de empresa**: hay una
sola medición por indicador y período para todo el grupo. Si las tres empresas
comparten un sistema de gestión certificado, es correcto. Si cada una tiene el
suyo, falta la columna — y entonces la cobertura de capacitación, la conformidad
y el resto se están promediando entre empresas distintas. No lo asumo.

Quedan **seis** huecos de pantalla.

---

## GOS-210 · Un soporte de compra que se podía enviar y nunca aceptar

`POST /purchase-support/:id/provider-response` existía sin pantalla. El documento
se podía emitir y enviar, y **no había dónde registrar lo que el proveedor
contestó**: todo soporte enviado se quedaba en ENVIADO para siempre. Y un
documento soporte que nunca llega a ACEPTADO **no sustenta la deducción que
existe para sustentar**.

**La regla de búsqueda de GOS-209 funcionó.** Después de tres ciclos seguidos en
los que faltaba la lectura, lo primero que hice fue comprobar si existía — y
existía: `GET /purchase-support/:id` ya traía el documento con su estado. Así que
este hueco se cerró con **un bloque dentro del panel que ya existe**, no con un
ciclo entero. La regla ahorró el trabajo que predijo.

### El campo que se pide sale de la regla, no de una lista

Colombia exige el **CUDS** y Brasil la **chave de acesso**, y el bloque lo
pregunta leyendo `GET /purchase-support/rules?jurisdiction=…`: el nombre con el
que se le dice a la persona sale de la misma fila. Hay prueba de que mandar el
campo de la otra jurisdicción **no cumple**, y de que el rechazo del servidor
**dice qué campo falta** — que es de donde la pantalla lo saca.

Aceptar sin ese identificador se rechaza, y el motivo está escrito en el
servicio: un documento ACEPTADO sin él **dice estar aceptado y no lo puede
probar**.

### Una falsa alarma mía, y cómo no llegó al informe

Antes de empezar creí haber encontrado algo peor: que la tabla de reglas estaba
**vacía** y que el identificador fiscal no se exigía nunca. Mi sondeo consultaba
una columna `rule_kind` que no existe —se llama `rule_code`— y sobre una tabla
que tampoco era la correcta: `dsc_rules` en vez de `dsc_jurisdiction_rules`. Las
reglas están ahí, las dos, completas.

**Lo comprobé antes de reportarlo**, y es la única razón por la que no quedó
escrito como defecto del sistema un error de mi consulta. Van nueve nombres
escritos de memoria en el día; éste fue el primero que iba a convertirse en un
hallazgo falso.

Quedan **cinco** huecos de pantalla.

---

## GOS-211 · Un accidente que nunca se investigaba

`PATCH /sst/incidents/:id/investigate` existía sin pantalla. Un accidente que
nunca se investiga deja el sistema de gestión **sin la causa y sin la acción**,
que es lo primero que pide un inspector.

Y había una señal que estuvo a la vista todo el tiempo: la pantalla de pendientes
de SST **ya mostraba la fecha de investigación**. O sea, la columna estaba ahí,
**vacía para siempre y sin forma de llenarla**. Una pantalla que muestra un campo
que nada puede escribir es una pista de un hueco, y conviene recordarla como
señal de búsqueda junto a la de GOS-209.

La lectura sí estaba —`GET /sst/incidents` devuelve las filas completas—, así que
otra vez bastó un bloque. **Segundo ciclo seguido en que la regla de búsqueda
acierta.**

### Lo que exige y por qué

Las tres obligatorias: **causas inmediatas, causas básicas y acciones**. El
formulario no deja guardar sin ellas porque el servidor las exige, y el motivo
está escrito donde se ve: un accidente con causa y sin acción **se repite**, y
una acción sin causa **no se sabe si sirve**. Hay prueba de los tres rechazos por
separado y de que ninguno deja la investigación a medias.

Y el **aviso del servidor se muestra tal cual**: cuando la acción correctiva no
está ligada a un hallazgo, la investigación queda registrada pero la acción «es
texto» —nadie la debe, nadie la vence, nadie verifica que sirvió—. Ese aviso es
la mitad del valor de la operación, y la lista de abajo, que ya existía, es donde
se resuelve. Hay prueba de que el accidente cae en ella.

### Mi defecto

**Décimo nombre de memoria del día**: `incident_code` es obligatorio al sembrar
por SQL. Lo encontró el primer intento de correr la prueba. El balance del día en
esto es claro: nueve los encontró el servidor o la base al primer intento, uno lo
cacé leyendo y **uno iba a convertirse en un hallazgo falso en el informe** —el
de las reglas del soporte de compra— y lo frené a tiempo.

Quedan **cuatro** huecos de pantalla.

---

## GOS-212 · La cola del RNDC que nadie podía resolver, y una cifra que mentía

El reporte al Registro Nacional de Despachos de Carga va en cola con reintento,
para que si el RNDC no responde el despacho no se detenga. Pero
`POST /control-tower/rndc/:id/result` —lo que registra qué contestó el RNDC—
estaba sin pantalla, y **la cola no se mostraba en ninguna parte**: solo se
contaba en una cifra del tablero. Un envío encolado se quedaba PENDIENTE para
siempre y nadie podía anotar el **radicado**, que es el número con el que el
conductor responde en un puesto de control.

### La cifra estaba mal, y nadie podía notarlo

El tablero contaba la cola así:

```js
cola.filter(q => q.status !== "OK" && q.status !== "ENVIADO")
```

La cola usa **PENDIENTE, ACEPTADO y RECHAZADO**. Ninguna fila es nunca «OK» ni
«ENVIADO», así que esa cifra contaba **todas** —los radicados también— y decía
que había más pendiente ante la autoridad del que había.

Es el mismo defecto de clase que el desplegable de hallazgos de GOS-50: un valor
escrito en la pantalla que el servidor no reconoce. **Acá no se notaba porque el
resultado es un número**, y un número equivocado se lee igual que uno bueno. Lo
encontré construyendo la pantalla, no buscándolo.

### Lo que la nota del trinquete decía, y era falso

La entrada de este endpoint en el trinquete decía «la cola SÍ tiene pantalla».
No la tenía. Lo escribí yo al inventariar los once, mirando que el panel
consultaba `/rndc/queue` — y lo consultaba **solo para contar**. Corregido en el
archivo con el motivo, porque una nota equivocada en un trinquete es peor que no
tenerla: hace que nadie vuelva a mirar.

### Los códigos transitorios ahora los sirve el servidor

`markRndcResult` decide con una lista —TIMEOUT, CONEXION, SERVICIO_NO_DISPONIBLE,
HTTP_5XX— si un envío **vuelve a la cola** o queda RECHAZADO. La lista vivía solo
en el servicio, así que la pantalla tendría que copiarla, y **una lista copiada se
separa de la que decide**: el día que se agregue un código, la pantalla seguiría
ofreciendo los viejos y un error reintentable quedaría marcado como rechazo
definitivo. Se expone, como las causas de no aptitud del dictamen en GOS-170.

La pantalla dice, antes de guardar, si el código que se escribió es transitorio
—y entonces el envío vuelve a la cola— o definitivo —y hay que corregir el
documento—.

### Mi defecto

**Undécimo y duodécimo nombre de memoria del día**: la ruta de encolar es
`POST /rndc/enqueue` con el despacho en el cuerpo (yo escribí
`/dispatches/:id/rndc`), en camelCase, y la columna es `payload`, no
`payload_json`. Las dos las cazó el primer intento de correr la prueba.

Quedan **tres** huecos de pantalla.

---

## GOS-213 · Una bodega sin moneda, y sin forma de declararla

Las bodegas se crearon antes de que la columna de moneda existiera, así que hay
bodegas **sin moneda declarada**. El endpoint para declararla existía sin
pantalla, y —otra vez la señal de GOS-211 al revés— la lista de bodegas del panel
mostraba código, nombre y país **pero no la moneda**: no es que mostrara un campo
muerto, es que **no mostraba el campo que importaba**, así que ni se veía a
cuáles les falta.

Una bodega sin moneda hace que la valorización de su inventario sea **un número
sin unidad**. El tablero ya avisa cuando mezcla monedas; esto es lo que permite
arreglarlo.

### Tres decisiones

**La lista de monedas la sirve el servidor** (`GET /finance/currencies`), que es
el que rechaza una que no conozca. Una lista escrita en la pantalla ofrecería
monedas que no entran, y el día que se agregue una no la tendría.

**Declararla no toca los movimientos ya registrados**, y la respuesta dice
cuántos quedaron sin ella. Un costo capturado en otra moneda no cambia porque
ahora se declare ésta: reescribirlo cambiaría una valorización que ya se
reportó. Hay prueba de que los dos movimientos viejos siguen sin moneda después
de declararla, y de que la respuesta los cuenta.

**Cambiar una moneda ya declarada se advierte aparte**, y el botón cambia de
color. No es lo mismo declarar la que faltaba que cambiar la que estaba: lo
segundo deja los movimientos viejos contados en la anterior.

### Sin defectos propios en este ciclo

Primero del día. Las dos cosas que lo explican, y las anoto porque son hábito y
no suerte: **leí los nombres del enrutador y del esquema antes de escribirlos**
—la ruta, el campo de la respuesta, las columnas de la siembra— y **comprobé que
la lectura existía antes de empezar**, que es la regla de GOS-209.

Quedan **dos** huecos de pantalla: los faltantes de cobertura de un muelle, y
`PATCH /users/:id/active`, que es con mucha probabilidad un camino duplicado y
candidato a borrarse en vez de recibir pantalla.

---

## GOS-214 · Un análisis que nadie podía pedir

`POST /tariffs/terminals/:id/coverage` compara lo que el terminal presta contra
la cadena de servicios de una operación —descargue, porteo, almacenaje, ensacado,
cargue a camión, transporte interno, báscula— y dice **qué falta**. Estaba sin
pantalla, así que **la pregunta que se hace antes de elegir dónde atracar no se
podía hacer**: lo que el muelle no presta hay que contratarlo aparte, y
descubrirlo con el buque ya atracado cuesta tiempo de muelle.

Y faltaba la otra mitad, otra vez: **la cadena de servicios vivía solo en el
servicio**. Una pantalla que ofreciera los servicios a elegir tendría que
copiarla, y una copia se separa de la que compara — el día que se agregue un
eslabón, la pantalla seguiría ofreciendo los viejos y un faltante no se vería.
Se expone con su marca de obligatorio, que es lo que distingue «no presta algo
que **siempre** hace falta» de «no presta algo que **esta** operación no
necesita».

### Lo que la prueba midió, y que no se me habría ocurrido mirar

**La capacidad declarada en una columna cuenta como que lo presta.** Un terminal
que no lista `ALMACENAJE` entre sus servicios pero tiene la bandera de bodega
**sí almacena**, y el servicio lo resuelve. Si la pantalla comparara la lista de
servicios por su cuenta, diría que le falta el almacenaje a un terminal que tiene
bodega. Es la razón concreta por la que la comparación se le pide al servidor en
vez de hacerla en la pantalla, y quedó con prueba.

Y que **la misma pregunta sobre el mismo muelle cambia de respuesta** según lo
que la operación necesite: un terminal que no ensaca está completo para una
operación a granel y tiene un faltante para una que ensaca. Para eso existe el
cuerpo de la consulta.

### Un detalle de la pantalla

`correr` pinta el aviso con lo que se le pase, así que pasarle `null` dejaría
**una franja verde vacía** — peor que no mostrar nada, porque parece que algo
falló al escribirla. Lo vi leyendo el ayudante antes de compilar.

Queda **un** hueco de pantalla: `PATCH /users/:id/active`, y es el caso en que
**lo correcto no es ponerle pantalla**. Ver abajo.

---

## GOS-215 · Seis acciones del módulo de proveedores que no funcionaban

Iba a cerrar `supplier_documents` —una tabla huérfana— y al leer `useAccion` para
escribir la pantalla encontré algo peor.

### El defecto grande

`useAccion` expone **`correr(fn, exito)`** y hace `await fn()`. La pantalla de
proveedores le pasaba **una ruta** como primer argumento en **seis sitios**:

- registrar un proveedor,
- mover su activación,
- habilitarle el portal,
- cambiar el estado de una factura,
- registrar un pago,
- registrar una constancia tributaria.

Las seis llamaban a una cadena como si fuera función: lanzan «fn is not a
function», el try/catch de `correr` lo atrapa y la pantalla muestra **ese mensaje
en rojo**. O sea, **todo el módulo de cuentas por pagar estaba muerto desde la
pantalla**, y con un síntoma que parece un error del servidor.

Y había un segundo error en las mismas líneas: el cuerpo iba serializado a mano
y `apiFetch` ya serializa. Incluso con la forma correcta, el servidor habría
recibido **una cadena donde espera un objeto**.

**Ninguna de mis detectoras lo vio.** Comprueban nombres de campo, rutas, valores
de listas cerradas y endpoints sin pantalla —todo eso estaba bien acá— y **no la
forma de la llamada**. Por eso el ciclo deja una detectora nueva
(`tests/forma-de-la-llamada.test.js`), medida en las dos direcciones, y la
lección escrita: **donde hay dos convenciones vivas —un ayudante que recibe `fn`
y otro que recibe `path`— hace falta un detector, porque al leer la llamada no se
distinguen y el error solo aparece al hacer clic.**

### Y la tabla huérfana que iba a cerrar

`supplier_documents` tenía tabla con tipo, archivo, URL, **vigencia**, estado y
motivo de anulación, y nada la escribía. El detalle del proveedor **ya consultaba
esa tabla**, así que el apartado de documentos salía siempre vacío: la señal del
campo muerto de GOS-211, otra vez.

Tres cosas que decidí y conviene conocer. **El tipo entra libre**, porque qué
documentos exige la activación está preguntado desde que la tabla se creó —el
esquema lo dice: «el dueño nombró la factura; lo normal es además certificado
bancario, RUT, cámara de comercio, póliza y hoja de vida. NO los doy por
supuestos»—. **Un documento vencido se carga y se marca, no se rechaza**: subir
el que había mientras llega el nuevo es un caso real, y rechazarlo dejaría el
expediente sin el documento que sí existe. Y **sin fecha de vigencia no se dice
vencido ni vigente**: un documento sin vencimiento declarado no es uno que no
vence.

La vigencia se compara con el día de la **operación**, no con el reloj del
servidor: a las 19:00 de Bogotá el servidor ya está en el día siguiente y una
póliza vencería medio día antes de tiempo.

### Mis defectos de este ciclo

**Un nombre de memoria, el treceavo**: `registrarEvento` recibe `{ userId }` como
objeto y yo pasé el id suelto. El valor por omisión es `null`, así que **el evento
habría quedado sin autor y nada habría fallado** — lo cacé leyendo la firma.

Y **dos veces escribí mal la expresión de comprobación** de mi propio script:
la segunda se marcaba a sí misma porque **mi comentario cita la forma rota** para
explicarla. Lo arreglé mirando sin comentarios, y la detectora nueva nace con esa
exención ya puesta: un detector que se dispara con su propia documentación es el
que enseña a ignorarlo.

### Pregunta nueva, la 24

¿Qué documentos exige activar un proveedor, y **un documento vencido impide
pagarle**? Usted dijo de la orden de servicio «si está vencida no la procesarán»,
pero eso es su propio documento; que una póliza vencida del proveedor bloquee el
pago es otra decisión. Hoy **avisa y no bloquea**.

---

## GOS-216 · La cobertura de capacitación que daba cero para siempre

`mg_trainings` y `mg_training_attendance` tenían tabla y nadie las escribía, y
`trainingCoverage` **calcula la cobertura sobre la segunda**. O sea: el indicador
«Cobertura de capacitación» —que está sembrado en el catálogo desde el principio—
**daba cero para siempre**, y la pantalla de indicadores de GOS-209 lo iba a
mostrar sin que nadie pudiera arreglarlo.

Y había una ruta para **consultar** la cobertura y ninguna para crear el curso ni
registrar a quién asistió: la consulta existía y la respuesta era siempre la
misma.

### Lo que una auditoría pide de una capacitación

No es la lista de temas: es **la asistencia firmada**. Por eso la firma se cuenta
aparte de la asistencia, y una asistencia sin firma **avisa al registrarse** —no
cuando llega el auditor—.

Dos contradicciones que el servidor rechaza, porque son las que una auditoría
encuentra primero: **aprobado sin asistir** y **firmado sin asistir**. Y «sin
asistentes» se distingue de «cobertura cero»: una capacitación recién creada no
tiene cobertura que calcular; una a la que nadie fue sí tiene cero, y solo la
segunda es un problema del curso.

**Con cuánta nota se aprueba no lo decide el sistema.** `passed` llega como dato
y no se deduce de la nota: el umbral es de cada curso y de la norma que lo exija.

### El trinquete de consecutivos me corrigió, y tenía razón

Mi primera versión numeraba el curso con una **serie compartida**. El trinquete
lo marcó al instante: en este sistema **toda serie de documento es por empresa**,
y una serie compartida es exactamente lo que ese trinquete existe para no
permitir.

La tabla no tenía columna de organización, así que la recibió —con el motivo
escrito en el esquema—. No es una regla de negocio que yo invente: **la
asistencia lleva nombres y documentos de la gente de una empresa**, y cada una
tiene su nómina. Lo que sigue siendo del dueño es si los **indicadores** se miden
por empresa o para el grupo (pregunta 23), que es otra cosa: un indicador es un
catálogo; una capacitación es un hecho con asistentes.

Con la columna, la tabla entró al registro del detector de fugas, la asistencia
se acota por su capacitación —es hija— y tres arneses que la sembraban sin
empresa quedaron corregidos.

### Mi defecto

**Decimocuarto nombre de memoria del día**: `validNorms` devuelve
`{ ok, bad, list }` y yo escribí `.value`. Devolverlo tal cual habría dado un
rechazo **sin código de error**, y la pantalla habría mostrado un fallo sin
nombre. Lo cacé leyendo la función antes de compilar — segunda vez en el día que
lo atrapo yo y no una prueba.

Quedan **16 tablas huérfanas**, de las cuales **cinco son duplicadas esperando su
autorización para borrarlas** y seis necesitan decisiones suyas sobre sanidad
animal.

---

## GOS-217 · Las tres piezas que una certificación pide primero

Tres tablas con columnas completas y nadie las escribía:

- **la matriz de riesgos** por proceso — un sistema de gestión sin riesgos
  registrados no tiene de qué hablar en su revisión;
- **el programa anual de auditoría** — las auditorías se podían registrar una
  por una y el plan que las ordena no existía, así que había **ejecución sin
  plan** y la norma pide el plan;
- **la revisión por la dirección** — requisito **explícito**: sin filas, una
  auditoría de certificación pregunta por ella y no hay qué mostrar.

### Lo que no decidí, y es lo importante del riesgo

**La escala no está definida en ninguna parte del sistema**: ni el rango de
probabilidad e impacto ni los umbrales que convierten un producto en BAJO,
MEDIO, ALTO o EXTREMO. Es el método de la organización, no mío — **un riesgo
clasificado con una escala inventada se trata con la urgencia equivocada**. El
nivel se guarda como lo determina quien evalúa, los niveles corrientes los
**sirve el servidor** como sugerencia, y queda la **pregunta 25**.

Lo que sí se comprueba, porque **no depende de la escala**:

- **un control no puede empeorar el riesgo** — si el residual es mayor que el
  inherente, o la evaluación está mal o esos «controles» no son controles;
- **no hay residual sin controles declarados** — un residual más bajo *afirma*
  que algo mitiga el inherente, y sin controles esa mejora no se puede auditar.

Y lo que el riesgo **no tiene todavía** se calcula en un solo sitio y se muestra:
sin nivel, sin controles, sin dueño, sin tratamiento. Un riesgo que no es de
nadie no se trata.

### Una decisión de arquitectura, con el argumento que la sostiene

`mg_risks` y `mg_management_reviews` recibieron columna de empresa, como las
capacitaciones. La convención del proyecto ya lo exigía —toda serie de documento
es por empresa— pero el argumento de fondo es mejor y queda escrito en el
esquema: **separar ahora es reversible; unir después no.** Si usted contesta que
las tres empresas comparten un solo sistema certificado (pregunta 23), volver a
verlo junto es cambiar un filtro. Si lo hubiera dejado compartido y la respuesta
es la contraria, las filas ya estarían mezcladas y nadie podría decir cuál era de
quién.

**El programa de auditoría no la recibió**, y el motivo también está escrito: su
clave es `UNIQUE(year)`, así que darle empresa exigiría cambiar esa clave a
«año + empresa», y eso cambia la regla «un programa por año», que no me toca
decidir.

### Un defecto que destapó el detector

El conteo de auditorías del programa **mezclaba empresas**: habría dicho «cinco
auditorías» contando las de las otras dos. Es el defecto del tablero ejecutivo de
GOS-204 en pequeño, y lo marcó el detector de fugas al registrar las tablas
nuevas.

Quedan **13 tablas huérfanas**, y **once dependen de usted**: cinco duplicadas
esperando autorización para borrarlas y seis de sanidad animal que necesitan sus
decisiones.

---

## GOS-218 · «Disponible» era siempre igual a «físico»

`inventory_reservations` se **leía en dos sitios** y nadie la escribía:

- la grilla de existencias calcula `disponible = físico − reservado`;
- `availableStock` **bloquea una salida** cuando lo disponible no alcanza.

Así que «disponible» era siempre igual a «físico»: el sistema dejaba **prometer
dos veces la misma mercancía**, y la guarda que impide sacar lo que ya está
comprometido **no podía proteger nada**. De las trece tablas huérfanas que
quedaban, era la que más pesaba.

### Tres decisiones

**El rechazo da las tres cifras.** Si no alcanza, el servidor dice físico,
reservado y disponible: con una sola, quien lo lee no sabe si **falta mercancía**
o si **alguien ya la comprometió**, y son dos problemas distintos — uno se
arregla comprando y el otro hablando.

**No se reserva más de lo disponible**, porque lo disponible ya descuenta las
reservas activas: una reserva por encima promete mercancía que no existe, que es
justo el defecto que la tabla existe para cerrar. Hay prueba de que una salida
por encima de lo reservado se bloquea, y de que lo que cabe en lo disponible sale.

**Liberar no borra**: la reserva queda marcada, porque una que desaparece deja
sin explicar por qué el disponible cambió.

### Una regla de detector que medí y descarté

Rompí a propósito la llamada de escritura de la pantalla nueva y **el trinquete
de endpoints sin pantalla siguió verde**: una ruta de escritura **sin parámetro**
tiene el mismo texto que su propia lectura, así que una pantalla que solo la
*lee* la da por cubierta.

Antes de ensanchar el detector lo **medí**: exigir que el método aparezca cerca
de la ruta marca **66 endpoints**, y al menos uno es **falso** —`POST
/procurement/warehouses` sí tiene pantalla, pero la hace un ayudante que no
escribe el método al lado—. Un detector con 66 marcas y falsos positivos dentro
**se desactiva en una semana**, y eso es peor que la ceguera que arregla.

Así que la limitación quedó **escrita en el archivo**, con el resultado de la
medición, en vez de tapada con una regla frágil. Lo que sí cubre esa clase es la
detectora de **forma de la llamada** que nació en GOS-215: mira cómo se llama, no
qué se nombra.

### Mi defecto

**Dos sabotajes que no midieron nada.** El primero no cambió el archivo —mi `sed`
no casaba— y lo reporté como «siguió verde» antes de comprobar que había
entrado. Lo repetí verificando el reemplazo, y entonces sí midió. Es la tercera
vez en la sesión que un sabotaje mal armado me da una lectura falsa, y ya tengo
la regla: **comprobar que el sabotaje entró antes de creerle el resultado.**

Y una suposición que la base me corrigió: le pedí filtro de empresa a la reserva
misma, y no tiene columna —es hija del artículo y de la bodega—.

Quedan **12 tablas huérfanas**, de las cuales **once dependen de usted**.

---

## GOS-219 · Ubicaciones de bodega: el movimiento ya tenía la columna

La última tabla huérfana que podía cerrar sin decisión suya. `inventory_movements`
tiene columna `location_id` **y nadie la llenaba**: ninguna ruta la leía del
cuerpo de la petición, así que todo movimiento quedaba registrado sin decir en
qué estante entró o salió la mercancía. Con bodega llena, «está en la bodega» no
alcanza para encontrar nada.

Quedó: `GET/POST /procurement/warehouses/:id/locations` —código en mayúsculas,
`UNIQUE(warehouse_id, code)` → `UBICACION_DUPLICADA`, inserción que se acota
sola— y el movimiento manual ahora **lee y valida** la ubicación: tiene que
pertenecer a **esa** bodega (`UBICACION_DE_OTRA_BODEGA`) y estar activa. Pantalla:
bloque `Ubicaciones` dentro de `MonedaDeBodega.jsx`, con columna «Ver» por bodega.

### Lo que la detectora me corrigió

Mi consulta de la ubicación **se salvaba por el vecindario**: comprobaba
`warehouse_id` que ya había sido verificado unas líneas arriba. La detectora de
aislamiento la marcó, y tiene razón —el id de la ubicación viene de la petición—.
Ahora el filtro de empresa va **dentro** de la misma consulta, por `JOIN` con
`warehouses`, con el motivo escrito al lado. La convención no es un gusto: una
guardia vecina se borra en un refactor y la consulta queda abierta sin que nada
avise.

### Punto ciego, ya conocido

El trinquete de pantallas sigue verde para esta ruta **por la limitación ya
medida y escrita en GOS-218**: es una ruta sin parámetros propios, y su lectura
comparte el texto con la escritura, así que el trinquete no distingue una
pantalla que solo consulta de una que escribe. No es un punto ciego nuevo y no
ensanché el detector para taparlo.

**3.838 pruebas, 0 fallas.** Quedan **11 tablas huérfanas, todas de usted.**

---

## GOS-220 · El costeo de agro: columna llena que no decidía nada

Arranca el repaso de las **22 tablas** que tienen columna de empresa y están
**fuera del registro** que vigila la detectora de fugas. Medí cuántas marcas
levanta cada una al registrarla, y empecé por la más pequeña de las que pesan:
`agro_costings`, nueve marcas en un solo archivo de rutas.

**Lo que había.** La escritura estampaba la empresa desde GOS-130. Las dos
lecturas —la lista y el detalle por número— **no la filtraban**. Es la peor de
las dos formas de este defecto: la columna se llena, se ve llena, y **no decide
nada**, así que parece resuelto.

Lo que se leía no es un dato operativo. Un costeo de agro es FOB, flete, seguro,
tributos, puerto, almacenaje, merma, margen y precio de venta por tonelada: es
**la estructura de costo con la que se compite**. Otra empresa del grupo conocía
el margen de la vecina con solo pedirle el número a la ruta.

La prueba de conducta `tests/costeo-de-agro-no-cruza-empresa.test.js` **falló
3 de 4 antes del arreglo** y pasa 4 de 4 después. La cuarta es la que vuelve
medición a las otras tres: **negar lo ajeno no es negar todo**, porque devolver
404 siempre las pasaría las tres.

El detalle devuelve **404 y no 403**: un número que no es de esta empresa no debe
distinguirse de uno que no existe, porque la diferencia ya dice que existe y de
quién. Y el desglose de líneas lleva el filtro **dentro de su propia consulta**,
por `JOIN` con el padre, aunque el padre ya esté acotado arriba: negar la
cabecera y entregar el desglose sería negar el nombre del secreto y dar el
secreto.

### El segundo hallazgo, que es el defecto de siempre

`magnitudDeOperacion` lleva el filtro de empresa **con el motivo escrito** desde
que la detectora se lo pidió: no filtra filas, filtra **estadísticas** —sin él,
las cantidades de una empresa marcan la referencia del aviso de otra, y el valor
del aviso le cuenta en qué órdenes de magnitud mueve carga la vecina—.

Su hermana `magnitudDeCosteo`, veinte líneas más abajo, **no lo heredó**. La
regla estaba escrita dos veces y se arregló una sola: el mismo defecto que este
repositorio viene cerrando ciclo tras ciclo, encontrado otra vez. Ahora la
historia del aviso es de la propia empresa, con `IS ?` y no `= ?` —con nulo, `=`
nunca es verdadero en SQL y el aviso quedaría en **silencio permanente** sin que
nada fallara—.

**Medición en las dos direcciones:** quité el filtro y comprobé que las tres
pruebas del cruce se ponen rojas **y la cuarta sigue verde**; el primer sabotaje
rompió además la cuenta de parámetros, así que lo rehice limpio para que lo
rojo midiera la fuga y no una excepción.

**3.842 pruebas, 0 fallas.** Quedan **21 tablas** por repasar.

---

## GOS-221 · La bitácora del cliente: vigilancia del personal ajeno

Siguiendo el repaso de las tablas con columna de empresa fuera del registro, la
siguiente por lo que pesa era `audit_log`. Las rutas de `routes/audit.js` la
acotan bien desde GOS-47. Pero `audit_log` se consulta **desde otro archivo**, y
ahí había **dos** lecturas filtrando solo por cliente:

- `GET /clients/:id/lifecycle-history` — 100 eventos con usuario, acción e **IP**.
- `GET /clients/:id/kyc-data` — 50 más, igual.

O sea: la empresa B leía **quién de la empresa A** archivó, reactivó o marcó como
duplicado a un cliente, cuándo y **desde qué dirección**. No es un dato
comercial: es vigilancia del personal de otra empresa, y sale de la tabla que
existe precisamente para que nadie pueda negar lo que hizo.

La columna ya estaba en la fila. Es **la regla escrita dos veces y arreglada una
sola** —el defecto de GOS-220— pero ahora entre archivos en vez de entre
funciones vecinas. Por eso el arreglo es **una función para las dos lecturas**,
no la condición copiada: copiarla es como nació esto.

La prueba falló 3 de 4; la cuarta afirma que el maestro de clientes **sí** se
entrega, porque no tiene columna de empresa —hoy un cliente es del grupo— y si
mañana se decide separarlo, esa afirmación es la que hay que cambiar, y entonces
se verá que la decisión existió.

### Lo que medí y decidí NO hacer

`audit_log` **no entra al registro**. Al registrarla, la detectora marca **cinco
consultas que están bien**: `routes/audit.js` arma el alcance en un ayudante y lo
interpola, y la detectora lee el **texto** de la consulta, así que no puede ver
un filtro que llega por variable. Registrarla dejaría cinco marcas falsas sobre
código correcto, y una detectora con falsos positivos **se desactiva en una
semana**. Queda la limitación escrita y la conducta defendida por pruebas.

## GOS-222 · P1 · La baja de las seis tablas duplicadas

El dueño autorizó. Se dieron de baja `delegations`, `user_roles`,
`role_group_members`, `workflow_templates`, `workflow_steps` y `ct_connectors`:
diseño anterior con reemplazo ya en producción —autoridad con vigencia, acceso
por módulo, `authorization_steps`, cola de RNDC—.

**La guarda, que es lo que vale.** Medí cero filas en la base de **esta sesión**,
que es efímera y **no es el servidor del grupo**. Si allá alguna tiene filas, un
DROP las borra sin preguntar y no hay vuelta atrás. Así que se da de baja **solo
la que está vacía**, y la que tenga filas **sobrevive y lo grita en el arranque**.
Lo autorizado fue dar de baja tablas en desuso, **no borrar datos**: son dos
permisos distintos y el código los distingue.

La función vive aparte (`db/bajaDeTablas.js`) con prueba propia, porque **una
guarda sin prueba es una intención**. La prueba rehace una de las tablas con una
fila adentro y comprueba que sobrevive; después la vacía y comprueba que sí se va
—la guarda acota, no apaga—.

**3.850 pruebas, 0 fallas.**

---

## GOS-223 · P3 · EL LIBRO PROPIO

El dueño contestó P3: **no hay programa contable, trabajan en Excel, y quieren
programa propio para todo el grupo.**

Esto **revierte** lo que yo había concluido de su respuesta C6. De C6 entendí
«hay un programa contable nuevo y GOS solo conversa con él», y por eso saqué de
la lista el comprobante de diario y la conciliación bancaria. Hasta hoy
`services/extractoContable.js` decía por escrito: «NO es un libro, ni un asiento,
ni una partida doble: no hay plan de cuentas en GOS y no me corresponde
inventarle uno». Era correcto **mientras la contabilidad viviera afuera**.

### Las cinco reglas que separan un libro de una lista de movimientos

1. **Partida doble al CONTABILIZAR, no al teclear.** Un borrador descuadrado se
   guarda —se está escribiendo— y avisa; contabilizarlo descuadrado no se puede.
   Prohibir el borrador obligaría a teclear un asiento de veinte líneas de una
   sola vez o perderlo.
2. **No se imputa a un total de grupo.** Al crear una hija, la madre deja de
   recibir imputación: si la siguiera recibiendo, el total del grupo quedaría
   contado dos veces y el balance dejaría de cuadrar sin que nadie vea dónde.
3. **El período cerrado no recibe nada.** Es lo que impide que una corrección de
   hoy cambie el impuesto que se pagó en marzo. Reabrir exige **motivo escrito**
   y queda con autor y fecha.
4. **Lo contabilizado no se edita ni se borra: se reversa.** Las dos puntas
   quedan en el libro, con las columnas invertidas —no los importes negados,
   porque un débito negativo no existe—. Reversar dos veces se rechaza.
5. **Cada empresa, su libro.** Tres empresas, tres países, tres marcos. El
   catálogo lleva columna de empresa **desde su nacimiento** y las tres tablas
   entran al registro de alcance.

### Lo que NO le sembré, y por qué

**No le inventé un plan de cuentas.** Se siembran las **nueve clases** del PUC
colombiano (Decreto 2650 de 1993), que son estructura citable y quedan con su
fuente en la columna `legal_basis`. El detalle lo crea su contador: sembrarle 300
cuentas que nadie pidió es peor que no sembrar, porque no sabría cuáles eligió él.

### La pantalla hace una cosa bien

**El descuadre se ve mientras se teclea.** Débitos, créditos y la diferencia
siempre a la vista, y el botón de contabilizar deshabilitado mientras no cuadre.
Un asiento de veinte líneas rechazado al final obliga a buscar la diferencia a
mano, y así es como alguien «cuadra» un asiento metiéndole una línea cualquiera.
Y el detalle de errores viene **por línea**: «no cuadra» sin decir cuál no sirve.

Lo que la pantalla **no** ofrece: editar o borrar un comprobante contabilizado.
El servidor lo prohíbe, y ofrecer lo que va a ser rechazado enseña que los
botones mienten.

### Segregación de funciones

Quien registra no debería ser quien contabiliza y cierra: con las dos cosas, una
persona sola puede teclear algo, meterlo al libro y candar el período antes de
que nadie lo revise. Queda declarado como riesgo ALTO.

### Cuatro defectos míos, todos de mis propias detectoras

- **Cuatro consultas se salvaban por el vecindario** —la reapertura del período,
  la búsqueda de la reversión y dos subconsultas de totales—. El filtro va ahora
  dentro de cada una.
- **El motor quedaba probado e inalcanzable**: tenía pruebas y no tenía rutas. La
  detectora de «función de servicio probada e inalcanzable» me obligó a terminar
  la función en vez de dejar media.
- **Mi pantalla no mostraba el fallo**: un 500 se habría visto como «no hay
  cuentas» o, peor, como «no hay movimientos» en el balance —con eso alguien
  cierra un mes creyendo que estaba vacío—. Seis sitios corregidos.
- Y un arnés que **sembraba un usuario sin empresa omitiendo la columna** en vez
  de declararla en nulo. Acá el usuario sin empresa ES el sujeto de la prueba,
  pero la fila tiene que decirlo, no parecer un olvido.

**Medición en las dos direcciones:** desactivé la partida doble —4 pruebas
rojas— y el bloqueo del período cerrado —1 roja, justo la suya—, y restauré.

**3.867 pruebas, 0 fallas.** Lo que sigue del libro: conciliación bancaria y los
estados financieros. Y falta **P29**: quién es el contador y bajo qué marco firma.

---

## GOS-224 · P3 · Conciliación bancaria

**Qué es conciliar, dicho sin adorno:** explicar la diferencia entre lo que dice
el banco y lo que dice el libro. **No es «hacer que cuadre».** Lo que no se puede
nombrar es lo que hay que investigar, y es ahí donde aparece la plata que salió
sin asiento.

### El error que esta pieza existe para impedir

En un extracto, un «crédito» es plata que **entra**. En el libro, esa misma plata
es un **débito** a la cuenta de bancos. Invertirlo es el error clásico de la
conciliación y es **silencioso**: los dos lados tienen números y el total puede
cuadrar por casualidad, mientras la plata no está donde el libro dice.

Así que la línea del extracto **no guarda un importe con signo**: guarda
`ENTRADA` o `SALIDA` **en palabras**, y el emparejamiento exige que una ENTRADA se
case con un débito a bancos. Un importe con signo habría dejado entrar el error;
una palabra no.

### Los tres montones, porque cada uno se arregla distinto

Lo que la pantalla muestra no es «cuadra o no cuadra»:

- **Del banco sin asiento** → plata que se movió y el libro no lo sabe. Eso **no
  se explica: se registra** con un comprobante, y después se empareja. Mientras
  quede uno, la conciliación **no cierra**.
- **Del libro sin extracto** → partida en tránsito, el cheque que no se cobró. Es
  **legítima**, es la razón normal por la que los saldos no coinciden, y la
  conciliación **sí cierra** con ella.
- **El arrastre** → el saldo inicial del extracto no coincide con el libro al
  arrancar. No se arregla emparejando nada de este extracto: **viene de antes**, y
  significa que el período anterior no quedó conciliado.

### Mis dos defectos, y el segundo era de concepto

**Omití el arrastre en la identidad.** La conciliación no es «extracto menos
libro igual a lo no emparejado»: hay un término de arrastre, y sin él una
conciliación de enero salía descuadrada **por lo que había pasado en diciembre**.
Lo destapó la prueba del cobro de comisión con una cifra absurda —9.801 millones—,
no con un error: una cifra absurda es más fácil de ver que un fallo, pero solo si
alguien la mira.

**Y medía «completa» como «la identidad cierra».** Con eso, el cobro de comisión
del extracto habría pasado como *explicado* **sin que nadie lo asentara**: la
diferencia cuadraba justamente porque faltaba el asiento. Los dos montones no
valen lo mismo, y ahora el código lo dice: un movimiento del banco sin asiento
bloquea el cierre; una partida en tránsito no.

### Una decisión de forma

Las rutas van en su propio prefijo y no como segundo enrutador sobre
`/accounting`. Lo que mantiene unidas las dos piezas es el **permiso** —las dos
piden el módulo `accounting`—, no la URL. El arnés compartido es un mapa de ruta a
archivo y dos enrutadores sobre el mismo prefijo no se pueden representar ahí:
estas rutas se habrían quedado **sin que ninguna prueba las alcance**. Conformarse
a la herramienta sale más barato que ensancharla por una preferencia de URL.

**Medición en las dos direcciones:** desactivé la regla del signo —2 rojas— y volví
`completa` a la versión que solo mide la identidad —1 roja, justo la del cierre—.

**3.883 pruebas, 0 fallas.** Del libro queda **los estados financieros**. Y sigue
pendiente **P29**: quién es el contador y bajo qué marco firma.

---

## GOS-225 · P3 · Estados financieros

Cierra el libro propio: situación financiera y resultados, derivados de los
asientos **contabilizados** y **no guardados**. Un estado financiero guardado es
una cifra que dejó de corresponder a sus asientos, y entonces nadie sabe cuál de
los dos manda. Se recalcula cada vez.

### La distinción que más se equivoca

**El balance es acumulado A UNA FECHA; el de resultados es DE UN RANGO.** No son
dos vistas del mismo cálculo: «cuánto tengo» arrastra todo lo anterior y «cuánto
gané» no. Pedirle un rango al balance daría un activo que **solo incluye lo que se
movió en ese rango**, que no es el activo de nadie. Por eso las dos funciones no
comparten firma: una recibe una fecha y la otra dos, y el servidor rechaza la
llamada incompleta en vez de inventar el dato que falta.

Hay prueba de las dos mitades: en un mes sin movimiento el resultado es cero **y
el balance sigue mostrando todo lo anterior**.

### Las cuentas de orden no van en ninguno de los dos

Las clases 8 y 9 del PUC registran lo que hay que **recordar** —una garantía
otorgada, un bien en comodato—, no lo que es de la empresa. Meterlas infla el
activo con cosas ajenas y **rompe la ecuación contable**. Se excluyen, se listan
**aparte** y el resultado trae la nota que lo explica: excluirlas sin decirlo haría
pensar que se olvidaron. La prueba registra una garantía de 80 millones y afirma
que el activo no se movió.

### La ecuación se comprueba, no se asume

Activo = Pasivo + Patrimonio + Resultado acumulado. Si no se cumple, el estado lo
dice **en voz alta y arriba**, y dice además que es **un defecto del sistema**: cada
asiento se validó al contabilizarse, así que corregirlo a mano taparía la causa.
La prueba rompe una línea de un asiento ya contabilizado a propósito y comprueba
que el aviso aparece.

El **resultado que entra en la ecuación es el acumulado desde siempre**, no el del
período: el patrimonio arrastra lo ganado en todos los años anteriores. Y sigue
siendo correcto después de un cierre de ejercicio, porque entonces las clases 4 a
7 quedan en cero y el acumulado es solo lo posterior.

### Y los borradores se cuentan

No entran en las cifras —un borrador no es un asiento— y **se cuentan aparte, en
los dos estados**. Un estado financiero leído sin saber que hay doce comprobantes
sin contabilizar se interpreta como completo.

### Mi defecto

Una consulta armaba su filtro de empresa en un arreglo e lo interpolaba, así que
el filtro **estaba y no se veía**: la detectora de fugas lee el texto de la
consulta y la marcó. Tenía razón en exigir que se vea — una guarda invisible es la
que alguien borra en el refactor siguiente. Quedó escrita en la consulta.

**Medición en las dos direcciones:** moví las cuentas de orden al balance —1 roja—
y volví la ecuación a asumirse en vez de comprobarse —3 rojas—.

**3.892 pruebas, 0 fallas.** Con esto el libro queda completo: catálogo,
comprobante de diario, cierre de período, balance de prueba, conciliación
bancaria y estados financieros. Sigue pendiente **P29**: quién es el contador y
bajo qué marco firma.

---

## GOS-226 · P2 · Requisitos sanitarios abiertos, y el expediente del lote

El dueño pidió dos cosas en P2, y son distintas.

**La primera, la estructura abierta**, está hecha: requisitos que se agregan por
destino desde el superadministrador, con su clase, antelación, vigencia, quién lo
emite y su fuente; las autoridades veterinarias de origen y destino; y el
**expediente del lote**, que evalúa cada requisito contra lo que el lote tiene
registrado.

**La segunda —cargar los protocolos vigentes de MENA, Argelia, China, el Golfo y
los países de origen— NO se tecleó de memoria,** y esa es la diferencia con lo que
el pedido sugiere. Un requisito inventado hace que un lote **parezca** apto: el
dictamen se firma, el embarque sale y el rechazo ocurre en el puerto de llegada,
con los animales a bordo. Entre no tener el requisito cargado —que el sistema
avisa— y tenerlo mal, lo segundo es peor, porque **no avisa nada**.

Así que la columna de **fuente** es el eje: un requisito que trae el sistema
siempre dice de dónde salió; uno que teclea una persona puede no citarla —su
veterinario sabe cosas que no están en un decreto a mano— **y queda marcado** en
la lista y en el expediente. No se bloquea: se distingue.

### Las dos reglas del expediente

**El emparejamiento es explícito, nunca por parecido.** El requisito declara con
qué prueba se cumple y la comparación es exacta. Hay prueba de que una prueba de
«BRUCELA» **no** satisface un requisito de «BRUCELOSIS»: emparejar por parecido es
cómo se da por cumplido un requisito con la prueba equivocada.

**«Falta» y «no se miró» no son lo mismo.** Lo que el sistema no puede comprobar
sale como **MANUAL**, con su color, y el veredicto del lote dice **falta
verificación humana** en vez de «completo». El sistema no se puede atribuir una
firma que no dio. Y «sin requisitos cargados» **no** es «el destino no exige
nada»: el aviso lo dice con esas palabras.

Lo que sí comprueba solo: pruebas diagnósticas (clave exacta, resultado negativo,
vigente a la fecha de embarque), **cuarentena** (días contra días) e
**identificación** (un animal identificado por cabeza, diciendo cuántos faltan).
Una prueba **positiva** no cumple y una **vencida** tampoco — y VENCIDO no es lo
mismo que FALTA: una se renueva, la otra se hace por primera vez.

### El hallazgo del ciclo, y es mío

Al construir el expediente evalué las pruebas diagnósticas contra `health_tests`,
y **ninguna ruta escribía esa tabla**. O sea: la rama era **inalcanzable** y todo
requisito diagnóstico habría reportado FALTA **para siempre**, sin forma de
arreglarlo. Media función otra vez, y en el peor sitio.

Lo encontró **la detectora de campos de la pantalla**, al no poder producir una
sola evidencia de cumplimiento: el campo `evidencia` quedaba marcado como
inexistente. La salida fácil era meterlo en la lista de excepciones —y ese archivo
ya tiene escrito que eso es «la maniobra que convierte un detector en un sello de
goma»—. Construí la ruta y la pantalla.

Y de paso quedó resuelto lo que habría sido el defecto siguiente: **la clave de la
prueba se elige de una lista que da el servidor**, con las claves que la ruta de
ese lote exige. Teclearla dejaría que «BRUCELOSSIS» se guarde y el requisito
quedara en FALTA sin que nadie entienda por qué. El resultado también va de lista
cerrada: «neg.» no contaría como negativo.

**Dos tablas huérfanas menos**: `health_requirements` y `health_tests`. Quedan
cuatro de sanidad animal, todas dependientes de su respuesta.

**Medición en las dos direcciones:** cambié el emparejamiento a parecido —1 roja—
y hice que lo manual se dé por completo —1 roja—.

**3.906 pruebas, 0 fallas.**

---

## GOS-227 · P4 · La pantalla para asignar cargos

El dueño contestó P4: **sí hay que asignar a cada persona su cargo del catálogo**.
Sin eso, el costo de personal —que se calcula **por cargo**— sale en cero y el
sistema lo marca como «piso, no nómina». No es un defecto del cálculo: falta el
dato.

### Dónde está la raya, y por qué está ahí

**El sistema no empareja por parecido de texto.** Con los cargos escritos a mano
el parecido acierta casi siempre y **falla en silencio**, y el precio de ese fallo
es el salario de un cargo asignado a la persona equivocada — que después se paga,
se contabiliza y se declara.

**Lo que sí hace: propone**, y solo cuando el texto libre y el nombre del cargo
son **la misma cadena** una vez normalizada —minúsculas, sin tildes, sin signos,
sin espacios de más—. Eso no es parecido: es el mismo texto escrito distinto.
«Jefe de Operaciones » y «jefe de operaciones» son lo mismo; «Jefe de Operaciones
y Patio Nocturno» no es ningún cargo, y ahí **no propone nada y dice por qué**,
nombrando el texto que tiene — sin eso, alguien creería que el sistema no la
buscó.

**Y nunca aplica nada solo:** un clic por persona. La media hora se vuelve cinco
minutos y la decisión sigue siendo de un humano, que es lo que había que
conservar.

### Dos cosas más que la pantalla muestra porque sin ellas la tarea no sirve

- **Si el cargo tiene salario costeado.** Asignar diez personas a cargos sin
  costear deja el total **igual en cero**, y parecería que el sistema no funciona.
- **Qué cargos costeados están sin clase de riesgo de ARL.** Va de 0,522 % a
  6,96 % del salario, así que esos cargos salen con el costo incompleto. Se asigna
  por contrato con justificación escrita, como el dueño resolvió en B1.

Y el caso que más fácil se cuela: **dos cargos que normalizan igual** —alguien
crea «Coordinador de patio» y ya existía «Coordinador de Patio»— **no producen
sugerencia**, y el aviso dice que hay un duplicado en el catálogo. Una sugerencia
ambigua convertida en clic es una decisión que nadie tomó.

### Mis dos defectos

**Comparé una vigencia contra el reloj del servidor.** `date('now')` corre en UTC
y la operación está en Bogotá y en Brasil: cinco horas de cada día el servidor ya
cree que es mañana, y un salario que arranca hoy aparecería vigente desde anoche.
Lo marcó la **detectora del reloj**, que existe justamente porque este defecto
volvió varias veces. Es la clase de error que cometí de nuevo con la detectora ya
escrita.

**Y mi prueba partía de una premisa falsa:** usé «Jefe de Operaciones Portuarias»
como el texto que *no* debía coincidir, y **ese cargo existe en el catálogo
sembrado**, así que la coincidencia era legítima y el motor tenía razón. Corregí la
prueba, no el motor.

**Medición en las dos direcciones:** cambié la sugerencia a parecido y dos pruebas
se pusieron rojas — la del texto parecido y la del nombre ambiguo.

**3.918 pruebas, 0 fallas** en las tres zonas.

---

## GOS-228 · La operación comercial cruzaba de empresa — y era la más cara

`operations` es la tabla del negocio: cliente, producto, cantidad, precio
unitario, valor del embarque y **valor del contrato**. Es lo que una empresa no le
muestra a otra ni dentro del mismo grupo, porque con eso se sabe **a quién le
vende, qué le vende y a cómo**.

La escritura estampaba la empresa desde que existe la columna. **Ninguna lectura
la filtraba.** Y el agujero más grande no era una consulta: era una función.

```
function canViewOperation(op, user) {
  if (DIRECTORS.has(user.role)) return true;
  if ((ROLE_LEVEL[user.role] || 0) >= 70) return true;
  ...
```

**El rango no es la frontera.** Esa función decía «sí» a cualquier director y a
cualquier rol de nivel 70 o más **sin mirar la empresa**, así que un director de
una empresa del grupo leía el valor de contrato de otra con solo pedir el número.
El nivel dice cuánto alcanza alguien **dentro** de su empresa; la empresa dice
**hasta dónde** llega. Son dos cosas y hacían falta las dos.

Y había algo peor que leer: **`PATCH /:id/status` no filtraba tampoco**, así que
una empresa podía pasar a CANCELLED —o a SHIPPED— un embarque de otra. La prueba
no se conforma con el código de error: comprueba que **el estado no cambió**.

### Dónde más estaba, y qué quedó deliberadamente global

Cerrado en **nueve sitios**: la lista, el detalle, el cambio de estado y los dos
UPDATE de `operations`; el tablero financiero, la tabla de facturas, la validación
de la operación al emitir una proforma y los totales por país en finanzas; y el
conteo de operaciones en la ficha del cliente —que le decía a una empresa cuántas
operaciones tiene la otra con el mismo cliente—.

**Dos consultas quedan globales A PROPÓSITO, y es lo contrario de una fuga:** la
guarda de integridad que decide si un cliente se puede borrar, y la limpieza de
tareas del borrado forzado. Acotarlas por empresa **sería el defecto**: si la
empresa A tiene cinco operaciones con ese cliente y B pide borrarlo, un conteo
acotado a B devolvería cero y autorizaría borrar un cliente que A está usando. Lo
que en una lectura es una fuga, en una guarda de integridad es lo que impide el
daño. Queda escrito para que nadie lo «arregle» acotándolo.

### Lo que falta, con su número

**`operations` no entra al registro todavía, y está medido.** Registrarla hace que
la detectora vigile también a sus hijas —`documents` y `tasks`— y eso marca
**44 consultas en 11 archivos**: 14 en documentos, 8 en tareas, 6 en clientes, 4
en logística, 4 en comercial, 3 en gobernanza y 5 repartidas. Hacer 44 sitios de
un tirón para que el trinquete cierre es exactamente cómo se rompe lo que
funciona: va en su propio ciclo, empezando por documentos y tareas. La conducta
queda defendida por la prueba, que **falló 5 de 7 antes del arreglo**.

### Mis dos defectos

**Reusé un ayudante sin mirar su forma.** Llamé `fOps.sql` a un ayudante que
devuelve `y` y `params`, y la consulta salió con `undefined` adentro. Lo atrapó la
prueba de **parámetros absurdos** —la que pide que ninguna lectura devuelva 500—,
no las pruebas de clientes.

**Y después puse los parámetros en el orden equivocado.** El marcador del filtro
está en una subconsulta del SELECT, antes que cualquier condición del WHERE: con
los parámetros al final, SQLite los asigna al marcador equivocado y **el conteo
sale de otra empresa**. Es el defecto que el arreglo venía a cerrar, cometido
dentro del arreglo.

**Medición en las dos direcciones:** quité el filtro del detalle y dos pruebas se
pusieron rojas, entre ellas la del director.

**3.925 pruebas, 0 fallas** en las tres zonas.

---

## GOS-229 · Los tres documentos comerciales no se podían emitir

**No era lo que iba a hacer.** Iba a seguir con el aislamiento de documentos —las
14 consultas que midió GOS-228— y la prueba creaba un documento **por la ruta**,
como lo haría una persona. No llegó a medir el aislamiento: **se colgó**.

### Tres defectos, uno encima del otro

1. **`POST /documents` insertaba una columna que no existía.** El manejador
   escribe `currency` y `documents` no tenía esa columna, ni en el esquema ni en
   la base. Crear un SCO, un FCO o un SPA fallaba con error de SQL.

2. **La serie de números chocaba en la primera emisión.** `doc_id_sequences`
   arrancaba en 0 mientras los documentos sembrados ya ocupaban el 001 y el 002,
   así que el primer documento pedía un número usado y la inserción fallaba con
   «UNIQUE constraint failed». Es la misma familia del defecto que este
   repositorio ya cerró en `operations`: **una numeración que no sabe qué números
   están ocupados.** Y no se recuperaba sola: la serie no avanza cuando la
   inserción falla, así que el siguiente intento chocaba igual.

3. **Y el que escondía a los dos.** El manejador es `async` y **no tenía
   envoltura de error**. En Express, un throw dentro de un manejador asíncrono no
   produce un 500: produce un rechazo que nadie atiende y **la petición queda
   colgada para siempre**. La pantalla gira y la persona no recibe ni el
   documento ni un error. *Un defecto que no responde es más difícil de encontrar
   que uno que grita* — y por eso los otros dos llevaban ahí con la suite verde.

**Ninguna prueba ejercitaba esa ruta.** Los tres documentos comerciales del
negocio no se podían emitir y las 3.925 pruebas pasaban.

### Lo arreglado

La columna se agrega —las filas viejas quedan en **nulo** y no se les inventa una
moneda: un valor con la moneda adivinada es peor que uno sin moneda, porque el
segundo se ve y el primero se cree—. La serie se **reconcilia al arrancar** contra
el mayor número ya usado por su tipo, con `MAX` para que sea idempotente y no
pueda retroceder una serie en uso. Y el manejador queda envuelto en el `guard`
que el resto de los enrutadores ya usaba.

La prueba nueva mide las tres cosas, y **su tiempo límite es parte de la
medición**: sin corte, una regresión del defecto 3 dejaría la suite esperando en
vez de fallar, y una suite que espera es peor que una que falla.

### Mi defecto

**Puse la reconciliación en el lugar equivocado.** La escribí junto a la creación
de la tabla, que corre **antes** de que se siembren los documentos, así que
reconciliaba contra una tabla vacía y dejaba la serie en cero: el efecto era
idéntico a no haber hecho nada. Lo vi porque la inserción siguió fallando **con
la misma colisión** — que es la señal de que el arreglo no llegó al código, no de
que el código esté mal. Movida al final del archivo, después de todas las
siembras.

**Medición en las dos direcciones:** anulé la reconciliación y dos pruebas se
pusieron rojas.

**3.930 pruebas, 0 fallas** en las tres zonas.

### Lo que queda del frente de aislamiento de documentos

`documents` **no tiene columna de empresa** —no es «la columna existe y nadie la
filtra», es que no hay con qué filtrar— y medí que de los 4 documentos de la base
de la sesión **ninguno** tiene operación, así que derivar la empresa del negocio
asociado dejaría los cuatro sin atribuir. La columna, su estampado al crear y la
atribución de las filas viejas por el agente que las creó van en el ciclo
siguiente, con la regla de que **lo que no se pueda atribuir no se esconde**: se
marca y se cuenta.

---

## GOS-230 · Nueve manejadores más podían dejar una petición colgada

Salió de perseguir **por qué** el defecto de GOS-229 sobrevivió tanto. No fue
ninguno de sus dos errores de datos: fue que el manejador era asíncrono y **no
tenía envoltura de error**.

### Lo que pasa sin red, medido y no supuesto

Monté un servidor con el mismo manejador final de errores que tiene `server.js` y
dos rutas: una que lanza dentro de un `try` con `next(e)` y otra que lanza
suelta. La primera responde **500**. La segunda **no responde nunca**.

Y hay una segunda mitad que explica la supervivencia del defecto. `server.js`
tiene instalado `process.on("unhandledRejection")` que **solo registra**, así que
el proceso **no se cae**. Lo comprobé en los dos sentidos: sin ese manejador, el
proceso muere con código 1; con él, sigue en pie y la petición queda esperando.

Esa combinación es la peor posible para encontrar un defecto:

- el cliente gira y no recibe ni el dato ni un error;
- el servidor sigue en pie, así que **nada se reinicia ni alerta**;
- queda una línea en un log que nadie está mirando.

**La red del proceso convierte una caída en un silencio.** Es bienintencionada
—no tumbar el servidor por una petición— pero significa que la red tiene que ser
**por petición**, no por proceso: `guard` responde 500, deja el rastro, y el resto
del sistema sigue trabajando.

### Lo encontrado

**Nueve manejadores asíncronos sin red**, y dos de ellos son **públicos**, antes
de autenticar: `POST /auth/login` y `POST /registration/request-code`. Los otros:
el ensayo y el borrado de respaldos, y cuatro de medios —el proxy, la subida, el
purgado y la reconciliación—, más `/registration/resend-code`.

Los nueve quedan envueltos en el `guard` que el resto de los enrutadores ya
usaba. Su `try` interno se conserva donde lo tenían: `guard` es una red, no un
reemplazo —y varios abrían el `try` **después** de unas líneas de validación, que
quedaban descubiertas—.

### El detector

`tests/manejador-asincrono-con-red.test.js` exige que todo manejador asíncrono
esté envuelto en `guard` **o** abra su cuerpo con un `try` que lo cubra entero.
Las dos formas sirven; ninguna no.

Trae además dos resguardos contra sí mismo: afirma que la extracción **encuentra**
manejadores —una lista vacía es también lo que devuelve un detector roto, y acá ya
hubo dos de esos— y comprueba que el manejador de rechazos de `server.js` sigue
siendo **solo un registro**, porque el día que eso cambie, el motivo escrito de
esta detectora cambia con él.

**Medición en las dos direcciones:** le quité la red a `/login` y el detector lo
marcó por nombre.

**3.933 pruebas, 0 fallas** en las tres zonas.

---

## GOS-231 · Crear de verdad: el barrido del camino feliz

El barrido que ya existía manda `{}` a **todas** las rutas de escritura y exige
que ninguna devuelva 500. Estaba en verde mientras los tres documentos
comerciales no se podían emitir.

La razón vale escribirla, porque es el hueco: **con un cuerpo vacío la ruta
responde 400 antes de llegar al motor.** Ese barrido medía el camino del
**rechazo** —que estaba perfecto— y nunca el del éxito.

**Una ruta puede validar impecablemente y ser incapaz de hacer su trabajo.**

### Lo que se midió

Ocho altas que una persona usa a diario, cada una con un cuerpo **válido leído
del contrato de su ruta**, exigiendo 2xx: documentos, operaciones, clientes,
lotes de ganado, comprobante de diario, fondo de caja menor, proveedores y
tareas. **Las ocho funcionan.** El documento comercial era el roto, y ya está
cerrado.

Acá un 400 también es un fallo: significa que el cuerpo que el contrato pide no
alcanza para crear.

### Por qué la lista es parcial, y la regla que la hace crecer

No se puede adivinar un cuerpo válido para doscientas rutas: un cuerpo inventado
produce un 400 y la prueba acusaría a la ruta de algo que es culpa del cuerpo.
Así que están las altas de uso diario, y la regla es que **la lista crece** — cada
vez que alguien toque un alta que no esté, se agrega.

La prueba trae un resguardo contra sí misma: cuenta sus propias altas y rechaza
las afirmaciones laxas del tipo «cualquier 2xx sirve», porque con eso volvería a
medir «no se cayó» en vez de «creó», que es exactamente el hueco por el que pasó
GOS-229.

### Un hallazgo de paso, pequeño y real

Al escribir el alta de tareas mandé `priority: "MEDIA"` y la ruta respondió
«Prioridad inválida: MEDIA» **sin decir cuáles valen**, así que tuve que ir a leer
el código. Lo mismo «Módulo inválido.», con diez valores posibles.

Lo que a mí me costó una lectura, a quien integra le cuesta una llamada. El
enrutador sabe la lista y no la decía: ahora los tres rechazos de tareas
—prioridad, módulo y estado— **nombran los válidos**, que es la convención que
este repositorio ya aplica en el tipo de parada de la bitácora de bienestar.

### Mi defecto

Escribí el cuerpo de la tarea **de memoria** —«MEDIA» en mayúsculas y sin el
módulo, que es obligatorio— en vez de leer el contrato primero. Es la misma clase
de desliz que vengo contando, y acá tuvo un lado útil: me hizo ver que el rechazo
no nombraba lo válido.

**3.943 pruebas, 0 fallas** en las tres zonas.

---

## GOS-232 · El documento comercial no cruza de empresa

La fuga estaba **confirmada antes de arreglarla**: una versión anterior de la
prueba corrió contra el código sin tocar y dio **seis afirmaciones rojas**.

### El problema era más profundo que en operaciones

`documents` **no tenía columna de empresa**. No era «la columna existe y nadie la
filtra» —el caso de `operations`—: **no había con qué filtrar**. Y `canAccessDoc`
devolvía «sí» a todo rol de nivel 70 o más sin mirar la empresa: **el rango no es
la frontera**, otra vez.

Con eso, cualquier director de cualquier empresa del grupo abría el documento de
otra por su número —cliente, destino, valor total—, le cambiaba el estado y lo
eliminaba. Las dos escrituras también estaban abiertas, y la prueba no se
conforma con el código de error: comprueba que **el estado no cambió** y que el
documento **no quedó marcado como eliminado**.

### Cómo se atribuyó lo viejo, sin adivinar

Dos pasos: por su **operación** cuando la tiene —la operación ya sabe de qué
empresa es—, y si no, por el **agente que lo creó**, porque una persona pertenece
a una empresa y eso es una derivación del dato, no una suposición.

Medí la base antes de decidir: **4 documentos y ninguno con operación**, así que
el paso del agente es el que hace el trabajo. En el servidor del grupo la
proporción puede ser otra, y por eso van los dos pasos.

### Y lo que no se pudo atribuir NO SE ESCONDE

Un filtro estricto haría desaparecer esas filas de todas las listas, y eso rompe
lo que funciona: alguien buscaría un documento que existe y concluiría que **se
perdió**. Se ven, vienen **marcadas** y se cuentan en el arranque. Las filas
nuevas nacen con su empresa, así que el hueco **solo puede encoger**.

### Mi defecto, y es el mismo de hace dos ciclos

**Puse la migración antes de sus dependencias, otra vez.** La atribución quedó
junto al `ALTER` de la columna, que corre **antes** de que `operations` reciba la
suya y antes de que exista `organizations`, así que falló con «no such column» y
con «no such table». Es **el mismo error de orden** que cometí en GOS-229 con la
reconciliación de la serie, y que ya estaba escrito en ese mismo archivo.

Y una agravante que conviene registrar: el `ALTER` lo había puesto con
`safeAlter`, que **se traga el fallo en silencio** —para eso existe, para el «ya
existe esa columna»—, así que la migración no ocurría **sin que nada lo dijera**.
Ahora ese `ALTER` está a la vista y un fallo que no sea «columna duplicada» se
reporta.

**Medición en las dos direcciones:** anulé el filtro y seis afirmaciones se
pusieron rojas.

### Lo que queda, medido

Registrar `documents` en la detectora marca **12 consultas más**: 6 en comercial,
2 en operaciones, 2 en finanzas y 2 en documentos. Son pocas y van en el ciclo
siguiente — lo que no se hace es meterlas de prisa al final de un ciclo largo,
porque comercial es el área de cotizaciones y proformas.

**3.953 pruebas, 0 fallas** en las tres zonas.

---

## GOS-233 · Las cuatro que quedaban, y una era de escritura

Las cuatro consultas que GOS-232 dejó medidas están cerradas. Tres eran lecturas
—el tablero de finanzas y sus últimos diez documentos, la lectura de vuelta al
crear, y los documentos de una operación—. La cuarta no.

### La cara: vincular un documento ajeno a una cotización propia

Sin filtro de empresa, una empresa del grupo vinculaba el documento de otra a su
propia cotización, y el `UPDATE` le escribía `quote_id` **dentro del documento
ajeno**. **No es leer de más: es modificar el expediente comercial de otra
empresa.**

La prueba no se conforma con el código de error: comprueba que el documento de A
**no quedó tocado**, y afirma además que **la dueña sí puede** vincular el suyo —
sin eso, la primera pasaría con la función apagada.

### Dos cosas de método

**La prueba se hace con el arnés compartido**, que monta los mismos enrutadores
que `server.js`. Intenté levantar un segundo servidor dentro de la prueba de
documentos y **la suite quedó esperando dos veces**: una prueba que cuelga no mide
nada, y el arnés existe justamente para esto.

Y **seis nombres de columna escritos de memoria** en el camino: `quote_code`,
`client_name` y `organization_id` que no existen, y tres NOT NULL que el esquema
me reclamó una por una. Lo barato fue que la base me corrigió; lo correcto habría
sido leer el esquema antes.

### Lo que impide cerrar el trinquete, y cambió de motivo

Ya no es que falten consultas de documentos: es que **`documents` es madre de
`tasks`** —por `doc_id`—, así que registrarla hace que la detectora vigile
también a las tareas, y eso marca **40 consultas en 6 archivos**: 18 en
comercial, 8 en tareas, 6 en clientes, 4 en logística, 3 en gobernanza y 1 en
evidencia visual.

`tasks` **no tiene columna de empresa propia**: cuelga de la operación y del
documento. Es su propio frente y necesita la misma decisión que se tomó acá
—columna, estampado, atribución de lo viejo y **no esconder lo que no se pueda
atribuir**—, así que va en su ciclo.

Y de paso quedó anotado que **`commercial_quotes` tampoco tiene columna de
empresa**: la cotización de una empresa no se distingue hoy de la de otra más que
por su autor.

**Medición en las dos direcciones:** quité el filtro del vínculo y la prueba lo
marcó, con el documento ajeno efectivamente modificado.

**3.955 pruebas, 0 fallas** en las tres zonas.

---

## GOS-234 · La tarea: el último eslabón de la cadena

`operations` → `documents` → `tasks`. Las tres estaban abiertas por el mismo
motivo de fondo, y vale decirlo una vez más porque es el patrón del sistema
entero: **el rango hacía de frontera**.

En operaciones era el nivel 70; en documentos, el mismo; acá era el **nivel 65 —
cumplimiento— el que veía todas las tareas del grupo**. El nivel dice cuánto
alcanza alguien **dentro** de su empresa; la empresa dice **hasta dónde** llega.
Son dos preguntas y una sola respuesta no sirve para las dos.

**Y una tarea ajena dice más de lo que parece:** título, descripción, plazo, a
quién está asignada y de qué operación o documento cuelga. Leer las tareas de
otra empresa del grupo es leer **su agenda** — qué está cerrando, con qué urgencia
y quién lo lleva.

La prueba falló **7 de 8** antes del arreglo, y las escrituras también estaban
abiertas: una empresa le cambiaba **el estado y el título** a la tarea de otra, y
podía **borrarla**. La prueba no se conforma con el código de error: comprueba que
la fila **no cambió** y que **sigue existiendo**.

### La atribución, en tres pasos y sin adivinar

`tasks` no tenía columna de empresa. Cuelga de la operación y del documento, y
las dos ya la tienen, así que lo viejo se atribuye **por su operación**, si no
**por su documento**, y si no **por quien la creó** — que pertenece a una empresa.
Tres derivaciones del dato, ninguna suposición.

Y lo que no se pueda atribuir **no se esconde**: se ve, se marca y se cuenta en el
arranque. **Una tarea que desaparece de la lista es una tarea que nadie hace.**

### La lección que ya escribí tres veces

Esta migración va **al final del archivo**, porque depende de que
`documents.organization_id` exista y esté atribuida — y esa migración vive ahí
abajo. Es la tercera vez que lo escribo en este repositorio: **una migración que
depende de otra corre después**. Esta vez lo hice bien de entrada.

**Medición en las dos direcciones:** anulé el filtro y cinco afirmaciones se
pusieron rojas.

**3.963 pruebas, 0 fallas** en las tres zonas.

---

## GOS-235 · Cerrando el trinquete: de 40 marcas a 27

Las tres tablas de la cadena —`operations`, `documents`, `tasks`— ya tienen
columna, estampado y prueba de conducta. Lo que falta para **registrarlas en la
detectora** es que deje de marcar consultas, porque registrarlas con marcas
abiertas dejaría la suite roja.

### Dos altas creaban tareas SIN empresa, y eso es un defecto, no una marca

- **La discrepancia de un conteo de inventario.** La tarea nacía sin empresa y
  sin autor, así que la discrepancia de una empresa aparecía en la lista de las
  tres. Ahora **hereda la empresa del evento de conteo**, que ya la tiene: es el
  dato, no una suposición.
- **La activación de un cliente.** Igual: ahora hereda la de **quien activa**,
  porque activar un cliente lo hace una empresa concreta y la tarea de
  seguimiento es de ella.

### Una tarea que nace sin empresa a propósito, y queda escrito

La del **formulario público de cotización**. No hay usuario autenticado, así que
no hay de quién derivar la empresa, y escribirle una sería **inventar a quién le
corresponde el negocio** — de eso depende quién lo atiende y quién lo cobra.

Queda sin empresa, se ve en las tres listas **marcada** y la toma quien
corresponda. Eso es lo que hace un lead público: **llega al grupo, no a una
empresa**. A quién debería asignarse por omisión es decisión del dueño, no mía.

### Un barrido que es global a propósito, y es lo contrario de una fuga

El **escalamiento de tareas vencidas** de gobernanza. Acotarlo por empresa
**sería** el defecto: escala al dueño del módulo, y si solo cubriera una empresa,
las vencidas de las otras dos **no se escalarían nunca**. No es una lectura que
alguien pide: es el proceso que avisa, y tiene que ver todo para avisar de todo.

Lo que cada persona **ve** sí se acotó —la consulta de supervisión—: el barrido
escribe la alerta y el alcance decide quién la lee. Misma distinción que el
barrido de credenciales.

### Lo demás cerrado

La lista de tareas —que estaba marcada **dos veces**, primero por el arreglo de
condiciones y después por la concatenación: la guarda tiene que verse **donde está
la consulta**—, el conteo de operaciones y las tareas del cliente en la ficha, y
las tareas pendientes del tablero de indicadores, que listaba la agenda del grupo
entero.

### Mi defecto

**Séptimo nombre escrito de memoria en la sesión.** Leí `organizationId` de un
ayudante que devuelve `{ok, sql, params}`. El filtro habría quedado comparando
contra `undefined`, que en SQL **no es igual a nada**: la lista del tablero habría
salido **vacía para todos**, y eso se lee como «no hay tareas pendientes», que es
peor que un error.

Y un `${...}` dentro de un comentario SQL en una plantilla de texto, que el
intérprete tomó como interpolación. Lo atrapó la comprobación de sintaxis.

**Quedan 27 marcas en 4 archivos**: comercial (20), logística de operaciones (5),
y dos de tablas hijas de otras madres que no dependen de esto.

**3.963 pruebas, 0 fallas** en las tres zonas.

---

## GOS-236/237 · El trinquete cerrado: las cuatro tablas quedan registradas

Cierra la cadena que arrancó en GOS-228: **`operations` → `documents` → `tasks` →
`commercial_quotes`**. Las cuatro tienen columna de empresa, estampado al crear,
atribución de lo viejo derivada del dato y prueba de conducta propia. Y desde
ahora **la detectora vigila cada consulta que las toque**, así que la fuga no
puede volver por una consulta nueva. **Eran 40 marcas en 6 archivos y quedaron en
cero.**

### La cotización era lo más sensible que quedaba

Costo base, flete, seguro, costo operativo, margen objetivo, precio por unidad y
**precio mínimo autorizado**. Con el mínimo autorizado de otra empresa en la mano,
**cualquiera le gana una licitación por un peso**. `commercial_quotes` no tenía
columna de empresa — tercer caso idéntico al de documentos y tareas.

**Nueve sitios** de comercial leían la cotización por su número y después
escribían. No acoté nueve copias: extraje **una función** —`cotizacionPropia`— y
un fragmento para los UPDATE. Acotar nueve copias a mano es cómo una se queda sin
el filtro.

### Dos de las «marcas» eran defectos, no formalidades

**La guarda de todo el módulo de logística no miraba la empresa.** Es el
middleware por el que pasa **cada** ruta que recibe un número de operación
logística —leer, cambiar estado, viajes, incidentes, contenedores, hitos— y leía
la operación **sin filtro**. Arreglar la guarda cerró el módulo entero de una
vez; acotar veinte rutas a mano habría dejado una sin filtro. **Cuarta vez** que
aparece el mismo patrón: el rango haciendo de frontera.

**Y cinco altas creaban tareas sin dueño**: las de plantilla de una operación
logística —las más numerosas del sistema—, la del aviso de «precio inferior al
mínimo» —que dice el mínimo autorizado—, la de una discrepancia de conteo, la de
activación de un cliente y la del lead público. Las cuatro primeras ahora heredan
la empresa de su origen. La quinta **sigue sin empresa a propósito**, explicado en
el sitio.

### Tres consultas quedan globales a propósito

El **escalamiento de tareas vencidas** —tiene que ver todo para avisar de todo—,
la **guarda de integridad** del borrado de clientes —acotarla autorizaría borrar
un cliente que otra empresa usa— y los **productos cotizados al propio cliente**
en su portal: acotarlo le esconderería al cliente productos que efectivamente le
cotizamos, y no protege nada.

### Y la detectora de arneses aprendió a distinguir un doble

Registrar las cuatro tablas puso en rojo **19 siembras** de pruebas. Dieciocho
necesitaban la empresa y la recibieron; **cinco llevan NULO DECLARADO** porque la
fila sin atribuir es el *sujeto* de esa prueba.

La diecinueve era distinta: `finance-schema-compat` construye **a mano una base
heredada sin la columna** para comprobar que la migración se la agrega. Sembrarla
con la columna haría que la prueba **no midiera nada**. La detectora ahora
distingue por el **ejecutor** —`db.prepare` es el sistema, cualquier otro
manejador es un doble—, que es la diferencia real y no una excepción por nombre de
archivo, que se desactualiza.

### Mi defecto, y es el más caro del día

**Hice las 19 siembras con una sustitución automática y rompí cinco pruebas.** Mi
expresión regular tomó el primer paréntesis que encontró, así que metió la
subconsulta de la empresa **dentro de `datetime('now', ...)`** en dos sitios, y
partió una cadena de comillas dobles en dos líneas en otros cinco — error de
sintaxis.

Es exactamente lo que este repositorio ya tenía escrito de GOS-168: *una
transformación mecánica que tenga que contar posiciones se equivoca en silencio*.
Lo apliqué igual, y esta vez **no fue en silencio** solo porque la suite lo
atrapó: cinco archivos rotos, uno de ellos dejando una prueba que ya no medía lo
que decía medir.

**3.968 pruebas, 0 fallas** en las tres zonas.

---

## GOS-238 · El fletamento: la tarifa de flete de otra empresa

Arranca el frente de las 18 tablas que quedaban, por la que más pesa: el
**fletamento de buque**.

**Lo que un fixture lleva:** buque, puerto de carga, ventana de laycan, **tarifa
de flete**, demora y despacho. Es el contrato con el que se mueve un barco
entero, y quien conoce la tarifa de otra empresa **conoce su costo de transporte
y con eso su margen**.

`charter_fixtures` **tiene** columna de empresa y **ninguna lectura la filtraba**
— el caso de `operations`, no el de documentos: la columna estaba llena todo el
tiempo y **no decidía nada**. Y la puerta es el **nivel 40**, casi cualquiera del
área comercial: ni siquiera hacía falta ser director.

La prueba falló **4 de 5** antes del arreglo, y la escritura también estaba
abierta: una empresa le cambiaba **la tarifa y el estado** al fletamento de otra.
La prueba comprueba que la fila **no cambió**, no solo que la respuesta sea un
error.

Igual que en comercial, no acoté cada sitio a mano: **una función para leer** y un
fragmento para los UPDATE.

### Medición en las dos direcciones, por separado

Sabotear el fragmento de escritura puso **1 roja** —la del PATCH— y sabotear los
dos literales de lectura puso **3**. Haberlo medido por partes es lo que mostró
que las dos mitades están cubiertas: con un solo sabotaje habría quedado sin
saber si las lecturas tenían prueba de verdad.

### Lo que queda, medido

Registrar la tabla marca **25 consultas más**, todas del mismo módulo y repartidas
entre sus tablas satélite: **43 menciones de los viajes del buque**, las alertas
del fletamento, los financieros del viaje, las versiones del contrato y su
bitácora. Ninguna tiene columna propia: cuelgan del fixture. Es un sub-frente con
la misma forma que los anteriores y va en su ciclo.

**3.973 pruebas, 0 fallas** en las tres zonas.

---

## GOS-239 · El viaje del buque, y cuatro rutas que tomaban el número sin comprobarlo

Sigue a GOS-238 por el camino que esa medición abrió. El viaje y sus satélites
—acta de hechos, eventos de laytime, cálculos de demora, financieros— **no
tienen columna de empresa**: cuelgan del fixture, que sí la tiene.

Acotar la **lectura del viaje** cierra la cadena, porque el acta, los eventos y
los cálculos se piden por el número del viaje ya leído. Misma forma que funcionó
en la guarda de logística: **arreglar la puerta en vez de veinte consultas**.

### Lo que encontré de verdad

La lista y el detalle estaban abiertos —y el detalle entrega, del fixture, la
**tarifa de demora y de despacho**—, y la escritura también: una empresa le
cambiaba el estado al viaje de otra.

Pero el hallazgo que importa son **cuatro rutas que tomaban el número del viaje
de la petición y no lo comprobaban nunca**: cargar y leer el acta de hechos, y
cargar y leer los **eventos de laytime**. No pasaban por ninguna lectura
acotada: escribían directo. Así, la empresa B le cargaba un evento de laytime al
viaje de A — y **el evento de laytime alimenta el cálculo de demora, que es plata
que se cobra o se paga**.

La prueba lo mide donde duele: cuenta los eventos del viaje ajeno antes y después,
y exige que **no haya cambiado**.

### Mi defecto

**Octava vez en la sesión que escribo nombres de memoria**, y en una sola prueba:
inventé una columna `voyage_number` que no existe, omití un `vessel_type`
obligatorio y usé un estado —«EN_RUTA»— que el `CHECK` de la tabla no acepta. Los
tres los leí del esquema **después** de inventarlos, que es el orden equivocado.

Lo barato fue que la base me corrigió tres veces seguidas. Lo que no es barato es
el patrón: en una tabla sin `CHECK` y sin `NOT NULL`, el valor inventado **se
guarda** y el defecto aparece semanas después en otra pantalla.

**Medición en las dos direcciones:** quité el filtro del ayudante del viaje y la
prueba del evento de laytime se puso roja.

**3.978 pruebas, 0 fallas** en las tres zonas.

---

## GOS-240 · El resto del fletamento: la plata, las alertas y el tablero

Cierra la conducta del módulo. Tres hallazgos, y los tres son de **escritura o de
apagar un aviso**, no de leer de más.

**Una empresa le metía una partida de plata al fletamento de otra.** `POST
/fixtures/:id/financials` tomaba el número del fixture de la petición y no lo
comprobaba: la partida lleva **importe, moneda y contraparte**, así que es
escribirle plata en la cuenta de otra empresa. Y la lectura de esos financieros
estaba igual de abierta.

**Y le apagaba las alertas.** Reconocer una alerta ajena no es leer de más: la
marca **como vista**, así que a su dueño **le desaparece el aviso y nadie va a
actuar**. La prueba comprueba que la alerta ajena **sigue sin reconocer**.

**El tablero contaba la flota del grupo entero:** siete contadores y la suma de
demoras sin filtro — cuántos buques tiene la otra empresa en el agua, cuántos
atrasados y **cuánta demora está pagando**. Más la lista de laycan que vienen, que
dice **qué buque va a cargar la otra empresa, en qué puerto y qué día**.

### Lo que falta, y es de forma

La conducta del módulo queda cerrada con **siete pruebas** entre fletamentos y
viajes, cada una medida en los dos sentidos. Lo que impide **registrar la tabla**
no es conducta: casi todos los filtros de este módulo llegan **interpolados**
desde un ayudante, y la detectora lee el **texto** de la consulta. Escribirlos
literales son unos **25 sitios de un solo archivo** — el mismo trabajo que ya se
hizo en operaciones, documentos y tareas — y va en su ciclo, no de prisa al final
de uno largo.

**3.980 pruebas, 0 fallas** en las tres zonas.

---

## GOS-241 · Retenciones y órdenes de servicio: cuatro tablas que YA estaban bien

Este ciclo salió distinto a los seis anteriores, y conviene decirlo porque
cambia lo que el dueño debe concluir del resto.

Medí cuatro tablas de la lista —retenciones practicadas, conceptos de retención,
certificados y órdenes de servicio— y **ya filtraban bien**. No había fuga de
conducta: esos dos módulos se construyeron **con alcance por empresa desde su
primer día**.

Eso importa porque el trabajo de los ciclos anteriores podía dar la impresión de
que el sistema entero estaba abierto, y **no es así**: lo que estaba abierto eran
los **módulos viejos**, los que nacieron antes de que existiera la frontera por
empresa. Los nuevos la traen.

Las cuatro **entran al registro**, para que una consulta nueva no pueda abrirlas.

### Lo que sí se corrigió: siete guardas vecinas

**Seis escrituras de estado de una orden de servicio** —enviar a aprobación,
aprobar, rechazar, aceptar la prestación, anular y editar— usaban el número que
la lectura acotada de unas líneas arriba había comprobado. Funcionaba, y la
detectora las marcó con razón: **una guarda vecina se borra en un refactor sin
que nada avise**, y una orden de servicio es un compromiso de pago. Cada una
deriva ahora su propio filtro.

Y **una lectura de líneas de certificado** hacía lo mismo. Una línea de
certificado dice **qué retención se le practicó a quién y por cuánto**.

### Y una tabla que NO entra, y no es deuda

`rt_certificate_lines` es una tabla de **unión** entre la retención y su
certificado: no tiene columna propia y su alcance viene del padre. Registrarla
pediría filtrar por una columna que no existe. Queda escrito para que nadie la
cuente como pendiente.

### La prueba existe para que «ya estaban bien» no sea una lectura del código

Cuatro afirmaciones de conducta: la retención ajena no aparece en la lista, la
orden ajena no se abre, **la empresa B no puede anular la orden de A** —y se
comprueba que el estado no cambió— y cada empresa sigue viendo lo suyo. Medidas
en los dos sentidos: al quitar el filtro del lector de órdenes, dos se pusieron
rojas.

### Mi defecto

**Novena vez en la sesión que escribo nombres de memoria**, y otra vez en
racimo: inventé `subject_kind`, `base_minor`, `amount_minor`, `order_number`,
`description` y la función `obtener` —que se llama `una`—. Seis nombres en una
sola prueba.

El esquema y los exports me corrigieron antes de que la prueba afirmara nada, que
es lo barato. Lo que no es barato es que **sigo escribiendo primero y leyendo
después**, y ya conté el precio: en una tabla sin restricciones el valor
inventado se guarda.

**3.984 pruebas, 0 fallas** en las tres zonas.

---

## GOS-242 · Barrido de aislamiento: tres listas más, y una prueba inmune a mi defecto

Las doce tablas que quedaban tienen todas la misma forma: una lista que devuelve
filas y un `WHERE 1=1`. Medirlas de una en una habría costado doce ciclos para
encontrar **el mismo defecto doce veces**, así que esta prueba las ejerce juntas.

**Tres leían de más, y las tres se cerraron:**

- **La evidencia visual.** Son las **fotos** de una operación —lo que se ve en el
  patio, en el buque y en la bodega— con el enlace al archivo.
- **Los conteos de inventario.** Cuánto contó la otra empresa y **cuánto le
  faltó**.
- **La lista de operaciones logísticas.** La guarda por número se cerró en
  GOS-237; la lista se había quedado.

### La prueba se defiende de mi propio defecto recurrente

En esta sesión escribí nombres de columna de memoria **nueve veces**. Así que la
siembra de este barrido **no lleva ningún nombre escrito a mano**: lee las
columnas obligatorias con `PRAGMA table_info` y las rellena según su tipo.

No es comodidad. Una siembra con un nombre inventado falla con error de SQL —y la
prueba no mide nada— o, peor, pasa midiendo otra cosa. Derivarla del esquema la
vuelve **inmune al error que yo repito**, y el archivo trae un resguardo que falla
si alguien la reemplaza por INSERT escritos a mano.

### Y el resguardo casi se acusa a sí mismo

La comprobación que prohíbe los INSERT escritos a mano **se marcó a sí misma**: su
propio patrón contiene el texto que busca. Es el tercer caso en este repositorio
—ya hubo dos detectoras que señalaban su propia documentación—, y una detectora
que señala su explicación **enseña a ignorarla**. El patrón va partido en dos para
que eso no pueda pasar.

**Medición en las dos direcciones:** anulé el filtro de la evidencia y su
afirmación se puso roja; y el barrido incluye la mitad contraria —cada empresa
sigue viendo sus propias filas—, porque la forma más fácil de pasar las tres es
devolver la lista vacía siempre.

**3.989 pruebas, 0 fallas** en las tres zonas.

---

## GOS-243 · Doce tablas más: once ya estaban bien, una guardaba la deducibilidad

Cierra el frente de las tablas con columna de empresa. **De las doce medidas en
este ciclo, once ya filtraban** o derivaban su alcance de un padre acotado:
actas de recibo, remisiones, entregas al cliente, ajustes de cambio,
inspecciones veterinarias, plantillas por empresa, módulos contratados, reglas
de gasto de caja menor y tres series de consecutivos.

Es la tercera vez que esta conclusión aparece y conviene fijarla: **lo que estaba
abierto eran los módulos viejos**, los que nacieron antes de que existiera la
frontera por empresa. Los nuevos la traen puesta. Las once entran al registro.

### La doceava: una guarda vecina sobre la deducibilidad de un gasto

Los **eventos tributarios** de una factura de proveedor se leían apoyados en que
la factura se había leído acotada **tres líneas arriba**. Acá pesa más que en
otros sitios: una constancia de evento tributario es **lo que sostiene la
deducibilidad de un gasto ante la autoridad**. Ahora deriva su propio filtro.

### Y cuatro sitios de evidencia visual que sí eran fuga

- **Revisar una evidencia ajena**, que es lo peor del grupo: revisar la evidencia
  de otra empresa es **aprobarle su prueba** — la foto queda marcada como
  revisada y aprobada por alguien que no es de esa empresa, y eso es lo que
  después se le muestra a un cliente o a una autoridad. Cerrada con lector único
  y la escritura derivando su propio filtro.
- La lectura de vuelta al crear y la marca de «requiere revisión» de un conteo.
- Y una queda **global a propósito**: la evidencia que ve un cliente en su
  portal. Un cliente del grupo puede tener operaciones con dos empresas, y
  acotarla **le esconderería fotos de su propia carga**.

### Lo que queda, medido

`visual_evidence` y `count_events` no entran al registro todavía: marca **19
consultas más** del mismo archivo —enlaces entre evidencia y conteo, zonas de
observación, vistas del portal—. Frente de un solo archivo, va en su ciclo.

Siguen pendientes de registro, con su motivo escrito: `audit_log` (filtros
interpolados), `charter_fixtures` (25 sitios), `logistics_ops` (sus satélites) y
estas dos.

**3.989 pruebas, 0 fallas** en las tres zonas.

## GOS-244 · La evidencia visual y los conteos: cierra el frente de aislamiento

**Qué se cerró.** Las últimas consultas de `routes/visual-evidence.js`. Lo que
estas dos tablas guardan es la **prueba** de la operación: la foto del patio,
del buque y de la bodega con su archivo adjunto, y el conteo que dice cuánto
había y cuánto faltó.

Lo más grave no era mirar: era **firmar**. Revisar y aprobar el conteo de otra
empresa deja su inventario aprobado por alguien que no es de esa empresa, y ese
conteo aprobado es lo que después sustenta un faltante, un reclamo al
transportador o un ajuste contable.

**Los cuatro contadores del tablero.** Tres sumaban las tres empresas. Un
tablero es la forma más silenciosa de la fuga: no muestra una fila y aun así
dice cuánto se mueve la otra empresa y cuánto le falla.

- Evidencia y conteos por estado: acotados por su propia columna.
- Discrepancias abiertas: `count_discrepancies` **no tiene** columna de
  empresa, así que el filtro se deriva del conteo padre **dentro de la misma
  consulta**, con el alias escrito literal. No por una guarda vecina.
- Zonas de observación: **alcance global a propósito**, con el motivo escrito.
  Una zona es un sitio físico que las tres empresas comparten, y derivarla por
  `operation_id` sería peor que dejarla: la columna es opcional, así que una
  zona sin operación desaparecería del tablero de su propia empresa.

**El enlace evidencia–conteo** queda con marcador `ALCANCE COMPROBADO ARRIBA`:
sus dos padres se leen acotados, así que ningún identificador llega crudo de la
petición. La tabla de enlace no tiene columna de empresa y no debe tenerla: su
alcance *es* el de sus dos padres, y una tercera copia del dato podría
contradecirlos.

**Medido en las dos direcciones, por partes.** Tres sabotajes separados —el
alcance del tablero, la lectura del enlace y la lectura de la revisión— ponen
roja una prueba distinta cada uno. Un sabotaje global habría dicho «la suite
protege esto» sin decir **qué mitad**.

**Lo que el registro destapó.** Al registrar `visual_evidence` como tabla
acotada, la detectora de arneses marcó una siembra de
`tests/anio-de-la-serie.test.js`: sembraba una evidencia **sin empresa** y
afirmaba el consecutivo `EVD-2026-0007`, que es el formato de un **defecto de
configuración** y no el que emite el sistema —la serie es por empresa—. Es la
segunda vez que una prueba fija como «el formato del sistema» el de una fila
mal configurada; la primera fueron nueve a la vez. Corregida para ejercitar la
serie de una empresa real, con la limpieza por la misma serie.

**Con esto cierra el frente que arrancó hace siete ciclos.** Quedan cuatro
tablas pendientes **de registro**, no de conducta, cada una con su motivo
medido y escrito: la bitácora (filtros interpolados), el fletamento (~25
sitios), las operaciones logísticas (sus satélites) y las líneas de certificado
(tabla de enlace sin columna propia).

## GOS-245 · Las cifras del fletamento, el fletamento vacío y tres relojes

**Por dónde empecé.** El orden de trabajo pedía los defectos de técnica que
quedan de la auditoría de funcionalidad: duplicados por doble clic (48–51),
escrituras en estado cerrado (53, 54, 56), números ambiguos (44, 45, 47) y
fechas (34, 35, 36). **Los medí uno por uno y están todos cerrados.** Lo que
encontré fue otra cosa: el documento daba por abiertos tres que ya estaban
cerrados —el 10, el 32 y el 43— y eso cuesta el tiempo de ir a mirar. Quedan
anotados con la verificación y la fecha.

**El defecto 13, cerrado con una diferencia.** `POST /fixtures` con el cuerpo
vacío respondía 201 y dejaba un fletamento NUMERADO sin buque, sin carga, sin
flete y sin puertos. No exijo buque, carga y tipo de flete como proponía la
auditoría: qué campos son obligatorios es decisión comercial y `freight_type`
hoy no alimenta ningún cálculo, así que exigirlo sería una regla mía disfrazada
de técnica (**P30**). Lo que sí es técnica: un cuerpo sin ninguno de sus campos
propios no es un fletamento incompleto, es un consecutivo gastado.

**Y el hallazgo que vale más, que salió de ahí: el defecto 47 vivo en el módulo
que mueve las cifras más grandes del sistema.** Medido por la API antes de
tocar nada:

| lo tecleado | lo guardado |
|---|---|
| `cargo_quantity: "1.500"` | **1.5** |
| `demurrage_rate_usd_day: "25.000"` | **25** |
| `lumpsum_amount: "1,500"` | el TEXTO `"1,500"` |
| `freight_rate: "abc"` | el TEXTO `"abc"` |

Una demora de 25.000 dólares/día por diez días de atraso son 250.000 dólares;
el sistema habría reclamado 250. Y el texto en columna REAL —que SQLite acepta
por afinidad de tipos— no se ve hasta que algo lo suma, en otra pantalla, lejos
de donde se tecleó.

**Por qué estaba abierto:** la regla estaba escrita UNA VEZ y aplicada en UN
SITIO. El `PATCH` de la misma ruta validaba sus dos campos de dinero desde
GOS-25; el alta, con doce campos numéricos, no validaba ninguno.

Cerrado con un solo lector para todo el módulo —`utils/cifras.leerCifra`, que
rechaza lo ambiguo y **convierte**— en el alta (12 campos), la edición (2), el
buque (12 + 3 en la edición), el viaje (3), las horas de laytime y la partida
de plata. Dos convenciones para lo mismo es el defecto 19, y no lo voy a
sembrar yo.

**Las listas de valores se derivan del esquema** (`utils/listasDelEsquema.js`).
Un `port_type` fuera del CHECK respondía **500** con el mensaje de la base
asomando: el defecto 7 vivo en rutas escritas después de cerrarlo. Las cuatro
listas que este módulo tenía a mano —tipos de buque, de flete, de laytime y de
despatch— se derivan ahora del propio CHECK. Hoy coinciden con el esquema, lo
medí una por una; mañana no tienen cómo desfasarse.

**Tres relojes.** La alerta de ETA vencida, el contador del tablero y el aviso
de laycan decidían «hoy» con el reloj del proceso, que corre en UTC: desde las
19:00 de Bogotá marcaban atrasado un barco que llega hoy, y el aviso de un
laycan que empieza hoy **no salía**, justo el día en que más importa.

**Dos defectos míos, los dos encontrados por pruebas.** La guarda del
fletamento vacío no normalizaba la clave y el cuerpo llega duplicado en las dos
convenciones, así que el formulario en blanco pasaba igual. Y `" "` se guardaba
como **cero** en cualquier cifra del sistema, porque `Number(" ")` es 0 y la
comprobación de vacío era `=== ""`: en una tarifa de demora eso es «no hay
demora que cobrar». Corregido en el lector compartido, así que alcanza también
al pesaje.

**4.018 pruebas, 0 fallas** en las tres zonas (eran 3.995).

## GOS-246 · El buque ganadero, y el barrido de cifras (primera tanda)

Dos cosas que pidió el dueño en el mismo mensaje.

### 1 · El buque ganadero (respuesta P31)

«Agrega los buques ganaderos, es indispensable como la mayoría de las empresas
que prestan este servicio». El catálogo tenía diez tipos y ninguno es un buque
ganadero, así que GLV —que embarca ganado en pie— tenía que registrar su propio
buque como «refrigerado», que es **falso en el papel** (un reefer lleva carne
fría, no animales vivos, y el tipo de buque va al expediente que se le muestra a
la autoridad sanitaria del destino), o como «otro», que **no se puede
consultar**.

`LIVESTOCK_CARRIER` entró al CHECK de la tabla. Y como el CHECK no se puede
alterar en SQLite, va con el procedimiento de reconstrucción documentado y con
red: `vessels` tiene **cuatro tablas hijas** con claves externas activas, así
que se apagan durante la reconstrucción y después se corre
`PRAGMA foreign_key_check` — si quedara una sola referencia huérfana, se deshace
todo y la tabla vieja queda intacta. Más vale quedarse sin el tipo nuevo que
perder el registro de un buque. El DDL nuevo y las columnas a copiar **se
derivan del DDL viejo**, no se escriben a mano: una copia del esquema se
desfasa, y la columna que alguien agregue mañana desaparecería en la próxima
reconstrucción.

**Y la mitad que faltaba.** La lista estaba escrita **tres veces**: el CHECK, el
enrutador y el `<select>` de la pantalla. Con las dos primeras corregidas, el
tipo existía y **no había forma de elegirlo** —la clase de defecto que este
proyecto ya pagó diez veces—. En vez de corregir la tercera copia, se le quita:
`GET /vessel-charter/catalogs` devuelve lo que la base acepta y la pantalla
pregunta. El próximo tipo que entre al CHECK aparece solo en el desplegable.

### 2 · El barrido de cifras, primera tanda

El lector subió a `routes/_helpers.js` (`cifrasDelCuerpo`) para que no haya una
copia por módulo. **Medido: 84 escrituras de cifras sin lector**; esta tanda
cierra cinco, elegidas por lo que cuestan, y quedan **70**.

| dónde | lo que estaba abierto |
|---|---|
| conteo de inventario | «conté 1.500 cabezas» → 1,5; la diferencia se restaba sobre las **cadenas**, así que 1.500−1.200 daba 0,3 en vez de 300; y la severidad sale de esa diferencia, así que un faltante de **300 cabezas** quedaba archivado como discrepancia **BAJA de 0,3** |
| documento comercial | cabezas y peso leídos con `parseFloat`, que da lo mismo: 1.500 → 1,5. De ahí sale `cabezas × peso × precio`, o sea el valor que el cliente firma. **Y la fecha del documento salía del reloj UTC**: desde las 19:00 de Bogotá nacía fechado mañana |
| operación | `contract_value` crudo, y también por el **objeto anidado** del resumen comercial, que el middleware de las dos convenciones no alcanza |
| contenedor | el **VGM**, que es un peso declarado por ley (SOLAS) y con el que la terminal estiba el buque: 28.000 kg → 28 |
| permiso de trabajo | **el H2S y el CO no se comprobaban en absoluto** —el validador miraba el oxígeno y el LEL, y solo en espacio confinado—. 1.500 ppm de H2S mata en segundos; guardado como 1,5 ppm se lee como aire limpio |

**Medido por partes, y una medición dice algo incómodo que vale decir:** quitar
la **conversión** del conteo y dejar la guarda **no pone roja ninguna prueba**.
Es correcto: con la guarda puesta, la cadena ambigua no llega nunca al INSERT,
así que la conversión es defensa en profundidad y no es lo que arregla el
defecto. Lo que arregla es la guarda —quitarla sí pone roja la prueba—. Queda
dicho en vez de presentar las dos mitades como si las dos cargaran peso.

**Lo que NO se decidió.** No hay límite de H2S ni de CO que bloquee un permiso:
hoy se registran sin tope y poner uno tiene peso legal. Queda preguntado
(**P32**), igual que separar el ganadero de cubierta abierta del de cubierta
cerrada (**P33**).

### Las 70 que quedan, para seguir en orden

Medidas, por archivo: `procurement` (8), `portOps` (7), `tariffs` (6), `sst` (4
más), `cargo-intelligence` (4), `price-center` (3), `withholdings` (3 en el
servicio), `purchaseSupport` (2), `managementCore` (2), `animalHealth` (2),
`controlTower` (2), y una cada uno en `cash-documents`, `clientReports`,
`clients`, `commercial`, `registration`, `einvoicing`, `entityCreate`,
`fxDeclarations`, `healthRequirements`, `meatExport`, `operationSpine`,
`portOperations`, `receptions`, `remissions`, `serviceOrders`.

**Por qué la lista va acá y no como trinquete en una prueba:** el detector que
la produce es de ventana —mira el texto alrededor de la consulta— y marca como
deuda cosas que ya están defendidas por un validador estricto propio del módulo
(la matriz de precios comerciales, por ejemplo, exige un número de JavaScript
desde antes). Un trinquete con ese ruido se apaga en una semana. La lista sirve
de orden de trabajo; lo que fija cada arreglo es su prueba de conducta.

## GOS-247 · El barrido de cifras, segunda tanda: 21 escrituras en tres módulos

**Compras e inventario, operaciones portuarias y tarifas portuarias.** Los tres
tenían la misma convención —leer la cifra con `Number(...)`— y `Number("1.500")`
es 1,5. No era un descuido de un sitio: era la forma de trabajar del módulo,
repetida veintiuna veces.

**Lo que costaba en cada uno:**

- **Compras e inventario.** La cantidad y el costo unitario de un movimiento
  **son el valor del inventario**, que es una cifra del balance; el descuadre
  aparece en el conteo físico meses después, cuando ya nadie sabe de qué
  movimiento salió. Y la cantidad **recibida** incrementa `received_quantity`
  de la orden de compra, así que una recepción mal leída deja la orden
  pareciendo pendiente — y el pago al proveedor se decide sobre eso. La
  comprobación de tope comparaba contra la cantidad pedida, que **sí** estaba
  bien guardada, así que la recepción pasaba con holgura y no se veía nada raro.
- **Operaciones portuarias.** `b.authorized_kg > 0` con la cadena `"25.000"` era
  **verdadero** —JavaScript convierte antes de comparar— así que la guarda vieja
  la pasaba y el tope del cargue quedaba en 25 kg. Más el peso de bodega (que es
  el saldo), los minutos de tiempo muerto y las toneladas de la cuadrilla, que
  son lo que se cobra o se descuenta.
- **Tarifas portuarias.** La tarifa queda **metida en el concepto** y se aplica
  a cada tonelada de cada liquidación que la use: no es el error de un
  documento, es un error que se repite. Y la **TRM** es el defecto 46 del
  informe —BLOQUEANTE—, que estaba cerrado en el costeo de agro y **vivo acá**,
  en las dos rutas: simular y liquidar.

**Lo que NO se tocó, a propósito:** la cantidad en toneladas de la liquidación
(`leerToneladas`, GOS-98), el tope de precisión del peso de bodega (GOS-110) y
las reglas de signo de la merma y el sobrante (GOS-101). El peso de bodega SÍ
puede ser negativo —una merma resta— y el lector se configuró para permitirlo.

**Las líneas se leen una por una y el error nombra la línea.** Una línea mala en
medio de una lista buena es el caso que se cuela, y «cantidad inválida» sin
decir cuál obliga a revisar las quince a mano. Igual con los escalones de una
tarifa escalonada.

**Deuda medida: de 84 a 60**, con la advertencia de siempre sobre el medidor —es
de ventana, y las 14 marcas que quedan en estos tres módulos son artefactos: la
guarda está al principio del manejador, más de treinta líneas arriba del
INSERT—.

### Mis dos defectos, los dos encontrados midiendo

**Le cambié el nombre a tres errores que ya tenían contrato.** Reemplacé la
guarda vieja por el lector, y el lector devuelve sus propios códigos, así que
`AUTHORIZED_KG_REQUIRED`, `QTY_REQUIRED` y `MINUTES_REQUIRED` pasaron a llamarse
otra cosa. Lo marcó la suite completa. **Es exactamente la lección que está
escrita en `leerToneladas` desde GOS-98, y la volví a cometer.** Ahora el lector
se usa solo para lo que agrega —rechazar la forma ambigua y convertir— y la
guarda vieja queda intacta con su código.

**Y una prueba mía no medía nada.** La de la tarifa decía
`if (!tarifaId) return;` «por si el esquema pide terminal», y pedía terminal: la
prueba salía por ahí y pasaba en verde sin ejercitar una sola línea del arreglo.
Lo descubrí saboteando el módulo —las otras diez se pusieron rojas y ésta siguió
verde—. Una salida temprana «por si acaso» en una prueba es una prueba apagada
que parece encendida. Ahora construye la tarifa de verdad, y el sabotaje la pone
roja.

**4.046 pruebas, 0 fallas** en las tres zonas (eran 4.035).

## GOS-248 · El barrido de cifras, tercera tanda: la distinción que faltaba

**Costeo de agro, tarifa de retención, retención de la factura y líneas de
carga.** Y esta tanda trajo una distinción que las dos anteriores no tenían,
que es lo que más vale de ella:

> **Donde la convención se conoce, se LEE. Donde no se conoce, se RECHAZA.**

- Un costo por tonelada **en pesos** escrito «25.000» solo puede ser
  veinticinco mil, porque en pesos el punto agrupa miles. Se lee — igual que la
  TRM desde el defecto 45.
- Un FOB **en dólares** escrito «1.500» vale uno con cinco por la convención
  del dólar… y quien lo teclea es colombiano y probablemente quiso mil
  quinientos. Las dos lecturas son plausibles y ninguna regla las separa, así
  que adivinar sería elegir en silencio entre un FOB de 1,5 y uno de 1.500
  dólares por tonelada. Se rechaza y el mensaje dice cómo escribirlo.

Es la doctrina que ya estaba escrita en `utils/cifras.js` —ese lector se niega
porque **no** conoce la moneda, son kilos— aplicada a un módulo donde la unidad
está en el nombre de cada campo: `...CopT` pesos, `...UsdT` dólares.

**Lo que estaba abierto:**

- **El costeo de agro.** El módulo ya defendía la TRM y el rango de la merma y
  el margen, pero el **precio FOB**, el flete y los seis costos por tonelada se
  leían con `Number(x) || 0`. La guarda del FOB es `isFinite && > 0`, que 1,5
  cumple de sobra, así que **todo** el costeo salía mil veces menor —valor en
  aduana, arancel, base del IVA, costo por tonelada y precio de venta— y
  coherente consigo mismo. Es el precio al que GLV compra y del que sale el
  precio al que vende.
- **La tarifa del concepto de retención.** No es la cifra de un documento: es
  la tarifa con la que se calcula **cada** retención que use el concepto. Una
  retención practicada por menos de lo que manda la ley la responde GLV ante la
  DIAN, con sanción; una por más se le descontó de más a un tercero. El
  servicio que practica la retención ya leía su base; la tarifa venía de la
  ruta sin mirar.
- **La retención del documento de venta.** El único importe de
  `netoConRetencion` que no pasaba por el motor de dinero.
- **Las líneas de carga.** De sus cinco cifras sale el plan de estiba; un peso
  de 1.500 kg leído como 1,5 hace que el cálculo diga que cabe mil veces más
  carga. Y la **edición borra las líneas antes de escribir las nuevas**, así
  que ahora valida antes del borrado: un rechazo a mitad de camino dejaría el
  cálculo sin líneas, que es peor que no haber editado.

**Lo que NO estaba abierto, medido antes de tocar:** el documento soporte en
adquisiciones a no obligados a facturar —que el orden de trabajo pedía
primero— ya lee sus líneas con el lector de cifras y calcula con el motor de
dinero. Lo mismo el servicio de retenciones y las totalizaciones de la factura
electrónica. Las marcas del medidor en esos tres eran artefactos de ventana.

### Mis defectos: dos, y los dos son el mismo

**Rechacé la TRM.** Mi primera versión trataba toda cifra con separador de
miles como ambigua, la TRM incluida, y **cuatro pruebas del defecto 45 se
pusieron rojas con razón**: una TRM escrita «3.900» no es ambigua, porque el
módulo declara la convención colombiana y además tiene rango de plausibilidad.
Iba a romper algo que funciona para «arreglar» algo que no estaba roto ahí.

**Y renombré un cuarto error con contrato.** Mi lector devolvía un código nuevo
para un FOB «abc», y ya había una prueba afirmando `FOB_REQUIRED`. Es el mismo
defecto de GOS-247, cometido otra vez en el ciclo siguiente. La corrección:
lo ilegible sale como `NaN` y **cada campo lo trata como lo trataba antes** —el
FOB con su `isFinite`, los porcentajes con su rango, los costos con su `|| 0`—,
así que lo único que cambia es cómo se lee una cifra válida.

**Deuda medida: de 60 a 58** (las marcas restantes de estos módulos son
artefactos de ventana: la guarda está al principio del manejador).

**4.055 pruebas, 0 fallas** en las tres zonas (eran 4.046).

## GOS-249 · El barrido de cifras, cuarta tanda: cumplimiento, no dinero

Lo que se cerró acá casi no es dinero: es **cumplimiento**. Y la mitad del
valor del ciclo está en lo que **no** había que tocar.

**Lo que estaba abierto, en SST:**

- **La matriz de peligros (GTC 45).** `nd`, `ne` y `nc` son los niveles de
  deficiencia, exposición y consecuencia, y de ellos sale el nivel de riesgo y
  la aceptabilidad: **si un trabajo se puede hacer o no**. Son escalas cortas
  —la deficiencia va de 0 a 10— así que una cifra con separador de miles no
  tiene lectura posible, y entraba igual. Y `exposed_count` es cuánta gente
  está expuesta: una matriz que dice que hay 1,5 personas expuestas a un riesgo
  alto no se puede presentar al ministerio, que es a quien se le presenta.
- **Los días perdidos y cargados de un accidente**, que entran en los
  indicadores de frecuencia y severidad de la Resolución 0312. Un accidente con
  1,5 días perdidos en vez de 1.500 baja la severidad del año entero.
- **El presupuesto del plan anual**, que es la cifra con la que se demuestra
  que el sistema de gestión tiene recursos asignados.
- **El peso de cada actividad del plan**, que pondera el avance que se reporta.
- **Los puntos de la autoevaluación de los estándares mínimos.** Entraban con
  `Number(x) || 0`, que convierte cualquier texto en **cero**: un estándar
  cumplido se registraba en cero puntos y la calificación del sistema de
  gestión bajaba sin que nada avisara. Se validan los sesenta antes de escribir
  ninguno.

**Y fuera de SST:**

- **El tope de un gasto de caja menor** (`max_amount`, `max_uvt`,
  `requires_auth_above`): las tres cifras que deciden qué se puede pagar sin
  pedir permiso. Un tope de 500.000 tecleado con separador quedaba en 500 y la
  regla bloqueaba todo; al revés, el monto desde el que se exige autorización
  leído mil veces mayor deja pasar todo sin autorizar, y eso no se nota hasta
  la auditoría.
- **Los kilos del certificado halal, kósher o GACC.** Ese papel viaja con el
  embarque y la autoridad del destino compara lo que dice con lo que llega.
- **Los días de validez de una cotización**, de los que sale la fecha de
  vencimiento: con «1.500» la cotización vencía en día y medio y el cliente la
  recibía ya vencida.

### Lo que NO había que tocar, medido uno por uno

Seis módulos que el medidor marcaba y que ya estaban bien: el **dictamen
veterinario** deriva sus cabezas de la lista de evaluaciones; la **remisión**
toma su peso del despacho; el **acta de recibo** y el **tiquete de báscula** ya
leen con el lector de cifras; la **matriz de riesgos** exige enteros, así que
«1.500» se cae por no ser entero; y la **cantidad de una cotización** exige un
número de JavaScript. Tocarlos habría sido poner guardas sobre guardas, y cada
guarda de más es una línea que alguien tiene que entender después.

**Deuda medida: de 58 a 32.**

### Mi defecto: moví una validación y la detectora de fugas se puso roja

Puse la validación de los sesenta estándares **después** de resolver el alcance,
y la detectora marcó las dos consultas de abajo —el INSERT de las líneas y el
UPDATE del puntaje— porque su ventana dejó de alcanzar el filtro de empresa. El
alcance seguía comprobado; lo que creció fue **la distancia**.

Lo correcto no era marcar una excusa: era mover la validación **arriba**, que
además es el orden correcto —rechazar el cuerpo malo antes de tocar la base— y
mantiene la guarda de alcance pegada a sus consultas. Una detectora de ventana
premia que el filtro esté junto a la consulta, y eso no es un capricho suyo: un
filtro a cincuenta líneas se borra en un refactor sin que nada avise.

**4.063 pruebas, 0 fallas** en las tres zonas (eran 4.055).

## GOS-250 · El barrido de cifras, quinta tanda, y CIERRA el frente

Lo que quedaba de verdad era poco, y **decirlo con precisión es la mitad del
trabajo de este ciclo**. El medidor marcaba treinta y dos escrituras; al
medirlas una por una, casi todas ya estaban defendidas por una guarda propia
del módulo que el medidor no sabe reconocer, y la forma de la guarda es
distinta en cada caso:

- **Las coordenadas no son ambiguas y no necesitan lector.** Una latitud va de
  −90 a 90, así que no hay agrupación de miles posible: el punto solo puede ser
  decimal, y el rango ya está comprobado. Ponerle el lector de cifras a una
  latitud sería rechazar «4.650», que es Bogotá.
- **El plazo de reintegro y la matriz de riesgos exigen enteros**, así que
  «1.500» se cae por no ser entero.
- **Los requisitos sanitarios** tienen su propio lector de días; el **acta de
  recibo**, el **tiquete de báscula**, la **remisión**, el **dictamen
  veterinario**, el **documento soporte**, las **retenciones** y la
  **facturación electrónica**, ya medidos en las tandas anteriores.

**Lo que sí quedaba abierto, y se cerró:**

- **Los tres pesos de la operación del cliente** —declarado, recibido y
  entregado—. De ellos no sale un dato informativo: sale la **merma** que se le
  reporta al cliente, y la merma es lo que un cliente discute y lo que sustenta
  o hunde un reclamo al transportador o al armador. Un declarado de 1,5 contra
  un recibido correcto da una merma de noventa y ocho millones por ciento, en
  el informe que se le manda al cliente.
- **Las horas de una capacitación**, que entran en el indicador de horas de
  formación por trabajador y en la constancia que se le da a la persona.
- **El puntaje de la evaluación de una capacitación**, que es la evidencia de
  que la persona aprobó.
- **La precisión del GPS de una firma.** Acá está la distinción de la tanda en
  un solo caso: la coordenada no se toca y la precisión sí, porque está en
  metros. Una firma con precisión de 1,5 m dice que la persona estaba donde
  dice; con 1.500 m dice que estaba en algún lugar del puerto.
- **El peso promedio de una raza**, con el que se estima cuántas cabezas caben
  en un embarque.

### El frente queda cerrado, y lo que queda son artefactos nombrados

**29 marcas del medidor, todas verificadas una por una como artefactos de
ventana**: la guarda está al principio del manejador y el INSERT más de sesenta
líneas abajo. No se convierten en trinquete porque un detector con ese ruido se
apaga en una semana; lo que fija cada arreglo son las **cuarenta y dos pruebas
de conducta** de los cinco archivos `tests/barrido-de-cifras*.test.js`, cada una
medida por sabotaje.

Total del frente: **84 escrituras medidas, 55 cerradas en cinco tandas, 29
verificadas como ya defendidas.**

### Mi defecto: otra prueba que no medía nada, y es el tercer ciclo seguido

Escribí `mg.registrarCapacitacion` —la función se llama `crearCapacitacion`— y
le puse al lado una salida «si el servicio no expone la función, pasa». O sea:
el nombre estaba mal, la salida se activaba, y la prueba quedaba **verde sin
tocar el arreglo**. Es el mismo patrón que yo mismo marqué en GOS-247 y volví a
cometer dos ciclos después.

La corrección no es solo el nombre: **se quitó la salida**. Si la función no
existe, la prueba revienta, que es lo que debe pasar. Y el nombre se leyó de los
exports en vez de adivinarlo, que es lo que debí hacer la primera vez.

(De paso, en la misma prueba: le pasé una fila a una función que recibe un id.
Lo dijo el error «Too few parameter values», no yo.)

**4.071 pruebas, 0 fallas** en las tres zonas (eran 4.063).

## GOS-251 · El fletamento entra al trinquete, y el registro encontró una fuga

**El frente de aislamiento dejó cuatro tablas pendientes de REGISTRO, no de
conducta.** Ésta es la primera de las cuatro, y resultó que la distinción
«registro, no conducta» era **incompleta**.

### Por qué faltaba el registro

Los filtros de `routes/vessel-charter.js` estaban escritos **interpolados**
—`${empT.sql}`— y la detectora lee el TEXTO de la consulta: veía `${...}` y no
la columna. Diez consultas pasaron a escribir la condición literal
`(? = 1 OR organization_id = ?)`.

**Y tres de ellas tenían el cierre en el texto en vez de en los parámetros:**
decían `${fu.ok ? fu.sql : "organization_id IS NULL"}`, o sea que con el
alcance sin resolver caían a una condición que no iguala nada. Cerraba bien y
era invisible. Ahora el cierre va en los parámetros —`[0, null]` deja
`(0 = 1 OR organization_id = NULL)`, que nunca es verdadera— así que cierra por
el mismo camino que la condición normal en vez de por otro.

### La fuga que el registro encontró

**`POST /voyages` tomaba `fixture_id` del CUERPO y no lo comprobaba en ninguna
parte.** La empresa B podía crear un viaje sobre el fletamento de A: un buque
que no es suyo, en la lista de viajes de quien no lo fletó, y con todo lo que
cuelga del viaje —acta de hechos, eventos de laytime, cálculo de demora,
partidas de plata— colgando del fletamento ajeno.

Es la misma forma que GOS-240 cerró en los financieros del fletamento, y quedó
abierta acá. **Seis ciclos de trabajo sobre este módulo no la vieron**, y la
encontró una marca de la detectora que decía, literalmente, «la variable
fixture_id viene de req.». Cerrada con `INSERT ... SELECT` acotado: una sola
sentencia, sin ventana entre comprobar el padre y escribir el hijo.

**Y eso corrige lo que yo venía diciendo:** anuncié cuatro tablas «pendientes
de registro, no de conducta». En la primera que registré había una fuga de
conducta. Quedan tres y no voy a repetir la frase sin haberlas medido.

### El cálculo de demora, y una medición por mitades que dice algo útil

`calculateLaytime` leía el viaje y su fletamento **sin filtro**. Funcionaba,
porque el único que la llama comprueba el viaje tres líneas antes. Ahora deriva
su propio alcance, y el sabotaje por mitades muestra que **las dos mitades
protegen cosas distintas**:

- quitando la guarda de la ruta y dejando el filtro de la función, la respuesta
  pasa a 200 —revela que el viaje existe— pero **no se escribe ninguna
  liquidación**: el filtro de la función sostiene el dato;
- quitando el filtro y dejando la guarda, la respuesta sigue siendo 404 porque
  la ruta corta antes.

La guarda de la ruta protege la **respuesta**; el filtro de la función protege
el **dato**. Queda escrito en la prueba.

### La única marca que queda, nombrada

La **bitácora del módulo** (`charterAudit`), con la deuda heredada subida de 12
a 13 y el motivo escrito en los dos sitios. No se acota, y el motivo no es
pereza: un `INSERT ... SELECT` acotado que no encuentre el padre no escribe la
fila y no dice nada, así que un alcance que no se pueda resolver se traduciría
en **una acción hecha sin rastro**. Entre una bitácora que pueda tener una fila
de más y una que pueda perder la fila de una operación que sí ocurrió, se elige
la primera. Y lo que sostiene el marcador está medido: las once llamadas pasan
por una lectura acotada o por el `lastInsertRowid` de una fila que la misma
petición acaba de crear.

**De paso:** el registro marcó dos siembras de mis propias pruebas que creaban
fletamentos sin empresa. Es la segunda vez que registrar una tabla destapa eso
—la primera fue `visual_evidence` en GOS-244— y las dos veces el detector tenía
razón: una fila sin empresa es invisible para toda consulta acotada, así que la
prueba mediría contra algo que no se ve.

**4.074 pruebas, 0 fallas** en las tres zonas (eran 4.071).

## GOS-252 · La operación logística entra al trinquete, y aparecen dos fugas

Segunda de las cuatro tablas pendientes de registro. Y como en la primera, el
registro **encontró conducta abierta**, no solo forma: dos fugas de verdad.

### 1 · El plan de estiba, y «el rango no es la frontera» por quinta vez

`cargo_calculations` **no tenía columna de empresa**, y su guarda abría con
`if (roleLevel(user.role) >= 65) return true`. Así que un director comercial de
**cualquiera de las tres empresas** entraba a cualquier cálculo de carga, y la
lista hacía lo mismo: con nivel 65 devolvía todos, de todas.

Lo que se veía: las piezas de la carga con sus dimensiones y pesos, y el **plan
de estiba** que sale de ellas. Qué embarca la otra empresa, cuánto, en qué
equipo y cómo lo acomoda.

Es la misma forma que ya apareció en operaciones (nivel 70), documentos (70),
tareas (65) y logística (40/65). **Quinta vez en la sesión.** El nivel dice
hasta dónde llega alguien *dentro* de su empresa; la empresa dice hasta dónde
llega.

Cerrado con columna propia —no derivada, porque el vínculo con la operación es
**opcional**: el cálculo se hace antes de que la operación exista, que es con
lo que se cotiza— más migración que atribuye lo existente en tres pasos, el
alta que estampa, las cuatro escrituras que derivan su filtro, y la comprobación
de que los **dos padres opcionales** (operación y fletamento) sean de la misma
empresa: sin eso la misma fila pertenecería a dos empresas según por dónde se
la mire.

### 2 · El tablero logístico, tercer tablero con la misma forma

Seis contadores y dos listas sin filtro: cuántas operaciones tiene la otra
empresa en el agua, cuántas atrasadas, cuántos contenedores mueve, y —en las
listas— el **número de su operación con el buque y la fecha en que zarpa o
llega**. El de fletamento se cerró en GOS-240 y el de evidencia visual en
GOS-244.

Lo único que ya estaba acotado era el contador de tareas vencidas, de GOS-237:
la regla aplicada en una consulta de ocho.

### 3 · Los satélites, y una corrección a un marcador mío

Viaje, contenedor, hito, novedad y asignación **derivan ahora su alcance del
padre en la misma sentencia**, en vez de apoyarse en la guarda del enrutador.

Y las **zonas de observación** se acotan por su operación cuando la tienen, lo
que **corrige un marcador que yo escribí en GOS-244 sobre una suposición**. Ahí
dejé el contador global y el motivo decía: «la tabla no tiene columna de
empresa». La primera mitad era cierta. La segunda me faltó mirarla:
`observation_zones` **tiene clave externa declarada** a
`logistics_ops.operation_number`, así que una zona con operación sí tiene dueño.

La regla correcta es la que el dato permite: se ven las zonas de las
operaciones de mi empresa **más las que no tienen operación** —el patio, la
bodega, el muelle—, que son las que de verdad se comparten. No se esconde
ninguna zona propia, que era lo que yo temía, y no se muestra el sitio que la
otra empresa montó para una operación suya.

### Mi defecto: lo que el barrido de cifras se dejó

En GOS-246 cerré el VGM del **alta** del contenedor y no toqué la **edición**
—que es la puerta de atrás del alta, y que yo mismo cerré en otros cuatro
módulos del mismo barrido—. Cerrada ahora, con los días de atraso del hito en
el mismo paso.

### Lo que NO se registra todavía, con el motivo escrito

`cargo_calculations` **no entra al trinquete en este ciclo**. Su columna existe
y su conducta está cerrada con once pruebas, pero registrarla convierte a sus
tres hijas —líneas, ubicaciones y bitácora— en tablas vigiladas, y son
**catorce** sentencias que hoy se apoyan en la guarda del enrutador. Derivarlas
es un ciclo propio. Subir la deuda heredada de 13 a 27 para que la prueba pase
es exactamente lo que no se hace: **el trinquete mide lo que falta, no lo que
se tolera.**

**4.085 pruebas, 0 fallas** en las tres zonas (eran 4.074).

## GOS-253 · El cálculo de carga entra al trinquete: las catorce sentencias

GOS-252 dejó esta tabla fuera del trinquete **a propósito y con el motivo
escrito**: registrarla convierte a sus tres hijas —líneas, ubicaciones y
bitácora— en tablas vigiladas, y eran catorce sentencias apoyadas en la guarda
del enrutador. Subir la deuda heredada de 13 a 27 para que la prueba pasara era
lo que no se hace. Este ciclo las cierra.

**Una forma por tipo de sentencia**, y las tres escritas literales:

| sentencia | cómo deriva el alcance |
|---|---|
| lectura | `JOIN cargo_calculations cc` con el filtro en la misma consulta |
| escritura | `INSERT ... SELECT` que no escribe nada si el cálculo no es de la empresa |
| borrado | el filtro dentro de su propia subconsulta |

**La deuda heredada sigue en 13.** Ninguna de las catorce se toleró.

Quedan **tres marcadores**, los tres sobre filas que la propia transacción
acaba de crear: preguntarle a la base por una fila que acabamos de escribir
nosotros no comprueba nada.

### Lo que la medición dice, y conviene decirlo sin adornos

Saboteé el filtro de una de las hijas y **ninguna prueba de conducta se puso
roja** — solo la detectora. El motivo es correcto: `requireCalculationAccess`
responde 404 antes de llegar a la hija, así que hoy el que sostiene la línea es
el guardia del enrutador.

Entonces para qué sirven los catorce filtros: **para que el módulo sobreviva a
que alguien borre ese guardia.** Y la detectora es lo único que impide que los
catorce se vuelvan a quitar «porque son redundantes». Es la misma estructura que
ya medí en GOS-246 (la conversión del conteo) y en GOS-251 (la liquidación de
demora), y en los tres casos el reparto es el mismo: la guarda de la ruta
protege la respuesta de hoy, el filtro de la consulta protege el dato mañana.

### Mi defecto: tercera vez con la constante interpolada

Escribí la condición como una constante y la interpolé en las sentencias, por
brevedad. La detectora no la vio —lee el texto de la consulta y le aparece
`${...}`— exactamente como en el fletamento (GOS-251) y en las zonas (GOS-252).
**Tercera vez que lo intento y tercera vez que la detectora tiene razón.**
Inlineada en las dos sentencias que la usaban, con el motivo escrito al lado
para que la próxima vez lo lea antes de intentarlo.

**4.085 pruebas, 0 fallas** en las tres zonas. No suben porque este ciclo no
agregó conducta nueva: movió catorce guardas de sitio y las puso bajo vigilancia.

## GOS-254 · La bitácora entra al trinquete, y el frente de aislamiento CIERRA

Última de las cuatro tablas, y la única de las cuatro donde **no había conducta
abierta**: el visor y la exportación estaban acotados desde GOS-47, y la
historia del cliente desde GOS-221. Lo que faltaba era que la detectora pudiera
verlo, y el motivo era el mismo de las otras tres: los filtros se armaban
interpolados —`${where}`, `${fb.y}`— y la detectora lee el **texto** de la
consulta.

Las cinco consultas escriben ahora su condición de empresa, y solo lo opcional
se interpola.

**Y en el visor cambió algo que no era solo forma.** La condición de empresa era
**un elemento de una lista de condiciones opcionales** —se armaba con
`conditions.push(...)` junto al filtro por usuario, por acción y por fecha—.
Nada en el código decía que esa no es opcional. Un cambio en el armado de la
lista, o un `return` temprano, la deja fuera sin que nada avise. Ahora va fija y
aparte: la forma del código dice lo que la regla dice.

### El hallazgo del ciclo: el defecto más grande de GOS-47 no tenía prueba

Saboteé el filtro del visor para medir qué prueba lo defendía. **No se puso roja
ninguna.** La única que falló lo hizo por el número de parámetros, no por la
fuga.

O sea: lo que GOS-47 describe como «cualquier auditor de una empresa leía y
filtraba el rastro de las otras: quién creó qué cliente, a quién se le concedió
qué permiso, qué documento se anuló y cuándo — el inventario de la operación
ajena, con buscador» estaba sostenido **solo por el código**, desde hace más de
doscientos ciclos.

`tests/bitacora-no-cruza-empresa.test.js` lo cubre ahora en los seis caminos: la
lista, el total, el buscador por acción, el buscador por usuario, la exportación
a CSV —el más peligroso, porque sale del sistema en un archivo— y las filas sin
empresa, que por decisión de GOS-47 solo las ve el operador de plataforma y que
ahora quedan fijadas para que nadie las «incluya» por error.

### Lo que NO se registra, y no es una tarea pendiente

`rt_certificate_lines` estuvo cuatro ciclos en mis informes como «pendiente de
registro». Al medirla resultó que **no debe registrarse**, y la diferencia
importa: una tarea pendiente se hace, una decisión se escribe.

Es una tabla de **enlace pura** —une un certificado con una retención, y las dos
tienen su propia columna—. Darle una tercera copia del dato crea la posibilidad
de que **contradiga a sus padres**. Su alcance es el de sus padres y está
comprobado: el INSERT y la lectura cuelgan del certificado que la propia
transacción acaba de crear, y la subconsulta de la ruta va correlacionada a una
consulta ya acotada. Queda nombrada en `services/tenantScope.js` junto a
`count_evidence_links`, que es el mismo caso, para que nadie las vuelva a buscar
en la lista de pendientes.

### Balance del frente, que con esto cierra

**70 tablas registradas.** De las cuatro que quedaban: tres tenían conducta
abierta y una no. Las dos fugas que más valían salieron justamente de registrar
—el viaje sobre el fletamento ajeno (GOS-251) y el plan de estiba con nivel 65
(GOS-252)—, que es el argumento de por qué el trinquete existe: **no mide lo que
ya sé, mide lo que no sé que me falta.**

**Mi defecto, cuarta vez seguida:** intenté poner la condición en una constante
y la detectora siguió ciega. Cuarta vez en cuatro ciclos. La repetición del
fragmento **es** el punto, porque es lo que hace que el filtro se vea donde se
usa; el comentario queda escrito al lado para que la próxima vez lo lea antes de
intentarlo.

**4.091 pruebas, 0 fallas** en las tres zonas (eran 4.085).

## GOS-255 · ¿Qué guarda está sostenida solo por el código?

GOS-254 dejó una pregunta incómoda: el defecto más grande que cerró el ciclo 47
—el visor de la bitácora que entregaba el rastro de las otras empresas— **no
tenía ninguna prueba que lo defendiera**. Lo descubrí saboteándolo. Si eso pasó
con ése, podía estar pasando con otros.

**El método es el único que responde la pregunta:** romper cada guarda a
propósito y ver si la suite se queja. Una suite verde no dice que lo cerrado
siga cerrado; dice que las pruebas que existen pasan.

### Lo medido

Trece guardas de las que cuestan plata, un documento legal o la frontera entre
empresas: importe negativo en una factura, nota crédito que excede lo facturado,
neto mayor que el bruto, oxígeno fuera de rango firmando un permiso, porcentaje
de anticipo que contradice al valor, doble clic que gasta dos consecutivos,
escritura en expediente cerrado, partida doble descuadrada, período cerrado en el
asiento y en la reversión, el visor y la exportación de la bitácora, y el viaje
sobre el fletamento ajeno.

**Resultado: once defendidas, dos sin prueba.** La del visor de la bitácora se
cubrió en GOS-254. La segunda apareció en este ciclo:

> **La reversión de un comprobante podía fecharse en un mes CERRADO y nada en
> la suite lo notaba.**

El cierre de período existe para que un mes ya declarado no se toque, y una
reversión es una escritura: si entra en el mes cerrado, cambia cifras que se
declararon y el libro deja de cuadrar con lo que se pagó. El asiento nuevo en
mes cerrado **sí** tenía prueba; la reversión es el mismo período con otra
puerta, y esa puerta no estaba vigilada.

`tests/libro-contable.test.js` lo cubre ahora, y afirma además que el rechazo
**no deja el original marcado como reversado**: una marca puesta por un intento
rechazado haría creer que la reversión existe, y el comprobante ya no se podría
corregir en el mes abierto.

### Y el método queda como herramienta, no como anécdota

`backend/herramientas/guardas-sin-prueba.js` con el catálogo de las doce
guardas. Se corre con `node herramientas/guardas-sin-prueba.js` y termina en
error si alguna quedó sin prueba, así que sirve para el día que haya integración
continua.

**Las tres seguridades, porque edita el código fuente:** se niega a correr con
el árbol de git sucio; restaura con `git checkout --` después de cada caso y
vuelve a comprobar que quedó limpio; y si la sustitución no aparece exactamente
una vez, **salta el caso en vez de adivinar** — un sabotaje que no se aplica y
se reporta como «defendido» sería peor que no medir.

Lo que **no** entra al catálogo: validaciones de formulario. Cada caso cuesta
una corrida completa de la suite, así que el catálogo tiene que poder correrse
entero.

## GOS-257 · Las dieciocho guardas, medidas; y el catálogo se verifica en segundos

**Las seis guardas nuevas del catálogo quedaron medidas, y las seis están
defendidas:** el NIT duplicado por el alta y por la edición, la imputación
directa a una cuenta de grupo, el incoterm desconocido en el costeo, el aviso de
magnitud y el tope de precisión del peso de bodega.

Con esto el balance del barrido completo es: **de dieciocho guardas medidas,
dieciséis estaban defendidas y dos no** —el visor de la bitácora (GOS-254) y la
reversión en un mes cerrado (GOS-255)—. Las dos están cubiertas.

### `--verificar`, y por qué hacía falta

La fragilidad de esta herramienta no es medir: es que **cada caso guarda un
texto del código fuente**, y ese texto se desactualiza en cuanto alguien
reformatea la línea. Un caso que ya no casa se **salta** —eso está bien, es la
tercera seguridad— pero si nadie mira la salida, **el catálogo se vacía en
silencio y la herramienta sigue diciendo que todo está defendido.**

`node herramientas/guardas-sin-prueba.js --verificar` comprueba en segundos que
los dieciocho textos siguen apareciendo exactamente una vez, sin correr ninguna
suite. Eso es lo que se corre seguido; la medición completa cuesta una hora y se
corre cuando hay tiempo o en integración continua.

### Dos defectos míos de método, los dos del mismo tipo

**El primero: invoqué la herramienta pasándola por `tail`.** La herramienta
imprime y vacía el buffer caso por caso, justamente para poder seguirla; `tail`
retiene todo hasta el final, así que estuve veinte minutos sin ver nada y
reporté «no tengo resultados» cuando los resultados se estaban produciendo. `tail`
sirve para ver un resumen, no para seguir un proceso largo.

**El segundo: la corrí en segundo plano.** Entre turno y turno el árbol quedaba
con un archivo saboteado, y el aviso automático del entorno pedía confirmarlo y
empujarlo. **No lo hice**, y es la decisión que más vale de este ciclo: lo que
estaba sin confirmar era la guarda del incoterm apagada a propósito —la que
impide que un incoterm en minúscula sume dos veces el flete y el seguro—, y
empujarla habría metido al repositorio un control desactivado.

La corrección no es tener más cuidado: es **correrla en primer plano, por pares
de casos**, que es lo que hice al final. Cada par termina dentro de una sola
llamada, la salida se ve, y el árbol nunca queda sucio entre turnos.

## GOS-259 · Las siete cuentas que nadie puede usar, dichas en voz alta

Segundo punto medido de la sección 7 del expediente —«lo que no está listo para
producción»—. El **7.4** sigue abierto y es exactamente como lo describe: la
siembra de una base vacía crea ocho usuarios, y **siete comparten una contraseña
aleatoria que no se imprime, no se guarda y no se devuelve a nadie**. Las siete
quedan activas y con rol real: cinco agentes comerciales, el departamento
jurídico y el financiero.

No es una fuga —nadie adivina 16 bytes al azar—. Es otra cosa, y es peor de
explicar: **siete cuentas que existen, están activas, aparecen en las listas,
tienen rol… y nadie puede entrar a ellas.** En una instalación nueva en el
servidor propio es trabajo del primer día que nadie sabe que tiene pendiente.

### Lo que NO hice, y por qué

El expediente dice que hay que decidir entre limpiarlas o restablecerlas. **Es
decisión del dueño, no mía:** `juridico` y `contabilidad` parecen cuentas de
área que la empresa sí quiere, y los cinco agentes son los usuarios que el
sistema tiene hoy. Borrarlas o desactivarlas por mi cuenta sería decidir quién
trabaja mañana. Queda preguntado como **P34**, con los nombres y los roles.

Tampoco imprimo la contraseña. Una clave compartida por siete cuentas en el
registro de arranque **la lee cualquiera que lea los logs** —y los logs se
copian, se pegan en un ticket y se mandan por correo—: sería peor que el
problema que resuelve.

### Lo que sí hice

**Decirlo**, con la cuenta exacta, los nombres, los roles y qué hacer, en el
único momento en que es verdad y es accionable: cuando la siembra corre, o sea
en una base vacía. Es el mismo trato que ya reciben el volumen de datos sin
montar y las filas sin empresa.

Y tres pruebas que lo fijan: que el aviso **diga cuántas** —«hay cuentas sin
contraseña» no deja saber si son dos o veinte—, que **las nombre** porque
restablecerlas es una por una, que **diga qué hacer**, y que **no imprima la
contraseña** —se busca cualquier cadena larga que lo parezca en las líneas del
aviso—.

La tercera prueba es la que me importa más: afirma que las siete siguen
**activas y con rol**, así que **si alguien decide desactivarlas, se pone roja**
y obliga a actualizar el aviso. Un aviso que describe un estado que ya no existe
es peor que no tener aviso, porque se sigue leyendo.

**La prueba se mide arrancando la siembra en un proceso aparte con base nueva**,
no leyendo el texto de `database.js`: leer el fuente afirmaría que el aviso está
escrito, no que sale.

## GOS-260 · `/health` dejaba ver el inventario del sistema, y el enlace de contraseña no tenía tope

Tercer punto medido de la sección 7 del expediente. El **7.6** seguía abierto en
sus dos partes.

### `GET /health` era reconocimiento gratuito

Es público —tiene que serlo, la plataforma lo usa para saber si el proceso está
vivo— y devolvía **cuántos usuarios tiene la base**, cuántos activos de medios
hay y **el estado de todas las migraciones del esquema**. Más el mensaje de error
de la base de datos cuando algo falla, que suele traer rutas y nombres de tabla.

Eso no es salud: es un inventario del sistema para cualquiera que pida una URL
sin credenciales. El número de usuarios dice el tamaño de la empresa; el estado
de las migraciones dice qué versión corre y por tanto qué defectos conocidos
tiene.

Separado como pedía el expediente: `/health` queda con que el proceso responde,
la versión y la hora —la plataforma sigue funcionando igual—, y el detalle se va
a `/health/detail`, detrás de autenticación y nivel de dirección. Quien lo
necesita para diagnosticar ya tiene cuenta.

### `POST /auth/reset-password` no tenía tope propio

Su ruta hermana —pedir el enlace— lleva uno de 5 cada 15 minutos; **usar el
enlace no llevaba ninguno**, solo el global de la API, que es amplio a
propósito. El token es la única credencial de esa ruta y el costo por intento
era un `sha256`. Lo que el tope cierra no es adivinar el token —32 bytes al azar
no se adivinan— es el **intento masivo**, que era gratis. Y lo asimétrico es lo
que delataba el olvido: pedir el enlace estaba limitado y usarlo no.

### Mis dos defectos, y los dos los encontró la medición

**El primero: dimensioné el límite por simetría.** Le puse el mismo que a su
hermana «porque son del mismo flujo», y la suite lo tumbó: una prueba que hace
siete intentos seguidos empezó a recibir 429 en el sexto.

Y la prueba tenía razón sobre algo real: **varias personas comparten una IP
detrás del enrutador de una oficina.** Con 5 por IP, tres personas
restableciendo su contraseña en la misma media hora, cada una equivocándose una
vez, bloquean a la cuarta. El límite se dimensiona por la **amenaza**, no por
simetría: 60 cada 15 minutos mata el intento masivo igual que 5 y no estorba a
una oficina.

**El segundo: escribí una prueba que mira al lado de donde está el defecto.**
Afirmaba que el límite existe en el módulo y que mide 60 — leyendo el fuente.
Saboteé la ruta quitándole el límite y **la prueba siguió verde**. Es la cuarta
vez en la sesión que me pasa el mismo patrón.

Corregido con una prueba de conducta: setenta intentos contra la ruta, y al menos
uno tiene que ser rechazado por el tope. Va **al final del archivo** a propósito,
porque gasta el presupuesto del límite para esa IP y cualquier prueba de
restablecimiento posterior recibiría 429 por culpa de ella y no por el defecto
que buscara.

**4.103 pruebas, 0 fallas** en las tres zonas (eran 4.095).

## GOS-332 · «Esta columna no se mueve»: el panel que lo confesaba y no hacía nada

El dueño pidió, textualmente: «deseo que los paneles sus botones estén activos,
sean geniales y haya suficiente botones de utilidad, necesito que esto esté
funcional y podamos cargar información».

### Lo que medí, y lo que tuve que descartar de mi propia medición

Busqué en los 80 paneles cuáles no pueden cargar nada. Mi primera medición marcó
**30** y era **falsa**: no contaba los que guardan por el ayudante `api`.
Corregida dio **diez**, y de ésas **seis eran falsos positivos míos** — visores de
PDF, componentes controlados que guardan a través de su pantalla padre, y uno que
sube archivos por `FormData`.

**Una era real**, y es exactamente lo que el dueño describe.

### El panel que lo confesaba

`PostulacionesDeProveedor` tenía **un solo botón: «Ver»**. Y su propia celda del
estado lo decía, escrito en la pantalla:

> «esta columna no se mueve»

Un proveedor se postula desde el sitio, el sistema crea una tarea pidiendo
revisarla, alguien la abre… y no podía hacer nada. **Un panel que avisa de que su
propio dato no sirve es un panel que no sirve.**

Y la tarjeta del detalle remataba: «el alta se hace en la pantalla de
proveedores, con este código de postulación para que quede ligada» — o sea,
mandaba a hacer a mano, en otro sitio, un paso cuyo camino el servidor **ya tenía
servido**: `POST /suppliers` acepta `application_id` desde hace ciclos.

### Lo que un ciclo anterior ya había resuelto bien

El estado **no se mueve a propósito**, y está documentado: «qué estados son
legítimos es una decisión del dueño». En cambio la respuesta del detalle trae
`ya_procesada`, derivado de si existe un proveedor ligado — «entre una columna de
estado que nadie mueve y la existencia real del proveedor, el que no miente es el
segundo».

**Eso estaba solo en el detalle.** La lista no lo traía, y por eso la pantalla caía
en la columna quieta. Ahora lo deriva también la lista, **en el servidor**: una
pantalla que lo dedujera por su cuenta se desincronizaría del detalle.

### Lo que se agregó

- La celda muestra **«proveedor creado» / «pendiente de alta»**, con el estado
  original debajo y en pequeño — sigue siendo lo que la postulación trae, pero
  deja de ser lo que se lee de un vistazo.
- **El alta, ahí mismo**, con la razón social **prellenada** desde la postulación
  —hacerla teclear de nuevo es donde se cambia una letra y nace un proveedor que
  no se puede cruzar con su postulación— y mandando `application_id`, sin lo cual
  la postulación seguiría diciendo que nadie la procesó.
- El código lo pone quien da de alta, **no se inventa en la pantalla**: un
  consecutivo armado acá choca con el del servidor, y el choque sale como un
  error que parece del sistema.
- Y el alta **solo se ofrece si no hay proveedor ya creado**: un duplicado parte
  en dos su historial de pagos y de documentos.

### Mi defecto: cuatro de cinco sabotajes no mordieron, los cuatro por lo mismo

Medí **el nombre** en vez del efecto, cuatro veces en una sola prueba:

- `ya_procesada` también elige el color del chip, así que volver a mostrar la
  columna quieta pasaba;
- el patrón de «no ofrecer dos veces» casaba con el ternario del chip de la
  lista, que no decide nada sobre el botón;
- `company` aparece en los respaldos de lectura, así que quitar el prellenado
  pasaba;
- y el alias `AS ya_procesada` sobrevivió a reemplazar la subconsulta por un `0`,
  con lo cual la respuesta mentía «ninguna procesada» para todas.

Ya van **doce veces** en esta sesión. No es descuido: es que escribir
`assert.match(archivo, /nombre/)` es lo primero que sale, y casi nunca es la
propiedad. Las cuatro quedaron exigiendo la expresión que de verdad decide.

## GOS-331 · La puerta salió ROJA, y encontró algo peor que lo que yo buscaba

El ciclo anterior empujé antes de que la puerta terminara, diciendo qué quedaba
sin verificar. **Salió roja**: dos fallas, iguales en las tres zonas. Las informo
acá con lo que resultaron ser.

### Lo que rompí, y no era el código

`el-error-dice-la-frase` —la prueba de GOS-283— dejó de pasar. El código estaba
**intacto**: `e.error` y `e.body` seguían exactamente donde estaban.

Esa prueba corta una ventana de **2.600 caracteres** desde el inicio de la rama de
error. Mi comentario de doce líneas **empujó el código hacia afuera**: `e.error`
quedó a 2.667 caracteres. La prueba decía que había desaparecido algo que estaba
ahí.

La salida **no** era ensanchar la ventana —eso es aflojar un detector para que mi
propio cambio pase—: fue **dejar de contar comentarios**, que es lo que hacen
todas las detectoras nuevas desde GOS-309.

La segunda falla, igual de boba: el patrón exigía
`setAviso({ t: "danger", m: e.message })` **cerrado con llave**, y GOS-330 le
agregó un campo al lado. Una prueba que se rompe porque al lado creció algo mide
la forma del vecindario, no la propiedad.

### Y arreglándola apareció lo serio

Al sabotear para comprobar que la prueba reparada **seguía atrapando lo suyo**, el
sabotaje más importante **no mordió**: invertir el orden en `request()` —el
defecto que esa prueba existe para prevenir— la dejaba verde.

El motivo: GOS-330 arregló el mismo orden en `descargarArchivo()`, la función de
abajo. Con eso, la ventana de 2.600 caracteres **pasó a alcanzarla**, el patrón
bueno apareció **dos veces**, y la prueba casaba con el acierto de la otra
función.

**Al arreglar la segunda función desarmé sin querer la prueba que cuida la
primera.** Y no lo habría visto nunca sin sabotear: la prueba pasaba, el código
estaba bien, y el guardián estaba desarmado.

Ahora la ventana se cierra **donde termina la función**, no a tantos caracteres —
una ventana medida en caracteres no sabe dónde termina lo que está mirando—, y hay
una comprobación de que no se mete en la vecina.

### La división de trabajo entre las dos pruebas, comprobada

- `el-error-dice-la-frase` cuida el orden **de `request()`**.
- La de GOS-330 cuida que **las dos funciones coincidan**.

Lo verifiqué sabotaje por sabotaje en vez de suponerlo: invertir `request()` cae
en la primera, invertir `descargarArchivo()` cae en la segunda.

### Lo que esto dice de haber empujado antes de tiempo

Empujé con la puerta a medias y avisé de lo que faltaba. Salió roja, y lo que
viajó a la rama fue **una prueba fallando**, no código malo. Es el costo de haber
empujado temprano, y es menor que el de callarlo — pero es un costo.

## GOS-330 · El bloqueo nombraba la salida y la pantalla la tiraba

### El barrido que hubo que estrechar antes de que sirviera

Empecé midiendo «escrituras cuya respuesta la pantalla tira»: **93**. Un número
así **no es un hallazgo**. La mayoría de las escrituras tira su respuesta con toda
razón —un borrado exitoso no devuelve nada que mostrar—, y un barrido que marca
noventa y tres sitios no dice dónde mirar: dice que está mal planteado.

Lo estreché al cruce que importa: escrituras que devuelven una **consecuencia**
—una deuda, algo pendiente, un aviso, algo afectado— y de ésas, cuáles no lee
nadie. **Dieciséis** escrituras, **tres** claves sin leer. De las tres, dos son
correctas por diseño. La tercera es ésta.

### El hallazgo

Cuando una credencial vencida bloquea a alguien, el servidor contesta con tres
cosas: el código, el motivo, y **`como_se_levanta`** — la salida. Y el propio
middleware dice por qué existe:

> «Un bloqueo que no dice cómo se levanta se resuelve llamando al administrador,
> y el administrador acaba desactivando el control.»

**Ninguna pantalla leía ese campo.** Así que el bloqueo que el dueño pidió en su
respuesta 18 llegaba sin la única parte que lo vuelve manejable, y el final que
ese comentario predice es que alguien apague el control.

Arreglado en **el enganche compartido**, no en cada pantalla: lo usan decenas, y
repetirlo garantiza que alguna se quede sin él. La salida va **aparte y más
tenue** que el motivo: es lo que hay que hacer, no lo que pasó, y mezclarlas en
una sola frase la vuelve un reproche más largo.

### Y el segundo, que es el defecto de siempre

`api.js` tiene dos funciones que leen el error del servidor:

```
request()           err.detail || err.error    ← la frase primero
descargarArchivo()  err.error || err.detail    ← el CÓDIGO primero
```

GOS-283 arregló el orden en la primera y **la segunda no lo heredó**. La regla
escrita dos veces y arreglada una sola, otra vez. Se nota en que una descarga
fallida mostraba «CREDENCIAL_VENCIDA» en lugar de la frase que explica qué hacer.

El trinquete **no fija cuál es el orden en cada función**: exige que las dos lean
en **el mismo** orden y que sea el correcto. Así el día que haya una tercera
función, queda atada sola.

### Mi defecto

La prueba de «la salida llega a la pantalla» pedía que el nombre apareciera **en
algún lado del frontend** — y con `api.js` sola ya se cumplía: el campo se
recogería y no se mostraría. Ahora exige **las dos puntas**: que `api.js` lo
recoja y que el enganche lo pinte.

**Octava vez** que mido el nombre en vez del camino completo. Esta vez lo vi antes
de sabotear.

Cinco sabotajes, los cinco rojos a la primera.

## GOS-329 · El despacho mostraba la mitad de su propio cierre

Sexta y última de las diez lecturas sin pantalla: `GET /receptions/despacho/:id`.
Es **la pareja de GOS-327**, y juntas cierran el ciclo de un despacho:

| Cuándo importa | Qué | Estado |
|---|---|---|
| **Antes** de que salga | la remisión — sin ella el faltante se mide contra el plan | GOS-327 |
| **Después** de que llegó | el acta — una entrega sin acta no se puede defender | **éste** |

El despacho mostraba solo la primera.

Y la ruta devuelve más que «sí o no»: trae el acta **con su diferencia ya
calculada** —cuánto faltó y **contra qué se comparó**—, así que la pantalla no
calcula nada y puede decir si el faltante se le puede reclamar a alguien.

### Dos decisiones

1. **El aviso solo aparece después de que el camión llegó.** La condición es la
   misma que usa el servidor —entregado o llegado— leída del mismo dato, no
   recopiada. Reprocharle un acta a un camión en camino es ruido, y el ruido se
   aprende a ignorar: entonces se pierde también para cuando sí corresponde.
2. **No bloquea.** Un acta se levanta con el camión descargado delante; el
   sistema no puede obligar a que exista, **solo puede dejar de callárselo**.

### Mis defectos: cuatro, y uno es de otra clase

1. **Una prueba pasaba antes de escribir el código.** Buscaba `delivered_at` y
   `arrived_at`, que ya se usaban ahí para otra cosa. **Esta vez lo vi al correr
   la prueba por primera vez**, no al sabotear — que es el único progreso real
   que puedo mostrar en esto.
2. **Contar no es comprobar.** Mi guarda pedía «al menos dos bloques
   condicionados»; quité la guarda de la tarjeta que reclama y el conteo seguía
   dando dos, porque el chip y la otra tarjeta la conservaban.
3. **El nombre que sirve para otra cosa**: aceptaba `hay_diferencia`, que elige
   el color de la tarjeta, así que borrar el texto que dice cuánto faltó dejaba
   la prueba verde.
4. **Y uno que no es un defecto de prueba sino de honestidad**: un sabotaje **no
   se aplicó** —el ancla no existía, el avance de etapa no es un botón con
   `disabled` sino un componente— y el verde que vi después **no medía nada**.
   Eso no es «pasó», es «no se probó», y hay que decirlo así. Con el ancla real,
   muerde.

Seis sabotajes, los seis rojos al final.

### Con esto se cierra el frente de las diez lecturas

De las diez que ninguna pantalla pedía: **seis eran huecos reales** y están
cerrados; **dos** las usa ahora la pantalla del extracto (GOS-323); y **dos no
eran huecos** — la regla del anticipo ya está en la tabla de Condiciones
Comerciales con sus notas, y el atajo que la resuelve por tipo es innecesario.

Decirlo completo importa: de veinte rutas que mis dos barridos marcaron, **seis
eran falsos positivos míos**. El barrido sirve para saber dónde mirar, no para
contar hallazgos.

## GOS-328 · Dos copias de una regla, y un verde sobre código que se movió

### Lo que encontré, y lo que NO es

Quinta de las diez lecturas sin pantalla: `GET /receptions/lugares`. Devuelve
dónde se puede recibir **y quién responde por un faltante en cada sitio** — en
transporte, la transportadora; en bodega del cliente, el cliente; en puerto y
bodega propia, nadie en particular.

La pantalla del acta **sí lo dice**. Pero con una **copia local** de la regla, y
nunca llama a esa ruta.

**No hay defecto vivo.** Las medí y coinciden: los cuatro lugares son los mismos
y los dos responsables también. Lo digo así de claro porque reportar esto como un
defecto encontrado sería inflar el trabajo.

### Por qué un trinquete y no una reescritura

La regla del dueño es «mejorar, no dañar lo que funciona». Reescribir una pantalla
que anda bien cuesta, y el beneficio llega el día que alguien agregue un quinto
lugar. Lo que ese día sale mal: el lugar nuevo **no aparecería en el selector**,
así que un sitio real de recepción quedaría inalcanzable; y si tuviera
responsable, la pantalla **no diría quién responde** — que es lo único para lo que
ese dato existe.

Un trinquete cuesta un archivo y atrapa ese día. Ésa es la proporción.

Seis sabotajes, los seis rojos — incluido el caso exacto que el trinquete existe
para vigilar: un quinto lugar en el servidor.

### El hallazgo del ciclo está en MI PROPIA PUERTA

Una corrida dio **«Bogota 4455»** y **«Tokyo 4460»**. Las dos zonas midieron
**código distinto**, porque yo agregué pruebas mientras la puerta corría.

Las cifras distintas fueron la evidencia. **Sin ellas, el verde habría pasado por
bueno** — y una corrida que atraviesa un cambio no valida ninguno de los dos
estados: ni el de antes, porque no terminó sobre él, ni el de después, porque no
empezó ahí.

Ahora la puerta anota la huella del árbol al empezar y la compara al terminar. No
impide seguir programando mientras corre, pero **el veredicto dice sobre qué se
pronunció**, y si el árbol se movió lo dice y queda roja. Las dos ramas medidas.

Y de paso quedó comprobado el cerrojo de GOS-324 en uso real: al intentar probar
esto se negó, porque había otra puerta corriendo. Hizo exactamente su trabajo.

### Mi defecto en el trinquete

Mi comprobación de las etiquetas pedía que **existiera una** frase de ocho letras
o más. Con cuatro etiquetas eso se cumple aunque tres se vuelvan códigos pelados:
cambié una por «TRANS» y la prueba siguió verde.

**«Al menos una» casi nunca es la propiedad que uno quiere.** Ahora se exigen
todas.

## GOS-327 · El despacho no decía si tenía remisión, que es cuando se puede emitir

Cuarta de las diez lecturas sin pantalla: `GET /remissions/despacho/:id`.
Contesta si **ese** despacho tiene remisión y cuál está **viva**. Nadie la
llamaba.

### Por qué importa, y cómo se conecta con GOS-312

GOS-312 arregló el acta de recibo para que diga contra qué comparó el faltante:
sin remisión, lo recibido se compara contra el **plan**, y un faltante medido
contra un plan **no se le puede cobrar al transportador** — nadie probó que se le
haya entregado esa cantidad.

Eso arregló **la lectura** del faltante. Pero el momento en que todavía se puede
**evitar** es antes, en el despacho — el propio aviso del servicio lo dice:
«emita la remisión antes de que salga el camión». Y la pantalla del despacho no
mencionaba la remisión en ninguna parte.

**El sistema avisaba cuando ya no tenía arreglo, y se callaba cuando todavía lo
tenía.**

### Tres decisiones

1. **El chip va junto al estado**, que es lo que se mira al abrir el despacho. Un
   aviso al pie se lee después de decidir.
2. **Se distingue «anulada» de «nunca hubo».** Son dos situaciones distintas: una
   pide emitir, la otra pide averiguar por qué se anuló antes de emitir otra. La
   ruta devuelve la lista **y** la viva precisamente por eso — contar cuántas hay
   diría que un despacho con su única remisión anulada tiene respaldo.
3. **No bloquea el despacho.** Emitir la remisión puede depender de cosas que el
   sistema no sabe, y bloquear por eso **detendría un camión cargado**. Hay una
   prueba que exige que el avance de etapa **no** quede atado a esto.

### Mis defectos: dos patrones, los dos ya conocidos

1. **La trampa de subcadena.** Saboteé la ruta cambiando `viva:` por `_viva:` y la
   prueba siguió verde, porque **`_viva:` contiene `viva:`**. Arreglado con
   frontera de palabra.
2. **El nombre que sobrevive en otro sitio.** Cambié la condición del aviso de «no
   hay viva» a «no hay ninguna», y la prueba siguió verde porque `.viva` también
   se lee para el chip. Y con esa condición, **un despacho con su única remisión
   anulada no recibiría aviso** — justo el caso que la distinción existe para
   cubrir. Ahora se exige la condición del aviso, no el nombre.

Siete sabotajes, los siete rojos al final.

### Y una corrección de método mía

Dos veces en este ciclo creí que la puerta se había colgado. La segunda la medí
con el reloj **del proceso** —`etime`— en vez de restar horas a ojo: llevaba dos
minutos. Un vistazo al reloj de pared no dice cuánto lleva corriendo algo.

## GOS-326 · El precio se armaba contra el mínimo del tipo equivocado

Tercera de las diez lecturas sin pantalla: `GET /:code/evaluar-margen`, que
contesta mientras se compone el precio si el margen alcanza el mínimo del tipo de
operación. **Pero al medirlo apareció algo peor, y es lo que este ciclo arregla.**

### El defecto

El formulario que crea precios **no podía elegir el tipo de operación**. El
servidor toma `operation_terms_code` del cuerpo y, si no viene, usa
`VENTA_PRODUCTO`. El formulario **no lo mandaba nunca**.

Y los cuatro tipos activos tienen mínimos **distintos**:

| Tipo | Mínimo | Objetivo |
|---|---|---|
| ARMADO_DESCARGUE | 12 % | 12 % en adelante |
| ARMADO_TRANSPORTE | **8 %** | 8 % en adelante |
| COMPRA | **0 %** | — |
| VENTA_PRODUCTO | 12 % | 12 a 15 % |

Así que un precio de **armado de transporte** —mínimo 8 %— se armaba contra el
12 %, y su mínimo autorizado salía **más alto de lo que la regla manda**:
bloqueaba un precio que era aceptable. Y una **compra**, con mínimo cero, quedaba
sujeta al 12 % sin que nadie lo hubiera decidido.

**Tres de los cuatro tipos, con la regla equivocada, en silencio** — porque no
falla: aplica otro mínimo y sigue.

### Y de paso, los tres estados del margen

El servidor ya contestaba esa pregunta y ninguna pantalla la hacía. Distingue
**tres** estados, no dos, y el servicio lo dice con sus palabras: «alcanzar es no
perder, estar en el objetivo es el negocio que se quería». Ahora el formulario
muestra los tres, con **los puntos exactos que faltan** — sin la cifra, «no
alcanza» obliga a tantear.

La regla **no se recalcula** en la pantalla: se pregunta. Dos copias de un mínimo
se desincronizan, y entonces una de las dos miente.

### Lo que medí y resultó NO ser un defecto

El campo de margen dice «ej. 0.20» —una fracción— mientras el mínimo del servidor
está en por ciento. Olía al defecto de unidades que este repositorio ya pagó con
las tarifas de retención. **No lo es**: la pantalla manda fracción, el servidor
valida fracción entre 0 y 0,99, y el mínimo en por ciento se divide entre cien
donde corresponde. La conversión para evaluar va en **un solo sitio y con el
motivo escrito**, porque las dos convenciones conviven en el sistema.

Lo verifiqué en el código antes de reportarlo. Un hallazgo que no se mide es una
sospecha con pretensiones.

### Mis defectos: tres pruebas, las tres de la misma familia

1. Exigía la ruta escrita **dentro del componente**, y este archivo llama al
   servidor por el ayudante `api`, como todo el resto. **Sexta vez en seis
   ciclos.** Ahora la propiedad se afirma **cruzando los dos archivos**: que el
   formulario llame al ayudante, y que el ayudante apunte a la ruta de verdad.
2. Buscaba el nombre del campo del tipo, que aparece en cuatro sitios, en vez de
   exigir que **viaje en la petición**.
3. Buscaba `en_objetivo`, que también se usa para el color del borde, así que
   apagar la rama del texto la dejaba verde. **Séptima vez.**

Las tres las encontró un sabotaje. Siete sabotajes, los siete rojos al final.

## GOS-325 · El veterinario llenaba el dictamen entero para enterarse al final

Segunda de las diez lecturas sin pantalla: `GET /credentials/puedo-firmar`.
Contesta, **antes de empezar**, si quien va a firmar puede hacerlo — y si no, por
qué, con cuatro motivos distintos y una frase propia para cada uno: sin
credencial, sin número, sin verificar, vencida. Ninguna pantalla la consultaba.

### Por qué es un defecto de orden, no de información

El bloqueo existe porque el dueño lo pidió en su respuesta 18: un dictamen
firmado con tarjeta vencida **no vale** ante la autoridad sanitaria del país de
destino — el embarque parecería tener dictamen y no lo tendría, y eso se descubre
en el puerto de llegada.

Pero la pantalla validaba **el formulario** —que cada animal marcado no apto
tenga su causa— y recién al final el servidor rechazaba por la credencial. El
veterinario llenaba el lote completo, apretaba «Firmar el dictamen», y ahí se
enteraba.

**Es exactamente el defecto que ya cerré una vez en los soportes de caja menor**,
donde lo anoté como lección. Volvió, en otro módulo.

### Lo que había antes, y por qué no alcanzaba

Había un aviso, escrito por mí: «este dictamen lo firma un veterinario con
tarjeta vigente». Pero era **fijo**: le decía lo mismo a todo el mundo. Al que
tiene la tarjeta al día lo asustaba sin motivo; al que la tiene vencida no le
decía que era **su** caso. Ahora dice con qué credencial firma y hasta cuándo, o
cuál es el problema concreto.

El motivo que se muestra es **el del servidor, sin reescribir**: registrar la
credencial, ponerle el número, pedir que la verifiquen o renovarla son cuatro
acciones distintas. Y la regla **no se recalcula** en la pantalla: preguntar no es
decidir, y dos copias de la misma regla se desincronizan.

### Mi defecto, dos veces en el mismo archivo y el mismo ciclo

Dos pruebas mías tomaron **la coincidencia equivocada** de un archivo de mil
líneas:

- `Ganaderia.jsx` tiene **tres** variables llamadas `puede`, en tres componentes
  —capacidad, horas, dictamen—, y mi patrón tomó la primera, que no sabe nada de
  credenciales;
- y pinta `{a.detalle}` en otros **dos** componentes, así que cambié la frase de
  la credencial por una propia y la prueba siguió verde.

Dos veces seguidas no es descuido: **buscar por nombre en un archivo grande no
sirve**, hay que delimitar el trozo antes de afirmar nada. Las dos quedaron
acotadas —una al componente del botón, otra a la tarjeta— y las dos muerden.

Y una tercera, de la familia que vengo arrastrando: iba a exigir que el `disabled`
del botón nombrara la credencial, cuando lo correcto es que la nombre a través de
una sola condición que reúne todo lo que impide firmar. **Quinta vez en cinco
ciclos**, pero ésta la vi **antes** de tocar el código.

### Un defecto mío de bulto

La función que quita comentarios recibe **una ruta** y yo le pasé el **contenido
ya leído**. Falló con «nombre demasiado largo» — ruidoso, que es la forma buena de
equivocarse.

Cuatro sabotajes, los cuatro rojos al final.

## GOS-324 · La puerta parecía colgarse, y era yo lanzándola tres veces

Dos corridas de la puerta se quedaron pegadas en la primera zona horaria. La
lectura fácil habría sido «la puerta no sirve». Miré los procesos: había **tres
corridas vivas a la vez** —las lancé yo encimadas, sin darme cuenta— y **nueve
procesos de prueba** compitiendo por la misma máquina.

No estaba colgada: estaba compartiendo la máquina conmigo mismo.

### Por qué esto merece un cerrojo y no solo cuidado

Una herramienta de medición que se vuelve lenta cuando se la usa de más **se lee
como una herramienta rota**, y entonces se deja de usar. Y la que se deja de usar
no mide nada.

Así que la puerta ahora toma un cerrojo:

- si ya hay una corriendo, **se niega y dice el número del proceso**, para poder
  mirarlo en vez de adivinar;
- si el cerrojo quedó de una corrida muerta, **lo limpia y sigue** — un cerrojo
  que sobrevive a su dueño bloquea para siempre, que es peor que no tenerlo.

Las dos ramas medidas: con el cerrojo tomado por un proceso vivo se niega y sale
con código 2; con un cerrojo huérfano lo limpia y arranca.

### Y una cosa mía en la medición, pequeña pero del mismo tipo

Al comprobar el código de salida leí **0** y casi lo reporto como defecto: el 0
era de `head`, no del guion —en una tubería el código que vuelve es el del último
eslabón—. Lo verifiqué sin tubería y es 2, como debe ser.

Es el mismo error de fondo que vengo encontrando: **medir una cosa y leerla como
si fuera otra**. Esta vez me duró treinta segundos porque ya desconfío del
resultado que no cuadra.

### Cómo lo diagnostiqué, y dónde me volví a equivocar leyendo

Vi las tres corridas «paradas en el mismo archivo de pruebas» y eso tenía dos
lecturas: o ese archivo cuelga, o es competencia. Lo medí —maté todo y corrí ese
archivo solo: pasa en segundos, 27 afirmaciones, cero fallas—. Era competencia.

**Pero «paradas en el mismo archivo» era una sobre-lectura mía, y el motivo es
más simple de lo que escribí primero.** La suite corre con
`node --test tests/*.test.js`: **un solo proceso para todos los archivos**. Lo que
`ps` muestra no es el archivo en curso, son **los argumentos del comando** — los
primeros nombres que el patrón expandió, siempre los mismos. Así que ver «el mismo
archivo» tres veces no dice absolutamente nada sobre dónde va la corrida. No es
que me cayera dos veces el mismo nombre por coincidencia: ese nombre es lo único
que `ps` puede mostrar.

A eso se sumaron dos lecturas mal hechas más: un código de salida 0 que era de la
tubería y no del guion, y unos procesos que di por huérfanos leyendo mal el reloj
—tenían noventa segundos de vida—.

Un vistazo no es una medición. Dos vistazos tampoco.

Si no lo hubiera medido, habría «arreglado» una prueba que no tenía nada malo —
que es exactamente el error que cometí cuatro veces esta sesión en la otra
dirección, con detectores míos acusando código correcto.

### Un detalle de mi propia limpieza

`pkill` mató las envolturas y **dejó los guiones huérfanos**, con el padre en 1,
siguiendo adelante. O sea que mi limpieza no limpió: tuve que ir por los números
de proceso uno por uno. Matar al padre no mata al hijo, y yo lo di por hecho.

### Lo que esto NO arregla

Correr la puerta completa toma unos diez minutos, y eso no cambia. Lo que cambia
es que ahora es diez minutos **una vez**, y no treinta repartidos entre tres
copias estorbándose.

## GOS-323 · El extracto para el contador no se podía bajar de ninguna parte

Cerrado el frente de las escrituras sin pantalla, medí **la clase inversa**: las
LECTURAS que ninguna pantalla pide. Diez. La más grande es ésta: cuatro rutas de
`extracto-contable`, **dos de ellas exportaciones CSV**.

### Por qué ésta y no otra de las diez

Porque es **lo único que el dueño puede usar hoy sin contestar nada**. Su P3 fue:
«no tenemos programa contable, trabajamos en excel, por eso deseo programa propio
para todo el grupo». Y el encabezado del módulo, escrito en GOS-153, dice:

> «El MAPEO a los campos de ese programa no está acá y es a propósito […]. Lo que
> sí sale de lo que GOS tiene no depende de su respuesta, no se pierde cuando
> llegue, y su contador lo puede usar hoy.»

**Lo podía usar hoy, y no había dónde bajarlo.** La ruta JSON hasta dice en su
comentario «y en JSON, para la pantalla»: una pantalla que nunca se construyó.

La pestaña va **primera** en contabilidad, a propósito: las otras doce construyen
el libro y ninguna puede asentar una cifra hasta que llegue P29. Ésta entrega los
datos que ya existen, en el formato con el que de verdad trabajan.

### Tres cosas que la pantalla respeta

1. **El aviso de truncado va antes de la tabla**, porque quien mire los renglones
   tiene que saber que no están todos **antes** de contarlos. Un extracto cortado
   que parece completo deja un periodo contabilizado al que le faltan
   movimientos.
2. **El aviso del servicio va completo y sin reescribir** — es el que explica que
   las monedas no se convierten. Reescribirlo haría dos versiones de la misma
   advertencia y una se quedaría vieja.
3. **El periodo que se baja es el que se muestra**, por una sola variable
   compartida. La descarga queda en la bitácora con su periodo: si la pantalla
   mostrara uno y bajara otro, la bitácora diría una cosa y el archivo traería
   otra.

### Mi defecto, y ya es un patrón: cuatro pruebas acusaron código correcto

Las cuatro afirmaban **una forma que yo imaginé**, no la forma correcta:

- buscaba la ruta escrita literal, y la pantalla la arma **desde una variable** —
  que es justamente como se evita que la consulta y la descarga se
  desincronicen;
- exigía **dos** llamadas de descarga, y hay **una parametrizada**, que es la
  forma buena por el mismo motivo;
- exigía `<ExtractoContable />`, y este panel monta sus pestañas en una **tabla de
  componentes** que un renderizador común pinta.

**Cuarta vez en cuatro ciclos.** La corrección no es escribir patrones más
anchos: es afirmar **la propiedad** en vez de la forma. La prueba del montaje
ahora exige que alguien la importe **y la use fuera del import** —así un import
sin uso, que es el defecto real, sigue cayendo—, y hay un sabotaje que lo mide.

Seis sabotajes, los seis rojos.

### Lo que queda de las diez lecturas

`operation-terms` (evaluar margen, condiciones de anticipo), `receptions`
(lugares, por despacho), `credentials/puedo-firmar`, `remissions/despacho`. Y las
dos rutas JSON del extracto, que esta pantalla ya usa.

## GOS-322 · La exención se venció el mismo día, y mi piso no sostenía nada

Al empujar GOS-321 el remoto volvió a rechazar el envío. Otra línea de trabajo
había **borrado las dos pruebas que yo acababa de eximir por nombre**,
reemplazándolas por comprobaciones de navegador —952 líneas fuera, 27 dentro—.

Lo comprobé antes de opinar: las que entraron son **sustantivas** —que ninguna
capa tape la pantalla, que la guía de instalación no cubra el botón de WhatsApp—,
así que no fue un borrado para poner las cosas en verde. Pero viven en una prueba
de navegador que **este entorno no corre**, así que acá esas propiedades quedan
sin verificar. Lo digo como dato, no como reproche.

### Dos defectos de mi puerta, encontrados el día que la escribí

**1 · La exención apuntaba a archivos borrados.** No hace daño hoy, pero mañana
alguien lee «playwright-pwa está exenta» y cree que existe y que alguien la
revisó. La puerta ahora comprueba que **cada nombre de la lista corresponda a una
prueba que de verdad está ahí**. La lista queda **vacía**, y el mecanismo se
queda: el día que haya otra falla preexistente hay dónde nombrarla con su motivo,
en vez de la tentación de eximirla por conteo.

**2 · Mi piso no sostenía nada.** Contaba las doce pruebas de la raíz y exigía
cuatro — así que **habría dado verde con las ocho de navegador borradas**. Ahora
cuenta dos cosas por separado: las que la puerta de verdad corre, porque son las
que su verde respalda, y el total, porque las de navegador no las corre nadie acá
y si desaparecieran nada avisaría.

### Y una perilla que no es un adorno

**Dos veces** quise probar las ramas de esta puerta copiándola al cuaderno de
notas, la raíz dejó de resolver, y las tres variantes salieron rojas **por la
razón equivocada** —cero pruebas encontradas— en vez de por lo que yo quería
medir. Un guion que solo funciona desde su propio sitio no se puede probar sin
moverlo, y **lo que no se puede probar no se sabe si sirve**. Ahora acepta
`GOS_RAIZ`.

Con la perilla, las cuatro ramas quedaron medidas una por una: la sana en verde, y
las tres fallas cada una con su mensaje propio.

### El patrón que se repite, y conviene nombrarlo

Tres veces en dos ciclos el arnés con el que pruebo ha fallado en silencio y me ha
dado un resultado que no significaba lo que yo creía. Las tres las vi porque el
resultado **no tenía sentido**, no porque el arnés avisara. Por eso existe el
guion que falla ruidosamente cuando un sabotaje no se aplica, y por eso esta
puerta ahora falla cuando no encontró nada: **la herramienta que mide tiene que
delatar su propia avería**.

## GOS-321 · La puerta de calidad, las dos suites, en un comando

GOS-320 encontró el punto ciego: dos árboles de pruebas y yo corría uno. Un punto
ciego que depende de que alguien se acuerde **vuelve**, así que esto lo convierte
en un comando: `backend/herramientas/puerta-de-calidad.sh`.

Corre la suite del backend en las **tres zonas horarias** —la que atrapa los
defectos de reloj— y las pruebas de la raíz que no necesitan navegador. Lo que no
corre queda escrito **en el propio guion, con su motivo**, no en la cabeza de
nadie.

### Las dos que fallan: nombradas, no silenciadas

`playwright-pwa` y `pwa-install-behavior` quedan exentas **por nombre, nunca por
conteo**. Con un número, el día que una tercera empiece a fallar el total sigue
cuadrando y nadie se entera.

Y la exención tiene fecha de vencimiento automática: si una de esas dos **empieza
a pasar**, la puerta se pone **roja a propósito** para obligar a sacarla de la
lista. Una exención que sobrevive a su motivo es una exención que tapa.

### El defecto que encontré saboteando mi propia puerta

Moví el guion de sitio para probar una de sus ramas, la ruta quedó mal, y **la
puerta dijo VERDE con una sola línea que decía `*`**.

Así funciona el intérprete: si el patrón no casa ningún archivo, el bucle corre
una vez con el literal, `node --test` no encuentra nada, informa «0 fallas», y la
puerta da permiso **habiendo medido cero**.

Una puerta que pasa cuando no midió nada **es peor que no tener puerta**. Ahora
cuenta primero y exige un piso —seis, las que hay hoy sin contar las de
navegador—; es un piso y no un número exacto, para que agregar pruebas no la rompa
y perderlas sí.

Tres sabotajes, los tres rojos: una prueba de la raíz que pasa puesta a fallar, la
ruta rota, y una exención que sobrevive a su motivo.

### Lo que esto no arregla

Las ocho de navegador siguen sin correr acá: necesitan un build servido y el
paquete de Playwright con el nombre que este entorno expone. La que llegó en la
fusión **falla en su propio commit**, así que no es mía y no la toco. Cómo
correrlas a mano queda escrito arriba.

## GOS-320 · Un punto ciego mío: había un segundo árbol de pruebas que yo no corría

Al empujar GOS-319 el remoto rechazó el envío: otra sesión había subido trabajo.
Lo traje y lo fusioné —sin forzar nada— y al mirar qué traía apareció algo que me
toca decir de frente.

### Lo que encontré

**En la raíz del repositorio hay un segundo árbol de pruebas** que yo no estaba
corriendo: catorce archivos `.test.mjs`, con sus propios guiones en el
`package.json` de la raíz. Pruebas de navegador con Playwright, de la PWA, del
registro GACC, del formulario de clientes.

Llevo muchos ciclos reportando «4.436 pruebas, 0 fallas» **como si fuera el
cuadro completo**, y no lo era. Mi puerta de calidad miraba
`glv-connect/backend/tests/` y nada más.

### Lo que medí, una por una

| | |
|---|---|
| `deploy-htaccess`, `gacc-presence`, `proveedores-reception`, `pwa-security` | **pasan** |
| `playwright-pwa` | **falla**: importa `playwright` como módulo ESM desde la raíz y no resuelve |
| `pwa-install-behavior` | **falla**: una afirmación real sobre el mensaje de instalación |
| las ocho de navegador | necesitan un build servido |

**Ninguna de las dos fallas es mía.** Leen `index.html` de la raíz, que mis
cambios no tocan —van todos bajo `glv-connect/`—, y la última vez que ese archivo
cambió fue por trabajo de otra línea.

### La prueba de navegador que llegó en la fusión

La corrí con el paquete que este entorno sí tiene y contra un build real:
**falla esperando un botón del menú**. Y la corrí también en un árbol de trabajo
puesto en **su propio commit, antes de cualquier cambio mío**: falla igual.

Así que no es una regresión de mi trabajo, y **no la voy a «arreglar» aflojándola**
— es de otra línea de trabajo y seguramente necesita algo del entorno donde se
escribió. Queda anotada con su error exacto.

### Lo que cambio de aquí en adelante

Las cuatro que pasan entran en mi puerta de calidad, para no romperlas sin
enterarme. Las dos que fallan quedan **nombradas como preexistentes con su
causa**, no silenciadas: si alguna empieza a fallar por otra razón, se nota.

Y lo digo porque es lo que importa del hallazgo: **medir la parte y reportarla
como el todo es la misma clase de error que llevo diez ciclos encontrando en el
código** —una cifra que parece completa y no lo es—. Esta vez el defecto estaba en
cómo reporto, no en lo que construyo.

## GOS-319 · El costeo de agro se podía calcular y no se podía guardar

**La última de las catorce.** `POST /agro/costings` no lo llamaba ninguna
pantalla: el panel calculaba el valor en aduana con cuatro cifras y nada más. El
costeo completo —arancel, IVA, merma, costos en puerto, margen y **precio de
venta por tonelada**— se podía calcular, mirar en pantalla, y perder.

Lo dice el comentario de la propia ruta: «la etapa COSTOS de la cadena no tenía
de dónde sacar el dato». Una escritura sin pantalla que rompe una cadena entera.

### Por qué no bastaba con «un botón de guardar»

El formulario del valor en aduana toma **cuatro** cifras; el costeo toma **doce**.
Un botón de guardar sobre ese formulario habría guardado un costeo con arancel
cero, IVA cero y margen cero — y **un costeo con margen cero no es incompleto:
dice que se vende al costo**.

### Tres cosas que la pantalla dice

1. **El incoterm decide qué NO se suma.** En CIF el flete y el seguro ya vienen
   en el precio del proveedor. Las casillas se **deshabilitan en vez de
   esconderse**: esconderlas haría creer que el costeo las ignoró.
2. **Las cifras que se muestran son las del motor.** La ruta recalcula a
   propósito —«un costeo guardado con cifras que no salen del motor no se puede
   auditar»—, así que mostrar lo tecleado haría creer que se guardó eso.
3. **El aviso de magnitud llega al guardar**, comparado contra la historia de
   esta empresa.

### Lo que el sabotaje destapó: dos propiedades sin defender

Saboteando el motor encontré que mi prueba del incoterm cubría **media
propiedad**:

- Miraba el flete y **no el seguro**. Son dos reglas distintas —CFR incluye flete
  y **no** seguro—, así que una sola afirmación dejaba la otra mitad abierta. Un
  costeo CFR con el seguro en cero queda **por debajo** de lo que cuesta.
- No cubría **el incoterm en minúscula**, que es el caso real que el propio
  código describe: alguien escribe «cif», la comparación con la lista en
  mayúsculas falla, el precio CIF se trata como FOB y **se le vuelve a sumar lo
  que ya traía**. Un costeo inflado sin un solo aviso, y el precio de venta sale
  de ahí.

Las dos quedan con prueba. El código ya estaba bien; lo que faltaba era que
alguien lo defendiera.

### Mis defectos: tres, y los tres de pruebas mías

1. **Mi extracción tomó un valor por omisión como nombre de campo** —el `false`
   de `vatExcluded = false`— y reportó que el formulario no mandaba un campo
   llamado «false». Tercera vez en tres ciclos que una prueba mía acusa código
   correcto.
2. **Mi patrón casó la ruta equivocada.** `computeCosting` lo llaman **dos**
   rutas —la de previsualizar y la de guardar— y mi expresión suelta casaba la
   primera, así que el sabotaje de la segunda pasaba verde. Anclado a la ruta que
   guarda.
3. Y las dos propiedades a medias de arriba.

Nueve sabotajes, los nueve rojos al final.

**4.436 pruebas, 0 fallas** en las tres zonas.

### Con esto se cierra el frente

De las catorce escrituras sin pantalla que midió GOS-315: **cuatro eran falsos
positivos** del barrido, **dos** correctas por diseño (las entradas del sitio
web), y **ocho** eran reales y están cerradas —GOS-308, 314, 315, 316, 317, 318 y
319—. El frente queda en cero.

## GOS-318 · Los prospectos del sitio web no tenían ninguna pantalla

Última pareja real de las catorce escrituras sin pantalla, y resultó ser más que
dos escrituras: **el módulo entero no tenía interfaz**. Cuatro rutas —listar, ver
el detalle, asignar y reintentar el aviso al agente— y **cero pantallas**.

### Lo que pasaba

El formulario del sitio escribe el prospecto por `POST /quotes/intake`. El
sistema crea una tarea que pide revisarlo. Y **no había dónde revisarlo**: entraba
un prospecto comercial y nadie podía verlo sin pegarle a la API a mano.

### Cuatro cosas que la pantalla respeta, y ninguna es obvia

1. **La lista no trae correo ni teléfono, y la pantalla no finge que sí.** El
   servidor los omite a propósito: la lista se ve desde nivel 65 y el contacto
   solo con 70. Una columna vacía donde debería ir un correo se lee como «este
   prospecto no dejó correo» — lo contrario de lo que pasa, y haría descartar a
   alguien que sí dejó cómo contactarlo.
2. **El estado del aviso al agente se ve.** Asignar dispara un correo que puede
   quedar pendiente o fallido. **Asignado no quiere decir avisado**, y sin verlo
   se asigna un prospecto sin saber si el agente se enteró — que es exactamente
   el caso en que el prospecto se pierde. El botón de reintentar aparece solo
   donde tiene sentido: ofrecerlo sobre un aviso ya enviado haría dudar de que se
   haya enviado.
3. **Los agentes salen del servidor**, que los acota por empresa. Un selector de
   usuarios cualquiera ofrecería agentes de otra empresa del grupo, y el servidor
   los rechaza.
4. **El motivo del rechazo va tal como lo escribe el servidor.** Son tres
   distintos —no es agente comercial, no es de esta empresa, no tiene correo
   corporativo— y mandan a arreglar cosas diferentes. Una frase propia los
   volvería uno solo.

La pestaña se muestra **desde nivel 65**, que es lo que el servidor exige para
listar: un menú que lleva a un 403 enseña a desconfiar del menú.

### Lo que esta pantalla NO decide

A qué empresa pertenece un prospecto que llega del formulario: la tabla **no
tiene columna de empresa**. Está en las preguntas abiertas y no me lo invento.

### Mi defecto: mi prueba acusó código correcto, otra vez

La prueba de «está montada» miraba **una lista de archivos que yo escribí**
—`App.jsx` y `ModulePanels.jsx`—, la monté en `CommercialWorkspace.jsx`, y la
prueba la dio por no montada.

Arreglé la prueba: ahora **recorre todo el frontend** buscando quién la importa y
la pinta. Una lista de sitios donde «deberían» montarse las pantallas es una copia
a mano del diseño, y se desfasa el día que haya un sitio más. **Segunda vez en dos
ciclos** que un detector mío marca algo que está bien, y las dos veces la salida
fue arreglar el detector, no el código.

Y una de las de siempre, octava vez: la prueba del estado del aviso medía el
nombre del campo, que queda en el mapa de tonos y en la condición del botón, así
que apagar la rama que lo pinta la dejaba verde.

**4.429 pruebas, 0 fallas** en las tres zonas.

### Queda una

`POST /agro/costings`: el panel lista los costeos y no hay dónde crear uno.

## GOS-317 · La retención estaba apagada entera y no había dónde encenderla

### Primero, la cuenta honesta del barrido

GOS-315 midió catorce escrituras sin pantalla. Verificándolas una por una,
**cuatro eran falsos positivos**: dos entradas del formulario web
(`/quotes/intake`, `/suppliers/intake`) que llama el sitio público y no la
aplicación, y dos que **sí** se llaman pero con el camino separado del
`method: "POST"` por un salto de línea, fuera de la ventana que mira mi barrido
— `/purchase-support/:id/send` y `/firmas/integridad/...`.

**El barrido acierta la clase y no el caso.** Sirve para saber dónde mirar, no
para contar hallazgos. Lo digo antes de los números porque un barrido reportado
como lista de defectos infla el trabajo hecho.

### Lo que sí es real, y medido hoy

```
conceptos de retención: 1
ese único concepto: active = 0, confirmed = 0
```

Su nota lo explica: es la compra de ganado en pie, 1,5 % sobre base de 70 UVT, y
el régimen está en disputa. Dice, textualmente, «confirmar con contador antes de
activar».

Así que **la retención estaba apagada entera**, y no había dónde encenderla ni
dónde registrar lo que el contador respondiera. El panel leía los conceptos, las
retenciones, los certificados y las que faltan, y no podía crear ni uno.

### Por qué esto NO es la P29, aunque se le parezca

**Cuál** es la tarifa es una decisión del contador, y no me toca. **Poder
registrarla** es una pantalla, y eso sí. Estaban las dos cosas juntas, y
separarlas es lo que permite que el día que llegue la respuesta, **tenga dónde
entrar**.

### Cuatro decisiones

1. **«Confirmado» y «activar» son casillas aparte y vienen apagadas.** Confirmar
   es decir «esto lo revisé» y queda a nombre de quien registra; venir encendidas
   haría que confirmar sin mirar fuera el camino de menor resistencia.
2. **La fuente es obligatoria.** Una tarifa sin fuente no se puede discutir ni
   defender ante la DIAN: solo obedecer o ignorar, y las dos son malas.
3. **Los tipos vienen del servidor**, porque RENTA, IVA e ICA no se retienen
   igual y una copia escrita se desfasaría.
4. **El aviso de lo que cuesta equivocarse va a la vista**: una retención
   practicada por menos de lo que manda la ley la responde GLV ante la DIAN con
   sanción, y una por más se le descontó de más a un tercero.

### Mis defectos: cuatro, y uno nuevo

**Mi patrón acusó código correcto.** La tabla ya distinguía los tres estados
—inactivo, activo y confirmado, activo SIN confirmar— y mi expresión no casaba esa
forma. **Arreglé la prueba, no el código**: un detector que marca lo que está
bien se desactiva en una semana, y entonces se pierde también para lo que está
mal.

**Mi propio texto de ayuda satisfizo a mi propio detector.** Reemplacé el chip de
«SIN confirmar» por el de «confirmado» y la prueba siguió verde, porque la frase
quedaba en la ayuda de la casilla que yo mismo escribí. Es la trampa del
comentario, **disfrazada de ayuda al usuario** — ya van cinco veces con la del
comentario, y ésta es una forma nueva. Ahora el estado se busca dentro del trozo
que de verdad decide.

Más dos ya conocidos: una prueba que exigía que la ruta existiera en vez de que
**devolviera** la lista, y una prueba que **no escribí** —nada medía que las
casillas vinieran apagadas—.

Diez sabotajes, los diez rojos al final.

**4.423 pruebas, 0 fallas** en las tres zonas.

### Quedan dos reales

Los dos de prospectos (`assign`, `notify-agent`) y `POST /agro/costings`.

## GOS-316 · El sistema recomendaba topes de gasto y no había dónde aceptarlos

Segunda de las catorce escrituras sin pantalla que midió GOS-315.

### Lo que había

Las seis reglas de gasto son **todas del comodín `*`** —dos por empresa, COP
200.000 y USD 50, los valores que el dueño contestó en su A2—. No se podía crear
ninguna **por categoría**, que es justamente para lo que sirven: un tope distinto
para combustible que para papelería.

Y el detalle que lo vuelve absurdo: la pantalla **ya muestra la recomendación del
sistema** —fondo por área, gasto individual, punto de reposición, cada cifra con
su razón y su advertencia— y **no había dónde aceptarla**. Lo único que se podía
hacer con ella era leerla y copiar los números a mano a una pantalla que no
existía.

### Las tres palancas, las tres

GOS-92 encontró que de las cuatro columnas de la regla **solo el tope se
consultaba**: quien configuraba que un gasto exige soporte creía que quedaba
exigido y no quedaba. Eso se cerró — pero sin poder **crearlas**, ese arreglo no
servía de nada. El formulario manda las tres, y la tabla ahora **muestra las dos
que faltaban**: desde cuánto pide autorización y si exige soporte. Una palanca
que no se ve es una que nadie sabe si está puesta.

### El cero tiene que poder escribirse

«Siempre exige autorización» se escribe con un **cero**. El atajo natural en
JavaScript —`valor || undefined`— lo convierte en vacío, y entonces **la regla más
estricta queda inexpresable**: justo la categoría más delicada sería la que no se
puede configurar. Se compara contra la cadena vacía, y la tabla muestra
«siempre» para el cero y «—» para el vacío, porque son dos reglas distintas.

Y hay un botón para **llevar la cifra recomendada al tope**, en vez de copiarla:
copiar a mano es donde se pierde un cero.

### Mis defectos: dos sabotajes que no mordieron, por motivos distintos

**El primero, la debilidad de siempre, séptima vez**: la prueba medía que la
palabra «recomendación» apareciera, y es el nombre del parámetro — queda en el
bloque aunque el atajo se borre. Ahora exige la expresión que lleva la cifra al
campo.

**El segundo no era una prueba débil: era una prueba que no escribí.** El
sabotaje que quita la condición del botón pasó verde porque **nada la medía**. Lo
anoto con cuidado porque cambia cómo leo un sabotaje que no muerde: a veces
señala una afirmación floja, y a veces señala un hueco en lo que me acordé de
afirmar.

Siete sabotajes, los siete rojos al final.

**4.416 pruebas, 0 fallas** en las tres zonas.

### Quedan cinco de las catorce

`POST /withholdings/concepts`, `POST /purchase-support/:id/send`,
`POST /firmas/integridad/...`, los dos de prospectos (`assign`, `notify-agent`), y
`POST /agro/costings`.

## GOS-315 · La caja menor era inusable: no había forma de abrir un fondo

### El cambio de método: medir la clase entera, no un aviso a la vez

Los cinco hallazgos anteriores salieron de mirar un aviso cada ciclo. En vez de
seguir uno por uno, medí **la clase completa**: toda escritura del servidor que
ninguna pantalla llama **con método de escritura**.

Esa precisión resultó ser lo importante. Mi primer barrido buscaba el camino de
la ruta en el frontend **sin mirar el método**, y por eso `POST /agro/costings`
quedó invisible: el panel llama ese mismo camino con GET para listar. **Una
escritura cuya ruta coincide con una lectura queda escondida.** Corregido:
catorce candidatas en vez de cuatro.

### Lo que el barrido acierta y lo que no, dicho antes de los hallazgos

Da **falsos positivos** cuando la pantalla arma la ruta en una variable —el
manejador de caja menor hace `apiFetch(path, …)` y el literal queda lejos—, así
que verifiqué las catorce a mano. Dos son **correctas por diseño**: las entradas
del formulario web (`/quotes/intake`, `/suppliers/intake`) las llama el sitio
público, no la aplicación.

### El hallazgo, y es el más grave de la tanda

`POST /cash-documents/funds` —abrir un fondo— no lo llamaba ninguna pantalla. Y
medido hoy: **cero fondos**.

Todo gasto de caja menor se descarga contra un fondo. Sin fondo no hay de dónde
gastar, así que el módulo completo —cargar el gasto, presentarlo, autorizarlo,
pagarlo, los soportes, las reglas de gasto, el informe a recursos humanos que
arreglé el ciclo pasado— estaba construido sobre algo que **nadie podía crear
desde la aplicación**.

No era «falta una pantalla»: **el módulo no arrancaba**.

Y el detalle que lo retrata: el estado vacío **explicaba cómo se abre un fondo**
—«entregando plata a un área, y arranca con ese monto como saldo»— y no ofrecía
hacerlo.

### Cuatro decisiones de la pantalla

1. **La moneda se pide al abrir, y solo ahí.** Un fondo no mezcla monedas, así
   que éste es el único momento en que se elige: después no hay dónde cambiarla
   sin volver inconsistente lo ya gastado.
2. **El código repetido se traduce.** El servicio contesta `FONDO_YA_EXISTE`;
   mostrar esa constante hace parecer una falla del sistema lo que es «cambie el
   código». El resto de errores se muestran como vienen, porque el servidor ya
   los escribe en frases.
3. **El botón depende de lo obligatorio**, para no ofrecer algo que el servidor
   va a rechazar.
4. **El monto no se prellena en cero.** Un fondo en cero no tiene de dónde
   gastar, y un cero puesto invita a confirmarlo sin mirar.

Y el formulario se monta **también cuando ya hay fondos**: cada área lleva el
suyo, así que un botón solo en el vacío dejaría abrir uno.

### Mi defecto: la misma debilidad, sexta vez

Dos de cinco sabotajes no mordieron porque la prueba medía **que el nombre del
campo apareciera en el bloque** — y queda en el estado inicial, en la casilla y
en su `onChange`. Borrarlo del cuerpo enviado la dejaba verde.

Ahora se exige que el campo **viaje en la petición**. Tener la casilla y no
mandar el dato es **peor** que no tenerla: pide algo, lo muestra escrito, y lo
tira.

Siete sabotajes, los siete rojos al final.

**4.410 pruebas, 0 fallas** en las tres zonas.

### Lo que queda de las catorce

Verificadas a mano, quedan por revisar: `POST /cash-documents/expense-rules`
(crear una regla de gasto — las seis que hay se sembraron, no se pueden crear
más), `POST /withholdings/concepts`, `POST /purchase-support/:id/send`,
`POST /firmas/integridad/...`, y los dos de prospectos (`assign` y
`notify-agent`). Más `POST /agro/costings`, que el barrido corregido sí ve.

## GOS-314 · No había forma de ABRIR una operación desde la aplicación

### Primero: el último de los seis avisos NO era un defecto

Fui por `aviso_magnitud` y resultó estar **bien**: va a propósito a la bitácora
de auditoría —su comentario lo dice— y la respuesta devuelve `warnings` y
`magnitud` en su lugar. Mi barrido lo marcó por buscar claves `aviso*:` sin
distinguir una carga de auditoría de una respuesta.

**Falso positivo de mi propio barrido**, dicho sin adornos. De los seis que
encontré, cinco eran reales y uno era mío.

### Pero al seguir el camino para comprobarlo apareció algo mayor

La aplicación podía, sobre una operación:

```
POST /operations-spine/:id/evidence   adjuntar evidencia
POST /operations-spine/:id/advance    avanzar de etapa
POST /operations-spine/:id/close      cerrarla
```

Las tres necesitan una operación **que ya exista**. Y abrirla **no lo llamaba
ninguna pantalla**. Lo mismo con `POST /agro/costings`: el panel solo lista los
costeos, sin formulario.

O sea que **la columna vertebral del sistema era inalcanzable desde la
aplicación**: cada etapa de la cadena cuelga de una operación que nadie podía
crear sin pegarle a la API a mano.

Misma clase de hueco que GOS-208 (recibir mercancía sin su lectura) y GOS-207 (la
factura sin su XML): dos piezas bien escritas y nada que las conecte.

### Lo que se agregó, y por qué cada cosa

`GET /operations-spine/kinds` y el formulario. Cuatro decisiones:

1. **Los tipos vienen del servidor.** `open()` rechaza un tipo fuera de su lista
   cerrada; una copia escrita en la pantalla se desfasaría el día que el servicio
   agregue uno, y el formulario ofrecería algo que el servidor rechaza — enseñar
   que los botones mienten.
2. **La unidad es un campo propio**, no un texto pegado a la cantidad. La otra
   mitad del defecto original de magnitud era una cantidad en kilos con la unidad
   en toneladas.
3. **La cantidad ambigua se advierte antes de enviar.** El servicio rechaza
   «15.000» porque puede ser quince mil o quince con tres decimales, y hace bien
   en no elegir — pero si la pantalla no lo dice, el rechazo llega como un código
   y parece una falla del sistema. **Avisa y bloquea**, las dos cosas: avisar sin
   bloquear deja mandar algo que va a ser rechazado.
4. **El aviso de magnitud se muestra al abrir.** Hasta hoy solo se guardaba en
   auditoría, que sirve para explicar lo que pasó y no para evitarlo.

### Mis defectos, y una detectora que me atrapó

**Un identificador sin importar.** Usé `Fallo` sin agregarlo al import, y el
compilador **no lo ve** porque solo se alcanza si falla la carga de los tipos:
una pantalla en blanco que aparecería justo el día que algo ya anda mal. Lo
atrapó `pantalla-sin-identificador-inventado`, una detectora que existe
precisamente para eso. Es la clase de defecto que el dueño pidió vigilar.

**Un respaldo sobre un nombre inventado.** Escribí `w.mensaje || w.message ||
w.tipo`. La forma real es `{tipo, mensaje}` — leída del servicio. Un respaldo así
**esconde** el error en vez de evitarlo: si el nombre fuera otro, se pintaría el
tipo en lugar del mensaje y nadie sabría que el texto se perdió.

**Y tres pruebas mías pasaban antes de escribir el formulario.** Buscaban «uom» y
«ambig» en todo `ModulePanels.jsx`, que tiene más de mil líneas y veintitantos
paneles, así que casaban con otro panel. **Una prueba que pasa antes del arreglo
no está midiendo el arreglo.** Ahora se anclan al bloque del componente, y la
función que lo delimita **falla si el componente no existe** en vez de dar las
pruebas por buenas.

Nueve sabotajes, los nueve rojos al final —tres necesitaron dos rondas—.
Comprometido antes de cada tanda.

**4.405 pruebas, 0 fallas** en las tres zonas.

### Lo que queda anotado

`POST /agro/costings` sigue sin formulario: el panel lista los costeos y no hay
dónde crear uno. No lo hice en este ciclo para no mezclarlo con la apertura de la
operación. Y el límite de GOS-313 sigue en pie: una prueba que lee el código
fuente no distingue una rama viva de una muerta, y cerrar eso pide pintar el
componente.

## GOS-313 · El informe a RH y seguridad no llegaba a nadie, y nadie se enteraba

Cuarto de los seis avisos que ninguna pantalla lee. **El requisito es del dueño,
no mío**: cuando un gasto de caja menor se rechaza por falta de autorización,
queda a cargo de quien lo gastó y **se informa a recursos humanos y a seguridad**.

### Lo medido hoy

```
RECURSOS_HUMANOS → notificados: 0 · motivo: AREA_SIN_JEFE
SEGURIDAD        → notificados: 0 · motivo: AREA_SIN_JEFE
```

El informe **no le llega a nadie**. Las dos áreas existen en el catálogo y nadie
ocupa el cargo — lo mismo que bloquea el costo de nómina, la **P4**. El servicio
lo detecta y lo dice campo por campo.

### La causa estructural, que es lo que de verdad se arregló

```js
await apiFetch(path, { method: "POST", body });
setAviso({ t: "ok", m: exito });
```

El manejador **descartaba la respuesta** y mostraba una frase fija escrita en la
pantalla. Así que no faltaba mostrar un aviso: **ningún campo que el servidor
devuelva en una acción de caja menor podía llegar nunca a la pantalla**. Morían
los cuatro: el aviso de que el informe no llegó, a quién sí llegó, la cuenta por
cobrar y lo que volvió al fondo.

Arreglar solo el aviso habría dejado la causa viva para el siguiente campo que
alguien agregue, así que lo que cambió es el manejador. La frase fija se conserva
como encabezado —dice qué se **intentó**— y debajo va lo que el servidor
contestó, que es lo que **pasó**.

Y ahora se ve la advertencia completa de la cuenta por cobrar, que dice que esto
**no es un descuento de nómina**: descontar de un salario en Colombia exige
autorización escrita del trabajador, y ésa es la parte que puede volverse ilegal
si alguien la da por hecha.

### Mis defectos: dos, y uno es el más repetido de la sesión

**Adiviné tres nombres de campo** —`monto`, `moneda`, `a_cargo_de`— y los reales
son `owed_amount`, `owed_by` y un `aviso` propio. **Duodécima vez en esta
sesión.** No falla en JavaScript: habría pintado una tarjeta vacía que se lee como
«no hay deuda». Los leí del servicio y agregué una prueba que **deriva los campos
de la deuda del servicio** y exige que la pantalla los lea, eximiendo por nombre y
con motivo escrito el único que es un número interno.

Y **un sabotaje de cinco no mordió**, quinta vez por la misma debilidad: medí el
nombre del campo en vez del recorrido que lo pinta.

### Un límite que dejé escrito en vez de tapar

Saboteé una condición poniéndola en `false` —con lo cual la pantalla diría
«nadie» siempre— y la prueba **siguió verde**: el nombre queda en la rama que
dejó de ejecutarse. Una prueba que lee el código fuente **no puede distinguir una
rama viva de una muerta**.

No le agregué otro patrón. Un patrón más la haría *parecer* más fuerte sin serlo,
y ésa es la forma en que un detector se vuelve un sello de goma. Lo que cerraría
el hueco es **pintar el componente y mirar la salida**, que es un trabajo aparte y
queda anotado acá.

Seis sabotajes, cinco rojos y uno declarado fuera del alcance de la técnica.

**4.400 pruebas, 0 fallas** en las tres zonas.

### Queda uno de los seis avisos

`aviso_magnitud`, en agro y en la columna de operaciones.

## GOS-312 · El acta decía «faltan 300 kg» sin decir contra qué los comparó

Tercero de los seis avisos que ninguna pantalla lee, y el más grave de los tres
que quedaban — porque no es un aviso al lado de una cifra: **es lo que decide si
la cifra significa algo**.

### El defecto

La tarjeta del acta decía, textualmente:

```
faltan 300 kg · despachado 5.000 kg · recibido 4.700 kg
```

Y la palabra que engaña es **«despachado»**. Cuando no hay remisión, esos 5.000
salen del **plan**: nadie probó que se despacharan. Un faltante medido contra un
plan **no prueba que el transportador entregó menos de lo que se le dio** —
prueba que llegó menos de lo que se pensaba cargar, que es otra cosa y no se le
puede cobrar a nadie.

Es la diferencia entre un reclamo que se sostiene y uno que se cae, y la pantalla
mostraba el número como si fuera un hecho.

El servicio ya lo calculaba todo: `comparado_contra`, `fuente_de_la_cantidad`,
`remission_code` y, **solo cuando se comparó contra el plan**,
`aviso_comparacion`. La pantalla mostraba el faltante y tiraba los cuatro.

### Lo que se hizo, y por qué así

Un chip **junto al faltante** —`vs plan` en ámbar, `vs remisión` en neutro—,
porque quien mira la tarjeta para decidir si reclama lee el chip, no el renglón
gris del pie. La etiqueta del pie pasa de «despachado 5.000» a **«planeado (sin
remisión) 5.000»** o «despachado según remisión REM-123». Y la frase completa del
servicio, con la diferencia a la vista, que es el momento en que alguien decide
si pone un reclamo.

**Se muestra siempre contra qué se comparó**, no solo cuando hay aviso. Si solo
se mostrara el aviso, «sin aviso» significaría a la vez «se comparó bien» y «esta
pantalla no sabe mirar», y no habría forma de distinguirlos.

Y la fuente de la cantidad se muestra **con el nombre que le da el servicio**, sin
traducirla en la pantalla: si mañana el servicio distingue dos fuentes nuevas,
esta pantalla las muestra sin tener que cambiarse.

### Mi defecto del ciclo: dos sabotajes de seis no mordieron

Los dos por la misma debilidad, **la tercera vez en cuatro ciclos**:

1. La prueba de la fuente buscaba el **nombre del campo**, que queda en la guarda
   `a.fuente_de_la_cantidad ? … : ""`, así que borrar el renglón que lo muestra
   la dejaba verde.
2. La prueba de las dos ramas partía el ternario con un patrón perezoso, y la
   rama verdadera podía contener **su propio `:`** —una plantilla con otro
   ternario adentro—, así que las dos mitades salían distintas aunque dijeran lo
   mismo.

La segunda se arregló cambiando qué se afirma: ya no «que los textos difieran»
sino **que una rama hable del plan y la otra de la remisión**, que es lo que la
tarjeta tiene que distinguir. Afirmar lo que importa resiste mejor que afirmar la
forma.

Seis sabotajes, los seis rojos al final. Comprometido antes de sabotear.

**4.394 pruebas, 0 fallas** en las tres zonas.

### Quedan dos de los seis avisos

`aviso_informe` (caja menor) y `aviso_magnitud` (agro y columna de operaciones).

## GOS-311 · El tablero rotulaba «USD» a mano una cifra que puede no serlo

Siguiendo los seis avisos que ninguna pantalla lee, miré el de bodega con dos
monedas. La tabla por renglón está **bien** —GOS-103 la arregló: muestra un valor
por moneda y nunca los suma—. Pero el **panel de resumen del mismo archivo**
seguía con el defecto que ese ciclo cerró, en dos sitios:

```
Number(k.inventory_value||0).toLocaleString() + " USD"
Number(r.value||0).toLocaleString() + " USD"
```

### Por qué es peor que un aviso sin mostrar

La ruta hacía su trabajo **completo**: devuelve `inventory_currency` cuando hay
una sola moneda, `inventory_mixed_currencies` cuando el número suma varias, y
`inventory_currencies_found` con cuáles encontró. Su propio comentario dice
«quien lea el tablero tiene derecho a saber que el número suma monedas
distintas». **La pantalla ignoraba los tres y escribía USD.**

Y el rótulo era **doblemente falso**: cuando hay más de una moneda el servidor
cae a la moneda por omisión, así que ni la cifra ni el rótulo salían de los
datos.

Un aviso que no se muestra deja a alguien sin enterarse. Un rótulo equivocado en
una cifra de plata lo hace **enterarse de algo que no es cierto** — y en un
tablero, que es lo primero que se mira, sin nada que invite a dudar.

### Lo que se hizo, y lo que a propósito NO

La cifra **no se esconde** cuando mezcla: se muestra con la advertencia al lado y
la ficha en ámbar. Esconderla dejaría el tablero sin su única cifra de valor, y
el problema no es la cifra sino creer que está en una moneda. La columna «Valor
por bodega» lleva el rótulo **en el encabezado**, una vez, en vez de repetir un
código falso en cada renglón.

Y **no se convierte a una sola moneda**: no hay tasa declarada para este tablero,
y aplicar una inventada cambiaría la cifra sin que nadie lo sepa.

El trinquete que impide la vuelta del defecto **no cuenta sitios**: exige que no
haya ninguna moneda escrita a mano, que es una afirmación que no se desactualiza.

### Mi defecto del ciclo

Mi prueba del rótulo buscaba `mezcla ? "…" : …` suelto, y **casaba el ternario de
los colores de la ficha** —dos textos distintos— en vez del rótulo. Así que
pasaba aunque las dos ramas del rótulo dijeran lo mismo. Lo vi porque ese
sabotaje no se ponía rojo.

Ahora se ancla en la asignación del rótulo, y hay una comprobación más: que la
rama de mezcla **no rotule con un código de moneda**, que es el defecto entero
escrito con otro nombre.

Dos cosas que sí funcionaron: **comprometí antes de sabotear** —el hábito que
cambié tras perder trabajo con `git checkout --`— y la premisa de la prueba está
escrita para **fallar cuando no encuentra la forma**, en vez de dar la prueba por
buena. Ésa es la diferencia entre una prueba que no aplica y una que pasa sin
medir.

Seis sabotajes, los seis rojos.

**4.389 pruebas, 0 fallas** en las tres zonas.

### Quedan tres de los seis avisos

`aviso_comparacion` (recepciones), `aviso_informe` (caja menor) y
`aviso_magnitud` (agro y columna de operaciones).

## GOS-310 · El documento comercial salía sin membrete y sin decir que no es una factura

GOS-309 cerró un aviso que se calculaba y no se mostraba, así que medí cuántos
más hay: de las **59 claves de aviso** que el backend produce, **seis** no las
lee ninguna pantalla. Ésta era la más grave.

### Lo que el servicio calculaba y nadie veía

```
fiscal_notice        «Documento comercial no fiscal. No reemplaza una factura
                      electrónica ni tributaria.»
membrete             razón social, NIT, dirección, ciudad, teléfono, correo,
                      régimen, resolución de facturación, zona
membrete_incompleto  la lista de lo que falta
aviso_membrete       la frase que dice qué falta y por qué importa
```

Las cuatro. La pantalla leía `aviso_total_cero` y la información del proyecto, y
ninguna de éstas.

### Lo que pesa, medido hoy

Las **tres** sedes del grupo tienen **cinco de los seis** campos en nulo:

| Sede | Falta |
|---|---|
| GLV Services SAS | NIT, dirección, teléfono, régimen, **resolución de facturación** |
| GLV Global Food Services LLC | lo mismo |
| GLV Global Food Services Brasil Ltda | lo mismo |

O sea que hoy se emite un documento comercial y **quien lo emite no tiene forma
de enterarse** de que sale sin NIT ni resolución. El servicio lo sabe, lo nombra
campo por campo, y la frase muere en la respuesta.

Y el aviso fiscal es peor que los otros, porque su ausencia **invierte el
sentido**: un documento que no dice «no reemplaza una factura» es exactamente el
que el cliente archiva creyendo que sí.

### Lo que se agregó

El membrete campo por campo, con **«falta»** escrito donde falta —no en blanco,
que se lee como columna corrida—; la lista de lo que falta con la frase completa
del servidor; el aviso fiscal; y **el origen del membrete**, que no es un
detalle: para un documento emitido está congelado como estaba ese día, y para un
borrador es el de la sede hoy. Mostrarlos sin distinguirlos haría creer que un
documento viejo tiene los datos nuevos.

### La detectora que marcó mi código, y por qué tenía razón a medias

`pantalla-lee-campos-reales` marcó ocho campos como inexistentes: los buscaba
entre las claves **de primer nivel** y el membrete viaja como objeto. Existen, un
nivel más abajo.

No exoneré los campos —eso apaga la detectora justo donde menos se prueba—: le
enseñé el caso que le faltaba, **un solo nivel**, y lo medí. Hay una prueba nueva
que exige que un nombre anidado **falso** siga marcándose, que la resolución de
facturación se siga viendo dentro del membrete, y que el segundo nivel **no baje
a un tercero** —bajar sin límite volvería válido cualquier nombre que aparezca en
cualquier parte de la respuesta, y eso sí la haría un sello de goma—.

Es la misma salida que GOS-112.

### Mis defectos del ciclo, que fueron tres

1. **Cuatro de seis sabotajes no mordieron porque mis pruebas medían el nombre
   del campo, no lo pintado.** El nombre aparece también en la guarda
   `{detalle.fiscal_notice && (`, así que borrar el renglón que lo muestra dejaba
   la prueba verde. Mismo defecto que GOS-309, un ciclo después.
2. **Una expresión mía casaba los huecos entre comillas en vez de los literales**
   —empezaba a contar desde la comilla de cierre—, así que comparaba basura
   contra basura y pasaba siempre. Lo vi porque el sabotaje que iguala las dos
   ramas del origen no se ponía rojo.
3. **`git checkout --` me borró el trabajo sin comprometer**, tercera vez en esta
   sesión. Lo recuperé de un respaldo del cuaderno y ahora **comprometo antes de
   sabotear**.

Y una herramienta, por si sirve de algo: `sabotear.py`, que **falla ruidosamente
cuando el texto no aparece exactamente una vez**. Tres veces en esta sesión un
sabotaje no se aplicó en silencio y conté el verde como si defendiera algo.

**4.385 pruebas, 0 fallas** en las tres zonas.

### Lo que queda de las seis

`aviso_comparacion` (recepciones), `aviso_informe` (caja menor), `aviso_magnitud`
(agro y columna de operaciones) y `aviso_mezcla` (bodega con existencias en dos
monedas). Van en los siguientes ciclos.

## GOS-309 · El sistema sabía que la base legal no aplicaba y no lo decía

Seguí el barrido de las siete tablas sin prueba. `doc_template_overrides`
resultó **bien construida**: se lee acotada por empresa, la excepción hereda lo
que no declara —y no lo pisa con nulos, que es el atajo que dejaría una
plantilla sin copias ni firmantes—, y el servicio calcula si la base legal de la
plantilla aplica a la empresa que emite.

El hueco estaba **después**. Cinco campos se calculan y la ruta los devuelve:

```
plantilla_origen · aviso_base_legal · base_legal_aplica · override_id · pais_entidad
```

Y **ninguna pantalla leía ninguno**. El panel mostraba el nombre de la plantilla
y «exige firma», nada más.

### Lo que pesa, medido

Con las tres empresas tal como están y las 14 plantillas activas:

| Empresa | País | Plantillas con base legal que NO le aplica |
|---|---|---|
| GLV | CO | 0 de 14 |
| GLVUS | US | **4 de 14** |
| GLVBR | BR | **4 de 14** |

Quien emite desde Miami o desde Brasil tiene cuatro soportes cuya base legal es
colombiana, y el sistema **lo sabía y no lo decía**. El papel se emite igual y
parece respaldado por una norma que no rige donde se emitió — y eso se descubre
el día del reclamo, que es el único día en que ya no se puede arreglar.

Mismo defecto que GOS-305 cerró en el aviso de régimen de facturación: un
servicio que avisa, una ruta que lo devuelve, y nadie que lo muestre.

### Y `plantilla_origen`, que es GOS-92 otra vez

Sin él, quien registra la plantilla de su empresa **no puede saber si quedó
aplicada**. Una palanca configurable que no se puede comprobar es una palanca
que nadie sabe si está puesta.

### Lo que se agregó

Una tarjeta de advertencia que lista las plantillas marcadas con la norma que
citan, de qué país es, si viene de la general o de esta empresa, y el motivo; y
un renglón bajo el selector con el aviso de **la plantilla elegida** — la
tarjeta las lista todas, pero quien ya eligió una no debería volver a buscarla.

**No bloquea**, a propósito: el soporte sigue sirviendo para su propósito
interno. Lo que no puede es parecer respaldado por una norma ajena.

### Mi defecto del ciclo, y lo encontró un sabotaje

La primera versión de la prueba de pantalla buscaba el nombre del campo **en el
archivo entero**, así que **el comentario que explica el arreglo la satisfacía
solo**. Saboteé el único sitio donde el aviso se pinta y siguió verde.

Es la **cuarta vez** en esta sesión que un comentario mío satisface a un detector
mío. Ahora los comentarios se quitan antes de buscar, y hay una prueba aparte que
exige los **dos** sitios de pintado por separado: borrar uno dejaba el otro y
nada avisaba.

Cinco sabotajes, los cinco rojos: el servicio diciendo que todo aplica, el aviso
saltando también para la colombiana, cada sitio de pintado por su lado, y el
campo dejado solo en el comentario.

**4.379 pruebas, 0 fallas** en las tres zonas.

## GOS-308 · El acta de recepción se podía crear y no se podía leer

Lo que GOS-307 dejó anotado. `goods_receipts` **no tenía ninguna ruta de
lectura**: se revisaron los once `router.get` de compras y ninguno la devolvía.
La única vez que esa fila se veía era en la respuesta del POST que la creó, y
eso dura lo que dura la pantalla.

### Lo que pesa

El acta es el documento que dice **qué llegó de verdad** contra lo que se pidió,
a qué bodega, quién lo recibió, cuándo y con qué remisión del proveedor. Es el
papel con el que se reclama un faltante y con el que se defiende una diferencia
de inventario.

El movimiento de inventario que genera **sí** se ve en el kardex, y guarda
`reference_type='goods_receipt'` con el id del acta. Pero no había a quién
preguntarle por ese id: **el rastro existía cortado en el último tramo**.

Y una recepción parcial es el caso normal, no el raro: una orden se recibe en
varias actas. Sin lista no había forma de saber cuántas van ni cuál trajo qué.

### Lo que se agregó

`GET /procurement/receipts` (con filtro opcional por orden) y
`GET /procurement/receipts/:id` con sus renglones, más la lista en la pantalla
de recepción — **donde el acta se crea es donde se busca después**; un módulo
aparte obligaría a recordar dónde quedó lo que se acaba de registrar.

Tres decisiones con su motivo:

1. **El proveedor sale de `purchase_orders.supplier_name`**, que la orden guarda
   desnormalizado: el nombre que iba en el papel el día de la compra, que es el
   que corresponde al acta aunque el proveedor se renombre después.
2. **Lo pedido y lo recibido en total salen del renglón de la orden**, no de una
   resta hecha en la ruta. Si cada lectura resta por su cuenta, dos pantallas
   dan cifras distintas del mismo faltante.
3. El detalle muestra **las tres cifras**: lo pedido, lo recibido en total y lo
   de esta acta. Confundir la última con el total es creer que falta mercancía
   que ya llegó.

Y un arreglo de paso, de la clase que el dueño pidió vigilar: si las órdenes
fallaban, el retorno temprano **se llevaba toda la tarjeta** y las actas no
salían. Las actas no dependen de las órdenes. Ahora el fallo se muestra y las
actas siguen abajo.

### Cuatro sabotajes y uno en la pantalla

Quitar el filtro de la lista (3 de 6 rojas), quitarlo del detalle (1),
devolver la lista vacía siempre (3), un acta sin renglones (1), y cambiarle el
nombre a un campo en la pantalla (1). Los cinco rojos.

**4.373 pruebas, 0 fallas** en las tres zonas.

## GOS-307 · La bitácora de compras se leía desde cualquier empresa

Barrido de las **83 tablas con columna de empresa**: siete no aparecen por
nombre en ninguna prueba. Al mirarlas una por una salieron dos cosas, una grave
y una pendiente.

### La fuga

```
GET /procurement/events/:type/:id
  SELECT e.*, u.name actor_name FROM entity_events e
  LEFT JOIN users u ON u.id = e.actor_id
   WHERE e.entity_type = ? AND e.entity_id = ?
```

Sin una sola condición de empresa. Y **no era un olvido que se arregle agregando
un `AND organization_id IS ?`**: `entity_events` no tiene columna de empresa. La
tabla es global por construcción, así que el filtro no podía ir en ella — y por
eso el detector de fugas, que mira las tablas con esa columna, nunca iba a
marcarla.

Los ids de entidad son enteros corridos, así que `purchase_order/7` no hay que
adivinarlo: se recorre. Lo que salía:

- `actor_name` por el JOIN con usuarios: **quién de la otra empresa hizo cada
  cosa y cuándo**;
- `details_json`: lo que cada llamador guardó. En compras eso incluye el **costo
  unitario con su moneda** y de dónde salió, y los renglones de una recepción
  contra su orden.

Es el mismo defecto que GOS-221 cerró en la bitácora del cliente, en otra tabla:
no es un dato comercial, es el rastro de quién hizo qué, que existe justamente
para que nadie pueda negar lo que hizo.

### El arreglo: acotar por el padre

Como la tabla no tiene empresa, el alcance se resuelve averiguando **de quién es
la entidad consultada**. Un mapa por tipo dice de qué tabla cuelga y por dónde
se llega a su empresa; `inventory_reservation` no tiene columna propia y se
acota **por su bodega**.

Tres decisiones, con su motivo:

1. **404, no 403**, que es la convención del repositorio para el id ajeno: un
   403 confirmaría que ese número existe. El inexistente y el ajeno responden
   igual a propósito.
2. **Lo que no está en el mapa se rechaza con 400.** Dejar pasar lo desconocido
   es lo que volvería el mapa decoración el día que alguien registre un tipo
   nuevo.
3. Y una prueba **deriva del código** los siete tipos que compras anota hoy y
   exige que el mapa los cubra. Una lista escrita a mano se desfasa, y entonces
   mide lo desactualizada que está la copia — ya pasó en este repositorio.

Tres sabotajes, los tres rojos: quitar la comparación de empresa (3 de 4),
dejar pasar el tipo desconocido (1), quitar un tipo del mapa (2).

### Un dato que conviene saber

**Ninguna pantalla llama esta ruta.** Es API pura, así que el único consumidor
posible era quien le pegara directo — y el 400 del tipo desconocido no puede
dejar una pantalla en blanco.

### Lo que queda anotado y NO hice

`goods_receipts` **se crea y no se puede listar**: no hay `GET` de recepciones
en ningún lado. El POST devuelve la fila recién creada y después el acta de
recibo queda inalcanzable — lo que físicamente llegó contra lo que se pidió, y
quién lo recibió. El movimiento de inventario que genera sí se ve en el kardex,
pero no se puede volver al documento que lo originó.

No lo construí en este ciclo para no mezclar una fuga cerrada con un módulo
nuevo. Queda primero en la cola.

**4.367 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-306 · La descripción del PR describía la mitad del trabajo

Ciclo de verificación, sin cambio de código. Lo digo primero porque conviene distinguirlo de un
ciclo que construye.

**Primero verifiqué algo que yo mismo había prometido:** la pantalla que propone el cargo del
catálogo persona por persona —lo que ofrecí al contestar P4—. **Existe y está montada** en el panel
de control de acceso. Cumplí; lo compruebo en vez de darlo por hecho, que es la misma disciplina
que le aplico a las notas de otros.

**Y después miré lo que el dueño sí ve en GitHub**, que llevaba muchos ciclos sin revisar. La
descripción del pull request decía:

```
145 commits · 290 archivos · +77.847 / −2.406   ·  medido el 2026-12-09
```

Y hoy:

```
306 commits · 523 archivos · +149.445 / −3.342  ·  medido el 2026-12-12
```

O sea que **describía menos de la mitad del trabajo**. Peor: su propia sección se titulaba
«CORRECCIÓN IMPORTANTE A LA NOTA ANTERIOR», así que era **una corrección que se quedó vieja** —la
décima nota desactualizada de esta sesión, en el documento que alguien abre para ver qué se hizo—.

Reescrita con la medición de hoy, con los frentes por tema —aislamiento, el libro de punta a punta,
integridad financiera, y lo que se construyó porque el dueño contestó—, y con **lo que NO se hizo y
por qué**: las 43 preguntas abiertas, Brasil bloqueado por los CFOP sin confirmar, PostgreSQL y las
seis decisiones del servidor propio.

### Lo que no hice, y por qué

No construí un trinquete para esto. Comprobar la descripción de un PR exige salir a la red desde la
suite, y una prueba que depende de la red falla por motivos que no son el defecto que vigila —y una
prueba que falla sola se termina ignorando—. Queda como parte del informe de cada ciclo: la
descripción se refresca cuando el rango de commits cambia de orden de magnitud, no cada vez.

### Y una observación sobre los últimos ciclos, dicha sin adornos

De los últimos seis ciclos, **la mayoría de los defectos encontrados son míos**: notas mías
desactualizadas, detectores míos leyendo mis propios comentarios, pruebas mías que no medían, un
sabotaje mío restaurado con una herramienta que no podía restaurarlo. El código del sistema aguantó
cinco barridos seguidos sin una sola fuga.

Eso no es una queja: es el dato que dice dónde está el trabajo que queda. **No es más barrido — son
las decisiones del dueño**, y P29 por encima de todas.

**4.363 pruebas, 0 fallas** en America/Bogota y Asia/Tokyo (sin cambio de código desde la corrida
completa de GOS-305 en las tres zonas).

## GOS-305 · Un comentario de prueba que señalaba a otra prueba que no cubría nada

Fui al punto 4 del orden de trabajo —**Brasil, NF-e y NFS-e**— que llevo ciclos sin tocar, y lo
verifiqué en vez de repetir que está bloqueado:

- **El lado de COMPRAS ya está modelado**: `dsc_documents` con diez reglas de jurisdicción para
  Brasil, ocho confirmadas —identificador fiscal, UF de operación, peso mínimo, documento
  sanitario aparte—.
- **El lado de VENTAS sí está bloqueado de verdad**, y no por el proveedor: los dos códigos
  **CFOP** que haría falta afirmar están marcados `confirmed: 0` —referencias que busqué yo— y el
  documento pide confirmarlos con un contador local. Construir sobre ellos sería inventar una
  regla de negocio, que es justo lo que el dueño prohibió.
- **El aviso del régimen sí funciona**: una empresa fuera de Colombia recibe el aviso de que su
  documento usa la vía colombiana y **no se va a transmitir**.

### El hallazgo

Al comprobar ese aviso encontré que su prueba decía, en un comentario: «la ruta tiene su propia
prueba de pantalla en `vista-nunca-en-blanco`». **Era falso.** Ese archivo no menciona ni el aviso
de régimen ni este módulo. O sea que **el camino de la respuesta a la pantalla estaba sin
defender**, y el comentario hacía creer lo contrario.

Es la **décima nota desactualizada de esta sesión**, y la más incómoda: está dentro de una prueba,
señalando a otra que no cubre lo que dice. Una nota así es peor que no tenerla, porque el que viene
no vuelve a mirar.

Y lo que ese aviso protege no es menor: Miami y Brasil emiten por la vía colombiana —resolución,
CUFE, estados de la DIAN— y **ese documento no se transmite a ninguna autoridad**. Sin el aviso,
alguien le entrega a un cliente un documento que cree válido y no lo es ante nadie.

### Lo que ahora lo defiende

`tests/aviso-de-regimen-llega-a-la-pantalla.test.js` cubre **las tres puntas**: que el servicio
avise para una empresa fuera de Colombia y **no** para la colombiana —un aviso que salta siempre se
aprende a ignorar—, que la ruta lo devuelva con el nombre `aviso_regimen`, y que la pantalla lea
**exactamente** ese nombre.

Y una cuarta: que **la palabra sea la misma en las tres puntas**. Tres pruebas que miran cada punta
por separado pasan aunque el nombre no coincida entre ellas, y ése es el defecto que ya costó una
pantalla con el botón de emitir invisible. Tres sabotajes, uno por punta, cada uno con su roja.

**4.363 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-304 · Catorce imágenes que se configuran y no se muestran en ninguna parte

Barrí los **componentes exportados que nadie monta** —la cara de pantalla del defecto «función sin
camino»—. De **108 componentes**, solo **dos** están muertos. Buen resultado, y uno de los dos
destapó un camino entero.

**`DriveImage`** es el componente que mostraría las imágenes de Google Drive. Y:

- hay una pantalla de administración con **catorce** imágenes configurables —ovinos en planta,
  cortes de cordero, los dos logos, el buque ganadero— donde alguien pega el identificador de cada
  archivo de Drive, y se guardan bien;
- **`DriveImage` no se monta en ninguna parte**;
- los documentos comerciales toman sus imágenes del **Media Center**, por el motor de binding, no
  de esta biblioteca.

O sea que alguien puede pegar los catorce identificadores **creyendo que configuró las imágenes de
los documentos**, y no aparecerían en ninguno.

Esto además aclara GOS-297, donde encontré «dos bibliotecas de imágenes»: `image_library` es el
camino **abandonado** y `media_assets` el vivo. Extender la regla del dueño a `media_assets` fue lo
correcto.

### Lo que se hizo y lo que no

**No se borra la pantalla.** Puede ser un camino a medio cablear —el dueño puede querer imágenes
alojadas en Drive— y borrar una pantalla es una decisión sobre el producto, no el efecto colateral
de un barrido. Queda como **P48**.

**Lo que sí, sin decidir nada:** que nadie configure catorce imágenes creyendo algo que no pasa. La
pantalla ahora lo dice y **dice dónde sí hay que cargarlas**. Y hay prueba de las tres mitades: que
el aviso esté, que **siga siendo cierto** —el día que alguien cablee `DriveImage`, el aviso pasa a
ser falso y la suite se pone roja— y que el PDF siga tomando las imágenes del Media Center, que es
el camino que el aviso recomienda.

### Mi defecto, y es la cuarta vez

**Mi propio comentario rompió mi propio detector.** La prueba comprueba que nadie monte
`DriveImage` buscando ese nombre en los demás archivos — y el aviso que acababa de escribir en la
pantalla **nombra a `DriveImage`** al explicar que nadie lo monta. El detector se contó a sí mismo
y la prueba dio rojo sobre código correcto.

Es la **cuarta vez en esta sesión** que un detector mío lee mis comentarios. La defensa es siempre
la misma —quitar los comentarios antes de buscar— y la lección real es que hay que ponerla **desde
el principio**, no cuando la prueba falla.

**4.359 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-303 · La lista de preguntas mentía, y es la que el dueño abre para contestar

`docs/PREGUNTAS_ABIERTAS.md` decía en su encabezado **«LAS 33 PREGUNTAS ABIERTAS»** y afirmaba que
ninguna bloquea **«salvo P1 a P4»**. Las dos cosas estaban desactualizadas:

- **P1, P2, P3 y P4 ya estaban contestadas** por el dueño, y P3 cambió el rumbo del proyecto
  entero —«no tenemos programa contable, por eso deseo programa propio»: GOS **es** el libro—.
  Seguían marcadas como lo único que paraba trabajo.
- Desde entonces se agregaron **trece** preguntas nuevas, P35 a P47, que el encabezado no contaba.
- **La cuenta real de hoy: 42 abiertas.**

Es el mismo defecto que llevo persiguiendo en el código —una nota que describe un estado que ya
cambió— cometido **en el documento que sirve para desbloquear todo lo demás**, que es donde más
caro sale: el dueño lee «solo cuatro me bloquean», contesta esas cuatro, y la lista real sigue ahí.
**Nueve notas desactualizadas van en esta sesión, y ésta es la que peor ubicada estaba.**

Las cuatro contestadas quedan tachadas **con lo que se hizo con cada respuesta**, no solo tachadas:
P2 quedó contestada **en parte** —el catálogo configurable está hecho, falta la lista real de un
destino con fuente citable— y P4 está contestada pero **pendiente de hacerse**, que no es lo mismo.

### Y lo que de verdad bloquea, dicho en un solo sitio

Ninguna me deja parado del todo. Pero **P29 deja construido y vacío lo más grande**: los **seis**
caminos al libro —factura de venta, caja menor, factura de proveedor, extracto bancario, anticipo
del cliente con su abono, y anticipo de flete con su legalización— están construidos y probados, y
**ninguno puede asentar una sola cifra** hasta que existan las reglas de cuentas, que las arma el
contador.

### El trinquete, porque acordarse no funciona

`tests/la-lista-de-preguntas-no-miente.test.js` exige que **el número del encabezado sea el número
de preguntas vivas** —las de la tabla sin tachar más las escritas en prosa—, que ninguna esté viva
y contestada a la vez, y que **toda contestada diga qué se hizo** con la respuesta: una tachada sin
rastro hace creer que se aplicó algo que nadie puede verificar.

Sabotajes: dejar el encabezado viejo → roja; agregar una pregunta sin actualizar el número → roja;
quitarle a una contestada el rastro de lo hecho → roja. **El tercero no mordió al primer intento**
porque dejé otra marca en la misma fila; lo repetí quitándolas todas y mordió. Un sabotaje
incompleto no prueba que la prueba sea débil, pero tampoco prueba nada.

**4.356 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-302 · El hallazgo de ayer, convertido en trinquete

GOS-301 midió y dejó un hallazgo que **nada mantenía**: el filtro de empresa escrito como
`(? = 1 OR organization_id IS ?)` impide usar el índice. Medir una vez no sirve de nada —es el
mismo problema que la herramienta de cifras sucias describe en su propio encabezado—, así que lo
que faltaba era el trinquete.

De las cuatro consultas calientes del sistema, el plan dice:

```
bitácora · lista        ->  SCAN audit_log + TEMP B-TREE FOR ORDER BY
despachos · lista       ->  SCAN ct_dispatches
balance de prueba       ->  SEARCH USING INDEX idx_acc_vou_stat
facturas sin asentar    ->  SEARCH USING INDEX idx_fe_documents_org
```

**Y eso corrige algo que yo había dicho a medias ayer.** Las dos que usan índice llevan
`organization_id IS ?` a secas y **también fallan cerradas**: la garantía viene de la guarda del
servicio —`alcance()` se niega sin empresa y rechaza al operador que cruza— y no de la forma del
WHERE. O sea que la forma con `OR` no es la única manera de fallar cerrado, y el día que los 18 ms
importen hay salida sin aflojar nada.

El trinquete es **por nombre y no por número**: exige que las dos que barren sigan siendo esas dos.
Si una deja de barrer hay que sacarla de la lista; si aparece una nueva, es una decisión y no algo
que pase inadvertido. Con un número, arreglar una y romper otra deja el total igual.

Y comprueba tres cosas más: que las consultas copiadas **sigan existiendo en su archivo** —una
copia desfasada mide otra cosa—, que el detector reconozca un barrido de verdad, y que no acuse a
una consulta que sí usa índice.

### Mi defecto, y es la segunda vez

Saboteé el archivo de prueba **nuevo** y lo «restauré» con `git checkout --`. Git no restaura lo
que no conoce: el sabotaje se quedó aplicado y la prueba siguió roja después de restaurar. **Ya me
había pasado en esta sesión.** Lo deshice a mano, y al deshacerlo cambié la entrada equivocada
—dos consultas tenían la misma forma de argumentos y mi reemplazo tomó la primera—, así que hubo
que corregir dos veces. La lección quedó escrita dentro del propio archivo, donde la va a leer
quien lo sabotee la próxima vez.

**4.352 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-301 · Lo que esta base hace con el volumen de un año, medido

El documento del servidor propio decía, en «lo que no cubre»: «el rendimiento con volumen real.
**Nunca he visto esta base con el volumen de un año de operación.**» Eso es una ignorancia que se
puede quitar sin preguntarle nada al dueño, y conviene quitarla **antes** de migrar: una consulta
que tarda ocho segundos con un año de datos se descubre el día que alguien abre el balance, con la
operación andando.

`herramientas/volumen-de-un-anio.js` siembra una base nueva —nunca la de desarrollo— con un año de
operación de las tres empresas y mide las consultas más pesadas.

```
un año  (780 facturas, 260 asientos, 3.124 de bitácora)  ->  nada pasa de 1,2 ms
diez años (7.800 facturas, 31.204 de bitácora)           ->  la peor, 18 ms
```

### El hallazgo, y es una característica del sistema

El filtro de empresa escrito como `(? = 1 OR organization_id IS ?)` —la forma que este repositorio
eligió para que falle cerrado **por los parámetros** y para que la detectora de fugas pueda leerlo
en el texto— **impide usar el índice**:

```
(? = 1 OR organization_id IS ?)   ->  SCAN audit_log + TEMP B-TREE FOR ORDER BY
organization_id IS ?              ->  SEARCH audit_log USING INDEX idx_audit_org
```

Son **162 consultas** con esa forma. **No las reescribí**, y el motivo es explícito: el costo hoy
son 18 ms en la tabla más grande, y cambiarlas sacrificaría la propiedad por la que se eligió esa
forma. Queda medido, con el punto en que empezará a doler —la bitácora crece con cada acción, y a
unas 780.000 filas esa consulta rondaría medio segundo por página— y con la salida escrita para
cuando llegue.

### Dos correcciones a mi propia medición, las dos antes de reportar nada

**La primera medición no medía nada.** Sembré facturas y **cero asientos**, así que el balance de
prueba —la consulta más pesada, la que recorre todas las líneas de todos los comprobantes— se midió
sobre un libro **vacío** y dio 0,1 ms. El número parecía excelente justamente porque no había nada
que sumar.

**Y mi primer «hallazgo» era de mi propia sonda.** Medí la bitácora con `ORDER BY id DESC`, dio un
salto de 12× por 10× de filas, y el plan de consulta confirmaba el B-tree temporal. Parecía el
defecto. Fui a mirar la ruta **antes de arreglar nada**: el sistema ordena por `ts DESC`, que el
índice sí cubre. Medir una consulta que uno mismo escribió y reportarla como defecto del código es
la forma más fácil de inventar trabajo. La sonda se quedó, **marcada como que no es la del
sistema**, porque muestra lo que cuesta ordenar por una columna sin índice.

Y lo que la herramienta **no** cubre queda dicho: concurrencia, red, PostgreSQL, y tiene ruido de
orden —medido: la página profunda de la bitácora sale más rápida que la primera porque corre
después—. Sirve el orden de magnitud y cómo crece, no la cifra exacta.

**4.348 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-300 · El barrido completo no encontró fugas, y encontró otra cosa

Completé el barrido de GOS-299: **toda** lectura por id sobre una tabla con columna de empresa,
no solo las que tenían lista pareja.

```
83 tablas con columna de empresa
31 lecturas por id sobre ellas
 4 sin señal de acote  ->  LAS CUATRO FALSAS: leen `users` para resolver un nombre
```

**Cero fugas.** La disciplina de alcance se sostiene en todo el sistema, y eso también hay que
decirlo: es el quinto barrido seguido sin hallazgo de fuga. Las exportaciones —la otra forma de
la misma idea, porque vuelcan una tabla entera— **también van acotadas**: la de auditoría lleva el
filtro escrito y la del extracto contable lo deriva del usuario.

### Pero al mirar la cuarta apareció algo que no estaba anotado

`GET /quotes/leads/:id` lee el lead por id sin filtro, y el motivo es que **`quote_leads` no tiene
columna de empresa**. No estaba anotado en ninguna parte —ni en la cola, ni en la detectora de
deuda heredada— así que no es una deuda conocida: es un punto ciego.

Consecuencia medida: quien pueda ver un lead ve los de las **tres empresas** —compañía, contacto,
correo, teléfono, destino, producto y cantidad—. Es la cartera comercial del grupo entera. Y no
tiene solución obvia: el lead entra **por el portal, sin usuario**, así que no hay de quién
deducir la empresa al recibirlo. Queda como **P46**, con las tres salidas nombradas; una de ellas
—«la bolsa de leads es del grupo a propósito»— es una respuesta válida, pero hoy nadie la ha dado:
está así por omisión.

### Y una inconsistencia de protección de datos, dicha sin adornos

El intake **se niega a recibir un lead si no hay clave de cifrado**, y guarda el formulario entero
cifrado. Pero `contact_name`, `email` y `phone` se guardan **en claro** en sus propias columnas,
con los mismos valores que van dentro del blob. Para esos tres campos el cifrado **no protege
nada**.

No es un descuido sin motivo: esas columnas son las que permiten listar y buscar leads, y un blob
cifrado no se puede buscar. Es el intercambio clásico, **tomado sin decirlo**.

**No lo resolví**, y el motivo es que las dos salidas cambian cosas distintas: cifrarlos rompe la
búsqueda y el listado; dejarlo así exige aceptar que la guarda no cubre esos tres campos. Es dato
personal de un tercero, así que la elección es del dueño —**P47**—. Lo que sí hice es que nadie
vuelva a leer ese código creyendo que el lead entero está protegido: la nota está al lado de la
escritura, con los dos caminos y sus costos.

**4.348 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-299 · La tercera puerta a la misma galería

Barrí el patrón que GOS-298 destapó —**una lista acotada y un detalle abierto sobre la misma
tabla**— en todas las rutas del sistema. Tres candidatos, **uno real**:

```
routes/media.js      GET /match/:category   sobre media_assets   ·  REAL
routes/clients.js    GET /:id               sobre clients        ·  falso positivo
routes/firmas.js     GET /resumen/...       sobre users          ·  falso positivo
```

**El real es la tercera puerta a la galería.** GOS-297 cerró la lista, GOS-298 el detalle, y ésta
seguía leyendo la biblioteca entera por categoría. Tres puertas al mismo cuarto, cerradas de a una
por ciclo, y **las dos veces fue mi propio arreglo el que quedó incompleto**.

**Su comentario decía «smart matching for SCO/FCO», y no era verdad.** Si alimentara los
documentos quedaría abierta, como `bind-preview` —ésa es la otra mitad de la respuesta 9—. Lo medí
en vez de creerle: su **único** consumidor es `MediaCenterModal`, que es un **selector** —el
usuario elige una imagen— y que además está **exportado y nadie lo importa**. Una puerta de la
galería cuyo único usuario es código muerto.

**Se acotó en vez de borrarse.** Borrar una ruta que alguien puede estar por cablear es una
decisión sobre el producto; cerrarla es la regla que el dueño ya dio.

### Los dos falsos positivos, para que no se vuelvan a revisar

- **`clients.js`**: `clients` no tiene columna de empresa —deuda conocida de la Fase 5— y el
  acote del portal está explícito, con su razonamiento: la guarda va **antes** de la consulta
  justamente para que el código de error no revele qué ids existen.
- **`firmas.js`**: el `FROM users` que casó mi expresión es incidental —resuelve nombres de
  firmantes— y el manejador comprueba el permiso del módulo.

### Lo que queda nombrado, no borrado

`MediaCenterModal` está exportado y nadie lo importa. No lo borro de rebote: puede ser una pantalla
a medio cablear, y eso es decisión del dueño, no efecto colateral de cerrar una fuga. Queda aquí
escrito para que no se descubra otra vez de casualidad.

**4.348 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-298 · La regla de ayer se saltaba adivinando un número

GOS-297 acotó la **lista** de la galería a quien cargó cada imagen, y dejó el **detalle** leyendo
por id a secas. O sea que la regla del dueño se saltaba poniendo el id de la imagen ajena en la
URL: `GET /media/:id` la devolvía entera, con su nombre original, su categoría y su URL pública.

Es **el mismo patrón que el propio GOS-297 encontró** —dos puertas al mismo cuarto con cerraduras
distintas— ahora dentro del mismo módulo, un ciclo después y puesto por mí. Lo busqué porque el
hallazgo de ayer lo sugería: si hay una lista acotada, hay que mirar el detalle.

Ahora el detalle lleva el mismo filtro, escrito dentro de la consulta, y responde **404 y no
403**: decir «no tiene permiso» ya revela que esa imagen existe y que alguien la cargó.

### Lo que queda abierto a propósito, con su motivo

- **`GET /bind-preview`** elige imágenes por categoría y producto para ponerlas **dentro de los
  documentos**. Es literalmente la otra mitad de la respuesta 9 —«el resto solo recibir las
  imágenes en los documentos que emiten»—, así que acotarla rompería lo que el dueño pidió que
  funcionara.
- **`GET /proxy`** recibe una URL, no un id: no lista ni busca nada de la galería, y tiene sus
  propias guardas de host.
- **Las escrituras** siguen gobernadas por `requireMediaWrite`. La respuesta 9 habla de quién
  **ve** la galería; quién la edita es otra pregunta y no se decide de rebote.

### La prueba mide las dos direcciones

Un 404 para la ajena, y **200 para su dueño, para el superusuario y para el perfil de medios**.
Sin la segunda mitad, un detalle que devolviera 404 siempre pasaría la primera y rompería el
módulo entero. Sabotajes: volver a leer por id a secas → roja; negárselo a todos → roja.

**4.347 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-297 · Había dos galerías de imágenes, y la regla del dueño estaba en una

Fui a revisar un pendiente que la auditoría daba por «decisión tomada, pendiente de aplicar».
**Esa nota estaba desactualizada** —la decisión se aplicó en GOS-141— pero al medirlo apareció
algo que nadie había visto: **hay dos bibliotecas de imágenes**.

```
image_library  ·   4 columnas, clave -> archivo    ·  acotada en GOS-141
media_assets   ·  33 columnas, el Media Center     ·  SIN ACOTAR
```

En el Media Center, `uploaded_by` y `visibility` existen desde el principio y **ninguna consulta
las usaba para filtrar nada**: cualquiera con acceso al módulo veía todo lo que cargó cualquiera.
Dos columnas más del patrón de GOS-92, y justo las que la **respuesta 9** del dueño necesita.

### Cómo se cumplieron las dos mitades de la respuesta

«Esta galería solo **algunos perfiles** deben tener acceso. El resto solo recibir las imágenes en
los documentos que emiten, pero la galería **solo quien la carga y el super usuario**.»

La primera mitad ya estaba: el acceso al módulo exige rol de medios o la función. La segunda
faltaba, y se aplicó así: **cada quien ve lo que cargó**, y el perfil de medios y el superusuario
ven la biblioteca entera.

**El segundo no es un gusto, es medido:** `PerfilDeImagenes` arma el perfil de un producto
**eligiendo del catálogo**, y ese perfil es justamente lo que pone las imágenes *dentro de los
documentos* —la otra mitad de la respuesta—. Acotar por autor a secas la dejaría sin candidatas y
rompería la mitad que el dueño quiere que funcione. Queda como **P45** para que lo confirme, no
asumido en silencio.

### Mi defecto, y lo encontró una restricción de la base

**Comparé el autor contra el id, y la columna guarda el nombre de usuario.** `uploaded_by` es
`TEXT NOT NULL` y la carga escribe `req.user.username` en sus cuatro sitios. En producción mi
filtro **no habría casado con nada**: la galería habría salido **vacía** para todo el que no sea
perfil de medios — pantalla en blanco en su peor forma, porque parece una regla aplicada.

Y **mi propia prueba pasó**, porque sembré el id en esa columna: la siembra y la aserción
compartieron el mismo malentendido, que es el defecto que ya me costó un ciclo entero en GOS-277.
Lo cazó la restricción `NOT NULL` al reventar otra prueba y obligarme a mirar el tipo.

**Y esa otra prueba también estaba mal.** Afirmaba que una imagen sin autor la ve solo el
superusuario, copiando el razonamiento de GOS-141 —que es de la **otra** biblioteca, donde la
columna se agregó después—. Acá la columna es NOT NULL desde el principio, así que esa fila no se
puede crear. Quedó reescrita como comprobación de la **premisa**: si alguien hiciera la columna
nullable, el filtro por autor dejaría filas invisibles para todos y la suite se pone roja en vez
de descubrirse con una imagen perdida.

**4.346 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-296 · Un trinquete sobre mi propio error recurrente

### Primero, un barrido que no dio nada, y se dice

Barrí las **escrituras sobre un documento que no comprueban su estado** —la familia de los
defectos 53, 54 y 56 de la auditoría—. De **138 `UPDATE` sobre las 94 tablas con columna de
estado**, el detector marcó 44, y después de excluir las listas `SET` interpoladas —que pueden
estar cambiando el estado y el detector no lo ve— quedaron 28. Revisé las de más valor y **todas
eran legítimas**: la huella escrita justo después de crear, una transición que sí cambia el
estado, un vínculo entre cotización y documento.

Lo que sí quedó claro es una **inconsistencia de disciplina**, no un defecto: en varios sitios la
sentencia deriva su propio filtro de **empresa** —con el comentario «una guarda vecina se borra en
un refactor»— y para el **estado** se apoya justamente en la guarda vecina. El riesgo es una
carrera entre dos peticiones, estrecho pero real. Queda nombrado y medido, sin tocar 28
sentencias por un riesgo que no se está materializando.

Es el cuarto barrido seguido sin hallazgo. Eso también es información: la superficie de
integridad financiera que puedo alcanzar **sin respuestas suyas** está prácticamente agotada.

### Lo que sí construí: el trinquete que reemplaza acordarme

Tres veces seguidas tuve que **acordarme** de agregar una fuente nueva a la lista del cierre de
período:

- **GOS-283** lo descubrió: cerrar el mes dejaba los documentos sin asentar de ese mes fuera del
  libro **para siempre**, porque asentarlos después se niega con `PERIODO_CERRADO`.
- **GOS-292** agregó dos fuentes (anticipo del cliente y su abono).
- **GOS-295** agregó dos más (anticipo de flete y su legalización).

Las tres veces me acordé. **La cuarta puede que no**, y entonces el hueco se reabre sin que nada
avise. Acordarse es exactamente lo que un trinquete reemplaza.

`tests/toda-fuente-entra-al-cierre.test.js` exige que **toda función `…SinAsentar` esté llamada
dentro de `cerrarPeriodo` con `{ mes, limit: TOPE }`**, y que todas acepten el filtro `mes` —sin
él, el cierre contaría pendientes de otros meses y quedaría bloqueado para siempre, que es el
defecto contrario y también malo—.

Tres sabotajes, tres rojas: una fuente sacada de la lista, **una lista nueva que nace sin entrar
al cierre** —el caso que importa— y una lista que pierde el filtro de mes. Y el detector se mide
a sí mismo, porque una lista vacía es también lo que devuelve un detector roto.

**Lo que NO exige**, a propósito: que toda fuente del catálogo tenga lista de pendientes. Hay
fuentes legítimas sin ella —`NOMINA`, `LIQUIDACION_PORTUARIA`— porque nada las alimenta todavía,
y exigírselo sería un aviso que salta siempre.

**4.342 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-295 · El anticipo de flete llega al libro

GOS-294 le dio el ciclo que su esquema declaraba y lo dejó fuera de la contabilidad, igual que
GOS-291 dejó el del cliente. Es **plata que sale** al transportador y el libro no se enteraba.

**Los dos momentos, y por eso dos fuentes:**

```
DESEMBOLSAR  ->  sale plata del banco y nace un DERECHO contra el transportador,
                 que debe el soporte del gasto
LEGALIZAR    ->  ese derecho se cancela contra el COSTO del flete
```

Es el **espejo** del anticipo del cliente, y por eso el papel de línea es otro: aquél crea un
**pasivo**, éste un **activo**. Archivar los dos bajo el mismo nombre es el mal etiquetado que la
lista cerrada de papeles existe para evitar, así que entró `ANTICIPO_ENTREGADO`, que aparece en
las dos fuentes con el lado que le ponga cada regla: al desembolsar nace, al legalizar se cancela.

**Solo entra al libro lo DESEMBOLSADO.** Un anticipo solicitado o aprobado no movió plata, y
asentarlo sacaría del banco un dinero que no ha salido. Y hay prueba de que la legalización **no
toca bancos**: no mueve plata, lo que cambia es que ese dinero deja de ser un anticipo y pasa a
ser costo. Una línea de banco ahí sacaría del banco una plata que ya salió.

**Y otra vez lo primero fue el cierre de período.** Es la tercera fuente que se agrega a esa
lista, y el motivo es siempre el mismo: la fuente que no esté ahí queda fuera del libro para
siempre el día que se cierre su mes. La prueba cierra septiembre con un anticipo de flete
pendiente y exige que el cierre se niegue nombrándolo.

Con esto, los dos anticipos del sistema —el que entra del cliente y el que sale al
transportador— están completos de punta a punta: se registran, cambian de estado con quién y
cuándo, se cruzan contra su documento y llegan al libro. Lo que falta para que las cifras salgan
de verdad son las **reglas de cuentas**, que esperan a **P29**.

**4.339 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-294 · El anticipo de flete no se podía aprobar ni desembolsar

Medido antes de escribir una línea: **cero `UPDATE ct_advances` en todo el código.** El anticipo
nacía con `status: 'SOLICITADO'` y nada volvía a tocarlo nunca. Las columnas `approved_by`,
`approved_at` y `disbursed_at` existen desde el principio y **ninguna consulta las escribía**.

### Las tres consecuencias

1. Un anticipo de flete **no se podía aprobar ni desembolsar**: quedaba solicitado para siempre.
2. `advancesByCarrier` cuenta la antigüedad desde `disbursed_at`, y esa fecha era siempre nula:
   **el aviso de 30 y 60 días no se disparaba jamás.** Un aviso que no puede dispararse es peor
   que no tenerlo, porque alguien cree que algo se está vigilando — ya pasó dos veces acá.
3. GLV le entrega plata al transportador y el sistema registraba solo la **solicitud**, no la
   salida.

Medido después del arreglo: un anticipo de 1.800.000 desembolsado hace 70 días y sin legalizar
aparece como **vencido a más de 60 días**, donde antes el consolidado reportaba cero por mucho
que se debiera. Y uno de hoy **no** sale como vencido, que es la otra mitad: un aviso que salta
siempre se aprende a ignorar.

**El ciclo no lo inventé:** lo declara el propio esquema —`requested_at`, `approved_by`,
`approved_at`, `disbursed_at`, `settled_value`—. Lo que no se toca es el tope de quién aprueba
cuánto, que ya vive en el módulo de autoridad.

Dos reglas que sí van con esto y no son invento: **quien pidió el anticipo no lo aprueba** —es
plata que sale, y una sola persona pidiendo y aprobando es la combinación que la separación de
funciones existe para impedir— y **el desembolso no acepta fecha futura**, porque una plata que
no ha salido no empieza a envejecer. En la pantalla, legalizar queda **deshabilitado** hasta que
haya desembolso: no se legaliza plata que no ha salido.

### Lo que no se pudo medir por conducta, y se dice

El filtro de empresa dentro de los dos UPDATE es **inmedible por conducta**: lo saboteé y la
prueba siguió verde, porque la lectura de arriba ya responde «no existe» antes de llegar a la
escritura. Es defensa en profundidad, igual que en GOS-282, y queda medido **por forma** —con
sabotaje que lo confirma— en vez de fingir que una prueba de conducta lo cubre.

### Lo que las detectoras cazaron, y mis dos defectos

**La deuda de alcance heredada creció** por `legalizacionesDe`, que decía «el filtro va por el
anticipo, que ya vino acotado». Eso es el vecindario otra vez, y lo que lista son los soportes de
plata entregada a un transportador. Ahora el filtro va escrito dentro, unido al padre.

**Adiviné dos formas en vez de leerlas**, y cada una costó una corrida: `advanceBalance` devuelve
el **saldo** y no el estado ni el autor —las cuatro llamadas respondieron «TRANSICION_INVALIDA
desde undefined»—, y el consolidado devuelve la transportadora en `carrier`, no en
`carrier_name`, así que dos pruebas fallaron con los datos **correctos** delante. Es la octava y
la novena vez en esta sesión.

**Y un filtro sin calificar**: `users` también tiene `organization_id`, así que la consulta
nueva respondió «ambiguous column name» — en tiempo de consulta, no al preparar, así que solo se
vio al correr el suite completo.

### Lo que queda nombrado

Los anticipos de flete **siguen sin llegar al libro**, igual que estaban los del cliente antes de
GOS-292: son los mismos dos momentos —desembolsar es plata que sale, legalizar la cruza contra el
costo del flete— y es el siguiente paso natural.

**4.334 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-293 · Tres cifras en blanco donde el servidor sí había calculado

Primero el estado de los frentes, verificado y no recordado: **los endpoints sin pantalla quedan
en uno** —`PATCH /users/:id/active`, que es la pregunta **P28** y espera respuesta del dueño— y
los trinquetes de módulos y cobertura están en verde. El frente de «terminar los módulos
existentes» está, por esa medida, cerrado.

Así que fui al reverso: **campos que la pantalla LEE y el servidor nunca devuelve**, que es la
pantalla en blanco en su forma más engañosa —la etiqueta está puesta y la cifra no—.

### El defecto

El panel de capacidad de transporte de ganado leía `area_per_head_m2`, `head_capacity` y
`required_area_m2`. `vehicleCapacity` **no devuelve ninguno de los tres**:

```
30 m², bovino pesado  ->  servidor: 23 cabezas máximo, 18 recomendadas, 1,3–1,6 m²/cabeza
                          pantalla: tres casillas VACÍAS, con sus etiquetas puestas
```

Lo que escondía es cuántos animales caben en un camión, que es una regla de bienestar animal con
su cita normativa, no un dato de adorno. Ahora muestra **las dos capacidades** —el máximo y la
recomendada son decisiones distintas y quedarse con una esconde la otra—, el área por cabeza como
**banda**, que es como la norma la expresa, y la **fuente** con el aviso de si está verificada.

### La herramienta del barrido NO se promovió a prueba, y el motivo es el importante

Tuvo **cuatro falsos positivos por huecos míos**, y cada uno me costó una vuelta de verificación:

1. claves que el servidor **asigna** con `=` en vez de declarar (`n.cumplimiento_pct = …`);
2. forma **abreviada** en el objeto devuelto (`res.json({ upcoming_eta })`);
3. **alias de SQL sin la palabra `AS`** (`SELECT t.title task_title`);
4. campos que la pantalla **envía** en un formulario, no lee.

De **41 sospechosos iniciales** quedaron 9, y de esos uno era real. Un detector así no se puede
dejar puesto: con falsos positivos se desactiva en una semana, y entonces tampoco caza el de
verdad. Queda como herramienta de un solo uso, con sus cuatro huecos escritos, en vez de como
trinquete que daría una lista que nadie mira.

Lo que sí queda defendido con prueba y sabotaje es el defecto concreto: que la pantalla lea los
nombres reales, que muestre las dos capacidades, y que ninguno de los tres nombres inventados
vuelva.

### Dos cosas menores que quedan anotadas y medidas

`ModulePanels.jsx` tiene una **red sobre un nombre inventado** —`?? datos?.annual_plans`— que es
el patrón que ya corregí en GOS-169: si el nombre bueno cambiara, la red haría que la lista
saliera vacía en vez de fallar. Y `from_status`/`to_status` se leen con guarda, así que degradan
en silencio. Ninguno de los dos es un defecto saliendo hoy; quedan nombrados para no volver a
descubrirlos de casualidad.

**4.326 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-292 · El anticipo del cliente llega al libro

GOS-291 lo construyó y lo dejó **fuera de la contabilidad**: la plata entraba al sistema y el
libro no se enteraba. Es el mismo hueco que tuvieron las cuatro fuentes anteriores antes de
GOS-267 a GOS-270, y cerrarlo en el ciclo siguiente evita que se quede años así.

**Son dos hechos y por eso dos fuentes:**

```
RECIBIR el anticipo    ->  entra plata y nace un PASIVO con el cliente
ABONARLO a la factura  ->  ese pasivo se cruza contra la cuenta por cobrar
```

Con una sola fuente la segunda saldría con los lados de la primera —el mismo motivo por el que la
caja menor se partió por dirección—. Y **sin la segunda, el pasivo con el cliente quedaría abierto
en el libro para siempre** aunque la factura ya estuviera cobrada.

`ANTICIPO_RECIBIDO` es un papel de línea **nuevo** y no se reusó `ANTICIPO_APLICADO`: recibir
crea el pasivo y abonar lo cancela, y archivar el primero bajo el nombre del segundo es el mal
etiquetado que la lista cerrada de papeles existe para evitar, igual que `INGRESO` existe aparte
de `SUBTOTAL`. Las **cuentas** las sigue decidiendo el contador con sus reglas.

Hay prueba de que el asiento del abono **no toca la cuenta de bancos**: cruzar un anticipo es una
reclasificación, no un pago, y una línea de banco ahí diría que entró plata dos veces.

**Y lo primero que hice fue agregarlas a la lista del cierre de período.** Sin eso, cerrar el mes
dejaría un anticipo recibido fuera del libro para siempre: es el defecto de GOS-283, y **una
fuente nueva lo reabre si no se agrega a esa lista**. La prueba cierra octubre con un anticipo
pendiente y exige que el cierre se niegue nombrándolo.

### Tres detectoras del repositorio volvieron a hablar, y las tres tenían razón

1. **El trinquete de la pieza compartida** exigía «exactamente cuatro» usos y se puso rojo. Lo que
   cambió no es la regla: los dos paneles nuevos **no repiten la tabla**, van por un componente
   compartido que usa la pieza una vez para los dos. Así que la prueba dejó de contar paneles y
   pasó a medir la propiedad que importa: que **ningún** sitio que contabilice mande la fecha por
   su cuenta. Puse el piso en seis, la prueba dijo que eran cinco —seis paneles, cinco sitios de
   código— y lo corregí con el motivo escrito.
2. **El detector de campos de pantalla** acusó a `Pendientes` de leer `advance_code`. Su ventana
   iba hasta la lista de pestañas, y mis paneles nuevos —declarados entre medias— cayeron dentro.
   El límite pasa a ser la siguiente declaración de función, que es lo que la prueba dice medir:
   **una ventana que crece con el archivo mide cada vez otra cosa.** Comprobado con sabotaje que
   sigue cazando un campo inventado.
3. Y los dos trinquetes de pantalla exigieron los dos paneles nuevos en el mismo ciclo que las
   rutas, como debe ser.

**4.323 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-291 · El anticipo del cliente, que estaba contestado y sin construir

Primero un barrido que no dio nada, y se dice: de los candidatos que quedaban de GOS-289
—cifras leídas de un objeto que llega en la petición— **los cuatro eran falsos positivos**. Los
topes de descuento comercial los configura un administrador, el mapeo de documentos es una fila
de la base, y el total de una oferta se calcula en el servidor con el precio del catálogo. La
familia está agotada, y seguir cavando ahí habría sido gastar un ciclo en nada.

Lo que sí apareció al mirar: **la respuesta C1 del dueño está contestada y sin construir.**
Medido antes de escribir una línea: ni `fe_documents`, ni `clients`, ni `commercial_quotes`
tienen una sola columna de anticipo, abono o saldo, y **no existe ninguna tabla de pagos ni de
cobros**. `ct_advances` son los anticipos que GLV le paga al TRANSPORTADOR —plata que sale—. El
anticipo del cliente —plata que entra— no estaba en ninguna parte, así que el sistema **no podía
decir cuánto debe un cliente**.

### Lo que se construyó, con la regla del dueño y no la mía

«Se factura completo, se abona saldo en factura o anticipo y se deja saldo pendiente… pero **la
factura es total**. Siempre abonamos anticipo y se emite nota adjunta con el saldo pendiente y
soportes de anticipos.»

- **La factura no cambia de total.** Es literal de la respuesta y además es lo correcto ante la
  DIAN: un anticipo no reduce la base gravable, se cruza como abono. Hay prueba de que el total
  guardado no se toque.
- **El saldo se deriva, nunca se guarda.** Una columna de saldo es una segunda verdad que se
  desincroniza —ya se pagó ese defecto con la lista de documentos sin asentar—. Reversar un
  abono devuelve el saldo por construcción.
- **El soporte es obligatorio.** La nota tiene que llevar «soportes de anticipos»: sin la
  referencia del comprobante, el abono no se sustenta ante un revisor.
- **No se cruza moneda distinta** (P40), **no se abona más de lo que hay ni más de lo que falta
  por cobrar** —abonar de más deja la factura con saldo negativo, que no es un saldo— y **el
  anticipo de un cliente no abona la factura de otro**.
- **Revertir exige motivo escrito y no borra la fila:** queda reversada con autor y fecha.

Las dos comprobaciones de tope van **dentro de la misma transacción** que escribe el abono:
fuera de ella, dos abonos simultáneos leerían el mismo disponible y pasarían los dos.

### Un hallazgo estructural del camino

**`fe_documents` no tiene `client_id`:** la factura electrónica lleva el nombre y el NIT como
texto y **no apunta al expediente del cliente**. Lo descubrí cuando mi primera versión comparó
`client_id` y falló siempre, porque esa columna no existe. Son dos nociones del mismo cliente en
paralelo. El cruce se hace por **NIT normalizado con el mismo utilitario que usa el resto del
sistema** —no con una normalización mía, que es como dos partes dejan de coincidir— y una
factura sin NIT **no recibe abonos**: adivinar por el nombre es como se le acredita a una empresa
lo que pagó otra con el nombre parecido. La llave foránea es una migración sobre facturas ya
emitidas y queda anotada.

### Cinco detectoras del repositorio cazaron mi módulo nuevo

Y es exactamente para lo que están. Ninguna se aflojó:

1. **El arnés de pruebas no montaba la ruta nueva** — montada.
2. **Clave UNIQUE con columna nullable:** dos NULL no chocan en SQLite, así que dos anticipos con
   el mismo código coexistirían. Cerrada con dos índices parciales, como las cinco contables de
   GOS-273, y anotada en el inventario con su motivo.
3. **Deuda de alcance heredada:** `client_advance_applications` no tiene columna de empresa, y
   mis tres consultas se apoyaban en que el padre ya estaba comprobado —«salvado por el
   vecindario»—. Las tres llevan ahora el filtro escrito dentro, unido a su padre, y el UPDATE de
   la reversión **se acota por sí mismo**.
4. **Suma de dinero en SQL.** Acá sí ajusté la detectora, y con una condición: `*_minor` es un
   ENTERO de unidades menores y la suma de enteros es exacta en cualquier motor, que es
   justamente lo que el detector existe para proteger. **No se ensancha sin cerrar el hueco:** se
   agregó una prueba que comprueba contra el esquema vivo que las **28** columnas `*_minor` son
   enteras, así que una declarada REAL pone la suite roja en vez de colarse por la exención.
5. **Pantalla:** los dos trinquetes marcaron los cinco endpoints nuevos sin pantalla, así que la
   pantalla entró en el mismo ciclo —pestaña de finanzas, no módulo nuevo, porque un módulo nuevo
   nace sin conceder y aparece en blanco—.

### Mis defectos del ciclo

**Una aserción que siempre pasaba.** Al ajustar la detectora escribí un «marcador» con forma de
prueba que no medía nada —`!x === false || true`—. Lo reemplacé por la medición de verdad: el
detector se comprueba **a sí mismo** antes de juzgar a nadie, con cuatro casos, y hay sabotaje de
que una exención demasiado ancha lo pone rojo.

**Backticks dentro de una plantilla de JavaScript**, en un comentario SQL que citaba una clave:
rompió la cadena entera. Es el mismo tropiezo que ya tuve con los `//` dentro de SQL, en otra
forma.

Y tres choques con el esquema por no leerlo antes: `clients` no tiene `nit` —es `tax_id`—, no
tiene `organization_id` —es deuda conocida de la Fase 5, así que la cartera es del grupo— y
`fe_documents` no tiene `client_id`.

**4.317 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-290 · El plan de estiba metía en el contenedor lo que no cabe

Siguiendo el barrido de GOS-289 —cifras leídas de un objeto que llega en la petición—, el
detector marcó `profile.max_weight_kg` en el planificador de estiba. **Ese era falso positivo:**
el perfil del equipo sí sale del catálogo. Pero al leer la función apareció algo peor.

`fitNewLayer` **no comprobaba nada**: abría una capa y devolvía una ubicación, pasara lo que
pasara. Reproducido por la ruta real, con un 40HC de 12,03 × 2,35 × 2,69 m y 26.460 kg:

```
pieza de 15 m de largo  ->  ubicada en el contenedor 1, en x = 0
pieza de 30.000 kg      ->  ubicada en el contenedor 2
equipment_count: 2, las dos ubicadas
```

El plan decía «cabe en dos contenedores» cuando **ninguna de las dos cabe en uno**. Eso no es un
número de pantalla: es el plan de estiba y la cotización. Una pieza más larga que el contenedor
no entra, y una por encima del peso máximo la rechaza el terminal — y se descubre en el puerto,
con el barco esperando.

Y `tryFitLayer` decía `||`: la pieza «cabía» si entraba a lo largo **o** a lo ancho. Que el largo
alcance no mete una plancha de 2,85 m en un contenedor de 2,35.

Ahora una pieza que no cabe **no se ubica**, el equipo **no se abre** —contarlo haría que el plan
cobrara un contenedor que no transporta nada— y las piezas quedan en `sin_ubicar` **con el
motivo y las medidas**. No bloquea: una pieza fuera de medida es carga real, se mueve como
break-bulk o en flat rack, y bloquear obligaría a mentir en las medidas para poder cotizar.

Se admite la pieza **girada 90°**, que es lo que hace cualquier estibador y lo que el campo
`rotated` de la ubicación ya preveía, y la ubicación dice que va girada.

**Y el aviso llega a la pantalla**, que es la mitad que faltaba: `compute()` **descartaba la
respuesta** del cálculo, así que las piezas sin ubicar se perdían y el plan mostraba los
contenedores como si todo estuviera dentro. Ahora se guardan y se pintan **arriba del resumen**,
porque el resumen dice cuántos equipos y esa cifra se lee como «todo está ubicado».

### Tres sabotajes que no mordieron, y lo que costó medirlos

**Mi arreglo del `||` estaba sin medir.** Lo saboteé devolviendo el `||` y la suite siguió verde:
ninguna prueba pasaba por esa rama con una pieza que entrara en una dimensión y no en la otra.

El primer intento de construir el caso **tampoco mordió**, y el motivo de fondo es el mismo: las
piezas se ordenan por **volumen descendente**, así que la pieza ancha se procesaba primero,
cuando todavía no hay equipo abierto, y la rechazaba `fitNewLayer` sin pasar nunca por la rama
que yo quería medir. Para entrar por ahí, la pieza ancha tiene que tener **menos volumen** que la
que abre el equipo. Al tercer intento mordió.

### Y una prueba mía que estaba mal

Afirmé que una pieza de 1 m de largo y 2,85 de ancho no cabe, y el plan la ubicó **girada**. Y
tiene razón: de lado mide 2,85 × 1 y eso entra en 12,03 × 2,35. **El error era mi premisa, no el
código.** Quedó reescrita como lo que de verdad mide —una pieza que no cabe en ninguna de las dos
orientaciones— más su mitad contraria: que la que sí cabe girada se ubique, y se marque como
girada.

**4.305 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-289 · El precio del bulto salía de un número que mandaba el cliente

Barrido de las **columnas de configuración y de dinero que ninguna consulta lee** —el patrón de
GOS-92, donde tres de las cuatro columnas de las reglas de gasto estaban puestas y nadie las
miraba—. De **211 columnas** revisadas, **nueve** no aparecen en ningún archivo, ni del servidor
ni de la pantalla.

Y al ir a ver por qué, salió algo peor que una columna sin leer. `priceByPresentation` recibía
el **objeto** `presentation` y sacaba los kilos por unidad de ahí:

```
kg_per_unit: 1   ->  precio por unidad      3.000
kg_per_unit: 50  ->  precio por unidad    150.000
```

Cincuenta veces, con el mismo precio por tonelada, y nada que lo note. La pantalla manda la fila
del catálogo y **su propio comentario nombra el riesgo** —«un kilo por bulto escrito a mano es el
camino para cotizar un saco de 50 como si fuera de 5»— pero el servidor aceptaba cualquier
objeto, así que la garantía vivía en el cliente. Una garantía del cliente no es garantía: es el
mismo defecto que este repositorio ya cerró dos veces, con las cifras del asiento y con las de la
factura, y la regla es la misma —**las cifras salen del documento, no de quien pide**—.

Ahora, con el id, el servicio lee la presentación del catálogo y usa SUS kilos; si llegan otros,
manda el catálogo y **lo dice**, nombrando los dos números. Una presentación inactiva se rechaza:
un precio respaldado por algo que la empresa ya no vende no se puede defender después. El camino
del objeto suelto se conserva, marcado como `fuente: "peticion"`, y la pantalla muestra «NO
verificado contra el catálogo» en vez de presentarlo igual que uno respaldado.

### Las tres columnas del hallazgo, nombradas y no aplicadas

`packaging_cost`, `cost_currency` y `process_loss_pct` existen y nadie las leía. **Aplicarlas en
el precio sumaría el empaque dos veces**, porque el costeo ya lo recibe aparte como
`packagingCopT`. Dónde entra cada una es decisión del dueño, así que el servicio las **nombra en
la respuesta** y no las mete en el número. Queda como **P41**.

### Lo que el barrido dejó medido para los próximos ciclos

- `agro_products.requires_ica` · marcarla no hace nada. Es un permiso de autoridad sanitaria, así
  que la salida —bloquear la cotización, bloquear el despacho, o avisar— es del dueño: **P42**.
- `logistics_task_templates.requires_evidence` · mismo caso, y el precedente ya existe con los
  soportes de caja menor: **P43**.
- `meat_products.yield_pct` y los tres `*_pct` de NPK de `agro_products` · sin consulta que los
  lea. Los de NPK son composición del producto y no un control; el rendimiento de carne sí puede
  serlo, y queda anotado sin inventarle un uso.

### Verificación del orden de trabajo del ciclo

Los puntos 1 a 3 de `docs/SOPORTES_LEGALES_Y_FACTURACION.md` —la remisión, el diseño corporativo
por empresa y los adjuntos— están **hechos**, y el documento soporte de adquisiciones a no
obligados a facturar también: `services/purchaseSupport.js` con 39 pruebas. Lo que queda del
punto 4 es **Brasil (NF-e y NFS-e)**, y depende de decisiones del dueño, empezando por el
proveedor tecnológico: cada uno tiene su API y sus códigos de error, y construir contra uno
genérico produce una capa que no le sirve a ninguno.

**4.297 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-288 · Una tasa de tres decimales valía mil veces más, en silencio

Verificando los defectos 34 a 58 de la auditoría —el orden de trabajo del ciclo— contra el
código en vez de contra el documento. Los dieciocho están cerrados y lo comprobé con sondeos,
no leyendo prosa. Pero el sondeo del 46 destapó la **otra mitad** del mismo defecto.

`parseRate` garantizaba que «3.900» no se convirtiera en 3,9. Medido, lo que no garantizaba:

```
parseRate("5.421", { convention: "BRL" })  →  5421
```

5,421 reales por dólar es la tasa real del real; 5421 es mil veces esa. Con un **importe** la
convención resuelve la ambigüedad —en el real y el peso el punto es separador de miles— y es
correcto. Con una **tasa** las dos lecturas son plausibles y se diferencian en mil veces. Y dos
de los seis llamadores pasan `convention: currency`, así que la moneda del documento decide
cómo se lee el número que teclea una persona.

### Mi primera versión revertía una decisión ya tomada, y cuatro pruebas la pararon

Rechacé el caso ambiguo. **Cuatro pruebas se pusieron rojas**: ««3.900» en la tasa del documento
son tres mil novecientos», «la TRM 3.900 se lee como tres mil novecientos», y dos más. Eso no
era una creencia vieja: es la decisión de GOS-96, defendida a propósito. Las pruebas hicieron
exactamente su trabajo, que es pararme a mí.

Así que la lectura **no se toca**. Lo que se agrega es que la otra no desaparezca sin decir
nada: `parseRate` devuelve el valor decidido y, junto a él, el aviso de cuál era la otra
lectura y que se diferencian en mil veces. Quien no lo mire se comporta igual que antes.

**Bloquear no se puede desde ahí:** el rango de plausibilidad es de quien conoce el par
—`agribusiness` tiene el suyo, 100 a 50.000, y bloquea—. Esta función no sabe el par, así que
no puede decidir cuál lectura es la buena. Lo que sí puede es no callarse.

**Y el aviso viaja hasta la respuesta** de los dos servicios que reciben tasas de otra moneda.
Recogerlo y no devolverlo lo convertiría en un aviso que no avisa, que en este repositorio ya
costó dos defectos. Hay prueba de que llegue, no solo de que se emita.

**No avisa cuando no hay ambigüedad** —«1.085» en dólares, «1.234.567», «3900», «5,421» en
reales—, porque un aviso que salta siempre se aprende a ignorar.

### Dos negativos honestos del barrido

**Las 140 transacciones del sistema están todas invocadas.** `db.transaction(fn)` crea una
función y hay que llamarla; una creada y nunca llamada no ejecuta nada y parece atómica. No hay
ninguna. De paso, mi primer barrido marcó una «sospechosa» que era `db.transaction(` **dentro de
un comentario** — el mismo error de detector que ya cometí tres veces, cazado al mirar el
resultado en vez de creerlo.

**Las 12 afirmaciones de «el filtro de empresa va EN esta consulta» son ciertas**: las doce
tienen el filtro escrito cerca.

### Mi defecto del ciclo

Declaré `let avisoDeTasa` **dentro del `if`**, así que moría al cerrar el bloque y el `return`
no la veía. **Treinta y cinco pruebas** dijeron «avisoDeTasa is not defined». El intérprete lo
caza, pero solo al ejecutar: `node --check` pasa sin pestañear.

**4.292 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-287 · Tres notas desactualizadas, dos defectos reales, y un detector que las caza solas

Barrido sistemático de los comentarios que **afirman que algo no existe**, comprobados contra el
esquema vivo. De nueve afirmaciones reconocibles, **tres eran falsas**. Dos habían producido
defectos:

### 1 · «Qué me falta por radicar» salía vacío

`routes/control-tower.js` decía: «`ct_dispatches` no tiene columna de organización — es deuda de
la Fase 5». La tiene, y `ct_rndc_queue` tiene **la suya propia**, registrada en `tenantScope` con
el motivo escrito: `dispatch_id` es NULLABLE y de verdad llega nulo.

La consulta acotaba por la empresa de **quien creó el despacho**, con dos LEFT JOIN encadenados.
Sembradas dos filas de la propia empresa, la consulta veía **cero**: la de sin despacho porque el
LEFT JOIN deja el usuario en nulo, y la de con despacho porque `created_by` también puede ser
nulo.

La pantalla es «qué me falta por radicar», y vacío ahí se lee como «no hay nada pendiente». El
radicado del RNDC es con lo que el conductor responde en un puesto de control: creer que está
radicado cuando no lo está se descubre en la carretera.

### 2 · El aviso de placa duplicada se callaba

`services/entityCreate.js` tenía la misma nota vieja, y por eso unía a `users` por `created_by`.
Ese JOIN **no casa cuando `created_by` es nulo** —un despacho creado por una integración no tiene
autor—, así que el aviso de que la misma placa ya tiene un despacho sin cerrar hoy no salía. El
aviso existe porque un despacho duplicado produce un manifiesto ante el ministerio para un viaje
que nadie hizo.

Acotar por la columna lo hace además más exacto en la otra dirección: un duplicado capturado por
**otra persona de la misma empresa** es un duplicado igual.

### 3 · La tarea de aviso que no la veía nadie

`tenantScope` decía que «`tasks` no tiene columna de empresa propia». La tiene, y la tabla **ya
estaba registrada** como acotada. Lo pendiente no era la columna: era el repaso de las consultas.

Y el repaso destapó que dos escrituras —el aviso de un lead de cotización y el de revisión de
proveedor— creaban la tarea **sin estampar la empresa**. Con `tasks` acotada, una tarea de empresa
nula no la ve ninguna consulta acotada: medido, **ni su propio destinatario**. Los dos comentarios
de esas rutas advierten que «un aviso que cae en el vacío es peor que no tenerlo porque alguien
cree que se envió» — era justo lo que pasaba, por otro motivo del que describen.

La empresa se **deduce del destinatario**: la tarea es de la empresa de quien tiene que hacerla.
No decide la pregunta 12 del dueño ni cambia a quién se le asigna. Y cuando no hay destinatario se
**cuenta** en `silencios` en vez de perderse.

### Lo que de verdad vale de este ciclo: el detector

`tests/nota-que-afirma-se-comprueba.test.js` lee las afirmaciones con la forma «`tabla` no tiene
columna de empresa / organización / moneda» y las comprueba contra el esquema vivo. Encontrarlas a
mano funciona una vez; esto lo vuelve permanente.

Ignora a propósito las afirmaciones **citadas como ya corregidas** («acá decía que…»): sin eso,
cada corrección que explique lo que arregló se convertiría en un fallo. Me pasó tres veces en esta
sesión con otros detectores. Y exige haber reconocido **al menos ocho** afirmaciones: si la
expresión dejara de casar, la prueba quedaría verde sin medir nada.

**Y lo primero que cazó fue un error mío de ayer:** GOS-286 dejó en pie el encabezado «LA MONEDA:
`inventory_movements` NO TIENE COLUMNA DE MONEDA» justo encima de mi propia corrección.

### Mis defectos del ciclo

Tres respuestas 400 y un 401 seguidos por **inventarme la forma de la petición** del intake de
cotizaciones: entra por un puente con clave, los campos se llaman `empresa`, `contacto`, `tel`, y
`glv_code` tiene formato `GLV-COT-AAAA-NNNNNN` con un UUID de 36 caracteres. Todo estaba a una
lectura del enrutador. Es la séptima vez en esta sesión.

**4.288 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-286 · El costo que valora cada salida de inventario sumaba dos monedas

`currentUnitCost` llevaba escrito en un comentario: «`inventory_movements` no tiene columna de
moneda». **La tiene desde GOS-103.** El comentario se quedó, y mientras tanto la función sumaba
todos los movimientos de la bodega con el motor de dinero fijado en «USD».

Y una bodega **sí puede tener dos monedas**: declarar su moneda se puede repetir, así que una
que valoraba en dólares y pasó a pesos tiene movimientos de las dos. El promedio los sumaba en
el mismo renglón.

Esto no se queda en una pantalla: el número que sale de ahí es el `unit_cost` con el que se
valora **cada salida** de inventario, y entra como dato en el movimiento siguiente, así que se
arrastra hacia adelante. Medido con una bodega que pasó de USD a COP: el promedio daba
**2005** —diez dólares a 10 sumados con diez sacos a 4.000— cuando el costo en pesos es 4.000.

`/stock` ya separaba por moneda desde GOS-103. **La regla estaba escrita dos veces y se
arregló una sola**, que es el defecto más repetido de este repositorio.

Ahora se promedia solo la moneda en la que esa bodega valora hoy; los movimientos de otra
quedan fuera **y se cuentan en la bitácora**, junto con la moneda usada y si el costo salió del
estándar. Un costo calculado excluyendo movimientos en silencio es el mismo defecto en otra
forma: después nadie puede explicar de dónde salió la cifra.

Los movimientos **sin** moneda —anteriores a la columna— entran solo cuando la bodega tampoco
tiene moneda declarada, que es el caso puramente viejo. Si la bodega ya declaró, atribuirles esa
moneda sería adivinar, y el costo adivinado entra como dato en la siguiente salida.

### Un cambio que NO cambia nada, y se dice

Pasar la moneda real al motor de dinero en vez del «USD» fijo **no mueve ningún número hoy**.
Lo saboteé y las cuatro pruebas siguieron verdes; el motivo, medido: COP, USD y BRL están
registradas con **exponente 2**, así que `roundAggregate` se comporta igual con las tres. Se
deja porque pasar la moneda real es lo correcto y porque el día que se registre una moneda sin
centavos —yen, peso chileno— redondear con la convención del dólar le dejaría decimales que no
usa. Queda anotado en el código como lo que es: no un defecto corregido.

### Falsos positivos del barrido, para que no se vuelvan a revisar

De las trece sumas de dinero del sistema: el **saldo del fondo de caja menor** parecía mezclar
monedas y **no lo hace** —hay una sola escritura a `cj_documents`, valida la moneda contra el
fondo, y la del fondo no se puede cambiar—. El resto ya estaban resueltas en GOS-65 y GOS-103.

### Mis defectos del ciclo

**Dos esquemas escritos de memoria en el mismo archivo de prueba:** `audit_log.entity_type`
—la columna se llama `entity`— y después la tabla entera, porque `event()` de procurement
escribe en `entity_events` con `details_json`, no en `audit_log`. Dos corridas perdidas. Es la
quinta y la sexta vez en esta sesión que adivino un esquema en vez de leerlo, y leerlo cuesta
una consulta.

**Y la nota desactualizada de `/stock`**, que decía «el movimiento no la guarda» **tres líneas
encima de la consulta que lee `currency`**. Es la octava nota de este repositorio que describía
como pendiente algo ya cerrado, y se equivocan siempre en la misma dirección: hacen creer que
falta una guarda que sí está, o que no hay un dato que sí hay — y entonces el código se escribe
sin usarlo, que es exactamente lo que pasó acá.

**4.281 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-285 · El libro sumaba pesos con dólares, y decía que cuadraba

`balanceDePrueba` sumaba `SUM(l.debit_minor)` agrupando **solo por cuenta**, y el comprobante
lleva su propia moneda. Reproducido con dos asientos, uno de 100 COP y otro de 100 USD:

```
total_debe: 20000   ·   cuadra: true   ·   moneda: no la decía
```

Es la forma más peligrosa de este defecto: el número **parece correcto**, suma bien consigo
mismo, y nada avisa. Y el mismo agrupamiento sin moneda estaba en `financialStatements.saldos`,
así que el **balance general** y el **estado de resultados** tenían el defecto completo: un
activo y una utilidad que no son de ninguna moneda. GLV factura exportaciones en dólares y
opera en Colombia en pesos, así que no es un caso de laboratorio.

**Se separa, no se convierte.** Convertir exigiría inventarme de dónde sale la tasa y con qué
fecha, y el número convertido **es** el balance que alguien firma. Separar es además la misma
decisión tomada en GOS-103 para la valorización del inventario, con la respuesta 12 del dueño.
Consolidar queda como **P40**, con las tres cosas que hacen falta nombradas.

Con una sola moneda la forma de siempre no cambia y ahora **dice cuál es**. Con varias, cada
moneda se presenta entera y por separado, y los totales únicos van en `null`.

### Tres decisiones de presentación que son el defecto en otra forma

**Los totales ausentes van en `null`, no en cero.** Un cero se lee como «el libro está vacío»,
y con eso alguien cierra un mes creyendo que no había nada.

**`filas` va vacía y no en `null`.** Lo probé con `null` y una pantalla que todavía hiciera
`filas.map` **se cae**, y una pantalla caída es una pantalla en blanco. Vacía más el aviso
falla visible: la tabla no muestra nada y encima dice por qué.

**El aviso de varias monedas NO va en el recuadro rojo del descuadre.** Cada moneda cuadra;
pintarlo en rojo diría que el balance no balancea, que es otra cosa. Va aparte y en tono de
advertencia, y hay prueba de que no vuelva al rojo.

En la pantalla, `pesos(null)` daba «0,00». Ahora `cifra()` distingue «no hay total» de «el
total es cero», y la prueba nombra **los nueve campos** que no pueden volver a `pesos()`.

### Mi defecto del ciclo

Llamé a `contabilizar(id, {}, userId)` con una firma inventada y reventó dentro del motor de
alcance. La firma real es `contabilizar(id, userId)`. Es la quinta vez en esta sesión que
adivino una firma en vez de leerla, y la única defensa que ha funcionado es leerla: esta vez
costó una corrida.

**4.277 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-284 · El documento que llega tarde: la salida existía y no tenía pantalla

GOS-283 cerró el camino de ida —no se cierra un mes con documentos sin asentar—. Queda el de
vuelta: un documento que **llega** fechado en un mes ya cerrado, que es lo normal con una
factura de proveedor que aparece tarde. Medido antes de tocar nada:

```
factura del 2026-05-20, con mayo ya cerrado
asentarla con su fecha            →  PERIODO_CERRADO
asentarla con fecha de noviembre  →  ok
```

O sea: **el sistema ya tenía la salida correcta** —asentar en el mes abierto, que es el
tratamiento contable de un documento tardío— y las cuatro pantallas no la ofrecían. Mandaban
`body: {}`, la lista decía «listo para asentar», y el botón volvía con el error. Una función
sin pantalla, que es una clase de defecto que este proyecto ya pagó varias veces.

Las cuatro listas marcan ahora `periodo_cerrado`, y **no apagan `se_puede_asentar`**: apagarlo
mentiría al revés, diciendo que el documento no se puede asentar. Avisa, y la pantalla pide la
fecha.

**Lo que no se decidió acá:** ninguna fecha. Poner hoy por omisión movería un ingreso de mes
sin que nadie lo decidiera, y en qué mes cae un ingreso no es un detalle de presentación. Sin
fecha tecleada, el botón no se habilita, y la prueba falla si la pieza empieza a poner una.

**Una pieza compartida y no cuatro copias.** Son cuatro paneles con la misma regla, y en este
repositorio una regla escrita cuatro veces se arregla una vez y se queda mal en las otras
tres: ha pasado con el alcance de empresa, con el bloqueo de credenciales y con el aviso de
magnitud. La prueba cuenta **cuatro** usos de cada parte de la pieza, así que un panel que
deje de usarla pone la suite roja en vez de volver a mandar la fecha del documento.

Los meses cerrados se leen **una vez por pantalla** y se consultan en memoria: preguntarlo
fila por fila serían N consultas por carga.

### Mi defecto del ciclo

Al marcar las cuatro listas usé un ancla que aparecía más de una vez y metí **tres
declaraciones de la misma variable en una sola función**. Lo vio el intérprete al primer
intento —«Identifier 'cerrados' has already been declared»— y lo rehice anclando dentro de
cada función. Barato porque falló fuerte y de inmediato; el mismo error sobre un ancla que
*casi* es única habría pasado desapercibido.

Y el candidato que había anunciado para este ciclo —«el cierre no comprueba que el libro
cuadre»— era **falso**: un comprobante descuadrado no se contabiliza, así que el libro del mes
cuadra por construcción. Lo medí antes de escribir nada.

**4.273 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-283 · Cerrar el mes dejaba documentos fuera del libro para siempre

`cerrarPeriodo` ya se negaba a cerrar un mes con **comprobantes en borrador**, nombrando
cuántos. Esa decisión estaba bien tomada, y el hueco es que solo miraba `acc_vouchers`.

Una factura emitida, un gasto de caja menor autorizado, una factura de proveedor aprobada o
una línea de extracto **sin asentar** no son borradores: todavía no tienen comprobante, así
que la regla no las veía. Reproducido antes de escribir el arreglo:

```
cerrar mayo 2026 con una factura pendiente  →  { ok: true }
asentar esa factura después                 →  PERIODO_CERRADO
```

El mes se cerraba y la factura no podía entrar al libro **nunca**. La pantalla la seguía
mostrando como pendiente, sin forma de dejar de estarlo.

**La conducta nueva no se eligió acá:** es la que el sistema ya aplica a los borradores
—avisar nombrando cuántos y no cerrar— extendida a lo que la regla no alcanzaba. Qué hacer
con los pendientes sigue decidiéndolo quien cierra.

Se cuenta llamando a **las mismas cuatro listas** que ve el contador, con un filtro opcional
`mes` añadido a cada una, y no con un `NOT EXISTS` propio: dos definiciones de «sin asentar»
se desincronizan, y entonces el cierre avisaría de algo que la pantalla no muestra, o dejaría
pasar algo que sí está pendiente. El tope del listado se dice: si se alcanza, el aviso dice
«al menos N» en vez de afirmar una cifra que puede ser menor que la real.

### El defecto que destapó, y alcanza a 44 pantallas

Escrito el aviso, fui a ver cómo lo mostraba la pantalla, y **no lo mostraba**. `request()` en
`frontend/src/api.js` construía la excepción con `err.error`, que en la mayoría de los
endpoints es un **código**: la persona que cierra el mes veía `DOCUMENTOS_SIN_ASENTAR` y la
frase que dice qué hacer se perdía. Alcanza a las **44 pantallas** que usan `useAccion`,
porque su aviso muestra `e.message`.

Ahora `detail` manda cuando viene, y si no se mantiene exactamente la conducta anterior. El
código sigue en `e.error` y el cuerpo en `e.body`, y **ninguna pantalla compara contra
`message`** — medido antes de cambiarlo.

### Dos cosas que medí y quedaron dichas en vez de tapadas

**`fail()` perdía el tercer argumento en silencio.** Pasé el detalle estructurado como tercer
parámetro y la función aceptaba dos: el objeto se descartaba sin una señal. Ahora `extra` es
opcional y se fusiona.

**La guarda a prueba de fallos es inalcanzable hoy, y se dice.** Si una de las cuatro listas
no puede responder, el cierre se niega en vez de leerlo como «nada pendiente». Intenté medirla
y no se alcanza: las cuatro reciben el mismo `userId` que ya pasó `alcance` arriba. Queda
anotada como inalcanzable en el código y la prueba dice que no la mide, en vez de jurar una
cobertura que no tiene.

**4.268 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-282 · Una escritura cuyo alcance venía del vecindario, y una prueba mía que no medía

`PATCH /customs/requirements/:id` modificaba el requisito con `UPDATE customs_requirements
SET ... WHERE id=?` **a secas**. Su alcance de empresa venía de la lectura acotada de unas
líneas antes (GOS-271): el patrón «salvado por el vecindario», donde borrar esa guarda en un
refactor deja la escritura abierta sin que nada avise.

Ninguna detectora lo cubre, y el motivo importa: `customs_requirements` y `customs_cases`
**no tienen columna de empresa** —su alcance viene de la operación— así que no están en el
registro de tablas acotadas de la detectora de aislamiento.

Arreglado: el UPDATE se ata a su caso por correlación y lleva el filtro de empresa DENTRO de
la propia sentencia, y comprueba `.changes` (cero filas ya no pasa como éxito).

### Lo que no se pudo medir por conducta, y cómo quedó medido

La prueba de conducta que escribí primero **no medía nada**. Afirmaba en su título que el
UPDATE se acota por sí mismo, y comprobé con sabotaje que seguía 9/9 en verde con el UPDATE
sin alcance: el 404 de la empresa ajena lo produce la **lectura** de arriba, que responde
antes de llegar al UPDATE. Una prueba así habría defendido el arreglo sin poder notar su
desaparición.

Quedan dos pruebas en su sitio: la de conducta, renombrada a lo que de verdad mide (la
puerta), con el límite escrito dentro; y una de **forma** sobre el texto de la sentencia, que
es lo que el repositorio ya hace con los filtros de empresa. Las dos muerden: UPDATE sin
alcance → 1 roja; sin la comprobación de `.changes` → 1 roja; restaurado → 0.

De los 92 UPDATE acotados cuyo resultado nadie inspecciona que barrí buscando esta familia,
**la mayoría no son defectos**: leen la fila con el **mismo** filtro de alcance dentro de la
misma transacción, así que cero filas solo puede ser una carrera. El único hallazgo real fue
éste.

**4.261 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

## GOS-281 · Conceder un acceso decía que sí y no hacía nada

### De dónde salió, y la hipótesis que era falsa

El expediente de migración cuenta **163 `INSERT OR IGNORE`** y los nombra como
riesgo. Fui a mirarlos porque tienen consecuencia **hoy** y no solo al migrar:
`OR IGNORE` se traga un fallo de restricción.

**Mi primera hipótesis era falsa, y me costó tres líneas comprobarlo:** creí que
se tragaba una llave foránea inexistente, con lo cual conceder un acceso a un
cargo que no existe pasaría en silencio. **No se la traga: lanza.** Si hubiera
dado la hipótesis por buena, habría escrito un ciclo entero de «arreglos» para
un defecto que no existe.

Lo que **sí** se traga, medido: un **NOT NULL** y un **CHECK**. De ahí salió el
defecto de verdad.

### El defecto, reproducido

    PUT /access/users/7/functions   { grant: ["no-es-un-numero"], … }
    →  200  { ok: true }            y CERO filas concedidas

`Number("no-es-un-numero")` es `NaN`, que se enlaza como NULL; la columna es
NOT NULL; el `INSERT OR IGNORE` se traga la violación y devuelve `changes: 0`;
y nadie miraba `changes`. **Los ocho sitios de concesión de este archivo
insertaban dentro de un `forEach` sin mirar el resultado.**

**En el módulo de permisos eso es lo peor que puede pasar.** Quien administra
queda convencido de que le dio acceso a alguien, y esa persona no lo tiene.
Nadie vuelve a mirar una pantalla que dijo que sí: el defecto se descubre cuando
el otro llama a decir que no puede entrar, y para entonces nadie relaciona las
dos cosas.

Y el caso vecino era el contrario: un id de función **inexistente** devolvía
**500** con «FOREIGN KEY constraint failed», que no le dice nada a quien
administra. Ahora es un 400 que lo nombra.

### Por qué no basta con mirar `changes`

Porque `changes: 0` es **también** lo que devuelve una concesión repetida, que
es legítima y es la razón de que el `OR IGNORE` esté bien puesto. Distinguir «ya
estaba» de «no se pudo» mirando solo el contador es imposible: hay que validar
antes. Los ids se leen —enteros positivos— y se comprueba que existan, las dos
cosas **antes** del bucle.

### Y la detectora de alcance me corrigió el arreglo

Mi ayudante de comprobación interpola el nombre de la tabla, y la detectora lo
marcó con razón: una consulta así puede acabar leyendo cualquier cosa según lo
que le pase el llamador.

`functions` y `dimensions` son catálogos del sistema —lo comprobé contra
`ORG_SCOPED`, no lo supuse— así que leerlas sin filtro de empresa es correcto.
Pero **una marca sola sería una promesa** sobre los llamadores futuros: le puse
una **lista cerrada** de catálogos globales, así que si alguien le pasa una tabla
de empresa, falla con el motivo en vez de convertirse en la fuga que la marca
decía que no era. Con prueba que defiende la lista y que vuelve a comprobar que
esas dos tablas siguen siendo globales.

### Medición

| Sabotaje | Rojo |
|---|---|
| vuelve la conversión a ciegas | «un id ilegible se rechaza» |
| se quita la comprobación de existencia | «un id desconocido es 400, no 500» |

Y una prueba deja medido **lo que `OR IGNORE` se traga y lo que no**, para que
si SQLite cambia de conducta se sepa antes de que el arreglo deje de ser el
correcto.

**4.259 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Sin defectos propios este ciclo

Ninguno nuevo. Lo que sí hice, y es lo que evitó el ciclo perdido: **medir la
hipótesis en tres líneas antes de construir sobre ella.** Los 163 `OR IGNORE`
que el expediente nombra como riesgo son, en los 127 de la siembra y los del
esquema, la herramienta correcta —sembrar dos veces no debe duplicar— y el
riesgo real estaba en ocho sitios, no en 163.

---

## GOS-280 · El documento que alguien va a seguir para encender el servidor

### Primero: los dos puntos que creía abiertos ya estaban cerrados

Del defecto 9 quedaban tres: la exportación de la bitácora (cerrada en GOS-279),
**la galería de imágenes** y la aprobación de un precio de agro.

La galería **ya estaba cerrada**, y exactamente como el dueño decidió: el
superusuario ve todas, el resto solo las que cargó, y la respuesta **dice por
qué está vacía** —una galería en blanco sin explicación es indistinguible de una
galería rota—. Con prueba propia. Mi nota del ciclo anterior, que la daba por
pendiente, era la **tercera** de mis propias notas desactualizada.

Así que del defecto 9 solo queda la pregunta del dueño: si un costeo de agro
debe aprobarse antes de que un comercial cotice con él.

### Lo que construí · `docs/PUESTA_EN_MARCHA_SERVIDOR_PROPIO.md`

El dueño pidió desde el principio que yo construyera también el sistema para su
servidor propio, y llevo ciclos aplazándolo porque **depende de decisiones
suyas**. Lo que sí se puede hacer sin ninguna decisión es reunir **lo medido**:
qué necesita la máquina, qué variables impiden arrancar, cuáles solo deshabilitan
una función, y qué hay que comprobar antes de encender.

Todo está **medido contra el código de hoy**, no recordado: la versión de Node
sale de `package.json`, el puerto de `server.js`, el mínimo de la clave de firma
de su propia guarda, la zona de operación del ayudante de fechas.

Y lo que decide el dueño está **separado al final**, en seis puntos. Uno tiene
consecuencia técnica inmediata y conviene repetirlo: **el limitador de
peticiones vive en la memoria del proceso**, así que con más de un proceso el
límite se multiplica y deja de proteger. Si va a correr varios, eso es trabajo
que se puede hacer antes.

### Y una prueba que mantiene el documento honesto

Seis veces en esta sesión he encontrado un documento desactualizado. Este es el
que alguien va a seguir **paso a paso** para encender el servidor, así que una
afirmación falsa ahí no cuesta tiempo de lectura: cuesta un servidor mal
configurado.

`tests/puesta-en-marcha-dice-la-verdad.test.js` ata las cifras al código: la
versión de Node, el puerto, el mínimo de la clave, la zona por omisión, las dos
guardas de arranque, la existencia de las herramientas que manda correr, y que
la cifra de columnas que anuncia no se desfase más del 10 % de lo que la
herramienta ve. También exige que **siga existiendo la sección de decisiones del
dueño**: si desaparece, el documento empieza a leerse como si todo estuviera
resuelto.

Lo que no puede medir —y se dice en el archivo— es la prosa. Que explique bien
por qué la base no puede vivir dentro del contenedor es de quien lo escribe; que
diga 8080 cuando el código dice 8080, eso sí.

### Medición

| Sabotaje | Rojo |
|---|---|
| el código cambia el puerto y el documento se queda | «el puerto coincide» |
| desaparece la sección de decisiones del dueño | «separa lo medido de lo que decide» |
| la cifra de columnas se desfasa | la prueba, **con las dos cifras** |

**4.250 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mis defectos del ciclo

1. **Puse el puerto marítimo donde iba el puerto del servidor.**
   `GOS_PUERTO_POR_OMISION` es `SPRB` —Buenaventura—, no un puerto TCP. Lo
   escribí en la fila del puerto y fui a comprobarlo antes de dar el documento
   por hecho. En un documento de instalación esa confusión cuesta una hora de
   alguien.
2. **Mi prueba escribía en la base de desarrollo.** Carga `db/database` para
   contar columnas y no fijaba la ruta en memoria, así que escribía en la base
   compartida y persistente. **Lo atrapó la detectora del repositorio, no yo.**
3. **Una aserción sobre prosa que no toleraba el salto de línea.** El documento
   va a ochenta caracteres, así que la frase estaba partida. El fallo era mío,
   no del documento: ahora la expresión acepta cualquier espacio en blanco entre
   palabras.

---

## GOS-279 · El botón que le faltaba a un permiso, y tres cegueras del mismo detector

### Lo que se cerró

`audit.EXPORTAR` concede la exportación de la bitácora desde que existe el
catálogo de funciones, y `GET /audit/export.csv` está construido desde GOS-153
—mismo alcance y mismos filtros que el listado, tope de 50.000 filas y un
**aviso en la última fila** cuando se alcanza, porque una exportación truncada
que no avisa es un registro falseado—.

**No lo llamaba nada.** El permiso concedía algo a lo que nadie podía llegar:
es uno de los tres puntos que el defecto 9 de la auditoría dejó nombrados.

Ahora la pantalla de auditoría tiene su botón, y **exporta lo que se está
viendo**: el mismo filtro de acción que la lista tiene aplicado. Exportar algo
distinto de lo que está en pantalla es como un informe deja de ser comprobable.
El resultado se **dice** en los dos casos: sin eso, un rechazo por permiso deja
el botón como si no hubiera pasado nada y quien exporta cree tener el archivo.

### Una premisa mía que era falsa, y casi la reporto

Al buscarlo creí que **el visor entero** de la bitácora no tenía pantalla,
porque `grep` en `src/components` no encontró nada. Sí la tiene: la llamada está
en `App.jsx`. Casi reporto un defecto que no existe — y la diferencia fue ir a
comprobarlo antes de escribirlo.

### El detector nuevo, y las tres veces que estuvo ciego

El trinquete de endpoints sin pantalla mide **escrituras**: POST, PATCH,
DELETE. Su nombre promete más de lo que mide, y el caso que se le escapa es
peor que una escritura suelta: **un módulo entero de solo lectura cuyo visor no
existe**. Un listado al que nadie puede llegar no es una función incompleta, es
una función que no está.

Construí ese detector, y **estuvo ciego tres veces seguidas**, las tres por la
misma razón de fondo —un prefijo corto se esconde dentro de cualquier cadena
más larga que lo contenga— y las tres las encontré **saboteando, no leyendo**:

1. **Comentarios de JSX.** Mi filtro quitaba las líneas que empiezan con `//`,
   `*` o `/*`. Un comentario de JSX se escribe `{/* … */}`: su primera línea
   empieza con `{`. La primera aparición de la ruta que buscaba estaba dentro de
   un comentario **que yo acababa de escribir**, y el detector la contó como
   camino.
2. **El límite solo al final.** `/audit` se daba por mencionado por
   `/access/audit?limit=…`, que es otro módulo. Quité las dos llamadas de
   verdad y el detector siguió verde.
3. **Rutas de archivo.** `import { getAuditQueue } from "../audit/…"` es un
   archivo del frontend, no el módulo HTTP. Esta la encontré **preguntándole al
   propio detector dónde coincidía**, en vez de seguir adivinando.

Con las tres cerradas, quitar las dos llamadas pone el detector rojo y **nombra
el módulo y su archivo**.

### Y una exención nombrada

`/registration` no tiene pantalla acá **a propósito**: es el registro público
—pedir código, verificarlo, reenviarlo— y lo llama el sitio web de GLV. Una
pantalla interna no tendría a quién servir: quien se registra todavía no tiene
usuario. Queda nombrada con ese motivo, que es lo que hace revisable una
exención.

### Medición

| Sabotaje | Rojo |
|---|---|
| se quita el botón de exportar | tres pruebas |
| se quitan las dos llamadas a `/audit` | el detector, nombrando el módulo |

**4.243 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mi defecto del ciclo, y uno de proceso

Las tres cegueras del detector son mías. Pero el que vale anotar es de proceso:
**saboteé un archivo nuevo —sin seguimiento en git— y lo intenté restaurar con
`git checkout`**, que no puede restaurar lo que no conoce. El sabotaje quedó
aplicado y lo vi porque el mensaje de git lo dijo. En un archivo ya versionado
no habría pasado; en uno nuevo hay que guardar la copia antes.

---

## GOS-278 · Once defectos que el informe daba por abiertos, y uno que sí lo estaba

### Lo que vine a hacer y lo que encontré

Iba por el defecto 14 —el tope de las notas crédito— y resulta que **ya estaba
cerrado**, con el diseño exacto que iba a construir: suma las notas vivas de la
factura en unidades menores y rechaza cuando el acumulado pasa del total.

Eso me hizo verificar los trece que el informe de funcionalidad daba por
abiertos, **uno por uno contra el código**. Resultado: **once estaban
cerrados**, dos son parciales con lo que falta nombrado, y **uno estaba abierto
de verdad** — y era peor de lo descrito.

Es la **quinta vez** en esta sesión que un documento está desactualizado, y
siempre en la dirección peligrosa: reportando como abierto algo que ya está
cerrado. Eso cuesta el tiempo de ir a mirar y puede costar que alguien lo
«arregle» de nuevo encima. El informe quedó corregido con la verificación de
cada uno y la fecha.

### El que sí estaba abierto · defecto 11

La vigencia de una tarifa se comparaba **como texto crudo**, y no solo al
listar: también **al dar de alta**. Con fechas bien formadas la comparación
lexicográfica es correcta — el problema es que nadie comprobaba el formato.

Medido: «31/12/2026» es **menor** que «2026-01-01» como texto, así que pasaba la
validación del rango y quedaba guardada. Y después, en el listado,
«31/12/2026» < hoy también es cierto como texto, **así que una tarifa vigente
hasta fin de año salía marcada como VENCIDA** y nadie podía cotizar con ella.

**Nada fallaba, nada daba error: la tarifa simplemente dejaba de servir.** Esos
son los que no se encuentran mirando logs.

Cerrado con `fechaLocal.leerDia`, que **ya existía** para esto: exige el
formato, rechaza un día que no está en el calendario, y rechaza el 31 de febrero
—que `Date.parse` acomoda en silencio al 3 de marzo—. El arreglo no fue escribir
una validación nueva, fue usar la que estaba.

### Los dos parciales, dichos como son

- **Defecto 8:** el eje de NIVEL sigue concediendo APROBAR a partir de 70 para
  todos los módulos, así que la queja original sigue siendo cierta de ese eje.
  Lo que cambió es que existe el eje de FUNCIONES por cargo, que concede sin
  depender del nivel. El umbral por módulo es decisión del dueño.
- **Defecto 9:** las funciones cuyo permiso ninguna ruta exige bajaron a tres, y
  las tres están nombradas con su motivo: exportar la bitácora (falta la ruta),
  aprobar un precio de agro (es pregunta del dueño) y la galería de imágenes
  (decisión tomada, pendiente de aplicar sin dejar pantallas en blanco).

### Medición

| Sabotaje | Rojo |
|---|---|
| vuelve la comparación de texto cruda | tres pruebas, con la cifra del caso |

**4.235 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Sin defectos propios este ciclo

Ninguno. Y lo que hice distinto: verifiqué los trece **contra el código** antes
de tocar nada, en vez de creerle al documento. De haber empezado a «arreglar»
los que ya estaban cerrados, el trabajo habría sido invisible y el riesgo real
—romper lo que funciona— habría sido todo mío.

---

## GOS-277 · Un defecto mío de cien veces, y la prueba que no podía verlo

### Lo que encontré, siguiendo otra cosa

Fui a mirar el defecto 14 de la auditoría —una nota crédito puede corregir por
más de lo facturado— y para compararlo con el importe de la factura tuve que
leer **de qué unidad son** las columnas de `fe_documents`.

Son `REAL` y `computeTotals` las calcula con `money.toDecimal`: están en
**PESOS**. Diez millones de pesos se guardan como `10000000`, no como
`1000000000`.

**Y en GOS-267 las pasé al asiento como si fueran centavos.** Consecuencia: toda
factura contabilizada entraba al libro **cien veces menor** — una venta de diez
millones quedaba registrada como cien mil. Y la lista de pendientes mostraba el
mismo error en pantalla, porque devolvía el valor crudo a un formateador de
unidades menores.

Para colmo, el comentario que escribí entonces decía «las cifras de
`fe_documents` vienen en unidades menores enteras, como todo el dinero de GOS».
Era falso, y lo escribí con la seguridad de quien ha comprobado algo.

### Por qué mi prueba no podía verlo

La siembra ponía `subtotal: 10000000` **pensando en centavos** y la aserción
comprobaba `10000000` centavos en el asiento. **La siembra y la afirmación
compartían mi malentendido**, así que la prueba medía mi suposición en vez del
sistema. Diez pruebas verdes sobre un error de cien veces.

Una prueba cuyo arnés y cuya aserción salen del mismo malentendido no mide
nada. Es la primera vez en la sesión que encuentro esta forma exacta, y es la
más difícil de ver desde dentro: todo está consistente consigo mismo.

Ahora la siembra **dice la unidad en el nombre** —`subtotalPesos`— y las
aserciones pasan por el motor de dinero, con una comprobación en bruto al lado
(«veinte millones de pesos son dos mil millones de centavos»). Si alguien
vuelve a confundir la unidad, las dos no coinciden.

### Y la factura de proveedor NO tenía el defecto

Sus columnas se llaman `subtotal_minor` y son `INTEGER`. **El nombre de la
columna fue lo que me hizo comprobarlo allá y no acá** — y la caja menor
tampoco, porque su columna se llama `amount` y es `REAL`, así que fui a
convertirla. El defecto estaba exactamente donde el nombre no decía la unidad.

### Medición

| Sabotaje | Rojo |
|---|---|
| el mapeo vuelve a copiar el peso como centavo | dos pruebas, con la cifra en bruto |
| la lista devuelve el total en pesos | «el total va en unidades menores» |

El segundo **no lo vio la primera corrección**: saboteé el campo y ninguna
prueba se puso roja, porque lo que la pantalla *muestra* no tenía afirmación
propia. No basta con que el asiento esté bien.

**4.227 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Lo que queda del defecto 14

Sigue abierto y es del dueño: el tope de una nota crédito —total facturado,
saldo pendiente, con o sin impuestos— es una regla contable. Lo que sí puedo
construir sin asumirla es el aviso y el bloqueo del caso aritméticamente
indefendible —acreditar más de lo que se cobró—, y queda para el ciclo
siguiente ahora que sé en qué unidad comparar.

---

## GOS-276 · Un comentario que afirmaba una transacción que no existía

### El hallazgo

`cashDocuments.transicionar` decía, literal:

> «El descuento va DENTRO de la misma transacción que el cambio de estado, por
> lo mismo que en el alta: fuera de ella, un fallo entre los dos deja un
> documento vivo que no se descontó, que es exactamente el defecto que esto
> cierra.»

**No había ninguna transacción.** Eran dos UPDATE sueltos y un evento.

El comentario describía el defecto **correctamente** y afirmaba que estaba
cerrado. Eso es peor que no decir nada: quien revisa este código lee la
garantía y la da por cumplida, así que el defecto queda protegido por su propia
documentación. Y treinta líneas más abajo, en el mismo archivo, `anular` sí
tiene la transacción — el patrón era inconsistente dentro del mismo módulo.

**El fallo que dejaba:** un documento rechazado que vuelve a borrador queda
vivo —o sea, descontado del fondo— y si el descuento falla, **el fondo muestra
más plata de la que tiene**, así que la próxima compra en campo se autoriza
contra un saldo que no existe.

### Los otros nueve candidatos: ruido

De los doce que el barrido señaló, **nueve eran falsos positivos míos**. La
expresión buscaba `UPDATE <palabra>` y las palabras españolas «que», «se» y
«deriva» aparecen después de `UPDATE` en los comentarios. Y
`credentials.proponer` tiene dos INSERT en un `if/else`, así que solo corre uno.

Leer los doce uno por uno es lo que separó las reales del ruido. **Un barrido
estático sirve para elegir dónde mirar, no para concluir** — y decirlo importa,
porque un informe que presentara los doce como defectos habría mandado a
arreglar nueve cosas que no están rotas.

Los tres avisos de firma que el barrido marcó tampoco son defecto: el aviso va
dentro de un `try/catch` **a propósito** —una solicitud de firma no se detiene
porque falle el aviso— y eso está documentado y contado desde GOS-263.

### Medición

| Sabotaje | Rojo |
|---|---|
| la transición vuelve a ser updates sueltos | «si el descuento falla, el estado no cambia» |

El fallo intermedio se **inyecta** con un disparador temporal sobre `cj_funds`.
Sin eso, quitar la transacción no ponía nada rojo: es la misma lección de
GOS-275, aplicada desde el principio esta vez.

**4.226 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Sin defectos propios este ciclo

Ninguno. Lo que sí hice distinto: el barrido estático lo traté como lo que es
—una lista de sitios donde mirar— y fui a leer los doce antes de tocar nada, en
vez de arreglar lo que la expresión señalaba.

---

## GOS-275 · Dos escrituras que tenían que ser una, y las dos mueven plata

### De dónde salió

La sección 4.8 del expediente de migración concluye que pasar a PostgreSQL es
una reescritura de la capa de datos, no un cambio de cadena de conexión. Esa es
una decisión del dueño, no trabajo mío. Pero la sección nombra un riesgo que
**ya existe hoy**: una operación de varias sentencias sin transacción deja medio
estado si una falla.

Medí los caminos que mueven plata con un barrido grueso —funciones de servicio
con dos o más escrituras sobre tablas distintas y sin transacción— y fui a leer
los doce candidatos. Dos eran reales.

### El consecutivo de la DIAN

`numberDocument` hacía dos escrituras sueltas: `reserveNumber` **gasta** el
número subiendo el contador de la resolución, y un UPDATE aparte lo **estampa**
en el documento. Si el segundo falla, el número queda consumido y **ningún
documento lo lleva**: un hueco en la numeración de la DIAN, que el propio
archivo llama sancionable unas líneas más arriba.

Y hay un caso que lo hace peor, que es el que la prueba provoca: `fe_documents`
tiene índice único sobre (prefijo, consecutivo). Si por un fallo anterior ya
existe un documento con ese número, el estampado revienta **con el contador ya
avanzado**, así que **cada reintento quema otro número** del rango autorizado.

**Honestidad sobre el alcance:** GOS solo numera cuando `FE_NUMERACION` es
`PROPIA`, y por omisión el número lo asigna el proveedor tecnológico. Así que el
defecto estaba **latente, no activo** — y se arregla ahora porque un defecto
latente en el consecutivo de la DIAN no es algo que convenga descubrir el día
que se enciende.

### El rechazo de caja menor

`rechazar` hacía tres escrituras sueltas: el estado del documento, la devolución
de la plata al fondo, y la deuda de quien compró sin autorización. Si la segunda
falla, el documento queda **rechazado y la plata no vuelve**: el saldo del fondo
deja de cuadrar con sus documentos y la próxima compra en campo falla por saldo
insuficiente sin que nadie entienda por qué — que es exactamente lo que el
comentario de ese código dice que hay que evitar, y no estaba garantizado.

### El sabotaje que no midió nada, y lo que hice con él

Al envolver las tres en una transacción, **quitarla no puso ninguna prueba
roja**: nada medía la atomicidad, porque ninguna prueba hacía fallar la segunda
escritura. Un arreglo sin medir es una afirmación, no un arreglo.

Así que el fallo se **inyecta** con un disparador temporal sobre `cj_funds` que
aborta el UPDATE: es un fallo de base de datos de verdad —el mismo que
produciría una restricción o un disco lleno— y se quita al terminar. Con él, el
sabotaje sí se pone rojo.

### Medición

| Sabotaje | Rojo |
|---|---|
| la numeración vuelve a ser dos escrituras sueltas | «el consecutivo no queda gastado» |
| el rechazo vuelve a ser updates sueltos | «el documento no queda rechazado» |

**4.225 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mis defectos del ciclo

1. **Envolver código movió el alcance de una variable.** `let deuda = null`
   quedó dentro del cuerpo de la transacción y diez pruebas fallaron con
   «deuda is not defined». Envolver un bloque cambia dónde viven sus
   variables, y eso hay que mirarlo **al envolver**, no después.
2. **Supuse la firma de `rechazar`**, sexto ciclo de la misma clase: el segundo
   argumento es el id del usuario, no un objeto, y el alcance se pasa. Devolvía
   `NO_ENCONTRADO`, que mandaba a buscar el defecto a la siembra en vez de a la
   llamada. Lo arreglé leyendo cómo la llama la ruta de verdad.
3. **Y la siembra, de a una columna otra vez**: `cj_funds.fund_code` no es
   `code`, y `cj_documents.counterparty_name` es obligatoria. La segunda vez
   leí la lista completa de obligatorias sin valor por omisión de una sola vez,
   que es lo que correspondía hacer primero.

---

## GOS-274 · Las cifras guardadas como texto, y un conteo que estaba corto

### El defecto, y por qué es intermitente

SQLite tiene **afinidad** de tipos, no tipos. Una columna numérica acepta una
cadena y la guarda **como texto**, sin error:

    INSERT ... VALUES ('12.5')   →  se guarda como número
    INSERT ... VALUES ('12,5')   →  se guarda como TEXTO

Funciona con el punto y guarda basura con la coma, que es lo que teclea una
persona en Colombia. Es el mismo defecto que hizo que una TRM de 3.900 se
leyera como 3,9 y el costeo entero saliera mil veces menor.

**Y es obligatorio resolverlo antes de migrar:** en PostgreSQL una columna
`double precision` que reciba texto **aborta la transacción**. Una sola fila
sucia hace que la importación falle a medias, con parte de los datos dentro.

### Lo que faltaba, y no era la herramienta

El expediente de migración ya había medido «cero valores de texto en la base
sembrada». Pero esa medición era **de una sola vez: nada la mantenía.** Un
camino de escritura nuevo que guarde una cadena pasaría inadvertido hasta el
día de la migración.

Ahora hay dos cosas:

- **`herramientas/cifras-sucias.js`**, que hace el recorrido contra cualquier
  base. **Solo lee**, la abre en modo de solo lectura y **sin cargar
  `db/database`** —cargar el módulo del sistema correría migraciones sobre la
  base de producción, que es lo último que debe hacer una herramienta de
  diagnóstico— y devuelve 1 si encuentra algo, para usarla en un despliegue.
  **No corrige nada a propósito:** «12,5» puede ser doce con cinco o ciento
  veinticinco, y eso lo decide quien mire el documento.
- **`tests/cifras-sucias.test.js`**, que corre el mismo recorrido en cada
  suite, después de ejercer caminos reales de escritura.

### El conteo del expediente estaba corto

Decía **266 columnas en 86 tablas**. Son **1.499 en 296**, porque ahí se
contaron solo las `REAL` y las `INTEGER` tienen la misma afinidad — es donde va
el dinero en unidades menores, o sea que **las que más importan quedaban fuera
de la cuenta**. Corregido en el expediente.

### Medición

| Sabotaje | Rojo |
|---|---|
| el recorrido deja de mirar las columnas enteras | dos pruebas |
| mira el tipo declarado en vez de cómo está guardado | «sí encuentra una sucia» |
| cuenta como sucia una cadena numérica legítima | tres pruebas |

El tercero es el que más vale: un recorrido que acusa a `'12.5'` —que SQLite
guarda como número— llenaría el informe de falsos positivos y se desactivaría
en una semana.

**4.219 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12. La base
de esta sesión: **1.494 columnas revisadas, limpia.**

### Sin defectos propios este ciclo

No encontré ninguno mío. Lo que sí hice, y es donde me equivoqué cinco ciclos
seguidos, fue leer la firma de `leerCifra` antes de llamarla y comprobar el
nombre de una columna antes de afirmarlo en una prueba.

---

## GOS-273 · Dos NULL no chocan, y eso rompía una garantía que yo mismo usé

### Lo que vine a revisar

Después de encontrar el mismo trinquete flojo dos ciclos seguidos, revisé
**todos** los del repositorio buscando el mecanismo: `<=` con un tope que se
desactualiza, o un aviso por consola en vez de una aserción.

**Resultado honesto: no quedaba ninguno de esos dos.** El de DDL en rutas
(GOS-271) y el de alcance heredado (GOS-272) eran los únicos. Los tres avisos
por consola que quedan son informativos o se autodeclaran cuando no distinguen
nada —el del reloj dice «los dos relojes coinciden en este instante»—, que es
lo contrario de fingir protección.

### Pero apareció algo peor, y es mío

Un inventario **honestamente etiquetado** como «documenta, no falla» listaba 14
claves `UNIQUE` con una columna nullable dentro. Y en SQLite **dos NULL no
chocan dentro de un UNIQUE**: esa clave deja de proteger en cuanto una fila
llega sin ese dato.

Cuatro de las catorce son de los módulos contables que construí esta semana. Lo
medí y es reproducible: metí **dos cuentas bancarias con la misma cuenta
contable y empresa nula, y entraron las dos**.

Eso rompe en silencio la garantía en la que me apoyé en **GOS-270**: «una cuenta
contable pertenece a UNA sola cuenta bancaria» es de donde sale el lado del
banco en el asiento del extracto. Con dos, el asiento iría contra una cuenta
elegida al azar.

**Cerrado con índices parciales** sobre el caso de empresa nula, en las cinco
claves. No puse `NOT NULL` porque en SQLite eso exige **reconstruir la tabla**,
y estas pueden tener datos en el servidor del dueño: el índice cierra el agujero
sin tocar una fila y se puede revertir. Lo que no hice es dejarlo abierto porque
el servicio «no debería» escribir nulo.

### Y el inventario pasó a ser trinquete por nombre

Estaba bien etiquetado, pero una clave nueva en riesgo entraba sin que nada
avisara. Ahora es una **lista de nombres**: una clave nueva pone la prueba roja
y hay que decidir —cerrarla o nombrarla con su motivo—. Por nombre y no por
número, porque con un número cerrar una y abrir otra deja el total igual.

### Una detectora que no tenía marca de exención

La de arneses no aceptaba ninguna: un caso deliberado solo podía declararse
**escondiéndose dentro de un `assert.throws`**. Eso empuja a disfrazar el caso
en vez de nombrarlo. Le puse la misma marca con motivo que las demás, y mi
prueba —que siembra sin empresa a propósito— la declara.

**Y acoté la exención a una ventana, no al archivo.** Mi primera versión eximía
el archivo entero en cuanto la marca aparecía en cualquier parte, que es la
maniobra que ese archivo nombra en sus propios comentarios: «ampliar la ventana
hasta que no moleste». Lo medí: con la ventana corta, una siembra sin marca en
otra prueba **sigue cayendo**.

### Medición

| Sabotaje | Rojo |
|---|---|
| se quita el índice de la cuenta contable del banco | la puerta se abre |
| se quita el del código de cuenta | la puerta se abre |
| aparece una clave nueva en riesgo | el trinquete, nombrándola |
| una siembra sin marca en otra prueba | la detectora de arneses |

**4.214 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mis defectos del ciclo

1. **Un `catch` silencioso en mi propia prueba.** Mi ayudante devolvía solo
   `false` al fallar un INSERT, así que la aserción decía «esperaba true,
   obtuvo false» **sin decir por qué**. Es el mismo silencio que esta sesión
   viene cerrando en el código, cometido acá mismo. Al devolver el mensaje, la
   causa apareció en la primera corrida: una columna obligatoria que no estaba
   poniendo.
2. **Un detector que no veía mi marca**, tercera vez en la sesión: la buscaba en
   el código **ya despojado de comentarios**, y la marca es un comentario. Lo
   corregí leyendo `codigoDe` —que blanquea los comentarios en vez de
   borrarlos, así que la numeración de líneas coincide— en lugar de suponerlo.
3. **Ensanché una exención y lo deshice.** La dejé por archivo entero para que
   pasara, me di cuenta de que era la maniobra del sello de goma, y la volví a
   acotar. La segunda siembra quedó a trece líneas de su marca y, en vez de
   ampliar la ventana, le puse **su propia marca con su propio motivo**.

---

## GOS-272 · El trinquete de alcance heredado llegó a cero, y uno no protegía nada

### Dos cosas distintas, y la segunda es la que importaba

**La deuda**: trece consultas sobre tablas hijas sin comprobar la empresa.
Cerradas una por una.

**El trinquete**: comprobaba `<= 13` y, al bajar, lo avisaba con un
`console.error`. Es **el mismo defecto que GOS-271 encontró en el de DDL en
rutas**, en otro archivo: nadie lee un aviso entre más de cuatro mil pruebas,
así que la deuda podía volver a subir hasta el tope viejo sin que nada fallara.
Ahora es **igualdad estricta en cero**.

### Las trece, y por qué cada una

- **2 de `controlTower`** —la legalización de un anticipo de flete y la lectura
  de sus liquidaciones— estaban protegidas por el **vecindario**: el alcance
  venía de `advanceBalance`, en **otra función**. Ahora cada consulta deriva el
  suyo con `INSERT … SELECT` y un JOIN acotado. Es plata, y una guarda que vive
  en otra función se borra en un refactor sin que nada avise.
- **5 ya estaban marcadas como globales a propósito** —el barrido de
  autorizaciones vencidas y dos más— **y esta detectora no honraba la marca**
  que la detectora estricta sí honra. Eso no es un detalle: una deuda que
  incluye casos intencionales **no puede llegar a cero**, y mientras no llega a
  cero una fuga de verdad se esconde entre ellas. Las dos detectoras ahora
  honran las mismas dos marcas, y la marca sigue **exigiendo motivo**.
- **5 de `firmas` y `avisos`** son avisos al buzón por persona. Se marcaron con
  el motivo **real** de cada una, verificado uno por uno: dos por
  `puedeSobreUsuario`, dos porque **una solicitud de firma no puede existir
  entre empresas distintas** —y fui a comprobar que esa piedra angular tiene
  prueba antes de apoyarme en ella—, y una porque `jefesDelArea` resuelve los
  destinatarios con el filtro en su propia consulta.

### Medición, y dos sabotajes que no midieron

| Sabotaje | Rojo |
|---|---|
| la legalización deja de acotarse | dos detectoras, nombrando la línea |
| una consulta nueva sobre tabla hija, **en sitio aislado** | el trinquete |
| la misma consulta, **junto a `avisarAlArea`** | **nada** |
| la marca se queda sin motivo, en ese mismo sitio | **nada** |

Los dos que no midieron no son un fallo de la prueba: los puse **donde la
ventana del detector ya tenía una señal de alcance al lado**, que es la
limitación que este archivo documenta desde hace ciclos. Repetido a treinta
líneas de distancia, el trinquete marca la línea exacta. Y el requisito de
motivo lo defiende ahora una prueba directa del patrón, que reemplaza al
inventario de planificación: una marca sin motivo **no exime**, porque si
eximiera, cerrar la deuda sería escribir trece comentarios vacíos y el
trinquete pasaría a certificar que nadie escribió nada.

**4.213 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mi defecto del ciclo, y es el quinto de la misma clase

**Volví a suponer la forma de un ayudante.** Escribí `fl.cross` y `fl.org`
cuando `filtroDeUsuario` devuelve `{ sql, params }`. Y en el mismo arreglo
inventé un JOIN con `ct_dispatches` para llegar a la empresa, cuando
`ct_advances` **tiene su propia columna** — dos suposiciones en cuatro líneas.

Lo vi al leer la firma, que es el paso que llevo cinco ciclos saltándome. La
diferencia esta vez es que lo leí **antes** de correr la suite, no después de
que fallara.

---

## GOS-271 · Mover el esquema a su sitio destapó una fuga entre empresas

### Lo que venía a hacer, y el trinquete que no protegía nada

El trinquete de «esquema creado dentro de archivos de ruta» decía **19** y la
deuda real llevaba ciclos en **6**. Las 13 de `routes/procurement.js` se habían
migrado y el número se quedó.

**Y el trinquete solo avisaba al bajar, con un `console.error`.** Nadie lee un
aviso por consola en una suite de más de cuatro mil pruebas, así que **trece
tablas podían volver a nacer en una ruta sin que nada fallara**. Un trinquete
que solo avisa al bajar no protege la bajada: la documenta. Ahora es **igualdad
estricta en cero**, y lo medí saboteándolo: con el `<=` y el tope viejo, una
tabla nueva en una ruta pasa inadvertida.

Las seis últimas se movieron a `db/schema/governance.js`, `customs.js` y
`quoteLeads.js`, **con el DDL tal cual**: mover y cambiar a la vez hace
imposible saber cuál de las dos cosas rompió algo.

### Y entonces apareció la fuga

`routes/customs.js` **no tenía ni una consulta acotada**. Cualquier usuario que
pasara la puerta del módulo veía el expediente aduanero de las tres empresas:
número de declaración, tributos, partida arancelaria, agencia y fecha de
levante. Y se podía **colgar un expediente de la operación de otra empresa**
pasando su id en el cuerpo, que es la fuga de escritura que este repositorio ya
pagó dos veces.

**Por qué llevaba tanto escondido:** la detectora de aislamiento deriva las
relaciones padre-hija de `PRAGMA foreign_key_list`, y el `CREATE TABLE` vivía
DENTRO del archivo de ruta. La llave foránea a `operations` existía y era
invisible para el detector, porque la tabla solo nacía al montarse la ruta.
Mover el DDL marcó **once consultas de golpe**. Es el mismo patrón que GOS-262:
poner el esquema donde corresponde hace visible lo que llevaba meses tapado.

Se acota por la **operación**, no agregando una columna de empresa: eso sería
una tercera copia del dato que se puede contradecir con el padre.

### Donde me equivoqué, y lo corrigió la suite

Mi primera regla fue «sin operación no hay empresa, así que lo ve solo el
operador de plataforma». **Tres pruebas que ya existían se pusieron rojas y
tenían razón**: abren un expediente sin operación —el caso real de empezar el
trámite antes de que la operación exista— y después le agregan requisitos. Con
mi regla, el expediente quedaba invisible **para quien lo acababa de crear**.

Se atribuye a la empresa de su **creador**, que es el dato que la tabla sí
tiene. Misma decisión que GOS-232 para los documentos sin operación.

### Y la detectora de fugas me corrigió otra vez

La primera versión del arreglo interpolaba el filtro —`${f.sql}`— y la
detectora **siguió marcando las once consultas, con razón**: lee el SQL literal,
así que una condición interpolada le resulta invisible. La condición se escribe
**completa en cada consulta**. La repetición no es descuido: es lo que hace
visible el filtro donde actúa, y es la convención del repositorio desde que un
arreglo en una de siete copias dejó vivas las otras seis.

### Medición

| Sabotaje | Rojo |
|---|---|
| una ruta vuelve a crear una tabla | el trinquete, nombrando archivo y línea |
| el trinquete vuelve a `<=` con el tope viejo | **nada** — que es la prueba del defecto |
| la lista deja de acotar | la fuga de lectura |
| el alta vuelve a creerle al cuerpo | la fuga de escritura |
| el PATCH no acota | «la ajena no modifica» |
| el caso sin operación se esconde de todos | cinco pruebas |

**4.213 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mis defectos del ciclo

1. **Puse `alcanceDeCaso(req)` en un manejador que declara `_req`**, así que
   `req` no existía y la ruta devolvía 500. Lo atraparon **dos** detectoras: la
   de `_req` usado como `req` y la que exige que ninguna lectura devuelva 500
   ante parámetros absurdos.
2. **`INSERT OR IGNORE` en mi siembra se tragó una restricción.**
   `operations.product_category` es NOT NULL, la fila no se insertaba, y la
   prueba falló con «Operación no encontrada» mandándome a buscar el defecto al
   arreglo del alcance, donde no estaba. Es el mismo silencio que esta sesión
   viene cerrando en el código, cometido en una siembra.
3. **Un sabotaje que no saboteó nada**, otra vez: mi reemplazo en el PATCH hizo
   la condición MÁS restrictiva en vez de menos, así que el 404 seguía saliendo
   por otro motivo. Comprobé que el ancla sí coincidía antes de concluir que la
   prueba no medía — y era mi sabotaje el malo, no la prueba.

---

## GOS-270 · El extracto bancario al libro, y por qué no se parece a los otros

Con este cierra el frente: los cuatro documentos que mueven plata —venta, caja
menor, factura de proveedor y banco— ya pueden producir su asiento.

### Lo que distingue a este documento, y es lo que casi lo hace mal

**Una línea del extracto YA EMPAREJADA ya está en el libro.** Eso es lo que hace
la conciliación bancaria. Asentarla otra vez duplicaría el movimiento — el
defecto exacto que esta serie de ciclos viene cerrando. Así que solo entran las
líneas **sin emparejar**: comisiones, el 4x1000, intereses, una transferencia
que no pasó por ningún documento. El rechazo dice **con qué** está emparejada,
para que se pueda ir a revisar.

**Y la cuenta del banco no la decide una regla.**
`acc_bank_accounts.gl_account_code` ya dice a qué cuenta contable corresponde
cada cuenta bancaria, y es obligatoria. Un papel `BANCO` con una sola regla
mandaría **todos** los bancos a la misma cuenta, y con tres empresas y varias
cuentas eso es un saldo bancario que no se puede conciliar con nada. La prueba
lo mide con dos cuentas bancarias distintas contra dos cuentas contables
distintas; saboteé la cuenta del banco para que saliera de una constante y se
puso roja.

**Lo que sí pide la pantalla, y las otras tres no:** qué **es** el movimiento.
Una línea del extracto no dice a qué cuenta va, y el sistema no lo adivina. El
desplegable ofrece **solo** los papeles que ya tienen regla para esa dirección:
ofrecer uno sin regla enseñaría que los botones mienten.

### Dos decisiones más

- **El lado del banco lo decide la dirección**, no la regla: sale plata, el
  banco se acredita. Y por eso hay un tipo de origen por dirección, igual que
  en caja menor: si no, el gasto y el ingreso compartirían regla y uno de los
  dos saldría invertido.
- **Si la regla queda del lado equivocado**, se dice como problema de
  **configuración** con el lado que tiene puesto. No es un error del extracto, y
  decirlo así manda a revisar la regla en vez del banco.
- Se agregó el papel **`INGRESO`**: lo único que quedaba para un abono bancario
  era `SUBTOTAL`, y archivar unos intereses bajo «subtotal» es el mal
  etiquetado que la lista cerrada existe para evitar.

### Medición

| Sabotaje | Rojo |
|---|---|
| se permite asentar una línea ya conciliada | «una línea conciliada se rechaza» |
| la cuenta del banco sale de una constante | dos pruebas, incluida la de agrupación |
| el lado del banco no depende de la dirección | «una entrada debita el banco» |
| no se comprueba que la cuenta sea imputable | «la cuenta de agrupación se rechaza» |
| la lista ofrece papeles sin regla | dos pruebas, incluido el aislamiento |

**4.205 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mi defecto del ciclo, y es el mismo que el anterior a medias

La siembra volvió a chocar con restricciones que no había leído: un `UNIQUE`
sobre la cuenta contable de cada cuenta bancaria, otro sobre el extracto por
cuenta y período, y una **llave foránea** en el emparejamiento que hacía
imposible usar un id inventado.

La diferencia con GOS-269 es que al segundo tropiezo **leí las restricciones de
las tres tablas de una sola vez** —unicidad, foráneas y comprobaciones— en vez
de seguir de a una. Dos corridas en lugar de cuatro.

Y las restricciones resultaron informativas, no un estorbo: que una cuenta
contable pertenezca a **una sola** cuenta bancaria es justo lo que hace correcto
el diseño de sacar el lado del banco de la cuenta bancaria. Y el emparejamiento
con llave foránea obligó a crear un asiento de verdad, así que la prueba del
rechazo mide contra un emparejamiento real y no contra un número inventado.

---

## GOS-269 · La factura de proveedor al libro

### Lo que distingue a este documento de los dos anteriores

Ya guarda el dinero en unidades menores **enteras**, así que no hay conversión
—al contrario de la caja menor, que estaba en coma flotante—. Lo que hay que
respetar es qué significa cada cifra:

    total_minor = subtotal + impuestos − deducciones

calculado por el propio servicio, porque el total no se recibe del navegador
(es el defecto 33 de la auditoría). De ahí que el asiento **cuadre por
construcción**: el débito es subtotal + impuestos, y el crédito es deducciones
+ total, que da lo mismo. La prueba **afirma esa identidad**, para que si
alguien cambia la fórmula del total el asiento no empiece a descuadrar en
silencio.

### `deductions_minor` NO se mapea a retenciones, y el motivo importa

El documento guarda **un solo número** y no dice si es una retención que GLV
practica —un **pasivo** con la DIAN— o un descuento del proveedor, que **baja el
costo**. Son cuentas distintas y lados distintos.

Así que el papel se llama `DEDUCCIONES`, por lo que es, y la cuenta la decide la
regla. Mapearlo a `RETENCIONES` habría afirmado que toda deducción es una
retención. Saboteé exactamente eso y seis pruebas se pusieron rojas. Si hace
falta separarlos, hay que separarlos en el **documento**: es la misma pregunta
**P37**, del lado de las compras.

### Qué estados van al libro

**APROBADA y PAGADA.** Una factura RECIBIDA o EN_REVISION no es todavía un
pasivo aceptado —puede rechazarse— y una RECHAZADA no lo fue nunca. Mismo
criterio que la caja menor: lo que compromete es la aprobación.

Y el asiento se fecha con **la fecha del documento del proveedor**, no la de
recepción ni la de hoy: es la que el proveedor declara y la que cruza con su
propia contabilidad.

### Medición

| Sabotaje | Rojo |
|---|---|
| las deducciones mapeadas como retención | seis pruebas |
| el total tomado como subtotal + impuestos | cinco, incluida la identidad |
| entran las RECIBIDAS | «una recibida no entra» |
| la fecha pasa a ser hoy | «la fecha del proveedor» |
| la lista deja de filtrar por empresa | «la factura de otra empresa» |

**4.192 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mi defecto del ciclo

**Arreglé una siembra incompleta de a una columna.** `supplier_invoices` tiene
tres columnas obligatorias que mi siembra no ponía —`order_kind`, `order_id` y
`route`, esta última con lista cerrada— y las fui descubriendo de a una, con una
corrida de la suite cada vez. Lo que correspondía era **leer la lista completa
de columnas obligatorias de una sola vez**, que es lo que acabé haciendo en el
tercer intento.

No es un defecto del sistema: las seis pruebas fallaban **al insertar**, no al
medir, y esa diferencia es justamente la que distingue una siembra incompleta
de un defecto real. Pero son tres corridas de suite que no hacían falta.

---

## GOS-268 · La caja menor al libro, y la nómina que no tiene nada que asentar

### Caja menor, y dos cosas que decidieron el diseño

**El importe estaba en coma flotante.** `cj_documents.amount` es REAL, y todo el
dinero de GOS va en unidades menores **enteras** justamente porque un centavo en
coma flotante se pierde al sumar mil filas. La conversión se hace **una vez**,
con el motor de dinero y el exponente de la moneda, y no multiplicando por cien
a mano. Saboteé esa conversión por un `Math.round(x * 1000)` y tres pruebas se
pusieron rojas.

Y se pasa un **número**, no una cadena: `fromDecimal("0.005", "COP")` lee el
punto como separador de miles y devuelve 5 — correcto para un campo que teclea
una persona, desastroso para un valor que ya es numérico en la base.

**La caja cambia de lado según la dirección.** En un gasto se **acredita**; en
una reposición del fondo se **debita**. El papel `CAJA` de la tabla de reglas
lleva un solo lado, así que **una sola regla no puede decir las dos cosas** y la
reposición saldría invertida. Contablemente son dos documentos distintos, así
que se nombran distinto: `CAJA_MENOR_SALIDA` y `CAJA_MENOR_ENTRADA`. El valor
`CAJA_MENOR` de GOS-266 se retira — la tabla de reglas nació vacía y nadie pudo
configurar nada con él.

Y de paso: al buscar quién usaba `CAJA_MENOR` encontré que
`tests/factura-de-proveedor.test.js` lo afirma, pero es **otro catálogo** —la
ruta de pago de una factura de proveedor— no el de orígenes de asiento.
Comprobarlo antes de cambiar el valor evitó romper un contrato que no era el
mismo.

**Al libro van los AUTORIZADOS y los PAGADOS.** Un borrador no compromete el
gasto —misma razón que una factura sin consecutivo— y un anulado no lo
comprometió nunca. Es el mismo asunto que P38 un documento más abajo: si el
contador dice otra cosa, se cambia en un sitio.

### La nómina no se puede asentar, y el motivo vale escrito

**El costo de personal se calcula al vuelo y no se guarda en ninguna parte.** No
hay `pr_payroll_runs` ni nada equivalente: `pr_position_salaries`,
`pr_legal_rates` y `pr_operation_dedications` guardan los **insumos**, no la
liquidación.

Así que no hay nada que contabilizar: un asiento necesita un documento que diga
quién lo aprobó, cuándo y con qué cifras. Construir ese documento exige decidir
qué es una liquidación de nómina para GLV —una por empresa y por mes, quién la
aprueba, y si queda congelada o se recalcula— y eso no lo invento. Es **P39**.

**Medido hoy:** `costoDeLaEmpresa` devuelve `total: 0`, `headcount: 0` y
`people_without_position: 8`, con `completo: false`. O sea que el total de la
nómina sale en cero de todas formas hasta que cada persona quede asociada a su
cargo del catálogo, que es la tarea que sigue pendiente del dueño.

### Medición

| Sabotaje | Rojo |
|---|---|
| un solo tipo de documento para las dos direcciones | el mapeo **y** la reposición al débito |
| la conversión multiplicando a mano | la conversión **y** los dos asientos |
| entran los borradores | el borrador **y** el anulado |
| la lista deja de ser derivada | «anular devuelve el documento» |
| la lista deja de filtrar por empresa | «la caja de otra empresa» |
| la pantalla lee un campo inexistente | «lee los nombres reales» |

**4.182 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Sin defectos propios este ciclo

No encontré ninguno mío, y lo digo con cuidado porque la ausencia no es
evidencia: lo que sí hice fue comprobar el valor `CAJA_MENOR` antes de retirarlo
—y resultó que el otro uso era de un catálogo distinto— y leer la firma de
`fromDecimal` antes de llamarla, que es exactamente donde me equivoqué en los
tres ciclos anteriores.

---

## GOS-267 · La factura emitida ya llega al libro, y el reloj volvió a caerse

### Lo que se construyó, y lo que NO se asumió

GOS-266 dejó el motor que convierte un documento en asiento aplicando reglas
que configura el contador. Faltaba llamarlo desde la facturación.

**Lo que no hice fue contabilizar automáticamente**, y el motivo es que exigiría
decidir **cuándo se reconoce contablemente una factura**: al numerarla, al
enviarla, o cuando la DIAN la acepta. Son momentos distintos y la diferencia
cae entre dos meses cuando la factura se numera el 31 y se acepta el 1. Un mes
ya declarado no se corrige a la ligera. Queda como **P38**.

Así que se construyó lo que no depende de esa decisión: la lista de facturas
emitidas que todavía no están en el libro, **con su importe ya mapeado por el
servidor**, y la acción de asentarlas. Nadie vuelve a teclear un asiento, y el
momento lo elige quien tiene que elegirlo.

Tres decisiones que conviene tener escritas:

- **La lista es DERIVADA**, no una tabla. «Está contabilizado» se responde
  comparando el documento contra los comprobantes por su enlace de origen. Una
  tabla de pendientes sería una segunda verdad: anular un asiento dejaría el
  documento marcado como contabilizado para siempre. Así, anularlo lo devuelve
  a la lista **por construcción**, y eso está medido.
- **Las cifras salen del documento**, no del cuerpo de la petición. Si se
  teclearan aparte, el asiento y la factura podrían decir cosas distintas, que
  es el defecto que esto viene a cerrar, no a mover de sitio.
- **El asiento se fecha el día de EMISIÓN**, no el día en que alguien se acordó
  de contabilizarlo. Lo segundo pone la venta en el mes equivocado.

Y la pantalla dice **qué regla falta** en cada factura que no se puede asentar
todavía, con el nombre: así quien la mira sabe qué ir a configurar.

### Una limitación que nombro en vez de taparla

`fe_documents` guarda los impuestos en **una** columna y las retenciones en
**una** columna. Mapear ese agregado al papel `IVA` sería afirmar que todo el
impuesto del documento es IVA, cuando puede traer impuesto al consumo; lo mismo
con retención de fuente, IVA e ICA, que van a cuentas distintas.

Así que el documento se asienta con lo que de verdad sabe: un papel de
impuestos y uno de retenciones. Si para declarar hace falta el desglose, hay que
desglosarlo **en la factura** primero, y eso cambia el documento. Es **P37**.

### El reloj se cayó otra vez, y no lo rompió ningún cambio

La suite falló **a las 00:0x UTC**: `asignacion-de-cargos.test.js` sembraba una
vigencia de salario con `valid_from = date('now')` —la fecha **UTC** de SQLite—
y el panel la compara contra la fecha **local**. En America/Bogota, UTC ya era el
día siguiente: la vigencia quedaba sembrada en el futuro y el cargo salía «sin
costear».

**Es la segunda vez en la sesión** que el reloj del servidor se cae dentro de una
prueba después de estar cerrado en el código — y la detectora que lo prohíbe
mira `services`, `routes`, `middleware`, `db` y `utils`, **no `tests`**. Ahora
también mira las pruebas, y los otros dos sitios latentes quedaron corregidos.

Una siembra con el reloj equivocado no es «solo una prueba»: es una prueba que
dice que el sistema funciona cinco horas al día y miente las otras diecinueve.

### Medición

| Sabotaje | Rojo |
|---|---|
| la fecha del asiento pasa a ser hoy | «es la de emisión» |
| el asiento anulado sigue contando como contabilizado | «la lista es derivada» |
| entran los borradores sin numerar | «un borrador no entra al libro» |
| el anulado se asienta | «un anulado no se asienta» |
| los papeles en cero se incluyen | el mapeo **y** «dice qué falta» |
| la lista deja de filtrar por empresa | «la factura de otra empresa» |
| la pantalla lee un campo inexistente | «lee los nombres reales» |
| vuelve el reloj UTC a la siembra | la detectora ampliada |

**4.171 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mis defectos del ciclo

1. **Reemplacé dentro de plantillas de texto con concatenación de comillas.**
   `'" + fechaLocal.hoy() + "'` dentro de comillas invertidas es texto literal,
   no interpolación: habría metido esa cadena cruda en el SQL. `node --check`
   pasó, porque es una cadena válida. Lo vi al leer el resultado en vez de
   confiar en que el reemplazo «se aplicó».
2. **Mi detectora nueva acusó a lo correcto.** Prohibía también
   `datetime('now')`, y marcó una siembra mía de un sello de hora, que en UTC
   está bien — es la misma razón por la que el archivo ya eximía
   `DEFAULT (datetime('now'))`. La ajusté al caso que de verdad se rompe a
   medianoche, la fecha, y después la saboteé para comprobar que sigue
   mordiendo.
3. **Delimité mal un bloque al extraer campos de la pantalla:** usé el
   componente de al lado como límite inferior y resulta que se declara ANTES,
   así que el rango salía vacío. La prueba falló en vez de pasar, porque
   afirma que la extracción encuentra un mínimo de campos: una extracción que
   no encuentra nada tiene que fallar, no pasar.

---

## GOS-266 · El libro contable ya se puede alimentar, y un detector de pantallas en blanco

### Lo que construí, y lo que deliberadamente NO

GOS-265 dejó medido que **nada en la aplicación creaba un comprobante**: el
libro existía y había que teclearlo aparte. La pieza que faltaba y que sí se
puede construir sin asumir reglas de negocio es la **tabla de reglas de
contabilización**: qué cuenta y qué lado mueve cada parte de cada documento.

**Lo que el motor no hace es la mitad que importa.** No decide a qué cuenta va
nada. Cuando falta una regla **se niega y dice cuál falta**: nunca adivina una
cuenta, nunca usa una «cuenta por defecto», nunca deja el asiento a medias. Una
cuenta equivocada produce un balance que **parece** correcto y está mal, y nadie
va a ir a revisarlo. Una «cuenta por defecto» habría hecho pasar todas las
pruebas del archivo menos la primera, y habría sido el defecto más caro de la
sesión.

Tres decisiones que conviene tener escritas:

- La **justificación es obligatoria**. Es lo que se le responde a un revisor que
  pregunta por qué el flete de exportación va a esa cuenta: una regla sin motivo
  escrito es una cuenta que nadie puede defender seis meses después.
- La cuenta tiene que ser **imputable**. Una regla que apunta a una cuenta de
  agrupación produce asientos que el libro mayor no puede presentar, y el error
  aparecería al contabilizar la primera factura del mes en vez de al configurar.
- Si las reglas no cuadran, se dice **como problema de configuración**, con la
  diferencia en cifras. No es un error del documento: decirlo así manda a
  revisar las reglas en vez de la factura.

Y el motor **delega en `crearComprobante`**, que ya valida la partida doble, el
período cerrado y —desde GOS-265— que un documento no se contabilice dos veces.
Un segundo camino de escritura sería un segundo sitio donde esas tres reglas se
desincronizan.

### El detector de pantallas en blanco, y los tres defectos que encontró

`vite build` compila una pantalla que referencia una variable que no existe
**sin decir una palabra**: el JSX es válido y el fallo aparece al renderizar.
Cometí ese error **dos ciclos seguidos** —un estilo que no estaba definido en
GOS-265 y una función que me inventé en este— y el build no vio ninguno. El
dueño pidió dos veces que no hubiera pantallas en blanco, así que puse el
detector: `eslint.config.mjs` con **una sola regla**, `no-undef`, y una prueba
que la corre y que **se mide saboteando una pantalla** con un identificador
inventado.

Al ponerlo aparecieron dos que no eran míos:

**El bloque de NIT duplicado —su respuesta C5— estaba pegado en
`ClientDetailModal` sin el estado que necesita.** `yaExiste`, `avisoNit`,
`buscandoNit` y `buscarPorNit` se declaran en `CreateClientModal`, no ahí. Un
identificador no declarado lanza al renderizar, así que ese modal **no se podía
pintar**. Hoy no se nota porque el componente está declarado y nadie lo monta:
era una trampa puesta para quien lo conectara. Y **tampoco corresponde ahí**: en
el expediente de un cliente que ya existe, buscar «¿este NIT ya está
registrado?» lo encontraría a él mismo y avisaría, en cada apertura, que el
cliente duplica al cliente. Lo que protege el caso real —editar el NIT y ponerle
el de otro cliente— es el servidor, que lo rechaza nombrando el expediente que
ya lo tiene.

**Dos «chequeos» del monitor de salud que mentían.** Decían
`const { x } = require ? {} : {}`, con las dos ramas del ternario **idénticas** y
el valor sin usar. Y `require` no existe en un módulo de navegador, así que la
referencia lanzaba, el `try/catch` la atrapaba, y el monitor devolvía **para
siempre** un aviso cuyo texto era «require is not defined». Dos avisos
permanentes que mandan a buscar un defecto que no existe, en el panel que existe
para decir si el sistema está sano. Ahora dicen UNKNOWN y «sin implementar»: un
chequeo que miente es peor que uno que falta, porque el que falta no se cree.

### Y uno que provoqué yo mismo, que el detector de campos sí vio

Mi panel declaró `const cuentas = useDatos(...)`, y el panel de conciliación
bancaria —en el mismo archivo— ya tenía un `const cuentas`. El detector de
campos de pantalla empareja variable con ruta **con un mapa por archivo**, así
que mi declaración posterior se lo pisó y **la tabla del banco dejó de estar
vigilada**. Lo dijo al cambiar su lista de saltos, que para eso es una lista de
nombres y no un número. Renombrado, con el motivo escrito al lado.

### Medición

| Sabotaje | Rojo |
|---|---|
| una «cuenta por defecto» en vez de negarse | «sin reglas no contabiliza» **y** el aislamiento |
| el motor no dice cuáles faltan | «dice cuáles faltan» |
| el descuadre se reporta como error del documento | «lo dice como configuración» |
| la justificación deja de ser obligatoria | «exige motivo escrito» |
| se acepta una cuenta de agrupación | «exige cuenta imputable» |
| las reglas dejan de ser por empresa | «no gobiernan a la otra» |
| la pantalla lee un campo que el servicio no devuelve | «lee los nombres reales» |
| un identificador inventado en una pantalla | el detector nuevo |

**4.160 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mis defectos del ciclo, y uno es el mismo de ayer

1. **`module.exports` en el medio del archivo, SEGUNDO CICLO SEGUIDO.** En
   GOS-264 agregué entradas a un `module.exports` que estaba 300 líneas antes de
   las constantes nuevas, el módulo reventó al cargarse, **escribí el comentario
   explicándolo**, y lo volví a cometer al día siguiente en otro archivo.
   `node --check` no lo ve: es sintaxis válida.
2. **`aMenoresRef(...)`, una función que me inventé.** El build no la ve y
   revienta al renderizar. Es la que motivó el detector.
3. **Un sabotaje que no saboteó nada.** Mi medición de la justificación
   obligatoria salió verde, y no porque la prueba fuera mala: el ancla aparecía
   **tres veces** en el archivo y mi reemplazo tocó la de otra función. Lo vi
   porque un sabotaje sin rojo no se acepta como «está bien medido». Repetido
   contra el sitio correcto, dio su rojo.
4. **Un detector que leyó mi propio comentario**, tercera vez en la sesión: el
   comentario que explica por qué quité el `require` cita el `require`. Obliga a
   borrar la explicación para que pase, y la explicación es lo que impide que
   vuelva.
5. **`ambiguous column name: active`**, porque la consulta de reglas une con el
   catálogo de cuentas, que también tiene `active`. SQLite lo rechaza al
   ejecutar, no al preparar, así que solo se ve al llamar.

---

## GOS-265 · Un documento se contabilizaba dos veces, y el libro no lo impedía

### Lo que medí antes de elegir el trabajo

El orden de trabajo del ciclo traía dos listas, y **las dos ya estaban hechas**:
los defectos de técnica de la auditoría de funcionalidad (48-51, 53-56, 44-47,
34-36, 52, 55, 57, 58) y el documento soporte para compras a quien no factura.
Verifiqué contra el código los dos marcadores que eran ambiguos —uno decía
«CERRADO» y era parte del título— porque un documento que afirma estar cerrado
sin estarlo es la dirección peligrosa.

Y al mirar el libro contable encontré algo más grande que lo que venía a hacer:
**nada en la aplicación crea un comprobante.** Las únicas llamadas a
`crearComprobante` están en las pruebas y en la ruta. O sea que la factura que
GOS emite no produce su asiento, la nómina tampoco, la caja menor tampoco: el
libro existe y hay que teclearlo aparte. Lo dejo escrito como lo que es —el
hueco más grande del frente contable— y **no lo cierro inventando qué cuenta
mueve cada documento, que es exactamente lo que decide un contador** (P29).

### El defecto que sí pude cerrar

`acc_vouchers` guardaba `source_kind` y `source_id` —de qué documento salió el
asiento— y **nada** impedía que el mismo documento produjera dos: ni un índice,
ni una comprobación. Dos clics en «contabilizar» sobre la misma factura la
cuentan dos veces en el estado de resultados, y **el balance que se firma
declara una venta que no existió.**

Es la misma clase que el doble clic de la factura electrónica (defecto 48), un
piso más abajo: allá se gastaban dos consecutivos de la DIAN, acá se duplica la
utilidad.

Y `source_kind` era **texto libre**, así que dos asientos de la misma factura
escritos «FACTURA» y «FACTURA_VENTA» no se reconocen como el mismo documento: el
control que acabo de poner no los habría visto.

### La mitad que casi rompí, y por eso el índice lleva tres condiciones

Un índice único simple sobre (empresa, tipo, número) **rompería los reversos**:
`reversar` copia a propósito el enlace al documento de origen, así que el asiento
de reverso choca con el que reversa. **Un arreglo que impide corregir un asiento
mal contabilizado es peor que el defecto.** Por eso el índice excluye los
reversos y los anulados:

- `reverses_id IS NULL` — el reverso no compite con su original.
- `status <> 'ANULADO'` — anulado el asiento equivocado, el documento se puede
  volver a contabilizar.
- ambos campos no nulos — los asientos tecleados a mano no se estorban entre sí,
  que si no se podría escribir **uno solo por empresa**.

Y la comprobación va también en el servicio, antes de escribir: un choque de
índice sale como error que la persona no puede interpretar. El rechazo dice cuál
asiento ya existe, en qué estado está y qué hacer.

### Medición

| Sabotaje | Rojo |
|---|---|
| sin la comprobación previa, solo el índice | el rechazo legible **y** volver a contabilizar tras anular |
| el índice deja de excluir los reversos | «reversar sigue funcionando» |
| el índice deja de excluir los anulados | «tras anular se puede volver a contabilizar» |
| el origen vuelve a ser texto libre | «el tipo sale de la lista» |
| el índice pierde la empresa | «una empresa no bloquea el documento de otra» |

**4.146 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mi defecto del ciclo

Puse `style={fila}` en la pantalla contable copiando la convención de otras
pantallas, y **`fila` no existe en ese archivo**. El build pasó sin una palabra
—`style={undefined}` es válido en React— así que el bloque nuevo habría salido
con los campos uno debajo del otro en vez de en línea, sin error en ninguna
parte. Lo vi al buscar la definición que daba por hecha, que es el mismo
descuido de los tres del ciclo anterior: suponer en vez de leer.

### Lo que queda escrito para el ciclo que viene

**Que nada alimente el libro** es el hueco grande, y la pieza que sí puedo
construir sin asumir reglas es una **tabla de reglas de contabilización** que el
superadministrador llena —qué cuenta y qué sentido mueve cada parte de cada
documento— con el motor que las aplica y que **se niega a contabilizar cuando
falta una regla, nombrando la que falta**, en vez de adivinar la cuenta. Ese
patrón es el que el dueño ya pidió para los requisitos sanitarios en P2.

---

## GOS-264 · La tasa de mortalidad del ganado decía cero con muertes registradas

### El defecto, medido antes de tocar nada

`mortalityRate` calcula la tasa de mortalidad de un lote leyendo
`animal_events` con `event_kind = 'MORTALIDAD'`, agrupada por etapa. En todo el
repositorio había **cero INSERT sobre `animal_events`**: ninguna ruta, ningún
servicio, ninguna prueba.

Y mientras tanto la parada de bienestar **sí** registra muertes — en
`journey_welfare_log.mortality`, que es **otra tabla**. Consecuencia: alguien
anota tres animales muertos en una parada y `GET /lots/:id/mortality` responde
`deaths_total: 0`, `rate_pct: 0` y «sobreviven todas».

La propia función dice en su comentario que es «la cifra con la que se mide a un
exportador y con la que una autoridad sanitaria decide si vuelve a autorizar una
ruta». Reportaba cero con muertes registradas en el sistema.

**Y el aviso de la parada decía, literalmente, «eso entra en la tasa de
mortalidad del lote».** No entraba. Un mensaje que promete lo contrario de lo
que pasa es peor que no avisar: quien lo lee da el dato por registrado y no
vuelve a mirar.

Es la misma clase que la dedicación de nómina: un cálculo correcto sobre una
tabla que nadie puede llenar. Un cero que nadie puede cambiar es peor que no
tener la función, porque parece un dato.

### Por qué no se arregla haciendo que la tasa lea la bitácora de viaje

Porque un animal no solo muere en la carretera: muere en cuarentena, en el
puerto y en el mar. Si la tasa leyera `journey_welfare_log`, las muertes de las
otras etapas quedarían fuera y el número seguiría mintiendo, nada más que por
menos. `animal_events` es la historia completa del lote; la parada de viaje es
**una** de sus fuentes.

### Y la muerte no se puede contar dos veces

Si la parada escribe su mortalidad en la historia y además alguien la registra a
mano, el mismo animal se cuenta dos veces y la tasa que el exportador presenta
se infla. El evento que nace de una parada queda atado a ella con
`source_welfare_log_id` **único y parcial** —los hechos registrados a mano no
tienen parada de origen—, así que re-registrar la misma parada devuelve el
evento que ya existe en vez de sumar otra muerte.

### La etapa no tiene valor por omisión, aunque la columna lo tenga

El esquema trae `DEFAULT 'VIAJE'`. Aceptarlo en silencio significa que una
muerte en **cuarentena** o en el **puerto** quedaría contada como muerte en
carretera — y la tasa se reporta por etapa justamente para separar eso: es la
diferencia entre un problema de origen y un problema de transporte, que es lo
que una autoridad mira. Quien registra el hecho sabe en qué etapa pasó; el
sistema no.

Así que la etapa es obligatoria y sale de una lista cerrada que sirve el
servidor, y **las etapas quedan como pregunta abierta (P35) con el valor por
omisión a la vista**, porque cuáles son las fases del viaje de GLV no me
corresponde inventarlo.

### Lo demás del ciclo

- **No se puede perder más ganado del que se embarcó.** No es una regla de
  negocio: es aritmética del lote, y una mortalidad mayor al 100 % no se puede
  presentar ante nadie. La guarda dice cuántas van y cuántas caben.
- Las **cabezas** pasan por la guarda de cifras ambiguas: «1.200» como 1,2 es el
  defecto de GOS-193, y son animales.
- **Pantalla nueva** en ganadería, «Historia del lote», con la mortalidad por
  etapa. Sin la pantalla, el trinquete de endpoints sin camino habría subido
  tres.
- `animal_events` **sale de la lista de tablas que nadie escribe.** Quedan tres,
  todas del expediente sanitario y todas dependientes del dueño.
- **P36 nueva:** cómo se identifica cada animal. El esquema trae `CARAVANA` por
  omisión, o sea que un animal registrado sin decir cómo se identifica queda
  marcado como si llevara caravana. El registro individual **no se construye**
  hasta que el dueño lo diga: el expediente afirmaría algo que nadie dijo.

### Medición

| Sabotaje | Rojo |
|---|---|
| la parada no alimenta la historia | «la parada mueve la tasa» **y** «no se cuenta dos veces» |
| la etapa acepta el valor por omisión | «la etapa es obligatoria» |
| sin tope de mortalidad | «no se pierde más de lo embarcado» |
| el índice de la parada deja de ser único | «la misma muerte no se cuenta dos veces» |
| la pantalla lee un campo inventado de la tasa | la detectora de campos, ya ensanchada |

**4.137 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mis defectos del ciclo

**Tres, y los tres de suponer una API en vez de leerla.** Se está volviendo el
patrón de la sesión.

1. **`leerCifra` devuelve `{ ok, value }`, no un número**, y su segundo
   argumento es el nombre del campo, no las opciones. Traté el resultado como
   número y pasé las opciones en el lugar del nombre: **todo entero legítimo
   salía rechazado**. Lo delataron cinco pruebas de seis.
2. **`module.exports` estaba a 300 líneas del final** y le agregué las entradas
   nuevas; las constantes se declaran después, así que el módulo reventaba al
   cargarse. `node --check` no lo ve, porque es sintaxis válida: lo vi al cargar
   el módulo, que es el paso que me había saltado.
3. **La detectora de aislamiento marcó mi consulta del animal individual**, que
   se salvaba por el vecindario — el mismo defecto que cerré en GOS-219. El
   filtro va dentro de la consulta.

Y una cuarta cosa que **no** fue defecto pero casi: la detectora de campos de la
pantalla no recorría la raíz de la tasa, así que los seis campos de la pestaña
nueva **no se comparaban contra nada**. Es la tercera vez que esta lista se
queda corta en esta misma pantalla. La ensanché **y después saboteé la pantalla
con un campo inventado** para comprobar que sigue mordiendo: ensanchar un
detector sin medirlo después es lo que lo convierte en sello de goma.

---

## GOS-263 · Los silencios que deben seguir siendo silencios, pero contados

Cierra los `catch` vacíos que GOS-262 dejó nombrados sin medir.

### Por qué no se arreglan quitando el `catch`

Hay `try/catch` vacíos que están **bien**: la bitácora no puede detener un
despacho, y el registro de una negación de acceso no puede detener la negación.
Quitarlos convertiría un fallo del rastro en un fallo de la operación, que es
peor que el defecto.

Lo que no está bien es que nadie se entere. Este proyecto ya lo pagó: la
inserción en `audit_log` falló en **todas** las llamadas durante mucho tiempo
—faltaban columnas y `username` es NOT NULL— y **once módulos creían dejar
rastro y no dejaban ninguno**. El `catch` vacío no causó ese defecto; lo
mantuvo invisible hasta que alguien fue a buscar un rastro que no existía.

Así que el silencio se conserva **hacia la operación** y se rompe **hacia quien
diagnostica**: `utils/silencios.js` cuenta cada fallo, guarda un ejemplo por
tipo y lo saca por consola una vez. Cuatro sitios pasan por ahí: la bitácora de
`_helpers`, el registro de negaciones de `tenantScope` —que es la auditoría del
aislamiento entre las tres empresas—, los `entity_events` de aduanas, y la firma
de la URL de descarga de documentos de cliente.

**La lista tiene techo a propósito.** Si la bitácora se cae, falla en cada
petición: una lista sin cota es el mismo defecto que tenía el mapa del limitador
antes de GOS-261. Se guardan 40 ejemplos y se cuenta el resto — para
diagnosticar hace falta **un** ejemplo y el número, no diez mil copias del mismo
mensaje.

### Dos que no eran silencios, eran defectos

**La URL de descarga de un documento de cliente.** Si la firma fallaba, `url`
se quedaba en `doc.url`, que para un documento guardado en R2 es nulo: la
respuesta salía **200 con `{ url: null }`** y la persona veía un enlace que no
abre, sin una palabra de por qué. Un 200 vacío manda a buscar el defecto al
navegador, donde no está. Ahora dice que no se pudo generar el enlace y que el
archivo sigue guardado.

**Los dos `ALTER TABLE tasks` de `governance.js`**, minificados en una línea con
`catch(_){}`, tenían el mismo riesgo que `safeAlter` antes de GOS-262. Pasan por
el mismo mecanismo que los otros 134.

### Medición

| Sabotaje | Rojo |
|---|---|
| el `catch` de la bitácora vuelve a estar vacío | «el fallo queda contado» |
| el registro sin techo | «una bitácora caída no es una fuga de memoria» |
| la bitácora no escribe nada | «ningún rastro se perdió» |

**4.131 pruebas, 0 fallas** en las tres zonas.

### Mi defecto del ciclo

**La primera versión de la prueba medía cero porque no ejercía el camino.**
Usaba `POST /clients`, que no audita, así que «ningún rastro se perdió en
silencio» pasaba porque no se escribía ningún rastro. Pasó de casualidad y la
delató su propia mitad: la prueba del fallo provocado tampoco contaba nada.
Ahora usa una ruta que sí audita **y afirma que la fila quedó**, porque «cero
silencios» no puede significar «cero escrituras».

Y un segundo, menor: mi comprobación de «¿ya tiene el require?» buscaba el texto
`utils/silencios` en el archivo, y **el comentario que acababa de escribir lo
mencionaba**, así que se saltó el archivo. Misma clase que el detector del ciclo
anterior que se marcó a sí mismo: comprobar presencia por texto sin distinguir
código de comentario.

---

## GOS-262 · Los silencios del esquema, y un 500 que llevaba meses escondido ahí

**Expediente de migración 7.5 y 7.7, los dos últimos puntos de la sección.**

### El registro de peticiones (7.5)

Había un `console.log("→ " + método + " " + ruta)` al LLEGAR cada petición, sin
condicionar a producción y sin forma de apagarlo. El costo por petición es real,
pero el defecto mayor es otro: **la línea anunciaba la llegada y nunca decía qué
pasó**. Un registro de acceso sin estado ni duración no sirve para encontrar el
500 que se está buscando —lo único que se hace con un registro de acceso— y
cuesta exactamente lo mismo que uno que sí sirve.

Y `middleware/requestLogger.js` existía desde hacía tiempo, hacía lo correcto, y
**ninguna parte del sistema lo usaba**. Ahora se monta: una línea JSON al
terminar, con estado, duración, id de petición y **de qué empresa venía** —tres
empresas comparten el proceso, y sin ese campo un registro de 10.000 líneas no
dice a cuál se le cayó algo—. `LOG_PETICIONES=off` lo apaga entero, para el
servidor propio detrás de un proxy inverso que ya lleva el suyo.

También se quitó la escritura sincrónica por **cada imagen servida** por el
proxy, cuyo único dato era un hostname que es siempre el mismo.

Y se borró el `SENSITIVE_HEADERS` del registrador: seis encabezados «que nunca
deben aparecer en los registros» y **ninguna línea del archivo lo leía**. Una
constante con ese nombre, en un registrador que no filtra nada, no protege:
enseña confianza falsa a quien añada el registro de encabezados después. Lo que
hace cumplir la regla es la prueba, que manda un Authorization, una cookie y un
token en la cadena de consulta y afirma que ninguno sale en la línea.

### Los `catch` vacíos del esquema (7.7)

`safeAlter` era `try { db.exec(sql); } catch (_) {}` y lo usan los 16 módulos de
esquema para sus 134 `ALTER TABLE`. Tapaba dos cosas distintas con el mismo
silencio: «la columna ya existe», que es inocuo, y «esa tabla no existe
todavía», que no lo es en absoluto.

Ahora la primera sigue callada —a propósito: si gritara, el arranque escupiría
134 avisos y el que importa se perdería— y cualquier otra queda registrada en
`db.alteracionesRechazadas`. Se agregaron `safeIndex` y `safeRelleno` por los
otros dos modos de fallo silencioso.

**La mitad que convierte el arreglo en garantía** es la prueba que afirma que en
una base nueva y completa esa lista queda **vacía**. Un `console.error` que
nadie lee es otra forma de silencio.

### Lo que encontró en su primer arranque

Los cuatro `ALTER TABLE media_assets` de GOS-07A corrían **70 líneas antes del
CREATE**. Fallaban con «no such table», el silencio se los tragaba, y el CREATE
tampoco declara esas columnas. O sea: en **cualquier instalación nueva**
`language`, `author_id`, `dam_version` y `dam_status` no existían — y como
`DELETE /media/:id` y `POST /media/:id/restore` escriben `dam_status`, **borrar
una imagen devolvía 500**. En la base de esta sesión funcionaba porque la tabla
venía de antes, que es exactamente por qué nadie lo había visto.

Es el defecto (b) de la sección 5.2 del expediente, vivo, encontrado por el
propio arreglo. Movidos después del CREATE, con prueba de conducta que borra y
restaura una imagen de verdad.

### Y un punto del expediente que estaba mal reportado

El expediente decía que el `catch` de `rbac.js:55` era «un camino de degradación
en el control de acceso»: que si la consulta de permisos falla, la decisión cae
al eje de nivel de rol. **No es así** — debajo del `catch` hay un 403. Falla
cerrado. El expediente le creyó al comentario del archivo, que era el que
mentía.

Tercera vez en la sesión que un documento está desactualizado, y en la dirección
más peligrosa: reportando como abierto algo que está cerrado. Por eso cada punto
se mide contra el código antes de tocarlo.

Se corrigió el comentario, se agregó el `console.error` que faltaba —negar en
silencio es correcto para la seguridad e inútil para el diagnóstico: si la tabla
de permisos se cae, todo el mundo recibe 403 y nadie sabe por qué— y se escribió
la prueba, porque `requirePermission` **no tenía una sola**.

### Medición

Ocho sabotajes, ocho rojos distintos, todos restaurados:

| Sabotaje | Rojo |
|---|---|
| `LOG_PETICIONES` ignorado | «off lo apaga» |
| el registrador no se monta | «por omisión sí registra» |
| registra `originalUrl` en vez de `path` | «no filtra el token» |
| registra al llegar, no al terminar | «un 500 queda registrado como 500» |
| sin el campo de empresa | «dice de qué empresa venía» |
| los ALTER vuelven antes del CREATE | la lista vacía **y** borrar la imagen |
| `safeAlter` grita por columna duplicada | la lista vacía **y** el silencio a propósito |
| el `catch` de rbac degrada al nivel | «se niega, no se degrada» |

**4.127 pruebas, 0 fallas** en America/Bogota, Asia/Tokyo y Etc/GMT+12.

### Mi defecto del ciclo

Dos, los dos de adivinar nombres. El detector que afirma que el registro de
llegada no volvió **se marcó a sí mismo**: el comentario que explica por qué se
quitó cita el código quitado. Un detector que lee comentarios obliga a borrar la
explicación para que pase, y la explicación es justamente lo que impide que
vuelva; ahora lee solo líneas de código.

Y escribí la prueba de conducta contra una API del arnés que **inventé**
—`H.makeApp()` con `H.seed({role})`, `srv.delete(...)`, `H.stop()`— en vez de
leer la real. No falló: **se quedó colgada**, porque sin `stop` el servidor
mantenía el proceso vivo. Es la tercera vez en la sesión que adivino un nombre
en lugar de leerlo.

---

## GOS-261 · Los avisos dejan de mandar al sitio equivocado, y la purga deja de ser al azar

Cuarto punto medido de la sección 7. El **7.8** tenía seis cosas; medí las seis.

**Una ya estaba cerrada:** el respaldo usa `db.backup()` —la API de respaldo en
línea de SQLite— y no `readFileSync` sobre una base en WAL caliente. Ése era el
peor de los seis, porque un respaldo corrupto no se descubre hasta restaurarlo.

### Veintidós mensajes que mandaban al sitio equivocado

El sistema decía qué hacer «en las variables de entorno de Railway» o «cree un
Volumen de Railway». **GLV se va a un servidor propio**, así que esas
instrucciones son falsas: en un servidor Linux no hay ningún panel donde crear
un volumen, hay un disco que se monta.

Un aviso que manda a quien instala al sitio equivocado **es peor que no tener
aviso, porque el aviso se obedece.** Y el peor de todos es el de `/data`, porque
lo que está en juego es que **cada despliegue borra la base de datos** si ese
directorio no persiste. Ese aviso ahora dice **qué** hace falta —que `/data`
persista— y deja el **cómo** a quien administre, que es quien sabe si eso es un
volumen, una partición o un montaje de red.

### El mensaje del puerto mentía

Decía «defaulting to 3001» y el valor por omisión real es **8080**, tres líneas
más arriba en el mismo archivo. Es lo primero que se lee cuando el primer
arranque no responde, así que manda a buscar al puerto equivocado.

### La purga del limitador dependía del azar

La limpieza de entradas viejas corría con `Math.random() < 0.001`: una vez cada
mil peticiones **en promedio**, y sin cota. Con el tráfico de una empresa —no de
un sitio público— puede no correr en horas, y el mapa guarda una entrada por cada
IP que haya pedido algo: fuga de memoria lenta.

Ahora purga **por tiempo**, a lo sumo una vez por ventana y solo cuando hay
actividad. No con `setInterval`, que fue lo primero que pensé: un temporizador
mantiene el proceso vivo y hay que acordarse de desacoplarlo —ya pasó en este
repositorio— y además purgaría aunque no llegue ninguna petición.

Y expuse el tamaño del mapa, porque **sin eso la purga solo se puede comprobar
leyendo el código**, que es afirmar que está escrita y no que corre.

### Mi defecto: escribí un detector que marcó algo que está bien

Mi primera versión de la prueba buscaba el nombre de la plataforma en cualquier
mensaje, y señaló esta línea:

```
console.log("[CORS] auto-allowed in dev: localhost, 127.0.0.1, *.up.railway.app");
```

Esa línea **no manda a nadie a ninguna parte: describe** qué orígenes se permiten
en desarrollo, y uno de ellos de verdad es ése. Nombrar la plataforma ahí es
decir la verdad.

La distinción que importa es otra: el problema son los mensajes que
**instruyen** —«ponga esto allá», «cree aquello»— porque esos se obedecen. Un
detector que marca una afirmación verdadera **enseña a ignorar al detector**, que
es el peor resultado posible. Corregido, con el caso escrito dentro.

### Lo que queda de 7.8, y es decisión suya

**El limitador de peticiones vive en la memoria del proceso.** Con más de un
worker —cluster, PM2, varias réplicas— el límite se multiplica por el número de
procesos y deja de proteger. **No lo cambié porque depende de cuántos workers va
a correr el servidor propio**, que es decisión suya; con uno solo, lo que hay
está bien. Queda en el expediente.

**4.108 pruebas, 0 fallas** en las tres zonas (eran 4.103).
