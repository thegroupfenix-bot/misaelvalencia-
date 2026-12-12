// GOS-180 · Adjuntar soportes. El endpoint que ninguna pantalla podía llamar.
//
// QUÉ CUBRE
//
//   POST /cash-documents/:id/attachments      soportes de un gasto de caja menor
//   POST /purchase-support/:id/attachments    soportes de un documento soporte
//
// Las dos las monta `backend/routes/_adjuntos.js`, el mismo ayudante, y por eso
// esta pantalla es una sola y recibe el prefijo.
//
// POR QUÉ ESTO NO ERA «UNA PANTALLA QUE FALTA»
//
// El pago de un gasto de caja menor se BLOQUEA cuando falta un soporte que la
// regla del gasto exige: el servicio devuelve `SOPORTES_INCOMPLETOS` y nombra
// cuáles faltan. La única ruta para adjuntarlos pide `multipart/form-data`, y
// el ayudante de red del frontend convertía todo con `JSON.stringify`.
//
// O sea: un gasto que exigía soporte **no se podía pagar nunca** desde la
// aplicación. El bloqueo era correcto, la regla era correcta, y no había manera
// de satisfacerla. Esa combinación es peor que un bloqueo mal puesto, porque
// parece que falta un papel y lo que falta es el camino.
//
// Y el trinquete de pantallas no lo veía: su expresión busca `router.post` al
// principio de la línea, y esta ruta se declara INDENTADA dentro de la función
// que la monta. Un endpoint montado por un ayudante compartido era invisible
// para el contador de deuda.
//
// CUATRO COSAS QUE LA PANTALLA DICE Y EL SERVIDOR DECIDE
//
// 1 · EL TIPO SE COMPRUEBA POR CONTENIDO, no por la extensión ni por lo que
//     declara el navegador. Las dos las escribe quien sube. Si los bytes no son
//     un PDF ni una foto, el servidor responde `CONTENIDO_NO_ES_UN_SOPORTE` y la
//     pantalla lo muestra con esas palabras, porque el usuario necesita saber
//     que renombrar el archivo no va a servir.
//
// 2 · EL MISMO ARCHIVO DOS VECES NO SON DOS PRUEBAS. El servidor lo detecta por
//     huella y responde `ok: true` con `duplicado: true`. La pantalla NO lo
//     celebra como una carga nueva: dice que ya estaba, y con qué nombre.
//
// 3 · SIN ALMACENAMIENTO NO SE FINGE. Si el entorno no tiene almacenamiento de
//     archivos configurado, responde 503 y no registra nada: una fila que apunta
//     a un archivo que no se guardó haría creer al documento que tiene su
//     respaldo. La pantalla lo distingue de un error del archivo, porque lo que
//     hay que arreglar es el entorno, no el PDF.
//
// 4 · VEINTE ADJUNTOS ES EL TOPE. «Un soporte con veinte archivos distintos no
//     es un soporte»: el servidor lo dice y la pantalla muestra cuántos van.

import { useRef, useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// GOS-181 · La pantalla se trae sus propios datos.
//
// Antes los recibía del padre, y eso la ataba a que el detalle del documento
// los devolviera. Caja menor y el documento soporte lo hacen; las actas de
// recibo y las remisiones no tienen detalle, así que la pantalla no se podía
// usar ahí. Ahora pregunta por su cuenta y sirve en los cuatro.
//
// El tope también viene del servidor. Lo tenía escrito acá —una copia
// vigilada por una prueba— y la copia sobra cuando el dato ya viaja: una
// pantalla que dice veinte contra un servidor que acepta diez deja al usuario
// con un rechazo que su propia cuenta no explicaba.
const MAXIMO_POR_OMISION = 20;

// Los tamaños se muestran en las unidades en que la gente los piensa. No es
// decoración: «2411724 bytes» no le dice a nadie si el archivo es grande.
function tamano(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export default function Adjuntos({ prefijo, documentId, faltan = [], onCargado }) {
  const datos = useDatos(`/${prefijo}/${documentId}/attachments`);
  const [kind, setKind] = useState("");
  const [archivo, setArchivo] = useState(null);
  const [duplicado, setDuplicado] = useState(null);
  const entrada = useRef(null);
  const { obrando, correr, Aviso } = useAccion();

  const kinds = datos.datos?.attachment_kinds ?? [];
  const adjuntos = datos.datos?.attachments ?? [];
  const maximo = datos.datos?.maximo ?? MAXIMO_POR_OMISION;

  // La clase elegida se resuelve contra la lista REAL del servidor. No se fija
  // en el estado inicial porque cuando el componente se monta la lista todavía
  // no llegó: fijarla ahí la dejaría vacía para siempre.
  const elegida = kinds.includes(kind) ? kind : (kinds[0] ?? "");

  const cuantos = adjuntos.length;
  const lleno = cuantos >= maximo;

  if (datos.error) {
    return <Fallo error={datos.error} que="los soportes"
      onRecargar={datos.recargar} />;
  }

  async function subir() {
    setDuplicado(null);
    await correr(async () => {
      // `FormData` y no un objeto: el archivo no viaja como JSON. El campo se
      // llama `file` porque es el que el servidor lee, y el tipo va como `kind`
      // en el mismo formulario.
      const fd = new FormData();
      fd.append("file", archivo);
      fd.append("kind", elegida);

      const r = await apiFetch(`/${prefijo}/${documentId}/attachments`,
                               { method: "POST", body: fd });

      // Un duplicado responde `ok: true`, así que sin mirar la bandera la
      // pantalla diría «cargado» de algo que no se cargó.
      if (r?.duplicado) setDuplicado(r);

      setArchivo(null);
      if (entrada.current) entrada.current.value = "";
      datos.recargar();
      onCargado?.(r);
      return r;
    }, "Soporte cargado.");
  }

  return (
    <Card>
      <strong>Soportes del documento</strong>

      {faltan.length > 0 && (
        <Card tone="danger" compact style={{ marginTop: 8 }}>
          <strong>Faltan soportes y por eso no se puede pagar.</strong>
          <ul style={{ margin: "6px 0 0 18px", padding: 0, fontSize: 12.5 }}>
            {faltan.map(f => <li key={f}><Chip mono>{f}</Chip></li>)}
          </ul>
        </Card>
      )}

      <p style={{ margin: "8px 0 10px", fontSize: 12.5, color: "var(--muted)" }}>
        Se admiten PDF y fotos. El tipo se comprueba por el{" "}
        <strong>contenido</strong> del archivo, no por su nombre ni por su
        extensión: renombrar un archivo no lo convierte en un soporte.
      </p>

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <Field label="Qué soporte es">
          <select style={inputEstilo} value={elegida} disabled={obrando || lleno}
            onChange={e => setKind(e.target.value)}>
            {kinds.map(k => (
              <option key={k} value={k}>{k.replace(/_/g, " ")}</option>
            ))}
          </select>
        </Field>
        <Field label="Archivo" hint={`${cuantos} de ${maximo} adjuntos`}>
          <input ref={entrada} type="file" style={inputEstilo}
            accept="application/pdf,image/*" disabled={obrando || lleno}
            onChange={e => { setArchivo(e.target.files?.[0] ?? null);
                             setDuplicado(null); }} />
        </Field>
      </div>

      <div style={{ marginTop: 10 }}>
        <Btn variant="primary" onClick={subir}
          disabled={obrando || !archivo || lleno || !elegida}>
          {obrando ? "Subiendo…" : "Adjuntar"}
        </Btn>
      </div>

      {lleno && (
        <Card tone="warn" compact style={{ marginTop: 10 }}>
          Este documento ya tiene {maximo} adjuntos, que es el máximo. Un soporte
          con veinte archivos distintos no es un soporte: revise si está
          subiendo lo mismo varias veces.
        </Card>
      )}

      <Aviso />

      {duplicado && (
        <Card tone="warn" compact style={{ marginTop: 10 }}>
          <strong>Este archivo ya estaba adjunto.</strong> {duplicado.detail}
        </Card>
      )}

      <div style={{ marginTop: 12 }}>
        {cuantos === 0 ? (
          <Empty title="Sin soportes todavía"
            hint="Un gasto cuya regla exige soporte no se puede pagar sin él." />
        ) : (
          <Table head={["Qué es", "Archivo", "Tipo real", "Tamaño", "Huella"]}>
            {adjuntos.map(a => (
              <tr key={a.id}>
                <td><Chip mono>{a.kind}</Chip></td>
                <td>{a.file_name}</td>
                <td>{a.mime_type}</td>
                <td>{tamano(a.size_bytes)}</td>
                <td style={{ fontFamily: "ui-monospace, Menlo, monospace",
                             fontSize: 11 }}>
                  {String(a.sha256 || "").slice(0, 16)}…
                </td>
              </tr>
            ))}
          </Table>
        )}
      </div>

      {cuantos > 0 && (
        <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
          La huella es del <strong>archivo</strong>, no del documento: sirve para
          demostrar que el soporte que está hoy es el que se cargó entonces. Un
          adjunto que se puede reemplazar sin que se note no sirve como soporte.
        </p>
      )}
    </Card>
  );
}
