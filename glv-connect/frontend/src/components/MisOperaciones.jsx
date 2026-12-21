import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";

// GOS-525 · Mis operaciones — lo que el cliente ve de lo suyo.
//
// LO QUE EL DUEÑO PIDIÓ DE ESTA PANTALLA, de su mensaje:
//
//   «Verá sus operaciones, contratos, BL o documento equivalente si lo hay —no
//    es obligatorio—, lista de empaque, certificados de SGS o similar,
//    fotografías, videos, facturas, recibos, soportes, descargue confirmado,
//    toneladas o unidad de medida, comunicaciones, documentos de aduanas, ICA,
//    INVIMA. Cada operación es diferente, por eso los requisitos solo aplican a
//    cada operación. […] El módulo deberá ser visualmente entendible, utilizar
//    idioma en primera persona, NO DEJAR TEXTOS DE "SI POSIBLE MAÑANA LO
//    TERMINEMOS" —cosas así—, deberá ser explicativo y entendible, manejará
//    idiomas.»
//
// ─── TRES DECISIONES QUE VIENEN DE ESA FRASE ────────────────────────────────
//
// PRIMERA PERSONA, de verdad. No «Operaciones del cliente» sino «Mis
// operaciones»; no «No hay documentos» sino «Todavía no tengo documentos
// cargados en esta operación». El cliente está mirando LO SUYO, y el sistema le
// habla a él y no sobre él.
//
// NINGÚN TEXTO DE OBRA EN CURSO. No hay «próximamente», ni «en construcción»,
// ni una pestaña que no haga nada. Un bloque que todavía no puede traer datos
// —aduanas— dice POR QUÉ no los trae, que es distinto de prometer que algún día
// los traerá.
//
// UN VACÍO SIEMPRE DICE SU MOTIVO. «No aplica a esta operación» y «todavía no
// llega» son dos cosas opuestas para quien está esperando un embarque: una
// significa que no tiene nada que esperar y la otra que sí. Un vacío mudo se
// lee como un pendiente, y un pendiente falso en un portal de clientes termina
// en una llamada preguntando por un documento que nunca iba a existir.

// ─── IDIOMAS ────────────────────────────────────────────────────────────────
//
// Español e inglés completos, no un armazón con un idioma adentro. GLV vende a
// la zona MENA, al Golfo Pérsico y a China: un portal que solo habla español
// deja al comprador leyendo un tablero que no entiende.
//
// Cada texto está en los dos. Si mañana falta uno, cae al español y se ve —no
// se rellena con la clave, que es como se publican pantallas con «portal.dossier.title»
// impreso en la cara.
const T = {
  es: {
    mis_operaciones: "Mis operaciones",
    intro: "Acá está cada operación que tengo con GLV. Entro a una para ver sus documentos, sus pesos y en qué va.",
    sin_operaciones: "Todavía no tengo operaciones registradas. Cuando GLV abra la primera, la veo acá.",
    cargando: "Cargando mis operaciones…",
    reintentar: "Reintentar",
    error: "No pude cargar mis operaciones.",
    volver: "← Volver a mis operaciones",
    etapa: "Etapa",
    estado: "Estado",
    producto: "Producto",
    cantidad: "Cantidad",
    ruta: "Ruta",
    buque: "Buque",
    bl: "BL",
    incoterm: "Incoterm",
    abierta: "Abierta el",
    cerrada: "Cerrada el",
    ver: "Ver mi expediente",
    pesos: "Mis pesos",
    declarado: "Declarado",
    recibido: "Recibido",
    entregado: "Entregado",
    sin_pesos: "Todavía no tengo pesos confirmados en esta operación.",
    etapas: "En qué va mi operación",
    sin_etapas: "Todavía no tengo etapas registradas en esta operación.",
    reportes: "Lo que me corresponde en esta operación",
    reportes_intro: "Cada operación es distinta, así que esta lista es la de ESTA operación y no una lista general.",
    sin_reportes: "Todavía no está definido qué reportes me corresponden en esta operación. GLV lo define al abrir mi expediente.",
    documentos: "Mis documentos",
    sin_documentos: "Todavía no tengo documentos cargados en esta operación.",
    evidencia: "Mis fotos y videos",
    evidencia_alcance: "Estas son todas mis fotos y videos, de todas mis operaciones: el sistema todavía no las separa por operación.",
    sin_evidencia: "Todavía no tengo fotos ni videos cargados.",
    facturas: "Mis facturas",
    sin_facturas: "Todavía no tengo facturas emitidas en esta operación.",
    certificados: "Mis certificados",
    sin_certificados: "Todavía no tengo certificados cargados en esta operación.",
    aduanas: "Mis trámites de aduana",
    aduanas_sin_enlace: "Mis trámites de aduana todavía no se pueden mostrar acá: el sistema los guarda aparte y aún no están enlazados a esta operación. No significa que no existan; significa que todavía no los puedo ver desde el portal.",
    sin_aduanas: "Todavía no tengo trámites de aduana en esta operación.",
    despachos: "Mis despachos",
    sin_despachos: "Todavía no tengo despachos en esta operación.",
    recibos: "Mis actas de recibo",
    sin_recibos: "Todavía no tengo actas de recibo en esta operación.",
    idioma: "Idioma",
  },
  en: {
    mis_operaciones: "My operations",
    intro: "Here is every operation I have with GLV. I open one to see its documents, its weights and where it stands.",
    sin_operaciones: "I have no operations yet. When GLV opens the first one, I will see it here.",
    cargando: "Loading my operations…",
    reintentar: "Try again",
    error: "I could not load my operations.",
    volver: "← Back to my operations",
    etapa: "Stage",
    estado: "Status",
    producto: "Product",
    cantidad: "Quantity",
    ruta: "Route",
    buque: "Vessel",
    bl: "B/L",
    incoterm: "Incoterm",
    abierta: "Opened on",
    cerrada: "Closed on",
    ver: "View my file",
    pesos: "My weights",
    declarado: "Declared",
    recibido: "Received",
    entregado: "Delivered",
    sin_pesos: "I have no confirmed weights in this operation yet.",
    etapas: "Where my operation stands",
    sin_etapas: "I have no stages recorded in this operation yet.",
    reportes: "What I am entitled to in this operation",
    reportes_intro: "Every operation is different, so this list belongs to THIS operation and is not a general list.",
    sin_reportes: "It is not yet defined which reports I am entitled to in this operation. GLV defines it when my file is opened.",
    documentos: "My documents",
    sin_documentos: "I have no documents uploaded in this operation yet.",
    evidencia: "My photos and videos",
    evidencia_alcance: "These are all my photos and videos, across all my operations: the system does not yet separate them per operation.",
    sin_evidencia: "I have no photos or videos uploaded yet.",
    facturas: "My invoices",
    sin_facturas: "I have no invoices issued in this operation yet.",
    certificados: "My certificates",
    sin_certificados: "I have no certificates uploaded in this operation yet.",
    aduanas: "My customs clearance",
    aduanas_sin_enlace: "My customs files cannot be shown here yet: the system keeps them separately and they are not linked to this operation. It does not mean they do not exist; it means I cannot see them from the portal yet.",
    sin_aduanas: "I have no customs files in this operation yet.",
    despachos: "My dispatches",
    sin_despachos: "I have no dispatches in this operation yet.",
    recibos: "My receipt records",
    sin_recibos: "I have no receipt records in this operation yet.",
    idioma: "Language",
  },
};

function t(lang, clave) {
  // Si a un idioma le falta un texto, cae al español. NUNCA devuelve la clave:
  // una pantalla con «sin_documentos» impreso en la cara es peor que una en
  // otro idioma.
  const d = T[lang] || T.es;
  return d[clave] ?? T.es[clave] ?? "";
}

// Las etapas del espinazo, con nombre de persona y no de código.
const ETAPA = {
  es: { CLIENTE_KYC: "Verificación del cliente", COTIZACION: "Cotización",
        CONTRATO: "Contrato", COMPRA: "Compra", LOGISTICA: "Logística",
        ENTREGA: "Entrega", COSTOS: "Costos", CIERRE: "Cierre" },
  en: { CLIENTE_KYC: "Client verification", COTIZACION: "Quotation",
        CONTRATO: "Contract", COMPRA: "Purchase", LOGISTICA: "Logistics",
        ENTREGA: "Delivery", COSTOS: "Costs", CIERRE: "Closing" },
};
const nombreEtapa = (lang, code) =>
  (ETAPA[lang] || ETAPA.es)[code] || ETAPA.es[code] || code;

const caja = {
  background: "var(--surface)", border: "1px solid var(--line)",
  borderRadius: 12, padding: 20, marginBottom: 16,
};
const titulo = { marginTop: 0, color: "var(--accent)", fontSize: 18 };
const vacio = { color: "#6b7280", fontSize: 14, margin: "6px 0 0", lineHeight: 1.5 };
const boton = {
  background: "#1B2A4A", color: "#fff", border: 0, borderRadius: 7,
  padding: "9px 13px", cursor: "pointer",
};

function Bloque({ titulo: tit, vacioTexto, nota, items, children }) {
  return <section style={caja}>
    <h3 style={titulo}>{tit}</h3>
    {nota && <p style={vacio}>{nota}</p>}
    {items && items.length ? children : <p style={vacio} data-vacio="1">{vacioTexto}</p>}
  </section>;
}

function Fila({ children }) {
  return <p style={{ borderTop: "1px solid var(--line)", padding: "9px 0 0",
                     margin: "9px 0 0", fontSize: 14, color: "var(--fg)" }}>{children}</p>;
}

export default function MisOperaciones({ idiomaPreferido }) {
  const [lang, setLang] = useState(
    idiomaPreferido && T[idiomaPreferido] ? idiomaPreferido : "es");
  const [ops, setOps] = useState(null);
  const [error, setError] = useState("");
  const [abierta, setAbierta] = useState(null);     // id de la operación abierta
  const [exp, setExp] = useState(null);
  const [errorExp, setErrorExp] = useState("");
  const ctrl = useRef(null);

  const cargar = async () => {
    setError("");
    try {
      const r = await api.getMisOperaciones();
      setOps(r.operaciones || []);
    } catch (e) {
      setOps([]);
      setError(e.message || t(lang, "error"));
    }
  };
  useEffect(() => { cargar(); return () => ctrl.current?.abort(); }, []);

  const abrir = async (id) => {
    setAbierta(id); setExp(null); setErrorExp("");
    try { setExp(await api.getMiExpediente(id)); }
    catch (e) { setErrorExp(e.message || t(lang, "error")); }
  };

  const selector = <label style={{ fontSize: 13, color: "#6b7280" }}>
    {t(lang, "idioma")}{" "}
    <select value={lang} onChange={e => setLang(e.target.value)}
            data-testid="portal-idioma"
            style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid var(--line)" }}>
      <option value="es">Español</option>
      <option value="en">English</option>
    </select>
  </label>;

  // ─── EL EXPEDIENTE DE UNA OPERACIÓN ───────────────────────────────────────
  if (abierta != null) {
    return <div data-testid="mi-expediente">
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "center", marginBottom: 14 }}>
        <button onClick={() => { setAbierta(null); setExp(null); }} style={boton}>
          {t(lang, "volver")}
        </button>
        {selector}
      </div>

      {errorExp && <p role="alert" style={{ background: "#fee2e2", color: "#991b1b",
        padding: 12, borderRadius: 8 }}>{errorExp}{" "}
        <button onClick={() => abrir(abierta)} style={{ cursor: "pointer" }}>
          {t(lang, "reintentar")}</button></p>}

      {!exp && !errorExp && <p style={vacio} data-testid="expediente-cargando">
        {t(lang, "cargando")}</p>}

      {exp && <>
        <section style={caja}>
          <h2 style={{ ...titulo, fontSize: 21 }}>{exp.operacion.operation_code}</h2>
          <p style={{ margin: "6px 0", color: "var(--fg)", fontSize: 14 }}>
            <b>{t(lang, "producto")}:</b> {exp.operacion.product || "—"}
            {exp.operacion.quantity != null && <>
              {" · "}<b>{t(lang, "cantidad")}:</b> {exp.operacion.quantity} {exp.operacion.uom || ""}
            </>}
          </p>
          <p style={{ margin: "6px 0", color: "var(--fg)", fontSize: 14 }}>
            <b>{t(lang, "ruta")}:</b> {exp.operacion.origin_country || "—"} → {exp.operacion.destination_country || "—"}
            {exp.operacion.port_code && <> · {exp.operacion.port_code}</>}
          </p>
          <p style={{ margin: "6px 0", color: "var(--fg)", fontSize: 14 }}>
            <b>{t(lang, "etapa")}:</b> {nombreEtapa(lang, exp.operacion.stage)}
            {" · "}<b>{t(lang, "estado")}:</b> {exp.operacion.status}
            {exp.operacion.incoterm && <> · <b>{t(lang, "incoterm")}:</b> {exp.operacion.incoterm}</>}
          </p>
          {(exp.operacion.vessel_name || exp.operacion.bl_reference) &&
            <p style={{ margin: "6px 0", color: "var(--fg)", fontSize: 14 }}>
              {exp.operacion.vessel_name && <><b>{t(lang, "buque")}:</b> {exp.operacion.vessel_name}</>}
              {exp.operacion.bl_reference && <>{exp.operacion.vessel_name ? " · " : ""}
                <b>{t(lang, "bl")}:</b> {exp.operacion.bl_reference}</>}
            </p>}
        </section>

        {/* Los pesos: lo que el dueño llamó «descargue confirmado, toneladas». */}
        <section style={caja}>
          <h3 style={titulo}>{t(lang, "pesos")}</h3>
          {exp.pesos
            ? <p style={{ margin: "6px 0", color: "var(--fg)", fontSize: 15 }}>
                <b>{t(lang, "declarado")}:</b> {exp.pesos.declarado ?? "—"}
                {" · "}<b>{t(lang, "recibido")}:</b> {exp.pesos.recibido ?? "—"}
                {" · "}<b>{t(lang, "entregado")}:</b> {exp.pesos.entregado ?? "—"}
                {" "}{exp.pesos.uom || ""}
              </p>
            : <p style={vacio} data-vacio="1">{t(lang, "sin_pesos")}</p>}
        </section>

        <Bloque titulo={t(lang, "etapas")} items={exp.etapas}
                vacioTexto={t(lang, "sin_etapas")}>
          {exp.etapas.map(e => <Fila key={e.stage_code}>
            <b>{nombreEtapa(lang, e.stage_code)}</b> · {e.status}
            {e.completed_at && <> · {e.completed_at}</>}
          </Fila>)}
        </Bloque>

        <Bloque titulo={t(lang, "reportes")} items={exp.reportes}
                nota={exp.reportes.length ? t(lang, "reportes_intro") : null}
                vacioTexto={t(lang, "sin_reportes")}>
          {exp.reportes.map(r => <Fila key={r.code}>
            <b>{r.name}</b>{r.description && <> · {r.description}</>}
          </Fila>)}
        </Bloque>

        <Bloque titulo={t(lang, "documentos")} items={exp.documentos}
                vacioTexto={t(lang, "sin_documentos")}>
          {exp.documentos.map(d => <Fila key={d.id}>
            <b>{d.title}</b> · {d.doc_type}
            {d.issued_at && <> · {d.issued_at}</>}
            {d.issuer && <> · {d.issuer}</>}
          </Fila>)}
        </Bloque>

        <Bloque titulo={t(lang, "evidencia")} items={exp.evidencia?.items}
                nota={exp.evidencia?.alcance === "CLIENTE" && exp.evidencia.items.length
                      ? t(lang, "evidencia_alcance") : null}
                vacioTexto={t(lang, "sin_evidencia")}>
          {(exp.evidencia?.items || []).map(v => <Fila key={v.id}>
            <b>{v.evidence_number}</b>
            {v.description && <> · {v.description}</>}
            {v.file_type && <> · {v.file_type}</>}
            {v.file_url && <> · <a href={v.file_url} target="_blank" rel="noreferrer"
              style={{ color: "var(--accent)" }}>{v.file_type === "video" ? "video" : "ver"}</a></>}
          </Fila>)}
        </Bloque>

        <Bloque titulo={t(lang, "facturas")} items={exp.facturas}
                vacioTexto={t(lang, "sin_facturas")}>
          {exp.facturas.map(f => <Fila key={f.id}>
            <b>{f.full_number}</b> · {f.total} {f.currency} · {f.status}
            {f.due_date && <> · {f.due_date}</>}
          </Fila>)}
        </Bloque>

        <Bloque titulo={t(lang, "certificados")} items={exp.certificados}
                vacioTexto={t(lang, "sin_certificados")}>
          {exp.certificados.map(c => <Fila key={c.id}>
            <b>{c.certificate_number}</b> · {c.scheme_code}
            {c.issued_at && <> · {c.issued_at}</>}
            {c.status && <> · {c.status}</>}
          </Fila>)}
        </Bloque>

        {/* Aduanas: el único bloque que todavía no puede traer datos, y lo dice
            con su motivo en vez de quedarse mudo. */}
        <section style={caja}>
          <h3 style={titulo}>{t(lang, "aduanas")}</h3>
          {exp.aduanas_motivo === "SIN_ENLACE_A_LA_OPERACION"
            ? <p style={vacio} data-motivo="SIN_ENLACE_A_LA_OPERACION">
                {t(lang, "aduanas_sin_enlace")}</p>
            : exp.aduanas.length
              ? exp.aduanas.map(a => <Fila key={a.id}>
                  <b>{a.code}</b> · {a.status}
                  {a.declaration_number && <> · {a.declaration_number}</>}
                </Fila>)
              : <p style={vacio} data-vacio="1">{t(lang, "sin_aduanas")}</p>}
        </section>

        <Bloque titulo={t(lang, "despachos")} items={exp.despachos}
                vacioTexto={t(lang, "sin_despachos")}>
          {exp.despachos.map(d => <Fila key={d.id}>
            <b>{d.dispatch_code}</b> · {d.origin} → {d.destination}
            {d.planned_kg != null && <> · {d.planned_kg} {d.cargo_unit_name || "kg"}</>}
            {d.state && <> · {d.state}</>}
          </Fila>)}
        </Bloque>

        <Bloque titulo={t(lang, "recibos")} items={exp.recibos}
                vacioTexto={t(lang, "sin_recibos")}>
          {exp.recibos.map(r => <Fila key={r.id}>
            <b>{r.reception_code}</b> · {r.place} · {r.received_at}
            {r.received_kg != null && <> · {r.received_kg} kg</>}
          </Fila>)}
        </Bloque>
      </>}
    </div>;
  }

  // ─── LA LISTA ─────────────────────────────────────────────────────────────
  return <section style={caja} data-testid="mis-operaciones">
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
      <h2 style={titulo}>{t(lang, "mis_operaciones")}</h2>
      {selector}
    </div>
    <p style={vacio}>{t(lang, "intro")}</p>

    {error && <p role="alert" style={{ background: "#fee2e2", color: "#991b1b",
      padding: 12, borderRadius: 8, marginTop: 12 }}>{error}{" "}
      <button onClick={cargar} style={{ cursor: "pointer" }}>{t(lang, "reintentar")}</button></p>}

    {ops === null && !error && <p style={vacio}>{t(lang, "cargando")}</p>}

    {ops !== null && ops.length === 0 && !error &&
      <p style={vacio} data-vacio="1">{t(lang, "sin_operaciones")}</p>}

    {(ops || []).map(o => <div key={o.id} style={{ borderTop: "1px solid var(--line)",
      paddingTop: 14, marginTop: 14 }}>
      <p style={{ margin: 0, fontSize: 15, color: "var(--fg)" }}>
        <b>{o.operation_code}</b>
        {o.product && <> · {o.product}</>}
        {o.quantity != null && <> · {o.quantity} {o.uom || ""}</>}
      </p>
      <p style={{ margin: "4px 0 0", fontSize: 13, color: "#6b7280" }}>
        {o.origin_country || "—"} → {o.destination_country || "—"}
        {" · "}{nombreEtapa(lang, o.stage)} · {o.status}
        {o.opened_at && <> · {t(lang, "abierta")} {String(o.opened_at).slice(0, 10)}</>}
      </p>
      <button onClick={() => abrir(o.id)} style={{ ...boton, marginTop: 10 }}>
        {t(lang, "ver")}
      </button>
    </div>)}
  </section>;
}
