// Paneles de los diez módulos que tenían backend y no tenían pantalla.
//
// La auditoría del 2026-12-07 encontró que diez módulos con esquema, lógica y
// pruebas no se podían usar: el menú los mostraba —se genera de los módulos
// asignados al cargo— y pulsarlos dejaba la pantalla en blanco.
//
// Cada panel entra por donde el usuario entra: primero las cifras que se miran
// de un vistazo desde el móvil, después el detalle. No al revés.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { ConfirmacionEnLinea, AvisoEnLinea } from "./ConfirmacionEnLinea.jsx";
import CosteoDeOperacion from "./CosteoDeOperacion.jsx";
import {
  PanelShell, Cifras, Lista, Bloqueos, useDatos,
  fmtMoneda, fmtFecha, fmtNum, fmtEstado,
} from "./ui/Panel.jsx";
// GOS-154 · `descargarArchivo` y no `apiFetch`: un CSV no se puede leer con
// `res.json()`, que es donde termina `apiFetch`.
import { apiFetch, descargarArchivo } from "../api.js";
import { AccionesDeEstado, AccionConMotivo, useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { CeldaDeFirma } from "./Firmas.jsx";
// GOS-58 · Los dos pendientes de SST que tenían aviso y no tenían pantalla.
import { PendientesSst } from "./PendientesSst.jsx";
import { Sst } from "./Sst.jsx";
import { Tarifas } from "./Tarifas.jsx";
import { Autoridad } from "./Autoridad.jsx";
import { Ganaderia } from "./Ganaderia.jsx";
import { TorreDeControl } from "./TorreDeControl.jsx";
import { ExportacionCarne } from "./ExportacionCarne.jsx";
import { AlcanceDeDatos } from "./AlcanceDeDatos.jsx";
import Agro from "./Agro.jsx";
import PreviaDeFactura from "./PreviaDeFactura.jsx";
import Gobernanza from "./Gobernanza.jsx";
import LegalizarAnticipo from "./LegalizarAnticipo.jsx";
import RastroDelViaje from "./RastroDelViaje.jsx";
import Indicadores from "./Indicadores.jsx";
import Capacitaciones from "./Capacitaciones.jsx";
import SistemaDeGestion from "./SistemaDeGestion.jsx";
import ColaRndc from "./ColaRndc.jsx";
import CoberturaDeMuelle from "./CoberturaDeMuelle.jsx";
import PlanDelRecorrido, { Corredores } from "./PlanDelRecorrido.jsx";
import VersionesDeDocumento from "./VersionesDeDocumento.jsx";
import { Credenciales } from "./Credenciales.jsx";
// GOS-58 · Las auditorías aparecían solo como un número en la tira de cifras,
// sin forma de abrir ninguna ni de responder su lista de verificación.
import { ListaDeVerificacion } from "./ListaDeVerificacion.jsx";
import { CalendarioFestivos } from "./CalendarioFestivos.jsx";
import { ActaDeRecibo } from "./ActaDeRecibo.jsx";
// GOS-123 · La remisión: el documento que viaja CON la carga.
import { Remision } from "./Remision.jsx";

// ─────────────────────────────────────────────────────────────────────────────
// ARIADNA — Centro de Operación
// ─────────────────────────────────────────────────────────────────────────────

// ─── GOS-314 · ABRIR UNA OPERACIÓN ──────────────────────────────────────────
//
// EL HUECO QUE ESTO CIERRA
//
// La aplicación podía, sobre una operación: adjuntar evidencia, avanzar de etapa
// y cerrarla. Las tres necesitan una operación QUE YA EXISTA. Y abrirla no lo
// llamaba ninguna pantalla, así que la columna vertebral del sistema era
// inalcanzable: cada etapa de la cadena cuelga de una operación que nadie podía
// crear sin pegarle a la API a mano.
//
// Misma clase de hueco que GOS-208 (recibir mercancía sin su lectura) y GOS-207
// (la factura sin su XML): dos piezas bien escritas y nada que las conecte.
//
// LO QUE LA PANTALLA HACE Y QUE NO ES OBVIO
//
// 1 · LOS TIPOS VIENEN DEL SERVIDOR. `open()` rechaza un tipo fuera de su lista
//     cerrada; una copia escrita acá se desfasaría el día que el servicio
//     agregue uno, y el formulario ofrecería algo que el servidor rechaza.
//
// 2 · LA UNIDAD ES UN CAMPO PROPIO, no un texto pegado a la cantidad. La otra
//     mitad del defecto original de magnitud era una cantidad en kilos con la
//     unidad en toneladas: sin unidad aparte no hay contra qué comparar.
//
// 3 · LA CANTIDAD SE ADVIERTE ANTES DE ENVIAR. El servicio rechaza «15.000»
//     por AMBIGUA —puede ser quince mil o quince con tres decimales— y hace
//     bien en no elegir. Pero si la pantalla no lo dice, el rechazo llega como
//     un código y parece una falla del sistema.
//
// 4 · EL AVISO DE MAGNITUD SE MUESTRA AL ABRIR. Hasta hoy solo se guardaba en
//     auditoría, que sirve para explicar lo que pasó y no para evitarlo.
// GOS-520 · Las opciones de país del esqueleto. Fuera del componente —no
// dentro— porque un componente declarado en el render se remonta en cada tecla
// y destruye el campo, que es el defecto que GOS-516 cerró y que una detectora
// ahora vigila.
//
// `null` mientras carga y `[]` si falló se distinguen a propósito: un
// desplegable vacío y mudo hace pensar que no hay países.
function opcionesDePaisSpine(paises) {
  if (paises === null || paises === undefined) {
    return <option value="">Cargando países…</option>;
  }
  const lista = Array.isArray(paises) ? paises : (paises.countries || []);
  if (!lista.length) {
    return <option value="">No se pudo cargar el catálogo de países</option>;
  }
  return [
    // El país es OPCIONAL en el esqueleto: no toda operación tiene los dos
    // lados desde el principio, así que «sin definir» tiene que poder elegirse.
    <option key="" value="">— sin definir —</option>,
    ...lista.map((c) => (
      <option key={c.code} value={c.code}>{c.name_es || c.name}</option>
    )),
  ];
}

function AbrirOperacion({ onAbierta }) {
  const tipos = useDatos("/operations-spine/kinds");
  // ─── GOS-520 · LOS PAÍSES, DEL CATÁLOGO ───────────────────────────────────
  //
  // Esto era un campo de TEXTO LIBRE para origen y destino. «Qatar», «QA»,
  // «qatar» y «Katar» entraban como cuatro países distintos, y ninguno servía
  // para nada: lo que conecta un destino con sus requisitos sanitarios es el
  // catálogo, y un texto escrito a mano no está en él.
  //
  // Desde GOS-520 el servicio los valida, así que sin desplegable la pantalla
  // solo produciría rechazos. Las dos mitades van juntas o ninguna sirve: es
  // la misma corrección que GOS-517 hizo en la cotización.
  const paises = useDatos("/clients/catalog/countries");
  const [abriendo, setAbriendo] = useState(false);
  const [f, setF] = useState({ operationKind: "", clientName: "", product: "",
                               quantity: "", uom: "", originCountry: "",
                               destinationCountry: "", incoterm: "" });
  const [res, setRes] = useState(null);
  const [obrando, setObrando] = useState(false);

  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }));
  const lista = tipos.datos?.operation_kinds ?? [];

  // La misma regla que el servicio: un separador de miles con tres dígitos
  // detrás no se puede distinguir de un decimal. Se advierte, no se corrige:
  // corregirlo por cuenta propia sería elegir por quien escribe.
  const cantidadAmbigua = /^\d{1,3}([.,]\d{3})+$/.test(String(f.quantity).trim());

  async function abrir() {
    setObrando(true); setRes(null);
    try {
      const r = await apiFetch("/operations-spine", { method: "POST", body: {
        operationKind: f.operationKind, clientName: f.clientName.trim(),
        product: f.product.trim() || undefined,
        quantity: f.quantity.trim() || undefined,
        uom: f.uom.trim() || undefined,
        originCountry: f.originCountry.trim() || undefined,
        destinationCountry: f.destinationCountry.trim() || undefined,
        incoterm: f.incoterm.trim() || undefined } });
      setRes(r);
      if (r?.ok) {
        setF({ operationKind: "", clientName: "", product: "", quantity: "",
               uom: "", originCountry: "", destinationCountry: "", incoterm: "" });
        onAbierta?.();
      }
    } catch (e) { setRes({ ok: false, error: e.message }); }
    finally { setObrando(false); }
  }

  if (!abriendo) {
    return (
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div>
            <strong>Abrir una operación</strong>
            <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
              Es el identificador del que cuelga todo lo demás: compras,
              logística, aduana, entrega y cierre.
            </p>
          </div>
          <Btn variant="primary" onClick={() => setAbriendo(true)}>Abrir</Btn>
        </div>
      </Card>
    );
  }

  return (
    <Card>
      <strong>Abrir una operación</strong>
      {tipos.error && (
        <div style={{ marginTop: 8 }}>
          <Fallo error={tipos.error} que="los tipos de operación"
                 onRecargar={tipos.recargar} />
        </div>
      )}
      <div style={{ marginTop: 12, display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <Field label="Tipo *" hint="La lista la define el servidor.">
          <select style={inputEstilo} value={f.operationKind} disabled={obrando}
                  onChange={set("operationKind")}>
            <option value="">Elija…</option>
            {lista.map(k => <option key={k} value={k}>{k.replace(/_/g, " ")}</option>)}
          </select>
        </Field>
        <Field label="Cliente *">
          <input style={inputEstilo} value={f.clientName} disabled={obrando}
                 onChange={set("clientName")} />
        </Field>
        <Field label="Producto">
          <input style={inputEstilo} value={f.product} disabled={obrando}
                 onChange={set("product")} />
        </Field>
        <Field label="Cantidad"
               hint="Sin separador de miles: «15000», no «15.000».">
          <input style={inputEstilo} value={f.quantity} disabled={obrando}
                 onChange={set("quantity")} />
        </Field>
        <Field label="Unidad"
               hint="KG, TM, CAJAS… Va aparte de la cantidad a propósito.">
          <input style={inputEstilo} value={f.uom} disabled={obrando}
                 onChange={set("uom")} />
        </Field>
        {/* GOS-520 · Del catálogo, no texto libre: el servicio los valida y un
            país escrito a mano no está en él. */}
        <Field label="Origen">
          <select style={inputEstilo} value={f.originCountry} data-origen
                  disabled={obrando} onChange={set("originCountry")}>
            {opcionesDePaisSpine(paises.datos)}
          </select>
        </Field>
        <Field label="Destino">
          <select style={inputEstilo} value={f.destinationCountry} data-destino
                  disabled={obrando} onChange={set("destinationCountry")}>
            {opcionesDePaisSpine(paises.datos)}
          </select>
        </Field>
        <Field label="Incoterm"><input style={inputEstilo} value={f.incoterm}
               disabled={obrando} onChange={set("incoterm")} /></Field>
      </div>

      {/* La advertencia llega ANTES de enviar. El servidor rechaza la cantidad
          ambigua y hace bien; lo que no puede es que el rechazo parezca una
          falla del sistema. */}
      {cantidadAmbigua && (
        <p style={{ margin: "10px 0 0", fontSize: 12.5, lineHeight: 1.55,
                    color: "var(--warn-fg)" }}>
          «{f.quantity}» es <strong>ambigua</strong>: puede ser{" "}
          {String(f.quantity).replace(/[.,]/g, "")} o{" "}
          {String(f.quantity).replace(/[.,]/g, m => m === "." ? "." : ".")} con
          decimales. El servidor la va a rechazar en vez de elegir por usted.
          Escríbala sin separador de miles.
        </p>
      )}

      <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
        <Btn variant="primary"
             disabled={obrando || !f.operationKind || !f.clientName.trim()
                       || cantidadAmbigua}
             onClick={abrir}>Abrir operación</Btn>
        <Btn variant="ghost" disabled={obrando}
             onClick={() => { setAbriendo(false); setRes(null); }}>Cancelar</Btn>
      </div>

      {res && !res.ok && (
        <Card tone="danger" compact style={{ marginTop: 12 }}>
          {res.detail || res.error || "No se pudo abrir."}
        </Card>
      )}

      {res?.ok && (
        <Card tone="ok" compact style={{ marginTop: 12 }}>
          <strong>Operación {res.operation_code} abierta</strong>
          {/* EL AVISO DE MAGNITUD, que hasta hoy solo iba a auditoría. Compara
              contra la historia de ESTA empresa: las cantidades de otra no son
              referencia, y decirlo por el aviso delataría sus volúmenes. */}
          {/* `{tipo, mensaje}`, LEÍDO DEL SERVICIO. Mi primera versión puso
              `w.mensaje || w.message || w.tipo`: un respaldo sobre un nombre
              inventado ESCONDE el error en vez de evitarlo — si el nombre
              fuera otro, se pintaría el tipo en vez del mensaje y nadie
              sabría que el texto se perdió. */}
          {(res.warnings ?? []).map((w, i) => (
            <p key={i} style={{ margin: "6px 0 0", fontSize: 12.5,
                                lineHeight: 1.55, color: "var(--warn-fg)" }}>
              {w.mensaje}
            </p>
          ))}
        </Card>
      )}
    </Card>
  );
}

export function OperationSpinePanel() {
  const pano = useDatos("/operations-spine/overview");
  const lista = useDatos("/operations-spine/?limit=100");
  const [abierta, setAbierta] = useState(null);

  const ops = lista.datos?.operations ?? [];
  // El campo que marca el bloqueo es `blocked`, no `can_advance`. Se verificó
  // contra la respuesta real del servicio: una captura de pantalla mostró
  // "0 trabadas" con dos operaciones bloqueadas, porque la condición nunca se
  // cumplía. Una prueba unitaria del panel no lo habría visto.
  const trabadas = (pano.datos?.operations ?? []).filter(o => o.blocked);

  return (
    <PanelShell
      titulo="Centro de Operación" mitico="ARIADNA"
      subtitulo="El hilo que une comercial, compras, logística, aduana, entrega y cierre bajo un identificador común. Una operación no avanza si le falta una evidencia obligatoria."
      cargando={pano.cargando || lista.cargando}
      error={pano.error || lista.error}
      onRecargar={() => { pano.recargar(); lista.recargar(); }}
    >
      <Cifras items={[
        { label: "Operaciones abiertas", value: ops.filter(o => o.status === "ABIERTA").length },
        { label: "Trabadas sin evidencia", value: trabadas.length,
          tone: trabadas.length ? "warn" : "ok",
          hint: trabadas.length ? "No pueden avanzar de etapa" : "Ninguna trabada" },
        { label: "Cerradas", value: ops.filter(o => o.status === "CERRADA").length, tone: "ok" },
        { label: "Total", value: lista.datos?.total ?? ops.length },
      ]} />

      <AbrirOperacion onAbierta={() => { pano.recargar(); lista.recargar(); }} />

      {trabadas.length > 0 && (
        <Card tone="warn">
          <strong>Operaciones que no pueden avanzar</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
            A cada una le falta evidencia obligatoria de su etapa actual.
          </p>
          <Lista
            filas={trabadas}
            cols={[
              ["operation_code", "Código"],
              ["client_name", "Cliente"],
              ["stage", "Etapa"],
              ["missing", "Falta", (v) => Array.isArray(v) ? v.join(" · ") : (v ?? "—")],
              ["days_open", "Días abierta", (v) => v ?? "—"],
            ]}
          />
        </Card>
      )}

      <Card>
        <strong>Todas las operaciones</strong>
        <div style={{ marginTop: 10 }}>
          <Lista
            filas={ops}
            onFila={(f) => setAbierta(f.id)}
            cols={[
              ["operation_code", "Código"],
              ["client_name", "Cliente"],
              ["product", "Producto"],
              ["quantity", "Cantidad", (v, f) => v == null ? "—" : `${fmtNum(v)} ${f.uom || ""}`],
              ["origin_country", "Origen"],
              ["destination_country", "Destino"],
              ["stage", "Etapa"],
              ["status", "Estado", fmtEstado],
            ]}
            vacio={{ title: "Sin operaciones",
                     hint: "Las operaciones abiertas aparecerán aquí." }}
          />
        </div>
      </Card>

      {abierta && <Expediente id={abierta} onCerrar={() => setAbierta(null)}
                              onCambio={() => { pano.recargar(); lista.recargar(); }} />}
    </PanelShell>
  );
}

// GOS-43 · El expediente se podía VER y no se podía mover.
//
// Avanzar de etapa, aportar evidencia y cerrar existían por API desde el
// principio. La operación se abría desde la pantalla y después quedaba inmóvil:
// había que pedirle a alguien que la moviera por otro medio, que es exactamente
// lo que el dueño quiere evitar —«evita que envíen documentos por mail todo el
// tiempo»—.
function Expediente({ id, onCerrar, onCambio }) {
  const { datos, cargando, error, recargar } = useDatos(`/operations-spine/${id}/dossier`);
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { recargar(); onCambio?.(); } });

  if (cargando) return <Card><span style={{ opacity: 0.6 }}>Cargando expediente…</span></Card>;
  if (error) return <Card tone="danger">{error.message}</Card>;
  if (!datos) return null;

  const { operation, stages = [], evidence = [], links = [] } = datos;
  const faltan = evidence.filter(e => e.mandatory && !e.provided);
  const cerrada = operation?.status === "CERRADA";

  return (
    <Card tone="surface">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <strong>Expediente {operation?.operation_code}</strong>
        <Btn onClick={onCerrar}>Cerrar detalle</Btn>
      </div>

      <Aviso />

      <Cifras items={[
        { label: "Avance", value: datos.progress_pct ?? 0, unit: "%" },
        { label: "Evidencia obligatoria", value: `${datos.mandatory_provided ?? 0}/${datos.mandatory_total ?? 0}` },
        { label: "Piezas vinculadas", value: links.length },
      ]} />

      {/* GOS-491 · El costeo. Hasta ahora la etapa COSTOS avanzaba con una
          casilla de evidencia; acá está el costo de verdad, con su costo por
          unidad. Un expediente cerrado no se edita, así que el costeo tampoco. */}
      <div style={{ marginTop: 14 }}>
        <CosteoDeOperacion operationId={operation?.id ?? id} puedeEditar={!cerrada} />
      </div>

      {/* LO QUE FALTA, PRIMERO Y CON SU BOTÓN.
          La etapa no avanza sin su evidencia obligatoria. Mostrar «Avanzar» sin
          decir qué falta hace que la persona lo pulse y reciba un error que el
          sistema ya sabía: la lista de lo que falta ya venía en la respuesta. */}
      {!cerrada && faltan.length > 0 && (
        <Card tone="warn" compact style={{ marginTop: 12 }}>
          <strong style={{ fontSize: 13 }}>Falta esto para avanzar</strong>
          <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
            {faltan.map(e => (
              <div key={e.id ?? `${e.stage_code}-${e.evidence_kind}`}
                   style={{ display: "flex", justifyContent: "space-between",
                            alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12.5 }}>
                  {e.name}{" "}
                  <span style={{ color: "var(--muted)" }}>({e.stage_code})</span>
                </span>
                <Btn disabled={obrando}
                     onClick={() => correr(
                       () => apiFetch(`/operations-spine/${id}/evidence`, { method: "POST",
                         body: { stageCode: e.stage_code, evidenceKind: e.evidence_kind } }),
                       `${e.name}: aportada.`)}>
                  Aportar
                </Btn>
              </div>
            ))}
          </div>
        </Card>
      )}

      {!cerrada && (
        <div style={{ marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap",
                      alignItems: "center" }}>
          <Btn variant="primary" disabled={obrando || faltan.length > 0}
               onClick={() => correr(
                 () => apiFetch(`/operations-spine/${id}/advance`, { method: "POST" }),
                 "Avanzó de etapa.")}>
            Avanzar de etapa
          </Btn>
          {operation?.stage === "CIERRE" && (
            <Btn variant="primary" disabled={obrando}
                 onClick={() => correr(
                   () => apiFetch(`/operations-spine/${id}/close`, { method: "POST" }),
                   "Expediente cerrado.")}>
              Cerrar el expediente
            </Btn>
          )}
          {/* El servidor impide que quien abrió la operación la cierre: el margen
              necesita revisión independiente. Se dice acá para que el 403 no
              parezca una falla del sistema. */}
          <span style={{ fontSize: 12, color: "var(--muted)" }}>
            Quien abrió la operación no puede cerrarla.
          </span>
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        <strong style={{ fontSize: 13 }}>Las ocho etapas</strong>
        <Lista
          filas={stages}
          cols={[
            ["sequence", "#"],
            ["name", "Etapa"],
            ["status", "Estado", fmtEstado],
            ["due_date", "Plazo", fmtFecha],
            ["completed_at", "Completada", fmtFecha],
          ]}
        />
      </div>

      <div style={{ marginTop: 12 }}>
        <strong style={{ fontSize: 13 }}>Evidencia</strong>
        <Lista
          filas={evidence}
          cols={[
            ["stage_code", "Etapa"],
            ["name", "Documento"],
            ["mandatory", "Obligatoria", (v) => v ? <Chip tone="warn" mono>sí</Chip> : "no"],
            ["provided", "Aportada", (v) => v ? <Chip tone="ok" mono>sí</Chip> : <Chip tone="danger" mono>no</Chip>],
          ]}
        />
      </div>

      {links.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <strong style={{ fontSize: 13 }}>Lo que produjo cada módulo</strong>
          <Lista filas={links}
            cols={[["module_code", "Módulo"], ["entity", "Pieza"],
                   ["reference", "Referencia"], ["linked_at", "Vinculado", fmtFecha]]} />
        </div>
      )}
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// HÉRCULES — Exportación de carnes
// ─────────────────────────────────────────────────────────────────────────────

export function MeatExportPanel() {
  const resumen = useDatos("/meat-export/catalog/summary");
  const [especie, setEspecie] = useState("");
  const cat = useDatos(`/meat-export/catalog${especie ? `?species=${especie}` : ""}`);
  const plantas = useDatos("/meat-export/plants");

  const [consulta, setConsulta] = useState({ destination: "", species: "", productCode: "", marbling: "" });
  const [verif, setVerif] = useState(null);
  const [verificando, setVerificando] = useState(false);

  async function verificar() {
    setVerificando(true);
    try {
      const q = new URLSearchParams(
        Object.entries(consulta).filter(([, v]) => v !== "")).toString();
      setVerif(await apiFetch(`/meat-export/precheck?${q}`));
    } catch (e) {
      setVerif({ ok: false, blocking: [{ code: "ERROR", detail: e.message }] });
    } finally {
      setVerificando(false);
    }
  }

  const especies = (resumen.datos?.summary ?? []).map(s => s.species);

  return (
    <PanelShell
      titulo="Exportación de Carnes" mitico="HÉRCULES"
      subtitulo="Cortes de bovino, bufalino, ovino, porcino y pollo. La certificación depende del destino: halal y kosher se certifican por lote, el registro GACC de China se verifica antes de cotizar porque tarda meses."
      cargando={resumen.cargando}
      error={resumen.error}
      onRecargar={() => { resumen.recargar(); cat.recargar(); plantas.recargar(); }}
    >
      <Cifras items={(resumen.datos?.summary ?? []).map(s => ({
        label: s.species, value: s.total,
        hint: `${s.cortes} cortes · ${s.menudencias} menudencias`,
      }))} />

      <Card tone="info">
        <strong>¿Se puede cotizar este destino?</strong>
        <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
          Verifica antes de ofrecer. Para China comprueba el registro de la planta;
          para destinos árabes dice qué certificación hará falta en el lote.
        </p>
        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
          <Field label="Destino (ISO)">
            <input value={consulta.destination} placeholder="SA, AE, CN…"
              onChange={e => setConsulta(c => ({ ...c, destination: e.target.value.toUpperCase() }))} />
          </Field>
          <Field label="Especie">
            <select value={consulta.species}
              onChange={e => setConsulta(c => ({ ...c, species: e.target.value }))}>
              <option value="">—</option>
              {especies.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="Producto (opcional)">
            <input value={consulta.productCode} placeholder="WAG_LOMO_ANCHO"
              onChange={e => setConsulta(c => ({ ...c, productCode: e.target.value.toUpperCase() }))} />
          </Field>
          <Field label="Marmoleo" hint="Solo wagyu, escala BMS">
            <input value={consulta.marbling} inputMode="numeric"
              onChange={e => setConsulta(c => ({ ...c, marbling: e.target.value }))} />
          </Field>
        </div>
        <div style={{ marginTop: 10 }}>
          <Btn variant="primary" onClick={verificar}
               disabled={verificando || !consulta.destination}>
            {verificando ? "Verificando…" : "Verificar"}
          </Btn>
        </div>

        {verif && (
          <div style={{ marginTop: 12 }}>
            {verif.ok
              ? <Card tone="ok" compact><strong>Se puede cotizar.</strong></Card>
              : <Card tone="danger" compact><strong>No se puede cotizar todavía.</strong></Card>}
            <div style={{ marginTop: 10 }}>
              <Bloqueos blocking={verif.blocking} warnings={verif.warnings} />
            </div>
            {verif.pending_at_lot?.length > 0 && (
              <Card tone="info" compact style={{ marginTop: 10 }}>
                <strong>Pendiente de conseguir en el lote</strong>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 13 }}>
                  {verif.pending_at_lot.map((p, i) => <li key={i}>{p.detail}</li>)}
                </ul>
              </Card>
            )}
          </div>
        )}
      </Card>

      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <strong>Catálogo</strong>
          <select value={especie} onChange={e => setEspecie(e.target.value)}>
            <option value="">Todas las especies</option>
            {especies.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div style={{ marginTop: 10 }}>
          <Lista
            filas={cat.datos?.products ?? []}
            cols={[
              ["code", "Código"],
              ["name_es", "Producto"],
              ["species", "Especie"],
              ["presentation", "Presentación"],
              ["bone", "Hueso"],
              ["thermal", "Cadena"],
              ["breed_line", "Línea", (v, f) => v === "WAGYU"
                ? <Chip tone="warn" mono>{`WAGYU ${f.marbling_scale} ≥ ${f.marbling_min}`}</Chip>
                : (v || "—")],
              ["hs_verified", "Subpartida", (v, f) =>
                <span title={v ? "Verificada" : "Del Sistema Armonizado, sin confrontar con el arancel"}>
                  {f.thermal === "REFRIGERADO" ? f.hs_chilled : f.hs_frozen}
                  {!v && <Chip tone="warn" mono>sin verificar</Chip>}
                </span>],
            ]}
          />
        </div>
      </Card>

      <Card>
        <strong>Plantas registradas</strong>
        <div style={{ marginTop: 10 }}>
          <Lista
            filas={plantas.datos?.plants ?? []}
            cols={[
              ["plant_code", "Planta"],
              ["plant_name", "Nombre"],
              ["scheme_code", "Esquema"],
              ["destination_country", "Destino", (v) => v === "*" ? "cualquiera" : (v || "—")],
              ["registration_number", "Registro"],
              ["status", "Estado", fmtEstado],
              ["valid_until", "Vence", fmtFecha],
            ]}
            vacio={{ title: "Sin plantas registradas",
                     hint: "Sin registro GACC no hay embarque posible a China." }}
          />
        </div>
      </Card>

      {/* GOS-172 · Lo que este panel no podía hacer: VERIFICAR, CARGAR Y LIBERAR.
          Leía el catálogo, los requisitos por destino y el estado de las
          plantas. Los tres endpoints que deciden si el contenedor sale no
          tenían pantalla: cargar el certificado del lote, verificar el embarque
          y liberarlo.
          La liberación contesta «no» por DOS razones distintas —falta un papel,
          o lo certificó quien quiere liberarlo—, y la pantalla las separa:
          confundirlas manda a buscar un papel cuando lo que hace falta es otra
          persona. */}
      <ExportacionCarne />
    </PanelShell>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// HERMES — Facturación electrónica
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// HERMES — Facturación Electrónica
//
// GOS-43 · Este panel era una pantalla de SOLO LECTURA sobre el módulo con más
// backend del sistema: emitir, numerar, transitar los doce estados, registrar la
// respuesta del proveedor, notas crédito y débito con todo su control de
// integridad. Nada de eso tenía dónde hacerse clic.
//
// El dueño lo dijo: «todavía hay muchos módulos sin botones y sin funciones».
//
// LAS TRANSICIONES LAS DA EL SERVIDOR, NO ESTE ARCHIVO
//
// Son doce estados. Una copia de las transiciones acá se desfasa en la primera
// semana, y entonces la pantalla ofrece un botón que el servidor rechaza — que
// es peor que no ofrecerlo, porque enseña que el sistema falla.
// ─────────────────────────────────────────────────────────────────────────────

// Nombres de estado en palabras. El código del estado sirve para el servidor;
// «ACEPTADA_TACITA» no le dice nada a quien factura.
const FE_PASO = {
  NUMERADO: "Numerar", ENVIANDO: "Enviar al proveedor",
  EN_VALIDACION: "Marcar en validación", ACEPTADA_DIAN: "Aceptada por la DIAN",
  RECHAZADA_DIAN: "Rechazada por la DIAN", ERROR_TRANSPORTE: "Error de transporte",
  NOTIFICADA: "Notificada al cliente", ACUSADA: "Acusada por el cliente",
  ACEPTADA_TACITA: "Aceptación tácita", ACEPTADA_EXPRESA: "Aceptación expresa",
  RECLAMADA: "Reclamada por el cliente", DESCARTADO: "Descartar",
};

function FeDocumento({ id, maquina, onCambio, onCerrar }) {
  const d = useDatos(`/einvoicing/${id}`);
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => { d.recargar(); onCambio?.(); } });
  const [numeroProveedor, setNumeroProveedor] = useState("");
  const [cufe, setCufe] = useState("");
  // GOS-207 · El respaldo del documento: el XML firmado, su PDF y el acuse.
  const [xmlFirmado, setXmlFirmado] = useState("");
  const [pdfRef, setPdfRef] = useState("");
  const [respuesta, setRespuesta] = useState("");

  const doc = d.datos?.document;
  if (d.cargando) return <Card><span style={{ opacity: .6 }}>Cargando…</span></Card>;
  if (!doc) return <Card tone="danger">No se encontró el documento.</Card>;

  const integridad = d.datos.integridad;
  const proveedorNumera = maquina?.modo_numeracion !== "PROPIA";

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <strong>{doc.full_number || `(sin numerar) #${doc.id}`}</strong>
          <Chip tone="info">{doc.doc_type}</Chip>
          <Chip tone={doc.status?.startsWith("ACEPTADA") ? "ok"
                    : doc.status?.startsWith("RECHAZADA") ? "danger" : "neutral"}>
            {doc.status}
          </Chip>
        </div>
        <Btn variant="ghost" onClick={onCerrar}>Cerrar</Btn>
      </div>

      {/* GOS-134 · El régimen del emisor, cuando la empresa no está en Colombia.
          Va ARRIBA de todo y no escondido: una factura de Miami lleva estados de
          la DIAN, así que PARECE transmitida, y quien la entrega al cliente
          tiene que verlo ANTES de entregarla. */}
      {d.datos.aviso_regimen && (
        <Card tone="warn" compact style={{ marginTop: 12 }}>
          <strong>Esta empresa no factura ante la DIAN</strong>
          <div style={{ marginTop: 4, fontSize: 13 }}>{d.datos.aviso_regimen}</div>
        </Card>
      )}

      <Aviso />

      {/* La integridad del contenido se muestra siempre. Existe para esto: un
          documento alterado después de emitirse se descubre acá o no se
          descubre. */}
      {integridad && integridad.cuadra === false && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <strong>El contenido cambió después de emitirse.</strong>
          <p style={{ margin: "5px 0 0", fontSize: 12.5 }}>{integridad.detail}</p>
        </Card>
      )}
      {integridad && integridad.cuadra === null && (
        <Card tone="warn" compact style={{ marginTop: 10 }}>
          <span style={{ fontSize: 12.5 }}>{integridad.detail}</span>
        </Card>
      )}

      <div style={{ marginTop: 12, display: "grid", gap: 4, fontSize: 13.5 }}>
        {[["Cliente", doc.client_name], ["NIT", doc.client_nit],
          ["Fecha de emisión", fmtFecha(doc.issue_date)],
          // GOS-93 · Las dos fechas se muestran con su nombre completo y por
          // separado. Antes había una sola, llamada «Fecha», y ahora son dos
          // con reglas opuestas: la de emisión es siempre el día de la venta,
          // la de vencimiento es el plazo acordado y vive en el futuro. Una
          // etiqueta que dice «Fecha» a secas es la que hace que alguien
          // escriba el plazo en la casilla equivocada.
          //
          // No se marca «vencida» cuando la fecha ya pasó: GOS no sabe si la
          // factura se pagó, y llamar vencida a una factura pagada es afirmar
          // algo que no se midió.
          ["Vence", fmtFecha(doc.due_date)], ["Moneda", doc.currency],
          ["Tasa", doc.exchange_rate], ["Base", fmtMoneda(doc.subtotal)],
          ["Impuestos", fmtMoneda(doc.taxes)],
          ["Retenciones", fmtMoneda(doc.withholdings)],
          ["Total", fmtMoneda(doc.total)], ["CUFE", doc.cufe],
          ["Corrige el documento", doc.references_id],
          ["Motivo de la corrección", doc.reference_reason]]
          .filter(([, v]) => v !== null && v !== undefined && v !== "")
          .map(([k, v]) => (
            <div key={k} style={{ display: "flex", gap: 10,
                                  borderBottom: "1px solid var(--line)", padding: "4px 0" }}>
              <span style={{ minWidth: 170, color: "var(--muted)", fontSize: 12 }}>{k}</span>
              <span style={{ wordBreak: "break-word" }}>{String(v)}</span>
            </div>
          ))}
      </div>

      {(d.datos.lines ?? []).length > 0 && (
        <div style={{ marginTop: 12 }}>
          <Lista filas={d.datos.lines}
            cols={[["description", "Qué"], ["quantity", "Cantidad"], ["uom", "Unidad"],
                   ["unit_price", "Precio", fmtMoneda], ["tax_rate", "IVA %"],
                   ["line_total", "Total", fmtMoneda]]} />
        </div>
      )}

      {/* EL NÚMERO DEL PROVEEDOR.
          El dueño decidió contratar un proveedor ya licenciado ante la DIAN, así
          que GOS no numera: registra el número que devuelve su API. Ese camino
          existía en el servicio y NO TENÍA RUTA ni botón — en el modo de
          producción no había forma de numerar un documento. */}
      {proveedorNumera && doc.status === "BORRADOR" && (
        <Card tone="info" compact style={{ marginTop: 14 }}>
          <strong style={{ fontSize: 13 }}>Número del proveedor</strong>
          <p style={{ margin: "5px 0 9px", fontSize: 12.5 }}>
            GOS no numera: el consecutivo lo asigna el proveedor tecnológico
            licenciado. Pegue acá el número que devolvió su API.
          </p>
          <div style={{ display: "grid", gap: 8,
                        gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
            <Field label="Número completo *">
              <input style={inputEstilo} value={numeroProveedor} disabled={obrando}
                     onChange={e => setNumeroProveedor(e.target.value)}
                     placeholder="SETP990000001" />
            </Field>
            <Field label="CUFE" hint="El que devolvió el proveedor, si lo trae.">
              <input style={inputEstilo} value={cufe} disabled={obrando}
                     onChange={e => setCufe(e.target.value)} />
            </Field>
          </div>
          <div style={{ marginTop: 9 }}>
            <Btn variant="primary" disabled={obrando || !numeroProveedor.trim()}
                 onClick={() => correr(
                   () => apiFetch(`/einvoicing/${id}/provider-number`, { method: "POST",
                     body: { full_number: numeroProveedor.trim(), cufe: cufe || null } }),
                   "Número del proveedor registrado.")}>
              Registrar el número
            </Btn>
          </div>
        </Card>
      )}

      {/* ─── GOS-207 · NUMERAR CON LA NUMERACIÓN PROPIA ──────────────────────
          La otra mitad del bloque de arriba. `POST /:id/number` existía sin
          pantalla, y el botón NO se ofrece siempre a propósito: con la
          numeración en PROVEEDOR —que es el modo que el dueño eligió— el
          servidor se NIEGA a numerar, así que un botón visible sería un botón
          que contesta «acá no se numera». Aparece solo cuando el modo es
          PROPIA, que es cuando hace algo. */}
      {!proveedorNumera && doc.status === "BORRADOR" && (
        <Card tone="info" compact style={{ marginTop: 14 }}>
          <strong style={{ fontSize: 13 }}>Numeración propia</strong>
          <p style={{ margin: "5px 0 9px", fontSize: 12.5 }}>
            Este sistema está configurado para numerar con su propia resolución.
            El consecutivo se reserva y se asigna en la misma operación: o las
            dos cosas, o ninguna.
          </p>
          <Btn variant="primary" disabled={obrando}
               onClick={() => correr(
                 () => apiFetch(`/einvoicing/${id}/number`, { method: "POST" }),
                 "Documento numerado.")}>
            Numerar con la resolución
          </Btn>
        </Card>
      )}

      {/* ─── GOS-207 · EL XML FIRMADO, QUE ES LA FACTURA ──────────────────────
          `POST /:id/files` existía sin pantalla: el XML firmado —que ES la
          factura ante la DIAN; el PDF es la copia legible— no se podía guardar
          desde el sistema. Un documento emitido sin su XML guardado tiene la
          factura allá y el respaldo en ninguna parte. */}
      <Card tone={d.datos.sin_xml && doc.status !== "BORRADOR" ? "warn" : "surface"}
            compact style={{ marginTop: 14 }}>
        <strong style={{ fontSize: 13 }}>Respaldo del documento</strong>
        {d.datos.archivos ? (
          <div style={{ marginTop: 6, fontSize: 12.5, display: "grid", gap: 3 }}>
            <div>XML firmado guardado el {d.datos.archivos.stored_at}
              {d.datos.archivos.xml_bytes
                ? ` · ${fmtNum(d.datos.archivos.xml_bytes)} bytes` : ""}</div>
            <div style={{ color: "var(--muted)", wordBreak: "break-all" }}>
              Huella SHA-256: {d.datos.archivos.xml_sha256}
            </div>
            {d.datos.archivos.pdf_ref &&
              <div>PDF: {d.datos.archivos.pdf_ref}</div>}
            <div style={{ color: "var(--muted)" }}>
              {d.datos.archivos.tiene_respuesta
                ? "Con la respuesta de la DIAN guardada."
                : "Sin la respuesta de la DIAN: el XML está, el acuse no."}
            </div>
          </div>
        ) : (
          <p style={{ margin: "5px 0 9px", fontSize: 12.5 }}>
            {doc.status === "BORRADOR"
              ? "Todavía no hay XML firmado, y es lo normal en un borrador: el XML lo devuelve el proveedor al emitir."
              : "Este documento NO tiene su XML firmado guardado. La factura existe ante la DIAN y el respaldo no está de este lado."}
          </p>
        )}
        <div style={{ marginTop: 9, display: "grid", gap: 8,
                      gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
          <Field label="XML firmado *"
                 hint="El que devolvió el proveedor. Es la factura.">
            <textarea style={{ ...inputEstilo, minHeight: 70, fontFamily: "monospace",
                               fontSize: 11 }}
                      value={xmlFirmado} disabled={obrando}
                      onChange={e => setXmlFirmado(e.target.value)} />
          </Field>
          <Field label="Referencia del PDF" hint="Dónde quedó la copia legible.">
            <input style={inputEstilo} value={pdfRef} disabled={obrando}
                   onChange={e => setPdfRef(e.target.value)} />
          </Field>
          <Field label="Respuesta de la DIAN"
                 hint="El ApplicationResponse, si el proveedor lo trae.">
            <textarea style={{ ...inputEstilo, minHeight: 70, fontFamily: "monospace",
                               fontSize: 11 }}
                      value={respuesta} disabled={obrando}
                      onChange={e => setRespuesta(e.target.value)} />
          </Field>
        </div>
        <div style={{ marginTop: 9 }}>
          <Btn variant="primary" disabled={obrando || !xmlFirmado.trim()}
               onClick={() => correr(
                 () => apiFetch(`/einvoicing/${id}/files`, { method: "POST",
                   body: { xmlSigned: xmlFirmado, pdfRef: pdfRef.trim() || null,
                           appResponse: respuesta.trim() || null } }),
                 "Respaldo guardado. La huella del XML queda calculada.")}>
            {d.datos.archivos ? "Reemplazar el respaldo" : "Guardar el respaldo"}
          </Btn>
          {d.datos.archivos && (
            <p style={{ margin: "6px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
              Guardar otra vez REEMPLAZA el XML y su huella. El anterior no
              queda: si el proveedor reenvió un XML corregido, es lo que se
              quiere; si no, se pierde el que respaldaba lo emitido.
            </p>
          )}
        </div>
      </Card>

      <AccionesDeEstado estado={doc.status} transiciones={maquina?.transiciones}
        etiquetas={FE_PASO} obrando={obrando}
        nota={`El documento está ${doc.status} y de ahí no se sale. No existe un ` +
              `estado anulado por diseño: un documento emitido se corrige con una ` +
              `nota crédito que lo referencia, nunca se borra.`}
        onIr={(a) => correr(
          () => apiFetch(`/einvoicing/${id}/transition`, { method: "POST",
            body: { toStatus: a } }),
          `Pasó a ${FE_PASO[a] || a}.`)} />

      {(d.datos.events ?? []).length > 0 && (
        <div style={{ marginTop: 16 }}>
          <strong style={{ fontSize: 13 }}>Historia</strong>
          <div style={{ marginTop: 6, display: "grid", gap: 3 }}>
            {d.datos.events.map(e => (
              <div key={e.id} style={{ fontSize: 12, color: "var(--muted)" }}>
                {e.event_kind}
                {e.from_status ? ` · ${e.from_status} → ${e.to_status}` : ""}
                {` · ${e.occurred_at || e.created_at || ""}`}
                {e.detail ? ` · ${e.detail}` : ""}
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

// ─── GOS-94 · La contingencia de facturación ─────────────────────────────────
//
// > «Excepción por contingencia: solo con falla tecnológica comprobada, 48
// >  horas calendario después de restablecido el servicio.» (respuesta 17)
//
// POR QUÉ ESTO TIENE PANTALLA Y NO SOLO API
//
// Una contingencia se declara CUANDO LA FALLA ESTÁ PASANDO: la API del
// proveedor devuelve 503 y hay facturas del día esperando. Ese es el peor
// momento para pedirle a alguien que arme una llamada a un endpoint, y si no
// se declara en ese momento, después hay que reconstruirla de memoria, que es
// justo lo que la palabra «comprobada» impide.
//
// Y la mitad que de verdad hace falta ver es la de abajo: QUÉ QUEDÓ SIN
// TRANSMITIR y cuántas horas faltan. Pasado el plazo ya no hay nada que hacer
// salvo responder por ello, así que una contingencia sin esta lista sería un
// registro que nadie lee.
function FeContingencias({ onCambio }) {
  const abiertas = useDatos("/einvoicing/contingencies?open=1");
  const pend = useDatos("/einvoicing/contingencies/pending");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { abiertas.recargar(); pend.recargar(); onCambio?.(); } });
  // Que contingencia se esta confirmando. Sube al componente y NO vive en la
  // celda: la confirmacion tiene que dibujarse FUERA de la tabla, porque en
  // telefono la tabla se desplaza dentro de su propio contenedor --GOS-388-- y
  // adentro arrastraria la confirmacion fuera de la pantalla, que es exactamente
  // el defecto que GOS-390 vino a cubrir en la vista comercial.
  const [restablecer, setRestablecer] = useState(null);
  const [clase, setClase] = useState("PROVEEDOR");
  const [evidencia, setEvidencia] = useState("");

  const vivas = abiertas.datos?.contingencies ?? [];
  const pendientes = pend.datos?.pendientes ?? [];

  return (
    <Card>
      <strong>Contingencia de facturación</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        La factura se transmite el mismo día en que ocurre la venta. La única
        excepción es una falla tecnológica comprobada, y da 48 horas calendario
        contadas <strong>desde que el servicio se restablece</strong>, no desde que
        se cae.
      </p>

      <Aviso />

      {/* Lo pendiente va ARRIBA del formulario: es lo que hay que ver sin
          buscarlo. Declarar es una acción puntual; esto es lo que corre. */}
      {pendientes.map(p => (
        <Card key={p.contingencia_id} tone={p.vencido ? "danger" : "warn"} compact
              style={{ marginBottom: 8 }}>
          <strong>{p.vencido ? "Plazo vencido" : `Quedan ${p.horas_restantes} h`}</strong>
          <p style={{ margin: "4px 0 6px", fontSize: 12.5 }}>{p.detail}</p>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
            {p.documentos.map(d => (
              <li key={d.id}>
                {d.full_number || `(sin numerar) ${d.id}`} — emitida {fmtFecha(d.issue_date)}
                {" — "}{fmtEstado(d.status)}
              </li>
            ))}
          </ul>
        </Card>
      ))}

      {vivas.length > 0 && (
        <div style={{ marginBottom: 10 }}>
          <Lista filas={vivas}
            cols={[
              ["kind", "Clase"],
              ["started_at", "Desde"],
              ["evidence", "Falla comprobada"],
              ["id", "", (id) => (
                // GOS-404 · El ultimo dialogo nativo del sistema.
                //
                // El restablecimiento arranca el reloj de las 48 horas de TODAS
                // las facturas amparadas en esta contingencia, y despues no se
                // puede mover. Por eso se confirma, igual que se confirma borrar
                // un usuario --el motivo lo escribio quien lo construyo y sigue
                // siendo correcto--.
                //
                // Lo que cambia es CON QUE se confirma. En movil varios
                // navegadores suprimen el cuadro nativo: el boton no responde y
                // el plazo no arranca, sin una sola explicacion. Un control que
                // puede desaparecer en silencio es el sitio equivocado para
                // asumir un plazo legal.
                //
                // DOS COSAS QUE NO SE CAMBIAN A PROPOSITO:
                //  · el TEXTO es el mismo, palabra por palabra, incluida la
                //    frase «no se puede cambiar despues». Reescribirlo seria
                //    cambiar lo que la persona lee al asumir el plazo.
                //  · la FUERZA es la misma: un clic de confirmacion. El
                //    componente permite exigir que se teclee un codigo exacto
                //    para lo peligroso, y es tentador usarlo aqui, pero
                //    endurecer un control que el dueno no pidio endurecer es
                //    decidir por el. Mi trabajo es que funcione y se pueda
                //    probar.
                <Btn disabled={obrando} data-pedir-restablecer
                  onClick={() => setRestablecer(id)}>
                  Servicio restablecido
                </Btn>
              )],
            ]} />
        </div>
      )}

      {/* La confirmacion se dibuja ACA, fuera del contenedor de la tabla y en el
          flujo normal de la pagina. Dentro de la tabla quedaria dentro de un
          contenedor con desplazamiento horizontal propio --GOS-388-- y en
          telefono se iria fuera de la pantalla: es el mismo defecto que GOS-390
          cerro en la vista comercial, evitado esta vez antes de cometerlo. */}
      {restablecer && (
        <ConfirmacionEnLinea
          titulo="¿El servicio ya responde?"
          mensaje={"Esto arranca el plazo de 48 horas calendario para transmitir " +
                   "lo pendiente, y no se puede cambiar después."}
          textoConfirmar="Servicio restablecido"
          onConfirmar={() => {
            const id = restablecer;
            setRestablecer(null);
            correr(
              () => apiFetch(`/einvoicing/contingencies/${id}/restore`,
                             { method: "POST", body: {} }),
              "Servicio restablecido. Corren las 48 horas.");
          }}
          onCancelar={() => setRestablecer(null)} />
      )}

      {/* Declarar. Una sola casilla obligatoria, y es la evidencia: es la
          palabra de la respuesta que separa una excepción de una afirmación. */}
      <div style={{ display: "grid", gap: 8,
                    gridTemplateColumns: "minmax(140px, 180px) 1fr auto",
                    alignItems: "end" }}>
        <Field label="Qué falló">
          <select value={clase} onChange={e => setClase(e.target.value)} style={inputEstilo}>
            {(abiertas.datos?.clases ?? ["PROVEEDOR", "DIAN", "PROPIA"]).map(c =>
              <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        <Field label="Falla comprobada"
               hint="El caso que abrió el proveedor, el aviso de la DIAN, el correo. Sin esto no se declara.">
          <input value={evidencia} onChange={e => setEvidencia(e.target.value)}
                 style={inputEstilo}
                 placeholder="Caso 4421 del proveedor: la API responde 503 desde las 08:00" />
        </Field>
        <Btn disabled={obrando || !evidencia.trim()}
          onClick={async () => {
            const r = await correr(
              () => apiFetch("/einvoicing/contingencies",
                             { method: "POST", body: { kind: clase, evidence: evidencia } }),
              "Contingencia declarada. El plazo empieza cuando registre el " +
              "restablecimiento del servicio.");
            // La casilla se limpia solo si de verdad se declaró: si falló, lo
            // escrito sigue ahí para corregirlo en vez de volver a teclearlo.
            if (r?.ok) setEvidencia("");
          }}>
          Declarar
        </Btn>
      </div>
    </Card>
  );
}

export function EinvoicingPanel() {
  const docs = useDatos("/einvoicing/?limit=100");
  const res = useDatos("/einvoicing/resolutions");
  const atascados = useDatos("/einvoicing/monitor/stuck");
  const maquina = useDatos("/einvoicing/transitions");
  const [abierto, setAbierto] = useState(null);
  // GOS-154 · El extracto contable. Nació en GOS-153 con sus rutas y yo escribí
  // en docs/PREGUNTAS_ABIERTAS.md que era «descargable desde la pantalla de
  // facturación». NO LO ERA: no había una línea de frontend que lo llamara.
  // Esto hace verdadera esa frase.
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [bajando, setBajando] = useState(null);
  const [avisoExtracto, setAvisoExtracto] = useState(null);

  const lista = docs.datos?.documents ?? [];
  const alertas = (res.datos?.resolutions ?? [])
    .flatMap(r => (r.health?.alerts ?? []).map(a => ({ ...a, prefix: r.prefix })));

  return (
    <PanelShell
      titulo="Facturación Electrónica" mitico="HERMES"
      subtitulo="Emisión, numeración y seguimiento. No existe un estado anulado por diseño: un documento emitido se corrige con una nota crédito que lo referencia, nunca se borra."
      cargando={docs.cargando} error={docs.error}
      onRecargar={() => { docs.recargar(); res.recargar(); atascados.recargar();
                          maquina.recargar(); setAbierto(null); }}
    >
      <PreviaDeFactura />

      {/* ─── GOS-154 · EL EXTRACTO PARA EL PROGRAMA CONTABLE ──────────────────
          Su respuesta C6: GOS no lleva libro contable, la contabilidad vive en
          el programa contable y GOS produce los datos. Esto los baja.

          El periodo es OPCIONAL y vacío significa todo el histórico, que es lo
          que el servidor hace: no se le pone un valor por omisión acá para que
          la pantalla y el servidor no digan dos cosas distintas. */}
      <Card>
        <strong>Extracto para el programa contable</strong>
        <div style={{ fontSize: 12, opacity: .75, margin: "4px 0 10px", maxWidth: "72ch" }}>
          Cada fila es un documento con sus importes, no un asiento contable: GOS
          no lleva libro ni plan de cuentas. El archivo lo dice en su última
          línea, y los importes de compras van en centavos tal como los guarda
          el sistema.
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
          <Field label="Desde (opcional)">
            <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)}
                   style={inputEstilo} />
          </Field>
          <Field label="Hasta (opcional)">
            <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)}
                   style={inputEstilo} />
          </Field>
          {[["ventas", "Ventas"], ["compras", "Compras"]].map(([cual, rotulo]) => (
            <Btn key={cual} disabled={!!bajando}
                 onClick={async () => {
                   setBajando(cual);
                   setAvisoExtracto(null);
                   const q = new URLSearchParams();
                   if (desde) q.set("desde", desde);
                   if (hasta) q.set("hasta", hasta);
                   try {
                     const r = await descargarArchivo(
                       `/extracto-contable/${cual}.csv${q.toString() ? `?${q}` : ""}`,
                       `${cual}.csv`);
                     setAvisoExtracto({ tono: "ok", texto: `Descargado ${r.nombre}.` });
                   } catch (e) {
                     // El motivo del servidor, tal cual: «rango invertido» y
                     // «no tiene permiso» se arreglan de formas distintas.
                     setAvisoExtracto({ tono: "danger", texto: e.message });
                   } finally {
                     setBajando(null);
                   }
                 }}>
              {bajando === cual ? "Bajando…" : rotulo}
            </Btn>
          ))}
        </div>
        {avisoExtracto && (
          <div style={{ marginTop: 10 }}>
            <Chip tone={avisoExtracto.tono}>{avisoExtracto.texto}</Chip>
          </div>
        )}
      </Card>

      <Cifras items={[
        { label: "Documentos", value: docs.datos?.total ?? lista.length },
        { label: "Atascados", value: (atascados.datos?.stuck ?? []).length,
          tone: (atascados.datos?.stuck ?? []).length ? "danger" : "ok",
          hint: "Esperando respuesta del proveedor" },
        { label: "Resoluciones", value: (res.datos?.resolutions ?? []).length },
        { label: "Alertas de numeración", value: alertas.length,
          tone: alertas.length ? "warn" : "ok" },
      ]} />

      {/* En qué modo se numera. Decide qué botón tiene sentido y nadie lo sabía
          mirando la pantalla. */}
      {maquina.datos?.modo_numeracion && (
        <Card compact>
          <span style={{ fontSize: 12.5 }}>
            Numeración: <strong>{maquina.datos.modo_numeracion}</strong>.{" "}
            {maquina.datos.modo_numeracion === "PROPIA"
              ? "GOS asigna el consecutivo contra una resolución propia de la DIAN."
              : "El consecutivo lo asigna el proveedor tecnológico licenciado y GOS lo registra. GOS no emite ante la DIAN."}
          </span>
        </Card>
      )}

      {alertas.length > 0 && (
        <Card tone="warn">
          <strong>Numeración por agotarse</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
            Quedarse sin numeración detiene la facturación de toda la empresa, así que
            se avisa al 80 % del rango o a 30 días del vencimiento.
          </p>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            {alertas.map((a, i) => <li key={i}>{a.prefix}: {a.message ?? a.detail ?? a.code}</li>)}
          </ul>
        </Card>
      )}

      {abierto && (
        <FeDocumento id={abierto} maquina={maquina.datos}
                     onCerrar={() => setAbierto(null)}
                     onCambio={() => { docs.recargar(); res.recargar(); }} />
      )}

      <FeContingencias onCambio={() => docs.recargar()} />

      <Card>
        <strong>Resoluciones</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={res.datos?.resolutions ?? []}
            cols={[
              ["prefix", "Prefijo"],
              ["number_from", "Desde"],
              ["number_to", "Hasta"],
              ["health", "Uso", (h) => h ? `${h.used}/${h.total} (${h.used_pct}%)` : "—"],
              ["health", "Días", (h) => h?.days_left ?? "—"],
              ["valid_until", "Vence", fmtFecha],
            ]} />
        </div>
      </Card>

      <Card>
        <strong>Documentos</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={lista}
            cols={[
              ["full_number", "Número", (v, f) => v || `(sin numerar) ${f.id}`],
              ["doc_type", "Tipo"],
              ["client_name", "Cliente"],
              ["issue_date", "Emitida", fmtFecha],
              ["due_date", "Vence", (v) => v ? fmtFecha(v) : "—"],
              ["total", "Total", fmtMoneda],
              ["status", "Estado", fmtEstado],
              ["id", "", (v) => <Btn onClick={() => setAbierto(v)}>Abrir</Btn>],
            ]}
            vacio={{ title: "Sin documentos" }} />
        </div>
      </Card>
    </PanelShell>
  );
}

// El despacho abierto: dieciocho estados, el pesaje y las novedades.
//
// GOS-43 · Antes era una fila en una tabla. Enturnar, aprobar seguridad, tarar,
// cargar, destarar, despachar, entregar y cumplir remesa y manifiesto —toda la
// operación de un camión— existía por API y no tenía dónde hacerse clic.
function CtDespacho({ id, maquina, onCambio, onCerrar }) {
  const d = useDatos(`/control-tower/dispatches/${id}`);
  // GOS-327 · ¿Este despacho tiene remisión viva?
  //
  // El sistema avisaba del problema en el ACTA DE RECIBO —GOS-312—, donde ya no
  // tiene arreglo: sin remisión, el faltante se compara contra el plan y no se le
  // puede cobrar al transportador. El momento en que SÍ tiene arreglo es acá, y
  // el propio aviso del servicio lo dice: «emita la remisión antes de que salga
  // el camión».
  //
  // La ruta devuelve la lista Y cuál está viva, a propósito: un despacho cuya
  // única remisión fue anulada está SIN RESPALDO, y contar cuántas hay diría que
  // tiene una.
  const rem = useDatos(`/remissions/despacho/${id}`);
  // GOS-329 · Y la otra mitad del cierre: ¿tiene acta de recibo?
  //
  // La remisión importa ANTES de que salga el camión; el acta, DESPUÉS de que
  // llegó. El despacho mostraba solo la primera, o sea la mitad de su propio
  // cierre.
  //
  // La ruta trae el acta CON SU DIFERENCIA ya calculada —cuánto faltó y contra
  // qué se comparó—, así que acá no se calcula nada.
  const act = useDatos(`/receptions/despacho/${id}`);
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => { d.recargar(); onCambio?.(); } });
  const [tara, setTara] = useState("");
  const [bruto, setBruto] = useState("");

  const x = d.datos?.dispatch;
  if (d.cargando) return <Card><span style={{ opacity: .6 }}>Cargando…</span></Card>;
  if (!x) return <Card tone="danger">No se encontró el despacho.</Card>;

  // El pesaje solo tiene sentido en los estados donde se pesa. Mostrarlo siempre
  // invita a pesar un camión que todavía no llegó.
  const pesable = ["LISTO_PARA_CARGUE", "TARADO", "CARGADO", "DESTARADO", "REPESAJE"]
    .includes(x.state);

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <strong>{x.dispatch_code}</strong>
          <Chip tone="info">{x.vehicle_plate}</Chip>
          <Chip tone={maquina?.terminales?.includes(x.state) ? "neutral" : "ok"}>
            {x.state}
          </Chip>
          {/* El chip va JUNTO AL ESTADO, que es lo que se mira al abrir el
              despacho. Un aviso al pie se lee después de decidir. */}
          {rem.datos && (
            <Chip tone={rem.datos.viva ? "ok" : "danger"} mono>
              {rem.datos.viva ? `remisión ${rem.datos.viva.code || "viva"}`
                              : "SIN remisión"}
            </Chip>
          )}
          {/* El chip del acta solo aparece cuando YA CORRESPONDE: un despacho
              que va en camino no debe recibir reproche por un acta que todavía
              no se puede levantar. La condición es la misma que usa el
              servidor —entregado o llegado—, leída del mismo dato. */}
          {act.datos && (x.delivered_at || x.arrived_at) && (
            <Chip tone={act.datos.encontrado ? "ok" : "danger"} mono>
              {act.datos.encontrado ? "con acta" : "SIN acta"}
            </Chip>
          )}
        </div>

      {/* EL AVISO, y distingue «anulada» de «nunca hubo».
          
          Son dos situaciones distintas y mandan a hacer cosas distintas: una
          pide emitir, la otra pide averiguar por qué se anuló antes de emitir
          otra. Si la pantalla solo dijera «sin remisión», la segunda se leería
          como la primera.
          
          NO BLOQUEA el despacho. Emitir la remisión puede depender de cosas que
          el sistema no sabe, y bloquear por eso detendría un camión cargado. */}
      {/* EL ACTA, y lo que encontró.
          
          Dos casos, y mandan a cosas distintas: sin acta, hay una entrega que no
          se puede defender —así lo dice el servicio— y alguien tiene que
          levantarla; con acta y diferencia, hay un faltante que reclamar, y la
          cifra ya viene calculada contra lo que corresponda.
          
          Solo se muestra DESPUÉS de que el camión llegó. Antes no hay nada que
          reprochar, y un aviso que no corresponde se aprende a ignorar.
          
          NO BLOQUEA: un acta se levanta con el camión descargado delante, y el
          sistema no puede obligar a que exista — solo puede dejar de callárselo. */}
      {act.datos && (x.delivered_at || x.arrived_at) && !act.datos.encontrado && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <strong style={{ fontSize: 13.5 }}>Este despacho llegó y no tiene acta</strong>
          <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
            Una entrega sin acta es una entrega que no se puede defender: no queda
            constancia de cuánto se recibió ni de quién lo recibió. Levántela desde
            Actas de recibo.
          </p>
        </Card>
      )}

      {act.datos?.encontrado && act.datos.acta && (
        <Card tone={act.datos.acta.hay_diferencia ? "warn" : "ok"} compact
              style={{ marginTop: 10 }}>
          <strong style={{ fontSize: 13.5 }}>
            {act.datos.acta.hay_diferencia
              ? "El acta encontró una diferencia"
              : "Recibido completo según el acta"}
          </strong>
          {act.datos.acta.hay_diferencia && (
            <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
              {act.datos.acta.falta ? "Faltan" : "Sobran"}{" "}
              <strong>
                {Math.abs(act.datos.acta.cargo_measure === "UNIDADES"
                  ? act.datos.acta.diferencia_unidades
                  : act.datos.acta.diferencia_kg)}{" "}
                {act.datos.acta.cargo_measure === "UNIDADES"
                  ? (act.datos.acta.cargo_unit_name || "unidades") : "kg"}
              </strong>
              {/* Contra qué se comparó, que es lo que decide si el faltante se
                  puede reclamar — GOS-312. Sin remisión se compara contra el
                  plan, y eso no se le cobra a nadie. */}
              {act.datos.acta.comparado_contra
                ? `, comparado contra ${act.datos.acta.comparado_contra === "PLAN"
                    ? "lo PLANEADO (sin remisión, no se le puede cobrar al transportador)"
                    : "la remisión"}`
                : ""}.
            </p>
          )}
        </Card>
      )}

      {rem.datos && !rem.datos.viva && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <strong style={{ fontSize: 13.5 }}>
            {rem.datos.total > 0
              ? "La remisión de este despacho está anulada"
              : "Este despacho no tiene remisión"}
          </strong>
          <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
            {rem.datos.total > 0
              ? `Hubo ${rem.datos.total}, y ninguna está viva. Averigüe por qué se
                 anuló antes de emitir otra: puede haber un motivo.`
              : "Todavía está a tiempo: emítala antes de que salga el camión."}
            {" "}Sin remisión viva, lo que se reciba se compara contra lo
            <strong> planeado</strong>, y un faltante medido contra un plan no
            prueba que el transportador haya entregado menos de lo que se le dio
            — no se le puede cobrar.
          </p>
        </Card>
      )}
        <Btn variant="ghost" onClick={onCerrar}>Cerrar</Btn>
      </div>

      <Aviso />

      <div style={{ marginTop: 12, display: "grid", gap: 4, fontSize: 13.5 }}>
        {[["Transportadora", x.carrier_name], ["Conductor", x.driver_name],
          ["Ruta", x.origin && x.destination ? `${x.origin} → ${x.destination}` : null],
          ["Producto", x.product], ["Planeado", fmtNum(x.planned_kg, null, 0)],
          ["Tara", fmtNum(x.tare_kg, null, 0)], ["Bruto", fmtNum(x.gross_kg, null, 0)],
          ["Neto", fmtNum(x.net_kg, null, 0)], ["Flete", fmtMoneda(x.freight_value)],
          ["Entregado", fmtFecha(x.delivered_at)],
          ["Remesa RNDC", x.rndc_remesa], ["Manifiesto RNDC", x.rndc_manifiesto]]
          .filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== "—")
          .map(([k, v]) => (
            <div key={k} style={{ display: "flex", gap: 10,
                                  borderBottom: "1px solid var(--line)", padding: "4px 0" }}>
              <span style={{ minWidth: 160, color: "var(--muted)", fontSize: 12 }}>{k}</span>
              <span>{String(v)}</span>
            </div>
          ))}
      </div>

      {/* EL PESAJE. La cantidad va sin separador de miles: en kilos no hay moneda
          con la que resolver un «2.500», y el sistema se niega a adivinar —una
          tara de 2,5 kg para una tractomula daba un neto dos toneladas más alto
          y el tiquete quedaba firmado—. */}
      {pesable && (
        <Card compact style={{ marginTop: 14 }}>
          <strong style={{ fontSize: 13 }}>Pesaje</strong>
          <p style={{ margin: "5px 0 9px", fontSize: 12 }}>
            Sin separador de miles: escriba 14000, no 14.000. En kilos no hay
            moneda con la que resolver la ambigüedad.
          </p>
          <div style={{ display: "grid", gap: 8,
                        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
            <Field label="Tara (kg)">
              <input style={inputEstilo} value={tara} disabled={obrando} inputMode="decimal"
                     onChange={e => setTara(e.target.value)} placeholder="14000" />
            </Field>
            <Field label="Bruto (kg)">
              <input style={inputEstilo} value={bruto} disabled={obrando} inputMode="decimal"
                     onChange={e => setBruto(e.target.value)} placeholder="48000" />
            </Field>
          </div>
          <div style={{ marginTop: 9 }}>
            <Btn variant="primary" disabled={obrando || !tara || !bruto}
                 onClick={() => correr(
                   () => apiFetch(`/control-tower/dispatches/${id}/weights`,
                     { method: "POST", body: { tareKg: tara, grossKg: bruto } }),
                   "Pesaje registrado.")}>
              Registrar pesaje
            </Btn>
          </div>
        </Card>
      )}

      <AccionesDeEstado estado={x.state} transiciones={maquina?.transiciones}
        obrando={obrando}
        nota={`El despacho está ${x.state}: es un estado final y no admite más pasos.`}
        onIr={(a) => correr(
          () => apiFetch(`/control-tower/dispatches/${id}/transition`,
            { method: "POST", body: { toState: a } }),
          `Pasó a ${a}.`)} />

      {(d.datos.events ?? []).length > 0 && (
        <div style={{ marginTop: 16 }}>
          <strong style={{ fontSize: 13 }}>Historia</strong>
          <div style={{ marginTop: 6, display: "grid", gap: 3 }}>
            {d.datos.events.map(e => (
              <div key={e.id} style={{ fontSize: 12, color: "var(--muted)" }}>
                {e.from_state ? `${e.from_state} → ${e.to_state}` : e.event_kind}
                {` · ${e.occurred_at || e.created_at || ""}`}
                {e.note ? ` · ${e.note}` : ""}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* GOS-197 · El rastro y las alertas del viaje. Las dos tablas tenían
          columnas completas y nadie las escribía: la torre no podía decir
          dónde va el camión ni demostrar que avisó. */}
      {/* GOS-198 · El plan del recorrido. Va JUNTO al rastro y antes de él:
          son las dos mitades de la misma pregunta. El rastro dice dónde va el
          camión; el plan es lo único contra lo que eso se puede comparar. */}
      <div style={{ marginTop: 16 }}>
        <PlanDelRecorrido dispatchId={id} />
      </div>

      <div style={{ marginTop: 16 }}>
        <RastroDelViaje dispatchId={id} />
      </div>
    </Card>
  );
}

export function ControlTowerPanel() {
  const desp = useDatos("/control-tower/dispatches?limit=100");
  const anticipos = useDatos("/control-tower/advances");
  const novedades = useDatos("/control-tower/issues");
  const rndc = useDatos("/control-tower/rndc/queue");
  const maquina = useDatos("/control-tower/transitions");
  const [abierto, setAbierto] = useState(null);

  const lista = desp.datos?.dispatches ?? [];
  const cola = rndc.datos?.queue ?? [];
  // ─── GOS-212 · ESTE CONTADOR FILTRABA POR ESTADOS QUE NO EXISTEN ──────────
  //
  // Decía `status !== "OK" && status !== "ENVIADO"`, y la cola del RNDC usa
  // PENDIENTE, ACEPTADO y RECHAZADO. Ninguna fila es nunca «OK» ni «ENVIADO»,
  // así que la cifra «Cola RNDC pendiente» contaba TODAS las filas —los
  // radicados también— y decía que había más pendiente ante la autoridad del
  // que había.
  //
  // Es el mismo defecto de clase que el desplegable de hallazgos de GOS-50: un
  // valor escrito en la pantalla que el servidor no reconoce. Acá no se notaba
  // porque el resultado es un número, y un número equivocado se lee igual que
  // uno bueno.
  //
  // PENDIENTE es lo que falta por radicar; RECHAZADO es lo que el RNDC devolvió
  // y hay que corregir. Las dos cosas son trabajo pendiente y por eso cuentan;
  // ACEPTADO no.
  const pendientesRndc = cola.filter(q => q.status !== "ACEPTADO");

  // Los despachos quietos. El listado los ordena con lo más quieto primero —el
  // orden ES la alerta— y acá se cuentan para que el número se vea sin bajar.
  const quietos = lista.filter(x => !x.terminado && (x.dias_sin_movimiento ?? 0) >= 3);

  return (
    <PanelShell
      titulo="Torre de Control" mitico="ARGOS"
      subtitulo="El vigía de cien ojos: enturne, seguridad, cargue, tara y destara, cumplidos, novedades y anticipos. El reporte al RNDC va en cola con reintento, así que si el RNDC no responde el despacho no se detiene."
      cargando={desp.cargando} error={desp.error}
      onRecargar={() => { desp.recargar(); anticipos.recargar(); novedades.recargar();
                          rndc.recargar(); maquina.recargar(); setAbierto(null); }}
    >
      {/* GOS-66 · El acta de recibo va PRIMERO en este panel.
          Es la pieza que faltaba: la plantilla del acta existía y la evaluación
          del faltante existía, pero no había dónde registrar CUÁNTO LLEGÓ, así
          que el número que decide quién paga lo restaba una persona de cabeza.
          Y una entrega sin acta es una entrega que no se puede defender. */}
      {/* GOS-123 · La remisión va JUNTO al acta y antes de la lista de
          despachos, porque son las dos mitades de la misma pregunta: qué salió
          y qué llegó. El acta se compara contra la remisión; sin remisión se
          compara contra lo PLANEADO, que no es lo que se entregó. */}
      <Remision />

      <ActaDeRecibo />

      {/* GOS-212 · La cola del RNDC. El reporte a la autoridad iba en cola con
          reintento y la cola NO SE MOSTRABA en ninguna parte: solo se contaba
          en una cifra, y esa cifra filtraba por estados que no existen. Sin
          pantalla, un envío encolado se quedaba PENDIENTE para siempre y nadie
          podía anotar el radicado con el que el conductor responde en un puesto
          de control. */}
      <ColaRndc />

      {/* GOS-198 · Los corredores y sus puntos de control. Los cinco corredores
          están sembrados desde el primer arranque y nadie los leía, y
          `ct_checkpoints` no tenía una sola fila: la torre podía decir dónde va
          el camión y no si va tarde. */}
      <Corredores />

      <Cifras items={[
        { label: "Despachos", value: desp.datos?.total ?? lista.length },
        { label: "Quietos 3 días o más", value: quietos.length,
          tone: quietos.length ? "warn" : "ok",
          hint: quietos.length ? "Suben primero en la lista" : "Todo en movimiento" },
        { label: "Novedades de entrega", value: (novedades.datos?.issues ?? []).length,
          tone: (novedades.datos?.issues ?? []).length ? "warn" : "ok" },
        { label: "Cola RNDC pendiente", value: pendientesRndc.length,
          tone: pendientesRndc.length ? "warn" : "ok" },
      ]} />

      {abierto && (
        <CtDespacho id={abierto} maquina={maquina.datos}
                    onCerrar={() => setAbierto(null)}
                    onCambio={() => { desp.recargar(); novedades.recargar(); }} />
      )}

      <Card>
        <strong>Despachos</strong>
        <p style={{ margin: "6px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          Lo más quieto primero: el orden es la alerta, no hace falta buscar.
        </p>
        <div style={{ marginTop: 10 }}>
          <Lista filas={lista}
            cols={[
              ["dispatch_code", "Código", (v, f) => v || f.id],
              ["carrier_name", "Transportadora"],
              ["vehicle_plate", "Placa"],
              ["state", "Estado", fmtEstado],
              ["dias_sin_movimiento", "Días quieto",
                (v, f) => f.terminado ? "—"
                  : <Chip tone={v >= 7 ? "danger" : v >= 3 ? "warn" : "neutral"}>{v ?? "—"}</Chip>],
              ["net_kg", "Neto", (v) => fmtNum(v, null, 0)],
              ["freight_value", "Flete", fmtMoneda],
              ["id", "", (v) => <Btn onClick={() => setAbierto(v)}>Abrir</Btn>],
            ]}
            vacio={{ title: "Sin despachos" }} />
        </div>
      </Card>

      <Card>
        <strong>Anticipos por transportadora</strong>
        <div style={{ marginTop: 10 }}>
          {/* GOS-137 · `carrier` y no `carrier_name`: la API devuelve el
              nombre en `carrier`, y esta columna salía EN BLANCO igual que las
              otras cuatro. Y se agrega la MONEDA, porque desde GOS-137 hay una
              fila por transportadora y moneda: sin esa columna, dos filas con
              el mismo nombre y cifras distintas no se pueden leer. */}
          <Lista filas={anticipos.datos?.by_carrier ?? []}
            cols={[
              ["carrier_nit", "NIT"],
              ["carrier", "Transportadora"],
              ["currency", "Moneda"],
              ["advances", "Anticipos"],
              ["advance_total", "Entregado", fmtMoneda],
              ["settled_total", "Legalizado", fmtMoneda],
              ["balance", "Saldo", fmtMoneda],
            ]}
            vacio={{ title: "Sin anticipos" }} />
        </div>

        {/* GOS-190 · Legalizar. El consolidado de arriba es la cifra con la
            que se cobra, y hasta hoy mostraba el anticipo COMPLETO como no
            legalizado porque la tabla de legalizaciones se leía y nadie la
            escribía: la plata salía al conductor, volvía en facturas, y no
            había dónde registrarlo. */}
        <div style={{ marginTop: 16 }}>
          <strong style={{ fontSize: 13 }}>Anticipos, uno por uno</strong>
          <p style={{ margin: "4px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
            Legalizar un anticipo contra sus soportes lo saca del saldo que se
            le cobra a la transportadora.
          </p>
          <LegalizarAnticipo anticipos={anticipos.datos?.advances ?? []}
            onCambio={() => anticipos.recargar()} />
        </div>
      </Card>

      {pendientesRndc.length > 0 && (
        <Card tone="warn">
          <strong>Cola del RNDC</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
            Guardar y reenviar con idempotencia: un reintento no duplica el reporte.
          </p>
          <Lista filas={pendientesRndc}
            cols={[["dispatch_id", "Despacho"], ["process_name", "Proceso"],
                   ["status", "Estado", fmtEstado], ["attempts", "Intentos"],
                   ["last_error", "Último error"]]} />
        </Card>
      )}

      {/* GOS-171 · Lo que este panel no podía hacer: PREGUNTAR antes de salir.
          Los tres endpoints que deciden si un viaje sale y si una novedad se
          puede reclamar no tenían pantalla: el flete contra el mínimo oficial
          —sin el cual el registro no expide manifiesto—, el plazo legal de una
          novedad, y encolar el reporte al RNDC.
          Los dos primeros contestan con código de error cuando la respuesta es
          «no», y esa respuesta trae la cifra: la pantalla la muestra como
          RESULTADO y no como fallo. */}
      <TorreDeControl />
    </PanelShell>
  );
}



// ─── GOS-458 · La plantilla de ESTA empresa, con su propia base legal ───────
//
// EL AVISO LA PEDÍA Y NO HABÍA CÓMO. El panel de soportes ya detectaba las
// plantillas cuya base legal es de otro país —GLV tiene tres empresas en tres
// países y una norma colombiana no respalda un documento brasileño— y el texto
// decía, literal: «registre la plantilla de esta empresa con su propia base
// legal antes de usar estos soportes como respaldo ante una autoridad».
//
// `POST /doc-support/templates/:docKind/entity` existía desde GOS-439 —que
// probó que acota bien por empresa— y NINGUNA pantalla lo llamaba. Un aviso que
// le manda al usuario hacer algo que el sistema no le deja hacer es peor que no
// avisar: lo deja creyendo que no entendió la instrucción.
//
// SE PRECARGA CON LO DE LA PLANTILLA GENERAL, a propósito. Una excepción de
// empresa se parece en casi todo a la general —cambia la norma, a veces la
// retención— y obligar a reescribir los ocho campos desde cero es como se
// pierde un dato que estaba bien.
//
// LAS TRES LISTAS VAN SEPARADAS POR COMA y no como JSON: copias, áreas y
// firmantes se guardan en la base como JSON, y pedirle a una persona que
// escriba JSON en un formulario no es una pantalla. Se arman acá y se mandan ya
// convertidas; si alguna queda vacía, no se manda y la general sigue rigiendo
// para ese campo.
function PlantillaDeEmpresa({ docKind, general, onCerrar, onHecho }) {
  const { obrando, correr, Aviso } = useAccion({ onHecho });
  const [f, setF] = useState({
    name: general?.name ?? "",
    legal_basis: "",
    legal_basis_country: general?.pais_entidad ?? "",
    retention_years: general?.retention_years ?? "",
    requires_signature: general?.requires_signature ? "1" : "0",
    copies: "", areas: "", signers: "",
  });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const lista = (t) => t.split(",").map(x => x.trim()).filter(Boolean);
  // La norma es lo único verdaderamente obligatorio: es lo que el aviso vino a
  // arreglar. Sin ella, registrar la excepción no resuelve nada.
  const listo = f.legal_basis.trim() && f.legal_basis_country.trim();

  const inp = { ...inputEstilo, width: "100%" };

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
      <strong style={{ fontSize: 13 }}>
        Plantilla de esta empresa para {docKind}
      </strong>
      <p style={{ margin: "4px 0 10px", fontSize: 12.5, opacity: 0.85 }}>
        Lo que deje vacío sigue rigiendo como lo dice la plantilla general. Lo
        que llene vale solo para esta empresa.
      </p>

      <div style={{ display: "grid", gap: 9,
                    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
        <Field label="Norma que respalda este soporte *"
               hint="La que rige donde emite ESTA empresa. Es lo que el aviso vino a arreglar.">
          <input style={inp} value={f.legal_basis} disabled={obrando}
                 placeholder="Decreto 1165 de 2019, art. 54"
                 onChange={e => set("legal_basis")(e.target.value)} />
        </Field>
        <Field label="País de esa norma *"
               hint="Tiene que ser el país donde esta empresa emite, o el aviso vuelve a salir.">
          <input style={inp} value={f.legal_basis_country} disabled={obrando}
                 placeholder="CO" onChange={e => set("legal_basis_country")(e.target.value)} />
        </Field>
        <Field label="Nombre local"
               hint="Cómo se llama este soporte en esta empresa. Vacío = el de la general.">
          <input style={inp} value={f.name} disabled={obrando}
                 onChange={e => set("name")(e.target.value)} />
        </Field>
        <Field label="Años de retención"
               hint="Cuántos años hay que guardarlo. Cambia por país.">
          <input style={inp} value={f.retention_years} disabled={obrando}
                 onChange={e => set("retention_years")(e.target.value)} />
        </Field>
        <Field label="¿Exige firma?"
               hint="Si la exige y no la tiene, el panel lo cuenta como soporte sin firma.">
          <select style={inp} value={f.requires_signature} disabled={obrando}
                  onChange={e => set("requires_signature")(e.target.value)}>
            <option value="0">No</option>
            <option value="1">Sí</option>
          </select>
        </Field>
        <Field label="Copias" hint="Separadas por coma. Ej.: ORIGINAL, COPIA 1, COPIA 2.">
          <input style={inp} value={f.copies} disabled={obrando}
                 placeholder="ORIGINAL, COPIA 1" onChange={e => set("copies")(e.target.value)} />
        </Field>
        <Field label="Áreas a las que se reporta" hint="Separadas por coma. Ej.: PORTERIA, BODEGA.">
          <input style={inp} value={f.areas} disabled={obrando}
                 placeholder="PORTERIA, BODEGA" onChange={e => set("areas")(e.target.value)} />
        </Field>
        <Field label="Quién firma" hint="Los cargos, separados por coma. Ej.: JEFE_DE_AREA.">
          <input style={inp} value={f.signers} disabled={obrando}
                 placeholder="JEFE_DE_AREA" onChange={e => set("signers")(e.target.value)} />
        </Field>
      </div>

      <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
        <Btn variant="primary" disabled={obrando || !listo}
             onClick={() => correr(
               () => apiFetch(`/doc-support/templates/${docKind}/entity`,
                 { method: "POST", body: {
                     name: f.name.trim() || null,
                     legal_basis: f.legal_basis.trim(),
                     legal_basis_country: f.legal_basis_country.trim().toUpperCase(),
                     retention_years: f.retention_years === "" ? null
                       : Number(f.retention_years),
                     requires_signature: Number(f.requires_signature),
                     copies_json: lista(f.copies).length
                       ? JSON.stringify(lista(f.copies)) : null,
                     areas_json: lista(f.areas).length
                       ? JSON.stringify(lista(f.areas)) : null,
                     signers_json: lista(f.signers).length
                       ? JSON.stringify(lista(f.signers)) : null,
                   } }),
               "Registrada. Esta empresa emite este soporte con su propia norma.")}>
          Registrar
        </Btn>
        <Btn variant="ghost" disabled={obrando} onClick={onCerrar}>Cancelar</Btn>
      </div>
      <Aviso />
    </div>
  );
}


// ─── GOS-457 · A quién se distribuyó un soporte, y quién acusó recibo ───────
//
// `POST /doc-support/issuances/:id/acknowledge` existía desde que se construyó
// el módulo y ninguna pantalla lo llamaba. Las distribuciones vienen en
// `GET /doc-support/issuances/:id`, y esa ruta tampoco se llamaba: el listado
// solo traía el soporte, así que no había dónde ver las áreas ni dónde acusar.
//
// POR QUÉ IMPORTA: un acta de recibo o una planilla de despacho se reparte a
// varias áreas, y el acuse es la prueba de que el área la recibió. Sin él, toda
// distribución se quedaba en PENDIENTE para siempre, y la pregunta «¿portería
// recibió el pase de salida?» no tenía respuesta en el sistema.
function Distribucion({ id, onCerrar, onCambio }) {
  const d = useDatos(`/doc-support/issuances/${id}`);
  const acuse = useAccion({ onHecho: () => { d.recargar(); onCambio(); } });

  if (d.cargando) return <Card><span style={{ opacity: 0.6 }}>Cargando…</span></Card>;
  if (d.error) return <Card tone="danger">{d.error.message}</Card>;
  if (!d.datos) return null;

  const reparto = d.datos.distributions ?? [];
  const reimpresiones = d.datos.reprints ?? [];
  const acusadas = reparto.filter(x => x.status === "ACUSADO").length;

  return (
    <Card tone="surface">
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <strong>
          Distribución de {d.datos.doc_number || d.datos.issuance_code}
        </strong>
        <Btn onClick={onCerrar}>Cerrar</Btn>
      </div>

      <p style={{ margin: "7px 0 10px", fontSize: 13 }}>
        {reparto.length === 0
          ? "Este soporte no se repartió a ninguna área, así que no hay nada que acusar."
          : `${acusadas} de ${reparto.length} áreas acusaron recibo. El acuse es ` +
            `la prueba de que el área lo recibió: sin él, la pregunta «¿lo ` +
            `recibieron?» no tiene respuesta en el sistema.`}
      </p>

      {reparto.length > 0 && (
        <div style={{ display: "grid", gap: 7 }}>
          {reparto.map(x => (
            <div key={x.id} style={{ display: "flex", gap: 9, alignItems: "center",
                                     flexWrap: "wrap", padding: "7px 10px",
                                     borderRadius: 7, border: "1px solid var(--line)",
                                     background: "var(--surface)" }}>
              <strong style={{ fontSize: 13 }}>{x.area_code}</strong>
              {x.status === "ACUSADO"
                ? <Chip tone="ok">acusado</Chip>
                : <Chip tone="warn">sin acusar</Chip>}
              {x.acknowledged_at && (
                <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                  {fmtFecha(x.acknowledged_at)}
                </span>
              )}
              {/* Solo sobre una SIN acusar: el servidor rechaza acusar dos veces
                  con ALREADY_ACKNOWLEDGED, y ofrecer el botón igual sería
                  ofrecer un fallo. */}
              {x.status !== "ACUSADO" && (
                <Btn disabled={acuse.obrando}
                     onClick={() => acuse.correr(
                       () => apiFetch(`/doc-support/issuances/${id}/acknowledge`,
                         { method: "POST", body: { areaCode: x.area_code } }))}>
                  Acusar recibo
                </Btn>
              )}
            </div>
          ))}
          <acuse.Aviso />
        </div>
      )}

      {reimpresiones.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <strong style={{ fontSize: 13 }}>Reimpresiones</strong>
          <p style={{ margin: "4px 0 8px", fontSize: 12, opacity: 0.8 }}>
            Se muestran acá porque reimprimir un soporte es cómo se mueve carga
            dos veces con un solo papel: quien revisa el acuse tiene que ver
            también cuántas copias andan por ahí.
          </p>
          <Lista filas={reimpresiones}
            cols={[["printed_at", "Cuándo", fmtFecha], ["username", "Quién"],
                   ["reason", "Motivo"]]} />
        </div>
      )}
    </Card>
  );
}


export function DocSupportPanel() {
  const plantillas = useDatos("/doc-support/templates");
  const sospechosas = useDatos("/doc-support/monitor/reprints?threshold=3");
  const emitidos = useDatos("/doc-support/issuances?limit=100");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { emitidos.recargar(); sospechosas.recargar(); } });

  const [emitiendo, setEmitiendo] = useState(false);
  // GOS-457 · Qué soporte tiene su distribución abierta.
  const [abierto, setAbierto] = useState(null);
  // GOS-458 · De qué plantilla se está registrando la excepción de empresa.
  const [plantillaDe, setPlantillaDe] = useState(null);
  const [kind, setKind] = useState("");
  const [titulo, setTitulo] = useState("");
  const [numero, setNumero] = useState("");

  const susp = sospechosas.datos?.suspicious ?? [];
  const docs = emitidos.datos?.issuances ?? [];
  const sinFirma = emitidos.datos?.sin_firma ?? 0;

  // GOS-309 · El aviso de base legal ajena, que se calculaba y no se mostraba.
  //
  // El servicio resuelve `base_legal_aplica` por el país de la empresa que
  // emite, la ruta lo devuelve con su `aviso_base_legal`, y hasta hoy NINGUNA
  // pantalla leía ninguno de los dos. Medido con las tres empresas tal como
  // están: 4 de 14 plantillas para Miami y 4 de 14 para Brasil traen una base
  // legal colombiana que no rige donde se emite el papel.
  //
  // El soporte se emite igual —no se bloquea, porque el papel sigue sirviendo
  // para su propósito interno—, pero quien lo emite tiene que saber que NO está
  // respaldado por esa norma. Lo contrario se descubre el día del reclamo, que
  // es el único día en que ya no se puede arreglar.
  const tsPlantillas = plantillas.datos?.templates ?? [];
  const baseAjena = tsPlantillas.filter(t => t.base_legal_aplica === false);
  const paisEntidad = tsPlantillas.find(t => t.pais_entidad)?.pais_entidad || null;

  return (
    <PanelShell
      titulo="Soportes Documentales" mitico="CLÍO"
      subtitulo="La musa de la historia. Cada momento de la operación deja un soporte con consecutivo, en PDF imprimible con original y copias 1, 2 y 3 en el mismo documento. Un soporte emitido no se borra: se anula con motivo."
      cargando={plantillas.cargando} error={plantillas.error}
      acciones={!emitiendo && (
        <Btn variant="primary" onClick={() => setEmitiendo(true)}>Emitir soporte</Btn>
      )}
      onRecargar={() => { plantillas.recargar(); sospechosas.recargar();
                          emitidos.recargar(); }}
    >
      <Cifras items={[
        { label: "Plantillas", value: (plantillas.datos?.templates ?? []).length },
        { label: "Emitidos", value: docs.length },
        { label: "Sin la firma que exigen", value: sinFirma,
          tone: sinFirma ? "danger" : "ok",
          hint: sinFirma ? "El papel no prueba lo que dice probar" : "Todos firmados" },
        { label: "Reimpresiones a revisar", value: susp.length,
          tone: susp.length ? "warn" : "ok" },
      ]} />

      <Aviso />

      {/* LA CIFRA QUE IMPORTA Y NO EXISTÍA.
          Catorce plantillas declaran que exigen firma y hasta hoy NINGUNA se
          podía firmar: el tipo no estaba en la lista blanca del motor de firmas.
          Un acta de recibo sin firma no prueba que el cliente recibió conforme,
          y eso se descubre el día del reclamo — el único día en que ya no se
          puede conseguir. */}
      {sinFirma > 0 && (
        <Card tone="danger">
          <strong>{sinFirma} soporte(s) sin la firma que su plantilla exige</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            Un acta de recibo sin firma no prueba que el cliente recibió conforme,
            que es lo único para lo que existe. Ábralos y fírmelos, o pídale la
            firma a quien corresponda desde la bandeja de firmas.
          </p>
        </Card>
      )}

      {baseAjena.length > 0 && (
        <Card tone="warn">
          <strong>
            {baseAjena.length} plantilla(s) con una base legal que no rige
            {paisEntidad ? ` en ${paisEntidad}` : " donde emite esta empresa"}
          </strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
            No bloquea: el soporte sigue sirviendo para su propósito interno. Pero
            <strong> no está respaldado por la norma que la plantilla cita</strong>,
            porque esa norma es de otro país. Registre la plantilla de esta empresa
            con su propia base legal antes de usar estos soportes como respaldo
            ante una autoridad.
          </p>
          <Lista filas={baseAjena}
            cols={[["name", "Plantilla"],
                   ["legal_basis", "Norma que cita"],
                   ["legal_basis_country", "De qué país"],
                   ["plantilla_origen", "Viene de",
                    v => v === "ENTIDAD" ? "esta empresa" : "la general"],
                   ["aviso_base_legal", "Por qué"],
                   ["doc_kind", "", (v) => (
                     <Btn onClick={() => setPlantillaDe(plantillaDe === v ? null : v)}>
                       {plantillaDe === v ? "Cerrar" : "Registrar la de esta empresa"}
                     </Btn>
                   )]]} />

          {/* GOS-458 · El botón que este aviso llevaba pidiendo.
              El texto de arriba dice «registre la plantilla de esta empresa con
              su propia base legal», y NO HABÍA CÓMO:
              `POST /doc-support/templates/:docKind/entity` existía y ninguna
              pantalla lo llamaba. Un aviso que le manda al usuario hacer algo
              que el sistema no le deja hacer es peor que no avisar: lo deja
              creyendo que no entendió. */}
          {plantillaDe && (
            <PlantillaDeEmpresa
              docKind={plantillaDe}
              general={baseAjena.find(t => t.doc_kind === plantillaDe)}
              onCerrar={() => setPlantillaDe(null)}
              onHecho={() => { setPlantillaDe(null); plantillas.recargar(); }} />
          )}
        </Card>
      )}

      {emitiendo && (
        <Card>
          <strong>Emitir un soporte</strong>
          <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
            <Field label="Qué soporte *"
                   hint="La plantilla decide cuántas copias lleva, a qué áreas se reporta y si exige firma. «(base legal de otro país)» quiere decir que el papel se emite, pero esa norma no rige acá.">
              <select style={inputEstilo} value={kind} disabled={obrando}
                      onChange={e => setKind(e.target.value)}>
                <option value="">Elija…</option>
                {tsPlantillas.map(t => (
                  <option key={t.doc_kind} value={t.doc_kind}>
                    {t.name}{t.requires_signature ? " (exige firma)" : ""}
                    {t.base_legal_aplica === false
                      ? ` (base legal de ${t.legal_basis_country}, no rige acá)`
                      : ""}
                    {t.plantilla_origen === "ENTIDAD" ? " · de esta empresa" : ""}
                  </option>
                ))}
              </select>
            </Field>
            {/* El aviso de la plantilla ELEGIDA, debajo del selector: la tarjeta
                de arriba las lista todas, pero quien ya eligió una necesita
                verlo sin volver a buscar en la lista. */}
            {(() => {
              const t = tsPlantillas.find(x => x.doc_kind === kind);
              return t && t.base_legal_aplica === false ? (
                <div style={{ fontSize: 12.5, color: "var(--warn-fg)" }}>
                  {t.aviso_base_legal}
                </div>
              ) : null;
            })()}
            <div style={{ display: "grid", gap: 10,
                          gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
              <Field label="Título *">
                <input style={inputEstilo} value={titulo} disabled={obrando}
                       onChange={e => setTitulo(e.target.value)} />
              </Field>
              <Field label="Número del documento"
                     hint="Si lo deja vacío, el sistema asigna el consecutivo.">
                <input style={inputEstilo} value={numero} disabled={obrando}
                       onChange={e => setNumero(e.target.value)} />
              </Field>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn variant="primary" disabled={obrando || !kind || !titulo.trim()}
                   onClick={() => correr(
                     () => apiFetch("/doc-support/issue", { method: "POST", body: {
                       docKind: kind, title: titulo.trim(),
                       docNumber: numero || undefined } }),
                     "Soporte emitido.").then(r => { if (r) { setEmitiendo(false);
                       setKind(""); setTitulo(""); setNumero(""); } })}>
                Emitir
              </Btn>
              <Btn variant="ghost" disabled={obrando} onClick={() => setEmitiendo(false)}>
                Cancelar
              </Btn>
            </div>
          </div>
        </Card>
      )}

      {susp.length > 0 && (
        <Card tone="warn">
          <strong>Reimpresiones por encima de lo normal</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
            No bloquea, señala. Reimprimir un tiquete de báscula es precisamente cómo
            se mueve carga dos veces con un solo soporte, así que conviene mirarlo.
          </p>
          <Lista filas={susp}
            cols={[["doc_number", "Soporte"], ["doc_kind", "Tipo"],
                   ["reprints", "Reimpresiones"], ["last_reason", "Último motivo"]]} />
        </Card>
      )}

      <Card>
        <strong>Soportes emitidos</strong>
        <div style={{ marginTop: 10 }}>
          {docs.length === 0
            ? <Empty icon="○" title="Sin soportes emitidos"
                     hint="Cada momento de la operación deja el suyo." />
            : (
              <Lista filas={docs}
                cols={[
                  ["doc_number", "Número", (v, f) => v || f.issuance_code],
                  ["doc_kind", "Tipo"],
                  ["title", "Título"],
                  ["issued_at", "Emitido", fmtFecha],
                  ["status", "Estado", fmtEstado],
                  ["firmas", "Firma", (v, f) => !f.requires_signature
                    ? "no exige"
                    : v > 0 ? <Chip tone="ok">{v}</Chip>
                            : <Chip tone="danger">falta</Chip>],
                  ["reprinted_count", "Reimpresiones"],
                  ["id", "", (v, f) => (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {/* Reimprimir y anular PIDEN MOTIVO, y lo piden antes del
                          error: reimprimir un tiquete de báscula es cómo se
                          mueve carga dos veces con un solo soporte. */}
                      <AccionConMotivo etiqueta="Reimprimir" variant="default"
                        titulo="Por qué se reimprime"
                        hint="Queda en el registro y cuenta para el aviso de reimpresiones."
                        obrando={obrando}
                        onConfirmar={(m) => correr(
                          () => apiFetch(`/doc-support/issuances/${v}/reprint`,
                            { method: "POST", body: { reason: m } }),
                          "Reimpreso, con el motivo registrado.")} />
                      {f.status !== "ANULADO" && (
                        <AccionConMotivo etiqueta="Anular" variant="danger"
                          titulo="Por qué se anula"
                          hint="Un soporte emitido no se borra: se anula con motivo y queda."
                          obrando={obrando}
                          onConfirmar={(m) => correr(
                            () => apiFetch(`/doc-support/issuances/${v}/void`,
                              { method: "POST", body: { reason: m } }),
                            "Anulado, y queda en el registro.")} />
                      )}
                      {/* GOS-457 · Abrir el soporte para ver A QUIÉN se
                          distribuyó y acusar recibo. El listado no lo traía:
                          las distribuciones vienen en `GET /issuances/:id`, y
                          ninguna pantalla llamaba a esa ruta, así que no había
                          dónde ver las áreas ni dónde acusar. */}
                      <Btn onClick={() => setAbierto(abierto === v ? null : v)}>
                        {abierto === v ? "Cerrar" : "Distribución"}
                      </Btn>
                    </div>
                  )],
                ]} />
            )}
        </div>
      </Card>

      {abierto && (
        <Distribucion id={abierto} onCerrar={() => setAbierto(null)}
                      onCambio={() => emitidos.recargar()} />
      )}

      <Card>
        <strong>Plantillas de soporte</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={plantillas.datos?.templates ?? []}
            cols={[
              ["doc_kind", "Tipo"],
              ["name", "Nombre"],
              ["copies", "Copias", (v, f) => f.copies ?? f.copy_set ?? "—"],
              ["requires_signature", "Firma", (v) => v ? <Chip tone="warn" mono>sí</Chip> : "no"],
            ]} />
        </div>
      </Card>
    </PanelShell>
  );
}

// `user` llega de App: el control de versiones necesita saber QUIÉN mira, para
// no ofrecer el botón de aprobar sobre un borrador que esa misma persona
// preparó. Quien redacta no aprueba.
export function ManagementPanel({ user }) {
  const hallazgos = useDatos("/management/findings/overview");
  const lista = useDatos("/management/findings?limit=100");
  const docs = useDatos("/management/documents");
  const indic = useDatos("/management/indicators");
  const auditorias = useDatos("/management/audits");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { lista.recargar(); hallazgos.recargar(); } });

  const [abriendo, setAbriendo] = useState(false);
  const [desc, setDesc] = useState("");
  // GOS-50 · El tipo arranca vacío y las opciones las sirve el servidor.
  //
  // EL DEFECTO
  //
  // Esto decía `useState("NO_CONFORMIDAD")` y el desplegable de abajo tenía
  // escrita a mano la lista ["NO_CONFORMIDAD", "OBSERVACION",
  // "OPORTUNIDAD_MEJORA"].
  //
  // La lista del servidor es ["NC_MAYOR", "NC_MENOR", "OBSERVACION",
  // "OPORTUNIDAD", "FORTALEZA"]: DOS DE LAS TRES OPCIONES DE ESTA PANTALLA NO
  // EXISTÍAN ALLÁ. Y como el servidor no validaba contra su propia lista, se
  // guardaban en silencio.
  //
  // O sea que dos tercios de los hallazgos creados desde acá quedaban sin
  // gravedad reconocida: no disparaban la obligación de acción correctiva que
  // una no conformidad mayor tiene, y no entraban en ningún conteo del informe,
  // que agrupa por esta columna. El hallazgo existía y era invisible.
  //
  // Corregir las tres cadenas arreglaba hoy y dejaba la divergencia posible
  // mañana: son dos listas, y dos listas se separan. Ahora la pantalla no puede
  // ofrecer un valor que el servidor rechace, porque no tiene de dónde
  // inventarlo.
  const catalogos = useDatos("/management/catalogs");
  const tiposDeHallazgo = catalogos.datos?.finding_types ?? [];
  const [tipo, setTipo] = useState("");
  const [plazo, setPlazo] = useState("");

  const h = hallazgos.datos ?? {};
  const findings = lista.datos?.findings ?? [];

  return (
    <PanelShell
      titulo="Sistema de Gestión" mitico="ATENEA"
      subtitulo="ISO 9001, auditoría interna e indicadores. Un hallazgo no se cierra sin verificación de eficacia: cerrarlo con la acción ejecutada pero sin comprobar que sirvió es como no cerrarlo."
      cargando={hallazgos.cargando} error={hallazgos.error}
      acciones={!abriendo && (
        <Btn variant="primary" onClick={() => setAbriendo(true)}>Abrir hallazgo</Btn>
      )}
      onRecargar={() => { hallazgos.recargar(); lista.recargar(); docs.recargar();
                          indic.recargar(); auditorias.recargar(); }}
    >
      <Cifras items={[
        { label: "Hallazgos abiertos", value: h.open ?? 0,
          tone: (h.open ?? 0) > 0 ? "warn" : "ok" },
        { label: "Vencidos", value: h.overdue ?? 0,
          tone: (h.overdue ?? 0) > 0 ? "danger" : "ok" },
        { label: "Cerrados", value: h.closed ?? 0, tone: "ok" },
        { label: "Auditorías", value: (auditorias.datos?.audits ?? []).length },
        { label: "Indicadores", value: (indic.datos?.indicators ?? []).length },
      ]} />

      <Aviso />

      {abriendo && (
        <Card>
          <strong>Abrir un hallazgo</strong>
          <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
            <Field label="Qué se encontró *">
              <input style={inputEstilo} value={desc} disabled={obrando}
                     onChange={e => setDesc(e.target.value)}
                     placeholder="Falta el registro de calibración de la báscula 3" />
            </Field>
            <div style={{ display: "grid", gap: 10,
                          gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
              <Field label="Tipo">
                <select style={inputEstilo} value={tipo} disabled={obrando}
                        onChange={e => setTipo(e.target.value)}>
                  {/* Hasta que llegue el catálogo no hay nada que elegir, y es
                      mejor así: una opción escrita a mano acá es la que el
                      servidor rechaza. */}
                  <option value="">{tiposDeHallazgo.length ? "Elija la gravedad…" : "Cargando…"}</option>
                  {tiposDeHallazgo.map(t => (
                    <option key={t} value={t}>{t.replace(/_/g, " ").toLowerCase()}</option>
                  ))}
                </select>
              </Field>
              {/* Un hallazgo con plazo pasado nace vencido y contamina todo
                  indicador del plan de acción. El sistema avisa y no bloquea,
                  porque cargar una auditoría vieja con su fecha real es
                  legítimo. */}
              <Field label="Plazo de cierre"
                     hint="Si pone una fecha pasada el sistema avisa: el hallazgo nacería vencido.">
                <input type="date" style={inputEstilo} value={plazo} disabled={obrando}
                       onChange={e => setPlazo(e.target.value)} />
              </Field>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Btn variant="primary" disabled={obrando || !desc.trim()}
                   onClick={() => correr(
                     () => apiFetch("/management/findings", { method: "POST", body: {
                       description: desc.trim(), finding_type: tipo,
                       due_date: plazo || undefined } }),
                     "Hallazgo abierto.").then(r => { if (r) { setAbriendo(false);
                       setDesc(""); setPlazo(""); } })}>
                Abrir
              </Btn>
              <Btn variant="ghost" disabled={obrando} onClick={() => setAbriendo(false)}>
                Cancelar
              </Btn>
            </div>
          </div>
        </Card>
      )}

      {/* GOS-43 · El LISTADO de hallazgos no existía: solo el resumen con los
          conteos. Se veía «3 vencidos» y no se podía abrir ninguno. */}
      <Card tone={(h.overdue ?? 0) > 0 ? "warn" : "surface"}>
        <strong>Hallazgos</strong>
        <p style={{ margin: "6px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          Cerrar un hallazgo exige causa raíz, acción correctiva y verificación de
          eficacia. Y quien lo levanta no verifica su propio cierre.
        </p>
        <div style={{ marginTop: 10 }}>
          {findings.length === 0
            ? <Empty icon="○" title="Sin hallazgos" />
            : (
              <Lista filas={findings}
                cols={[
                  ["finding_code", "Código"],
                  ["description", "Qué se encontró"],
                  ["finding_type", "Tipo", fmtEstado],
                  ["due_date", "Plazo", (v, f) => f.vencido
                    ? <Chip tone="danger">{fmtFecha(v)}</Chip> : fmtFecha(v)],
                  ["status", "Estado", fmtEstado],
                  ["falta_para_cerrar", "Falta para cerrar",
                    (v) => !v?.length ? "—"
                      : <span style={{ fontSize: 11.5 }}>{v.join(", ")}</span>],
                  ["id", "", (v, f) => f.status === "CERRADO" ? null : (
                    <AccionConMotivo etiqueta="Cerrar" variant="primary"
                      titulo="Verificación de eficacia"
                      hint="Qué comprueba que la acción sirvió. Sin esto no se cierra: cerrarlo con la acción ejecutada pero sin comprobar que sirvió es como no cerrarlo."
                      obrando={obrando}
                      onConfirmar={(m) => correr(
                        () => apiFetch(`/management/findings/${v}/close`,
                          { method: "POST", body: { effectivenessCheck: m } }),
                        "Hallazgo cerrado con su verificación.")} />
                  )],
                ]} />
            )}
        </div>
      </Card>

      {/* GOS-217 · Riesgos, programa de auditoría y revisión por la dirección.
          Las tres tablas tenían columnas completas y nadie las escribía: un
          sistema de gestión sin riesgos no tiene de qué hablar en su revisión,
          había auditorías sin programa que las planeara, y la revisión por la
          dirección es un requisito EXPLÍCITO de la norma que no se podía
          registrar. */}
      <SistemaDeGestion />

      {/* GOS-216 · Las capacitaciones y su asistencia firmada. Las dos tablas
          estaban vacías porque nada las escribía, y la COBERTURA se calcula
          sobre la de asistencia: el indicador daba cero para siempre. Va antes
          de los indicadores porque es de donde sale una de sus cifras. */}
      <Capacitaciones />

      {/* GOS-209 · La pantalla de indicadores. La lista de abajo mostraba el
          catálogo —código, meta, periodicidad— y los doce indicadores sembrados
          NO SE PODÍAN MEDIR: `POST /indicators/:id/record` no tenía pantalla, y
          ninguna consulta devolvía los valores. */}
      <Indicadores />

      <Card>
        <strong>Indicadores · catálogo</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={indic.datos?.indicators ?? []}
            /* GOS-137 · `periodicity` y no `frequency`: la columna de la base se
               llama así, y «Frecuencia» salía EN BLANCO en todos los
               indicadores. Lo encontró la detectora nueva de campos de tabla,
               no una persona mirando la pantalla. */
            cols={[["code", "Código"], ["name", "Indicador"],
                   ["target", "Meta", fmtNum], ["unit", "Unidad"],
                   ["periodicity", "Frecuencia"]]}
            vacio={{ title: "Sin indicadores" }} />
        </div>
      </Card>

      {/* GOS-58 · La lista de verificación por fin se puede responder.
          Antes las auditorías solo aparecían como «Auditorías: 3» en la tira de
          cifras, sin forma de abrir ninguna, y el porcentaje de cumplimiento
          —que es el número que este módulo existe para producir— era nulo
          invariablemente porque nadie podía escribir el resultado. */}
      <ListaDeVerificacion auditorias={auditorias.datos?.audits ?? []} />

      {/* GOS-61 · El calendario de festivos, resaltados como AVISO.
          El dueño lo pidió así: «Si, cárgalo completo para tener fechas claras.
          Resalta los festivos como alerta no de festivo». Va en gestión porque
          de acá salen los plazos de los hallazgos y las auditorías, y porque es
          el único panel que no es de un módulo operativo concreto: el
          calendario lo necesitan todos. */}
      <CalendarioFestivos />

      <Card>
        <strong>Documentos del sistema</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={docs.datos?.documents ?? []}
            /* GOS-139 · `title` y no `name`: es el nombre de la columna, y
               «Documento» salía EN BLANCO en toda la tabla. `process_code` sí
               se conserva: lo que faltaba era que la API lo devolviera, porque
               una columna «Proceso» con el id adentro no dice nada. */
            cols={[["code", "Código"], ["title", "Documento"],
                   ["doc_type", "Tipo"], ["process_code", "Proceso"]]}
            vacio={{ title: "Sin documentos" }} />
        </div>
      </Card>
      {/* GOS-182 · Gobernanza operativa. Va dentro de gestión porque es lo
          mismo: quién responde por qué, y qué está vencido. El módulo entero
          no tenía una línea de frontend que lo llamara. */}
      {/* GOS-183 · El control de versiones. La aprobación existía sin que
          nunca pudiera haber una versión que aprobar. */}
      <VersionesDeDocumento user={user} />

      <Gobernanza />

    </PanelShell>
  );
}

// ─── GOS-319 · GUARDAR UN COSTEO DE AGRO ────────────────────────────────────
//
// EL HUECO, Y ES EL ÚLTIMO DE LAS CATORCE
//
// `POST /agro/costings` no lo llamaba ninguna pantalla. El panel calcula el
// VALOR EN ADUANA con cuatro cifras y nada más: el costeo completo —arancel,
// IVA, merma, costos en puerto, margen y precio de venta por tonelada— se podía
// calcular, mirar en pantalla, y perder.
//
// Lo dice el comentario de la ruta: «la etapa COSTOS de la cadena no tenía de
// dónde sacar el dato». Una escritura sin pantalla que rompe una cadena entera.
//
// POR QUÉ NO BASTABA CON «UN BOTÓN DE GUARDAR»
//
// El formulario de arriba toma CUATRO cifras y el costeo toma DOCE. Un botón de
// guardar sobre ese formulario habría guardado un costeo con arancel cero, IVA
// cero y margen cero — y un costeo con margen cero no es incompleto: dice que se
// vende al costo.
//
// TRES COSAS QUE ESTA PANTALLA DICE
//
// 1 · EL INCOTERM DECIDE QUÉ NO SE SUMA. En CIF el flete y el seguro ya vienen
//     en el precio del proveedor; sumarlos los cuenta dos veces. El motor ya lo
//     resuelve —hay prueba de que en CIF el flete entra en cero—, pero si la
//     pantalla no lo dice, alguien teclea el flete «para que quede completo».
//
// 2 · LAS CIFRAS QUE SE MUESTRAN SON LAS DEL MOTOR. La ruta recalcula a
//     propósito: «un costeo guardado con cifras que no salen del motor no se
//     puede auditar». Mostrar lo tecleado haría creer que se guardó eso.
//
// 3 · LA TRM ES OBLIGATORIA y tiene su propio lector, con el rango de
//     plausibilidad del par peso/dólar. Sin ella el motor no puede pasar de
//     dólares a pesos y todo lo demás sobra.
function GuardarCosteo({ productos, onGuardado }) {
  const [abierto, setAbierto] = useState(false);
  const [f, setF] = useState({
    incoterm: "CIF", product_id: "", quantity_t: "",
    fobUsdT: "", freightUsdT: "", insurancePct: "", trm: "",
    tariffPct: "", vatPct: "", vatExcluded: false,
    portCostCopT: "", storageCopT: "", packagingCopT: "", shrinkagePct: "",
    inlandFreightCopT: "", financialCopT: "", overheadCopT: "", marginPct: "",
  });
  const [res, setRes] = useState(null);
  const [obrando, setObrando] = useState(false);

  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }));
  // Vacío es vacío y cero es cero: un margen de cero es una decisión —vender al
  // costo— y `|| 0` la confundiría con «no lo escribí».
  const n = (v) => String(v).trim() === "" ? undefined : String(v).trim();

  // En CIF el flete y el seguro ya vienen incluidos. Se deshabilitan en vez de
  // esconderse: esconderlos haría creer que el costeo los ignoró.
  const yaIncluidos = ["CIF", "CIP", "DAP", "DDP"].includes(f.incoterm);

  async function guardar() {
    setObrando(true); setRes(null);
    try {
      const r = await apiFetch("/agro/costings", { method: "POST", body: {
        incoterm: f.incoterm,
        product_id: n(f.product_id), quantity_t: n(f.quantity_t),
        fobUsdT: n(f.fobUsdT), freightUsdT: n(f.freightUsdT),
        insurancePct: n(f.insurancePct), trm: n(f.trm),
        tariffPct: n(f.tariffPct), vatPct: n(f.vatPct),
        vatExcluded: f.vatExcluded === true,
        portCostCopT: n(f.portCostCopT), storageCopT: n(f.storageCopT),
        packagingCopT: n(f.packagingCopT), shrinkagePct: n(f.shrinkagePct),
        inlandFreightCopT: n(f.inlandFreightCopT),
        financialCopT: n(f.financialCopT), overheadCopT: n(f.overheadCopT),
        marginPct: n(f.marginPct) } });
      setRes(r);
      if (r?.ok) onGuardado?.();
    } catch (e) { setRes({ ok: false, error: e.message }); }
    finally { setObrando(false); }
  }

  if (!abierto) {
    return (
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div>
            <strong>Costeo completo</strong>
            <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
              Hasta el precio de venta por tonelada. Es lo que la etapa de costos
              de la operación lee después.
            </p>
          </div>
          <Btn variant="primary" onClick={() => setAbierto(true)}>Costear</Btn>
        </div>
      </Card>
    );
  }

  const campos = [
    ["fobUsdT", "FOB USD/t *", null],
    ["freightUsdT", "Flete USD/t", yaIncluidos],
    ["insurancePct", "Seguro %", yaIncluidos],
    ["trm", "TRM *", null],
    ["tariffPct", "Arancel %", null],
    ["vatPct", "IVA %", null],
    ["portCostCopT", "Puerto COP/t", null],
    ["storageCopT", "Almacenaje COP/t", null],
    ["packagingCopT", "Ensacado COP/t", null],
    ["shrinkagePct", "Merma %", null],
    ["inlandFreightCopT", "Flete interno COP/t", null],
    ["financialCopT", "Financiero COP/t", null],
    ["overheadCopT", "Indirectos COP/t", null],
    ["marginPct", "Margen %", null],
  ];

  return (
    <Card>
      <strong>Costeo completo</strong>

      <div style={{ marginTop: 10, display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Incoterm *"
               hint="Decide qué NO se suma: en CIF el flete y el seguro ya vienen en el precio.">
          <select style={inputEstilo} value={f.incoterm} disabled={obrando}
                  onChange={set("incoterm")}>
            {["FOB", "CFR", "CIF", "DAP", "DDP", "EXW", "FCA", "CPT", "CIP"]
              .map(i => <option key={i} value={i}>{i}</option>)}
          </select>
        </Field>
        <Field label="Producto">
          <select style={inputEstilo} value={f.product_id} disabled={obrando}
                  onChange={set("product_id")}>
            <option value="">—</option>
            {(productos ?? []).map(p => (
              <option key={p.id} value={p.id}>{p.name || p.code}</option>
            ))}
          </select>
        </Field>
        <Field label="Toneladas" hint="Se compara contra la historia de esta empresa.">
          <input style={inputEstilo} value={f.quantity_t} disabled={obrando}
                 onChange={set("quantity_t")} />
        </Field>
        {campos.map(([k, etiqueta, apagado]) => (
          <Field key={k} label={etiqueta}
                 hint={apagado ? "Ya incluido en este incoterm." : undefined}>
            <input style={inputEstilo} value={f[k]} disabled={obrando || !!apagado}
                   onChange={set(k)} />
          </Field>
        ))}
      </div>

      <label style={{ marginTop: 10, display: "flex", gap: 8,
                      alignItems: "center", fontSize: 12.5, cursor: "pointer" }}>
        <input type="checkbox" checked={f.vatExcluded} disabled={obrando}
               onChange={e => setF(v => ({ ...v, vatExcluded: e.target.checked }))} />
        <span>El producto está <strong>excluido de IVA</strong>.</span>
      </label>

      <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
        <Btn variant="primary"
             disabled={obrando || !String(f.fobUsdT).trim() || !String(f.trm).trim()}
             onClick={guardar}>Guardar costeo</Btn>
        <Btn variant="ghost" disabled={obrando}
             onClick={() => { setAbierto(false); setRes(null); }}>Cerrar</Btn>
      </div>

      {res && !res.ok && (
        <Card tone="danger" compact style={{ marginTop: 12 }}>
          {res.detail || res.error || "No se pudo guardar."}
        </Card>
      )}

      {res?.ok && (
        <Card tone="ok" compact style={{ marginTop: 12 }}>
          <strong>Costeo {res.costing_code} guardado</strong>
          {/* LAS CIFRAS SON LAS DEL MOTOR, no las tecleadas: la ruta recalcula
              para que el costeo guardado se pueda auditar. */}
          <div style={{ marginTop: 6, display: "grid", gap: 3, fontSize: 12.5 }}>
            <div>
              <span style={{ color: "var(--muted)" }}>Costo total: </span>
              {res.costing?.total_cost_cop_t} COP/t
            </div>
            <div>
              <span style={{ color: "var(--muted)" }}>Precio de venta: </span>
              <strong>{res.costing?.sale_price_cop_t} COP/t</strong>
            </div>
          </div>
          {(res.warnings ?? []).map((w, i) => (
            <p key={i} style={{ margin: "6px 0 0", fontSize: 12.5,
                                lineHeight: 1.55, color: "var(--warn-fg)" }}>
              {w.mensaje}
            </p>
          ))}
        </Card>
      )}
    </Card>
  );
}

export function AgroPanel() {
  const prods = useDatos("/agro/products");
  const costeos = useDatos("/agro/costings");
  const pres = useDatos("/agro/presentations");

  const [cif, setCif] = useState({ fobUsdT: "", freightUsdT: "", insurancePct: "", incoterm: "FOB" });
  const [res, setRes] = useState(null);

  async function calcular() {
    try {
      setRes(await apiFetch("/agro/cif", { method: "POST", body: {
        fobUsdT: Number(cif.fobUsdT) || 0,
        freightUsdT: Number(cif.freightUsdT) || 0,
        insurancePct: Number(cif.insurancePct) || 0,
        incoterm: cif.incoterm,
      }}));
    } catch (e) { setRes({ ok: false, error: e.message }); }
  }

  return (
    <PanelShell
      titulo="Agronegocios" mitico="DEMÉTER"
      subtitulo="Fertilizantes, costeo CIF y FOB, ensacado y granel. El incoterm decide qué trae ya incluido el precio del proveedor: sumar el seguro a un precio CIF lo cuenta dos veces."
      cargando={prods.cargando} error={prods.error}
      onRecargar={() => { prods.recargar(); costeos.recargar(); pres.recargar(); }}
    >
      <Cifras items={[
        { label: "Productos", value: (prods.datos?.products ?? []).length },
        { label: "Presentaciones", value: (pres.datos?.presentations ?? []).length },
        { label: "Costeos guardados", value: (costeos.datos?.costings ?? []).length },
      ]} />

      <GuardarCosteo productos={prods.datos?.products ?? []}
                     onGuardado={() => costeos.recargar()} />

      <Card tone="info">
        <strong>Valor en aduana</strong>
        <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
          El incoterm determina qué falta sumar. En CIF el flete y el seguro ya vienen
          incluidos, así que no se suman.
        </p>
        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
          <Field label="FOB USD/t">
            <input inputMode="decimal" value={cif.fobUsdT}
              onChange={e => setCif(c => ({ ...c, fobUsdT: e.target.value }))} />
          </Field>
          <Field label="Flete USD/t">
            <input inputMode="decimal" value={cif.freightUsdT}
              onChange={e => setCif(c => ({ ...c, freightUsdT: e.target.value }))} />
          </Field>
          <Field label="Seguro %">
            <input inputMode="decimal" value={cif.insurancePct}
              onChange={e => setCif(c => ({ ...c, insurancePct: e.target.value }))} />
          </Field>
          <Field label="Incoterm">
            <select value={cif.incoterm}
              onChange={e => setCif(c => ({ ...c, incoterm: e.target.value }))}>
              {["FOB", "CFR", "CIF", "DAP", "DDP", "EXW", "FCA", "CPT", "CIP"]
                .map(i => <option key={i} value={i}>{i}</option>)}
            </select>
          </Field>
        </div>
        <div style={{ marginTop: 10 }}>
          <Btn variant="primary" onClick={calcular}>Calcular</Btn>
        </div>
        {res && (res.ok === false
          ? <Card tone="danger" compact style={{ marginTop: 10 }}>{res.error ?? res.detail}</Card>
          : <div style={{ marginTop: 12 }}>
              <Cifras items={[
                { label: "Precio", value: fmtMoneda(res.price) },
                { label: "Flete a sumar", value: fmtMoneda(res.freight),
                  hint: res.freight === 0 ? "Ya incluido en el incoterm" : null },
                { label: "Seguro a sumar", value: fmtMoneda(res.insurance),
                  hint: res.insurance === 0 ? "Ya incluido en el incoterm" : null },
                { label: "Valor en aduana", value: fmtMoneda(res.cif), tone: "ok" },
              ]} />
            </div>)}
      </Card>

      <Agro />

      <Card>
        <strong>Fertilizantes</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={prods.datos?.products ?? []}
            cols={[
              ["code", "Código"], ["commercial_name", "Producto"],
              ["product_type", "Tipo"],
              ["n_pct", "N %", fmtNum], ["p2o5_pct", "P₂O₅ %", fmtNum],
              ["k2o_pct", "K₂O %", fmtNum],
              ["requires_ica", "ICA", (v) => v ? <Chip tone="warn" mono>requiere</Chip> : "no"],
            ]}
            vacio={{ title: "Sin productos" }} />
        </div>
      </Card>
    </PanelShell>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PALES — Animales vivos
// ─────────────────────────────────────────────────────────────────────────────

export function LivestockPanel() {
  const especies = useDatos("/livestock/species");
  const autoridades = useDatos("/livestock/authorities");
  const lotes = useDatos("/livestock/lots");

  const [cap, setCap] = useState({ usableAreaM2: "", speciesFamily: "BOVINO",
                                   weightKg: "", climateFactor: "0" });
  const [res, setRes] = useState(null);

  async function calcular() {
    try {
      setRes(await apiFetch("/livestock/capacity", { method: "POST", body: {
        usableAreaM2: Number(cap.usableAreaM2) || 0,
        speciesFamily: cap.speciesFamily,
        weightKg: Number(cap.weightKg) || 0,
        climateFactor: Number(cap.climateFactor) || 0,
      }}));
    } catch (e) { setRes({ ok: false, error: e.message }); }
  }

  const familias = [...new Set((especies.datos?.species ?? []).map(s => s.family))];

  return (
    <PanelShell
      titulo="Animales Vivos" mitico="PALES"
      subtitulo="La deidad protectora de los rebaños. El espacio por cabeza sigue un modelo alométrico —área = k × peso^0,66— y no una tabla de cifras fijas, porque la norma cambia por país y una tabla quemada en el código envejece mal."
      cargando={especies.cargando} error={especies.error}
      onRecargar={() => { especies.recargar(); autoridades.recargar(); lotes.recargar(); }}
    >
      <Cifras items={[
        { label: "Especies activas", value: (especies.datos?.species ?? []).length },
        { label: "Autoridades sanitarias", value: (autoridades.datos?.authorities ?? []).length },
        { label: "Lotes", value: (lotes.datos?.lots ?? []).length },
      ]} />

      <Card tone="info">
        <strong>Capacidad del vehículo o bodega</strong>
        <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
          El factor climático importa: la misma área lleva menos cabezas en travesía
          cálida, y la ruta a los países árabes lo es.
        </p>
        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
          <Field label="Área útil m²">
            <input inputMode="decimal" value={cap.usableAreaM2}
              onChange={e => setCap(c => ({ ...c, usableAreaM2: e.target.value }))} />
          </Field>
          <Field label="Familia">
            <select value={cap.speciesFamily}
              onChange={e => setCap(c => ({ ...c, speciesFamily: e.target.value }))}>
              {(familias.length ? familias : ["BOVINO", "BUFALINO", "OVINO", "CAPRINO"])
                .map(f => <option key={f} value={f}>{f}</option>)}
            </select>
          </Field>
          <Field label="Peso kg/cabeza">
            <input inputMode="decimal" value={cap.weightKg}
              onChange={e => setCap(c => ({ ...c, weightKg: e.target.value }))} />
          </Field>
          <Field label="Factor climático %" hint="0 en clima templado">
            <input inputMode="decimal" value={cap.climateFactor}
              onChange={e => setCap(c => ({ ...c, climateFactor: e.target.value }))} />
          </Field>
        </div>
        <div style={{ marginTop: 10 }}>
          <Btn variant="primary" onClick={calcular}>Calcular</Btn>
        </div>
        {res && (res.ok === false
          ? <Card tone="danger" compact style={{ marginTop: 10 }}>{res.error ?? res.detail}</Card>
          : <div style={{ marginTop: 12 }}>
              {/* ─── GOS-293 · LAS TRES CIFRAS ESTABAN EN BLANCO ──────────────
                  Esta pantalla leía `area_per_head_m2`, `head_capacity` y
                  `required_area_m2`, y el servicio NO devuelve ninguno de los
                  tres: devuelve `m2_per_head_min/max`, `capacity_max` y
                  `capacity_recommended`. Medido: con 30 m² de bovino pesado el
                  servidor calcula 23 cabezas máximo y 18 recomendadas, y la
                  pantalla mostraba tres casillas vacías con sus etiquetas
                  puestas — que es la pantalla en blanco en su forma más
                  engañosa, porque parece que funciona.

                  Se muestran las DOS capacidades y no una: el máximo legal y la
                  carga recomendada son decisiones distintas, y quedarse con una
                  escondería la otra. Y el área por cabeza va como BANDA, que es
                  como la norma la expresa. */}
              <Cifras items={[
                { label: "Categoría", value: res.category ?? "—" },
                { label: "m² por cabeza",
                  value: `${fmtNum(res.m2_per_head_min)} – ${fmtNum(res.m2_per_head_max)}`,
                  unit: "m²" },
                { label: "Cabezas (máximo)", value: res.capacity_max, tone: "ok" },
                { label: "Cabezas (recomendado)", value: res.capacity_recommended },
              ]} />
              {res.source && (
                <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--muted)" }}>
                  Fuente: {res.source}
                  {res.verified ? "" : " · sin verificar contra el texto oficial"}
                </p>
              )}
              {res.warning && <Card tone="warn" compact style={{ marginTop: 10 }}>{res.warning}</Card>}
            </div>)}
      </Card>

      <Card>
        <strong>Especies</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={especies.datos?.species ?? []}
            cols={[
              ["code", "Código"], ["name", "Especie"],
              ["scientific_name", "Nombre científico"],
              ["family", "Familia"],
              ["avg_weight_kg", "Peso medio", (v) => `${fmtNum(v, null, 0)} kg`],
              ["space_m2_head", "m²/cabeza", (v) => fmtNum(v)],
            ]} />
        </div>
      </Card>

      <Card>
        <strong>Autoridades sanitarias por país</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={autoridades.datos?.authorities ?? []}
            /* GOS-137 · `role_kind` y no `scope`: es el nombre de la columna, y
               «Alcance» salía EN BLANCO en toda la tabla de autoridades
               sanitarias. Mismo hallazgo de la misma detectora. */
            cols={[["country_code", "País"], ["country_name", "Nombre"],
                   ["authority_name", "Autoridad"], ["acronym", "Sigla"],
                   ["role_kind", "Alcance"]]} />
        </div>
      </Card>

      {/* GOS-170 · Lo que este panel no podía hacer: DECIDIR y DICTAMINAR.
          Leía las especies, los perfiles por país y las autoridades
          sanitarias. Los cuatro endpoints que deciden si un lote sale
          —densidad de carga, plan de viaje con descansos, alistamiento del
          vehículo y el dictamen de aptitud del veterinario— no tenían
          pantalla. Los tres primeros son cálculos previos al cargue; el cuarto
          es un acto que se guarda y del que depende que el lote salga. */}
      <Ganaderia />
    </PanelShell>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CRONOS — Tarifario portuario
// ─────────────────────────────────────────────────────────────────────────────

export function TariffsPanel() {
  const terminales = useDatos("/tariffs/terminals");
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => terminales.recargar() });
  const [registrando, setRegistrando] = useState(false);
  const [t, setT] = useState({
    code: "", name: "", port_code: "", port_name: "", operator: "",
    terminal_kind: "MULTIPROPOSITO", notes: "",
    has_storage: false, has_bagging: false,
    has_inland_transport: false, has_direct_truck_load: false,
  });
  const set = (k, v) => setT(x => ({ ...x, [k]: v }));

  const lista = terminales.datos?.terminals ?? [];
  const puertos = [...new Set(lista.map(x => x.port_code).filter(Boolean))];

  return (
    <PanelShell
      titulo="Tarifario Portuario" mitico="CRONOS"
      subtitulo="Señor del tiempo, que mide lo que cuesta cada día. Un puerto tiene varios muelles y cada sociedad portuaria ofrece lo suyo: hay terminales que solo descargan y obligan a contratar ensacado, bodega y transporte por aparte."
      cargando={terminales.cargando} error={terminales.error}
      acciones={!registrando && (
        <Btn variant="primary" onClick={() => setRegistrando(true)}>
          Registrar terminal
        </Btn>
      )}
      onRecargar={() => terminales.recargar()}
    >
      <Cifras items={[
        { label: "Terminales", value: lista.length },
        { label: "Puertos", value: puertos.length,
          hint: puertos.join(", ") || "—" },
      ]} />

      <Aviso />

      {/* LO QUE EL DUEÑO SEÑALÓ, DICHO EN LA PANTALLA.
          «Recuerda que en Colombia hay varios puertos y sociedades portuarias:
          Cartagena, Santa Marta, Buenaventura.»

          El registro tiene cinco terminales y todas son de Barranquilla. No las
          agrego yo: cada sociedad portuaria se registra con su operador y con
          QUÉ PRESTA, y una terminal a la que yo le atribuya ensacado terminaría
          citada en una oferta a un cliente. El formulario es para que lo haga
          quien lo sabe. */}
      {puertos.length <= 1 && lista.length > 0 && (
        <Card tone="warn">
          <strong>El registro solo conoce {puertos[0] || "un puerto"}</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            En Colombia operan varios puertos y sociedades portuarias —Cartagena,
            Santa Marta, Buenaventura— y en Brasil también. Cada una se registra
            con su operador y con qué presta: descargue directo, almacenaje,
            ensacado, transporte interno, cargue a camión.
            <br /><br />
            Esos datos no los puede poner el sistema: una terminal a la que se le
            atribuya un servicio que no presta termina citada en una oferta a un
            cliente. Regístrelas con el botón de arriba.
          </p>
        </Card>
      )}

      {registrando && (
        <Card>
          <strong>Registrar una terminal o sociedad portuaria</strong>
          <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
            <div style={{ display: "grid", gap: 10,
                          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
              <Field label="Código *" hint="Corto y único. Va en el consecutivo de los documentos del sitio.">
                <input style={inputEstilo} value={t.code} disabled={obrando}
                       onChange={e => set("code", e.target.value.toUpperCase())}
                       placeholder="SPRC" />
              </Field>
              <Field label="Nombre *">
                <input style={inputEstilo} value={t.name} disabled={obrando}
                       onChange={e => set("name", e.target.value)}
                       placeholder="Sociedad Portuaria Regional de Cartagena" />
              </Field>
              <Field label="Puerto *" hint="El código del puerto: BAQ, CTG, SMR, BUN…">
                <input style={inputEstilo} value={t.port_code} disabled={obrando}
                       onChange={e => set("port_code", e.target.value.toUpperCase())}
                       placeholder="CTG" />
              </Field>
              <Field label="Ciudad del puerto">
                <input style={inputEstilo} value={t.port_name} disabled={obrando}
                       onChange={e => set("port_name", e.target.value)}
                       placeholder="Cartagena" />
              </Field>
              <Field label="Operador *">
                <input style={inputEstilo} value={t.operator} disabled={obrando}
                       onChange={e => set("operator", e.target.value)} />
              </Field>
              <Field label="Tipo">
                <select style={inputEstilo} value={t.terminal_kind} disabled={obrando}
                        onChange={e => set("terminal_kind", e.target.value)}>
                  {["MULTIPROPOSITO", "GRANEL_SOLIDO", "GRANEL_LIQUIDO",
                    "CONTENEDORES", "ZONA_FRANCA"].map(k => (
                    <option key={k} value={k}>{k.replace(/_/g, " ").toLowerCase()}</option>
                  ))}
                </select>
              </Field>
            </div>

            {/* QUÉ PRESTA. Es lo que decide si hay que contratar ensacado,
                bodega y transporte por aparte, y es la razón de que este módulo
                exista. Marcar de más aquí hace que una cotización salga sin
                costos que sí van. */}
            <div>
              <strong style={{ fontSize: 13 }}>Qué presta esta terminal</strong>
              <p style={{ margin: "4px 0 8px", fontSize: 11.5, color: "var(--muted)" }}>
                Marque solo lo que presta de verdad. Lo que no esté marcado hay que
                contratarlo aparte, y es lo que el costeo va a sumar.
              </p>
              <div style={{ display: "grid", gap: 6,
                            gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
                {[["has_storage", "Almacenaje en bodega"],
                  ["has_bagging", "Ensacado"],
                  ["has_inland_transport", "Transporte interno"],
                  ["has_direct_truck_load", "Cargue directo a camión"]].map(([k, l]) => (
                  <label key={k} style={{ display: "flex", gap: 8, fontSize: 12.5,
                                          cursor: "pointer" }}>
                    <input type="checkbox" checked={t[k]} disabled={obrando}
                           onChange={e => set(k, e.target.checked)} />
                    {l}
                  </label>
                ))}
              </div>
            </div>

            <Field label="Notas"
                   hint="Lo que hay que saber al cotizar en esta terminal.">
              <input style={inputEstilo} value={t.notes} disabled={obrando}
                     onChange={e => set("notes", e.target.value)} />
            </Field>

            <div style={{ display: "flex", gap: 8 }}>
              <Btn variant="primary"
                   disabled={obrando || !t.code || !t.name || !t.port_code || !t.operator}
                   onClick={() => correr(
                     () => apiFetch("/tariffs/terminals", { method: "POST", body: t }),
                     `Terminal ${t.code} registrada.`).then(r => {
                       if (r) { setRegistrando(false);
                         setT({ code: "", name: "", port_code: "", port_name: "",
                                operator: "", terminal_kind: "MULTIPROPOSITO", notes: "",
                                has_storage: false, has_bagging: false,
                                has_inland_transport: false, has_direct_truck_load: false }); }
                     })}>
                Registrar
              </Btn>
              <Btn variant="ghost" disabled={obrando} onClick={() => setRegistrando(false)}>
                Cancelar
              </Btn>
            </div>
          </div>
        </Card>
      )}

      <Card>
        <strong>Terminales y sociedades portuarias</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={lista}
            cols={[
              ["code", "Código"], ["name", "Terminal"],
              ["port_code", "Puerto"], ["operator", "Operador"],
              ["has_storage", "Bodega", (v) => v ? "sí" : "no"],
              ["has_bagging", "Ensacado", (v) => v ? "sí" : "no"],
              ["services", "Servicios"],
            ]}
            vacio={{ title: "Sin terminales cargadas" }} />
        </div>
      </Card>

      {/* GOS-163 · Lo que este panel no podía hacer: LIQUIDAR.
          Leía los terminales y permitía registrarlos, y los cuatro endpoints
          que hacen el trabajo del módulo —calcular, liquidar, aprobar y
          comparar muelles— no tenían pantalla. Eso es PLATA: una liquidación de
          tarifas portuarias es lo que el terminal le cobra a GLV y lo que GLV
          le repercute al cliente, y el número salía de una hoja de cálculo por
          fuera del sistema.
          Va DENTRO de este panel y no en una entrada nueva del menú: un
          componente sin camino desde el menú es el mismo hueco con otra
          forma. */}
      <Tarifas />

      {/* GOS-214 · Qué presta cada muelle y qué hay que contratar aparte. El
          endpoint comparaba la cadena de servicios contra lo que el terminal
          presta y no tenía pantalla: la pregunta que se hace ANTES de elegir
          dónde atracar no se podía hacer, y lo que el muelle no presta se
          descubría con el buque ya atracado. */}
      <div style={{ marginTop: 16 }}>
        <CoberturaDeMuelle />
      </div>
    </PanelShell>
  );
}

export function SstPanel() {
  // GOS-62 · Quién es quien mira, para que la pantalla de credenciales no
  // ofrezca verificar la propia —el servidor lo niega, y ofrecer lo que va a
  // ser rechazado es peor que no ofrecerlo—.
  //
  // Declarado ACÁ y no dentro del JSX: un hook enterrado en el árbol funciona
  // hasta el día en que alguien lo mete en una rama condicional, y entonces
  // rompe el orden de los hooks de todo el panel.
  const yo = useDatos("/auth/me");
  const planes = useDatos("/sst/plans");   // GOS-32: era "/sst/annual-plans", que no existe
  const permisos = useDatos("/sst/permits?limit=50");

  // GOS-449 · Cerrar y anular un permiso de trabajo.
  //
  // Las dos rutas existían desde antes y NINGUNA pantalla las llamaba: lo
  // destapó el barrido de GOS-448, que hasta entonces las daba por cubiertas
  // porque otro módulo tenía un `/close` en su camino.
  //
  // Un permiso de ALTURAS o de ESPACIO CONFINADO que se abre y nunca se cierra
  // queda vigente para siempre: el sistema diría que hay gente autorizada a
  // subir a un andamio meses después de que el trabajo terminó.
  const { Aviso: AvisoPermiso, ...accionPermiso } = useAccion({ onHecho: () => permisos.recargar() });
  const [abierto, setAbierto] = useState(null);

  const lista = permisos.datos?.permits ?? [];

  return (
    <PanelShell
      titulo="Seguridad y Salud" mitico="HIGEA"
      subtitulo="Diosa de la salud y la prevención. Matriz de riesgos por GTC 45, permisos de trabajo, entrega de elementos de protección y formatos para firmar en tableta o móvil."
      cargando={planes.cargando || permisos.cargando}
      error={planes.error || permisos.error}
      onRecargar={() => { planes.recargar(); permisos.recargar(); }}
    >
      {/* GOS-58 · Lo PENDIENTE va primero, antes del inventario.
          Quien abre esta pantalla por la mañana necesita saber qué tiene
          atrasado, no recorrer la lista completa de permisos. Y los dos
          pendientes de acá tienen consecuencia: un plazo legal con la ARL y una
          acción correctiva que nadie debe. */}
      <PendientesSst />

      {/* GOS-62 · Las credenciales profesionales.
          Van en SST porque es el panel de la gente y de lo que la habilita:
          acá están los exámenes médicos y los permisos de trabajo, que son lo
          mismo —papeles con vencimiento que deciden qué puede hacer alguien—.
          El dueño las pidió para zootecnistas, expertos en auditoría «y otros
          relevantes». */}
      <Credenciales user={yo.datos} />

      {/* GOS-38 · Los permisos de trabajo son el primer formato con celda de
          firma, y no por casualidad: en un permiso de alturas la firma es lo
          único que separa a alguien de subirse a un andamio. Hasta ahora el
          sistema registraba firmas por API y no tenía dónde hacerse clic. */}
      <Card>
        <strong>Permisos de trabajo</strong>
        <p style={{ margin: "6px 0 12px", fontSize: 13, opacity: .75 }}>
          Abra un permiso para ver sus firmas, firmarlo, o mandarlo a quien
          deba firmarlo.
        </p>

        {lista.length === 0
          ? <Empty icon="○" title="Sin permisos emitidos" />
          : (
            <div style={{ display: "grid", gap: 8 }}>
              {/* GOS-449 · El aviso de la acción va ACÁ y no dentro de la
                  fila: dentro se pintaría uno por permiso, y el mensaje de
                  «cerrado» saldría tantas veces como permisos haya en la
                  lista. Sin pintarlo en ningún lado, cerrar un permiso no
                  diría nada —ni éxito ni el motivo del rechazo—. */}
              <AvisoPermiso />
              {lista.map(p => {
                const firmado = (p.signatures ?? []).some(s => !s.revoked_at);
                return (
                  <div key={p.id} style={{ border: "1px solid var(--line)",
                                           borderRadius: 8, padding: "10px 12px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between",
                                  alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                                      flexWrap: "wrap" }}>
                          <strong style={{ fontSize: 13.5 }}>{p.permit_number}</strong>
                          <Chip tone="info">{p.permit_type}</Chip>
                          <Chip tone={p.effective_status === "VENCIDO" ? "danger" : "neutral"}>
                            {fmtEstado(p.effective_status || p.status)}
                          </Chip>
                          {/* Que un permiso esté sin firmar es lo que hay que
                              ver de un vistazo: un permiso abierto y sin firma
                              es alguien trabajando sin autorización. */}
                          {firmado
                            ? <Chip tone="ok">firmado</Chip>
                            : <Chip tone="warn">sin firmar</Chip>}
                        </div>
                        <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
                          {p.task} · vigente {fmtFecha(p.valid_from)} a {fmtFecha(p.valid_until)}
                        </div>
                      </div>
                      <Btn onClick={() => setAbierto(abierto === p.id ? null : p.id)}>
                        {/* GOS-449 · Decía «Cerrar», y lo que cierra es este
                            panel, no el permiso. Con el botón de cerrar el
                            permiso al lado, dos «Cerrar» en la misma fila de un
                            registro de seguridad invitan al clic equivocado. */}
                        {abierto === p.id ? "Ocultar firmas" : "Firmas"}
                      </Btn>

                      {/* Sólo desde ABIERTO: el servidor responde NOT_OPEN en
                          cualquier otro estado, y un botón que va a ser
                          rechazado enseña que los botones mienten. */}
                      {p.status === "ABIERTO" && (
                        <Btn variant="primary" disabled={accionPermiso.obrando}
                             onClick={() => accionPermiso.correr(
                               () => apiFetch(`/sst/permits/${p.id}/close`, { method: "POST" }),
                               `Permiso ${p.permit_number} cerrado`)}>
                          Cerrar permiso
                        </Btn>
                      )}

                      {/* Anular pide MOTIVO —el servidor lo exige— y sólo tiene
                          sentido sobre uno que no se cerró: un permiso CERRADO
                          no se anula, porque anular es el estado de lo que
                          NUNCA se ejecutó y borraría el registro de que el
                          trabajo se hizo. El servidor lo rechaza con 409. */}
                      {p.status !== "CERRADO" && p.status !== "ANULADO" && (
                        <AccionConMotivo
                          titulo={`Anular el permiso ${p.permit_number}`}
                          hint="Anular es para un permiso que NO se ejecutó. Si el trabajo se hizo, ciérrelo."
                          etiqueta="Anular"
                          obrando={accionPermiso.obrando}
                          onConfirmar={(motivo) => accionPermiso.correr(
                            () => apiFetch(`/sst/permits/${p.id}/cancel`,
                              { method: "POST", body: JSON.stringify({ reason: motivo }) }),
                            `Permiso ${p.permit_number} anulado`)}
                        />
                      )}
                    </div>

                    {abierto === p.id && (
                      <div style={{ marginTop: 10 }}>
                        <CeldaDeFirma
                          entityType="sst_work_permit" entityId={p.id}
                          cargo="Responsable de SST"
                          titulo={`Firma del permiso ${p.permit_number}`}
                          /* Un permiso de trabajo NO se firma con un cargo sin
                             comprobar. Lo decide el formato y no la celda: un
                             acta de reunión con un testigo externo sí admite un
                             cargo que el sistema no conoce. */
                          exigirCargoVerificado
                          onFirmado={() => permisos.recargar()} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
      </Card>

      <Card>
        <strong>Planes anuales</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={planes.datos?.plans ?? planes.datos?.annual_plans ?? []}
            cols={[["year", "Año"], ["status", "Estado", fmtEstado],
                   ["budget", "Presupuesto", fmtMoneda]]}
            vacio={{ title: "Sin planes cargados" }} />
        </div>
      </Card>

      {/* GOS-160 · El REGISTRO del módulo, que no existía.
          Este panel leía: el tablero, los permisos, los planes, los
          pendientes. Ocho endpoints de ESCRITURA no tenían pantalla —matriz de
          peligros, inspecciones, dotación, exámenes médicos, autoevaluación y
          ejecución de actividades—, así que el único módulo legalmente
          obligatorio del sistema se podía leer y no se podía llenar.
          Va DENTRO de este panel y no en una entrada nueva del menú: un
          componente sin camino desde el menú es el mismo hueco con otra
          forma. */}
      <Sst />
    </PanelShell>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TEMIS — Autorizaciones
// ─────────────────────────────────────────────────────────────────────────────
//
// Dos ejes que la pantalla no debe mezclar: lo que la persona puede HACER con
// un módulo, y lo que puede AUTORIZAR. Por eso lo primero que se ve es su
// bandeja —lo que le toca decidir— y no el catálogo de autoridades, que es
// administración y le interesa a pocos.

export function AuthorityPanel() {
  const pendientes = useDatos("/authority/pending");
  const mias = useDatos("/authority/mine");
  const solicitudes = useDatos("/authority/requests?limit=100");
  const catalogo = useDatos("/authority/catalog");

  const [abierta, setAbierta] = useState(null);
  const [decidiendo, setDecidiendo] = useState(null);
  const [nota, setNota] = useState("");
  // El motivo por el que el servidor no dejo decidir. Es un estado y no un
  // cuadro nativo: en movil el cuadro se suprime y la persona ve que el boton
  // «no hizo nada», cuando lo que paso es que el sistema le dijo que no.
  const [rechazo, setRechazo] = useState(null);

  const pend = pendientes.datos?.pending ?? [];
  const reqs = solicitudes.datos?.requests ?? [];

  async function decidir(requestId, approve) {
    setDecidiendo(requestId);
    setRechazo(null);
    try {
      await apiFetch(`/authority/requests/${requestId}/decide`,
        { method: "POST", body: { approve, note: nota || null } });
      setNota("");
      pendientes.recargar();
      solicitudes.recargar();
    } catch (e) {
      // El servidor explica por qué no se puede: sin autoridad, por encima del
      // techo, o es la propia solicitud de quien decide. Ese motivo se MUESTRA
      // --no se traga ni se reescribe--: es la unica forma de que quien decide
      // entienda por que no pudo.
      setRechazo(e.message);
    } finally {
      setDecidiendo(null);
    }
  }

  const vencidas = reqs.filter(r => r.status === "VENCIDA");

  return (
    <PanelShell
      titulo="Autorizaciones" mitico="TEMIS"
      subtitulo="La que pesa lo que corresponde a cada quien. Quién puede autorizar no es lo mismo que quién puede hacer: dos personas con la misma función pueden tener responsabilidades distintas."
      cargando={pendientes.cargando} error={pendientes.error}
      onRecargar={() => { pendientes.recargar(); mias.recargar();
                          solicitudes.recargar(); catalogo.recargar(); }}
    >
      <Cifras items={[
        { label: "Esperan su decisión", value: pend.length,
          tone: pend.length ? "warn" : "ok",
          hint: pend.length ? "Le llegaron por su autoridad" : "Nada pendiente" },
        { label: "En curso", value: reqs.filter(r => r.status === "EN_CURSO").length },
        { label: "Autorizadas", value: reqs.filter(r => r.status === "AUTORIZADA").length, tone: "ok" },
        { label: "Vencidas sin respuesta", value: vencidas.length,
          tone: vencidas.length ? "danger" : "ok",
          hint: "El silencio nunca aprueba" },
        { label: "Su autoridad", value: (mias.datos?.authorities ?? []).length },
      ]} />

      {pend.length > 0 && (
        <Card tone="warn">
          <strong>Esperan su decisión</strong>
          <p style={{ margin: "6px 0 12px", fontSize: 13 }}>
            Le llegan porque usted tiene la autoridad del paso. Nadie decide su
            propia solicitud, y no contestar no aprueba: escala o caduca.
          </p>

          {/* El motivo del rechazo se dibuja junto a los botones que lo
              produjeron, no al tope de la pantalla: quien pulso tiene que leer
              la respuesta donde la busca. */}
          {rechazo && (
            <AvisoEnLinea mensaje={rechazo} onCerrar={() => setRechazo(null)} />
          )}

          <div style={{ display: "grid", gap: 10 }}>
            {pend.map(p => (
              <Card key={p.id} compact>
                <div style={{ display: "flex", justifyContent: "space-between",
                              gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
                  <div>
                    <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                      <strong>{p.subject}</strong>
                      <Chip tone="info" mono>{p.request_code}</Chip>
                      <Chip tone="neutral" mono>{p.authority_code}</Chip>
                    </div>
                    <p style={{ margin: "4px 0 0", fontSize: 13, opacity: 0.8 }}>{p.body}</p>
                    {p.amount_minor != null && (
                      <p style={{ margin: "4px 0 0", fontSize: 14, fontWeight: 600 }}>
                        {fmtMoneda(p.amount_minor / 100, { currency: p.currency })}
                      </p>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <Btn variant="primary" disabled={decidiendo === p.request_id}
                         onClick={() => decidir(p.request_id, true)}>Autorizar</Btn>
                    <Btn disabled={decidiendo === p.request_id}
                         onClick={() => decidir(p.request_id, false)}>Rechazar</Btn>
                  </div>
                </div>
              </Card>
            ))}
          </div>

          <div style={{ marginTop: 10 }}>
            <Field label="Nota de la decisión" hint="Queda en el expediente">
              <input value={nota} onChange={e => setNota(e.target.value)}
                     placeholder="Motivo, condición o salvedad" />
            </Field>
          </div>
        </Card>
      )}

      <Card>
        <strong>Su autoridad</strong>
        <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
          Lo que puede autorizar, sobre qué área y hasta qué monto. Lo recibido
          por delegación aparece marcado y dice en nombre de quién.
        </p>
        <Lista filas={mias.datos?.authorities ?? []}
          cols={[
            ["authority_code", "Autoridad"],
            ["name", "Nombre"],
            ["scope", "Alcance", (v) => v === "*" ? "toda la organización" : v],
            ["limit_minor", "Techo", (v, f) => v == null
              ? (f.has_limit ? <Chip tone="danger" mono>sin fijar</Chip> : "—")
              : fmtMoneda(v / 100, { currency: f.limit_currency })],
            ["valid_until", "Vence", fmtFecha],
            ["delegated", "Origen", (v) => v
              ? <Chip tone="warn" mono>delegada</Chip> : "propia"],
          ]}
          vacio={{ title: "Sin autoridad asignada",
                   hint: "Puede usar el módulo, pero no decidir. La autoridad la concede quien administra accesos." }} />
      </Card>

      <Card>
        <strong>Solicitudes</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={reqs} onFila={(f) => setAbierta(f.id)}
            cols={[
              ["request_code", "Código"],
              ["subject", "Asunto"],
              ["request_kind", "Tipo"],
              ["scope", "Alcance"],
              ["amount_minor", "Monto", (v, f) => v == null ? "—"
                : fmtMoneda(v / 100, { currency: f.currency })],
              ["origin", "Origen", (v) => v === "EXTERNA"
                ? <Chip tone="warn" mono>externa</Chip> : "interna"],
              ["status", "Estado", fmtEstado],
            ]}
            vacio={{ title: "Sin solicitudes" }} />
        </div>
      </Card>

      {abierta && <Expediente_ id={abierta} onCerrar={() => setAbierta(null)}
                    /* GOS-453 · Enviar una solicitud le cambia el estado, y la
                       lista de arriba lo muestra: sin esto, el expediente diría
                       EN_CURSO y la tabla seguiría diciendo BORRADOR. */
                    onCambio={() => { solicitudes.recargar(); pendientes.recargar(); }} />}

      <Card>
        <strong>Catálogo de autoridades</strong>
        <p style={{ margin: "6px 0 10px", fontSize: 13 }}>
          Ordenadas por rango: la cadena de escalamiento se arma con este orden.
        </p>
        <Lista filas={catalogo.datos?.authorities ?? []}
          cols={[
            ["rank", "Rango"],
            ["code", "Código"],
            ["name", "Nombre"],
            ["kind", "Clase"],
            ["needs_scope", "Exige área", (v) => v ? "sí" : "no"],
            ["has_limit", "Lleva techo", (v) => v ? "sí" : "no"],
          ]} />
      </Card>

      {/* GOS-173 · Y su GEMELA: qué DATOS ve cada persona.
          La autoridad decide qué puede aprobar alguien; el alcance decide qué
          ve: solo lo suyo, lo de su área, o todo. Son las dos mitades de lo
          mismo y van juntas, porque quien administra una necesita ver la otra:
          un aprobador que no ve los datos del área no puede aprobar nada de
          esa área. */}
      <AlcanceDeDatos />

      {/* GOS-169 · La ADMINISTRACIÓN de la autoridad, que no existía.
          Este panel mostraba la bandeja, las solicitudes y el catálogo. Los
          cuatro endpoints que administran la autoridad —conceder con su techo
          de dinero, revocar, delegar un turno y barrer las vencidas— no tenían
          pantalla: el techo de quien aprueba un pago se ponía con una llamada
          que nadie veía.
          Va DENTRO de este panel y no en una entrada nueva del menú: un
          componente sin camino desde el menú es el mismo hueco con otra
          forma. */}
      <Autoridad />
    </PanelShell>
  );
}

function Expediente_({ id, onCerrar, onCambio }) {
  const { datos, cargando, error, recargar } = useDatos(`/authority/requests/${id}`);
  // GOS-453 · Los ganchos van ANTES de cualquier retorno temprano. React exige
  // que se llamen siempre en el mismo orden, y ponerlos después de los tres
  // `return` de abajo revienta la pantalla en cuanto deja de cargar. Es un
  // error que no se ve al escribirlo y se ve en una pantalla en blanco.
  const refrescar = () => { recargar(); if (onCambio) onCambio(); };
  const envio = useAccion({ onHecho: refrescar });
  const soporte = useAccion({ onHecho: refrescar });
  const [tipo, setTipo] = useState("");
  const [referencia, setReferencia] = useState("");
  const [nota, setNota] = useState("");

  if (cargando) return <Card><span style={{ opacity: 0.6 }}>Cargando…</span></Card>;
  if (error) return <Card tone="danger">{error.message}</Card>;
  if (!datos) return null;

  const { request, steps = [], evidence = [] } = datos;
  const borrador = request.status === "BORRADOR";
  const externa = request.origin === "EXTERNA";

  return (
    <Card tone="surface">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <strong>{request.request_code} · {request.subject}</strong>
        <Btn onClick={onCerrar}>Cerrar detalle</Btn>
      </div>
      <p style={{ margin: "8px 0", fontSize: 13 }}>{request.description}</p>

      <div style={{ marginTop: 12 }}>
        <strong style={{ fontSize: 13 }}>La cadena</strong>
        <Lista filas={steps}
          cols={[
            ["sequence", "#"],
            ["authority_code", "Autoridad"],
            ["status", "Estado", fmtEstado],
            ["decided_by_name", "Decidió"],
            ["on_behalf_of_name", "En nombre de", (v) => v || "—"],
            ["decided_at", "Cuándo", fmtFecha],
            ["decision_note", "Nota"],
          ]} />
      </div>

      {/* GOS-453 · Antes esta lista se pintaba SOLO para las externas, y ahora
          que se pueden cargar soportes desde acá eso dejaría a una solicitud
          interna recibiendo el soporte sin mostrarlo: el usuario lo carga, el
          servidor lo guarda, y la pantalla sigue igual. Así que se pinta
          también cuando HAY soportes, sea cual sea el origen. La explicación de
          por qué una externa los exige se queda solo para las externas, porque
          en una interna no viene a cuento. */}
      {(request.origin === "EXTERNA" || evidence.length > 0) && (
        <div style={{ marginTop: 12 }}>
          <strong style={{ fontSize: 13 }}>Soportes</strong>
          {request.origin === "EXTERNA" && (
            <p style={{ margin: "4px 0 8px", fontSize: 12, opacity: 0.75 }}>
              Una solicitud nacida fuera del sistema no se tramita sin la prueba de
              lo que se pidió: sin ella no hay contra qué contrastar lo autorizado.
            </p>
          )}
          <Lista filas={evidence}
            cols={[["kind", "Tipo"], ["reference", "Referencia"],
                   ["note", "Nota"], ["uploaded_at", "Cargado", fmtFecha]]} />
        </div>
      )}

      {/* ─── GOS-453 · Sustentar y enviar: los dos botones que faltaban ─────
          Una solicitud en BORRADOR no está en la bandeja de nadie: el motor
          exige EN_CURSO para mostrarla. Sin estos dos botones, una solicitud
          creada a mano no tenía forma de salir del borrador y se quedaba
          invisible para siempre.

          Solo sobre un BORRADOR. Sobre una ya enviada el servidor responde
          YA_ENVIADA, y ofrecer un botón que el servidor va a rechazar es
          enseñarle al usuario a desconfiar de los botones. */}
      {borrador && (
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
          <strong style={{ fontSize: 13 }}>Esta solicitud todavía no se ha enviado</strong>
          <p style={{ margin: "4px 0 10px", fontSize: 12, opacity: 0.8 }}>
            En borrador no le aparece a nadie en su bandeja. Hasta que no se
            envíe, nadie la va a decidir.
          </p>

          {/* El soporte va ARRIBA del envío a propósito: una solicitud externa
              no se puede enviar sin al menos uno, así que si el botón de
              enviar estuviera primero, el usuario pulsaría, le saldría
              SOPORTE_REQUERIDO y recién ahí vería dónde cargarlo. */}
          <div style={{ display: "grid", gap: 8, maxWidth: 520 }}>
            <Field label="Tipo de soporte"
                   hint="Qué clase de prueba es: oficio recibido, correo, resolución, acta. Queda tal cual se escriba.">
              <input style={inputEstilo}
                     value={tipo} disabled={soporte.obrando}
                     onChange={e => setTipo(e.target.value)} />
            </Field>
            <Field label="Referencia" hint="Número de radicado, de oficio o del correo. Opcional.">
              <input style={inputEstilo}
                     value={referencia} disabled={soporte.obrando}
                     onChange={e => setReferencia(e.target.value)} />
            </Field>
            <Field label="Nota" hint="Qué dice el soporte, para quien lo lea sin tenerlo delante. Opcional.">
              <input style={inputEstilo}
                     value={nota} disabled={soporte.obrando}
                     onChange={e => setNota(e.target.value)} />
            </Field>
            <div>
              <Btn disabled={soporte.obrando || !tipo.trim()}
                   onClick={() => soporte.correr(
                     () => apiFetch(`/authority/requests/${id}/evidence`,
                       { method: "POST", body: { kind: tipo.trim(),
                                                 reference: referencia.trim() || null,
                                                 note: nota.trim() || null } })
                       .then(r => { setTipo(""); setReferencia(""); setNota(""); return r; }))}>
                Agregar soporte
              </Btn>
            </div>
            <soporte.Aviso />
          </div>

          <div style={{ marginTop: 12 }}>
            {externa && evidence.length === 0 && (
              <p style={{ margin: "0 0 8px", fontSize: 12.5, color: "var(--warn-fg, var(--fg))" }}>
                Es una solicitud <strong>externa</strong> y no tiene ningún
                soporte: el servidor no la va a dejar enviar. Cargue primero la
                prueba de lo que se pidió.
              </p>
            )}
            <Btn variant="primary"
                 disabled={envio.obrando || (externa && evidence.length === 0)}
                 onClick={() => envio.correr(
                   () => apiFetch(`/authority/requests/${id}/submit`, { method: "POST" }))}>
              Enviar a autorización
            </Btn>
            <envio.Aviso />
          </div>
        </div>
      )}
    </Card>
  );
}
