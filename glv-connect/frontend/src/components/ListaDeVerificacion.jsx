// GOS-58 · Responder la lista de verificación de una auditoría.
//
// EL DEFECTO QUE CIERRA
//
// `buildChecklist` generaba los ítems y `auditSummary` está escrito completo
// para reportar conformidad, no conformidad, observaciones y un porcentaje de
// cumplimiento por norma. Pero nadie escribía el resultado, así que todo salía
// siempre «pendiente» y el porcentaje siempre nulo.
//
// GOS-50 construyó el camino del servidor —`POST /audit-items/:id/evaluate` y
// `GET /audits/:id/items`— y lo dejé SIN PANTALLA, nombrado como mi propia
// deuda en el trinquete de endpoints inalcanzables.
//
// Y en el panel de gestión las auditorías aparecían solo como un número en la
// tira de cifras: «Auditorías: 3», sin forma de abrir ninguna. La razón de ser
// del módulo es demostrarle a un auditor externo que los requisitos se cumplen,
// y el cumplimiento no se podía registrar ni consultar.
//
// POR QUÉ LA PANTALLA MUESTRA EL PORCENTAJE ARRIBA
//
// Es el número que el módulo existe para producir, y el que estuvo nulo todo el
// proyecto. Verlo cambiar al responder es la señal de que el ciclo por fin se
// cierra.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

export function ListaDeVerificacion({ auditorias }) {
  const [abierta, setAbierta] = useState(null);
  const lista = auditorias ?? [];

  return (
    <Card>
      <strong>Auditorías y su lista de verificación</strong>
      <p style={{ margin: "6px 0 12px", fontSize: 13, opacity: .75 }}>
        Abra una auditoría para responder sus requisitos. El porcentaje de
        cumplimiento se calcula sobre lo <strong>evaluado</strong>: lo que no se
        ha respondido no cuenta como incumplido, cuenta como pendiente.
      </p>

      {lista.length === 0
        ? <Empty icon="○" title="Sin auditorías"
                 hint="Una auditoría se crea con su alcance de normas, y después se le genera la lista de verificación." />
        : (
          <div style={{ display: "grid", gap: 8 }}>
            {lista.map(a => (
              <div key={a.id} style={{ border: "1px solid var(--line)", borderRadius: 8,
                                       padding: "10px 12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between",
                              alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                                  flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 13.5 }}>{a.audit_code}</strong>
                      <Chip tone="info">{a.audit_type || "INTERNA"}</Chip>
                      <Chip tone={a.status === "CERRADA" ? "neutral" : "ok"}>
                        {a.status || "PLANIFICADA"}
                      </Chip>
                    </div>
                    <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
                      alcance: {a.norms || "sin normas"}
                    </div>
                  </div>
                  <Btn onClick={() => setAbierta(abierta === a.id ? null : a.id)}>
                    {abierta === a.id ? "Cerrar" : "Lista de verificación"}
                  </Btn>
                </div>

                {abierta === a.id && <Verificacion auditId={a.id} cerrada={a.status === "CERRADA"} />}
              </div>
            ))}
          </div>
        )}
    </Card>
  );
}

function Verificacion({ auditId, cerrada }) {
  const resumen = useDatos(`/management/audits/${auditId}/summary`);
  const items = useDatos(`/management/audits/${auditId}/items`);
  const catalogos = useDatos("/management/catalogs");

  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { items.recargar(); resumen.recargar(); },
  });

  const porNorma = resumen.datos?.by_norm ?? {};
  const pendientes = items.datos?.pendientes ?? [];
  const total = items.datos?.total ?? 0;
  // Las opciones vienen del servidor, no escritas acá: una lista copiada se
  // separa de la que valida, y eso dejó dos tercios de los hallazgos sin
  // gravedad reconocida antes de GOS-50.
  const resultados = catalogos.datos?.results ?? [];

  return (
    <div style={{ marginTop: 12 }}>
      <Aviso />
      {/* GOS-111 · Un fallo de carga se DICE. Antes se mostraba como «no hay
          nada», y acá eso significaría que una auditoría con requisitos
          pendientes se viera como respondida. */}
      <Fallo error={resumen.error || items.error || catalogos.error}
             que="la lista de verificación"
             onRecargar={() => { resumen.recargar(); items.recargar(); catalogos.recargar(); }} />

      {/* El porcentaje de cumplimiento, que fue nulo todo el proyecto. */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        {Object.entries(porNorma).map(([norma, n]) => (
          <Chip key={norma} tone={n.cumplimiento_pct === null ? "neutral"
                                 : n.cumplimiento_pct >= 90 ? "ok"
                                 : n.cumplimiento_pct >= 70 ? "warn" : "danger"} mono>
            {n.label || norma}:{" "}
            {n.cumplimiento_pct === null
              ? "sin evaluar"
              : `${n.cumplimiento_pct}%`}
            {n.pendiente > 0 && ` · ${n.pendiente} pendientes`}
          </Chip>
        ))}
        <Chip tone="neutral" mono>{total - pendientes.length} de {total} respondidos</Chip>
      </div>

      {cerrada && (
        <Card tone="warn" compact style={{ marginBottom: 10 }}>
          La auditoría está cerrada: sus ítems ya no se pueden responder. Un
          resultado que cambia después del cierre deja el informe firmado
          diciendo otra cosa que el sistema.
        </Card>
      )}

      {/* ─── GOS-200 · CERO ÍTEMS NO ES «TODO RESPONDIDO» ───────────────────
          La pantalla pintaba el visto verde de «todos los requisitos
          respondidos» cuando `pendientes` venía vacío, y una auditoría recién
          creada tiene CERO ítems: salía como cumplida sin una sola pregunta
          contestada. Y no había forma de generar la lista —`POST
          /audits/:id/checklist` existía sin pantalla—, así que el visto verde
          era además un camino sin salida. */}
      {total === 0 ? (
        <>
          <Empty icon="○" title="Esta auditoría no tiene lista de verificación"
                 hint="No está cumplida: está sin empezar. La lista se genera con
                       los requisitos de las normas de su alcance." />
          <div style={{ marginTop: 10 }}>
            <Btn variant="primary" disabled={obrando || cerrada}
              onClick={() => correr(
                () => apiFetch(`/management/audits/${auditId}/checklist`,
                               { method: "POST", body: {} }),
                "Lista de verificación generada.")}>
              {obrando ? "Generando…" : "Generar lista de verificación"}
            </Btn>
          </div>
        </>
      ) : pendientes.length === 0
        ? <>
            <Empty icon="✓" title="Todos los requisitos respondidos"
                   hint="El porcentaje de cumplimiento de arriba ya es definitivo." />
            {!cerrada && (
              <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--muted)" }}>
                Si cambiaron las normas del alcance, volver a generar agrega los
                requisitos que falten. <strong>Borra los que estén sin
                responder</strong> y conserva los respondidos.
                <div style={{ marginTop: 8 }}>
                  <Btn disabled={obrando}
                    onClick={() => correr(
                      () => apiFetch(`/management/audits/${auditId}/checklist`,
                                     { method: "POST", body: {} }),
                      "Lista de verificación regenerada.")}>
                    {obrando ? "Generando…" : "Volver a generar"}
                  </Btn>
                </div>
              </div>
            )}
          </>
        : (
          <div style={{ display: "grid", gap: 8 }}>
            {pendientes.map(i => (
              <Item key={i.id} item={i} resultados={resultados} deshabilitado={cerrada}
                    obrando={obrando} correr={correr} />
            ))}
          </div>
        )}
    </div>
  );
}

function Item({ item, resultados, deshabilitado, obrando, correr }) {
  const [resultado, setResultado] = useState("");
  const [evidencia, setEvidencia] = useState("");
  const [nota, setNota] = useState("");

  // Una no conformidad EXIGE decir qué se buscó y qué se encontró: sin eso no
  // se puede corregir ni discutir con el auditado. El servidor lo rechaza, y
  // acá se dice antes de intentar en vez de después del error.
  const esNoConforme = resultado === "NO_CONFORME";
  const faltaEvidencia = esNoConforme && !evidencia.trim() && !nota.trim();

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "10px 12px",
                  opacity: deshabilitado ? .6 : 1 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        {item.norm && <Chip tone="info" mono>{item.norm}</Chip>}
        {item.clause && <Chip tone="neutral" mono>{item.clause}</Chip>}
      </div>
      <p style={{ margin: "6px 0 0", fontSize: 13 }}>{item.question}</p>

      <div style={{ marginTop: 10, display: "grid", gap: 8,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Resultado">
          <select style={inputEstilo} value={resultado}
                  disabled={obrando || deshabilitado}
                  onChange={e => setResultado(e.target.value)}>
            <option value="">
              {resultados.length ? "Elija…" : "Cargando opciones…"}
            </option>
            {resultados.map(r => (
              <option key={r} value={r}>{r.replace(/_/g, " ").toLowerCase()}</option>
            ))}
          </select>
        </Field>
        <Field label={esNoConforme ? "Qué se encontró (obligatorio)" : "Qué se encontró"}>
          <input style={inputEstilo} value={evidencia}
                 disabled={obrando || deshabilitado}
                 onChange={e => setEvidencia(e.target.value)} />
        </Field>
        <Field label="Nota">
          <input style={inputEstilo} value={nota}
                 disabled={obrando || deshabilitado}
                 onChange={e => setNota(e.target.value)} />
        </Field>
      </div>

      {faltaEvidencia && (
        <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--warn, #b45309)" }}>
          Una no conformidad tiene que decir qué se buscó y qué se encontró, o
          queda sin con qué sustentarla ante el auditado.
        </p>
      )}

      <div style={{ marginTop: 10 }}>
        <Btn variant="primary"
             disabled={obrando || deshabilitado || !resultado || faltaEvidencia}
             onClick={() => correr(
               () => apiFetch(`/management/audit-items/${item.id}/evaluate`, {
                 method: "POST",
                 body: { result: resultado,
                         evidence_found: evidencia.trim() || undefined,
                         note: nota.trim() || undefined },
               }),
               "Requisito respondido.")}>
          Responder
        </Btn>
      </div>
    </div>
  );
}
