// GOS-473 · El kardex: qué movimientos hubo, que no se podía ver.
//
// `GET /procurement/kardex` existía y ninguna pantalla la llamaba. La pantalla
// de inventario muestra las EXISTENCIAS —cuánto hay hoy— y tiene el formulario
// para registrar un movimiento. Lo que no había es la lista de los movimientos:
// se podía registrar una salida y no ver ninguna salida registrada.
//
// POR QUÉ ESO NO ES UN DETALLE. Para inventario, el kardex ES el rastro. La
// existencia es el saldo; el kardex es de dónde salió ese saldo. Sin él, una
// cifra que no cuadra con la bodega física no se puede explicar: no hay dónde
// mirar qué entró, qué salió, quién lo registró y con qué causa.
//
// Y el módulo ya exige la causa de cada ajuste —MERMA, SOBRANTE,
// RECLASIFICACIÓN— justamente para poder explicarlo después. Pedir la causa y
// no mostrarla nunca es pedir un dato que no sirve.
//
// ─── LO QUE NO HACE, Y POR QUÉ ──────────────────────────────────────────────
//
// No calcula el saldo acumulado por fila. Un kardex clásico lleva una columna
// de saldo que se va sumando, y acá NO se puede hacer bien: el servidor
// devuelve los movimientos ordenados del más nuevo al más viejo y con un tope
// de mil filas, así que un acumulado calculado en la pantalla arrancaría desde
// un saldo que no es el inicial. Un saldo mal acumulado se ve igual de bien que
// uno correcto, y en inventario eso es peor que no tenerlo.
//
// Las existencias de verdad ya están en la pestaña de inventario, calculadas
// por el servidor.
//
// No se mezclan monedas en ningún total. El costo unitario viaja con su moneda
// por fila y así se muestra: sumar costos de bodegas con monedas distintas es
// el defecto que GOS-466 cerró en el tablero.
import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "../api.js";
import { plata } from "../lib/plata.js";

const card = {
  background: "var(--color-background-primary)",
  border: "0.5px solid var(--color-border-tertiary)",
  borderRadius: 12, padding: "1.25rem",
};
const input = {
  width: "100%", padding: "9px 10px",
  border: "0.5px solid var(--color-border-secondary)", borderRadius: 8,
  boxSizing: "border-box", background: "var(--color-background-primary)",
  color: "var(--color-text-primary)",
};

// Cómo se llama cada tipo de movimiento en palabras, y si suma o resta. El
// signo importa más que el nombre: quien mira un kardex quiere ver de un
// vistazo qué entró y qué salió.
const TIPOS = {
  receipt:        { t: "Recepción",        signo: "+" },
  issue:          { t: "Salida",           signo: "−" },
  transfer_in:    { t: "Traslado entra",   signo: "+" },
  transfer_out:   { t: "Traslado sale",    signo: "−" },
  adjustment_in:  { t: "Ajuste entrada",   signo: "+" },
  adjustment_out: { t: "Ajuste salida",    signo: "−" },
  reservation:    { t: "Reserva",          signo: "" },
};

const CAUSAS = {
  MERMA: "Merma", SOBRANTE: "Sobrante",
  RECLASIFICACION: "Reclasificación", OTRO: "Otro",
};

const cuando = (s) => {
  if (!s) return "—";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? String(s) : d.toLocaleString("es-CO");
};

export function Kardex({ items = [], warehouses = [] }) {
  const [item, setItem] = useState("");
  const [bodega, setBodega] = useState("");
  const [filas, setFilas] = useState(null);
  const [error, setError] = useState(null);
  const [cargando, setCargando] = useState(true);

  const q = useMemo(() => {
    const p = [];
    if (item) p.push(`item_id=${item}`);
    if (bodega) p.push(`warehouse_id=${bodega}`);
    return p.length ? `?${p.join("&")}` : "";
  }, [item, bodega]);

  useEffect(() => {
    let vivo = true;
    setCargando(true); setError(null);
    apiFetch(`/procurement/kardex${q}`)
      .then(r => { if (vivo) { setFilas(Array.isArray(r) ? r : []); setCargando(false); } })
      .catch(e => { if (vivo) { setError(e); setCargando(false); } });
    return () => { vivo = false; };
  }, [q]);

  if (error) {
    return (
      <div style={{ ...card, borderColor: "var(--line)" }}>
        <strong>No se pudo leer el kardex</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13 }}>{error.message}</p>
      </div>
    );
  }

  const lista = filas ?? [];
  // El tope del servidor es mil filas. Si llegan mil, hay más y hay que
  // decirlo: un kardex truncado en silencio es un kardex que miente sobre
  // cuándo empezó el movimiento de un artículo.
  const puedeHaberMas = lista.length >= 1000;

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div style={card}>
        <h3 style={{ marginTop: 0 }}>Kardex · qué movimientos hubo</h3>
        <p style={{ margin: "0 0 12px", fontSize: 13,
                    color: "var(--color-text-secondary)" }}>
          Las existencias dicen cuánto hay. Esto dice de dónde salió esa cifra:
          qué entró, qué salió, quién lo registró y con qué causa.
        </p>

        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
          <label style={{ fontSize: 12.5 }}>
            Artículo
            <select style={input} value={item} onChange={e => setItem(e.target.value)}>
              <option value="">Todos</option>
              {items.map(x => (
                <option key={x.id} value={x.id}>{x.sku} · {x.name}</option>
              ))}
            </select>
          </label>
          <label style={{ fontSize: 12.5 }}>
            Bodega
            <select style={input} value={bodega} onChange={e => setBodega(e.target.value)}>
              <option value="">Todas</option>
              {warehouses.map(x => (
                <option key={x.id} value={x.id}>{x.code} · {x.name}</option>
              ))}
            </select>
          </label>
        </div>

        {puedeHaberMas && (
          <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>
            <strong>Llegaron mil movimientos, que es el tope.</strong> Hay más:
            acote por artículo o por bodega para verlos todos.
          </p>
        )}
      </div>

      <div style={card}>
        {cargando && <span style={{ opacity: 0.6, fontSize: 13 }}>Cargando…</span>}

        {!cargando && lista.length === 0 && (
          <div style={{ textAlign: "center", padding: "1.5rem 0" }}>
            <strong style={{ fontSize: 14 }}>Sin movimientos</strong>
            <p style={{ margin: "6px 0 0", fontSize: 13,
                        color: "var(--color-text-secondary)" }}>
              {item || bodega
                ? "Nada registrado con ese filtro."
                : "Todavía no se ha registrado ninguna entrada ni salida."}
            </p>
          </div>
        )}

        {lista.length > 0 && (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "left",
                             borderBottom: "1px solid var(--color-border-tertiary)" }}>
                  {["Cuándo", "Artículo", "Bodega", "Lote", "Movimiento",
                    "Cantidad", "Costo unitario", "Causa", "Nota"].map(h => (
                    <th key={h} style={{ padding: "7px 9px", fontWeight: 600,
                                         whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lista.map(m => {
                  const tipo = TIPOS[m.movement_type]
                    || { t: m.movement_type, signo: "" };
                  return (
                    <tr key={m.id} style={{
                      borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
                      <td style={{ padding: "6px 9px", whiteSpace: "nowrap",
                                   fontSize: 12 }}>{cuando(m.created_at)}</td>
                      <td style={{ padding: "6px 9px" }}>
                        <span style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                          {m.sku}
                        </span>{" "}{m.name}
                      </td>
                      <td style={{ padding: "6px 9px", fontSize: 12.5 }}>
                        {m.warehouse_code} · {m.warehouse_name}
                      </td>
                      <td style={{ padding: "6px 9px", fontFamily: "var(--font-mono)",
                                   fontSize: 12 }}>{m.lot_code || "—"}</td>
                      <td style={{ padding: "6px 9px", whiteSpace: "nowrap" }}>
                        {tipo.t}
                      </td>
                      {/* El signo va pegado a la cantidad y no en una columna
                          aparte: un kardex se lee por la cantidad, y tener que
                          cruzar a otra columna para saber si entró o salió es
                          cómo se lee mal una cifra. */}
                      <td style={{ padding: "6px 9px", textAlign: "right",
                                   whiteSpace: "nowrap", fontWeight: 600 }}>
                        {tipo.signo}{Number(m.quantity ?? 0).toLocaleString("es-CO")}
                      </td>
                      <td style={{ padding: "6px 9px", textAlign: "right",
                                   whiteSpace: "nowrap" }}>
                        {/* Con la moneda DE LA FILA. Cada bodega declara la
                            suya, y poner una fija sobre una cifra correcta es
                            el defecto que GOS-465 cerró en el PDF. */}
                        {m.unit_cost == null ? "—" : plata(m.unit_cost, m.currency)}
                      </td>
                      <td style={{ padding: "6px 9px", fontSize: 12.5 }}>
                        {CAUSAS[m.adjustment_cause] || m.adjustment_cause || "—"}
                      </td>
                      <td style={{ padding: "6px 9px", fontSize: 12.5 }}>
                        {m.notes || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default Kardex;
