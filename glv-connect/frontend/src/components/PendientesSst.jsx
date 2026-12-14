// GOS-58 · Los dos pendientes de SST que tenían aviso y no tenían pantalla.
//
// EL DEFECTO QUE CIERRA
//
// Los dos endpoints que construí en GOS-52 y GOS-55 no tenían pantalla, y los
// dejé nombrados como mi propia deuda en el trinquete:
//
//   POST /sst/incidents/:id/furat     registrar el reporte a la ARL
//   PATCH /sst/incidents/:id/finding  ligar el accidente a su hallazgo
//
// Sin pantalla, el sistema avisa de un plazo legal y de una acción correctiva
// sin dueño, y la persona que lee el aviso no tiene dónde hacer clic. Un aviso
// sin acción es un aviso que se aprende a ignorar, que es justo lo que este
// sistema ya corrigió en el canal de avisos.
//
// POR QUÉ ESTAS DOS LISTAS Y NO UN FORMULARIO
//
// Las dos preguntas reales son «qué me falta por reportar» y «qué acción
// correctiva no tiene dueño». Son listas de trabajo pendiente, no altas: quien
// las abre ya sabe que tiene algo atrasado y lo que necesita es despacharlo.
//
// Por eso cada fila trae la acción al lado, y no un botón que lleva a otra
// pantalla donde hay que volver a buscar el registro.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

export function PendientesSst() {
  // GOS-211 · Los incidentes SIN INVESTIGAR. La lista completa ya existía
  // —`GET /sst/incidents`, que es lo primero que comprobé— y lo que faltaba era
  // la pantalla de `PATCH /sst/incidents/:id/investigate`: un accidente que
  // nunca se investiga deja el sistema de gestión sin la causa y sin la acción,
  // que es lo que un inspector pide primero.
  const incidentes = useDatos("/sst/incidents?limit=200");
  const furat = useDatos("/sst/furat/pendientes");
  const sinHallazgo = useDatos("/sst/incidents/sin-hallazgo");
  const hallazgos = useDatos("/management/findings?status=ABIERTO");

  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { incidentes.recargar(); furat.recargar();
                     sinHallazgo.recargar(); },
  });

  const pendientesFurat = furat.datos?.pendientes ?? [];
  const pendientesHallazgo = sinHallazgo.datos?.pendientes ?? [];
  const abiertos = hallazgos.datos?.findings ?? [];
  // Sin investigar: los que no tienen fecha de investigación. El estado también
  // lo dice, pero la FECHA es el dato que el inspector mira, así que es la que
  // manda acá.
  const sinInvestigar = (incidentes.datos?.incidents ?? [])
    .filter(i => !i.investigated_at);

  return (
    <>
      <Aviso />

      {/* GOS-111 · Un fallo de carga se DICE. Antes se mostraba como
          «no hay nada», y eso hace que alguien registre otra vez lo que
          ya había registrado. */}
      <Fallo error={incidentes.error || furat.error || sinHallazgo.error || hallazgos.error}
             que="los pendientes de SST"
             onRecargar={() => { incidentes.recargar(); furat.recargar();
                                 sinHallazgo.recargar(); hallazgos.recargar(); }} />

      {/* ─── GOS-211 · SIN INVESTIGAR ──────────────────────────────────── */}
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Accidentes sin investigar</strong>
          {sinInvestigar.length > 0 && (
            <Chip tone="danger">{sinInvestigar.length} sin investigar</Chip>
          )}
        </div>
        <p style={{ margin: "6px 0 12px", fontSize: 13, opacity: .75 }}>
          La investigación pide <strong>causas inmediatas, causas básicas y
          acciones</strong>: las tres, porque un accidente con causa y sin acción
          se repite, y una acción sin causa no se sabe si sirve. El sistema las
          exige, así que el formulario no deja guardar sin ellas.
        </p>

        {sinInvestigar.length === 0
          ? <Empty icon="○" title="Todo accidente registrado está investigado" />
          : (
            <div style={{ display: "grid", gap: 8 }}>
              {sinInvestigar.map(i => (
                <FilaInvestigar key={i.id} item={i}
                                obrando={obrando} correr={correr} />
              ))}
            </div>
          )}
      </Card>

      {/* ─── FURAT ──────────────────────────────────────────────────────── */}
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Reporte a la ARL pendiente</strong>
          {pendientesFurat.length > 0 && (
            <Chip tone="warn">{pendientesFurat.length} sin reportar</Chip>
          )}
        </div>
        <p style={{ margin: "6px 0 12px", fontSize: 13, opacity: .75 }}>
          El reporte del accidente a la aseguradora de riesgos laborales vence en
          dos días <strong>hábiles</strong>. Acá se registra con qué número lo
          recibió la ARL, que es el dato que pide un inspector.
        </p>

        {pendientesFurat.length === 0
          ? <Empty icon="○" title="Nada pendiente de reportar"
                   hint="Todo accidente reportable tiene su referencia de la ARL." />
          : (
            <div style={{ display: "grid", gap: 8 }}>
              {pendientesFurat.map(i => <FilaFurat key={i.id} item={i}
                                                   obrando={obrando} correr={correr} />)}
            </div>
          )}
      </Card>

      {/* ─── Acción correctiva sin dueño ───────────────────────────────── */}
      <Card style={{ marginTop: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Acción correctiva sin responsable</strong>
          {pendientesHallazgo.length > 0 && (
            <Chip tone="warn">{pendientesHallazgo.length} sin hallazgo</Chip>
          )}
        </div>
        <p style={{ margin: "6px 0 12px", fontSize: 13, opacity: .75 }}>
          Estos accidentes están investigados y su acción correctiva es
          <strong> texto</strong>: nadie la debe, nadie la vence y nadie verifica
          que sirvió. Lígela a un hallazgo de gestión, que sí tiene responsable,
          plazo y verificación de eficacia.
        </p>

        {pendientesHallazgo.length === 0
          ? <Empty icon="○" title="Toda acción correctiva tiene dueño" />
          : (
            <div style={{ display: "grid", gap: 8 }}>
              {pendientesHallazgo.map(i => (
                <FilaHallazgo key={i.id} item={i} abiertos={abiertos}
                              obrando={obrando} correr={correr} />
              ))}
            </div>
          )}
      </Card>
    </>
  );
}

// ─── GOS-211 · El renglón de la investigación ───────────────────────────────
//
// Las tres causas van en el mismo renglón del accidente y no en otra pantalla:
// quien investiga tiene el caso delante y lo que necesita es escribirlo, no
// volver a buscarlo.
//
// Y el AVISO del servidor se muestra tal cual. Cuando la acción correctiva no
// está ligada a un hallazgo, el servidor contesta que la investigación quedó
// registrada pero la acción «es texto»: nadie la debe, nadie la vence y nadie
// verifica que sirvió. Ese aviso es la mitad del valor de la operación, y la
// lista de abajo es donde se resuelve.
function FilaInvestigar({ item, obrando, correr }) {
  const [f, setF] = useState({ immediate_causes: "", basic_causes: "",
                               method: "", actions: "" });
  const completo = f.immediate_causes.trim() && f.basic_causes.trim()
                   && f.actions.trim();

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8,
                  padding: "10px 12px" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "baseline" }}>
        <Chip tone="danger">{item.incident_type}</Chip>
        <strong style={{ fontSize: 13 }}>{item.description}</strong>
        <span style={{ fontSize: 12, color: "var(--muted)" }}>
          {fmtFecha(item.occurred_at)}{item.location ? ` · ${item.location}` : ""}
        </span>
      </div>

      <div style={{ marginTop: 9, display: "grid", gap: 8,
                    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        <Field label="Causas inmediatas *"
               hint="Lo que pasó justo antes: el acto o la condición.">
          <input style={inputEstilo} value={f.immediate_causes} disabled={obrando}
                 onChange={e => setF(x => ({ ...x, immediate_causes: e.target.value }))} />
        </Field>
        <Field label="Causas básicas *"
               hint="Por qué existía esa condición. Sin esto el accidente se repite.">
          <input style={inputEstilo} value={f.basic_causes} disabled={obrando}
                 onChange={e => setF(x => ({ ...x, basic_causes: e.target.value }))} />
        </Field>
        <Field label="Acciones *" hint="Qué se va a hacer para que no vuelva a pasar.">
          <input style={inputEstilo} value={f.actions} disabled={obrando}
                 onChange={e => setF(x => ({ ...x, actions: e.target.value }))} />
        </Field>
        <Field label="Método" hint="Árbol de causas, cinco porqués, espina de pescado…">
          <input style={inputEstilo} value={f.method} disabled={obrando}
                 onChange={e => setF(x => ({ ...x, method: e.target.value }))} />
        </Field>
      </div>

      <div style={{ marginTop: 9 }}>
        <Btn variant="primary" disabled={obrando || !completo}
             onClick={() => correr(
               () => apiFetch(`/sst/incidents/${item.id}/investigate`, {
                 method: "PATCH",
                 body: { immediate_causes: f.immediate_causes.trim(),
                         basic_causes: f.basic_causes.trim(),
                         actions: f.actions.trim(),
                         method: f.method.trim() || null } }),
               "Investigación registrada.")}>
          Registrar la investigación
        </Btn>
        {!completo && (
          <span style={{ marginLeft: 8, fontSize: 12, color: "var(--muted)" }}>
            Faltan las tres obligatorias.
          </span>
        )}
      </div>
    </div>
  );
}

function FilaFurat({ item, obrando, correr }) {
  const [ref, setRef] = useState("");

  // GOS-61 · AHORA SÍ SE MUESTRA LA FECHA DE VENCIMIENTO
  //
  // Acá decía que el plazo son días HÁBILES, que el sistema no tenía calendario
  // de festivos y que por eso se mostraban días CORRIDOS. El calendario existe
  // desde GOS-61, así que el servidor manda `vence_el` calculado con la Ley 51
  // de 1983 y los días hábiles que faltan.
  //
  // El tono sale de los días HÁBILES restantes, no de los corridos: un
  // accidente del jueves de Semana Santa lleva seis días corridos y cero
  // hábiles, y pintarlo en rojo sería mentir sobre un plazo que no ha corrido.
  const dias = item.dias_corridos;
  const habiles = item.habiles_restantes;
  const tono = item.vencido ? "danger"
             : habiles === null ? "neutral"
             : habiles <= 0 ? "danger" : habiles === 1 ? "warn" : "neutral";

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "10px 12px" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13.5 }}>{item.incident_code}</strong>
        <Chip tone="info">{item.incident_type}</Chip>
        {item.vence_el
          ? <Chip tone={tono} mono>
              {item.vencido
                ? `venció el ${item.vence_el}`
                : habiles === 0 ? `vence HOY (${item.vence_el})`
                : `vence el ${item.vence_el}`}
            </Chip>
          : <Chip tone={tono} mono>{dias} día{dias === 1 ? "" : "s"} corridos</Chip>}
        {item.vencido && habiles !== null && (
          <Chip tone="danger">{Math.abs(habiles)} días hábiles de retraso</Chip>
        )}
      </div>
      <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
        ocurrió el {fmtFecha(item.occurred_at)} · {dias} día{dias === 1 ? "" : "s"}{" "}
        corridos · el plazo son dos días hábiles contados con el calendario de
        festivos de Colombia
      </div>

      <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "flex-end",
                    flexWrap: "wrap" }}>
        <Field label="Referencia con que la ARL lo recibió">
          <input style={inputEstilo} value={ref} disabled={obrando}
                 placeholder="ARL-FURAT-2026-00000"
                 onChange={e => setRef(e.target.value)} />
        </Field>
        <Btn variant="primary" disabled={obrando || !ref.trim()}
             onClick={() => correr(
               () => apiFetch(`/sst/incidents/${item.id}/furat`,
                              { method: "POST", body: { reference: ref.trim() } }),
               "Reporte a la ARL registrado.")}>
          Registrar reporte
        </Btn>
      </div>
      {!ref.trim() && (
        <p style={{ margin: "6px 0 0", fontSize: 12, opacity: .7 }}>
          Sin la referencia no se puede demostrar que el reporte se hizo.
        </p>
      )}
    </div>
  );
}

function FilaHallazgo({ item, abiertos, obrando, correr }) {
  const [hallazgo, setHallazgo] = useState("");

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "10px 12px" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13.5 }}>{item.incident_code}</strong>
        <Chip tone="info">{item.incident_type}</Chip>
      </div>
      <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
        investigado el {fmtFecha(item.investigated_at)}
      </div>
      {item.actions && (
        <p style={{ margin: "8px 0 0", fontSize: 12.5, fontStyle: "italic",
                    opacity: .85 }}>
          «{item.actions}»
        </p>
      )}

      <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "flex-end",
                    flexWrap: "wrap" }}>
        <Field label="Hallazgo que recoge la acción">
          <select style={inputEstilo} value={hallazgo} disabled={obrando}
                  onChange={e => setHallazgo(e.target.value)}>
            <option value="">
              {abiertos.length ? "Elija un hallazgo abierto…" : "Sin hallazgos abiertos"}
            </option>
            {abiertos.map(h => (
              <option key={h.id} value={h.id}>
                {h.finding_code} — {String(h.description || "").slice(0, 50)}
              </option>
            ))}
          </select>
        </Field>
        <Btn variant="primary" disabled={obrando || !hallazgo}
             onClick={() => correr(
               () => apiFetch(`/sst/incidents/${item.id}/finding`,
                              { method: "PATCH", body: { finding_id: Number(hallazgo) } }),
               "Accidente ligado a su hallazgo.")}>
          Ligar
        </Btn>
      </div>

      {/* Si no hay hallazgos abiertos, lo que falta es levantarlo, y se dice en
          vez de dejar un desplegable vacío sin explicación. El sistema NO lo
          crea solo: quién queda responsable y con qué plazo es una decisión de
          una persona, y un hallazgo creado por la máquina sin responsable es un
          hallazgo que nadie cierra. */}
      {abiertos.length === 0 && (
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
          No hay hallazgos abiertos. Levántelo primero en Gestión, con
          responsable y plazo, y vuelva acá a ligarlo.
        </p>
      )}
    </div>
  );
}
