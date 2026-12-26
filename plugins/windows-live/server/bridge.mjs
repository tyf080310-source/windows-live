import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,mkdirSync,unlinkSync,statSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';

export const native=join(dirname(fileURLToPath(import.meta.url)),'../native');
const worker=join(native,'WindowsLive.exe');
export const stateDir=process.env.WINDOWS_LIVE_STATE_DIR||join(process.env.LOCALAPPDATA||tmpdir(),'WindowsLiveMCP');
const stop=join(stateDir,'STOP'),generation=join(stateDir,'epoch');
export const token=(prefix='')=>prefix+randomBytes(12).toString('base64url');
export const stopped=()=>existsSync(stop);
export function epoch(){
  try{return readFileSync(generation,'utf8').slice(0,64)}catch(e){return e.code==='ENOENT'?'initial':'unavailable'}
}
export function changeStop(blocked){
  mkdirSync(stateDir,{recursive:true});
  if(blocked)writeFileSync(stop,'Windows Live stopped\n');
  writeFileSync(generation,token());
  if(!blocked&&stopped())unlinkSync(stop);
}
export function metric(start,status,target='-'){
  if(process.env.WINDOWS_LIVE_METRICS!=='1')return;
  try{
    const file=join(stateDir,'timing.jsonl');
    mkdirSync(stateDir,{recursive:true});
    if(existsSync(file)&&statSync(file).size>65536)return;
    appendFileSync(file,JSON.stringify({ms:Math.round(performance.now()-start),status,target})+'\n');
  }catch{}
}
export class Bridge {
  #active=new Set();
  #epoch=epoch();
  #closed=false;
  available(){return !this.#closed&&!stopped()&&this.#epoch!=='unavailable'&&epoch()===this.#epoch;}
  open(program,args=[],visible=false){
    if(!this.available())throw new Error('STOPPED');
    const child=spawn(program,args,{stdio:['pipe','pipe','ignore'],windowsHide:!visible,cwd:native});
    this.#active.add(child);
    child.stdin.on('error',()=>{});
    child.once('close',()=>this.#active.delete(child));
    return child;
  }
  run(payload,ms=5000,signal,watch){
    return new Promise(resolve=>{
      let child,progress=null,first=false,final,reason,done=false,watching=false;
      const isGuard=typeof watch==='function';
      const finish=(data)=>{
        if(done)return;
        done=true;
        clearTimeout(timer);
        signal?.removeEventListener('abort',cancel);
        if(watching){watch(data.code||'GUARD_LOST');return;}
        resolve({...data,progress});
      };
      const kill=code=>{
        if(done)return;
        reason=code;
        if(child)child.kill();
        else finish({ok:false,code,uncertain:false});
      };
      const cancel=()=>kill(typeof signal.reason==='string'?signal.reason:'CANCELLED');
      const timer=setTimeout(()=>kill('UIA_TIMEOUT'),ms);
      if(!this.available())return kill('STOPPED');
      if(signal?.aborted)return cancel();
      try{child=this.open(worker)}catch{return kill('WORKER_FAILED')}
      signal?.addEventListener('abort',cancel,{once:true});
      child.once('error',()=>finish({ok:false,code:'WORKER_FAILED',uncertain:false}));
      const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
      lines.on('line',line=>{
        let part;
        try{
          if(line.length>1000000)throw 0;
          part=JSON.parse(line);
          if(!part||typeof part!=='object')throw 0;
        }catch{return kill('WORKER_FAILED')}
        if(part.progress){
          if(payload.operation==='act'&&['dispatching','requested'].includes(part.progress))progress=part.progress;
          else kill('WORKER_FAILED');
          return;
        }
        if(isGuard&&part.ok&&part.watching&&!first&&part.focus&&!reason){
          first=true;watching=true;
          clearTimeout(timer);
          signal?.removeEventListener('abort',cancel);
          resolve({ok:true,focus:part.focus,guard:payload.guard,dispose(){
            done=true;
            child.kill();
          }});
          return;
        }
        if(typeof part.ok!=='boolean'||final)return kill('WORKER_FAILED');
        final=part;
        if(watching)finish(final);
      });
      child.once('close',code=>{
        if(reason||code!==0||!final)finish({ok:false,code:reason||'WORKER_FAILED',uncertain:payload.operation==='act'});
        else finish(final);
      });
      child.stdin.end(JSON.stringify({...payload,parent:process.pid,stop})+'\n');
    });
  }
  watch(target,onChange,signal){
    return this.run({operation:'guard',target,guard:token()},4000,signal,onChange);
  }
  close(){
    this.#closed=true;
    for(const p of this.#active)p.kill();
  }
}
