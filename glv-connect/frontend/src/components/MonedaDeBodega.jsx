// GOS-213 · Declarar la moneda de una bodega.
//
// QUÉ CUBRE
//
//   GET   /procurement/warehouses
//   GET   /finance/currencies
//   PATCH /procurement/warehouses/:id/currency
//
// POR QUÉ EXISTE
//
// Las bodegas se crearon antes de que la columna de moneda existiera, así que
// hay bodegas **sin moneda declarada**. El endpoint para declararla existía sin
// pantalla, y la lista de bodegas del panel mostraba código, nombre y país — no
// la moneda. O sea que ni se veía cuáles le faltan.
//
// Una bodega sin moneda hace que la valorización de su inventario sea un número
// sin unidad, y el tablero ya avisa cuando mezcla monedas. Esto es lo que
// permite arreglarlo.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · LA LISTA DE MONEDAS LA SIRVE EL SERVIDOR (`GET /finance/currencies`). El
//     servidor rechaza una que no conozca, así que una lista escrita acá
//     ofrecería monedas que no entran — y el día que se agregue una, la
//     pantalla no la tendría.
//
// 2 · DECLARAR LA MONEDA NO TOCA LOS MOVIMIENTOS YA REGISTRADOS, y la respuesta
//     dice cuántos quedaron sin ella. Un costo capturado en dólares no se
//     vuelve pesos porque alguien declare después que la bodega es colombiana:
//     reescribirlos cambiaría una valorización que ya se reportó.
//
// 3 · CAMBIAR UNA MONEDA YA DECLARADA se advierte aparte. No es lo mismo
//     declarar la que faltaba que cambiar la que estaba: lo segundo deja los
//     movimientos viejos contados en la anterior, y eso hay que saberlo antes.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// ─── GOS-219 · LAS UBICACIONES, EN LA MISMA PANTALLA ────────────────────────
//
// `warehouse_locations` tenía tabla y nadie la escribía, y la columna
// `location_id` del movimiento —que dice DÓNDE quedó la mercancía dentro de la
// bodega— no la llenaba ninguna ruta: el inventario sabía cuánto hay y no dónde
// está.
//
// Va acá y no en una pantalla aparte porque es la misma pregunta sobre la misma
// bodega: cómo está organizada. Una entrada de menú más para tres campos es lo
// que hace que nadie la encuentre.
function Ubicaciones({ bodega, obrando, correr }) {
  const d = useDatos(bodega ? `/procurement/warehouses/${bodega.id}/locations` : null);
  const [codigo, setCodigo] = useState("");
  const [nombre, setNombre] = useState("");

  if (!bodega) return null;
  if (d.error) {
    return <Fallo error={d.error} que="las ubicaciones" onRecargar={d.recargar} />;
  }
  const lista = d.datos?.locations ?? [];

  return (
    <Card compact style={{ marginTop: 10 }}>
      <strong style={{ fontSize: 13 }}>
        Ubicaciones de {bodega.code} · {bodega.name}
      </strong>
      {lista.length === 0 ? (
        <p style={{ margin: "6px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          Sin ubicaciones: los movimientos de esta bodega no van a decir{" "}
          <strong>dónde</strong> quedó la mercancía.
        </p>
      ) : (
        <div style={{ marginTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}>
          {lista.map(u => (
            <Chip key={u.id} tone={u.active ? "neutral" : "warn"}>
              {u.code}{u.name ? ` · ${u.name}` : ""}
            </Chip>
          ))}
        </div>
      )}

      <div style={{ marginTop: 9, display: "grid", gap: 8,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Código *" hint="Único DENTRO de esta bodega.">
          <input style={inputEstilo} value={codigo} disabled={obrando}
            placeholder="P1-A3"
            onChange={e => setCodigo(e.target.value.toUpperCase())} />
        </Field>
        <Field label="Nombre">
          <input style={inputEstilo} value={nombre} disabled={obrando}
            placeholder="Pasillo 1, estante A3"
            onChange={e => setNombre(e.target.value)} />
        </Field>
      </div>
      <div style={{ marginTop: 9 }}>
        <Btn disabled={obrando || !codigo.trim()}
          onClick={async () => {
            await correr(() => apiFetch(
              `/procurement/warehouses/${bodega.id}/locations`,
              { method: "POST", body: { code: codigo.trim(),
                                        name: nombre.trim() || null } }),
              "Ubicación creada.");
            setCodigo(""); setNombre(""); d.recargar();
          }}>
          Agregar la ubicación
        </Btn>
      </div>
    </Card>
  );
}

export default function MonedaDeBodega() {
  const bodegas = useDatos("/procurement/warehouses");
  const monedas = useDatos("/finance/currencies");
  const [elegida, setElegida] = useState({});
  const [abierta, setAbierta] = useState(null);
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => bodegas.recargar() });

  if (bodegas.error) {
    return <Fallo error={bodegas.error} que="las bodegas"
             onRecargar={bodegas.recargar} />;
  }

  const lista = Array.isArray(bodegas.datos) ? bodegas.datos : [];
  const codigos = Object.keys(monedas.datos?.currencies ?? {});
  const sinMoneda = lista.filter(b => !b.currency);

  return (
    <Card>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>Moneda de cada bodega</strong>
        <Chip tone={sinMoneda.length ? "warn" : "ok"}>
          {sinMoneda.length} sin declarar
        </Chip>
      </div>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Una bodega sin moneda hace que la valorización de su inventario sea un
        número <strong>sin unidad</strong>. Declararla <strong>no toca los
        movimientos ya registrados</strong>: un costo capturado en otra moneda no
        cambia porque ahora se declare ésta.
      </p>

      {lista.length === 0 ? (
        <Empty title="Sin bodegas" />
      ) : (
        <Table head={["Código", "Bodega", "País", "Moneda", "Declarar", "",
                      "Ubicaciones"]}>
          {lista.map(b => {
            const nueva = elegida[b.id] ?? "";
            const cambia = !!b.currency && nueva && nueva !== b.currency;
            return (
              <tr key={b.id}>
                <td>{b.code}</td>
                <td>{b.name}</td>
                <td>{b.country || "—"}</td>
                <td>
                  {b.currency
                    ? <Chip tone="ok">{b.currency}</Chip>
                    : <Chip tone="warn">sin declarar</Chip>}
                </td>
                <td>
                  <select style={{ ...inputEstilo, width: 130 }} value={nueva}
                    disabled={obrando}
                    onChange={e => setElegida(x => ({ ...x, [b.id]: e.target.value }))}>
                    <option value="">
                      {codigos.length ? "Elija…" : "Cargando monedas…"}
                    </option>
                    {codigos.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </td>
                <td>
                  <Btn variant={cambia ? "danger" : "primary"}
                    disabled={obrando || !nueva || nueva === b.currency}
                    onClick={() => correr(
                      () => apiFetch(`/procurement/warehouses/${b.id}/currency`,
                        { method: "PATCH", body: { currency: nueva } }),
                      cambia
                        ? `Moneda cambiada a ${nueva}. Los movimientos anteriores siguen contados en ${b.currency}.`
                        : `Moneda ${nueva} declarada.`)}>
                    {cambia ? "Cambiar" : "Declarar"}
                  </Btn>
                </td>
                <td>
                  <Btn onClick={() => setAbierta(abierta === b.id ? null : b.id)}>
                    {abierta === b.id ? "Cerrar" : "Ver"}
                  </Btn>
                </td>
              </tr>
            );
          })}
        </Table>
      )}

      {/* Las ubicaciones de la bodega abierta: cómo está organizada por dentro. */}
      {abierta != null && (
        <Ubicaciones bodega={lista.find(b => b.id === abierta)}
                     obrando={obrando} correr={correr} />
      )}

      {lista.some(b => b.currency && elegida[b.id] && elegida[b.id] !== b.currency) && (
        <Card compact tone="warn" style={{ marginTop: 10 }}>
          Está <strong>cambiando</strong> una moneda ya declarada, no
          declarando la que faltaba. Los movimientos registrados con la anterior
          <strong> siguen contados en ella</strong> y la valorización va a
          mostrar las dos por separado.
        </Card>
      )}

      <Aviso />
    </Card>
  );
}
