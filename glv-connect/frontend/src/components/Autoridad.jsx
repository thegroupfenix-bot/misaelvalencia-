// GOS-169 · La pantalla de autoridades. Cuatro endpoints sin camino.
//
// QUÉ CUBRE
//
//   POST /authority/grant     conceder una autoridad, con su techo de dinero
//   POST /authority/revoke    revocarla
//   POST /authority/delegate  prestarla por un turno
//   POST /authority/sweep     barrer las autorizaciones vencidas
//
// POR QUÉ ESTE MÓDULO IMPORTA MÁS QUE SU TAMAÑO
//
// La autoridad es QUIÉN PUEDE APROBAR QUÉ, y cada control de monto del sistema
// le pregunta a esta tabla. Hasta hoy se administraba solo por API: el techo de
// dinero de quien aprueba un pago se ponía con una llamada que nadie veía.
//
// LA DECISIÓN QUE MÁS PESA DE ESTA PANTALLA: EL TECHO
//
// El servidor recibe `limitMinor` en UNIDADES MENORES. El peso colombiano usa
// dos decimales internos —lo comprobé, no lo supuse: `fromMinor(100000000,
// "COP")` da un millón—, así que un techo de un millón de pesos son cien
// millones de unidades menores.
//
// Equivocarse en ese factor pone un techo cien veces mayor o menor que el que
// alguien quiso. Así que la pantalla:
//
//   · pide el monto en la moneda, como lo piensa una persona;
//   · convierte ella, en un solo sitio;
//   · y MUESTRA el número que va a mandar, con su equivalencia escrita.
//
// Mostrarlo no es adorno: es la única forma de que quien concede pueda ver, en
// el momento, que el techo que está firmando es el que quería.
//
// LO QUE LA PANTALLA NO HACE, Y ES A PROPÓSITO
//
// No ofrece conceder autoridad a uno mismo ni delegar lo de otro. El servidor
// las prohíbe —son dos defectos que GOS-106 cerró, auto-concesión y delegación
// en nombre ajeno— y ofrecer lo que va a ser rechazado es peor que no
// ofrecerlo: enseña que los botones mienten.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// ─── El techo, en un solo sitio ─────────────────────────────────────────────
//
// Dos funciones y nada más, porque una conversión de dinero repetida en dos
// sitios se separa, y acá separarse significa un techo cien veces distinto.
//
// El exponente sale de la moneda. No hay tabla de monedas en el frontend y no
// la invento: las dos que el sistema usa para topes tienen dos decimales, y si
// alguna vez entra una de cero decimales —el yen, el peso chileno— esto tiene
// que leerlo del servidor. Queda dicho acá para que se vea el límite.
const DECIMALES = 2;
const aMenores = (texto) => {
  const n = Number(String(texto).replace(/\s/g, "").replace(/,/g, "."));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 10 ** DECIMALES);
};
const deMenores = (menores, moneda) =>
  menores == null ? null
    : `${(Number(menores) / 10 ** DECIMALES).toLocaleString("es-CO",
        { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${moneda || ""}`.trim();

const fila = { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" };
const titulo = { display: "flex", justifyContent: "space-between",
                 alignItems: "baseline", gap: 10, flexWrap: "wrap" };

function Txt({ label, value, onChange, disabled, ph, hint, tipo = "text" }) {
  return (
    <Field label={label} hint={hint}>
      <input type={tipo} style={inputEstilo} value={value} disabled={disabled}
             placeholder={ph} onChange={e => onChange(e.target.value)} />
    </Field>
  );
}

function Personas({ label, value, onChange, disabled, gente, excluir, hint }) {
  return (
    <Field label={label} hint={hint}>
      <select style={inputEstilo} value={value} disabled={disabled}
              onChange={e => onChange(e.target.value)}>
        <option value="">{gente.length ? "Elija a la persona…" : "Sin personas"}</option>
        {gente.filter(u => Number(u.id) !== Number(excluir)).map(u => (
          <option key={u.id} value={u.id}>
            {u.name || u.username} — {u.role}
          </option>
        ))}
      </select>
    </Field>
  );
}

// ─── 1 · Conceder y revocar ─────────────────────────────────────────────────

function Conceder({ obrando, correr, yo }) {
  const catalogo = useDatos("/authority/catalog");
  const gente = useDatos("/users");
  const [persona, setPersona] = useState("");
  const consultada = useDatos(persona ? `/authority/of/${persona}` : null);

  const [f, setF] = useState({ authorityCode: "", scope: "*", monto: "",
    moneda: "COP", validFrom: "", validUntil: "", reason: "" });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const autoridades = catalogo.datos?.authorities ?? [];
  const lista = Array.isArray(gente.datos) ? gente.datos : (gente.datos?.users ?? []);
  const suyas = consultada.datos?.authorities ?? [];
  const elegida = autoridades.find(a => a.code === f.authorityCode);

  const menores = f.monto === "" ? null : aMenores(f.monto);
  const montoInvalido = f.monto !== "" && menores == null;
  // Las dos reglas del servidor que la pantalla puede comprobar antes: un
  // alcance concreto cuando la autoridad lo exige, y un techo cuando lo tiene.
  const faltaAlcance = !!elegida?.needs_scope && (!f.scope || f.scope === "*");
  const faltaTecho = !!elegida?.has_limit && menores == null;
  const puede = persona && f.authorityCode && !montoInvalido && !faltaAlcance && !faltaTecho;

  return (
    <>
      <Card>
        <div style={titulo}>
          <strong>Conceder autoridad</strong>
          <Chip tone="info">{autoridades.length} en el catálogo</Chip>
        </div>
        <Fallo error={catalogo.error || gente.error} que="el catálogo de autoridades"
               onRecargar={() => { catalogo.recargar(); gente.recargar(); }} />

        <div style={{ ...fila, marginTop: 12 }}>
          <Personas label="A quién" value={persona} onChange={setPersona}
                    disabled={obrando} gente={lista} excluir={yo?.id}
                    hint="Nadie se concede autoridad a sí mismo" />
          <Field label="Autoridad">
            <select style={inputEstilo} value={f.authorityCode} disabled={obrando}
                    onChange={e => set("authorityCode")(e.target.value)}>
              <option value="">Elija una autoridad…</option>
              {autoridades.map(a => (
                <option key={a.code} value={a.code}>
                  {a.name} ({a.code}) — rango {a.rank}
                </option>
              ))}
            </select>
          </Field>
          <Txt label="Alcance" value={f.scope} onChange={set("scope")}
               disabled={obrando}
               hint={elegida?.needs_scope
                 ? "Esta autoridad EXIGE un alcance concreto"
                 : "* es cualquier alcance"} />
        </div>

        {elegida?.description && (
          <p style={{ margin: "8px 0 0", fontSize: 12.5, opacity: .85 }}>
            {elegida.description}
          </p>
        )}

        {/* ─── EL TECHO ──────────────────────────────────────────────────── */}
        {elegida?.has_limit !== false && (
          <div style={{ ...fila, marginTop: 10 }}>
            <Txt label={`Techo en ${f.moneda}`} value={f.monto} onChange={set("monto")}
                 disabled={obrando} ph="1000000"
                 hint="El monto como lo escribe una persona" />
            <Txt label="Moneda" value={f.moneda} onChange={set("moneda")}
                 disabled={obrando} />
          </div>
        )}

        {/* La conversión, A LA VISTA. Es la única forma de que quien concede
            pueda ver que el techo que firma es el que quería: el servidor
            recibe unidades menores, y un factor de cien en un techo de dinero
            no se nota después. */}
        {menores != null && (
          <Card tone="info" compact style={{ marginTop: 10 }}>
            Se va a enviar un techo de <strong>{menores.toLocaleString("es-CO")}</strong>{" "}
            unidades menores, que son <strong>{deMenores(menores, f.moneda)}</strong>.
            {" "}El sistema guarda el dinero en la unidad menor de cada moneda
            —el peso con dos decimales— así que el número que viaja no es el que
            usted escribió.
          </Card>
        )}
        {montoInvalido && (
          <Card tone="danger" compact style={{ marginTop: 10 }}>
            «{f.monto}» no es un monto. Escriba solo cifras, con coma o punto
            para los decimales.
          </Card>
        )}

        <div style={{ ...fila, marginTop: 10 }}>
          <Txt label="Vigente desde" tipo="date" value={f.validFrom}
               onChange={set("validFrom")} disabled={obrando} />
          <Txt label="Vigente hasta" tipo="date" value={f.validUntil}
               onChange={set("validUntil")} disabled={obrando}
               hint="Vacío: sin vencimiento" />
          <Txt label="Motivo" value={f.reason} onChange={set("reason")}
               disabled={obrando} ph="Reemplazo del jefe de área" />
          <Btn variant="primary" disabled={obrando || !puede}
               onClick={() => correr(async () => {
                 const r = await apiFetch("/authority/grant", { method: "POST", body: {
                   userId: Number(persona), authorityCode: f.authorityCode,
                   scope: f.scope || "*",
                   limitMinor: menores, limitCurrency: menores != null ? f.moneda : null,
                   validFrom: f.validFrom || null, validUntil: f.validUntil || null,
                   reason: f.reason.trim() || null } });
                 consultada.recargar();
                 return { ...r, aviso: menores != null
                   ? `Autoridad concedida con techo de ${deMenores(menores, f.moneda)}.`
                   : null };
               }, "Autoridad concedida.")}>
            Conceder
          </Btn>
        </div>

        {faltaAlcance && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
            «{elegida.name}» exige un alcance concreto, no «*»: una autoridad sin
            alcance vale para todo, y eso casi nunca es lo que se quiso conceder.
          </p>
        )}
        {faltaTecho && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
            «{elegida.name}» lleva techo de dinero. Sin él, la autoridad
            aprobaría cualquier monto.
          </p>
        )}
      </Card>

      {/* ─── Lo que esa persona ya tiene ─────────────────────────────────── */}
      {persona && (
        <Card style={{ marginTop: 14 }}>
          <div style={titulo}>
            <strong>Lo que ya tiene</strong>
            <Chip tone="info">{suyas.length}</Chip>
          </div>
          <Fallo error={consultada.error} que="sus autoridades"
                 onRecargar={consultada.recargar} />
          <div style={{ marginTop: 12 }}>
            {suyas.length === 0
              ? <Empty title="Sin autoridades" hint="No puede aprobar nada todavía." />
              : <Table head={["Autoridad", "Alcance", "Techo", "Rango", "Origen", ""]}>
                  {suyas.map(a => (
                    <tr key={`${a.authority_code}-${a.scope}-${a.delegated}`}>
                      <td>{a.name}
                        <div style={{ fontSize: 11.5, color: "var(--muted)",
                                      fontFamily: "var(--font-mono)" }}>
                          {a.authority_code}
                        </div>
                      </td>
                      <td><Chip mono>{a.scope}</Chip></td>
                      <td style={{ fontFamily: "var(--font-mono)" }}>
                        {a.limit_minor == null
                          ? <span style={{ opacity: .7 }}>sin techo</span>
                          : deMenores(a.limit_minor, a.limit_currency)}
                      </td>
                      <td style={{ fontFamily: "var(--font-mono)" }}>{a.rank}</td>
                      <td>{a.delegated
                        ? <Chip tone="warn">delegada</Chip>
                        : <Chip tone="ok">propia</Chip>}</td>
                      <td>
                        {/* Una DELEGADA no se revoca por acá: se revoca la
                            delegación, que es otra operación con su propia
                            vigencia. Ofrecer «revocar» sobre algo prestado
                            haría creer que se le quitó la autoridad al dueño. */}
                        {a.delegated
                          ? <span style={{ fontSize: 11.5, opacity: .75 }}>
                              prestada por un turno
                            </span>
                          : <Btn variant="danger" disabled={obrando}
                                 onClick={() => correr(async () => {
                                   const r = await apiFetch("/authority/revoke", {
                                     method: "POST", body: {
                                       userId: Number(persona),
                                       authorityCode: a.authority_code,
                                       scope: a.scope } });
                                   consultada.recargar(); return r;
                                 }, `Autoridad ${a.authority_code} revocada.`)}>
                              Revocar
                            </Btn>}
                      </td>
                    </tr>
                  ))}
                </Table>}
          </div>
          {/* El techo sin vigencia es lo que más dura sin que nadie lo revise:
              decirlo acá es más útil que un informe que nadie abre. */}
          {suyas.some(a => !a.delegated && a.limit_minor != null) && (
            <p style={{ margin: "10px 0 0", fontSize: 12, opacity: .8 }}>
              Los techos de arriba son los montos que esta persona puede aprobar
              sola. Cada control de monto del sistema le pregunta a esta tabla.
            </p>
          )}
        </Card>
      )}
    </>
  );
}

// ─── 2 · Delegar por turno ──────────────────────────────────────────────────

function Delegar({ obrando, correr, yo }) {
  const mias = useDatos("/authority/mine");
  const gente = useDatos("/users");
  const vivas = useDatos("/authority/delegations");
  const [f, setF] = useState({ toUserId: "", authorityCode: "", scope: "*",
    validFrom: "", validUntil: "", reason: "" });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const propias = (mias.datos?.authorities ?? []).filter(a => !a.delegated);
  const lista = Array.isArray(gente.datos) ? gente.datos : (gente.datos?.users ?? []);
  const delegaciones = vivas.datos?.delegations ?? [];
  const puede = f.toUserId && f.authorityCode && f.validFrom && f.validUntil
    && f.reason.trim();

  return (
    <>
      <Card>
        <div style={titulo}>
          <strong>Delegar un turno</strong>
          <Chip tone="info">{propias.length} autoridades propias</Chip>
        </div>
        <Fallo error={mias.error || gente.error} que="sus autoridades"
               onRecargar={() => { mias.recargar(); gente.recargar(); }} />

        {/* SE DELEGA LO PROPIO. El desplegable trae SOLO las autoridades de
            quien está en la sesión, porque el servidor rechaza delegar lo de
            otro —GOS-106, y la fila quedaba marcada igual que un turno
            legítimo, así que era más sigilosa que la auto-concesión—. */}
        <div style={{ ...fila, marginTop: 12 }}>
          <Field label="Autoridad que presta"
                 hint="Solo las suyas: nadie delega lo que no tiene">
            <select style={inputEstilo} value={f.authorityCode} disabled={obrando}
                    onChange={e => {
                      const a = propias.find(x => x.authority_code === e.target.value);
                      setF(x => ({ ...x, authorityCode: e.target.value,
                                   scope: a?.scope || "*" }));
                    }}>
              <option value="">
                {propias.length ? "Elija una de las suyas…" : "No tiene autoridades propias"}
              </option>
              {propias.map(a => (
                <option key={`${a.authority_code}-${a.scope}`} value={a.authority_code}>
                  {a.name} — alcance {a.scope}
                  {a.limit_minor != null
                    ? ` — techo ${deMenores(a.limit_minor, a.limit_currency)}`
                    : ""}
                </option>
              ))}
            </select>
          </Field>
          <Personas label="A quién" value={f.toUserId} onChange={set("toUserId")}
                    disabled={obrando} gente={lista} excluir={yo?.id}
                    hint="Quien cubre el turno" />
          <Txt label="Alcance" value={f.scope} onChange={set("scope")}
               disabled={obrando} />
        </div>
        <div style={{ ...fila, marginTop: 10 }}>
          <Txt label="Desde" tipo="date" value={f.validFrom}
               onChange={set("validFrom")} disabled={obrando} />
          <Txt label="Hasta" tipo="date" value={f.validUntil}
               onChange={set("validUntil")} disabled={obrando} />
          <Txt label="Motivo" value={f.reason} onChange={set("reason")}
               disabled={obrando} ph="Vacaciones del 15 al 30" />
          <Btn variant="primary" disabled={obrando || !puede}
               onClick={() => correr(async () => {
                 const r = await apiFetch("/authority/delegate", { method: "POST", body: {
                   toUserId: Number(f.toUserId), authorityCode: f.authorityCode,
                   scope: f.scope || "*", validFrom: f.validFrom,
                   validUntil: f.validUntil, reason: f.reason.trim() } });
                 setF(x => ({ ...x, toUserId: "", reason: "" }));
                 vivas.recargar(); return r;
               }, "Turno delegado.")}>
            Delegar
          </Btn>
        </div>

        {/* Las fechas son obligatorias en el servidor, con su motivo escrito:
            «una delegación sin fechas es una cesión permanente de autoridad
            disfrazada de turno». La pantalla lo dice ANTES de intentar. */}
        {!puede && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
            Las dos fechas y el motivo son obligatorios: una delegación sin
            fechas es una cesión permanente de autoridad disfrazada de turno.
          </p>
        )}
      </Card>

      <Card style={{ marginTop: 14 }}>
        <div style={titulo}>
          <strong>Turnos vigentes</strong>
          <Chip tone="info">{delegaciones.length}</Chip>
        </div>
        <Fallo error={vivas.error} que="las delegaciones" onRecargar={vivas.recargar} />
        <div style={{ marginTop: 12 }}>
          {delegaciones.length === 0
            ? <Empty title="Sin turnos delegados" />
            : <Table head={["Autoridad", "De", "A", "Desde", "Hasta", "Motivo"]}>
                {delegaciones.map(d => (
                  <tr key={d.id}>
                    <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                      {d.authority_code}
                      <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                        alcance {d.scope}
                      </div>
                    </td>
                    <td>{d.from_name}</td>
                    <td>{d.to_name}</td>
                    <td>{fmtFecha(d.valid_from)}</td>
                    <td>{fmtFecha(d.valid_until)}</td>
                    <td style={{ fontSize: 12.5 }}>{d.reason || "—"}</td>
                  </tr>
                ))}
              </Table>}
        </div>
      </Card>
    </>
  );
}

// ─── 3 · El barrido de lo vencido ───────────────────────────────────────────

function Barrido({ obrando, correr }) {
  const pendientes = useDatos("/authority/pending");
  const [res, setRes] = useState(null);
  // El campo se llama `pending`, leído del servidor. Mi primera versión ponía
  // `pending ?? pendientes`, que es adivinar con red: si el nombre fuera otro,
  // la pantalla mostraría «0 en su bandeja» y nadie sabría que no miró nada. Un
  // respaldo sobre un nombre inventado esconde el error en vez de evitarlo.
  const bandeja = pendientes.datos?.pending ?? [];

  return (
    <Card>
      <div style={titulo}>
        <strong>Autorizaciones vencidas</strong>
        {bandeja.length > 0 && <Chip tone="warn">{bandeja.length} en su bandeja</Chip>}
      </div>
      <Fallo error={pendientes.error} que="su bandeja" onRecargar={pendientes.recargar} />

      <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>
        El barrido revisa las autorizaciones cuyo plazo venció y las{" "}
        <strong>escala</strong> a quien sigue en la cadena, o las{" "}
        <strong>caduca</strong> si no hay a quién escalar. <strong>Nunca aprueba
        nada.</strong>
      </p>
      {/* Que el barrido sea del GRUPO y no de una empresa está razonado en el
          servicio: vence por FECHA, es una tarea del sistema y acotarlo por
          empresa dejaría las solicitudes de las demás abiertas para siempre.
          Se dice acá para que quien lo corre sepa qué alcance tiene. */}
      <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
        Alcanza a las tres empresas del grupo: vence por fecha, no por empresa.
        Una solicitud vencida de otra empresa también tiene que escalar.
      </p>

      <div style={{ ...fila, marginTop: 12 }}>
        <Btn variant="primary" disabled={obrando}
             onClick={() => correr(async () => {
               const r = await apiFetch("/authority/sweep", { method: "POST", body: {} });
               setRes(r);
               pendientes.recargar();
               return { ...r, aviso: (r?.escalados || r?.caducados)
                 ? `Se escalaron ${r.escalados} y caducaron ${r.caducados} de ` +
                   `${r.revisados} revisadas.`
                 : `Nada vencido: ${r?.revisados ?? 0} revisadas.` };
             }, "Barrido hecho.")}>
          Barrer vencidas
        </Btn>
      </div>

      {res && (
        <div style={{ marginTop: 12, display: "flex", gap: 10, flexWrap: "wrap" }}>
          <Chip mono tone={res.escalados ? "warn" : "neutral"}>
            {res.escalados ?? 0} escaladas
          </Chip>
          <Chip mono tone={res.caducados ? "danger" : "neutral"}>
            {res.caducados ?? 0} caducadas
          </Chip>
          <Chip mono>{res.revisados ?? 0} revisadas</Chip>
        </div>
      )}
    </Card>
  );
}

// ─── La pantalla ────────────────────────────────────────────────────────────

// ─── GOS-342 · «Yo autoricé otra cosa» ──────────────────────────────────────
//
// El servicio `verifyPayload` existe desde hace ciclos, está probado, tiene
// ruta —`POST /authority/requests/:id/verify`— y **ninguna pantalla lo
// llamaba**. Su propio comentario dice para qué está: «la disputa clásica es
// *yo autoricé otra cosa*; se resuelve comparando el hash de lo que se aprobó
// contra lo que se fue a ejecutar».
//
// O sea: la prueba documental que resuelve esa disputa estaba construida y no
// se podía pedir desde la aplicación. Es la clase que este proyecto lleva
// cerrando entero —un control correcto que nadie invoca—, y acá la mitad que
// faltaba era la pantalla.
//
// LO QUE ESTA PANTALLA NO HACE, Y POR QUÉ
//
// No se cablea sola antes de ejecutar. Decidir QUÉ operaciones exigen una
// autorización previa es una regla del negocio —qué monto, qué módulo, qué
// cargo— y no la invento. Lo que sí se puede hacer sin decidir nada es que una
// persona pueda pedir la comprobación cuando la necesite, que es exactamente
// para lo que el servicio se escribió.
//
// El contenido se pega tal cual: TIENE que ser el JSON que se va a ejecutar,
// porque la huella es sobre el texto exacto. Si la pantalla lo "arreglara"
// —reordenara claves, quitara espacios— la comprobación diría «alterado» sobre
// algo idéntico, y entonces nadie volvería a creerle.
function Comprobar() {
  const { obrando, correr, Aviso } = useAccion();
  const [id, setId] = useState("");
  const [texto, setTexto] = useState("");
  const [res, setRes] = useState(null);
  const [malFormado, setMalFormado] = useState(null);

  async function comprobar() {
    setRes(null); setMalFormado(null);
    let payload;
    try {
      payload = JSON.parse(texto);
    } catch (e) {
      // Un JSON mal pegado NO se manda: el servidor calcularía la huella de un
      // texto roto y respondería «alterado», que es la respuesta equivocada a
      // un problema de copiado.
      setMalFormado(e.message);
      return { ok: false, error: "CONTENIDO_ILEGIBLE" };
    }
    const r = await apiFetch(`/authority/requests/${Number(id)}/verify`,
      { method: "POST", body: { payload } });
    setRes(r);
    return r;
  }

  return (
    <Card>
      <strong style={{ display: "block", marginBottom: 8 }}>
        Lo autorizado contra lo que se va a ejecutar
      </strong>
      <p style={{ fontSize: 13, color: "var(--muted)" }}>
        Resuelve la disputa de <em>«yo autoricé otra cosa»</em>: compara la huella
        de lo que se aprobó contra el contenido que se va a ejecutar.{" "}
        <strong>Pegue el contenido exacto</strong> — la huella es sobre el texto,
        así que reordenar una clave ya da distinto.
      </p>
      <Aviso />

      <div style={fila}>
        <Txt label="Número de solicitud" value={id} tipo="number"
          onChange={setId} />
      </div>
      <Field label="Contenido que se va a ejecutar (JSON)"
        hint="tal cual, sin reacomodar">
        <textarea style={{ ...inputEstilo, minHeight: 140, fontFamily: "monospace" }}
          value={texto} placeholder={'{"concepto":"...","monto":1000000}'}
          onChange={e => setTexto(e.target.value)} />
      </Field>
      <div style={{ ...fila, marginTop: 8 }}>
        <Btn variant="primary" disabled={obrando || !id || !texto.trim()}
          onClick={() => correr(comprobar, "Comprobación hecha")}>
          Comprobar
        </Btn>
      </div>

      {malFormado && (
        <Card tone="danger" compact style={{ marginTop: 12 }}>
          <strong>El contenido no es JSON válido</strong> y por eso no se mandó:{" "}
          {malFormado}. Si se enviara, la huella de un texto roto saldría
          «alterada» y el problema parecería del contenido autorizado cuando es
          del copiado.
        </Card>
      )}

      {res && (
        <Card tone={res.ok ? "ok" : "danger"} compact style={{ marginTop: 12 }}>
          {res.ok
            ? <><strong>Coincide.</strong> Lo que se va a ejecutar es
                exactamente lo que se autorizó.</>
            : <><strong>{String(res.error || "").replace(/_/g, " ")}.</strong>{" "}
                {res.detail || "La comprobación no pasó."}</>}
        </Card>
      )}
    </Card>
  );
}

const PESTANAS = [
  { k: "conceder", t: "Conceder y revocar", C: Conceder },
  { k: "delegar", t: "Delegar turno", C: Delegar },
  { k: "barrido", t: "Vencidas", C: Barrido },
  { k: "comprobar", t: "Comprobar lo autorizado", C: Comprobar },
];

export function Autoridad() {
  const [cual, setCual] = useState("conceder");
  const yo = useDatos("/auth/me");
  const { obrando, correr, Aviso } = useAccion();
  const Actual = (PESTANAS.find(p => p.k === cual) || PESTANAS[0]).C;

  return (
    <>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
        {PESTANAS.map(p => (
          <Btn key={p.k} variant={cual === p.k ? "primary" : "default"}
               onClick={() => setCual(p.k)}>{p.t}</Btn>
        ))}
      </div>

      <Aviso />
      {/* `/auth/me` devuelve el usuario PLANO —`{id, username, role, name, ...}`—,
          no envuelto en `{user}`. Leído del servidor, no supuesto. */}
      <Actual obrando={obrando} correr={correr} yo={yo.datos} />
    </>
  );
}

export default Autoridad;
