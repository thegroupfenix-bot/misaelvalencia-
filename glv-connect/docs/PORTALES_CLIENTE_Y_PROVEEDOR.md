# Portales de cliente y proveedor — auditoría de lo que hay hoy

Fecha: 2026-12-08 · GOS-78

El dueño pidió: «auditar y completar los portales de cliente y proveedor — qué
tiene cada uno hoy, qué documentos se suben normalmente, qué debe ver cada
parte, comunicación de dos vías. Los proveedores deben poder subir facturas.
Los clientes deben ver su operación: exportación, importación, transporte,
manejo portuario. **El código asignado al cliente o proveedor debe ser su
usuario.**»

Esto es la primera parte: **qué hay hoy, medido en el código**. Lo que falta
está al final, separado en lo que puedo construir sin preguntar y lo que no.

---

## 1 · La regla del dueño ya está implementada, para el cliente

> «El código asignado debe ser su usuario.»

Está cumplida en `routes/clients.js`, en la activación del cliente:

```js
// El código GLV es el usuario del portal. Se vincula una única cuenta CLIENT.
const username = String(fullClient.glv_code || fullClient.glv_code_permanent || "").toLowerCase();
```

Y el portal lo devuelve como `username` en `GET /client-portal/me`. La cuenta se
crea con una contraseña aleatoria que nadie conoce, y el cliente la define con
un enlace de un solo uso que caduca en una hora: **nunca se envía una
contraseña temporal**, que es lo correcto.

**Para el proveedor no está, porque no hay portal de proveedor.** Ver §4.

---

## 2 · Qué ve el cliente hoy

No es solo `routes/client-portal.js`. El vínculo `users.linked_client_id` lo
respetan **nueve** archivos de ruta, y eso es lo que de verdad define el portal:

| Dónde | Qué puede hacer el cliente |
|---|---|
| `client-portal.js` | ver su perfil, cambiar sus datos de contacto, pedir cambio de razón social |
| `documents.js` | ver **solo** los documentos cuyo `client_id` es el suyo |
| `operations-logistics.js` | ver sus operaciones de logística |
| `price-center.js` | ver **solo** los productos que se le han cotizado |
| `cargo-intelligence.js` | ver sus cálculos de carga |
| `visual-evidence.js` | ver la evidencia visual de sus cargas |
| `commercial.js` | lo comercial que le corresponde |

Así que la afirmación «el cliente no ve su operación» sería falsa: **sí ve
documentos, operaciones logísticas, precios cotizados y evidencia visual.**

**Lo que NO ve, y el dueño lo nombró explícitamente:** la operación portuaria
(`portOps`), el despacho terrestre (`control-tower`) y la liquidación de
tarifa. Ninguno de esos tres módulos mira `linked_client_id`: son de uso
interno. Un cliente no puede consultar en qué estado va su camión ni su
visita al puerto.

### Comunicación de dos vías: existe a medias

Hay **un** canal del cliente hacia GLV: `POST /client-portal/name-change-requests`,
con su revisión interna en `/admin/name-change-requests/:id/review`. Es el
patrón correcto —el cliente pide, alguien aprueba— y sirve de modelo para lo
demás.

No hay canal general de mensajes ni notificaciones hacia el cliente.

---

## 3 · Documentos — CORREGIDO el 2026-12-08 (GOS-79)

**Lo que escribí acá primero era falso en las dos direcciones**, y lo dejo
escrito porque equivocarse al auditar es peor que no auditar: dije que «el
cliente los VE, no los SUBE», y era al revés.

Medido en el código:

| Ruta | ¿Podía el cliente? |
|---|---|
| `POST /clients/:id/documents/upload` | **SÍ**: la excepción del cliente propio estaba escrita a mano ahí |
| `GET /clients/:id/documents` | **NO**: guardada con `verCli`, nivel 65 |
| `GET /clients/:id/documents/:docId/url` | **NO**: igual |

O sea: **subía un documento y no lo volvía a ver nunca.** Un permiso asimétrico
—escribir sí, leer no— no es una política, es un descuido.

**Y tenía una consecuencia peor.** El portal EXIGE el identificador de un
documento para pedir el cambio de razón social: `POST
/client-portal/name-change-requests` valida `evidence_document_id` contra
`client_documents`. La única forma de conocer ese identificador era la
respuesta de la subida, así que **recargar la página dejaba el trámite
imposible**. El único canal de dos vías que existía estaba roto por esto.

**Cerrado en GOS-79.** La excepción pasó a una función con nombre
—`esSuPropioExpediente`— y se aplica a las tres rutas. Estaba escrita a mano en
una y hacían falta en tres, que es exactamente cómo apareció la asimetría:
alguien la puso donde la necesitaba y no donde faltaba.

La frontera se conserva y está fijada en pruebas: un cliente **no** ve el
expediente de otro, y un usuario sin vínculo no ve ninguno.

`documents.js` ya lo dejaba ver los documentos de operación cuyo `client_id` es
el suyo, que es otra cosa: esos son los documentos de la operación, no su
expediente.

---

## 4 · El portal de proveedor NO EXISTE

Medido:

- **No hay tabla `suppliers`.** Ninguna.
- `routes/suppliers.js` tiene exactamente dos rutas: `POST /intake`
  —el formulario público de postulación, que escribe en
  `supplier_applications`— y `GET /applications`, para que cumplimiento las
  revise. Eso es un buzón de postulaciones, no un portal.
- El rol `SUPPLIER` **existe** y está declarado, y `visual-evidence.js` lo
  bloquea en ocho sitios junto a `CLIENT`. O sea que el rol está previsto y no
  tiene nada detrás.
- Un proveedor no tiene cuenta, no tiene login, no tiene código como usuario y
  **no puede subir una factura**, que es lo que el dueño pidió primero.

### Y un defecto concreto, de paso

`POST /clients/kyc` **valida** `submission_type` contra
`["CLIENT", "SUPPLIER", "BROKER"]`, lo guarda en `kyc_submissions`… y después
inserta en `clients` con `type` fijo en `'buyer'`, sin mirarlo:

```js
INSERT INTO clients (type, name, ...) VALUES ('buyer', ?, ...)
```

Así que **el KYC de un proveedor queda registrado como cliente comprador.** El
dato se valida, se archiva y se descarta: es la misma clase que los tres campos
que se guardan y nadie lee (GOS-26).

No lo arreglé porque la corrección depende de una regla de negocio que no voy a
suponer: ver la pregunta 2 de §6.

---

## 5 · Lo que se arregló en GOS-78

Dos defectos del portal del cliente, los dos sobre la identidad de la cuenta.

### El usuario del portal se le quitaba a su dueño

Al activar un cliente:

```js
SELECT id FROM users WHERE username = ?
-> si existe: UPDATE users SET linked_client_id = ?, role = 'CLIENT', email = ?
```

Sin mirar **de quién** era esa cuenta. El cliente legítimo perdía su portal, y
su correo quedaba reemplazado por el del otro expediente — y con ese correo se
pide el enlace de contraseña, así que es la cuenta entera.

**Cómo se llega a que exista.** El usuario sale de
`glv_code || glv_code_permanent`, y son **dos espacios de nombres sin garantía
de unicidad entre ellos**:

| columna | de dónde viene | ¿índice único? |
|---|---|---|
| `glv_code` | el **cuerpo** de `POST /clients/kyc`, o sea el formulario web | **no lo tenía** |
| `glv_code_permanent` | lo acuña el sistema con la secuencia | sí |

Un `glv_code` igual a un `glv_code_permanent` ya acuñado da el mismo usuario, y
el formato es predecible: `GLV-CO-CLI-<año>-<5 dígitos>`.

**No es alcanzable desde fuera:** `POST /clients/kyc` exige el secreto del
puente, de 32 caracteres o más. Es alcanzable por colisión entre los dos
espacios, y el daño no lo hacía la colisión sino cómo se atendía.

Hoy se rechaza con **409** y el mensaje dice qué corregir. El caso legítimo de
esa rama —reactivar al mismo cliente— sigue funcionando.

### `glv_code` no tenía índice único

Y es el que llega del formulario. Ya lo tiene, creado **condicionado**: si una
base en uso tuviera códigos repetidos, un índice a secas haría que la
aplicación no arranque, y dejar el sistema caído es peor que el defecto. Si hay
repetidos, no se crea y se dice cuáles.

### Y un 500 que decía «inténtelo de nuevo»

Un choque de código no se arregla reintentando. Ahora es 409 con el detalle,
por la misma razón que el defecto 56: la petición es válida y el documento
existe; lo que impide la acción es el estado de los datos.

---

## 6 · Preguntas que no puedo contestar yo

Sin estas, completar los portales sería inventar reglas de negocio.

**1 · ¿Qué debe ver un cliente de su operación portuaria y de su despacho?**
Hoy no ve ninguno de los dos. Un despacho lleva la placa, el conductor y el
flete; el flete es lo que GLV le cobra y también lo que GLV le paga al
transportador. **¿El cliente ve el flete?** No es lo mismo mostrarle el estado
del viaje que mostrarle el costo.

**2 · ¿Un proveedor es una fila en `clients` o una tabla propia?**
Hoy el KYC de un proveedor se guarda como cliente `'buyer'`. Las dos salidas
son defendibles y la diferencia no es técnica: un proveedor tiene cuentas por
pagar y un cliente cuentas por cobrar, y si comparten tabla comparten el
expediente.

**3 · ¿Qué documentos sube un proveedor, además de la factura?**
El dueño nombró la factura. Normalmente también van certificado bancario, RUT
o su equivalente, cámara de comercio, póliza y hoja de vida del proveedor.
**No los doy por supuestos.**

**4 · Una factura que sube un proveedor, ¿qué dispara?**
Es la pregunta que más cambia el diseño. ¿Queda en un buzón para que
contabilidad la capture a mano, o entra al módulo de documento soporte y
cuentas por pagar? ¿La tiene que aprobar alguien antes de contabilizarse?
¿Contra qué se valida: una orden de compra, una orden de servicio, un
despacho?

**5 · ¿El código del proveedor sigue la misma serie que el del cliente?**
La del cliente es `GLV-CO-CLI-<año>-<n>`. Lo coherente sería
`GLV-CO-PRO-<año>-<n>`, con su propia secuencia, pero el prefijo es una
decisión del dueño porque queda impreso en documentos.

**6 · ¿Un proveedor ve las operaciones en las que participó?**
Un transportador podría querer ver sus despachos y sus anticipos. Eso es
abrirle el módulo de torre de control a un tercero, y necesita decidirse
explícitamente.

---

## 7 · Qué puedo construir sin esperar respuesta

En orden, y todo sobre lo que ya existe:

1. **Que el proveedor tenga cuenta y que su código sea su usuario**, con el
   mismo patrón del cliente: contraseña aleatoria, enlace de un solo uso,
   nunca una contraseña temporal. Necesita la pregunta 2 y la 5.
2. ~~Que el cliente pueda SUBIR documentos a su propio expediente.~~
   **HECHO en GOS-79, y no era lo que yo creía:** ya podía subir; lo que no
   podía era VER lo subido. Ver §3.
3. **Que el cliente vea el ESTADO de su despacho y de su visita al puerto**,
   sin cifras de flete hasta que la pregunta 1 se conteste. El estado es un
   hecho suyo; el costo es una decisión.
