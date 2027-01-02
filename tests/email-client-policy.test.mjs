import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const begin=source.indexOf('function montarAccionesDocumento(');
const end=source.indexOf('async function prepararFichaPdf(',begin);
assert.ok(begin>=0&&end>begin,'document action entrypoint');
const produceNode=(tag,label)=>({tag,textContent:label,type:'',children:[],listeners:{},append(...x){this.children.push(...x)},addEventListener(k,f){this.listeners[k]=f}});
async function scenario(firstError){
 const keys=[],messages=[]; let counter=0;
 const holder=produceNode('div',''),context={
  node:produceNode, isStaff:true, confirm:()=>true, crypto:{randomUUID:()=>`mock-key-${++counter}`},
  notice:msg=>messages.push(msg),descargarDocumento(){},compartirDocumento(){},
  async emailPdfFromStaff({idempotencyKey}){keys.push(idempotencyKey); if(keys.length===1)throw Object.assign(Error('fallo simulado'),firstError); return {already_sent:true};}
 };
 const fn=runInNewContext(source.slice(begin,end)+'\nmontarAccionesDocumento',context);
 fn(holder,{filename:'TATO_PRESUPUESTO_TEST.pdf',title:'Documento ficticio'},{email:'cliente@example.invalid',requestId:'test'});
 const mail=holder.children[0].children.find(x=>x.textContent==='Enviar por correo');
 await mail.listeners.click();
 await mail.listeners.click();
 return {keys,messages};
}
for(const flags of [{delivery_unknown:true},{}]){
 const r=await scenario(flags);
 assert.deepEqual(r.keys,['mock-key-1','mock-key-1'],'uncertain/no explicit rejection preserves attempt');
}
const r=await scenario({retry_new_attempt:true});
assert.deepEqual(r.keys,['mock-key-1','mock-key-2'],'explicit confirmed rejection allows new attempt');
console.log('PASS client button preserves key for ambiguity and changes only after confirmed rejection');
