import { createChatTools } from './chat-tools.js';
const $=id=>document.getElementById(id);
const token=document.querySelector('meta[name=desk-session]').content;
let current=null, state={agents:[],runs:[]}, editing=null, uiKey='', runKey='', probing=false, sending=false, filePending=null, addingFile=false, refreshPromise=null, deleteTarget=null, deleting=false, choosingNativeFolder=false;
const drafts=new Map();
const labels={read:'فقط خواندن',write:'خواندن و نوشتن',none:'بدون دسترسی به فایل'};
const states={done:'انجام شد',failed:'ناموفق',stopped:'متوقف شد',running:'در حال اجرا',interrupted:'ناتمام'};
const digits=new Intl.NumberFormat('fa-IR');
function el(tag,t,className) {const node=document.createElement(tag);if(t!==undefined)node.textContent=t;if(className)node.className=className;return node;}
async function api(url,method='GET',body) {
  const r=await fetch(url,{method,headers:{'X-Desk-Token':token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const v=await r.json();if(!r.ok)throw Error(v.error??'درخواست ناموفق بود.');return v;
}
function say(t){$('notice').textContent=t;$('notice').hidden=!t;}
const active=()=>state.agents.find(a=>a.id===current);
const assignedFolder=a=>a?.folderPath??'';
const effectiveCodexModel=a=>a?.provider==='codex'?(a.model||state.codexDefaultModel||''):'';
const managed=a=>a?.provider==='codex'&&!assignedFolder(a);
const providerName=a=>({codex:'Codex',ollama:'Ollama',openrouter:'OpenRouter','9router':'9Router'})[a?.provider]??'مدل';
const sourceDrafts=new Map();
let connections={routers:{},repositories:[]}, routerModelLists={}, sourcePick=null, ollamaModels=[];
const chatTools=createChatTools({mount:$('chatTools'),getChat:()=>({agent:active(),runs:state.runs})});
$('chatTools').addEventListener('change',()=>$('approve').checked=false);
function syncSources(){
  chatTools.sync();
  const a=active(), x=sourceDrafts.get(a?.id), labels=[x?.repo?.name,x?.handoff?.name,x?.review?.name&&'بازبینی: '+x.review.name].filter(Boolean);
  $('selectedSources').textContent=labels.length?'منبع آمادهٔ ارسال: '+labels.join('، '):'';
  $('selectedSources').hidden=$('clearSources').hidden=!labels.length;
  $('openRepoFile').hidden=!a?.repositoryGrant;
}
$('clearSources').onclick=()=>{sourceDrafts.delete(current);$('approve').checked=false;syncSources();};
const busyRun=()=>state.runs.find(j=>j.status==='running');
const agentBusy=id=>state.runs.some(j=>j.agentId===id&&j.status==='running');
function switchAgent(id) {
  if(current===id)return;
  if(current)drafts.set(current,$('task').value);
  current=id;$('task').value=drafts.get(id)??'';$('approve').checked=false;
  say('');layout();$('task').focus({preventScroll:true});
}
async function files(){
  const a=active(), target=$('files');
  if(!managed(a))return;
  try{
    const d=await api('/api/agents/'+a.id+'/files');if(current!==a.id||!managed(active()))return;
    target.replaceChildren(...(d.files.length?d.files.map(f=>{
      const x=el('button',f,'tag filelabel');x.dir='ltr';x.type='button';x.setAttribute('aria-label','دانلود '+f);
      x.addEventListener('click',async()=>{try{const r=await fetch('/api/agents/'+a.id+'/files?download='+encodeURIComponent(f),{headers:{'X-Desk-Token':token}});if(!r.ok)throw Error((await r.json()).error);const url=URL.createObjectURL(await r.blob()), link=el('a');link.href=url;link.download=f;link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}catch(e){say(e.message);}});return x;
    }):[el('span','هنوز فایلی اضافه نشده.')]));
  }catch(e){if(current===a.id&&managed(active()))target.textContent=e.message;}
}
function approval(a) {
  const p=$('approvalText');
  if(a.provider!=='codex'){p.textContent=a.provider==='ollama'?'پیام و پیوست انتخابی به مدل محلی می‌روند.':'پیام و پیوست‌های انتخابی به '+providerName(a)+' و ارائه‌دهندهٔ مدل می‌روند. فقط محتوایی را بفرست که اجازهٔ اشتراک داری.';return;}
  const path=assignedFolder(a);
  p.textContent='ارسال با دسترسی «'+labels[a.mode]+'» ';
  if(path){const b=el('bdi',path);b.dir='ltr';p.append('فقط در ',b);}
  else p.append('فقط در فضای کار اختصاصی این ایجنت');
  p.append(' را تأیید می‌کنم.');
  if(effectiveCodexModel(a)){const model=el('bdi',effectiveCodexModel(a));model.dir='ltr';p.append(' مدل: ',model,'.');}
  p.append(' محتوای لازم برای پاسخ ممکن است به OpenAI ارسال شود.');
}
const directSubagents=id=>state.agents.filter(x=>x.supervisorId===id);
const eligibleReview=(run,agent)=>run?.status==='done'&&!run.deletedAnswer&&!!run.output&&state.agents.some(x=>x.id===run.agentId&&x.supervisorId===agent.id);
let teamKey='';
function teamLayout(a){
  const children=a?directSubagents(a.id):[], parent=state.agents.find(x=>x.id===a?.supervisorId);
  const completed=children.map(child=>{
    const runs=state.runs.filter(x=>x.agentId===child.id&&x.status==='done'&&!x.deletedAnswer&&x.output);
    return [child.id,child.name,runs.length,runs.filter(r=>state.runs.some(j=>j.agentId===a.id&&j.reviewOf===r.id&&j.status==='done'&&!j.deletedAnswer)).length];
  });
  const key=JSON.stringify([a?.id,parent?.name,completed]);if(teamKey===key)return;teamKey=key;
  $('supervisorSummary').textContent=parent?'ناظر: '+parent.name:children.length?'این ایجنت ناظر زیرایجنت‌های زیر است.':'هنوز زیرایجنتی تعریف نشده.';
  $('subagentsList').replaceChildren(...completed.map(([id,name,count,reviewed])=>{
    const li=el('li'),jump=el('button',name,'link');
    jump.type='button';jump.onclick=()=>switchAgent(id);
    li.append(jump,' · '+digits.format(count)+' پاسخ آماده، '+digits.format(reviewed)+' بازبینی‌شده');return li;
  }));
  $('openReview').hidden=!children.length;$('openReview').disabled=!completed.some(row=>row[2]);
}
function layout(){
  if(!active()&&state.agents.length){current=state.agents[0].id;$('task').value=drafts.get(current)??'';}
  syncSources();
  const a=active();teamLayout(a);const next=JSON.stringify([current,state.agents,state.codexDefaultModel]);
  if(uiKey!==next){
    uiKey=next;$('count').textContent=digits.format(state.agents.length);
    $('agents').replaceChildren(...(state.agents.length?state.agents.map(item=>{
      const b=el('button',item.name,'agent');b.type='button';b.setAttribute('aria-current',String(item.id===current));
      b.append(el('small',providerName(item)+' · '+labels[item.mode]));
      b.addEventListener('click',()=>switchAgent(item.id));return b;
    }):[el('span','هنوز ایجنتی تعریف نکردی.','muted')]));
    $('workflows').hidden=!a;$('edit').hidden=!a;$('deleteAgent').hidden=!a;
    $('workTitle').textContent=a?'گفت‌وگو با '+a.name:'گفت‌وگو';
    $('workDesc').textContent=a?(a.provider==='codex'?'این گفت‌وگو از طریق Codex اجرا می‌شود.':'پیام‌ها از طریق '+providerName(a)+' ارسال می‌شوند.'):'اول یک ایجنت بساز تا گفت‌وگو را شروع کنی.';
    if(a){
      $('providerTag').textContent=a.provider==='codex'?(effectiveCodexModel(a)||'Codex'):a.model;$('providerTag').dir='ltr';
      $('scopeTag').textContent=labels[a.mode];$('filesSection').hidden=!managed(a);
      $('scopeDetail').hidden=!assignedFolder(a);$('activeFolder').textContent=assignedFolder(a);
      $('externalNote').hidden=!assignedFolder(a);$('approve').checked=false;
      approval(a);
      if(managed(a)){$('files').textContent='در حال بررسی فایل‌های این ایجنت…';void files();}
    }
  }
  const busy=busyRun(), other=busy?.agentId!==current?busy:null;
  $('deleteAgent').disabled=Boolean(a&&agentBusy(a.id));
  $('run').disabled=sending||Boolean(busy);
  $('otherRun').hidden=!other;
  if(other)$('otherRunLabel').textContent='گفت‌وگو با «'+other.agentName+'» در حال اجراست. برای ارسال اینجا صبر کن یا آن اجرا را متوقف کن.';
  const nk=JSON.stringify([current,state.runs]);
  if(runKey!==nk){const previous=runKey?JSON.parse(runKey):[null,[]];runKey=nk;displayRuns(previous[0]!==current);if(previous[1].some(j=>j.agentId===current&&j.status==='running'&&!state.runs.some(v=>v.id===j.id&&v.status==='running')))void files();}
}
async function stopRun(j, button){
  if(!j)return;
  button.disabled=true;try{await api('/api/runs/'+j.id+'/stop','POST',{});await refresh();}catch(e){say(e.message);}finally{button.disabled=false;}
}
$('stopOther').addEventListener('click',()=>void stopRun(busyRun(),$('stopOther')));
function displayRuns(switched){
  const pane=$('runs'), children=[...pane.children], live=new Set();
  const follow=switched||pane.scrollHeight-pane.scrollTop-pane.clientHeight<80;
  const chat=state.runs.filter(j=>j.agentId===current).reverse();
  for(const j of chat){
    live.add(j.id);
    let box=children.find(n=>n.dataset.run===j.id);
    if(!box){
      box=el('article',undefined,'turn');box.dataset.run=j.id;
      const user=el('div',undefined,'bubble user');const msg=el('p',j.task);msg.dir='auto';
      const nameRow=el('div',undefined,'meta');
      const deleteTask=el('button','حذف پیام','link danger-link delete-bubble');deleteTask.type='button';deleteTask.dataset.deletePart='task';
      deleteTask.addEventListener('click',()=>openDelete('task',j.id,deleteTask));
      nameRow.append(el('small','شما'),deleteTask);user.append(nameRow,msg);
      const answer=el('div',undefined,'bubble answer'), meta=el('div',undefined,'meta'), badge=el('span',states[j.status],'status');
      const deleteAnswer=el('button','حذف پاسخ','link danger-link delete-bubble');deleteAnswer.type='button';deleteAnswer.dataset.deletePart='answer';
      deleteAnswer.addEventListener('click',()=>openDelete('answer',j.id,deleteAnswer));
      meta.append(el('small',j.agentName),badge);
      if(j.model){const m=el('small',j.model);m.dir='ltr';meta.append(m);}
      meta.append(deleteAnswer);
      const out=el('pre',undefined,'result');out.dir='auto';
      const err=el('p',undefined,'alert');err.dataset.error='';err.dir='auto';
      const stop=el('button','توقف اجرا','secondary stop-turn');stop.type='button';stop.addEventListener('click',()=>void stopRun(j,stop));
      answer.append(meta,out,err,stop);box.append(user,answer);
      pane.append(box);
    }
    const b=box.querySelector('.status');b.textContent=states[j.status]??j.status;b.className='status '+j.status;
    const o=box.querySelector('pre'); const out=j.output||((j.logs??[]).join('\n'))||(j.status==='running'?'در انتظار پاسخ…':'خروجی متنی ثبت نشد.');if(o.textContent!==out)o.textContent=out;
    box.querySelector('[data-error]').textContent=j.error??'';box.querySelector('[data-error]').hidden=!j.error;
    box.querySelector('.stop-turn').hidden=j.status!=='running';
    const user=box.querySelector('.user'), answer=box.querySelector('.answer');
    user.hidden=j.deletedTask===true;answer.hidden=j.deletedAnswer===true;
    user.querySelector('p').textContent=user.hidden?'':(j.task??'');
    if(answer.hidden){o.textContent='';box.querySelector('[data-error]').textContent='';}
    for(const del of box.querySelectorAll('[data-delete-part]'))del.disabled=agentBusy(j.agentId);
  }
  for(const n of children)if(!live.has(n.dataset.run))n.remove();
  if(!chat.length)pane.replaceChildren(el('p','هنوز پیامی در این گفت‌وگو نیست.','muted'));
  if(follow)pane.scrollTop=pane.scrollHeight;
}
async function refresh(){
  if(refreshPromise)return refreshPromise;
  refreshPromise=(async()=>{try{state=await api('/api/state');layout();}catch(e){say(e.message);}})();
  try{await refreshPromise;}finally{refreshPromise=null;}
}
let codexChoices=[], codexCatalogStatus='idle', codexLoading=null;
function modelOptions(id,hint,value=''){
  const select=$(id), isAgent=id==='agentCodexModel';
  const fallback=isAgent&&state.codexDefaultModel?'پیش‌فرض Agent Desk ('+state.codexDefaultModel+')':isAgent?'پیش‌فرض Agent Desk':'پیش‌فرض Codex CLI';
  const first=new Option(fallback,'');first.dir='rtl';
  const options=codexChoices.map(m=>new Option(m.label,m.id));
  if(value&&!codexChoices.some(m=>m.id===value))options.push(new Option(value,value));
  select.replaceChildren(first,...options);select.value=value;
  $(hint).textContent=codexCatalogStatus==='loading'?'در حال خواندن فهرست مدل‌ها از Codex CLI…':
    codexCatalogStatus==='ready'?'فهرست از Codex CLI نصب‌شده می‌آید؛ دسترسی حساب به هر مدل هنگام اجرا مشخص می‌شود.':
    codexCatalogStatus==='idle'?'':'فهرست خوانده نشد. Codex CLI را به‌روز کن و دوباره این پنجره را باز کن. گزینهٔ پیش‌فرض همچنان قابل استفاده است.';
}
function refreshCodexSelectors(){
  for(const [id,hint] of [['agentCodexModel','agentModelHint'],['defaultCodexModel','defaultModelHint']])modelOptions(id,hint,$(id).value);
}
async function loadCodexChoices(){
  if(codexLoading)return codexLoading;
  codexCatalogStatus='loading';refreshCodexSelectors();
  codexLoading=(async()=>{
    try{
      const data=await api('/api/codex/models');
      codexChoices=data.models;codexCatalogStatus=data.available&&codexChoices.length?'ready':'unavailable';
    }catch{codexChoices=[];codexCatalogStatus='unavailable';}
    finally{refreshCodexSelectors();}
  })();
  try{await codexLoading;}finally{codexLoading=null;}
}
$('codexSettings').addEventListener('click',()=>{
  modelOptions('defaultCodexModel','defaultModelHint',state.codexDefaultModel||'');
  $('codexFormError').hidden=true;$('codexDialog').showModal();void loadCodexChoices();
});
$('codexClose').addEventListener('click',()=>$('codexDialog').close());
$('codexForm').addEventListener('submit',async e=>{
  e.preventDefault();const button=e.submitter;button.disabled=true;$('codexFormError').hidden=true;
  try{
    await api('/api/settings/codex','PUT',{model:$('defaultCodexModel').value});
    if(refreshPromise)await refreshPromise;
    await refresh();$('codexDialog').close();say('مدل پیش‌فرض Codex ذخیره شد.');
  }catch(e){$('codexFormError').textContent=e.message;$('codexFormError').hidden=false;}
  finally{button.disabled=false;}
});
function fields(){
  const p=$('provider').value;
  const list=p==='ollama'?ollamaModels:(routerModelLists[p]??[]);
  $('models').replaceChildren(...list.map(x=>new Option(x.label??x,x.id??x)));
  $('modelHelp').textContent=p==='ollama'?'نام مدل نصب‌شده در Ollama.':'شناسهٔ مدل را از صفحهٔ اتصال یا فهرست مدل‌های ارائه‌دهنده بردار.';
  const c=p==='codex', ext=c&&$('scopeKind').value==='external';
  $('codexFields').hidden=!c;$('ollamaFields').hidden=c;$('model').required=!c;
  $('externalFields').hidden=!ext;$('folderPath').required=ext;
  $('pickFolder').hidden=!(ext&&state.capabilities?.nativeFolderPicker);
  $('scopeHelp').textContent=ext
    ? ($('mode').value==='write'?'پوشه روی دیسک همین‌طور که هست استفاده می‌شود؛ اجرا می‌تواند فایل‌های واقعی داخل آن را تغییر دهد.':'پوشه روی دیسک همین‌طور که هست استفاده می‌شود. ایجنت فایل‌های آن را می‌خواند، ولی نمی‌تواند آن‌ها را تغییر دهد.')
    : 'برنامه برای این ایجنت یک پوشهٔ جدا و ابتدا خالی می‌سازد. فایل‌هایی که در گفت‌وگو اضافه می‌کنی به آن کپی می‌شوند؛ پوشهٔ اصلی پروژه در اختیار ایجنت نیست.';
}
function openEditor(a){
  editing=a?.id??null;$('dialogTitle').textContent=a?'ویرایش ایجنت':'ایجنت جدید';
  $('agentName').value=a?.name??'';$('provider').value=a?.provider??'codex';$('mode').value=a?.mode==='write'?'write':'read';
  $('scopeKind').value=assignedFolder(a)?'external':'managed';$('folderPath').value=assignedFolder(a);
  $('pickerStatus').hidden=true;$('pickerStatus').textContent='';
  $('model').value=a&&a.provider!=='codex'?a.model:'';
  const repoKey=x=>x?[x.provider,x.repository,x.commit].join(':'):'';
  const grant=repoKey(a?.repositoryGrant);
  $('repoGrant').replaceChildren(new Option('بدون مخزن',''),...connections.repositories.map(x=>new Option(x.repository+' · '+x.provider,repoKey(x))));
  if(grant&&![...$('repoGrant').options].some(o=>o.value===grant))$('repoGrant').add(new Option(a.repositoryGrant.repository+' · اتصال مجدد لازم است',grant));
  $('repoGrant').value=grant;
  const descendants=new Set(a?[a.id]:[]);
  for(let i=0;i<state.agents.length;i++)for(const child of state.agents)if(descendants.has(child.supervisorId))descendants.add(child.id);
  $('supervisorId').replaceChildren(new Option('بدون ناظر',''),...state.agents.filter(x=>!descendants.has(x.id)).map(x=>new Option(x.name,x.id)));
  $('supervisorId').value=a?.supervisorId??'';

  modelOptions('agentCodexModel','agentModelHint',a?.provider==='codex'?a.model:'');
  if($('provider').value==='codex')void loadCodexChoices();$('instructions').value=a?.instructions??'';$('formError').hidden=true;fields();$('agentDialog').showModal();$('agentName').focus();
}
$('new').addEventListener('click',()=>openEditor());$('edit').addEventListener('click',()=>openEditor(active()));$('cancel').addEventListener('click',()=>$('agentDialog').close());
$('provider').addEventListener('change',()=>{fields();if($('provider').value==='codex')void loadCodexChoices();});$('scopeKind').addEventListener('change',fields);$('mode').addEventListener('change',fields);
$('pickFolder').addEventListener('click',async()=>{
  if(choosingNativeFolder||!state.capabilities?.nativeFolderPicker||$('scopeKind').value!=='external'||$('provider').value!=='codex')return;
  choosingNativeFolder=true;
  const dialog=$('agentDialog'), button=$('pickFolder'), status=$('pickerStatus'), editor=editing;
  const controls=[button,$('cancel'),$('folderPath'),$('scopeKind'),$('provider'),$('agentform').querySelector('[type=submit]')];
  for(const ctl of controls)ctl.disabled=true;
  status.hidden=false;status.textContent='پنجرهٔ انتخاب پوشه باز است. اگر نمی‌بینی، نوار وظیفه یا پشت پنجرهٔ مرورگر را چک کن.';
  let selected=false;
  try{
    const p=await api('/api/folder-picker','POST',{});
    if(!dialog.open||editor!==editing)return;
    if(p.folderPath){$('folderPath').value=p.folderPath;status.textContent='مسیر وارد شد. برای ثبت دسترسی، «ذخیرهٔ ایجنت» را بزن.';selected=true;}
    else status.textContent='پوشه‌ای انتخاب نشد. مسیر قبلی تغییر نکرد.';
  }catch(e){if(dialog.open&&editor===editing)status.textContent=e.message;}finally{
    choosingNativeFolder=false;for(const ctl of controls)ctl.disabled=false;
    if(dialog.open&&editor===editing)(selected?$('folderPath'):button).focus();
  }
});
$('agentDialog').addEventListener('cancel',e=>{if(choosingNativeFolder)e.preventDefault();});
function openDelete(kind,id,trigger) {
  if(deleteTarget||deleting)return;
  const agent=kind==='agent'?state.agents.find(a=>a.id===id):null;
  const job=kind==='agent'?null:state.runs.find(j=>j.id===id);
  if((kind==='agent'&&!agent)||(kind!=='agent'&&!job)||agentBusy(agent?.id??job?.agentId))return;
  if((kind==='task'&&job.deletedTask)||(kind==='answer'&&job.deletedAnswer))return;
  deleteTarget={kind,id,scopeVersion:agent?.scopeVersion,trigger};
  const item=kind==='task'?'پیام':'پاسخ', sample=$('deleteSample');
  $('deleteTitle').textContent=kind==='agent'?'حذف دائمی ایجنت':'حذف دائمی '+item;
  $('deleteText').textContent=kind==='agent'
    ? 'ایجنت «'+agent.name+'» و گفت‌وگوهایش از همین دستگاه حذف می‌شوند. هیچ فایلی، از جمله فایل‌های فضای کار یا پروژهٔ اصلی، حذف نمی‌شود. این کار قابل بازگشت نیست.'
    : 'این '+item+' از گفت‌وگو روی همین دستگاه حذف می‌شود. بخش دیگر گفت‌وگو، اگر موجود باشد، باقی می‌ماند. این کار قابل بازگشت نیست.';
  const preview=kind==='task'?job.task:kind==='answer'?(job.output||job.error||''):'';
  sample.hidden=!preview;sample.textContent=preview?preview.slice(0,240)+(preview.length>240?'…':''):'';
  $('deleteError').hidden=true;$('deleteConfirm').textContent='حذف دائمی '+(kind==='agent'?'ایجنت':item);
  $('deleteDialog').showModal();$('deleteCancel').focus();
}
$('deleteAgent').addEventListener('click',e=>{if(active())openDelete('agent',active().id,e.currentTarget);});
$('deleteCancel').addEventListener('click',()=>{if(!deleting)$('deleteDialog').close();});
$('deleteDialog').addEventListener('cancel',e=>{if(deleting)e.preventDefault();});
$('deleteDialog').addEventListener('close',()=>{
  const trigger=deleteTarget?.trigger;deleteTarget=null;$('deleteSample').textContent='';
  if(trigger?.isConnected&&!trigger.disabled&&trigger.getClientRects().length)trigger.focus();
});
$('deleteConfirm').addEventListener('click',async()=>{
  const d=deleteTarget;if(!d||deleting)return;
  deleting=true;$('deleteConfirm').disabled=true;$('deleteCancel').disabled=true;
  try{
    if(d.kind==='agent'){
      await api('/api/agents/'+d.id,'DELETE',{confirmation:'delete-agent',scopeVersion:d.scopeVersion});
      drafts.delete(d.id);
      if(current===d.id){current=null;$('task').value='';$('approve').checked=false;}
    }else{
      await api('/api/runs/'+d.id,'DELETE',{confirmation:'delete-message',part:d.kind});
    }
    if(refreshPromise)await refreshPromise;
    await refresh();
    $('deleteDialog').close();
    if(d.kind==='agent'){$(active()?'deleteAgent':'new').focus();}
    else if(!d.trigger?.isConnected||!d.trigger.getClientRects().length)$('task').focus({preventScroll:true});
    say(d.kind==='agent'?'ایجنت و گفت‌وگوهایش حذف شدند. فایل‌ها دست‌نخورده‌اند.':d.kind==='task'?'پیام حذف شد.':'پاسخ حذف شد.');
  }catch(e){$('deleteError').textContent=e.message;$('deleteError').hidden=false;}finally{
    deleting=false;$('deleteConfirm').disabled=false;$('deleteCancel').disabled=false;
  }
});
$('agentform').addEventListener('submit',async e=>{
  e.preventDefault();const p=$('provider').value;const submit=e.submitter;submit.disabled=true;
  const choosingFolder=p==='codex'&&$('scopeKind').value==='external';
  const folderPath=choosingFolder?$('folderPath').value.trim():'';
  try{
    if(choosingFolder&&!folderPath)throw Error('مسیر کامل پوشه را وارد کن.');
    const a=await api(editing?'/api/agents/'+editing:'/api/agents',editing?'PUT':'POST',{name:$('agentName').value,provider:p,mode:p==='codex'?$('mode').value:'none',model:p==='codex'?$('agentCodexModel').value:$('model').value,instructions:$('instructions').value,folderPath,repositoryKey:$('repoGrant').value,supervisorId:$('supervisorId').value});
    if(current!==a.id){if(current)drafts.set(current,$('task').value);current=a.id;$('task').value=drafts.get(current)??'';}
    // A prior poll must not replace the newly saved agent with its old scope.
    if(refreshPromise)await refreshPromise;
    current=a.id;$('task').value=drafts.get(current)??$('task').value;$('approve').checked=false;
    await refresh();$('agentDialog').close();say('ایجنت ذخیره شد.');$('task').focus({preventScroll:true});
  }
  catch(e){$('formError').textContent=e.message;$('formError').hidden=false;}finally{submit.disabled=false;}
});
$('task').addEventListener('input',()=>{if(current)drafts.set(current,$('task').value);$('approve').checked=false;});
$('runform').addEventListener('submit',async e=>{
  e.preventDefault();const a=active(), task=$('task').value;if(!a||sending||busyRun())return;
  const attachment=chatTools.attachmentFor(a.id), sources=sourceDrafts.get(a.id);
  sending=true;$('run').disabled=true;
  try{
    await api('/api/runs','POST',{agentId:a.id,task,mode:a.mode,provider:a.provider,scopeVersion:a.scopeVersion,codexModel:effectiveCodexModel(a),approved:$('approve').checked,attachment,repositorySelection:sources?.repo?.id,handoffId:sources?.handoff?.id,reviewRunId:sources?.review?.id});
    chatTools.clearAttachment(a.id,attachment);if(sourceDrafts.get(a.id)===sources)sourceDrafts.delete(a.id);
    if(drafts.get(a.id)===task)drafts.delete(a.id);
    if(current===a.id&&$('task').value===task){$('task').value='';$('approve').checked=false;}
    say('');
    if(refreshPromise)await refreshPromise;
    await refresh();
  } catch(e){say(e.message);}finally{sending=false;layout();}
});
$('addfile').addEventListener('click',()=>$('file').click());
$('file').addEventListener('change',async()=>{
  const f=$('file').files[0],a=active();$('file').value='';
  if(!f||!managed(a))return;
  try{
    if(f.size>100000)throw Error('فایل بیشتر از ۱۰۰ کیلوبایت است.');
    const content=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer());
    if(content.includes('\0'))throw Error('فقط فایل متنی UTF-8 مجاز است.');
    if(current!==a.id||!managed(active())||a.scopeVersion!==active().scopeVersion)return;
    filePending={id:a.id,name:f.name,content,version:a.scopeVersion};
    const name=el('bdi',f.name);name.dir='ltr';
    $('fileMeta').replaceChildren(name,' · '+digits.format(f.size)+' بایت');
    $('filePreview').textContent=content||'(فایل خالی است)';
    $('fileError').hidden=true;$('fileDialog').showModal();$('fileCancel').focus();
  }catch(e){say(e.message);}
});
$('fileCancel').addEventListener('click',()=>{if(!addingFile)$('fileDialog').close();});
$('fileDialog').addEventListener('cancel',e=>{if(addingFile)e.preventDefault();});
$('fileDialog').addEventListener('close',()=>{filePending=null;$('filePreview').textContent='';$('fileMeta').textContent='';$('addfile').focus();});
$('fileConfirm').addEventListener('click',async()=>{
  const p=filePending,a=active();if(!p||addingFile)return;
  const fail=msg=>{$('fileError').textContent=msg;$('fileError').hidden=false;};
  if(a?.id!==p.id||!managed(a)||a.scopeVersion!==p.version){fail('دسترسی این ایجنت عوض شده؛ فایل را دوباره انتخاب کن.');return;}
  addingFile=true;$('fileConfirm').disabled=true;$('fileCancel').disabled=true;
  try{
    await api('/api/agents/'+p.id+'/files','POST',{name:p.name,content:p.content});
    $('fileDialog').close();say('فایل به فضای کار ایجنت اضافه شد.');await files();
  }catch(e){fail(e.message);}finally{addingFile=false;$('fileConfirm').disabled=false;$('fileCancel').disabled=false;}
});
$('probe').addEventListener('click',async()=>{if(probing)return;probing=true;$('probe').disabled=true;
  try{const r=await api('/api/providers');$('codexStatus').textContent=r.codex.ready?'ورود شناسایی شد':'در دسترس نیست';$('codexStatus').className=r.codex.ready?'ok':'';$('ollamaStatus').textContent=r.ollama.ready?digits.format(r.ollama.models.length)+' مدل':'در دسترس نیست';$('ollamaStatus').className=r.ollama.ready?'ok':'';ollamaModels=r.ollama.models;fields();say(r.codex.detail);}
  catch(e){say(e.message);}finally{probing=false;$('probe').disabled=false;}
});
const connectionGuide={
  codex:['در مرورگر با حساب ChatGPT وارد شو. رمز و توکن را خود Codex مدیریت می‌کند. نصب CLI لازم است.','https://learn.chatgpt.com/docs/cli/reference'],
  openrouter:['در OpenRouter یک API key معمولی با سقف هزینه بساز. ورود وب‌سایت جای کلید API را نمی‌گیرد.','https://openrouter.ai/settings/keys'],
  '9router':['ابتدا 9Router را روی همین دستگاه در پورت 20128 اجرا کن. فقط اگر داشبورد کلید می‌خواهد، کلید را وارد کن.','http://127.0.0.1:20128/dashboard'],
  github:['مخزن عمومی کلید نمی‌خواهد. برای مخزن خصوصی Fine-grained token فقط برای همان مخزن، با Contents: Read-only بساز.','https://github.com/settings/personal-access-tokens/new'],
  gitlab:['مخزن عمومی کلید نمی‌خواهد. برای مخزن خصوصی یک Fine-grained token فقط برای همان پروژه با Project، Commit و Repository روی Read بساز.','https://docs.gitlab.com/auth/tokens/fine_grained_access_tokens/']
};
const repoTypes=new Set(['github','gitlab']);
async function readConnections(){connections=await api('/api/connections');}
function showConnection(){
  const id=$('connectionType').value,isRepo=repoTypes.has(id), status=connections.routers[id], repo=connections.repositories.find(x=>x.provider===id);
  $('connectionHelp').textContent=connectionGuide[id][0];$('connectionDocs').href=connectionGuide[id][1];$('connectionDocs').hidden=false;
  $('connectionRepo').hidden=!isRepo;$('connectionKeyBox').hidden=id==='codex';$('connectionSlug').required=isRepo;$('connectionKey').required=id==='openrouter';
  $('connectionDisconnect').hidden=!(status?.connected||repo);
  $('connectionSubmit').textContent=id==='codex'?'ورود در مرورگر':isRepo?'اتصال فقط‌خواندنی':'اتصال و بررسی مدل‌ها';
  $('connectionStatus').textContent=repo?repo.repository+' · '+repo.ref:status?.verified?'اتصال تأیید شده است.':connections.loginPending&&id==='codex'?'ورود را در مرورگر کامل کن.':'';
}
$('connectionsOpen').onclick=async()=>{try{await readConnections();showConnection();$('connectionsDialog').showModal();}catch(e){say(e.message);}};
$('connectionsClose').onclick=()=>$('connectionsDialog').close();
$('connectionsDialog').addEventListener('close',()=>$('connectionKey').value='');
$('connectionType').onchange=()=>{$('connectionKey').value='';$('connectionSlug').value='';$('connectionRef').value='';showConnection();};
$('connectionForm').addEventListener('submit',async e=>{
  e.preventDefault();const id=$('connectionType').value, key=$('connectionKey').value, btn=$('connectionSubmit');btn.disabled=true;
  $('connectionStatus').textContent='در حال بررسی…';
  try{
    if(id==='codex'){
      const d=await api('/api/connections/codex-login','POST',{});
      $('connectionStatus').textContent=d.already?'ورود قبلاً تأیید شده.':'در مرورگر ورود را کامل کن، سپس «بررسی اتصال» را بزن.';
      return;
    }
    const r=repoTypes.has(id)?await api('/api/connections/repository','POST',{provider:id,repository:$('connectionSlug').value,ref:$('connectionRef').value,token:key}):await api('/api/connections/'+id,'POST',{apiKey:key});
    if(r.models)routerModelLists[id]=r.models;
    await readConnections();showConnection();
    if(r.models?.length)$('connectionStatus').textContent='اتصال تأیید شد. مدل پیشنهادی برای کپی: '+(r.models[0].id??'');
  }catch(err){$('connectionStatus').textContent=err.message;}finally{$('connectionKey').value='';btn.disabled=false;}
});
$('connectionDisconnect').onclick=async()=>{
  const id=$('connectionType').value;try{
    if(repoTypes.has(id))await api('/api/connections/repository','DELETE',{provider:id});
    else{await api('/api/connections/'+id,'DELETE');delete routerModelLists[id];}
    await readConnections();showConnection();$('connectionStatus').textContent='اتصال قطع شد.';
  }catch(e){$('connectionStatus').textContent=e.message;}
};
function openSource(kind){
  const a=active();if(!a)return;
  sourcePick={agentId:a.id,scope:a.scopeVersion,kind,candidate:null};$('sourcePreview').textContent='';$('sourceStatus').textContent='';$('sourceAdd').disabled=true;
  $('handoffPick').hidden=kind==='repo';$('repoPick').hidden=kind!=='repo';$('repoFilePath').value='';
  $('sourceTitle').textContent=kind==='review'?'بازبینی پاسخ زیرایجنت':'افزودن منبع به پیش‌نویس';
  if(kind==='handoff'||kind==='review'){
    const options=state.runs.filter(x=>kind==='review'?eligibleReview(x,a):x.agentId!==a.id&&x.status==='done'&&!x.deletedAnswer&&x.output);
    $('handoffAnswer').replaceChildren(new Option('یک پاسخ انتخاب کن',''),...options.map(x=>new Option(x.agentName+' · '+x.output.slice(0,40),x.id)));
    if(!options.length)$('sourceStatus').textContent='هنوز پاسخ آماده‌ای از ایجنت دیگر وجود ندارد.';
  }
  $('sourceDialog').showModal();
}
$('openReview').onclick=()=>openSource('review');
$('newSubagent').onclick=()=>{const parent=active();if(!parent)return;$('new').click();$('supervisorId').value=parent.id;};
$('openHandoff').onclick=()=>openSource('handoff');$('openRepoFile').onclick=()=>openSource('repo');
$('sourceClose').onclick=()=>$('sourceDialog').close();
$('sourceDialog').addEventListener('close',()=>{sourcePick=null;$('sourcePreview').textContent='';});
$('handoffAnswer').onchange=()=>{
  const id=$('handoffAnswer').value,r=state.runs.find(x=>x.id===id);
  if(!sourcePick)return;
  sourcePick.candidate=r?{id:r.id,name:r.agentName}:null;
  $('sourcePreview').textContent=r?r.output.slice(0,3000):'';$('sourceAdd').disabled=!r;
};
$('repoFilePath').oninput=()=>{if(sourcePick)sourcePick.candidate=null;$('sourceAdd').disabled=true;$('sourcePreview').textContent='';};
$('loadRepoFile').onclick=async()=>{
  const pick=sourcePick,path=$('repoFilePath').value;if(!pick||!path.trim())return;
  $('loadRepoFile').disabled=true;
  try{
    const r=await api('/api/repository-preview','POST',{agentId:pick.agentId,scopeVersion:pick.scope,path});
    if(sourcePick!==pick||$('repoFilePath').value!==path)return;
    $('sourcePreview').textContent=r.text;pick.candidate={id:r.id,name:r.name};$('sourceAdd').disabled=false;$('sourceStatus').textContent='';
  }catch(e){if(sourcePick===pick)$('sourceStatus').textContent=e.message;}finally{$('loadRepoFile').disabled=false;}
};
$('sourceAdd').onclick=()=>{
  const p=sourcePick;if(!p?.candidate||current!==p.agentId||active()?.scopeVersion!==p.scope)return;
  sourceDrafts.set(current,{...sourceDrafts.get(current),[p.kind]:p.candidate});
  if(p.kind==='review'&&!$('task').value.trim()){
    $('task').value='پاسخ زیرایجنت را بازبینی کن: نکات درست، اشکال‌های مشخص و قدم بعدی را بنویس. موارد تأییدنشده را جدا کن.';
    drafts.set(current,$('task').value);
  }
  $('approve').checked=false;syncSources();$('sourceDialog').close();
};
void readConnections().catch(()=>{});
void refresh();setInterval(()=>{if(!document.hidden&&!$('agentDialog').open&&!$('codexDialog').open&&!$('connectionsDialog').open&&!$('sourceDialog').open)void refresh();},1200);
