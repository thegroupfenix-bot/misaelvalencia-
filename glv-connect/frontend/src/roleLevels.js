// GOS-30 · La tabla de niveles de rol, UNA sola vez.
//
// EL DEFECTO QUE ESTO CIERRA
//
// Había cinco copias pegadas a mano de esta tabla en el frontend
// —CommercialWorkspace, CargoIntelligence, VisualEvidence,
// OperationsLogistics y VesselCharter— y una sexta en el backend, en
// routes/visual-evidence.js, que además tapaba el import de la canónica.
//
// Las seis omitían tres roles: JEFE_OPERACION_TIERRA (55), VETERINARIO (50) y
// ZOOTECNISTA (45). Los tres quedaban en nivel 0, que es menos que un cliente.
//
// Efecto medido con un usuario de rol VETERINARIO y cargo MEDICO_VETERINARIO:
// el menú le mostraba 28 módulos —porque el backend arma el menú con la tabla
// canónica— y los paneles le escondían todos los botones. El veterinario y el
// jefe de patio entraban a los módulos que son precisamente los suyos y los
// veían de solo lectura.
//
// `db/database.js` siembra seis cargos con esos tres roles, así que no era un
// caso hipotético: era la gente que ya existe en el sistema.
//
// POR QUÉ UN ARCHIVO Y NO UNA PETICIÓN AL SERVIDOR
//
// Sería más correcto que el servidor dijera el nivel y el frontend no supiera
// nada de números. Pero eso cambia cada panel y cada pantalla, y el defecto
// está hoy en producción dejando gente sin trabajar. Un solo archivo lo cierra
// ya; la pregunta de si el frontend debería conocer niveles en absoluto queda
// en la cola de trabajo.
//
// LO QUE IMPIDE QUE SE VUELVA A DESINCRONIZAR
//
// `backend/tests/niveles-de-rol.test.js` lee ESTE archivo y lo compara con
// `backend/middleware/rbac.js`, rol por rol. Si alguien agrega un rol en el
// backend y no acá, la prueba se pone roja. Sin esa prueba, un solo archivo
// compartido es solo una copia mejor escondida.
export const ROLE_LEVEL = {
  SUPER_ADMIN: 100,
  CORPORATE_ADMIN: 90,
  CFO: 80,
  DIRECTOR: 75,
  DIRECTIVO: 75,
  COMMERCIAL_MANAGER: 72,
  COMMERCIAL_DIRECTOR: 70,
  COMPLIANCE: 65,
  ACCOUNTING: 60,
  TREASURY: 60,
  AUDIT: 55,
  JEFE_OPERACION_TIERRA: 55,
  TAX_REVIEWER: 50,
  COUNTRY_ACCOUNTANT: 50,
  VETERINARIO: 50,
  ZOOTECNISTA: 45,
  LOGISTICS: 45,
  AGENTE: 40,
  COMMERCIAL_AGENT: 42,
  MEDIA_MANAGER: 35,
  CLIENT: 20,
  SUPPLIER: 20,
};

// Un rol desconocido da 0, igual que en el backend. No es un descuido: un rol
// que el frontend no reconoce tiene que ver lo mínimo, no lo máximo.
export function roleLevel(role) {
  return ROLE_LEVEL[role] || 0;
}
