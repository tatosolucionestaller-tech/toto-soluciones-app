import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {crearDocumentoTato} from '../documentos-pdf.js';

// Prueba de PDF real, sin red ni base de datos. Requiere jsPDF UMD 4.2.1 y Poppler (pdfinfo/pdftotext).
// curl -fLsS https://cdn.jsdelivr.net/npm/jspdf@4.2.1/dist/jspdf.umd.min.js -o /tmp/jspdf-4.2.1.cjs
// TATO_JSPDF_CJS=/tmp/jspdf-4.2.1.cjs node --test tests/documentos-pdf-real.test.mjs
const bundle=process.env.TATO_JSPDF_CJS;
const opts={skip:!bundle&&'Configura TATO_JSPDF_CJS para ejecutar la prueba PDF real.'};
const req={id:'PRUEBA-FICTICIA',customer_name:'CLIENTE FICTICIO',customer_phone:'No enviar',make:'Marca de prueba',model:'Auto de prueba',plate:'TEST01',odometer_km:12345,complaint:'Prueba local sin datos reales; no enviar ni contabilizar.'};
const work={labor_clp:10000,parts_clp:20000,tax_clp:5700,internal_cost_clp:999999,public_scope:'Cambio de pieza de prueba.',diagnosis:'Solo prueba.'};
function command(program,args,input){
 const run=spawnSync(program,args,{input,encoding:'utf8'});
 assert.equal(run.status,0,run.error?.message||run.stderr);
 return run.stdout;
}
async function render(tipo,solicitud=req,trabajo=work,urlAprobacion=''){
 const jspdf=createRequire(import.meta.url)(bundle);
 assert.equal(jspdf.jsPDF.version,'4.2.1');
 globalThis.window={jspdf};
 globalThis.document={querySelector:()=>null};
 const generated=crearDocumentoTato({tipo,solicitud,trabajo,urlAprobacion,campos:[{label:'Prueba local',value:'No contabilizar'}]});
 assert.equal(generated.blob.type,'application/pdf');
 const bytes=Buffer.from(await generated.blob.arrayBuffer());
 const pages=Number(command('pdfinfo',['-'],bytes).match(/^Pages:\s+(\d+)/m)[1]);
 const text=command('pdftotext',['-','-'],bytes);
 assert(!text.includes('999.999'),'no debe aparecer costo interno');
 assert.match(text,/ID interno: PRUEBA-FICTICIA/);
 assert.equal((text.match(/Página \d+ de \d+/g)||[]).length,pages);
 return {pages,text,bytes};
}
test('presupuesto corto: una página y total correcto, sin costo interno',opts,async()=>{
 const {pages,text}=await render('presupuesto');assert.equal(pages,1);assert.match(text,/\$35\.700/);
});
test('vehículo conserva patente, VIN y kilometraje; ignora horas',opts,async()=>{
 const {pages,text}=await render('presupuesto',{...req,asset_type:'auto',vin:'VIN-FICTICIO',equipment_hours:42});
 assert.equal(pages,1);assert.match(text,/VIN-FICTICIO/);assert.match(text,/12\.345\s*km/);assert.match(text,/TEST01/);assert.doesNotMatch(text,/Horas de uso/);
});
test('equipo industrial informa tipo, número de serie, motor y horas sin patente o kilometraje inventados',opts,async()=>{
 const {text}=await render('prediagnostico',{...req,asset_type:'generator',plate:null,vin:'SERIE-FICTICIA',engine:'Motor de prueba',equipment_hours:12.5});
 assert.match(text,/Equipo electrógeno industrial/);assert.match(text,/SERIE-FICTICIA/);assert.match(text,/Motor de prueba/);assert.match(text,/12,5\s*h/);assert.doesNotMatch(text,/Kilometraje|Patente/);
});
test('0 horas es dato válido; las horas vacías no se convierten en 0',opts,async()=>{
 const received=await render('recepcion',{...req,asset_type:'boat',plate:null,equipment_hours:0});
 assert.match(received.text,/Horas de uso[\s\S]*?\b0\s*h/);
 const empty=await render('prediagnostico',{...req,asset_type:'boat',plate:null,equipment_hours:''});
 assert.doesNotMatch(empty.text,/Horas de uso/);
});
test('presupuesto largo: detalle, total y enlace juntos; cada página tiene contenido y pie',opts,async()=>{
 const approval='https://example.invalid/prueba';
 const {pages,text,bytes}=await render('presupuesto',{...req,asset_type:'generator',plate:null,vin:'SERIE-FICTICIA',engine:'Motor de prueba',equipment_hours:280.5,complaint:'Descripción larga de prueba y antecedentes ficticios. '.repeat(45)},{...work,public_scope:'Detalle del trabajo ficticio de revisión y verificación de componentes. '.repeat(48)},approval);
 assert(pages>1);const sections=text.split('\f').filter(Boolean);
 const economicPage=sections.find(p=>p.includes('DETALLE ECONOMICO'));
 assert.match(economicPage,/TOTAL DEL PRESUPUESTO/);assert.match(economicPage,/\$35\.700/);assert.match(economicPage,/ABRIR PRESUPUESTO/);
 assert(command('pdfinfo',['-url','-'],bytes).includes(approval));
 for(const page of sections)assert(page.split('Tato Soluciones | Arica, Chile')[0].trim().length>100);
});
test('los cinco tipos generan PDF y el comprobante no equivale a boleta',opts,async()=>{
 for(const type of ['prediagnostico','presupuesto','recepcion','entrega','comprobante']){
  const {pages,text}=await render(type);assert.equal(pages,1);if(type==='comprobante')assert.match(text,/NO es boleta/);
 }
});
