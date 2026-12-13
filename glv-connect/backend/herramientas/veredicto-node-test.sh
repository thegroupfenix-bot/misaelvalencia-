#!/usr/bin/env bash
# Veredicto de UNA prueba de `node --test`, para la puerta de calidad.
#
# EL DEFECTO QUE CIERRA: la puerta filtraba la salida con `^# (pass|fail)`, que es
# el formato TAP. Con Node 24 el reporter por omisión es `spec`, cuyo resumen es
# `ℹ pass 1`, así que el filtro no encontraba nada y una prueba que SÍ pasó
# quedaba en rojo. Y al revés: cualquier filtro sobre texto que el formato puede
# cambiar es un veredicto que depende del humor de la versión.
#
# Por eso aquí (1) se FIJA el formato (`--test-reporter=tap`), (2) se conserva el
# código de salida real de node —sin tubería que lo borre—, y (3) se exige:
#   · salida 0 (124 = se agotó el tiempo),
#   · al menos un caso aprobado,
#   · cero fallas, cero canceladas. Una prueba que solo se saltó no pasó.
#
# Uso:  correr_node_test <archivo> [segundos]
# Deja el resumen en $VEREDICTO_RESUMEN y devuelve 0 solo si es verde.

veredicto_de_salida() { # <código> <salida tap>
  local rc="$1" out="$2" pass fail canc
  pass="$(printf '%s\n' "$out" | sed -n 's/^# pass \([0-9][0-9]*\)$/\1/p' | tail -n1)"
  fail="$(printf '%s\n' "$out" | sed -n 's/^# fail \([0-9][0-9]*\)$/\1/p' | tail -n1)"
  canc="$(printf '%s\n' "$out" | sed -n 's/^# cancelled \([0-9][0-9]*\)$/\1/p' | tail -n1)"
  VEREDICTO_RESUMEN="salida=$rc pass=${pass:-?} fail=${fail:-?} cancelled=${canc:-?}"
  [ "$rc" = "124" ] && { VEREDICTO_RESUMEN="$VEREDICTO_RESUMEN (TIEMPO AGOTADO)"; return 1; }
  [ "$rc" = "0" ] || return 1
  [ -n "$pass" ] && [ -n "$fail" ] && [ -n "$canc" ] || return 1   # no se pudo leer: no es verde
  [ "$pass" -ge 1 ] && [ "$fail" -eq 0 ] && [ "$canc" -eq 0 ]
}

correr_node_test() { # <archivo> [segundos]
  local archivo="$1" seg="${2:-300}" out rc
  out="$(timeout "$seg" node --test --test-reporter=tap "$archivo" 2>/dev/null)"
  rc=$?
  veredicto_de_salida "$rc" "$out"
}
