// GOS-510 · Bodegas: la moneda que valora el inventario y las ubicaciones.
//
// POR QUÉ EXISTE ESTE ARCHIVO, Y POR QUÉ NO ES UNA PANTALLA APARTE
//
// Crear una bodega YA SE PODÍA: «Compras e Inventario → Catálogo» tenía su
// formulario. Este panel LO REEMPLAZA en ese mismo sitio —no se agrega al
// lado— porque dos formularios para crear bodegas es justo la redundancia que
// el dueño prohibió. Lo que se gana es lo que al de antes le faltaba:
//
//   1. LA MONEDA AL CREAR. `POST /procurement/warehouses` acepta `currency` y
//      la valida contra el motor de dinero; el formulario no la ofrecía. O sea
//      que TODA bodega creada desde la aplicación nacía con moneda NULA, y la
//      moneda de la bodega es la que valora su inventario: 30.000 toneladas
//      recibidas en una bodega sin moneda quedan valoradas en nada.
//
//   2. DECLARARLA DESPUÉS. `PATCH /warehouses/:id/currency` existe justo para
//      eso y no tenía pantalla ninguna: una bodega nacida sin moneda no podía
//      recibirla nunca desde la aplicación.
//
//   3. LAS UBICACIONES. `GET/POST /warehouses/:id/locations` estaban
//      construidas, probadas y sin una sola pantalla que las llamara.
//
// LA MONEDA NO LA ELIJO YO
//
// `routes/procurement.js` valida la moneda contra el motor de dinero y su
// comentario dice por qué: «una segunda lista de monedas es cómo se separa de
// la que calcula». Así que esta pantalla NO lleva su lista: la pide a
// `/finance/currencies`, que sirve la del motor. Si mañana entra una moneda,
// aparece acá sin tocar este archivo.
//
// POR QUÉ LA MONEDA SE PUEDE DECLARAR DESPUÉS
//
// Porque el servidor tiene `PATCH /warehouses/:id/currency` justamente para
// las bodegas que nacieron antes de que la columna existiera, y su comentario
// advierte que declararla NO reescribe los movimientos ya registrados. La
// pantalla lo dice en ese mismo punto, donde la decisión se toma, y no en una
// ayuda aparte: quien declara la moneda tiene que saber que los movimientos
// viejos se quedan sin ella.
//
// POR QUÉ LAS UBICACIONES VAN ADENTRO DE LA BODEGA
//
// Una ubicación no existe sin su bodega —el servidor la inserta con un SELECT
// acotado contra ella— y una pantalla aparte obligaría a elegir la bodega dos
// veces. Se despliegan al abrir la ficha.

import React, { useState } from "react";
import { Card, Btn, Chip, Field, Empty, Fallo } from "./ui/Kit.jsx";
import { useDatos } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

// Rejilla responsiva: las columnas se reparten solas y se apilan cuando no
// caben. `min(100%, X)` evita que una columna mínima mayor que el contenedor
// (320 px) empuje los controles fuera del viewport. Reemplaza a las rejillas
// fijas de 2 y 3 columnas, que a 320 px desbordaban.
const rejilla = (min) => ({
  display: "grid",
  gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${min}px), 1fr))`,
  gap: 10, alignItems: "end", minWidth: 0,
});
// Los controles ocupan su celda, nunca más: sin esto un <select> con una
// opción larga fija el ancho mínimo de la columna.
const campo = { ...inputEstilo, width: "100%", minWidth: 0, boxSizing: "border-box" };

// ─── Ubicaciones de UNA bodega ──────────────────────────────────────────────
//
// Componente aparte para que su carga no bloquee la lista: abrir una ficha no
// debe dejar la pantalla entera esperando.
function Ubicaciones({ bodegaId, puedeGestionar = true, onHecho }) {
  const ubic = useDatos(`/procurement/warehouses/${bodegaId}/locations`);
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { ubic.recargar(); onHecho?.(); },
  });
  const lista = ubic.datos?.locations || [];

  return (
    <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
      <Fallo error={ubic.error} que="las ubicaciones"
             onRecargar={() => ubic.recargar()} />
      <Aviso />

      <div>
        <strong style={{ fontSize: 13 }}>Ubicaciones dentro de la bodega</strong>
        <p style={{ margin: "4px 0 0", fontSize: 12, opacity: .7 }}>
          Patios, silos, bahías o estanterías. Sirven para decir{" "}
          <em>dónde exactamente</em> quedó la mercancía dentro de la bodega.
        </p>
      </div>

      {/* El mismo defecto que el de la lista de abajo: en una RECARGA no se
          sustituye lo que hay, porque el campo del código de la ubicación está
          justo debajo y se vaciaría a media escritura. */}
      {ubic.cargando && lista.length === 0 ? (
        <p style={{ fontSize: 13, opacity: .7 }}>Cargando ubicaciones…</p>
      ) : lista.length === 0 ? (
        <Empty icon="▱" title="Esta bodega todavía no tiene ubicaciones"
               hint="Agregue al menos una si necesita decir en qué patio, silo
                     o bahía quedó la mercancía." />
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {/* `Chip` no reenvía atributos, así que el ancla va en el envoltorio. */}
          {lista.map((u) => (
            <span key={u.id} data-ubicacion={u.code}>
              <Chip mono>{u.code}{u.name ? ` · ${u.name}` : ""}</Chip>
            </span>
          ))}
        </div>
      )}

      {puedeGestionar ? (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const d = Object.fromEntries(new FormData(form));
          correr(
            () => apiFetch(`/procurement/warehouses/${bodegaId}/locations`,
                           { method: "POST", body: d }),
            "Ubicación agregada.");
          form.reset();
        }}
        style={rejilla(150)}
      >
        <Field label="Código">
          <input required name="code" placeholder="PATIO-1"
                 data-ubicacion-codigo style={campo} />
        </Field>
        <Field label="Nombre (opcional)">
          <input name="name" placeholder="Patio de graneles"
                 data-ubicacion-nombre style={campo} />
        </Field>
        <Btn type="submit" disabled={obrando} data-agregar-ubicacion>
          Agregar
        </Btn>
      </form>
      ) : null}
    </div>
  );
}

export default function Bodegas({ puedeGestionar = true }) {
  const [abierta, setAbierta] = useState(null);
  const lista = useDatos("/procurement/warehouses");
  // La lista de monedas sale del motor, no de este archivo.
  const mon = useDatos("/finance/currencies");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => lista.recargar(),
  });

  // El servidor devuelve el arreglo pelado, no envuelto en un objeto.
  const bodegas = Array.isArray(lista.datos) ? lista.datos
                : (lista.datos?.warehouses || []);
  const monedas = mon.datos?.currencies || {};
  const monedaPorOmision = mon.datos?.default || "COP";
  const codigosMoneda = Object.keys(monedas);

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Fallo error={lista.error} que="las bodegas"
             onRecargar={() => lista.recargar()} />

      <Card>
        <strong>Bodegas</strong>
        <p style={{ margin: "6px 0 0", fontSize: 13, opacity: .75 }}>
          Una bodega es <strong>dónde se recibe y de dónde sale</strong> la
          mercancía. Sin al menos una, el acta de recibo no tiene dónde
          descargar y las existencias no tienen dónde agruparse. La{" "}
          <strong>moneda</strong> de la bodega es la que valora su inventario.
        </p>
      </Card>

      <Aviso />

      {/* ─── Crear · solo quien puede gestionar ──────────────────────────
          El servidor ya lo exige (`crear65`). Ocultarlo acá es para no
          ofrecer un botón que el servidor va a rechazar: un botón que falla
          enseña que el sistema falla. */}
      {puedeGestionar ? (
      <Card>
        <strong style={{ fontSize: 14 }}>Crear bodega</strong>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const d = Object.fromEntries(new FormData(form));
            // Una cadena vacía no es «sin moneda»: el servidor la validaría.
            if (!d.currency) delete d.currency;
            if (!d.country) delete d.country;
            if (!d.address) delete d.address;
            correr(() => apiFetch("/procurement/warehouses",
                                  { method: "POST", body: d }),
                   "Bodega creada.");
            form.reset();
          }}
          style={{ display: "grid", gap: 10, marginTop: 10 }}
        >
          <div style={rejilla(150)}>
            <Field label="Código">
              <input required name="code" placeholder="BOD-PTO-01"
                     data-bodega-codigo style={campo} />
            </Field>
            <Field label="Nombre">
              <input required name="name" placeholder="Bodega puerto Barranquilla"
                     data-bodega-nombre style={campo} />
            </Field>
          </div>
          <div style={rejilla(150)}>
            <Field label="País">
              <input name="country" defaultValue="CO"
                     data-bodega-pais style={campo} />
            </Field>
            <Field label="Moneda del inventario">
              <select name="currency" defaultValue={monedaPorOmision}
                      data-bodega-moneda style={campo}>
                <option value="">Sin declarar</option>
                {codigosMoneda.map((c) => (
                  <option key={c} value={c}>
                    {c} — {monedas[c]?.name || c}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Dirección (opcional)">
            <input name="address" data-bodega-direccion style={campo} />
          </Field>
          <div>
            <Btn type="submit" variant="primary" disabled={obrando}
                 data-crear-bodega>
              Crear bodega
            </Btn>
          </div>
        </form>
      </Card>
      ) : null}

      {/* ─── Lista ─────────────────────────────────────────────────────── */}
      <Card>
        <strong style={{ fontSize: 14 }}>
          Bodegas registradas {bodegas.length ? `(${bodegas.length})` : ""}
        </strong>

        {/* ─── GOS-512 · RECARGAR NO PUEDE BORRAR LO QUE SE ESTÁ ESCRIBIENDO ──
            Esto decía `lista.cargando ? <Cargando/> : <lista/>`. En la PRIMERA
            carga está bien. En una RECARGA es un defecto: sustituye la lista
            entera por un texto, React desmonta las filas, y con ellas se van
            los campos no controlados que hay dentro.

            Medido: elegir «USD» en declarar la moneda, crear una bodega
            —que recarga la lista— y el select vuelve a vacío. Y como lleva
            `required`, pulsar «Declarar» NO ENVÍA NADA y no lanza ningún
            error: el navegador muestra su burbuja y el botón parece no hacer
            nada. Un botón que falla enseña que el sistema falla.

            Lo encontró una prueba de ancho móvil de otra sesión, que falló
            porque en móvil la recarga alcanza a ocurrir entre elegir y pulsar.
            En escritorio pasaba por milisegundos, no porque estuviera bien. */}
        {lista.cargando && bodegas.length === 0 ? (
          <p style={{ fontSize: 13, opacity: .7, marginTop: 8 }}>Cargando…</p>
        ) : bodegas.length === 0 ? (
          <div style={{ marginTop: 8 }}>
            <Empty icon="▭" title="Todavía no hay ninguna bodega"
                   hint="Cree la primera con el formulario de arriba: sin
                         bodega el acta de recibo no tiene dónde descargar la
                         mercancía." />
          </div>
        ) : (
          <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
            {bodegas.map((b) => (
              <div key={b.id} data-bodega={b.code}
                   style={{ border: "1px solid var(--line)", borderRadius: 8,
                            padding: 10 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center",
                              flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13 }}>{b.code}</strong>
                  <span style={{ fontSize: 13 }}>{b.name}</span>
                  {b.country ? <Chip>{b.country}</Chip> : null}
                  {b.currency
                    ? <Chip tone="info" mono>{b.currency}</Chip>
                    : <Chip tone="warn">Moneda sin declarar</Chip>}
                  <span style={{ flex: 1 }} />
                  <Btn variant="ghost" data-abrir-bodega={b.code}
                       onClick={() => setAbierta(abierta === b.id ? null : b.id)}>
                    {abierta === b.id ? "Cerrar" : "Ubicaciones"}
                  </Btn>
                </div>

                {b.address ? (
                  <p style={{ margin: "6px 0 0", fontSize: 12, opacity: .7 }}>
                    {b.address}
                  </p>
                ) : null}

                {/* La moneda se declara aquí, con su advertencia al lado. */}
                {!b.currency && puedeGestionar ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const d = Object.fromEntries(new FormData(e.currentTarget));
                      correr(
                        () => apiFetch(`/procurement/warehouses/${b.id}/currency`,
                                       { method: "PATCH", body: d }),
                        "Moneda declarada. Los movimientos ya registrados se " +
                        "quedan sin moneda: no se reescriben.");
                    }}
                    style={{ ...rejilla(150), marginTop: 8 }}
                  >
                    <Field label="Declarar la moneda del inventario">
                      <select required name="currency" defaultValue=""
                              data-declarar-moneda={b.code} style={campo}>
                        <option value="" disabled>Elija una</option>
                        {codigosMoneda.map((c) => (
                          <option key={c} value={c}>
                            {c} — {monedas[c]?.name || c}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Btn type="submit" disabled={obrando}>Declarar</Btn>
                  </form>
                ) : null}

                {abierta === b.id ? (
                  <Ubicaciones bodegaId={b.id}
                               puedeGestionar={puedeGestionar} />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
