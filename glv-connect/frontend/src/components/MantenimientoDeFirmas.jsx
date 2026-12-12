// GOS-178 · Las dos tareas de mantenimiento de firmas que no tenían camino.
//
// QUÉ CUBRE
//
//   POST /firmas/barrer-vencidas                     vencer las solicitudes sin respuesta
//   POST /firmas/integridad/:entityType/:entityId    ¿el documento cambió después de firmarse?
//
// POR QUÉ ESTAS DOS VAN JUNTAS
//
// Son las dos preguntas que se le hacen a un expediente de firmas cuando nadie
// está mirando una firma en particular: «¿qué quedó colgado?» y «¿lo que está
// firmado sigue siendo lo que se firmó?». Las dos son de mantenimiento y
// ninguna pertenece a un módulo: por eso el servidor las pide por NIVEL y no
// por permiso de módulo.
//
// CUATRO COSAS QUE LA PANTALLA DICE Y EL SERVICIO NO
//
// 1 · EL BARRIDO ALCANZA A LAS TRES EMPRESAS. `barrerVencidas` vence por FECHA
//     y no filtra por empresa, a propósito: una solicitud vencida lo está en
//     cualquier sede. Pero quien lo corre tiene que saber que su clic toca
//     expedientes de Colombia, Brasil y Miami, no solo los suyos. Un alcance
//     global que la pantalla no menciona es un alcance global que sorprende.
//
// 2 · «CERO VENCIDAS» ES UNA RESPUESTA, NO UN FRACASO. El servicio devuelve
//     `{ ok: true, vencidas: 0 }` y se va. Sin decirlo, un botón que no cambia
//     nada se lee como un botón roto, y la próxima vez nadie lo usa.
//
// 3 · «FUENTE» DECIDE QUÉ SIGNIFICA «INTACTO». La verificación compara contra
//     el documento guardado —`BASE_DE_DATOS`— o contra el que entrega quien
//     pregunta. Son dos afirmaciones distintas: la primera sirve ante una
//     auditoría, la segunda solo dice que la pantalla y la firma concuerdan.
//     Sin ese campo a la vista, «intacto» no se puede interpretar, así que la
//     pantalla lo muestra siempre y en esas palabras.
//
// 4 · CERO FIRMAS NO ES «INTACTO». Un documento sin firmas vivas devuelve
//     `alterado: false`, que pintado en verde diría «verificado». No hay nada
//     contra lo que comparar: eso no es integridad comprobada, es ausencia de
//     firma, y es lo que hay que ir a arreglar.

// EL NIVEL, Y UNA CORRECCIÓN A LO QUE ESCRIBÍ EN GOS-178
//
// En GOS-178 escribí acá que la pantalla no podía saber el nivel del cargo
// porque la sesión trae el ROL, y que esconder los botones exigiría copiar al
// navegador la tabla que traduce rol a nivel.
//
// ERA FALSO, y lo descubrí al mirar otro panel: `src/roleLevels.js` ya tiene
// esa tabla, es la única copia del frontend —GOS-30 juntó cinco— y
// `backend/tests/niveles-de-rol.test.js` la compara con `middleware/rbac.js`
// rol por rol, así que no se puede desfasar en silencio. Usarla no crea una
// copia: la copia existe y está vigilada.
//
// Así que la pantalla sí avisa antes de intentar. Lo que NO hace es esconder el
// bloque: quien no tiene el nivel ve que la tarea existe y por qué no le
// corresponde, en vez de una pantalla a la que le falta un pedazo sin
// explicación. El servidor sigue siendo el que decide; esto solo evita el clic
// que iba a ser rechazado.

import { useState } from "react";
import { Card, Btn, Chip, Field, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { roleLevel } from "../roleLevels.js";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// El nivel que `POST /firmas/barrer-vencidas` exige: `requireLevel(55)`. Está
// acá con el nombre de la ruta para que se pueda encontrar si cambia, y la
// prueba de niveles impide que la tabla que lo traduce se desfase.
const NIVEL_BARRIDO = 55;

function Barrido({ nivel }) {
  const puede = nivel >= NIVEL_BARRIDO;
  const [asOf, setAsOf] = useState("");
  const [res, setRes] = useState(null);
  const { obrando, correr, Aviso } = useAccion();

  async function barrer() {
    setRes(null);
    await correr(async () => {
      // `asOf` vacío NO se manda: el servidor usa su propia noción de hoy, que
      // sale del servicio de fechas y no del reloj del navegador. Mandar la
      // fecha del navegador haría que el resultado dependiera de la zona
      // horaria de quien aprieta el botón.
      const r = await apiFetch("/firmas/barrer-vencidas", {
        method: "POST", body: asOf ? { asOf } : {},
      });
      setRes(r);
      return r;
    }, "Barrido hecho.");
  }

  return (
    <Card>
      <strong>Vencer las solicitudes sin respuesta</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13, color: "var(--muted)" }}>
        Una solicitud de firma con plazo cumplido y sin respuesta queda
        <strong> vencida</strong>, y a quien la pidió le llega un aviso. El
        silencio no firma: hay que reenviarla o escalar.
      </p>

      {puede ? (
        <Card tone="info" compact style={{ marginBottom: 10 }}>
          Es una <strong>tarea de mantenimiento</strong>, no una acción de
          módulo: no pide permiso de un módulo, pide nivel del cargo.
        </Card>
      ) : (
        <Card tone="warn" compact style={{ marginBottom: 10 }}>
          <strong>Esta tarea no le corresponde a su cargo.</strong> Barrer
          vencidas cambia el estado de solicitudes de firma de las tres
          empresas, así que pide nivel de jefatura. Se la puede pedir a quien lo
          tenga; el botón queda a la vista para que sepa que la tarea existe.
        </Card>
      )}

      <Card tone="warn" compact>
        <strong>Esto alcanza a las tres empresas.</strong> El vencimiento es por
        fecha, y una solicitud vencida lo está en cualquier sede. Su clic toca
        expedientes de Colombia, Brasil y Miami, no solo los suyos.
      </Card>

      <div style={{ marginTop: 10, maxWidth: 260 }}>
        <Field label="Barrer como si fuera (opcional)"
          hint="Vacío significa hoy, según el reloj del servidor y no del navegador.">
          <input type="date" style={inputEstilo} value={asOf}
            onChange={e => { setAsOf(e.target.value); setRes(null); }} />
        </Field>
      </div>

      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={barrer} disabled={obrando || !puede}>
          {obrando ? "Barriendo…" : "Barrer vencidas"}
        </Btn>
      </div>
      <Aviso />

      {res && (
        <Card tone={res.vencidas > 0 ? "warn" : "ok"} compact style={{ marginTop: 10 }}>
          {res.vencidas > 0
            ? <><strong>{res.vencidas} solicitud(es) quedaron vencidas.</strong>{" "}
                A quien las pidió le llegó un aviso.</>
            : <><strong>Ninguna estaba vencida.</strong> Eso es una respuesta, no
                un fracaso: no había nada con el plazo cumplido.</>}
        </Card>
      )}
    </Card>
  );
}

function Integridad({ firmables }) {
  const [tipo, setTipo] = useState("");
  const [id, setId] = useState("");
  const [res, setRes] = useState(null);
  const { obrando, correr, Aviso } = useAccion();

  async function verificar() {
    setRes(null);
    await correr(async () => {
      // SIN cuerpo, a propósito: así el servicio lee el documento de la BASE y
      // la respuesta vale ante una auditoría. Si la pantalla mandara el
      // documento que tiene a la vista, quien pregunta decidiría la respuesta.
      const r = await apiFetch(
        `/firmas/integridad/${encodeURIComponent(tipo)}/${encodeURIComponent(id)}`,
        { method: "POST", body: {} });
      setRes(r);
      return r;
    }, "Verificación hecha.");
  }

  const sinFirmas = res && res.ok !== false && res.firmas === 0;

  return (
    <Card>
      <strong>¿El documento cambió después de firmarse?</strong>
      <p style={{ margin: "6px 0 12px", fontSize: 13, color: "var(--muted)" }}>
        Compara el documento <strong>guardado</strong> contra el resumen que
        quedó en cada firma. Es la pregunta de una auditoría.
      </p>

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <Field label="Tipo de documento">
          <select style={inputEstilo} value={tipo}
            onChange={e => { setTipo(e.target.value); setRes(null); }}>
            <option value="">— elegir —</option>
            {firmables.map(f => (
              <option key={f.tipo} value={f.tipo}>
                {f.tipo}{f.modulo ? ` · ${f.modulo}` : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Número del documento">
          <input style={inputEstilo} inputMode="numeric" value={id}
            onChange={e => { setId(e.target.value); setRes(null); }} />
        </Field>
      </div>

      <div style={{ marginTop: 12 }}>
        <Btn variant="primary" onClick={verificar} disabled={obrando || !tipo || !id}>
          {obrando ? "Verificando…" : "Verificar"}
        </Btn>
      </div>
      <Aviso />

      {res && res.ok === false && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          {res.detail ?? res.error}
        </Card>
      )}

      {sinFirmas && (
        <Card tone="warn" compact style={{ marginTop: 10 }}>
          <strong>Este documento no tiene firmas vivas.</strong> No hay nada
          contra lo que comparar, así que esto <strong>no</strong> es integridad
          comprobada: es ausencia de firma. {res.detail}
        </Card>
      )}

      {res && res.ok !== false && !sinFirmas && (
        <div style={{ marginTop: 10 }}>
          <Card tone={res.alterado ? "danger" : "ok"} compact>
            <strong>
              {res.alterado
                ? "El documento cambió después de firmarse"
                : "El documento corresponde a sus firmas"}
            </strong>
            <div style={{ marginTop: 4, fontSize: 12.5 }}>
              {res.firmas} firma(s) viva(s) · comparado contra{" "}
              <Chip mono>{res.fuente}</Chip>
            </div>
            {res.detail && (
              <div style={{ marginTop: 6, fontSize: 12.5 }}>{res.detail}</div>
            )}
          </Card>

          <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
            {res.fuente === "BASE_DE_DATOS"
              ? "Se comparó contra el documento guardado: esta respuesta vale ante una auditoría."
              : "Se comparó contra el documento que entregó quien pregunta, no contra el guardado."}
          </p>

          {(res.desajustadas ?? []).length > 0 && (
            <div style={{ marginTop: 10 }}>
              <Table head={["Firmante", "Cargo", "Firmado el", "Resumen firmado"]}>
                {res.desajustadas.map(d => (
                  <tr key={d.id}>
                    <td>{d.firmante}</td>
                    <td>{d.cargo}</td>
                    <td>{fmtFecha(d.firmado_el)}</td>
                    <td style={{ fontFamily: "ui-monospace, Menlo, monospace",
                                 fontSize: 11 }}>
                      {String(d.hash_firmado || "").slice(0, 16)}…
                    </td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

export default function MantenimientoDeFirmas({ user }) {
  const cat = useDatos("/firmas/firmables");
  const firmables = cat.datos?.firmables ?? [];
  const nivel = roleLevel(user?.role);

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Barrido nivel={nivel} />
      <Integridad firmables={firmables} />
    </div>
  );
}
