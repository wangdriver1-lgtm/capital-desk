import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {assets,buildPayload,bundledVersion,createWebUpdates,validateBundle} from '../web-update.mjs';

const {privateKey,publicKey:key}=generateKeyPairSync('ed25519');
function signed(version,extra={}){
  const payload={protocol:1,version,files:{...Object.fromEntries(assets.map(name=>[name,version+name])),...extra}};
  return {...payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString('base64')};
}
async function fixture(t){
  const dir=await mkdtemp(path.join(tmpdir(),'web-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
test('The published signature covers every local workspace asset',async()=>{
  const {version,signature}=JSON.parse(await readFile(new URL('../public-site/web-release.json',import.meta.url)));
  const payload=await buildPayload('dist',version);
  validateBundle({...payload,signature});
  assert.throws(()=>validateBundle({...payload,signature,version:'9.9.9'}));
});
test('Updates require confirmation and persist across offline restarts without changing data',async t=>{
  const dir=await fixture(t);
  const records=path.join(dir,'paper-trading.json');
  await writeFile(records,'fixture');
  let version='10.0.0';
  const updates=await createWebUpdates(dir,{key,load:async()=>signed(version)});
  assert.equal((await updates.check()).available,true);
  assert.equal(updates.asset('index.html'),undefined);
  await assert.rejects(updates.apply('9.0.0'));
  const applied=await Promise.allSettled([updates.apply(version),updates.apply(version)]);
  assert.equal(applied.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(updates.asset('index.html'),'10.0.0index.html');
  version='9.9.9';
  assert.equal((await updates.check()).available,false);
  await assert.rejects(updates.apply(version));
  const offline=await createWebUpdates(dir,{key,load:async()=>{throw Error('offline');}});
  await assert.rejects(offline.check());
  assert.equal(offline.current(),'10.0.0');
  assert.equal(await readFile(records,'utf8'),'fixture');
});
test('Reject forged code, unexpected files and damaged local updates',async t=>{
  const dir=await fixture(t);
  const forged=signed('8.0.0');
  forged.files['app.js']='tampered';
  const service=await createWebUpdates(dir,{key,load:async()=>forged});
  await assert.rejects(service.check());
  await assert.rejects(service.apply('8.0.0'));
  assert.throws(()=>validateBundle(signed('8.0.0',{'../server.mjs':'x'}),key));
  await writeFile(path.join(dir,'desktop-web.json'),JSON.stringify(forged));
  const restored=await createWebUpdates(dir,{key});
  assert.equal(restored.current(),bundledVersion);
  assert.equal(restored.asset('app.js'),undefined);
});
