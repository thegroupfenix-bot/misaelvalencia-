import React, { useState } from "react";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

/* ─── GOS-505b · LAS NOVEDADES POR EXCESO ────────────────────────────────────
 *
 *   «Avisa, genera la novedad y bloquea hasta habilitación del funcionario
 *    que agregue y tenga esa facultad: un jefe, director o coordinador,
 *    agregando informe y trazabilidad de esto.»  (P72, contestada)
 *
 * POR QUÉ ESTA PANTALLA NO ES OPCIONAL: sin ella el bloqueo no tiene salida,
 * y un bloqueo sin salida es peor que no bloquear — detiene la operación y no
 * da forma de seguir. Hoy mismo una detectora de este repositorio me señaló
 * ese defecto en sentido contrario, con rutas que nadie podía usar.
 *
 * LO QUE TIENE QUE DECIR, Y NO SOLO MOSTRAR:
 *
 *   · CUÁNTO ES EL EXCESO Y CONTRA QUÉ. «Se pasó» no sirve: hay que ver las
 *     tres cifras —lo contratado, lo ya despachado y lo que se intentó— para
 *     poder decidir en treinta segundos.
 *
 *   · EL INFORME DE QUIEN INTENTÓ, que se pidió al intentar. Quien habilita
 *     no estuvo en el muelle; lo único que tiene es eso.
 *
 *   · QUE EL MOTIVO ES OBLIGATORIO, antes de escribirlo y no después de
 *     rechazarlo el servidor.
 *
 *   · CON QUÉ FACULTAD SE HABILITÓ, en las ya resueltas. Una persona puede
 *     perder la facultad mañana y la novedad tiene que seguir diciendo con
 *     cuál se autorizó entonces.
 */

const TONO = {
  PENDIENTE:  { bg: "var(--warn-bg)",   fg: "var(--warn-on-tint)",   t: "Pendiente de habilitar" },
  HABILITADA: { bg: "var(--ok-bg)",     fg: "var(--ok-on-tint)",     t: "Habilitada, sin usar" },
  USADA:      { bg: "var(--chip-bg)",   fg: "var(--chip-fg)",        t: "Habilitada y usada" },
  RECHAZADA:  { bg: "var(--danger-bg)", fg: "var(--danger-on-tint)", t: "Rechazada" },
};

export default function NovedadesPorExceso({ documentId, puedeResolver = false, onCambio }) {
  const { datos, cargando, error, recargar } = useDatos(`/documents/${documentId}/excesos`);
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { recargar(); onCambio?.(); },
  });
  const [abierta, setAbierta] = useState(null);
  const [motivo, setMotivo] = useState("");

  if (cargando) {
    return <div data-excesos="cargando" style={{ fontSize: 11.5, color: "var(--muted)" }}>
      Consultando las novedades…
    </div>;
  }
  if (error) {
    // Un fallo acá NO puede leerse como «no hay novedades»: justamente
    // significaría creer que no hay nada bloqueado cuando quizá sí lo hay.
    return (
      <p data-excesos="error" style={{ fontSize: 11.5, margin: 0,
                                       color: "var(--danger-on-tint)" }}>
        No se pudieron consultar las novedades por exceso. Esto{" "}
        <strong>no significa que no haya ninguna</strong>: la consulta falló.
        El servidor dijo: {String(error)}
      </p>
    );
  }

  const lista = datos?.excesos || [];
  if (!lista.length) return null;   // sin novedades no se ocupa sitio

  const pendientes = lista.filter((x) => x.estado === "PENDIENTE").length;

  function resolver(n, decision) {
    correr(() => apiFetch(`/documents/excesos/${n.id}/resolver`,
      { method: "POST", body: JSON.stringify({ decision, motivo }) }));
    setMotivo("");
    setAbierta(null);
  }

  return (
    <div data-excesos={String(lista.length)} style={{ display: "grid", gap: 7 }}>
      <Aviso />
      <strong style={{ fontSize: 12 }}>
        Novedades por exceso
        {pendientes > 0 && (
          <span data-excesos-pendientes={String(pendientes)}
                style={{ marginLeft: 7, fontSize: 11, fontWeight: 600,
                         padding: "2px 8px", borderRadius: 999,
                         background: "var(--warn-bg)", color: "var(--warn-on-tint)" }}>
            {pendientes} sin habilitar
          </span>
        )}
      </strong>

      {lista.map((n) => {
        const tono = TONO[n.estado] || TONO.PENDIENTE;
        return (
          <div key={n.id} data-exceso={String(n.id)}
               style={{ fontSize: 11.5, border: "1px solid var(--line-soft)",
                        borderRadius: 8, padding: "8px 10px" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
              <span style={{ fontWeight: 600, padding: "2px 8px", borderRadius: 999,
                             background: tono.bg, color: tono.fg }}>{tono.t}</span>
              {/* LAS TRES CIFRAS. «Se pasó» no permite decidir. */}
              <span>
                intentó <strong>{n.cantidad_intentada}</strong> {n.unidad} ·
                {" "}ya despachado {n.entregado_antes} de {n.contratado} ·
                {" "}<strong>{n.exceso} de más</strong>
              </span>
            </div>

            {n.informe && (
              <p style={{ margin: "5px 0 0", color: "var(--muted)" }}>
                Quien despacha dice: «{n.informe}»
                {n.intentada_por_nombre && <> — {n.intentada_por_nombre}</>}
              </p>
            )}

            {n.estado !== "PENDIENTE" && n.motivo && (
              <p style={{ margin: "5px 0 0", color: "var(--muted)" }}>
                {n.estado === "RECHAZADA" ? "Rechazada" : "Habilitada"} por{" "}
                {n.resuelta_por_nombre || "—"}
                {/* LA FACULTAD, no solo el nombre: puede perderla mañana. */}
                {n.resuelta_facultad && <> con la facultad <strong>{n.resuelta_facultad}</strong></>}
                : «{n.motivo}»
              </p>
            )}

            {n.estado === "PENDIENTE" && puedeResolver && (
              abierta === n.id ? (
                <div style={{ marginTop: 7, display: "grid", gap: 6 }}>
                  <textarea rows={2} value={motivo} placeholder="Por qué se habilita o se rechaza"
                            onChange={(e) => setMotivo(e.target.value)}
                            style={{ ...inputEstilo, resize: "vertical" }} />
                  {/* EL AVISO VA ANTES DE ESCRIBIR, no después de que el
                      servidor rechace: un formulario que se rechaza al enviar
                      hace escribir todo dos veces. */}
                  <span style={{ fontSize: 10.5, color: "var(--muted)" }}>
                    El motivo es obligatorio también para rechazar. Sin él,
                    dentro de seis meses nadie puede explicar por qué salió ese
                    embarque.
                  </span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button data-habilitar={String(n.id)} disabled={obrando || motivo.trim().length < 10}
                            onClick={() => resolver(n, "HABILITADA")}
                            style={{ ...inputEstilo, width: "auto", padding: "5px 12px",
                                     cursor: "pointer", fontWeight: 600 }}>
                      Habilitar este embarque
                    </button>
                    <button data-rechazar={String(n.id)} disabled={obrando || motivo.trim().length < 10}
                            onClick={() => resolver(n, "RECHAZADA")}
                            style={{ ...inputEstilo, width: "auto", padding: "5px 12px",
                                     cursor: "pointer" }}>
                      Rechazar
                    </button>
                    <button onClick={() => { setAbierta(null); setMotivo(""); }}
                            style={{ ...inputEstilo, width: "auto", padding: "5px 12px",
                                     cursor: "pointer" }}>Cancelar</button>
                  </div>
                </div>
              ) : (
                <button data-resolver={String(n.id)} onClick={() => setAbierta(n.id)}
                        style={{ ...inputEstilo, width: "auto", marginTop: 7,
                                 padding: "5px 12px", cursor: "pointer" }}>
                  Resolver
                </button>
              )
            )}

            {n.estado === "PENDIENTE" && !puedeResolver && (
              <p style={{ margin: "5px 0 0", color: "var(--muted)" }}>
                Hace falta un coordinador, jefe de área o la dirección{" "}
                <strong>con la facultad concedida sobre contratos</strong>.
                Tener el cargo no basta.
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
