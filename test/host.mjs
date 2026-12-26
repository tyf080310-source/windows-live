// Codex CLI 0.178 app-server integration check. Supply an isolated CODEX_HOME.
// Does not send a model prompt or create a persisted conversation.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {root,required,decode} from './client.mjs';
if(!process.env.CODEX_HOME||!process.env.WINDOWS_LIVE_STATE_DIR)throw Error('Run this diagnostic in an isolated configuration.');
const child=spawn(join(process.env.SystemRoot,'System32/cmd.exe'),['/d','/c','codex.cmd','app-server','--stdio'],
  {windowsHide:true,stdio:['pipe','pipe','ignore'],cwd:root});
const done=once(child,'close');
let seq=0;
const outstanding=new Map();
const post=m=>child.stdin.write(JSON.stringify(m)+'\n');
child.stdin.on('error',()=>{});
const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
lines.on('line',line=>{
  let m;
  try{m=JSON.parse(line)}catch{return}
  if(m.method!==undefined){
    // No approvals or external requests are part of this test.
    if(m.id!==undefined)post({id:m.id,error:{code:-32601,message:'Not available in this test'}});
    return;
  }
  if(outstanding.has(m.id))outstanding.get(m.id)(m);
});
function send(method,params={}){
  return new Promise((resolve,reject)=>{
    const id=++seq;
    const timeout=setTimeout(()=>{outstanding.delete(id);reject(Error('Timed out '+method))},40000);
    outstanding.set(id,m=>{
      outstanding.delete(id);clearTimeout(timeout);
      if(m.error)reject(Error(method+': '+m.error.code));else resolve(m.result);
    });
    post({id,method,params});
  });
}
try{
  const hello=await send('initialize',{clientInfo:{name:'windows-live-verifier',title:'Windows Live verifier',version:'1.0.0'},
    capabilities:{experimentalApi:true,requestAttestation:false}});
  post({method:'initialized',params:{}});
  console.log('Codex initialized',!!hello);
  const session=await send('thread/start',{ephemeral:true,cwd:root});
  const threadId=session.thread.id;
  let server;
  for(let i=0;i<6;i++){
    const r=await send('mcpServerStatus/list',{threadId,serverName:'windows-live',detail:'full'});
    server=r.data.find(s=>s.name==='windows-live');
    if(server?.tools&&Object.keys(server.tools).length)break;
    await delay(600);
  }
  if(!server)throw Error('Windows Live not registered in this isolated host.');
  console.log(JSON.stringify({pluginId:server.pluginId,name:server.name,runtimeStatus:server.runtimeStatus,
    listed:Object.keys(server.tools),discoveryError:!!server.toolsError}));
  assert.deepEqual(Object.keys(server.tools).sort(),[...required].sort());
  const call=async tool=>decode(await send('mcpServer/tool/call',{threadId,server:'windows-live',tool,arguments:{}}));
  const status=await call('status');
  assert.ok(status.ok&&status.plugin==='1.0.0'&&status.autoSetFocus===false);
  console.log(JSON.stringify({codexToolCall:'status',ok:status.ok,plugin:status.plugin,desktop:status.desktopReady,autoSetFocus:status.autoSetFocus}));
  if(process.argv.includes('--self-test')){
    const r=await call('self_test');
    console.log(JSON.stringify({codexToolCall:'self_test',...r}));assert.ok(r.verified&&r.restored&&r.aUnchanged&&r.closed);
  }
}finally{
  child.stdin.end();
  const t=setTimeout(()=>child.kill(),5000);
  try{await done}finally{clearTimeout(t)}
}
