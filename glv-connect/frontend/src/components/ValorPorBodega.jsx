import React, { useState } from "react";
import { plata } from "../lib/plata";

// ─── GOS-487 · EL VALOR DEL INVENTARIO POR BODEGA, EN BARRAS ────────────────
//
// Tarea 3 de la cola: «informes ejecutivos — gráficos, tablas dinámicas». De los
// siete datos que devuelve el tablero ejecutivo, SEIS SON NÚMEROS SUELTOS
// —solicitudes pendientes, órdenes pendientes, artículos bajo mínimo, tareas
// abiertas, el valor total—. Un gráfico de un solo número es peor que el
// número: ocupa diez veces el espacio y dice lo mismo. Esos se quedan como
// cifras.
//
// El valor por bodega es el ÚNICO que es una distribución, y por eso es el
// único que se dibuja.
//
// LA DECISIÓN QUE MANDA SOBRE TODAS LAS DEMÁS: SI LAS MONEDAS ESTÁN MEZCLADAS,
// NO SE DIBUJA
//
// La ruta avisa con `inventory_mixed_currencies` cuando el total suma monedas
// distintas. Si una bodega está en pesos y otra en dólares, **el largo de las
// barras no es comparable**: una barra tres veces más larga puede valer menos.
//
// Un gráfico es una afirmación visual de que las magnitudes se pueden comparar.
// Dibujarlo con monedas mezcladas sería mentir con una forma que se entiende
// antes de leer la advertencia — y la advertencia se lee después, si se lee. Así
// que con monedas mezcladas se muestra la tabla y se dice por qué no hay
// gráfico. Es la misma regla de GOS-465/466 aplicada a un dibujo en vez de a un
// número.
//
// POR QUÉ UN SOLO COLOR Y NO UNA PALETA
//
// Es UNA serie: el valor de cada bodega. La magnitud ya la lleva el LARGO de la
// barra, así que pintarlas de colores distintos codificaría dos veces lo mismo y
// haría creer que el color significa algo. Una serie, un color, y sin leyenda:
// no hay nada que distinguir.
//
// CONTRASTE, CALCULADO Y NO MIRADO
//
// La barra va en `--accent`: 14,22:1 contra el fondo en tema claro y 5,30:1 en
// oscuro, los dos muy por encima del piso de 3:1 que necesita un gráfico. Los
// VALORES VAN FUERA DE LA BARRA, en `--fg`: así no hay texto sobre color —que
// obligaría a un color de texto distinto por tema— y se lee igual en los dos.

const RADIO = 4;      // el extremo del dato, redondeado
const ALTO_FILA = 26;
const ALTO_BARRA = 14;

export default function ValorPorBodega({ filas = [], moneda, mezcla = false,
                                        monedasHalladas = [] }) {
  const [verTabla, setVerTabla] = useState(false);
  const [sobre, setSobre] = useState(null);

  const limpias = (filas || []).map(f => ({
    id: f.id, code: f.code || "", name: f.name || "",
    value: Number(f.value || 0),
  }));

  // NADA QUE MOSTRAR SE DICE, NO SE DIBUJA UN MARCO VACÍO. Un recuadro con ejes
  // y sin barras parece que algo falló.
  if (!limpias.length) {
    // EL ATRIBUTO VA EN TODAS LAS RAMAS. Sin él, una prueba que espera el panel
    // se queda esperando el caso vacío y falla por tiempo agotado en vez de por
    // lo que venía a medir. Me pasó con esta misma prueba.
    return (
      <div data-chart="valor-por-bodega" data-vacio="1">
        <p style={{ fontSize: 12.5, color: "var(--muted)", margin: 0 }}>
          No hay bodegas con movimientos registrados todavía.
        </p>
      </div>
    );
  }

  const total = limpias.reduce((s, f) => s + f.value, 0);
  const max = Math.max(...limpias.map(f => Math.abs(f.value)), 0);

  const tabla = (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
      <caption style={{ captionSide: "top", textAlign: "left", fontSize: 11.5,
                        color: "var(--muted)", paddingBottom: 6 }}>
        Valor del inventario por bodega{moneda ? ` · ${moneda}` : ""}
      </caption>
      <thead>
        <tr>
          <th style={{ textAlign: "left", padding: "4px 8px 4px 0",
                       borderBottom: "1px solid var(--line)",
                       color: "var(--muted)", fontWeight: 600 }}>Bodega</th>
          <th style={{ textAlign: "right", padding: "4px 0",
                       borderBottom: "1px solid var(--line)",
                       color: "var(--muted)", fontWeight: 600 }}>Valor</th>
        </tr>
      </thead>
      <tbody>
        {limpias.map(f => (
          <tr key={f.id}>
            <td style={{ padding: "4px 8px 4px 0", color: "var(--fg)" }}>
              {f.code ? `${f.code} · ` : ""}{f.name}
            </td>
            <td style={{ padding: "4px 0", textAlign: "right", color: "var(--fg)",
                         fontVariantNumeric: "tabular-nums" }}>
              {/* GOS-489 · Con monedas mezcladas el valor de cada bodega es
                  también una suma mezclada: el servidor la calcula con una
                  moneda de respaldo. Sin símbolo, igual que el total. */}
              {plata(f.value, moneda || "COP", mezcla ? { sinMoneda: true } : {})}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  // ─── MONEDAS MEZCLADAS: LA TABLA Y EL MOTIVO, SIN GRÁFICO ────────────────
  if (mezcla) {
    return (
      <div data-chart="valor-por-bodega" data-mezcla="1">
        <div style={{ padding: "8px 10px", background: "var(--warn-bg)",
                      border: "1px solid var(--line)", borderRadius: 8,
                      marginBottom: 10 }}>
          <p style={{ margin: 0, fontSize: 11.5, color: "var(--warn-on-tint)",
                      fontWeight: 600 }}>
            Sin gráfico a propósito: hay más de una moneda
            {monedasHalladas.length ? ` (${monedasHalladas.join(", ")})` : ""}.
          </p>
          <p style={{ margin: "4px 0 0", fontSize: 11.5,
                      color: "var(--warn-on-tint)" }}>
            El largo de las barras solo se puede comparar dentro de una misma
            moneda. Dibujarlas acá haría parecer mayor a la bodega que no lo es.
            Los valores van en la tabla, cada uno con lo suyo.
          </p>
        </div>
        {tabla}
      </div>
    );
  }

  // ─── TODO EN CERO: NO SE DIBUJA UNA BARRA DE LARGO CERO Y YA ─────────────
  // Sin esto, con el inventario en cero salen barras invisibles y el panel
  // parece roto. Es el mismo criterio del fondo de caja vacío (GOS-463): un
  // cero se DICE.
  const todoCero = max === 0;

  return (
    <div data-chart="valor-por-bodega">
      <div style={{ display: "flex", alignItems: "baseline",
                    justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
        <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
          {moneda ? `En ${moneda}` : "Moneda no declarada"}
          {total ? ` · total ${plata(total, moneda || "COP")}` : ""}
        </span>
        <button type="button" onClick={() => setVerTabla(v => !v)}
          style={{ fontSize: 11.5, color: "var(--accent)", background: "none",
                   border: "none", cursor: "pointer", padding: 0 }}>
          {verTabla ? "Ver el gráfico" : "Ver la tabla"}
        </button>
      </div>

      {verTabla ? tabla : todoCero ? (
        <p style={{ fontSize: 12.5, color: "var(--muted)", margin: 0 }}>
          Las {limpias.length === 1 ? "bodega registrada suma" : `${limpias.length} bodegas registradas suman`} cero.
          No hay nada que comparar todavía.
        </p>
      ) : (
        // ─── BARRAS EN HTML, NO EN SVG ───────────────────────────────────
        //
        // La primera versión era un `<svg>` con el ancho en porcentaje, y
        // reventó al dibujarla: el atributo `x` de un `<text>` de SVG es una
        // LONGITUD y no acepta `calc()`. El navegador registró
        // «Expected length, "calc(max(8px, 100%) + 8px)"» tres veces y las
        // etiquetas se fueron a la izquierda, encima de las barras.
        //
        // Lo vi porque la prueba mira la consola y porque el método dice que el
        // último paso es DIBUJARLO Y MIRARLO. No se ve razonando sobre el
        // código: el SVG era válido como texto y falso como dibujo.
        //
        // Un gráfico de barras horizontales no necesita SVG. En HTML el ancho
        // en porcentaje funciona, la etiqueta se acomoda sola al lado de la
        // barra, y no hay que medir el contenedor ni sincronizar nada.
        <div role="img" style={{ display: "grid", gap: 4 }}
             aria-label={`Valor del inventario por bodega en ${moneda || "moneda no declarada"}. ` +
               limpias.map(f => `${f.name}: ${plata(f.value, moneda || "COP")}`).join(". ")}>
          {limpias.map((f) => {
            const pct = max ? (Math.abs(f.value) / max) * 100 : 0;
            const activo = sobre === f.id;
            return (
              <div key={f.id}
                   onMouseEnter={() => setSobre(f.id)}
                   onMouseLeave={() => setSobre(null)}
                   title={`${f.code ? f.code + " · " : ""}${f.name}\n` +
                          `${plata(f.value, moneda || "COP")}` +
                          (total ? ` · ${((f.value / total) * 100).toFixed(1)} % del total` : "")}
                   style={{ display: "flex", alignItems: "center", gap: 8,
                            minHeight: ALTO_FILA, cursor: "default" }}>
                {/* EL NOMBRE VA EN SU FILA, NO EN UNA LISTA APARTE.
                    Mi primera versión los puso todos debajo del gráfico: las
                    barras salían bien y no se sabía cuál era cuál sin contar.
                    Las siete pruebas pasaron y el gráfico era ilegible —lo vi
                    mirando la captura, que es el último paso del método y el
                    que más se salta—.
                    Dentro de la barra tampoco: la bodega de valor pequeño tiene
                    la barra corta y el nombre quedaría recortado. */}
                <span style={{ flex: "0 0 11rem", minWidth: 0, fontSize: 11.5,
                               color: activo ? "var(--fg)" : "var(--muted)",
                               fontWeight: activo ? 600 : 400,
                               whiteSpace: "nowrap", overflow: "hidden",
                               textOverflow: "ellipsis" }}>
                  {f.code ? `${f.code} · ` : ""}{f.name}
                </span>
                {/* La pista ocupa lo que sobra; la barra es un porcentaje de la
                    pista, así que el gráfico sigue al panel sin medirlo. */}
                <div style={{ flex: "1 1 auto", minWidth: 0 }}>
                  <div data-barra={f.id}
                       style={{
                         // Una bodega con valor diminuto frente al máximo no
                         // puede desaparecer: le queda el ancho del extremo
                         // redondeado. Una barra invisible se lee como «no hay
                         // bodega».
                         width: f.value !== 0 ? `max(${RADIO * 2}px, ${pct}%)` : "2px",
                         height: ALTO_BARRA,
                         background: "var(--accent)",
                         borderRadius: RADIO,
                         opacity: activo ? 1 : 0.9,
                         transition: "opacity .12s",
                       }} />
                </div>
                <span style={{ flex: "0 0 auto", fontSize: 11.5,
                               color: "var(--fg)",
                               fontVariantNumeric: "tabular-nums" }}>
                  {plata(f.value, moneda || "COP")}
                </span>
              </div>
            );
          })}
        </div>
      )}

    </div>
  );
}
