import React from "react";

/* ─── GOS-499 · LA RED QUE IMPIDE LA PANTALLA EN BLANCO ──────────────────────
 *
 * El defecto que cierra, medido y no supuesto:
 *
 * Recorriendo el grafo de importaciones encontré que el ÚNICO límite de error
 * de toda la aplicación vivía dentro de `MediaCenter`. Las otras cuarenta y
 * cinco vistas no tenían ninguno.
 *
 * Eso importa porque React 18 no deja a medias una pantalla que falla: si un
 * componente lanza un error al dibujarse y nadie lo atrapa, **desmonta el
 * árbol entero**. No se rompe el panel: se va la aplicación completa, el menú
 * incluido, y queda una página en blanco sin un mensaje que diga qué pasó.
 *
 * El dueño lo lleva pidiendo desde hace meses con estas palabras: «necesito
 * que verifiquen que no vayan a haber pantallas en blanco». Las pruebas que
 * recorren el menú comprueban que cada vista dibuja algo CON DATOS DE PRUEBA;
 * no pueden provocar el error que un dato raro de producción sí provoca.
 *
 * Y había tres redes escritas y sin conectar --`PdfErrorBoundary`,
 * `pdf/PdfRenderBoundary` y `pdf/PdfRenderSupervisor`--, dos de ellas
 * duplicadas entre sí. Una red que nadie conecta no protege nada; de hecho es
 * peor que no tenerla, porque al leer el código parece que el riesgo está
 * cubierto.
 *
 * POR QUÉ ES UNA CLASE Y NO UN GANCHO: React solo ofrece esta captura a los
 * componentes de clase. No hay equivalente con `useEffect`, y no por falta de
 * ganas de quien escribió esto.
 *
 * POR QUÉ `clave`: cuando el usuario cambia de vista hay que volver a armar la
 * red. Sin eso, una vista que falló deja la red «disparada» y la SIGUIENTE
 * vista, que está sana, se dibuja con el mensaje de error de la anterior.
 */
export default class RedDeSeguridad extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, clave: props.clave };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  // Al cambiar de vista se limpia el error. Va acá y no en un efecto porque
  // tiene que pasar ANTES de dibujar: en un efecto, el usuario alcanzaría a
  // ver el error de la vista anterior durante un cuadro.
  static getDerivedStateFromProps(props, state) {
    if (props.clave !== state.clave) return { error: null, clave: props.clave };
    return null;
  }

  componentDidCatch(error, info) {
    // A la consola, que es donde se mira cuando alguien reporta el problema.
    // NO se envía a ningún servicio externo: el mensaje de un error puede
    // arrastrar datos del contrato o del cliente que lo provocó.
    console.error(`[GOS] error dibujando «${this.props.donde || "una pantalla"}»`,
                  error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;

    const detalle = String(this.state.error?.message || this.state.error || "")
      .slice(0, 300);

    return (
      <div role="alert"
           data-red-de-seguridad={this.props.donde || "app"}
           style={{ background: "var(--danger-bg)",
                    border: "1px solid var(--danger-bd)",
                    color: "var(--fg)",
                    borderRadius: 12, padding: "1.5rem", maxWidth: 680 }}>
        <h2 style={{ margin: "0 0 8px", fontSize: 17, color: "var(--danger-on-tint)" }}>
          Esta pantalla no se pudo dibujar
        </h2>
        <p style={{ margin: "0 0 12px", fontSize: 13.5, lineHeight: 1.5 }}>
          El resto de GOS sigue funcionando: puede cambiar de pantalla en el
          menú de la izquierda. <strong>No se perdió nada de lo guardado</strong>
          {" "}&mdash; esto es un fallo al mostrar, no al guardar.
        </p>
        {detalle && (
          // El detalle técnico se muestra porque es lo que hay que copiar para
          // reportar. Va recortado y en un bloque aparte, no mezclado con la
          // explicación, para que nadie lo confunda con un mensaje para el
          // usuario.
          <pre style={{ margin: "0 0 12px", padding: "8px 10px", fontSize: 11.5,
                        background: "var(--surface-alt)", color: "var(--muted)",
                        borderRadius: 8, whiteSpace: "pre-wrap", overflowX: "auto" }}>
            {detalle}
          </pre>
        )}
        <button onClick={() => this.setState({ error: null })}
                style={{ padding: "7px 14px", borderRadius: 8, cursor: "pointer",
                         border: "1px solid var(--line)", background: "var(--surface)",
                         color: "var(--fg)", fontSize: 13, fontWeight: 600 }}>
          Volver a intentar
        </button>
      </div>
    );
  }
}
