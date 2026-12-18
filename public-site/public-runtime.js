import {profileReader,history} from './profile.js';
import {control,snapshot} from './minute-monitor.js';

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
  if(url.pathname==='/api/instruments')return {instruments:[...roster.values()].map(instrument)};
  if(url.pathname==='/api/quotes'){
    const symbols=url.searchParams.get('symbols').split(',');
    return {quotes:symbols.map(c=>roster.get(c)).filter(Boolean).map(daily),indices:[],missing:symbols.filter(c=>!roster.has(c)),fetchedAt:new Date().toISOString()};
  }
  if(url.pathname==='/api/history'){
    const points=await history(url.searchParams.get('symbol'));return {points,warning:'歷史日線資料：FinMind。'};
  }
  if(url.pathname.startsWith('/api/monitor')){
    const symbols=body.symbols ? [...new Set(body.symbols.filter(c=>roster.has(c)))] : s.symbols;
    control(body,instruments(symbols),s);
    const result=snapshot();
    if(body.action){
      s.symbols=result.config.symbols;
      s.thresholdLots=result.config.thresholdLots;
      s.auto=result.automation.enabled;
      localStorage.setItem(key,JSON.stringify(s));
    }
    return {...result,availableInstruments:[...roster.values()].map(instrument),universe:{total:roster.size}};
  }
  const monitor=snapshot();
  if(url.pathname==='/api/paper/events')return {events:monitor.events.filter(e=>e.code===url.searchParams.get('code')).sort((a,b)=>b.at-a.at),date:monitor.date,error:monitor.error};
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
    const quotes=s.cards.filter(code=>roster.has(code)).map(code=>monitor.rows.find(r=>r.code===code)||daily(roster.get(code)));
    return {watchlist:instruments(s.cards),quotes,counts:monitor.counts,fills:records(),orders:[],autoOrders:[],monitor:{running:monitor.running,thresholdLots:monitor.config.thresholdLots,date:monitor.date}};
  }
  throw Error('目前功能未連線。');
}
export async function api(path,options={}){
  try{return Response.json(await dispatch(path,options));}
  catch(e){return Response.json({error:e.message},{status:400});}
}
export function status(){
  $('notice-text').textContent='行情總覽與手動模擬使用日收盤價。大量買賣監控採鉅亨網分鐘資料，可能延遲。請保持網頁開啟。';
  $('mode-label').textContent='日行情快照';$('quote-state').textContent='依資料日期顯示最近收盤價';
  $('side-status').textContent='公開日行情 · COM 需本機版';
}
export function monitorStatus(state){
  if(state.status)$('monitor-status').textContent=state.status;
  $('monitor-progress').hidden=true;
  $('monitor-coverage').textContent='每分鐘更新 · 只查詢已套用的股票 · 背景分頁可能延遲';
}
export function init(){
  const desktop='http://127.0.0.1:8789/desktop/';
  const destination=()=>({'#market':'/','#screen':'/screen'}[location.hash]||'/monitor');
  const openDesktop=()=>desktop+'open?next='+encodeURIComponent(destination());
  if(!new URLSearchParams(location.search).has('public') && /Windows/i.test(navigator.userAgent)){
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    // A late permission response must not interrupt work in the public workspace.
    window.addEventListener('pointerdown',cancel,{once:true});
    window.addEventListener('keydown',cancel,{once:true});
    fetch(desktop+'ready',{credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)])})
      .then(response=>response.ok?response.json():null)
      .then(info=>{
        if(!controller.signal.aborted&&info?.application==='capital-desk'&&info.protocol===1)location.replace(openDesktop());
      }).catch(()=>{}).finally(()=>{
        window.removeEventListener('pointerdown',cancel);
        window.removeEventListener('keydown',cancel);
      });
  }
  document.querySelector('.monitor-explanation strong').textContent='分鐘成交量監控 · 免安裝 COM';
  document.querySelector('.monitor-explanation p').textContent='每分鐘向鉅亨網查詢勾選的代碼。已結束的一分鐘內，總成交張數達門檻即記一次。相鄰分鐘收盤價上升推估為買入，下降推估為賣出，持平則方向未明。無法識別單筆大單。';
  document.querySelector('.monitor-automation p:last-child').textContent='請保持此分頁開啟。啟用後平日台北時間 09:00 至 13:35 自動查詢。休市或缺少近期成交時不計數。';
  document.querySelector('.monitor-help').textContent='首次查詢只建立基準。資料可能延遲，間隔缺漏時重建基準。統計保留在此分頁，關閉分頁即停止。';
  $('current-user').textContent='公開行情訪客';
  $('logout').textContent='連接本機版';
  const setup=document.createElement('dialog');
  setup.style.cssText='max-width:min(440px,90vw);margin:auto;padding:24px;border:0;border-radius:16px;line-height:1.8';
  setup.innerHTML='<h2>連接 Windows 背景服務</h2>'+
    '<p>安裝一次，往後登入 Windows 時自動執行。允許瀏覽器存取本機網路後，重新開啟這個網站就會自動進入本機工作台。</p>'+
    '<p><a href="https://github.com/wangdriver1-lgtm/capital-desk/releases/latest/download/CapitalDesk-Setup.exe">下載 Windows 64 位元安裝套件</a></p>'+
    '<p>監控可直接使用。群益登入需另行<a href="https://www.capital.com.tw/apiforum/downloads" target="_blank" rel="noopener">安裝官方 64 位元 COM</a>。本機紀錄依 Windows 使用者保存，公開版的瀏覽器紀錄可由「切回公開版」查看。</p>'+
    '<p><a id="desktop-open" rel="noreferrer">已安裝，直接開啟本機版 ↗</a></p>'+
    '<a href="http://127.0.0.1:8787/login" rel="noreferrer">開啟舊版本機服務</a> <button class="outline" type="button">關閉</button>';
  document.body.append(setup);
  setup.querySelector('button').onclick=()=>setup.close();
  $('logout').onclick=()=>{$('desktop-open').href=openDesktop();setup.showModal();};
  status();
  $('paper-order-mode').disabled=true;$('paper-order-trigger').disabled=true;
  $('paper-order-trigger').options[0].text='最近收盤價（瀏覽器模擬）';
  const info=document.createElement('p');info.className='paper-subtitle';info.textContent='可依收盤價練習買賣；當沖、到價條件與自動出清未連線。紀錄保存在目前瀏覽器。';$('paper-order-form').before(info);
  for(const [id,reason] of [['auto-form','未連線，自動進場及出清不執行。']]){
    const form=$(id),fields=document.createElement('fieldset');fields.disabled=true;fields.style.display='contents';
    fields.append(...form.childNodes);form.append(fields);
    const note=document.createElement('p');note.className='paper-subtitle';note.textContent=reason;form.before(note);
  }
}
