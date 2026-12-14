# Puesta en marcha de GOS en el servidor propio

**Escrito el 2026-12-12 (GOS-280).** Todo lo que dice este documento está
**medido contra el código de hoy**, no recordado: cada afirmación se comprobó
leyendo el archivo que la implementa. Donde no pude medir algo, lo digo.

Y lo que **decide el dueño** está separado al final, en una lista aparte. No es
un trámite: de esas seis decisiones salen cosas que no se pueden cambiar
después sin volver a migrar.

---

## 1 · Qué necesita la máquina

| Qué | Valor medido | De dónde sale |
|---|---|---|
| Node | **18 o superior** | `backend/package.json`, campo `engines` |
| Puerto | **8080** por omisión, o lo que diga `PORT` | `server.js` |
| Zona horaria de la operación | **America/Bogota** por omisión, o `GOS_TIMEZONE` | `utils/fechaLocal.js` |
| Arranque | `npm start` en `backend/` | `package.json`, scripts |

**La zona horaria importa más de lo que parece.** Todo el sistema calcula «hoy»
con la zona de la operación, no con la del servidor: una factura numerada a las
19:30 de Bogotá no puede llevar la fecha de mañana. Si el servidor queda en UTC
—lo normal— y `GOS_TIMEZONE` no se fija, el valor por omisión ya es el correcto
para Colombia. Para la sede de Miami o la de Brasil, hay que fijarlo.

---

## 2 · Variables de entorno

### 2.1 Sin estas el servidor NO arranca en producción

| Variable | Qué pasa sin ella |
|---|---|
| `JWT_SECRET` | **El servidor se niega a arrancar** y lo dice: `FATAL: JWT_SECRET is not set`. Y si tiene menos de **32 caracteres**, también se niega. Medido en `server.js`. |
| `SEED_ADMIN_PASSWORD` | Si la base está **vacía**, el arranque falla con «SEED_ADMIN_PASSWORD is required for an empty production database». En una base que ya tiene usuarios no hace falta. Medido en `db/database.js`. |

Las dos van **en el entorno, nunca en el código**, y nunca en un archivo que
entre al repositorio.

### 2.2 Sin estas, la función que dependen de ellas queda deshabilitada

No impiden arrancar: el sistema funciona y esa parte no.

| Variable | Qué deshabilita |
|---|---|
| `PII_ENCRYPTION_KEY` | Los caminos que escribirían datos personales en claro. El resto del sistema —fletes, facturación, nómina— sigue operando. Es una decisión deliberada: una clave que falta no puede detener la operación entera. |
| `KYC_BRIDGE_SECRET` | El puente del formulario público de clientes. |
| `QUOTE_BRIDGE_SECRET` | El puente de solicitudes de cotización del sitio. |
| `SUPPLIER_BRIDGE_SECRET` | El puente de registro de proveedores. |
| `REGISTRATION_CODE_SECRET` | El registro público con código de verificación. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_TO` | El correo: avisos, códigos de verificación, informes. |
| `CLOUDFLARE_ACCOUNT_ID` y las claves de R2 | El almacenamiento de archivos **y el respaldo automático**: sin él, `services/backup.js` responde «R2 no está configurado: no hay dónde buscar el respaldo». |

### 2.3 Opcionales, con valor por omisión

| Variable | Por omisión | Para qué |
|---|---|---|
| `DB_PATH` | `backend/db/glvconnect.sqlite` | Dónde vive la base. **Ver la sección 3.** |
| `LOG_PETICIONES` | `json` | Una línea por petición al terminar, con estado, duración, id y empresa. `off` lo apaga, para un servidor detrás de un proxy inverso que ya lleva su propio registro. |
| `ALLOWED_ORIGINS` / `CLIENT_ORIGIN` | vacío | Los orígenes que el navegador puede usar. En producción conviene fijarlo. |
| `GOS_TIMEZONE` | `America/Bogota` | La zona de la operación. |
| `FE_NUMERACION` | proveedor | Quién asigna el consecutivo de la factura electrónica. **Si se pone `PROPIA`, GOS numera con su propia resolución DIAN.** |
| `FE_DIAS_FUTURO_MAX` | — | Cuántos días hacia adelante se tolera una fecha de emisión. |
| `JWT_EXPIRES_IN` | — | Cuánto dura una sesión. |
| `GOS_PUERTO_POR_OMISION` | `SPRB` | **El puerto MARÍTIMO por omisión** —Buenaventura—, no el puerto TCP. Lo escribí primero en la fila del puerto del servidor y fui a comprobarlo: es la clase de confusión que en un documento de instalación cuesta una hora de alguien. |

---

## 3 · La base de datos · lo más importante de este documento

**Hoy la base es efímera si `DB_PATH` apunta dentro del contenedor.** El
arranque lo dice con todas las letras:

```
[DB] ACTION REQUIRED: mount a persistent disk at /data (a volume, a partition
     or a network mount). Without it the database lives inside the container
     and every redeploy wipes it.
```

En un servidor propio eso deja de ser un aviso y pasa a ser la primera cosa que
hay que resolver: **la base tiene que vivir en un disco que sobreviva al
reinicio y al reemplazo del proceso.**

Y el respaldo **no es copiar el archivo**. El sistema usa la API de respaldo en
línea de SQLite (`db.backup()`) justamente porque copiar los bytes de una base
caliente produce un archivo corrupto que **no se descubre hasta el día que hay
que restaurarlo**. Si el respaldo se va a hacer desde fuera (un `cron` del
sistema), tiene que usar `sqlite3 .backup` y no `cp`.

---

## 4 · Comprobaciones antes de encender

Las tres se pueden correr contra la base real y **solo leen**.

### 4.1 Cifras guardadas como texto

```
DB_PATH=/ruta/produccion.sqlite node herramientas/cifras-sucias.js --ejemplos 3
```

SQLite acepta una cadena en una columna numérica y la guarda como texto. Revisa
**1.499 columnas numéricas en 296 tablas** y devuelve 1 si encuentra algo. **Es
obligatoria si algún día se pasa a PostgreSQL**: allí cada valor de texto en una
columna numérica aborta la importación, y una sola fila sucia la deja a medias.

No corrige nada a propósito: «12,5» puede ser doce con cinco o ciento
veinticinco, y eso lo decide quien mire el documento.

### 4.2 Las migraciones de esquema que fallaron en silencio

El arranque imprime `[DB] ALTER RECHAZADO` por cada cambio de esquema que no se
pudo aplicar, con el SQL y el motivo. **Leer esas líneas en el primer arranque.**
Una columna que no se agregó produce un fallo mucho más tarde, lejos, con un
mensaje que no apunta a la causa.

### 4.3 Las cuentas sembradas sin contraseña recuperable

El arranque de una base nueva avisa:

> `GOS-259 · ATENCIÓN: se sembraron 7 cuentas ACTIVAS con una contraseña
> aleatoria que NO se imprime y nadie puede recuperar`

Y las nombra. **Antes de operar**, un administrador tiene que restablecerle la
contraseña a cada una o desactivar las que no se vayan a usar. Hasta entonces
existen, aparecen en las listas y nadie puede entrar a ellas.

### 4.4 La suite, en las tres zonas

```
cd backend
TZ=America/Bogota npm test
TZ=Asia/Tokyo     npm test
TZ=Etc/GMT+12     npm test
```

Las tres, no una. Este sistema ya tuvo **dos defectos que solo aparecen en
ciertas horas del día** —una factura fechada mañana a las 19:00 de Bogotá, y una
vigencia sembrada en el futuro a las 00:0x UTC— y ninguno se ve corriendo la
suite en una sola zona.

---

## 5 · Lo que NO puedo decidir yo

Seis decisiones. Las cuatro primeras hay que tomarlas **antes** de instalar.

1. **Sistema operativo y proveedor.** De esto depende cómo se instala Node, cómo
   se mantiene el proceso vivo y cómo se monta el disco de la base.

2. **Dónde vive la base y quién la respalda.** Ruta del disco persistente,
   destino del respaldo —¿el mismo R2 que hoy, o un disco del servidor?— y cada
   cuánto. Un respaldo que nadie ha restaurado nunca es una esperanza, no un
   respaldo: conviene probar una restauración antes de confiar en él.

3. **Dominio y certificados.** De ahí salen `ALLOWED_ORIGINS` y la configuración
   del proxy inverso.

4. **Cuántos procesos va a correr el servidor.** Con un solo proceso todo
   funciona como está. Con varios había una consecuencia, y **el trabajo ya está
   hecho (GOS-418)**: basta poner `RATE_LIMIT_ALMACEN=base`.

   **Lo que este punto decía de más, y se midió antes de corregirlo:** afirmaba
   que «el limitador de peticiones vive en la memoria del proceso» y de ahí
   deducía que el límite deja de proteger. Era cierto para los **doce
   limitadores de formulario** —cotización, proveedores, KYC, registro— y **no**
   para el **bloqueo del acceso**, que es la protección contra fuerza bruta y la
   que de verdad importa: su contador vive en la tabla `login_attempts`, no en
   memoria, así que ya era correcta con varios procesos. Quien leyera el párrafo
   anterior podía creer que las contraseñas quedaban desprotegidas, y no.

   **Cómo quedó.** El limitador tiene dos almacenes. Por omisión usa el de
   memoria —el de hoy, con su coste cero— y con `RATE_LIMIT_ALMACEN=base` usa
   una tabla compartida, el mismo mecanismo que el acceso ya usaba para este
   mismo problema; introducir Redis habría sido un servicio más que mantener a
   cambio de nada. Cada limitador lleva nombre porque dos comparten ventana y
   tope —KYC y cotización pública, 15 min y 10— y sin nombre se fundirían en un
   solo contador; con el almacén compartido, un limitador sin nombre **no
   arranca**, que es mejor que arrancar limitando mal.

   Probado con procesos de verdad: con el almacén en base dos limitadores
   comparten la cuenta, y con el de memoria **no** la comparten —esa segunda
   mitad es la que impide encenderlo por omisión y cobrarle una escritura por
   petición a quien corre un solo proceso—.

5. **¿SQLite o PostgreSQL?** Hoy es SQLite y funciona. Pasar a PostgreSQL **no
   es cambiar una cadena de conexión: es reescribir la capa de acceso a datos**
   —116 transacciones sincrónicas, y la asincronía se propaga por toda la
   pila—. Está medido en la sección 4.8 del expediente de migración. Si se
   quiere, conviene presupuestarlo como proyecto propio y no como un paso de
   esta instalación.

6. **¿GOS numera las facturas o las numera el proveedor?** Hoy las numera el
   proveedor. Poner `FE_NUMERACION=PROPIA` hace que GOS consuma consecutivos de
   **su** resolución DIAN, y un consecutivo gastado no se devuelve: se anula con
   nota crédito.

---

## 6 · Lo que este documento no cubre

- **La instalación concreta** —comandos de apt o dnf, unidad de systemd,
  configuración de nginx— porque depende de la decisión 1. En cuanto esté
  tomada, se escribe y se prueba.
- **La migración de los datos que haya hoy** en producción. Antes de moverlos
  hay que correr la comprobación 4.1 contra esa base, no contra esta.
- ~~El rendimiento con volumen real~~ **MEDIDO (GOS-301).** Ya no es una
  incógnita. `herramientas/volumen-de-un-anio.js` siembra una base nueva con el
  volumen de un año —tres empresas, un despacho y una factura por día hábil por
  empresa, su asiento con tres líneas, un anticipo de flete cada tres despachos
  y cuatro entradas de bitácora por despacho— y mide las consultas más pesadas.

  **Resultado con un año** (780 facturas, 260 asientos, 3.124 entradas de
  bitácora): **ninguna consulta pasa de 1,2 ms.**

  **Con diez años** (7.800 facturas, 31.204 de bitácora): la más lenta es la
  lista de la bitácora, **18 ms**; el balance de prueba del año, 7,5 ms; el
  resto por debajo de 2 ms.

  **El hallazgo que sí importa, y es una característica del sistema, no un
  defecto suelto:** el filtro de empresa escrito como `(? = 1 OR organization_id
  IS ?)` —la forma que este repositorio eligió para que falle cerrado por los
  parámetros y para que la detectora de fugas pueda leerlo— **impide usar el
  índice**. Comprobado con el plan de consulta:

  ```
  (? = 1 OR organization_id IS ?)   ->  SCAN audit_log + TEMP B-TREE FOR ORDER BY
  organization_id IS ?              ->  SEARCH audit_log USING INDEX idx_audit_org
  ```

  Son **162 consultas** en el sistema con esa forma. No se reescriben: el costo
  hoy son 18 ms en la tabla más grande, y cambiarlas sacrificaría la propiedad
  por la que se eligió esa forma. **Dónde empezará a doler:** la bitácora crece
  con cada acción, no con cada documento. A unas 780.000 filas —diez años de
  operación intensa— esa consulta estaría cerca de medio segundo por página.
  Cuando eso importe, la salida es escribir las dos ramas completas —con filtro
  y sin filtro— en vez de interpolar, para no perder ni el índice ni la lectura
  de la detectora.

  **Lo que esta medición NO cubre:** concurrencia, red, y el comportamiento con
  PostgreSQL. Y tiene ruido de orden —la página profunda de la bitácora sale más
  rápida que la primera porque corre después—: sirve el orden de magnitud y cómo
  crece, no la cifra exacta.
