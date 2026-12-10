// GOS-179 · Las condiciones comerciales por tipo de operación.
//
// QUÉ CUBRE
//
//   POST  /operation-terms       crear un tipo de operación con sus condiciones
//   PATCH /operation-terms/:id   cambiarlas
//
// Es el espacio que el dueño pidió por escrito: «dejar un espacio para agregar
// operaciones y agregar condiciones de ésta; cada operación es única, por lo que
// debemos agregarla al sistema desde un usuario autorizado; así se fijan
// porcentajes, anticipos, forma de pago, adicional tiempos de pago, en qué
// momento». El servidor ya lo tenía. No había dónde usarlo.
//
// LO QUE ESTA PANTALLA TIENE QUE DECIR Y UN FORMULARIO NORMAL NO DIRÍA
//
// 1 · EL MARGEN MÍNIMO ES EL QUE BLOQUEA. No es un número informativo: decide
//     qué cotizaciones se autorizan solas en toda la empresa. Bajarlo dos
//     puntos cambia el comportamiento del sistema para todos los agentes, hoy,
//     sin que nadie más lo apruebe. La pantalla lo dice antes de guardar, no
//     después.
//
// 2 · EL CÓDIGO NO SE PUEDE CAMBIAR. Lo referencian las cotizaciones y el
//     historial. El servidor lo rechaza con `CODIGO_INMUTABLE`, así que la
//     pantalla lo bloquea al editar y explica por qué —para eso está el
//     nombre— en lugar de ofrecer un campo que va a ser rechazado.
//
// 3 · EL MOTIVO DEL CAMBIO. El historial guarda campo, valor anterior, valor
//     nuevo y motivo. Lo que hay que poder responder después es «quién bajó el
//     margen mínimo y por qué», y sin motivo el historial responde la mitad.
//     Al CREAR no se pide: no hay nada que explicar todavía.
//
// 4 · EL PLAZO DE PAGO LO EVALÚA EL SERVIDOR. Su respuesta C4 fue «90 días
//     máximo normal, pero hay casos de 120 días», y esos dos números viven en
//     `services/plazosAcordados.js`. La pantalla NO los compara: muestra el
//     aviso que el servidor devuelve. Si los comparara acá, serían la tercera
//     copia de una respuesta del dueño, y la copia que se desfasa no avisa.
//
// 5 · LOS RANGOS INVERTIDOS. El servidor rechaza un objetivo que arranca por
//     debajo del mínimo, porque cotizar dentro del objetivo quedaría bloqueado.
//     Es la clase de dato que pasa desapercibido: los dos números son válidos
//     por separado. La pantalla muestra el rechazo tal como viene, que ya
//     explica el porqué con los dos números.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha, fmtNum } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// Los porcentajes, en el orden en que se piensan: primero lo que bloquea,
// después la banda de negociación, después el anticipo.
const PORCENTAJES = [
  { k: "margin_min_pct", t: "Margen mínimo %",
    h: "El que BLOQUEA una cotización. No es informativo." },
  { k: "margin_target_min_pct", t: "Objetivo desde %",
    h: "No puede arrancar por debajo del mínimo." },
  { k: "margin_target_max_pct", t: "Objetivo hasta %" },
  { k: "advance_pct", t: "Anticipo %" },
  { k: "advance_pct_with_bl", t: "Anticipo con BL %",
    h: "Vacío significa que se usa el anticipo normal." },
  { k: "reserve_pct_with_bl", t: "Reserva retenida con BL %" },
  { k: "reserve_min_pct", t: "Reserva desde %" },
  { k: "reserve_max_pct", t: "Reserva hasta %" },
];

const VACIO = {
  code: "", name: "", description: "",
  payment_method: "", payment_trigger: "", payment_term_days: "",
  settlement_currency: "USD",
};

// Un porcentaje vacío se manda como ausente, NO como cero: cero por ciento de
// anticipo es una condición comercial —no se pide anticipo— y «no configurado»
// es otra cosa. Mandar cero por vacío fijaría una política que nadie decidió.
function numeroOAusente(v) {
  if (v === "" || v === null || v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function cuerpoDe(campos) {
  const body = {};
  for (const [k, v] of Object.entries(campos)) {
    if (PORCENTAJES.some(p => p.k === k)) {
      const n = numeroOAusente(v);
      if (n !== undefined) body[k] = n;
      continue;
    }
    if (k === "payment_term_days") {
      const n = numeroOAusente(v);
      if (n !== undefined) body[k] = n;
      continue;
    }
    if (v !== "" && v !== null && v !== undefined) body[k] = v;
  }
  return body;
}

function Formulario({ editando, onHecho, onCancelar }) {
  const [campos, setCampos] = useState(() =>
    editando ? { ...VACIO, ...editando } : { ...VACIO });
  const [motivo, setMotivo] = useState("");
  const { obrando, correr, Aviso } = useAccion({ onHecho });

  const set = (k, v) => setCampos(c => ({ ...c, [k]: v }));
  const esNuevo = !editando;

  async function guardar() {
    await correr(async () => {
      const body = cuerpoDe(campos);
      if (esNuevo) {
        return await apiFetch("/operation-terms", { method: "POST", body });
      }
      // Al editar NO viaja el código: el servidor lo rechaza y además no
      // tendría sentido mandarlo igual al que ya está.
      delete body.code;
      return await apiFetch(`/operation-terms/${editando.id}`,
        { method: "PATCH", body: { ...body, reason: motivo } });
    }, esNuevo ? "Tipo de operación creado." : "Condiciones cambiadas.");
  }

  // El motivo es obligatorio al CAMBIAR, no al crear: al crear no hay nada que
  // explicar, y exigirlo sería un trámite. Al cambiar sí: el historial tiene
  // que poder responder por qué bajó un margen.
  const falta = esNuevo
    ? (!campos.code || !campos.name || campos.margin_min_pct === "")
    : motivo.trim().length < 5;

  return (
    <Card>
      <strong>{esNuevo ? "Nuevo tipo de operación" : `Cambiar ${editando.name}`}</strong>

      {esNuevo ? (
        <div style={{ display: "grid", gap: 10, marginTop: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
          <Field label="Código"
            hint="Mayúsculas, sin espacios ni acentos: VENTA_PRODUCTO. No se podrá cambiar.">
            <input style={inputEstilo} value={campos.code}
              onChange={e => set("code", e.target.value.toUpperCase())} />
          </Field>
          <Field label="Nombre">
            <input style={inputEstilo} value={campos.name}
              onChange={e => set("name", e.target.value)} />
          </Field>
        </div>
      ) : (
        <Card tone="info" compact style={{ marginTop: 10 }}>
          El código <Chip mono>{editando.code}</Chip> no se puede cambiar: lo
          referencian las cotizaciones y el historial. Para que se lea distinto
          en pantalla, cambie el nombre.
          <div style={{ marginTop: 8 }}>
            <Field label="Nombre">
              <input style={inputEstilo} value={campos.name}
                onChange={e => set("name", e.target.value)} />
            </Field>
          </div>
        </Card>
      )}

      <div style={{ marginTop: 12 }}>
        <strong style={{ fontSize: 13 }}>Márgenes, anticipo y reserva</strong>
        <Card tone="warn" compact style={{ marginTop: 6 }}>
          <strong>El margen mínimo es el que bloquea.</strong> Decide qué
          cotizaciones se autorizan solas en toda la empresa: bajarlo cambia el
          comportamiento del sistema para todos los agentes, desde que se
          guarda.
        </Card>
        <div style={{ display: "grid", gap: 10, marginTop: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
          {PORCENTAJES.map(p => (
            <Field key={p.k} label={p.t} hint={p.h}>
              <input style={inputEstilo} inputMode="decimal"
                value={campos[p.k] ?? ""}
                onChange={e => set(p.k, e.target.value)} />
            </Field>
          ))}
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <strong style={{ fontSize: 13 }}>Pago</strong>
        <div style={{ display: "grid", gap: 10, marginTop: 8,
                      gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
          <Field label="Forma de pago">
            <input style={inputEstilo} value={campos.payment_method ?? ""}
              onChange={e => set("payment_method", e.target.value)} />
          </Field>
          <Field label="Plazo en días"
            hint="El servidor avisa si sale de lo acordado. No bloquea.">
            <input style={inputEstilo} inputMode="numeric"
              value={campos.payment_term_days ?? ""}
              onChange={e => set("payment_term_days", e.target.value)} />
          </Field>
          <Field label="Momento que lo dispara"
            hint="Contra documentos, contra descargue, contra entrega. Un plazo sin esto no se puede liquidar.">
            <input style={inputEstilo} value={campos.payment_trigger ?? ""}
              onChange={e => set("payment_trigger", e.target.value)} />
          </Field>
          <Field label="Moneda de liquidación">
            <input style={inputEstilo} value={campos.settlement_currency ?? ""}
              onChange={e => set("settlement_currency", e.target.value.toUpperCase())} />
          </Field>
        </div>
      </div>

      {!esNuevo && (
        <div style={{ marginTop: 12, maxWidth: 420 }}>
          <Field label="Motivo del cambio"
            hint="Queda en el historial. Es lo que responde «quién bajó el margen y por qué».">
            <input style={inputEstilo} value={motivo}
              onChange={e => setMotivo(e.target.value)} />
          </Field>
        </div>
      )}

      <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
        <Btn variant="primary" onClick={guardar} disabled={obrando || falta}>
          {obrando ? "Guardando…" : esNuevo ? "Crear" : "Guardar cambios"}
        </Btn>
        <Btn variant="ghost" onClick={onCancelar} disabled={obrando}>Cancelar</Btn>
      </div>
      {falta && (
        <p style={{ margin: "6px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
          {esNuevo
            ? "Faltan el código, el nombre y el margen mínimo, que es el obligatorio porque es el que bloquea."
            : "Escriba el motivo del cambio: sin él el historial responde la mitad."}
        </p>
      )}
      <Aviso />
    </Card>
  );
}

function Historial({ code }) {
  const h = useDatos(`/operation-terms/${encodeURIComponent(code)}`);
  const filas = h.datos?.history ?? [];

  if (h.error) return <Fallo error={h.error} que="el historial" onRecargar={h.recargar} />;
  if (!h.cargando && filas.length === 0) {
    return <Empty title="Sin cambios registrados"
      hint="Las condiciones están como se crearon." />;
  }

  return (
    <Table head={["Cuándo", "Campo", "Antes", "Después", "Quién", "Motivo"]}>
      {filas.map(f => (
        <tr key={f.id}>
          <td>{fmtFecha(f.changed_at)}</td>
          <td><Chip mono>{f.field}</Chip></td>
          <td>{f.old_value ?? "—"}</td>
          <td>{f.new_value ?? "—"}</td>
          <td>{f.changed_by_name ?? "—"}</td>
          <td>{f.reason ?? <span style={{ opacity: .6 }}>sin motivo</span>}</td>
        </tr>
      ))}
    </Table>
  );
}

export default function CondicionesComerciales() {
  const lista = useDatos("/operation-terms?all=1");
  const [form, setForm] = useState(null);       // null | "nuevo" | la fila
  const [abierto, setAbierto] = useState(null); // el code con historial abierto

  if (lista.error) {
    return <Fallo error={lista.error} que="las condiciones comerciales"
      onRecargar={lista.recargar} />;
  }

  const terms = lista.datos?.terms ?? [];

  function hecho() {
    setForm(null);
    lista.recargar();
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div>
            <strong>Condiciones comerciales por tipo de operación</strong>
            <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
              Cada operación es única: acá se fijan el margen que bloquea, el
              anticipo, la forma de pago y en qué momento se paga.
            </p>
          </div>
          <Btn variant="primary" onClick={() => setForm("nuevo")}>
            Nuevo tipo
          </Btn>
        </div>

        <div style={{ marginTop: 12 }}>
          {terms.length === 0 && !lista.cargando ? (
            <Empty title="Sin tipos de operación"
              hint="Sin condiciones, una cotización no tiene margen mínimo contra el que compararse." />
          ) : (
            <Table head={["Código", "Nombre", "Mínimo", "Objetivo",
                          "Anticipo", "Plazo", "Estado", ""]}>
              {terms.map(t => (
                <tr key={t.id}>
                  <td><Chip mono>{t.code}</Chip></td>
                  <td>{t.name}</td>
                  <td><strong>{fmtNum(t.margin_min_pct)} %</strong></td>
                  <td>
                    {t.margin_target_min_pct == null && t.margin_target_max_pct == null
                      ? "—"
                      : `${fmtNum(t.margin_target_min_pct)} – ${fmtNum(t.margin_target_max_pct)} %`}
                  </td>
                  <td>
                    {t.advance_pct == null ? "—" : `${fmtNum(t.advance_pct)} %`}
                    {t.advance_pct_with_bl != null && (
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>
                        con BL {fmtNum(t.advance_pct_with_bl)} %
                      </div>
                    )}
                  </td>
                  <td>
                    {t.payment_term_days == null ? "—" : `${t.payment_term_days} d`}
                    {t.payment_trigger && (
                      <div style={{ fontSize: 11, color: "var(--muted)" }}>
                        {t.payment_trigger}
                      </div>
                    )}
                  </td>
                  <td>
                    {t.active
                      ? <Chip tone="ok">activo</Chip>
                      : <Chip tone="warn">inactivo</Chip>}
                  </td>
                  <td>
                    <div style={{ display: "flex", gap: 6 }}>
                      <Btn onClick={() => setForm(t)}>Cambiar</Btn>
                      <Btn variant="ghost"
                        onClick={() => setAbierto(abierto === t.code ? null : t.code)}>
                        {abierto === t.code ? "Cerrar" : "Historial"}
                      </Btn>
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </div>

        {abierto && (
          <div style={{ marginTop: 12 }}>
            <strong style={{ fontSize: 13 }}>Historial de {abierto}</strong>
            <div style={{ marginTop: 8 }}>
              <Historial code={abierto} />
            </div>
          </div>
        )}
      </Card>

      {form && (
        <Formulario
          editando={form === "nuevo" ? null : form}
          onHecho={hecho}
          onCancelar={() => setForm(null)} />
      )}
    </div>
  );
}
