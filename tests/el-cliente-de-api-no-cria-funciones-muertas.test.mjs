// GOS-468 · Un tercio del cliente de API no lo llama nadie.
//
// ESTO CORRIGE UN NÚMERO QUE VENGO REPORTANDO. La detectora de rutas sin
// pantalla —`endpoints-sin-pantalla`— mide que el frontend NOMBRE el camino de
// la ruta. Y `api.js` lo nombra: es el cliente de API, su trabajo es nombrar
// cada ruta del servidor.
//
// O sea que una ruta cuyo único rastro en el frontend es una función de
// `api.js` QUE NADIE LLAMA pasa esa detectora como cubierta. La deuda que
// reporté como «1» cuenta solo las rutas que ni siquiera están en `api.js`.
//
// MEDIDO: de 281 funciones del cliente de API, NOVENTA Y CUATRO no tienen un
// solo llamador fuera de `api.js`. Un tercio. Y de las que escriben
// —POST, PATCH, PUT, DELETE— son del orden de sesenta y cuatro: autorizar y
// anular una orden de cargue, anular un tiquete de báscula, cerrar una orden de
// equipo, mitigar una violación de segregación de funciones, archivar y purgar
// un archivo del centro de medios, los países y productos de un cliente, sus
// notas y su línea de tiempo.
//
// POR QUÉ NO LO ACUSO COMO DEFECTO DE UNA: una función sin llamador puede ser
// tres cosas distintas, y mezclarlas es lo que vuelve inútil una lista así.
// Puede ser una pantalla que falta —deuda real—, una función que sobra —que hay
// que borrar, no construirle pantalla— o el cliente de una ruta que otro
// sistema consume. Cuál es cada una se decide una por una, y varias son
// decisión del dueño.
//
// LO QUE SÍ HACE ESTA PRUEBA, Y ES LO ÚNICO HONESTO HOY: fija la lista POR
// NOMBRE para que no crezca. Noventa y cuatro es lo que hay; noventa y cinco
// sería una función nueva escrita sin pantalla, y eso se ve de inmediato.
//
// Va por nombre y no por número, a propósito: un techo deja que una entre
// mientras otra sale, y eso es exactamente lo que esconde el problema.
//
// NO ES UN TRINQUETE QUE NACE ROJO. Nace en verde con su lista, igual que
// `SIN_PANTALLA`. La diferencia con el de los centavos —que exigí que naciera
// en verde SIN lista— es que allá los cuatro sitios se podían cerrar en un
// rato; acá hay noventa y cuatro decisiones, varias del dueño. Esconder eso
// detrás de un rojo permanente sería peor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const RAIZ = 'glv-connect/frontend/src';
const API = path.join(RAIZ, 'api.js');

// Las 94 que hoy no tiene llamador. Cuando una se conecte a una pantalla, sale
// de acá y el número baja. Cuando una se borre por innecesaria, también.
const SIN_LLAMADOR = [
  "addClientCountry",
  "addClientEntityType",
  "addClientNote",
  "addClientProduct",
  "addClientRelationship",
  "addClientTimelineEvent",
  "addEquipmentDowntime",
  "addLaytimeEvent",
  "addOperationDocument",
  "addSof",
  "addVesselDocument",
  "adminCreatePcBreed",
  "adminCreatePcCategory",
  "adminDeleteUser",
  "adminGetRoles",
  "adminUpdatePcCategory",
  "annulLoadingOrder",
  "annulWeightTicket",
  "archiveMedia",
  "assignLogisticsProvider",
  "authorizeLoadingOrder",
  "closeEquipmentOrder",
  "createCatalogDocType",
  "createClientDelivery",
  "createClientOperation",
  "createDispatchSheet",
  "createEquipmentOrder",
  "createExitPass",
  "createGangControl",
  "createLegalEntity",
  "createLoadingOrder",
  "createTruckVisit",
  "createVesselVoyage",
  "createWarehouseMovement",
  "deleteClientNote",
  "deleteMedia",
  "getCatalogCountries",
  "getCatalogDocCategories",
  "getCatalogDocTypes",
  "getCatalogEntityTypes",
  "getCatalogProducts",
  "getClientCountries",
  "getClientEntityTypes",
  "getClientNotes",
  "getClientProducts",
  "getClientRelationships",
  "getClientTimeline",
  "getClientView",
  "getCommercialDoc",
  "getCotizacionLeads",
  "getDimensions",
  "getDispatchSheets",
  "getDoc",
  "getEquipmentOrders",
  "getGangControls",
  "getMediaItem",
  "getPcBreeds",
  "getPcProduct",
  "getPermissions",
  "getSof",
  "getUserEffective",
  "getVeAiProviders",
  "getVessel",
  "getVesselDocuments",
  "getWarehouseMovements",
  "linkEvidenceToCount",
  "mitigateSodViolation",
  "purgeMedia",
  "removeClientCountry",
  "removeClientEntityType",
  "removeClientProduct",
  "removeClientRelationship",
  "restoreMedia",
  "setPositionFunctions",
  "setUserDimensions",
  "setUserFunctions",
  "setUserModules",
  "setUserPosition",
  "simulateSod",
  "updateCargoCalculation",
  "updateCharterParty",
  "updateClientNote",
  "updateClientOperation",
  "updateClientProfile",
  "updateCotizacionEstado",
  "updateLogisticsContainer",
  "updateLogisticsIncident",
  "updateLogisticsMilestone",
  "updateLogisticsOp",
  "updateLogisticsProvider",
  "updateObservationZone",
  // GOS-493 · `updateStatus` SALIÓ DE LA LISTA: ya tiene llamador.
  // La pantalla de la revisión legal del contrato lo usa para activarlo.
  // Llevaba sin llamador porque los contratos nacían «Activo» y nadie
  // necesitaba activarlos nunca — que era justo el defecto que GOS-493
  // cerró. Una función muerta que revive es la señal de que el hueco
  // que la dejó muerta estaba de verdad.
  "updateVessel",
  "updateVesselVoyage",
];

async function archivos(dir) {
  const salida = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...await archivos(p));
    else if (/\.jsx?$/.test(e.name) && p !== API) salida.push(p);
  }
  return salida;
}

async function sinLlamador() {
  const api = await readFile(API, 'utf8');
  // Las claves del objeto `api`: dos espacios de sangría y dos puntos.
  const nombres = [...api.matchAll(/^ {2}([a-zA-Z][a-zA-Z0-9_]*)\s*:/gm)].map(m => m[1]);

  let texto = '';
  for (const f of await archivos(RAIZ)) texto += await readFile(f, 'utf8') + '\n';

  return nombres.filter(n => !new RegExp(`\\b${n}\\b`).test(texto)).sort();
}

test('el cliente de API no cría funciones que nadie llama', async () => {
  const hoy = await sinLlamador();
  const nuevas = hoy.filter(n => !SIN_LLAMADOR.includes(n));
  const conectadas = SIN_LLAMADOR.filter(n => !hoy.includes(n));

  assert.deepEqual(nuevas, [],
    `${nuevas.length} función(es) NUEVAS en api.js sin un solo llamador. Una ` +
    `ruta cuyo único rastro en el frontend es una función que nadie llama pasa ` +
    `la detectora de rutas sin pantalla como cubierta, y no lo está: el ` +
    `usuario no tiene por dónde pedirlo.\n\n` +
    `Si la pantalla viene después, agréguela a SIN_LLAMADOR y diga en el commit ` +
    `qué pantalla falta. Lo que no puede es entrar en silencio.\n\n` +
    `  ${nuevas.join('\n  ')}`);

  assert.deepEqual(conectadas, [],
    `${conectadas.length} función(es) de SIN_LLAMADOR ya tienen llamador —o se ` +
    `borraron—. Quítelas de la lista en este archivo, o la bajada deja de ` +
    `protegerse y el hueco puede volver a abrirse sin que nada avise.\n\n` +
    `  ${conectadas.join('\n  ')}`);
});

test('y la detectora encuentra funciones y llamadores de verdad', async () => {
  // Una lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo varios de esos.
  const api = await readFile(API, 'utf8');
  const nombres = [...api.matchAll(/^ {2}([a-zA-Z][a-zA-Z0-9_]*)\s*:/gm)].map(m => m[1]);
  assert.ok(nombres.length > 200,
    `solo ${nombres.length} funciones en api.js: la expresión dejó de ` +
    `reconocer sus claves y todo saldría como «con llamador».`);

  const archivosVistos = await archivos(RAIZ);
  assert.ok(archivosVistos.length > 60,
    `solo ${archivosVistos.length} archivos: la detectora dejó de encontrar el ` +
    `directorio y TODO saldría como muerto.`);

  // Y una que sabemos viva: si esta saliera como muerta, el barrido no está
  // leyendo los componentes.
  const hoy = await sinLlamador();
  assert.ok(!hoy.includes('updateLifecycle'),
    '`updateLifecycle` salió como muerta y tiene cinco llamadores. El barrido ' +
    'no está leyendo los componentes.');
});

test('la lista no esconde un intercambio', async () => {
  // Un techo numérico deja que una función nueva entre mientras otra sale, y
  // eso es exactamente lo que esconde el problema. La lista va por NOMBRE para
  // que un intercambio se vea como lo que es: una que entra y una que sale.
  assert.equal(new Set(SIN_LLAMADOR).size, SIN_LLAMADOR.length,
    'SIN_LLAMADOR tiene nombres repetidos: el conteo mentiría.');
  assert.ok(SIN_LLAMADOR.length > 0,
    'la lista quedó vacía: si de verdad no hay ninguna función sin llamador, ' +
    'borre esta prueba en vez de dejarla midiendo nada.');
});
