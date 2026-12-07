# GOS — Estado, entorno y traspaso

**Última actualización:** 2026-12-06 (núcleo de gestión incluido)
**Sistema:** GLV Global Operating System (GOS)
**Repositorio:** `thegroupfenix-bot/misaelvalencia-` · rama `main`

Este documento es el punto de entrada para cualquier persona o asistente que
retome el trabajo. Describe dónde corre el sistema, qué está terminado y
verificado, y qué falta.

---

## 1. Entorno

### Producción

| Qué | Dónde |
|---|---|
| Aplicación GOS | `misaelvalencia-production.up.railway.app` |
| Hospedaje | Railway — proyecto **GLV GOS**, servicio **gos-api** |
| Construcción | Docker, `Dockerfile` en la raíz; `railway.toml` apunta a él |
| Base de datos | SQLite en volumen Railway montado en `/data` |
| Verificación de salud | `GET /health` |
| Sitio público | `glvservicesexp.com` en Hostinger, despliegue automático desde `main` |

El despliegue en Railway es automático al hacer push a `main`. La construcción
toma entre 2 y 4 minutos.

### Estructura del repositorio

```
glv-connect/
  backend/
    server.js              Punto de entrada; monta todos los routers
    db/
      database.js          Esquema central y semillas
      schema/              Esquemas por módulo (portOperations, clientReports)
    routes/                Un archivo por módulo
    services/              Lógica de negocio separada de las rutas
    tests/                 Pruebas con node:test
  frontend/
    src/
      App.jsx              Enrutamiento y menú lateral
      api.js               Cliente HTTP
      theme.css            Variables de color, modo claro y oscuro
      components/
        ui/Kit.jsx         Piezas visuales compartidas
        ui/printDoc.js     Generador de comprobantes imprimibles
```

### Cómo levantarlo localmente

```bash
cd glv-connect/backend && npm install
cd ../frontend && npm install

# Construir el frontend apuntando al mismo origen
VITE_API_URL="" npm run build

# Servirlo desde el backend
cd ../backend && rm -rf public && cp -r ../frontend/dist public
PORT=8099 NODE_ENV=development JWT_SECRET=una_clave node server.js
```

**Importante:** sin `VITE_API_URL=""` el frontend apunta al host de producción
por compatibilidad histórica (`src/apiBase.js`). Es la causa de que una prueba
local falle silenciosamente.

### Pruebas

```bash
cd glv-connect/backend && npm test                    # suite completa
node --test tests/port-operations.test.js             # un archivo
```

La suite global es **inestable**: entre corridas varía de 229 a 299 pruebas y
de 5 a 10 fallas. Los archivos que fallan son siempre los mismos y las fallas
son anteriores a este trabajo. Los módulos nuevos sí son deterministas.

Para pruebas de navegador, Playwright está en `/opt/node-tools/node_modules/`
y se importa así:

```js
import pw from "/opt/node-tools/node_modules/playwright/index.js";
const { chromium } = pw;
```

---

## 2. Terminado, desplegado y funcionando

Todo lo de esta sección está en `main`, desplegado en Railway y verificado en
navegador real.

### Arquitectura de accesos y seguridad

**Commits:** `feat(access): sistema de módulos, cargos y accesos granulares`,
`feat(security): eje de acciones, segregación de funciones y auditoría`

- 26 módulos en catálogo, 14 cargos base, 123 permisos módulo × acción
- 23 funciones reutilizables que agrupan permisos
- 12 riesgos de segregación de funciones, 5 críticos
- Motor preventivo que simula antes de asignar y bloquea los críticos
- Toda asignación lleva vigencia; las excepciones exigen motivo y vencimiento
- Auditoría de cambios de permisos con motivo y conflicto asociado
- Dimensiones organizacionales: líneas de negocio, puertos, sedes

**Compatibilidad:** sin funciones configuradas, los permisos se derivan del
nivel del rol igual que antes. Nada cambió para nadie hasta que se configure.

**Archivos:** `services/moduleAccess.js`, `services/permissionAccess.js`,
`services/sodEngine.js`, `routes/access.js`,
`components/AccessControlPanel.jsx`, `components/SecurityPanel.jsx`

### Operación Portuaria

**Commit:** `feat(port-ops): operación portuaria — comprobantes, báscula y ciclo del camión`

- Maestros: transportadoras, vehículos, conductores, básculas con control de
  verificación metrológica, equipos, ubicaciones con régimen aduanero
- Ciclo del camión: 14 estados con hora en cada paso y evento inmutable
- Tiquete de báscula con tara y destara; el neto es bruto menos tara en ambos
  sentidos
- Comprobantes con consecutivo por tipo, sede y año
- Saldos de bodega calculados desde movimientos

**Controles:** quien crea una orden de cargue no la autoriza; el camión no
entra con orden sin autorizar; la planilla exige tiquete cerrado; el pase sale
solo con documentos listos; el horómetro no retrocede.

**Pruebas:** 119 de backend (67 lógica + 52 API), 12 de navegador

**Archivos:** `db/schema/portOperations.js`, `services/portOperations.js`,
`routes/portOps.js`, `components/PortOpsPanel.jsx`

### Reportes al Cliente

**Commit:** `feat(client-reports): reportes al cliente por tipo de carga y operación`

- Tres tipos de carga: suelta, contenedores, barco completo
- Cuatro tipos de operación: venta, exportación, importación, armador
- 15 reportes en catálogo, cada uno declara a qué combinación aplica
- Expediente de operación con documentos, fotos y videos
- Cada pieza se marca visible para el cliente o interna
- La entrega rechaza documentos marcados como internos
- Merma calculada por etapa

**Pruebas:** 50 de backend, 17 de navegador

**Archivos:** `db/schema/clientReports.js`, `services/clientReports.js`,
`routes/clientReports.js`, `components/ClientReportsPanel.jsx`

### Núcleo común de sistema de gestión

**Commit:** `feat(management): núcleo común para SG-SST, ISO 9001 y BASC`

Una sola implementación de lo que las tres normas piden igual, con una
columna que dice a qué normas aplica cada registro.

- 12 procesos de la organización sembrados
- 38 requisitos: 14 de SG-SST, 11 de ISO 9001, 13 de BASC
- 12 indicadores, incluidos los seis obligatorios de SG-SST con sus fórmulas
- Documentos con versiones; solo una queda vigente a la vez
- Auditoría integrada: un recorrido califica las tres normas
- Hallazgos con causa raíz, acción correctiva y verificación de eficacia

**Controles:** quien prepara un documento no lo aprueba; quien levanta un
hallazgo no verifica su cierre; un hallazgo no se cierra sin causa raíz,
acción y verificación; el indicador guarda numerador y denominador para
que la auditoría pueda rehacer el cálculo.

**Pruebas:** 48

**Archivos:** `db/schema/managementCore.js`, `services/managementCore.js`

### Seguridad y Salud en el Trabajo

**Commit:** `feat(sst): seguridad y salud en el trabajo con formatos firmables`

Se apoya en el núcleo de gestión y agrega lo exclusivo de la norma colombiana.

- Matriz de peligros bajo GTC 45 con cálculo automático del nivel de riesgo
- 10 peligros de operación portuaria sembrados
- Permisos de trabajo de alto riesgo: alturas, espacio confinado, trabajo en
  caliente y energía peligrosa
- Inspecciones, entrega de elementos de protección, accidentes con
  investigación, exámenes médicos
- Plan anual con ciclo de mejora y autoevaluación de estándares mínimos
- Firma electrónica reutilizable, también para formatos de BASC

**Controles de vida verificados:**

- Un espacio confinado no se autoriza sin medir el oxígeno
- Oxígeno fuera de 19,5 % a 23,5 % bloquea el permiso
- Límite de explosividad desde 10 % bloquea el permiso
- Espacio confinado y alturas exigen plan de rescate
- Trabajo en caliente exige vigilante contra incendio
- Emitir un permiso exige nivel de aprobación, no es registro administrativo

**Controles de cumplimiento:**

- Una actividad del plan sin evidencia no cuenta para el avance
- La autoevaluación en 85 o menos marca plan de mejoramiento obligatorio
- Los indicadores guardan numerador y denominador
- **El diagnóstico médico se rechaza:** es dato sensible bajo la Ley 1581 y
  queda en custodia del médico. La tabla ni siquiera tiene esa columna.

**Pruebas:** 120

**Archivos:** `db/schema/occupationalSafety.js`,
`services/occupationalSafety.js`, `routes/sst.js`

### Agronegocios

**Commit:** `feat(agro): agronegocios con catálogo de fertilizantes y costeo CIF/FOB`

- 27 fertilizantes con grado, densidad, subpartida y uso típico
- 4 presentaciones con su merma de proceso y tara
- 8 unidades de medida con su equivalencia en kilos
- Especificaciones de calidad con tolerancias editables
- Motor de costeo de importación con desglose línea por línea

**Reglas del costeo:**

- El incoterm determina qué falta sumar al precio cotizado. En CIF no se
  suma seguro porque ya está incluido; sumarlo lo contaría dos veces.
- La base del IVA es valor en aduana más arancel, nunca la factura.
- La merma se reparte sobre la tonelada vendible: perder 1 % reparte el
  costo entre el 99 % restante.
- Un producto excluido de IVA advierte que el IVA de los servicios deja de
  ser descontable y entra como costo.
- El bulto guarda su equivalencia explícita: 50 kg en fertilizantes pero
  62,5 kg en la definición agropecuaria del DANE.

**Pruebas:** 52

**Archivos:** `db/schema/agribusiness.js`, `services/agribusiness.js`

### Tarifario Portuario

**Commit:** `feat(tariffs): tarifario portuario con escalones por década`

Modela las dos formas de cobro de los puertos y operadores colombianos:
tarifa plana por tonelada y tarifa escalonada por período.

Las dos tarifas de las cotizaciones recibidas vienen cargadas:

- **Puerto de Barranquilla** — descargue directo 8,20 y a bodega 10,20
  dólares por tonelada; almacenaje por décadas sobre el valor en aduana al
  0,88 %, 0,99 %, 1,20 % y 1,80 %, con quince días libres
- **Delta Logística** — nueve servicios en pesos por tonelada y cuatro de
  zona franca por evento

**Corrección de modelo:** un puerto tiene varios muelles y cada sociedad
portuaria opera el suyo con oferta propia. El primer diseño trataba el puerto
como un solo operador, lo cual es falso.

Terminales de Barranquilla sembrados con lo que cada uno presta:

| Terminal | Presta | Hay que contratar aparte |
|---|---|---|
| Monómeros | Solo descargue | Almacenaje, ensacado, transporte interno, báscula |
| Sociedad Portuaria Regional | Descargue, almacenaje, porteo, cargue | Ensacado, transporte interno |
| Río Grande y BITCO | Descargue y almacenaje | Ensacado, transporte interno |
| Zona Franca | Cadena completa | Nada |

El sistema avisa qué servicios quedan sin cubrir al elegir muelle, y compara
terminales para una misma operación.

**Reglas del escalonamiento:**

- Los días libres no se cobran pero sí cuentan para ubicar la década: con
  quince libres, el día 16 cae en la primera década y no reinicia el conteo
- Una década iniciada se cobra completa. Quien saca el día 26 paga la
  segunda década entera
- La cuarta década es abierta: no se agregan más escalones después
- Toda liquidación guarda copia de la tarifa usada, así renegociar no
  cambia los números ya facturados

**Controles:** quien carga una tarifa no la pone en vigencia; quien liquida
no aprueba su propia liquidación; una tarifa vencida no liquida una
operación posterior a su vigencia; una tarifa vigente no se modifica.

**Pruebas:** 125, incluido un recorrido día por día de los primeros sesenta
días verificando el escalón correcto, y la cobertura de servicios por terminal.

**Archivos:** `db/schema/portTariffs.js`, `services/portTariffs.js`,
`routes/tariffs.js`

### Facturación Electrónica

**Commit:** `feat(einvoicing): facturación por proveedor tecnológico`

GLV no se licencia ante la DIAN: integra un proveedor autorizado por API.
Pero el ERP sigue siendo la fuente de verdad.

**Tres reglas que evitan sanción:**

1. **El consecutivo lo asigna el ERP**, dentro de una transacción. Si lo
   asignan el ERP y el proveedor a la vez, se duplica o se salta, y un hueco
   en la numeración es sancionable.
2. **Una factura rechazada consume su consecutivo.** Hay que corregir y
   emitir una nueva, nunca reusar el número rechazado.
3. **No existe anular.** Se corrige con nota crédito que referencia el
   documento original. Por eso no hay estado de anulación en el módulo.

**Conservación:** el XML firmado se guarda en el ERP con su resumen
criptográfico. La obligación de conservarlo cinco años es del facturador,
no del proveedor tecnológico.

**Alertas:** al 80 % de consumo del rango y a 30 días del vencimiento de la
resolución.

**Conciliación:** detecta documentos que llevan más de quince minutos sin
llegar a estado final, para no asumir nada por tiempo de espera agotado.

**Proveedores preconfigurados:** Alegra y Siigo con API REST, The Factory
HKA con SOAP, Carvajal con protocolo propietario. Ninguno queda activo:
se elige al configurar.

**Pruebas:** 89

**Archivos:** `db/schema/einvoicing.js`, `services/einvoicing.js`

### Torre de Control

**Commit:** `feat(control-tower): transporte en ruta con RNDC y anticipos`

Sigue cada despacho desde que se asigna el vehículo hasta el cumplido ante
el Registro Nacional de Despachos de Carga. Veintidós estados, con eventos
que reportan GLV, la transportadora, el conductor, el equipo de rastreo o
el propio registro.

**Tres reglas legales que el módulo hace cumplir:**

1. **Decreto 1017 de 2025** — el registro no expide manifiesto si el flete
   está por debajo del mínimo oficial; el cargue y el descargue tienen
   límite de ocho horas y el exceso queda medido.
2. **Orden de cumplidos** — primero la remesa, después el manifiesto. Y el
   manifiesto exige la factura electrónica del flete ya reportada.
3. **Artículo 1028 del Código de Comercio** — un faltante notorio se
   protesta en el acto de la entrega; los demás, dentro de tres días.
   Vencido el plazo se pierde el reclamo, así que el sistema lo calcula
   solo y advierte.

**Controles bloqueantes:** sin estudio de seguridad aprobado el vehículo no
carga; sin peso neto no se emiten documentos; el neto sale de tara y
destara y se compara contra lo planeado.

**Novedades de entrega:** solo se reclama el exceso sobre la tolerancia de
merma pactada, no el faltante completo.

**Anticipos:** consolidado por transportadora con antigüedad de lo no
legalizado a treinta y sesenta días.

**Cola del registro nacional:** el mensaje se persiste antes de enviarse y
se reintenta. Un error de red se reintenta solo; uno de validación va a
bandeja de corrección manual.

**Conectores:** por transportadora, con modo degradado para las que no
tienen API.

**Pruebas:** 91

**Archivos:** `db/schema/controlTower.js`, `services/controlTower.js`

### Soportes documentales

**Commit:** `feat(doc-support): comprobantes con original y copias`

Cada momento de la operación deja un soporte en PDF imprimible, con su
original y las copias que correspondan, todas en el mismo archivo y cada
una marcada con su destinatario.

Catorce plantillas definidas, una por tipo de soporte. El tiquete de
báscula, por ejemplo, lleva cuatro ejemplares: original al cliente, copia
al conductor, a portería y a archivo. Si alguien reclama, la marca dice
quién tenía cada papel.

**Qué pasa al emitir:**

1. Se genera el PDF con todos los ejemplares
2. Queda la guía en el sistema con resumen criptográfico del contenido
3. Se reporta a las áreas que deben enterarse, que acusan recibo

**Controles:**

- Una reimpresión exige motivo. Un tiquete reimpreso después de una
  disputa necesita explicación, y el sistema marca los que se reimprimen
  más de tres veces.
- Un soporte no se borra: se anula con motivo y queda visible.
- Los soportes de seguridad y salud declaran conservación de veinte años.
- Cada soporte firmable declara quién debe firmarlo.

**Pruebas:** 54 de backend y verificación en navegador de los cuatro
ejemplares en un solo documento.

**Archivos:** `db/schema/documentSupport.js`, `services/documentSupport.js`,
`frontend/src/components/ui/printDoc.js`

### Centro de Operación — ARIADNA

**Commit:** `feat(spine): columna vertebral que une los módulos`

Responde a lo que el plan maestro exige: unir comercial, compras,
inventario, logística, aduana, entrega y cierre bajo un identificador
común, y no permitir avanzar cuando falte una aprobación o evidencia
obligatoria.

Antes cada módulo era una isla. Un despacho no sabía de qué operación era,
y nadie podía responder qué falta para cerrar sin abrir ocho pantallas.

**Las ocho etapas de la cadena**, cada una con responsable y evidencia:

1. Cliente, verificación y evaluación comercial
2. Cotización, proforma y aprobación
3. Contrato, presupuesto y apertura
4. Compra, reserva de inventario y proveedores
5. Logística, documentos, transporte, aduana y evidencia
6. Entrega, factura y cuentas por cobrar
7. Costos, cuentas por pagar y conciliación
8. Expediente auditable y cierre

**Controles:**

- No se avanza de etapa sin la evidencia obligatoria. El sistema dice cuál
  falta por su nombre.
- La evidencia opcional no bloquea.
- El expediente no se cierra incompleto.
- Quien abre la operación no la cierra: el margen necesita revisión
  independiente.

Nueve tablas de módulos que eran islas ahora llevan `operation_id`:
despachos, órdenes de cargue, visitas de camión, lotes de animales,
tiquetes de báscula, liquidaciones, documentos electrónicos, movimientos
de bodega y operaciones de cliente.

**Pruebas:** 34

**Archivos:** `db/schema/operationSpine.js`, `services/operationSpine.js`

### Sistema de diseño

**Commit:** `feat(ui): sistema de diseño compartido y pantalla de Seguridad`

- `theme.css` con variables de color y modo oscuro automático
- `ui/Kit.jsx`: Card, Btn, Chip, Field, Table, Empty, Stat
- `ui/printDoc.js`: comprobantes imprimibles para firmar

### Correcciones de producción

- Tabla `quote_leads` renombrada a `cotizacion_leads` — resolvía un fallo de
  arranque en Railway
- Middleware `authenticate` agregado antes de `requireLevel` en
  `/cotizacion/leads` — causaba "Permisos insuficientes" al super usuario
- `QuoteLeadsPanel` extraía mal la respuesta de la API — causaba pantalla en
  blanco por `TypeError: r.map is not a function`
- `index.html` ahora se sirve sin caché — el navegador cargaba el paquete
  JavaScript viejo tras cada despliegue

---

## 3. Pendiente

23 módulos. El orden completo con dependencias y horas está en el documento
de ruta. Resumen de lo próximo:

| # | Módulo | Depende de |
|---|---|---|
| 1 | Control de Mermas | Tarifario (listo) |
| 2 | Contratos de Commodities | Agronegocios (listo) |
| 3 | Costeo de desembarque | Contratos, Tarifario, Mermas |

### Auditoría de seguridad

Ejecutada tras cada despliegue. Última verificación:

- 68 rutas nuevas, todas con autenticación y control de permiso por acción
- 34 módulos en catálogo, ninguno sin permisos definidos
- 34 funciones, ninguna sin permisos asignados
- 848 pruebas de módulos nuevos, todas deterministas
- Cero interpolación de cadenas en consultas SQL
- 18 riesgos de segregación de funciones vigilados, 7 críticos
- Dato sensible de salud rechazado por diseño

### Riesgos conocidos

1. **Suite de pruebas inestable.** Varía entre corridas. Mientras siga así no
   es red de seguridad confiable.
2. **Tablas referenciadas que no existen.** `supplier_applications` y
   `entity_events` se consultan en rutas pero nunca se crearon. Riesgo de
   error 500 si alguien entra a esas pantallas.
3. **Tablas creadas dentro de archivos de ruta** en procurement, customs y
   governance. Frágil: si el router no se carga, las tablas no existen.

### Decisiones pendientes del usuario

1. Grupo NIIF de GLV (1 o 2) — lo define el contador
2. Moneda base de la contabilidad
3. Si GLV es usuario de zona franca calificado y desde cuándo
4. Municipios donde opera, para las tarifas de industria y comercio
5. Clase de riesgo ARL real de la operación portuaria

---

## 4. Normativa investigada

Diez investigaciones completas. Lo verificado y lo que no:

| Dominio | Estado |
|---|---|
| Contabilidad y fiscal Colombia | Completo; sin verificar: umbrales NIIF, algoritmo CUFE |
| ERP portuario y comercio | Completo |
| Accesos en ERP maduros | Completo |
| Mapa sectorial de commodities | Completo |
| Recursos humanos Colombia | Completo; sin verificar: escalonamiento FSP, % aprendiz |
| Uso ejecutivo móvil | Parcial; fuentes de vendors bloqueadas por red |
| SG-SST e ISO 9001 | Completo; sin verificar: cómputo exacto de los 20 años |
| Terminología portuaria | Completo |
| Agronegocios y fertilizantes | Completo; sin verificar: límite de cadmio en Colombia |
| BASC | Completo; la norma es propiedad restringida, pedirla al capítulo |

**Nota de entorno:** varios dominios oficiales colombianos (DIAN, Función
Pública, normograma) no resuelven desde el entorno de desarrollo. Existe un
entorno Railway llamado `GOS normativa Colombia` creado para habilitarlos.

---

## 5. Convenciones del código

- Los módulos nuevos usan `requirePerm(modulo, ACCION)` del eje de acciones.
  Las rutas existentes siguen con `requireLevel(n)` y no se tocan.
- Todo comprobante lleva consecutivo y se anula con motivo, nunca se borra.
- La auditoría nunca bloquea una operación: va en `try/catch` silencioso.
- Los esquemas nuevos van en `db/schema/` y se requieren desde `database.js`.
- Un módulo nuevo se registra en la tabla `modules` con sus permisos; mientras
  no se asigne a un cargo, nadie lo ve.
- Comentarios solo donde el porqué no es obvio.

---

## 6. Precisión monetaria (nuevo: `backend/services/money.js`)

El plan maestro prohíbe el punto flotante en cálculos financieros. El módulo
`money.js` es la respuesta: el dinero es un entero de unidades menores más su
moneda, no un decimal.

### Por qué hacía falta

El ejemplo correcto de la falla es este, y conviene citarlo bien porque en un
informe anterior se citó uno equivocado:

```js
4.35 * 100              // 434.99999999999994
Math.floor(4.35 * 100)  // 434  <- se perdió un peso
1234.56 * 1000          // 1234560  <- este sí es exacto
```

Que algunos productos salgan exactos es precisamente lo que hace el problema
difícil de detectar probando a mano.

### Qué hace y qué no

- **Sí:** suma, resta, multiplicación por cantidad, porcentajes, reparto
  exacto por el método del resto mayor, conversión con tasa explícita,
  impuesto hacia adelante y hacia atrás, margen.
- **No:** cambiar cómo se guardan las columnas. Hoy las 80 columnas de dinero
  son `REAL` y guardan decimales. Cambiar su significado a unidades menores
  rompería los datos de producción, así que esa migración está anotada como
  tarea aparte en `docs/COLA_DE_TRABAJO.md`.

La conversión ocurre en la frontera: `fromDecimal` al leer de la base,
`toDecimal` al escribir, y en medio todo el cálculo es entero. La prueba
"la ida y vuelta por la columna REAL no pierde nada" fija esa garantía.

### Decisiones que conviene conocer antes de usarlo

1. **Las monedas no tienen todas dos decimales.** El dinar kuwaití, el
   bareiní, el omaní y el jordano tienen tres; el yen y el won, cero. Están
   registrados para que nadie asuma centavos. Son destinos MENA reales.
2. **El peso colombiano calcula con dos decimales y se muestra con cero.** Un
   precio por kilo necesita centavos; una factura no los lleva porque no
   circulan.
3. **Los porcentajes son puntos, no fracción.** `percent(base, 19)` es el IVA
   del 19 %, no del 1.900 %.
4. **No hay conversión implícita entre monedas.** Sumar USD y COP falla con
   `MONEDAS_DISTINTAS`, y el mensaje dice que hay que usar `convert()` con la
   tasa. Una liquidación en COP de una factura en USD se audita contra la TRM
   del día, no contra la de hoy.
5. **El separador decimal se resuelve por convención de moneda, no por
   conjetura.** `"1.500"` es mil quinientos en COP y uno con cinco en USD. Con
   los dos separadores presentes el último gana, que es inequívoco.
6. **El reparto nunca pierde ni inventa una unidad menor.** `allocate` reparte
   el piso y entrega los restos de a uno a los mayores: la suma del resultado
   es siempre el total. Es lo que hace cuadrar un flete repartido por peso
   entre líneas.
7. **Un importe sobre 2^53 unidades menores falla con `DESBORDE`** en lugar de
   devolver un número silenciosamente incorrecto.

### Dos defectos que el parser tenía y ya no

Se encontraron al escribir las pruebas, no en producción:

- `"1e5"` se leía como **15,00**. El parser borraba los caracteres
  desconocidos, así que la `e` desaparecía. Un precio de cien mil quedaba en
  quince. Ahora una letra en un importe falla con `FORMATO_INVALIDO`.
- `"1.2.3.4,5,6"` se leía como **1234,56**. Ahora los separadores tienen que
  agrupar de a tres o la lectura falla.

### Pruebas

`backend/tests/money.test.js`: 100 pruebas, sin base de datos. Incluye seis
pruebas de propiedad sobre mil casos aleatorios cada una (la suma no depende
del orden, todo reparto suma el total, base + impuesto = total, `a+b-b=a`).

---

## 7. GOS-21 · Exportación de carnes (HÉRCULES)

`backend/db/schema/meatExport.js` · `backend/services/meatExport.js` ·
`backend/tests/meat-export.test.js` (62 pruebas)

Alcance definido por el propietario de la operación: pollo congelado entero y
todos los cortes, cerdo entero y cortes, carne bovina en cortes congelado y
refrigerado, cordero en carcasa y cortes, con certificación halal, kosher o
registro GACC según el destino.

**64 productos cargados:** bovino 22, pollo 16, ovino 14, porcino 12.

### La distinción que ordena todo el módulo

Las tres certificaciones **no son la misma clase de requisito y no se cumplen
en el mismo momento.** Quien venga a trabajar sobre esto debería tenerlo claro
antes de tocar nada:

| Esquema | Clase | Se verifica contra | Cuándo |
|---|---|---|---|
| HALAL | Religiosa | El lote | Antes de embarcar |
| KOSHER | Religiosa | El lote | Antes de embarcar |
| GACC | Registro de planta | La planta | **Antes de cotizar** |
| CERT_SANITARIO | Sanitaria | El embarque | Antes de embarcar |

GACC no certifica el producto: registra la planta ante la aduana de China. Si
la planta no está registrada no hay embarque posible, por conforme que esté el
lote, y el registro tarda meses. Por eso se verifica en la cotización y no en
el despacho: `quotePrecheck()` bloquea por planta y deja lo del lote como
pendiente.

### Las reglas que bloquean

1. **No basta un halal: hace falta un halal que el destino acepte.** Arabia
   Saudita y Malasia no aceptan las mismas certificadoras.
2. **Que no haya constancia de aceptación se trata como rechazo, no como
   permiso.** No saber si Arabia acepta a una certificadora no es lo mismo que
   que la acepte. El sistema dice qué carta falta cargar.
3. **Halal y kosher son excluyentes sobre el mismo lote.** Son dos ritos de
   sacrificio distintos. Se impide al registrar el segundo certificado, no al
   embarcar, porque a esa altura alguien tendría que explicar cuál de los dos
   miente.
4. **Un refrigerado con más tránsito que vida útil se bloquea.** Bovino al
   vacío sostiene unos 90 días; con 120 días de tránsito va congelado.
5. **Quien carga la certificación no libera el embarque** (riesgo
   `SOD_CERTIFICA_Y_LIBERA`, nivel ALTO). Si es la misma persona, nadie
   verifica que el certificado sea auténtico.

### Lo que está cargado y lo que deliberadamente no

**Cargado:** los esquemas, las certificadoras que existen en los orígenes
sudamericanos (FAMBRAS, CDIAL, CIRA, CIU para halal; OU, OK, Star-K para
kosher), y los requisitos estructurales por destino —los dieciséis destinos de
mayoría musulmana exigen halal, China exige GACC, Israel exige kosher.

**Deliberadamente vacío:** `cert_body_acceptance`, o sea qué certificadora
acepta cada destino. Esa lista cambia a menudo y se carga desde las cartas de
aceptación reales. Sembrar una aceptación inventada haría pasar un embarque que
el destino rechazaría en puerto, que es precisamente el error que este módulo
existe para evitar. Una prueba verifica que la tabla esté vacía.

**Subpartidas:** las de seis dígitos del Sistema Armonizado están cargadas y
son estables, pero `hs_verified` está en 0 en los 64 productos porque el
arancel colombiano usa diez dígitos. El servicio advierte
`SUBPARTIDA_SIN_VERIFICAR`: sirve para cotizar, no para declarar.

### Catálogo de ganado en pie, corregido

Activos: `BOV_NOVILLO`, `BOV_VACA_LECHE`, `BOV_VACA_GENETICA`, `BOV_TERNERO`,
`BOV_CEBU`, `OVI_OVEJA`, `OVI_CORDERO`, `CAP_ENGORDE`.

Los caprinos quedan cargados y activos por decisión del propietario, para una
operación futura.

Desactivados, no borrados: `BOV_ENGORDE` y `BOV_CRIA` (los cubren NOVILLO y
VACA_GENETICA; dos códigos para el mismo animal lo clasifican de dos maneras),
`OVI_ENGORDE` y `OVI_CRIA` (ídem con CORDERO y OVEJA), `POR_ENGORDE` y
`EQU_CABALLO` (el cerdo se exporta como canal y cortes, no en pie; el equino
nunca estuvo en el negocio).

En `product_catalog` quedan inactivos `POULTRY_LIVE`, `BUFFALO` y `CAMEL`.

### Un defecto corregido de paso

La desactivación de las aves vivas se había hecho con un **UPDATE directo sobre
la base**, no en el código. Producción la conservaba porque Railway persiste el
volumen, pero **un despliegue en una base nueva volvía a habilitar aves
vivas.** Ahora va en `db/database.js` y una prueba lo verifica sobre una base
recién creada. Un dato de alcance pertenece al código, no a una base concreta.

### Alcance ampliado el 2026-12-07

El propietario resolvió el pendiente: **camello no, bufalino sí**, y además se
comercializa **carne de wagyu**.

**Bufalinos.** Son otra especie, no una variedad de bovino, y la distinción
importa donde a veces se pierde: **en vivo el búfalo lleva subpartida propia**
(0102.31 y 0102.39, frente a 0102.21 y 0102.29 del vacuno), **pero su carne va
con la de los bovinos** en el capítulo 2 del Sistema Armonizado. De ahí que
`BUF_LOMO_FINO` y `BOV_LOMO_FINO` compartan subpartida y sean productos
distintos. Se cargaron tres especies en pie (`BUF_NOVILLO`, `BUF_ADULTO`,
`BUF_HEMBRA`) y 17 productos cárnicos, menudencias incluidas, que son renglón
propio en MENA y Asia.

`BUFFALO` vuelve a estar activo en `product_catalog`. `CAMEL` queda inactivo.

**Wagyu.** No es una especie: es una **línea genética de bovino**, y sus cortes
son los mismos. Se modeló con tres columnas nuevas en `meat_products`:
`breed_line`, `marbling_scale` y `marbling_min`.

Lo que define el modelo es que **en el wagyu el grado de marmoleo es el
precio**: el mismo corte con dos grados de diferencia vale un múltiplo. De ahí
dos reglas que bloquean:

1. Un embarque o una cotización de wagyu **sin grado declarado se bloquea**
   (`MARMOLEO_SIN_DECLARAR`). Sin declararlo, el comprador lo define en destino,
   que es donde no conviene discutirlo.
2. Un grado **por debajo del mínimo de la línea se bloquea**
   (`MARMOLEO_INSUFICIENTE`). El lomo ancho wagyu garantiza BMS 5; un lote BMS 3
   no se puede vender como esa línea, aunque sea wagyu de verdad.

La escala se guarda junto al número porque **un número sin su escala no dice
nada**: la japonesa BMS va de 1 a 12 y la australiana de AUS-MEAT de 0 a 9 y
más, así que BMS 5 y AUS-MEAT 5 no son lo mismo. El grado real de cada lote se
guarda en `lot_certificates.marbling_scale` y `marbling_grade`.

Solo se catalogaron los ocho cortes que de verdad se comercian como wagyu.
Catalogar los veintitrés cortes bovinos en versión wagyu sería inventar
surtido: un muchacho redondo wagyu no es un renglón de exportación.

**El precio no exime de la certificación.** Un wagyu BMS 9 a Arabia sigue
exigiendo halal de una certificadora que Arabia acepte, igual que cualquier
bovino.

**89 productos cárnicos** en total: bovino 30 (22 comerciales + 8 wagyu),
bufalino 17, pollo 16, ovino 14, porcino 12.

### Pendiente de confirmar con el propietario

- Si el equino debe salir del catálogo del todo o quedar cargado como los
  caprinos.
- Los diez dígitos del arancel colombiano para los 89 productos.
- Las cartas de aceptación de certificadoras por destino.
- Si el wagyu se comercia también en escala AUS-MEAT además de BMS, y con qué
  grados mínimos por corte. Los cargados son una referencia de mercado, no una
  política comercial de GLV.

---

## 8. Hallazgo crítico: ocho módulos sin ruta HTTP

Auditoría del 2026-12-07, cruzando `services/` contra `routes/`:

| Servicio | Módulo | ¿Alcanzable desde la interfaz? |
|---|---|---|
| `agribusiness` | DEMÉTER · Agronegocios | **No** |
| `animalHealth` | PALES · Animales vivos | **No** |
| `controlTower` | ARGOS · Torre de control | **No** |
| `documentSupport` | CLÍO · Soportes documentales | **No** |
| `einvoicing` | HERMES · Facturación electrónica | **No** |
| `managementCore` | ATENEA · Núcleo gerencial | **No** |
| `meatExport` | HÉRCULES · Exportación de carnes | **No** |
| `operationSpine` | ARIADNA · Centro de operación | **No** |

Los ocho tienen esquema, lógica de negocio y pruebas que pasan. Ninguno tiene
una ruta que los exponga, así que **nada de eso se puede ver ni usar desde la
aplicación.** Están registrados en la tabla `modules`, de modo que aparecen en
el menú de un cargo que los tenga asignados, pero no hay endpoint detrás.

`money.js` no necesita ruta: es una librería de cálculo, no un módulo.

Esto no es una tarea nueva de alcance: es trabajo ya hecho que quedó sin
conectar. Exponerlo es completar lo entregado, no ampliarlo, y debería ir antes
que cualquier módulo nuevo. El propietario pidió explícitamente poder ver
dinero y operaciones desde el móvil, y hoy esos ocho módulos no se lo permiten.

Cada ruta debe usar `requirePerm(modulo, ACCION)` del eje de acciones, no
`requireLevel(n)`, que es la convención para los módulos nuevos.

### Resuelto el 2026-12-07: las ocho rutas

| Ruta montada | Módulo |
|---|---|
| `/operations-spine` | ARIADNA |
| `/meat-export` | HÉRCULES |
| `/einvoicing` | HERMES |
| `/control-tower` | ARGOS |
| `/doc-support` | CLÍO |
| `/management` | ATENEA |
| `/agro` | DEMÉTER |
| `/livestock` | PALES |

`routes/_helpers.js` concentra el andamiaje que las ocho repetían: envoltura de
respuesta, auditoría silenciosa, y la traducción de los `{ ok: false, error }`
de los servicios a código HTTP. Repetirlo ocho veces no solo era ruido: hacía
probable que una de las ocho acabara respondiendo distinto a las demás.

**Un 409 no es un 400.** Cuando una regla de negocio bloquea —falta una
evidencia obligatoria, el halal no lo acepta el destino, la planta no está
registrada— la petición estaba bien formada y lo que no se puede es ejecutarla
en el estado actual. El cliente reintenta un 400 corrigiendo datos; un 409 no.
La lista de códigos que son conflicto está en `_helpers.js`.

**Evaluar y liberar no son lo mismo.** `POST /meat-export/evaluate` devuelve 200
con `ok: false` y **todos** los bloqueos: es una consulta, y quien pregunta
necesita verlos todos, no el primero. `POST /meat-export/release` es una acción,
exige `APROBAR` y devuelve 409 si hay cualquier bloqueo.

### Dos cosas que conviene saber antes de tocar las rutas

**1. La autenticación es solo por cookie, a propósito.** `middleware/auth.js`
rechaza `Authorization: Bearer` deliberadamente: aceptarlo desde JavaScript
reabriría la superficie de XSS que las cookies httpOnly cerraron. El token va
en la cookie `glv_token`. Hay una prueba que falla si alguien cambia eso.

**2. Sin configuración de funciones el sistema concede por nivel de rol.**
Mientras `position_functions` y `user_functions` estén vacías,
`permissionAccess` cae a `fallbackPermissions`, que da `VER` a cualquier módulo
que el rol resuelva, más `CREAR`/`EDITAR` desde nivel 40 y `APROBAR`/`ANULAR`
desde 70. Es compatibilidad hacia atrás deliberada: sin ella, activar el eje de
acciones dejaría a todo el mundo fuera de golpe. **Pero significa que un 200 no
prueba que el permiso esté bien concedido: puede ser que el sistema todavía no
esté configurado.** Dos pruebas documentan ambos modos, y la segunda siembra una
fila en `position_functions` para comprobar que con el eje activo quien no tiene
la función recibe 403.

### Un error encontrado al escribir las pruebas

`GET /livestock/authorities` consultaba `animal_authorities`, que no existe: la
tabla es `vet_authorities`. Devolvía 500. La prueba que recorre un endpoint de
lectura por módulo lo detectó de inmediato; sin ella habría llegado a
producción, porque el módulo cargaba sin error.

`backend/tests/module-routes.test.js`: 22 pruebas de cableado. No repiten la
lógica de negocio, que ya está probada en cada módulo; prueban que los
endpoints existen, que no responden sin autenticación, que exigen el permiso
correcto, que las reglas de negocio llegan intactas por HTTP, y que un
identificador no numérico o un cuerpo vacío no tumban el servidor con los otros
siete módulos dentro.


---

## 9. El suite de pruebas no era confiable, y por qué

Hallazgo del 2026-12-07, mientras se verificaba que las rutas nuevas no
rompieran nada.

### El síntoma

Entre cinco y diez archivos de prueba se reportaban como fallidos en cada
corrida, **y no eran los mismos archivos.** Un archivo daba 19 pruebas pasadas
y cero fallos en un intento y 1 pasada con 1 fallo en el siguiente, sin cambiar
una línea. El error, siempre el mismo:

```
Unable to deserialize cloned data due to invalid or unsupported version.
  #processRawBuffer (node:internal/test_runner/runner:354:20)
```

Desconcertante, porque **todas las subpruebas pasaban** y el archivo entero
se reportaba caído.

### La causa

`node --test` ejecuta cada archivo en un proceso hijo que devuelve los
resultados como marcos serializados con V8 **por stdout**. Lo confirma el
propio valor de la variable que el corredor pone en el hijo:
`NODE_TEST_CONTEXT = "child-v8"`.

`server.js` tenía un registrador de peticiones que escribía
`console.log` en **cada** petición HTTP. Veintidós archivos de prueba importan
`server.js`. Cientos de líneas `→ POST /auth/login` se intercalaban con los
marcos serializados en el mismo flujo, y tarde o temprano el corredor leía un
trozo que no podía deserializar y abortaba el archivo.

Qué archivos caían dependía de la temporización, no del contenido. De ahí que
cambiara entre corridas.

### El arreglo

El registrador queda silenciado cuando `process.env.NODE_TEST_CONTEXT` está
presente. Nueve archivos que fallaban al azar pasan ahora **256 de 256 pruebas
en tres corridas consecutivas**.

### Lo que esto significaba

Esas 256 pruebas **no se estaban contando**: el archivo moría antes de
reportarlas. El suite no solo era inestable, estaba ocultando pruebas, y un
fallo real en cualquiera de esos nueve archivos habría quedado indistinguible
del ruido.

Mientras duró, cualquier afirmación de la forma "el suite pasa menos ocho
fallos preexistentes" era más débil de lo que parecía: ocho de los que caían
eran ruido, pero un noveno real no se habría podido ver.

### Segundo arreglo, del mismo tipo

Dos `setTimeout` de nivel de módulo en `server.js` —el programador de respaldos
a los 5 segundos y la reconciliación de medios de R2 a los 15— estaban **fuera**
del guardia `require.main === module`. Cualquier prueba que importara la app los
programaba, y disparaban ya terminada la prueba, haciendo trabajo asíncrono
contra R2 y la base de datos. Node lo reportaba como *"A resource generated
asynchronous activity after the test ended"*.

No era la causa del problema anterior, pero es un defecto real: un programador
de respaldos es tarea del servidor en ejecución, no de una prueba que importa
la app. Ya van dentro del guardia.

### Regla que conviene mantener

**Nada de la aplicación debe escribir en stdout durante las pruebas.** El
corredor usa ese flujo. Para depurar desde una prueba, `console.error`, que va
por stderr y no interfiere.


---

## 10. Estado del suite: 1353 de 1353

Tras los arreglos de la sección 9 y la corrección de la única prueba que
quedaba fallando, el suite pasa completo.

| Momento | Pruebas | Pasan | Fallan |
|---|---|---|---|
| Al empezar la sesión | 1102 | 1094 | 8 |
| Tras las rutas nuevas | 1237 | 1229 | 8 |
| Tras arreglar la contaminación de stdout | 1353 | 1352 | 1 |
| Tras corregir la prueba del puente | **1353** | **1353** | **0** |

Las 116 pruebas que aparecen entre la segunda y la tercera fila no son nuevas:
estaban escritas y **no se contaban**, porque el archivo moría antes de
reportarlas.

### La prueba del puente al GOS, y por qué se corrigió la prueba y no el código

`tests/gos-bridge.test.js`, prueba 1: diez configuraciones inseguras o
incompletas del puente no deben producir llamadas al GOS.

Se verificaron las diez: `fetches = 0` en todas. **La propiedad de seguridad se
cumple y no se tocó.** Lo que fallaba era una segunda aserción,
`gosLog().length === 0`, que exigía que el rechazo quedara **sin registro**.

Eso no es deseable. Un cliente que se da de alta, nada que llegue al GOS y
ningún rastro es peor que un rechazo registrado: nadie se enteraría. El puente
escribe `FAILED / BRIDGE_NOT_ENABLED`, que es lo correcto.

La aserción se reemplazó por una más estricta, no más laxa. Ahora comprueba:

1. Que no sale ninguna llamada —la propiedad original, intacta.
2. Que **el rechazo queda registrado**, al revés de lo que se exigía antes.
3. Que el registro **no dice nunca `SENT`**. En `Code.gs` ese estado solo se
   escribe después de una entrega real (línea 300), mientras los rechazos
   quedan como `FAILED` (línea 272), así que la ausencia de `SENT` es la
   comprobación que de verdad importa.

No se modificó ninguna línea de `services/glv-forms/Code.gs`. El nombre de la
prueba dice "no producen **llamadas**", y esa parte siempre pasó; la aserción
sobre el registro iba más allá de lo que el nombre declaraba.

### Advertencia sobre los informes anteriores de esta sesión

Mientras el suite se corrompía, las afirmaciones de la forma "el suite pasa
salvo ocho fallos preexistentes" eran **más débiles de lo que sonaban**. Los
ocho que caían eran ruido de framing, pero un noveno fallo verdadero en
cualquiera de esos veintidós archivos habría sido indistinguible de ese ruido.
Desde este punto el conteo es un control real.

---

## 11. El IVA se cobraba un centavo de menos

Al enrutar los cálculos financieros por `money.js` apareció un defecto real en
producción, no teórico.

### El caso

Una línea de factura de **1,50 al 19 % de IVA**. El impuesto exacto es
**0,285**, que redondeado hacia arriba —la convención comercial y la que espera
la DIAN— son **0,29**.

```js
1.5 * 19 / 100            // 0.28499999999999998
(1.5 * 19 / 100).toFixed(2)  // "0.28"   <- se cobraba esto
```

El doble queda justo por debajo de 0,285, así que `toFixed` redondea hacia
abajo. Obsérvese que `console.log` **imprime** `0.285`, porque muestra la
representación más corta que vuelve al mismo doble: mirar el valor por consola
no revela el problema.

Ocurría en cualquier línea cuya base por tasa cayera en medio centavo, es
decir **en cualquier importe terminado en ,50 al 19 %**. No es un caso de
borde; es de los más comunes que hay.

### Cuánto pasaba

Comparando la versión anterior en flotante con la aritmética entera sobre
**20.000 facturas generadas al azar** de entre 1 y 40 líneas, con cantidades y
precios del rango real del negocio:

> **4.258 de 20.000 difieren: el 21,29 %.**

Una de cada cinco facturas tenía un centavo mal en el impuesto, en el total, o
en los dos. Son documentos que van a la DIAN.

### Qué se cambió

Cuatro sitios donde se acumulaba en flotante:

| Sitio | Qué calculaba |
|---|---|
| `einvoicing.computeTotals` | `subtotal += base` línea a línea: el total de la factura |
| `portTariffs.settleStorage` | Importe de cada escalón de almacenaje y su suma |
| `portTariffs.settle` | Total de la liquidación |
| `agribusiness.computeCosting` | Costo por tonelada y precio de venta |

La forma de las respuestas no cambió: siguen saliendo decimales, porque las
columnas de la base todavía guardan decimales. La conversión ocurre en la
frontera y el cálculo intermedio es entero.

### Un segundo defecto, en la liquidación portuaria

`settle` sumaba el `amount` de todas las líneas en un solo número, y **cada
renglón lleva su propia moneda** (`it.currency || tariff.currency`). Un total
que mezcla dólares y pesos no es un total: es un número sin significado que
después no cuadra contra ninguna factura.

Ahora se suma por moneda. `total` responde solo por la moneda de la tarifa, se
añade `totals_by_currency`, y `mixed_currency` lista las monedas cuando hay más
de una. Una liquidación de moneda única se comporta igual que antes.

### Lo que NO se cambió, y por qué

**Las 80 columnas de dinero siguen siendo `REAL` con decimales.** Convertirlas
a unidades menores cambia el significado de los datos que ya están cargados en
Railway, que desde el entorno de desarrollo no se ven. Un despliegue que
reinterprete una columna existente multiplica o divide por cien los importes
históricos sin aviso.

Esa migración está en `docs/COLA_DE_TRABAJO.md` y necesita: visibilidad de los
datos de producción, un marcador durable que garantice que corre exactamente
una vez, y un corte coordinado de todos los sitios de lectura y escritura a la
vez. Un sitio olvidado muestra importes cien veces mal, en silencio.

El beneficio real —que la aritmética sea exacta— ya está conseguido sin esa
migración.


---

## 12. Alcance del pollo, corregido a dos productos

El propietario precisó: desde Colombia o Brasil se vende **pollo blanco
congelado entero** y **pollo amarillo congelado entero**. Solo eso.

Se habían sembrado dieciséis productos de pollo —entero, nueve cortes, cuatro
menudencias y carne separada mecánicamente—. Eso fue exceso de alcance por mi
parte, no una instrucción suya. Un catálogo con dieciséis renglones de pollo
cuando se venden dos invita a cotizar lo que no se vende, y una cotización de
algo que no se produce cuesta más que no haberla hecho.

Quedan activos `POL_ENTERO_BLANCO` y `POL_ENTERO_AMARILLO`.

**Son dos productos, no una variante del mismo.** El color de la piel depende
de la alimentación —el amarillo viene de dietas con maíz y xantofilas— y define
mercados distintos: algunos destinos aceptan solo uno de los dos.

Se añadió `meat_products.origin_countries`, con `["CO","BR"]` en los dos. Es la
primera vez que el origen entra al catálogo de producto, y encaja con el modelo
de admisibilidad por pareja origen-destino que está en la cola: el origen es
parte del producto, no un dato de la operación.

### Una trampa que conviene conocer

Los dieciséis anteriores se **desactivan, no se borran**: ya se desplegaron, y
un lote histórico que los referencie debe seguir siendo legible.

Pero el invariante "ningún pollo fuera de alcance está activo" se cumple por
**dos caminos distintos según la base**:

- En una base **nueva** esos códigos ya no se siembran, así que no existen.
- En la base **ya desplegada** sí existen, y el bloque de alcance de
  `db/schema/meatExport.js` los desactiva.

De ahí que esa desactivación **parezca código muerto al mirar una base limpia.
No lo es: es lo único que corrige producción.** Borrarla reactivaría allá
dieciséis productos de pollo que no se venden. Queda advertido en el código y
fijado en una prueba que acepta los dos caminos.

### Lo que se pierde al salir del alcance

Las **patas de pollo** son el renglón de pollo de mayor margen hacia China. Si
alguna vez vuelven al alcance, reactivarlas exige **registro GACC de la
planta**, que tarda meses y se verifica antes de cotizar, no antes de embarcar.

### Catálogo cárnico resultante: 75 productos activos

| Especie | Activos |
|---|---|
| Bovino | 30 (22 comerciales + 8 wagyu) |
| Bufalino | 17 |
| Ovino | 14 |
| Porcino | 12 |
| Pollo | 2 |

---

## 13. Sobre el orden de ejecución, y una corrección al rumbo

El propietario preguntó si se está trabajando el orden correcto. La respuesta
honesta es **no del todo**.

El orden documentado era: 1) precisión monetaria, 2) `organization_id`,
3) informes ejecutivos, 4) mermas, 5) contratos, 6) costeo de desembarque.

Lo ejecutado fue: cola, dinero (#1), carnes, rutas, arreglo del suite, cableado
del dinero (#1), bufalinos y wagyu, pollo.

**Tres desviaciones se sostienen** porque taparon huecos que no podían esperar:
las ocho rutas faltantes, el suite corrompido que ocultaba 116 pruebas, y el
IVA mal cobrado en el 21 % de las facturas.

**Las demás vinieron de instrucciones del propietario** sobre alcance de
producto. No son desviación, pero el efecto neto es que `organization_id` lleva
dos pasos sin tocarse.

### Lo que eleva `organization_id` de deuda a camino crítico

El propietario informó que **va a alquilar módulos a empresas portuarias** en
su propio servidor. Eso *es* multi-tenencia: cada empresa portuaria es una
organización que no puede ver los datos de otra.

`organization_id` deja de ser deuda técnica y pasa a ser **el requisito del que
depende poder cobrar alquiler**. Hoy ninguna de las 221 tablas lo tiene, así
que el producto que se quiere vender no se puede vender todavía. Por eso va
antes de los informes ejecutivos, y no después.

### Auditoría de seguridad: lo que es durable y lo que no

Una auditoría ejecutada desde una sesión de desarrollo **vive mientras vive esa
sesión**. No sustituye a un control permanente.

Lo que sí sobrevive, y está pendiente de construir: un auditor **dentro del
repositorio**, que corra en cada despliegue y de forma programada, escriba
hallazgos con severidad y alerte. Eso funciona igual en Railway y en el
servidor propio, sin depender de que alguien esté conectado.
