// GOS-67 · Órdenes de servicio.
//
// POR QUÉ ESTA PANTALLA INSISTE EN LA BASE DE PRECIO
//
// Porque es el dato que se pierde y el que más cuesta. «$50 000» no significa
// nada sin «por tonelada»: la misma cifra puede ser quinientos mil o cinco
// millones según la base, y es la discusión que se tiene con el proveedor el día
// de la factura.
//
// Así que la base va primero, el formulario cambia según ella —FIJO esconde la
// cantidad— y el total se muestra calculado POR EL SERVIDOR mientras se escribe.
//
// EL TOTAL NO SE CALCULA ACÁ
//
// Se pide a `/service-orders/calcular`. Un total calculado dos veces —una en el
// navegador y otra en el servidor— es un total que algún día va a diferir, y el
// que la gente cree es el que vio en pantalla.

import React, { useState, useEffect } from "react";
import { Card, Btn, Chip, Field, Empty } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const TONO_ESTADO = {
  BORRADOR: "neutral", EN_APROBACION: "warn", APROBADA: "info",
  PRESTADA: "ok", RECHAZADA: "danger", ANULADA: "neutral",
};

const ETIQUETA_BASE = {
  HORA: "por hora", TONELADA: "por tonelada", TURNO: "por turno",
  VIAJE: "por viaje", UNIDAD: "por unidad", FIJO: "precio fijo",
};

export function OrdenesDeServicio() {
  const cat = useDatos("/service-orders/catalogs");
  const ordenes = useDatos("/service-orders?limit=60");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { ordenes.recargar(); cat.recargar(); },
  });

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Card>
        <strong>Órdenes de servicio</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
          Lo que compras tiene con la orden de compra, los <strong>servicios</strong>{" "}
          no lo tenían: una cuadrilla, una fumigación, un survey, un
          agenciamiento. Una orden de servicio no se cierra cuando llega
          mercancía —no llega ninguna— sino cuando <strong>alguien acepta que el
          servicio se prestó</strong>.
        </p>
        <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          La <strong>base de precio</strong> es obligatoria: «$50 000» no
          significa nada sin «por tonelada». El total lo calcula el servidor.
        </p>
        <Aviso />
      </Card>

      <Nueva cat={cat} obrando={obrando} correr={correr} />

      <Card>
        <strong>Órdenes</strong>
        <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
          {(ordenes.datos?.ordenes ?? []).length === 0
            ? <Empty icon="○" title="Sin órdenes de servicio"
                     hint="Cree una antes de contratar: una orden después del hecho no autoriza nada." />
            : ordenes.datos.ordenes.map(o => (
                <Fila key={o.id} o={o} obrando={obrando} correr={correr} />
              ))}
        </div>
      </Card>
    </div>
  );
}

// ─── Crear ──────────────────────────────────────────────────────────────────

function Nueva({ cat, obrando, correr }) {
  const [abierto, setAbierto] = useState(false);
  const [nuevaCat, setNuevaCat] = useState(false);
  const [f, setF] = useState({
    supplier_name: "", supplier_tax_id: "", service_category: "", scope: "",
    price_basis: "", quantity: "", unit_price: "", currency: "COP",
    service_from: "", service_to: "", cost_center: "",
  });

  const categorias = cat.datos?.categories ?? [];
  const bases = cat.datos?.bases ?? [];
  const sinCantidad = new Set(cat.datos?.sin_cantidad ?? ["FIJO"]);
  const necesitaCantidad = f.price_basis && !sinCantidad.has(f.price_basis);

  // El total, pedido AL SERVIDOR mientras se escribe.
  const [total, setTotal] = useState(null);
  useEffect(() => {
    const listoParaCalcular = f.price_basis && f.unit_price &&
      (!necesitaCantidad || f.quantity);
    if (!listoParaCalcular) { setTotal(null); return; }
    let vivo = true;
    apiFetch(`/service-orders/calcular?base=${encodeURIComponent(f.price_basis)}` +
      `&cantidad=${encodeURIComponent(f.quantity)}` +
      `&precio=${encodeURIComponent(f.unit_price)}` +
      `&moneda=${encodeURIComponent(f.currency)}`)
      .then(r => { if (vivo) setTotal(r); })
      // Si el cálculo falla —una cifra a medias mientras se teclea— no se
      // muestra nada en vez de un error: el formulario todavía se está
      // llenando y un error por cada tecla es ruido.
      .catch(() => { if (vivo) setTotal(null); });
    return () => { vivo = false; };
  }, [f.price_basis, f.quantity, f.unit_price, f.currency, necesitaCantidad]);

  // Al elegir la categoría, se sugiere su base habitual. Es una sugerencia y no
  // una imposición: una cuadrilla se contrata por turno o por tonelada según el
  // cliente.
  const elegirCategoria = (code) => {
    const c = categorias.find(x => x.code === code);
    setF(p => ({ ...p, service_category: code,
                 price_basis: p.price_basis || c?.default_basis || "" }));
  };

  const listo = f.supplier_name.trim().length >= 3 && f.service_category &&
                f.scope.trim().length >= 10 && f.price_basis && f.unit_price &&
                (!necesitaCantidad || f.quantity);

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <strong>Nueva orden de servicio</strong>
        <Btn onClick={() => setAbierto(v => !v)}>
          {abierto ? "Cancelar" : "Crear"}
        </Btn>
      </div>

      {abierto && (
        <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="proveedor" style={{ flex: 1, minWidth: 200 }}>
              <input value={f.supplier_name} style={inputEstilo}
                     onChange={e => setF({ ...f, supplier_name: e.target.value })} />
            </Field>
            <Field label="NIT"
                   hint="El mismo proveedor escrito de dos formas es dos proveedores.">
              <input value={f.supplier_tax_id} style={inputEstilo}
                     onChange={e => setF({ ...f, supplier_tax_id: e.target.value })} />
            </Field>
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <Field label="servicio">
              <select value={f.service_category} style={inputEstilo}
                      onChange={e => elegirCategoria(e.target.value)}>
                <option value="">— elija —</option>
                {categorias.map(c => (
                  <option key={c.code} value={c.code}>
                    {c.label}{c.status === "PROPUESTO" ? " · propuesto" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Btn onClick={() => setNuevaCat(v => !v)}>
              {nuevaCat ? "Cerrar" : "No está en el menú"}
            </Btn>
          </div>

          {nuevaCat && (
            <NuevaCategoria bases={bases} obrando={obrando} correr={correr}
                            onHecho={() => setNuevaCat(false)} />
          )}

          <Field label="qué se contrató"
                 hint="El alcance es lo que se compara contra lo prestado cuando alguien tenga que aceptarlo. «CUADRILLA» no dice nada; «cuadrilla de ocho hombres para descargue de 680 sacos en bodega 3» sí.">
            <input value={f.scope} style={inputEstilo}
                   onChange={e => setF({ ...f, scope: e.target.value })} />
          </Field>

          {/* LA BASE DE PRECIO, Y EL FORMULARIO CAMBIA CON ELLA */}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <Field label="cómo se cobra">
              <select value={f.price_basis} style={inputEstilo}
                      onChange={e => setF({ ...f, price_basis: e.target.value,
                                            quantity: "" })}>
                <option value="">— elija —</option>
                {bases.map(b => (
                  <option key={b} value={b}>{ETIQUETA_BASE[b] || b}</option>
                ))}
              </select>
            </Field>

            {necesitaCantidad && (
              <Field label={`cuántas (${(ETIQUETA_BASE[f.price_basis] || "").replace("por ", "")})`}
                     hint="Sin puntos ni comas de miles.">
                <input value={f.quantity} style={{ ...inputEstilo, width: 120 }}
                       inputMode="decimal"
                       onChange={e => setF({ ...f, quantity: e.target.value })} />
              </Field>
            )}

            <Field label={necesitaCantidad ? "precio de una" : "precio del servicio"}>
              <input value={f.unit_price} style={{ ...inputEstilo, width: 150 }}
                     onChange={e => setF({ ...f, unit_price: e.target.value })} />
            </Field>

            <Field label="moneda">
              <select value={f.currency} style={{ ...inputEstilo, width: 100 }}
                      onChange={e => setF({ ...f, currency: e.target.value })}>
                {["COP", "USD", "BRL", "EUR"].map(m => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </Field>
          </div>

          {/* EL TOTAL, CALCULADO POR EL SERVIDOR */}
          {total?.ok && (
            <div style={{ padding: "10px 13px", borderRadius: 8,
                          border: "1px solid var(--line)",
                          background: "color-mix(in srgb, var(--ok) 7%, transparent)" }}>
              <strong style={{ fontSize: 15 }}>
                {total.total.toLocaleString("es-CO")} {total.currency}
              </strong>
              <span style={{ fontSize: 12.5, color: "var(--muted)", marginLeft: 8 }}>
                {necesitaCantidad
                  ? `${f.quantity} × ${total.unit_price.toLocaleString("es-CO")} ${ETIQUETA_BASE[f.price_basis] || ""}`
                  : ETIQUETA_BASE[f.price_basis] || ""}
                {" · calculado por el servidor"}
              </span>
            </div>
          )}

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="desde">
              <input type="date" value={f.service_from} style={inputEstilo}
                     onChange={e => setF({ ...f, service_from: e.target.value })} />
            </Field>
            <Field label="hasta">
              <input type="date" value={f.service_to} style={inputEstilo}
                     onChange={e => setF({ ...f, service_to: e.target.value })} />
            </Field>
            <Field label="centro de costo"
                   hint="Es el área que paga, y con ella se busca quién tiene autoridad sobre el monto.">
              <input value={f.cost_center} style={inputEstilo}
                     onChange={e => setF({ ...f, cost_center: e.target.value })} />
            </Field>
          </div>

          <div>
            <Btn variant="primary" disabled={obrando || !listo}
                 onClick={() => correr(
                   () => apiFetch("/service-orders", { method: "POST", body: {
                     ...f,
                     supplier_tax_id: f.supplier_tax_id.trim() || undefined,
                     quantity: necesitaCantidad ? f.quantity : undefined,
                     service_from: f.service_from || undefined,
                     service_to: f.service_to || undefined,
                     cost_center: f.cost_center.trim() || undefined,
                   } }),
                   "Orden creada en borrador.").then(r => { if (r) setAbierto(false); })}>
              Crear en borrador
            </Btn>
          </div>
        </div>
      )}
    </Card>
  );
}

function NuevaCategoria({ bases, obrando, correr, onHecho }) {
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [basis, setBasis] = useState("");

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12,
                  display: "grid", gap: 10 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Field label="código">
          <input value={code} style={inputEstilo} placeholder="BUZO_COMERCIAL"
                 onChange={e => setCode(e.target.value)} />
        </Field>
        <Field label="cómo se llama" style={{ flex: 1, minWidth: 180 }}>
          <input value={label} style={inputEstilo}
                 placeholder="Buceo comercial e inspección de casco"
                 onChange={e => setLabel(e.target.value)} />
        </Field>
        <Field label="base habitual">
          <select value={basis} style={inputEstilo}
                  onChange={e => setBasis(e.target.value)}>
            <option value="">— ninguna —</option>
            {bases.map(b => <option key={b} value={b}>{ETIQUETA_BASE[b] || b}</option>)}
          </select>
        </Field>
      </div>
      <p style={{ margin: 0, fontSize: 11.5, color: "var(--muted)" }}>
        Entra marcada como <strong>PROPUESTO</strong>: se puede usar desde ya, y
        dirección decide después si pasa a ser una categoría oficial.
      </p>
      <div>
        <Btn disabled={obrando || code.trim().length < 3 || label.trim().length < 3}
             onClick={() => correr(
               () => apiFetch("/service-orders/catalogs/categoria",
                 { method: "POST",
                   body: { code, label, default_basis: basis || undefined } }),
               "Categoría agregada como propuesta.").then(r => { if (r) onHecho(); })}>
          Agregar al menú
        </Btn>
      </div>
    </div>
  );
}

// ─── Una orden ──────────────────────────────────────────────────────────────

function Fila({ o, obrando, correr }) {
  const [aceptando, setAceptando] = useState(false);
  const [anulando, setAnulando] = useState(false);

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8,
                  padding: "10px 12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10,
                    flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                        flexWrap: "wrap" }}>
            <strong style={{ fontSize: 13.5 }}>{o.order_code}</strong>
            <Chip tone={TONO_ESTADO[o.status] || "neutral"}>{o.status}</Chip>
            <Chip tone="info" mono>
              {o.total.toLocaleString("es-CO")} {o.currency}
            </Chip>
            <Chip tone="neutral">{ETIQUETA_BASE[o.price_basis] || o.price_basis}</Chip>
            {o.diferencia !== null && o.diferencia !== 0 && (
              <Chip tone={o.diferencia > 0 ? "danger" : "warn"} mono>
                prestado {o.diferencia > 0 ? "+" : ""}
                {o.diferencia.toLocaleString("es-CO")}
              </Chip>
            )}
          </div>
          <div style={{ marginTop: 4, fontSize: 12.5 }}>
            {o.supplier_name}
            {o.category_label ? ` · ${o.category_label}` : ""}
          </div>
          <div style={{ marginTop: 3, fontSize: 11.5, color: "var(--muted)" }}>
            {o.scope}
          </div>
          <div style={{ marginTop: 3, fontSize: 11.5, color: "var(--muted)" }}>
            {o.quantity !== null ? `${o.quantity} × ${o.unit_price.toLocaleString("es-CO")} · ` : ""}
            {o.creada_por ? `creada por ${o.creada_por}` : ""}
            {o.aprobada_por ? ` · aprobada por ${o.aprobada_por}` : ""}
            {o.aceptada_por ? ` · aceptada por ${o.aceptada_por}` : ""}
            {o.cost_center ? ` · ${o.cost_center}` : ""}
          </div>
          {o.acceptance_note && (
            <div style={{ marginTop: 4, fontSize: 11.5 }}>
              conformidad: {o.acceptance_note}
            </div>
          )}
          {o.cancellation_reason && (
            <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
              anulada: {o.cancellation_reason}
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {o.transiciones.includes("EN_APROBACION") && (
            <Btn variant="primary" disabled={obrando}
                 onClick={() => correr(
                   () => apiFetch(`/service-orders/${o.id}/aprobacion`,
                                  { method: "POST" }),
                   "Enviada a aprobación.")}>
              Enviar a aprobación
            </Btn>
          )}
          {o.status === "EN_APROBACION" && (
            // No hay botón de «aprobar»: la autorización se responde en su
            // propio módulo, con la cadena por monto. Acá solo se LEE el
            // resultado. Poner un aprobar aquí sería una segunda puerta a lo
            // mismo.
            <Btn disabled={obrando}
                 onClick={() => correr(
                   () => apiFetch(`/service-orders/${o.id}/sincronizar-autorizacion`,
                                  { method: "POST" }),
                   "Autorización consultada.")}>
              Consultar autorización
            </Btn>
          )}
          {o.transiciones.includes("PRESTADA") && !aceptando && (
            <Btn variant="primary" disabled={obrando}
                 onClick={() => setAceptando(true)}>
              Aceptar servicio
            </Btn>
          )}
          {o.transiciones.includes("ANULADA") && !anulando && (
            <Btn variant="danger" disabled={obrando}
                 onClick={() => setAnulando(true)}>
              Anular
            </Btn>
          )}
        </div>
      </div>

      {aceptando && (
        <Aceptar o={o} obrando={obrando} correr={correr}
                 onCerrar={() => setAceptando(false)} />
      )}
      {anulando && (
        <Anular o={o} obrando={obrando} correr={correr}
                onCerrar={() => setAnulando(false)} />
      )}
    </div>
  );
}

function Aceptar({ o, obrando, correr, onCerrar }) {
  const [note, setNote] = useState("");
  const [real, setReal] = useState("");
  const fijo = o.price_basis === "FIJO";

  return (
    <div style={{ marginTop: 12, border: "1px solid var(--line)", borderRadius: 8,
                  padding: 12, display: "grid", gap: 10 }}>
      <p style={{ margin: 0, fontSize: 12.5, opacity: .8 }}>
        Aceptar es lo que habilita el pago. <strong>Quien creó la orden no puede
        aceptarla</strong>: si la misma persona contrata y acepta, nadie
        comprobó que el servicio se prestara.
      </p>
      <Field label="qué se verificó"
             hint="«Descargue completo de 680 sacos en bodega 3, turno de la tarde». Es el soporte con el que se paga.">
        <input value={note} style={inputEstilo} autoFocus
               onChange={e => setNote(e.target.value)} />
      </Field>
      {!fijo && (
        <Field label={`${(ETIQUETA_BASE[o.price_basis] || "").replace("por ", "")} realmente prestadas`}
               hint={`Se contrataron ${o.quantity}. Si difiere, se registra aparte: el total autorizado NO se reescribe, porque dejaría una orden aprobada por una cifra y pagada por otra.`}>
          <input value={real} style={{ ...inputEstilo, width: 140 }}
                 inputMode="decimal" placeholder={String(o.quantity ?? "")}
                 onChange={e => setReal(e.target.value)} />
        </Field>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="primary" disabled={obrando || note.trim().length < 6}
             onClick={() => correr(
               () => apiFetch(`/service-orders/${o.id}/aceptar`, {
                 method: "POST",
                 body: { note: note.trim(),
                         actual_quantity: real !== "" ? real : undefined } }),
               "Servicio aceptado.").then(r => { if (r) onCerrar(); })}>
          Aceptar
        </Btn>
        <Btn variant="ghost" disabled={obrando} onClick={onCerrar}>Cancelar</Btn>
      </div>
    </div>
  );
}

function Anular({ o, obrando, correr, onCerrar }) {
  const [reason, setReason] = useState("");

  return (
    <div style={{ marginTop: 12, border: "1px solid var(--line)", borderRadius: 8,
                  padding: 12, display: "grid", gap: 10 }}>
      {o.status === "PRESTADA" && (
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--muted)" }}>
          Esta orden ya fue <strong>aceptada</strong>. Si ya se pagó, anularla no
          devuelve el dinero y hace falta una nota del proveedor.
        </p>
      )}
      <Field label="¿por qué se anula?"
             hint="Una orden que desaparece sin motivo deja sin explicar un compromiso que el proveedor puede estar esperando.">
        <input value={reason} style={inputEstilo} autoFocus
               onChange={e => setReason(e.target.value)} />
      </Field>
      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="danger" disabled={obrando || reason.trim().length < 6}
             onClick={() => correr(
               () => apiFetch(`/service-orders/${o.id}/anular`,
                 { method: "POST", body: { reason: reason.trim() } }),
               "Orden anulada.").then(r => { if (r) onCerrar(); })}>
          Anular
        </Btn>
        <Btn variant="ghost" disabled={obrando} onClick={onCerrar}>Cancelar</Btn>
      </div>
    </div>
  );
}
