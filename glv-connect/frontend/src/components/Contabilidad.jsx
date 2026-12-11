// GOS-223 · P3 · EL LIBRO PROPIO.
//
// El dueño contestó que no hay programa contable —trabajan en Excel— y que
// quiere programa propio para el grupo.
//
// LO QUE ESTA PANTALLA TIENE QUE HACER BIEN, Y ES UNA SOLA COSA
//
// Que el descuadre se vea MIENTRAS SE TECLEA, no al guardar. Un asiento de
// veinte líneas que se rechaza al final obliga a buscar la diferencia a mano,
// y es la forma más segura de que alguien «cuadre» el asiento metiéndole una
// línea cualquiera. Así que el total de débitos, el de créditos y la
// diferencia están siempre a la vista, y el botón de contabilizar está
// deshabilitado mientras no cuadre: el aviso llega antes de intentar.
//
// Y lo que NO hace: no ofrece editar ni borrar un comprobante contabilizado.
// El servidor lo prohíbe —se reversa— y ofrecer lo que va a ser rechazado
// enseña que los botones mienten.

import React, { useState, useMemo } from "react";
import { apiFetch } from "../api.js";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { PanelShell, useDatos, Cifras, Lista } from "./ui/Panel.jsx";
import { useAccion, AccionConMotivo } from "./ui/Acciones.jsx";

const inp = { width: "100%", padding: "6px 8px", border: "1px solid var(--line)",
              borderRadius: 6, background: "var(--surface)", color: "var(--text)" };

// Los importes se muestran con separador de miles y dos decimales, y se leen
// de unidades menores enteras. Dividir en la pantalla es seguro porque acá no
// se suma nada: lo que suma es el servidor.
function pesos(menores) {
  const n = Number(menores || 0) / 100;
  return n.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ─── Catálogo de cuentas ────────────────────────────────────────────────────

function Catalogo() {
  const cuentas = useDatos("/accounting/accounts?inactivas=1");
  const { obrando, correr, Aviso } = useAccion({ onHecho: cuentas.recargar });
  const [nueva, setNueva] = useState({ code: "", name: "", nature: "", requires_third_party: false });

  const lista = cuentas.datos?.cuentas || [];
  const clases = lista.filter(c => c.level === 1);

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
                    marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
        <strong>Catálogo de cuentas</strong>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <Chip tone="neutral">{lista.length} cuentas</Chip>
          {clases.length === 0 && (
            <Btn variant="primary" disabled={obrando}
              onClick={() => correr(() => apiFetch("/accounting/accounts/seed", { method: "POST" }),
                "Las nueve clases del PUC quedaron sembradas")}>
              Sembrar las clases del PUC
            </Btn>
          )}
        </div>
      </div>

      {clases.length === 0 && (
        <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
          El catálogo está vacío. El botón siembra las <strong>nueve clases</strong> del
          PUC colombiano (Decreto 2650 de 1993), que es estructura. Las cuentas y
          subcuentas las crea usted: el sistema no le inventa un plan de cuentas,
          porque entonces no sabría cuáles eligió su contador.
        </p>
      )}

      <Aviso />
      {/* Un 500 que se ve como «no hay cuentas» hace que alguien siembre el
          catálogo dos veces, o que crea que se le borró. */}
      {cuentas.error && <Fallo error={cuentas.error} que="el catálogo de cuentas"
        onRecargar={cuentas.recargar} />}

      <div style={{ display: "grid", gridTemplateColumns: "100px 1fr 130px auto",
                    gap: 8, alignItems: "end", marginBottom: 12 }}>
        <Field label="Código">
          <input style={inp} value={nueva.code} inputMode="numeric"
            placeholder="1105"
            onChange={e => setNueva({ ...nueva, code: e.target.value })} />
        </Field>
        <Field label="Nombre">
          <input style={inp} value={nueva.name} placeholder="Caja"
            onChange={e => setNueva({ ...nueva, name: e.target.value })} />
        </Field>
        <Field label="Naturaleza"
          hint="Vacío hereda la de su clase">
          <select style={inp} value={nueva.nature}
            onChange={e => setNueva({ ...nueva, nature: e.target.value })}>
            <option value="">según la clase</option>
            <option value="DEBITO">Débito</option>
            <option value="CREDITO">Crédito</option>
          </select>
        </Field>
        <Btn variant="primary" disabled={obrando || !nueva.code.trim() || !nueva.name.trim()}
          onClick={() => correr(() => apiFetch("/accounting/accounts", {
            method: "POST",
            body: { code: nueva.code.trim(), name: nueva.name.trim(),
                    nature: nueva.nature || undefined,
                    requires_third_party: nueva.requires_third_party },
          }), "Cuenta creada").then(() => setNueva({ code: "", name: "", nature: "", requires_third_party: false }))}>
          Crear cuenta
        </Btn>
      </div>
      <label style={{ fontSize: 12, color: "var(--muted)", display: "block", marginBottom: 12 }}>
        <input type="checkbox" checked={nueva.requires_third_party}
          onChange={e => setNueva({ ...nueva, requires_third_party: e.target.checked })} />
        {" "}exige tercero (un saldo por cobrar sin saber de quién no se puede cobrar)
      </label>

      <p style={{ fontSize: 12, color: "var(--muted)" }}>
        La jerarquía se lee de la <strong>longitud del código</strong>: 1 dígito es
        clase, 2 grupo, 4 cuenta, 6 subcuenta. Al crear una hija, la madre deja de
        recibir imputación — si la siguiera recibiendo, el total del grupo quedaría
        contado dos veces.
      </p>

      <Lista
        filas={lista}
        cols={[["code", "Código"], ["name", "Nombre"],
               ["nature", "Naturaleza"],
               ["postable", "Imputable"], ["active", "Activa"]]}
        vacio={{ title: "Sin cuentas", hint: "Siembre las clases y cree las suyas." }} />
    </Card>
  );
}

// ─── Comprobante de diario ──────────────────────────────────────────────────

const LINEA_VACIA = { account_code: "", debit: "", credit: "", third_party_id: "", notes: "" };

function NuevoComprobante({ onGuardado }) {
  const imputables = useDatos("/accounting/accounts?imputables=1");
  const { obrando, correr, Aviso } = useAccion({ onHecho: onGuardado });
  const origenes = useDatos("/accounting/voucher-origins");
  const [cab, setCab] = useState({ voucher_date: "", description: "", currency: "COP",
                                   source_kind: "", source_id: "" });
  const [lineas, setLineas] = useState([{ ...LINEA_VACIA }, { ...LINEA_VACIA }]);
  const [problemas, setProblemas] = useState([]);

  const cuentas = imputables.datos?.cuentas || [];

  // LO QUE HACE QUE ESTA PANTALLA SIRVA: el descuadre a la vista mientras se
  // teclea. Se cuenta en centavos enteros, no en pesos con coma flotante.
  const { debe, haber } = useMemo(() => {
    const aMenores = (v) => {
      const t = String(v ?? "").replace(/\./g, "").replace(",", ".").trim();
      if (!t) return 0;
      const n = Number(t);
      return Number.isFinite(n) ? Math.round(n * 100) : 0;
    };
    let d = 0, h = 0;
    for (const l of lineas) { d += aMenores(l.debit); h += aMenores(l.credit); }
    return { debe: d, haber: h };
  }, [lineas]);

  const cuadra = debe === haber && debe > 0;
  const completo = cab.voucher_date && cab.description.trim();

  function cambiar(i, campo, valor) {
    setLineas(ls => ls.map((l, j) => j === i ? { ...l, [campo]: valor } : l));
  }

  function cuerpo(post) {
    return {
      ...cab,
      description: cab.description.trim(),
      // Vacío es AUSENTE, no cadena vacía: el servidor distingue «sin
      // documento de origen» de «origen inválido», y mandar "" lo haría caer
      // en el segundo.
      source_kind: cab.source_kind || undefined,
      source_id: cab.source_kind && cab.source_kind !== "MANUAL"
        ? (cab.source_id || undefined) : undefined,
      post,
      lines: lineas
        .filter(l => l.account_code && (l.debit || l.credit))
        .map(l => ({
          account_code: l.account_code,
          debit: l.debit || undefined,
          credit: l.credit || undefined,
          third_party_id: l.third_party_id || undefined,
          notes: l.notes || undefined,
        })),
    };
  }

  async function guardar(post) {
    setProblemas([]);
    const r = await apiFetch("/accounting/vouchers", { method: "POST", body: cuerpo(post) });
    // El servidor devuelve el detalle POR LÍNEA. Mostrarlo es la mitad del
    // valor: «no cuadra» sin decir qué línea obliga a buscar a mano.
    if (r?.problemas) setProblemas(r.problemas);
    if (r?.ok) { setLineas([{ ...LINEA_VACIA }, { ...LINEA_VACIA }]); onGuardado?.(); }
    return r;
  }

  return (
    <Card>
      <strong style={{ display: "block", marginBottom: 10 }}>Nuevo comprobante de diario</strong>

      {/* Si la lista de cuentas no cargó, el desplegable sale vacío y parece
          que no hay cuentas: entonces nadie puede teclear un asiento y no
          sabría por qué. */}
      {imputables.error && <Fallo error={imputables.error} que="las cuentas imputables"
        onRecargar={imputables.recargar} />}

      <div style={{ display: "grid", gridTemplateColumns: "150px 1fr 100px", gap: 8, marginBottom: 12 }}>
        <Field label="Fecha">
          <input style={inp} type="date" value={cab.voucher_date}
            onChange={e => setCab({ ...cab, voucher_date: e.target.value })} />
        </Field>
        <Field label="Descripción" hint="Lo que se lee seis meses después">
          <input style={inp} value={cab.description} placeholder="Cobro de flete Barranquilla"
            onChange={e => setCab({ ...cab, description: e.target.value })} />
        </Field>
        <Field label="Moneda">
          <select style={inp} value={cab.currency}
            onChange={e => setCab({ ...cab, currency: e.target.value })}>
            <option value="COP">COP</option>
            <option value="USD">USD</option>
            <option value="BRL">BRL</option>
          </select>
        </Field>
      </div>

      {/* GOS-265 · DE QUÉ DOCUMENTO SALE EL ASIENTO.

          `source_kind` era texto libre y nada impedía contabilizar el mismo
          documento dos veces: la venta queda duplicada en el estado de
          resultados y el balance que se firma declara algo que no pasó.

          La lista la sirve el servidor —`GET /accounting/voucher-origins`— sin
          respaldo escrito acá, y MANUAL va sin número porque un asiento
          tecleado a mano no sale de ningún documento. Medio enlace se rechaza:
          «viene de una factura» sin decir de cuál no se puede rastrear. */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 180px", gap: 8,
                    marginBottom: 12 }}>
        <Field label="Sale del documento"
               hint="MANUAL si lo está tecleando a mano. La lista la sirve el servidor.">
          <select style={inp} value={cab.source_kind || ""} disabled={obrando}
            onChange={e => setCab({ ...cab, source_kind: e.target.value,
                                    source_id: e.target.value === "MANUAL" ? "" : cab.source_id })}>
            <option value="">— sin documento de origen —</option>
            {(origenes.datos?.origins || []).map(o => (
              <option key={o} value={o}>{o.replace(/_/g, " ")}</option>
            ))}
          </select>
        </Field>
        {cab.source_kind && cab.source_kind !== "MANUAL" && (
          <Field label="Número del documento"
                 hint="Sin el número, el mismo documento se puede contabilizar dos veces.">
            <input style={inp} value={cab.source_id || ""} placeholder="90265"
              disabled={obrando}
              onChange={e => setCab({ ...cab, source_id: e.target.value })} />
          </Field>
        )}
      </div>
      {origenes.error && <Fallo error={origenes.error} que="los tipos de documento"
        onRecargar={origenes.recargar} />}

      <Table head={["#", "Cuenta", "Débito", "Crédito", "Nota", ""]}>
        {lineas.map((l, i) => (
          <tr key={i}>
            <td style={{ color: "var(--muted)" }}>{i + 1}</td>
            <td>
              <select style={inp} value={l.account_code}
                onChange={e => cambiar(i, "account_code", e.target.value)}>
                <option value="">— cuenta —</option>
                {cuentas.map(c => (
                  <option key={c.code} value={c.code}>{c.code} · {c.name}</option>
                ))}
              </select>
            </td>
            <td>
              <input style={inp} inputMode="decimal" value={l.debit} placeholder="0,00"
                onChange={e => cambiar(i, "debit", e.target.value)}
                disabled={!!l.credit} />
            </td>
            <td>
              <input style={inp} inputMode="decimal" value={l.credit} placeholder="0,00"
                onChange={e => cambiar(i, "credit", e.target.value)}
                disabled={!!l.debit} />
            </td>
            <td><input style={inp} value={l.notes}
              onChange={e => cambiar(i, "notes", e.target.value)} /></td>
            <td>
              {lineas.length > 2 && (
                <Btn onClick={() => setLineas(ls => ls.filter((_, j) => j !== i))}>×</Btn>
              )}
            </td>
          </tr>
        ))}
      </Table>

      <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Btn onClick={() => setLineas(ls => [...ls, { ...LINEA_VACIA }])}>+ línea</Btn>
        <Chip tone="neutral" mono>Débitos {pesos(debe)}</Chip>
        <Chip tone="neutral" mono>Créditos {pesos(haber)}</Chip>
        <Chip tone={cuadra ? "ok" : "warn"} mono>
          {debe === haber ? "cuadra" : `diferencia ${pesos(Math.abs(debe - haber))}`}
        </Chip>
      </div>

      {problemas.length > 0 && (
        <div style={{ marginTop: 10, padding: 10, borderRadius: 8,
                      background: "var(--warn-bg, rgba(255,180,0,.08))",
                      border: "1px solid var(--line)" }}>
          <strong style={{ fontSize: 13 }}>Lo que falta por corregir</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 13 }}>
            {problemas.map((p, i) => (
              <li key={i}>
                {p.linea ? <strong>Línea {p.linea}: </strong> : null}{p.detalle}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Aviso />

      <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        <Btn disabled={obrando || !completo}
          onClick={() => correr(() => guardar(false), "Guardado como borrador")}>
          Guardar borrador
        </Btn>
        {/* Deshabilitado mientras no cuadre: el aviso llega ANTES de intentar,
            no después de un rechazo. */}
        <Btn variant="primary" disabled={obrando || !completo || !cuadra}
          onClick={() => correr(() => guardar(true), "Contabilizado")}>
          Contabilizar
        </Btn>
        {!cuadra && completo && (
          <span style={{ fontSize: 12, color: "var(--muted)", alignSelf: "center" }}>
            Para contabilizar, los débitos tienen que igualar los créditos. El
            borrador se guarda igual.
          </span>
        )}
      </div>
    </Card>
  );
}

function Comprobantes() {
  const lista = useDatos("/accounting/vouchers?limit=100");
  const [abierto, setAbierto] = useState(null);
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => { lista.recargar(); setAbierto(null); } });

  const filas = lista.datos?.comprobantes || [];

  return (
    <>
      <NuevoComprobante onGuardado={lista.recargar} />
      <Card>
        <strong style={{ display: "block", marginBottom: 10 }}>Comprobantes</strong>
        <Aviso />
        {lista.error && <Fallo error={lista.error} que="los comprobantes"
          onRecargar={lista.recargar} />}
        <Table head={["Número", "Fecha", "Descripción", "Débitos", "Créditos", "Estado", ""]}>
          {filas.map(v => (
            <tr key={v.id}>
              <td style={{ fontFamily: "monospace" }}>{v.voucher_code}</td>
              <td>{v.voucher_date}</td>
              <td>{v.description}</td>
              <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(v.debe)}</td>
              <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(v.haber)}</td>
              <td>
                <Chip tone={v.status === "CONTABILIZADO" ? "ok"
                  : v.status === "ANULADO" ? "neutral" : "warn"}>
                  {v.status}
                </Chip>
                {v.debe !== v.haber && v.status === "BORRADOR" && (
                  <Chip tone="warn" mono>descuadrado</Chip>
                )}
              </td>
              <td style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                <Btn onClick={() => setAbierto(abierto === v.id ? null : v.id)}>Ver</Btn>
                {v.status === "BORRADOR" && (
                  <Btn variant="primary" disabled={obrando}
                    onClick={() => correr(() => apiFetch(`/accounting/vouchers/${v.id}/post`,
                      { method: "PATCH" }), "Contabilizado")}>
                    Contabilizar
                  </Btn>
                )}
                {/* Lo contabilizado NO ofrece editar ni borrar: el servidor lo
                    prohíbe y solo se reversa. */}
                {v.status === "CONTABILIZADO" && (
                  <AccionConMotivo titulo="Reversar" etiqueta="Reversar"
                    hint="El original queda en el libro y la reversión también: así el libro sigue diciendo lo que decía, y además dice que se corrigió."
                    onConfirmar={(reason) => correr(
                      () => apiFetch(`/accounting/vouchers/${v.id}/reverse`,
                        { method: "PATCH", body: { reason } }),
                      "Reversado")} />
                )}
              </td>
            </tr>
          ))}
        </Table>
        {filas.length === 0 && (
          <Empty icon="○" title="Sin comprobantes"
            hint="El primero se crea arriba." />
        )}
        {abierto && <Detalle id={abierto} />}
      </Card>
    </>
  );
}

function Detalle({ id }) {
  const d = useDatos(`/accounting/vouchers/${id}`);
  if (d.error) {
    return <Card tone="muted"><Fallo error={d.error} que="el detalle del comprobante"
      onRecargar={d.recargar} /></Card>;
  }
  const v = d.datos?.comprobante;
  if (!v) return null;
  return (
    <Card tone="muted">
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <Chip mono>{v.voucher_code}</Chip>
        <Chip>{v.status}</Chip>
        {d.datos.reversion && (
          <Chip tone="warn" mono>reversado por {d.datos.reversion.voucher_code}</Chip>
        )}
      </div>
      <Table head={["#", "Cuenta", "Nombre", "Débito", "Crédito", "Nota"]}>
        {(d.datos.lineas || []).map(l => (
          <tr key={l.id}>
            <td>{l.line_no}</td>
            <td style={{ fontFamily: "monospace" }}>{l.account_code}</td>
            <td>{l.account_name || "—"}</td>
            <td style={{ textAlign: "right", fontFamily: "monospace" }}>
              {l.debit_minor ? pesos(l.debit_minor) : ""}</td>
            <td style={{ textAlign: "right", fontFamily: "monospace" }}>
              {l.credit_minor ? pesos(l.credit_minor) : ""}</td>
            <td style={{ fontSize: 12, color: "var(--muted)" }}>{l.notes || ""}</td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

// ─── Períodos ───────────────────────────────────────────────────────────────

function Periodos() {
  const lista = useDatos("/accounting/periods");
  const { obrando, correr, Aviso } = useAccion({ onHecho: lista.recargar });
  const [p, setP] = useState({ year: "", month: "" });

  return (
    <Card>
      <strong style={{ display: "block", marginBottom: 10 }}>Períodos</strong>
      <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
        Un período <strong>cerrado</strong> no recibe asientos. Es lo que impide que
        una corrección de hoy cambie el impuesto que se pagó en marzo. Un mes que no
        existe en esta lista está <strong>abierto</strong>: cerrar es el acto
        explícito, abrir es el estado natural.
      </p>
      <Aviso />
      {/* Esto importa más que en otras pantallas: si la lista de períodos falla
          y se ve vacía, se lee como «ningún mes está cerrado», que es lo
          contrario de lo que puede estar pasando. */}
      {lista.error && <Fallo error={lista.error} que="los períodos"
        onRecargar={lista.recargar} />}
      <div style={{ display: "grid", gridTemplateColumns: "100px 100px auto", gap: 8,
                    alignItems: "end", marginBottom: 12 }}>
        <Field label="Año">
          <input style={inp} inputMode="numeric" value={p.year}
            onChange={e => setP({ ...p, year: e.target.value })} />
        </Field>
        <Field label="Mes">
          <input style={inp} inputMode="numeric" value={p.month}
            onChange={e => setP({ ...p, month: e.target.value })} />
        </Field>
        <Btn variant="primary" disabled={obrando || !p.year || !p.month}
          onClick={() => correr(() => apiFetch("/accounting/periods/close", {
            method: "POST", body: { year: Number(p.year), month: Number(p.month) },
          }), "Período cerrado")}>
          Cerrar período
        </Btn>
      </div>
      <Lista filas={lista.datos?.periodos || []}
        cols={[["year", "Año"], ["month", "Mes"], ["status", "Estado"],
               ["closed_at", "Cerrado"], ["reopen_reason", "Motivo de reapertura"]]}
        vacio={{ title: "Ningún período cerrado",
                 hint: "Todos los meses están abiertos." }} />
      {(lista.datos?.periodos || []).some(x => x.status === "CERRADO") && (
        <div style={{ marginTop: 10 }}>
          <AccionConMotivo titulo="Reabrir un período cerrado"
            etiqueta="Reabrir"
            hint="Pida el año y el mes en el motivo. Reabrir un mes que pudo haberse declarado ya es algo que alguien tendrá que explicar: el motivo queda con su nombre y la fecha."
            onConfirmar={(reason) => correr(() => apiFetch("/accounting/periods/reopen", {
              method: "POST",
              body: { year: Number(p.year), month: Number(p.month), reason },
            }), "Período reabierto")} />
        </div>
      )}
    </Card>
  );
}

// ─── Balance de prueba ──────────────────────────────────────────────────────

function Balance() {
  const [rango, setRango] = useState({ from: "", to: "" });
  const q = [rango.from && `from=${rango.from}`, rango.to && `to=${rango.to}`]
    .filter(Boolean).join("&");
  const bal = useDatos(`/accounting/trial-balance${q ? `?${q}` : ""}`);
  const d = bal.datos;

  return (
    <Card>
      <strong style={{ display: "block", marginBottom: 10 }}>Balance de prueba</strong>
      <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
        Solo lo <strong>contabilizado</strong>. Un balance que incluyera borradores no
        es un balance: es una intención.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "150px 150px auto", gap: 8,
                    alignItems: "end", marginBottom: 12 }}>
        <Field label="Desde">
          <input style={inp} type="date" value={rango.from}
            onChange={e => setRango({ ...rango, from: e.target.value })} />
        </Field>
        <Field label="Hasta">
          <input style={inp} type="date" value={rango.to}
            onChange={e => setRango({ ...rango, to: e.target.value })} />
        </Field>
        <Btn onClick={bal.recargar}>Recalcular</Btn>
      </div>

      {/* Un balance que falla y se ve vacío se lee como «no hay movimientos»,
          y con eso alguien cierra un mes creyendo que no había nada. */}
      {bal.error && <Fallo error={bal.error} que="el balance de prueba"
        onRecargar={bal.recargar} />}

      {d && (
        <>
          <Cifras items={[
            { label: "Total débitos", value: pesos(d.total_debe) },
            { label: "Total créditos", value: pesos(d.total_haber) },
            { label: "Cuadra", value: d.cuadra ? "sí" : "NO",
              tone: d.cuadra ? "ok" : "danger" },
          ]} />
          {d.aviso && (
            <div style={{ margin: "10px 0", padding: 10, borderRadius: 8,
                          border: "1px solid var(--danger, #b00)", fontSize: 13 }}>
              <strong>{d.aviso}</strong>
            </div>
          )}
          <Table head={["Cuenta", "Nombre", "Débitos", "Créditos", "Saldo"]}>
            {(d.filas || []).map(f => (
              <tr key={f.code}>
                <td style={{ fontFamily: "monospace" }}>{f.code}</td>
                <td>{f.name || "—"}</td>
                <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(f.debe)}</td>
                <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(f.haber)}</td>
                <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(f.saldo)}</td>
              </tr>
            ))}
          </Table>
          {(d.filas || []).length === 0 && (
            <Empty icon="○" title="Sin movimientos contabilizados"
              hint="Contabilice un comprobante y aparecerá acá." />
          )}
        </>
      )}
    </Card>
  );
}


// ─── Conciliación bancaria ──────────────────────────────────────────────────
//
// Lo que esta pantalla tiene que mostrar no es «cuadra o no cuadra»: son los
// TRES MONTONES, porque cada uno significa algo distinto y se arregla distinto.
//
//   · del banco sin asiento  → plata que se movió y el libro no lo sabe:
//                              se REGISTRA con un comprobante, no se explica
//   · del libro sin extracto → partida en tránsito, el cheque sin cobrar:
//                              es legítima y la conciliación cierra con ella
//   · el arrastre            → el saldo inicial no coincide: viene de antes,
//                              y no se arregla emparejando nada de acá

function Conciliacion() {
  const cuentas = useDatos("/bank-reconciliation/bank-accounts");
  const extractos = useDatos("/bank-reconciliation/bank-statements");
  const [abierto, setAbierto] = useState(null);

  return (
    <>
      <Card>
        <strong style={{ display: "block", marginBottom: 10 }}>Cuentas bancarias</strong>
        {cuentas.error && <Fallo error={cuentas.error} que="las cuentas bancarias"
          onRecargar={cuentas.recargar} />}
        <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
          Cada cuenta bancaria se concilia contra <strong>una</strong> cuenta del
          catálogo. Del número de cuenta se guardan solo los últimos cuatro
          dígitos: el resto no hace falta para conciliar.
        </p>
        <NuevaCuentaBancaria onHecho={cuentas.recargar} />
        <Lista filas={cuentas.datos?.cuentas || []}
          cols={[["code", "Código"], ["name", "Nombre"], ["bank_name", "Banco"],
                 ["account_last4", "Últimos 4"], ["currency", "Moneda"],
                 ["gl_account_code", "Cuenta del libro"], ["gl_account_name", "Nombre"]]}
          vacio={{ title: "Sin cuentas bancarias",
                   hint: "Cree la cuenta del libro primero y luego la bancaria." }} />
      </Card>

      <NuevoExtracto cuentas={cuentas.datos?.cuentas || []} onHecho={extractos.recargar} />

      <Card>
        <strong style={{ display: "block", marginBottom: 10 }}>Extractos</strong>
        {extractos.error && <Fallo error={extractos.error} que="los extractos"
          onRecargar={extractos.recargar} />}
        <Table head={["Cuenta", "Desde", "Hasta", "Líneas", "Emparejadas", "Estado", ""]}>
          {(extractos.datos?.extractos || []).map(e => (
            <tr key={e.id}>
              <td>{e.bank_code}</td>
              <td>{e.period_from}</td>
              <td>{e.period_to}</td>
              <td style={{ textAlign: "right" }}>{e.lineas}</td>
              <td style={{ textAlign: "right" }}>{e.emparejadas}</td>
              <td><Chip tone={e.status === "CONCILIADO" ? "ok" : "warn"}>{e.status}</Chip></td>
              <td><Btn onClick={() => setAbierto(abierto === e.id ? null : e.id)}>
                {abierto === e.id ? "Cerrar" : "Conciliar"}</Btn></td>
            </tr>
          ))}
        </Table>
        {(extractos.datos?.extractos || []).length === 0 && (
          <Empty icon="○" title="Sin extractos"
            hint="Cargue el extracto del banco arriba." />
        )}
      </Card>

      {abierto && <Conciliar id={abierto} onHecho={extractos.recargar} />}
    </>
  );
}

function NuevaCuentaBancaria({ onHecho }) {
  const imputables = useDatos("/accounting/accounts?imputables=1");
  const { obrando, correr, Aviso } = useAccion({ onHecho });
  const [f, setF] = useState({ code: "", name: "", bank_name: "", account_last4: "",
                               gl_account_code: "", currency: "COP" });
  return (
    <div style={{ marginBottom: 12 }}>
      <Aviso />
      {imputables.error && <Fallo error={imputables.error} que="las cuentas del libro"
        onRecargar={imputables.recargar} />}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))",
                    gap: 8, alignItems: "end" }}>
        <Field label="Código"><input style={inp} value={f.code}
          onChange={e => setF({ ...f, code: e.target.value })} /></Field>
        <Field label="Nombre"><input style={inp} value={f.name}
          onChange={e => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Banco"><input style={inp} value={f.bank_name}
          onChange={e => setF({ ...f, bank_name: e.target.value })} /></Field>
        <Field label="Número" hint="solo se guardan los últimos 4">
          <input style={inp} value={f.account_last4}
            onChange={e => setF({ ...f, account_last4: e.target.value })} /></Field>
        <Field label="Cuenta del libro">
          <select style={inp} value={f.gl_account_code}
            onChange={e => setF({ ...f, gl_account_code: e.target.value })}>
            <option value="">— cuenta —</option>
            {(imputables.datos?.cuentas || []).map(c => (
              <option key={c.code} value={c.code}>{c.code} · {c.name}</option>
            ))}
          </select>
        </Field>
        <Btn variant="primary"
          disabled={obrando || !f.code || !f.name || !f.bank_name || !f.gl_account_code}
          onClick={() => correr(() => apiFetch("/bank-reconciliation/bank-accounts",
            { method: "POST", body: f }), "Cuenta bancaria creada")}>
          Crear
        </Btn>
      </div>
    </div>
  );
}

const LINEA_BANCO = { value_date: "", description: "", reference: "",
                      direction: "ENTRADA", amount: "" };

function NuevoExtracto({ cuentas, onHecho }) {
  const { obrando, correr, Aviso } = useAccion({ onHecho });
  const [cab, setCab] = useState({ bank_account_id: "", period_from: "", period_to: "",
                                   opening: "", closing: "" });
  const [lineas, setLineas] = useState([{ ...LINEA_BANCO }]);
  const [problemas, setProblemas] = useState([]);

  function cambiar(i, campo, valor) {
    setLineas(ls => ls.map((l, j) => j === i ? { ...l, [campo]: valor } : l));
  }

  async function cargar() {
    setProblemas([]);
    const r = await apiFetch("/bank-reconciliation/bank-statements", {
      method: "POST",
      body: { ...cab, bank_account_id: Number(cab.bank_account_id),
              lines: lineas.filter(l => l.value_date && l.amount) },
    });
    if (r?.problemas) setProblemas(r.problemas);
    if (r?.ok) { setLineas([{ ...LINEA_BANCO }]); onHecho?.(); }
    return r;
  }

  return (
    <Card>
      <strong style={{ display: "block", marginBottom: 10 }}>Cargar extracto</strong>
      <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
        El saldo inicial y el final son <strong>los del extracto</strong>, tal como
        los trae el banco. Conciliar es explicar la diferencia contra el libro, así
        que calcularlos haría que siempre cuadre. Y cada movimiento dice{" "}
        <strong>ENTRADA o SALIDA en palabras</strong>: un importe con signo deja
        pasar el error de invertirlo, que es el error clásico y es silencioso.
      </p>
      <Aviso />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))",
                    gap: 8, alignItems: "end", marginBottom: 12 }}>
        <Field label="Cuenta">
          <select style={inp} value={cab.bank_account_id}
            onChange={e => setCab({ ...cab, bank_account_id: e.target.value })}>
            <option value="">— cuenta —</option>
            {cuentas.map(c => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
          </select>
        </Field>
        <Field label="Desde"><input style={inp} type="date" value={cab.period_from}
          onChange={e => setCab({ ...cab, period_from: e.target.value })} /></Field>
        <Field label="Hasta"><input style={inp} type="date" value={cab.period_to}
          onChange={e => setCab({ ...cab, period_to: e.target.value })} /></Field>
        <Field label="Saldo inicial"><input style={inp} inputMode="decimal" value={cab.opening}
          onChange={e => setCab({ ...cab, opening: e.target.value })} /></Field>
        <Field label="Saldo final"><input style={inp} inputMode="decimal" value={cab.closing}
          onChange={e => setCab({ ...cab, closing: e.target.value })} /></Field>
      </div>

      <Table head={["Fecha", "Descripción", "Referencia", "Sentido", "Importe", ""]}>
        {lineas.map((l, i) => (
          <tr key={i}>
            <td><input style={inp} type="date" value={l.value_date}
              onChange={e => cambiar(i, "value_date", e.target.value)} /></td>
            <td><input style={inp} value={l.description}
              onChange={e => cambiar(i, "description", e.target.value)} /></td>
            <td><input style={inp} value={l.reference}
              onChange={e => cambiar(i, "reference", e.target.value)} /></td>
            <td>
              <select style={inp} value={l.direction}
                onChange={e => cambiar(i, "direction", e.target.value)}>
                <option value="ENTRADA">ENTRADA (entró al banco)</option>
                <option value="SALIDA">SALIDA (salió del banco)</option>
              </select>
            </td>
            <td><input style={inp} inputMode="decimal" value={l.amount}
              onChange={e => cambiar(i, "amount", e.target.value)} /></td>
            <td>{lineas.length > 1 && (
              <Btn onClick={() => setLineas(ls => ls.filter((_, j) => j !== i))}>×</Btn>
            )}</td>
          </tr>
        ))}
      </Table>

      {problemas.length > 0 && (
        <ul style={{ fontSize: 13, marginTop: 8 }}>
          {problemas.map((p, i) => (
            <li key={i}>{p.linea ? <strong>Línea {p.linea}: </strong> : null}{p.detalle}</li>
          ))}
        </ul>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <Btn onClick={() => setLineas(ls => [...ls, { ...LINEA_BANCO }])}>+ movimiento</Btn>
        <Btn variant="primary"
          disabled={obrando || !cab.bank_account_id || !cab.period_from || !cab.period_to
                    || cab.opening === "" || cab.closing === ""}
          onClick={() => correr(cargar, "Extracto cargado")}>
          Cargar extracto
        </Btn>
      </div>
    </Card>
  );
}

function Conciliar({ id, onHecho }) {
  const est = useDatos(`/bank-reconciliation/bank-statements/${id}/status`);
  const cand = useDatos(`/bank-reconciliation/bank-statements/${id}/candidates`);
  const recargar = () => { est.recargar(); cand.recargar(); onHecho?.(); };
  const { obrando, correr, Aviso } = useAccion({ onHecho: recargar });
  const [elegido, setElegido] = useState({});

  const d = est.datos;

  return (
    <Card>
      <strong style={{ display: "block", marginBottom: 10 }}>
        Conciliación del extracto {id}
      </strong>
      {est.error && <Fallo error={est.error} que="el estado de la conciliación"
        onRecargar={est.recargar} />}
      <Aviso />

      {d && (
        <>
          <Cifras items={[
            { label: "Saldo del banco", value: pesos(d.saldo_extracto) },
            { label: "Saldo del libro", value: pesos(d.saldo_libro) },
            { label: "Diferencia", value: pesos(d.diferencia) },
            { label: "Sin explicar", value: pesos(d.sin_explicar),
              tone: d.sin_explicar === 0 ? "ok" : "danger" },
          ]} />

          {/* El arrastre va aparte porque no se arregla emparejando nada de
              este extracto: viene del período anterior. */}
          {d.aviso_arrastre && (
            <div style={{ margin: "10px 0", padding: 10, borderRadius: 8,
                          border: "1px solid var(--line)", fontSize: 13 }}>
              <strong>Arrastre: </strong>{d.aviso_arrastre}
            </div>
          )}

          <div style={{ marginTop: 14 }}>
            <strong style={{ fontSize: 13 }}>Del banco, sin asiento</strong>
            <p style={{ fontSize: 12, color: "var(--muted)", margin: "2px 0 6px" }}>
              Plata que se movió y el libro no lo sabe. Esto <strong>no se
              explica: se registra</strong> con un comprobante de diario, y
              después se empareja. Mientras quede uno, la conciliación no cierra.
            </p>
            <Table head={["#", "Fecha", "Descripción", "Sentido", "Importe", "Emparejar con"]}>
              {d.del_banco_sin_asiento.map(l => (
                <tr key={l.id}>
                  <td>{l.line_no}</td>
                  <td>{l.value_date}</td>
                  <td>{l.description}</td>
                  <td><Chip tone={l.direction === "ENTRADA" ? "ok" : "warn"}>{l.direction}</Chip></td>
                  <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(l.amount_minor)}</td>
                  <td style={{ display: "flex", gap: 4 }}>
                    <select style={inp} value={elegido[l.id] || ""}
                      onChange={e => setElegido({ ...elegido, [l.id]: e.target.value })}>
                      <option value="">— asiento —</option>
                      {(cand.datos?.candidatos || []).map(c => (
                        <option key={c.id} value={c.id}>
                          {c.voucher_code} · {c.voucher_date} ·{" "}
                          {c.debit_minor ? `D ${pesos(c.debit_minor)}` : `C ${pesos(c.credit_minor)}`}
                        </option>
                      ))}
                    </select>
                    <Btn variant="primary" disabled={obrando || !elegido[l.id]}
                      onClick={() => correr(() => apiFetch(
                        `/bank-reconciliation/bank-lines/${l.id}/match`,
                        { method: "POST", body: { voucher_line_id: Number(elegido[l.id]) } }),
                        "Emparejado")}>
                      Emparejar
                    </Btn>
                  </td>
                </tr>
              ))}
            </Table>
            {d.del_banco_sin_asiento.length === 0 && (
              <p style={{ fontSize: 13, color: "var(--muted)" }}>
                Ninguno: todo lo del banco tiene su asiento.
              </p>
            )}
          </div>

          <div style={{ marginTop: 14 }}>
            <strong style={{ fontSize: 13 }}>Del libro, sin movimiento en el extracto</strong>
            <p style={{ fontSize: 12, color: "var(--muted)", margin: "2px 0 6px" }}>
              Partidas en tránsito: el cheque que no se cobró todavía. Son
              legítimas y la conciliación <strong>sí cierra</strong> con ellas —es
              la razón normal por la que los dos saldos no coinciden—.
            </p>
            <Table head={["Comprobante", "Fecha", "Descripción", "Débito", "Crédito"]}>
              {d.del_libro_sin_extracto.map(l => (
                <tr key={l.id}>
                  <td style={{ fontFamily: "monospace" }}>{l.voucher_code}</td>
                  <td>{l.voucher_date}</td>
                  <td>{l.description}</td>
                  <td style={{ textAlign: "right", fontFamily: "monospace" }}>
                    {l.debit_minor ? pesos(l.debit_minor) : ""}</td>
                  <td style={{ textAlign: "right", fontFamily: "monospace" }}>
                    {l.credit_minor ? pesos(l.credit_minor) : ""}</td>
                </tr>
              ))}
            </Table>
            {d.del_libro_sin_extracto.length === 0 && (
              <p style={{ fontSize: 13, color: "var(--muted)" }}>Ninguna.</p>
            )}
          </div>

          <div style={{ marginTop: 14, display: "flex", gap: 8, alignItems: "center",
                        flexWrap: "wrap" }}>
            {/* Deshabilitado mientras no esté completa: el aviso antes de
                intentar, no después del rechazo. */}
            <Btn variant="primary"
              disabled={obrando || !d.completa || d.extracto.status === "CONCILIADO"}
              onClick={() => correr(() => apiFetch(
                `/bank-reconciliation/bank-statements/${id}/close`, { method: "PATCH" }),
                "Conciliación cerrada")}>
              Cerrar la conciliación
            </Btn>
            {d.extracto.status === "CONCILIADO" && <Chip tone="ok">ya conciliado</Chip>}
            {!d.completa && d.extracto.status !== "CONCILIADO" && (
              <span style={{ fontSize: 12, color: "var(--muted)" }}>
                {d.del_banco_sin_asiento.length > 0
                  ? "Registre los movimientos del banco que no tienen asiento."
                  : (d.aviso_arrastre ? "Concilie primero el período anterior."
                                      : "Queda diferencia sin explicar.")}
              </span>
            )}
          </div>

          <div style={{ marginTop: 14 }}>
            <strong style={{ fontSize: 13 }}>Movimientos ya emparejados</strong>
            <Table head={["#", "Fecha", "Descripción", "Importe", "Comprobante", ""]}>
              {d.lineas.filter(l => l.matched_line_id).map(l => (
                <tr key={l.id}>
                  <td>{l.line_no}</td>
                  <td>{l.value_date}</td>
                  <td>{l.description}</td>
                  <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(l.amount_minor)}</td>
                  <td style={{ fontFamily: "monospace" }}>{l.voucher_code}</td>
                  <td>
                    {d.extracto.status !== "CONCILIADO" && (
                      <AccionConMotivo titulo="Deshacer" etiqueta="Deshacer"
                        hint="Alguien ya dio ese movimiento por explicado: diga por qué se deshace."
                        onConfirmar={(reason) => correr(() => apiFetch(
                          `/bank-reconciliation/bank-lines/${l.id}/unmatch`,
                          { method: "PATCH", body: { reason } }), "Deshecho")} />
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          </div>
        </>
      )}
    </Card>
  );
}


// ─── Estados financieros ────────────────────────────────────────────────────
//
// Dos cosas que esta pantalla no puede dejar de mostrar:
//
//   · si el balance NO balancea, el aviso arriba y en rojo. Un balance
//     descuadrado presentado como si cuadrara es la peor cifra que un sistema
//     contable puede dar.
//   · cuántos borradores quedan sin contabilizar. No entran en las cifras, y
//     un estado leído sin eso se interpreta como completo.

function Estados() {
  const hoy = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ hasta: hoy, desde: hoy.slice(0, 8) + "01" });
  const bal = useDatos(`/accounting/balance-sheet?hasta=${f.hasta}`);
  const res = useDatos(`/accounting/income-statement?desde=${f.desde}&hasta=${f.hasta}`);
  const b = bal.datos, r = res.datos;

  return (
    <>
      <Card>
        <div style={{ display: "grid", gridTemplateColumns: "150px 150px auto",
                      gap: 8, alignItems: "end" }}>
          <Field label="Desde" hint="solo para resultados">
            <input style={inp} type="date" value={f.desde}
              onChange={e => setF({ ...f, desde: e.target.value })} /></Field>
          <Field label="Hasta" hint="corte del balance">
            <input style={inp} type="date" value={f.hasta}
              onChange={e => setF({ ...f, hasta: e.target.value })} /></Field>
          <Btn onClick={() => { bal.recargar(); res.recargar(); }}>Recalcular</Btn>
        </div>
        <p style={{ fontSize: 12, color: "var(--muted)", marginBottom: 0 }}>
          El <strong>balance</strong> es a una fecha y arrastra todo lo anterior; el{" "}
          <strong>estado de resultados</strong> es del rango y no arrastra nada. No
          son dos vistas del mismo cálculo.
        </p>
      </Card>

      <Card>
        <strong style={{ display: "block", marginBottom: 10 }}>
          Estado de situación financiera al {f.hasta}
        </strong>
        {bal.error && <Fallo error={bal.error} que="el balance"
          onRecargar={bal.recargar} />}

        {b && (
          <>
            {/* El descuadre va ARRIBA y en rojo: un balance que no balancea
                presentado como si cuadrara es la peor cifra posible. */}
            {b.aviso && (
              <div style={{ margin: "0 0 10px", padding: 10, borderRadius: 8,
                            border: "2px solid var(--danger, #b00)", fontSize: 13 }}>
                <strong>{b.aviso}</strong>
              </div>
            )}
            {b.borradores_sin_contabilizar > 0 && (
              <div style={{ margin: "0 0 10px", padding: 8, borderRadius: 8,
                            border: "1px solid var(--line)", fontSize: 13 }}>
                Hay <strong>{b.borradores_sin_contabilizar}</strong> comprobante(s) en
                borrador hasta esta fecha. <strong>No están en estas cifras</strong>:
                un borrador no es un asiento.
              </div>
            )}
            <Cifras items={[
              { label: "Activo", value: pesos(b.activo) },
              { label: "Pasivo", value: pesos(b.pasivo) },
              { label: "Patrimonio + resultado", value: pesos(b.patrimonio_total) },
              { label: "Cuadra", value: b.cuadra ? "sí" : "NO",
                tone: b.cuadra ? "ok" : "danger" },
            ]} />
            {b.clases.map(c => <ClaseBloque key={c.code} clase={c} />)}

            {b.cuentas_de_orden.length > 0 && (
              <div style={{ marginTop: 14 }}>
                <strong style={{ fontSize: 13 }}>Cuentas de orden (fuera del balance)</strong>
                <p style={{ fontSize: 12, color: "var(--muted)", margin: "2px 0 6px" }}>
                  {b.nota_cuentas_de_orden}
                </p>
                {b.cuentas_de_orden.map(c => <ClaseBloque key={c.code} clase={c} />)}
              </div>
            )}
          </>
        )}
      </Card>

      <Card>
        <strong style={{ display: "block", marginBottom: 10 }}>
          Estado de resultados · {f.desde} a {f.hasta}
        </strong>
        {res.error && <Fallo error={res.error} que="el estado de resultados"
          onRecargar={res.recargar} />}
        {r && (
          <>
            {r.sin_movimiento && (
              <p style={{ fontSize: 13, color: "var(--muted)" }}>
                En este rango no hay ingresos ni gastos contabilizados. No es un
                error: es un período sin movimiento.
              </p>
            )}
            {r.borradores_sin_contabilizar > 0 && (
              <div style={{ margin: "0 0 10px", padding: 8, borderRadius: 8,
                            border: "1px solid var(--line)", fontSize: 13 }}>
                Hay <strong>{r.borradores_sin_contabilizar}</strong> comprobante(s) en
                borrador en este rango, y no están en estas cifras.
              </div>
            )}
            <Cifras items={[
              { label: "Ingresos", value: pesos(r.ingresos) },
              { label: "Costo", value: pesos(r.costo_de_ventas + r.costos_de_produccion) },
              { label: "Utilidad bruta", value: pesos(r.utilidad_bruta) },
              { label: "Gastos", value: pesos(r.gastos) },
              { label: "Resultado", value: pesos(r.resultado),
                tone: r.resultado >= 0 ? "ok" : "danger" },
            ]} />
            {r.clases.map(c => <ClaseBloque key={c.code} clase={c} />)}
          </>
        )}
      </Card>
    </>
  );
}

function ClaseBloque({ clase }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "center", gap: 8 }}>
        <strong style={{ fontSize: 13 }}>{clase.code} · {clase.nombre}</strong>
        <span style={{ fontFamily: "monospace" }}>{pesos(clase.total)}</span>
      </div>
      <Table head={["Grupo", "Nombre", "Total", ""]}>
        {clase.grupos.map(g => (
          <tr key={g.code}>
            <td style={{ fontFamily: "monospace" }}>{g.code}</td>
            <td>{g.name || "—"}</td>
            <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(g.total)}</td>
            <td><Btn onClick={() => setAbierto(abierto === g.code ? null : g.code)}>
              {abierto === g.code ? "−" : "+"}</Btn></td>
          </tr>
        ))}
      </Table>
      {/* El detalle de cada grupo queda a un clic: sin él la cifra no se puede
          auditar, y con él siempre a la vista nadie lee el balance. */}
      {abierto && (
        <Table head={["Cuenta", "Nombre", "Saldo"]}>
          {(clase.grupos.find(g => g.code === abierto)?.cuentas || []).map(c => (
            <tr key={c.code}>
              <td style={{ fontFamily: "monospace" }}>{c.code}</td>
              <td>{c.name || "—"}</td>
              <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(c.saldo)}</td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

// ─── El panel ───────────────────────────────────────────────────────────────

const PESTANAS = [
  ["diario", "Comprobante de diario", Comprobantes],
  ["catalogo", "Catálogo de cuentas", Catalogo],
  ["balance", "Balance de prueba", Balance],
  ["estados", "Estados financieros", Estados],
  ["banco", "Conciliación bancaria", Conciliacion],
  ["periodos", "Períodos", Periodos],
];

export default function ContabilidadPanel() {
  const [tab, setTab] = useState("diario");
  const Actual = (PESTANAS.find(p => p[0] === tab) || PESTANAS[0])[2];

  return (
    <PanelShell
      titulo="Contabilidad"
      mitico="LOGOS"
      subtitulo="La cuenta que se puede rendir · catálogo por empresa, partida doble, cierre de período">
      <div style={{ display: "flex", gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
        {PESTANAS.map(([k, label]) => (
          <Btn key={k} variant={tab === k ? "primary" : "default"} onClick={() => setTab(k)}>
            {label}
          </Btn>
        ))}
      </div>
      <Actual />
    </PanelShell>
  );
}
