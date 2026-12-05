# Configuración reproducible de Apps Script para staging GOS

Copia **aislada** del proyecto (hoja, buzón y propietario de prueba). No tocar el proyecto ni la hoja de producción ni cambiar sus webhooks.

## 1. Servicios en Railway GLV GOS Staging
1. `gos-pr179-validacion-privada` (privado): variables propias de staging `JWT_SECRET`, `PII_ENCRYPTION_KEY`, `QUOTE_BRIDGE_SECRET`, `KYC_BRIDGE_SECRET`, `SUPPLIER_BRIDGE_SECRET`, SMTP hacia Mailpit. Generar valores nuevos (`openssl rand -hex 32`); `QUOTE/KYC/SUPPLIER` pueden compartir un valor exclusivo de staging. Nunca copiar claves de producción.
2. `gos-bridge-gateway` (público, HTTPS): raíz `services/gos-bridge-gateway`, Dockerfile incluido, variable `GOS_UPSTREAM_URL=http://gos-pr179-validacion-privada.railway.internal:8080`. Genera dominio público propio. Solo reenvía `POST /quotes/intake`, `/clients/kyc`, `/suppliers/intake`; el resto da 404. El dominio público de GOS/panel NO se crea para el servicio privado.
3. Comprobar: `GET https://<gateway>/health` → 200; `GET https://<gateway>/clients/leads` → 404.

## 2. Propiedades del script (Configuración del proyecto → Propiedades del script)
| Propiedad | Valor |
|---|---|
| `GLV_MODE` | `TEST` |
| `GLV_GOS_BRIDGE` | `ENABLED` |
| `GLV_GOS_ISOLATED` | `YES` |
| `GLV_GOS_URL` | `https://<gateway-staging>` (solo origen, sin ruta) |
| `GLV_GOS_ALLOWED_HOST` | host exacto del gateway (no `glvservicesexp.com`) |
| `GLV_GOS_BRIDGE_SECRET` | clave de staging (≥ 32), solo en propiedades; nunca en el repositorio |
| `GLV_TEST_ORIGIN` | origen local de prueba del formulario |

Autorizar el scope `script.external_request` una vez desde el editor (lo hace la propietaria). `appsscript.json` ya está versionado. En modo TEST el código rechaza hosts `glvservicesexp.com` y solo acepta correos de la propietaria con empresa `PRUEBA TÉCNICA`.

## 3. Ensayo
1. `GOS_GATEWAY_URL=https://<gateway> GLV_GOS_BRIDGE_SECRET=<clave> node tests/e2e/staging-bridge-rehearsal.mjs` (una cotización ficticia + un reintento).
2. Enviar desde el formulario real **una** cotización y **un** alta con datos `PRUEBA TÉCNICA`; revisar hoja (columna Estado GOS = `SENT`), Leads/KYC de staging y Mailpit.
3. Reintento: `retryPendingGOS` desde el editor no debe crear duplicados (receptor idempotente por `retry_id`).
4. Producción: solo con `GLV_MODE=LIVE`, `GLV_GOS_LIVE_APPROVED=YES`, clave propia de producción y aprobación expresa del propietario; una solicitud controlada por flujo.
