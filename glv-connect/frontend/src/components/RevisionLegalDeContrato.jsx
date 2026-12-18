import React, { useEffect, useState } from "react";
import { apiFetch, api } from "../api.js";

// ─── GOS-493 · LA REVISIÓN LEGAL DEL CONTRATO, EN PANTALLA ──────────────────
//
// DE DÓNDE SALE, Y ES UNA RESPUESTA DEL DUEÑO
//
//   «En la parte legal SIEMPRE el abogado deberá revisar el contrato SIEMPRE
//    deberá hacerlo, hay detalles que se ajustan no siempre son las mismas
//    condiciones. Eso debe quedar claro.»
//
// POR QUÉ ESTA PANTALLA NO ES OPCIONAL
//
// El contrato ya no nace «Activo» —nacía activo en el instante en que alguien
// lo creaba, sin que nadie lo leyera—. Nace «Pendiente». Y medido antes de
// escribir esto: NINGUNA PANTALLA llamaba a `updateStatus`, porque como nacían
// activos nunca hizo falta activarlos.
//
// O sea que el cambio del servidor, sin esto, habría dejado TODOS los contratos
// nuevos pendientes para siempre. Eso es romper lo que funciona, que es lo
// único que el dueño pidió no hacer nunca.
//
// LO QUE MUESTRA, Y POR QUÉ CADA COSA
//
//   · EL ESTADO DE LA REVISIÓN, SIEMPRE. Que falte la revisión no es un error:
//     es el estado normal de un contrato recién hecho, y se dice así.
//   · LA REVISIÓN VENCIDA SE DISTINGUE DE LA QUE FALTA. No es lo mismo «nadie
//     lo ha revisado» que «lo revisaron y después usted le cambió el precio».
//     La segunda nombra qué pasó, porque si no, parece que el sistema perdió la
//     revisión.
//   · EL HISTORIAL, con cuál sigue valiendo. Tres veredictos sin esa marca y
//     nadie sabe cuál manda.
//   · Y EL FALLO DE LA CARGA SE CUENTA. Un 500 que se ve como «no hay revisión»
//     haría creer que falta revisar algo ya revisado. Esta la aprendí hoy, con
//     la pantalla del costeo.

const TONO = {
  CONFORME:          { bg: "var(--ok-bg)",     fg: "var(--ok-on-tint)" },
  CON_OBSERVACIONES: { bg: "var(--warn-bg)",   fg: "var(--warn-on-tint)" },
  SIN_REVISION:      { bg: "var(--chip-bg)",   fg: "var(--chip-fg)" },
  REVISION_VENCIDA:  { bg: "var(--warn-bg)",   fg: "var(--warn-on-tint)" },
};

export default function RevisionLegalDeContrato({ documentId, estadoDocumento,
                                                  puedeRevisar = false,
                                                  puedeActivar = false,
                                                  onCambio }) {
  const [datos, setDatos] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [fallo, setFallo] = useState(null);
  const [obrando, setObrando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [cuadro, setCuadro] = useState(false);

  async function cargar() {
    setCargando(true); setFallo(null);
    try {
      setDatos(await apiFetch(`/documents/${documentId}/revision-legal`));
    } catch (e) {
      // SE CUENTA. Si esto se tragara el error, un fallo del servidor se vería
      // como «sin revisión» y alguien volvería a pedirle al abogado que revise
      // algo que ya revisó.
      setFallo(e?.message || "no se pudo consultar la revisión legal");
    } finally { setCargando(false); }
  }
  useEffect(() => { cargar(); /* eslint-disable-next-line */ }, [documentId]);

  async function revisar(e) {
    e.preventDefault();
    const f = new FormData(e.target);
    setObrando(true); setAviso(null);
    try {
      const r = await apiFetch(`/documents/${documentId}/revision-legal`,
        { method: "POST", body: {
          veredicto: f.get("veredicto"),
          observaciones: String(f.get("observaciones") || "") || undefined } });
      setAviso({ t: r.habilita ? "ok" : "warn",
                 m: r.habilita ? "Revisión registrada: el contrato se puede activar."
                               : "Revisión registrada con observaciones." });
      setCuadro(false);
      await cargar(); onCambio?.();
    } catch (e2) {
      setAviso({ t: "err", m: e2?.message || "no se pudo registrar la revisión" });
    } finally { setObrando(false); }
  }

  async function activar() {
    setObrando(true); setAviso(null);
    try {
      // Por el ayudante del cliente de API, no por la ruta a pelo. `updateStatus`
      // llevaba meses sin llamador —estaba en la lista de funciones muertas— y
      // conectarlo de verdad vale más que escribir la ruta otra vez: una ruta
      // escrita dos veces es una ruta que se arregla una sola.
      await api.updateStatus(documentId, "Activo");
      setAviso({ t: "ok", m: "Contrato activado." });
      await cargar(); onCambio?.();
    } catch (e) {
      // El servidor manda el motivo Y cómo se levanta. Se muestran los dos: un
      // bloqueo que no dice cómo salir se resuelve llamando al administrador,
      // y el administrador acaba desactivando el control.
      const d = e?.data || {};
      setAviso({ t: "err",
        m: [d.detail || e?.message, d.como_se_levanta].filter(Boolean).join(" ") });
    } finally { setObrando(false); }
  }

  // EL ATRIBUTO VA EN TODAS LAS RAMAS. Lo escribí sin él en la carga y en el
  // fallo, y una prueba que espera el panel se quedaba esperando el caso del
  // error: fallaba por tiempo agotado en vez de por lo que venía a medir.
  // Es el MISMO defecto que ya había documentado con el estado vacío del
  // gráfico de bodegas, cometido otra vez tres horas después.
  if (cargando) {
    return (
      <div data-revision-legal={documentId} data-cargando="1">
        <p style={{ fontSize: 12, color: "var(--muted)", margin: 0 }}>
          Consultando la revisión legal…
        </p>
      </div>
    );
  }
  if (fallo) {
    return (
      <div data-revision-legal={documentId}>
        <p data-fallo-revision="1"
           style={{ fontSize: 12, margin: 0, padding: "6px 8px",
                    background: "var(--danger-bg)", color: "var(--on-danger)",
                    borderRadius: 6 }}>
          No se pudo consultar la revisión legal: {fallo}. Esto no significa que
          el contrato no esté revisado.
        </p>
      </div>
    );
  }

  const motivo = datos?.habilita ? "CONFORME" : (datos?.motivo || "SIN_REVISION");
  const tono = TONO[motivo] || TONO.SIN_REVISION;
  const historial = datos?.historial || [];

  return (
    <div data-revision-legal={documentId} style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px",
                       borderRadius: 999, background: tono.bg, color: tono.fg }}>
          {motivo === "CONFORME" ? "Revisión legal conforme"
           : motivo === "REVISION_VENCIDA" ? "Revisión vencida"
           : motivo === "CON_OBSERVACIONES" ? "Con observaciones del abogado"
           : "Sin revisión legal"}
        </span>
        {estadoDocumento && (
          <span style={{ fontSize: 11, color: "var(--muted)" }}>
            estado: {estadoDocumento}
          </span>
        )}
      </div>

      {/* QUE FALTE LA REVISIÓN NO ES UN ERROR: es el estado normal de un
          contrato recién hecho. Y una revisión VENCIDA no es lo mismo que una
          que falta — se nombra qué pasó, porque si no parece que el sistema
          perdió la revisión. */}
      {datos?.detalle && (
        <p style={{ fontSize: 11.5, color: "var(--muted)", margin: 0 }}>
          {datos.detalle}
        </p>
      )}

      {aviso && (
        <p data-aviso-revision={aviso.t}
           style={{ fontSize: 11.5, margin: 0, padding: "6px 8px", borderRadius: 6,
                    background: aviso.t === "err" ? "var(--danger-bg)"
                              : aviso.t === "warn" ? "var(--warn-bg)" : "var(--ok-bg)",
                    color: aviso.t === "err" ? "var(--on-danger)"
                         : aviso.t === "warn" ? "var(--warn-on-tint)" : "var(--ok-on-tint)" }}>
          {aviso.m}
        </p>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {puedeRevisar && !cuadro && (
          <button type="button" onClick={() => setCuadro(true)} disabled={obrando}
            data-accion="revisar"
            style={{ fontSize: 11.5, padding: "5px 10px", borderRadius: 6,
                     border: "1px solid var(--line)", background: "var(--surface)",
                     color: "var(--fg)", cursor: "pointer" }}>
            Registrar revisión legal
          </button>
        )}
        {puedeActivar && datos?.habilita && estadoDocumento !== "Activo" && (
          <button type="button" onClick={activar} disabled={obrando}
            data-accion="activar"
            style={{ fontSize: 11.5, padding: "5px 10px", borderRadius: 6,
                     border: "1px solid var(--line)", background: "var(--surface)",
                     color: "var(--fg)", cursor: "pointer" }}>
            Activar el contrato
          </button>
        )}
      </div>

      {cuadro && (
        <form onSubmit={revisar} style={{ display: "grid", gap: 6 }}>
          <select name="veredicto" required
                  style={{ fontSize: 12, padding: "5px 8px", borderRadius: 6,
                           border: "1px solid var(--line)",
                           background: "var(--surface)", color: "var(--fg)" }}>
            <option value="CONFORME">Conforme</option>
            <option value="CON_OBSERVACIONES">Con observaciones</option>
          </select>
          <textarea name="observaciones" rows={2}
                    placeholder="Si hay observaciones, diga cuáles. Quien corrige el contrato necesita saber qué."
                    style={{ fontSize: 12, padding: "5px 8px", borderRadius: 6,
                             border: "1px solid var(--line)",
                             background: "var(--surface)", color: "var(--fg)" }} />
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" disabled={obrando}
              style={{ fontSize: 11.5, padding: "5px 10px", borderRadius: 6,
                       border: "1px solid var(--line)", background: "var(--surface)",
                       color: "var(--fg)", cursor: "pointer" }}>Guardar</button>
            <button type="button" onClick={() => setCuadro(false)}
              style={{ fontSize: 11.5, padding: "5px 10px", borderRadius: 6,
                       border: "1px solid var(--line)", background: "var(--surface)",
                       color: "var(--fg)", cursor: "pointer" }}>Cancelar</button>
          </div>
        </form>
      )}

      {/* EL HISTORIAL, CON CUÁL SIGUE VALIENDO. Tres veredictos sin esa marca y
          nadie sabe cuál manda. */}
      {historial.length > 0 && (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid",
                     gap: 3 }}>
          {historial.map((r) => (
            <li key={r.id} style={{ fontSize: 11, color: "var(--muted)" }}>
              <strong style={{ color: r.vigente ? "var(--fg)" : "var(--muted)" }}>
                {r.veredicto === "CONFORME" ? "Conforme" : "Con observaciones"}
              </strong>
              {" · "}{r.revisado_en}{r.revisor ? ` · ${r.revisor}` : ""}
              {!r.vigente && " · (sobre condiciones ya ajustadas)"}
              {r.observaciones ? ` · ${r.observaciones}` : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
