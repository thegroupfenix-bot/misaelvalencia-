// Panel EN LA PÁGINA: sustituye a los antiguos modales de pantalla completa
// (position:fixed + inset:0 + fondo oscuro). Ocupa su lugar en el flujo del documento,
// no cubre ni bloquea nada, y se desplaza a la vista al montarse.
export const PANEL_EN_LINEA = {
  position: "relative", display: "flex", justifyContent: "center", alignItems: "flex-start",
  margin: "1rem 0", padding: 0, zIndex: "auto",
};

// Referencia ESTABLE (no se recrea en cada render): solo corre al montar el panel.
export function alMontar(el) {
  if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
}
