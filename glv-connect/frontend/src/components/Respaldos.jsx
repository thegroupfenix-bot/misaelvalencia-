// ─── GOS-144 · LA PANTALLA DE RESPALDOS ─────────────────────────────────────
//
// POR QUÉ EXISTE
//
// El módulo de respaldos tenía CINCO endpoints y NINGUNA pantalla: correr un
// respaldo, listarlos, ver estadísticas, borrar uno y —desde este commit—
// ensayar una restauración. Todo eso solo se podía usar con `curl`.
//
// Un respaldo que solo se puede comprobar desde una terminal es un respaldo que
// nadie comprueba. Y hoy es la única red: el arranque avisa que el volumen de
// datos no está montado y la base es EFÍMERA.
//
// Lo medí antes de escribirla: el trinquete de endpoints sin pantalla subió al
// agregar `POST /backup/rehearse`, y la salida cómoda era subirle el número a
// la deuda y decir «falta la pantalla». Construirla baja la deuda en CINCO en
// vez de subirla en uno.
//
// LO QUE NO TIENE, Y NO ES OLVIDO
//
// No tiene botón de RESTAURAR. Restaurar reemplaza la base viva por una copia y
// destruye todo lo hecho desde ese respaldo: es la operación más destructiva
// del sistema y no se pone detrás de un botón sin que el dueño lo pida. La ruta
// sigue respondiendo 501 con las instrucciones manuales, que es honesto. El
// ENSAYO es lo que faltaba para poder confiar en ellas.

import React from "react";
import { Card, Btn, Chip, Fallo } from "./ui/Kit.jsx";
import { PanelShell, useDatos, Lista } from "./ui/Panel.jsx";
import { useAccion } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const bytes = (n) => {
  if (n === null || n === undefined) return "—";
  const u = ["B", "KB", "MB", "GB"];
  let v = Number(n), i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${u[i]}`;
};

export function Respaldos() {
  const stats = useDatos("/backup/stats");
  const lista = useDatos("/backup/list");
  const { obrando, correr, Aviso } = useAccion({
    onHecho: () => { stats.recargar(); lista.recargar(); },
  });
  const [ensayo, setEnsayo] = React.useState(null);

  const s = stats.datos || {};
  // GOS-146 · El último intento DURABLE primero. `last_backup` vive en la
  // memoria del proceso y se pierde al reiniciar, así que «falló anoche y el
  // servidor se reinició» se veía igual que «nunca corrió».
  const ultimo = s.ultimo_intento || s.last_backup || null;

  // GOS-396 · «El ultimo intento salio bien» no es «estas protegido». Si el
  // ultimo respaldo correcto fue hace cuarenta dias, el sello de ese intento
  // sigue siendo verde y la fecha esta al lado en crudo: quien mire de pasada lee
  // que todo esta bien. El dato que falta no es la fecha, es CUANTO HACE.
  //
  // Lo calcula el servidor --es un hecho del sistema, no una decoracion-- y esta
  // pantalla solo lo muestra. Asi se puede medir con una prueba de servidor y
  // cualquier otro aviso que lo necesite lo tiene.
  const edad = s.antiguedad || null;

  return (
    <PanelShell
      titulo="Respaldos de la base de datos"
      subtitulo={"La copia se toma con la función de respaldo de SQLite —una instantánea " +
                 "consistente de la base viva— y se comprueba antes de subirla. El ensayo " +
                 "baja el respaldo guardado y comprueba que ABRE, sin tocar la base en uso."}
      cargando={stats.cargando}
      error={stats.error}
      onRecargar={() => { stats.recargar(); lista.recargar(); }}
      acciones={
        <>
          <Btn variant="default" disabled={obrando}
               onClick={() => correr(() => apiFetch("/backup/run", { method: "POST" }),
                                     "Respaldo tomado y verificado.")}>
            Respaldar ahora
          </Btn>
          <Btn variant="primary" disabled={obrando}
               onClick={() => correr(async () => {
                 const r = await apiFetch("/backup/rehearse", { method: "POST", body: {} });
                 setEnsayo(r);
                 return r;
               }, "Ensayo terminado.")}>
            Ensayar el más reciente
          </Btn>
        </>
      }
    >
      <Aviso />

      {/* El resultado del ensayo, con su veredicto en claro. «Ok» a secas no
          distingue entre «se bajó» y «se bajó algo que abre». */}
      {ensayo && (
        <Card tone={ensayo.ok ? "ok" : "danger"}>
          <strong>{ensayo.ok
            ? "El respaldo guardado SÍ restaura"
            : "El respaldo guardado NO restaura"}</strong>
          <div style={{ marginTop: 6, fontSize: 13 }}>
            {ensayo.ok
              ? `${ensayo.key} — ${ensayo.tablas} tablas, ${ensayo.usuarios} usuarios, ` +
                `${bytes(ensayo.bytes_base)} sin comprimir. No se tocó la base en uso.`
              : (ensayo.error || "sin detalle")}
          </div>
        </Card>
      )}

      <Card>
        <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "baseline" }}>
          <div><strong>{s.count ?? 0}</strong> <span style={{ opacity: .7 }}>respaldos</span></div>
          <div><strong>{bytes(s.total_size_bytes)}</strong> <span style={{ opacity: .7 }}>en total</span></div>
          <div style={{ opacity: .7 }}>más reciente: {s.latest || "—"}</div>
          <div style={{ opacity: .7 }}>más antiguo: {s.oldest || "—"}</div>
        </div>

        {/* El último resultado dice si la copia quedó VERIFICADA. Un respaldo que
            subió sin verificarse no es lo mismo que uno que abrió. */}
        {ultimo && (
          <div style={{ marginTop: 10, fontSize: 13 }}>
            {edad && (
              <div data-antiguedad-respaldo style={{ marginBottom: 8 }}>
                <Chip tone={edad.al_dia ? "ok" : "danger"}>
                  {edad.al_dia ? "respaldo al día" : "SIN RESPALDO AL DÍA"}
                </Chip>{" "}
                {edad.horas != null && (
                  <span style={{ color: "var(--color-text-secondary)", fontSize: 13 }}>
                    última copia correcta hace {edad.horas < 48
                      ? `${Math.round(edad.horas)} hora(s)`
                      : `${Math.floor(edad.horas / 24)} día(s)`}
                  </span>
                )}
                {edad.aviso && (
                  <div role="alert" style={{ marginTop: 6, fontSize: 13, color: "#991b1b" }}>
                    {edad.aviso}
                  </div>
                )}
              </div>
            )}
            Último intento: <Chip tone={ultimo.ok ? "ok" : "danger"}>
              {ultimo.ok ? "subido" : "falló"}
            </Chip>{" "}
            {ultimo.verificada && <Chip tone="ok">integridad verificada</Chip>}{" "}
            {ultimo.ts}
            {ultimo.etapa ? ` — falló en ${ultimo.etapa}` : ""}
            {ultimo.error ? `: ${ultimo.error}` : ""}
          </div>
        )}

        {/* GOS-146 · «Nunca ha corrido» y «corrió y falló» son cosas distintas
            y ahora se distinguen: el intento queda escrito en la bitácora. */}
        {!ultimo && (
          <div style={{ marginTop: 10, fontSize: 13, opacity: .75 }}>
            No hay ningún intento de respaldo registrado todavía.
          </div>
        )}

        {s.count === 0 && (
          <Card tone="warn" compact style={{ marginTop: 12 }}>
            <strong>No hay ningún respaldo guardado.</strong> La base de datos es
            efímera mientras el volumen de datos no esté montado: sin respaldo, un
            despliegue empieza en blanco.
          </Card>
        )}
      </Card>

      <Card>
        <strong>Respaldos guardados</strong>
        <div style={{ marginTop: 10 }}>
          {lista.error ? <Fallo error={lista.error} que="la lista de respaldos" onRecargar={lista.recargar} /> : (
            /* GOS-145 · La forma `lista.datos?.backups` no es casual: es la que
               reconoce `tests/tablas-leen-campos-reales.test.js`, así que esta
               tabla queda vigilada como las otras doce. Escribir el código de
               forma que la detectora lo alcance es mejor que ensanchar la
               detectora. */
            <Lista filas={lista.datos?.backups ?? []}
              cols={[["key", "Archivo"], ["size", "Tamaño", bytes],
                     ["uploaded", "Subido"]]}
              vacio={{ title: "Sin respaldos" }} />
          )}
        </div>
      </Card>
    </PanelShell>
  );
}
