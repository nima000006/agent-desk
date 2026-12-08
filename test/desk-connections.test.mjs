import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDesk, chatAttachment } from '../server.mjs';

test('approved attachment, repository preview and agent handoff share text but not credentials or attachment bodies at rest',async t=>{
  const dir=await fs.mkdtemp(path.join(tmpdir(),'desk-connections-'));
  let connection=null, valid=false, examined=[];
  const routers={
    status:()=>({verified:valid,connected:valid}),
    configure(){valid=false;}, async test(){valid=true;return [{id:'demo-model',label:'Demo'}];},
    disconnect(){valid=false;},
    async chat(id,{messages}){examined.push(messages);return 'Synthetic model output';}
  };
  const full={provider:'github',repository:'example/demo',ref:'main',commit:'a'.repeat(40),private:true};
  const repositories={status:()=>connection?[connection]:[],async connect(){connection=full;return full;},disconnect(){connection=null;},async readFile({path}){return {...connection,path,content:'Synthetic repository note'};}};
  const d=createDesk({dataDir:dir,html:'__SESSION__',css:'',js:'',routers,repositories});
  await new Promise(resolve=>d.server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{d.close();await fs.rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+d.server.address().port, token=await (await fetch(origin)).text();
  const api=(endpoint,method='GET',body)=>fetch(origin+endpoint,{method,headers:{'X-Desk-Token':token,Origin:origin,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  const create=(name,key='')=>api('/api/agents','POST',{name,provider:'openrouter',mode:'none',model:'demo-model',repositoryKey:key}).then(r=>r.json());
  const run=(a,over={})=>api('/api/runs','POST',{agentId:a.id,provider:a.provider,mode:a.mode,scopeVersion:a.scopeVersion,approved:true,task:'Summarize synthetic references',...over});
  const settled=async()=>{for(let i=0;i<30;i++){const state=await api('/api/state').then(r=>r.json());if(state.runs[0]?.status==='done')return state.runs[0];await sleep(15);}throw Error('run did not complete');};
  assert.equal((await api('/api/connections/openrouter','POST',{apiKey:'never persist fake model key'})).status,200);
  assert.equal((await api('/api/connections/repository','POST',{provider:'github',repository:full.repository,token:'never persist fake repo key'})).status,200);
  const a=await create('Source'), b=await create('Destination',['github',full.repository,full.commit].join(':'));
  assert.equal((await run(a)).status,202);
  const prior=await settled();
  assert.equal((await api('/api/repository-preview','POST',{agentId:a.id,scopeVersion:a.scopeVersion,path:'README.md'})).status,409);
  const preview=await api('/api/repository-preview','POST',{agentId:b.id,scopeVersion:b.scopeVersion,path:'README.md'});
  assert.equal(preview.status,200);const file=await preview.json();
  assert.equal((await run(b,{approved:false,repositorySelection:file.id})).status,409);
  assert.equal((await run(a,{repositorySelection:file.id})).status,409);
  assert.equal(examined.length,1);
  assert.equal((await run(b,{repositorySelection:file.id,handoffId:prior.id,attachment:{name:'notes text.md',text:'Synthetic attachment note'}})).status,202);
  await settled();
  assert.match(examined[1].at(-1).content,/Synthetic (repository note|attachment note|model output)/);
  for(const reference of ['Synthetic repository note','Synthetic attachment note','Synthetic model output'])assert.ok(examined[1].at(-1).content.includes(reference));
  const saved=await fs.readFile(path.join(dir,'state.json'),'utf8');
  assert.doesNotMatch(saved,/never persist|Synthetic attachment note|Synthetic repository note/);
  assert.equal((await run(b,{repositorySelection:file.id})).status,409);
  await api('/api/connections/openrouter','POST',{apiKey:'different key'});
  assert.equal((await run(b)).status,202);await settled();
  assert.equal(examined.at(-1).length,2,'a reconnect must not replay old cloud messages');
});
test('chat API rejects private key material, sensitive names and oversized input',()=>{
  assert.equal(chatAttachment({name:'sample notes.md',text:'یادداشت'}).text,'یادداشت');
  for(const x of [{name:'token.txt',text:'test'},{name:'notes.txt',text:'-----BEGIN OPENSSH PRIVATE KEY-----'},{name:'notes.txt',text:'a'.repeat(12001)}])assert.throws(()=>chatAttachment(x));
});
