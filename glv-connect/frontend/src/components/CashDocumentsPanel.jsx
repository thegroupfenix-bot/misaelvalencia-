// GOS-41 · PLUTO — Caja y egresos.
//
//   «Crear módulos completos contables con todo por área, así quedará todo en el
//    sistema desde el inicio. Que las áreas puedan cargar información es bueno:
//    evita que envíen documentos por mail todo el tiempo, y adicional cargan en
//    tiempo real casi todo.»
//
// Esa última frase es la que decide la forma de la pantalla. «Cargan en tiempo
// real casi todo» quiere decir que esto se usa DESDE EL CAMPO, con el teléfono,
// de pie al lado de una tienda de pueblo. Así que:
//
//   · el gasto de caja menor se carga en un formulario corto, no en uno con
//     veinte campos;
//   · el saldo del fondo se ve ANTES de cargar, porque de nada sirve enterarse
//     de que no alcanza después de escribir todo;
//   · y los botones dicen lo que pasa, no el nombre del estado.
//
// LO QUE LA PANTALLA NO PIDE
//
// La DIRECCIÓN. La deriva el servidor del tipo de documento. Si fuera un campo,
// existiría un recibo de caja que saca dinero y nada diría que está al revés.

import React, { useState, useMemo } from "react";
import { apiFetch } from "../api.js";
import { Card, Btn, Chip, Field, Empty, Table, Stat } from "./ui/Kit.jsx";
import { PanelShell, useDatos, fmtFecha } from "./ui/Panel.jsx";
import Adjuntos from "./Adjuntos.jsx";
import { plata } from "../lib/plata.js";

const inp = {
  width: "100%", padding: "9px 11px", borderRadius: 7,
  border: "1px solid var(--line)", fontSize: 14, fontFamily: "inherit",
  background: "var(--surface)", color: "var(--fg)", boxSizing: "border-box",
};
const mono = { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" };

const TONO = {
  BORRADOR: "neutral", PRESENTADO: "info", AUTORIZADO: "ok",
  PAGADO: "ok", RECHAZADO: "danger", ANULADO: "warn",
};

const NOMBRE_TIPO = {
  RECIBO_CAJA: "Recibo de caja",
  COMPROBANTE_EGRESO: "Comprobante de egreso",
  RECIBO_CAJA_MENOR: "Gasto de caja menor",
  LEGALIZACION_VIATICOS: "Legalización de viáticos",
};

// GOS-464 · Acá vivía una copia de `plata`. Esta truncaba a CERO decimales, así que US$ 0,49 salía «US$ 0».
// Las tres copias eran distintas, así que el mismo importe se mostraba
// distinto según la pantalla. Ahora sale de `lib/plata.js`, que muestra los
// centavos CUANDO LOS HAY: ni los esconde ni los inventa.

// ─── GOS-316 · CREAR UN TOPE DE GASTO ───────────────────────────────────────
//
// EL HUECO
//
// Medido: las seis reglas que hay son todas del COMODÍN `*` —dos por empresa,
// COP 200.000 y USD 50, que son los valores que el dueño contestó—. No se podía
// crear ninguna POR CATEGORÍA, que es justamente para lo que sirven: un tope
// distinto para combustible que para papelería.
//
// Y lo que lo vuelve absurdo: la pantalla ya muestra la RECOMENDACIÓN del
// sistema —fondo por área, gasto individual, punto de reposición, cada cifra con
// su razón— y no había dónde aceptarla. Lo único que se podía hacer con ella era
// leerla y copiar los números a mano a una pantalla que no existía.
//
// LAS TRES PALANCAS, LAS TRES
//
// GOS-92 encontró que de las cuatro columnas de la regla solo el tope se
// consultaba: quien configuraba que un gasto exige soporte creía que quedaba
// exigido y no quedaba. Eso se cerró, pero sin poder CREARLAS el arreglo no
// servía de nada. Así que este formulario manda las tres.
//
// EL CERO TIENE QUE PODER ESCRIBIRSE
//
// «Siempre exige autorización» se escribe con un cero. El atajo natural en
// JavaScript —`valor || undefined`— convierte el cero en vacío, y entonces la
// regla más estricta queda INEXPRESABLE: justo la categoría más delicada sería
// la que no se puede configurar. Por eso se compara contra la cadena vacía y no
// se usa `||`.
function CrearReglaDeGasto({ recomendacion, onCreada }) {
  const [f, setF] = useState({ expense_category: "", currency: "COP",
                               max_amount: "", requires_auth_above: "",
                               requires_attachment: true, note: "" });
  const [error, setError] = useState(null);
  const [obrando, setObrando] = useState(false);

  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }));

  // Vacío es vacío y cero es cero. `trim() === ""` distingue las dos cosas;
  // `|| undefined` las confunde.
  const cifra = (v) => String(v).trim() === "" ? undefined : String(v).trim();

  async function crear() {
    setObrando(true); setError(null);
    try {
      const r = await apiFetch("/cash-documents/expense-rules", {
        method: "POST", body: {
          expense_category: f.expense_category.trim(),
          currency: f.currency,
          max_amount: cifra(f.max_amount),
          requires_auth_above: cifra(f.requires_auth_above),
          requires_attachment: f.requires_attachment ? 1 : 0,
          note: f.note.trim() || undefined } });
      if (r?.ok === false) { setError(r.detail || r.error); return; }
      onCreada?.();
    } catch (e) { setError(e.message); }
    finally { setObrando(false); }
  }

  // Partir de la recomendación en vez de copiarla a mano. La cifra que se trae
  // es la del gasto individual, que es la que corresponde a un tope de gasto;
  // el fondo por área y la reposición son otra cosa y no se mezclan acá.
  const sugerido = recomendacion?.gasto_individual?.maximo_pesos ?? null;

  return (
    <div style={{ marginTop: 12, paddingTop: 12,
                  borderTop: "1px solid var(--line)", display: "grid", gap: 10 }}>
      <strong style={{ fontSize: 13.5 }}>Crear un tope de gasto</strong>

      {sugerido != null && (
        <div style={{ fontSize: 12.5 }}>
          <span style={{ color: "var(--muted)" }}>
            El sistema recomienda {plata(sugerido)} por gasto individual.{" "}
          </span>
          <Btn onClick={() => setF(v => ({ ...v, max_amount: String(sugerido) }))}>
            Usar lo recomendado
          </Btn>
        </div>
      )}

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))" }}>
        <Field label="Categoría *"
               hint="COMBUSTIBLE, PAPELERIA… Una regla sin categoría es el comodín, que ya existe.">
          <input style={inp} value={f.expense_category} disabled={obrando}
                 onChange={set("expense_category")} />
        </Field>
        <Field label="Moneda *">
          <select style={inp} value={f.currency} disabled={obrando}
                  onChange={set("currency")}>
            <option value="COP">COP</option>
            <option value="USD">USD</option>
            <option value="BRL">BRL</option>
          </select>
        </Field>
        <Field label="Tope del gasto" hint="Sin separador de miles.">
          <input style={inp} value={f.max_amount} disabled={obrando}
                 onChange={set("max_amount")} />
        </Field>
        <Field label="Exige autorización desde"
               hint="Un CERO quiere decir «siempre». Vacío quiere decir «no se exige por monto».">
          <input style={inp} value={f.requires_auth_above} disabled={obrando}
                 onChange={set("requires_auth_above")} />
        </Field>
      </div>

      <label style={{ display: "flex", gap: 8, alignItems: "flex-start",
                      fontSize: 12.5, cursor: "pointer" }}>
        <input type="checkbox" checked={f.requires_attachment} disabled={obrando}
               onChange={e => setF(v => ({ ...v, requires_attachment: e.target.checked }))}
               style={{ marginTop: 2 }} />
        <span>
          Exige <strong>soporte</strong> para poder pagarse.
          <span style={{ display: "block", color: "var(--muted)", fontSize: 11.5 }}>
            Sin el soporte cargado, el pago se bloquea.
          </span>
        </span>
      </label>

      <Field label="Nota" hint="Por qué este tope. Un número sin razón solo se obedece o se ignora.">
        <input style={inp} value={f.note} disabled={obrando} onChange={set("note")} />
      </Field>

      {error && <Card tone="danger" compact>{error}</Card>}

      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="primary" disabled={obrando || !f.expense_category.trim()}
             onClick={crear}>Crear tope</Btn>
      </div>
    </div>
  );
}

// ─── GOS-315 · ABRIR UN FONDO DE CAJA MENOR ─────────────────────────────────
//
// EL HUECO QUE ESTO CIERRA
//
// `POST /cash-documents/funds` no lo llamaba ninguna pantalla, y el día del
// arreglo había **cero fondos**. Todo gasto de caja menor se descarga contra un
// fondo, así que el módulo entero —cargar el gasto, presentarlo, autorizarlo,
// pagarlo, los soportes, las reglas de gasto, el informe a recursos humanos—
// estaba construido sobre algo que nadie podía crear desde la aplicación.
//
// No era «falta una pantalla»: el módulo no arrancaba.
//
// LO QUE ESTA PANTALLA DECIDE, Y POR QUÉ
//
// 1 · LA MONEDA SE PIDE AL ABRIR, y solo acá. Un fondo no puede mezclar
//     monedas, así que éste es el único momento en que se elige: después no hay
//     dónde cambiarla sin volver inconsistente lo ya gastado.
//
// 2 · EL CÓDIGO REPETIDO SE TRADUCE. El servicio contesta `FONDO_YA_EXISTE`, y
//     mostrar esa constante en mayúsculas hace parecer una falla del sistema lo
//     que es «cambie el código». El resto de errores se muestran como vienen:
//     el servidor ya los escribe en frases.
//
// 3 · EL BOTÓN DEPENDE DE LO OBLIGATORIO. El servicio rechaza sin código o sin
//     nombre; ofrecer el botón para que falle enseña que los botones mienten.
//
// 4 · EL MONTO NO SE RELLENA CON CERO. Un fondo abierto en cero no tiene de
//     dónde gastar, y un cero prellenado invita a confirmarlo sin mirar.
function AbrirFondo({ onAbierto }) {
  const [abriendo, setAbriendo] = useState(false);
  const [f, setF] = useState({ fund_code: "", name: "", area: "",
                               currency: "COP", assigned_amount: "" });
  const [error, setError] = useState(null);
  const [obrando, setObrando] = useState(false);

  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }));

  async function abrir() {
    setObrando(true); setError(null);
    try {
      const r = await apiFetch("/cash-documents/funds", { method: "POST", body: {
        fund_code: f.fund_code.trim(), name: f.name.trim(),
        area: f.area.trim() || undefined, currency: f.currency,
        assigned_amount: f.assigned_amount.trim() || undefined } });
      if (r?.ok === false) {
        setError(r.error === "FONDO_YA_EXISTE"
          ? `Ya hay un fondo con el código ${f.fund_code.trim()}. Use otro ` +
            `código: el del fondo que existe no se puede reusar aunque esté ` +
            `cerrado, porque sus movimientos siguen colgando de él.`
          : (r.detail || r.error));
        return;
      }
      setF({ fund_code: "", name: "", area: "", currency: "COP",
             assigned_amount: "" });
      setAbriendo(false);
      onAbierto?.();
    } catch (e) { setError(e.message); }
    finally { setObrando(false); }
  }

  if (!abriendo) {
    return (
      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={() => setAbriendo(true)}>Abrir un fondo</Btn>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 12, paddingTop: 12,
                  borderTop: "1px solid var(--line)", display: "grid", gap: 10 }}>
      <strong style={{ fontSize: 13.5 }}>Abrir un fondo</strong>
      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
        <Field label="Código *" hint="No se puede repetir ni reusar.">
          <input style={inp} value={f.fund_code} disabled={obrando}
                 onChange={set("fund_code")} />
        </Field>
        <Field label="Nombre *">
          <input style={inp} value={f.name} disabled={obrando}
                 onChange={set("name")} />
        </Field>
        <Field label="Área">
          <input style={inp} value={f.area} disabled={obrando}
                 onChange={set("area")} />
        </Field>
        <Field label="Moneda *"
               hint="Un fondo no mezcla monedas: esto solo se elige al abrirlo.">
          <select style={inp} value={f.currency} disabled={obrando}
                  onChange={set("currency")}>
            <option value="COP">COP</option>
            <option value="USD">USD</option>
            <option value="BRL">BRL</option>
          </select>
        </Field>
        <Field label="Monto asignado"
               hint="Con lo que arranca el saldo. Sin separador de miles.">
          <input style={inp} value={f.assigned_amount} disabled={obrando}
                 onChange={set("assigned_amount")} />
        </Field>
      </div>

      {error && <Card tone="danger" compact>{error}</Card>}

      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="primary"
             disabled={obrando || !f.fund_code.trim() || !f.name.trim()}
             onClick={abrir}>Abrir fondo</Btn>
        <Btn variant="ghost" disabled={obrando}
             onClick={() => { setAbriendo(false); setError(null); }}>Cancelar</Btn>
      </div>
    </div>
  );
}

// ─── Los fondos de caja menor ───────────────────────────────────────────────

function Fondos({ fondos, onRecargar }) {
  const [verificando, setVerificando] = useState(null);
  const [resultado, setResultado] = useState(null);

  async function verificar(id) {
    setVerificando(id); setResultado(null);
    try {
      setResultado(await apiFetch(`/cash-documents/funds/${id}/verify`));
    } catch (e) { setResultado({ error: e.message }); }
    finally { setVerificando(null); }
  }

  if (!fondos.length) {
    return (
      <Card>
        <strong>Fondos de caja menor</strong>
        <Empty icon="○" title="Sin fondos abiertos"
               hint="Un fondo se abre entregando plata a un área, y arranca con ese monto como saldo." />
        {/* GOS-315 · El vacío EXPLICABA cómo se abre un fondo y no ofrecía
            hacerlo. Sin fondo no hay de dónde gastar, así que el módulo
            completo —cargar, presentar, autorizar, pagar, los soportes, las
            reglas de gasto— colgaba de algo que nadie podía crear desde la
            aplicación. Medido el día del arreglo: cero fondos. */}
        <AbrirFondo onAbierto={onRecargar} />
      </Card>
    );
  }

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <strong>Fondos de caja menor</strong>
        {/* Abrir también con fondos ya abiertos: cada área lleva el suyo, así
            que un botón que solo apareciera en el vacío dejaría abrir UNO. */}
        <AbrirFondo onAbierto={onRecargar} />
      </div>
      <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
        {fondos.map(f => {
          // GOS-463 · El vacío se decide con el ENTERO, no con el decimal.
          //
          // `balance` es REAL y acumula error de coma flotante: un fondo
          // vaciado a cero dejaba 1,88e-14 ahí, así que `balance <= 0` daba
          // FALSO y un fondo sin un peso no se marcaba vacío. El formateador
          // muestra «$0,00», o sea que la persona veía cero pesos y ninguna
          // señal de que se acabó.
          //
          // GOS-463 arregló la ruta para que entregue el saldo reconstruido
          // desde el entero, así que `balance` ya llega limpio. Esto va de
          // todas formas con `balance_minor` porque es EXACTO por
          // construcción: una comparación por igualdad sobre un entero no
          // depende de que nadie haya metido un decimal en el camino.
          const vacio = f.balance_minor != null
            ? Number(f.balance_minor) <= 0
            : Number(f.balance) <= 0;
          return (
            <div key={f.id} style={{ border: "1px solid var(--line)", borderRadius: 8,
                                     padding: "10px 12px" }}>
              <div style={{ display: "flex", justifyContent: "space-between",
                            alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                                flexWrap: "wrap" }}>
                    <strong style={{ ...mono, fontSize: 13.5 }}>{f.fund_code}</strong>
                    <span style={{ fontSize: 13 }}>{f.name}</span>
                    {f.area && <Chip tone="info">{f.area}</Chip>}
                    {!f.active && <Chip tone="warn">cerrado</Chip>}
                    {/* Un fondo en cero no está roto, pero no admite más gastos:
                        decirlo acá evita que alguien escriba el gasto entero
                        para enterarse al guardar. */}
                    {vacio && f.active && <Chip tone="danger">sin saldo</Chip>}
                  </div>
                  <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
                    Responde {f.holder_name || "—"} · asignado{" "}
                    {plata(f.assigned_amount, f.currency)}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: 11, color: "var(--muted)" }}>saldo</div>
                    <strong style={{ fontSize: 16 }}>{plata(f.balance, f.currency)}</strong>
                  </div>
                  <Btn onClick={() => verificar(f.id)} disabled={verificando === f.id}>
                    {verificando === f.id ? "Verificando…" : "Cuadrar"}
                  </Btn>
                </div>
              </div>

              {/* El resultado del cuadre. Es el control que hace útil tener el
                  saldo guardado: dos números que deberían coincidir delatan un
                  movimiento perdido o aplicado dos veces. */}
              {resultado && resultado.fund_id === f.id && (
                <Card tone={resultado.cuadra ? "ok" : "danger"} compact
                      style={{ marginTop: 10 }}>
                  {resultado.cuadra
                    ? <span style={{ fontSize: 13 }}>
                        El saldo cuadra con la suma de los movimientos:{" "}
                        {plata(resultado.balance_calculado, f.currency)}.
                      </span>
                    : <>
                        <strong style={{ fontSize: 13 }}>El saldo NO cuadra.</strong>
                        <div style={{ marginTop: 5, fontSize: 12.5 }}>
                          Guardado {plata(resultado.balance_guardado, f.currency)} ·
                          calculado {plata(resultado.balance_calculado, f.currency)}.
                          {resultado.detail ? ` ${resultado.detail}` : ""}
                        </div>
                      </>}
                </Card>
              )}
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 10 }}>
        <Btn variant="ghost" onClick={onRecargar}>Actualizar saldos</Btn>
      </div>
    </Card>
  );
}

// ─── La recomendación de topes ──────────────────────────────────────────────
//
// El dueño pidió «la caja estándar Colombia desde lo mínimo hasta lo máximo
// recomendado».
//
// LA ADVERTENCIA VA PRIMERO, Y NO ES FORMALIDAD
//
// No existe una norma colombiana que fije un mínimo ni un máximo de caja menor:
// eso es política interna de cada empresa. Si la pantalla mostrara las cifras
// sin decirlo, en dos semanas alguien estaría rechazando un gasto «porque la
// norma dice», citando un número que yo recomendé.
//
// Y cada cifra trae su razón. Un número sin razón no se puede discutir ni
// corregir: solo obedecer o ignorar, y las dos son malas.
function Recomendacion() {
  const r = useDatos("/cash-documents/expense-rules/recommended");
  if (r.cargando) return <p style={{ fontSize: 13, opacity: .6 }}>Cargando…</p>;
  if (!r.datos?.recomendacion) return null;

  const rec = r.datos.recomendacion;
  const filas = [
    ["Fondo por área", rec.fondo_por_area,
      `${rec.fondo_por_area.minimo_uvt} a ${rec.fondo_por_area.maximo_uvt} UVT`,
      `${plata(rec.fondo_por_area.minimo_pesos)} a ${plata(rec.fondo_por_area.maximo_pesos)}`],
    ["Gasto individual", rec.gasto_individual,
      `hasta ${rec.gasto_individual.maximo_uvt} UVT`,
      `hasta ${plata(rec.gasto_individual.maximo_pesos)}`],
    ["Reponer el fondo", rec.reposicion,
      `al quedar en ${rec.reposicion.cuando_quede_en_pct} %`, "—"],
  ];

  return (
    <div style={{ marginTop: 14 }}>
      <Card tone="warn" compact>
        <strong style={{ fontSize: 13 }}>Antes de las cifras</strong>
        <p style={{ margin: "5px 0 0", fontSize: 12.5 }}>{r.datos.advertencia}</p>
      </Card>

      <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
        {filas.map(([nombre, obj, enUvt, enPesos]) => (
          <div key={nombre} style={{ border: "1px solid var(--line)", borderRadius: 8,
                                     padding: "10px 12px" }}>
            <div style={{ display: "flex", gap: 10, alignItems: "baseline",
                          flexWrap: "wrap" }}>
              <strong style={{ fontSize: 13.5 }}>{nombre}</strong>
              <Chip tone="info" mono>{enUvt}</Chip>
              {enPesos !== "—" && (
                <span style={{ fontSize: 12.5, color: "var(--muted)" }}>{enPesos}</span>
              )}
            </div>
            <p style={{ margin: "6px 0 0", fontSize: 12.5 }}>{obj.razon}</p>
          </div>
        ))}
      </div>

      <p style={{ margin: "12px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
        {r.datos.como_aplicarla}
      </p>

      {/* En UVT y no en pesos, porque un tope en pesos queda viejo cada enero y
          la UVT se actualiza por resolución de la DIAN. */}
      {r.datos.uvt_usada && (
        <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
          Calculado con la UVT de {r.datos.uvt_usada.year}
          {r.datos.uvt_usada.confirmed ? "" : " (NO en firme)"}:{" "}
          {plata(r.datos.uvt_usada.value)} · {r.datos.uvt_usada.source}
        </p>
      )}
    </div>
  );
}

// ─── Cargar un movimiento ───────────────────────────────────────────────────

function Cargar({ tipos, fondos, onCargado, onCancelar }) {
  const [tipo, setTipo] = useState("RECIBO_CAJA_MENOR");
  const [campos, setCampos] = useState({
    fund_id: "", counterparty_name: "", concept: "", expense_category: "",
    doc_date: new Date().toISOString().slice(0, 10), currency: "COP",
    amount: "", area: "", payment_method: "", reference: "", advance_id: "",
  });
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);

  // La clave se genera UNA VEZ por formulario abierto, no por envío. Dos clics
  // traen la misma clave y el servidor devuelve el documento que ya creó; dos
  // gastos distintos traen claves distintas. Generada en cada clic, el doble
  // clic descontaría el fondo dos veces por un solo gasto.
  const clave = useMemo(() => `cj-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, []);

  const def = (tipos || []).find(t => t.tipo === tipo) || {};
  const set = (k, v) => setCampos(c => ({ ...c, [k]: v }));

  const fondo = fondos.find(f => String(f.id) === String(campos.fund_id));
  const monto = Number(String(campos.amount).replace(/[^\d.-]/g, "")) || 0;
  // GOS-463 · Esta resta sigue en decimales, y queda dicho por qué.
  //
  // `fondo.balance` ya llega limpio —la ruta lo reconstruye desde el entero—,
  // así que el residuo de coma flotante que hacía fallar el marcador de vacío
  // no está acá. Lo que sigue siendo cierto es que es una resta de decimales en
  // el navegador.
  //
  // NO la pasé a unidades menores porque para eso haría falta el exponente de
  // cada moneda, y el frontend no lo tiene: agregarlo sería una SEGUNDA tabla
  // de monedas, y una regla escrita dos veces se arregla una sola. Este número
  // es solo la vista previa; quien decide si el gasto alcanza es el servidor, y
  // ahí la resta la hace el motor de dinero con enteros.
  const quedaria = fondo ? Number(fondo.balance) - monto : null;

  async function cargar(e) {
    e.preventDefault();
    setEnviando(true); setError(null);
    try {
      const r = await apiFetch("/cash-documents", { method: "POST", body: {
        doc_type: tipo, ...campos,
        fund_id: campos.fund_id || undefined,
        advance_id: campos.advance_id || undefined,
        idempotency_key: clave,
      } });
      onCargado?.(r);
    } catch (e2) { setError(e2.message); }
    finally { setEnviando(false); }
  }

  return (
    <Card>
      <strong>Cargar un movimiento</strong>

      <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
        {Object.keys(NOMBRE_TIPO).map(t => (
          <Btn key={t} variant={tipo === t ? "primary" : "default"}
               onClick={() => setTipo(t)}>
            {NOMBRE_TIPO[t]}
          </Btn>
        ))}
      </div>

      {/* La dirección se muestra, no se pide: la decide el tipo. */}
      <p style={{ margin: "10px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
        {def.direction === "ENTRADA" ? "Entra dinero." : "Sale dinero."}
        {def.deFondo && " Se descuenta del fondo del área."}
        {def.requiereAuth && " Necesita autorización de otra persona antes de pagarse."}
      </p>

      <form style={{ marginTop: 14, display: "grid", gap: 10 }} onSubmit={cargar}>
        {def.deFondo && (
          <Field label="De qué fondo *"
                 hint={fondo
                   ? `Saldo hoy: ${plata(fondo.balance, fondo.currency)}`
                   : "El gasto se descuenta de este fondo."}>
            <select style={inp} value={campos.fund_id} disabled={enviando}
                    onChange={e => {
                      set("fund_id", e.target.value);
                      const f = fondos.find(x => String(x.id) === e.target.value);
                      if (f) set("currency", f.currency);
                    }}>
              <option value="">Elija…</option>
              {fondos.filter(f => f.active).map(f => (
                <option key={f.id} value={f.id}>
                  {f.fund_code} — {f.name} ({plata(f.balance, f.currency)})
                </option>
              ))}
            </select>
          </Field>
        )}

        {/* EL SALDO QUE QUEDARÍA, ANTES DE GUARDAR.
            De nada sirve enterarse de que no alcanza después de escribir todo,
            y menos si se está de pie al lado de una tienda de pueblo. */}
        {def.deFondo && fondo && monto > 0 && (
          <Card tone={quedaria < 0 ? "danger" : "surface"} compact>
            <span style={{ fontSize: 13 }}>
              {quedaria < 0
                ? `No alcanza: el fondo tiene ${plata(fondo.balance, fondo.currency)} ` +
                  `y el gasto es de ${plata(monto, fondo.currency)}. Hay que reponer ` +
                  `el fondo con un recibo de caja antes.`
                : `Después de este gasto el fondo queda en ` +
                  `${plata(quedaria, fondo.currency)}.`}
            </span>
          </Card>
        )}

        {tipo === "LEGALIZACION_VIATICOS" && (
          <Field label="Número del anticipo que legaliza *"
                 hint="Lo que se gastó por encima del anticipo no se legaliza: se pide como reembolso aparte.">
            <input style={inp} value={campos.advance_id} disabled={enviando}
                   onChange={e => set("advance_id", e.target.value)}
                   placeholder="identificador del comprobante de egreso" />
          </Field>
        )}

        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
          <Field label={def.direction === "ENTRADA" ? "De quién se recibió *" : "A quién se le pagó *"}>
            <input style={inp} value={campos.counterparty_name} disabled={enviando}
                   onChange={e => set("counterparty_name", e.target.value)}
                   placeholder="Tienda La Finca" />
          </Field>

          <Field label="Cuánto *">
            <input style={inp} value={campos.amount} disabled={enviando}
                   inputMode="decimal" placeholder="500000"
                   onChange={e => set("amount", e.target.value)} />
          </Field>

          <Field label="Cuándo *" hint="No puede ser futura: la plata ya se movió.">
            <input type="date" style={inp} value={campos.doc_date} disabled={enviando}
                   onChange={e => set("doc_date", e.target.value)} />
          </Field>

          <Field label="Moneda">
            <select style={inp} value={campos.currency} disabled={enviando || !!fondo}
                    onChange={e => set("currency", e.target.value)}>
              {["COP", "BRL", "USD"].map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
        </div>

        <Field label="Por qué *"
               hint="Es lo que explica el movimiento. Sin concepto, en una revisión no se puede defender.">
          <input style={inp} value={campos.concept} disabled={enviando}
                 onChange={e => set("concept", e.target.value)}
                 placeholder="Almuerzos de la cuadrilla en el cargue" />
        </Field>

        <div style={{ display: "grid", gap: 10,
                      gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
          <Field label="Categoría de gasto"
                 hint="Los topes por categoría están pendientes de fijar: hoy el gasto entra sin comprobarse contra ninguno.">
            <input style={inp} value={campos.expense_category} disabled={enviando}
                   onChange={e => set("expense_category", e.target.value.toUpperCase())}
                   placeholder="ALIMENTACION" />
          </Field>
          <Field label="Área">
            <input style={inp} value={campos.area} disabled={enviando}
                   onChange={e => set("area", e.target.value.toUpperCase())} />
          </Field>
          <Field label="Cómo se pagó">
            <input style={inp} value={campos.payment_method} disabled={enviando}
                   onChange={e => set("payment_method", e.target.value)}
                   placeholder="efectivo" />
          </Field>
        </div>

        {error && <div style={{ fontSize: 13, color: "var(--danger-fg)" }}>{error}</div>}

        <div style={{ display: "flex", gap: 8 }}>
          <Btn variant="primary" type="submit"
               disabled={enviando || !campos.counterparty_name || !campos.concept ||
                         !campos.amount || quedaria < 0}>
            {enviando ? "Guardando…" : "Guardar"}
          </Btn>
          <Btn variant="ghost" type="button" disabled={enviando} onClick={onCancelar}>
            Cancelar
          </Btn>
        </div>
      </form>
    </Card>
  );
}

// ─── El movimiento abierto ──────────────────────────────────────────────────

function Detalle({ id, onCambio, onCerrar }) {
  const d = useDatos(`/cash-documents/${id}`);
  const [obrando, setObrando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [respuesta, setRespuesta] = useState(null);
  const [motivo, setMotivo] = useState("");
  const [sinAuth, setSinAuth] = useState(false);

  const doc = d.datos?.document;

  // GOS-313 · EL MANEJADOR DESCARTABA LA RESPUESTA DEL SERVIDOR.
  //
  // Antes era `await apiFetch(...)` sin guardar nada, y después una frase fija
  // escrita acá. O sea que NINGÚN campo que el servidor devuelva en una acción
  // de caja menor podía llegar a la pantalla: morían los cuatro —el aviso de
  // que el informe no llegó a nadie, a quién sí llegó, la cuenta por cobrar, y
  // lo que volvió al fondo—.
  //
  // Arreglar solo el aviso habría dejado la causa viva para el siguiente campo
  // que alguien agregue, así que lo que cambia es el manejador. La frase fija
  // se conserva como encabezado —dice qué se intentó— y debajo va lo que el
  // servidor contestó, que es lo que de verdad pasó.
  async function accion(path, body, exito) {
    setObrando(true); setAviso(null); setRespuesta(null);
    try {
      const r = await apiFetch(path, { method: "POST", body });
      setAviso({ t: "ok", m: exito });
      setRespuesta(r || null);
      d.recargar();
      onCambio?.();
    } catch (e) { setAviso({ t: "danger", m: e.message }); }
    finally { setObrando(false); }
  }

  if (d.cargando) return <Card><span style={{ opacity: .6 }}>Cargando…</span></Card>;
  if (!doc) return <Card tone="danger">No se encontró el movimiento.</Card>;

  const i = d.datos.integridad;

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <strong style={mono}>{doc.doc_number}</strong>
          <Chip tone="info">{NOMBRE_TIPO[doc.doc_type] || doc.doc_type}</Chip>
          <Chip tone={doc.direction === "ENTRADA" ? "ok" : "neutral"}>
            {doc.direction === "ENTRADA" ? "entra" : "sale"}
          </Chip>
          <Chip tone={TONO[doc.state] || "neutral"}>{doc.state}</Chip>
        </div>
        <Btn variant="ghost" onClick={onCerrar}>Cerrar</Btn>
      </div>

      {aviso && (
        <Card tone={aviso.t === "ok" ? "ok" : "danger"} compact style={{ marginTop: 10 }}>
          {aviso.m}
        </Card>
      )}

      {i && i.cuadra === false && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>
          <strong>El contenido cambió después de crearse.</strong>
          <p style={{ margin: "5px 0 0", fontSize: 12.5 }}>{i.detail}</p>
        </Card>
      )}

      <div style={{ marginTop: 12, display: "grid", gap: 4, fontSize: 13.5 }}>
        {[["Monto", plata(doc.amount, doc.currency)],
          [doc.direction === "ENTRADA" ? "De" : "A", doc.counterparty_name],
          ["Concepto", doc.concept],
          ["Fecha", fmtFecha(doc.doc_date)],
          ["Área", doc.area], ["Categoría", doc.expense_category],
          ["Cómo se pagó", doc.payment_method],
          ["Motivo del rechazo", doc.rejection_reason],
          ["Queda a cargo de", doc.owed_by_user_id ? `usuario ${doc.owed_by_user_id}` : null],
          ["Monto a cobrar", doc.owed_amount ? plata(doc.owed_amount, doc.currency) : null],
          ["Motivo de la anulación", doc.annulled_reason]]
          .filter(([, v]) => v !== null && v !== undefined && v !== "")
          .map(([k, v]) => (
            <div key={k} style={{ display: "flex", gap: 10,
                                  borderBottom: "1px solid var(--line)", padding: "5px 0" }}>
              <span style={{ minWidth: 160, color: "var(--muted)", fontSize: 12 }}>{k}</span>
              <span style={{ wordBreak: "break-word" }}>{String(v)}</span>
            </div>
          ))}
      </div>

      {/* Los botones dicen lo que pasa, no el nombre del estado. Y solo aparecen
          los que el estado admite: mostrar uno que el servidor va a rechazar
          enseña que el sistema falla. */}
      <div style={{ marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap" }}>
        {doc.state === "BORRADOR" && (
          <Btn variant="primary" disabled={obrando}
               onClick={() => accion(`/cash-documents/${id}/present`, {},
                 "Presentado. Queda esperando autorización.")}>
            Presentar para autorización
          </Btn>
        )}
        {doc.state === "PRESENTADO" && (
          <>
            <Btn variant="primary" disabled={obrando}
                 onClick={() => accion(`/cash-documents/${id}/authorize`, {},
                   "Autorizado.")}>
              Autorizar
            </Btn>
            <span style={{ fontSize: 12, color: "var(--muted)", alignSelf: "center" }}>
              Quien lo cargó no puede autorizarlo.
            </span>
          </>
        )}
        {doc.state === "AUTORIZADO" && (
          <Btn variant="primary" disabled={obrando}
               onClick={() => accion(`/cash-documents/${id}/pay`, {}, "Marcado como pagado.")}>
            Marcar como pagado
          </Btn>
        )}
      </div>

      {/* GOS-313 · LO QUE EL SERVIDOR CONTESTÓ. Va arriba del formulario, donde
          se ve sin desplazarse, porque lo primero que alguien quiere saber
          después de no autorizar un gasto es si el informe salió.

          MEDIDO el día del arreglo: las dos áreas —recursos humanos y
          seguridad— existen en el catálogo y NADIE ocupa el cargo, así que el
          informe que el dueño pidió no le llegaba a nadie. Y la pantalla decía
          «No autorizado, y queda a cargo de quien lo gastó», una frase fija,
          siempre la misma. Quien rechaza creía que informó. */}
      {respuesta && (
        <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
          {respuesta.aviso_informe && (
            <Card tone="warn" compact>
              <strong style={{ fontSize: 13.5 }}>El informe no llegó a nadie</strong>
              <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
                {respuesta.aviso_informe}
              </p>
            </Card>
          )}

          {/* A quién SÍ llegó. Se muestra siempre que haya informe, no solo
              cuando falló: sin esto, «no llegó a recursos humanos» no se puede
              distinguir de «esta pantalla no sabe mirar». */}
          {respuesta.informe && (
            <Card compact>
              <strong style={{ fontSize: 13.5 }}>A quién se informó</strong>
              <div style={{ marginTop: 6, fontSize: 12.5, display: "grid", gap: 3 }}>
                {Object.entries(respuesta.informe).map(([area, r]) => (
                  <div key={area}>
                    <span style={{ color: "var(--muted)" }}>{area}: </span>
                    {r.notificados?.length
                      ? r.notificados.map(n => n.name).join(", ")
                      : <em style={{ opacity: 0.75 }}>nadie</em>}
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* La cuenta por cobrar es plata que alguien debe. No verla al
              rechazar hace creer que el rechazo no tuvo consecuencia. */}
          {respuesta.deuda && (
            <Card tone="warn" compact>
              <strong style={{ fontSize: 13.5 }}>Quedó una cuenta por cobrar</strong>
              {/* LOS NOMBRES SE LEYERON DEL SERVICIO, no se adivinaron: mi
                  primera versión escribió `monto`, `moneda` y `a_cargo_de`, y
                  los reales son `owed_amount`, `owed_by` y un `aviso` propio.
                  Tres nombres inventados que en JavaScript no fallan: habrían
                  pintado una tarjeta vacía que parece «no hay deuda». */}
              <div style={{ marginTop: 4, fontSize: 12.5 }}>
                <strong>{respuesta.deuda.owed_amount}</strong>
                {respuesta.deuda.owed_by ? ` a cargo de ${respuesta.deuda.owed_by}` : ""}
              </div>
              {/* La advertencia del servicio va COMPLETA: dice que esto no es un
                  descuento de nómina, que es la parte que puede volverse
                  ilegal si alguien la da por hecha. */}
              <p style={{ margin: "6px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
                {respuesta.deuda.aviso}
              </p>
            </Card>
          )}

          {respuesta.devuelto_al_fondo != null && (
            <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
              Volvieron {respuesta.devuelto_al_fondo} al fondo.
            </div>
          )}
        </div>
      )}

      {/* Rechazar y anular piden motivo. En el rechazo el motivo le llega a quien
          cargó el gasto, y la plata vuelve al fondo. */}
      {["PRESENTADO", "BORRADOR", "AUTORIZADO", "PAGADO"].includes(doc.state) && (
        <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--line)",
                      display: "grid", gap: 9 }}>
          <Field label={doc.state === "PRESENTADO" ? "No lo autorizo, porque…" : "Anular, porque…"}
                 hint={doc.state === "PRESENTADO"
                   ? "El motivo le llega a quien lo cargó, y la plata vuelve al fondo."
                   : "Un soporte de movimiento de dinero no se anula sin decir por qué."}>
            <input style={inp} value={motivo} disabled={obrando}
                   onChange={e => setMotivo(e.target.value)} />
          </Field>
          {/* LA CASILLA ES APARTE Y NO SE DEDUCE DEL MOTIVO ESCRITO.
              «Si no hay gastos autorizados, los paga quien gastó sin
              autorización», dijo el dueño. Pero un rechazo por falta de un
              recibo no es lo mismo que uno por haber gastado sin permiso, y
              confundirlos le cobraría a alguien por un papel que falta. */}
          {doc.state === "PRESENTADO" && (
            <label style={{ display: "flex", gap: 8, alignItems: "flex-start",
                            fontSize: 12.5, cursor: "pointer" }}>
              <input type="checkbox" checked={sinAuth} disabled={obrando}
                     onChange={e => setSinAuth(e.target.checked)}
                     style={{ marginTop: 2 }} />
              <span>
                Gastó <strong>sin autorización</strong>: queda a su cargo.
                <span style={{ display: "block", color: "var(--muted)", fontSize: 11.5 }}>
                  Deja una cuenta por cobrar a quien lo cargó. No es un descuento
                  de nómina: eso exige su autorización escrita.
                </span>
              </span>
            </label>
          )}

          <div style={{ display: "flex", gap: 8 }}>
            {doc.state === "PRESENTADO" && (
              <Btn variant="danger" disabled={obrando || !motivo.trim()}
                   onClick={() => accion(`/cash-documents/${id}/reject`,
                     { reason: motivo.trim(), sin_autorizacion: sinAuth },
                     sinAuth
                       ? "No autorizado, y queda a cargo de quien lo gastó."
                       : "No autorizado. El motivo le llegó a quien lo cargó.")}>
                No autorizar
              </Btn>
            )}
            <Btn variant="danger" disabled={obrando || !motivo.trim()}
                 onClick={() => accion(`/cash-documents/${id}/annul`,
                   { reason: motivo.trim() }, "Anulado.")}>
              Anular
            </Btn>
          </div>
        </div>
      )}

      {/* GOS-180 · Los soportes. El pago se BLOQUEA sin ellos y no había
          pantalla para adjuntarlos: la regla era correcta y no había manera de
          satisfacerla. Las clases vienen del servidor, no escritas acá. */}
      <div style={{ marginTop: 16 }}>
        <Adjuntos
          prefijo="cash-documents"
          documentId={id}
          faltan={d.datos.faltan ?? []}
          onCargado={() => { d.recargar(); onCambio?.(); }} />
      </div>

      {(d.datos.events ?? []).length > 0 && (
        <div style={{ marginTop: 16 }}>
          <strong style={{ fontSize: 13 }}>Historia</strong>
          <div style={{ marginTop: 6, display: "grid", gap: 4 }}>
            {d.datos.events.map(e => (
              <div key={e.id} style={{ fontSize: 12, color: "var(--muted)" }}>
                <span style={mono}>{e.event_kind}</span>
                {e.from_state && ` · ${e.from_state} → ${e.to_state}`}
                {` · ${e.occurred_at}`}
                {e.detail && ` · ${e.detail}`}
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

// ─── El panel ───────────────────────────────────────────────────────────────

export function CashDocumentsPanel() {
  const lista = useDatos("/cash-documents?limit=100");
  const fondosD = useDatos("/cash-documents/funds");
  const tiposD = useDatos("/cash-documents/types");
  const reglasD = useDatos("/cash-documents/expense-rules");
  const deudasD = useDatos("/cash-documents/owed");
  const uvtD = useDatos("/cash-documents/uvt");
  const [verRecomendacion, setVerRecomendacion] = useState(false);
  const [creandoRegla, setCreandoRegla] = useState(false);

  const [cargando, setCargando] = useState(false);
  const [abierto, setAbierto] = useState(null);
  const [aviso, setAviso] = useState(null);

  const docs = lista.datos?.documents ?? [];
  const fondos = fondosD.datos?.funds ?? [];
  const esperando = docs.filter(d => d.state === "PRESENTADO").length;

  const entra = docs.filter(d => d.direction === "ENTRADA" && d.state !== "ANULADO")
                    .reduce((s, d) => s + Number(d.amount || 0), 0);
  const sale = docs.filter(d => d.direction === "SALIDA" && d.state !== "ANULADO")
                   .reduce((s, d) => s + Number(d.amount || 0), 0);

  return (
    <PanelShell
      titulo="Caja y Egresos" mitico="PLUTO"
      subtitulo="Dios de la riqueza guardada, que responde por lo que entra y lo que sale. Recibos de caja, comprobantes de egreso, caja menor por área y legalización de viáticos."
      cargando={lista.cargando} error={lista.error}
      acciones={!cargando && (
        <Btn variant="primary" onClick={() => { setCargando(true); setAviso(null); }}>
          Cargar movimiento
        </Btn>
      )}
      onRecargar={() => { lista.recargar(); fondosD.recargar(); reglasD.recargar();
                          deudasD.recargar(); uvtD.recargar(); setAbierto(null); }}
    >
      {aviso && <Card tone={aviso.t === "ok" ? "ok" : "warn"}>{aviso.m}</Card>}

      {/* El aviso de los topes sin fijar va arriba y siempre: un gasto que entra
          sin comprobarse contra ningún tope no debería parecer aprobado. */}
      {reglasD.datos?.aviso && (
        <Card tone="warn" compact>{reglasD.datos.aviso}</Card>
      )}

      <div style={{ display: "grid", gap: 12,
                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <Stat label="Esperan autorización" value={esperando}
              tone={esperando ? "warn" : "ok"}
              hint={esperando ? "Alguien distinto de quien los cargó" : "Nada pendiente"} />
        <Stat label="Entró" value={plata(entra)} tone="ok" />
        <Stat label="Salió" value={plata(sale)} />
        <Stat label="Fondos abiertos" value={fondos.filter(f => f.active).length} />
      </div>

      {cargando && (
        <Cargar tipos={tiposD.datos?.tipos ?? []} fondos={fondos}
                onCancelar={() => setCargando(false)}
                onCargado={(r) => {
                  setCargando(false);
                  lista.recargar(); fondosD.recargar();
                  setAbierto(r.id);
                  setAviso({ t: r.aviso ? "warn" : "ok",
                             m: r.deduplicado
                               ? `Este formulario ya se había enviado: se abre el ` +
                                 `movimiento ${r.doc_number} que creó. El fondo se ` +
                                 `descontó una sola vez.`
                               : `Guardado ${r.doc_number}.` + (r.aviso ? ` ${r.aviso}` : "") });
                }} />
      )}

      {abierto && (
        <Detalle id={abierto} onCerrar={() => setAbierto(null)}
                 onCambio={() => { lista.recargar(); fondosD.recargar();
                                   deudasD.recargar(); }} />
      )}

      {/* ─── Lo que se le debe a la empresa ─────────────────────────────────
          «Si no hay gastos autorizados, los paga quien gastó sin autorización.»

          Va ARRIBA de los movimientos y no en una pestaña aparte: una deuda que
          hay que ir a buscar no la cobra nadie. */}
      {(deudasD.datos?.deudas ?? []).length > 0 && (
        <Card tone="warn">
          <strong>Gastos sin autorización pendientes de cobro</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 12.5 }}>
            {deudasD.datos.nota}
          </p>
          <Table head={["Documento", "Quién debe", "Concepto", "Fecha", "Monto"]}>
            {deudasD.datos.deudas.map(d => (
              <tr key={d.id}>
                <td style={{ padding: "8px 13px", ...mono }}>{d.doc_number}</td>
                <td style={{ padding: "8px 13px" }}>
                  {d.debe_name || d.debe_username || "—"}
                </td>
                <td style={{ padding: "8px 13px" }}>{d.concept}</td>
                <td style={{ padding: "8px 13px" }}>{fmtFecha(d.doc_date)}</td>
                <td style={{ padding: "8px 13px" }}>
                  {plata(d.owed_amount, d.currency)}
                </td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <Fondos fondos={fondos} onRecargar={() => fondosD.recargar()} />

      {/* ─── La recomendación de topes ───────────────────────────────────────
          Se pide, no aparece sola. Una recomendación que aparece sembrada se lee
          al mes siguiente como una decisión que alguien tomó. */}
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <div>
            <strong>Topes de gasto</strong>
            <p style={{ margin: "5px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
              {(reglasD.datos?.reglas ?? []).length === 0
                ? "Ninguno registrado: los gastos entran sin comprobarse contra un tope."
                : `${reglasD.datos.reglas.length} tope(s) registrado(s).`}
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Btn onClick={() => setVerRecomendacion(v => !v)}>
              {verRecomendacion ? "Ocultar" : "Ver la recomendación"}
            </Btn>
            {/* GOS-316 · Crear la regla. El sistema RECOMENDABA topes y no
                había dónde aceptarlos: lo único que se podía hacer con la
                recomendación era leerla, y copiar cifras a mano es donde se
                pierde un cero. */}
            <Btn variant="primary" onClick={() => setCreandoRegla(v => !v)}>
              {creandoRegla ? "Cancelar" : "Crear un tope"}
            </Btn>
          </div>
        </div>

        {creandoRegla && (
          <CrearReglaDeGasto
            recomendacion={reglasD.datos?.recomendacion ?? null}
            onCreada={() => { setCreandoRegla(false); reglasD.recargar(); }} />
        )}

        {(reglasD.datos?.reglas ?? []).length > 0 && (
          <div style={{ marginTop: 12 }}>
            {/* GOS-316 · Las OTRAS DOS palancas, que la tabla no mostraba. Quien
                    mira los topes tiene que poder ver si la categoría exige
                    soporte y desde cuánto pide autorización: son las que
                    GOS-92 conectó, y una palanca que no se ve es una que
                    nadie sabe si está puesta. */}
            <Table head={["Categoría", "Tope", "Autoriza desde", "Soporte",
                          "De dónde viene", "Nota"]}>
              {reglasD.datos.reglas.map(r => (
                <tr key={r.id}>
                  <td style={{ padding: "8px 13px" }}>{r.expense_category}</td>
                  <td style={{ padding: "8px 13px" }}>
                    {plata(r.max_amount, r.currency)}
                    {r.max_uvt ? ` (${r.max_uvt} UVT)` : ""}
                  </td>
                  {/* El CERO se escribe «siempre», no se confunde con vacío:
                      son dos reglas distintas y `||` las haría una sola. */}
                  <td style={{ padding: "8px 13px" }}>
                    {r.requires_auth_above === 0 ? "siempre"
                      : r.requires_auth_above == null ? "—"
                      : plata(r.requires_auth_above, r.currency)}
                  </td>
                  <td style={{ padding: "8px 13px" }}>
                    {r.requires_attachment
                      ? <Chip tone="info">exige</Chip>
                      : <span style={{ opacity: .7 }}>no</span>}
                  </td>
                  <td style={{ padding: "8px 13px" }}>
                    {/* De dónde viene la regla se MUESTRA. Una que yo sugerí no
                        puede parecer una que fijó la empresa, ni una
                        recomendación tener aire de norma. */}
                    <Chip tone={r.origin === "NORMA" ? "danger"
                              : r.origin === "RECOMENDACION" ? "info" : "neutral"}>
                      {r.origin === "RECOMENDACION" ? "sugerido"
                        : r.origin === "NORMA" ? "norma" : "la empresa"}
                    </Chip>
                  </td>
                  <td style={{ padding: "8px 13px", fontSize: 12 }}>{r.note || "—"}</td>
                </tr>
              ))}
            </Table>
          </div>
        )}

        {verRecomendacion && <Recomendacion />}
      </Card>

      {/* La UVT y el umbral de pagos en efectivo, en pesos. «100 UVT» no le dice
          nada a quien está pagando un ganado en una finca. */}
      {uvtD.datos?.vigente && (
        <Card tone={uvtD.datos.aviso ? "warn" : "surface"} compact>
          <div style={{ fontSize: 12.5 }}>
            <strong>UVT {uvtD.datos.vigente.year}: </strong>
            {plata(uvtD.datos.vigente.value)} · pago individual en efectivo
            sobre {uvtD.datos.pago_individual_uvt} UVT ={" "}
            {plata(uvtD.datos.pago_individual_pesos)}.
            <div style={{ marginTop: 5, color: "var(--muted)" }}>
              {uvtD.datos.nota}
            </div>
            {uvtD.datos.aviso && (
              <div style={{ marginTop: 5 }}><strong>{uvtD.datos.aviso}</strong></div>
            )}
          </div>
        </Card>
      )}

      <Card>
        <strong>Movimientos</strong>
        <div style={{ marginTop: 12 }}>
          {docs.length === 0
            ? <Empty icon="○" title="Sin movimientos"
                     hint="Cada peso que entra y sale deja su soporte acá." />
            : (
              <Table head={["Número", "Tipo", "", "Con quién", "Fecha", "Monto", "Estado", ""]}>
                {docs.map(d => (
                  <tr key={d.id}>
                    <td style={{ padding: "8px 13px", ...mono }}>{d.doc_number}</td>
                    <td style={{ padding: "8px 13px", fontSize: 12.5 }}>
                      {NOMBRE_TIPO[d.doc_type] || d.doc_type}
                    </td>
                    <td style={{ padding: "8px 13px" }}>
                      <Chip tone={d.direction === "ENTRADA" ? "ok" : "neutral"}>
                        {d.direction === "ENTRADA" ? "entra" : "sale"}
                      </Chip>
                    </td>
                    <td style={{ padding: "8px 13px" }}>{d.counterparty_name}</td>
                    <td style={{ padding: "8px 13px" }}>{fmtFecha(d.doc_date)}</td>
                    <td style={{ padding: "8px 13px" }}>{plata(d.amount, d.currency)}</td>
                    <td style={{ padding: "8px 13px" }}>
                      <Chip tone={TONO[d.state] || "neutral"}>{d.state}</Chip>
                    </td>
                    <td style={{ padding: "8px 13px" }}>
                      <Btn onClick={() => setAbierto(d.id)}>Abrir</Btn>
                    </td>
                  </tr>
                ))}
              </Table>
            )}
        </div>
      </Card>
    </PanelShell>
  );
}

export default CashDocumentsPanel;
