// GOS-526 · Los textos del portal del cliente, en un solo lugar.
//
// POR QUÉ SALIERON DE LA PANTALLA
//
// «Mis operaciones» y «Mis comunicaciones» son dos pantallas del mismo portal y
// le hablan a la misma persona. Con un diccionario por pantalla, el día que
// alguien agregue un idioma lo agrega en una y no en la otra, y el cliente
// queda leyendo medio portal en inglés y medio en español.
//
// También están acá los estilos compartidos, por lo mismo: dos definiciones de
// «la tarjeta del portal» terminan siendo dos tarjetas distintas.

// ─── IDIOMAS ────────────────────────────────────────────────────────────────
//
// Español e inglés completos, no un armazón con un idioma adentro. GLV vende a
// la zona MENA, al Golfo Pérsico y a China: un portal que solo habla español
// deja al comprador leyendo un tablero que no entiende.
//
// Cada texto está en los dos. Si mañana falta uno, cae al español y se ve —no
// se rellena con la clave, que es como se publican pantallas con «portal.dossier.title»
// impreso en la cara.
export const T = {
  es: {
    mis_operaciones: "Mis operaciones",
    intro: "Acá está cada operación que tengo con GLV. Entro a una para ver sus documentos, sus pesos y en qué va.",
    sin_operaciones: "Todavía no tengo operaciones registradas. Cuando GLV abra la primera, la veo acá.",
    cargando: "Cargando mis operaciones…",
    reintentar: "Reintentar",
    error: "No pude cargar mis operaciones.",
    volver: "← Volver a mis operaciones",
    etapa: "Etapa",
    estado: "Estado",
    producto: "Producto",
    cantidad: "Cantidad",
    ruta: "Ruta",
    buque: "Buque",
    bl: "BL",
    incoterm: "Incoterm",
    abierta: "Abierta el",
    cerrada: "Cerrada el",
    ver: "Ver mi expediente",
    pesos: "Mis pesos",
    declarado: "Declarado",
    recibido: "Recibido",
    entregado: "Entregado",
    sin_pesos: "Todavía no tengo pesos confirmados en esta operación.",
    etapas: "En qué va mi operación",
    sin_etapas: "Todavía no tengo etapas registradas en esta operación.",
    reportes: "Lo que me corresponde en esta operación",
    reportes_intro: "Cada operación es distinta, así que esta lista es la de ESTA operación y no una lista general.",
    sin_reportes: "Todavía no está definido qué reportes me corresponden en esta operación. GLV lo define al abrir mi expediente.",
    documentos: "Mis documentos",
    sin_documentos: "Todavía no tengo documentos cargados en esta operación.",
    evidencia: "Mis fotos y videos",
    evidencia_alcance: "Estas son todas mis fotos y videos, de todas mis operaciones: el sistema todavía no las separa por operación.",
    sin_evidencia: "Todavía no tengo fotos ni videos cargados.",
    facturas: "Mis facturas",
    sin_facturas: "Todavía no tengo facturas emitidas en esta operación.",
    certificados: "Mis certificados",
    sin_certificados: "Todavía no tengo certificados cargados en esta operación.",
    aduanas: "Mis trámites de aduana",
    aduanas_sin_enlace: "Mis trámites de aduana todavía no se pueden mostrar acá: el sistema los guarda aparte y aún no están enlazados a esta operación. No significa que no existan; significa que todavía no los puedo ver desde el portal.",
    sin_aduanas: "Todavía no tengo trámites de aduana en esta operación.",
    despachos: "Mis despachos",
    sin_despachos: "Todavía no tengo despachos en esta operación.",
    recibos: "Mis actas de recibo",
    sin_recibos: "Todavía no tengo actas de recibo en esta operación.",
    idioma: "Idioma",
    // GOS-526 · Comunicaciones y solicitudes.
    comunicaciones: "Mis comunicaciones y solicitudes",
    com_intro: "Acá le escribo a GLV y acá leo lo que GLV me escribe. Abro una solicitud cuando necesito algo, y veo los avisos que me mandan.",
    sin_hilos: "Todavía no tengo ninguna conversación con GLV. Puedo abrir la primera desde acá.",
    nueva: "Abrir una solicitud",
    asunto: "Asunto",
    asunto_ph: "En una línea, qué necesito",
    mensaje: "Mi mensaje",
    mensaje_ph: "Qué necesito, con el detalle que haga falta",
    sobre_operacion: "Sobre cuál de mis operaciones",
    ninguna_operacion: "No es sobre una operación en particular",
    enviar: "Enviar mi solicitud",
    enviando: "Enviando…",
    enviada: "Mi solicitud quedó enviada. GLV la ve en su bandeja.",
    responder: "Responder",
    respuesta_ph: "Mi respuesta",
    enviar_respuesta: "Enviar",
    sin_leer_uno: "1 mensaje sin leer",
    sin_leer_varios: "mensajes sin leer",
    de_glv: "GLV",
    de_mi: "Yo",
    hilo_cerrado: "Esta conversación está cerrada: ya no puedo escribir en ella. Si necesito algo más, abro una solicitud nueva.",
    estado_ABIERTA: "Abierta, esperando respuesta",
    estado_EN_CURSO: "En curso",
    estado_RESPONDIDA: "Respondida",
    estado_CERRADA: "Cerrada",
    tipo_SOLICITUD: "Solicitud mía",
    tipo_COMUNICACION: "Aviso de GLV",
    volver_hilos: "← Volver a mis conversaciones",
    falta_asunto: "Me falta poner el asunto.",
    falta_mensaje: "Me falta escribir el mensaje.",
  },
  en: {
    mis_operaciones: "My operations",
    intro: "Here is every operation I have with GLV. I open one to see its documents, its weights and where it stands.",
    sin_operaciones: "I have no operations yet. When GLV opens the first one, I will see it here.",
    cargando: "Loading my operations…",
    reintentar: "Try again",
    error: "I could not load my operations.",
    volver: "← Back to my operations",
    etapa: "Stage",
    estado: "Status",
    producto: "Product",
    cantidad: "Quantity",
    ruta: "Route",
    buque: "Vessel",
    bl: "B/L",
    incoterm: "Incoterm",
    abierta: "Opened on",
    cerrada: "Closed on",
    ver: "View my file",
    pesos: "My weights",
    declarado: "Declared",
    recibido: "Received",
    entregado: "Delivered",
    sin_pesos: "I have no confirmed weights in this operation yet.",
    etapas: "Where my operation stands",
    sin_etapas: "I have no stages recorded in this operation yet.",
    reportes: "What I am entitled to in this operation",
    reportes_intro: "Every operation is different, so this list belongs to THIS operation and is not a general list.",
    sin_reportes: "It is not yet defined which reports I am entitled to in this operation. GLV defines it when my file is opened.",
    documentos: "My documents",
    sin_documentos: "I have no documents uploaded in this operation yet.",
    evidencia: "My photos and videos",
    evidencia_alcance: "These are all my photos and videos, across all my operations: the system does not yet separate them per operation.",
    sin_evidencia: "I have no photos or videos uploaded yet.",
    facturas: "My invoices",
    sin_facturas: "I have no invoices issued in this operation yet.",
    certificados: "My certificates",
    sin_certificados: "I have no certificates uploaded in this operation yet.",
    aduanas: "My customs clearance",
    aduanas_sin_enlace: "My customs files cannot be shown here yet: the system keeps them separately and they are not linked to this operation. It does not mean they do not exist; it means I cannot see them from the portal yet.",
    sin_aduanas: "I have no customs files in this operation yet.",
    despachos: "My dispatches",
    sin_despachos: "I have no dispatches in this operation yet.",
    recibos: "My receipt records",
    sin_recibos: "I have no receipt records in this operation yet.",
    idioma: "Language",
    // GOS-526 · Communications and requests.
    comunicaciones: "My communications and requests",
    com_intro: "Here I write to GLV and here I read what GLV writes to me. I open a request when I need something, and I see the notices they send me.",
    sin_hilos: "I have no conversation with GLV yet. I can open the first one here.",
    nueva: "Open a request",
    asunto: "Subject",
    asunto_ph: "In one line, what I need",
    mensaje: "My message",
    mensaje_ph: "What I need, with whatever detail is required",
    sobre_operacion: "About which of my operations",
    ninguna_operacion: "Not about a particular operation",
    enviar: "Send my request",
    enviando: "Sending…",
    enviada: "My request has been sent. GLV sees it in their inbox.",
    responder: "Reply",
    respuesta_ph: "My reply",
    enviar_respuesta: "Send",
    sin_leer_uno: "1 unread message",
    sin_leer_varios: "unread messages",
    de_glv: "GLV",
    de_mi: "Me",
    hilo_cerrado: "This conversation is closed: I can no longer write in it. If I need anything else, I open a new request.",
    estado_ABIERTA: "Open, awaiting reply",
    estado_EN_CURSO: "In progress",
    estado_RESPONDIDA: "Answered",
    estado_CERRADA: "Closed",
    tipo_SOLICITUD: "My request",
    tipo_COMUNICACION: "GLV notice",
    volver_hilos: "← Back to my conversations",
    falta_asunto: "I still need to fill in the subject.",
    falta_mensaje: "I still need to write the message.",
  },
};

export function t(lang, clave) {
  // Si a un idioma le falta un texto, cae al español. NUNCA devuelve la clave:
  // una pantalla con «sin_documentos» impreso en la cara es peor que una en
  // otro idioma.
  const d = T[lang] || T.es;
  return d[clave] ?? T.es[clave] ?? "";
}

// Las etapas del espinazo, con nombre de persona y no de código.
export const ETAPA = {
  es: { CLIENTE_KYC: "Verificación del cliente", COTIZACION: "Cotización",
        CONTRATO: "Contrato", COMPRA: "Compra", LOGISTICA: "Logística",
        ENTREGA: "Entrega", COSTOS: "Costos", CIERRE: "Cierre" },
  en: { CLIENTE_KYC: "Client verification", COTIZACION: "Quotation",
        CONTRATO: "Contract", COMPRA: "Purchase", LOGISTICA: "Logistics",
        ENTREGA: "Delivery", COSTOS: "Costs", CIERRE: "Closing" },
};
export const nombreEtapa = (lang, code) =>
  (ETAPA[lang] || ETAPA.es)[code] || ETAPA.es[code] || code;

// ─── ESTILOS COMPARTIDOS DEL PORTAL ─────────────────────────────────────────
export const caja = {
  background: "var(--surface)", border: "1px solid var(--line)",
  borderRadius: 12, padding: 20, marginBottom: 16,
};
export const titulo = { marginTop: 0, color: "var(--accent)", fontSize: 18 };
export const vacio = { color: "#6b7280", fontSize: 14, margin: "6px 0 0", lineHeight: 1.5 };
export const boton = {
  background: "#1B2A4A", color: "#fff", border: 0, borderRadius: 7,
  padding: "9px 13px", cursor: "pointer",
};
export const campo = {
  width: "100%", padding: "10px 12px", border: "1px solid var(--line)",
  borderRadius: 8, boxSizing: "border-box", marginTop: 5,
  background: "var(--surface)", color: "var(--fg)",
};

// El selector de idioma, uno solo para todo el portal: dos selectores en una
// misma página es un defecto —se cambia uno y el otro se queda en español—.
export function SelectorDeIdioma({ lang, setLang }) {
  return <label style={{ fontSize: 13, color: "#6b7280" }}>
    {t(lang, "idioma")}{" "}
    <select value={lang} onChange={e => setLang(e.target.value)}
            data-testid="portal-idioma"
            style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid var(--line)" }}>
      <option value="es">Español</option>
      <option value="en">English</option>
    </select>
  </label>;
}
