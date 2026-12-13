// GOS-318 · Los prospectos que llegan del formulario del sitio web.
//
// EL HUECO QUE ESTO CIERRA
//
// El módulo tenía cuatro rutas —listar, ver el detalle, asignar y reintentar el
// aviso al agente— y CERO pantallas. El formulario del sitio escribe el
// prospecto, el sistema crea una tarea que pide revisarlo, y no había dónde
// revisarlo: entraba un prospecto comercial y nadie podía verlo sin pegarle a la
// API a mano.
//
// LO QUE ESTA PANTALLA RESPETA, Y NO ES OBVIO
//
// 1 · LA LISTA NO TRAE CORREO NI TELÉFONO, a propósito: se ve con nivel 65 y los
//     datos de contacto solo con 70, en el detalle. Así que acá NO hay columna
//     de correo. Una columna vacía donde debería ir un correo se lee como «este
//     prospecto no dejó correo», que es lo contrario de lo que pasa — y haría
//     descartar un prospecto que sí dejó cómo contactarlo.
//
// 2 · EL ESTADO DEL AVISO AL AGENTE SE VE. Asignar dispara un correo que puede
//     quedar pendiente o fallido, y hay una ruta para reintentarlo. Sin verlo,
//     se asigna un prospecto y nadie sabe si el agente se enteró — que es
//     exactamente el caso en que el prospecto se pierde.
//
// 3 · LOS AGENTES SALEN DEL SERVIDOR, que los acota por empresa. Un selector de
//     usuarios cualquiera ofrecería agentes de otra empresa del grupo, y el
//     servidor los rechaza: ofrecer lo que va a ser rechazado enseña que los
//     botones mienten.
//
// 4 · EL MOTIVO DEL RECHAZO SE MUESTRA TAL COMO LO ESCRIBE EL SERVIDOR. Son tres
//     distintos —no es agente comercial, no es de esta empresa, no tiene correo
//     corporativo— y mandan a arreglar cosas diferentes. Una frase propia acá
//     los volvería uno solo.
//
// LO QUE ESTA PANTALLA NO DECIDE
//
// A qué empresa pertenece un prospecto que llega del formulario web: la tabla
// no tiene columna de empresa. Está en las preguntas abiertas y no me lo invento.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const ESTADOS = ["", "UNASSIGNED", "ASSIGNED", "CONTACTED", "QUALIFIED", "ARCHIVED"];

const TONO_AVISO = { SENT: "ok", PENDING: "warn", FAILED: "danger" };

export default function Prospectos() {
  const [estado, setEstado] = useState("");
  const [busca, setBusca] = useState("");
  const [abierto, setAbierto] = useState(null);
  const [version, setVersion] = useState(0);

  const q = new URLSearchParams();
  if (estado) q.set("status", estado);
  if (busca.trim()) q.set("q", busca.trim());
  q.set("v", String(version));
  const leads = useDatos(`/quotes/leads?${q.toString()}`);

  if (leads.error) {
    return <Card>
      <strong>Prospectos del sitio web</strong>
      <div style={{ marginTop: 10 }}>
        <Fallo error={leads.error} que="los prospectos" onRecargar={leads.recargar} />
      </div>
    </Card>;
  }

  const filas = Array.isArray(leads.datos) ? leads.datos : (leads.datos?.leads ?? []);

  return (
    <Card>
      <strong>Prospectos del sitio web</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Cada solicitud del formulario entra acá y queda esperando a que alguien la
        asigne. El correo y el teléfono <strong>no salen en esta lista</strong>:
        están en el detalle, que pide un nivel mayor.
      </p>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="Estado">
          <select style={inputEstilo} value={estado}
                  onChange={e => setEstado(e.target.value)}>
            {ESTADOS.map(s => (
              <option key={s || "todos"} value={s}>{s || "todos"}</option>
            ))}
          </select>
        </Field>
        <Field label="Buscar" hint="Por código o por empresa.">
          <input style={inputEstilo} value={busca}
                 onChange={e => setBusca(e.target.value)} />
        </Field>
      </div>

      <div style={{ marginTop: 12 }}>
        {filas.length === 0 ? (
          <Empty title="Sin prospectos"
                 hint="Cuando alguien llene el formulario del sitio, la solicitud
                       aparece acá." />
        ) : (
          <Table head={["Código", "Tipo", "Empresa", "Destino", "Producto",
                        "Estado", "Agente", "Aviso", "Llegó", ""]}>
            {filas.map(l => (
              <tr key={l.id}>
                <td style={{ padding: "8px 13px" }}>{l.glv_code}</td>
                <td style={{ padding: "8px 13px" }}>{l.kind}</td>
                <td style={{ padding: "8px 13px" }}>{l.company || "—"}</td>
                <td style={{ padding: "8px 13px" }}>{l.destination || "—"}</td>
                <td style={{ padding: "8px 13px" }}>{l.product || "—"}</td>
                <td style={{ padding: "8px 13px" }}>
                  <Chip tone={l.lead_status === "UNASSIGNED" ? "warn" : "neutral"}>
                    {l.lead_status}
                  </Chip>
                </td>
                <td style={{ padding: "8px 13px" }}>{l.assigned_agent || "—"}</td>
                {/* El estado del aviso: asignado no quiere decir avisado. */}
                <td style={{ padding: "8px 13px" }}>
                  {l.agent_notify_state
                    ? <Chip tone={TONO_AVISO[l.agent_notify_state] || "neutral"}>
                        {l.agent_notify_state}
                        {l.agent_notify_attempts > 1 ? ` (${l.agent_notify_attempts})` : ""}
                      </Chip>
                    : "—"}
                </td>
                <td style={{ padding: "8px 13px", fontSize: 11.5 }}>
                  {fmtFecha(l.received_at)}
                  {l.receipts > 1 && (
                    <span style={{ display: "block", color: "var(--muted)" }}>
                      {l.receipts} envíos
                    </span>
                  )}
                </td>
                <td style={{ padding: "8px 13px" }}>
                  <Btn onClick={() => setAbierto(abierto === l.id ? null : l.id)}>
                    {abierto === l.id ? "Cerrar" : "Abrir"}
                  </Btn>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>

      {abierto != null && (
        <DetalleDeProspecto id={abierto}
          onCambio={() => { setVersion(v => v + 1); }} />
      )}
    </Card>
  );
}

// El detalle trae los datos de contacto descifrados y pide nivel 70. Acá es
// donde se asigna.
function DetalleDeProspecto({ id, onCambio }) {
  const d = useDatos(`/quotes/leads/${id}`);
  const agentes = useDatos("/quotes/agents");
  const [agente, setAgente] = useState("");
  const [error, setError] = useState(null);
  const [obrando, setObrando] = useState(false);

  async function correr(fn) {
    setObrando(true); setError(null);
    try {
      const r = await fn();
      if (r?.ok === false) { setError(r.detail || r.error); return; }
      d.recargar(); onCambio?.();
    } catch (e) {
      // El motivo va TAL COMO lo escribe el servidor: son tres rechazos
      // distintos —no es agente, no es de esta empresa, no tiene correo
      // corporativo— y cada uno manda a arreglar algo diferente.
      setError(e.message);
    } finally { setObrando(false); }
  }

  if (d.error) {
    return <div style={{ marginTop: 12 }}>
      <Fallo error={d.error} que="el detalle del prospecto" onRecargar={d.recargar} />
    </div>;
  }
  if (!d.datos) return null;

  const l = d.datos.lead || d.datos;
  const lista = Array.isArray(agentes.datos) ? agentes.datos
              : (agentes.datos?.agents ?? []);

  return (
    <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
      <strong style={{ fontSize: 13.5 }}>{l.glv_code}</strong>

      <div style={{ marginTop: 8, display: "grid", gap: 4, fontSize: 12.5,
                    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        {[["company", "Empresa"], ["contact_name", "Contacto"],
          ["email", "Correo"], ["phone", "Teléfono"],
          ["destination", "Destino"], ["product", "Producto"],
          ["quantity", "Cantidad"], ["source", "De dónde llegó"]].map(([k, et]) => (
          <div key={k}>
            <span style={{ color: "var(--muted)" }}>{et}: </span>
            {l[k] || <em style={{ opacity: 0.7 }}>no dejó</em>}
          </div>
        ))}
      </div>

      {l.agent_notify_error && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <strong style={{ fontSize: 13 }}>El aviso al agente falló</strong>
          <p style={{ margin: "4px 0 0", fontSize: 12.5 }}>{l.agent_notify_error}</p>
        </Card>
      )}

      <div style={{ marginTop: 12, display: "flex", gap: 10, flexWrap: "wrap",
                    alignItems: "flex-end" }}>
        <Field label="Asignar a"
               hint="Solo agentes comerciales activos de esta empresa, con correo corporativo.">
          <select style={inputEstilo} value={agente} disabled={obrando}
                  onChange={e => setAgente(e.target.value)}>
            <option value="">Elija…</option>
            {lista.map(a => (
              <option key={a.id} value={a.id}>
                {a.name || a.username}{a.email ? "" : " (sin correo)"}
              </option>
            ))}
          </select>
        </Field>
        <Btn variant="primary" disabled={obrando || !agente}
             onClick={() => correr(() => apiFetch(`/quotes/leads/${id}/assign`,
               { method: "PATCH", body: { agent_id: Number(agente) } }))}>
          Asignar
        </Btn>
        {/* Reintentar solo donde tiene sentido: un aviso ya enviado no se
            reintenta, y ofrecerlo haría dudar de que se haya enviado. */}
        {["PENDING", "FAILED"].includes(l.agent_notify_state) && (
          <Btn disabled={obrando}
               onClick={() => correr(() => apiFetch(`/quotes/leads/${id}/notify-agent`,
                 { method: "POST", body: {} }))}>
            Reintentar el aviso
          </Btn>
        )}
      </div>

      {error && <Card tone="danger" compact style={{ marginTop: 10 }}>{error}</Card>}
    </div>
  );
}
