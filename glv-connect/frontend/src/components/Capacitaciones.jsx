// GOS-216 · Las capacitaciones y su asistencia firmada.
//
// QUÉ CUBRE
//
//   GET  /management/trainings            cada una CON su cobertura
//   GET  /management/trainings/:id        los asistentes
//   POST /management/trainings
//   POST /management/trainings/:id/attendance
//
// POR QUÉ EXISTE
//
// `mg_trainings` y `mg_training_attendance` tenían tabla y nadie las escribía, y
// `trainingCoverage` calcula la cobertura sobre la segunda: **el indicador de
// cobertura de capacitación daba cero para siempre**, y la pantalla de
// indicadores lo mostraba sin que nadie pudiera arreglarlo. Había una ruta para
// consultar la cobertura y ninguna para crear la capacitación ni registrar a
// quién asistió.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · «SIN ASISTENTES» NO ES «COBERTURA CERO». Una capacitación recién creada
//     no tiene cobertura que calcular; una a la que nadie fue sí tiene cero. Se
//     pintan distinto porque solo una es un problema del curso.
//
// 2 · LA FIRMA SE CUENTA APARTE DE LA ASISTENCIA. Lo que una auditoría de
//     certificación pide no es la lista de temas: es la asistencia **firmada**.
//     Una asistencia sin firma se avisa al registrarla.
//
// 3 · NO SE APRUEBA NI SE FIRMA QUIEN NO ASISTIÓ, y el formulario no lo ofrece:
//     el servidor lo rechaza porque es la contradicción que una auditoría
//     encuentra primero.
//
// 4 · CON CUÁNTA NOTA SE APRUEBA NO LO DECIDE EL SISTEMA. «Aprobó» es un dato
//     que se marca, no algo que se deduzca de la nota: el umbral es de cada
//     curso y de la norma que lo exija.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtNum } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

export default function Capacitaciones() {
  const d = useDatos("/management/trainings");
  const [abierta, setAbierta] = useState(null);
  const [nueva, setNueva] = useState({ topic: "", norms: "SGSST",
    instructor: "", held_at: "", duration_hours: "", location: "",
    mandatory: true });
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => d.recargar() });

  if (d.error) {
    return <Fallo error={d.error} que="las capacitaciones"
             onRecargar={d.recargar} />;
  }

  const lista = d.datos?.trainings ?? [];
  const sinAsistentes = lista.filter(t => (t.cobertura?.convocados ?? 0) === 0);

  return (
    <Card>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>Capacitaciones</strong>
        {sinAsistentes.length > 0 && (
          <Chip tone="warn">{sinAsistentes.length} sin asistentes</Chip>
        )}
      </div>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Lo que una auditoría pide de una capacitación no es la lista de temas: es
        la <strong>asistencia firmada</strong>. La cobertura de este módulo
        alimenta el indicador del sistema de gestión.
      </p>

      {lista.length === 0 ? (
        <Empty title="Sin capacitaciones registradas" />
      ) : (
        <Table head={["Código", "Tema", "Normas", "Estado", "Cobertura",
                      "Firmadas", ""]}>
          {lista.map(t => {
            const c = t.cobertura || {};
            return (
              <tr key={t.id}>
                <td>{t.training_code}</td>
                <td>
                  {t.topic}
                  {t.mandatory ? <> · <Chip tone="info">obligatoria</Chip></> : null}
                </td>
                <td>{t.norms || "—"}</td>
                <td>
                  <Chip tone={t.status === "REALIZADA" ? "ok" : "neutral"}>
                    {t.status}
                  </Chip>
                </td>
                <td>
                  {c.convocados === 0
                    ? <Chip tone="warn">sin asistentes</Chip>
                    : <>{fmtNum(c.cobertura_pct)} % · {c.asistieron} de {c.convocados}</>}
                </td>
                <td>
                  {c.convocados === 0 ? "—"
                    : <Chip tone={c.firmados === c.asistieron ? "ok" : "danger"}>
                        {c.firmados} de {c.asistieron}
                      </Chip>}
                </td>
                <td>
                  <Btn onClick={() => setAbierta(abierta === t.id ? null : t.id)}>
                    {abierta === t.id ? "Cerrar" : "Asistencia"}
                  </Btn>
                </td>
              </tr>
            );
          })}
        </Table>
      )}

      {abierta != null && (
        <div style={{ marginTop: 12 }}>
          <Asistencia trainingId={abierta} onHecho={() => d.recargar()} />
        </div>
      )}

      <div style={{ marginTop: 14, paddingTop: 12,
                    borderTop: "1px solid var(--line)" }}>
        <strong style={{ fontSize: 13 }}>Registrar una capacitación</strong>
        <div style={{ marginTop: 9, display: "grid", gap: 9,
                      gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
          <Field label="Tema *">
            <input style={inputEstilo} value={nueva.topic} disabled={obrando}
              onChange={e => setNueva(x => ({ ...x, topic: e.target.value }))} />
          </Field>
          <Field label="Normas" hint="SGSST, ISO9001, BASC. El servidor las valida.">
            <input style={inputEstilo} value={nueva.norms} disabled={obrando}
              onChange={e => setNueva(x => ({ ...x, norms: e.target.value.toUpperCase() }))} />
          </Field>
          <Field label="Instructor">
            <input style={inputEstilo} value={nueva.instructor} disabled={obrando}
              onChange={e => setNueva(x => ({ ...x, instructor: e.target.value }))} />
          </Field>
          <Field label="Fecha en que se dio"
                 hint="Vacío: queda PLANIFICADA. Con fecha, REALIZADA.">
            <input style={inputEstilo} value={nueva.held_at} disabled={obrando}
              placeholder="2026-12-05"
              onChange={e => setNueva(x => ({ ...x, held_at: e.target.value }))} />
          </Field>
          <Field label="Horas">
            <input style={inputEstilo} value={nueva.duration_hours} disabled={obrando}
              inputMode="decimal"
              onChange={e => setNueva(x => ({ ...x, duration_hours: e.target.value }))} />
          </Field>
          <Field label="Lugar">
            <input style={inputEstilo} value={nueva.location} disabled={obrando}
              onChange={e => setNueva(x => ({ ...x, location: e.target.value }))} />
          </Field>
          <Field label="¿Obligatoria?">
            <select style={inputEstilo} value={nueva.mandatory ? "1" : "0"}
              disabled={obrando}
              onChange={e => setNueva(x => ({ ...x, mandatory: e.target.value === "1" }))}>
              <option value="1">Sí</option>
              <option value="0">No</option>
            </select>
          </Field>
        </div>
        <div style={{ marginTop: 9 }}>
          <Btn variant="primary" disabled={obrando || !nueva.topic.trim()}
            onClick={() => {
              correr(() => apiFetch("/management/trainings", { method: "POST",
                body: { topic: nueva.topic.trim(), norms: nueva.norms.trim(),
                        instructor: nueva.instructor.trim() || null,
                        held_at: nueva.held_at.trim() || null,
                        duration_hours: nueva.duration_hours.trim() || null,
                        location: nueva.location.trim() || null,
                        mandatory: nueva.mandatory } }),
                "Capacitación registrada.");
              setNueva(x => ({ ...x, topic: "", instructor: "", held_at: "",
                               duration_hours: "", location: "" }));
            }}>
            Registrar
          </Btn>
        </div>
      </div>
      <Aviso />
    </Card>
  );
}

function Asistencia({ trainingId, onHecho }) {
  const d = useDatos(`/management/trainings/${trainingId}`);
  const [p, setP] = useState({ person_name: "", document_id: "", position: "",
    attended: true, score: "", passed: false, signed: false });
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { d.recargar(); onHecho?.(); } });

  if (d.error) {
    return <Fallo error={d.error} que="la asistencia" onRecargar={d.recargar} />;
  }

  const cob = d.datos?.cobertura ?? {};
  const gente = d.datos?.asistentes ?? [];

  return (
    <Card compact>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>Asistencia</strong>
        {cob.convocados > 0 && (
          <>
            <Chip tone="neutral">
              {fmtNum(cob.cobertura_pct)} % · {cob.asistieron} de {cob.convocados}
            </Chip>
            <Chip tone={cob.firmados === cob.asistieron ? "ok" : "danger"}>
              {cob.firmados} firmadas
            </Chip>
          </>
        )}
      </div>

      {gente.length === 0 ? (
        <div style={{ marginTop: 8 }}>
          <Empty title="Nadie registrado todavía"
            hint="Esto NO es cobertura cero: es que no se ha registrado a quién
                  se convocó." />
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          <Table head={["Persona", "Documento", "Cargo", "Asistió", "Nota",
                        "Aprobó", "Firmó"]}>
            {gente.map(x => (
              <tr key={x.id}>
                <td>{x.person_name}</td>
                <td>{x.document_id || "—"}</td>
                <td>{x.position || "—"}</td>
                <td>{x.attended ? "Sí" : <Chip tone="warn">No</Chip>}</td>
                <td>{x.score == null ? "—" : fmtNum(x.score)}</td>
                <td>{x.passed == null ? "—" : x.passed ? "Sí" : "No"}</td>
                <td>
                  {x.signed
                    ? "Sí"
                    : x.attended ? <Chip tone="danger">falta</Chip> : "—"}
                </td>
              </tr>
            ))}
          </Table>
        </div>
      )}

      <div style={{ marginTop: 12, display: "grid", gap: 9,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Persona *">
          <input style={inputEstilo} value={p.person_name} disabled={obrando}
            onChange={e => setP(x => ({ ...x, person_name: e.target.value }))} />
        </Field>
        <Field label="Documento">
          <input style={inputEstilo} value={p.document_id} disabled={obrando}
            onChange={e => setP(x => ({ ...x, document_id: e.target.value }))} />
        </Field>
        <Field label="Cargo">
          <input style={inputEstilo} value={p.position} disabled={obrando}
            onChange={e => setP(x => ({ ...x, position: e.target.value }))} />
        </Field>
        <Field label="¿Asistió?">
          <select style={inputEstilo} value={p.attended ? "1" : "0"}
            disabled={obrando}
            onChange={e => setP(x => ({ ...x, attended: e.target.value === "1",
              // Quien no asistió no aprueba ni firma: el servidor lo rechaza,
              // así que la pantalla lo limpia en vez de ofrecerlo.
              passed: e.target.value === "1" ? x.passed : false,
              signed: e.target.value === "1" ? x.signed : false }))}>
            <option value="1">Sí</option>
            <option value="0">No</option>
          </select>
        </Field>
        <Field label="Nota" hint="El umbral de aprobación no lo decide el sistema.">
          <input style={inputEstilo} value={p.score} disabled={obrando}
            inputMode="decimal"
            onChange={e => setP(x => ({ ...x, score: e.target.value }))} />
        </Field>
        <Field label="¿Aprobó?">
          <select style={inputEstilo} value={p.passed ? "1" : "0"}
            disabled={obrando || !p.attended}
            onChange={e => setP(x => ({ ...x, passed: e.target.value === "1" }))}>
            <option value="0">No</option>
            <option value="1">Sí</option>
          </select>
        </Field>
        <Field label="¿Firmó?"
               hint="Es lo que una auditoría pide: la asistencia firmada.">
          <select style={inputEstilo} value={p.signed ? "1" : "0"}
            disabled={obrando || !p.attended}
            onChange={e => setP(x => ({ ...x, signed: e.target.value === "1" }))}>
            <option value="0">No</option>
            <option value="1">Sí</option>
          </select>
        </Field>
      </div>
      <div style={{ marginTop: 9 }}>
        <Btn variant="primary" disabled={obrando || !p.person_name.trim()}
          onClick={() => {
            correr(() => apiFetch(
              `/management/trainings/${trainingId}/attendance`,
              { method: "POST", body: {
                  person_name: p.person_name.trim(),
                  document_id: p.document_id.trim() || null,
                  position: p.position.trim() || null,
                  attended: p.attended,
                  score: p.score.trim() || null,
                  passed: p.attended ? p.passed : false,
                  signed: p.attended ? p.signed : false } }),
              "Asistencia registrada.");
            setP(x => ({ ...x, person_name: "", document_id: "", position: "",
                         score: "" }));
          }}>
          Registrar asistencia
        </Btn>
      </div>
      <Aviso />
    </Card>
  );
}
