import React, { useState } from "react";
import { useDatos } from "./ui/Panel.jsx";
import { apiFetch } from "../api.js";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { plata } from "../lib/plata.js";

/* ─── GOS-503 · EL COSTO REAL DE NACIONALIZAR UNA ORDEN ──────────────────────
 *
 * POR QUÉ EXISTE ESTA PANTALLA Y NO SOLO EL ENDPOINT:
 *
 * Porque ya cometí ese error una vez. En GOS-491 construí el registro de horas
 * sin pantalla donde registrarlas, y el costo por operación habría salido
 * siempre en cero: un cero que nadie puede cambiar es peor que no tener la
 * función. Una detectora de este repositorio lo vigila —«la deuda de endpoints
 * sin pantalla no crece»— y se puso roja con estas dos rutas antes de que
 * llegaran a `main`. Tenía razón.
 *
 * QUÉ MUESTRA, Y POR QUÉ ASÍ:
 *
 *   · LA COMPARACIÓN PRIMERO. Lo que importa no es el costo real a secas: es
 *     cuánto se estaba subestimando. Con las cifras de la urea son 442.218
 *     pesos por tonelada —27,6 %— y sobre 30.000 toneladas, trece mil
 *     millones. Un número grande solo no dice nada; al lado del anterior, sí.
 *
 *   · EL DESGLOSE LÍNEA POR LÍNEA. Un total sin desglose no se puede defender
 *     ni ante la DIAN ni ante quien pregunte de dónde salió.
 *
 *   · NINGÚN VALOR SEMBRADO. Los campos arrancan vacíos, no con un arancel
 *     «típico». Una tarifa de ejemplo es exactamente cómo el sistema entrega
 *     una cifra que parece correcta y no lo es.
 *
 *   · SIN COSTEO SE DICE QUE ES UNA COMPRA LOCAL, no se pintan ceros. Un cero
 *     se lee como «nacionalizar no cuesta nada».
 */

// Las catorce cifras, con la unidad EN la etiqueta. Un campo que dice solo
// «Flete» invita a escribir el flete total del barco donde va el de una
// tonelada, y el error se vería como un costo altísimo sin explicación.
const CAMPOS = [
  { k: "freightUsdT", t: "Flete marítimo", u: "USD por tonelada" },
  { k: "insurancePct", t: "Seguro", u: "% del valor" },
  { k: "trm", t: "Tasa de cambio (TRM)", u: "pesos por dólar", obligatorio: true },
  { k: "tariffPct", t: "Arancel", u: "% sobre el valor en aduana" },
  { k: "vatPct", t: "IVA", u: "%" },
  { k: "portCostCopT", t: "Gastos de puerto", u: "pesos por tonelada" },
  { k: "inlandFreightCopT", t: "Transporte interno", u: "pesos por tonelada" },
  { k: "storageCopT", t: "Almacenaje", u: "pesos por tonelada" },
  { k: "packagingCopT", t: "Ensacado", u: "pesos por tonelada" },
  { k: "financialCopT", t: "Financiero", u: "pesos por tonelada" },
  { k: "overheadCopT", t: "Administración", u: "pesos por tonelada" },
  { k: "shrinkagePct", t: "Merma", u: "% a granel" },
];

const INCOTERMS = ["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"];

export default function CosteoDeImportacion({ ordenId, puedeEditar = true }) {
  const { datos, cargando, error, recargar } = useDatos(
    `/procurement/orders/${ordenId}/costeo`);
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => recargar() });
  const [abierto, setAbierto] = useState(false);
  const [v, setV] = useState({});
  const [incoterm, setIncoterm] = useState("CIF");
  const [ivaDescontable, setIvaDescontable] = useState(true);

  // LAS TRES RAMAS LLEVAN `data-costeo-importacion`. Si solo lo llevara la de
  // éxito, una prueba que espere ese atributo se quedaría esperando cuando la
  // consulta falla, y el tiempo agotado se lee como «la prueba está mal
  // escrita» en vez de «la pantalla no dice que falló».
  if (cargando) {
    return <div data-costeo-importacion="cargando"
                style={{ fontSize: 12, color: "var(--muted)" }}>Cargando el costeo…</div>;
  }
  if (error) {
    return (
      <div data-costeo-importacion="error"
           style={{ fontSize: 12, color: "var(--danger-on-tint)",
                    background: "var(--danger-bg)", border: "1px solid var(--danger-bd)",
                    borderRadius: 8, padding: "8px 10px" }}>
        No se pudo consultar el costeo de esta orden: {String(error)}. El costo
        de nacionalización <strong>no es cero</strong>; simplemente no se pudo
        leer.
      </div>
    );
  }

  const d = datos || {};
  const c = d.costeo;
  const cmp = d.comparacion;

  function guardar() {
    const cuerpo = { incoterm, vatExcluded: ivaDescontable };
    for (const { k } of CAMPOS) {
      const n = Number(String(v[k] ?? "").replace(",", "."));
      if (Number.isFinite(n)) cuerpo[k] = n;
    }
    // `correr` recibe una FUNCIÓN, no una ruta. La primera versión le pasaba
    // la cadena y una detectora lo atrapó: una ruta donde va una función no
    // falla al compilar, falla al pulsar el botón, y ahí ya es tarde.
    correr(() => apiFetch(`/procurement/orders/${ordenId}/costeo`,
      { method: "PUT", body: JSON.stringify(cuerpo) }));
  }

  return (
    <div data-costeo-importacion={String(ordenId)} style={{ display: "grid", gap: 10 }}>
      <Aviso />

      {!d.tiene_costeo ? (
        <p data-sin-costeo="1" style={{ fontSize: 11.5, color: "var(--muted)", margin: 0 }}>
          {d.detalle}
        </p>
      ) : c ? (
        <>
          {/* LA COMPARACIÓN, QUE ES LO QUE SE VIENE A VER */}
          <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "baseline" }}>
            <span style={{ fontSize: 12.5 }}>
              <span style={{ color: "var(--muted)" }}>Solo la orden: </span>
              {plata(cmp.solo_orden_cop_t, "COP")} / t
            </span>
            <span style={{ fontSize: 14, fontWeight: 700 }}>
              <span style={{ color: "var(--muted)", fontWeight: 400, fontSize: 12.5 }}>
                Costo real puesto en bodega:{" "}
              </span>
              <span data-costo-real>{plata(cmp.real_cop_t, "COP")}</span> / t
            </span>
            {cmp.sobrecosto_pct != null && (
              <span data-sobrecosto="1"
                    style={{ fontSize: 11.5, fontWeight: 600, padding: "3px 9px",
                             borderRadius: 999, background: "var(--warn-bg)",
                             color: "var(--warn-on-tint)" }}>
                +{cmp.sobrecosto_pct} %
              </span>
            )}
          </div>

          {d.toneladas > 0 && (
            <p style={{ fontSize: 11.5, color: "var(--muted)", margin: 0 }}>
              Sobre {d.toneladas.toLocaleString("es-CO")} t de esta orden, la
              diferencia contra valorar al precio del proveedor es{" "}
              <strong>{plata(cmp.sobrecosto_total_cop, "COP")}</strong>.
            </p>
          )}

          {/* EL DESGLOSE. Un total sin él no se defiende ante nadie. */}
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
            <tbody>
              {c.lines.map((l) => (
                <tr key={l.sequence}>
                  <td style={{ padding: "3px 0", color: "var(--muted)" }}>{l.concept}</td>
                  <td style={{ padding: "3px 0", textAlign: "right" }}>
                    {plata(l.amount_cop_t, "COP")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {c.vat_excluded && (
            <p style={{ fontSize: 11, color: "var(--muted)", margin: 0 }}>
              El IVA no entra al costo porque se marcó como descontable. Si en
              esta importación no lo fuera, el costo por tonelada subiría.
            </p>
          )}
        </>
      ) : (
        <p style={{ fontSize: 11.5, color: "var(--muted)", margin: 0 }}>{d.detalle}</p>
      )}

      {puedeEditar && (
        <div>
          <button onClick={() => setAbierto((x) => !x)}
                  style={{ ...inputEstilo, width: "auto", padding: "5px 12px",
                           cursor: "pointer", fontSize: 12 }}>
            {abierto ? "Cerrar" : d.tiene_costeo ? "Corregir el costeo" : "Cargar el costeo de importación"}
          </button>

          {abierto && (
            <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
              <label style={{ fontSize: 11.5, display: "grid", gap: 3 }}>
                <span style={{ color: "var(--muted)" }}>
                  Incotérmino — dice qué trae ya incluido el precio del proveedor
                </span>
                <select value={incoterm} onChange={(e) => setIncoterm(e.target.value)}
                        style={inputEstilo}>
                  {INCOTERMS.map((i) => <option key={i} value={i}>{i}</option>)}
                </select>
              </label>

              <div style={{ display: "grid",
                            gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                            gap: 8 }}>
                {CAMPOS.map(({ k, t, u, obligatorio }) => (
                  <label key={k} style={{ fontSize: 11.5, display: "grid", gap: 3 }}>
                    <span style={{ color: "var(--muted)" }}>
                      {t} <span style={{ opacity: 0.8 }}>· {u}</span>
                      {obligatorio && <strong style={{ color: "var(--danger-on-tint)" }}> *</strong>}
                    </span>
                    {/* Arrancan VACÍOS. Un arancel «típico» sembrado es cómo
                        el sistema entrega una cifra que parece correcta. */}
                    <input inputMode="decimal" value={v[k] ?? ""}
                           onChange={(e) => setV((p) => ({ ...p, [k]: e.target.value }))}
                           style={inputEstilo} />
                  </label>
                ))}
              </div>

              <label style={{ fontSize: 11.5, display: "flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" checked={ivaDescontable}
                       onChange={(e) => setIvaDescontable(e.target.checked)} />
                <span>
                  El IVA de esta importación es descontable
                  <span style={{ color: "var(--muted)" }}>
                    {" "}— si lo es, no es costo; si no, sí
                  </span>
                </span>
              </label>

              <p style={{ fontSize: 11, color: "var(--muted)", margin: 0 }}>
                La tasa de cambio se guarda <strong>con este costeo</strong>: si
                se buscara al vuelo, el mismo costeo daría otro número cada día
                y la operación dejaría de poder defenderse.
              </p>

              <div>
                <button data-guardar-costeo onClick={guardar} disabled={obrando}
                        style={{ ...inputEstilo, width: "auto", padding: "6px 14px",
                                 cursor: obrando ? "not-allowed" : "pointer",
                                 fontWeight: 600, fontSize: 12 }}>
                  {obrando ? "Guardando…" : "Guardar el costeo"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
