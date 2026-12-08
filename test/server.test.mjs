import { test } from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDesk, codexArgs, windowsProbe, sandboxCliArgs } from '../server.mjs';

async function boot(t,{reject=false,persistDir,showModel=false,catalogMissing=false}={}) {
  const d=persistDir??await fs.mkdtemp(path.join(tmpdir(),'desk-test-'));
  const stub=path.join(d,'codex-test');
  await fs.writeFile(stub,'#!'+process.execPath+'\n'+`
  const fs=require('node:fs'), a=process.argv.slice(2);
  if(a.includes('--help')) return console.log('--ignore-user-config --ignore-rules --ephemeral --json');
  if(a[0]==='debug'){
    if(${catalogMissing}||a.join(' ')!=='debug models --bundled')process.exit(1);
    console.error('Synthetic CLI warning');
    return console.log(JSON.stringify({models:[
      {slug:'test-sol',display_name:'Test Sol',visibility:'list'},
      {slug:'test-astra',display_name:'Test Astra',visibility:'list'},
      {slug:'test-sol',visibility:'list'}, {slug:'hidden-test',visibility:'hide'},
      {slug:'--argument',visibility:'list'}
    ]}));
  }
  if(a[0]==='login') return console.log('Logged in using ChatGPT');
  if(a[0]==='sandbox'){
    if(${reject}) {console.log('DESK_PROBE:OUTSIDE_READ');process.exit(22);}
    if(a.at(-1)==='write') fs.writeFileSync(a.at(-4)+'.write','ok');
    return console.log('agent-desk sandbox ok');
  }
  fs.readFileSync(0,'utf-8');
  if(a.some(x=>x.includes('"."="write"'))) fs.writeFileSync('report.md','# Synthetic report');
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:${showModel}?(a.includes('--model')?a[a.indexOf('--model')+1]:'CLI default'):'Synthetic adapter result'}}));
  process.stdout.write(JSON.stringify({type:'turn.completed'}));
  `,{mode:0o700});
  const handle=createDesk({dataDir:d,env:{...process.env,AGENT_DESK_CODEX_BIN:stub},html:'<meta name="desk-session" content="__SESSION__">',css:'',js:''});
  const s=handle.server;await new Promise(ok=>s.listen(0,'127.0.0.1',ok));
  t.after(async()=>{ await new Promise(ok=>s.close(ok)); if(!persistDir)await fs.rm(d,{recursive:true,force:true}); });
  const origin='http://127.0.0.1:'+s.address().port;
  const token=(await (await fetch(origin)).text()).match(/[0-9a-f]{64}/)[0];
  const req=(url,method='GET',body,override={})=>fetch(origin+url,{method,headers:{'X-Desk-Token':token,Origin:origin,...(body===undefined?{}:{'Content-Type':'application/json'}),...override},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const agent=async (mode='read')=>(await req('/api/agents','POST',{name:'Reader',provider:'codex',mode,instructions:'test'})).json();
  const run=(a,over={})=>req('/api/runs','POST',{agentId:a.id,task:'benign synthetic notes',provider:a.provider,mode:a.mode,scopeVersion:a.scopeVersion,approved:true,...over});
  const result=async()=>{for(let i=0;i<80;i++){const j=(await (await req('/api/state')).json()).runs[0];if(j&&j.status!=='running')return j;await new Promise(ok=>setTimeout(ok,35));}throw Error('timed out');};
  return {d,origin,req,agent,run,result};
}
test('sandbox arguments do not enable escalation, web, rules or user config',()=>{
  const flags=codexArgs('write','/any/sandbox/workspace');
  assert.match(flags.join(' '),/approval_policy="never"/);
  assert.match(flags.join(' '),/network.enabled=false/);
  assert.match(flags.join(' '),/"\."="write"/);
  assert.ok(flags.includes('--ignore-user-config')&&flags.includes('--ignore-rules'));
  assert.ok(!flags.some(x=>x.includes('danger')));
  assert.throws(()=>codexArgs('unrestricted'));
});
test('rejects cross-origin, wrong token, forged Host and stale/missing grant',async t=>{
  const x=await boot(t), a=await x.agent();
  assert.equal((await x.req('/api/state','GET',undefined,{'X-Desk-Token':'wrong'})).status,403);
  assert.equal(await new Promise((ok,no)=>{const q=http.get(x.origin+'/api/state',{headers:{Host:'dev.invalid'}},r=>{r.resume();ok(r.statusCode);});q.on('error',no);}),403);
  assert.equal((await x.req('/api/agents','POST',{}, {Origin:'http://evil.invalid'})).status,403);
  assert.equal((await x.run(a,{approved:false})).status,409);
  assert.equal((await x.run(a,{mode:'write'})).status,409);
  assert.equal((await x.req('/api/agents','POST',{name:'x',provider:'ollama',mode:'write',model:'local'})).status,400);
});
test('adapter integration: accepts a final JSONL record without a newline and writes the intended output',async t=>{
  const x=await boot(t), a=await x.agent('write'), u='/api/agents/'+a.id+'/files';
  assert.equal((await x.req(u,'POST',{name:'../notes.md',content:'no'})).status,400);
  assert.equal((await x.req(u,'POST',{name:'notes.md',content:'synthetic'})).status,201);
  assert.equal((await x.req(u,'POST',{name:'notes.md',content:'no overwrite'})).status,409);
  assert.equal((await x.run(a)).status,202);
  assert.equal((await x.run(a)).status,409);
  const j=await x.result();assert.equal(j.status,'done');assert.equal(j.output,'Synthetic adapter result');
  const out=await x.req(u+'?download=report.md');assert.equal(out.status,200);assert.equal(await out.text(),'# Synthetic report');
  assert.deepEqual((await (await x.req(u)).json()).files,['notes.md','report.md']);
  await fs.symlink(path.join(x.d,'state.json'),path.join(x.d,'work',a.id,'untrusted.txt'));
  assert.equal((await x.req(u+'?download=untrusted.txt')).status,400);
});
test('fails closed when the Codex sandbox probe fails',async t=>{
  const x=await boot(t,{reject:true}), a=await x.agent();
  assert.equal((await x.run(a)).status,202);const j=await x.result();
  assert.equal(j.status,'failed'); assert.equal(j.output,'');assert.match(j.error,/ارسال نشد/); assert.match(j.error,/خارج از پوشه/);
});

test('Windows probe is quoted, transport-safe and never grants access',()=>{
  const probe="C:\\Users\\Nima's desk\\workspace\\probe.txt";
  const outside="C:\\Users\\Nima's desk\\outside.txt";
  const args=windowsProbe('powershell.exe',probe,outside,'a marker','read');
  assert.equal(args.at(-2),'-EncodedCommand');
  const ps=Buffer.from(args.at(-1),'base64').toString('utf16le');
  assert.ok(ps.includes(probe.replaceAll("'","''")));
  assert.ok(ps.includes(outside.replaceAll("'","''")));
  assert.match(ps,/DESK_PROBE:OUTSIDE_READ/);
  assert.match(ps,/\$written -ne \$false/);
});

test('Windows uses the same MXC backend for probe and task, with no fallback',()=>{
  const workspace='C:\\Test folder';
  const probe=sandboxCliArgs('read',workspace,['powershell.exe'],'win32');
  const run=codexArgs('read',workspace,'win32');
  assert.deepEqual(probe.slice(0,3),['-c','windows.sandbox=mxc','sandbox']);
  assert.deepEqual(run.slice(0,3),['-c','windows.sandbox=mxc','exec']);
  for(const args of [probe,run]){
    assert.ok(args.includes('permissions.agent-desk.network.enabled=false'));
    assert.match(args.find(s=>s.startsWith('permissions.agent-desk.filesystem=')),/"\."="read"/);
    assert.ok(!args.some(s=>/unelevated|dangerously/.test(s)));
  }
  assert.ok(probe.includes('--include-managed-config'));
  assert.ok(!codexArgs('read','/tmp/workspace','linux').includes('windows.sandbox=mxc'));
});
test('permanent deletion requires the explicit target and protects workspace files',async t=>{
  const x=await boot(t), a=await x.agent('write'), b=await x.agent();
  assert.equal((await x.run(a,{task:'remove this message'})).status,202);
  const j=await x.result(), message='/api/runs/'+j.id, agent='/api/agents/'+a.id;
  assert.equal((await x.req(message,'DELETE',{part:'task'})).status,409);
  assert.equal((await x.req(message,'DELETE',{confirmation:'delete-message',part:'task'})).status,200);
  let snapshot=JSON.parse(await fs.readFile(path.join(x.d,'state.json'),'utf8'));
  assert.equal(snapshot.runs[0].task,'');
  assert.equal(snapshot.runs[0].output,'Synthetic adapter result');
  assert.equal((await x.req(agent,'DELETE',{confirmation:'delete-agent',scopeVersion:'stale'})).status,409);
  assert.equal((await x.req(agent,'DELETE',{confirmation:'delete-agent',scopeVersion:a.scopeVersion})).status,200);
  snapshot=JSON.parse(await fs.readFile(path.join(x.d,'state.json'),'utf8'));
  assert.deepEqual(snapshot.agents,[b]);assert.equal(snapshot.runs.length,0);
  assert.equal(await fs.readFile(path.join(x.d,'work',a.id,'report.md'),'utf8'),'# Synthetic report');
});
test('Codex catalog is read-only, visible, unique, and excludes invalid IDs',async t=>{
  const x=await boot(t);
  const c=await (await x.req('/api/codex/models')).json();
  assert.deepEqual(c,{available:true,models:[{id:'test-sol',label:'Test Sol'},{id:'test-astra',label:'Test Astra'}]});
  assert.equal((await x.req('/api/codex/models','GET',undefined,{'X-Desk-Token':'wrong'})).status,403);
  const y=await boot(t,{catalogMissing:true});
  assert.deepEqual(await (await y.req('/api/codex/models')).json(),{available:false,models:[]});
});
test('Codex model follows user override, then saved default, then CLI default',async t=>{
  const x=await boot(t,{showModel:true}), a=await x.agent();
  const settings='/api/settings/codex', agentURL='/api/agents/'+a.id;
  assert.equal((await x.run(a)).status,202);
  assert.equal((await x.result()).output,'CLI default');
  assert.equal((await x.req(settings,'PUT',{model:'test-sol'},{Origin:'http://evil.invalid'})).status,403);
  assert.equal((await x.req(settings,'PUT',{model:'--sandbox'})).status,400);
  assert.equal((await x.req(settings,'PUT',{model:'test-sol'})).status,200);
  assert.equal((await x.run(a)).status,409);
  assert.equal((await x.run(a,{codexModel:'test-sol'})).status,202);
  const usedDefault=await x.result();
  assert.equal(usedDefault.output,'test-sol');assert.equal(usedDefault.model,'test-sol');
  const override=await (await x.req(agentURL,'PUT',{...a,model:'test-astra'})).json();
  assert.equal(override.scopeVersion,a.scopeVersion);
  assert.equal((await x.run(override,{codexModel:'test-astra'})).status,202);
  assert.equal((await x.result()).output,'test-astra');
  const saved=JSON.parse(await fs.readFile(path.join(x.d,'state.json'),'utf8'));
  assert.equal(saved.codexDefaultModel,'test-sol');assert.equal(saved.agents[0].model,'test-astra');
  assert.equal((await x.req(settings,'PUT',{model:''})).status,200);
  assert.equal((await x.run(override,{codexModel:'test-astra'})).status,202);
  assert.equal((await x.result()).output,'test-astra');
});
test('model override preserves Windows MXC and the existing permission flags',()=>{
  const base=codexArgs('read','C:\\Test workspace','win32');
  const desired=codexArgs('read','C:\\Test workspace','win32','','test-sol');
  const at=desired.indexOf('--model');
  assert.equal(desired[at+1],'test-sol');
  assert.deepEqual([...desired.slice(0,at),...desired.slice(at+2)],base);
  assert.throws(()=>codexArgs('read','C:\\Test workspace','win32','','--sandbox'));
});

test('Windows Codex shells receive only the two required MXC environment values', () => {
  const root=String.raw`C:\Windows`;
  const local=String.raw`C:\Users\Test User\AppData\Local`;
  const env={SystemRoot:root,LocalAppData:local,PATH:'unrelated',OPENAI_API_KEY:'synthetic-secret'};
  const flags=codexArgs('read','C:\\Test workspace','win32','','',env);
  assert.ok(flags.includes('windows.sandbox=mxc'));
  assert.ok(flags.includes('shell_environment_policy.inherit="none"'));
  assert.deepEqual(flags.filter(arg=>arg.startsWith('shell_environment_policy.set.')),[
    'shell_environment_policy.set.SYSTEMROOT='+JSON.stringify(root),
    'shell_environment_policy.set.LOCALAPPDATA='+JSON.stringify(local),
  ]);
  assert.equal(flags.some(arg=>arg.includes('synthetic-secret')||arg.includes('unrelated')),false);
  assert.equal(codexArgs('read','/tmp/workspace','linux','','',env)
    .some(arg=>arg.startsWith('shell_environment_policy.set.')),false);
  assert.equal(codexArgs('read','C:\\Test workspace','win32','','',{SYSTEMROOT:''})
    .some(arg=>arg.startsWith('shell_environment_policy.set.')),false);
});
