# Instalación de GOS en la unidad propia

**Escrito el 2026-12-14**, cuando el dueño decidió servidor en su oficina y pidió
tiempo para fijar el segundo operador y conseguir la unidad.

Este documento es para esa espera: **qué pedirle al operador y qué debe tener la
máquina**, para que el día que llegue la instalación sea un comando y no una
semana de descubrimientos.

---

## 1 · Lo que hay que pedirle al operador

### IP fija, en plan empresarial

Es lo que más veces bloquea un servidor en oficina. Con IP dinámica, cada vez
que el operador la rota el nombre de dominio deja de apuntar al servidor y
**nadie puede entrar** hasta que alguien actualice el registro a mano.

Pregunte literalmente: *«¿el plan incluye dirección IP pública fija?»*. Si la
respuesta es «IP pública» sin la palabra **fija**, no sirve.

### Que los puertos 80 y 443 lleguen al servidor

Varios operadores residenciales en Colombia los bloquean, y algunos planes
empresariales también salen con CGNAT, donde la dirección «pública» se comparte
y no se pueden abrir puertos. Sin el 80 **no se puede emitir ni renovar el
certificado**; sin el 443 no hay https.

Pregunte: *«¿el servicio tiene CGNAT, o la IP es enrutable y puedo publicar los
puertos 80 y 443?»*.

### El detalle del segundo operador que casi siempre se escapa

Dos enlaces le dan respaldo de **conexión**, pero no sirven de nada si la
**dirección pública no sigue al enlace que queda vivo**. Si el primario cae y el
secundario tiene otra IP, GOS está encendido y funcionando y aun así nadie llega
por su nombre de dominio.

Hay tres formas de resolverlo, en orden de simplicidad:

1. **Un enrutador con conmutación por falla y una sola IP** publicada por el
   operador principal — es lo que hay que preguntarle a quien venda el equipo.
2. **DNS con tiempo de vida corto** y un proceso que cambie el registro al caer
   el enlace. Funciona, pero hay un hueco de minutos mientras propaga.
3. **Un túnel** (por ejemplo Cloudflare Tunnel) que publica el servicio sin
   depender de la IP de ningún operador. Es lo que menos depende de ellos, y
   además quita la necesidad de abrir puertos y de IP fija.

**Si el operador no puede darle IP fija sin CGNAT, la opción 3 lo resuelve
entero.** Vale la pena tenerla en el bolsillo antes de negociar.

### Subida, no bajada

Miami y Brasil van a entrar a GOS **por la subida** de su oficina, que en casi
todos los planes colombianos es el número chico. Pregunte por el ancho de banda
**de subida**, no por el de bajada que es el que anuncian.

Para dar una referencia medida: la aplicación completa pesa **3,1 MB** y se
descarga **una sola vez** por navegador, porque los recursos llevan el hash en el
nombre y quedan en caché. Lo de todos los días son peticiones de datos, que son
pequeñas. No necesita mucha subida; necesita que sea **estable**.

---

## 2 · Lo que debe tener la máquina

| Qué | Mínimo | Por qué ese número |
|---|---|---|
| Sistema | **Ubuntu Server 24.04 LTS** | Es para lo que están escritos la unidad de arranque y el proxy, y se verificaron contra el nginx 1.24 que trae ese sistema. |
| Node | **18 o superior** | Lo exige `backend/package.json`. El instalador lo comprueba antes de nada. |
| Disco | Cualquiera, pero **persistente** | La base recién sembrada pesa 4 MB con sus 301 tablas. El tamaño no es el problema: el problema es que sobreviva al reinicio. Ver la advertencia de abajo. |
| Memoria | 2 GB bastan | Un proceso de node y SQLite. Con 4 GB sobra cómodo. |
| Respaldo | **Fuera del edificio** | Ver la sección 4. Con el servidor en la oficina esto deja de ser buena práctica. |
| Energía | **UPS** | Un corte de luz deja a las tres empresas sin el sistema. Y un corte en mitad de una escritura es justamente lo que el respaldo tiene que poder reparar. |

### La advertencia que importa más que todas las demás

Si el directorio de la base **no está en un disco que sobreviva al reinicio**,
SQLite crea una base nueva y vacía ahí cada vez que la máquina arranca, y GOS
levanta **«bien»**, sin un solo error, **con cero datos**.

Es el defecto más caro posible y no avisa. Por eso el instalador lo comprueba con
`findmnt` y **se detiene a preguntar** si el punto de montaje parece temporal, y
por eso la unidad de arranque lleva `RequiresMountsFor`: si el disco no está
montado, el servicio **no arranca** en vez de arrancar sobre el vacío.

---

## 3 · El orden de los pasos, el día que llegue

```bash
# 1 · En la máquina nueva, como root
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx certbot python3-certbot-nginx git rsync

# 2 · Traer el código
sudo git clone -b main https://github.com/thegroupfenix-bot/misaelvalencia- /srv/gos-fuente
cd /srv/gos-fuente/glv-connect

# 3 · Instalar — un comando
sudo DOMINIO=gos.suempresa.com bash despliegue/instalar.sh
```

El instalador imprime, al terminar, **la primera contraseña del administrador** y
los dos pasos que faltan. Anote esa contraseña: no se vuelve a imprimir.

### Lo que el instalador hace, en orden

Comprueba Node · crea el usuario del servicio `gos`, sin shell · prepara los
directorios y **verifica que el de la base sea persistente** · copia el código e
instala dependencias · construye la aplicación · **genera los dos secretos una
sola vez** · instala la unidad de arranque y la verifica · levanta el servicio y
comprueba que `/health` **responda**, no sólo que el proceso exista · instala el
proxy, comentando IPv6 si el sistema no la tiene · y reporta en qué estado quedó
el respaldo.

### Y los dos pasos que quedan, porque necesitan el dominio

```bash
dig +short gos.suempresa.com          # tiene que devolver la IP del servidor
sudo certbot --nginx -d gos.suempresa.com
# después de comprobar que https carga, descomentar Strict-Transport-Security
sudo nginx -t && sudo systemctl reload nginx
```

---

## 4 · El respaldo, que con servidor propio cambia de categoría

En un servidor alquilado, el respaldo fuera del sitio es buena práctica. **En su
oficina es lo único que sobrevive** a un incendio, una inundación o un robo: se
llevan el servidor y cualquier copia que esté al lado.

El conector a **Cloudflare R2 ya está construido** y sólo espera credenciales en
`/etc/gos/gos.env`. Mientras falten, la aplicación lo dice en su bitácora:
`Backup scheduler skipped — R2 not configured`.

**Y pruebe una restauración antes de confiar en él.** Un respaldo que nadie
restauró nunca es una esperanza, no un respaldo — por eso el sistema trae
`ensayarRestauracion`.

---

## 5 · Qué está verificado de este paquete y qué no

Lo digo con precisión porque la diferencia importa.

**Verificado de verdad, con la herramienta corriendo:**

- La unidad de arranque pasa `systemd-analyze verify` **sin advertencias**.
- El proxy pasa `nginx -t` con nginx 1.24: *«test is successful»*, con
  certificado de prueba en su sitio y con las líneas de IPv6 comentadas.
- La sintaxis del instalador, con `bash -n`.
- **La aplicación se construye**: 3,1 MB, `index.html` más recursos con hash.
- **El servidor arranca en modo producción y sirve la aplicación completa**: el
  `index.html` real de 3.003 bytes —no el de 93 que trae el repositorio— y los
  recursos con hash en 200.
- **Se entra con usuario y contraseña** y las rutas de datos responden con la
  sesión abierta: clientes, cuentas contables, conceptos de retención y sedes.

**NO verificado, y hay que mirarlo la primera vez:**

- El guion de instalación **de punta a punta**. El contenedor donde se escribió
  no tiene systemd ni permite crear usuarios del sistema. Léalo mientras corre:
  va narrando cada paso y se detiene donde algo no cuadre.
- El **certificado real**. Necesita el dominio apuntando a la máquina, que es
  justo lo que falta.
- El **respaldo a R2**, que necesita las credenciales.

### Cinco defectos míos que estas verificaciones encontraron

Los dejo escritos porque son la razón de haber instalado las herramientas en vez
de entregar los archivos leídos por encima:

1. **`StartLimitIntervalSec` en la sección equivocada.** En `[Service]` systemd
   la ignora: el freno contra un bucle de reinicios estaba escrito y no frenaba
   nada.
2. **Mi arreglo de lo anterior agregó sin quitar**, así que el defecto seguía
   ahí. Lo vi porque volví a verificar en vez de darlo por hecho.
3. **`http2 on;` no existe en nginx 1.24**, que es la de Ubuntu 24.04. `nginx -t`
   habría fallado en la máquina y la instalación se habría atascado ahí.
4. **IPv6**: sin ella, nginx se **niega a arrancar**. Ahora el instalador lo
   detecta y comenta esas líneas solo.
5. **Inventé el nombre de la función del respaldo.** `respaldarAhora` no existe.
   El temporizador habría fallado todas las noches a las 2 — la peor forma,
   porque parece configurado. Y al buscar el nombre real apareció que **el
   temporizador sobraba entero**: la aplicación ya programa su propio respaldo
   diario, así que systemd habría corrido un segundo contra la misma base.
