// GOS-57 · La pantalla del motor de documentos comerciales.
//
// EL DEFECTO QUE CIERRA
//
// Siete endpoints de `/finance` —entes jurídicos, documentos comerciales,
// emisión y anulación— existían, estaban probados a fondo por
// `tests/func2-captura-cruzada.test.js`, y NINGUNA pantalla los llamaba. Un
// motor de dinero completo al que no se podía llegar desde la aplicación.
//
// Y la lista de excepciones del detector de paneles lo excusaba diciendo que
// «los documentos comerciales se crean desde el motor comercial, que es otro
// panel». Era falso: `grep` de `commercial-document` sobre todo el frontend
// daba cero. Un motivo equivocado en una lista de excepciones no la hace crecer,
// la hace MENTIR, y nadie la revisa porque parece justificada.
//
// LO QUE ESTA PANTALLA NO HACE, A PROPÓSITO
//
// No calcula el total de la línea para mandarlo. Lo calcula para MOSTRARLO.
//
// El servidor recalcula y rechaza si el cliente mandó otra cosa —es el defecto
// que `validateLines` cerró: antes aceptaba el total del navegador sin
// comprobar que fuera precio por cantidad, y un documento podía guardar un
// centavo con subtotal y total coherentes con la cifra falsa—. Mandar el total
// solo abre la posibilidad de que difiera por un redondeo y la petición se
// rechace sin que nadie entienda por qué.
//
// Así que el total se muestra para que la persona note un cero de más antes de
// guardar, y el que queda guardado es el del servidor.

import React, { useEffect, useState } from "react";
import { Card, Btn, Chip, Field, Empty } from "./ui/Kit.jsx";
import { PanelShell, Lista, fmtFecha } from "./ui/Panel.jsx";
import { AccionConMotivo, useAccion, inputEstilo } from "./ui/Acciones.jsx";
import * as dinero from "../money.js";
import { api } from "../api.js";

const TIPOS = [
  ["PROFORMA", "Proforma"],
  ["COMMERCIAL_INVOICE", "Factura comercial"],
];

// Los incoterms los valida el servidor contra su propia lista. Acá se ofrecen
// los de uso real en GLV; si el servidor rechaza uno, lo dice con su lista.
const INCOTERMS = ["FOB", "CFR", "CIF", "FCA", "CPT", "CIP", "DAP", "DPU", "DDP", "EXW"];

const linaNueva = () => ({
  description: "", quantity: "", unit: "TON", precio: "",
  gross_weight_kg: "", net_weight_kg: "",
});

export function DocumentosComerciales() {
  const [docs, setDocs] = useState([]);
  const [entidades, setEntidades] = useState([]);
  const [clientes, setClientes] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  const [abriendo, setAbriendo] = useState(false);
  const [detalle, setDetalle] = useState(null);

  // El formulario.
  const [tipo, setTipo] = useState("PROFORMA");
  const [idioma, setIdioma] = useState("es");
  const [moneda, setMoneda] = useState("USD");
  const [entidad, setEntidad] = useState("");
  const [cliente, setCliente] = useState("");
  const [incoterm, setIncoterm] = useState("");
  const [flete, setFlete] = useState("");
  const [lineas, setLineas] = useState([linaNueva()]);

  const { obrando, correr, Aviso } = useAccion({ onHecho: () => cargar() });

  async function cargar() {
    setCargando(true); setError(null);
    try {
      // La tabla de monedas se pide ANTES de mostrar importes: sin ella el
      // módulo de dinero asume dos decimales y lo marca con un interrogante,
      // que es mejor que mostrar una cifra con autoridad que no se sostiene.
      await dinero.cargarMonedas((m, p) => api.getCurrencies());
      const [d, e, c] = await Promise.all([
        api.getCommercialDocs(),
        api.getLegalEntities(),
        api.getClients().catch(() => []),
      ]);
      setDocs(Array.isArray(d) ? d : (d?.documents ?? []));
      setEntidades(Array.isArray(e) ? e : []);
      setClientes(Array.isArray(c) ? c : []);
    } catch (e) {
      setError(e);
    } finally {
      setCargando(false);
    }
  }
  useEffect(() => { cargar(); }, []);

  const monedas = dinero.monedasConocidas();

  // Lo que la pantalla CREE que va a calcular el servidor. Si difiere de lo que
  // el servidor devuelve, el servidor manda.
  const lineasConTotal = lineas.map(l => {
    const precioMenores = dinero.aMenores(l.precio, moneda);
    const total = precioMenores === null ? null
      : dinero.totalDeLinea({ precioMenores, cantidad: l.quantity, moneda });
    return { ...l, precioMenores, total };
  });
  const subtotal = lineasConTotal.reduce((s, l) => s + (l.total ?? 0), 0);
  const fleteMenores = dinero.aMenores(flete, moneda) ?? 0;

  // Los avisos del formulario se calculan ACÁ y no se descubren al guardar: el
  // sistema ya tiene cerrado el defecto de pedir el motivo después del error.
  const problemas = [];
  lineasConTotal.forEach((l, i) => {
    if (!l.description.trim()) problemas.push(`La línea ${i + 1} necesita descripción.`);
    if (!String(l.quantity).trim()) problemas.push(`La línea ${i + 1} necesita cantidad.`);
    if (l.precioMenores === null) {
      problemas.push(`La línea ${i + 1} necesita un precio que se pueda leer.`);
    }
    const bruto = Number(l.gross_weight_kg), neto = Number(l.net_weight_kg);
    // El neto mayor que el bruto es física, no una regla de negocio: el bruto
    // incluye al neto. Es el defecto 32, y la aduana de destino compara los dos
    // como primera verificación.
    if (l.gross_weight_kg && l.net_weight_kg && neto > bruto) {
      problemas.push(
        `La línea ${i + 1} declara ${neto} kg netos sobre ${bruto} kg brutos. ` +
        `El neto no puede superar al bruto: la aduana de destino lo compara.`);
    }
  });
  if (!entidad) problemas.push("Falta la entidad legal que emite.");
  if (!cliente) problemas.push("Falta el cliente.");

  async function guardar() {
    await correr(() => api.createCommercialDoc({
      document_type: tipo,
      language: idioma,
      currency_code: moneda,
      legal_entity_id: Number(entidad),
      client_id: Number(cliente),
      incoterm: incoterm || undefined,
      freight_minor: fleteMenores,
      // El total de línea NO se manda: lo calcula el servidor. Mandarlo solo
      // abre la posibilidad de que difiera por redondeo.
      lines: lineasConTotal.map(l => ({
        description: l.description.trim(),
        quantity: String(l.quantity).replace(",", "."),
        unit: l.unit,
        unit_price_minor: l.precioMenores,
        gross_weight_kg: l.gross_weight_kg ? Number(l.gross_weight_kg) : undefined,
        net_weight_kg: l.net_weight_kg ? Number(l.net_weight_kg) : undefined,
      })),
    }), "Documento creado en borrador.");
    setAbriendo(false);
    setLineas([linaNueva()]);
  }

  const cols = [
    ["document_number", "Número", (v) => v || <Chip tone="neutral" mono>sin numerar</Chip>],
    ["document_type", "Tipo", (v) => (TIPOS.find(t => t[0] === v) || [, v])[1]],
    ["client_name", "Cliente"],
    ["legal_name", "Emite"],
    ["currency_code", "Moneda"],
    ["total_minor", "Total", (v, f) => dinero.formatear(v, f.currency_code)],
    ["status", "Estado", (v) => (
      <Chip tone={v === "ISSUED" ? "ok" : v === "CANCELLED" ? "danger" : "neutral"}>
        {v === "DRAFT" ? "borrador" : v === "ISSUED" ? "emitido" : v === "CANCELLED" ? "anulado" : v}
      </Chip>)],
    ["issued_at", "Emitido", fmtFecha],
  ];

  return (
    <PanelShell
      titulo="Documentos comerciales"
      subtitulo={"Proformas y facturas comerciales. Los importes se guardan en unidades " +
                 "menores enteras y el total de cada línea lo calcula el servidor."}
      cargando={cargando}
      error={error}
      onRecargar={cargar}
      acciones={
        <Btn variant="primary" disabled={obrando} onClick={() => setAbriendo(a => !a)}>
          {abriendo ? "Cerrar formulario" : "Nuevo documento"}
        </Btn>
      }
    >
      <Aviso />

      {abriendo && (
        <Card>
          <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>Nuevo documento</h3>

          <div style={{ display: "grid", gap: 10,
                        gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
            <Field label="Tipo">
              <select style={inputEstilo} value={tipo} disabled={obrando}
                      onChange={e => setTipo(e.target.value)}>
                {TIPOS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
              </select>
            </Field>
            <Field label="Idioma">
              <select style={inputEstilo} value={idioma} disabled={obrando}
                      onChange={e => setIdioma(e.target.value)}>
                <option value="es">Español</option>
                <option value="en">Inglés</option>
              </select>
            </Field>
            <Field label="Moneda">
              {/* Las monedas vienen del servidor, no escritas acá: una lista
                  copiada se separa de la que calcula. */}
              <select style={inputEstilo} value={moneda} disabled={obrando}
                      onChange={e => setMoneda(e.target.value)}>
                {monedas.length
                  ? monedas.map(m => <option key={m} value={m}>{m}</option>)
                  : <option value="USD">USD</option>}
              </select>
            </Field>
            <Field label="Entidad que emite">
              <select style={inputEstilo} value={entidad} disabled={obrando}
                      onChange={e => setEntidad(e.target.value)}>
                <option value="">Elija…</option>
                {entidades.map(e => (
                  <option key={e.id} value={e.id}>{e.legal_name} ({e.country_code})</option>
                ))}
              </select>
            </Field>
            <Field label="Cliente">
              <select style={inputEstilo} value={cliente} disabled={obrando}
                      onChange={e => setCliente(e.target.value)}>
                <option value="">Elija…</option>
                {clientes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Incoterm">
              <select style={inputEstilo} value={incoterm} disabled={obrando}
                      onChange={e => setIncoterm(e.target.value)}>
                <option value="">Sin incoterm</option>
                {INCOTERMS.map(i => <option key={i} value={i}>{i}</option>)}
              </select>
            </Field>
            <Field label={`Flete (${moneda})`}>
              <input style={inputEstilo} value={flete} disabled={obrando}
                     placeholder="0" onChange={e => setFlete(e.target.value)} />
            </Field>
          </div>

          <h4 style={{ margin: "16px 0 8px", fontSize: 14 }}>Líneas</h4>
          {lineasConTotal.map((l, i) => (
            <Card key={i} compact style={{ marginBottom: 8 }}>
              <div style={{ display: "grid", gap: 8,
                            gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
                <Field label="Descripción">
                  <input style={inputEstilo} value={l.description} disabled={obrando}
                         onChange={e => cambiar(i, "description", e.target.value)} />
                </Field>
                <Field label="Cantidad">
                  <input style={inputEstilo} value={l.quantity} disabled={obrando}
                         placeholder="25" onChange={e => cambiar(i, "quantity", e.target.value)} />
                </Field>
                <Field label="Unidad">
                  <input style={inputEstilo} value={l.unit} disabled={obrando}
                         onChange={e => cambiar(i, "unit", e.target.value)} />
                </Field>
                <Field label={`Precio unitario (${moneda})`}>
                  <input style={inputEstilo} value={l.precio} disabled={obrando}
                         placeholder="420,00"
                         onChange={e => cambiar(i, "precio", e.target.value)} />
                </Field>
                <Field label="Bruto kg">
                  <input style={inputEstilo} value={l.gross_weight_kg} disabled={obrando}
                         onChange={e => cambiar(i, "gross_weight_kg", e.target.value)} />
                </Field>
                <Field label="Neto kg">
                  <input style={inputEstilo} value={l.net_weight_kg} disabled={obrando}
                         onChange={e => cambiar(i, "net_weight_kg", e.target.value)} />
                </Field>
              </div>
              <div style={{ marginTop: 8, display: "flex", gap: 10, alignItems: "center",
                            flexWrap: "wrap" }}>
                {/* El total se MUESTRA, no se manda: es para que la persona vea
                    un cero de más antes de guardar. */}
                <Chip tone={l.total === null ? "warn" : "info"} mono>
                  {l.total === null ? "precio ilegible"
                    : `total ${dinero.formatear(l.total, moneda)}`}
                </Chip>
                {lineas.length > 1 && (
                  <Btn disabled={obrando}
                       onClick={() => setLineas(ls => ls.filter((_, j) => j !== i))}>
                    Quitar línea
                  </Btn>
                )}
              </div>
            </Card>
          ))}

          <Btn disabled={obrando} onClick={() => setLineas(ls => [...ls, linaNueva()])}>
            Agregar línea
          </Btn>

          <div style={{ marginTop: 14, display: "flex", gap: 10, alignItems: "center",
                        flexWrap: "wrap" }}>
            <Chip tone="info" mono>subtotal {dinero.formatear(subtotal, moneda)}</Chip>
            <Chip tone="info" mono>flete {dinero.formatear(fleteMenores, moneda)}</Chip>
            <Chip tone="neutral" mono>
              total previsto {dinero.formatear(subtotal + fleteMenores, moneda)}
            </Chip>
          </div>

          {/* Los problemas se muestran ANTES de intentar guardar. El sistema ya
              tiene cerrado el defecto de pedir lo que falta después del error. */}
          {problemas.length > 0 && (
            <Card tone="warn" compact style={{ marginTop: 12 }}>
              <strong>Falta esto para poder guardar</strong>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 13 }}>
                {problemas.map((p, i) => <li key={i}>{p}</li>)}
              </ul>
            </Card>
          )}

          <div style={{ marginTop: 14 }}>
            <Btn variant="primary" disabled={obrando || problemas.length > 0}
                 onClick={guardar}>
              {obrando ? "Guardando…" : "Crear en borrador"}
            </Btn>
          </div>
        </Card>
      )}

      <Lista
        filas={docs}
        cols={cols}
        onFila={(f) => setDetalle(f)}
        vacio={{ title: "Sin documentos comerciales",
                 hint: "Una proforma o una factura comercial se crea con el botón de arriba." }}
      />

      {detalle && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between",
                        alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15 }}>
                {detalle.document_number || "Documento sin numerar"}
              </h3>
              <p style={{ margin: "4px 0 0", fontSize: 13, opacity: 0.75 }}>
                {detalle.client_name} · {detalle.legal_name} · {detalle.currency_code}
              </p>
            </div>
            <Btn onClick={() => setDetalle(null)}>Cerrar</Btn>
          </div>

          <div style={{ marginTop: 12, display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Chip tone="info" mono>
              total {dinero.formatear(detalle.total_minor, detalle.currency_code)}
            </Chip>
            <Chip tone="neutral" mono>estado {detalle.status}</Chip>
          </div>

          {detalle.status === "DRAFT" && (
            <div style={{ marginTop: 14, display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Btn variant="primary" disabled={obrando}
                   onClick={() => correr(() => api.issueCommercialDoc(detalle.id),
                                         "Documento emitido y numerado.")
                     .then(() => setDetalle(null))}>
                Emitir y numerar
              </Btn>
            </div>
          )}

          {detalle.status !== "CANCELLED" && (
            // Anular exige motivo, y se pide ANTES de intentar.
            <div style={{ marginTop: 12 }}>
              <AccionConMotivo
                titulo="Anular el documento"
                hint={"Un documento emitido y anulado conserva su número: el consecutivo " +
                      "no se reutiliza, y el motivo queda en el expediente."}
                etiqueta="Anular"
                obrando={obrando}
                onConfirmar={(motivo) =>
                  correr(() => api.cancelCommercialDoc(detalle.id, motivo), "Documento anulado.")
                    .then(() => setDetalle(null))}
              />
            </div>
          )}
        </Card>
      )}
    </PanelShell>
  );

  function cambiar(i, campo, valor) {
    setLineas(ls => ls.map((l, j) => (j === i ? { ...l, [campo]: valor } : l)));
  }
}
