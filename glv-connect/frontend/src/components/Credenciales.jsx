// GOS-62 · Las credenciales profesionales de la gente.
//
// LO QUE EL DUEÑO PIDIÓ
//
// > «Si hay que hacerlo, como también tener espacio para registrar otra tarjeta
// > de experto, certificados adicionales que le den relevancia a lo que hace.
// > Esto con los profesionales zootecnistas, experto en auditoría y otros
// > relevantes.»
//
// EL DEFECTO QUE CIERRA
//
// El número de tarjeta profesional se teclaba en cada dictamen veterinario y el
// sistema lo guardaba sin comprobar nada. Un dígito mal copiado viajaba al
// documento con el que un lote embarca, y nadie podía comprobar después que esa
// licencia existiera.
//
// POR QUÉ LA PANTALLA INSISTE EN LA VERIFICACIÓN
//
// Porque es la única diferencia que importa. Una credencial registrada dice
// «esta persona afirma tener esto»; una verificada dice «otra persona lo
// comprobó contra el registro del gremio». Solo la segunda sirve para firmar, y
// la pantalla lo muestra así: la no verificada sale en aviso, no en gris.
//
// Nadie puede verificar la suya propia. Eso lo impide el servidor, y la pantalla
// no ofrece el botón donde no corresponde para no prometer lo que va a negar.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo, AccionConMotivo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

export function Credenciales({ user }) {
  const mias = useDatos("/credentials/mias");
  const cat = useDatos("/credentials/catalogs");
  const porVencer = useDatos("/credentials/por-vencer?dias=90");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { mias.recargar(); porVencer.recargar(); cat.recargar(); },
  });

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {/* GOS-111 · Un fallo de carga se DICE. Antes se mostraba como
          «no hay nada», y eso hace que alguien registre otra vez lo que
          ya había registrado. */}
      <Fallo error={mias.error || cat.error || porVencer.error} que="sus credenciales"
             onRecargar={() => { mias.recargar(); cat.recargar(); porVencer.recargar(); }} />
      <Card>
        <strong>Mis credenciales profesionales</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
          La <strong>tarjeta profesional</strong> es la licencia con la que usted
          firma un dictamen ante una autoridad. Los <strong>certificados</strong>{" "}
          no habilitan a firmar, pero dicen por qué usted es la persona indicada:
          un curso de auditor líder, una tarjeta de experto, una acreditación.
        </p>
        <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          Una credencial solo sirve para firmar cuando <strong>otra persona</strong>{" "}
          la verificó. Nadie verifica la suya propia.
        </p>
        <Aviso />
      </Card>

      <Nueva cat={cat} obrando={obrando} correr={correr} />

      <Card>
        <strong>Lo que tengo registrado</strong>
        <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
          {(mias.datos?.credenciales ?? []).length === 0
            ? <Empty icon="○" title="Sin credenciales"
                     hint="Registre su tarjeta profesional: mientras no esté, el número se teclea a mano en cada dictamen y nadie lo comprueba." />
            : mias.datos.credenciales.map(c => (
                <Fila key={c.id} c={c} propia obrando={obrando} correr={correr} />
              ))}
        </div>
      </Card>

      {/* Lo que vence. Solo lo ve quien tiene la puerta alta: es la lista de
          toda la organización, no la propia. Si el servidor la niega, `datos`
          llega vacío y la tarjeta no se muestra. */}
      {(porVencer.datos?.credenciales ?? []).length > 0 && (
        <Card tone="warn">
          <strong>Credenciales por vencer o vencidas</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 13, opacity: .8 }}>
            Una tarjeta profesional colombiana no caduca; un curso sí. Lo que
            está acá tiene fecha de vencimiento registrada.
          </p>
          <div style={{ display: "grid", gap: 6 }}>
            {porVencer.datos.credenciales.map(c => (
              <div key={c.id} style={{ display: "flex", justifyContent: "space-between",
                                       gap: 10, flexWrap: "wrap", alignItems: "center",
                                       border: "1px solid var(--line)",
                                       borderRadius: 8, padding: "8px 11px" }}>
                <div>
                  <strong style={{ fontSize: 13.5 }}>{c.title}</strong>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2 }}>
                    {c.name || c.username}{c.number ? ` · N° ${c.number}` : ""}
                  </div>
                </div>
                <Chip tone={c.vencida ? "danger" : "warn"} mono>
                  {c.vencida ? `venció el ${c.valid_until}`
                             : `vence el ${c.valid_until} · ${c.dias} días`}
                </Chip>
              </div>
            ))}
          </div>
        </Card>
      )}

      <DeOtraPersona obrando={obrando} correr={correr} yo={user?.id} />

      <AdministrarCatalogo onCambio={() => cat.recargar()} />
    </div>
  );
}

// ─── GOS-459 · Volver oficial o retirar un tipo del catálogo ────────────────
//
// La pantalla ya dejaba AGREGAR un tipo al menú y decía «agregado como
// PROPUESTO». Lo que no había era cómo volverlo oficial ni retirarlo:
// `POST /credentials/catalogs/:cual/:code/estado` existía sin pantalla, así que
// todo tipo nuevo se quedaba propuesto para siempre y el desplegable de
// registrar una credencial se iba llenando de «· propuesto».
//
// PIDE SU PROPIO CATÁLOGO, con `?retirados=1`, y no reusa el de arriba. El de
// arriba llena el desplegable de registro y ahí los retirados NO deben salir:
// ofrecerlos haría que alguien registre una credencial con un tipo que el grupo
// ya no reconoce. Acá sí tienen que verse, porque sin verlos retirar sería
// irreversible desde la pantalla —y lo sería por un descuido de la lectura, no
// por una decisión—.
function AdministrarCatalogo({ onCambio }) {
  const cat = useDatos("/credentials/catalogs?retirados=1");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { cat.recargar(); onCambio(); } });
  const [abierto, setAbierto] = useState(false);

  // 403 acá es lo normal, no un fallo: administrar el catálogo pide
  // `management.APROBAR`. Quien no la tenga simplemente no ve esta tarjeta, en
  // vez de ver una tarjeta que no puede usar.
  if (cat.error?.status === 403) return null;

  const kinds = cat.datos?.kinds ?? [];
  const discs = cat.datos?.disciplines ?? [];
  const propuestos = [...kinds, ...discs].filter(x => x.status === "PROPUESTO").length;

  const estado = (cual, code, status) => correr(
    () => apiFetch(`/credentials/catalogs/${cual}/${code}/estado`,
      { method: "POST", body: { status } }),
    status === "ACTIVO"
      ? "Oficial. Ya se ofrece como un tipo más del grupo."
      : "Retirado del menú. Lo ya registrado con él no se borra.");

  const Fila_ = ({ x, cual }) => (
    <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap",
                  padding: "6px 10px", borderRadius: 7,
                  border: "1px solid var(--line)", background: "var(--surface)" }}>
      <strong style={{ fontSize: 13 }}>{x.label}</strong>
      <span style={{ fontSize: 11.5, color: "var(--muted)",
                     fontFamily: "var(--font-mono)" }}>{x.code}</span>
      {x.status === "ACTIVO" ? <Chip tone="ok">oficial</Chip>
        : x.status === "PROPUESTO" ? <Chip tone="warn">propuesto</Chip>
        : <Chip tone="neutral">retirado</Chip>}
      {x.habilita ? <Chip tone="info">habilita a firmar</Chip> : null}
      <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
        {x.status !== "ACTIVO" && (
          <Btn disabled={obrando} onClick={() => estado(cual, x.code, "ACTIVO")}>
            {x.status === "RETIRADO" ? "Reactivar" : "Volver oficial"}
          </Btn>
        )}
        {x.status !== "RETIRADO" && (
          <Btn variant="ghost" disabled={obrando}
               onClick={() => estado(cual, x.code, "RETIRADO")}>
            Retirar
          </Btn>
        )}
      </div>
    </div>
  );

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <strong>Catálogo de tipos y disciplinas</strong>
        <Btn onClick={() => setAbierto(a => !a)}>
          {abierto ? "Cerrar" : "Administrar"}
        </Btn>
      </div>
      <p style={{ margin: "6px 0 0", fontSize: 13 }}>
        {propuestos > 0
          ? `${propuestos} tipo(s) esperan volverse oficiales. Mientras tanto se ` +
            `ofrecen marcados «· propuesto», que es lo que hace que el menú se ` +
            `vea provisional.`
          : "Todo lo del menú es oficial. Un tipo retirado no se ofrece al " +
            "registrar, y lo ya registrado con él no se borra."}
      </p>

      {abierto && (
        <div style={{ marginTop: 12, display: "grid", gap: 12 }}>
          <Aviso />
          <div>
            <strong style={{ fontSize: 13 }}>Tipos de credencial</strong>
            <div style={{ marginTop: 7, display: "grid", gap: 6 }}>
              {kinds.length === 0
                ? <Empty icon="∅" title="Sin tipos" />
                : kinds.map(k => <Fila_ key={k.code} x={k} cual="kind" />)}
            </div>
          </div>
          <div>
            <strong style={{ fontSize: 13 }}>Disciplinas</strong>
            <div style={{ marginTop: 7, display: "grid", gap: 6 }}>
              {discs.length === 0
                ? <Empty icon="∅" title="Sin disciplinas" />
                : discs.map(d => <Fila_ key={d.code} x={d} cual="discipline" />)}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

// ─── Una credencial ─────────────────────────────────────────────────────────

function Fila({ c, propia, obrando, correr }) {
  return (
    <div style={{
      border: `1px solid ${c.sirve_para_firmar ? "var(--ok-bd)"
                          : c.habilita ? "var(--warn-bd)" : "var(--line)"}`,
      borderRadius: 8, padding: "10px 12px",
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10,
                    flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                        flexWrap: "wrap" }}>
            <strong style={{ fontSize: 13.5 }}>{c.title}</strong>
            <Chip tone="info">{c.kind_label}</Chip>
            {c.sirve_para_firmar
              ? <Chip tone="ok">habilita a firmar</Chip>
              : c.habilita
                // La no verificada sale en AVISO y no en gris: es la que alguien
                // podría creer buena.
                ? <Chip tone="warn">
                    {!c.number ? "sin número"
                     : !c.verificada ? "SIN VERIFICAR"
                     : "vencida"}
                  </Chip>
                // GOS-479 · El tipo RETIRADO va en AVISO y con su propio texto.
                // Sin esto caía en «acredita, no habilita» —el gris de los
                // tipos que NUNCA habilitaron— y la persona leería que su
                // tarjeta profesional no sirve para firmar y nunca sirvió. Lo
                // que pasó es otra cosa: la administración retiró el tipo, la
                // credencial sigue registrada, y se arregla en el catálogo, no
                // volviéndola a registrar.
                : c.tipo_retirado
                  ? <Chip tone="warn" title={
                      "La administración retiró este tipo del catálogo. Su " +
                      "credencial sigue registrada; el tipo ya no habilita a " +
                      "firmar. Se resuelve en el catálogo de tipos."}>
                      TIPO RETIRADO
                    </Chip>
                  : <Chip tone="neutral">acredita, no habilita</Chip>}
          </div>
          <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
            {c.number ? `N° ${c.number}` : "sin número"}
            {c.issuing_authority ? ` · ${c.issuing_authority}` : ""}
            {c.valid_until ? ` · vence el ${c.valid_until}` : " · no vence"}
            {!c.evidence_media_id ? " · SIN soporte escaneado" : ""}
          </div>
          {c.verificada && (
            <div style={{ marginTop: 4, fontSize: 11.5 }}>
              verificada por <strong>{c.verificada_por || "—"}</strong> el{" "}
              {String(c.verified_at).slice(0, 10)}
              {c.verified_note ? ` · ${c.verified_note}` : ""}
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {/* El botón de verificar no aparece en las propias: el servidor lo
              niega y ofrecerlo sería prometer lo que va a rechazar. */}
          {!propia && !c.verificada && (
            <AccionConMotivo etiqueta="Verificar" variant="primary"
              titulo="¿Contra qué la verificó?"
              hint="«Consultado en el registro del COMVEZCOL», «cotejado con el original físico». Es obligatorio: una verificación sin constancia es una firma en blanco, y dentro de dos años nadie sabrá qué se comprobó."
              obrando={obrando}
              onConfirmar={(m) => correr(
                () => apiFetch(`/credentials/${c.id}/verificar`,
                               { method: "POST", body: { note: m } }),
                "Credencial verificada.")} />
          )}
          <AccionConMotivo etiqueta="Dar de baja" variant="danger"
            titulo="¿Por qué se da de baja?"
            hint="Una credencial que desaparece sin motivo deja sin explicar los dictámenes que la citaron."
            obrando={obrando}
            onConfirmar={(m) => correr(
              () => apiFetch(`/credentials/${c.id}/baja`,
                             { method: "POST", body: { reason: m } }),
              "Credencial dada de baja.")} />
        </div>
      </div>
    </div>
  );
}

// ─── Registrar una nueva ────────────────────────────────────────────────────

function Nueva({ cat, obrando, correr }) {
  const [abierto, setAbierto] = useState(false);
  const [f, setF] = useState({ kind: "", discipline: "", title: "", number: "",
                               issuing_authority: "", issued_at: "", valid_until: "" });
  const [nuevoTipo, setNuevoTipo] = useState(null);

  const kinds = cat.datos?.kinds ?? [];
  const discs = cat.datos?.disciplines ?? [];

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <strong>Registrar una credencial</strong>
        <Btn onClick={() => setAbierto(v => !v)}>
          {abierto ? "Cancelar" : "Registrar"}
        </Btn>
      </div>

      {abierto && (
        <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {/* Las opciones vienen del servidor, nunca escritas acá: una lista
                copiada se separa de la que valida, y eso dejó dos tercios de
                los hallazgos sin gravedad reconocida antes de GOS-50. */}
            <Field label="tipo">
              <select value={f.kind} style={inputEstilo}
                      onChange={e => setF({ ...f, kind: e.target.value })}>
                <option value="">— elija —</option>
                {kinds.map(k => (
                  <option key={k.code} value={k.code}>
                    {k.label}{k.habilita ? " (habilita a firmar)" : ""}
                    {k.status === "PROPUESTO" ? " · propuesto" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="disciplina">
              <select value={f.discipline} style={inputEstilo}
                      onChange={e => setF({ ...f, discipline: e.target.value })}>
                <option value="">— sin disciplina —</option>
                {discs.map(d => (
                  <option key={d.code} value={d.code}>
                    {d.label}{d.status === "PROPUESTO" ? " · propuesto" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Btn onClick={() => setNuevoTipo(nuevoTipo ? null : { cual: "kind" })}>
              {nuevoTipo ? "Cerrar" : "No está en el menú"}
            </Btn>
          </div>

          {/* El dueño pidió esto para los gastos y vale igual acá: «agregar otro
              si este no aparece en el menú, que se pueda agregar, así el sistema
              va tomando esos nuevos datos para una actualización». Entra como
              PROPUESTO: se puede usar desde ya, pero sale marcado. */}
          {nuevoTipo && (
            <AgregarAlMenu cual={nuevoTipo.cual} obrando={obrando} correr={correr}
                           onCambiarCual={(cual) => setNuevoTipo({ cual })}
                           onHecho={() => setNuevoTipo(null)} />
          )}

          <Field label="cómo se llama el papel"
                 hint="Lo que un tercero lee: «Médico Veterinario», «Auditor Líder ISO 9001:2015». El tipo solo no dice nada.">
            <input value={f.title} style={inputEstilo}
                   onChange={e => setF({ ...f, title: e.target.value })} />
          </Field>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="número">
              <input value={f.number} style={inputEstilo}
                     onChange={e => setF({ ...f, number: e.target.value })} />
            </Field>
            <Field label="quién la expidió" style={{ flex: 1, minWidth: 160 }}
                   hint="COMVEZCOL, COPNIA, el organismo certificador. Sin esto un número no se puede comprobar en ninguna parte.">
              <input value={f.issuing_authority} style={inputEstilo}
                     onChange={e => setF({ ...f, issuing_authority: e.target.value })} />
            </Field>
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="expedida el">
              <input type="date" value={f.issued_at} style={inputEstilo}
                     onChange={e => setF({ ...f, issued_at: e.target.value })} />
            </Field>
            <Field label="vence el"
                   hint="Déjelo vacío si no vence. Una tarjeta profesional no caduca; un curso sí. Poner una fecha inventada haría que el sistema avisara de un vencimiento que no existe.">
              <input type="date" value={f.valid_until} style={inputEstilo}
                     onChange={e => setF({ ...f, valid_until: e.target.value })} />
            </Field>
          </div>

          <div>
            <Btn variant="primary" disabled={obrando || !f.kind || f.title.trim().length < 4}
                 onClick={() => correr(
                   () => apiFetch("/credentials", { method: "POST", body: {
                     ...f,
                     discipline: f.discipline || undefined,
                     number: f.number.trim() || undefined,
                     issuing_authority: f.issuing_authority.trim() || undefined,
                     issued_at: f.issued_at || undefined,
                     valid_until: f.valid_until || undefined,
                   } }),
                   "Credencial registrada. Pídale a otra persona que la verifique.")
                   .then(r => { if (r) { setAbierto(false);
                     setF({ kind: "", discipline: "", title: "", number: "",
                            issuing_authority: "", issued_at: "", valid_until: "" }); } })}>
              Registrar
            </Btn>
          </div>
        </div>
      )}
    </Card>
  );
}

function AgregarAlMenu({ cual, obrando, correr, onCambiarCual, onHecho }) {
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  const [habilita, setHabilita] = useState(false);

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12,
                  display: "grid", gap: 10 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="agregar a">
          <select value={cual} style={inputEstilo}
                  onChange={e => onCambiarCual(e.target.value)}>
            <option value="kind">la lista de tipos</option>
            <option value="discipline">la lista de disciplinas</option>
          </select>
        </Field>
        <Field label="código" hint="Letras, números y guiones bajos.">
          <input value={code} style={inputEstilo} placeholder="TARJETA_BASC"
                 onChange={e => setCode(e.target.value)} />
        </Field>
        <Field label="cómo se llama" style={{ flex: 1, minWidth: 160 }}>
          <input value={label} style={inputEstilo} placeholder="Tarjeta BASC"
                 onChange={e => setLabel(e.target.value)} />
        </Field>
      </div>
      {cual === "kind" && (
        <label style={{ fontSize: 12.5, display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={habilita}
                 onChange={e => setHabilita(e.target.checked)} />
          habilita a firmar un dictamen o un informe con validez ante un tercero
        </label>
      )}
      <p style={{ margin: 0, fontSize: 11.5, color: "var(--muted)" }}>
        Entra marcado como <strong>PROPUESTO</strong>: se puede usar desde ya, y
        alguien de dirección decide después si pasa a ser una categoría oficial
        del sistema.
      </p>
      <div>
        <Btn disabled={obrando || code.trim().length < 3 || label.trim().length < 3}
             onClick={() => correr(
               () => apiFetch(`/credentials/catalogs/${cual}`,
                 { method: "POST", body: { code, label, habilita: habilita ? 1 : 0 } }),
               "Agregado al menú como propuesto.").then(r => { if (r) onHecho(); })}>
          Agregar al menú
        </Btn>
      </div>
    </div>
  );
}

// ─── Las de otra persona ────────────────────────────────────────────────────

function DeOtraPersona({ obrando, correr, yo }) {
  const [id, setId] = useState("");
  const consultado = /^\d+$/.test(id) ? Number(id) : null;
  const otras = useDatos(consultado ? `/credentials/de/${consultado}` : null);

  return (
    <Card>
      <strong>Credenciales de otra persona</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13, opacity: .75 }}>
        Para verificarlas. Requiere la puerta alta de gestión: verificar una
        credencial es lo que la vuelve utilizable para firmar, así que es el acto
        que más pesa de este módulo.
      </p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="id del usuario">
          <input value={id} style={{ ...inputEstilo, width: 120 }}
                 onChange={e => setId(e.target.value)} />
        </Field>
        <Btn onClick={() => otras.recargar()} disabled={!consultado}>Consultar</Btn>
      </div>

      {consultado && (
        <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
          {(otras.datos?.credenciales ?? []).length === 0
            ? <Empty icon="○" title="Nada registrado"
                     hint="Esa persona no tiene credenciales registradas, o no es de su organización." />
            : otras.datos.credenciales.map(c => (
                <Fila key={c.id} c={c} propia={c.user_id === yo}
                      obrando={obrando} correr={correr} />
              ))}
        </div>
      )}
    </Card>
  );
}
