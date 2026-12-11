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
  const [cab, setCab] = useState({ voucher_date: "", description: "", currency: "COP" });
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

// ─── El panel ───────────────────────────────────────────────────────────────

const PESTANAS = [
  ["diario", "Comprobante de diario", Comprobantes],
  ["catalogo", "Catálogo de cuentas", Catalogo],
  ["balance", "Balance de prueba", Balance],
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
