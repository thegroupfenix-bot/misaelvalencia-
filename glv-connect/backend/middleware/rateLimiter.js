"use strict";

/**
 * Simple in-memory sliding-window rate limiter.
 * Uses Map<ip, timestamp[]> — no external packages required.
 *
 * rateLimit(windowMs, maxRequests) → Express middleware
 */

/**
 * @param {number} windowMs   - sliding window duration in milliseconds
 * @param {number} maxRequests - max requests allowed in that window
 * @returns {import('express').RequestHandler}
 */
function rateLimit(windowMs, maxRequests) {
  /** @type {Map<string, number[]>} */
  const store = new Map();

  return function rateLimitMiddleware(req, res, next) {
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const windowStart = now - windowMs;

    // Periodically clean up stale entries (0.1% of requests)
    if (Math.random() < 0.001) {
      for (const [key, timestamps] of store.entries()) {
        const fresh = timestamps.filter(t => t > windowStart);
        if (fresh.length === 0) {
          store.delete(key);
        } else {
          store.set(key, fresh);
        }
      }
    }

    // Get or create timestamp list for this IP
    const timestamps = store.get(ip) || [];
    // Remove timestamps outside the current window
    const fresh = timestamps.filter(t => t > windowStart);

    if (fresh.length >= maxRequests) {
      // Find the oldest timestamp to compute retry-after
      const oldest = fresh[0];
      const retry_after_ms = oldest + windowMs - now;
      return res.status(429).json({
        error: "Demasiadas solicitudes. Intenta más tarde.",
        retry_after_ms: Math.max(0, retry_after_ms),
      });
    }

    fresh.push(now);
    store.set(ip, fresh);
    next();
  };
}

// Pre-built limiter instances for common use cases
// The global limiter is deliberately permissive. Endpoint limits protect the
// abuse-prone actions without making a normal operational session fail when a
// dashboard loads several modules at once.
const apiLimiter    = rateLimit(60 * 1000, 500);  // 500 req/min/IP
const uploadLimiter = rateLimit(60 * 1000, 10);   // 10 req/min
const adminLimiter  = rateLimit(60 * 1000, 30);   // 30 req/min
const authLimiter   = rateLimit(15 * 60 * 1000, 5); // password recovery actions

// ─── GOS-260 · EL LÍMITE DE «USAR» EL ENLACE NO ES EL DE «PEDIRLO» ──────────
//
// `authLimiter` —5 cada 15 minutos— es el de PEDIR un enlace de
// restablecimiento, y ahí 5 es correcto: el vector de abuso es mandarle correos
// a alguien, y nadie necesita pedir el enlace seis veces.
//
// `POST /auth/reset-password` no tenía ninguno propio, y mi primera versión le
// puso el mismo que a su hermana «por simetría». La suite me lo tumbó: una
// prueba que hace siete intentos seguidos de restablecer —tokens vencidos,
// contraseñas cortas— empezó a recibir 429 en el sexto.
//
// Y la prueba tenía razón sobre algo real: VARIAS PERSONAS COMPARTEN UNA IP
// detrás del enrutador de una oficina. Con 5 por IP, tres personas
// restableciendo su contraseña en la misma media hora, cada una equivocándose
// una vez, bloquean a la cuarta. Eso es costo de disponibilidad por nada.
//
// El límite se dimensiona por la AMENAZA, no por simetría. La amenaza es
// probar tokens en masa; el token es de 32 bytes al azar, así que adivinarlo
// exige un número astronómico de intentos y 60 cada 15 minutos lo hace
// imposible igual que 5. Lo que 60 no hace es estorbarle a una oficina.
const resetLimiter  = rateLimit(15 * 60 * 1000, 60);

module.exports = { rateLimit, apiLimiter, uploadLimiter, adminLimiter, authLimiter,
                   resetLimiter };
