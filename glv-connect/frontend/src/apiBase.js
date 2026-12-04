// Base de la API. VITE_API_URL vacío o ausente = mismo origen (""); definido = despliegue separado.
// Se usa `??` + trim en lugar de `||`: un valor vacío NO debe caer al host antiguo.
const LEGACY_HOST = "https://misaelvalencia-production.up.railway.app";
export function resolveApiBase(raw, legacy = LEGACY_HOST) {
  if (raw === undefined || raw === null) return legacy;
  return String(raw).trim().replace(/\/+$/, "");
}
export const API_BASE = resolveApiBase(import.meta.env?.VITE_API_URL);
