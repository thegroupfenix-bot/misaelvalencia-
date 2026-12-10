// GOS-182 · Gobernanza operativa. Los dos endpoints de escritura del módulo.
//
// QUÉ CUBRE
//
//   POST /governance/sweep           escalar las tareas vencidas
//   POST /governance/integrations    registrar un conector con un proveedor
//
// Y de paso deja de estar invisible todo lo que el módulo ya leía —la vigilancia
// de tareas, los dueños de cada módulo, los conectores— porque ninguna línea del
// frontend llamaba a este módulo. El contador de deuda no lo decía: solo mira
// verbos de escritura, y eso es una decisión razonable con una consecuencia
// —un módulo entero de lectura puede quedar sin pantalla sin que nada avise—.
//
// EL BARRIDO: QUÉ HACE Y QUÉ NO
//
// Busca las tareas con plazo cumplido que no están cerradas y crea una alerta
// por cada una, dirigida al supervisor del área o, pasados tres días, a quien
// escala. No cierra ni reasigna nada: solo pone el aviso donde se ve.
//
// La pantalla dice dos cosas que el servicio no dice:
//
//   · «cero revisadas» es una respuesta, no un fracaso. Un botón que no cambia
//     nada se lee como un botón roto, y a la segunda vez nadie lo usa.
//   · el barrido alcanza a las tres empresas. La tabla de tareas no tiene
//     columna de empresa, así que una tarea vencida de Miami la escala el mismo
//     clic. Quien lo aprieta tiene que saberlo.
//
// EL CONECTOR: LA CLAVE NO VA ACÁ, Y ESO ES EL PUNTO
//
// `auth_mode` por omisión es `api_key_reference`: una REFERENCIA a la clave, no
// la clave. El conector guarda con quién se habla y por dónde; el secreto vive
// en las variables de entorno del servidor.
//
// La pantalla lo dice en letras grandes porque es el error que un formulario de
// integración invita a cometer: hay un campo libre y una clave a mano. Una clave
// pegada acá queda en la base, en las copias de respaldo y en la pantalla de
// cualquiera con nivel 45.
//
// Y la dirección tiene que ser HTTPS. Lo valida el servidor; la pantalla lo
// avisa antes de intentar, porque mandar credenciales por HTTP a un proveedor es
// exactamente lo que no se puede deshacer después.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// Las cinco categorías que el servidor acepta. Vienen de su `CHECK` y de su
// validación: una sexta inventada acá daría un rechazo que el formulario no
// explicaba.
const CATEGORIAS = [
  { v: "carrier", t: "Transportador" },
  { v: "customs", t: "Aduanas" },
  { v: "freight_forwarder", t: "Agente de carga" },
  { v: "port", t: "Puerto o terminal" },
  { v: "tracking", t: "Rastreo" },
];

const ESTADOS = ["planned", "active", "suspended"];

function Barrido({ onHecho }) {
  const [res, setRes] = useState(null);
  const { obrando, correr, Aviso } = useAccion();

  async function barrer() {
    setRes(null);
    await correr(async () => {
      const r = await apiFetch("/governance/sweep", { method: "POST", body: {} });
      setRes(r);
      onHecho?.();
      return r;
    }, "Barrido hecho.");
  }

  return (
    <Card>
      <strong>Escalar las tareas vencidas</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13, color: "var(--muted)" }}>
        Busca las tareas con el plazo cumplido que siguen abiertas y crea una
        alerta por cada una: al supervisor del área, o a quien escala si lleva
        tres días o más. <strong>No cierra ni reasigna nada</strong>: pone el
        aviso donde se ve.
      </p>

      <Card tone="warn" compact>
        <strong>Esto alcanza a las tres empresas.</strong> El vencimiento es por
        fecha y las tareas no están separadas por empresa, así que su clic
        escala también lo de Brasil y Miami.
      </Card>

      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={barrer} disabled={obrando}>
          {obrando ? "Barriendo…" : "Barrer vencidas"}
        </Btn>
      </div>
      <Aviso />

      {res && (
        <Card tone={res.reviewed > 0 ? "warn" : "ok"} compact style={{ marginTop: 10 }}>
          {res.reviewed > 0
            ? <><strong>{res.reviewed} tarea(s) vencidas revisadas.</strong>{" "}
                Cada una tiene su alerta abierta abajo.</>
            : <><strong>Ninguna tarea está vencida.</strong> Eso es una
                respuesta, no un fracaso: no había nada con el plazo
                cumplido.</>}
        </Card>
      )}
    </Card>
  );
}

function Conector({ onCreado }) {
  const [campos, setCampos] = useState({
    code: "", provider_name: "", category: "carrier",
    base_url: "", status: "planned",
  });
  const { obrando, correr, Aviso } = useAccion();
  const set = (k, v) => setCampos(c => ({ ...c, [k]: v }));

  // El servidor exige HTTPS. Se avisa antes de intentar porque el error de
  // mandar credenciales por HTTP a un proveedor no se puede deshacer después.
  const urlMala = campos.base_url.trim() !== "" &&
                  !/^https:\/\//i.test(campos.base_url.trim());

  async function crear() {
    await correr(async () => {
      const body = {
        code: campos.code.trim().toLowerCase(),
        provider_name: campos.provider_name.trim(),
        category: campos.category,
        status: campos.status,
      };
      // La dirección vacía se omite, no se manda como cadena vacía: un
      // conector sin dirección todavía no la tiene, y una cadena vacía
      // guardada se lee después como «la tiene y está en blanco».
      if (campos.base_url.trim()) body.base_url = campos.base_url.trim();

      // `auth_mode` NO se manda: el servidor lo deja en `api_key_reference`,
      // que es una referencia a la clave y no la clave. Ofrecer el campo acá
      // invitaría a escribir el secreto en un formulario.
      const r = await apiFetch("/governance/integrations",
                               { method: "POST", body });
      setCampos({ code: "", provider_name: "", category: "carrier",
                  base_url: "", status: "planned" });
      onCreado?.(r);
      return r;
    }, "Conector registrado.");
  }

  const falta = !campos.code.trim() || !campos.provider_name.trim() || urlMala;

  return (
    <Card>
      <strong>Registrar un conector</strong>

      <Card tone="danger" compact style={{ marginTop: 8 }}>
        <strong>La clave del proveedor NO va acá.</strong> Este registro guarda
        con quién se habla y por dónde; el secreto vive en las variables de
        entorno del servidor. Una clave escrita en este formulario quedaría en
        la base de datos, en las copias de respaldo y a la vista de cualquiera
        que pueda abrir esta pantalla.
      </Card>

      <div style={{ display: "grid", gap: 10, marginTop: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <Field label="Código" hint="Sin espacios. Queda en minúsculas.">
          <input style={inputEstilo} value={campos.code} disabled={obrando}
            onChange={e => set("code", e.target.value)} />
        </Field>
        <Field label="Proveedor">
          <input style={inputEstilo} value={campos.provider_name} disabled={obrando}
            onChange={e => set("provider_name", e.target.value)} />
        </Field>
        <Field label="Categoría">
          <select style={inputEstilo} value={campos.category} disabled={obrando}
            onChange={e => set("category", e.target.value)}>
            {CATEGORIAS.map(c => <option key={c.v} value={c.v}>{c.t}</option>)}
          </select>
        </Field>
        <Field label="Dirección base (opcional)"
          hint={urlMala ? "Tiene que empezar por https://" : "Solo HTTPS."}>
          <input style={inputEstilo} value={campos.base_url} disabled={obrando}
            placeholder="https://api.proveedor.com"
            onChange={e => set("base_url", e.target.value)} />
        </Field>
        <Field label="Estado">
          <select style={inputEstilo} value={campos.status} disabled={obrando}
            onChange={e => set("status", e.target.value)}>
            {ESTADOS.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </Field>
      </div>

      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={crear} disabled={obrando || falta}>
          {obrando ? "Registrando…" : "Registrar"}
        </Btn>
      </div>
      {urlMala && (
        <p style={{ margin: "6px 0 0", fontSize: 11.5, color: "var(--danger-fg)" }}>
          La dirección tiene que empezar por <strong>https://</strong>. Mandar
          credenciales por HTTP a un proveedor no se puede deshacer después.
        </p>
      )}
      <Aviso />
    </Card>
  );
}

export default function Gobernanza() {
  const vig = useDatos("/governance/oversight");
  const con = useDatos("/governance/integrations");
  const dueños = useDatos("/governance/module-ownership");

  if (vig.error) {
    return <Fallo error={vig.error} que="la vigilancia de tareas"
      onRecargar={vig.recargar} />;
  }

  const tareas = vig.datos?.tasks ?? [];
  const alertas = vig.datos?.alerts ?? [];
  // `/integrations` devuelve el arreglo directo, no envuelto en un objeto.
  const conectores = Array.isArray(con.datos) ? con.datos : [];
  const propietarios = Array.isArray(dueños.datos) ? dueños.datos : [];

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Barrido onHecho={() => vig.recargar()} />

      <Card>
        <strong>Alertas abiertas</strong>
        <div style={{ marginTop: 10 }}>
          {alertas.length === 0 ? (
            <Empty title="Sin alertas abiertas"
              hint="Ninguna tarea vencida está escalada ahora mismo." />
          ) : (
            <Table head={["Nivel", "Tarea", "Módulo", "Para", "Mensaje", "Desde"]}>
              {alertas.map(a => (
                <tr key={a.id}>
                  <td>
                    <Chip tone={a.escalation_level >= 2 ? "danger" : "warn"}>
                      {a.escalation_level >= 2 ? "escalada" : "aviso"}
                    </Chip>
                  </td>
                  <td>{a.task_title}</td>
                  <td><Chip mono>{a.module}</Chip></td>
                  <td>{a.recipient_role}</td>
                  <td style={{ fontSize: 12 }}>{a.message}</td>
                  <td>{fmtFecha(a.created_at)}</td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      </Card>

      <Card>
        <strong>Tareas abiertas</strong>
        <p style={{ margin: "4px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          Las vencidas van primero. Una tarea sin plazo no vence nunca y por eso
          el barrido no la toca.
        </p>
        {tareas.length === 0 ? (
          <Empty title="Sin tareas abiertas" />
        ) : (
          <Table head={["Tarea", "Módulo", "Asignada a", "Supervisa", "Plazo", "Estado"]}>
            {tareas.map(t => {
              const vencida = t.deadline && new Date(t.deadline) < new Date();
              return (
                <tr key={t.id}>
                  <td>{t.title}</td>
                  <td><Chip mono>{t.module || "—"}</Chip></td>
                  <td>{t.assigned_name ?? "—"}</td>
                  <td>{t.supervisor_name ?? "—"}</td>
                  <td>
                    {t.deadline
                      ? <Chip tone={vencida ? "danger" : "neutral"}>
                          {fmtFecha(t.deadline)}
                        </Chip>
                      : <span style={{ opacity: .6 }}>sin plazo</span>}
                  </td>
                  <td>{t.status}</td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>

      <Conector onCreado={() => con.recargar()} />

      <Card>
        <strong>Conectores registrados</strong>
        <div style={{ marginTop: 10 }}>
          {conectores.length === 0 ? (
            <Empty title="Sin conectores"
              hint="Un conector registra con quién se habla y por dónde, nunca la clave." />
          ) : (
            <Table head={["Código", "Proveedor", "Categoría", "Dirección",
                          "Autenticación", "Estado"]}>
              {conectores.map(c => (
                <tr key={c.id}>
                  <td><Chip mono>{c.code}</Chip></td>
                  <td>{c.provider_name}</td>
                  <td>{c.category}</td>
                  <td style={{ fontSize: 12 }}>{c.base_url ?? "—"}</td>
                  <td><Chip mono>{c.auth_mode}</Chip></td>
                  <td>
                    <Chip tone={c.status === "active" ? "ok" : "neutral"}>
                      {c.status}
                    </Chip>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      </Card>

      <Card>
        <strong>Quién responde por cada módulo</strong>
        <p style={{ margin: "4px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          Es la tabla con la que el barrido decide a quién le llega el aviso: al
          supervisor primero, a quien escala si lleva tres días.
        </p>
        {propietarios.length === 0 ? (
          <Empty title="Sin dueños de módulo" />
        ) : (
          <Table head={["Módulo", "Área", "Dueño", "Supervisa", "Escala a"]}>
            {propietarios.map(o => (
              <tr key={o.module}>
                <td><Chip mono>{o.module}</Chip></td>
                <td>{o.department}</td>
                <td>{o.owner_role}</td>
                <td>{o.supervisor_role}</td>
                <td>{o.escalation_role}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
