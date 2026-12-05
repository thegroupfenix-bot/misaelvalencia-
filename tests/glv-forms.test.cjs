const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

function fixture() {
  class Sheet {
    constructor(){this.rows=[Array(15).fill('header')];}
    getLastRow(){return this.rows.length;}
    appendRow(row){this.rows.push([...row]);}
    getDataRange(){return {getValues:()=>this.rows.map(r=>[...r])};}
    getRange(row,col,n=1,width=1){const self=this;return {
      getValues(){return self.rows.slice(row-1,row-1+n).map(r=>r.slice(col-1,col-1+width));},
      getValue(){return self.rows[row-1][col-1];},
      setValue(value){self.rows[row-1][col-1]=value;}
    };}
  }
  const sheets=Object.fromEntries(['Clientes','Proveedores','Cotizaciones','Registro de envíos','Errores técnicos'].map(n=>[n,new Sheet()]));
  const properties=new Map([['GLV_SHEET_ID','private-test-sheet'],['GLV_SIGNING_SECRET','test-only-secret'],['GLV_MODE','TEST']]);
  const mails=[];let owner='serviciosglvsas@gmail.com',failAt=0,quota=100,locked=false;
  const context={console,Date,JSON,Object,String,Number,Math,Error,
    Session:{getEffectiveUser:()=>({getEmail:()=>owner}),getActiveUser:()=>({getEmail:()=>owner})},
    ContentService:{MimeType:{JSON:'application/json'},createTextOutput:value=>({value,setMimeType(){return this;}})},
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>properties.get(k),setProperty:(k,v)=>properties.set(k,v)})},
    SpreadsheetApp:{openById:()=>({getSheetByName:n=>sheets[n]}),flush(){}},
    LockService:{getScriptLock:()=>({tryLock(){if(locked)return false;locked=true;return true;},releaseLock(){locked=false;}})},
    Utilities:{getUuid:()=>crypto.randomUUID(),DigestAlgorithm:{SHA_256:'sha256'},computeDigest:(alg,s)=>crypto.createHash(alg).update(s).digest(),computeHmacSha256Signature:(s,key)=>crypto.createHmac('sha256',key).update(s).digest(),base64EncodeWebSafe:b=>Buffer.from(b).toString('base64url'),formatDate:(d,tz,format)=>format==='yyyy'?new Intl.DateTimeFormat('en',{year:'numeric',timeZone:tz}).format(d):d.toISOString()},
    MailApp:{getRemainingDailyQuota:()=>quota,sendEmail:m=>{if(mails.length+1===failAt)throw Error('transport uncertain');mails.push(m);quota--;}}
  };
  vm.createContext(context);vm.runInContext(fs.readFileSync('services/glv-forms/Code.gs','utf8'),context);
  function payload(kind='home') {
    const schema=context.GLV_SCHEMA[kind],fields={};
    schema.required.forEach(k=>fields[k]='PRUEBA TÉCNICA');
    (schema.checks||[]).forEach(k=>fields[k]='true');
    fields[schema.email]='serviciosglvsas@gmail.com';fields[schema.name]='PRUEBA TÉCNICA';
    fields[schema.phone]='0000000';fields[schema.country]='Colombia';
    fields.private_document='PRIVATE_DOCUMENT_DO_NOT_EMAIL_APPLICANT';
    const p={kind,source:schema.source,origin:'https://glvservicesexp.com',retryId:crypto.randomUUID(),channel:crypto.randomBytes(16).toString('hex'),issued:Date.now()-5000,website:'',fields};
    p.signature=context.sign_(p.origin+'|'+p.channel+'|'+p.issued);return p;
  }
  return {context,sheets,properties,mails,payload,owner:v=>owner=v,failAt:v=>failAt=v,quota:v=>quota=v,lock:v=>locked=v};
}
test('all nine form variants save complete data and send exactly three emails',()=>{
  for(const kind of Object.keys(fixture().context.GLV_SCHEMA)){
    const f=fixture(),p=f.payload(kind);let r=f.context.submitForm(p);const otp=r.state==='PENDIENTE';if(otp){const code=f.mails[0].body.match(/es: (\d{6})/)[1];r=f.context.submitForm({...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()});}const mails=f.mails.slice(otp?1:0);
    assert.equal(r.ok,true,kind);assert.match(r.code,/^GLV-(CL|PRV|COT)-\d{4}-000001$/);
    assert.equal(mails.length,3);const cot=r.code.includes('-COT-');
    assert.equal(mails[cot?1:0].to,'contabilidad@glvservicesexp.com');
    assert.equal(mails[cot?0:1].to,'serviciosglvsas@gmail.com');assert.equal(mails[2].to,p.fields[f.context.GLV_SCHEMA[kind].email]);
    assert.equal(mails[0].body,mails[1].body);
    mails.forEach(m=>assert.ok(m.body.includes(r.code)));
    assert.ok(mails[0].body.includes('PRIVATE_DOCUMENT_DO_NOT_EMAIL_APPLICANT'));
    assert.ok(!mails[2].body.includes('PRIVATE_DOCUMENT_DO_NOT_EMAIL_APPLICANT'));
    assert.equal(f.sheets[f.context.GLV_SCHEMA[kind].sheet].rows[1][8],'SENT');
    assert.equal(f.sheets['Registro de envíos'].rows.length,otp?6:5,'incl. one durable BRIDGE_NOT_ENABLED entry');
  }
});
test('identical retry returns same number without sending again',()=>{
  const f=fixture(),p=f.payload(),a=f.context.submitForm(p),b=f.context.submitForm(p);
  assert.equal(a.code,b.code);assert.equal(b.ok,true);assert.equal(f.mails.length,3);assert.equal(f.sheets.Cotizaciones.rows.length,2);
});
test('HTTP JSON transport validates challenge and rejects malformed submissions',()=>{
  const f=fixture();
  assert.equal(JSON.parse(f.context.doPost({postData:{contents:'invalid'}}).value).ok,false);
  assert.equal(JSON.parse(f.context.doGet({parameter:{transport:'json',origin:'https://evil.example',channel:'a'.repeat(32)}}).value).ok,false);
  const challenge=JSON.parse(f.context.doGet({parameter:{transport:'json',origin:'https://glvservicesexp.com',channel:'a'.repeat(32)}}).value);
  assert.equal(challenge.ok,true);assert.ok(challenge.signature);
  const p=f.payload();
  const result=JSON.parse(f.context.doPost({postData:{contents:JSON.stringify(p)}}).value);
  assert.equal(result.ok,true);assert.equal(f.mails.length,3);
  assert.equal(JSON.parse(f.context.doPost({postData:{contents:JSON.stringify(p)}}).value).code,result.code);
  assert.equal(f.mails.length,3);
});
test('changed payload with same retry id rejected; independent requests get distinct numbers',()=>{
  const f=fixture(),p=f.payload(),a=f.context.submitForm(p);p.fields.telefono='another';
  assert.equal(f.context.submitForm(p).error,'RETRY_CONFLICT');
  const q=f.payload();q.fields.mensaje+=' diferente';const b=f.context.submitForm(q);assert.notEqual(a.code,b.code);
});
test('all supplier categories share one sequence',()=>{
  const f=fixture();['supplier','service','other'].forEach((kind,i)=>{
    const p=f.payload(kind);f.context.submitForm(p);
    const code=f.mails.at(-1).body.match(/es: (\d{6})/)[1];
    assert.ok(f.context.submitForm({...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()}).code.endsWith(String(i+1).padStart(6,'0')));
  });
});
test('sequence restored from sheet if counter missing',()=>{
  const f=fixture();const first=f.context.submitForm(f.payload());
  for(const key of f.properties.keys())if(key.startsWith('SEQ_'))f.properties.delete(key);
  const second=f.context.submitForm(f.payload());assert.notEqual(first.code,second.code);assert.ok(second.code.endsWith('000002'));
});
test('uncertain delivery is logged and not resent automatically',()=>{
  const f=fixture(),p=f.payload();f.failAt(2);const a=f.context.submitForm(p);
  assert.equal(a.ok,false);assert.equal(a.error,'DELIVERY_REVIEW');f.failAt(0);
  const b=f.context.submitForm(p);assert.equal(a.code,b.code);assert.equal(b.ok,false);assert.equal(f.mails.length,1);
  assert.equal(f.sheets.Cotizaciones.rows[1][13],'SENT','internal GLV notice goes first for quotations');assert.equal(f.sheets.Cotizaciones.rows[1][12],'UNKNOWN');
});
test('quota recovery sends remaining mail only, preserving reference',()=>{
  const f=fixture(),p=f.payload();f.quota(1);const a=f.context.submitForm(p);assert.equal(a.error,'MAIL_QUOTA');
  f.quota(100);const b=f.context.submitForm(p);assert.equal(a.code,b.code);assert.equal(b.ok,true);assert.equal(f.mails.length,3);
});
test('wrong owner, invalid email, missing required fields and declarations rejected',()=>{
  for(const [edit,error] of [
    [p=>p.fields.k_email='invalid','INVALID_EMAIL'],[p=>delete p.fields.k_nit,'REQUIRED_FIELDS'],[p=>p.fields.k_check1='false','DECLARATIONS_REQUIRED'],[p=>p.fields.k_email='third-party@example.com','TEST_ONLY']
  ]){const f=fixture(),p=f.payload('client');edit(p);assert.equal(f.context.submitForm(p).error,error);assert.equal(f.mails.length,0);}
  const f=fixture();f.owner('wrong@example.com');assert.equal(f.context.submitForm(f.payload()).error,'OWNER_REQUIRED');
});
test('origin, source, signature, minimum fill time and honeypot validated',()=>{
  for(const edit of [p=>p.origin='https://evil.example',p=>p.source='/bad',p=>p.signature='bad',p=>p.issued=Date.now(),p=>p.website='spam']){
    const f=fixture(),p=f.payload();edit(p);assert.equal(f.context.submitForm(p).ok,false);assert.equal(f.mails.length,0);
  }
});
test('rate limit applies to new submissions, not successful retries',()=>{
  const f=fixture(),p=f.payload();f.context.submitForm(p);for(let i=0;i<4;i++)assert.equal(f.context.submitForm(f.payload()).ok,true);
  assert.equal(f.context.submitForm(f.payload()).error,'RATE_LIMIT');assert.equal(f.context.submitForm(p).ok,true);
});
test('script lock prevents concurrent allocation and is released after exceptions',()=>{
  const f=fixture();f.lock(true);assert.equal(f.context.submitForm(f.payload()).error,'BUSY');assert.equal(f.mails.length,0);
  f.lock(false);assert.equal(f.context.submitForm(f.payload()).ok,true);
});
test('spreadsheet formula injection is escaped',()=>{
  const f=fixture(),p=f.payload();p.fields.telefono='=IMPORTXML("https://evil.example", "x")';f.context.submitForm(p);
  assert.ok(f.sheets.Cotizaciones.rows[1][5].startsWith("'="));
});
test('inline scripts parse; migrated pages have no legacy mail transport or code generator',()=>{
  for(const page of ['index.html','registro-clientes.html','registro-proveedores.html','cotizacion.html']){
    const html=fs.readFileSync(page,'utf8');
    for(const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
      if(!/type=["']application\/ld\+json/i.test(script[1]))new vm.Script(script[2],{filename:page});
    }
    assert.ok(html.includes('/assets/js/glv-forms.js'));
    assert.ok(!html.includes('function sendW3F('));assert.ok(!html.includes('function glvGenCode('));assert.ok(!html.includes('api.web3forms.com'));
  }
});

function browserFixture(result,endpoint='https://script.google.com/macros/s/test-deployment/exec') {
  const fields={gn_n:'PRUEBA TÉCNICA GLV',gn_e:'PRUEBA TÉCNICA',gn_pa:'Colombia',gn_em:'serviciosglvsas@gmail.com',gn_d:'Prueba sin venta',gn_agent:'agent1'};
  const inputs=Object.entries(fields).map(([id,value])=>({id,value,type:id==='gn_em'?'email':'text',disabled:false,checkValidity:()=>true,focus(){}}));
  const buttons=[{disabled:false}];const listeners=[],store=new Map(),requests=[];let statusNode;
  const root={dataset:{},querySelectorAll(selector){return selector==='button'?buttons:inputs;},querySelector(selector){return selector==='[data-glv-status]'?statusNode:null;},appendChild(el){statusNode=el;}};
  const document={readyState:'loading',addEventListener(){},getElementById:id=>id==='genForm'?root:null,createElement:tag=>({tag,dataset:{},style:{},setAttribute(){}}),body:{appendChild(frame){const channel=new URL(frame.src).searchParams.get('channel');setImmediate(()=>listeners.forEach(fn=>fn({origin:'https://n-test-script.googleusercontent.com',source:bridge,data:{type:'GLV_READY',channel}})));}}};
  const bridge={postMessage(message){requests.push(message);setImmediate(()=>listeners.forEach(fn=>fn({origin:'https://n-test-script.googleusercontent.com',source:bridge,data:{type:'GLV_RESULT',channel:message.channel,requestId:message.requestId,result}})));}};
  const window={GLV_FORMS_CONFIG:{endpoint},addEventListener:(type,fn)=>listeners.push(fn)};
  const context={window,document,location:{origin:'http://127.0.0.1:8799'},crypto:crypto.webcrypto,TextEncoder,URL,setTimeout,clearTimeout,console,AbortController,fetch:async(url,options)=>{if(options.method==='POST'){requests.push({payload:JSON.parse(options.body)});return {ok:true,json:async()=>result};}const u=new URL(url);return {ok:true,json:async()=>({ok:true,origin:u.searchParams.get('origin'),channel:u.searchParams.get('channel'),issued:Date.now()-5000,signature:'test-signature'})};},MutationObserver:class{},localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}};
  vm.createContext(context);vm.runInContext(fs.readFileSync('assets/js/glv-forms.js','utf8'),context);
  return {forms:window.GLVForms,requests,root,inputs,buttons,status:()=>statusNode?.textContent};
}
test('browser refuses success when endpoint is not activated',async()=>{
  const f=browserFixture(null,'');let success=false;
  const r=await f.forms.submit('quote',{success(){success=true;}});
  assert.equal(r,false);assert.equal(success,false);assert.equal(f.requests.length,0);assert.match(f.status(),/pendiente de activación/);assert.equal(f.buttons[0].disabled,false);
});
test('browser waits for JSON confirmation and preserves retry id',async()=>{
  const f=browserFixture({ok:true,code:'GLV-COT-2026-000001',mailStatus:'SENT'});let calls=0;
  const first=f.forms.submit('quote',{success(){calls++;}});assert.equal(calls,0);assert.equal(f.buttons[0].disabled,true);
  assert.equal(await f.forms.submit('quote'),false);
  await first;assert.equal(calls,1);assert.match(f.status(),/GLV-COT-2026-000001/);
  await f.forms.submit('quote');assert.equal(f.requests[0].payload.retryId,f.requests[1].payload.retryId);
  assert.equal(f.requests[0].payload.fields.gn_em,'serviciosglvsas@gmail.com');
  assert.equal(f.requests[0].payload.email,'serviciosglvsas@gmail.com');
});
test('non-function success option does not turn a confirmed submission into failure',async()=>{
  const f=browserFixture({ok:true,code:'GLV-COT-2026-000001',mailStatus:'SENT'});
  assert.equal((await f.forms.submit('quote',{success:'serviciosglvsas@gmail.com'})).ok,true);
  assert.match(f.status(),/Solicitud recibida/);
});
test('browser does not show success for partial delivery',async()=>{
  const f=browserFixture({ok:false,error:'MAIL_QUOTA',code:'GLV-COT-2026-000001'});let success=false;
  assert.equal(await f.forms.submit('quote',{success(){success=true;}}),false);assert.equal(success,false);assert.match(f.status(),/requieren revisión/);
});

test('pending registration allocates no number, exposes no OTP and duplicate requests do not resend',()=>{
  const f=fixture(),p=f.payload('client'),r=f.context.submitForm(p),row=f.sheets.Clientes.rows[1];
  assert.equal(r.state,'PENDIENTE');assert.equal(r.code,undefined);assert.equal(row[0],'');assert.equal(row[15],'PENDIENTE');assert.equal(f.mails.length,1);
  const code=f.mails[0].body.match(/es: (\d{6})/)[1];
  assert.ok(!JSON.stringify(r).includes(code));assert.ok(!JSON.stringify(f.sheets).includes(code));assert.ok(![...f.properties.keys()].some(k=>k.startsWith('SEQ_')));
  assert.equal(f.context.submitForm(p).state,'PENDIENTE');assert.equal(f.context.submitForm({...p,retryId:crypto.randomUUID()}).state,'PENDIENTE');assert.equal(f.mails.length,1);assert.equal(f.sheets.Clientes.rows.length,2);
  assert.ok(Math.abs(Date.parse(r.expiresAt)-Date.now()-900000)<1000);
});
test('five incorrect attempts block even the correct code; network retry does not consume twice',()=>{
  const f=fixture(),p=f.payload('client');f.context.submitForm(p);const code=f.mails[0].body.match(/es: (\d{6})/)[1],wrong=code==='000000'?'999999':'000000';
  const attempt={...p,action:'verify',verificationCode:wrong,attemptId:crypto.randomUUID()};
  assert.equal(f.context.submitForm(attempt).attemptsRemaining,4);assert.equal(f.context.submitForm(attempt).attemptsRemaining,4);
  for(let i=0;i<4;i++)f.context.submitForm({...attempt,attemptId:crypto.randomUUID()});
  assert.equal(f.context.submitForm({...attempt,verificationCode:code,attemptId:crypto.randomUUID()}).error,'ATTEMPTS_EXHAUSTED');assert.equal(f.sheets.Clientes.rows[1][0],'');assert.equal(f.mails.length,1);
});
test('expiry, resend cooldown, old-code invalidation and resend ceiling are enforced',()=>{
  const f=fixture(),p=f.payload('supplier');f.context.submitForm(p);const old=f.mails[0].body.match(/es: (\d{6})/)[1],row=f.sheets.Proveedores.rows[1];
  assert.equal(f.context.submitForm({...p,action:'resend'}).error,'RESEND_WAIT');row[17]=new Date(Date.now()-1).toISOString();
  assert.equal(f.context.submitForm({...p,action:'verify',verificationCode:old,attemptId:crypto.randomUUID()}).error,'CODE_EXPIRED');row[19]=Date.now()-61000;
  assert.equal(f.context.submitForm({...p,action:'resend'}).state,'PENDIENTE');const fresh=f.mails.at(-1).body.match(/es: (\d{6})/)[1];
  if(old!==fresh)assert.equal(f.context.submitForm({...p,action:'verify',verificationCode:old,attemptId:crypto.randomUUID()}).error,'INVALID_CODE');
  row[19]=Date.now()-61000;row[20]=5;assert.equal(f.context.submitForm({...p,action:'resend'}).error,'VERIFICATION_LIMIT');
});
test('verified client gets exactly one definitive number in three final emails and welcome links',()=>{
  const f=fixture(),p=f.payload('client');f.context.submitForm(p);const code=f.mails[0].body.match(/es: (\d{6})/)[1];
  const request={...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()};const r=f.context.submitForm(request);
  assert.equal(r.state,'VERIFICADO');assert.match(r.code,/GLV-CL-\d{4}-000001/);assert.equal(f.sheets.Clientes.rows[1][15],'VERIFICADO');assert.equal(f.sheets.Clientes.rows[1][16],'');
  assert.equal(f.mails.length,4);f.mails.slice(1).forEach(m=>{assert.ok(m.body.includes(r.code));assert.ok(!m.body.includes(code));});
  assert.match(f.mails[3].body,/Bienvenido/);assert.match(f.mails[3].body,/https:\/\/www.glvservicesexp.com/);assert.match(f.mails[3].body,/registro-proveedores/);
  assert.equal(f.context.submitForm(request).code,r.code);assert.equal(f.context.submitForm(p).code,r.code);assert.equal(f.mails.length,4);
});
test('partial receipt delivery after verification retries safely with the same number',()=>{
 const f=fixture(),p=f.payload('client');f.context.submitForm(p);const code=f.mails[0].body.match(/es: (\d{6})/)[1];f.quota(1);
 const r=f.context.submitForm({...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()});assert.equal(r.error,'MAIL_QUOTA');assert.ok(r.code);f.quota(100);
 const done=f.context.submitForm(p);assert.equal(done.code,r.code);assert.equal(done.mailStatus,'SENT');assert.equal(f.mails.length,4);
});
test('legacy numbered records retain their number and never send a new verification challenge',()=>{
 const f=fixture(),p=f.payload('client'),n=f.context.normalize_(p);
 f.sheets.Clientes.appendRow(['GLV-CL-2026-000042','client',new Date().toISOString(),'PRUEBA TÉCNICA',n.email,'','','','SENT',p.retryId,n.hash,p.origin+p.source,'SENT','SENT','SENT']);
 assert.equal(f.context.submitForm(p).code,'GLV-CL-2026-000042');assert.equal(f.mails.length,0);
});


test('LIVE bridge requires explicit approval and persists retry until a matching GOS receipt',()=>{
  const f=fixture();
  f.properties.set('GLV_MODE','LIVE');
  f.properties.set('GLV_GOS_BRIDGE','ENABLED');
  f.properties.set('GLV_GOS_URL','https://gos.example.invalid');
  f.properties.set('GLV_GOS_ALLOWED_HOST','gos.example.invalid');
  assert.equal(f.context.gosBridgeTarget_(),null);
  f.properties.set('GLV_GOS_LIVE_APPROVED','YES');
  f.properties.set('GLV_GOS_BRIDGE_SECRET','x'.repeat(40)); // clientes: sin credencial no hay llamada
  assert.equal(f.context.gosBridgeTarget_(),'https://gos.example.invalid/clients/kyc');
  const calls=[];let valid=false;
  f.context.UrlFetchApp={fetch:(url,options)=>{
    calls.push({url,options});
    const body=JSON.parse(options.payload);
    return {getResponseCode:()=>201,getContentText:()=>JSON.stringify({ok:true,client_id:42,glv_code:valid?body.glv_code:'WRONG'})};
  }};
  const p=f.payload('client');f.context.submitForm(p);
  assert.equal(calls.length,0,'unverified registration never enters GOS');
  const code=f.mails[0].body.match(/es: (\d{6})/)[1];
  const result=f.context.submitForm({...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()});
  assert.equal(result.ok,true,'mail confirmation remains available');
  assert.equal(f.sheets.Clientes.rows[1][24],'PENDING','HTTP success without matching receipt is not delivery');
  assert.equal(calls[0].options.followRedirects,false);
  valid=true;
  assert.equal(f.context.retryPendingGOS().processed,1);
  assert.equal(calls[0].options.payload,calls[1].options.payload,'background retry is byte-identical');
  assert.equal(f.sheets.Clientes.rows[1][24],'SENT');
  assert.equal(f.mails.length,4,'retry does not send applicant mail');
  assert.equal(f.context.retryPendingGOS().processed,0);
  f.context.submitForm({...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()});
  assert.equal(calls.length,2,'acknowledged registration is not resent');
});

test('missing bridge secret records a durable CONFIG_MISSING marker, sends nothing and recovers once configured without duplicates',()=>{
  const f=fixture();
  f.properties.set('GLV_MODE','LIVE');f.properties.set('GLV_GOS_BRIDGE','ENABLED');f.properties.set('GLV_GOS_LIVE_APPROVED','YES');
  f.properties.set('GLV_GOS_URL','https://gos.example.invalid');f.properties.set('GLV_GOS_ALLOWED_HOST','gos.example.invalid');
  const calls=[];
  f.context.UrlFetchApp={fetch:(url,options)=>{calls.push({url,options});const b=JSON.parse(options.payload);return {getResponseCode:()=>201,getContentText:()=>JSON.stringify({ok:true,client_id:7,glv_code:b.glv_code})};}};
  const p=f.payload('client');f.context.submitForm(p);
  const code=f.mails[0].body.match(/es: (\d{6})/)[1];
  const verify=()=>f.context.submitForm({...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()});
  assert.equal(verify().ok,true,'verified registration still completes and mails');
  assert.equal(calls.length,0,'no request without credential');
  assert.equal(f.sheets.Clientes.rows[1][24],'CONFIG_MISSING','durable, not silently omitted');
  assert.equal(f.sheets.Clientes.rows[1][15],'VERIFICADO');
  const mailsBefore=f.mails.length;
  assert.deepEqual({...f.context.retryPendingGOS()},{processed:0,configMissing:true});
  assert.equal(calls.length,0,'retry without credential sends nothing');
  assert.equal(f.sheets.Clientes.rows[1][24],'CONFIG_MISSING');
  assert.equal(f.context.pendingRegistrationsReport().items.filter(i=>i.gos==='CONFIG_MISSING').length,1,'visible in owner report');
  f.properties.set('GLV_GOS_BRIDGE_SECRET','short'); // < 32 caracteres: sigue sin credencial
  assert.equal(f.context.retryPendingGOS().configMissing,true);assert.equal(calls.length,0);
  f.properties.set('GLV_GOS_BRIDGE_SECRET','x'.repeat(40));
  assert.equal(f.context.retryPendingGOS().processed,1);
  assert.equal(calls.length,1);assert.equal(calls[0].options.headers['X-GLV-Bridge-Key'],'x'.repeat(40));
  assert.equal(f.sheets.Clientes.rows[1][24],'SENT');
  assert.equal(f.context.retryPendingGOS().processed,0);verify();
  assert.equal(calls.length,1,'no resend after SENT');
  assert.equal(f.sheets.Clientes.rows.length,2,'one client row only');
  assert.equal(f.mails.length,mailsBefore,'retry sends no additional mail');
});

test('background GOS retry is owner restricted and does not import historical or unverified rows',()=>{
  const f=fixture();f.properties.set('GLV_GOS_BRIDGE','ENABLED');f.properties.set('GLV_GOS_ISOLATED','YES');
  f.properties.set('GLV_GOS_URL','https://gos.example.invalid');f.properties.set('GLV_GOS_ALLOWED_HOST','gos.example.invalid');
  const row=[]; row[0]='GLV-CL-2026-000001';row[1]='client';row[15]='VERIFICADO';
  f.sheets.Clientes.appendRow(row);
  const pending=[...row];pending[24]='PENDING';pending[15]='PENDIENTE';f.sheets.Clientes.appendRow(pending);
  f.context.UrlFetchApp={fetch:()=>{throw Error('must not fetch');}};
  assert.equal(f.context.retryPendingGOS().processed,0);
  f.owner('outsider@example.invalid');
  assert.throws(()=>f.context.retryPendingGOS(),/OWNER_REQUIRED/);
});

test('LIVE may target exact approved corporate GOS host while TEST cannot',()=>{
  const f=fixture();
  f.properties.set('GLV_GOS_BRIDGE','ENABLED');f.properties.set('GLV_GOS_ISOLATED','YES');
  f.properties.set('GLV_GOS_URL','https://gos.glvservicesexp.com');f.properties.set('GLV_GOS_ALLOWED_HOST','gos.glvservicesexp.com');
  assert.equal(f.context.gosBridgeTarget_(),null);
  f.properties.set('GLV_MODE','LIVE');f.properties.set('GLV_GOS_LIVE_APPROVED','YES');
  assert.equal(f.context.gosBridgeTarget_(),'https://gos.glvservicesexp.com/clients/kyc');
  f.properties.set('GLV_GOS_ALLOWED_HOST','other.glvservicesexp.com');
  assert.equal(f.context.gosBridgeTarget_(),null);
});
test('pending report is owner-only, lists unverified suppliers without personal data (100 iterations)',()=>{
  // Apps Script allows 25 submissions per hour in total (rateLimit_), so run 5 independent sheets x 20 iterations.
  let pending=0;
  for(let b=0;b<5;b++){
    const f=fixture();f.properties.set('GLV_MODE','LIVE');
    for(let i=0;i<20;i++){
      const kind=['supplier','service','other'][i%3],p=f.payload(kind);p.fields[f.context.GLV_SCHEMA[kind].email]=`p${b}x${i}@example.invalid`;
      // Requesting the code saves the row as PENDIENTE; no internal alert is sent until it is verified.
      const first=f.context.submitForm(p);assert.equal(first.state,'PENDIENTE',JSON.stringify({b,i,first}));
      if(i%2===0){const code=f.mails[f.mails.length-1].body.match(/es: (\d{6})/)[1];assert.equal(f.context.submitForm({...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()}).ok,true);}
    }
    const r=f.context.pendingRegistrationsReport();pending+=r.pending;
    assert.equal(r.pending,20,'10 unverified + 10 verified awaiting the bridge (CONFIG_MISSING)');
    assert.equal(r.items.filter(x=>x.verification==='PENDIENTE').length,10);
    assert.ok(r.items.filter(x=>x.verification==='VERIFICADO').every(x=>x.gos==='CONFIG_MISSING'));
    assert.ok(r.items.every(x=>x.sheet==='Proveedores'));
    assert.ok(!/example\.invalid|PRUEBA|PRIVATE_DOCUMENT/.test(JSON.stringify(r)),'no personal data in the report');
    const before=f.mails.length;f.context.pendingRegistrationsReport();assert.equal(f.mails.length,before,'read-only');
    f.owner('someone@example.invalid');assert.throws(()=>f.context.pendingRegistrationsReport(),/OWNER_REQUIRED/);
  }
  assert.equal(pending,100);
});

// ── Cotizaciones → Leads GOS (PR179) ─────────────────────────────────────────
const QUOTE_KINDS=['quote','sheep','eggs','catalog','home'];
function quoteBridge(f,{secret='x'.repeat(40),fetch}={}){
  f.properties.set('GLV_MODE','LIVE');f.properties.set('GLV_GOS_BRIDGE','ENABLED');f.properties.set('GLV_GOS_LIVE_APPROVED','YES');
  f.properties.set('GLV_GOS_URL','https://gos.example.invalid');f.properties.set('GLV_GOS_ALLOWED_HOST','gos.example.invalid');
  if(secret)f.properties.set('GLV_GOS_BRIDGE_SECRET',secret);
  const calls=[];
  f.context.UrlFetchApp={fetch:(url,options)=>{calls.push({url,options});if(fetch)return fetch(url,options,calls);const b=JSON.parse(options.payload);return {getResponseCode:()=>201,getContentText:()=>JSON.stringify({ok:true,id:9,glv_code:b.glv_code})};}};
  return calls;
}
test('every quotation variant reaches GOS authenticated, without agent, with contact/product/destination/UTM, and owner notice is first',()=>{
  for(const kind of QUOTE_KINDS){
    const f=fixture(),calls=quoteBridge(f),p=f.payload(kind);p.fields.utm_source='newsletter';p.fields.gn_division='granos';p.fields.utm_campaign='prueba';
    p.signature=f.context.sign_(p.origin+'|'+p.channel+'|'+p.issued);
    f.properties.set('GLV_MODE','LIVE');
    const r=f.context.submitForm(p);
    assert.equal(r.ok,true,kind);assert.equal(calls.length,1,kind);
    assert.equal(calls[0].url,'https://gos.example.invalid/quotes/intake');
    assert.equal(calls[0].options.headers['X-GLV-Bridge-Key'],'x'.repeat(40));
    const b=JSON.parse(calls[0].options.payload);
    assert.equal(b.glv_code,r.code);assert.equal(b.retry_id,p.retryId);assert.equal(b.kind,kind);
    assert.equal(b.empresa,'PRUEBA TÉCNICA');assert.equal(b.email,'serviciosglvsas@gmail.com');assert.equal(b.pais,'Colombia');assert.equal(b.tel,'0000000');
    assert.ok(b.source.endsWith(f.context.GLV_SCHEMA[kind].source));assert.equal(b.utm.utm_source,'newsletter');assert.ok(b.producto,kind+' has product');
    assert.ok(!('agent' in b)&&!('assigned_agent' in b)&&!('agente' in b),'no agent in payload');
    assert.equal(f.sheets.Cotizaciones.rows[1][24],'SENT');
    assert.equal(f.mails[0].to,'serviciosglvsas@gmail.com');assert.equal(f.mails.length,3);
    assert.match(f.sheets['Registro de envíos'].rows.map(x=>x[5]).join('|'),/Aceptado por MailApp; recepción en buzón pendiente/);
  }
});
test('GOS failure never blocks the internal notice; PENDING survives, retry is byte-identical and sends no extra mail',()=>{
  const f=fixture();let up=false;
  const calls=quoteBridge(f,{fetch:(u,o)=>{if(!up)throw Error('network down');const b=JSON.parse(o.payload);return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({ok:true,id:3,glv_code:b.glv_code})};}});
  const p=f.payload('quote');f.properties.set('GLV_MODE','LIVE');
  const r=f.context.submitForm(p);
  assert.equal(r.ok,true);assert.equal(f.mails.length,3);assert.equal(f.sheets.Cotizaciones.rows[1][24],'PENDING');assert.equal(f.sheets.Cotizaciones.rows[1][26],1);
  assert.ok(f.sheets['Registro de envíos'].rows.some(x=>x[2]==='GOS'&&x[4]==='FAILED'));
  assert.equal(f.context.pendingRegistrationsReport().items.filter(i=>i.sheet==='Cotizaciones'&&i.gos==='PENDING').length,1);
  up=true;assert.equal(f.context.retryPendingGOS().processed,1);
  assert.equal(calls[0].options.payload,calls[1].options.payload);
  assert.equal(f.sheets.Cotizaciones.rows[1][24],'SENT');assert.equal(f.mails.length,3,'no extra mail');
  assert.equal(f.context.retryPendingGOS().processed,0);assert.equal(f.context.submitForm(p).code,r.code);assert.equal(calls.length,2);assert.equal(f.sheets.Cotizaciones.rows.length,2);
});
test('missing bridge secret marks quotation CONFIG_MISSING durably, sends no request, still notifies, recovers once configured',()=>{
  const f=fixture(),calls=quoteBridge(f,{secret:''}),p=f.payload('eggs');f.properties.set('GLV_MODE','LIVE');
  assert.equal(f.context.submitForm(p).ok,true);
  assert.equal(calls.length,0);assert.equal(f.sheets.Cotizaciones.rows[1][24],'CONFIG_MISSING');assert.equal(f.mails.length,3);
  assert.equal(f.context.retryPendingGOS().configMissing,true);assert.equal(calls.length,0);
  f.properties.set('GLV_GOS_BRIDGE_SECRET','y'.repeat(40));
  assert.equal(f.context.retryPendingGOS().processed,1);assert.equal(calls.length,1);assert.equal(f.sheets.Cotizaciones.rows[1][24],'SENT');assert.equal(f.mails.length,3);
});
test('definitive GOS rejection (400/409) is REJECTED, not retried in a loop, and stays visible to the owner',()=>{
  const f=fixture(),calls=quoteBridge(f,{fetch:()=>({getResponseCode:()=>409,getContentText:()=>'{}'})});
  f.properties.set('GLV_MODE','LIVE');f.context.submitForm(f.payload('home'));
  assert.equal(f.sheets.Cotizaciones.rows[1][24],'REJECTED');assert.equal(f.context.retryPendingGOS().processed,0);assert.equal(calls.length,1);
  assert.equal(f.context.pendingRegistrationsReport().items[0].gos,'REJECTED');
});
test('owner mail failure does not stop GOS delivery; uncertain mail is never auto-resent',()=>{
  const f=fixture(),calls=quoteBridge(f);f.properties.set('GLV_MODE','LIVE');f.failAt(1);
  const p=f.payload('sheep'),a=f.context.submitForm(p);
  assert.equal(a.error,'DELIVERY_REVIEW');assert.equal(f.sheets.Cotizaciones.rows[1][24],'SENT','lead still delivered to GOS');
  f.failAt(0);f.context.submitForm(p);assert.equal(f.mails.length,0,'UNKNOWN mail is not retried automatically');assert.equal(calls.length,1);
});
test('quota exhaustion defers notices; owner retry completes only pending mails, never SENT ones',()=>{
  const f=fixture();quoteBridge(f);f.properties.set('GLV_MODE','LIVE');f.quota(1);
  const r=f.context.submitForm(f.payload('catalog'));
  assert.equal(r.error,'MAIL_QUOTA');assert.equal(f.mails.length,1);assert.equal(f.mails[0].to,'serviciosglvsas@gmail.com');
  assert.equal(f.sheets.Cotizaciones.rows[1][24],'SENT','GOS delivery independent of mail quota');
  assert.equal(f.context.retryPendingNotices().completed,0,'still no quota');
  f.quota(100);assert.deepEqual({...f.context.retryPendingNotices()},{processed:1,completed:1});
  assert.equal(f.mails.length,3);assert.equal(f.mails.filter(m=>m.to==='serviciosglvsas@gmail.com'&&m.body.startsWith('Número GLV')).length,1,'internal notice not duplicated');
  assert.equal(f.context.retryPendingNotices().processed,0);
  f.owner('outsider@example.invalid');assert.throws(()=>f.context.retryPendingNotices(),/OWNER_REQUIRED/);
});
test('controlled backfill: dry-run by default, marks only unmarked history, never resends delivered notices, idempotent',()=>{
  const f=fixture(),calls=quoteBridge(f),p=f.payload('quote');
  f.properties.set('GLV_GOS_BRIDGE','DISABLED');f.properties.set('GLV_MODE','LIVE');
  assert.equal(f.context.submitForm(p).ok,true);const mails=f.mails.length;
  f.sheets.Cotizaciones.rows[1][24]=undefined;f.sheets.Cotizaciones.rows[1][25]=undefined; // simula histórico anterior al puente (sin estado)
  f.properties.set('GLV_GOS_BRIDGE','ENABLED');
  assert.equal(f.context.retryPendingGOS().processed,0,'history is not imported implicitly');
  assert.deepEqual({...f.context.backfillQuoteLeadsGOS()},{candidates:1,marked:0,state:'PENDING',applied:false});
  assert.equal(f.sheets.Cotizaciones.rows[1][24],undefined);
  assert.equal(f.context.backfillQuoteLeadsGOS({apply:true}).marked,1);
  assert.equal(f.context.backfillQuoteLeadsGOS({apply:true}).candidates,0);
  assert.equal(f.context.retryPendingGOS().processed,1);assert.equal(calls.length,1);assert.equal(f.sheets.Cotizaciones.rows[1][24],'SENT');
  assert.equal(f.mails.length,mails,'no notice resent');
  f.owner('outsider@example.invalid');assert.throws(()=>f.context.backfillQuoteLeadsGOS({apply:true}),/OWNER_REQUIRED/);
});
test('backfill without credential marks CONFIG_MISSING and sends nothing',()=>{
  const f=fixture(),calls=quoteBridge(f,{secret:''}),p=f.payload('home');
  f.properties.set('GLV_GOS_BRIDGE','DISABLED');f.properties.set('GLV_MODE','LIVE');f.context.submitForm(p);f.properties.set('GLV_GOS_BRIDGE','ENABLED');
  assert.equal(f.context.backfillQuoteLeadsGOS({apply:true}).state,'CONFIG_MISSING');assert.equal(f.sheets.Cotizaciones.rows[1][24],'CONFIG_MISSING');assert.equal(calls.length,0);
});
test('concurrent submission is refused while the script lock is held and creates no duplicate',()=>{
  const f=fixture(),calls=quoteBridge(f),p=f.payload('quote');f.properties.set('GLV_MODE','LIVE');
  f.lock(true);assert.equal(f.context.submitForm(p).error,'BUSY');f.lock(false);
  assert.equal(f.sheets.Cotizaciones.rows.length,1);
  const a=f.context.submitForm(p),b=f.context.submitForm(p);
  assert.equal(a.code,b.code);assert.equal(f.sheets.Cotizaciones.rows.length,2);assert.equal(calls.length,1);assert.equal(f.mails.length,3);
});

// ── Transición de despliegue: Railway y Apps Script se actualizan por separado ─────────────────────
// Receptor simulado: idempotente por retry_id (como GOS). Cuenta una sola entrada por solicitud.
function receiver(f,{mode='old'}={}){
  const store=new Map(),log=[];
  f.context.UrlFetchApp={fetch:(url,options)=>{
    const b=JSON.parse(options.payload),key=options.headers&&options.headers['X-GLV-Bridge-Key'];log.push({url,key});
    if(mode==='old')return {getResponseCode:()=>404,getContentText:()=>'{}'};          // receptor anterior sin la ruta nueva
    if(mode==='badkey'||key!=='x'.repeat(40))return {getResponseCode:()=>401,getContentText:()=>'{}'}; // sin bypass de autenticación
    const dup=store.has(b.retry_id);if(!dup)store.set(b.retry_id,b);
    return {getResponseCode:()=>dup?200:201,getContentText:()=>JSON.stringify({ok:true,id:store.size,client_id:store.size,glv_code:b.glv_code,duplicate:dup})};
  }};
  return {store,log};
}
function enableBridge(f,secret){
  f.properties.set('GLV_MODE','LIVE');f.properties.set('GLV_GOS_BRIDGE','ENABLED');f.properties.set('GLV_GOS_LIVE_APPROVED','YES');
  f.properties.set('GLV_GOS_URL','https://gos.example.invalid');f.properties.set('GLV_GOS_ALLOWED_HOST','gos.example.invalid');
  if(secret)f.properties.set('GLV_GOS_BRIDGE_SECRET',secret);
}
function submitVerified(f,kind){
  const p=f.payload(kind);p.fields[f.context.GLV_SCHEMA[kind].email]=`${kind}${Math.random().toString(36).slice(2)}@example.invalid`;
  const r=f.context.submitForm(p);if(r.state!=='PENDIENTE')return {p,r};
  const code=f.mails[f.mails.length-1].body.match(/es: (\d{6})/)[1];
  return {p,r:f.context.submitForm({...p,action:'verify',verificationCode:code,attemptId:crypto.randomUUID()})};
}
const sheetOf=(f,kind)=>f.sheets[f.context.GLV_SCHEMA[kind].sheet];
test('transition A (Code.gs first): bridge off → no secret → old receiver 404/401 → new receiver; nothing lost, no duplicates, no extra mails',()=>{
  const f=fixture(),kinds=['client','supplier','quote','sheep','eggs','catalog','home'],rec=receiver(f,{mode:'old'});
  f.properties.set('GLV_MODE','LIVE'); // puente apagado
  const sent=kinds.map(k=>submitVerified(f,k));sent.forEach(s=>assert.equal(s.r.ok,true));
  const mails=f.mails.length;
  kinds.forEach(k=>assert.equal(sheetOf(f,k).rows.find(r=>r[1]===k)[24],'CONFIG_MISSING',`${k} durable while bridge is off`));
  assert.equal(rec.log.length,0,'no request while bridge off');
  assert.equal(f.context.retryPendingGOS().bridgeDisabled,true);
  enableBridge(f,''); // habilitado pero sin clave
  assert.equal(f.context.retryPendingGOS().configMissing,true);assert.equal(rec.log.length,0,'no credential → no request');
  enableBridge(f,'x'.repeat(40)); // clave configurada, receptor anterior sin ruta nueva
  f.context.retryPendingGOS();f.context.retryPendingGOS();
  assert.ok(rec.log.length>0);assert.equal(rec.store.size,0);
  kinds.forEach(k=>assert.equal(sheetOf(f,k).rows.find(r=>r[1]===k)[24],'PENDING',`${k} kept PENDING on 404`));
  assert.ok(f.sheets['Registro de envíos'].rows.some(r=>String(r.join('|')).includes('BRIDGE_ROUTE_UNAVAILABLE_HTTP_404')),'reason visible');
  Object.assign(rec,receiver(f,{mode:'badkey'})); // receptor nuevo con otra clave: rechazado, sin bypass
  f.context.retryPendingGOS();assert.equal(rec.store.size,0);
  assert.ok(f.sheets['Registro de envíos'].rows.some(r=>String(r.join('|')).includes('BRIDGE_AUTH_REJECTED_HTTP_401')));
  const ok=receiver(f,{mode:'new'});
  for(let i=0;i<4;i++)f.context.retryPendingGOS();
  assert.equal(ok.store.size,kinds.length,'exactly one entry per registration');
  kinds.forEach(k=>assert.equal(sheetOf(f,k).rows.find(r=>r[1]===k)[24],'SENT'));
  assert.equal(f.context.retryPendingGOS().processed,0);
  assert.equal(f.mails.length,mails,'recovery sends no additional notice or applicant mail');
});
test('transition B (receiver first): records saved by the old Code.gs are recovered by an explicit owner backfill without duplicates or mails',()=>{
  const f=fixture(),kinds=['client','supplier','quote','sheep','eggs','catalog','home'];f.properties.set('GLV_MODE','LIVE');
  kinds.forEach(k=>assert.equal(submitVerified(f,k).r.ok,true));
  const un=f.payload('client');un.fields.k_email='pend@example.invalid';assert.equal(f.context.submitForm(un).state,'PENDIENTE');
  // Code.gs anterior: sin estado GOS
  ['Clientes','Proveedores','Cotizaciones'].forEach(n=>f.sheets[n].rows.slice(1).forEach(r=>{r[24]=undefined;r[25]=undefined;}));
  const mails=f.mails.length;enableBridge(f,'x'.repeat(40));const rec=receiver(f,{mode:'new'});
  assert.equal(f.context.retryPendingGOS().processed,0,'history never imported implicitly');
  assert.deepEqual({...f.context.backfillRegistrationsGOS()},{candidates:kinds.length,marked:0,state:'PENDING',applied:false},'dry run, unverified excluded');
  assert.equal(f.context.backfillRegistrationsGOS({apply:true,limit:200}).marked,kinds.length);
  assert.equal(f.context.backfillRegistrationsGOS({apply:true}).candidates,0);
  for(let i=0;i<3;i++)f.context.retryPendingGOS();
  assert.equal(rec.store.size,kinds.length);
  assert.notEqual(f.sheets.Clientes.rows.find(r=>r[15]==='PENDIENTE')[24],'SENT','unverified never enters GOS');
  assert.equal(f.mails.length,mails,'no notice resent');
  f.owner('outsider@example.invalid');assert.throws(()=>f.context.backfillRegistrationsGOS({apply:true}),/OWNER_REQUIRED/);
});
test('internal notice never depends on the bridge state and is not resent by recovery',()=>{
  const f=fixture();f.properties.set('GLV_MODE','LIVE');
  f.context.UrlFetchApp={fetch:()=>{throw Error('network');}};
  const p=f.payload('quote');assert.equal(f.context.submitForm(p).ok,true);
  assert.equal(f.mails[0].to,'serviciosglvsas@gmail.com');assert.equal(f.sheets.Cotizaciones.rows[1][24],'CONFIG_MISSING');
  const n=f.mails.length;enableBridge(f,'x'.repeat(40));receiver(f,{mode:'new'});f.context.retryPendingGOS();
  assert.equal(f.sheets.Cotizaciones.rows[1][24],'SENT');assert.equal(f.mails.length,n);
});
