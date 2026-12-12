// GOS-44 · NÉMESIS — Retenciones y certificados.
//
// La que da a cada uno lo que le corresponde, sin más y sin menos.
//
// LO QUE ESTA PANTALLA TIENE QUE DECIR ANTES QUE NADA
//
// Que no hay ninguna tarifa activa, y por qué. A la fecha el régimen colombiano
// de retención en la fuente está EN DISPUTA: el comunicado de prensa 070 de la
// DIAN describe la suspensión provisional del Decreto 572 de 2025 y dice que las
// bases y tarifas anteriores siguen aplicando «hasta nuevo aviso», mientras otra
// fuente afirma que el Consejo de Estado revocó esa suspensión.
//
// Una pantalla que mostrara «1,5 %» sin decirlo haría que alguien retenga con un
// número en litigio y lo certifique — y el certificado es un papel que el
// vendedor usa en su declaración de renta.
//
// LA CIFRA QUE IMPORTA MÁS QUE TODAS
//
// Las retenciones que FALTAN. Si GLV es agente retenedor y no retiene, GLV
// responde por esa plata ante la DIAN: el vendedor ya cobró el total. Esa
// consulta va arriba, no escondida en una pestaña.

import React, { useState } from "react";
import { apiFetch } from "../api.js";
import { Card, Btn, Chip, Field, Empty, Table, Stat } from "./ui/Kit.jsx";
import { PanelShell, useDatos, fmtFecha } from "./ui/Panel.jsx";
import { AccionConMotivo, useAccion, inputEstilo } from "./ui/Acciones.jsx";

const mono = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" };

const plata = (v, moneda = "COP") => {
  if (v === null || v === undefined) return "—";
  try {
    return new Intl.NumberFormat("es-CO", { style: "currency", currency: moneda,
      maximumFractionDigits: 0 }).format(Number(v));
  } catch { return `${v} ${moneda}`; }
};

export function WithholdingsPanel() {
  const conceptos = useDatos("/withholdings/concepts");
  const faltan = useDatos("/withholdings/missing");
  const lista = useDatos("/withholdings?limit=100");
  const certs = useDatos("/withholdings/certificates");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { lista.recargar(); certs.recargar(); faltan.recargar(); } });

  const [certificando, setCertificando] = useState(false);
  const [sujeto, setSujeto] = useState("");
  const [ano, setAno] = useState(String(new Date().getFullYear()));
  const [abierto, setAbierto] = useState(null);

  const cs = conceptos.datos?.concepts ?? [];
  const activos = cs.filter(c => c.active);
  const ret = lista.datos?.withholdings ?? [];
  const sinCertificar = ret.filter(r => !r.certificado && !r.annulled_at);
  const faltantes = faltan.datos?.faltantes ?? [];

  return (
    <PanelShell
      titulo="Retenciones" mitico="NÉMESIS"
      subtitulo="La que da a cada uno lo que le corresponde, sin más y sin menos. Retenciones con su base y su tarifa, y los certificados que el vendedor usa en su declaración de renta."
      cargando={lista.cargando} error={lista.error}
      acciones={!certificando && (
        <Btn variant="primary" onClick={() => setCertificando(true)}>
          Emitir certificado
        </Btn>
      )}
      onRecargar={() => { conceptos.recargar(); faltan.recargar(); lista.recargar();
                          certs.recargar(); setAbierto(null); }}
    >
      <Aviso />

      {/* ─── PRIMERO: no hay tarifa activa, y por qué ─────────────────────── */}
      {conceptos.datos?.aviso && (
        <Card tone="danger">
          <strong>No hay ninguna tarifa de retención activa</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>{conceptos.datos.aviso}</p>
        </Card>
      )}

      <div style={{ display: "grid", gap: 12,
                    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <Stat label="Retenciones registradas" value={ret.length} />
        <Stat label="Sin certificar" value={sinCertificar.length}
              tone={sinCertificar.length ? "warn" : "ok"}
              hint={sinCertificar.length ? "El vendedor no puede descontarlas" : "Todas certificadas"} />
        <Stat label="Posibles olvidos" value={faltan.datos?.concepto_activo ? faltantes.length : "—"}
              tone={faltantes.length ? "danger" : "ok"}
              hint={faltan.datos?.concepto_activo ? "Compras sobre el mínimo sin retención"
                                                  : "No se puede saber: sin tarifa activa"} />
        <Stat label="Certificados" value={(certs.datos?.certificates ?? []).length} />
      </div>

      {/* ─── LA RETENCIÓN QUE SE OLVIDÓ ───────────────────────────────────── */}
      {faltan.datos && !faltan.datos.concepto_activo && (
        <Card tone="warn" compact>
          <span style={{ fontSize: 12.5 }}>{faltan.datos.detail}</span>
        </Card>
      )}

      {faltantes.length > 0 && (
        <Card tone="danger">
          <strong>{faltantes.length} compra(s) sin retención registrada</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13 }}>{faltan.datos.aviso}</p>
          <p style={{ margin: "0 0 10px", fontSize: 12, color: "var(--muted)" }}>
            Mínimo del concepto: {faltan.datos.minimo_uvt} UVT ={" "}
            {plata(faltan.datos.minimo_pesos)} con la UVT de{" "}
            {faltan.datos.uvt?.year}
            {faltan.datos.uvt?.confirmed ? "" : " (no en firme)"}.
          </p>
          <Table head={["Soporte", "Vendedor", "Documento", "Fecha", "Total"]}>
            {faltantes.map(f => (
              <tr key={f.id}>
                <td style={{ padding: "8px 13px", ...mono }}>{f.doc_number}</td>
                <td style={{ padding: "8px 13px" }}>{f.supplier_name}</td>
                <td style={{ padding: "8px 13px" }}>{f.supplier_id}</td>
                <td style={{ padding: "8px 13px" }}>{fmtFecha(f.issue_date)}</td>
                <td style={{ padding: "8px 13px" }}>{plata(f.total, f.currency)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      {certificando && (
        <Card>
          <strong>Emitir un certificado</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
            Agrupa las retenciones del año que todavía no se han certificado. Una
            retención entra en UN solo certificado: en dos, el vendedor la
            descontaría dos veces y la diferencia aparece en el cruce de la DIAN a
            nombre de GLV.
          </p>
          <div style={{ display: "grid", gap: 10,
                        gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
            <Field label="Documento del vendedor *"
                   hint="El certificado va a su nombre y la DIAN lo cruza por documento.">
              <input style={inputEstilo} value={sujeto} disabled={obrando}
                     onChange={e => setSujeto(e.target.value)} />
            </Field>
            <Field label="Año gravable *">
              <input style={inputEstilo} value={ano} disabled={obrando}
                     onChange={e => setAno(e.target.value)} />
            </Field>
          </div>
          <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
            <Btn variant="primary" disabled={obrando || !sujeto.trim()}
                 onClick={() => correr(
                   () => apiFetch("/withholdings/certificates", { method: "POST",
                     body: { subject_id: sujeto.trim(), year: Number(ano) } }),
                   "Certificado emitido.").then(r => {
                     if (r) { setCertificando(false); setSujeto(""); setAbierto(r.id); }
                   })}>
              Emitir
            </Btn>
            <Btn variant="ghost" disabled={obrando} onClick={() => setCertificando(false)}>
              Cancelar
            </Btn>
          </div>
        </Card>
      )}

      {abierto && <Certificado id={abierto} onCerrar={() => setAbierto(null)}
                               onCambio={() => { certs.recargar(); lista.recargar(); }} />}

      <Card>
        <strong>Retenciones practicadas</strong>
        <div style={{ marginTop: 10 }}>
          {ret.length === 0
            ? <Empty icon="○" title="Sin retenciones registradas"
                     hint="Cada retención guarda su base y su tarifa: sin eso no hay certificado posible." />
            : (
              <Table head={["Concepto", "A quién", "Documento", "Base", "Tarifa",
                            "Retenido", "Certificado", ""]}>
                {ret.map(r => (
                  <tr key={r.id} style={{ opacity: r.annulled_at ? 0.55 : 1 }}>
                    <td style={{ padding: "8px 13px", ...mono }}>{r.concept_code}</td>
                    <td style={{ padding: "8px 13px" }}>
                      {r.subject_name}
                      <span style={{ display: "block", fontSize: 11,
                                     color: "var(--muted)" }}>{r.subject_id}</span>
                    </td>
                    <td style={{ padding: "8px 13px", fontSize: 12 }}>
                      {r.source_number || `${r.source_kind} #${r.source_id}`}
                    </td>
                    <td style={{ padding: "8px 13px" }}>{plata(r.base_amount, r.currency)}</td>
                    <td style={{ padding: "8px 13px" }}>{r.rate_pct} %</td>
                    <td style={{ padding: "8px 13px" }}>{plata(r.amount, r.currency)}</td>
                    <td style={{ padding: "8px 13px" }}>
                      {r.annulled_at ? <Chip tone="warn">anulada</Chip>
                        : r.certificado ? <Chip tone="ok" mono>{r.certificado}</Chip>
                        : <Chip tone="neutral">sin certificar</Chip>}
                    </td>
                    <td style={{ padding: "8px 13px" }}>
                      {!r.annulled_at && (
                        <AccionConMotivo etiqueta="Anular" variant="danger"
                          titulo="Por qué se anula"
                          hint="Si ya está en un certificado, el certificado deja de corresponder y hay que anularlo también."
                          obrando={obrando}
                          onConfirmar={(m) => correr(
                            () => apiFetch(`/withholdings/${r.id}/annul`,
                              { method: "POST", body: { reason: m } }),
                            "Retención anulada.")} />
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
        </div>
      </Card>

      <Card>
        <strong>Certificados emitidos</strong>
        <div style={{ marginTop: 10 }}>
          {(certs.datos?.certificates ?? []).length === 0
            ? <Empty icon="○" title="Sin certificados" />
            : (
              <Table head={["Número", "A quién", "Año", "Base", "Retenido",
                            "Líneas", ""]}>
                {certs.datos.certificates.map(c => (
                  <tr key={c.id} style={{ opacity: c.annulled_at ? 0.55 : 1 }}>
                    <td style={{ padding: "8px 13px", ...mono }}>{c.cert_number}</td>
                    <td style={{ padding: "8px 13px" }}>
                      {c.subject_name}
                      <span style={{ display: "block", fontSize: 11,
                                     color: "var(--muted)" }}>{c.subject_id}</span>
                    </td>
                    <td style={{ padding: "8px 13px" }}>{c.period_year}</td>
                    <td style={{ padding: "8px 13px" }}>{plata(c.total_base, c.currency)}</td>
                    <td style={{ padding: "8px 13px" }}>{plata(c.total_amount, c.currency)}</td>
                    <td style={{ padding: "8px 13px" }}>{c.lines_count}</td>
                    <td style={{ padding: "8px 13px" }}>
                      <Btn onClick={() => setAbierto(c.id)}>Abrir</Btn>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
        </div>
      </Card>

      {/* Los conceptos, con su estado. De dónde viene cada tarifa y si alguien la
          confirmó se MUESTRA: una referencia que busqué yo no puede parecer una
          norma verificada. */}
      <Card>
        <strong>Conceptos y tarifas</strong>
        <div style={{ marginTop: 10 }}>
          <Table head={["Código", "Concepto", "Tipo", "Tarifa", "Base mínima",
                        "Estado", "De dónde viene"]}>
            {cs.map(c => (
              <tr key={c.id}>
                <td style={{ padding: "8px 13px", ...mono }}>{c.code}</td>
                <td style={{ padding: "8px 13px", fontSize: 12.5 }}>{c.name}</td>
                <td style={{ padding: "8px 13px" }}>{c.tax_kind}</td>
                <td style={{ padding: "8px 13px" }}>
                  {c.rate_pct != null ? `${c.rate_pct} %` : "—"}
                </td>
                <td style={{ padding: "8px 13px" }}>
                  {c.min_base_uvt ? `${c.min_base_uvt} UVT` : "—"}
                </td>
                <td style={{ padding: "8px 13px" }}>
                  {!c.active ? <Chip tone="neutral">inactivo</Chip>
                    : c.confirmed ? <Chip tone="ok">activo y confirmado</Chip>
                    : <Chip tone="danger">activo SIN confirmar</Chip>}
                </td>
                <td style={{ padding: "8px 13px", fontSize: 11.5,
                             color: "var(--muted)", maxWidth: 420 }}>
                  {c.source || "—"}
                  {c.note && <span style={{ display: "block", marginTop: 3 }}>{c.note}</span>}
                </td>
              </tr>
            ))}
          </Table>
        </div>
      </Card>
    </PanelShell>
  );
}

// ─── El certificado abierto ─────────────────────────────────────────────────

function Certificado({ id, onCerrar, onCambio }) {
  const d = useDatos(`/withholdings/certificates/${id}`);
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { d.recargar(); onCambio?.(); } });

  const c = d.datos?.certificate;
  if (d.cargando) return <Card><span style={{ opacity: .6 }}>Cargando…</span></Card>;
  if (!c) return <Card tone="danger">No se encontró el certificado.</Card>;

  return (
    <Card tone={d.datos.aviso ? "danger" : "surface"}>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <strong style={mono}>{c.cert_number}</strong>
          <Chip tone="info">{c.tax_kind}</Chip>
          <Chip tone="neutral">{c.period_year}</Chip>
          {c.annulled_at && <Chip tone="warn">anulado</Chip>}
        </div>
        <Btn variant="ghost" onClick={onCerrar}>Cerrar</Btn>
      </div>

      <Aviso />

      {/* EL AVISO QUE MÁS IMPORTA: una retención anulada después de emitir el
          certificado deja al vendedor descontando algo que ya no existe. */}
      {d.datos.aviso && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <strong>Este certificado ya no corresponde</strong>
          <p style={{ margin: "5px 0 0", fontSize: 12.5 }}>{d.datos.aviso}</p>
        </Card>
      )}

      {d.datos.integridad?.cuadra === false && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <span style={{ fontSize: 12.5 }}>{d.datos.integridad.detail}</span>
        </Card>
      )}

      <div style={{ marginTop: 12, display: "grid", gap: 4, fontSize: 13.5 }}>
        {[["A nombre de", c.subject_name], ["Documento", c.subject_id],
          ["Base total", plata(c.total_base, c.currency)],
          ["Retenido total", plata(c.total_amount, c.currency)],
          ["Emitido", c.issued_at],
          ["Motivo de la anulación", c.annulled_reason]]
          .filter(([, v]) => v !== null && v !== undefined && v !== "")
          .map(([k, v]) => (
            <div key={k} style={{ display: "flex", gap: 10,
                                  borderBottom: "1px solid var(--line)", padding: "4px 0" }}>
              <span style={{ minWidth: 160, color: "var(--muted)", fontSize: 12 }}>{k}</span>
              <span>{String(v)}</span>
            </div>
          ))}
      </div>

      <div style={{ marginTop: 12 }}>
        <Table head={["Concepto", "Documento", "Fecha", "Base", "Tarifa", "Retenido", ""]}>
          {(d.datos.lines ?? []).map(l => (
            <tr key={l.id} style={{ opacity: l.retencion_anulada ? 0.55 : 1 }}>
              <td style={{ padding: "8px 13px", ...mono }}>{l.concept_code}</td>
              <td style={{ padding: "8px 13px", fontSize: 12 }}>
                {l.source_number || `${l.source_kind} #${l.withholding_id}`}
              </td>
              <td style={{ padding: "8px 13px" }}>{fmtFecha(l.doc_date)}</td>
              <td style={{ padding: "8px 13px" }}>{plata(l.base_amount, c.currency)}</td>
              <td style={{ padding: "8px 13px" }}>{l.rate_pct} %</td>
              <td style={{ padding: "8px 13px" }}>{plata(l.amount, c.currency)}</td>
              <td style={{ padding: "8px 13px" }}>
                {l.retencion_anulada && <Chip tone="warn">anulada</Chip>}
              </td>
            </tr>
          ))}
        </Table>
      </div>

      {!c.annulled_at && (
        <div style={{ marginTop: 14 }}>
          <AccionConMotivo etiqueta="Anular el certificado" variant="danger"
            titulo="Por qué se anula"
            hint="El vendedor lo está usando en su declaración. Al anularlo, sus retenciones quedan sin certificar y se pueden incluir en uno nuevo."
            obrando={obrando}
            onConfirmar={(m) => correr(
              () => apiFetch(`/withholdings/certificates/${id}/annul`,
                { method: "POST", body: { reason: m } }),
              "Certificado anulado. Las retenciones quedaron sin certificar.")} />
        </div>
      )}
    </Card>
  );
}

export default WithholdingsPanel;
