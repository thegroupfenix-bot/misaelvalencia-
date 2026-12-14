// GOS-174 · Las dos herramientas de agro que no tenían camino.
//
// QUÉ CUBRE
//
//   POST /agro/price-by-presentation   pasar un precio por tonelada a saco
//   POST /agro/check-specs             comparar el análisis de un lote contra
//                                      la especificación del producto
//
// LO QUE LA PANTALLA TIENE QUE DECIR Y EL SERVICIO NO DICE
//
// 1 · «CONFORME» SIN HABER COMPARADO NADA. `checkSpecs` de un producto sin
//     especificación declarada devuelve `conforms: true, checked: 0`. Leído de
//     corrido eso es un lote aprobado; lo que pasó de verdad es que no había
//     contra qué compararlo. Hoy 24 de los 27 productos están así: solo tres
//     tienen especificación.
//
//     Un análisis fuera de especificación es un rechazo en puerto, no una
//     observación. Así que la pantalla NO pinta verde con cero parámetros
//     comparados: lo pinta como lo que es —«no hay especificación declarada
//     para este producto»— y dice que eso no es una aprobación.
//
// 2 · SIN_DATO NO ES CONFORME. El servicio marca cada parámetro que el análisis
//     no trae como `SIN_DATO`, y esos NO cuentan para `conforms`. O sea que un
//     análisis que trae un solo parámetro de cinco puede volver «conforme».
//     La pantalla cuenta cuántos quedaron sin dato y lo dice sobre el resultado,
//     porque el resultado por sí solo induce a cerrar el lote.
//
// 3 · EL PRECIO POR PRESENTACIÓN NO INCLUYE EL COSTO DE ENSACAR. La función
//     hace precio × kg ÷ 1000 y nada más: no suma `packaging_cost`, no aplica
//     `process_loss_pct` ni descuenta `tare_kg`, y en el catálogo
//     `packaging_cost` está en null en las cuatro presentaciones. Así que hoy
//     el kilo en saco de 50 vale lo mismo que el kilo a granel.
//
//     No lo sumo yo: cuánto cuesta ensacar y quién lo absorbe es una decisión
//     del dueño, y un costo inventado por mí entraría a una cotización. La
//     pantalla muestra los tres campos del catálogo al lado del resultado y
//     dice, con esas palabras, que el precio no los incluye.
//
// 4 · UNA PRESENTACIÓN INSERVIBLE RESPONDE 200. Con `kg_per_unit` en 0 o nulo
//     el servicio devuelve `null`, y el ayudante de respuesta convierte eso en
//     `{ ok: true, result: null }`: éxito con las manos vacías. La pantalla no
//     pinta «precio: —» sobre un 200; detecta que no vino precio y lo dice.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos, fmtNum, fmtFecha } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// Los cuatro estados que devuelve el servicio por parámetro. Escritos aquí
// para no repetir el literal en tres sitios, y porque `SIN_DATO` tiene que
// verse distinto de los otros dos: no es un veredicto, es una ausencia.
const ESTADO = {
  CONFORME: { tono: "ok", texto: "conforme" },
  FUERA_DE_ESPECIFICACION: { tono: "danger", texto: "fuera de especificación" },
  SIN_DATO: { tono: "warn", texto: "sin dato" },
};

function Precio({ presentaciones }) {
  const [porTonelada, setPorTonelada] = useState("");
  const [codigo, setCodigo] = useState("");
  const [res, setRes] = useState(null);
  const { obrando, correr, Aviso } = useAccion();

  const elegida = presentaciones.find(p => p.code === codigo) || null;

  async function calcular() {
    setRes(null);
    await correr(async () => {
      // Se manda la fila completa del catálogo porque el servicio pide el
      // objeto `presentation`, no un id. Los kg salen del catálogo, no de un
      // número tecleado: un kilo por bulto escrito a mano es el camino para
      // cotizar un saco de 50 como si fuera de 5.
      const r = await apiFetch("/agro/price-by-presentation", {
        method: "POST",
        body: { pricePerTonne: Number(porTonelada), presentation: elegida },
      });
      setRes(r);
      return r;
      // El texto de éxito no es decorativo: sin él `useAccion` pinta una
      // tarjeta verde vacía, que dice «salió bien» sin decir qué salió.
    }, "Precio calculado.");
  }

  // GOS-336 · Antes esto era «`result: null` dentro de un 200: el servicio no
  // pudo con la presentación», y la pantalla tenía que deducirlo de la ausencia
  // del campo porque el código de estado decía 200. Ahora el servidor responde
  // 400 con `PRESENTACION_INSERVIBLE` y la frase que nombra el dato que falta,
  // así que `useAccion` la pinta sola.
  //
  // La tarjeta se queda como RED, no como camino principal: si mañana otra
  // rama vuelve a devolver un éxito sin precio, el usuario tiene que verlo en
  // vez de quedarse mirando una tarjeta en blanco.
  const sinPrecio = res && res.price_per_unit === undefined;

  return (
    <Card>
      <strong>Precio por presentación</strong>
      <p style={{ margin: "6px 0 12px", fontSize: 13, color: "var(--muted)" }}>
        Pasa un precio por tonelada al precio del bulto. Los kilos por unidad
        salen del catálogo de presentaciones.
      </p>

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
        <Field label="Precio por tonelada">
          <input inputMode="decimal" style={inputEstilo} value={porTonelada}
            onChange={e => setPorTonelada(e.target.value)} />
        </Field>
        <Field label="Presentación"
          hint={elegida ? `${fmtNum(elegida.kg_per_unit)} kg por unidad` : "del catálogo"}>
          <select style={inputEstilo} value={codigo}
            onChange={e => { setCodigo(e.target.value); setRes(null); }}>
            <option value="">— elegir —</option>
            {presentaciones.map(p => (
              <option key={p.code} value={p.code}>{p.name}</option>
            ))}
          </select>
        </Field>
      </div>

      <div style={{ marginTop: 12 }}>
        <Btn variant="primary" onClick={calcular}
          disabled={obrando || !elegida || !porTonelada}>
          {obrando ? "Calculando…" : "Calcular"}
        </Btn>
      </div>
      <Aviso />

      {sinPrecio && (
        <Card tone="danger" compact style={{ marginTop: 12 }}>
          <strong>El servidor respondió sin precio.</strong> Pasa cuando la
          presentación no tiene kilos por unidad utilizables. No es un precio de
          cero: es que no se calculó nada.
        </Card>
      )}

      {res && !sinPrecio && (
        <div style={{ marginTop: 12 }}>
          <Table head={["Concepto", "Valor"]}>
            <tr><td>Presentación</td><td>{res.presentation}</td></tr>
            {/* GOS-289 · De dónde salieron los kilos. El servidor ahora lee la
                presentación del catálogo cuando le llega el id, y antes creía
                lo que viniera en el cuerpo de la petición: con 1 kg por unidad
                en vez de 50, el precio del bulto salía cincuenta veces menor.
                Un precio que no está respaldado por el catálogo se puede seguir
                calculando —hay quien lo necesita— pero se ve que no lo está. */}
            <tr><td>Kg por unidad</td><td>{fmtNum(res.kg_per_unit)}
              {res.fuente === "catalogo"
                ? <span style={{ color: "var(--muted)", fontSize: 12 }}> · del catálogo</span>
                : <span style={{ color: "#92400e", fontSize: 12 }}> · NO verificado contra el catálogo</span>}
            </td></tr>
            <tr><td>Unidades por tonelada</td><td>{fmtNum(res.units_per_tonne)}</td></tr>
            <tr><td>Precio por tonelada</td><td>{fmtNum(res.price_per_tonne)}</td></tr>
            <tr>
              <td><strong>Precio por unidad</strong></td>
              <td><strong>{fmtNum(res.price_per_unit)}</strong></td>
            </tr>
          </Table>

          {elegida && (
            <Card tone="warn" compact style={{ marginTop: 10 }}>
              <strong>Este precio no incluye el costo de ensacar.</strong> Es el
              precio por tonelada repartido entre los kilos del bulto, y nada
              más. El catálogo guarda tres cifras que el cálculo no usa:
              <ul style={{ margin: "6px 0 0 18px", padding: 0, fontSize: 12.5 }}>
                <li>
                  costo de empaque:{" "}
                  {elegida.packaging_cost == null
                    ? <Chip tone="warn" mono>sin configurar</Chip>
                    : <>{fmtNum(elegida.packaging_cost)} {elegida.cost_currency}</>}
                </li>
                <li>merma de proceso: {fmtNum(elegida.process_loss_pct)} %</li>
                <li>tara: {fmtNum(elegida.tare_kg)} kg</li>
              </ul>
            </Card>
          )}
        </div>
      )}
    </Card>
  );
}

function Especificaciones({ productos }) {
  const [productId, setProductId] = useState("");
  const [lineas, setLineas] = useState([{ parameter: "", value: "" }]);
  const [res, setRes] = useState(null);
  const { obrando, correr, Aviso } = useAccion();

  function cambiar(i, campo, v) {
    setLineas(ls => ls.map((l, j) => j === i ? { ...l, [campo]: v } : l));
  }

  async function comparar() {
    setRes(null);
    await correr(async () => {
      // El análisis va como objeto `{ parámetro: valor }`, que es lo que el
      // servicio busca por nombre de parámetro. Un nombre que no esté en la
      // especificación simplemente no se compara: no es un error, y por eso la
      // pantalla muestra abajo cuántos parámetros se compararon de verdad.
      const analysis = {};
      for (const l of lineas) {
        if (l.parameter.trim() === "" || l.value === "") continue;
        analysis[l.parameter.trim()] = Number(l.value);
      }
      const r = await apiFetch("/agro/check-specs", {
        method: "POST",
        body: { productId: Number(productId), analysis },
      });
      setRes(r);
      return r;
    }, "Comparación hecha.");
  }

  const sinEspecificacion = res && res.checked === 0 && (res.results ?? []).length === 0;
  const sinDato = (res?.results ?? []).filter(r => r.status === "SIN_DATO").length;

  return (
    <Card>
      <strong>Especificación del lote</strong>
      <p style={{ margin: "6px 0 12px", fontSize: 13, color: "var(--muted)" }}>
        Compara el análisis de un lote contra la especificación del producto. Un
        análisis fuera de especificación es un rechazo en puerto, no una
        observación.
      </p>

      <Field label="Producto">
        <select style={inputEstilo} value={productId}
          onChange={e => { setProductId(e.target.value); setRes(null); }}>
          <option value="">— elegir —</option>
          {productos.map(p => (
            <option key={p.id} value={p.id}>
              {p.code} · {p.commercial_name}
            </option>
          ))}
        </select>
      </Field>

      <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
        {lineas.map((l, i) => (
          <div key={i} style={{ display: "grid", gap: 8,
                                gridTemplateColumns: "2fr 1fr auto" }}>
            <input style={inputEstilo} placeholder="parámetro"
              value={l.parameter} onChange={e => cambiar(i, "parameter", e.target.value)} />
            <input style={inputEstilo} inputMode="decimal" placeholder="valor"
              value={l.value} onChange={e => cambiar(i, "value", e.target.value)} />
            <Btn variant="ghost"
              onClick={() => setLineas(ls => ls.filter((_, j) => j !== i))}
              disabled={lineas.length === 1}>quitar</Btn>
          </div>
        ))}
        <div>
          <Btn onClick={() => setLineas(ls => [...ls, { parameter: "", value: "" }])}>
            Agregar parámetro
          </Btn>
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <Btn variant="primary" onClick={comparar} disabled={obrando || !productId}>
          {obrando ? "Comparando…" : "Comparar"}
        </Btn>
      </div>
      <Aviso />

      {sinEspecificacion && (
        <Card tone="warn" compact style={{ marginTop: 12 }}>
          <strong>No hay especificación declarada para este producto.</strong>{" "}
          El servidor responde «conforme», pero no comparó nada: no hay contra
          qué comparar. <strong>Esto no es una aprobación del lote.</strong>
        </Card>
      )}

      {res && !sinEspecificacion && (
        <div style={{ marginTop: 12 }}>
          <Card tone={res.conforms ? "ok" : "danger"} compact>
            <strong>
              {res.conforms
                ? "Dentro de especificación"
                : `Fuera de especificación: ${(res.out_of_spec ?? []).join(", ")}`}
            </strong>
            <div style={{ marginTop: 4, fontSize: 12.5 }}>
              {res.checked} parámetro(s) comparado(s)
              {sinDato > 0 && (
                <> · <strong>{sinDato} sin dato en el análisis</strong>, y esos no
                cuentan para el veredicto</>
              )}
            </div>
          </Card>

          <div style={{ marginTop: 10 }}>
            <Table head={["Parámetro", "Valor", "Mínimo", "Máximo", "Estado", "Desvío"]}>
              {(res.results ?? []).map(r => {
                const e = ESTADO[r.status] || { tono: "neutral", texto: r.status };
                return (
                  <tr key={r.parameter}>
                    <td>{r.parameter}{r.unit ? ` (${r.unit})` : ""}</td>
                    <td>{r.value == null ? "—" : fmtNum(r.value)}</td>
                    <td>{r.min == null ? "—" : fmtNum(r.min)}</td>
                    <td>{r.max == null ? "—" : fmtNum(r.max)}</td>
                    <td><Chip tone={e.tono}>{e.texto}</Chip></td>
                    <td>{r.deviation ? fmtNum(r.deviation) : "—"}</td>
                  </tr>
                );
              })}
            </Table>
          </div>
        </div>
      )}
    </Card>
  );
}

// ─── GOS-196 · El índice de precios, que se leía y nadie escribía ───────────
//
// `GET /agro/price-index` devolvía una lista vacía para siempre. Ahora se puede
// registrar una cotización, y la pantalla dice las dos cosas que el servidor
// decide: que una del mismo día NO se sobrescribe —ese precio puede estar ya
// usado en un costeo— y que sin fuente escrita el precio es un número que
// nadie puede defender.
function IndiceDePrecios({ productos }) {
  const idx = useDatos("/agro/price-index");
  const [f, setF] = useState({ index_name: "", product_id: "", incoterm: "",
                               port: "", value: "", currency: "USD",
                               unit: "TM", quoted_at: "", source: "" });
  const [rechazo, setRechazo] = useState(null);
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => idx.recargar() });

  const set = (k, v) => setF(x => ({ ...x, [k]: v }));

  async function registrar() {
    setRechazo(null);
    await correr(async () => {
      try {
        const cuerpo = {};
        for (const [k, v] of Object.entries(f)) {
          if (v !== "" && v !== null && v !== undefined) cuerpo[k] = v;
        }
        // El valor va como número; el resto como texto. El día se omite si
        // está vacío: el servidor usa el de la OPERACIÓN, y mandarle el del
        // navegador metería otra zona horaria en una fecha de precio.
        if (cuerpo.value !== undefined) cuerpo.value = Number(cuerpo.value);
        const r = await apiFetch("/agro/price-index",
                                 { method: "POST", body: cuerpo });
        setF(x => ({ ...x, value: "", quoted_at: "" }));
        return r;
      } catch (e) {
        if (e.body?.detail) setRechazo(e.body);
        throw e;
      }
    }, "Cotización registrada.");
  }

  const filas = idx.datos?.index ?? [];

  if (idx.error) {
    return <Fallo error={idx.error} que="el índice de precios"
      onRecargar={idx.recargar} />;
  }

  return (
    <Card>
      <strong>Índice de precios</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13, color: "var(--muted)" }}>
        El precio de mercado del que sale el costeo. Una cotización del mismo
        día en el mismo índice <strong>no se sobrescribe</strong>: ese precio
        puede estar ya usado en un costeo.
      </p>

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Índice" hint="FOB Golfo, CFR Barranquilla…">
          <input style={inputEstilo} value={f.index_name} disabled={obrando}
            onChange={e => set("index_name", e.target.value)} />
        </Field>
        <Field label="Producto (opcional)">
          <select style={inputEstilo} value={f.product_id} disabled={obrando}
            onChange={e => set("product_id", e.target.value)}>
            <option value="">— ninguno —</option>
            {productos.map(p => (
              <option key={p.id} value={p.id}>{p.code} · {p.commercial_name}</option>
            ))}
          </select>
        </Field>
        <Field label="Precio">
          <input style={inputEstilo} inputMode="decimal" value={f.value}
            disabled={obrando} onChange={e => set("value", e.target.value)} />
        </Field>
        <Field label="Moneda">
          <input style={inputEstilo} value={f.currency} disabled={obrando}
            onChange={e => set("currency", e.target.value.toUpperCase())} />
        </Field>
        <Field label="Unidad">
          <input style={inputEstilo} value={f.unit} disabled={obrando}
            onChange={e => set("unit", e.target.value.toUpperCase())} />
        </Field>
        <Field label="Incoterm (opcional)">
          <input style={inputEstilo} value={f.incoterm} disabled={obrando}
            onChange={e => set("incoterm", e.target.value.toUpperCase())} />
        </Field>
        <Field label="Puerto (opcional)">
          <input style={inputEstilo} value={f.port} disabled={obrando}
            onChange={e => set("port", e.target.value)} />
        </Field>
        <Field label="Fecha" hint="Vacío significa hoy, según el servidor.">
          <input type="date" style={inputEstilo} value={f.quoted_at}
            disabled={obrando} onChange={e => set("quoted_at", e.target.value)} />
        </Field>
        <Field label="Fuente"
          hint="Sin fuente, el precio es un número que nadie puede defender.">
          <input style={inputEstilo} value={f.source} disabled={obrando}
            onChange={e => set("source", e.target.value)} />
        </Field>
      </div>

      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={registrar}
          disabled={obrando || !f.index_name.trim() || !f.value}>
          {obrando ? "Registrando…" : "Registrar cotización"}
        </Btn>
      </div>
      <Aviso />

      {rechazo && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <strong>{rechazo.detail}</strong>
        </Card>
      )}

      <div style={{ marginTop: 12 }}>
        {filas.length === 0 ? (
          <Empty title="Sin cotizaciones"
            hint="Hasta hoy esta lista salía vacía porque nada escribía el índice." />
        ) : (
          <Table head={["Fecha", "Índice", "Producto", "Incoterm", "Precio",
                        "Fuente"]}>
            {filas.map(x => (
              <tr key={x.id}>
                <td>{fmtFecha(x.quoted_at)}</td>
                <td><Chip mono>{x.index_name}</Chip></td>
                <td>{x.product_name ?? "—"}</td>
                <td>{x.incoterm ?? "—"}</td>
                <td>
                  <strong>{fmtNum(x.value)}</strong>{" "}
                  <span style={{ fontSize: 11, color: "var(--muted)" }}>
                    {x.currency}/{x.unit}
                  </span>
                </td>
                <td style={{ fontSize: 12 }}>
                  {x.source ?? (
                    <Chip tone="warn">sin fuente</Chip>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>
    </Card>
  );
}

export default function Agro() {
  const pres = useDatos("/agro/presentations");
  const prods = useDatos("/agro/products");

  if (pres.error) return <Fallo error={pres.error} que="las presentaciones"
    onRecargar={pres.recargar} />;
  if (prods.error) return <Fallo error={prods.error} que="los productos"
    onRecargar={prods.recargar} />;

  const presentaciones = pres.datos?.presentations ?? [];
  const productos = prods.datos?.products ?? [];

  if (!pres.cargando && presentaciones.length === 0) {
    return <Empty title="Sin presentaciones en el catálogo"
      hint="Sin presentaciones no hay precio por bulto que calcular." />;
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Precio presentaciones={presentaciones} />
      <Especificaciones productos={productos} />
      <IndiceDePrecios productos={productos} />
    </div>
  );
}
