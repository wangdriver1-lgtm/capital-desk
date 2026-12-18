import {verify, randomUUID} from 'node:crypto';
import {readFile, mkdir, rename, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';

export const bundledVersion='1.2.1';
export const assets=['index.html','style.css','auth.css','workspace-tools.js','tools.css','app.js',
  'account-ui.js','planner.js','monitor-ui.js','monitor-ranking.js','paper-ui.js'];
const publicKey='-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA+FUK1fOO2SxQpFgWMFd9AU+X2wmci/877xYBkgn5ynE=\n-----END PUBLIC KEY-----';
const source='https://wangdriver1-lgtm.github.io/capital-desk/desktop-web.json';
const limit=2*1024*1024;

export async function buildPayload(directory,version){
  const files={};
  for(const name of assets)files[name]=(await readFile(path.join(directory,name),'utf8')).replaceAll('\r\n','\n');
  return {protocol:1,version,files};
}
export function validateBundle(bundle,key=publicKey){
  const {protocol,version,files,signature}=bundle;
  if(protocol!==1||typeof version!=='string'||!/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version)
    ||Object.keys(files).length!==assets.length||assets.some(name=>typeof files[name]!=='string'||!files[name])
    ||Buffer.byteLength(JSON.stringify(bundle))>limit
    ||!verify(null,Buffer.from(JSON.stringify({protocol,version,files})),key,Buffer.from(signature,'base64')))
    throw Error('Invalid website bundle');
  return {protocol,version,files,signature};
}
function newer(a,b){
  return a.localeCompare(b,'en',{numeric:true})>0;
}
async function download(){
  const response=await fetch(source+'?t='+Date.now(),{redirect:'error',signal:AbortSignal.timeout(9000)});
  if(!response.ok)throw Error('Download failed');
  let size=0;
  const chunks=[];
  for await(const chunk of response.body){
    size+=chunk.length;
    if(size>limit)throw Error('Oversized bundle');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function createWebUpdates(directory,{load=download,key=publicKey}={}){
  const file=path.join(directory,'desktop-web.json');
  let active,offered,checking,applying=false;
  const current=()=>active?.version??bundledVersion;
  try{
    const saved=validateBundle(JSON.parse(await readFile(file,'utf8')),key);
    if(newer(saved.version,bundledVersion))active=saved;
  }catch(e){
    if(e.code!=='ENOENT')console.warn('本機網頁更新檔無法驗證，已使用內建網頁。');
  }
  async function check(){
    const candidate=validateBundle(await load(),key);
    offered=newer(candidate.version,current())?candidate:null;
    return {current:current(),latest:candidate.version,available:Boolean(offered)};
  }
  return {
    asset:name=>active?.files[name],
    current,
    check(){
      checking??=check().finally(()=>{checking=null;});
      return checking;
    },
    async apply(version){
      const candidate=offered;
      if(applying||!candidate||candidate.version!==version||!newer(version,current()))throw Error('No matching update');
      applying=true;
      const tmp=file+'.'+randomUUID()+'.tmp';
      try{
        await mkdir(directory,{recursive:true});
        await writeFile(tmp,JSON.stringify(candidate),{flag:'wx'});
        await rename(tmp,file);
        active=candidate;
        offered=null;
        return {current:current()};
      }finally{
        applying=false;
        await rm(tmp,{force:true}).catch(()=>{});
      }
    }
  };
}
