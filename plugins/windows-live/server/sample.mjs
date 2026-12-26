import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {native} from './bridge.mjs';
import {failure,reject} from './policy.mjs';

export const samplePath=edition=>join(native,edition,'WindowsLive.Demo.exe');
// Protocol only for a freshly created sample process, never a user window.
export async function launchSample(bridge,edition,signal){
  if(!['A','B'].includes(edition))reject('SELF_TEST_FAILED');
  const path=samplePath(edition);
  const child=bridge.open(path,['--fixture']);
  const exit=once(child,'close').catch(()=>{});
  const stream=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const kill=()=>child.kill();
  signal?.addEventListener('abort',kill,{once:true});
  async function ask(cmd){
    if(signal?.aborted)reject('CANCELLED');
    const timer=setTimeout(kill,11000);
    try{
      if(cmd)child.stdin.write(cmd+'\n');
      const {value,done}=await stream.next();
      if(done)reject('SELF_TEST_FAILED');
      return JSON.parse(value);
    }finally{clearTimeout(timer)}
  }
  async function close(){
    signal?.removeEventListener('abort',kill);
    const timeout=setTimeout(kill,900);
    try{if(child.exitCode===null)child.stdin.end('close\n');await exit}
    finally{clearTimeout(timeout)}
    return child.exitCode!==null||child.signalCode!==null;
  }
  try{
    const ready=await ask();
    if(ready.foreground||ready.edition!==edition||ready.pid!==child.pid)reject('SELF_TEST_FAILED');
    return {path,pid:child.pid,ready,ask,close};
  }catch{await close();reject(signal?.aborted?'CANCELLED':'SELF_TEST_FAILED')}
}

export async function proof(bridge,call,signal){
  let a,b,id,step='launch',report;
  const check=x=>{if(!x)reject('SELF_TEST_FAILED')};
  const invoke=async(...args)=>{const r=await call(...args);if(!r.ok)reject(r.code);return r;};
  async function lockSample(p,mode){
    const list=await invoke('list_windows',{path:p.path});
    const w=list.windows.find(w=>w.pid===p.pid&&w.hwnd===p.ready.hwnd);
    check(w&&w.path.toLowerCase()===p.path.toLowerCase());
    const locked=await invoke('lock_window',{windowId:w.windowId,mode,...(mode==='write'?{confirmPath:p.path}:{})});
    id=locked.lockId;
    return w;
  }
  async function checkbox(){
    const r=await invoke('find_controls',{lockId:id,text:'显示示例提示',type:'CheckBox',exact:true});
    check(r.matches===1&&!r.paused&&!r.truncated&&r.skippedSensitive>=2);
    return r.controls[0];
  }
  try{
    a=await launchSample(bridge,'A',signal);
    b=await launchSample(bridge,'B',signal);
    check(!a.ready.isChecked&&!b.ready.isChecked);
    step='lockB';
    const wb=await lockSample(b,'write');
    for(const expected of ['on','off']){
      step=expected==='on'?'toggleB':'restoreB';
      const c=await checkbox();
      check(c.toggle!==expected);
      const r=await invoke('invoke',{lockId:id,ref:c.ref,action:'toggle',expected});
      check(r.verified&&r.requested&&r.observed===expected);
      const actual=await b.ask('probe');
      check(actual.isChecked===(expected==='on')&&!actual.foreground);
      check((await a.ask('probe')).toggles===0);
    }
    check((await checkbox()).toggle==='off');
    check((await b.ask('probe')).toggles===2);
    await invoke('unlock',{lockId:id});id=null;
    step='verifyA';
    const wa=await lockSample(a,'read');
    check(wa.title===wb.title&&wa.fileVersion==='1.0.0.0'&&wb.fileVersion==='2.0.0.0');
    check((await checkbox()).toggle==='off'&&(await a.ask('probe')).toggles===0);
    await invoke('unlock',{lockId:id});id=null;
    report={ok:true,sameTitle:true,versions:[wa.fileVersion,wb.fileVersion],locked:'B',toggled:true,
      verified:true,restored:true,aUnchanged:true,sensitiveSkipped:true,focusGuard:'clear'};
  }catch(e){
    report=failure(signal?.aborted?'CANCELLED':e.code||'SELF_TEST_FAILED',{step,verified:false,doNotRetry:true});
  }finally{
    if(id)await call('unlock',{lockId:id}).catch(()=>{});
    const closed=await Promise.all([a,b].filter(Boolean).map(p=>p.close().catch(()=>false)));
    report.closed=closed.every(Boolean);
    if(!report.closed)report=failure('SELF_TEST_FAILED',{step:'cleanup',closed:false});
  }
  return report;
}
