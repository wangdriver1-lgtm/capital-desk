import {Worker, isMainThread, workerData, parentPort} from 'node:worker_threads';
import {createMarketData} from './market-data.mjs';

const groupSize=5;
if(!isMainThread){
  const market=createMarketData({batchSize:groupSize});
  await market.allQuotes({instruments:workerData,onBatch:batch=>parentPort.postMessage(batch)});
}

function query(group,signal){
  return new Promise(resolve=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:group});
    const cancel=()=>void worker.terminate();
    signal?.addEventListener('abort',cancel,{once:true});
    let batch=null;
    worker.once('message',result=>{batch=result;});
    worker.once('error',()=>{batch=null;});
    worker.once('exit',()=>{
      signal?.removeEventListener('abort',cancel);
      resolve(batch||{partial:true,batchError:true,quotes:[],missing:group.map(s=>s.code)});
    });
  });
}

export async function scanGroups({instruments,signal,onBatch=()=>{},onProgress=()=>{}},concurrency){
  const progress={active:true,totalStocks:instruments.length,totalBatches:Math.ceil(instruments.length/groupSize),
    completedBatches:0,received:0,missing:0,failedBatches:0,startedAt:new Date().toISOString()};
  let cursor=0;
  onProgress({...progress});
  async function run(){
    while(!signal?.aborted && cursor<instruments.length){
      const group=instruments.slice(cursor,cursor+groupSize);
      cursor+=groupSize;
      const batch=await query(group,signal);
      if(signal?.aborted)return;
      progress.completedBatches++;
      progress.received+=batch.quotes.length;
      progress.missing+=batch.missing.length;
      if(batch.batchError)progress.failedBatches++;
      onBatch(batch);
      onProgress({...progress});
    }
  }
  const results=await Promise.allSettled(Array.from({length:Math.min(concurrency,progress.totalBatches)},run));
  const failure=results.find(result=>result.status==='rejected');
  if(failure)throw failure.reason;
  if(signal?.aborted)throw Error('已取消查詢');
  progress.active=false;
  progress.completedAt=new Date().toISOString();
  onProgress({...progress});
  return progress;
}
