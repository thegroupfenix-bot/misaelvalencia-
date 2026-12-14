// GOS-198 · El plan del recorrido: los puntos de control del corredor.
//
// QUÉ CUBRE
//
//   GET       /control-tower/routes
//   GET/POST  /control-tower/routes/:id/checkpoints
//   GET       /control-tower/dispatches/:id/route-plan
//
// POR QUÉ EXISTE
//
// `ct_checkpoints` tenía tabla —secuencia, nombre, coordenadas, obligatorio y
// la hora prevista de paso— y nadie la escribía nunca. Y los cinco corredores
// de `ct_routes` están sembrados desde el primer arranque y **tampoco los leía
// nadie**: no había forma de verlos ni de ponerle puntos a ninguno.
//
// GOS-197 cerró el «dónde va». Lo que faltaba es contra qué compararlo: sin
// puntos de control, la pregunta que hace el cliente —«¿va tarde?»— no tiene
// respuesta posible.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · LA HORA PREVISTA SALE DE LA SALIDA REAL. Un despacho que no ha salido
//     muestra los puntos y **ninguna hora de reloj**, y lo dice. Calcularla
//     desde la creación del despacho diría que el camión va tarde por haberse
//     creado ayer.
//
// 2 · «SIN CORREDOR» Y «CORREDOR SIN PUNTOS» SON DOS COSAS DISTINTAS, y la
//     pantalla no las junta: una se arregla asignándole ruta al despacho y la
//     otra configurando el corredor. Una pantalla que las confunda manda a
//     arreglar lo que no es.
//
// 3 · UN PUNTO SIN COORDENADA sirve para el orden del recorrido y no se puede
//     cruzar con el rastro, que viene en coordenadas. El servidor lo avisa al
//     guardar y acá se ve, en vez de descubrirse el día que alguien intente
//     compararlos.
//
// LO QUE NO HACE, Y ES DECISIÓN DEL DUEÑO
//
// No dice que el camión **pasó** por un punto. Decidirlo exige un radio —a
// cuántos metros de la coordenada cuenta como paso— y ese radio es la pregunta
// 21. Con un radio inventado, un camión que pasa por la vía de al lado quedaría
// registrado como que llegó, y el retraso se mediría contra un paso que no
// ocurrió.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtNum } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// ─── El plan de UN despacho ─────────────────────────────────────────────────
export default function PlanDelRecorrido({ dispatchId }) {
  const d = useDatos(`/control-tower/dispatches/${dispatchId}/route-plan`);

  if (d.error) {
    return <Fallo error={d.error} que="el plan del recorrido"
             onRecargar={d.recargar} />;
  }
  if (d.cargando) return <Card><em>Cargando el plan…</em></Card>;

  const p = d.datos ?? {};
  const puntos = p.puntos ?? [];

  return (
    <Card>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>Plan del recorrido</strong>
        {p.route_code && <Chip>{p.route_code}</Chip>}
        {p.transit_hours != null &&
          <Chip tone="neutral">{fmtNum(p.transit_hours)} h de tránsito</Chip>}
      </div>

      {p.sin_ruta ? (
        <div style={{ marginTop: 10 }}>
          <Empty title="Este despacho no tiene corredor asignado"
            hint="Sin corredor no hay plan posible: no es que el corredor esté
                  sin puntos, es que el despacho no tiene cuál. Se asigna en el
                  despacho." />
        </div>
      ) : p.sin_puntos ? (
        <div style={{ marginTop: 10 }}>
          <Empty title={`El corredor ${p.route_code ?? ""} no tiene puntos de control`}
            hint="Sin puntos, la torre sabe dónde va el camión y no si va
                  tarde. Se configuran abajo." />
        </div>
      ) : (
        <>
          {p.sin_salida && (
            <Card compact tone="warn" style={{ marginTop: 10 }}>
              <strong>Sin salida registrada.</strong> Se muestran los puntos del
              recorrido y <strong>ninguna hora prevista</strong>: la hora se
              calcula desde la salida real, y calcularla desde la creación del
              despacho diría que el camión va tarde por haberse creado ayer.
            </Card>
          )}

          <div style={{ marginTop: 12 }}>
            <Table head={["Orden", "Punto", "A las (h)", "Hora prevista",
                          "Obligatorio", "Coordenada"]}>
              {puntos.map(x => (
                <tr key={x.id}>
                  <td>{x.sequence}</td>
                  <td>{x.name}</td>
                  <td>{x.eta_hours != null ? fmtNum(x.eta_hours) : "—"}</td>
                  <td>{x.hora_prevista ?? "—"}</td>
                  <td>{x.mandatory ? "Sí" : "No"}</td>
                  <td>
                    {x.latitude != null && x.longitude != null
                      ? `${fmtNum(x.latitude, null, 5)}, ${fmtNum(x.longitude, null, 5)}`
                      : "sin coordenada"}
                  </td>
                </tr>
              ))}
            </Table>
          </div>

          {p.paso_no_detectado && (
            <p style={{ margin: "10px 0 0", fontSize: 12.5,
                        color: "var(--muted)" }}>
              El sistema <strong>no</strong> declara que el camión pasó por un
              punto: eso necesita un radio acordado —a cuántos metros de la
              coordenada cuenta como paso— y esa decisión está abierta. La
              comparación con el rastro la hace quien mira.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

// ─── La configuración de los corredores ─────────────────────────────────────
export function Corredores() {
  const d = useDatos("/control-tower/routes");
  const [abierta, setAbierta] = useState(null);

  if (d.error) {
    return <Fallo error={d.error} que="los corredores" onRecargar={d.recargar} />;
  }

  const rutas = d.datos?.routes ?? [];

  return (
    <Card>
      <strong>Corredores y sus puntos de control</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Los puntos son el plan contra el que se mide un retraso. Un corredor en
        cero es uno contra el que todavía no se puede medir nada.
      </p>

      {rutas.length === 0 ? (
        <Empty title="Sin corredores" />
      ) : (
        <Table head={["Código", "Corredor", "Tránsito (h)", "Puntos", ""]}>
          {rutas.map(r => (
            <tr key={r.id}>
              <td>{r.code}</td>
              <td>{r.name}</td>
              <td>{r.transit_hours != null ? fmtNum(r.transit_hours) : "—"}</td>
              <td>
                {r.puntos > 0 ? r.puntos
                  : <Chip tone="warn">sin puntos</Chip>}
              </td>
              <td>
                <Btn onClick={() => setAbierta(abierta === r.id ? null : r.id)}>
                  {abierta === r.id ? "Cerrar" : "Puntos"}
                </Btn>
              </td>
            </tr>
          ))}
        </Table>
      )}

      {abierta != null && (
        <div style={{ marginTop: 12 }}>
          <PuntosDeRuta routeId={abierta}
            ruta={rutas.find(r => r.id === abierta)}
            onCambio={() => d.recargar()} />
        </div>
      )}
    </Card>
  );
}

function PuntosDeRuta({ routeId, ruta, onCambio }) {
  const d = useDatos(`/control-tower/routes/${routeId}/checkpoints`);
  const [f, setF] = useState({ sequence: "", name: "", eta_hours: "",
                               latitude: "", longitude: "", mandatory: true });
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { d.recargar(); onCambio?.(); } });

  if (d.error) {
    return <Fallo error={d.error} que="los puntos del corredor"
             onRecargar={d.recargar} />;
  }

  const puntos = d.datos?.puntos ?? [];
  const transito = ruta?.transit_hours;

  // El siguiente orden libre, como sugerencia: el servidor rechaza una
  // secuencia ocupada nombrando cuál es, así que acá se propone y no se impone.
  const siguiente = puntos.length
    ? Math.max(...puntos.map(x => Number(x.sequence) || 0)) + 1 : 1;

  async function guardar() {
    await correr(() => apiFetch(
      `/control-tower/routes/${routeId}/checkpoints`,
      { method: "POST", body: {
          sequence: Number(f.sequence),
          name: f.name.trim(),
          eta_hours: f.eta_hours === "" ? undefined : Number(f.eta_hours),
          latitude: f.latitude === "" ? undefined : Number(f.latitude),
          longitude: f.longitude === "" ? undefined : Number(f.longitude),
          mandatory: f.mandatory } }),
      "Punto de control guardado.");
    setF({ sequence: "", name: "", eta_hours: "", latitude: "", longitude: "",
           mandatory: true });
  }

  return (
    <Card compact>
      <strong>Puntos de «{ruta?.name ?? routeId}»</strong>

      {puntos.length === 0 ? (
        <div style={{ marginTop: 8 }}>
          <Empty title="Este corredor no tiene puntos todavía" />
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          <Table head={["Orden", "Punto", "A las (h)", "Obligatorio",
                        "Coordenada"]}>
            {puntos.map(x => (
              <tr key={x.id}>
                <td>{x.sequence}</td>
                <td>{x.name}</td>
                <td>{x.eta_hours != null ? fmtNum(x.eta_hours) : "—"}</td>
                <td>{x.mandatory ? "Sí" : "No"}</td>
                <td>
                  {x.latitude != null && x.longitude != null
                    ? `${fmtNum(x.latitude, null, 5)}, ${fmtNum(x.longitude, null, 5)}`
                    : <Chip tone="warn">sin coordenada</Chip>}
                </td>
              </tr>
            ))}
          </Table>
        </div>
      )}

      <div style={{ marginTop: 12, display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Orden" hint={`Libre: el ${siguiente}.`}>
          <input style={inputEstilo} value={f.sequence} disabled={obrando}
            inputMode="numeric" placeholder={String(siguiente)}
            onChange={e => setF(x => ({ ...x, sequence: e.target.value }))} />
        </Field>
        <Field label="Nombre del punto">
          <input style={inputEstilo} value={f.name} disabled={obrando}
            placeholder="Peaje Papiros"
            onChange={e => setF(x => ({ ...x, name: e.target.value }))} />
        </Field>
        <Field label="A las (horas de viaje)"
          hint={transito != null
            ? `El corredor entero son ${transito} h.`
            : "El corredor no tiene tránsito estimado."}>
          <input style={inputEstilo} value={f.eta_hours} disabled={obrando}
            inputMode="decimal" placeholder="1.5"
            onChange={e => setF(x => ({ ...x, eta_hours: e.target.value }))} />
        </Field>
        <Field label="Latitud" hint="Sin ella no se cruza con el rastro.">
          <input style={inputEstilo} value={f.latitude} disabled={obrando}
            inputMode="decimal"
            onChange={e => setF(x => ({ ...x, latitude: e.target.value }))} />
        </Field>
        <Field label="Longitud">
          <input style={inputEstilo} value={f.longitude} disabled={obrando}
            inputMode="decimal"
            onChange={e => setF(x => ({ ...x, longitude: e.target.value }))} />
        </Field>
        <Field label="Obligatorio">
          <select style={inputEstilo} value={f.mandatory ? "1" : "0"}
            disabled={obrando}
            onChange={e => setF(x => ({ ...x, mandatory: e.target.value === "1" }))}>
            <option value="1">Sí</option>
            <option value="0">No</option>
          </select>
        </Field>
      </div>

      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={guardar}
          disabled={obrando || !f.name.trim() || f.sequence === ""}>
          {obrando ? "Guardando…" : "Guardar punto"}
        </Btn>
      </div>
      <Aviso />
    </Card>
  );
}
