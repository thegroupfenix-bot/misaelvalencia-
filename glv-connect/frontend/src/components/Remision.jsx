// GOS-123 · La remisión: el documento que viaja CON la carga.
//
// POR QUÉ ESTA PANTALLA EXISTE, Y ES UNA CIFRA
//
// El acta de recibo comparaba lo recibido contra lo PLANEADO. Y lo planeado no
// es lo que salió: un despacho se planea con 32.000 kg, la báscula da 31.400
// —el camión no cargó más— y llegan 31.400. Contra el plan eso es un faltante
// de 600 kg que se le reclama al transportador, y el transportador entregó
// exactamente lo que recibió.
//
// La remisión es el papel que dice qué se entregó. Sin ella, el número que
// decide un reclamo se compara contra algo que nadie entregó.
//
// LO QUE LA PANTALLA MUESTRA PRIMERO
//
// Los despachos que van a salir SIN remisión, porque es la única cosa que hay
// que hacer antes de que arranque el camión. Después, las emitidas, con quién
// las firmó: una remisión sin firma no prueba que el transportador se llevó la
// carga; prueba que alguien escribió que se la llevó.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import Adjuntos from "./Adjuntos.jsx";

// De dónde salió la cantidad que viaja. Se muestra porque cambia cuánto vale el
// documento en un reclamo, y el servidor ya lo dice.
const FUENTE = {
  PESAJE: { texto: "del pesaje de la báscula", tono: "ok" },
  CONTEO: { texto: "del conteo al cargar", tono: "ok" },
  PLAN:   { texto: "del PLAN, no de la báscula", tono: "warn" },
};

export function Remision() {
  const emitidas = useDatos("/remissions?limit=50");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => emitidas.recargar(),
  });

  const lista = emitidas.datos?.remissions ?? [];
  const vivas = lista.filter(r => r.status === "EMITIDA");
  const sinFirma = vivas.filter(r => !r.received_by_name || !r.received_by_document);
  const delPlan = vivas.filter(r => r.quantity_source === "PLAN");

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Fallo error={emitidas.error} que="las remisiones"
             onRecargar={emitidas.recargar} />

      <Card>
        <strong>Remisiones</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
          La remisión dice <strong>qué se entregó</strong> al transportador. El
          acta de recibo se compara contra ella: sin remisión, el faltante se
          mide contra lo <strong>planeado</strong>, y un plan no prueba que el
          transportador haya recibido esa carga.
        </p>
        <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          Todo lo que la remisión dice se toma del despacho —peso de la báscula,
          producto, lote, placa, conductor— y queda como una foto: el despacho
          sigue cambiando y el papel firmado no.
        </p>
        <Aviso />
      </Card>

      {(sinFirma.length > 0 || delPlan.length > 0) && (
        <Card tone="warn">
          <strong>Lo que conviene revisar</strong>
          <div style={{ display: "grid", gap: 6, marginTop: 10, fontSize: 13 }}>
            {sinFirma.length > 0 && (
              <div>
                <Chip tone="warn">{sinFirma.length}</Chip>{" "}
                sin el nombre y documento de quien recibió la carga. Así el papel
                no prueba que el transportador se la llevó.
              </div>
            )}
            {delPlan.length > 0 && (
              <div>
                <Chip tone="warn">{delPlan.length}</Chip>{" "}
                con la cantidad tomada del <strong>plan</strong> y no de la
                báscula. Si el camión no ha salido, registre el pesaje y emita la
                remisión de nuevo.
              </div>
            )}
          </div>
        </Card>
      )}

      <EmitirRemision obrando={obrando} correr={correr} />

      <Card>
        <strong>Emitidas</strong>
        <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
          {emitidas.error
            ? null
            : lista.length === 0
            ? <Empty icon="○" title="Sin remisiones todavía"
                     hint="La remisión se emite antes de que salga el camión, con el peso de la báscula." />
            : lista.map(r => (
                <Emitida key={r.id} r={r} obrando={obrando} correr={correr} />
              ))}
        </div>
      </Card>
    </div>
  );
}

function EmitirRemision({ obrando, correr }) {
  const [id, setId] = useState("");
  const [nombre, setNombre] = useState("");
  const [documento, setDocumento] = useState("");

  return (
    <Card>
      <strong>Emitir una remisión</strong>
      <p style={{ margin: "6px 0 12px", fontSize: 12.5, color: "var(--muted)" }}>
        Solo el número del despacho: el resto lo toma de él. El nombre y el
        documento de quien recibe la carga pueden quedar para el momento de la
        firma, en el patio.
      </p>
      <div style={{ display: "grid", gap: 8,
                    gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))" }}>
        <Field label="Despacho (número)">
          <input style={inputEstilo} value={id} inputMode="numeric"
                 onChange={e => setId(e.target.value)} placeholder="por ejemplo 128" />
        </Field>
        <Field label="Recibe la carga (nombre)">
          <input style={inputEstilo} value={nombre}
                 onChange={e => setNombre(e.target.value)} placeholder="el conductor" />
        </Field>
        <Field label="Documento de quien recibe">
          <input style={inputEstilo} value={documento}
                 onChange={e => setDocumento(e.target.value)} />
        </Field>
      </div>
      <div style={{ marginTop: 12 }}>
        <Btn kind="primary" disabled={obrando || !id}
             onClick={() => correr({
               method: "POST", path: "/remissions",
               body: { dispatch_id: Number(id),
                       received_by_name: nombre || undefined,
                       received_by_document: documento || undefined },
               hecho: () => { setId(""); setNombre(""); setDocumento(""); },
             })}>
          Emitir
        </Btn>
      </div>
    </Card>
  );
}

function Emitida({ r, obrando, correr }) {
  const [fotos, setFotos] = useState(false);
  const [firmaNombre, setFirmaNombre] = useState("");
  const [firmaDoc, setFirmaDoc] = useState("");
  const [motivo, setMotivo] = useState("");
  const anulada = r.status === "ANULADA";
  const firmada = !!(r.received_by_name && r.received_by_document);
  const fuente = FUENTE[r.quantity_source] || { texto: r.quantity_source, tono: "neutral" };

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12,
                  opacity: anulada ? .6 : 1 }}>
      <div style={{ display: "flex", justifyContent: "space-between",
                    gap: 10, flexWrap: "wrap", alignItems: "baseline" }}>
        <div>
          <strong style={{ fontSize: 13.5 }}>{r.remission_code}</strong>
          <span style={{ fontSize: 12.5, color: "var(--muted)" }}>
            {" "}· despacho {r.dispatch_code || r.dispatch_id}
            {r.client_name ? ` · ${r.client_name}` : ""}
          </span>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {anulada && <Chip tone="danger">anulada</Chip>}
          <Chip tone={fuente.tono} mono>
            {r.net_kg != null ? `${r.net_kg} kg` : `${r.units ?? "?"} ${r.cargo_unit_name || "u"}`}
          </Chip>
          <Chip tone={fuente.tono}>cantidad {fuente.texto}</Chip>
          <Chip tone={firmada ? "ok" : "warn"}>
            {firmada ? `firmó ${r.received_by_name}` : "sin firma"}
          </Chip>
        </div>
      </div>

      {(r.vehicle_plate || r.driver_name) && (
        <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          {r.vehicle_plate ? `placa ${r.vehicle_plate}` : ""}
          {r.driver_name ? ` · ${r.driver_name}` : ""}
          {r.product ? ` · ${r.product}` : ""}
          {r.lot_ref ? ` · lote ${r.lot_ref}` : ""}
        </p>
      )}

      {/* GOS-181 · Las fotos de la carga y del sello, y el manifiesto. La
          remisión dice qué salió; las fotos prueban cómo salió y que el sello
          estaba puesto. El endpoint existía sin pantalla que lo llamara. */}
      <div style={{ marginTop: 10 }}>
        <Btn onClick={() => setFotos(v => !v)}>
          {fotos ? "Cerrar soportes" : "Soportes y fotos"}
        </Btn>
      </div>
      {fotos && (
        <div style={{ marginTop: 10 }}>
          <Adjuntos prefijo="remissions" documentId={r.id} />
        </div>
      )}

      {anulada && r.annulled_reason && (
        <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>
          <strong>Anulada:</strong> {r.annulled_reason}
        </p>
      )}

      {!anulada && !firmada && (
        <div style={{ display: "grid", gap: 8, marginTop: 10,
                      gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))" }}>
          <Field label="Recibe (nombre)">
            <input style={inputEstilo} value={firmaNombre}
                   onChange={e => setFirmaNombre(e.target.value)} />
          </Field>
          <Field label="Documento">
            <input style={inputEstilo} value={firmaDoc}
                   onChange={e => setFirmaDoc(e.target.value)} />
          </Field>
          <div style={{ alignSelf: "end" }}>
            <Btn disabled={obrando || !firmaNombre || !firmaDoc}
                 onClick={() => correr({
                   method: "POST", path: `/remissions/${r.id}/firmar`,
                   body: { received_by_name: firmaNombre,
                           received_by_document: firmaDoc },
                 })}>
              Registrar firma
            </Btn>
          </div>
        </div>
      )}

      {!anulada && (
        <div style={{ display: "grid", gap: 8, marginTop: 10,
                      gridTemplateColumns: "1fr auto" }}>
          <Field label="Motivo para anular">
            <input style={inputEstilo} value={motivo}
                   onChange={e => setMotivo(e.target.value)}
                   placeholder="qué pasó con este papel" />
          </Field>
          <div style={{ alignSelf: "end" }}>
            {/* El botón está deshabilitado sin motivo: el aviso llega ANTES de
                intentar, no después de un 400. */}
            <Btn kind="ghost" disabled={obrando || !motivo.trim()}
                 onClick={() => correr({
                   method: "POST", path: `/remissions/${r.id}/anular`,
                   body: { reason: motivo },
                   hecho: () => setMotivo(""),
                 })}>
              Anular
            </Btn>
          </div>
        </div>
      )}
    </div>
  );
}
