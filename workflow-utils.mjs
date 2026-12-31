export const CL_TZ='America/Santiago';
export const PENDING_DRAFT_TTL_MS=2*60*60*1000;
export function savePendingDraft(storage,key,draft,now=Date.now()){
 storage.setItem(key,JSON.stringify({savedAt:now,draft}));
}
export function readPendingDraft(storage,key,now=Date.now()){
 let value;
 try{value=JSON.parse(storage.getItem(key)||'null')}catch{}
 if(!value||!value.draft||!Number.isFinite(value.savedAt)||value.savedAt>now||now-value.savedAt>PENDING_DRAFT_TTL_MS){
  if(value||storage.getItem(key))storage.removeItem(key);
  return null;
 }
 return value.draft;
}
export function clearPendingDraft(storage,key){storage.removeItem(key)}
export function validSlot(start,end){
 if(!start||!end)return false;
 const a=new Date(start),b=new Date(end);
 if(!Number.isFinite(+a)||!Number.isFinite(+b)||b<=a||b-a>8.5*3600000)return false;
 const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:CL_TZ,weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const parts=d=>Object.fromEntries(fmt.formatToParts(d).map(x=>[x.type,x.value]));
 const p=parts(a),q=parts(b),m=x=>Number(x.hour)*60+Number(x.minute);
 return !['Sat','Sun'].includes(p.weekday)&&p.weekday===q.weekday&&m(p)>=510&&m(q)<=1020;
}
export function quoteTotal(labor,parts,tax){const vals=[labor,parts,tax].map(Number);if(vals.some(x=>!Number.isSafeInteger(x)||x<0))throw Error('Monto CLP inválido');const sum=vals.reduce((a,b)=>a+b,0);if(!Number.isSafeInteger(sum))throw Error('Monto demasiado alto');return sum;}
export function plateValid(plate){return /^[A-Z0-9]{5,8}$/.test(String(plate).trim().toUpperCase());}
export function quoteText(q,request){const total=quoteTotal(q.labor_clp,q.parts_clp,q.tax_clp);return `TATO SOLUCIONES\nPRESUPUESTO DE SERVICIO\nPatente: ${request.plate||'No indicada'}\nCliente: ${request.customer_name}\nDescripción: ${q.public_scope||''}\nMano de obra: $${q.labor_clp}\nRepuestos: $${q.parts_clp}\nImpuestos: $${q.tax_clp}\nTOTAL: $${total}\nEstado: ${q.quote_status}\nEste documento no reemplaza la aprobación digital registrada en el sistema.`;}

// Convert a Chilean wall-clock datetime-local value to UTC, independent of device timezone.
export function chileLocalToIso(value){
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))throw Error('Fecha inválida');
 const [y,mo,d,h,mi]=value.match(/\d+/g).map(Number);
 const target=Date.UTC(y,mo-1,d,h,mi);
 if(new Date(target).getUTCFullYear()!==y||new Date(target).getUTCMonth()!==mo-1||new Date(target).getUTCDate()!==d)throw Error('Fecha inexistente');
 const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:CL_TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const localMs=t=>{const p=Object.fromEntries(fmt.formatToParts(new Date(t)).map(x=>[x.type,x.value]));return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute)};
 let t=target;for(let i=0;i<4;i++)t+=target-localMs(t);
 if(localMs(t)!==target)throw Error('Hora inexistente por cambio de horario');
 return new Date(t).toISOString();
}


// Keep booking independent of diagnosis and the immutable quoted amounts.
const appointmentRoles=new Set(['admin','manager','reception']);
const bookableStatuses=new Set(['received','reviewing','appointment_proposed','confirmed']);
export function canEditAppointment(role,status,flow){
 return appointmentRoles.has(role)&&bookableStatuses.has(status)&&
  !flow?.repair_order_id&&!flow?.appointment_id&&flow?.quote_status!=='rejected';
}
export function bookingPayload(start,end,station,now=Date.now()){
 const id=Number(station);
 if(!start||!end||!station||!Number.isInteger(id)||id<1||id>32767)
  throw Error('Completa inicio, fin y un puesto válido.');
 const a=chileLocalToIso(start),b=chileLocalToIso(end);
 if(!validSlot(a,b)||new Date(a).getTime()<=now)
  throw Error('El horario debe ser futuro, de lunes a viernes entre 08:30 y 17:00, hora de Chile.');
 return {appointment_at:a,appointment_end:b,workstation_id:id};
}
// The existing database enforces RLS, active workstation, non-overlap and hours.
// A fresh status check and optimistic row timestamp reject stale or closed workflows.
export async function saveAppointmentOnly(db,{requestId,role,expectedUpdatedAt,payload}){
 if(!requestId||!appointmentRoles.has(role))throw Error('Solo administración o recepción puede modificar la agenda.');
 const [{data:req,error:reqError},{data:flow,error:flowError}]=await Promise.all([
  db.from('service_requests').select('id,status').eq('id',requestId).maybeSingle(),
  db.from('intake_workflow').select('request_id,quote_status,appointment_id,repair_order_id,updated_at').eq('request_id',requestId).maybeSingle()
 ]);
 if(reqError)throw reqError;
 if(flowError)throw flowError;
 if(!req||!canEditAppointment(role,req.status,flow))throw Error('Esta solicitud ya no admite una reserva o reprogramación desde esta agenda.');
 if((flow?.updated_at??null)!==(expectedUpdatedAt??null))throw Error('La solicitud cambió. Vuelve a seleccionarla antes de reprogramar.');
 const {appointment_at,appointment_end,workstation_id}=payload;
 const schedule={appointment_at,appointment_end,workstation_id};
 let query;
 if(flow){
  query=db.from('intake_workflow').update(schedule)
   .eq('request_id',requestId).eq('updated_at',flow.updated_at)
   .is('appointment_id',null).is('repair_order_id',null);
 }else query=db.from('intake_workflow').insert({request_id:requestId,...schedule});
 const {data,error}=await query.select('request_id,quote_status,appointment_id,repair_order_id,updated_at,appointment_at,appointment_end,workstation_id').maybeSingle();
 if(error)throw error;
 if(!data)throw Error('No se confirmó la reserva. Vuelve a seleccionar la solicitud y revisa el estado.');
 return data;
}
