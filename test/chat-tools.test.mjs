import test from 'node:test';
import assert from 'node:assert/strict';
import {readChatAttachment,chatExportEntries,formatChatMarkdown,CHAT_ATTACHMENT_MAX_BYTES} from '../chat-tools.js';

test('chat file preview decodes bounded UTF-8 without changing input',async()=>{
  const text='گزارش فارسی\n{"ready":true}';
  assert.deepEqual(await readChatAttachment(new File([text],'notes.json')),{name:'notes.json',text});
  await assert.rejects(readChatAttachment(new File(['x'.repeat(CHAT_ATTACHMENT_MAX_BYTES+1)],'notes.md')),/۱۲ کیلوبایت/);
  await assert.rejects(readChatAttachment(new File(['   '],'notes.md')),/UTF-8/);
});
test('chat attachments reject executables, path separators, known secret names and binary',async()=>{
  for(const name of ['installer.exe','../notes.txt','credentials.json','.env.txt','api-key.txt'])await assert.rejects(readChatAttachment(new File(['example'],name)),/پسوند/);
  await assert.rejects(readChatAttachment(new File([Uint8Array.of(0xff,0x01)],'notes.txt')),/UTF-8/);
  await assert.rejects(readChatAttachment(new File(['a\0b'],'notes.txt')),/UTF-8/);
});
test('only selected agent and non-deleted parts are exported chronologically',()=>{
  const entries=chatExportEntries([
    {agentId:'a',task:'newest',output:'removed',deletedAnswer:true},
    {agentId:'b',task:'another chat',output:'secret'},
    {agentId:'a',task:'in flight',status:'running'},
    {agentId:'a',task:'deleted',deletedTask:true,output:'first',attachment:{text:'do not export private attachment body'}},
  ],'a');
  assert.deepEqual(entries,[{label:'ایجنت',text:'first'},{label:'شما',text:'newest'}]);
});
test('Markdown fences cannot be closed by pasted HTML, images or nested Markdown',()=>{
  const untrusted='\n```\n![x](https://example.test/a)\n<script></script>';
  assert.ok(formatChatMarkdown([{label:'ایجنت',text:untrusted}]).includes('\n````text\n'+untrusted+'\n````\n'));
});
