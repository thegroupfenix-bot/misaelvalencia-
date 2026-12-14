// GOS-188 · Revisar las postulaciones de proveedor que llegan del sitio web.
//
// QUÉ CUBRE
//
//   GET /suppliers/applications       la lista, que existía y nadie llamaba
//   GET /suppliers/applications/:id   el contenido, que no existía
//
// POR QUÉ ESTO NO ERA «UNA PANTALLA QUE FALTA»
//
// La postulación entra por el puente del sitio web, se guarda cifrada, y el
// propio sistema **crea una tarea** que dice «SUPPLIER REVIEW REQUIRED». O sea
// que GOS le pedía a alguien que revisara una postulación y no había dónde
// revisarla.
//
// Y aunque la hubiera: la lista devuelve el resumen —empresa, país, estado— y
// NO el contenido, así que ni con la lista a la vista se veía el NIT, el
// teléfono o la dirección que el proveedor escribió. Había que volver a
// pedírselos, teniendo el dato guardado.
//
// EL ESTADO SE DERIVA, Y ESO ES LO QUE MÁS IMPORTA DE ESTA PANTALLA
//
// `status` nace en PENDING_REVIEW y **nada lo mueve nunca**: una postulación
// sigue «pendiente» incluso después de que el proveedor quedó creado. No le
// agregué un camino para moverlo —qué estados son legítimos es decisión del
// dueño, la pregunta 18— y en cambio la pantalla muestra si YA EXISTE un
// proveedor creado desde esta postulación, que es el dato de verdad.
//
// Dos sitios que dicen lo mismo se desincronizan. Entre una columna de estado
// que nadie mueve y la existencia real del proveedor, el que no miente es el
// segundo — así que la pantalla pinta el derivado en grande y el `status`
// crudo en pequeño, para que la diferencia se vea en vez de esconderse.
//
// LO QUE NO HACE, A PROPÓSITO
//
// No crea el proveedor desde acá. `POST /suppliers` ya acepta `application_id`
// y el alta tiene su propia pantalla con sus reglas —tipo, activación, régimen—;
// duplicar ese formulario acá sería la segunda copia de un alta. Lo que esta
// pantalla da es lo que faltaba: ver qué escribió el proveedor, con el código
// de postulación a la mano para pegarlo en el alta.

import { useState } from "react";
import { Card, Btn, Chip, Empty, Fallo, Field, Table } from "./ui/Kit.jsx";
import { inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";
import { useDatos, fmtFecha } from "./ui/Panel.jsx";

// Los campos del contenido que vale la pena mostrar primero, con el nombre en
// castellano. El resto se muestra igual, abajo: una postulación puede traer
// campos que yo no conozco y esconderlos sería decidir por el revisor.
const PRIMEROS = [
  ["empresa", "Empresa"],
  ["nit", "NIT / identificación fiscal"],
  ["email", "Correo"],
  ["telefono", "Teléfono"],
  ["direccion", "Dirección"],
  ["ciudad", "Ciudad"],
  ["pais", "País"],
  ["representante", "Representante legal"],
];

// GOS-332 · EL ALTA, ACÁ MISMO.
//
// Antes esta tarjeta decía «el alta se hace en la pantalla de proveedores, con
// este código de postulación para que quede ligada» — o sea, mandaba a hacer a
// mano, en otro sitio, un paso cuyo camino el servidor ya tenía servido:
// `POST /suppliers` acepta `application_id`.
//
// El dueño lo pidió así: «deseo que los paneles sus botones estén activos […]
// podamos cargar información». Éste era el panel del botón que no hacía nada.
//
// TRES COSAS QUE HACE, Y POR QUÉ
//
// 1 · LA RAZÓN SOCIAL VIENE PRELLENADA con la empresa de la postulación. Es lo
//     único que el servicio exige, y está en pantalla: hacerlo teclear de nuevo
//     es donde se cambia una letra sin querer y nace un proveedor que no se
//     puede cruzar con su postulación.
//
// 2 · MANDA `application_id`. Sin eso el proveedor queda suelto y la postulación
//     sigue diciendo que nadie la procesó — que es el defecto de origen.
//
// 3 · EL CÓDIGO LO PONE QUIEN DA DE ALTA, no se inventa acá. Un consecutivo
//     armado en la pantalla choca con el que el servidor lleve, y el choque sale
//     como un error que parece del sistema.
function AltaDesdePostulacion({ id, empresa, onCreado }) {
  const [abierto, setAbierto] = useState(false);
  const [f, setF] = useState({ supplier_code: "", legal_name: "" });
  const [error, setError] = useState(null);
  const [obrando, setObrando] = useState(false);

  // La empresa de la postulación llega cuando el detalle carga, así que el
  // prellenado se hace al abrir el formulario y no en el estado inicial.
  function abrir() {
    setF({ supplier_code: "", legal_name: empresa || "" });
    setError(null);
    setAbierto(true);
  }

  async function crear() {
    setObrando(true); setError(null);
    try {
      const r = await apiFetch("/suppliers", { method: "POST", body: {
        supplier_code: f.supplier_code.trim() || undefined,
        legal_name: f.legal_name.trim(),
        application_id: id } });
      if (r?.ok === false) { setError(r.detail || r.error); return; }
      setAbierto(false);
      onCreado?.();
    } catch (e) { setError(e.message); }
    finally { setObrando(false); }
  }

  if (!abierto) {
    return (
      <Card tone="warn" compact>
        <strong>Todavía no hay proveedor creado desde esta postulación.</strong>
        <p style={{ margin: "4px 0 8px", fontSize: 12.5, lineHeight: 1.55 }}>
          Al crearlo desde acá queda <strong>ligado a la postulación</strong>, y la
          lista deja de mostrarla como pendiente.
        </p>
        <Btn variant="primary" onClick={abrir}>Crear el proveedor</Btn>
      </Card>
    );
  }

  return (
    <Card tone="warn" compact>
      <strong>Crear el proveedor desde esta postulación</strong>
      <div style={{ marginTop: 10, display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <Field label="Razón social *" hint="Viene de la postulación; corríjala si hace falta.">
          <input style={inputEstilo} value={f.legal_name} disabled={obrando}
                 onChange={e => setF(v => ({ ...v, legal_name: e.target.value }))} />
        </Field>
        <Field label="Código" hint="Si lo deja vacío, el servidor asigna el consecutivo.">
          <input style={inputEstilo} value={f.supplier_code} disabled={obrando}
                 onChange={e => setF(v => ({ ...v, supplier_code: e.target.value }))} />
        </Field>
      </div>

      {error && <Card tone="danger" compact style={{ marginTop: 10 }}>{error}</Card>}

      <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
        <Btn variant="primary" disabled={obrando || !f.legal_name.trim()}
             onClick={crear}>Crear</Btn>
        <Btn variant="ghost" disabled={obrando}
             onClick={() => setAbierto(false)}>Cancelar</Btn>
      </div>
    </Card>
  );
}

function Contenido({ id }) {
  const d = useDatos(`/suppliers/applications/${id}`);

  if (d.error) {
    return <Fallo error={d.error} que="el contenido de la postulación"
      onRecargar={d.recargar} />;
  }
  if (d.cargando) {
    return <Card compact><span style={{ opacity: .6 }}>Cargando…</span></Card>;
  }

  const c = d.datos?.contenido ?? null;
  const prov = d.datos?.proveedor ?? null;

  // Las claves que no están en PRIMEROS, para no esconder lo que no conozco.
  const resto = c
    ? Object.entries(c).filter(([k]) => !PRIMEROS.some(([p]) => p === k))
    : [];

  return (
    <div style={{ display: "grid", gap: 10 }}>
      {d.datos?.ilegible && (
        <Card tone="danger" compact>
          <strong>{d.datos.ilegible}</strong>
        </Card>
      )}

      {prov ? (
        <Card tone="ok" compact>
          <strong>Ya hay un proveedor creado desde esta postulación:</strong>{" "}
          <Chip mono>{prov.supplier_code}</Chip> {prov.legal_name}{" "}
          <Chip tone={prov.activation === "ACTIVO" ? "ok" : "warn"}>
            {prov.activation}
          </Chip>
        </Card>
      ) : (
        <AltaDesdePostulacion id={id}
          empresa={d.datos?.postulacion?.company || c?.empresa || c?.company || ""}
          onCreado={() => d.recargar()} />
      )}

      {c ? (
        <Table head={["Campo", "Lo que escribió el proveedor"]}>
          {PRIMEROS.filter(([k]) => c[k] != null && c[k] !== "").map(([k, t]) => (
            <tr key={k}>
              <td>{t}</td>
              <td><strong>{String(c[k])}</strong></td>
            </tr>
          ))}
          {resto.map(([k, v]) => (
            <tr key={k}>
              <td><Chip mono>{k}</Chip></td>
              <td>{typeof v === "object" ? JSON.stringify(v) : String(v)}</td>
            </tr>
          ))}
        </Table>
      ) : !d.datos?.ilegible && (
        <Empty title="La postulación no trae contenido" />
      )}
    </div>
  );
}

export default function PostulacionesDeProveedor() {
  const lista = useDatos("/suppliers/applications");
  const [abierta, setAbierta] = useState(null);

  if (lista.error) {
    return <Fallo error={lista.error} que="las postulaciones de proveedor"
      onRecargar={lista.recargar} />;
  }

  // La ruta devuelve el arreglo directo.
  const filas = Array.isArray(lista.datos) ? lista.datos : [];

  return (
    <Card>
      <strong>Postulaciones de proveedor</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13, color: "var(--muted)" }}>
        Llegan del formulario del sitio web. El sistema crea una tarea que pide
        revisarlas: esto es donde se revisan.
      </p>

      {filas.length === 0 && !lista.cargando ? (
        <Empty title="Sin postulaciones"
          hint="Ningún proveedor se ha postulado desde el sitio." />
      ) : (
        <Table head={["Código", "Empresa", "Tipo", "País", "Recibida",
                      "Reenvíos", "Estado", ""]}>
          {filas.map(a => (
            <tr key={a.id}>
              <td><Chip mono>{a.glv_code}</Chip></td>
              <td>{a.company}</td>
              <td>{a.kind}</td>
              <td>{a.country ?? "—"}</td>
              <td>{fmtFecha(a.received_at)}</td>
              <td>
                {/* Los reenvíos son el mismo formulario mandado varias veces.
                    No es un error —el puente los cuenta en vez de duplicar la
                    fila— pero varios reenvíos suelen querer decir que el
                    proveedor no recibió respuesta. */}
                {a.receipts > 1
                  ? <Chip tone="warn">{a.receipts} veces</Chip>
                  : a.receipts}
              </td>
              {/* GOS-332 · LA COLUMNA QUE SÍ SE MUEVE.
                  
                  Acá se mostraba `status`, que nace en PENDING_REVIEW y nada lo
                  cambia nunca — tanto, que esta misma celda lo confesaba con un
                  «esta columna no se mueve» debajo. Un panel que avisa de que su
                  propio dato no sirve es un panel que no sirve.
                  
                  Ahora muestra `ya_procesada`, que el servidor deriva de si
                  existe un proveedor ligado a la postulación: el dato que no
                  miente. El estado original se conserva al lado y en pequeño,
                  porque sigue siendo lo que la postulación trae, pero deja de
                  ser lo que se lee de un vistazo. */}
              <td>
                <Chip tone={a.ya_procesada ? "ok" : "warn"}>
                  {a.ya_procesada ? "proveedor creado" : "pendiente de alta"}
                </Chip>
                <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 2 }}>
                  {a.status}
                </div>
              </td>
              <td>
                <Btn variant={abierta === a.id ? "default" : "primary"}
                  onClick={() => setAbierta(abierta === a.id ? null : a.id)}>
                  {abierta === a.id ? "Cerrar" : "Ver"}
                </Btn>
              </td>
            </tr>
          ))}
        </Table>
      )}

      {abierta && (
        <div style={{ marginTop: 12 }}>
          <Contenido id={abierta} />
        </div>
      )}
    </Card>
  );
}
