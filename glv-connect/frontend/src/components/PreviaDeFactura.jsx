// GOS-176 · La vista previa de la factura electrónica. El último endpoint de
// facturación sin camino.
//
// QUÉ CUBRE
//
//   POST /einvoicing/preview   calcular el IVA y el total sin crear nada
//
// POR QUÉ ESTA RUTA EXISTE, Y POR QUÉ IMPORTA QUE SEA EXACTA
//
// Emitir gasta un consecutivo de la resolución de la DIAN. Los consecutivos no
// se devuelven: un documento creado por error se corrige con una nota crédito
// que lo referencia, nunca se borra. Así que revisar el total ANTES es la única
// forma de revisarlo sin dejar rastro.
//
// Una previa que no coincide con lo que se va a emitir es por eso peor que no
// tener previa: da confianza para comprometer un número.
//
// TRES COSAS QUE LA PANTALLA DICE Y EL CÁLCULO NO
//
// 1 · LA RETENCIÓN SE RESTA, Y SE VE RESTANDO. Hasta GOS-176 la ruta devolvía
//     el total ANTES de retención, así que con retención mostraba más de lo que
//     se iba a emitir. Ahora la previa trae los dos números y la pantalla los
//     muestra como lo que son: un total facturado, una resta, y el total del
//     documento.
//
// 2 · LA MONEDA CAMBIA EL REDONDEO. La ruta se llamaba sin moneda y redondeaba
//     con la convención del peso. En una moneda de tres decimales eso le quita
//     un dígito al total: 4,125 se vuelve 4,13. Hoy GLV factura en pesos y en
//     dólares —los dos de dos decimales—, así que esto todavía no muerde, y por
//     eso la pantalla muestra la moneda con la que se calculó: para que quien
//     revise un total vea en qué convención está.
//
// 3 · UNA CANTIDAD AMBIGUA SE RECHAZA, UN PRECIO NO. «1.500» toneladas se puede
//     leer de dos maneras y no hay moneda con la que decidir; el precio sí la
//     tiene. El mensaje del servidor lo explica, y la pantalla lo muestra
//     señalando la línea en vez de un error general.

import { useState } from "react";
import { Card, Btn, Chip, Field, Table } from "./ui/Kit.jsx";
import { fmtNum } from "./ui/Panel.jsx";
import { useAccion, inputEstilo } from "./ui/Acciones.jsx";
import { apiFetch } from "../api.js";

const LINEA_VACIA = { description: "", quantity: "", unit_price: "", tax_rate: "19" };

// Las dos monedas con las que GLV factura hoy. No es una lista cerrada del
// sistema —el motor de dinero maneja muchas más— sino las que se usan: ofrecer
// un menú de cincuenta monedas invita a elegir una por error.
const MONEDAS = ["COP", "USD"];

export default function PreviaDeFactura() {
  const [moneda, setMoneda] = useState("COP");
  const [retencion, setRetencion] = useState("");
  const [lineas, setLineas] = useState([{ ...LINEA_VACIA }]);
  const [previa, setPrevia] = useState(null);
  const { obrando, correr, Aviso } = useAccion();

  const set = (i, k, v) => {
    setLineas(ls => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
    setPrevia(null);
  };

  const listas = lineas.filter(l => l.description && l.quantity && l.unit_price);

  async function calcular() {
    setPrevia(null);
    await correr(async () => {
      const r = await apiFetch("/einvoicing/preview", { method: "POST", body: {
        lines: listas.map(l => ({
          description: l.description,
          // La cantidad y el precio van como los escribieron, SIN convertirlos
          // acá: el servidor es el que decide si una cantidad es ambigua, y
          // convertir con `Number` antes de mandarla se come esa decisión —
          // `Number("1.500")` da 1,5 sin avisar.
          quantity: l.quantity,
          unit_price: l.unit_price,
          tax_rate: Number(l.tax_rate) || 0,
        })),
        currency: moneda,
        withholdings: retencion || 0,
      } });
      setPrevia(r);
      return r;
    }, "Totales calculados. No se creó ningún documento.");
  }

  const hayRetencion = previa && Number(previa.withholdings) > 0;

  return (
    <Card>
      <strong>Ver el total antes de emitir</strong>
      <p style={{ margin: "6px 0 12px", fontSize: 13, color: "var(--muted)" }}>
        Emitir gasta un consecutivo de la resolución y no se devuelve. Esto
        calcula el IVA y el total <strong>sin crear nada</strong>.
      </p>

      <div style={{ display: "grid", gap: 10,
                    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Field label="Moneda">
          <select style={inputEstilo} value={moneda}
            onChange={e => { setMoneda(e.target.value); setPrevia(null); }}>
            {MONEDAS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </Field>
        <Field label="Retención (importe)"
          hint="Qué retención aplica lo dice el contador: el sistema la resta, no la decide.">
          <input style={inputEstilo} inputMode="decimal" value={retencion}
            onChange={e => { setRetencion(e.target.value); setPrevia(null); }} />
        </Field>
      </div>

      <div style={{ marginTop: 12 }}>
        <strong style={{ fontSize: 13 }}>Líneas</strong>
        <p style={{ margin: "4px 0 8px", fontSize: 11.5, color: "var(--muted)" }}>
          La cantidad va sin separador de miles: escriba 1500, no 1.500. En
          toneladas no hay moneda con la que resolver la ambigüedad y el sistema
          se niega a adivinar. El precio sí admite el formato local.
        </p>
        <div style={{ display: "grid", gap: 8 }}>
          {lineas.map((l, i) => (
            <div key={i} style={{ display: "grid", gap: 8,
                                  gridTemplateColumns: "2fr 1fr 1.3fr 0.8fr auto" }}>
              <input style={inputEstilo} placeholder="descripción"
                value={l.description} onChange={e => set(i, "description", e.target.value)} />
              <input style={inputEstilo} placeholder="cantidad"
                value={l.quantity} onChange={e => set(i, "quantity", e.target.value)} />
              <input style={inputEstilo} placeholder="precio unitario"
                value={l.unit_price} onChange={e => set(i, "unit_price", e.target.value)} />
              <input style={inputEstilo} placeholder="IVA %"
                value={l.tax_rate} onChange={e => set(i, "tax_rate", e.target.value)} />
              <Btn variant="ghost" disabled={lineas.length === 1}
                onClick={() => { setLineas(ls => ls.filter((_, j) => j !== i));
                                 setPrevia(null); }}>quitar</Btn>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 8 }}>
          <Btn onClick={() => setLineas(ls => [...ls, { ...LINEA_VACIA }])}>
            + Otra línea
          </Btn>
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <Btn variant="primary" onClick={calcular}
          disabled={obrando || listas.length === 0}>
          {obrando ? "Calculando…" : "Calcular totales"}
        </Btn>
      </div>
      <Aviso />

      {previa && (
        <div style={{ marginTop: 12 }}>
          <Table head={["Concepto", `Importe (${previa.currency ?? moneda})`]}>
            <tr><td>Subtotal</td><td>{fmtNum(previa.subtotal)}</td></tr>
            <tr><td>IVA</td><td>{fmtNum(previa.taxes)}</td></tr>
            <tr>
              <td>Total facturado</td>
              <td>{fmtNum(previa.total_antes_de_retencion)}</td>
            </tr>
            <tr>
              <td>Retención</td>
              <td>{hayRetencion ? <>− {fmtNum(previa.withholdings)}</> : "—"}</td>
            </tr>
            <tr>
              <td><strong>Total del documento</strong></td>
              <td><strong>{fmtNum(previa.total)}</strong></td>
            </tr>
          </Table>

          <p style={{ margin: "8px 0 0", fontSize: 11.5, color: "var(--muted)" }}>
            Calculado en <Chip mono>{previa.currency ?? moneda}</Chip>, que es la
            convención con la que se redondea. No se creó ningún documento y no
            se gastó consecutivo.
          </p>

          {(previa.lines ?? []).length > 1 && (
            <div style={{ marginTop: 10 }}>
              <Table head={["#", "Descripción", "Cantidad", "Precio", "IVA", "Total"]}>
                {previa.lines.map(l => (
                  <tr key={l.sequence}>
                    <td>{l.sequence}</td>
                    <td>{l.description}</td>
                    <td>{fmtNum(l.quantity)}</td>
                    <td>{fmtNum(l.unit_price)}</td>
                    <td>{fmtNum(l.tax_amount)}</td>
                    <td>{fmtNum(l.line_total)}</td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
