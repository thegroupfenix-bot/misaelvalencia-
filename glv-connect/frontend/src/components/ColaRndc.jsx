// GOS-212 · La cola del RNDC y el resultado de cada envío.
//
// QUÉ CUBRE
//
//   GET  /control-tower/rndc/queue       la cola
//   GET  /control-tower/transitions      los códigos de error TRANSITORIO
//   POST /control-tower/rndc/:id/result
//
// POR QUÉ EXISTE
//
// El reporte al Registro Nacional de Despachos de Carga va en cola con
// reintento, para que si el RNDC no responde el despacho no se detenga. Pero
// `POST /rndc/:id/result` —lo que registra qué contestó el RNDC— estaba sin
// pantalla, y la cola **no se mostraba en ninguna parte**: solo se contaba en
// una cifra. Así que un envío encolado se quedaba PENDIENTE para siempre y
// nadie podía anotar el radicado, que es el número con el que el conductor
// responde en un puesto de control.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · LOS CÓDIGOS TRANSITORIOS LOS SIRVE EL SERVIDOR. Un error de red o un
//     servicio caído devuelven el envío a la cola; cualquier otro lo marca
//     RECHAZADO. La lista vive en el servicio y la pantalla la pide: una lista
//     copiada se separa de la que decide, y entonces un error reintentable
//     queda marcado como rechazo definitivo.
//
// 2 · UN ENVÍO YA RADICADO NO SE VUELVE A RADICAR. El servidor lo rechaza
//     —`YA_RADICADO`— porque dos radicados para el mismo documento es un
//     problema ante la autoridad, no una comodidad interna. La pantalla no
//     ofrece el formulario para los aceptados.
//
// 3 · EL RADICADO ES OBLIGATORIO PARA ACEPTAR. Un envío «aceptado» sin número
//     dice que se radicó y no puede probarlo, que es exactamente el caso que
//     deja a un conductor sin respuesta en la vía.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const TONO = { PENDIENTE: "warn", ACEPTADO: "ok", RECHAZADO: "danger" };

export default function ColaRndc() {
  const d = useDatos("/control-tower/rndc/queue");
  const maquina = useDatos("/control-tower/transitions");
  const [abierto, setAbierto] = useState(null);

  if (d.error) {
    return <Fallo error={d.error} que="la cola del RNDC" onRecargar={d.recargar} />;
  }

  const cola = d.datos?.queue ?? [];
  const transitorios = maquina.datos?.errores_transitorios ?? [];
  const pendientes = cola.filter(q => q.status !== "ACEPTADO");

  return (
    <Card>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>Cola del RNDC</strong>
        <Chip tone={pendientes.length ? "warn" : "ok"}>
          {pendientes.length} sin radicar
        </Chip>
      </div>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        El reporte va en cola con reintento para que, si el RNDC no responde, el
        despacho no se detenga. Acá se anota qué contestó: el{" "}
        <strong>radicado</strong> es el número con el que el conductor responde
        en un puesto de control.
      </p>

      {cola.length === 0 ? (
        <Empty title="Nada en la cola del RNDC" />
      ) : (
        <Table head={["#", "Documento", "Proceso", "Estado", "Intentos",
                      "Radicado / error", ""]}>
          {cola.map(q => (
            <tr key={q.id}>
              <td>{q.id}</td>
              <td>{q.document_kind || "—"}</td>
              <td>{q.process_name || q.process_id || "—"}</td>
              <td><Chip tone={TONO[q.status] || "neutral"}>{q.status}</Chip></td>
              <td>{q.attempts ?? 0}</td>
              <td>
                {q.radication_no
                  ? <strong>{q.radication_no}</strong>
                  : q.error_code
                    ? <span>
                        {q.error_code}
                        {q.error_kind === "TRANSITORIO" && " (vuelve a la cola)"}
                      </span>
                    : "—"}
              </td>
              <td>
                {q.status === "ACEPTADO" ? (
                  <span style={{ fontSize: 12, color: "var(--muted)" }}>
                    radicado
                  </span>
                ) : (
                  <Btn onClick={() => setAbierto(abierto === q.id ? null : q.id)}>
                    {abierto === q.id ? "Cerrar" : "Anotar respuesta"}
                  </Btn>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}

      {abierto != null && (
        <div style={{ marginTop: 12 }}>
          <Respuesta queueId={abierto} transitorios={transitorios}
            onHecho={() => d.recargar()} />
        </div>
      )}
    </Card>
  );
}

function Respuesta({ queueId, transitorios, onHecho }) {
  const [radicado, setRadicado] = useState("");
  const [codigo, setCodigo] = useState("");
  const [mensaje, setMensaje] = useState("");
  const { obrando, correr, Aviso } = useAccion({ onHecho });

  const esTransitorio = transitorios.includes(codigo.trim().toUpperCase());

  return (
    <Card compact>
      <strong style={{ fontSize: 13 }}>Respuesta del RNDC al envío {queueId}</strong>

      <div style={{ marginTop: 10, display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <Field label="Radicado *"
               hint="El número que devolvió el RNDC. Sin él, «aceptado» no se puede probar.">
          <input style={inputEstilo} value={radicado} disabled={obrando}
            onChange={e => setRadicado(e.target.value)} />
        </Field>
      </div>
      <div style={{ marginTop: 9 }}>
        <Btn variant="primary" disabled={obrando || !radicado.trim()}
          onClick={() => correr(
            () => apiFetch(`/control-tower/rndc/${queueId}/result`,
              { method: "POST",
                body: { success: true, radication_no: radicado.trim() } }),
            "Radicado anotado.")}>
          Quedó radicado
        </Btn>
      </div>

      <div style={{ marginTop: 14, paddingTop: 12,
                    borderTop: "1px solid var(--line)" }}>
        <strong style={{ fontSize: 13 }}>O el RNDC lo rechazó</strong>
        <p style={{ margin: "5px 0 9px", fontSize: 12.5, color: "var(--muted)" }}>
          Los códigos de abajo son los que el <strong>servidor</strong> trata
          como transitorios: con uno de ellos el envío <strong>vuelve a la
          cola</strong>; con cualquier otro queda RECHAZADO y hay que corregir
          el documento.
        </p>
        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
          <Field label="Código del error"
                 hint={transitorios.length
                   ? `Transitorios: ${transitorios.join(", ")}.`
                   : "Cargando los códigos del servidor…"}>
            <input style={inputEstilo} value={codigo} disabled={obrando}
              list="rndc-transitorios"
              onChange={e => setCodigo(e.target.value.toUpperCase())} />
            <datalist id="rndc-transitorios">
              {transitorios.map(c => <option key={c} value={c} />)}
            </datalist>
          </Field>
          <Field label="Mensaje del RNDC" hint="Tal como lo devolvió.">
            <input style={inputEstilo} value={mensaje} disabled={obrando}
              onChange={e => setMensaje(e.target.value)} />
          </Field>
        </div>
        {codigo.trim() !== "" && (
          <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>
            {esTransitorio
              ? <>Es transitorio: el envío <strong>vuelve a PENDIENTE</strong> y
                  se reintenta.</>
              : <>No está en la lista de transitorios: el envío queda{" "}
                  <strong>RECHAZADO</strong> y hay que corregir el documento
                  antes de volver a encolarlo.</>}
          </p>
        )}
        <div style={{ marginTop: 9 }}>
          <Btn variant="danger" disabled={obrando || !codigo.trim()}
            onClick={() => correr(
              () => apiFetch(`/control-tower/rndc/${queueId}/result`,
                { method: "POST",
                  body: { success: false, error_code: codigo.trim().toUpperCase(),
                          error_message: mensaje.trim() || null } }),
              "Respuesta del RNDC anotada.")}>
            Anotar el rechazo
          </Btn>
        </div>
      </div>
      <Aviso />
    </Card>
  );
}
