// PostgreSQL WASM unit fixture: synthetic schema, no network, service credentials or real rows.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
await db.exec(`
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users(id uuid primary key,email text);
create schema private;
create table public.staff_profiles(user_id uuid references auth.users(id), full_name text, role text, active boolean);
create table public.service_requests(id uuid primary key,customer_name text,customer_phone text,customer_email text,complaint text,intake_source text,contact_method text,public_request_key uuid);
create table public.intake_workflow(request_id uuid references public.service_requests(id), quote_status text);
create table private.tato_document_emails(id uuid primary key default gen_random_uuid(),request_id uuid not null references public.service_requests(id),doc_type text not null,staff_user_id uuid not null,to_email text not null,idempotency_key uuid not null unique,state text not null,provider_id text,error_code text,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
alter table public.staff_profiles enable row level security;
alter table public.service_requests enable row level security;
alter table public.intake_workflow enable row level security;
alter table private.tato_document_emails enable row level security;
grant usage on schema private to service_role;
grant select on public.staff_profiles,public.intake_workflow to service_role;
grant select,insert on public.service_requests to service_role;
`);
await db.exec(readFileSync(new URL('../../supabase/staging/tato-email-rpc.sql',import.meta.url),'utf8'));
await db.exec(readFileSync(new URL('../../supabase/staging/tato-email-acl-test.sql',import.meta.url),'utf8'));
const staff='00000000-0000-4000-8000-000000000003',customer='00000000-0000-4000-8000-000000000004',tech='00000000-0000-4000-8000-000000000005';
const id=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
await db.query('insert into auth.users(id,email) values ($1,$2),($3,$4),($5,$6)',[staff,'staff@example.invalid',customer,'client@example.invalid',tech,'tech@example.invalid']);
await db.query("insert into public.staff_profiles(user_id,full_name,role,active) values ($1,'Recepción simulada','reception',true),($2,'Técnico simulado','technician',true)",[staff,tech]);
await db.exec('set role service_role');
for(let i=100;i<105;i++)await db.query("insert into public.service_requests(id,customer_name,customer_phone,customer_email,complaint,intake_source,contact_method,public_request_key) values($1,'Prueba local','000000000',$2,'Solicitud artificial de prueba','web_express','phone',$3)",[id(i),i===104?null:'client'+i+'@example.invalid',id(i+1000)]);
await db.exec('reset role');
const role=async(r,fn)=>{await db.exec('set role '+r);try{return await fn();}finally{await db.exec('reset role');}};
const begin=(req,who,key,doc='prediagnostico')=>role('service_role',async()=>((await db.query('select public.tato_email_begin($1::uuid,$2,$3::uuid,$4::uuid) as val',[id(req),doc,who,id(key)])).rows[0].val));
const finish=(req,key,state,provider=null,error=null)=>role('service_role',async()=>((await db.query('select public.tato_email_finish($1::uuid,$2::uuid,$3,$4,$5) as val',[id(req),id(key),state,provider,error])).rows[0].val));
const cases=[];const check=async(name,fn)=>{await fn();cases.push(name);console.log('PASS',name);};
const eqStatus=async(fn,status)=>assert.equal((await fn()).status,status);
for(const r of ['anon','authenticated']){
 await check(r+' denied RPC begin',async()=>await assert.rejects(role(r,()=>db.query("select public.tato_email_begin($1::uuid,'prediagnostico',$2::uuid,$3::uuid)",[id(100),staff,id(300)])),e=>e.code==='42501'));
 await check(r+' denied direct private SELECT',async()=>await assert.rejects(role(r,()=>db.query('select id from private.tato_document_emails limit 0')),e=>e.code==='42501'));
}
await check('service_role invalid payload',async()=>await eqStatus(()=>begin(100,staff,300,'invalid'),'invalid'));
await check('service_role rejects technician',async()=>await eqStatus(()=>begin(100,tech,300),'forbidden'));
await check('rejects unknown or missing email',async()=>await eqStatus(()=>begin(104,staff,300),'invalid_email'));
await check('rejects quote/entrega without approved state',async()=>{await eqStatus(()=>begin(100,staff,300,'presupuesto'),'quote_required');await eqStatus(()=>begin(100,staff,300,'entrega'),'quote_required');});
await check('reserve authorized email from database',async()=>{const r=await begin(100,staff,301);assert.deepEqual(r,{status:'reserved',email:'client100@example.invalid'});});
await check('same request/key pending idempotence',async()=>await eqStatus(()=>begin(100,staff,301),'pending'));
await check('same key on another request rejected',async()=>await eqStatus(()=>begin(101,staff,301),'conflict'));
await check('same key on another document rejected',async()=>await eqStatus(()=>begin(100,staff,301,'recepcion'),'conflict'));
await check('new key cannot bypass unresolved pending',async()=>await eqStatus(()=>begin(100,staff,302),'pending'));
await check('different doc type still cooldown',async()=>await eqStatus(()=>begin(100,staff,302,'recepcion'),'cooldown'));
await check('finish submitted must have provider id',async()=>assert.equal(await finish(100,301,'submitted'),false));
await check('finish only correct request',async()=>assert.equal(await finish(101,301,'submitted','mock-id'),false));
await check('finish success',async()=>assert.equal(await finish(100,301,'submitted','mock-id'),true));
await check('completed delivery cooldown',async()=>await eqStatus(()=>begin(100,staff,302),'cooldown'));
await check('same key submitted idempotence',async()=>await eqStatus(()=>begin(100,staff,301),'submitted'));
await check('submitted cannot be failed afterward',async()=>assert.equal(await finish(100,301,'failed',null,'mock-error'),false));
await check('record failed provider',async()=>{await eqStatus(()=>begin(101,staff,303),'reserved');assert.equal(await finish(101,303,'failed',null,'mock-error'),true);await eqStatus(()=>begin(101,staff,303),'failed');});
await check('six sends per 24h limit',async()=>{
 for(let i=0;i<5;i++)await db.query("insert into private.tato_document_emails(request_id,doc_type,staff_user_id,to_email,idempotency_key,state,created_at) values($1,'prediagnostico',$2,'mock@example.invalid',$3,'failed',now()-interval '3 hours')",[id(102),staff,id(400+i)]);
 await eqStatus(()=>begin(102,staff,405),'reserved');
 assert.equal(await finish(102,405,'failed',null,'mock-rejection'),true);
 await db.query("update private.tato_document_emails set created_at=now()-interval '3 minutes' where request_id=$1",[id(102)]);
 await eqStatus(()=>begin(102,staff,406),'daily_limit');
});
await check('24h window ignored for earlier rows',async()=>{
 await db.query("update private.tato_document_emails set created_at=now()-interval '25 hours' where request_id=$1",[id(102)]);
 await eqStatus(()=>begin(102,staff,407),'reserved');
});
await check('uncertain delivery remains blocked after 24h and a new browser key',async()=>{
 await eqStatus(()=>begin(103,staff,500),'reserved');
 await db.query("update private.tato_document_emails set created_at=now()-interval '25 hours' where request_id=$1",[id(103)]);
 await eqStatus(()=>begin(103,staff,501),'pending');
});
console.log('RPC CASES',cases.length);
await db.close();