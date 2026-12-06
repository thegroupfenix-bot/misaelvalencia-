// Genera un comprobante imprimible con su original y sus copias.
//
// Las copias van en el mismo documento, una por página, cada una marcada con
// su destinatario. En una operación portuaria el original va al cliente, una
// copia al conductor, otra a portería y otra queda en archivo: si alguien
// reclama, la marca dice quién tenía cada papel.

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const COPY_TONE = {
  ORIGINAL: { bg: "#1B2A4A", fg: "#ffffff" },
  COPIA:    { bg: "#f1f4f8", fg: "#475569" },
};

function copyBadge(copy) {
  const isOriginal = /ORIGINAL/i.test(copy.label || "");
  const tone = isOriginal ? COPY_TONE.ORIGINAL : COPY_TONE.COPIA;
  return `<div class="copymark" style="background:${tone.bg};color:${tone.fg}">
    <strong>${esc(copy.label)}</strong>${copy.holder ? ` · ${esc(copy.holder)}` : ""}
  </div>`;
}

function pageHtml({ title, number, org, sections, signatures, note, footer,
                    copy, pageIndex, pageCount, issuanceCode, contentHash, reprint }) {
  const today = new Date().toLocaleString("es-CO");
  return `
<article class="page">
  ${copyBadge(copy)}
  ${reprint ? `<div class="reprint">REIMPRESIÓN · ${esc(reprint)}</div>` : ""}
  <header>
    <div><div class="org">${esc(org || "GLV GOS")}</div><h1>${esc(title)}</h1></div>
    <div class="num"><strong>${esc(number || "")}</strong><span>${esc(today)}</span></div>
  </header>
  ${note ? `<div class="note">${esc(note)}</div>` : ""}
  ${(sections || []).map(s => `
  <section>
    <h2>${esc(s.label)}</h2>
    <table>${(s.rows || []).map(([k, v]) =>
      `<tr><td class="k">${esc(k)}</td><td class="v">${esc(v)}</td></tr>`).join("")}</table>
  </section>`).join("")}
  ${(signatures || []).length ? `<div class="signs">${signatures.map(s =>
    `<div class="sign"><div class="line"></div><span>${esc(s)}</span></div>`).join("")}</div>` : ""}
  <footer>
    <span>${esc(footer || "GLV Global Operating System")}</span>
    <span>${issuanceCode ? `Guía ${esc(issuanceCode)} · ` : ""}${esc(copy.label)} · página ${pageIndex} de ${pageCount}</span>
  </footer>
  ${contentHash ? `<div class="hash">Verificación: ${esc(String(contentHash).slice(0, 32))}</div>` : ""}
</article>`;
}

export function buildDocumentHtml(spec) {
  const copies = (spec.copies && spec.copies.length)
    ? spec.copies
    : [{ label: "ORIGINAL", holder: null }];

  const pages = copies.map((copy, i) =>
    pageHtml({ ...spec, copy, pageIndex: i + 1, pageCount: copies.length })).join("");

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(spec.title)} ${esc(spec.number || "")}</title>
<style>
  @page { size: letter; margin: 13mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
         color: #111; margin: 0; font-size: 12px; line-height: 1.45; background: #eef0f4; }
  .page { background: #fff; padding: 10mm; margin: 0 auto 8mm; max-width: 216mm; min-height: 270mm;
          position: relative; box-shadow: 0 1px 4px rgba(0,0,0,.12); }
  .copymark { display: inline-block; padding: 4px 13px; border-radius: 4px; font-size: 11px;
              letter-spacing: .08em; margin-bottom: 9px; }
  .reprint { display: inline-block; margin-left: 8px; padding: 4px 11px; border-radius: 4px;
             font-size: 10.5px; background: #fdf3e3; color: #b45309; border: 1px solid #f3dfb8; }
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
  .signs { display: flex; gap: 22px; margin-top: 30px; break-inside: avoid; }
  .sign { flex: 1; text-align: center; }
  .line { border-top: 1px solid #333; margin-bottom: 4px; height: 42px; }
  .sign span { font-size: 10.5px; color: #444; }
  footer { position: absolute; bottom: 10mm; left: 10mm; right: 10mm;
           border-top: 1px solid #ddd; padding-top: 6px;
           font-size: 9.5px; color: #777; display: flex; justify-content: space-between; }
  .hash { position: absolute; bottom: 4mm; left: 10mm; font-size: 8px; color: #aaa;
          font-family: ui-monospace, Menlo, monospace; }
  @media print {
    body { background: #fff; }
    .noprint { display: none !important; }
    .page { box-shadow: none; margin: 0; page-break-after: always; min-height: auto; }
    .page:last-child { page-break-after: auto; }
  }
  .bar { position: sticky; top: 0; background: #1B2A4A; padding: 9px 14px; z-index: 10;
         display: flex; gap: 9px; justify-content: flex-end; align-items: center; }
  .bar span { color: #fff; font-size: 12px; margin-right: auto; opacity: .85; }
  .bar button { font: inherit; font-size: 12.5px; padding: 6px 14px; border-radius: 6px;
                border: 1px solid #fff; background: #fff; color: #1B2A4A; cursor: pointer; }
</style></head>
<body>
<div class="bar noprint">
  <span>${copies.length} ejemplar(es): ${copies.map(c => esc(c.label)).join(" · ")}</span>
  <button onclick="window.print()">Imprimir</button>
  <button onclick="window.close()">Cerrar</button>
</div>
${pages}
</body></html>`;
}

export function printDocument(spec) {
  const w = window.open("", "_blank", "width=900,height=1000");
  if (!w) {
    alert("El navegador bloqueó la ventana. Permita las ventanas emergentes para imprimir.");
    return false;
  }
  w.document.write(buildDocumentHtml(spec));
  w.document.close();
  return true;
}

// Copias estándar por tipo de soporte, para no repetirlas en cada pantalla.
export const COPY_SETS = {
  TIQUETE_BASCULA:   [["ORIGINAL","Cliente"],["COPIA 1","Conductor"],["COPIA 2","Portería"],["COPIA 3","Archivo"]],
  ORDEN_CARGUE:      [["ORIGINAL","Despacho"],["COPIA 1","Bodega"],["COPIA 2","Archivo"]],
  PLANILLA_DESPACHO: [["ORIGINAL","Cliente"],["COPIA 1","Conductor"],["COPIA 2","Transportadora"],["COPIA 3","Archivo"]],
  PASE_SALIDA:       [["ORIGINAL","Portería"],["COPIA 1","Conductor"]],
  ACTA_RECIBO:       [["ORIGINAL","Cliente"],["COPIA 1","Operador portuario"],["COPIA 2","Archivo"]],
  PERMISO_TRABAJO:   [["ORIGINAL","Ejecutante"],["COPIA 1","Supervisor"],["COPIA 2","Archivo SST"]],
  ENTREGA_EPP:       [["ORIGINAL","Trabajador"],["COPIA 1","Archivo SST"]],
  REMESA_TERRESTRE:  [["ORIGINAL","Destinatario"],["COPIA 1","Conductor"],["COPIA 2","Transportadora"],["COPIA 3","Archivo"]],
  ACTA_DESCARGUE:    [["ORIGINAL","Cliente"],["COPIA 1","Conductor"],["COPIA 2","Transportadora"],["COPIA 3","Archivo"]],
  INFORME_OPERACION: [["ORIGINAL","Cliente"],["COPIA 1","Archivo"]],
};

export function copiesFor(docKind) {
  return (COPY_SETS[docKind] || [["ORIGINAL", null]])
    .map(([label, holder]) => ({ label, holder }));
}
