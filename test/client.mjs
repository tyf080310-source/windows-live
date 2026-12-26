// Dependency-free MCP client used by the offline installer and regression tests.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
export const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export const source=join(root,'plugins/windows-live');
export const required=['status','list_windows','list_versions','lock_window','inspect','find_controls','invoke','set_value','wait_for','unlock','self_test'];
export function decode(reply){
  assert.equal(reply.content.length,1);
  assert.equal(reply.content[0].type,'text');
  const data=JSON.parse(reply.content[0].text);
  assert.equal(Boolean(reply.isError),!data.ok);
  return data;
}
export async function connect(folder=source,env=process.env){
  const child=spawn(process.execPath,[join(folder,'server/main.mjs')],{cwd:folder,stdio:['pipe','pipe','pipe'],windowsHide:true,env});
  const end=once(child,'close').catch(()=>{});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  const pending=new Map();let seq=0,errorBytes=0;
  child.stderr.on('data',buf=>{errorBytes+=buf.length});
  child.stdin.on('error',()=>{});
  function failAll(code){for(const p of pending.values())p.fail(Error(code));pending.clear();}
  child.on('close',()=>failAll('MCP_EXITED'));
  lines.on('line',line=>{
    let m;
    try{m=JSON.parse(line)}catch{failAll('BAD_FRAME');return}
    const p=pending.get(m.id);
    if(!p||m.jsonrpc!=='2.0'){failAll('BAD_ID');return;}
    pending.delete(m.id);
    if(m.error)p.fail(Error('MCP_ERROR_'+m.error.code));else p.done(m.result);
  });
  const write=m=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
  const notify=(method,params)=>write({method,params});
  function request(method,params={},timeout=48000){
    const id=++seq;
    const promise=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('CLIENT_TIMEOUT'))},timeout);
      pending.set(id,{fail:e=>{clearTimeout(timer);reject(e)},done:r=>{clearTimeout(timer);resolve(r)}});
      write({id,method,params});
    });
    promise.id=id;
    return promise;
  }
  const call=(name,args={})=>request('tools/call',{name,arguments:args}).then(decode);
  async function close(){
    const t=setTimeout(()=>child.kill(),2500);
    try{child.stdin.end();await end;}finally{clearTimeout(t)}
  }
  try{
    const init=await request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'windows-live-check',version:'1.0.0'}});
    assert.equal(init.serverInfo.name,'windows-live');
    notify('notifications/initialized',{});
    const {tools}=await request('tools/list');
    assert.deepEqual(tools.map(x=>x.name).sort(),[...required].sort());
    return {init,tools,call,request,notify,close,child,end,errorBytes:()=>errorBytes};
  }catch(e){await close();throw e}
}
