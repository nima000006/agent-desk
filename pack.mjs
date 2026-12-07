import fs from 'node:fs';
const directory=new URL('./',import.meta.url);
const read=name=>fs.readFileSync(new URL(name,directory),'utf8');
const parts=['index.html','style.css','app.js'].map(read).map(JSON.stringify);
const startup=`
const deskPort=Number(process.env.AGENT_DESK_PORT??47321);
if(!Number.isInteger(deskPort)||deskPort<0||deskPort>65535)throw Error('Invalid port');
const desk=createDesk({dataDir:process.env.AGENT_DESK_DATA_DIR,html:${parts[0]},css:${parts[1]},js:${parts[2]}});
desk.server.on('error',e=>{console.error(e.message);process.exitCode=1;});
desk.server.listen(deskPort,'127.0.0.1',()=>console.log('Agent Desk: http://127.0.0.1:'+desk.server.address().port));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>desk.close());
`;
fs.writeFileSync(new URL('agent-desk.mjs',directory),read('server.mjs')+startup);
