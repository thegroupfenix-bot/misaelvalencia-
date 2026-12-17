# Informe de pausa · 2026-12-14

**El dueño ordenó parar todos los ciclos y reanudarlos el miércoles 16 de
diciembre a medianoche hora de Bogotá.** Este documento es el relevo: dice qué
quedó cerrado, qué quedó abierto y cuál es el siguiente paso exacto, para que
quien retome no tenga que volver a deducirlo.

---

## 1 · Lo que quedó hecho y verificado

### El merge a `main`, que es lo que el dueño pidió

**Hecho.** `main` estaba **494 commits atrás** y ahora está al día: merge
`0d4272d`, con la rama `claude/glv-services-workflow-JDGxj` integrada completa.
Cero commits pendientes entre las dos ramas.

**Con qué evidencia se integró:** la puerta de calidad de tres etapas en verde
sobre `8117e02` — **4.669 pruebas del backend, 0 fallas**, en `America/Bogota`,
`Asia/Tokyo` y `Etc/GMT+12`, más las pruebas de raíz y las 36 de navegador
contra Chromium. CI de GitHub: 12 verificaciones en éxito, 1 omitida, 0 fallas.

### LO QUE EL MERGE NO HACE, Y HAY QUE DECIRLO CLARO

**No despliega nada, y GOS todavía no se puede usar.** Se revisaron los seis
flujos de trabajo del repositorio: **ninguno despliega a ningún servidor**; todos
son de construcción y verificación. Integrar a `main` deja el código listo para
instalarse, no instalado.

Lo que falta para que el dueño pueda entrar a GOS como usuario:

1. **El servidor propio.** Siguen pendientes de él: sistema operativo y
   proveedor, dominio y certificados, SQLite o PostgreSQL, y copias de respaldo.
2. **El volumen de datos.** Hoy el arranque avisa que no está montado y que **la
   base es efímera** — se pierde en el siguiente reinicio. En un contenedor de
   desarrollo es tolerable; en el servidor propio no.
3. Los pasos están en `docs/PUESTA_EN_MARCHA_SERVIDOR_PROPIO.md`, que tiene una
   prueba que verifica que dice la verdad.

### El frente de aislamiento entre empresas (tarea 2 del orden establecido)

De las **85 tablas con columna de empresa**, las 85 están vigiladas por la
detectora estática. Con prueba de **conducta** —sembrar en la empresa A,
preguntar como la B y mirar lo que vuelve— se pasó de 47 a **74**.

Cerradas en este tramo, todas verdes sin tocar el servidor:

| Grupo | Commit | Qué protege |
|---|---|---|
| Contabilidad | GOS-421 | Catálogo de cuentas, períodos, comprobantes, balance |
| Nómina | GOS-423 | Escala salarial |
| Caja menor | GOS-424 | Fondos y su consecutivo por empresa |
| Facturación electrónica | GOS-425 | Rango de resolución DIAN y clave técnica |
| Facturas de proveedor | GOS-426 | Eventos tributarios |
| Sanidad animal | GOS-427 | Expediente veterinario, número de tarjeta profesional |
| Seguridad laboral | GOS-428 | Seis tablas que `sst-aislamiento` no cubría |
| Sistema de gestión | GOS-430 | Riesgos, capacitaciones, revisiones |
| Banco y anticipos | GOS-431 | Número de cuenta, saldo de cierre, anticipos sin aplicar |
| Certificados de retención | GOS-432 | NIT del tercero y lo retenido |
| Factura comercial y sede | GOS-433 | Valor del embarque; la sede ES la empresa |

**Patrón confirmado:** lo que estaba abierto eran los **módulos viejos**, nacidos
antes de que existiera la frontera por empresa. Todo lo construido después
acota bien.

### Un defecto real de seguridad, cerrado hoy (GOS-434)

**Una firma anulada se veía como válida en un permiso de trabajo en alturas.**

Dos funciones leían la misma tabla de firmas y no decían lo mismo:
`firmas.firmasDe` devuelve todo —incluido `revoked_at`, `user_id` y
`role_verified`—; `sst.signaturesOf` tenía una lista de columnas escrita a mano
que **omitía las tres**.

GOS-38 arregló la ruta genérica de firmas y dejó escrito al lado que la brecha
quedaba cerrada. **Quedó cerrada en uno de tres sitios:** `GET /sst/permits` y
`GET /sst/ppe` seguían usando la copia pobre. Comprobado por la ruta real antes
de tocar nada: un permiso de ALTURAS con la firma anulada la devolvía como si
valiera.

En un permiso de alturas la firma es lo único que separa a alguien de subirse a
un andamio. La copia pobre **se borró** en vez de corregirse, igual que GOS-51
hizo con el firmante viejo en ese mismo archivo: mientras siga exportada,
montarle una ruta reabre el defecto en una línea.

### Dos hallazgos de auditoría que estaban desactualizados en el documento

Revisados contra el código, no contra el documento:

- **S5 (bloqueo de login eludible rotando IP): CERRADO.** GOS-36 movió el
  contador al usuario, así que rotar de IP no lo reinicia. Y la solución que
  eligió es **mejor que la recomendación del propio documento**: una demora
  progresiva en vez de un bloqueo, así que no abre la denegación de servicio que
  el documento temía. Nueve pruebas en `tests/sec-autenticacion.test.js`.
- **S4 (firma atribuible a un tercero): dos tercios cerrados.** La función
  vulnerable ya no existe y el camino real exige volver a escribir la contraseña.
  La recomendación (3) se cerró hoy con GOS-434.

---

## 2 · Lo que quedó abierto, con el siguiente paso exacto

### Lo mío, sin bloquear

**Once tablas** siguen sostenidas sólo por la detectora estática:
`client_deliveries`, `doc_template_overrides`, `dsc_documents`, `dsc_sequences`,
`cj_sequences`, `rt_sequences`, `ct_remissions`, `fx_settings`,
`inventory_movements`, `pr_operation_dedications`, `acc_posting_rules`.

**Siguiente paso concreto:** `ct_remissions` (la remisión que acompaña la carga,
en `routes/remissions.js`) e `inventory_movements` (bodega, en
`routes/procurement.js` líneas 955 y 972) — ya verifiqué por lectura que las dos
acotan con el filtro dentro de la plantilla; falta la prueba de conducta. El
molde a seguir es `tests/banco-no-cruza-empresa.test.js`.

**Queda también una recomendación pequeña de S4:** `firmas.firmar` valida que
`entityType` y `entityId` vengan, **no que la entidad exista**. Se puede firmar
sobre un identificador que no corresponde a ningún documento. No la cerré en el
mismo ciclo porque toca el camino de firma, el más delicado del módulo, y quería
el trinquete de GOS-434 corriendo antes.

### Lo que espera al dueño

Las cuatro que **bloquean módulos enteros** siguen igual, y son las de siempre:
el contador y su marco, los protocolos sanitarios reales, los certificadores
halal aceptados por destino, y media hora en la pantalla de usuarios asignando
los cargos del catálogo.

**Nueva de este ciclo: P58** — quién puede marcar a alguien como operador que
cruza las tres empresas. Medido: la marca existe, la tienen 0 de 8 usuarios, y
**nada en todo el repositorio la enciende**. El camino funciona encendiéndola a
mano en la base; lo que no existe es la llave. No rompe nada hoy porque las tres
empresas son PROPIAS, pero deja imposibles la cuarta empresa y el operador que
cruza a propósito.

Las 58 preguntas están en `docs/PREGUNTAS_ABIERTAS.md`, numeradas de corrido.

---

## 3 · El estado de los ciclos

- `trig_01QuQmMtWucJJCB8aaZg9q3n` (ciclo de avance) — **apagado**.
- `trig_01Y5qh3jtB9dDRE2LxLqR1gZ` (informe cada hora) — **apagado**.
- `trig_01Kj5USpqLQTnQBeodQ8g4PR` — **una sola vez**, el 2026-12-16 a las 05:00
  UTC, que son las 00:00 de Bogotá. Vuelve a encender los dos de arriba y
  retoma por este documento.

**Lo primero que debe hacer quien retome: confirmar que los dos ciclos quedaron
encendidos.** Si no, decirlo en el informe en vez de seguir trabajando a ciegas.

---

## 4 · La decisión del servidor, tomada el 2026-12-14

**El dueño eligió servidor propio en su oficina** (opción C). Pidió tiempo para
fijar el segundo operador y conseguir la unidad, y escogió **esperar la unidad**
en vez de arrancar entretanto en un servidor rentado.

**No se le vuelve a proponer el servidor rentado.** Ya lo consideró y dijo que
no; insistir sería no escuchar. Si él lo trae de vuelta, el camino está abierto
—mover GOS es copiar un archivo de 4 MB— pero la propuesta no se repite.

**Lo que quedó listo para ese día: `GOS-435`.** La unidad de arranque, el proxy
con TLS, un instalador de un comando y la lista de lo que hay que pedirle al
operador, en `despliegue/` y `docs/INSTALACION_EN_LA_UNIDAD.md`. Verificado con
las herramientas reales: `systemd-analyze verify` sin advertencias, `nginx -t`
«test is successful», y el servidor sirviendo la aplicación completa con sesión
iniciada.

**Lo que sigue esperando de él, y es corto:** el dominio (le propuse un
subdominio del que ya tiene), confirmar Cloudflare R2 como destino del respaldo
—ya construido, solo faltan credenciales— y confirmar que seguimos en SQLite,
que es lo que el código ya es: 1.702 consultas escritas directo contra SQLite
hacen de un cambio de motor una reescritura de semanas sin beneficio a este
tamaño.
