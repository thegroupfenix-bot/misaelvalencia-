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
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
// ─── GOS-215 · SEIS ACCIONES DE ESTA PANTALLA NO FUNCIONABAN ────────────────
//
// `correr` recibe UNA FUNCIÓN —su firma es `correr(fn, exito)` y hace
// `await fn()`— y este archivo le pasaba una RUTA como primer argumento. Eso
// llama a una cadena como si fuera función, lanza «fn is not a function», lo
// atrapa el try/catch de `correr` y la pantalla muestra ese mensaje en rojo.
//
// O sea: registrar un proveedor, mover su activación, habilitarle el portal,
// cambiar el estado de una factura, registrar un pago y registrar una
// constancia tributaria NO FUNCIONABAN. Seis acciones, todo el módulo de
// cuentas por pagar.
//
// Y había un segundo error en las mismas líneas: el cuerpo iba serializado a
// mano, y `apiFetch` ya serializa. Incluso con la forma correcta, el servidor
// habría recibido una CADENA donde espera un objeto.
//
// NINGUNA detectora lo vio: las que tengo comprueban nombres de campo y rutas
// —que acá estaban bien— y no la FORMA DE LA LLAMADA. Lo encontré leyendo
// `useAccion` para escribir otra cosa.
import { apiFetch } from "../api.js";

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
      {/* GOS-111 · Un fallo de carga se DICE. Antes se mostraba como
          «no hay nada», y eso hace que alguien registre otra vez lo que
          ya había registrado. */}
      <Fallo error={lista.error} que="los proveedores"
             onRecargar={() => { lista.recargar(); }} />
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
            correr(() => apiFetch("/suppliers", { method: "POST", body: d }),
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
            correr(() => apiFetch(`/suppliers/${p.id}/activacion`,
              { method: "PATCH", body: { activation: hasta, nota } }),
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
              correr(() => apiFetch(`/suppliers/${p.id}/portal`,
                { method: "POST" }),
                "Portal habilitado. El usuario es su código y define su propia " +
                "contraseña con un enlace de un solo uso.")
            }
          >
            Habilitar portal
          </Btn>
        )}
      </div>

      {/* ─── GOS-215 · LOS DOCUMENTOS, QUE NADIE PODÍA CARGAR ────────────────
          Este apartado existía y la lista salía SIEMPRE VACÍA: `supplier_documents`
          tenía tabla con tipo, archivo, vigencia, estado y motivo de anulación, y
          nada la escribía. Mostrar un apartado que nada puede llenar es la misma
          señal del campo muerto de GOS-211.

          EL TIPO VA LIBRE, no en una lista cerrada: qué documentos exige la
          activación sigue preguntado desde que la tabla se creó —el dueño nombró
          la factura y el resto no lo doy por supuesto—, así que los corrientes
          se ofrecen como SUGERENCIA.

          Y un documento vencido AVISA, no bloquea: que una póliza vencida del
          proveedor impida pagarle es decisión del dueño, pregunta 24. */}
      <DocumentosDelProveedor proveedorId={p.id} datos={datos}
                              obrando={obrando} correr={correr} />

      {/* ─── GOS-88 · Las facturas, con su camino y su orden ───────────── */}
      <Facturas proveedorId={p.id} obrando={obrando} correr={correr} />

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

// ─── GOS-88 · Las facturas del proveedor ────────────────────────────────────
//
// POR QUÉ ESTA PANTALLA MUESTRA LA ORDEN Y SU VIGENCIA EN CADA FILA
//
// Porque son las dos cosas que deciden si la factura se puede pagar, y son las
// dos que el dueño nombró:
//
//   «Toda factura debe tener una orden de compra o servicio emitida. Sin esta
//    no se hacen pagos.»
//
//   «Cuenta de cobro con orden de servicio vencida debe solicitar orden
//    actualizada, así evitamos que nos envíen facturas dobles por el mismo
//    servicio.»
//
// Y muestra el CAMINO —revisión de contabilidad o caja menor— porque es lo que
// le dice a quien mira qué tiene que hacer con ella. El camino lo decidió el
// servidor contra el techo de caja menor, y la pantalla no lo recalcula: un
// número calculado dos veces es un número que algún día va a diferir.
function Facturas({ proveedorId, obrando, correr }) {
  const lista = useDatos(`/suppliers/${proveedorId}/invoices`);
  const facturas = lista.datos?.invoices || [];
  const [abierta, setAbierta] = useState(null);
  const [nota, setNota] = useState("");
  const [soporte, setSoporte] = useState("");
  // GOS-152 · La constancia del evento tributario. Tres campos porque los tres
  // son lo que el servidor exige: qué evento, con qué referencia de la
  // plataforma externa y de qué fecha.
  const [evTipo, setEvTipo] = useState("");
  const [evRef, setEvRef] = useState("");
  const [evFecha, setEvFecha] = useState("");

  const hoy = new Date().toISOString().slice(0, 10);

  return (
    <div style={{ fontSize: 13 }}>
      <strong>Facturas ({facturas.length})</strong>
      {!facturas.length && <Empty>Sin facturas recibidas.</Empty>}

      <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
        {facturas.map((f) => {
          // La orden VENCIDA se marca en la fila: es lo que impide pagar, y
          // verlo acá evita que alguien lo descubra al intentar aprobar.
          const vencida = f.order_valid_until && f.order_valid_until < hoy;
          return (
            <div key={f.id} style={{ display: "grid", gap: 4, padding: 8,
                  borderRadius: 6, border: "1px solid var(--color-border-tertiary)" }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <code>{f.supplier_number}</code>
                <span>{f.issue_date}</span>
                <Chip tono={f.route === "CAJA_MENOR" ? "neutral" : "info"}>
                  {f.route === "CAJA_MENOR" ? "caja menor" : "revisión contabilidad"}
                </Chip>
                <Chip tono={f.state === "PAGADA" ? "ok"
                          : f.state === "RECHAZADA" ? "danger"
                          : f.state === "APROBADA" ? "info" : "warn"}>
                  {f.state}
                </Chip>
                <span style={{ marginLeft: "auto" }}>
                  <Btn chico onClick={() => setAbierta(abierta === f.id ? null : f.id)}>
                    {abierta === f.id ? "Cerrar" : "Estado"}
                  </Btn>
                </span>
              </div>

              <div style={{ fontSize: 12, opacity: .8, display: "flex", gap: 8, flexWrap: "wrap" }}>
                <span>
                  orden de {f.order_kind === "COMPRA" ? "compra" : "servicio"} #{f.order_id}
                </span>
                {f.order_valid_until && (
                  <span style={{ color: vencida ? "var(--color-danger)" : undefined }}>
                    vigente hasta {f.order_valid_until}
                    {vencida && " — VENCIDA: pida orden actualizada"}
                  </span>
                )}
              </div>

              {abierta === f.id && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end",
                              paddingTop: 6, borderTop: "1px dashed var(--color-border-tertiary)" }}>
                  {/* Rechazar exige motivo: es lo que se le explica al
                      proveedor, y la pantalla lo pide en vez de dejar que el
                      servidor lo rechace. */}
                  <Field label="Motivo (si rechaza)">
                    <input value={nota} onChange={(e) => setNota(e.target.value)}
                           style={inputEstilo} placeholder="sin cumplido" />
                  </Field>
                  {/* PAGADA no se ofrece acá: pagar exige el soporte y
                      dispara los avisos, así que tiene su propio botón. Ofrecer
                      los dos caminos al mismo estado es cómo uno de los dos se
                      queda sin las comprobaciones del otro. */}
                  {(lista.datos?.estados || [])
                    .filter(e => e !== f.state && e !== "PAGADA").map((e) => (
                    <Btn
                      key={e}
                      chico
                      disabled={obrando || (e === "RECHAZADA" && !nota.trim())}
                      onClick={() =>
                        correr(() => apiFetch(`/suppliers/invoices/${f.id}/estado`,
                          { method: "PATCH", body: { state: e, nota } }),
                          `Factura ${e}.`)
                      }
                    >
                      {e}
                    </Btn>
                  ))}

                  {/* El pago, con su soporte. Solo desde APROBADA. */}
                  {f.state === "APROBADA" && (
                    <>
                      <Field label="Soporte del pago (obligatorio)">
                        <input value={soporte} onChange={(e) => setSoporte(e.target.value)}
                               style={inputEstilo} placeholder="TRANSF-9001" />
                      </Field>
                      <Btn
                        chico
                        disabled={obrando || !soporte.trim()}
                        onClick={() =>
                          correr(() => apiFetch(`/suppliers/invoices/${f.id}/pago`,
                            { method: "POST", body: { soporte } }),
                            "Pago registrado. Se notificó al jefe del área y al proveedor.")
                        }
                      >
                        Registrar pago
                      </Btn>
                    </>
                  )}
                </div>
              )}

              {/* ─── GOS-152 · LA CONSTANCIA DEL EVENTO TRIBUTARIO ───────────
                  El registro que el dueño pidió en su C6 nació en GOS-151 con
                  sus dos endpoints y SIN PANTALLA. Por mi propio criterio de
                  GOS-144, una capacidad que solo se alcanza con `curl` es una
                  capacidad que nadie usa: el personal de contabilidad no va a
                  registrar constancias desde una terminal, así que la función
                  habría quedado muerta el día uno.

                  El tipo de evento es un campo LIBRE y no un desplegable: el
                  catálogo oficial no lo define GOS, y una lista mía parecería
                  oficial. El marcador de posición es un ejemplo, no una
                  opción. */}
              {abierta === f.id && (
                <div style={{ paddingTop: 8, marginTop: 6,
                              borderTop: "1px dashed var(--color-border-tertiary)" }}>
                  <strong style={{ fontSize: 12 }}>
                    Constancia de evento tributario (plataforma externa)
                  </strong>
                  {/* Cuántas tiene, y el aviso cuando no tiene ninguna. «Sin
                      constancias» y «no sé» se ven igual si la pantalla no lo
                      dice, y es el defecto que este proyecto ya pagó diez
                      veces con las pantallas en blanco. */}
                  {" "}
                  {f.constancias_tributarias > 0
                    ? <Chip tone="ok">{f.constancias_tributarias} registrada(s)</Chip>
                    : <Chip tone="warn">sin constancias</Chip>}
                  <div style={{ fontSize: 12, opacity: .7, margin: "4px 0 8px", maxWidth: "70ch" }}>
                    GOS no hace el trámite: guarda la constancia de que alguien
                    lo hizo afuera, que es lo que sostiene la deducción si la
                    revisan. La referencia de la plataforma es obligatoria.
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
                    <Field label="Evento registrado">
                      <input value={evTipo} onChange={(e) => setEvTipo(e.target.value)}
                             style={inputEstilo} placeholder="p. ej. acuse de recibo" />
                    </Field>
                    <Field label="Referencia de la plataforma (obligatoria)">
                      <input value={evRef} onChange={(e) => setEvRef(e.target.value)}
                             style={inputEstilo} placeholder="ACUSE-2026-55012" />
                    </Field>
                    <Field label="Fecha del trámite">
                      <input type="date" value={evFecha} max={hoy}
                             onChange={(e) => setEvFecha(e.target.value)}
                             style={inputEstilo} />
                    </Field>
                    <Btn
                      chico
                      disabled={obrando || !evTipo.trim() || !evRef.trim()}
                      onClick={() =>
                        correr(() => apiFetch(
                          `/suppliers/invoices/${f.id}/eventos-tributarios`,
                          { method: "POST", body: {
                              event_type: evTipo, external_ref: evRef,
                              event_date: evFecha || null } }),
                          "Constancia registrada.")
                      }
                    >
                      Registrar constancia
                    </Btn>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── GOS-215 · Los documentos del proveedor ─────────────────────────────────
//
// El apartado existía y la lista salía SIEMPRE VACÍA: `supplier_documents`
// tenía tabla con tipo, archivo, vigencia, estado y motivo de anulación, y nada
// la escribía. Mostrar un apartado que nada puede llenar es la señal del campo
// muerto de GOS-211.
//
// EL TIPO VA LIBRE. Qué documentos exige la activación sigue preguntado desde
// que la tabla se creó —el dueño nombró la factura y el resto no lo doy por
// supuesto—, así que los corrientes se ofrecen como SUGERENCIA en un
// desplegable abierto, no como lista cerrada.
//
// Y UN DOCUMENTO VENCIDO AVISA, NO BLOQUEA: que una póliza vencida del
// proveedor impida pagarle es decisión del dueño (pregunta 24). Acá se ve en
// rojo, que es lo que alguien tiene que mirar antes de pagar.
const TIPOS_SUGERIDOS = ["RUT", "CERTIFICACION_BANCARIA", "CAMARA_DE_COMERCIO",
                         "POLIZA", "HOJA_DE_VIDA", "FACTURA"];

function DocumentosDelProveedor({ proveedorId, datos, obrando, correr }) {
  const [f, setF] = useState({ document_type: "", file_name: "",
                               valid_until: "", url: "" });
  const [motivos, setMotivos] = useState({});
  const docs = datos.documentos || [];
  const vencidos = docs.filter((d) => d.vencido === true).length;

  return (
    <div style={{ fontSize: 13 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                    flexWrap: "wrap" }}>
        <strong>Documentos ({docs.length})</strong>
        {vencidos > 0 && <Chip tone="danger">{vencidos} vencido(s)</Chip>}
      </div>

      {!docs.length && <Empty>Sin documentos cargados.</Empty>}

      {docs.map((d) => (
        <div key={d.id} style={{ display: "grid", gap: 4, marginTop: 6,
                                 paddingTop: 6,
                                 borderTop: "1px solid var(--line)" }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                        alignItems: "center", fontSize: 12 }}>
            <strong>{d.document_type}</strong>
            <span style={{ opacity: .85 }}>{d.file_name}</span>
            {d.valid_until && (
              <Chip tone={d.vencido ? "danger" : "ok"}>
                {d.vencido ? "vencido el " : "vigente hasta "}{d.valid_until}
              </Chip>
            )}
            {!d.valid_until && (
              <span style={{ opacity: .6 }}>sin vigencia declarada</span>
            )}
            {d.url && <code style={{ opacity: .7 }}>{d.url}</code>}
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "flex-end",
                        flexWrap: "wrap" }}>
            <Field label="Anular, porque…">
              <input style={inputEstilo} value={motivos[d.id] || ""}
                     disabled={obrando}
                     onChange={(e) => setMotivos((m) => ({ ...m, [d.id]: e.target.value }))} />
            </Field>
            <Btn chico variant="danger"
                 disabled={obrando || !(motivos[d.id] || "").trim()}
                 onClick={() => correr(
                   () => apiFetch(`/suppliers/documents/${d.id}/anular`,
                     { method: "PATCH", body: { reason: motivos[d.id].trim() } }),
                   "Documento anulado. El motivo queda en el expediente.")}>
              Anular
            </Btn>
          </div>
        </div>
      ))}

      <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
        <strong style={{ fontSize: 12.5 }}>Cargar un documento</strong>
        <div style={{ display: "grid", gap: 8,
                      gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
          <Field label="Tipo *"
                 hint="Libre: qué documentos exige la activación está preguntado.">
            <input style={inputEstilo} value={f.document_type} disabled={obrando}
                   list="tipos-doc-proveedor"
                   onChange={(e) => setF((x) => ({ ...x, document_type: e.target.value.toUpperCase() }))} />
            <datalist id="tipos-doc-proveedor">
              {TIPOS_SUGERIDOS.map((t) => <option key={t} value={t} />)}
            </datalist>
          </Field>
          <Field label="Archivo *" hint="Con lo que alguien lo encuentra después.">
            <input style={inputEstilo} value={f.file_name} disabled={obrando}
                   placeholder="RUT-900123.pdf"
                   onChange={(e) => setF((x) => ({ ...x, file_name: e.target.value }))} />
          </Field>
          <Field label="Vigente hasta"
                 hint="Vacío: no se dice vencido NI vigente.">
            <input style={inputEstilo} value={f.valid_until} disabled={obrando}
                   placeholder="2027-06-30"
                   onChange={(e) => setF((x) => ({ ...x, valid_until: e.target.value }))} />
          </Field>
          <Field label="Dónde quedó">
            <input style={inputEstilo} value={f.url} disabled={obrando}
                   onChange={(e) => setF((x) => ({ ...x, url: e.target.value }))} />
          </Field>
        </div>
        <div>
          <Btn chico variant="primary"
               disabled={obrando || !f.document_type.trim() || !f.file_name.trim()}
               onClick={() => {
                 correr(() => apiFetch(`/suppliers/${proveedorId}/documents`,
                   { method: "POST", body: {
                       document_type: f.document_type.trim(),
                       file_name: f.file_name.trim(),
                       valid_until: f.valid_until.trim() || null,
                       url: f.url.trim() || null } }),
                   "Documento cargado al expediente.");
                 setF({ document_type: "", file_name: "", valid_until: "", url: "" });
               }}>
            Cargar
          </Btn>
        </div>
      </div>
    </div>
  );
}
