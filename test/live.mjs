// Integration tests hit real WPF/UIA windows through an MCP stdio transport.
// They never lock or write to an existing user application.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Bridge} from '../plugins/windows-live/server/bridge.mjs';
import {launchSample} from '../plugins/windows-live/server/sample.mjs';
import {connect,source} from './client.mjs';
import {sdk} from './sdk.mjs';

const folder=process.env.WL_TEST_FOLDER?resolve(process.env.WL_TEST_FOLDER):source;
const useSDK=process.argv.includes('--sdk');
const suites=process.argv.filter(x=>x.startsWith('--suite=')).map(x=>x.slice(8));
const run=s=>!suites.length||suites.includes(s);
const log=(test,details={})=>console.log(JSON.stringify({test,...details}));
const samples=new Bridge();
const client=await (useSDK?sdk(folder):connect(folder));
let a,b,lockId;
const call=client.call;
async function ok(n,args={}){
  const r=await call(n,args);
  assert.ok(r.ok,n+' '+r.code);return r;
}
async function refused(n,args,codes){
  const r=await call(n,args);
  assert.equal(r.ok,false,n+' should be blocked');
  assert.ok([codes].flat().includes(r.code),n+' unexpected '+r.code);
  return r;
}
async function findWindow(p){
  const data=await ok('list_windows',{path:p.path});
  const w=data.windows.find(w=>w.pid===p.pid&&w.hwnd===p.ready.hwnd);
  assert.ok(w);return w;
}
async function lock(p,mode='write',existing){
  const w=existing??await findWindow(p);
  assert.equal(p.pid,w.pid);
  const r=await ok('lock_window',{windowId:w.windowId,...(mode==='write'?{mode,confirmPath:p.path}:{})});
  assert.equal(r.mode,mode);
  lockId=r.lockId;return w;
}
async function release(){
  if(!lockId)return;
  await ok('unlock',{lockId});lockId=null;
}
async function newB(){
  await release();
  await b?.close();
  b=await launchSample(samples,'B');return b;
}
const inspect=(args={})=>ok('inspect',{lockId,...args});
const target=(tree,name,type)=>{
  const m=tree.controls.filter(r=>r.name===name&&r.type===type);
  assert.equal(m.length,1,'unique '+name+' '+type);return m[0];
};
const choose=async(name,type)=>target(await ok('find_controls',{lockId,text:name,exact:true,type}),name,type);
const check=()=>choose('显示示例提示','CheckBox');
const button=name=>choose(name,'Button');
const toggle=(c,expected)=>({lockId,ref:c.ref,action:'toggle',expected});
const invoke=(c,expectName)=>({lockId,ref:c.ref,action:'invoke',expectName});
const assertClean=async()=>{
  const p=await a.ask('probe');
  assert.equal(p.toggles,0);assert.equal(p.isChecked,false);assert.equal(p.manual,0);
  assert.equal(p.invocations,0);assert.equal(p.emptyNote,true);assert.equal(p.selected,0);
};
try{
  const s=await ok('status');
  assert.equal(s.autoSetFocus,false);assert.equal(s.stopped,false);assert.equal(s.defaultMode,'read');
  log('initialize_and_list',{client:useSDK?'MCP SDK':'stdio',tools:client.tools.length,version:s.plugin});
  a=await launchSample(samples,'A');b=await launchSample(samples,'B');
  if(run('actions')){
    const minimal=await ok('list_windows');
    assert.ok(minimal.programs.every(x=>Object.keys(x).sort().join()==='program,windows'));
    const list=await ok('list_windows',{program:'WindowsLive.Demo',digest:true});
    const x=list.windows.find(w=>w.pid===a.pid),y=list.windows.find(w=>w.pid===b.pid);
    assert.ok(x&&y&&x.hwnd!==y.hwnd&&x.path!==y.path&&x.title===y.title&&x.startedUtc&&y.startedUtc);
    assert.ok(list.repeatedTitles.includes(x.title));
    assert.deepEqual([x.fileVersion,y.fileVersion],['1.0.0.0','2.0.0.0']);
    assert.ok(x.sha256!==y.sha256&&x.sha256.length===64&&y.sha256.length===64);
    await refused('lock_window',{windowId:y.windowId,mode:'write',confirmPath:a.path},'CONFIRM_PATH');
    await lock(b,'write',y);
    await refused('lock_window',{windowId:x.windowId},'TARGET_LOCKED');
    await refused('inspect',{lockId:'foreign'},'LOCK_MISMATCH');
    await refused('unlock',{lockId:'foreign'},'LOCK_MISMATCH');
    const before=await inspect();
    assert.ok(!before.truncated&&!before.weakIdentity&&before.skippedSensitive>=2);
    assert.ok(before.controls.some(r=>r.depth===2&&r.parentRef));
    assert.ok(!/masked-fixture|DoNotExposePassBox|一次性验证码|otp-fixture|verificationCode/iu.test(JSON.stringify(before)));
    const cb=target(before,'显示示例提示','CheckBox');
    assert.equal(cb.toggle,'off');
    const trace=[];
    for(const expected of ['on','off']){
      const c=expected==='on'?cb:await check();
      const r=await ok('invoke',toggle(c,expected));
      assert.ok(r.requested&&r.verified&&r.reads>=2);
      assert.equal(r.observed,expected);
      await refused('invoke',toggle(c,expected),'FRESH_INSPECTION_REQUIRED');
      const p=await b.ask('probe');
      assert.equal(p.isChecked,expected==='on');
      assert.equal(p.toggles,expected==='on'?1:2);
      assert.ok(!p.foreground&&p.covered);
      const polled=await ok('wait_for',{lockId,name:'显示示例提示',type:'CheckBox',state:expected});
      assert.equal(polled.matched,true);
      await assertClean();
      trace.push({expected,observed:r.observed,reads:r.reads,bChanges:p.toggles,aChanges:0,covered:p.covered});
    }
    const noChange=await ok('invoke',toggle(await check(),'off'));
    assert.ok(noChange.verified&&!noChange.requested);assert.equal(noChange.stage,'already_matched');
    assert.equal((await b.ask('probe')).toggles,2);
    log('same_title_restore',{trace,skippedSensitive:before.skippedSensitive,examined:before.examined,duplicateDispatch:false});
    await release();
    await lock(a,'read');
    const ca=await check();
    assert.equal(ca.toggle,'off');
    await refused('invoke',toggle(ca,'on'),'READ_ONLY');
    await assertClean();await release();
    log('read_only_lock',{aUnchanged:true});
  }
  if(run('patterns')){
    await lock(b);
    for(const value of ['后台备注','']){
      const c=await choose('普通备注','Edit');
      const r=await ok('set_value',{lockId,ref:c.ref,value});
      assert.ok(r.requested&&r.verified);assert.equal(r.observed,'value_matches');
      assert.ok(!JSON.stringify(r).includes('后台备注'));
      const direct=await b.ask('probe');assert.equal(value?direct.matchesExample:direct.emptyNote,true);
      assert.ok(!JSON.stringify(await inspect()).includes('后台备注'));
    }
    for(const [label,index] of [['样式二',1],['样式一',0]]){
      const c=await choose(label,'ListItem');
      const r=await ok('invoke',{lockId,ref:c.ref,action:'select'});
      assert.ok(r.verified&&r.requested);
      assert.equal((await b.ask('probe')).selected,index);
    }
    await refused('invoke',invoke(await button('生成预览'),'等待预览'),'EXPECTATION_NOT_NEW');
    const btn=await ok('invoke',invoke(await button('生成预览'),'预览已生成'));
    assert.equal(btn.observed,'new_label_visible');
    assert.equal((await b.ask('probe')).invocations,1);
    const pending=await ok('invoke',invoke(await button('延迟预览'),'延迟完成'));
    assert.ok(pending.verified&&pending.requested);
    const wait=await ok('wait_for',{lockId,name:'不可能的标题',timeoutMs:2200});
    assert.equal(wait.matched,false);
    await assertClean();
    log('value_selection_invoke_wait',{valueRestored:true,selectionRestored:true,invokeVerified:btn.verified,delayedReads:pending.reads,missingMatched:wait.matched});
    await release();
  }
  if(run('stale')){
    await lock(b);
    const old=await check();await button('生成预览');
    await refused('invoke',toggle(old,'on'),'FRESH_INSPECTION_REQUIRED');
    const short=await inspect({maxNodes:4});
    assert.ok(short.truncated);assert.ok(short.examined<=4);
    await refused('invoke',toggle(target(short,'显示示例提示','CheckBox'),'on'),'TREE_TRUNCATED');
    const shallow=await inspect({maxDepth:1});assert.ok(shallow.truncated&&shallow.controls.every(c=>c.depth<=1));
    const manual=await choose('仅鼠标区域','Text');
    assert.deepEqual(manual.actions,[]);
    await refused('invoke',invoke(manual,'不应触发'),'NO_BACKGROUND_PATTERN');
    await refused('invoke',invoke(await button('已禁用'),'不应触发'),'CONTROL_DISABLED');
    const before=await b.ask('probe');
    const c=await check();
    await b.ask('replace');
    await refused('invoke',toggle(c,'on'),'TREE_CHANGED');
    const d=await check();await b.ask('mutate');
    await refused('invoke',toggle(d,'on'),'TREE_CHANGED');
    const after=await b.ask('probe');
    assert.equal(after.toggles,before.toggles);assert.equal(after.manual,0);assert.equal(after.disabled,0);
    log('stale_and_unsupported',{short:short.examined,depthLimited:true,replaced:true,mutated:true,manualActions:after.manual,disabledActions:after.disabled});
    await release();
  }
  if(run('modal')){
    await lock(b);
    const c=await check(),before=await b.ask('probe');
    assert.ok((await b.ask('modal')).modal);await delay(220);
    const blocked=await refused('invoke',toggle(c,'on'),'MODAL_BLOCKED');
    assert.equal(blocked.requested,false);
    const p=await inspect();assert.ok(p.modal);await release();
    const w=await findWindow(b);
    await refused('lock_window',{windowId:w.windowId,mode:'write',confirmPath:b.path},'MODAL_BLOCKED');
    const after=await b.ask('dismiss');assert.equal(after.toggles,before.toggles);
    log('modal_before',{code:blocked.code,requested:false});
    await lock(b);
    const open=await button('打开确认');
    const r=await refused('invoke',invoke(open,'待用户确认'),['MODAL_BLOCKED','GUARD_TRIPPED','GUARD_LOST']);
    assert.ok(r.doNotRetry&&r.stage==='unconfirmed'&&!r.verified);
    assert.ok((await b.ask('probe')).modal);await b.ask('dismiss');await release();
    log('modal_after',{code:r.code,stage:r.stage,requested:r.requested});
    await newB();
  }
  if(run('restart')){
    await lock(b);
    const stale=await check();const pid=b.pid;
    await b.close();b=await launchSample(samples,'B');
    assert.notEqual(b.pid,pid);
    await refused('invoke',toggle(stale,'on'),'WINDOW_CHANGED');
    await refused('inspect',{lockId},'WINDOW_CHANGED');
    assert.equal((await b.ask('probe')).toggles,0);
    await release();
    await lock(b);
    const cb=await check();
    const mini=await b.ask('minimize');assert.ok(mini.minimized);
    await delay(250);
    const result=await refused('inspect',{lockId},['WINDOW_MINIMIZED','WINDOW_HIDDEN']);
    const denied=await refused('invoke',toggle(cb,'on'),['WINDOW_MINIMIZED','WINDOW_HIDDEN']);
    const current=await b.ask('probe');assert.equal(current.toggles,0);assert.ok(current.minimized);
    log('restart_minimize',{pidChanged:true,oldRefBlocked:true,read:result.code,write:denied.code,stillMinimized:current.minimized});
    await newB();
  }
  if(run('uncertain')){
    await lock(b);
    const c=await button('无回显');
    const r=await refused('invoke',invoke(c,'永不出现'),['EXPECTATION_NOT_OBSERVED','UIA_TIMEOUT']);
    assert.ok(r.doNotRetry&&r.requested&&r.stage==='unconfirmed'&&!r.verified);
    const fresh=await button('无回显');
    await refused('invoke',invoke(fresh,'永不出现'),'UNCONFIRMED_PREVIOUS');
    assert.equal((await b.ask('probe')).noops,1);
    await release();
    const w=await findWindow(b);
    await refused('lock_window',{windowId:w.windowId,mode:'write',confirmPath:b.path},'UNCONFIRMED_PREVIOUS');
    log('unconfirmed',{code:r.code,stage:r.stage,requested:r.requested,dispatchCount:1,blockedAfterRelock:true});
    await newB();
  }
  if(run('timeout')){
    await lock(b);
    const slow=await button('慢回显');
    const t=await refused('invoke',{...invoke(slow,'慢操作结束'),timeoutMs:1900},'UIA_TIMEOUT');
    assert.ok(t.stage==='unconfirmed'&&t.doNotRetry);
    assert.equal((await b.ask('probe')).noops,1);
    log('timeout_after_dispatch',{stage:t.stage,requested:t.requested,dispatchCount:1,code:t.code});
    await newB();
  }
  if(run('hang')){
    await lock(b,'read');
    await inspect();
    assert.ok((await b.ask('hang')).hung);
    const t=performance.now();
    const job=call('inspect',{lockId,timeoutMs:1300});
    await delay(100);
    const ping=useSDK?await client.ping():await client.request('ping');
    const pingMs=Math.round(performance.now()-t);
    assert.ok(pingMs<1150);assert.ok(ping);
    await refused('inspect',{lockId},'BUSY');
    const status=await ok('status');
    const hung=await job;
    const elapsed=Math.round(performance.now()-t);
    assert.equal(hung.code,'UIA_TIMEOUT');assert.ok(elapsed<3600);
    await release();
    await lock(a,'read');
    assert.equal((await check()).toggle,'off');
    await release();
    log('hung_window',{code:hung.code,elapsedMs:elapsed,pingMs,status:status.ok,recoveredOnA:true});
  }
  await assertClean();
  log('completed',{aUnchanged:true});
}finally{
  await release().catch(()=>{});
  await Promise.all([a?.close(),b?.close(),client.close()]);
  samples.close();
}
