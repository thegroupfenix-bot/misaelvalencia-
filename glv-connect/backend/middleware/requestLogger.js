"use strict";
const crypto = require("crypto");

// GOS-262 · Acá había un `SENSITIVE_HEADERS` con los seis encabezados que
// «nunca deben aparecer en los registros», y NINGUNA línea de este archivo lo
// leía. Una constante con ese nombre, en un registrador, dentro de un archivo
// que no filtra nada, no protege: enseña confianza falsa. Quien añada el
// registro de encabezados más adelante va a dar por hecho que el filtro corre.
//
// La regla sigue siendo la misma y es más fuerte así: este registrador no toca
// los encabezados, ni el cuerpo, ni la cadena de consulta —`req.path` la
// excluye—. Lo que la hace cumplir no es una lista sin leer, es la prueba de
// `tests/registro-de-peticiones.test.js`, que manda un Authorization, una
// cookie y un token en la consulta y afirma que ninguno sale en la línea.

/**
 * Structured request logger.
 *
 * Emits one JSON line per request to stdout. Fields: timestamp, request_id,
 * method, route, status, duration_ms, user_id.
 *
 * Never logs: passwords, JWT, Authorization header, PII (KYC, documents body),
 * or any request/response body content.
 */
function requestLogger(req, res, next) {
  const requestId = crypto.randomBytes(8).toString("hex");
  const startMs   = Date.now();

  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  res.on("finish", () => {
    const duration = Date.now() - startMs;
    const entry = {
      ts:          new Date().toISOString(),
      request_id:  requestId,
      method:      req.method,
      route:       req.path,
      status:      res.statusCode,
      duration_ms: duration,
      user_id:     req.user?.id ?? null,
      // GOS-262 · De qué empresa venía. Tres empresas comparten el proceso, y
      // sin este campo un registro de 10.000 líneas no permite saber a cuál
      // de las tres se le cayó algo.
      org_id:      req.user?.organization_id ?? null,
    };
    // Use process.stdout.write for structured log — avoids console formatting overhead
    process.stdout.write(JSON.stringify(entry) + "\n");
  });

  next();
}

module.exports = { requestLogger };
