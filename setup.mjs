// Current user only. Codex manages its own cache. This tool never edits config.toml.
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs';
import {join,relative,resolve,dirname} from 'node:path';
import {root,source,connect} from './test/client.mjs';
import {changeStop,stopped} from './plugins/windows-live/server/bridge.mjs';
const name='windows-live',market='local-windows-tools',id=name+'@'+market;
const flags=process.argv.slice(2);
const report={registered:false};
process.chdir(root);
function fail(code){throw new Error(code)}
function cli(args){
  // All arguments are fixed tokens, never window text, paths or user input.
  const cmdPath=process.env.PATH?.split(';').map(s=>join(s.replaceAll('"',''),'codex.cmd')).find(p=>existsSync(p));
  const command=cmdPath?join(process.env.SystemRoot,'System32/cmd.exe'):'codex.exe';
  const run=spawnSync(command,cmdPath?['/d','/c','codex.cmd',...args,'--json']:[...args,'--json'],
    {cwd:root,encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:16e6});
  if(run.status!==0)fail(run.error?.code==='ENOENT'||run.status===9009?'CODEX_CLI_REQUIRED':/denied|拒绝|os error 5/iu.test(run.stderr||'')?'CONFIG_ACCESS_DENIED':'CODEX_CLI_ERROR');
  try{return JSON.parse(run.stdout)}catch{fail('CODEX_INVALID_RESPONSE')}
}
function same(a,b){
  try{return realpathSync.native(a).toLowerCase()===realpathSync.native(b).toLowerCase()}catch{return false}
}
function marketplace(){
  const previous=cli(['plugin','marketplace','list']).marketplaces.find(x=>x.name===market);
  if(previous&&!same(previous.root,root))fail('MARKETPLACE_NAME_CONFLICT');
  return previous;
}
const list=()=>cli(['mcp','list']).filter(s=>s.name===name);
function installed(){
  const entries=cli(['plugin','list','-m',market]).installed;
  const item=entries.find(x=>x.pluginId===id);
  if(item&&!same(item.source?.path,source))fail('PLUGIN_NAME_CONFLICT');
  return item;
}
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
function verifyInstallation(cached){
  const servers=list();
  if(servers.length!==1||!servers[0].enabled)fail('MCP_NOT_ENABLED');
  const transport=servers[0].transport;
  if(transport.type!=='stdio'||transport.command!=='node'||transport.args?.length!==1)fail('MCP_NAME_CONFLICT');
  const folder=cached??dirname(dirname(transport.args[0]));
  if(!same(transport.args[0],join(folder,'server/main.mjs'))||!same(transport.cwd,folder))fail('MCP_ENTRY_MISMATCH');
  const files=dir=>readdirSync(dir,{recursive:true,withFileTypes:true}).map(d=>{
    if(d.isSymbolicLink())fail('UNEXPECTED_LINK');
    return d.isFile()?relative(dir,join(d.parentPath,d.name)):null;
  }).filter(Boolean).sort();
  const expected=files(source);
  if(JSON.stringify(expected)!==JSON.stringify(files(folder))||expected.some(f=>hash(join(source,f))!==hash(join(folder,f))))fail('CACHE_CONTENT_MISMATCH');
  return folder;
}
function install(){
  const existing=marketplace();
  const active=existing&&installed();
  if(active){
    if(!active.enabled)fail('PLUGIN_DISABLED');
    const found=verifyInstallation();
    report.registered=true;
    return found;
  }
  if(list().length)fail('MCP_NAME_CONFLICT');
  let added=false,created=false;
  try{
    if(!existing){
      const result=cli(['plugin','marketplace','add','.']);
      if(result.marketplaceName!==market||!same(result.installedRoot,root))fail('MARKETPLACE_ADD_FAILED');
      added=!result.alreadyAdded;
    }
    const p=cli(['plugin','add',id]);
    if(!p.installedPath||p.pluginId!==id)fail('PLUGIN_ADD_FAILED');
    created=true;
    const folder=verifyInstallation(p.installedPath);
    report.registered=true;
    return folder;
  }catch(e){
    // Roll back only the exact additions made by this invocation.
    try{
      if(created&&marketplace()&&installed())cli(['plugin','remove',id]);
      if(added&&marketplace()&&!installed())cli(['plugin','marketplace','remove',market]);
      report.registrationRolledBack=true;
    }catch{report.registrationRolledBack=false;}
    throw e;
  }
}
function uninstall(){
  if(!marketplace()){
    if(list().length)fail('MCP_NAME_CONFLICT');
    console.log('此来源尚未注册，未改动其他来源。');return;
  }
  const installedHere=installed();
  if(installedHere){
    changeStop(stopped());
    const r=cli(['plugin','remove',id]);
    if(r.pluginId!==id||installed())fail('REMOVE_FAILED');
  }
  if(cli(['plugin','list','-m',market]).installed.length===0)
    cli(['plugin','marketplace','remove',market]);
  console.log('Windows Live 已从当前 Codex 配置卸载。保留源码和其他插件。');
}
async function check(folder){
  const c=await connect(folder);
  try{
    report.initialized=true;report.toolCount=c.tools.length;
    const s=await c.call('status');
    if(!s.ok)fail(s.code);
    if(s.stopped)fail('STOPPED');
    if(!s.desktopReady)fail('DESKTOP_UNAVAILABLE');
    if(s.autoSetFocus!==false)fail('NO_FOCUS_OPT_OUT');
    if(s.worker!==c.init.serverInfo.version)fail('VERSION_MISMATCH');
    report.status='OK';
    console.log('MCP 连接正常，'+c.tools.length+' 个工具。UIA 自动聚焦已关闭。');
    if(flags.includes('--offline'))return;
    const p=await c.call('self_test');
    const {verified,restored,aUnchanged,closed,step}=p;
    report.selfTest={verified,restored,aUnchanged,closed,step};
    if(!p.ok)fail(p.code);
    if(!verified||!restored||!aUnchanged||!closed)fail('SELF_TEST_FAILED');
    console.log('实机自检通过。B 已切换、回读并恢复。A 没变。两扇测试窗口已关闭。');
  }finally{await c.close()}
}
const advice={
  FOCUS_CHANGED:'检测到焦点变动，已停止。确认测试窗关闭后，可在桌面空闲时另开一次自检。',
  CONFIG_ACCESS_DENIED:'Codex 配置不可写，未尝试提升权限。请检查当前普通用户的 Codex 配置归属。',
  STOPPED:'当前为停止状态。需要重新使用时请运行 Resume.cmd。',
  CODEX_CLI_REQUIRED:'安装需要可通过终端使用的 Codex CLI。其他 MCP 客户端可直接使用本包的入口。',
  CACHE_CONTENT_MISMATCH:'现有缓存与源码不同，未覆盖。请先从原安装目录卸载本插件，核对后再安装。',
  MARKETPLACE_NAME_CONFLICT:'同名来源指向别的目录。请从原来注册的目录运行，避免覆盖现有插件。'
};
const start=performance.now();
const op=flags[0]??'--check';
try{
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(process.platform!=='win32'||process.arch!=='x64'||major<22||(major===22&&minor<12))fail('WINDOWS_X64_NODE_22_12_REQUIRED');
  if(op==='--stop'||op==='--resume'){
    changeStop(op==='--stop');
    console.log(op==='--stop'?'已发出停止信号。只停止本用户的 Windows Live 服务和自建测试窗。':'已解除停止状态。请重新连接 MCP，或新开 Codex 会话。');
  }else if(op==='--uninstall')uninstall();
  else if(op==='--check'||op==='--install'||op==='--offline'){
    if(op==='--install'&&stopped())fail('STOPPED');
    const folder=op==='--install'?install():source;
    if(report.registered)console.log('已核对 Codex 注册和插件安装内容。');
    await check(folder);
    if(report.registered)console.log('请新开本地 Codex 会话，选择 Windows Live。');
  }else fail('INVALID_MODE');
}catch(e){
  report.error=/^[A-Z0-9_]+$/.test(e.message)?e.message:'CHECK_FAILED';
  console.error(report.error,advice[report.error]??'请查看 README.md 中的排查步骤。');
  if(report.registered)console.error('插件已注册，但本次自检未通过。');
  process.exitCode=1;
}finally{
  if(['--install','--check','--offline'].includes(op)){
    report.ms=Math.round(performance.now()-start);
    const filename=op==='--install'?'install-result.json':'test-result.json';
    try{writeFileSync(resolve(root,filename),JSON.stringify(report,null,2)+'\n');console.log('检查结果已写入 '+filename);}
    catch{console.log('结果文件不可写，以上为本次检查结果。');}
  }
}
