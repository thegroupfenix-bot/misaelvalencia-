// GOS-172 · La pantalla de exportación de carne. Tres endpoints sin camino.
//
// QUÉ CUBRE
//
//   POST /meat-export/certificates  cargar el certificado de un lote
//   POST /meat-export/evaluate      verificar el embarque antes de salir
//   POST /meat-export/release       liberar el embarque
//
// LA DECISIÓN QUE DEFINE ESTA PANTALLA: LOS DOS «NO» DE LA LIBERACIÓN
//
// `release` puede contestar «no» por dos razones completamente distintas, y el
// servidor las distingue con dos códigos:
//
//   EMBARQUE_BLOQUEADO       falta un certificado, o hay una incompatibilidad
//   la segregación de funciones  quien cargó el certificado no puede liberar
//
// Confundirlas manda a buscar el error en el sitio equivocado. En el primer
// caso hay que conseguir un papel; en el segundo hay que llamar a OTRA PERSONA,
// y ningún papel lo arregla.
//
// Así que la pantalla las pinta distinto y lo dice con esas palabras. Es la
// diferencia entre «falta algo» y «no es usted».
//
// POR QUÉ `evaluate` MUESTRA TODOS LOS BLOQUEOS A LA VEZ
//
// El servidor devuelve 200 con `ok: false` y la LISTA completa, a propósito —su
// comentario lo dice: «quien pregunta necesita ver todos los bloqueos a la vez,
// no el primero que aparezca»—. Un embarque al que le faltan tres papeles se
// resuelve una vez, no en tres viajes.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const ESPECIES = ["BOVINO", "BUFALINO", "OVINO", "CAPRINO", "PORCINO", "POLLO"];
const TERMICO = ["CONGELADO", "REFRIGERADO"];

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

// Una llamada cuyo «no» es parte de la respuesta. Los códigos esperados se
// declaran: si viene otro, se vuelve a lanzar, porque tragarse todos los
// errores es cómo una pantalla acaba diciendo «bloqueado» cuando el servidor
// está caído. `e.body` lo trae el cliente desde GOS-171.
async function preguntar(ruta, cuerpo, esperados) {
  try {
    return await apiFetch(ruta, { method: "POST", body: cuerpo });
  } catch (e) {
    const cuerpoError = e?.body ?? null;
    const codigo = cuerpoError?.error ?? null;
    if (cuerpoError && (esperados.includes(codigo) || esperados.includes("*"))) {
      return { ...cuerpoError, ok: false };
    }
    throw e;
  }
}

// ─── El veredicto del embarque, igual para evaluar y para liberar ───────────
//
// Un solo componente a propósito: si evaluar y liberar mostraran el resultado
// con dos piezas distintas, el día que una cambie la otra se queda atrás y
// quien evalúa vería algo que no es lo que la liberación va a decidir.
function Veredicto({ r, liberado }) {
  if (!r) return null;
  const bloqueos = r.blocking ?? [];
  const avisos = r.warnings ?? [];

  return (
    <Card tone={liberado ? "ok" : bloqueos.length ? "danger" : avisos.length ? "warn" : "ok"}
          style={{ marginTop: 12 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        {liberado && <Chip tone="ok">embarque liberado</Chip>}
        {/* Un superusuario SÍ puede liberar lo que él mismo certificó, y queda
            registrado en la bitácora. Mostrarlo es lo mínimo: quien lo hace
            tiene que ver que quedó anotado, no enterarse en una auditoría. */}
        {liberado && r.sod_override && (
          <Chip tone="warn">liberado por {r.sod_override} sobre su propio certificado</Chip>
        )}
        {r.destination && <Chip mono>{r.destination}</Chip>}
        {r.species && <Chip>{r.species}</Chip>}
        {r.thermal && <Chip>{r.thermal}</Chip>}
        {r.product?.name && <Chip>{r.product.name}</Chip>}
        {r.lot_code && <Chip mono>lote {r.lot_code}</Chip>}
        {r.plant_code && <Chip mono>planta {r.plant_code}</Chip>}
      </div>

      {/* TODOS los bloqueos, no el primero. */}
      {bloqueos.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <strong>{bloqueos.length} bloqueo(s) — el embarque no sale:</strong>
          <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 12.5 }}>
            {bloqueos.map((b, i) => (
              <li key={b.code || i} style={{ marginBottom: 4 }}>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}>
                  {b.code}
                </span>{" "}
                {b.detail}
              </li>
            ))}
          </ul>
        </div>
      )}

      {avisos.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <strong>{avisos.length} aviso(s) — no detienen el embarque:</strong>
          <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 12.5 }}>
            {avisos.map((w, i) => (
              <li key={w.code || i} style={{ marginBottom: 4 }}>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}>
                  {w.code}
                </span>{" "}
                {w.detail}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* LO QUE EL DESTINO EXIGE, con su procedencia. `verified` dice si el
          requisito está confirmado contra el texto oficial del país: uno sin
          verificar presentado como regla dura es peor que no tenerlo. */}
      {Array.isArray(r.requirements) && r.requirements.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <Table head={["Esquema", "Nombre", "Clase", "Ata en", "Obligatorio", "Fuente"]}>
            {r.requirements.map(q => (
              <tr key={`${q.scheme}-${q.binds_at}`}>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{q.scheme}</td>
                <td>{q.name}</td>
                <td><Chip>{q.kind}</Chip></td>
                <td><Chip mono>{q.binds_at}</Chip></td>
                <td>{q.mandatory
                  ? <Chip tone="danger">obligatorio</Chip>
                  : <Chip>opcional</Chip>}</td>
                <td>{q.verified
                  ? <Chip tone="ok">verificada</Chip>
                  : <Chip tone="warn">sin verificar</Chip>}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </Card>
  );
}

// ─── 1 · Verificar y liberar ────────────────────────────────────────────────

function Embarque({ obrando, correr }) {
  const productos = useDatos("/meat-export/catalog");
  const [f, setF] = useState({ destination: "", species: "BOVINO",
    thermal: "CONGELADO", productCode: "", plantCode: "", lotCode: "",
    transitDays: "", marbling: "" });
  const [r, setR] = useState(null);
  const [liberado, setLiberado] = useState(false);
  const [sod, setSod] = useState(null);
  const set = (k) => (v) => {
    setF(x => ({ ...x, [k]: v })); setR(null); setLiberado(false); setSod(null);
  };

  const lista = productos.datos?.products ?? [];
  const puede = f.destination.trim() && f.species;

  const cuerpo = () => ({
    destination: f.destination.trim().toUpperCase(),
    species: f.species, thermal: f.thermal,
    productCode: f.productCode || null,
    plantCode: f.plantCode.trim() || null,
    lotCode: f.lotCode.trim() || null,
    transitDays: f.transitDays === "" ? null : Number(f.transitDays),
    marbling: f.marbling === "" ? null : Number(f.marbling),
  });

  return (
    <Card>
      <div style={titulo}>
        <strong>Verificar el embarque</strong>
        {r && !liberado && (
          <Chip tone={r.ok ? "ok" : "danger"}>
            {r.ok ? "sin bloqueos" : `${(r.blocking || []).length} bloqueo(s)`}
          </Chip>
        )}
      </div>
      <Fallo error={productos.error} que="el catálogo de productos"
             onRecargar={productos.recargar} />
      <p style={{ margin: "6px 0 0", fontSize: 12.5, opacity: .8 }}>
        Verificar no guarda nada y muestra <strong>todos</strong> los bloqueos a
        la vez: un embarque al que le faltan tres papeles se resuelve una vez, no
        en tres viajes.
      </p>

      <div style={{ ...fila, marginTop: 12 }}>
        <Txt label="País de destino" value={f.destination}
             onChange={set("destination")} disabled={obrando} ph="CN, CL, PE…" />
        <Sel label="Especie" value={f.species} onChange={set("species")}
             opciones={ESPECIES} disabled={obrando} />
        <Sel label="Estado térmico" value={f.thermal} onChange={set("thermal")}
             opciones={TERMICO} disabled={obrando} />
        <Field label="Producto" hint="Opcional: acota la verificación">
          <select style={inputEstilo} value={f.productCode} disabled={obrando}
                  onChange={e => set("productCode")(e.target.value)}>
            <option value="">Sin producto concreto</option>
            {lista.map(p => (
              <option key={p.code} value={p.code}>
                {p.name_es} ({p.code})
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div style={{ ...fila, marginTop: 10 }}>
        <Txt label="Planta" value={f.plantCode} onChange={set("plantCode")}
             disabled={obrando}
             hint="Varios destinos exigen registro de la planta" />
        <Txt label="Lote" value={f.lotCode} onChange={set("lotCode")}
             disabled={obrando}
             hint="Los certificados por lote se buscan con esto" />
        <Txt label="Días de tránsito" tipo="number" value={f.transitDays}
             onChange={set("transitDays")} disabled={obrando}
             hint="Se compara con la vida útil" />
        <Txt label="Grado de marmoleo" tipo="number" value={f.marbling}
             onChange={set("marbling")} disabled={obrando}
             hint="Solo para líneas wagyu" />
      </div>

      <div style={{ ...fila, marginTop: 12 }}>
        <Btn disabled={obrando || !puede}
             onClick={() => correr(async () => {
               const res = await preguntar("/meat-export/evaluate", cuerpo(),
                 ["DESTINO_REQUERIDO", "ESPECIE_DESCONOCIDA",
                  "ESTADO_TERMICO_INVALIDO", "PRODUCTO_DESCONOCIDO"]);
               setR(res); setLiberado(false); setSod(null);
               return { ...res, aviso: res.ok === false && res.blocking
                 ? `${res.blocking.length} bloqueo(s): el embarque no sale así.`
                 : res.ok ? "Sin bloqueos." : undefined };
             }, "Embarque verificado.")}>
          Verificar
        </Btn>
        {/* LIBERAR SOLO DESPUÉS DE VERIFICAR, y es decisión de la pantalla: el
            servidor acepta liberar directo. Liberar sin haber visto los
            bloqueos deja un rechazo en la bitácora que alguien tiene que
            explicar, y la verificación cuesta un clic. */}
        <Btn variant="primary" disabled={obrando || !puede || !r?.ok}
             onClick={() => correr(async () => {
               const res = await preguntar("/meat-export/release", cuerpo(), ["*"]);
               // LA RAMIFICACIÓN VA POR EL CÓDIGO EXACTO, no por descarte.
               //
               // Mi primera versión trataba como segregación TODO lo que no
               // fuera `EMBARQUE_BLOQUEADO`, así que un error de dato —un
               // destino que no existe, una especie desconocida— habría caído
               // en la tarjeta que dice «usted cargó el certificado de este
               // lote». Habría mandado a buscar otra persona cuando lo que
               // había que corregir era una casilla.
               if (res.ok) { setR(res); setLiberado(true); setSod(null); }
               else if (res.error === "CERTIFICA_Y_LIBERA") {
                 // Este «no» va aparte porque NO se arregla con un papel: se
                 // arregla llamando a otra persona.
                 setSod(res); setLiberado(false);
               } else {
                 setR(res); setLiberado(false); setSod(null);
               }
               return { ...res, aviso: res.ok
                 ? (res.sod_override
                     ? "Embarque liberado. Queda registrado que lo liberó quien " +
                       "cargó el certificado, por su nivel de superusuario."
                     : "Embarque liberado.")
                 : res.error === "CERTIFICA_Y_LIBERA"
                   ? "No puede liberar este embarque usted: lo certificó usted."
                   : res.error === "EMBARQUE_BLOQUEADO"
                     ? "El embarque sigue bloqueado: no se liberó."
                     : undefined };
             }, "Liberación procesada.")}>
          Liberar
        </Btn>
      </div>

      {!puede && (
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
          El país de destino es obligatorio: sin él no hay certificación que
          verificar.
        </p>
      )}
      {puede && !r && (
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
          Verifique primero. Liberar sin haber visto los bloqueos deja un
          rechazo en la bitácora que alguien tiene que explicar.
        </p>
      )}

      {/* ─── EL «NO» DE LA SEGREGACIÓN, Y ES OTRO PROBLEMA ────────────────── */}
      {sod && (
        <Card tone="danger" style={{ marginTop: 12 }}>
          <strong>No es el embarque: es quién lo libera.</strong>
          <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>
            Usted cargó el certificado de este lote, así que no puede liberarlo.
            Esto <strong>no se arregla con un papel</strong>: lo tiene que
            liberar otra persona. Quien certifica y libera a la vez puede dar por
            bueno su propio trabajo, y eso es exactamente lo que un auditor
            externo va a mirar.
          </p>
          {Array.isArray(sod.schemes) && sod.schemes.length > 0 && (
            <div style={{ marginTop: 10, display: "flex", gap: 6, flexWrap: "wrap" }}>
              {sod.schemes.map(e => <Chip key={e} mono tone="danger">{e}</Chip>)}
            </div>
          )}
          {sod.detail && (
            <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>{sod.detail}</p>
          )}
        </Card>
      )}

      {/* Un error de dato —destino que no existe, especie desconocida— es otra
          cosa distinta de los dos anteriores: se arregla en el formulario. */}
      {r && r.ok === false && !r.blocking && (
        <Card tone="warn" style={{ marginTop: 12 }}>
          <strong>{r.error}</strong>
          {r.detail && <p style={{ margin: "6px 0 0", fontSize: 12.5 }}>{r.detail}</p>}
          {Array.isArray(r.valid) && (
            <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>
              Valores válidos: {r.valid.join(", ")}
            </p>
          )}
        </Card>
      )}

      <Veredicto r={r && (r.ok || r.blocking) ? r : null} liberado={liberado} />
    </Card>
  );
}

// ─── 2 · Cargar un certificado ──────────────────────────────────────────────

function Certificado({ obrando, correr }) {
  const esquemas = useDatos("/meat-export/schemes");
  const entes = useDatos("/meat-export/bodies");
  const [f, setF] = useState({ lotCode: "", scheme: "", bodyCode: "",
    certificateNumber: "", issuedAt: "", validUntil: "", plantCode: "",
    species: "", quantityKg: "", marblingScale: "", marblingGrade: "" });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));

  const listaEsq = esquemas.datos?.schemes ?? [];
  const listaEntes = entes.datos?.bodies ?? [];
  // Los entes se acotan al esquema elegido: ofrecer un ente de otro esquema es
  // ofrecer una combinación que el servidor va a rechazar.
  const entesDelEsquema = f.scheme
    ? listaEntes.filter(b => b.scheme_code === f.scheme)
    : listaEntes;
  const puede = f.lotCode.trim() && f.scheme;

  const [delLote, setDelLote] = useState("");
  const cargados = useDatos(delLote
    ? `/meat-export/lots/${encodeURIComponent(delLote)}/certificates` : null);

  return (
    <>
      <Card>
        <div style={titulo}>
          <strong>Cargar un certificado del lote</strong>
          <Chip tone="info">{listaEsq.length} esquemas</Chip>
        </div>
        <Fallo error={esquemas.error || entes.error} que="los esquemas"
               onRecargar={() => { esquemas.recargar(); entes.recargar(); }} />

        <div style={{ ...fila, marginTop: 12 }}>
          <Txt label="Lote" value={f.lotCode} onChange={set("lotCode")}
               disabled={obrando} ph="LOTE-2026-001" />
          <Field label="Esquema">
            <select style={inputEstilo} value={f.scheme} disabled={obrando}
                    onChange={e => setF(x => ({ ...x, scheme: e.target.value,
                                                bodyCode: "" }))}>
              <option value="">Elija el esquema…</option>
              {listaEsq.map(s => (
                <option key={s.scheme_code} value={s.scheme_code}>
                  {s.name} ({s.scheme_code}) — ata en {s.binds_at}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Ente certificador"
                 hint={f.scheme ? "Solo los del esquema elegido" : "Elija el esquema primero"}>
            <select style={inputEstilo} value={f.bodyCode} disabled={obrando || !f.scheme}
                    onChange={e => set("bodyCode")(e.target.value)}>
              <option value="">
                {entesDelEsquema.length ? "Elija el ente…" : "Sin entes para ese esquema"}
              </option>
              {entesDelEsquema.map(b => (
                <option key={b.body_code} value={b.body_code}>
                  {b.name} ({b.body_code}){b.country ? ` — ${b.country}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Txt label="Número del certificado" value={f.certificateNumber}
               onChange={set("certificateNumber")} disabled={obrando} />
        </div>
        <div style={{ ...fila, marginTop: 10 }}>
          <Txt label="Expedido" tipo="date" value={f.issuedAt}
               onChange={set("issuedAt")} disabled={obrando} />
          <Txt label="Vigente hasta" tipo="date" value={f.validUntil}
               onChange={set("validUntil")} disabled={obrando}
               hint="Sin esto no se puede avisar del vencimiento" />
          <Txt label="Planta" value={f.plantCode} onChange={set("plantCode")}
               disabled={obrando} />
          <Sel label="Especie" value={f.species} onChange={set("species")}
               opciones={ESPECIES} vacio="Sin especificar" disabled={obrando} />
          <Txt label="Kilos" tipo="number" value={f.quantityKg}
               onChange={set("quantityKg")} disabled={obrando} />
        </div>
        <div style={{ ...fila, marginTop: 10 }}>
          <Txt label="Escala de marmoleo" value={f.marblingScale}
               onChange={set("marblingScale")} disabled={obrando}
               ph="BMS" hint="Solo líneas wagyu" />
          <Txt label="Grado" value={f.marblingGrade}
               onChange={set("marblingGrade")} disabled={obrando} />
          <Btn variant="primary" disabled={obrando || !puede}
               onClick={() => correr(async () => {
                 const r = await apiFetch("/meat-export/certificates",
                   { method: "POST", body: {
                     lotCode: f.lotCode.trim(), scheme: f.scheme,
                     bodyCode: f.bodyCode || null,
                     certificateNumber: f.certificateNumber.trim() || null,
                     issuedAt: f.issuedAt || null,
                     validUntil: f.validUntil || null,
                     plantCode: f.plantCode.trim() || null,
                     species: f.species || null,
                     quantityKg: f.quantityKg === "" ? null : Number(f.quantityKg),
                     marblingScale: f.marblingScale.trim() || null,
                     marblingGrade: f.marblingGrade.trim() || null } });
                 setDelLote(f.lotCode.trim());
                 cargados.recargar();
                 return r;
               }, "Certificado cargado.")}>
            Cargar
          </Btn>
        </div>

        {!puede && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .75 }}>
            El lote y el esquema son obligatorios.
          </p>
        )}
        {/* La segregación, dicha al cargar y no al liberar: enterarse de que no
            se puede liberar justo cuando hay que liberar es tarde. */}
        <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
          Quien carga el certificado <strong>no</strong> podrá liberar este
          embarque: la liberación la hace otra persona. Es la segregación que un
          auditor externo va a mirar.
        </p>
      </Card>

      <Card style={{ marginTop: 14 }}>
        <div style={titulo}>
          <strong>Certificados de un lote</strong>
        </div>
        <div style={{ ...fila, marginTop: 10 }}>
          <Txt label="Lote" value={delLote} onChange={setDelLote} disabled={obrando}
               ph="LOTE-2026-001" />
          <Btn disabled={obrando || !delLote.trim()}
               onClick={() => cargados.recargar()}>Consultar</Btn>
        </div>
        <Fallo error={cargados.error} que="los certificados del lote"
               onRecargar={cargados.recargar} />
        <div style={{ marginTop: 12 }}>
          {!delLote
            ? <Empty title="Escriba un lote" />
            : (cargados.datos?.certificates ?? []).length === 0
              ? <Empty title="Sin certificados en este lote" />
              : <Table head={["Esquema", "Ente", "Número", "Expedido", "Vigente hasta",
                              "Estado"]}>
                  {(cargados.datos?.certificates ?? []).map(c => (
                    <tr key={c.id}>
                      <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                        {c.scheme_code}
                      </td>
                      <td>{c.body_code || "—"}</td>
                      <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
                        {c.certificate_number || "—"}
                      </td>
                      <td>{fmtFecha(c.issued_at)}</td>
                      <td>{c.valid_until
                        ? fmtFecha(c.valid_until)
                        : <span style={{ opacity: .6, fontSize: 12 }}>sin vigencia</span>}</td>
                      <td><Chip tone={c.status === "VIGENTE" ? "ok" : "warn"}>
                        {c.status}
                      </Chip></td>
                    </tr>
                  ))}
                </Table>}
        </div>
      </Card>
    </>
  );
}

// ─── La pantalla ────────────────────────────────────────────────────────────

const PESTANAS = [
  { k: "embarque", t: "Verificar y liberar", C: Embarque },
  { k: "certificado", t: "Certificados", C: Certificado },
];

export function ExportacionCarne() {
  const [cual, setCual] = useState("embarque");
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

export default ExportacionCarne;
