import { useState, useEffect, useCallback } from "react";
import { api } from "../api.js";
import { Card, Btn, Chip, Table, Empty, Field } from "./ui/Kit.jsx";

// GOS-526 · El lado de GLV de las conversaciones con el cliente.
//
// POR QUÉ ESTA PANTALLA ES OBLIGATORIA Y NO UN EXTRA
//
// El portal ya deja al cliente abrir una solicitud. Sin esta pantalla, esa
// solicitud entra a una bandeja que nadie puede abrir desde la aplicación: el
// cliente escribe, el sistema lo guarda, y del otro lado no hay dónde leerlo.
// Una solicitud que no se puede responder es peor que no poder abrirla, porque
// el cliente queda esperando.
//
// ─── LO QUE SE VE ACÁ Y NO EN EL PORTAL ─────────────────────────────────────
//
// Quién contestó. Al cliente no le compete qué funcionario le respondió —el
// nombre de un empleado es información de la casa—, pero adentro sí: es cómo se
// sabe quién atendió qué.
//
// ─── CERRAR NO ES EDITAR ────────────────────────────────────────────────────
//
// El servidor exige permiso de APROBAR para cerrar y de EDITAR para responder, y
// la pantalla lo refleja: cerrar deja al cliente SIN poder escribir en ese hilo.
// Por eso el botón pide confirmación y dice qué pasa.

const ESTADO_TONO = { ABIERTA: "warn", EN_CURSO: "info", RESPONDIDA: "ok", CERRADA: "neutral" };
const ESTADO_TEXTO = { ABIERTA: "Abierta", EN_CURSO: "En curso",
                       RESPONDIDA: "Respondida", CERRADA: "Cerrada" };
const TIPO_TEXTO = { SOLICITUD: "Solicitud del cliente", COMUNICACION: "Comunicación de GLV" };

export default function ConversacionesConClientes({ user, showNotif, clientes = [] }) {
  const [hilos, setHilos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [abierto, setAbierto] = useState(null);
  const [obrando, setObrando] = useState(false);
  const [respuesta, setRespuesta] = useState("");
  const [nueva, setNueva] = useState(null);

  const puedeCerrar = ["SUPER_ADMIN", "CORPORATE_ADMIN", "DIRECTOR", "DIRECTIVO",
                       "COMMERCIAL_DIRECTOR", "CFO"].includes(user?.role);

  const cargar = useCallback(() => {
    setCargando(true);
    api.getHilosDeClientes()
      .then(r => setHilos(r?.threads ?? []))
      .catch(e => showNotif?.(e.message, "error"))
      .finally(() => setCargando(false));
  }, [showNotif]);
  useEffect(() => { cargar(); }, [cargar]);

  const abrir = async (id) => {
    try { setAbierto(await api.getHiloDeCliente(id)); setRespuesta(""); }
    catch (e) { showNotif?.(e.message, "error"); }
  };

  const responder = async () => {
    if (!respuesta.trim()) { showNotif?.("Falta escribir la respuesta.", "error"); return; }
    setObrando(true);
    try {
      await api.responderHiloDeCliente(abierto.thread.id, { body: respuesta });
      showNotif?.("Respuesta enviada al cliente.", "success");
      await abrir(abierto.thread.id);
      cargar();
    } catch (e) { showNotif?.(e.message, "error"); }
    finally { setObrando(false); }
  };

  const cerrar = async () => {
    setObrando(true);
    try {
      await api.cerrarHiloDeCliente(abierto.thread.id);
      showNotif?.("Conversación cerrada. El cliente ya no puede escribir en ella.", "success");
      setAbierto(null); cargar();
    } catch (e) { showNotif?.(e.message, "error"); }
    finally { setObrando(false); }
  };

  const emitir = async () => {
    if (!nueva.client_id) { showNotif?.("Falta elegir el cliente.", "error"); return; }
    if (!nueva.subject.trim()) { showNotif?.("Falta el asunto.", "error"); return; }
    if (!nueva.body.trim()) { showNotif?.("Falta el mensaje.", "error"); return; }
    setObrando(true);
    try {
      await api.emitirComunicacion(nueva);
      showNotif?.("Comunicación enviada al cliente.", "success");
      setNueva(null); cargar();
    } catch (e) { showNotif?.(e.message, "error"); }
    finally { setObrando(false); }
  };

  // ─── UN HILO ABIERTO ──────────────────────────────────────────────────────
  if (abierto) {
    const t = abierto.thread;
    return <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 17, color: "var(--fg)" }}>{t.subject}</h3>
          <p style={{ margin: "5px 0 0", fontSize: 13, color: "var(--muted)" }}>
            {t.thread_code} · {TIPO_TEXTO[t.kind] || t.kind}{" "}
            <Chip tone={ESTADO_TONO[t.status]}>{ESTADO_TEXTO[t.status] || t.status}</Chip>
          </p>
        </div>
        <Btn onClick={() => setAbierto(null)}>Cerrar vista</Btn>
      </div>

      <div style={{ marginTop: 16 }} data-hilo-mensajes>
        {abierto.mensajes.map(m => <div key={m.id} style={{
          // `--ok` no existe en el tema: me lo inventé y la detectora lo marcó.
          // Una variable inventada cae al valor de respaldo y se ve bien hoy,
          // así que el día que el tema cambie este borde no cambia con él y
          // nadie sabe por qué. El verde va literal y queda dicho.
          borderLeft: `3px solid ${m.from_client ? "var(--accent)" : "#166534"}`,
          padding: "8px 0 8px 12px", margin: "10px 0",
          background: m.from_client ? "var(--chip-bg)" : "transparent" }}>
          <p style={{ margin: 0, fontSize: 12, fontWeight: 600, color: "var(--muted)" }}>
            {m.from_client ? "Cliente" : "GLV"}
            {!m.from_client && m.author_id ? ` · usuario ${m.author_id}` : ""}
            {" · "}{String(m.created_at || "").slice(0, 16)}
            {m.from_client && !m.read_at ? " · sin leer" : ""}
          </p>
          <p style={{ margin: "5px 0 0", fontSize: 14, color: "var(--fg)",
                      whiteSpace: "pre-wrap", lineHeight: 1.5 }}>{m.body}</p>
        </div>)}
      </div>

      {t.closed_at
        ? <Empty icon="▤" title="Conversación cerrada"
                 hint="El cliente ya no puede escribir acá. Si hace falta seguir, se abre una comunicación nueva." />
        : <div style={{ marginTop: 16 }}>
            <Field label="Mi respuesta al cliente">
              <textarea value={respuesta} onChange={e => setRespuesta(e.target.value)}
                maxLength={5000} data-respuesta-glv
                style={{ width: "100%", minHeight: 90, padding: "10px 12px",
                         border: "1px solid var(--line)", borderRadius: 8,
                         boxSizing: "border-box", background: "var(--surface)",
                         color: "var(--fg)" }} />
            </Field>
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              <Btn variant="primary" disabled={obrando} onClick={responder}>
                Responder al cliente
              </Btn>
              {puedeCerrar && <Btn disabled={obrando} onClick={cerrar}
                title="El cliente ya no podrá escribir en esta conversación">
                Cerrar conversación
              </Btn>}
            </div>
          </div>}
    </Card>;
  }

  // ─── LA BANDEJA ───────────────────────────────────────────────────────────
  const pendientes = hilos.filter(h => !h.closed_at && h.sin_leer > 0).length;

  return <>
    <div style={{ display: "flex", gap: 10, justifyContent: "space-between",
                  alignItems: "center", marginBottom: 14, flexWrap: "wrap" }}>
      <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
        {pendientes > 0
          ? `${pendientes} conversación${pendientes === 1 ? "" : "es"} con mensajes del cliente sin leer.`
          : "Ninguna conversación con mensajes del cliente sin leer."}
      </p>
      {nueva === null
        ? <Btn variant="primary" onClick={() => setNueva({ client_id: "", subject: "", body: "" })}>
            Emitir comunicación
          </Btn>
        : null}
    </div>

    {nueva !== null && <Card>
      <h3 style={{ marginTop: 0, fontSize: 16, color: "var(--fg)" }}>Emitir comunicación</h3>
      <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 4 }}>
        Le llega al cliente a su portal. Una alerta es una comunicación que no espera
        respuesta: no hay una bandeja aparte para ellas.
      </p>
      <Field label="Cliente">
        <select value={nueva.client_id} data-emitir-cliente
          onChange={e => setNueva({ ...nueva, client_id: e.target.value })}
          style={{ width: "100%", padding: "10px 12px", border: "1px solid var(--line)",
                   borderRadius: 8, background: "var(--surface)", color: "var(--fg)" }}>
          <option value="">Elegir cliente…</option>
          {clientes.map(c => <option key={c.id ?? c.client_id} value={c.client_id ?? c.id}>
            {c.client_name ?? c.name}
          </option>)}
        </select>
      </Field>
      <Field label="Asunto">
        <input value={nueva.subject} maxLength={200} data-emitir-asunto
          onChange={e => setNueva({ ...nueva, subject: e.target.value })}
          style={{ width: "100%", padding: "10px 12px", border: "1px solid var(--line)",
                   borderRadius: 8, boxSizing: "border-box",
                   background: "var(--surface)", color: "var(--fg)" }} />
      </Field>
      <Field label="Mensaje">
        <textarea value={nueva.body} maxLength={5000} data-emitir-mensaje
          onChange={e => setNueva({ ...nueva, body: e.target.value })}
          style={{ width: "100%", minHeight: 90, padding: "10px 12px",
                   border: "1px solid var(--line)", borderRadius: 8,
                   boxSizing: "border-box", background: "var(--surface)",
                   color: "var(--fg)" }} />
      </Field>
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <Btn variant="primary" disabled={obrando} onClick={emitir}>Enviar al cliente</Btn>
        <Btn disabled={obrando} onClick={() => setNueva(null)}>Cancelar</Btn>
      </div>
    </Card>}

    {cargando
      ? <p style={{ fontSize: 13, color: "var(--muted)" }}>Cargando conversaciones…</p>
      : hilos.length === 0
        ? <Empty icon="▤" title="Sin conversaciones"
                 hint="Acá entran las solicitudes que el cliente abre desde su portal y las comunicaciones que GLV le emite." />
        : <Table head={["Conversación", "Cliente", "Tipo", "Estado", "Sin leer", ""]}>
            {hilos.map(h => <tr key={h.id}>
              <td><b>{h.subject}</b><br />
                <span style={{ fontSize: 12, color: "var(--muted)" }}>{h.thread_code}</span></td>
              <td>{h.client_name || "—"}</td>
              <td>{TIPO_TEXTO[h.kind] || h.kind}</td>
              <td><Chip tone={ESTADO_TONO[h.status]}>{ESTADO_TEXTO[h.status] || h.status}</Chip></td>
              <td>{h.sin_leer > 0
                ? <Chip tone="danger" data-sin-leer={h.sin_leer}>{h.sin_leer}</Chip>
                : "—"}</td>
              <td><Btn onClick={() => abrir(h.id)}>Abrir</Btn></td>
            </tr>)}
          </Table>}
  </>;
}
