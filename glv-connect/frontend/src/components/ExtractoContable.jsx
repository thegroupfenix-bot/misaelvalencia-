// GOS-323 · El extracto contable, para bajarlo y trabajarlo en Excel.
//
// POR QUÉ ESTA PANTALLA EXISTE
//
// El dueño contestó, en su P3: «no tenemos programa contable, trabajamos en
// excel, por eso deseo programa propio para todo el grupo».
//
// El módulo del extracto se construyó justo para eso, y su encabezado lo dice:
// el mapeo a los campos de un programa contable no está hecho a propósito
// —construirlo contra una especificación que no se tiene es adivinar—, pero
// «lo que sí sale de lo que GOS tiene no depende de su respuesta, no se pierde
// cuando llegue, y su contador lo puede usar hoy».
//
// Lo podía usar hoy, y NO HABÍA DÓNDE BAJARLO. La ruta JSON incluso dice en su
// comentario «y en JSON, para la pantalla»: una pantalla que nunca se construyó.
//
// Mientras las preguntas abiertas del libro contable esperan, esto entrega los
// datos en el formato con el que de verdad trabajan.
//
// TRES COSAS QUE ESTA PANTALLA RESPETA
//
// 1 · EL AVISO DE TRUNCADO. Un extracto grande se corta y el archivo lo dice;
//     acá también. Un extracto truncado que parece completo es peor que no
//     tenerlo: se contabiliza un periodo al que le faltan renglones.
//
// 2 · EL AVISO DEL SERVICIO VA TAL COMO VIENE. El servicio no convierte monedas,
//     a propósito, y su aviso lo explica. Reescribirlo acá haría dos versiones
//     de la misma advertencia, y una se quedaría vieja.
//
// 3 · EL PERIODO QUE SE BAJA ES EL QUE SE MUESTRA. La descarga queda en la
//     bitácora con su periodo; si la pantalla mostrara uno y bajara otro, la
//     bitácora diría una cosa y el archivo traería otra.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { inputEstilo } from "./ui/Acciones.jsx";
import { descargarArchivo } from "../api.js";

// El mes corrido, que es el periodo que se pide casi siempre. No se prellena
// «todo»: un extracto sin periodo trae el histórico completo y se trunca.
function primeroDelMes() {
  const h = new Date();
  return `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, "0")}-01`;
}
function hoyISO() {
  const h = new Date();
  return `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, "0")}-${String(h.getDate()).padStart(2, "0")}`;
}

export default function ExtractoContable() {
  const [desde, setDesde] = useState(primeroDelMes());
  const [hasta, setHasta] = useState(hoyISO());
  const [cual, setCual] = useState("ventas");
  const [bajando, setBajando] = useState(false);
  const [errorBajada, setErrorBajada] = useState(null);

  // El periodo viaja en UNA sola variable, usada por la consulta Y por la
  // descarga. Dos cadenas armadas por separado se desincronizan, y entonces la
  // tabla muestra un periodo y el archivo trae otro.
  const periodo = `desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`;
  const datos = useDatos(`/extracto-contable/${cual}?${periodo}`);

  async function bajar(quéCual) {
    setBajando(true); setErrorBajada(null);
    try {
      await descargarArchivo(`/extracto-contable/${quéCual}.csv?${periodo}`,
                             `${quéCual}-${desde}-a-${hasta}.csv`);
    } catch (e) { setErrorBajada(e.message); }
    finally { setBajando(false); }
  }

  const d = datos.datos;
  const filas = d?.filas ?? [];
  const columnas = d?.columnas ?? [];

  return (
    <Card>
      <strong>Extracto contable</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Los movimientos del periodo, en archivo, para trabajarlos en Excel o
        pasárselos al contador. <strong>No es un libro contable</strong>: son los
        datos que GOS tiene, sin mapear a los campos de ningún programa.
      </p>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <Field label="Qué">
          <select style={inputEstilo} value={cual} disabled={bajando}
                  onChange={e => setCual(e.target.value)}>
            <option value="ventas">Ventas</option>
            <option value="compras">Compras</option>
          </select>
        </Field>
        <Field label="Desde">
          <input type="date" style={inputEstilo} value={desde} disabled={bajando}
                 onChange={e => setDesde(e.target.value)} />
        </Field>
        <Field label="Hasta">
          <input type="date" style={inputEstilo} value={hasta} disabled={bajando}
                 onChange={e => setHasta(e.target.value)} />
        </Field>
        {/* Las dos descargas llevan EL MISMO periodo que la tabla, por la
            variable compartida de arriba. */}
        <Btn variant="primary" disabled={bajando}
             onClick={() => bajar("ventas")}>Bajar ventas (CSV)</Btn>
        <Btn disabled={bajando}
             onClick={() => bajar("compras")}>Bajar compras (CSV)</Btn>
      </div>

      {errorBajada && (
        <Card tone="danger" compact style={{ marginTop: 10 }}>{errorBajada}</Card>
      )}

      {datos.error ? (
        <div style={{ marginTop: 12 }}>
          <Fallo error={datos.error} que="el extracto" onRecargar={datos.recargar} />
        </div>
      ) : (
        <div style={{ marginTop: 12 }}>
          {/* EL AVISO DE TRUNCADO, antes de la tabla: quien mire los renglones
              tiene que saber que no están todos ANTES de contarlos. */}
          {d?.truncado && (
            <Card tone="warn" compact style={{ marginBottom: 10 }}>
              <strong style={{ fontSize: 13 }}>Este extracto quedó cortado</strong>
              <p style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
                Se muestran {filas.length} renglones y el periodo tiene más.
                Pida un rango más corto: un extracto truncado que parece completo
                deja un periodo contabilizado al que le faltan movimientos.
              </p>
            </Card>
          )}

          {/* El aviso del servicio, COMPLETO y sin reescribir: es el que explica
              que las monedas no se convierten. */}
          {d?.aviso && (
            <Card compact style={{ marginBottom: 10 }}>
              <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.55 }}>{d.aviso}</p>
            </Card>
          )}

          {d?.periodo && (
            <div style={{ marginBottom: 8 }}>
              <Chip tone="neutral" mono>{d.periodo}</Chip>{" "}
              <Chip tone="neutral">{filas.length} renglón(es)</Chip>
            </div>
          )}

          {filas.length === 0 ? (
            <Empty title="Sin movimientos en ese periodo"
                   hint="Cambie el rango de fechas, o revise si lo que busca está
                         en el otro extracto." />
          ) : (
            <Table head={columnas}>
              {filas.slice(0, 200).map((f, i) => (
                <tr key={i}>
                  {columnas.map((c, j) => (
                    <td key={j} style={{ padding: "7px 12px", fontSize: 12 }}>
                      {/* Las filas llegan como arreglo o como objeto según la
                          consulta; se leen de las dos formas sin inventar
                          nombres de columna, que es lo que más veces me ha
                          fallado en esta sesión. */}
                      {Array.isArray(f) ? f[j] : f[c]}
                    </td>
                  ))}
                </tr>
              ))}
            </Table>
          )}

          {filas.length > 200 && (
            <p style={{ marginTop: 8, fontSize: 12, color: "var(--muted)" }}>
              Se muestran los primeros 200 de {filas.length}. El archivo los trae
              todos.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
