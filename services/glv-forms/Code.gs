/* Server only. Install in Apps Script owned by serviciosglvsas@gmail.com. */
var GLV_OWNER = 'serviciosglvsas@gmail.com';
var GLV_INTERNAL = ['contabilidad@glvservicesexp.com', GLV_OWNER];
var GLV_HEADERS = ['Número GLV', 'Tipo de registro', 'Fecha y hora', 'Nombre o razón social', 'Correo', 'Teléfono', 'País', 'Datos completos del formulario', 'Estado de envío', 'Identificador de reintento', 'Huella de solicitud', 'Origen', 'Correo contabilidad', 'Correo interno GLV', 'Correo solicitante'];
var GLV_SCHEMA = {
  client: {sheet:'Clientes', prefix:'CL', source:'/registro-clientes', name:'k_empresa', email:'k_email', phone:'k_tel', country:'k_pais', required:['k_empresa','k_nit','k_pais','k_direccion','k_actividad','k_rep','k_cargo','k_email','k_tel','k_tipo_comprador','k_productos'], checks:['k_check1','k_check2','k_check3']},
  supplier: {sheet:'Proveedores', prefix:'PRV', source:'/registro-proveedores', name:'p_empresa', email:'p_email', phone:'p_tel', country:'p_pais', required:['p_empresa','p_pais','p_nit','p_productos','p_rep','p_email','p_tel'], checks:['p_check1','p_check2']},
  service: {sheet:'Proveedores', prefix:'PRV', source:'/registro-proveedores', name:'sv_empresa', email:'sv_email', phone:'sv_tel', country:'sv_pais', required:['svcType','sv_empresa','sv_pais','sv_email','sv_rep','sv_desc']},
  other: {sheet:'Proveedores', prefix:'PRV', source:'/registro-proveedores', name:'ot_empresa', email:'ot_email', phone:'ot_tel', country:'ot_pais', required:['otroType','ot_empresa','ot_rep','ot_email','ot_tel','ot_descripcion'], checks:['ot_check']},
  quote: {sheet:'Cotizaciones', prefix:'COT', source:'/cotizacion', name:'gn_e', email:'gn_em', phone:'gn_t', country:'gn_pa', required:['gn_n','gn_e','gn_pa','gn_em','gn_d','gn_agent']},
  sheep: {sheet:'Cotizaciones', prefix:'COT', source:'/cotizacion', name:'ov_empresa', email:'ov_email', phone:'ov_tel', country:'ov_pais', required:['ov_nombre','ov_empresa','ov_email','ov_agent','_summary']},
  eggs: {sheet:'Cotizaciones', prefix:'COT', source:'/cotizacion', name:'eg_empresa', email:'eg_email', phone:'eg_tel', country:'eg_pais', required:['eg_nombre','eg_empresa','eg_email','eg_agent','_summary']},
  catalog: {sheet:'Cotizaciones', prefix:'COT', source:'/cotizacion', name:'m_e', email:'m_em', phone:'m_t', country:'m_d', required:['m_n','m_e','m_em','_product']},
  home: {sheet:'Cotizaciones', prefix:'COT', source:'/', name:'empresa', email:'email', phone:'telefono', country:'destino', required:['nombre','empresa','email','division','mensaje']}
};

function owner_() {
  if (Session.getEffectiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
}

// Run manually in the editor. Private helpers ending in _ cannot be called via google.script.run.
function setup_() {
  owner_();
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('GLV_SHEET_ID');
  var book = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create('GLV — Registros privados de formularios');
  var file = DriveApp.getFileById(book.getId());
  if (file.getOwner().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('SHEET_OWNER_REQUIRED');
  if (file.getSharingAccess() !== DriveApp.Access.PRIVATE || file.getEditors().length || file.getViewers().length) throw new Error('SHEET_MUST_BE_PRIVATE');
  ['Clientes','Proveedores','Cotizaciones','Registro de envíos','Errores técnicos'].forEach(function(name) {
    var sheet = book.getSheetByName(name) || book.insertSheet(name);
    var headers = name === 'Registro de envíos' ? ['Fecha y hora','Número GLV','Canal','Destino','Estado','Detalle'] : name === 'Errores técnicos' ? ['Fecha y hora','Identificador de reintento','Código técnico'] : GLV_HEADERS;
    if (!sheet.getLastRow()) sheet.appendRow(headers);
    sheet.setFrozenRows(1);
  });
  props.setProperty('GLV_SHEET_ID',book.getId());
  if (!props.getProperty('GLV_SIGNING_SECRET')) props.setProperty('GLV_SIGNING_SECRET',Utilities.getUuid()+Utilities.getUuid());
  if (!props.getProperty('GLV_MODE')) props.setProperty('GLV_MODE','TEST');
  return book.getUrl();
}

// Editor entry point: private helpers are hidden from the Apps Script run menu.
// Anonymous Web App callers have no active-user email and cannot initialize.
function initializeGLV() {
  if (Session.getActiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
  var url = setup_();
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('GLV_MODE') === 'TEST') props.setProperty('GLV_TEST_ORIGIN','http://127.0.0.1:8799');
  console.log(url);
  return url;
}

// Owner-only controlled mail test. Repeated runs preserve the same request ID.
function runControlledGLVTest() {
  if (Session.getActiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('GLV_MODE') !== 'TEST') throw new Error('TEST_MODE_REQUIRED');
  var id = props.getProperty('GLV_CONTROLLED_TEST_ID');
  if (!id) { id = Utilities.getUuid(); props.setProperty('GLV_CONTROLLED_TEST_ID',id); }
  var origin = 'https://glvservicesexp.com', channel = '0123456789abcdef0123456789abcdef', issued = Date.now()-5000;
  var result = submitForm({kind:'home',email:GLV_OWNER,source:'/',retryId:id,origin:origin,channel:channel,issued:issued,signature:sign_(origin+'|'+channel+'|'+issued),website:'',fields:{nombre:'PRUEBA TÉCNICA GLV',empresa:'PRUEBA TÉCNICA',email:GLV_OWNER,division:'Granos',mensaje:'PRUEBA TÉCNICA GLV. Verificación de almacenamiento y tres correos. Sin solicitud comercial.'}});
  console.log(JSON.stringify(result));
  return result;
}

// Run only after mailbox receipt and browser submission have been verified.
function activateGLVLive() {
  if (Session.getActiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
  owner_();
  var props=PropertiesService.getScriptProperties();
  if (!props.getProperty('GLV_SHEET_ID') || !props.getProperty('GLV_SIGNING_SECRET')) throw new Error('NOT_CONFIGURED');
  props.setProperty('GLV_MODE','LIVE');
  console.log('GLV_MODE=LIVE');
}

function origins_() {
  var extra = PropertiesService.getScriptProperties().getProperty('GLV_TEST_ORIGIN');
  return ['https://glvservicesexp.com','https://www.glvservicesexp.com'].concat(extra && PropertiesService.getScriptProperties().getProperty('GLV_MODE') === 'TEST' ? [extra] : []);
}
function sign_(value) {
  var secret = PropertiesService.getScriptProperties().getProperty('GLV_SIGNING_SECRET');
  if (!secret) throw new Error('NOT_CONFIGURED');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(value, secret));
}
function doGet(e) {
  var p = e && e.parameter || {};
  if (p.transport === 'json') return challengeJSON_(p);
  if (origins_().indexOf(p.origin) < 0 || !/^[a-f0-9]{32}$/.test(p.channel || '')) return HtmlService.createHtmlOutput('GLV forms service');
  var template = HtmlService.createTemplateFromFile('Bridge');
  var issued = Date.now();
  template.config = JSON.stringify({origin:p.origin,channel:p.channel,issued:issued,signature:sign_(p.origin+'|'+p.channel+'|'+issued)}).replace(/</g,'\\u003c');
  return template.evaluate().setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
function challengeJSON_(p) {
  if (origins_().indexOf(p.origin) < 0 || !/^[a-f0-9]{32}$/.test(p.channel || '')) return json_({ok:false,error:'INVALID_ORIGIN'});
  var issued = Date.now();
  return json_({ok:true,origin:p.origin,channel:p.channel,issued:issued,signature:sign_(p.origin+'|'+p.channel+'|'+issued)});
}
function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents;
    if (!raw || raw.length > 45000) return json_({ok:false,error:'INVALID_REQUEST'});
    return json_(submitForm(JSON.parse(raw)));
  } catch (_) { return json_({ok:false,error:'INVALID_REQUEST'}); }
}

function normalize_(p) {
  if (!p || typeof p !== 'object' || JSON.stringify(p).length > 45000) throw new Error('INVALID_REQUEST');
  var schema = GLV_SCHEMA[p.kind];
  if (!schema || p.source !== schema.source || origins_().indexOf(p.origin) < 0) throw new Error('INVALID_ORIGIN');
  if (!/^[a-f0-9-]{36}$/.test(p.retryId || '') || !/^[a-f0-9]{32}$/.test(p.channel || '')) throw new Error('INVALID_REQUEST');
  var age = Date.now() - Number(p.issued);
  if (age < 3000 || age > 86400000 || p.signature !== sign_(p.origin+'|'+p.channel+'|'+p.issued) || p.website) throw new Error('SPAM_REJECTED');
  if (!p.fields || Object.prototype.toString.call(p.fields) !== '[object Object]') throw new Error('INVALID_FIELDS');
  var fields = {};
  Object.keys(p.fields).sort().forEach(function(key) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(key) || typeof p.fields[key] !== 'string' || p.fields[key].length > 8000) throw new Error('INVALID_FIELDS');
    fields[key] = p.fields[key].trim();
  });
  schema.required.forEach(function(key) {if (!fields[key]) throw new Error('REQUIRED_FIELDS');});
  (schema.checks || []).forEach(function(key) {if (fields[key] !== 'true') throw new Error('DECLARATIONS_REQUIRED');});
  if (p.kind === 'service' && fields.svcType === 'aduanas' && !fields.ad_licencia) throw new Error('REQUIRED_FIELDS');
  if (p.kind === 'quote' && fields.gn_division === 'fertilizantes' && !fields.agri_service) throw new Error('REQUIRED_FIELDS');
  if (p.kind === 'quote' && /^(pollo-colombiano|pollo-brasil)$/.test(fields.gn_division || '') && !fields.poultry_role) throw new Error('REQUIRED_FIELDS');
  var email = fields[schema.email].toLowerCase();
  if (email.length > 254 || !/^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(email)) throw new Error('INVALID_EMAIL');
  fields[schema.email] = email;
  if (fields[schema.name].length > 200 || /[\r\n]/.test(fields[schema.name])) throw new Error('INVALID_FIELDS');
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('GLV_MODE') !== 'LIVE' && (email !== GLV_OWNER || !/PRUEBA TÉCNICA/.test(fields[schema.name]))) throw new Error('TEST_ONLY');
  return {schema:schema, fields:fields, email:email, name:fields[schema.name], hash:digest_(JSON.stringify({kind:p.kind,source:p.source,fields:fields}))};
}
function digest_(s) {return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,s));}
function cell_(s) {s=String(s == null ? '' : s);return /^[=+@\-\t\r\n]/.test(s) ? "'"+s : s;}
function nextNumber_(sheet,prefix) {
  var year=Utilities.formatDate(new Date(),'America/Bogota','yyyy');
  var base='GLV-'+prefix+'-'+year+'-';
  var props=PropertiesService.getScriptProperties(), key='SEQ_'+prefix+'_'+year;
  var highest=Number(props.getProperty(key)||0);
  if (sheet.getLastRow()>1) sheet.getRange(2,1,sheet.getLastRow()-1,1).getValues().forEach(function(row){if(String(row[0]).indexOf(base)===0) highest=Math.max(highest,Number(String(row[0]).slice(base.length))||0);});
  if (highest>=999999) throw new Error('SEQUENCE_EXHAUSTED');
  props.setProperty(key,String(highest+1)); // Reserve before append: gaps possible, duplicate numbers forbidden.
  return base+String(highest+1).padStart(6,'0');
}
function rateLimit_(book,email) {
  var since=Date.now()-3600000,count=0,total=0;
  ['Clientes','Proveedores','Cotizaciones'].forEach(function(name){
    var sheet=book.getSheetByName(name);
    if(sheet.getLastRow()>1) sheet.getRange(2,1,sheet.getLastRow()-1,5).getValues().forEach(function(r){if(new Date(r[2]).getTime()>since){total++;if(String(r[4]).toLowerCase()===email)count++;}});
  });
  if(count>=5 || total>=25) throw new Error('RATE_LIMIT');
}
function logSend_(book,code,channel,to,state,detail) {
  book.getSheetByName('Registro de envíos').appendRow([new Date().toISOString(),code,channel,to,state,detail]);
}
function confirmation_(record) {
  return (record.verified?'Bienvenido a GLV Services. Su correo ha sido verificado.\n\n':'')+'Confirmamos la recepción de su solicitud.\n\nNúmero GLV: '+record.code+'\nNombre o razón social: '+record.name+'\nTipo de solicitud: '+record.type+'\nFecha de registro: '+record.date+' (America/Bogota)\n\nNuestro equipo revisará la información y responderá mediante canales oficiales de GLV Services S.A.S.'+(record.verified?'\n\nSitio oficial: https://www.glvservicesexp.com\nCotización: https://glvservicesexp.com/cotizacion\nRegistro de Proveedores: https://glvservicesexp.com/registro-proveedores\nCanales oficiales: https://glvservicesexp.com/redes-sociales':'');
}

var GLV_VERIFICATION_HEADERS=['Estado de registro','Verificación HMAC','Vencimiento','Intentos','Último código enviado','Códigos enviados','Fecha verificado','Intentos procesados','Estado correo verificación'];
function verificationReply_(row) {
  return {ok:true,state:'PENDIENTE',expiresAt:row[17],resendAt:new Date(Number(row[19]||0)+60000).toISOString(),attemptsRemaining:Math.max(0,5-Number(row[18]||0))};
}
function sendVerification_(book,sheet,index,row,n) {
  var now=Date.now(),sent=Number(row[20]||0);
  if(now-Number(row[19]||0)<60000)return {ok:false,error:'RESEND_WAIT'};
  if(sent>=5)return {ok:false,error:'VERIFICATION_LIMIT'};
  if(MailApp.getRemainingDailyQuota()<1)return {ok:false,error:'MAIL_QUOTA'};
  // UUID entropy plus rejection sampling; only the keyed digest is persisted.
  var sample;
  do {sample=parseInt(Utilities.getUuid().replace(/-/g,'').slice(0,8),16);}while(sample>=4294000000);
  var code=String(sample%1000000).padStart(6,'0');
  row[16]=sign_('otp|'+row[9]+'|'+(sent+1)+'|'+code);
  row[17]=new Date(now+900000).toISOString();row[18]=0;row[19]=now;row[20]=sent+1;row[22]='[]';row[23]='SENDING';
  for(var c=16;c<24;c++)sheet.getRange(index,c+1).setValue(row[c]===undefined?'':row[c]);
  SpreadsheetApp.flush();
  try {
    MailApp.sendEmail({to:n.email,subject:'GLV Services — Código de verificación',body:'Su código de verificación GLV es: '+code+'\n\nVence en 15 minutos y permite cinco intentos. No comparta este código. Su registro permanece PENDIENTE y todavía no tiene número GLV. Si no realizó esta solicitud, ignore este correo.',name:'GLV Services S.A.S.',replyTo:GLV_OWNER});
    row[23]='SENT';sheet.getRange(index,24).setValue('SENT');
    logSend_(book,'','VERIFICATION',n.email,'SENT','Código enviado al solicitante; no registrado en la hoja.');
  }catch(e){row[23]='UNKNOWN';sheet.getRange(index,24).setValue('UNKNOWN');return {ok:false,error:'VERIFICATION_MAIL'};}
  return verificationReply_(row);
}
function verifyPending_(book,sheet,index,row,n,p,isNew) {
  if(p.action==='resend')return sendVerification_(book,sheet,index,row,n);
  // Si el primer envío del código falló (UNKNOWN), reintentar el mismo registro lo reenvía (sujeto a la espera de 60 s) en lugar de mostrar un panel sin correo.
  if(p.action!=='verify')return (isNew||row[23]==='UNKNOWN')?sendVerification_(book,sheet,index,row,n):verificationReply_(row);
  if(!/^[0-9]{6}$/.test(p.verificationCode||'') || !/^[a-f0-9-]{36}$/.test(p.attemptId||''))return {ok:false,error:'INVALID_CODE'};
  if(!row[16] || Date.now()>=new Date(row[17]).getTime())return {ok:false,error:'CODE_EXPIRED'};
  if(Number(row[18])>=5)return {ok:false,error:'ATTEMPTS_EXHAUSTED'};
  var attempts=JSON.parse(row[22]||'[]');
  if(attempts.indexOf(p.attemptId)>=0)return {ok:false,error:'INVALID_CODE',attemptsRemaining:5-Number(row[18])};
  row[18]=Number(row[18]||0)+1;attempts.push(p.attemptId);
  sheet.getRange(index,19).setValue(row[18]);sheet.getRange(index,23).setValue(JSON.stringify(attempts));SpreadsheetApp.flush();
  if(row[16]!==sign_('otp|'+row[9]+'|'+row[20]+'|'+p.verificationCode))return {ok:false,error:row[18]>=5?'ATTEMPTS_EXHAUSTED':'INVALID_CODE',attemptsRemaining:5-row[18]};
  // Persist verification first so an interrupted allocation can finish on retry.
  row[15]='VERIFICADO';row[21]=new Date().toISOString();
  sheet.getRange(index,16).setValue(row[15]);sheet.getRange(index,22).setValue(row[21]);
  sheet.getRange(index,17).setValue('');sheet.getRange(index,18).setValue('');SpreadsheetApp.flush();
  return null;
}

// Puente Apps Script -> receptor KYC de GOS. Apagado por defecto.
// Requiere GLV_GOS_BRIDGE=ENABLED y TEST+GLV_GOS_ISOLATED=YES o LIVE+GLV_GOS_LIVE_APPROVED=YES,
// GLV_GOS_URL=https://<host> (solo origen, HTTPS obligatorio) y GLV_GOS_ALLOWED_HOST igual al host exacto.
// La autorización del scope script.external_request debe completarse en Apps Script antes de activar.
function gosBridgeTarget_(kind) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('GLV_GOS_BRIDGE') !== 'ENABLED') return null;
  var mode = props.getProperty('GLV_MODE');
  var testReady = mode === 'TEST' && props.getProperty('GLV_GOS_ISOLATED') === 'YES';
  var liveReady = mode === 'LIVE' && props.getProperty('GLV_GOS_LIVE_APPROVED') === 'YES';
  if (!testReady && !liveReady) return null;
  var m = /^https:\/\/([a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?)$/.exec(String(props.getProperty('GLV_GOS_URL') || ''));
  if (!m) return null; // rechaza HTTP, rutas, credenciales, consultas y cualquier otro esquema
  var host = m[1], allowed = String(props.getProperty('GLV_GOS_ALLOWED_HOST') || '');
  if (!allowed || host !== allowed || (mode === 'TEST' && /(^|\.)glvservicesexp\.com(:|$)/.test(host))) return null;
  return 'https://' + host + (gosQuoteKind_(kind) ? '/quotes/intake' : (kind && kind !== 'client' ? '/suppliers/intake' : '/clients/kyc'));
}
// Cuerpo determinista: sin marcas de tiempo, aleatorios ni código de verificación.
function gosSupplierKind_(kind) {return kind === 'supplier' || kind === 'service' || kind === 'other';}
// Cotizaciones (quote/sheep/eggs/catalog/home) -> Leads GOS (/quotes/intake, QUOTE_BRIDGE_SECRET). Sin agente: la asignación es manual en GOS.
function gosQuoteKind_(kind) {return kind === 'quote' || kind === 'sheep' || kind === 'eggs' || kind === 'catalog' || kind === 'home';}
var GLV_QUOTE_MAP = {
  quote:   {contact:['gn_n'], product:['agri_product','poultry_product','gn_division'], quantity:['agri_volume','poultry_volume','gn_i'], destination:['poultry_destination','agri_city','gn_pa'], summary:['gn_d']},
  sheep:   {contact:['ov_nombre'], product:['ov_r'], quantity:['ov_a'], destination:['ov_d'], summary:['_summary'], fixed:'Ovinos (animales vivos)'},
  eggs:    {contact:['eg_nombre'], product:['eg_tipo'], quantity:['eg_fcl'], destination:[], summary:['_summary'], fixed:'Huevos', destFromSummary:/^Mercado:\s*(.+)$/m, unit:' FCL'},
  catalog: {contact:['m_n'], product:['_product'], quantity:[], destination:['m_d'], summary:['m_o']},
  home:    {contact:['nombre'], product:['division'], quantity:[], destination:['destino'], summary:['mensaje']}
};
function pick_(f, keys) {for (var i=0;i<keys.length;i++) if (f[keys[i]]) return String(f[keys[i]]).slice(0,300); return '';}
function gosQuotePayload_(p, n, code) {
  var f = n.fields, m = GLV_QUOTE_MAP[p.kind], schema = GLV_SCHEMA[p.kind], utm = {};
  ['utm_source','utm_medium','utm_campaign','utm_term','utm_content'].forEach(function(k){if (f[k]) utm[k] = f[k];});
  var dest = pick_(f,m.destination), sum = pick_(f,m.summary), prod = pick_(f,m.product), qty = pick_(f,m.quantity);
  if (!dest && m.destFromSummary) { var mm = String(f._summary || '').match(m.destFromSummary); if (mm) dest = mm[1].trim().slice(0,300); }
  if (qty && m.unit) qty += m.unit;
  if (m.fixed) prod = prod ? m.fixed + ' — ' + prod : m.fixed;
  return JSON.stringify({glv_code:code, retry_id:p.retryId, kind:p.kind, source:p.source || '', empresa:n.name, email:n.email, contacto:pick_(f,m.contact), tel:f[schema.phone] || '', pais:f[schema.country] || '', destino:dest, producto:prod, cantidad:qty, resumen:sum, utm:utm, form:f});
}
// Clientes (/clients/kyc → KYC_BRIDGE_SECRET) y proveedores (/suppliers/intake → SUPPLIER_BRIDGE_SECRET): credencial dedicada (GLV_GOS_BRIDGE_SECRET, >= 32 caracteres, distinta de producción) en el encabezado X-GLV-Bridge-Key.
function gosBridgeSecret_() {
  var s = String(PropertiesService.getScriptProperties().getProperty('GLV_GOS_BRIDGE_SECRET') || '');
  return s.length >= 32 ? s : '';
}
function gosPayload_(p, n, code) {
  var f = n.fields;
  if (gosQuoteKind_(p.kind)) return gosQuotePayload_(p, n, code);
  if (gosSupplierKind_(p.kind)) return JSON.stringify({glv_code:code, retry_id:p.retryId, kind:p.kind, empresa:n.name, email:n.email, pais:f[GLV_SCHEMA[p.kind].country] || '', form:f});
  return JSON.stringify({glv_code:code, retry_id:p.retryId, empresa:n.name, email:n.email, pais:f.k_pais || '', tel:f.k_tel || '', nit:f.k_nit || '', rep:f.k_rep || '', form:f});
}
var GLV_GOS_HEADERS = ['Estado GOS', 'Último intento GOS', 'Intentos GOS'];
function gosBridge_(book, p, n, code, sheet, index) {
  var url = gosBridgeTarget_(p.kind), supplier = gosSupplierKind_(p.kind);
  var quote = gosQuoteKind_(p.kind);
  if (p.kind !== 'client' && !supplier && !quote) return;
  if (sheet && String(sheet.getRange(index,25).getValue()) === 'SENT') return;
  var secret = gosBridgeSecret_();
  if (!url || !secret) {
    // Transición de despliegue: sin puente habilitado/aprobado o sin credencial NO hay llamada (no existe bypass), pero la fila
    // verificada queda marcada de forma durable (CONFIG_MISSING) para entregarse y reconciliarse cuando se configure.
    // El receptor es idempotente por retry_id, así que la recuperación posterior no duplica leads, expedientes ni tareas.
    if (sheet && String(sheet.getRange(index,25).getValue()) !== 'CONFIG_MISSING') {
      GLV_GOS_HEADERS.forEach(function(h,i){sheet.getRange(1,25+i).setValue(h);});
      sheet.getRange(index,25).setValue('CONFIG_MISSING');
      sheet.getRange(index,26).setValue(new Date().toISOString());
      SpreadsheetApp.flush();
      try { logSend_(book, code, 'GOS', 'GOS_BRIDGE', 'FAILED', !url ? 'BRIDGE_NOT_ENABLED' : 'BRIDGE_SECRET_MISSING'); } catch (ignored) {}
    }
    return;
  }
  if (sheet) {
    GLV_GOS_HEADERS.forEach(function(h,i){sheet.getRange(1,25+i).setValue(h);});
    sheet.getRange(index,25).setValue('PENDING');
    sheet.getRange(index,26).setValue(new Date().toISOString());
    sheet.getRange(index,27).setValue(Number(sheet.getRange(index,27).getValue() || 0)+1);
    SpreadsheetApp.flush(); // Durable retry marker BEFORE external request.
  }
  try {
    var res = UrlFetchApp.fetch(url, {method:'post', contentType:'application/json', headers:{'X-GLV-Bridge-Key':secret}, payload:gosPayload_(p, n, code), followRedirects:false, muteHttpExceptions:true});
    var status = Number(res.getResponseCode());
    if (quote && (status === 400 || status === 409 || status === 413)) {
      // Rechazo definitivo del receptor: no se reintenta en bucle; queda visible para revisión manual.
      if (sheet) { sheet.getRange(index,25).setValue('REJECTED'); SpreadsheetApp.flush(); }
      try { logSend_(book, code, 'GOS', 'GOS_BRIDGE', 'FAILED', 'BRIDGE_REJECTED_HTTP_' + status); } catch (ignored) {}
      return;
    }
    // Receptor anterior sin la ruta nueva (404/405) o credencial rechazada (401/403): la fila sigue PENDING (reintento posterior,
    // idéntico y sin duplicados) y el motivo queda visible en el registro de envíos. Nunca se omite la autenticación.
    if (status === 404 || status === 405) { try { logSend_(book, code, 'GOS', 'GOS_BRIDGE', 'FAILED', 'BRIDGE_ROUTE_UNAVAILABLE_HTTP_' + status); } catch (ignored) {} return; }
    if (status === 401 || status === 403) { try { logSend_(book, code, 'GOS', 'GOS_BRIDGE', 'FAILED', 'BRIDGE_AUTH_REJECTED_HTTP_' + status); } catch (ignored) {} return; }
    if (status !== 200 && status !== 201) throw new Error('HTTP_' + status);
    var receipt = JSON.parse(res.getContentText());
    if (receipt.ok !== true || receipt.glv_code !== code || !(receipt.client_id || receipt.id)) throw new Error('INVALID_RECEIPT');
    if (sheet) { sheet.getRange(index,25).setValue('SENT'); SpreadsheetApp.flush(); }
    logSend_(book, code, 'GOS', 'GOS_BRIDGE', 'SENT', 'HTTP ' + status);
  } catch (err) {
    // PENDING survives network errors and uncertain responses. Receiver is idempotent.
    try { logSend_(book, code, 'GOS', 'GOS_BRIDGE', 'FAILED', 'BRIDGE_DELIVERY_PENDING'); } catch (ignored) {}
  }
}

// Owner-only editor entry point. Historical registrations are NOT imported implicitly.
function retryPendingGOS() {
  if (Session.getActiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
  return retryPendingGOS_();
}
// Private handler also usable by an owner-installed time trigger.
function retryPendingGOS_() {
  owner_();
  var props0=PropertiesService.getScriptProperties();
  if (!gosBridgeTarget_('client') && !gosBridgeTarget_('supplier') && !gosBridgeTarget_('quote')) return {processed:0,bridgeDisabled:true}; // filas CONFIG_MISSING se conservan
  if (!gosBridgeSecret_()) return {processed:0,configMissing:true}; // no se envía nada sin credencial; las filas conservan CONFIG_MISSING
  var lock=LockService.getScriptLock();
  if (!lock.tryLock(1000)) return {processed:0,busy:true};
  try {
    var book=SpreadsheetApp.openById(props0.getProperty('GLV_SHEET_ID')), processed=0;
    ['Clientes','Proveedores','Cotizaciones'].forEach(function(name){
      var sheet=book.getSheetByName(name), rows=sheet.getDataRange().getValues();
      for (var i=1;i<rows.length && processed<10;i++) {
        var row=rows[i], kind=row[1], quote=gosQuoteKind_(kind);
        // Cotizaciones no tienen verificación de correo: el número GLV existe desde el alta.
        if(!(kind==='client' || gosSupplierKind_(kind) || quote) || (!quote && row[15]!=='VERIFICADO') || !row[0] || (row[24]!=='PENDING' && row[24]!=='CONFIG_MISSING')) continue;
        var fields;
        try { fields=JSON.parse(row[7]); } catch (_) { continue; }
        var schema=GLV_SCHEMA[kind];
        gosBridge_(book,{kind:kind,retryId:row[9],source:row[11]},{fields:fields,name:fields[schema.name],email:fields[schema.email]},row[0],sheet,i+1);
        processed++;
      }
    });
    return {processed:processed};
  } finally { lock.releaseLock(); }
}

// Owner-only, controlado: marca cotizaciones ANTERIORES (sin estado GOS) para que retryPendingGOS las entregue a Leads GOS.
// Por defecto solo cuenta (apply:false). No toca los estados de correo: los avisos ya aceptados por MailApp NO se reenvían.
// Sin GLV_GOS_BRIDGE_SECRET las filas quedan CONFIG_MISSING (recuperables); no se envía nada sin credencial.
function backfillQuoteLeadsGOS(options) {
  if (Session.getActiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
  return backfillQuoteLeadsGOS_(options);
}
// Igual, pero para altas verificadas de Clientes y Proveedores sin estado GOS (históricas, anteriores al puente). Solo cuenta por defecto.
function backfillRegistrationsGOS(options) {
  if (Session.getActiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
  return backfillQuoteLeadsGOS_(options, ['Clientes','Proveedores','Cotizaciones']);
}
function backfillQuoteLeadsGOS_(options, sheetNames) {
  owner_();
  var apply=!!(options && options.apply===true), limit=Math.max(1,Math.min(200,Number(options && options.limit)||50));
  var lock=LockService.getScriptLock();
  if (!lock.tryLock(1000)) return {candidates:0,marked:0,busy:true};
  try {
    var book=SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('GLV_SHEET_ID'));
    var candidates=0, marked=0, state=(gosBridgeSecret_() && (gosBridgeTarget_('client')||gosBridgeTarget_('quote')))?'PENDING':'CONFIG_MISSING';
    (sheetNames||['Cotizaciones']).forEach(function(name){
      var sheet=book.getSheetByName(name), rows=sheet.getDataRange().getValues();
      for (var i=1;i<rows.length;i++) {
        var r=rows[i], k=r[1], eligible=gosQuoteKind_(k) || ((k==='client' || gosSupplierKind_(k)) && r[15]==='VERIFICADO');
        if(!eligible || !r[0] || !r[9] || r[24]) continue;
        candidates++;
        if(apply && marked<limit){
          GLV_GOS_HEADERS.forEach(function(h,c){sheet.getRange(1,25+c).setValue(h);});
          sheet.getRange(i+1,25).setValue(state);sheet.getRange(i+1,26).setValue(new Date().toISOString());marked++;
        }
      }
    });
    if(marked)SpreadsheetApp.flush();
    return {candidates:candidates,marked:marked,state:state,applied:apply};
  } finally { lock.releaseLock(); }
}

// Owner-only: reintenta avisos internos de cotización diferidos por cuota (WAIT_QUOTA). Solo envía los correos aún PENDING;
// SENT no se reenvía y SENDING/UNKNOWN permanecen en REVIEW manual (podrían haberse entregado).
function retryPendingNotices() {
  if (Session.getActiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
  return retryPendingNotices_();
}
function retryPendingNotices_() {
  owner_();
  var lock=LockService.getScriptLock();
  if (!lock.tryLock(1000)) return {processed:0,busy:true};
  try {
    var book=SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('GLV_SHEET_ID')), sheet=book.getSheetByName('Cotizaciones'), rows=sheet.getDataRange().getValues(), processed=0, sent=0;
    for (var i=1;i<rows.length && processed<10;i++) {
      var row=rows[i];
      if(!gosQuoteKind_(row[1]) || !row[0] || row[8]!=='WAIT_QUOTA') continue;
      var fields; try { fields=JSON.parse(row[7]); } catch (_) { continue; }
      var res=deliverMails_(book,sheet,i+1,row,fields,GLV_SCHEMA[row[1]],false);
      processed++; if(res.ok) sent++;
    }
    return {processed:processed,completed:sent};
  } finally { lock.releaseLock(); }
}

// Owner-only visibility of registrations that never reached "SENT" (unverified, REVIEW, WAIT_QUOTA, GOS pending).
// Read-only: sends nothing and returns NO personal data (no name, email, phone or fields), only row, kind, state and age.
function pendingRegistrationsReport() {
  if (Session.getActiveUser().getEmail().toLowerCase() !== GLV_OWNER) throw new Error('OWNER_REQUIRED');
  var book=SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('GLV_SHEET_ID')), out=[];
  ['Clientes','Proveedores','Cotizaciones'].forEach(function(name){
    var rows=book.getSheetByName(name).getDataRange().getValues();
    for(var i=1;i<rows.length;i++){
      var r=rows[i], unverified=r[15]==='PENDIENTE', delivery=r[8]!=='SENT', gos=(r[24]==='PENDING' || r[24]==='CONFIG_MISSING' || r[24]==='REJECTED');
      if(!r[9] || !(unverified||delivery||gos)) continue;
      out.push({sheet:name,row:i+1,kind:r[1],glv:r[0]||'',verification:r[15]||'',delivery:r[8],gos:r[24]||'',ageHours:Math.round((Date.now()-new Date(r[2]).getTime())/3600000)});
    }
  });
  return {pending:out.length,items:out};
}

// Entrega de correos de una fila ya numerada. Idempotente por estado de columna (13-15): SENT nunca se reenvía.
// Cotizaciones envían primero al buzón interno GLV (serviciosglvsas@gmail.com), después contabilidad y al final al solicitante.
// "SENT" significa aceptado por MailApp; no prueba entrega en el buzón.
function deliverMails_(book,sheet,rowIndex,row,fields,schema,verified) {
  var displayDate=Utilities.formatDate(new Date(row[2]),'America/Bogota','yyyy-MM-dd HH:mm:ss');
  var type=schema.sheet+' / '+row[1];
  var internal='Número GLV: '+row[0]+'\nTipo: '+type+'\nFecha: '+displayDate+' (America/Bogota)\nOrigen: '+row[11]+'\n\n'+Object.keys(fields).map(function(k){return k+': '+fields[k];}).join('\n');
  var accounting={to:GLV_INTERNAL[0],role:'INTERNAL_ACCOUNTING',column:13,body:internal}, glv={to:GLV_INTERNAL[1],role:'INTERNAL_GLV',column:14,body:internal};
  var applicant={to:fields[schema.email],role:'APPLICANT',column:15,body:confirmation_({code:row[0],name:fields[schema.name],type:type,date:displayDate,verified:verified})};
  var mails=schema.prefix==='COT'?[glv,accounting,applicant]:[accounting,glv,applicant];
  for(var m=0;m<3;m++) {
    var column=mails[m].column,state=String(sheet.getRange(rowIndex,column).getValue());
    if(state==='SENT')continue;
    // A terminated execution or mail exception may have delivered mail. Never auto-resend it.
    if(state==='SENDING' || state==='UNKNOWN'){
      sheet.getRange(rowIndex,9).setValue('REVIEW');
      return {ok:false,error:'DELIVERY_REVIEW',code:row[0]};
    }
    if(MailApp.getRemainingDailyQuota()<1){
      sheet.getRange(rowIndex,9).setValue('WAIT_QUOTA');
      logSend_(book,row[0],mails[m].role,mails[m].to,'DEFERRED','MAIL_QUOTA');
      return {ok:false,error:'MAIL_QUOTA',code:row[0]};
    }
    sheet.getRange(rowIndex,column).setValue('SENDING');SpreadsheetApp.flush();
    try {
      MailApp.sendEmail({to:mails[m].to,subject:'GLV '+row[0]+' — '+(mails[m].role==='APPLICANT'?'Confirmación de recepción':'Registro recibido'),body:mails[m].body,name:'GLV Services S.A.S.',replyTo:GLV_OWNER});
      sheet.getRange(rowIndex,column).setValue('SENT');SpreadsheetApp.flush();
      logSend_(book,row[0],mails[m].role,mails[m].to,'SENT','Aceptado por MailApp; recepción en buzón pendiente de comprobar.');
    } catch(err) {
      sheet.getRange(rowIndex,column).setValue('UNKNOWN');sheet.getRange(rowIndex,9).setValue('REVIEW');SpreadsheetApp.flush();
      logSend_(book,row[0],mails[m].role,mails[m].to,'UNKNOWN','Revisión manual requerida antes de reintentar.');
      return {ok:false,error:'DELIVERY_REVIEW',code:row[0]};
    }
  }
  sheet.getRange(rowIndex,9).setValue('SENT');SpreadsheetApp.flush();
  return {ok:true,state:verified?'VERIFICADO':'RECIBIDO',code:row[0],registeredAt:row[2],mailStatus:'SENT'};
}

// The only public RPC. Returns no submitted personal data.
function submitForm(p) {
  var lock=LockService.getScriptLock(), locked=false, book;
  try {
    owner_();
    var n=normalize_(p);
    if(p.action && ['verify','resend'].indexOf(p.action)<0)throw new Error('INVALID_REQUEST');
    var requiresVerification=n.schema.prefix!=='COT';
    if(!lock.tryLock(25000)) return {ok:false,error:'BUSY'};
    locked=true;
    book=SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('GLV_SHEET_ID'));
    var sheet=book.getSheetByName(n.schema.sheet);
    if(requiresVerification)GLV_VERIFICATION_HEADERS.forEach(function(h,i){sheet.getRange(1,i+16).setValue(h);});
    var rows=sheet.getDataRange().getValues(),rowIndex=0,row,isNew=false;
    for(var i=1;i<rows.length;i++)if(rows[i][9]===p.retryId || (requiresVerification && rows[i][10]===n.hash)){rowIndex=i+1;row=rows[i];break;}
    if(row){if(row[10]!==n.hash) throw new Error('RETRY_CONFLICT');}
    else {
      // Retry identifiers cannot be reused for a different registration category.
      ['Clientes','Proveedores','Cotizaciones'].forEach(function(name){if(name===n.schema.sheet)return;var rs=book.getSheetByName(name).getDataRange().getValues();if(rs.some(function(r){return r[9]===p.retryId;}))throw new Error('RETRY_CONFLICT');});
      rateLimit_(book,n.email);
      if(p.action)throw new Error('INVALID_REQUEST');
      var code=requiresVerification?'':nextNumber_(sheet,n.schema.prefix);
      row=[code,p.kind,new Date().toISOString(),cell_(n.name),n.email,cell_(n.fields[n.schema.phone]),cell_(n.fields[n.schema.country]),JSON.stringify(n.fields),'PENDING',p.retryId,n.hash,p.origin+p.source,'PENDING','PENDING','PENDING'];
      if(requiresVerification)row=row.concat(['PENDIENTE','','',0,0,0,'','[]','PENDING']);
      sheet.appendRow(row);rowIndex=sheet.getLastRow();SpreadsheetApp.flush();isNew=true;
    }
    if(requiresVerification && !row[0]){
      if(row[15]!=='VERIFICADO'){var pending=verifyPending_(book,sheet,rowIndex,row,n,p,isNew);if(pending)return pending;}
      row[0]=nextNumber_(sheet,n.schema.prefix);sheet.getRange(rowIndex,1).setValue(row[0]);SpreadsheetApp.flush();
    }
    var quote=gosQuoteKind_(p.kind);
    // Clientes/proveedores: GOS primero (comportamiento KYC existente). Cotizaciones: avisos internos primero y GOS después,
    // de modo que un GOS lento o caído nunca retrase ni impida el aviso a serviciosglvsas@gmail.com.
    if(requiresVerification)gosBridge_(book,{kind:p.kind,retryId:row[9],source:row[11]},n,row[0],sheet,rowIndex);
    var result=deliverMails_(book,sheet,rowIndex,row,n.fields,n.schema,requiresVerification);
    if(quote){try{gosBridge_(book,{kind:p.kind,retryId:row[9],source:row[11]},n,row[0],sheet,rowIndex);}catch(ignored){}}
    return result;
  } catch(err) {
    var known=['OWNER_REQUIRED','NOT_CONFIGURED','INVALID_REQUEST','INVALID_ORIGIN','SPAM_REJECTED','INVALID_FIELDS','REQUIRED_FIELDS','DECLARATIONS_REQUIRED','INVALID_EMAIL','TEST_ONLY','RATE_LIMIT','RETRY_CONFLICT','SEQUENCE_EXHAUSTED'];
    var message=known.indexOf(err.message)>=0?err.message:'SERVICE_ERROR';
    if(book)try{book.getSheetByName('Errores técnicos').appendRow([new Date().toISOString(),/^[a-f0-9-]{36}$/.test(p && p.retryId || '')?p.retryId:'',message]);}catch(ignored){}
    return {ok:false,error:message};
  } finally {if(locked)lock.releaseLock();}
}
