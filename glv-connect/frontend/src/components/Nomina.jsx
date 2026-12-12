// ─── GOS-102 · Nómina y costo de personal ───────────────────────────────────
//
// > «Agregar salario a cada cargo y éste liquidar sobre esa base parafiscales y
// >  otros. Así podemos definir qué nos cuesta un empleado al mes, los costos
// >  en la empresa y por operación.»                        (el dueño, hoy)
//
// La pantalla entra por donde entra la pregunta: primero LO QUE CUESTA, después
// el detalle de dónde sale. Y lo primero que se ve arriba no es el total: es lo
// que al total le FALTA, porque un total de nómina incompleto que se vea
// completo es el que alguien usa para presupuestar.

import React, { useState, useEffect } from "react";
import { Card, Btn, Chip, Field } from "./ui/Kit.jsx";
import { PanelShell, Cifras, Lista, fmtMoneda } from "./ui/Panel.jsx";
import { apiFetch } from "../api.js";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import * as dinero from "../money.js";

const CLASES_ARL = [
  ["", "— sin clase —"],
  ["I", "I — administrativo (0,522 %)"],
  ["II", "II — comercio ligero (1,044 %)"],
  ["III", "III — manufactura (2,436 %)"],
  ["IV", "IV — transporte y bodega (4,350 %)"],
  ["V", "V — portuaria y alto riesgo (6,960 %)"],
];

export function Nomina() {
  const [cargos, setCargos] = useState([]);
  const [empresa, setEmpresa] = useState(null);
  const [ajustes, setAjustes] = useState(null);
  const [tarifas, setTarifas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  const [abierto, setAbierto] = useState(null);
  const [verTarifas, setVerTarifas] = useState(false);

  // ─── GOS-102 · «Y por operación» ───────────────────────────────────────
  //
  // Esta parte de la pantalla es la mitad que hace que la petición del dueño
  // funcione. Sin un sitio donde registrar la dedicación, el costo por
  // operación sería SIEMPRE CERO, y un cero que no se puede cambiar es peor
  // que no tener la función: parece que el personal no cuesta nada en ninguna
  // operación.
  //
  // La detectora de endpoints sin pantalla me lo marcó al correr la suite, y
  // tenía razón: `POST /payroll/dedications` existía sin dónde hacerle clic.
  const [ops, setOps] = useState([]);
  const [opSel, setOpSel] = useState("");
  const [cargoSel, setCargoSel] = useState("");
  const [periodo, setPeriodo] = useState(new Date().toISOString().slice(0, 7));
  const [horas, setHoras] = useState("");
  const [costoOp, setCostoOp] = useState(null);
  const [sinAsignar, setSinAsignar] = useState(null);

  // El formulario de salario.
  const [salario, setSalario] = useState("");
  const [moneda, setMoneda] = useState("COP");
  const [clase, setClase] = useState("");
  // GOS-105 · La justificación del riesgo, obligatoria al asignar clase.
  const [justifica, setJustifica] = useState("");
  const [desde, setDesde] = useState("");
  const [noSalarial, setNoSalarial] = useState("");

  const { obrando, correr, Aviso } = useAccion({ onHecho: () => cargar() });

  async function cargar() {
    setCargando(true); setError(null);
    try {
      await dinero.cargarMonedas(() => apiFetch("/finance/currencies"));
      const [c, e, a, t, o] = await Promise.all([
        apiFetch("/payroll/positions"),
        apiFetch("/payroll/company-cost"),
        apiFetch("/payroll/settings"),
        apiFetch("/payroll/rates"),
        // Las operaciones, para poder asignarles dedicación. Si el módulo no
        // está asignado al cargo de quien mira, la lista llega vacía y el
        // bloque de operación no se muestra: no se rompe la pantalla.
        apiFetch("/operations-spine/?limit=100").catch(() => ({ operations: [] })),
      ]);
      setCargos(c.positions ?? []);
      setEmpresa(e);
      setAjustes(a.settings ?? null);
      setTarifas(t.countries ?? []);
      setOps(o.operations ?? []);
      if (a.settings?.base_currency) setMoneda(a.settings.base_currency);
    } catch (e) { setError(e); } finally { setCargando(false); }
  }
  useEffect(() => { cargar(); }, []);

  const abiertoCargo = cargos.find(c => c.id === abierto);
  // Las áreas operativas son las que llevan piso de clase IV. La lista vive en
  // el servicio y acá se repite el nombre del área, que es lo que la pantalla
  // tiene: si el servidor rechaza una clase que la pantalla ofreció, manda el
  // servidor y el mensaje lo explica.
  const esOperativo = String(abiertoCargo?.area || "").toUpperCase() === "OPERACIONES";

  async function guardarSalario() {
    const menores = dinero.aMenores(salario, moneda);
    if (menores === null) return;
    await correr(() => apiFetch(`/payroll/positions/${abierto}/salary`, {
      method: "POST",
      body: {
        // La conversión a unidades menores la hace la PANTALLA y el servidor
        // recibe el entero. Un segundo lector del mismo texto son dos
        // resultados el día que uno cambie, y eso ya nos pasó hoy con los
        // campos de proyecto de la proforma.
        monthlyMinor: menores,
        currency: moneda,
        riskClass: clase || undefined,
        riskJustification: clase ? justifica : undefined,
        nonsalaryMinor: dinero.aMenores(noSalarial, moneda) ?? 0,
        validFrom: desde || undefined,
      },
    }), "Salario fijado. La vigencia anterior quedó cerrada, no borrada.");
    setSalario(""); setNoSalarial(""); setJustifica("");
  }

  async function verOperacion() {
    if (!opSel) return;
    const [c, s] = await Promise.all([
      apiFetch(`/payroll/operation-cost?operation_id=${opSel}&period=${periodo}`)
        .catch(e => ({ ok: false, error: e.message })),
      apiFetch(`/payroll/unassigned?period=${periodo}`)
        .catch(() => null),
    ]);
    setCostoOp(c); setSinAsignar(s);
  }

  async function registrarHoras() {
    await correr(() => apiFetch("/payroll/dedications", { method: "POST", body: {
      operation_id: Number(opSel), position_id: Number(cargoSel),
      period: periodo, hours: Number(horas),
    } }), "Dedicación registrada.");
    setHoras("");
    verOperacion();
  }

  return (
    <PanelShell
      titulo="Nómina y costo de personal" mitico="PLUTO"
      subtitulo={"Salario por cargo y liquidación de parafiscales, prestaciones y " +
                 "seguridad social de Colombia, Brasil y Estados Unidos. Las tarifas " +
                 "legales son datos con fecha de vigencia y fuente, no números " +
                 "escritos en el código: una nómina de marzo tiene que seguir " +
                 "diciendo lo mismo dentro de tres años."}
      cargando={cargando} error={error}
      onRecargar={cargar}
      acciones={
        <Btn variant="ghost" onClick={() => setVerTarifas(v => !v)}>
          {verTarifas ? "Ocultar tarifas de ley" : "Ver tarifas de ley"}
        </Btn>
      }
    >
      <Aviso />

      {/* ─── LO QUE AL TOTAL LE FALTA, ANTES DEL TOTAL ──────────────────────
          Va arriba a propósito. Un total de nómina que no diga cuánta gente
          quedó fuera es el que alguien va a usar para presupuestar, y el cero
          de una empresa sin cargos asignados no parece un error: parece un
          hecho. */}
      {empresa && empresa.completo === false && (
        <Card tone="warn">
          <strong>Este total es un PISO, no la nómina de la empresa</strong>
          <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 13 }}>
            {(empresa.avisos ?? []).map((a, i) => <li key={i}>{a}</li>)}
          </ul>
        </Card>
      )}

      {empresa && (
        <Cifras items={[
          { label: "Costo de personal al mes",
            value: fmtMoneda(empresa.total_minor, empresa.currency),
            hint: empresa.completo ? "Completo" : "Incompleto: ver el aviso de arriba",
            tone: empresa.completo ? "ok" : "warn" },
          { label: "Personas costeadas", value: empresa.headcount ?? 0 },
          { label: "Sin cargo asignado", value: empresa.people_without_position ?? 0,
            tone: (empresa.people_without_position ?? 0) > 0 ? "danger" : "ok",
            hint: "No entran en el total" },
          { label: "Vacantes costeadas", value: (empresa.vacancies ?? []).length,
            hint: "Lo que costaría contratarlas" },
        ]} />
      )}

      {/* Los ajustes que mueven el costo más de diez puntos. Van visibles y no
          escondidos en una pantalla de configuración: quien lee el costo tiene
          que saber bajo qué supuestos se calculó. */}
      {ajustes && (
        <Card compact>
          <span style={{ fontSize: 12.5 }}>
            <strong>{ajustes.legal_name}</strong> · {ajustes.country} ·{" "}
            {ajustes.country === "CO" && (
              <>Exoneración art. 114-1:{" "}
                <Chip tone={ajustes.payroll_exonerated ? "ok" : "warn"}>
                  {ajustes.payroll_exonerated ? "sí — no paga SENA, ICBF ni salud" : "no"}
                </Chip>{" "}
                <span style={{ color: "var(--muted)" }}>
                  (son 13,5 puntos del salario)
                </span>
              </>
            )}
            {ajustes.country === "BR" && (
              <>Régimen:{" "}
                <Chip tone="info">{ajustes.payroll_tax_regime || "sin definir"}</Chip>{" "}
                <span style={{ color: "var(--muted)" }}>
                  (dentro del Simples el INSS patronal va en el DAS)
                </span>
              </>
            )}
          </span>
        </Card>
      )}

      {/* ─── Las tarifas de ley, con su fuente ──────────────────────────────
          Se muestran con la NORMA de donde salen. Un porcentaje sin fuente es
          un número que nadie puede verificar y que nadie se atreve a
          corregir. */}
      {verTarifas && tarifas.map(p => (
        <Card key={p.country}>
          <strong>Tarifas de ley — {p.country}</strong>
          <div style={{ marginTop: 10 }}>
            <Lista filas={p.rates}
              cols={[
                ["code", "Concepto", (v, f) => f.label || v],
                ["kind", "Tipo"],
                ["value", "Valor", (v, f) => f.kind === "PORCENTAJE" ? `${v} %` : v],
                ["basis", "Base", (v) => v || "—"],
                ["paid_by", "Lo paga"],
                ["valid_from", "Rige desde"],
                ["source", "Fuente"],
              ]} />
          </div>
        </Card>
      ))}

      {/* ─── El cargo abierto: su salario y el desglose del costo ───────────── */}
      {abiertoCargo && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between",
                        alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <strong>{abiertoCargo.name}</strong>
            <Btn variant="ghost" onClick={() => setAbierto(null)}>Cerrar</Btn>
          </div>

          <div style={{ marginTop: 12, display: "grid", gap: 8,
                        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                        alignItems: "end" }}>
            <Field label={`Salario mensual (${moneda})`}>
              <input style={inputEstilo} value={salario} disabled={obrando}
                     placeholder="2.000.000"
                     onChange={e => setSalario(e.target.value)} />
            </Field>
            <Field label="Moneda">
              <select style={inputEstilo} value={moneda} disabled={obrando}
                      onChange={e => setMoneda(e.target.value)}>
                {(dinero.monedasConocidas().length
                  ? dinero.monedasConocidas() : ["COP", "USD", "BRL"])
                  .map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </Field>
            <Field label="Clase de riesgo (ARL)"
                   hint={esOperativo
                     ? "Cargo operativo: desde clase IV en adelante"
                     : "Sin clase, el costo sale incompleto. Un administrativo en zona portuaria puede ir en clase alta."}>
              <select style={inputEstilo} value={clase} disabled={obrando}
                      onChange={e => setClase(e.target.value)}>
                {/* En un cargo operativo las clases I a III no se ofrecen: es
                    lo único que el dueño pidió bloquear. En los demás se
                    ofrecen todas, porque «puede estar en oficina pero en zona
                    portuaria eso cambia». */}
                {CLASES_ARL
                  .filter(([v]) => !esOperativo || v === "" || ["IV", "V"].includes(v))
                  .map(([v, n]) => <option key={v} value={v}>{n}</option>)}
              </select>
            </Field>
            {/* ─── GOS-105 · La justificación del riesgo · respuesta B1 ──────
                > «Deja un desplegable y una casilla de observaciones obligatoria
                >  que diga agregar justificación del riesgo, eso nos daría el
                >  por qué se le asignó ese riesgo.»

                Solo aparece cuando hay clase seleccionada: pedirla sin clase
                sería pedir que justifique una ausencia. Y el botón de guardar
                se deshabilita sin ella, así que el aviso llega ANTES de
                intentar y no después. */}
            {clase && (
              <Field label="Justificación del riesgo"
                     hint="Obligatoria. Es lo que se le responde a la ARL si pregunta por qué este cargo quedó en esta clase."
                     style={{ gridColumn: "1 / -1" }}>
                <input style={inputEstilo} value={justifica} disabled={obrando}
                       placeholder="Trabaja en la oficina de la zona portuaria: entra a muelle a diario"
                       onChange={e => setJustifica(e.target.value)} />
              </Field>
            )}
            <Field label="No salarial" hint="Auxilios pactados, no base de aportes">
              <input style={inputEstilo} value={noSalarial} disabled={obrando}
                     placeholder="0" onChange={e => setNoSalarial(e.target.value)} />
            </Field>
            <Field label="Rige desde" hint="La vigencia anterior se cierra, no se borra">
              <input style={inputEstilo} type="date" value={desde} disabled={obrando}
                     onChange={e => setDesde(e.target.value)} />
            </Field>
            <Btn variant="primary"
                 disabled={obrando || !salario.trim() || (!!clase && !justifica.trim())}
                 onClick={guardarSalario}>
              Fijar salario
            </Btn>
          </div>

          {/* El desglose, que es lo que permite discutir la cifra con un
              contador. Un total sin desglose no se puede defender. */}
          {abiertoCargo.cost?.ok && (
            <div style={{ marginTop: 14 }}>
              <Lista filas={abiertoCargo.cost.lines}
                cols={[
                  ["label", "Concepto"],
                  ["amount_minor", "Valor",
                    (v, f) => fmtMoneda(v, f.currency)],
                  ["nota", "", (v) => v || ""],
                ]} />
              <div style={{ marginTop: 10, display: "flex", gap: 10, flexWrap: "wrap" }}>
                <Chip tone="info" mono>
                  costo total {fmtMoneda(abiertoCargo.cost.total_minor,
                                         abiertoCargo.cost.currency)}
                </Chip>
                <Chip tone="neutral" mono>
                  sobre el salario {fmtMoneda(abiertoCargo.cost.overhead_minor,
                                              abiertoCargo.cost.currency)}
                </Chip>
                <Chip tone="warn" mono>factor {abiertoCargo.cost.factor}</Chip>
              </div>
            </div>
          )}

          {(abiertoCargo.cost?.avisos ?? []).length > 0 && (
            <Card tone="warn" compact style={{ marginTop: 10 }}>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                {abiertoCargo.cost.avisos.map((a, i) => <li key={i}>{a}</li>)}
              </ul>
            </Card>
          )}

          {abiertoCargo.cost?.ok === false && (
            <Card tone="warn" compact style={{ marginTop: 10 }}>
              <span style={{ fontSize: 12.5 }}>
                {abiertoCargo.cost.detail || abiertoCargo.cost.error}
              </span>
            </Card>
          )}
        </Card>
      )}

      {/* ─── El costo de personal de una operación ─────────────────────────
          Sale de la dedicación REGISTRADA y de nada más. El sistema NO reparte
          el costo del mes entre las operaciones por una regla: el costo de la
          operación que necesitó tres días de un jefe de patio no se parece al
          de la que necesitó tres semanas, y un costo inventado se mete en el
          margen sin que nadie sepa de dónde salió. */}
      {ops.length > 0 && (
        <Card>
          <strong>Costo de personal por operación</strong>
          <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
            Registre cuántas horas dedicó cada cargo a la operación en el mes. El
            porcentaje lo calcula el sistema: quien registra sabe las horas, no qué
            fracción de un mes son.
          </p>

          <div style={{ display: "grid", gap: 8,
                        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                        alignItems: "end" }}>
            <Field label="Operación">
              <select style={inputEstilo} value={opSel} disabled={obrando}
                      onChange={e => { setOpSel(e.target.value); setCostoOp(null); }}>
                <option value="">Elija…</option>
                {ops.map(o => (
                  <option key={o.id} value={o.id}>
                    {o.operation_code} · {o.client_name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Mes">
              <input style={inputEstilo} type="month" value={periodo} disabled={obrando}
                     onChange={e => { setPeriodo(e.target.value); setCostoOp(null); }} />
            </Field>
            <Field label="Cargo">
              <select style={inputEstilo} value={cargoSel} disabled={obrando}
                      onChange={e => setCargoSel(e.target.value)}>
                <option value="">Elija…</option>
                {cargos.filter(c => c.salary).map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Horas dedicadas">
              <input style={inputEstilo} value={horas} disabled={obrando}
                     placeholder="105" onChange={e => setHoras(e.target.value)} />
            </Field>
            <Btn disabled={obrando || !opSel || !cargoSel || !horas.trim()}
                 onClick={registrarHoras}>
              Registrar horas
            </Btn>
            <Btn variant="ghost" disabled={obrando || !opSel} onClick={verOperacion}>
              Ver el costo
            </Btn>
          </div>

          {/* Solo los cargos CON salario aparecen en el desplegable: registrar
              horas de un cargo sin salario deja una dedicación que no se puede
              costear, y el aviso llegaría después de guardar. */}
          {cargos.some(c => !c.salary) && (
            <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
              Solo aparecen los cargos con salario fijado: sin salario no hay nada
              que repartir.
            </p>
          )}

          {costoOp?.ok && (
            <div style={{ marginTop: 14 }}>
              <Lista filas={costoOp.lines}
                cols={[
                  ["position_name", "Cargo"],
                  ["hours", "Horas"],
                  ["share_pct", "% del mes", (v) => `${v} %`],
                  ["monthly_minor", "Costo del cargo al mes",
                    (v, f) => fmtMoneda(v, f.currency)],
                  ["amount_minor", "Imputado a la operación",
                    (v, f) => fmtMoneda(v, f.currency)],
                ]}
                vacio={{ title: "Sin dedicación registrada en este mes" }} />
              <div style={{ marginTop: 10, display: "flex", gap: 10, flexWrap: "wrap" }}>
                <Chip tone="info" mono>
                  costo de personal {fmtMoneda(costoOp.total_minor, costoOp.currency)}
                </Chip>
                <Chip tone="neutral" mono>
                  base {costoOp.hours_per_month} horas/mes
                </Chip>
              </div>
            </div>
          )}

          {costoOp?.aviso && (
            <Card tone="warn" compact style={{ marginTop: 10 }}>
              <span style={{ fontSize: 12.5 }}>{costoOp.aviso}</span>
            </Card>
          )}

          {/* La contraparte honesta: cuánto del costo del mes NO está en
              ninguna operación. Sin esto, un total por operaciones parece la
              nómina entera. */}
          {sinAsignar?.ok && (
            <Card tone="neutral" compact style={{ marginTop: 10 }}>
              <strong style={{ fontSize: 13 }}>Lo que no está en ninguna operación</strong>
              <p style={{ margin: "5px 0 0", fontSize: 12.5 }}>{sinAsignar.detail}</p>
            </Card>
          )}
        </Card>
      )}

      <Card>
        <strong>Cargos y lo que cuesta cada uno</strong>
        <div style={{ marginTop: 10 }}>
          <Lista filas={cargos}
            cols={[
              ["name", "Cargo"],
              ["area", "Área"],
              ["salary", "Salario",
                (v) => v ? fmtMoneda(v.monthly_minor, v.currency)
                         : <Chip tone="warn">sin fijar</Chip>],
              ["salary", "ARL", (v) => v?.risk_class || "—"],
              // La justificación se MUESTRA en la lista: guardarla y no
              // mostrarla la volvería un trámite, y es lo que se le responde a
              // la ARL si pregunta.
              ["salary", "Por qué esa clase", (v) => v?.risk_justification || ""],
              ["cost", "Costo al mes",
                (v) => v?.ok ? fmtMoneda(v.total_minor, v.currency) : "—"],
              ["cost", "Factor", (v) => v?.ok ? v.factor : "—"],
              ["id", "", (v) => <Btn onClick={() => setAbierto(v)}>Abrir</Btn>],
            ]}
            vacio={{ title: "Sin cargos en el catálogo" }} />
        </div>
      </Card>
    </PanelShell>
  );
}
