import {profileReader,history} from './profile.js';

const $=id=>document.getElementById(id);
const key='capital-desk:pages:workspace:v1';
let quotesTask;
async function catalog(){
  if(!quotesTask)quotesTask=fetch('./quotes.json',{cache:'no-cache'}).then(async r=>{
    if(!r.ok)throw Error('無法讀取已發佈的日行情。');
    const data=await r.json();
    return new Map(data.rows.map(q=>[q.code,q]));
  }).catch(e=>{quotesTask=null;throw e;});
  return quotesTask;
}
function settings(){return JSON.parse(localStorage.getItem(key)||'{"symbols":[],"cards":[]}');}
function instrument(q){return {code:q.code,name:q.name,market:q.market==='上櫃'?'otc':'tse'};}
function daily(q){return {...instrument(q),price:q.close,reference:q.close!=null&&q.change!=null?q.close-q.change:null,open:q.open,high:q.high,low:q.low,volume:q.volume==null?null:q.volume/1000,date:q.date,quoteTime:'收盤',updatedAt:null};}
function records(){
  return JSON.parse(localStorage.getItem('capital-desk:pages:paper:v1')||'[]').slice(-300).reverse().map(r=>({...r,quantityLots:r.lots,amount:r.price*r.lots*1000,filledAt:r.createdAt,triggeredBy:'close'}));
}
export async function planner(section,code,signal){
  if(section==='screen'){
    const r=await fetch('./screen.json',{cache:'no-cache',signal});if(!r.ok)throw Error('每日選股快照暫未提供。');return r.json();
  }
  return profileReader(await catalog())(section,code,signal);
}
async function dispatch(path,options){
  const url=new URL(path,location.origin),body=options.body?JSON.parse(options.body):{},roster=await catalog(),s=settings();
  const instruments=codes=>codes.map(c=>roster.get(c)).filter(Boolean).map(instrument);
  if(url.pathname==='/api/quotes'){
    const symbols=url.searchParams.get('symbols').split(',');
    return {quotes:symbols.map(c=>roster.get(c)).filter(Boolean).map(daily),indices:[],missing:symbols.filter(c=>!roster.has(c)),fetchedAt:new Date().toISOString()};
  }
  if(url.pathname==='/api/history'){
    const points=await history(url.searchParams.get('symbol'));return {points,warning:'歷史日線資料：FinMind。'};
  }
  if(url.pathname.startsWith('/api/monitor')){
    if(body.action){
      if(body.action!=='selection')throw Error('此功能需要本機盤中行情服務。');
      s.symbols=[...new Set(body.symbols.filter(c=>roster.has(c)))];localStorage.setItem(key,JSON.stringify(s));
    }
    return {running:false,config:{scope:'selected',symbols:s.symbols,instruments:instruments(s.symbols),thresholdLots:100},availableInstruments:[...roster.values()].map(instrument),universe:{total:roster.size},date:'未連接盤中行情',events:[],counts:[],rows:[],pinnedEventIds:[],automation:{enabled:false}};
  }
  if(url.pathname==='/api/paper/events')return {events:[],date:'未連線',error:'盤中成交明細尚無資料。'};
  if(url.pathname.startsWith('/api/paper')){
    if(body.action==='add'){
      if(!roster.has(body.code))throw Error('查無這個商品代碼。');
      if(s.cards.includes(body.code))throw Error('此商品已在卡片中。');
      if(s.cards.length>=12)throw Error('最多可保留 12 張監控卡片。');
      s.cards.push(body.code);localStorage.setItem(key,JSON.stringify(s));
    }else if(body.action==='remove'){s.cards=s.cards.filter(c=>c!==body.code);localStorage.setItem(key,JSON.stringify(s));}
    else if(body.action==='place'){
      if(body.trigger!=='market'||body.tradeMode!=='cash')throw Error('此類委託需要盤中行情。');
      const q=roster.get(body.code),lots=body.quantityLots;
      if(!s.cards.includes(body.code)||!(q?.close>0)||!['buy','sell'].includes(body.side)||!Number.isInteger(lots)||lots<1||lots>1000)throw Error('請確認商品、收盤價與張數。');
      const save=()=>{
        const k='capital-desk:pages:paper:v1',list=JSON.parse(localStorage.getItem(k)||'[]');
        const held=list.filter(r=>r.code===q.code).reduce((n,r)=>n+(r.side==='buy'?r.lots:-r.lots),0);
        if(body.side==='sell'&&lots>held)throw Error('可賣持倉為 '+held+' 張。');
        list.push({code:q.code,name:q.name,side:body.side,lots,price:q.close,date:q.date,createdAt:new Date().toISOString()});localStorage.setItem(k,JSON.stringify(list));
      };
      if(navigator.locks)await navigator.locks.request('capital-desk:pages:paper:v1',save);else save();
    }else if(body.action)throw Error('條件委託需要本機盤中行情服務。');
    return {watchlist:instruments(s.cards),quotes:s.cards.map(c=>roster.get(c)).filter(Boolean).map(daily),counts:[],fills:records(),orders:[],autoOrders:[],monitor:{running:false,thresholdLots:100}};
  }
  throw Error('目前功能未連線。');
}
export async function api(path,options={}){
  try{return Response.json(await dispatch(path,options));}
  catch(e){return Response.json({error:e.message},{status:400});}
}
export function status(){
  $('notice-text').textContent='公開版顯示最近發佈的日行情。未連接本機群益服務，盤中報價、訊號與自動委託不更新。';
  $('mode-label').textContent='日行情快照';$('quote-state').textContent='依資料日期顯示最近收盤價';
  $('side-status').textContent='公開日行情 · COM 需本機版';
}
export function monitorStatus(){
  $('monitor-status').textContent='未連線 · 盤中監控不更新';
  $('monitor-auto-status').textContent='未連線 · 開盤自動監控不可用';
  $('monitor-coverage').textContent='可勾選與儲存商品，盤中訊號需本機服務。';
  for(const id of ['monitor-buy-total','monitor-sell-total','monitor-unknown-total'])$(id).textContent='—';
  $('monitor-scope').textContent='此處保留瀏覽器的選股清單。';
  for(const id of ['monitor-start','monitor-pause','monitor-clear','monitor-auto-start','monitor-export'])$(id).disabled=true;
}
export function init(){
  $('current-user').textContent='公開行情訪客';
  $('logout').textContent='群益登入與本機版';
  const setup=document.createElement('dialog');
  setup.style.cssText='max-width:min(440px,90vw);margin:auto;padding:24px;border:0;border-radius:16px;line-height:1.8';
  setup.innerHTML='<h2>在 Windows 使用群益 COM</h2>'+
    '<p>公開網站無法檢查這台電腦的元件。請先啟動本機服務，再開啟本機版驗證。</p>'+
    '<ol><li><a href="https://github.com/wangdriver1-lgtm/capital-desk/archive/refs/heads/main.zip">下載工作台 ZIP</a> 並解壓縮。</li>'+
    '<li>安裝 Node.js 20 以上版本。群益登入另需 Python 3，位元須與元件相同。執行 <b>start.cmd</b>，首次設定請按 Y 安裝 comtypes。</li>'+
    '<li>保持命令視窗開啟。本機版會自動檢查已註冊的 SKCOM.dll。僅使用公開行情監控時可選訪客模式。</li></ol>'+
    '<a href="http://127.0.0.1:8787/login" target="_blank" rel="noopener noreferrer">已啟動，開啟本機版 ↗</a> <button class="outline" type="button">關閉</button>';
  document.body.append(setup);
  setup.querySelector('button').onclick=()=>setup.close();
  $('logout').onclick=()=>setup.showModal();
  $('notice-text').textContent='盤中行情未連線；公開日行情可繼續使用。';
  $('paper-order-mode').disabled=true;$('paper-order-trigger').disabled=true;
  $('paper-order-trigger').options[0].text='最近收盤價（瀏覽器模擬）';
  const info=document.createElement('p');info.className='paper-subtitle';info.textContent='可依收盤價練習買賣；當沖、到價條件與自動出清未連線。紀錄保存在目前瀏覽器。';$('paper-order-form').before(info);
  for(const [id,reason] of [['auto-form','未連線，自動進場及出清不執行。']]){
    const form=$(id),fields=document.createElement('fieldset');fields.disabled=true;fields.style.display='contents';
    fields.append(...form.childNodes);form.append(fields);
    const note=document.createElement('p');note.className='paper-subtitle';note.textContent=reason;form.before(note);
  }
}
