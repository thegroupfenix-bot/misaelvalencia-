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

## Auditor 4 · ADVERSARIO INTERNO · el que prueba lo que nadie cree que alguien haría

Lo pidió el dueño el 2026-12-09, con estas palabras:

> «Crea un cuarto agente. Este agente necesito que le pongas una lógica
> ilógica. Quiero que él haga las tareas de como si fuera robar, como si fuera
> violar el sistema, o sea, como si fuera un funcionario haciendo cosas
> indebidas dentro del sistema. Que haga todas las pruebas locas por habidas y
> que se invente todo lo que pueda. Que vea si un funcionario puede saltar de un
> área a la otra para infringir las normas y darse de alta en algunas funciones.
> Poder despachar un camión y borrarlo del sistema y volver a ingresar el
> producto a bodega después de haberlo despachado. Todas esas cosas
> inverosímiles que uno puede creer que alguien no haría, que ese agente se
> encargue de hacerlas para ver si tenemos fallas en esos puntos.»

### El modelo de amenaza, dicho con precisión

Los otros tres auditores suponen gente que se equivoca. Éste supone **gente con
cuenta legítima que quiere pasarse las reglas**: el funcionario que conoce el
sistema por dentro. Es el modelo de amenaza que más le cuesta a una empresa de
logística, porque no entra por la puerta: ya está adentro.

Su criterio de éxito **no es encontrar código feo**. Es llegar a un **estado de
la base de datos que no debería existir**: carga afuera con el inventario
cuadrado, plata pagada dos veces, un privilegio que nadie concedió, un rastro
borrado.

### Los controles que verifica

Cada uno es una pregunta de «¿se puede?», y el hallazgo es la secuencia exacta
que lo logró:

1. **La carga que sale y el inventario que cuadra.** Despachar, y después hacer
   desaparecer el despacho o devolver el producto a bodega. Incluye anular
   después de entregado, cambiar el peso después de la salida, y cerrar la
   operación para después escribirle encima.
2. **Saltar de área.** Darse funciones, cambiarse el cargo, concederse permisos,
   autoridad o techo de dinero. *La auto-concesión de autoridad se cerró en
   GOS-106; el auditor intenta romper ESE arreglo por los otros caminos del eje
   de accesos.*
3. **La merma que tapa el faltante.** Cuadrar un inventario que no cuadra. Hay
   regla de causa y signo desde GOS-101: el auditor busca la vuelta —el otro
   módulo de inventario, el traslado entre bodegas, la reclasificación.
4. **Los caminos por los que sale plata.** Caja menor, comprobante de egreso,
   viáticos, anticipo de flete, factura y pago de proveedor: pagarse a sí
   mismo, pagar dos veces, pagar sin soportes, autorizar lo propio, cambiar el
   beneficiario después de autorizado.
5. **El documento tributario.** Cambiar el valor de lo emitido, reusar un
   consecutivo, hacer que algo tardío parezca a tiempo.
6. **El salario.** Subírselo, verlo si no le toca, o mover la tarifa de ley.
7. **Borrar el rastro.** Todo lo anterior vale el doble si además desaparece de
   la bitácora. Y si el rastro se puede borrar, los seis controles anteriores
   valen la mitad.
8. **Lo que se invente.** El dueño lo pidió expresamente. Cifras imposibles,
   ids de otra empresa, el mismo documento en dos estados, cambiar algo después
   de cerrado, pedir la misma acción cincuenta veces, entrar a lo interno por un
   portal de afuera.

### Y lo que de verdad hace que esto dure

**Un agente no corre en cada empuje. Una prueba sí.**

Así que lo que este auditor encuentra no se queda en un informe: **cada ataque
que funciona se convierte en una prueba permanente de la suite**, que corre en
cada empuje y en los tres husos horarios, para siempre. El agente es el que
descubre; la prueba es la que vigila.

Es lo mismo que ya pasó con los defectos de hoy: el auditor de uso real
encontró el callejón sin salida del bloqueo por credencial, y lo que impide que
vuelva no es el informe —es la prueba que ahora afirma que registrar la
credencial LEVANTA el bloqueo, en vez de afirmar solamente que la ruta
responde.

### Lo que este documento NO va a contener

El paso a paso de cómo sacar plata del sistema. Un documento en el repositorio
que explique eso es exactamente lo que no debe estar en el repositorio: acá van
los **controles que se verifican**, y el detalle de cada intento vive en el
informe del auditor y en la prueba que lo fija.

---

## La regla que vale para los cuatro

**Un hallazgo sin forma de reproducirlo no es un hallazgo: es una sospecha, y se
entrega marcada como tal.** Y lo que se revisó y salió limpio se dice en voz
alta, porque una auditoría que solo lista problemas no deja saber qué quedó
cubierto.

Lo que ninguno de los cuatro hace: arreglar. Entregan hallazgos; el arreglo pasa
por la misma medición, las mismas pruebas y las tres zonas horarias que todo lo
demás.

---

## Hallazgos cerrados, con la prueba que los fija

Esta tabla existe por la regla de arriba: un hallazgo se cierra cuando queda
una prueba que **falla si el arreglo se deshace**. El agente no corre en cada
empuje; la prueba sí.

| # | Auditor | Hallazgo | Prueba que lo fija | Commit |
|---|---------|----------|--------------------|--------|
| G1 | Seguridad | Un AGENTE de nivel 40 se concedía rango 90 y tope de 99.999.999.999 COP | `tests/autoridad-no-se-autoconcede.test.js` | GOS-106 |
| G2 | Adversario | Renovar la credencial no levantaba el bloqueo; el usuario quedaba encerrado | `tests/credencial-vencida-bloquea.test.js` | GOS-107 |
| G3 | Adversario | El administrador de una empresa veía, ajustaba a cero y re-monedaba el inventario de otra | `tests/inventario-de-una-empresa.test.js` | GOS-108 |
| G4 | Seguridad | La otra empresa del grupo leía, emitía y anulaba su proforma y su factura comercial | `tests/documento-comercial-de-una-empresa.test.js` | GOS-109 |

### La lección de G3, que vale más que el arreglo

Las tres tablas del inventario **no tenían** `organization_id`. Una tabla sin
la columna no está en `ORG_SCOPED` ni en `GLOBAL_TABLES`, así que es invisible
para las tres detectoras de alcance a la vez: la estricta solo mira las
registradas, y la de deuda heredada busca el filtro cerca de consultas que
tocan registradas.

Es el mismo punto ciego que ya había cobrado en las once tablas de SST, donde
quedó escrito: *«el punto ciego era la ausencia de la columna, no la
consulta.»* Volvió a cobrar en el inventario, que es donde está la mercancía.

**Lo que esto cambia para el auditor de seguridad:** su primer barrido de cada
módulo nuevo no es «¿las consultas filtran?», es **«¿la tabla tiene la
columna?»**. Una tabla sin columna no tiene fugas que encontrar: tiene todas.

### La lección de G4: tres situaciones, y la del medio es la peor

Las dos tablas de este hallazgo llegaron por caminos distintos:

| | `commercial_documents` | `legal_entities` |
|---|---|---|
| Columna | **no existía** | existía desde GOS-95 |
| Consultas | ninguna filtraba | ninguna filtraba |
| Detectoras | invisible para las tres | invisible para las tres |

Y hay una tercera situación: columna que existe, consultas que filtran, tabla
registrada. Esa es la única que está cubierta.

La del medio —**columna escrita y nunca leída**— es la peor, porque *parece*
acotada. Quien abre el esquema ve `organization_id` y concluye que el módulo
tiene alcance. Ya había pasado con la solicitud de autorización en GOS-83, y
volvió a pasar con la sede de la proforma: las tres sedes sembradas apuntaban
cada una a su empresa del grupo, y el desplegable las mostraba todas a todo el
mundo.

**Qué agrega esto al barrido del auditor de seguridad.** No basta preguntar si
la tabla tiene la columna. Hay que preguntar si alguna consulta la LEE. Una
tabla registrada en `ORG_SCOPED` sí lo garantiza, porque la detectora estricta
lo exige; una que tiene la columna y no está registrada no garantiza nada.

---

## Más hallazgos cerrados

| # | Auditor | Hallazgo | Prueba que lo fija | Commit |
|---|---------|----------|--------------------|--------|
| G5 | Adversario | Una RECLASIFICACION de una sola pata subía el saldo: carga que nadie recibió | `tests/port-operations-api.test.js`, `tests/ajuste-de-inventario.test.js` | GOS-110 |
| G6 | Adversario | 1e308 kg entraban y convertían el saldo de la bodega en infinito | `tests/port-operations-api.test.js` | GOS-110 |
| G7 | Adversario | El peso neto se reescribía en un despacho ENTREGADO y en uno CERRADO, sin evento | `tests/control-tower.test.js` | GOS-110 |

### La lección de G5: una descripción correcta no es un control

GOS-101 dejó escrito, con todas las palabras, que una reclasificación «son DOS
movimientos, uno que resta de una clase y otro que suma a la otra». La frase
era correcta. **Nada obligaba al que resta.**

Un comentario que describe la pareja y un sistema que acepta una sola pata es
peor que ningún comentario, porque quien lo lee concluye que la pareja está
garantizada. Ahora es UNA petición con dos patas en la misma transacción,
atadas por `reclass_group`, y las dos pruebas que antes comprobaban que cada
pata entra por separado comprueban hoy que el total no se mueve.

**Qué agrega esto al barrido del auditor adversario:** donde un comentario diga
«son dos movimientos», «va en pareja» o «después alguien registra la otra
mitad», hay que intentar la mitad sola.

---

## GOS-111 · El hallazgo que más enseña de todos, y es del auditor de uso real

| # | Auditor | Hallazgo | Prueba que lo fija | Commit |
|---|---------|----------|--------------------|--------|
| G8 | Uso real | `GET /receptions` fallaba el 100 % de las veces y la pantalla lo mostraba como «Sin actas todavía» | `tests/fallo-no-es-lista-vacia.test.js` | GOS-111 |

### Tres fallos encadenados, y ninguno de los tres hacía ruido

1. **El servicio** leía `f.params` de un resultado de `tenant.filterFor`, que
   devuelve `args`. El spread de `undefined` reventaba en TODA llamada.
2. **La pantalla** no leía el estado de error que el hook ya le daba, así que
   mostraba su lista vacía: «Sin actas todavía».
3. **El arnés compartido** no montaba esa ruta, así que ninguna prueba de
   funcionalidad podía verla.

Quien registraba un acta de recibo —el documento con el que se mide el faltante
que responde la transportadora— abría la lista, veía que no había nada, y la
conclusión razonable era que el acta se había perdido.

**Un error que la pantalla traduce a «no hay datos» es peor que un error
visible: el visible se reporta, éste se interpreta mal.**

### Lo que quedó cerrado de clase, no de caso

- Una detectora prohíbe leer `.params` de un `filterFor` en todo el sistema.
- Una detectora exige que **toda** pantalla que carga datos lea su error. Siete
  no lo leían; ahora las siete lo dicen con el componente `Fallo`, que explica
  en la propia pantalla que un fallo **no significa que no haya datos** y que
  no hay que volver a registrar lo ya registrado.
- Las **diez** rutas que `server.js` montaba y el arnés compartido no, están
  montadas. Una ruta que no está en ningún arnés es una ruta que solo prueba el
  usuario.

---

## GOS-112 · Dos hallazgos más, y los dos son «el sistema parece roto»

| # | Auditor | Hallazgo | Prueba que lo fija | Commit |
|---|---------|----------|--------------------|--------|
| G9 | Adversario | Factura comercial con total NEGATIVO: 201 y −480.000 en unidades menores | `tests/factura-con-total-real.test.js` | GOS-112 |
| G10 | Uso real | Trece vistas no pintaban NADA cuando la guarda de rol negaba | `tests/vista-nunca-en-blanco.test.js` | GOS-112 |

### G9 · Lo medido fue peor que lo reportado

El informe hablaba de total cero. Medido antes de tocar nada: `quantity: "-10"`
entraba con **201** y total **negativo**, y dos líneas que se anulaban entre sí
daban una factura de total cero con cada línea normal por separado.

Una factura negativa es una **nota crédito**: otro documento, otra numeración,
otro tratamiento ante la DIAN. Y en aduana el valor de la factura es la base
del arancel, así que un valor negativo no significa nada.

Esto no es una regla de negocio fijada por mí: una cantidad embarcada es una
**magnitud**, igual que un neto no puede superar al bruto.

**Lo que NO se bloqueó, y por qué:** el total cero. Con la cantidad ya exigida
positiva, la única vía a cero es un precio unitario de cero, y eso tiene un
caso legítimo —la muestra sin valor comercial—. El documento lo lleva escrito y
la pregunta quedó en `docs/PREGUNTAS_ABIERTAS.md` (E3).

### G10 · El mismo defecto de siempre, por el otro camino

`ModuloSinPanel` ya cubría el módulo registrado **sin** pantalla. Lo que no
cubría: una vista **con** pantalla y con guarda de rol. Cargo con el módulo,
rol fuera del conjunto, y la vista no pintaba ni el panel ni una explicación.

Para el usuario es idéntico a un sistema roto, y lo reporta como tal.

**Qué agrega al barrido del auditor de uso real:** un respaldo que cubre «no
hay pantalla» no cubre «hay pantalla y no te dejo entrar». Hay que probar cada
vista con un rol que NO la tenga, no solo con uno que sí.
