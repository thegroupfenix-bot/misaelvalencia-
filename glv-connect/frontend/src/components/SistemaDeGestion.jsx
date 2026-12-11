// GOS-217 · Riesgos, programa de auditoría y revisión por la dirección.
//
// QUÉ CUBRE
//
//   GET/POST /management/risks
//   GET/POST /management/audit-programs
//   POST     /management/audit-programs/:id/approve
//   GET/POST /management/management-reviews
//
// POR QUÉ EXISTE
//
// Las tres tablas tenían columnas completas y nadie las escribía. Un sistema de
// gestión **sin riesgos registrados no tiene de qué hablar** en su revisión; las
// auditorías se podían registrar una por una y el programa que las planea no,
// así que había ejecución sin plan; y la revisión por la dirección es un
// requisito **explícito** de la norma — sin filas, una auditoría de
// certificación pregunta por ella y no hay qué mostrar.
//
// LO QUE LA PANTALLA NO DECIDE, Y ES LO IMPORTANTE DEL RIESGO
//
// La **escala** no la pone el sistema: ni el rango de probabilidad e impacto ni
// los umbrales que convierten un producto en BAJO, MEDIO, ALTO o EXTREMO. Es el
// método de la organización —un riesgo clasificado con una escala inventada se
// trata con la urgencia equivocada— así que los niveles corrientes se ofrecen
// como **sugerencia servida por el servidor** y el nivel se guarda como lo
// determina quien evalúa. Es la pregunta 25.
//
// LO QUE SÍ SE COMPRUEBA, porque no depende de la escala: un control **no puede
// empeorar** el riesgo, y **no hay residual sin controles declarados** —un
// residual más bajo afirma que algo mitiga, y sin controles esa mejora no se
// puede auditar—. El formulario lo dice antes de intentar.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const TONO_NIVEL = { BAJO: "ok", MEDIO: "warn", ALTO: "danger", EXTREMO: "danger" };

export default function SistemaDeGestion() {
  return (
    <>
      <Riesgos />
      <div style={{ marginTop: 16 }}><ProgramaDeAuditoria /></div>
      <div style={{ marginTop: 16 }}><RevisionPorLaDireccion /></div>
    </>
  );
}

// ─── La matriz de riesgos ───────────────────────────────────────────────────
function Riesgos() {
  const d = useDatos("/management/risks");
  const [f, setF] = useState({ description: "", norms: "ISO9001", cause: "",
    consequence: "", probability: "", impact: "", inherent_level: "",
    existing_controls: "", residual_prob: "", residual_impact: "",
    residual_level: "", treatment: "" });
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => d.recargar() });

  if (d.error) {
    return <Fallo error={d.error} que="los riesgos" onRecargar={d.recargar} />;
  }

  const riesgos = d.datos?.risks ?? [];
  const niveles = d.datos?.niveles_sugeridos ?? [];
  const sinTratar = riesgos.filter(r => (r.falta ?? []).length > 0);

  // Las dos incoherencias que el servidor rechaza, dichas ANTES de intentar.
  const n = (v) => v.trim() === "" ? null : Number(v);
  const empeora = (n(f.residual_prob) !== null && n(f.probability) !== null
                   && n(f.residual_prob) > n(f.probability))
    || (n(f.residual_impact) !== null && n(f.impact) !== null
        && n(f.residual_impact) > n(f.impact));
  const residualSinControles = !f.existing_controls.trim()
    && (n(f.residual_prob) !== null || n(f.residual_impact) !== null);

  return (
    <Card>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>Matriz de riesgos</strong>
        {sinTratar.length > 0 && (
          <Chip tone="warn">{sinTratar.length} sin tratar del todo</Chip>
        )}
      </div>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        La <strong>escala la define la organización</strong>: el sistema no
        inventa los umbrales de BAJO, MEDIO, ALTO o EXTREMO, porque un riesgo
        clasificado con una escala ajena se trata con la urgencia equivocada.
      </p>

      {riesgos.length === 0 ? (
        <Empty title="Sin riesgos registrados"
          hint="Un sistema de gestión sin riesgos no tiene de qué hablar en su
                revisión por la dirección." />
      ) : (
        <Table head={["Código", "Riesgo", "Inherente", "Residual", "Dueño",
                      "Falta"]}>
          {riesgos.map(r => (
            <tr key={r.id}>
              <td>{r.code}</td>
              <td>{r.description}</td>
              <td>
                {r.inherent_level
                  ? <Chip tone={TONO_NIVEL[r.inherent_level] || "neutral"}>
                      {r.inherent_level}
                    </Chip>
                  : <Chip tone="warn">sin clasificar</Chip>}
                {r.probability != null && r.impact != null
                  && ` · ${r.probability}×${r.impact}`}
              </td>
              <td>
                {r.residual_level
                  ? <Chip tone={TONO_NIVEL[r.residual_level] || "neutral"}>
                      {r.residual_level}
                    </Chip>
                  : "—"}
              </td>
              <td>{r.owner_name || <span style={{ color: "var(--muted)" }}>nadie</span>}</td>
              <td style={{ fontSize: 12 }}>
                {(r.falta ?? []).length === 0
                  ? <Chip tone="ok">tratado</Chip>
                  : (r.falta ?? []).join("; ")}
              </td>
            </tr>
          ))}
        </Table>
      )}

      <div style={{ marginTop: 12, paddingTop: 10,
                    borderTop: "1px solid var(--line)" }}>
        <strong style={{ fontSize: 13 }}>Registrar un riesgo</strong>
        <div style={{ marginTop: 9, display: "grid", gap: 9,
                      gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
          <Field label="Riesgo *">
            <input style={inputEstilo} value={f.description} disabled={obrando}
              onChange={e => setF(x => ({ ...x, description: e.target.value }))} />
          </Field>
          <Field label="Normas" hint="El servidor las valida.">
            <input style={inputEstilo} value={f.norms} disabled={obrando}
              onChange={e => setF(x => ({ ...x, norms: e.target.value.toUpperCase() }))} />
          </Field>
          <Field label="Causa">
            <input style={inputEstilo} value={f.cause} disabled={obrando}
              onChange={e => setF(x => ({ ...x, cause: e.target.value }))} />
          </Field>
          <Field label="Consecuencia">
            <input style={inputEstilo} value={f.consequence} disabled={obrando}
              onChange={e => setF(x => ({ ...x, consequence: e.target.value }))} />
          </Field>
          <Field label="Probabilidad" hint="Entero desde 1, en SU escala.">
            <input style={inputEstilo} value={f.probability} disabled={obrando}
              inputMode="numeric"
              onChange={e => setF(x => ({ ...x, probability: e.target.value }))} />
          </Field>
          <Field label="Impacto" hint="Entero desde 1, en SU escala.">
            <input style={inputEstilo} value={f.impact} disabled={obrando}
              inputMode="numeric"
              onChange={e => setF(x => ({ ...x, impact: e.target.value }))} />
          </Field>
          <Field label="Nivel inherente"
                 hint="Lo determina quien evalúa, no el sistema.">
            <input style={inputEstilo} value={f.inherent_level} disabled={obrando}
              list="niveles-riesgo"
              onChange={e => setF(x => ({ ...x, inherent_level: e.target.value.toUpperCase() }))} />
            <datalist id="niveles-riesgo">
              {niveles.map(x => <option key={x} value={x} />)}
            </datalist>
          </Field>
          <Field label="Controles existentes"
                 hint="Sin esto no se puede declarar riesgo residual.">
            <input style={inputEstilo} value={f.existing_controls} disabled={obrando}
              onChange={e => setF(x => ({ ...x, existing_controls: e.target.value }))} />
          </Field>
          <Field label="Probabilidad residual">
            <input style={inputEstilo} value={f.residual_prob} disabled={obrando}
              inputMode="numeric"
              onChange={e => setF(x => ({ ...x, residual_prob: e.target.value }))} />
          </Field>
          <Field label="Impacto residual">
            <input style={inputEstilo} value={f.residual_impact} disabled={obrando}
              inputMode="numeric"
              onChange={e => setF(x => ({ ...x, residual_impact: e.target.value }))} />
          </Field>
          <Field label="Nivel residual">
            <input style={inputEstilo} value={f.residual_level} disabled={obrando}
              list="niveles-riesgo"
              onChange={e => setF(x => ({ ...x, residual_level: e.target.value.toUpperCase() }))} />
          </Field>
          <Field label="Tratamiento" hint="Evitar, mitigar, transferir, aceptar.">
            <input style={inputEstilo} value={f.treatment} disabled={obrando}
              onChange={e => setF(x => ({ ...x, treatment: e.target.value }))} />
          </Field>
        </div>

        {empeora && (
          <Card compact tone="danger" style={{ marginTop: 9 }}>
            El riesgo <strong>residual es peor que el inherente</strong>. Un
            control no empeora el riesgo: o la evaluación está mal, o esos
            «controles» no son controles.
          </Card>
        )}
        {residualSinControles && (
          <Card compact tone="danger" style={{ marginTop: 9 }}>
            Hay riesgo residual <strong>sin controles declarados</strong>. Un
            residual más bajo afirma que algo mitiga el inherente; sin controles
            esa mejora no se puede auditar.
          </Card>
        )}

        <div style={{ marginTop: 9 }}>
          <Btn variant="primary"
            disabled={obrando || !f.description.trim() || empeora
                      || residualSinControles}
            onClick={() => {
              correr(() => apiFetch("/management/risks", { method: "POST",
                body: { description: f.description.trim(), norms: f.norms.trim(),
                        cause: f.cause.trim() || null,
                        consequence: f.consequence.trim() || null,
                        probability: f.probability.trim() || null,
                        impact: f.impact.trim() || null,
                        inherent_level: f.inherent_level.trim() || null,
                        existing_controls: f.existing_controls.trim() || null,
                        residual_prob: f.residual_prob.trim() || null,
                        residual_impact: f.residual_impact.trim() || null,
                        residual_level: f.residual_level.trim() || null,
                        treatment: f.treatment.trim() || null } }),
                "Riesgo registrado.");
              setF(x => ({ ...x, description: "", cause: "", consequence: "",
                           probability: "", impact: "", inherent_level: "",
                           existing_controls: "", residual_prob: "",
                           residual_impact: "", residual_level: "",
                           treatment: "" }));
            }}>
            Registrar
          </Btn>
        </div>
      </div>
      <Aviso />
    </Card>
  );
}

// ─── El programa anual ──────────────────────────────────────────────────────
function ProgramaDeAuditoria() {
  const d = useDatos("/management/audit-programs");
  const [f, setF] = useState({ year: "", norms: "ISO9001", criteria: "" });
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => d.recargar() });

  if (d.error) {
    return <Fallo error={d.error} que="el programa de auditoría"
             onRecargar={d.recargar} />;
  }
  const programas = d.datos?.programs ?? [];

  return (
    <Card>
      <strong>Programa anual de auditoría</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Es el <strong>plan</strong> contra el que se ejecutan las auditorías del
        año. Las auditorías se podían registrar una por una y el programa que las
        planea no existía: había ejecución sin plan.
      </p>

      {programas.length === 0 ? (
        <Empty title="Sin programa de auditoría" />
      ) : (
        <Table head={["Año", "Normas", "Estado", "Aprobó", "Auditorías", ""]}>
          {programas.map(p => (
            <tr key={p.id}>
              <td>{p.year}</td>
              <td>{p.norms || "—"}</td>
              <td>
                <Chip tone={p.status === "APROBADO" ? "ok" : "warn"}>
                  {p.status}
                </Chip>
              </td>
              <td>{p.approved_name || "—"}</td>
              <td>
                {p.auditorias === 0 && p.status === "APROBADO"
                  ? <Chip tone="warn">ninguna</Chip>
                  : p.auditorias}
              </td>
              <td>
                {p.status !== "APROBADO" && (
                  <Btn disabled={obrando}
                    onClick={() => correr(
                      () => apiFetch(`/management/audit-programs/${p.id}/approve`,
                        { method: "POST" }),
                      `Programa ${p.year} aprobado.`)}>
                    Aprobar
                  </Btn>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}

      <div style={{ marginTop: 12, display: "grid", gap: 9,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Año *">
          <input style={inputEstilo} value={f.year} disabled={obrando}
            inputMode="numeric" placeholder="2027"
            onChange={e => setF(x => ({ ...x, year: e.target.value }))} />
        </Field>
        <Field label="Normas">
          <input style={inputEstilo} value={f.norms} disabled={obrando}
            onChange={e => setF(x => ({ ...x, norms: e.target.value.toUpperCase() }))} />
        </Field>
        <Field label="Criterios">
          <input style={inputEstilo} value={f.criteria} disabled={obrando}
            onChange={e => setF(x => ({ ...x, criteria: e.target.value }))} />
        </Field>
      </div>
      <div style={{ marginTop: 9 }}>
        <Btn variant="primary" disabled={obrando || !f.year.trim()}
          onClick={() => {
            correr(() => apiFetch("/management/audit-programs",
              { method: "POST", body: { year: Number(f.year),
                  norms: f.norms.trim(),
                  criteria: f.criteria.trim() || null } }),
              "Programa creado.");
            setF(x => ({ ...x, year: "", criteria: "" }));
          }}>
          Crear el programa
        </Btn>
      </div>
      <Aviso />
    </Card>
  );
}

// ─── La revisión por la dirección ───────────────────────────────────────────
function RevisionPorLaDireccion() {
  const d = useDatos("/management/management-reviews");
  const [f, setF] = useState({ year: "", norms: "ISO9001", held_at: "",
    attendees: "", inputs: "", decisions: "", resources: "" });
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => d.recargar() });

  if (d.error) {
    return <Fallo error={d.error} que="las revisiones por la dirección"
             onRecargar={d.recargar} />;
  }
  const revisiones = d.datos?.reviews ?? [];

  return (
    <Card>
      <strong>Revisión por la dirección</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Es un requisito <strong>explícito</strong> de la norma. Sin filas, una
        auditoría de certificación pregunta por ella y no hay qué mostrar. Las{" "}
        <strong>entradas</strong> y las <strong>decisiones</strong> son
        obligatorias: sin entradas no se revisó nada, y sin decisiones la reunión
        no decidió nada.
      </p>

      {revisiones.length === 0 ? (
        <Empty title="Sin revisiones registradas" />
      ) : (
        <Table head={["Código", "Año", "Estado", "Fecha", "Asistentes",
                      "Decisiones"]}>
          {revisiones.map(r => (
            <tr key={r.id}>
              <td>{r.review_code}</td>
              <td>{r.year}</td>
              <td>
                <Chip tone={r.status === "REALIZADA" ? "ok" : "neutral"}>
                  {r.status}
                </Chip>
              </td>
              <td>{r.held_at || "—"}</td>
              <td>
                {r.attendees || <Chip tone="warn">sin registrar</Chip>}
              </td>
              <td style={{ fontSize: 12 }}>{r.decisions}</td>
            </tr>
          ))}
        </Table>
      )}

      <div style={{ marginTop: 12, display: "grid", gap: 9,
                    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
        <Field label="Año *">
          <input style={inputEstilo} value={f.year} disabled={obrando}
            inputMode="numeric"
            onChange={e => setF(x => ({ ...x, year: e.target.value }))} />
        </Field>
        <Field label="Fecha" hint="Vacío: queda PLANIFICADA.">
          <input style={inputEstilo} value={f.held_at} disabled={obrando}
            placeholder="2026-12-20"
            onChange={e => setF(x => ({ ...x, held_at: e.target.value }))} />
        </Field>
        <Field label="Asistentes"
               hint="Sin quiénes estuvieron no se demuestra que la dirección participó.">
          <input style={inputEstilo} value={f.attendees} disabled={obrando}
            onChange={e => setF(x => ({ ...x, attendees: e.target.value }))} />
        </Field>
        <Field label="Entradas *" hint="Sobre qué información se decidió.">
          <input style={inputEstilo} value={f.inputs} disabled={obrando}
            onChange={e => setF(x => ({ ...x, inputs: e.target.value }))} />
        </Field>
        <Field label="Decisiones *" hint="Qué se decidió.">
          <input style={inputEstilo} value={f.decisions} disabled={obrando}
            onChange={e => setF(x => ({ ...x, decisions: e.target.value }))} />
        </Field>
        <Field label="Recursos asignados">
          <input style={inputEstilo} value={f.resources} disabled={obrando}
            onChange={e => setF(x => ({ ...x, resources: e.target.value }))} />
        </Field>
      </div>
      <div style={{ marginTop: 9 }}>
        <Btn variant="primary"
          disabled={obrando || !f.year.trim() || !f.inputs.trim()
                    || !f.decisions.trim()}
          onClick={() => {
            correr(() => apiFetch("/management/management-reviews",
              { method: "POST", body: { year: Number(f.year),
                  norms: f.norms.trim(), held_at: f.held_at.trim() || null,
                  attendees: f.attendees.trim() || null,
                  inputs: f.inputs.trim(), decisions: f.decisions.trim(),
                  resources: f.resources.trim() || null } }),
              "Revisión registrada.");
            setF(x => ({ ...x, held_at: "", attendees: "", inputs: "",
                         decisions: "", resources: "" }));
          }}>
          Registrar la revisión
        </Btn>
      </div>
      <Aviso />
    </Card>
  );
}
