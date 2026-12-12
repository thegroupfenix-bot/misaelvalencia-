// GOS-68 · Declaración de cambio por exportación de bienes.
//
// POR QUÉ LA PANTALLA EMPIEZA POR LO PENDIENTE
//
// El documento contable dice que esta obligación «es obligatoria y se olvida (…)
// No es un documento de la DIAN y se olvida justamente por eso». El formulario
// lo diligencia el banco con los datos; lo que no existía en ninguna parte era
// la lista de exportaciones cuyo reintegro nadie declaró.
//
// Así que lo pendiente va primero y lo demás después.
//
// POR QUÉ LA PANTALLA DICE LO QUE EL SISTEMA NO SABE
//
// No se pudo establecer el plazo vigente de reintegro: una fuente da seis meses
// citando una resolución que pudo ser reemplazada, y otra cinco días hábiles
// para presentar el formulario. Mientras nadie cargue el plazo con su fuente, la
// pantalla NO muestra vencimientos y dice por qué.
//
// Y los cuatro numerales cambiarios salen marcados como SIN CONFIRMAR, porque
// son referencias que se encontraron en documentos de 2016 a 2023 y no se
// pudieron verificar contra la circular vigente. Un numeral que parece
// verificado y no lo está es peor que uno que se ve incierto.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const TONO = { PENDIENTE: "warn", DECLARADA: "ok", NO_APLICA: "neutral" };

export function DeclaracionDeCambio() {
  const cat = useDatos("/fx-declarations/catalogs");
  const pend = useDatos("/fx-declarations/pendientes");
  const todas = useDatos("/fx-declarations?limit=60");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { cat.recargar(); pend.recargar(); todas.recargar(); },
  });

  const sinPlazo = cat.datos && !cat.datos.reintegro_days;
  const sinConfirmar = cat.datos?.numerals_sin_confirmar ?? 0;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {/* GOS-111 · Un fallo de carga se DICE. Antes se mostraba como
          «no hay nada», y eso hace que alguien registre otra vez lo que
          ya había registrado. */}
      <Fallo error={cat.error || pend.error || todas.error} que="las declaraciones de cambio"
             onRecargar={() => { cat.recargar(); pend.recargar(); todas.recargar(); }} />
      <Card>
        <strong>Declaración de cambio por exportación</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
          Toda exportación de bienes obliga a <strong>reintegrar las divisas</strong>{" "}
          por el mercado cambiario y a declararlo ante el Banco de la República.
          No es un documento de la DIAN, y por eso se olvida.
        </p>
        <Aviso />
      </Card>

      {/* LO QUE EL SISTEMA NO SABE, DICHO ARRIBA Y UNA SOLA VEZ */}
      {(sinPlazo || sinConfirmar > 0) && (
        <Card tone="warn">
          <strong>Falta confirmar la norma</strong>
          <div style={{ display: "grid", gap: 8, marginTop: 8, fontSize: 12.5 }}>
            {sinPlazo && (
              <div>
                <strong>No hay plazo de reintegro cargado</strong>, así que el
                sistema <strong>no muestra vencimientos</strong>: ordena por
                antigüedad y nada más. Las fuentes consultadas no coinciden —una
                da seis meses desde la recepción de las divisas citando una
                resolución que pudo ser reemplazada, y otra cinco días hábiles
                para presentar el formulario—. Un vencimiento inventado es peor
                que ninguno: se cumple a destiempo creyendo que se cumplió a
                tiempo.
              </div>
            )}
            {sinConfirmar > 0 && (
              <div>
                <strong>{sinConfirmar} de {cat.datos.numerals.length} numerales
                cambiarios están sin confirmar.</strong> Son referencias
                encontradas en documentos del Banco de la República de 2016 a
                2023; hubo una actualización a finales de 2023 y no se pudo
                establecer cuál rige hoy. Confírmelos con su contador o con el
                intermediario del mercado cambiario.
              </div>
            )}
          </div>
          <div style={{ marginTop: 12 }}>
            <FijarPlazo cat={cat} obrando={obrando} correr={correr} />
          </div>

          {/* LA PANTALLA DECÍA QUE FALTABA CONFIRMAR Y NO DABA CÓMO
              Mi primera versión mostraba «4 de 4 numerales sin confirmar» y no
              ofrecía confirmarlos: el camino existía por HTTP y era
              inalcanzable. Lo cazó el trinquete de endpoints sin pantalla. */}
          {sinConfirmar > 0 && (
            <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
              {cat.datos.numerals.filter(n => !n.confirmed).map(n => (
                <ConfirmarNumeral key={n.code} n={n} obrando={obrando}
                                  correr={correr} />
              ))}
            </div>
          )}
        </Card>
      )}

      {/* LO PENDIENTE, PRIMERO */}
      <Card tone={(pend.datos?.total ?? 0) > 0 ? "warn" : "surface"}>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Reintegros sin declarar</strong>
          {(pend.datos?.total ?? 0) > 0 && <Chip tone="warn">{pend.datos.total}</Chip>}
        </div>
        {pend.datos?.plazo_dias && (
          <p style={{ margin: "6px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
            plazo cargado: {pend.datos.plazo_dias} días corridos desde la
            declaración de exportación · {pend.datos.plazo_fuente}
          </p>
        )}
        <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
          {(pend.datos?.pendientes ?? []).length === 0
            ? <Empty icon="○" title="Nada sin declarar"
                     hint="Cada exportación tiene su reintegro declarado o explicado." />
            : pend.datos.pendientes.map(d => (
                <Pendiente key={d.id} d={d} cat={cat} obrando={obrando} correr={correr} />
              ))}
        </div>
      </Card>

      <Nueva cat={cat} obrando={obrando} correr={correr} />

      <Card>
        <strong>Todas las declaraciones</strong>
        <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
          {(todas.datos?.declaraciones ?? []).length === 0
            ? <Empty icon="○" title="Sin declaraciones" />
            : todas.datos.declaraciones.map(d => (
                <Fila key={d.id} d={d} obrando={obrando} correr={correr} />
              ))}
        </div>
      </Card>
    </div>
  );
}

// ─── Confirmar un numeral contra la circular vigente ────────────────────────
//
// Es lo que convierte una referencia que el sistema encontró en un dato que
// alguien verificó. La fuente es obligatoria: confirmar sin decir contra qué
// deja el dato igual de incierto pero con apariencia de verificado.
function ConfirmarNumeral({ n, obrando, correr }) {
  const [abierto, setAbierto] = useState(false);
  const [source, setSource] = useState("");

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8,
                  padding: "8px 11px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10,
                    flexWrap: "wrap", alignItems: "center" }}>
        <div>
          <strong style={{ fontSize: 13 }}>{n.code}</strong>{" "}
          <span style={{ fontSize: 12.5 }}>{n.label}</span>
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>
            {n.source}
          </div>
        </div>
        {!abierto && (
          <Btn disabled={obrando} onClick={() => setAbierto(true)}>
            Confirmar
          </Btn>
        )}
      </div>
      {abierto && (
        <div style={{ marginTop: 9, display: "grid", gap: 8 }}>
          <Field label="¿contra qué lo confirmó?"
                 hint="«DCIP-83 vigente desde noviembre de 2023, capítulo 3», «confirmado con el IMC». Confirmar sin decir contra qué deja el dato igual de incierto pero con apariencia de verificado.">
            <input value={source} style={inputEstilo} autoFocus
                   onChange={e => setSource(e.target.value)} />
          </Field>
          <div style={{ display: "flex", gap: 8 }}>
            <Btn variant="primary" disabled={obrando || source.trim().length < 8}
                 onClick={() => correr(
                   () => apiFetch(`/fx-declarations/numerales/${n.code}/confirmar`,
                     { method: "POST", body: { source: source.trim() } }),
                   `Numeral ${n.code} confirmado.`)
                   .then(r => { if (r) setAbierto(false); })}>
              Confirmar
            </Btn>
            <Btn variant="ghost" disabled={obrando}
                 onClick={() => setAbierto(false)}>Cancelar</Btn>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── El plazo ───────────────────────────────────────────────────────────────

function FijarPlazo({ cat, obrando, correr }) {
  const [abierto, setAbierto] = useState(false);
  const [days, setDays] = useState("");
  const [source, setSource] = useState("");

  if (!abierto) {
    return (
      <Btn onClick={() => setAbierto(true)}>
        {cat.datos?.reintegro_days ? "Cambiar el plazo" : "Cargar el plazo"}
      </Btn>
    );
  }

  return (
    <div style={{ display: "grid", gap: 10, border: "1px solid var(--line)",
                  borderRadius: 8, padding: 12 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Field label="días para reintegrar">
          <input value={days} style={{ ...inputEstilo, width: 110 }}
                 inputMode="numeric"
                 onChange={e => setDays(e.target.value)} />
        </Field>
        <Field label="de dónde sale el plazo" style={{ flex: 1, minWidth: 220 }}
               hint="«DCIP-83 capítulo 3», «confirmado con el IMC el 2026-12-08». Es obligatorio: un vencimiento sin norma que lo sostenga no se puede defender.">
          <input value={source} style={inputEstilo}
                 onChange={e => setSource(e.target.value)} />
        </Field>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="primary"
             disabled={obrando || !days || source.trim().length < 8}
             onClick={() => correr(
               () => apiFetch("/fx-declarations/plazo",
                 { method: "POST", body: { days, source: source.trim() } }),
               "Plazo cargado.").then(r => { if (r) setAbierto(false); })}>
          Cargar
        </Btn>
        <Btn variant="ghost" disabled={obrando}
             onClick={() => setAbierto(false)}>Cancelar</Btn>
      </div>
    </div>
  );
}

// ─── Abrir la obligación ────────────────────────────────────────────────────

function Nueva({ cat, obrando, correr }) {
  const [abierto, setAbierto] = useState(false);
  const [f, setF] = useState({
    currency: "USD", amount: "", numeral: "", export_declaration: "",
    export_declaration_date: "",
  });
  const numerales = cat.datos?.numerals ?? [];

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div>
          <strong>Registrar un reintegro por declarar</strong>
          <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .75 }}>
            Se abre al exportar, aunque todavía no se conozcan todos los datos:
            la obligación existe desde que existe la exportación, no desde que
            alguien se acuerda.
          </p>
        </div>
        <Btn onClick={() => setAbierto(v => !v)}>
          {abierto ? "Cancelar" : "Registrar"}
        </Btn>
      </div>

      {abierto && (
        <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="moneda">
              <select value={f.currency} style={{ ...inputEstilo, width: 100 }}
                      onChange={e => setF({ ...f, currency: e.target.value })}>
                {["USD", "EUR", "BRL", "COP"].map(m => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </Field>
            <Field label="valor a reintegrar">
              <input value={f.amount} style={{ ...inputEstilo, width: 160 }}
                     onChange={e => setF({ ...f, amount: e.target.value })} />
            </Field>
            <Field label="numeral cambiario" style={{ flex: 1, minWidth: 240 }}
                   hint="Depende de cómo se paga. Si la moneda es el peso colombiano, el numeral es otro.">
              <select value={f.numeral} style={inputEstilo}
                      onChange={e => setF({ ...f, numeral: e.target.value })}>
                <option value="">— elija —</option>
                {numerales.map(n => (
                  <option key={n.code} value={n.code}>
                    {n.code} · {n.label}{n.confirmed ? "" : " · SIN CONFIRMAR"}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          {/* Lo que dice el numeral elegido, y si está confirmado. */}
          {f.numeral && (() => {
            const n = numerales.find(x => x.code === f.numeral);
            if (!n) return null;
            return (
              <div style={{ fontSize: 12, padding: "9px 12px", borderRadius: 7,
                            border: `1px solid ${n.confirmed ? "var(--line)" : "var(--warn)"}`,
                            background: n.confirmed ? "transparent"
                              : "color-mix(in srgb, var(--warn) 8%, transparent)" }}>
                <div>{n.applies_to}</div>
                {!n.confirmed && (
                  <div style={{ marginTop: 5, color: "var(--muted)" }}>
                    <strong>Sin confirmar.</strong> {n.note}
                  </div>
                )}
              </div>
            );
          })()}

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="declaración de exportación (DEX)" style={{ flex: 1, minWidth: 180 }}
                   hint="Es el dato con el que el banco ata el reintegro a la exportación.">
              <input value={f.export_declaration} style={inputEstilo}
                     onChange={e => setF({ ...f, export_declaration: e.target.value })} />
            </Field>
            <Field label="fecha del DEX"
                   hint="Desde aquí se cuenta el plazo de reintegro. Sin ella no se puede afirmar un vencimiento.">
              <input type="date" value={f.export_declaration_date} style={inputEstilo}
                     onChange={e => setF({ ...f, export_declaration_date: e.target.value })} />
            </Field>
          </div>

          <div>
            <Btn variant="primary" disabled={obrando || !f.amount}
                 onClick={() => correr(
                   () => apiFetch("/fx-declarations", { method: "POST", body: {
                     ...f,
                     numeral: f.numeral || undefined,
                     export_declaration: f.export_declaration.trim() || undefined,
                     export_declaration_date: f.export_declaration_date || undefined,
                   } }),
                   "Reintegro registrado como pendiente.")
                   .then(r => { if (r) setAbierto(false); })}>
              Registrar
            </Btn>
          </div>
        </div>
      )}
    </Card>
  );
}

// ─── Un pendiente ───────────────────────────────────────────────────────────

function Pendiente({ d, cat, obrando, correr }) {
  const [declarando, setDeclarando] = useState(false);
  const [exento, setExento] = useState(false);

  return (
    <div style={{
      border: `1px solid ${d.vencido ? "var(--danger)" : "var(--line)"}`,
      borderRadius: 8, padding: "10px 12px",
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10,
                    flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                        flexWrap: "wrap" }}>
            <strong style={{ fontSize: 13.5 }}>{d.declaration_code}</strong>
            <Chip tone="info" mono>
              {d.amount.toLocaleString("es-CO")} {d.currency}
            </Chip>
            {d.numeral
              ? <Chip tone="neutral" mono>numeral {d.numeral}</Chip>
              : <Chip tone="warn">sin numeral</Chip>}
            {d.vence_el && (
              <Chip tone={d.vencido ? "danger" : d.dias_para_vencer <= 30 ? "warn" : "neutral"} mono>
                {d.vencido ? `venció el ${d.vence_el}`
                           : `vence el ${d.vence_el} · ${d.dias_para_vencer} días`}
              </Chip>
            )}
            <Chip tone="neutral" mono>{d.dias_abierta} días abierta</Chip>
          </div>
          <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
            {d.export_declaration
              ? `DEX ${d.export_declaration}${d.export_declaration_date ? ` del ${d.export_declaration_date}` : ""}`
              : "SIN declaración de exportación"}
            {d.operation_code ? ` · operación ${d.operation_code}` : ""}
            {d.client_name ? ` · ${d.client_name}` : ""}
          </div>
          {d.vencimiento_nota && (
            <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
              {d.vencimiento_nota}
            </div>
          )}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {!declarando && !exento && (
            <>
              <Btn variant="primary" disabled={obrando}
                   onClick={() => setDeclarando(true)}>
                Declarar
              </Btn>
              <Btn disabled={obrando} onClick={() => setExento(true)}>
                No aplica
              </Btn>
            </>
          )}
        </div>
      </div>

      {declarando && (
        <Declarar d={d} cat={cat} obrando={obrando} correr={correr}
                  onCerrar={() => setDeclarando(false)} />
      )}
      {exento && (
        <NoAplica d={d} obrando={obrando} correr={correr}
                  onCerrar={() => setExento(false)} />
      )}
    </div>
  );
}

function Declarar({ d, obrando, correr, onCerrar }) {
  const [f, setF] = useState({
    reintegro_at: "", imc_name: "", exchange_rate: "", bank_reference: "",
  });
  const listo = f.imc_name.trim().length >= 3;

  return (
    <div style={{ marginTop: 12, border: "1px solid var(--line)", borderRadius: 8,
                  padding: 12, display: "grid", gap: 10 }}>
      {!d.numeral && (
        <div style={{ fontSize: 12.5, color: "var(--danger)" }}>
          Falta el <strong>numeral cambiario</strong>. Es parte de los datos
          mínimos: sin él el banco no puede radicar la declaración.
        </div>
      )}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Field label="fecha del reintegro"
               hint="Cuándo entraron las divisas. No puede ser futura: un reintegro que no ocurrió no se declara.">
          <input type="date" value={f.reintegro_at} style={inputEstilo}
                 onChange={e => setF({ ...f, reintegro_at: e.target.value })} />
        </Field>
        <Field label="intermediario del mercado cambiario" style={{ flex: 1, minWidth: 180 }}
               hint="El banco por el que entraron. Sin el IMC la declaración no se puede rastrear.">
          <input value={f.imc_name} style={inputEstilo}
                 onChange={e => setF({ ...f, imc_name: e.target.value })} />
        </Field>
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Field label="tasa de cambio aplicada"
               hint="Con ella se calcula el equivalente en pesos, que es lo que registra la contabilidad.">
          <input value={f.exchange_rate} style={{ ...inputEstilo, width: 150 }}
                 onChange={e => setF({ ...f, exchange_rate: e.target.value })} />
        </Field>
        <Field label="número que devolvió el banco"
               hint="Es lo único que prueba que la declaración se presentó.">
          <input value={f.bank_reference} style={inputEstilo}
                 onChange={e => setF({ ...f, bank_reference: e.target.value })} />
        </Field>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="primary" disabled={obrando || !listo}
             onClick={() => correr(
               () => apiFetch(`/fx-declarations/${d.id}/declarar`, {
                 method: "POST",
                 body: { reintegro_at: f.reintegro_at || undefined,
                         imc_name: f.imc_name.trim(),
                         exchange_rate: f.exchange_rate || undefined,
                         bank_reference: f.bank_reference.trim() || undefined } }),
               "Declaración registrada.").then(r => { if (r) onCerrar(); })}>
          Registrar declaración
        </Btn>
        <Btn variant="ghost" disabled={obrando} onClick={onCerrar}>Cancelar</Btn>
      </div>
    </div>
  );
}

function NoAplica({ d, obrando, correr, onCerrar }) {
  const [reason, setReason] = useState("");

  return (
    <div style={{ marginTop: 12, border: "1px solid var(--line)", borderRadius: 8,
                  padding: 12, display: "grid", gap: 10 }}>
      <Field label="¿por qué no obliga a declaración de cambio?"
             hint="Sin motivo, «no aplica» no se distingue de «se olvidó», y entonces esta lista deja de servir. El régimen cambiario lo revisa la autoridad años después.">
        <input value={reason} style={inputEstilo} autoFocus
               onChange={e => setReason(e.target.value)} />
      </Field>
      <div style={{ display: "flex", gap: 8 }}>
        <Btn disabled={obrando || reason.trim().length < 10}
             onClick={() => correr(
               () => apiFetch(`/fx-declarations/${d.id}/no-aplica`,
                 { method: "POST", body: { reason: reason.trim() } }),
               "Marcada como no aplicable.").then(r => { if (r) onCerrar(); })}>
          Marcar
        </Btn>
        <Btn variant="ghost" disabled={obrando} onClick={onCerrar}>Cancelar</Btn>
      </div>
    </div>
  );
}

// ─── Una declaración cualquiera ─────────────────────────────────────────────

function Fila({ d, obrando, correr }) {
  const [reabriendo, setReabriendo] = useState(false);

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8,
                  padding: "9px 12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10,
                    flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                        flexWrap: "wrap" }}>
            <strong style={{ fontSize: 13.5 }}>{d.declaration_code}</strong>
            <Chip tone={TONO[d.status] || "neutral"}>{d.status}</Chip>
            <Chip tone="info" mono>
              {d.amount.toLocaleString("es-CO")} {d.currency}
            </Chip>
            {d.amount_cop !== null && (
              <Chip tone="neutral" mono>
                {d.amount_cop.toLocaleString("es-CO")} COP
              </Chip>
            )}
            {d.numeral && !d.numeral_confirmado && (
              <Chip tone="warn">numeral sin confirmar</Chip>
            )}
          </div>
          <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
            {d.reintegro_at ? `reintegro ${d.reintegro_at}` : "sin reintegro"}
            {d.imc_name ? ` · ${d.imc_name}` : ""}
            {d.bank_reference ? ` · ${d.bank_reference}` : ""}
            {d.exchange_rate ? ` · tasa ${d.exchange_rate}` : ""}
            {d.creada_por ? ` · ${d.creada_por}` : ""}
          </div>
          {d.exemption_reason && (
            <div style={{ marginTop: 4, fontSize: 11.5 }}>{d.exemption_reason}</div>
          )}
        </div>
        {d.transiciones.includes("PENDIENTE") && !reabriendo && (
          <Btn disabled={obrando} onClick={() => setReabriendo(true)}>
            Volver a pendiente
          </Btn>
        )}
      </div>

      {reabriendo && (
        <Reabrir d={d} obrando={obrando} correr={correr}
                 onCerrar={() => setReabriendo(false)} />
      )}
    </div>
  );
}

function Reabrir({ d, obrando, correr, onCerrar }) {
  const [reason, setReason] = useState("");

  return (
    <div style={{ marginTop: 10, display: "grid", gap: 9 }}>
      <Field label="¿por qué vuelve a pendiente?"
             hint="Una declaración que se deshace sin explicación deja sin entender qué pasó con un reporte a una autoridad. El motivo anterior no se borra.">
        <input value={reason} style={inputEstilo} autoFocus
               onChange={e => setReason(e.target.value)} />
      </Field>
      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="danger" disabled={obrando || reason.trim().length < 10}
             onClick={() => correr(
               () => apiFetch(`/fx-declarations/${d.id}/reabrir`,
                 { method: "POST", body: { reason: reason.trim() } }),
               "Vuelve a pendiente.").then(r => { if (r) onCerrar(); })}>
          Reabrir
        </Btn>
        <Btn variant="ghost" disabled={obrando} onClick={onCerrar}>Cancelar</Btn>
      </div>
    </div>
  );
}
