import React, { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";

/* ─── GOS-504 · QUÉ VE CADA ÁREA ─────────────────────────────────────────────
 *
 *   «Cada funcionario ve lo suyo nada más, cada área solo ve lo que se le
 *    asigna y corresponde a su área.»
 *
 * POR QUÉ ESTA PANTALLA EXISTE Y NO SOLO LAS RUTAS: porque una detectora de
 * este repositorio —«la deuda de endpoints sin pantalla no crece»— se puso
 * roja hoy mismo con otras dos rutas que agregué sin dónde usarlas. Tenía
 * razón entonces y la tendría ahora. Una función que nadie puede ejecutar no
 * es media función: es cero.
 *
 * LO QUE LA PANTALLA TIENE QUE DECIR, Y NO SOLO MOSTRAR:
 *
 *   · A CUÁNTA GENTE LE AFECTA. Marcar una casilla acá le cambia los accesos
 *     a personas reales. Sin el número de cargos y de personas al lado, quien
 *     configura no sabe si está tocando a una persona o a quince.
 *
 *   · QUÉ SIGNIFICA ACOTADO, EN LA PANTALLA. «Acotado» no se entiende solo, y
 *     es la diferencia entre que el área vea lo suyo o lo suyo MÁS lo del
 *     rol. Va explicado donde se decide, no en un manual.
 *
 *   · QUE UN ÁREA VACÍA NO ACOTA. Es una guarda del servidor que el usuario
 *     tiene que conocer, porque si no, marcar «acotado» en un área sin
 *     módulos parece no hacer nada y se repite el intento.
 */

const CAJA = {
  background: "var(--color-background-primary)",
  border: "0.5px solid var(--color-border-secondary)",
  borderRadius: 10, padding: "14px 16px",
};

export default function AreasYSusModulos({ user, showNotif }) {
  const puedeEscribir = ["SUPER_ADMIN", "CORPORATE_ADMIN"].includes(user?.role);
  const [areas, setAreas] = useState([]);
  const [modulos, setModulos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [obrando, setObrando] = useState(false);
  const [abierta, setAbierta] = useState(null);
  const [marcados, setMarcados] = useState(new Set());

  const cargar = useCallback(() => {
    setCargando(true);
    setError("");
    Promise.all([api.getAreas(), api.getAccessModules()])
      .then(([a, m]) => {
        setAreas(a?.areas ?? []);
        setModulos(m?.modules ?? []);
      })
      // LAS DOS CONSULTAS, NO SOLO LA PRINCIPAL. Si falla la de módulos y solo
      // se atrapara la de áreas, la pantalla saldría con la lista de módulos
      // vacía y parecería que no hay ninguno que asignar.
      .catch((e) => setError(e?.message || String(e)))
      .finally(() => setCargando(false));
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  function abrir(a) {
    setAbierta(a.code === abierta ? null : a.code);
    setMarcados(new Set(a.modules || []));
  }

  function alternar(code) {
    setMarcados((p) => {
      const n = new Set(p);
      n.has(code) ? n.delete(code) : n.add(code);
      return n;
    });
  }

  async function guardar(code) {
    setObrando(true);
    try {
      await api.setAreaModules(code, [...marcados]);
      showNotif?.("Módulos del área guardados.", "success");
      setAbierta(null);
      cargar();
    } catch (e) {
      showNotif?.(e?.message || String(e), "error");
    } finally { setObrando(false); }
  }

  async function cambiarModo(a, modo) {
    setObrando(true);
    try {
      await api.setAreaScope(a.code, modo);
      showNotif?.(
        modo === "ACOTADO"
          ? `${a.name} ahora ve SOLO sus módulos.`
          : `${a.name} vuelve a sumar sus módulos a los del rol.`,
        "success");
      cargar();
    } catch (e) {
      showNotif?.(e?.message || String(e), "error");
    } finally { setObrando(false); }
  }

  // Las tres ramas llevan el atributo. Si solo lo llevara la de éxito, una
  // prueba que lo espere se quedaría esperando cuando la consulta falla, y el
  // tiempo agotado se lee como «la prueba está mal» en vez de «la pantalla no
  // dice que falló».
  if (cargando) {
    return <div data-areas="cargando" style={{ fontSize: 13, color: "var(--muted)" }}>
      Cargando las áreas…
    </div>;
  }
  if (error) {
    return (
      <div data-areas="error" style={{ ...CAJA, borderColor: "var(--danger-bd)",
                                       background: "var(--danger-bg)" }}>
        <strong style={{ color: "var(--danger-on-tint)" }}>
          No se pudieron cargar las áreas
        </strong>
        <p style={{ fontSize: 12.5, margin: "6px 0 0" }}>
          Esto <strong>no significa que no haya áreas</strong>: significa que la
          consulta falló. El servidor dijo: {error}
        </p>
        <button onClick={cargar} style={{ marginTop: 8, padding: "5px 12px",
                 borderRadius: 8, cursor: "pointer", fontSize: 12,
                 border: "1px solid var(--line)", background: "var(--surface)",
                 color: "var(--fg)" }}>Reintentar</button>
      </div>
    );
  }

  const sinModulos = areas.filter((a) => !(a.modules || []).length).length;

  return (
    <div data-areas={String(areas.length)} style={{ display: "grid", gap: 12 }}>
      <p style={{ fontSize: 12.5, color: "var(--muted)", margin: 0, maxWidth: 760 }}>
        Un área agrupa cargos. Lo que se marque acá lo ven todas las personas
        con un cargo de esa área.{" "}
        <strong>Mientras un área no tenga módulos, no cambia nada</strong>: su
        gente sigue viendo lo que su rol le permite, que hoy es todo.
        {sinModulos > 0 && (
          <> Quedan <strong>{sinModulos}</strong> áreas sin configurar.</>
        )}
      </p>

      {areas.map((a) => {
        const asignados = a.modules || [];
        const estaAbierta = abierta === a.code;
        return (
          <div key={a.code} data-area={a.code} style={CAJA}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap",
                          alignItems: "baseline", justifyContent: "space-between" }}>
              <div>
                <strong style={{ fontSize: 14 }}>{a.name}</strong>
                <span style={{ fontSize: 11.5, color: "var(--muted)", marginLeft: 8 }}>
                  {/* A CUÁNTA GENTE LE AFECTA. Sin esto se configura a ciegas. */}
                  {a.cargos} cargo{a.cargos === 1 ? "" : "s"} ·{" "}
                  {a.personas} persona{a.personas === 1 ? "" : "s"} activa
                  {a.personas === 1 ? "" : "s"}
                </span>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span data-area-modulos={a.code}
                      style={{ fontSize: 11.5, fontWeight: 600, padding: "3px 9px",
                               borderRadius: 999,
                               background: asignados.length ? "var(--ok-bg)" : "var(--chip-bg)",
                               color: asignados.length ? "var(--ok-on-tint)" : "var(--chip-fg)" }}>
                  {asignados.length ? `${asignados.length} módulos` : "sin configurar"}
                </span>
                {puedeEscribir && (
                  <button data-abrir-area={a.code} onClick={() => abrir(a)}
                          style={{ padding: "5px 12px", borderRadius: 8, fontSize: 12,
                                   cursor: "pointer", border: "1px solid var(--line)",
                                   background: "var(--surface)", color: "var(--fg)" }}>
                    {estaAbierta ? "Cerrar" : "Elegir módulos"}
                  </button>
                )}
              </div>
            </div>

            {/* EL MODO, EXPLICADO DONDE SE DECIDE */}
            {puedeEscribir && (
              <div style={{ marginTop: 10, fontSize: 12 }}>
                <label style={{ display: "flex", gap: 7, alignItems: "flex-start" }}>
                  <input type="checkbox" data-area-acotada={a.code}
                         checked={a.scope_mode === "ACOTADO"} disabled={obrando}
                         onChange={(e) => cambiarModo(a, e.target.checked ? "ACOTADO" : "ADITIVO")} />
                  <span>
                    <strong>Esta área ve SOLO sus módulos</strong>
                    <span style={{ color: "var(--muted)" }}>
                      {" "}— sin marcar, a sus módulos se les suman los que el
                      rol de cada persona ya le daba. Marcado es lo que
                      significa «cada área ve lo suyo».
                      {!asignados.length && (
                        <> <strong>Con el área sin módulos no tiene efecto</strong>,
                        a propósito: acotar un área vacía dejaría a su gente
                        sin ver nada.</>
                      )}
                    </span>
                  </span>
                </label>
              </div>
            )}

            {estaAbierta && (
              <div style={{ marginTop: 12, borderTop: "1px solid var(--line-soft)",
                            paddingTop: 10 }}>
                <div style={{ display: "grid",
                              gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
                              gap: 5 }}>
                  {modulos.map((m) => (
                    <label key={m.code}
                           style={{ display: "flex", gap: 6, alignItems: "center",
                                    fontSize: 12 }}>
                      <input type="checkbox" checked={marcados.has(m.code)}
                             onChange={() => alternar(m.code)} />
                      <span>{m.name || m.code}</span>
                    </label>
                  ))}
                </div>
                <button data-guardar-area={a.code} onClick={() => guardar(a.code)}
                        disabled={obrando}
                        style={{ marginTop: 10, padding: "6px 14px", borderRadius: 8,
                                 fontSize: 12, fontWeight: 600,
                                 cursor: obrando ? "not-allowed" : "pointer",
                                 border: "1px solid var(--line)",
                                 background: "var(--surface)", color: "var(--fg)" }}>
                  {obrando ? "Guardando…" : `Guardar ${marcados.size} módulos`}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
