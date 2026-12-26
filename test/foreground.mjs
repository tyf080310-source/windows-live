// Explicit integration test, separate from self_test and the installed plugin.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {Bridge} from '../plugins/windows-live/server/bridge.mjs';
import {launchSample} from '../plugins/windows-live/server/sample.mjs';
import {root,connect,source} from './client.mjs';
import {sdk} from './sdk.mjs';

const input=join(root,'test','WindowsLive.Input.exe');
const opts=process.argv.slice(2);
const installed=process.env.WL_TEST_FOLDER?resolve(process.env.WL_TEST_FOLDER):source;
async function waitQuiet(){
  const p=spawn(input,[opts.includes('--long-idle')?'--await-idle':'--await-quiet'],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  const done=once(p,'close');
  let s='';p.stdout.on('data',data=>s+=data);
  await done;
  assert.ok(JSON.parse(s).quiet,'No idle period. Leave your current desktop undisturbed.');
}
async function startProbe(){
  // This is the only deliberately visible test application. Normal OS startup.
  const p=spawn(input,['--observe'],{windowsHide:false,stdio:['pipe','pipe','ignore']});
  const done=once(p,'close');
  const lines=createInterface({input:p.stdout})[Symbol.asyncIterator]();
  p.stdin.on('error',()=>{});
  async function command(cmd){
    if(cmd)p.stdin.write(cmd+'\n');
    const timer=setTimeout(()=>p.kill(),6500);
    try{
      const {done,value}=await lines.next();
      if(done)throw Error('INPUT_PROBE_CLOSED');
      return JSON.parse(value);
    }finally{clearTimeout(timer)}
  }
  async function close(){
    p.stdin.end('close\n');
    const t=setTimeout(()=>p.kill(),1600);
    try{await done}finally{clearTimeout(t)}
  }
  try{
    const hello=await command();
    if(!hello.ready)throw Error(hello.userActive?'USER_ACTIVE':'INPUT_NOT_FOREGROUND');
    return {command,close};
  }catch(e){await close();throw e}
}
if(opts.includes('--wait')){
  console.log('Waiting for an idle desktop before opening the input test.');
  await waitQuiet();
}
const samples=new Bridge();
let a,b,probe,lockId,c;
const record={};
const ok=async(n,args={})=>{const r=await c.call(n,args);assert.ok(r.ok,n+' '+r.code);return r;};
try{
  c=await (opts.includes('--sdk')?sdk(installed):connect(installed));
  a=await launchSample(samples,'A');b=await launchSample(samples,'B');
  const x=await ok('list_windows',{program:'WindowsLive.Demo.exe',digest:true});
  const wa=x.windows.find(w=>w.pid===a.pid&&w.hwnd===a.ready.hwnd);
  const wb=x.windows.find(w=>w.pid===b.pid&&w.hwnd===b.ready.hwnd);
  assert.equal(wa.title,wb.title);assert.notEqual(wa.sha256,wb.sha256);
  record.versions=[wa.fileVersion,wb.fileVersion];
  probe=await startProbe();
  assert.ok((await probe.command('start')).started);
  const l=await ok('lock_window',{windowId:wb.windowId,mode:'write',confirmPath:b.path});
  lockId=l.lockId;
  async function checkBox(){
    const tree=await ok('find_controls',{lockId,exact:true,text:'显示示例提示',type:'CheckBox'});
    assert.equal(tree.matches,1);assert.ok(!tree.paused);
    return tree.controls[0];
  }
  const trace=[];
  for(const expected of ['on','off']){
    const cb=await checkBox();
    assert.equal(cb.toggle,expected==='on'?'off':'on');
    const r=await ok('invoke',{lockId,ref:cb.ref,action:'toggle',expected});
    assert.ok(r.requested&&r.verified&&r.reads>=2);
    const direct=await b.ask('probe'),other=await a.ask('probe');
    assert.equal(direct.isChecked,expected==='on');
    assert.equal(other.isChecked,false);assert.equal(other.toggles,0);
    assert.equal(direct.foreground,false);assert.ok(direct.covered);
    trace.push({expected,observed:r.observed,reads:r.reads,bChanges:direct.toggles,aChanges:other.toggles,covered:direct.covered});
  }
  const cb=await checkBox();
  assert.equal(cb.toggle,'off');
  record.actions=trace;
  record.input=await probe.command('finish');
  console.log(JSON.stringify({test:'foreground',...record}));
  const i=record.input;
  assert.ok(i.samples>20&&i.edits>10&&i.length===i.edits&&i.exactText&&i.foreground);
  for(const key of ['foregroundMisses','focusMisses','cursorChanges','deactivations','contentMisses'])assert.equal(i[key],0,key);
  assert.deepEqual(i.cursorStart,i.cursorEnd);
  assert.ok((await probe.command('shift')).shifted);
  await delay(180);
  const result=await c.call('invoke',{lockId,ref:cb.ref,action:'toggle',expected:'on'});
  assert.equal(result.code,'FOCUS_CHANGED');
  assert.equal(result.requested,false);
  const final=await b.ask('probe');
  assert.equal(final.toggles,2);assert.equal(final.isChecked,false);
  console.log(JSON.stringify({test:'focus_change',code:result.code,noDispatch:true,bChanges:final.toggles}));
}catch(error){
  if(probe&&!record.input){
    const input=await probe.command('finish').catch(()=>null);
    const target=await b?.ask('probe').catch(()=>null);
    console.log(JSON.stringify({test:'foreground_interrupted',input,bChanges:target?.toggles,bForeground:target?.foreground}));
  }
  throw error;
}finally{
  await probe?.close().catch(()=>{});
  if(lockId)await c.call('unlock',{lockId}).catch(()=>{});
  await Promise.all([a?.close(),b?.close(),c?.close()]);
  samples.close();
}
