# GOS-33 · Soportes legales, contables y de operación

**Estado:** investigado y diseñado. No implementado.
**Origen:** instrucción del propietario del 2026-12-07.
**Qué pidió, literal:**

> «Pregunta si vamos a contratar sistema de facturación externo, por qué
> complicarnos nosotros. Adicional, si este sistema es para después transferir
> factura al sistema externo que cuenta con resolución de la DIAN y certificado
> vía API, si estoy de acuerdo. Por lo demás debemos tener todos los soportes
> legales digitales contables, desde nota crédito, recibos de caja, órdenes de
> compra, órdenes de servicio, todo con diseño corporativo de GLV por empresa
> de zona de acuerdo a su zona. Poder tener la opción de cargar archivos en PDF
> o JPG de recibos de campo o facturas de terceros, etc. Investiga todo para
> agregar todo lo que haga falta que yo no nombré.»

---

## 1 · Lo primero: me equivoqué y el dueño lo corrigió

En la primera versión de este documento escribí que «la resolución de
numeración de la DIAN es de GLV, no del proveedor tecnológico», y lo puse como
una corrección a su premisa. **Junté dos cosas distintas y por eso sonó a que
le discutía una decisión que ya estaba bien tomada.**

Lo que él aclaró:

> «Nosotros no solicitaremos resolución ante la DIAN para facturar. Debes
> comprender: una cosa es seguir la norma, otra es que no vamos a registrar un
> programa de facturación. Debemos contratar uno que ya esté licenciado ante la
> DIAN, por eso la API: así nuestros datos migran a su formato para emitir
> facturas.»

Las dos cosas que yo había confundido:

- **Habilitar un software propio ante la DIAN** — convertirse en facturador con
  desarrollo informático propio, con todo lo que eso trae: pruebas de
  habilitación, certificado de firma, mantenerse al día con cada cambio de
  esquema. **Eso es lo que GLV no va a hacer, y es la decisión correcta.**
- **La resolución de numeración**, que es otro trámite.

La decisión del dueño es la de menor riesgo: **GOS prepara los datos y el
proveedor licenciado emite.** No hay nada que discutirle ahí.

### La consecuencia técnica, que ya está implementada

**GOS no asigna consecutivos de la DIAN.** Anota el que el proveedor devuelve
por la API. Asignar uno propio crearía dos numeraciones paralelas que nadie
puede conciliar, y el error saldría en la DIAN y no en el sistema.

Implementado como un modo, `FE_NUMERACION`, que por omisión vale `PROVEEDOR`:

- En modo `PROVEEDOR`, `numberDocument` **se niega** y dice qué usar en su
  lugar. No reserva el consecutivo al negarse: si lo reservara, el modo
  gastaría rangos sin emitir nada.
- `recordProviderNumber` guarda el número, el prefijo y el CUFE que devolvió el
  proveedor. Rechaza un número vacío —dejarlo pasar como numerado volvería el
  documento invisible para el reintento: sin número no existe para la DIAN, y
  sin estado de borrador nadie lo reenvía— y rechaza un número repetido, porque
  dos documentos con el mismo número es un problema con la DIAN sin importar
  quién lo asignó.

**La maquinaria de resoluciones no se arrancó**, y no es por pereza:

1. Si una empresa del grupo ya tiene resolución propia, vuelve a hacer falta.
2. **El rango y la vigencia del proveedor también se agotan y vencen.** Tener
   dónde anotarlos es lo que permite avisar antes de que rechace una factura:
   un proveedor no avisa que el rango se acaba, rechaza la número 5.001 de un
   rango de 5.000.
3. Arrancar código que funciona para cumplir una instrucción que se cumple con
   una bandera es dañar lo que funciona.

### Lo único que sigue siendo pregunta

La responsabilidad legal del facturador no se traslada con el contrato: el
emisor responde por su facturación aunque use un tercero. Eso no cambia la
decisión —que es correcta— pero sí significa que **el proveedor hay que
elegirlo mirando su habilitación vigente en el catálogo de la DIAN**, no solo
el precio.

## 2 · El catálogo completo de documentos

Lo que usted nombró, más lo que la norma exige y usted no nombró. La columna
«hoy» es lo que GOS ya tiene.

### 2.1 · Documentos electrónicos ante la DIAN

| Documento | Para qué | Hoy en GOS |
|---|---|---|
| **Factura electrónica de venta** | la venta | sí, con resoluciones y consecutivos |
| **Nota crédito electrónica** | anular o rebajar una factura | parcial: el estado existe, el documento no |
| **Nota débito electrónica** | **cobrar de más sobre una factura ya emitida** | **sí**, con su integridad de cifras |
| **Documento soporte en adquisiciones a no obligados a facturar** | **comprar a quien no factura** | **sí**: `services/purchaseSupport.js` |
| **Documento soporte de pago de nómina electrónica** | deducir la nómina en renta | no — y el tipo se ACEPTABA sin contenido; retirado en GOS-132 |
| **RADIAN** | registrar la factura como título valor | no — **descartado por el dueño** (respuesta C6): no se descuentan facturas |
| **Documento equivalente / tiquete POS** | venta al detal | no, y probablemente no aplica |

Tres de esos merecen explicación porque usted no los nombró y dos son los más
importantes de toda esta lista para GLV.

**El documento soporte en adquisiciones a no obligados a facturar es el que más
le falta.** GLV compra ganado en pie a fincas y productores. Un ganadero que no
es responsable de facturar **no emite factura**, y sin documento soporte **esa
compra no es deducible en renta**. Es el costo más grande del negocio de ganado
y es el que se puede perder entero por no tener el documento.

Requisitos que encontré: debe llamarse expresamente así, generarse en **XML**,
llevar **firma digital** y el **CUDS** (Código Único de Documento Soporte). O
sea: no es un PDF que se arma en una plantilla. Va por el mismo proveedor
tecnológico que las facturas.

**ESTADO: HECHO.** Vive en `services/purchaseSupport.js`, con sus reglas por
país en `db/schema/purchaseSupport.js` y su pantalla. GOS **no genera** el CUDS
ni firma el XML —eso es del proveedor licenciado, igual que con la factura— pero
**sí impide aceptar el documento sin él**, y comprueba que el identificador
corresponda al país: un CUDS colombiano no prueba nada en Brasil, donde el
equivalente es la chave de acesso de la nota fiscal de entrada.

**La nota débito** la nombró solo como nota crédito, y son opuestas: la crédito
baja el valor de una factura ya emitida, la débito lo sube. Sin la débito, un
flete que subió después de facturar o una diferencia de peso en el puerto no
tienen cómo cobrarse sobre la factura original.

**ESTADO (2026-12-07): las dos existen, y se les cerró la integridad.** Los dos
tipos estaban en el sistema con su referencia obligatoria, el documento referido
tenía que estar aceptado por la DIAN y el motivo era obligatorio. Lo que **no**
había era nada que relacionara las CIFRAS. Medido antes del arreglo, estas cuatro
pasaban sin una queja:

- una nota crédito de 99.999.999 contra una factura de 1.000.000
- una nota en dólares contra una factura en pesos
- una nota a nombre de otro cliente
- una nota con fecha anterior a la factura que corrige

Las cuatro se bloquean, y el tope de la nota crédito es sobre el **acumulado**:
diez notas de 100.000 contra una factura de 1.000.000 pasan y la once no. Sin
eso, comprobar nota por nota deja escapar el caso real.

La nota **débito no lleva tope**, a propósito: sube el valor de la factura y un
flete que subió puede sumar cualquier cifra. Poner un tope ahí sí sería inventar
una regla de negocio.

**RADIAN** registra la factura como título valor, que es lo que permite
negociarla o descontarla en un banco. Si GLV alguna vez va a factoring —cobrar
hoy una factura a 90 días— sin RADIAN esa factura no es negociable. **Pregunta:
¿descuentan facturas o lo han pensado?**

### 2.2 · Soportes contables internos

No van a la DIAN, pero son los que sostienen la contabilidad y una auditoría.

| Documento | Para qué | Hoy |
|---|---|---|
| **Recibo de caja** | ingreso de dinero | **sí**: `services/cashDocuments.js` |
| **Comprobante de egreso** | **salida de dinero** | **sí**, con autorización obligatoria |
| **Recibo de caja menor** | **compras en campo y en viaje** | **sí**, con sus soportes (GOS-92) |
| **Legalización de viáticos** | **gastos de representación** | **sí**, con autorización obligatoria |
| **Orden de compra** | compromiso de compra | sí, en el módulo de compras |
| **Orden de servicio** | contratación de un servicio | **sí, desde GOS-67** |
| **Remisión / entrega** | **que la mercancía salió** | **sí, ya existía** |
| **Acta de recibo o conformidad** | **que el cliente la recibió conforme** | **sí, y desde GOS-66 se REGISTRA y emite** |
| **Nota de ajuste de inventario** | mermas, sobrantes, reclasificaciones | **sí** desde GOS-101: causa y motivo obligatorios en los DOS inventarios |
| **Comprobante de diario** | asiento manual | **SÍ** (GOS-223) — su respuesta **P3** revirtió C6: no hay programa contable afuera, así que GOS es el libro. Partida doble exigida al contabilizar, cuenta de imputación obligatoria, período cerrado que no recibe nada, y reversión en vez de edición |
| **Certificado de retención en la fuente** | **el cliente lo exige cada año** | **sí**: `services/withholdings.js`, con su pantalla |
| **Certificados de reteIVA y reteICA** | igual | **sí**, mismo módulo (`CRI` y `CRA`) |
| **Estados financieros** | situación financiera y resultados | **SÍ** (GOS-225) — derivados del libro y no guardados; balance a una fecha, resultados de un rango, cuentas de orden fuera, ecuación contable comprobada y borradores contados aparte |
| **Conciliación bancaria** | cuadrar el extracto | **SÍ** (GOS-224) — tres montones: lo del banco sin asiento (se registra, no se explica), lo del libro sin extracto (partida en tránsito, cierra con ella) y el arrastre del período anterior. El sentido se exige en palabras: lo que entra al banco es un débito a bancos |
| **Legalización de anticipo** | cerrar un anticipo de flete | sí, en torre de control |

Los que marqué en negrita son los que usted no nombró y que hacían falta de
verdad:

- **El comprobante de egreso** es el par del recibo de caja. Sin él, el dinero
  entra documentado y sale sin documentar.
- **La remisión y el acta de recibo** son los que defienden a GLV en un
  reclamo: sin acta, «llegó con menos peso» no tiene contra qué compararse.

### CORRECCIÓN DE ESTA TABLA (2026-12-08, GOS-100) — y por qué lleva prueba

Cinco filas de estas dos tablas decían **«no»** y el código SÍ lo tenía: los
cuatro soportes de caja —recibo de caja, comprobante de egreso, recibo de caja
menor y legalización de viáticos, todos en `services/cashDocuments.js` con su
máquina de estados y su autorización— y la **nota débito electrónica**, que
existe con su integridad de cifras desde el 2026-12-07.

Lo descubrí yendo a construir el primero de ellos. Y fue la tercera vez en el
mismo día: el **defecto 43** y el **defecto 41** de la auditoría también estaban
cerrados y marcados como abiertos.

El tiempo de ir a medir es lo de menos. Lo que de verdad cuesta es la otra
mitad: **un documento que da por ausente algo que existe invita a construirlo de
nuevo al lado.** Es exactamente el defecto que apareció esta mañana con las
sedes de la proforma —dos nociones de «la empresa» en paralelo porque nadie supo
que la otra ya estaba— y ahí costó que el generador de proformas fuera
inservible desde el día uno.

Así que esta tabla pasa a tener **prueba**:
`backend/tests/documento-al-dia.test.js` lleva una sonda por fila y falla en los
dos sentidos —si la tabla dice «no» y existe, y si dice «sí» y no existe—. No
analiza prosa: la lista de sondas se mantiene a mano, igual que el registro de
omisiones, porque deducir del texto qué módulo implementa «comprobante de
egreso» sería adivinar.

### HECHO en GOS-66 · y el hueco no era el que parecía

La plantilla del acta existía con firma obligatoria y su diseño de copias. La
evaluación del faltante existía: plazo del artículo 1028, tolerancia por medida
de carga y responsable sugerido según el lugar.

**Lo que no había era el punto donde se registra CUÁNTO LLEGÓ.** Así que la
novedad se tecleaba: alguien restaba 680 menos lo que contó y escribía el
resultado. Tres consecuencias:

- el número que decide quién paga lo escribía una persona de memoria;
- nada emitía el acta, que es el papel con el que se reclama;
- lo despachado y lo recibido nunca quedaban en la misma fila, así que «llegó
  con menos» no tenía contra qué compararse.

`ct_receptions` es esa fila. De ella sale la novedad —**por la vía que ya
existía**, `createIssue`, no por una nueva— y de ella sale el acta, por la vía
que ya existía también. La pantalla muestra la diferencia **mientras se escribe
el conteo**, y el campo del lugar dice a quién le va a quedar la novedad antes
de guardar.

**La regla del dueño, aplicada:** una carga contada tiene tolerancia **cero**.
Si alguien manda un porcentaje de merma en un despacho contado, no se aplica
—sería regalarle sacos a la transportadora— y el sistema lo dice.

**Un hallazgo de paso:** GOS-59 enseñó al evaluador a calcular la tolerancia y
el exceso **contados**, y `createIssue` no los guardaba porque la tabla no tenía
columnas. Para una carga contada la fila quedaba sin tolerancia ni exceso —las
de kilos son nulas porque la medida es unidades—, así que el dato salía una vez
por pantalla y se perdía. Un informe de «qué faltantes pasaron la tolerancia»
solo podía responder por la carga a granel, que es justo la que sí la tiene.
Corregido.

### PREGUNTAS que no contesté por mi cuenta

**1 · ¿De dónde sale la tolerancia de merma a granel?** Hoy el porcentaje solo
puede llegar en la petición: el sistema no tiene de dónde deducirlo. El tiquete
de báscula tiene su propia columna y las condiciones comerciales por tipo de
operación existen, pero ninguna está conectada. ¿Es por producto, por cliente, o
por contrato?

No puse un aviso cuando falta, a propósito: sería un aviso en cada acta de
granel, y un aviso que sale siempre se aprende a ignorar.

**2 · ¿Un faltante debe impedir cerrar el despacho?** Hoy no bloquea. Puede
haber un acuerdo con la transportadora o una instrucción de recibir bajo
protesta, y bloquear por una regla que no puedo citar dejaría una entrega sin
acta.

**3 · Al corregir un conteo, ¿qué pasa con la novedad ya creada?** Hoy **no se
reescribe sola** y el sistema dice que quedó desalineada. La novedad puede tener
un valor cobrado, una nota débito ligada o un reclamo ya radicado ante la
transportadora: cambiarle la cantidad por detrás dejaría un reclamo cuyo soporte
dice otra cosa. ¿Se reescribe, se anula y se crea otra, o queda como está?
- **Los certificados de retención** los pide cada cliente en febrero o marzo.
  Hacerlos a mano para cien clientes es una semana de trabajo al año.

### 2.2.1 · Los recibos no son solo de transporte

Otra aclaración del dueño que cambia el alcance:

> «Los recibos no solo aplican para transporte, aplican para compras en campo
> cuando se está de viaje, viáticos de representación. Por eso te dije crear
> módulos completos contables con todo por área, así quedará todo en el sistema
> desde el inicio. Que las áreas puedan cargar información es bueno, evita que
> envíen documentos por mail todo el tiempo, adicional cargan en tiempo real
> casi todo.»

Yo había leído «recibos» como la legalización de anticipos de flete, que es lo
que ya existe en torre de control. Es más amplio:

- **Compras en campo durante un viaje.** Alguien en una finca o en un puerto
  compra algo y paga de su bolsillo o de una caja menor. Hoy eso llega por
  correo y alguien lo transcribe.
- **Viáticos y gastos de representación.** Un anticipo de viaje que se legaliza
  contra recibos, con un saldo que se devuelve o se reembolsa.

Y lo que pidió detrás de eso es más importante que los documentos: **que cada
área cargue su propia información, en el momento, en lugar de mandarla por
correo.** Eso cambia el diseño en tres puntos:

1. **Captura desde el teléfono**, porque el recibo de campo se fotografía donde
   se recibe. Si hay que esperar a volver a la oficina, vuelve el correo.
2. **Un borrador vale.** Quien está en una finca sin señal tiene que poder
   dejar el gasto a medias y completarlo después; obligar a llenarlo todo de una
   hace que no se llene nunca.
3. **Cada área ve lo suyo.** Es exactamente el alcance de datos que se acaba de
   construir: sin eso, «que las áreas carguen» significa que todas ven todo.

Lo que el dueño no nombró y hace falta para que esto funcione de verdad:

- **Caja menor por área, con monto asignado y responsable.** Sin eso no hay
  contra qué legalizar y los gastos quedan colgando de la nada.
- **Reembolso.** Si alguien pagó de su bolsillo, hay que poder devolverle la
  plata y dejar rastro de que se le devolvió.
- **Tope por tipo de gasto.** Un almuerzo y un flete no se aprueban igual, y
  sin tope todo gasto sube al mismo nivel de autorización, que es como se
  vuelve un trámite que nadie cumple.
- **Qué pasa con un gasto rechazado.** Alguien ya gastó la plata: rechazarlo no
  la devuelve. Hace falta un estado de «no reembolsable» con responsable, o el
  rechazo no significa nada.

### HECHO en GOS-67 · la orden de servicio

**Por qué no es una orden de compra con otro nombre.** Una orden de compra se
cierra cuando llega la mercancía: hay cantidades que contar y una entrada a
bodega. Una orden de servicio se cierra cuando **alguien acepta que el servicio
se prestó**. Meter un servicio en las líneas de una orden de compra obligaría a
inventarle «1 servicio» de cantidad y a que el flujo de recepción no aplicara
nunca, que es lo que convierte un módulo en algo que nadie usa.

**La base de precio es el dato que se pierde y el que más cuesta.** Un servicio
se contrata por hora, tonelada, turno, viaje, unidad o a precio fijo. «$50 000»
no significa nada sin «por tonelada»: la misma cifra puede ser quinientos mil o
cinco millones, y es la discusión que se tiene con el proveedor el día de la
factura. Así que la base es obligatoria, la cantidad también salvo en FIJO, y
**el total lo calcula el servidor** —nunca se guarda un total que venga del
formulario—.

**La autorización NO la inventé.** Va por el motor de autoridad que ya existe,
con la cadena de GASTO, que compara el monto contra el techo de cada autoridad y
dice «falta a quién pedírselo» cuando nadie puede responder. Poner acá un umbral
—«más de un millón va a dirección»— habría sido inventar una regla suya y además
una copia de algo ya resuelto. El alcance de la solicitud es el **centro de
costo**, porque es el área que paga y es como se conceden las autoridades.

**La conformidad es lo que habilita el pago**, y **quien creó la orden no puede
aceptarla**: si la misma persona contrata y acepta, el servicio puede no haberse
prestado y nadie lo sabría.

**Lo realmente prestado no reescribe lo autorizado.** Un servicio por turnos
contratado por 3 que tomó 5 se paga por 5, pero reescribir el total aprobado
dejaría una orden autorizada por una cifra y pagada por otra sin rastro. La
diferencia queda aparte, con su aviso: pagar por encima de lo autorizado sin un
alcance de la autorización es un pago sin soporte.

Una orden **aprobada no se edita** —la clase de los defectos 53, 54 y 56— y el
menú de servicios se puede ampliar desde la pantalla, entrando como `PROPUESTO`.

### 2.3 · Documentos de la exportación

Estos ya existen en parte en GOS como SCO, FCO y SPA, y conviene verlos juntos
porque un embarque no sale sin ellos:

| Documento | Hoy |
|---|---|
| Factura comercial | sí |
| Lista de empaque (*packing list*) | no |
| Certificado de origen | no |
| Conocimiento de embarque (BL) o guía aérea | parcial: hay campo de referencia |
| Certificado zoosanitario o fitosanitario | parcial, en el módulo de sanidad |
| Certificación halal, kósher o GACC | parcial, en carnes |
| Póliza de seguro de la carga | no |
| Declaración de exportación (DEX) | no |
| **Declaración de cambio por exportación de bienes** | **sí, desde GOS-68** |

**La declaración de cambio no la nombró y es obligatoria.** Toda exportación de
bienes desde Colombia obliga a reintegrar las divisas por el mercado cambiario
y a declararlo ante el Banco de la República. No es un documento de la DIAN y
se olvida justamente por eso.

### HECHO en GOS-68 — y lo que NO pude establecer

**Lo que el módulo hace, y no es un formulario.** El formulario lo diligencia el
banco con los datos. Lo que no existía en ninguna parte era **la lista de
exportaciones cuyo reintegro nadie declaró**, y es por eso que esto se olvida.
`GET /fx-declarations/pendientes` es esa lista, ordenada por la fecha de la
declaración de exportación, que es desde donde corre el plazo.

**Lo que investigué.** El régimen NO fue eliminado: la **Resolución Externa 1 de
2018** de la Junta Directiva del Banco de la República sigue siendo la base, y la
**Circular Reglamentaria Externa DCIP-83** la desarrolla exigiendo suministrar
«la información veraz y completa de los **datos mínimos** de cada operación de
cambio, a través de la declaración de cambio».

Numerales que encontré para exportación de bienes: **1044** (pago en divisas),
**1060** (pago en moneda legal colombiana), **1061** (tarjeta de crédito
internacional) y **1043** (reintegro a más de doce meses, financiado por el
exportador).

### Lo que NO pude establecer, y por eso el sistema no lo afirma

1. **Cuál versión de la DCIP-83 rige hoy.** Encontré un compendio «vigente hasta
   octubre 31 de 2023» y otra versión fechada el 12 de septiembre de 2023, así
   que hubo una actualización a finales de ese año y las fuentes no dicen cuál
   está en vigor.
2. **El plazo de reintegro.** Una fuente da seis meses desde la recepción de las
   divisas citando la Resolución Externa 8 de 2000 —que pudo ser reemplazada— y
   un documento de 2016 habla de un plazo corto para presentar el formulario.
   Son cosas distintas y no pude establecer ninguna.

**Cómo se resolvió eso, y es la parte que importa:**

- **Los cuatro numerales entran con su fuente y `confirmed = 0`.** Es el mismo
  patrón de las tarifas de retención: una referencia que yo busqué no puede
  parecer una norma que alguien verificó. La pantalla dice «4 de 4 sin
  confirmar» y ofrece confirmarlos, exigiendo **contra qué** se confirmó.
- **El plazo es configurable y empieza VACÍO.** Sin plazo cargado, el sistema
  ordena por antigüedad y **no muestra ningún vencimiento**. Cargarlo exige
  fuente obligatoria. Es la misma disciplina que GOS-52 aplicó al plazo del
  FURAT: un vencimiento inventado es peor que ninguno, porque se cumple a
  destiempo creyendo que se cumplió a tiempo.
- **El conteo es en días CORRIDOS**, que es el más conservador: contarlos de
  otra forma movería el vencimiento **a favor del exportador**, que es el lado
  peligroso. Es la decisión inversa a GOS-61, donde el plazo del FURAT sí se
  cuenta en días hábiles porque la norma lo dice y el calendario existe.
- **«No aplica» exige motivo**, porque sin motivo no se distingue de «se
  olvidó» y la lista de pendientes dejaría de servir en cuanto alguien la
  limpiara marcando todo.

### PREGUNTA PARA EL DUEÑO Y SU CONTADOR

**¿Cuál es el plazo de reintegro vigente y desde cuándo se cuenta?** Es el único
dato que el módulo necesita para calcular vencimientos, y es el que no pude
establecer. Cárguelo en la pantalla con su fuente y los vencimientos aparecen
solos. Confirme también los cuatro numerales contra la circular vigente.

### 2.4 · Brasil, que es de donde exportan la mayor parte

Esto lo investigué porque usted dijo que exportan la mayor parte desde Brasil y
que el sistema lo van a usar funcionarios brasileños, puertos de Brasil y
operadores navieros. **Brasil no se parece a Colombia en nada de esto:**

- La exportación de mercancía exige **NF-e modelo 55** con **CFOP que empieza
  en 7** —típicamente 7.101 o 7.102—. Y lo más importante para la operación:
  **la mercancía no puede despacharse sin la NF-e autorizada.** No es un
  requisito contable posterior, es un requisito para que el contenedor salga.
- La exportación de **servicios** va por **NFS-e**, que es otro documento, y
  es obligatoria desde enero de 2026.
- Hay cambios de la reforma tributaria con campos nuevos en la NF-e durante la
  transición 2026–2033, y una fecha de agosto de 2026 para la obligatoriedad de
  las reglas nuevas. Esa fecha hay que verificarla: la fuente es un boletín de
  un estudio jurídico, no la Receita.

**Consecuencia de diseño:** el módulo de documentos **no puede asumir el
esquema colombiano.** Un documento pertenece a una **jurisdicción**, y la
jurisdicción decide qué tipos existen, qué campos son obligatorios y contra qué
autoridad se transmite. Si se construye primero para Colombia y después se
«agrega Brasil», hay que rehacerlo.

**Pregunta:** ¿la operación de Brasil ya factura por algún sistema, o eso
también entraría a GOS?

---

## 3 · Lo que usted pidió y hay que diseñar

### 3.1 · Diseño corporativo por empresa y por zona

> «todo con diseño corporativo de GLV por empresa de zona de acuerdo a su zona»

Lo leo así: hay varias empresas del grupo, cada una opera una zona, y cada
documento tiene que salir con la identidad de la empresa que lo emite.

Lo que eso implica, y es más que un logo:

- **Entidad emisora** con razón social, NIT, dirección, teléfono, régimen
  tributario y resolución de la DIAN propia. Esto ya existe parcialmente como
  `legal_entities` en finanzas.
- **Zona** asociada a la entidad: cada zona puede tener su puerto, su moneda de
  trabajo y su juego de plantillas.
- **Plantilla por tipo de documento y por entidad.** No una plantilla con el
  logo cambiado: un documento de Brasil lleva otros campos obligatorios que uno
  de Colombia.
- **Consecutivo independiente por entidad y por tipo.** Dos empresas del grupo
  no pueden compartir numeración, y la factura y el recibo de caja tampoco.
- **Lo emitido no cambia cuando cambia la plantilla.** Es la misma regla que ya
  rige en el tarifario portuario: toda liquidación guarda copia de la tarifa con
  que se calculó. Si se rediseña el membrete, los documentos de hace un año
  tienen que seguir viéndose como salieron.

### 3.2 · Cargar PDF y JPG de recibos de campo y facturas de terceros

> «poder tener la opción de cargar archivos en PDF o JPG de recibos de campo o
> facturas de terceros»

Esto es lo más fácil de hacer mal, así que va con lo que hace falta de verdad:

- **Tipo verificado por contenido, no por extensión.** Un `.pdf` puede ser
  cualquier cosa. Se comprueban los bytes iniciales.
- **Huella SHA-256 del archivo al subirlo.** Sin eso, un soporte se puede
  reemplazar después por otro y nadie lo nota. Es el mismo razonamiento de la
  huella de los documentos comerciales que ya existe.
- **Tamaño máximo y conteo máximo por documento**, o un teléfono con la cámara
  en máxima resolución llena el disco en una semana.
- **Quién subió qué y cuándo**, en auditoría.
- **No se borra, se anula.** Un soporte contable que desaparece es un problema
  en una revisión. Se marca anulado con motivo y queda.
- **Los metadatos del JPG tienen GPS y fecha.** Para un recibo de campo eso es
  valioso —prueba dónde se pesó— y para otra cosa es un dato personal que se
  está guardando sin querer. **Pregunta: ¿los conservamos o los borramos?**
- **Qué se hace cuando el soporte contradice el documento.** Un recibo de campo
  que dice 24.800 kg contra una remisión de 25.000: el sistema puede avisar, y
  avisar sin umbral es ruido. Ese umbral es el mismo defecto 37 que quedó
  pendiente de su decisión.

---

## 4 · Lo que recomiendo construir, en orden

El orden es por lo que cuesta no tenerlo, no por lo que cuesta hacerlo.

**MEDIDO DE NUEVO EL 2026-12-09 (GOS-122), y la tabla estaba muy desfasada:**
de los doce puntos, **siete ya están hechos** y uno lo descartó el dueño. La
tabla decía «construir» sobre módulos que llevan semanas funcionando, y eso es
peor que un documento incompleto: invita a construirlos OTRA VEZ al lado, y
entonces el sistema tiene dos recibos de caja que no se hablan. Ya pasó con las
sedes de la proforma.

| # | Qué | Por qué primero | Estado medido | Horas |
|---|---|---|---|---|
| 1 | Documento soporte en adquisiciones a no obligados | sin él la compra de ganado no es deducible | **hecho** · `services/purchaseSupport.js`, 8 rutas | 24 |
| 2 | Nota crédito y nota débito electrónicas | sin ellas una factura emitida no se corrige | **hecho** · las dos, con referencia obligatoria, motivo, exigencia de documento aceptado y tope acumulado en la crédito | 20 |
| 3 | Motor de documentos con plantillas por entidad y zona | es la base de todo lo demás | **parcial** · `doc_templates` existe con 14 plantillas, copias, áreas, retención y firmantes; lo que NO hay es diseño corporativo por empresa —`legal_entities` no tiene logo ni colores— ni variante por zona | 32 |
| 4 | Adjuntos con huella, tipo verificado y auditoría | lo pidió explícitamente | **hecho** (GOS-124/125) · los cuatro documentos que se firman, con huella SHA-256, tipo verificado **por los bytes del archivo**, tope por documento, rechazo de ejecutables, doble clic y alcance por empresa, en un ayudante compartido | 16 |
| 5 | Recibo de caja y comprobante de egreso | el dinero entra y sale documentado | **hecho** · `services/cashDocuments.js`, 17 rutas, los cuatro soportes | 14 |
| 6 | Remisión y acta de recibo | es la defensa en un reclamo de peso o calidad | **hecho** · acta (`services/receptions.js`) y remisión (`services/remissions.js`, GOS-123), con el acta comparando contra la remisión | 12 |
| 7 | Orden de servicio | compras tiene orden de compra; los servicios no | **hecho** · `services/serviceOrders.js`, 11 rutas | 10 |
| 8 | Certificados de retención | una semana de trabajo manual al año | **hecho** · `rt_withholdings`, 10 rutas | 12 |
| 9 | Transmisión al proveedor tecnológico por API | sin contrato no se puede cerrar | **bloqueado** · falta saber QUÉ proveedor | 24 |
| 10 | Jurisdicción Brasil: NF-e y NFS-e | la mercancía no sale sin NF-e autorizada | **no** · ninguna tabla de NF-e | 40 |
| 11 | Declaración de cambio por exportación | obligatoria y se olvida | **hecho** · `fx_declarations`, 9 rutas | 12 |
| 12 | RADIAN | solo si van a descontar facturas | **descartado por el dueño** (respuesta C6: nada de RADIAN ni negociación de facturas) | 16 |

### Lo que queda de verdad, en orden

1. ~~La remisión~~ **HECHA en GOS-123.** Y era más que un documento que faltaba:
   el acta de recibo comparaba lo recibido contra lo **planeado**, así que el
   faltante que se le reclamaba al transportador se medía contra una cifra que
   nadie le entregó. Ahora el acta compara contra la remisión, y cuando no hay
   remisión lo **dice**.
2. ~~El diseño corporativo por empresa y zona~~ **HECHO**: el membrete en
   GOS-127 y la **plantilla por tipo de documento y por entidad** en GOS-135.
3. ~~Los adjuntos en los demás módulos~~ **HECHOS en los cuatro documentos que
   se firman** (GOS-124): documento soporte, caja menor, remisión y acta. Y al
   escribir la prueba salió que el ayudante compartido devolvía **500** cuando
   rechazaba un archivo, así que los dos módulos que ya lo usaban decían «error
   interno» de algo que el sistema hacía bien. Si algún día hace falta adjuntar
   en un módulo más, es una llamada al mismo ayudante.
4. **Brasil: NF-e y NFS-e** (10). Es la más grande y la que más depende de
   decisiones que no son mías.

El 9 es el único que no se puede empezar sin una decisión suya: **qué proveedor
tecnológico.** Cada uno tiene su API y su propio juego de códigos de error, y
construir contra un proveedor genérico produce una capa de abstracción que no
le sirve a ninguno.

---

## 5 · Lo que hay que verificar con su contador antes de construir

No soy su asesor tributario y varias de estas fuentes son blogs comerciales de
proveedores de software, no normas. Lo digo claro porque construir sobre una
guía comercial equivocada cuesta más que preguntar:

1. **Cuál resolución rige hoy.** La Resolución 000165 de 2023 fue **compilada**
   en la Resolución Única 000227 de 2025, que reúne 733 artículos de 69
   resoluciones. Las fuentes **no coinciden** en la fecha exacta de entrada en
   vigencia —unas dicen 25 de septiembre de 2025, otras el 26, otras octubre— y
   algunos artículos entran a regir el 1 de enero de 2026. Hay que leerlo en el
   normograma oficial.
2. **Si GLV está obligada a nómina electrónica**, y desde cuándo.
3. **Si el documento soporte aplica** a su forma de comprar ganado, y qué pasa
   con las compras ya hechas sin él.
4. **Si hace falta numeración de contingencia** autorizada previamente, para el
   caso de que el proveedor caiga.
5. **Cuánto tiempo hay que conservar** cada soporte. En Colombia son años, y
   eso decide si los adjuntos van en la base o en almacenamiento aparte.
6. **Para Brasil:** si la operación ya factura allá y con qué sistema.

---

## 6 · Fuentes

Marcadas por calidad, porque no todas valen lo mismo.

**Oficiales:**
- [Resolución 000227 de 2025 — normograma DIAN](https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0227_2025.htm)
- [Resolución 000042 de 2020 — DIAN](https://www.dian.gov.co/normatividad/Normatividad/Resoluci%C3%B3n%20000042%20de%2005-05-2020.pdf)
- [Resolución 000085 de 2022 — DIAN](https://www.dian.gov.co/normatividad/Normatividad/Resoluci%C3%B3n%20000085%20de%2008-04-2022.pdf)
- [Catálogo de proveedores tecnológicos habilitados — DIAN](https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/proveedores-tecnologicos/)
- [NFS-e obligatoria desde enero de 2026 — Ministerio de Hacienda de Brasil](https://www.gov.br/fazenda/pt-br/assuntos/noticias/2025/agosto/a-partir-de-janeiro-de-2026-a-nota-fiscal-de-servico-eletronica-nfs-e-sera-obrigatoria-a-fim-de-simplificar-cotidiano-das-empresas)

**Secundarias, útiles pero a verificar:**
- [Resolución 165 de 2023, análisis — Actualícese](https://actualicese.com/resolucion-165-del-01-11-2023/)
- [Documentos electrónicos para no obligados a facturar](https://facturo.com.co/documentos-electronicos-cuales-son-obligatorios-para-los-no-obligados-a-facturar/)
- [Proveedor tecnológico DIAN: qué es y cómo cambiar](https://tecnoticscontable.com/blog/proveedor-tecnologico-dian)
- [Resolución 000227, impacto en empresas — NumRot](https://www.numrot.com/dian-unifica-su-normativa-todo-sobre-la-resolucion-000227-y-como-impacta-la-operacion-de-su-empresa/)
- [Nota fiscal de exportación — FazComex](https://www.fazcomex.com.br/npe/nota-fiscal-de-exportacao-guia-definitivo/)
- [Nuevas reglas de la NF-e desde agosto de 2026 — RP Law](https://rplaw.com.br/informativo/informe-tributario-novas-regras-da-nf-e-entram-em-vigor-em-agosto-de-2026-e-exigem-adequacao-dos-sistemas-de-faturamento/)

**Material comercial de proveedores de software**, que coincide entre sí pero
tiene interés en vender: las guías de Highteck, Facele, Alegra, Syscafe y
Siempre al Día. Sirvieron para orientar la búsqueda, no para fijar un
requisito.

---

## Corrección al inventario de esta lista (2026-12-07)

**La remisión y el acta de recibo YA EXISTÍAN**, y esta lista decía que no. Al
ir a construirlas aparecieron como plantillas de CLÍO —el motor de soportes
internos— junto con otras doce: acta de descargue, remesa terrestre, planilla de
despacho, tiquete de báscula, pase de salida, orden de cargue.

Haberlas construido de nuevo habría sido un módulo entero duplicado.

### Pero el hueco de verdad era peor que faltar

Las catorce plantillas declaran `requires_signature = 1`, y **ninguna se podía
firmar**: el tipo `doc_issuance` no estaba en la lista blanca del motor de firmas.

Es de los peores defectos que hay porque **no falla**. La plantilla afirma que el
documento necesita firma, el documento se emite sin ella, y nada dice que falta.
Un acta de recibo sin firma no prueba que el cliente recibió conforme, que es lo
único para lo que existe: el día que haya un faltante, el papel que iba a
soportar el reclamo no soporta nada.

Y no se ve leyendo ninguno de los dos archivos: la plantilla está bien escrita y
la lista blanca está bien escrita. **El hueco estaba entre las dos.** Por eso
quedó una prueba permanente (`tests/soportes-firmables.test.js`) que compara las
dos listas, y una consulta que dice qué soportes emitidos les falta la firma que
exigen — porque poder firmar no sirve si nadie sabe cuáles están sin firmar.

### Y la causa del defecto 34, un nivel más abajo

Cuando cerré el defecto 34 arreglé el síntoma: con las fechas invertidas el
sistema decía que el reclamo estaba en plazo, y pasó a decir que no se puede
evaluar. Eso estaba bien y **no era la causa**.

La causa es que la fecha de entrega **se volvía a teclear** en el formulario de
la novedad, cuando el sistema ya la tiene: la máquina de estados la sella en el
despacho en el momento en que pasa a ENTREGADO. Pedirla otra vez es pedir que
alguien la recuerde.

Ahora manda la del despacho y se avisa si la tecleada era otra. **Un campo que se
puede teclear mal es un campo que no debería pedirse si el dato ya existe.**

«Notoria» sí se sigue preguntando, y se avisa cuando contradice las fechas, pero
**no se deriva**: en el artículo 1028 notoria quiere decir *aparente a la vista*,
no *detectada ese día*. Un daño interno hallado el mismo día no es notorio.
Derivarlo en silencio sería decidir una calificación jurídica por cuenta propia,
y equivocarse cuesta el derecho a reclamar.

---

## GOS-125 · Corrección a mi propio informe del ciclo anterior

En GOS-124 marqué la fila 4 como «tipo verificado» y **era mi palabra contra el
código**. El filtro comprobaba dos cosas:

- `file.mimetype`, que **lo declara el navegador**;
- la extensión del nombre, que **la escribe quien sube**.

Las dos son afirmaciones del cliente. Un ejecutable renombrado a `.pdf` y
enviado como `application/pdf` pasaba las dos y quedaba guardado como soporte
contable de un gasto. Lo medí y lo reproduje.

El propio inventario lo pedía con esas palabras —«tipo verificado por contenido,
no por extensión: un `.pdf` puede ser cualquier cosa; se comprueban los bytes
iniciales»— y yo lo di por hecho sin comprobarlo.

**Ahora el tipo lo dice el archivo**: la firma de los bytes iniciales de los
cinco formatos admitidos (PDF, JPEG, PNG, WEBP, HEIC). Y lo que se guarda en la
tabla y en el almacenamiento es el tipo **real**, no el declarado: guardar el
declarado haría que el almacenamiento sirviera el archivo como lo que dijo quien
lo subió, que es justo lo que no se cree.

También faltaba el **conteo máximo por documento**, que el inventario pedía en
la misma línea que el tamaño. Veinte: un soporte con veinte archivos distintos no
es un soporte.

### Lo que queda de la fila 4, dicho sin adornos

- **«No se borra, se anula»**: hoy no hay ningún endpoint que borre un adjunto,
  así que no hay nada que anular. Es un hueco pendiente, no una decisión: el día
  que haga falta quitar un adjunto, el camino es marcarlo anulado con motivo.
- **«Qué se hace cuando el soporte contradice el documento»**: depende de un
  umbral, y un umbral sin decidir es ruido. Es el mismo defecto 37, pendiente de
  decisión del dueño.

---

## GOS-126 · Dos empresas del grupo ya no comparten numeración

Era la tercera viñeta de la sección 3.1, dicha por el dueño con estas palabras:

> «Consecutivo independiente por entidad y por tipo. Dos empresas del grupo no
> pueden compartir numeración, y la factura y el recibo de caja tampoco.»

### Lo medido antes de tocar nada

De los **diecisiete** sitios que piden un consecutivo, **uno** numeraba por
empresa —el expediente de operación, que ya pasaba `filtroSql`— y los otros
dieciséis **compartían la serie entre las tres empresas**. La remisión número 5
de Colombia y la de Miami eran la misma serie, y lo mismo el acta, la orden de
servicio, la declaración de cambio y el documento soporte.

Y no es solo un número feo: con la serie compartida, emitir en Miami hace saltar
el número de Colombia, y **una autoridad que revise continuidad de consecutivos
ve un hueco que nadie puede explicar.**

### Por qué la empresa va DENTRO del código

Numerar por empresa con el mismo formato produce dos documentos con el mismo
código, y varias de esas columnas son `UNIQUE` globales: el segundo no entraría.
Las dos salidas eran

- quitar el `UNIQUE` global y hacerlo `UNIQUE(organization_id, código)`, que
  obliga a **reconstruir cada tabla con los datos dentro**; o
- meter la empresa en la serie: `REM-GLVUS-2026-00001`.

Se hizo la segunda, y resuelve además algo que la primera no: **el código dice
qué empresa lo emitió**, así que en un correo o en un reclamo se identifica solo.

### Lo ya emitido no se renumera

El prefijo nuevo es otra serie: `LIKE 'REM-GLV-2026-%'` no ve a
`REM-2026-00001`. Cada empresa arranca en 00001 sin colisionar, y ningún código
impreso cambia — que es lo que el dueño pidió conservar en la respuesta 14.

### Lo que queda, con su trinquete

Cuatro migradas con prueba: **remisión, acta, orden de servicio y declaración de
cambio**. Quedan **catorce** sitios, en `tests/consecutivo-por-empresa.test.js`
como trinquete **por nombre**, y son de dos clases distintas:

- la tabla **ya tiene** columna de empresa y solo falta pasarla;
- la tabla **no la tiene** —`doc_issuances` del documento soporte, medido— así
  que antes hay que dársela. Pasar un `organizationId` ahí produciría el
  segmento vacío y la sensación de estar arreglado.

---

## GOS-127 · El membrete de la empresa que emite, y que lo emitido no cambie

Dos viñetas más del diseño corporativo (sección 3.1).

### La identidad: de seis campos había tres

El dueño pidió «razón social, NIT, dirección, teléfono, régimen tributario y
resolución de la DIAN propia». `legal_entities` tenía **los tres primeros**.
Faltaban justo los que hacen falta para que un documento salga completo ante la
autoridad.

Y la zona, que era la segunda viñeta: cada sede tiene ahora **zona, puerto y
moneda de trabajo**.

**Lo que se sembró y lo que no, que es la decisión que importa.** La moneda y la
zona se **derivan** de la empresa del grupo —`base_currency` y `country`— porque
ya están dichas ahí: duplicar el dato es cómo se consigue que las dos copias se
desfasen.

El **teléfono**, el **régimen tributario** y la **resolución de facturación**
quedan en **nulo a propósito**. No los sé. Un membrete con un teléfono inventado
o un régimen equivocado es peor que uno incompleto: el incompleto se nota y se
corrige, el inventado **se imprime y se manda al cliente**. El documento nombra
lo que falta y la sede se completa por `PATCH /finance/legal-entities/:id`.

La razón social y el NIT **no** se cambian por ahí: vienen de `organizations`,
que es donde el grupo define quién es cada empresa. Cambiarlos en la sede dejaría
dos verdades del mismo hecho.

### Lo emitido no cambia — y el defecto no era cosmético

El documento guardaba solo `legal_entity_id` y el membrete **se leía de la sede
al imprimir**. Así que corregir la dirección o el teléfono de una sede
**reescribía el membrete de todas las facturas que esa sede había emitido**,
incluidas las que el cliente ya tiene en PDF con otros datos.

Y la dirección y la resolución del emisor son parte del documento ante la DIAN:
si lo guardado no coincide con lo transmitido, el soporte de esa factura dice
algo distinto de la factura.

Al **emitir** se guarda la foto del membrete. En **borrador** no, porque un
borrador todavía se va a emitir con lo que la sede diga ese día — y la respuesta
dice de dónde salió el membrete (`EMISION` o `SEDE_HOY`), que es lo que permite
explicar por qué dos facturas de la misma sede tienen direcciones distintas.

### Lo que queda de la sección 3.1

La **plantilla por tipo de documento y por entidad**: «no una plantilla con el
logo cambiado — un documento de Brasil lleva otros campos obligatorios que uno
de Colombia». Eso ya no es membrete: es el motor de plantillas, y va junto con
NF-e.

---

## GOS-133 · La resolución de la DIAN era un pozo común

**2026-12-09.** Medido y reproducido antes de tocar nada: con
`FE_NUMERACION=PROPIA`, la empresa de **Brasil** numeró su factura contra la
resolución de la DIAN de **Colombia** y se llevó el número `SETP1` del rango
autorizado a Colombia. Sin una palabra de aviso.

`fe_resolutions` no tenía empresa. La DIAN expide la resolución a **un NIT**, y
un número de ese rango gastado por otra empresa deja en la numeración del
titular un hueco que el titular no puede explicar. Los huecos en la numeración
son sancionables.

El comentario de `numberDocument` ya decía exactamente esto —«hacerlo sobre el
documento de otra empresa le consume un número de SU rango»— y protegía el
alcance del **documento**, no el de la **resolución**, porque la resolución no
tenía de qué empresa ser.

### Lo que quedó cerrado

- La resolución tiene empresa titular, y las existentes se rellenan a Colombia:
  no es una suposición cómoda, la DIAN es la autoridad colombiana, así que una
  resolución de la DIAN no puede ser de la sede de Miami ni de la de Brasil.
- Numerar con la resolución de otra empresa se rechaza con motivo. Una
  resolución **sin titular** tampoco numera: tolerar el nulo dejaría abierta la
  misma puerta.
- El listado de resoluciones va acotado, y **`GET /resolutions/:id/health`
  también** — ese lo destapó el detector de fugas al registrar la tabla: recibía
  cualquier id, así que desde una empresa se leía el rango de la resolución de
  otra, lo consumido y el vencimiento.
- El solape de rangos se mira **dentro** de la empresa. El número de resolución
  se sigue comprobando contra todo el grupo, y la diferencia está razonada en el
  código: el número identifica el acto administrativo, el rango lo autoriza la
  DIAN a un NIT.

### El límite que NO cerré, dicho sin adornos

`fe_resolutions` lleva `UNIQUE(prefix, number_from, number_to)` **sin la
empresa**, así que dos empresas del grupo no pueden registrar el mismo prefijo
con el mismo rango aunque cada una tenga su propia autorización. Lo descubrí
porque la prueba que afirmaba lo contrario falló.

No cambié el índice, y el motivo no es pereza: hoy solo la empresa colombiana
tiene resoluciones de la DIAN, así que el caso no puede ocurrir todavía;
reconstruir un índice `UNIQUE` es una migración con riesgo real y beneficio
presente nulo; y si dos empresas del grupo llegaran a compartir prefijo, eso es
en parte una decisión del negocio. Con un rango distinto, la segunda empresa sí
registra su resolución hoy. Hay prueba que falla el día que el índice cambie, y
dice qué actualizar.

### Y el arnés, por séptima vez, era menos realista que el sistema

**Nueve archivos** de prueba sembraban resoluciones **sin empresa titular**, así
que ninguno podía ver este defecto: sus resoluciones no eran de nadie. La
siembra pasó a `backend/tests/helpers/resolucion.js`, en un solo sitio, y el
detector de GOS-82 —que exige que una fila sembrada sea una fila que el sistema
podría haber creado— ahora la cubre, porque la tabla quedó registrada en
`ORG_SCOPED`.

---

## GOS-135 · La plantilla por tipo de documento y por entidad

**2026-12-09.** Lo último de la sección 3.1, y era su frase: «no una plantilla
con el logo cambiado — un documento de Brasil lleva otros campos obligatorios
que uno de Colombia».

### En qué me separé de la lectura literal, y por qué

Lo obvio era **darle empresa a `doc_templates`**. No se puede sin reconstruir la
tabla: `doc_kind` es `UNIQUE`, así que dos filas del mismo tipo no entran, y
quitar un `UNIQUE` en SQLite exige recrear la tabla con sus catorce filas y los
módulos que ya la consultan. El resultado habría sido el mismo.

Así que la plantilla general **se queda como está** y una entidad declara **solo
lo que cambia**; lo que no declara, lo hereda. Es aditivo: sin excepción
registrada, los catorce tipos de soporte se comportan exactamente como antes.

La herencia es **campo por campo** y no un volcado: el atajo habría pisado con
nulos todo lo que la excepción no declara, y una plantilla sin copias ni
firmantes es un documento que no se puede emitir. Hay prueba que falla si
alguien vuelve al atajo.

### El defecto latente que apareció al medir

Cuatro de las siete plantillas con base legal citan **normas o deberes
colombianos**:

| Plantilla | Base legal |
|---|---|
| Permiso de trabajo | Decreto 1072 de 2015 y Resolución 4272 de 2021 |
| Remesa terrestre | Registro Nacional de Despachos de Carga (el RNDC) |
| Reporte de accidente | Reporte a la aseguradora dentro de dos días hábiles |
| Entrega de EPP | Conservación de veinte años desde el retiro |

Un documento emitido por la empresa de **Brasil** o la de **Miami** heredaba la
cita colombiana. **Hoy ninguna pantalla la imprime** —lo comprobé—, así que es
un defecto **latente**, y lo digo así en vez de inflarlo: está en el dato y en lo
que devuelve la ruta, y el día que se imprima sale una norma que no aplica.

Ahora el sistema **dice que no aplica** en vez de darla por buena, y la entidad
puede registrar la suya —`NR-33 e NR-35` para Brasil, por ejemplo— y entonces
deja de avisar. **Lo que el sistema no hace es inventarla:** no sé la norma
brasileña, y adivinar los campos obligatorios de un documento fiscal de otro país
es peor que no tenerlos, porque el documento saldría pareciendo completo.

Las otras tres bases —tiquete de báscula, acta de descargue, inspección BASC—
dicen *para qué sirve el papel*, no *qué norma lo exige*, y eso vale en cualquier
país. Marcarlas también habría ensanchado la marca hasta que no signifique nada.

### Lo que queda de la sección 3

Nada. Queda **NF-e y NFS-e de Brasil**, que es la fila 4 y depende de su
respuesta: si la operación de Brasil ya factura con algún sistema y con cuál.
