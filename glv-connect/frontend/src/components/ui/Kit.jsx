// Kit visual de GOS. Piezas compartidas por todos los módulos para que la
// aplicación se vea y se comporte igual en todas partes.
//
// Los colores salen de variables CSS definidas en theme.css, así que el modo
// oscuro funciona sin que ningún componente lo sepa.

export const LEVEL_TONE = { CRITICO: "danger", ALTO: "warn", MEDIO: "info", BAJO: "neutral" };

const TONES = {
  neutral: { bg: "var(--chip-bg)",     fg: "var(--chip-fg)",     bd: "var(--line)" },
  ok:      { bg: "var(--ok-bg)",       fg: "var(--ok-fg)",       bd: "var(--ok-bd)" },
  warn:    { bg: "var(--warn-bg)",     fg: "var(--warn-fg)",     bd: "var(--warn-bd)" },
  danger:  { bg: "var(--danger-bg)",   fg: "var(--danger-fg)",   bd: "var(--danger-bd)" },
  info:    { bg: "var(--info-bg)",     fg: "var(--info-fg)",     bd: "var(--info-bd)" },
};
export const tone = (t) => TONES[t] || TONES.neutral;

export function Card({ children, tone: t = "surface", compact, style, ...rest }) {
  const accent = t !== "surface" ? tone(t) : null;
  return (
    <section {...rest} style={{
      background: "var(--surface)",
      border: `1px solid ${accent ? accent.bd : "var(--line)"}`,
      borderLeft: accent ? `3px solid ${accent.fg}` : `1px solid var(--line)`,
      borderRadius: 10,
      padding: compact ? "10px 13px" : "15px 17px",
      boxShadow: "var(--shadow-sm)",
      ...style,
    }}>{children}</section>
  );
}

export function Btn({ children, variant = "default", disabled, style, ...rest }) {
  const V = {
    default: { bg: "var(--surface)", fg: "var(--fg)",      bd: "var(--line)" },
    // GOS-411 · El texto va del TOKEN, no escrito a mano. Los dos fondos
    // voltean con el tema y `#fff` no: en oscuro el acento se vuelve azul CLARO
    // --blanco encima, 3,23:1-- y el peligro, rojo CLARO --2,77:1, y ese es el
    // boton de borrar--. El par fondo/texto voltea junto o no voltea ninguno.
    // Con los tokens: 14,22 y 5,80 el primario; 6,47 y 6,77 el de peligro.
    primary: { bg: "var(--accent)",  fg: "var(--accent-fg)", bd: "var(--accent)" },
    danger:  { bg: "var(--danger-fg)", fg: "var(--on-danger)", bd: "var(--danger-fg)" },
    ghost:   { bg: "transparent",    fg: "var(--muted)",    bd: "transparent" },
  }[variant] || {};
  return (
    <button {...rest} disabled={disabled} style={{
      padding: "7px 14px",
      fontSize: 13.5,
      fontWeight: 500,
      fontFamily: "inherit",
      color: V.fg,
      background: V.bg,
      border: `1px solid ${V.bd}`,
      borderRadius: 7,
      cursor: disabled ? "not-allowed" : "pointer",
      opacity: disabled ? .5 : 1,
      boxShadow: variant === "primary" ? "var(--shadow-sm)" : "none",
      transition: "filter .15s, transform .08s",
      ...style,
    }}
      onMouseDown={e => { if (!disabled) e.currentTarget.style.transform = "translateY(1px)"; }}
      onMouseUp={e => { e.currentTarget.style.transform = "none"; }}
      onMouseLeave={e => { e.currentTarget.style.transform = "none"; }}
    >{children}</button>
  );
}

// GOS-479 · `title` pasa al elemento. Antes se descartaba en silencio: una
// pantalla le pasaba una explicación al distintivo y no aparecía en ninguna
// parte. Un prop que no hace nada es peor que no tenerlo, porque quien lo
// escribe cree que explicó algo.
//
// El texto del distintivo tiene que bastar por sí solo de todos modos: en una
// pantalla táctil no hay dónde posar el puntero, así que `title` AMPLÍA y no
// SUSTITUYE.
export function Chip({ children, tone: t = "neutral", mono, title, ...rest }) {
  const c = tone(t);
  return (
    <span {...rest} title={title} style={{
      display: "inline-block",
      padding: "2px 8px",
      fontSize: mono ? 11 : 11.5,
      fontWeight: 550,
      fontFamily: mono ? "ui-monospace, SFMono-Regular, Menlo, monospace" : "inherit",
      color: c.fg,
      background: c.bg,
      border: `1px solid ${c.bd}`,
      borderRadius: 99,
      whiteSpace: "nowrap",
      lineHeight: 1.6,
    }}>{children}</span>
  );
}

export function Field({ label, hint, children, style, ...rest }) {
  return (
    <label {...rest} style={{ display: "block", fontSize: 12.5, ...style }}>
      <span style={{ display: "block", marginBottom: 4, color: "var(--muted)", fontWeight: 500 }}>
        {label}
      </span>
      {children}
      {hint && <span style={{ display: "block", marginTop: 3, fontSize: 11.5, color: "var(--muted)" }}>{hint}</span>}
    </label>
  );
}

export function Table({ head, children }) {
  return (
    <div style={{
      overflowX: "auto",
      border: "1px solid var(--line)",
      borderRadius: 10,
      background: "var(--surface)",
      boxShadow: "var(--shadow-sm)",
    }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13.5 }}>
        <thead>
          <tr>
            {head.map(h => (
              <th key={h} align="left" style={{
                padding: "10px 13px",
                fontSize: 11.5,
                fontWeight: 650,
                letterSpacing: ".04em",
                textTransform: "uppercase",
                color: "var(--muted)",
                background: "var(--surface-alt)",
                borderBottom: "1px solid var(--line)",
                whiteSpace: "nowrap",
              }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
      <style>{`
        tbody tr { border-bottom: 1px solid var(--line-soft); }
        tbody tr:last-child { border-bottom: none; }
        tbody td { padding: 11px 13px; vertical-align: top; }
        tbody tr:hover { background: var(--surface-alt); }
      `}</style>
    </div>
  );
}

export function Empty({ icon = "○", title, hint, ...rest }) {
  return (
    <div {...rest} style={{
      padding: "40px 20px",
      textAlign: "center",
      border: "1px dashed var(--line)",
      borderRadius: 10,
      background: "var(--surface-alt)",
    }}>
      <div style={{ fontSize: 26, opacity: .35, marginBottom: 8 }} aria-hidden>{icon}</div>
      <div style={{ fontSize: 14, fontWeight: 550, marginBottom: 3 }}>{title}</div>
      {hint && <div style={{ fontSize: 12.5, color: "var(--muted)", maxWidth: 380, margin: "0 auto", lineHeight: 1.55 }}>{hint}</div>}
    </div>
  );
}

// ─── GOS-111 · UN FALLO NO SE MUESTRA COMO «NO HAY NADA» ────────────────────
//
// Lo encontró el auditor de uso real, y el caso que lo destapó es el peor
// posible: `GET /receptions` respondía 500 el 100 % de las veces —un nombre de
// campo equivocado en el servicio— y la pantalla de actas de recibo lo mostraba
// como «Sin actas todavía».
//
// Así que quien acababa de registrar un acta —el documento con el que se cierra
// una entrega y se mide el faltante— abría la lista y veía que no había nada. La
// conclusión razonable es que el acta se perdió, y la siguiente acción es
// volver a registrarla.
//
// Un error que la pantalla traduce a «no hay datos» es PEOR que un error
// visible: el visible se reporta, éste se interpreta mal. Y es exactamente lo
// que el dueño pidió que no pasara cuando dijo que ninguna pantalla puede
// quedar en blanco ni mentir sobre lo que hay.
//
// `useDatos` ya devolvía `error` y siete pantallas no lo leían. Esto es el
// componente que lo dice, para que no haya que escribirlo siete veces.
export function Fallo({ error, que = "estos datos", onRecargar, ...rest }) {
  if (!error) return null;
  const detalle = error?.message || String(error || "");
  return (
    <div {...rest} role="alert" style={{
      padding: "16px 18px",
      // GOS-413 · `--danger` NO EXISTE. Esto funcionaba solo por el respaldo
      // `#b4232a`, que es fijo y no voltea; y el dia que alguien defina
      // `--danger` la tarjeta cambiaria sola. Los tokens que si existen son
      // `--danger-bg` y `--danger-bd`, y ademas voltean con el tema.
      border: "1px solid var(--danger-bd)",
      borderRadius: 10,
      background: "var(--danger-bg)",
    }}>
      <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>
        No se pudieron cargar {que}
      </div>
      <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.55 }}>
        Esto <strong>no significa que no haya datos</strong>: significa que la
        consulta falló. No vuelva a registrar lo que ya registró.
        {detalle && <> El servidor dijo: <code>{detalle}</code>.</>}
      </div>
      {onRecargar && (
        <div style={{ marginTop: 10 }}>
          <Btn kind="ghost" onClick={onRecargar}>Reintentar</Btn>
        </div>
      )}
    </div>
  );
}

// Indicador para tableros: número grande con su comparación.
export function Stat({ label, value, unit, delta, tone: t = "neutral", hint }) {
  const c = tone(t);
  return (
    <Card compact style={{ minWidth: 140 }}>
      <div style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 500, marginBottom: 4 }}>{label}</div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
        <span style={{ fontSize: 25, fontWeight: 650, letterSpacing: "-.025em", lineHeight: 1.1 }}>
          {value}
        </span>
        {unit && <span style={{ fontSize: 12.5, color: "var(--muted)" }}>{unit}</span>}
      </div>
      {delta && <div style={{ marginTop: 5 }}><Chip tone={t}>{delta}</Chip></div>}
      {hint && <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>{hint}</div>}
    </Card>
  );
}
