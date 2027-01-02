import test from 'node:test';
import assert from 'node:assert/strict';
import {pilotConnectionAllowed,pilotAuthCallback} from '../pilot-policy.mjs';
const local={origin:'http://127.0.0.1:4173'};
const api='http://127.0.0.1:54321';
const key=role=>'e30.'+Buffer.from(JSON.stringify({role})).toString('base64url')+'.sig';
test('pilot accepts only local frontend, local API and anon JWT',()=>{
 assert.equal(pilotConnectionAllowed(local,api,key('anon')),true);
 for(const role of ['service_role','authenticated','postgres'])assert.equal(pilotConnectionAllowed(local,api,key(role)),false);
 for(const bad of ['',key('anon')+'x.y','sb_publishable_x'])assert.equal(pilotConnectionAllowed(local,api,bad),false);
 for(const origin of ['https://tato-soluciones.pages.dev','https://test.tato-soluciones.pages.dev','https://tatosoluciones.cl','http://localhost:4173','http://127.0.0.1:8000'])assert.equal(pilotConnectionAllowed({origin},api,key('anon')),false);
 for(const url of ['https://example.supabase.co','http://127.0.0.1:54321/','http://127.0.0.1.evil.invalid:54321','http://127.0.0.1:54321@evil.invalid'])assert.equal(pilotConnectionAllowed(local,url,key('anon')),false);
});
test('confirmation and reset callbacks stay on local canonical path and preserve exact claim',()=>{
 const claim='A-_'+'Q'.repeat(40);
 assert.equal(pilotAuthCallback(local),'http://127.0.0.1:4173/app-real.html');
 assert.equal(new URL(pilotAuthCallback(local,claim)).searchParams.get('claim'),claim);
 assert.throws(()=>pilotAuthCallback(local,'https://evil.invalid'));
 assert.throws(()=>pilotAuthCallback({origin:'https://test.tato-soluciones.pages.dev'},claim));
});
