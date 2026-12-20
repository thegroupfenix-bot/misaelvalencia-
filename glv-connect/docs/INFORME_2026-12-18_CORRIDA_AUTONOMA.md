# Informe de la corrida autónoma · 17 y 18 de diciembre de 2026

> ## ⚠ HAY UNO MÁS NUEVO
>
> **`INFORME_2026-12-20_LA_UREA.md`** es el documento al día. Éste sigue
> valiendo para entender cómo se llegó hasta acá, pero donde los dos digan
> cosas distintas, **manda el otro**.
>
> En particular, tres cifras de este informe resultaron equivocadas y están
> corregidas allá: las «38 pantallas sin camino» eran cuatro, los «21
> componentes rotos en oscuro» no producían ningún defecto visible, y las «8
> pantallas frágiles» eran en realidad 44.


Veinticuatro commits, trece solicitudes de incorporación, todas fusionadas en
`main` con la verificación en verde. Usted no vio ninguna: salieron de los
ciclos automáticos mientras no había nadie del otro lado.

Este documento existe porque trece informes en un chat no se leen, y
veinticuatro mensajes de commit tampoco. **Si solo va a leer una sección, lea la
última.**

---


---

## 0 · LA TARDE DEL 18 · léase esto primero, lo de abajo es de la mañana

> Este informe se escribió a media mañana y lo de abajo **no incluye nada de la
> tarde**. Se conserva porque explica el hilo de la corrida; lo que sigue es lo
> que cambió después, y en un punto **contradice** lo de abajo —está marcado—.

**Hoy van 25 commits y 17 solicitudes de incorporación, todas fusionadas con la
verificación en verde.** Usted no vio ninguna.

### GOS-496 · LA NOCHE DEL 18 · GOS deja de necesitar internet para verse

Lo encontré **mirando una captura**, y al principio lo descarté como defecto de
mi banco de pruebas. Era al revés: el banco estaba mostrando lo que usted vería.

Hasta hoy, cada vez que alguien abría GOS el navegador salía a internet a pedir
dos cosas a servidores públicos: la tipografía a Google y **los 129 iconos** a
un CDN. Eso significa que **el día que se cae el enlace —el día exacto para el
que usted está contratando el segundo operador— el servidor de su oficina sigue
sano, a tres metros, y la aplicación igual se ve rota.** Los iconos desaparecen
y quedan recuadros vacíos.

Dos cosas más que no son estéticas: los iconos se pedían con `@latest`, así que
la versión podía cambiar sola sin un despliegue nuestro; y un CDN comprometido
mete hojas de estilo arbitrarias dentro de un ERP que maneja contratos y plata.

**Ya no.** La tipografía y los iconos viajan dentro de la aplicación y salen del
mismo servidor. Pesa 5,3 MB más en disco, pero el navegador **descarga lo mismo
que antes**: unos 830 KB la primera vez, los mismos que bajaba del CDN. Lo único
que cambió es de dónde salen. Y el proxy ahora los cachea para siempre, cosa
que antes no hacía, así que la segunda visita no vuelve a pedirlos.

**Y al arreglarlo se destapó algo que llevaba meses vivo.** Una prueba en verde
se puso roja: el glifo del icono entraba en el nombre del botón, así que un
lector de pantalla venía anunciando un carácter mudo antes de cada «Aprobar».
En producción, con internet, **eso ya pasaba**; la prueba estaba verde solo
porque el banco corría sin red. Los 129 iconos quedaron marcados como
decorativos, y los **siete botones que son solo un icono** —borrar, volver,
cerrar, actualizar— llevan ahora nombre y rótulo al pasar el ratón, porque
esconderles el dibujito sin ponerles nombre los habría dejado mudos del todo:
mejorar 122 dañando 7 es exactamente lo que no se puede hacer.

### Lo que ahora se puede hacer y antes no

| | |
|---|---|
| **Ver si el negocio sube o baja** | Una tendencia por mes, de lo proformado y lo facturado, **una gráfica por moneda**. Antes el tablero solo decía cuánto hay hoy. |
| **Llevarse el informe** | Se descarga en PDF, con las cifras, las dos gráficas, la empresa, quién lo generó y cuándo. |
| **Saber qué costó de verdad una operación** | Un costeo con sus conceptos y su **costo por tonelada puesta**. La etapa COSTOS avanzaba con una casilla marcada. |
| **Ver el inventario por bodega de un vistazo** | En barras, y **sin barras cuando hay varias monedas** — porque entonces los largos no se pueden comparar. |

### Lo que cerré, y qué significa cada cosa

- **El aislamiento entre empresas quedó cerrado: 85 de 85 tablas con prueba de
  conducta**, no solo con la detectora que comprueba que la columna exista. Las
  dos fugas reales de la corrida tenían la columna llena y ninguna lectura la
  filtraba.
- **Retirar un tipo de credencial ahora de verdad revoca.** Estaba guardado por
  permiso y su propio aviso decía «lo saca del menú» — lo sacaba del menú y los
  veterinarios **seguían firmando con él**.
- **Dos empresas sacaban el mismo número de comprobante de caja.** Pedir «el
  recibo RC-2026-000001» devolvía dos documentos de dos empresas.
- **Los archivos con los que GOS se instala en su servidor están vigilados.** Un
  defecto ahí no lo ve nadie hasta el día de la instalación, con usted delante.
- **Los informes ejecutivos: gráficos, tablas y PDF.** Tarea 3 de la cola,
  cerrada.
- **El costeo de operación.** Tarea 6, cerrada.

### LA CORRECCIÓN QUE CONTRADICE LO DE ABAJO

**El apartado 5 decía que «dieciséis paneles terminados están escondidos para
todos» y que era media hora suya destaparlos. Era falso cuando lo escribí.** Yo
mismo lo había arreglado ciclos antes. Medido: **48 de 48 vistas con panel son
alcanzables**. La corrección completa está en su sitio, más abajo.

Y la galería de imágenes, que también reporté como pendiente, **ya estaba hecha
tal como usted la decidió**: solo quien la cargó y el superusuario.

**Van nueve estados míos que resultaron viejos, todos en la misma dirección:**
yo reportando como pendiente algo ya hecho. Escribo el estado cuando encuentro
el problema y no vuelvo a tocarlo cuando lo arreglo. Por eso ahora mido antes de
afirmar, también sobre mi propio trabajo.

### La cola de trabajo, medida entera

Las siete tareas. **Tres cerradas hoy. Una por construir. Y cinco construidas y
esperando un dato suyo.**

| Tarea | Estado |
|---|---|
| 1 · Precisión monetaria | Cerrada |
| 2 · Columna de empresa | Cerrada · 85 de 85 |
| 3 · Informes ejecutivos | **Cerrada hoy** |
| 4 · Mermas | Construida · falta **la tolerancia** (P70) |
| 5 · Contratos de commodities | **Nada construido.** La única que estaba como la nota decía |
| 6 · Costeo de desembarque | **Cerrada hoy** |
| 7 · Animales vivos | Las dos mitades existen y **nada las conecta** · faltan los **umbrales** (P71) |
| 8 · MENA | Construida · faltan **halal y protocolos** (P67, P68) |

**Ocho remediciones, siete cambiaron lo que había que hacer.** Dos me ahorraron
reconstruir algo que ya existía; una evitó que le aplicara **tributos
colombianos a una exportación desde Brasil**, con el número saliendo con toda la
pinta de estar bien.

### Lo que necesito de usted, por lo que desbloquea

Las cinco preguntas que paran trabajo **ya construido** son de la misma clase:
**cifras que si me las invento producen un embarque rechazado en el puerto, un
incumplimiento de contrato o un animal muerto.** Por eso no les pongo un valor
por omisión.

1. **P70 · La tolerancia de merma a granel.** Cuál es, si cambia por producto o
   por cliente, si sale de contrato o de norma. *Esta estuvo archivada por
   error bajo «preguntas ya contestadas» y usted nunca la vio.*
2. **P67 · Qué certificadora halal acepta cada destino.** Arabia Saudita y
   Malasia no aceptan las mismas.
3. **P71 · Los umbrales de a bordo:** densidad por cabeza, agua, alimento, y la
   mortalidad que obliga a reportar.
4. **P72 · Las reglas de contrato:** la tolerancia de cantidad, qué pasa al
   pasarse, si el precio se fija una vez o por embarque.
5. **P68 · Los protocolos firmados** con cada autoridad.

Y las tres del servidor, que siguen igual: **dominio, respaldo en Cloudflare R2
y confirmar que seguimos en SQLite.**

---

## 1 · El hilo que une casi todo

Casi todos estos defectos tienen la misma forma:

> **El servidor sabía hacerlo. Nadie podía pedírselo.**

Una ruta construida, probada y sin pantalla. Un dato que se graba y no se
muestra. Un aviso que manda hacer algo que el sistema no deja hacer.

No es desorden: es lo que pasa cuando se construye el servidor primero y la
pantalla queda para después, y el «después» no llega. Cada uno de estos cierres
empezó por ir a construir ese botón que faltaba, y casi siempre el botón era lo
de menos — lo que aparecía al mirar era el defecto de verdad.

---

## 2 · Lo que de verdad pesaba

### Firmas · cualquiera podía anular la de cualquiera

El router de firmas tenía solo `authenticate`. **Medido:** un usuario de
logística sin facultad ninguna anuló la firma del jefe y el sistema respondió
200.

Una firma es la pieza que dice «esta persona aprobó esto»: es lo que se le
muestra a un inspector, a una aseguradora o a un juez. Si al trabajador le
estorba un permiso de alturas, podía quitarle la firma a quien lo autorizó.

Ahora la firma ajena exige la facultad de anular **del módulo del documento**, y
la propia no exige nada: retractarse de lo que uno firmó por error no es borrar
lo de otro.

### Órdenes de servicio · el techo de gasto no le llegaba a nadie

La orden creaba su solicitud de autorización y **no la enviaba**. Quedaba en
borrador, fuera de la bandeja de quien tenía la autoridad, y la orden atascada
en «en aprobación» sin poder editarse ni aprobarse.

Todo el control de techo de gasto sobre órdenes de servicio no enrutaba a
ninguna persona.

### Cotizaciones · un día de más de precio fijado

`valid_until` se calculaba con el reloj de UTC. Entre las 19:00 y la medianoche
de Bogotá, una cotización a 30 días vencía a **31**: un día más de precio
fijado que nadie aprobó, cinco horas de cada día.

### Tablero de seguridad · un mes perfecto el día del cierre

El mes por omisión también salía de UTC. El último día de cada mes, cinco horas,
el tablero mostraba el mes **siguiente** — y como el período acota la consulta,
salía **cero accidentes, cero días perdidos, cero todo**. Se leía como un mes
perfecto justo el día en que alguien lo mira para cerrarlo.

### Dinero · tres defectos de cómo se muestra

- **El PDF del cliente imprimía dólares pasara lo que pasara.** La moneda estaba
  escrita literal en cuatro llamadas que imprimen el valor del contrato, mientras
  el mismo archivo ya resolvía la moneda de verdad. Y en las condiciones
  generales del papel: «*All prices are denominated in the currency stated in the
  offer*».
- **El mismo importe se mostraba distinto según la pantalla.** Tres copias del
  formateador, distintas entre sí: USD 0,49 salía **«US$ 0»** en el panel de
  retenciones, que son cifras de impuestos.
- **El tablero sumaba pesos con dólares** en un solo número con símbolo de dólar.
  Un número así no está mal por poco: no significa nada, y se ve igual que uno
  que sí.

### Caja menor · un fondo vacío no se marcaba vacío

Las dos columnas del saldo se separan por coma flotante. Un fondo vaciado a cero
dejaba `1,88e-14` en la columna REAL, y la pantalla marca el vacío con
`balance <= 0`. La persona veía «$0,00» y ninguna señal de que se acabó.

### Contraste · el rol era invisible en modo claro

El distintivo de rol ponía texto blanco sobre un tinte al 20%: **1,37:1** contra
un piso de 4,5. Y los distintivos de estado fallaban en los **dos** modos, en
seis de siete colores.

---

## 3 · Lo que se puede hacer ahora y antes no

| Pantalla | Qué permite |
|---|---|
| **NIT repetido** | El aviso que usted pidió: el mismo contribuyente en más de un registro, con las tres formas en que está escrito |
| **Kardex de inventario** | Qué entró, qué salió, quién lo registró y con qué causa. Antes se podía registrar una salida y no ver ninguna |
| **Tablero de SST** | Permisos y exámenes **vencidos** arriba de todo, frecuencia y severidad con su cuenta, avance del plan y lo ejecutado sin evidencia |
| **Auditoría de accesos** | Qué decide cada puerta —el nivel o la función— e intentos de cruzar entre las tres empresas |
| **Catálogo de tarifas** | Cargar una versión nueva cuando un muelle sube su tarifa. Estaba congelado en lo sembrado |
| **Acuse de recibo** | A qué áreas se repartió un soporte y cuál acusó |
| **Plantilla por empresa** | La base legal propia de cada país. El aviso lo pedía y no había cómo |
| **Catálogo de credenciales** | Volver oficial o retirar un tipo, y **reactivarlo**: retirar era irreversible |
| **Anular una firma** | Con motivo, y solo quien tiene la facultad |
| **Enviar una solicitud** | Sustentarla y presentarla; antes se quedaba en borrador sin camino |

---

## 4 · Mis propios defectos, sin maquillar

Seis, y los cuento porque el patrón importa más que cada uno:

1. **Le reporté quince huecos y cuatro eran falsos.** Comprobé dos a mano y
   presenté los quince como medidos.
2. **Dos cifras infladas**: no eran 2.222 colores a mano sino 1.708, y 415 están
   en el generador de PDF donde el color fijo es correcto. Y los fondos claros no
   eran «25 de 80 componentes» sino **8 y 18 sitios**.
3. **Reabrí en un sitio el defecto que cerré en cuarenta y ocho**: sembré una
   tabla acotada sin empresa. Me atrapó mi propia detectora, el mismo día.
4. **Estuve a punto de borrar una pantalla que ya existía** —el extracto
   contable— por confiar en una medición con falsos positivos. Lo noté porque la
   herramienta dijo «actualizado» y no «creado».
5. **Mi arreglo del modo oscuro dejó 24 etiquetas ilegibles**: convertí los
   fondos y no miré el texto que iba encima. `1,79:1` contra un piso de 4,5.
6. **Varias pruebas mías dependían de la carga de la máquina**: contaban botones
   sin esperar el render. Pasaban solas y fallaban en la suite.

**El patrón de los seis es uno solo:** medir una vez, no comprobar el efecto, y
reportar la medición como si fuera un hecho. Y el caso 4 es el que más cerca
estuvo de costarle trabajo suyo.

**La ceguera técnica detrás de tres de ellos también es una sola:** una ruta
armada en partes —un prefijo en una propiedad, un segmento que es la variable, un
nombre que se menciona sin llamarse— **no se puede encontrar buscando su texto**.
Está escrito en las detectoras para el próximo.

---

## 5 · Lo que necesito de usted

No hace falta contestarlo todo de una: cada respuesta desbloquea su parte.

**Y una advertencia sobre esta lista**, porque ya me pasó: **las cifras de un
informe envejecen**. Una que decía «dieciséis paneles escondidos» siguió acá
después de que yo mismo lo arreglara, y se la repetí al dueño dos veces. Las
preguntas siguen valiendo; **los números hay que remedirlos antes de citarlos**,
y cuando uno se cae, se corrige acá en vez de borrarlo — para que se vea que se
cayó. El registro de lo que mide mal está en
`docs/CEGUERA_DE_LAS_DETECTORAS.md`.

### P63 · Qué módulos lleva cada cargo

> **CORREGIDO EL 2026-12-18, GOS-484.** Lo que decía acá era **falso**, y lo
> escribí yo. Decía que «dieciséis paneles terminados están escondidos para
> todos» y que era media hora suya para destaparlos. **Eso ya lo había
> arreglado yo mismo en GOS-455/456**, varios ciclos antes de escribirlo, y
> seguí repitiendo el número viejo.
>
> **Medido hoy contra el código: 48 de 48 vistas con panel son alcanzables.**
> 44 están en el menú y las tres de crear SCO, FCO y SPA se abren con botones
> desde el flujo comercial, que es donde corresponde.

Lo que la pregunta **sí** es, y va al revés de como la planteé:

Hay **12 usuarios activos y cero con módulos asignados**. El menú se arma de los
módulos asignados, y **sin ninguno cae a una lista fija con todo**. Así que
asignar módulos **no revela pantallas: las oculta**.

Hoy un operario ve en su barra lateral la entrada de contabilidad. **No puede
usarla** —los permisos del servidor sí aguantan, verificados ruta por ruta— pero
la ve. P63 es que cada persona vea solo lo suyo, no desbloquear nada.

**Y por eso no lo toco yo:** restringir el menú de golpe le vacía la barra a once
de doce personas y las deja sin poder trabajar. Esa es su decisión.

### P64 · De 63 funciones sin pantalla, cuáles se usan

De 281 funciones del cliente de API, **94 no las llama nadie**; 63 de ellas
escriben. **Ninguna apunta a una ruta inexistente** —lo medí—, así que no hay
nada que borrar por criterio técnico: cuáles se usan de verdad lo sabe usted.

No las 94 de una. Por bloques: **operaciones portuarias**, **accesos**,
**medios**, **clientes**. Las que no se usen las borro, que es más barato que
construirles pantalla.

### P62 · Cuál de las cuatro tablas es «la operación»

Hay 36 tablas con columna `operation_id` apuntando a **cuatro padres distintos**.
El expediente de una operación se arma desde una de ellas, y las órdenes de
compra y los casos de aduana cuelgan de **otra** — así que el expediente no puede
ver lo que esa misma operación produjo en inventario o en aduana.

### P61 · Qué clases de soporte existen

La clase de soporte de una solicitud de autoridad es **texto libre**. Es el mismo
patrón que usted ya corrigió en los tipos de documento de proveedor.

### El servidor propio

Esperando la unidad y el segundo operador, según lo que usted decidió. Lo que
falta de su lado: **dominio** (recomiendo un subdominio del que ya tiene),
**credenciales de Cloudflare R2** para el respaldo fuera del sitio, y
**confirmar que seguimos en SQLite** — medido, cambiar de motor es reescribir
1.702 consultas sin un defecto detrás.

---

## 6 · Dónde está todo

| Qué | Dónde |
|---|---|
| Sus decisiones pendientes, con el valor por omisión de cada una | `docs/PREGUNTAS_ABIERTAS.md` — 30 preguntas |
| Qué rutas de escritura siguen sin pantalla | la prueba `endpoints-sin-pantalla` — **1**, y espera P62 |
| Qué funciones del cliente de API no llama nadie | la prueba `el-cliente-de-api-no-cria-funciones-muertas` — **94** |
| Cómo instalar en la unidad propia | `docs/INSTALACION_EN_LA_UNIDAD.md` |

**Verificación de todo lo anterior:** 4.750 pruebas del backend en tres zonas
horarias y 53 archivos de prueba de raíz con navegador real, cero fallas. Cada
arreglo saboteado en sus piezas —por número de línea, no por texto— y comprobado
que la prueba se pone roja.
