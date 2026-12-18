// GOS-471 · La auditoría de accesos, que el sistema grababa y nadie podía leer.
//
// DOS FUENTES, Y LAS DOS LO DICEN EN SUS PROPIOS COMENTARIOS.
//
// `GET /access/eje-permisos` sirve `permissionAxisReport()`. El comentario de
// su ruta dice: «`registrarEje` escribe en `permission_axis_usage` en CADA
// decisión de `requirePermOrLevel`, en veinticuatro archivos de ruta, y el
// esquema dice de esa tabla: es la única forma de saber qué se rompe al cerrar
// la puerta del nivel. El insumo se acumulaba y no se podía leer sin abrir la
// base a mano. Que es lo mismo que no recogerlo».
//
// `GET /access/negaciones-de-alcance` sirve `recentDenials()`: quién intentó
// leer datos de otra empresa del grupo. Su comentario dice: «el registro se
// acumulaba y no se podía consultar, que es lo mismo que no tenerlo».
//
// O sea: una sesión anterior construyó las rutas EXACTAMENTE para arreglar «el
// dato se acumula y nadie lo ve», y después no construyó la pantalla. El dato
// siguió sin verse.
//
// ─── POR QUÉ IMPORTA CADA UNA ──────────────────────────────────────────────
//
// EL EJE DE PERMISOS es la medición de qué decide cada puerta. Una fila
// `SOLO_LEGADO` quiere decir que ese permiso se está concediendo por NIVEL y no
// por función: el día que se cierre la puerta del nivel, eso se rompe. Una
// `SOLO_FUNCION` es lo contrario. Y `migrables` son las que ya se deciden por
// las dos vías en todos sus casos, así que el nivel se les puede quitar sin
// romper nada. Sin esta pantalla, cerrar el eje de permisos es a ciegas.
//
// LAS NEGACIONES DE ALCANCE son intentos de cruzar la frontera entre las tres
// empresas del grupo. No son un error del sistema: son el registro de que la
// frontera hizo su trabajo. Lo que importa es el PATRÓN —la misma persona, el
// mismo día, contra la misma empresa— y eso solo se ve en una lista.
//
// ─── LO QUE NO HACE, Y HAY QUE DECIRLO ─────────────────────────────────────
//
// Las negaciones piden ser OPERADOR DE PLATAFORMA, y hoy ningún usuario lo es
// —medido: cero de ocho, es la pregunta P58—. O sea que esa mitad de la
// pantalla no la va a ver nadie hasta que el dueño conceda esa marca. Se
// construye igual: el dato existe, y el día que haya operador la pantalla ya
// está. Lo que no se hace es inventar quién debe tenerla.
//
// Cada mitad se pide APARTE y su 403 no rompe a la otra: tienen guardas
// distintas —nivel 75 una, operador de plataforma la otra— y quien tenga una
// sola tiene que poder usar esa.
import { useState, useEffect } from "react";
import { Card, Btn, Chip, Empty, Table } from "./ui/Kit.jsx";
import { apiFetch } from "../api.js";

const fecha = (s) => {
  if (!s) return "—";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? String(s) : d.toLocaleString("es-CO");
};

// Qué significa cada veredicto del eje, en palabras. Sin esto la tabla muestra
// «SOLO_LEGADO» y quien la lea tiene que ir a buscar qué quiere decir.
const QUE_ES = {
  SOLO_LEGADO: "solo el nivel: si se cierra la puerta del nivel, esto se rompe",
  SOLO_FUNCION: "solo la función: el nivel ya no interviene",
  AMBOS: "las dos vías coinciden",
};
const TONO = { SOLO_LEGADO: "danger", SOLO_FUNCION: "ok", AMBOS: "info" };

// Un gancho propio y no `useDatos` porque acá el 403 NO es un fallo: es el caso
// normal para quien no tiene la guarda de esa mitad. `useDatos` lo pintaría
// como error.
function usarFuente(ruta) {
  const [datos, setDatos] = useState(null);
  const [estado, setEstado] = useState("cargando");

  useEffect(() => {
    let vivo = true;
    apiFetch(ruta)
      .then(r => { if (vivo) { setDatos(r); setEstado("ok"); } })
      .catch(e => { if (vivo) setEstado(e?.status === 403 ? "sin-permiso" : "error"); });
    return () => { vivo = false; };
  }, [ruta]);

  return { datos, estado };
}

function EjeDePermisos() {
  const { datos, estado } = usarFuente("/access/eje-permisos");

  if (estado === "cargando") {
    return <Card><span style={{ opacity: 0.6, fontSize: 13 }}>Cargando el eje…</span></Card>;
  }
  if (estado === "sin-permiso") {
    return (
      <Card tone="surface">
        <strong>Eje de permisos</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13 }}>
          Esta medición pide nivel de dirección. No es un error: es la puerta
          haciendo su trabajo.
        </p>
      </Card>
    );
  }
  if (estado === "error") {
    return <Card tone="danger">No se pudo leer el eje de permisos.</Card>;
  }

  const filas = datos?.filas ?? [];
  const soloLegado = datos?.soloLegado ?? [];
  const migrables = datos?.migrables ?? [];

  return (
    <Card>
      <strong>Eje de permisos · qué decide cada puerta</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
        Se graba en cada decisión de permiso, en veinticuatro archivos de ruta.
        Es la única forma de saber qué se rompe al cerrar la puerta del nivel.
      </p>

      <div style={{ display: "flex", gap: 9, flexWrap: "wrap", marginBottom: 12 }}>
        <Chip tone={soloLegado.length ? "danger" : "ok"}>
          {soloLegado.length} dependen solo del nivel
        </Chip>
        <Chip tone="ok">{migrables.length} se pueden migrar sin romper nada</Chip>
        <Chip tone="neutral">{filas.length} combinaciones medidas</Chip>
      </div>

      {/* LO QUE DEPENDE SOLO DEL NIVEL VA ARRIBA Y APARTE: es la lista de lo que
          se rompería, y es la única que hay que mirar antes de cerrar el eje.
          Mezclada entre cien filas no sirve de nada. */}
      {soloLegado.length > 0 && (
        <div style={{ marginBottom: 12, padding: "10px 13px", borderRadius: 9,
                      background: "var(--danger-bg)", border: "1px solid var(--line)" }}>
          <strong style={{ fontSize: 13 }}>
            Esto se rompe si se cierra la puerta del nivel
          </strong>
          <div style={{ marginTop: 7, display: "grid", gap: 4 }}>
            {soloLegado.map((f, i) => (
              <div key={i} style={{ fontSize: 12.5, display: "flex", gap: 8,
                                    flexWrap: "wrap" }}>
                <span style={{ fontFamily: "var(--font-mono)" }}>
                  {f.module_code}.{f.action}
                </span>
                <span style={{ color: "var(--muted)" }}>
                  {f.role} · por {f.legacy_rule} · {f.hits} veces
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {migrables.length > 0 && (
        <div style={{ marginBottom: 12, fontSize: 12.5 }}>
          <strong>Listas para quitarles el nivel:</strong>{" "}
          {migrables.map((k, i) => (
            <span key={i} style={{ fontFamily: "var(--font-mono)",
                                   background: "var(--chip-bg)",
                                   color: "var(--chip-fg)", padding: "1px 6px",
                                   borderRadius: 4, marginRight: 5 }}>{k}</span>
          ))}
        </div>
      )}

      {filas.length === 0
        ? <Empty icon="∅" title="Sin mediciones todavía"
                 hint="La tabla se llena sola a medida que la gente usa el sistema." />
        : (
          <Table head={["Módulo.acción", "Rol", "Decidió", "Qué significa", "Veces", "Último"]}>
            {filas.map((f, i) => (
              <tr key={i}>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                  {f.module_code}.{f.action}
                </td>
                <td style={{ fontSize: 12.5 }}>{f.role}</td>
                <td><Chip tone={TONO[f.decided_by] || "neutral"}>{f.decided_by}</Chip></td>
                <td style={{ fontSize: 12 }}>{QUE_ES[f.decided_by] || "—"}</td>
                <td style={{ textAlign: "right" }}>{f.hits}</td>
                <td style={{ fontSize: 12 }}>{fecha(f.last_seen)}</td>
              </tr>
            ))}
          </Table>
        )}
    </Card>
  );
}

function NegacionesDeAlcance() {
  const { datos, estado } = usarFuente("/access/negaciones-de-alcance?limit=100");

  if (estado === "cargando") {
    return <Card><span style={{ opacity: 0.6, fontSize: 13 }}>Cargando negaciones…</span></Card>;
  }
  if (estado === "sin-permiso") {
    return (
      <Card tone="surface">
        <strong>Intentos de cruzar entre empresas</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13 }}>
          Este registro pide ser operador de plataforma, que es la marca que
          cruza las tres empresas del grupo. Hoy no la tiene nadie: quién debe
          tenerla es decisión del dueño.
        </p>
      </Card>
    );
  }
  if (estado === "error") {
    return <Card tone="danger">No se pudieron leer las negaciones de alcance.</Card>;
  }

  const neg = datos?.negaciones ?? [];

  return (
    <Card>
      <strong>Intentos de cruzar entre empresas</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
        Cada fila es la frontera haciendo su trabajo, no un error. Lo que hay que
        mirar es el <strong>patrón</strong>: la misma persona, el mismo día,
        contra la misma empresa.
      </p>

      {neg.length === 0
        ? <Empty icon="✓" title="Sin intentos registrados"
                 hint="Nadie ha pedido datos de una empresa que no es la suya." />
        : (
          <Table head={["Cuándo", "Quién", "Su empresa", "Pidió de", "Qué", "Motivo"]}>
            {neg.map(n => (
              <tr key={n.id}>
                <td style={{ fontSize: 12 }}>{fecha(n.occurred_at)}</td>
                <td style={{ fontSize: 12.5 }}>{n.username || `#${n.user_id}`}</td>
                <td style={{ textAlign: "center" }}>{n.user_org_id ?? "—"}</td>
                <td style={{ textAlign: "center" }}>{n.target_org_id ?? "—"}</td>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                  {n.entity}{n.entity_id != null ? ` #${n.entity_id}` : ""}
                </td>
                <td style={{ fontSize: 12 }}>{n.reason || "—"}</td>
              </tr>
            ))}
          </Table>
        )}
    </Card>
  );
}

export function AuditoriaDeAccesos() {
  const [cual, setCual] = useState("eje");

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {[["eje", "Eje de permisos"], ["alcance", "Cruces entre empresas"]].map(([k, t]) => (
          <Btn key={k} variant={cual === k ? "primary" : "default"}
               onClick={() => setCual(k)}>{t}</Btn>
        ))}
      </div>
      {cual === "eje" ? <EjeDePermisos /> : <NegacionesDeAlcance />}
    </div>
  );
}

export default AuditoriaDeAccesos;
