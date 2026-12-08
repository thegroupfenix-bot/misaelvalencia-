# Nómina y costo de personal · Colombia, Brasil y Estados Unidos

**GOS-102 · 2026-12-08**

> «Construye módulo de nómina con normas vigentes colombianas y el lado Brasil y
> de Estados Unidos. Dale vida, utiliza valores vigentes en cada zona para el
> salario base, desde ahí permite fijar valores, agregar salario a cada cargo y
> éste liquidar sobre esa base parafiscales y otros. Así podemos definir qué nos
> cuesta un empleado al mes, como los costos en la empresa y por operación.»
>
> — el dueño

---

## 1 · Lo que este módulo NO es, dicho primero

**No liquida una nómina.** No calcula el pago de un trabajador concreto con sus
horas extras, sus incapacidades, sus préstamos y su retención en la fuente. Eso
es un programa de nómina y necesita datos que GOS no tiene: contratos,
novedades, embargos, fechas de ingreso y retiro.

Lo que hace es responder la pregunta que usted hizo: **qué cuesta un cargo**.
Esa pregunta se contesta con el salario y las tarifas de ley, y las dos cosas sí
existen acá.

Lo digo primero porque un número que se llame «nómina» y no sirva para pagar la
nómina engaña a quien lo lea. Si lo que hace falta es pagar, eso es otro módulo
y hay que hablarlo.

---

## 2 · La decisión de fondo: las tarifas son DATOS, no constantes

Un salario mínimo, un porcentaje de parafiscales o un tope de seguridad social
cambian todos los años, y no cambian a la vez en los tres países. Escribirlos
como constantes en el código tiene dos consecuencias, y la segunda es la grave:

- en enero habría que **desplegar código** para liquidar enero, y mientras no se
  despliegue el sistema liquidaría con el valor del año pasado sin decir nada;
- y una nómina liquidada en marzo con la tarifa de marzo tiene que **seguir
  diciendo lo mismo dentro de tres años**. Con constantes, recalcular un mes
  viejo da otro número, y entonces la nómina de marzo no se puede defender ante
  nadie.

Por eso cada tarifa es **una fila con su vigencia y su fuente**. Liquidar es
preguntar «¿qué tarifa regía ese día?». Hay prueba de que subir el salario
mínimo desde 2027 **no cambia** lo que diciembre de 2026 dice que costó.

Y la fuente es obligatoria: un porcentaje sin fuente es un número que nadie
puede verificar y que nadie se atreve a corregir.

---

## 3 · Los valores que cargué, con su norma

Los busqué el **2026-12-08**. No son una verdad eterna: son el mejor dato que
encontré, con la fecha en que lo encontré, y la pantalla deja corregirlos sin
tocar código. Donde las fuentes se contradicen, lo digo en la fila.

### Colombia

| Concepto | Valor | Norma |
|---|---|---|
| Salario mínimo | $1.750.905 | Decreto 1469 del 29-dic-2025 |
| Auxilio de transporte | $249.095 | Decreto 1470 del 29-dic-2025 |
| Salud — empleador | 8,5 % | Ley 100/1993 art. 204, mod. Ley 1122/2007 |
| Pensión — empleador | 12 % | Ley 100/1993 art. 20 |
| ARL | 0,522 % a 6,96 % según clase I–V | Decreto 1772/1994 art. 13 |
| Caja de compensación | 4 % | Ley 21/1982 |
| SENA | 2 % | Ley 21/1982 |
| ICBF | 3 % | Ley 89/1988 |
| Cesantías | 8,33 % | CST art. 249 |
| Intereses de cesantías | 1 % | Ley 52/1975 |
| Prima | 8,33 % | CST art. 306 |
| Vacaciones | 4,17 % | CST art. 186 |
| Jornada | 42 h/semana desde 15-jul-2026 | Ley 2101/2021 |

**Sobre el salario mínimo hay un detalle jurídico** que no me callo: se reportó
la suspensión del Decreto 1469 y un Decreto 159 del 19-feb-2026 que fijó
transitoriamente **el mismo valor**. La cifra no cambió en ninguna versión, así
que el cálculo es el mismo; el estado jurídico conviene verificarlo en el Diario
Oficial antes de una auditoría.

**La asimetría que más se equivoca al calcular a mano:** el auxilio de
transporte **no** es base de salud ni de pensión, y **sí** es base de cesantías,
intereses y prima. Las vacaciones van sobre el salario sin auxilio. Eso tiene
prueba propia, porque las dos equivocaciones posibles son del mismo tamaño y en
direcciones opuestas: un total correcto por casualidad es posible.

### Brasil

| Concepto | Valor | Norma |
|---|---|---|
| Salário mínimo | R$ 1.621,00 | vigente desde 1-ene-2026 |
| INSS patronal | 20 % | Lei 8.212/1991 art. 22, I |
| RAT | 1 % a 3 % × FAP | Lei 8.212/1991 art. 22, II |
| Terceros (Sistema S) | ~5,8 % | tabla del FPAS |
| FGTS | 8 % | Lei 8.036/1990 art. 15 |
| 13º salário | 8,33 % | Lei 4.090/1962 |
| Férias | 8,33 % | CLT art. 129 |
| Terço de férias | 2,78 % | CF art. 7, XVII |

**Dentro del Simples Nacional** el INSS patronal, el RAT y los terceros van
dentro del DAS y no se suman. El FGTS se paga en los dos regímenes.

### Estados Unidos

| Concepto | Valor | Norma |
|---|---|---|
| Social Security — employer | 6,2 % hasta US$ 184.500 al año | FICA, base SSA 2026 |
| Medicare — employer | 1,45 % sin tope | FICA |
| FUTA | 0,6 % sobre los primeros US$ 7.000 | 6 % con crédito de 5,4 % |
| Reemployment tax Florida | 2,7 % (empleador nuevo) sobre US$ 7.000 | Florida DOR |
| Minimum wage Florida | US$ 15,00/hora desde 30-sep-2026 | enmienda de 2020 |

**Acá aparece algo que no existe en los otros dos países: topes anuales.** El
costo mensual de un empleado estadounidense **no es constante**: es más alto en
enero que en noviembre. Con US$ 184.000 ya pagados en el año, la seguridad
social de ese mes se cobra solo sobre los US$ 500 que faltan para el tope, y
FUTA y el desempleo estatal ya no se pagan. El cálculo recibe el acumulado del
año; si no se lo dan, **supone cero y lo advierte**, porque un mes de enero
multiplicado por doce es un presupuesto inflado.

---

## 4 · Lo que cuesta un empleado, con cifras reales

Con un salario de **2.000.000** en Colombia, empresa exonerada, ARL clase V:

| | |
|---|---|
| Salario | 2.000.000 |
| Auxilio de transporte | 249.095 |
| Pensión 12 % | 240.000 |
| Caja 4 % | 80.000 |
| ARL clase V 6,96 % | 139.200 |
| Cesantías 8,33 % | 187.349,61 |
| Intereses 1 % | 22.490,95 |
| Prima 8,33 % | 187.349,61 |
| Vacaciones 4,17 % | 83.400 |
| **Total** | **3.188.885,17** |
| **Factor** | **1,5944** |

Sin la exoneración del 114-1 serían **270.000 más**. En Brasil, 5.000 reales
fuera del Simples cuestan **7.812** (factor 1,5624) y dentro del Simples
**6.372**. En Miami, 6.000 dólares cuestan **6.657** el primer mes del año y
**6.118** pasado el tope.

---

## 5 · «Y por operación» — la parte donde no inventé nada

Para repartir el costo de un empleado entre operaciones hace falta saber cuánto
de su mes dedicó a cada una, y **eso nadie lo está registrando**. Había dos
caminos:

1. **Repartir por una regla** —a partes iguales entre las operaciones abiertas,
   o por toneladas, o por valor facturado—. Da un número para todas las
   operaciones sin pedirle nada a nadie, y es un número **inventado**: el costo
   de la operación que necesitó tres días de un jefe de patio no se parece al de
   la que necesitó tres semanas.
2. **Registrar la dedicación**: alguien dice cuántas horas dedicó cada cargo a
   cada operación, y el costo sale de ahí.

Va el 2. Un costo inventado se mete en el margen, el margen se le reporta a
usted, y nadie sabe que la cifra salió de una regla de reparto.

Lo que el sistema sí hace es decir **cuánto del costo del mes quedó sin
asignar**: si la nómina cuesta cien y las operaciones tienen asignado treinta,
hay setenta que alguien tiene que explicar —personal de estructura, o dedicación
que nadie registró— y el sistema no adivina cuál de las dos.

La dedicación se registra en **horas** y el porcentaje se deriva: quien la
registra sabe cuántas horas trabajó, no qué fracción de un mes son.

---

## 6 · Lo que bloquea el total hoy

**Ningún usuario tiene cargo del catálogo asignado.** Seis de ocho tienen el
cargo escrito como texto libre, que no apunta a ningún cargo costeable. El
total de la nómina sale en **cero**, y un cero no parece un error: parece un
hecho.

El sistema lo dice en voz alta —marca el total como «piso, no nómina» y cuenta
cuánta gente quedó fuera— pero no lo arreglé adivinando: emparejar «Jefe de
Operación» con `JEFE_OPERACION_TIERRA` por parecido de texto es como se le
asigna el salario de un cargo a la persona equivocada.

Es media hora en la pantalla de usuarios, y después el total es de verdad.

---

## 7 · Las cinco decisiones que quedan en sus manos

Están en `docs/PREGUNTAS_ABIERTAS.md`, números 28 a 33. Las cinco tienen hoy un
valor por omisión **visible y editable**, elegido con un criterio explícito:
donde no sabía, tomé el que **no subestima el costo**, porque equivocarse hacia
arriba avisa de un costo que no existe y equivocarse hacia abajo esconde uno que
sí.

La más importante es la **clase de riesgo de ARL por cargo**: es la única que el
sistema no puede rellenar con un valor razonable, va de 0,522 % a 6,96 % del
salario, y un cargo sin ella sale con el costo incompleto y lo dice.
