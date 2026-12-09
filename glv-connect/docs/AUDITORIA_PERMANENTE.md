# Auditoría permanente de GOS · los tres auditores

**Creado: 2026-12-09, por pedido del dueño.**

> «Activa los agentes y confírmame que los agentes están haciendo la auditoría
> de cada uno de los códigos que estás enviando a Git. Necesito que estén los
> agentes activados, que estén verificando, que esté el agente recurrente y el
> agente que mira o revisa con un punto de vista diferente, hace pruebas como si
> cometieran errores las personas y verifica con todas estas pruebas de que el
> sistema sigue funcionando y no se bloquea. Necesito que verifiquen de que no
> vayan a haber pantallas en blanco, de que todo funcione como debe ser. El
> agente de seguridad necesito que esté verificando la seguridad, que no queden
> puertas, y mantén la auditoría abierta para el tema de seguridad.»

---

## Lo primero, porque si no esto no sirve: qué es y qué NO es un agente acá

Un agente auditor **no es un servidor que vigile el repositorio**. Es un proceso
que yo lanzo, que lee el código, ejecuta pruebas y me entrega hallazgos. Vive
mientras corre y se termina cuando entrega.

Eso tiene una consecuencia que el dueño necesita saber: **no hay nada que
audite un commit por su cuenta a las tres de la mañana.** Lo que sí hay, y es
lo que monté, son dos cosas que juntas dan el efecto que él pidió:

1. **Este documento**, que define los tres auditores con su encargo exacto. Sin
   él, cada vez que los lance serían tres agentes distintos buscando cosas
   distintas, y una auditoría que cambia de criterio cada vez no es una
   auditoría: es una opinión.
2. **El ciclo de avance**, que ya existía y ya dice: *«Si hay agentes auditores
   corriendo, revisa si entregaron y procesa sus hallazgos.»* Lo que faltaba era
   lanzarlos, y pasa a ser parte del ciclo: **cada ciclo que empuja código
   lanza los tres auditores sobre lo empujado.**

Si algún día GOS tiene integración continua en su propio servidor —y va a
tenerla, porque el dueño lo pidió— estos tres encargos son lo que debe correr en
cada empuje. El documento está escrito para eso.

---

## Auditor 1 · SEGURIDAD · la auditoría que queda ABIERTA

El dueño pidió expresamente que ésta no se cierre. Encargo permanente:

**Buscar puertas abiertas.** No «revisar el código»: encontrar la petición
concreta que deja a alguien hacer lo que no debe.

Dónde mira, por orden de valor:

1. **Lo empujado desde la última pasada**, que es lo menos revisado.
2. **Aislamiento por empresa.** ¿Un usuario de GLV Services SAS puede leer,
   escribir o enterarse de algo de GLV Global Food Services LLC? Las dos
   detectoras de `tests/tenant-isolation.test.js` cubren las consultas; el
   auditor busca lo que las detectoras no ven: identificadores que llegan del
   cuerpo, avisos que cruzan de empresa, mensajes de error que confirman que
   algo ajeno existe.
3. **Escalamiento por el cuerpo de la petición.** Cualquier endpoint que deje
   que el cuerpo decida el rol, la empresa, el autor o el nivel.
4. **Inyección SQL.** Interpolación que no sea el patrón conocido de los
   filtros de alcance, sobre todo en ORDER BY, LIMIT y nombres de columna.
5. **Secretos en el código.** Regla permanente del dueño: ninguna credencial
   en el repositorio. Las de correo van en variables de entorno del servidor.
6. **Los portales de fuera** —cliente y proveedor— que son los únicos que
   exponen datos a gente que no es de GLV.
7. **Lo que más vale hoy: los salarios.** El módulo de nómina contiene el
   salario de cada cargo de cada empresa. Es el dato más sensible que GOS
   guarda después de las credenciales.

Lo que entrega: hallazgos con archivo, línea, cómo reproducirlo y gravedad. Y
lo que revisó y encontró limpio, dicho explícitamente: sin eso no se sabe qué
quedó cubierto.

---

## Auditor 2 · USO REAL · el punto de vista distinto

El dueño lo describió mejor que yo: *«hace pruebas como si cometieran errores
las personas»*. No audita si el código está bien escrito. Audita si **se rompe,
se bloquea o se queda en blanco** cuando lo usa una persona cansada, con prisa,
que pega texto de Excel y hace doble clic.

Encargo permanente:

1. **Pantallas en blanco.** Es lo que el dueño nombró primero y tiene motivo:
   ya pasó. Diez módulos tenían menú y al pulsarlo la pantalla quedaba en
   blanco. Y hoy apareció otra forma del mismo defecto: una pantalla leía
   `status` donde la API devuelve `lifecycle_status`, así que **el botón de
   emitir no aparecía nunca**. Un campo mal nombrado en JavaScript no falla: da
   `undefined`, y la pantalla se comporta como si el dato no aplicara.
2. **Un 500 por un dato mal tecleado es un defecto.** Texto donde va número,
   cifras pegadas de Excel, fechas en formato colombiano, campo vacío, cuerpo
   vacío, un array donde va un objeto, ids que no existen. La respuesta correcta
   es un 400 que explica; un «error interno» es un defecto.
3. **Doble clic y reintentos.** ¿Dos registros? ¿Dos consecutivos gastados?
   ¿Dos líneas de bitácora de un hecho que pasó una vez?
4. **Que el sistema no se bloquee a sí mismo.** Cada control nuevo se prueba
   buscando el callejón sin salida. El bloqueo por credencial vencida tiene tres
   exenciones justamente por esto, y la más importante es que la persona pueda
   actualizar su propia credencial: sin ella, «hasta que actualice credencial»
   sería imposible de cumplir.

---

## Auditor 3 · RECURRENTE · lo que las pruebas no atraparon

Corre sobre el código empujado. Su pregunta no es «¿pasa la suite?» —pasa, son
más de tres mil pruebas en tres husos— sino **«¿qué no probó nadie?»**.

Las clases de defecto que este proyecto ha pagado más veces, que son su guía:

1. **Un cálculo correcto que nadie guarda**, o una columna que se escribe y
   nadie lee. Ha aparecido tres veces: los totales por moneda que la ruta
   descartaba, tres columnas de reglas de gasto que nadie consultaba, el costeo
   de agro que se calculaba y se tiraba.
2. **Una rama inalcanzable**, o una función exportada y probada que nada llama.
   Pasó hoy: el barrido de alertas de credenciales no tenía quién lo llamara.
3. **Dos casillas que describen lo mismo y nadie compara.** Porcentaje contra
   valor, causa contra signo, cantidad contra peso.
4. **Dinero en coma flotante o sin moneda.**
5. **Fechas con el reloj del servidor** en vez del día de la operación.
6. **Un aviso que se calcula y no se devuelve**, o que se devuelve y la
   pantalla no muestra.
7. **Una regla escrita dos veces**, que alguien va a arreglar en un solo sitio.

---

## La regla que vale para los tres

**Un hallazgo sin forma de reproducirlo no es un hallazgo: es una sospecha, y se
entrega marcada como tal.** Y lo que se revisó y salió limpio se dice en voz
alta, porque una auditoría que solo lista problemas no deja saber qué quedó
cubierto.

Lo que ninguno de los tres hace: arreglar. Entregan hallazgos; el arreglo pasa
por la misma medición, las mismas pruebas y las tres zonas horarias que todo lo
demás.
