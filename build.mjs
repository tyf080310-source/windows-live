// Uses Windows desktop .NET Framework 4.8 and the built-in C# 5 compiler.
// No dotnet SDK, NuGet, npm install or administrator rights are required.
import {existsSync,mkdirSync,mkdtempSync,copyFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
process.chdir(dirname(fileURLToPath(import.meta.url)));
if(process.platform!=='win32'||process.arch!=='x64')throw Error('Windows x64 and Node.js x64 required');
const fx=join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319');
const csc=join(fx,'csc.exe');
if(!existsSync(csc))throw Error('Requires 64-bit Windows with .NET Framework 4.8 and csc.exe');
const refs=['WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes','UIAutomationProvider']
  .map(k=>join(fx,'WPF',k+'.dll')).concat(join(fx,'System.Web.Extensions.dll'),join(fx,'System.Xaml.dll'));
const bin='plugins/windows-live/native';
mkdirSync('.build',{recursive:true});
const stage=mkdtempSync(resolve('.build/wl-'));
const importer=join(stage,'Import.exe'),interop=join(stage,'WinUIA.dll');
const scratch=[importer,interop],directories=[stage],built=[];
process.on('exit',()=>{
  for(const f of scratch)try{unlinkSync(f)}catch{}
  for(const d of directories.reverse())try{rmdirSync(d)}catch{}
});
function run(command,args){
  const r=spawnSync(command,args,{stdio:'inherit',windowsHide:true,timeout:60000});
  if(r.status!==0)process.exit(r.status??1);
}
function build(name,files,gui=false,define=[]){
  const dir=join(stage,String(built.length));
  mkdirSync(dir);directories.push(dir);
  const out=join(dir,basename(name)+'.exe');
  scratch.push(out);
  const options=['/nologo','/noconfig','/optimize+','/warnaserror+','/utf8output','/codepage:65001',
    '/platform:x64','/target:'+(gui?'winexe':'exe'),'/out:'+out,...refs.map(p=>'/r:'+p),...define.map(s=>'/define:'+s),
    '/r:System.dll','/r:System.Core.dll','/r:System.Xml.dll','/r:System.Windows.Forms.dll','/r:System.Drawing.dll'];
  if(!gui)options.push('/link:'+interop);
  run(csc,[...options,...files.map(x=>resolve('src',x+'.cs'))]);
  built.push({out,dest:name+'.exe'});
}
if(!process.argv.includes('--input')){
  run(csc,['/nologo','/utf8output','/platform:x64','/out:'+importer,resolve('src/Import.cs')]);
  run(importer,[interop]);
  build(bin+'/WindowsLive',['Native','Inventory','Guard','Tree','Worker']);
  if(!process.argv.includes('--worker')){
    build(bin+'/A/WindowsLive.Demo',['Fixture'],true,['BUILD_A']);
    build(bin+'/B/WindowsLive.Demo',['Fixture'],true,['BUILD_B']);
  }
}
if(!process.argv.includes('--worker')&&!process.argv.includes('--fixtures'))build('test/WindowsLive.Input',['Input'],true);
for(const {out,dest} of built){
  mkdirSync(dirname(dest),{recursive:true});copyFileSync(out,dest);
  console.log('Built',dest);
}
