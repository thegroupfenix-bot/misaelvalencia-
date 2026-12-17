// GOS-39 · DEMÉTER — Soportes de compra a quien no está obligado a facturar.
//
// POR QUÉ ESTA PANTALLA EXISTE AL MISMO TIEMPO QUE EL MÓDULO
//
// El dueño lo señaló: «todavía hay muchos módulos sin botones y sin funciones».
// Y tenía razón con este: lo dejé construido por API y sin dónde hacer clic,
// igual que las firmas antes de esta semana. Un módulo sin pantalla no está
// terminado, está escrito.
//
// LO QUE LA PANTALLA TIENE QUE RESOLVER, Y NO ES OBVIO
//
// Colombia y Brasil piden campos distintos, y pedir los de la jurisdicción
// equivocada es la forma más rápida de que nadie llene el formulario. Así que
// los campos se derivan de las REGLAS que da el servidor
// (`GET /purchase-support/rules`), no de una lista escrita acá: el día que un
// contador brasileño confirme el CFOP, la pantalla cambia sola.
//
// Y las reglas de Brasil están marcadas como sin confirmar. Eso se MUESTRA: un
// formulario que pide un CFOP sin decir que el valor está pendiente de revisión
// hace que alguien lo tome por verificado.

import React, { useState, useMemo, useCallback } from "react";
import { apiFetch } from "../api.js";
import { Card, Btn, Chip, Field, Empty, Table } from "./ui/Kit.jsx";
import { PanelShell, useDatos, fmtFecha, fmtNum } from "./ui/Panel.jsx";
import { CeldaDeFirma } from "./Firmas.jsx";
import Adjuntos from "./Adjuntos.jsx";
import { plata } from "../lib/plata.js";

const inp = {
  width: "100%", padding: "8px 11px", borderRadius: 7,
  border: "1px solid var(--line)", fontSize: 13, fontFamily: "inherit",
  background: "var(--surface)", color: "var(--fg)", boxSizing: "border-box",
};
const mono = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" };

const TONO_ESTADO = {
  BORRADOR: "neutral", ENVIADO: "info", ACEPTADO: "ok",
  RECHAZADO: "danger", ANULADO: "warn",
};

// El formato del dinero sale de la moneda del documento, no del idioma del
// navegador: una cifra en reales mostrada con separadores colombianos se lee
// mal justamente donde importa.
// GOS-464 · Acá vivía una copia de `plata`. Esta truncaba a DOS decimales.
// Las tres copias eran distintas, así que el mismo importe se mostraba
// distinto según la pantalla. Ahora sale de `lib/plata.js`, que muestra los
// centavos CUANDO LOS HAY: ni los esconde ni los inventa.

// ─── La integridad, dicha en palabras ───────────────────────────────────────

function Integridad({ i }) {
  if (!i) return null;
  const tono = { CUADRA: "ok", ALTERADO: "danger" }[i.estado] || "warn";
  const texto = {
    CUADRA: "El contenido es el que se emitió.",
    ALTERADO: "El contenido CAMBIÓ después de emitirse.",
    SIN_HUELLA: "No se puede verificar: no tiene huella guardada.",
    NO_VERIFICABLE: "No se puede verificar: la huella es de otra versión.",
  }[i.estado] || i.estado;

  return (
    <Card tone={tono} compact>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <Chip tone={tono} mono>{i.estado}</Chip>
        <span style={{ fontSize: 13 }}>{texto}</span>
      </div>
      {/* Los dos estados que no son ni sí ni no se explican, porque «no sé» y
          «está bien» no son lo mismo y confundirlos es lo peligroso. */}
      {i.cuadra === null && i.detail && (
        <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--muted)" }}>{i.detail}</p>
      )}
    </Card>
  );
}

// ─── El formulario de emisión ───────────────────────────────────────────────

function Emitir({ reglas, onEmitido, onCancelar }) {
  const [jur, setJur] = useState("CO");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);
  const [campos, setCampos] = useState({
    supplier_name: "", supplier_id_type: "CC", supplier_id: "",
    exemption_reason: "", br_uf: "", br_cfop: "",
    supplier_state_reg: "", issue_date: new Date().toISOString().slice(0, 10),
    currency: "COP",
  });
  const [lineas, setLineas] = useState([
    { description: "", quantity: "", uom: "CABEZA", unit_price: "" },
  ]);

  // La retención es un IMPORTE que se teclea, no una tasa que el sistema
  // calcule: qué retención aplica a una compra a un no obligado a facturar
  // depende del concepto y del municipio, y eso lo dice el contador. El sistema
  // la resta, no la decide.
  //
  // Hasta hoy el formulario NO la mandaba. La columna existe, el servicio la
  // resta y la pantalla nunca la enviaba: o sea que ningún soporte emitido
  // desde acá podía llevar retención, y había que escribirla por API.
  const [retencion, setRetencion] = useState("");

  // La vista previa. El consecutivo se gasta al emitir, así que ver el total
  // antes es la única forma de revisarlo sin comprometer un número.
  const [previa, setPrevia] = useState(null);
  const [viendo, setViendo] = useState(false);

  const lineasListas = lineas.filter(l => l.description && l.quantity && l.unit_price);

  async function previsualizar() {
    setViendo(true); setError(null); setPrevia(null);
    try {
      setPrevia(await apiFetch("/purchase-support/preview", { method: "POST", body: {
        lines: lineasListas, currency: campos.currency, withholdings: retencion || 0,
      } }));
    } catch (e2) { setError(e2.message); }
    finally { setViendo(false); }
  }

  // La clave de idempotencia se genera UNA VEZ por formulario abierto, no por
  // envío. Es toda la diferencia: dos envíos del mismo formulario traen la
  // misma clave y el servidor devuelve el documento que ya creó; dos compras
  // distintas traen claves distintas y son dos documentos.
  //
  // Si se generara en cada clic, el doble clic emitiría dos soportes de la
  // misma compra, y en una revisión dos soportes de la misma compra parecen una
  // deducción duplicada.
  const clave = useMemo(() => `ds-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, []);

  // Qué campos exige esta jurisdicción, según el servidor.
  const obligatorios = useMemo(() => {
    const r = (reglas || []).find(
      x => x.jurisdiction === jur && x.rule_code === "CAMPOS_OBLIGATORIOS");
    return new Set((r?.rule_value || "").split(",").map(s => s.trim()).filter(Boolean));
  }, [reglas, jur]);

  // Las reglas de esta jurisdicción, separadas en dos grupos que NO son lo
  // mismo y mezclarlos engaña:
  //
  //   confirmadas   lo que el dueño o la norma ya fijaron. Son contexto útil:
  //                 «esto se compra para exportar, en São Paulo, de 350 kg en
  //                 adelante». Quien llena el formulario necesita verlo.
  //   referencias   valores que están registrados y NO son los que se usan: los
  //                 CFOP candidatos que quedaron descartados cuando el dueño
  //                 dijo que compran para exportar. Sirven para preguntarle al
  //                 sistema local, no para escribirlos.
  //
  // Antes mostraba un solo aviso que decía «las reglas están pendientes de
  // confirmación: el CFOP y los campos obligatorios varían por estado». Eso
  // dejó de ser cierto cuando los campos quedaron confirmados, y un aviso que
  // dice algo falso enseña a ignorar los avisos.
  const confirmadas = useMemo(() =>
    (reglas || []).filter(x => x.jurisdiction === jur && x.confirmed &&
      ["UF_DE_OPERACION", "DESTINO_DE_LA_COMPRA", "PESO_MINIMO_KG",
       "CFOP_LO_DETERMINA_EL_PROVEEDOR"].includes(x.rule_code)), [reglas, jur]);

  const referencias = useMemo(() =>
    (reglas || []).filter(x => x.jurisdiction === jur && !x.confirmed), [reglas, jur]);

  const set = (k, v) => setCampos(c => ({ ...c, [k]: v }));
  const setLinea = (i, k, v) =>
    setLineas(ls => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));

  async function emitir(e) {
    e.preventDefault();
    setEnviando(true); setError(null);
    try {
      const r = await apiFetch("/purchase-support", { method: "POST", body: {
        jurisdiction: jur, ...campos, idempotency_key: clave,
        withholdings: retencion || 0,
        lines: lineasListas,
      } });
      onEmitido?.(r);
    } catch (e2) { setError(e2.message); }
    finally { setEnviando(false); }
  }

  const pide = (k) => obligatorios.has(k);

  return (
    <Card>
      <strong>Emitir un soporte de compra</strong>

      <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
        {["CO", "BR"].map(j => (
          <Btn key={j} variant={jur === j ? "primary" : "default"}
               onClick={() => { setJur(j); set("currency", j === "BR" ? "BRL" : "COP");
                                set("supplier_id_type", j === "BR" ? "CPF" : "CC"); }}>
            {j === "CO" ? "Colombia" : "Brasil"}
          </Btn>
        ))}
      </div>

      <p style={{ margin: "10px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
        {jur === "CO"
          ? "Documento soporte en adquisiciones a no obligados a facturar. Lo emite " +
            "el comprador porque el vendedor no es responsable de facturar."
          : "Nota fiscal de entrada (contranota). La emite el adquirente porque el " +
            "produtor rural sin inscrição estadual no puede emitir su nota de saída."}
      </p>

      {/* Lo confirmado se muestra como lo que es: contexto de la operación. */}
      {confirmadas.length > 0 && (
        <Card tone="ok" compact style={{ marginTop: 10 }}>
          <strong style={{ fontSize: 13 }}>Cómo opera GLV en {jur}</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12 }}>
            {confirmadas.map(r => (
              <li key={r.rule_code} style={{ marginBottom: 3 }}>
                {r.rule_value
                  ? <><strong>{r.rule_value}</strong> — </>
                  : null}
                {r.note}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Y las referencias se muestran como referencias: valores registrados que
          NO son los que se usan. Un formulario que ofrece un CFOP sin decir que
          está descartado hace que quien lo llena lo escriba. */}
      {referencias.length > 0 && (
        <Card tone="warn" compact style={{ marginTop: 10 }}>
          <strong style={{ fontSize: 13 }}>Referencias, no valores a usar</strong>
          <p style={{ margin: "5px 0 0", fontSize: 12 }}>
            Estos códigos están registrados para poder preguntarle al sistema de
            facturación local cuál corresponde. <strong>No los escriba sin
            confirmarlos:</strong> el CFOP lo determina quien emite.
          </p>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 11.5,
                       color: "var(--muted)" }}>
            {referencias.map(r => (
              <li key={r.rule_code} style={{ marginBottom: 3 }}>
                <span style={mono}>{r.rule_value || r.rule_code}</span>
                {r.note ? ` — ${r.note}` : ""}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <form style={{ marginTop: 14, display: "grid", gap: 10 }} onSubmit={emitir}>
        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
          <Field label="Quién vende *">
            <input style={inp} value={campos.supplier_name} disabled={enviando}
                   onChange={e => set("supplier_name", e.target.value)}
                   placeholder={jur === "BR" ? "Fazenda Boa Vista" : "Finca La Esperanza"} />
          </Field>

          <Field label={jur === "BR" ? "CPF o CNPJ *" : "Cédula o NIT *"}>
            <div style={{ display: "flex", gap: 6 }}>
              <select style={{ ...inp, width: 100 }} value={campos.supplier_id_type}
                      disabled={enviando}
                      onChange={e => set("supplier_id_type", e.target.value)}>
                {(jur === "BR" ? ["CPF", "CNPJ"] : ["CC", "NIT", "CE"]).map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              <input style={inp} value={campos.supplier_id} disabled={enviando}
                     onChange={e => set("supplier_id", e.target.value)} />
            </div>
          </Field>

          <Field label="Fecha de la compra *"
                 hint="No puede ser futura: un soporte documenta algo que ya pasó.">
            <input type="date" style={inp} value={campos.issue_date} disabled={enviando}
                   onChange={e => set("issue_date", e.target.value)} />
          </Field>

          <Field label="Moneda">
            <select style={inp} value={campos.currency} disabled={enviando}
                    onChange={e => set("currency", e.target.value)}>
              {["COP", "BRL", "USD"].map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
        </div>

        {/* COLOMBIA: la razón de la exención. En una revisión la pregunta no es
            «¿tiene el soporte?» sino «¿por qué usó un soporte en lugar de pedir
            factura?». */}
        {pide("exemption_reason") && (
          <Field label="Por qué el vendedor no factura *"
                 hint="En una revisión la pregunta no es si tiene el soporte, sino por qué usó un soporte en lugar de pedir factura.">
            <input style={inp} value={campos.exemption_reason} disabled={enviando}
                   onChange={e => set("exemption_reason", e.target.value)}
                   placeholder="Persona natural no responsable de facturar" />
          </Field>
        )}

        {/* BRASIL: el estado y el CFOP. El estado se exige porque la regla
            cambia de estado a estado. */}
        {(pide("br_uf") || pide("br_cfop")) && (
          <div style={{ display: "grid", gap: 10,
                        gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
            <Field label="Estado (UF) *"
                   hint="La regla del documento cambia de estado a estado: sin él no se sabe cuál aplicar.">
              <input style={inp} value={campos.br_uf} disabled={enviando}
                     onChange={e => set("br_uf", e.target.value.toUpperCase().slice(0, 2))}
                     placeholder="MT" />
            </Field>
            {/* El placeholder NO sugiere un código. Decía «1.101» y ese es uno
                de los dos que quedaron descartados: sugerirlo en el campo es la
                forma más eficaz de que alguien lo escriba. Lo determina el
                sistema de facturación local de São Paulo, que es quien emite. */}
            <Field label="CFOP *"
                   hint="Lo determina el sistema de facturación local. Pídaselo y escríbalo tal cual.">
              <input style={inp} value={campos.br_cfop} disabled={enviando}
                     onChange={e => set("br_cfop", e.target.value)}
                     placeholder="el que indique el proveedor" />
            </Field>
            <Field label="Inscrição estadual (si la tiene)"
                   hint="Si NO la tiene, es justamente lo que impide al productor emitir su nota.">
              <input style={inp} value={campos.supplier_state_reg} disabled={enviando}
                     onChange={e => set("supplier_state_reg", e.target.value)} />
            </Field>
          </div>
        )}

        <div>
          <strong style={{ fontSize: 13 }}>Qué se compró</strong>
          <p style={{ margin: "4px 0 8px", fontSize: 11.5, color: "var(--muted)" }}>
            La cantidad va sin separador de miles: escriba 1500, no 1.500. En
            cabezas de ganado no hay moneda con la que resolver la ambigüedad, y
            el sistema se niega a adivinar.
          </p>
          {lineas.map((l, i) => (
            <div key={i} style={{ display: "grid", gap: 8, marginBottom: 8,
                                  gridTemplateColumns: "2fr 1fr 1fr 1.3fr" }}>
              <input style={inp} value={l.description} disabled={enviando}
                     placeholder="Novillos en pie"
                     onChange={e => setLinea(i, "description", e.target.value)} />
              <input style={inp} value={l.quantity} disabled={enviando} placeholder="40"
                     onChange={e => setLinea(i, "quantity", e.target.value)} />
              <select style={inp} value={l.uom} disabled={enviando}
                      onChange={e => setLinea(i, "uom", e.target.value)}>
                {["CABEZA", "KG", "TM", "ARROBA"].map(u => <option key={u} value={u}>{u}</option>)}
              </select>
              <input style={inp} value={l.unit_price} disabled={enviando}
                     placeholder="precio unitario"
                     onChange={e => setLinea(i, "unit_price", e.target.value)} />
            </div>
          ))}
          <Btn type="button" variant="ghost" disabled={enviando}
               onClick={() => setLineas(ls => [...ls,
                 { description: "", quantity: "", uom: "CABEZA", unit_price: "" }])}>
            + Otra línea
          </Btn>
        </div>

        <div>
          <strong style={{ fontSize: 13 }}>Retención y totales</strong>
          <div style={{ display: "grid", gap: 10, marginTop: 8,
                        gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
            <Field label="Retención (importe)"
                   hint="Qué retención aplica lo dice el contador: el sistema la resta, no la decide.">
              <input style={inp} inputMode="decimal" value={retencion} disabled={enviando}
                     onChange={e => { setRetencion(e.target.value); setPrevia(null); }} />
            </Field>
          </div>
          <div style={{ marginTop: 10 }}>
            <Btn type="button" disabled={enviando || viendo || lineasListas.length === 0}
                 onClick={previsualizar}>
              {viendo ? "Calculando…" : "Ver totales sin emitir"}
            </Btn>
          </div>

          {previa && (
            <div style={{ marginTop: 10 }}>
              <Table head={["Concepto", "Importe"]}>
                <tr><td>Subtotal</td><td>{fmtNum(previa.subtotal)}</td></tr>
                <tr><td>Impuestos</td><td>{fmtNum(previa.taxes)}</td></tr>
                <tr>
                  <td>Total antes de retención</td>
                  <td>{fmtNum(previa.total_antes_de_retencion)}</td>
                </tr>
                <tr><td>Retención</td><td>− {fmtNum(previa.withholdings)}</td></tr>
                <tr>
                  <td><strong>Total del documento</strong></td>
                  <td><strong>{fmtNum(previa.total)}</strong></td>
                </tr>
              </Table>
              <p style={{ margin: "6px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
                Esta previa no gasta consecutivo. El total del documento es el
                mismo que quedará emitido para estas líneas y esta retención.
              </p>
            </div>
          )}
        </div>

        {error && <div style={{ fontSize: 12.5, color: "var(--danger-fg)" }}>{error}</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <Btn variant="primary" type="submit"
               disabled={enviando || !campos.supplier_name}>
            {enviando ? "Emitiendo…" : "Emitir"}
          </Btn>
          <Btn variant="ghost" type="button" disabled={enviando} onClick={onCancelar}>
            Cancelar
          </Btn>
        </div>
      </form>
    </Card>
  );
}

// ─── El documento abierto ───────────────────────────────────────────────────

function Detalle({ id, onCambio, onCerrar }) {
  const d = useDatos(`/purchase-support/${id}`);
  const [obrando, setObrando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [motivo, setMotivo] = useState("");

  const doc = d.datos?.document;
  // GOS-210 · La respuesta del proveedor. El campo que exige la jurisdicción
  // sale de las REGLAS del servidor y no de una lista escrita acá: Colombia
  // pide el CUDS y Brasil la chave de acesso, y el día que eso cambie la
  // pantalla cambia sola.
  const reglas = useDatos(doc?.jurisdiction
    ? `/purchase-support/rules?jurisdiction=${doc.jurisdiction}` : null);
  const [resp, setResp] = useState({ provider_code: "", provider_doc_id: "",
    identificador: "", br_nfe_number: "", xml_ref: "", rechazo: "" });

  const accion = useCallback(async (path, body, exito) => {
    setObrando(true); setAviso(null);
    try {
      await apiFetch(path, { method: "POST", body });
      setAviso({ t: "ok", m: exito });
      d.recargar();
      onCambio?.();
    } catch (e) { setAviso({ t: "danger", m: e.message }); }
    finally { setObrando(false); }
  }, [d, onCambio]);

  if (d.cargando) return <Card><span style={{ opacity: .6 }}>Cargando…</span></Card>;
  if (!doc) return <Card tone="danger">No se encontró el documento.</Card>;

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <strong style={mono}>{doc.doc_number}</strong>
          <Chip tone="info">{doc.jurisdiction === "BR" ? "Brasil" : "Colombia"}</Chip>
          <Chip tone={TONO_ESTADO[doc.state] || "neutral"}>{doc.state}</Chip>
        </div>
        <Btn variant="ghost" onClick={onCerrar}>Cerrar</Btn>
      </div>

      {aviso && (
        <Card tone={aviso.t === "ok" ? "ok" : "danger"} compact style={{ marginTop: 10 }}>
          {aviso.m}
        </Card>
      )}

      <div style={{ marginTop: 12 }}><Integridad i={d.datos.integridad} /></div>

      <div style={{ marginTop: 12, display: "grid", gap: 4, fontSize: 13 }}>
        {[["Vendedor", doc.supplier_name],
          ["Identificación", `${doc.supplier_id_type || ""} ${doc.supplier_id || "—"}`],
          ["Fecha", fmtFecha(doc.issue_date)],
          ["Por qué no factura", doc.exemption_reason],
          ["Estado (UF)", doc.br_uf], ["CFOP", doc.br_cfop],
          ["Inscrição estadual", doc.supplier_state_reg],
          ["Subtotal", plata(doc.subtotal, doc.currency)],
          ["Impuestos", plata(doc.taxes, doc.currency)],
          ["Retenciones", plata(doc.withholdings, doc.currency)],
          ["Total", plata(doc.total, doc.currency)],
          // Los identificadores que devuelve el proveedor. GOS no los genera.
          ["CUDS", doc.cuds], ["Chave de acesso", doc.br_access_key],
          ["NF-e", doc.br_nfe_number],
          ["Motivo del rechazo", doc.rejection_reason],
          ["Motivo de la anulación", doc.annulled_reason]]
          .filter(([, v]) => v !== null && v !== undefined && v !== "")
          .map(([k, v]) => (
            <div key={k} style={{ display: "flex", gap: 10,
                                  borderBottom: "1px solid var(--line)", padding: "4px 0" }}>
              <span style={{ minWidth: 170, color: "var(--muted)", fontSize: 12 }}>{k}</span>
              <span style={{ wordBreak: "break-word" }}>{String(v)}</span>
            </div>
          ))}
      </div>

      {(d.datos.lines ?? []).length > 0 && (
        <div style={{ marginTop: 12 }}>
          <Table head={["#", "Qué", "Cantidad", "Unidad", "Precio", "Total"]}>
            {d.datos.lines.map(l => (
              <tr key={l.id}>
                <td style={{ padding: "8px 13px" }}>{l.sequence}</td>
                <td style={{ padding: "8px 13px" }}>{l.description}</td>
                <td style={{ padding: "8px 13px" }}>{l.quantity}</td>
                <td style={{ padding: "8px 13px" }}>{l.uom}</td>
                <td style={{ padding: "8px 13px" }}>{plata(l.unit_price, doc.currency)}</td>
                <td style={{ padding: "8px 13px" }}>{plata(l.line_total, doc.currency)}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}

      {/* Las acciones dependen del estado. Mostrar un botón que el servidor va a
          rechazar es peor que no mostrarlo: enseña que el sistema falla. */}
      <div style={{ marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap" }}>
        {doc.state === "BORRADOR" && (
          <Btn variant="primary" disabled={obrando}
               onClick={() => accion(`/purchase-support/${id}/send`, {},
                 "Enviado. Cuando el proveedor responda, se registra su identificador.")}>
            Enviar al proveedor
          </Btn>
        )}
        {doc.state === "RECHAZADO" && (
          <span style={{ fontSize: 12.5, color: "var(--muted)" }}>
            Corrija lo que indicó el proveedor y vuélvalo a borrador para reenviarlo.
          </span>
        )}
      </div>

      {/* ─── GOS-210 · LA RESPUESTA DEL PROVEEDOR ───────────────────────────
          `POST /:id/provider-response` existía sin pantalla: el documento se
          podía enviar y NO había dónde registrar lo que el proveedor contestó,
          así que todo soporte enviado se quedaba ENVIADO para siempre. Un
          documento soporte que nunca llega a ACEPTADO no sustenta la deducción
          que existe para sustentar.

          El identificador que se pide sale de la REGLA del servidor —CUDS en
          Colombia, chave de acesso en Brasil— porque aceptar sin él dejaría un
          documento que dice estar aceptado y no lo puede probar. */}
      {doc.state === "ENVIADO" && (() => {
        const regla = (reglas.datos?.reglas ?? [])
          .find(r => r.rule_code === "IDENTIFICADOR_FISCAL");
        const campo = regla?.requires_field || null;
        const esBrasil = campo === "br_access_key";
        return (
          <div style={{ marginTop: 16, paddingTop: 12,
                        borderTop: "1px solid var(--line)", display: "grid",
                        gap: 9 }}>
            <strong style={{ fontSize: 13 }}>Respuesta del proveedor</strong>
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--muted)" }}>
              GOS no genera el identificador fiscal: lo <strong>recibe y lo
              guarda</strong>. Mientras el documento siga en ENVIADO no sustenta
              ninguna deducción.
            </p>

            <div style={{ display: "grid", gap: 9,
                          gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
              <Field label="Proveedor tecnológico"
                     hint="Quién transmitió, para poder reclamarle.">
                <input style={inp} value={resp.provider_code} disabled={obrando}
                  onChange={e => setResp(r => ({ ...r, provider_code: e.target.value }))} />
              </Field>
              <Field label="Identificador del proveedor"
                     hint="El número con el que ÉL lo identifica.">
                <input style={inp} value={resp.provider_doc_id} disabled={obrando}
                  onChange={e => setResp(r => ({ ...r, provider_doc_id: e.target.value }))} />
              </Field>
              <Field
                label={regla
                  ? `${regla.rule_value} * (lo exige ${doc.jurisdiction})`
                  : "Identificador fiscal"}
                hint={regla
                  ? "Sin él, un documento ACEPTADO dice estar aceptado y no lo puede probar."
                  : "Esta jurisdicción no tiene regla de identificador cargada."}>
                <input style={inp} value={resp.identificador} disabled={obrando}
                  onChange={e => setResp(r => ({ ...r, identificador: e.target.value }))} />
              </Field>
              {esBrasil && (
                <Field label="Número de la NF-e">
                  <input style={inp} value={resp.br_nfe_number} disabled={obrando}
                    onChange={e => setResp(r => ({ ...r, br_nfe_number: e.target.value }))} />
                </Field>
              )}
              <Field label="Referencia del XML"
                     hint="Dónde quedó el archivo que devolvió el proveedor.">
                <input style={inp} value={resp.xml_ref} disabled={obrando}
                  onChange={e => setResp(r => ({ ...r, xml_ref: e.target.value }))} />
              </Field>
            </div>

            <div>
              <Btn variant="primary"
                   disabled={obrando || (!!campo && !resp.identificador.trim())}
                   onClick={() => accion(`/purchase-support/${id}/provider-response`,
                     { accepted: true,
                       provider_code: resp.provider_code.trim() || null,
                       provider_doc_id: resp.provider_doc_id.trim() || null,
                       ...(campo === "cuds" ? { cuds: resp.identificador.trim() } : {}),
                       ...(esBrasil ? { br_access_key: resp.identificador.trim(),
                                        br_nfe_number: resp.br_nfe_number.trim() || null } : {}),
                       xml_ref: resp.xml_ref.trim() || null },
                     "Aceptado. El identificador fiscal queda guardado.")}>
                Registrar la aceptación
              </Btn>
            </div>

            <Field label="O el proveedor lo rechazó, porque…"
                   hint="Un rechazo sin motivo deja a quien lo emitió sin saber qué corregir, y vuelve a enviar lo mismo.">
              <input style={inp} value={resp.rechazo} disabled={obrando}
                onChange={e => setResp(r => ({ ...r, rechazo: e.target.value }))} />
            </Field>
            <div>
              <Btn variant="danger" disabled={obrando || !resp.rechazo.trim()}
                   onClick={() => accion(`/purchase-support/${id}/provider-response`,
                     { accepted: false,
                       rejection_reason: resp.rechazo.trim(),
                       provider_code: resp.provider_code.trim() || null,
                       provider_doc_id: resp.provider_doc_id.trim() || null },
                     "Rechazo registrado. Corrija y vuélvalo a borrador para reenviarlo.")}>
                Registrar el rechazo
              </Btn>
            </div>
          </div>
        );
      })()}

      {/* Anular pide motivo, siempre: es el documento con el que se defiende una
          deducción. */}
      {doc.state !== "ANULADO" && (
        <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--line)",
                      display: "grid", gap: 9 }}>
          <Field label="Anular este soporte, porque…"
                 hint="Sin motivo no se anula: es el documento con el que se defiende una deducción.">
            <input style={inp} value={motivo} disabled={obrando}
                   onChange={e => setMotivo(e.target.value)} />
          </Field>
          <div>
            <Btn variant="danger" disabled={obrando || !motivo.trim()}
                 onClick={() => accion(`/purchase-support/${id}/annul`,
                   { reason: motivo.trim() }, "Anulado. El motivo queda registrado.")}>
              Anular
            </Btn>
          </div>
        </div>
      )}

      {/* GOS-180 · Los soportes del documento. El endpoint existía y ninguna
          pantalla podía llamarlo, porque el ayudante de red convertía todo a
          JSON y un archivo no viaja como JSON. */}
      <div style={{ marginTop: 16 }}>
        <Adjuntos
          prefijo="purchase-support"
          documentId={id}
          onCargado={() => { d.recargar(); onCambio?.(); }} />
      </div>

      {(d.datos.events ?? []).length > 0 && (
        <div style={{ marginTop: 16 }}>
          <strong style={{ fontSize: 13 }}>Historia del documento</strong>
          <div style={{ marginTop: 6, display: "grid", gap: 4 }}>
            {d.datos.events.map(e => (
              <div key={e.id} style={{ fontSize: 12, color: "var(--muted)" }}>
                <span style={mono}>{e.event_kind}</span>
                {e.from_state && ` · ${e.from_state} → ${e.to_state}`}
                {` · ${e.occurred_at}`}
                {e.detail && ` · ${e.detail}`}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* El soporte de una compra de ganado necesita firma de quien la hizo:
          la celda es la misma de todo el ERP, no una copia. */}
      <div style={{ marginTop: 16 }}>
        <CeldaDeFirma entityType="dsc_document" entityId={doc.id}
                      titulo="Firma del soporte"
                      cargo="Responsable de Compras" />
      </div>
    </Card>
  );
}

// ─── El panel ───────────────────────────────────────────────────────────────

export function PurchaseSupportPanel() {
  const lista = useDatos("/purchase-support?limit=100");
  const reglas = useDatos("/purchase-support/rules");
  const [emitiendo, setEmitiendo] = useState(false);
  const [abierto, setAbierto] = useState(null);
  const [aviso, setAviso] = useState(null);

  const docs = lista.datos?.documents ?? [];
  const sinSoporte = docs.filter(d => d.state === "BORRADOR").length;

  return (
    <PanelShell
      titulo="Soportes de Compra" mitico="DEMÉTER"
      subtitulo="Diosa de la agricultura y la cosecha. El documento sin el cual la compra de ganado a un productor que no factura no es deducible: en Colombia el documento soporte, en Brasil la nota fiscal de entrada."
      cargando={lista.cargando} error={lista.error}
      acciones={!emitiendo && (
        <Btn variant="primary" onClick={() => { setEmitiendo(true); setAviso(null); }}>
          Emitir soporte
        </Btn>
      )}
      onRecargar={() => { lista.recargar(); reglas.recargar(); setAbierto(null); }}
    >
      {aviso && <Card tone={aviso.t === "ok" ? "ok" : "warn"}>{aviso.m}</Card>}

      {emitiendo && (
        <Emitir reglas={reglas.datos?.reglas ?? []}
                onCancelar={() => setEmitiendo(false)}
                onEmitido={(r) => {
                  setEmitiendo(false);
                  lista.recargar();
                  setAbierto(r.id);
                  setAviso({ t: r.aviso ? "warn" : "ok",
                             m: r.deduplicada
                               ? `Este formulario ya se había enviado: se abre el ` +
                                 `documento ${r.doc_number} que creó, en lugar de ` +
                                 `emitir otro.`
                               : `Emitido ${r.doc_number}.` + (r.aviso ? ` ${r.aviso}` : "") });
                }} />
      )}

      {abierto && (
        <Detalle id={abierto} onCerrar={() => setAbierto(null)}
                 onCambio={() => lista.recargar()} />
      )}

      <Card tone={sinSoporte ? "warn" : "surface"}>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Soportes emitidos</strong>
          {sinSoporte > 0 && (
            <Chip tone="warn">
              {sinSoporte} sin enviar al proveedor
            </Chip>
          )}
        </div>
        {/* Un borrador no sirve de soporte: hasta que la autoridad no lo acepte,
            la compra no está respaldada. Decirlo acá evita que alguien crea que
            con emitirlo ya terminó. */}
        {sinSoporte > 0 && (
          <p style={{ margin: "6px 0 0", fontSize: 12.5 }}>
            Un borrador todavía no respalda la compra: hasta que el proveedor lo
            transmita y la autoridad lo acepte, esa compra no tiene soporte.
          </p>
        )}

        <div style={{ marginTop: 12 }}>
          {docs.length === 0
            ? <Empty icon="○" title="Sin soportes emitidos"
                     hint="Cada compra a un productor que no factura necesita el suyo." />
            : (
              <Table head={["Número", "País", "Vendedor", "Fecha", "Total", "Estado", ""]}>
                {docs.map(d => (
                  <tr key={d.id}>
                    <td style={{ padding: "8px 13px", ...mono }}>{d.doc_number}</td>
                    <td style={{ padding: "8px 13px" }}>
                      {d.jurisdiction === "BR" ? "Brasil" : "Colombia"}
                    </td>
                    <td style={{ padding: "8px 13px" }}>{d.supplier_name}</td>
                    <td style={{ padding: "8px 13px" }}>{fmtFecha(d.issue_date)}</td>
                    <td style={{ padding: "8px 13px" }}>{plata(d.total, d.currency)}</td>
                    <td style={{ padding: "8px 13px" }}>
                      <Chip tone={TONO_ESTADO[d.state] || "neutral"}>{d.state}</Chip>
                    </td>
                    <td style={{ padding: "8px 13px" }}>
                      <Btn onClick={() => setAbierto(d.id)}>Abrir</Btn>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
        </div>
      </Card>
    </PanelShell>
  );
}

export default PurchaseSupportPanel;
