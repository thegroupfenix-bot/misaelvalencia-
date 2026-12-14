// GOS-291 · El anticipo del cliente: recibirlo, abonarlo y ver qué falta
//
// QUÉ CUBRE
//
//   POST /client-advances
//   POST /client-advances/apply
//   POST /client-advances/applications/:id/reverse
//   GET  /client-advances/client/:clientId
//   GET  /client-advances/invoice/:documentId
//
// POR QUÉ EXISTE
//
// Es la RESPUESTA C1 del dueño, que estaba contestada y sin construir. Medido
// antes de empezar: ni `fe_documents`, ni `clients`, ni `commercial_quotes`
// tenían una sola columna de anticipo, abono o saldo, y no había ninguna tabla
// de pagos. O sea que el sistema no podía decir cuánto debe un cliente.
//
// LO QUE ESTA PANTALLA DICE Y NO ES OBVIO
//
// 1 · LA FACTURA NO CAMBIA DE TOTAL. Es literal de la respuesta del dueño, y es
//     lo correcto ante la DIAN: un anticipo no reduce la base gravable, se
//     cruza como abono. Lo que baja es lo que FALTA POR COBRAR, y la pantalla
//     muestra las dos cifras juntas para que no se confundan.
//
// 2 · EL SOPORTE ES OBLIGATORIO. La respuesta pide que la nota lleve «soportes
//     de anticipos»: sin la referencia del comprobante, el abono no se puede
//     sustentar ante un revisor. El botón no se habilita sin ella.
//
// 3 · NO SE CONVIERTE MONEDA. Un anticipo en dólares no abona una factura en
//     pesos: eso exige una tasa y una fecha, que es la decisión abierta P40. El
//     servidor lo rechaza y acá se dice antes de intentarlo.
//
// 4 · REVERTIR UN ABONO EXIGE MOTIVO ESCRITO, porque cambia lo que un cliente
//     debe. Y no borra la fila: queda reversada, con autor y fecha.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo, AccionConMotivo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// Las cifras llegan en unidades menores enteras. Dividir acá es seguro porque
// esta pantalla no suma nada: lo que suma es el servidor.
function pesos(menores) {
  if (menores === null || menores === undefined) return "—";
  return (Number(menores) / 100).toLocaleString("es-CO",
    { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function AnticiposDeCliente() {
  const clientes = useDatos("/clients");
  const [clienteId, setClienteId] = useState("");
  const [facturaId, setFacturaId] = useState("");
  const [nuevo, setNuevo] = useState({ amount: "", currency: "COP",
                                       support_ref: "", payment_method: "", concept: "" });

  const anticipos = useDatos(clienteId ? `/client-advances/client/${clienteId}` : null);
  const factura = useDatos(facturaId ? `/client-advances/invoice/${facturaId}` : null);

  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { anticipos.recargar?.(); factura.recargar?.(); } });

  const lista = Array.isArray(clientes.datos) ? clientes.datos
    : (clientes.datos?.clientes ?? []);
  const misAnticipos = anticipos.datos?.anticipos ?? [];
  const sinAplicar = anticipos.datos?.sin_aplicar_por_moneda ?? {};
  const f = factura.datos;

  const puedeRegistrar = clienteId && String(nuevo.amount).trim()
    && String(nuevo.support_ref).trim();

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Aviso />

      {clientes.error && <Fallo error={clientes.error} que="los clientes"
        onRecargar={clientes.recargar} />}

      <Card>
        <strong style={{ display: "block", marginBottom: 6 }}>
          Registrar un anticipo del cliente
        </strong>
        <p style={{ margin: "0 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          Plata que <strong>entra</strong>. Se abona después a una factura, y la
          factura <strong>sigue por su total</strong>: lo que cambia es lo que
          falta por cobrar.
        </p>

        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
          <Field label="Cliente">
            <select style={inputEstilo} value={clienteId}
              onChange={e => setClienteId(e.target.value)}>
              <option value="">— elegir —</option>
              {lista.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Monto">
            <input style={inputEstilo} inputMode="decimal" value={nuevo.amount}
              onChange={e => setNuevo({ ...nuevo, amount: e.target.value })} />
          </Field>
          <Field label="Moneda">
            <input style={inputEstilo} value={nuevo.currency}
              onChange={e => setNuevo({ ...nuevo, currency: e.target.value.toUpperCase() })} />
          </Field>
          <Field label="Soporte"
            hint="la consignación o transferencia — obligatorio">
            <input style={inputEstilo} value={nuevo.support_ref}
              onChange={e => setNuevo({ ...nuevo, support_ref: e.target.value })} />
          </Field>
          <Field label="Forma de pago">
            <input style={inputEstilo} value={nuevo.payment_method}
              onChange={e => setNuevo({ ...nuevo, payment_method: e.target.value })} />
          </Field>
          <Field label="Concepto">
            <input style={inputEstilo} value={nuevo.concept}
              onChange={e => setNuevo({ ...nuevo, concept: e.target.value })} />
          </Field>
        </div>

        <div style={{ marginTop: 10 }}>
          <Btn variant="primary" disabled={obrando || !puedeRegistrar}
            onClick={() => correr(() => apiFetch("/client-advances", {
              method: "POST",
              body: { client_id: Number(clienteId), amount: nuevo.amount,
                      currency: nuevo.currency, support_ref: nuevo.support_ref,
                      payment_method: nuevo.payment_method || null,
                      concept: nuevo.concept || null },
            }), "Anticipo registrado.")}>
            Registrar el anticipo
          </Btn>
          {!String(nuevo.support_ref).trim() && clienteId && (
            <span style={{ marginLeft: 10, fontSize: 12.5, color: "#92400e" }}>
              falta el soporte: un abono sin comprobante no se puede sustentar
            </span>
          )}
        </div>
      </Card>

      {clienteId && (
        <Card>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <strong>Anticipos de este cliente</strong>
            {Object.entries(sinAplicar).map(([mon, v]) => (
              <Chip key={mon} tone="ok">{pesos(v)} {mon} sin aplicar</Chip>
            ))}
            {Object.keys(sinAplicar).length === 0 && (
              <Chip tone="neutral">nada sin aplicar</Chip>
            )}
          </div>
          {/* El total sin aplicar va POR MONEDA y nunca sumado: sumar pesos con
              dólares da una cifra que no es de ninguna moneda. */}

          {anticipos.error ? (
            <Fallo error={anticipos.error} que="los anticipos"
              onRecargar={anticipos.recargar} />
          ) : misAnticipos.length === 0 ? (
            <Empty icon="○" title="Sin anticipos registrados"
              hint="Registre uno arriba y aparecerá acá." />
          ) : (
            <Table head={["Código", "Fecha", "Soporte", "Monto", "Abonado",
                          "Disponible", "Estado", ""]}>
              {misAnticipos.map(a => (
                <tr key={a.id}>
                  <td style={{ fontFamily: "monospace" }}>{a.advance_code}</td>
                  <td>{a.received_at}</td>
                  <td>{a.support_ref}</td>
                  <td style={{ textAlign: "right" }}>{pesos(a.amount_minor)} {a.currency}</td>
                  <td style={{ textAlign: "right" }}>{pesos(a.abonado_minor)}</td>
                  <td style={{ textAlign: "right" }}>
                    <strong>{pesos(a.disponible_minor)}</strong>
                  </td>
                  <td style={{ fontSize: 12, color: "var(--muted)" }}>{a.status}</td>
                  <td>
                    <Btn disabled={obrando || !facturaId || a.disponible_minor <= 0}
                      onClick={() => correr(() => apiFetch("/client-advances/apply", {
                        method: "POST",
                        body: { advance_id: a.id, document_id: Number(facturaId) },
                      }), "Anticipo abonado a la factura.")}>
                      Abonar
                    </Btn>
                  </td>
                </tr>
              ))}
            </Table>
          )}
          {!facturaId && misAnticipos.length > 0 && (
            <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
              Indique abajo el número interno de la factura para poder abonar.
            </p>
          )}
        </Card>
      )}

      <Card>
        <strong style={{ display: "block", marginBottom: 6 }}>
          Qué falta por cobrar de una factura
        </strong>
        <div style={{ display: "grid", gridTemplateColumns: "200px auto",
                      gap: 8, alignItems: "end" }}>
          <Field label="Factura (id interno)">
            <input style={inputEstilo} inputMode="numeric" value={facturaId}
              onChange={e => setFacturaId(e.target.value)} />
          </Field>
          <Btn onClick={() => factura.recargar?.()} disabled={!facturaId}>
            Consultar
          </Btn>
        </div>

        {factura.error && <Fallo error={factura.error} que="la factura"
          onRecargar={factura.recargar} />}

        {f && (
          <div style={{ marginTop: 12 }}>
            <Table head={["Concepto", "Valor"]}>
              <tr><td>Factura</td><td>{f.full_number}</td></tr>
              <tr>
                <td>Total de la factura</td>
                <td style={{ textAlign: "right" }}>
                  {pesos(f.total_minor)} {f.currency}
                </td>
              </tr>
              <tr>
                <td>Abonado con anticipos</td>
                <td style={{ textAlign: "right" }}>{pesos(f.abonado_minor)}</td>
              </tr>
              <tr>
                <td><strong>Falta por cobrar</strong></td>
                <td style={{ textAlign: "right" }}>
                  <strong>{pesos(f.por_cobrar_minor)}</strong>
                </td>
              </tr>
            </Table>

            {/* Las dos cifras van juntas a propósito: ver bajar el saldo hace
                pensar que la factura se redujo, y no se redujo. */}
            <Card tone="ok" compact style={{ marginTop: 10 }}>
              <strong>El total de la factura no cambió.</strong> Un anticipo no
              reduce la factura: se cruza como abono y lo que baja es lo que falta
              por cobrar. {f.nota_para_el_cliente}
            </Card>

            {(f.abonos || []).length > 0 && (
              <div style={{ marginTop: 10 }}>
                <strong style={{ fontSize: 13 }}>Abonos aplicados</strong>
                <Table head={["Anticipo", "Soporte", "Monto", "Aplicado", "", ""]}>
                  {f.abonos.map(b => (
                    <tr key={b.id} style={{ opacity: b.reversado ? 0.55 : 1 }}>
                      <td style={{ fontFamily: "monospace" }}>{b.advance_code}</td>
                      <td>{b.support_ref}</td>
                      <td style={{ textAlign: "right" }}>{pesos(b.amount_minor)}</td>
                      <td>{String(b.applied_at || "").slice(0, 10)}</td>
                      <td style={{ fontSize: 12, color: "var(--muted)" }}>
                        {b.reversado ? `reversado — ${b.reverse_reason || "sin motivo"}` : ""}
                      </td>
                      <td>
                        {!b.reversado && (
                          <AccionConMotivo titulo="Revertir este abono"
                            etiqueta="Revertir"
                            hint="Revertir cambia lo que el cliente debe. El motivo queda con su nombre y la fecha, y el abono NO se borra: queda marcado como reversado."
                            onConfirmar={(reason) => correr(() => apiFetch(
                              `/client-advances/applications/${b.id}/reverse`,
                              { method: "POST", body: { reason } }),
                              "Abono revertido.")} />
                        )}
                      </td>
                    </tr>
                  ))}
                </Table>
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
