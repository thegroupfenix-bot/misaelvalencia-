// Acciones sobre un documento con máquina de estados.
//
// POR QUÉ ESTO ES UNA PIEZA COMPARTIDA
//
// Siete paneles del sistema eran pantallas de SOLO LECTURA para módulos con
// backend completo: facturación, torre de control, soportes documentales,
// tarifas, gestión, columna vertebral, exportación de carne. El dueño lo dijo
// con todas las letras —«todavía hay muchos módulos sin botones y sin
// funciones»— y tenía razón.
//
// Los tres primeros que tienen más peso detrás necesitan exactamente lo mismo:
// abrir un documento, ver a qué estados puede pasar, pasarlo, y hacer las cosas
// que piden un motivo. Escrito tres veces, una de las tres se queda sin el
// arreglo — ya pasó siete veces en este sistema y esta semana se extrajo dos
// veces por el mismo motivo (los adjuntos, las firmas).
//
// LAS DOS REGLAS QUE ESTA PIEZA IMPONE
//
//   1. SOLO SE MUESTRAN LAS TRANSICIONES VÁLIDAS. Un botón que el servidor va a
//      rechazar enseña que el sistema falla. La lista de transiciones la da el
//      servidor, así que la pantalla no puede quedar desfasada de la máquina de
//      estados.
//   2. LO QUE EXIGE MOTIVO LO PIDE ANTES, no después del error. Anular,
//      rechazar y reimprimir piden por qué; pedirlo después de un 400 hace que
//      la persona lo escriba dos veces.

import React, { useState } from "react";
import { Card, Btn, Chip, Field } from "./Kit.jsx";

const inp = {
  width: "100%", padding: "8px 11px", borderRadius: 7,
  border: "1px solid var(--line)", fontSize: 13, fontFamily: "inherit",
  background: "var(--surface)", color: "var(--fg)", boxSizing: "border-box",
};

// Los estados finales no ofrecen nada, y conviene decir por qué en lugar de
// mostrar un espacio vacío: un panel sin botones y sin explicación es
// indistinguible de uno roto.
export function AccionesDeEstado({ estado, transiciones, etiquetas = {},
                                   obrando, onIr, nota }) {
  const posibles = (transiciones && transiciones[estado]) || [];

  if (!posibles.length) {
    return (
      <p style={{ margin: "10px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
        {nota || `En ${estado} no hay más pasos: es un estado final.`}
      </p>
    );
  }

  return (
    <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap",
                  alignItems: "center" }}>
      {posibles.map(a => (
        <Btn key={a} variant="primary" disabled={obrando} onClick={() => onIr(a)}>
          {etiquetas[a] || a}
        </Btn>
      ))}
      {/* El estado actual se repite al lado de los botones a propósito: en una
          pantalla larga el encabezado queda fuera de vista justo cuando hay que
          decidir. */}
      <Chip tone="neutral" mono>desde {estado}</Chip>
    </div>
  );
}

// Una acción que exige motivo. Se pide ANTES, no después del error.
export function AccionConMotivo({ titulo, hint, etiqueta, variant = "danger",
                                  obrando, onConfirmar, extra }) {
  const [motivo, setMotivo] = useState("");
  const [abierto, setAbierto] = useState(false);

  if (!abierto) {
    return (
      <Btn variant={variant} disabled={obrando} onClick={() => setAbierto(true)}>
        {etiqueta}
      </Btn>
    );
  }

  return (
    <div style={{ display: "grid", gap: 9, minWidth: 280 }}>
      <Field label={titulo} hint={hint}>
        <input style={inp} value={motivo} disabled={obrando} autoFocus
               onChange={e => setMotivo(e.target.value)} />
      </Field>
      {extra}
      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant={variant} disabled={obrando || !motivo.trim()}
             onClick={() => onConfirmar(motivo.trim())}>
          {etiqueta}
        </Btn>
        <Btn variant="ghost" disabled={obrando}
             onClick={() => { setAbierto(false); setMotivo(""); }}>
          Cancelar
        </Btn>
      </div>
    </div>
  );
}

// El andamiaje de «abrir un documento y obrar sobre él».
//
// Centraliza lo que los tres paneles hacían distinto sin querer: qué se hace con
// el error, cuándo se recarga, y si el aviso del servidor se muestra. El tercer
// punto es el que importa: varios endpoints devuelven `aviso` —magnitud fuera de
// lo normal, pago en efectivo sobre el umbral, reglas sin confirmar— y un panel
// que no lo muestra convierte un aviso en nada.
export function useAccion({ onHecho } = {}) {
  const [obrando, setObrando] = useState(false);
  const [aviso, setAviso] = useState(null);

  async function correr(fn, exito) {
    setObrando(true); setAviso(null);
    try {
      const r = await fn();
      // El aviso del servidor manda sobre el mensaje de éxito: si el servidor
      // tiene algo que advertir, es más importante que «listo».
      setAviso({ t: r?.aviso ? "warn" : "ok", m: r?.aviso || exito });
      onHecho?.(r);
      return r;
    } catch (e) {
      // GOS-330 · LA SALIDA DEL BLOQUEO, cuando el servidor la nombra.
      //
      // Un 403 por credencial vencida trae `como_se_levanta`: cómo salir del
      // bloqueo. El propio middleware dice por qué lo manda —«un bloqueo que no
      // dice cómo se levanta se resuelve llamando al administrador, y el
      // administrador acaba desactivando el control»— y no llegaba a ninguna
      // pantalla.
      //
      // Va ACÁ, en el enganche compartido, y no en cada pantalla: lo usan
      // decenas, y repetirlo en cada una garantiza que alguna se quede sin él.
      setAviso({ t: "danger", m: e.message, salida: e.comoSeLevanta || null });
      return null;
    } finally { setObrando(false); }
  }

  const Aviso = () => aviso
    ? <Card tone={aviso.t === "ok" ? "ok" : aviso.t === "warn" ? "warn" : "danger"}
            compact style={{ marginTop: 10 }}>
        {aviso.m}
        {/* La salida va APARTE y más tenue: es lo que hay que hacer, no lo que
            pasó, y mezclarlas en una sola frase hace que se lea como un reproche
            más largo. */}
        {aviso.salida && (
          <div style={{ marginTop: 6, fontSize: 12.5, lineHeight: 1.55,
                        opacity: 0.9 }}>
            {aviso.salida}
          </div>
        )}
      </Card>
    : null;

  return { obrando, aviso, setAviso, correr, Aviso };
}

export const inputEstilo = inp;
