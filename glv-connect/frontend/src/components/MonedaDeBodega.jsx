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

export default function MonedaDeBodega() {
  const bodegas = useDatos("/procurement/warehouses");
  const monedas = useDatos("/finance/currencies");
  const [elegida, setElegida] = useState({});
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
        <Table head={["Código", "Bodega", "País", "Moneda", "Declarar", ""]}>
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
              </tr>
            );
          })}
        </Table>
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
