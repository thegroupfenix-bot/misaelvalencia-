// GOS-183 · El control de versiones de los documentos del sistema de gestión.
//
// QUÉ CUBRE
//
//   GET  /management/documents/:id/versions   (nueva)
//   POST /management/documents/:id/versions   (nueva)
//   POST /management/versions/:id/approve     la que no tenía camino
//
// POR QUÉ ESTO NO ERA «UNA PANTALLA QUE FALTA»
//
// La aprobación de versiones existía, con su regla de que quien redacta no
// aprueba, y existía la consulta de «cuál es la versión vigente». Lo que no
// existía en ninguna parte del sistema era crear una versión: busqué el INSERT
// en servicios, rutas y siembra y no hay uno solo.
//
// O sea que el control documental estaba estructuralmente muerto: nunca podía
// haber una versión que aprobar, y «cuál es la vigente» respondía que ninguna,
// para siempre. Una pantalla para el botón de aprobar habría sido un botón para
// algo que no puede pasar.
//
// TRES COSAS QUE LA PANTALLA DICE Y EL SERVICIO DECIDE
//
// 1 · QUIEN REDACTA NO APRUEBA. El servidor lo rechaza con
//     `SELF_APPROVAL_FORBIDDEN`. La pantalla no ofrece el botón sobre una
//     versión que usted mismo preparó, y dice por qué: hace falta otra persona,
//     no otro papel. Es la distinción que ya apliqué en la liberación de
//     embarques — un requisito que no se arregla con ningún documento.
//
// 2 · APROBAR UNA VERSIÓN DEJA OBSOLETA LA ANTERIOR, en la misma transacción.
//     No es un efecto secundario escondido: es el punto del control documental,
//     y la pantalla lo advierte antes, nombrando la versión que va a quedar
//     obsoleta.
//
// 3 · EL MOTIVO DEL CAMBIO NO ES OBLIGATORIO, y eso está pendiente del dueño.
//     La columna admite nulo, así que no lo bloqueo. Pero una versión sin
//     motivo escrito es lo primero que pregunta una auditoría documental, así
//     que la pantalla lo pide, y el servidor devuelve un aviso cuando falta.
//
// LO QUE NO INVENTO: EL NÚMERO DE VERSIÓN
//
// Se teclea. No lo genero —«1.0», «A», «01»— porque el control documental de
// GLV puede usar letras, y una numeración inventada por mí quedaría escrita en
// cada procedimiento firmado. La base impide la repetida.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const ESTADO = {
  BORRADOR: { tono: "warn", texto: "borrador" },
  VIGENTE: { tono: "ok", texto: "vigente" },
  OBSOLETA: { tono: "neutral", texto: "obsoleta" },
};

function Nueva({ documentId, onHecho }) {
  const [version, setVersion] = useState("");
  const [motivo, setMotivo] = useState("");
  const { obrando, correr, Aviso } = useAccion({ onHecho });

  async function crear() {
    await correr(async () => {
      const r = await apiFetch(`/management/documents/${documentId}/versions`,
        { method: "POST", body: {
            version: version.trim(),
            // El motivo vacío NO se manda como cadena vacía: «sin motivo» y
            // «motivo en blanco» se leen igual después, y uno de los dos es un
            // dato y el otro un descuido.
            ...(motivo.trim() ? { change_reason: motivo.trim() } : {}),
          } });
      setVersion(""); setMotivo("");
      return r;
    }, "Versión creada en borrador.");
  }

  return (
    <Card tone="info" compact>
      <strong style={{ fontSize: 13 }}>Nueva versión</strong>
      <p style={{ margin: "4px 0 8px", fontSize: 12, color: "var(--muted)" }}>
        Nace en <strong>borrador</strong>, siempre: nacer vigente se saltaría la
        aprobación, que es donde vive la regla de que quien redacta no aprueba.
      </p>
      <div style={{ display: "grid", gap: 8,
                    gridTemplateColumns: "1fr 2fr auto" }}>
        <Field label="Versión" hint="La que use el control documental.">
          <input style={inputEstilo} value={version} disabled={obrando}
            placeholder="1.0" onChange={e => setVersion(e.target.value)} />
        </Field>
        <Field label="Motivo del cambio"
          hint="Lo primero que pregunta una auditoría. No es obligatorio todavía.">
          <input style={inputEstilo} value={motivo} disabled={obrando}
            onChange={e => setMotivo(e.target.value)} />
        </Field>
        <div style={{ alignSelf: "end" }}>
          <Btn variant="primary" onClick={crear}
            disabled={obrando || !version.trim()}>
            {obrando ? "Creando…" : "Crear"}
          </Btn>
        </div>
      </div>
      <Aviso />
    </Card>
  );
}

function Versiones({ doc, user }) {
  const v = useDatos(`/management/documents/${doc.id}/versions`);
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => v.recargar() });

  if (v.error) {
    return <Fallo error={v.error} que="las versiones" onRecargar={v.recargar} />;
  }

  const versiones = v.datos?.versions ?? [];
  const vigente = versiones.find(x => x.status === "VIGENTE") || null;

  async function aprobar(fila) {
    await correr(() => apiFetch(`/management/versions/${fila.id}/approve`,
      { method: "POST", body: {} }),
      vigente
        ? `Versión ${fila.version} vigente. La ${vigente.version} quedó obsoleta.`
        : `Versión ${fila.version} vigente.`);
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <Nueva documentId={doc.id} onHecho={() => v.recargar()} />
      <Aviso />

      {versiones.length === 0 ? (
        <Empty title="Este documento no tiene ninguna versión"
          hint="Sin una versión aprobada, el documento no rige: no hay nada que la gente deba seguir." />
      ) : (
        <Table head={["Versión", "Estado", "Motivo del cambio", "Preparó",
                      "Aprobó", "Vigente desde", "Hasta", ""]}>
          {versiones.map(f => {
            const e = ESTADO[f.status] || { tono: "neutral", texto: f.status };
            // Quien preparó no aprueba. El servidor lo rechaza; la pantalla no
            // ofrece el botón, porque este requisito no se arregla con ningún
            // documento: hace falta otra persona.
            const propia = f.prepared_by && f.prepared_by === user?.id;
            const aprobable = f.status === "BORRADOR" && !propia;

            return (
              <tr key={f.id}>
                <td><Chip mono>{f.version}</Chip></td>
                <td><Chip tone={e.tono}>{e.texto}</Chip></td>
                <td style={{ fontSize: 12 }}>
                  {f.change_reason ?? (
                    <span style={{ color: "var(--warn-fg, var(--muted))" }}>
                      sin motivo escrito
                    </span>
                  )}
                </td>
                <td>{f.prepared_by_name ?? "—"}</td>
                <td>{f.approved_by_name ?? "—"}</td>
                <td>{fmtFecha(f.valid_from)}</td>
                <td>{fmtFecha(f.valid_until)}</td>
                <td>
                  {f.status === "BORRADOR" && (
                    aprobable
                      ? <Btn disabled={obrando} onClick={() => aprobar(f)}>
                          Aprobar
                        </Btn>
                      : <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                          usted la preparó
                        </span>
                  )}
                </td>
              </tr>
            );
          })}
        </Table>
      )}

      {vigente && versiones.some(x => x.status === "BORRADOR") && (
        <Card tone="warn" compact>
          <strong>Aprobar un borrador deja obsoleta la versión {vigente.version}</strong>,
          en el mismo movimiento. Es el punto del control documental: una sola
          versión rige a la vez.
        </Card>
      )}

      {versiones.some(x => x.prepared_by && x.prepared_by === user?.id
                        && x.status === "BORRADOR") && (
        <Card tone="info" compact>
          Hay un borrador que usted preparó. <strong>Quien redacta no
          aprueba</strong>, así que tiene que aprobarlo otra persona: no es un
          papel que falte, es una firma de alguien más.
        </Card>
      )}
    </div>
  );
}

export default function VersionesDeDocumento({ user }) {
  const docs = useDatos("/management/documents");
  const [abierto, setAbierto] = useState(null);

  if (docs.error) {
    return <Fallo error={docs.error} que="los documentos"
      onRecargar={docs.recargar} />;
  }

  const lista = docs.datos?.documents ?? [];

  return (
    <Card>
      <strong>Control de versiones de documentos</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13, color: "var(--muted)" }}>
        Cada documento del sistema de gestión rige por su versión vigente.
        Aprobar una deja obsoleta la anterior, y quien redacta no aprueba.
      </p>

      {lista.length === 0 && !docs.cargando ? (
        <Empty title="Sin documentos"
          hint="Un sistema de gestión sin documentos no tiene nada que controlar." />
      ) : (
        <Table head={["Código", "Documento", "Proceso", "Tipo", ""]}>
          {lista.map(d => (
            <tr key={d.id}>
              <td><Chip mono>{d.code}</Chip></td>
              <td>{d.title}</td>
              <td>{d.process_code ?? "—"}</td>
              <td>{d.doc_type ?? "—"}</td>
              <td>
                <Btn variant={abierto === d.id ? "default" : "primary"}
                  onClick={() => setAbierto(abierto === d.id ? null : d.id)}>
                  {abierto === d.id ? "Cerrar" : "Versiones"}
                </Btn>
              </td>
            </tr>
          ))}
        </Table>
      )}

      {abierto && (
        <div style={{ marginTop: 12 }}>
          <Versiones doc={lista.find(d => d.id === abierto)} user={user} />
        </div>
      )}
    </Card>
  );
}
