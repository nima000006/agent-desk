export const CHAT_ATTACHMENT_MAX_BYTES = 12000;
const documentName = /^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,89}\.(?:txt|md|markdown|csv|json|log)$/i;
const unsafeName = /(?:^|[. _-])(?:env|secret|secrets|credentials|passwd|password|token|key|id_rsa|id_ed25519)(?:[. _-]|$)/i;
const invalidControl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;

export async function readChatAttachment(file) {
  if (!file || !documentName.test(file.name) || unsafeName.test(file.name)) {
    throw Error('یک فایل متنی با نام ساده و پسوند TXT، MD، CSV، JSON یا LOG انتخاب کن. فایل‌های تنظیمات محرمانه یا کلیدها پذیرفته نمی‌شوند.');
  }
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > CHAT_ATTACHMENT_MAX_BYTES) {
    throw Error('فایل باید متن داشته باشد و حداکثر ۱۲ کیلوبایت باشد.');
  }
  try {
    const bytes=await file.arrayBuffer();
    if(bytes.byteLength!==file.size)throw Error('wrong size');
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if(!text.trim()||invalidControl.test(text))throw Error('not text');
    return {name:file.name,text};
  } catch {
    throw Error('فایل باید متن معتبر UTF-8 باشد؛ فایل باینری یا اجرایی قابل ارسال نیست.');
  }
}

export function chatExportEntries(runs, agentId) {
  if(!agentId)return [];
  return runs.filter(run=>run.agentId===agentId&&run.status!=='running').slice().reverse().flatMap(run=>[
    ...(!run.deletedTask&&run.task ? [{label:'شما',text:String(run.task)}] : []),
    ...(!run.deletedAnswer&&run.output ? [{label:'ایجنت',text:String(run.output)}] : []),
  ]);
}

export function formatChatMarkdown(entries) {
  // Consider all chat material untrusted; keep it fenced even when a message
  // contains Markdown, HTML, external image URLs, or nested code blocks.
  const lines=entries.map(({label,text})=>{
    const longest=(text.match(/`+/g)??[]).reduce((max,run)=>Math.max(max,run.length),0);
    const fence='`'.repeat(Math.max(3,longest+1));
    return '## '+(label==='شما'?'شما':'ایجنت')+'\n\n'+fence+'text\n'+text+'\n'+fence;
  });
  return '# گفت‌وگوی Agent Desk\n\n'+lines.join('\n\n')+'\n';
}

function ui(tag,text,className) {
  const x=document.createElement(tag);
  if(text!==undefined)x.textContent=text;
  if(className)x.className=className;
  return x;
}
function action(text,className='secondary') {
  const button=ui('button',text,className);button.type='button';return button;
}

function downloadMarkdown(entries) {
  const blob=new Blob([formatChatMarkdown(entries)],{type:'text/markdown;charset=utf-8'});
  const url=URL.createObjectURL(blob), a=ui('a');
  a.href=url;a.download='agent-desk-chat.md';document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}

function printChat(entries,name) {
  if(document.body.classList.contains('chat-exporting'))return;
  const printRoot=ui('main',undefined,'chat-print-root');printRoot.lang='fa';printRoot.dir='rtl';
  const heading=ui('h1','گفت‌وگو با '+name);heading.dir='auto';printRoot.append(heading);
  for(const entry of entries){
    const row=ui('section'), content=ui('pre',entry.text);
    content.dir='auto';row.append(ui('h2',entry.label),content);printRoot.append(row);
  }
  document.body.append(printRoot);
  document.body.classList.add('chat-exporting');
  // Reuse the local document instead of opening a new popup or emitting HTML.
  // The dialog's “Save as PDF” destination handles Persian shaping natively.
  const cleanup=()=>{printRoot.remove();document.body.classList.remove('chat-exporting');};
  // Safari can return from print() early, so wait for afterprint for cleanup.
  window.addEventListener('afterprint',cleanup,{once:true});
  try {window.print();}catch(e){window.removeEventListener('afterprint',cleanup);cleanup();throw e;}
}

export function createChatTools({mount,getChat}) {
  const attachments=new Map();
  let selectedFor=null,pending=null,revision=0;
  const panel=ui('section',undefined,'chat-tools');panel.setAttribute('aria-label','پیوست و خروجی گفت‌وگو');
  const buttons=ui('div',undefined,'chat-tools-actions');
  const choose=action('پیوست فایل متنی'), remove=action('حذف پیوست','link'), markdown=action('دانلود Markdown'), pdf=action('چاپ / ذخیره PDF');
  const input=ui('input');input.type='file';input.hidden=true;input.accept='.txt,.md,.markdown,.csv,.json,.log';
  const info=ui('div',undefined,'chat-tools-status'), note=ui('p',undefined,'subtle'), error=ui('p',undefined,'alert');
  note.setAttribute('role','status');error.setAttribute('role','alert');error.hidden=true;
  const hint=ui('small','PDF: در پنجرهٔ چاپ، مقصد «Save as PDF» را انتخاب کن. خروجی فقط تاریخچهٔ موجود همین گفت‌وگوست.','muted');
  buttons.append(choose,markdown,pdf);info.append(note,remove);panel.append(buttons,input,info,error,hint);
  const consent=mount.querySelector('.consent');mount.insertBefore(panel,consent);

  const dialog=ui('dialog',undefined,'chat-file-dialog'), title=ui('h2','پیش‌نمایش پیوست'), name=ui('p'), content=ui('pre',undefined,'chat-file-preview');
  title.id='chat-file-preview-heading';dialog.setAttribute('aria-labelledby',title.id);
  name.dir='ltr';content.dir='auto';content.tabIndex=0;
  const expl=ui('p','اگر «پیوست به پیام» را بزنی، این متن فقط با ارسال پیام بعدی در همین گفت‌وگو به مدل ایجنت می‌رسد. رمز، کلید API یا اطلاعاتی که اجازهٔ اشتراک‌گذاری‌شان را نداری، نفرست.','muted');
  const footer=ui('div',undefined,'chat-tools-actions'), cancel=action('انصراف'), attach=action('پیوست به پیام','primary');
  footer.append(cancel,attach);dialog.append(title,name,expl,content,footer);document.body.append(dialog);

  function sync() {
    const {agent,runs}=getChat();
    if (!agent||agent.id!==selectedFor) {
      selectedFor=agent?.id??null;revision++;error.hidden=true;pending=null;
      if(dialog.open)dialog.close();
    }
    const selected=attachments.get(selectedFor);
    choose.disabled=!agent;
    note.textContent=selected?'آمادهٔ ارسال با پیام بعدی: '+selected.name:'فایل متنی تا ۱۲ کیلوبایت. پیش از ارسال می‌تونی محتوای فایل رو ببینی.';
    remove.hidden=!selected;
    markdown.disabled=pdf.disabled=!chatExportEntries(runs,selectedFor).length;
  }
  function showError(text) { error.textContent=text;error.hidden=false; }
  choose.addEventListener('click',()=>{input.value='';error.hidden=true;input.click();});
  input.addEventListener('change',async()=>{
    const agentId=getChat().agent?.id, rev=++revision, file=input.files?.[0];
    if(!file||!agentId)return;
    try{
      const data=await readChatAttachment(file);
      if(rev!==revision||getChat().agent?.id!==agentId)return;
      pending={data,agentId};name.textContent=data.name;content.textContent=data.text;
      dialog.showModal();
    }catch(e){if(rev===revision)showError(e.message);}
  });
  cancel.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{pending=null;name.textContent='';content.textContent='';if(!choose.disabled)choose.focus();});
  attach.addEventListener('click',()=>{
    if(pending&&pending.agentId===getChat().agent?.id){
      attachments.set(pending.agentId,pending.data);
      mount.querySelector('#approve')?.removeAttribute('aria-invalid');
      const agree=mount.querySelector('#approve');
      if(agree)agree.checked=false;
    }
    dialog.close();sync();
  });
  remove.addEventListener('click',()=>{attachments.delete(getChat().agent?.id);sync();choose.focus();});
  markdown.addEventListener('click',()=>{const {agent,runs}=getChat();const entries=chatExportEntries(runs,agent?.id);if(entries.length)downloadMarkdown(entries);});
  pdf.addEventListener('click',()=>{const {agent,runs}=getChat();const entries=chatExportEntries(runs,agent?.id);if(entries.length)printChat(entries,agent.name);});
  sync();
  return {
    sync,
    attachmentFor(agentId){return attachments.get(agentId)??null;},
    clearAttachment(agentId,expected){if(attachments.get(agentId)===expected)attachments.delete(agentId);sync();},
  };
}
