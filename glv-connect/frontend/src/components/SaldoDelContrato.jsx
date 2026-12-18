import React, { useEffect, useState } from "react";
import { apiFetch } from "../api.js";
import { AccionConMotivo } from "./ui/Acciones.jsx";

// ─── GOS-494 · EL SALDO DEL CONTRATO, EN PANTALLA ───────────────────────────
//
// «Vendemos sí por contrato una sola entrega y por varias entregas.»
//
// El contrato existía como documento y NADA decía cuántas de esas cabezas ya
// salieron. La cifra que decide si hay que salir a comprar —cuánto queda por
// despachar— vivía en la cabeza de alguien o en un Excel aparte.
//
// LO QUE ESTA PANTALLA TIENE QUE HACER BIEN
//
//   · EL ATRIBUTO VA EN TODAS LAS RAMAS. Carga, fallo y normal. Lo olvidé dos
//     veces hoy —en el gráfico de bodegas y en la revisión legal— y las dos
//     veces una prueba se quedó esperando un panel que nunca llegaba, fallando
//     por tiempo agotado en vez de por lo que venía a medir.
//
//   · EL FALLO DE LA CARGA SE CUENTA. Un 500 que se vea como «saldo cero»
//     haría creer que el contrato está cumplido.
//
//   · SIN CANTIDAD CONTRATADA SE DICE POR QUÉ no hay saldo, en vez de pintar
//     un cero. Un cero se lee como «ya se entregó todo».
//
//   · EL EXCESO SE VE, y no como un error de la pantalla: un saldo negativo es
//     información. Qué hacer con él lo decide el negocio, no esto.

export default function SaldoDelContrato({ documentId, puedeImputar = false }) {
  const [datos, setDatos] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [fallo, setFallo] = useState(null);
  const [obrando, setObrando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [cuadro, setCuadro] = useState(false);

  async function cargar() {
    setCargando(true); setFallo(null);
    try {
      setDatos(await apiFetch(`/documents/${documentId}/entregas`));
    } catch (e) {
      setFallo(e?.message || "no se pudo consultar el saldo");
    } finally { setCargando(false); }
  }
  useEffect(() => { cargar(); /* eslint-disable-next-line */ }, [documentId]);

  async function imputar(e) {
    e.preventDefault();
    const f = new FormData(e.target);
    setObrando(true); setAviso(null);
    try {
      const r = await apiFetch(`/documents/${documentId}/entregas`,
        { method: "POST", body: {
          cantidad: Number(f.get("cantidad")),
          fecha: String(f.get("fecha") || "") || undefined,
          nota: String(f.get("nota") || "") || undefined } });
      // EL AVISO DEL SERVIDOR MANDA sobre el mensaje de éxito: si el sistema
      // tiene algo que advertir —un exceso, un contrato sin activar— es más
      // importante que «listo».
      setAviso(r.aviso ? { t: "warn", m: r.aviso }
                       : { t: "ok", m: "Entrega registrada." });
      setCuadro(false);
      await cargar();
    } catch (e2) {
      setAviso({ t: "err", m: e2?.message || "no se pudo registrar la entrega" });
    } finally { setObrando(false); }
  }

  // POR EL COMPONENTE DE LA CASA, NO POR `window.prompt`.
  //
  // Mi primera versión usaba el diálogo nativo del navegador y la detectora de
  // diálogos nativos lo marcó, con razón: bloquea la pestaña entera, no sigue
  // el tema de la aplicación, y en el móvil se ve como un aviso del sistema y
  // no de GOS. `AccionConMotivo` ya existe y pide el motivo en línea.
  async function anular(id, motivo) {
    if (!motivo) return;
    setObrando(true); setAviso(null);
    try {
      await apiFetch(`/documents/entregas/${id}/anular`,
        { method: "POST", body: { motivo } });
      setAviso({ t: "ok", m: "Entrega anulada. El saldo volvió a subir." });
      await cargar();
    } catch (e) {
      setAviso({ t: "err", m: e?.message || "no se pudo anular" });
    } finally { setObrando(false); }
  }

  if (cargando) {
    return (
      <div data-saldo-contrato={documentId} data-cargando="1">
        <p style={{ fontSize: 12, color: "var(--muted)", margin: 0 }}>
          Consultando el saldo…
        </p>
      </div>
    );
  }
  if (fallo) {
    return (
      <div data-saldo-contrato={documentId}>
        <p data-fallo-saldo="1"
           style={{ fontSize: 12, margin: 0, padding: "6px 8px",
                    background: "var(--danger-bg)", color: "var(--on-danger)",
                    borderRadius: 6 }}>
          No se pudo consultar el saldo: {fallo}. Esto no significa que el
          contrato esté cumplido.
        </p>
      </div>
    );
  }

  const d = datos || {};
  const entregas = d.entregas || [];
  const vivas = entregas.filter((e) => !e.anulada_en);

  return (
    <div data-saldo-contrato={documentId} style={{ display: "grid", gap: 8 }}>
      {d.sin_saldo ? (
        // Se DICE por qué no hay saldo. Un cero se lee como «ya se entregó todo».
        <p data-sin-saldo="1"
           style={{ fontSize: 11.5, color: "var(--muted)", margin: 0 }}>
          {/* GOS-500 · «Despachado hasta ahora» SOLO si hay un número.
              Desde que el saldo se niega a sumar unidades distintas,
              `entregado` puede venir en nulo, y React dibuja el nulo como
              nada: quedaba «Despachado hasta ahora: cabezas.», una frase
              coja que parece un fallo de la pantalla cuando en realidad es
              la respuesta correcta. Si no hay cifra, el motivo ya lo
              explica todo y la frase sobra. */}
          {d.sin_saldo}
          {Number.isFinite(d.entregado) && (
            <> Despachado hasta ahora: <strong>{d.entregado}</strong> {d.unidad}.</>
          )}
        </p>
      ) : (
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap",
                      fontSize: 12.5, alignItems: "baseline" }}>
          <span>
            <strong data-restante>{d.restante}</strong>
            <span style={{ color: "var(--muted)" }}>
              {" "}{d.unidad} por despachar
            </span>
          </span>
          <span style={{ color: "var(--muted)" }}>
            {d.entregado} de {d.contratado} · {d.pct} %
          </span>
          {d.excedido && (
            // Un saldo negativo es INFORMACIÓN, no un error de la pantalla.
            <span data-excedido="1"
                  style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px",
                           borderRadius: 999, background: "var(--warn-bg)",
                           color: "var(--warn-on-tint)" }}>
              Se pasó de lo contratado
            </span>
          )}
        </div>
      )}

      {aviso && (
        <p data-aviso-saldo={aviso.t}
           style={{ fontSize: 11.5, margin: 0, padding: "6px 8px", borderRadius: 6,
                    background: aviso.t === "err" ? "var(--danger-bg)"
                              : aviso.t === "warn" ? "var(--warn-bg)" : "var(--ok-bg)",
                    color: aviso.t === "err" ? "var(--on-danger)"
                         : aviso.t === "warn" ? "var(--warn-on-tint)" : "var(--ok-on-tint)" }}>
          {aviso.m}
        </p>
      )}

      {puedeImputar && !cuadro && (
        <div>
          <button type="button" onClick={() => setCuadro(true)} disabled={obrando}
            data-accion="imputar-entrega"
            style={{ fontSize: 11.5, padding: "5px 10px", borderRadius: 6,
                     border: "1px solid var(--line)", background: "var(--surface)",
                     color: "var(--fg)", cursor: "pointer" }}>
            Registrar una entrega
          </button>
        </div>
      )}

      {cuadro && (
        <form onSubmit={imputar} style={{ display: "grid", gap: 6 }}>
          <input name="cantidad" required inputMode="decimal"
                 placeholder={`Cuántas ${d.unidad || "unidades"} salieron`}
                 style={{ fontSize: 12, padding: "5px 8px", borderRadius: 6,
                          border: "1px solid var(--line)",
                          background: "var(--surface)", color: "var(--fg)" }} />
          <input name="fecha" type="date"
                 title="Cuándo salió el embarque. Si se deja vacío, hoy."
                 style={{ fontSize: 12, padding: "5px 8px", borderRadius: 6,
                          border: "1px solid var(--line)",
                          background: "var(--surface)", color: "var(--fg)" }} />
          <input name="nota" placeholder="Nota (buque, guía, lo que sirva)"
                 style={{ fontSize: 12, padding: "5px 8px", borderRadius: 6,
                          border: "1px solid var(--line)",
                          background: "var(--surface)", color: "var(--fg)" }} />
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" disabled={obrando}
              style={{ fontSize: 11.5, padding: "5px 10px", borderRadius: 6,
                       border: "1px solid var(--line)", background: "var(--surface)",
                       color: "var(--fg)", cursor: "pointer" }}>Guardar</button>
            <button type="button" onClick={() => setCuadro(false)}
              style={{ fontSize: 11.5, padding: "5px 10px", borderRadius: 6,
                       border: "1px solid var(--line)", background: "var(--surface)",
                       color: "var(--fg)", cursor: "pointer" }}>Cancelar</button>
          </div>
        </form>
      )}

      {entregas.length > 0 && (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid",
                     gap: 3 }}>
          {entregas.map((e) => (
            // GOS-496 · EL BOTÓN EN SU PROPIA COLUMNA, NO PEGADO AL TEXTO.
            // Iba justo después de la nota, así que el borde izquierdo de
            // cada «Anular» caía donde terminara el texto de esa entrega:
            // tres botones en tres sitios distintos, un borde serrucho.
            // Lo vi mirando la captura. Con la columna fija quedan
            // alineados y la lista se lee de un vistazo.
            <li key={e.id} style={{ fontSize: 11,
                                    color: e.anulada_en ? "var(--muted)" : "var(--fg)",
                                    display: "grid",
                                    gridTemplateColumns: "1fr auto",
                                    gap: 10, alignItems: "baseline" }}>
              <span>
                {/* LA ANULADA SE VE, TACHADA. Se anula, no se borra: el rastro
                    de que hubo una entrega y por qué se quitó es lo que hay
                    que poder mostrar. */}
                <span style={{ textDecoration: e.anulada_en ? "line-through" : "none" }}>
                  {e.fecha} · {e.cantidad} {e.unidad}
                </span>
                {e.nota ? ` · ${e.nota}` : ""}
                {e.anulada_en ? ` · anulada: ${e.anulada_motivo}` : ""}
              </span>
              {!e.anulada_en
                && (puedeImputar && (
                    <span data-accion="anular-entrega"
                          style={{ display: "inline-block" }}>
                      {/* VARIANTE DISCRETA, NO LA ROJA. Con `danger` salía un
                          bloque rojo por cada entrega, y lo más llamativo de
                          la pantalla pasaba a ser la acción MENOS importante:
                          tres botones de anular gritando sobre una lista de
                          embarques que están bien. Lo vi en la captura, no en
                          las pruebas. La confirmación sigue pidiendo motivo. */}
                      <AccionConMotivo
                        etiqueta="Anular"
                        variant="default"
                        titulo="¿Por qué se anula esta entrega?"
                        hint={"Sin motivo escrito, el saldo cambia y después " +
                              "nadie puede explicar el descuadre."}
                        obrando={obrando}
                        onConfirmar={(m) => anular(e.id, m)} />
                    </span>
                  ))}
            </li>
          ))}
        </ul>
      )}

      {!entregas.length && !d.sin_saldo && (
        <p style={{ fontSize: 11.5, color: "var(--muted)", margin: 0 }}>
          Todavía no se ha despachado nada contra este contrato.
        </p>
      )}
    </div>
  );
}
