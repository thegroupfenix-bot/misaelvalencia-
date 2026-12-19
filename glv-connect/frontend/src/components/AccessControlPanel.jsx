import { useState, useEffect, useCallback } from "react";
import AreasYSusModulos from "./AreasYSusModulos.jsx";
// GOS-60 · Las empresas del grupo por fin se pueden crear desde la aplicación.
import { EmpresasDelGrupo } from "./EmpresasDelGrupo.jsx";
import { AsignacionDeCargos } from "./AsignacionDeCargos.jsx";
import { AuditoriaDeAccesos } from "./AuditoriaDeAccesos.jsx";
import { api } from "../api.js";

// Cargos y Accesos — define cargos y asigna módulos por cargo, rol o usuario.
// Requiere nivel 90 (CORPORATE_ADMIN / SUPER_ADMIN) para escribir.

const AREAS = ["DIRECCION", "COMERCIAL", "OPERACIONES", "FINANZAS", "CUMPLIMIENTO", "MEDIA", "ADMIN"];

function ModulePicker({ modules, selected, onToggle, disabled }) {
  const byCategory = modules.reduce((acc, m) => {
    (acc[m.category] ||= []).push(m);
    return acc;
  }, {});
  return (
    <div style={{ display: "grid", gap: 12 }}>
      {Object.entries(byCategory).map(([cat, mods]) => (
        <div key={cat}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", letterSpacing: 0.5, marginBottom: 4 }}>{cat}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {mods.map(m => {
              const on = selected.has(m.code);
              return (
                <button key={m.code} type="button" disabled={disabled} onClick={() => onToggle(m.code)}
                  title={m.description || m.name}
                  style={{
                    padding: "4px 10px", borderRadius: 14, fontSize: 12, cursor: disabled ? "not-allowed" : "pointer",
                    border: `1px solid ${on ? "#1B2A4A" : "#cbd5e1"}`,
                    background: on ? "#1B2A4A" : "#fff", color: on ? "#fff" : "#475569",
                  }}>
                  {m.name}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

export function AccessControlPanel({ user, showNotif }) {
  const [tab, setTab] = useState("positions");
  const [modules, setModules] = useState([]);
  const [positions, setPositions] = useState([]);
  const [roles, setRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(null);

  const canWrite = ["SUPER_ADMIN", "CORPORATE_ADMIN"].includes(user?.role);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([api.getAccessModules(), api.getPositions(), api.getAccessRoles()])
      .then(([m, p, r]) => {
        setModules(m?.modules ?? []);
        setPositions(p?.positions ?? []);
        setRoles(r?.roles ?? []);
      })
      .catch(e => showNotif(e.message, "error"))
      .finally(() => setLoading(false));
  }, [showNotif]);
  useEffect(() => { load(); }, [load]);

  const openPosition = (p) => {
    setEditing(p ? p.id : "new");
    setDraft(p
      ? { ...p, modules: new Set(p.modules) }
      : { code: "", name: "", description: "", default_role: "", area: "COMERCIAL", modules: new Set() });
  };

  const toggleModule = (code) => setDraft(d => {
    const next = new Set(d.modules);
    next.has(code) ? next.delete(code) : next.add(code);
    return { ...d, modules: next };
  });

  const savePosition = async () => {
    if (!draft?.name?.trim()) { showNotif("El nombre del cargo es obligatorio.", "error"); return; }
    if (editing === "new" && !draft.code?.trim()) { showNotif("El código del cargo es obligatorio.", "error"); return; }
    setBusy(true);
    try {
      const mods = [...draft.modules];
      if (editing === "new") {
        await api.createPosition({
          code: draft.code, name: draft.name, description: draft.description,
          default_role: draft.default_role || null, area: draft.area, modules: mods,
        });
        showNotif("Cargo creado.");
      } else {
        await api.updatePosition(editing, {
          name: draft.name, description: draft.description,
          default_role: draft.default_role || null, area: draft.area,
        });
        await api.setPositionModules(editing, mods);
        showNotif("Cargo actualizado.");
      }
      setEditing(null); setDraft(null); load();
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const removePosition = async (p) => {
    if (p.user_count > 0) {
      showNotif(`No se puede desactivar: ${p.user_count} usuario(s) tienen este cargo.`, "error");
      return;
    }
    setBusy(true);
    try { await api.deletePosition(p.id); showNotif("Cargo desactivado."); load(); }
    catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const saveRoleModules = async (role, mods) => {
    setBusy(true);
    try { await api.setRoleModules(role, mods); showNotif(`Módulos del rol ${role} actualizados.`); load(); }
    catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  if (loading) return <div style={{ padding: 16 }}><p>Cargando…</p></div>;

  return (
    <div data-testid="access-control-panel" style={{ padding: 16 }}>
      <h2>Cargos y Accesos</h2>
      <p style={{ opacity: 0.7, fontSize: 13 }}>
        Define cargos y asigna qué módulos ve cada uno. Un usuario hereda los módulos de su cargo;
        también puede dárseles o quitárseles módulos de forma individual desde Gestión Usuarios.
      </p>
      {!canWrite && <p style={{ color: "#b45309", fontSize: 13 }}>Solo lectura — se requiere nivel administrador para modificar.</p>}

      <div style={{ display: "flex", gap: 6, margin: "12px 0", borderBottom: "1px solid #e2e8f0" }}>
        {[["positions", "Cargos"], ["roles", "Roles"], ["modules", "Catálogo de módulos"],
          // GOS-60 · Crear una empresa del grupo y asignarle módulos. Hasta
          // ahora solo se podía con SQL directo sobre la base, y eso le quitaba
          // el sentido a cuatro commits de aislamiento por empresa: protegían
          // una frontera que no se podía crear.
          ["empresas", "Empresas del grupo"],
          // GOS-227 · P4 · El dueño contestó que hay que asignar a cada persona
          // su cargo del catálogo. Sin eso, el costo de personal sale en cero
          // porque se calcula POR CARGO.
          // GOS-504 · P63 · «Cada área solo ve lo que se le asigna y
          // corresponde a su área.» Las rutas sin esta pestaña serían una
          // función que nadie puede ejecutar.
          ["areas", "Qué ve cada área"],
          ["asignacion", "Asignar cargos"],
          // GOS-471 · La auditoría que el sistema grababa y nadie podía leer.
          // Las dos rutas existían desde GOS-51 y ninguna pantalla las llamaba.
          ["auditoria", "Auditoría de accesos"]].map(([k, label]) => (
          <button key={k} onClick={() => { setTab(k); setEditing(null); }}
            style={{
              padding: "6px 14px", border: "none", cursor: "pointer", fontSize: 13,
              borderBottom: tab === k ? "2px solid var(--accent)" : "2px solid transparent",
              background: "none", fontWeight: tab === k ? 600 : 400,
              color: tab === k ? "var(--accent)" : "var(--color-text-secondary)",
            }}>{label}</button>
        ))}
      </div>

      {/* ── Empresas del grupo ─────────────────────────────────────────────── */}
      {tab === "empresas" && <EmpresasDelGrupo />}

      {/* ── Asignar cargos ─────────────────────────────────────────────────── */}
      {tab === "areas" && <AreasYSusModulos user={user} showNotif={showNotif} />}
      {tab === "asignacion" && <AsignacionDeCargos showNotif={showNotif} />}

      {/* ── Auditoría de accesos ───────────────────────────────────────────── */}
      {tab === "auditoria" && <AuditoriaDeAccesos />}

      {/* ── Cargos ─────────────────────────────────────────────────────────── */}
      {tab === "positions" && (
        <>
          {canWrite && !editing && (
            <button onClick={() => openPosition(null)} style={{ marginBottom: 12, padding: "6px 14px", cursor: "pointer" }}>
              + Nuevo cargo
            </button>
          )}

          {editing && draft && (
            <div role="region" aria-label="Editor de cargo"
              style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 14, marginBottom: 16, background: "var(--surface-alt)" }}>
              <h3 style={{ marginTop: 0 }}>{editing === "new" ? "Nuevo cargo" : `Editar: ${draft.name}`}</h3>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                {editing === "new" && (
                  <label style={{ fontSize: 12 }}>Código<br />
                    <input value={draft.code} onChange={e => setDraft(d => ({ ...d, code: e.target.value }))}
                      placeholder="JEFE_BODEGA" style={{ width: 180 }} />
                  </label>
                )}
                <label style={{ fontSize: 12 }}>Nombre<br />
                  <input value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
                    placeholder="Jefe de Bodega" style={{ width: 220 }} />
                </label>
                <label style={{ fontSize: 12 }}>Área<br />
                  <select value={draft.area || ""} onChange={e => setDraft(d => ({ ...d, area: e.target.value }))}>
                    {AREAS.map(a => <option key={a} value={a}>{a}</option>)}
                  </select>
                </label>
                <label style={{ fontSize: 12 }}>Rol sugerido<br />
                  <select value={draft.default_role || ""} onChange={e => setDraft(d => ({ ...d, default_role: e.target.value }))}>
                    <option value="">— ninguno —</option>
                    {roles.map(r => <option key={r.role} value={r.role}>{r.role} ({r.level})</option>)}
                  </select>
                </label>
              </div>
              <label style={{ fontSize: 12, display: "block", marginBottom: 10 }}>Descripción<br />
                <input value={draft.description || ""} onChange={e => setDraft(d => ({ ...d, description: e.target.value }))}
                  style={{ width: "100%", maxWidth: 520 }} />
              </label>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                Módulos del cargo ({draft.modules.size})
              </div>
              <ModulePicker modules={modules} selected={draft.modules} onToggle={toggleModule} disabled={!canWrite} />
              <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
                <button disabled={busy || !canWrite} onClick={savePosition}>Guardar</button>
                <button disabled={busy} onClick={() => { setEditing(null); setDraft(null); }}>Cancelar</button>
              </div>
            </div>
          )}

          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead><tr style={{ borderBottom: "1px solid #e2e8f0" }}>
                <th align="left">Cargo</th><th align="left">Área</th><th align="left">Rol sugerido</th>
                <th align="left">Módulos</th><th align="left">Usuarios</th><th align="left">Estado</th><th />
              </tr></thead>
              <tbody>
                {positions.map(p => (
                  <tr key={p.id} data-code={p.code} style={{ borderBottom: "1px solid #f1f5f9", opacity: p.active ? 1 : 0.5 }}>
                    <td style={{ padding: "6px 0" }}><strong>{p.name}</strong><br /><span style={{ fontSize: 11, color: "var(--muted)" }}>{p.code}</span></td>
                    <td>{p.area || "—"}</td>
                    <td>{p.default_role || "—"}</td>
                    <td>{p.modules.length}</td>
                    <td>{p.user_count}</td>
                    <td>{p.active ? "Activo" : "Inactivo"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button onClick={() => openPosition(p)}>{canWrite ? "Editar" : "Ver"}</button>
                      {canWrite && p.active && <button onClick={() => removePosition(p)} disabled={busy} style={{ marginLeft: 4 }}>Desactivar</button>}
                    </td>
                  </tr>
                ))}
                {!positions.length && <tr><td colSpan={7}>Sin cargos definidos.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ── Roles ──────────────────────────────────────────────────────────── */}
      {tab === "roles" && (
        <div style={{ display: "grid", gap: 10 }}>
          <p style={{ fontSize: 12, color: "#64748b" }}>
            Módulos asignados por rol RBAC. Si un rol no tiene módulos asignados aquí, sus usuarios
            ven los módulos según el nivel del rol (comportamiento base).
          </p>
          {roles.map(r => <RoleRow key={r.role} role={r} modules={modules} canWrite={canWrite} busy={busy} onSave={saveRoleModules} />)}
        </div>
      )}

      {/* ── Catálogo ───────────────────────────────────────────────────────── */}
      {tab === "modules" && (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr style={{ borderBottom: "1px solid #e2e8f0" }}>
              <th align="left">Módulo</th><th align="left">Código</th><th align="left">Categoría</th>
              <th align="left">Nivel base</th><th align="left">Descripción</th>
            </tr></thead>
            <tbody>
              {modules.map(m => (
                <tr key={m.code} style={{ borderBottom: "1px solid #f1f5f9" }}>
                  <td style={{ padding: "6px 0" }}>{m.name}</td>
                  <td><code style={{ fontSize: 11 }}>{m.code}</code></td>
                  <td>{m.category}</td>
                  <td>{m.min_level}</td>
                  <td style={{ color: "#64748b" }}>{m.description || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function RoleRow({ role, modules, canWrite, busy, onSave }) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(new Set(role.modules));
  useEffect(() => { setSel(new Set(role.modules)); }, [role.modules]);
  const toggle = (code) => setSel(s => {
    const next = new Set(s);
    next.has(code) ? next.delete(code) : next.add(code);
    return next;
  });
  return (
    <div style={{ border: "1px solid #e2e8f0", borderRadius: 6, padding: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <strong style={{ minWidth: 190 }}>{role.role}</strong>
        <span style={{ fontSize: 12, color: "#64748b" }}>nivel {role.level}</span>
        <span style={{ fontSize: 12, color: "#64748b" }}>
          {role.modules.length ? `${role.modules.length} módulo(s)` : "sin configurar (usa nivel)"}
        </span>
        <button onClick={() => setOpen(o => !o)} style={{ marginLeft: "auto" }}>{open ? "Cerrar" : "Configurar"}</button>
      </div>
      {open && (
        <div style={{ marginTop: 10 }}>
          <ModulePicker modules={modules} selected={sel} onToggle={toggle} disabled={!canWrite} />
          <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
            <button disabled={busy || !canWrite} onClick={() => onSave(role.role, [...sel])}>Guardar</button>
            <button disabled={busy || !canWrite} onClick={() => { setSel(new Set()); onSave(role.role, []); }}>
              Limpiar (volver a nivel)
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
