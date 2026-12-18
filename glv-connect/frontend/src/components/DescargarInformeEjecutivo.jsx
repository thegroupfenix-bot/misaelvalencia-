import React, { useState } from "react";

// ─── GOS-489 · EL BOTÓN QUE DESCARGA EL INFORME ─────────────────────────────
//
// EL GENERADOR SE CARGA SOLO AL PULSAR, Y ESO NO ES UN DETALLE
//
// `@react-pdf/renderer` pesa cientos de kilobytes. Importarlo arriba lo mete en
// el paquete que TODO EL MUNDO descarga al abrir GOS, incluido quien nunca va a
// exportar un informe. Con `import()` dentro del manejador, solo lo baja quien
// pulsa el botón.
//
// Y SI FALLA, SE DICE. Un botón que no hace nada al pulsarlo es peor que no
// tener botón: la persona lo pulsa otra vez, y otra. Si el generador no carga o
// el documento revienta, sale el motivo y el botón vuelve a quedar disponible.
export default function DescargarInformeEjecutivo({ report, serie, usuario }) {
  const [estado, setEstado] = useState("");

  async function descargar() {
    setEstado("generando");
    try {
      const [{ pdf }, { default: Informe }] = await Promise.all([
        import("@react-pdf/renderer"),
        import("./pdf/InformeEjecutivoPdf.jsx"),
      ]);
      const hoy = new Date();
      const doc = (
        <Informe
          empresa={report?.organization_name || ""}
          usuario={usuario || ""}
          generado={hoy.toLocaleDateString("es-CO")}
          kpis={report?.kpis || {}}
          bodegas={report?.inventory_by_warehouse || []}
          serie={serie || {}}
        />
      );
      const blob = await pdf(doc).toBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `informe-ejecutivo-${hoy.toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Se suelta la URL: sin esto, cada descarga deja el archivo entero en la
      // memoria de la pestaña hasta que se recargue.
      URL.revokeObjectURL(url);
      setEstado("");
    } catch (e) {
      setEstado(`No se pudo generar el PDF: ${e?.message || "error desconocido"}`);
    }
  }

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      {estado && estado !== "generando" && (
        <span data-error-pdf="1"
              style={{ fontSize: 11.5, color: "var(--warn-on-tint)",
                       background: "var(--warn-bg)", padding: "4px 8px",
                       borderRadius: 6 }}>
          {estado}
        </span>
      )}
      <button type="button" onClick={descargar}
        disabled={estado === "generando"}
        data-descargar="informe-ejecutivo"
        style={{ fontSize: 12, padding: "6px 12px", borderRadius: 8,
                 border: "1px solid var(--line)", background: "var(--surface)",
                 color: "var(--fg)",
                 cursor: estado === "generando" ? "progress" : "pointer" }}>
        {estado === "generando" ? "Generando…" : "Descargar informe en PDF"}
      </button>
    </div>
  );
}
