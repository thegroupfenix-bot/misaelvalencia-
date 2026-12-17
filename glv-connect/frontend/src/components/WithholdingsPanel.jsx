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
import { plata } from "../lib/plata.js";

const mono = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" };

// GOS-464 · Acá vivía una copia de `plata`. Esta truncaba a CERO decimales y además formateaba los reales
// con el locale de Colombia, así que salía «BRL 1.235» en vez de «R$ 1.234,56».
// Las tres copias eran distintas, así que el mismo importe se mostraba
// distinto según la pantalla. Ahora sale de `lib/plata.js`, que muestra los
// centavos CUANDO LOS HAY: ni los esconde ni los inventa.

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
  const [creando, setCreando] = useState(false);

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
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Conceptos y tarifas</strong>
          {/* GOS-317 · Crear el concepto. Medido: un solo concepto, sin
              confirmar y sin activar, con una nota que pide confirmarlo con el
              contador. La retención estaba apagada entera y no había dónde
              encenderla ni dónde registrar lo que el contador respondiera. */}
          <Btn variant="primary" onClick={() => setCreando(v => !v)}>
            {creando ? "Cancelar" : "Registrar un concepto"}
          </Btn>
        </div>

        {creando && (
          <CrearConcepto onCreado={() => { setCreando(false); conceptos.recargar(); }} />
        )}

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


// ─── GOS-317 · REGISTRAR UN CONCEPTO DE RETENCIÓN ───────────────────────────
//
// EL HUECO
//
// Medido el día del arreglo: **un solo concepto**, con `active = 0` y
// `confirmed = 0`. Su nota dice que el régimen está en disputa y que hay que
// «confirmar con contador antes de activar». O sea que la retención estaba
// apagada entera, y `POST /withholdings/concepts` no lo llamaba ninguna
// pantalla: el panel leía los conceptos, las retenciones, los certificados y
// las que faltan, y no podía crear ni uno.
//
// POR QUÉ ESTO NO ES LA PREGUNTA ABIERTA DEL CONTADOR, AUNQUE SE LE PAREZCA
//
// CUÁL es la tarifa es una decisión del contador, y no me toca. PODER
// REGISTRARLA es una pantalla, y eso sí. Estaban las dos juntas, y separarlas es
// lo que permite que el día que llegue la respuesta, tenga dónde entrar.
//
// LO QUE ESTA PANTALLA DECIDE
//
// 1 · «CONFIRMADO» ES UNA CASILLA APARTE Y VIENE APAGADA. Confirmar una tarifa
//     es decir «esto lo revisé», y queda a nombre de quien lo registra. Venir
//     encendida haría que confirmar fuera el camino de menor resistencia.
//
// 2 · LA FUENTE ES OBLIGATORIA. Una tarifa sin fuente no se puede discutir ni
//     defender ante la DIAN: solo obedecer o ignorar, y las dos son malas.
//
// 3 · LOS TIPOS VIENEN DEL SERVIDOR. RENTA, IVA e ICA no se retienen igual, y
//     una copia escrita acá se desfasaría.
//
// 4 · EL AVISO DE LO QUE CUESTA EQUIVOCARSE VA A LA VISTA, porque la tarifa
//     gobierna cada retención del concepto: una practicada por menos de lo que
//     manda la ley la responde GLV ante la DIAN con sanción, y una por más se le
//     descontó de más a un tercero.
function CrearConcepto({ onCreado }) {
  const tipos = useDatos("/withholdings/concept-kinds");
  const [f, setF] = useState({ code: "", name: "", tax_kind: "RENTA",
                               rate_pct: "", min_base_uvt: "", min_base_amount: "",
                               source: "", note: "", confirmed: false,
                               active: false });
  const [error, setError] = useState(null);
  const [obrando, setObrando] = useState(false);

  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }));
  // Vacío es vacío y cero es cero: `|| undefined` los confunde, y una base
  // mínima de cero quiere decir «se retiene desde el primer peso».
  const cifra = (v) => String(v).trim() === "" ? undefined : String(v).trim();

  async function crear() {
    setObrando(true); setError(null);
    try {
      const r = await apiFetch("/withholdings/concepts", { method: "POST", body: {
        code: f.code.trim(), name: f.name.trim(), tax_kind: f.tax_kind,
        rate_pct: cifra(f.rate_pct), min_base_uvt: cifra(f.min_base_uvt),
        min_base_amount: cifra(f.min_base_amount),
        source: f.source.trim(), note: f.note.trim() || undefined,
        confirmed: f.confirmed === true, active: f.active === true } });
      if (r?.ok === false) { setError(r.detail || r.error); return; }
      onCreado?.();
    } catch (e) { setError(e.message); }
    finally { setObrando(false); }
  }

  const lista = tipos.datos?.concept_kinds ?? [];

  return (
    <div style={{ marginTop: 12, paddingTop: 12,
                  borderTop: "1px solid var(--line)", display: "grid", gap: 10 }}>
      <Card tone="warn" compact>
        <strong style={{ fontSize: 13 }}>Lo que cuesta equivocarse acá</strong>
        <p style={{ margin: "5px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
          Esta tarifa gobierna <strong>cada retención</strong> que use el
          concepto. Una practicada por menos de lo que manda la ley la responde
          GLV ante la DIAN, con sanción; una por más se le descontó de más a un
          tercero y hay que devolvérsela.
        </p>
      </Card>

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
        <Field label="Código *">
          <input style={inputEstilo} value={f.code} disabled={obrando}
                 onChange={set("code")} />
        </Field>
        <Field label="Nombre *">
          <input style={inputEstilo} value={f.name} disabled={obrando}
                 onChange={set("name")} />
        </Field>
        <Field label="Tipo *" hint="La lista la define el servidor.">
          <select style={inputEstilo} value={f.tax_kind} disabled={obrando}
                  onChange={set("tax_kind")}>
            {lista.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="Tarifa %" hint="2,5 se escribe 2.5 — no 2.500.">
          <input style={inputEstilo} value={f.rate_pct} disabled={obrando}
                 onChange={set("rate_pct")} />
        </Field>
        <Field label="Base mínima en UVT"
               hint="Por debajo no se retiene. Cero quiere decir «desde el primer peso».">
          <input style={inputEstilo} value={f.min_base_uvt} disabled={obrando}
                 onChange={set("min_base_uvt")} />
        </Field>
        <Field label="Base mínima en pesos" hint="Si la norma la fija en pesos y no en UVT.">
          <input style={inputEstilo} value={f.min_base_amount} disabled={obrando}
                 onChange={set("min_base_amount")} />
        </Field>
      </div>

      <Field label="De dónde sale la tarifa *"
             hint="Norma, resolución o tabla. Una cifra sin fuente no se puede defender ante la DIAN.">
        <input style={inputEstilo} value={f.source} disabled={obrando}
               onChange={set("source")} />
      </Field>
      <Field label="Nota">
        <input style={inputEstilo} value={f.note} disabled={obrando}
               onChange={set("note")} />
      </Field>

      {/* LAS DOS CASILLAS VIENEN APAGADAS, a propósito. Confirmar es decir
          «esto lo revisé» y queda a nombre de quien registra; activar es
          ponerla a retener de verdad. Venir encendidas haría que confirmar sin
          mirar fuera el camino de menor resistencia. */}
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start",
                      fontSize: 12.5, cursor: "pointer" }}>
        <input type="checkbox" checked={f.confirmed} disabled={obrando}
               onChange={e => setF(v => ({ ...v, confirmed: e.target.checked }))}
               style={{ marginTop: 2 }} />
        <span>
          La tarifa está <strong>confirmada</strong>.
          <span style={{ display: "block", color: "var(--muted)", fontSize: 11.5 }}>
            Queda a su nombre en la bitácora. Sin marcar, el concepto sale como
            «SIN confirmar» en la tabla.
          </span>
        </span>
      </label>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start",
                      fontSize: 12.5, cursor: "pointer" }}>
        <input type="checkbox" checked={f.active} disabled={obrando}
               onChange={e => setF(v => ({ ...v, active: e.target.checked }))}
               style={{ marginTop: 2 }} />
        <span>
          <strong>Activar</strong> el concepto.
          <span style={{ display: "block", color: "var(--muted)", fontSize: 11.5 }}>
            Un concepto activo se usa para practicar retenciones de verdad.
          </span>
        </span>
      </label>

      {error && <Card tone="danger" compact>{error}</Card>}

      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="primary"
             disabled={obrando || !f.code.trim() || !f.name.trim()
                       || !f.source.trim()}
             onClick={crear}>Registrar concepto</Btn>
      </div>
    </div>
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
