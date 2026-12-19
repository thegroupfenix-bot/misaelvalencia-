# Informe · la noche del 19 de diciembre de 2026 · hacia la urea

**Este es el documento al día.** El de ayer
(`INFORME_2026-12-18_CORRIDA_AUTONOMA.md`) sigue valiendo para entender cómo se
llegó hasta acá, pero donde los dos digan cosas distintas, manda éste.

Todo lo de hoy salió de una frase suya:

> «Todo va por acá, por GOS. Todo es todo. Inauguraremos este sistema con esa
> importación de urea, así que debemos tener funcional el sistema.»

---

## 1 · Lo que GOS puede hacer hoy y no podía esta mañana

### Saber cuánto cuesta de verdad una tonelada importada

La mercancía entraba a inventario **al precio de la orden de compra**. Nada
más: ni flete marítimo, ni seguro, ni arancel, ni gastos de puerto, ni
transporte interno.

Con las cifras de su operación:

| | pesos por tonelada |
|---|---|
| Como se valoraba antes | **1.600.000** |
| Costo real puesto en bodega | **2.042.218** |
| Diferencia | **+27,6 %** |

Sobre 30.000 toneladas son **13.266 millones de pesos**, y es el número sobre
el que se calcula el margen de todo lo que venda después.

El cálculo no es nuevo: la secuencia que fija la norma aduanera ya vivía en el
sistema y **estaba sin conectar a compras**. Lo que se construyó es el cable y
la pantalla. **Las tarifas las escribe usted** —cambian por partida, acuerdo,
póliza y día— y la pantalla arranca con los campos vacíos a propósito.

### No dejar que un embarque se pase de lo pactado sin que alguien lo autorice

Antes **avisaba y dejaba pasar**. Ahora hace las tres cosas que usted pidió:
avisa, abre la novedad y **bloquea**. La entrega no queda escrita.

Para despacharla hace falta que la habilite alguien **con la facultad
concedida sobre contratos** —coordinador, jefe de área, autorizado para
excepciones o dirección— escribiendo el motivo. Tener el cargo no basta.

La habilitación vale para **un embarque** y **se gasta** al usarla.

### Saber qué tolerancia de merma le toca a cada etapa, y por qué

| etapa | tolerancia | fundamento |
|---|---|---|
| Puerto y aduana | **5 %** | Decreto 1165 de 2019 |
| Transporte terrestre | **sin cifra legal** · 0,2 – 0,5 % de práctica | Cód. Comercio 1010–1035 |
| Ensacado | **sin cifra única** · tablas T1/T2 | Resolución SIC 32209 de 2020 |

Lo que cambia no es solo el número: el sistema **guarda el fundamento**. Cuando
alguien pregunte de dónde sale ese 5 %, la respuesta está en la pantalla.

Y donde no hay cifra, **lo dice** en vez de inventar una. Un 0,35 % por estar
en medio del rango se vería igual de correcto que uno pactado.

### Exigir la evidencia que permite invocar el 5 %

El sistema aplicaba la tolerancia de aduana **sin capturar nada de lo que la
norma exige para poder usarla**. Un acta podía decir «dentro de tolerancia»
sin que existiera la certificación: la cifra se ve bien y no protege de nada.

Ahora el acta de puerto registra **con qué se pesó** —báscula portuaria
autorizada o inspección de calados, los dos que nombra el Decreto 1165— y la
**justificación técnica** de la merma. Si falta, el acta sale igual
—bloquearla es decisión suya— pero **lo advierte diciendo qué se arriesga**.

Los campos aparecen **solo en puerto**. En una bodega serían dos casillas que
nadie llena, y eso enseña a saltarse el formulario entero.

### Que cada área vea lo suyo

Las nueve áreas tienen sus módulos asignados por especialidad, con una regla
suya defendida por una prueba: **operaciones no ve ni un módulo financiero**.

### No quedarse en blanco

Antes, un dato con la forma equivocada desde el servidor dejaba **44 de 45
pantallas en blanco** — una sola vista rota se llevaba la aplicación entera con
el menú. Hoy quedan cero: la pantalla que falla muestra el error y el menú
sigue ahí.

### Verse sin internet

La tipografía y los 129 iconos se pedían a servidores públicos. En su servidor
de oficina, el día que caiga el enlace la aplicación igual se veía rota. Ahora
viajan dentro.

---

## 2 · Lo que separa a GOS de la inauguración, y no es código

**El camino completo de una importación existe de punta a punta**: proveedor,
solicitud, orden, costeo de nacionalización, expediente aduanero, recepción con
su tolerancia, inventario, kardex, egresos, facturación y contabilidad.

Lo que falta es suyo, por orden de cuánto desbloquea:

### 1 · Su gente

Ninguna de las trece cuentas que existen ha iniciado sesión nunca. Cinco son
artefactos de pruebas y siete son cuentas sembradas con una contraseña que el
sistema no imprime ni guarda.

En el servidor nuevo **usted sí podrá entrar**: el instalador genera su
contraseña y la imprime al terminar. Su equipo todavía no existe.

**Lo que necesito:** nombre, correo y qué hace cada persona. El cargo lo deduzco
y usted lo corrige.

### 2 · Las siete cuentas sembradas

`juridico` y `contabilidad` parecen cuentas de área que usted sí quiere: hay que
restablecerles la contraseña. Los cinco `agent.*` parecen de ejemplo: conviene
desactivarlos antes de inaugurar. **Quedan inservibles incluso tras una
instalación limpia.**

### 3 · La tolerancia del contrato

El 5 % que usted me dio es de la DIAN **contra el documento de transporte**. Lo
que bloquea un despacho es pasarse de **lo pactado**, y esa cifra es otra cosa.
Mientras no esté, cualquier exceso bloquea y hay que habilitarlo a mano — en
30.000 toneladas eso va a pasar.

### 4 · Las tres del servidor

Dominio, destino del respaldo y confirmar que seguimos en SQLite.

---

## 3 · Lo que aprendí hoy a mi costa

Tres cifras que le repetí sin volver a medirlas, y las tres estaban mal:

- «38 pantallas sin camino» eran **cuatro**.
- «21 componentes rotos en modo oscuro» producían **cero** defectos visibles.
- «8 pantallas frágiles» eran **44**, porque una sola se llevaba la aplicación.

Y tres defectos míos que atraparon las detectoras, no yo:

- Una **fuga entre empresas** en la pantalla de áreas: contaba la plantilla de
  las tres.
- Una **columna sin migración** que habría tumbado su servidor en el primer
  arranque.
- La **tolerancia de puerto aplicada a los camiones**: en 30.000 kg, hasta
  1.350 kg de pérdida aceptada en silencio por mirar la norma equivocada.

Los tres estaban en código escrito el mismo día, y ninguno se habría visto
mirando la pantalla.

---

## 4 · Dónde está todo

- **Las preguntas abiertas** — `docs/PREGUNTAS_ABIERTAS.md`. Son 68, cada una
  con su valor por omisión funcionando, así que ninguna detiene el sistema:
  solo hacen que decida él lo que debería decidir usted.
- **Los errores de los que se aprendió** — `docs/CEGUERA_DE_LAS_DETECTORAS.md`,
  veintisiete lecciones sobre pruebas que estaban verdes y no medían nada.
- **La cola de trabajo** — `docs/COLA_DE_TRABAJO.md`.
- **El servidor** — `glv-connect/despliegue/`: la unidad de arranque, el proxy
  y el instalador, probados.
