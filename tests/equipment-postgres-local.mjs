// Optional isolated PostgreSQL 17 regression test; does not connect to any server.
// Install @electric-sql/pglite@0.3.16 in a temporary directory.
// Supply path to the private schema-only migration folder and drift SQL.
import {pathToFileURL} from 'node:url';
import {resolve,join} from 'node:path';
const pglitePath=process.env.TATO_PGLITE_PATH;
const baseline=process.env.TATO_BASELINE_DIRECTORY;
const drift=process.env.TATO_SQL_DRIFT_FILE;
if(!pglitePath||!baseline||!drift)throw Error('Required: TATO_PGLITE_PATH, TATO_BASELINE_DIRECTORY, TATO_SQL_DRIFT_FILE');
const {PGlite}=await import(pathToFileURL(join(resolve(pglitePath),'dist/index.js')).href);
const {pgcrypto}=await import(pathToFileURL(join(resolve(pglitePath),'dist/contrib/pgcrypto.js')).href);
import {readFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const backup=resolve(baseline);
const sql=(f)=>readFileSync(backup+'/'+f,'utf8');
const db=new PGlite({extensions:{pgcrypto}});
const init=`
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb) $$;
grant usage on schema auth to anon,authenticated,service_role;
create schema storage;
create table storage.buckets(id text primary key,name text not null,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),name text,owner_id text);
alter table storage.objects enable row level security;
grant usage on schema storage to anon,authenticated,service_role;
grant select,insert,update,delete on table storage.objects to authenticated,service_role;
grant usage on schema public to anon,authenticated,service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
`;
await db.exec(init);
const migrations=readdirSync(backup+'/migrations').sort();let applied=[];
for(const f of migrations){
 try {await db.exec(sql('migrations/'+f));applied.push(f);console.log('REPLAY PASS',f);}
 catch(e){console.log('REPLAY FAIL',f,e.message,'SQLSTATE',e.code);break;}
}
console.log('REPLAY SUMMARY',applied.length,'/',migrations.length);
const list=await db.query(`select n.nspname as schema,c.relname as name,c.relrowsecurity as rls from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind='r' order by 1,2`);
console.log('TABLES AFTER REPLAY',JSON.stringify(list.rows));

if(applied.length!==migrations.length)throw Error('Historical replay incomplete');
await db.exec(readFileSync(resolve(drift),'utf8'));
console.log('PASS restored historical and drift');
await db.exec("insert into public.clients(id,full_name,phone) values('00000000-0000-4000-8000-000000000090','Ficha vial anterior','900000000');insert into public.vehicles(id,client_id,plate,odometer_km) values('00000000-0000-4000-8000-000000000091','00000000-0000-4000-8000-000000000090','OLD123',500)");
const originalPolicies=(await db.query("select schemaname,tablename,policyname,roles,cmd,qual,with_check from pg_policies where schemaname in ('public','private') order by 1,2,3")).rows;
await db.exec(readFileSync(new URL('../supabase/migrations/20270101002100_nonroad_equipment_reception.sql',import.meta.url),'utf8'));
console.log('PASS candidate schema migration');
assert.deepEqual((await db.query("select schemaname,tablename,policyname,roles,cmd,qual,with_check from pg_policies where schemaname in ('public','private') order by 1,2,3")).rows,originalPolicies);
console.log('PASS existing RLS unchanged');
assert.deepEqual((await db.query("select plate,odometer_km,asset_type,serial_number from public.vehicles where id='00000000-0000-4000-8000-000000000091'")).rows[0],{plate:'OLD123',odometer_km:500,asset_type:'auto',serial_number:null});
console.log('PASS pre-existing road asset retained');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const admin=id(1),reception=id(2),tech=id(3),clientA=id(4),clientB=id(5);
for(const user of [admin,reception,tech,clientA,clientB])await db.query('insert into auth.users(id,email) values($1,$2)',[user,user+'@example.invalid']);
for(const [uid,r] of [[admin,'admin'],[reception,'reception'],[tech,'technician']])await db.query('insert into public.staff_profiles(user_id,full_name,role,active) values($1,$2,$3,true)',[uid,'Usuario ficticio',r]);
const as=async(role,uid,fn)=>{await db.exec('set role '+role);try{await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid||'']);await db.query("select set_config('request.jwt.claims',$1,false)",[uid?JSON.stringify({email:uid+'@example.invalid'}):'{}']);return await fn();}finally{await db.exec('reset role');}};
async function guest(n, kind, vin=null, plate=null, hours=null, customer='Persona ficticia',phone='999999999'){
 await as('service_role',null,()=>db.query("insert into public.service_requests(id,customer_name,customer_phone,customer_email,complaint,intake_source,contact_method,public_request_key,asset_type,vin,plate,equipment_hours) values($1,$2,$3,'ficticio@example.invalid','Solicitud local ficticia, no real','web_express','phone',$4,$5,$6,$7,$8)",[id(n),customer,phone,id(1000+n),kind,vin,plate,hours]));
 await as('authenticated',reception,async()=>{
  await db.query("insert into public.intake_workflow(request_id,labor_clp,parts_clp,tax_clp,internal_cost_clp,public_scope) values($1,10000,20000,5700,5000,'Trabajo simulado suficientemente largo')",[id(n)]);
  await db.query("update public.intake_workflow set quote_status='offered' where request_id=$1",[id(n)]);
 });
}
const approve=n=>as('service_role',null,()=>db.query("update public.intake_workflow set quote_status='approved' where request_id=$1",[id(n)]));
const recv=(n,series,hours,uid=reception,confirm=true)=>as('authenticated',uid,async()=> (await db.query("select * from public.finalize_approved_equipment($1,$2,$3,'Inspección física de equipo ficticio','','',null::smallint,$4)",[id(n),series,hours,confirm])).rows[0]);
const road=(n,plate='ABC123',km=0)=>as('authenticated',reception,async()=>(await db.query("select * from public.finalize_approved_intake($1,$2,$3,'Inspección física ficticia completa','','',null::smallint,true)",[id(n),plate,km])).rows[0]);
let count=0;const test=async(name,fn)=>{await fn();count++;console.log('PASS',name)};
await guest(100,'generator','GEN-123',null,19.5);
await test('approval required before reception',()=>assert.rejects(recv(100,'GEN-123',20),/aprobado/));
await approve(100);
await test('customer role rejected',()=>assert.rejects(recv(100,'GEN-123',20,clientA),/autorizado/));
await test('technician role rejected',()=>assert.rejects(recv(100,'GEN-123',20,tech),/autorizado/));
await test('anonymous execute denied',()=>assert.rejects(as('anon',null,()=>db.query("select * from public.finalize_approved_equipment($1,'GEN-123',20,'Inspección física de equipo ficticio','','',null::smallint,true)",[id(100)])),e=>e.code==='42501'));
await test('explicit physical confirmation required',()=>assert.rejects(recv(100,'GEN-123',20,reception,false),/Confirma/));
await test('reject wrong serial',()=>assert.rejects(recv(100,'GEN-999',20),/no coincide/));
await test('reject placeholder serial',()=>assert.rejects(recv(100,'SIN SERIE',20),/serie físico/));
await test('reject hours invalid',()=>assert.rejects(recv(100,'GEN-123',-1),/Horas/));
await test('old road RPC cannot invent industrial plate',()=>assert.rejects(road(100,'ABC123',125),/no vial/));
let first;
await test('generator creates asset inspection order and quote with physical hours',async()=>{
 first=await recv(100,'GEN-123',20.25);assert.ok(first.order_id);assert.equal(first.already_exists,false);
 const a=(await db.query('select * from public.vehicles where id=$1',[first.vehicle_id])).rows[0];assert.deepEqual([a.asset_type,a.plate,a.odometer_km,a.serial_number,Number(a.equipment_hours)],['generator',null,null,'GEN-123',20.25]);
 const i=(await db.query('select * from public.inspections where id=$1',[first.inspection_id])).rows[0];assert.deepEqual([i.equipment_serial_number,Number(i.equipment_hours),i.odometer_km],['GEN-123',20.25,null]);
 const r=(await db.query('select status,vin,equipment_hours from public.service_requests where id=$1',[id(100)])).rows[0];assert.deepEqual([r.status,r.vin,Number(r.equipment_hours)],['in_workshop','GEN-123',19.5]);
 const o=(await db.query('select odometer_in,status,quote_id from public.repair_orders where id=$1',[first.order_id])).rows[0];assert.equal(o.odometer_in,null);assert.equal(o.status,'approved');
 const q=(await db.query('select total,status from public.quotes where id=$1',[o.quote_id])).rows[0];assert.equal(Number(q.total),35700);assert.equal(q.status,'converted');
});
await test('idempotency returns same order',async()=>{const o=await recv(100,'GEN-123',20.25);assert.equal(o.order_id,first.order_id);assert.equal(o.already_exists,true);});
await test('offered quote immutable',()=>assert.rejects(as('authenticated',reception,()=>db.query("update public.intake_workflow set labor_clp=1 where request_id=$1",[id(100)])),/immutable/));
await guest(101,'generator','GEN-123');await approve(101);
await test('repeat same asset retains prior hours if unknown; new inspection null',async()=>{const o=await recv(101,'gen-123',null);assert.equal(o.vehicle_id,first.vehicle_id);assert.notEqual(o.order_id,first.order_id);const a=(await db.query("select equipment_hours from public.vehicles where id=$1",[o.vehicle_id])).rows[0];assert.equal(Number(a.equipment_hours),20.25);const i=(await db.query("select equipment_hours from public.inspections where id=$1",[o.inspection_id])).rows[0];assert.equal(i.equipment_hours,null);});
await guest(102,'boat',null);await approve(102);
await test('boat can provide serial at physical reception without plate; true zero preserved',async()=>{const o=await recv(102,'BOAT-007',0);let a=(await db.query("select asset_type,plate,serial_number,equipment_hours from public.vehicles where id=$1",[o.vehicle_id])).rows[0];assert.deepEqual([a.asset_type,a.plate,a.serial_number,Number(a.equipment_hours)],['boat',null,'BOAT-007',0])});
await guest(103,'generator','GEN-123',null,null,'Otra persona ficticia','988888888');await approve(103);
await test('same serial different customer does not link to first asset',async()=>{const o=await recv(103,'GEN-123',2);assert.notEqual(o.client_id,first.client_id);assert.notEqual(o.vehicle_id,first.vehicle_id)});
await guest(104,'auto',null,'ABCD12');await approve(104);
await test('legacy road reception still works and keeps plate and zero km',async()=>{const o=await road(104,'ABCD12',0);let a=(await db.query("select plate,odometer_km,asset_type,serial_number from public.vehicles where id=$1",[o.vehicle_id])).rows[0];assert.deepEqual(a,{plate:'ABCD12',odometer_km:0,asset_type:'auto',serial_number:null})});
await test('customers cannot select staff vehicle rows',async()=>{let rows=await as('authenticated',clientA,()=>db.query('select id from public.vehicles'));assert.equal(rows.rows.length,0)});
await test('customer cannot select staff inspection rows',async()=>{let rows=await as('authenticated',clientB,()=>db.query('select id from public.inspections'));assert.equal(rows.rows.length,0)});

await test('authenticated customer submits, approves own quote, other customer cannot decide',async()=>{
 const n=105;
 await as('authenticated',clientA,()=>db.query("insert into public.service_requests(id,customer_name,customer_phone,customer_email,complaint,asset_type,vin) values($1,'Cliente de prueba autentificado','987654321',$2,'Embarcación ficticia de prueba','sailboat','SAIL001')",[id(n),clientA+'@example.invalid']));
 await as('authenticated',reception,async()=>{
  await db.query("insert into public.intake_workflow(request_id,labor_clp,parts_clp,tax_clp,internal_cost_clp,public_scope) values($1,10000,20000,5700,5000,'Trabajo simulado suficientemente largo')",[id(n)]);
  await db.query("update public.intake_workflow set quote_status='offered' where request_id=$1",[id(n)]);
 });
 await assert.rejects(as('authenticated',clientB,()=>db.query("select public.decide_intake_quote($1,true)",[id(n)])));
 await as('authenticated',clientA,()=>db.query("select public.decide_intake_quote($1,true)",[id(n)]));
 const o=await recv(n,'SAIL001',10);
 assert.ok(o.order_id);
});
const stage=(n,name,confirm=false)=>as('authenticated',reception,()=>db.query("select * from public.staff_set_repair_stage($1,$2,'Actualización ficticia','',null::date,null::timestamptz,'dato interno no compartido',null::date,$3)",[id(n),name,confirm]));
await test('equipment repair progression and handover require valid statuses',async()=>{
 await assert.rejects(stage(105,'delivered',true),/Comienza/);
 for(const x of ['parts_pending','repairing','quality_check','ready_for_pickup'])await stage(105,x);
 await assert.rejects(stage(105,'delivered',false),/Confirma/);
 await stage(105,'delivered',true);
 assert.equal((await db.query('select status from public.service_requests where id=$1',[id(105)])).rows[0].status,'completed');
});
await test('customer sees own delivered repair progress, another customer cannot see it or internal notes',async()=>{
 const own=await as('authenticated',clientA,()=>db.query('select * from public.my_repair_progress_v2()'));
 const other=await as('authenticated',clientB,()=>db.query('select * from public.my_repair_progress_v2()'));
 assert.ok(own.rows.some(x=>x.request_id===id(105)&&x.stage==='delivered'));
 assert.ok(!JSON.stringify(own.rows).includes('dato interno no compartido'));assert.ok(!other.rows.some(x=>x.request_id===id(105)));
});
await test('cash RPC accepts only confirmed payment by authorized staff on equipment order',async()=>{
 const order=(await db.query('select repair_order_id from public.intake_workflow where request_id=$1',[id(105)])).rows[0].repair_order_id;
 const pay=(uid,amount,confirmed,key)=>as('authenticated',uid,()=>db.query("select * from public.staff_record_order_payment($1,$2,$3,'cash','simulacion','NO ES PAGO REAL',$4)",[order,id(key),amount,confirmed]));
 await assert.rejects(pay(reception,35700,true,2100),/Solo caja/);
 await assert.rejects(pay(admin,35700,false,2101),/confirmar/);
 const v=(await pay(admin,35700,true,2102)).rows[0];assert.equal(Number(v.balance_clp),0);
 const again=(await pay(admin,35700,true,2102)).rows[0];assert.equal(again.payment_id,v.payment_id);
 await assert.rejects(pay(admin,1,true,2103),/saldo/);
});
console.log('ALL EQUIPMENT CASES',count);

await db.close();
