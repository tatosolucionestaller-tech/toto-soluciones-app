import test from 'node:test';
import assert from 'node:assert/strict';
import {validSlot,quoteTotal,plateValid,quoteText} from './workflow-utils.mjs';
test('CLP amounts validated',()=>{assert.equal(quoteTotal(10000,20000,5700),35700);assert.throws(()=>quoteTotal(-1,0,0));assert.throws(()=>quoteTotal(1.5,0,0));});
test('Chilean plate normalization',()=>{assert.equal(plateValid('abcd12'),true);assert.equal(plateValid('xx'),false);});
test('valid Chile workshop hours',()=>{assert.equal(validSlot('2026-10-12T12:00:00Z','2026-10-12T13:00:00Z'),true);assert.equal(validSlot('2026-10-11T12:00:00Z','2026-10-11T13:00:00Z'),false);assert.equal(validSlot('2026-10-12T22:00:00Z','2026-10-12T23:00:00Z'),false);});
test('quote output excludes private costs',()=>{const t=quoteText({labor_clp:100,parts_clp:200,tax_clp:57,public_scope:'Revisión',quote_status:'offered',internal_cost_clp:999},{plate:'ABCD12',customer_name:'Cliente'});assert.match(t,/357/);assert.doesNotMatch(t,/999/);});

import {chileLocalToIso} from './workflow-utils.mjs';
test('Chilean time is device-independent and handles DST',()=>{
 assert.equal(chileLocalToIso('2026-10-09T08:30'),'2026-10-09T11:30:00.000Z');
 assert.equal(chileLocalToIso('2026-06-09T08:30'),'2026-06-09T12:30:00.000Z');
 assert.throws(()=>chileLocalToIso('2026-02-30T09:00'));
});


import {bookingPayload,canEditAppointment,saveAppointmentOnly} from './workflow-utils.mjs';
test('Appointment requires future weekday hours and a valid workstation ID',()=>{
 const now=Date.parse('2026-12-31T12:00:00Z');
 const result=bookingPayload('2027-01-04T08:30','2027-01-04T09:30','3',now);
 assert.deepEqual(result,{appointment_at:'2027-01-04T11:30:00.000Z',appointment_end:'2027-01-04T12:30:00.000Z',workstation_id:3});
 for(const args of [
  ['2027-01-04T08:30','2027-01-04T09:30',''],
  ['2027-01-04T08:30','2027-01-04T09:30','1.5'],
  ['2027-01-02T11:00','2027-01-02T12:00','1'],
  ['2027-01-04T16:30','2027-01-04T17:30','1'],
  ['2026-12-30T09:00','2026-12-30T10:00','1'],
  ['2027-01-04T10:00','2027-01-04T09:00','1']
 ])assert.throws(()=>bookingPayload(...args,now));
});
test('Appointment eligibility under roles, request states and immutable quotes',()=>{
 for(const quote_status of ['draft','offered','approved'])
  assert.equal(canEditAppointment('reception','confirmed',{quote_status}),true);
 assert.equal(canEditAppointment('reception','confirmed',{quote_status:'rejected'}),false);
 assert.equal(canEditAppointment('technician','confirmed',{quote_status:'offered'}),false);
 assert.equal(canEditAppointment(null,'received',null),false);
 for(const status of ['completed','cancelled','in_workshop'])
  assert.equal(canEditAppointment('admin',status,{quote_status:'approved'}),false);
 assert.equal(canEditAppointment('admin','confirmed',{appointment_id:'linked'}),false);
 assert.equal(canEditAppointment('admin','confirmed',{repair_order_id:'order'}),false);
});

function mockAgenda({status='confirmed',flow={request_id:'test-request',quote_status:'offered',updated_at:'t1',appointment_id:null,repair_order_id:null,public_scope:'Presupuesto inmutable',labor_clp:10000,parts_clp:5000},writeError=null,writeReturnsNull=false}={}){
 const writes=[];
 const db={from(table){
  let mode='read',values=null,filters=[];
  const q={
   select(){return q},eq(key,val){filters.push(['eq',key,val]);return q},
   is(key,val){filters.push(['is',key,val]);return q},
   update(data){mode='update';values=data;return q},
   insert(data){mode='insert';values=data;return q},
   async maybeSingle(){
    if(mode==='read')return {data:table==='service_requests'?{id:'test-request',status}:flow,error:null};
    writes.push({mode,table,values,filters});
    if(writeError)return {data:null,error:writeError};
    return {data:writeReturnsNull?null:{...flow,...values,updated_at:'t2'},error:null};
   }
  };return q;
 }};
 return {db,writes};
}
const testBooking={appointment_at:'2027-01-04T11:30:00Z',appointment_end:'2027-01-04T12:30:00Z',workstation_id:2};
test('Reprogramming an offered or approved quote sends only slot fields with concurrency conditions',async()=>{
 for(const quote_status of ['offered','approved']){
  const flow={request_id:'test-request',quote_status,updated_at:'t1',appointment_id:null,repair_order_id:null,public_scope:'Inmutable',labor_clp:10000,parts_clp:5000};
  const {db,writes}=mockAgenda({flow});
  const out=await saveAppointmentOnly(db,{requestId:'test-request',role:'reception',expectedUpdatedAt:'t1',payload:{...testBooking,quote_status:'draft',labor_clp:1}});
  assert.equal(out.quote_status,quote_status);assert.equal(out.labor_clp,10000);
  assert.deepEqual(writes,[{mode:'update',table:'intake_workflow',values:testBooking,filters:[
   ['eq','request_id','test-request'],['eq','updated_at','t1'],['is','appointment_id',null],['is','repair_order_id',null]
  ]}]);
 }
});
test('New agenda row never creates an offered, approved or fabricated quote',async()=>{
 const {db,writes}=mockAgenda({flow:null,status:'received'});
 await saveAppointmentOnly(db,{requestId:'test-request',role:'manager',expectedUpdatedAt:null,payload:testBooking});
 assert.deepEqual(writes,[{mode:'insert',table:'intake_workflow',values:{request_id:'test-request',...testBooking},filters:[]}]);
});
test('Closed, stale, forbidden or linked requests produce no booking mutation',async()=>{
 for(const options of [
  {status:'completed'},{status:'cancelled'},{status:'in_workshop'},
  {flow:{quote_status:'offered',updated_at:'t0'}},
  {flow:{quote_status:'rejected',updated_at:'t1'}},
  {flow:{quote_status:'approved',updated_at:'t1',repair_order_id:'order'}},
  {flow:{quote_status:'approved',updated_at:'t1',appointment_id:'linked'}}
 ]){
  const {db,writes}=mockAgenda(options);
  await assert.rejects(saveAppointmentOnly(db,{requestId:'test-request',role:'admin',expectedUpdatedAt:'t1',payload:testBooking}));
  assert.equal(writes.length,0);
 }
 const {db,writes}=mockAgenda();
 await assert.rejects(saveAppointmentOnly(db,{requestId:'test-request',role:'technician',expectedUpdatedAt:'t1',payload:testBooking}));
 assert.equal(writes.length,0);
});
test('Database conflict or missing update confirmation is never reported as successful',async()=>{
 for(const options of [{writeError:Error('Workstation already booked')},{writeReturnsNull:true}]){
  const {db}=mockAgenda(options);
  await assert.rejects(saveAppointmentOnly(db,{requestId:'test-request',role:'admin',expectedUpdatedAt:'t1',payload:testBooking}));
 }
});

import {isNonroadAsset,physicalReceptionPayload} from './workflow-utils.mjs';
test('Physical reception uses separate no-plate equipment RPC and preserves real zero or no reading',()=>{
 const base={confirmed:true,mechanical_notes:'Inspección física ficticia completa',serial_number:' gen-123 ',equipment_hours:'0',plate:'FAKE99',odometer_km:'100'};
 const call=physicalReceptionPayload('generator','r1',base);
 assert.equal(call.rpc,'finalize_approved_equipment');
 assert.equal(call.params.p_serial_number,'GEN-123');
 assert.equal(call.params.p_equipment_hours,0);
 assert.equal(Object.hasOwn(call.params,'p_plate'),false);
 assert.equal(Object.hasOwn(call.params,'p_odometer_km'),false);
 assert.equal(physicalReceptionPayload('boat','r1',{...base,equipment_hours:''}).params.p_equipment_hours,null);
 assert.ok(['jet_ski','boat','sailboat','large_engine','generator'].every(isNonroadAsset));
});
test('Physical reception rejects invented serial, missing, invalid hours, and missing confirmation',()=>{
 const base={confirmed:true,mechanical_notes:'Inspección física ficticia completa',serial_number:'GEN-7',equipment_hours:'22'};
 for(const serial of ['','SIN SERIE','N/A','00000','---','NO APLICA'])assert.throws(()=>physicalReceptionPayload('boat','r1',{...base,serial_number:serial}),/serie/);
 for(const h of ['-1','1000001','Infinity'])assert.throws(()=>physicalReceptionPayload('boat','r1',{...base,equipment_hours:h}),/horas/);
 assert.throws(()=>physicalReceptionPayload('boat','r1',{...base,confirmed:false}),/Confirma/);
});
test('Legacy physical reception preserves true zero km; blank km rejected and no equipment readings',()=>{
 const base={confirmed:true,mechanical_notes:'Inspección física ficticia completa',plate:'ABCD12',odometer_km:'0',serial_number:'GEN-123',equipment_hours:'42'};
 for(const type of ['auto','motorcycle']){
  const call=physicalReceptionPayload(type,'r1',base);
  assert.equal(call.rpc,'finalize_approved_intake');
  assert.equal(call.params.p_odometer_km,0);
  assert.equal(Object.hasOwn(call.params,'p_serial_number'),false);
  assert.throws(()=>physicalReceptionPayload(type,'r1',{...base,odometer_km:''}),/kilometraje/);
 }
});
