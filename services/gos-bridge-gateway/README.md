# GOS bridge gateway (staging)

Proxy HTTPS mínimo para que Apps Script (externo) alcance el GOS privado de Railway sin exponer el panel.

- Solo `POST /quotes/intake`, `POST /clients/kyc`, `POST /suppliers/intake` y `GET /health`. Todo lo demás: 404 sin llegar a GOS.
- Exige `X-GLV-Bridge-Key` (>= 32 caracteres) y `application/json`; cuerpo máximo 256 KB. No almacena ni valida la clave: la valida GOS.
- Variable única: `GOS_UPSTREAM_URL` (origen privado de GOS, p. ej. `http://gos-pr179-validacion-privada.railway.internal:8080`).
- Desplegar como servicio separado en Railway GLV GOS Staging con dominio público propio. No reutilizar claves de producción.
- Prueba: `node --test tests/gos-bridge-gateway.test.mjs`.
