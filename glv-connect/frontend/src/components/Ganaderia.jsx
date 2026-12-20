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
import { ConfirmacionEnLinea } from "./ConfirmacionEnLinea.jsx";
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
  // La credencial se pregunta al servidor, no se deduce acá. `disciplina`
  // acota la pregunta: habilitar para firmar un dictamen veterinario no es lo
  // mismo que habilitar para cualquier cosa.
  const firma = useDatos("/credentials/puedo-firmar?disciplina=VETERINARIA");
  // Mientras la respuesta no llega, `puede` NO se bloquea por la credencial: un
  // formulario deshabilitado mientras carga se lee como roto. Lo que no se hace
  // es habilitarlo cuando el servidor ya dijo que no.
  const credencialBloquea = firma.datos ? firma.datos.puede === false : false;
  const puede = lote && conTag.length > 0 && sinCausa.length === 0
             && !credencialBloquea;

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

      {/* GOS-325 · LA CREDENCIAL DE QUIEN ESTÁ MIRANDO, no una advertencia
          general.
          
          Antes acá había un aviso fijo que le decía lo mismo a todo el mundo: al
          que tiene la tarjeta vigente lo asustaba sin motivo, y al que la tiene
          vencida no le decía que era SU caso. El servidor contesta esa pregunta
          —`/credentials/puedo-firmar`— con cuatro motivos distintos y una frase
          propia para cada uno, y ninguna pantalla la consultaba.
          
          El motivo que se muestra es EL DEL SERVIDOR, sin reescribir: registrar
          la credencial, ponerle el número, pedir que la verifiquen o renovarla
          son cuatro acciones distintas, y una frase propia acá las volvería una
          sola. La regla tampoco se recalcula: la pantalla PREGUNTA, no decide. */}
      {firma.datos && !firma.datos.puede ? (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <strong style={{ fontSize: 13.5 }}>Usted no puede firmar este dictamen</strong>
          <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
            {firma.datos.detalle}
          </p>
          <p style={{ margin: "6px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
            Un dictamen firmado con tarjeta vencida <strong>no vale</strong> ante
            la autoridad sanitaria del país de destino, y eso se descubre en el
            puerto de llegada. Arregle la credencial en su perfil y vuelva.
          </p>
        </Card>
      ) : (
        <Card tone={firma.datos?.puede ? "ok" : "warn"} compact
              style={{ marginTop: 10 }}>
          {firma.datos?.puede ? (
            <>Firma con <strong>{firma.datos.credencial?.kind_label || "su credencial"}</strong>
            {firma.datos.credencial?.number ? ` N° ${firma.datos.credencial.number}` : ""}
            {firma.datos.credencial?.valid_until
              ? `, vigente hasta el ${firma.datos.credencial.valid_until}` : ""}.</>
          ) : (
            <>Este dictamen lo firma un veterinario con <strong>tarjeta
            profesional vigente</strong>. Con la credencial vencida el sistema no
            lo registra.</>
          )}
        </Card>
      )}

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

// ─── 5 · La bitácora de bienestar del viaje ─────────────────────────────────
//
// GOS-199 · `POST /livestock/lots/:id/welfare-log` se construyó en GOS-187 y
// NINGUNA pantalla lo llamaba: la bitácora de bienestar —el documento que una
// autoridad sanitaria pide para saber si los animales comieron, bebieron y
// cuántos se cayeron en el camino— no se podía llenar desde el sistema.
//
// El contador de endpoints sin pantalla lo dejaba pasar porque buscaba el trozo
// estático de la ruta, `/livestock/lots`, que la pantalla ya contenía por otra
// cosa. Lo mismo que ya había pasado con los adjuntos en GOS-180.
//
// LO QUE LA PANTALLA DICE Y NO CALCULA: una parada de descanso sin agua no se
// rechaza —puede ser una parada técnica de cinco minutos— pero el servidor lo
// avisa y acá se ve, porque es lo primero que mira una autoridad.

// LA LISTA DE TIPOS NO SE ESCRIBE ACÁ, y es la corrección de este ciclo: la
// tenía escrita a mano y el servidor no validaba ninguno, así que un «DESCANZO»
// se guardaba y esa parada quedaba sin clasificar en la bitácora. Ahora la
// sirve el servidor —`GET /livestock/stop-kinds`— y la valida, igual que las
// causas de no aptitud del dictamen.

function Bitacora({ obrando, correr }) {
  const lotes = useDatos("/livestock/lots");
  const [lote, setLote] = useState("");
  const log = useDatos(lote ? `/livestock/lots/${lote}/welfare-log` : null);
  const tipos = useDatos("/livestock/stop-kinds");
  // El tipo arranca VACÍO y lo elige la persona de la lista del servidor: dejar
  // uno preseleccionado acá sería volver a tener un valor del servidor escrito
  // en la pantalla, en una sola línea en vez de en un arreglo.
  const [f, setF] = useState({ recorded_at: "", stop_kind: "",
    location: "", water_given: true, feed_given: false,
    animals_down: "", mortality: "", temperature_c: "", humidity_pct: "",
    notes: "" });

  const lista = lotes.datos?.lots ?? [];

  async function registrar() {
    await correr(() => apiFetch(`/livestock/lots/${lote}/welfare-log`, {
      method: "POST",
      body: {
        recorded_at: f.recorded_at.trim() || undefined,
        stop_kind: f.stop_kind,
        location: f.location.trim() || undefined,
        water_given: f.water_given, feed_given: f.feed_given,
        // Se mandan COMO LOS ESCRIBIÓ la persona, sin `Number`: son cabezas de
        // ganado y el servidor rechaza «1.200» por ambiguo. Convertirlo acá
        // mandaría 1,2 y el rechazo no llegaría nunca.
        animals_down: f.animals_down === "" ? 0 : f.animals_down,
        mortality: f.mortality === "" ? 0 : f.mortality,
        temperature_c: f.temperature_c === "" ? undefined : Number(f.temperature_c),
        humidity_pct: f.humidity_pct === "" ? undefined : Number(f.humidity_pct),
        notes: f.notes.trim() || undefined,
      },
    }), "Parada registrada en la bitácora.");
    setF(x => ({ ...x, location: "", animals_down: "", mortality: "",
                 temperature_c: "", humidity_pct: "", notes: "",
                 recorded_at: "" }));
    log.recargar();
  }

  if (lotes.error) {
    return <Fallo error={lotes.error} que="los lotes" onRecargar={lotes.recargar} />;
  }

  const d = log.datos;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Card>
        <div style={titulo}>
          <strong>Bitácora de bienestar del viaje</strong>
          {d && <Chip tone={d.mortalidad > 0 ? "danger" : "neutral"}>
            {d.paradas_totales} parada(s) · {d.con_agua} con agua
          </Chip>}
        </div>
        <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          Es el documento con el que se responde qué pasó con los animales entre
          el cargue y el destino. Una parada que no se anota no existió.
        </p>

        <div style={fila}>
          <Sel label="Lote" value={lote} onChange={setLote} disabled={obrando}
            vacio="Elija un lote" opciones={lista.map(l => ({
              v: String(l.id),
              t: `${l.lot_code ?? l.id}${l.head_count ? ` · ${l.head_count} cabezas` : ""}` }))} />
        </div>
      </Card>

      {!lote ? (
        <Empty title="Elija un lote para ver y registrar sus paradas" />
      ) : log.error ? (
        <Fallo error={log.error} que="la bitácora" onRecargar={log.recargar} />
      ) : (
        <>
          <Card>
            <strong>Registrar una parada</strong>
            <div style={{ ...fila, marginTop: 10 }}>
              <Sel label="Tipo" value={f.stop_kind} disabled={obrando}
                onChange={v => setF(x => ({ ...x, stop_kind: v }))}
                hint="La sirve el servidor; OTRO existe para que ninguna parada real quede sin anotar, con el detalle en observaciones."
                vacio="Elija el tipo"
                opciones={tipos.datos?.kinds ?? []} />
              <Txt label="Sitio" value={f.location} disabled={obrando}
                ph="Km 50 vía Ciénaga"
                onChange={v => setF(x => ({ ...x, location: v }))} />
              <Txt label="Hora de la parada" value={f.recorded_at} disabled={obrando}
                ph="2026-12-07 14:30:00"
                hint="Vacío: hoy a las 00:00. La hora de la parada manda, no la del registro."
                onChange={v => setF(x => ({ ...x, recorded_at: v }))} />
            </div>
            <div style={{ ...fila, marginTop: 10 }}>
              <Sel label="Dio agua" value={f.water_given ? "1" : "0"}
                disabled={obrando}
                hint="Sin agua en un descanso es lo primero que mira una autoridad."
                onChange={v => setF(x => ({ ...x, water_given: v === "1" }))}
                opciones={[{ v: "1", t: "Sí" }, { v: "0", t: "No" }]} />
              <Sel label="Dio alimento" value={f.feed_given ? "1" : "0"}
                disabled={obrando}
                onChange={v => setF(x => ({ ...x, feed_given: v === "1" }))}
                opciones={[{ v: "1", t: "Sí" }, { v: "0", t: "No" }]} />
              <Txt label="Animales caídos" value={f.animals_down} disabled={obrando}
                ph="0" hint="Cabezas, sin separador de miles: 1200."
                onChange={v => setF(x => ({ ...x, animals_down: v }))} />
              <Txt label="Muertos" value={f.mortality} disabled={obrando}
                ph="0" hint="Entra en la tasa de mortalidad del lote."
                onChange={v => setF(x => ({ ...x, mortality: v }))} />
            </div>
            <div style={{ ...fila, marginTop: 10 }}>
              <Txt label="Temperatura (°C)" value={f.temperature_c}
                disabled={obrando} ph="32"
                onChange={v => setF(x => ({ ...x, temperature_c: v }))} />
              <Txt label="Humedad (%)" value={f.humidity_pct} disabled={obrando}
                ph="70" onChange={v => setF(x => ({ ...x, humidity_pct: v }))} />
              <Txt label="Observaciones" value={f.notes} disabled={obrando}
                onChange={v => setF(x => ({ ...x, notes: v }))} />
            </div>
            <div style={{ marginTop: 10 }}>
              <Btn variant="primary" onClick={registrar}
                disabled={obrando || !lote || !f.stop_kind}>
                {obrando ? "Registrando…" : "Registrar parada"}
              </Btn>
            </div>
          </Card>

          <Card tone={d?.mortalidad > 0 ? "danger" : "surface"}>
            <strong>Paradas registradas</strong>
            {d && (
              <p style={{ margin: "6px 0 10px", fontSize: 12.5,
                          color: "var(--muted)" }}>
                {d.paradas_totales} parada(s) · {d.con_agua} con agua ·{" "}
                {d.caidos} caído(s) · <strong>{d.mortalidad} muerto(s)</strong>.
                El resumen sale de las filas que se ven abajo, no de un contador
                aparte.
              </p>
            )}
            {!d || d.paradas.length === 0 ? (
              <Empty title="Este lote no tiene paradas registradas"
                hint="Una bitácora vacía no dice que el viaje fue bien: dice que
                      no se anotó nada." />
            ) : (
              <Table head={["Hora", "Tipo", "Sitio", "Agua", "Alimento",
                            "Caídos", "Muertos", "°C", "%HR", "Quién"]}>
                {d.paradas.map(p => (
                  <tr key={p.id}>
                    <td>{p.recorded_at}</td>
                    <td>{String(p.stop_kind ?? "").replace(/_/g, " ")}</td>
                    <td>{p.location ?? "—"}</td>
                    <td>{p.water_given ? "Sí" : "No"}</td>
                    <td>{p.feed_given ? "Sí" : "No"}</td>
                    <td>{p.animals_down ?? 0}</td>
                    <td>{p.mortality ?? 0}</td>
                    <td>{p.temperature_c ?? "—"}</td>
                    <td>{p.humidity_pct ?? "—"}</td>
                    <td>{p.recorded_by ?? "—"}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        </>
      )}
    </div>
  );
}


// ─── GOS-226 · P2 · Requisitos sanitarios y el expediente del lote ─────────
//
// El dueño pidió que los requisitos se agreguen según el destino y se apliquen
// en cada operación.
//
// LO QUE ESTA PANTALLA TIENE QUE DISTINGUIR, Y ES LO ÚNICO QUE IMPORTA ACÁ
//
// «Falta» y «no se miró» NO son lo mismo. Un requisito que el sistema no puede
// comprobar sale como MANUAL, con su color propio, y el veredicto del lote dice
// FALTA VERIFICACIÓN HUMANA en vez de «completo». Un expediente que muestre
// «cumple» sobre algo que nadie miró es cómo un embarque sale con un dictamen
// que no vale en el puerto de llegada.
//
// Y lo segundo: los requisitos SIN FUENTE CITADA se marcan. Valen igual —el
// veterinario sabe cosas que no están en un decreto a mano— pero al revisar hay
// que poder ver cuáles están respaldados y cuáles son de palabra.

const TONO_ESTADO = { CUMPLE: "ok", FALTA: "danger", VENCIDO: "danger",
                      MANUAL: "warn" };

// ─── GOS-337 · Quién afirma que el catálogo de una ruta está completo ───────
//
// Medido antes de construir: con UN requisito de los doce que una ruta real
// exige, satisfecho, el expediente respondía `verdicto: "COMPLETO"` y el aviso
// en nulo. O sea que cargar un catálogo PARCIAL era peor que no cargar nada —
// sin requisitos el sistema avisa «nadie los ha cargado, consúltelos con la
// autoridad», y con tres de doce decía «completo».
//
// El dueño pidió cargar los requisitos reales de MENA, Argelia, China y el
// golfo pérsico. Cargarlos encima de ese defecto habría convertido un aviso
// honesto en un verde falso, así que esto va PRIMERO.
//
// LO QUE ESTA PANTALLA NO HACE: no deduce la confirmación del número de
// requisitos cargados. El sistema no puede saber cuántos faltan que nadie
// cargó; solo una persona que miró la fuente puede afirmarlo, y por eso la
// fuente es obligatoria y queda escrita al lado de su nombre.
// GOS-358 · Cargar el país que falta, donde se descubre que falta.
//
// El catálogo es «core trading countries»: PARCIAL a propósito. Y desde GOS-354
// cotizar exige que el país esté cargado, así que un destino nuevo no se puede
// cotizar hasta que alguien lo agregue. GOS-357 abrió la ruta; sin este control,
// esa ruta solo se podía usar desde la API y la persona que la necesita —la que
// está confirmando una ruta a un destino nuevo— se quedaba mirando una lista sin
// su país.
//
// La REGIÓN se ofrece desde las que ya existen, derivadas del catálogo que la
// pantalla ya cargó. No es cosmético: los perfiles sanitarios resuelven por país
// y caen al perfil base de la UE cuando no encuentran uno propio, así que una
// región nueva rompería esa resolución en silencio. El servidor lo rechaza
// igual; la pantalla no ofrece lo que va a ser rechazado.
function CargarPais({ paises, onCargado }) {
  const [abierto, setAbierto] = useState(false);
  const { obrando, correr, Aviso } = useAccion({ onHecho: onCargado });
  const [np, setNp] = useState({ code: "", name: "", name_es: "", region: "" });

  // Pares región/subregión que el sistema ya conoce, sin repetir.
  const regiones = [...new Set((paises || [])
    .filter(c => c.region && c.subregion)
    .map(c => `${c.region} / ${c.subregion}`))].sort();

  const cargar = () => {
    const [region, subregion] = np.region.split(" / ");
    return apiFetch("/clients/catalog/countries", { method: "POST",
      body: { code: np.code, name: np.name, name_es: np.name_es || np.name,
              region, subregion } });
  };

  if (!abierto) {
    return (
      <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 8 }}>
        ¿No está el país en la lista?{" "}
        <button type="button" data-cargar-pais onClick={() => setAbierto(true)}
          style={{ background: "none", border: "none", padding: 0,
                   color: "var(--accent)", cursor: "pointer",
                   textDecoration: "underline", font: "inherit" }}>
          Cárguelo al catálogo
        </button>
      </p>
    );
  }

  return (
    <div style={{ marginTop: 10, padding: 10, borderRadius: 8,
                  border: "1px dashed var(--line)" }}>
      <strong style={{ fontSize: 13 }}>Cargar un país al catálogo</strong>
      <p style={{ fontSize: 12, color: "var(--muted)", margin: "4px 0 8px" }}>
        El catálogo lo comparten las tres empresas. El código va en dos letras
        (ISO): con tres, el mismo país quedaría cargado dos veces y los bloqueos
        de ruta mirarían el código equivocado.
      </p>
      <Aviso />
      <div style={fila}>
        <Txt label="Código (2 letras)" value={np.code} ph="PA"
          /* `txt` y no `v`: `v` es una RAÍZ del detector de campos —significa «una
             fila de respuesta»— y llamarle un método encima hace que el detector
             lea `v.to…` como un campo que ninguna respuesta devuelve. Renombrar
             es lo correcto; meterlo en la lista de exenciones del detector sería
             pedirle que mida menos. */
          onChange={txt => setNp({ ...np, code: txt.toUpperCase().slice(0, 2) })} />
        <Txt label="Nombre" value={np.name} ph="Panama"
          onChange={v => setNp({ ...np, name: v })} />
        <Txt label="Nombre en español" value={np.name_es} ph="Panamá"
          onChange={v => setNp({ ...np, name_es: v })} />
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Sel label="Región" value={np.region} opciones={regiones}
          vacio={regiones.length ? "— elija la región —" : "cargando…"}
          hint="solo las que el sistema ya conoce: una región nueva rompería la resolución de perfiles sanitarios"
          onChange={v => setNp({ ...np, region: v })} />
        <Btn variant="primary" data-guardar-pais
          disabled={obrando || !/^[A-Z]{2}$/.test(np.code) ||
                    !np.name.trim() || !np.region}
          onClick={() => correr(cargar, `País ${np.code} cargado`)}>
          Cargar el país
        </Btn>
        <Btn onClick={() => setAbierto(false)}>Cancelar</Btn>
      </div>
    </div>
  );
}

function RutasConfirmadas() {
  const rutas = useDatos("/livestock/requirement-routes");
  // GOS-358 · El país y la especie salen de SU CATÁLOGO, no de un campo libre.
  //
  // Los tres campos eran texto libre, y el servidor ya no los acepta así: desde
  // GOS-356 confirmar una ruta exige que el país esté en `country_catalog` y la
  // especie en `animal_species`. Un campo libre delante de una validación
  // cerrada solo produce rechazos.
  //
  // Y había algo peor que un campo libre: el ejemplo del campo de especie decía
  // «BOVINO», que NO ES UN CÓDIGO VÁLIDO —el catálogo usa BOV_NOVILLO,
  // OVI_CORDERO y demás—. La pantalla estaba ENSEÑANDO el valor que el servidor
  // rechaza. Es el mismo defecto de los botones que mienten, en la forma más
  // barata de cometer: un texto de ayuda escrito de memoria.
  const paises  = useDatos("/clients/catalog/countries");
  const especies = useDatos("/livestock/species");
  const { obrando, correr, Aviso } = useAccion({ onHecho: rutas.recargar });
  const [f, setF] = useState({ origin_country: "", destination_country: "",
                               species_code: "", source: "", valid_until: "" });

  // Los nombres se LEYERON del servidor, no se adivinaron: `/clients/catalog/
  // countries` devuelve un arreglo pelado y `/livestock/species` devuelve
  // `{ ok, species }`. Mi primera versión ponía alternativas —`?? countries`,
  // `?? especies`— y esa red es el problema: si el nombre fuera otro, la lista
  // saldría VACÍA y nadie sabría que no miró nada. Un respaldo sobre un nombre
  // inventado esconde el error en vez de evitarlo.
  //
  // `animal_species` NO tiene `name_es` —lo comprobé en el esquema—, así que la
  // etiqueta cae al nombre, que sí existe.
  const listaPaises = Array.isArray(paises.datos) ? paises.datos : [];
  const opcPaises = listaPaises
    .map(c => ({ v: c.code, t: `${c.code} · ${c.name_es || c.name}` }));
  const listaEspecies = Array.isArray(especies.datos?.species)
    ? especies.datos.species : [];
  const opcEspecies = listaEspecies
    .map(e => ({ v: e.code, t: `${e.code} · ${e.name}` }));

  const confirmar = () => apiFetch("/livestock/requirement-routes",
    { method: "POST", body: f });
  // ─── GOS-399 · EL MOTIVO DEL RETIRO SE PEDIA CON UN `prompt` DEL NAVEGADOR ──
  //
  // Un `prompt` nativo NO SE PUEDE PROBAR: no es parte del documento, asi que
  // ninguna prueba de navegador puede escribir en el ni comprobar que el motivo
  // llegue. Y en movil varios navegadores lo SUPRIMEN: el cuadro no aparece, la
  // funcion recibe `null` y el retiro se cancela sin que nadie sepa por que.
  //
  // Lo que se pedia ahi no es un detalle: es el motivo por el que se retira la
  // confirmacion sanitaria de una ruta. El expediente vuelve a advertir y quien
  // lo lea tiene que saber que cambio. Un control que puede desaparecer en
  // silencio es el sitio equivocado para eso.
  //
  // Pasa al mismo componente en linea que ya usan las otras vistas --nada nuevo,
  // y por eso no es redundancia-- con el motivo como campo OBLIGATORIO: la regla
  // de negocio no cambia, antes tambien se cancelaba sin motivo.
  const [retiroPendiente, setRetiroPendiente] = useState(null);

  const pedirRetiro = (r) => setRetiroPendiente(r);

  const retirar = (motivo) => {
    const r = retiroPendiente;
    if (!r) return null;
    setRetiroPendiente(null);
    return apiFetch("/livestock/requirement-routes/withdraw", { method: "POST",
      body: { origin_country: r.origin_country,
              destination_country: r.destination_country,
              species_code: r.species_code, reason: motivo } });
  };

  const vigentes = (rutas.datos?.rutas || []).filter(r => !r.withdrawn_at);

  return (
    <div style={{ marginTop: 14, paddingTop: 12,
                  borderTop: "1px solid var(--line)" }}>
      <div style={titulo}>
        <strong>Rutas con catálogo confirmado</strong>
        <Chip tone={vigentes.length ? "ok" : "warn"}>
          {vigentes.length} confirmada(s)
        </Chip>
      </div>
      <p style={{ fontSize: 13, color: "var(--muted)" }}>
        Mientras una ruta no esté confirmada, el expediente de sus lotes dice{" "}
        <strong>«cumple lo cargado»</strong> y no «completo»:{" "}
        <em>el sistema no puede saber si faltan requisitos que nadie cargó.</em>
      </p>
      {rutas.error && <Fallo error={rutas.error} que="las rutas confirmadas"
        onRecargar={rutas.recargar} />}
      <Aviso />

      <div style={fila}>
        <Sel label="Origen" value={f.origin_country} opciones={opcPaises}
          vacio={opcPaises.length ? "— elija el país —" : "cargando…"}
          onChange={v => setF({ ...f, origin_country: v })} />
        <Sel label="Destino" value={f.destination_country} opciones={opcPaises}
          vacio={opcPaises.length ? "— elija el país —" : "cargando…"}
          onChange={v => setF({ ...f, destination_country: v })} />
        <Sel label="Especie" value={f.species_code} opciones={opcEspecies}
          vacio={opcEspecies.length ? "— elija la especie —" : "cargando…"}
          hint="lo que exige Argelia para bovino no es lo de ovino"
          onChange={v => setF({ ...f, species_code: v })} />
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Txt label="Contra qué se confirmó" value={f.source}
          ph="Certificado bilateral ICA–MADR Argelia, rev. 2026-03"
          hint="esta frase es la que se le muestra a quien pregunte por qué el lote salió"
          onChange={v => setF({ ...f, source: v })} />
        {/* GOS-358 · La vigencia, que el servidor acepta desde GOS-353 y ninguna
            pantalla pedía. Sin este campo, la caducidad de la habilitación era
            una columna que nadie podía llenar: el mismo defecto que encontré en
            las reglas de gasto, donde de cuatro columnas solo una se consultaba.
            Es OPCIONAL —no todo protocolo trae caducidad— y una ruta sin fecha
            no vence nunca. */}
        <Txt label="Vence el (opcional)" value={f.valid_until} tipo="date"
          hint="si el protocolo tiene caducidad: vencida, la ruta deja de habilitar y la cotización se bloquea"
          onChange={v => setF({ ...f, valid_until: v })} />
        <Btn variant="primary"
          disabled={obrando || !f.origin_country.trim() ||
                    !f.destination_country.trim() || !f.species_code.trim() ||
                    f.source.trim().length < 10}
          onClick={() => correr(confirmar, "Ruta confirmada")}>
          Confirmar la ruta
        </Btn>
      </div>

      <CargarPais paises={listaPaises} onCargado={paises.recargar} />

      <Table head={["Ruta", "Especie", "Fuente", "Confirmó", "Fecha", ""]}>
        {(rutas.datos?.rutas || []).map(r => (
          <tr key={r.id} style={{ opacity: r.withdrawn_at ? 0.5 : 1 }}>
            <td style={{ fontFamily: "monospace" }}>
              {r.origin_country}→{r.destination_country}
            </td>
            <td>{r.species_code}</td>
            <td>{r.source}</td>
            <td>{r.confirmed_by_name || "—"}</td>
            <td>{r.confirmed_at}</td>
            <td>
              {r.withdrawn_at
                ? <Chip tone="warn">retirada {r.withdrawn_at}</Chip>
                : <Btn disabled={obrando} data-pedir-retiro
                       onClick={() => pedirRetiro(r)}>
                    Retirar
                  </Btn>}
            </td>
          </tr>
        ))}
      </Table>
      {retiroPendiente && (
        <ConfirmacionEnLinea
          titulo="Retirar la confirmación sanitaria"
          mensaje={`${retiroPendiente.origin_country} → ${retiroPendiente.destination_country}` +
                   ` · ${retiroPendiente.species_code}. El expediente vuelve a advertir, así que` +
                   ` quien lo lea tiene que saber qué cambió.`}
          peligro
          campo={{ etiqueta: "¿Por qué se retira?", tipo: "text", requerido: true }}
          textoConfirmar="Retirar"
          onConfirmar={(motivo) => correr(() => retirar(motivo), "Confirmación retirada")}
          onCancelar={() => setRetiroPendiente(null)}
        />
      )}
      {(rutas.datos?.rutas || []).length === 0 && (
        <Empty icon="○" title="Ninguna ruta confirmada"
          hint="Todo expediente dirá «cumple lo cargado» hasta que alguien confirme contra la fuente que el catálogo de esa ruta está completo." />
      )}
    </div>
  );
}

// ─── GOS-513 · EL PERFIL NORMATIVO DEL DESTINO, Y DE QUIÉN SON ESAS REGLAS ──
//
// `GET /livestock/profile/:country` existía, su propio comentario decía «si cae
// al base europeo, lo advierte», el servicio CALCULA ese aviso y la ruta lo
// DEVUELVE —y ninguna pantalla lo pedía—. Medido: cero consumidores en todo el
// frontend.
//
// Lo que eso costaba no es que faltara una tarjeta. Es que de los 61 países del
// catálogo, SOLO CINCO tienen perfil propio —Argentina, Brasil, Colombia,
// México y Uruguay, que son países de ORIGEN— más el base europeo. Los otros 56
// resuelven contra el Reglamento (CE) 1/2005, incluidos todos los destinos que
// el dueño nombró al contestar la P2: el Golfo, MENA, Argelia y China.
//
// O sea que quien planeara un embarque a Arabia Saudita veía reglas europeas
// SIN SABER que son europeas. Y eso es el mismo defecto que GOS-511 cerró en el
// acta de recibo: un resultado por omisión presentado como si fuera el
// resultado real. Allá era «no hubo diferencia» sin haber comparado; acá es
// «éstas son las reglas del país» sin que las haya.
//
// Por eso el aviso va PRIMERO y en rojo, antes de los datos del perfil, y dice
// de qué reglamento son. Un dato prestado que no se anuncia como prestado es
// peor que no tener el dato: con el hueco uno pregunta, con el dato equivocado
// uno embarca.
//
// Lo que esta tarjeta NO hace: cargar los perfiles que faltan. Eso es norma de
// cada destino y no se inventa —un requisito sanitario equivocado es un
// embarque rechazado en puerto—. Es el reparto de siempre: estructura acá, dato
// del dueño. Va en la P2 y en la P67.
function PerfilNormativo({ pais }) {
  const perfil = useDatos(pais ? `/livestock/profile/${pais}` : null);

  if (!pais) {
    return (
      <Card style={{ marginBottom: 12 }}>
        <div style={titulo}><strong>Perfil normativo del destino</strong></div>
        <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .75 }}>
          Elija un país de destino abajo para ver <strong>bajo qué reglamento
          </strong> lo está tratando el sistema.
        </p>
      </Card>
    );
  }

  const p = perfil.datos;
  const prestado = p?.scope === "BASE";

  return (
    <Card tone={prestado ? "danger" : "surface"} style={{ marginBottom: 12 }}>
      <div style={titulo}>
        <strong>Perfil normativo de {pais}</strong>
        {p && (prestado
          ? <Chip tone="danger" data-perfil-prestado>reglas PRESTADAS</Chip>
          : <Chip tone="ok" data-perfil-propio>perfil propio del país</Chip>)}
      </div>

      <Fallo error={perfil.error} que="el perfil del país"
             onRecargar={() => perfil.recargar()} />

      {perfil.cargando && !p ? (
        <p style={{ fontSize: 13, opacity: .7 }}>Cargando el perfil…</p>
      ) : !p ? null : (
        <>
          {/* El aviso va ANTES que los datos: quien lee tiene que saber de
              quién son las reglas antes de leerlas. */}
          {prestado && (
            <div style={{ marginTop: 8 }} data-aviso-perfil-prestado>
              <p style={{ margin: 0, fontSize: 13 }}>
                <strong>Éstas NO son las reglas de {pais}.</strong> El sistema no
                tiene un perfil propio para ese país y está aplicando el{" "}
                <strong>{p.norm_refs || "reglamento base"}</strong>. Sirve para
                planear, <strong>no para sostener un embarque</strong>: cada
                destino exige lo suyo y un requisito equivocado es carga
                rechazada en puerto.
              </p>
              {p.fallback_reason && (
                <p style={{ margin: "6px 0 0", fontSize: 12, opacity: .8 }}>
                  {p.fallback_reason}
                </p>
              )}
            </div>
          )}

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap",
                        marginTop: 10 }}>
            {p.permit_name && <Chip>{p.permit_name}</Chip>}
            {p.permit_doc && <Chip mono>{p.permit_doc}</Chip>}
            {p.id_scheme && <Chip mono>identificación {p.id_scheme}</Chip>}
            <Chip tone={p.checkpoint_required ? "warn" : "neutral"}>
              {p.checkpoint_required
                ? "exige punto de control"
                : "sin punto de control"}
            </Chip>
            {p.effective_from && <Chip mono>desde {p.effective_from}</Chip>}
          </div>

          {p.issuing_body && (
            <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>
              Lo expide: <strong>{p.issuing_body}</strong>
            </p>
          )}
          {p.notes && (
            <p style={{ margin: "6px 0 0", fontSize: 12, opacity: .8 }}>
              {p.notes}
            </p>
          )}

          {/* `reg_profiles` no tiene columna `verified`, a diferencia de
              `reg_density_rules` y `reg_journey_limits`. Así que `Fuente`
              recibe `verified` sin definir y dice «sin verificar», que es la
              verdad: nadie ha confirmado este perfil contra el texto oficial. */}
          <Fuente source={p.source_citation} verified={p.verified} />
        </>
      )}
    </Card>
  );
}

function Requisitos() {
  const clases = useDatos("/livestock/health-requirement-kinds");
  const [filtro, setFiltro] = useState({ origen: "", destino: "" });
  const q = [filtro.origen && `origen=${filtro.origen.toUpperCase()}`,
             filtro.destino && `destino=${filtro.destino.toUpperCase()}`,
             "inactivos=1"].filter(Boolean).join("&");
  const lista = useDatos(`/livestock/health-requirements?${q}`);
  const { obrando, correr, Aviso } = useAccion({ onHecho: lista.recargar });
  const [nuevo, setNuevo] = useState({
    origin_country: "", destination_country: "", species_code: "*",
    requirement_kind: "", name: "", satisfies_with: "", lead_days: "",
    validity_days: "", issued_by: "", legal_basis: "", description: "" });
  const [avisos, setAvisos] = useState([]);

  const claseElegida = (clases.datos?.clases || [])
    .find(c => c.code === nuevo.requirement_kind);

  async function crear() {
    setAvisos([]);
    const r = await apiFetch("/livestock/health-requirements", {
      method: "POST",
      body: { ...nuevo,
              lead_days: nuevo.lead_days || undefined,
              validity_days: nuevo.validity_days || undefined,
              satisfies_with: nuevo.satisfies_with || undefined },
    });
    if (r?.avisos?.length) setAvisos(r.avisos);
    if (r?.ok) setNuevo({ ...nuevo, name: "", satisfies_with: "",
                          lead_days: "", validity_days: "", legal_basis: "",
                          description: "" });
    return r;
  }

  const reqs = lista.datos?.requisitos || [];

  return (
    <div>
      {/* GOS-513 · Primero BAJO QUÉ REGLAMENTO está el destino, y solo después
          los requisitos que alguien cargó. Leer los requisitos de una ruta sin
          saber que el perfil del país es prestado es leerlos al revés. */}
      <PerfilNormativo pais={filtro.destino.trim().toUpperCase()} />
      <Card>
        <div style={titulo}>
          <strong>Requisitos por ruta</strong>
          <Chip tone="neutral">{lista.datos?.total ?? 0} cargados</Chip>
        </div>
        <p style={{ fontSize: 13, color: "var(--muted)" }}>
          Un requisito es <strong>lo que exige una autoridad</strong>, no un dato de
          la empresa: las tres empresas del grupo que exporten de Colombia a
          Argelia enfrentan los mismos, así que la lista es común. Separarla por
          empresa haría que cada una mantuviera su copia, y la copia que nadie
          actualiza es la que embarca mal.
        </p>
        {lista.error && <Fallo error={lista.error} que="los requisitos"
          onRecargar={lista.recargar} />}
        {(lista.datos?.sin_fuente ?? 0) > 0 && (
          <div style={{ padding: 8, borderRadius: 8, border: "1px solid var(--line)",
                        fontSize: 13, marginBottom: 10 }}>
            <strong>{lista.datos.sin_fuente}</strong> requisito(s) están{" "}
            <strong>sin fuente citada</strong>. Valen igual y aparecen marcados: al
            revisar hay que poder ver cuáles están respaldados y cuáles son de
            palabra.
          </div>
        )}

        <div style={fila}>
          <Txt label="Origen" value={filtro.origen} ph="CO"
            onChange={v => setFiltro({ ...filtro, origen: v })} />
          <Txt label="Destino" value={filtro.destino} ph="DZ"
            onChange={v => setFiltro({ ...filtro, destino: v })} />
          <Btn onClick={lista.recargar}>Buscar</Btn>
        </div>

        <RutasConfirmadas />

        <Table head={["Ruta", "Especie", "Clase", "Requisito", "Clave", "Antelación",
                      "Vigencia", "Fuente", "Estado", ""]}>
          {reqs.map(r => (
            <tr key={r.id} style={{ opacity: r.active ? 1 : 0.5 }}>
              <td style={{ fontFamily: "monospace" }}>
                {r.origin_country}→{r.destination_country}</td>
              <td>{r.species_code}</td>
              <td>{r.clase}</td>
              <td>{r.name}{r.mandatory ? "" : " (opcional)"}</td>
              <td style={{ fontFamily: "monospace" }}>
                {r.satisfies_with || (r.sin_clave_de_verificacion
                  ? <Chip tone="warn">sin clave → manual</Chip> : "—")}</td>
              <td style={{ textAlign: "right" }}>{r.lead_days ?? "—"}</td>
              <td style={{ textAlign: "right" }}>{r.validity_days ?? "—"}</td>
              <td>{r.legal_basis
                ? <span style={{ fontSize: 12 }}>{r.legal_basis}</span>
                : <Chip tone="warn">sin fuente</Chip>}</td>
              <td>{r.active ? <Chip tone="ok">activo</Chip>
                            : <Chip tone="neutral">inactivo</Chip>}</td>
              <td>
                {r.active
                  ? <AccionConMotivoLocal
                      onConfirmar={(reason) => correr(() => apiFetch(
                        `/livestock/health-requirements/${r.id}/deactivate`,
                        { method: "PATCH", body: { reason } }), "Requisito desactivado")} />
                  : <Btn disabled={obrando} onClick={() => correr(() => apiFetch(
                      `/livestock/health-requirements/${r.id}/reactivate`,
                      { method: "PATCH" }), "Requisito reactivado")}>Reactivar</Btn>}
              </td>
            </tr>
          ))}
        </Table>
        {reqs.length === 0 && (
          <Empty icon="○" title="Sin requisitos para esa ruta"
            hint="Eso NO quiere decir que el destino no exija nada: quiere decir que nadie los ha cargado." />
        )}
      </Card>

      <Autoridades />

      <Card>
        <strong style={{ display: "block", marginBottom: 8 }}>Agregar un requisito</strong>
        <Aviso />
        {avisos.length > 0 && (
          <div style={{ padding: 10, borderRadius: 8, border: "1px solid var(--line)",
                        fontSize: 13, marginBottom: 10 }}>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {avisos.map((a, i) => <li key={i}>{a.detalle}</li>)}
            </ul>
          </div>
        )}
        <div style={fila}>
          <Txt label="Origen" value={nuevo.origin_country} ph="CO"
            onChange={v => setNuevo({ ...nuevo, origin_country: v })} />
          <Txt label="Destino" value={nuevo.destination_country} ph="DZ"
            onChange={v => setNuevo({ ...nuevo, destination_country: v })} />
          <Field label="Clase">
            <select style={inputEstilo} value={nuevo.requirement_kind}
              onChange={e => setNuevo({ ...nuevo, requirement_kind: e.target.value })}>
              <option value="">— clase —</option>
              {(clases.datos?.clases || []).map(c => (
                <option key={c.code} value={c.code}>
                  {c.nombre}{c.automatica ? " · la comprueba el sistema" : " · manual"}
                </option>
              ))}
            </select>
          </Field>
          <Txt label="Requisito" value={nuevo.name} ph="Brucelosis (Rosa de Bengala)"
            onChange={v => setNuevo({ ...nuevo, name: v })} />
        </div>

        {claseElegida?.automatica && (
          <div style={{ ...fila, marginTop: 8 }}>
            <Txt label="Clave de verificación" value={nuevo.satisfies_with}
              ph="BRUCELOSIS"
              hint="exacta, no parecida"
              onChange={v => setNuevo({ ...nuevo, satisfies_with: v })} />
            <span style={{ fontSize: 12, color: "var(--muted)", maxWidth: 420 }}>
              {claseElegida.como} Sin clave, el requisito queda de{" "}
              <strong>verificación manual</strong>: emparejar por parecido de texto
              es cómo se da por cumplido un requisito con la prueba equivocada.
            </span>
          </div>
        )}

        <div style={{ ...fila, marginTop: 8 }}>
          <Txt label="Antelación (días)" value={nuevo.lead_days} tipo="number"
            onChange={v => setNuevo({ ...nuevo, lead_days: v })} />
          <Txt label="Vigencia (días)" value={nuevo.validity_days} tipo="number"
            onChange={v => setNuevo({ ...nuevo, validity_days: v })} />
          <Txt label="Lo emite" value={nuevo.issued_by} ph="ICA"
            onChange={v => setNuevo({ ...nuevo, issued_by: v })} />
          <Txt label="Fuente" value={nuevo.legal_basis}
            ph="Resolución / protocolo que lo exige"
            hint="sin fuente vale, y queda marcado"
            onChange={v => setNuevo({ ...nuevo, legal_basis: v })} />
        </div>

        <div style={{ marginTop: 10 }}>
          <Btn variant="primary"
            disabled={obrando || !nuevo.origin_country || !nuevo.destination_country
                      || !nuevo.requirement_kind || !nuevo.name.trim()}
            onClick={() => correr(crear, "Requisito agregado")}>
            Agregar requisito
          </Btn>
        </div>
      </Card>
    </div>
  );
}

// QUÉ ORGANISMO CERTIFICA, que es el punto 3 de lo que el dueño pidió en P2.
//
// Un requisito dice QUÉ se exige; la autoridad dice QUIÉN lo emite y quién lo
// acepta. Sin esto, un expediente completo no diría ante quién vale.
function Autoridades() {
  const lista = useDatos("/livestock/vet-authorities");
  const { obrando, correr, Aviso } = useAccion({ onHecho: lista.recargar });
  const [f, setF] = useState({ country_code: "", country_name: "",
                               authority_name: "", acronym: "",
                               role_kind: "AMBAS", website: "" });
  return (
    <Card>
      <div style={titulo}>
        <strong>Autoridades veterinarias</strong>
        <Chip tone="neutral">{(lista.datos?.autoridades || []).length}</Chip>
      </div>
      <p style={{ fontSize: 13, color: "var(--muted)" }}>
        El requisito dice <strong>qué</strong> se exige; la autoridad dice{" "}
        <strong>quién lo emite</strong> y quién lo acepta. Sin esto, un expediente
        completo no diría ante quién vale.
      </p>
      {lista.error && <Fallo error={lista.error} que="las autoridades"
        onRecargar={lista.recargar} />}
      <Aviso />
      <div style={fila}>
        <Txt label="País" value={f.country_code} ph="CO"
          onChange={v => setF({ ...f, country_code: v })} />
        <Txt label="Nombre del país" value={f.country_name} ph="Colombia"
          onChange={v => setF({ ...f, country_name: v })} />
        <Txt label="Autoridad" value={f.authority_name}
          ph="Instituto Colombiano Agropecuario"
          onChange={v => setF({ ...f, authority_name: v })} />
        <Txt label="Sigla" value={f.acronym} ph="ICA"
          onChange={v => setF({ ...f, acronym: v })} />
        <Field label="Papel">
          <select style={inputEstilo} value={f.role_kind}
            onChange={e => setF({ ...f, role_kind: e.target.value })}>
            <option value="AMBAS">Emite y acepta</option>
            <option value="ORIGEN">Solo emite (origen)</option>
            <option value="DESTINO">Solo acepta (destino)</option>
          </select>
        </Field>
        <Btn variant="primary"
          disabled={obrando || !f.country_code.trim() || !f.authority_name.trim()}
          onClick={() => correr(() => apiFetch("/livestock/vet-authorities",
            { method: "POST", body: f }), "Autoridad registrada")
            .then(() => setF({ ...f, authority_name: "", acronym: "" }))}>
          Registrar autoridad
        </Btn>
      </div>
      <Table head={["País", "Autoridad", "Sigla", "Papel", "Sitio"]}>
        {(lista.datos?.autoridades || []).map(a2 => (
          <tr key={a2.id}>
            <td style={{ fontFamily: "monospace" }}>{a2.country_code}</td>
            <td>{a2.authority_name}</td>
            <td>{a2.acronym || "—"}</td>
            <td>{a2.role_kind}</td>
            <td style={{ fontSize: 12 }}>{a2.website || "—"}</td>
          </tr>
        ))}
      </Table>
      {(lista.datos?.autoridades || []).length === 0 && (
        <Empty icon="○" title="Sin autoridades registradas"
          hint="Registre al menos la del país de origen y la del destino." />
      )}
    </Card>
  );
}

// Pedir el motivo antes de desactivar, no después del rechazo.
function AccionConMotivoLocal({ onConfirmar }) {
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState("");
  if (!abierto) return <Btn onClick={() => setAbierto(true)}>Desactivar</Btn>;
  return (
    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
      <input style={inputEstilo} value={motivo} placeholder="Por qué se quita"
        onChange={e => setMotivo(e.target.value)} />
      <Btn variant="danger" disabled={motivo.trim().length < 10}
        onClick={() => { onConfirmar(motivo); setAbierto(false); setMotivo(""); }}>
        Confirmar
      </Btn>
      <Btn onClick={() => setAbierto(false)}>Cancelar</Btn>
    </div>
  );
}

function Expediente() {
  const [lote, setLote] = useState("");
  const [embarque, setEmbarque] = useState("");
  const q = embarque ? `?embarque=${embarque}` : "";
  const exp = useDatos(lote ? `/livestock/lots/${lote}/health-dossier${q}` : null);
  const d = exp.datos;

  return (
    <div>
      <Card>
        <strong style={{ display: "block", marginBottom: 8 }}>
          Expediente sanitario del lote
        </strong>
        <p style={{ fontSize: 13, color: "var(--muted)" }}>
          Cada requisito de la ruta contra lo que el lote tiene registrado.{" "}
          <strong>«Falta» y «no se miró» no son lo mismo</strong>: lo que el sistema
          no puede comprobar sale como <em>manual</em> y no se da por cumplido.
        </p>
        <div style={fila}>
          <Txt label="Número de lote" value={lote} tipo="number"
            onChange={setLote} />
          <Txt label="Fecha de embarque" value={embarque} tipo="date"
            hint="para medir vigencias"
            onChange={setEmbarque} />
          <Btn onClick={exp.recargar} disabled={!lote}>Armar expediente</Btn>
        </div>
        {exp.error && <Fallo error={exp.error} que="el expediente"
          onRecargar={exp.recargar} />}
      </Card>

      {lote && <IdentificacionDelLote lote={lote} onHecho={exp.recargar} />}

      {lote && <PruebasDelLote lote={lote} onHecho={exp.recargar} />}

      {d && (
        <Card>
          <div style={titulo}>
            <strong>{d.lote?.lot_code}</strong>
            <Chip tone={d.verdicto === "COMPLETO" ? "ok"
              : d.verdicto === "INCOMPLETO" ? "danger" : "warn"}>
              {d.verdicto.replace(/_/g, " ")}
            </Chip>
          </div>
          {d.aviso && (
            <div style={{ padding: 10, borderRadius: 8, border: "1px solid var(--line)",
                          fontSize: 13, margin: "8px 0" }}>
              {d.aviso}
            </div>
          )}
          {/* GOS-337 · Quién afirmó que el catálogo de la ruta está completo, y
              contra qué. Sin esto el veredicto COMPLETO no se puede defender
              ante nadie: diría «completo» sin decir quién lo dice. */}
          {d.requisitos?.length > 0 && (
            <div style={{ fontSize: 13, margin: "8px 0" }}>
              {d.catalogo_confirmado
                ? <>Catálogo de la ruta <strong>confirmado</strong>
                    {d.catalogo_confirmado_por ? <> por {d.catalogo_confirmado_por}</> : null}
                    {d.catalogo_confirmado_el ? <> el {d.catalogo_confirmado_el}</> : null}
                    {d.catalogo_fuente ? <> · <em>{d.catalogo_fuente}</em></> : null}
                  </>
                : <>Catálogo de la ruta <strong>sin confirmar</strong>: nadie ha
                    afirmado que lo cargado sea todo lo que el destino exige.</>}
            </div>
          )}
          {d.requisitos?.length > 0 && (
            <>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "8px 0" }}>
                <Chip tone="ok">{d.cumplen} cumplen</Chip>
                <Chip tone="danger">{d.faltan} faltan</Chip>
                <Chip tone="warn">{d.manuales} de verificación manual</Chip>
                {d.sin_fuente > 0 && <Chip tone="warn">{d.sin_fuente} sin fuente</Chip>}
                <Chip tone="neutral" mono>corte {d.fecha_de_corte}</Chip>
              </div>
              <Table head={["Clase", "Requisito", "Estado", "Por qué", "Fuente"]}>
                {d.requisitos.map(r => (
                  <tr key={r.id}>
                    <td>{r.clase}</td>
                    <td>{r.name}{r.mandatory ? "" : " (opcional)"}</td>
                    <td><Chip tone={TONO_ESTADO[r.estado] || "neutral"}>{r.estado}</Chip></td>
                    <td style={{ fontSize: 12 }}>{r.motivo || r.evidencia || ""}</td>
                    <td>{r.sin_fuente ? <Chip tone="warn">sin fuente</Chip>
                                      : <span style={{ fontSize: 12 }}>{r.legal_basis}</span>}</td>
                  </tr>
                ))}
              </Table>
            </>
          )}
        </Card>
      )}
    </div>
  );
}

// Las pruebas del lote. Sin esta pantalla, la rama del expediente que evalúa
// pruebas diagnósticas era inalcanzable: todo requisito de prueba habría
// reportado FALTA para siempre y nadie habría podido arreglarlo.
//
// LA CLAVE SE ELIGE DE UNA LISTA. El servidor dice qué claves exige la ruta de
// ESTE lote, y la pantalla las ofrece: teclearla a mano dejaría que
// «BRUCELOSSIS» se guarde y el requisito quede en FALTA sin que nadie entienda
// por qué.
// ─── GOS-336 · La identificación individual ─────────────────────────────────
//
// `animal_individuals` estaba en cero y nada en el backend la escribía, pero
// `expedienteDeLote` la cuenta para el requisito de clase IDENTIFICACION. Un
// lote de 300 cabezas respondía «0 identificados, 300 sin identificar no
// pueden entrar en un certificado» para siempre: la rama era inalcanzable,
// igual que las pruebas diagnósticas antes de la pantalla de abajo.
//
// SE CARGA EN TANDA, no de a uno. Una pantalla que solo acepta un animal por
// vez es una pantalla que nadie usa con 300 cabezas, y el requisito se queda
// en FALTA igual. Por eso el rango: «de la 1 a la 300 con prefijo CO».
//
// LO QUE ESTA PANTALLA NO HACE: no preselecciona el medio de identificación.
// El esquema trae `DEFAULT 'CARAVANA'` y aceptarlo registraría como caravana
// un lote marcado con bolo ruminal — lo que la autoridad del destino lee en el
// certificado. Quien carga sabe con qué está marcado; el sistema no.
//
// Y las tres listas las sirve el servidor, `GET /livestock/tag-kinds`, sin
// respaldo escrito acá.
function IdentificacionDelLote({ lote, onHecho }) {
  const cat = useDatos("/livestock/tag-kinds");
  const ind = useDatos(`/livestock/lots/${lote}/individuals`);
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { ind.recargar(); onHecho?.(); } });
  const [f, setF] = useState({ desde: "", hasta: "", prefijo: "", tag_kind: "",
                               sex: "", breed: "" });
  const d = ind.datos;

  // Cuántos va a crear el rango, dicho ANTES de crearlos: un dígito de más en
  // el «hasta» son miles de caravanas que después hay que borrar a mano.
  const desde = Number(f.desde), hasta = Number(f.hasta || f.desde);
  const cuantos = Number.isInteger(desde) && Number.isInteger(hasta) &&
                  f.desde !== "" && hasta >= desde ? hasta - desde + 1 : 0;
  const faltan = d?.faltan_por_identificar ?? null;
  const seExcede = cuantos > 0 && faltan !== null && cuantos > faltan;

  async function cargar() {
    const r = await apiFetch(`/livestock/lots/${lote}/individuals`,
      { method: "POST", body: { desde: Number(f.desde),
                                hasta: Number(f.hasta || f.desde),
                                prefijo: f.prefijo || undefined,
                                tag_kind: f.tag_kind,
                                sex: f.sex || undefined,
                                breed: f.breed || undefined } });
    if (r?.ok) setF({ ...f, desde: "", hasta: "" });
    return r;
  }

  return (
    <Card>
      <div style={titulo}>
        <strong>Identificación individual</strong>
        {d && (
          <Chip tone={d.identificacion_completa ? "ok" : "warn"}>
            {d.identificados} de {d.head_count} identificados
          </Chip>
        )}
      </div>
      <p style={{ fontSize: 13, color: "var(--muted)" }}>
        Mientras falte un animal por identificar, el requisito de identificación
        del expediente sale como <strong>FALTA</strong>:{" "}
        <em>un animal sin marca no puede entrar en un certificado</em>.
      </p>
      {cat.error && <Fallo error={cat.error} que="los medios de identificación"
        onRecargar={cat.recargar} />}
      {ind.error && <Fallo error={ind.error} que="los animales del lote"
        onRecargar={ind.recargar} />}
      <Aviso />

      <div style={fila}>
        <Txt label="Desde el número" value={f.desde} tipo="number" ph="1"
          onChange={v => setF({ ...f, desde: v })} />
        <Txt label="Hasta el número" value={f.hasta} tipo="number" ph="300"
          hint="vacío registra uno solo"
          onChange={v => setF({ ...f, hasta: v })} />
        <Txt label="Prefijo" value={f.prefijo} ph="CO"
          hint="va antes del número, si las marcas lo llevan"
          onChange={v => setF({ ...f, prefijo: v })} />
        <Field label="Medio de identificación"
          hint="lo que va escrito en el certificado">
          <select style={inputEstilo} value={f.tag_kind}
            onChange={e => setF({ ...f, tag_kind: e.target.value })}>
            <option value="">— elija el medio —</option>
            {(cat.datos?.tag_kinds || []).map(k => (
              <option key={k.code} value={k.code}>{k.label}</option>
            ))}
          </select>
        </Field>
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Field label="Sexo (opcional, para toda la tanda)">
          <select style={inputEstilo} value={f.sex}
            onChange={e => setF({ ...f, sex: e.target.value })}>
            <option value="">— sin declarar —</option>
            {(cat.datos?.sexes || []).map(s => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </Field>
        <Txt label="Raza (opcional)" value={f.breed}
          onChange={v => setF({ ...f, breed: v })} />
        <Btn variant="primary"
          disabled={obrando || cuantos === 0 || !f.tag_kind || seExcede}
          onClick={() => correr(cargar, `${cuantos} animales identificados`)}>
          {cuantos > 0 ? `Registrar ${cuantos} animales` : "Registrar animales"}
        </Btn>
      </div>
      {cuantos > 0 && (
        <div style={{ marginTop: 8, padding: 8, borderRadius: 8,
                      border: "1px solid var(--line)", fontSize: 13 }}>
          {seExcede
            ? `Este rango crea ${cuantos} animales y al lote le faltan ${faltan} ` +
              `por identificar. Revise el «hasta»: no se pueden identificar más ` +
              `animales de los que se embarcaron.`
            : `Se van a crear ${cuantos} animales, de ` +
              `${(f.prefijo || "") + String(desde)} a ` +
              `${(f.prefijo || "") + String(hasta)}.`}
        </div>
      )}

      <Table head={["Marca", "Medio", "Sexo", "Raza", "Peso", "Apto", "Causa"]}>
        {(d?.animales || []).map(a => (
          <tr key={a.id}>
            <td style={{ fontFamily: "monospace" }}>{a.tag_number}</td>
            <td>{a.tag_kind}</td>
            <td>{a.sex || "—"}</td>
            <td>{a.breed || "—"}</td>
            <td>{a.weight_kg ?? "—"}</td>
            <td>{a.fit_for_transport === null || a.fit_for_transport === undefined
              ? <Chip tone="warn">sin dictamen</Chip>
              : <Chip tone={a.fit_for_transport ? "ok" : "danger"}>
                  {a.fit_for_transport ? "apto" : "no apto"}
                </Chip>}</td>
            <td>{a.unfit_reason || "—"}</td>
          </tr>
        ))}
      </Table>
      {(d?.animales || []).length === 0 && (
        <Empty icon="○" title="Ningún animal identificado"
          hint="Mientras no haya animales cargados, el requisito de identificación sale como FALTA y el certificado no se puede cerrar." />
      )}
    </Card>
  );
}

function PruebasDelLote({ lote, onHecho }) {
  const claves = useDatos(`/livestock/lots/${lote}/test-keys`);
  const pruebas = useDatos(`/livestock/lots/${lote}/health-tests`);
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { pruebas.recargar(); onHecho?.(); } });
  const [f, setF] = useState({ test_name: "", disease: "", result: "",
                               sampled_at: "", laboratory: "", valid_until: "" });
  const [avisos, setAvisos] = useState([]);

  async function registrar() {
    setAvisos([]);
    const r = await apiFetch(`/livestock/lots/${lote}/health-tests`,
      { method: "POST", body: f });
    if (r?.avisos?.length) setAvisos(r.avisos);
    if (r?.ok) setF({ test_name: "", disease: "", result: "", sampled_at: "",
                      laboratory: "", valid_until: "" });
    return r;
  }

  return (
    <Card>
      <strong style={{ display: "block", marginBottom: 8 }}>Pruebas del lote</strong>
      {claves.error && <Fallo error={claves.error} que="las claves de la ruta"
        onRecargar={claves.recargar} />}
      {pruebas.error && <Fallo error={pruebas.error} que="las pruebas del lote"
        onRecargar={pruebas.recargar} />}
      {claves.datos?.aviso && (
        <div style={{ padding: 8, borderRadius: 8, border: "1px solid var(--line)",
                      fontSize: 13, marginBottom: 8 }}>
          {claves.datos.aviso}
        </div>
      )}
      <Aviso />
      {avisos.length > 0 && (
        <div style={{ padding: 10, borderRadius: 8, border: "1px solid var(--line)",
                      fontSize: 13, marginBottom: 10 }}>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {avisos.map((a, i) => <li key={i}>{a.detalle}</li>)}
          </ul>
        </div>
      )}

      <div style={fila}>
        <Txt label="Nombre de la prueba" value={f.test_name} ph="Rosa de Bengala"
          hint="es lo que va impreso en el certificado"
          onChange={v => setF({ ...f, test_name: v })} />
        <Field label="Qué requisito cumple"
          hint="la lista la da el servidor según la ruta">
          <select style={inputEstilo} value={f.disease}
            onChange={e => setF({ ...f, disease: e.target.value })}>
            <option value="">— ninguno (queda dato suelto) —</option>
            {(claves.datos?.claves || []).map(c => (
              <option key={c.satisfies_with} value={c.satisfies_with}>
                {c.satisfies_with} · {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Resultado">
          <select style={inputEstilo} value={f.result}
            onChange={e => setF({ ...f, result: e.target.value })}>
            <option value="">— resultado —</option>
            {(claves.datos?.resultados || []).map(x => (
              <option key={x} value={x}>{x}</option>
            ))}
          </select>
        </Field>
      </div>
      <div style={{ ...fila, marginTop: 8 }}>
        <Txt label="Fecha de muestreo" value={f.sampled_at} tipo="date"
          onChange={v => setF({ ...f, sampled_at: v })} />
        <Txt label="Laboratorio" value={f.laboratory}
          onChange={v => setF({ ...f, laboratory: v })} />
        <Txt label="Vence" value={f.valid_until} tipo="date"
          hint="si se deja vacío, se calcula de la vigencia del requisito"
          onChange={v => setF({ ...f, valid_until: v })} />
        <Btn variant="primary"
          disabled={obrando || !f.test_name.trim() || !f.result}
          onClick={() => correr(registrar, "Prueba registrada")}>
          Registrar prueba
        </Btn>
      </div>

      <Table head={["Prueba", "Cumple", "Resultado", "Muestreo", "Vence", "Laboratorio"]}>
        {(pruebas.datos?.pruebas || []).map(p => (
          <tr key={p.id}>
            <td>{p.test_name}</td>
            <td style={{ fontFamily: "monospace" }}>{p.disease || "—"}</td>
            <td><Chip tone={p.result === "NEGATIVO" ? "ok"
              : p.result === "POSITIVO" ? "danger" : "warn"}>{p.result}</Chip></td>
            <td>{p.sampled_at || "—"}</td>
            <td>{p.valid_until || <Chip tone="warn">sin vigencia</Chip>}</td>
            <td>{p.laboratory || "—"}</td>
          </tr>
        ))}
      </Table>
      {(pruebas.datos?.pruebas || []).length === 0 && (
        <Empty icon="○" title="Sin pruebas registradas"
          hint="Mientras no haya pruebas, los requisitos diagnósticos salen como FALTA." />
      )}
    </Card>
  );
}

// ─── GOS-264 · La historia del lote ─────────────────────────────────────────
//
// `animal_events` existía con sus columnas y su índice, `mortalityRate` la
// leía, y nadie la escribía: la tasa de mortalidad del lote respondía CERO
// siempre, con muertes anotadas en las paradas de viaje en otra tabla.
//
// LO QUE ESTA PANTALLA NO HACE: no preselecciona la etapa. El esquema trae
// `DEFAULT 'VIAJE'` y aceptarlo contaría una muerte en cuarentena como muerte
// en carretera — la diferencia entre un problema de origen y uno de
// transporte, que es lo que una autoridad mira para volver a autorizar la
// ruta. Quien registra el hecho sabe en qué etapa pasó; el sistema no.
//
// Y las dos listas las sirve el servidor, `GET /livestock/event-catalogs`, sin
// respaldo escrito acá: un respaldo sobre una lista inventada esconde el error
// en vez de evitarlo.
function Historia({ obrando, correr }) {
  const lotes = useDatos("/livestock/lots");
  const cat = useDatos("/livestock/event-catalogs");
  const [lote, setLote] = useState("");
  const hist = useDatos(lote ? `/livestock/lots/${lote}/events` : null);
  const tasa = useDatos(lote ? `/livestock/lots/${lote}/mortality` : null);
  const [f, setF] = useState({ event_kind: "", stage: "", occurred_at: "",
    head_count: "1", cause: "", notes: "" });

  const lista = lotes.datos?.lots ?? [];

  async function registrar() {
    await correr(() => apiFetch(`/livestock/lots/${lote}/events`, {
      method: "POST",
      body: {
        event_kind: f.event_kind, stage: f.stage,
        occurred_at: f.occurred_at.trim() || undefined,
        // Se manda COMO LO ESCRIBIÓ la persona, sin `Number`: son cabezas y el
        // servidor rechaza «1.200» por ambiguo. Convertirlo acá mandaría 1,2.
        head_count: f.head_count === "" ? 1 : f.head_count,
        cause: f.cause.trim() || undefined,
        notes: f.notes.trim() || undefined,
      },
    }), "Hecho registrado en la historia del lote.");
    setF(x => ({ ...x, occurred_at: "", cause: "", notes: "", head_count: "1" }));
    hist.recargar(); tasa.recargar();
  }

  if (lotes.error) {
    return <Fallo error={lotes.error} que="los lotes" onRecargar={lotes.recargar} />;
  }

  const d = hist.datos;
  const tas = tasa.datos;
  const listo = lote && f.event_kind && f.stage;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Card>
        <div style={titulo}>
          <strong>Historia del lote</strong>
          {tas && <Chip tone={tas.deaths_total > 0 ? "danger" : "neutral"}>
            {tas.deaths_total} muerte(s) de {tas.head_shipped} · {tas.rate_pct ?? 0}%
          </Chip>}
        </div>
        <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          Es con lo que se reconstruye qué le pasó al ganado entre la compra y el
          embarque. La mortalidad que se anota acá y en las paradas de viaje es
          la misma cifra: la tasa se calcula de esta historia, no de dos cuentas
          separadas.
        </p>
        <div style={fila}>
          <Sel label="Lote" value={lote} onChange={setLote} disabled={obrando}
            vacio="Elija un lote" opciones={lista.map(l => ({
              v: String(l.id),
              t: `${l.lot_code ?? l.id}${l.head_count ? ` · ${l.head_count} cabezas` : ""}` }))} />
        </div>
      </Card>

      {!lote ? (
        <Empty title="Elija un lote para ver y registrar su historia" />
      ) : hist.error ? (
        <Fallo error={hist.error} que="la historia del lote" onRecargar={hist.recargar} />
      ) : (
        <>
          <Card>
            <strong>Registrar un hecho</strong>
            {cat.error ? (
              <Fallo error={cat.error} que="los catálogos de hechos"
                     onRecargar={cat.recargar} />
            ) : (
              <>
                <div style={{ ...fila, marginTop: 10 }}>
                  <Sel label="Tipo de hecho" value={f.event_kind} disabled={obrando}
                    onChange={v => setF(x => ({ ...x, event_kind: v }))}
                    vacio="Elija el tipo"
                    opciones={cat.datos?.event_kinds ?? []} />
                  <Sel label="Etapa" value={f.stage} disabled={obrando}
                    onChange={v => setF(x => ({ ...x, stage: v }))}
                    vacio="Elija la etapa"
                    hint="Sin valor por omisión: la tasa se reporta por etapa, y una muerte en cuarentena no es una muerte en carretera."
                    opciones={cat.datos?.stages ?? []} />
                  <Txt label="Cabezas" value={f.head_count} disabled={obrando}
                    onChange={v => setF(x => ({ ...x, head_count: v }))}
                    ph="1"
                    hint="Sin separador de miles: 1200, no 1.200." />
                  <Txt label="Cuándo pasó" value={f.occurred_at} disabled={obrando}
                    onChange={v => setF(x => ({ ...x, occurred_at: v }))}
                    ph="2026-12-11 14:30"
                    hint="La hora del hecho, no la del registro. Vacío: hoy." />
                </div>
                <div style={{ ...fila, marginTop: 8 }}>
                  <Txt label="Causa" value={f.cause} disabled={obrando}
                    onChange={v => setF(x => ({ ...x, cause: v }))}
                    ph="Golpe de calor" />
                  <Txt label="Observaciones" value={f.notes} disabled={obrando}
                    onChange={v => setF(x => ({ ...x, notes: v }))} />
                  <Btn variant="primary" disabled={obrando || !listo} onClick={registrar}>
                    Registrar hecho
                  </Btn>
                </div>
                {!listo && (
                  <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--muted)" }}>
                    Falta elegir el tipo y la etapa. El aviso llega antes de
                    intentar, no después.
                  </p>
                )}
              </>
            )}
          </Card>

          {tas && (
            <Card>
              <strong>Mortalidad por etapa</strong>
              {Object.keys(tas.by_stage || {}).length === 0 ? (
                <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
                  Sin muertes registradas. Sobreviven {tas.surviving} de {tas.head_shipped}.
                </p>
              ) : (
                <Table
                  cols={["Etapa", "Cabezas"]}
                  rows={Object.entries(tas.by_stage).map(([e, n]) => [e.replace(/_/g, " "), n])} />
              )}
            </Card>
          )}

          <Card>
            <div style={titulo}>
              <strong>Hechos registrados</strong>
              {d && <Chip>{d.events.length}</Chip>}
            </div>
            {!d || d.events.length === 0 ? (
              <Empty icon="○" title="Sin hechos registrados"
                hint="Un hecho que no se anota no existe para la autoridad que lo pregunte." />
            ) : (
              <Table
                cols={["Cuándo", "Tipo", "Etapa", "Cabezas", "Animal", "Causa", "Quién"]}
                rows={d.events.map(e => [
                  e.occurred_at,
                  String(e.event_kind || "").replace(/_/g, " "),
                  String(e.stage || "").replace(/_/g, " "),
                  e.head_count,
                  e.tag_number ? `${e.tag_number} (${e.tag_kind})` : "todo el lote",
                  e.cause || "—",
                  e.reported_by || "—",
                ])} />
            )}
          </Card>
        </>
      )}
    </div>
  );
}

// ─── La pantalla ────────────────────────────────────────────────────────────


const PESTANAS = [
  { k: "densidad", t: "Densidad", C: Densidad },
  { k: "viaje", t: "Plan de viaje", C: Viaje },
  { k: "alistamiento", t: "Alistamiento", C: Alistamiento },
  { k: "aptitud", t: "Dictamen", C: Aptitud },
  { k: "bitacora", t: "Bitácora de bienestar", C: Bitacora },
  { k: "requisitos", t: "Requisitos sanitarios", C: Requisitos },
  { k: "historia", t: "Historia del lote", C: Historia },
  { k: "expediente", t: "Expediente del lote", C: Expediente },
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
