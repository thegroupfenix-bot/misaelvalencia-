# Por dónde se le escapan las cosas a una detectora

Notas para reusar. Cada entrada salió de un barrido que reportó un defecto que
no existía, o que no vio uno que sí. Están acá para no volver a gastar un ciclo
descubriéndolas.

**La regla que las resume todas:** una detectora que busca una FORMA DE ESCRITURA
mide cómo se escribe el código, no qué hace. Si el barrido reporta muchos
hallazgos, lo primero que hay que dudar es del barrido.

---

## 1 · Las cuatro formas en que una guarda de permiso se vuelve invisible

Barrido de rutas de escritura sin guarda, diciembre de 2026. Reportó **18**.
Resultaron ser **1 defecto real y 17 correctas**. Las cuatro formas:

**a · La guarda está en el archivo, no en la ruta.** `router.use(authenticate,
requireAdmin)` arriba, y después rutas aparentemente desnudas. Una detectora que
mire solo la lista de argumentos de cada `router.post` las acusa a todas.

**b · La guarda tiene otro nombre.** `escribir`, `archivarExp`, `accessCrear`,
`atesta`. Buscar la palabra «require» o «perm» no las encuentra. Son guardas.

**c · La guarda está DENTRO del manejador.** No como segundo argumento, sino
como `if` en el cuerpo:

```js
if ((ROLE_LEVEL[req.user.role] || 0) < 65) return res.status(403)...
const allowed = new Set([...]); if (!allowed.has(req.user.role)) return ...
```

**d · La guarda es una llamada dentro del manejador.** La más difícil de ver:

```js
if (!exigirModulo(req, res, req.params.entityType)) return;
```

Deriva el módulo del tipo de entidad y corta. Parece una validación cualquiera.

**Cómo buscar en serio:** contar señales de guarda INTERNA por manejador
(`403`, `ROLE_LEVEL`, `canByEither`, `exigir*`, `PERMISO_INSUFICIENTE`) además
del segundo argumento, y **leer una por una** las que quedan en cero. En ese
barrido quedaron tres en cero y solo una era defecto.

---

## 2 · Una ruta armada por partes no se encuentra buscando su texto

Cuatro formas vistas, cada una costó un hallazgo falso o uno perdido:

- El prefijo viene en una propiedad del componente (GOS-451).
- El nombre se menciona pero nunca se llama (GOS-468).
- El segmento **es** la variable: `` useDatos(`/extracto-contable/${cual}`) ``
  (GOS-470 — por esto casi borro un archivo que funcionaba y estaba montado).
- La guarda o la ruta se arma dentro del manejador (arriba).

---

## 3 · Una prueba que compara el código contra una copia del código mide lo
desactualizada que está la copia

Una tabla escrita a mano de «lo que cada módulo exige» se desfasó y la prueba
siguió acusando a una función de no separar nada mucho después de que separara.
**Derivar del enrutador, nunca transcribir.**

---

## 4 · Afirmar contra un camino que nunca corre

El error que más veces he cometido. La prueba pasa, el sabotaje no la pone roja,
y parece que el código está bien defendido.

- «Lo no asignado es mayor que cero» sin poner a nadie en un cargo costeado:
  probaba que `0 > 0` es falso.
- «La cuenta ajena no aparece en el balance» sembrando un comprobante en
  borrador y vacío: el balance solo suma los contabilizados con líneas.
- «El bloqueo no cuenta un tipo retirado como renovación en trámite»: esa
  función sale temprano y su consulta **no se alcanza** con un tipo retirado
  (GOS-479).
- «El prorrateo da menos que el período completo»: cierto con 9.999 y con 1. No
  afirmaba la magnitud, que es lo único que decide plata.

**El remedio, y es barato:** antes de dar una prueba por buena, **romper a
propósito lo que dice defender y ver que se ponga roja**, con el número de línea
del sabotaje anotado. Si sigue verde, la prueba no defiende eso.

Y **control positivo primero**: antes de afirmar «no aparece», afirmar que **sí
aparece** cuando debe. Sin eso, un camino roto por cualquier otra razón hace
pasar todas las pruebas de abajo.

---

## 5 · La regla escrita dos veces se arregla una sola

Visto tres veces. Un filtro de empresa que su función hermana sí llevaba y esta
no heredó; un aviso de magnitud que comparaba contra la historia del grupo; y en
GOS-479, **tres consultas** con la misma forma `k.habilita = 1` y ninguna
mirando el estado. Al editar, **contar cuántas veces aparece el patrón** antes
de editar una.

---

## 6 · Confiar en lo que una herramienta reporta, sin ver el efecto

- Una sustitución dijo «0 cambiados» y lo reporté sin abrir el archivo.
- Un `sed` por número de línea le pegó a la línea de al lado, el sabotaje nunca
  se aplicó, y leí el verde como «la prueba es floja» cuando era «el sabotaje no
  pasó». **Un sabotaje hay que verificarlo imprimiendo la línea saboteada.**
- Un `| head -16` devolvió el código de salida de `head` y escondió el
  resultado de una suite entera.
- Lancé una puerta de quince minutos sobre un archivo que **no compilaba**:
  backticks dentro de un literal de plantilla. Salieron 434 fallas que eran
  una. `node -e 'require("./x")'` cuesta un segundo y había que correrlo antes.

---

## 7 · Un prop o una columna que no hace nada

`Chip` no aceptaba `title` y lo descartaba en silencio: la pantalla le pasaba
una explicación que no aparecía en ninguna parte. Igual que una columna de
empresa llena que ninguna lectura filtra — **la peor forma del defecto, porque
parece resuelto**.

---

## 8 · Un comentario que afirma una defensa que la prueba de al lado no mide

Dos veces el mismo día.

- El encabezado de `tablero-ejecutivo-no-suma-otras-empresas.test.js` decía que
  el tablero «calcula su filtro de empresa —**lo usa para el inventario**—», y
  las tres pruebas del archivo afirmaban **compras**. El valor del inventario
  salía de `inventory_movements` y nada fijaba su aislamiento: una bodega de
  otra empresa habría entrado al número sin que nada avisara (GOS-481).
- `routes/clientReports.js` decía «hay prueba de que ni llamando directo al
  servicio se cruza». La había para el expediente; **no** para las entregas que
  cuelgan de él, que llevan el canal y el correo del cliente (GOS-482).

Un comentario no es una prueba. Cuando uno dice que algo está defendido, hay que
ir a ver **cuál** prueba lo defiende y saboteársela.

## 9 · La propia medición de cobertura es una heurística de texto

El guion que mide «cuántas tablas acotadas tienen prueba de conducta» lista los
archivos cuyo NOMBRE casa con `no-cruza|aislamiento|entre-empresas|tenant` y
busca el nombre de la tabla en el texto. Eso significa:

- Una prueba buena con un nombre de archivo que no casa **no se cuenta**.
- Una prueba que solo MENCIONA la tabla en un comentario **sí se cuenta**.

Cuando una prueba nueva no apareció en la cuenta, la tentación fue renombrarla y
meterle el nombre de la tabla. **Eso es ajustar la prueba a la medición**, que es
el mismo vicio del punto 3. Lo correcto fue ponerle el nombre que un humano
buscaría —el de la hermana que ya existía— y dejar escrito acá que la medición
es una pista, no una garantía.

**La garantía es el sabotaje, no la cuenta.**

---

## 10 · Buscar una subcadena es ciego a comentar la línea

La lección del punto 3 escrita al revés, y la volví a pisar **el mismo día en que
escribí este documento**.

La prueba del despliegue comprobaba el blindaje de la unidad de systemd así:

```js
assert.ok(unidad.includes("NoNewPrivileges=true"));
```

Comenté la línea en el archivo —`#NoNewPrivileges=true`— y la prueba **siguió
verde**: el comentario CONTIENE la subcadena. Un servicio expuesto a internet se
habría quedado sin blindaje con la prueba en verde.

Lo descubrí porque saboteé cada comprobación una por una. De los siete sabotajes
de ese archivo, **dos no fueron atrapados a la primera**: éste, y otro donde el
sabotaje ni siquiera se aplicó —el rango de `sed` terminaba en la primera
coincidencia, que estaba en un comentario del encabezado—.

**Dos cosas, y las dos cuestan lo mismo de olvidar:**

1. Quitar los comentarios antes de mirar, y anclar al principio de línea
   (`/^Directiva=valor$/m`), no buscar la subcadena suelta.
2. **Verificar que el sabotaje se aplicó**, imprimiendo la línea saboteada. Un
   verde con el sabotaje sin aplicar se lee igual que una prueba floja, y lleva
   a «arreglar» una prueba que estaba bien.

---

## 11 · Las cifras de un informe envejecen, y se siguen citando

No es una detectora que mide mal: soy yo repitiendo un número que ya no era
cierto.

Escribí que «dieciséis paneles terminados están escondidos para todos» y que era
media hora del dueño destaparlos. **Yo mismo lo había arreglado** en GOS-455/456,
varios ciclos antes de escribirlo, y se lo repetí **dos veces** después. Medido
contra el código: 48 de 48 vistas con panel son alcanzables.

Peor que el número equivocado: la conclusión iba **al revés**. Hoy el menú, sin
módulos asignados, cae a una lista con TODO, así que asignarlos **oculta** en vez
de revelar. Le estaba pidiendo al dueño media hora para destapar lo que ya
estaba destapado, cuando lo que esa media hora hace es tapar lo que sobra.

**Las dos reglas:**

1. **Remedir antes de citar.** Un número que salió de una medición de hace tres
   ciclos no es un hecho, es un recuerdo. Cuesta un comando.
2. **Corregir en el sitio, no borrar.** Cuando una cifra se cae, se tacha con la
   corrección al lado y la fecha. Borrarla deja el documento limpio y a quien lo
   lea sin saber que ahí hubo un error — y a mí sin el recordatorio.

---

## 12 · Una pregunta archivada bajo «ya contestada» es una pregunta perdida

Peor que una cifra rancia, porque el dueño ni siquiera sabe que existe.

`docs/PREGUNTAS_ABIERTAS.md` tenía una sección titulada **«las 24 preguntas
originales, ya contestadas»**. No era cierto de todas: el dueño contestó la
mayoría en tandas, pero varias nunca se contestaron y quedaron ahí dentro. Entre
ellas **la tolerancia de merma a granel**, que es lo único que bloquea el control
de mermas entero.

**Cómo se detecta, y es objetivo:** el CÓDIGO cita las preguntas pendientes.
`controlTower.js` cita «la pregunta 21» tres veces, `receptions.js` la 19, y hay
referencias a la 12, 17, 18, 20, 23 y 24. **Un comentario del código que cita
una pregunta como pendiente es prueba de que sigue pendiente** — y si esa
pregunta está archivada como contestada, una de las dos cosas está mal.

```bash
grep -rhoE "pregunta [0-9]+" services/ routes/ | sort | uniq -c | sort -rn
```

**El daño colateral de renumerar:** la «pregunta 21» que cita el control de torre
es la **P23** de la lista actual. Al renumerar se perdió el rastro en los
comentarios, así que un número en un comentario **no se puede leer contra la
lista de hoy**. Al renumerar hay que arrastrar el número viejo, y esta vez se
hizo en la lista pero no en el código.

**La regla:** antes de archivar una pregunta como contestada, buscar su número en
el código. Si alguien la cita como pendiente, no está contestada.

---

## 13 · Siete pruebas en verde sobre un gráfico ilegible

El caso más claro de todo este documento: **las pruebas pasaban y el gráfico no
se podía leer.**

El valor del inventario por bodega salió en barras. Siete pruebas en verde: las
barras existían, eran proporcionales al valor —medido el ancho REAL en pantalla,
no el atributo—, iban de mayor a menor, se distinguían del fondo en los dos temas
con el contraste calculado, y la consola estaba limpia.

**Y los nombres de las bodegas estaban en una lista DEBAJO de las tres barras.**
Había que contar para saber cuál barra era cuál. El gráfico entero no servía.

Ninguna afirmación razonable lo habría atrapado: cada pieza estaba bien, y lo
que fallaba era la RELACIÓN entre dos piezas correctas. Lo vi **mirando la
captura**, que es el último paso del método y el que más se salta.

**Antes de eso, el mismo gráfico ya había fallado de otra forma**, y ésa sí la
atrapó una prueba: era un `<svg>` y el atributo `x` de un `<text>` es una
LONGITUD, no acepta `calc()`. El navegador registró
«Expected length, "calc(max(8px, 100%) + 8px)"» y las etiquetas se fueron encima
de las barras. **El SVG era válido como texto y falso como dibujo.** Se rehízo en
HTML, donde el ancho en porcentaje funciona y la etiqueta se acomoda sola.

**Las dos reglas:**

1. **Una captura, y mirarla.** No «correr la prueba de captura»: abrirla y
   verla. Una prueba comprueba lo que se le ocurrió a quien la escribió; una
   mirada comprueba lo que la persona va a ver.
2. **Cuidado con el razonamiento que resuelve bien el problema equivocado.** Mi
   comentario decía, correctamente, que el nombre dentro de la barra quedaría
   recortado en las bodegas de valor pequeño. La conclusión —sacarlo a una lista
   aparte— era peor que el problema que evitaba. La respuesta era una tercera
   columna, que no se me ocurrió hasta ver el dibujo.

---

## 14 · Los colores de la interfaz no sirven como colores de serie

Iba a pintar las dos líneas del gráfico de tendencia con los tokens de la
aplicación —`--accent`, el azul marino de la marca, y `--gold`—. Parecen bien
distinguibles.

**El validador los rechazó:** el azul marino queda **fuera de la banda de
luminosidad** y los dos tienen tan poca saturación que **leen como gris** en un
gráfico. Pasaban el contraste y la separación para daltonismo; fallaban en ser
colores de serie.

Son tokens de **interfaz** —marca, acentos, bordes—, hechos para que el texto se
lea encima y para no gritar. Un color de serie tiene el trabajo contrario:
distinguirse de otro color de serie a simple vista y con daltonismo.

**La parte de color es computable, así que se computa.** Mi ojo decía que sí;
las cinco comprobaciones decían que no, y las cinco tenían razón. `--serie-1` y
`--serie-2` salieron del validador, con el valor de cada tema **elegido** y
validado contra su propia superficie, no volteado.

**Y un aviso no se descarta.** El naranja queda en 2,88:1 sobre blanco, por
debajo del piso de 3:1. El método dice que eso **obliga** a relieve: el nombre
de cada línea va escrito en su extremo, además de la leyenda, y hay vista de
tabla. No es decoración; es lo que hace legal ese color.

## 15 · Mirar el dibujo, otra vez, y otra vez encontró algo

Segunda vez el mismo día. Seis pruebas en verde sobre la tendencia por mes, y en
la captura:

- **Las dos etiquetas se pisaban.** Con las dos series terminando en el mismo
  valor —dos meses en cero—, los nombres se dibujaban uno encima del otro:
  «Pacfourmaaddo». Ahora, si los extremos quedan a menos de doce unidades, se
  separan.
- **No había ninguna cifra en el eje.** La forma de la línea se lee igual con un
  pico de nueve millones que con uno de nueve mil. Se escribe el techo de la
  escala: una cifra por punto sería una mancha, y el resto está en la tabla y al
  pasar el puntero.

**Ninguna de las dos la habría encontrado una afirmación**, porque las dos son
sobre la RELACIÓN entre cosas que, por separado, estaban bien.

---

## 16 · El símbolo de moneda sobre un total que mezcla monedas

Tercera vez el mismo día que **mirar el dibujo** encuentra lo que las pruebas no.
Y esta vez lo que encontró era un defecto **mío, introducido tres horas antes**.

El valor del inventario salía así en el PDF del informe:

```
    $ 10.000.000
    en varias monedas (COP, USD)
```

El número es correcto —el sistema ya avisaba que suma monedas distintas, desde
GOS-466—. **El que miente es el signo de peso**: viste de pesos una cifra que
suma pesos con dólares y la hace parecer defendible, que es justo lo que no es.

Y lo escribí yo, en GOS-487, con un comentario que decía que la moneda de
respaldo era «solo para darle FORMA al número». **La forma incluía el símbolo.**

**EL DEFECTO ESTABA EN DOS NIVELES, Y EL DE ARRIBA ESCONDÍA EL DE ABAJO.** Al
quitar el símbolo del total, quedó a la vista que el valor de CADA BODEGA
también lo llevaba — y con monedas mezcladas, ese valor es también una suma
mezclada, porque el servidor la calcula con una moneda de respaldo. Arreglar
solo el total habría dejado la mentira en las filas.

**Las dos reglas:**

1. **Una cifra que no tiene una sola moneda se muestra DESNUDA**, con la
   advertencia al lado. `plata(..., { sinMoneda: true })`.
2. **Al arreglar un caso, buscar el mismo caso un nivel más abajo.** Un total
   y sus partes se calculan igual; si el total mentía, las partes también.

---

## 17 · La puerta en rojo fue la mejor noticia del día

Primera corrida roja en muchos ciclos, y las dos fallas eran mías, sobre código
escrito veinte minutos antes. **Las detectoras hicieron exactamente su trabajo**,
y encontraron algo que yo no habría buscado.

**La primera cadena.** Registrar mis dos tablas nuevas como acotadas —que es lo
que exige la detectora de aislamiento— **destapó dos detectoras más**: cuatro
consultas sin filtro de empresa. Las cuatro eran **correctas hoy** —el padre ya
venía acotado— y **frágiles**: el día que alguien cambie cómo se busca el padre,
cruzan sin que nada avise. Se les puso el filtro de todas formas, con el mismo
criterio que ya estaba escrito en `consecutivo.js`.

**La segunda, y es la que enseña algo nuevo.** La detectora
`fallo-no-es-lista-vacia` me marcó la pantalla del costeo. Yo SÍ manejaba el
error de la carga principal. Lo que no manejaba era **el de la segunda carga**:
si el catálogo de categorías no llega, el desplegable sale vacío, nadie puede
agregar una línea y **un 500 se lee como «no hay categorías»**.

**Una pantalla con dos cargas tiene dos fallos que contar, y es fácil acordarse
solo del primero.**

**Y la detectora acertó por el motivo equivocado.** Busca `<Fallo`, `error =`,
`error:` o `.error`. Mi código tenía `const { datos, cargando, error } =
useDatos(...)` y después `if (error) return ...`: maneja el error y **no casa
con ninguno de los cuatro patrones**. O sea que me habría marcado igual aunque
las dos cargas estuvieran bien.

Eso no la hace inútil —encontró un defecto real— pero sí quiere decir que
**pasar la detectora no prueba que los fallos se manejen**: basta mencionar
`.error` en cualquier parte. Vale para encontrar, no para certificar.

---

## 18 · Una puerta lanzada sobre un árbol que sigue cambiando no mide nada

Lancé la corrida de tres zonas con el cambio del servidor hecho y **la pantalla
todavía sin escribir**. La corrida marcó «la deuda de endpoints sin pantalla
crece» — con razón, en ese instante. Para cuando leí el resultado, la pantalla
ya existía y la detectora pasaba.

**El resultado no era falso: era de otro código.** Una puerta de cuarenta
minutos sobre un árbol que se edita mientras corre mide una mezcla de versiones
que no existió nunca.

**La regla:** la puerta se lanza cuando el árbol queda quieto. Si hay que seguir
editando, se detiene y se relanza — cuesta cuarenta minutos y ahorra creer un
veredicto que no corresponde a nada.

## 19 · El bloqueo que deja el trabajo sin salida

Casi publico una guarda que habría **parado toda la operación**.

El contrato dejó de nacer «Activo» y pasó a nacer «Pendiente», con la activación
exigiendo revisión legal. Correcto y pedido por el dueño. Pero al ir a hacer la
pantalla encontré que **ninguna pantalla llamaba a `updateStatus`** — como los
contratos nacían activos, nunca hizo falta activar uno.

O sea: el cambio del servidor, solo, habría dejado **todos los contratos nuevos
pendientes para siempre**, sin ninguna forma de activarlos desde la aplicación.

**Antes de poner una guarda, hay que comprobar que existe el camino para
pasarla.** Un bloqueo sin salida no protege la operación: la detiene. Y se ve
igual de bien en el código que uno que funciona.

*Señal de que la función que levanta el bloqueo no existe en la pantalla: está
en la lista de funciones del cliente de API sin llamador.* `updateStatus`
llevaba meses ahí, y eso ERA el síntoma.

---

## 20 · Casi publico sin prueba la única salida de un bloqueo que yo puse

La pantalla de la revisión legal es **la única forma de activar un contrato**
desde que el contrato dejó de nacer activo. Si está rota, ningún contrato se
activa y se para la facturación.

**Iba a mezclarla sin prueba de navegador.** El servidor tenía diez pruebas de
conducta con los cuatro sabotajes atrapados; la pantalla, ninguna. Y la pantalla
es lo que convierte el bloqueo en algo que se puede atravesar.

**La regla que faltaba decir:** una pantalla que es la SALIDA de un bloqueo se
prueba siempre, aunque el servidor esté cubierto. No por simetría con las demás:
porque el día que falle, lo que se cae no es una gráfica — es la operación.

Y al escribir la prueba apareció, otra vez, **el defecto del punto sobre las
ramas**: el atributo que la prueba busca estaba solo en la rama normal, no en la
de carga ni en la de error. La prueba del caso de error fallaba por tiempo
agotado, no por lo que venía a medir.

**Lo había documentado tres horas antes, con el estado vacío del gráfico de
bodegas, y lo volví a cometer.** Documentar un error no evita repetirlo; lo que
lo evita es la prueba que lo atrapa, y por eso la prueba va aunque el servidor
esté cubierto.

---

## 21 · Registrar la tabla no basta: hay que filtrar cada consulta

Segunda vez el mismo día, y ya con la lección «aprendida».

En GOS-491 las detectoras me marcaron cuatro consultas del costeo sin filtro de
empresa. Aprendí la mitad: en GOS-494 **registré la tabla como acotada antes de
que me lo pidieran** —eso sí lo hice bien— y **se me pasó ponerle el filtro a
una consulta**, el `UPDATE` que anula una entrega.

Las dos veces la consulta era **correcta hoy**: la fila se había buscado tres
líneas arriba con su filtro. Y las dos veces era **frágil mañana**: el día que
alguien cambie cómo se busca el padre, la escritura cruza de empresa sin que
nada avise.

**Son dos pasos, no uno.** Registrar la tabla hace que las detectoras la miren;
poner el filtro es lo que la protege. Acordarse del primero y no del segundo
deja la tabla vigilada y desprotegida — que es, además, el peor de los tres
estados posibles, porque las detectoras pasan a verde cuando se arregla y uno
cree que ya está.

**La regla, dicha entera:** una tabla acotada nueva necesita (1) su nombre en el
registro, (2) el filtro en TODA consulta que la toque —incluidas las que se
apoyan en que el padre ya vino acotado— y (3) una prueba de conducta en las dos
direcciones.

---

## 22 · El contador de preguntas decía 49 y eran 62

La detectora `la-lista-de-preguntas-no-miente` existe para que el encabezado del
documento no mienta sobre cuántas preguntas quedan. Estaba en verde.

**Y el número estaba mal igual: decía 49 y eran 62.**

El contador reconoce dos formatos —`| P12 |` en tabla y `**P40.**` en prosa— y
yo escribí trece preguntas con un tercero: `## P65 · …`. **No las contaba, así
que el encabezado cuadraba con lo que la detectora podía ver y no con la
realidad.** Entre las invisibles estaban las cuatro que más le vengo insistiendo
al dueño.

Se destapó por casualidad: al armar una hoja de respuesta puse las trece en una
tabla, el contador por fin las vio, y la detectora se puso roja. **La corrida
roja no delataba mi tabla: delataba el número que llevaba tiempo mintiendo.**

**La lección, y es la más incómoda del documento:** una detectora en verde
prueba que lo que mira está bien, no que esté mirando todo. Un formato nuevo que
no casa con su patrón es invisible, y la detectora sigue verde mientras el
defecto crece debajo.

**Cómo se cerró, y el número era peor de lo que creí:** al hacer que el contador
reconociera los tres formatos aparecieron **seis más**. No eran 49 ni 62:
**eran 68**. Diecinueve preguntas escritas, numeradas y sin contestar que la
cuenta no veía — P55 a P64 por llevar el punto dentro de las negritas, y P65 a
P73 por ser encabezados.

La cuenta ahora cuadra sola: 68 vivas más 5 contestadas son 73, el último número
asignado, sin huecos. Esa comprobación —que los números no tengan saltos— es lo
que habría delatado el hueco años antes, y no estaba.

**Y una cosa que el sabotaje NO pudo demostrar.** Quitar el patrón de encabezado
no pone roja la detectora, porque la hoja de respuesta lista esas nueve en una
tabla y el otro patrón las recoge. Los dos se cubren entre sí, igual que las dos
normalizaciones del incotérmino (punto 21 de este documento).

Así que en vez de un sabotaje va una prueba **contra un documento sintético**
donde la pregunta existe SOLO como encabezado. Es la única forma de demostrar
que ese patrón sirve: el día que alguien quite la tabla, es lo único que impide
que vuelvan a ser invisibles.

---

## 23 · Lo que no se puede ver desde dentro: el recurso que viene de internet

**GOS-496.** Encontré este mirando una captura, y al principio **lo descarté
como defecto de mi propio banco de pruebas.** Esa equivocación es la lección.

En la pantalla de contratos había, al lado de «Ver», **un recuadro rojo vacío**.
Pensé: el banco corta la red, no carga la fuente de iconos, el botón de borrar
sale sin su dibujito; artefacto de laboratorio, no defecto.

Era exactamente al revés. **El banco estaba mostrando la verdad**, y la verdad
era que el `index.html` pedía dos cosas a servidores públicos de internet cada
vez que alguien abría GOS:

- la tipografía Inter a `fonts.googleapis.com`
- los **129 iconos** a `cdn.jsdelivr.net`, y pedidos con **`@latest`**

El dueño va a instalar GOS en un servidor de su propia oficina. Eso significa
que **el día que se cae el enlace a internet —el día exacto para el que está
contratando un segundo operador— el servidor sigue sano, a tres metros, en la
misma red, y la aplicación igual se ve rota.** Los 129 iconos desaparecen y
quedan recuadros vacíos, como el que yo vi y descarté.

Y dos cosas más que no son estéticas:

- **`@latest`** quiere decir que la versión del icono puede cambiar sola, sin un
  despliegue nuestro.
- Un CDN comprometido mete hojas de estilo arbitrarias dentro de un ERP que
  maneja contratos y plata. Es una puerta abierta que no controlamos.

### Por qué ninguna prueba lo vio, y ninguna podía

**Todas las pruebas de navegador corrían con la red cortada.** Es lo correcto:
una prueba que salga a internet es lenta y falla por motivos ajenos. Pero eso
quiere decir que **todas corrían ya en el escenario roto** y ninguna se quejaba,
porque ninguna miraba los iconos. El defecto no estaba escondido: estaba a la
vista en cada captura que generé durante semanas, y yo lo leía como ruido.

**La regla:** cuando algo se ve mal en el banco de pruebas y la explicación
cómoda es «es el banco», hay que comprobarlo, no suponerlo. El banco se parece
mucho más al servidor de la oficina —aislado, sin internet— que a mi navegador.

### Cómo quedó vigilado

La detectora mide el **resultado compilado**, no el código fuente: un `import`
de más dentro de una librería aparece en el `dist` aunque el código se vea
limpio. Busca lo que el navegador **carga** (`<link rel=stylesheet>`,
`<script src>`, `url(...)` en CSS, `@import`), y deja en paz las etiquetas
`og:image`, que son metadatos de vista previa y no los carga nadie al abrir.

Lleva **dos contrapruebas**, porque esta detectora se puede poner verde de dos
maneras falsas:

1. **Verde por no saber ver.** Un documento sintético con un CDN dentro
   demuestra que sí lo reconoce — y que no acusa al `og:image`.
2. **Verde por ausencia de todo.** Si alguien quita el `import` de `main.jsx`,
   no hay CDN y la primera prueba sigue verde… con la aplicación sin un solo
   icono. Por eso la segunda exige que la fuente de iconos y la tipografía
   **estén de verdad dentro del `dist`**. Verde por ausencia es el modo de falla
   que más veces ha aparecido en este documento.

### La medición, para que nadie la repita a ojo

Pesa **5,3 MB más en disco** del servidor. Pero el navegador del usuario
**descarga lo mismo que antes**: el `@font-face` ofrece woff2 primero y el
navegador nunca toca el `.ttf` (2,3 MB) ni el `.woff` (1,2 MB), que quedan en
disco como respaldo para navegadores que ya no existen. Y la tipografía trae
28 rangos unicode, así que para español baja solo el subconjunto latino.

Son ~830 KB en la primera visita, cacheados para siempre — los mismos ~830 KB
que antes bajaba del CDN. **Lo único que cambió es de dónde salen.**

### Lo que destapó al arreglarlo: una prueba verde que medía la aplicación rota

Al compilar sin el CDN, **una prueba que llevaba meses en verde se puso roja.**
Buscaba el botón «Aprobar» con el nombre anclado al principio (`/^\s*Aprobar/`)
y dejó de encontrarlo.

El motivo: `<i className="ti ti-check" /> Aprobar` dibuja el icono con un
`::before`, y **el contenido generado entra en el nombre accesible del botón.**
Mientras la fuente no cargaba, el `::before` no existía y el nombre era
«Aprobar» a secas. Con la fuente cargada el nombre pasa a ser «\uea5e Aprobar»:
un carácter del área de uso privado, mudo, delante de la palabra.

Léalo otra vez, porque es lo importante: **en producción, con internet, eso ya
estaba pasando.** La prueba no estaba en verde porque la aplicación estuviera
bien; estaba en verde porque el banco corría sin red. Un lector de pantalla
venía anunciando un glifo sin significado antes de cada botón desde el primer
día, y ninguna de las 62 pruebas de la raíz lo sabía.

Es la misma ceguera del punto 23 vista desde el otro lado. Allá el banco sin red
**mostraba** un defecto que yo descarté; acá el banco sin red **escondía** uno
que llevaba meses vivo. Un entorno de prueba que no se parece a producción no es
neutral: miente en las dos direcciones a la vez.

**El arreglo fue en la aplicación, no en la prueba.** `aria-hidden="true"` en
los 129 iconos. Son decorativos —cada uno acompaña un texto que ya dice lo
mismo— así que esconderlos del árbol de accesibilidad es lo correcto, y de paso
devuelve el nombre limpio.

### Y la trampa dentro del arreglo, que casi me lleva

Hay siete botones que son **solo** el icono: borrar un documento, volver,
cerrar, actualizar. En esos, esconder el glifo deja el botón **sin ningún
nombre**: el lector anuncia «botón» y nada más.

Antes anunciaba un carácter mudo, que no servía. Después habría anunciado
**nada**, que es peor. O sea: el arreglo habría mejorado 122 casos empeorando 7,
y eso es precisamente lo que no se puede hacer. Lleva la regla del dueño
escrita: *mejorar, no dañar lo que funciona.*

Los siete llevan ahora `aria-label` y `title`. El primero para el lector de
pantalla; el segundo para que a cualquiera que dude le salga el rótulo al pasar
el ratón, porque un recuadro rojo con un dibujito y sin explicación tampoco se
entiende mirándolo — que es, exactamente, como empezó todo esto.

La detectora vigila las dos mitades y cada una lleva su contraprueba. La del
botón mudo incluye una tercera: que **no** acuse al botón que sí lleva texto al
lado. Sin esa, el día que alguien la "arregle" de más, pondría rótulos
redundantes en los 122 que no los necesitan.

---

## 24 · El fondo volteó y la letra no

**GOS-497.** Renderizando la aplicación en **modo oscuro** —que nunca había
mirado— el distintivo **«Revisión legal conforme»**, el que dice si un contrato
puede activarse, quedaba casi invisible: verde oscuro sobre verde casi negro.

Medido, no a ojo:

| | claro | oscuro |
|---|---|---|
| `--ok-on-tint` sobre `--ok-bg` | 6,41:1 | **2,15:1** |
| `--warn-on-tint` sobre `--warn-bg` | 6,45:1 | **2,22:1** |
| `--danger-on-tint` sobre `--danger-bg` | 7,28:1 | **2,07:1** |

El mínimo legible es 4,5:1. Los tres tintes de fondo **sí** tenían versión
oscura; los tres textos que van encima, **no**. Así que el fondo volteaba, la
letra se quedaba, y el par dejaba de leerse.

Y el usuario **no puede escaparse**: GOS no tiene interruptor de tema. Lo decide
el sistema operativo de cada empleado, así que cualquiera con Windows en oscuro
venía viendo esos distintivos ilegibles.

### Por qué no lo vio la detectora que existía para esto

GOS-384 ya vigilaba exactamente este modo de falla —fondo que voltea, texto que
no— pero **para un solo par**: el del acento. Una detectora escrita contra el
caso que la motivó, no contra la clase de defecto. La generalización cuesta lo
mismo: la nueva mide **doce pares** leyendo el CSS, sin navegador, en
milisegundos. De los doce, nueve ya estaban bien; encontró exactamente los tres
rotos y ningún falso positivo.

### Y la trampa, que es la de siempre: el arreglo a medias

**El tema oscuro está escrito dos veces**: una para cuando lo pide el sistema
operativo (`@media (prefers-color-scheme: dark)`) y otra para cuando se fuerza
(`:root[data-theme="dark"]`). Arreglar solo uno deja el defecto vivo en la mitad
de los casos, y la captura se vería bien, porque el navegador usa el primero.

Es el error del punto 21 —el incotérmino normalizado en dos sitios y arreglado
en uno— con otra ropa. Por eso la detectora separa los **tres ámbitos** y
nombra cuál falla.

Lo comprobé saboteando **solo el bloque forzado**: la detectora lo acusó por su
nombre —«OSCURO · forzado»— sin tocar el del sistema. Sin esa contraprueba, una
detectora que lee los dos bloques y una que lee solo el primero se ven
exactamente igual en verde.

---

## 25 · La mitad de un par que se veía bien porque la otra mitad también estaba mal

**GOS-497b.** Arreglar los tres textos del punto 24 puso **roja** una prueba de
contraste que llevaba meses en verde: el aviso «⚠️ R2 sin configurar» cayó a
**1,5:1**.

La causa no fue el arreglo. El distintivo sacaba el **texto** del tema y tenía
el **fondo escrito a mano** (`#fef3c7`, el ámbar claro). Mientras el texto
tampoco volteaba, los dos se quedaban en claro, el par daba un contraste
correcto y lo único raro era **un bloque claro flotando en una interfaz
oscura** — feo, pero legible, y por eso ninguna prueba se quejaba.

O sea: **el defecto llevaba ahí desde siempre y estaba escondido detrás de un
segundo defecto.** Arreglar uno solo no rompió nada; hizo visible lo que ya
estaba roto. Es importante no confundir las dos cosas, porque la reacción
natural ante «mi cambio puso algo rojo» es revertir el cambio, y eso habría
devuelto el bloque claro flotando y dejado los tres textos ilegibles.

**La regla:** cuando un arreglo pone roja una prueba, antes de revertir hay que
preguntarse si el rojo es nuevo o si acaba de dejar de estar tapado. Un par
entero escrito a mano se ve igual de bien que un par entero tomado del tema; la
diferencia solo aparece cuando uno de los dos lados cambia.

### Y lo que encontró buscar el vecindario, no una detectora

Con el defecto a la vista, busqué el mismo patrón **en el resto del archivo** y
apareció otro igual: el botón «Sincronizar R2», con `#fef3c7` / `#fffbeb` a
mano y el texto del tema.

**Ninguna prueba lo alcanza**, y no por mal escritas: ese botón solo se dibuja
cuando R2 está configurado, y el banco de pruebas corre sin configurar. Una
rama de la interfaz que el banco nunca pinta es una rama que ninguna detectora
de contraste puede medir, por buena que sea.

No lo encontró una detectora: lo encontró **mirar alrededor del defecto que sí
encontró una**. Vale anotarlo porque es un método, no una casualidad — un
defecto de escritura casi nunca está solo en su archivo.

### Dos defectos míos de ejecución, en el mismo sitio

- Metí el comentario JSX **dentro** de `{r2Status && ( ... )}`, que admite un
  solo hijo, y **tumbé la compilación entera**. Lo vi porque el build falló, no
  porque lo releyera.
- En el botón escribí un ternario con **las dos ramas iguales**, que habría
  borrado la única señal de que está sincronizando. Ese sí lo vi releyendo.

### Y una prueba mía que pedía lo que la puerta no da

`la-app-no-depende-de-internet` exigía `DIST` por variable de entorno. La puerta
corre las pruebas **sin navegador** en una etapa que no lo define, y esta no
lleva «browser» en el nombre porque no abre ninguno. Roja por construcción, no
por defecto del código.

Lo que **no** hice: ponerle un `skip` cuando falta `DIST`. Eso la habría dejado
verde sin medir nada — verde por ausencia, el modo de falla que estas
veinticinco lecciones llevan documentando. Si no hay dist, **lo compila**.

---

## 26 · Contar colores escritos a mano no es medir el defecto

**GOS-498.** Llevaba dos ciclos anunciando el siguiente frente así: «**21
componentes fijan un fondo claro a mano**, así que en modo oscuro se quedan
blancos». Sonaba a medición. No lo era: era **contar códigos de color en el
código fuente** y suponer qué producen en pantalla.

Al medir lo que de verdad pasa —superficies grandes que se quedan claras en
tema oscuro, en las 45 vistas— el resultado fue **cero**. El número 21 era un
indicio, no un defecto, y lo estaba presentando como lo segundo.

Por qué el indicio engaña: un color claro escrito a mano **no es un defecto por
sí mismo**. Lo es cuando pinta una superficie grande en una pantalla oscura.
Pero muchos de esos 21 son pastillas de estado de 300 × 60 px —que se conservan
a propósito—, textos, bordes, o `GlvPDF.jsx`, cuyos 52 colores claros son
**correctos**: un PDF va sobre papel blanco, y «arreglarlos» lo volvería
ilegible. Un barrido guiado por la cuenta de 21 habría roto el PDF.

### El hueco real, que sí estaba

`paneles-siguen-el-tema` ya vigilaba esto, pero en **cinco** paneles. Las otras
cuarenta vistas no las miraba nadie. Y el barrido de texto —que sí recorre las
45— **no puede verlo**: un bloque blanco con letra negra dentro de una
aplicación oscura da 14:1, impecable, y se ve mal igual.

La medida vive **dentro** del barrido de texto, no en un archivo nuevo: ese
barrido ya navega las 45 vistas en los dos temas, así que medir de paso cuesta
una evaluación más por vista y **cero navegación**. Un archivo aparte habría
duplicado servidor, rutas falsas y recorrido para recorrer lo mismo.

### Cero no vale nada sin demostrar que el medidor ve

La primera corrida dio cero. Cero puede ser «la aplicación está bien» o «el
medidor está ciego», y en verde se ven idénticos. Van **seis casos sintéticos**
dentro del propio archivo, cada uno por un motivo distinto: panel blanco grande
(debe acusar), oscuro grande (no, por tamaño), pastilla clara chica (no, son a
propósito), degradado (no se puede resolver a un color; acusarlo sería inventar
un valor), translúcido (hereda el fondo oscuro de abajo) y **un panel claro con
tres hijos claros anidados, que es UN defecto y no cuatro**.

Esa última importa más de lo que parece: si cada anidamiento contara, el informe
diría en cuántas capas está escrito el defecto, no cuántos sitios hay que
arreglar, y el número crecería al refactorizar sin que nada empeorara.

### Y la prueba de fuego: contra la aplicación real

Los casos sintéticos demuestran que el medidor distingue HTML. No que atrape un
defecto **en GOS**. Así que inyecté un panel blanco de 900 × 400 en un
componente real, compilé y corrí el barrido: lo acusó nombrando el sitio, el
tamaño (360.000 px²) y la vista (`tasks`). Después lo restauré y volvió a verde.

Dos detectoras saltaron a la vez, desde ángulos distintos: la de superficie por
el bloque, y la de texto porque encima quedó letra blanca sobre blanco. Eso no
es redundancia; es que un mismo defecto tiene dos caras y conviene que las dos
estén vigiladas.

---

## 27 · Una pantalla rota no rompe una pantalla: rompe las cuarenta y cinco

**GOS-499.** Fui a medir las «38 pantallas sin camino» que llevaba ciclos
citando. **Son cuatro** — otra cifra que repetí sin volver a medir, como la de
los 21 componentes del punto 26. Pero al recorrer el grafo apareció algo peor
que lo que iba buscando.

**El único límite de error de toda la aplicación vivía dentro de
`MediaCenter`.** Las otras cuarenta y cinco vistas no tenían ninguno.

Y había **tres redes escritas y sin conectar** —`PdfErrorBoundary`,
`pdf/PdfRenderBoundary`, `pdf/PdfRenderSupervisor`—, dos duplicadas entre sí.
Eran tres de las cuatro «pantallas sin camino». **Una red que nadie conecta es
peor que no tener red**, porque al leer el código parece que el riesgo está
cubierto y nadie vuelve a mirarlo.

### La medición, y el número que no esperaba

Envenenando la API —un objeto donde el código espera una lista, que es como una
API real rompe una pantalla— **ocho** de las cuarenta y cinco vistas revientan.

Esperaba entonces ocho pantallas en blanco sin la red. **Son cuarenta y
cuatro.**

Porque React 18 no rompe el panel que falló: **desmonta el árbol entero**. La
primera vista que revienta se lleva la aplicación completa, el menú incluido, y
a partir de ahí ya no hay a dónde ir — las otras treinta y siete, que aguantan
el dato malo perfectamente, quedan inalcanzables detrás de una página vacía.

Con la red: **cero en blanco**, ocho con su mensaje y el menú en pie.

Ese salto de 8 a 44 es la lección. Yo habría descrito el riesgo como «ocho
pantallas frágiles», y el riesgo real era **la aplicación entera, detonada por
cualquiera de las ocho**.

### Por qué ninguna prueba lo veía, y no por estar mal escritas

`app-sin-pantallas-en-blanco` recorre el menú y comprueba que cada vista dibuja
algo. Pero lo hace **con datos de prueba sanos**, así que nunca provoca el error
que un dato raro de producción sí provoca.

**Comprobar que una pantalla funciona cuando todo va bien no dice nada sobre
qué pasa cuando algo va mal.** Son dos preguntas distintas, y de las dos solo
una estaba hecha. La nueva no exige que la vista funcione: exige que, cuando
falle, quede un mensaje y el menú siga ahí.

El veneno entra por el único camino por el que entra un dato raro en
producción: la respuesta de la API. No hay que editar un componente para
romperlo, y por eso la prueba sigue valiendo cuando el componente cambie.

### Dos niveles, y ninguno sobra

La red **por vista** vive dentro de `<main>`: un error se lleva solo el panel y
el menú sigue ahí. La **general**, en `main.jsx`, cubre la cáscara, el menú y el
arranque. Con solo la general, cualquier error dejaría al usuario encerrado sin
menú; con solo la de adentro, un fallo en la cáscara seguiría dejando la página
en blanco.

`clave={view}` la rearma al cambiar de vista: sin eso, una vista que falló
dejaría su mensaje puesto encima de la siguiente, que está sana. Va en
`getDerivedStateFromProps` y no en un efecto porque tiene que pasar **antes** de
dibujar; en un efecto, el usuario alcanzaría a ver el error ajeno durante un
cuadro.

## 28 · El ancla que se pierde en silencio, y la prueba que pasa por eso

Cometí el mismo error dos veces el mismo día, con horas de diferencia. La
segunda vez ya había escrito la corrección de la primera.

Puse un atributo de prueba sobre un `<Chip>`:

    <Chip tone="warn" data-sin-cantidad-despachada>sin cantidad declarada</Chip>

`Chip` recibe `{ children, tone, mono, title }` y **no reenvía el resto**. El
atributo no llega al DOM. No hay error, no hay aviso: simplemente no existe.

### Por qué esto es peor que un ancla que falta

Porque una prueba que afirma `count === 1` falla y se ve. Pero una que afirma
`count === 0` —«este elemento NO debe estar»— **pasa por el motivo equivocado**:
pasa porque el ancla nunca llega, no porque el elemento esté ausente. Una
guarda así puede llevar meses verde sin guardar nada.

Y la inconsistencia era el terreno: `Card` y `Btn` sí reenviaban, `Chip`,
`Field`, `Empty` y `Fallo` no. Seis piezas del mismo kit, dos comportamientos.
Quien escribe no tiene forma de saber cuál le tocó salvo leyendo la firma.

Se cerró la causa: las seis reenvían. Mientras no reenvían todas, la regla es
poner el ancla en un envoltorio.

### Y la otra firma que descarta lo que le dan

`Empty` recibe `{ icon, title, hint }` y **descarta los hijos**. Escribí
`<Empty>texto</Empty>`, que no muestra nada: un estado vacío invisible, que es
exactamente la pantalla en blanco que este repositorio persigue. Lo encontré
leyendo la firma, no suponiéndola.

## 29 · Una prueba que pasa sola puede estar rompiendo a su vecina

Escribí un archivo de prueba, lo corrí solo y dio 5/5. Lo di por bueno. La
suite completa salió con una falla, y era él: el detector
`pruebas-con-base-propia` se puso rojo porque mi archivo cargaba la base de
desarrollo sin fijar `DB_PATH`.

La función que probaba es **pura** y no escribe nada. Pero
`require("../services/receptions")` arrastra `db/database`, y eso ABRE la base:
compartida, persistente, la misma que lee el resto de la suite. El detector no
espera a que alguien escriba —basta con abrirla—, y tiene razón, porque las
filas que una prueba siembre ponen en rojo a pruebas ajenas en la corrida
siguiente, señalando al archivo equivocado.

Correr lo que uno tocó no es correr la suite. Y el primer intento de localizar
la falla lo escribí mal —`node --test tests/` toma el directorio como una sola
prueba y reporta «pass 0, fail 1»—, así que medí nada y creí haber medido.

## 30 · Un `SUM` dentro de un `CREATE VIEW` es invisible para el detector

El detector de sumas de dinero en SQL recorre `services`, `routes`, `utils` y
`middleware`. No recorre `db/` ni `herramientas/`: 49 archivos.

Ahí vive `v_trade_by_country_product`, una vista con `SUM(o.shipment_value)`
sobre una columna REAL. Y una vista es el peor sitio para esconderlo: el
servicio que la consulta escribe `SELECT * FROM v_trade_by_country_product`,
que es sintácticamente inocente. El `SUM` no está en su código. Ningún detector
que lea servicios lo va a ver nunca.

Medí los 49 archivos: hay **exactamente una**, y nadie la lee, así que el
defecto está latente. Agrupa por `currency`, así que al menos no mezcla
monedas.

Lo que esto enseña no es «falta una carpeta en el barrido». Es que **una vista
no se puede corregir en SQL**: un `SELECT` no puede llamar al motor de dinero.
O se retira, o quien la lea tiene que volver a sumar. Extender el detector sin
resolver eso solo pondría la puerta roja.

## 31 · `Number(null)` no es NaN: es cero, y por eso inventó un sobrante

`ActaDeRecibo` calculaba la cantidad despachada así:

    const despachado = contada ? Number(d.planned_units) : Number(d.planned_kg);

Nada obliga a declarar esa cantidad, así que llega nula. Y `Number(null)` **no
es NaN**: es **0**. Toda la aritmética de abajo siguió funcionando, sin un
error, sobre una base inventada.

El resultado: en un despacho de 30.000 toneladas sin cantidad declarada, la
pantalla mostraba **«sobran 30000000 kg»**. Un sobrante que no existe, en el
número que decide el reclamo, justo encima del botón de enviar el acta.

`Number.isFinite` no lo atrapa, porque 0 es finito. La única forma de
distinguir «no hay cantidad» de «la cantidad es cero» es mirar el valor crudo
antes de convertirlo. Y la distinción importa de verdad: contra un despacho
declarado en cero, lo que llega SOBRA, y eso es un hallazgo real que no se
puede confundir con la falta de dato.

### Lo mismo, un nivel más arriba: la ausencia de control leída como control

El servicio tenía la versión seria del mismo problema. Sin base de comparación
la diferencia salía nula, `hay_diferencia` salía false, y el acta reportaba
**exactamente lo mismo** que un acta donde el peso cuadró al gramo.

Quien firma no podía distinguir «cuadró» de «nadie revisó». Y el aviso lo
empeoraba: afirmaba que «se comparó contra lo PLANEADO» cuando no había plan.
Un aviso que afirma una comparación que no ocurrió engaña peor que el silencio.

La regla que queda: **una guarda que no corrió tiene que decirlo**. Reportar su
resultado por omisión como si hubiera corrido es la forma más barata de que un
control deje de existir sin que nadie se entere.

## 32 · La coincidencia de texto tomada por hallazgo, cinco veces en un día

Arreglé un defecto real —recargar una lista borraba lo que el usuario estaba
escribiendo— y acto seguido escribí, en el mensaje del commit y en el informe al
dueño, que **«el mismo patrón aparece en siete pantallas más»**.

Era falso. Lo medí después y las siete estaban bien.

### Qué pasó exactamente

Busqué `\.cargando \?` y conté ocho coincidencias. Pero ese texto aparece igual
en la forma CORRECTA y en la INCORRECTA:

    // mía, el defecto: sustituye los datos por un texto
    {lista.cargando ? <Cargando/> : <lista/>}

    // las otras siete, correcta: el indicador solo suprime el estado vacío
    {lista.length === 0 && !lista.cargando ? <Empty/> : <lista/>}

La segunda nunca desmonta nada: con datos presentes, renderiza la lista. Y las
otras cuatro menciones de `cargando` son ADITIVAS —ponen «Cargando…» al lado del
contenido, no en su lugar—.

De las **120 menciones de `cargando`** en los componentes, **la mía era la
única** que se apartaba del patrón de la casa. El código ya lo hacía bien en
todas partes; el forastero era yo.

### Las otras cuatro veces del mismo error, el mismo día

1. «GOS no puede registrar una importación» — la ruta no destructura `type`,
   cierto, pero el sistema vivo es el esqueleto de operaciones, que admite
   IMPORTACION como primer tipo y tiene pantalla.
2. «Un agente puede cerrar operaciones» — el servicio solo comprueba que no sea
   quien la abrió, cierto, pero la RUTA exige el permiso APROBAR. Mi sondeo
   llamó al servicio directo y se saltó la puerta que sí existe.
3. «Nada prueba el flujo de la urea» — ya estaba probado de punta a punta.
4. «Las bodegas no tienen pantalla» — busqué `"/warehouses` y el código dice
   `"/procurement/warehouses"`. Construí 280 líneas sobre esa conclusión.

### La regla que queda

**Un grep encuentra texto, no defectos.** Antes de afirmar que algo está mal en
N sitios hay que abrir los N sitios, porque la misma subcadena vive en la forma
correcta y en la rota. Y antes de afirmar que una capacidad no existe, hay que
buscarla con el nombre que el código le da, no con el que uno supone.

Lo único que salvó las cinco veces fue el orden: **medir antes de tocar.** En
el caso de las siete pantallas, actuar sobre mi propia conclusión habría
«corregido» siete archivos sanos, y ese sí habría sido el daño.

## 33 · Una nota de la cola puede quedarse atrás, y entonces miente

La tarea 7 —transporte marítimo de animales vivos— decía que «no existe ninguna
columna de mortalidad, densidad de carga, agua ni alimento».

Medido contra la base: **`journey_welfare_log` ya existe** con `mortality`,
`water_given`, `feed_given`, `animals_down`, `temperature_c` y `humidity_pct`, y
`animal_events` la referencia con llave foránea. Y **`reg_journey_limits` tiene
seis filas sembradas** con su citación del Reglamento (CE) 1/2005.

La nota describía un hueco que en buena parte ya se había llenado, y quien la
leyera iba a construir de nuevo lo que ya estaba.

Lo que el remedido sí confirma, y es más fino que lo que la nota decía:

  · las seis filas son límites de transporte TERRESTRE —horas de tramo,
    descanso, intervalo de agua—, no marítimos, y las seis están marcadas
    «sin verificar»;
  · `animal_lots` no enlaza a ningún viaje: tiene `operation_id` pero ni
    `voyage_id` ni `vessel_id`, así que con varios viajes por operación no se
    sabe qué lote fue en qué buque;
  · la densidad por cabeza SÍ EXISTE para transporte terrestre y falta para el
    marítimo (ver la corrección de abajo: mi primera versión de esta lección
    decía que no existía en ninguna parte, y era falso);
  · `journey_welfare_log` tampoco enlaza a un viaje, y su vocabulario
    (`stop_kind`, `location`) es de paradas en carretera.

**Un estado escrito envejece.** Toda nota de estado de esta cola se vuelve a
medir contra la base antes de usarse como base de un plan, igual que yo tuve que
corregir nueve estados míos el 19 de diciembre, todos en la misma dirección:
reportando como pendiente algo que ya estaba hecho.


### CORRECCIÓN A ESTA MISMA LECCIÓN, media hora después de escribirla

Escribí arriba que «la densidad por cabeza no existe en ninguna parte». **Es
falso**, y es la SEXTA vez del patrón de la lección 32 — cometida DENTRO de la
lección que lo denuncia.

Existe `reg_density_rules`, con **10 filas**, su `source_citation` y su bandera
`verified`:

    BOVINO   terneros pequeños      –60 kg   0,3–0,4 m²
    BOVINO   terneros medianos    60–140 kg   0,4–0,7 m²
    BOVINO   terneros pesados    140–250 kg   0,7–0,95 m²
    BOVINO   bovinos medianos    250–400 kg   0,95–1,3 m²
    BOVINO   bovinos pesados     400–700 kg   1,3–1,6 m²
    BOVINO   bovinos muy pesados 700–    kg   1,6–2 m²
    OVINO    esquilados             –55 kg   0,2–0,3 m²
    OVINO    sin esquilar           –55 kg   0,3–0,4 m²
    PORCINO  de engorde            –100 kg   0,35–0,5 m²
    EQUINO   adultos                        1,75–2,5 m²

Y hay una función `densityRule({ speciesFamily, weightKg, scope, mode })` que
las resuelve, con un parámetro `mode` que ya contempla que haya más de uno.

**Lo cierto, y es más fino:** las diez filas son `TERRESTRE`, **ninguna es
marítima**, y las diez están «sin verificar». Para la tarea 7 —transporte
MARÍTIMO— el hueco es real; lo falso era decir que no existía nada.

### Cómo me equivoqué, exactamente

Busqué columnas de densidad DENTRO de `journey_welfare_log` y de
`reg_journey_limits`, no las encontré, y concluí «no existe en ninguna parte».
Nunca busqué una TABLA de densidad por su nombre.

Es el mismo error de la lección 32 con otra ropa: **buscar una capacidad donde
uno supone que estaría, en vez de buscarla por el nombre que el código le da.**

Lo que lo destapó fue leer una pantalla por otro motivo y ver un componente
llamado `Densidad`. No lo destapó ninguna detectora: las detectoras no saben que
yo afirmé algo falso en un documento.

### La regla que esto agrega

Antes de escribir «X no existe» en un documento que otro va a usar como base de
un plan, hay que buscar X **por su nombre como entidad** —tabla, función,
componente—, y no solo como columna de las tablas que uno ya tenía abiertas. Un
documento es más duradero que un commit: el commit lo lee quien revisa, el
documento lo lee quien construye seis meses después.

## 34 · Un barrido por texto literal mide texto, no cobertura

Barrí las 774 rutas del backend contra todo el frontend buscando extremos sin
pantalla. De las 11 candidatas de lectura, **seis eran error mío**.

### Las dos formas de equivocarse, y las dos las cometí

**La ruta armada con plantilla.** `compras.csv` y `ventas.csv` salieron como
huérfanas. `ExtractoContable.jsx` las descarga desde hace tiempo, pero escribe
la ruta así:

    descargarArchivo(`/extracto-contable/${cual}.csv?${periodo}`, …)

La cadena `compras.csv` no existe en el frontend. La capacidad sí.

**La ruta buscada por el nombre que uno supone.** Reporté
`POST /clients/catalog/countries` como huérfana habiendo buscado
`"/clients/paises"`, que me inventé. Tiene TRES consumidores.

### Por qué esto es peor que no barrer

Porque un barrido produce una LISTA, y una lista se lee como un hallazgo. Se la
pasé al dueño dos veces como «extremos huérfanos», y lo que le estaba pasando
era el resultado de mi regex, no del sistema.

Un barrido así sirve para **generar candidatos**, nunca para concluir. Cada
candidato se abre antes de nombrarlo, y se busca por la ruta COMPLETA que el
backend declara —no por el último segmento, no por una ruta reconstruida de
memoria— y además por su forma dinámica: `${…}` justo donde iría la parte que
varía.

### El balance honesto del barrido

Igual sirvió: de las cinco reales salió GOS-514, que destapó que la tolerancia
de merma del Decreto 1165 no se mostraba en ninguna parte. Pero la proporción
—seis errores por cinco hallazgos— dice lo que vale el método sin verificación:
poco más que una lista de sospechas.

### Y una que se decidió NO construir

`operation-terms/:code/condiciones-de-anticipo` está realmente sin pantalla,
pero la de condiciones comerciales **ya muestra** los dos porcentajes de
anticipo como campos editables. El endpoint solo resuelve cuál aplica.
Construirle una tarjeta sería volver a mostrar lo que ya está en el formulario.

**Un extremo sin pantalla no es por sí mismo un defecto.** Lo es cuando el dato
que sirve no está en ninguna otra parte. Tratar la lista como una cola de
trabajo es cómo se agregan pantallas que nadie pidió.

## 35 · En una rama compartida, el remoto se mueve entre el push y la PR

Escribí una PR que decía «cambio solo de documentación» y cuya lista de
validación afirmaba «árbol limpio, sin cambios de código». Llevaba DOS commits:
el mío de documentación y uno de otra sesión con código —`ActaDeRecibo.jsx` y su
prueba de navegador—.

La mezclé sobre esa premisa.

### Cómo pasó

Otra sesión trabaja en esta misma rama. Entre que empujé y que abrí la PR, su
commit ya estaba. Y yo **describí el contenido de memoria, a partir de mi propio
commit, en vez de leer la lista de archivos de la PR**.

### Lo que salvó el resultado, y por qué no cuenta como método

El árbol que quedó en `main` resultó idéntico al que yo había verificado
—`git diff --stat` vacío—, así que estaba cubierto por la puerta verde en las
tres zonas, 20/20 del navegador y 4/4 de la detectora de desfase.

Pero esas verificaciones las corrí DESPUÉS de mezclar, creyendo que mezclaba
solo texto. Que saliera bien fue suerte.

### Por qué importa más de lo que parece

Yo mismo había corregido, horas antes, una PR cuya descripción no correspondía a
su contenido, con el argumento de que «un PR que no se puede auditar no sirve».
Y volví a cometerlo en la dirección contraria: describí de menos en vez de de
más.

Una descripción que dice «solo documentos» hace que quien revisa **no mire el
código**. Es peor que no describir: invita a saltarse la revisión.

### La regla

**La descripción de una PR se escribe leyendo la lista de archivos de la PR**,
no el commit propio. En una rama compartida eso no es pedantería: es la única
forma de saber qué se está mezclando.

Y una PR que resulte llevar código cuando uno creía que llevaba texto **se
verifica antes de mezclar**, no después.
