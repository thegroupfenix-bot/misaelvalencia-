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
import { Card, Btn, Chip, Empty, Fallo, Table } from "./ui/Kit.jsx";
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
        <Card tone="warn" compact>
          <strong>Todavía no hay proveedor creado desde esta postulación.</strong>{" "}
          El alta se hace en la pantalla de proveedores, con este código de
          postulación para que quede ligada.
        </Card>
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
              <td>
                <Chip tone="neutral" mono>{a.status}</Chip>
                <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 2 }}>
                  esta columna no se mueve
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
