// GOS-171 · La pantalla de la torre de control. Tres endpoints sin camino.
//
// QUÉ CUBRE
//
//   POST /control-tower/freight/check-floor  el flete contra el mínimo oficial
//   POST /control-tower/issues/evaluate      la novedad y su plazo legal
//   POST /control-tower/rndc/enqueue         encolar el reporte al RNDC
//
// LA DECISIÓN QUE DEFINE ESTA PANTALLA
//
// Los dos primeros endpoints contestan `ok: false` cuando la respuesta es
// «no»: un flete por debajo del mínimo oficial vuelve como
// `FREIGHT_BELOW_MINIMUM`, con el faltante calculado.
//
// Eso NO es un fallo, es la respuesta. Si la pantalla lo pintara como error
// —«algo salió mal, reintente»— escondería justamente el dato por el que se
// preguntó, y quien despacha reintentaría la misma consulta esperando otro
// resultado.
//
// Así que acá un `ok: false` esperado se muestra como RESULTADO, en rojo, con
// su cifra. Lo que sí se trata como fallo es un error que la pantalla no espera.
//
// POR QUÉ LOS TRES IMPORTAN
//
// · El flete bajo el mínimo: el registro nacional NO expide manifiesto, así que
//   el viaje no sale. Enterarse en el puesto de control es un camión parado.
// · El plazo de la novedad: el del artículo 1028 se cuenta desde la ENTREGA, y
//   un reclamo presentado fuera de plazo con un papel que dice que estaba en
//   plazo pierde el derecho Y el papel.
// · La cola del RNDC: guardar y reenviar con idempotencia. Si el registro no
//   responde, el despacho no se detiene y el reporte se reintenta.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const fila = { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" };
const titulo = { display: "flex", justifyContent: "space-between",
                 alignItems: "baseline", gap: 10, flexWrap: "wrap" };

const num = (v) => Number(v ?? 0).toLocaleString("es-CO",
  { minimumFractionDigits: 0, maximumFractionDigits: 2 });

function Txt({ label, value, onChange, disabled, ph, hint, tipo = "text" }) {
  return (
    <Field label={label} hint={hint}>
      <input type={tipo} style={inputEstilo} value={value} disabled={disabled}
             placeholder={ph} onChange={e => onChange(e.target.value)} />
    </Field>
  );
}

// ─── Una llamada cuyo «no» es una respuesta ─────────────────────────────────
//
// `apiFetch` lanza cuando el servidor contesta un código de error, y para estos
// dos endpoints eso convertiría la respuesta en una excepción. Esta función
// atrapa el caso y devuelve el cuerpo, de modo que la pantalla pueda pintarlo.
//
// Y distingue los dos casos a propósito: si el error NO es uno de los
// esperados, se vuelve a lanzar. Tragarse todos los errores es cómo una
// pantalla acaba mostrando «no cumple» cuando lo que pasó es que el servidor
// está caído.
async function preguntar(ruta, cuerpo, esperados) {
  try {
    return await apiFetch(ruta, { method: "POST", body: cuerpo });
  } catch (e) {
    const cuerpoError = e?.body ?? e?.data ?? null;
    const codigo = cuerpoError?.error ?? e?.error ?? null;
    if (codigo && esperados.includes(codigo)) return { ...cuerpoError, ok: false };
    throw e;
  }
}

// ─── 1 · El piso del flete ──────────────────────────────────────────────────

function PisoDelFlete({ obrando, correr }) {
  const [f, setF] = useState({ freightValue: "", sicetacMinimum: "" });
  const [r, setR] = useState(null);
  const set = (k) => (v) => { setF(x => ({ ...x, [k]: v })); setR(null); };
  const puede = Number(f.freightValue) > 0;

  return (
    <Card>
      <div style={titulo}><strong>El flete contra el mínimo oficial</strong></div>
      <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
        El registro nacional <strong>no expide manifiesto</strong> por debajo del
        mínimo oficial. Se pregunta antes de cerrar el flete, no en el puesto de
        control.
      </p>

      <div style={{ ...fila, marginTop: 12 }}>
        <Txt label="Flete acordado" tipo="number" value={f.freightValue}
             onChange={set("freightValue")} disabled={obrando} ph="2400000" />
        <Txt label="Mínimo oficial" tipo="number" value={f.sicetacMinimum}
             onChange={set("sicetacMinimum")} disabled={obrando} ph="2600000"
             hint="Vacío: el sistema lo dice y no compara" />
        <Btn variant="primary" disabled={obrando || !puede}
             onClick={() => correr(async () => {
               const res = await preguntar("/control-tower/freight/check-floor", {
                 freightValue: Number(f.freightValue),
                 sicetacMinimum: f.sicetacMinimum === ""
                   ? null : Number(f.sicetacMinimum),
               }, ["FREIGHT_BELOW_MINIMUM"]);
               setR(res);
               // El aviso dice lo que PASÓ, no «listo»: un «listo» sobre un
               // flete rechazado es lo que hace que nadie lea el resultado.
               return { ...res, aviso: res.ok === false
                 ? `El flete está ${num(res.shortfall)} por debajo del mínimo: ` +
                   `el manifiesto no se expide.`
                 : res.checked === false
                   ? "Sin referencia del mínimo oficial: no se comparó nada."
                   : `El flete está ${num(res.margin)} por encima del mínimo.` };
             }, "Comparación hecha.")}>
          Comparar
        </Btn>
      </div>

      {r && r.ok === false && (
        <Card tone="danger" style={{ marginTop: 12 }}>
          <strong>El manifiesto no se expide con este flete.</strong>
          <div style={{ marginTop: 8, display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Chip mono>flete {num(r.freight)}</Chip>
            <Chip mono>mínimo {num(r.minimum)}</Chip>
            <Chip mono tone="danger">faltan {num(r.shortfall)}</Chip>
          </div>
          {r.detail && (
            <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>{r.detail}</p>
          )}
        </Card>
      )}

      {r?.ok && r.checked && (
        <Card tone="ok" style={{ marginTop: 12 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Chip tone="ok">por encima del mínimo</Chip>
            <Chip mono>margen {num(r.margin)}</Chip>
          </div>
        </Card>
      )}

      {/* `checked: false` no es «cumple»: es «no se comparó». La diferencia es
          la que separa un flete verificado de uno que nadie verificó, y sin
          decirla el verde sería mentira. */}
      {r?.ok && r.checked === false && (
        <Card tone="warn" style={{ marginTop: 12 }}>
          <strong>No se comparó nada.</strong>
          <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>
            {r.note || "Sin referencia del mínimo oficial."} Esto no quiere decir
            que el flete cumpla: quiere decir que nadie lo verificó.
          </p>
        </Card>
      )}
    </Card>
  );
}

// ─── 2 · La novedad y su plazo ──────────────────────────────────────────────

function Novedad({ obrando, correr }) {
  const [f, setF] = useState({ deliveredAt: "", detectedAt: "", notorious: "no",
    cargoMeasure: "PESO", plannedKg: "", quantityKg: "", quantityUnits: "",
    tolerancePct: "", detectedPlace: "" });
  const [r, setR] = useState(null);
  const set = (k) => (v) => { setF(x => ({ ...x, [k]: v })); setR(null); };
  const porPeso = f.cargoMeasure === "PESO";
  const puede = f.deliveredAt && f.detectedAt;

  return (
    <Card>
      <div style={titulo}>
        <strong>Novedad del flete y su plazo</strong>
        {r && (
          <Chip tone={r.within_deadline ? "ok" : "danger"}>
            {r.within_deadline ? "en plazo" : "fuera de plazo"}
          </Chip>
        )}
      </div>
      <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
        El plazo del artículo 1028 se cuenta desde la <strong>entrega</strong>, no
        desde que se detectó. Un reclamo fuera de plazo con un papel que diga que
        estaba en plazo pierde el derecho <em>y</em> el papel.
      </p>

      <div style={{ ...fila, marginTop: 12 }}>
        <Txt label="Fecha de entrega" tipo="date" value={f.deliveredAt}
             onChange={set("deliveredAt")} disabled={obrando} />
        <Txt label="Fecha en que se detectó" tipo="date" value={f.detectedAt}
             onChange={set("detectedAt")} disabled={obrando} />
        <Field label="¿Daño notorio?"
               hint="Notorio: el plazo vence el mismo día de la entrega">
          <select style={inputEstilo} value={f.notorious} disabled={obrando}
                  onChange={e => set("notorious")(e.target.value)}>
            <option value="no">No — se detectó después</option>
            <option value="si">Sí — evidente al recibir</option>
          </select>
        </Field>
        <Txt label="Lugar" value={f.detectedPlace} onChange={set("detectedPlace")}
             disabled={obrando} />
      </div>

      <div style={{ ...fila, marginTop: 10 }}>
        <Field label="¿Cómo se mide la carga?">
          <select style={inputEstilo} value={f.cargoMeasure} disabled={obrando}
                  onChange={e => set("cargoMeasure")(e.target.value)}>
            <option value="PESO">Por peso</option>
            <option value="UNIDADES">Por unidades contadas</option>
          </select>
        </Field>
        <Txt label="Cantidad planeada (kg)" tipo="number" value={f.plannedKg}
             onChange={set("plannedKg")} disabled={obrando} />
        {porPeso
          ? <Txt label="Cantidad entregada (kg)" tipo="number" value={f.quantityKg}
                 onChange={set("quantityKg")} disabled={obrando} />
          : <Txt label="Unidades entregadas" tipo="number" value={f.quantityUnits}
                 onChange={set("quantityUnits")} disabled={obrando}
                 hint="Contada, no pesada" />}
        <Txt label="Tolerancia (%)" tipo="number" value={f.tolerancePct}
             onChange={set("tolerancePct")} disabled={obrando} ph="0.5" />
        <Btn variant="primary" disabled={obrando || !puede}
             onClick={() => correr(async () => {
               const res = await preguntar("/control-tower/issues/evaluate", {
                 deliveredAt: f.deliveredAt, detectedAt: f.detectedAt,
                 notorious: f.notorious === "si",
                 cargoMeasure: f.cargoMeasure,
                 plannedKg: f.plannedKg === "" ? null : Number(f.plannedKg),
                 quantityKg: f.quantityKg === "" ? null : Number(f.quantityKg),
                 quantityUnits: f.quantityUnits === ""
                   ? null : Number(f.quantityUnits),
                 tolerancePct: f.tolerancePct === ""
                   ? null : Number(f.tolerancePct),
                 detectedPlace: f.detectedPlace.trim() || null,
               }, []);
               setR(res);
               return res;
             }, "Novedad evaluada.")}>
          Evaluar
        </Btn>
      </div>

      {!puede && (
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
          Las dos fechas son obligatorias: sin ellas no hay plazo que contar.
        </p>
      )}

      {r && (
        <Card tone={r.fechas_incoherentes ? "danger"
          : r.claimable ? "ok" : "warn"} style={{ marginTop: 12 }}>
          {/* LAS FECHAS AL REVÉS, PRIMERO Y EN ROJO. Es el defecto 34 de la
              auditoría: con la detección antes de la entrega, el reclamo salía
              SIEMPRE en plazo. Las dos casillas están juntas en el formulario y
              se intercambian, así que esto no es una rareza: es lo que pasa. */}
          {r.fechas_incoherentes && (
            <p style={{ margin: 0 }}>
              <strong>Las fechas están al revés:</strong> la detección es anterior
              a la entrega. Con esas fechas el plazo no se puede contar, y un
              reclamo que dijera estar en plazo sería falso. Revise cuál es cuál.
            </p>
          )}

          <div style={{ marginTop: r.fechas_incoherentes ? 10 : 0,
                        display: "flex", gap: 10, flexWrap: "wrap" }}>
            {r.protest_deadline && (
              <Chip mono tone={r.within_deadline ? "ok" : "danger"}>
                vence el {fmtFecha(r.protest_deadline)}
              </Chip>
            )}
            <Chip mono>se mide por {String(r.cargo_measure || "").toLowerCase()}</Chip>
            {r.cargo_measure === "PESO"
              ? <>
                  {r.tolerance_kg != null && <Chip mono>tolerancia {num(r.tolerance_kg)} kg</Chip>}
                  {r.excess_kg != null && (
                    <Chip mono tone={r.excess_kg > 0 ? "danger" : "neutral"}>
                      faltante {num(r.excess_kg)} kg
                    </Chip>
                  )}
                </>
              : <>
                  {r.tolerance_units != null && <Chip mono>tolerancia {num(r.tolerance_units)} u</Chip>}
                  {r.excess_units != null && (
                    <Chip mono tone={r.excess_units > 0 ? "danger" : "neutral"}>
                      faltante {num(r.excess_units)} u
                    </Chip>
                  )}
                </>}
            <Chip tone={r.claimable ? "ok" : "warn"}>
              {r.claimable ? "se puede reclamar" : "no reclamable"}
            </Chip>
          </div>

          {r.responsable_sugerido && (
            <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>
              Responsable sugerido: <strong>{r.responsable_sugerido}</strong>. Es
              una sugerencia del sistema, no una imputación: quién responde lo
              decide quien revisa el caso.
            </p>
          )}
          {r.warning && (
            <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>{r.warning}</p>
          )}
        </Card>
      )}
    </Card>
  );
}

// ─── 3 · La cola del RNDC ───────────────────────────────────────────────────

function Rndc({ obrando, correr }) {
  const cola = useDatos("/control-tower/rndc/queue");
  const [f, setF] = useState({ processId: "", processName: "", documentKind: "",
    dispatchId: "", payload: "" });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const filas = cola.datos?.queue ?? [];
  const puede = f.processId.trim();

  return (
    <>
      <Card>
        <div style={titulo}><strong>Encolar un reporte al RNDC</strong></div>
        <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
          Guardar y reenviar con <strong>idempotencia</strong>: si el registro no
          responde, el despacho no se detiene y el reporte se reintenta. Encolar
          el mismo proceso dos veces no duplica el envío.
        </p>

        <div style={{ ...fila, marginTop: 12 }}>
          <Txt label="Proceso del RNDC" value={f.processId}
               onChange={set("processId")} disabled={obrando} ph="11" />
          <Txt label="Nombre del proceso" value={f.processName}
               onChange={set("processName")} disabled={obrando}
               ph="Manifiesto de carga" />
          <Txt label="Documento" value={f.documentKind}
               onChange={set("documentKind")} disabled={obrando}
               ph="MANIFIESTO"
               hint="Sin esto el radicado no llega al despacho" />
          <Txt label="Despacho" tipo="number" value={f.dispatchId}
               onChange={set("dispatchId")} disabled={obrando} />
        </div>
        <div style={{ ...fila, marginTop: 10 }}>
          <Txt label="Cuerpo del envío" value={f.payload}
               onChange={set("payload")} disabled={obrando}
               hint="Lo que se le manda al registro" />
          <Btn variant="primary" disabled={obrando || !puede}
               onClick={() => correr(async () => {
                 const r = await apiFetch("/control-tower/rndc/enqueue",
                   { method: "POST", body: {
                     processId: f.processId.trim(),
                     processName: f.processName.trim() || null,
                     documentKind: f.documentKind.trim() || null,
                     dispatchId: f.dispatchId === "" ? null : Number(f.dispatchId),
                     payload: f.payload.trim() || null } });
                 cola.recargar();
                 // El duplicado NO es un error: es la idempotencia funcionando.
                 // Decirlo así evita que alguien lo reintente creyendo que falló.
                 return { ...r, aviso: r?.duplicate
                   ? `Ya estaba encolado (${r.status}). No se duplicó el envío: ` +
                     `es la idempotencia, no un fallo.`
                   : r?.aviso };
               }, "Reporte encolado.")}>
            Encolar
          </Btn>
        </div>

        {!puede && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
            El proceso del RNDC es obligatorio: es lo que identifica qué se
            reporta.
          </p>
        )}
        {/* El aviso del servidor cuando falta el documento llega al encolar y no
            al radicar, porque al radicar ya no se puede corregir sin rehacer el
            envío. La pantalla lo adelanta un paso más. */}
        {puede && !f.documentKind.trim() && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
            Sin decir qué documento es, el radicado que devuelva el registro no
            va a poder llegar al despacho.
          </p>
        )}
      </Card>

      <Card style={{ marginTop: 14 }}>
        <div style={titulo}>
          <strong>Cola de envíos</strong>
          <Chip tone="info">{filas.length}</Chip>
        </div>
        <Fallo error={cola.error} que="la cola del RNDC" onRecargar={cola.recargar} />
        <div style={{ marginTop: 12 }}>
          {filas.length === 0
            ? <Empty title="Sin envíos en cola" />
            : <Table head={["Proceso", "Documento", "Estado", "Radicado",
                            "Intentos", "Error"]}>
                {filas.slice(0, 50).map(q => (
                  <tr key={q.id}>
                    <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                      {q.process_id}
                      {q.process_name && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                          {q.process_name}
                        </div>
                      )}
                    </td>
                    <td>{q.document_kind
                      ? <Chip>{q.document_kind}</Chip>
                      : <Chip tone="warn">sin declarar</Chip>}</td>
                    <td><Chip tone={q.status === "RADICADO" ? "ok"
                      : q.status === "ERROR" ? "danger" : "warn"}>
                      {q.status}
                    </Chip></td>
                    <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                      {/* El radicado es con lo que el conductor responde en un
                          puesto de control: si no está, se dice. */}
                      {q.radication_no || <span style={{ opacity: .6 }}>—</span>}
                    </td>
                    <td style={{ fontFamily: "var(--font-mono)" }}>{q.attempts}</td>
                    <td style={{ fontSize: 12 }}>
                      {q.error_message
                        ? <span>{q.error_message}
                            {q.error_kind ? ` (${q.error_kind})` : ""}</span>
                        : "—"}
                    </td>
                  </tr>
                ))}
              </Table>}
        </div>
      </Card>
    </>
  );
}

// ─── La pantalla ────────────────────────────────────────────────────────────

const PESTANAS = [
  { k: "flete", t: "Piso del flete", C: PisoDelFlete },
  { k: "novedad", t: "Novedad y plazo", C: Novedad },
  { k: "rndc", t: "Cola del RNDC", C: Rndc },
];

export function TorreDeControl() {
  const [cual, setCual] = useState("flete");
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
    </>
  );
}

export default TorreDeControl;
