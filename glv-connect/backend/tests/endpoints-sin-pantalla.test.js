"use strict";
// GOS-54 · Trinquete: los endpoints de escritura sin pantalla no aumentan.
//
// EL DEFECTO QUE ESTO MIDE (§9 y §12 del auditor divergente)
//
// 61 de los 297 endpoints de ESCRITURA del sistema no los llama ninguna
// pantalla. O sea: hay lógica construida, guardada y probada a la que un
// usuario no puede llegar.
//
// No todos son defectos iguales. Un `POST /backup/...` lo puede llamar una
// tarea y no una pantalla. Pero varios sí lo son, y el peor es el motor de
// documentos comerciales:
//
//   POST /finance/legal-entities
//   POST /finance/commercial-documents
//   POST /finance/commercial-documents/:id/issue
//   POST /finance/commercial-documents/:id/cancel
//
// Validación de línea, pesos, monedas, emisión y anulación, ejercitado a fondo
// por `tests/func2-captura-cruzada.test.js`, y no se puede llegar desde la
// aplicación. La excepción de `FinanceView` en
// `tests/paneles-con-acciones.test.js` decía que «los documentos comerciales se
// crean desde el motor comercial, que es otro panel», y eso ERA FALSO: `grep`
// de `commercial-document` sobre todo el frontend da cero.
//
// Un motivo equivocado en una lista de excepciones no la hace crecer: la hace
// MENTIR, y nadie la revisa porque parece justificada.
//
// CINCO DE LOS 61 LOS AGREGUÉ YO, Y HAY QUE DECIRLO
//
// En los commits de hoy construí rutas que cierran defectos reales del lado del
// servidor y que todavía no tienen pantalla:
//
//   POST /access/organizaciones              crear una empresa del grupo
//   POST /access/organizaciones/:id/modulos  asignarle módulos
//   POST /management/audit-items/:id/evaluate  responder la lista de verificación
//   POST /sst/incidents/:id/furat            registrar el reporte a la ARL
//
// Están probadas y funcionan por HTTP, y el dueño no las puede usar desde la
// aplicación hasta que alguien les haga la pantalla. Absorberlas en un
// trinquete sin nombrarlas sería esconder una limitación de mi propio trabajo.
//
// POR QUÉ UN TRINQUETE Y NO UNA PROHIBICIÓN
//
// Prohibir endpoints sin pantalla rompería el trabajo normal: el backend se
// construye antes que el frontend, y exigir las dos mitades en el mismo commit
// obliga a commits enormes. Lo que sí se puede exigir es que el número NO SUBA
// sin que alguien lo diga, que es la disciplina que el trinquete de deuda de
// alcance heredado ya demostró: me hizo escribir mejor código cuatro veces.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const FRONT = path.join(RAIZ, "..", "frontend", "src");

// Medido el 2026-12-08. Si baja, se actualiza el número —y la bajada queda
// protegida—. Si sube, alguien agregó lógica a la que no se puede llegar.
//
// 61 -> 63 en GOS-55, y el trinquete me cazó a MÍ un commit después de
// construirlo. Las dos nuevas son:
//
//   PATCH /sst/incidents/:id/finding          ligar el accidente a su hallazgo
//   PATCH /sst/inspection-items/:id/finding   lo mismo para un ítem de inspección
//
// Cierran un defecto real —la acción correctiva de un accidente no tenía
// responsable ni plazo porque `finding_id` no lo escribía nadie— y no tienen
// pantalla. Subir el número es el procedimiento que este archivo manda, y
// decir cuáles son es la mitad que importa: un trinquete que se sube en
// silencio es un trinquete que no sirve.
// El recorrido del número, que es el registro de qué pantallas se hicieron:
//
//   61  GOS-54  se mide por primera vez
//   63  GOS-55  dos rutas nuevas sin pantalla, nombradas en el commit
//   59  GOS-57  pantalla del motor de documentos comerciales (4)
//   54  GOS-58  pendientes de SST y lista de verificación de auditoría (5)
//   52  GOS-60  empresas del grupo y asignación de módulos (2)
//   50  GOS-144 pantalla de respaldos (5 endpoints, y uno recién agregado)
//
// Bajar el número es lo que protege la bajada: si no se baja, la deuda puede
// volver a crecer hasta el viejo tope sin que nada falle.
//
// GOS-144 · ESTE TRINQUETE ME CORRIGIÓ UNA SALIDA CÓMODA
//
// Agregué `POST /backup/rehearse` y la deuda subió a 53. La salida cómoda era
// subirle el tope y escribir «falta la pantalla» en el commit, que es
// exactamente lo que este archivo permite y para lo que NO debería usarse
// cuando la pantalla se puede hacer.
//
// El módulo de respaldos tenía CINCO endpoints y ninguna pantalla: correr,
// listar, estadísticas, borrar y ensayar. Todo solo con `curl`. Y un respaldo
// que solo se comprueba desde una terminal es un respaldo que nadie comprueba,
// justo ahora que es la única red porque la base es efímera.
//
// Construir la pantalla bajó la deuda de 52 a 50 en vez de subirla a 53.
// ─── GOS-160 · El trinquete pasa de NÚMERO a LISTA ──────────────────────────
//
// POR QUÉ. Un techo numérico deja entrar una violación NUEVA gratis el día que
// se cierra otra: cincuenta menos uno más uno sigue siendo cincuenta, y nada
// avisa. Es la misma corrección que este sistema ya le hizo a la lista de
// series consecutivas, a la de funciones sin ruta, a la de tablas saltadas por
// la detectora de campos y a la de respuestas dentro de una transacción.
//
// Con la lista por nombre, cerrar uno y abrir otro SE VE: el que se cerró sobra
// y el nuevo falta.
//
// GOS-185 la dejó en CERO. Arrancó en 50 hace veinte ciclos, y por el camino
// la cuenta se corrigió tres veces hacia arriba porque yo la había inflado o
// porque el contador no veía algo: siete endpoints que no deben tener
// pantalla, dos puentes con llave compartida, y cuatro rutas de adjuntos que
// un comentario daba por cubiertas.
//
// CERO NO QUIERE DECIR QUE TODO ESTÉ ALCANZABLE. Este contador mide endpoints
// de ESCRITURA sin pantalla. No mide los GET —gobernanza estuvo entero sin
// pantalla y no lo dijo— ni los endpoints que nadie puede alcanzar —aprobar
// una versión de documento era inalcanzable porque nada creaba versiones—. Las
// dos limitaciones están escritas en los ciclos que las encontraron, y la lista
// vacía no las cierra.
//
// GOS-184 la bajó a 1 con la pantalla del PERFIL DE IMÁGENES de cada
// producto. Y el defecto de verdad no era la pantalla: el servidor comprobaba
// la imagen PRINCIPAL por dos lados y a la galería y a la imagen de marca no
// les comprobaba nada, así que la galería de ganado admitía una foto de
// ovejas y el número de un activo borrado.
//
// GOS-183 la bajó a 2, y el hallazgo fue más grande que la pantalla: NADA en
// el sistema insertaba una versión de documento. La tabla existía, la
// aprobación existía con su regla de que quien redacta no aprueba, y la
// consulta de «cuál es la vigente» existía — y nunca podía haber una versión
// que aprobar. Una pantalla para ese botón habría sido un botón para algo que
// no puede pasar.
//
// Este contador no podía verlo: mide endpoints sin pantalla, no endpoints que
// nadie puede alcanzar. Queda anotado como límite.
//
// GOS-182 la bajó a 3 con la pantalla de GOBERNANZA: escalar las tareas
// vencidas y registrar un conector con un proveedor. De paso dejó de estar
// invisible todo lo que el módulo ya leía —vigilancia de tareas, dueños de
// cada módulo, conectores—, porque NINGUNA línea del frontend llamaba a este
// módulo y este contador no lo decía: solo mira verbos de escritura.
//
// Esa limitación es deliberada —un GET sin pantalla es peso muerto, no una
// promesa incumplida— pero tiene una consecuencia que conviene tener escrita:
// un módulo entero de solo lectura puede quedar sin pantalla sin que nada
// avise.
//
// GOS-181 la bajó a 5: las fotos de las actas de recibo y de las remisiones ya
// se pueden subir Y VER. La lectura se montó en el mismo ayudante que monta la
// subida, así que los cuatro módulos la tienen y uno nuevo la hereda.
//
// GOS-180 la dejó en 7, y la SUBIDA es la noticia: dejó de contar los
// comentarios del frontend como pantalla. Cada pantalla que escribí abre con
// un bloque «QUÉ CUBRE» que lista sus rutas, así que el trinquete daba por
// cubierta una ruta porque yo había escrito su nombre en un comentario.
//
// Al quitar los comentarios surgieron SOLO las cuatro rutas de adjuntos: el
// resto del avance aguanta. Dos quedaron cerradas con la pantalla nueva y dos
// quedan anotadas arriba con su motivo.
//
// Bajó a 5 en GOS-179 con la pantalla de CONDICIONES COMERCIALES por tipo de
// operación: el margen que bloquea, el anticipo, la forma de pago y el
// momento. Es el espacio que el dueño pidió por escrito y que solo se podía
// usar por API.
//
// Bajó a 7 en GOS-178 con la pantalla de MANTENIMIENTO DE FIRMAS —vencer las
// solicitudes sin respuesta, y preguntar si un documento cambió después de
// firmarse—. Las dos son tareas de mantenimiento que el servidor autoriza por
// NIVEL y no por permiso de módulo, y ninguna tenía camino.
//
// Primero bajó a 9 en el mismo GOS-178, otra vez corrigiendo la cuenta y no cerrando nada: los
// dos endpoints de alta por PUENTE —el KYC de clientes y el intake de
// proveedores— nunca debieron contarse como pantallas que faltan. Se
// autentican con una clave compartida, no con una sesión, así que su pantalla
// tendría que llevar el secreto del puente en el navegador.
//
// Van tres veces que mi cuenta estaba inflada. El patrón es siempre el mismo:
// conté endpoints sin mirar CÓMO se autentican.
//
// Bajó a 11 en GOS-176 con la vista previa de la FACTURA ELECTRÓNICA, que
// tenía el mismo defecto que la del documento soporte y uno más: la ruta
// tampoco pasaba la moneda, así que redondeaba con la convención del peso.
//
// Bajó a 12 en GOS-175 con la vista previa del SOPORTE DE COMPRA, que es por
// donde el dueño pidió empezar los módulos contables. Y no era solo una
// pantalla que faltaba: la previa devolvía el total ANTES de retención, o sea
// que con retención mostraba más de lo que se iba a emitir.
//
// Bajó a 13 en GOS-174 con la pantalla de AGRO —precio por presentación y
// chequeo de especificaciones—, las dos herramientas que el módulo tenía
// calculando sin que nadie las pudiera usar.
//
// Y la cifra del ciclo anterior estaba mal otra vez, aunque las listas no:
// los deliberados son SIETE, no seis, así que la deuda real de GOS-173 era 15
// y no 16. Los tres de registro son tres. La cuenta sale de contar estas dos
// listas, nunca de restar de memoria.
//
// Bajó a 15 en GOS-173, por dos vías distintas que conviene no confundir:
//
//  · SEIS endpoints salieron a `SIN_PANTALLA_A_PROPOSITO`, porque no deben
//    tener pantalla. No se cerró nada: se corrigió la cuenta, que estaba
//    inflada.
//  · DOS se cerraron de verdad con la pantalla del ALCANCE DE DATOS —conceder
//    y revocar qué datos ve cada persona—, que es la gemela de la de
//    autoridad.
//
// Antes bajó de 27 a 24 al construir la pantalla de EXPORTACIÓN DE CARNE (GOS-172),
// que cubrió tres: cargar el certificado del lote, verificar el embarque y
// liberarlo. La liberación contesta «no» por DOS razones distintas —falta un
// papel, o lo certificó quien quiere liberarlo— y la pantalla las separa.
//
// Antes bajó de 30 a 27 al construir la pantalla de la TORRE DE CONTROL (GOS-171),
// que cubrió tres: el flete contra el mínimo oficial —sin el cual el registro
// no expide manifiesto—, el plazo legal de una novedad, y encolar el reporte
// al RNDC. Dos de los tres contestan con código de error cuando la respuesta
// es «no», y esa respuesta trae la cifra.
//
// Antes bajó de 34 a 30 al construir la pantalla de GANADERÍA (GOS-170), que cubrió
// cuatro: densidad de carga, plan de viaje con descansos, alistamiento del
// vehículo y el dictamen de aptitud del veterinario. Los tres primeros son
// cálculos previos al cargue; el cuarto se guarda y de él depende que el lote
// salga.
//
// Antes bajó de 38 a 34 al construir la pantalla de AUTORIDAD (GOS-169), que cubrió
// cuatro: conceder con su techo de dinero, revocar, delegar un turno y barrer
// las vencidas. Es el módulo que decide QUIÉN PUEDE APROBAR QUÉ, y hasta ahora
// el techo de quien aprueba un pago se ponía con una llamada que nadie veía.
//
// Antes bajó de 42 a 38 al construir la pantalla de tarifas (GOS-163), que cubrió
// cuatro: calcular sin guardar, liquidar, aprobar la liquidación y comparar
// muelles. Es el módulo donde la deuda costaba PLATA: el cálculo existía y no
// se podía ejecutar, así que el número salía de una hoja por fuera del sistema.
//
// Antes bajó de 50 a 42 al construir la pantalla de SST (GOS-160), que cubrió ocho:
// matriz de peligros, inspecciones, el hallazgo de un no conforme, dotación,
// exámenes médicos, abrir la autoevaluación, calificar sus estándares y dar por
// ejecutada una actividad del plan anual.
//
// `POST /sst/sign` SIGUE EN LA LISTA a propósito, y no es un olvido: firmar ya
// tiene pantalla por `POST /firmas/firmar`, y esta ruta es un camino duplicado
// que se conserva porque no sé quién la llama. Está explicado en
// `docs/COLA_DE_TRABAJO.md`, GOS-158. Un duplicado y un hueco se ven iguales
// desde acá: el trinquete cuenta rutas, no sabe de intenciones.
// ─── GOS-173 · ENDPOINTS QUE NO DEBEN TENER PANTALLA ────────────────────────
//
// POR QUÉ ESTA SEGUNDA LISTA
//
// El trinquete contaba como «deuda de pantalla» seis endpoints que NO deben
// tener una, y con eso la cifra que vengo reportando estaba inflada: dije «24
// pantallas faltantes» cuando las que de verdad faltan son dieciocho.
//
// Un hueco y una decisión se ven iguales desde acá —el trinquete cuenta rutas,
// no sabe de intenciones— así que la intención hay que escribirla. Y escribirla
// UNA POR UNA, con su motivo: una lista de excepciones sin motivos es la que
// nadie revisa y donde el próximo mete lo que le estorba.
//
// LA REGLA: cada endpoint sin pantalla está en EXACTAMENTE UNA de las dos
// listas. Hay una prueba de eso, así que no se puede agregar a las dos ni
// olvidar en ninguna.
const SIN_PANTALLA_A_PROPOSITO = {
  // ─── Los tres del registro público ──────────────────────────────────────
  //
  // `routes/registration.js` no tiene UNA sola llamada a `authenticate`: es el
  // alta pública con código al correo, la pantalla de antes de entrar. La
  // aplicación autenticada no puede tener un botón para pedir el código de
  // registro de alguien que todavía no es usuario.
  "POST /registration/request-code":
    "Alta pública: el visitante pide su código antes de ser usuario.",
  "POST /registration/resend-code":
    "Alta pública: reenvío del código, antes de entrar al sistema.",
  "POST /registration/verify-code":
    "Alta pública: verificación del código, antes de entrar al sistema.",

  // ─── Los dos del portal web ─────────────────────────────────────────────
  "POST /cotizacion/request":
    "Formulario público del sitio web. Su propio comentario lo dice: " +
    "«public, no auth». La pantalla está afuera, no en la aplicación.",
  "POST /quotes/intake":
    "Puente del sitio web, autenticado con una clave compartida " +
    "(X-GLV-Bridge-Key) y no con una sesión de persona. Lo llama el sitio, " +
    "no alguien con un ratón.",

  // Los otros dos puentes, que yo tenía contados como deuda. Son la misma cosa
  // que el de arriba y los encontré buscando CÓMO se autentica cada endpoint
  // antes de construirle pantalla, en vez de darlo por sentado: los tres pasan
  // por `bridgeAuth` / `kycBridgeAuth` y ninguno acepta una sesión de persona.
  //
  // Una pantalla para estos sería una pantalla que no puede funcionar: el
  // navegador de un empleado no tiene la clave compartida, y ponerla ahí para
  // que la tuviera sería publicar el secreto del puente en el frontend.
  "POST /clients/kyc":
    "Puente del formulario web de alta de clientes (Apps Script), autenticado " +
    "con X-GLV-Bridge-Key contra KYC_BRIDGE_SECRET y comparado en tiempo " +
    "constante. Sin secreto configurado responde 401 antes de leer la base.",

  "POST /suppliers/intake":
    "Puente del formulario web de alta de proveedores, con la misma clave " +
    "compartida y el mismo límite de tasa. Lo llama el sitio, no una persona " +
    "con sesión: una pantalla tendría que llevar el secreto en el navegador.",

  // ─── El duplicado ───────────────────────────────────────────────────────
  "POST /sst/sign":
    "Camino DUPLICADO de POST /firmas/firmar, que sí tiene pantalla. Se " +
    "conserva porque no se sabe quién lo llama, y desde GOS-158 no tiene " +
    "regla propia que pueda desincronizarse. Ver docs/COLA_DE_TRABAJO.md.",

  // ─── Lo que no está implementado ────────────────────────────────────────
  //
  // Devuelve 501 con las instrucciones para restaurar A MANO: bajar el
  // archivo, descomprimirlo, detener la aplicación, reemplazar la base y
  // volver a arrancar. Un botón para esto sería un botón que SIEMPRE falla, y
  // eso es peor que no tenerlo: enseña que los botones mienten.
  //
  // Y la restauración de verdad no debería ser un botón de la aplicación que
  // corre sobre la base que se va a reemplazar. Lo que sí tiene pantalla es el
  // ENSAYO de restauración, que comprueba que el respaldo sirve sin tocar nada.
  "POST /backup/restore/:encodedKey":
    "No implementado: contesta 501 con las instrucciones manuales. El ENSAYO " +
    "de restauración sí tiene pantalla, y es el que se puede correr sin riesgo.",
};

// ─── GOS-199 · LOS ONCE QUE EL BARRIDO CONTABA COMO CUBIERTOS ───────────────
//
// Esta lista estaba en CERO y no porque no hubiera deuda: el barrido medía cada
// endpoint por el trozo estático de su ruta, y doce pasaban porque OTRA pantalla
// del mismo módulo contenía ese trozo. El motivo largo, y cómo lo medí, está
// junto al cambio en `escriturasSinPantalla()`.
//
// O sea: la lista no creció porque alguien agregara lógica inalcanzable. Creció
// porque el detector dejó de darla por cubierta. Los doce llevaban ahí desde el
// día en que se construyeron, y el que más pesaba —la bitácora de bienestar— lo
// había construido yo en GOS-187 creyendo que la pantalla de ganadería lo
// cubría. Ése se cerró en este mismo ciclo y por eso no está acá.
//
// COMPROBADOS A MANO, UNO POR UNO: busqué cada segmento final en todo el
// frontend —`/result`, `/number`, `/files`, `/checklist`, `/record`,
// `/receipts`, `/currency`, `/provider-response`, `/investigate`, `/coverage`,
// `/active`— y ninguno aparece ni una vez. No es una lista que el detector
// propuso y yo copié.
// ─── GOS-451 · LA TERCERA LISTA: PANTALLA QUE EXISTE Y EL BARRIDO NO VE ─────
//
// CORRIJO UN NÚMERO QUE REPORTÉ COMO HECHO. En GOS-448 apreté el barrido, me
// dio quince, comprobé DOS a mano y reporté las quince como deuda real. Cuatro
// NO lo eran, y eran justamente las que presenté como las más graves: dije que
// los cuatro anticipos eran «plata registrada que no se puede contabilizar».
//
// Es falso. `Contabilidad.jsx` tiene un componente genérico —
// `SinAsentarGenerico`— que recibe la ruta en una propiedad y arma la llamada:
//
//     1938:  apiFetch(`${rutaPost}/${d.id}/post`, …)      ← la cola
//     1960:  rutaPost="/accounting/client-advances"        ← el prefijo
//
// Veintidós líneas separan el prefijo de la cola, y mi ventana de cercanía mide
// sesenta caracteres. El botón «Contabilizar» existe y funciona para los cuatro.
//
// POR QUÉ NO AGRANDO LA VENTANA: el prefijo puede estar en cualquier parte —en
// otro archivo, en un arreglo de configuración, calculado—. Una ventana que
// alcance este caso alcanza también a cualquier ruta que comparta prefijo con
// otra, y entonces el barrido vuelve a la ceguera de GOS-448, que es de donde
// venimos. La proximidad de texto NO PUEDE ver una URL armada por propiedades,
// y fingir que sí es peor que decirlo.
//
// POR QUÉ NO ES UNA EXENCIÓN A SECAS: una lista de «esto está cubierto, créame»
// se pudre el día que alguien borra el componente. Por eso lleva TESTIGO: una
// prueba afirma que el componente sigue existiendo, que sigue armando la cola
// `/post`, y que las cuatro propiedades siguen nombrando estas cuatro rutas. Si
// cualquiera de esas tres cosas desaparece, la exención deja de valer y la
// prueba se pone roja.
const CIEGO_A_LA_RUTA_ARMADA = {
  "POST /accounting/advance-applications/:id/post":
    "Contabilidad.jsx arma la URL con `${rutaPost}/${d.id}/post` en el " +
    "componente SinAsentarGenerico; el prefijo llega por propiedad. Botón " +
    "«Contabilizar» verificado. Lo vigila la prueba del testigo.",
  "POST /accounting/advance-settlements/:id/post":
    "Contabilidad.jsx arma la URL con `${rutaPost}/${d.id}/post` en el " +
    "componente SinAsentarGenerico; el prefijo llega por propiedad. Botón " +
    "«Contabilizar» verificado. Lo vigila la prueba del testigo.",
  "POST /accounting/client-advances/:id/post":
    "Contabilidad.jsx arma la URL con `${rutaPost}/${d.id}/post` en el " +
    "componente SinAsentarGenerico; el prefijo llega por propiedad. Botón " +
    "«Contabilizar» verificado. Lo vigila la prueba del testigo.",
  "POST /accounting/freight-advances/:id/post":
    "Contabilidad.jsx arma la URL con `${rutaPost}/${d.id}/post` en el " +
    "componente SinAsentarGenerico; el prefijo llega por propiedad. Botón " +
    "«Contabilizar» verificado. Lo vigila la prueba del testigo.",
};

const SIN_PANTALLA = [
  // ─── GOS-448 · QUINCE QUE EL BARRIDO NO VEÍA, Y POR QUÉ ────────────────
  //
  // Hasta hoy esta deuda decía CERO rutas de escritura sin pantalla, y era
  // falso. El barrido exigía que cada segmento de la cola apareciera en el
  // frontend SUELTO, en cualquier parte, así que una ruta quedaba cubierta por
  // coincidencia de pedazos de camino que viven en otro módulo.
  //
  // Medido: `POST /tariffs/:id/items` pasaba porque `/tariffs` está —la
  // pantalla simula y liquida— y `/items` también, por `/procurement/items` y
  // `/management/audits/:id/items`. Ninguna pantalla crea una tarifa.
  //
  // Con la cola exigida CERCA del prefijo aparecieron estas quince. Comprobé
  // dos a mano, buscando directo en el frontend: NINGUNA pantalla anula un
  // comprobante contable, y NINGUNA cierra ni cancela un permiso de trabajo.
  //
  // Van en la deuda y no en las exentas: son trabajo pendiente, no decisiones.
  // Lo que cada una deja sin poder hacerse está escrito al lado.

  // GOS-450 cerró `PATCH /accounting/vouchers/:id/void`, y de paso corrigió lo
  // que yo había escrito acá: decía «un asiento equivocado queda en el libro
  // para siempre», y ERA FALSO. La pantalla contable sí tiene «Reversar», así
  // que un comprobante CONTABILIZADO se corrige por el camino correcto —el
  // original queda y la reversión también—.
  //
  // Lo que de verdad faltaba es más chico y era real: un BORRADOR tecleado mal
  // no se podía descartar, y un borrador que nadie puede descartar termina
  // contabilizado por alguien «para limpiar la lista», que es peor.

  // GOS-451 · Acá estaban los cuatro «post» de anticipos, con el motivo «el
  // anticipo se registra y no se puede contabilizar desde ninguna pantalla».
  // ERA FALSO y lo reporté como el hueco más grave de los quince. Sí se puede:
  // el botón existe y lo arma un componente genérico que mi ventana de cercanía
  // no alcanza a ver. Están en `CIEGO_A_LA_RUTA_ARMADA`, con testigo.
  //
  // La lección no es sobre anticipos: comprobé 2 de 15 a mano y reporté las 15
  // como medidas. De 15, 4 eran falsas, así que la deuda real era 11 —y hoy,
  // con tres cerradas desde entonces, son 8—.

  // GOS-453 · Acá estaban «sustentar» y «presentar» una solicitud de autoridad,
  // y se cerraron: el expediente tiene ahora el formulario de soporte y el botón
  // de enviar, los dos solo sobre un BORRADOR.
  //
  // Y buscarles pantalla destapó el defecto que de verdad pesaba: la ORDEN DE
  // SERVICIO creaba su solicitud y no la enviaba, así que el control de techo de
  // gasto no le llegaba a nadie. Está cerrado en GOS-453 y medido por conducta.
  //
  // El soporte va ARRIBA del envío en la pantalla a propósito: una solicitud
  // externa no se puede enviar sin al menos uno, y con el envío primero el
  // usuario pulsaría, le saldría SOPORTE_REQUERIDO, y recién ahí vería dónde
  // cargarlo.

  // GOS-459 · Acá estaba «el estado de un catálogo de credenciales», y se
  // cerró: la pantalla de credenciales tiene ahora su tarjeta de
  // administración, con «volver oficial», «retirar» y «reactivar».
  //
  // Lo que estaba pasando: la pantalla YA dejaba agregar un tipo al menú y
  // decía «agregado como PROPUESTO». Nada podía volverlo oficial, así que todo
  // tipo nuevo se quedaba propuesto para siempre y el desplegable de registrar
  // una credencial se iba llenando de «· propuesto».
  //
  // Y construirlo destapó una trampa que había que cerrar ANTES de poner el
  // botón: `GET /credentials/catalogs` devolvía solo ACTIVO y PROPUESTO —lo
  // correcto para un desplegable de registro—, así que retirar por error sacaba
  // el tipo de la única lista que había y no quedaba forma de pedir que lo
  // reactivaran. Un botón irreversible por un descuido de la lectura, y no por
  // una decisión, es peor que no tener botón. Entró `?retirados=1`, que solo
  // pide la tarjeta de administración.

  // GOS-457 · Acá estaba «acusar recibo de un documento emitido», y se cerró:
  // el listado de soportes abre ahora su DISTRIBUCIÓN —a qué áreas se repartió—
  // y cada área sin acusar tiene su botón.
  //
  // Eran DOS rutas sin pantalla y solo una figuraba acá. La otra,
  // `GET /doc-support/issuances/:id`, es la que trae las distribuciones, y este
  // barrido no mide las de LECTURA. Sin ella no había dónde ver las áreas, así
  // que el botón de acuse no tenía dónde vivir: por eso cerrar una exigió la
  // otra.
  //
  // Lo que estaba pasando: toda distribución se quedaba en PENDIENTE para
  // siempre, y la pregunta «¿portería recibió el pase de salida?» no tenía
  // respuesta en el sistema aunque el sistema supiera responderla.

  // GOS-458 · Acá estaba «la plantilla de documento POR EMPRESA», y se cerró.
  //
  // Era la peor forma de este defecto: el panel de soportes YA detectaba las
  // plantillas cuya base legal es de otro país —GLV emite en tres países y una
  // norma colombiana no respalda un documento brasileño— y el aviso decía,
  // literal, «registre la plantilla de esta empresa con su propia base legal
  // antes de usar estos soportes como respaldo ante una autoridad».
  //
  // No había cómo. Un aviso que le manda al usuario hacer algo que el sistema
  // no le deja hacer es peor que no avisar: lo deja creyendo que no entendió la
  // instrucción. El formulario va en ese mismo aviso, en la fila de la
  // plantilla que lo provocó.

  // GOS-452 · Acá estaba «anular una firma», y se cerró: la tarjeta de firma
  // de `Firmas.jsx` tiene ahora el botón, con motivo obligatorio.
  //
  // El hueco destapó algo peor que el hueco. El router de firmas tiene
  // `router.use(authenticate)` y nada más —`guard(...)` es un atrapador de
  // excepciones, no una guarda de permisos—, así que CUALQUIER usuario con
  // sesión podía anular CUALQUIER firma. Medido: un usuario de logística sin
  // facultad anuló la firma del jefe y el sistema respondió 200.
  //
  // Ir a construir el botón es lo que lo encontró. La deuda de rutas sin
  // pantalla no es solo trabajo pendiente: cada una es una función que nadie
  // ha mirado desde que se escribió.

  // Vincular un documento a la columna vertebral de una operación.
  "POST /operations-spine/:id/link",

  // GOS-449 cerró `POST /sst/permits/:id/close` y `/cancel`, que eran los dos
  // más graves de los quince: un permiso de ALTURAS o de ESPACIO CONFINADO que
  // se abre y nunca se cierra queda vigente para siempre, y el sistema diría
  // que hay gente autorizada a subir a un andamio meses después.
  //
  // El botón de cerrar sale SÓLO desde ABIERTO —el servidor responde NOT_OPEN
  // en cualquier otro estado— y el de anular pide motivo y no aparece sobre uno
  // ya cerrado, porque anular es el estado de lo que NUNCA se ejecutó y borraría
  // el registro de que el trabajo se hizo.

  // GOS-455/456 · Acá estaba «cargar la partida de una tarifa», y se cerró: la
  // pestaña «Catálogo de tarifas» carga la versión, le pone sus conceptos y la
  // pone en vigencia, que son las tres rutas de la cadena.
  //
  // Con eso queda elegible el PRORRATEO, que era lo que más pesaba: medido, un
  // período de diez días tocado un solo día cuesta 1,0 o 0,1 según ese campo, y
  // toda tarifa nacía con el valor por omisión —PERIODO_COMPLETO, el caro—
  // porque no había dónde elegirlo. El desplegable lo dice con esas palabras.
  //
  // Y lo que destapó buscarle pantalla: la siembra trae DOS tarifas, las dos
  // VIGENTE, y una vigente no admite partidas. Como ninguna pantalla llamaba a
  // `POST /tariffs`, el catálogo estaba congelado en lo sembrado: el día que un
  // muelle subiera su tarifa, no había por dónde cargar la nueva y la
  // simulación con la que se cotiza habría seguido usando la vieja.
  //
  // `POST /tariffs` no figuraba en esta lista, y no por descuido: es una ruta
  // SIN parámetro, y para ésas este barrido solo mide que la pantalla NOMBRE el
  // camino —está escrito arriba, en el límite de GOS-218—. La pantalla lo leía
  // para el desplegable, así que el texto estaba y la escritura no.

  // GOS-200 cerró `POST /management/audits/:id/checklist`. Era el peor de los
  // once: la pantalla pintaba el visto verde de «todos los requisitos
  // respondidos» cuando no había ítems, así que una auditoría recién creada
  // salía como CUMPLIDA sin una sola pregunta contestada, y no había forma de
  // generar la lista.

  // GOS-209 cerró `POST /management/indicators/:id/record`. Doce indicadores
  // sembrados y ninguno medible: tercer ciclo seguido del mismo patrón —un
  // endpoint de escritura sin la lectura que lo acompaña—, así que el ciclo
  // trajo también la historia del indicador y su última medición.

  // GOS-207 cerró los dos de la factura electrónica. El de numeración propia
  // tiene su botón CONDICIONADO al modo `PROPIA`: con la numeración en
  // PROVEEDOR —el modo que el dueño eligió— el servidor se niega a numerar, así
  // que un botón visible siempre sería un botón que contesta «acá no se
  // numera». El del XML firmado no: ése se ofrece siempre, porque el XML ES la
  // factura ante la DIAN y un documento emitido sin él tiene la factura allá y
  // el respaldo en ninguna parte.

  // GOS-212 cerró `POST /control-tower/rndc/:id/result`. Y lo que decía esta
  // nota —«la cola SÍ tiene pantalla»— era FALSO: la cola solo se contaba en
  // una cifra del tablero, y esa cifra filtraba por dos estados que no existen,
  // así que contaba los radicados como pendientes. La cola ahora se ve.

  // GOS-208 cerró `POST /procurement/orders/:id/receipts`. El hueco tenía dos
  // mitades: el endpoint sin pantalla, y NINGUNA consulta que devolviera las
  // líneas con lo que falta por recibir —así que la pantalla no se podía
  // construir—. El detalle de la orden entró en el mismo ciclo.

  // GOS-213 cerró `PATCH /procurement/warehouses/:id/currency`. La lista de
  // bodegas del panel mostraba código, nombre y país —NO la moneda—, así que ni
  // se veía a cuáles les falta, y una bodega sin moneda hace que la
  // valorización de su inventario sea un número sin unidad.

  // GOS-210 cerró `POST /purchase-support/:id/provider-response`. Sin él, todo
  // soporte enviado se quedaba ENVIADO para siempre, y un documento soporte que
  // nunca llega a ACEPTADO no sustenta la deducción que existe para sustentar.
  // Acá la LECTURA sí estaba —lo comprobé antes de empezar, que es la regla de
  // búsqueda de GOS-209—, así que se cerró con un bloque y no con un ciclo.

  // GOS-211 cerró `PATCH /sst/incidents/:id/investigate`. La pantalla de
  // pendientes ya MOSTRABA la fecha de investigación, así que la columna estaba
  // ahí vacía para siempre y sin forma de llenarla. La lectura también estaba
  // —segundo ciclo seguido en que la regla de búsqueda de GOS-209 acierta—.

  // GOS-349 · `PATCH /users/:id/active` SALIÓ DE ESTA LISTA porque ya tiene
  // pantalla, y el trinquete lo exigió él solo: una exención que deja de ser
  // cierta pone la puerta en rojo hasta que alguien la saque, que es justo para
  // lo que sirve.
  //
  // La nota vieja decía que «con mucha probabilidad es un camino DUPLICADO:
  // candidato a borrarse antes que a ponerle pantalla». Era una suposición mía y
  // resultó al revés: el dueño pidió que una persona de recursos humanos o de
  // seguridad pueda activar y desactivar sin ser administrador, así que esta
  // ruta es el camino BUENO —pasa por el eje aditivo— y el duplicado es el otro,
  // `adminUpdateUser`, que exige ser administrador. Queda nombrado en la cola de
  // trabajo en vez de borrado a la ligera.

  // GOS-214 cerró `POST /tariffs/terminals/:id/coverage`. Era un análisis que
  // nadie podía pedir: la pregunta que se hace ANTES de elegir dónde atracar,
  // porque lo que el muelle no presta hay que contratarlo aparte y descubrirlo
  // con el buque atracado cuesta tiempo de muelle. Faltaba además exponer la
  // CADENA de servicios contra la que compara, que vivía solo en el servicio.
];
// ─── GOS-470 · POR QUÉ ESTE BARRIDO NO MIDE LAS RUTAS DE LECTURA ────────────
//
// Lo intenté y lo descarté MIDIENDO, no por criterio. Barrí las 368 rutas GET
// montadas y la cuenta dio 31 «sin pantalla». Comprobé una a mano —el informe
// de NIT repetido, que cerró GOS-469— y era real. Supuse que el resto también.
//
// CUATRO ERAN FALSAS, y casi me cuestan borrar trabajo que funcionaba: las de
// `/extracto-contable/*`. Su pantalla EXISTE —es una pestaña de contabilidad,
// «Extracto para el contador»—, la construyó una sesión anterior, y el barrido
// no la veía porque el componente arma la ruta así:
//
//     useDatos(`/extracto-contable/${cual}`)
//
// El último segmento ES la variable. Ni una búsqueda literal de
// `/extracto-contable/ventas` ni la regla de cercanía pueden verlo: no hay
// ningún `/ventas` que encontrar, porque la pantalla nunca lo escribe.
//
// ES LA TERCERA VEZ QUE LA MISMA CEGUERA ME MUERDE. GOS-451 fueron cuatro
// falsos positivos por un prefijo que llegaba en una propiedad; GOS-468, una
// función de `api.js` que nombra la ruta sin que nadie la llame; y ahora un
// segmento que es la variable. El patrón es uno solo: UNA RUTA ARMADA EN PARTES
// NO SE PUEDE ENCONTRAR BUSCANDO SU TEXTO.
//
// Por eso las lecturas no entran a este trinquete. Una lista con un cuarto de
// falsos positivos no es una lista de deuda: es una invitación a construir
// pantallas que ya existen, o a borrar las que sí están.
//
// De las 28 que quedaron tras la segunda medición, comprobé cinco A MANO y son
// reales: el kardex de inventario —solo se nombra en un comentario—, el tablero
// y los indicadores de SST, y las dos de accesos que sirven la medición del eje
// de permisos y las negaciones de alcance. Ésas son las que valen, y se cierran
// una por una comprobando cada una, no en lote.

// ─── GOS-468 · LO QUE ESTE NÚMERO NO CUENTA, Y HAY QUE DECIRLO ──────────────
//
// Este barrido mide que el frontend NOMBRE el camino de la ruta. Y `api.js` lo
// nombra: es el cliente de API, su trabajo es nombrar cada ruta del servidor.
//
// O sea que una ruta cuyo único rastro en el frontend es una función de
// `api.js` QUE NADIE LLAMA pasa por acá como cubierta, y no lo está: el usuario
// no tiene por dónde pedirla.
//
// MEDIDO: de 281 funciones del cliente de API, NOVENTA Y CUATRO no tienen un
// solo llamador. De las que escriben son del orden de sesenta y cuatro.
//
// O sea que el número de abajo NO es «las rutas de escritura que un usuario no
// puede alcanzar». Es «las que ni siquiera están en `api.js`». La diferencia es
// grande y la reporté mal varias veces.
//
// Lo que cuida ese otro frente es `tests/el-cliente-de-api-no-cria-funciones-muertas.test.mjs`,
// que fija las 94 por nombre para que no crezcan. Las dos pruebas juntas cubren
// el camino entero: ésta mira si la ruta está nombrada, aquélla si lo nombrado
// se usa.
//
// NO AMPLIÉ ESTE BARRIDO para que también exija un llamador. Mezclar las dos
// medidas en un número haría que la deuda saltara de 1 a 65 de golpe, sin
// distinguir «falta la pantalla» de «sobra la función», que son dos trabajos
// distintos y uno de ellos es decisión del dueño (P64).
const DEUDA_SIN_PANTALLA = SIN_PANTALLA.length;

// ─── GOS-180 · LOS COMENTARIOS NO CUENTAN COMO PANTALLA ─────────────────────
//
// Este barrido leía los archivos del frontend COMPLETOS, comentarios incluidos,
// y después preguntaba si el texto menciona la ruta. O sea que un comentario
// que nombra un endpoint lo daba por cubierto.
//
// No es hipotético: cada pantalla que escribí abre con un bloque «QUÉ CUBRE»
// que lista sus rutas. Con los comentarios dentro, el trinquete decía «esta
// ruta ya tiene pantalla» porque yo había escrito su nombre en un comentario
// de la pantalla. Todo el avance que vengo reportando —de 50 a 5— se apoyaba en
// una búsqueda de texto que un comentario satisface.
//
// Lo descubrí desconectando la pantalla de adjuntos a propósito: la dejé
// llamando a otra ruta y el trinquete siguió verde. Dos intentos de arreglarlo
// con una condición más fina también fueron verdes, porque el nombre seguía
// estando en el comentario.
//
// LÍMITE DE ESTA FUNCIÓN, dicho para no fingir que es un analizador: quita los
// bloques `/* … */` y lo que sigue a `//` hasta el fin de línea, pero NO
// entiende cadenas. Por eso no corta en `://`, que es lo que haría desaparecer
// cada URL con protocolo. Un `//` dentro de una cadena de otra forma se
// perdería, y asumo ese riesgo: el error posible es declarar una ruta sin
// pantalla cuando la tiene, que se nota, en vez de al contrario.
function sinComentarios(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function textoDelFrontend() {
  let t = "";
  (function rec(d) {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) rec(p);
      else if (/\.(js|jsx|ts|tsx)$/.test(e.name)) {
        t += sinComentarios(fs.readFileSync(p, "utf8")) + "\n";
      }
    }
  })(FRONT);
  return t;
}

// El prefijo con el que `server.js` monta cada archivo de rutas. Se deriva del
// servidor y no de una lista a mano: una lista a mano se desincroniza, y este
// sistema ya pagó eso con siete copias de otra condición.
function prefijos() {
  const s = fs.readFileSync(path.join(RAIZ, "server.js"), "utf8");
  const deVar = {};
  for (const m of s.matchAll(/const\s+(\w+)\s*=\s*require\("\.\/routes\/([\w-]+)"\)/g)) {
    deVar[m[1]] = m[2];
  }
  const base = {};
  for (const m of s.matchAll(/app\.use\(\s*"(\/[^"]*)"\s*,\s*(?:[\w]+\s*,\s*)?([\w]+)\s*\)/g)) {
    if (deVar[m[2]]) base[deVar[m[2]]] = m[1];
  }
  for (const m of s.matchAll(
    /app\.use\(\s*"(\/[^"]*)"\s*,\s*require\("\.\/routes\/([\w-]+)"\)\s*\)/g)) {
    base[m[2]] = m[1];
  }
  return base;
}

function escriturasSinPantalla() {
  const front = textoDelFrontend();
  const base = prefijos();
  const sin = [];
  let total = 0;

  for (const f of fs.readdirSync(path.join(RAIZ, "routes")).filter(x => x.endsWith(".js"))) {
    const nombre = f.replace(/\.js$/, "");
    if (!base[nombre]) continue;
    const t = fs.readFileSync(path.join(RAIZ, "routes", f), "utf8");

    // ─── GOS-180 · LAS RUTAS QUE MONTA UN AYUDANTE COMPARTIDO ───────────────
    //
    // `montarAdjuntos` declara `router.post("/:id/attachments", …)` dentro de
    // una función, en `routes/_adjuntos.js`, y lo monta sobre varios
    // enrutadores con el prefijo que cada uno le pasa.
    //
    // Este contador NO lo veía, por dos motivos a la vez: la declaración está
    // INDENTADA —y la expresión de abajo ancla al principio de la línea— y
    // `_adjuntos.js` no está en el mapa de prefijos, porque no se monta solo.
    //
    // El efecto no era contable. El pago de un gasto de caja menor se bloquea
    // cuando falta un soporte que la regla exige, la única ruta para adjuntarlo
    // es ésta, y ninguna pantalla podía llamarla: la regla era correcta y no
    // había manera de satisfacerla. Un endpoint invisible para el contador de
    // deuda es peor que uno contado, porque nadie va a ir a buscarlo.
    //
    // Se derivan del `prefijo:` que cada archivo le pasa al ayudante, no de una
    // lista escrita a mano: una lista a mano se desfasa cuando alguien monta
    // adjuntos en un tercer módulo.
    for (const m of t.matchAll(/montarAdjuntos\(router,[\s\S]*?prefijo:\s*"([^"]+)"/g)) {
      total++;
      const ruta = `/${m[1]}/:id/attachments`;

      // ACÁ NO SIRVE BUSCAR TEXTO, y me costó tres intentos entenderlo.
      //
      // Intento 1: el trozo estático de la ruta. Para `/cash-documents/:id/
      // attachments` ese trozo es `/cash-documents`, que el frontend ya
      // contiene por el detalle del documento. Verde sin pantalla.
      //
      // Intento 2: exigir la palabra `attachments`. El detalle devuelve un
      // campo que se llama igual y la pantalla lo lee. Verde sin pantalla.
      //
      // Intento 3: exigir el prefijo Y `/attachments` por separado. Verde para
      // los CUATRO módulos que montan adjuntos, aunque la pantalla esté puesta
      // en dos: la pantalla es genérica y arma la ruta con el prefijo
      // interpolado, así que el nombre del módulo nunca aparece pegado a
      // `attachments` en ningún archivo.
      //
      // Una pantalla genérica no se detecta buscando su ruta. Lo que SÍ se
      // puede comprobar es que alguien la monte con ESTE prefijo, que es
      // exactamente la pregunta: ¿puede este módulo subir un soporte?
      if (!front.includes(`prefijo="${m[1]}"`)) {
        sin.push(`POST ${ruta}`);
      }
    }

    for (const m of t.matchAll(/^router\.(post|patch|put|delete)\(\s*"([^"]*)"/gm)) {
      total++;
      // GOS-448 · El sufijo de express —:id seguido de un parentesis— se quita
      // aca. No aporta nada a esta medicion y obliga a contar barras invertidas
      // en tres capas de escape cada vez que una ruta entra en la lista de
      // deuda; las conte mal a la primera. Para lo que esto mide son la misma
      // ruta.
      const ruta = (base[nombre] + m[2])
        .replace(/\([^)]*\)/g, "")
        .replace(/\/+$/, "") || base[nombre];
      // El frontend arma las URL con plantilla, así que se busca el trozo
      // estático de la ruta: todo lo que va antes del primer parámetro.
      if (!front.includes(ruta.split("/:")[0])) {
        sin.push(`${m[1].toUpperCase()} ${ruta}`);
        continue;
      }

      // ─── GOS-199 · EL TROZO ESTÁTICO NO ALCANZA, Y LO MEDÍ ────────────────
      //
      // `POST /livestock/lots/:id/welfare-log` pasaba este barrido porque el
      // frontend contiene `/livestock/lots` —la pantalla de ganadería lista los
      // lotes para otra cosa— y la bitácora de bienestar, que es el documento
      // con el que se responde ante una autoridad sanitaria, no la podía llenar
      // NADIE. La construí en GOS-187 creyendo que la pantalla la cubría.
      //
      // Es el mismo defecto del «intento 1» de los adjuntos, veinte líneas más
      // arriba, en la otra mitad del barrido: medir un endpoint por un pedazo
      // de ruta que otra pantalla ya contiene.
      //
      // CÓMO LO MEDÍ, y por qué no es ensanchar un detector para que algo pase:
      // rompí a propósito la llamada de la pantalla nueva —cambié la ruta por
      // una inventada— y el barrido siguió VERDE. Un detector que queda verde
      // con la llamada rota no está midiendo esa llamada.
      //
      // Lo que se exige ahora: si la ruta tiene segmentos estáticos DESPUÉS del
      // parámetro —`/welfare-log`, `/checklist`, `/active`— cada uno tiene que
      // aparecer en el frontend. La plantilla del frontend los contiene
      // literalmente (`/lots/${id}/welfare-log`), así que esto no inventa una
      // convención nueva: lee la que ya se usa.
      // ─── GOS-448 · LA COLA TIENE QUE APARECER CERCA DEL PREFIJO ───────────
      //
      // El arreglo de GOS-199 exigía que cada segmento de la cola apareciera en
      // el frontend, pero SUELTO, en cualquier parte. Eso deja pasar esto, que
      // medí:
      //
      //   `POST /tariffs/:id/items` crea las tarifas con las que se liquida un
      //   almacenamiento. NINGUNA pantalla la llama. Pasaba el barrido porque
      //   el prefijo `/tariffs` está —la pantalla simula y liquida— y la cola
      //   `/items` también… por `/procurement/items` y
      //   `/management/audits/:id/items`, otros dos módulos.
      //
      // DOS INTENTOS MÍOS ANTES DE ESTA REGLA, los dos medidos:
      //
      //   1. Exigir el camino con el parámetro de plantilla en medio
      //      —`/cases/${id}/requirements`— marcó la aduana, que está bien
      //      escrita: arma la URL CONCATENANDO
      //      (`"/customs/cases/" + c.id + "/requirements"`). Falso positivo.
      //   2. Permitir «cualquier cosa sin barras» en medio marcó 189 rutas,
      //      entre ellas varias que sé que tienen pantalla: se me fue la barra
      //      que separa el prefijo del identificador.
      //
      // La regla que quedó no depende de cómo se escriba la URL: la cola tiene
      // que aparecer A MENOS DE 60 CARACTERES del prefijo. Eso cubre
      // `/clients/${id}/archive` y `"/customs/cases/" + c.id + "/requirements"`
      // por igual, y no cubre un `/items` que vive en otro archivo a miles de
      // caracteres de distancia.
      const cola = m[2].replace(/^[^:]*/, "").split("/").slice(1)
        .filter(x => x && !x.startsWith(":"));
      if (cola.length) {
        // El prefijo, sin el `(\\d+)` que express admite dentro del parámetro.
        const prefijo = ruta.split("/:")[0];
        const ultimo = `/${cola[cola.length - 1]}`;
        let cerca = false;
        for (let k = front.indexOf(ultimo); k !== -1; k = front.indexOf(ultimo, k + 1)) {
          const ventana = front.slice(Math.max(0, k - 60), k);
          if (ventana.includes(prefijo)) { cerca = true; break; }
        }
        if (!cerca) sin.push(`${m[1].toUpperCase()} ${ruta}`);
      }

      // ─── GOS-218 · LO QUE ESTE BARRIDO NO PUEDE VER, MEDIDO ───────────────
      //
      // Una ruta de escritura SIN parámetro —`POST /procurement/reservations`—
      // tiene el mismo texto que su propia lectura. Si la pantalla solo la LEE,
      // este barrido la da por cubierta: lo comprobé rompiendo a propósito la
      // llamada de escritura de la pantalla de reservas y el barrido siguió
      // VERDE, porque el `useDatos` del mismo path seguía ahí.
      //
      // MEDÍ LA REGLA QUE IBA A AGREGAR Y LA DESCARTÉ. Exigir que el método
      // —`method: "POST"`— aparezca cerca de la ruta marca 66 endpoints, y al
      // menos uno es FALSO: `POST /procurement/warehouses` sí tiene pantalla,
      // pero la hace un ayudante (`submit(e, ruta, …)`) que no escribe el
      // método al lado. Varias pantallas usan envoltorios así.
      //
      // Un detector que marca 66 sitios con falsos positivos dentro es un
      // detector que se desactiva en una semana, y eso es peor que la ceguera
      // que arregla. Así que la limitación queda ESCRITA en vez de tapada: para
      // una ruta sin parámetro, este trinquete mide que la pantalla la NOMBRE,
      // no que la escriba.
      //
      // Lo que sí la cubre es la detectora de forma de llamada
      // (`forma-de-la-llamada.test.js`), que nació del defecto de GOS-215: ésa
      // mira cómo se llama, no qué se nombra.
    }
  }
  return { sin: sin.sort(), total };
}

test("hay endpoints de escritura que medir, o el trinquete no mide nada", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo dos de esos. La primera versión de este barrido daba
  // «0 de 0» porque no resolvía el prefijo del servidor.
  const { total } = escriturasSinPantalla();
  assert.ok(total > 250,
    `solo ${total} endpoints de escritura: el barrido dejó de resolver los ` +
    `prefijos de server.js y pasaría sin medir nada`);
});

test("el detector reconoce una ruta sin pantalla y una con pantalla", () => {
  const front = textoDelFrontend();
  // Una que el frontend SÍ llama: si esto falla, el barrido no está leyendo el
  // frontend y todo saldría como sin pantalla.
  assert.ok(front.includes("/finance/summary"),
    "el frontend llama a /finance/summary: el barrido tiene que verlo");
  // Y una que no existe en ninguna parte.
  assert.ok(!front.includes("/modulo/inventado/que/no/existe"));
});

// GOS-57 · Acá vivía la prueba «el motor de documentos comerciales sigue sin
// pantalla, y queda dicho», y se borró porque el hueco se cerró.
//
// Su propio comentario decía: «Cuando se le haga la pantalla, esta prueba
// falla, y eso es la señal de que hay que quitarla y bajar el trinquete. Una
// prueba que celebra un hueco tiene que morir cuando el hueco se cierra».
//
// Falló, y se murió. Los cuatro endpoints —entes jurídicos, crear documento,
// emitir y anular— los llama ahora `frontend/src/components/DocumentosComerciales.jsx`,
// montado como pestaña de la pantalla de finanzas.

// ─── GOS-57 · El trinquete, restituido ──────────────────────────────────────
//
// Mi borrado de la prueba que celebraba el hueco se llevó TAMBIÉN el trinquete,
// que es la pieza que había que conservar: corté desde el `test(` anterior sin
// comprobar cuál era.
//
// Lo noté porque la prueba dejó de aparecer en la salida, no porque algo
// fallara. Y eso es lo peligroso de borrar una prueba: si se va de más, nada se
// pone rojo. Un detector borrado no avisa de su propia ausencia.
//
// Por eso el archivo afirma ahora también CUÁNTAS pruebas tiene: borrar una de
// más deja de ser silencioso.
test("la deuda de endpoints sin pantalla no crece ni se intercambia", () => {
  const { sin, total } = escriturasSinPantalla();

  const aProposito = Object.keys(SIN_PANTALLA_A_PROPOSITO);
  const ciegos = Object.keys(CIEGO_A_LA_RUTA_ARMADA);
  const nuevos = sin.filter(e => !SIN_PANTALLA.includes(e)
                              && !aProposito.includes(e)
                              && !ciegos.includes(e));
  const cerrados = SIN_PANTALLA.filter(e => !sin.includes(e));

  const porModulo = new Map();
  for (const e of sin) {
    const k = "/" + e.split(" ")[1].split("/")[1];
    porModulo.set(k, (porModulo.get(k) || 0) + 1);
  }
  const detalle = [...porModulo.entries()].sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} (${n})`).join(", ");

  assert.deepEqual(nuevos, [],
    `${nuevos.length} endpoint(s) de escritura NUEVOS sin pantalla, de ${total}. ` +
    `Alguien agregó lógica de escritura a la que un usuario no puede llegar.\n\n` +
    `Si es a propósito —el backend antes del frontend— agréguelos a ` +
    `SIN_PANTALLA en este archivo y diga en el commit qué pantalla falta. Lo ` +
    `que no se puede es que entren en silencio, ni que uno nuevo pase ` +
    `desapercibido porque se cerró otro: el trinquete es una LISTA por nombre y ` +
    `no un techo, justamente para que un intercambio se vea.\n\n` +
    `Nuevos:\n  ${nuevos.join("\n  ")}\n\nPor módulo: ${detalle}`);

  assert.deepEqual(cerrados, [],
    `${cerrados.length} endpoint(s) de SIN_PANTALLA ya tienen pantalla. ` +
    `Quítelos de la lista en este archivo, o la bajada deja de protegerse y el ` +
    `hueco puede volver a abrirse sin que nada avise.\n\n` +
    `Ya cubiertos:\n  ${cerrados.join("\n  ")}`);
});

// ─── GOS-451 · EL TESTIGO DE LA TERCERA LISTA ───────────────────────────────
//
// `CIEGO_A_LA_RUTA_ARMADA` afirma que esas cuatro rutas SÍ tienen botón, y que
// el barrido no puede verlo. Una afirmación así, sin comprobación, es una
// licencia para esconder deuda: basta escribir una ruta ahí para que deje de
// contarse. Esta prueba la convierte en algo medible.
//
// Comprueba las TRES piezas de la cadena por separado, porque romper cualquiera
// deja las cuatro rutas sin botón:
//   1. el componente genérico existe,
//   2. sigue armando la cola `/post` desde la propiedad, y
//   3. cada una de las cuatro rutas sigue llegándole como `rutaPost`.
//
// Si alguien borra el componente, le cambia la forma de armar la URL o le quita
// una de las cuatro propiedades, esto se pone rojo y hay que devolver la ruta a
// la deuda. Que es exactamente lo que no pasó con mi número de GOS-448.
test("el componente que arma las rutas ciegas sigue ahí y sigue armándolas", () => {
  const archivo = path.join(FRONT, "components", "Contabilidad.jsx");
  const src = fs.readFileSync(archivo, "utf8");

  assert.ok(src.includes("function SinAsentarGenerico"),
    "SinAsentarGenerico desapareció de Contabilidad.jsx. Las cuatro rutas de " +
    "CIEGO_A_LA_RUTA_ARMADA dependen de él para tener botón: sin el " +
    "componente, son deuda real y hay que devolverlas a SIN_PANTALLA.");

  assert.ok(/apiFetch\(\s*`\$\{rutaPost\}\/\$\{[\w.]+\}\/post`/.test(src),
    "SinAsentarGenerico ya no arma `${rutaPost}/${…}/post`. Si cambió la " +
    "forma de llamar, la exención dejó de describir el código: vuelva a medir " +
    "qué rutas llama la pantalla antes de dejarlas fuera de la deuda.");

  for (const ep of Object.keys(CIEGO_A_LA_RUTA_ARMADA)) {
    // "POST /accounting/client-advances/:id/post" → "/accounting/client-advances"
    const prefijo = ep.split(" ")[1].replace(/\/:id\/post$/, "");
    assert.ok(src.includes(`rutaPost="${prefijo}"`),
      `ninguna pantalla le pasa rutaPost="${prefijo}" a SinAsentarGenerico. ` +
      `La exención de ${ep} afirmaba que ese botón existe, y ya no existe: ` +
      `devuélvala a SIN_PANTALLA.`);
  }
});

test("este archivo no perdió ninguna prueba por el camino", () => {
  // Borrar una prueba de más es silencioso: nada se pone rojo. Me pasó en este
  // mismo archivo al retirar la prueba que celebraba el hueco del motor de
  // documentos comerciales: el corte se llevó el trinquete, que es la pieza que
  // había que conservar, y solo lo noté porque dejó de aparecer en la salida.
  //
  // Esta prueba cuenta las demás. No es ceremonia: es la única forma de que una
  // supresión accidental deje de pasar desapercibida.
  const fs = require("node:fs");
  const texto = fs.readFileSync(__filename, "utf8");
  const pruebas = (texto.match(/^test\(/gm) || []).length;
  // GOS-173 · Cinco: entró la que comprueba que cada endpoint esté en
  // EXACTAMENTE una de las dos listas. Esta afirmación hizo su trabajo —se
  // puso roja al agregar la prueba— y eso es lo que impide que un borrado
  // de más pase en silencio, que es como perdí el trinquete en GOS-57.
  // GOS-451 · Seis: entró el testigo de `CIEGO_A_LA_RUTA_ARMADA`, la tercera
  // lista. Sin él, esa lista sería una licencia para sacar rutas de la deuda
  // escribiendo un motivo bonito.
  assert.equal(pruebas, 6,
    `este archivo tiene que tener 6 pruebas y tiene ${pruebas}. Si agregó una, ` +
    `suba el número; si falta una, alguien la borró sin querer.`);
});

test("cada endpoint sin pantalla está en EXACTAMENTE una de las tres listas", () => {
  // Sin esto, las listas se pueden solapar —un endpoint «a propósito» que
  // además figura como deuda infla la cifra— o dejar un hueco: uno que salga de
  // la deuda sin entrar a otra lista desaparece de todas y nadie lo mide.
  //
  // GOS-451 · Son TRES y cada una dice algo distinto:
  //   SIN_PANTALLA            · falta la pantalla. Es trabajo pendiente.
  //   SIN_PANTALLA_A_PROPOSITO· no debe tener pantalla. Es una decisión.
  //   CIEGO_A_LA_RUTA_ARMADA  · TIENE pantalla y el barrido no la ve. Es un
  //                             límite del detector, y lleva testigo.
  const { sin } = escriturasSinPantalla();
  const aProposito = Object.keys(SIN_PANTALLA_A_PROPOSITO);
  const ciegos = Object.keys(CIEGO_A_LA_RUTA_ARMADA);

  const enVariasListas = [
    ...SIN_PANTALLA.filter(e => aProposito.includes(e)),
    ...SIN_PANTALLA.filter(e => ciegos.includes(e)),
    ...ciegos.filter(e => aProposito.includes(e)),
  ];
  assert.deepEqual(enVariasListas, [],
    `${enVariasListas.length} endpoint(s) están en más de una lista. Un ` +
    `endpoint es deuda, o es una decisión, o es un límite del detector: una ` +
    `sola de las tres cosas.\n  ${enVariasListas.join("\n  ")}`);

  // Y cada motivo de la tercera lista dice algo, igual que los de la segunda.
  for (const [ep, motivo] of Object.entries(CIEGO_A_LA_RUTA_ARMADA)) {
    assert.ok(typeof motivo === "string" && motivo.length > 40,
      `el motivo de «${ep}» es demasiado corto para explicar por qué el ` +
      `barrido no ve su pantalla: «${motivo}»`);
  }

  // Y los «a propósito» tienen que seguir SIN pantalla: si alguno ya tiene una,
  // la decisión de no hacérsela quedó obsoleta y hay que sacarlo de la lista.
  const yaTienen = aProposito.filter(e => !sin.includes(e));
  assert.deepEqual(yaTienen, [],
    `${yaTienen.length} endpoint(s) de SIN_PANTALLA_A_PROPOSITO ya tienen ` +
    `pantalla. La decisión de no hacérsela quedó obsoleta: sáquelos de la ` +
    `lista.\n  ${yaTienen.join("\n  ")}`);

  // Y cada motivo dice algo: una excepción sin explicación es la que nadie
  // revisa. Es la misma forma de las marcas de alcance.
  for (const [ep, motivo] of Object.entries(SIN_PANTALLA_A_PROPOSITO)) {
    assert.ok(typeof motivo === "string" && motivo.length > 40,
      `el motivo de «${ep}» es demasiado corto para explicar nada: ` +
      `«${motivo}»`);
  }
});
