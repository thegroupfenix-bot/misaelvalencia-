import React, { useState } from "react";
import { Card, Btn, Chip, Field } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";
import { plata } from "../lib/plata.js";

// ─── GOS-491 · EL COSTEO DE LA OPERACIÓN, EN PANTALLA ───────────────────────
//
// Cierra la Tarea 6. Hasta ahora la etapa COSTOS avanzaba cuando alguien
// marcaba la evidencia como entregada: una casilla, no un costeo.
//
// LO QUE ESTA PANTALLA TIENE QUE HACER BIEN, Y POR QUÉ
//
//   · EL CATÁLOGO DE CATEGORÍAS LO PIDE AL SERVIDOR. Copiarlo acá sería una
//     lista escrita dos veces, y el día que se desfase la pantalla ofrecería
//     una categoría que el servidor rechaza.
//
//   · AVISA DEL DOBLE CONTEO ANTES DE ESCRIBIR. El servidor avisa al guardar
//     —y ese aviso llega solo, porque `useAccion` antepone el aviso del
//     servidor al mensaje de éxito—, pero avisar DESPUÉS de que alguien tecleó
//     el importe es tarde: se avisa al elegir la categoría.
//
//   · LA MONEDA DE LA LÍNEA SE PIDE SIEMPRE, y si no es la del costeo, la tasa
//     y su fuente también. El servidor lo exige; la pantalla tiene que pedirlo
//     ANTES, porque un formulario que se rechaza al enviar hace escribir todo
//     dos veces.
//
//   · LA PLATA SE TECLEA EN UNIDADES MAYORES Y SE MANDA EN MENORES. Pedirle a
//     alguien que escriba «400000000» para cuatro millones es pedirle que se
//     equivoque.

const PASO_A_MENOR = 100;  // Las tres monedas del grupo tienen dos decimales.

export default function CosteoDeOperacion({ operationId, puedeEditar = true }) {
  const { datos, cargando, error, recargar } = useDatos(
    `/operations-spine/${operationId}/costeo`);
  const cat = useDatos("/operations-spine/costeo/catalogos");
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => recargar() });
  const [cuadro, setCuadro] = useState(false);
  const [categoria, setCategoria] = useState("");
  const [moneda, setMoneda] = useState("");

  if (cargando) {
    return <Card><span style={{ opacity: 0.6 }}>Cargando el costeo…</span></Card>;
  }
  if (error) return <Card tone="danger">{error.message}</Card>;

  const costeo = datos?.costeo || null;

  // GOS-491 · EL FALLO DEL CATÁLOGO TAMBIÉN SE DICE.
  //
  // Manejaba el error de la carga principal y NO el de la segunda. Si el
  // catálogo de categorías no carga, el desplegable sale vacío: un 500 se lee
  // como «no hay categorías», nadie puede agregar una línea y nadie sabe por
  // qué. Lo encontró la detectora `fallo-no-es-lista-vacia`, que existe
  // exactamente para esto.
  const falloCatalogo = cat.error ? cat.error.message : null;

  const categorias = cat.datos?.categorias || [];
  const traenFlete = cat.datos?.ya_traen_flete || [];
  const traenSeguro = cat.datos?.ya_traen_seguro || [];
  const abierto = costeo?.status === "BORRADOR";
  const inc = costeo?.incoterm || "";

  // El aviso ANTES de teclear, no después.
  const yaIncluido =
    categoria === "FLETE" && traenFlete.includes(inc) ? "flete"
    : categoria === "SEGURO" && traenSeguro.includes(inc) ? "seguro"
    : null;

  const otraMoneda = !!moneda && !!costeo && moneda.toUpperCase() !== costeo.currency;

  async function abrirCosteo() {
    await correr(() => apiFetch(`/operations-spine/${operationId}/costeo`,
      { method: "POST", body: {} }), "Costeo abierto.");
  }

  async function agregar(e) {
    e.preventDefault();
    const f = new FormData(e.target);
    const mayor = Number(String(f.get("importe") || "").replace(/[^0-9.-]/g, ""));
    if (!Number.isFinite(mayor)) return;
    await correr(() => apiFetch(
      `/operations-spine/costeo/${costeo.costing_id}/lineas`,
      { method: "POST", body: {
        category: f.get("categoria"),
        concept: String(f.get("concepto") || ""),
        // Se redondea antes de pasar a enteros: 40000.005 * 100 en coma
        // flotante no da un entero, y el servidor lo rechaza con razón.
        amount_minor: Math.round(mayor * PASO_A_MENOR),
        currency: String(f.get("moneda") || "").toUpperCase() || undefined,
        rate: f.get("tasa") ? Number(f.get("tasa")) : undefined,
        rate_source: String(f.get("fuente") || "") || undefined,
        note: String(f.get("nota") || "") || undefined,
      } }), "Línea agregada.");
    setCuadro(false); setCategoria(""); setMoneda("");
  }

  async function cerrarCosteo() {
    await correr(() => apiFetch(
      `/operations-spine/costeo/${costeo.costing_id}/cerrar`,
      { method: "POST", body: {} }), "Costeo cerrado.");
  }

  return (
    <Card tone="surface" data-costeo="operacion">
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 8 }}>
        <strong style={{ fontSize: 13.5 }}>Costeo</strong>
        {costeo && (
          <Chip tone={abierto ? "warn" : "ok"}>
            {abierto ? "BORRADOR" : "CERRADO"}
          </Chip>
        )}
      </div>

      <Aviso />

      {!costeo ? (
        <div style={{ marginTop: 8 }}>
          {/* QUE NO HAYA COSTEO NO ES UN ERROR: es el estado normal de una
              operación que todavía no llegó a la etapa de costos. */}
          <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "0 0 8px" }}>
            Esta operación todavía no tiene costeo. Se abre con la moneda de la
            operación y se le van agregando los conceptos.
          </p>
          {puedeEditar && (
            <Btn onClick={abrirCosteo} disabled={obrando}>Abrir el costeo</Btn>
          )}
        </div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap",
                        margin: "10px 0", fontSize: 12.5 }}>
            <span><strong>{plata(costeo.total_minor / PASO_A_MENOR, costeo.currency)}</strong>
              <span style={{ color: "var(--muted)" }}> total</span></span>
            {costeo.costo_por_unidad_minor !== null ? (
              <span>
                <strong>{plata(costeo.costo_por_unidad_minor / PASO_A_MENOR, costeo.currency)}</strong>
                <span style={{ color: "var(--muted)" }}>
                  {" "}por {costeo.uom || "unidad"}
                </span>
              </span>
            ) : (
              // Se DICE por qué falta, en vez de dejar un hueco.
              <span style={{ color: "var(--muted)" }}>{costeo.sin_costo_por_unidad}</span>
            )}
            {inc && <Chip tone="info">{inc}</Chip>}
          </div>

          {costeo.monedas_de_origen?.length > 1 && (
            <p style={{ fontSize: 11.5, color: "var(--muted)", margin: "0 0 8px" }}>
              Hay líneas en {costeo.monedas_de_origen.join(", ")}. El total está
              en {costeo.currency}, convertido con las tasas registradas en cada
              línea — no con la de hoy.
            </p>
          )}

          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr>
                {["Categoría", "Concepto", "Importe", "En " + costeo.currency].map((h, i) => (
                  <th key={h} style={{ textAlign: i >= 2 ? "right" : "left",
                                       padding: "4px 8px 4px 0",
                                       borderBottom: "1px solid var(--line)",
                                       color: "var(--muted)", fontWeight: 600 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(costeo.lineas || []).map((l) => (
                <tr key={l.id}>
                  <td style={{ padding: "4px 8px 4px 0" }}>
                    <Chip tone="neutral">{l.category}</Chip>
                  </td>
                  <td style={{ padding: "4px 8px 4px 0", color: "var(--fg)" }}>
                    {l.concept}
                    {l.rate && (
                      <span style={{ color: "var(--muted)", fontSize: 11 }}>
                        {" "}· {l.rate} {l.rate_source ? `(${l.rate_source})` : ""}
                      </span>
                    )}
                  </td>
                  <td style={{ padding: "4px 0", textAlign: "right",
                               color: "var(--muted)",
                               fontVariantNumeric: "tabular-nums" }}>
                    {plata(l.amount_minor / PASO_A_MENOR, l.currency)}
                  </td>
                  <td style={{ padding: "4px 0 4px 10px", textAlign: "right",
                               color: "var(--fg)",
                               fontVariantNumeric: "tabular-nums" }}>
                    {plata(l.amount_target_minor / PASO_A_MENOR, costeo.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {abierto && puedeEditar && (
            <div style={{ marginTop: 10 }}>
              {falloCatalogo && (
                <p data-fallo-catalogo="1"
                   style={{ margin: "0 0 8px", fontSize: 11.5, padding: "6px 8px",
                            background: "var(--danger-bg)",
                            color: "var(--on-danger)", borderRadius: 6 }}>
                  No se pudo cargar el catálogo de categorías: {falloCatalogo}.
                  Sin él no se puede agregar una línea — y el desplegable vacío
                  no significa que no haya categorías.
                </p>
              )}
              {!cuadro ? (
                <div style={{ display: "flex", gap: 8 }}>
                  <Btn onClick={() => setCuadro(true)}>Agregar una línea</Btn>
                  <Btn onClick={cerrarCosteo} disabled={obrando}>Cerrar el costeo</Btn>
                </div>
              ) : (
                <form onSubmit={agregar} style={{ display: "grid", gap: 8 }}>
                  <Field label="Categoría">
                    <select name="categoria" required style={inputEstilo}
                            value={categoria}
                            onChange={(e) => setCategoria(e.target.value)}>
                      <option value="">Elija…</option>
                      {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </Field>

                  {/* EL AVISO ANTES DE TECLEAR EL IMPORTE. El servidor también
                      avisa al guardar, pero avisar después de que alguien
                      escribió la cifra es tarde. */}
                  {yaIncluido && (
                    <p data-aviso-incoterm="1"
                       style={{ margin: 0, fontSize: 11.5, padding: "6px 8px",
                                background: "var(--warn-bg)",
                                color: "var(--warn-on-tint)", borderRadius: 6 }}>
                      El incotérmino {inc} YA INCLUYE el {yaIncluido}. Si esta
                      línea es ese mismo {yaIncluido}, el costo queda inflado y
                      el precio de venta sale de acá. Si es otro distinto, déjelo
                      dicho en la nota.
                    </p>
                  )}

                  <Field label="Concepto">
                    <input name="concepto" required minLength={2} style={inputEstilo}
                           placeholder="Qué es este costo" />
                  </Field>
                  <Field label={`Importe`}>
                    <input name="importe" required inputMode="decimal"
                           style={inputEstilo} placeholder="40000.00" />
                  </Field>
                  <Field label="Moneda de la línea">
                    <input name="moneda" style={inputEstilo}
                           placeholder={costeo.currency} value={moneda}
                           onChange={(e) => setMoneda(e.target.value)} />
                  </Field>

                  {otraMoneda && (
                    <>
                      <p style={{ margin: 0, fontSize: 11.5, color: "var(--muted)" }}>
                        Esta línea está en {moneda.toUpperCase()} y el costeo se
                        presenta en {costeo.currency}. La tasa y su fuente son
                        obligatorias: una conversión sin tasa registrada no se
                        puede volver a calcular después.
                      </p>
                      <Field label="Tasa">
                        <input name="tasa" required inputMode="decimal"
                               style={inputEstilo} placeholder="4000" />
                      </Field>
                      <Field label="Fuente de la tasa">
                        <input name="fuente" required minLength={3} style={inputEstilo}
                               placeholder="TRM del día, contrato, factura…" />
                      </Field>
                    </>
                  )}

                  <Field label="Nota">
                    <input name="nota" style={inputEstilo} />
                  </Field>
                  <div style={{ display: "flex", gap: 8 }}>
                    <Btn type="submit" disabled={obrando}>Guardar la línea</Btn>
                    <Btn onClick={() => { setCuadro(false); setCategoria(""); setMoneda(""); }}>
                      Cancelar
                    </Btn>
                  </div>
                </form>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
