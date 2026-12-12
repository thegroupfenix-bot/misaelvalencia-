// GOS-60 · Crear una empresa del grupo y asignarle módulos.
//
// EL DEFECTO QUE CIERRA
//
// `createOrganization`, `grantModule`, `modulesOf` y `recentDenials` estaban
// escritas, exportadas y probadas —veintiún usos entre las pruebas— y sin una
// sola ruta. GOS-51 les montó la ruta y las dejó SIN PANTALLA, nombradas como
// mi propia deuda en el trinquete de endpoints inalcanzables.
//
// Hasta ahora, una segunda empresa del grupo solo se podía crear con SQL
// directo sobre la base. Y eso le quitaba el sentido a cuatro commits seguidos:
// GOS-45 arregló la vigencia de los permisos por empresa, GOS-47 le puso dueño a
// la bitácora, GOS-48 cerró la escalada de verbos y GOS-56 acotó las treinta
// consultas de SST. Las cuatro protegen una frontera entre empresas que no se
// podía crear.
//
// POR QUÉ LA PANTALLA DICE QUÉ PASA SI NO SE PUEDE ENTRAR
//
// La puerta es la marca de OPERADOR DE PLATAFORMA, que no es un rol: el
// administrador más alto de una empresa sigue siendo de esa empresa y no puede
// crear otra. Es una distinción que nadie adivina leyendo un 403, así que la
// pantalla la explica en vez de mostrar «acceso denegado».

import React, { useEffect, useState } from "react";
import { Card, Btn, Chip, Field, Empty } from "./ui/Kit.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch, api } from "../api.js";

// Los tipos los lee el servidor sin lista cerrada, así que acá se ofrecen los
// que el esquema nombra. Si falta uno, se escribe: el campo acepta texto.
const TIPOS = ["PROPIA", "CLIENTE", "OPERADOR_PORTUARIO", "PROVEEDOR", "ALIADA"];

export function EmpresasDelGrupo() {
  const [empresas, setEmpresas] = useState([]);
  const [modulos, setModulos] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  const [abriendo, setAbriendo] = useState(false);
  const [abierta, setAbierta] = useState(null);

  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [legalName, setLegalName] = useState("");
  const [taxId, setTaxId] = useState("");
  const [country, setCountry] = useState("CO");
  const [kind, setKind] = useState("CLIENTE");

  const { obrando, correr, Aviso } = useAccion({ onHecho: () => cargar() });

  async function cargar() {
    setCargando(true); setError(null);
    try {
      const [e, m] = await Promise.all([
        apiFetch("/access/organizaciones"),
        api.getAccessModules().catch(() => []),
      ]);
      setEmpresas(e?.organizaciones ?? []);
      setModulos(Array.isArray(m) ? m : (m?.modules ?? []));
    } catch (e) {
      setError(e);
    } finally {
      setCargando(false);
    }
  }
  useEffect(() => { cargar(); }, []);

  // El 403 de esta pantalla NO es un error de configuración ni un permiso que
  // alguien olvidó: es la frontera funcionando. Se explica.
  const sinPermiso = error && /SOLO_OPERADOR_DE_PLATAFORMA/.test(
    String(error.message || error.error || ""));

  if (sinPermiso) {
    return (
      <Card tone="warn">
        <strong>Esta pantalla la abre el operador de plataforma</strong>
        <p style={{ margin: "8px 0 0", fontSize: 13 }}>
          Crear una empresa y asignarle módulos cruza la frontera entre
          organizaciones, y eso no lo habilita un nivel de rol: lo habilita una
          marca en el usuario.
        </p>
        <p style={{ margin: "8px 0 0", fontSize: 13, opacity: .8 }}>
          La distinción es a propósito. El administrador más alto de una empresa
          del grupo sigue siendo <em>de esa empresa</em>, y no tiene por qué ver
          ni crear las demás. Si usted necesita esta pantalla, la marca se
          habilita en su usuario.
        </p>
      </Card>
    );
  }

  return (
    <>
      <Aviso />

      <div style={{ display: "flex", justifyContent: "space-between",
                    alignItems: "baseline", gap: 10, flexWrap: "wrap",
                    marginBottom: 12 }}>
        <p style={{ margin: 0, fontSize: 13, opacity: .75, maxWidth: "62ch" }}>
          Las empresas del grupo. Cada una ve solo sus datos: la bitácora, los
          permisos, los accidentes y los exámenes médicos están acotados por
          empresa, y solo el operador de plataforma cruza esa frontera.
        </p>
        <div style={{ display: "flex", gap: 8 }}>
          <Btn onClick={cargar} disabled={cargando}>
            {cargando ? "Cargando…" : "Recargar"}
          </Btn>
          <Btn variant="primary" disabled={obrando}
               onClick={() => setAbriendo(a => !a)}>
            {abriendo ? "Cerrar" : "Nueva empresa"}
          </Btn>
        </div>
      </div>

      {abriendo && (
        <Card style={{ marginBottom: 12 }}>
          <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>Nueva empresa del grupo</h3>
          <div style={{ display: "grid", gap: 10,
                        gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
            <Field label="Código">
              <input style={inputEstilo} value={code} disabled={obrando}
                     placeholder="SPRC"
                     onChange={e => setCode(e.target.value.toUpperCase())} />
            </Field>
            <Field label="Nombre">
              <input style={inputEstilo} value={name} disabled={obrando}
                     onChange={e => setName(e.target.value)} />
            </Field>
            <Field label="Razón social">
              <input style={inputEstilo} value={legalName} disabled={obrando}
                     onChange={e => setLegalName(e.target.value)} />
            </Field>
            <Field label="NIT o identificación">
              <input style={inputEstilo} value={taxId} disabled={obrando}
                     onChange={e => setTaxId(e.target.value)} />
            </Field>
            <Field label="País (ISO de dos letras)">
              <input style={inputEstilo} value={country} disabled={obrando} maxLength={2}
                     onChange={e => setCountry(e.target.value.toUpperCase())} />
            </Field>
            <Field label="Tipo">
              <select style={inputEstilo} value={kind} disabled={obrando}
                      onChange={e => setKind(e.target.value)}>
                {TIPOS.map(t => (
                  <option key={t} value={t}>{t.replace(/_/g, " ").toLowerCase()}</option>
                ))}
              </select>
            </Field>
          </div>

          {/* Se dice ANTES de guardar, no después del error. */}
          <Card tone="warn" compact style={{ marginTop: 12 }}>
            La empresa queda creada <strong>sin módulos</strong>. Hay que
            asignárselos uno por uno: un paquete por omisión sería decidir qué se
            vende junto y a qué precio, y eso no es una decisión del sistema.
          </Card>

          <div style={{ marginTop: 12 }}>
            <Btn variant="primary"
                 disabled={obrando || !code.trim() || !name.trim()}
                 onClick={() => correr(
                   () => apiFetch("/access/organizaciones", { method: "POST", body: {
                     code: code.trim(), name: name.trim(),
                     legal_name: legalName.trim() || undefined,
                     tax_id: taxId.trim() || undefined,
                     country: country.trim() || undefined,
                     kind,
                   } }),
                   "Empresa creada. Asígnele los módulos que vaya a usar.")
                   .then(() => { setAbriendo(false); setCode(""); setName(""); })}>
              Crear empresa
            </Btn>
            {(!code.trim() || !name.trim()) && (
              <span style={{ marginLeft: 10, fontSize: 12, opacity: .7 }}>
                El código y el nombre son obligatorios.
              </span>
            )}
          </div>
        </Card>
      )}

      {empresas.length === 0 && !cargando
        ? <Empty icon="○" title="Sin empresas registradas"
                 hint="La organización propia se siembra al instalar; las demás se crean acá." />
        : (
          <div style={{ display: "grid", gap: 8 }}>
            {empresas.map(e => (
              <div key={e.id} style={{ border: "1px solid var(--line)", borderRadius: 8,
                                       padding: "10px 12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between",
                              alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ display: "flex", gap: 8, alignItems: "baseline",
                                  flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 13.5 }}>{e.code}</strong>
                      <span style={{ fontSize: 13 }}>{e.name}</span>
                      {/* La organización PROPIA se marca: es la que recibe lo
                          que entra por el sitio público y la que heredó los
                          registros anteriores al alcance. */}
                      {e.kind === "PROPIA"
                        ? <Chip tone="ok">propia</Chip>
                        : <Chip tone="neutral">{String(e.kind || "").toLowerCase()}</Chip>}
                      <Chip tone={e.modulos > 0 ? "info" : "warn"} mono>
                        {e.modulos} módulo{e.modulos === 1 ? "" : "s"}
                      </Chip>
                    </div>
                    <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--muted)" }}>
                      {e.legal_name || "sin razón social"}
                      {e.tax_id ? ` · ${e.tax_id}` : ""}
                      {e.country ? ` · ${e.country}` : ""}
                      {e.base_currency ? ` · ${e.base_currency}` : ""}
                    </div>
                  </div>
                  <Btn onClick={() => setAbierta(abierta === e.id ? null : e.id)}>
                    {abierta === e.id ? "Cerrar" : "Módulos"}
                  </Btn>
                </div>

                {abierta === e.id && (
                  <ModulosDeEmpresa orgId={e.id} catalogo={modulos}
                                    obrando={obrando} correr={correr} />
                )}
              </div>
            ))}
          </div>
        )}
    </>
  );
}

function ModulosDeEmpresa({ orgId, catalogo, obrando, correr }) {
  const [asignados, setAsignados] = useState(null);
  const [modulo, setModulo] = useState("");
  const [cupos, setCupos] = useState("");
  const [nota, setNota] = useState("");

  useEffect(() => {
    apiFetch(`/access/organizaciones/${orgId}/modulos`)
      .then(r => setAsignados(r?.modulos ?? []))
      .catch(() => setAsignados([]));
  }, [orgId]);

  const yaTiene = new Set((asignados ?? []).map(m => m.module_code));
  const disponibles = (catalogo ?? []).filter(m => !yaTiene.has(m.code));

  return (
    <div style={{ marginTop: 12 }}>
      {asignados === null
        ? <p style={{ fontSize: 12.5, opacity: .7 }}>Cargando módulos…</p>
        : asignados.length === 0
        ? <p style={{ fontSize: 12.5, opacity: .75 }}>
            Esta empresa no tiene módulos: sus usuarios no pueden entrar a nada
            todavía.
          </p>
        : (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
            {asignados.map(m => (
              <Chip key={m.module_code} tone={m.status === "ACTIVO" ? "ok" : "neutral"} mono>
                {m.name || m.module_code}
                {m.seats ? ` · ${m.seats} cupos` : ""}
              </Chip>
            ))}
          </div>
        )}

      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
        <Field label="Módulo por asignar">
          <select style={inputEstilo} value={modulo} disabled={obrando}
                  onChange={e => setModulo(e.target.value)}>
            <option value="">
              {disponibles.length ? "Elija un módulo…" : "Ya tiene todos los módulos"}
            </option>
            {disponibles.map(m => (
              <option key={m.code} value={m.code}>{m.name || m.code}</option>
            ))}
          </select>
        </Field>
        <Field label="Cupos">
          <input style={inputEstilo} value={cupos} disabled={obrando} placeholder="sin tope"
                 onChange={e => setCupos(e.target.value)} />
        </Field>
        <Field label="Nota">
          <input style={inputEstilo} value={nota} disabled={obrando}
                 onChange={e => setNota(e.target.value)} />
        </Field>
        <Btn variant="primary" disabled={obrando || !modulo}
             onClick={() => correr(
               () => apiFetch(`/access/organizaciones/${orgId}/modulos`, {
                 method: "POST",
                 body: { module_code: modulo,
                         seats: cupos.trim() ? Number(cupos) : undefined,
                         notes: nota.trim() || undefined },
               }),
               "Módulo asignado.")
               .then(() => {
                 setModulo(""); setCupos(""); setNota("");
                 return apiFetch(`/access/organizaciones/${orgId}/modulos`)
                   .then(r => setAsignados(r?.modulos ?? []));
               })}>
          Asignar
        </Btn>
      </div>

      {/* La vigencia arranca HOY, en el calendario de la operación. Se dice
          porque un módulo que empieza «mañana» no se puede usar hoy, y eso fue
          un defecto real del sistema: el reloj del servidor es UTC y la
          operación está en Bogotá. */}
      <p style={{ margin: "8px 0 0", fontSize: 12, opacity: .7 }}>
        El módulo queda vigente desde hoy, contado en el calendario de la
        operación y no en el del servidor.
      </p>
    </div>
  );
}
