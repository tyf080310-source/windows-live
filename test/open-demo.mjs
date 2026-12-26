// Manual demo only. The server cannot take a launch path or spawn arbitrary apps.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {samplePath} from '../plugins/windows-live/server/sample.mjs';
for(const edition of ['A','B']){
  const p=spawn(samplePath(edition),[],{stdio:'ignore',detached:true,windowsHide:false});
  await once(p,'spawn');
  p.unref();
}
console.log('已打开 Windows Live 的 A、B 测试窗。可直接关闭，不会保存数据。');
