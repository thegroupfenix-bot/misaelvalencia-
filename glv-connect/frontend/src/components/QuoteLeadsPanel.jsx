import { useState, useEffect, useCallback } from "react";
import { api } from "../api.js";

// Leads de cotización recibidos del formulario público (quote/sheep/eggs/catalog/home).
// Ruta de interfaz: menú lateral "Leads de cotización" (vista quote-leads). Consulta: COMPLIANCE y superiores (nivel 65+).
// Asignación manual de agente: COMMERCIAL_DIRECTOR y superiores (nivel 70+). Nunca se asigna agente automáticamente.
const KIND_LABEL = { quote: "General", sheep: "Ovinos", eggs: "Huevos", catalog: "Catálogo", home: "Inicio" };
const STATUS_LABEL = { UNASSIGNED: "Sin asignar", ASSIGNED: "Asignado", CONTACTED: "Contactado", QUALIFIED: "Calificado", ARCHIVED: "Archivado" };
// ACCEPTED = el servidor SMTP aceptó el mensaje; no prueba entrega en el buzón.
const NOTICE_LABEL = { NONE: "—", PENDING: "Pendiente", SENDING: "Enviando", ACCEPTED: "Aceptado por SMTP", FAILED: "Falló (reintentar)" };
const CAN_ASSIGN = new Set(["COMMERCIAL_DIRECTOR", "CORPORATE_ADMIN", "SUPER_ADMIN", "DIRECTOR", "DIRECTIVO", "CFO"]);

export function QuoteLeadsPanel({ user, showNotif }) {
  const [rows, setRows] = useState([]);
  const [agents, setAgents] = useState([]);
  const [filters, setFilters] = useState({ q: "", status: "", kind: "" });
  const [detail, setDetail] = useState(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const canAssign = CAN_ASSIGN.has(user?.role);

  const load = useCallback(() => {
    const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
    setLoading(true);
    api.getQuoteLeads(params).then(r => setRows(Array.isArray(r) ? r : (r?.leads ?? r?.rows ?? []))).catch(e => showNotif(e.message, "error")).finally(() => setLoading(false));
  }, [filters, showNotif]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (canAssign) api.getQuoteAgents().then(setAgents).catch(e => showNotif(e.message, "error")); }, [canAssign, showNotif]);

  const open = async (row) => {
    if (!canAssign) { setDetail(row); return; }
    try { const d = await api.getQuoteLead(row.id); setDetail(d); setChoice(d.assigned_agent ? String(d.assigned_agent) : ""); }
    catch (e) { showNotif(e.message, "error"); }
  };
  const assign = async () => {
    if (!detail || !choice || busy) return;
    setBusy(true);
    try {
      const r = await api.assignQuoteLead(detail.id, Number(choice));
      showNotif(r.agent_notify_state === "ACCEPTED" ? "Agente asignado; aviso aceptado por el servidor de correo." : `Agente asignado; aviso: ${NOTICE_LABEL[r.agent_notify_state] || r.agent_notify_state}.`);
      setDetail(null); load();
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };
  const retry = async () => {
    if (!detail || busy) return;
    setBusy(true);
    try { const r = await api.retryQuoteAgentNotice(detail.id); showNotif(`Aviso: ${NOTICE_LABEL[r.agent_notify_state] || r.agent_notify_state}`); setDetail(null); load(); }
    catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };
  const set = (k) => (e) => setFilters(f => ({ ...f, [k]: e.target.value }));

  return (
    <div data-testid="quote-leads-panel" style={{ padding: 16 }}>
      <h2>Leads de cotización</h2>
      <p style={{ opacity: 0.7, fontSize: 13 }}>Solicitudes del formulario público. Llegan sin agente; la asignación es manual{canAssign ? "" : " (requiere nivel de director comercial)"}.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
        <input aria-label="Buscar" placeholder="GLV o empresa" value={filters.q} onChange={set("q")} />
        <select aria-label="Estado" value={filters.status} onChange={set("status")}>
          <option value="">Todos los estados</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Tipo" value={filters.kind} onChange={set("kind")}>
          <option value="">Todos los tipos</option>
          {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      {loading ? <p>Cargando…</p> : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr><th align="left">GLV</th><th align="left">Tipo</th><th align="left">Empresa</th><th align="left">Producto</th><th align="left">Cantidad</th><th align="left">Destino</th><th align="left">Estado</th><th align="left">Aviso agente</th><th /></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} data-glv={r.glv_code}>
                  <td>{r.glv_code}</td><td>{KIND_LABEL[r.kind] || r.kind}</td><td>{r.company}</td><td>{r.product}</td><td>{r.quantity}</td><td>{r.destination}</td>
                  <td>{STATUS_LABEL[r.lead_status] || r.lead_status}</td><td>{NOTICE_LABEL[r.agent_notify_state] || r.agent_notify_state}</td>
                  <td><button onClick={() => open(r)}>{canAssign ? "Ver / asignar" : "Ver"}</button></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={9}>Sin solicitudes.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {detail && (
        <div role="region" aria-label="Detalle del lead" style={{ border: "1px solid #cbd5e1", borderRadius: 8, padding: 12, marginTop: 12 }}>
          <h3>{detail.glv_code}</h3>
          <p>{detail.company}{detail.contact_name ? ` · ${detail.contact_name}` : ""}</p>
          {canAssign && <p>{detail.email}{detail.phone ? ` · ${detail.phone}` : ""}</p>}
          <p>Producto: {detail.product || "—"} · Cantidad: {detail.quantity || "—"} · Destino: {detail.destination || "—"}</p>
          {detail.utm && <p>UTM: {detail.utm}</p>}
          {canAssign && (
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <select aria-label="Agente" value={choice} onChange={e => setChoice(e.target.value)}>
                <option value="">Seleccione agente…</option>
                {agents.map(a => <option key={a.id} value={a.id} disabled={!a.has_email}>{a.name || a.username}{a.has_email ? "" : " (sin correo)"}</option>)}
              </select>
              <button disabled={!choice || busy} onClick={assign}>Asignar y avisar</button>
              {detail.assigned_agent && ["PENDING", "FAILED"].includes(detail.agent_notify_state) && <button disabled={busy} onClick={retry}>Reintentar aviso</button>}
            </div>
          )}
          <p style={{ fontSize: 12, opacity: 0.7 }}>Aviso al agente: {NOTICE_LABEL[detail.agent_notify_state] || detail.agent_notify_state}. «Aceptado» indica que el servidor SMTP lo aceptó; no prueba la entrega en el buzón.</p>
          <button onClick={() => setDetail(null)}>Cerrar</button>
        </div>
      )}
    </div>
  );
}
