import { useState, useEffect, useCallback } from "react";
import { api } from "../api.js";
import { Card, Btn, Chip, Table, Empty, Stat, Field } from "./ui/Kit.jsx";
import { printDocument } from "./ui/printDoc.js";
import { inputEstilo } from "./ui/Acciones.jsx";

// Operación portuaria — patio, báscula, bodega y equipos.

const STATE_TONE = {
  CITADO: "neutral", ANUNCIADO: "neutral", EN_FILA: "warn", INGRESADO: "info",
  TARADO: "info", EN_OPERACION: "info", DESTARADO: "info", REPESAJE: "warn",
  DOCUMENTADO: "info", PASE_EMITIDO: "ok", SALIDO: "ok", CUMPLIDO: "ok",
  RECHAZADO: "danger", ANULADO: "danger",
};
const STATE_LABEL = {
  CITADO: "Citado", ANUNCIADO: "Anunciado", EN_FILA: "En fila", INGRESADO: "Ingresado",
  TARADO: "Tarado", EN_OPERACION: "En operación", DESTARADO: "Destarado",
  REPESAJE: "Repesaje", DOCUMENTADO: "Documentado", PASE_EMITIDO: "Pase emitido",
  SALIDO: "Salido", CUMPLIDO: "Cumplido", RECHAZADO: "Rechazado", ANULADO: "Anulado",
};
const kg = (n) => n == null ? "—" : `${Number(n).toLocaleString("es-CO")} kg`;
const ton = (n) => n == null ? "—" : `${(Number(n) / 1000).toLocaleString("es-CO", { maximumFractionDigits: 2 })} t`;

export function PortOpsPanel({ user, showNotif }) {
  const [tab, setTab] = useState("patio");
  const [visits, setVisits] = useState([]);
  const [orders, setOrders] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [stock, setStock] = useState([]);
  const [scales, setScales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState(null);
  const [weighDraft, setWeighDraft] = useState(null);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      api.getTruckVisits(), api.getLoadingOrders(), api.getWeightTickets(),
      api.getPortStock(), api.getPortMasters("scales"),
    ]).then(([v, o, t, s, sc]) => {
      setVisits(v?.visits ?? []); setOrders(o?.orders ?? []);
      setTickets(t?.tickets ?? []); setStock(s?.stock ?? []);
      setScales(sc?.items ?? []);
    }).catch(e => showNotif(e.message, "error")).finally(() => setLoading(false));
  }, [showNotif]);
  useEffect(() => { load(); }, [load]);

  const openDetail = async (id) => {
    try { setDetail(await api.getTruckVisit(id)); }
    catch (e) { showNotif(e.message, "error"); }
  };

  const advance = async (visitId, toState) => {
    setBusy(true);
    try {
      await api.transitionVisit(visitId, toState);
      showNotif(`Camión en ${STATE_LABEL[toState] || toState}.`);
      load(); if (detail) openDetail(visitId);
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const openWeigh = async () => {
    if (!weighDraft?.weight_kg) { showNotif("Indique el peso.", "error"); return; }
    setBusy(true);
    try {
      // Los valores por defecto se envían explícitos: lo que el campo muestra
      // como preseleccionado no está en el estado hasta que alguien lo toca.
      const r = await api.openWeightTicket({
        ...weighDraft,
        weigh_type:     weighDraft.weigh_type     || "TARA",
        operation_kind: weighDraft.operation_kind || "CARGUE",
        scale_id:       weighDraft.scale_id       || null,
        weight_kg:      Number(weighDraft.weight_kg),
      });
      showNotif(`Tiquete ${r.ticket_number} abierto.`);
      setWeighDraft(null); load();
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const closeWeigh = async (ticket, weight) => {
    setBusy(true);
    try {
      const r = await api.closeWeightTicket(ticket.id, { weight_kg: Number(weight), driver_signed: true });
      // GOS-441 · `within_tolerance` tiene TRES estados, no dos.
      //
      // 1 dentro · 0 fuera · null NO SE EVALUÓ. El servidor lo deja en null
      // cuando el pesaje no cuelga de una orden de cargue, o la orden no tiene
      // peso autorizado, o el tiquete no tiene tolerancia: comprobado cerrando
      // un tiquete sin visita, que devolvió `within_tolerance: null`.
      //
      // Antes esto preguntaba sólo por `=== 0`, así que el null caía en el
      // `else` y salía en VERDE, sin una sola salvedad: un pesaje que nunca se
      // comparó contra nada se veía igual que uno que pasó. Decir «está bien»
      // cuando lo cierto es «no se puede saber» es la forma de defecto que este
      // proyecto viene cerrando en todos los módulos.
      const dentro = r.within_tolerance;
      showNotif(
        `Neto: ${kg(r.net_kg)}` + (
          dentro === 0 ? " — FUERA de tolerancia"
          : dentro === 1 ? " — dentro de tolerancia"
          : " — sin comparar: este pesaje no tiene orden de cargue con peso autorizado"),
        dentro === 0 ? "error" : dentro === 1 ? "success" : "warning");
      load();
    } catch (e) { showNotif(e.message, "error"); } finally { setBusy(false); }
  };

  const printTicket = (t) => printDocument({
    title: "Tiquete de Báscula",
    number: t.ticket_number,
    org: "GLV GOS — Operación Portuaria",
    sections: [
      { label: "Operación", rows: [
        ["Tipo", t.operation_kind], ["Báscula", t.scale_name || "—"],
        ["Placa", t.plate || "—"], ["Producto", t.product || "—"], ["Lote", t.lot_ref || "—"],
        ["Cliente", t.client_name || "—"],
      ]},
      { label: "Pesaje", rows: [
        [`Primer pesaje (${t.first_weigh_type})`, kg(t.first_weight_kg)],
        ["Hora", String(t.first_weigh_at || "").slice(0, 16).replace("T", " ")],
        ["Segundo pesaje", kg(t.second_weight_kg)],
        ["Hora", String(t.second_weigh_at || "").slice(0, 16).replace("T", " ")],
        ["PESO NETO", kg(t.net_kg)],
      ]},
    ],
    signatures: ["Operario de báscula", "Conductor"],
    note: t.scale_cert_valid === 0
      ? "Atención: la verificación metrológica de esta báscula está vencida."
      : null,
  });

  const enPatio = visits.filter(v => !["SALIDO", "CUMPLIDO", "RECHAZADO", "ANULADO"].includes(v.state));
  const abiertos = tickets.filter(t => t.status === "ABIERTO");

  if (loading) return <Card><p style={{ margin: 0, opacity: .7 }}>Cargando operación…</p></Card>;

  return (
    <div data-testid="port-ops-panel" style={{ padding: 20, maxWidth: 1180, margin: "0 auto" }}>
      <header style={{ marginBottom: 16 }}>
        <h2 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 650, letterSpacing: "-.02em" }}>
          Operación Portuaria
        </h2>
        <p style={{ margin: 0, fontSize: 13.5, color: "var(--muted)" }}>
          Patio, báscula, bodega y equipos.
        </p>
      </header>

      {/* GOS-335 · Los maestros van ARRIBA de todo: sin transportadora, vehículo
          y conductor no se puede emitir una orden de cargue, así que es lo
          primero que hay que cargar en un puerto que arranca. */}
      <MaestrosDelPuerto />

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <Stat label="Camiones en patio" value={enPatio.length} tone={enPatio.length ? "info" : "neutral"} />
        <Stat label="Tiquetes abiertos" value={abiertos.length} tone={abiertos.length ? "warn" : "neutral"}
              hint={abiertos.length ? "Esperan segundo pesaje" : null} />
        <Stat label="Órdenes por autorizar" value={orders.filter(o => o.status === "BORRADOR").length} />
        <Stat label="En bodega" value={ton(stock.reduce((s, r) => s + (r.balance_kg || 0), 0))} />
      </div>

      <nav style={{ display: "flex", gap: 4, marginBottom: 16, borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
        {[["patio", "Patio"], ["bascula", "Báscula"], ["ordenes", "Órdenes de cargue"],
          ["bodega", "Bodega"]].map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} style={{
            padding: "9px 15px", border: "none", background: "none", cursor: "pointer",
            fontSize: 13.5, fontWeight: tab === k ? 600 : 450,
            color: tab === k ? "var(--accent)" : "var(--muted)",
            borderBottom: `2px solid ${tab === k ? "var(--accent)" : "transparent"}`,
          }}>{label}</button>
        ))}
      </nav>

      {tab === "patio" && (enPatio.length === 0
        ? <Empty icon="⬜" title="Sin camiones en patio"
            hint="Las visitas aparecen aquí desde que se citan hasta que salen." />
        : <Table head={["Visita", "Placa", "Orden", "Estado", "En sitio", "Siguiente paso"]}>
            {enPatio.map(v => (
              <tr key={v.id}>
                <td><button onClick={() => openDetail(v.id)} style={{
                  background: "none", border: "none", color: "var(--accent)",
                  cursor: "pointer", padding: 0, fontSize: 13.5, fontWeight: 550 }}>
                  {v.visit_number}</button></td>
                <td><strong>{v.plate || "—"}</strong>
                    <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{v.driver_name || ""}</div></td>
                <td style={{ fontSize: 12.5 }}>{v.order_number || "—"}
                    {v.product && <div style={{ color: "var(--muted)" }}>{v.product}</div>}</td>
                <td><Chip tone={STATE_TONE[v.state]}>{STATE_LABEL[v.state] || v.state}</Chip></td>
                <td style={{ fontSize: 12.5, color: "var(--muted)" }}>
                  {v.timings?.total_en_sitio != null ? `${v.timings.total_en_sitio} min` : "—"}</td>
                <td><Btn onClick={() => openDetail(v.id)} disabled={busy}>Gestionar</Btn></td>
              </tr>
            ))}
          </Table>)}

      {tab === "bascula" && (
        <>
          <Card style={{ marginBottom: 14 }}>
            <strong style={{ fontSize: 14, display: "block", marginBottom: 10 }}>Primer pesaje</strong>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
              <Field label="Báscula">
                <select value={weighDraft?.scale_id || ""} onChange={e =>
                  setWeighDraft(d => ({ ...d, scale_id: e.target.value }))}>
                  <option value="">Seleccione…</option>
                  {scales.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Field>
              <Field label="Tipo">
                <select value={weighDraft?.weigh_type || "TARA"} onChange={e =>
                  setWeighDraft(d => ({ ...d, weigh_type: e.target.value }))}>
                  <option value="TARA">Tara (vacío)</option>
                  <option value="BRUTO">Bruto (cargado)</option>
                </select>
              </Field>
              <Field label="Peso (kg)">
                <input type="number" inputMode="numeric" style={{ width: 120 }}
                  value={weighDraft?.weight_kg || ""} onChange={e =>
                  setWeighDraft(d => ({ ...d, weight_kg: e.target.value }))} />
              </Field>
              <Field label="Producto">
                <input style={{ width: 160 }} value={weighDraft?.product || ""} onChange={e =>
                  setWeighDraft(d => ({ ...d, product: e.target.value }))} />
              </Field>
              <Btn variant="primary" onClick={openWeigh} disabled={busy}>Registrar pesaje</Btn>
            </div>
          </Card>

          {tickets.length === 0
            ? <Empty icon="⚖" title="Sin tiquetes" hint="Registre el primer pesaje para abrir un tiquete." />
            : <Table head={["Tiquete", "Placa", "Producto", "1.º pesaje", "2.º pesaje", "Neto", "Estado", ""]}>
                {tickets.map(t => (
                  <tr key={t.id}>
                    <td style={{ fontSize: 12.5 }}>{t.ticket_number}
                      {t.scale_cert_valid === 0 &&
                        <div><Chip tone="warn">báscula sin verificar</Chip></div>}</td>
                    <td>{t.plate || "—"}</td>
                    <td style={{ fontSize: 12.5 }}>{t.product || "—"}</td>
                    <td style={{ fontSize: 12.5 }}>{kg(t.first_weight_kg)}
                      <div style={{ color: "var(--muted)", fontSize: 11.5 }}>{t.first_weigh_type}</div></td>
                    <td style={{ fontSize: 12.5 }}>{kg(t.second_weight_kg)}</td>
                    <td><strong>{kg(t.net_kg)}</strong>
                      {/* GOS-441 · Los TRES estados. Antes sólo se pintaba el 0,
                          así que un tiquete cerrado SIN comparar se veía igual
                          que uno dentro de tolerancia: sin nada. */}
                      {t.status === "CERRADO" && t.within_tolerance === 0 &&
                        <div><Chip tone="danger">fuera de tolerancia</Chip></div>}
                      {t.status === "CERRADO" && t.within_tolerance === 1 &&
                        <div><Chip tone="ok">dentro de tolerancia</Chip></div>}
                      {t.status === "CERRADO" && t.within_tolerance == null &&
                        <div><Chip tone="warn">sin comparar</Chip></div>}</td>
                    <td><Chip tone={t.status === "CERRADO" ? "ok" : t.status === "ANULADO" ? "danger" : "warn"}>
                      {t.status}</Chip></td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {t.status === "ABIERTO" && (
                        <CloseWeighInline onClose={(w) => closeWeigh(t, w)} busy={busy} />
                      )}
                      {t.status === "CERRADO" && <Btn onClick={() => printTicket(t)}>Imprimir</Btn>}
                    </td>
                  </tr>
                ))}
              </Table>}
        </>
      )}

      {tab === "ordenes" && (orders.length === 0
        ? <Empty icon="▤" title="Sin órdenes de cargue" />
        : <Table head={["Orden", "Cliente", "Producto", "Autorizado", "Destino", "Estado"]}>
            {orders.map(o => (
              <tr key={o.id}>
                <td style={{ fontSize: 12.5 }}>{o.order_number}</td>
                <td>{o.client_name || "—"}</td>
                <td>{o.product}
                    <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{o.presentation}</div></td>
                <td>{kg(o.authorized_kg)}</td>
                <td style={{ fontSize: 12.5 }}>{o.destination || "—"}</td>
                <td><Chip tone={o.status === "AUTORIZADA" ? "ok" : o.status === "ANULADA" ? "danger" : "warn"}>
                  {o.status}</Chip></td>
              </tr>
            ))}
          </Table>)}

      {tab === "bodega" && (stock.length === 0
        ? <Empty icon="▦" title="Bodega vacía" hint="Los saldos se calculan desde los movimientos." />
        : <Table head={["Ubicación", "Régimen", "Producto", "Lote", "Saldo"]}>
            {stock.map((s, i) => (
              <tr key={i}>
                <td><strong>{s.location_name || s.location_code}</strong></td>
                <td><Chip tone={s.regime === "ZF" ? "info" : "neutral"}>{s.regime}</Chip></td>
                <td>{s.product || "—"}</td>
                <td style={{ fontSize: 12.5 }}>{s.lot_ref || "—"}</td>
                <td><strong>{ton(s.balance_kg)}</strong>
                    <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{kg(s.balance_kg)}</div></td>
              </tr>
            ))}
          </Table>)}

      {detail && (
        <VisitDetail detail={detail} busy={busy} onAdvance={advance}
          onClose={() => setDetail(null)} />
      )}
    </div>
  );
}

// ─── GOS-335 · LOS MAESTROS DEL PUERTO, QUE NO SE PODÍAN CARGAR ─────────────
//
// EL HUECO
//
// `port_carriers`, `port_vehicles` y `port_drivers` estaban en CERO y son
// requisito de las órdenes de cargue y las visitas de camión. El servidor sí
// sabía crearlos —`POST /port-ops/masters/:kind`, con su registro de campos
// obligatorios— y `api.js` tenía los ayudantes.
//
// Pero ninguna pantalla los llamaba: `getPortMasters` se usaba para LEER, y
// `createPortMaster` no lo usaba nadie. El panel listaba transportadoras,
// vehículos y conductores que nunca se podían crear, los selectores salían
// vacíos, y **el módulo completo no arrancaba**.
//
// POR QUÉ ESTE FORMULARIO ES GENÉRICO
//
// Son seis catálogos con campos distintos, y el servidor ya tiene el registro de
// cuáles son y cuáles obligatorios. Escribir seis formularios a mano significa
// seis copias de esa lista que se desfasan el día que el servidor cambie un
// obligatorio — y entonces el formulario deja mandar algo que va a ser rechazado,
// o exige algo que ya no hace falta.
//
// Así que los campos SE PIDEN. La pantalla no sabe qué lleva una báscula.
//
// LO QUE SÍ DECIDE LA PANTALLA
//
// · Marcar los obligatorios con asterisco y no dejar enviar sin ellos: el
//   servidor contesta `REQUIRED_FIELDS` con la lista, y ofrecer el botón para que
//   falle enseña que los botones mienten.
// · Traducir `DUPLICATE`: el servidor lo distingue del resto, y «ya existe uno
//   con ese código» manda a cambiar un dato, no a llamar a soporte.
// · Dejar CORREGIR uno ya creado. Un conductor con la licencia mal tecleada
//   bloquea un cargue, y sin edición habría que crear otro y dejar el malo ahí.
function MaestrosDelPuerto() {
  const [defs, setDefs] = useState(null);
  const [kind, setKind] = useState("carriers");
  const [items, setItems] = useState([]);
  const [f, setF] = useState({});
  const [editando, setEditando] = useState(null);
  const [error, setError] = useState(null);
  const [obrando, setObrando] = useState(false);
  const [abierto, setAbierto] = useState(false);

  useEffect(() => {
    let vivo = true;
    api.listPortMasterDefs()
      .then(r => { if (vivo) setDefs(r?.maestros ?? null); })
      .catch(() => { if (vivo) setDefs(null); });
    return () => { vivo = false; };
  }, []);

  const recargar = useCallback(() => {
    api.getPortMasters(kind)
      .then(r => setItems(r?.items ?? []))
      .catch(() => setItems([]));
  }, [kind]);

  useEffect(() => { recargar(); }, [recargar]);

  const def = defs?.[kind] ?? null;
  const campos = def?.campos ?? [];
  const obligatorios = def?.obligatorios ?? [];
  const faltan = obligatorios.filter(c => !String(f[c] ?? "").trim());

  async function guardar() {
    setObrando(true); setError(null);
    try {
      const cuerpo = {};
      for (const c of campos) {
        const v = String(f[c] ?? "").trim();
        if (v !== "") cuerpo[c] = v;
      }
      const r = editando
        ? await api.updatePortMaster(kind, editando, cuerpo)
        : await api.createPortMaster(kind, cuerpo);
      if (r?.ok === false) {
        // El servidor distingue el duplicado del resto. Mostrar «DUPLICATE» manda
        // a llamar a soporte; decir qué pasó manda a cambiar un dato.
        setError(r.error === "DUPLICATE"
          ? "Ya existe uno con ese código o documento. Revise la lista de abajo: " +
            "puede que solo haya que corregir el que ya está."
          : r.error === "REQUIRED_FIELDS"
            ? `Faltan datos obligatorios: ${(r.fields || []).join(", ")}.`
            : (r.detail || r.error));
        return;
      }
      setF({}); setEditando(null); setAbierto(false);
      recargar();
    } catch (e) { setError(e.message); }
    finally { setObrando(false); }
  }

  function editar(it) {
    const copia = {};
    for (const c of campos) if (it[c] != null) copia[c] = String(it[c]);
    setF(copia); setEditando(it.id); setAbierto(true); setError(null);
  }

  return (
    <Card style={{ marginTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div>
          <strong>Maestros del puerto</strong>
          <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
            Transportadoras, vehículos, conductores, básculas, ubicaciones y
            equipos. <strong>Sin ellos no se puede emitir una orden de cargue</strong>.
          </p>
        </div>
        {!abierto && (
          <Btn variant="primary"
               onClick={() => { setF({}); setEditando(null); setError(null); setAbierto(true); }}>
            Cargar uno nuevo
          </Btn>
        )}
      </div>

      <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
        {Object.keys(defs || {}).map(k => (
          <Btn key={k} variant={kind === k ? "primary" : "default"}
               onClick={() => { setKind(k); setF({}); setEditando(null); setError(null); }}>
            {ETIQUETA_MAESTRO[k] || k}
          </Btn>
        ))}
      </div>

      {abierto && def && (
        <div style={{ marginTop: 12, paddingTop: 12,
                      borderTop: "1px solid var(--line)", display: "grid", gap: 10 }}>
          <strong style={{ fontSize: 13.5 }}>
            {editando ? "Corregir" : "Cargar"} — {ETIQUETA_MAESTRO[kind] || kind}
          </strong>
          <div style={{ display: "grid", gap: 10,
                        gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
            {campos.map(c => (
              <Field key={c} label={`${c}${obligatorios.includes(c) ? " *" : ""}`}>
                <input style={inputEstilo} value={f[c] ?? ""} disabled={obrando}
                       onChange={e => setF(v => ({ ...v, [c]: e.target.value }))} />
              </Field>
            ))}
          </div>

          {error && <Card tone="danger" compact>{error}</Card>}

          <div style={{ display: "flex", gap: 8 }}>
            <Btn variant="primary" disabled={obrando || faltan.length > 0}
                 onClick={guardar}>{editando ? "Guardar cambios" : "Cargar"}</Btn>
            <Btn variant="ghost" disabled={obrando}
                 onClick={() => { setAbierto(false); setEditando(null); setError(null); }}>
              Cancelar
            </Btn>
            {faltan.length > 0 && (
              <span style={{ fontSize: 12.5, color: "var(--muted)", alignSelf: "center" }}>
                Faltan: {faltan.join(", ")}
              </span>
            )}
          </div>
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        {items.length === 0 ? (
          <Empty title={`Sin ${ETIQUETA_MAESTRO[kind] || kind}`}
                 hint="Cárguelos acá: una orden de cargue necesita transportadora,
                       vehículo y conductor." />
        ) : (
          <Table head={[...campos.slice(0, 5), ""]}>
            {items.map(it => (
              <tr key={it.id}>
                {campos.slice(0, 5).map(c => (
                  <td key={c} style={{ padding: "7px 12px", fontSize: 12.5 }}>
                    {it[c] ?? "—"}
                  </td>
                ))}
                <td style={{ padding: "7px 12px" }}>
                  <Btn onClick={() => editar(it)}>Corregir</Btn>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>
    </Card>
  );
}

const ETIQUETA_MAESTRO = {
  carriers: "Transportadoras", vehicles: "Vehículos", drivers: "Conductores",
  scales: "Básculas", locations: "Ubicaciones", equipment: "Equipos",
};

function CloseWeighInline({ onClose, busy }) {
  const [w, setW] = useState("");
  return (
    <span style={{ display: "inline-flex", gap: 5 }}>
      <input type="number" inputMode="numeric" placeholder="peso" value={w}
        onChange={e => setW(e.target.value)} style={{ width: 88 }} />
      <Btn variant="primary" disabled={busy || !w}
        onClick={() => { onClose(w); setW(""); }}>2.º pesaje</Btn>
    </span>
  );
}

function VisitDetail({ detail, busy, onAdvance, onClose }) {
  const v = detail.visit;
  const T = v.timings || {};
  const LABELS = {
    espera_externa: "Espera externa", porteria_a_tara: "Portería a tara",
    tara_a_operacion: "Tara a operación", operacion: "Operación",
    documentos: "Documentos", pase_a_salida: "Pase a salida", total_en_sitio: "Total en sitio",
  };
  return (
    <Card style={{ marginTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 10, flexWrap: "wrap" }}>
        <div>
          <strong style={{ fontSize: 16 }}>{v.visit_number}</strong>
          <span style={{ marginLeft: 10 }}>
            <Chip tone={STATE_TONE[v.state]}>{STATE_LABEL[v.state] || v.state}</Chip>
          </span>
        </div>
        <Btn onClick={onClose}>Cerrar detalle</Btn>
      </div>

      {v.allowed_next?.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>Avanzar a:</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {v.allowed_next.map(s => (
              <Btn key={s} variant={["RECHAZADO", "ANULADO"].includes(s) ? "danger" : "primary"}
                disabled={busy} onClick={() => onAdvance(v.id, s)}>
                {STATE_LABEL[s] || s}
              </Btn>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        {Object.entries(LABELS).filter(([k]) => T[k] != null).map(([k, label]) => (
          <Stat key={k} label={label} value={T[k]} unit="min" />
        ))}
      </div>

      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6, fontWeight: 600 }}>
        Trazabilidad
      </div>
      <div style={{ display: "grid", gap: 4 }}>
        {detail.events.map(e => (
          <div key={e.id} style={{ fontSize: 12.5, display: "flex", gap: 10 }}>
            <span style={{ color: "var(--muted)", minWidth: 118 }}>
              {String(e.occurred_at || "").slice(0, 16).replace("T", " ")}
            </span>
            <span>{STATE_LABEL[e.to_state] || e.to_state}</span>
            <span style={{ color: "var(--muted)" }}>{e.username || ""} {e.note || ""}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
