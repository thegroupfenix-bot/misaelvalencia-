# Estado de los módulos de GOS

Levantado el 2026-12-07 contra el código y la base, no contra la memoria de
nadie. Los números salen de contar `modules`, `permissions`,
`function_permissions`, las rutas montadas en `server.js`, las referencias del
frontend y los archivos de prueba.

## Respuesta corta a las tres preguntas

| Pregunta | Respuesta |
|---|---|
| ¿Cuántos módulos existen? | **43 registrados** |
| ¿Cuántos están completos? | **31** |
| ¿Cuántos faltan por completar? | **12, y la mayoría no es lo que parece — ver abajo** |
| ¿Cuántos faltan por agregar? | **8 identificados** |

## VUELTO A MEDIR EL 2026-12-13 (GOS-339), y el número anterior envejeció mal

Esta tabla decía **12 de 37** desde el 7 de diciembre. Vuelta a medir con la
**misma** definición de cuatro capas: **31 de 43**. Un documento que afirma que
quedan veinticinco módulos por completar hace planear una montaña de trabajo que
ya no existe, y es la segunda vez en el día que corrijo una cifra así —la cola de
trabajo decía «89 columnas de dinero» donde hay 41—.

**Y de los 12 que salieron incompletos, la mayoría es un error mío de medición.**
Los doce aparecían con el mismo patrón —sin ruta, sin pantalla, sin prueba—, que
es la forma de un detector equivocado y no de doce defectos. Lo era: mi barrido
suponía que **el código del módulo es el prefijo de la URL**, y no lo es.
`admin-users` es un código de **permiso** cuyas rutas viven en `/admin/users`;
`fco` y `spa` son **tipos de documento** servidos por la ruta compartida
`/documents`. Rehecho por el permiso —que es como el sistema los nombra de
verdad—, **ocho de los doce sí tienen ruta**.

**Lo que el error destapó, y valía más que el inventario:** al mirar quién guarda
la ruta compartida de documentos salió que las tres guardias de escritura pedían
`sco`.<acción> para **cualquier** tipo. `fco.CREAR` y `spa.CREAR` no habilitaban
nada, y el 403 al crear un FCO decía «falta sco.CREAR», así que el administrador
concedía el módulo equivocado. Cerrado en GOS-339.

**Los cinco sin ruta propia** —`admin-security`, `dashboard`, `fco`, `gos-leads`,
`spa`— están activos y asignados a **cero** roles y **cero** cargos, así que hoy
nadie los ve en su menú. Los cinco **sí pintan componente** en `App.jsx`, o sea
que no son pantallas en blanco. Siguen anotados porque un administrador puede
concederlos.

Un módulo se cuenta completo cuando tiene las cuatro capas: ruta HTTP,
consumo desde el frontend, pruebas y funciones asignadas a sus permisos. Un
módulo registrado en la tabla `modules` aparece en el menú de un cargo que lo
tenga, así que **un módulo incompleto no es invisible: es una puerta que se ve
y no abre.** Eso es lo que hace que la cuenta importe.

---

## Qué le falta a cada uno

### Los 12 completos

`audit` (NÉMESIS) · `cargo-intelligence` · `client-reports` (IRIS) ·
`clients` (HESTIA) · `commercial` (MERCURIO) · `finance` (PLUTO) ·
`operations` · `operations-logistics` · `port-ops` (POSEIDÓN) ·
`price-center` · `vessel-charter` (NEPTUNO) · `visual-evidence`

### Los 10 con backend y sin frontend

**Esta es la falla más importante del informe, y corrige algo que reporté
antes.** Cuando se montaron las ocho rutas que faltaban, se dijo que esos
módulos ya se podían usar. Es media verdad: **tienen endpoint, pero el
frontend no los llama.** Desde el móvil siguen sin mostrar nada.

| Módulo | Mítico | Qué falta |
|---|---|---|
| `operations-spine` | ARIADNA | Panel del expediente y del panorama |
| `meat-export` | HÉRCULES | Catálogo, certificados, liberación |
| `einvoicing` | HERMES | Emisión, numeración, seguimiento |
| `control-tower` | ARGOS | Tablero de despachos y anticipos |
| `doc-support` | CLÍO | Emisión e impresión de soportes |
| `management` | ATENEA | Hallazgos, indicadores, auditoría |
| `agro` | DEMÉTER | Costeo y especificaciones |
| `livestock` | PALES | Lotes, aptitud, plan de viaje |
| `sst` | HIGEA | Formatos para firmar en tableta |
| `tariffs` | CRONOS | Liquidación y comparación de muelles |

Se verificó buscando referencias a cada ruta en `frontend/src`: seis de ellos
tienen **cero** menciones. Los otros dos coinciden por palabras genéricas, no
por un panel real.

### Los 12 sin ruta HTTP

`admin-access` (JANO) · `admin-images` · `admin-security` (ÉGIDA) ·
`admin-users` · `usuarios` · `gos-leads` · `quote-leads` · `dashboard` ·
`fco` · `sco` · `spa` · `media-center`

Varios de estos **sí funcionan** por una ruta con otro nombre: `admin-users` y
`admin-access` se atienden desde `/admin` y `/access`, `media-center` desde
`/media`. El problema no es que no funcionen: es que **el código del módulo en
la tabla no coincide con la ruta que lo sirve**, así que nadie puede saber por
inspección si un módulo está conectado o no. `usuarios` y `admin-users`
parecen además ser el mismo módulo registrado dos veces.

`fco`, `sco` y `spa` son los documentos comerciales. Tienen permisos y
funciones pero ninguna ruta propia; se atienden desde `/documents` y
`/quotes`.

### Los 9 sin prueba

`admin-access` · `admin-images` · `admin-security` · `admin-users` ·
`customs` (TERMINUS) · `gos-leads` · `media-center` · `procurement` (VULCANO) ·
`quote-leads`

**`admin-security` y `admin-access` sin una sola prueba es lo más grave de esta
lista.** Son los módulos de seguridad y de accesos. La escalada de privilegios
que se encontró el 2026-12-07 vivía justamente ahí, y no había prueba que la
detectara. Ahora hay once, pero el módulo sigue sin cobertura más allá de ese
caso.

### Los 2 sin funciones asignadas

`admin-images` y `tasks`. Sus permisos existen pero ningún cargo puede
recibirlos por el eje de acciones, así que solo se resuelven por el camino de
compatibilidad por nivel de rol.

---

## Los 8 módulos que faltan por agregar

Salen de las instrucciones del propietario y del plan maestro, no de una lista
de deseos.

| # | Módulo | Por qué |
|---|---|---|
| 1 | **Informes ejecutivos** | Gráficos animados, tablas dinámicas, exportable a PDF, legible desde el móvil. Pedido explícito y repetido. |
| 2 | **Control de mermas** | En la cadena de granel la merma define el costo de la tonelada vendible. Hoy se calcula dentro del costeo agro, sin módulo propio ni trazabilidad. |
| 3 | **Contratos de commodities** | Un contrato de commodity tiene cláusulas de calidad, tolerancias, ventana de embarque y penalizaciones. Hoy no existe. |
| 4 | **Costeo de desembarque** | Cierra la etapa `COSTOS` de la cadena de ocho etapas. Hoy esa etapa no tiene de dónde sacar el dato. |
| 5 | **Transporte marítimo de animales vivos** | El módulo terrestre está hecho; el marítimo —espacio alométrico, umbrales de mortalidad, documentación completa como bloqueo— no. |
| 6 | **Admisibilidad por mercado** | La pareja origen-destino-producto. Está en la cola con su informe. Sin esto no se puede cotizar con seguridad a MENA. |
| 7 | **Auditor permanente** | Seguridad y funcionalidad corriendo dentro del sistema, no desde una sesión de desarrollo. Pedido explícito. |
| 8 | **Ambiente señuelo para intrusos** | Pedido explícito, anotado en la cola con su evaluación técnica. |

---

## Lo que este informe deja claro sobre el orden de trabajo

Hay 25 módulos incompletos y 8 por agregar. **Agregar módulos nuevos mientras
25 están a medias empeora el sistema**, porque cada módulo registrado aparece
en el menú y promete algo que no cumple.

La secuencia que se desprende de los datos:

1. **Los 10 paneles de frontend que faltan.** Es el trabajo de mayor efecto
   por hora: diez módulos terminados en el backend que hoy no se pueden usar.
2. **Unificar los códigos de módulo con sus rutas**, y resolver el duplicado
   `usuarios` / `admin-users`. Mientras no coincidan, ningún informe de estado
   —incluido este— puede ser exacto por inspección.
3. **Pruebas de `admin-security` y `admin-access`.** Son los módulos de
   seguridad y accesos, y están sin cubrir.
4. **El auditor permanente**, que es lo que evita que esta lista se vuelva a
   descubrir dentro de seis meses.
5. Después, los módulos nuevos en el orden de la cola.
