import { useState, useEffect, useCallback } from "react";
import { api } from "../api.js";
import { Card, Btn, Chip, Table, Empty, Stat, Field } from "./ui/Kit.jsx";
import { printDocument } from "./ui/printDoc.js";
import ConversacionesConClientes from "./ConversacionesConClientes.jsx";

// Reportes al Cliente — qué recibe cada cliente según su tipo de operación.

const kg  = (n) => n == null ? "—" : `${Number(n).toLocaleString("es-CO")} kg`;
const ton = (n) => n == null ? "—" : `${(Number(n) / 1000).toLocaleString("es-CO", { maximumFractionDigits: 2 })} t`;
const pct = (n) => n == null ? "—" : `${Number(n).toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 3 })} %`;
const MEDIA_ICON = { DOCUMENTO: "▤", FOTO: "▣", VIDEO: "▶" };

export function ClientReportsPanel({ user, showNotif }) {
  const [tab, setTab] = useState("operaciones");
  const [profiles, setProfiles] = useState([]);
  const [operations, setOperations] = useState([]);
  const [catalog, setCatalog] = useState({ reports: [], cargo_labels: {}, operation_labels: {} });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState(null);
  const [profileReports, setProfileReports] = useState(null);
  const [newProfile, setNewProfile] = useState(null);

  const canApprove = ["SUPER_ADMIN", "CORPORATE_ADMIN", "DIRECTOR", "DIRECTIVO",
                      "COMMERCIAL_DIRECTOR", "CFO"].includes(user?.role);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([api.getClientProfiles(), api.getClientOperations(), api.getReportCatalog()])
      .then(([p, o, c]) => {
        setProfiles(p?.profiles ?? []);
        setOperations(o?.operations ?? []);
        setCatalog(c ?? { reports: [] });
      })
      .catch(e => showNotif(e.message, "error")).finally(() => setLoading(false));
  }, [showNotif]);
  useEffect(() => { load(); }, [load]);

  const openOperation = async (id) => {
    try { setDetail(await api.getClientOperation(id)); }
    catch (e) { showNotif(e.message, "error"); }
  };

  const openProfileReports = async (p) => {
    try { setProfileReports(await api.getProfileReports(p.id)); }
    catch (e) { showNotif(e.message, "error"); }
  };

  const toggleReport = async (profileId, code, currentlyEnabled) => {
    setBusy(true);
    try {
      const current = profileReports.reports;
      const disable = current.filter(r => r.code === code ? currentlyEnabled : !r.enabled).map(r => r.code);
      await api.setProfileReports(profileId, { disable });
      setProfileReports(await api.getProfileReports(profileId));
      showNotif("Reportes del cliente actualizados.");
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const saveProfile = async () => {
    if (!newProfile?.client_name?.trim()) { showNotif("Indique el nombre del cliente.", "error"); return; }
    setBusy(true);
    try {
      await api.createClientProfile(newProfile);
      showNotif("Cliente registrado.");
      setNewProfile(null); load();
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const toggleVisibility = async (doc, operationId) => {
    setBusy(true);
    try {
      await api.setDocumentVisibility(doc.id, !doc.visible_to_client);
      showNotif(doc.visible_to_client ? "Marcado como interno." : "Visible para el cliente.");
      openOperation(operationId);
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const printSummary = (op) => printDocument({
    title: "Informe de Operación",
    number: op.operation_code,
    org: "GLV GOS — Reportes al Cliente",
    sections: [
      { label: "Operación", rows: [
        ["Cliente", op.client_name], ["Tipo de carga", op.cargo_label],
        ["Tipo de operación", op.operation_label], ["Producto", op.product || "—"],
        ["Buque", op.vessel_name || "—"], ["Conocimiento de embarque", op.bl_reference || "—"],
      ]},
      { label: "Pesos y merma", rows: [
        ["Declarado en el embarque", kg(op.declared_kg)],
        ["Recibido en descargue", kg(op.received_kg)],
        ["Entregado al cliente", kg(op.delivered_kg)],
        ["Merma en descargue", pct(op.merma_descargue_pct)],
        ["Merma en despacho", pct(op.merma_despacho_pct)],
        ["MERMA TOTAL", pct(op.merma_total_pct)],
      ]},
    ],
    signatures: ["Por GLV", "Por el cliente"],
  });

  if (loading) return <Card><p style={{ margin: 0, opacity: .7 }}>Cargando…</p></Card>;

  const abiertas = operations.filter(o => o.status === "ABIERTA");

  return (
    <div data-testid="client-reports-panel" style={{ padding: 20, maxWidth: 1180, margin: "0 auto" }}>
      <header style={{ marginBottom: 16 }}>
        <h2 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 650, letterSpacing: "-.02em" }}>
          Reportes al Cliente
        </h2>
        <p style={{ margin: 0, fontSize: 13.5, color: "var(--muted)" }}>
          Qué recibe cada cliente según su tipo de carga y de operación.
        </p>
      </header>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <Stat label="Clientes configurados" value={profiles.length} />
        <Stat label="Operaciones abiertas" value={abiertas.length} tone={abiertas.length ? "info" : "neutral"} />
        <Stat label="Reportes en catálogo" value={catalog.reports?.length ?? 0} />
      </div>

      <nav style={{ display: "flex", gap: 4, marginBottom: 16, borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
        {[["operaciones", "Operaciones"], ["conversaciones", "Conversaciones"],
          ["clientes", "Clientes"], ["catalogo", "Catálogo"]].map(([k, l]) => (
          <button key={k} onClick={() => { setTab(k); setDetail(null); setProfileReports(null); }} style={{
            padding: "9px 15px", border: "none", background: "none", cursor: "pointer",
            fontSize: 13.5, fontWeight: tab === k ? 600 : 450,
            color: tab === k ? "var(--accent)" : "var(--muted)",
            borderBottom: `2px solid ${tab === k ? "var(--accent)" : "transparent"}`,
          }}>{l}</button>
        ))}
      </nav>

      {tab === "operaciones" && (operations.length === 0
        ? <Empty icon="▤" title="Sin operaciones" hint="Cada operación agrupa los documentos que se le entregan al cliente." />
        : <Table head={["Operación", "Cliente", "Tipo", "Producto", "Merma total", "Documentos", ""]}>
            {operations.map(o => (
              <tr key={o.id}>
                <td style={{ fontSize: 12.5 }}>{o.operation_code}</td>
                <td><strong>{o.client_name}</strong>
                    {o.vessel_name && <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{o.vessel_name}</div>}</td>
                <td><Chip tone="neutral">{o.cargo_label}</Chip>
                    <div style={{ marginTop: 3 }}><Chip tone={o.operation_type === "ARMADOR" ? "info" : "neutral"}>
                      {o.operation_label}</Chip></div></td>
                <td style={{ fontSize: 12.5 }}>{o.product || "—"}</td>
                <td><strong>{pct(o.merma_total_pct)}</strong></td>
                <td style={{ fontSize: 12.5 }}>
                  {o.documents_visible} de {o.documents}
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>visibles</div></td>
                <td><Btn onClick={() => openOperation(o.id)}>Abrir</Btn></td>
              </tr>
            ))}
          </Table>)}

      {/* GOS-526 · Sin esta pestaña, la solicitud que el cliente abre desde su
          portal entra a una bandeja que nadie puede abrir desde la aplicación:
          escribe, el sistema lo guarda, y del otro lado no hay dónde leerlo. */}
      {tab === "conversaciones" && (
        <ConversacionesConClientes user={user} showNotif={showNotif}
          clientes={profiles.map(p => ({ client_id: p.client_id, client_name: p.client_name }))
                            .filter(c => c.client_id)} />
      )}

      {tab === "clientes" && (
        <>
          <div style={{ marginBottom: 12 }}>
            {!newProfile
              ? <Btn variant="primary" onClick={() => setNewProfile(
                  { client_name: "", cargo_type: "CARGA_SUELTA", operation_type: "VENTA" })}>
                  + Nuevo cliente</Btn>
              : (
                <Card>
                  <strong style={{ fontSize: 14, display: "block", marginBottom: 10 }}>Nuevo cliente</strong>
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                    <Field label="Nombre del cliente">
                      <input style={{ width: 220 }} value={newProfile.client_name}
                        onChange={e => setNewProfile(p => ({ ...p, client_name: e.target.value }))} />
                    </Field>
                    <Field label="Tipo de carga">
                      <select value={newProfile.cargo_type}
                        onChange={e => setNewProfile(p => ({ ...p, cargo_type: e.target.value }))}>
                        {Object.entries(catalog.cargo_labels || {}).map(([k, v]) =>
                          <option key={k} value={k}>{v}</option>)}
                      </select>
                    </Field>
                    <Field label="Tipo de operación">
                      <select value={newProfile.operation_type}
                        onChange={e => setNewProfile(p => ({ ...p, operation_type: e.target.value }))}>
                        {Object.entries(catalog.operation_labels || {}).map(([k, v]) =>
                          <option key={k} value={k}>{v}</option>)}
                      </select>
                    </Field>
                    <Field label="Correo de contacto">
                      <input style={{ width: 200 }} value={newProfile.contact_email || ""}
                        onChange={e => setNewProfile(p => ({ ...p, contact_email: e.target.value }))} />
                    </Field>
                    <Btn variant="primary" disabled={busy} onClick={saveProfile}>Guardar</Btn>
                    <Btn disabled={busy} onClick={() => setNewProfile(null)}>Cancelar</Btn>
                  </div>
                </Card>
              )}
          </div>

          {profiles.length === 0
            ? <Empty icon="◻" title="Sin clientes configurados"
                hint="Registre un cliente para definir qué reportes recibe." />
            : <Table head={["Cliente", "Tipo de carga", "Operación", "Reportes", "Operaciones", ""]}>
                {profiles.map(p => (
                  <tr key={p.id}>
                    <td><strong>{p.client_name}</strong>
                        {p.contact_email && <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{p.contact_email}</div>}</td>
                    <td><Chip tone="neutral">{p.cargo_label}</Chip></td>
                    <td><Chip tone={p.operation_type === "ARMADOR" ? "info" : "neutral"}>{p.operation_label}</Chip></td>
                    <td>{p.applicable_reports}</td>
                    <td>{p.operations_count}</td>
                    <td><Btn onClick={() => openProfileReports(p)}>Ver reportes</Btn></td>
                  </tr>
                ))}
              </Table>}

          {profileReports && (
            <Card style={{ marginTop: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
                <div>
                  <strong style={{ fontSize: 15 }}>{profileReports.profile.client_name}</strong>
                  <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                    Reportes que le corresponden por su tipo de operación
                  </div>
                </div>
                <Btn onClick={() => setProfileReports(null)}>Cerrar</Btn>
              </div>
              {profileReports.unexpected?.length > 0 && (
                <Card tone="warn" compact style={{ marginBottom: 10 }}>
                  Hay reportes habilitados que no corresponden a este tipo de cliente:{" "}
                  {profileReports.unexpected.join(", ")}
                </Card>
              )}
              <div style={{ display: "grid", gap: 7 }}>
                {profileReports.reports.map(r => (
                  <div key={r.code} style={{
                    display: "flex", gap: 10, alignItems: "flex-start", padding: "8px 11px",
                    border: "1px solid var(--line)", borderRadius: 7,
                    background: r.enabled ? "var(--surface)" : "var(--surface-alt)",
                    opacity: r.enabled ? 1 : .6 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong style={{ fontSize: 13.5 }}>{r.name}</strong>
                      <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{r.description}</div>
                    </div>
                    {r.overridden && <Chip tone="info">ajustado</Chip>}
                    <Btn disabled={busy || !canApprove}
                      onClick={() => toggleReport(profileReports.profile.id, r.code, r.enabled)}>
                      {r.enabled ? "Quitar" : "Habilitar"}
                    </Btn>
                  </div>
                ))}
              </div>
              {!canApprove && <p style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 8 }}>
                Se requiere nivel de aprobación para cambiar qué recibe un cliente.</p>}
            </Card>
          )}
        </>
      )}

      {tab === "catalogo" && (
        <Table head={["Reporte", "Aplica a carga", "Aplica a operación", "Origen"]}>
          {(catalog.reports || []).map(r => (
            <tr key={r.code}>
              <td><strong>{r.name}</strong>
                  <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{r.description}</div></td>
              <td style={{ fontSize: 12 }}>{r.cargo_types === "*" ? "Todas"
                : r.cargo_types.split(",").map(c => catalog.cargo_labels?.[c.trim()] || c).join(", ")}</td>
              <td style={{ fontSize: 12 }}>{r.operation_types === "*" ? "Todas"
                : r.operation_types.split(",").map(c => catalog.operation_labels?.[c.trim()] || c).join(", ")}</td>
              <td style={{ fontSize: 12, color: "var(--muted)" }}>{r.source_module || "—"}</td>
            </tr>
          ))}
        </Table>
      )}

      {detail && (
        <Card style={{ marginTop: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12, gap: 10, flexWrap: "wrap" }}>
            <div>
              <strong style={{ fontSize: 16 }}>{detail.operation.operation_code}</strong>
              <div style={{ fontSize: 13, color: "var(--muted)" }}>
                {detail.operation.client_name} · {detail.operation.cargo_label} · {detail.operation.operation_label}
              </div>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <Btn onClick={() => printSummary(detail.operation)}>Imprimir informe</Btn>
              <Btn onClick={() => setDetail(null)}>Cerrar</Btn>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            <Stat label="Declarado" value={ton(detail.operation.declared_kg)} />
            <Stat label="Recibido" value={ton(detail.operation.received_kg)} />
            <Stat label="Entregado" value={ton(detail.operation.delivered_kg)} />
            <Stat label="Merma total" value={pct(detail.operation.merma_total_pct)}
                  tone={detail.operation.merma_total_pct > 1 ? "warn" : "neutral"} />
          </div>

          <div style={{ fontSize: 12, fontWeight: 650, color: "var(--muted)", marginBottom: 7 }}>
            DOCUMENTOS Y EVIDENCIA
          </div>
          {detail.documents.length === 0
            ? <Empty icon="▤" title="Sin documentos" hint="Agregue el conocimiento de embarque, listas, fotos o videos." />
            : <div style={{ display: "grid", gap: 6 }}>
                {detail.documents.map(d => (
                  <div key={d.id} style={{ display: "flex", gap: 10, alignItems: "center",
                    padding: "8px 11px", border: "1px solid var(--line)", borderRadius: 7 }}>
                    <span style={{ fontSize: 16, opacity: .5 }} aria-hidden>{MEDIA_ICON[d.media_kind] || "▤"}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong style={{ fontSize: 13.5 }}>{d.title}</strong>
                      <div style={{ fontSize: 12, color: "var(--muted)" }}>
                        {d.doc_type}{d.issuer ? ` · ${d.issuer}` : ""}
                      </div>
                    </div>
                    <Chip tone={d.visible_to_client ? "ok" : "warn"}>
                      {d.visible_to_client ? "visible al cliente" : "interno"}
                    </Chip>
                    {canApprove && (
                      <Btn disabled={busy} onClick={() => toggleVisibility(d, detail.operation.id)}>
                        {d.visible_to_client ? "Marcar interno" : "Hacer visible"}
                      </Btn>
                    )}
                  </div>
                ))}
              </div>}

          <div style={{ fontSize: 12, fontWeight: 650, color: "var(--muted)", margin: "14px 0 7px" }}>
            REPORTES QUE LE CORRESPONDEN
          </div>
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            {detail.reports.map(r => <Chip key={r.code} tone="neutral">{r.name}</Chip>)}
          </div>
        </Card>
      )}
    </div>
  );
}
