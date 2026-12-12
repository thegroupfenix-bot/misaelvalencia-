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
  // GOS-96 · «Así no emitimos factura final para los anticipos: emitimos
  // proforma» (respuesta 17).
  const [proposito, setProposito] = useState("VENTA");
  const [idioma, setIdioma] = useState("es");
  const [moneda, setMoneda] = useState("USD");
  const [entidad, setEntidad] = useState("");
  const [cliente, setCliente] = useState("");
  const [incoterm, setIncoterm] = useState("");
  const [flete, setFlete] = useState("");
  const [lineas, setLineas] = useState([linaNueva()]);
  // GOS-95 · «Debe permitir agregar información del proyecto: textos, cifras,
  // valores» (respuesta 17). La lista arranca VACÍA y no con un campo en
  // blanco: la mayoría de las proformas son de una venta normal y no tienen
  // proyecto, y un campo vacío en pantalla parece algo que hay que llenar.
  const [proyecto, setProyecto] = useState("");
  const [campos, setCampos] = useState([]);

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
  // Los campos de proyecto se revisan acá por lo mismo que las líneas: que lo
  // que falta se vea antes de pulsar guardar y no en el error del servidor.
  campos.forEach((c, i) => {
    if (!String(c.label).trim()) {
      problemas.push(`El campo ${i + 1} del proyecto necesita etiqueta: un número ` +
                     `suelto en la proforma no dice de qué es.`);
    }
    if (!String(c.value).trim()) {
      problemas.push(`El campo ${i + 1} del proyecto («${c.label || "sin etiqueta"}») está vacío.`);
    } else if (c.kind === "VALOR" && dinero.aMenores(c.value, moneda) === null) {
      problemas.push(`El valor del campo ${i + 1} («${c.label}») no se puede leer como importe.`);
    }
  });
  // El anticipo se cobra con proforma: es la respuesta 17, y se avisa acá en
  // lugar de dejar que el servidor lo rechace después de llenar el formulario.
  if (proposito === "ANTICIPO" && tipo !== "PROFORMA") {
    problemas.push(
      "Un anticipo se cobra con proforma, no con factura comercial: para los " +
      "anticipos no se emite factura final. Cambie el tipo a proforma, o el " +
      "propósito a venta si esto no es un anticipo.");
  }
  if (!entidad) problemas.push("Falta la entidad legal que emite.");
  if (!cliente) problemas.push("Falta el cliente.");

  async function guardar() {
    await correr(() => api.createCommercialDoc({
      document_type: tipo,
      purpose: proposito,
      language: idioma,
      currency_code: moneda,
      legal_entity_id: Number(entidad),
      client_id: Number(cliente),
      incoterm: incoterm || undefined,
      freight_minor: fleteMenores,
      project_name: proyecto.trim() || undefined,
      // El importe de un VALOR se manda en unidades menores ENTERAS, igual que
      // el precio de cada línea y que el flete. No es un detalle de forma: si
      // se mandara el texto, el servidor lo leería con SU lector y la pantalla
      // con el suyo, y los dos no coinciden —«12.500» en dólares es 12.500,00
      // acá y 12,50 allá—. Un lector, una cifra.
      //
      // Una CIFRA sí va como texto: no es dinero, no tiene exponente, y es lo
      // mismo que ya hace la cantidad de cada línea.
      project_fields: campos.length
        ? campos.map(c => c.kind === "VALOR"
            ? { label: c.label.trim(), kind: c.kind,
                amount_minor: dinero.aMenores(c.value, moneda), currency_code: moneda }
            : { label: c.label.trim(), kind: c.kind, value: c.value })
        : undefined,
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
    setProyecto(""); setCampos([]); setProposito("VENTA");
  }

  const cols = [
    ["document_number", "Número", (v) => v || <Chip tone="neutral" mono>sin numerar</Chip>],
    ["document_type", "Tipo", (v) => (TIPOS.find(t => t[0] === v) || [, v])[1]],
    // Solo se marca lo que NO es una venta normal: una columna que dice
    // «venta» en todas las filas no informa, estorba.
    ["purpose", "", (v) => v && v !== "VENTA"
      ? <Chip tone="info">{v === "ANTICIPO" ? "anticipo" : "saldo"}</Chip> : null],
    ["client_name", "Cliente"],
    ["legal_name", "Emite"],
    ["currency_code", "Moneda"],
    ["total_minor", "Total", (v, f) => dinero.formatear(v, f.currency_code)],
    // ─── GOS-96 · ENCONTRADO DE PASO: LA PANTALLA LEÍA UN CAMPO QUE NO EXISTE ──
    //
    // Se llamaba `status`, y la API nunca devuelve ese nombre: la columna es
    // `lifecycle_status`. Las consecuencias no eran cosméticas:
    //
    //   · Esta columna mostraba una etiqueta VACÍA en todas las filas.
    //   · En el detalle, la comparación con "DRAFT" nunca era cierta, así que
    //     EL BOTÓN DE EMITIR NO APARECÍA NUNCA. Un documento comercial no se
    //     podía emitir desde la pantalla.
    //   · Y la comparación con "CANCELLED" era siempre cierta, así que ofrecía
    //     anular un documento ya anulado.
    //
    // Lo encontré porque mi propia prueba del anticipo afirma
    // `lifecycle_status` sobre la respuesta de la API, y al venir a la pantalla
    // vi que acá se leía otro nombre. Un campo mal nombrado en JavaScript no
    // falla: da `undefined`, y la pantalla se comporta como si el dato no
    // aplicara.
    ["lifecycle_status", "Estado", (v) => (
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
            <Field label="Para qué se emite">
              {/* El propósito es lo que distingue un anticipo de una venta, y
                  antes no existía: nada impedía cobrar el anticipo con una
                  factura comercial. El servidor lo rechaza; la pantalla lo
                  avisa antes para que nadie llegue al error. */}
              <select style={inputEstilo} value={proposito} disabled={obrando}
                      onChange={e => setProposito(e.target.value)}>
                <option value="VENTA">Venta</option>
                <option value="ANTICIPO">Anticipo</option>
                <option value="SALDO">Saldo</option>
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

          {/* ─── GOS-95 · Información del proyecto ──────────────────────────
              > «Adicional debe permitir agregar información del proyecto:
              >  textos, cifras, valores.» (respuesta 17)

              Tres CLASES y no tres casillas fijas: el dueño dijo «agregar», y
              con casillas fijas el día que hagan falta cuatro datos alguien
              mete dos en el mismo campo separados por una barra.

              La diferencia entre CIFRA y VALOR no es decorativa: un VALOR es
              dinero y el servidor lo guarda en unidades menores con su moneda;
              una CIFRA —toneladas, contenedores, días— no pasa por el
              exponente de ninguna moneda, que la redondearía. */}
          <h4 style={{ margin: "16px 0 8px", fontSize: 14 }}>Información del proyecto</h4>
          <Field label="Nombre del proyecto" style={{ maxWidth: 420 }}>
            <input style={inputEstilo} value={proyecto} disabled={obrando}
                   placeholder="Planta de alimentos Barranquilla"
                   onChange={e => setProyecto(e.target.value)} />
          </Field>

          {campos.map((c, i) => (
            <Card key={i} compact style={{ marginTop: 8 }}>
              <div style={{ display: "grid", gap: 8,
                            gridTemplateColumns: "minmax(140px, 1fr) minmax(130px, 170px) minmax(140px, 1fr) auto",
                            alignItems: "end" }}>
                <Field label="Etiqueta">
                  <input style={inputEstilo} value={c.label} disabled={obrando}
                         placeholder="Alcance"
                         onChange={e => cambiarCampo(i, "label", e.target.value)} />
                </Field>
                <Field label="Clase">
                  <select style={inputEstilo} value={c.kind} disabled={obrando}
                          onChange={e => cambiarCampo(i, "kind", e.target.value)}>
                    <option value="TEXTO">Texto</option>
                    <option value="CIFRA">Cifra</option>
                    <option value="VALOR">Valor ({moneda})</option>
                  </select>
                </Field>
                <Field label={c.kind === "VALOR" ? `Importe (${moneda})`
                            : c.kind === "CIFRA" ? "Cifra" : "Texto"}>
                  <input style={inputEstilo} value={c.value} disabled={obrando}
                         placeholder={c.kind === "VALOR" ? "1.250,50"
                                    : c.kind === "CIFRA" ? "12500,75" : "Suministro FOB Cartagena"}
                         onChange={e => cambiarCampo(i, "value", e.target.value)} />
                </Field>
                <Btn disabled={obrando}
                     onClick={() => setCampos(cs => cs.filter((_, j) => j !== i))}>
                  Quitar
                </Btn>
              </div>
            </Card>
          ))}

          <div style={{ marginTop: 8 }}>
            <Btn disabled={obrando}
                 onClick={() => setCampos(cs => [...cs, { label: "", kind: "TEXTO", value: "" }])}>
              Agregar dato del proyecto
            </Btn>
          </div>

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
            <Chip tone="neutral" mono>estado {detalle.lifecycle_status}</Chip>
          </div>

          {/* GOS-310 · EL AVISO FISCAL, que se calculaba y no se mostraba.
              De los cuatro campos del membrete que la ruta devolvía y nadie
              leía, éste es el único cuya ausencia INVIERTE el sentido: un
              documento que no dice «no reemplaza una factura electrónica» es
              exactamente el que el cliente archiva creyendo que sí. */}
          {detalle.fiscal_notice && (
            <Card compact tone="neutral" style={{ marginTop: 12 }}>
              <strong style={{ fontSize: 13.5 }}>Qué es este documento</strong>
              <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
                {detalle.fiscal_notice}
              </p>
            </Card>
          )}

          {/* GOS-310 · EL MEMBRETE, y lo que le falta.
              Medido el día del arreglo: las TRES sedes del grupo tenían cinco
              de los seis campos en nulo —sin NIT, sin dirección, sin teléfono,
              sin régimen y sin resolución de facturación—. El servicio lo
              nombraba campo por campo y la frase moría en la respuesta, así que
              quien emitía no tenía forma de enterarse.

              No se rellena con datos inventados: un membrete con un teléfono
              inventado es peor que uno incompleto, porque el incompleto se nota
              y se corrige y el inventado se imprime y se manda al cliente. */}
          {detalle.membrete && (
            <Card compact
                  tone={(detalle.membrete_incompleto ?? []).length ? "warn" : "neutral"}
                  style={{ marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "baseline",
                            gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 13.5 }}>Membrete del emisor</strong>
                {/* El ORIGEN no es un detalle: para un documento emitido el
                    membrete está CONGELADO como estaba ese día, y para un
                    borrador es el de la sede hoy. Mostrarlos sin distinguirlos
                    haría creer que un documento viejo tiene los datos nuevos. */}
                <Chip tone="neutral" mono>
                  {detalle.membrete.origen === "EMISION"
                    ? "congelado el día de la emisión"
                    : "el de la sede hoy"}
                </Chip>
              </div>

              <div style={{ marginTop: 8, display: "grid", gap: 4, fontSize: 12.5,
                            gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
                {[["legal_name", "Razón social"], ["tax_id", "NIT"],
                  ["address", "Dirección"], ["city", "Ciudad"],
                  ["phone", "Teléfono"], ["email", "Correo"],
                  ["tax_regime", "Régimen"],
                  ["billing_authorization", "Resolución de facturación"],
                  ["zone_code", "Zona"]].map(([k, etiqueta]) => (
                  <div key={k}>
                    <span style={{ color: "var(--muted)" }}>{etiqueta}: </span>
                    {detalle.membrete[k] || <em style={{ opacity: 0.7 }}>falta</em>}
                  </div>
                ))}
              </div>

              {(detalle.membrete_incompleto ?? []).length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <strong style={{ fontSize: 13 }}>
                    Le faltan {detalle.membrete_incompleto.length} dato(s):
                    {" "}{detalle.membrete_incompleto.join(", ")}
                  </strong>
                  {/* La frase del servidor va COMPLETA, no resumida acá: dice
                      dónde se completa y por qué no se rellena solo. */}
                  <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
                    {detalle.aviso_membrete}
                  </p>
                </div>
              )}
            </Card>
          )}

          {/* GOS-112 · El aviso de total cero, donde se ve antes de emitir.
              Un total cero es legítimo para una muestra sin valor comercial y
              es un precio mal capturado en cualquier otro caso, así que la
              pantalla lo dice en vez de decidirlo. */}
          {detalle.aviso_total_cero && (
            <Card compact tone="warn" style={{ marginTop: 12 }}>
              <strong style={{ fontSize: 13.5 }}>Total cero</strong>
              <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
                {detalle.aviso_total_cero}
              </p>
            </Card>
          )}

          {/* GOS-95 · La información del proyecto se MUESTRA, y no solo se
              guarda. Un dato que se captura y no se vuelve a ver es un dato que
              nadie va a volver a escribir: el valor de pedirlo está en que
              salga en la proforma que el cliente recibe. */}
          {(detalle.project_name || (detalle.project_fields ?? []).length > 0) && (
            <Card compact style={{ marginTop: 12 }}>
              <strong style={{ fontSize: 13.5 }}>
                {detalle.project_name || "Información del proyecto"}
              </strong>
              <div style={{ marginTop: 8, display: "grid", gap: 4, fontSize: 13 }}>
                {(detalle.project_fields ?? []).map(f => (
                  <div key={f.field_no} style={{ display: "flex", gap: 10,
                        borderBottom: "1px solid var(--line)", padding: "4px 0" }}>
                    <span style={{ minWidth: 180, color: "var(--muted)", fontSize: 12 }}>
                      {f.label}
                    </span>
                    <span style={{ wordBreak: "break-word" }}>
                      {f.kind === "VALOR"
                        ? dinero.formatear(f.amount_minor, f.currency_code)
                        : f.kind === "CIFRA" ? f.number_value : f.text_value}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {detalle.lifecycle_status === "DRAFT" && (
            <div style={{ marginTop: 14, display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Btn variant="primary" disabled={obrando}
                   onClick={() => correr(() => api.issueCommercialDoc(detalle.id),
                                         "Documento emitido y numerado.")
                     .then(() => setDetalle(null))}>
                Emitir y numerar
              </Btn>
            </div>
          )}

          {detalle.lifecycle_status !== "CANCELLED" && (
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

  function cambiarCampo(i, campo, valor) {
    setCampos(cs => cs.map((c, j) => (j === i ? { ...c, [campo]: valor } : c)));
  }

  function cambiar(i, campo, valor) {
    setLineas(ls => ls.map((l, j) => (j === i ? { ...l, [campo]: valor } : l)));
  }
}
