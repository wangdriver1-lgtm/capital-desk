import {rankMonitorStocks} from './monitor-ranking.js';
const $=s=>document.querySelector(s);
const num=n=>n==null?'—':Number(n).toLocaleString('en-US',{maximumFractionDigits:2});
const when=value=>value?new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'—';
const sideText={buy:'買入訊號（推估）',sell:'賣出訊號（推估）',unknown:'方向未明'};
function cell(row,value,className=''){const td=document.createElement('td');td.textContent=value;td.className=className;row.append(td);}
function empty(body,span,message){body.replaceChildren();const row=document.createElement('tr');const td=document.createElement('td');td.colSpan=span;td.className='empty';td.textContent=message;row.append(td);body.append(row);}
export function initMonitor({toast}){
  let state=null,busy=false,fetching=false,clientError=null,revision=0,page=1,ranked=[];
  const pageSize=50;
  async function request(action=null,extra={}){
    const response=await fetch(action?'/api/monitor/control':extra.export?'/api/monitor?export=1':'/api/monitor',{method:action?'POST':'GET',headers:action?{'Content-Type':'application/json','X-Capital-Client':'workspace'}:{},body:action?JSON.stringify({action,...extra}):undefined,signal:AbortSignal.timeout(20000)});
    if(response.status===401){location.assign('/login?next=/monitor');throw Error('登入已到期，請重新登入。');}
    const body=await response.json();if(!response.ok)throw Error(body.error||'無法更新監控狀態');return body;
  }
  function render(){
    if(!state)return;
    const totals=state.counts.reduce((n,c)=>({buy:n.buy+c.buy,sell:n.sell+c.sell,unknown:n.unknown+c.unknown}),{buy:0,sell:0,unknown:0});
    for(const side of ['buy','sell','unknown'])$(`#monitor-${side}-total`).textContent=num(totals[side]);
    $('#monitor-stock-total').textContent=state.config.scope==='all'?state.config.symbols.length:'載入中';$('#monitor-date').textContent=state.date;
    $('#monitor-last-poll').textContent=state.lastPollAt?`最近觀測 ${when(state.lastPollAt)}`:'尚未觀測';
    $('#monitor-status').textContent=state.running?(state.scan?.active?`全市場掃描中・${state.scan.completedBatches} / ${state.scan.totalBatches} 批`:state.error?'監控中・部分資料缺漏':'監控中・等待下一輪掃描'):'已暫停・按開始監控全部上市、上櫃個股';
    $('#monitor-status').classList.toggle('running',state.running&&!state.error);
    $('#monitor-error').textContent=[clientError,state.error,state.storageError,state.automation?.error,state.automation?.storageError].filter(Boolean).join(' ');
    const automation=state.automation;$('#monitor-auto-start').checked=!!automation?.enabled;$('#monitor-auto-start').disabled=busy;
    const automaticStatus={checking:'正在確認今日盤中成交',monitoring:'監控中', 'waiting-trade':'等待今日新鮮盤中成交，休市不啟動',retrying:'來源異常，稍後自動重試'};
    $('#monitor-auto-status').textContent=!automation?.enabled?'開盤自動開始已關閉':automation.pausedToday?'今日已手動暫停；下一交易日恢復待命':`開盤自動開始已啟用 · ${automaticStatus[automation.status]||'等待週一至週五 09:00–13:30 的盤中成交'}${automation.lastStartedAt?' · 最近自動開始 '+when(automation.lastStartedAt):''}`;
    $('#monitor-scope').textContent=state.universe?`全部 ${state.universe.total} 檔：上市 ${state.universe.listed}／上櫃 ${state.universe.otc}（含 TDR，不含 ETF）・清單查詢 ${when(state.universe.fetchedAt)}`:'正在載入上市、上櫃公司清單；開始後不使用自選清單';
    const scan=state.scan;$('#monitor-progress').max=scan?.totalBatches||1;$('#monitor-progress').value=scan?.completedBatches||0;
    $('#monitor-coverage').textContent=scan?`${scan.active?'本輪掃描中':scan.interrupted?'掃描已中止':'本輪已完成'}：${scan.completedBatches}/${scan.totalBatches} 批，回傳 ${scan.received}/${scan.totalStocks} 檔，缺漏 ${scan.missing} 檔，失敗 ${scan.failedBatches} 批`:'等待開始全市場掃描；首次資料僅建立基準';
    $('#monitor-pause').disabled=busy||!state.running;$('#monitor-start').disabled=busy;$('#monitor-clear').disabled=busy;
    ranked=rankMonitorStocks(state);renderRanking();
    renderEvents();
  }
  function renderRanking(){
    if(!state)return;
    const query=$('#monitor-stock-search').value.trim().toLowerCase(),market=$('#monitor-market-filter').value,hits=$('#monitor-hits-only').checked;
    const filtered=ranked.filter(r=>(r.code+r.name).toLowerCase().includes(query)&&(market==='all'||r.market===market)&&(!hits||r.buy>0));
    const pages=Math.max(1,Math.ceil(filtered.length/pageSize));page=Math.min(page,pages);
    const body=$('#monitor-stocks');body.replaceChildren();
    for(const item of filtered.slice((page-1)*pageSize,page*pageSize)){
      const row=document.createElement('tr'),q=item.quote;cell(row,num(item.rank));cell(row,`${item.name} ${item.code}`);cell(row,item.market==='otc'?'上櫃':'上市');cell(row,num(q?.price));cell(row,num(q?.volumeLots));
      cell(row,num(item.buy),'positive count-cell');cell(row,num(item.sell),'negative count-cell');cell(row,num(item.unknown));cell(row,!state.running?'已暫停':q?.status||'本輪尚未掃描');cell(row,when(q?.tradeAt));body.append(row);
    }
    if(!filtered.length)empty(body,10,'沒有符合條件的個股。');
    $('#monitor-page-info').textContent=`共 ${filtered.length} 檔・第 ${page} / ${pages} 頁（每頁 ${pageSize} 檔）`;
    $('#monitor-page-prev').disabled=page<=1;$('#monitor-page-next').disabled=page>=pages;
  }
  function renderEvents(){
    if(!state)return;const filter=$('#monitor-filter').value,events=state.events.filter(e=>filter==='all'||e.side===filter),body=$('#monitor-events');
    $('#monitor-event-count').textContent=state.events.length;body.replaceChildren();
    for(const event of events){const row=document.createElement('tr');cell(row,when(event.tradeAt));cell(row,`${event.name} ${event.code}`);cell(row,sideText[event.side]||'方向未明',event.side==='buy'?'positive':event.side==='sell'?'negative':'');cell(row,num(event.price));cell(row,num(event.volumeLots));cell(row,num(event.thresholdLots));cell(row,when(event.observedAt));body.append(row);}
    if(!events.length)empty(body,7,'尚無符合的已觀測訊號。首次快照只建立基準，盤後舊資料不計數。');
  }
  async function update(){
    if(fetching||busy)return;fetching=true;const requestRevision=revision;
    try{const result=await request();if(requestRevision===revision){state=result;clientError=null;render();}}
    catch{$('#monitor-error').textContent='無法讀取監控服務，請檢查本機服務。現有統計未清除。';$('#monitor-status').textContent='監控服務無法連線，狀態未確認';}
    finally{fetching=false;}
  }
  async function control(action,extra={}){
    if(busy)return;busy=true;revision++;$('#monitor-start').disabled=true;$('#monitor-pause').disabled=true;
    try{state=await request(action,extra);clientError=null;render();if(action==='start')toast('監控已開始，首次快照只建立基準；新訊號達標後才計數。');if(action==='pause')toast('監控已暫停，今日不再自動開始；紀錄已保留。');if(action==='reset')toast('當日統計已清除。');if(action==='automation')toast(extra.enabled?'開盤自動開始已啟用，將確認新鮮盤中成交後開始。':'開盤自動開始已關閉；現有監控可另按暫停。');}
    catch(err){clientError=err.message;$('#monitor-error').textContent=err.message;}
    finally{busy=false;if(state)render();}
  }
  $('#monitor-form').onsubmit=e=>{e.preventDefault();control('start',{thresholdLots:Number($('#threshold-lots').value),scope:'all'});};
  for(const id of ['#monitor-stock-search','#monitor-market-filter','#monitor-hits-only'])$(id).addEventListener('input',()=>{page=1;renderRanking();});
  $('#monitor-page-prev').onclick=()=>{page--;renderRanking();};$('#monitor-page-next').onclick=()=>{page++;renderRanking();};
  $('#monitor-pause').onclick=()=>control('pause');$('#monitor-clear').onclick=()=>$('#monitor-reset-dialog').showModal();
  $('#monitor-auto-start').onchange=()=>control('automation',{enabled:$('#monitor-auto-start').checked});
  $('#monitor-confirm-clear').onclick=async()=>{await control('reset');$('#monitor-reset-dialog').close();};
  $('#monitor-filter').onchange=renderEvents;
  $('#monitor-export').onclick=async()=>{
    try{const fresh=await request(null,{export:true});const events=fresh.events;if(!events.length){toast('當日尚無可匯出的觀測明細。');return;}
      const values=[['成交時間','代碼','名稱','方向（推估）','成交價','撮合量（張）','觸發門檻（張）','觀測時間'],...events.map(e=>[when(e.tradeAt),e.code,e.name,sideText[e.side],e.price,e.volumeLots,e.thresholdLots,when(e.observedAt)])];
      const escape=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
      const blob=new Blob(['\ufeff'+values.map(row=>row.map(escape).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`大量成交觀測_${fresh.date}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast(`已匯出本機保留的 ${events.length} 筆當日觀測明細。`);
    }catch{toast('讀取紀錄失敗，請稍後再試。');}
  };
  request().then(s=>{state=s;$('#threshold-lots').value=s.config.thresholdLots;render();}).catch(()=>{$('#monitor-error').textContent='監控服務尚未就緒，請重新啟動本機服務。';});
  const timer=setInterval(()=>{if(!document.hidden&&!$('#monitor-view').hidden)update();},5000);
  window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
  return {update};
}
