import {sign} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {buildPayload,validateBundle,bundledVersion} from '../web-update.mjs';

const version=process.argv[2];
if(!version||version.localeCompare(bundledVersion,'en',{numeric:true})<0)throw Error('請指定有效網頁版本');
const dest=new URL('../public-site/web-release.json',import.meta.url);
const previous=await readFile(dest,'utf8').then(JSON.parse,e=>{if(e.code!=='ENOENT')throw e;});
const key=await readFile(path.join(process.env.LOCALAPPDATA,'CapitalDesk','Publisher','web-ed25519.pem'));
const payload=await buildPayload(path.resolve('dist'),version);
const signature=sign(null,Buffer.from(JSON.stringify(payload)),key).toString('base64');
validateBundle({...payload,signature});
if(previous&&previous.signature!==signature&&version.localeCompare(previous.version,'en',{numeric:true})<=0)
  throw Error('網頁變更後必須遞增版本號');
await writeFile(dest,JSON.stringify({version,signature},null,2)+'\n');
console.log('已簽署網頁 v'+version);
