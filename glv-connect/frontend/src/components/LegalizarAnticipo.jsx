// GOS-190 · Legalizar el anticipo de flete.
//
// QUÉ CUBRE
//
//   GET  /control-tower/advances                     la lista (nueva)
//   GET  /control-tower/advances/:id/settlements     las legalizaciones (nueva)
//   POST /control-tower/advances/:id/settlements     legalizar (nueva)
//
// POR QUÉ ESTO ERA PLATA Y NO UNA PANTALLA
//
// `ct_advance_settlements` se LEÍA en dos sitios y nadie la escribía:
//
//   · el saldo de cada anticipo sumaba esa tabla, así que TODO anticipo de
//     flete quedaba eternamente pendiente;
//   · el consolidado por transportadora —la cifra con la que se cobra— mostraba
//     el anticipo COMPLETO como no legalizado.
//
// La plata salía al conductor para combustible y peajes, volvía en facturas, y
// no había dónde registrarlo. GLV seguía diciendo que la transportadora debía
// todo.
//
// TRES COSAS QUE LA PANTALLA MUESTRA Y QUE NO SON OBVIAS
//
// 1 · EL SALDO LO CALCULA EL SERVIDOR. La pantalla no suma nada: manda el valor
//     legalizado y muestra el pendiente que responde el servidor. Si sumara
//     acá, habría un tercer sitio diciendo cuánto falta.
//
// 2 · LO QUE PASA DEL ANTICIPO NO ES LEGALIZACIÓN. El servidor rechaza un valor
//     que deje el total por encima de lo entregado, y lo explica: eso es un
//     reembolso al conductor y necesita su propio documento. La pantalla pinta
//     ese rechazo tal cual, porque la explicación es la parte útil.
//
// 3 · EL TIPO DE SOPORTE ES LIBRE. No es una lista cerrada a propósito: un
//     peaje y un tanqueo no siempre traen factura, y cerrar la lista dejaría al
//     conductor sin poder legalizar lo que sí trajo. Se ofrecen los tres
//     corrientes como atajo y el campo acepta cualquiera.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha, fmtMoneda } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// Los tres soportes corrientes de un anticipo de ruta. Son un ATAJO, no una
// lista cerrada: el campo acepta lo que se escriba.
const SOPORTES = ["FACTURA", "RECIBO", "PEAJE"];

function Legalizaciones({ anticipo, onHecho }) {
  const d = useDatos(`/control-tower/advances/${anticipo.id}/settlements`);
  const [ref, setRef] = useState("");
  const [tipo, setTipo] = useState("FACTURA");
  const [valor, setValor] = useState("");
  const [nota, setNota] = useState("");
  const [rechazo, setRechazo] = useState(null);
  const { obrando, correr, Aviso } = useAccion();

  async function legalizar() {
    setRechazo(null);
    await correr(async () => {
      try {
        const r = await apiFetch(
          `/control-tower/advances/${anticipo.id}/settlements`,
          { method: "POST", body: {
              evidence_ref: ref.trim(), evidence_type: tipo.trim(),
              value: Number(valor), note: nota.trim() || undefined } });
        setRef(""); setValor(""); setNota("");
        d.recargar();
        onHecho?.();
        return r;
      } catch (e) {
        // El rechazo del servidor explica QUÉ es lo que sobra. Guardarlo para
        // pintarlo entero es la diferencia entre «no se pudo» y saber qué
        // documento hace falta.
        if (e.body?.detail) setRechazo(e.body);
        throw e;
      }
    }, "Legalización registrada.");
  }

  if (d.error) {
    return <Fallo error={d.error} que="las legalizaciones" onRecargar={d.recargar} />;
  }

  const filas = d.datos?.legalizaciones ?? [];
  const pendiente = d.datos?.pending;

  return (
    <div style={{ display: "grid", gap: 10 }}>
      {d.datos?.moneda_supuesta && (
        <Card tone="warn" compact>{d.datos.moneda_supuesta}</Card>
      )}

      <Card tone={d.datos?.fully_settled ? "ok" : "info"} compact>
        <strong>
          Entregado {fmtMoneda(d.datos?.advance_value)} ·{" "}
          legalizado {fmtMoneda(d.datos?.settled_value)} ·{" "}
          pendiente {fmtMoneda(pendiente)}
        </strong>
        {d.datos?.fully_settled && (
          <div style={{ marginTop: 4, fontSize: 12.5 }}>
            Legalizado por completo: deja de contar como pendiente en el
            consolidado de la transportadora.
          </div>
        )}
      </Card>

      {!d.datos?.fully_settled && (
        <Card compact>
          <strong style={{ fontSize: 13 }}>Registrar una legalización</strong>
          <div style={{ display: "grid", gap: 10, marginTop: 8,
                        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
            <Field label="Referencia del soporte"
              hint="Es lo único que después se puede buscar.">
              <input style={inputEstilo} value={ref} disabled={obrando}
                placeholder="FAC-ESSO-99831"
                onChange={e => setRef(e.target.value)} />
            </Field>
            <Field label="Tipo de soporte"
              hint="Libre: un peaje no siempre trae factura.">
              <input style={inputEstilo} value={tipo} disabled={obrando}
                list="soportes-de-anticipo"
                onChange={e => setTipo(e.target.value)} />
              <datalist id="soportes-de-anticipo">
                {SOPORTES.map(x => <option key={x} value={x} />)}
              </datalist>
            </Field>
            <Field label="Valor legalizado"
              hint={pendiente != null ? `Pendiente: ${fmtMoneda(pendiente)}` : null}>
              <input style={inputEstilo} inputMode="decimal" value={valor}
                disabled={obrando} onChange={e => setValor(e.target.value)} />
            </Field>
            <Field label="Nota (opcional)">
              <input style={inputEstilo} value={nota} disabled={obrando}
                onChange={e => setNota(e.target.value)} />
            </Field>
          </div>
          <div style={{ marginTop: 10 }}>
            <Btn variant="primary" onClick={legalizar}
              disabled={obrando || !ref.trim() || !valor}>
              {obrando ? "Registrando…" : "Legalizar"}
            </Btn>
          </div>
          <Aviso />

          {rechazo && (
            <Card tone="danger" compact style={{ marginTop: 10 }}>
              <strong>{rechazo.detail}</strong>
            </Card>
          )}
        </Card>
      )}

      {filas.length === 0 ? (
        <Empty title="Sin legalizaciones todavía"
          hint="El anticipo cuenta completo como pendiente en el consolidado." />
      ) : (
        <Table head={["Soporte", "Tipo", "Valor", "Cuándo", "Quién", "Nota"]}>
          {filas.map(f => (
            <tr key={f.id}>
              <td><Chip mono>{f.evidence_ref}</Chip></td>
              <td>{f.evidence_type}</td>
              <td>{fmtMoneda(f.value)}</td>
              <td>{fmtFecha(f.settled_at)}</td>
              <td>{f.approved_by_name ?? "—"}</td>
              <td style={{ fontSize: 12 }}>{f.note ?? "—"}</td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

export default function LegalizarAnticipo({ anticipos = [], onCambio }) {
  const [abierto, setAbierto] = useState(null);
  // GOS-294 · Aprobar y desembolsar se hacen desde esta misma lista, así que el
  // enganche de acciones vive acá y no solo en el panel de legalizaciones.
  const { obrando, correr, Aviso } = useAccion({ onHecho: onCambio });

  if (anticipos.length === 0) {
    return <Empty title="Sin anticipos de flete"
      hint="Cuando se entregue un anticipo, acá se legaliza contra sus soportes." />;
  }

  return (
    <div>
      {/* ─── GOS-294 · EL ESTADO Y LOS DOS PASOS QUE FALTABAN ──────────────
          Medido: no había UN SOLO `UPDATE ct_advances` en el código. El
          anticipo nacía SOLICITADO y se quedaba ahí, y como `disbursed_at`
          nunca se escribía, el aviso de 30 y 60 días del consolidado por
          transportadora NO PODÍA dispararse nunca.

          La columna de estado va PRIMERO que el botón: legalizar un anticipo
          que todavía no se desembolsó es legalizar plata que no ha salido. */}
      <Table head={["Anticipo", "Estado", "Transportadora", "Concepto", "Entregado",
                    "Legalizado", "Pendiente", ""]}>
        {anticipos.map(a => (
          <tr key={a.id}>
            <td><Chip mono>{a.advance_code}</Chip></td>
            <td>
              <Chip tone={a.status === "DESEMBOLSADO" ? "ok"
                        : a.status === "APROBADO" ? "warn" : "neutral"}>
                {String(a.status || "—").toLowerCase()}
              </Chip>
              {a.disbursed_at && (
                <div style={{ fontSize: 11, color: "var(--muted)" }}>
                  desde {String(a.disbursed_at).slice(0, 10)}
                </div>
              )}
            </td>
            <td>{a.carrier_name}</td>
            <td style={{ fontSize: 12 }}>{a.concept}</td>
            <td>{fmtMoneda(a.advance_value)}</td>
            <td>{fmtMoneda(a.settled_value)}</td>
            <td>
              {a.fully_settled
                ? <Chip tone="ok">legalizado</Chip>
                : <Chip tone="warn">{fmtMoneda(a.pending)}</Chip>}
            </td>
            <td style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {a.status === "SOLICITADO" && (
                <Btn onClick={() => correr(() => apiFetch(
                  `/control-tower/advances/${a.id}/approve`, { method: "POST", body: {} }),
                  "Anticipo aprobado.")} disabled={obrando}>
                  Aprobar
                </Btn>
              )}
              {a.status === "APROBADO" && (
                <Btn variant="primary" onClick={() => correr(() => apiFetch(
                  `/control-tower/advances/${a.id}/disburse`, { method: "POST", body: {} }),
                  "Desembolso registrado. Desde hoy cuenta la antigüedad.")}
                  disabled={obrando}>
                  Registrar desembolso
                </Btn>
              )}
              <Btn variant={abierto === a.id ? "default" : "primary"}
                disabled={a.status !== "DESEMBOLSADO"}
                title={a.status !== "DESEMBOLSADO"
                  ? "Primero se registra el desembolso: no se legaliza plata que no ha salido"
                  : undefined}
                onClick={() => setAbierto(abierto === a.id ? null : a.id)}>
                {abierto === a.id ? "Cerrar" : "Legalizar"}
              </Btn>
            </td>
          </tr>
        ))}
      </Table>
      <Aviso />

      {abierto && (
        <div style={{ marginTop: 12 }}>
          <Legalizaciones anticipo={anticipos.find(a => a.id === abierto)}
            onHecho={onCambio} />
        </div>
      )}
    </div>
  );
}
