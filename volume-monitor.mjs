import {validateSymbols} from './market-data.mjs';

export const taipeiDate=(timestamp=Date.now())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(timestamp));
const finite=n=>typeof n==='number'&&Number.isFinite(n);
export function validateMonitorConfig(input){
  const thresholdLots=Number(input.thresholdLots);
  if(!Number.isInteger(thresholdLots)||thresholdLots<1||thresholdLots>1000000)throw Error('大量門檻須為 1 至 1,000,000 的整數張數。');
  if(input.scope==='all'||input.scope==='selected'){
    const instruments=input.instruments;
    if(!Array.isArray(instruments)||(input.scope==='all'&&!instruments.length)||instruments.length>5000||!instruments.every(s=>typeof s.name==='string'&&/^[1-9]\d{3,5}$/.test(s.code)&&['tse','otc'].includes(s.market)))throw Error('個股清單不正確。');
    if(new Set(instruments.map(s=>s.code)).size!==instruments.length)throw Error('全市場清單包含重複代碼。');
    return {thresholdLots,scope:input.scope,symbols:instruments.map(s=>s.code),instruments};
  }
  return {thresholdLots,scope:'watchlist',symbols:validateSymbols(input.symbols)};
}
// This engine records sampled matching-volume signals, never individual orders or actual buyer identity.
export class VolumeMonitor {
  constructor({now=()=>Date.now(),saved=null,selectedOnly=false}={}){
    this.now=now;this.running=false;this.config={thresholdLots:100,scope:'selected',symbols:[],instruments:[]};this.catalog=[];
    this.days={};this.events=[];this.baselines=new Map();this.rows=[];this.lastPollAt=null;this.error=null;this.startedAt=null;this.universe=null;this.scan=null;
    if(saved?.version===1){
      try{this.config=validateMonitorConfig(saved.config);}catch{}
      if(saved.days&&typeof saved.days==='object'&&!Array.isArray(saved.days))this.days=saved.days;
      if(Array.isArray(saved.events))this.events=saved.events.slice(0,5000);
      if(saved.universe)this.universe=saved.universe;
    }
    if(selectedOnly&&this.config.scope!=='selected')this.config={thresholdLots:this.config.thresholdLots,scope:'selected',symbols:[],instruments:[]};
  }
  setUniverse(universe){
    this.catalog=universe.instruments;
    const instruments=this.config.scope==='selected'?universe.instruments.filter(s=>this.config.symbols.includes(s.code)):universe.instruments;
    this.config=validateMonitorConfig({thresholdLots:this.config.thresholdLots,scope:this.config.scope==='selected'?'selected':'all',instruments});
    const current=new Set(this.config.symbols);this.rows=this.rows.filter(r=>current.has(r.code));
    for(const code of this.baselines.keys())if(!current.has(code))this.baselines.delete(code);
    const {instruments:catalog,...metadata}=universe;this.universe=metadata;
  }
  start(input){const config=validateMonitorConfig(input);if(!config.symbols.length)throw Error('請先勾選至少一檔要監控的股票。');this.config=config;this.running=true;this.startedAt=new Date(this.now()).toISOString();this.baselines.clear();this.rows=[];this.error=null;this.scan=null;}
  select(instruments){const wasRunning=this.running;this.stop();this.config=validateMonitorConfig({scope:'selected',thresholdLots:this.config.thresholdLots,instruments});this.rows=this.rows.filter(r=>this.config.symbols.includes(r.code));if(wasRunning&&instruments.length)this.start(this.config);}
  stop(){this.running=false;this.baselines.clear();if(this.scan)this.scan={...this.scan,active:false,interrupted:true};}
  resetToday(){const day=taipeiDate(this.now());delete this.days[day];this.events=this.events.filter(e=>e.date!==day);}
  ingest(snapshot){
    if(!this.running)return;
    this.lastPollAt=new Date(this.now()).toISOString();
    if(snapshot.stale){this.error='來源暫時無法更新，本次不計數。';return;}
    if(!snapshot.partial)this.error=null;
    const day=taipeiDate(this.now()),rows=new Map(snapshot.partial?this.rows.map(r=>[r.code,r]):[]),quoteMap=new Map(snapshot.quotes.map(q=>[q.code,q]));
    const affected=new Set([...quoteMap.keys(),...(snapshot.missing||[])]),instrumentMap=new Map((this.config.instruments||[]).map(s=>[s.code,s]));
    for(const code of this.config.symbols){
      if(snapshot.partial&&!affected.has(code))continue;
      const q=quoteMap.get(code),t=q?.trade,instrument=instrumentMap.get(code);
      const row={code,name:q?.name||instrument?.name||code,market:instrument?.market||(q?.exchange==='TPEx'?'otc':'tse'),price:t?.price??null,volumeLots:t?.volumeLots??null,tradeAt:t?.updatedAt??null,side:'unknown',status:'等待新成交'};
      rows.set(code,row);
      const at=Date.parse(t?.updatedAt),age=this.now()-at;
      // Only fresh regular-session snapshots are eligible. Overnight/closing data never create alerts.
      if(!q||q.date!==day||!finite(t?.price)||t.price<=0||!finite(t.volumeLots)||t.volumeLots<=0||!Number.isFinite(at)||age< -5000||age>90000||t.time<'09:00:00'||t.time>'13:30:00'){
        row.status=q?'非最新盤中成交／欄位暫缺':snapshot.batchError?'此批次查詢失敗':'來源未回傳';continue;
      }
      const key=[q.date,t.time,t.price,t.volumeLots,t.cumulativeLots].join('|');
      const last=this.baselines.get(code),previous=last?.date===q.date?last:null;
      if(previous){
        if(at<previous.at||(at===previous.at&&(!finite(t.cumulativeLots)||!finite(previous.cumulativeLots)||t.cumulativeLots<=previous.cumulativeLots))){row.status=key===previous.key?'同一成交快照，未重計':'舊資料，未計數';row.side=previous.side;continue;}
        if(finite(previous.cumulativeLots)&&finite(t.cumulativeLots)&&t.cumulativeLots<previous.cumulativeLots){row.status='累計量異常，重建基準';this.baselines.set(code,{key,at,date:q.date,price:t.price,cumulativeLots:t.cumulativeLots,side:'unknown'});continue;}
      }
      const side=previous?(t.price>previous.price?'buy':t.price<previous.price?'sell':'unknown'):'unknown';
      row.side=side;this.baselines.set(code,{key,at,date:q.date,price:t.price,cumulativeLots:t.cumulativeLots,side});
      if(!previous){row.status='已建立基準，下次新快照起計數';continue;}
      if(t.volumeLots<this.config.thresholdLots){row.status='未達大量門檻';continue;}
      row.status=side==='buy'?'大量買入訊號（推估）':side==='sell'?'大量賣出訊號（推估）':'大量成交，方向未明';
      const event={id:`${code}|${key}`,date:day,code,name:q.name,market:row.market,side,price:t.price,volumeLots:t.volumeLots,tradeAt:t.updatedAt,observedAt:this.lastPollAt,thresholdLots:this.config.thresholdLots,method:'相鄰觀測成交價比較（tick rule）'};
      this.events.unshift(event);this.events=this.events.slice(0,5000);
      this.days[day]??={};
      const count=this.days[day][code]??={code,name:q.name,buy:0,sell:0,unknown:0,buyLots:0,sellLots:0,unknownLots:0,lastAt:null};
      count.name=q.name;count[side]++;count[`${side}Lots`]+=t.volumeLots;count.lastAt=t.updatedAt;
    }
    this.rows=[...rows.values()];
    const keep=Object.keys(this.days).sort().slice(-30);this.days=Object.fromEntries(keep.map(d=>[d,this.days[d]]));
  }
  fail(message){this.error=message;this.lastPollAt=new Date(this.now()).toISOString();}
  snapshot(eventLimit=300){
    const day=taipeiDate(this.now());
    const symbols=new Set(this.config.symbols);
    const counts=Object.values(this.days[day]||{}).filter(c=>this.config.scope!=='all'||symbols.has(c.code)).sort((a,b)=>b.buy-a.buy||b.buyLots-a.buyLots||a.code.localeCompare(b.code));
    return {running:this.running,config:this.config,availableInstruments:this.catalog.length?this.catalog:this.config.instruments||[],universe:this.universe,scan:this.scan,date:day,startedAt:this.startedAt,lastPollAt:this.lastPollAt,error:this.error,rows:this.rows,counts,events:this.events.filter(e=>e.date===day&&(this.config.scope!=='all'||symbols.has(e.code))).slice(0,eventLimit),retainedEvents:this.events.length,refreshSeconds:this.config.scope==='selected'?15:this.config.scope==='all'?60:30};
  }
  serialize(){return {version:1,config:this.config,universe:this.universe,days:this.days,events:this.events};}
}
