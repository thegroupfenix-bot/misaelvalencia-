// Genera un comprobante imprimible en una ventana aparte.
// Se usa para tiquetes de báscula, planillas, pases y formatos de seguridad
// que deben firmarse en papel o en tablet.

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function buildDocumentHtml({ title, number, org, sections = [], signatures = [], note, footer }) {
  const today = new Date().toLocaleString("es-CO");
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} ${esc(number || "")}</title>
<style>
  @page { size: letter; margin: 14mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
         color: #111; margin: 0; font-size: 12px; line-height: 1.45; }
  header { display: flex; justify-content: space-between; align-items: flex-start;
           border-bottom: 2px solid #1B2A4A; padding-bottom: 8px; margin-bottom: 14px; }
  .org { font-size: 11px; color: #555; }
  h1 { font-size: 17px; margin: 2px 0 0; letter-spacing: -.01em; }
  .num { text-align: right; }
  .num strong { font-size: 15px; font-family: ui-monospace, Menlo, monospace; }
  .num span { display: block; font-size: 10px; color: #666; }
  section { margin-bottom: 13px; break-inside: avoid; }
  h2 { font-size: 10.5px; text-transform: uppercase; letter-spacing: .07em;
       color: #555; margin: 0 0 5px; border-bottom: 1px solid #ddd; padding-bottom: 3px; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 3.5px 0; vertical-align: top; }
  td.k { color: #555; width: 42%; }
  td.v { font-weight: 600; }
  .note { border: 1px solid #e0a800; background: #fff9e6; padding: 7px 9px;
          border-radius: 4px; font-size: 11px; margin-bottom: 13px; }
  .signs { display: flex; gap: 26px; margin-top: 34px; break-inside: avoid; }
  .sign { flex: 1; text-align: center; }
  .line { border-top: 1px solid #333; margin-bottom: 4px; height: 44px; }
  .sign span { font-size: 10.5px; color: #444; }
  footer { margin-top: 20px; border-top: 1px solid #ddd; padding-top: 6px;
           font-size: 9.5px; color: #777; display: flex; justify-content: space-between; }
  @media print { .noprint { display: none !important; } }
  .bar { position: sticky; top: 0; background: #1B2A4A; padding: 9px 14px; margin: -0px -0px 14px;
         display: flex; gap: 9px; justify-content: flex-end; }
  .bar button { font: inherit; font-size: 12.5px; padding: 6px 14px; border-radius: 6px;
                border: 1px solid #fff; background: #fff; color: #1B2A4A; cursor: pointer; }
</style></head>
<body>
<div class="bar noprint">
  <button onclick="window.print()">Imprimir</button>
  <button onclick="window.close()">Cerrar</button>
</div>
<div style="padding:0 2mm">
<header>
  <div><div class="org">${esc(org || "GLV GOS")}</div><h1>${esc(title)}</h1></div>
  <div class="num"><strong>${esc(number || "")}</strong><span>${esc(today)}</span></div>
</header>
${note ? `<div class="note">${esc(note)}</div>` : ""}
${sections.map(s => `
<section>
  <h2>${esc(s.label)}</h2>
  <table>${(s.rows || []).map(([k, v]) =>
    `<tr><td class="k">${esc(k)}</td><td class="v">${esc(v)}</td></tr>`).join("")}</table>
</section>`).join("")}
${signatures.length ? `<div class="signs">${signatures.map(s =>
  `<div class="sign"><div class="line"></div><span>${esc(s)}</span></div>`).join("")}</div>` : ""}
<footer><span>${esc(footer || "GLV Global Operating System")}</span><span>${esc(number || "")}</span></footer>
</div>
</body></html>`;
}

export function printDocument(spec) {
  const w = window.open("", "_blank", "width=860,height=1000");
  if (!w) {
    alert("El navegador bloqueó la ventana. Permita las ventanas emergentes para imprimir.");
    return false;
  }
  w.document.write(buildDocumentHtml(spec));
  w.document.close();
  return true;
}
