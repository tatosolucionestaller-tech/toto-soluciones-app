// Prueba local de lógica Edge candidata; sin red, Supabase o Resend reales.
import assert from 'node:assert/strict';
import {stripTypeScriptTypes} from 'node:module';
import {SourceTextModule,SyntheticModule,createContext} from 'node:vm';
import {readFileSync} from 'node:fs';
const src=stripTypeScriptTypes(readFileSync(new URL('../supabase/functions/tato-email-document/index.ts',import.meta.url),'utf8'));
const origin='https://tato-soluciones.pages.dev';
const requestId='00000000-0000-4000-8000-000000000002', staffId='00000000-0000-4000-8000-000000000003', key='00000000-0000-4000-8000-000000000004';
async function run({jwt='fake_user',role='reception',reservation='reserved',providerOk=true,finalized=true,providerStatus,providerThrows=false,missingReceipt=false,configured=true}={}){
  let handler, calls=[], context;
  const db={
    auth:{getUser:async token=>({data:{user:token==='fake_user'?{id:staffId}:null},error:token==='fake_user'?null:'invalid'})},
    from:table=>({
      select:()=>({eq:()=>({maybeSingle:async()=>({data:table==='staff_profiles'?{active:true,role}:table==='service_requests'?{customer_email:'test@example.invalid',customer_name:'Prueba',plate:'TEST'}:{quote_status:'approved'}})})})
    }),
    rpc:async (name,params)=>{
      calls.push({name,params});
      if(name==='tato_email_begin')return {data:{status:reservation,email:'test@example.invalid'},error:null};
      if(name==='tato_email_finish')return {data:finalized,error:null};
      throw new Error('Unexpected RPC');
    }
  };
  context=createContext({Deno:{env:{get:k=>({SUPABASE_URL:'https://example.invalid',SUPABASE_SERVICE_ROLE_KEY:'fake_service',RESEND_API_KEY:configured?'mock_resend':'',TATO_DOCUMENT_FROM:'mock@example.invalid'}[k])},serve:f=>handler=f},Request,Response,AbortSignal,Object,fetch:async(url,opts)=>{
    calls.push({name:'provider',opts});
    const body=JSON.parse(opts.body);assert.deepEqual(body.to,['test@example.invalid']);assert.equal(opts.headers['Idempotency-Key'],key);
    if(providerThrows)throw Error('mock timeout');
    return new Response(JSON.stringify(missingReceipt?{}:providerOk?{id:'mock-provider-id'}:{name:'mock-failure'}),{status:providerStatus??(providerOk?200:400)});
  }});
  const mod=new SourceTextModule(src,{context});
  await mod.link(async specifier=>{
    assert.equal(specifier,'npm:@supabase/supabase-js@2.57.0');
    return new SyntheticModule(['createClient'],function(){this.setExport('createClient',()=>db);},{context});
  });
  await mod.evaluate();
  const headers={'Content-Type':'application/json',Origin:origin};if(jwt)headers.Authorization='Bearer '+jwt;
  const resp=await handler(new Request('https://example.invalid',{method:'POST',headers,body:JSON.stringify({request_id:requestId,doc_type:'prediagnostico',idempotency_key:key,attachment:'JVBERi0QUJD'})}));
  return {status:resp.status,body:await resp.json(),calls};
}
for(const [name,input,http,expected] of [
 ['sin JWT',{jwt:null},401,[]],
 ['rol cliente',{role:'customer'},403,[]],
 ['duplicado enviado',{reservation:'submitted'},200,['tato_email_begin']],
 ['en curso',{reservation:'pending'},409,['tato_email_begin']],
 ['límite diario',{reservation:'daily_limit'},429,['tato_email_begin']],
 ['espera mínima',{reservation:'cooldown'},429,['tato_email_begin']],
 ['envío simulado',{},200,['tato_email_begin','provider','tato_email_finish']],
 ['error proveedor simulado',{providerOk:false},502,['tato_email_begin','provider','tato_email_finish']],
 ['proveedor aceptó, bitácora falla',{finalized:false},503,['tato_email_begin','provider','tato_email_finish']],
 ['rechazo proveedor confirmado pero bitácora falla',{providerOk:false,finalized:false},503,['tato_email_begin','provider','tato_email_finish']],
 ['conflicto proveedor incierto',{providerOk:false,providerStatus:409},503,['tato_email_begin','provider']],
 ['error proveedor 5xx incierto',{providerOk:false,providerStatus:500},503,['tato_email_begin','provider']],
 ['proveedor sin comprobante',{missingReceipt:true},503,['tato_email_begin','provider']],
 ['timeout de proveedor',{providerThrows:true},503,['tato_email_begin','provider']],
 ['sin remitente configurado',{configured:false},503,[]],
 ['rechazo anterior confirmado',{reservation:'failed'},409,['tato_email_begin']]
]){
 const r=await run(input);assert.equal(r.status,http,name);assert.deepEqual(r.calls.map(c=>c.name),expected,name);
 if(name==='envío simulado')assert.equal(r.calls[2].params.p_state,'submitted');
 if(name==='error proveedor simulado'){assert.equal(r.calls[2].params.p_state,'failed');assert.equal(r.body.retry_new_attempt,true);}
 if(name==='rechazo anterior confirmado')assert.equal(r.body.retry_new_attempt,true);
 if(['en curso','proveedor aceptó, bitácora falla','rechazo proveedor confirmado pero bitácora falla','conflicto proveedor incierto','error proveedor 5xx incierto','proveedor sin comprobante','timeout de proveedor'].includes(name)){assert.equal(r.body.delivery_unknown,true,name);assert.notEqual(r.body.retry_new_attempt,true,name);}
 if(name==='sin remitente configurado')assert.equal(r.body.needs_setup,true);
 console.log('PASS',name);
}

