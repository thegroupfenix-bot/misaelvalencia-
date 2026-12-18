import React, { useMemo, useState } from "react";
import { plata } from "../lib/plata";

// ─── GOS-488 · LA TENDENCIA POR MES ─────────────────────────────────────────
//
// Un informe ejecutivo sin tendencia es una foto. El tablero decía cuánto hay
// HOY y nada decía si sube o baja.
//
// UN GRÁFICO POR MONEDA, NUNCA UNO SOLO
//
// Es la misma regla del valor por bodega y de GOS-465/466, y acá pesa más:
// dos líneas en monedas distintas dentro de un mismo eje se comparan por altura
// aunque no sean comparables. Así que cada moneda tiene SU gráfico, con SU
// escala, y nunca hay un total mezclado.
//
// DOS SERIES, NUNCA SUMADAS
//
// La proforma y la factura comercial son el MISMO embarque en dos momentos.
// Sumarlas lo cuenta dos veces. Separadas dicen además lo que el total
// escondería: cuánto se proformó contra cuánto se facturó.
//
// LOS COLORES SALIERON DEL VALIDADOR, NO DE MI GUSTO
//
// Probé primero con los tokens de la aplicación y el validador los RECHAZÓ:
// fuera de la banda de luminosidad y con tan poca saturación que leen como gris
// en un gráfico. `--serie-1` y `--serie-2` pasan las cinco comprobaciones en
// los dos temas, con ΔE 26,6 en protanopía.
//
// El naranja queda en 2,88:1 sobre blanco, por debajo del piso de 3:1 de un
// elemento gráfico. Eso OBLIGA a relieve y no es opcional: por eso cada línea
// lleva su nombre ESCRITO en el extremo —no solo en la leyenda— y hay vista de
// tabla. La identidad nunca depende solo del color.

// EL ANCHO SE ACERCA AL REAL DE LA TARJETA, Y EL DIBUJO NO SE ESTIRA.
//
// Estaba en 620 con `width="100%"`: en una pantalla ancha el SVG se estiraba a
// mil y pico y EL TEXTO SE ESTIRABA CON ÉL. Los meses y los nombres de las
// series salían al doble del tamaño del resto de la aplicación — el gráfico
// parecía de otro programa.
//
// Lo vi mirando la captura del tablero con todo junto. Ninguna prueba lo
// atrapa: el contraste estaba bien, las líneas estaban bien, y lo que fallaba
// era la ESCALA frente a lo que tiene al lado.
//
// Se deja el ancho cerca del real y `maxWidth: 100%`: en pantalla ancha va
// casi uno a uno y la tipografía queda a tono; en una angosta se encoge
// entero, que es lo que un teléfono necesita de todas formas. La alternativa
// —medir el contenedor con un observador de tamaño— cuesta más de lo que
// arregla.
const ANCHO = 1080, ALTO = 240;
const PAD = { arriba: 18, derecha: 130, abajo: 28, izquierda: 8 };

const TIPOS = [
  { clave: "PROFORMA", rotulo: "Proformado", color: "var(--serie-1)" },
  { clave: "COMMERCIAL_INVOICE", rotulo: "Facturado", color: "var(--serie-2)" },
];

const mesCorto = (m) => {
  const [a, mm] = String(m).split("-");
  const nombres = ["ene", "feb", "mar", "abr", "may", "jun",
                   "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${nombres[Number(mm) - 1] || mm} ${String(a).slice(2)}`;
};

export default function SeriePorMes({ meses = [], filas = [], monedas = [] }) {
  const [verTabla, setVerTabla] = useState(false);
  const [mesActivo, setMesActivo] = useState(null);

  // Una moneda sin NINGÚN movimiento no merece un gráfico vacío.
  const conDatos = useMemo(() => (monedas || []).filter(
    (m) => filas.some((f) => f.moneda === m && Number(f.total || 0) !== 0)),
    [monedas, filas]);

  if (!meses.length || !conDatos.length) {
    return (
      <div data-serie="por-mes" data-vacio="1">
        <p style={{ fontSize: 12.5, color: "var(--muted)", margin: 0 }}>
          Todavía no hay documentos emitidos en los últimos {meses.length || 12} meses.
          La tendencia aparece cuando haya al menos uno.
        </p>
      </div>
    );
  }

  return (
    <div data-serie="por-mes">
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 8, marginBottom: 6 }}>
        <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
          Por mes de emisión del documento
        </span>
        <button type="button" onClick={() => setVerTabla((v) => !v)}
          style={{ fontSize: 11.5, color: "var(--accent)", background: "none",
                   border: "none", cursor: "pointer", padding: 0 }}>
          {verTabla ? "Ver los gráficos" : "Ver la tabla"}
        </button>
      </div>

      {conDatos.map((moneda) => {
        const porTipo = TIPOS.map((t) => ({
          ...t,
          puntos: meses.map((m) => {
            const f = filas.find((x) => x.mes === m && x.moneda === moneda
                                        && x.tipo === t.clave);
            return Number(f?.total || 0);
          }),
        }));
        const max = Math.max(...porTipo.flatMap((t) => t.puntos), 0);
        const anchoUtil = ANCHO - PAD.izquierda - PAD.derecha;
        const altoUtil = ALTO - PAD.arriba - PAD.abajo;
        const x = (i) => PAD.izquierda +
          (meses.length === 1 ? anchoUtil / 2 : (i * anchoUtil) / (meses.length - 1));
        const y = (v) => PAD.arriba + (max ? (1 - v / max) * altoUtil : altoUtil);

        if (verTabla) {
          return (
            <table key={moneda} style={{ width: "100%", borderCollapse: "collapse",
                                         fontSize: 12.5, marginBottom: 14 }}>
              <caption style={{ captionSide: "top", textAlign: "left",
                                fontSize: 11.5, color: "var(--muted)",
                                paddingBottom: 6 }}>
                {moneda} · por mes de emisión
              </caption>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", padding: "4px 8px 4px 0",
                               borderBottom: "1px solid var(--line)",
                               color: "var(--muted)" }}>Mes</th>
                  {TIPOS.map((t) => (
                    <th key={t.clave} style={{ textAlign: "right", padding: "4px 0 4px 10px",
                                               borderBottom: "1px solid var(--line)",
                                               color: "var(--muted)" }}>{t.rotulo}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {meses.map((m, i) => (
                  <tr key={m}>
                    <td style={{ padding: "4px 8px 4px 0", color: "var(--fg)" }}>
                      {mesCorto(m)}
                    </td>
                    {porTipo.map((t) => (
                      <td key={t.clave} style={{ padding: "4px 0 4px 10px",
                                                 textAlign: "right", color: "var(--fg)",
                                                 fontVariantNumeric: "tabular-nums" }}>
                        {plata(t.puntos[i], moneda)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }

        return (
          <div key={moneda} data-moneda={moneda} style={{ marginBottom: 14 }}>
            <p style={{ fontSize: 11.5, color: "var(--muted)", margin: "0 0 2px" }}>
              {moneda}
            </p>
            <svg viewBox={`0 0 ${ANCHO} ${ALTO}`} width={ANCHO}
                 style={{ display: "block", maxWidth: "100%", height: "auto",
                          overflow: "visible" }}
                 role="img"
                 aria-label={`Tendencia por mes en ${moneda}. ` +
                   porTipo.map(t => `${t.rotulo}: ` +
                     meses.map((m, i) => `${mesCorto(m)} ${plata(t.puntos[i], moneda)}`)
                       .join(", ")).join(". ")}>
              {/* La rejilla es RECESIVA: está para situar, no para mirarla. */}
              {[0, 0.5, 1].map((p) => (
                <line key={p} x1={PAD.izquierda} x2={PAD.izquierda + anchoUtil}
                      y1={PAD.arriba + p * altoUtil} y2={PAD.arriba + p * altoUtil}
                      stroke="var(--line)" strokeWidth="1"
                      vectorEffect="non-scaling-stroke" />
              ))}

              {porTipo.map((t) => (
                <polyline key={t.clave} fill="none" stroke={t.color} strokeWidth="2"
                          strokeLinejoin="round" strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                          points={t.puntos.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
              ))}

              {/* Los puntos van por encima de las líneas, con un anillo del color
                  del fondo: donde dos series se cruzan, sin el anillo se funden
                  en una mancha y no se sabe cuál pasa por delante. */}
              {porTipo.map((t) => t.puntos.map((v, i) => (
                <circle key={`${t.clave}-${i}`} cx={x(i)} cy={y(v)}
                        r={mesActivo === i ? 4.5 : 3} fill={t.color}
                        stroke="var(--surface)" strokeWidth="2"
                        vectorEffect="non-scaling-stroke" />
              )))}

              {/* EL NOMBRE DE CADA LÍNEA, ESCRITO EN SU EXTREMO. No es adorno:
                  el naranja queda bajo el piso de contraste sobre blanco, y el
                  método exige relieve. La identidad no puede depender del color
                  solo. */}
              {(() => {
                // LAS ETIQUETAS NO SE PUEDEN PISAR. Con las dos series
                // terminando en el mismo valor —dos meses en cero, por
                // ejemplo— los dos nombres se dibujaban uno encima del otro y
                // salía «Pacfourmaaddo». Lo vi EN LA CAPTURA: las seis pruebas
                // estaban en verde.
                //
                // Cuando los extremos quedan a menos de doce unidades, se
                // separan: una arriba y otra abajo de donde les tocaba.
                const finales = porTipo.map((t) => ({
                  t, y: y(t.puntos[t.puntos.length - 1]) }));
                const juntas = Math.abs(finales[0].y - finales[1].y) < 12;
                return finales.map((f, i) => (
                  <text key={`r-${f.t.clave}`}
                        x={PAD.izquierda + anchoUtil + 8}
                        y={juntas ? f.y + (i === 0 ? -7 : 7) : f.y}
                        dominantBaseline="middle"
                        style={{ fontSize: 11, fill: "var(--fg)" }}>
                    {f.t.rotulo}
                  </text>
                ));
              })()}

              {/* EL TECHO DE LA ESCALA, ESCRITO. Sin ninguna cifra en el eje no
                  se sabe si el pico son nueve millones o nueve mil: la forma de
                  la línea se lee igual en los dos casos. Una cifra por punto
                  sería una mancha; el techo basta, y el resto está en la tabla
                  y al pasar el puntero. */}
              {max > 0 && (
                <text x={PAD.izquierda} y={PAD.arriba - 4}
                      style={{ fontSize: 10, fill: "var(--muted)" }}>
                  {plata(max, moneda)}
                </text>
              )}

              {/* Los meses: el primero, el último y los del medio salteados, para
                  que no se pisen. Una etiqueta por punto con doce meses es una
                  mancha. */}
              {meses.map((m, i) => {
                const cada = Math.max(1, Math.ceil(meses.length / 6));
                if (i !== 0 && i !== meses.length - 1 && i % cada !== 0) return null;
                return (
                  <text key={`m-${m}`} x={x(i)} y={ALTO - 6}
                        textAnchor={i === 0 ? "start"
                                  : i === meses.length - 1 ? "end" : "middle"}
                        style={{ fontSize: 10, fill: "var(--muted)" }}>
                    {mesCorto(m)}
                  </text>
                );
              })}

              {/* El blanco del puntero: una banda por mes, más ancha que el punto,
                  para no tener que apuntarle fino. */}
              {meses.map((m, i) => (
                <rect key={`h-${m}`} x={x(i) - anchoUtil / (meses.length * 2)}
                      y={PAD.arriba} width={anchoUtil / meses.length} height={altoUtil}
                      fill="transparent"
                      onMouseEnter={() => setMesActivo(i)}
                      onMouseLeave={() => setMesActivo(null)}>
                  <title>
                    {`${mesCorto(m)}\n` + porTipo.map(
                      (t) => `${t.rotulo}: ${plata(t.puntos[i], moneda)}`).join("\n")}
                  </title>
                </rect>
              ))}
            </svg>
          </div>
        );
      })}

      {/* La leyenda, porque son dos series. Va además de los nombres escritos en
          los extremos, no en lugar de ellos. */}
      {!verTabla && (
        <ul style={{ listStyle: "none", padding: 0, margin: "6px 0 0",
                     display: "flex", gap: 14, flexWrap: "wrap" }}>
          {TIPOS.map((t) => (
            <li key={t.clave} style={{ display: "flex", alignItems: "center",
                                       gap: 6, fontSize: 11.5, color: "var(--fg)" }}>
              <span data-leyenda={t.clave}
                    style={{ width: 10, height: 10, borderRadius: 2,
                             background: t.color, display: "inline-block" }} />
              {t.rotulo}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
