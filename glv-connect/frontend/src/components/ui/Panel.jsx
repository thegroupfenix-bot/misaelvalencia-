// Andamiaje de los paneles de módulo.
//
// Existe porque diez paneles necesitaban lo mismo: pedir datos, mostrar
// "cargando", mostrar el error si lo hay, mostrar el vacío si no hay nada, y
// recargar. Escrito diez veces, uno de los diez se comporta distinto; escrito
// una vez, los diez responden igual.
//
// Y hay una razón menos obvia: con el alcance por organización y el eje de
// acciones, un panel puede recibir 403 porque el cargo no tiene el módulo,
// 402 porque la organización no lo tiene contratado, o 409 porque una regla
// de negocio bloquea. Las tres son respuestas legítimas que el usuario debe
// entender, no "algo falló". Si cada panel las tradujera a su manera, el
// usuario vería tres explicaciones distintas del mismo hecho.

import React, { useState, useEffect, useCallback, useRef } from "react";
import { apiFetch } from "../../api.js";
import { Card, Btn, Chip, Empty, Stat, Table } from "./Kit.jsx";

// ─── Traducción de respuestas del servidor ───────────────────────────────────

const MENSAJES = {
  401: { titulo: "Sesión expirada", hint: "Vuelva a entrar." },
  402: { titulo: "Módulo no contratado",
         hint: "Su organización no tiene este módulo activo o su suscripción venció." },
  403: { titulo: "Sin acceso a este módulo",
         hint: "Su cargo no tiene este módulo asignado. Puede pedirlo a quien administre accesos." },
  404: { titulo: "No encontrado", hint: null },
  409: { titulo: "La operación está bloqueada",
         hint: "Falta algo para poder continuar. Abajo se detalla qué." },
};

export function explicar(error) {
  if (!error) return null;
  const base = MENSAJES[error.status];
  if (base) return { ...base, detalle: error.message };
  return { titulo: "No se pudo cargar", hint: null, detalle: error.message };
}

// ─── Carga de datos ──────────────────────────────────────────────────────────

// Pide una ruta y entrega { datos, cargando, error, recargar }.
export function useDatos(path, { auto = true } = {}) {
  const [datos, setDatos] = useState(null);
  const [cargando, setCargando] = useState(auto);
  const [error, setError] = useState(null);
  const vivo = useRef(true);

  useEffect(() => () => { vivo.current = false; }, []);

  const recargar = useCallback(async () => {
    // GOS-160 · Sin ruta, `cargando` se apaga.
    //
    // Antes salía sin tocarlo, y `cargando` arranca en verdadero: una pantalla
    // que llama `useDatos(abierto ? ruta : null)` y pinta un indicador de carga
    // sobre `cargando` lo dejaba girando PARA SIEMPRE mientras no hubiera nada
    // seleccionado, que es el estado inicial de cualquiera de esas pantallas.
    //
    // Hoy hay tres llamadores con ruta condicional y NINGUNO lee `cargando`
    // —lo comprobé antes de tocar esto—, así que la trampa estaba latente y no
    // viva. La cierro igual porque falso es el estado verdadero: sin ruta no se
    // está cargando nada.
    if (!path) { setCargando(false); return; }
    setCargando(true);
    setError(null);
    try {
      const r = await apiFetch(path);
      if (vivo.current) setDatos(r);
    } catch (e) {
      if (vivo.current) setError(e);
    } finally {
      if (vivo.current) setCargando(false);
    }
  }, [path]);

  useEffect(() => { if (auto) recargar(); }, [recargar, auto]);

  return { datos, cargando, error, recargar, setDatos };
}

// ─── Envoltura de panel ──────────────────────────────────────────────────────

export function PanelShell({ titulo, mitico, subtitulo, acciones, cargando,
                             error, vacio, children, onRecargar }) {
  const exp = explicar(error);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <header style={{ display: "flex", alignItems: "flex-start",
                       justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0, fontSize: 20, fontWeight: 650 }}>{titulo}</h2>
            {mitico && <Chip tone="info" mono>{mitico}</Chip>}
          </div>
          {subtitulo && (
            <p style={{ margin: "6px 0 0", opacity: 0.7, fontSize: 13, maxWidth: "60ch" }}>
              {subtitulo}
            </p>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {acciones}
          {onRecargar && (
            <Btn onClick={onRecargar} disabled={cargando}>
              {cargando ? "Cargando…" : "Recargar"}
            </Btn>
          )}
        </div>
      </header>

      {exp && (
        <Card tone={error?.status === 403 || error?.status === 402 ? "warn" : "danger"}>
          <strong>{exp.titulo}</strong>
          {exp.hint && <p style={{ margin: "6px 0 0", fontSize: 13 }}>{exp.hint}</p>}
          {exp.detalle && exp.detalle !== exp.titulo && (
            <p style={{ margin: "6px 0 0", fontSize: 12, opacity: 0.75 }}>{exp.detalle}</p>
          )}
        </Card>
      )}

      {!exp && cargando && !children && (
        <Card><span style={{ opacity: 0.6 }}>Cargando…</span></Card>
      )}

      {!exp && !cargando && vacio && (
        <Empty icon="○" title={vacio.title} hint={vacio.hint} />
      )}

      {!exp && children}
    </div>
  );
}

// ─── Tira de cifras ──────────────────────────────────────────────────────────

export function Cifras({ items }) {
  if (!items?.length) return null;
  return (
    <div style={{ display: "grid", gap: 12,
                  gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
      {items.map((it, i) => <Stat key={i} {...it} />)}
    </div>
  );
}

// ─── Lista de bloqueos ───────────────────────────────────────────────────────
//
// El backend devuelve `blocking` y `warnings` con código y detalle. Es el
// patrón de GOS: no advertir vagamente, decir exactamente qué falta. El panel
// lo muestra tal cual, porque el detalle ya está escrito para que lo lea una
// persona.

export function Bloqueos({ blocking = [], warnings = [] }) {
  if (!blocking.length && !warnings.length) return null;
  return (
    <div style={{ display: "grid", gap: 10 }}>
      {blocking.map((b, i) => (
        <Card key={`b${i}`} tone="danger" compact>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <Chip tone="danger" mono>bloquea</Chip>
            <div>
              <code style={{ fontSize: 12, opacity: 0.8 }}>{b.code}</code>
              <p style={{ margin: "4px 0 0", fontSize: 13 }}>{b.detail}</p>
            </div>
          </div>
        </Card>
      ))}
      {warnings.map((w, i) => (
        <Card key={`w${i}`} tone="warn" compact>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <Chip tone="warn" mono>atención</Chip>
            <div>
              <code style={{ fontSize: 12, opacity: 0.8 }}>{w.code}</code>
              <p style={{ margin: "4px 0 0", fontSize: 13 }}>{w.detail}</p>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

// ─── Tabla desde una lista de objetos ────────────────────────────────────────
//
// `cols` es [[clave, encabezado, formato?], ...]. El formato recibe el valor y
// la fila, para poder mostrar una moneda o un estado con color.

export function Lista({ filas, cols, vacio, onFila }) {
  if (!filas?.length) {
    return <Empty icon="○" title={vacio?.title || "Sin registros"} hint={vacio?.hint} />;
  }
  return (
    <Table head={cols.map(([, h]) => h)}>
      {filas.map((f, i) => (
        <tr key={f.id ?? i}
            onClick={onFila ? () => onFila(f) : undefined}
            style={onFila ? { cursor: "pointer" } : undefined}>
          {cols.map(([k, , fmt], j) => (
            <td key={j}>{fmt ? fmt(f[k], f) : (f[k] ?? "—")}</td>
          ))}
        </tr>
      ))}
    </Table>
  );
}

// ─── Formatos ────────────────────────────────────────────────────────────────

export const fmtMoneda = (v, fila) => {
  if (v == null || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  const moneda = fila?.currency || fila?.moneda || "";
  // Dos decimales siempre: un importe sin centavos invita a pensar que es
  // redondo cuando no lo es.
  return `${n.toLocaleString("es-CO", { minimumFractionDigits: 2,
                                        maximumFractionDigits: 2 })}${moneda ? ` ${moneda}` : ""}`;
};

export const fmtFecha = (v) => (v ? String(v).slice(0, 10) : "—");

export const fmtNum = (v, _f, dec = 2) =>
  v == null ? "—" : Number(v).toLocaleString("es-CO", { maximumFractionDigits: dec });

const TONO_ESTADO = {
  ABIERTA: "info", CERRADA: "ok", ACTIVA: "ok", ACTIVO: "ok", VIGENTE: "ok",
  SUSPENDIDA: "warn", SUSPENDIDO: "warn", EN_TRAMITE: "warn", PENDIENTE: "warn",
  VENCIDO: "danger", ANULADA: "danger", FAILED: "danger", RECHAZADO: "danger",
};

export const fmtEstado = (v) =>
  v ? <Chip tone={TONO_ESTADO[v] || "neutral"} mono>{v}</Chip> : "—";

// ─── Módulo sin panel todavía ────────────────────────────────────────────────
//
// El menú se genera de los módulos asignados al cargo, así que un módulo
// registrado aparece aunque su panel no exista. Antes de esto, pulsarlo dejaba
// la pantalla en blanco: una puerta que se ve y no abre, sin explicación.
//
// Esta vista no es un relleno: es la diferencia entre "el sistema está roto" y
// "esto todavía no está construido". Y como el menú es dinámico, cubre también
// los módulos que se registren en el futuro antes de tener panel.

export function ModuloSinPanel({ code, nombre }) {
  return (
    <PanelShell
      titulo={nombre || code}
      subtitulo="Este módulo existe en el sistema y su cargo tiene acceso, pero su pantalla todavía no está construida."
    >
      <Card tone="warn">
        <strong>En construcción</strong>
        <p style={{ margin: "8px 0 0", fontSize: 13 }}>
          La lógica de este módulo ya funciona en el servidor y está probada. Lo que
          falta es la pantalla. Mientras tanto no hay nada que ver aquí, y eso es
          esperado: no es una falla.
        </p>
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: 0.7 }}>
          Código del módulo: <code>{code}</code>
        </p>
      </Card>
    </PanelShell>
  );
}

// ─── GOS-112 · LA PANTALLA QUE EL ROL NIEGA, EXPLICADA ──────────────────────
//
// Lo encontró el auditor de uso real, y es el mismo defecto que `ModuloSinPanel`
// cerró para los módulos sin pantalla, vivo en el otro camino: TRECE vistas
// tienen panel —así que el respaldo de «en construcción» no aplica— y están
// además condicionadas a un conjunto de ROLES en el navegador.
//
// Cuando el cargo tiene el módulo concedido y el rol no está en ese conjunto,
// la vista no pinta NADA: ni el panel, ni una explicación. El menú muestra la
// entrada —se genera de los módulos del cargo— y pulsarla deja la pantalla en
// blanco. Una puerta que se ve y no abre, otra vez.
//
// LO QUE ESTE COMPONENTE NO HACE, Y ES A PROPÓSITO
//
// No abre nada. El sistema tiene DOS ejes —el aditivo del servidor, por módulo
// y acción, y este conjunto de roles del navegador— y quitar el segundo
// expondría paneles cuya ruta puede no estar acotada con el mismo criterio.
// Eso es un trabajo aparte, anotado en docs/COLA_DE_TRABAJO.md.
//
// Lo que hace es decir la verdad: que el acceso existe, que su rol no alcanza,
// y QUÉ PEDIR. Un usuario que entiende por qué no entra pide lo correcto; uno
// que ve una pantalla en blanco reporta que el sistema está roto.
export function SinAcceso({ code, nombre, rol, pide }) {
  return (
    <PanelShell
      titulo={nombre || code}
      subtitulo="Su cargo tiene este módulo, pero su rol no alcanza para esta pantalla."
    >
      <Card tone="warn">
        <strong>Acceso insuficiente para esta pantalla</strong>
        <p style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.55 }}>
          Esta pantalla no se abre con el rol <code>{rol || "sin rol"}</code>.
          No es una falla del sistema y no hay nada roto: es un permiso que no
          tiene.
        </p>
        {pide && (
          <p style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.55 }}>
            Para abrirla hace falta {pide}. Pídalo a quien administra los
            accesos, citando el código del módulo.
          </p>
        )}
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: 0.7 }}>
          Código del módulo: <code>{code}</code>
        </p>
      </Card>
    </PanelShell>
  );
}
