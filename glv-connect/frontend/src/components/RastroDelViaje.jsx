// GOS-197 · El rastro del viaje y las alertas sobre él.
//
// QUÉ CUBRE
//
//   GET/POST  /control-tower/dispatches/:id/positions
//   GET/POST  /control-tower/dispatches/:id/alerts
//   PATCH     /control-tower/alerts/:id
//
// POR QUÉ EXISTE
//
// `ct_positions` y `ct_alerts` tenían tabla, con sus columnas completas, y
// nadie las escribía. Una torre de control sin posiciones no puede decir dónde
// va el camión; sin alertas registradas no puede explicar después por qué avisó
// **ni demostrar que avisó**.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · «SIN RASTRO» NO ES «SIN NOVEDAD». Un despacho sin posiciones se pinta en
//     amarillo diciendo que no hay rastro, no en verde diciendo que todo va
//     bien. Un vacío presentado como normalidad es lo que hace que nadie
//     pregunte por el camión que dejó de reportar.
//
// 2 · LA ÚLTIMA POSICIÓN ES LA MÁS RECIENTE DEL CAMIÓN, no la que llegó de
//     último. Las posiciones llegan por red y no siempre en orden; el servidor
//     las ordena por la hora del reporte y la pantalla muestra esa.
//
// 3 · LOS TRES PASOS DE UNA ALERTA —contactar, escalar, cerrar— cada uno exige
//     decir en qué quedó. Registrar un contacto sin resultado es anotar que se
//     llamó, no que se verificó, y la pantalla no ofrece el botón sin el texto.
//
// LO QUE NO HACE, Y ES DECISIÓN DEL DUEÑO
//
// No levanta alertas solas. CUÁNDO alertar —a qué velocidad, cuántos metros
// fuera de ruta, cuántos minutos detenido— es política del negocio, y un umbral
// inventado haría que la torre avise de lo que no importa y calle lo que sí. Es
// la pregunta 20.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtNum } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const SEVERIDADES = ["BAJA", "MEDIA", "ALTA"];

// Los tipos corrientes, como ATAJO y no como lista cerrada: el servidor acepta
// cualquiera en mayúsculas, y cerrar la lista dejaría al operador sin poder
// nombrar lo que de verdad vio.
const TIPOS = ["PARADA_NO_PREVISTA", "DESVIO", "EXCESO_VELOCIDAD",
               "SIN_REPORTE", "APERTURA_NO_AUTORIZADA"];

const soloHora = (v) => String(v ?? "").slice(11, 16) || "—";

function Alertas({ dispatchId }) {
  const d = useDatos(`/control-tower/dispatches/${dispatchId}/alerts`);
  const [tipo, setTipo] = useState("PARADA_NO_PREVISTA");
  const [sev, setSev] = useState("MEDIA");
  const [detalle, setDetalle] = useState("");
  const [texto, setTexto] = useState({});
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => d.recargar() });

  const alertas = d.datos?.alerts ?? [];

  async function levantar() {
    await correr(() => apiFetch(
      `/control-tower/dispatches/${dispatchId}/alerts`,
      { method: "POST", body: { alert_type: tipo.trim(), severity: sev,
                                detail: detalle.trim() || undefined } }),
      "Alerta levantada.");
    setDetalle("");
  }

  async function atender(id, accion) {
    const v = (texto[id] ?? "").trim();
    await correr(() => apiFetch(`/control-tower/alerts/${id}`, {
      method: "PATCH",
      body: accion === "ESCALAR"
        ? { accion, escalated_to: v }
        : { accion, resultado: v },
    }), accion === "CERRAR" ? "Alerta cerrada."
        : accion === "ESCALAR" ? "Alerta escalada." : "Contacto registrado.");
    setTexto(t => ({ ...t, [id]: "" }));
  }

  if (d.error) {
    return <Fallo error={d.error} que="las alertas" onRecargar={d.recargar} />;
  }

  return (
    <Card>
      <strong>Alertas del viaje</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Se levantan a mano: <strong>cuándo</strong> alertar solo es una decisión
        del negocio y el sistema no la inventa.
      </p>

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
        <Field label="Tipo" hint="Libre: el operador nombra lo que vio.">
          <input style={inputEstilo} value={tipo} disabled={obrando}
            list="tipos-de-alerta"
            onChange={e => setTipo(e.target.value.toUpperCase())} />
          <datalist id="tipos-de-alerta">
            {TIPOS.map(x => <option key={x} value={x} />)}
          </datalist>
        </Field>
        <Field label="Severidad">
          <select style={inputEstilo} value={sev} disabled={obrando}
            onChange={e => setSev(e.target.value)}>
            {SEVERIDADES.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        </Field>
        <Field label="Detalle">
          <input style={inputEstilo} value={detalle} disabled={obrando}
            onChange={e => setDetalle(e.target.value)} />
        </Field>
      </div>
      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={levantar}
          disabled={obrando || !tipo.trim()}>
          {obrando ? "Levantando…" : "Levantar alerta"}
        </Btn>
      </div>
      <Aviso />

      <div style={{ marginTop: 12 }}>
        {alertas.length === 0 ? (
          <Empty title="Sin alertas en este viaje" />
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {alertas.map(a => (
              <Card key={a.id} compact
                tone={a.status === "CERRADA" ? "neutral"
                    : a.severity === "ALTA" ? "danger" : "warn"}>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                              alignItems: "baseline" }}>
                  <Chip mono>{a.alert_type}</Chip>
                  <Chip tone={a.severity === "ALTA" ? "danger" : "warn"}>
                    {a.severity}
                  </Chip>
                  <Chip tone={a.status === "CERRADA" ? "ok" : "neutral"}>
                    {a.status}
                  </Chip>
                  <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                    {a.raised_at}
                  </span>
                </div>

                {a.detail && (
                  <div style={{ marginTop: 6, fontSize: 12.5 }}>{a.detail}</div>
                )}

                <div style={{ marginTop: 6, fontSize: 11.5,
                              color: "var(--muted)", display: "grid", gap: 2 }}>
                  {a.contacted_at && (
                    <div>contacto {soloHora(a.contacted_at)} · {a.contact_result}</div>
                  )}
                  {a.escalated_at && (
                    <div>escalada a {a.escalated_to}</div>
                  )}
                  {a.closed_at && (
                    <div>
                      cerrada {soloHora(a.closed_at)}
                      {a.closed_by_name ? ` por ${a.closed_by_name}` : ""} ·{" "}
                      {a.resolution}
                    </div>
                  )}
                </div>

                {a.status !== "CERRADA" && (
                  <div style={{ marginTop: 8 }}>
                    <Field label="En qué quedó"
                      hint="Cada paso lo exige: sin esto, se anota que se llamó y no que se verificó.">
                      <input style={inputEstilo} value={texto[a.id] ?? ""}
                        disabled={obrando}
                        onChange={e => setTexto(t => ({ ...t, [a.id]: e.target.value }))} />
                    </Field>
                    <div style={{ marginTop: 8, display: "flex", gap: 6,
                                  flexWrap: "wrap" }}>
                      <Btn disabled={obrando || !(texto[a.id] ?? "").trim()}
                        onClick={() => atender(a.id, "CONTACTO")}>
                        Registrar contacto
                      </Btn>
                      <Btn disabled={obrando || !(texto[a.id] ?? "").trim()}
                        onClick={() => atender(a.id, "ESCALAR")}>
                        Escalar a…
                      </Btn>
                      <Btn variant="primary"
                        disabled={obrando || !(texto[a.id] ?? "").trim()}
                        onClick={() => atender(a.id, "CERRAR")}>
                        Cerrar
                      </Btn>
                    </div>
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}

export default function RastroDelViaje({ dispatchId }) {
  const r = useDatos(`/control-tower/dispatches/${dispatchId}/positions`);
  const [p, setP] = useState({ latitude: "", longitude: "", speed_kmh: "",
                               odometer_km: "", recorded_at: "" });
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => r.recargar() });

  async function reportar() {
    await correr(async () => {
      const cuerpo = { latitude: Number(p.latitude), longitude: Number(p.longitude) };
      if (p.speed_kmh !== "") cuerpo.speed_kmh = Number(p.speed_kmh);
      if (p.odometer_km !== "") cuerpo.odometer_km = Number(p.odometer_km);
      // La hora se omite si está vacía: el servidor usa la de la operación.
      // Mandar la del navegador metería otra zona en el rastro.
      if (p.recorded_at !== "") cuerpo.recorded_at = p.recorded_at;
      const res = await apiFetch(
        `/control-tower/dispatches/${dispatchId}/positions`,
        { method: "POST", body: cuerpo });
      setP(x => ({ ...x, latitude: "", longitude: "", speed_kmh: "",
                   recorded_at: "" }));
      return res;
    }, "Posición registrada.");
  }

  if (r.error) {
    return <Fallo error={r.error} que="el rastro del viaje" onRecargar={r.recargar} />;
  }

  const posiciones = r.datos?.posiciones ?? [];
  const ultima = r.datos?.ultima ?? null;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Card>
        <strong>Rastro del viaje {r.datos?.dispatch_code ?? ""}</strong>

        {r.datos?.sin_rastro ? (
          <Card tone="warn" compact style={{ marginTop: 8 }}>
            <strong>Este despacho no tiene rastro.</strong> No es «sin
            novedad»: es que no hay una sola posición reportada. Un camión que
            dejó de reportar se ve igual que uno que nunca reportó, y las dos
            cosas hay que ir a mirarlas.
          </Card>
        ) : (
          <Card tone="ok" compact style={{ marginTop: 8 }}>
            <strong>Última posición reportada:</strong>{" "}
            {fmtNum(ultima.latitude, null, 5)}, {fmtNum(ultima.longitude, null, 5)}
            {ultima.speed_kmh != null && ` · ${fmtNum(ultima.speed_kmh)} km/h`}
            {ultima.odometer_km != null && ` · ${fmtNum(ultima.odometer_km)} km`}
            <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--muted)" }}>
              {ultima.recorded_at}
              {ultima.provider ? ` · ${ultima.provider}` : ""} · es la más
              reciente del camión, no la que llegó de último
            </div>
          </Card>
        )}

        <div style={{ marginTop: 12, display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
          <Field label="Latitud">
            <input style={inputEstilo} inputMode="decimal" value={p.latitude}
              disabled={obrando}
              onChange={e => setP(x => ({ ...x, latitude: e.target.value }))} />
          </Field>
          <Field label="Longitud">
            <input style={inputEstilo} inputMode="decimal" value={p.longitude}
              disabled={obrando}
              onChange={e => setP(x => ({ ...x, longitude: e.target.value }))} />
          </Field>
          <Field label="Velocidad km/h">
            <input style={inputEstilo} inputMode="decimal" value={p.speed_kmh}
              disabled={obrando}
              onChange={e => setP(x => ({ ...x, speed_kmh: e.target.value }))} />
          </Field>
          <Field label="Odómetro km">
            <input style={inputEstilo} inputMode="decimal" value={p.odometer_km}
              disabled={obrando}
              onChange={e => setP(x => ({ ...x, odometer_km: e.target.value }))} />
          </Field>
          <Field label="Hora del reporte"
            hint="Vacío: la del servidor. La del paso del camión manda.">
            <input style={inputEstilo} value={p.recorded_at} disabled={obrando}
              placeholder="2026-12-07 08:15:00"
              onChange={e => setP(x => ({ ...x, recorded_at: e.target.value }))} />
          </Field>
        </div>
        <div style={{ marginTop: 10 }}>
          <Btn variant="primary" onClick={reportar}
            disabled={obrando || p.latitude === "" || p.longitude === ""}>
            {obrando ? "Registrando…" : "Registrar posición"}
          </Btn>
        </div>
        <Aviso />

        {posiciones.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <Table head={["Hora", "Latitud", "Longitud", "km/h", "Odómetro",
                          "Proveedor"]}>
              {posiciones.map(x => (
                <tr key={x.id}>
                  <td>{x.recorded_at}</td>
                  <td>{fmtNum(x.latitude, null, 5)}</td>
                  <td>{fmtNum(x.longitude, null, 5)}</td>
                  <td>{x.speed_kmh != null ? fmtNum(x.speed_kmh) : "—"}</td>
                  <td>{x.odometer_km != null ? fmtNum(x.odometer_km) : "—"}</td>
                  <td>{x.provider ?? "—"}</td>
                </tr>
              ))}
            </Table>
          </div>
        )}
      </Card>

      <Alertas dispatchId={dispatchId} />
    </div>
  );
}
