import { randomUUID } from 'node:crypto';
export const demoCode = 'TransChecker-Demo-2026';
export const demoAccounts = [{id:'demo-hq',role:'hq'},{id:'demo-field',role:'field'}];
export async function seedDemo(base) {
  const cookies=new Map();
  async function api(path,account,body,status=200) {
    if(!cookies.has(account)) {
      const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:account,code:demoCode})});
      if(login.status!==200)throw new Error('Demo login failed');cookies.set(account,login.headers.get('set-cookie').split(';')[0]);
    }
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Cookie:cookies.get(account),...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
    if(response.status!==status)throw new Error(`Demo request failed: ${path} ${response.status}`);return response.json();
  }
  const hq='demo-hq',field='demo-field',device=randomUUID();
  const {id:training}=await api('/api/trainings',hq,{name:'TransChecker Demo Event'},201);
  await api('/api/checkpoints',hq,{training,name:'Checkpoint A'},201);
  const [checkpoint]=await api(`/api/checkpoints?training=${training}`,field);
  await api('/api/trips',hq,{training,name:'Shuttle 01',boarding:'Venue A',destination:'Venue B'},201);
  const [trip]=await api(`/api/trips?training=${training}`,field);
  await api('/api/attendance',hq,{training,device,labels:Array.from({length:6},(_,i)=>`Demo Participant ${String(i+1).padStart(2,'0')}`)},201);
  const {rows}=await api(`/api/attendance?training=${training}`,hq);
  const now=Date.now()-1000;
  const passages=rows.slice(0,2).map((row,i)=>({id:randomUUID(),person:row.person,training,staff:field,device,device_name:'Demo device',kind:'passage',checkpoint:checkpoint.id,recorded:now+i}));
  await api('/api/events',field,passages);
  await api('/api/events',field,[
    {id:randomUUID(),person:rows[0].person,training,staff:field,device,kind:'passage',trip:trip.id,stage:'boarding',recorded:now+10},
    {id:randomUUID(),person:rows[0].person,training,staff:field,device,kind:'passage',trip:trip.id,stage:'arrival',recorded:now+20},
  ]);
  return {version:1,demo:true,training,checkpoint:checkpoint.id,participants:rows.map(({person,label})=>({person,label})),created:Date.now()};
}
