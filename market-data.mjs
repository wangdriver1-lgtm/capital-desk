import {setTimeout as delay} from 'node:timers/promises';
import {loadUniverse} from './market-universe.mjs';
const MIS='https://mis.twse.com.tw/stock/api/getStockInfo.jsp';
const HISTORY='https://www.twse.com.tw/exchangeReport/STOCK_DAY';
export const DEFAULT_SYMBOLS=['2330','2317','2454','2308','2881','0050'];
export const INDEX_CHANNELS=['tse_t00.tw','otc_o00.tw','tse_t13.tw','tse_t17.tw'];
const number=value=>{if(value==null||String(value).trim()==='')return null;const text=String(value).replaceAll(',','').trim();if(!/^[+-]?\d+(\.\d+)?$/.test(text))return null;const n=Number(text);return Number.isFinite(n)?n:null;};
const positive=value=>{const n=number(value);return n>0?n:null;};
export function validateSymbols(value){
  if(!Array.isArray(value)||!value.length||value.length>30||!value.every(s=>typeof s==='string'&&/^[0-9A-Z]{4,6}$/.test(s)))throw Error('請提供 1–30 檔有效的上市、上櫃股票或 ETF 代碼。');
  return [...new Set(value)];
}
export function normalizeQuote(row){
  const d=String(row.d??''),date=/^\d{8}$/.test(d)?`${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`:null;
  const time=/^\d{2}:\d{2}:\d{2}$/.test(row.t??'')?row.t:null;
  const tradeTime=/^\d{2}:\d{2}:\d{2}$/.test(row.trade?.t??'')?row.trade.t:time;
  const trade={price:positive(row.trade?.z??row.z),volumeLots:positive(row.trade?.v??row.tv),time:tradeTime,updatedAt:date&&tradeTime?`${date}T${tradeTime}+08:00`:null,cumulativeLots:number(row.v)};
  // A missing last-traded price remains null: bids, asks and yesterday's close are not substitutes.
  return {code:String(row.c),name:row.n||String(row.c),exchange:row.ex==='otc'?'TPEx':'TWSE',price:positive(row.z),reference:positive(row.y),open:positive(row.o),high:positive(row.h),low:positive(row.l),volume:number(row.v),date,quoteTime:time,updatedAt:date&&time?`${date}T${time}+08:00`:null,trade,source:'TWSE MIS'};
}
export function normalizeHistory(payload){
  if(payload.stat!=='OK'||!Array.isArray(payload.data))throw Error('此商品目前沒有可用的官方日成交資料。');
  return payload.data.map(r=>{
    const parts=String(r[0]).split('/');
    const date=parts.length===3&&parts.every(p=>/^\d+$/.test(p))?`${Number(parts[0])+1911}-${parts[1].padStart(2,'0')}-${parts[2].padStart(2,'0')}`:null;
    return {date,close:positive(r[6]),open:positive(r[3]),high:positive(r[4]),low:positive(r[5]),volumeShares:number(r[1])};
  }).filter(p=>p.date&&p.close!=null);
}
export function normalizeOtcHistory(payload,code){
  const table=payload.tables?.find(t=>String(t.subtitle).split(/\s+/)[0]===code);
  if(!table||!Array.isArray(table.data))throw Error('櫃買中心未回傳此商品的日成交資料。');
  return normalizeHistory({stat:'OK',data:table.data}).map(p=>({...p,volumeShares:p.volumeShares==null?null:p.volumeShares*1000}));
}
const dayFeeds=[
  ['tse','https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL','Code','Name'],
  ['otc','https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes','SecuritiesCompanyCode','CompanyName']
];
export function createMarketData({fetcher=fetch,now=()=>Date.now(),batchSize=50,batchDelayMs=750,sleep=delay}={}){
  const cache=new Map(),inflight=new Map(),lastAttempt=new Map();
  async function json(url){
    let response;
    try{response=await fetcher(url,{signal:AbortSignal.timeout(12000),headers:{Accept:'application/json'}});}catch{throw Error('無法連接證交所公開資料來源，請檢查網路並稍後重試。');}
    if(!response.ok)throw Error('公開行情來源暫時無法連線。');
    try{return await response.json();}catch{throw Error('公開行情來源回傳非預期格式。');}
  }
  async function readText(url){const response=await fetcher(url,{signal:AbortSignal.timeout(12000)});if(!response.ok)throw Error('無法讀取官方公司清單');return response.text();}
  async function cached(key,ttl,load){
    const previous=cache.get(key);
    if(previous&&now()-previous.at<ttl)return {...previous.value,cached:true,stale:false};
    if(inflight.has(key))return inflight.get(key);
    if(now()-(lastAttempt.get(key)??-Infinity)<15000){
      if(previous)return {...previous.value,cached:true,stale:true,warning:'來源暫時無法更新，顯示上次成功取得的資料。'};
      throw Error('行情來源暫時無法更新，請稍後重試。');
    }
    lastAttempt.set(key,now());
    const task=(async()=>{
      try{const value=await load();cache.set(key,{at:now(),value});if(cache.size>100)cache.delete(cache.keys().next().value);return {...value,cached:false,stale:false};}
      catch(error){if(previous)return {...previous.value,cached:true,stale:true,warning:'來源暫時無法更新，顯示上次成功取得的資料。'};throw error;}
      finally{inflight.delete(key);}
    })();inflight.set(key,task);return task;
  }
  const channels=new Map();
  const universe=()=>cached('universe',6*60*60*1000,async()=>{
    const roster=await loadUniverse({readJson:json,readText,now});
    for(const item of roster.instruments)channels.set(item.code,item.market);
    return roster;
  });
  async function instruments(){
    const feeds=dayFeeds.map(([market,url,id,label])=>cached('catalog:'+market,6*60*60*1000,async()=>{
      const rows=await json(url);
      const items=rows.map(r=>({code:String(r[id]??'').trim(),name:String(r[label]??'').trim(),market}))
        .filter(r=>r.name&&/^([1-9]\d{3}|00\d{2,4}[A-Z]?)$/.test(r.code)&&r.code.length<=6);
      if(!items.length)throw Error('交易所商品清單暫缺');
      return {instruments:items};
    }));
    const results=await Promise.allSettled([...feeds,universe()]);
    const unique=new Map();
    for(const result of results)if(result.status==='fulfilled'){
      for(const {code,name,market} of result.value.instruments){
        unique.set(code,{code,name,market});
        channels.set(code,market);
      }
    }
    if(!unique.size)throw Error('暫時無法讀取商品清單。');
    return {instruments:[...unique.values()],partial:results.some(r=>r.status==='rejected'||r.value.stale)};
  }
  return {
    async planner(section,code){
      const sections=['quote','context','chart','screen'];
      if(!sections.includes(section))throw Error('查詢項目無效');
      const url=new URL(section,'https://taiwan-trade-planner.workspace-303424.chatgpt.site/');
      if(section!=='screen'){
        if(!/^\d{4,6}[A-Z]?$/.test(code||''))throw Error('股票代碼無效');
        url.searchParams.set('code',code);
      }
      return cached('planner:'+url.href,60000,async()=>{
        try{
          const response=await fetcher(url,{headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(45000)});
          if(!response.ok)throw Error();
          const data=await response.json();
          if(!data||data.error||(section==='quote'&&data.code!==code))throw Error();
          return data;
        }catch{throw Error('分享站暫未提供這項資料，請稍後重試。');}
      });
    },
    universe,instruments,
    async allQuotes({instruments,onBatch=()=>{},onProgress=()=>{},signal}={}){
      if(!Array.isArray(instruments)||!instruments.length||instruments.length>5000||!instruments.every(s=>/^(tse|otc)_[1-9]\d{3,5}\.tw$/.test(s.channel)))throw Error('全市場商品清單不完整，無法開始掃描。');
      const batches=[];for(let i=0;i<instruments.length;i+=batchSize)batches.push(instruments.slice(i,i+batchSize));
      const progress={active:true,totalStocks:instruments.length,totalBatches:batches.length,completedBatches:0,received:0,missing:0,failedBatches:0,startedAt:new Date(now()).toISOString(),completedAt:null};
      onProgress({...progress});
      for(let i=0;i<batches.length;i++){
        if(signal?.aborted)throw Error('全市場掃描已取消');
        if(i&&batchDelayMs)await sleep(batchDelayMs,undefined,{signal});
        const batch=batches[i],url=new URL(MIS);url.searchParams.set('ex_ch',batch.map(s=>s.channel).join('|'));url.searchParams.set('json','1');url.searchParams.set('delay','0');url.searchParams.set('_',String(now()));
        try{
          const payload=await json(url);if(signal?.aborted)throw Error('全市場掃描已取消');
          if(payload.rtcode!=='0000'||!Array.isArray(payload.msgArray))throw Error('行情批次回傳格式不正確');
          const roster=new Map(batch.map(s=>[s.code,s]));
          const quotes=payload.msgArray.map(normalizeQuote).filter(q=>roster.has(q.code)&&q.exchange===roster.get(q.code).exchange);
          const unique=[...new Map(quotes.map(q=>[q.code,q])).values()];
          const missing=batch.filter(s=>!unique.some(q=>q.code===s.code)).map(s=>s.code);
          onBatch({quotes:unique,missing,partial:true,stale:false,fetchedAt:new Date(now()).toISOString()});
          progress.received+=unique.length;progress.missing+=missing.length;
        }catch(error){
          if(signal?.aborted)throw error;
          progress.failedBatches++;progress.missing+=batch.length;
          onBatch({quotes:[],missing:batch.map(s=>s.code),partial:true,stale:false,batchError:true,warning:'此批次查詢失敗，未計數。'});
        }
        progress.completedBatches++;onProgress({...progress});
      }
      progress.active=false;progress.completedAt=new Date(now()).toISOString();onProgress({...progress});return progress;
    },
    async quotes(input){
      const symbols=validateSymbols(input),key='quotes:'+symbols.slice().sort().join(',');
      return cached(key,30000,async()=>{
        const url=new URL(MIS);url.searchParams.set('ex_ch',[...symbols.flatMap(s=>(channels.has(s)?[channels.get(s)]:['tse','otc']).map(m=>m+'_'+s+'.tw')),...INDEX_CHANNELS].join('|'));url.searchParams.set('json','1');url.searchParams.set('delay','0');
        const payload=await json(url);
        if(payload.rtcode!=='0000'||!Array.isArray(payload.msgArray)||!payload.msgArray.length)throw Error('證交所目前未回傳有效行情，請稍後再試。');
        const rows=payload.msgArray.map(normalizeQuote),quotes=rows.filter(r=>symbols.includes(r.code));
        for(const q of quotes)channels.set(q.code,q.exchange==='TPEx'?'otc':'tse');
        return {source:'臺灣證券交易所公開資訊（MIS）',sourceUrl:'https://mis.twse.com.tw/stock/index.jsp',fetchedAt:new Date(now()).toISOString(),refreshSeconds:30,quotes,indices:rows.filter(r=>['t00','o00','t13','t17'].includes(r.code)),missing:symbols.filter(s=>!quotes.some(q=>q.code===s)),delayNotice:'公開查詢資料可能延遲，非券商逐筆即時串流；以各商品行情時間為準。'};
      });
    },
    async history(symbol){
      validateSymbols([symbol]);
      return cached('history:'+symbol,600000,async()=>{
        const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit'}).formatToParts(new Date(now()));
        const y=Number(parts.find(p=>p.type==='year').value),m=Number(parts.find(p=>p.type==='month').value);
        const months=[`${m===1?y-1:y}${String(m===1?12:m-1).padStart(2,'0')}01`,`${y}${String(m).padStart(2,'0')}01`];
        const points=[];let partial=false,otc=false;
        const preferred=channels.get(symbol);
        for(const market of (preferred?[preferred]:['tse','otc'])){
          otc=market==='otc';
          partial=false;
          for(const date of months){
            const url=new URL(otc?'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock':HISTORY);
            url.searchParams.set('response','json');
            url.searchParams.set('date',otc?date.slice(0,4)+'/'+date.slice(4,6)+'/01':date);
            url.searchParams.set(otc?'code':'stockNo',symbol);
            try{
              const payload=await json(url);
              points.push(...(otc?normalizeOtcHistory(payload,symbol):normalizeHistory(payload)));
            }catch{partial=true;}
          }
          if(points.length)break;
        }
        const data=[...new Map(points.map(p=>[p.date,p])).values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-30);
        if(!data.length)throw Error('暫時無法取得此商品的官方日成交走勢，請稍後重試。');
        return {symbol,points:data,source:otc?'櫃買中心個股日成交資訊':'臺灣證券交易所日成交資訊',sourceUrl:otc?'https://www.tpex.org.tw/zh-tw/mainboard/aftertrading/trading-stock.html':'https://www.twse.com.tw/zh/trading/historical/stock-day.html',fetchedAt:new Date(now()).toISOString(),partial,warning:partial?'部分月份資料暫缺，圖表僅顯示成功取得的日期。':null};
      });
    }
  };
}
