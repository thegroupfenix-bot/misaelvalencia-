// GOS-184 · Qué imagen representa a cada producto.
//
// QUÉ CUBRE
//
//   POST /media/product-profiles/:productCode   la que no tenía camino
//   GET  /media/product-profiles/:productCode   el perfil actual
//   GET  /media/products-report                 qué productos tienen perfil
//   GET  /media/?product=…                      los activos candidatos
//
// POR QUÉ IMPORTA Y NO ES DECORACIÓN
//
// El perfil es el camino PREFERIDO para resolver la imagen de un producto: sin
// él, el sistema cae a una resolución por palabras clave, que es la que puede
// poner la foto de un animal en la ficha de otro. Curar el perfil es lo que
// apaga esa adivinanza para ese producto.
//
// LO QUE ESTA PANTALLA ARREGLÓ DE PASO, Y ERA EL DEFECTO DE VERDAD
//
// El servidor comprobaba la imagen PRINCIPAL por dos lados —que el activo exista
// y esté activo, y que no sea la foto de un producto hermano— y a la galería y a
// la imagen de marca no les comprobaba nada. La galería de ganado admitía una
// foto de ovejas, y admitía el número de un activo borrado, que en pantalla es
// una imagen rota.
//
// Ahora las tres pasan por la misma comprobación, y el rechazo nombra CUÁL
// imagen y en qué papel: con cinco secundarias, «una imagen está mal» obliga a
// adivinar.
//
// TRES COSAS QUE LA PANTALLA HACE Y CONVIENE QUE SE SEPAN
//
// 1 · Los productos salen del MAESTRO, en un desplegable y no en un campo
//     libre: un código inventado da 404, y un formulario que lo permite enseña
//     que los botones mienten.
// 2 · Las secundarias se guardan como JSON en una columna de texto, así que la
//     pantalla las desarma al leer. Está escrito acá porque es la clase de
//     detalle que, olvidado, pinta `[object Object]` en la tabla.
// 3 · El aviso de la galería repetida viene del servidor y se muestra tal cual.
//     Repetir una imagen no rompe nada —por eso no se rechaza— pero en pantalla
//     se ve como un carrusel que se repite y nadie sabe por qué.

import { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo, Table } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// Las secundarias viajan como JSON en una columna de texto. Si el texto está
// roto NO se revienta la pantalla: se devuelve vacío, porque una ficha de
// producto que no abre por una coma mal puesta es peor que una galería vacía.
function secundariasDe(perfil) {
  try {
    const v = JSON.parse(perfil?.secondary_asset_ids ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function Curar({ producto, onHecho }) {
  const perfil = useDatos(`/media/product-profiles/${producto.product_code}`);
  const activos = useDatos(`/media/?product=${producto.product_code}&limit=100`);
  const { obrando, correr, Aviso } = useAccion({ onHecho });

  const [principal, setPrincipal] = useState("");
  const [galeria, setGaleria] = useState([]);
  const [marca, setMarca] = useState("");
  const [problemas, setProblemas] = useState([]);

  const candidatos = activos.datos?.assets ?? [];
  const actual = perfil.datos || null;

  // Lo guardado se usa como punto de partida solo si la persona no ha elegido
  // nada todavía. No se vuelca al estado en un efecto: un efecto que escribe el
  // formulario con lo que llega del servidor borra lo que la persona acabó de
  // elegir si la consulta responde tarde.
  const principalElegida = principal || String(actual?.main_asset_id ?? "");
  const marcaElegida = marca || String(actual?.branding_asset_id ?? "");
  const galeriaElegida = galeria.length ? galeria : secundariasDe(actual).map(String);

  function alternar(id) {
    const s = String(id);
    setGaleria(g => {
      const base = g.length ? g : secundariasDe(actual).map(String);
      return base.includes(s) ? base.filter(x => x !== s) : [...base, s];
    });
  }

  async function guardar() {
    setProblemas([]);
    await correr(async () => {
      try {
        const r = await apiFetch(
          `/media/product-profiles/${producto.product_code}`,
          { method: "POST", body: {
              mainAssetId: principalElegida ? Number(principalElegida) : null,
              secondaryAssetIds: galeriaElegida.map(Number),
              brandingAssetId: marcaElegida ? Number(marcaElegida) : null,
            } });
        perfil.recargar();
        return r;
      } catch (e) {
        // El rechazo trae la lista completa de incumplimientos, con el papel de
        // cada imagen. Se guarda para pintarla: el mensaje de una línea no
        // alcanza para arreglar una galería de cinco.
        if (Array.isArray(e.body?.problemas)) setProblemas(e.body.problemas);
        throw e;
      }
    }, "Perfil guardado.");
  }

  if (perfil.error) {
    return <Fallo error={perfil.error} que="el perfil" onRecargar={perfil.recargar} />;
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      {candidatos.length === 0 && !activos.cargando && (
        <Card tone="warn" compact>
          No hay activos de media relacionados con{" "}
          <Chip mono>{producto.product_code}</Chip>. Sin imágenes cargadas no hay
          perfil que curar, y el sistema va a seguir resolviendo la imagen de
          este producto por palabras clave.
        </Card>
      )}

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        <Field label="Imagen principal"
          hint="La que representa al producto. El servidor rechaza la de un producto hermano.">
          <select style={inputEstilo} value={principalElegida} disabled={obrando}
            onChange={e => setPrincipal(e.target.value)}>
            <option value="">— ninguna —</option>
            {candidatos.map(a => (
              <option key={a.id} value={a.id}>
                #{a.id} · {a.original_name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Imagen de marca (opcional)">
          <select style={inputEstilo} value={marcaElegida} disabled={obrando}
            onChange={e => setMarca(e.target.value)}>
            <option value="">— ninguna —</option>
            {candidatos.map(a => (
              <option key={a.id} value={a.id}>
                #{a.id} · {a.original_name}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div>
        <strong style={{ fontSize: 13 }}>Galería</strong>
        <p style={{ margin: "4px 0 8px", fontSize: 11.5, color: "var(--muted)" }}>
          Las secundarias pasan por la misma comprobación que la principal: una
          foto de otro producto en la galería es el mismo error.
        </p>
        {candidatos.length === 0 ? (
          <Empty title="Sin candidatos" />
        ) : (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {candidatos.map(a => {
              const puesta = galeriaElegida.includes(String(a.id));
              return (
                <Btn key={a.id} variant={puesta ? "primary" : "default"}
                  disabled={obrando} onClick={() => alternar(a.id)}>
                  #{a.id} {puesta ? "✓" : ""}
                </Btn>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <Btn variant="primary" onClick={guardar} disabled={obrando}>
          {obrando ? "Guardando…" : "Guardar perfil"}
        </Btn>
      </div>
      <Aviso />

      {problemas.length > 0 && (
        <Card tone="danger" compact>
          <strong>El perfil no se guardó. Esto es lo que hay que corregir:</strong>
          <ul style={{ margin: "6px 0 0 18px", padding: 0, fontSize: 12.5 }}>
            {problemas.map((p, i) => (
              <li key={i}>
                <strong>{p.papel}</strong> (activo #{p.asset_id}):{" "}
                {p.error === "ACTIVO_INEXISTENTE"
                  ? "no existe, está archivado o no está activo."
                  : "es la imagen de otro producto."}
                <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{p.detail}</div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {actual && (
        <p style={{ margin: 0, fontSize: 11.5, color: "var(--muted)" }}>
          Último cambio: {actual.updated_at} por {actual.updated_by}
        </p>
      )}
    </div>
  );
}

export default function PerfilDeImagenes() {
  const rep = useDatos("/media/products-report");
  const [abierto, setAbierto] = useState(null);

  if (rep.error) {
    return <Fallo error={rep.error} que="el informe de productos"
      onRecargar={rep.recargar} />;
  }

  // `/products-report` devuelve el informe administrativo; la lista de
  // productos con su estado es lo que esta pantalla necesita.
  const filas = rep.datos?.report ?? [];

  return (
    <Card>
      <strong>Qué imagen representa a cada producto</strong>
      <p style={{ margin: "6px 0 10px", fontSize: 13, color: "var(--muted)" }}>
        Un producto <strong>sin perfil</strong> resuelve su imagen por palabras
        clave, y es ahí donde puede salir la foto de otro producto. Curar el
        perfil apaga esa adivinanza.
      </p>

      {filas.length === 0 && !rep.cargando ? (
        <Empty title="Sin productos en el maestro" />
      ) : (
        <Table head={["Producto", "Categoría", "Estado de la imagen", ""]}>
          {filas.map(f => (
            <tr key={f.product}>
              <td><Chip mono>{f.product}</Chip></td>
              <td>{f.category ?? "—"}</td>
              <td>
                {/* `mediaStatus` y `fallbackUsed` son del informe, en esa
                    grafía. Escribí `media_status` y `profile_count` de memoria
                    y la columna habría salido en blanco: el informe los nombra
                    en camello porque nació en inglés. */}
                {/* Los cuatro valores reales: FULLY_CONFIGURED, PARTIAL,
                    FALLBACK_ONLY y NO_MEDIA. Escribí «PROFILE_OK», que no
                    existe, y TODO habría salido en amarillo —incluido lo que
                    está bien—. Un valor inventado no deja una columna vacía:
                    deja una columna que miente en el color. */}
                <Chip tone={f.mediaStatus === "FULLY_CONFIGURED" ? "ok"
                          : f.mediaStatus === "PARTIAL" ? "info" : "warn"}>
                  {f.mediaStatus}
                </Chip>
                {f.fallbackUsed && (
                  <div style={{ fontSize: 11, color: "var(--muted)" }}>
                    resuelve por palabras clave
                  </div>
                )}
              </td>
              <td>
                <Btn variant={abierto === f.product ? "default" : "primary"}
                  onClick={() => setAbierto(
                    abierto === f.product ? null : f.product)}>
                  {abierto === f.product ? "Cerrar" : "Curar"}
                </Btn>
              </td>
            </tr>
          ))}
        </Table>
      )}

      {abierto && (
        <div style={{ marginTop: 12 }}>
          <Curar producto={{ product_code: abierto }}
            onHecho={() => rep.recargar()} />
        </div>
      )}
    </Card>
  );
}
