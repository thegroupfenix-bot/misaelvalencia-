// GOS-160 · La pantalla de SST. Ocho endpoints de escritura que no tenían una.
//
// POR QUÉ ESTE MÓDULO Y NO OTRO
//
// Era el bloque más grande de la deuda de pantallas —ocho de los cincuenta
// endpoints de escritura sin camino— y el único módulo del sistema que es
// legalmente obligatorio: el SG-SST del Decreto 1072 de 2015 con los estándares
// mínimos de la Resolución 0312 de 2019.
//
// Hasta hoy se podía LEER —el tablero, el plan, los permisos, los pendientes de
// FURAT— y casi nada se podía REGISTRAR. Un módulo que se lee y no se escribe es
// un módulo que no existe: los datos tendrían que entrar por otro lado, y no hay
// otro lado.
//
// LO QUE CUBRE, Y POR DÓNDE ENTRA CADA COSA
//
//   POST /sst/hazards                      matriz de peligros (GTC 45)
//   POST /sst/inspections                  inspección con sus ítems
//   PATCH /sst/inspection-items/:id/finding ligar un no conforme a su hallazgo
//   POST /sst/ppe                          entrega de dotación
//   POST /sst/medical-exams                examen médico ocupacional
//   POST /sst/assessments                  abrir la autoevaluación del año
//   PUT  /sst/assessments/:id/items        calificar sus estándares
//   POST /sst/activities/:id/execute       dar por ejecutada una actividad
//
// TRES DECISIONES QUE CONVIENE QUE SE LEAN
//
// 1 · LOS VALORES DE GTC 45 VAN EN DESPLEGABLE, NO EN CASILLA LIBRE. No es una
//     regla de negocio que yo esté fijando: la escala de nivel de deficiencia,
//     exposición y consecuencia la publica la norma técnica, y son cuatro
//     valores cada una. El servidor acepta cualquier número —y no lo aprieto,
//     porque puede haber filas cargadas con otra escala—, así que la pantalla
//     es más estricta que el servidor y lo digo acá en vez de dejarlo implícito.
//
//     El NIVEL DE RIESGO no se escribe: lo calcula el servidor y la pantalla lo
//     muestra cuando responde. Si la pantalla lo calculara, habría dos
//     aritméticas para el mismo número y se separarían.
//
// 2 · NO HAY CASILLA DE PROCESO. Las tablas aceptan `process_id`, y NINGUNA ruta
//     del sistema lista los procesos: no hay de dónde sacar el desplegable. Una
//     casilla numérica a mano es como un peligro queda colgado del proceso
//     equivocado, y eso es peor que no tenerlo. Queda nombrado como hueco.
//
// 3 · EL DIAGNÓSTICO MÉDICO NO TIENE CASILLA, Y ES A PROPÓSITO. El servidor
//     RECHAZA la petición que lo mande —«queda en custodia del médico, no en el
//     sistema»—. La pantalla lo dice antes de que alguien lo escriba en una
//     casilla de observaciones, que es por donde entraría igual.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";
// GOS-475 · El tablero de seguridad, que el servidor calculaba y nadie veía.
import TableroSst from "./TableroSst.jsx";

// ─── La escala de la GTC 45 ─────────────────────────────────────────────────
//
// Los números son los de la norma, no una elección mía. El nivel de
// probabilidad es ND × NE y el de riesgo es ese producto por NC; los dos los
// calcula el servidor.
const ND = [
  { v: 10, t: "Muy alto — no hay control o falla" },
  { v: 6,  t: "Alto — control parcial" },
  { v: 2,  t: "Medio — control que puede fallar" },
  { v: 0,  t: "Bajo — control eficaz" },
];
const NE = [
  { v: 4, t: "Continua — toda la jornada" },
  { v: 3, t: "Frecuente — varias veces al día" },
  { v: 2, t: "Ocasional — alguna vez al día" },
  { v: 1, t: "Esporádica — irregular" },
];
const NC = [
  { v: 100, t: "Mortal o catastrófico" },
  { v: 60,  t: "Muy grave — lesión permanente" },
  { v: 25,  t: "Grave — incapacidad temporal" },
  { v: 10,  t: "Leve — sin incapacidad" },
];

// Las siete clases de la GTC 45, más OTRO, que es lo que el servidor pone por
// omisión. Se derivan de la norma y de las clases con que vienen sembrados los
// diez peligros típicos del puerto.
const CLASES = ["FISICO", "QUIMICO", "BIOLOGICO", "PSICOSOCIAL", "BIOMECANICO",
                "CONDICIONES_SEGURIDAD", "FENOMENOS_NATURALES", "OTRO"];

const EXAMENES = ["INGRESO", "PERIODICO", "EGRESO", "POST_INCAPACIDAD",
                  "CAMBIO_OCUPACION"];

const TONO_RIESGO = { I: "danger", II: "danger", III: "warn", IV: "neutral" };

function Sel({ label, value, onChange, opciones, vacio, disabled, hint }) {
  return (
    <Field label={label} hint={hint}>
      <select style={inputEstilo} value={value} disabled={disabled}
              onChange={e => onChange(e.target.value)}>
        {vacio !== undefined && <option value="">{vacio}</option>}
        {opciones.map(o => typeof o === "string"
          ? <option key={o} value={o}>{o.replace(/_/g, " ")}</option>
          : <option key={o.v} value={o.v}>{o.t}</option>)}
      </select>
    </Field>
  );
}

function Txt({ label, value, onChange, disabled, ph, hint, tipo = "text" }) {
  return (
    <Field label={label} hint={hint}>
      <input type={tipo} style={inputEstilo} value={value} disabled={disabled}
             placeholder={ph} onChange={e => onChange(e.target.value)} />
    </Field>
  );
}

const fila = { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" };
const titulo = { display: "flex", justifyContent: "space-between",
                 alignItems: "baseline", gap: 10, flexWrap: "wrap" };

// ─── 1 · Matriz de peligros ─────────────────────────────────────────────────

function Peligros({ obrando, correr, onHecho }) {
  const d = useDatos("/sst/hazards");
  const [f, setF] = useState({ activity: "", hazard_desc: "", hazard_class: "OTRO",
    nd: "", ne: "", nc: "", effects: "", exposed_count: "", proposed_controls: "" });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const lista = d.datos?.hazards ?? [];
  const puede = f.activity.trim() && f.hazard_desc.trim();
  // Los tres niveles van juntos o no van: con dos de tres el servidor no calcula
  // nada y el peligro queda sin nivel de riesgo, que es el dato por el que la
  // matriz existe.
  const niveles = [f.nd, f.ne, f.nc].filter(x => x !== "").length;
  const parcial = niveles > 0 && niveles < 3;

  return (
    <Card>
      <div style={titulo}>
        <strong>Matriz de peligros (GTC 45)</strong>
        <Chip tone="info">{lista.length} activos</Chip>
      </div>
      <Fallo error={d.error} que="la matriz de peligros" onRecargar={d.recargar} />

      <div style={{ ...fila, marginTop: 12 }}>
        <Txt label="Actividad" value={f.activity} onChange={set("activity")}
             disabled={obrando} ph="Descargue de granel en muelle" />
        <Txt label="Peligro" value={f.hazard_desc} onChange={set("hazard_desc")}
             disabled={obrando} ph="Material particulado en suspensión" />
        <Sel label="Clase" value={f.hazard_class} onChange={set("hazard_class")}
             opciones={CLASES} disabled={obrando} />
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Sel label="Nivel de deficiencia" value={f.nd} onChange={set("nd")}
             opciones={ND} vacio="Sin calificar" disabled={obrando} />
        <Sel label="Nivel de exposición" value={f.ne} onChange={set("ne")}
             opciones={NE} vacio="Sin calificar" disabled={obrando} />
        <Sel label="Nivel de consecuencia" value={f.nc} onChange={set("nc")}
             opciones={NC} vacio="Sin calificar" disabled={obrando} />
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Txt label="Efectos posibles" value={f.effects} onChange={set("effects")}
             disabled={obrando} ph="Irritación respiratoria y ocular" />
        <Txt label="Expuestos" tipo="number" value={f.exposed_count}
             onChange={set("exposed_count")} disabled={obrando} ph="12" />
        <Txt label="Controles propuestos" value={f.proposed_controls}
             onChange={set("proposed_controls")} disabled={obrando}
             ph="Respirador con filtro, humectación, rotación" />
        <Btn variant="primary" disabled={obrando || !puede || parcial}
             onClick={() => correr(async () => {
               const r = await apiFetch("/sst/hazards", { method: "POST", body: {
                 activity: f.activity.trim(), hazard_desc: f.hazard_desc.trim(),
                 hazard_class: f.hazard_class,
                 nd: f.nd === "" ? null : Number(f.nd),
                 ne: f.ne === "" ? null : Number(f.ne),
                 nc: f.nc === "" ? null : Number(f.nc),
                 effects: f.effects.trim() || null,
                 exposed_count: f.exposed_count === "" ? null : Number(f.exposed_count),
                 proposed_controls: f.proposed_controls.trim() || null } });
               setF({ activity: "", hazard_desc: "", hazard_class: "OTRO", nd: "",
                 ne: "", nc: "", effects: "", exposed_count: "",
                 proposed_controls: "" });
               d.recargar(); onHecho?.();
               // El nivel lo dice el SERVIDOR. La pantalla no lo recalcula: dos
               // aritméticas para el mismo número se separan.
               return { ...r, aviso: r?.nr != null
                 ? `Peligro ${r.code} registrado. Nivel de riesgo ${r.nr} ` +
                   `(${r.risk_level}, ${String(r.acceptability).replace(/_/g, " ").toLowerCase()}).`
                 : null };
             }, "Peligro registrado.")}>
          Registrar peligro
        </Btn>
      </div>

      {parcial && (
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
          Los tres niveles van juntos. Con dos de tres el peligro queda sin
          nivel de riesgo, que es el dato por el que la matriz existe.
        </p>
      )}
      {!puede && (
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .7 }}>
          La actividad y el peligro son obligatorios.
        </p>
      )}

      <div style={{ marginTop: 14 }}>
        {lista.length === 0
          ? <Empty title="Sin peligros registrados"
                   hint="La matriz es el primero de los estándares mínimos." />
          : <Table head={["Código", "Actividad", "Peligro", "Clase", "NR", "Nivel", "Expuestos"]}>
              {lista.slice(0, 40).map(h => (
                <tr key={h.id}>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{h.code}</td>
                  <td>{h.activity}</td>
                  <td>{h.hazard_desc}</td>
                  <td><Chip>{String(h.hazard_class || "").replace(/_/g, " ")}</Chip></td>
                  <td style={{ fontFamily: "var(--font-mono)" }}>{h.nr ?? "—"}</td>
                  <td>{h.risk_level
                    ? <Chip tone={TONO_RIESGO[h.risk_level] || "neutral"}>{h.risk_level}</Chip>
                    : <span style={{ opacity: .6, fontSize: 12 }}>sin calificar</span>}</td>
                  <td>{h.exposed_count ?? "—"}</td>
                </tr>
              ))}
            </Table>}
      </div>
    </Card>
  );
}

// ─── 2 · Inspecciones, con sus ítems y el hallazgo de los no conformes ──────

function Inspecciones({ obrando, correr }) {
  const d = useDatos("/sst/inspections");
  const hallazgos = useDatos("/management/findings?status=ABIERTO");
  const [cab, setCab] = useState({ inspection_type: "GENERAL", location: "", summary: "" });
  const [items, setItems] = useState([{ item: "", result: "CONFORME", severity: "", observation: "" }]);

  const lista = d.datos?.inspections ?? [];
  const abiertos = hallazgos.datos?.findings ?? [];
  const conTexto = items.filter(i => i.item.trim());

  const cambiar = (i, k, v) => setItems(xs => xs.map((x, j) => j === i ? { ...x, [k]: v } : x));

  return (
    <Card>
      <div style={titulo}>
        <strong>Inspecciones</strong>
        <Chip tone="info">{lista.length} registradas</Chip>
      </div>
      <Fallo error={d.error} que="las inspecciones" onRecargar={d.recargar} />

      <div style={{ ...fila, marginTop: 12 }}>
        <Sel label="Tipo" value={cab.inspection_type} disabled={obrando}
             onChange={v => setCab(x => ({ ...x, inspection_type: v }))}
             opciones={["GENERAL", "LOCATIVA", "ORDEN_Y_ASEO", "EPP", "EMERGENCIAS",
                        "MAQUINARIA", "VEHICULOS"]} />
        <Txt label="Lugar" value={cab.location} disabled={obrando}
             onChange={v => setCab(x => ({ ...x, location: v }))} ph="Bodega 3" />
        <Txt label="Resumen" value={cab.summary} disabled={obrando}
             onChange={v => setCab(x => ({ ...x, summary: v }))}
             ph="Recorrido con el COPASST" />
      </div>

      <div style={{ marginTop: 10 }}>
        {items.map((it, i) => (
          <div key={i} style={{ ...fila, marginTop: 8 }}>
            <Txt label={i === 0 ? "Ítem revisado" : ""} value={it.item}
                 disabled={obrando} onChange={v => cambiar(i, "item", v)}
                 ph="Extintores con carga vigente" />
            <Sel label={i === 0 ? "Resultado" : ""} value={it.result}
                 disabled={obrando} onChange={v => cambiar(i, "result", v)}
                 opciones={["CONFORME", "NO_CONFORME", "NO_APLICA"]} />
            <Sel label={i === 0 ? "Severidad" : ""} value={it.severity}
                 disabled={obrando} onChange={v => cambiar(i, "severity", v)}
                 opciones={["BAJA", "MEDIA", "ALTA"]} vacio="—" />
            <Txt label={i === 0 ? "Observación" : ""} value={it.observation}
                 disabled={obrando} onChange={v => cambiar(i, "observation", v)} />
            {items.length > 1 && (
              <Btn onClick={() => setItems(xs => xs.filter((_, j) => j !== i))}
                   disabled={obrando}>Quitar</Btn>
            )}
          </div>
        ))}
        <div style={{ ...fila, marginTop: 10 }}>
          <Btn disabled={obrando}
               onClick={() => setItems(xs => [...xs,
                 { item: "", result: "CONFORME", severity: "", observation: "" }])}>
            Agregar ítem
          </Btn>
          <Btn variant="primary" disabled={obrando}
               onClick={() => correr(async () => {
                 const r = await apiFetch("/sst/inspections", { method: "POST", body: {
                   ...cab, location: cab.location.trim() || null,
                   summary: cab.summary.trim() || null,
                   items: conTexto.map(i => ({ item: i.item.trim(), result: i.result,
                     severity: i.severity || null,
                     observation: i.observation.trim() || null })) } });
                 setCab({ inspection_type: "GENERAL", location: "", summary: "" });
                 setItems([{ item: "", result: "CONFORME", severity: "", observation: "" }]);
                 d.recargar();
                 return r;
               }, conTexto.length
                    ? `Inspección registrada con ${conTexto.length} ítem(s).`
                    : "Inspección registrada sin ítems.")}>
            Registrar inspección
          </Btn>
        </div>
        {/* Una inspección sin ítems se puede registrar —el servidor la acepta—
            pero no prueba nada: no dice qué se revisó. Se avisa, no se bloquea:
            quien hace el recorrido y después transcribe los ítems es un caso
            real, y bloquearlo lo dejaría sin dónde empezar. */}
        {conTexto.length === 0 && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
            Sin ítems, la inspección no dice qué se revisó. Se puede registrar y
            agregarlos después, pero así no sirve de evidencia.
          </p>
        )}
      </div>

      <div style={{ marginTop: 14 }}>
        {lista.length === 0
          ? <Empty title="Sin inspecciones" hint="Es uno de los estándares mínimos." />
          : lista.slice(0, 12).map(ins => (
              <div key={ins.id} style={{ border: "1px solid var(--line)",
                   borderRadius: 8, padding: "10px 12px", marginTop: 8 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                              flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13.5 }}>{ins.inspection_code}</strong>
                  <Chip tone="info">{ins.inspection_type}</Chip>
                  {ins.location && <Chip>{ins.location}</Chip>}
                  {ins.abiertos > 0
                    ? <Chip tone="danger">{ins.abiertos} no conforme(s) sin cerrar</Chip>
                    : <Chip tone="ok">sin pendientes</Chip>}
                </div>
                {(ins.items || []).filter(i => i.result === "NO_CONFORME").map(it => (
                  <NoConforme key={it.id} item={it} abiertos={abiertos}
                              obrando={obrando} correr={correr}
                              onHecho={() => d.recargar()} />
                ))}
              </div>
            ))}
      </div>
    </Card>
  );
}

function NoConforme({ item, abiertos, obrando, correr, onHecho }) {
  const [hallazgo, setHallazgo] = useState("");

  if (item.finding_id) {
    return (
      <div style={{ marginTop: 8, fontSize: 12.5 }}>
        <Chip tone="ok">ligado a hallazgo {item.finding_id}</Chip>{" "}
        <span style={{ opacity: .8 }}>{item.item}</span>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 10, borderTop: "1px dashed var(--line)", paddingTop: 8 }}>
      <div style={{ fontSize: 12.5 }}>
        <Chip tone="danger">no conforme</Chip>{" "}
        <strong>{item.item}</strong>
        {item.observation && <span style={{ opacity: .8 }}> — {item.observation}</span>}
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Sel label="Hallazgo que recoge la acción" value={hallazgo}
             onChange={setHallazgo} disabled={obrando}
             vacio={abiertos.length ? "Elija un hallazgo abierto…" : "Sin hallazgos abiertos"}
             opciones={abiertos.map(h => ({ v: h.id,
               t: `${h.finding_code} — ${String(h.description || "").slice(0, 50)}` }))} />
        <Btn variant="primary" disabled={obrando || !hallazgo}
             onClick={() => correr(async () => {
               const r = await apiFetch(`/sst/inspection-items/${item.id}/finding`,
                 { method: "PATCH", body: { finding_id: Number(hallazgo) } });
               onHecho?.(); return r;
             }, "No conforme ligado a su hallazgo.")}>
          Ligar
        </Btn>
      </div>
      {/* Igual que en los pendientes de accidentes: el sistema NO crea el
          hallazgo solo. Quién queda responsable y con qué plazo es decisión de
          una persona, y un hallazgo sin responsable es uno que nadie cierra. */}
      {abiertos.length === 0 && (
        <p style={{ margin: "6px 0 0", fontSize: 12, opacity: .75 }}>
          No hay hallazgos abiertos. Levántelo en Gestión, con responsable y
          plazo, y vuelva acá a ligarlo.
        </p>
      )}
    </div>
  );
}

// ─── 3 · Entrega de dotación ────────────────────────────────────────────────

function Dotacion({ obrando, correr }) {
  const d = useDatos("/sst/ppe");
  const [f, setF] = useState({ person_name: "", person_document: "", position: "",
                               reason: "NUEVO" });
  const [items, setItems] = useState([{ item: "", qty: "1", talla: "" }]);
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const lista = d.datos?.deliveries ?? [];
  const conTexto = items.filter(i => i.item.trim());
  const puede = f.person_name.trim() && f.person_document.trim() && conTexto.length;

  return (
    <Card>
      <div style={titulo}>
        <strong>Entrega de dotación</strong>
        <Chip tone="info">{lista.length} entregas</Chip>
      </div>
      <Fallo error={d.error} que="las entregas de dotación" onRecargar={d.recargar} />

      <div style={{ ...fila, marginTop: 12 }}>
        <Txt label="Nombre" value={f.person_name} onChange={set("person_name")}
             disabled={obrando} />
        <Txt label="Documento" value={f.person_document} onChange={set("person_document")}
             disabled={obrando} ph="CC 1.000.000" />
        <Txt label="Cargo" value={f.position} onChange={set("position")}
             disabled={obrando} />
        <Sel label="Motivo" value={f.reason} onChange={set("reason")} disabled={obrando}
             opciones={["NUEVO", "REPOSICION", "DETERIORO", "VENCIMIENTO", "CAMBIO_CARGO"]} />
      </div>

      {items.map((it, i) => (
        <div key={i} style={{ ...fila, marginTop: 8 }}>
          <Txt label={i === 0 ? "Elemento" : ""} value={it.item} disabled={obrando}
               onChange={v => setItems(xs => xs.map((x, j) => j === i ? { ...x, item: v } : x))}
               ph="Casco con barboquejo" />
          <Txt label={i === 0 ? "Cantidad" : ""} tipo="number" value={it.qty}
               disabled={obrando}
               onChange={v => setItems(xs => xs.map((x, j) => j === i ? { ...x, qty: v } : x))} />
          <Txt label={i === 0 ? "Talla" : ""} value={it.talla} disabled={obrando}
               onChange={v => setItems(xs => xs.map((x, j) => j === i ? { ...x, talla: v } : x))} />
          {items.length > 1 && (
            <Btn disabled={obrando}
                 onClick={() => setItems(xs => xs.filter((_, j) => j !== i))}>Quitar</Btn>
          )}
        </div>
      ))}

      <div style={{ ...fila, marginTop: 10 }}>
        <Btn disabled={obrando}
             onClick={() => setItems(xs => [...xs, { item: "", qty: "1", talla: "" }])}>
          Agregar elemento
        </Btn>
        <Btn variant="primary" disabled={obrando || !puede}
             onClick={() => correr(async () => {
               const r = await apiFetch("/sst/ppe", { method: "POST", body: {
                 person_name: f.person_name.trim(),
                 person_document: f.person_document.trim(),
                 position: f.position.trim() || null, reason: f.reason,
                 items: conTexto.map(i => ({ item: i.item.trim(),
                   qty: Number(i.qty) || 1, talla: i.talla.trim() || null })) } });
               setF({ person_name: "", person_document: "", position: "", reason: "NUEVO" });
               setItems([{ item: "", qty: "1", talla: "" }]);
               d.recargar(); return r;
             }, "Entrega registrada. Falta la firma de quien recibe.")}>
          Registrar entrega
        </Btn>
      </div>

      {/* La entrega vale como prueba cuando está FIRMADA, y la firma se hace en
          la pantalla de firmas: no se duplica acá. Decirlo evita que alguien
          crea que registrar la entrega ya la soporta. */}
      <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
        Una entrega sin firma no prueba que la persona recibió. La firma se
        registra en Firmas, sobre esta entrega.
        {!puede && " El nombre, el documento y al menos un elemento son obligatorios."}
      </p>

      <div style={{ marginTop: 14 }}>
        {lista.length === 0
          ? <Empty title="Sin entregas registradas" />
          : <Table head={["Código", "Persona", "Elementos", "Motivo", "Firmada"]}>
              {/* GOS-160 · La fila se llama `ent` y no `e`.
                  `e` es el evento del navegador en todo este archivo —y en todo
                  el repositorio—, así que una fila llamada `e` hace que
                  `e.target` y `e.delivery_code` sean indistinguibles para
                  cualquier detector que busque por nombre. Es la misma colisión
                  de ancla de una letra que ya costó tres falsos positivos en la
                  detectora de campos. Se arregla el nombre, no el detector. */}
              {lista.slice(0, 30).map(ent => (
                <tr key={ent.id}>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{ent.delivery_code}</td>
                  <td>{ent.person_name}</td>
                  <td>{(ent.items || []).map(i => i.item).join(", ") || "—"}</td>
                  <td><Chip>{ent.reason}</Chip></td>
                  <td>{ent.signed
                    ? <Chip tone="ok">firmada</Chip>
                    : <Chip tone="warn">sin firma</Chip>}</td>
                </tr>
              ))}
            </Table>}
      </div>
    </Card>
  );
}

// ─── 4 · Exámenes médicos ocupacionales ─────────────────────────────────────

function Examenes({ obrando, correr }) {
  const d = useDatos("/sst/medical-exams");
  const [f, setF] = useState({ person_name: "", person_document: "", position: "",
    exam_type: "INGRESO", performed_at: "", valid_until: "", provider: "",
    aptitude: "", restrictions: "" });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const lista = d.datos?.exams ?? [];
  const puede = f.person_name.trim() && f.person_document.trim() && f.performed_at;

  return (
    <Card>
      <div style={titulo}>
        <strong>Exámenes médicos ocupacionales</strong>
        <Chip tone="info">{lista.length} registrados</Chip>
      </div>
      <Fallo error={d.error} que="los exámenes médicos" onRecargar={d.recargar} />

      {/* EL DIAGNÓSTICO NO TIENE CASILLA. El servidor rechaza la petición que lo
          mande, y se dice ACÁ para que nadie lo escriba en restricciones, que es
          por donde entraría igual. */}
      <Card tone="warn" compact style={{ marginTop: 10 }}>
        El <strong>diagnóstico</strong> no se registra en el sistema: queda en
        custodia del médico. Acá va la <strong>aptitud</strong> —apto, apto con
        restricción, no apto— y las restricciones que el empleador debe cumplir.
        No escriba diagnósticos en las restricciones.
      </Card>

      <div style={{ ...fila, marginTop: 12 }}>
        <Txt label="Nombre" value={f.person_name} onChange={set("person_name")}
             disabled={obrando} />
        <Txt label="Documento" value={f.person_document} onChange={set("person_document")}
             disabled={obrando} />
        <Txt label="Cargo" value={f.position} onChange={set("position")}
             disabled={obrando} />
        <Sel label="Tipo" value={f.exam_type} onChange={set("exam_type")}
             opciones={EXAMENES} disabled={obrando} />
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Txt label="Fecha" tipo="date" value={f.performed_at}
             onChange={set("performed_at")} disabled={obrando} />
        <Txt label="Vigente hasta" tipo="date" value={f.valid_until}
             onChange={set("valid_until")} disabled={obrando}
             hint="Sin esto no se puede avisar del vencimiento" />
        <Txt label="Proveedor" value={f.provider} onChange={set("provider")}
             disabled={obrando} ph="IPS ocupacional" />
        <Sel label="Aptitud" value={f.aptitude} onChange={set("aptitude")}
             disabled={obrando} vacio="Sin concepto"
             opciones={["APTO", "APTO_CON_RESTRICCIONES", "NO_APTO", "APLAZADO"]} />
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Txt label="Restricciones" value={f.restrictions} onChange={set("restrictions")}
             disabled={obrando} ph="No levantar más de 15 kg" />
        <Btn variant="primary" disabled={obrando || !puede}
             onClick={() => correr(async () => {
               const r = await apiFetch("/sst/medical-exams", { method: "POST", body: {
                 person_name: f.person_name.trim(),
                 person_document: f.person_document.trim(),
                 position: f.position.trim() || null, exam_type: f.exam_type,
                 performed_at: f.performed_at, valid_until: f.valid_until || null,
                 provider: f.provider.trim() || null, aptitude: f.aptitude || null,
                 restrictions: f.restrictions.trim() || null } });
               setF({ person_name: "", person_document: "", position: "",
                 exam_type: "INGRESO", performed_at: "", valid_until: "",
                 provider: "", aptitude: "", restrictions: "" });
               d.recargar(); return r;
             }, "Examen registrado.")}>
          Registrar examen
        </Btn>
      </div>
      {!puede && (
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .7 }}>
          El nombre, el documento y la fecha son obligatorios.
        </p>
      )}

      <div style={{ marginTop: 14 }}>
        {lista.length === 0
          ? <Empty title="Sin exámenes registrados" />
          : <Table head={["Código", "Persona", "Tipo", "Realizado", "Vigente hasta", "Aptitud"]}>
              {lista.slice(0, 30).map(ex => (
                <tr key={ex.exam_code}>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{ex.exam_code}</td>
                  <td>{ex.person_name}</td>
                  <td><Chip>{String(ex.exam_type).replace(/_/g, " ")}</Chip></td>
                  <td>{fmtFecha(ex.performed_at)}</td>
                  <td>{ex.valid_until ? fmtFecha(ex.valid_until)
                    : <span style={{ opacity: .6, fontSize: 12 }}>sin vigencia</span>}</td>
                  <td>{ex.aptitude
                    ? <Chip tone={ex.aptitude === "NO_APTO" ? "danger"
                        : ex.aptitude === "APTO" ? "ok" : "warn"}>
                        {String(ex.aptitude).replace(/_/g, " ")}
                      </Chip>
                    : "—"}</td>
                </tr>
              ))}
            </Table>}
      </div>
    </Card>
  );
}

// ─── 5 · Autoevaluación de estándares mínimos ───────────────────────────────

function Autoevaluacion({ obrando, correr }) {
  const d = useDatos("/sst/assessments");
  const [anio, setAnio] = useState(String(new Date().getFullYear()));
  const [conjunto, setConjunto] = useState("60");
  const [abierta, setAbierta] = useState(null);

  const lista = d.datos?.assessments ?? [];

  return (
    <Card>
      <div style={titulo}>
        <strong>Autoevaluación de estándares mínimos</strong>
        <Chip tone="info">{lista.length} años</Chip>
      </div>
      <Fallo error={d.error} que="las autoevaluaciones" onRecargar={d.recargar} />

      <div style={{ ...fila, marginTop: 12 }}>
        <Txt label="Año" tipo="number" value={anio} onChange={setAnio} disabled={obrando} />
        <Sel label="Estándares" value={conjunto} onChange={setConjunto} disabled={obrando}
             opciones={[{ v: "7", t: "7 — hasta 10 trabajadores, riesgo I-III" },
                        { v: "21", t: "21 — 11 a 50 trabajadores, riesgo I-III" },
                        { v: "60", t: "60 — más de 50, o riesgo IV-V" }]} />
        <Btn variant="primary" disabled={obrando || !anio}
             onClick={() => correr(async () => {
               const r = await apiFetch("/sst/assessments", { method: "POST",
                 body: { year: Number(anio), standard_set: conjunto } });
               d.recargar(); return r;
             }, "Autoevaluación abierta.")}>
          Abrir autoevaluación
        </Btn>
      </div>
      <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
        El número de estándares depende del tamaño de la empresa y de su clase de
        riesgo. El sistema no lo decide: lo elige quien responde por el sistema
        de gestión.
      </p>

      <div style={{ marginTop: 14 }}>
        {lista.length === 0
          ? <Empty title="Sin autoevaluaciones"
                   hint="Es el autodiagnóstico anual de la Resolución 0312." />
          : lista.map(a => (
              <div key={a.id} style={{ border: "1px solid var(--line)", borderRadius: 8,
                   padding: "10px 12px", marginTop: 8 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                              flexWrap: "wrap" }}>
                  <strong>{a.year}</strong>
                  <Chip>{a.standard_set} estándares</Chip>
                  {a.score?.items > 0
                    ? <>
                        <Chip mono>{a.score.total} puntos</Chip>
                        <Chip tone={a.rating === "ACEPTABLE" ? "ok"
                          : a.rating === "CRITICO" ? "danger" : "warn"}>
                          {String(a.rating || a.score.rating || "").replace(/_/g, " ")}
                        </Chip>
                      </>
                    : <Chip tone="warn">sin calificar — 0 estándares</Chip>}
                  <Btn disabled={obrando}
                       onClick={() => setAbierta(abierta === a.id ? null : a.id)}>
                    {abierta === a.id ? "Cerrar" : "Calificar estándares"}
                  </Btn>
                </div>
                {abierta === a.id && (
                  <Estandares id={a.id} obrando={obrando} correr={correr}
                              onHecho={() => d.recargar()} />
                )}
              </div>
            ))}
      </div>
    </Card>
  );
}

// Los estándares se escriben uno por uno. NO hay catálogo de los sesenta en el
// sistema, y no me lo invento: los códigos y los puntajes los fija la
// Resolución 0312 y transcribirlos de memoria pondría puntajes equivocados en
// la calificación que la empresa reporta. Queda nombrado como hueco: con la
// tabla oficial, esto se vuelve una lista para marcar.
function Estandares({ id, obrando, correr, onHecho }) {
  const [filas, setFilas] = useState([
    { standard_code: "", standard_name: "", cycle: "PLANEAR", max_score: "",
      obtained: "", complies: "NO", justification: "" }]);

  const cambiar = (i, k, v) => setFilas(xs => xs.map((x, j) => j === i ? { ...x, [k]: v } : x));
  const completas = filas.filter(f => f.standard_code.trim() && f.max_score !== "");

  return (
    <div style={{ marginTop: 10, borderTop: "1px dashed var(--line)", paddingTop: 10 }}>
      {filas.map((f, i) => (
        <div key={i} style={{ ...fila, marginTop: 8 }}>
          <Txt label={i === 0 ? "Código" : ""} value={f.standard_code} disabled={obrando}
               onChange={v => cambiar(i, "standard_code", v)} ph="1.1.1" />
          <Txt label={i === 0 ? "Estándar" : ""} value={f.standard_name} disabled={obrando}
               onChange={v => cambiar(i, "standard_name", v)}
               ph="Responsable del SG-SST" />
          <Sel label={i === 0 ? "Ciclo" : ""} value={f.cycle} disabled={obrando}
               onChange={v => cambiar(i, "cycle", v)}
               opciones={["PLANEAR", "HACER", "VERIFICAR", "ACTUAR"]} />
          <Txt label={i === 0 ? "Puntaje máximo" : ""} tipo="number" value={f.max_score}
               disabled={obrando} onChange={v => cambiar(i, "max_score", v)} ph="0.5" />
          <Txt label={i === 0 ? "Obtenido" : ""} tipo="number" value={f.obtained}
               disabled={obrando} onChange={v => cambiar(i, "obtained", v)} />
          <Sel label={i === 0 ? "Cumple" : ""} value={f.complies} disabled={obrando}
               onChange={v => cambiar(i, "complies", v)}
               opciones={["SI", "NO", "NO_APLICA"]} />
          <Txt label={i === 0 ? "Justificación" : ""} value={f.justification}
               disabled={obrando} onChange={v => cambiar(i, "justification", v)} />
          {filas.length > 1 && (
            <Btn disabled={obrando}
                 onClick={() => setFilas(xs => xs.filter((_, j) => j !== i))}>Quitar</Btn>
          )}
        </div>
      ))}
      <div style={{ ...fila, marginTop: 10 }}>
        <Btn disabled={obrando}
             onClick={() => setFilas(xs => [...xs, { standard_code: "", standard_name: "",
               cycle: "PLANEAR", max_score: "", obtained: "", complies: "NO",
               justification: "" }])}>
          Agregar estándar
        </Btn>
        <Btn variant="primary" disabled={obrando || !completas.length}
             onClick={() => correr(async () => {
               const r = await apiFetch(`/sst/assessments/${id}/items`, {
                 method: "PUT", body: { items: completas.map(f => ({
                   standard_code: f.standard_code.trim(),
                   standard_name: f.standard_name.trim() || f.standard_code.trim(),
                   cycle: f.cycle, max_score: Number(f.max_score) || 0,
                   obtained: Number(f.obtained) || 0, complies: f.complies,
                   justification: f.justification.trim() || null })) } });
               onHecho?.();
               return { ...r, aviso: r?.score
                 ? `Calificación: ${r.score.total} puntos sobre ${r.score.items} ` +
                   `estándar(es) — ${String(r.score.rating || "").replace(/_/g, " ")}.`
                 : null };
             }, "Estándares calificados.")}>
          Guardar {completas.length || ""} estándar(es)
        </Btn>
      </div>
      <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
        Los códigos y puntajes los fija la Resolución 0312. El sistema no los
        trae: transcribirlos de memoria pondría puntajes equivocados en la
        calificación que se reporta. Guardar un estándar dos veces lo
        reemplaza, no lo duplica.
      </p>
    </div>
  );
}

// ─── 6 · Ejecutar una actividad del plan anual ──────────────────────────────

function PlanAnual({ obrando, correr }) {
  const planes = useDatos("/sst/plans");
  const [plan, setPlan] = useState("");
  const lista = planes.datos?.plans ?? [];
  const elegido = plan || (lista[0]?.id ? String(lista[0].id) : "");
  const act = useDatos(elegido ? `/sst/plans/${elegido}/activities` : null);
  const actividades = act.datos?.activities ?? [];
  const pendientes = actividades.filter(a => a.status !== "EJECUTADA");

  return (
    <Card>
      <div style={titulo}>
        <strong>Plan anual — dar por ejecutada una actividad</strong>
        {pendientes.length > 0 && <Chip tone="warn">{pendientes.length} pendientes</Chip>}
      </div>
      <Fallo error={planes.error || act.error} que="el plan anual"
             onRecargar={() => { planes.recargar(); act.recargar(); }} />

      {lista.length > 1 && (
        <div style={{ ...fila, marginTop: 12 }}>
          <Sel label="Plan" value={elegido} onChange={setPlan} disabled={obrando}
               opciones={lista.map(p => ({ v: p.id, t: `${p.year}` }))} />
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        {lista.length === 0
          ? <Empty title="Sin plan anual"
                   hint="El plan de trabajo anual es uno de los estándares mínimos." />
          : pendientes.length === 0
            ? <Empty icon="✓" title="Todas las actividades están ejecutadas" />
            : pendientes.map(a => (
                <Actividad key={a.id} a={a} obrando={obrando} correr={correr}
                           onHecho={() => { act.recargar(); planes.recargar(); }} />
              ))}
      </div>
    </Card>
  );
}

function Actividad({ a, obrando, correr, onHecho }) {
  const [ev, setEv] = useState("");
  const [fecha, setFecha] = useState("");
  const [nota, setNota] = useState("");

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8,
                  padding: "10px 12px", marginTop: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13.5 }}>{a.description}</strong>
        <Chip tone="info">{a.phva}</Chip>
        {a.planned_date && <Chip mono>planeada {fmtFecha(a.planned_date)}</Chip>}
      </div>
      <div style={{ ...fila, marginTop: 10 }}>
        <Txt label="Evidencia" value={ev} onChange={setEv} disabled={obrando}
             ph="ACTA-CAP-2026-014" />
        <Txt label="Fecha de ejecución" tipo="date" value={fecha} onChange={setFecha}
             disabled={obrando} hint="Vacío: hoy" />
        <Txt label="Nota" value={nota} onChange={setNota} disabled={obrando} />
        <Btn variant="primary" disabled={obrando || !ev.trim()}
             onClick={() => correr(async () => {
               const r = await apiFetch(`/sst/activities/${a.id}/execute`, {
                 method: "POST", body: { evidence_ref: ev.trim(),
                   executed_date: fecha || undefined, note: nota.trim() || null } });
               onHecho?.();
               // El campo se llama `avance_pct`. Escribí `percent` y `pct` de
               // memoria, y el respaldo «—» habría escondido el error: el aviso
               // habría dicho «Avance del plan: —%» sin que nada fallara. Lo
               // leí del servidor en vez de suponerlo.
               return { ...r, aviso: r?.progress?.avance_pct != null
                 ? `Actividad ejecutada. Avance del plan: ${r.progress.avance_pct}%.`
                 : "Actividad ejecutada." };
             }, "Actividad ejecutada.")}>
          Dar por ejecutada
        </Btn>
      </div>
      {/* La regla es del servidor y la pantalla la dice ANTES de intentar, no
          después de un error: una actividad sin evidencia no cuenta para el
          avance del plan. */}
      {!ev.trim() && (
        <p style={{ margin: "6px 0 0", fontSize: 12, opacity: .75 }}>
          Sin referencia de evidencia no cuenta para el avance del plan.
        </p>
      )}
    </div>
  );
}

// ─── La pantalla ────────────────────────────────────────────────────────────

const PESTANAS = [
  // GOS-475 · El tablero va PRIMERO: es lo que alguien mira para saber si hay
  // algo vencido hoy. Las demás pestañas son para registrar; ésta es para
  // enterarse. La ruta existía y ninguna pantalla la llamaba.
  { k: "tablero", t: "Tablero", C: TableroSst },
  { k: "peligros", t: "Peligros", C: Peligros },
  { k: "inspecciones", t: "Inspecciones", C: Inspecciones },
  { k: "dotacion", t: "Dotación", C: Dotacion },
  { k: "examenes", t: "Exámenes", C: Examenes },
  { k: "autoevaluacion", t: "Autoevaluación", C: Autoevaluacion },
  { k: "plan", t: "Plan anual", C: PlanAnual },
];

export function Sst() {
  const [cual, setCual] = useState("tablero");
  const { obrando, correr, Aviso } = useAccion();
  const Actual = (PESTANAS.find(p => p.k === cual) || PESTANAS[0]).C;

  return (
    <>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {PESTANAS.map(p => (
          <Btn key={p.k} variant={cual === p.k ? "primary" : "default"}
               onClick={() => setCual(p.k)}>{p.t}</Btn>
        ))}
      </div>

      <Aviso />

      <Actual obrando={obrando} correr={correr} />

      {/* Los dos huecos nombrados, donde el usuario los ve, en vez de solo en un
          comentario que nadie abre. */}
      <Card compact style={{ marginTop: 14, fontSize: 12.5, opacity: .85 }}>
        Dos cosas que esta pantalla todavía no puede hacer, y por qué:
        no asocia un peligro ni una inspección a un <strong>proceso</strong>
        —ninguna ruta del sistema lista los procesos, y escribir el número a mano
        es como un peligro queda colgado del proceso equivocado—; y no trae el
        catálogo de los <strong>estándares mínimos</strong>, porque sus códigos y
        puntajes los fija la resolución y transcribirlos de memoria pondría
        cifras equivocadas en lo que se reporta.
      </Card>
    </>
  );
}

export default Sst;
