// Separate test state prevents Stop from affecting real client sessions.
import {connect,decode,source,root} from './client.mjs';
import {launchSample} from '../plugins/windows-live/server/sample.mjs';
import {Bridge} from '../plugins/windows-live/server/bridge.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
const folder=process.env.WL_TEST_FOLDER?resolve(process.env.WL_TEST_FOLDER):source;
const tmp=join(root,'.build');mkdirSync(tmp,{recursive:true});
const env={...process.env,WINDOWS_LIVE_STATE_DIR:mkdtempSync(join(tmp,'emergency-')),WINDOWS_LIVE_METRICS:'1',WINDOWS_LIVE_BATCH:'1'};
const bridge=new Bridge();
const c=await connect(folder,env);
const entry=cmd=>{
  const r=spawnSync(join(process.env.SystemRoot,'System32/cmd.exe'),['/d','/c',cmd+'.cmd'],{cwd:root,env,windowsHide:true,timeout:6000,encoding:'utf8'});
  assert.equal(r.status,0,'launcher '+cmd);return r;
};
let b,stopped,resumed;
try{
  b=await launchSample(bridge,'B');
  const w=(await c.call('list_windows',{path:b.path})).windows.find(w=>w.pid===b.pid&&w.hwnd===b.ready.hwnd);
  const {lockId}=await c.call('lock_window',{windowId:w.windowId});
  assert.ok(lockId);
  const waiting=c.request('tools/call',{name:'wait_for',arguments:{lockId,name:'不会出现的测试字符串',timeoutMs:9500}});
  await delay(500);
  const ms=performance.now();
  c.notify('notifications/cancelled',{requestId:waiting.id,reason:'local test'});
  const cancelled=decode(await waiting);
  assert.equal(cancelled.code,'CANCELLED');
  const cancellationMs=Math.round(performance.now()-ms);
  assert.ok(cancellationMs<2200);
  const reread=await c.call('find_controls',{lockId,type:'CheckBox',text:'显示示例提示'});
  assert.ok(reread.ok&&reread.matches===1);
  const job=c.call('wait_for',{lockId,name:'仍然没有的标题',timeoutMs:9800}).catch(e=>e.message);
  await delay(500);
  const stopAt=performance.now();
  entry('Stop');
  await Promise.race([c.end,delay(3500,null,{ref:false}).then(()=>{throw Error('MCP did not exit')})]);
  const stopMs=Math.round(performance.now()-stopAt);
  assert.ok(stopMs<3500);
  const ended=await job;
  assert.ok(ended==='MCP_EXITED'||ended.code==='STOPPED');
  stopped=await connect(folder,env);
  assert.equal((await stopped.call('status')).stopped,true);
  assert.equal((await stopped.call('self_test')).code,'STOPPED');
  entry('Resume');
  resumed=await connect(folder,env);
  assert.equal((await resumed.call('status')).stopped,false);
  const p=await b.ask('probe');
  assert.equal(p.toggles,0);assert.equal(p.invocations,0);
  const log=readFileSync(join(env.WINDOWS_LIVE_STATE_DIR,'timing.jsonl'),'utf8');
  const records=log.trim().split('\n').map(JSON.parse);
  for(const row of records)assert.deepEqual(Object.keys(row).sort(),['ms','status','target']);
  for(const piece of [w.title,w.path,w.hwnd,lockId,'不会出现的测试字符串','仍然没有的标题','显示示例提示','WindowsLive.Demo','后台备注'])
    assert.ok(!log.includes(piece));
  console.log(JSON.stringify({cancellationMs,stopMs,readAfterCancel:true,serverExited:true,externalFixtureSurvived:true,
    freshSession:true,metricsRows:records.length,onlyMetricFields:true}));
}finally{
  await b?.close();bridge.close();
  await Promise.all([c.close(),stopped?.close(),resumed?.close()]);
}
