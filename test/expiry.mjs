// Wall-clock integration test. Allow about 125 s in a stable interactive session.
import {connect,source} from './client.mjs';
import {launchSample} from '../plugins/windows-live/server/sample.mjs';
import {Bridge} from '../plugins/windows-live/server/bridge.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
const folder=process.env.WL_TEST_FOLDER?resolve(process.env.WL_TEST_FOLDER):source;
const native=new Bridge();
let a,b,refError;
const first=await connect(folder),second=await connect(folder);
try{
  a=await launchSample(native,'A');b=await launchSample(native,'B');
  const s=await first.call('status');
  const list=await second.call('list_windows',{path:a.path});
  const wa=list.windows.find(x=>x.pid===a.pid);
  const start=performance.now();
  const wb=(await first.call('list_windows',{path:b.path})).windows.find(x=>x.pid===b.pid);
  const {lockId}=await first.call('lock_window',{windowId:wb.windowId,confirmPath:b.path,mode:'write'});
  const read=await first.call('find_controls',{lockId,type:'CheckBox',text:'显示示例提示',exact:true});
  assert.equal(read.matches,1);
  const refStart=performance.now();
  await delay(s.refTTLms+350);
  // Expected state already off, so even a faulty TTL check should send no action.
  const attempt=await first.call('invoke',{lockId,ref:read.controls[0].ref,action:'toggle',expected:'off'});
  refError=attempt.code;
  console.log(JSON.stringify({refAgeMs:Math.round(performance.now()-refStart),code:refError,requested:attempt.requested}));
  assert.equal((await b.ask('probe')).toggles,0);
  await first.call('unlock',{lockId});
  await delay(Math.max(1,s.windowTTLms+400-(performance.now()-start)));
  const late=await second.call('lock_window',{windowId:wa.windowId});
  console.log(JSON.stringify({windowAgeMs:Math.round(performance.now()-start),code:late.code,stillOpen:(await a.ask('probe')).pid===a.pid}));
  assert.equal(late.code,'WINDOW_EXPIRED');
  assert.equal(refError,'FRESH_INSPECTION_REQUIRED');
}finally{await Promise.all([a?.close(),b?.close(),first.close(),second.close()]);native.close()}
