import {Bridge, metric, token} from './bridge.mjs';
import {failure,reject,validate,VERSION,WINDOW_MS,REF_MS,writes} from './policy.mjs';
import {proof} from './sample.mjs';
export {tools} from './policy.mjs';

function publicFile({path,fileVersion,modifiedUtc,sha256,digestStatus,bytes}){
  return {path,fileVersion,modifiedUtc,bytes,digestStatus,...(sha256?{sha256}:{})};
}
function sameFile(a,b){
  return a.path.toLowerCase()===b.path.toLowerCase()&&a.modifiedUtc===b.modifiedUtc&&a.bytes===b.bytes
    &&a.fileVersion===b.fileVersion&&(!a.sha256||a.sha256===b.sha256);
}
const identityKey=id=>JSON.stringify([id.pid,id.startedUtc,id.hwnd,id.path.toLowerCase()]);
const expired=(x,ms,now)=>now()-x.since>=ms||now()<x.since;
const blocked=code=>failure(code,{stage:'blocked',requested:false,verified:false});
const statusOf=result=>result.code??(result.ok?'OK':'SERVER_ERROR');
const pauseCodes=new Set(['FOCUS_CHANGED','FOCUS_UNAVAILABLE','GUARD_TRIPPED','GUARD_LOST','WINDOW_CHANGED','WINDOW_HIDDEN',
  'WINDOW_MINIMIZED','MODAL_BLOCKED','DESKTOP_UNAVAILABLE','PROTECTED_WINDOW','ACCESS_DENIED','WINDOW_HUNG','TARGET_FOREGROUND',
  'WRITE_LEASE_EXPIRED','NO_FOCUS_OPT_OUT','FILE_CHANGED']);
const publicWindow=(w,windowId)=>({
  windowId,program:w.id.path.split('\\').at(-1),title:w.title,pid:w.id.pid,startedUtc:w.id.startedUtc,hwnd:w.id.hwnd,
  ...publicFile(w.file),minimized:w.minimized,blockedByPopup:w.blockedByPopup,
  readOnly:w.file.protectedApp||w.owned||w.elevatedOrUnknown,
  ...(w.elevatedOrUnknown?{limitation:'ACCESS_DENIED'}:w.file.protectedApp?{limitation:'APP_READ_ONLY'}:w.owned?{limitation:'OWNED_WINDOW'}:{})
});
function publicCode(err){return /^[A-Z_]{3,48}$/.test(err?.code??'')?err.code:'SERVER_ERROR';}

export function makeService({bridge=new Bridge(),now=Date.now}={}){
  const windows=new Map(),uncertain=new Set();
  let lock=null,snapshot=null,busy=false,closing=false;
  const info=()=>lock?{lockId:lock.lockId,mode:lock.mode,paused:lock.paused||null}:null;
  function clearLock(){
    const old=lock;lock=null;snapshot=null;windows.clear();
    old?.guard?.dispose();
  }
  function pause(target,code){
    if(target.mode!=='write'||target!==lock)return;
    target.paused??=code;
    snapshot=null;
    if(target.inflight&&!target.inflight.signal.aborted)target.inflight.abort(target.paused);
    target.guard?.dispose();
  }
  async function readNative(payload,timeout,signal){
    const r=await bridge.run(payload,timeout,signal);
    if(!r.ok){
      if(lock&&pauseCodes.has(r.code))pause(lock,r.code);
      reject(r.code);
    }
    return r;
  }
  async function perform(name,a,signal){
    if(name==='status'){
      if(closing||!bridge.available())return {ok:true,plugin:VERSION,stopped:true,lock:null};
      const r=await readNative({operation:'status'},3500,signal);
      return {ok:true,plugin:VERSION,worker:r.worker,uia:r.uia,autoSetFocus:r.autoSetFocus,desktopReady:r.desktopReady,
        foregroundAvailable:r.foregroundAvailable,elevated:r.elevated,stopped:false,busy,lock:info(),defaultMode:'read',
        refTTLms:REF_MS,windowTTLms:WINDOW_MS,metrics:process.env.WINDOWS_LIVE_METRICS==='1'};
    }
    if(closing||!bridge.available())reject('STOPPED');
    if(signal?.aborted)reject('CANCELLED');
    if(lock&&['list_windows','list_versions','lock_window','self_test'].includes(name))reject('TARGET_LOCKED');
    if(name==='self_test'){
      const ready=await readNative({operation:'status'},3500,signal);
      if(!ready.desktopReady)reject('DESKTOP_UNAVAILABLE');
      if(!ready.foregroundAvailable)reject('FOCUS_UNAVAILABLE');
      if(ready.elevated)reject('ELEVATED_SERVER');
      if(ready.autoSetFocus!==false)reject('NO_FOCUS_OPT_OUT');
      try{
        return await proof(bridge,async(n,args={})=>perform(n,validate(n,args),signal),signal);
      }finally{clearLock();}
    }
    if(name==='list_versions'){
      const r=await readNative({operation:'versions',...a},a.digest?12000:5000,signal);
      const files=r.files.map(publicFile);
      const versions=[...new Set(files.map(x=>x.fileVersion).filter(v=>v!=='unknown'))];
      return {ok:true,files,knownVersions:versions,unknown:files.filter(x=>x.fileVersion==='unknown').length,
        distinctDigests:a.digest?new Set(files.map(x=>x.sha256).filter(Boolean)).size:undefined,
        skipped:r.skipped,truncated:r.truncated,scope:'specified_disk_paths_only'};
    }
    if(name==='list_windows'){
      const r=await readNative({operation:'windows',...a},a.digest?12000:5000,signal);
      if(r.minimal)return {ok:true,programs:r.programs,truncated:r.truncated,filterRequiredForDetails:true};
      for(const [id,x] of windows)if(expired(x,WINDOW_MS,now))windows.delete(id);
      const visible=r.windows.map(w=>{
        const windowId=token('w_');
        if(windows.size>=200)windows.delete(windows.keys().next().value);
        windows.set(windowId,{...w,since:now()});
        return publicWindow(w,windowId);
      });
      return {ok:true,windows:visible,total:visible.length,truncated:r.truncated,scope:'running_top_level_windows',
        repeatedTitles:[...new Set(visible.filter((w,i)=>visible.some((v,j)=>i!==j&&w.title===v.title)).map(w=>w.title))],
        chooseBy:'pid + startedUtc + hwnd + path; compare fileVersion, modifiedUtc and optional sha256'};
    }
    if(name==='lock_window'){
      const w=windows.get(a.windowId);
      if(!w||expired(w,WINDOW_MS,now))reject('WINDOW_EXPIRED');
      const mode=a.mode??'read';
      const key=identityKey(w.id);
      if(mode==='write'){
        if(a.confirmPath.toLowerCase()!==w.id.path.toLowerCase())reject('CONFIRM_PATH');
        if(uncertain.has(key))reject('UNCONFIRMED_PREVIOUS');
        const limitation=publicWindow(w,a.windowId).limitation;
        if(limitation)reject(limitation);
      }
      const live=await readNative({operation:'lock',target:w.id,digest:!!w.file.sha256},6000,signal);
      if(!sameFile(w.file,live.file))reject('FILE_CHANGED');
      if(mode==='write'&&live.file.protectedApp)reject('APP_READ_ONLY');
      const pending={lockId:token('l_'),mode,key,target:w.id,anon:token().slice(0,8),paused:null,guard:null,inflight:null};
      if(mode==='write'){
        if(live.minimized)reject('WINDOW_MINIMIZED');
        if(live.modal)reject('MODAL_BLOCKED');
        const guard=await bridge.watch(w.id,code=>{
          if(lock===pending)pause(pending,code);else pending.paused=code;
        },signal);
        if(!guard.ok)reject(guard.code);
        if(pending.paused||signal?.aborted||closing){guard.dispose();reject(pending.paused||'CANCELLED');}
        pending.guard=guard;
      }
      lock=pending;windows.clear();snapshot=null;
      return {ok:true,...info(),target:publicWindow({...w,minimized:live.minimized,blockedByPopup:live.modal},a.windowId),
        ...(mode==='write'?{writeLeaseMs:300000,autoFocus:false}:{})};
    }
    if(!lock)reject('LOCK_REQUIRED');
    if(lock.lockId!==a.lockId)reject('LOCK_MISMATCH');
    const held=lock, saved=snapshot; snapshot=null;
    if(name==='unlock'){
      clearLock();return {ok:true,unlocked:true};
    }
    const limits={maxDepth:a.maxDepth??10,maxNodes:a.maxNodes??180};
    const timeout=a.timeoutMs??5000;
    const base={target:held.target,...limits};
    if(name==='wait_for'){
      const r=await readNative({...base,operation:'wait',expectName:a.name,type:a.type,state:a.state,waitMs:Math.max(50,timeout-550)},timeout,signal);
      return {ok:true,matched:r.matched,attempts:r.attempts,truncated:r.truncated,paused:held.paused};
    }
    if(name==='inspect'||name==='find_controls'){
      const r=await readNative({...base,operation:'inspect'},timeout,signal);
      if(r.modal)pause(held,'MODAL_BLOCKED');
      const selected=r.rows.filter(row=>name==='inspect'||((!a.type||row.type===a.type)&&
        (a.exact?row.name===a.text:row.name.toLowerCase().includes(a.text.toLowerCase()))));
      const nonce=token('r_'),refs=new Map(),indexes=new Set(selected.map(row=>row.index));
      const controls=selected.map(row=>{
        const {index,parent,...rest}=row;
        for(const k of ['selected','reason','toggle'])if(rest[k]==null)delete rest[k];
        const ref=nonce+'_'+index;
        refs.set(ref,index);
        return {ref,parentRef:indexes.has(parent)?nonce+'_'+parent:null,...rest};
      });
      if(held.mode==='write'&&!held.paused)
        snapshot={since:now(),refs,signature:r.signature,limits,truncated:r.truncated,weakIdentity:r.weakIdentity};
      return {ok:true,lockId:held.lockId,mode:held.mode,paused:held.paused,modal:r.modal,accessibility:r.accessibility,
        examined:r.examined,truncated:r.truncated,skippedSensitive:r.skippedSensitive,weakIdentity:r.weakIdentity,
        ...(name==='find_controls'?{matches:controls.length}:{}),controls,refTTLms:REF_MS};
    }
    if(!writes.has(name))reject('UNKNOWN_TOOL');
    if(held.mode!=='write')reject('READ_ONLY');
    if(held.paused)reject(held.paused);
    if(!saved||!saved.refs.has(a.ref)||expired(saved,REF_MS,now))reject('FRESH_INSPECTION_REQUIRED');
    if(saved.truncated)reject('TREE_TRUNCATED');
    if(saved.weakIdentity)reject('INSUFFICIENT_IDENTITY');
    if(!held.guard)reject('GUARD_LOST');
    const cancel=new AbortController();
    held.inflight=cancel;
    const action=name==='set_value'?'set_value':a.action;
    let r;
    try{
      r=await bridge.run({operation:'act',target:held.target,guard:held.guard.guard,focus:held.guard.focus,
        ...saved.limits,signature:saved.signature,index:saved.refs.get(a.ref),action,state:a.expected,
        value:a.value,expectName:a.expectName},timeout,signal?AbortSignal.any([signal,cancel.signal]):cancel.signal);
    }finally{held.inflight=null;}
    const code=held.paused||r.code||'WORKER_FAILED';
    if(r.ok&&r.verified&&!held.paused){
      return {ok:true,stage:r.requested?'verified':'already_matched',code:r.code,requested:r.requested,
        verified:true,observed:r.observed,reads:r.reads??1,autoSetFocus:false};
    }
    if(pauseCodes.has(code))pause(held,code);
    if(r.progress||r.uncertain||r.requested){
      uncertain.add(held.key);
      pause(held,'UNCONFIRMED_PREVIOUS');
      return failure(code,{stage:'unconfirmed',requested:r.progress==='requested'||r.requested===true?true:null,
        verified:false,mayHaveRun:true,doNotRetry:true,paused:held.paused});
    }
    return blocked(code);
  }
  async function call(name,args={},signal){
    const start=performance.now();
    let result,active=false;
    try{
      const a=validate(name,args);
      if(name!=='status'){
        if(busy)reject('BUSY');
        busy=active=true;
      }
      result=await perform(name,a,signal);
    }catch(e){
      let code=publicCode(e);
      result=writes.has(name)?blocked(code):failure(code);
    }finally{
      if(active)busy=false;
    }
    metric(start,statusOf(result),lock?.anon);
    return result;
  }
  return {call,available:()=>bridge.available(),close(){closing=true;clearLock();bridge.close();}};
}
