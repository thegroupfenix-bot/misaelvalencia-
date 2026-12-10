// GOS-170 · La pantalla de ganadería. Cuatro endpoints sin camino.
//
// QUÉ CUBRE
//
//   POST /livestock/stocking   densidad de carga contra la capacidad del vehículo
//   POST /livestock/journey    plan de viaje con sus descansos
//   POST /livestock/readiness  alistamiento del vehículo, punto por punto
//   POST /livestock/fitness    aptitud del lote — el dictamen del veterinario
//
// LOS TRES PRIMEROS SON CÁLCULOS; EL CUARTO ES UN ACTO
//
// Densidad, viaje y alistamiento se preguntan antes de cargar y no guardan
// nada: son para decidir. La aptitud SÍ se guarda, porque es el dictamen de un
// veterinario sobre animales concretos, y de él depende que el lote salga.
//
// Por eso están en ese orden en la pantalla, y por eso el dictamen va último y
// aparte: lo que se consulta no se confunde con lo que se firma.
//
// DOS COSAS QUE LA PANTALLA DICE Y NO CALCULA
//
// 1 · LAS CIFRAS VIENEN DEL SERVIDOR, con su fuente. Las reglas de densidad y
//     de tiempos de viaje salen de normas, y el servicio devuelve `source` y
//     `verified` justamente para que se pueda saber si una cifra está
//     confirmada contra el texto oficial o no. La pantalla los MUESTRA: una
//     cifra sin verificar presentada como regla dura es peor que no tenerla.
//
// 2 · EL DICTAMEN PUEDE ESTAR BLOQUEADO POR LA CREDENCIAL. Desde GOS-18, un
//     veterinario con tarjeta profesional vencida no puede firmar el dictamen
//     —el dueño lo decidió así: un dictamen firmado con tarjeta vencida no vale
//     ante la autoridad sanitaria del destino, y eso se descubre en el puerto
//     de llegada—. La pantalla lo explica antes de que alguien lo intente.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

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

function Sel({ label, value, onChange, opciones, vacio, disabled, hint }) {
  return (
    <Field label={label} hint={hint}>
      <select style={inputEstilo} value={value} disabled={disabled}
              onChange={e => onChange(e.target.value)}>
        {vacio !== undefined && <option value="">{vacio}</option>}
        {opciones.map(o => typeof o === "string"
          ? <option key={o} value={o}>{o.replace(/_/g, " ")}</option>
          : <option key={o.v} value={o.v}>{o.t}</option>)}
      </select>
    </Field>
  );
}

// La procedencia de la cifra, que es lo que decide si se puede usar como regla.
function Fuente({ source, verified }) {
  if (!source && verified == null) return null;
  return (
    <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--muted)" }}>
      {verified
        ? <Chip tone="ok">verificada</Chip>
        : <Chip tone="warn">sin verificar contra el texto oficial</Chip>}
      {source ? <span style={{ marginLeft: 8 }}>{source}</span> : null}
    </div>
  );
}

// ─── 1 · Densidad de carga ──────────────────────────────────────────────────

function Densidad({ obrando, correr }) {
  const especies = useDatos("/livestock/species");
  const [f, setF] = useState({ headCount: "", usableAreaM2: "",
    speciesFamily: "", weightKg: "", climateFactor: "0" });
  const [r, setR] = useState(null);
  const set = (k) => (v) => { setF(x => ({ ...x, [k]: v })); setR(null); };

  // El campo se llama `species`, leído de la ruta. Sin alternativa: un
  // respaldo sobre un nombre inventado mostraría un desplegable vacío y nadie
  // sabría que no se consultó nada.
  const lista = especies.datos?.species ?? [];
  const puede = Number(f.headCount) > 0 && Number(f.usableAreaM2) > 0
    && f.speciesFamily && Number(f.weightKg) > 0;

  return (
    <Card>
      <div style={titulo}><strong>Densidad de carga</strong></div>
      <Fallo error={especies.error} que="las especies" onRecargar={especies.recargar} />
      <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
        Cuántos animales caben de verdad en el área útil. No guarda nada: es para
        decidir antes de cargar.
      </p>

      <div style={{ ...fila, marginTop: 12 }}>
        <Sel label="Especie" value={f.speciesFamily} onChange={set("speciesFamily")}
             disabled={obrando} vacio="Elija la especie…"
             /* `animal_species` trae `code`, `name` y `family`, leídos del
                esquema. El servicio pide la FAMILIA —las reglas de densidad y
                de tiempos son por familia, no por raza—, así que el valor es
                `family` y la etiqueta dice las dos cosas. */
             opciones={lista.map(sp => ({ v: sp.family,
               t: `${sp.name} (${sp.family})` }))} />
        <Txt label="Animales" tipo="number" value={f.headCount}
             onChange={set("headCount")} disabled={obrando} ph="40" />
        <Txt label="Área útil (m²)" tipo="number" value={f.usableAreaM2}
             onChange={set("usableAreaM2")} disabled={obrando} ph="28" />
        <Txt label="Peso promedio (kg)" tipo="number" value={f.weightKg}
             onChange={set("weightKg")} disabled={obrando} ph="420" />
        <Txt label="Factor de clima" tipo="number" value={f.climateFactor}
             onChange={set("climateFactor")} disabled={obrando}
             hint="Calor exige más espacio" />
        <Btn variant="primary" disabled={obrando || !puede}
             onClick={() => correr(async () => {
               const res = await apiFetch("/livestock/stocking", { method: "POST", body: {
                 headCount: Number(f.headCount),
                 usableAreaM2: Number(f.usableAreaM2),
                 speciesFamily: f.speciesFamily,
                 weightKg: Number(f.weightKg),
                 climateFactor: Number(f.climateFactor) || 0 } });
               setR(res);
               return res;
             }, "Densidad calculada.")}>
          Calcular
        </Btn>
      </div>

      {r?.ok && (
        <Card tone={r.compliant ? (r.comfortable ? "ok" : "warn") : "danger"}
              style={{ marginTop: 12 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Chip mono>{r.area_per_head} m² por animal</Chip>
            <Chip mono>mínimo {r.required_min}</Chip>
            <Chip mono>recomendado {r.recommended}</Chip>
            <Chip mono tone={r.compliant ? "ok" : "danger"}>
              capacidad máxima {r.capacity_max}
            </Chip>
            {r.capacity_recommended != null && (
              <Chip mono>cómoda {r.capacity_recommended}</Chip>
            )}
          </div>
          {!r.compliant && (
            <p style={{ margin: "10px 0 0" }}>
              <strong>Sobrecarga de {r.excess_head} animal(es).</strong> Cargar
              por encima de la capacidad es maltrato y causa de decomiso en el
              puesto de control.
            </p>
          )}
          {r.compliant && !r.comfortable && (
            <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>
              Cumple el mínimo y está por debajo del área recomendada: es
              legal y no es cómodo.
            </p>
          )}
          {r.warning && (
            <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>{r.warning}</p>
          )}
          <Fuente source={r.source} verified={r.verified} />
        </Card>
      )}
    </Card>
  );
}

// ─── 2 · Plan de viaje ──────────────────────────────────────────────────────

function Viaje({ obrando, correr }) {
  const [f, setF] = useState({ speciesFamily: "", totalHours: "", weaned: "si" });
  const [r, setR] = useState(null);
  const set = (k) => (v) => { setF(x => ({ ...x, [k]: v })); setR(null); };
  const especies = useDatos("/livestock/species");
  const lista = especies.datos?.species ?? [];
  const puede = f.speciesFamily && Number(f.totalHours) > 0;

  return (
    <Card>
      <div style={titulo}><strong>Plan de viaje</strong></div>
      <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
        Parte el trayecto en tramos con sus descansos. Un animal sin destetar
        tiene límites más estrictos.
      </p>

      <div style={{ ...fila, marginTop: 12 }}>
        <Sel label="Especie" value={f.speciesFamily} onChange={set("speciesFamily")}
             disabled={obrando} vacio="Elija la especie…"
             opciones={lista.map(sp => ({ v: sp.family,
               t: `${sp.name} (${sp.family})` }))} />
        <Txt label="Horas de recorrido" tipo="number" value={f.totalHours}
             onChange={set("totalHours")} disabled={obrando} ph="18" />
        <Sel label="¿Destetado?" value={f.weaned} onChange={set("weaned")}
             disabled={obrando}
             opciones={[{ v: "si", t: "Sí" }, { v: "no", t: "No — sin destetar" }]} />
        <Btn variant="primary" disabled={obrando || !puede}
             onClick={() => correr(async () => {
               const res = await apiFetch("/livestock/journey", { method: "POST", body: {
                 speciesFamily: f.speciesFamily,
                 totalHours: Number(f.totalHours),
                 weaned: f.weaned === "si" } });
               setR(res);
               return res;
             }, "Plan de viaje calculado.")}>
          Planear
        </Btn>
      </div>

      {r?.ok && (
        <Card tone={r.exceeds_total ? "danger" : "surface"} style={{ marginTop: 12 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Chip mono>{r.driving_hours} h de conducción</Chip>
            <Chip mono>{r.total_with_rest} h con descansos</Chip>
            <Chip mono>{r.rest_stops} parada(s)</Chip>
            <Chip mono>tramo máximo {r.max_leg_hours} h</Chip>
            <Chip mono tone={r.exceeds_total ? "danger" : "neutral"}>
              total permitido {r.max_total_hours} h
            </Chip>
          </div>
          {r.warning && (
            <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>{r.warning}</p>
          )}
          {Array.isArray(r.legs) && r.legs.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <Table head={["Tramo", "Tipo", "Horas", "Desde", "Hasta"]}>
                {r.legs.map((l, i) => (
                  <tr key={i}>
                    <td style={{ fontFamily: "var(--font-mono)" }}>{i + 1}</td>
                    <td>{l.kind === "DESCANSO"
                      ? <Chip tone="info">descanso</Chip>
                      : <Chip>conducción</Chip>}</td>
                    <td style={{ fontFamily: "var(--font-mono)" }}>{l.hours}</td>
                    <td style={{ fontFamily: "var(--font-mono)" }}>{l.from_hour}</td>
                    <td style={{ fontFamily: "var(--font-mono)" }}>{l.to_hour}</td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
          <Fuente source={r.source} verified={r.verified} />
        </Card>
      )}
    </Card>
  );
}

// ─── 3 · Alistamiento del vehículo ──────────────────────────────────────────

// ─── GOS-187 · EVALUAR NO ES REGISTRAR ──────────────────────────────────────
//
// Esta pantalla evaluaba el alistamiento y mostraba el veredicto, y ahí moría:
// la tabla `vehicle_readiness` existía con las columnas que PRUEBAN la
// inspección —certificado de lavado, producto, sellos, inspector— y nada en el
// sistema la escribía nunca.
//
// Una inspección que no queda escrita no se puede probar, y es justamente la
// que una autoridad pide cuando algo sale mal en carretera. Así que ahora hay
// dos pasos, y la pantalla los separa a propósito:
//
//   EVALUAR    mira antes de comprometerse, sin dejar rastro. Sirve para
//              corregir el camión y volver a mirar.
//   REGISTRAR  deja constancia, con consecutivo, inspector y sellos.
//
// El veredicto que se guarda lo calcula el servidor con los trece puntos: el
// formulario NO lo manda. Dejar que quien registra escriba «APTO» convertiría
// la inspección en una declaración, que es lo que un alistamiento existe para
// no ser.
function Alistamiento({ obrando, correr }) {
  const camiones = useDatos("/livestock/vehicles");
  const [vehiculo, setVehiculo] = useState("");
  const [inspector, setInspector] = useState("");
  const [certLavado, setCertLavado] = useState("");
  const [sellos, setSellos] = useState("");
  const [guardado, setGuardado] = useState(null);
  // El catálogo de puntos viene del SERVIDOR, no de una lista en la pantalla:
  // son los puntos que el servicio evalúa, y una copia acá se desfasaría del
  // día en que alguien agregue uno.
  const [marcas, setMarcas] = useState({});
  const [r, setR] = useState(null);

  // NO hay ruta que liste los puntos de alistamiento, y no la invento: mi
  // primera versión declaraba `useDatos("/livestock/readiness-items")` con la
  // carga desactivada, o sea una ruta inexistente que nadie llamaba. Eso es
  // dejar basura que el próximo lee como si existiera.
  //
  // El primer cálculo los trae: se
  // manda la lista vacía y el servicio devuelve los trece con su etiqueta y su
  // severidad, SIN_EVALUAR. Eso es usar el servidor como catálogo en vez de
  // copiarlo, y queda dicho porque parece un rodeo y no lo es.
  const puntos = r?.items ?? [];

  const marcar = (code, result) => {
    setMarcas(m => ({ ...m, [code]: result }));
  };

  const enviar = (cuerpo, mensaje) => correr(async () => {
    const res = await apiFetch("/livestock/readiness",
                               { method: "POST", body: { items: cuerpo } });
    setR(res);
    return res;
  }, mensaje);

  const marcados = () => Object.entries(marcas)
    .filter(([, v]) => v && v !== "SIN_EVALUAR")
    .map(([code, result]) => ({ code, result }));

  const registrar = () => correr(async () => {
    const res = await apiFetch("/livestock/readiness-records", { method: "POST",
      body: {
        vehicle_id: vehiculo ? Number(vehiculo) : null,
        items: marcados(),
        inspector_name: inspector.trim(),
        wash_cert_no: certLavado.trim() || undefined,
        // Los sellos se escriben separados por coma y el servidor los guarda
        // como texto. Se mandan como lista para que él decida el formato: una
        // cadena armada acá fijaría el separador en la pantalla.
        seal_numbers: sellos.split(",").map(x => x.trim()).filter(Boolean),
      } });
    setGuardado(res);
    return res;
  }, "Alistamiento registrado.");

  return (
    <Card>
      <div style={titulo}>
        <strong>Alistamiento del vehículo</strong>
        {r?.verdict && (
          <Chip tone={r.verdict === "APTO" ? "ok"
            : r.verdict === "NO_APTO" ? "danger" : "warn"}>
            {r.verdict.replace(/_/g, " ")}
          </Chip>
        )}
      </div>
      <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
        Los puntos <strong>bloqueantes</strong> impiden cargar. Los demás se
        anotan y no detienen el despacho.
      </p>

      {puntos.length === 0 ? (
        <div style={{ ...fila, marginTop: 12 }}>
          <Btn variant="primary" disabled={obrando}
               onClick={() => enviar([], "Lista de alistamiento cargada.")}>
            Abrir la lista de puntos
          </Btn>
        </div>
      ) : (
        <>
          <div style={{ marginTop: 12 }}>
            <Table head={["Punto", "Severidad", "Resultado"]}>
              {puntos.map(p => (
                <tr key={p.code}>
                  <td>{p.label}
                    <div style={{ fontSize: 11.5, color: "var(--muted)",
                                  fontFamily: "var(--font-mono)" }}>{p.code}</div>
                  </td>
                  <td><Chip tone={p.severity === "BLOQUEANTE" ? "danger"
                    : p.severity === "MAYOR" ? "warn" : "neutral"}>
                    {p.severity}
                  </Chip></td>
                  <td>
                    <select style={inputEstilo} disabled={obrando}
                            value={marcas[p.code] ?? p.result ?? "SIN_EVALUAR"}
                            onChange={e => marcar(p.code, e.target.value)}>
                      {/* ─── GOS-170 · LOS VALORES SON LOS DEL SERVICIO ────
                          Mi primera versión ofrecía «CUMPLE», que yo inventé.
                          El servicio cuenta como INCUMPLIDO todo lo que no sea
                          `OK` ni `NO_APLICA`, así que un vehículo con los trece
                          puntos marcados «CUMPLE» volvía NO APTO: la pantalla
                          parecía funcionar y no se podía declarar apto nada.
                          Es peor que un nombre de campo equivocado, porque no
                          deja una columna en blanco: deja un veredicto falso.
                          `NO_APLICA` existe porque no todo punto aplica a todo
                          vehículo —los precintos solo cuando se exijan— y sin
                          él habría que marcar «no cumple» algo que no estorba. */}
                      <option value="SIN_EVALUAR">Sin evaluar</option>
                      <option value="OK">Cumple</option>
                      <option value="NO_CUMPLE">No cumple</option>
                      <option value="NO_APLICA">No aplica</option>
                    </select>
                  </td>
                </tr>
              ))}
            </Table>
          </div>

          <div style={{ ...fila, marginTop: 12 }}>
            <Btn variant="primary" disabled={obrando}
                 onClick={() => enviar(
                   Object.entries(marcas)
                     .filter(([, v]) => v && v !== "SIN_EVALUAR")
                     .map(([code, result]) => ({ code, result })),
                   "Alistamiento evaluado.")}>
              Evaluar
            </Btn>
          </div>

          {/* ─── REGISTRAR, que es lo que deja constancia ─────────────── */}
          <Card tone="info" style={{ marginTop: 12 }}>
            <strong style={{ fontSize: 13 }}>Dejar constancia de la inspección</strong>
            <p style={{ margin: "4px 0 10px", fontSize: 12, opacity: .85 }}>
              Evaluar no registra nada. Esto guarda la inspección con su
              consecutivo: es lo que se muestra si una autoridad pregunta.
            </p>
            <div style={{ display: "grid", gap: 10,
                          gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
              <Field label="Camión"
                hint={camiones.datos?.vehicles?.length
                  ? "Del registro de vehículos."
                  : "No hay vehículos registrados todavía."}>
                <select style={inputEstilo} value={vehiculo} disabled={obrando}
                  onChange={e => setVehiculo(e.target.value)}>
                  <option value="">— ninguno —</option>
                  {(camiones.datos?.vehicles ?? []).map(v => (
                    <option key={v.id} value={v.id}>
                      {v.plate}{v.usable_area_m2 ? ` · ${v.usable_area_m2} m²` : ""}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Inspector"
                hint="Lo que hace valer una inspección es que alguien responda por ella.">
                <input style={inputEstilo} value={inspector} disabled={obrando}
                  onChange={e => setInspector(e.target.value)} />
              </Field>
              <Field label="Certificado de lavado"
                hint="El documento que prueba que el camión venía limpio.">
                <input style={inputEstilo} value={certLavado} disabled={obrando}
                  onChange={e => setCertLavado(e.target.value)} />
              </Field>
              <Field label="Sellos" hint="Separados por coma.">
                <input style={inputEstilo} value={sellos} disabled={obrando}
                  onChange={e => setSellos(e.target.value)} />
              </Field>
            </div>
            <div style={{ marginTop: 10 }}>
              <Btn variant="primary" onClick={registrar}
                disabled={obrando || !inspector.trim() || marcados().length === 0}>
                Registrar la inspección
              </Btn>
            </div>
            {!inspector.trim() && (
              <p style={{ margin: "6px 0 0", fontSize: 11.5, opacity: .75 }}>
                Falta el inspector. El servidor lo exige: una inspección sin
                inspector no es una inspección.
              </p>
            )}

            {guardado?.check_code && (
              <Card tone={guardado.can_load ? "ok" : "danger"} compact
                style={{ marginTop: 10 }}>
                <strong>Quedó registrada como {guardado.check_code}</strong>, con
                veredicto <strong>{String(guardado.verdict).replace(/_/g, " ")}</strong>.
                {" "}El veredicto lo calculó el servidor con los trece puntos, no
                este formulario.
              </Card>
            )}
          </Card>

          {r && (
            <Card tone={r.can_load ? "ok" : r.blocking_failures ? "danger" : "warn"}
                  style={{ marginTop: 12 }}>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <Chip mono>{r.evaluated} de {r.total} evaluados</Chip>
                {r.blocking_failures > 0 && (
                  <Chip tone="danger">{r.blocking_failures} bloqueante(s) incumplido(s)</Chip>
                )}
                <Chip tone={r.can_load ? "ok" : "danger"}>
                  {r.can_load ? "se puede cargar" : "no se puede cargar"}
                </Chip>
              </div>
              {Array.isArray(r.blocking_detail) && r.blocking_detail.length > 0 && (
                <ul style={{ margin: "10px 0 0", paddingLeft: 18, fontSize: 12.5 }}>
                  {r.blocking_detail.map(d => <li key={d}>{d}</li>)}
                </ul>
              )}
              {/* Un punto BLOQUEANTE sin evaluar ya cuenta como incumplido:
                  el servicio es más estricto de lo que yo había supuesto, y
                  tiene razón. No se puede cargar «a falta de revisar el piso».
                  Por eso con la lista en blanco el veredicto es NO APTO y no
                  INCOMPLETO. */}
              {!r.can_load && r.evaluated < r.total && (
                <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>
                  Faltan {r.total - r.evaluated} punto(s) por evaluar. Un punto
                  bloqueante sin evaluar cuenta como incumplido: no se carga «a
                  falta de revisar».
                </p>
              )}
            </Card>
          )}
        </>
      )}
    </Card>
  );
}

// ─── 4 · El dictamen de aptitud ─────────────────────────────────────────────

function Aptitud({ obrando, correr }) {
  const lotes = useDatos("/livestock/lots");
  const [lote, setLote] = useState("");
  const [cab, setCab] = useState({ inspection_kind: "PREEMBARQUE",
    license_number: "", location: "" });
  // ─── GOS-170 · EL CONTRATO REAL, LEÍDO DEL SERVICIO ──────────────────────
  //
  // Mi primera versión mandaba `{ tag, fit: true/false, reason }`. El servicio
  // espera `{ tag_number, decision, reason_code }`, y la decisión tiene TRES
  // valores, no dos: APTO, APTO_CONDICIONADO y NO_APTO.
  //
  // Con mis nombres el dictamen se guardaba contando CERO animales no aptos
  // —`decision` llegaba vacío, así que nada entraba en el filtro de NO_APTO—.
  // O sea: el animal con cojera quedaba dictaminado como si no tuviera nada, y
  // la pantalla lo mostraba todo en verde. Lo atrapó la detectora de campos.
  //
  // `APTO_CONDICIONADO` existe y no lo había puesto: es el animal que viaja con
  // una condición —separado, con más espacio, con revisión al llegar— y
  // borrarlo del formulario obligaba a declararlo apto o rechazarlo, que son
  // las dos respuestas equivocadas.
  const [filas, setFilas] = useState([
    { tag_number: "", decision: "APTO", reason_code: "", note: "" }]);
  const [r, setR] = useState(null);

  const lista = lotes.datos?.lots ?? [];
  // Las causas salen del SERVIDOR: es una lista validada, y copiarla acá sería
  // la copia que se desfasa el día que se agregue una causa. La ruta se
  // construyó para esto en GOS-170.
  const causas = useDatos("/livestock/unfit-reasons");
  const conTag = filas.filter(x => x.tag_number.trim());
  const sinCausa = conTag.filter(x => x.decision === "NO_APTO" && !x.reason_code);
  const puede = lote && conTag.length > 0 && sinCausa.length === 0;

  return (
    <Card>
      <div style={titulo}>
        <strong>Dictamen de aptitud para el transporte</strong>
        {/* Los veredictos del servicio son LOTE_APTO, APTO_PARCIAL y
            LOTE_RECHAZADO. Yo había escrito «APTO», que no existe: el tono
            habría salido en rojo para un lote apto. */}
        {r?.verdict && (
          <Chip tone={r.verdict === "LOTE_APTO" ? "ok"
            : r.verdict === "APTO_PARCIAL" ? "warn" : "danger"}>
            {r.verdict.replace(/_/g, " ")}
          </Chip>
        )}
      </div>
      <Fallo error={lotes.error} que="los lotes" onRecargar={lotes.recargar} />

      {/* LA CREDENCIAL. Es lo primero que se dice, antes del formulario: quien
          la tenga vencida no va a poder firmar, y enterarse después de llenar
          treinta animales es peor que saberlo antes. */}
      <Card tone="warn" compact style={{ marginTop: 10 }}>
        Este dictamen lo firma un veterinario con <strong>tarjeta profesional
        vigente</strong>. Con la credencial vencida el sistema no lo registra: un
        dictamen firmado con tarjeta vencida no vale ante la autoridad sanitaria
        del país de destino, y eso se descubre en el puerto de llegada.
      </Card>

      <div style={{ ...fila, marginTop: 12 }}>
        <Field label="Lote">
          <select style={inputEstilo} value={lote} disabled={obrando}
                  onChange={e => { setLote(e.target.value); setR(null); }}>
            <option value="">{lista.length ? "Elija el lote…" : "Sin lotes"}</option>
            {lista.map(l => (
              <option key={l.id} value={l.id}>
                {/* `lot_code` y `head_count`, leídos del esquema de
                    `animal_lots`. */}
                {l.lot_code} — {l.head_count ?? 0} animales
                {l.species_code ? ` · ${l.species_code}` : ""}
              </option>
            ))}
          </select>
        </Field>
        <Sel label="Tipo de inspección" value={cab.inspection_kind}
             disabled={obrando}
             onChange={v => setCab(x => ({ ...x, inspection_kind: v }))}
             opciones={["PREEMBARQUE", "ORIGEN", "TRANSITO", "DESTINO"]} />
        <Txt label="Tarjeta profesional" value={cab.license_number}
             disabled={obrando}
             onChange={v => setCab(x => ({ ...x, license_number: v }))} />
        <Txt label="Lugar" value={cab.location} disabled={obrando}
             onChange={v => setCab(x => ({ ...x, location: v }))} />
      </div>

      {filas.map((x, i) => (
        <div key={i} style={{ ...fila, marginTop: 8 }}>
          <Txt label={i === 0 ? "Identificación del animal" : ""} value={x.tag_number}
               disabled={obrando} ph="CO-0001234"
               onChange={v => setFilas(xs => xs.map((y, j) => j === i ? { ...y, tag_number: v } : y))} />
          <Sel label={i === 0 ? "Dictamen" : ""} value={x.decision} disabled={obrando}
               onChange={v => setFilas(xs => xs.map((y, j) => j === i
                 ? { ...y, decision: v, reason_code: v === "NO_APTO" ? y.reason_code : "" }
                 : y))}
               opciones={[{ v: "APTO", t: "Apto" },
                          { v: "APTO_CONDICIONADO", t: "Apto con condición" },
                          { v: "NO_APTO", t: "NO apto" }]} />
          <Sel label={i === 0 ? "Causa de no aptitud" : ""} value={x.reason_code}
               disabled={obrando || x.decision !== "NO_APTO"}
               vacio={x.decision === "NO_APTO" ? "Elija la causa…" : "—"}
               opciones={(causas.datos?.reasons ?? []).map(c => ({
                 v: c, t: c.replace(/_/g, " ").toLowerCase() }))}
               onChange={v => setFilas(xs => xs.map((y, j) => j === i ? { ...y, reason_code: v } : y))} />
          <Txt label={i === 0 ? "Nota" : ""} value={x.note} disabled={obrando}
               onChange={v => setFilas(xs => xs.map((y, j) => j === i ? { ...y, note: v } : y))} />
          {filas.length > 1 && (
            <Btn disabled={obrando}
                 onClick={() => setFilas(xs => xs.filter((_, j) => j !== i))}>Quitar</Btn>
          )}
        </div>
      ))}

      <div style={{ ...fila, marginTop: 10 }}>
        <Btn disabled={obrando}
             onClick={() => setFilas(xs => [...xs,
               { tag_number: "", decision: "APTO", reason_code: "", note: "" }])}>
          Agregar animal
        </Btn>
        <Btn variant="primary" disabled={obrando || !puede}
             onClick={() => correr(async () => {
               const res = await apiFetch("/livestock/fitness", { method: "POST", body: {
                 lotId: Number(lote),
                 inspection_kind: cab.inspection_kind,
                 license_number: cab.license_number.trim() || null,
                 location: cab.location.trim() || null,
                 assessments: conTag.map(x => ({
                   tag_number: x.tag_number.trim(),
                   decision: x.decision,
                   reason_code: x.decision === "NO_APTO" ? x.reason_code : null,
                   note: x.note.trim() || null })) } });
               setR(res);
               lotes.recargar();
               return res;
             }, "Dictamen registrado.")}>
          Firmar el dictamen
        </Btn>
      </div>

      {!puede && (
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
          {sinCausa.length > 0
            ? `Falta la causa de ${sinCausa.length} animal(es) marcados NO aptos: ` +
              `el servidor valida la causa contra su lista, y un dictamen sin ` +
              `causa no explica por qué se separó al animal.`
            : "Hace falta el lote y al menos un animal identificado: un dictamen " +
              "sin animales no dictamina nada."}
        </p>
      )}

      {r?.ok && (
        <Card tone={r.verdict === "LOTE_APTO" ? "ok"
          : r.verdict === "APTO_PARCIAL" ? "warn" : "danger"}
              style={{ marginTop: 12 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Chip mono>{r.inspected} inspeccionado(s)</Chip>
            <Chip mono tone={r.unfit ? "danger" : "ok"}>{r.unfit} no apto(s)</Chip>
            {r.inspection_id != null && <Chip mono>acta {r.inspection_id}</Chip>}
          </div>
          {r.unfit > 0 && (
            <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>
              Los animales no aptos <strong>no se embarcan</strong>. El dictamen
              queda registrado con su causa, que es lo que se le muestra a la
              autoridad si pregunta por qué se separaron.
            </p>
          )}
        </Card>
      )}
      {r && r.ok === false && (
        <Card tone="danger" style={{ marginTop: 12 }}>
          <strong>{r.error}</strong>
          {r.detail ? <p style={{ margin: "6px 0 0", fontSize: 12.5 }}>{r.detail}</p> : null}
        </Card>
      )}
    </Card>
  );
}

// ─── La pantalla ────────────────────────────────────────────────────────────

const PESTANAS = [
  { k: "densidad", t: "Densidad", C: Densidad },
  { k: "viaje", t: "Plan de viaje", C: Viaje },
  { k: "alistamiento", t: "Alistamiento", C: Alistamiento },
  { k: "aptitud", t: "Dictamen", C: Aptitud },
];

export function Ganaderia() {
  const [cual, setCual] = useState("densidad");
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
      <Actual obrando={obrando} correr={correr} />
    </>
  );
}

export default Ganaderia;
