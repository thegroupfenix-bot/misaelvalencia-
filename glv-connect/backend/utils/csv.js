"use strict";
// ─── GOS-153 · EL ESCRITOR DE CSV, EN UN SOLO SITIO ─────────────────────────
//
// GOS-142 construyó el escape de CSV dentro de `routes/audit.js` para exportar
// la bitácora. Hoy hace falta un segundo archivo —el extracto contable— y la
// salida cómoda era copiar esas veinte líneas.
//
// No se copian. Las dos piezas que el escape resuelve son las que nadie
// recuerda al copiar, y la segunda copia es la que se queda sin ellas:
//
//   LAS COMILLAS Y LAS COMAS. Un dato con comas desalinea el archivo y las
//   columnas dejan de corresponder a sus encabezados, así que el archivo
//   MIENTE sin avisar.
//
//   Y LA CELDA QUE LA HOJA DE CÁLCULO EJECUTA. Una celda que empieza con `=`,
//   `+`, `-` o `@` la ejecuta Excel al abrir el archivo: el extracto se
//   convierte en un vector de ejecución en la máquina de quien lo abre. Se le
//   antepone un apóstrofo, que la hoja entiende como «esto es texto», y el dato
//   no se altera.
//
// Es la octava regla que este repositorio habría tenido en dos copias.

// El BOM, para que Excel reconozca UTF-8. Sin él, los nombres con tilde salen
// partidos y quien recibe el archivo ve «Rodrï¿½guez».
const BOM = "﻿";

function celda(valor) {
  if (valor === null || valor === undefined) return "";
  let t = String(valor);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
}

// Arma el archivo entero. `columnas` es la lista de claves y `filas` los
// objetos; el aviso final, si lo hay, va como una fila suelta —es donde lo
// busca quien abre el archivo al final—.
function archivo(columnas, filas, { aviso = null } = {}) {
  const lineas = [columnas.join(",")];
  for (const f of filas) lineas.push(columnas.map(c => celda(f[c])).join(","));
  if (aviso) lineas.push(celda(aviso));
  // CRLF: es el fin de línea que esperan las hojas de cálculo de escritorio.
  return BOM + lineas.join("\r\n") + "\r\n";
}

// Las cabeceras de una descarga, en un sitio: un `Content-Type` sin
// `Content-Disposition` abre el archivo en el navegador en vez de bajarlo.
function cabeceras(res, nombre) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${nombre}"`);
}

module.exports = { BOM, celda, archivo, cabeceras };
