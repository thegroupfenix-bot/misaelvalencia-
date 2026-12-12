// GOS-214 · Qué presta un muelle y qué hay que contratar aparte.
//
// QUÉ CUBRE
//
//   GET  /tariffs/terminals
//   GET  /tariffs/service-chain
//   POST /tariffs/terminals/:id/coverage
//
// POR QUÉ EXISTE
//
// `POST /terminals/:id/coverage` compara lo que el terminal presta contra la
// cadena de servicios de una operación —descargue, porteo, almacenaje, ensacado,
// cargue a camión, transporte interno, báscula— y dice **qué falta**. Estaba sin
// pantalla, así que la pregunta que se hace antes de elegir dónde atracar no se
// podía hacer: lo que el muelle no presta hay que contratarlo aparte, y
// descubrirlo con el buque atracado cuesta tiempo de muelle.
//
// Es una CONSULTA que viaja por POST porque lleva cuerpo —la lista de servicios
// que esta operación necesita—, así que no escribe nada.
//
// LO QUE LA PANTALLA DICE Y QUE NO ES OBVIO
//
// 1 · LA CADENA LA SIRVE EL SERVIDOR. Es la misma lista contra la que compara;
//     copiada acá se separaría de ella, y un eslabón nuevo no se vería como
//     faltante.
//
// 2 · SIN ELEGIR NADA, SE COMPARAN LOS OBLIGATORIOS. Es lo que el servidor hace
//     por omisión, y es la respuesta útil: un terminal que no descarga o no
//     carga a camión no sirve para ninguna operación.
//
// 3 · «NO LO PRESTA» NO ES «NO SE PUEDE». Lo que falta se contrata aparte, y por
//     eso el aviso dice qué contratar en vez de pintar el terminal como
//     inservible.

import { useState } from "react";
import { Card, Btn, Chip, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

export default function CoberturaDeMuelle() {
  const terminales = useDatos("/tariffs/terminals");
  const cadena = useDatos("/tariffs/service-chain");
  const [elegidos, setElegidos] = useState([]);
  const [resultado, setResultado] = useState(null);
  const { obrando, correr, Aviso } = useAccion();

  if (terminales.error) {
    return <Fallo error={terminales.error} que="los muelles"
             onRecargar={terminales.recargar} />;
  }

  const lista = terminales.datos?.terminals ?? [];
  const servicios = cadena.datos?.chain ?? [];

  function alternar(code) {
    setElegidos(x => x.includes(code) ? x.filter(c => c !== code) : [...x, code]);
    setResultado(null);
  }

  async function consultar(terminal) {
    const r = await correr(() => apiFetch(
      `/tariffs/terminals/${terminal.id}/coverage`,
      { method: "POST",
        // Vacío = los obligatorios, que es lo que el servidor hace por
        // omisión. Mandar una lista vacía diría «no necesito nada» y
        // contestaría que todo está cubierto.
        body: { needed: elegidos.length ? elegidos : null } }),
      // Un mensaje de verdad: `correr` pinta el aviso con lo que se le pase, y
      // pasarle `null` dejaría una franja verde vacía —que es peor que no
      // mostrar nada, porque parece que algo falló al escribirla—.
      "Cobertura consultada.");
    if (r) setResultado({ ...r, terminal_nombre: terminal.name });
  }

  return (
    <Card>
      <strong>Qué presta cada muelle</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Lo que el muelle no presta <strong>hay que contratarlo aparte</strong>, y
        descubrirlo con el buque atracado cuesta tiempo de muelle. Sin elegir
        nada se comparan los <strong>obligatorios</strong>.
      </p>

      {servicios.length === 0 ? (
        <p style={{ fontSize: 12.5, color: "var(--muted)" }}>
          Cargando la cadena de servicios del servidor…
        </p>
      ) : (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {servicios.map(s => (
            <Btn key={s.code}
              variant={elegidos.includes(s.code) ? "primary" : "default"}
              disabled={obrando}
              onClick={() => alternar(s.code)}>
              {s.name}{s.required ? " *" : ""}
            </Btn>
          ))}
          {elegidos.length > 0 && (
            <Btn variant="ghost" disabled={obrando}
              onClick={() => { setElegidos([]); setResultado(null); }}>
              Volver a los obligatorios
            </Btn>
          )}
        </div>
      )}
      <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
        * obligatorio en cualquier operación. La lista la sirve el servidor: es
        la misma contra la que compara.
      </p>

      {lista.length === 0 ? (
        <div style={{ marginTop: 12 }}><Empty title="Sin muelles registrados" /></div>
      ) : (
        <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
          {lista.map(t => (
            <div key={t.id} style={{ display: "flex", gap: 8, flexWrap: "wrap",
                                     alignItems: "center",
                                     border: "1px solid var(--line)",
                                     borderRadius: 8, padding: "8px 11px" }}>
              <strong style={{ fontSize: 13 }}>{t.name}</strong>
              <Chip tone="neutral">{t.port_code}</Chip>
              {t.operator && (
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  {t.operator}
                </span>
              )}
              <div style={{ marginLeft: "auto" }}>
                <Btn disabled={obrando} onClick={() => consultar(t)}>
                  Ver qué falta
                </Btn>
              </div>
            </div>
          ))}
        </div>
      )}
      <Aviso />

      {resultado && (
        <Card compact
          tone={resultado.fully_covered ? "ok" : "warn"}
          style={{ marginTop: 12 }}>
          <strong style={{ fontSize: 13 }}>
            {resultado.terminal?.name || resultado.terminal_nombre}
          </strong>
          {resultado.fully_covered ? (
            <p style={{ margin: "6px 0 0", fontSize: 12.5 }}>
              Presta todo lo que esta operación necesita.
            </p>
          ) : (
            <>
              <p style={{ margin: "6px 0 8px", fontSize: 12.5 }}>
                {resultado.warning}
              </p>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {(resultado.gaps ?? []).map(g => (
                  <Chip key={g.code} tone={g.required ? "danger" : "warn"}>
                    falta: {g.name}{g.required ? " (obligatorio)" : ""}
                  </Chip>
                ))}
              </div>
            </>
          )}
          {(resultado.covered ?? []).length > 0 && (
            <div style={{ marginTop: 8, display: "flex", gap: 6,
                          flexWrap: "wrap" }}>
              {resultado.covered.map(c => (
                <Chip key={c.code} tone="ok">{c.name}</Chip>
              ))}
            </div>
          )}
          <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
            Lo que falta <strong>se contrata aparte</strong>: «no lo presta» no
            es «no se puede».
          </p>
        </Card>
      )}
    </Card>
  );
}
