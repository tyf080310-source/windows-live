// A closed read-only workflow. Do not add an action fallback or focus recovery.
import {connect,source} from './client.mjs';
import {sdk} from './sdk.mjs';
import {resolve} from 'node:path';
const args=process.argv.slice(2);
const folder=process.env.WL_TEST_FOLDER?resolve(process.env.WL_TEST_FOLDER):source;
const c=await (args.includes('--sdk')?sdk(folder):connect(folder));
const paths=args.filter(p=>p!=='--sdk');
const names=['专注桌面','AI 防分心','倒计时'];
async function only(name,args={}){
  if(!['status','list_windows','list_versions','lock_window','find_controls','unlock'].includes(name))throw Error('READ_ONLY');
  if(name==='lock_window'&&args.mode!=='read')throw Error('READ_ONLY');
  const r=await c.call(name,args);
  if(!r.ok)throw Error(r.code);
  return r;
}
try{
  const status=await only('status');
  if(status.stopped||!status.desktopReady||status.autoSetFocus!==false)throw Error('NOT_READY');
  const program='自律.exe';
  let disk;
  if(paths.length){
    disk=await only('list_versions',{program,paths,depth:1,digest:true});
    console.log('指定目录内有 '+disk.files.length+' 个同名文件，已知版本 '+disk.knownVersions.length+' 种，不同摘要 '+disk.distinctDigests+' 种，未知版本 '+disk.unknown+' 个。');
    for(const f of disk.files)console.log([f.fileVersion,f.modifiedUtc,f.path,f.sha256||f.digestStatus].join('  '));
    if(disk.skipped||disk.truncated)console.log('存在跳过或截断，本次结果仅代表已核对的文件。');
  }
  const list=await only('list_windows',{program,digest:true});
  console.log('找到 '+list.total+' 扇运行中的《自律》顶层窗口。');
  if(list.truncated)console.log('窗口列表已截断。');
  for(const w of list.windows){
    console.log([w.fileVersion,w.path,'PID '+w.pid,w.hwnd,'启动 '+w.startedUtc,'文件修改 '+w.modifiedUtc,w.sha256||w.digestStatus].join('  '));
    if(w.sha256&&disk){
      const matches=disk.files.filter(f=>f.sha256===w.sha256);
      console.log('与该窗口路径上的文件摘要相同的文件数为 '+matches.length+'。');
    }
    let lockId;
    try{
      const lock=await only('lock_window',{windowId:w.windowId,mode:'read'});
      lockId=lock.lockId;
      if(lock.mode!=='read')throw Error('READ_ONLY');
      for(const text of names){
        const result=await only('find_controls',{lockId,text,exact:true,maxDepth:18,maxNodes:350,timeoutMs:6500});
        const status=result.matches?'可见，类型 '+[...new Set(result.controls.map(c=>c.type))].join('、'):
          result.truncated?'范围截断，无法确认':result.accessibility==='UIA_INSUFFICIENT'?'未公开足够控件，无法确认':'当前可读范围未命中';
        console.log('「'+text+'」'+status);
      }
    }catch(e){
      console.log(e.message==='WINDOW_MINIMIZED'?'WINDOW_MINIMIZED  当前已最小化，未还原窗口，无法确认可见入口。':'无法确认入口，原因 '+e.message);
    }finally{if(lockId)await only('unlock',{lockId})}
  }
}finally{await c.close()}
