import React from "react";
import {
  Document, Page, View, Text, StyleSheet,
  Svg, Polyline, Circle, Line as SvgLine, Text as SvgText,
} from "@react-pdf/renderer";
import { EXECUTIVE_COLORS } from "../../core/pdf/ExecutiveVisualIdentityEngine.js";
import { plata } from "../../lib/plata.js";

// ─── GOS-489 · EL INFORME EJECUTIVO EN PDF ──────────────────────────────────
//
// Cierra la Tarea 3 de la cola. Lo que exporta es EXACTAMENTE lo que está en
// pantalla: las cifras, las dos gráficas, la moneda de cada una y cuándo se
// generó. Qué más debería decir un informe ejecutivo —si lleva firma, si lleva
// un comparativo contra presupuesto— es decisión del dueño, y no la invento.
//
// ESTO NO ES UNA FOTO DE LA PANTALLA
//
// `@react-pdf/renderer` REDIBUJA con sus propias primitivas: no rasteriza el
// DOM. Eso da un PDF liviano y con texto seleccionable en vez de una imagen
// borrosa, y tiene una consecuencia que es el riesgo de este archivo: CADA
// REGLA HAY QUE VOLVER A APLICARLA. Una regla que vive en el componente de
// pantalla no viaja sola hasta acá.
//
// LAS REGLAS QUE TENÍAN QUE SOBREVIVIR, Y SOBREVIVEN
//
//   · Con monedas mezcladas NO se dibujan las barras, y se dice por qué. Es lo
//     mismo que en pantalla (GOS-487) y por el mismo motivo: el largo de las
//     barras no es comparable entre monedas, y un gráfico afirma que sí lo es.
//     En papel pesa MÁS, porque un PDF se reenvía y se lee sin quien lo
//     explique al lado.
//   · Un gráfico de tendencia POR MONEDA, nunca uno solo (GOS-488).
//   · La proforma y la factura NUNCA sumadas: son el mismo embarque en dos
//     momentos.
//   · El techo de la escala va escrito. Sin una cifra en el eje, la forma de la
//     línea se lee igual con un pico de nueve millones que con uno de nueve mil.
//
// LOS COLORES VAN LITERALES, Y ESO ESTÁ BIEN ACÁ
//
// Un PDF no tiene modo oscuro ni variables de CSS, y se imprime sobre papel
// blanco: el color tiene que ir fijo y tiene que ser el del tema claro. Es el
// mismo motivo por el que `GlvPDF.jsx` está exento de las detectoras de color.
// Los de las series son los que pasaron el validador para fondo blanco.

const SERIE_1 = "#257de0";   // validado: banda de luminosidad, saturación y ΔE 26,6
const SERIE_2 = "#f47230";   // 2,88:1 sobre blanco → obliga a nombre escrito
const TINTA = "#16202e";
const TENUE = "#5d6b7f";
const LINEA = "#e2e6ec";

const s = StyleSheet.create({
  pagina: { paddingTop: 34, paddingHorizontal: 34, paddingBottom: 54,
            fontSize: 9, color: TINTA, backgroundColor: "#ffffff" },
  encabezado: { flexDirection: "row", justifyContent: "space-between",
                alignItems: "flex-start", marginBottom: 4 },
  titulo: { fontSize: 16, fontWeight: "bold", color: EXECUTIVE_COLORS.PRIMARY_DARK },
  empresa: { fontSize: 9, color: TENUE, marginTop: 2 },
  filete: { height: 1, backgroundColor: EXECUTIVE_COLORS.ACCENT_GOLD,
            marginTop: 10, marginBottom: 14 },
  seccion: { fontSize: 11, fontWeight: "bold",
             color: EXECUTIVE_COLORS.PRIMARY_MEDIUM, marginBottom: 6 },
  cifras: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 16 },
  cifra: { minWidth: 110, borderWidth: 0.5, borderColor: LINEA,
           borderRadius: 4, padding: 8 },
  cifraRotulo: { fontSize: 7.5, color: TENUE, marginBottom: 3 },
  cifraValor: { fontSize: 13, fontWeight: "bold", color: TINTA },
  aviso: { borderWidth: 0.5, borderColor: EXECUTIVE_COLORS.ACCENT_GOLD,
           borderRadius: 4, padding: 8, marginBottom: 12 },
  avisoTexto: { fontSize: 8, color: TINTA, lineHeight: 1.4 },
  fila: { flexDirection: "row", alignItems: "center", marginBottom: 4 },
  filaNombre: { width: 130, fontSize: 8, color: TENUE },
  pista: { flex: 1, height: 10, justifyContent: "center" },
  barra: { height: 10, backgroundColor: EXECUTIVE_COLORS.PRIMARY_DARK,
           borderRadius: 2 },
  filaValor: { width: 95, fontSize: 8, textAlign: "right", color: TINTA },
  nada: { fontSize: 8.5, color: TENUE, marginBottom: 12 },
  leyenda: { flexDirection: "row", gap: 14, marginTop: 4, marginBottom: 12 },
  leyendaItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  leyendaCaja: { width: 7, height: 7, borderRadius: 1 },
  leyendaTexto: { fontSize: 7.5, color: TINTA },
  pie: { position: "absolute", bottom: 0, left: 0, right: 0, height: 32,
         backgroundColor: EXECUTIVE_COLORS.COVER_MID, flexDirection: "row",
         alignItems: "center", justifyContent: "space-between",
         paddingHorizontal: 34 },
  pieAcento: { position: "absolute", top: 0, left: 0, right: 0, height: 1,
               backgroundColor: EXECUTIVE_COLORS.ACCENT_GOLD },
  pieTexto: { fontSize: 6.5, color: "rgba(255,255,255,0.52)", letterSpacing: 0.3 },
  pieConf: { fontSize: 6.5, color: "rgba(255,255,255,0.32)", letterSpacing: 1.1 },
});

const MES_CORTO = ["ene", "feb", "mar", "abr", "may", "jun",
                   "jul", "ago", "sep", "oct", "nov", "dic"];
const mesCorto = (m) => {
  const [a, mm] = String(m || "").split("-");
  return `${MES_CORTO[Number(mm) - 1] || mm || "?"} ${String(a || "").slice(2)}`;
};

const TIPOS = [
  { clave: "PROFORMA", rotulo: "Proformado", color: SERIE_1 },
  { clave: "COMMERCIAL_INVOICE", rotulo: "Facturado", color: SERIE_2 },
];

// ─── El gráfico de tendencia, redibujado ───────────────────────────────────
function Tendencia({ meses, filas, moneda }) {
  const ANCHO = 500, ALTO = 120, PADD = 92, PADA = 16, PADB = 18;
  const porTipo = TIPOS.map((t) => ({
    ...t,
    puntos: meses.map((m) => Number(
      filas.find((x) => x.mes === m && x.moneda === moneda && x.tipo === t.clave)
        ?.total || 0)),
  }));
  const max = Math.max(...porTipo.flatMap((t) => t.puntos), 0);
  const anchoUtil = ANCHO - PADD;
  const altoUtil = ALTO - PADA - PADB;
  const x = (i) => meses.length === 1 ? anchoUtil / 2
                 : (i * anchoUtil) / (meses.length - 1);
  const y = (v) => PADA + (max ? (1 - v / max) * altoUtil : altoUtil);

  return (
    <View>
      <Text style={{ fontSize: 8, color: TENUE, marginBottom: 2 }}>{moneda}</Text>
      <Svg width={ANCHO} height={ALTO}>
        {[0, 0.5, 1].map((p) => (
          <SvgLine key={p} x1={0} x2={anchoUtil}
                   y1={PADA + p * altoUtil} y2={PADA + p * altoUtil}
                   stroke={LINEA} strokeWidth={0.6} />
        ))}
        {porTipo.map((t) => (
          <Polyline key={t.clave} fill="none" stroke={t.color} strokeWidth={1.6}
                    points={t.puntos.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
        ))}
        {porTipo.map((t) => t.puntos.map((v, i) => (
          <Circle key={`${t.clave}-${i}`} cx={x(i)} cy={y(v)} r={2}
                  fill={t.color} stroke="#ffffff" strokeWidth={1} />
        )))}
        {/* EL NOMBRE DE CADA LÍNEA, ESCRITO. En pantalla es obligatorio porque
            el naranja queda bajo el piso de contraste; en papel lo es además
            porque un PDF se imprime a veces en BLANCO Y NEGRO, y ahí el color
            no distingue nada en absoluto. */}
        {(() => {
          const fin = porTipo.map((t) => ({
            t, y: y(t.puntos[t.puntos.length - 1] ?? 0) }));
          const juntas = Math.abs(fin[0].y - fin[1].y) < 9;
          return fin.map((f, i) => (
            <SvgText key={f.t.clave} x={anchoUtil + 6}
                     y={(juntas ? f.y + (i === 0 ? -5 : 5) : f.y) + 2.5}
                     style={{ fontSize: 7.5 }} fill={TINTA}>
              {f.t.rotulo}
            </SvgText>
          ));
        })()}
        {max > 0 && (
          <SvgText x={0} y={PADA - 4} style={{ fontSize: 7 }} fill={TENUE}>
            {plata(max, moneda)}
          </SvgText>
        )}
        {meses.map((m, i) => {
          const cada = Math.max(1, Math.ceil(meses.length / 6));
          if (i !== 0 && i !== meses.length - 1 && i % cada !== 0) return null;
          return (
            <SvgText key={m} x={Math.max(0, x(i) - 10)} y={ALTO - 4}
                     style={{ fontSize: 6.5 }} fill={TENUE}>
              {mesCorto(m)}
            </SvgText>
          );
        })}
      </Svg>
    </View>
  );
}

export default function InformeEjecutivoPdf({
  empresa = "", usuario = "", generado = "",
  kpis = {}, bodegas = [], serie = {},
}) {
  const mezcla = kpis.inventory_mixed_currencies === true;
  const monedasInv = kpis.inventory_currencies_found || [];
  const monedaInv = mezcla ? null : (kpis.inventory_currency || monedasInv[0] || null);
  const maxBodega = Math.max(...bodegas.map((b) => Math.abs(Number(b.value || 0))), 0);

  const meses = serie.meses || [];
  const filasSerie = serie.comercial || [];
  const monedasSerie = (serie.monedas || []).filter(
    (m) => filasSerie.some((f) => f.moneda === m && Number(f.total || 0) !== 0));

  const cifras = [
    ["Alertas abiertas", kpis.open_alerts],
    ["Solicitudes pendientes", kpis.pending_purchase_requests],
    ["Órdenes activas", kpis.pending_purchase_orders],
    ["Artículos bajo mínimo", kpis.low_stock_items],
  ];

  return (
    <Document title="Informe ejecutivo · GOS" author="GOS">
      <Page size="A4" style={s.pagina}>
        <View style={s.encabezado}>
          <View>
            <Text style={s.titulo}>Informe ejecutivo</Text>
            <Text style={s.empresa}>{empresa || "Empresa no declarada"}</Text>
          </View>
          <View>
            <Text style={{ fontSize: 7.5, color: TENUE, textAlign: "right" }}>
              Generado el {generado}
            </Text>
            <Text style={{ fontSize: 7.5, color: TENUE, textAlign: "right" }}>
              por {usuario || "usuario no identificado"}
            </Text>
          </View>
        </View>
        <View style={s.filete} />

        <Text style={s.seccion}>Situación de hoy</Text>
        <View style={s.cifras}>
          {cifras.map(([rotulo, valor]) => (
            <View key={rotulo} style={s.cifra}>
              <Text style={s.cifraRotulo}>{rotulo}</Text>
              <Text style={s.cifraValor}>{Number(valor || 0)}</Text>
            </View>
          ))}
          <View style={s.cifra}>
            <Text style={s.cifraRotulo}>Valor del inventario</Text>
            <Text style={s.cifraValor}>
              {/* Con monedas mezcladas, SIN símbolo. El signo de peso sobre una
                  cifra que suma monedas distintas la hace parecer defendible, y
                  en papel no hay quien lo aclare. */}
              {plata(Number(kpis.inventory_value || 0),
                     monedaInv || monedasInv[0] || "COP",
                     mezcla ? { sinMoneda: true } : {})}
            </Text>
            <Text style={{ fontSize: 7, color: TENUE, marginTop: 2 }}>
              {mezcla ? `en varias monedas (${monedasInv.join(", ")})`
                      : (monedaInv || "sin moneda declarada")}
            </Text>
          </View>
        </View>

        <Text style={s.seccion}>Valor por bodega</Text>
        {mezcla ? (
          // LA REGLA SOBREVIVE AL PAPEL, Y ACÁ PESA MÁS: un PDF se reenvía y se
          // lee sin quien lo explique al lado.
          <View style={s.aviso}>
            <Text style={s.avisoTexto}>
              Sin gráfico a propósito: hay más de una moneda
              {monedasInv.length ? ` (${monedasInv.join(", ")})` : ""}. El largo
              de las barras solo se puede comparar dentro de una misma moneda;
              dibujarlas haría parecer mayor a la bodega que no lo es.
            </Text>
          </View>
        ) : null}
        {!bodegas.length ? (
          <Text style={s.nada}>
            No hay bodegas con movimientos registrados.
          </Text>
        ) : maxBodega === 0 ? (
          <Text style={s.nada}>
            Las bodegas registradas suman cero. No hay nada que comparar.
          </Text>
        ) : (
          <View style={{ marginBottom: 14 }}>
            {bodegas.map((b) => (
              <View key={b.id} style={s.fila}>
                <Text style={s.filaNombre}>
                  {b.code ? `${b.code} · ` : ""}{b.name}
                </Text>
                <View style={s.pista}>
                  {!mezcla && (
                    <View style={[s.barra, {
                      width: `${Math.max(1.5,
                        (Math.abs(Number(b.value || 0)) / maxBodega) * 100)}%` }]} />
                  )}
                </View>
                <Text style={s.filaValor}>
                  {/* Con monedas mezcladas, el valor de CADA bodega es también
                      una suma mezclada —el servidor la calcula con una moneda
                      de respaldo—, así que tampoco lleva símbolo. El defecto
                      estaba en dos niveles y el de arriba escondía el de
                      abajo. */}
                  {plata(Number(b.value || 0), monedaInv || monedasInv[0] || "COP",
                         mezcla ? { sinMoneda: true } : {})}
                </Text>
              </View>
            ))}
          </View>
        )}

        <Text style={s.seccion}>Tendencia por mes</Text>
        {!meses.length || !monedasSerie.length ? (
          <Text style={s.nada}>
            Todavía no hay documentos emitidos en el período.
          </Text>
        ) : (
          <View>
            {monedasSerie.map((m) => (
              <Tendencia key={m} meses={meses} filas={filasSerie} moneda={m} />
            ))}
            <View style={s.leyenda}>
              {TIPOS.map((t) => (
                <View key={t.clave} style={s.leyendaItem}>
                  <View style={[s.leyendaCaja, { backgroundColor: t.color }]} />
                  <Text style={s.leyendaTexto}>{t.rotulo}</Text>
                </View>
              ))}
            </View>
            <Text style={{ fontSize: 7, color: TENUE }}>
              Por mes de emisión del documento. La proforma y la factura
              comercial van separadas a propósito: son el mismo embarque en dos
              momentos, y sumarlas lo contaría dos veces.
            </Text>
          </View>
        )}

        <View style={s.pie} fixed>
          <View style={s.pieAcento} />
          <Text style={s.pieTexto}>GOS · GLV Global Operating System</Text>
          <Text style={s.pieTexto} render={({ pageNumber, totalPages }) =>
            `${pageNumber} / ${totalPages}`} />
          <Text style={s.pieConf}>CONFIDENCIAL</Text>
        </View>
      </Page>
    </Document>
  );
}
