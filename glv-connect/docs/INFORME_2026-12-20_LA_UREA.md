# Informe · hacia la urea · al 20 de diciembre de 2026

**Este es el documento al día.** El de ayer
(`INFORME_2026-12-18_CORRIDA_AUTONOMA.md`) sigue valiendo para entender cómo se
llegó hasta acá, pero donde los dos digan cosas distintas, manda éste.

Todo lo de estos dos días salió de una frase suya:

> «Todo va por acá, por GOS. Todo es todo. Inauguraremos este sistema con esa
> importación de urea, así que debemos tener funcional el sistema.»

---

## 0 · LA RESPUESTA A SU PREGUNTA DE FONDO: ¿sirve GOS para la urea?

**Sí, y está probado.** Lo medí de punta a punta sobre los servicios reales en
vez de deducirlo.

Abrí una importación de 30.000 toneladas y recorrí las **ocho etapas**: KYC →
cotización → contrato → compra → logística → entrega → costos → cierre. Son
**22 evidencias obligatorias**, con lo propio de una importación —conocimiento
de embarque, declaración de importación, levante aduanero, tiquetes de báscula,
costeo de desembarque, liquidación del operador portuario—. Cerró.

En el camino el sistema hizo tres cosas bien sin que yo se las pidiera:

- emitió el código `GLV-IMP-2026-00001`, con la serie propia de su empresa;
- **detectó el duplicado** cuando abrí una segunda operación igual el mismo día;
- **se negó a dejarme cerrarla**: «quien abre la operación no la cierra: el
  margen necesita revisión independiente». Tuve que cerrarla con otra persona.

Y ya estaba cubierto por el banco de pruebas: `func-operacion-completa.test.js`
hace exactamente esta operación —`operationKind: "IMPORTACION"`,
`businessLine: "FERTILIZANTES"`—, con factura electrónica y liquidación
portuaria. **33 pruebas, 0 fallas.**

### Lo que falta no es código: es dato suyo

Medido en la base: **0 proveedores, 0 bodegas, ningún usuario con cargo
asignado.** Los 13 usuarios activos **nunca han entrado** y cinco son artefactos
de mis propias pruebas.

Cada pieza de la cadena de la urea tiene pantalla donde cargarla: proveedor,
artículo de inventario, bodega, solicitud, orden de compra, costeo de
importación, acta de recibo y kardex. Lo que falta es que usted las llene.

### Cuatro cosas que dije hoy y luego desmentí yo mismo

Las dejo escritas porque usted decide con lo que yo le reporto:

1. «GOS no puede registrar una importación» — **falso**: el esqueleto admite
   `IMPORTACION` como primer tipo y tiene pantalla. La tabla `operations` es la
   huérfana, no el sistema.
2. «Un agente puede cerrar operaciones» — **falso**: la ruta exige el permiso
   APROBAR, que solo tiene SUPER_ADMIN. Mi sondeo llamó al servicio directo y se
   saltó esa puerta.
3. «Nada prueba el flujo» — **falso**: ya estaba probado, como arriba.
4. «Las bodegas no tienen pantalla» — **falso**, y este es el peor: lo concluí
   buscando `"/warehouses` cuando el código dice `"/procurement/warehouses"`.
   Construí 280 líneas sobre esa conclusión antes de verificarla leyendo.

El patrón es uno solo: **medí mal y reporté rápido.** Lo que quedó construido
sirve, pero la medición que lo justificó estaba equivocada en los cuatro casos.

---

## 0a · EL BARRIDO DE EXTREMOS SIN PANTALLA, y lo que enseñó

Se barrieron las **774 rutas** del backend contra todo el frontend: 395 de
escritura y 379 de lectura.

**De escritura: 5 sin pantalla**, y las cinco de cara al exterior (dos formularios
de postulación y los tres pasos del alta propia con código al correo).

**De lectura: 11 candidatas, y al verificarlas una por una quedaron 5.** Las
otras seis eran error de medición mío:

  · `compras.csv` y `ventas.csv` SÍ tienen pantalla. `ExtractoContable.jsx`
    las descarga, pero arma la ruta con plantilla —`${cual}.csv`—, así que un
    barrido por texto literal no la ve. **Se las reporté al dueño como
    huérfanas y era falso.**
  · `clients/catalog/countries` tiene TRES consumidores: `Ganaderia.jsx` tiene
    su pantalla para cargar países. También se la reporté como huérfana.

**Las cinco reales:** `livestock/route-requirements`,
`operation-terms/:code/condiciones-de-anticipo`,
`procurement/tolerancias-merma` (mía, y ya sin uso: su dato llega por
`/receptions/lugares`), y cuatro de diagnóstico de medios más
`auth/migration-status`, que no son para la interfaz.

### De las cinco, una se decidió NO construir

`condiciones-de-anticipo` resuelve cuál de los dos porcentajes de anticipo
aplica según haya o no conocimiento de embarque. Pero la pantalla de condiciones
comerciales **ya muestra los dos** (`advance_pct` y `advance_pct_with_bl`) como
campos editables. Una tarjeta que vuelva a mostrar lo que ya está en el
formulario es la redundancia que el dueño prohibió, así que no se hizo.

### La lección de método, que es lo que vale del barrido

**Un barrido por texto literal mide texto, no cobertura.** Una ruta armada con
plantilla sale como huérfana aunque tenga tres consumidores, y una capacidad
buscada por el nombre que uno supone sale como inexistente aunque exista.

Nueve veces en esta jornada se dio por ausente algo que existía. Las nueve se
encontraron midiendo antes de tocar, y una de ellas habría «corregido» siete
pantallas sanas. El orden —medir, después tocar— es lo único que las separó de
ser daño en vez de ruido.

---

## 0b · Lo cerrado el 20 de diciembre

### La bodega se crea con su moneda (GOS-510, `6f8c3fc`)

Crear una bodega ya se podía. Lo que el formulario **no pedía era la moneda**, y
la moneda de la bodega es la que valora su inventario y la que heredan sus
movimientos. Toda bodega creada desde la aplicación nacía con moneda nula:
**recibe 30.000 toneladas y las valora en nada.**

Y había dos rutas construidas, probadas y sin pantalla: declarar la moneda
después, y las ubicaciones dentro de la bodega —patios, silos, bahías—.

El panel **reemplaza** al formulario viejo; no se suma al lado. Dos formularios
sería ofrecer la forma correcta y la incorrecta a la vez.

### El acta ya no puede decir que cuadró sin haber revisado (GOS-511, `bf051c7`)

Este es el hallazgo serio del día, y está en la ruta de la urea.

Sin cantidad declarada en el despacho y sin remisión **no hay base de
comparación**. El acta reportaba `hay_diferencia: false` —idéntico a un acta
donde el peso cuadró al gramo—. **La ausencia de control se leía como control
aprobado.** Y el aviso afirmaba que «se comparó contra lo PLANEADO» cuando no
había plan.

La pantalla tenía la versión visible del mismo defecto: hacía
`Number(d.planned_kg)`, y **`Number(null)` no es NaN: es cero**. Así que restaba
contra cero y mostraba **«sobran 30000000 kg»** en un despacho de 30.000
toneladas sin cantidad declarada —en el número que decide el reclamo, justo
encima del botón de enviar el acta—.

Ahora el acta dice **«sin comparar»** y explica que la tolerancia de merma no se
puede invocar sin base. **No bloquea**: si ese despacho puede existir es decisión
suya, y es la **P76**.

### Una pregunta suya que cerré midiendo en vez de preguntando

El redondeo. La cola tenía abierto si va por línea o al final. **No había nada
que decidir**: la factura electrónica ya redondea por línea (`einvoicing.js:453`
usa `M.lineTotal`, y el subtotal suma líneas ya redondeadas) y los informes
redondean al final. Cada uno hace lo que debía. La pregunta quedó escrita antes
de que el comportamiento se diferenciara y nadie la cerró después.

### Lo que encontré y NO abrí

- **Una vista suma dinero en SQL** (`v_trade_by_country_product`), invisible
  para el detector porque el `SUM` vive dentro de un `CREATE VIEW`. Nadie la
  lee, así que está latente. Retirarla cambia el esquema, y eso se lo pregunté.
- **Tres rutas de alta propia** (`registration/request-code`, `resend-code`,
  `verify-code`) sin pantalla. No está en la ruta de la urea.
- De las **395 rutas de escritura**, esas tres son las únicas sin pantalla.

### Otra sesión trabajó en la misma rama

Entraron dos commits que no son míos —bodegas responsivas a 320/390 px y una
contraprueba que mide el ancho útil de los campos—. Los mezclé sin forzar nada y
sin conflicto. Lo anoto porque hay otra mano en esa rama.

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
