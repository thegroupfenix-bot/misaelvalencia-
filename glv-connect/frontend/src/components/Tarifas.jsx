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

const PESTANAS = [
  { k: "liquidar", t: "Liquidar", C: Liquidar },
  { k: "comparar", t: "Comparar muelles", C: Comparar },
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
