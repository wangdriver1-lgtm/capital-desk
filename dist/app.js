import {openInstrument,loadScreen,setPlannerReader,setOverviewReader} from './planner.js';
import {initMonitor} from './monitor-ui.js';
import {initAccountUI} from './account-ui.js';
import {initPaperUI} from './paper-ui.js';
const pages=document.documentElement.dataset.host==='pages'?await import('./public-runtime.js'):null;
if(pages){pages.init();setPlannerReader(pages.planner);}else await initAccountUI();
const workspaceFetch=pages?.api||globalThis.fetch.bind(globalThis);
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const defaults=[['2330','台積電'],['2317','鴻海'],['2454','聯發科'],['2308','台達電'],['2881','富邦金'],['0050','元大台灣50']];
const empty=([code,name])=>({code,name,price:null,reference:null,open:null,high:null,low:null,volume:null,date:null,quoteTime:null});
let stocks=defaults.map(empty),selected='2330',indices=[],range=20,loading=false,snapshot=null,logs=[],lastError=null;
const history=new Map(),historyPending=new Map(),historyErrors=new Map();
try{const saved=JSON.parse(localStorage.getItem('public-market-watchlist'));if(Array.isArray(saved)&&saved.length&&saved.length<=30&&saved.every(s=>Array.isArray(s)&&/^[0-9A-Z]{4,6}$/.test(s[0])&&typeof s[1]==='string')){stocks=saved.map(empty);selected=stocks[0].code;}}catch{}
const nf=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const fmt=n=>n==null?'—':nf.format(n),signed=n=>n==null?'—':`${n>=0?'+':''}${n.toFixed(2)}`;
const change=s=>s?.price!=null&&s.reference>0?(s.price-s.reference)/s.reference*100:null;
const cls=n=>n==null?'':n>=0?'positive':'negative';
const current=()=>stocks.find(s=>s.code===selected)||stocks[0];
const clock=()=>new Date().toLocaleTimeString('zh-TW',{hour12:false,timeZone:'Asia/Taipei'});
function stamp(date){return date?new Date(date).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'尚未取得';}
function text(el,value){el.textContent=value;}
function toast(message){text($('#toast'),message);$('#toast').classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').classList.remove('show'),4000);}
function log(message){logs.unshift({time:clock(),message});logs=logs.slice(0,3);$('#activity').replaceChildren(...logs.map(x=>{const row=document.createElement('div');row.className='activity-row';const time=document.createElement('span');time.className='activity-time';text(time,x.time);const msg=document.createElement('span');text(msg,x.message);row.append(time,document.createElement('i'),msg);return row;}));}
async function api(path){let response;try{response=await workspaceFetch('/api/'+path,{signal:AbortSignal.timeout(30000)});}catch{throw Error('無法連接本機行情服務，請確認網路與服務是否運行。');}if(response.status===401){location.assign('/login?next='+encodeURIComponent(location.pathname==='/monitor'?'/monitor':'/'));throw Error('登入已到期，請重新登入。');}let data;try{data=await response.json();}catch{throw Error('本機行情服務未就緒，請從 start.ps1 啟動。');}if(!response.ok)throw Error(data.error||'行情來源暫時無法使用。');return data;}
function renderMetrics(){const labels=[['t00','加權指數','TAIEX'],['o00','櫃買指數','TPEX'],['t13','電子類指數','ELECTRONICS'],['t17','金融保險指數','FINANCE']];$('#metrics').replaceChildren(...labels.map(([code,name,tag])=>{const s=indices.find(i=>i.code===code),c=change(s),card=document.createElement('article');card.className='metric';card.innerHTML=`<div class="metric-name">${name}<small>${tag}</small></div><div class="metric-value">${fmt(s?.price)}</div><div class="metric-change ${cls(c)}">${c==null?(pages?'未連線・指數不更新':'等待公開資料'):`${c>=0?'↗':'↘'} ${signed(c)}%`}</div><small class="quote-date"></small>`;text(card.querySelector('.quote-date'),s?.date?`${s.date} ${s.quoteTime||''}`:'來源：TWSE MIS');return card;}));}
function renderList(){const query=normalizeSearch($('#search').value);$('#stocks').replaceChildren(...stocks.filter(s=>matchScore(s,query)>=0).map(s=>{const b=document.createElement('button');b.className=`stock-row ${s.code===selected?'selected':''}`;b.innerHTML=`<span><strong></strong><small></small></span><span class="stock-numbers ${cls(change(s))}"><strong>${fmt(s.price)}</strong><small>${s.unavailable?'來源暫缺':s.price==null?'暫無成交價':`${signed(change(s))}%`}</small></span>`;text(b.querySelector('strong'),s.name);text(b.querySelector('small'),s.code);b.onclick=()=>{selected=s.code;renderList();renderDetail();loadHistory(s.code);openInstrument(s);};return b;}));if(query){
  const find=document.createElement('button');find.type='button';find.className='find-more';
  text(find,'＋ 搜尋全部商品並新增');find.onclick=()=>openAdd($('#search').value.trim());
  $('#stocks').append(find);
}text($('#watch-count'),stocks.length);}
function renderDetail(){const s=current(),c=change(s);text($('#stock-name'),s.name);text($('#stock-code'),s.code);text($('.exchange'),s.exchange||(s.market==='otc'?'TPEx':s.market==='tse'?'TWSE':'—'));text($('#stock-price'),fmt(s.price));$('#stock-price').className=cls(c);text($('#stock-change'),s.price==null?'來源暫無最新成交價':s.reference==null?'漲跌參考價暫缺':`${signed(s.price-s.reference)} (${signed(c)}%)`);$('#stock-change').className=cls(c);text($('#quote-time'),s.date?`${s.date} ${s.quoteTime||'時間未提供'}${s.unavailable?'（來源暫缺，保留舊值）':''}`:'等待來源資料');
$('#stock-stats').replaceChildren(...[['開盤',fmt(s.open)],['最高',fmt(s.high)],['最低',fmt(s.low)],['昨收參考',fmt(s.reference)],['累計成交量',s.volume==null?'—':`${s.volume.toLocaleString()} 張`],['行情日期',s.date||'等待回報']].map(([k,v])=>{const d=document.createElement('div');d.className='stat';const b=document.createElement('b');text(b,v);d.append(k,b);return d;}));$('#official-stock').href=`https://mis.twse.com.tw/stock/fibest.jsp?stock=${encodeURIComponent(s.code)}`;drawChart();}
function drawChart(){const item=history.get(selected),error=historyErrors.get(selected);if(!item){$('#chart').innerHTML=`<div class="empty-chart">${error?'官方日成交資料暫時無法載入':'正在讀取官方日成交資料…'}</div>`;text($('#history-caption'),error||'走勢顯示實際每日收盤價，不產生模擬資料。');return;}
const points=item.points.slice(-range);if(!points.length){$('#chart').innerHTML='<div class="empty-chart">此商品尚無日成交資料</div>';return;}
const vals=points.map(p=>p.close);let min=Math.min(...vals),max=Math.max(...vals);const pad=(max-min)*.15||max*.005||1;min-=pad;max+=pad;const w=600,h=260,left=9,right=65,top=12,bottom=30,pw=w-left-right,ph=h-top-bottom,y=v=>top+(max-v)/(max-min)*ph;
const coords=points.map((p,i)=>[left+i/Math.max(1,points.length-1)*pw,y(p.close)]),path=coords.map((p,i)=>`${i?'L':'M'}${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(' '),color=vals.at(-1)>=vals[0]?'#c46b60':'#458873';
const grid=Array.from({length:5},(_,i)=>{const yy=top+i*ph/4;return `<line x1="${left}" x2="${w-right}" y1="${yy}" y2="${yy}" stroke="#edf0e9" stroke-dasharray="3 4"/><text x="${w-right+10}" y="${yy+3}" font-size="9" fill="#91a080">${fmt(max-i*(max-min)/4)}</text>`;}).join('');
const labelIndices=[...new Set([0,Math.floor((points.length-1)/2),points.length-1])];
$('#chart').innerHTML=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${points[0].date} 至 ${points.at(-1).date} 官方每日收盤價"><defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".15"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${path} L${coords.at(-1)[0]},${h-bottom} L${left},${h-bottom} Z" fill="url(#area)"/><path d="${path}" fill="none" stroke="${color}" stroke-width="1.8"/>${coords.map((p,i)=>`<circle cx="${p[0]}" cy="${p[1]}" r="3" fill="${color}"><title>${points[i].date} 收盤 ${fmt(points[i].close)}</title></circle>`).join('')}${labelIndices.map(i=>`<text x="${coords[i][0]}" y="${h-5}" text-anchor="${i===0?'start':i===points.length-1?'end':'middle'}" font-size="9" fill="#91a080">${points[i].date.slice(5)}</text>`).join('')}</svg>`;
text($('#chart-badge'),error||item.stale?'日資料快取':'官方日成交');text($('#history-caption'),`${points[0].date} 至 ${points.at(-1).date}，共 ${points.length} 個交易日；每日收盤價。${error?'更新失敗，保留上次走勢。':item.warning||''}`);}
function loadHistory(code,force=false){
  if(historyPending.has(code))return historyPending.get(code);
  const old=history.get(code);
  if(!force&&old&&Date.now()-old.received<600000)return Promise.resolve(old);
  if(code===selected)drawChart();
  const task=api('history?symbol='+encodeURIComponent(code)).then(result=>{
    history.set(code,{...result,received:Date.now()});
    historyErrors.delete(code);
    if(result.stale)historyErrors.set(code,result.warning);
    return result;
  }).catch(err=>{
    historyErrors.set(code,err.message);
    log(code+' 日成交走勢暫時無法更新');
    return old;
  }).finally(()=>{
    historyPending.delete(code);
    if(selected===code)drawChart();
  });
  historyPending.set(code,task);
  return task;
}

// Only use market snapshots here. Order and fill prices are not current quotes.
setOverviewReader((code,retry)=>{
  const stock=stocks.find(s=>s.code===code);
  const daily=stock?loadHistory(code,retry&&historyErrors.has(code))
    :api('history?symbol='+encodeURIComponent(code)).catch(()=>null);
  const quote=(!stock?.date||stock.unavailable||retry)
    ?api('quotes?symbols='+encodeURIComponent(code)).then(r=>{
      const row=r.quotes.find(q=>q.code===code);
      return row&&{...row,unavailable:r.stale};
    }).catch(()=>null)
    :null;
  return {stock,daily,quote,history:history.get(code),stale:!!(stock&&(lastError||snapshot?.stale||historyErrors.has(code)))};
});
function renderStatus(){text($('#fetch-time'),snapshot?stamp(snapshot.fetchedAt):'尚未取得');text($('#side-status'),lastError?'公開行情更新失敗':snapshot?.stale?'公開行情快取資料':snapshot?'免券商帳號公開行情':'正在載入公開行情');text($('#mode-label'),lastError?'行情更新失敗':'免券商帳號真實行情');text($('#quote-state'),loading?'正在查詢公開行情…':lastError?'更新失敗，30 秒後重試':snapshot?.stale?'更新失敗，保留來源快取':'每 30 秒查詢公開行情');
text($('#notice-text'),lastError?`${lastError} ${snapshot?'目前保留上次資料，請留意原始行情時間。':'尚未取得真實報價，不會填入示範數據。'}`:snapshot?.stale?`${snapshot.warning} 請留意行情日期。`:`${snapshot?.missing?.length?`部分商品未回傳行情：${snapshot.missing.join('、')}。`:''}公開行情可能延遲，非券商逐筆即時串流；以各商品行情時間為準，盤後或休市顯示最近一筆資料。`);$('#notice-text').classList.toggle('data-error',!!lastError||!!snapshot?.stale);$('#refresh').disabled=loading;text($('#refresh'),loading?'查詢中…':'↻　更新行情');if(pages)pages.status();}
async function refresh(manual=false){if(loading)return;loading=true;renderStatus();try{const requested=stocks.slice();const result=await api(`quotes?symbols=${requested.map(s=>s.code).join(',')}`);snapshot=result;indices=result.indices;for(const s of requested){const q=result.quotes.find(q=>q.code===s.code);if(q)Object.assign(s,q,{unavailable:false});else s.unavailable=true;}lastError=null;renderMetrics();renderList();renderDetail();if(manual||!logs.some(l=>l.message.startsWith('已取得')))log(result.stale?'來源暫時無法更新，使用上次真實快取':`已取得 ${result.quotes.length} 檔公開行情與 ${result.indices.length} 項指數`);if(manual)toast(result.stale?'顯示上次成功取得的資料':result.cached?'已讀取真實行情快取，來源每 30 秒查詢一次':'行情已更新');}catch(err){if(lastError!==err.message)log(err.message);lastError=err.message;}finally{loading=false;renderStatus();}loadHistory(selected,manual);}
function showSources(){$('#settings').showModal();}
['#settings-nav','#connect-top','#source-details','#setup-guide'].forEach(id=>$(id).onclick=showSources);
$$('[data-close]').forEach(b=>b.onclick=()=>document.getElementById(b.dataset.close).close());
$('#stock-name').onclick=()=>openInstrument(current());
$('#search').oninput=renderList;
$$('[data-range]').forEach(b=>b.onclick=()=>{range=Number(b.dataset.range);$$('[data-range]').forEach(n=>n.classList.toggle('selected',n===b));drawChart();});

function normalizeSearch(value){
  return value.normalize('NFKC').toUpperCase().replaceAll('臺','台').replace(/\s+/g,'');
}
function matchScore(item,query){
  const code=item.code,name=normalizeSearch(item.name);
  if(query===code||query===name)return 0;
  if(code.startsWith(query)||name.startsWith(query))return 1;
  if((code+name).includes(query)||(name+code).includes(query))return 2;
  const mixed=query.match(/^(\d+)(\D.*)$/);
  if(mixed&&code.includes(mixed[1])&&name.includes(mixed[2]))return 2;
  // Allow skipped characters in names, but keep numeric searches contiguous.
  if(/^\d+$/.test(query))return -1;
  let i=0;
  for(const c of name)if(c===query[i])i++;
  return i===query.length?3:-1;
}
const addDialog=$('#add-dialog'),input=$('#new-code'),choices=$('#add-choices'),submit=$('#add-submit');
let catalogTask,listing,searchFailed=false,adding=false;
function loadListing(){
  if(!catalogTask){
    searchFailed=false;
    catalogTask=api('instruments').then(data=>{listing=data;}).catch(()=>{
      searchFailed=true;
      catalogTask=null;
    });
  }
  return catalogTask;
}
function searchItems(query){
  if(!query||!listing)return [];
  return listing.instruments.map(item=>({item,rank:matchScore(item,query)}))
    .filter(r=>r.rank>=0).sort((a,b)=>a.rank-b.rank||a.item.code.localeCompare(b.item.code));
}
function showChoices(){
  const query=normalizeSearch(input.value);
  const matches=searchItems(query);
  const status=$('#add-status');
  choices.replaceChildren();
  $('#add-upgrade').hidden=!searchFailed||!!pages;
  if(searchFailed){text(status,'清單暫時無法載入，仍可輸入完整代碼查詢。');return;}
  if(!listing){text(status,'正在載入商品清單…');return;}
  const prefix=listing.partial?'部分清單暫缺。':'';
  if(!query){text(status,prefix+'可輸入部分代碼或名稱，例如 528、宜鼎。');return;}
  if(!matches.length){text(status,prefix+'找不到符合的商品，請換個關鍵字或輸入完整代碼。');return;}
  text(status,prefix+'找到 '+matches.length+' 檔'+(matches.length>20?'，顯示前 20 檔':'')+'，點選即可加入。');
  for(const {item} of matches.slice(0,20)){
    const saved=stocks.some(s=>s.code===item.code);
    const row=document.createElement('button');
    row.type='button';
    row.disabled=saved||adding;
    row.dataset.code=item.code;
    for(const part of [item.code,item.name,item.market==='otc'?'上櫃':'上市',saved?'已加入':'＋ 加入']){
      const span=document.createElement('span');text(span,part);row.append(span);
    }
    row.onclick=()=>addItem(item.code,item);
    choices.append(row);
  }
  choices.scrollTop=0;
}
function openAdd(value=''){
  text($('#add-error'),'');
  input.value=value;
  addDialog.showModal();
  input.focus();
  loadListing().then(showChoices);
  showChoices();
}
$('#add-stock').onclick=()=>openAdd($('#search').value.trim());
input.oninput=()=>{text($('#add-error'),'');showChoices();};
input.onkeydown=e=>{
  if(e.key==='ArrowDown'&&!e.isComposing){e.preventDefault();choices.querySelector('button:enabled')?.focus();}
};
choices.onkeydown=e=>{
  if(!['ArrowUp','ArrowDown'].includes(e.key))return;
  e.preventDefault();
  const buttons=[...choices.querySelectorAll('button:enabled')],i=buttons.indexOf(e.target);
  if(e.key==='ArrowUp')(buttons[i-1]||input).focus();
  else buttons[i+1]?.focus();
};
async function addItem(code,item){
  if(adding||!addDialog.open)return;
  const error=$('#add-error');
  if(stocks.some(s=>s.code===code)){text(error,'此商品已在自選清單中。');return;}
  if(stocks.length>=30){text(error,'最多可加入 30 檔商品。');return;}
  adding=submit.disabled=input.disabled=true;
  text(error,'');
  text(submit,'正在查詢…');
  const signal=new AbortController();
  addDialog.addEventListener('close',()=>signal.abort(),{once:true});
  try{
    let quote;
    try{
      const result=await api('quotes?symbols='+encodeURIComponent(code));
      quote=result.quotes.find(q=>q.code===code);
    }catch(err){if(!item)throw err;}
    if(signal.signal.aborted||!addDialog.open)return;
    if(!quote&&!item)throw Error('查無此代碼或行情暫缺，請確認代碼及本機程式版本。');
    const stock=quote?{...quote,unavailable:false}:{...empty([code,item.name]),market:item.market,unavailable:true};
    stocks.push(stock);
    selected=code;
    try{localStorage.setItem('public-market-watchlist',JSON.stringify(stocks.map(s=>[s.code,s.name])));}catch{}
    $('#search').value='';
    addDialog.close();
    renderList();renderDetail();loadHistory(code);
    const message='已加入 '+code+' '+stock.name+(quote?'':'，行情暫缺，稍後再更新。');
    toast(message);log(message);refresh();
  }catch(err){text(error,err.message);}
  finally{adding=submit.disabled=input.disabled=false;text(submit,'查詢並加入');}
}
$('#add-form').onsubmit=async e=>{
  e.preventDefault();
  const query=normalizeSearch(input.value);
  if(!query||adding)return;
  if(!/^[0-9]{4,6}[A-Z]?$/.test(query))await catalogTask;
  if(!addDialog.open||query!==normalizeSearch(input.value))return;
  const matches=searchItems(query);
  const exact=matches.filter(r=>r.rank===0);
  if(/^\d{4,6}[A-Z]?$/.test(query)&&query.length<=6){
    await addItem(query,exact.find(r=>r.item.code===query)?.item);
  }else if(exact.length===1||matches.length===1){
    await addItem(matches[0].item.code,matches[0].item);
  }else{
    text($('#add-error'),matches.length?'請點選要加入的商品。':'請輸入有效的商品代碼或名稱。');
  }
};

document.addEventListener('keydown',e=>{if(e.key==='/'&&!['INPUT','SELECT','TEXTAREA'].includes(document.activeElement.tagName)&&!document.querySelector('dialog[open]')){e.preventDefault();$('#search').focus();}});
renderMetrics();renderList();renderDetail();text($('#clock'),clock());setInterval(()=>text($('#clock'),clock()),1000);log('免券商帳號看盤已啟動，正在查詢公開資料');refresh();loadHistory(selected);if(!pages)setInterval(()=>{if(!document.hidden)refresh();},30000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
const monitorUI=initMonitor({toast,fetch:workspaceFetch,pages});
const paperUI=initPaperUI({toast,fetch:workspaceFetch,pages});
function showView(view,push=true){
  const monitoring=view==='monitor',screen=view==='screen';$('#screen-view').hidden=!screen;$('#refresh').hidden=screen;$('.notice').hidden=screen;$('#screen-nav').classList.toggle('active',screen);$('#market-view').hidden=monitoring||screen;$('#monitor-view').hidden=!monitoring;
  $('#market-nav').classList.toggle('active',!monitoring&&!screen);$('#monitor-nav').classList.toggle('active',monitoring);
  text($('#breadcrumb'),monitoring?'大量買賣監控':'行情總覽');
  text($('#page-title'),monitoring?'大量買賣監控.':'行情總覽.');
  text($('#page-description'),monitoring?'設定張數門檻，累計觀測到的大量買入與賣出訊號。':'登入網站後，直接查看公開市場資料。');
  if(screen){text($('#breadcrumb'),'每日選股');text($('#page-title'),'每日選股');text($('#page-description'),'查看最近交易日的入選商品與觀察價位。');loadScreen();}
  if(push)window.history.pushState({},'',pages?'#'+view:screen?'/screen':monitoring?'/monitor':'/');
  if(monitoring){monitorUI.update();paperUI.update();}window.scrollTo({top:0,behavior:'smooth'});
}
$('#screen-nav').onclick=()=>showView('screen');
$('#market-nav').onclick=()=>showView('market');$('#monitor-nav').onclick=()=>showView('monitor');
$('#refresh').onclick=()=>{if(!$('#screen-view').hidden){loadScreen();return;}refresh(true);if(!$('#monitor-view').hidden)monitorUI.update();};
window.addEventListener('popstate',()=>showView(pages?location.hash.slice(1)||'market':location.pathname==='/screen'?'screen':location.pathname==='/monitor'?'monitor':'market',false));
showView(pages?location.hash.slice(1)||'market':location.pathname==='/screen'?'screen':location.pathname==='/monitor'?'monitor':'market',false);
