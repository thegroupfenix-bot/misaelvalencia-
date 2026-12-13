import { useState, useEffect, useCallback } from "react";
import { api } from "../api.js";
import { Card, Btn, Chip, Field, Table, Empty, LEVEL_TONE, tone } from "./ui/Kit.jsx";

// Seguridad — funciones, segregación de funciones y auditoría de permisos.
// Lectura desde nivel 75; escritura desde nivel 90.

export function SecurityPanel({ user, showNotif }) {
  const [tab, setTab] = useState("sod");
  const [functions, setFunctions] = useState([]);
  const [risks, setRisks] = useState([]);
  const [violations, setViolations] = useState([]);
  const [auditLog, setAuditLog] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const canWrite = ["SUPER_ADMIN", "CORPORATE_ADMIN"].includes(user?.role);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      api.getFunctions(), api.getSodRisks(), api.getSodViolations(), api.getPermissionAudit(),
    ]).then(([f, r, v, a]) => {
      // ─── GOS-346 · `a?.entries ?? []` ERA UNA GUARDA QUE NO GUARDABA ──────
      //
      // Esta línea TUMBABA LA APLICACIÓN ENTERA —no dejaba una pantalla en
      // blanco: el menú desaparecía y había que recargar— y el motivo es tan
      // fino que vale escribirlo:
      //
      // Cuando la respuesta es un ARREGLO, `a?.entries` NO es indefinido: es
      // `Array.prototype.entries`, el método incorporado. Una función. El `??`
      // solo atrapa `null` y `undefined`, así que la función PASA, React la
      // recibe como actualizador de estado, la invoca con el estado anterior
      // y revienta con «Cannot convert undefined or null to object».
      //
      // Por eso los tres hermanos estaban bien y éste no: `functions`, `risks`
      // y `violations` no son métodos de Array y salen `undefined`, así que su
      // `??` sí funciona. Comprobado uno por uno.
      //
      // `Array.isArray` es la comprobación que de verdad distingue un arreglo
      // de un método que se llama igual. Se aplica a los cuatro aunque hoy
      // solo uno choque: el día que el servidor devuelva un campo llamado
      // `keys` o `values`, la guarda ya está puesta.
      const lista = (x) => (Array.isArray(x) ? x : []);
      setFunctions(lista(f?.functions));
      setRisks(lista(r?.risks));
      setViolations(lista(v?.violations));
      setAuditLog(lista(a?.entries));
    }).catch(e => showNotif(e.message, "error")).finally(() => setLoading(false));
  }, [showNotif]);
  useEffect(() => { load(); }, [load]);

  const runScan = async () => {
    setBusy(true);
    try {
      const r = await api.runSodScan();
      setViolations(r?.violations ?? []);
      showNotif(`Revisados ${r.scanned} usuarios. ${r.violations} conflicto(s) vigente(s).`);
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const critical = violations.filter(v => v.level === "CRITICO" && v.status === "ABIERTA");

  if (loading) return <Card><p style={{ margin: 0, opacity: .7 }}>Cargando seguridad…</p></Card>;

  return (
    <div data-testid="security-panel" style={{ padding: 20, maxWidth: 1180, margin: "0 auto" }}>
      <header style={{ marginBottom: 18 }}>
        <h2 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 650, letterSpacing: "-.02em" }}>
          Seguridad y control de accesos
        </h2>
        <p style={{ margin: 0, fontSize: 13.5, color: "var(--muted)", lineHeight: 1.55 }}>
          Define qué puede hacer cada función, detecta combinaciones peligrosas de permisos
          y deja rastro de todo cambio.
        </p>
      </header>

      {critical.length > 0 && (
        <Card tone="danger" style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
            <span style={{ fontSize: 20, lineHeight: 1 }} aria-hidden>⚠</span>
            <div>
              <strong style={{ display: "block", marginBottom: 2 }}>
                {critical.length} conflicto{critical.length > 1 ? "s" : ""} crítico{critical.length > 1 ? "s" : ""} sin resolver
              </strong>
              <span style={{ fontSize: 13, color: "var(--muted)" }}>
                Hay personas que concentran permisos que deberían estar separados.
                Revísalos en la pestaña Conflictos.
              </span>
            </div>
          </div>
        </Card>
      )}

      <nav style={{ display: "flex", gap: 4, marginBottom: 16, borderBottom: "1px solid var(--line)" }}>
        {[
          ["sod", "Conflictos", violations.filter(v => v.status === "ABIERTA").length],
          ["risks", "Matriz de riesgos", risks.length],
          ["functions", "Funciones", functions.length],
          ["audit", "Auditoría", null],
        ].map(([k, label, count]) => (
          <button key={k} onClick={() => setTab(k)} style={{
            padding: "9px 15px", border: "none", background: "none", cursor: "pointer",
            fontSize: 13.5, fontWeight: tab === k ? 600 : 450,
            color: tab === k ? "var(--accent)" : "var(--muted)",
            borderBottom: `2px solid ${tab === k ? "var(--accent)" : "transparent"}`,
            display: "flex", alignItems: "center", gap: 7, transition: "color .15s",
          }}>
            {label}
            {count !== null && count > 0 && <Chip tone={k === "sod" && critical.length ? "danger" : "neutral"}>{count}</Chip>}
          </button>
        ))}
      </nav>

      {tab === "sod" && (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 12, flexWrap: "wrap" }}>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)", maxWidth: 620, lineHeight: 1.55 }}>
              Un conflicto aparece cuando una persona reúne permisos que deberían estar en manos
              distintas. Si no se puede separar, se acepta registrando un control compensatorio
              y un responsable.
            </p>
            {canWrite && <Btn onClick={runScan} disabled={busy} variant="primary">
              {busy ? "Revisando…" : "Revisar ahora"}
            </Btn>}
          </div>
          {violations.length === 0
            ? <Empty icon="✓" title="Sin conflictos detectados"
                hint="Ejecuta una revisión para analizar a todos los usuarios activos." />
            : <Table head={["Persona", "Conflicto", "Nivel", "Origen", "Estado"]}>
                {violations.map(v => (
                  <tr key={v.id}>
                    <td>
                      <strong>{v.user_name || v.username}</strong>
                      <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{v.role}</div>
                    </td>
                    <td>
                      {v.name}
                      {v.control_desc && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>
                          Control: {v.control_desc}
                        </div>
                      )}
                    </td>
                    <td><Chip tone={LEVEL_TONE[v.level]}>{v.level}</Chip></td>
                    <td style={{ fontSize: 12.5, color: "var(--muted)" }}>{v.origin || "—"}</td>
                    <td><Chip tone={v.status === "MITIGADA" ? "ok" : "warn"}>{v.status}</Chip></td>
                  </tr>
                ))}
              </Table>}
        </>
      )}

      {tab === "risks" && (
        <>
          <p style={{ margin: "0 0 12px", fontSize: 13, color: "var(--muted)", maxWidth: 680, lineHeight: 1.55 }}>
            Combinaciones de permisos que el sistema vigila. Las marcadas como críticas se
            bloquean al intentar asignarlas; el resto quedan registradas como advertencia.
          </p>
          <div style={{ display: "grid", gap: 10 }}>
            {risks.map(r => (
              <Card key={r.id} tone={r.level === "CRITICO" ? "danger" : r.level === "ALTO" ? "warn" : "neutral"}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: 14 }}>{r.name}</strong>
                    <p style={{ margin: "3px 0 0", fontSize: 13, color: "var(--muted)", lineHeight: 1.5 }}>
                      {r.description}
                    </p>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <Chip tone={LEVEL_TONE[r.level]}>{r.level}</Chip>
                    {r.risk_type === "ACCION_CRITICA" && <Chip tone="neutral">Acción sensible</Chip>}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      {tab === "functions" && (
        <>
          <p style={{ margin: "0 0 12px", fontSize: 13, color: "var(--muted)", maxWidth: 680, lineHeight: 1.55 }}>
            Una función agrupa permisos concretos y es lo que se asigna a un cargo.
            Separar «registra» de «aprueba» es lo que hace posible el control.
          </p>
          <div style={{ display: "grid", gap: 10 }}>
            {Object.entries(functions.reduce((a, f) => { (a[f.area || "GENERAL"] ||= []).push(f); return a; }, {}))
              .map(([area, fns]) => (
              <div key={area}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".06em", margin: "6px 0" }}>
                  {area}
                </div>
                <div style={{ display: "grid", gap: 8 }}>
                  {fns.map(f => (
                    <Card key={f.id} compact>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <div style={{ minWidth: 220 }}>
                          <strong style={{ fontSize: 13.5 }}>{f.name}</strong>
                          <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 2 }}>{f.description}</div>
                        </div>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "flex-start" }}>
                          {f.permissions.map(p => <Chip key={p} tone="neutral" mono>{p}</Chip>)}
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === "audit" && (
        <>
          <p style={{ margin: "0 0 12px", fontSize: 13, color: "var(--muted)", maxWidth: 680, lineHeight: 1.55 }}>
            Todo cambio de permisos queda aquí con su motivo. Es lo que se presenta ante una auditoría.
          </p>
          {auditLog.length === 0
            ? <Empty icon="○" title="Sin movimientos registrados"
                hint="Los cambios de cargos, funciones y permisos aparecerán aquí." />
            : <Table head={["Fecha", "Quién", "Acción", "Sobre", "Motivo"]}>
                {auditLog.map(e => (
                  <tr key={e.id}>
                    <td style={{ fontSize: 12.5, whiteSpace: "nowrap", color: "var(--muted)" }}>
                      {String(e.created_at || "").slice(0, 16).replace("T", " ")}
                    </td>
                    <td style={{ fontSize: 13 }}>{e.actor_username || "—"}</td>
                    <td><Chip tone="neutral">{e.action}</Chip></td>
                    <td style={{ fontSize: 13 }}>
                      {e.object_type} {e.object_ref ? <strong>{e.object_ref}</strong> : null}
                      {e.sod_note && <div><Chip tone="warn">conflicto: {e.sod_note}</Chip></div>}
                    </td>
                    <td style={{ fontSize: 12.5, color: "var(--muted)" }}>{e.reason || "—"}</td>
                  </tr>
                ))}
              </Table>}
        </>
      )}
    </div>
  );
}
