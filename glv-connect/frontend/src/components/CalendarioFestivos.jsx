// GOS-61 · El calendario de festivos de Colombia.
//
// LO QUE EL DUEÑO PIDIÓ, LITERAL
//
// «Si, cárgalo completo para tener fechas claras. Resalta los festivos como
// alerta no de festivo».
//
// Esa última frase es la que manda el diseño de esta pantalla, y es una
// instrucción de operación, no de estética: un festivo no se resalta porque
// haya que celebrarlo, se resalta porque ESE DÍA NO SE TRABAJA y eso corre los
// plazos, las entregas y los despachos. Por eso los días salen en tono de
// aviso y la pantalla dice al lado qué se mueve, no «feliz día».
//
// POR QUÉ ADEMÁS HAY UNA CALCULADORA DE PLAZOS
//
// El plazo del reporte de un accidente a la ARL son dos días HÁBILES, y hasta
// hoy el sistema decía «vence en 2 días hábiles» y dejaba la cuenta al lector.
// Es justo la cuenta que se hace mal en Semana Santa: un accidente el miércoles
// 1 de abril de 2026 vence el MARTES 7, no el viernes 3. La calculadora está
// acá para que nadie la haga de memoria.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";
import { roleLevel } from "../roleLevels.js";

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
               "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

// El día de la semana sin pasar por la zona del navegador: una fecha AAAA-MM-DD
// interpretada como hora local se corre un día al oeste de Greenwich, y Bogotá
// está al oeste. Es el mismo defecto que GOS-45 arregló en el servidor.
function diaSemana(iso) {
  return ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"][
    new Date(`${iso}T12:00:00Z`).getUTCDay()];
}

function legible(iso) {
  const [, m, d] = iso.split("-");
  return `${Number(d)} de ${MESES[Number(m) - 1]}`;
}

export function CalendarioFestivos() {
  const [anio, setAnio] = useState(() => new Date().getUTCFullYear());
  // QUIÉN VE EL BOTÓN DE CARGAR UNA EXCEPCIÓN
  //
  // El servidor exige nivel 75 o la función concedida, y eso es lo que de
  // verdad protege la escritura: esconder el botón no es seguridad. Acá se
  // esconde solo para no ofrecerle a alguien una acción que le van a negar.
  //
  // Se consulta el nivel por `/auth/me` en vez de recibirlo por prop porque
  // los paneles de este archivo no reciben el usuario, y pasarlo por seis
  // niveles de componentes para un botón sería peor.
  const yo = useDatos("/auth/me");
  const puedeEditar = roleLevel(yo.datos?.role) >= 75;
  const cal = useDatos(`/calendario/festivos?anio=${anio}`);
  const excepciones = useDatos("/calendario/excepciones");
  const festivos = cal.datos?.festivos ?? [];
  const hoy = new Date().toISOString().slice(0, 10);

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {/* GOS-111 · Un fallo de carga se DICE. Antes se mostraba como
          «no hay nada», y eso hace que alguien registre otra vez lo que
          ya había registrado. */}
      <Fallo error={cal.error || excepciones.error} que="el calendario"
             onRecargar={() => { cal.recargar(); excepciones.recargar(); }} />
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div>
            <strong>Calendario de festivos · Colombia</strong>
            <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
              Los días en que <strong>no se trabaja</strong>. Están resaltados
              como aviso porque corren los plazos: una entrega «a tres días» que
              cruza un festivo no llega el día que uno cuenta de memoria.
            </p>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <Btn onClick={() => setAnio(a => a - 1)}>‹</Btn>
            <strong style={{ fontSize: 15, minWidth: 54, textAlign: "center" }}>{anio}</strong>
            <Btn onClick={() => setAnio(a => a + 1)}>›</Btn>
          </div>
        </div>

        <p style={{ margin: "10px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
          {cal.datos?.regla}
        </p>
      </Card>

      <PlazoHabil />

      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
          <strong>{festivos.length} días festivos en {anio}</strong>
          {festivos.some(d => d.coincidencia) && (
            // Los años en que San Pedro y el Sagrado Corazón caen el mismo
            // lunes tienen un festivo menos. Pasó en 2025 y conviene que se vea,
            // porque quien planifica el año cuenta los puentes.
            <Chip tone="warn">dos celebraciones coinciden: un día festivo menos</Chip>
          )}
        </div>

        <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
          {festivos.map(d => {
            const pasado = d.fecha < hoy;
            return (
              <div key={d.fecha} style={{
                display: "flex", justifyContent: "space-between", gap: 10,
                flexWrap: "wrap", alignItems: "center",
                padding: "8px 11px", borderRadius: 8,
                // El resaltado como ALERTA que el dueño pidió: borde y fondo de
                // aviso, no de celebración. Los ya pasados se apagan para que
                // el aviso siga significando algo —un aviso que sale siempre se
                // aprende a ignorar, y en este sistema ya hubo uno así—.
                border: `1px solid ${pasado ? "var(--line)" : "var(--warn)"}`,
                background: pasado ? "transparent" : "color-mix(in srgb, var(--warn) 9%, transparent)",
                opacity: pasado ? .5 : 1,
              }}>
                <div>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                                flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13.5 }}>{legible(d.fecha)}</strong>
                    <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                      {diaSemana(d.fecha)}
                    </span>
                    {d.fecha === hoy && <Chip tone="warn">hoy</Chip>}
                  </div>
                  <div style={{ marginTop: 3, fontSize: 12.5 }}>{d.nombre}</div>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center",
                              flexWrap: "wrap" }}>
                  {d.tipo === "DECRETO"
                    ? <Chip tone="info">{d.fuente}</Chip>
                    : d.fecha_nominal
                      // La fecha de verdad de la celebración, que es lo que
                      // alguien busca cuando pregunta «¿y el 12 de octubre?».
                      ? <Chip tone="neutral" mono>
                          se celebra el {legible(d.fecha_nominal)} · trasladado al lunes
                        </Chip>
                      : <Chip tone="neutral">fecha fija</Chip>}
                </div>
              </div>
            );
          })}
          {festivos.length === 0 && cal.cargando !== true && (
            <Empty icon="○" title="Sin festivos" hint="Revise el año." />
          )}
        </div>
      </Card>

      <Excepciones datos={excepciones} puedeEditar={puedeEditar}
                   onCambio={() => { excepciones.recargar(); cal.recargar(); }} />
    </div>
  );
}

// ─── La calculadora de plazos ───────────────────────────────────────────────

function PlazoHabil() {
  const [dia, setDia] = useState(() => new Date().toISOString().slice(0, 10));
  const [n, setN] = useState(2);
  const r = useDatos(`/calendario/habil?dia=${dia}&mas=${n}`);

  return (
    <Card>
      <strong>¿Cuándo vence un plazo en días hábiles?</strong>
      <p style={{ margin: "6px 0 12px", fontSize: 13, opacity: .75 }}>
        El día de partida no cuenta, y se saltan sábados, domingos y festivos.
        Son dos días hábiles para el reporte de un accidente a la ARL.
      </p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="desde">
          <input type="date" value={dia} style={inputEstilo}
                 onChange={e => setDia(e.target.value)} />
        </Field>
        <Field label="días hábiles">
          <input type="number" min="0" max="365" value={n} style={{ ...inputEstilo, width: 90 }}
                 onChange={e => setN(e.target.value)} />
        </Field>
        <div style={{ paddingBottom: 4 }}>
          {r.datos?.vence_el
            ? <div>
                <Chip tone={r.datos.habil ? "ok" : "warn"}>
                  {r.datos.habil ? "el día de partida es hábil"
                                 : "el día de partida NO es hábil"}
                </Chip>{" "}
                <strong style={{ fontSize: 15 }}>vence el {r.datos.vence_el}</strong>{" "}
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  ({diaSemana(r.datos.vence_el)})
                </span>
              </div>
            : <span style={{ fontSize: 12.5, color: "var(--muted)" }}>—</span>}
        </div>
      </div>
    </Card>
  );
}

// ─── Las excepciones por decreto ────────────────────────────────────────────

function Excepciones({ datos, puedeEditar, onCambio }) {
  const [abierto, setAbierto] = useState(false);
  const { obrando, correr, Aviso } = useAccion({ onHecho: onCambio });
  const [f, setF] = useState({ holiday_date: "", name: "", kind: "DECRETO", source: "" });
  const lista = datos.datos?.excepciones ?? [];

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div>
          <strong>Excepciones por decreto</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
            El calendario de arriba se <strong>calcula</strong> con la Ley 51 de
            1983, así que no hay que cargarlo cada año. Lo que el cálculo no
            puede saber va acá: un decreto que declara un festivo nuevo, o un
            día que deja de serlo.
          </p>
        </div>
        {puedeEditar && (
          <Btn onClick={() => setAbierto(v => !v)}>
            {abierto ? "Cancelar" : "Cargar excepción"}
          </Btn>
        )}
      </div>

      <Aviso />

      {abierto && (
        <div style={{ marginTop: 12, display: "grid", gap: 10,
                      border: "1px solid var(--line)", borderRadius: 8, padding: 12 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="fecha">
              <input type="date" value={f.holiday_date} style={inputEstilo}
                     onChange={e => setF({ ...f, holiday_date: e.target.value })} />
            </Field>
            <Field label="qué hace">
              <select value={f.kind} style={inputEstilo}
                      onChange={e => setF({ ...f, kind: e.target.value })}>
                <option value="DECRETO">agrega un festivo</option>
                <option value="EXCLUIDO">quita uno que el cálculo puso</option>
              </select>
            </Field>
            <Field label="nombre del día" style={{ flex: 1, minWidth: 180 }}>
              <input value={f.name} style={inputEstilo} placeholder="Día de…"
                     onChange={e => setF({ ...f, name: e.target.value })} />
            </Field>
          </div>
          <Field label="fuente"
                 hint="La norma que lo dice. Es obligatoria: mover un plazo legal sin poder citar la norma deja el plazo indefendible ante un inspector.">
            <input value={f.source} style={inputEstilo}
                   placeholder="Decreto 1234 de 2026"
                   onChange={e => setF({ ...f, source: e.target.value })} />
          </Field>
          <div>
            <Btn variant="primary" disabled={obrando}
                 onClick={() => correr(
                   () => apiFetch("/calendario/excepciones",
                                  { method: "POST", body: f }),
                   "Excepción cargada.").then(r => { if (r) setAbierto(false); })}>
              Cargar
            </Btn>
          </div>
        </div>
      )}

      <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
        {lista.length === 0
          ? <Empty icon="○" title="Sin excepciones"
                   hint="El calendario calculado alcanza. Esto solo se usa cuando sale un decreto." />
          : lista.map(e => (
            <div key={e.id} style={{ display: "flex", justifyContent: "space-between",
                                     gap: 10, flexWrap: "wrap", alignItems: "center",
                                     border: "1px solid var(--line)", borderRadius: 8,
                                     padding: "8px 11px" }}>
              <div>
                <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                              flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13.5 }}>{e.holiday_date}</strong>
                  <Chip tone={e.kind === "EXCLUIDO" ? "neutral" : "warn"}>
                    {e.kind === "EXCLUIDO" ? "deja de ser festivo" : "festivo por decreto"}
                  </Chip>
                </div>
                <div style={{ marginTop: 3, fontSize: 12.5 }}>{e.name}</div>
                <div style={{ marginTop: 2, fontSize: 11.5, color: "var(--muted)" }}>
                  {e.source}{e.creado_por ? ` · cargada por ${e.creado_por}` : ""}
                </div>
              </div>
              {puedeEditar && (
                <Btn variant="danger" disabled={obrando}
                     onClick={() => correr(
                       () => apiFetch(`/calendario/excepciones/${e.id}`,
                                      { method: "DELETE" }),
                       "Excepción quitada.")}>
                  Quitar
                </Btn>
              )}
            </div>
          ))}
      </div>
    </Card>
  );
}
