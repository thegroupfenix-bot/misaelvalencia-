// GOS-66 · El acta de recibo: cuánto llegó, quién lo recibió y dónde.
//
// LO QUE EL DUEÑO PIDIÓ
//
// > «Si es en bodega cliente, si es transporte transportadora, para reclamos e
// > informes. Recuerda que hay despachos que son 680 sacos y deben llegar 680,
// > si no llegan este faltante responde la transportadora.»
//
// POR QUÉ ESTA PANTALLA SE DISEÑA ALREDEDOR DEL LUGAR
//
// Porque el lugar es lo que decide quién paga. Revisado en transporte, responde
// la transportadora; en bodega del cliente, el cliente. Quien llena el
// formulario tiene que verlo AL ELEGIR y no enterarse después, así que el campo
// del lugar dice a quién le va a quedar la novedad.
//
// Y POR QUÉ MUESTRA LA DIFERENCIA MIENTRAS SE ESCRIBE
//
// Porque el número que decide el reclamo lo restaba una persona de cabeza. Verlo
// calculado al teclear el conteo es lo que convierte el acta en un cálculo en
// vez de una transcripción.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import Adjuntos from "./Adjuntos.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// ─── GOS-514 · EL CONJUNTO DE LUGARES SALE DEL SERVIDOR, NO DE ACÁ ──────────
//
// `GET /receptions/lugares` existía y ninguna pantalla la llamaba: medido, cero
// consumidores. Y servía TRES cosas que esta pantalla llevaba por su cuenta o
// no mostraba:
//
//   · los lugares, que acá estaban escritos a mano. Hoy coinciden con los
//     cuatro del servidor, pero el día que el servidor gane un quinto, esta
//     pantalla no lo ofrece. Es el defecto que el repositorio ya nombró en
//     Proveedores: «si la pantalla llevara su propia copia de la máquina de
//     estados, el día que cambie una en el servidor ofrecería un botón que el
//     servidor rechaza»;
//   · quién responde por un faltante, que también estaba duplicado acá;
//   · y la TOLERANCIA DE MERMA de cada lugar, que no se mostraba en ninguna
//     parte. En el puerto la DIAN admite hasta el 5 % del Decreto 1165 pero
//     exige báscula autorizada o calados más justificación técnica; en el
//     trayecto terrestre no hay porcentaje de ley y se pacta. Quien levanta el
//     acta tiene que ver eso AL ELEGIR el lugar, no enterarse después de que su
//     acta no sirve de soporte.
//
// Las ETIQUETAS sí se quedan acá: son texto para leer, no un conjunto de
// valores. Lo que no puede quedarse es CUÁLES existen.
// El nombre se conserva —no `RESPONSABLE_LOCAL`— porque
// `los-lugares-del-acta-no-se-desfasan` lo busca por ese nombre exacto para
// comprobar que los dos lados digan lo mismo. Renombrarlo rompió esa detectora,
// que es la que YA vigilaba este desfase antes de que yo tocara nada.
//
// Hoy es el RESPALDO: manda el `responsable` que sirve el servidor, y esto
// queda para el primer dibujo, antes de que la respuesta llegue.
const RESPONSABLE = { TRANSPORTE: "la transportadora",
                      BODEGA_CLIENTE: "el cliente" };

const ETIQUETA_LUGAR = {
  TRANSPORTE: "En transporte / al descargar del camión",
  BODEGA_CLIENTE: "En bodega del cliente",
  PUERTO: "En el puerto (patio o muelle)",
  BODEGA_PROPIA: "En bodega de GLV",
};

export function ActaDeRecibo() {
  const pendientes = useDatos("/receptions/sin-acta");
  const actas = useDatos("/receptions?limit=50");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { pendientes.recargar(); actas.recargar(); },
  });

  const sinActa = pendientes.datos?.despachos ?? [];

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Card>
        <strong>Actas de recibo</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
          El acta registra <strong>cuánto llegó</strong> y <strong>dónde se
          revisó</strong>. De la diferencia contra lo despachado sale la novedad,
          con el responsable que corresponde al lugar: revisado en transporte
          responde la transportadora; en bodega del cliente, el cliente.
        </p>
        <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          Una carga contada <strong>no tiene tolerancia de merma</strong>: 680
          sacos despachados son 680 entregados. La carga a granel sí, cuando hay
          un porcentaje pactado.
        </p>
        <Aviso />
      </Card>

      {/* LO PENDIENTE VA PRIMERO.
          Quien abre esta pantalla necesita saber qué entregas quedaron sin
          acta, no recorrer la lista de las que ya están: una entrega sin acta
          es una entrega que no se puede defender en un reclamo. */}
      <Card tone={sinActa.length ? "warn" : "surface"}>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Entregas sin acta</strong>
          {sinActa.length > 0 && <Chip tone="warn">{sinActa.length}</Chip>}
        </div>
        <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
          {/* GOS-111 · El fallo se dice antes de concluir que no hay nada. */}
          {pendientes.error
            ? <Fallo error={pendientes.error} que="las entregas sin acta"
                     onRecargar={pendientes.recargar} />
            : sinActa.length === 0
            ? <Empty icon="○" title="Todo con acta"
                     hint="Cada entrega registrada tiene su acta. Es lo que defiende a GLV en un reclamo." />
            : sinActa.map(d => <Pendiente key={d.id} d={d} obrando={obrando} correr={correr} />)}
        </div>
      </Card>

      <Card>
        <strong>Actas registradas</strong>
        <div style={{ display: "grid", gap: 6, marginTop: 12 }}>
          {actas.error
            ? <Fallo error={actas.error} que="las actas registradas"
                     onRecargar={actas.recargar} />
            : (actas.datos?.actas ?? []).length === 0
            ? <Empty icon="○" title="Sin actas todavía" />
            : actas.datos.actas.map(a => (
                <Registrada key={a.id} a={a} obrando={obrando} correr={correr} />
              ))}
        </div>
      </Card>
    </div>
  );
}

// ─── Un despacho pendiente de acta ──────────────────────────────────────────

function Pendiente({ d, obrando, correr }) {
  const [abierto, setAbierto] = useState(false);
  // GOS-514 · Los lugares, los responsables y la tolerancia de cada uno, del
  // servidor. Se pide solo al abrir el formulario: la lista de pendientes puede
  // traer decenas de despachos y no tiene sentido pedirlo por cada tarjeta.
  const srv = useDatos(abierto ? "/receptions/lugares" : null);
  const contada = d.cargo_measure === "UNIDADES";
  const unidad = d.cargo_unit_name || "unidades";

  const [f, setF] = useState({
    place: "", received_units: "", received_kg: "",
    receiver_name: "", receiver_document: "", observations: "", tolerance_pct: "",
    // GOS-509 · Con qué se pesó y por qué se justifica la merma.
    weighing_method: "", technical_justification: "",
  });
  // La tolerancia del lugar elegido. Sale del servidor, del mismo servicio
  // que la APLICA al comparar: una copia acá sería mostrar un número
  // distinto del que el sistema usa.
  const tolDelLugar = srv.datos?.tolerancias?.[f.place] || null;
  // Quién responde: MANDA el servidor; `RESPONSABLE` es solo el respaldo del
  // primer dibujo, antes de que llegue la respuesta.
  const quienResponde = srv.datos?.responsable?.[f.place] || RESPONSABLE[f.place];


  // La diferencia, calculada mientras se escribe. Es el punto de la pantalla:
  // el número que decide el reclamo deja de restarse de cabeza.
  const recibido = contada ? Number(f.received_units) : Number(f.received_kg);
  // ─── GOS-511 · `Number(null)` ES 0, y eso inventaba un sobrante ────────────
  //
  // Esto decía `Number(d.planned_units)`. Nada obliga a declarar la cantidad
  // del despacho, y cuando falta llega nula. `Number(null)` no es NaN: es CERO.
  //
  // Así que la pantalla restaba contra cero y mostraba «sobran 30000000 kg» en
  // un despacho de 30.000 toneladas sin cantidad declarada. Un sobrante que no
  // existe, en el número que decide el reclamo, justo encima del botón de
  // enviar el acta.
  //
  // `crudoDespachado` separa «no hay cantidad» de «la cantidad es cero», que es
  // la distinción que `Number()` borra.
  const crudoDespachado = contada ? d.planned_units : d.planned_kg;
  const despachado = (crudoDespachado === null || crudoDespachado === undefined
                      || crudoDespachado === "")
    ? null : Number(crudoDespachado);
  const sinBase = despachado === null || !Number.isFinite(despachado);
  const hayCifra = f[contada ? "received_units" : "received_kg"] !== "" &&
                   Number.isFinite(recibido);
  // Sin base no hay diferencia que mostrar. Mostrar una sería inventarla.
  const dif = (hayCifra && !sinBase)
    ? Number((despachado - recibido).toFixed(3)) : null;

  const listo = f.place && hayCifra;

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8,
                  padding: "10px 12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10,
                    flexWrap: "wrap", alignItems: "center" }}>
        <div>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                        flexWrap: "wrap" }}>
            <strong style={{ fontSize: 13.5 }}>{d.dispatch_code}</strong>
            {/* GOS-511 · Con la cantidad nula esto escribía «null kg». No se
                cae: se imprime y se firma. Ahora dice qué falta. */}
            {sinBase
              ? <span data-sin-cantidad-despachada>
                  {/* El ancla va en el envoltorio: `Chip` no reenvía
                      atributos, y puesta en él se pierde en silencio. */}
                  <Chip tone="warn">sin cantidad declarada</Chip>
                </span>
              : <Chip tone="info">
                  {contada ? `${despachado} ${unidad}` : `${despachado} kg`}
                </Chip>}
            {contada && <Chip tone="neutral">tolerancia cero</Chip>}
            <Chip tone={d.dias_sin_acta > 3 ? "danger"
                      : d.dias_sin_acta > 0 ? "warn" : "neutral"} mono>
              {d.dias_sin_acta} día{d.dias_sin_acta === 1 ? "" : "s"} sin acta
            </Chip>
          </div>
          <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
            {d.client_name || "sin cliente"} · {d.destination || "sin destino"}
          </div>
        </div>
        <Btn variant={abierto ? "default" : "primary"}
             onClick={() => setAbierto(v => !v)}>
          {abierto ? "Cancelar" : "Registrar acta"}
        </Btn>
      </div>

      {abierto && (
        <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
          <Field label="¿dónde se revisó?"
                 hint="Es lo que decide quién responde por un faltante.">
            <select value={f.place} style={inputEstilo} data-lugar
                    onChange={e => setF({ ...f, place: e.target.value })}>
              <option value="">— elija el lugar —</option>
              {/* El CONJUNTO sale del servidor; la etiqueta, de acá. Un lugar
                  que el servidor agregue aparece aunque nadie le escriba
                  etiqueta: sale con su código, que es feo pero existe. Antes no
                  aparecía del todo. */}
              {(srv.datos?.lugares || Object.keys(ETIQUETA_LUGAR)).map(k => (
                <option key={k} value={k}>{ETIQUETA_LUGAR[k] || k}</option>
              ))}
            </select>
          </Field>

          {/* A quién le va a quedar la novedad, dicho ANTES de guardar. */}
          {f.place && quienResponde && (
            <div style={{ fontSize: 12.5, padding: "8px 11px", borderRadius: 7,
                          background: "var(--warn-bg)",
                          border: "1px solid var(--warn-bd)" }}>
              Si falta carga, la novedad va a sugerir que responde{" "}
              <strong data-responsable>{quienResponde}</strong>.
            </div>
          )}

          {/* ─── GOS-514 · CONTRA QUÉ SE MIDE LA MERMA EN ESTE LUGAR ──────────
              La respuesta del dueño a la P70, puesta donde se decide: al elegir
              el lugar. Estar dentro del porcentaje no basta —en el puerto la
              DIAN exige además báscula autorizada o calados y justificación
              técnica—, y en el trayecto terrestre no hay porcentaje de ley.
              Enterarse de eso después de firmar es enterarse tarde. */}
          {f.place && tolDelLugar && (
            <div data-tolerancia-del-lugar
                 style={{ fontSize: 12.5, padding: "9px 11px", borderRadius: 7,
                          overflowWrap: "anywhere",
                          background: "var(--info-bg)",
                          border: "1px solid var(--info-bd)" }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                            alignItems: "center", marginBottom: 6 }}>
                <strong>{tolDelLugar.nombre}</strong>
                {tolDelLugar.pct != null
                  ? <Chip tone="info" mono>tolerancia {tolDelLugar.pct} %</Chip>
                  : tolDelLugar.pct_min != null
                    ? <>
                        {/* `Chip` no parte línea: a 320 px un chip largo
                            desbordaba la tarjeta. El chip es corto y el
                            rango va en texto que sí envuelve. */}
                        <Chip tone="warn">se pacta</Chip>
                        <span>uso normal {tolDelLugar.pct_min}–
                          {tolDelLugar.pct_max} %</span>
                      </>
                    : <Chip tone="warn">sin tolerancia fijada</Chip>}
              </div>
              <p style={{ margin: 0 }}>{tolDelLugar.fundamento}</p>
              {tolDelLugar.exige_soporte && (
                <p style={{ margin: "6px 0 0" }}>
                  <strong>Exige:</strong> {tolDelLugar.exige_soporte}
                </p>
              )}
              {tolDelLugar.nota && (
                <p style={{ margin: "6px 0 0", opacity: .85 }}>
                  {tolDelLugar.nota}
                </p>
              )}
              {!tolDelLugar.aplicable && tolDelLugar.por_que_no && (
                <p style={{ margin: "6px 0 0" }}>
                  <strong>No se aplica sola:</strong> {tolDelLugar.por_que_no}
                </p>
              )}
            </div>
          )}

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            {contada ? (
              <Field label={`${unidad} que llegaron`}
                     hint="Sin puntos ni comas de miles: «2500», no «2.500».">
                <input value={f.received_units} style={{ ...inputEstilo, width: 140 }}
                       inputMode="numeric"
                       onChange={e => setF({ ...f, received_units: e.target.value })} />
              </Field>
            ) : (
              <Field label="kilos que llegaron">
                <input value={f.received_kg} data-kg-recibido
                       style={{ ...inputEstilo, width: 140 }}
                       inputMode="decimal"
                       onChange={e => setF({ ...f, received_kg: e.target.value })} />
              </Field>
            )}

            {/* LA DIFERENCIA, CALCULADA AL ESCRIBIR */}
            {/* GOS-511 · Sin base de comparación no se calla: se dice. Un acta
                que no muestra diferencia porque NADIE REVISÓ se ve igual que
                una donde el peso cuadró, y es lo contrario. */}
            {sinBase && hayCifra && (
              <div style={{ paddingBottom: 4 }} data-sin-base-de-comparacion>
                <Chip tone="danger">sin comparar</Chip>
                <p style={{ margin: "5px 0 0", fontSize: 12, opacity: .8 }}>
                  Este despacho no tiene cantidad declarada, así que{" "}
                  <strong>lo recibido no se compara contra nada</strong>: el
                  sistema no puede decir si falta o sobra, y la tolerancia de
                  merma no se puede invocar —se mide contra el documento de
                  transporte—. Registre la cantidad del despacho o emita la
                  remisión para que esta acta sirva de soporte.
                </p>
              </div>
            )}

            {dif !== null && (
              <div style={{ paddingBottom: 4 }}>
                {dif === 0
                  ? <Chip tone="ok">llegó completo</Chip>
                  : dif > 0
                    ? <Chip tone="danger" mono>
                        faltan {dif} {contada ? unidad : "kg"}
                      </Chip>
                    : <Chip tone="warn" mono>
                        sobran {Math.abs(dif)} {contada ? unidad : "kg"}
                      </Chip>}
              </div>
            )}

            {!contada && (
              <Field label="tolerancia de merma %"
                     hint="Si hay un porcentaje pactado. En blanco, no se aplica ninguna.">
                <input value={f.tolerance_pct} style={{ ...inputEstilo, width: 110 }}
                       inputMode="decimal"
                       onChange={e => setF({ ...f, tolerance_pct: e.target.value })} />
              </Field>
            )}
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Field label="quién recibió" style={{ flex: 1, minWidth: 160 }}
                   hint="Sin nombre y documento, el acta no prueba que alguien recibió.">
              <input value={f.receiver_name} style={inputEstilo}
                     onChange={e => setF({ ...f, receiver_name: e.target.value })} />
            </Field>
            <Field label="documento">
              <input value={f.receiver_document} style={inputEstilo}
                     onChange={e => setF({ ...f, receiver_document: e.target.value })} />
            </Field>
          </div>

          {/* ─── GOS-509 · LA EVIDENCIA QUE PERMITE INVOCAR EL 5 % ──────────
              La respuesta del dueño sobre la merma no se agota en el
              porcentaje: «para que la merma no genere sanción aduanera, debe
              justificarse técnicamente y certificarse mediante el pesaje en
              básculas portuarias autorizadas o inspección de calados».

              Los campos son OPCIONALES: exigirlos bloquearía toda acta de
              bodega, y qué actas deben exigirlos es decisión del dueño. Pero
              se PIDEN acá, en el momento del recibo, porque quien está en el
              muelle es el único que sabe con qué se pesó. Preguntárselo a
              otro la semana siguiente produce una respuesta inventada.

              Solo se muestran en PUERTO. En una bodega serían dos campos que
              nadie llena y que enseñan a saltarse el formulario. */}
          {f.place === "PUERTO" && (
            <div style={{ display: "grid", gap: 8,
                          background: "var(--surface-alt)",
                          border: "1px solid var(--line-soft)",
                          borderRadius: 8, padding: "10px 12px" }}>
              <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                Estar dentro del <strong>5 %</strong> que admite el Decreto
                1165 de 2019 <strong>no basta</strong>: para invocarlo hace
                falta certificar cómo se pesó y justificar la merma.
              </span>
              <Field label="con qué se pesó">
                <select value={f.weighing_method} style={inputEstilo}
                        data-metodo-pesaje
                        onChange={e => setF({ ...f, weighing_method: e.target.value })}>
                  <option value="">Sin declarar</option>
                  <option value="BASCULA_PORTUARIA">Báscula portuaria autorizada</option>
                  <option value="DRAFT_SURVEY">Inspección de calados (draft survey)</option>
                  <option value="BASCULA_CAMIONERA">Báscula camionera</option>
                  <option value="OTRO">Otro</option>
                </select>
              </Field>
              <Field label="justificación técnica de la merma">
                <input value={f.technical_justification} style={inputEstilo}
                       data-justificacion
                       placeholder="Higroscopicidad, volatilidad, manipulación mecánica, condiciones atmosféricas…"
                       onChange={e => setF({ ...f, technical_justification: e.target.value })} />
              </Field>
            </div>
          )}

          <Field label="observaciones">
            <input value={f.observations} style={inputEstilo}
                   placeholder="Estado de la carga, sellos, novedades del viaje…"
                   onChange={e => setF({ ...f, observations: e.target.value })} />
          </Field>

          <div>
            {/* GOS-509b · Ancla estable para la prueba. El botón de ABRIR el
                formulario dice lo mismo que el de enviarlo --«Registrar
                acta»-- así que buscarlo por texto da el equivocado. Es un
                atributo: no cambia una coma del comportamiento. */}
            <Btn data-enviar-acta variant="primary" disabled={obrando || !listo}
                 onClick={() => correr(
                   () => apiFetch("/receptions", { method: "POST", body: {
                     dispatch_id: d.id, place: f.place,
                     received_units: contada ? f.received_units : undefined,
                     received_kg: contada ? undefined : (f.received_kg || undefined),
                     tolerance_pct: f.tolerance_pct || undefined,
                     receiver_name: f.receiver_name.trim() || undefined,
                     receiver_document: f.receiver_document.trim() || undefined,
                     observations: f.observations.trim() || undefined,
                     weighing_method: f.weighing_method || undefined,
                     technical_justification:
                       f.technical_justification.trim() || undefined,
                   } }),
                   "Acta registrada.")}>
              Registrar acta
            </Btn>
            {!listo && (
              <span style={{ marginLeft: 10, fontSize: 12, opacity: .7 }}>
                Falta el lugar y {contada ? "el conteo" : "el peso"}.
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Un acta ya registrada ──────────────────────────────────────────────────

function Registrada({ a, obrando, correr }) {
  const [fotos, setFotos] = useState(false);
  const contada = a.cargo_measure === "UNIDADES";
  const unidad = a.cargo_unit_name || "unidades";
  const dif = contada ? a.diferencia_unidades : a.diferencia_kg;

  // GOS-312 · CONTRA QUÉ SE COMPARÓ EL FALTANTE.
  //
  // Hasta acá la tarjeta decía «faltan 300 kg · despachado 5.000 kg» y la
  // palabra «despachado» era la que engañaba: cuando NO hay remisión, esos
  // 5.000 salen del PLAN. Nadie probó que se despacharan.
  //
  // Un faltante medido contra un plan no prueba que el transportador entregó
  // menos de lo que se le dio — prueba que llegó menos de lo que se pensaba
  // cargar, que es otra cosa y no se le puede cobrar a nadie. Es la diferencia
  // entre un reclamo que se sostiene y uno que se cae, y el servicio ya la
  // calculaba: `comparado_contra`, `fuente_de_la_cantidad` y, solo cuando se
  // comparó contra el plan, `aviso_comparacion`.
  //
  // SE MUESTRA SIEMPRE, no solo cuando hay aviso. Si se mostrara únicamente el
  // aviso, «sin aviso» significaría a la vez «se comparó bien» y «esta pantalla
  // no sabe mirar», y no habría forma de distinguirlos.
  const contraPlan = a.comparado_contra === "PLAN";
  const etiquetaOrigen = contraPlan
    ? "planeado (sin remisión)"
    : `despachado según remisión${a.remission_code ? ` ${a.remission_code}` : ""}`;

  return (
    <div style={{
      border: `1px solid ${a.hay_diferencia ? "var(--warn-bd)" : "var(--line)"}`,
      borderRadius: 8, padding: "10px 12px",
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10,
                    flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                        flexWrap: "wrap" }}>
            <strong style={{ fontSize: 13.5 }}>{a.reception_code}</strong>
            <Chip tone="info">{a.dispatch_code}</Chip>
            <Chip tone="neutral">{ETIQUETA_LUGAR[a.place] || a.place}</Chip>
            {a.hay_diferencia
              ? <Chip tone={a.falta ? "danger" : "warn"} mono>
                  {a.falta ? "faltan" : "sobran"} {Math.abs(dif)}{" "}
                  {contada ? unidad : "kg"}
                </Chip>
              : <Chip tone="ok">completo</Chip>}
            {a.corrected_at && <Chip tone="warn">corregida</Chip>}
            {/* La etiqueta del origen va JUNTO AL FALTANTE, no al pie: quien
                mira la tarjeta para decidir si reclama lee el chip, no el
                renglón gris de abajo. */}
            {a.comparado_contra && (
              <Chip tone={contraPlan ? "warn" : "neutral"} mono>
                vs {contraPlan ? "plan" : "remisión"}
              </Chip>
            )}
          </div>
          <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
            recibido el {String(a.received_at).slice(0, 16)}
            {" · "}{etiquetaOrigen}{" "}
            {/* GOS-511 · El mismo «null kg», en el acta YA LEVANTADA. Acá pesa
                más: esta es la que se consulta después para sostener un
                reclamo. */}
            {(() => {
              const q = contada ? a.planned_units : a.planned_kg;
              if (q === null || q === undefined || q === "") {
                return <strong data-acta-sin-cantidad>sin cantidad declarada</strong>;
              }
              return contada ? `${q} ${unidad}` : `${q} kg`;
            })()}
            {" · recibido "}
            {contada ? `${a.received_units} ${unidad}` : `${a.received_kg} kg`}
            {a.receiver_name ? ` · recibe ${a.receiver_name}` : " · SIN quien recibe"}
            {a.carrier_name ? ` · ${a.carrier_name}` : ""}
            {/* De dónde salió la cantidad, con el nombre que le da el servicio.
                No se traduce acá: si el servicio empieza a distinguir dos
                fuentes nuevas, esta pantalla las muestra sin cambiarse. */}
            {a.fuente_de_la_cantidad ? ` · fuente ${a.fuente_de_la_cantidad}` : ""}
          </div>

          {/* La frase completa del servicio cuando se comparó contra el plan.
              Va con la diferencia a la vista, que es el momento en que alguien
              decide si pone un reclamo. */}
          {a.aviso_comparacion && (
            <div style={{ marginTop: 6, fontSize: 11.5, lineHeight: 1.55,
                          color: "var(--warn-fg)" }}>
              {a.aviso_comparacion}
            </div>
          )}
          {a.issue_id && (
            <div style={{ marginTop: 4, fontSize: 11.5 }}>
              novedad <strong>#{a.issue_id}</strong> creada
            </div>
          )}
          {a.corrected_at && (
            <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
              corregida el {String(a.corrected_at).slice(0, 16)} ·{" "}
              antes {contada ? a.previous_units : a.previous_kg} ·{" "}
              {a.correction_reason}
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
          {/* GOS-181 · Las fotos del descargue. El acta prueba qué llegó; las
              fotos prueban en qué estado. Hasta hoy el endpoint existía y no
              había forma de llamarlo desde ninguna pantalla. */}
          <Btn onClick={() => setFotos(v => !v)}>
            {fotos ? "Cerrar fotos" : "Fotos"}
          </Btn>
        {!a.corrected_at && (
          // Una sola corrección. Una tercera cifra del mismo descargue no se
          // puede defender ante nadie, así que el botón desaparece después.
          <Correccion a={a} contada={contada} unidad={unidad}
                      obrando={obrando} correr={correr} />
        )}
        </div>
      </div>

      {fotos && (
        <div style={{ marginTop: 10 }}>
          <Adjuntos prefijo="receptions" documentId={a.id} />
        </div>
      )}
    </div>
  );
}

// EL FORMULARIO DE CORRECCIÓN, PROPIO Y NO PRESTADO
//
// Mi primera versión usó `AccionConMotivo` con su prop `extra`, esperando que
// `onConfirmar` devolviera el motivo Y el campo extra. No lo hace: `extra` solo
// se DIBUJA, y `onConfirmar` recibe un argumento. Doblar un componente para que
// haga algo que no hace es cómo se cuela un defecto que solo aparece al usarlo.
//
// Hacen falta dos datos a la vez —el conteo nuevo y el motivo— así que el
// formulario es propio y pequeño.
function Correccion({ a, contada, unidad, obrando, correr }) {
  const [abierto, setAbierto] = useState(false);
  const [cifra, setCifra] = useState("");
  const [motivo, setMotivo] = useState("");

  if (!abierto) {
    return (
      <Btn variant="danger" disabled={obrando} onClick={() => setAbierto(true)}>
        Corregir conteo
      </Btn>
    );
  }

  const listo = cifra !== "" && motivo.trim().length >= 10;

  return (
    <div style={{ display: "grid", gap: 9, minWidth: 300 }}>
      <Field label={`conteo correcto (${contada ? unidad : "kg"})`}>
        <input value={cifra} style={inputEstilo} autoFocus
               inputMode={contada ? "numeric" : "decimal"}
               onChange={e => setCifra(e.target.value)} />
      </Field>
      <Field label="¿por qué cambia el conteo?"
             hint="«Se recontó con el conductor presente y estaban los 680». Dos cifras distintas del mismo descargue sin explicación es lo que un transportador usaría para discutir el reclamo. Solo se puede corregir una vez.">
        <input value={motivo} style={inputEstilo}
               onChange={e => setMotivo(e.target.value)} />
      </Field>
      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="danger" disabled={obrando || !listo}
             onClick={() => correr(
               () => apiFetch(`/receptions/${a.id}/corregir`, {
                 method: "POST",
                 body: { reason: motivo.trim(),
                         received_units: contada ? cifra : undefined,
                         received_kg: contada ? undefined : cifra },
               }),
               "Conteo corregido.").then(r => { if (r) setAbierto(false); })}>
          Corregir
        </Btn>
        <Btn variant="ghost" disabled={obrando}
             onClick={() => { setAbierto(false); setCifra(""); setMotivo(""); }}>
          Cancelar
        </Btn>
      </div>
    </div>
  );
}
