import { useEffect, useState } from "react";
import { api } from "../api.js";
import { t, caja, titulo, vacio, boton, campo } from "../portalIdioma.jsx";

// GOS-526 · Mis comunicaciones y solicitudes.
//
// LO QUE EL DUEÑO PIDIÓ, de su mensaje sobre el portal:
//
//   «Verá comunicaciones que se hayan emitido […] un módulo para generar
//    comunicaciones y solicitudes […] el cliente podrá enviar solicitudes por el
//    portal […] deberá enviar alertas al cliente.»
//
// ─── UNA BANDEJA, NO TRES ───────────────────────────────────────────────────
//
// Solicitud, comunicación y alerta son el mismo hilo visto desde distintos
// lados: lo que cambia es quién lo abrió y si espera respuesta. Tres pestañas
// serían tres lugares donde el cliente tiene que ir a buscar «qué me dijo GLV»,
// y la respuesta estaría repartida entre las tres.
//
// Lo que sí se distingue, porque al cliente le importa: si el hilo lo abrió él
// —«solicitud mía»— o se lo mandaron —«aviso de GLV»—.
//
// ─── UN HILO CERRADO LO DICE, Y NO ESCONDE EL BOTÓN ─────────────────────────
//
// El servidor no acepta mensajes en un hilo cerrado. La pantalla no se limita a
// esconder el formulario: explica que está cerrado y qué hacer en su lugar
// —abrir otro—. Esconder el botón deja al cliente buscándolo.

// GOS-526 · ESTE AVISO VA A NIVEL DE MÓDULO, NO ADENTRO DEL COMPONENTE
//
// Lo había declarado dentro de `MisComunicaciones`, y eso es EXACTAMENTE el
// defecto que el dueño reportó como «solo me deja escribir un número y después
// tengo que darle clic de nuevo»: un componente declarado adentro de otro es
// una función NUEVA en cada render, así que React desmonta el árbol viejo y
// monta uno nuevo —y el campo que estaba enfocado pierde el foco en cada tecla—.
//
// Acá el riesgo era menor porque `Aviso` no contiene campos, pero la regla no
// admite excepciones por tamaño: la detectora lo marcó y tiene razón.
function Aviso({ texto }) {
  if (!texto) return null;
  return <p role="alert" style={{ background: "#fee2e2", color: "#991b1b",
    padding: 12, borderRadius: 8, marginTop: 12 }}>{texto}</p>;
}

function Estado({ lang, status }) {
  const tono = { ABIERTA: "warn", EN_CURSO: "info", RESPONDIDA: "ok", CERRADA: "neutral" }[status];
  const color = { warn: "#92400e", info: "#1e40af", ok: "#166534", neutral: "#6b7280" }[tono];
  const fondo = { warn: "var(--warn-bg)", info: "#dbeafe", ok: "#dcfce7", neutral: "var(--chip-bg)" }[tono];
  return <span style={{ background: fondo, color, fontSize: 12, fontWeight: 600,
    padding: "3px 9px", borderRadius: 20 }} data-estado={status}>
    {t(lang, "estado_" + status)}
  </span>;
}

export default function MisComunicaciones({ lang, operaciones = [] }) {
  const [hilos, setHilos] = useState(null);
  const [error, setError] = useState("");
  const [abierto, setAbierto] = useState(null);
  const [hilo, setHilo] = useState(null);
  const [nuevo, setNuevo] = useState(null);     // null = formulario cerrado
  const [respuesta, setRespuesta] = useState("");
  const [obrando, setObrando] = useState(false);
  const [aviso, setAviso] = useState("");

  const cargar = async () => {
    setError("");
    try { setHilos((await api.getMisHilos()).hilos || []); }
    catch (e) { setHilos([]); setError(e.message || t(lang, "error")); }
  };
  useEffect(() => { cargar(); }, []);

  const abrir = async (id) => {
    setAbierto(id); setHilo(null); setRespuesta(""); setAviso(""); setError("");
    try { setHilo(await api.getMiHilo(id)); }
    catch (e) { setError(e.message || t(lang, "error")); }
  };

  const enviarSolicitud = async () => {
    if (!nuevo.subject.trim()) { setError(t(lang, "falta_asunto")); return; }
    if (!nuevo.body.trim()) { setError(t(lang, "falta_mensaje")); return; }
    setObrando(true); setError("");
    try {
      await api.abrirMiSolicitud({
        subject: nuevo.subject, body: nuevo.body,
        operation_id: nuevo.operation_id || null,
      });
      setNuevo(null); setAviso(t(lang, "enviada"));
      await cargar();
    } catch (e) { setError(e.message || t(lang, "error")); }
    finally { setObrando(false); }
  };

  const enviarRespuesta = async () => {
    if (!respuesta.trim()) { setError(t(lang, "falta_mensaje")); return; }
    setObrando(true); setError("");
    try {
      await api.responderMiHilo(abierto, { body: respuesta });
      setRespuesta("");
      await abrir(abierto);
      await cargar();
    } catch (e) { setError(e.message || t(lang, "error")); }
    finally { setObrando(false); }
  };

  // ─── UN HILO ABIERTO ──────────────────────────────────────────────────────
  if (abierto != null) {
    return <section style={caja} data-testid="mi-hilo">
      <button onClick={() => { setAbierto(null); setHilo(null); }} style={boton}>
        {t(lang, "volver_hilos")}
      </button>
      <Aviso texto={error} />
      {!hilo && !error && <p style={vacio}>{t(lang, "cargando")}</p>}
      {hilo && <>
        <h3 style={{ ...titulo, marginTop: 16 }}>{hilo.subject}</h3>
        <p style={{ margin: "4px 0 14px", fontSize: 13, color: "#6b7280" }}>
          {hilo.thread_code} · {t(lang, "tipo_" + hilo.kind)}{" "}
          <Estado lang={lang} status={hilo.status} />
        </p>

        {hilo.mensajes.map(m => <div key={m.id} style={{
          borderLeft: `3px solid ${m.from_client ? "#1B2A4A" : "var(--accent)"}`,
          padding: "8px 0 8px 12px", margin: "10px 0",
          background: m.from_client ? "transparent" : "var(--chip-bg)" }}>
          <p style={{ margin: 0, fontSize: 12, fontWeight: 600, color: "#6b7280" }}>
            {m.from_client ? t(lang, "de_mi") : t(lang, "de_glv")}
            {" · "}{String(m.created_at || "").slice(0, 16)}
          </p>
          <p style={{ margin: "5px 0 0", fontSize: 14, color: "var(--fg)",
                      whiteSpace: "pre-wrap", lineHeight: 1.5 }}>{m.body}</p>
        </div>)}

        {hilo.closed_at
          ? <p style={vacio} data-vacio="1">{t(lang, "hilo_cerrado")}</p>
          : <div style={{ marginTop: 16 }}>
              <label style={{ display: "block", fontSize: 13, fontWeight: 600,
                              color: "var(--fg)" }}>
                {t(lang, "responder")}
                <textarea value={respuesta} onChange={e => setRespuesta(e.target.value)}
                  placeholder={t(lang, "respuesta_ph")} data-testid="mi-respuesta"
                  style={{ ...campo, minHeight: 80 }} />
              </label>
              <button disabled={obrando} onClick={enviarRespuesta}
                      style={{ ...boton, marginTop: 10 }}>
                {obrando ? t(lang, "enviando") : t(lang, "enviar_respuesta")}
              </button>
            </div>}
      </>}
    </section>;
  }

  // ─── LA BANDEJA ───────────────────────────────────────────────────────────
  return <section style={caja} data-testid="mis-comunicaciones">
    <h2 style={titulo}>{t(lang, "comunicaciones")}</h2>
    <p style={vacio}>{t(lang, "com_intro")}</p>
    {aviso && <p style={{ background: "#dcfce7", color: "#166534", padding: 12,
      borderRadius: 8, marginTop: 12 }}>{aviso}</p>}
    <Aviso texto={error} />

    {nuevo === null
      ? <button onClick={() => { setNuevo({ subject: "", body: "", operation_id: "" });
                                 setAviso(""); setError(""); }}
                style={{ ...boton, marginTop: 14 }} data-testid="abrir-solicitud">
          {t(lang, "nueva")}
        </button>
      : <div style={{ marginTop: 16, borderTop: "1px solid var(--line)", paddingTop: 14 }}>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, color: "var(--fg)" }}>
            {t(lang, "asunto")}
            <input value={nuevo.subject} maxLength={200}
              onChange={e => setNuevo({ ...nuevo, subject: e.target.value })}
              placeholder={t(lang, "asunto_ph")} data-testid="solicitud-asunto"
              style={campo} />
          </label>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600,
                          color: "var(--fg)", marginTop: 12 }}>
            {t(lang, "sobre_operacion")}
            <select value={nuevo.operation_id} data-testid="solicitud-operacion"
              onChange={e => setNuevo({ ...nuevo, operation_id: e.target.value })}
              style={campo}>
              <option value="">{t(lang, "ninguna_operacion")}</option>
              {operaciones.map(o => <option key={o.id} value={o.id}>
                {o.operation_code}{o.product ? ` · ${o.product}` : ""}
              </option>)}
            </select>
          </label>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600,
                          color: "var(--fg)", marginTop: 12 }}>
            {t(lang, "mensaje")}
            <textarea value={nuevo.body} maxLength={5000}
              onChange={e => setNuevo({ ...nuevo, body: e.target.value })}
              placeholder={t(lang, "mensaje_ph")} data-testid="solicitud-mensaje"
              style={{ ...campo, minHeight: 100 }} />
          </label>
          <button disabled={obrando} onClick={enviarSolicitud}
                  style={{ ...boton, marginTop: 14 }} data-testid="enviar-solicitud">
            {obrando ? t(lang, "enviando") : t(lang, "enviar")}
          </button>
        </div>}

    {hilos === null && !error && <p style={vacio}>{t(lang, "cargando")}</p>}
    {hilos !== null && hilos.length === 0 && !error &&
      <p style={vacio} data-vacio="1">{t(lang, "sin_hilos")}</p>}

    {(hilos || []).map(h => <div key={h.id} style={{ borderTop: "1px solid var(--line)",
      paddingTop: 14, marginTop: 14 }}>
      <p style={{ margin: 0, fontSize: 15, color: "var(--fg)" }}>
        <b>{h.subject}</b>
      </p>
      <p style={{ margin: "4px 0 0", fontSize: 13, color: "#6b7280" }}>
        {h.thread_code} · {t(lang, "tipo_" + h.kind)}
        {h.operation_code && <> · {h.operation_code}</>}
        {" "}<Estado lang={lang} status={h.status} />
        {h.sin_leer > 0 && <> · <b style={{ color: "#991b1b" }} data-sin-leer={h.sin_leer}>
          {h.sin_leer === 1 ? t(lang, "sin_leer_uno")
                            : `${h.sin_leer} ${t(lang, "sin_leer_varios")}`}
        </b></>}
      </p>
      {h.ultimo_mensaje && <p style={{ margin: "6px 0 0", fontSize: 13,
        color: "var(--fg)", opacity: 0.8 }}>
        {String(h.ultimo_mensaje).slice(0, 140)}
        {String(h.ultimo_mensaje).length > 140 ? "…" : ""}
      </p>}
      <button onClick={() => abrir(h.id)} style={{ ...boton, marginTop: 10 }}>
        {t(lang, "ver")}
      </button>
    </div>)}
  </section>;
}
