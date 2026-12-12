// GOS-208 · Recibir mercancía contra una orden de compra.
//
// QUÉ CUBRE
//
//   GET  /procurement/orders            las órdenes, para elegir una
//   GET  /procurement/orders/:id        la orden con sus líneas y lo PENDIENTE
//   GET  /procurement/warehouses        dónde se recibe
//   POST /procurement/orders/:id/receipts
//
// POR QUÉ EXISTE
//
// `POST /orders/:id/receipts` es la entrada de mercancía al inventario: crea el
// movimiento de la bodega, crea o reusa el lote y marca cuánto se recibió de
// cada línea. Estaba sin pantalla, y construirla era imposible por una razón
// anterior: **ninguna consulta devolvía las líneas con lo que falta por
// recibir**. El listado de órdenes leía cantidad y costo solo para el total.
//
// Dos piezas bien escritas y nada que las conecte, igual que la factura sin su
// XML. Por eso GOS-208 agregó el detalle de la orden antes de la pantalla.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · LO PENDIENTE LO CALCULA EL SERVIDOR, no la pantalla. Si cada pantalla
//     resta por su cuenta, una lo redondea distinto y el recibo se pasa de lo
//     pedido — y el servidor lo rechaza con un error que parece un misterio.
//
// 2 · UNA ORDEN QUE NO ESTÁ EMITIDA NO MUESTRA EL FORMULARIO. El servidor
//     exige `issued` o `partially_received` y contesta 409; ofrecer el
//     formulario para que falle enseña que los botones mienten.
//
// 3 · LA CANTIDAD VA VACÍA, NO EN CERO NI EN «TODO LO PENDIENTE». Prellenar con
//     lo pendiente invita a confirmar sin contar, y lo que entra al inventario
//     es lo que de verdad llegó al muelle. Hay un botón para copiar lo
//     pendiente, que es distinto de que venga puesto.
//
// 4 · EL LOTE Y LA FECHA DE VENCIMIENTO son del renglón, no del recibo: dos
//     líneas del mismo recibo pueden venir en lotes distintos.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtNum, fmtMoneda } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

export default function RecibirMercancia() {
  const ordenes = useDatos("/procurement/orders");
  const [abierta, setAbierta] = useState(null);
  // Un contador, no un booleano: recibir dos veces seguidas tiene que recargar
  // las actas las dos veces, y un booleano que ya está en `true` no cambia.
  const [actasVersion, setActasVersion] = useState(0);

  // GOS-308 · Si las órdenes fallan, las ACTAS SIGUEN SALIENDO. Antes este
  // retorno temprano se llevaba toda la tarjeta, y las actas no dependen de las
  // órdenes: un fallo en una lectura dejaba sin ver lo que ya está registrado.
  if (ordenes.error) {
    return (
      <Card>
        <strong>Recepción de mercancía</strong>
        <div style={{ marginTop: 10 }}>
          <Fallo error={ordenes.error} que="las órdenes de compra"
                 onRecargar={ordenes.recargar} />
        </div>
        <ActasRecibidas version={actasVersion} />
      </Card>
    );
  }

  // El listado del servidor es un arreglo, no un objeto con llave.
  const lista = Array.isArray(ordenes.datos) ? ordenes.datos : [];
  // Solo las que se pueden recibir: una orden en borrador no tiene nada que
  // recibir todavía, y mostrarla acá haría buscar un botón que no existe.
  const recibibles = lista.filter(
    o => o.status === "issued" || o.status === "partially_received");

  return (
    <Card>
      <strong>Recepción de mercancía</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Lo que se recibe acá <strong>entra al inventario de la bodega</strong>:
        crea el movimiento, el lote y marca la línea de la orden. Es la entrada
        que después sustenta el pago al proveedor.
      </p>

      {recibibles.length === 0 ? (
        <Empty title="Ninguna orden emitida esperando mercancía"
          hint="Solo se recibe contra una orden emitida. Una orden en borrador
                todavía no se emitió al proveedor." />
      ) : (
        <Table head={["Código", "Proveedor", "Estado", "Esperada", "Total", ""]}>
          {recibibles.map(o => (
            <tr key={o.id}>
              <td>{o.code}</td>
              <td>{o.supplier_name}</td>
              <td>
                <Chip tone={o.status === "partially_received" ? "warn" : "info"}>
                  {o.status === "partially_received" ? "parcial" : "emitida"}
                </Chip>
              </td>
              <td>{o.expected_date || "—"}</td>
              {/* `fmtMoneda(valor, FILA)`: el segundo argumento es la fila, de donde
                  saca la moneda. Pasarle `o.currency` dejaría el total sin
                  moneda —un número que parece exacto y no se sabe de qué es—.
                  Lo vi leyendo el ayudante antes de compilar, que es más barato
                  que verlo en la pantalla. */}
              <td>{fmtMoneda(o.total, o)}</td>
              <td>
                <Btn onClick={() => setAbierta(abierta === o.id ? null : o.id)}>
                  {abierta === o.id ? "Cerrar" : "Recibir"}
                </Btn>
              </td>
            </tr>
          ))}
        </Table>
      )}

      {abierta != null && (
        <div style={{ marginTop: 12 }}>
          <Recepcion orderId={abierta} onHecho={() => {
            ordenes.recargar(); setActasVersion(v => v + 1);
          }} />
        </div>
      )}

      <ActasRecibidas version={actasVersion} />
    </Card>
  );
}

// GOS-308 · Las actas ya recibidas.
//
// POR QUÉ ESTÁ ACÁ Y NO EN SU PROPIO MÓDULO
//
// El acta se crea en esta pantalla, así que acá es donde se busca después. Un
// módulo aparte obligaría a recordar dónde quedó lo que se acaba de registrar.
//
// Hasta GOS-308 el acta se podía crear y NO SE PODÍA LEER: la fila se veía una
// sola vez, en la respuesta del POST. El movimiento de inventario sí aparece en
// el kardex y guarda el id del acta, pero no había a quién preguntarle por ese
// id — el rastro existía cortado en el último tramo.
//
// Lo que esta tabla dice y que no es obvio: la CANTIDAD del renglón es lo que
// trajo ESTA acta, no el total recibido de la orden. Una orden se recibe en
// varias actas, y confundir las dos cifras es creer que falta mercancía que ya
// llegó. Por eso el detalle muestra las tres: lo pedido, lo recibido en total y
// lo de esta acta.
function ActasRecibidas({ version }) {
  const actas = useDatos(`/procurement/receipts?limit=50&v=${version}`);
  const [abierta, setAbierta] = useState(null);

  if (actas.error) {
    return <div style={{ marginTop: 14 }}>
      <Fallo error={actas.error} que="las actas de recepción"
             onRecargar={actas.recargar} />
    </div>;
  }

  const lista = actas.datos?.receipts || [];

  return (
    <div style={{ marginTop: 18, borderTop: "1px solid var(--line)", paddingTop: 14 }}>
      <strong>Actas de recepción registradas</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        El acta es el papel con el que se reclama un faltante: dice qué llegó de
        verdad, a qué bodega, quién lo recibió y con qué remisión del proveedor.
      </p>

      {lista.length === 0 ? (
        <Empty title="Todavía no hay actas registradas"
          hint="Cada recepción que se registre arriba queda acá, con su remisión
                y sus renglones." />
      ) : (
        <Table head={["Acta", "Orden", "Proveedor", "Bodega", "Recibió",
                      "Fecha", "Remisión", "Renglones", ""]}>
          {lista.map(a => (
            <tr key={a.id}>
              <td>{a.code}</td>
              <td>{a.order_code}</td>
              <td>{a.supplier_name || "—"}</td>
              <td>{a.warehouse_name || "—"}</td>
              <td>{a.received_name || "—"}</td>
              <td>{(a.received_at || "").slice(0, 16).replace("T", " ") || "—"}</td>
              {/* La remisión puede faltar —es opcional en el formulario— y un
                  vacío sin guion se lee como columna corrida. */}
              <td>{a.document_ref || "—"}</td>
              <td>{fmtNum(a.line_count)}</td>
              <td>
                <Btn onClick={() => setAbierta(abierta === a.id ? null : a.id)}>
                  {abierta === a.id ? "Cerrar" : "Ver"}
                </Btn>
              </td>
            </tr>
          ))}
        </Table>
      )}

      {abierta != null && <DetalleDeActa id={abierta} />}
    </div>
  );
}

function DetalleDeActa({ id }) {
  const acta = useDatos(`/procurement/receipts/${id}`);

  if (acta.error) {
    return <div style={{ marginTop: 10 }}>
      <Fallo error={acta.error} que="el detalle del acta"
             onRecargar={acta.recargar} />
    </div>;
  }
  if (!acta.datos) return null;

  const items = acta.datos.items || [];
  return (
    <div style={{ marginTop: 12 }}>
      <strong style={{ fontSize: 13 }}>
        Acta {acta.datos.code} · orden {acta.datos.order_code}
      </strong>
      {acta.datos.notes && (
        <p style={{ margin: "4px 0 8px", fontSize: 12.5 }}>
          <span style={{ color: "var(--muted)" }}>Observación: </span>
          {acta.datos.notes}
        </p>
      )}
      {items.length === 0 ? (
        <Empty title="Esta acta no tiene renglones"
          hint="Un acta sin renglones no sustenta ninguna entrada de inventario.
                Si acaba de registrarla, vuelva a cargar." />
      ) : (
        <Table head={["Artículo", "Unidad", "Pedido", "Recibido en total",
                      "En esta acta", "Lote", "Vence"]}>
          {items.map(l => (
            <tr key={l.id}>
              <td>{l.description}</td>
              <td>{l.unit || "—"}</td>
              <td>{fmtNum(l.ordered_quantity)}</td>
              {/* Lo recibido EN TOTAL sale del renglón de la orden, no de una
                  suma hecha acá: si cada pantalla la calcula, dos dan cifras
                  distintas del mismo faltante. */}
              <td>{fmtNum(l.received_total)}</td>
              <td><strong>{fmtNum(l.quantity)}</strong></td>
              <td>{l.lot_code || "—"}</td>
              <td>{l.expiry_date || "—"}</td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

function Recepcion({ orderId, onHecho }) {
  const d = useDatos(`/procurement/orders/${orderId}`);
  const bodegas = useDatos("/procurement/warehouses");
  const [bodega, setBodega] = useState("");
  const [docRef, setDocRef] = useState("");
  const [notas, setNotas] = useState("");
  // Por línea: cuánto llegó, su lote y su vencimiento.
  const [renglones, setRenglones] = useState({});
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { d.recargar(); onHecho?.(); } });

  if (d.error) {
    return <Fallo error={d.error} que="la orden" onRecargar={d.recargar} />;
  }
  if (d.cargando) return <Card compact><em>Cargando la orden…</em></Card>;

  const orden = d.datos ?? {};
  const items = orden.items ?? [];
  const deposito = Array.isArray(bodegas.datos) ? bodegas.datos : [];

  const puesto = (id, campo) => (renglones[id]?.[campo] ?? "");
  const poner = (id, campo, valor) =>
    setRenglones(r => ({ ...r, [id]: { ...(r[id] || {}), [campo]: valor } }));

  // Solo las líneas con cantidad escrita entran al recibo: un recibo con todas
  // las líneas en cero no es un recibo.
  const aEnviar = items
    .filter(l => String(puesto(l.id, "cantidad")).trim() !== "")
    .map(l => ({
      purchase_order_item_id: l.id,
      quantity: Number(puesto(l.id, "cantidad")),
      lot_code: String(puesto(l.id, "lote")).trim() || null,
      expiry_date: String(puesto(l.id, "vence")).trim() || null,
    }));

  const sePasa = aEnviar.some(x => {
    const linea = items.find(l => l.id === x.purchase_order_item_id);
    return linea && x.quantity > Number(linea.pendiente ?? 0) + 1e-9;
  });

  async function recibir() {
    await correr(() => apiFetch(
      `/procurement/orders/${orderId}/receipts`,
      { method: "POST", body: {
          warehouse_id: Number(bodega),
          document_ref: docRef.trim() || null,
          notes: notas.trim() || null,
          items: aEnviar } }),
      "Mercancía recibida. El inventario de la bodega quedó movido.");
    setRenglones({});
    setDocRef(""); setNotas("");
  }

  return (
    <Card compact>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>{orden.code}</strong>
        <Chip>{orden.supplier_name}</Chip>
        {orden.currency && <Chip tone="neutral">{orden.currency}</Chip>}
      </div>

      {!orden.puede_recibir ? (
        <div style={{ marginTop: 10 }}>
          <Empty title={`Esta orden está en «${orden.status}»`}
            hint="Solo se recibe contra una orden emitida o parcialmente
                  recibida. El servidor lo rechaza, así que el formulario no se
                  ofrece: un botón que falla enseña que los botones mienten." />
        </div>
      ) : (
        <>
          <div style={{ marginTop: 10 }}>
            <Table head={["Qué", "Pedido", "Recibido", "Falta", "Llegó ahora",
                          "Lote", "Vence"]}>
              {items.map(l => (
                <tr key={l.id}>
                  <td>{l.description}</td>
                  <td>{fmtNum(l.quantity)} {l.unit}</td>
                  <td>{fmtNum(l.received_quantity)}</td>
                  <td>
                    {Number(l.pendiente) > 0
                      ? <strong>{fmtNum(l.pendiente)}</strong>
                      : <Chip tone="ok">completa</Chip>}
                  </td>
                  <td>
                    {Number(l.pendiente) > 0 ? (
                      <div style={{ display: "flex", gap: 4,
                                    alignItems: "center" }}>
                        <input style={{ ...inputEstilo, width: 90 }}
                          inputMode="decimal" disabled={obrando}
                          value={puesto(l.id, "cantidad")}
                          onChange={e => poner(l.id, "cantidad", e.target.value)} />
                        <Btn onClick={() => poner(l.id, "cantidad",
                                                   String(l.pendiente))}
                          disabled={obrando}>todo</Btn>
                      </div>
                    ) : "—"}
                  </td>
                  <td>
                    <input style={{ ...inputEstilo, width: 110 }}
                      disabled={obrando || !(Number(l.pendiente) > 0)}
                      value={puesto(l.id, "lote")}
                      onChange={e => poner(l.id, "lote", e.target.value)} />
                  </td>
                  <td>
                    <input style={{ ...inputEstilo, width: 130 }}
                      placeholder="2027-06-30"
                      disabled={obrando || !(Number(l.pendiente) > 0)}
                      value={puesto(l.id, "vence")}
                      onChange={e => poner(l.id, "vence", e.target.value)} />
                  </td>
                </tr>
              ))}
            </Table>
          </div>

          <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--muted)" }}>
            La cantidad va <strong>vacía a propósito</strong>: lo que entra al
            inventario es lo que de verdad llegó al muelle, no lo que se pidió.
            El botón «todo» copia lo que falta, que es distinto de que venga
            puesto.
          </p>

          <div style={{ marginTop: 12, display: "grid", gap: 10,
                        gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
            <Field label="Bodega donde se recibe *"
              hint="Tiene que ser de la misma empresa que la orden.">
              <select style={inputEstilo} value={bodega} disabled={obrando}
                onChange={e => setBodega(e.target.value)}>
                <option value="">Elija la bodega</option>
                {deposito.map(b => (
                  <option key={b.id} value={b.id}>{b.code} · {b.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Remisión del proveedor"
              hint="El papel con el que llegó la mercancía.">
              <input style={inputEstilo} value={docRef} disabled={obrando}
                onChange={e => setDocRef(e.target.value)} />
            </Field>
            <Field label="Observaciones">
              <input style={inputEstilo} value={notas} disabled={obrando}
                onChange={e => setNotas(e.target.value)} />
            </Field>
          </div>

          {sePasa && (
            <Card compact tone="danger" style={{ marginTop: 10 }}>
              Hay un renglón con <strong>más de lo que falta</strong>. El
              servidor lo rechaza y no recibe nada del recibo: si de verdad
              llegó más de lo pedido, eso se resuelve con el proveedor antes de
              entrarlo al inventario.
            </Card>
          )}

          <div style={{ marginTop: 10 }}>
            <Btn variant="primary" onClick={recibir}
              disabled={obrando || !bodega || aEnviar.length === 0 || sePasa}>
              {obrando ? "Recibiendo…"
                : `Recibir ${aEnviar.length || ""} renglón(es)`}
            </Btn>
          </div>
          <Aviso />
        </>
      )}
    </Card>
  );
}
