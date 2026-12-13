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
#   · Las de navegador (`*-browser.test.mjs`) necesitan un build servido y un
#     paquete de Playwright que este entorno expone con otro nombre. Se corren a
#     mano con PLAYWRIGHT_CORE y DIST; está escrito en COLA_DE_TRABAJO.md.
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

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BACK="$RAIZ/glv-connect/backend"
FALLAS=0

echo "═══ 1 · Suite del backend, tres zonas horarias"
for z in America/Bogota Asia/Tokyo Etc/GMT+12; do
  printf '  %-16s ' "$z"
  salida="$(cd "$BACK" && TZ="$z" npm test 2>&1 | grep -E '^# (pass|fail)' | tr '\n' ' ')"
  echo "$salida"
  case "$salida" in
    *"# fail 0"*) ;;
    *) FALLAS=$((FALLAS + 1)); echo "  ↑ ROJO en $z" ;;
  esac
done

echo
echo "═══ 2 · Pruebas de la raíz que no necesitan navegador"
# Preexistentes, con su motivo en GOS-320. Por NOMBRE, no por conteo.
PREEXISTENTES="playwright-pwa pwa-install-behavior"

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
# Así que primero se cuenta, y se exige que haya al menos tantas como las que
# hay hoy sin contar las de navegador. Es un piso, no un número exacto: agregar
# pruebas no debe romper la puerta, perderlas sí.
PISO_RAIZ=6
halladas=0
for t in "$RAIZ"/tests/*.test.mjs; do
  [ -f "$t" ] && halladas=$((halladas + 1))
done
if [ "$halladas" -lt "$PISO_RAIZ" ]; then
  echo "  NO SE ENCONTRARON LAS PRUEBAS DE LA RAÍZ: $halladas de al menos $PISO_RAIZ."
  echo "  Se buscaron en: $RAIZ/tests/"
  echo "  Una puerta que no midió nada no está verde."
  FALLAS=$((FALLAS + 1))
fi

for t in "$RAIZ"/tests/*.test.mjs; do
  [ -f "$t" ] || continue
  n="$(basename "$t" .test.mjs)"
  case "$n" in *browser*) continue ;; esac

  esperada_roja=no
  for p in $PREEXISTENTES; do [ "$n" = "$p" ] && esperada_roja=si; done

  salida="$(cd "$RAIZ" && timeout 120 node --test "$t" 2>&1 | grep -E '^# (pass|fail)' | tr '\n' ' ')"
  verde=no
  case "$salida" in *"# fail 0"*) verde=si ;; esac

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
if [ "$FALLAS" -eq 0 ]; then
  echo "PUERTA VERDE · las dos suites"
  exit 0
fi
echo "PUERTA ROJA · $FALLAS punto(s) a revisar"
exit 1
