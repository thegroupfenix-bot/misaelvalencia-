# Respuestas del dueño a las 24 preguntas abiertas

Recibidas el **2026-12-08**. Reemplazan lo que `PREGUNTAS_ABIERTAS.md` dejaba
sin decidir. **Esto es la fuente: si el código y este documento se contradicen,
manda este documento y el código está mal.**

De cada una queda: lo que contestó, qué cambia en el sistema, y —cuando lo hay—
**qué detalle sigue faltando**, que es poco y está marcado para no volver a
preguntar lo ya contestado.

---

## 1 · Las facturas que ya existen son de GLV Services SAS

> «Si existen facturas son de GLV Services SAS, no de la empresa de Miami.
> Recuerda: existe GLV Global Food Services LLC, factura en Estados Unidos o
> desde Estados Unidos. Las facturas en Colombia las trabajamos con Siigo.»

**Qué desbloquea:** el relleno de `fe_documents.organization_id` y las últimas
trece consultas de la deuda de alcance.

**Lo que encontré al ir a aplicarlo, y hay que confirmar:**

- En el sistema existe **una sola** empresa: código `GLV`, razón social
  **«GLV Services Export SAS»**. Usted escribió «GLV Services SAS». Una razón
  social va impresa en la factura, así que **no la cambio yo**:
  **¿cuál es la exacta?**
- **GLV Global Food Services LLC no existe en el sistema.** Crearla es una
  decisión suya: es otra empresa con otro régimen tributario, y facturar en
  Estados Unidos **no pasa por la DIAN** —ni resolución, ni CUFE, ni los
  estados de validación—. O sea un segundo régimen de emisión, no una fila más.

Que la LLC no exista hace el relleno **trivialmente seguro**: no hay ninguna
factura que pudiera ser de ella.

---

## 2 · Un proveedor es un ente aparte

> «Un proveedor es un ente aparte. A estos se les debe pagar, cruzar cuentas,
> cumplidos, facturas, inspecciones de entregas, tareas cumplidas, informes,
> deducciones, anticipos y saldos.»

**Decidido: tabla propia, no una fila en `clients`.** Y con eso queda dicho el
alcance del módulo, que es mucho más que un portal: cuentas por pagar, cruce de
cuentas, cumplidos, inspección de entregas, deducciones, anticipos y saldos.

**Corrige lo que el sistema hace hoy:** el KYC de un proveedor se guarda como
cliente `'buyer'` —el tipo se valida, se archiva y se descarta—. Eso pasa a ser
un defecto con rumbo, no una pregunta.

---

## 3 · El proceso de la factura del proveedor

> «Debe ir a contabilidad, revisión. El proveedor que ya tiene acceso al portal
> está revisado: sabemos su actividad, códigos CIIU, todo. Pero las facturas
> deben revisarse antes de pagar saldos, esto con facturas mayores a 200.000
> pesos colombianos o equivalente en dólares. Para saldos menores deben
> cargarse y se manejan por caja menor.»

**El umbral: 200.000 COP o su equivalente en dólares.**

- **Por encima:** revisión de contabilidad antes de pagar saldos.
- **Por debajo:** caja menor, y el responsable que paga debe cumplir los
  soportes y anexar **autorización escrita o correo del jefe de área**, más
  **siempre** el documento de autorización financiera que dice que se puede
  pagar por caja menor. **Si el motivo no está cubierto**, hace falta una
  autorización mayor: un director o el representante legal.

> «Toda factura debe tener una orden de compra o servicio emitida. Sin esta no
> se hacen pagos, despacho, soportes de la norma. Esto debe ser concurrente.»

**Sin orden no hay pago.** Regla dura, no aviso.

> «Adicional, disparar notificaciones a los del grupo responsable. Ejemplo: si
> el pago es del área logística, contabilidad procesa, paga y envía
> confirmación de que ya pagó a ese proveedor al jefe del área logística; este
> a su vez determina si comparte con su personal. Lógico, al proveedor se le
> notifica del pago en la plataforma con soportes anexos.»

**Tres destinatarios por pago:** contabilidad (quien ejecuta), el jefe del área
que lo originó, y el proveedor —en la plataforma, con soportes—. El jefe decide
si lo reparte a su gente; el sistema no lo hace por él.

---

## 4 · El flete va en factura aparte, y el cliente paga el 110 %

> «El estado del viaje. Los fletes se manejan aparte, en facturas aparte
> completas. Por los servicios de transporte, ejemplo un tractocamión que carga
> Barranquilla–Bogotá, pagamos por flete 6 millones y al cliente le cobramos un
> 10 % sobre valor facturas del flete. Si en la semana suman 1.000 millones,
> cobramos el 10 % de ese valor facturado: la factura al cliente sería de 1.100
> millones, más costos adicionales o variables dentro de la operación —cargues
> extras, trasbordos, etc.—. Eso después se cruza con el proveedor en sus
> facturas.»

**El modelo comercial, que no estaba escrito en ninguna parte:** costo del
flete + 10 % + variables de la operación, facturado al cliente **aparte** de
todo lo demás, y acumulado por semana.

**Cómo lo leo para el portal, y dígame si me equivoco:** el cliente ve **el
estado del viaje** y **su propia factura** —los 1.100 millones—. Lo que paga
GLV al transportador —los 1.000— es el lado del proveedor y se cruza con él.
Mostrarle al cliente el costo del transportador sería mostrarle el margen.

---

## 5 · Siigo hoy, y la arquitectura tiene que admitir otro

> «Actualmente Siigo, pero podemos cambiar. Investiga los colombianos y los
> mejores de Brasil, así asumes que cualquiera de ellos podrá estar conectado y
> también conoces su arquitectura.»

**Siigo es el proveedor de hoy en Colombia.** Y la instrucción técnica es
clara: **no acoplar el sistema a Siigo**. Un adaptador por proveedor, con la
misma frontera, y la elección como configuración y no como código.

Pendiente de mi parte: la investigación de proveedores colombianos y
brasileños. Va a ir en un documento aparte, con fuentes.

---

## 6 · No descuentan facturas → RADIAN no hace falta

**Cerrado.** Sale de la cola.

---

## 7 · Brasil todavía no factura con ningún sistema

**Cerrado como dato**, y abre lo otro: la NF-e modelo 55 con CFOP es un módulo
nuevo, no una conexión.

---

## 8 · Declaración de cambio: plazo hasta la entrega confirmada, extensión 12 meses

> «Toma la norma, aplícala y extiende el plazo a la entrega confirmada, lo cual
> aplica en la zona de deuda cuando el plazo se haya vencido. Extender es 12
> meses. Respetando la norma tributaria y de divisas.»

**Lo que entiendo:** el plazo corre contra la **entrega confirmada** y no
contra la fecha de la declaración; vencido el plazo, la operación entra en
«zona de deuda»; la extensión es de **12 meses**.

**Lo que NO voy a hacer:** escribir un plazo legal citándolo de memoria. Es la
regla que este repositorio ya tiene anotada como defecto —«un número legal sin
fuente ni fecha de vigencia»— y la voy a cumplir: el plazo se carga en pantalla
**con su fuente y su fecha de vigencia**, y los 12 meses quedan como el valor
que usted fijó. Si la circular vigente dice otra cosa, manda la circular.

**Falta:** confirmar los **cuatro numerales** contra la circular vigente. Es lo
único de esta pregunta que sigue abierto.

---

## 9 · El código del proveedor: `GLV-CO-PRO-<año>-<n>`

> «Tu sugerencia es mejor, aplícala, porque así diferenciamos el año del cliente
> y ya tenemos el ISO 9001 coordinando.»

**Aceptada**, con su propia secuencia.

---

## 10 · Tipos de proveedor, y acceso según el tipo

> «Darle acceso al proveedor a la torre de control no es recomendado, pero debes
> darle una solución ya que debemos darle acceso a información en línea. Cuando
> hablamos de proveedores son transportadoras y otros. Los proveedores menores
> no tendrían acceso: son proveedores menores de un solo día o semana. Debemos
> hacer que los proveedores cumplan un proceso de activación completo como lo
> maneja Shell, Móvil, algo similar pero no tan complejo. Distinguir los tipos
> de proveedores, así no le damos acceso al sistema a cualquier proveedor. Los
> recurrentes podemos darles acceso para que accedan a su información:
> recurrentes, contratistas de servicios continuos de bajo valor.»

**La decisión de fondo: el acceso depende del TIPO de proveedor, no de ser
proveedor.**

| Tipo | Acceso |
|---|---|
| **Recurrente** (contratista de servicio continuo, transportadora) | portal, a **su propia** información |
| **Menor / ocasional** (un día, una semana) | sin acceso |

Y **no** se le abre la torre de control: se le abre **su** información en línea,
que es otra cosa. Más un **proceso de activación completo** —el modelo de las
petroleras— pero más simple.

**Falta, y es poco:** qué separa a un «recurrente» de un «menor» en el sistema.
¿Lo marca quien lo registra, o sale de un umbral —monto al año, número de
órdenes—? Con cualquiera de las dos lo construyo.

---

## 11 · La orden de servicio tiene vigencia, y vencida no se procesa

> «Siempre debe anexar la orden de servicio vigente. Estas tendrán una celda de
> vigencia; si está vencida no la procesarán. Cuenta de cobro con orden de
> servicio vencida debe solicitar orden actualizada, así evitamos que nos envíen
> facturas dobles por el mismo servicio. Pero igual debe auditarse por compras o
> el área que emitió la orden de servicio, cerrar con soportes de cumplido,
> entrega y otros.»

**Tres reglas duras:** la orden lleva vigencia; vencida **no se procesa**; la
cuenta de cobro con orden vencida **pide orden actualizada**. Y el motivo está
dicho: **evitar que facturen dos veces el mismo servicio.**

Más auditoría por compras —o por el área que emitió la orden— y cierre con
soportes de cumplido y entrega.

---

## 12 · Las monedas, por operación

> «Colombia fletes pesos, transporte terrestre. Marítimos dólares. Inventarios
> dólares. Colombia debemos tener una sección de inventario en Colombia en
> pesos, esto para futuras operaciones en Colombia; deberá seleccionar esta
> sección y así llevar a esa sección.»

| Qué | Moneda |
|---|---|
| Flete terrestre en Colombia | **COP** |
| Flete marítimo | **USD** |
| Inventario (hoy) | **USD** |
| Inventario Colombia (sección nueva) | **COP** |

**Qué cierra:** la suposición del anticipo de flete. `ct_advances` asumía el
peso «porque el anticipo de ruta se da en efectivo», y ahora está **confirmado**
para el terrestre colombiano. Deja de ser suposición.

**Qué abre:** el inventario necesita **sección** con su moneda, y elegir la
sección decide la moneda. Eso es más que una columna.

---

## 13 · El redondeo, y una corrección técnica que debo explicar

> «La norma aplica mitad suma, menos de la mitad resta. Pero para nosotros es
> importante: eso al final nos pone a perder bastantes dólares, así que debemos
> siempre dejar la cifra más dos decimales centavos para evitar vacíos o
> pérdidas.»

**Lo que acepto y aplico:** redondeo **mitad hacia arriba** —la norma que
nombra— y la preocupación es correcta y medible.

**En qué difiero, y es una diferencia de dónde y no de qué:** una factura
emitida **no puede llevar cuatro decimales**. El peso y el dólar tienen dos, el
dinar tres y el yen cero, y un total con medio centavo no se puede facturar ni
transmitir.

**Lo que el sistema ya hace, y que es exactamente lo que usted pide:** calcula
**internamente con seis decimales** y redondea **una sola vez al final**. Eso
es más preciso que guardar dos decimales extra, porque no pierde nada en los
pasos intermedios —que es donde se iban los dólares—.

Medido con cuatro líneas: **33,35 redondeando al final; 33,37 redondeando por
línea.** Dos centavos, y el camino que menos pierde es el que ya está.

**Falta, y es la mitad de la pregunta que no contestó:** la factura electrónica
normalmente redondea **por línea**, porque cada línea va con su IVA. Si su
contador necesita que la factura cuadre línea por línea con lo que exige la
DIAN, eso **mueve totales ya calculados** y hay que anunciarlo. **¿Por línea en
la factura, al final en los informes?** Es lo que yo recomendaría.

---

## 14 · Los códigos emitidos se conservan, y los anulados quedan anulados

> «Por regla general, en sistemas de control, trazabilidad y gestión, los
> códigos de operación emitidos se conservan y no se renumeran. Si una maniobra
> se cancela o anula, el código queda registrado como anulado, pero nunca se
> reutiliza ni se renumera la secuencia.»

**Confirma lo que GOS-75 ya hizo**, y agrega una regla que no estaba: **un
código anulado queda registrado como anulado y no se reutiliza.** El
consecutivo por máximo de la serie lo cumple solo —no reusa huecos—, y eso ya
tiene prueba.

---

## 15 · La verosimilitud no es un rango fijo, es una comparación

> «Capacidad física y logística: ¿cabe la cantidad en la bodega o estantería
> asignada? ¿Coincide el volumen facturado con la capacidad de carga de los
> vehículos despachados? Rotación histórica y demanda: si un producto vende 100
> unidades al mes, una salida de 15.000 sin campaña o contrato que la respalde
> levanta alerta. Perecederos y vida útil. Naturaleza y unidad de medida:
> errores de digitación, unidad contra empaque. Valor unitario: en artículos de
> alto costo las cantidades verosímiles son bajas y exactas; en insumos de bajo
> costo se esperan volúmenes altos.»

**Esto es mejor que lo que yo pedí.** Yo pedía un rango por producto, que
envejece y que nadie mantiene. Él da **cinco comparaciones contra datos que el
sistema ya tiene o puede tener**: capacidad de bodega, capacidad del vehículo,
promedio histórico, vida útil y unidad de medida.

Un aviso que sale de los datos no hay que mantenerlo, y explica **por qué**
avisa: «15.000 t no caben en el vehículo despachado» en vez de «fuera de
rango».

---

## 16 · Cerrado se consulta, no se modifica — salvo un superusuario

> «Se permite con marca, podemos volver a necesitar información. Cuando se
> cierra igual podemos necesitar información. No debe permitirse agregar
> información o borrar después de cerrado; solo un superusuario podrá hacerlo.»

**Cambia lo que el sistema hace hoy.** Hoy la evidencia posterior al cierre
**se registra** con su marca. La decisión es: **leer sí, escribir no**, y la
excepción es el superusuario.

**Estado: hecho en GOS-97**, sobre el expediente de operación —aportar
evidencia y vincular piezas, que eran los defectos 53 y 54 de la auditoría—.

Y conviene que sepa que **su respuesta corrigió una decisión mía.** Yo había
dejado esos dos defectos «cerrados a medias, a propósito»: la evidencia tardía
se registraba marcada, y mi argumento escrito era que «bloquear obliga a
reabrir el expediente para archivar un papel que llegó tarde, y eso lleva a no
archivarlo».

Su salida es mejor que mi recomendación, y por una razón concreta: con la
puerta del superusuario el papel tardío **no se pierde** —pasa por alguien con
autoridad para responder por él—, así que mi objeción deja de aplicar. La
diferencia entre las dos no es si el documento se archiva: es **quién responde**
de haberlo archivado después del cierre.

---

## 17 · La factura se emite el mismo día. Y hacen falta proformas

> «Generación y transmisión inmediata: el mismo día en que ocurre la venta o la
> prestación. Fecha de vencimiento sí puede ser futura según lo acordado.
> Excepción por contingencia: solo con falla tecnológica comprobada, 48 horas
> calendario después de restablecido el servicio.»

**Cambia un valor que yo había puesto en 1.** `FE_DIAS_FUTURO_MAX` pasa a
**cero**: la fecha de emisión no se adelanta. El caso que la auditoría
documentaba —«facturar el último día del mes el día anterior»— **queda
descartado por esta respuesta**, y lo digo porque era el único argumento del 1.

Y abre dos cosas nuevas:

- **Contingencia:** 48 horas desde el restablecimiento, y exige registrar la
  falla comprobada. O sea un estado y una evidencia, no una bandera.
- **Generador de proforma, obligatorio, por sede, en español e inglés**, para
  que los **anticipos** no emitan factura final. Con campos de proyecto: textos,
  cifras, valores.

**Estado:** la fecha de emisión y la de vencimiento quedaron hechas en
**GOS-93** —cero días de adelanto, y `due_date` como columna propia con su
casilla en pantalla—. La **contingencia** quedó en **GOS-94**: tabla propia con
la falla comprobada obligatoria, el reloj de 48 horas arrancando en el
restablecimiento, dictamen al transmitir y pantalla para declararla y para ver
lo pendiente. El **generador de proforma** quedó en **GOS-95**.

Y ahí hay un hallazgo que conviene que usted sepa: el generador **ya existía**
—proforma, sede e idioma español/inglés— y estaba **inservible**. La lista de
sedes arrancaba vacía y la sede es obligatoria, así que en una instalación
nueva no se podía emitir ninguna proforma hasta que alguien creara una sede
llamando a la API a mano. Y sus tres empresas ya existían en otra tabla: había
dos nociones de «la empresa» en paralelo, y la que la proforma usaba era la
vacía. Ahora la sede ES la empresa del grupo, y las tres están sembradas.

El vínculo con los **anticipos** —«así no emitimos factura final para los
anticipos»— quedó en el mismo cambio: el documento ya distingue para qué se
emite (venta, anticipo, saldo) y un anticipo **solo** puede cobrarse con
proforma. Antes nada lo impedía.

Lo que NO construí, y es a propósito: **el registro del anticipo que el cliente
paga no existe en GOS.** Construirlo exige decidir cómo se cruza esa plata
contra el cobro final, y eso usted no lo dijo. Son tres preguntas, en
`docs/PREGUNTAS_ABIERTAS.md` número 26.

Con eso la respuesta 17 queda **completa**.

Una decisión técnica de GOS-94 que conviene que usted sepa, porque se aparta de
la lectura literal: **el sistema no se niega a transmitir una factura tarde.**
Negarse dejaría la obligación incumplida para siempre y sin rastro de que
alguien lo intentó. Lo que hace es transmitirla y dejar escrito cuántos días
tarde va y si había contingencia que lo ampare. Si prefiere que bloquee, se
cambia en un sitio.

---

## 18 · Credencial vencida bloquea, y avisa antes

> «Sí, debe bloquear el dictamen de ese veterinario. Enviar alertas antes de
> vencimiento, bloquear al veterinario el día de vencimiento, así no podrá
> cargar nada en sistema hasta que actualice credencial.»

**Cambia lo que el sistema hace hoy** —hoy registra el dictamen y dice que no
se comprobó—. Y es más ancho de lo que pregunté: **no es solo el dictamen**, es
que no puede cargar **nada** hasta actualizar. Más alertas previas al
vencimiento.

**Estado: hecho en GOS-104**, con tres decisiones que conviene que usted sepa.

**Bloquea la VENCIDA, no la que falta.** Usted dijo «bloquear al veterinario el
día de vencimiento»: habla de una credencial que existía y caducó. Si bastara
con *no tener* credencial, el primer día quedaría bloqueado todo el mundo
—nadie tiene una registrada todavía— y lo primero que alguien haría es
desactivar el control. Tampoco bloquea un diploma de curso caducado: solo las
credenciales que **habilitan a firmar**.

**Tres exenciones, y son parte de la regla, no concesiones:** leer sigue
abierto —usted dijo «no podrá *cargar* nada»—; **su propia credencial** sigue
abierta, porque «hasta que actualice credencial» exige que actualizarla sea
posible, y sin esa exención el bloqueo se cierra sobre sí mismo; y salir del
sistema o cambiar su clave, porque bloquear eso no es un control, es una
trampa.

**Sobre el dictamen, mi objeción anterior sigue siendo real** y la dejo escrita:
bloquear deja un embarque sin dictamen. Lo que cambió es quién carga con eso. Un
dictamen firmado con tarjeta vencida **no vale ante la autoridad sanitaria del
país de destino**, así que el embarque parecería tener dictamen y no lo tendría,
y eso se descubre en el puerto de llegada. Entre un embarque detenido acá y uno
rechazado allá, usted eligió el primero.

**Las alertas van en tres hitos** —60, 30 y 7 días— y cada uno avisa una sola
vez por credencial: un aviso diario de lo mismo es cómo se enseña a ignorar la
bandeja, y esa bandeja es la misma donde llegan las autorizaciones de plata. A
los 7 días el texto ya nombra el bloqueo. Llegan a la persona y a **recursos
humanos**.

---

## 19 · Merma: 2 %, del cliente, y cero en transporte interno

> «2 %, la asume el cliente. Pero sale de transporte de bodega a camión de
> carga, merma en el ensacado. En el transporte se entrega en sacos con tara y
> peso y no se acepta, se descuenta: esas planillas salen con peso y con
> cantidad de sacos, por lo cual en transporte interno no se acepta merma.»

**Dos reglas distintas y el sistema solo tenía una:**

| Tramo | Merma |
|---|---|
| Bodega → camión (ensacado) | **2 %**, la asume el cliente |
| Transporte, carga en sacos con tara y peso | **cero**, se descuenta |

Confirma además la regla del acta de recibo: lo contado llega completo.

---

## 20 · El faltante no detiene el despacho

> «No, se genera informe, auditoría y se sigue despachando mientras se audita.»

**Confirma lo que el sistema hace.** Y pide informe y auditoría, no solo aviso.

---

## 21 · La novedad se cierra, no se borra

> «Se cierra pero no se elimina, debe quedar para el informe final del cierre de
> la operación.»

---

## 22 · Todas las novedades, con lista abierta

> «Todas: carga, daños, pesos, mermas, tiempos excedidos. Agregar la mayor
> cantidad de opciones y dejar "otro" para agregar una fuera de la lista. Los
> plazos se determinan desde 1 día hasta 3 días u horas equivalente.»

**Y una corrección a cómo lo tengo:** la lista debe ser **abierta** —con
«otro»— y los plazos van **de 1 a 3 días, u horas equivalentes**, no solo
«mismo día o tres días».

---

## 23 · Caja menor: de 10.000 COP a 200.000 COP

> «Montos desde 10.000 pesos o 4 dólares hasta 200.000 pesos o equivalente en
> dólares. Las dos opciones, documento o nómina, pero debe generar informe a
> recursos humanos y seguridad hasta pasar a descargos, y agregar justificación
> en novedad si no fue autorizada.»

**Piso y techo:** 10.000 COP / 4 USD hasta 200.000 COP. El techo **coincide con
el umbral de revisión de la pregunta 3**, y eso hace que las dos reglas encajen:
por debajo de 200.000 es caja menor, por encima va a revisión de contabilidad.

Un gasto no autorizado: **informe a recursos humanos y a seguridad**, camino a
descargos, y justificación en una novedad.

---

## 24 · Cada quien firma lo suyo; la orden la firma quien emite y su jefe

> «Cada funcionario firma su documento emitido en cada área. Autorizaciones, los
> jefes o coordinadores según asignación en el sistema de usuarios: esas son
> responsabilidades. En el sistema una orden debe ir soportada por quien emite y
> su jefe de área; si es el jefe de área, este solo firma la orden. Cuando llega
> al funcionario, este al abrir confirma recepción de la orden.»

**La regla que faltaba:** **dos firmas** en una orden —quien emite y su jefe de
área— **salvo** que quien emite sea el jefe, y entonces una. Y **abrir la orden
confirma su recepción**, que es un tercer hecho que hoy no se registra.

---

## 23b · Las áreas de recursos humanos y seguridad — CONTESTADO

> «Sí, crea las áreas de recursos humanos y seguridad.»   (2026-12-08)

**Aplicado en GOS-91.** Un área existe en este sistema cuando algún CARGO la
declara —`area` es una columna de `positions`, no una tabla— así que crear el
área fue crear su cargo:

| Cargo | Área | Rol |
|---|---|---|
| Director de Recursos Humanos | `RECURSOS_HUMANOS` | `DIRECTIVO` (75) |
| Analista de Recursos Humanos | `RECURSOS_HUMANOS` | `AGENTE` (40) |
| Jefe de Seguridad | `SEGURIDAD` | `AGENTE` (40) |

**Por qué los niveles van conservadores, y es una decisión técnica que difiere
de lo cómodo:** el rol del cargo es una **concesión de acceso** —el sistema deja
pasar por nivel— así que poner director a las dos les abriría de entrada casi
todas las puertas a dos funciones que todavía no tienen módulos propios.

Y hay un detalle que lo vuelve innecesario: el jefe del área se deriva del
**nivel más alto dentro de su área**, no de un nivel absoluto. El informe le
llega al jefe de seguridad aunque su rol sea el más bajo del sistema, porque es
el más alto de su área: es el único.

Recursos humanos sí recibió nivel 75, y por una razón concreta: el **directorio
de usuarios** está en 75 y administrar a la gente es su trabajo.

Los tres son cargos **base y editables desde la interfaz**, así que el nivel se
cambia ahí sin tocar código.

## Lo que queda abierto, y es poco

1. ~~¿«GLV Services SAS» o «GLV Services Export SAS»?~~ **CONTESTADO
   (2026-12-08):** las tres empresas del grupo son **GLV Services SAS**
   (Colombia), **GLV Global Food Services LLC** (Miami) y **GLV Global Food
   Services Brasil Ltda** (Brasil). Aplicado en GOS-87: la razón social de
   Colombia estaba mal —decía «GLV Services Export SAS»— y las tres existen
   ahora con su país, su moneda y su zona horaria.

   **Lo que crear las tres destapó:** ocho sitios decían «la organización
   propia» en singular. Uno concedía los módulos **sin `ORDER BY`**, así que
   habría dejado a Miami y Brasil sin un solo módulo. El síntoma habría sido
   «el sistema no funciona para Brasil».

   **Y lo que NO quedó hecho:** crear la empresa no crea su facturación. Cada
   una factura distinto —Colombia por la DIAN, Miami fuera de ella, Brasil con
   NF-e— y `services/einvoicing.js` solo sabe el régimen colombiano.
3. **Los cuatro numerales** de la declaración de cambio, contra la circular
   vigente. (Pregunta 8)
4. **¿Qué separa a un proveedor «recurrente» de uno «menor»** en el sistema:
   lo marca quien registra, o sale de un umbral? (Pregunta 10)
5. **¿El redondeo de la FACTURA va por línea?** Al final es lo que menos
   pierde, pero la factura electrónica normalmente cuadra línea por línea.
   (Pregunta 13)
6. **¿Confirma mi lectura** de que el cliente ve el estado del viaje y su
   propia factura, pero no lo que GLV le paga al transportador? (Pregunta 4)

---

# Segunda ronda · 2026-12-09

El dueño contestó las dieciocho preguntas abiertas. Igual que arriba: **si el
código y esto se contradicen, manda esto y el código está mal.**

---

## A1 · Qué separa un proveedor RECURRENTE de uno MENOR

> «Valor y operaciones. Ejemplo recurrente: uno que tiene contrato por más de un
> mes y su valor es superior a 500.000 pesos o equivalente en dólares. Menor:
> compras menores a este valor, ejemplo papelería, cosas de uso que no superan
> el valor, pero debemos activarlo por norma.»

**Dos condiciones, no una:** contrato de **más de un mes** Y valor **superior a
500.000** pesos o equivalente. El MENOR es compra puntual por debajo de ese
valor.

Y una frase que es la que más cambia el diseño: **«pero debemos activarlo por
norma»**. El proveedor menor **sí pasa por el proceso de activación** —no se le
puede comprar a un desconocido— lo que no tiene es portal. Eso ya estaba bien
en el sistema y queda confirmado.

## A2 · El tope de caja menor en dólares

> «50 dólares.»

El marcador que puse era el correcto. Deja de ser marcador.

## A3 · ¿El tope cambia por tipo de gasto?

> «Puede cambiar por tipo de gasto, buen punto y observación. Pero sería mejor
> esos valores dejarlos a caja mayor.»

**No se construyen topes por categoría.** Lo que supere el tope general **no se
paga por caja menor: va a caja mayor**, que es el proceso normal de pago con su
autorización y su comprobante de egreso.

Es la decisión más simple de las dos y la más defendible: un tope por categoría
multiplica las reglas y lo que se gana es poder pagar más por caja menor, que es
justo el fondo que menos control tiene.

## A4 · Quién es «el jefe del área»

> «Habrá jefe de área y coordinador: el primero es uno solo, el segundo puede
> haber uno por turno. Aplícalo como defines.»

**Hay dos marcas distintas y una es única.** Jefe de área: **uno solo**.
Coordinador: **varios**, uno por turno.

Como me dejó definirlo, lo aplico así: el aviso va **al jefe del área**; si el
área no tiene jefe marcado, va a **los coordinadores**, porque un aviso que no
llega a nadie es peor que uno que llega a dos. Y la unicidad del jefe se hace
cumplir en la base, no por costumbre.

## B1 · La clase de riesgo de ARL

> «Aquí deseo que haya forma de poder asignarlo manual, de acuerdo a cada
> contrato, porque no deseo bloqueos. Entiendo la observación, solo deja que
> para cargos logísticos, operativos solo pueda seleccionar desde 4 en adelante.
> Para administrativos sin bloqueo, porque puede estar en oficina pero en zona
> portuaria eso cambia. Por eso es mejor que el funcionario lo asigne. Deja un
> desplegable y una casilla de observaciones obligatoria que diga «agregar
> justificación del riesgo», eso nos daría el por qué se le asignó ese riesgo.»

**Es la respuesta más fina de la ronda** y corrige mi planteamiento. Yo pedía
una clase por grupo de cargos; él pide:

- **manual, por contrato**, sin bloqueos;
- en cargos **logísticos y operativos**, solo **IV o V** —mínimo 4—;
- en **administrativos, sin tope**, y da el motivo: *puede estar en oficina pero
  en zona portuaria, y eso cambia*;
- **justificación escrita obligatoria** al asignar la clase.

La justificación obligatoria es lo que vuelve esto auditable: la ARL puede
preguntar por qué un auxiliar administrativo está en clase V, y la respuesta
queda escrita el día que se asignó, no reconstruida después.

## B2 · La exoneración del artículo 114-1

> «No, actualmente no.»

**Las tres sociedades NO están exoneradas.** Se pagan SENA, ICBF y la salud del
empleador.

**Esto sube el costo de cada empleado 13,5 puntos del salario** frente a lo que
yo había dejado por omisión. Sobre dos millones son 270.000 pesos al mes por
persona. Lo había dejado en «sí» y estaba mal.

## B3 · El régimen tributario de Brasil

> «Dentro.»

**Dentro del Simples Nacional.** El INSS patronal, el RAT y los terceros van
dentro del DAS y no se suman aparte. El FGTS sí se paga.

Esto **baja** el costo brasileño: de 7.812 a 6.372 sobre un salario de 5.000
reales.

## B4 · El RAT de Brasil

> «Máximo.»

**3 %.** El marcador era el correcto. Dentro del Simples no se liquida aparte,
pero queda registrado para el día que el régimen cambie.

## B5 · El reemployment tax de Florida

> «Sí.»

**2,7 %** confirmado.

## B6 · La tarea que no quedó clara, y es culpa mía

> «No entiendo?»

Tenía razón en no entender: lo escribí como si fuera obvio. Dicho de otra forma:

El sistema tiene un **catálogo de cargos** —Jefe de Patio, Analista de
Recursos Humanos, Director Comercial— y el salario se le pone **al cargo**. Para
saber qué cuesta la nómina, el sistema necesita saber **qué cargo ocupa cada
persona**.

Hoy la ficha de cada persona tiene el cargo escrito **a mano, como texto
libre**: dice «Jefe de Operación» pero no está *apuntando* al cargo del
catálogo, igual que escribir el nombre de un cliente en un papel no es lo mismo
que seleccionarlo de la lista de clientes.

Resultado: el sistema no puede saber cuánta gente ocupa cada cargo, así que el
total de la nómina sale en **cero**.

Lo que hace falta es **entrar a cada persona y seleccionar su cargo de la
lista**. No lo hice yo emparejando los textos por parecido porque así se le
asigna el salario de un cargo a la persona equivocada. Son ocho personas: diez
minutos. Y para que sea más fácil, la pantalla de nómina ahora lista por nombre
quién está sin cargo.

## C1 · Cómo se liquida el anticipo del cliente

> «Se factura completo, se abona saldo en factura o anticipo y se deja saldo
> pendiente, que se cobra con factura final con celdas donde dejan todo
> explicado. Pero la factura es total, ajústalo bajo norma. Pero siempre
> abonamos anticipo y se emite nota adjunta con el saldo pendiente y soportes de
> anticipos.»

**La factura se emite por el TOTAL.** El anticipo no la reduce: se **abona** y
queda saldo pendiente. Más una **nota adjunta** con el saldo pendiente y los
soportes del anticipo.

Y coincide con la norma, que es lo que pidió: un anticipo recibido **no es una
nota crédito**. Es un pago. Rebajar la factura por el anticipo sería declarar
una venta menor que la real.

## C2 · Dónde se redondea

> «Sí, una sola vez al final.»

Confirmado, y es lo que el motor de dinero ya hace.

## C3 · La novedad más cara descontada de un flete

> «Combustible flete 6 millones, costo viaje 300 millones, pérdida viaje. Eso es
> un ejemplo.»

**La respuesta cambia la pregunta.** Yo buscaba un porcentaje del flete para
avisar, y el ejemplo dice que la pérdida puede ser **cincuenta veces el flete**:
un flete de 6 millones moviendo carga por 300.

O sea: **el saldo del flete nunca va a cubrir la novedad grande.** Ningún
porcentaje del flete es una garantía real. Eso no invalida el aviso del 100 %
—ahí el saldo es cero y no hay nada que descontar— pero sí dice que el aviso no
debe prometer protección que no existe.

## C4 · El plazo de pago más largo

> «90 días máximo normal, pero hay casos de 120 días.»

**90 días es el normal, 120 el excepcional.** No es un bloqueo: por encima de 90
se avisa, y por encima de 120 se avisa más fuerte, porque sale incluso del caso
excepcional.

## C5 · Dos clientes con el mismo NIT

> «Si aparecen, debe activar verificación de cliente, mantener el primero y
> detener activación del nuevo informando NIT en uso y registrado. Verificar
> información.»

**Gana el primero.** El nuevo **no se activa** y el mensaje dice que el NIT está
en uso y registrado. Y se **abre una verificación**: no se descarta en silencio,
porque puede ser que el primero esté mal.

## C6 · La contabilidad, y RADIAN

> «Para nuestro nuevo programa contable, la integración técnica se centrará
> únicamente en dos partes: primero, las ventas se manejarán a través de la API
> estándar del proveedor de facturación para la emisión de facturas
> electrónicas. Segundo, para las compras a crédito, el ERP solo almacenará los
> estados de los eventos tributarios que se gestionen de forma manual en la
> plataforma externa para asegurar la deducibilidad de impuestos, omitiendo
> completamente cualquier desarrollo relacionado con RADIAN o negociación de
> facturas.»

**Contesta la C7 también, y cierra tres cosas de golpe:**

- **GOS no lleva libro contable.** La integración es solo esas dos partes, así
  que el **comprobante de diario** y la **conciliación bancaria** salen de la
  lista: son del programa contable.
- **Las ventas van por la API del proveedor**, que es lo que el módulo de
  facturación electrónica ya hace.
- **Las compras a crédito: GOS solo guarda el ESTADO de los eventos
  tributarios** que alguien gestiona a mano en la plataforma externa. Eso es
  para la deducibilidad, y es un registro de estados, no un libro.
- **RADIAN queda FUERA**, expresamente, igual que cualquier negociación de
  facturas.

## D1 · Lo que el cliente ve del flete

> «Correcto.»

El cliente ve el estado del viaje y **no** ve lo que GLV le paga al
transportador.

## D2 · Los numerales de la declaración de cambio

> «Sí, es lo práctico y seguro, hazlo.»

Se valida la lista de numerales en vez de aceptar cualquiera.

---

# Ronda del 2026-12-11 · P1 a P4

## P1 · «si hazlo autorizado» — baja de las tablas duplicadas

**HECHO** en GOS-222. Se dieron de baja `delegations`, `user_roles`,
`role_group_members`, `workflow_templates`, `workflow_steps` y `ct_connectors`.

Lo que **no** hice y conviene que sepa: no las borré a ciegas. La base de esta
sesión es efímera y no es el servidor del grupo, así que la baja **solo toca la
tabla que está vacía**; la que tenga filas sobrevive y lo dice en el arranque.
Usted autorizó dar de baja tablas en desuso, no borrar datos.

## P2 · Sanidad animal · «requisitos reales, abiertos, y también los de hoy»

Su respuesta trae **dos cosas distintas** y las dos están bien:

1. **La estructura abierta**, mantenida por el superadministrador y aplicada en
   cada operación según el destino. Eso es ingeniería y lo construyo.
2. **Los requisitos vigentes** de la zona MENA, Argelia, China y el Golfo
   Pérsico, y los de origen de Brasil, Colombia, Uruguay, Argentina y Chile.

Sobre el punto 2, la técnica que voy a aplicar y en qué se diferencia de lo que
pidió: **no voy a teclear de memoria un protocolo sanitario.** Un requisito
inventado hace que un lote *parezca* apto y lo rechacen en el puerto de llegada,
que es la peor forma de equivocarse acá. La tabla ya tiene columna
`legal_basis`, y la voy a usar como regla: **un requisito sin fuente citada no
entra**. Los que pueda verificar contra la autoridad que los emite entran con su
fuente y su fecha; los que no, quedan como campo vacío que su veterinario llena
en la pantalla, con el mismo formulario.

Dicho de otro modo: le construyo el expediente completo y **sembrado donde se
pueda citar la fuente**, nunca sembrado a ojo.

## P3 · «no tenemos programa contable, trabajamos en Excel, deseo programa propio»

Esta respuesta **cambia el alcance** y hay que decirlo con claridad, porque
contradice lo que yo había concluido de su respuesta C6.

De C6 entendí «hay un programa contable nuevo y GOS solo conversa con él», y por
eso **saqué de la lista** el comprobante de diario y la conciliación bancaria.
Con P3, **vuelven**: si no hay programa afuera, GOS es el libro.

Lo que **sigue en pie** de C6, porque es otra cosa: las ventas se emiten por la
API del proveedor de facturación electrónica, las compras a crédito solo guardan
el estado del evento tributario, y **RADIAN queda afuera** (usted lo confirmó dos
veces: no descuentan facturas en banco).

Lo que esto agrega a la cola, en orden:
1. **Catálogo de cuentas** (PUC colombiano, y el de Brasil y Miami aparte).
2. **Comprobante de diario** con partida doble que no cuadra = no se guarda.
3. **Libro mayor y balance de prueba** por empresa y por período.
4. **Conciliación bancaria**.
5. **Cierre de período**, que es lo que impide que alguien toque un mes ya
   declarado.

Y una pregunta nueva que sale de ésta, porque no la puedo asumir: **¿quién es su
contador y bajo qué marco firma?** El balance que GOS emita lo firma una persona,
y el catálogo de cuentas se arma según lo que ella declara. Queda como **P29**.

## P4 · «esta bien si deben asignarce»

Entendido como «sí, hay que asignarlos». Lo que **no** voy a hacer es
emparejarlos por parecido de texto: así se le asigna el salario de un cargo a la
persona equivocada, y con seis personas con el cargo escrito a mano el parecido
acierta casi siempre y falla en silencio.

Lo que hago: una pantalla que le **propone** el cargo del catálogo para cada
persona, con el texto libre al lado para que usted compare, y exige **un clic por
persona**. La media hora se vuelve cinco minutos y la decisión sigue siendo de
un humano.
