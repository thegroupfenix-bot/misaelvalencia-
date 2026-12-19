import React, { useEffect, useMemo, useState } from "react";
import PostulacionesDeProveedor from "./PostulacionesDeProveedor.jsx";
import RecibirMercancia from "./RecibirMercancia.jsx";
import MonedaDeBodega from "./MonedaDeBodega.jsx";
import ReservasDeInventario from "./ReservasDeInventario.jsx";
import Kardex from "./Kardex.jsx";
import ValorPorBodega from "./ValorPorBodega.jsx";
import SeriePorMes from "./SeriePorMes.jsx";
import CosteoDeImportacion from "./CosteoDeImportacion.jsx";
import DescargarInformeEjecutivo from "./DescargarInformeEjecutivo.jsx";
import { plata } from "../lib/plata.js";
import { apiFetch as api } from "../api.js";

const card = { background: "var(--color-background-primary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 12, padding: "1.25rem" };
const input = { width: "100%", padding: "9px 10px", border: "0.5px solid var(--color-border-secondary)", borderRadius: 8, boxSizing: "border-box", background: "var(--color-background-primary)", color: "var(--color-text-primary)" };
const button = { background: "var(--accent)", color: "var(--accent-fg)", border: "none", borderRadius: 8, padding: "9px 13px", cursor: "pointer", fontWeight: 600 };

function Field({ label, children }) {
  return <label style={{ display: "block", fontSize: 12, color: "var(--color-text-secondary)", marginBottom: 10 }}>{label}<div style={{ marginTop: 5 }}>{children}</div></label>;
}
// GOS-347 · La misma tabla artesanal que en CustomsDesk, con el mismo defecto:
// `rows.length` sobre indefinido desmonta la aplicación entera, porque no hay
// barrera de errores en la raíz. Un componente de presentación no puede poder
// hacer eso. Se blinda aunque hoy ningún llamador le pase indefinido: el día
// que uno lo haga, el peor caso tiene que ser una tabla vacía.
function Table({ columns, rows, empty = "Sin registros" }) {
  const filas = Array.isArray(rows) ? rows : [];
  if (!filas.length) return <p style={{ color: "var(--color-text-secondary)", fontSize: 13 }}>{empty}</p>;
  return <div style={{ overflowX: "auto" }}><table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}><thead><tr>{columns.map(c => <th key={c.label} style={{ textAlign: "left", padding: "9px 8px", color: "var(--color-text-secondary)", borderBottom: "1px solid var(--color-border-tertiary)", fontWeight: 600 }}>{c.label}</th>)}</tr></thead><tbody>{filas.map((row, i) => <tr key={row.id || i}>{columns.map(c => <td key={c.label} style={{ padding: "10px 8px", borderBottom: "1px solid var(--color-border-tertiary)" }}>{c.render ? c.render(row) : row[c.key]}</td>)}</tr>)}</tbody></table></div>;
}

import { OrdenesDeServicio } from "./OrdenesDeServicio.jsx";
// GOS-86 · El proveedor como ente aparte. Va bajo Compras y no bajo Clientes
// porque es quien trata con proveedores, y porque el dueño los separó: uno
// tiene cuentas por cobrar y el otro por pagar.
import { Proveedores } from "./Proveedores.jsx";

export default function ProcurementInventory({ user, showNotif }) {
  const [tab, setTab] = useState("overview");
  // GOS-503 · La orden cuyo costeo de importación se está mirando.
  const [costeoDe, setCosteoDe] = useState(null);
  const [data, setData] = useState({ requests: [], orders: [], items: [], warehouses: [], stock: [], report: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [requestItems, setRequestItems] = useState([{ description: "", quantity: 1, unit: "und", estimated_cost: "" }]);
  const [orderItems, setOrderItems] = useState([{ description: "", quantity: 1, unit: "und", unit_cost: "", item_id: "" }]);

  const load = async () => {
    setLoading(true);
    try {
      const [requests, orders, items, warehouses, stock, report, serie] = await Promise.all([
        api("/procurement/requests"), api("/procurement/orders"), api("/procurement/items"), api("/procurement/warehouses"), api("/procurement/stock"), api("/reports/executive"),
        // GOS-488 · La tendencia. Si esta ruta fallara, el panel entero se
        // queda sin cargar: por eso va con su propio respaldo y no tumba al resto.
        api("/reports/series?meses=12").catch(() => null)
      ]);
      setData({ requests, orders, items, warehouses, stock, report, serie });
      setError("");
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);
  const approvedRequests = useMemo(() => data.requests.filter(r => r.status === "approved"), [data.requests]);
  const canManageWarehouses = ["SUPER_ADMIN", "CORPORATE_ADMIN", "CFO", "DIRECTOR", "DIRECTIVO", "COMMERCIAL_DIRECTOR", "COMPLIANCE"].includes(user?.role);

  const submit = async (event, path, payload, message) => {
    event.preventDefault();
    try { await api(path, { method: "POST", body: JSON.stringify(payload) }); showNotif?.(message, "success"); await load(); }
    catch (e) { showNotif?.(e.message, "error"); }
  };
  // GOS-67 · La pestaña de SERVICIOS.
  //
  // «Órdenes» son órdenes de COMPRA: se cierran cuando llega la mercancía. Un
  // servicio no trae mercancía, se cierra cuando alguien acepta que se prestó,
  // y por eso es una pestaña aparte y no una fila más en la de compras.
  // GOS-86 · La pestaña de PROVEEDORES.
  //
  // Va acá y no en Clientes porque un proveedor no es un cliente: a él se le
  // paga y con él se cruzan cuentas. Compartir pantalla sería compartir
  // expediente, que es justo lo que el dueño decidió separar.
  const nav = [["overview","Resumen"],["suppliers","Proveedores"],["catalog","Catálogo"],["requests","Solicitudes"],["orders","Órdenes"],["services","Servicios"],["stock","Inventario"],
    // GOS-473 · El kardex. La ruta existía y ninguna pantalla la llamaba: se
    // podía registrar una salida y no ver ninguna salida registrada.
    ["kardex","Kardex"]];
  if (loading) return <div style={{ padding: "2rem" }}>Cargando compras e inventario...</div>;
  return <div style={{ maxWidth: 1400 }}>
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18 }}>
      <div><h2 style={{ margin: 0, fontSize: 22 }}>Compras e Inventario</h2><p style={{ margin: "5px 0 0", color: "var(--color-text-secondary)", fontSize: 13 }}>Control de solicitud, orden, recepción, lote y existencias.</p></div>
      <button style={{ ...button, background: "var(--surface)", color: "var(--accent)", border: "1px solid var(--accent)" }} onClick={load}>Actualizar</button>
    </div>
    {error && <div style={{ ...card, borderColor: "var(--danger-bd)", color: "var(--danger-fg)", marginBottom: 14 }}>{error}</div>}
    <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 16 }}>{nav.map(([id,label]) => <button key={id} onClick={() => setTab(id)} style={{ ...button, background: tab === id ? "var(--accent)" : "var(--surface)", color: tab === id ? "var(--accent-fg)" : "var(--accent)", border: "1px solid var(--accent)" }}>{label}</button>)}</div>

    {tab === "overview" && <Overview report={data.report} serie={data.serie} usuario={user?.name || user?.username || ""} />}

    {/* GOS-473 · Recibe los catálogos que la pantalla ya cargó, para no pedir
        artículos y bodegas una segunda vez por el solo hecho de cambiar de
        pestaña. */}
    {tab === "kardex" && <Kardex items={data.items} warehouses={data.warehouses} />}
    {tab === "services" && <OrdenesDeServicio />}
    {tab === "suppliers" && <Proveedores />}
    {tab === "catalog" && <div style={{ display: "grid", gridTemplateColumns: "minmax(280px, 0.9fr) minmax(0, 1.5fr)", gap: 16 }}>
      <div style={card}><h3 style={{ marginTop: 0 }}>Nuevo artículo</h3><form onSubmit={e => submit(e, "/procurement/items", Object.fromEntries(new FormData(e.currentTarget)), "Artículo creado.")}>
        <Field label="SKU"><input required name="sku" style={input}/></Field><Field label="Nombre"><input required name="name" style={input}/></Field><Field label="Unidad"><input required name="unit" defaultValue="und" style={input}/></Field><Field label="Stock mínimo"><input name="minimum_stock" type="number" min="0" defaultValue="0" style={input}/></Field><Field label="Costo estándar"><input name="standard_cost" type="number" min="0" step="0.01" defaultValue="0" style={input}/></Field><Field label="Moneda"><input name="currency" defaultValue="USD" style={input}/></Field><button style={button}>Crear artículo</button></form>
        {canManageWarehouses && <><hr style={{ border: 0, borderTop: "1px solid var(--color-border-tertiary)", margin: "18px 0" }}/><h3 style={{ marginTop: 0 }}>Nueva bodega</h3><form onSubmit={e => submit(e, "/procurement/warehouses", Object.fromEntries(new FormData(e.currentTarget)), "Bodega creada.")}>
        <Field label="Código"><input required name="code" style={input}/></Field><Field label="Nombre"><input required name="name" style={input}/></Field><Field label="País"><input name="country" style={input}/></Field><Field label="Dirección"><input name="address" style={input}/></Field><button style={button}>Crear bodega</button></form></>}</div>
      <div style={card}><h3 style={{ marginTop: 0 }}>Artículos registrados</h3><Table rows={data.items} columns={[{label:"SKU",key:"sku"},{label:"Artículo",key:"name"},{label:"Unidad",key:"unit"},{label:"Mínimo",key:"minimum_stock"},{label:"Costo",render:r=>r.standard_cost+" "+r.currency}]}/><h3>Bodegas</h3><Table rows={data.warehouses} columns={[{label:"Código",key:"code"},{label:"Bodega",key:"name"},{label:"País",key:"country"}]}/></div>
    </div>}

    {tab === "requests" && <div style={{ display: "grid", gridTemplateColumns: "minmax(320px, 1fr) minmax(0, 1.4fr)", gap: 16 }}>
      <div style={card}><h3 style={{ marginTop: 0 }}>Nueva solicitud</h3><form onSubmit={e => { const form=new FormData(e.currentTarget); submit(e,"/procurement/requests",{title:form.get("title"),department:form.get("department"),cost_center:form.get("cost_center"),needed_by:form.get("needed_by"),items:requestItems.map(x=>({...x,quantity:Number(x.quantity),estimated_cost:x.estimated_cost?Number(x.estimated_cost):null}))},"Solicitud creada."); }}>
        <Field label="Título"><input required name="title" style={input}/></Field><Field label="Departamento"><input name="department" defaultValue={user?.department || ""} style={input}/></Field><Field label="Centro de costo"><input name="cost_center" style={input}/></Field><Field label="Fecha requerida"><input name="needed_by" type="date" style={input}/></Field><p style={{ fontWeight: 600, fontSize: 13 }}>Ítems</p>{requestItems.map((item,index)=><div key={index} style={{ display:"grid",gridTemplateColumns:"1.4fr .55fr .55fr .8fr",gap:5,marginBottom:6 }}><input required placeholder="Descripción" value={item.description} onChange={e=>setRequestItems(a=>a.map((x,i)=>i===index?{...x,description:e.target.value}:x))} style={input}/><input required type="number" min="0.001" placeholder="Cant." value={item.quantity} onChange={e=>setRequestItems(a=>a.map((x,i)=>i===index?{...x,quantity:e.target.value}:x))} style={input}/><input required placeholder="Unidad" value={item.unit} onChange={e=>setRequestItems(a=>a.map((x,i)=>i===index?{...x,unit:e.target.value}:x))} style={input}/><input type="number" min="0" placeholder="Estimado" value={item.estimated_cost} onChange={e=>setRequestItems(a=>a.map((x,i)=>i===index?{...x,estimated_cost:e.target.value}:x))} style={input}/></div>)}<button type="button" onClick={()=>setRequestItems(a=>[...a,{description:"",quantity:1,unit:"und",estimated_cost:""}])} style={{ ...button, background:"var(--surface)",color:"var(--accent)",border:"1px solid var(--accent)",marginRight:8 }}>Agregar ítem</button><button style={button}>Crear solicitud</button></form></div>
      <div style={card}><h3 style={{ marginTop: 0 }}>Solicitudes</h3><Table rows={data.requests} columns={[{label:"Código",key:"code"},{label:"Título",key:"title"},{label:"Estado",key:"status"},{label:"Solicitante",key:"requested_name"},{label:"Ítems",key:"item_count"},{label:"Acción",render:r=><div style={{display:"flex",gap:5}}>{r.status==="draft"&&r.requested_by===user?.id&&<button style={{...button,padding:"5px 7px"}} onClick={()=>submit({preventDefault:()=>{}},`/procurement/requests/${r.id}/submit`,{},"Solicitud enviada.")}>Enviar</button>}{r.status==="submitted"&&["SUPER_ADMIN","CORPORATE_ADMIN","DIRECTOR","DIRECTIVO","CFO","COMPLIANCE"].includes(user?.role)&&<button style={{...button,padding:"5px 7px"}} onClick={()=>submit({preventDefault:()=>{}},`/procurement/requests/${r.id}/approve`,{decision:"approved"},"Solicitud aprobada.")}>Aprobar</button>}</div>}]}/></div>
    </div>}

    {tab === "orders" && <div style={{ display: "grid", gridTemplateColumns: "minmax(320px, 1fr) minmax(0, 1.4fr)", gap: 16 }}>
      <div style={card}><h3 style={{ marginTop: 0 }}>Nueva orden</h3><form onSubmit={e=>{const f=new FormData(e.currentTarget);submit(e,"/procurement/orders",{request_id:f.get("request_id")||null,supplier_name:f.get("supplier_name"),supplier_tax_id:f.get("supplier_tax_id"),currency:f.get("currency"),expected_date:f.get("expected_date")||null,items:orderItems.map(x=>({...x,item_id:x.item_id||null,quantity:Number(x.quantity),unit_cost:Number(x.unit_cost)}))},"Orden creada.");}}>
        <Field label="Solicitud aprobada"><select name="request_id" style={input}><option value="">Sin solicitud vinculada</option>{approvedRequests.map(r=><option key={r.id} value={r.id}>{r.code} · {r.title}</option>)}</select></Field><Field label="Proveedor"><input required name="supplier_name" style={input}/></Field><Field label="NIT o identificación"><input name="supplier_tax_id" style={input}/></Field><Field label="Moneda"><input name="currency" defaultValue="USD" style={input}/></Field><Field label="Fecha esperada"><input name="expected_date" type="date" style={input}/></Field><p style={{fontWeight:600,fontSize:13}}>Ítems</p>{orderItems.map((item,index)=><div key={index} style={{display:"grid",gridTemplateColumns:"1fr .45fr .45fr .6fr",gap:5,marginBottom:6}}><select value={item.item_id} onChange={e=>setOrderItems(a=>a.map((x,i)=>i===index?{...x,item_id:e.target.value,description:data.items.find(q=>q.id===Number(e.target.value))?.name||x.description,unit:data.items.find(q=>q.id===Number(e.target.value))?.unit||x.unit}:x))} style={input}><option value="">Artículo opcional</option>{data.items.map(x=><option key={x.id} value={x.id}>{x.sku}</option>)}</select><input required type="number" min="0.001" value={item.quantity} onChange={e=>setOrderItems(a=>a.map((x,i)=>i===index?{...x,quantity:e.target.value}:x))} style={input}/><input required placeholder="Unidad" value={item.unit} onChange={e=>setOrderItems(a=>a.map((x,i)=>i===index?{...x,unit:e.target.value}:x))} style={input}/><input required type="number" min="0" placeholder="Costo" value={item.unit_cost} onChange={e=>setOrderItems(a=>a.map((x,i)=>i===index?{...x,unit_cost:e.target.value}:x))} style={input}/><input required placeholder="Descripción" value={item.description} onChange={e=>setOrderItems(a=>a.map((x,i)=>i===index?{...x,description:e.target.value}:x))} style={{...input,gridColumn:"1 / -1"}}/></div>)}<button type="button" onClick={()=>setOrderItems(a=>[...a,{description:"",quantity:1,unit:"und",unit_cost:"",item_id:""}])} style={{...button,background:"var(--surface)",color:"var(--accent)",border:"1px solid var(--accent)",marginRight:8}}>Agregar ítem</button><button style={button}>Crear orden</button></form></div>
      <div style={card}><h3 style={{marginTop:0}}>Órdenes de compra</h3><Table rows={data.orders} columns={[{label:"Código",key:"code"},{label:"Proveedor",key:"supplier_name"},{label:"Estado",key:"status"},{label:"Esperada",key:"expected_date"},{label:"Total",render:r=>Number(r.total||0).toLocaleString()+" "+r.currency},{label:"Acción",render:r=><div style={{display:"flex",gap:5}}>{r.status==="draft"&&["SUPER_ADMIN","CORPORATE_ADMIN","DIRECTOR","DIRECTIVO","CFO","COMPLIANCE"].includes(user?.role)&&<button style={{...button,padding:"5px 7px"}} onClick={()=>submit({preventDefault:()=>{}},`/procurement/orders/${r.id}/issue`,{},"Orden emitida.")}>Emitir</button>}{/* GOS-503 · El costo real de nacionalizar. Va acá, en la fila de la orden,    porque es la orden la que trae el flete, el arancel y la TRM: en otra    pantalla habría que volver a decir de qué orden se habla. */}<button style={{...button,padding:"5px 7px"}} data-ver-costeo={r.id} onClick={()=>setCosteoDe(costeoDe===r.id?null:r.id)}>{costeoDe===r.id?"Cerrar costeo":"Costeo"}</button></div>}]}/>{costeoDe&&<div style={{marginTop:14,paddingTop:12,borderTop:"1px solid var(--line)"}}><h4 style={{margin:"0 0 8px",fontSize:13}}>Costo real de nacionalizar · orden {data.orders.find(o=>o.id===costeoDe)?.code||costeoDe}</h4><CosteoDeImportacion ordenId={costeoDe} puedeEditar={["SUPER_ADMIN","CORPORATE_ADMIN","DIRECTOR","DIRECTIVO","CFO"].includes(user?.role)}/></div>}</div>
    </div>}

    {tab === "stock" && <div style={{display:"grid",gridTemplateColumns:"minmax(280px,.8fr) minmax(0,1.7fr)",gap:16}}><div style={card}><h3 style={{marginTop:0}}>Movimiento manual</h3><form onSubmit={e=>{const f=new FormData(e.currentTarget);submit(e,"/procurement/movements",{item_id:Number(f.get("item_id")),warehouse_id:Number(f.get("warehouse_id")),movement_type:f.get("movement_type"),quantity:Number(f.get("quantity")),unit_cost:Number(f.get("unit_cost")||0),notes:f.get("notes")||null,adjustment_cause:String(f.get("movement_type")||"").startsWith("adjustment")?(f.get("adjustment_cause")||null):null},"Movimiento registrado.");}}><Field label="Artículo"><select required name="item_id" style={input}><option value="">Seleccionar</option>{data.items.map(x=><option key={x.id} value={x.id}>{x.sku} · {x.name}</option>)}</select></Field><Field label="Bodega"><select required name="warehouse_id" style={input}><option value="">Seleccionar</option>{data.warehouses.map(x=><option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</select></Field><Field label="Tipo"><select name="movement_type" style={input}><option value="issue">Salida</option><option value="adjustment_in">Ajuste entrada</option><option value="adjustment_out">Ajuste salida</option></select></Field><Field label="Cantidad"><input required name="quantity" type="number" min="0.001" step="0.001" style={input}/></Field><Field label="Costo unitario"><input name="unit_cost" type="number" min="0" step="0.01" defaultValue="0" style={input}/></Field>{/* GOS-101 · La causa del ajuste. El backend la exige para los dos tipos de
            ajuste, así que la pantalla tiene que ofrecerla: si no, el formulario
            falla y la persona no sabe qué le falta. Un control nuevo en el
            servidor sin su casilla en pantalla es un módulo roto, no un módulo
            protegido. */}
        <Field label="Causa del ajuste"><select name="adjustment_cause" style={input}><option value="">— solo para ajustes —</option><option value="MERMA">Merma (sale stock)</option><option value="SOBRANTE">Sobrante (entra stock)</option><option value="RECLASIFICACION">Reclasificación</option><option value="OTRO">Otro</option></select></Field><Field label="Nota" hint="Obligatoria en un ajuste: qué pasó, no solo la causa."><input name="notes" style={input}/></Field><button style={button}>Registrar movimiento</button></form></div><div style={card}><h3 style={{marginTop:0}}>Existencias y valorización</h3><Table rows={data.stock} columns={[{label:"Artículo",render:r=>r.sku+" · "+r.name},{label:"Bodega",render:r=>r.warehouse_code+" · "+r.warehouse_name},{label:"Físico",key:"physical"},{label:"Reservado",key:"reserved"},{label:"Disponible",key:"available"},{label:"Mínimo",key:"minimum_stock"},{label:"Moneda",render:r=>r.warehouse_currency||"— sin declarar —"},{label:"Valor",render:r=>{
      // GOS-103 · El valor va CON su moneda, o no va.
      //
      // Antes era `Number(r.inventory_value||0).toLocaleString()`: un número
      // suelto, sin moneda, que sumaba costos de monedas distintas. Ahora el
      // servidor devuelve un valor POR MONEDA y aquí se muestran todos; si hay
      // dos, se ven las dos en vez de una suma que no significa nada.
      const porMoneda = r.inventory_value_by_currency || {};
      const claves = Object.keys(porMoneda).filter(k => k !== "SIN_MONEDA");
      const partes = claves.map(k => `${Number(porMoneda[k]).toLocaleString()} ${k}`);
      if (porMoneda.SIN_MONEDA !== undefined) {
        partes.push(`${Number(porMoneda.SIN_MONEDA).toLocaleString()} sin moneda`);
      }
      return partes.length ? partes.join(" · ") : "—";
    }}]}/></div></div>}

    {/* GOS-188 · Las postulaciones de proveedor que llegan del sitio web. El
        sistema crea una tarea que pide revisarlas y no había dónde revisarlas,
        ni forma de ver lo que el proveedor escribió. */}
    {/* GOS-208 · Recibir mercancía contra una orden. El endpoint movía el
        inventario, creaba el lote y marcaba la línea, y no tenía pantalla —ni
        se podía construir: ninguna consulta devolvía lo que falta por recibir. */}
    <div style={{ marginTop: 20 }}><RecibirMercancia /></div>

    {/* GOS-213 · La moneda de cada bodega. El endpoint para declararla existía
        sin pantalla, y la lista de bodegas de arriba no mostraba la moneda: ni
        se veía cuáles le faltan. Una bodega sin moneda hace que la valorización
        de su inventario sea un número sin unidad. */}
    <div style={{ marginTop: 20 }}><MonedaDeBodega /></div>

    {/* GOS-218 · Las reservas. La tabla se LEÍA en dos sitios —la grilla calcula
        `disponible = físico − reservado` y la guarda de salidas bloquea con
        ella— y nadie la escribía: «disponible» era siempre igual a «físico», así
        que el sistema dejaba prometer dos veces la misma mercancía. */}
    <div style={{ marginTop: 20 }}><ReservasDeInventario /></div>

    <div style={{ marginTop: 20 }}><PostulacionesDeProveedor /></div>
  </div>;
}
// GOS-311 · EL TABLERO ROTULABA «USD» A MANO UNA CIFRA QUE PUEDE NO SERLO.
//
// La tabla por renglón de arriba está bien desde GOS-103: muestra un valor por
// moneda y nunca los suma. Este panel de resumen seguía con el defecto que ese
// ciclo cerró, en dos sitios:
//
//   Number(k.inventory_value||0).toLocaleString() + " USD"
//   Number(r.value||0).toLocaleString() + " USD"
//
// Y la ruta hacía su trabajo completo: devuelve `inventory_currency` cuando hay
// UNA sola moneda, `inventory_mixed_currencies` cuando el número suma varias, y
// `inventory_currencies_found` con cuáles encontró. Su propio comentario dice
// «quien lea el tablero tiene derecho a saber que el número suma monedas
// distintas». La pantalla ignoraba los tres y escribía USD.
//
// POR QUÉ ES PEOR QUE UN AVISO SIN MOSTRAR: el rótulo era doblemente falso.
// Cuando hay más de una moneda el servidor cae a la moneda por omisión, así que
// ni la cifra ni el rótulo salían de los datos. Un aviso que no se muestra deja
// a alguien sin enterarse; un rótulo equivocado en una cifra de plata lo hace
// enterarse de algo que no es cierto — y en un tablero, que es lo primero que se
// mira, sin nada que invite a dudar.
//
// NO SE ESCONDE LA CIFRA cuando mezcla: se muestra con la advertencia al lado.
// Esconderla dejaría el tablero sin la única cifra de valor que tiene, y el
// problema no es la cifra sino creer que está en una moneda.
function Overview({ report, serie, usuario }) {
  if (!report) return null;
  const k=report.kpis||{};
  const mezcla = k.inventory_mixed_currencies === true;
  const monedas = k.inventory_currencies_found || [];
  // La moneda sale de los datos o no va. Sin ninguna declarada, «sin moneda
  // declarada» dice la verdad; un código inventado, no.
  const rotulo = mezcla
    ? "en varias monedas"
    : (k.inventory_currency || monedas[0] || "sin moneda declarada");
  // GOS-487 · Por el formateador único, no por `toLocaleString()`.
  //
  // `toLocaleString()` sin argumentos sigue el idioma del navegador y redondea a
  // tres decimales: el mismo valor salía distinto en el navegador de cada
  // persona, y con un tercer decimal que en plata no existe. `plata()` es el
  // único formateador —muestra los centavos cuando los hay, nunca los esconde y
  // nunca los inventa— y es lo que ya usa el resto del sistema desde GOS-464.
  //
  // Con monedas mezcladas se pasa la de respaldo solo para dar FORMA al número;
  // el rótulo sigue diciendo «en varias monedas», que es lo que no se puede
  // ocultar.
  // GOS-489 · Con monedas mezcladas, el número va DESNUDO.
  //
  // Mi versión anterior le pasaba "COP" «solo para darle forma», y la forma
  // incluía el signo de peso: salía «$ 10.000.000 en varias monedas». El
  // símbolo viste de pesos una cifra que suma monedas distintas y la hace
  // parecer defendible. Lo vi mirando el PDF del informe.
  const valorInv = plata(Number(k.inventory_value || 0),
                         k.inventory_currency || monedas[0] || "COP",
                         mezcla ? { sinMoneda: true } : {})
                   + " " + rotulo;
  const tiles=[["Alertas abiertas",k.open_alerts,"var(--danger-fg)"],["Solicitudes pendientes",k.pending_purchase_requests,"var(--warn-fg)"],["Órdenes activas",k.pending_purchase_orders,"var(--info-fg)"],["Stock bajo mínimo",k.low_stock_items,"var(--purple-fg)"],["Valor inventario",valorInv,mezcla?"var(--warn-fg)":"var(--ok-fg)"]];
  return <><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:14,marginBottom:16}}>{tiles.map(([label,value,color])=><div key={label} style={card}><p style={{margin:"0 0 8px",color:"var(--color-text-secondary)",fontSize:12}}>{label}</p><p style={{margin:0,fontSize:23,fontWeight:700,color}}>{value}</p></div>)}</div>
    {mezcla && <div style={{...card,marginBottom:16,borderLeft:"3px solid #d97706"}}>
      <strong style={{fontSize:13.5}}>El valor del inventario suma {monedas.join(" y ")}</strong>
      <p style={{margin:"6px 0 0",fontSize:12.5,lineHeight:1.55}}>
        No se convierte a una sola moneda: no hay tasa de cambio declarada para
        este tablero, y aplicar una inventada cambiaría la cifra sin que nadie lo
        sepa. Para leer cada moneda por separado, mire «Existencias y
        valorización», que las muestra una por una.
      </p>
    </div>}
    <div style={{display:"flex",justifyContent:"flex-end",marginBottom:10}}><DescargarInformeEjecutivo report={report} serie={serie} usuario={usuario} /></div><div style={{...card,marginBottom:16}}><h3 style={{marginTop:0}}>Tendencia por mes</h3><SeriePorMes meses={serie?.meses || []} filas={serie?.comercial || []} monedas={serie?.monedas || []} /></div><div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:16}}><div style={card}><h3 style={{marginTop:0}}>Órdenes vencidas</h3><Table rows={report.overdue_orders||[]} empty="No hay órdenes vencidas." columns={[{label:"Orden",key:"code"},{label:"Proveedor",key:"supplier_name"},{label:"Días",key:"late_days"},{label:"Estado",key:"status"}]}/></div><div style={card}><h3 style={{marginTop:0}}>Valor por bodega</h3><ValorPorBodega filas={report.inventory_by_warehouse||[]} moneda={mezcla ? null : (k.inventory_currency || monedas[0] || null)} mezcla={mezcla} monedasHalladas={monedas} /></div></div></>;
}