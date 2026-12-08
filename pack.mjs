import fs from 'node:fs';
const directory=new URL('./',import.meta.url);
const read=name=>fs.readFileSync(new URL(name,directory),'utf8');
const source=read('server.mjs').replace(/(['"])\.\/(providers|repositories)\.mjs\1/g,(_,quote,name)=>quote+'data:text/javascript;base64,'+Buffer.from(read(name+'.mjs')).toString('base64')+quote);
const client=read('chat-tools.js')+'\n'+read('app.js').replace(/^import \{ createChatTools \} from '\.\/chat-tools\.js';\n/,'');
const font=fs.readFileSync(new URL('fonts/Vazirmatn-Variable.woff2',directory)).toString('base64');
const license='/*\n'+read('fonts/OFL.txt').replaceAll('*/','* /')+'\n*/\n';
const css=license+read('style.css').replace('__VAZIRMATN_WOFF2__',font)+'\n'+read('chat-tools.css');
const parts=[read('index.html'),css,client].map(JSON.stringify);
const startup=`
const deskPort=Number(process.env.AGENT_DESK_PORT??47321);
if(!Number.isInteger(deskPort)||deskPort<0||deskPort>65535)throw Error('Invalid port');
const desk=createDesk({dataDir:process.env.AGENT_DESK_DATA_DIR,html:${parts[0]},css:${parts[1]},js:${parts[2]}});
desk.server.on('error',e=>{console.error(e.message);process.exitCode=1;});
desk.server.listen(deskPort,'127.0.0.1',()=>console.log('Agent Desk: http://127.0.0.1:'+desk.server.address().port));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>desk.close());
`;
fs.writeFileSync(new URL('agent-desk.mjs',directory),source+startup);
