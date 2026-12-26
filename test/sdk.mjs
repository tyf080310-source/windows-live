// Real MCP TypeScript SDK, optional dev dependency. No dependency in the plugin itself.
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {decode,required,source} from './client.mjs';
export async function sdk(folder=source){
  const require=createRequire(process.env.WL_SDK_ROOT?join(resolve(process.env.WL_SDK_ROOT),'package.json'):import.meta.url);
  const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
  const client=new Client({name:'windows-live-real-client',version:'1.0.0'},{capabilities:{}});
  const env=Object.fromEntries(['WINDOWS_LIVE_STATE_DIR','WINDOWS_LIVE_METRICS'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  const transport=new StdioClientTransport({command:process.execPath,args:[join(folder,'server/main.mjs')],cwd:folder,env,stderr:'pipe'});
  try{
    await client.connect(transport);
    const server=client.getServerVersion();
    const {tools}=await client.listTools();
    assert.deepEqual(tools.map(t=>t.name).sort(),[...required].sort());
    assert.equal(server.name,'windows-live');assert.equal(server.version,'1.0.0');
    const call=async(name,args={})=>decode(await client.callTool({name,arguments:args}));
    return {server,tools,call,close:()=>client.close(),ping:()=>client.ping()};
  }catch(e){await client.close();throw e}
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const path=process.argv.slice(2).find(x=>!x.startsWith('--'))??process.env.WL_TEST_FOLDER;
  const c=await sdk(path?resolve(path):source);
  try{
    const status=await c.call('status');
    console.log(JSON.stringify({server:c.server,tools:c.tools.map(t=>t.name),status}));
    assert.ok(status.ok&&!status.autoSetFocus&&status.desktopReady&&!status.stopped);
    if(!process.argv.includes('--status-only')){
      const result=await c.call('self_test');console.log(JSON.stringify(result));
      assert.ok(result.ok&&result.verified&&result.restored&&result.closed&&result.aUnchanged);
    }
  }finally{await c.close()}
}
