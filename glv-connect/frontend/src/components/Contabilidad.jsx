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

import React, { useState, useMemo, useRef, useCallback } from "react";
import { apiFetch } from "../api.js";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { PanelShell, useDatos, Cifras, Lista } from "./ui/Panel.jsx";
import ExtractoContable from "./ExtractoContable.jsx";
import { useAccion, AccionConMotivo } from "./ui/Acciones.jsx";

const inp = { width: "100%", padding: "6px 8px", border: "1px solid var(--line)",
              borderRadius: 6, background: "var(--surface)", color: "var(--fg)" };

// GOS-285 · UNA CIFRA QUE PUEDE NO EXISTIR.
//
// Con varias monedas el servidor devuelve los totales en `null`, porque no hay
// una cifra única que sea verdad. `pesos(null)` da «0,00», que es peor que no
// mostrar nada: se lee como «el libro está en cero». Un total ausente se
// presenta como ausente.
function cifra(menores) {
  return menores === null || menores === undefined ? "—" : pesos(menores);
}

// El aviso de varias monedas no es un error: es una explicación de por qué no
// hay un total. Va en tono de advertencia, no de fallo.
function AvisoDeMonedas({ aviso }) {
  return !aviso ? null : (
    <div style={{ margin: "10px 0", padding: 10, borderRadius: 8,
                  border: "1px solid var(--warn-bd)", fontSize: 13 }}>
      {aviso}
    </div>
  );
}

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
                {/* ─── GOS-450 · DESCARTAR UN BORRADOR ───────────────────────
                    Un borrador solo ofrecía «Contabilizar»: si se tecleaba mal,
                    no había cómo descartarlo y se quedaba en la lista para
                    siempre. Y un borrador que nadie puede descartar termina
                    contabilizado por alguien «para limpiar la lista», que es
                    peor que dejarlo.

                    La ruta existía y NINGUNA pantalla la llamaba; lo destapó el
                    barrido de GOS-448.

                    SOLO sobre BORRADOR, y no es cosmética: el servidor rechaza
                    con ESTA_CONTABILIZADO lo que ya está en el libro, porque un
                    asiento contabilizado NO se anula —se reversa, que es el
                    botón de al lado—. Ofrecerlo sobre un contabilizado sería
                    ofrecer lo que va a ser rechazado. */}
                {v.status === "BORRADOR" && (
                  <AccionConMotivo titulo="Descartar el borrador" etiqueta="Descartar"
                    hint="El borrador queda ANULADO con su motivo: no desaparece, deja de contarse. Lo que ya está contabilizado no se anula, se reversa."
                    onConfirmar={(reason) => correr(
                      () => apiFetch(`/accounting/vouchers/${v.id}/void`,
                        { method: "PATCH", body: { reason } }),
                      "Borrador descartado")} />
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

// GOS-285 · UN BLOQUE POR MONEDA.
//
// El balance se presenta por moneda porque el servidor lo separa por moneda:
// antes sumaba pesos con dólares en el mismo renglón y se presentaba como si
// cuadrara. Sacarlo a un componente evita la otra forma del mismo defecto —dos
// tablas copiadas que se desincronizan—.
function BloqueDeBalance({ b, conTitulo }) {
  return (
    <div style={{ marginTop: conTitulo ? 16 : 0 }}>
      {conTitulo && (
        <strong style={{ display: "block", marginBottom: 6 }}>
          En {b.moneda}
        </strong>
      )}
      <Cifras items={[
        { label: "Total débitos", value: cifra(b.total_debe) },
        { label: "Total créditos", value: cifra(b.total_haber) },
        { label: "Cuadra", value: b.cuadra ? "sí" : "NO",
          tone: b.cuadra ? "ok" : "danger" },
      ]} />
      {b.aviso && (
        <div style={{ margin: "10px 0", padding: 10, borderRadius: 8,
                      border: "1px solid var(--danger-bd)", fontSize: 13 }}>
          <strong>{b.aviso}</strong>
        </div>
      )}
      <Table head={["Cuenta", "Nombre", "Débitos", "Créditos", "Saldo"]}>
        {(b.filas || []).map(f => (
          <tr key={f.code}>
            <td style={{ fontFamily: "monospace" }}>{f.code}</td>
            <td>{f.name || "—"}</td>
            <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(f.debe)}</td>
            <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(f.haber)}</td>
            <td style={{ textAlign: "right", fontFamily: "monospace" }}>{pesos(f.saldo)}</td>
          </tr>
        ))}
      </Table>
      {(b.filas || []).length === 0 && (
        <Empty icon="○" title="Sin movimientos contabilizados"
          hint="Contabilice un comprobante y aparecerá acá." />
      )}
    </div>
  );
}

function Balance() {
  const [rango, setRango] = useState({ from: "", to: "" });
  const q = [rango.from && `from=${rango.from}`, rango.to && `to=${rango.to}`]
    .filter(Boolean).join("&");
  const bal = useDatos(`/accounting/trial-balance${q ? `?${q}` : ""}`);
  const d = bal.datos;
  const variasMonedas = (d?.monedas || []).length > 1;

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

      {d && (variasMonedas ? (
        <>
          <AvisoDeMonedas aviso={d.aviso} />
          {d.monedas.map(b => (
            <BloqueDeBalance key={b.moneda} b={b} conTitulo />
          ))}
        </>
      ) : (
        <BloqueDeBalance b={d} />
      ))}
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
                presentado como si cuadrara es la peor cifra posible.

                GOS-285 · Pero SOLO el descuadre. Con varias monedas el aviso
                explica por qué no hay un total único, y pintarlo en rojo acá lo
                haría leer como «el balance no cuadra», que es otra cosa: cada
                moneda cuadra. Ese aviso va abajo y en tono de advertencia. */}
            {b.aviso && (b.monedas || []).length <= 1 && (
              <div style={{ margin: "0 0 10px", padding: 10, borderRadius: 8,
                            border: "2px solid var(--danger-bd)", fontSize: 13 }}>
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
            {(b.monedas || []).length > 1 ? (
              <>
                <AvisoDeMonedas aviso={b.aviso} />
                {b.monedas.map(m => (
                  <div key={m.moneda} style={{ marginTop: 16 }}>
                    <strong style={{ display: "block", marginBottom: 6 }}>En {m.moneda}</strong>
                    <CuerpoDeBalance b={m} />
                  </div>
                ))}
              </>
            ) : <CuerpoDeBalance b={b} />}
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
            {(r.monedas || []).length > 1 ? (
              <>
                <AvisoDeMonedas aviso={r.aviso} />
                {r.monedas.map(m => (
                  <div key={m.moneda} style={{ marginTop: 16 }}>
                    <strong style={{ display: "block", marginBottom: 6 }}>En {m.moneda}</strong>
                    <CuerpoDeResultados r={m} />
                  </div>
                ))}
              </>
            ) : <CuerpoDeResultados r={r} />}
          </>
        )}
      </Card>
    </>
  );
}

// GOS-285 · El cuerpo del estado de resultados, para UNA moneda.
//
// El costo se suma de dos clases, y esa suma SÍ es legítima: las dos están en
// la misma moneda porque el bloque entero es de una sola. Era ilegítima antes,
// cuando el bloque traía todas las monedas juntas.
function CuerpoDeResultados({ r }) {
  const costo = r.costo_de_ventas === null || r.costos_de_produccion === null
    ? null : r.costo_de_ventas + r.costos_de_produccion;
  return (
    <>
      <Cifras items={[
        { label: "Ingresos", value: cifra(r.ingresos) },
        { label: "Costo", value: cifra(costo) },
        { label: "Utilidad bruta", value: cifra(r.utilidad_bruta) },
        { label: "Gastos", value: cifra(r.gastos) },
        { label: "Resultado", value: cifra(r.resultado),
          // Sin cifra no hay tono: pintar de verde un resultado que no existe
          // diría que se ganó dinero.
          tone: r.resultado === null ? undefined : r.resultado >= 0 ? "ok" : "danger" },
      ]} />
      {(r.clases || []).map(c => <ClaseBloque key={c.code} clase={c} />)}
    </>
  );
}

// GOS-285 · El cuerpo del balance, para UNA moneda. Se usa tal cual con el
// balance de una sola moneda y con cada bloque cuando hay varias: dos copias
// de esta tabla se desincronizarían, que es la otra forma del mismo defecto.
function CuerpoDeBalance({ b }) {
  return (
    <>
      <Cifras items={[
        { label: "Activo", value: cifra(b.activo) },
        { label: "Pasivo", value: cifra(b.pasivo) },
        { label: "Patrimonio + resultado", value: cifra(b.patrimonio_total) },
        { label: "Cuadra", value: b.cuadra ? "sí" : "NO",
          tone: b.cuadra ? "ok" : "danger" },
      ]} />
      {(b.clases || []).map(c => <ClaseBloque key={c.code} clase={c} />)}

      {(b.cuentas_de_orden || []).length > 0 && (
        <div style={{ marginTop: 14 }}>
          <strong style={{ fontSize: 13 }}>Cuentas de orden (fuera del balance)</strong>
          <p style={{ fontSize: 12, color: "var(--muted)", margin: "2px 0 6px" }}>
            {b.nota_cuentas_de_orden}
          </p>
          {b.cuentas_de_orden.map(c => <ClaseBloque key={c.code} clase={c} />)}
        </div>
      )}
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

// ─── GOS-266 · Las reglas de contabilización ────────────────────────────────
//
// Nada en la aplicación creaba un comprobante: el libro existía y había que
// teclearlo aparte, o sea dos trabajos de digitación que van a discrepar.
//
// LO QUE ESTA PANTALLA NO HACE: no propone ninguna cuenta. A qué cuenta va
// cada parte de cada documento lo decide el contador —es la pregunta P29— y
// una cuenta sugerida por el sistema se acepta sin pensarla. Si falta una
// regla, el motor se NIEGA a contabilizar y dice cuál falta; acá se ve qué
// está configurado y qué no.
function Reglas() {
  const cat = useDatos("/accounting/posting-roles");
  // GOS-266 · SE LLAMA `cuentasImputables` Y NO `cuentas` A PROPÓSITO.
  //
  // El detector de campos de pantalla empareja `const X = useDatos(ruta)` con
  // la tabla que lee X, y lleva ese mapa POR ARCHIVO. El panel de conciliación
  // bancaria, en este mismo archivo, ya tenía un `const cuentas`, así que mi
  // declaración posterior se lo pisó y SU TABLA DEJÓ DE ESTAR VIGILADA. Lo
  // dijo el detector al cambiar su lista de saltos, que para eso es una lista
  // de nombres y no un número.
  const cuentasImputables = useDatos("/accounting/accounts?imputables=1");
  const reglas = useDatos("/accounting/posting-rules?inactivas=1");
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => reglas.recargar() });
  const [f, setF] = useState({ source_kind: "", line_role: "", account_code: "",
                               side: "", justification: "" });
  const [doc, setDoc] = useState({ voucher_date: "", source_id: "",
                                   description: "", importes: {} });

  const listaCuentas = cuentasImputables.datos?.cuentas || [];
  const filas = reglas.datos?.rules || [];
  const completo = f.source_kind && f.line_role && f.account_code && f.side
                   && f.justification.trim().length >= 10;
  const docListo = doc.voucher_date && String(doc.source_id).trim()
                   && doc.description.trim()
                   && Object.values(doc.importes).some(v => String(v).trim() && aMenores(v));

  // Los pesos que se teclean pasan a unidades menores enteras, que es como el
  // servidor lleva todo el dinero: un centavo en coma flotante se pierde al
  // sumar mil filas. La coma decimal se acepta porque así se escribe acá.
  function aMenores(v) {
    const t = String(v ?? "").replace(/\./g, "").replace(",", ".").trim();
    if (!t) return 0;
    const n = Number(t);
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  }

  async function contabilizar() {
    const importes = {};
    for (const [rol, v] of Object.entries(doc.importes)) {
      const m = aMenores(v);
      if (m !== 0) importes[rol] = m;
    }
    const r = await correr(() => apiFetch("/accounting/post-document", {
      method: "POST",
      body: { source_kind: f.source_kind, source_id: doc.source_id,
              voucher_date: doc.voucher_date, description: doc.description.trim(),
              importes, post: true },
    }), "Documento contabilizado.");
    if (r?.ok) setDoc({ voucher_date: "", source_id: "", description: "", importes: {} });
  }

  async function guardar() {
    await correr(() => apiFetch("/accounting/posting-rules", {
      method: "POST", body: { ...f, justification: f.justification.trim() },
    }), "Regla guardada.");
    setF(x => ({ ...x, line_role: "", account_code: "", side: "", justification: "" }));
  }

  // Qué papeles del documento elegido ya tienen regla. Es lo que convierte
  // esta pantalla en útil: el motor se niega por lo que falta, y acá se ve.
  const yaConfigurados = new Set(
    filas.filter(r => r.source_kind === f.source_kind && r.active)
         .map(r => r.line_role));

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Aviso />
      <Card>
        <strong style={{ display: "block", marginBottom: 6 }}>
          A qué cuenta va cada parte de cada documento
        </strong>
        <p style={{ margin: "0 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          El sistema aplica estas reglas y no elige ninguna cuenta por su
          cuenta. Si falta una, se niega a contabilizar el documento y dice cuál
          falta: una cuenta equivocada produce un balance que parece correcto y
          está mal.
        </p>

        {cat.error && <Fallo error={cat.error} que="los catálogos"
          onRecargar={cat.recargar} />}
        {cuentasImputables.error && <Fallo error={cuentasImputables.error} que="las cuentas imputables"
          onRecargar={cuentasImputables.recargar} />}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <Field label="Tipo de documento">
            <select style={inp} value={f.source_kind} disabled={obrando}
              onChange={e => setF({ ...f, source_kind: e.target.value })}>
              <option value="">— elija el documento —</option>
              {(cat.datos?.origins || []).map(o => (
                <option key={o} value={o}>{o.replace(/_/g, " ")}</option>
              ))}
            </select>
          </Field>
          <Field label="Parte del documento"
                 hint={f.source_kind
                   ? `${yaConfigurados.size} de este documento ya tienen regla`
                   : "Elija primero el tipo de documento"}>
            <select style={inp} value={f.line_role} disabled={obrando || !f.source_kind}
              onChange={e => setF({ ...f, line_role: e.target.value })}>
              <option value="">— elija la parte —</option>
              {(cat.datos?.roles || []).map(papel => (
                <option key={papel} value={papel}>
                  {papel.replace(/_/g, " ")}
                  {yaConfigurados.has(papel) ? " · ya tiene regla" : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Cuenta" hint="Solo cuentas imputables: las de agrupación no reciben movimientos.">
            <select style={inp} value={f.account_code} disabled={obrando}
              onChange={e => setF({ ...f, account_code: e.target.value })}>
              <option value="">— elija la cuenta —</option>
              {listaCuentas.map(c => (
                <option key={c.code} value={c.code}>{c.code} · {c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Lado" hint="La misma cuenta al lado contrario invierte el asiento.">
            <select style={inp} value={f.side} disabled={obrando}
              onChange={e => setF({ ...f, side: e.target.value })}>
              <option value="">— elija el lado —</option>
              <option value="DEBITO">DÉBITO</option>
              <option value="CREDITO">CRÉDITO</option>
            </select>
          </Field>
        </div>

        <div style={{ marginTop: 8 }}>
          <Field label="Por qué esta cuenta"
                 hint="Es lo que se le responde a un revisor. Mínimo diez caracteres.">
            <input style={inp} value={f.justification} disabled={obrando}
              placeholder="Ingreso por servicios de fletamento de exportación"
              onChange={e => setF({ ...f, justification: e.target.value })} />
          </Field>
        </div>

        <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center" }}>
          <Btn variant="primary" disabled={obrando || !completo} onClick={guardar}>
            {yaConfigurados.has(f.line_role) ? "Reemplazar la regla" : "Guardar la regla"}
          </Btn>
          {!completo && (
            <span style={{ fontSize: 12, color: "var(--muted)" }}>
              Falta documento, parte, cuenta, lado y el motivo escrito.
            </span>
          )}
          {yaConfigurados.has(f.line_role) && (
            <span style={{ fontSize: 12, color: "var(--muted)" }}>
              Esta parte ya tiene regla: guardar la reemplaza, no agrega una segunda.
            </span>
          )}
        </div>
      </Card>

      {/* GOS-266 · CONTABILIZAR UN DOCUMENTO CON LAS REGLAS PUESTAS.

          No es el formulario de comprobante en otra forma: ahí se teclean las
          CUENTAS a mano, y acá se teclean las CIFRAS DEL DOCUMENTO y las
          reglas eligen las cuentas. Es el camino para reintentar cuando la
          primera vez faltaba una regla, y es lo que permite comprobar que las
          reglas hacen lo que su autor cree antes de que un módulo las use
          sobre cien facturas.

          Solo se piden las partes que YA tienen regla para ese documento: una
          casilla de una parte sin regla solo sirve para que el servidor la
          rechace. */}
      {f.source_kind && yaConfigurados.size > 0 && (
        <Card>
          <strong style={{ display: "block", marginBottom: 6 }}>
            Contabilizar un documento de tipo {String(f.source_kind).replace(/_/g, " ")}
          </strong>
          <p style={{ margin: "0 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
            Se tecleán las cifras del documento; las cuentas las eligen las
            reglas de arriba. El mismo documento no se puede contabilizar dos
            veces.
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "150px 1fr", gap: 8 }}>
            <Field label="Fecha">
              <input style={inp} type="date" value={doc.voucher_date} disabled={obrando}
                onChange={e => setDoc({ ...doc, voucher_date: e.target.value })} />
            </Field>
            <Field label="Número del documento"
                   hint="Sin el número no se puede rastrear ni impedir el doble conteo.">
              <input style={inp} value={doc.source_id} placeholder="90265" disabled={obrando}
                onChange={e => setDoc({ ...doc, source_id: e.target.value })} />
            </Field>
          </div>
          <div style={{ marginTop: 8 }}>
            <Field label="Descripción" hint="Lo que se lee seis meses después">
              <input style={inp} value={doc.description} disabled={obrando}
                placeholder="Factura de flete Cartagena–Argel"
                onChange={e => setDoc({ ...doc, description: e.target.value })} />
            </Field>
          </div>
          <div style={{ marginTop: 8, display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
            {[...yaConfigurados].map(rol => (
              <Field key={rol} label={rol.replace(/_/g, " ")}
                     hint="En pesos. Vacío o cero: no se escribe esa línea.">
                <input style={inp} value={doc.importes[rol] || ""} disabled={obrando}
                  placeholder="0"
                  onChange={e => setDoc({ ...doc,
                    importes: { ...doc.importes, [rol]: e.target.value } })} />
              </Field>
            ))}
          </div>
          <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center" }}>
            <Btn variant="primary" disabled={obrando || !docListo} onClick={contabilizar}>
              Contabilizar el documento
            </Btn>
            {!docListo && (
              <span style={{ fontSize: 12, color: "var(--muted)" }}>
                Falta la fecha, el número, la descripción o alguna cifra.
              </span>
            )}
          </div>
        </Card>
      )}

      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10 }}>
          <strong>Reglas configuradas</strong>
          <Chip>{filas.length}</Chip>
        </div>
        {reglas.error ? (
          <Fallo error={reglas.error} que="las reglas" onRecargar={reglas.recargar} />
        ) : filas.length === 0 ? (
          <Empty icon="○" title="Sin reglas configuradas"
            hint="Mientras no haya reglas, ningún documento se contabiliza solo y el sistema lo dice al intentarlo." />
        ) : (
          <Table head={["Documento", "Parte", "Cuenta", "Lado", "Por qué", "Activa"]}>
            {filas.map(r => (
              <tr key={r.id}>
                <td>{String(r.source_kind).replace(/_/g, " ")}</td>
                <td>{String(r.line_role).replace(/_/g, " ")}</td>
                <td>{r.account_code}{r.account_name ? ` · ${r.account_name}` : ""}</td>
                <td>{r.side}</td>
                <td style={{ fontSize: 12.5, color: "var(--muted)" }}>{r.justification}</td>
                <td>{r.active ? "sí" : "no"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

// ─── GOS-267 · Las facturas emitidas que todavía no están en el libro ───────
//
// POR QUÉ HAY UN BOTÓN Y NO CONTABILIZACIÓN AUTOMÁTICA
//
// El motor ya convierte una factura en asiento. Hacerlo solo exigiría decidir
// CUÁNDO se reconoce contablemente una factura —al numerarla, al enviarla, o
// cuando la DIAN la acepta— y la diferencia cae entre dos meses cuando la
// factura se numera el 31 y se acepta el 1. Un mes ya declarado no se corrige
// a la ligera, así que ese momento lo elige el contador (P38).
//
// LO QUE ESTA PANTALLA NO PIDE: las cifras. Las trae el servidor del documento.
// Si se teclearan acá, el asiento y la factura podrían decir cosas distintas,
// que es el defecto que esto viene a cerrar, no a mover de sitio.
// ─── GOS-284 · LA FECHA DEL ASIENTO CUANDO EL MES DEL DOCUMENTO ESTÁ CERRADO ─
//
// EL DEFECTO QUE CIERRA
//
// Un documento fechado en un mes YA CERRADO se puede asentar —el servidor
// acepta otra fecha de comprobante, y asentarlo en el mes abierto es el
// tratamiento correcto de un documento que llegó tarde—. Pero estas cuatro
// pantallas mandaban `body: {}`, o sea la fecha del documento, así que el
// botón decía «listo para asentar» y volvía con PERIODO_CERRADO.
//
// POR QUÉ UNA PIEZA Y NO CUATRO COPIAS
//
// Son cuatro paneles con la misma regla. En este repositorio, una regla
// escrita cuatro veces se arregla una vez y se queda mal en las otras tres:
// ha pasado con el alcance de empresa, con el bloqueo de credenciales y con
// el aviso de magnitud. Una sola pieza, usada por los cuatro.
//
// LO QUE NO HACE: elegir la fecha. Poner hoy por omisión movería la venta de
// mes sin que nadie lo decidiera, y el mes de un ingreso no es un detalle de
// presentación. Sin fecha, el botón no se habilita.
// ─── GOS-516 · LA MISMA PÉRDIDA DE FOCO, EN CONTABILIDAD ────────────────────
//
// `Celda` se declaraba DENTRO del hook. Un hook se vuelve a ejecutar en cada
// dibujo del componente que lo usa, así que `Celda` era una función nueva cada
// vez: React veía otro tipo de componente en esa posición, DESMONTABA el
// subárbol y montaba uno nuevo.
//
// Acá lo que se remonta es un `<input type="date">`. El efecto es el mismo que
// en el formulario de cotizaciones —se escribe un carácter y hay que volver a
// hacer clic—, y además cierra de golpe el calendario del navegador a medio
// elegir, que es peor de usar que un campo de texto.
//
// Sacado al ámbito del módulo, su identidad ya no cambia.
function CeldaFechaDeAsiento({ fila, valor, onCambio }) {
  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ fontSize: 12, color: "#92400e", marginBottom: 4 }}>
        su mes ({String(fila.issue_date || fila.doc_date || fila.value_date || "")
                  .slice(0, 7)}) está cerrado — elija la fecha del asiento
      </div>
      <input type="date" style={{ ...inp, maxWidth: 160 }}
        value={valor}
        onChange={e => onCambio(e.target.value)} />
    </div>
  );
}

function useFechaDeAsiento() {
  const [fechas, setFechas] = useState({});
  const pide   = (f) => !!f?.periodo_cerrado;
  const falta  = (f) => pide(f) && !fechas[f.id];
  const cuerpo = (f, extra = {}) =>
    pide(f) ? { ...extra, voucher_date: fechas[f.id] } : extra;

  // Las fechas frescas viajan por referencia, no por cierre. Es lo que permite
  // que el envoltorio tenga identidad ESTABLE —`useCallback` con lista vacía—
  // sin quedarse leyendo un valor viejo: el envoltorio se vuelve a dibujar con
  // su padre y lee la referencia en ese momento.
  //
  // Sin esto habría que elegir entre un componente estable con datos
  // congelados o datos frescos con un componente que se remonta. La referencia
  // quita esa disyuntiva.
  const fechasRef = useRef(fechas);
  fechasRef.current = fechas;

  // Todas las llamadas siguen escribiéndose `<fechaAsiento.Celda fila={x} />`:
  // la corrección no toca ninguno de los cinco sitios que ya lo usan.
  const Celda = useCallback(({ fila }) => !pide(fila) ? null : (
    <CeldaFechaDeAsiento
      fila={fila}
      valor={fechasRef.current[fila.id] || ""}
      onCambio={(v) => setFechas(prev => ({ ...prev, [fila.id]: v }))} />
  ), []);

  return { pide, falta, cuerpo, Celda };
}

function Pendientes() {
  const pend = useDatos("/accounting/pending-documents");
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => pend.recargar() });
  const fechaAsiento = useFechaDeAsiento();

  const filas = pend.datos?.documentos || [];
  const listas = filas.filter(d => d.se_puede_asentar).length;

  async function asentar(doc) {
    await correr(() => apiFetch(`/accounting/invoices/${doc.id}/post`,
      { method: "POST", body: fechaAsiento.cuerpo(doc) }),
      `Factura ${doc.full_number} contabilizada.`);
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Aviso />
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Facturas emitidas sin asiento</strong>
          <Chip tone={filas.length > 0 && listas === 0 ? "danger" : "neutral"}>
            {filas.length} pendiente(s) · {listas} con reglas completas
          </Chip>
        </div>
        <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          La lista se calcula comparando cada documento con los comprobantes, no
          se guarda aparte: si se anula un asiento, su factura vuelve a
          aparecer acá. El asiento se fecha el día de EMISIÓN de la factura.
        </p>

        {pend.error ? (
          <Fallo error={pend.error} que="las facturas pendientes"
                 onRecargar={pend.recargar} />
        ) : filas.length === 0 ? (
          <Empty icon="✓" title="Todas las facturas emitidas están en el libro" />
        ) : (
          <Table head={["Número", "Fecha", "Cliente", "Total", "Estado", ""]}>
            {filas.map(d => (
              <tr key={d.id}>
                <td>{d.full_number}</td>
                <td>{d.issue_date}</td>
                <td>{d.client_name || "—"}
                  {d.client_nit ? <span style={{ color: "var(--muted)" }}> · {d.client_nit}</span> : null}
                </td>
                {/* GOS-277 · `total_minor`, no `total`: la columna de la factura
                    está en PESOS y `pesos()` formatea unidades menores, así que
                    con el valor crudo la factura se mostraba cien veces más
                    pequeña. El servidor ahora devuelve el nombre con la unidad. */}
                <td style={{ textAlign: "right" }}>{pesos(d.total_minor)} {d.currency}</td>
                <td>
                  {d.se_puede_asentar ? (
                    <span style={{ color: "var(--muted)", fontSize: 12 }}>
                      listo para asentar
                    </span>
                  ) : (
                    // Decir QUÉ falta, no solo que no se puede: con el nombre
                    // de la regla, quien lo lee sabe qué ir a configurar.
                    <span style={{ fontSize: 12, color: "#92400e" }}>
                      falta la regla de {d.reglas_que_faltan.join(", ").toLowerCase().replace(/_/g, " ")}
                    </span>
                  )}
                  <fechaAsiento.Celda fila={d} />
                </td>
                <td>
                  <Btn disabled={obrando || !d.se_puede_asentar
                                 || fechaAsiento.falta(d)}
                       onClick={() => asentar(d)}>Contabilizar</Btn>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

// ─── GOS-268 · La caja menor sin asiento ────────────────────────────────────
//
// Misma forma que las facturas, y por los mismos motivos: la lista se calcula
// comparando cada documento con los comprobantes, las cifras las trae el
// servidor del documento, y el asiento se fecha el día del documento.
//
// Lo que esta pestaña muestra y la de facturas no: LA DIRECCIÓN. En un gasto la
// caja se acredita y en una reposición se debita, así que son dos tipos de
// documento con reglas distintas, y hay que ver cuál es cada uno para saber
// qué regla falta configurar.
function CajaSinAsentar() {
  const pend = useDatos("/accounting/pending-cash");
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => pend.recargar() });
  const fechaAsiento = useFechaDeAsiento();

  const filas = pend.datos?.documentos || [];
  const listos = filas.filter(c => c.se_puede_asentar).length;

  async function asentar(c) {
    await correr(() => apiFetch(`/accounting/cash-documents/${c.id}/post`,
      { method: "POST", body: fechaAsiento.cuerpo(c) }),
      `Documento ${c.doc_number} contabilizado.`);
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Aviso />
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Caja menor sin asiento</strong>
          <Chip tone={filas.length > 0 && listos === 0 ? "danger" : "neutral"}>
            {filas.length} pendiente(s) · {listos} con reglas completas
          </Chip>
        </div>
        <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          Al libro van los AUTORIZADOS y los PAGADOS: un borrador no compromete
          el gasto. Un gasto acredita la caja; una reposición la debita, así que
          cada dirección lleva sus propias reglas.
        </p>

        {pend.error ? (
          <Fallo error={pend.error} que="la caja menor pendiente"
                 onRecargar={pend.recargar} />
        ) : filas.length === 0 ? (
          <Empty icon="✓" title="Toda la caja menor autorizada está en el libro" />
        ) : (
          <Table head={["Documento", "Fecha", "Dirección", "Concepto", "Importe",
                        "Estado", ""]}>
            {filas.map(c => (
              <tr key={c.id}>
                <td>{c.doc_number}</td>
                <td>{String(c.doc_date || "").slice(0, 10)}</td>
                <td>{c.direction === "ENTRADA" ? "reposición" : "gasto"}</td>
                <td>{c.concept || c.counterparty_name || "—"}
                  {c.area ? <span style={{ color: "var(--muted)" }}> · {c.area}</span> : null}
                </td>
                {/* El importe de caja menor viene en DECIMAL, no en unidades
                    menores: es la única cifra de esta pantalla que no pasa por
                    `pesos()`, y convertirla acá produciría el número dividido
                    cien veces. */}
                <td style={{ textAlign: "right" }}>
                  {Number(c.amount || 0).toLocaleString("es-CO",
                    { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {c.currency}
                </td>
                <td>
                  {c.se_puede_asentar ? (
                    <span style={{ color: "var(--muted)", fontSize: 12 }}>{c.state}</span>
                  ) : (
                    <span style={{ fontSize: 12, color: "#92400e" }}>
                      falta la regla de {c.reglas_que_faltan.join(", ").toLowerCase()}
                      {" en "}{String(c.source_kind).replace(/_/g, " ").toLowerCase()}
                    </span>
                  )}
                  <fechaAsiento.Celda fila={c} />
                </td>
                <td>
                  <Btn disabled={obrando || !c.se_puede_asentar
                                 || fechaAsiento.falta(c)}
                       onClick={() => asentar(c)}>Contabilizar</Btn>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

// ─── GOS-269 · Facturas de proveedor sin asiento ────────────────────────────
//
// Misma forma que las demás. Esta ya guarda el dinero en unidades menores
// enteras, así que el importe pasa por `pesos()` —al contrario del de caja
// menor, que viene decimal—.
function ProveedoresSinAsentar() {
  const pend = useDatos("/accounting/pending-supplier-invoices");
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => pend.recargar() });
  const fechaAsiento = useFechaDeAsiento();

  const filas = pend.datos?.documentos || [];
  const listas = filas.filter(f => f.se_puede_asentar).length;

  async function asentar(f) {
    await correr(() => apiFetch(`/accounting/supplier-invoices/${f.id}/post`,
      { method: "POST", body: fechaAsiento.cuerpo(f) }),
      `Factura ${f.supplier_number} contabilizada.`);
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Aviso />
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Facturas de proveedor sin asiento</strong>
          <Chip tone={filas.length > 0 && listas === 0 ? "danger" : "neutral"}>
            {filas.length} pendiente(s) · {listas} con reglas completas
          </Chip>
        </div>
        <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          Al libro van las APROBADAS y las PAGADAS: una recibida o en revisión
          todavía puede rechazarse. El asiento se fecha con la fecha del
          documento del proveedor, que es la que cruza con su contabilidad.
        </p>

        {pend.error ? (
          <Fallo error={pend.error} que="las facturas de proveedor pendientes"
                 onRecargar={pend.recargar} />
        ) : filas.length === 0 ? (
          <Empty icon="✓" title="Todas las facturas de proveedor aprobadas están en el libro" />
        ) : (
          <Table head={["Número", "Fecha", "Proveedor", "Total", "Estado", ""]}>
            {filas.map(f => (
              <tr key={f.id}>
                <td>{f.supplier_number}</td>
                <td>{String(f.issue_date || "").slice(0, 10)}</td>
                <td>{f.supplier_name || "—"}
                  {f.area_code ? <span style={{ color: "var(--muted)" }}> · {f.area_code}</span> : null}
                </td>
                <td style={{ textAlign: "right" }}>{pesos(f.total_minor)} {f.currency}</td>
                <td>
                  {f.se_puede_asentar ? (
                    <span style={{ color: "var(--muted)", fontSize: 12 }}>{f.state}</span>
                  ) : (
                    <span style={{ fontSize: 12, color: "#92400e" }}>
                      falta la regla de {f.reglas_que_faltan.join(", ").toLowerCase()}
                    </span>
                  )}
                  <fechaAsiento.Celda fila={f} />
                </td>
                <td>
                  <Btn disabled={obrando || !f.se_puede_asentar
                                 || fechaAsiento.falta(f)}
                       onClick={() => asentar(f)}>Contabilizar</Btn>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

// ─── GOS-270 · Líneas del extracto sin asiento ──────────────────────────────
//
// Solo las SIN EMPAREJAR: una línea conciliada ya está en el libro y asentarla
// otra vez duplicaría el movimiento.
//
// LO QUE ESTA PANTALLA PIDE Y LAS OTRAS NO: qué ES el movimiento. Una línea
// del extracto no dice a qué cuenta va —una comisión, el 4x1000, unos
// intereses— y el sistema no lo adivina. El desplegable ofrece SOLO los papeles
// que ya tienen regla para esa dirección: ofrecer uno sin regla enseñaría que
// los botones mienten.
//
// La cuenta del banco no se pide: ya está configurada en la cuenta bancaria.
function LineasBancarias() {
  const pend = useDatos("/accounting/pending-bank-lines");
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => pend.recargar() });
  const fechaAsiento = useFechaDeAsiento();
  const [papelDe, setPapelDe] = useState({});

  const filas = pend.datos?.lineas || [];
  const listas = filas.filter(l => l.se_puede_asentar).length;

  async function asentar(l) {
    await correr(() => apiFetch(`/accounting/bank-lines/${l.id}/post`, {
      method: "POST", body: fechaAsiento.cuerpo(l, { line_role: papelDe[l.id] }),
    }), `Línea ${l.line_no} contabilizada.`);
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Aviso />
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>Líneas del extracto sin asiento</strong>
          <Chip tone={filas.length > 0 && listas === 0 ? "danger" : "neutral"}>
            {filas.length} sin conciliar · {listas} con reglas disponibles
          </Chip>
        </div>
        <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          Son los movimientos que el banco hizo y que nadie registró:
          comisiones, el 4x1000, intereses. Las líneas ya emparejadas con un
          asiento no aparecen, porque ya están en el libro. La cuenta del banco
          sale de la cuenta bancaria; lo que hay que decir es qué ES el
          movimiento.
        </p>

        {pend.error ? (
          <Fallo error={pend.error} que="las líneas del extracto"
                 onRecargar={pend.recargar} />
        ) : filas.length === 0 ? (
          <Empty icon="✓" title="No hay líneas del extracto sin conciliar ni asentar" />
        ) : (
          <Table head={["Fecha", "Descripción", "Banco", "Dirección", "Importe",
                        "Qué es", ""]}>
            {filas.map(l => (
              <tr key={l.id}>
                <td>{String(l.value_date || "").slice(0, 10)}</td>
                <td>{l.description || "—"}
                  {l.reference ? <span style={{ color: "var(--muted)" }}> · {l.reference}</span> : null}
                </td>
                <td>{l.bank_name}
                  {l.account_last4 ? <span style={{ color: "var(--muted)" }}> ····{l.account_last4}</span> : null}
                </td>
                <td>{l.direction === "ENTRADA" ? "entra" : "sale"}</td>
                <td style={{ textAlign: "right" }}>{pesos(l.amount_minor)} {l.currency}</td>
                <td>
                  {l.se_puede_asentar ? (
                    <select style={inp} value={papelDe[l.id] || ""} disabled={obrando}
                      onChange={e => setPapelDe(p => ({ ...p, [l.id]: e.target.value }))}>
                      <option value="">— elija qué es —</option>
                      {l.papeles_disponibles.map(p => (
                        <option key={p.line_role} value={p.line_role}>
                          {p.line_role.replace(/_/g, " ").toLowerCase()} · {p.account_code}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span style={{ fontSize: 12, color: "#92400e" }}>
                      sin reglas para {String(l.source_kind).replace(/_/g, " ").toLowerCase()}
                    </span>
                  )}
                  <fechaAsiento.Celda fila={l} />
                </td>
                <td>
                  <Btn disabled={obrando || !l.se_puede_asentar || !papelDe[l.id]
                                 || fechaAsiento.falta(l)}
                       onClick={() => asentar(l)}>Contabilizar</Btn>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

// ─── GOS-292 · El anticipo del cliente y su abono, sin asiento ──────────────
//
// GOS-291 construyó el anticipo y lo dejó fuera del libro: la plata entraba al
// sistema y la contabilidad no se enteraba. Son DOS paneles porque son dos
// hechos contables: recibir la plata crea un pasivo con el cliente, y abonarla a
// la factura cruza ese pasivo contra la cuenta por cobrar. Un solo panel
// escondería que el segundo asiento falta, y entonces el pasivo con el cliente
// quedaría abierto en el libro aunque la factura ya esté cobrada.
//
// Los dos usan la MISMA pieza de fecha de asiento que los otros cuatro paneles:
// una regla escrita seis veces se arregla una vez y se queda mal en las otras
// cinco. Y el cuerpo de la tabla también se comparte, por lo mismo.
function SinAsentarGenerico({ titulo, explica, ruta, rutaPost, columnas, fila }) {
  const pend = useDatos(ruta);
  const { obrando, correr, Aviso } = useAccion({ onHecho: () => pend.recargar() });
  const fechaAsiento = useFechaDeAsiento();

  const filas = pend.datos?.documentos || [];
  const listos = filas.filter(d => d.se_puede_asentar).length;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Aviso />
      <Card>
        <div style={{ display: "flex", justifyContent: "space-between",
                      alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <strong>{titulo}</strong>
          <Chip tone={filas.length > 0 && listos === 0 ? "danger" : "neutral"}>
            {filas.length} pendiente(s) · {listos} con reglas completas
          </Chip>
        </div>
        <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
          {explica}
        </p>

        {pend.error ? (
          <Fallo error={pend.error} que={titulo.toLowerCase()} onRecargar={pend.recargar} />
        ) : filas.length === 0 ? (
          <Empty icon="." title="Todo está en el libro" />
        ) : (
          <Table head={[...columnas, "Importe", "Estado", ""]}>
            {filas.map(d => (
              <tr key={d.id}>
                {fila(d)}
                <td style={{ textAlign: "right" }}>{pesos(d.total_minor)} {d.currency}</td>
                <td>
                  {d.se_puede_asentar ? (
                    <span style={{ color: "var(--muted)", fontSize: 12 }}>listo</span>
                  ) : (
                    <span style={{ fontSize: 12, color: "#92400e" }}>
                      falta la regla de{" "}
                      {d.reglas_que_faltan.join(", ").toLowerCase().replace(/_/g, " ")}
                    </span>
                  )}
                  <fechaAsiento.Celda fila={d} />
                </td>
                <td>
                  <Btn disabled={obrando || !d.se_puede_asentar || fechaAsiento.falta(d)}
                    onClick={() => correr(() => apiFetch(`${rutaPost}/${d.id}/post`,
                      { method: "POST", body: fechaAsiento.cuerpo(d) }),
                      "Contabilizado.")}>
                    Contabilizar
                  </Btn>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

function AnticiposSinAsentar() {
  return <SinAsentarGenerico
    titulo="Anticipos de clientes sin asiento"
    explica={"Plata que ENTRO. Al recibirla nace un pasivo con el cliente: todavia " +
             "no es un ingreso, porque el servicio no se ha prestado. La cuenta la " +
             "decide la regla, no el sistema."}
    ruta="/accounting/pending-client-advances"
    rutaPost="/accounting/client-advances"
    columnas={["Anticipo", "Fecha", "Cliente", "Soporte"]}
    fila={d => (<>
      <td style={{ fontFamily: "monospace" }}>{d.advance_code}</td>
      <td>{d.received_at}</td>
      <td>{d.client_name || "-"}</td>
      <td>{d.support_ref}</td>
    </>)} />;
}

function AbonosSinAsentar() {
  return <SinAsentarGenerico
    titulo="Abonos de anticipo sin asiento"
    explica={"Cruzar el anticipo contra la factura NO mueve plata: es una " +
             "reclasificacion, y por eso no toca banco. Sin este asiento, el " +
             "pasivo con el cliente queda abierto aunque la factura este cobrada."}
    ruta="/accounting/pending-advance-applications"
    rutaPost="/accounting/advance-applications"
    columnas={["Anticipo", "Factura", "Aplicado", "Soporte"]}
    fila={d => (<>
      <td style={{ fontFamily: "monospace" }}>{d.advance_code}</td>
      <td>{d.full_number || "-"}</td>
      <td>{String(d.applied_at || "").slice(0, 10)}</td>
      <td>{d.support_ref}</td>
    </>)} />;
}

function AnticiposDeFleteSinAsentar() {
  return <SinAsentarGenerico
    titulo="Anticipos de flete sin asiento"
    explica={"Plata que SALIO al transportador. Al desembolsarla nace un derecho: " +
             "el transportador le debe a GLV el soporte del gasto. Solo entra al " +
             "libro lo DESEMBOLSADO: lo solicitado o aprobado no movio plata."}
    ruta="/accounting/pending-freight-advances"
    rutaPost="/accounting/freight-advances"
    columnas={["Anticipo", "Desembolsado", "Transportadora", "Concepto"]}
    fila={d => (<>
      <td style={{ fontFamily: "monospace" }}>{d.advance_code}</td>
      <td>{String(d.disbursed_at || "").slice(0, 10)}</td>
      <td>{d.carrier_name || "-"}</td>
      <td style={{ fontSize: 12 }}>{d.concept || "-"}</td>
    </>)} />;
}

function LegalizacionesSinAsentar() {
  return <SinAsentarGenerico
    titulo="Legalizaciones de anticipo sin asiento"
    explica={"Legalizar NO mueve plata: cancela el derecho contra el costo del " +
             "flete. Lo que cambia es que ese dinero deja de ser un anticipo y " +
             "pasa a ser costo. Sin este asiento, el derecho queda abierto en el " +
             "libro aunque el soporte ya este entregado."}
    ruta="/accounting/pending-advance-settlements"
    rutaPost="/accounting/advance-settlements"
    columnas={["Anticipo", "Soporte", "Tipo", "Legalizado"]}
    fila={d => (<>
      <td style={{ fontFamily: "monospace" }}>{d.advance_code}</td>
      <td>{d.evidence_ref}</td>
      <td style={{ fontSize: 12 }}>{d.evidence_type}</td>
      <td>{String(d.settled_at || "").slice(0, 10)}</td>
    </>)} />;
}

const PESTANAS = [
  // GOS-323 · El extracto para el contador va PRIMERO, y es a propósito.
  //
  // El dueño no tiene programa contable: trabaja en Excel. Las demás pestañas
  // construyen el libro —y ninguna puede asentar una cifra hasta que su contador
  // defina las reglas de cuentas—, pero ésta entrega los datos que YA existen, en
  // el formato con el que de verdad trabajan, sin esperar ninguna respuesta.
  //
  // Ponerla de última la dejaría detrás de doce pestañas que todavía no sirven.
  ["extracto-contable", "Extracto para el contador", ExtractoContable],
  ["diario", "Comprobante de diario", Comprobantes],
  ["catalogo", "Catálogo de cuentas", Catalogo],
  ["balance", "Balance de prueba", Balance],
  ["estados", "Estados financieros", Estados],
  ["banco", "Conciliación bancaria", Conciliacion],
  ["pendientes", "Facturas sin asiento", Pendientes],
  ["caja", "Caja menor sin asiento", CajaSinAsentar],
  ["proveedores", "Proveedores sin asiento", ProveedoresSinAsentar],
  ["extracto", "Extracto sin asiento", LineasBancarias],
  ["anticipos", "Anticipos sin asiento", AnticiposSinAsentar],
  ["abonos", "Abonos sin asiento", AbonosSinAsentar],
  ["flete", "Anticipos de flete sin asiento", AnticiposDeFleteSinAsentar],
  ["legalizaciones", "Legalizaciones sin asiento", LegalizacionesSinAsentar],
  ["reglas", "Reglas de contabilización", Reglas],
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
