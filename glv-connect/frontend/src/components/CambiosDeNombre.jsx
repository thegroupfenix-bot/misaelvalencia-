// GOS-185 · Revisar los cambios de razón social que piden los clientes.
//
// QUÉ CUBRE
//
//   GET   /client-portal/admin/name-change-requests
//   PATCH /client-portal/admin/name-change-requests/:id/review   la que no tenía camino
//
// Es la última pantalla de la lista: el cliente podía pedir el cambio desde su
// portal y **nadie podía responderle** sin llamar a la API a mano. Una solicitud
// que entra y no tiene dónde atenderse se queda pendiente para siempre, y el
// cliente sigue facturado con un nombre que él mismo dijo que estaba mal.
//
// QUÉ PASA AL APROBAR, Y POR QUÉ LA PANTALLA LO DICE ANTES
//
// Aprobar cambia la razón social del cliente y reescribe su expediente de
// conocimiento del cliente —el KYC— con el nombre nuevo. No es un campo de
// contacto: es el nombre con el que se le factura.
//
// Hasta GOS-185 ese movimiento **perdía el nombre anterior**: la solicitud
// guarda el nombre pedido, no el que había, y la bitácora registra la acción y
// el id del cliente pero no los nombres. Ahora el anterior queda en la misma
// fila que el autor y la fecha de la revisión, y la pantalla muestra el antes y
// el después de cada solicitud ya resuelta.
//
// TRES COSAS QUE LA PANTALLA MUESTRA Y QUE NO SON OBVIAS
//
// 1 · EL NOMBRE ACTUAL AL LADO DEL PEDIDO. Sin el actual a la vista, aprobar es
//     decir sí a un nombre sin saber de qué nombre se viene.
// 2 · SI HAY SOPORTE ADJUNTO O NO. El cliente puede adjuntar el documento que
//     respalda el cambio —un certificado de cámara de comercio—. Una solicitud
//     sin soporte se puede aprobar, y por eso hay que ver que no lo trae: lo
//     que se está aprobando es la palabra del cliente.
// 3 · EL MOTIVO QUE ESCRIBIÓ EL CLIENTE, completo. Es lo único que explica por
//     qué pide el cambio, y recortarlo a una línea convierte la decisión en un
//     trámite.
//
// LO QUE NO BLOQUEO, Y ES LA PREGUNTA 16
//
// Rechazar sin escribir por qué. El servidor lo permite —la columna admite
// nulo— y no lo cierro: exigirlo es una regla del dueño. La pantalla lo pide y
// avisa si falta, porque un rechazo sin motivo le llega al cliente como un «no»
// sin explicación, y eso vuelve como una llamada.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

function Solicitud({ s, onHecho }) {
  const [notas, setNotas] = useState("");
  const { obrando, correr, Aviso } = useAccion({ onHecho });

  async function revisar(status) {
    await correr(() => apiFetch(
      `/client-portal/admin/name-change-requests/${s.id}/review`,
      { method: "PATCH", body: { status, review_notes: notas.trim() || undefined } }),
      status === "APPROVED"
        ? `Aprobado. El cliente queda registrado como "${s.requested_name}".`
        : "Rechazado. El cliente verá su solicitud como no aprobada.");
  }

  const sinMotivo = notas.trim().length === 0;

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10,
                    flexWrap: "wrap", alignItems: "baseline" }}>
        <div>
          <Chip mono>{s.glv_code}</Chip>{" "}
          <strong style={{ fontSize: 13.5 }}>{s.company}</strong>
        </div>
        <span style={{ fontSize: 12, color: "var(--muted)" }}>
          pedido el {fmtFecha(s.created_at)}
        </span>
      </div>

      <div style={{ marginTop: 10, display: "grid", gap: 6, fontSize: 13 }}>
        <div>
          <span style={{ color: "var(--muted)" }}>Nombre actual: </span>
          <strong>{s.current_name ?? s.company}</strong>
        </div>
        <div>
          <span style={{ color: "var(--muted)" }}>Nombre pedido: </span>
          <strong>{s.requested_name}</strong>
        </div>
      </div>

      {s.reason && (
        <div style={{ marginTop: 10, fontSize: 12.5 }}>
          <span style={{ color: "var(--muted)" }}>Lo que escribió el cliente: </span>
          {s.reason}
        </div>
      )}

      <div style={{ marginTop: 10 }}>
        {s.file_name
          ? <Chip tone="ok">soporte adjunto · {s.file_name}</Chip>
          : <Chip tone="warn">sin soporte adjunto</Chip>}
      </div>

      {!s.file_name && (
        <Card tone="warn" compact style={{ marginTop: 8 }}>
          Esta solicitud <strong>no trae documento de respaldo</strong>. Se puede
          aprobar, pero lo que se está aprobando es la palabra del cliente: la
          razón social es el nombre con el que se le factura.
        </Card>
      )}

      <Card tone="info" compact style={{ marginTop: 8 }}>
        Aprobar cambia la razón social del cliente y reescribe su expediente de
        conocimiento del cliente. El nombre anterior queda guardado con su
        revisión.
      </Card>

      <div style={{ marginTop: 10 }}>
        <Field label="Notas de la revisión"
          hint="Al rechazar, es lo único que le explica al cliente por qué.">
          <input style={inputEstilo} value={notas} disabled={obrando}
            onChange={e => setNotas(e.target.value)} />
        </Field>
      </div>

      <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Btn variant="primary" disabled={obrando}
          onClick={() => revisar("APPROVED")}>
          {obrando ? "Guardando…" : "Aprobar el cambio"}
        </Btn>
        <Btn variant="danger" disabled={obrando}
          onClick={() => revisar("REJECTED")}>
          Rechazar
        </Btn>
      </div>

      {sinMotivo && (
        <p style={{ margin: "6px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
          Si va a <strong>rechazar</strong>, escriba el motivo: un «no» sin
          explicación le llega al cliente igual, y vuelve como una llamada. El
          sistema no lo exige todavía.
        </p>
      )}

      <Aviso />
    </Card>
  );
}

export default function CambiosDeNombre() {
  const pend = useDatos("/client-portal/admin/name-change-requests");

  if (pend.error) {
    return <Fallo error={pend.error} que="las solicitudes de cambio de nombre"
      onRecargar={pend.recargar} />;
  }

  // La ruta devuelve el arreglo directo, no envuelto en un objeto.
  const lista = Array.isArray(pend.datos) ? pend.datos : [];

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Card>
        <strong>Cambios de razón social pedidos por clientes</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--muted)" }}>
          El cliente los pide desde su portal. Las más antiguas van primero: una
          solicitud sin responder deja al cliente facturado con un nombre que él
          mismo dijo que estaba mal.
        </p>
      </Card>

      {lista.length === 0 && !pend.cargando ? (
        <Empty title="Sin solicitudes pendientes"
          hint="Ningún cliente está esperando respuesta sobre su razón social." />
      ) : (
        lista.map(s => (
          <Solicitud key={s.id} s={s} onHecho={() => pend.recargar()} />
        ))
      )}
    </div>
  );
}
