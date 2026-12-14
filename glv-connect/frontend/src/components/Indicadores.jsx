// GOS-209 · Medir un indicador del sistema de gestión.
//
// QUÉ CUBRE
//
//   GET  /management/indicators              el catálogo con su ÚLTIMA medición
//   GET  /management/indicators/:id/values   la historia, para la tendencia
//   POST /management/indicators/:id/record
//
// POR QUÉ EXISTE
//
// `POST /indicators/:id/record` existía sin pantalla, y la pantalla no se podía
// construir: la consulta del catálogo devolvía código, nombre, meta y
// periodicidad, y NINGUNA devolvía los valores. **Doce indicadores sembrados y
// ninguno medible desde el sistema.** Un indicador con su meta y sin un valor
// con el que compararse no indica nada, y no había forma de saber a cuáles les
// falta.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · «SIN MEDIR» NO ES «EN CERO». Un indicador que nunca se midió se pinta
//     distinto de uno que midió cero, y la diferencia es la que hace que
//     alguien lo mida. En la tira de arriba se cuenta cuántos están sin medir,
//     porque es el número que una auditoría de certificación mira primero.
//
// 2 · SI CUMPLE LA META LO DICE EL SERVIDOR. En unos indicadores «mejor» es más
//     alto y en otros más bajo —`direction`—, así que una pantalla que lo
//     decida por su cuenta se equivoca en la mitad de los casos.
//
// 3 · EL NUMERADOR Y EL DENOMINADOR SE GUARDAN APARTE, no solo el resultado:
//     una auditoría pide rehacer el cálculo. El formulario los pide los dos y
//     muestra el porcentaje que va a quedar antes de guardar.
//
// 4 · MEDIR EL MISMO PERÍODO OTRA VEZ LO REEMPLAZA, y se advierte: el servidor
//     resuelve el conflicto por (indicador, período), así que no se duplica —se
//     sobrescribe—. Si el dato anterior estaba mal es lo que se quiere; si no,
//     se pierde.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtNum } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

export default function Indicadores() {
  const d = useDatos("/management/indicators");
  const [abierto, setAbierto] = useState(null);

  if (d.error) {
    return <Fallo error={d.error} que="los indicadores" onRecargar={d.recargar} />;
  }

  const lista = d.datos?.indicators ?? [];
  const sinMedir = lista.filter(i => i.sin_medir).length;
  const incumplen = lista.filter(i => i.cumple === false).length;

  return (
    <Card>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>Indicadores del sistema de gestión</strong>
        <Chip tone={sinMedir ? "warn" : "ok"}>
          {sinMedir} sin medir
        </Chip>
        {incumplen > 0 && <Chip tone="danger">{incumplen} bajo meta</Chip>}
      </div>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Un indicador sin una sola medición <strong>no está en cero: no se
        midió</strong>. Es lo primero que pregunta una auditoría de
        certificación.
      </p>

      {lista.length === 0 ? (
        <Empty title="Sin indicadores en el catálogo" />
      ) : (
        <Table head={["Código", "Indicador", "Meta", "Última", "Período",
                      "Cumple", ""]}>
          {lista.map(i => (
            <tr key={i.id}>
              <td>{i.code}</td>
              <td>{i.name}</td>
              <td>
                {i.target != null
                  ? `${fmtNum(i.target)} ${i.unit || ""}`
                  : <span style={{ color: "var(--muted)" }}>sin meta</span>}
              </td>
              <td>
                {i.sin_medir
                  ? <Chip tone="warn">sin medir</Chip>
                  : fmtNum(i.ultima.result)}
              </td>
              <td>{i.sin_medir ? "—" : i.ultima.period}</td>
              <td>
                {i.cumple == null
                  ? <span style={{ color: "var(--muted)" }}>—</span>
                  : i.cumple
                    ? <Chip tone="ok">sí</Chip>
                    : <Chip tone="danger">no</Chip>}
              </td>
              <td>
                <Btn onClick={() => setAbierto(abierto === i.id ? null : i.id)}>
                  {abierto === i.id ? "Cerrar" : "Medir"}
                </Btn>
              </td>
            </tr>
          ))}
        </Table>
      )}

      {abierto != null && (
        <div style={{ marginTop: 12 }}>
          <Medicion indicatorId={abierto} onHecho={() => d.recargar()} />
        </div>
      )}
    </Card>
  );
}

function Medicion({ indicatorId, onHecho }) {
  const d = useDatos(`/management/indicators/${indicatorId}/values`);
  const [periodo, setPeriodo] = useState("");
  const [num, setNum] = useState("");
  const [den, setDen] = useState("");
  const [nota, setNota] = useState("");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { d.recargar(); onHecho?.(); } });

  if (d.error) {
    return <Fallo error={d.error} que="la historia del indicador"
             onRecargar={d.recargar} />;
  }
  if (d.cargando) return <Card compact><em>Cargando…</em></Card>;

  const ind = d.datos?.indicator ?? {};
  // GOS-346 · `d.datos?.values ?? []` es la MISMA trampa que tumbó el panel de
  // seguridad: si `d.datos` llega como arreglo, `?.values` no es indefinido —es
  // `Array.prototype.values`, el método— y el `??` no lo atrapa, así que
  // `valores` queda siendo una función y todo lo que la recorra se comporta
  // raro. `Array.isArray` es lo único que distingue el dato del método.
  const valores = Array.isArray(d.datos?.values) ? d.datos.values : [];

  // El resultado que va a quedar, calculado igual que en el servidor: con
  // denominador es porcentaje, sin denominador es el numerador tal cual. Se
  // muestra ANTES de guardar para que nadie descubra la fórmula por el
  // resultado.
  const n = Number(num), v = Number(den);
  const resultado = num.trim() === "" || !Number.isFinite(n) ? null
    : den.trim() === "" ? n
    : (!Number.isFinite(v) || v === 0) ? null
    : Number((n / v * 100).toFixed(4));

  const yaMedido = valores.some(x => x.period === periodo.trim());

  async function guardar() {
    await correr(() => apiFetch(
      `/management/indicators/${indicatorId}/record`,
      { method: "POST", body: {
          period: periodo.trim(),
          numerator: Number(num),
          denominator: den.trim() === "" ? null : Number(den),
          note: nota.trim() || null } }),
      "Medición registrada.");
    setNum(""); setDen(""); setNota("");
  }

  return (
    <Card compact>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                    alignItems: "center" }}>
        <strong>{ind.code} · {ind.name}</strong>
        {ind.target != null && (
          <Chip tone="neutral">
            meta {fmtNum(ind.target)} {ind.unit || ""} ·{" "}
            {ind.direction === "MAYOR_MEJOR" ? "más es mejor" : "menos es mejor"}
          </Chip>
        )}
        {ind.periodicity && <Chip>{ind.periodicity}</Chip>}
      </div>

      {ind.formula && (
        <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--muted)" }}>
          Fórmula: {ind.formula}
        </p>
      )}

      <div style={{ marginTop: 12, display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Período *" hint="AAAA-MM o AAAA.">
          <input style={inputEstilo} value={periodo} disabled={obrando}
            placeholder="2026-11"
            onChange={e => setPeriodo(e.target.value)} />
        </Field>
        <Field label="Numerador *" hint="Lo que se contó.">
          <input style={inputEstilo} value={num} disabled={obrando}
            inputMode="decimal" onChange={e => setNum(e.target.value)} />
        </Field>
        <Field label="Denominador"
          hint="Vacío: el numerador ES el resultado, sin porcentaje.">
          <input style={inputEstilo} value={den} disabled={obrando}
            inputMode="decimal" onChange={e => setDen(e.target.value)} />
        </Field>
        <Field label="Nota">
          <input style={inputEstilo} value={nota} disabled={obrando}
            onChange={e => setNota(e.target.value)} />
        </Field>
      </div>

      {resultado != null && (
        <p style={{ margin: "10px 0 0", fontSize: 13 }}>
          Va a quedar en <strong>{fmtNum(resultado)}</strong>
          {den.trim() !== "" ? " %" : ` ${ind.unit || ""}`}
          {ind.target != null && (
            <>
              {" "}· meta {fmtNum(ind.target)} ·{" "}
              {(ind.direction === "MAYOR_MEJOR"
                ? resultado >= ind.target : resultado <= ind.target)
                ? <Chip tone="ok">cumple</Chip>
                : <Chip tone="danger">no cumple</Chip>}
            </>
          )}
        </p>
      )}

      {yaMedido && (
        <Card compact tone="warn" style={{ marginTop: 10 }}>
          El período <strong>{periodo.trim()}</strong> ya está medido. Guardar
          otra vez <strong>reemplaza</strong> ese valor: si el anterior estaba
          mal es lo que se quiere, y si no, se pierde.
        </Card>
      )}

      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={guardar}
          disabled={obrando || !periodo.trim() || num.trim() === ""}>
          {obrando ? "Guardando…" : "Registrar la medición"}
        </Btn>
      </div>
      <Aviso />

      <div style={{ marginTop: 12 }}>
        {valores.length === 0 ? (
          <Empty title="Este indicador nunca se ha medido"
            hint="No está en cero: no tiene una sola medición, y por eso su
                  meta no se puede comparar con nada." />
        ) : (
          <Table head={["Período", "Numerador", "Denominador", "Resultado",
                        "Quién", "Cuándo"]}>
            {valores.map(x => (
              <tr key={x.id}>
                <td>{x.period}</td>
                <td>{fmtNum(x.numerator)}</td>
                <td>{x.denominator == null ? "—" : fmtNum(x.denominator)}</td>
                <td><strong>{fmtNum(x.result)}</strong></td>
                <td>{x.recorded_name ?? "—"}</td>
                <td>{x.recorded_at}</td>
              </tr>
            ))}
          </Table>
        )}
        <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
          Se guardan numerador y denominador, no solo el resultado: una
          auditoría pide poder <strong>rehacer el cálculo</strong>.
        </p>
      </div>
    </Card>
  );
}
