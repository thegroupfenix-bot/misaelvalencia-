// GOS-173 · La pantalla del alcance de datos. Dos endpoints sin camino.
//
// QUÉ CUBRE
//
//   POST /data-scope/grant    conceder a alguien un alcance de datos
//   POST /data-scope/revoke   quitárselo
//
// POR QUÉ ES LA GEMELA DE LA DE AUTORIDAD
//
// La autoridad decide QUÉ PUEDE APROBAR alguien. El alcance decide QUÉ DATOS
// VE: solo lo suyo, lo de su área, o todo. Son las dos mitades de lo mismo, y
// hasta hoy esta se administraba solo por API.
//
// TRES COSAS QUE LA PANTALLA MUESTRA Y QUE NO SON OBVIAS
//
// 1 · EL ORIGEN DEL ALCANCE, no solo el alcance. El servicio devuelve de dónde
//     sale: una concesión explícita, el nivel del rol, o `SUPER_ADMIN`. Sin el
//     origen, «ve todo» y «ve todo porque es superusuario» se leen igual, y son
//     cosas distintas: una se puede revocar y la otra no.
//
// 2 · EL MOTIVO ES OBLIGATORIO, y lo dice el servidor —`MOTIVO_REQUERIDO`—. La
//     pantalla lo exige antes de intentar, porque una concesión de acceso a
//     datos sin motivo escrito es la que nadie puede explicar después.
//
// 3 · EL HISTORIAL. Quién concedió qué y cuándo lo quitó. Un acceso a datos que
//     se concedió y se revocó sin rastro es un acceso que, ante una pregunta,
//     nadie puede reconstruir.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// Los tres alcances del servicio. Van en este orden —de menos a más— porque es
// el orden en que se piensa el permiso, y porque TODAS es el que hay que elegir
// a conciencia.
const ALCANCES = [
  { v: "PROPIAS", t: "PROPIAS — solo lo que la persona registró" },
  { v: "AREA", t: "AREA — lo de su área" },
  { v: "TODAS", t: "TODAS — todo lo de la empresa" },
];

const TONO = { PROPIAS: "neutral", AREA: "info", TODAS: "warn" };

const fila = { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" };
const titulo = { display: "flex", justifyContent: "space-between",
                 alignItems: "baseline", gap: 10, flexWrap: "wrap" };

function Txt({ label, value, onChange, disabled, ph, hint, tipo = "text" }) {
  return (
    <Field label={label} hint={hint}>
      <input type={tipo} style={inputEstilo} value={value} disabled={disabled}
             placeholder={ph} onChange={e => onChange(e.target.value)} />
    </Field>
  );
}

export function AlcanceDeDatos() {
  const { obrando, correr, Aviso } = useAccion();
  const gente = useDatos("/users");
  const concedidos = useDatos("/data-scope/granted");
  const [persona, setPersona] = useState("");
  const suyo = useDatos(persona ? `/data-scope/of/${persona}` : null);

  const [f, setF] = useState({ moduleCode: "", scope: "", validFrom: "",
    validUntil: "", reason: "" });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const lista = Array.isArray(gente.datos) ? gente.datos : (gente.datos?.users ?? []);
  const scopes = suyo.datos?.scopes ?? [];
  const historial = suyo.datos?.history ?? [];
  // El campo se llama `granted`, leído de la ruta. Sin alternativa: mi primera
  // versión ponía `granted ?? scopes`, que es adivinar con red, y la red es el
  // problema —si el nombre fuera otro, la tabla saldría vacía y nadie sabría
  // que no se consultó nada—.
  const vivos = concedidos.datos?.granted ?? [];

  // Los módulos salen de lo que el servicio devuelve para esa persona: son los
  // que tienen alcance de datos, y una lista a mano acá se desfasaría del día
  // en que se agregue uno.
  const modulos = scopes.map(s => s.module_code);

  const puede = persona && f.moduleCode && f.scope && f.reason.trim();

  return (
    <>
      <Aviso />

      <Card>
        <div style={titulo}>
          <strong>Alcance de datos de una persona</strong>
        </div>
        <Fallo error={gente.error} que="las personas" onRecargar={gente.recargar} />
        <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
          La autoridad decide qué puede <strong>aprobar</strong> alguien. El
          alcance decide qué <strong>ve</strong>: solo lo suyo, lo de su área, o
          todo.
        </p>

        <div style={{ ...fila, marginTop: 12 }}>
          <Field label="Persona">
            <select style={inputEstilo} value={persona} disabled={obrando}
                    onChange={e => { setPersona(e.target.value);
                                     setF(x => ({ ...x, moduleCode: "" })); }}>
              <option value="">{lista.length ? "Elija a la persona…" : "Sin personas"}</option>
              {lista.map(u => (
                <option key={u.id} value={u.id}>
                  {u.name || u.username} — {u.role}
                </option>
              ))}
            </select>
          </Field>
        </div>

        {persona && (
          <>
            <Fallo error={suyo.error} que="su alcance" onRecargar={suyo.recargar} />
            <div style={{ marginTop: 12 }}>
              {scopes.length === 0
                ? <Empty title="Sin módulos con alcance de datos" />
                : <Table head={["Módulo", "Alcance", "De dónde sale", "Vigencia", ""]}>
                    {scopes.map(s => (
                      <tr key={s.module_code}>
                        <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                          {s.module_code}
                        </td>
                        <td><Chip tone={TONO[s.scope] || "neutral"}>{s.scope}</Chip></td>
                        <td>
                          {/* EL ORIGEN. Sin él, «ve todo» y «ve todo porque es
                              superusuario» se leen igual, y son cosas
                              distintas: una se revoca y la otra no. */}
                          <Chip>{String(s.origen || "").replace(/_/g, " ")}</Chip>
                        </td>
                        <td style={{ fontSize: 12 }}>
                          {s.valid_from || s.valid_until
                            ? `${s.valid_from ? fmtFecha(s.valid_from) : "—"} a ` +
                              `${s.valid_until ? fmtFecha(s.valid_until) : "sin fin"}`
                            : "—"}
                        </td>
                        <td>
                          {/* Solo se revoca lo CONCEDIDO. Un alcance que sale
                              del rol o del superusuario no se quita por acá, y
                              ofrecer el botón haría creer que sí. */}
                          {/* `CONCEDIDO`, no `CONCESION`. Escribí el segundo
                              y el botón de revocar NUNCA habría aparecido: la
                              pantalla mostraría la tabla y no habría forma de
                              quitar nada, o sea que el segundo endpoint
                              seguiría sin camino, que es justo lo que esta
                              pantalla viene a resolver. Los cinco valores
                              reales son CONCEDIDO, NIVEL, NIVEL_TRAS_VENCER,
                              SIN_USUARIO y SUPER_ADMIN. */}
                          {s.origen === "CONCEDIDO"
                            ? <Btn variant="danger" disabled={obrando}
                                   onClick={() => correr(async () => {
                                     const r = await apiFetch("/data-scope/revoke",
                                       { method: "POST", body: {
                                         userId: Number(persona),
                                         moduleCode: s.module_code } });
                                     suyo.recargar(); concedidos.recargar();
                                     return r;
                                   }, `Alcance de ${s.module_code} revocado.`)}>
                                Revocar
                              </Btn>
                            : <span style={{ fontSize: 11.5, opacity: .75 }}>
                                no es una concesión
                              </span>}
                        </td>
                      </tr>
                    ))}
                  </Table>}
            </div>
          </>
        )}
      </Card>

      {persona && (
        <Card style={{ marginTop: 14 }}>
          <div style={titulo}><strong>Conceder un alcance</strong></div>

          <div style={{ ...fila, marginTop: 12 }}>
            <Field label="Módulo">
              <select style={inputEstilo} value={f.moduleCode} disabled={obrando}
                      onChange={e => set("moduleCode")(e.target.value)}>
                <option value="">
                  {modulos.length ? "Elija el módulo…" : "Sin módulos con alcance"}
                </option>
                {modulos.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </Field>
            <Field label="Alcance">
              <select style={inputEstilo} value={f.scope} disabled={obrando}
                      onChange={e => set("scope")(e.target.value)}>
                <option value="">Elija el alcance…</option>
                {ALCANCES.map(a => <option key={a.v} value={a.v}>{a.t}</option>)}
              </select>
            </Field>
            <Txt label="Desde" tipo="date" value={f.validFrom}
                 onChange={set("validFrom")} disabled={obrando} />
            <Txt label="Hasta" tipo="date" value={f.validUntil}
                 onChange={set("validUntil")} disabled={obrando}
                 hint="Vacío: sin vencimiento" />
          </div>
          <div style={{ ...fila, marginTop: 10 }}>
            <Txt label="Motivo" value={f.reason} onChange={set("reason")}
                 disabled={obrando} ph="Cubre el área mientras el jefe está de viaje"
                 hint="Obligatorio" />
            <Btn variant="primary" disabled={obrando || !puede}
                 onClick={() => correr(async () => {
                   const r = await apiFetch("/data-scope/grant",
                     { method: "POST", body: {
                       userId: Number(persona), moduleCode: f.moduleCode,
                       scope: f.scope,
                       validFrom: f.validFrom || null,
                       validUntil: f.validUntil || null,
                       reason: f.reason.trim() } });
                   setF(x => ({ ...x, reason: "" }));
                   suyo.recargar(); concedidos.recargar();
                   return { ...r, aviso: f.scope === "TODAS"
                     ? "Concedido TODAS: esta persona ve todo lo de la empresa " +
                       "en ese módulo. Conviene ponerle fecha de fin."
                     : null };
                 }, "Alcance concedido.")}>
              Conceder
            </Btn>
          </div>

          {!puede && (
            <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
              {!f.reason.trim() && f.moduleCode && f.scope
                ? "El motivo es obligatorio y lo exige el servidor: una concesión " +
                  "de acceso a datos sin motivo escrito es la que nadie puede " +
                  "explicar después."
                : "Elija el módulo y el alcance, y escriba el motivo."}
            </p>
          )}

          {/* TODAS sin fecha de fin es lo que más dura sin que nadie lo revise.
              Se avisa, no se bloquea: hay casos en que corresponde, y bloquear
              una decisión legítima es cómo alguien aprende a esquivar la
              pantalla. */}
          {f.scope === "TODAS" && !f.validUntil && (
            <Card tone="warn" compact style={{ marginTop: 10 }}>
              <strong>TODAS sin fecha de fin.</strong> Esta persona vería todo lo
              de la empresa en ese módulo hasta que alguien se acuerde de
              quitárselo. Si es por un turno o un reemplazo, póngale la fecha.
            </Card>
          )}
        </Card>
      )}

      {persona && historial.length > 0 && (
        <Card style={{ marginTop: 14 }}>
          <div style={titulo}>
            <strong>Historial</strong>
            <Chip tone="info">{historial.length}</Chip>
          </div>
          <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
            Un acceso que se concedió y se quitó sin rastro es un acceso que,
            ante una pregunta, nadie puede reconstruir.
          </p>
          <div style={{ marginTop: 12 }}>
            <Table head={["Módulo", "Alcance", "Cambió", "Quién", "Motivo"]}>
              {historial.map((h, i) => (
                <tr key={h.id ?? i}>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                    {h.module_code}
                  </td>
                  <td><Chip tone={TONO[h.scope] || "neutral"}>{h.scope}</Chip></td>
                  <td style={{ fontSize: 12 }}>{fmtFecha(h.changed_at)}</td>
                  {/* `changed_by_name`, del JOIN de `historial`: quién lo
                      cambió es la mitad del rastro. Sin eso el historial dice
                      que algo cambió y no quién. */}
                  <td style={{ fontSize: 12.5 }}>{h.changed_by_name || "—"}</td>
                  <td style={{ fontSize: 12.5 }}>{h.reason || "—"}</td>
                </tr>
              ))}
            </Table>
          </div>
        </Card>
      )}

      <Card style={{ marginTop: 14 }}>
        <div style={titulo}>
          <strong>Concesiones vigentes en la empresa</strong>
          <Chip tone="info">{vivos.length}</Chip>
        </div>
        <Fallo error={concedidos.error} que="las concesiones vigentes"
               onRecargar={concedidos.recargar} />
        <div style={{ marginTop: 12 }}>
          {vivos.length === 0
            ? <Empty title="Sin concesiones vigentes"
                     hint="Todo el mundo ve lo que su rol le permite." />
            : <Table head={["Persona", "Módulo", "Alcance", "Hasta", "Motivo"]}>
                {vivos.map((v, i) => (
                  <tr key={v.id ?? i}>
                    {/* `user_name` y `granted_by_name`, del JOIN de `ampliados`. */}
                  <td>{v.user_name}
                    {v.granted_by_name && (
                      <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                        lo concedió {v.granted_by_name}
                      </div>
                    )}
                  </td>
                    <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                      {v.module_code}
                    </td>
                    <td><Chip tone={TONO[v.scope] || "neutral"}>{v.scope}</Chip></td>
                    <td style={{ fontSize: 12 }}>
                      {v.valid_until
                        ? fmtFecha(v.valid_until)
                        : <Chip tone="warn">sin fin</Chip>}
                    </td>
                    <td style={{ fontSize: 12.5 }}>{v.reason || "—"}</td>
                  </tr>
                ))}
              </Table>}
        </div>
      </Card>
    </>
  );
}

export default AlcanceDeDatos;
