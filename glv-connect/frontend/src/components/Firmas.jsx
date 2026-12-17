// GOS-38 · La pantalla de firmas: la celda en el formato, y la bandeja.
//
// LO QUE EL DUEÑO PIDIÓ
//
//   «Son documentos en línea, cada usuario tiene su identificador. Al ser en
//    línea debemos facilitar que en la celda de firma aparezca dónde ingresar
//    el identificador o autenticarse ahí mismo, en ese formato en línea. Pero
//    también que el funcionario generador pueda enviarlo al coordinador o jefe
//    en turno vía ERP interna; éste abre el mensaje, que es el formato, y lo
//    firma, el cual vuelve al funcionario firmado y autenticado. Esto debe
//    aplicarse a todo lo que necesite firma de soporte o autorización.»
//
// Son dos cosas y acá están las dos:
//
//   `CeldaDeFirma`   va DENTRO de cualquier formato. Muestra las firmas que ya
//                    tiene, pide la contraseña ahí mismo y firma; o manda el
//                    formato a quien deba firmarlo.
//   `FirmasPanel`    es la bandeja: lo que a uno le toca firmar, el formato
//                    abierto, firmar o negarse con motivo.
//
// POR QUÉ LA CELDA ES UN COMPONENTE Y NO PARTE DE UNA PANTALLA
//
// «Esto debe aplicarse a todo lo que necesite firma.» Hay seis tipos firmables
// hoy y van a ser muchos más cuando entren los soportes contables. Si la celda
// viviera dentro del panel de SST, el siguiente módulo copiaría el código, y en
// este sistema ya se vio siete veces lo que pasa con una regla copiada: una de
// las copias se queda sin el arreglo.
//
// EL RESUMEN DEL DOCUMENTO NO SE CALCULA ACÁ —y es la decisión que más importa—
//
// La salida obvia era resumir en el navegador el objeto que la pantalla ya
// tiene. Está mal por dos razones distintas:
//
//   1. NO DARÍA EL MISMO NÚMERO que el servidor, que ordena las claves y
//      serializa la FILA GUARDADA. El objeto de un formulario tiene campos que
//      la fila no tiene, números que viajaron como texto y fechas que el
//      navegador reformateó. `verificarIntegridad` diría que todo documento
//      está alterado, y una alarma que suena siempre se apaga.
//   2. NO PROBARÍA NADA. Un resumen que calcula el cliente es el resumen del
//      objeto que el cliente quiso resumir. La firma tiene que quedar atada a
//      lo que está guardado, que es lo que alguien va a leer dentro de dos años.
//
// Así que se pide a `GET /firmas/resumen/...` y se devuelve al firmar.

import React, { useState, useEffect, useCallback } from "react";
import { apiFetch } from "../api.js";
import MantenimientoDeFirmas from "./MantenimientoDeFirmas.jsx";
import { Card, Btn, Chip, Field, Empty } from "./ui/Kit.jsx";
import { PanelShell, useDatos } from "./ui/Panel.jsx";
// GOS-452 · Para el botón de anular una firma, que no existía.
import { useAccion, AccionConMotivo } from "./ui/Acciones.jsx";

const inp = {
  width: "100%", padding: "8px 11px", borderRadius: 7,
  border: "1px solid var(--line)", fontSize: 13, fontFamily: "inherit",
  background: "var(--surface)", color: "var(--fg)", boxSizing: "border-box",
};

const mono = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" };

const fecha = (s) => {
  if (!s) return "—";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? String(s) : d.toLocaleString("es-CO");
};

// El resumen completo no le dice nada a nadie, pero los primeros doce
// caracteres sirven para comparar a ojo dos documentos y para que quien
// reporta un problema pueda nombrarlo por teléfono.
const corto = (h) => (h ? String(h).slice(0, 12) : "—");

// ─── Lo que una firma dice de sí misma ───────────────────────────────────────

// GOS-452 · El botón de anular, que no existía.
//
// GOS-434 probó que una firma anulada SE VE anulada —tachada, con su motivo y su
// fecha— y no había NINGUNA forma de anular una. La ruta existía desde que se
// construyó el módulo y ninguna pantalla la llamaba: el servidor sabía hacerlo y
// el usuario no tenía por dónde pedirlo.
//
// `onAnulada` llega desde quien pinta la lista para recargarla. Si no llega, el
// botón no se pinta: un botón que obra y no refresca deja la pantalla diciendo
// que la firma sigue vigente, y el usuario vuelve a pulsarlo. Prefiero no
// ofrecerlo a ofrecerlo mintiendo.
function Firma({ f, onAnulada }) {
  const anulada = !!f.revoked_at;
  const { obrando, correr, Aviso } = useAccion({ onHecho: onAnulada });
  return (
    <div style={{
      padding: "9px 12px", borderRadius: 8,
      border: "1px solid var(--line)",
      background: anulada ? "var(--surface-alt)" : "var(--surface)",
      opacity: anulada ? 0.65 : 1,
    }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13.5,
                         textDecoration: anulada ? "line-through" : "none" }}>
          {f.signer_name || "(sin nombre)"}
        </strong>
        <Chip tone="neutral">{f.signer_role || "sin cargo"}</Chip>

        {/* La distinción que hace falta dentro de dos años: «firmó el director,
            comprobado» no es lo mismo que «alguien escribió director». */}
        {f.role_verified
          ? <Chip tone="ok">cargo comprobado</Chip>
          : <Chip tone="warn">cargo sin comprobar</Chip>}

        {f.method && f.method !== "EN_LINEA" && <Chip tone="info" mono>{f.method}</Chip>}
        {anulada && <Chip tone="danger">anulada</Chip>}
      </div>

      <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
        {fecha(f.signed_at)}
        {f.on_behalf_of_name && <> · a nombre de <strong>{f.on_behalf_of_name}</strong></>}
        {f.document_hash && <> · doc <span style={mono}>{corto(f.document_hash)}</span></>}
      </div>

      {anulada && (
        <div style={{ marginTop: 5, fontSize: 12 }}>
          Anulada el {fecha(f.revoked_at)}
          {f.revoked_reason && <>: {f.revoked_reason}</>}
          {/* Se muestra y no se borra: una firma anulada que desaparece deja un
              documento que parece no haber sido firmado nunca. */}
        </div>
      )}

      {/* Solo sobre una firma VIGENTE: el servidor rechaza anular una ya
          anulada, y ofrecer un botón que el servidor va a rechazar es enseñarle
          al usuario a desconfiar de los botones. */}
      {!anulada && onAnulada && (
        <div style={{ marginTop: 8 }}>
          <AccionConMotivo
            etiqueta="Anular firma"
            titulo="Motivo de la anulación"
            hint="Queda escrito junto con su nombre y la fecha. Una firma anulada no se borra: se muestra tachada, para que el documento no parezca no haber sido firmado nunca. Anular la firma de otra persona exige la facultad de anular en el módulo del documento; la suya propia la puede retirar siempre."
            obrando={obrando}
            onConfirmar={(motivo) => correr(
              () => apiFetch(`/firmas/${f.id}/anular`,
                             { method: "POST", body: { reason: motivo } }))}
          />
          <Aviso />
        </div>
      )}
    </div>
  );
}

// ─── La celda de firma ───────────────────────────────────────────────────────
//
// `entityType` y `entityId` son el documento. `cargo` es la calidad en que se
// firma, que la decide el formato —«Jefe de Turno», «Responsable de SST»— y no
// la persona: dejarlo escribir a mano convierte el campo en adorno.
//
// `exigirCargoVerificado` lo pone el formato, no esta celda. Un permiso de
// alturas no puede firmarse con un cargo sin comprobar: ahí la firma es lo
// único que separa a alguien de subirse a un andamio. Un acta de reunión con un
// testigo externo sí admite un cargo que el sistema no conoce.
export function CeldaDeFirma({ entityType, entityId, cargo,
                               exigirCargoVerificado = false,
                               titulo = "Firma", onFirmado }) {
  const [estado, setEstado] = useState(null);     // { hash, firmas }
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);

  // Las calidades en que esta persona puede firmar con el cargo comprobado.
  //
  // Se piden al servidor en lugar de dejar un campo de texto porque el formato
  // puede exigir cargo comprobado, y entonces la calidad escrita a mano casi
  // nunca coincide: la persona tendría que adivinar la cadena exacta —su rol,
  // el nombre de su cargo, el código— y el error no le diría cuál.
  //
  // Fue la trampa que yo mismo puse: dejé «Responsable de SST» fijo en el panel
  // de SST con cargo comprobado obligatorio, y eso habría rechazado a todo el
  // mundo salvo a quien tuviera ese nombre exacto.
  const mios = useDatos("/firmas/mis-cargos");
  const cargos = mios.datos?.cargos ?? [];
  const [calidad, setCalidad] = useState(cargo || "");

  // Si el cargo que sugiere el formato no es uno de los suyos y el formato lo
  // exige comprobado, se usa el primero que sí lo sea en lugar de dejarlo
  // elegir lo que va a ser rechazado.
  useEffect(() => {
    if (!cargos.length) return;
    const tiene = (c) => cargos.some(x => x.cargo.toUpperCase() === String(c).toUpperCase());
    if (calidad && tiene(calidad)) return;
    if (exigirCargoVerificado || !calidad) setCalidad(cargos[0].cargo);
  }, [cargos, exigirCargoVerificado]);   // eslint-disable-line react-hooks/exhaustive-deps

  const [clave, setClave] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [modo, setModo] = useState(null);         // null | "firmar" | "enviar"

  const cargar = useCallback(async () => {
    if (!entityType || !entityId) { setCargando(false); return; }
    setCargando(true); setError(null);
    try {
      setEstado(await apiFetch(`/firmas/resumen/${entityType}/${entityId}`));
    } catch (e) { setError(e); }
    finally { setCargando(false); }
  }, [entityType, entityId]);

  useEffect(() => { cargar(); }, [cargar]);

  // Firmar es dos llamadas y no una: el servidor ANOTA la reautenticación y
  // después la consulta. La primera versión recibía la hora de reautenticación
  // en el cuerpo, con lo cual cualquiera mandaba la hora actual y la guarda no
  // guardaba nada. Por eso la contraseña va a `/reauth` y no a `/firmar`.
  async function firmar() {
    if (!clave) { setAviso({ t: "danger", m: "Escriba su contraseña para firmar." }); return; }
    setEnviando(true); setAviso(null);
    try {
      await apiFetch("/firmas/reauth", { method: "POST",
        body: { password: clave, entity_type: entityType, entity_id: entityId } });
    } catch (e) {
      // La contraseña no se borra en el otro error, pero sí acá: si la escribió
      // mal, dejarla puesta hace que el segundo intento repita el mismo error.
      setClave("");
      setAviso({ t: "danger", m: e.status === 401
        ? "Contraseña incorrecta. La firma no se registró."
        : e.message });
      setEnviando(false);
      return;
    }

    try {
      // El resumen se vuelve a pedir en el momento de firmar. Si el documento
      // cambió desde que se abrió la pantalla, se firma lo que está guardado
      // AHORA y no lo que se cargó hace diez minutos.
      const fresco = await apiFetch(`/firmas/resumen/${entityType}/${entityId}`);
      const r = await apiFetch("/firmas/firmar", { method: "POST", body: {
        entity_type: entityType, entity_id: entityId, cargo: calidad,
        document_hash: fresco.hash,
        exigir_cargo_verificado: exigirCargoVerificado,
        device_info: navigator.userAgent?.slice(0, 200) || null,
      } });
      setClave(""); setModo(null);
      setAviso({ t: "ok", m: `Firmado como ${r.firmante}.` +
        (r.cargo_verificado ? " Cargo comprobado." : " El cargo no se pudo comprobar y queda dicho.") });
      await cargar();
      onFirmado?.(r);
    } catch (e) {
      setClave("");
      setAviso({ t: "danger", m: e.message });
    } finally { setEnviando(false); }
  }

  const firmas = estado?.firmas ?? [];
  const vigentes = firmas.filter(f => !f.revoked_at);

  if (error) {
    return (
      <Card tone={error.status === 403 ? "warn" : "danger"}>
        <strong>{titulo}</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13 }}>
          {error.status === 403
            ? "Para firmar este documento hay que poder verlo en su módulo. Firmar a ciegas no es firmar."
            : error.message}
        </p>
      </Card>
    );
  }

  return (
    <Card tone={vigentes.length ? "ok" : "warn"}>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <strong>{titulo}</strong>
        {estado?.hash && (
          <span style={{ ...mono, fontSize: 11, color: "var(--muted)" }}
                title="Resumen del documento guardado. Si el documento cambia, cambia este número y las firmas anteriores quedan marcadas como alteradas.">
            doc {corto(estado.hash)}
          </span>
        )}
      </div>

      {cargando && <p style={{ margin: "8px 0 0", fontSize: 13, opacity: .6 }}>Cargando…</p>}

      {!cargando && (
        <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
          {firmas.length === 0
            ? <Empty icon="✎" title="Sin firmar"
                     hint="Este documento no tiene ninguna firma registrada." />
            : firmas.map(f => <Firma key={f.id} f={f} onAnulada={cargar} />)}
        </div>
      )}

      {aviso && (
        <div style={{ marginTop: 10, padding: "8px 11px", borderRadius: 7, fontSize: 13,
                      border: "1px solid var(--line)",
                      background: aviso.t === "ok" ? "var(--ok-bg, var(--surface-alt))"
                                                   : "var(--danger-bg, var(--surface-alt))" }}>
          {aviso.m}
        </div>
      )}

      {/* Los dos caminos, uno al lado del otro, porque son dos decisiones
          distintas: firmo yo, o lo manda a quien debe firmar. */}
      {!cargando && !modo && (
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Btn variant="primary" onClick={() => { setModo("firmar"); setAviso(null); }}>
            Firmar aquí
          </Btn>
          <Btn onClick={() => { setModo("enviar"); setAviso(null); }}>
            Enviar a firmar
          </Btn>
        </div>
      )}

      {modo === "firmar" && (
        <form style={{ marginTop: 12, display: "grid", gap: 9 }}
              onSubmit={(e) => { e.preventDefault(); firmar(); }}>
          <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
            La contraseña confirma que es usted, y vale solo para este documento
            y por unos minutos.
          </div>

          {/* La calidad es parte de la firma: dentro de dos años hay que poder
              saber si firmó como jefe de turno o como testigo. */}
          <Field label="Firma en calidad de"
                 hint={exigirCargoVerificado
                   ? "Este formato solo admite calidades comprobadas: son las que el sistema sabe que usted tiene."
                   : "El cargo queda dentro de la firma, comprobado o no."}>
            <select style={inp} value={calidad} disabled={enviando || mios.cargando}
                    onChange={(e) => setCalidad(e.target.value)}>
              {!cargos.length && <option value="">{mios.cargando ? "Cargando…" : "Sin cargos registrados"}</option>}
              {cargos.map(c => (
                <option key={c.cargo} value={c.cargo}>{c.cargo} ({c.origen.toLowerCase()})</option>
              ))}
              {/* El cargo que sugiere el formato se ofrece aunque no sea
                  comprobable, mientras el formato no lo exija: un acta con un
                  testigo externo admite una calidad que el sistema no conoce. */}
              {!exigirCargoVerificado && cargo &&
               !cargos.some(c => c.cargo.toUpperCase() === String(cargo).toUpperCase()) &&
                <option value={cargo}>{cargo} (sin comprobar)</option>}
            </select>
          </Field>

          {exigirCargoVerificado && !cargos.length && !mios.cargando && (
            <div style={{ fontSize: 12.5, color: "var(--danger-fg)" }}>
              Este formato exige una calidad comprobada y su cuenta no tiene
              ninguna registrada. Pida que le asignen el cargo, o mándelo a
              firmar a quien lo tenga.
            </div>
          )}

          <Field label="Su contraseña">
            <input type="password" style={inp} value={clave} autoComplete="current-password"
                   onChange={(e) => setClave(e.target.value)} disabled={enviando} />
          </Field>
          <div style={{ display: "flex", gap: 8 }}>
            <Btn variant="primary" type="submit" disabled={enviando || !clave || !calidad}>
              {enviando ? "Firmando…" : "Firmar"}
            </Btn>
            <Btn variant="ghost" type="button" disabled={enviando}
                 onClick={() => { setModo(null); setClave(""); setAviso(null); }}>
              Cancelar
            </Btn>
          </div>
        </form>
      )}

      {modo === "enviar" && (
        <EnviarAFirmar entityType={entityType} entityId={entityId}
                       hash={estado?.hash} cargoSugerido={cargo}
                       onListo={(m) => { setModo(null); setAviso({ t: "ok", m }); }}
                       onCancelar={() => setModo(null)} />
      )}
    </Card>
  );
}

// ─── Mandar el formato a quien debe firmarlo ─────────────────────────────────

function EnviarAFirmar({ entityType, entityId, hash, cargoSugerido, onListo, onCancelar }) {
  const dest = useDatos("/firmas/destinatarios");
  const [aQuien, setAQuien] = useState("");
  const [calidad, setCalidad] = useState(cargoSugerido || "");
  const [mensaje, setMensaje] = useState("");
  const [vence, setVence] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);

  async function enviar(e) {
    e.preventDefault();
    setEnviando(true); setError(null);
    try {
      const r = await apiFetch("/firmas/pedir", { method: "POST", body: {
        entity_type: entityType, entity_id: entityId,
        requested_to: Number(aQuien), requested_role: calidad,
        document_hash: hash, message: mensaje || null, due_at: vence || null,
      } });
      onListo?.(r.duplicada
        ? "Ya había una solicitud pendiente para esa persona y ese cargo; " +
          "no se creó otra."
        : `Enviado a ${r.para}. Le va a llegar a su bandeja de firmas.`);
    } catch (e2) { setError(e2.message); }
    finally { setEnviando(false); }
  }

  const gente = dest.datos?.destinatarios ?? [];

  return (
    <form style={{ marginTop: 12, display: "grid", gap: 9 }} onSubmit={enviar}>
      <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
        El documento le llega a su bandeja tal como está ahora. Si lo modifica
        después de enviarlo, no va a poder firmarlo: habría firmado algo
        distinto de lo que se le mandó.
      </div>

      <Field label="A quién"
             hint={dest.cargando ? "Cargando…"
                   : gente.length ? null
                   : "No hay a quién mandárselo: la lista muestra a quien tiene su nivel o más."}>
        <select style={inp} value={aQuien} onChange={(e) => setAQuien(e.target.value)}
                disabled={enviando || dest.cargando}>
          <option value="">Elija…</option>
          {gente.map(u => (
            <option key={u.id} value={u.id}>
              {u.name || u.username}{u.position_name ? ` — ${u.position_name}` : ` — ${u.role}`}
            </option>
          ))}
        </select>
      </Field>

      {/* «Que firme» no dice qué firma. La calidad es parte de la firma: dentro
          de dos años hay que poder saber si firmó como jefe de turno o como
          testigo. */}
      <Field label="En qué calidad firma"
             hint="Jefe de turno, responsable de SST, testigo. Queda dentro de la firma.">
        <input style={inp} value={calidad} onChange={(e) => setCalidad(e.target.value)}
               disabled={enviando} placeholder="Jefe de Turno" />
      </Field>

      <Field label="Mensaje (opcional)">
        <input style={inp} value={mensaje} onChange={(e) => setMensaje(e.target.value)}
               disabled={enviando} />
      </Field>

      {/* El silencio no firma: si se pone fecha, una solicitud sin respuesta se
          marca vencida y vuelve el aviso al que la mandó, en lugar de quedarse
          esperando a alguien que ya se olvidó. */}
      <Field label="Vence (opcional)"
             hint="Sin fecha, la solicitud espera indefinidamente y nadie la reclama.">
        <input type="date" style={inp} value={vence}
               onChange={(e) => setVence(e.target.value)} disabled={enviando} />
      </Field>

      {error && (
        <div style={{ fontSize: 12.5, color: "var(--danger-fg)" }}>{error}</div>
      )}

      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="primary" type="submit" disabled={enviando || !aQuien || !calidad}>
          {enviando ? "Enviando…" : "Enviar"}
        </Btn>
        <Btn variant="ghost" type="button" disabled={enviando} onClick={onCancelar}>
          Cancelar
        </Btn>
      </div>
    </form>
  );
}

// ─── La bandeja ──────────────────────────────────────────────────────────────

// `user` llega de App para saber el nivel del cargo, que es lo que decide si
// la tarea de mantenimiento le corresponde a quien está mirando. La tabla que
// traduce rol a nivel es `src/roleLevels.js`, única y comparada con el backend
// por `backend/tests/niveles-de-rol.test.js`.
export function FirmasPanel({ user }) {
  const pendientes = useDatos("/firmas/pendientes");
  const [abierta, setAbierta] = useState(null);     // la respuesta de /documento
  const [cargandoDoc, setCargandoDoc] = useState(null);
  const [clave, setClave] = useState("");
  const [motivo, setMotivo] = useState("");
  const [obrando, setObrando] = useState(false);
  const [aviso, setAviso] = useState(null);

  const pend = pendientes.datos?.pendientes ?? [];

  // «Este abre el mensaje, que es el formato.» El formato se trae del servidor
  // y no del listado: el listado tiene el tipo y el número, no el contenido.
  async function abrir(s) {
    setCargandoDoc(s.id); setAviso(null); setClave(""); setMotivo("");
    try {
      setAbierta(await apiFetch(`/firmas/solicitudes/${s.id}/documento`));
    } catch (e) { setAviso({ t: "danger", m: e.message }); }
    finally { setCargandoDoc(null); }
  }

  async function firmar() {
    if (!clave) { setAviso({ t: "danger", m: "Escriba su contraseña para firmar." }); return; }
    setObrando(true); setAviso(null);
    const s = abierta.solicitud;
    try {
      await apiFetch("/firmas/reauth", { method: "POST", body: {
        password: clave, entity_type: s.entity_type, entity_id: s.entity_id } });
    } catch (e) {
      setClave("");
      setAviso({ t: "danger", m: e.status === 401
        ? "Contraseña incorrecta. La firma no se registró." : e.message });
      setObrando(false);
      return;
    }
    try {
      // Va el resumen DEL ENVÍO, no el de ahora. El servidor compara los dos y
      // rechaza si el documento cambió: firmar el de ahora sería firmar algo
      // distinto de lo que se le mandó, sin que nadie lo notara.
      const r = await apiFetch(`/firmas/solicitudes/${s.id}/firmar`, { method: "POST", body: {
        document_hash: abierta.hash_al_enviar,
        device_info: navigator.userAgent?.slice(0, 200) || null,
      } });
      setAbierta(null); setClave("");
      setAviso({ t: "ok", m: `Firmado como ${r.firmante}. ` +
        "El aviso vuelve a quien se lo envió." });
      pendientes.recargar();
    } catch (e) {
      setClave("");
      setAviso({ t: "danger", m: e.message });
    } finally { setObrando(false); }
  }

  async function rechazar() {
    if (!motivo.trim()) {
      setAviso({ t: "danger", m: "Diga por qué no lo firma: sin motivo, quien lo " +
                                 "envió no sabe qué corregir y vuelve a mandar lo mismo." });
      return;
    }
    setObrando(true); setAviso(null);
    try {
      await apiFetch(`/firmas/solicitudes/${abierta.solicitud.id}/rechazar`,
        { method: "POST", body: { note: motivo.trim() } });
      setAbierta(null); setMotivo("");
      setAviso({ t: "ok", m: "No firmado. El motivo le llegó a quien lo envió." });
      pendientes.recargar();
    } catch (e) { setAviso({ t: "danger", m: e.message }); }
    finally { setObrando(false); }
  }

  return (
    <PanelShell
      titulo="Firmas" mitico="HIGEA"
      subtitulo="Lo que le toca firmar. Un formato se firma escribiendo la contraseña en el documento mismo, o se manda a quien deba firmarlo y vuelve firmado."
      cargando={pendientes.cargando} error={pendientes.error}
      onRecargar={() => { pendientes.recargar(); setAbierta(null); }}
    >
      {aviso && (
        <Card tone={aviso.t === "ok" ? "ok" : "danger"}>{aviso.m}</Card>
      )}

      <Card tone={pend.length ? "warn" : "surface"}>
        <strong>Esperan su firma</strong>
        <p style={{ margin: "6px 0 12px", fontSize: 13 }}>
          {pend.length
            ? "Abra el formato antes de firmar. Firmar sin leer es poner su nombre " +
              "en algo que no vio."
            : "Nada pendiente."}
        </p>

        {pend.length > 0 && (
          <div style={{ display: "grid", gap: 8 }}>
            {pend.map(s => (
              <div key={s.id} style={{
                padding: "10px 12px", borderRadius: 8, border: "1px solid var(--line)",
                display: "flex", justifyContent: "space-between",
                alignItems: "center", gap: 10, flexWrap: "wrap",
              }}>
                <div>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13.5 }}>
                      {s.entity_type} #{s.entity_id}
                    </strong>
                    <Chip tone="info">como {s.requested_role}</Chip>
                    {s.due_at && <Chip tone="warn">vence {s.due_at}</Chip>}
                  </div>
                  <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
                    Se lo envió {s.requested_by_name || "—"} · {fecha(s.created_at)}
                    {s.message && <> · «{s.message}»</>}
                  </div>
                </div>
                <Btn onClick={() => abrir(s)} disabled={cargandoDoc === s.id}>
                  {cargandoDoc === s.id ? "Abriendo…" : "Abrir el formato"}
                </Btn>
              </div>
            ))}
          </div>
        )}
      </Card>

      {abierta && (
        <Card tone={abierta.cambio_desde_el_envio ? "danger" : "surface"}>
          <div style={{ display: "flex", justifyContent: "space-between",
                        alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <strong>
              {abierta.solicitud.entity_type} #{abierta.solicitud.entity_id}
            </strong>
            <Btn variant="ghost" onClick={() => setAbierta(null)}>Cerrar</Btn>
          </div>

          {/* Se avisa ANTES de pedir la contraseña. El servidor ya rechaza un
              documento cambiado, pero si la pantalla solo se enterara al
              firmar, la persona habría escrito su contraseña para nada. */}
          {abierta.cambio_desde_el_envio && (
            <p style={{ margin: "8px 0 0", fontSize: 13 }}>
              <strong>El documento cambió después de que se le envió.</strong> No se
              puede firmar: firmaría algo distinto de lo que se le mandó. Pida que
              se lo reenvíen.
              <span style={{ ...mono, display: "block", marginTop: 4, fontSize: 11,
                             color: "var(--muted)" }}>
                al enviar {corto(abierta.hash_al_enviar)} · ahora {corto(abierta.hash)}
              </span>
            </p>
          )}

          <div style={{ marginTop: 12, display: "grid", gap: 4 }}>
            {Object.entries(abierta.documento || {})
              .filter(([, v]) => v !== null && v !== "" && v !== undefined)
              .map(([k, v]) => (
                <div key={k} style={{ display: "flex", gap: 10, fontSize: 13,
                                      borderBottom: "1px solid var(--line)", padding: "4px 0" }}>
                  <span style={{ minWidth: 170, color: "var(--muted)", fontSize: 12 }}>{k}</span>
                  <span style={{ wordBreak: "break-word" }}>{String(v)}</span>
                </div>
              ))}
          </div>

          {(abierta.firmas ?? []).length > 0 && (
            <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
              <strong style={{ fontSize: 13 }}>Ya firmaron</strong>
              {abierta.firmas.map(f => <Firma key={f.id} f={f}
                  onAnulada={() => { pendientes.recargar(); setAbierta(null); }} />)}
            </div>
          )}

          {!abierta.cambio_desde_el_envio && (
            <div style={{ marginTop: 14, display: "grid", gap: 9 }}>
              <Field label={`Su contraseña, para firmar como ${abierta.solicitud.requested_role}`}>
                <input type="password" style={inp} value={clave} autoComplete="current-password"
                       onChange={(e) => setClave(e.target.value)} disabled={obrando} />
              </Field>
              <div>
                <Btn variant="primary" onClick={firmar} disabled={obrando || !clave}>
                  {obrando ? "Firmando…" : "Firmar"}
                </Btn>
              </div>
            </div>
          )}

          {/* Negarse es una respuesta legítima y tiene que estar acá: si la
              única salida visible fuera firmar, la gente dejaría la solicitud
              sin contestar y nadie sabría por qué. */}
          <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--line)",
                        display: "grid", gap: 9 }}>
            <Field label="No lo firmo, porque…"
                   hint="El motivo le llega a quien lo envió. Sin motivo no se puede negar: quedaría sin saber qué corregir.">
              <input style={inp} value={motivo} onChange={(e) => setMotivo(e.target.value)}
                     disabled={obrando} />
            </Field>
            <div>
              <Btn variant="danger" onClick={rechazar} disabled={obrando || !motivo.trim()}>
                No firmar
              </Btn>
            </div>
          </div>
        </Card>
      )}
      <MantenimientoDeFirmas user={user} />

    </PanelShell>
  );
}

export default FirmasPanel;
