#!/usr/bin/env bash
# GOS-321 · La puerta de calidad COMPLETA, las dos suites.
#
# POR QUÉ EXISTE
#
# GOS-320 encontró que el repositorio tiene DOS árboles de pruebas y yo corría
# uno solo: `glv-connect/backend/tests/` con `npm test`, y nada de
# `tests/*.test.mjs` en la raíz. Reporté muchos ciclos «4.436 pruebas, 0 fallas»
# como si fuera el cuadro completo, y no lo era.
#
# Un punto ciego que depende de que alguien se acuerde vuelve. Esto lo convierte
# en un comando.
#
# QUÉ CORRE Y QUÉ NO, dicho acá y no en la cabeza de nadie
#
#   1. La suite del backend, en las TRES zonas horarias. Es la que atrapa los
#      defectos de reloj: una prueba que calcula «hoy» en UTC falla cinco horas
#      de cada día en Bogotá, y eso ya pasó.
#   2. Las pruebas de la raíz que NO necesitan navegador.
#
# Lo que NO corre, con su motivo:
#
#   3. Las de navegador (`*-browser.test.mjs`), desde GOS-343.
#
# LO QUE DECÍA ESTE ENCABEZADO Y ERA FALSO
#
# Decía que las de navegador «necesitan un build servido y un paquete de
# Playwright que este entorno expone con otro nombre», y por eso no corrían. Lo
# primero es un comando y lo segundo son dos variables. El precio de esa frase:
# TRES de las ocho estaban rojas y nadie lo sabía, sobre las páginas PÚBLICAS
# que ve el cliente. Dos eran defectos de verdad y se cerraron en GOS-343.
#
# Lo que NO corre hoy: nada. Las tres suites corren.
#
# LAS DOS QUE FALLAN HOY, NOMBRADAS Y NO SILENCIADAS
#
# `playwright-pwa` y `pwa-install-behavior` fallan desde antes de este trabajo,
# por motivos medidos en GOS-320 —resolución de módulo ESM desde la raíz, y una
# afirmación real sobre el mensaje de instalación—. Leen `index.html` de la raíz,
# que este trabajo no toca.
#
# Se EXCLUYEN POR NOMBRE, nunca por conteo. Con un número, el día que una tercera
# empiece a fallar el total sigue cuadrando y nadie se entera; con nombres, una
# que falle de más se ve, y una que se arregle hace fallar esta puerta y obliga a
# sacarla de la lista. Las dos cosas son lo que se quiere.
set -u

# La raíz se deduce de dónde está este guion, y se puede forzar con GOS_RAIZ.
#
# La perilla NO es un adorno: dos veces quise probar las ramas de esta puerta
# copiándola al cuaderno de notas, la raíz dejó de resolver, y las tres variantes
# salieron rojas POR LA RAZÓN EQUIVOCADA —cero pruebas encontradas— en vez de por
# lo que yo quería medir. Un guion que solo funciona desde su propio sitio no se
# puede probar sin moverlo, y lo que no se puede probar no se sabe si sirve.
RAIZ="${GOS_RAIZ:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)}"
BACK="$RAIZ/glv-connect/backend"

# GOS-351 · LA PUERTA SE PARA EN LA RAÍZ, PASE LO QUE PASE.
#
# El defecto: `correr_node_test` ejecuta `node --test <archivo>` sin cambiar de
# directorio, y varias pruebas de la raíz leen con rutas RELATIVAS
# (`.cpanel.yml`, `.htaccess`). Así que el veredicto dependía de DESDE DÓNDE se
# lanzara la puerta: lanzada desde la raíz, verde; lanzada desde `glv-connect`,
# `deploy-htaccess` se cae con ENOENT y la puerta sale ROJA sin que el código
# tenga nada malo.
#
# Un veredicto que cambia según el directorio del que lo llamaron no es un
# veredicto: es ruido que enseña a desconfiar de la puerta, y una puerta en la
# que no se confía se termina ignorando. Peor aún en la otra dirección —el día
# que `.htaccess` SÍ pierda su política, una corrida lanzada desde el sitio
# equivocado lo reportaría igual que hoy y nadie sabría distinguirlo.
#
# Lo reproduje antes de tocar nada: `node --test ../tests/deploy-htaccess.test.mjs`
# desde `glv-connect` falla con «ENOENT: .cpanel.yml», y desde la raíz pasa.
#
# Todas las demás rutas del guion ya son absolutas y salen de `$RAIZ`, así que
# esto no cambia nada más.
# ─── GOS-373 · EL AYUDANTE SE RESUELVE ANTES DE MOVERSE, Y SU AUSENCIA ABORTA ─
#
# El defecto que cierra, y lo introduje yo en GOS-351 al agregar el `cd` de
# arriba: la línea que carga el ayudante usaba una ruta RELATIVA
# --`$(dirname "${BASH_SOURCE[0]}")`--, y cuando la puerta se lanza como
# `bash herramientas/puerta-de-calidad.sh` desde `glv-connect/backend`, ese
# dirname vale «herramientas», que después del `cd` se resuelve contra la RAÍZ
# del repositorio, donde no hay ninguna carpeta `herramientas`. El ayudante no
# cargaba.
#
# Qué pasaba entonces: `correr_node_test` quedaba sin definir, así que las
# etapas 2 y 3 --pruebas de la raíz y de navegador-- devolvían 127 y la puerta
# las contaba ROJAS. Es decir que FALLABA CERRADO, que es la dirección buena,
# pero por suerte y no por diseño: `set -u` no ve una función que falta. Y una
# puerta que se pone roja por un motivo ajeno al código es peor que una lenta,
# porque enseña a no mirar el rojo.
#
# Dos cambios: la ruta se vuelve ABSOLUTA antes de cualquier `cd`, y si el
# ayudante no está la puerta ABORTA diciéndolo. Un instrumento al que le falta
# una pieza no da un veredicto peor: no da ninguno, y tiene que decirlo.
HERRAMIENTAS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$RAIZ" || { echo "No se pudo entrar a la raíz del repositorio: $RAIZ"; exit 1; }
if [ ! -r "$HERRAMIENTAS/veredicto-node-test.sh" ]; then
  echo "PUERTA ROJA — falta el ayudante del veredicto: $HERRAMIENTAS/veredicto-node-test.sh"
  echo "Sin él, 'correr_node_test' no existe y las etapas 2 y 3 se reportarían rojas por un motivo ajeno al código."
  exit 1
fi
# shellcheck source=veredicto-node-test.sh
. "$HERRAMIENTAS/veredicto-node-test.sh"
if ! declare -F correr_node_test >/dev/null; then
  echo "PUERTA ROJA — el ayudante cargó pero no define 'correr_node_test'."
  exit 1
fi
FALLAS=0

# ─── UN SOLO CORRIDO A LA VEZ ───────────────────────────────────────────────
#
# GOS-324 · Lancé tres corridas de esta puerta encimadas sin darme cuenta, y las
# tres se quedaron pegadas en la primera zona horaria: nueve procesos de prueba
# compitiendo por la misma máquina. Desde afuera **parecía que la puerta se
# colgaba**, y el diagnóstico equivocado habría sido «la puerta no sirve».
#
# El cerrojo no es comodidad: una herramienta de medición que se vuelve lenta
# cuando se la usa de más se lee como una herramienta rota, y entonces se deja
# de usar. Se avisa con el número del proceso que ya corre, para poder mirarlo
# en vez de adivinar.
CERROJO="${TMPDIR:-/tmp}/gos-puerta-de-calidad.lock"
if ! mkdir "$CERROJO" 2>/dev/null; then
  otro="$(cat "$CERROJO/pid" 2>/dev/null || echo desconocido)"
  if [ "$otro" != "desconocido" ] && kill -0 "$otro" 2>/dev/null; then
    echo "YA HAY UNA PUERTA CORRIENDO (proceso $otro)."
    echo "Dos corridas a la vez se estorban y parecen colgadas. Espere a que"
    echo "termine, o deténgala."
    exit 2
  fi
  # El cerrojo quedó de una corrida muerta: se limpia y se sigue. Un cerrojo
  # que sobrevive a su dueño bloquea para siempre, que es peor que no tenerlo.
  echo "  (había un cerrojo de una corrida que ya no existe; se limpió)"
  rm -rf "$CERROJO" && mkdir "$CERROJO" || { echo "no se pudo tomar el cerrojo"; exit 2; }
fi
echo $$ > "$CERROJO/pid"
trap 'rm -rf "$CERROJO"' EXIT INT TERM

# ─── UN VERDE SOBRE CÓDIGO QUE SE MOVIÓ NO ES UN VERDE ──────────────────────
#
# GOS-328 · Una corrida dio «Bogota 4455» y «Tokyo 4460»: las dos zonas midieron
# CÓDIGO DISTINTO, porque yo agregué pruebas mientras la puerta corría. Las
# cifras distintas fueron la evidencia; sin ellas, el verde habría pasado por
# bueno.
#
# Una corrida que atraviesa un cambio no valida ninguno de los dos estados: ni el
# de antes, porque no terminó sobre él, ni el de después, porque no empezó ahí.
#
# Así que se anota la huella del árbol al empezar y se compara al terminar. No
# bloquea el trabajo —se puede seguir programando mientras corre—, pero el
# veredicto dice sobre qué se pronunció, y si el árbol se movió, lo dice y la
# puerta queda roja.
HUELLA_INICIAL="$( (cd "$RAIZ" && git rev-parse HEAD 2>/dev/null; \
                   cd "$RAIZ" && git status --porcelain 2>/dev/null) | md5sum | cut -d' ' -f1)"

# ─── GOS-378 · UN ROJO TIENE QUE DECIR QUE PRUEBA FALLO ─────────────────────
#
# Esta etapa se quedaba SOLO con los conteos y tiraba el resto, asi que un rojo
# informaba que algo paso y nada mas. Hoy me costo cuatro rondas de busqueda a
# ciegas --descartando diecisiete archivos de prueba uno por uno-- para algo que
# la propia salida sabia desde el primer segundo. Al final el nombre lo tuvo que
# dar GitHub, no la puerta.
#
# Un instrumento que dice «hay algo mal» sin decir donde obliga a repetir el
# trabajo que acaba de hacer. El conteo se conserva igual --es el veredicto-- y
# la salida completa queda en un archivo para poder mirar el detalle que no cabe.
echo "═══ 1 · Suite del backend, tres zonas horarias"
for z in America/Bogota Asia/Tokyo Etc/GMT+12; do
  printf '  %-16s ' "$z"
  cruda="${TMPDIR:-/tmp}/gos-suite-$(echo "$z" | tr '/+' '--').log"
  (cd "$BACK" && TZ="$z" npm test > "$cruda" 2>&1)
  salida="$(grep -E '^# (pass|fail)' "$cruda" | tr '\n' ' ')"
  echo "$salida"
  case "$salida" in
    *"# fail 0"*) ;;
    *)
      FALLAS=$((FALLAS + 1))
      echo "  ↑ ROJO en $z"
      grep -E '^not ok [0-9]+' "$cruda" | head -20 | sed 's/^/      /'
      echo "      (salida completa: $cruda)"
      ;;
  esac
done

echo
echo "═══ 2 · Pruebas de la raíz que no necesitan navegador"
# Preexistentes, con su motivo en GOS-320. Por NOMBRE, no por conteo.
#
# GOS-322 · La lista está VACÍA porque otra línea de trabajo borró las dos que
# fallaban, reemplazándolas por comprobaciones de navegador. O sea que la
# exención se venció sola el mismo día que la escribí.
#
# Se deja la lista, vacía, y no se borra el mecanismo: el día que aparezca otra
# falla preexistente hay dónde nombrarla con su motivo, en vez de la tentación de
# eximirla por conteo.
PREEXISTENTES=""

# ─── UNA EXENCIÓN QUE NOMBRA ALGO QUE YA NO EXISTE TAMBIÉN TAPA ─────────────
#
# El mismo día que escribí la lista, las dos que nombraba desaparecieron. Una
# exención que apunta a un archivo borrado no hace daño hoy, pero mañana alguien
# lee «playwright-pwa está exenta» y cree que existe y que se revisó.
#
# Así que se comprueba: cada nombre de la lista tiene que corresponder a una
# prueba que de verdad está ahí.
for p in $PREEXISTENTES; do
  if [ ! -f "$RAIZ/tests/$p.test.mjs" ]; then
    echo "  La exención nombra «$p» y esa prueba ya no existe: quítela de la lista."
    FALLAS=$((FALLAS + 1))
  fi
done

# ─── UNA PUERTA QUE NO ENCONTRÓ NADA NO ESTÁ VERDE ──────────────────────────
#
# Si el patrón no casa ningún archivo, el bucle de abajo corre UNA VEZ con el
# literal `*.test.mjs` —así funciona el intérprete—, `node --test` no encuentra
# nada, informa «0 fallas», y la puerta diría VERDE habiendo medido CERO.
#
# Lo encontré saboteando mi propia puerta: moví el guion de sitio, la ruta
# quedó mal, y dijo verde con una sola línea que decía «*». Una puerta que pasa
# cuando no midió nada es peor que no tener puerta, porque da permiso.
#
# Así que primero se cuenta. Y se cuentan DOS cosas por separado, que es la
# corrección que me faltaba:
#
#   · las que esta puerta de verdad corre —las que no son de navegador—, porque
#     ésas son las que su verde respalda;
#   · y el TOTAL, porque las de navegador no las corre nadie acá y si
#     desaparecieran, un piso puesto sobre las cuatro que sí corren las dejaría
#     irse sin que nada avise.
#
# Mi primera versión contaba las doce y exigía cuatro: habría dado verde con las
# ocho de navegador borradas. Un piso sobre el total equivocado es un piso que no
# sostiene nada.
#
# ─── GOS-393 · EL PISO SE QUEDO EN LA MITAD DE LA REALIDAD ───────────────────
#
# El defecto que cierra, y es el MISMO PATRON que GOS-391 y GOS-392 encontraron
# en otras guardas, esta vez dentro de la propia puerta: estos numeros se
# escribieron cuando habia 12 pruebas en la raiz. Hoy hay 27. O sea que QUINCE
# podian desaparecer y la puerta seguia dando su piso por bueno.
#
# El comentario de arriba decia «son pisos, no numeros exactos: agregar pruebas
# no debe romper la puerta, perderlas si». La intencion es correcta. Pero un piso
# que vale la mitad de la realidad no detecta perder la mitad: solo detecta
# perderlo TODO.
#
# Se cambia por un trinquete de dos sentidos, como los de GOS-391 y GOS-392:
#   · menos de lo registrado -> la puerta se pone ROJA (se perdieron pruebas);
#   · mas de lo registrado  -> la puerta AVISA y pide subir el numero, sin
#     ponerse roja, para que agregar una prueba no bloquee el trabajo pero
#     tampoco pase inadvertido.
#
# Asi el numero no puede volver a quedarse atras en silencio, que es lo unico que
# la version anterior permitia.
REGISTRO_CORRIDAS=25
REGISTRO_TOTAL=72
PISO_CORRIDAS=$REGISTRO_CORRIDAS
PISO_TOTAL=$REGISTRO_TOTAL
corridas=0
total=0
for t in "$RAIZ"/tests/*.test.mjs; do
  [ -f "$t" ] || continue
  total=$((total + 1))
  case "$(basename "$t")" in *browser*) ;; *) corridas=$((corridas + 1)) ;; esac
done
if [ "$total" -gt "$REGISTRO_TOTAL" ] || [ "$corridas" -gt "$REGISTRO_CORRIDAS" ]; then
  echo "  AVISO: hay mas pruebas que las registradas ($corridas/$REGISTRO_CORRIDAS corridas, $total/$REGISTRO_TOTAL totales)."
  echo "  Suba REGISTRO_CORRIDAS y REGISTRO_TOTAL en esta puerta, o el numero vuelve a"
  echo "  quedarse atras y dejara de detectar que se pierdan pruebas."
fi
if [ "$corridas" -lt "$PISO_CORRIDAS" ]; then
  echo "  NO SE ENCONTRARON LAS PRUEBAS QUE ESTA PUERTA CORRE: $corridas de al menos $PISO_CORRIDAS."
  echo "  Se buscaron en: $RAIZ/tests/"
  echo "  Una puerta que no midió nada no está verde."
  FALLAS=$((FALLAS + 1))
fi
if [ "$total" -lt "$PISO_TOTAL" ]; then
  echo "  FALTAN PRUEBAS EN LA RAÍZ: $total de al menos $PISO_TOTAL."
  echo "  Las de navegador no las corre esta puerta, así que si desaparecen nadie"
  echo "  más lo nota. Si se borraron a propósito, baje el piso y diga por qué."
  FALLAS=$((FALLAS + 1))
fi

for t in "$RAIZ"/tests/*.test.mjs; do
  [ -f "$t" ] || continue
  n="$(basename "$t" .test.mjs)"
  case "$n" in *browser*) continue ;; esac

  esperada_roja=no
  for p in $PREEXISTENTES; do [ "$n" = "$p" ] && esperada_roja=si; done

  verde=no
  if correr_node_test "$t" 120; then verde=si; fi
  salida="$VEREDICTO_RESUMEN"

  if [ "$esperada_roja" = "si" ]; then
    if [ "$verde" = "si" ]; then
      # Se arregló: esta puerta falla A PROPÓSITO para que alguien la saque de la
      # lista. Una exención que sobrevive a su motivo es una exención que tapa.
      echo "  $n · VERDE, y estaba en la lista de preexistentes: quítela de ahí"
      FALLAS=$((FALLAS + 1))
    else
      echo "  $n · roja, preexistente y medida en GOS-320 — no cuenta"
    fi
  else
    if [ "$verde" = "si" ]; then
      echo "  $n · $salida"
    else
      echo "  $n · ROJA — $salida"
      FALLAS=$((FALLAS + 1))
    fi
  fi
done

echo
echo "═══ 3 · Pruebas de navegador (Chromium)"
# ─── GOS-343 · EL MOTIVO POR EL QUE NO CORRÍAN YA NO ERA CIERTO ─────────────
#
# El encabezado de esta puerta decía que las de navegador «necesitan un build
# servido y un paquete de Playwright que este entorno expone con otro nombre».
# Lo primero es un comando; lo segundo son dos variables. Medido: las OCHO
# corren con PLAYWRIGHT_CORE=playwright y el Chromium de /opt/pw-browsers.
#
# LO QUE COSTÓ QUE NO CORRIERAN, y es el motivo de esta sección: tres estaban
# ROJAS y nadie lo sabía, sobre las páginas PÚBLICAS que ve el cliente. Dos eran
# defectos de verdad y están cerrados en este mismo ciclo:
#
#   · `modalMsg()` se llamaba sin argumento en el envío por WhatsApp del
#     catálogo, así que lanzaba TypeError y NO SE ABRÍA NADA: el cliente
#     verificaba su correo y no pasaba nada.
#   · `options.isStale` —la guarda que `glv-forms.js` ya comprueba antes de
#     levantar el panel— no se pasaba desde `cotizacion.html`, así que cambiar
#     de producto mientras llegaba la respuesta mostraba la verificación del
#     anterior.
#
# Una prueba que nadie corre no es una prueba: es un archivo.
# GOS-344 · La lista está VACÍA: la única que nombraba pasó a verde al día
# siguiente, y la puerta falló a propósito para obligar a sacarla de acá. El
# mecanismo hizo exactamente su trabajo.
#
# Lo que resultó ser, y conviene dejarlo escrito porque mi primer diagnóstico
# fue FALSO: no era que la página no tuviera los cinco intentos ni el
# vencimiento —los impone el SERVIDOR, que es más fuerte—. Era que la prueba
# simulaba APPS SCRIPT mientras la página habla con /registration/*, así que
# medía el contrato de otro servidor. Al reescribirla contra el backend real
# aparecieron tres defectos de la página que nadie veía.
#
# Se deja la lista, vacía: el día que haya otra roja hay dónde nombrarla con su
# motivo, en vez de la tentación de eximirla por conteo.
# GOS-347 · La lista está VACÍA otra vez, y esta vez porque la roja SE CERRÓ.
#
# `app-sin-pantallas-en-blanco-browser` estuvo nombrada un ciclo con su
# diagnóstico, y la puerta falló a propósito al verla verde para obligar a
# sacarla. Lo que resultó ser, después de descartar cinco variables:
#
#   · La aplicación se desmontaba por `Table({rows})` haciendo `rows.length`
#     con `rows` INDEFINIDO. Sin barrera de errores en la raíz, React desmonta
#     el árbol entero: el menú desaparece y hay que recargar. No era una
#     pantalla en blanco de un módulo; era la aplicación muerta por una tabla.
#   · El `undefined` venía de `setOverdue(overview.overdue)` en Aduanas, sin
#     comprobar que fuera un arreglo. Misma familia que `a?.entries ?? []` de
#     GOS-346.
#   · Y mi atribución estaba MAL todo el tiempo: culpé a `procurement` y a
#     `customs` según la corrida, cuando `customs` revienta SOLA. Nunca la
#     había probado aislada: le creí a lo que mi propia prueba atribuía.
#
# Se deja la lista, vacía: el día que haya otra roja hay dónde nombrarla.
BROWSER_ROJAS=""

for p in $BROWSER_ROJAS; do
  if [ ! -f "$RAIZ/tests/$p.test.mjs" ]; then
    echo "  La exención nombra «$p» y esa prueba ya no existe: quítela de la lista."
    FALLAS=$((FALLAS + 1))
  fi
done

CHROME_BIN="${CHROME_PATH:-/opt/pw-browsers/chromium}"
if [ ! -x "$CHROME_BIN" ]; then
  echo "  No hay Chromium ejecutable en $CHROME_BIN: las de navegador NO se corrieron."
  echo "  Una puerta que se salta una suite en silencio es una puerta que miente."
  FALLAS=$((FALLAS + 1))
else
  # El build que tres de ellas sirven. Va a un directorio temporal propio para no
  # pisar el `dist` del repositorio.
  DIST_PUERTA="${DIST:-/tmp/glv-dist-puerta}"
  if ! (cd "$RAIZ/glv-connect/frontend" && VITE_API_URL= npx vite build --outDir "$DIST_PUERTA" >/dev/null 2>&1); then
    echo "  El frontend no compiló: las de navegador que sirven el build no pueden correr."
    FALLAS=$((FALLAS + 1))
  fi

  nav=0
  for t in "$RAIZ"/tests/*-browser.test.mjs; do
    [ -f "$t" ] || continue
    nav=$((nav + 1))
    n="$(basename "$t" .test.mjs)"

    esperada_roja=no
    for p in $BROWSER_ROJAS; do [ "$n" = "$p" ] && esperada_roja=si; done

    # Formato fijado y código de salida real: ver veredicto-node-test.sh.
    verde=no
    if PLAYWRIGHT_CORE="${PLAYWRIGHT_CORE:-playwright}" CHROME_PATH="$CHROME_BIN" \
       DIST="$DIST_PUERTA" correr_node_test "$t" 300; then verde=si; fi
    salida="$VEREDICTO_RESUMEN"

    if [ "$esperada_roja" = "si" ]; then
      if [ "$verde" = "si" ]; then
        echo "  $n · VERDE, y estaba en la lista de rojas: quítela de ahí"
        FALLAS=$((FALLAS + 1))
      else
        echo "  $n · roja y nombrada — no cuenta hoy. El motivo vive en la"
        echo "      lista BROWSER_ROJAS, donde se escribe al nombrarla."
      fi
    else
      if [ "$verde" = "si" ]; then
        echo "  $n · $salida"
      else
        echo "  $n · ROJA — $salida"
        FALLAS=$((FALLAS + 1))
      fi
    fi
  done

  # El mismo piso que las otras dos suites: una sección que no encontró nada no
  # está verde. Son ocho; el piso va en siete para que agregar no rompa y perder
  # sí.
  if [ "$nav" -lt 7 ]; then
    echo "  SOLO SE ENCONTRARON $nav PRUEBAS DE NAVEGADOR, de al menos 7."
    echo "  Se buscaron en: $RAIZ/tests/*-browser.test.mjs"
    FALLAS=$((FALLAS + 1))
  fi
fi

echo
# La comparación va al FINAL, cuando ya se midió todo: adelantarla no serviría de
# nada, porque el árbol puede moverse en el último minuto.
HUELLA_FINAL="$( (cd "$RAIZ" && git rev-parse HEAD 2>/dev/null; \
                 cd "$RAIZ" && git status --porcelain 2>/dev/null) | md5sum | cut -d' ' -f1)"
if [ "$HUELLA_INICIAL" != "$HUELLA_FINAL" ]; then
  echo "EL ÁRBOL SE MOVIÓ MIENTRAS LA PUERTA CORRÍA."
  echo "Las zonas horarias midieron código distinto entre sí, así que este"
  echo "veredicto no se pronuncia sobre ningún estado completo. Vuelva a correrla"
  echo "con el árbol quieto."
  FALLAS=$((FALLAS + 1))
fi

if [ "$FALLAS" -eq 0 ]; then
  echo "PUERTA VERDE · las tres suites"
  exit 0
fi
echo "PUERTA ROJA · $FALLAS punto(s) a revisar"
exit 1
