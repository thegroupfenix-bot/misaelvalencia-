// GOS-86 · Proveedores: el ente aparte.
//
// POR QUÉ ESTA PANTALLA EMPIEZA POR EL TIPO
//
// Porque el tipo decide el acceso, y es la decisión del dueño:
//
//   «Los proveedores menores no tendrían acceso: son proveedores menores de un
//    solo día o semana. Los recurrentes podemos darles acceso para que accedan
//    a su información.»
//
// Así que el tipo va primero en el formulario y la pantalla dice, en cada
// ficha, si ese proveedor tiene portal Y POR QUÉ NO cuando no lo tiene. Un
// «sin acceso» sin motivo obliga a preguntar por teléfono.
//
// EL ESTADO DE ACTIVACIÓN NO ES UN SELECTOR LIBRE
//
// Se ofrecen solo las transiciones que el servidor admite, y salen DEL
// SERVIDOR. Si la pantalla llevara su propia copia de la máquina de estados,
// el día que cambie una en el servidor ofrecería un botón que el servidor
// rechaza, y un botón que falla enseña que el sistema falla.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";

const TONO_ESTADO = {
  POSTULADO: "neutral", EN_REVISION: "warn", ACTIVO: "ok",
  SUSPENDIDO: "warn", RECHAZADO: "danger",
};

const ETIQUETA_TIPO = {
  RECURRENTE: "recurrente — con portal",
  MENOR: "menor — de un día o una semana, sin portal",
};

export function Proveedores() {
  const lista = useDatos("/suppliers?limit=200");
  const [abierto, setAbierto] = useState(null);
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { lista.recargar(); if (abierto) ficha.recargar?.(); },
  });
  const ficha = useDatos(abierto ? `/suppliers/${abierto}` : null);

  const proveedores = lista.datos?.suppliers || [];
  const estados = lista.datos?.estados || [];
  const tipos = lista.datos?.tipos || ["RECURRENTE", "MENOR"];

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Card>
        <strong>Proveedores</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
          Un proveedor es un <strong>ente aparte</strong> del cliente: a él se le{" "}
          <strong>paga</strong> y con él se <strong>cruzan cuentas</strong>. El{" "}
          <strong>tipo</strong> decide si tiene portal, y la{" "}
          <strong>activación</strong> decide si puede facturarnos.
        </p>
      </Card>

      <Aviso />

      {/* ─── Registrar ─────────────────────────────────────────────────── */}
      <Card>
        <strong style={{ fontSize: 14 }}>Registrar proveedor</strong>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const d = Object.fromEntries(new FormData(e.currentTarget));
            correr("/suppliers", { method: "POST", body: JSON.stringify(d) },
              "Proveedor registrado. Queda POSTULADO: la revisión va antes del acceso.");
            e.currentTarget.reset();
          }}
          style={{ display: "grid", gap: 10, marginTop: 10 }}
        >
          {/* El tipo PRIMERO: es lo que decide el acceso. */}
          <Field label="Tipo de proveedor">
            <select name="supplier_kind" defaultValue="MENOR" style={inputEstilo}>
              {tipos.map((t) => (
                <option key={t} value={t}>{ETIQUETA_TIPO[t] || t}</option>
              ))}
            </select>
          </Field>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <Field label="Razón social">
              <input required name="legal_name" style={inputEstilo} />
            </Field>
            <Field label="Nombre comercial">
              <input name="trade_name" style={inputEstilo} />
            </Field>
            <Field label="NIT o identificación fiscal">
              <input name="tax_id" placeholder="900123456-1" style={inputEstilo} />
            </Field>
            <Field label="País">
              <input name="country" defaultValue="CO" style={inputEstilo} />
            </Field>
            <Field label="Correo (al que llega el enlace del portal)">
              <input name="email" type="email" style={inputEstilo} />
            </Field>
            <Field label="Teléfono">
              <input name="phone" style={inputEstilo} />
            </Field>
          </div>
          <Field label="Códigos CIIU, separados por coma">
            <input name="ciiu_codes" placeholder="4923, 5229" style={inputEstilo} />
          </Field>
          <Btn disabled={obrando}>Registrar</Btn>
        </form>
      </Card>

      {/* ─── El listado ────────────────────────────────────────────────── */}
      <Card>
        <strong style={{ fontSize: 14 }}>
          Registrados ({proveedores.length})
        </strong>
        {!proveedores.length && <Empty>Todavía no hay proveedores registrados.</Empty>}
        <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
          {proveedores.map((p) => (
            <div
              key={p.id}
              style={{
                display: "grid", gap: 6, padding: 10, borderRadius: 8,
                border: "1px solid var(--color-border-tertiary)",
                background: abierto === p.id ? "var(--color-bg-secondary)" : "transparent",
              }}
            >
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <code style={{ fontSize: 12 }}>{p.supplier_code}</code>
                <strong style={{ fontSize: 14 }}>{p.legal_name}</strong>
                <Chip tono={TONO_ESTADO[p.activation] || "neutral"}>{p.activation}</Chip>
                <Chip tono={p.supplier_kind === "RECURRENTE" ? "info" : "neutral"}>
                  {p.supplier_kind}
                </Chip>
                <span style={{ marginLeft: "auto" }}>
                  <Btn
                    chico
                    onClick={() => setAbierto(abierto === p.id ? null : p.id)}
                  >
                    {abierto === p.id ? "Cerrar" : "Expediente"}
                  </Btn>
                </span>
              </div>
              {p.tax_id && (
                <span style={{ fontSize: 12, opacity: .7 }}>NIT {p.tax_id}</span>
              )}

              {abierto === p.id && ficha.datos?.proveedor && (
                <Expediente
                  datos={ficha.datos}
                  estados={estados}
                  obrando={obrando}
                  correr={correr}
                />
              )}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

// ─── El expediente ──────────────────────────────────────────────────────────
function Expediente({ datos, estados, obrando, correr }) {
  const p = datos.proveedor;
  const acceso = datos.acceso_portal || {};
  const [hasta, setHasta] = useState("");
  const [nota, setNota] = useState("");

  // Rechazar y suspender exigen motivo, y la pantalla lo pide en vez de dejar
  // que el servidor lo rechace: el motivo queda en el expediente y es lo que
  // se le explica al proveedor.
  const pideMotivo = hasta === "RECHAZADO" || hasta === "SUSPENDIDO";

  return (
    <div style={{ display: "grid", gap: 10, marginTop: 8,
                  paddingTop: 10, borderTop: "1px dashed var(--color-border-tertiary)" }}>

      {/* El acceso al portal, CON su motivo cuando no lo tiene. */}
      <div style={{ fontSize: 13 }}>
        <strong>Portal: </strong>
        {acceso.ok
          ? <Chip tono="ok">habilitado o habilitable</Chip>
          : <>
              <Chip tono="neutral">sin acceso</Chip>
              <span style={{ marginLeft: 8, opacity: .8 }}>{acceso.detail}</span>
            </>}
      </div>

      {/* Mover la activación: las opciones salen del servidor. */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="Cambiar activación">
          <select value={hasta} onChange={(e) => setHasta(e.target.value)} style={inputEstilo}>
            <option value="">—</option>
            {estados.filter((e) => e !== p.activation).map((e) => (
              <option key={e} value={e}>{e}</option>
            ))}
          </select>
        </Field>
        {pideMotivo && (
          <Field label="Motivo (obligatorio)">
            <input value={nota} onChange={(e) => setNota(e.target.value)}
                   style={inputEstilo} placeholder="póliza vencida" />
          </Field>
        )}
        <Btn
          chico
          disabled={obrando || !hasta || (pideMotivo && !nota.trim())}
          onClick={() =>
            correr(`/suppliers/${p.id}/activacion`,
              { method: "PATCH", body: JSON.stringify({ activation: hasta, nota }) },
              `Proveedor ${hasta}.`)
          }
        >
          Aplicar
        </Btn>

        {acceso.ok && (
          <Btn
            chico
            disabled={obrando}
            onClick={() =>
              correr(`/suppliers/${p.id}/portal`, { method: "POST" },
                "Portal habilitado. El usuario es su código y define su propia " +
                "contraseña con un enlace de un solo uso.")
            }
          >
            Habilitar portal
          </Btn>
        )}
      </div>

      {/* Los documentos, con su vigencia: una póliza vencida no es soporte. */}
      <div style={{ fontSize: 13 }}>
        <strong>Documentos ({datos.documentos?.length || 0})</strong>
        {!datos.documentos?.length && (
          <Empty>Sin documentos cargados.</Empty>
        )}
        {datos.documentos?.map((d) => (
          <div key={d.id} style={{ display: "flex", gap: 8, fontSize: 12, opacity: .85 }}>
            <span>{d.document_type}</span>
            <span>{d.file_name}</span>
            {d.valid_until && <span>vigente hasta {d.valid_until}</span>}
          </div>
        ))}
      </div>

      {/* La historia del expediente: es lo que sostiene un cruce de cuentas. */}
      <div style={{ fontSize: 13 }}>
        <strong>Historia</strong>
        {datos.eventos?.slice(0, 12).map((e, i) => (
          <div key={i} style={{ display: "flex", gap: 8, fontSize: 12, opacity: .8 }}>
            <code>{String(e.occurred_at).slice(0, 16)}</code>
            <span>{e.event_kind}</span>
            {e.detail && <span>— {e.detail}</span>}
            {e.visible_to_supplier ? <Chip tono="info">lo ve el proveedor</Chip> : null}
          </div>
        ))}
      </div>
    </div>
  );
}
