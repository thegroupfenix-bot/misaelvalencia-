#!/usr/bin/env bash
# ─── GOS · instalador para la unidad propia ─────────────────────────────────
#
# Se corre UNA vez, como root, en la máquina nueva:
#
#   sudo DOMINIO=gos.suempresa.com bash despliegue/instalar.sh
#
# Qué hace, en orden: crea el usuario del servicio, prepara los directorios,
# genera los dos secretos, construye la aplicación, instala la unidad de
# arranque y el proxy, y deja el respaldo programado.
#
# QUÉ NO HACE, A PROPÓSITO:
#   · No pide el certificado. Eso necesita que el dominio ya apunte a la IP de
#     esta máquina, y lo dice al final con el comando exacto.
#   · No escribe ninguna credencial de Cloudflare, SMTP ni nada parecido. Esas
#     se agregan a mano en /etc/gos/gos.env después, y el archivo ya queda con
#     permisos restringidos.
#   · No programa el respaldo con un temporizador: la propia aplicación ya lo
#     programa. Ver el paso 8.
#   · No toca la base si ya existe. Se puede volver a correr para actualizar.
#
# LO QUE ESTÁ VERIFICADO: la sintaxis del guion con `bash -n`, y la unidad y el
# proxy que instala con `systemd-analyze verify` y `nginx -t`. Lo que NO se pudo
# correr de punta a punta es el guion mismo: el contenedor donde se escribió no
# tiene systemd ni permite crear usuarios del sistema. Al correrlo la primera
# vez hay que leer lo que imprime, que va narrando cada paso.

set -euo pipefail

# ─── Lo que hay que decirle ────────────────────────────────────────────────
DOMINIO="${DOMINIO:-}"
if [[ -z "$DOMINIO" ]]; then
  echo "FALTA EL DOMINIO. Córralo así:" >&2
  echo "  sudo DOMINIO=gos.suempresa.com bash $0" >&2
  echo >&2
  echo "Si todavía no tiene dominio, consígalo antes: sin él no hay" >&2
  echo "certificado, y sin certificado el navegador avisa que el sitio no es" >&2
  echo "seguro y deshabilita funciones que GOS usa." >&2
  exit 1
fi

[[ $EUID -eq 0 ]] || { echo "Córralo con sudo: crea un usuario del sistema y escribe en /etc." >&2; exit 1; }

ORIGEN="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # .../glv-connect
DESTINO=/opt/gos/glv-connect
DATOS=/var/lib/gos
RESPALDOS=/var/backups/gos
ENTORNO=/etc/gos/gos.env

echo "═══ GOS · instalación en $DOMINIO"
echo "    origen:  $ORIGEN"
echo "    destino: $DESTINO"
echo

# ─── 1 · Node ──────────────────────────────────────────────────────────────
# La versión la exige `backend/package.json`: 18 o superior. Se comprueba antes
# de nada: si falla acá, falla con un mensaje claro en vez de a mitad de camino.
command -v node >/dev/null || { echo "Node no está instalado. En Ubuntu:"; echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs"; exit 1; }
NODE_BIN="$(command -v node)"
NODE_MAYOR="$(node -p 'process.versions.node.split(".")[0]')"
(( NODE_MAYOR >= 18 )) || { echo "Node $NODE_MAYOR es muy viejo; GOS necesita 18 o superior."; exit 1; }
echo "✓ Node $(node -v) en $NODE_BIN"

# ─── 2 · El usuario del servicio ───────────────────────────────────────────
# Sin shell y sin carpeta personal: no es una cuenta para entrar, es una
# identidad para que el proceso no corra como root.
if ! id -u gos >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin gos
  echo "✓ usuario del sistema 'gos' creado"
else
  echo "✓ usuario 'gos' ya existía"
fi

# ─── 3 · Directorios ───────────────────────────────────────────────────────
install -d -o gos -g gos -m 750 "$DATOS" "$RESPALDOS"
install -d -o root -g root -m 755 /opt/gos
install -d -o root -g gos  -m 750 /etc/gos
echo "✓ directorios listos"

# ADVERTENCIA QUE IMPORTA MÁS QUE EL RESTO DEL GUION. Si $DATOS no está en un
# disco que sobreviva al reinicio, SQLite crea una base nueva y vacía ahí cada
# vez que la máquina arranca, y el sistema levanta «bien», sin un solo error,
# con cero datos. Es el defecto más caro posible y no avisa.
if ! findmnt -T "$DATOS" -no SOURCE | grep -qv '^overlay\|^tmpfs'; then
  echo
  echo "⚠ ATENCIÓN: $DATOS no parece estar en un disco persistente."
  echo "  Compruebe con:  findmnt -T $DATOS"
  echo "  Si es tmpfs o overlay, la base se BORRA en cada reinicio y nadie avisa."
  echo "  Monte el disco ahí antes de seguir, o cambie DATOS en este guion."
  echo
  read -r -p "  ¿Seguir de todos modos? (escriba: si) " r
  [[ "$r" == "si" ]] || exit 1
fi

# ─── 4 · El código ─────────────────────────────────────────────────────────
rsync -a --delete \
  --exclude node_modules --exclude .git --exclude 'backend/db/*.sqlite*' \
  "$ORIGEN/" "$DESTINO/"
chown -R root:gos "$DESTINO"
echo "✓ código copiado"

echo "  instalando dependencias del backend…"
( cd "$DESTINO/backend" && npm ci --omit=dev --silent )

echo "  construyendo la aplicación…"
# El backend sirve la aplicación desde backend/public, así que se construye ahí.
( cd "$DESTINO/frontend" && npm ci --silent && VITE_API_URL= npx vite build --outDir "$DESTINO/backend/public" --emptyOutDir )
chown -R root:gos "$DESTINO/backend/public"
echo "✓ aplicación construida"

# ─── 5 · Los dos secretos ──────────────────────────────────────────────────
#
# SE GENERAN UNA SOLA VEZ Y NUNCA SE REGENERAN. En particular
# PII_ENCRYPTION_KEY: con esa llave se cifran los datos personales, así que
# cambiarla deja ILEGIBLE todo lo ya guardado, sin forma de recuperarlo. Por eso
# el guion sólo escribe el archivo si no existe, y si existe no lo toca.
if [[ ! -f "$ENTORNO" ]]; then
  JWT="$(node -e 'console.log(require("crypto").randomBytes(48).toString("base64url"))')"
  PII="$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
  SEED="$(node -e 'console.log(require("crypto").randomBytes(12).toString("base64url"))')"
  umask 077
  cat > "$ENTORNO" <<EOF
# GOS · entorno del servidor. Generado el $(date -Iseconds).
#
# ESTE ARCHIVO ES SECRETO. Nunca se copia al repositorio ni se manda por correo.
# Si lo pierde, JWT_SECRET se puede cambiar —todo el mundo tiene que volver a
# entrar— pero PII_ENCRYPTION_KEY NO: sin ella, los datos personales cifrados no
# se pueden volver a leer. Guarde una copia de esa línea donde guarda las cosas
# importantes de la empresa.
NODE_ENV=production
PORT=8080
GOS_TIMEZONE=America/Bogota
DB_PATH=$DATOS/gos.sqlite
ALLOWED_ORIGINS=https://$DOMINIO
JWT_SECRET=$JWT
PII_ENCRYPTION_KEY=$PII
SEED_ADMIN_PASSWORD=$SEED

# ─── Se agregan a mano cuando los tenga ───────────────────────────────────
# Respaldo fuera del sitio (Cloudflare R2). SIN ESTO NO HAY RESPALDO REMOTO, y
# con el servidor en la oficina es lo único que sobrevive a un incendio o un robo.
# CLOUDFLARE_ACCOUNT_ID=
# R2_API_TOKEN=
# R2_BUCKET_NAME=
# R2_ACCESS_KEY_ID=
# R2_SECRET_ACCESS_KEY=
# R2_ENDPOINT=
#
# Correo saliente (avisos a clientes y agentes).
# SMTP_HOST=
# SMTP_USER=
# SMTP_PASS=
# MAIL_FROM=
#
# Con más de un proceso de node, descomente esto para que el límite de
# peticiones se comparta entre ellos (GOS-418):
# RATE_LIMIT_ALMACEN=base
EOF
  chown root:gos "$ENTORNO"; chmod 640 "$ENTORNO"
  echo "✓ secretos generados en $ENTORNO (permisos 640, dueño root:gos)"
  echo
  echo "  ┌─ LA PRIMERA CONTRASEÑA DEL ADMINISTRADOR ─────────────────────┐"
  echo "  │  usuario:    mvalencia"
  echo "  │  contraseña: $SEED"
  echo "  └───────────────────────────────────────────────────────────────┘"
  echo "  Anótela ahora y CÁMBIELA al primer ingreso. No se vuelve a imprimir."
  echo
else
  echo "✓ $ENTORNO ya existía — NO se tocó (cambiar PII_ENCRYPTION_KEY haría ilegibles los datos cifrados)"
fi

# ─── 6 · La unidad de arranque ─────────────────────────────────────────────
sed "s|__RUTA_DE_NODE__|$NODE_BIN|" "$DESTINO/despliegue/gos.service" > /etc/systemd/system/gos.service
systemd-analyze verify /etc/systemd/system/gos.service
systemctl daemon-reload
systemctl enable gos >/dev/null
systemctl restart gos
sleep 4
systemctl is-active --quiet gos || { echo "El servicio NO quedó activo. Mire: journalctl -u gos -n 50"; exit 1; }
echo "✓ servicio activo"

# Se comprueba que RESPONDE, no sólo que el proceso existe: un proceso vivo que
# no contesta es el defecto que este proyecto viene cerrando todo el tiempo.
curl -fsS --max-time 10 http://127.0.0.1:8080/health | grep -q '"ok":true' \
  || { echo "El servicio está activo pero /health no responde ok. Mire: journalctl -u gos -n 50"; exit 1; }
echo "✓ /health responde ok"

# ─── 7 · El proxy ──────────────────────────────────────────────────────────
command -v nginx >/dev/null || { echo "nginx no está. Instálelo: apt-get install -y nginx"; exit 1; }
sed "s|__DOMINIO__|$DOMINIO|g" "$DESTINO/despliegue/gos.nginx.conf" > /etc/nginx/sites-available/gos

# IPv6: si el sistema no la tiene, nginx se NIEGA a arrancar con
# «Address family not supported by protocol». Se comenta sola en vez de dejar
# al instalador adivinando por qué no levanta.
if [[ ! -f /proc/net/if_inet6 ]]; then
  sed -i 's|^\( *\)listen \[::\]|\1# listen [::]|' /etc/nginx/sites-available/gos
  echo "  (sin IPv6 en este sistema: las líneas listen [::] quedaron comentadas)"
fi

ln -sf /etc/nginx/sites-available/gos /etc/nginx/sites-enabled/gos
rm -f /etc/nginx/sites-enabled/default
echo "✓ proxy instalado (el certificado todavía no: ver el paso final)"

# ─── 8 · El respaldo ───────────────────────────────────────────────────────
#
# NO SE PROGRAMA ACÁ, Y ÉSTA ES LA PARTE QUE CORREGÍ MIDIENDO. Mi primera
# versión de este guion instalaba un temporizador de systemd para las 2 de la
# mañana. Sobra: `server.js` ya llama a `backup.scheduleDailyBackup()` al
# arrancar, que programa exactamente eso. Un temporizador aparte habría corrido
# un SEGUNDO respaldo contra la misma base al mismo tiempo.
#
# (Y la función que mi guion iba a llamar —`respaldarAhora`— ni siquiera
# existe: la inventé. El temporizador habría fallado todas las noches, que es
# la peor forma de este defecto porque parece configurado.)
#
# Así que acá sólo se COMPRUEBA en qué estado quedó el programador, que es lo
# que de verdad hace falta saber.
if grep -qE '^\s*CLOUDFLARE_ACCOUNT_ID=.+' "$ENTORNO" 2>/dev/null; then
  if journalctl -u gos -n 200 --no-pager 2>/dev/null | grep -q "Backup scheduler skipped"; then
    echo "⚠ el respaldo NO quedó programado aunque hay credenciales: mire journalctl -u gos"
  else
    echo "✓ el respaldo diario lo programa la propia aplicación (2:00 Bogotá)"
  fi
else
  echo "⚠ SIN RESPALDO REMOTO: faltan las credenciales de Cloudflare R2 en $ENTORNO."
  echo "  La aplicación lo dice en su bitácora: «Backup scheduler skipped — R2 not configured»."
  echo "  Con el servidor en la oficina esto no es un detalle: es lo único que"
  echo "  sobrevive a un incendio, una inundación o un robo."
fi

# ─── Lo que falta, con el comando exacto ───────────────────────────────────
cat <<EOF

═══ INSTALADO. Faltan dos cosas que necesitan el dominio apuntando acá.

1 · EL CERTIFICADO. Primero confirme que el dominio llega a esta máquina:
      dig +short $DOMINIO
    Tiene que devolver la IP pública de este servidor. Cuando así sea:
      sudo certbot --nginx -d $DOMINIO
    Y después de comprobar que https://$DOMINIO carga bien, descomente la línea
    de Strict-Transport-Security en /etc/nginx/sites-available/gos y recargue:
      sudo nginx -t && sudo systemctl reload nginx

2 · EL RESPALDO FUERA DEL SITIO. Agregue las credenciales de Cloudflare R2 a
    $ENTORNO y reinicie:  sudo systemctl restart gos
    Con el servidor en la oficina, es lo único que sobrevive a un incendio, una
    inundación o un robo. Y pruebe UNA restauración antes de confiar en él: un
    respaldo que nadie restauró nunca es una esperanza, no un respaldo.

Para mirar cómo va:   systemctl status gos    ·    journalctl -u gos -f
EOF
