import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const read=(name)=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const html=read('app-real.html'),logic=read('app.js');
test('Every literal DOM reference in app.js resolves in app-real.html',()=>{
 const ids=new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m=>m[1]));
 const refs=[...logic.matchAll(/\$\(['"]([^'"]+)['"]\)/g)].map(m=>m[1]);
 assert.ok(refs.length>120);
 const missing=[...new Set(refs)].filter(x=>!ids.has(x));
 assert.deepEqual(missing,[]);
});
test('No duplicate HTML IDs',()=>{
 const ids=[...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m=>m[1]);
 assert.equal(ids.length,new Set(ids).size);
});
test('HTML forms are properly closed',()=>{
 for(const name of ['app-real.html','solicitud.html','presupuesto.html']){
  const c=read(name);
  assert.equal((c.match(/<form\b/gi)||[]).length,(c.match(/<\/form>/gi)||[]).length,name);
 }
});
test('Customer document archive is backed by staff metadata and storage',()=>{
 assert.match(html,/id="archiveUploadForm"/);
 assert.match(html,/id="myDocuments"/);
 assert.match(logic,/tato_register_document/);
 assert.match(logic,/storage\.from\(archiveBucket\)\.download/);
});
test('Cash functions include safeguards',()=>{
 assert.match(logic,/staff_record_order_payment/);
 assert.match(logic,/staff_adjust_payment/);
 assert.match(logic,/staff_close_cash_day/);
 assert.match(html,/name="received_confirmed"/);
});
test('No backend secrets appear in browser assets',()=>{
 for(const filename of ['app.js','solicitud.js','presupuesto.js','config.js','documentos-pdf.js']){
  assert.doesNotMatch(read(filename),/SUPABASE_SERVICE_ROLE_KEY|RESEND_API_KEY|MERCADOLIBRE_ACCESS_TOKEN/);
 }
});
test('Privacy notice is accessible to visitors',()=>{
 assert.match(read('solicitud.html'),/privacidad\.html/);
 assert.ok(existsSync(new URL('../privacidad.html',import.meta.url)));
});
test('All offline-cache assets exist',()=>{
 const sw=read('sw.js');
 const m=sw.match(/const ASSETS=\[([^\]]+)\]/);
 assert.ok(m);
 const paths=[...m[1].matchAll(/['"]\.\/([^'"]+)['"]/g)].map(x=>x[1]);
 for(const path of paths)assert.ok(existsSync(new URL('../'+path,import.meta.url)),path);
});


import vm from 'node:vm';
test('Industrial shortcut runs the actual form listener and switches km, hours and serial fields',()=>{
 const fields=new Map(),listeners=new Map();
 const field=id=>{
  if(fields.has(id))return fields.get(id);
  const f={value:id==='asset_type'?'auto':'',hidden:false,disabled:false,textContent:'',options:[],
   addEventListener(type,fn){listeners.set(id+':'+type,fn)},querySelector(){return field('details')}};
  fields.set(id,f);return f;
 };
 const shortcuts=['generator','large_engine'].map(type=>({
  dataset:{service:type==='generator'?'Mantención de equipos electrógenos':'Reparación y mantención de motores grandes',assetType:type},
  addEventListener(event,fn){listeners.set(type+':'+event,fn)}
 }));
 const document={getElementById:field,querySelectorAll(selector){return selector==='[data-service]'?shortcuts:[];}};
 const storage=new Map(),sessionStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)};
 const code=read('solicitud.js').replace(/^import .*;$/gm,'');
 vm.runInNewContext(code,{document,sessionStorage,crypto:{randomUUID:()=> 'test-key'},
  SUPABASE_URL:'https://example.invalid',SUPABASE_PUBLISHABLE_KEY:'test-only',pilotConnectionAllowed:()=>false,restrictPilotLinks:()=>{},Intl,Date,Set,Map});
 assert.equal(field('hours_field').hidden,true);
 field('odometer_km').value='12345';
 listeners.get('generator:click')();
 assert.equal(field('asset_type').value,'generator');
 assert.equal(field('service_type').value,'Mantención de equipos electrógenos');
 assert.equal(field('hours_field').hidden,false);
 assert.equal(field('equipment_hours').disabled,false);
 assert.equal(field('odometer_field').hidden,true);
 assert.equal(field('odometer_km').disabled,true);
 assert.equal(field('odometer_km').value,'');
 assert.equal(field('serial_label').textContent,'Número de serie del equipo');
 assert.equal(field('details').open,true);
 listeners.get('large_engine:click')();
 assert.equal(field('asset_type').value,'large_engine');
 assert.equal(field('service_type').value,'Reparación y mantención de motores grandes');
 assert.equal(field('hours_field').hidden,false);
 field('equipment_hours').value='123.4';
 field('asset_type').value='motorcycle';
 listeners.get('asset_type:change')();
 assert.equal(field('hours_field').hidden,true);
 assert.equal(field('equipment_hours').disabled,true);
 assert.equal(field('equipment_hours').value,'');
 assert.equal(field('odometer_field').hidden,false);
 assert.equal(field('serial_label').textContent,'VIN / número de serie');
 assert.equal(field('service_type').value,'');
 field('service_type').value='Mantención preventiva';
 field('asset_type').value='boat';
 listeners.get('asset_type:change')();
 assert.equal(field('service_type').value,'Mantención preventiva');
});
test('Agenda and quote editor use independent actions and payloads',()=>{
 assert.match(html,/id="saveAppointment"[^>]*>Guardar \/ reprogramar puesto/);
 assert.match(html,/id="saveQuote"[^>]*>Guardar borrador/);
 assert.match(logic,/\$\('saveAppointment'\)\.addEventListener\('click',saveWorkflowAppointment\)/);
 const budgetBody=logic.match(/function workflowPayload\(\)\{([\s\S]+?)\n\}/)?.[1];
 assert.ok(budgetBody);
 assert.doesNotMatch(budgetBody,/appointment_at|appointment_end|workstation_id/);
 assert.match(logic,/saveAppointmentOnly\(db,\{requestId:snapshot\.id/);
 assert.match(logic,/quoteFields\)f\[name\]\.disabled=!q/);
 assert.match(read('sw.js'),/tato-shell-v33/);
});


test('Control Center appointment button preserves draft fields and never sends the quote',async()=>{
 const body=logic.match(/async function saveWorkflowAppointment\(\)\{[\s\S]+?\n\}/)?.[0];
 assert.ok(body);
 const handlerLine=logic.match(/\$\('saveAppointment'\)\.addEventListener\('click',saveWorkflowAppointment\);/)?.[0];
 assert.ok(handlerLine);
 const calls=[],notices=[],listeners={};
 const form={elements:{
  appointment_at:{value:'2027-01-04T08:30'},appointment_end:{value:'2027-01-04T09:30'},
  workstation_id:{value:'3'},labor_clp:{value:'999999'}
 }};
 const elements={workflowRequest:{value:'r1'},workflowForm:form,
  saveAppointment:{addEventListener(type,fn){listeners[type]=fn}}};
 const ctx={
  $:id=>elements[id],workflowBusy:false,staffRole:'reception',
  workflowSnapshot:{id:'r1',status:'confirmed',flow:{quote_status:'offered',updated_at:'t1',labor_clp:5000}},
  canEditAppointment:()=>true,db:{},
  bookingPayload:(a,b,id)=>({appointment_at:a,appointment_end:b,workstation_id:Number(id)}),
  saveAppointmentOnly:async(_db,args)=>{calls.push(args);return {quote_status:'offered',updated_at:'t2'};},
  renderWorkflowControls:()=>{},notice:message=>notices.push(message)
 };
 vm.runInNewContext(body+'\n'+handlerLine,ctx);
 await listeners.click();
 assert.equal(calls.length,1);
 assert.equal(calls[0].expectedUpdatedAt,'t1');
 assert.equal(calls[0].requestId,'r1');
 assert.equal(calls[0].payload.workstation_id,3);
 assert.deepEqual(Object.keys(calls[0].payload).sort(),['appointment_at','appointment_end','workstation_id']);
 assert.equal(form.elements.labor_clp.value,'999999');
 assert.equal(ctx.workflowSnapshot.flow.labor_clp,5000);
 assert.equal(ctx.workflowSnapshot.flow.quote_status,'offered');
 assert.equal(ctx.workflowBusy,false);
 assert.match(notices.at(-1),/no se modificaron/);
});

test('Physical reception controls switch identity and hide inappropriate fields',()=>{
 for(const id of ['receptionPlate','receptionOdometer','receptionSerial','receptionHours','docOdometerLabel'])assert.ok(html.includes('id="'+id+'"'));
 const body=logic.match(/function setFormalizationAssetFields\(type\)\{[\s\S]+?\n\}/)?.[0];
 assert.ok(body);
 const fields=Object.fromEntries(['plate','odometer_km','serial_number','equipment_hours'].map(k=>[k,{value:'old',disabled:false,required:false}]));
 const elements=Object.fromEntries(['receptionPlate','receptionOdometer','receptionSerial','receptionHours','docOdometerLabel','docOdometer'].map(k=>[k,{hidden:false,value:'10'}]));
 elements.formalizationForm={elements:fields};
 const ctx={$:id=>elements[id],isNonroadAsset:type=>type==='boat'};
 vm.runInNewContext(body+"\nsetFormalizationAssetFields('boat');",ctx);
 assert.equal(elements.receptionPlate.hidden,true);assert.equal(fields.plate.disabled,true);assert.equal(fields.plate.value,'');
 assert.equal(elements.receptionOdometer.hidden,true);assert.equal(fields.odometer_km.required,false);
 assert.equal(elements.receptionSerial.hidden,false);assert.equal(fields.serial_number.required,true);
 assert.equal(elements.receptionHours.hidden,false);assert.equal(fields.equipment_hours.required,false);
 assert.equal(elements.docOdometer.disabled,true);
 vm.runInNewContext("setFormalizationAssetFields('auto');",ctx);
 assert.equal(elements.receptionSerial.hidden,true);assert.equal(fields.serial_number.value,'');
 assert.equal(elements.receptionPlate.hidden,false);assert.equal(fields.plate.required,true);
});
test('Physical reception handler dispatches selected validated RPC and acta uses verified inspection',()=>{
 const body=logic.match(/\$\('formalizationForm'\)\.addEventListener\('submit',[\s\S]+?\n\}\);/)?.[0];assert.ok(body);
 assert.match(body,/physicalReceptionPayload\(formalizationContext\.assetType,id/);
 assert.match(body,/db\.rpc\(rpc,params\)/);
 assert.match(body,/formalizationContext\?\.id!==id/);
 const acta=logic.match(/async function prepararActaDigital\(type\)\{[\s\S]+?\n\}/)?.[0];assert.ok(acta);
 assert.match(acta,/equipment_serial_number,equipment_hours/);
 assert.match(acta,/plate:null,odometer_km:null,vin:inspection\.equipment_serial_number/);
 assert.match(acta,/solicitud:docRequest/);
});
test('Cloudflare branch preview does not authenticate, submit or load real quote data',()=>{
 assert.match(logic,/const configured = !cloudPreview/);
 assert.match(read('solicitud.js'),/event.preventDefault\(\);\s*if\(cloudPreview\)\{msg\(/);
 assert.match(read('presupuesto.js'),/async function send\(action,extra=\{\}\)\{\s*if\(cloudPreview\)throw/);
 assert.match(read('presupuesto.js'),/async function load\(\)\{\s*if\(cloudPreview\)/);
 assert.ok([logic,read('solicitud.js'),read('presupuesto.js')].every(x=>x.includes("!pilotConnectionAllowed(globalThis.location,")));
});
