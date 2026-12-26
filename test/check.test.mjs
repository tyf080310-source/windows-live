import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,existsSync,readdirSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {root,source,required,connect} from './client.mjs';
import {validate,tools,REF_MS,WINDOW_MS} from '../plugins/windows-live/server/policy.mjs';
import {makeService} from '../plugins/windows-live/server/tools.mjs';
const exe='D:\\Demo\\ordinary.exe';
const checked=(fn,code)=>assert.throws(fn,e=>e.code===code);
const tmp=join(root,'.build');mkdirSync(tmp,{recursive:true});
function isolated(){return {...process.env,WINDOWS_LIVE_STATE_DIR:mkdtempSync(join(tmp,'test-'))}}
function fixture(){
 const id={hwnd:'0x123',path:exe,pid:9,startedUtc:'2026-01-01T00:00:00Z'};
 const file={path:exe,fileVersion:'1.0.0.0',modifiedUtc:'2026-01-01T00:00:00Z',bytes:50};
 const state={calls:[],time:1000,guard:null,control:'x',protected:false};
 const bridge={
  available:()=>true,close(){},
  async watch(t,fn){state.guard=fn;return {ok:true,guard:'private',focus:'private',dispose(){}}},
  async run(q){
   state.calls.push(q.operation);
   switch(q.operation){
    case 'windows':return {ok:true,windows:[{id,file:{...file,protectedApp:state.protected},title:'safe'}]};
    case 'lock':return {ok:true,file:{...file,modifiedUtc:state.change?'changed':file.modifiedUtc}};
    case 'inspect':return {ok:true,signature:'not-for-export',rows:[
       {index:0,parent:-1,name:'root',depth:0,type:'Window',actions:[]},
       {index:1,parent:0,name:'box',depth:1,type:'CheckBox',actions:['toggle'],enabled:true,toggle:'off'},
       {index:2,parent:0,name:'other',depth:1,type:'Button',actions:['invoke'],enabled:true}]};
    case 'act':return state.result??{ok:true,verified:true,requested:true,code:'VERIFIED',observed:'on',reads:2};
    case 'wait':return {ok:true,matched:false,attempts:1};
    case 'status':return {ok:true,autoSetFocus:false};
   }
   throw Error('unexpected');
  }
 };
 const app=makeService({bridge,now:()=>state.time});
 const call=app.call;
 const list=async()=> (await call('list_windows',{program:'ordinary'})).windows[0];
 const lock=async(mode='write')=>{
   const w=await list();
   const l=await call('lock_window',{windowId:w.windowId,...(mode==='write'?{mode,confirmPath:w.path}:{})});
   assert.ok(l.ok);return l.lockId;
 };
 const ref=async(lockId)=>(await call('inspect',{lockId})).controls[1].ref;
 const toggle=(lockId,ref)=>call('invoke',{lockId,ref,action:'toggle',expected:'on'});
 return {app,call,state,list,lock,ref,toggle};
}

test('tool catalog hides arbitrary execution, forced input and unscoped handles',()=>{
 assert.deepEqual(tools.map(t=>t.name).sort(),[...required].sort());
 for(const t of tools)assert.equal(t.inputSchema.additionalProperties,false);
 for(const name of ['eval','exec','click','send_keys','activate','screenshot','close_window','__proto__','constructor'])checked(()=>validate(name,{}),'UNKNOWN_TOOL');
 for(const p of [{hwnd:'0x123'},{pid:7},{cmd:'run'},{timeoutMs:200},{__proto__:{fake:1}},JSON.parse('{"__proto__":{}}')])checked(()=>validate('status',p),'INVALID_ARGUMENT');
});
test('strict local EXE filters, closed schemas and bounds',()=>{
 assert.equal(validate('list_windows',{program:'自律'}).program,'自律.exe');
 assert.equal(validate('list_windows',{program:'Example.EXE'}).program,'Example.EXE');
 checked(()=>validate('list_windows',{digest:true}),'FILTER_REQUIRED');
 for(const path of ['..\\word.exe','D:\\Data\\..\\app.exe','D:\\App\\paper.exe:raw.exe','\\\\srv\\share\\app.exe','\\\\?\\D:\\f.exe','D:\\NUL.exe','C:\\\\bad.exe','D:\\bad.\\x.exe'])
    checked(()=>validate('list_windows',{path}),'LOCAL_PATH_REQUIRED');
 for(const program of ['*.exe','D:\\app.exe',' folder','a?','/'])checked(()=>validate('list_windows',{program}),'EXE_REQUIRED');
 for(const a of [{maxNodes:999},{maxDepth:0},{timeoutMs:10001},{maxNodes:false},{maxDepth:2.2}])checked(()=>validate('inspect',{lockId:'l',...a}),'INVALID_ARGUMENT');
 checked(()=>validate('list_versions',{program:'x',paths:[]}), 'INVALID_ARGUMENT');
 checked(()=>validate('list_versions',{program:'x',paths:['D:\\demo'],depth:9}), 'INVALID_ARGUMENT');
});
test('non-secret data only, no ambiguous action expectations',()=>{
 const id={lockId:'l',ref:'r'};
 for(const value of ['secret','密码123','123456','OTP Token','-----BEGIN KEY-----','sk-anything','４３２１'])checked(()=>validate('set_value',{...id,value}),'SENSITIVE_INPUT');
 for(const value of ['x\n','\u0000','zero\u200dwidth','\u202eabc','\uD800','a'.repeat(257)])checked(()=>validate('set_value',{...id,value}),'INVALID_ARGUMENT');
 assert.equal(validate('set_value',{...id,value:''}).value,'');
 for(const more of [{action:'toggle'},{action:'toggle',expected:'on',expectName:'X'},{action:'invoke'},{action:'select',expectName:'X'}])
    checked(()=>validate('invoke',{...id,...more}),'EXPECTED_STATE_REQUIRED');
});
test('default read, exact path opt-in, immutable lock scope, protected app',async()=>{
 const {call,list,state,ref,toggle}=fixture();
 const {windowId}=await list();
 assert.equal((await call('lock_window',{windowId,mode:'write'})).code,'CONFIRM_PATH');
 assert.equal((await call('lock_window',{windowId,mode:'write',confirmPath:'D:\\Demo\\other.exe'})).code,'CONFIRM_PATH');
 const l=await call('lock_window',{windowId});assert.equal(l.mode,'read');
 assert.equal((await call('list_windows',{})).code,'TARGET_LOCKED');
 assert.equal((await call('self_test')).code,'TARGET_LOCKED');
 assert.equal((await call('inspect',{lockId:'wrong'})).code,'LOCK_MISMATCH');
 assert.equal((await toggle(l.lockId,await ref(l.lockId))).code,'READ_ONLY');
 await call('unlock',{lockId:l.lockId});
 assert.equal((await call('lock_window',{windowId})).code,'WINDOW_EXPIRED');
 state.protected=true;
 assert.equal((await call('lock_window',{windowId:(await list()).windowId,mode:'write',confirmPath:exe})).code,'APP_READ_ONLY');
 assert.ok(!state.calls.includes('act'));
});
test('expiry, clock reversal and file changes invalidate identity',async()=>{
 const {call,state,list,lock,ref,toggle}=fixture();
 const w=await list();state.time+=WINDOW_MS;
 assert.equal((await call('lock_window',{windowId:w.windowId})).code,'WINDOW_EXPIRED');
 state.change=true;
 assert.equal((await call('lock_window',{windowId:(await list()).windowId})).code,'FILE_CHANGED');
 state.change=false;
 const l=await lock(),c=await ref(l);state.time+=REF_MS;
 assert.equal((await toggle(l,c)).code,'FRESH_INSPECTION_REQUIRED');
 const again=await ref(l);state.time--;
 assert.equal((await toggle(l,again)).code,'FRESH_INSPECTION_REQUIRED');
 assert.ok(!state.calls.includes('act'));
});
test('issued-only, filtered, single-use refs; no provider identity leakage',async()=>{
 const {call,lock,ref,toggle,state}=fixture();
 const lockId=await lock();const first=await ref(lockId);
 const read=await call('find_controls',{lockId,text:'box',exact:true});
 assert.equal(read.matches,1);assert.equal(read.controls[0].parentRef,null);
 assert.doesNotMatch(JSON.stringify(read),/not-for-export|private|other/);
 assert.equal((await toggle(lockId,first)).code,'FRESH_INSPECTION_REQUIRED');
 const filtered=await call('find_controls',{lockId,text:'box',exact:true});
 const forged=filtered.controls[0].ref.replace(/_1$/,'_2');
 assert.equal((await toggle(lockId,forged)).code,'FRESH_INSPECTION_REQUIRED');
 const c=await ref(lockId);await call('wait_for',{lockId,name:'value'});
 assert.equal((await toggle(lockId,c)).code,'FRESH_INSPECTION_REQUIRED');
 const r=await ref(lockId);assert.equal((await toggle(lockId,r)).stage,'verified');
 assert.equal((await toggle(lockId,r)).code,'FRESH_INSPECTION_REQUIRED');
 assert.equal(state.calls.filter(x=>x==='act').length,1);
});
test('persistent guard stops actions across calls',async()=>{
 const {call,lock,ref,toggle,state}=fixture();
 const l=await lock(),r=await ref(l);state.guard('FOCUS_CHANGED');
 assert.equal((await call('status')).lock.paused,'FOCUS_CHANGED');
 assert.equal((await toggle(l,r)).code,'FOCUS_CHANGED');
 assert.equal((await toggle(l,await ref(l))).code,'FOCUS_CHANGED');
 assert.ok(!state.calls.includes('act'));
});
for(const progress of ['dispatching','requested',null]){
 test('uncertain receipt cannot be repeated after unlocking '+progress,async()=>{
  const {call,list,lock,ref,toggle,state}=fixture();
  state.result={ok:false,code:'UIA_TIMEOUT',progress,uncertain:true};
  const lockId=await lock();
  const r=await toggle(lockId,await ref(lockId));
  assert.equal(r.stage,'unconfirmed');assert.ok(r.doNotRetry);assert.equal(r.requested,progress==='requested'?true:null);
  assert.equal((await toggle(lockId,await ref(lockId))).code,'UNCONFIRMED_PREVIOUS');
  await call('unlock',{lockId});
  assert.equal((await call('lock_window',{windowId:(await list()).windowId,mode:'write',confirmPath:exe})).code,'UNCONFIRMED_PREVIOUS');
  assert.equal(state.calls.filter(x=>x==='act').length,1);
 });
}
test('native worker uses an opt-out UIA instance and has no synthetic input path',()=>{
 const content=['Worker','Native','Inventory','Guard','Tree'].map(f=>readFileSync(join(root,'src',f+'.cs'),'utf8')).join('\n');
 assert.doesNotMatch(content,/SetForegroundWindow|SetActiveWindow|SendInput|SendKeys|SetCursorPos|mouse_event|keybd_event|PostMessage|SendMessage|AttachThreadInput|SwitchDesktop|ChangeWindowMessageFilter|ShellExecute|\.SetFocus\(|Clipboard|RunAs|Process\.Start\(/i);
 assert.match(content,/api\.AutoSetFocus=0/);assert.match(content,/if\(API\.AutoSetFocus!=0\)/);
 assert.doesNotMatch(content,/GetRootElement\(|TreeScope\.Descendants|FindAll\(/);
});
test('real MCP response framing, invalid method arguments and minimal metrics',async()=>{
 const env={...isolated(),WINDOWS_LIVE_METRICS:'1'};
 const c=await connect(source,env);
 try{
  assert.equal(c.init.protocolVersion,'2025-11-25');assert.deepEqual(await c.request('ping'),{});
  await assert.rejects(c.request('bad.method'),/32601/);
  assert.equal((await c.call('status',{_private:'DO_NOT_EXPORT'})).code,'INVALID_ARGUMENT');
  assert.equal((await c.call('dispatch')).code,'UNKNOWN_TOOL');
  const result=await c.call('set_value',{lockId:'wrong',ref:'f',value:'secret-DO_NOT_EXPORT'});
  assert.equal(result.requested,false);
  assert.doesNotMatch(JSON.stringify(result),/DO_NOT_EXPORT/);
  const log=readFileSync(join(env.WINDOWS_LIVE_STATE_DIR,'timing.jsonl'),'utf8');
  assert.doesNotMatch(log,/DO_NOT_EXPORT|wrong|ref|exe|[\\/]/iu);
  for(const x of log.trim().split('\n'))assert.deepEqual(Object.keys(JSON.parse(x)).sort(),['ms','status','target']);
  assert.equal(c.errorBytes(),0);
 }finally{await c.close()}
});
test('disk scan respects scope and identifies unknown versions without launching a file',async()=>{
 const env=isolated(),dir=env.WINDOWS_LIVE_STATE_DIR;
 mkdirSync(join(dir,'child'));
 const p=join(dir,'child','unversioned.exe');writeFileSync(p,Buffer.from('inert data'));
 const c=await connect(source,env);
 try{
  const a={program:'unversioned',paths:[dir],digest:true};
  assert.equal((await c.call('list_versions',a)).files.length,0);
  const v=await c.call('list_versions',{...a,depth:1});
  assert.equal(v.files.length,1);assert.equal(v.files[0].fileVersion,'unknown');
  assert.equal(v.files[0].sha256.length,64);assert.equal(v.unknown,1);assert.deepEqual(v.knownVersions,[]);
 }finally{await c.close()}
});
test('Stop and Resume only affect the selected plugin state directory',async()=>{
 const env=isolated(),another=isolated();
 const a=await connect(source,env),b=await connect(source,another);
 const setup=op=>spawnSync(process.execPath,[join(root,'setup.mjs'),op],{env,windowsHide:true,timeout:8000});
 let fresh,last;
 try{
  assert.equal(setup('--stop').status,0);
  await Promise.race([a.end,delay(3500,null,{ref:false}).then(()=>{throw Error('stop failed')})]);
  assert.equal((await b.call('status')).stopped,false);
  fresh=await connect(source,env);
  assert.equal((await fresh.call('status')).stopped,true);
  assert.equal((await fresh.call('list_windows')).code,'STOPPED');
  assert.equal(setup('--resume').status,0);
  await Promise.race([fresh.end,delay(3500,null,{ref:false}).then(()=>{throw Error('resume failed')})]);
  last=await connect(source,env);assert.equal((await last.call('status')).stopped,false);
  assert.ok(!existsSync(join(env.WINDOWS_LIVE_STATE_DIR,'STOP')));
 }finally{await Promise.all([a.close(),b.close(),fresh?.close(),last?.close()]);}
});
