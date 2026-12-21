"use strict";
// Alcance por organización. Falla cerrado.
//
// Este módulo existe para que una empresa portuaria que alquila módulos nunca
// vea la carga de otra. Su regla central cabe en una frase: **si no se puede
// determinar con certeza a qué organización pertenece quien pregunta, no se
// devuelve nada.**
//
// La alternativa —devolver todo cuando el alcance es dudoso— es la que
// convierte un error de configuración en una fuga de datos entre clientes. Un
// usuario sin organización asignada no es un administrador: es un usuario mal
// configurado.
//
// ─── Dos cosas que conviene no confundir ─────────────────────────────────────
//
// 1. SUPER_ADMIN NO cruza organizaciones. El administrador de una portuaria
//    que alquila módulos es administrador DE SU organización. Confundir el eje
//    de permisos (qué puede hacer) con el eje de inquilino (sobre qué datos)
//    es la forma más probable de que este modelo falle. Cruzar la frontera lo
//    permite `users.platform_operator`, que es otra columna y empieza apagada
//    para todos.
//
// 2. La organización se lee de la base, no del token. Igual que
//    `linked_client_id` en middleware/auth.js, y por la misma razón: si a un
//    usuario se le cambia o se le retira la organización, debe surtir efecto
//    de inmediato y no cuando expire su sesión.

const db = require("../db/database");
const { registrarSilencio } = require("../utils/silencios");
const fecha = require("../utils/fechaLocal");

// ─── Registro de tablas con alcance ──────────────────────────────────────────
//
// Esta lista es la fuente de verdad de qué está bajo alcance de organización,
// y el detector de fugas la usa. Una tabla se agrega aquí cuando recibe la
// columna Y sus consultas la filtran, nunca antes: agregarla antes haría que
// el detector la declare cubierta sin estarlo.
const ORG_SCOPED = new Set([

  // ─── GOS-375 · LAS DOS ULTIMAS TABLAS CON COLUMNA DE EMPRESA ──────────────
  //
  // Medido contra el esquema vivo, no contra el texto de una prueba: de las 299
  // tablas, 83 tienen `organization_id`, y estas DOS eran las unicas que no
  // estaban registradas. Ninguna tiene fuga --revise sus 16 consultas una por
  // una antes de tocar nada-- asi que esto no cierra un agujero: cierra el
  // hueco de VIGILANCIA. Una tabla fuera del registro es una que la detectora
  // no mira, y lo que no se mira es donde aparece la consulta de manana.
  //
  // `client_advances` son los anticipos de clientes: la plata que el cliente
  // adelanta antes de que el servicio se preste, con su saldo por aplicar. Lo
  // que se veria cruzado no es un dato comercial, es cuanto debe cada quien.
  //
  // `acc_posting_rules` dice a que cuenta contable va cada documento. Una regla
  // de otra empresa aplicada aca no «se ve mal»: asienta la plata en la cuenta
  // equivocada de un libro que despues alguien firma.
  "client_advances", "acc_posting_rules",

  // ─── GOS-377 · LA MATRIZ DE PRECIOS COMERCIALES ───────────────────────────
  //
  // Guarda `base_cost`, `target_margin`, `min_authorized_price` y `sale_price`:
  // la estructura de costo y el piso por debajo del cual no se vende. Nueve
  // consultas en tres rutas la leian sin mirar de quien era cada fila, y la
  // peor no era la pantalla sino el calculo de la cotizacion: tomaba la entrada
  // «mas especifica» de cualquier empresa, asi que el piso de una podia
  // gobernar la cotizacion de otra y el resultado salia coherente consigo mismo.
  "commercial_price_matrix", "commercial_rules",

  // ─── GOS-254 · LA BITÁCORA DE AUDITORÍA ───────────────────────────────────
  //
  // Última de las cuatro que quedaban pendientes de registro, y la única de las
  // cuatro donde NO había conducta abierta: estaba acotada desde GOS-47 —el
  // visor y la exportación— y desde GOS-221 —la historia del cliente—. Lo que
  // faltaba era que la detectora pudiera verlo.
  //
  // El motivo era el mismo de las otras tres: los filtros se armaban
  // interpolados —`${where}`, `${fb.y}`— y la detectora lee el TEXTO de la
  // consulta. Ahora la condición de empresa va escrita en cada una de las cinco
  // consultas y solo lo opcional se interpola.
  //
  // Y de paso cambió algo que no era solo forma: en el visor, la condición de
  // empresa era UN elemento de una lista de condiciones opcionales. Nada en el
  // código decía que esa no es opcional. Ahora va fija y aparte, así que la
  // forma del código dice lo que la regla dice.
  "audit_log",

  // ─── GOS-252 · LA OPERACIÓN LOGÍSTICA Y SUS SATÉLITES ─────────────────────
  //
  // El registro de esta tabla puso bajo vigilancia a tres archivos: el módulo
  // logístico, la inteligencia de carga y la evidencia visual. Y encontró DOS
  // fugas de verdad, no artefactos:
  //
  //   · el CÁLCULO DE CARGA no tenía columna de empresa y su guarda abría con
  //     `if (roleLevel(user.role) >= 65) return true`, así que un director de
  //     cualquiera de las tres empresas entraba a cualquier plan de estiba. La
  //     lista hacía lo mismo. Es la quinta vez en la sesión que aparece «el
  //     rango no es la frontera»; y
  //
  //   · el TABLERO del módulo logístico contaba las operaciones del grupo
  //     entero: cuántas en el agua, cuántas atrasadas, cuántos contenedores, y
  //     el número de la operación ajena con su buque y su fecha de zarpe.
  //     Tercer tablero con la misma forma.
  //
  // Los satélites —viaje, contenedor, hito, novedad, asignación— derivan ahora
  // su alcance del padre en la misma sentencia, en vez de apoyarse en la
  // guarda del enrutador. Y las ZONAS de observación se acotan por su
  // operación cuando la tienen, lo que corrige un marcador que yo había
  // escrito en GOS-244 sobre una suposición: la tabla SÍ tiene clave externa a
  // la operación, y no la había mirado.
  // ─── GOS-253 · EL CÁLCULO DE CARGA ENTRA AL TRINQUETE ─────────────────────
  //
  // GOS-252 lo dejó fuera a propósito, con el motivo escrito: registrarlo
  // convierte a sus tres hijas —líneas, ubicaciones y bitácora— en tablas
  // vigiladas, y eran CATORCE sentencias apoyadas en la guarda del enrutador.
  // Subir la deuda heredada de 13 a 27 para que la prueba pasara era lo que no
  // se hace, así que se dejó nombrado y se cerró en su propio ciclo.
  //
  // Las catorce quedaron así, una forma por tipo de sentencia: cada LECTURA va
  // con JOIN al cálculo y el filtro en la misma consulta; cada ESCRITURA es un
  // `INSERT ... SELECT` que no escribe nada si el cálculo no es de la empresa;
  // cada BORRADO lleva el filtro en su subconsulta. La deuda heredada sigue en
  // 13: ninguna se toleró.
  //
  // Quedan tres marcadores, los tres sobre filas que la propia transacción
  // acaba de crear: preguntarle a la base por una fila que acabamos de escribir
  // nosotros no comprueba nada.
  "logistics_ops", "cargo_calculations",
  // ─── GOS-251 · EL FLETAMENTO DE BUQUES ────────────────────────────────────
  //
  // Lo que esta tabla guarda es el contrato con el armador: el buque, la carga,
  // el flete, la comisión, la tarifa de demora y el margen esperado. Es el
  // documento con las cifras más grandes del sistema.
  //
  // LA CONDUCTA YA ESTABA CERRADA desde GOS-238 a GOS-240 —lista, detalle,
  // actualizaciones, viajes, acta de hechos, laytime, financieros y las ocho
  // cifras del tablero—. Lo que faltaba era el REGISTRO, y faltaba por un
  // motivo concreto: los filtros estaban escritos interpolados
  // (`${empT.sql}`), y la detectora lee el TEXTO de la consulta, así que veía
  // `${...}` y no la columna. Diez consultas pasaron a escribir la condición
  // literal.
  //
  // Y EL REGISTRO ENCONTRÓ UNA FUGA DE VERDAD que seis ciclos de trabajo sobre
  // este módulo no habían visto: `POST /voyages` tomaba `fixture_id` del CUERPO
  // sin comprobarlo, así que una empresa creaba un viaje sobre el fletamento de
  // otra —y todo lo que cuelga del viaje con él—. Cerrada con `INSERT ...
  // SELECT` acotado, con prueba de conducta.
  //
  // Queda UNA marca nombrada: la bitácora del módulo, con su motivo escrito en
  // `routes/vessel-charter.js` y en el trinquete de deuda heredada.
  "charter_fixtures",
  // ─── GOS-244 · La evidencia visual y los conteos ──────────────────────────
  //
  // Fueron 19 consultas en un solo archivo, cerradas en tres ciclos. Lo que
  // guardan estas dos tablas es la PRUEBA de la operación: la foto del patio,
  // del buque y de la bodega con su archivo adjunto, y el conteo que dice
  // cuánto había y cuánto faltó.
  //
  // Lo peor de lo que se cerró no era mirar: era FIRMAR. Revisar y aprobar el
  // conteo de otra empresa deja el inventario ajeno aprobado por alguien que
  // no es de esa empresa, y ese conteo aprobado es lo que después sustenta un
  // faltante, un reclamo al transportador o un ajuste contable.
  //
  // Quedan dos alcances globales a propósito, los dos con el motivo escrito en
  // `routes/visual-evidence.js`: la evidencia que ve un CLIENTE en su portal
  // —un cliente del grupo puede tener carga con dos empresas, y acotarla le
  // esconderería fotos de lo suyo— y el contador de zonas de observación, que
  // son sitios físicos que las tres empresas comparten y cuya tabla no tiene
  // ni necesita columna de empresa.
  "visual_evidence","count_events",
  // ─── GOS-243 · Cinco tablas internas, limpias de entrada ──────────────────
  //
  // Los módulos contratados por empresa, las reglas de gasto de caja menor y
  // tres series de consecutivos. Las cinco ya filtraban: las series porque la
  // numeración por empresa se cerró en GOS-126 y las otras dos porque nacieron
  // después de la frontera. Entran al registro para que no se abran.
  "organization_modules", "cj_expense_rules",
  "dsc_sequences", "cj_sequences", "rt_sequences",

  // ─── GOS-243 · `visual_evidence` y `count_events` NO entran, y está medido ─
  //
  // La conducta se cerró donde pesa: la lista de evidencia y la de conteos
  // (GOS-242), la ruta que REVISA una evidencia —revisar la de otra empresa es
  // aprobarle su prueba, y eso es lo que se le muestra después a un cliente o a
  // una autoridad—, la lectura de vuelta al crear y la marca de «requiere
  // revisión» de un conteo.
  //
  // Registrarlas marca **19 consultas más** del mismo archivo: los enlaces
  // entre evidencia y conteo, las zonas de observación y las vistas del portal.
  // Es un frente de un solo archivo con la misma forma que los anteriores, y va
  // en su ciclo.
  //
  // Y una queda GLOBAL A PROPÓSITO, escrita en el sitio: la evidencia que ve un
  // cliente en su portal. Un cliente del grupo puede tener operaciones con dos
  // empresas, y acotarla le esconderería fotos de su propia carga.
  // ─── GOS-243 · Siete tablas más, y seis ya estaban bien ───────────────────
  //
  // Actas de recibo, remisiones, eventos tributarios, entregas al cliente,
  // ajustes de cambio, inspecciones veterinarias y plantillas por empresa.
  //
  // SEIS de las siete ya filtraban o derivaban su alcance de un padre acotado.
  // Es la misma conclusión de GOS-241 y conviene repetirla: lo que estaba
  // abierto eran los módulos viejos, no el sistema entero.
  //
  // La séptima tenía una guarda vecina: los eventos tributarios de una factura
  // se leían apoyados en que la factura se había leído acotada tres líneas
  // arriba. Acá pesa más que en otros sitios, porque una constancia de evento
  // tributario es lo que sostiene la deducibilidad de un gasto ante la
  // autoridad.
  "goods_receipts", "ct_remissions", "si_tax_events", "client_deliveries",
  "fx_settings", "vet_inspections", "doc_template_overrides",
  // ─── GOS-241 · Retenciones, conceptos, certificados y órdenes de servicio ─
  //
  // Las cuatro se midieron y **ya filtraban bien**: el módulo de retenciones se
  // construyó con alcance desde su primer día, y la prueba de conducta lo
  // confirma —la empresa B no ve ni toca la retención de A, que es la plata que
  // GLV responde ante la DIAN si no la practica—. Entran al registro para que
  // una consulta nueva no pueda abrirlas.
  //
  // `rt_certificate_lines` NO entra, y no es deuda: es una tabla de UNIÓN entre
  // la retención y su certificado, sin columna propia. Sus tres consultas
  // derivan el alcance del padre, que sí está acotado. Registrarla pediría un
  // filtro por una columna que no existe.
  "rt_withholdings", "rt_concepts", "rt_certificates", "svc_orders",
  // ─── GOS-237 · LAS CUATRO TABLAS QUEDAN REGISTRADAS ──────────────────────
  //
  // Cierra la cadena que arrancó en GOS-228: `operations` → `documents` →
  // `tasks` → `commercial_quotes`. Las cuatro tienen columna de empresa,
  // estampado al crear, atribución de lo viejo derivada del dato y prueba de
  // conducta propia; y desde ahora la detectora de fugas vigila cada consulta
  // que las toque, así que la fuga no puede volver por una consulta nueva.
  //
  // Eran 40 marcas en 6 archivos y quedaron en CERO. Dos de las que parecían
  // marcas eran defectos: la guarda de todo el módulo de logística no miraba
  // la empresa, y cinco altas creaban tareas sin dueño.
  //
  // Y tres consultas quedan GLOBALES A PROPÓSITO, con su motivo escrito en el
  // sitio: el escalamiento de tareas vencidas —que tiene que ver todo para
  // avisar de todo—, la guarda de integridad del borrado de clientes, y los
  // productos cotizados al propio cliente en su portal.
  "operations", "documents", "tasks", "commercial_quotes",
  // ─── GOS-240 · Lo que falta para registrar `charter_fixtures` ─────────────
  //
  // La conducta del módulo quedó cerrada y medida: fixtures, viajes, actas,
  // eventos de laytime, financieros, alertas y el tablero. Siete pruebas de
  // conducta entre `fletamentos-` y `viajes-no-cruzan-empresa`, cada una medida
  // en los dos sentidos.
  //
  // Lo que impide registrar la tabla es de FORMA, no de conducta: casi todos
  // los filtros de este módulo llegan **interpolados** desde un ayudante, y la
  // detectora lee el TEXTO de la consulta. Escribirlos literales son unos 25
  // sitios de un solo archivo —el mismo trabajo que se hizo en operaciones,
  // documentos y tareas—, y va en su ciclo para no hacerlo de prisa al final
  // de uno largo.
  //
  // ─── GOS-238 · `charter_fixtures` todavía no entra, Y ESTÁ MEDIDO ─────────
  //
  // La fuga se cerró donde pesa y está defendida por
  // `tests/fletamentos-no-cruzan-empresa.test.js`: la lista, el detalle y las
  // dos escrituras. La prueba da 3 rojas si se le quita el filtro a las
  // lecturas y 1 si se le quita a las escrituras, medido en los dos sentidos.
  //
  // Registrarla marca **25 consultas más**, todas del mismo módulo y repartidas
  // entre sus tablas satélite: los viajes del buque (`vessel_voyages`), las
  // alertas del fletamento, los financieros del viaje, las versiones del
  // contrato y su bitácora. Ninguna de esas tiene columna propia: cuelgan del
  // fixture.
  //
  // Es un sub-frente con la misma forma que los anteriores y va en su ciclo.
  // ─── GOS-235 · LAS TRES SIGUEN FUERA, Y EL TRINQUETE YA ESTÁ A 27 ─────────
  //
  // `operations`, `documents` y `tasks` tienen su columna, su estampado y su
  // prueba de conducta. Lo que falta para registrarlas es que la detectora deje
  // de marcar consultas: eran **40 en 6 archivos** y van **27 en 4**.
  //
  // Cerrado en este ciclo: tareas (la lista, que estaba marcada dos veces —una
  // por el arreglo de condiciones y otra por la concatenación—), clientes (el
  // conteo de operaciones y las tareas del cliente), gobernanza (la consulta de
  // supervisión), el tablero de indicadores, y **dos altas que creaban tareas
  // SIN empresa**: la de una discrepancia de conteo, que ahora la hereda del
  // evento, y la de activación de un cliente, que la hereda de quien activa.
  //
  // Queda: **comercial (20)** y **logística de operaciones (5)**. Las otras dos
  // marcas —`price-center` y `users`— son de tablas hijas de otras madres y no
  // dependen de esto.
  //
  // ─── GOS-233 · `documents` sigue fuera, y el motivo cambió ────────────────
  //
  // Las cuatro consultas que GOS-232 dejó medidas están cerradas: el tablero y
  // los últimos documentos de finanzas, la lectura de vuelta al crear, los
  // documentos de una operación, y —la que importaba— vincular un documento
  // AJENO a una cotización propia, que era una fuga de ESCRITURA: el UPDATE le
  // metía `quote_id` dentro del documento de otra empresa.
  //
  // Lo que ahora impide registrarla es otra cosa: `documents` es madre de
  // `tasks` —por `doc_id`— y registrarla hace que la detectora vigile también a
  // las tareas, que marcan **40 consultas en 6 archivos**: 18 en comercial, 8
  // en tareas, 6 en clientes, 4 en logística, 3 en gobernanza y 1 en evidencia
  // visual.
  //
  // GOS-287 · ESTA NOTA ESTABA DESACTUALIZADA Y LA CAZÓ UNA PRUEBA.
  //
  // Decía que «`tasks` no tiene columna de empresa propia: cuelga de la
  // operación y del documento». La TIENE, y además la tabla **ya está
  // registrada** en la lista de arriba. Lo que quedaba pendiente no era la
  // columna: era el repaso de las 40 consultas.
  //
  // Lo que el repaso destapó, medido: dos escrituras —el aviso de un lead de
  // cotización y el de revisión de proveedor— creaban la tarea SIN estampar la
  // empresa, y una tarea con empresa nula no la ve ninguna consulta acotada, ni
  // siquiera su propio destinatario. O sea que ese aviso caía en el vacío.
  // Cerrado en GOS-287 estampando la empresa de quien debe atenderla.
  //
  // ─── GOS-232 · `documents` tampoco entra todavía, y también está medido ───
  //
  // La fuga se cerró y está defendida por `tests/documentos-no-cruzan-empresa.
  // test.js`, que da 6 afirmaciones rojas si se le quita el filtro. La tabla
  // ganó columna de empresa, se estampa al crear, y las filas viejas quedaron
  // atribuidas por su operación o por su agente.
  //
  // Registrarla acá marca **12 consultas más**: 6 en comercial, 2 en
  // operaciones, 2 en finanzas y 2 en documentos. Son pocas y van en el ciclo
  // siguiente; lo que no se hace es meterlas de prisa al final de un ciclo
  // largo, porque comercial es el área de cotizaciones y proformas.
  //
  // ─── GOS-228 · `operations` NO entra todavía, Y ESTÁ MEDIDO ───────────────
  //
  // La fuga se cerró: la lista, el detalle y el cambio de estado ahora filtran
  // por empresa, y lo mismo en los cuatro sitios de finanzas y el conteo de la
  // ficha del cliente. El agujero más grande era `canViewOperation`, que decía
  // «sí» a cualquier director y a cualquier nivel 70 o más SIN mirar la
  // empresa: el rango no es la frontera. La conducta está defendida por
  // `tests/operaciones-no-cruzan-empresa.test.js`, que falló 5 de 7 antes.
  //
  // LO QUE FALTA, CON SU NÚMERO: registrar la tabla acá hace que la detectora
  // vigile también a sus HIJAS —`documents` y `tasks`—, y eso marca
  // **44 consultas en 11 archivos**: 14 en documentos, 8 en tareas, 6 en
  // clientes, 4 en logística, 4 en comercial, 3 en gobernanza y 5 repartidas.
  //
  // Registrarla hoy dejaría la suite roja, y hacer 44 sitios de un tirón para
  // que el trinquete cierre es exactamente cómo se rompe lo que funciona. Va en
  // su propio ciclo, empezando por documentos y tareas, que son las dos que
  // pesan. La medición queda escrita para que el número no se pierda.
  // GOS-224 · P3 · Conciliación bancaria. `acc_bank_lines` NO entra: es hija
  // del extracto y no tiene columna propia —su alcance es el de su padre—.
  "acc_bank_accounts",
  "acc_bank_statements",
  // ─── GOS-223 · P3 · El libro propio ───────────────────────────────────────
  //
  // Tres empresas en tres países con tres marcos contables. Un catálogo
  // compartido haría que la misma cuenta signifique cosas distintas y que el
  // balance de una sume cuentas de otra. La columna va desde el primer día:
  // separar ahora es reversible, unir después no.
  "acc_accounts",
  "acc_periods",
  "acc_vouchers",
  // ─── GOS-220 · El costeo de agronegocios ──────────────────────────────────
  //
  // La escritura estampaba la empresa desde GOS-130 y NINGUNA de las dos
  // lecturas la filtraba: columna llena que no decidía nada. Lo que se leía es
  // la estructura de costo —FOB, flete, tributos, merma, margen, precio de
  // venta por tonelada—, o sea aquello con lo que se compite. Prueba de
  // conducta en `tests/costeo-de-agro-no-cruza-empresa.test.js`.
  "agro_costings",
  "operations_spine",
  // GOS-491 · El costeo de la operación. Es la estructura de costo con la que
  // se compite: que una empresa del grupo vea la de otra es la fuga que más
  // cuesta de todas.
  "operation_costings",
  "operation_costing_lines",
  // GOS-493 · La revisión legal del contrato. Qué dijo el abogado de un
  // contrato de otra empresa del grupo no es asunto de nadie más.
  "spa_revisiones_legales",
  // GOS-494 · Las entregas de un contrato. Cuánto lleva despachado un contrato
  // de otra empresa del grupo es información comercial, no de dominio común.
  "spa_entregas",
  "spa_excesos",
  "import_costings",
  // ─── GOS-200 · Las dos tablas del sistema de gestión ──────────────────────
  //
  // `mg_audits` y `mg_findings` tenían la columna desde su alta y NINGUNA
  // consulta la filtraba. Con el número de una auditoría ajena se leía su
  // porcentaje de cumplimiento, se le respondían los ítems y se le REGENERABA
  // la lista de verificación, que borra los que están sin responder: no era una
  // lectura indebida, era vaciarle el trabajo a otra empresa. Y las dos listas
  // —auditorías y hallazgos— salían completas, así que el panel de una empresa
  // mostraba las no conformidades de las otras dos del grupo.
  //
  // El detector no lo veía porque este registro es el que decide qué vigila, y
  // una tabla con columna propia tampoco entra a la deuda heredada: quedaba en
  // el hueco entre las dos detectoras. Medido: hay 31 tablas con columna de
  // organización fuera de este registro, y están nombradas en
  // `docs/COLA_DE_TRABAJO.md` para revisarlas una por una.
  //
  // Se registran acá DESPUÉS de que sus consultas filtran, que es la regla de
  // esta lista: registrarlas antes las declararía cubiertas sin estarlo.
  "mg_audits",
  "mg_findings",
  // GOS-201 · `cj_funds`, el saldo de caja menor. YA estaba acotada en todas
  // sus consultas menos una —la lectura del saldo para el aviso de reactivación
  // se salvaba por el vecindario, con el fondo llegando de una fila ya
  // acotada—, así que esto no cierra un hueco: pone bajo vigilancia una
  // convención que hoy se cumple a mano. `cj_documents` lleva años registrada y
  // el fondo que la respalda no lo estaba.
  "cj_funds",
  // GOS-202 · `prof_credentials`. Tampoco era un hueco: de sus nueve consultas,
  // las tres que reciben un id de la petición filtran, y las tres están medidas
  // en las dos direcciones por `tests/credencial-no-cruza-empresa.test.js`.
  // Entra al registro porque lo que decide no es administrativo: una credencial
  // VERIFICADA habilita a firmar un dictamen veterinario y una de BAJA bloquea
  // al profesional, así que verificar o dar de baja la de otra empresa es
  // decidir quién firma allá.
  //
  // Los BARRIDOS de vencimiento cruzan las tres empresas A PROPÓSITO —avisan
  // antes de que alguien quede bloqueado de golpe, que es la mitad de la
  // respuesta 18 del dueño— y por eso llevan su alcance escrito en el archivo.
  "prof_credentials",
  // GOS-203 · `fx_declarations`, la declaración de cambio. Tampoco era un
  // hueco: `propia()` acota la lectura y la prueba de conducta lo midió. Pero
  // sus tres escrituras se salvaban POR EL VECINDARIO, y lo que se le responde
  // al Banco de la República sobre las divisas de una exportación no puede
  // depender de que una guarda siga estando cerca. Ahora las tres derivan su
  // filtro al lado y dicen si no cambiaron nada.
  "fx_declarations",
  // GOS-204 · `purchase_orders` y `purchase_requests`. Acá SÍ había defecto, y
  // distinto a los tres ciclos anteriores: el tablero ejecutivo calculaba su
  // filtro de empresa, lo usaba para el inventario, y tres de sus cifras lo
  // ignoraban. Las dos de conteo daban un número de otra empresa presentado
  // como el suyo —y sobre eso se decide—; la tercera era la LISTA de órdenes
  // vencidas con el NOMBRE DEL PROVEEDOR de las otras dos empresas del grupo.
  "purchase_orders",
  "purchase_requests",
  // GOS-205 · `doc_issuances`, el registro de los soportes que GOS emite: el
  // acta de recibo de un descargue, la entrega de dotación, el informe de
  // operación. Tenía columna de empresa y NADA la filtraba: ni la lectura, ni
  // la reimpresión, ni la ANULACIÓN, ni las cuatro listas. Medido con prueba de
  // conducta antes de tocar el código: la empresa B anulaba y reimprimía el
  // soporte de A, y el sistema lo mostraba anulado CON MOTIVO, así que parecía
  // una decisión de A.
  "doc_issuances",
  // GOS-206 · `rt_certificates`, los certificados de retención. El certificado
  // es el papel que el VENDEDOR usa en su declaración, así que su integridad y
  // su dueño importan. Ya estaba acotada: la lectura filtra y la anulación va
  // detrás de esa lectura. Entra al registro para que siga estándolo.
  "rt_certificates",
  // GOS-216 · `mg_trainings`. Nació sin columna de organización y la recibió al
  // construir su alta: el trinquete de consecutivos marcó mi primera versión
  // porque numeraba COMPARTIDO, y en este sistema toda serie de documento es por
  // empresa. La asistencia es hija y se acota por ella —lleva nombres y
  // documentos de la gente, que es de cada empresa—.
  "mg_trainings",
  // GOS-217 · `mg_risks` y `mg_management_reviews`, por lo mismo que las
  // capacitaciones y con un argumento más fuerte que la convención: SEPARAR
  // AHORA ES REVERSIBLE; UNIR DESPUÉS NO. Si el dueño contesta que las tres
  // empresas comparten un solo sistema certificado (pregunta 23), volver a
  // verlo junto es cambiar un filtro; si lo hubiera dejado compartido y la
  // respuesta es la contraria, las filas ya estarían mezcladas y nadie podría
  // decir cuál era de quién.
  //
  // `mg_audit_programs` NO entra: su clave es UNIQUE(year), así que darle
  // empresa exigiría cambiar esa clave a (año, empresa) y eso cambia la regla
  // «un programa por año», que no me toca decidir.
  "mg_risks",
  "mg_management_reviews",
  // GOS-39 · `dsc_documents` nace con su propia columna de organización, así
  // que es alcance de primera clase y no deuda heredada.
  //
  // Se registra acá a propósito, aunque lo vuelve MÁS estricto: el detector de
  // fugas va a exigir `organization_id` en cada consulta que la toque. Es lo
  // correcto —un documento soporte es el papel con el que una empresa defiende
  // una deducción, y no debe cruzar de una empresa del grupo a otra— y es la
  // única forma de que no se sume a la deuda de las 238 tablas sin alcance.
  "dsc_documents",
  // GOS-41 · `cj_documents` igual: nace con su columna de organización.
  //
  // Cada peso que entra y sale de una empresa del grupo es suyo, y el saldo de
  // un fondo de caja menor no puede verse ni cargarse desde otra. Registrarla
  // acá hace que el detector exija el filtro en cada consulta, que es lo que
  // quiero: es más fácil olvidarlo en la consulta número doce que en la primera.
  "cj_documents",
  // ─── GOS-70 · Las cuatro tablas de operación portuaria ────────────────────
  //
  // `routes/portOps.js` tenía DIECISIETE de las 63 fugas de alcance heredado,
  // el archivo con más de todo el sistema, y eran la orden de cargue, la visita
  // del camión, el tiquete de báscula y el movimiento de bodega: el centro del
  // negocio. Un usuario de una empresa del grupo podía leer y modificar la
  // orden de cargue de otra.
  //
  // Tienen ahora columna propia —no se acotan por el padre, porque
  // `operation_id` no la escribe nadie: defecto 17 de la auditoría, abierto—
  // así que se registran acá y el detector ESTRICTO exige el filtro en cada
  // consulta que las toque. Es lo que las saca de la deuda heredada en vez de
  // administrarla.
  "loading_orders",
  "truck_visits",
  "weight_tickets",
  "warehouse_movements",
  // GOS-162 · Las dos hijas de la visita, con columna propia desde ahora.
  //
  // Estaban acotadas por la visita —y la planilla no lo estaba en absoluto
  // hasta GOS-161—, así que su alcance dependía de que la ruta exigiera la
  // visita. Con columna propia dependen de la forma de los datos, y
  // registrarlas acá es lo que pone a las detectoras de fuga a vigilarlas:
  // sin el registro, la columna existiría y nadie comprobaría que se usa.
// ─── GOS-167 · `users`, la tabla de la que sale la empresa de todos ─────────
//
// POR QUÉ NO ESTABA, Y POR QUÉ ENTRA AHORA
//
// `users` tiene `organization_id` desde la fase de aislamiento y nunca se
// registró. Las detectoras solo examinan las tablas del registro, así que la
// tabla BASE del modelo de alcance era la única sin vigilancia, y eso costó
// cuatro ciclos seguidos de fugas encontradas de a una:
//
//   GOS-164 · el directorio, y desactivar a alguien de otra empresa
//   GOS-165 · dos directorios más y un selector de asignación
//   GOS-166 · siete rutas que administraban a una persona por su id, tres de
//             ellas cambiándole el cargo, las funciones o las dimensiones
//
// Cada ciclo cerré una FORMA y el siguiente encontró otra. La causa raíz no era
// ninguna de las formas: era que nadie miraba la tabla.
//
// REGISTRARLA NO CAMBIA LA CONDUCTA, y lo comprobé antes de tocarla: este
// registro lo leen las detectoras y `assertOwned`, que no tiene un solo
// llamador vivo en todo el sistema. Así que el riesgo no era romper el inicio
// de sesión —que es lo que me hizo aplazarlo dos veces— sino el triaje de las
// consultas que quedan marcadas. Ese triaje está hecho, consulta por consulta,
// y cada decisión escrita en su sitio.
  "users",
  "dispatch_sheets",
  "exit_passes",
  // GOS-71 · La operación que se le reporta al cliente.
  //
  // Ocho consultas la tocaban sin comprobar de qué empresa era. De ella cuelgan
  // los documentos que el cliente VE —`operation_documents`— y las entregas que
  // se le hacen, así que acotarla acota las dos: las dos hijas se alcanzan solo
  // a través de ella.
  "client_operations",
  // GOS-526 · Las conversaciones con el cliente.
  //
  // Adentro hay texto escrito a mano: lo que un cliente le contó a GLV de su
  // negocio, lo que GLV le contestó, qué pidió y cuándo. Verlo desde otra
  // empresa del grupo es leerle la correspondencia a un cliente que no es suyo,
  // y eso es peor que ver las columnas de su embarque.
  //
  // `client_messages` NO entra a esta lista, y es a propósito: no tiene empresa
  // propia y se alcanza SOLO a través de su hilo. Darle una columna de empresa
  // sería tener el dato dos veces y dos oportunidades de que no coincidan.
  "client_threads",
  // GOS-72 · El despacho terrestre y la liquidación de tarifa portuaria.
  //
  // Un despacho lleva la placa, el conductor, el flete y la carga: verlo desde
  // otra empresa del grupo es ver su operación entera. Una liquidación es lo
  // que se le cobra a un cliente: aprobarla desde otra empresa es mover plata
  // ajena.
  "ct_dispatches",
  "tariff_settlements",
  // GOS-72 · El acta de recibo. Nació con columna propia en GOS-66 y sus
  // consultas ya estaban filtradas; faltaba registrarla, y mientras no lo
  // estuvo el detector la contaba como deuda heredada de `ct_dispatches`.
  "ct_receptions",
  // ─── GOS-73 · Las dos hijas del despacho que el padre no puede responder ──
  //
  // El anticipo de flete es plata que sale: verlo o legalizarlo desde otra
  // empresa del grupo es mover caja ajena, y el consolidado por transportadora
  // —`advancesByCarrier`— sumaba las cuatro empresas en una sola cifra que
  // alguien usa para cobrarle a un transportador.
  //
  // La cola del RNDC lleva el radicado del manifiesto, que es con lo que el
  // conductor responde en un puesto de control.
  //
  // Las dos tienen `dispatch_id` NULLABLE y de verdad llega nulo, así que no
  // se pueden acotar por el padre: columna propia. `ct_events` y
  // `ct_delivery_issues`, con `dispatch_id` NOT NULL, NO entran acá —se acotan
  // por el despacho y la detectora heredada las vigila por ese camino—.
  "ct_advances",
  "ct_rndc_queue",
  // ─── GOS-83 · La solicitud de autorización ────────────────────────────────
  //
  // Es el módulo que gobierna las aprobaciones, incluidos los topes de dinero.
  // `dossier(requestId)` no recibía usuario, así que cualquiera con
  // `authority.VER` leía la solicitud de otra empresa: asunto, importe,
  // descripción, quién la pidió y la cadena de aprobadores con nombres.
  //
  // La tabla YA tenía la columna, escrita desde el cuerpo de la petición y
  // nunca leída. Registrarla acá hace que la detectora estricta exija el
  // filtro en cada consulta que la toque, que es lo que faltaba: mientras no
  // estuvo registrada, NINGUNA de las tres detectoras la miraba.
  "authorization_requests",
  // ─── GOS-85 · La factura electrónica ──────────────────────────────────────
  //
  // Era la última de la deuda de alcance, y la que esperaba una respuesta del
  // dueño: una factura emitida no se reasigna de empresa sin más. Contestó que
  // todas las que existen son de GLV Services SAS y no de la de Miami.
  //
  // Una factura es el documento con el que una empresa responde ante la DIAN.
  // Verla, numerarla o transicionarla desde otra empresa del grupo es tocar su
  // relación con la autoridad tributaria.
  "fe_documents",
  // ─── GOS-133 · La resolución de la DIAN ───────────────────────────────────
  //
  // Se registra acá, así que el detector ESTRICTO exige el filtro en cada
  // consulta que la toque. Es lo correcto y lo medí: sin alcance, la empresa
  // de Brasil numeraba su factura contra la resolución de Colombia y se
  // llevaba un número de SU rango autorizado. La DIAN expide la resolución a
  // UN NIT, y el hueco que queda en la numeración del titular es sancionable.
  "fe_resolutions",
  // GOS-94 · La contingencia de facturación nace con columna propia: una falla
  // tecnológica en el proveedor de GLV Services SAS no excusa a la de Miami,
  // que responde ante otra autoridad. Si esta consulta cruzara de empresa, una
  // factura transmitida tarde quedaría amparada en la contingencia de otra.
  "fe_contingencies",
  // ─── GOS-102 · Nómina ─────────────────────────────────────────────────────
  //
  // El salario de un cargo y la dedicación de personal a una operación son
  // dinero de UNA empresa, y de los más sensibles que hay: el salario de los
  // cargos de GLV Services SAS no se ve desde Miami ni al revés.
  //
  // `pr_legal_rates` NO entra, y es a propósito: son las tarifas legales de un
  // PAÍS —el salario mínimo colombiano, el FGTS brasileño— y no pertenecen a
  // ninguna empresa. Acotarlas por empresa obligaría a cargar tres veces el
  // mismo decreto y a que las tres copias se desfasaran.
  "pr_position_salaries",
  "pr_operation_dedications",
  // ─── GOS-109 · El documento comercial ─────────────────────────────────────
  //
  // La proforma y la factura comercial. El auditor de seguridad las leía,
  // emitía y anulaba desde otra empresa del grupo, con 200 en las tres.
  //
  // El eje de alcance de datos —`financeManager`, que decide si alguien ve los
  // documentos de los demás— devolvía verdadero porque era gerente financiero
  // DE SU empresa. Son dos ejes distintos y hacían falta los dos.
  //
  // `legal_entities` entra con ella. Tenía la columna desde GOS-95 —las tres
  // sedes sembradas apuntan a las tres empresas del grupo— y NADIE la leía: el
  // desplegable de sedes mostraba las tres a todo el mundo, así que una
  // empresa podía emitir su proforma con la razón social y el NIT de otra. Es
  // el mismo patrón que la solicitud de autorización de GOS-83: columna
  // escrita y nunca consultada, que es la peor de las tres situaciones, porque
  // parece acotada.
  "commercial_documents",
  "legal_entities",
  // ─── GOS-108 · El inventario de insumos ───────────────────────────────────
  //
  // Las tres raíces: la bodega, el artículo y el movimiento. Lo encontró el
  // auditor adversario y lo midió: el administrador de una empresa del grupo
  // veía el inventario valorizado de otra, lo ajustaba a cero con causa MERMA
  // y le cambiaba la moneda de valorización.
  //
  // Lo que hay que recordar de este caso es POR QUÉ ninguna detectora lo vio:
  // las tres tablas no tenían la columna, y una tabla sin columna no está en
  // esta lista ni en GLOBAL_TABLES, así que es invisible para las tres a la
  // vez. Mismo punto ciego que las once de SST.
  //
  // Las hijas —warehouse_locations, inventory_lots, inventory_reservations— NO
  // van: se alcanzan solo por su padre.
  "warehouses",
  "inventory_items",
  "inventory_movements",
  // ─── GOS-86 · El proveedor ────────────────────────────────────────────────
  //
  // Nace registrada, no migrada. Es la lección de las trece tablas que hubo
  // que acotar después —de GOS-70 a GOS-85— y sobre todo de la factura
  // electrónica, cuyas diecisiete consultas esperaron una respuesta del dueño
  // porque la columna no existía desde el principio.
  //
  // Con quién trabaja una empresa del grupo, qué le paga y qué le debe es suyo.
  "suppliers",
  // GOS-88 · La factura del proveedor. Es una cuenta por PAGAR: verla o
  // aprobarla desde otra empresa del grupo es mover su caja.
  "supplier_invoices",
  // GOS-74 · El lote de animales.
  //
  // Un dictamen veterinario colgado del lote de otra empresa es el peor
  // resultado posible: ese lote embarcaría con un dictamen que su veterinario
  // nunca emitió. Y la mortalidad del lote es la cifra con la que una
  // autoridad sanitaria decide si vuelve a autorizar una ruta.
  "animal_lots",
  // ─── GOS-56 · Las ocho tablas padre de SST ────────────────────────────────
  //
  // Se registran para que la detectora estricta exija `organization_id` en cada
  // consulta que las toque. Es lo que quiero, y es lo que hace falta: estas
  // once tablas estuvieron INVISIBLES para las dos detectoras durante todo el
  // proyecto, porque la estricta solo mira las tablas de esta lista y una tabla
  // sin la columna nunca entraba.
  //
  // El punto ciego era la ausencia de la columna, no la consulta. Registrarlas
  // acá es lo que cierra el punto ciego, no el filtro de cada consulta: sin
  // esto, la consulta número treinta y uno se olvida y nada falla.
  //
  // Las cuatro hijas —sst_inspection_items, sst_plan_activities,
  // sst_self_assessment_items y los adjuntos— NO van: su alcance viene del
  // padre por la clave externa, y la detectora de deuda heredada ya las vigila
  // por ese camino.
  "sst_hazards",
  "sst_work_permits",
  "sst_inspections",
  "sst_ppe_deliveries",
  "sst_incidents",
  "sst_medical_exams",
  "sst_annual_plans",
  "sst_self_assessments",
  // ─── GOS-254 · LO QUE NO SE REGISTRA, Y NO ES UNA TAREA PENDIENTE ─────────
  //
  // `rt_certificate_lines` —las líneas de un certificado de retención— estuvo
  // cuatro ciclos en mis informes como «pendiente de registro». Al medirla
  // resultó que NO debe registrarse, y la diferencia importa: una tarea
  // pendiente se hace, una decisión se escribe.
  //
  // Es una tabla de ENLACE pura: une un certificado con una retención, y las
  // dos tienen su propia columna de empresa. Darle una tercera copia del dato
  // crea la posibilidad de que CONTRADIGA a sus padres, y entonces la misma
  // fila pertenecería a tres empresas según a cuál se le pregunte. Es el mismo
  // criterio que `count_evidence_links` en GOS-244.
  //
  // Su alcance ES el de sus padres, y está comprobado: el INSERT y la lectura
  // cuelgan del certificado que la propia transacción acaba de crear con su
  // empresa, y la subconsulta de `routes/withholdings.js` va correlacionada a
  // una consulta de `rt_withholdings` que sí está acotada. La detectora de
  // alcance heredado la vigila por ese camino, que es el correcto.
  //
  // ─── GOS-379 · LAS TRES DE LAYTIME TAMPOCO SE REGISTRAN, Y ESTA COMPROBADO ─
  //
  // `laytime_events`, `laytime_calculations` y `statements_of_facts` --los
  // eventos del puerto, el computo de demoras y el acta de hechos-- cuelgan del
  // VIAJE, y el viaje deriva su alcance del contrato de fletamento por la union.
  // Darles columna propia seria el mismo error que arriba: una tercera copia del
  // dato que puede contradecir a sus padres.
  //
  // La diferencia con `rt_certificate_lines`, y por eso esto no es solo una nota:
  // alli el filtro va CORRELACIONADO dentro de la consulta, y aca las trece
  // consultas leen por `voyage_id=?` sin unirse a nada. O sea que estaban a
  // salvo unicamente porque el id les llegaba de `viajePropio`, la puerta que si
  // filtra. Protegidas por el VECINDARIO, no por si mismas.
  //
  // Lo que cerro GOS-379 no fue la forma de las consultas sino la garantia:
  // cuatro pruebas de conducta, una por cada puerta --agregar evento, leerlos,
  // firmar el acta y disparar el computo--, cada una comprobando el rechazo Y
  // que no haya quedado escrito. Saboteado el filtro de `viajePropio`, las
  // cuatro se ponen rojas; es lo que hace que la dependencia deje de ser una
  // suposicion.
  //
  // Lo que esta en juego no es administrativo: la demora se cobra o se paga por
  // horas de muelle, y el acta de hechos es el documento con el que se sustenta
  // el reclamo.
  //
  // Lo mismo vale para `count_evidence_links`: las dos quedan nombradas acá
  // para que nadie vuelva a buscarlas en la lista de pendientes.

]);

// Tablas que son catálogo compartido y NO llevan alcance, con el motivo.
// Está escrito para que nadie tenga que adivinar si falta la columna o si
// sobra la pregunta.
const GLOBAL_TABLES = {
  country_catalog:    "Catálogo de países: el mismo para todos.",
  product_catalog:    "Catálogo maestro de productos.",
  meat_products:      "Catálogo de cortes y subpartidas.",
  animal_species:     "Catálogo de especies.",
  modules:            "Catálogo de módulos de la plataforma.",
  permissions:        "Catálogo de permisos.",
  functions:          "Catálogo de funciones.",
  sod_risks:          "Catálogo de riesgos de segregación.",
  export_cert_schemes: "Esquemas de certificación: norma externa.",
  cert_bodies:        "Certificadoras: entidades externas.",
  organizations:      "La tabla de inquilinos no se filtra por inquilino.",
  vet_authorities:    "Autoridades sanitarias: entidades externas.",
  operation_stage_catalog: "Catálogo de etapas de la cadena.",

  // ─── GOS-380 · NUEVE QUE SON VOCABULARIO O NORMA, NO DATO DE EMPRESA ───────
  //
  // Estaban sin columna, sin registrar y sin declarar: invisibles para las tres
  // detectoras. Que una tabla no aparezca en ninguna lista no significa que este
  // bien; significa que nadie dijo nada de ella. Declararlas acá no las «abre»:
  // dice POR QUE son las mismas para las tres empresas, que es lo que obliga esta
  // estructura --el valor del objeto es el motivo, no un comentario--.
  //
  // Las tres del eje de permisos son el vocabulario con el que el propio sistema
  // decide quien puede que: si cada empresa tuviera el suyo, conceder una funcion
  // en una no significaria lo mismo que en otra.
  role_permissions:   "Que permisos trae cada rol: vocabulario del sistema.",
  function_permissions: "Que permisos trae cada funcion del eje aditivo.",
  sod_risk_functions: "Que funciones son incompatibles entre si: la regla de segregacion.",

  // Norma externa. Ninguna de estas tres la escribe GLV: las escribe la ley o la
  // autoridad del pais de destino, y son iguales para quien exporte desde donde
  // sea. Separarlas por empresa crearia la posibilidad de que una tenga la regla
  // vieja --y la regla vieja de densidad de ganado o de certificado de destino es
  // un embarque rechazado en el puerto de llegada--.
  reg_density_rules:  "Densidad de carga de ganado vivo: norma, no politica de GLV.",
  destination_cert_requirements: "Que exige cada destino: lo fija la autoridad de destino.",
  dsc_jurisdiction_rules: "Reglas por jurisdiccion: norma externa.",
  cj_uvt:             "Valor de la UVT por anio: lo fija la DIAN, no GLV.",

  // Plantillas y requisitos: el mismo libreto para el grupo.
  logistics_task_templates: "Plantillas de tareas logisticas: libreto comun.",
  mg_requirements:    "Requisitos del sistema de gestion: los fija la norma certificada.",
};

// ─── GOS-380 · LAS DOS QUE MI PROPIA SEÑAL MARCO MAL ─────────────────────────
//
// `doc_id_sequences` y `glv_code_sequences` salieron como «candidatas a catalogo
// compartido» en el barrido automatico --pocas filas, ninguna columna de dinero,
// ninguna de persona: todas las señales de un catalogo-- y NO LO SON. Son
// CONTADORES DE NUMERACION.
//
// Declararlas globales significaria que dos empresas comparten la misma serie de
// consecutivos, que es exactamente lo contrario de la regla que este sistema ya
// tiene: un despacho se numera `DSP-GLV-2026-00001`, con la empresa adentro,
// justamente para que no la compartan. Cinco ciclos de esta sesion se fueron en
// defender ese formato.
//
// Su alcance va por `entity_code` --GLV-CO, GLV-US, GLV-BR--, que lleva la
// empresa adentro. Lo que les falta no es declaracion: es que DOS rutas eligen
// la serie con el codigo escrito fijo (`routes/clients.js` y
// `services/suppliers.js` usan 'GLV-CO' y 'GLV-CO-PRO'), asi que las series de
// Miami y Brasil estan sembradas y ninguna ruta las consulta jamas. Queda
// nombrado acá en vez de declarado mal, porque una declaracion equivocada aquí
// apaga las tres detectoras sobre la numeracion.

class TenantError extends Error {
  constructor(code, detail) {
    super(detail);
    this.name = "TenantError";
    this.code = code;
    this.detail = detail;
  }
}

// ─── Resolución ──────────────────────────────────────────────────────────────

function organizationOf(user) {
  if (!user?.id) return null;
  const row = db.prepare(
    "SELECT organization_id, platform_operator FROM users WHERE id = ? AND active = 1")
    .get(user.id);
  if (!row) return null;
  return { organizationId: row.organization_id ?? null,
           platformOperator: !!row.platform_operator };
}

// El alcance de quien pregunta. `ok: false` significa "no se devuelve nada",
// nunca "se devuelve todo".
function scope(user) {
  const o = organizationOf(user);

  if (!o) {
    return { ok: false, error: "USUARIO_SIN_ALCANCE",
             detail: "No se pudo determinar la organización del usuario. " +
                     "Sin alcance no se devuelven datos." };
  }

  if (o.platformOperator) {
    // Puede cruzar la frontera. No es un permiso que se herede de un rol: es
    // una marca explícita en el usuario, y queda en el resultado para que
    // quien audite sepa que esta consulta no estuvo acotada.
    return { ok: true, organizationId: o.organizationId, crossOrg: true };
  }

  if (o.organizationId == null) {
    return { ok: false, error: "USUARIO_SIN_ORGANIZACION",
             detail: "El usuario no tiene organización asignada. Un usuario sin " +
                     "organización no es un administrador: está mal configurado." };
  }

  const org = db.prepare("SELECT id, code, status FROM organizations WHERE id = ?")
                .get(o.organizationId);
  if (!org) {
    return { ok: false, error: "ORGANIZACION_INEXISTENTE",
             detail: `La organización ${o.organizationId} del usuario no existe.` };
  }
  if (org.status !== "ACTIVA") {
    return { ok: false, error: "ORGANIZACION_NO_ACTIVA", status: org.status,
             detail: `La organización ${org.code} está ${org.status}.` };
  }

  return { ok: true, organizationId: org.id, organizationCode: org.code, crossOrg: false };
}

// ─── Filtro para una consulta ────────────────────────────────────────────────

// Devuelve el fragmento de WHERE y sus argumentos. Para un operador de
// plataforma devuelve un filtro vacío, lo que es correcto y deliberado.
function filterFor(user, { alias = "" } = {}) {
  const s = scope(user);
  if (!s.ok) return { ok: false, ...s };

  if (s.crossOrg) return { ok: true, sql: "", args: [], crossOrg: true };

  const col = alias ? `${alias}.organization_id` : "organization_id";
  return { ok: true, sql: `${col} = ?`, args: [s.organizationId], crossOrg: false };
}

// ─── GOS-74 · El filtro LISTO PARA PEGAR, en un solo sitio ───────────────────
//
// `filterFor` devuelve `{ ok, sql, args }`, y `sql` viene VACÍO para un
// operador de plataforma. Pegar eso directo en un WHERE produce `WHERE ` y un
// error de sintaxis, así que cada llamador tenía que traducirlo a `1=1`.
//
// Y lo hacían: CINCO servicios con la misma función copiada, bajo DOS nombres
// —`filtroDe` y `filtroDeUsuario`— con el mismo cuerpo. Es el defecto que este
// repositorio ya pagó cuatro veces: siete copias de la condición de vigencia,
// veintitrés del año del consecutivo, seis sembradores de despacho.
//
// Y esta vez cobró: la detectora de alcance heredado reconocía `filtroDeUsuario`
// y no `filtroDe`, así que `services/portOperations.js` aparecía como fuga
// teniendo el filtro puesto. Dos nombres para una cosa es una cosa que se
// vigila a medias.
//
// Hay dos formas porque hay dos llamadores: las rutas tienen el OBJETO del
// usuario y los servicios reciben su ID. Las dos llaman al mismo cuerpo.
function filtroDeActor(user, alias = "") {
  const f = filterFor(user, alias ? { alias } : {});
  // El `1=1` cuando no se puede resolver el alcance NO es un descuido, y es la
  // decisión que más merece estar escrita acá: devolver «no hay nada» ante una
  // llamada sin usuario convertiría un defecto de llamada en datos
  // desaparecidos, que es mucho más difícil de diagnosticar que un error.
  return { sql: f.ok ? (f.sql || "1=1") : "1=1", params: f.ok ? (f.args || []) : [] };
}

function filtroDeUsuario(userId, alias = "") {
  if (!userId) return { sql: "1=1", params: [] };
  return filtroDeActor({ id: userId }, alias);
}

// ─── GOS-87 · LA EMPRESA FUNDADORA, y por qué tiene nombre propio ───────────
//
// Siete sitios del sistema hacían, copiada a mano, esta consulta:
//
//   SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1
//
// Y la llamaban «la organización propia», en singular, porque hasta hoy había
// UNA. El dueño acaba de nombrar TRES —Colombia, Miami y Brasil, las tres del
// grupo— así que `PROPIA` dejó de querer decir «la única».
//
// QUÉ SIGNIFICA DE VERDAD ESTE VALOR
//
// Es el destinatario de las filas SIN AUTOR: lo que se creó antes de que
// existiera el alcance, lo que carga una tarea del sistema, lo que llega por
// un puente sin usuario. No es «la empresa por omisión para operar»: es
// «a quién pertenece lo que no sabemos de quién es».
//
// Y la respuesta correcta a eso es la empresa FUNDADORA —el id más bajo, que
// es Colombia— porque toda fila que existe se creó operando como GLV Services
// SAS. Eso lo confirmó el dueño al contestar que las facturas que ya existen
// son de Colombia y no de Miami.
//
// POR QUÉ UN NOMBRE Y NO SIETE COPIAS
//
// Porque siete copias de una regla es el defecto que este repositorio ya pagó
// cinco veces, y porque ahora que hay tres empresas una copia sin `ORDER BY`
// elige una distinta: eso ya pasó en la siembra de módulos de `db/database.js`
// y habría dejado a Miami y Brasil sin un solo módulo.
function organizacionFundadora() {
  return db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1")
    .get()?.id ?? null;
}

// NO HAY `organizacionesPropias()`, Y ES A PROPÓSITO
//
// La escribí junto con la de arriba, como su pareja natural: «la fundadora» y
// «todas las del grupo». El detector de «probado e inalcanzable» la encontró
// con cuatro usos en pruebas y CERO en el sistema.
//
// El único sitio que de verdad necesita recorrer las tres es la siembra de
// módulos de `db/database.js`, y ese no puede requerir este archivo —sería un
// ciclo, porque este requiere `db/database`—. Así que escribe su propia
// consulta, con su motivo anotado.
//
// Exportar una función «por si acaso» es cómo se crea código inalcanzable, que
// es el defecto que este repositorio más veces ha encontrado. Si algún día
// hace falta de verdad, se agrega con su llamador.

// ─── Pertenencia de un registro concreto ─────────────────────────────────────

// Comprueba que una fila es de la organización de quien pregunta, y deja
// constancia cuando no lo es. El registro importa: en una plataforma
// multi-inquilino el primer indicio de un problema de alcance es una ráfaga de
// estas filas, y sin registro no hay primer indicio.
function assertOwned(user, table, id, { ip = null } = {}) {
  if (!ORG_SCOPED.has(table)) {
    throw new TenantError("TABLA_SIN_ALCANCE",
      `${table} no está registrada como tabla con alcance de organización. ` +
      "Agregarla a ORG_SCOPED solo cuando tenga la columna y sus consultas la filtren.");
  }

  const s = scope(user);
  if (!s.ok) {
    logDenial({ user, targetOrgId: null, entity: table, entityId: id,
                reason: s.error, ip });
    return { ok: false, ...s };
  }

  const row = db.prepare(`SELECT organization_id FROM ${table} WHERE id = ?`).get(id);
  if (!row) return { ok: false, error: "NOT_FOUND" };

  if (s.crossOrg) return { ok: true, crossOrg: true };

  if (row.organization_id !== s.organizationId) {
    logDenial({ user, targetOrgId: row.organization_id, entity: table,
                entityId: id, reason: "OTRA_ORGANIZACION", ip });
    // Se responde NOT_FOUND, no FORBIDDEN. Un 403 confirma que el registro
    // existe, y eso ya es información que no corresponde: un competidor puede
    // enumerar identificadores y saber cuántas operaciones tiene el otro.
    return { ok: false, error: "NOT_FOUND" };
  }

  return { ok: true, crossOrg: false };
}

function logDenial({ user, targetOrgId, entity, entityId, reason, ip }) {
  try {
    const o = organizationOf(user);
    db.prepare(`INSERT INTO tenant_access_denials
      (user_id, user_org_id, target_org_id, entity, entity_id, reason, ip)
      VALUES (?,?,?,?,?,?,?)`)
      .run(user?.id ?? null, o?.organizationId ?? null, targetOrgId ?? null,
           entity ?? null, entityId == null ? null : String(entityId), reason, ip);
  } catch (e) {
    // GOS-263 · La negación nunca se detiene por el registro —eso se queda—
    // pero si el registro falla, la negación funciona y no queda prueba. Esta
    // tabla ES la auditoría del aislamiento entre las tres empresas.
    registrarSilencio("tenant_access_denials", e);
  }
}

function recentDenials({ limit = 100 } = {}) {
  return db.prepare(`SELECT d.*, u.username
    FROM tenant_access_denials d LEFT JOIN users u ON u.id = d.user_id
    ORDER BY d.id DESC LIMIT ?`).all(Math.min(Number(limit) || 100, 500));
}

// ─── Suscripción de módulos ──────────────────────────────────────────────────
//
// Lo que convierte GOS en un producto que se cobra: un módulo con la
// suscripción vencida no se abre, igual que una habilitación sanitaria vencida
// no deja embarcar.
function moduleActive({ organizationId, moduleCode, asOf = null }) {
  // ─── GOS-195 · EL DÍA DE LA OPERACIÓN, TAMBIÉN ACÁ ──────────────────────
  //
  // Era `new Date().toISOString()`, que es UTC. Lo que decide esta función es
  // si un módulo PAGADO se abre: con el reloj de UTC, una suscripción que vence
  // hoy se cerraba cinco horas antes de que venza, y una que empieza mañana
  // abría hoy.
  //
  // Lo encontró el detector que escribí en este mismo ciclo, después de haber
  // arreglado seis sitios a mano. Séptimo — y en el módulo de aislamiento, que
  // es el último lugar donde lo habría buscado leyendo.
  const today = asOf || fecha.hoy();

  // La organización propia tiene todos los módulos por definición, sin
  // depender de que alguien le haya sembrado la fila.
  //
  // No es una comodidad: es un arreglo. La siembra concedía a GLV los módulos
  // registrados HASTA ESE PUNTO del arranque, así que cualquier módulo que se
  // registrara después quedaba fuera. El defecto era especialmente
  // traicionero porque se corregía solo en el segundo arranque: fallaba en
  // una instalación nueva y funcionaba en la de desarrollo, que ya había
  // arrancado muchas veces.
  const org = db.prepare("SELECT kind FROM organizations WHERE id = ?").get(organizationId);
  if (org?.kind === "PROPIA") {
    const existe = db.prepare("SELECT 1 FROM modules WHERE code = ?").get(moduleCode);
    if (existe) return { ok: true, owner: true };
    return { ok: false, error: "MODULO_DESCONOCIDO", detail: `No existe el módulo ${moduleCode}.` };
  }

  const row = db.prepare(`SELECT * FROM organization_modules
    WHERE organization_id = ? AND module_code = ?`).get(organizationId, moduleCode);

  if (!row) {
    return { ok: false, error: "MODULO_NO_CONTRATADO",
             detail: `La organización no tiene contratado el módulo ${moduleCode}.` };
  }
  if (row.status !== "ACTIVO") {
    return { ok: false, error: "MODULO_SUSPENDIDO", status: row.status,
             detail: `El módulo ${moduleCode} está ${row.status}.` };
  }
  if (row.valid_until && row.valid_until < today) {
    return { ok: false, error: "SUSCRIPCION_VENCIDA", valid_until: row.valid_until,
             detail: `La suscripción al módulo ${moduleCode} venció el ${row.valid_until}.` };
  }
  if (row.valid_from && row.valid_from > today) {
    return { ok: false, error: "SUSCRIPCION_NO_INICIADA", valid_from: row.valid_from,
             detail: `La suscripción al módulo ${moduleCode} rige desde el ${row.valid_from}.` };
  }
  return { ok: true, subscription: row };
}

// Middleware: exige que la organización de quien pide tenga el módulo.
function requireModule(moduleCode) {
  return (req, res, next) => {
    const s = scope(req.user);
    if (!s.ok) return res.status(403).json({ ok: false, ...s });
    if (s.crossOrg) return next();

    const m = moduleActive({ organizationId: s.organizationId, moduleCode });
    if (!m.ok) return res.status(402).json({ ok: false, ...m });
    next();
  };
}

// ─── Altas ───────────────────────────────────────────────────────────────────

function createOrganization({ code, name, legalName = null, taxId = null,
                              country = null, kind = "CLIENTE",
                              timezone = null, baseCurrency = "COP" }) {
  if (!code || !name) return { ok: false, error: "CODIGO_Y_NOMBRE_REQUERIDOS" };

  const existing = db.prepare("SELECT id FROM organizations WHERE code = ?")
                     .get(String(code).toUpperCase());
  if (existing) return { ok: false, error: "CODIGO_EN_USO", id: existing.id };

  const info = db.prepare(`INSERT INTO organizations
    (code, name, legal_name, tax_id, country, kind, timezone, base_currency)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(String(code).toUpperCase(), name, legalName, taxId, country,
         kind, timezone, baseCurrency);

  return { ok: true, id: info.lastInsertRowid };
}

function grantModule({ organizationId, moduleCode, validFrom = null,
                       validUntil = null, seats = null, notes = null }) {
  const org = db.prepare("SELECT id FROM organizations WHERE id = ?").get(organizationId);
  if (!org) return { ok: false, error: "ORGANIZACION_INEXISTENTE" };

  const mod = db.prepare("SELECT code FROM modules WHERE code = ?").get(moduleCode);
  if (!mod) return { ok: false, error: "MODULO_DESCONOCIDO", moduleCode };

  db.prepare(`INSERT INTO organization_modules
    (organization_id, module_code, status, valid_from, valid_until, seats, notes)
    VALUES (?,?,'ACTIVO',?,?,?,?)
    ON CONFLICT(organization_id, module_code) DO UPDATE SET
      status = 'ACTIVO', valid_from = excluded.valid_from,
      valid_until = excluded.valid_until, seats = excluded.seats,
      notes = excluded.notes`)
    .run(organizationId, moduleCode, validFrom, validUntil, seats, notes);

  return { ok: true };
}

function modulesOf(organizationId) {
  return db.prepare(`SELECT om.*, m.name, m.mythic_name
    FROM organization_modules om
    LEFT JOIN modules m ON m.code = om.module_code
    WHERE om.organization_id = ? ORDER BY om.module_code`).all(organizationId);
}

// ─── GOS-131 · LA EMPRESA DE UNA PETICIÓN, PARA NUMERAR ─────────────────────
//
// Esto estaba escrito a mano, idéntico, en `routes/tariffs.js` y
// `routes/clientReports.js`:
//
//   const s = tenant.scope(req.user);
//   return s.ok ? (s.organizationId ?? null) : null;
//
// y los cuatro archivos que faltaban por migrar iban a ser la tercera, cuarta,
// quinta y sexta copia. Seis copias de tres líneas es como empieza cada una de
// las duplicaciones que este repositorio ya pagó.
//
// DEVUELVE NULO Y NO FALLA, A PROPÓSITO, Y SOLO SIRVE PARA NUMERAR
//
// Con alcance fallido devuelve nulo, y entonces el consecutivo sale sin
// segmento de empresa: la serie compartida, que es como estaba. Eso es
// correcto para NUMERAR —no se inventa una empresa para completar un
// formato— y sería un agujero para LEER o ESCRIBIR, donde fallar cerrado es
// la regla. Para eso están `scope`, `filterFor` y `assertOwned`, que sí
// deniegan.
function organizacionParaNumerar(req) {
  const s = scope(req?.user);
  return s.ok ? (s.organizationId ?? null) : null;
}

// ─── GOS-166 · ¿Puede este actor TOCAR a esta persona? ──────────────────────
//
// POR QUÉ ESTA FUNCIÓN VIVE ACÁ Y NO EN `authority.js`
//
// La escribió GOS-84 dentro de `services/authority.js` como `puedeSobre`, para
// que conceder o revocar autoridad no cruzara la frontera. Está bien razonada y
// NO estaba exportada.
//
// Resulta que la misma pregunta la tienen NUEVE rutas más: administrar los
// módulos de alguien, cambiarle el alcance de datos, asignarle un lead, verlo
// en el panel de administración. Todas reciben un id de usuario DE LA PETICIÓN
// y devuelven o cambian datos de esa persona.
//
// Copiarla sería la copia número diez de lo que este repositorio ya pagó cuatro
// veces. Y su sitio natural es acá: «de qué empresa es esta persona» es una
// pregunta de ALCANCE, no de autoridad. `authority.js` la sigue usando con su
// nombre de siempre, delegando.
//
// LAS TRES DECISIONES QUE TRAE DE GOS-84, Y QUE NO CAMBIO
//
// 1 · SIN ACTOR no se acota: es la llamada interna del propio motor, y la
//     convención del sistema es que leer sin actor devuelve la verdad.
// 2 · El OPERADOR DE PLATAFORMA cruza, porque es una marca del usuario.
// 3 · Y el error dice «USUARIO_NO_EXISTE» y no «es de otra empresa»:
//     distinguirlos diría qué usuarios tienen las otras empresas del grupo, que
//     es precisamente lo que la frontera protege.
function puedeSobreUsuario(actorId, sujetoId) {
  if (!actorId) return { ok: true, sinActor: true };
  const s = scope({ id: actorId });
  if (s.ok && s.crossOrg) return { ok: true, crossOrg: true };
  const a = empresaDeUsuario(actorId), b = empresaDeUsuario(sujetoId);
  if (a != null && b != null && a === b) return { ok: true };
  return { ok: false, error: "USUARIO_NO_EXISTE", userId: sujetoId };
}

function empresaDeUsuario(userId) {
  if (!userId) return null;
  // ALCANCE GLOBAL A PROPOSITO: es la consulta que RESUELVE la empresa de una
  // persona, así que no puede acotarse por la empresa de nadie. Es el mismo
  // motivo por el que este archivo entero está exento de la detectora de fugas.
  return db.prepare("SELECT organization_id FROM users WHERE id = ?")
           .get(userId)?.organization_id ?? null;
}

module.exports = {
  puedeSobreUsuario, empresaDeUsuario,
  organizacionParaNumerar,
  ORG_SCOPED, GLOBAL_TABLES, TenantError,
  organizationOf, scope, filterFor, filtroDeActor, filtroDeUsuario, assertOwned,
  organizacionFundadora,
  logDenial, recentDenials,
  moduleActive, requireModule,
  createOrganization, grantModule, modulesOf,
};
