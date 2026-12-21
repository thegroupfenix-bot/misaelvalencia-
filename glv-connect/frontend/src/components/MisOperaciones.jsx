import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { t, nombreEtapa, caja, titulo, vacio, boton,
         SelectorDeIdioma } from "../portalIdioma.jsx";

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

// Los textos y los estilos viven en `src/portalIdioma.jsx`, compartidos con
// «Mis comunicaciones»: dos diccionarios para el mismo portal terminan con un
// idioma agregado en una pantalla y no en la otra.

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

// `lang` y `setLang` vienen de ARRIBA, del portal: con un idioma por pantalla,
// el cliente cambia el de una y la otra se le queda en español.
// `ops` tampoco se pide acá: lo pide el portal UNA vez y se lo pasa a esta
// pantalla y a la de comunicaciones —que necesita la lista para que el cliente
// elija sobre cuál operación escribe—. Dos componentes pidiendo la misma lista
// son dos llamadas iguales y dos copias que pueden discrepar un segundo.
export default function MisOperaciones({ lang, setLang, operaciones, error: errorLista,
                                         recargar }) {
  const ops = operaciones;
  const [abierta, setAbierta] = useState(null);     // id de la operación abierta
  const [exp, setExp] = useState(null);
  const [errorExp, setErrorExp] = useState("");
  const ctrl = useRef(null);

  const error = errorLista || "";
  const cargar = recargar;
  useEffect(() => () => ctrl.current?.abort(), []);

  const abrir = async (id) => {
    setAbierta(id); setExp(null); setErrorExp("");
    try { setExp(await api.getMiExpediente(id)); }
    catch (e) { setErrorExp(e.message || t(lang, "error")); }
  };

  const selector = <SelectorDeIdioma lang={lang} setLang={setLang} />;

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
