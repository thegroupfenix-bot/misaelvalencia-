// GOS-218 · Las reservas de inventario.
//
// QUÉ CUBRE
//
//   GET   /procurement/reservations
//   POST  /procurement/reservations
//   PATCH /procurement/reservations/:id/release
//   GET   /procurement/stock   (para ver físico, reservado y disponible)
//
// POR QUÉ EXISTE
//
// `inventory_reservations` se **leía** en dos sitios —la grilla de existencias
// calcula `disponible = físico − reservado`, y la guarda de salidas bloquea
// cuando lo disponible no alcanza— y **nadie la escribía**. Así que «disponible»
// era siempre igual a «físico»: el sistema dejaba **prometer dos veces la misma
// mercancía**, y la guarda no podía proteger nada.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · LAS TRES CIFRAS JUNTAS: físico, reservado y disponible. Con una sola no
//     se sabe si falta mercancía o si alguien ya la comprometió, y son dos
//     problemas distintos: uno se arregla comprando y el otro hablando.
//
// 2 · NO SE RESERVA MÁS DE LO DISPONIBLE. El servidor lo rechaza con las tres
//     cifras, y la pantalla no ofrece el botón: una reserva por encima de lo
//     que hay promete mercancía que no existe.
//
// 3 · LIBERAR NO BORRA. La reserva queda marcada, porque una que desaparece
//     deja sin explicar por qué el disponible cambió.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtNum } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

export default function ReservasDeInventario() {
  const reservas = useDatos("/procurement/reservations");
  const stock = useDatos("/procurement/stock");
  const [f, setF] = useState({ item_id: "", warehouse_id: "", quantity: "",
                               operation_id: "" });
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { reservas.recargar(); stock.recargar(); } });

  if (reservas.error) {
    return <Fallo error={reservas.error} que="las reservas"
             onRecargar={reservas.recargar} />;
  }

  const lista = reservas.datos?.reservations ?? [];
  const activas = lista.filter(r => r.status === "active");
  const filas = Array.isArray(stock.datos?.stock) ? stock.datos.stock
    : Array.isArray(stock.datos) ? stock.datos : [];

  // El par elegido, para mostrar sus tres cifras ANTES de reservar.
  const par = filas.find(x => String(x.item_id) === f.item_id
                           && String(x.warehouse_id) === f.warehouse_id);
  const pedido = f.quantity.trim() === "" ? null : Number(f.quantity);
  const noAlcanza = par && pedido != null && Number.isFinite(pedido)
    && pedido > Number(par.available);

  return (
    <Card>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>Reservas de inventario</strong>
        <Chip tone={activas.length ? "info" : "neutral"}>
          {activas.length} activa(s)
        </Chip>
      </div>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Una reserva baja el <strong>disponible</strong> sin mover el físico: la
        mercancía sigue en bodega y deja de poderse prometer a otro. Sin esto,
        «disponible» era siempre igual a «físico».
      </p>

      {activas.length === 0 ? (
        <Empty title="Sin reservas activas"
          hint="Mientras no haya reservas, el disponible de cada artículo es
                todo su físico." />
      ) : (
        <Table head={["Artículo", "Bodega", "Cantidad", "Operación", "Quién", ""]}>
          {activas.map(r => (
            <tr key={r.id}>
              <td>{r.sku} · {r.item_name}</td>
              <td>{r.warehouse_code}</td>
              <td>{fmtNum(r.quantity)} {r.unit}</td>
              <td>{r.operation_id || "—"}</td>
              <td>{r.created_name || "—"}</td>
              <td>
                <Btn disabled={obrando}
                  onClick={() => correr(
                    () => apiFetch(`/procurement/reservations/${r.id}/release`,
                      { method: "PATCH" }),
                    "Reserva liberada. El disponible vuelve a subir.")}>
                  Liberar
                </Btn>
              </td>
            </tr>
          ))}
        </Table>
      )}

      {lista.some(r => r.status !== "active") && (
        <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
          Las liberadas no se borran: quedan marcadas, porque una reserva que
          desaparece deja sin explicar por qué el disponible cambió.
        </p>
      )}

      <div style={{ marginTop: 14, paddingTop: 12,
                    borderTop: "1px solid var(--line)" }}>
        <strong style={{ fontSize: 13 }}>Reservar</strong>
        <div style={{ marginTop: 9, display: "grid", gap: 9,
                      gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
          <Field label="Artículo y bodega *"
                 hint="Solo los pares que tienen existencias.">
            <select style={inputEstilo} disabled={obrando}
              value={f.item_id && f.warehouse_id ? `${f.item_id}|${f.warehouse_id}` : ""}
              onChange={e => {
                const [i, w] = e.target.value.split("|");
                setF(x => ({ ...x, item_id: i || "", warehouse_id: w || "" }));
              }}>
              <option value="">Elija…</option>
              {filas.filter(x => Number(x.physical) > 0).map(x => (
                <option key={`${x.item_id}|${x.warehouse_id}`}
                  value={`${x.item_id}|${x.warehouse_id}`}>
                  {x.sku} · {x.name} — {x.warehouse_code}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Cantidad *">
            <input style={inputEstilo} value={f.quantity} disabled={obrando}
              inputMode="decimal"
              onChange={e => setF(x => ({ ...x, quantity: e.target.value }))} />
          </Field>
          <Field label="Operación" hint="Para qué operación queda comprometida.">
            <input style={inputEstilo} value={f.operation_id} disabled={obrando}
              onChange={e => setF(x => ({ ...x, operation_id: e.target.value }))} />
          </Field>
        </div>

        {par && (
          <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>
            Físico <strong>{fmtNum(par.physical)}</strong> ·
            {" "}reservado <strong>{fmtNum(par.reserved)}</strong> ·
            {" "}disponible <strong>{fmtNum(par.available)}</strong> {par.unit}
            <span style={{ color: "var(--muted)" }}>
              {" "}— con una sola cifra no se sabría si falta mercancía o si ya
              está comprometida.
            </span>
          </p>
        )}

        {noAlcanza && (
          <Card compact tone="danger" style={{ marginTop: 9 }}>
            Está pidiendo <strong>{fmtNum(pedido)}</strong> y el disponible es{" "}
            <strong>{fmtNum(par.available)}</strong>. Una reserva por encima de
            lo disponible promete mercancía que no existe, y el servidor la
            rechaza.
          </Card>
        )}

        <div style={{ marginTop: 9 }}>
          <Btn variant="primary"
            disabled={obrando || !f.item_id || !f.warehouse_id
                      || f.quantity.trim() === "" || noAlcanza}
            onClick={() => {
              correr(() => apiFetch("/procurement/reservations",
                { method: "POST", body: {
                    item_id: Number(f.item_id),
                    warehouse_id: Number(f.warehouse_id),
                    quantity: Number(f.quantity),
                    operation_id: f.operation_id.trim() || null } }),
                "Reserva creada. El disponible bajó sin mover el físico.");
              setF(x => ({ ...x, quantity: "", operation_id: "" }));
            }}>
            Reservar
          </Btn>
        </div>
      </div>
      <Aviso />
    </Card>
  );
}
