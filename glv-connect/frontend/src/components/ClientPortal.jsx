import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import MisOperaciones from "./MisOperaciones.jsx";
import MisComunicaciones from "./MisComunicaciones.jsx";
import { T } from "../portalIdioma.jsx";

const PORTAL_TIMEOUT_MS = 15000;
const card = { background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 12, padding: 20, marginBottom: 16 };
const input = { width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 8, boxSizing: "border-box", marginTop: 5 };

export default function ClientPortal({ user, logout }) {
  const [profile, setProfile] = useState(null);
  const [requests, setRequests] = useState([]);
  const [contact, setContact] = useState({});
  const [password, setPassword] = useState({ currentPassword: "", newPassword: "", confirm: "" });
  const [nameChange, setNameChange] = useState({ requested_name: "", reason: "", evidence_document_id: "" });
  const [file, setFile] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // GOS-526 · El idioma y la lista de operaciones viven ACÁ, no en cada
  // pantalla: con un idioma por pantalla el cliente cambia el de una y la otra
  // se le queda en español, y con la lista pedida dos veces hay dos copias que
  // pueden discrepar.
  const [lang, setLang] = useState("es");
  const [operaciones, setOperaciones] = useState([]);
  const [errorOps, setErrorOps] = useState("");

  // status: loading | success | error | unlinked | expired
  const [status, setStatus] = useState("loading");
  const [loadError, setLoadError] = useState("");
  const [requestsError, setRequestsError] = useState("");
  const ctrlRef = useRef(null);

  // Una solicitud con tiempo máximo y cancelación (desmontaje o reintento).
  const withTimeout = (fn, parent) => {
    const ctrl = new AbortController();
    let timedOut = false;
    const t = setTimeout(() => { timedOut = true; ctrl.abort(); }, PORTAL_TIMEOUT_MS);
    const onParent = () => ctrl.abort();
    parent.addEventListener("abort", onParent);
    return fn(ctrl.signal).catch(e => {
      if (timedOut) throw new Error("El servidor tardó demasiado en responder.");
      throw e;
    }).finally(() => { clearTimeout(t); parent.removeEventListener("abort", onParent); });
  };

  const load = async ({ background = false } = {}) => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    if (!background) { setStatus("loading"); setLoadError(""); }
    try {
      // El perfil es obligatorio; las solicitudes de cambio de nombre son opcionales (fallo parcial).
      const [p, r, o] = await Promise.allSettled([
        withTimeout(s => api.getClientPortalProfile(s), ctrl.signal),
        withTimeout(s => api.getClientNameRequests(s), ctrl.signal),
        withTimeout(s => api.getMisOperaciones(s), ctrl.signal),
      ]);
      if (ctrl.signal.aborted && ctrl !== ctrlRef.current) return;
      if (p.status === "rejected") throw p.reason;
      setProfile(p.value);
      // El idioma del cliente manda, si tiene uno y lo hablamos. Cambiarlo a
      // mano sigue siendo suyo: esto es el punto de partida, no una imposición.
      if (p.value.preferred_lang && T[p.value.preferred_lang]) setLang(p.value.preferred_lang);
      // Las operaciones son un fallo PARCIAL: si no cargan, el cliente igual
      // entra a su cuenta y a sus comunicaciones. Dejarlo afuera del portal
      // entero por una lista que no llegó sería peor que la lista vacía.
      if (o.status === "fulfilled") { setOperaciones(o.value.operaciones || []); setErrorOps(""); }
      else setErrorOps("No pude cargar mis operaciones.");
      setContact({ email: p.value.email || "", phone: p.value.phone || "", whatsapp: p.value.whatsapp || "", address: p.value.address || "" });
      if (r.status === "fulfilled") { setRequests(r.value); setRequestsError(""); }
      else setRequestsError("No se pudo cargar el historial de solicitudes de cambio de razón social. Puede seguir usando el portal.");
      setStatus("success");
    } catch (e) {
      if (ctrl !== ctrlRef.current || e?.name === "AbortError") return;
      if (e.status === 401) setStatus("expired");
      else if (e.status === 403 || e.status === 404) setStatus("unlinked");
      else setStatus("error");
      setLoadError(e.message || "Error de red");
    }
  };
  useEffect(() => { load(); return () => ctrlRef.current?.abort(); }, []);

  const run = async (fn, message) => {
    setError(""); setNotice(""); setSaving(true);
    try { await fn(); setNotice(message); await load({ background: true }); } catch (e) {
      if (e.status === 401) { setStatus("expired"); setLoadError(e.message); } else setError(e.message);
    } finally { setSaving(false); }
  };

  if (status !== "success" || !profile) {
    const msgs = {
      loading: "Cargando portal de clientes...",
      error: `No se pudo cargar el portal: ${loadError}`,
      unlinked: "Su usuario no está vinculado a una cuenta de cliente activa. Contacte a GLV; no se concede acceso automáticamente.",
      expired: "Su sesión venció. Cierre sesión e ingrese de nuevo.",
    };
    const bad = status !== "loading";
    return <main style={{ minHeight: "100vh", background: "var(--chip-bg)", padding: 30, color: "var(--fg)", fontFamily: "Arial, sans-serif" }}>
      <p role={bad ? "alert" : "status"} data-testid="portal-state" data-state={status}>{msgs[status] || msgs.error}</p>
      <div style={{ display: "flex", gap: 10 }}>
        {(status === "error" || status === "loading") && <button onClick={() => load()} style={{ padding: "9px 12px", cursor: "pointer" }}>Reintentar</button>}
        <button onClick={logout} style={{ border: "1px solid #1B2A4A", color: "var(--accent)", background: "var(--surface)", borderRadius: 7, padding: "9px 12px", cursor: "pointer" }}>Cerrar sesión</button>
      </div>
    </main>;
  }

  const label = { display: "block", fontSize: 13, fontWeight: 600, color: "var(--fg)", marginTop: 12 };
  return <main style={{ minHeight: "100vh", background: "var(--chip-bg)", padding: "24px", fontFamily: "Arial, sans-serif", boxSizing: "border-box" }}>
    <div style={{ maxWidth: 900, margin: "0 auto" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
        <div><h1 style={{ margin: 0, color: "var(--accent)", fontSize: 24 }}>Portal de Clientes GLV</h1><p style={{ margin: "5px 0 0", color: "#6b7280", fontSize: 13 }}>Usuario: <b>{profile.username}</b> · Código GLV: <b>{profile.glv_code}</b></p></div>
        <button onClick={logout} style={{ border: "1px solid #1B2A4A", color: "var(--accent)", background: "var(--surface)", borderRadius: 7, padding: "9px 12px", cursor: "pointer" }}>Cerrar sesión</button>
      </header>
      {notice && <p style={{ background: "#dcfce7", color: "#166534", padding: 12, borderRadius: 8 }}>{notice}</p>}
      {requestsError && <p style={{ background: "var(--warn-bg)", color: "#92400e", padding: 12, borderRadius: 8 }}>{requestsError} <button onClick={() => load({ background: true })} style={{ marginLeft: 8, cursor: "pointer" }}>Reintentar</button></p>}
      {error && <p style={{ background: "#fee2e2", color: "#991b1b", padding: 12, borderRadius: 8 }}>{error}</p>}

      {/* GOS-525 · Lo primero que el cliente quiere ver es SU operación, no sus
          datos de contacto. Por eso va arriba de todo: el portal existía desde
          antes, pero solo mostraba la cuenta —nombre, teléfono, contraseña—, y
          de la operación por la que el cliente entra no mostraba nada. */}
      <MisOperaciones lang={lang} setLang={setLang} operaciones={operaciones}
                      error={errorOps} recargar={() => load({ background: true })} />

      {/* La bandeja va DESPUÉS de las operaciones y antes de la cuenta: el
          cliente entra a ver su embarque, y lo segundo que quiere es
          preguntar algo sobre él. Sus datos de contacto van al final. */}
      <MisComunicaciones lang={lang} operaciones={operaciones} />

      <section style={card}>
        <h2 style={{ marginTop: 0, color: "var(--accent)", fontSize: 18 }}>Cuenta de cliente</h2>
        <p style={{ margin: "4px 0", color: "var(--fg)" }}><b>Razón social:</b> {profile.company}</p>
        <p style={{ margin: "4px 0", color: "var(--fg)" }}><b>Estado:</b> {profile.kyc_status}</p>
        <p style={{ margin: "12px 0 0", fontSize: 13, color: "#6b7280" }}>La razón social no se edita directamente. Use la solicitud con certificado vigente para revisión.</p>
      </section>

      <section style={card}>
        <h2 style={{ marginTop: 0, color: "var(--accent)", fontSize: 18 }}>Datos de contacto</h2>
        <label style={label}>Correo electrónico<input type="email" value={contact.email} onChange={e=>setContact({...contact,email:e.target.value})} style={input} /></label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 14 }}>
          <label style={label}>Teléfono<input value={contact.phone} onChange={e=>setContact({...contact,phone:e.target.value})} style={input} /></label>
          <label style={label}>WhatsApp<input value={contact.whatsapp} onChange={e=>setContact({...contact,whatsapp:e.target.value})} style={input} /></label>
        </div>
        <label style={label}>Dirección<input value={contact.address} onChange={e=>setContact({...contact,address:e.target.value})} style={input} /></label>
        <button disabled={saving} onClick={()=>run(()=>api.updateClientContact(contact),"Datos de contacto actualizados.")} style={{ marginTop: 16, background:"#1B2A4A", color:"#fff", border:0, borderRadius:7, padding:"10px 14px", cursor:"pointer" }}>Guardar datos</button>
      </section>

      <section style={card}>
        <h2 style={{ marginTop: 0, color: "var(--accent)", fontSize: 18 }}>Cambiar contraseña</h2>
        <label style={label}>Contraseña actual<input type="password" value={password.currentPassword} onChange={e=>setPassword({...password,currentPassword:e.target.value})} style={input} /></label>
        <label style={label}>Nueva contraseña, mínimo 12 caracteres<input type="password" value={password.newPassword} onChange={e=>setPassword({...password,newPassword:e.target.value})} style={input} /></label>
        <label style={label}>Confirmar nueva contraseña<input type="password" value={password.confirm} onChange={e=>setPassword({...password,confirm:e.target.value})} style={input} /></label>
        <button disabled={saving} onClick={()=> {
          if(password.newPassword !== password.confirm) { setError("Las contraseñas no coinciden."); return; }
          run(()=>api.changePassword({currentPassword:password.currentPassword,newPassword:password.newPassword}),"Contraseña actualizada.");
        }} style={{ marginTop: 16, background:"#1B2A4A", color:"#fff", border:0, borderRadius:7, padding:"10px 14px", cursor:"pointer" }}>Actualizar contraseña</button>
      </section>

      <section style={card}>
        <h2 style={{ marginTop: 0, color: "var(--accent)", fontSize: 18 }}>Solicitud de cambio de razón social</h2>
        <p style={{ fontSize: 13, color: "#6b7280" }}>Adjunte primero el certificado de Cámara de Comercio o certificado comercial vigente. GLV revisará la solicitud antes de cambiar el nombre.</p>
        <label style={label}>Certificado<input type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={e=>setFile(e.target.files?.[0]||null)} style={input} /></label>
        <label style={label}>Nueva razón social<input value={nameChange.requested_name} onChange={e=>setNameChange({...nameChange,requested_name:e.target.value})} style={input} /></label>
        <label style={label}>Motivo<textarea value={nameChange.reason} onChange={e=>setNameChange({...nameChange,reason:e.target.value})} style={{...input,minHeight:70}} /></label>
        <button disabled={saving} onClick={()=>run(async()=>{
          if (!file) throw new Error("Adjunte el certificado comercial.");
          const fd=new FormData(); fd.append("file",file); fd.append("document_type","COMMERCIAL_CERTIFICATE"); fd.append("notes","Soporte para cambio de razón social");
          const doc=await api.uploadClientDocument(profile.client_id,fd);
          await api.createClientNameRequest({...nameChange,evidence_document_id:doc.id});
          setFile(null); setNameChange({requested_name:"",reason:"",evidence_document_id:""});
        },"Solicitud enviada para revisión de GLV.")} style={{ marginTop: 16, background:"#1B2A4A", color:"#fff", border:0, borderRadius:7, padding:"10px 14px", cursor:"pointer" }}>Enviar solicitud</button>
        {requests.length > 0 && <div style={{ marginTop: 18, fontSize: 13 }}>{requests.map(r=><p key={r.id} style={{ borderTop:"1px solid #e5e7eb", paddingTop:9 }}><b>{r.requested_name}</b> · {r.status} · {r.created_at}</p>)}</div>}
      </section>
    </div>
  </main>;
}