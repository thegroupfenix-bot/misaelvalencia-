// GOS-163 · La pantalla de tarifas portuarias. Cuatro endpoints sin camino.
//
// QUÉ CUBRE
//
//   POST /tariffs/simulate               calcular sin guardar
//   POST /tariffs/settlements            liquidar
//   POST /tariffs/settlements/:id/approve aprobar la liquidación
//   POST /tariffs/terminals/compare      comparar muelles para una operación
//
// POR QUÉ IMPORTA MÁS QUE UNA PANTALLA DE CATÁLOGO
//
// Esto es PLATA: una liquidación de tarifas portuarias es lo que el terminal le
// cobra a GLV y lo que GLV le repercute al cliente. Hasta hoy el cálculo existía
// y no se podía ejecutar desde ninguna parte, así que el número salía de una
// hoja de cálculo por fuera del sistema y nada quedaba registrado.
//
// TRES DECISIONES, Y LAS TRES SON PARA NO PERDER PLATA EN SILENCIO
//
// 1 · SIMULAR ESTÁ SEPARADO DE LIQUIDAR, Y EN ESE ORDEN. El servidor tiene las
//     dos rutas con el MISMO cálculo: `simulate` no guarda nada y `settlements`
//     guarda. La pantalla obliga a ver el resultado antes de que exista un
//     registro, porque una liquidación equivocada ya guardada hay que anularla
//     y eso deja rastro que alguien tiene que explicar.
//
// 2 · LA MEZCLA DE MONEDAS SE MUESTRA GRANDE Y ANTES DE GUARDAR. El servicio
//     devuelve `total` SOLO de la moneda de la tarifa, más `totals_by_currency`
//     con todas. El defecto que GOS-98 cerró era precisamente este: la ruta
//     descartaba los totales por moneda y una liquidación de 1.840 USD con un
//     renglón de porteo en pesos perdía el millón doscientos mil del porteo.
//
//     La pantalla NO suma monedas distintas. Las muestra una por una: sumarlas
//     exigiría una tasa de cambio que nadie me dio, y un total que mezcla
//     dólares y pesos no es un total.
//
// 3 · EL TOTAL NO SE CALCULA ACÁ. Viene del servidor, renglón por renglón. Dos
//     aritméticas del mismo dinero se separan, y acá separarse significa que lo
//     que se le cobra al cliente no es lo que quedó registrado.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// El importe se muestra con su moneda SIEMPRE, y nunca se suma con otra. Es la
// regla del motor de dinero de este sistema: un número sin moneda no es plata.
const imp = (v, moneda) =>
  `${Number(v ?? 0).toLocaleString("es-CO", { minimumFractionDigits: 2,
                                              maximumFractionDigits: 2 })} ${moneda || ""}`.trim();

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

// ─── El resultado del cálculo, igual para simular y para liquidar ───────────
//
// Un solo componente para las dos cosas a propósito: si la simulación y la
// liquidación mostraran el resultado con dos piezas distintas, el día que una
// cambie la otra se queda atrás y quien simula ve algo que no es lo que se va a
// guardar. Es la misma razón por la que el total viene del servidor.
function Resultado({ r, titulo: t }) {
  if (!r) return null;
  const monedas = Object.entries(r.totals_by_currency || {});

  return (
    <Card tone={r.mixed_currency ? "warn" : "surface"} style={{ marginTop: 12 }}>
      <div style={titulo}>
        <strong>{t}</strong>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {r.quantity_t != null && <Chip mono>{r.quantity_t} t</Chip>}
          {r.storage_days != null && <Chip mono>{r.storage_days} días de almacenaje</Chip>}
        </div>
      </div>

      {/* LOS TOTALES, UNO POR MONEDA. No se suman. */}
      <div style={{ marginTop: 10, display: "flex", gap: 10, flexWrap: "wrap" }}>
        {monedas.length === 0
          ? <Chip mono>{imp(r.total, r.currency)}</Chip>
          : monedas.map(([moneda, importe]) => (
              <Chip key={moneda} mono tone={moneda === r.currency ? "info" : "warn"}>
                {imp(importe, moneda)}
                {moneda === r.currency ? " (moneda de la tarifa)" : ""}
              </Chip>
            ))}
      </div>

      {r.mixed_currency && (
        <p style={{ margin: "10px 0 0", fontSize: 12.5 }}>
          Esta liquidación tiene renglones en <strong>{r.mixed_currency.join(" y ")}</strong>.
          El total de cabecera responde <strong>solo</strong> por {r.currency}.
          Para cobrarla hay que decidir si se factura en cada moneda o se
          convierte con una tasa: el sistema <strong>no</strong> las suma, porque
          sumarlas sin tasa es inventarse una cifra.
        </p>
      )}

      {Array.isArray(r.lines) && r.lines.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <Table head={["#", "Servicio", "Concepto", "Cantidad", "Tarifa", "Importe"]}>
            {r.lines.map(l => (
              <tr key={l.sequence}>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{l.sequence}</td>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{l.service_code}</td>
                <td>{l.concept}
                  {l.detail && (
                    <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{l.detail}</div>
                  )}
                </td>
                <td style={{ fontFamily: "var(--font-mono)" }}>
                  {l.quantity} {l.uom || ""}
                </td>
                <td style={{ fontFamily: "var(--font-mono)" }}>
                  {l.rate_value} {l.rate_type ? `(${l.rate_type})` : ""}
                </td>
                <td style={{ fontFamily: "var(--font-mono)" }}>{imp(l.amount, l.currency)}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </Card>
  );
}

// ─── 1 · Simular y liquidar ─────────────────────────────────────────────────

function Liquidar({ obrando, correr }) {
  const tarifas = useDatos("/tariffs?status=VIGENTE");
  const liquidaciones = useDatos("/tariffs/settlements/list");
  const [f, setF] = useState({ tariff_id: "", quantity_t: "", cif_value: "",
    cif_currency: "USD", trm: "", entry_date: "", exit_date: "",
    client_name: "", operation_ref: "", product: "", lot_ref: "" });
  const [sim, setSim] = useState(null);

  // ─── GOS-191 · LA LLAVE DEL DOBLE CLIC ────────────────────────────────────
  //
  // Liquidar crea un cobro con su consecutivo. Sin llave, dos clics seguidos
  // —o un reintento después de una red lenta— producían DOS liquidaciones del
  // mismo movimiento y dos cobros al cliente por lo mismo.
  //
  // La llave se genera UNA VEZ por formulario, no por clic. Es toda la
  // diferencia: dos envíos del mismo formulario traen la misma llave y el
  // servidor devuelve la liquidación que ya creó; dos liquidaciones distintas
  // traen llaves distintas y son dos cobros.
  //
  // Se renueva al limpiar el formulario después de liquidar, porque desde ahí
  // lo que sigue es una liquidación NUEVA: si se quedara la misma, la segunda
  // operación del día devolvería la primera.
  const [llave, setLlave] = useState(
    () => `liq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  const set = (k) => (v) => { setF(x => ({ ...x, [k]: v })); setSim(null); };

  const lista = tarifas.datos?.tariffs ?? [];
  const hechas = liquidaciones.datos?.settlements ?? [];
  const puede = f.tariff_id && Number(f.quantity_t) > 0;

  const cuerpo = () => ({
    tariff_id: Number(f.tariff_id),
    quantity_t: Number(f.quantity_t),
    cif_value: f.cif_value === "" ? undefined : Number(f.cif_value),
    cif_currency: f.cif_currency || undefined,
    trm: f.trm === "" ? undefined : Number(f.trm),
    entry_date: f.entry_date || undefined,
    exit_date: f.exit_date || undefined,
    client_name: f.client_name.trim() || undefined,
    operation_ref: f.operation_ref.trim() || undefined,
    product: f.product.trim() || undefined,
    lot_ref: f.lot_ref.trim() || undefined,
  });

  return (
    <>
      <Card>
        <div style={titulo}>
          <strong>Liquidar tarifas del terminal</strong>
          <Chip tone="info">{lista.length} tarifas vigentes</Chip>
        </div>
        <Fallo error={tarifas.error} que="las tarifas" onRecargar={tarifas.recargar} />

        <div style={{ ...fila, marginTop: 12 }}>
          <Field label="Tarifa">
            <select style={inputEstilo} value={f.tariff_id} disabled={obrando}
                    onChange={e => set("tariff_id")(e.target.value)}>
              <option value="">
                {lista.length ? "Elija una tarifa vigente…" : "Sin tarifas vigentes"}
              </option>
              {lista.map(t => (
                <option key={t.id} value={t.id}>
                  {t.code} — {t.name} ({t.currency}
                  {t.provider ? `, ${t.provider}` : ""})
                </option>
              ))}
            </select>
          </Field>
          <Txt label="Toneladas" tipo="number" value={f.quantity_t}
               onChange={set("quantity_t")} disabled={obrando} ph="15000" />
          <Txt label="Valor CIF" tipo="number" value={f.cif_value}
               onChange={set("cif_value")} disabled={obrando}
               hint="El almacenaje por décadas se calcula sobre este valor" />
          <Txt label="Moneda del CIF" value={f.cif_currency}
               onChange={set("cif_currency")} disabled={obrando} />
        </div>
        <div style={{ ...fila, marginTop: 8 }}>
          <Txt label="Entrada" tipo="date" value={f.entry_date}
               onChange={set("entry_date")} disabled={obrando} />
          <Txt label="Salida" tipo="date" value={f.exit_date}
               onChange={set("exit_date")} disabled={obrando}
               hint="De las dos sale el almacenaje" />
          <Txt label="TRM" tipo="number" value={f.trm} onChange={set("trm")}
               disabled={obrando} />
          <Txt label="Cliente" value={f.client_name} onChange={set("client_name")}
               disabled={obrando} />
        </div>
        <div style={{ ...fila, marginTop: 8 }}>
          <Txt label="Referencia de operación" value={f.operation_ref}
               onChange={set("operation_ref")} disabled={obrando} />
          <Txt label="Producto" value={f.product} onChange={set("product")}
               disabled={obrando} />
          <Txt label="Lote" value={f.lot_ref} onChange={set("lot_ref")}
               disabled={obrando} />
        </div>

        <div style={{ ...fila, marginTop: 12 }}>
          <Btn disabled={obrando || !puede}
               onClick={() => correr(async () => {
                 const r = await apiFetch("/tariffs/simulate",
                                          { method: "POST", body: cuerpo() });
                 setSim(r);
                 return r;
               }, "Cálculo hecho. No se guardó nada todavía.")}>
            Calcular sin guardar
          </Btn>
          {/* LIQUIDAR SOLO DESPUÉS DE CALCULAR, y es a propósito.
              El servidor acepta liquidar directo, así que esto es una decisión
              de la pantalla y no del servidor: una liquidación equivocada ya
              guardada hay que anularla, y eso deja un rastro que alguien tiene
              que explicar. Ver el número antes cuesta un clic. */}
          <Btn variant="primary" disabled={obrando || !puede || !sim?.ok}
               onClick={() => correr(async () => {
                 const r = await apiFetch("/tariffs/settlements", {
                   method: "POST",
                   body: { ...cuerpo(), idempotency_key: llave } });
                 setSim(null);
                 setF(x => ({ ...x, quantity_t: "", cif_value: "", entry_date: "",
                   exit_date: "", operation_ref: "", lot_ref: "" }));
                 // Llave nueva: lo que sigue es otra liquidación.
                 setLlave(`liq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
                 liquidaciones.recargar();
                 return r;
               }, "Liquidación registrada.")}>
            Liquidar y registrar
          </Btn>
        </div>

        {!puede && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .7 }}>
            La tarifa y las toneladas son obligatorias.
          </p>
        )}
        {puede && !sim?.ok && (
          <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .8 }}>
            Calcule primero. Liquidar sin haber visto el resultado es cómo se
            guarda una cifra que después hay que anular.
          </p>
        )}

        <Resultado r={sim?.ok ? sim : null} titulo="Cálculo — sin guardar" />
      </Card>

      <Card style={{ marginTop: 14 }}>
        <div style={titulo}>
          <strong>Liquidaciones registradas</strong>
          <Chip tone="info">{hechas.length}</Chip>
        </div>
        <Fallo error={liquidaciones.error} que="las liquidaciones"
               onRecargar={liquidaciones.recargar} />

        <div style={{ marginTop: 12 }}>
          {hechas.length === 0
            ? <Empty title="Sin liquidaciones" hint="Las que registre aparecen acá." />
            : hechas.map(s => (
                <Liquidacion key={s.id} s={s} obrando={obrando} correr={correr}
                             onHecho={() => liquidaciones.recargar()} />
              ))}
        </div>
      </Card>
    </>
  );
}

function Liquidacion({ s, obrando, correr, onHecho }) {
  const [abierta, setAbierta] = useState(false);
  const monedas = Object.entries(s.totals_by_currency || {});

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 8,
                  padding: "10px 12px", marginTop: 8 }}>
      <div style={titulo}>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <strong style={{ fontSize: 13.5 }}>{s.settlement_code}</strong>
          <Chip tone={s.status === "APROBADA" ? "ok" : "warn"}>{s.status}</Chip>
          {monedas.length
            ? monedas.map(([m, v]) => (
                <Chip key={m} mono tone={m === s.currency ? "info" : "warn"}>
                  {imp(v, m)}
                </Chip>
              ))
            : <Chip mono>{imp(s.total_amount, s.currency)}</Chip>}
          {s.mixed_currency && (
            <Chip tone="danger">renglones en {s.mixed_currency.join(" y ")}</Chip>
          )}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <Btn onClick={() => setAbierta(!abierta)}>
            {abierta ? "Cerrar" : "Renglones"}
          </Btn>
          {s.status !== "APROBADA" && (
            <Btn variant="primary" disabled={obrando}
                 onClick={() => correr(async () => {
                   const r = await apiFetch(`/tariffs/settlements/${s.id}/approve`,
                                            { method: "POST" });
                   onHecho?.(); return r;
                 }, `Liquidación ${s.settlement_code} aprobada.`)}>
              Aprobar
            </Btn>
          )}
        </div>
      </div>

      <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
        {s.client_name || "sin cliente"} · {s.quantity_t} t
        {s.storage_days != null ? ` · ${s.storage_days} días de almacenaje` : ""}
        {s.entry_date ? ` · entró ${fmtFecha(s.entry_date)}` : ""}
        {s.exit_date ? ` · salió ${fmtFecha(s.exit_date)}` : ""}
      </div>

      {s.mixed_currency && (
        <p style={{ margin: "8px 0 0", fontSize: 12 }}>
          El total de cabecera responde solo por {s.currency}. Los demás
          renglones quedaron guardados en su moneda, y <strong>no</strong> se
          suman sin una tasa.
        </p>
      )}

      {abierta && Array.isArray(s.lines) && (
        <div style={{ marginTop: 10 }}>
          <Table head={["#", "Servicio", "Concepto", "Cantidad", "Importe"]}>
            {s.lines.map(l => (
              <tr key={l.id ?? l.sequence}>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{l.sequence}</td>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{l.service_code}</td>
                <td>{l.concept}</td>
                <td style={{ fontFamily: "var(--font-mono)" }}>{l.quantity} {l.uom || ""}</td>
                <td style={{ fontFamily: "var(--font-mono)" }}>{imp(l.amount, l.currency)}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </div>
  );
}

// ─── 2 · Comparar muelles ───────────────────────────────────────────────────

function Comparar({ obrando, correr }) {
  const terminales = useDatos("/tariffs/terminals");
  const [puerto, setPuerto] = useState("");
  const [pedidos, setPedidos] = useState("");
  const [res, setRes] = useState(null);

  const lista = terminales.datos?.terminals ?? [];
  // Los puertos salen de los terminales que hay, no de una lista a mano: una
  // lista a mano se desincroniza el día que alguien agrega un terminal.
  const puertos = [...new Set(lista.map(t => t.port_code).filter(Boolean))].sort();
  // Y los servicios que se pueden pedir salen de los que los terminales
  // declaran prestar, por lo mismo.
  const servicios = [...new Set(lista.flatMap(t =>
    (t.services || []).map(s => (typeof s === "string" ? s : s.code || s.name))
      .filter(Boolean)))].sort();

  return (
    <Card>
      <div style={titulo}>
        <strong>Comparar muelles para una operación</strong>
        <Chip tone="info">{lista.length} terminales activos</Chip>
      </div>
      <Fallo error={terminales.error} que="los terminales"
             onRecargar={terminales.recargar} />

      <div style={{ ...fila, marginTop: 12 }}>
        <Field label="Puerto">
          <select style={inputEstilo} value={puerto} disabled={obrando}
                  onChange={e => { setPuerto(e.target.value); setRes(null); }}>
            <option value="">Todos</option>
            {puertos.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>
        <Field label="Servicios que la operación necesita"
               hint={servicios.length ? "Separados por coma" : "Los terminales no declaran servicios"}>
          <input style={inputEstilo} value={pedidos} disabled={obrando}
                 placeholder={servicios.slice(0, 3).join(", ")}
                 onChange={e => { setPedidos(e.target.value); setRes(null); }} />
        </Field>
        <Btn variant="primary" disabled={obrando}
             onClick={() => correr(async () => {
               const needed = pedidos.split(",").map(x => x.trim()).filter(Boolean);
               const r = await apiFetch("/tariffs/terminals/compare", { method: "POST",
                 body: { port_code: puerto || null,
                         needed: needed.length ? needed : null } });
               setRes(r);
               return r;
             }, "Comparación lista.")}>
          Comparar
        </Btn>
      </div>

      {res && (
        <div style={{ marginTop: 12 }}>
          {(res.comparison || []).length === 0
            ? <Empty title="Ningún terminal para comparar"
                     hint="Revise el puerto elegido." />
            : (res.comparison || []).map(c => (
                <div key={c.terminal.id} style={{ border: "1px solid var(--line)",
                     borderRadius: 8, padding: "10px 12px", marginTop: 8 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                                flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13.5 }}>{c.terminal.name}</strong>
                    <Chip mono>{c.terminal.code}</Chip>
                    {c.terminal.operator && <Chip>{c.terminal.operator}</Chip>}
                    {c.fully_covered
                      ? <Chip tone="ok">presta todo lo pedido</Chip>
                      : <Chip tone="warn">{(c.gaps || []).length} servicio(s) que no presta</Chip>}
                  </div>
                  {/* El aviso del servidor se muestra TAL CUAL. Si la pantalla
                      lo reescribiera, habría dos textos para la misma
                      advertencia y se separarían. */}
                  {c.warning && (
                    <p style={{ margin: "8px 0 0", fontSize: 12.5 }}>{c.warning}</p>
                  )}
                  {(c.covered || []).length > 0 && (
                    <div style={{ marginTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {c.covered.map(s => (
                        <Chip key={s.code || s.name} tone="ok">{s.name || s.code}</Chip>
                      ))}
                    </div>
                  )}
                </div>
              ))}
        </div>
      )}
    </Card>
  );
}

// ─── La pantalla ────────────────────────────────────────────────────────────

// ─── GOS-455 · El catálogo de tarifas, que no se podía tocar ────────────────
//
// LO QUE ENCONTRÉ, MEDIDO CONTRA LA BASE: la siembra trae DOS tarifas, las dos
// en estado VIGENTE, con dieciséis partidas. Y `POST /tariffs/:id/items` se
// niega a tocar una vigente —«cree una nueva versión»— mientras que ninguna
// pantalla llamaba a `POST /tariffs`. O sea que el catálogo estaba congelado en
// lo que trajo la siembra: el día que un muelle sube su tarifa, no había por
// dónde cargar la nueva, y la simulación con la que se cotiza seguiría usando
// la vieja sin que nada avisara.
//
// La cadena completa existía en el servidor —crear, cargar partidas, aprobar— y
// las tres rutas sin pantalla. Ésta es esa pantalla.
//
// QUIEN CARGA NO PONE EN VIGENCIA. El servidor lo impide con
// SELF_APPROVAL_FORBIDDEN y la pantalla lo DICE antes de que alguien pulse: un
// botón que falla por una regla que no estaba escrita en ninguna parte parece
// un error del sistema.
function Catalogo({ obrando, correr }) {
  const tarifas = useDatos("/tariffs");
  // Los vocabularios se PIDEN, no se copian: el servidor valida contra sus
  // propias listas y una copia acá se desfasaría en silencio el día que entre
  // una clase nueva.
  const vocab = useDatos("/tariffs/service-chain");
  const [abierta, setAbierta] = useState(null);
  const nueva = useAccion({ onHecho: () => tarifas.recargar() });

  const [f, setF] = useState({ code: "", name: "", provider: "", port_code: "",
                               currency: "COP", valid_from: "", valid_until: "",
                               document_ref: "", notes: "" });
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }));
  const completo = f.code.trim() && f.name.trim() && f.provider.trim() && f.valid_from;

  const lista = tarifas.datos?.tariffs ?? [];

  if (tarifas.error) return <Fallo error={tarifas.error} />;

  return (
    <>
      <Card>
        <strong>Cargar una versión nueva de tarifa</strong>
        <p style={{ margin: "6px 0 12px", fontSize: 13 }}>
          Una tarifa vigente no se modifica: se carga una versión nueva, se le
          ponen sus conceptos y otra persona la pone en vigencia. Así queda
          constancia de qué tarifa estaba rigiendo cada día, que es lo que hace
          falta para defender una liquidación vieja.
        </p>
        <div style={{ display: "grid", gap: 9,
                      gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
          <Txt label="Código" value={f.code} onChange={set("code")} disabled={obrando}
               ph="SPRC-2027" hint="Cómo la va a nombrar usted. Obligatorio." />
          <Txt label="Nombre" value={f.name} onChange={set("name")} disabled={obrando}
               ph="Tarifa 2027 Puerto de Cartagena" hint="Obligatorio." />
          <Txt label="Proveedor" value={f.provider} onChange={set("provider")}
               disabled={obrando} ph="Sociedad Portuaria Regional de Cartagena"
               hint="Quién cobra. Obligatorio." />
          <Txt label="Código de puerto" value={f.port_code} onChange={set("port_code")}
               disabled={obrando} ph="COCTG" hint="Opcional." />
          <Txt label="Moneda" value={f.currency} onChange={set("currency")}
               disabled={obrando} ph="COP" hint="COP si se deja vacío." />
          <Txt label="Rige desde" value={f.valid_from} onChange={set("valid_from")}
               disabled={obrando} tipo="date" hint="Obligatorio." />
          <Txt label="Rige hasta" value={f.valid_until} onChange={set("valid_until")}
               disabled={obrando} tipo="date"
               hint="Opcional. Vacío = sin fecha de fin." />
          <Txt label="Documento" value={f.document_ref} onChange={set("document_ref")}
               disabled={obrando} ph="Resolución 014 de 2027"
               hint="Con qué papel se defiende esta tarifa. Opcional." />
        </div>
        <div style={{ marginTop: 10 }}>
          <Btn variant="primary" disabled={obrando || nueva.obrando || !completo}
               onClick={() => nueva.correr(
                 () => apiFetch("/tariffs", { method: "POST", body: {
                   code: f.code.trim(), name: f.name.trim(),
                   provider: f.provider.trim(),
                   port_code: f.port_code.trim() || null,
                   currency: f.currency.trim() || "COP",
                   valid_from: f.valid_from,
                   valid_until: f.valid_until || null,
                   document_ref: f.document_ref.trim() || null,
                   notes: f.notes.trim() || null } })
                   .then(r => { setF({ code: "", name: "", provider: "", port_code: "",
                                       currency: "COP", valid_from: "", valid_until: "",
                                       document_ref: "", notes: "" }); return r; }))}>
            Crear versión en borrador
          </Btn>
          <nueva.Aviso />
        </div>
      </Card>

      <Card style={{ marginTop: 12 }}>
        <strong>Tarifas cargadas</strong>
        <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
          {lista.length === 0
            ? <Empty icon="₵" title="Sin tarifas"
                     hint="Cargue una versión arriba para empezar." />
            : lista.map(t => (
                <div key={t.id} style={{ padding: "9px 12px", borderRadius: 8,
                                         border: "1px solid var(--line)",
                                         background: "var(--surface)" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                                flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13.5 }}>{t.code}</strong>
                    <span style={{ fontSize: 13 }}>{t.name}</span>
                    <Chip tone={t.status === "VIGENTE" ? "ok" : "warn"}>
                      {t.status === "VIGENTE" ? "vigente" : "borrador"}
                    </Chip>
                    <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                      {t.provider} · desde {fmtFecha(t.valid_from)}
                      {t.valid_until ? ` hasta ${fmtFecha(t.valid_until)}` : ""}
                    </span>
                  </div>
                  <div style={{ marginTop: 7 }}>
                    <Btn onClick={() => setAbierta(abierta === t.id ? null : t.id)}>
                      {abierta === t.id ? "Cerrar conceptos" : "Conceptos"}
                    </Btn>
                  </div>
                  {abierta === t.id && (
                    <Conceptos tarifa={t} vocab={vocab.datos}
                               onCambio={() => tarifas.recargar()} />
                  )}
                </div>
              ))}
        </div>
      </Card>
    </>
  );
}

// Los conceptos de una tarifa, y el paso de ponerla en vigencia.
//
// `escalonado` es el caso que el servidor trata aparte: una tarifa escalonada
// SIN escalones la rechaza con BRACKETS_REQUIRED. La pantalla no deja pulsar
// hasta que haya al menos uno, en vez de dejar que falle y explicarlo después.
function Conceptos({ tarifa, vocab, onCambio }) {
  const d = useDatos(`/tariffs/${tarifa.id}`);
  const agregar = useAccion({ onHecho: () => { d.recargar(); onCambio(); } });
  const vigencia = useAccion({ onHecho: () => { d.recargar(); onCambio(); } });

  const clases = vocab?.rate_types ?? [];
  const bases = vocab?.basis_types ?? [];
  const prorrateos = vocab?.prorate_types ?? [];

  const [cpt, setCpt] = useState({ service_code: "", name: "", rate_type: "POR_TONELADA",
                               rate_value: "", uom: "TM", min_charge: "",
                               free_days: "", period_days: "",
                               basis: "PESO_DESCARGADO", prorate: "PERIODO_COMPLETO",
                               notes: "" });
  const [escalones, setEscalones] = useState([]);
  const set = (k) => (v) => setCpt(x => ({ ...x, [k]: v }));

  const vigente = tarifa.status === "VIGENTE";
  const escalonado = cpt.rate_type === "ESCALONADO";
  const items = d.datos?.items ?? [];
  const listo = cpt.name.trim() && (!escalonado || escalones.length > 0);

  const sel = { ...inputEstilo, width: "100%" };

  return (
    <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
      {d.cargando && <span style={{ opacity: 0.6, fontSize: 13 }}>Cargando…</span>}

      {items.length > 0 && (
        <Table head={["Concepto", "Clase", "Valor", "Base", "Período", "Prorrateo"]}>
          {items.map(i => (
            <tr key={i.id}>
              <td>{i.name}</td>
              <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{i.rate_type}</td>
              <td>{i.rate_value == null ? "—" : String(i.rate_value)}</td>
              <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{i.basis}</td>
              <td>{i.period_days == null ? "—"
                    : `${i.period_days} d (${i.free_days ?? 0} libres)`}</td>
              {/* El prorrateo se pinta con color a propósito: es la diferencia
                  entre cobrar un día y cobrar diez, y en una tabla de texto
                  gris pasa desapercibida. */}
              <td>{i.prorate === "PRORRATEADO"
                    ? <Chip tone="ok">prorrateado</Chip>
                    : <Chip tone="warn">período completo</Chip>}</td>
            </tr>
          ))}
        </Table>
      )}
      {!d.cargando && items.length === 0 && (
        <Empty icon="∅" title="Sin conceptos"
               hint="Una tarifa sin conceptos no se puede poner en vigencia ni liquidar nada." />
      )}

      {vigente ? (
        <p style={{ margin: "10px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
          Está <strong>vigente</strong>, así que sus conceptos ya no se tocan.
          Para cambiar algo se carga una versión nueva: si se editara ésta, una
          liquidación vieja dejaría de cuadrar con la tarifa que dice haber
          usado.
        </p>
      ) : (
        <>
          <div style={{ marginTop: 12 }}>
            <strong style={{ fontSize: 13 }}>Agregar un concepto</strong>
            <div style={{ marginTop: 8, display: "grid", gap: 9,
                          gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
              <Txt label="Código de servicio" value={cpt.service_code}
                   onChange={set("service_code")} disabled={agregar.obrando}
                   ph="USO_MUELLE" hint="Opcional." />
              <Txt label="Concepto" value={cpt.name} onChange={set("name")}
                   disabled={agregar.obrando} ph="Uso de instalaciones portuarias"
                   hint="Obligatorio." />

              <Field label="Clase de tarifa"
                     hint="Cómo se calcula. Las ofrece el servidor, no están escritas en la pantalla.">
                <select style={sel} value={cpt.rate_type} disabled={agregar.obrando}
                        onChange={e => set("rate_type")(e.target.value)}>
                  {clases.map(k => <option key={k} value={k}>{k}</option>)}
                </select>
              </Field>

              <Txt label="Valor" value={cpt.rate_value} onChange={set("rate_value")}
                   disabled={agregar.obrando} ph="12.500"
                   hint="Por la unidad de la clase elegida." />
              <Txt label="Unidad" value={cpt.uom} onChange={set("uom")}
                   disabled={agregar.obrando} ph="TM" hint="TM si se deja vacío." />
              <Txt label="Cobro mínimo" value={cpt.min_charge} onChange={set("min_charge")}
                   disabled={agregar.obrando} hint="Opcional." />

              <Field label="Base de cobro"
                     hint="SOBRE QUÉ se cobra. Una base equivocada no da error: da otra cifra.">
                <select style={sel} value={cpt.basis} disabled={agregar.obrando}
                        onChange={e => set("basis")(e.target.value)}>
                  {bases.map(k => <option key={k} value={k}>{k}</option>)}
                </select>
              </Field>

              <Txt label="Días libres" value={cpt.free_days} onChange={set("free_days")}
                   disabled={agregar.obrando} hint="Cuántos no se cobran. 0 si se deja vacío." />
              <Txt label="Días del período" value={cpt.period_days}
                   onChange={set("period_days")} disabled={agregar.obrando}
                   hint="El bloque que se cobra de una. Opcional." />

              <Field label="Prorrateo"
                     hint="La que más pesa: un período de diez días tocado un solo día cuesta DIEZ VECES más con PERIODO_COMPLETO que con PRORRATEADO.">
                <select style={sel} value={cpt.prorate} disabled={agregar.obrando}
                        onChange={e => set("prorate")(e.target.value)}>
                  {prorrateos.map(k => <option key={k} value={k}>{k}</option>)}
                </select>
              </Field>
            </div>

            {escalonado && (
              <div style={{ marginTop: 10 }}>
                <strong style={{ fontSize: 12.5 }}>Escalones</strong>
                <p style={{ margin: "3px 0 7px", fontSize: 12, opacity: 0.8 }}>
                  Una tarifa escalonada sin escalones el servidor la rechaza, y
                  con razón: no habría con qué calcular nada.
                </p>
                {escalones.map((e, i) => (
                  <div key={i} style={{ display: "flex", gap: 7, marginBottom: 6,
                                        flexWrap: "wrap" }}>
                    <input style={{ ...inputEstilo, maxWidth: 110 }} placeholder="desde día"
                           value={e.period_from_day}
                           onChange={ev => setEscalones(xs => xs.map((x, j) =>
                             j === i ? { ...x, period_from_day: ev.target.value } : x))} />
                    <input style={{ ...inputEstilo, maxWidth: 110 }} placeholder="hasta día"
                           value={e.period_to_day}
                           onChange={ev => setEscalones(xs => xs.map((x, j) =>
                             j === i ? { ...x, period_to_day: ev.target.value } : x))} />
                    <input style={{ ...inputEstilo, maxWidth: 130 }} placeholder="valor"
                           value={e.rate_value}
                           onChange={ev => setEscalones(xs => xs.map((x, j) =>
                             j === i ? { ...x, rate_value: ev.target.value } : x))} />
                    <Btn variant="ghost"
                         onClick={() => setEscalones(xs => xs.filter((_, j) => j !== i))}>
                      Quitar
                    </Btn>
                  </div>
                ))}
                <Btn onClick={() => setEscalones(xs => [...xs,
                  { period_from_day: "", period_to_day: "", rate_value: "" }])}>
                  Agregar escalón
                </Btn>
              </div>
            )}

            <div style={{ marginTop: 10 }}>
              <Btn variant="primary" disabled={agregar.obrando || !listo}
                   onClick={() => agregar.correr(
                     () => apiFetch(`/tariffs/${tarifa.id}/items`, { method: "POST",
                       body: { ...cpt,
                               service_code: cpt.service_code.trim() || null,
                               name: cpt.name.trim(),
                               notes: cpt.notes.trim() || null,
                               brackets: escalonado ? escalones : [] } })
                       .then(r => { setEscalones([]);
                                    setCpt(x => ({ ...x, service_code: "", name: "",
                                                 rate_value: "", min_charge: "" }));
                                    return r; }))}>
                Agregar concepto
              </Btn>
              <agregar.Aviso />
            </div>
          </div>

          <div style={{ marginTop: 14, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
            <strong style={{ fontSize: 13 }}>Poner en vigencia</strong>
            <p style={{ margin: "4px 0 8px", fontSize: 12.5, opacity: 0.85 }}>
              <strong>Quien cargó la tarifa no la pone en vigencia.</strong> El
              servidor lo impide, y no es trámite: es lo que evita que una
              persona sola decida qué le cobra el puerto al grupo. Si usted la
              cargó, pídaselo a otra persona.
            </p>
            <Btn variant="primary"
                 disabled={vigencia.obrando || items.length === 0}
                 onClick={() => vigencia.correr(
                   () => apiFetch(`/tariffs/${tarifa.id}/approve`, { method: "POST" }))}>
              Poner en vigencia
            </Btn>
            {items.length === 0 && (
              <span style={{ marginLeft: 9, fontSize: 12.5, color: "var(--muted)" }}>
                Cargue al menos un concepto primero.
              </span>
            )}
            <vigencia.Aviso />
          </div>
        </>
      )}
    </div>
  );
}

const PESTANAS = [
  { k: "liquidar", t: "Liquidar", C: Liquidar },
  { k: "comparar", t: "Comparar muelles", C: Comparar },
  // GOS-455 · El catálogo: cargar una versión, ponerle conceptos y
  // ponerla en vigencia. Va al final porque liquidar es lo de todos los
  // días y cargar una tarifa nueva pasa una vez al año.
  { k: "catalogo", t: "Catálogo de tarifas", C: Catalogo },
];

export function Tarifas() {
  const [cual, setCual] = useState("liquidar");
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

export default Tarifas;
