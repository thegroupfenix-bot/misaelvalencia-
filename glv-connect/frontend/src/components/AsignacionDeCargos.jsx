// GOS-227 · P4 · Asignar a cada persona su cargo del catálogo.
//
// El dueño contestó que sí hay que asignarlos. Lo que esta pantalla hace es
// volver su media hora cinco minutos SIN tomarle la decisión:
//
//   · propone el cargo solo cuando el texto libre y el nombre del cargo son el
//     mismo texto escrito distinto, y dice por qué cuando no propone nada;
//   · exige un clic por persona — nada se aplica solo;
//   · y muestra si el cargo tiene salario costeado, porque asignar a alguien a
//     un cargo sin costear deja el total de la nómina igual en cero y parecería
//     que el sistema no funciona.

import { useState, useEffect, useCallback } from "react";
import { apiFetch } from "../api.js";

const td = { padding: "6px 8px", borderBottom: "1px solid #eef2f7", fontSize: 13 };
const th = { ...td, fontWeight: 600, color: "#64748b", textAlign: "left" };
const sel = { padding: "4px 6px", fontSize: 13, border: "1px solid #cbd5e1",
              borderRadius: 6, maxWidth: 260 };
const btn = { padding: "4px 10px", fontSize: 12, borderRadius: 6, cursor: "pointer",
              border: "1px solid #1B2A4A", background: "var(--accent)", color: "var(--accent-fg)" };

export function AsignacionDeCargos({ showNotif }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const [elegido, setElegido] = useState({});
  const [obrando, setObrando] = useState(null);

  const cargar = useCallback(() => {
    setError(null);
    apiFetch("/access/position-assignment")
      .then(r => setD(r))
      .catch(e => setError(e));
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  async function asignar(persona, positionId) {
    setObrando(persona.id);
    try {
      await apiFetch(`/access/users/${persona.id}/position`,
        { method: "PATCH", body: { position_id: Number(positionId) } });
      showNotif?.(`${persona.name}: cargo asignado`, "success");
      cargar();
    } catch (e) {
      showNotif?.(e.message, "error");
    } finally {
      setObrando(null);
    }
  }

  // Un fallo que se vea como lista vacía diría «todos tienen cargo», que es lo
  // contrario de lo que puede estar pasando.
  if (error) {
    return (
      <div style={{ padding: 12, border: "1px solid #fecaca", borderRadius: 8,
                    background: "#fef2f2", fontSize: 13 }}>
        <strong>No se pudo cargar la asignación de cargos.</strong>
        <div style={{ color: "#991b1b" }}>{error.message}</div>
        <button style={{ ...btn, marginTop: 8 }} onClick={cargar}>Reintentar</button>
      </div>
    );
  }
  if (!d) return <p style={{ fontSize: 13, color: "#64748b" }}>Cargando…</p>;

  const cargos = d.cargos || [];

  return (
    <div>
      {d.aviso && (
        <div style={{ padding: 10, border: "1px solid #fde68a", borderRadius: 8,
                      background: "var(--warn-bg)", fontSize: 13, marginBottom: 12 }}>
          {d.aviso}
        </div>
      )}

      <p style={{ fontSize: 13, color: "#64748b" }}>
        {d.sin_cargo} de {d.total} personas sin cargo · {d.con_sugerencia} con
        sugerencia · {d.cargos_costeados} cargos con salario costeado.
        {" "}El sistema <strong>propone</strong> cuando el texto escrito a mano y el
        nombre del cargo son el mismo texto escrito distinto, y{" "}
        <strong>nunca por parecido</strong>: el precio de equivocarse es el salario
        de un cargo asignado a la persona equivocada.
      </p>

      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={th}>Persona</th>
            <th style={th}>Cargo escrito a mano</th>
            <th style={th}>Cargo del catálogo</th>
            <th style={th}>Asignar</th>
          </tr>
        </thead>
        <tbody>
          {(d.personas || []).map(p => (
            <tr key={p.id}>
              <td style={td}>
                <strong>{p.name}</strong>
                <div style={{ color: "var(--muted)", fontSize: 11 }}>{p.username} · {p.role}</div>
              </td>
              <td style={{ ...td, color: p.texto_libre ? "#334155" : "#94a3b8" }}>
                {p.texto_libre || "— sin texto —"}
              </td>
              <td style={td}>
                {p.cargo_actual
                  ? <>
                      <strong>{p.cargo_actual.name}</strong>
                      {p.costeado
                        ? <span style={{ color: "#15803d", fontSize: 11 }}> · costeado</span>
                        : <span style={{ color: "#b45309", fontSize: 11 }}>
                            {" "}· sin salario: no mueve el total
                          </span>}
                    </>
                  : <span style={{ color: "#b91c1c" }}>sin asignar</span>}
              </td>
              <td style={td}>
                {p.cargo_actual ? (
                  <span style={{ color: "var(--muted)", fontSize: 12 }}>ya asignado</span>
                ) : (
                  <div style={{ display: "flex", gap: 6, alignItems: "center",
                                flexWrap: "wrap" }}>
                    <select style={sel}
                      value={elegido[p.id] ?? (p.sugerencia ? String(p.sugerencia.id) : "")}
                      onChange={e => setElegido({ ...elegido, [p.id]: e.target.value })}>
                      <option value="">— elegir cargo —</option>
                      {cargos.map(c => (
                        <option key={c.id} value={c.id}>
                          {c.name}{c.costeado ? " · costeado" : " · sin salario"}
                          {c.sin_clase_de_riesgo ? " · SIN clase de ARL" : ""}
                        </option>
                      ))}
                    </select>
                    <button style={btn}
                      disabled={obrando === p.id
                        || !(elegido[p.id] || p.sugerencia)}
                      onClick={() => asignar(p, elegido[p.id] || p.sugerencia.id)}>
                      {obrando === p.id ? "…" : "Asignar"}
                    </button>
                    {p.sugerencia && (
                      <span style={{ color: "#15803d", fontSize: 11 }} title={p.sugerencia.motivo}>
                        propuesto: {p.sugerencia.name}
                      </span>
                    )}
                    {/* Decir POR QUÉ no hay propuesta evita que alguien crea
                        que el sistema no la buscó. */}
                    {!p.sugerencia && p.sin_sugerencia && (
                      <span style={{ color: "var(--muted)", fontSize: 11 }}>
                        {p.sin_sugerencia}
                      </span>
                    )}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {cargos.some(c => c.sin_clase_de_riesgo) && (
        <div style={{ padding: 10, border: "1px solid #fde68a", borderRadius: 8,
                      background: "var(--warn-bg)", fontSize: 13, marginTop: 12 }}>
          Hay cargos con salario costeado y <strong>sin clase de riesgo de ARL</strong>.
          La clase va de 0,522 % a 6,96 % del salario, así que esos cargos salen con
          el costo incompleto. Se asigna por contrato, con justificación escrita,
          en la pantalla de nómina.
        </div>
      )}
    </div>
  );
}

export default AsignacionDeCargos;
