import { useState, useRef, useEffect } from "react";

// Confirmación EN LA PÁGINA: sustituye a window.confirm / window.prompt / window.alert.
// No usa position:fixed, ni fondo, ni role=dialog: ocupa su lugar en el flujo y no bloquea nada.
//
//  - `codigo`: texto exacto que hay que escribir para confirmar (si no coincide, NO se llama a onConfirmar).
//  - `campo`: { etiqueta, tipo, requerido, validar(valor) -> mensaje|"" } valor libre u opcional.
//  - Cancelar / Escape / «Cerrar»: llama a onCancelar y no confirma nada.
export function ConfirmacionEnLinea({ titulo, mensaje, peligro = false, codigo, campo, textoConfirmar = "Confirmar", onConfirmar, onCancelar }) {
  const [valor, setValor] = useState("");
  const [error, setError] = useState("");
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
    const foco = el.querySelector("input") || el.querySelector("[data-confirmar]");
    if (foco && typeof foco.focus === "function") foco.focus({ preventScroll: true });
  }, []);

  const confirmar = () => {
    if (codigo !== undefined) {
      if (valor.trim() !== codigo) { setError("El código no coincide. No se hizo ningún cambio."); return; }
    } else if (campo) {
      if (campo.requerido && !valor.trim()) { setError(`${campo.etiqueta}: es obligatorio.`); return; }
      const msg = campo.validar ? campo.validar(valor) : "";
      if (msg) { setError(msg); return; }
    }
    setError("");
    onConfirmar(codigo !== undefined ? undefined : valor);
  };

  const entrada = codigo !== undefined ? { etiqueta: `Escriba exactamente: ${codigo}`, tipo: "text" } : campo;
  const color = peligro ? "#991b1b" : "var(--color-text-primary)";

  return (
    <div ref={ref} data-confirmacion-en-linea role="group" aria-label={titulo}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancelar(); } }}
      style={{ position: "relative", margin: "0.75rem 0", padding: "12px 14px", borderRadius: 10,
        border: `1px solid ${peligro ? "#fca5a5" : "var(--color-border-secondary)"}`,
        background: peligro ? "#fef2f2" : "var(--color-background-secondary, #f9fafb)", color }}>
      <p style={{ margin: "0 0 8px", fontSize: 13, fontWeight: 600, whiteSpace: "pre-line" }}>{titulo}</p>
      {mensaje && <p style={{ margin: "0 0 8px", fontSize: 12, whiteSpace: "pre-line" }}>{mensaje}</p>}
      {entrada && (
        <label style={{ display: "block", fontSize: 12, marginBottom: 8 }}>
          {entrada.etiqueta}
          <input type={entrada.tipo || "text"} value={valor} autoComplete="off"
            onChange={(e) => { setValor(e.target.value); setError(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); confirmar(); } }}
            style={{ display: "block", width: "100%", boxSizing: "border-box", marginTop: 4, padding: "7px 10px", borderRadius: 7, border: "0.5px solid var(--color-border-secondary)", fontSize: 13, background: "var(--color-background-primary)", color: "var(--color-text-primary)" }} />
        </label>
      )}
      {error && <p role="alert" data-confirmacion-error style={{ margin: "0 0 8px", fontSize: 12, color: "#991b1b" }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" data-confirmar onClick={confirmar}
          style={{ padding: "7px 16px", borderRadius: 7, border: "none", background: peligro ? "#b91c1c" : "#1B2A4A", color: "#fff", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
          {textoConfirmar}
        </button>
        <button type="button" data-cancelar onClick={onCancelar}
          style={{ padding: "7px 16px", borderRadius: 7, border: "0.5px solid var(--color-border-secondary)", background: "none", color: "var(--color-text-primary)", fontSize: 13, cursor: "pointer" }}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

// Aviso en línea (sustituye a alert): visible, con role=alert, descartable.
export function AvisoEnLinea({ mensaje, onCerrar }) {
  if (!mensaje) return null;
  return (
    <div role="alert" data-aviso-en-linea style={{ display: "flex", justifyContent: "space-between", gap: 8, margin: "0.5rem 0", padding: "8px 12px", borderRadius: 8, border: "1px solid #fca5a5", background: "#fef2f2", color: "#991b1b", fontSize: 12 }}>
      <span>{mensaje}</span>
      <button type="button" onClick={onCerrar} aria-label="Cerrar aviso" style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: 16, lineHeight: 1 }}>×</button>
    </div>
  );
}
