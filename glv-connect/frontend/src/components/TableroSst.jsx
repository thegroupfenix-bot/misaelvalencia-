// GOS-475 · El tablero de seguridad, que el servidor calculaba y nadie veía.
//
// `GET /sst/dashboard` y `GET /sst/indicators` existían y ninguna pantalla las
// llamaba. El servidor calculaba frecuencia, severidad, avance del plan anual,
// permisos abiertos y vencidos, exámenes vencidos y peligros no aceptables —y
// eso no salía a ninguna parte.
//
// ─── LO QUE PIDE AL USUARIO, Y POR QUÉ NO LO ADIVINO ───────────────────────
//
// Los indicadores vienen en NULL si no se manda el número de trabajadores, y
// eso es correcto: frecuencia y severidad son tasas por cada cien trabajadores,
// así que sin el denominador no hay indicador. El servidor lo dice con
// WORKERS_REQUIRED.
//
// No lo deduzco de la tabla de usuarios. Primero porque los usuarios del
// sistema no son los trabajadores de la operación —un contratista en el patio
// cuenta para el indicador y no tiene usuario—, y segundo porque el número es
// el DEL PERÍODO: quien estaba en nómina ese mes, no quien está hoy. Inventar
// ese número daría un indicador con cara de exacto que ninguna inspección
// aceptaría.
//
// Así que la pantalla lo pide, y mientras no lo tenga MUESTRA EL RESTO: los
// vencimientos y los permisos no dependen del denominador y son lo que alguien
// mira para no dejar a nadie subir a un andamio con el permiso vencido.
//
// ─── LO QUE VA ARRIBA, Y POR QUÉ ──────────────────────────────────────────
//
// Lo VENCIDO va primero: un permiso de trabajo vencido y un examen médico
// vencido son gente que no debería estar haciendo lo que está haciendo. Los
// indicadores del mes son para el cierre; lo vencido es para hoy.
import { useEffect, useState } from "react";
import { Card, Btn, Chip, Field, Empty, Table } from "./ui/Kit.jsx";
import { apiFetch } from "../api.js";
import { inputEstilo } from "./ui/Acciones.jsx";
import { fmtFecha } from "./ui/Panel.jsx";

export function TableroSst() {
  // El período y los trabajadores los teclea la persona. Vacío = el mes de la
  // operación, que el servidor resuelve —y que GOS-474 arregló: lo sacaba del
  // reloj de UTC y el último día del mes mostraba el mes siguiente, o sea cero
  // accidentes—.
  const [periodo, setPeriodo] = useState("");
  const [trabajadores, setTrabajadores] = useState("");
  const [aplicado, setAplicado] = useState({ periodo: "", trabajadores: "" });
  const [datos, setDatos] = useState(null);
  const [estado, setEstado] = useState("cargando");

  useEffect(() => {
    let vivo = true;
    const p = [];
    if (aplicado.periodo) p.push(`period=${aplicado.periodo}`);
    if (aplicado.trabajadores) p.push(`workers=${aplicado.trabajadores}`);
    setEstado("cargando");
    apiFetch(`/sst/dashboard${p.length ? `?${p.join("&")}` : ""}`)
      .then(r => { if (vivo) { setDatos(r); setEstado("ok"); } })
      .catch(e => { if (vivo) setEstado(e?.status === 403 ? "sin-permiso" : "error"); });
    return () => { vivo = false; };
  }, [aplicado]);

  if (estado === "sin-permiso") {
    return (
      <Card tone="surface">
        <strong>Tablero de seguridad y salud</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13 }}>
          Pide el permiso de ver el módulo de SST. No es un error: es la puerta
          haciendo su trabajo.
        </p>
      </Card>
    );
  }
  if (estado === "error") {
    return <Card tone="danger">No se pudo leer el tablero de seguridad.</Card>;
  }

  const ind = datos?.indicadores;
  const venc = datos?.vencimientos ?? {};
  const permisos = venc.permisos_abiertos ?? [];
  const examenes = venc.examenes ?? [];
  const permisosVencidos = permisos.filter(p => p.vencido);
  const examenesVencidos = examenes.filter(e => e.vencido);
  const plan = datos?.plan;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Tablero de seguridad y salud</strong>
          <span style={{ fontSize: 12, color: "var(--muted)" }}>
            Período {datos?.period || "—"}
          </span>
        </div>

        <div style={{ marginTop: 10, display: "flex", gap: 9, alignItems: "flex-end",
                      flexWrap: "wrap" }}>
          <Field label="Período" hint="Vacío = el mes en curso de la operación.">
            <input type="month" style={inputEstilo} value={periodo}
                   onChange={e => setPeriodo(e.target.value)} />
          </Field>
          <Field label="Trabajadores del período"
                 hint="Hace falta para la frecuencia y la severidad: son tasas por cada cien trabajadores. El sistema no lo adivina — un contratista cuenta y no tiene usuario.">
            <input type="number" min="1" style={inputEstilo} value={trabajadores}
                   onChange={e => setTrabajadores(e.target.value)} />
          </Field>
          <Btn onClick={() => setAplicado({ periodo, trabajadores })}
               disabled={estado === "cargando"}>
            Aplicar
          </Btn>
        </div>
      </Card>

      {/* ── LO VENCIDO VA PRIMERO ───────────────────────────────────────────
          Un permiso de trabajo vencido y un examen médico vencido son gente que
          no debería estar haciendo lo que está haciendo. Los indicadores del mes
          son para el cierre; esto es para hoy. */}
      {(permisosVencidos.length > 0 || examenesVencidos.length > 0) && (
        <Card tone="danger">
          <strong>
            {permisosVencidos.length + examenesVencidos.length} vencido(s) · esto es de hoy
          </strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
            Un permiso de trabajo vencido es alguien haciendo una tarea que ya no
            está autorizada. Un examen vencido es alguien en un puesto para el que
            ya no está certificado.
          </p>

          {permisosVencidos.length > 0 && (
            <Table head={["Permiso", "Tipo", "Tarea", "Venció"]}>
              {permisosVencidos.map((p, i) => (
                <tr key={i}>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                    {p.permit_number}
                  </td>
                  <td style={{ fontSize: 12.5 }}>{p.permit_type}</td>
                  <td style={{ fontSize: 12.5 }}>{p.task}</td>
                  <td style={{ fontSize: 12.5 }}>{fmtFecha(p.valid_until)}</td>
                </tr>
              ))}
            </Table>
          )}

          {examenesVencidos.length > 0 && (
            <div style={{ marginTop: permisosVencidos.length ? 10 : 0 }}>
              <Table head={["Examen", "Persona", "Tipo", "Venció"]}>
                {examenesVencidos.map((e, i) => (
                  <tr key={i}>
                    <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                      {e.exam_code}
                    </td>
                    <td style={{ fontSize: 12.5 }}>{e.person_name}</td>
                    <td style={{ fontSize: 12.5 }}>{e.exam_type}</td>
                    <td style={{ fontSize: 12.5 }}>{fmtFecha(e.valid_until)}</td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
        </Card>
      )}

      <Card>
        <strong>Del período</strong>
        <div style={{ marginTop: 10, display: "flex", gap: 9, flexWrap: "wrap" }}>
          <Chip tone={datos?.accidentes_mes ? "danger" : "ok"}>
            {datos?.accidentes_mes ?? 0} accidente(s) en el mes
          </Chip>
          <Chip tone={datos?.peligros_no_aceptables ? "danger" : "ok"}>
            {datos?.peligros_no_aceptables ?? 0} peligro(s) no aceptable(s)
          </Chip>
          <Chip tone={permisos.length ? "warn" : "neutral"}>
            {permisos.length} permiso(s) abierto(s)
          </Chip>
          <Chip tone={examenes.length ? "warn" : "neutral"}>
            {examenes.length} examen(es) por vencer o vencido(s)
          </Chip>
        </div>
      </Card>

      <Card>
        <strong>Frecuencia y severidad</strong>
        {!ind && (
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            Escriba arriba <strong>cuántos trabajadores</strong> tuvo el período.
            Son tasas por cada cien trabajadores, así que sin ese número no hay
            indicador — y poner uno inventado daría una cifra con cara de exacta
            que ninguna inspección aceptaría.
          </p>
        )}
        {ind && ind.ok === false && (
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            El servidor no pudo calcularlos: {ind.detail || ind.error}
          </p>
        )}
        {ind && ind.ok !== false && (
          <div style={{ marginTop: 10, display: "grid", gap: 10,
                        gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
            {/* Cada indicador muestra SU CUENTA, no solo el resultado: una tasa
                sin numerador ni denominador no se puede verificar, y es lo
                primero que pregunta una inspección. */}
            {[["Frecuencia", ind.frecuencia], ["Severidad", ind.severidad]].map(
              ([t, v]) => (
                <div key={t} style={{ padding: "10px 12px", borderRadius: 9,
                                      border: "1px solid var(--line)",
                                      background: "var(--surface)" }}>
                  <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{t}</div>
                  <div style={{ fontSize: 22, fontWeight: 600 }}>
                    {v?.result ?? "—"}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                    {v?.numerator ?? "—"} / {v?.denominator ?? "—"} × 100
                  </div>
                </div>
              ))}
            <div style={{ padding: "10px 12px", borderRadius: 9,
                          border: "1px solid var(--line)",
                          background: "var(--surface)" }}>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Días</div>
              <div style={{ fontSize: 13.5 }}>
                {ind.dias_perdidos ?? 0} perdidos · {ind.dias_cargados ?? 0} cargados
              </div>
            </div>
          </div>
        )}
      </Card>

      <Card>
        <strong>Plan anual</strong>
        {!plan && (
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            No hay plan anual cargado. Sin plan no hay avance que medir, y es lo
            primero que pide una inspección.
          </p>
        )}
        {plan && (
          <div style={{ marginTop: 8, fontSize: 13 }}>
            <div>Año {plan.year} · {plan.ejecutadas ?? 0} de {plan.total ?? 0} actividades</div>
            <div style={{ marginTop: 6 }}>
              {plan.avance_pct == null
                ? <Chip tone="neutral">sin avance que medir</Chip>
                : <Chip tone={plan.avance_pct >= 80 ? "ok" : "warn"}>
                    {plan.avance_pct}% de avance
                  </Chip>}
              {/* Lo ejecutado SIN evidencia va aparte y en rojo: el servicio solo
                  cuenta como avance lo que tiene evidencia, justamente porque es
                  lo que revisa la inspección. Una actividad marcada hecha y sin
                  soporte no es avance, y esconderla haría ver un plan más
                  adelantado de lo que está. */}
              {plan.sin_evidencia > 0 && (
                <span style={{ marginLeft: 8 }}>
                  <Chip tone="danger">
                    {plan.sin_evidencia} ejecutada(s) sin evidencia
                  </Chip>
                </span>
              )}
            </div>
          </div>
        )}
      </Card>

      {permisos.length === 0 && examenes.length === 0
        && !datos?.accidentes_mes && !datos?.peligros_no_aceptables && (
        <Empty icon="✓" title="Nada pendiente en este período"
               hint="Sin permisos abiertos, sin exámenes por vencer, sin accidentes y sin peligros no aceptables." />
      )}
    </div>
  );
}

export default TableroSst;
