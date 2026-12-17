import {instrumentButton,openInstrument} from './planner.js';
const $=s=>document.querySelector(s);
const number=n=>n==null?'—':Number(n).toLocaleString('en-US',{maximumFractionDigits:2});
const time=value=>value?new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'等待行情';
const statuses={waiting:'待觸發',filled:'已模擬成交',cancelled:'已取消',expired:'已到期'};
const sides={buy:'買進',sell:'賣出'},reasons={buyCount:'大量買入次數達標',close:'指定收盤價',market:'最新參考價',upper:'到達上界',lower:'到達下界'};
function condition(o){if(o.trigger==='buyCount')return '當日大量買入 ≥ '+number(o.auto.buyCount)+' 次';if(o.trigger==='close')return '指定收盤價';return o.trigger==='market'?'下一筆最新參考價':o.trigger==='above'?`≥ ${number(o.upperPrice)}`:o.trigger==='below'?`≤ ${number(o.lowerPrice)}`:`≥ ${number(o.upperPrice)} 或 ≤ ${number(o.lowerPrice)}`;}
function cell(row,text,className=''){const td=document.createElement('td');td.append(text instanceof Node?text:String(text));td.className=className;row.append(td);return td;}
function blank(body,colspan,message){const row=document.createElement('tr'),td=cell(row,message,'empty');td.colSpan=colspan;body.replaceChildren(row);}
export function initPaperUI({toast,fetch:fetch=globalThis.fetch.bind(globalThis),pages=null}){
  const drafts=new Map();
  if(!pages){
    document.querySelector('.paper-cards-panel .paper-subtitle').textContent='最多 12 檔，新增後獨立監控，每組最多 5 檔。各卡預設 100 張，儲存後從下一筆新成交套用。移除卡片不會取消模擬單。';
    document.querySelector('.monitor-explanation p').prepend('每個執行緒最多查詢 5 檔，清單與卡片分開執行。');
  }
  let state=null,busy=false,fetching=false,page=1,pending=null,revision=0;
  let detailCode=null,detail=null,detailPage=1,detailRequest=0,detailLoading=false;
  async function request(body){const response=await fetch(body?'/api/paper/control':'/api/paper',{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Capital-Client':'workspace'}:{},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});if(response.status===401){location.assign('/login?next=/monitor');throw Error('登入已到期');}const result=await response.json();if(!response.ok)throw Error(result.error||'模擬交易操作失敗');return result;}
  function render(){if(!state)return;
    $('#paper-error').textContent=[state.error,state.storageError].filter(Boolean).join(' ');$('#paper-update-time').textContent=state.lastPollAt?`最近查詢 ${time(state.lastPollAt)}`:'參考行情每 15 秒查詢';
    if(pages)$('#paper-update-time').textContent='已勾選個股顯示分鐘行情，模擬買賣使用日收盤價';
    const body=$('#paper-cards');
    const editing=body.contains(document.activeElement)?document.activeElement.dataset.thresholdCode:null;
    body.replaceChildren();
    for(const instrument of state.watchlist){const quote=state.quotes.find(q=>q.code===instrument.code),count=state.counts.find(c=>c.code===instrument.code),change=quote?.price!=null&&quote.reference?(quote.price-quote.reference)/quote.reference*100:null;
      const card=document.createElement('article');card.className='paper-stock-card';card.innerHTML='<div class="paper-card-heading"><div><h3></h3><small></small></div><button class="icon-button" aria-label="移除監控卡片">×</button></div><span class="paper-card-price-label">最新成交價（元）</span><div class="paper-card-price"></div><div class="paper-card-counts"><span>大量買入 <b></b></span><span>大量賣出 <b></b></span></div><p class="paper-card-quote"></p><p class="paper-card-time"></p><button type="button" class="paper-card-detail">查看大量買賣時間與張數</button><div class="paper-card-actions"><button class="paper-buy">模擬買進</button><button class="paper-sell">模擬賣出</button></div>';
      card.querySelector('h3').append(instrumentButton(instrument));card.querySelector('small').textContent=`${instrument.code} · ${instrument.market==='otc'?'上櫃':'上市'}`;const price=card.querySelector('.paper-card-price');price.textContent=number(quote?.price);price.classList.add(change==null?'muted':change>=0?'positive':'negative');
      if(pages){card.querySelector('.paper-card-price-label').textContent=quote?.tradeAt?'分鐘收盤價（元）':'最近收盤價（元）';}
      const counts=card.querySelectorAll('.paper-card-counts b');counts[0].textContent=number(count?.buy||0);counts[1].textContent=number(count?.sell||0);
      card.querySelector('.paper-card-quote').textContent=`最新撮合 ${number(quote?.trade?.volumeLots)} 張 · 買賣次數為推估`;
      card.querySelector('.paper-card-time').textContent=`行情時間 ${time(quote?.trade?.updatedAt||quote?.updatedAt)}${state.error?'（更新異常，保留原時間）':''}`;
      if(pages){
        card.querySelector('.paper-card-quote').textContent=quote?.tradeAt?quote.status+' · '+number(quote.volumeLots)+' 張':'請在下方勾選並開始監控';
        card.querySelector('.paper-card-time').textContent=quote?.tradeAt?time(quote.tradeAt):quote?.date?'日行情 '+quote.date:'尚無收盤價';
      }
      if(!pages){
        const form=document.createElement('form');
        form.className='card-threshold';
        form.innerHTML='<label>大量門檻（張）<input type="number" required min="1" max="1000000" step="1" inputmode="numeric"></label><button class="outline" type="submit">儲存</button>';
        const input=form.querySelector('input');
        input.dataset.thresholdCode=instrument.code;
        input.setAttribute('aria-label',instrument.code+' 大量門檻（張）');
        input.value=drafts.get(instrument.code)??instrument.thresholdLots??100;
        input.oninput=()=>drafts.set(instrument.code,input.value);
        form.onclick=event=>event.stopPropagation();
        form.onsubmit=async event=>{
          event.preventDefault();
          const thresholdLots=input.valueAsNumber;
          if(await control({action:'threshold',code:instrument.code,thresholdLots})){
            drafts.delete(instrument.code);
            toast(instrument.code+' 大量門檻已儲存為 '+number(thresholdLots)+' 張');
          }
        };
        card.querySelector('.paper-card-counts').before(form);
      }
      const detailButton=card.querySelector('.paper-card-detail');detailButton.setAttribute('aria-label',`查看 ${instrument.name} ${instrument.code} 大量買賣紀錄`);detailButton.onclick=()=>openDetail(instrument);
      card.onclick=event=>{if(!event.target.closest('button,a,input,select'))openInstrument(instrument);};
      card.querySelector('.icon-button').setAttribute('aria-label',`移除 ${instrument.code} 監控卡片`);card.querySelector('.icon-button').onclick=()=>control({action:'remove',code:instrument.code});
      for(const side of ['buy','sell'])card.querySelector(side==='buy'?'.paper-buy':'.paper-sell').onclick=()=>{$('#paper-order-code').value=instrument.code;$('#paper-order-side').value=side;$('#paper-order-form').scrollIntoView({behavior:'smooth',block:'center'});};body.append(card);
    }
    if(editing)body.querySelector('[data-threshold-code="'+editing+'"]')?.focus({preventScroll:true});
    if(!state.watchlist.length)body.innerHTML='<div class="empty">新增上市或上櫃股票，並列瀏覽你的獨立監控卡片。</div>';
    const select=$('#paper-order-code'),selected=select.value;
    if([...select.options].map(o=>o.value).join(',')!==state.watchlist.map(s=>s.code).join(',')){
      select.replaceChildren(...state.watchlist.map(s=>{const option=document.createElement('option');option.value=s.code;option.textContent=`${s.name} ${s.code}`;return option;}));
      if(!state.watchlist.length){const option=document.createElement('option');option.value='';option.textContent='先新增監控股票';select.append(option);}else if(state.watchlist.some(s=>s.code===selected))select.value=selected;
    }
    renderAuto();$('#paper-order-submit').disabled=busy||!state.watchlist.length;renderOrders();if(detailCode&&$('#paper-stock-dialog').open)renderDetail();
    const fills=$('#paper-fills');fills.replaceChildren();for(const fill of state.fills.slice(0,50)){const row=document.createElement('tr');cell(row,time(fill.filledAt));cell(row,instrumentButton(fill));cell(row,sides[fill.side],fill.side==='buy'?'positive':'negative');cell(row,number(fill.quantityLots));cell(row,number(fill.price));cell(row,number(fill.amount));cell(row,reasons[fill.triggeredBy]);fills.append(row);}if(!state.fills.length)blank(fills,7,'尚無模擬成交；只有委託建立後的新鮮盤中行情才可能觸發。');
  }
  function renderAuto(){
    const select=$('#auto-code'),previous=select.value,reference=$('#paper-order-code');
    if(select.innerHTML!==reference.innerHTML){
      select.replaceChildren(...Array.from(reference.options,o=>o.cloneNode(true)));
      if(state.watchlist.some(s=>s.code===previous))select.value=previous;
    }
    updateEntryNote();
    $('#auto-submit').disabled=busy||!state.watchlist.length;
    const body=$('#auto-active');body.replaceChildren();
    for(const order of state.autoOrders||[]){
      const entry=order.auto.phase==='entry',queued=order.trigger==='market',row=document.createElement('tr');
      cell(row,instrumentButton(order));cell(row,entry?'待進場':queued?'等待出清成交':'已持倉');cell(row,number(order.quantityLots));
      cell(row,entry?condition(order):number(order.auto.entryFill));
      const unit=order.auto.exitMode==='percent'?'%':' 元';
      const relative=['amount','percent'].includes(order.auto.exitMode);
      const targets=(relative?'+':'')+number(order.auto.takeProfit)+unit+' ／ '+(relative?'−':'')+number(order.auto.stopLoss)+unit;
      cell(row,targets+(!entry&&relative?'（觸發價 '+number(order.upperPrice)+' ／ '+(order.lowerPrice>0?number(order.lowerPrice):'低於成本可虧範圍')+'）':''));
      const button=document.createElement('button');button.className='outline';button.type='button';button.disabled=busy||queued;
      button.textContent=entry?'取消進場':queued?'已送出清':'下一筆行情全數出清';
      button.onclick=()=>autoControl({action:entry?'cancel':'liquidate',id:order.id},entry?'已取消待進場規則。':'已設定下一筆有效行情全數模擬出清。');
      cell(row,button);body.append(row);
    }
    if(!body.children.length)blank(body,6,'目前沒有待進場規則或自動模擬持倉。');
  }
  async function autoControl(payload,message){
    if(busy)return;
    $('#auto-message').textContent='';
    const ok=await control(payload);
    $('#auto-message').textContent=ok?message:$('#paper-order-error').textContent;
  }
  function updateEntryNote(){
    const code=$('#auto-code').value;
    const count=state?.counts.find(c=>c.code===code)?.buy||0;
    $('#auto-entry-note').textContent=$('#auto-direction').value==='buyCount'
      ?'此卡片今日已累計 '+number(count)+' 次。每日重新計數，已達標時等下一筆有效成交。'
      :'以符合條件的第一筆有效盤中成交價模擬買入。';
  }
  function updateExitNote(){
    const amount=$('#auto-exit-mode').value==='amount';
    const unit=amount?'（元）':'（%）';
    $('#auto-profit-label').textContent='停利'+unit;
    $('#auto-loss-label').textContent='停損'+unit;
    $('#auto-loss').max=amount?'':'99.99';
    $('#auto-exit-note').textContent=(amount?'整筆損益按價差 × 張數 × 1,000 計算。':'以實際模擬買入價計算漲跌幅。')+'停利、停損皆填正數，任一達標即全數出清，未扣稅費。';
  }
  $('#auto-direction').onchange=()=>{
    const input=$('#auto-entry'),count=$('#auto-direction').value==='buyCount';
    if(count!==(input.step==='1'))input.value='';
    input.min=count?'1':'0.0001';
    input.step=count?'1':'any';
    $('#auto-entry-label').textContent=count?'大量買入次數（次）':'進場價（元）';
    updateEntryNote();
  };
  $('#auto-code').onchange=updateEntryNote;
  $('#auto-exit-mode').onchange=()=>{
    $('#auto-profit').value=$('#auto-loss').value='';
    updateExitNote();
  };
  updateExitNote();
  $('#auto-form').onsubmit=e=>{
    e.preventDefault();
    const direction=$('#auto-direction').value;
    const value=$('#auto-entry').valueAsNumber;
    const entry=direction==='buyCount'?{buyCount:value}:{entryPrice:value};
    void autoControl({action:'automate',code:$('#auto-code').value,direction,...entry,
      exitMode:$('#auto-exit-mode').value,takeProfit:$('#auto-profit').valueAsNumber,
      stopLoss:$('#auto-loss').valueAsNumber,quantityLots:$('#auto-qty').valueAsNumber},'規則已啟用，等待盤中行情。');
  };
  function openDetail(instrument){detailCode=instrument.code;detail=null;detailPage=1;$('#paper-stock-title').textContent=`${instrument.name} ${instrument.code}・大量買賣紀錄`;$('#paper-stock-min').value=pages?(state.monitor?.thresholdLots||100):1;$('#paper-stock-side').value='all';$('#paper-stock-error').textContent='';renderDetail();if(!$('#paper-stock-dialog').open)$('#paper-stock-dialog').showModal();void loadDetail(true);}
  function renderDetail(){
    if(!detailCode)return;const quote=state?.quotes.find(q=>q.code===detailCode),monitor=state?.monitor;
    $('#paper-stock-price').textContent=quote?.price==null?'來源暫無成交價':`${number(quote.price)} 元`;
    $('#paper-stock-time').textContent=`行情時間：${time(quote?.tradeAt||quote?.trade?.updatedAt||quote?.updatedAt)}（公開行情，非保證即時）`;
    $('#paper-stock-monitor').textContent=`${detail?.date||monitor?.date||'今日'} · 記錄門檻目前 ≥ ${number(detail?.thresholdLots||monitor?.thresholdLots)} 張 · ${monitor?.running?'監控中':'監控暫停，無新增訊號'}`;
    const minimum=Number($('#paper-stock-min').value),valid=Number.isInteger(minimum)&&minimum>=1&&minimum<=1000000,side=$('#paper-stock-side').value;
    const events=valid?(detail?.events||[]).filter(e=>e.volumeLots>=minimum&&(side==='all'||e.side===side)):[],pages=Math.max(1,Math.ceil(events.length/20));detailPage=Math.min(detailPage,pages);
    const body=$('#paper-stock-events');body.replaceChildren();for(const event of events.slice((detailPage-1)*20,detailPage*20)){const row=document.createElement('tr');cell(row,time(event.tradeAt));cell(row,{buy:'買入',sell:'賣出',unknown:'方向未明'}[event.side]||'方向未明',event.side==='buy'?'positive':event.side==='sell'?'negative':'muted');cell(row,`${number(event.volumeLots)} 張`);cell(row,number(event.price));cell(row,number(event.thresholdLots));cell(row,time(event.observedAt));body.append(row);}
    if(!events.length)blank(body,6,!valid?'請輸入 1–1,000,000 的整數張數。':!detail?'正在讀取今日個股紀錄…':'今日尚無符合條件的已觀測紀錄；請確認已開始監控。');
    $('#paper-stock-page').textContent=`已保留 ${detail?.events.length||0} 筆・符合 ${events.length} 筆・第 ${detailPage}/${pages} 頁（每頁 20 筆）`;$('#paper-stock-prev').disabled=detailPage<=1;$('#paper-stock-next').disabled=detailPage>=pages;
  }
  async function loadDetail(force=false){
    if(!detailCode||(detailLoading&&!force))return;const code=detailCode,sequence=++detailRequest;detailLoading=true;$('#paper-stock-refresh').disabled=true;
    try{const response=await fetch('/api/paper/events?code='+encodeURIComponent(code),{signal:AbortSignal.timeout(15000)});if(response.status===401){location.assign('/login?next=/monitor');throw Error('登入已到期');}const result=await response.json();if(!response.ok)throw Error(result.error||'無法讀取大量買賣紀錄');if(sequence!==detailRequest)return;detail=result;$('#paper-stock-error').textContent=result.error||'';renderDetail();}
    catch(error){if(sequence===detailRequest){$('#paper-stock-error').textContent=error.message;if(!detail)blank($('#paper-stock-events'),6,'未能取得紀錄，請按「更新紀錄」重試。');}}
    finally{if(sequence===detailRequest){detailLoading=false;$('#paper-stock-refresh').disabled=false;}}
  }
  $('#paper-stock-min').oninput=$('#paper-stock-side').onchange=()=>{detailPage=1;renderDetail();};
  $('#paper-stock-prev').onclick=()=>{detailPage--;renderDetail();};$('#paper-stock-next').onclick=()=>{detailPage++;renderDetail();};$('#paper-stock-refresh').onclick=()=>{void update();void loadDetail();};
  $('#paper-stock-dialog').addEventListener('close',()=>{detailCode=null;detail=null;detailRequest++;detailLoading=false;});
  function renderOrders(){if(!state)return;const filter=$('#paper-order-filter').value,orders=state.orders.filter(o=>filter==='all'||o.status===filter),pages=Math.max(1,Math.ceil(orders.length/20));page=Math.min(page,pages);const body=$('#paper-orders');body.replaceChildren();
    for(const order of orders.slice((page-1)*20,page*20)){const row=document.createElement('tr');cell(row,time(order.createdAt));cell(row,instrumentButton(order));cell(row,`${sides[order.side]}／${order.tradeMode==='dayTrade'?`當沖 ${order.validDate}`:'一般'}`,order.side==='buy'?'positive':'negative');cell(row,number(order.quantityLots));cell(row,condition(order));cell(row,(order.auto?(order.auto.phase==='entry'?'自動進場・':'自動出清・'):'')+statuses[order.status]);cell(row,number(order.fillPrice));const action=cell(row,'');if(order.status==='waiting'&&order.auto?.phase!=='exit'){const button=document.createElement('button');button.className='outline';button.textContent='取消模擬單';button.onclick=()=>control({action:'cancel',id:order.id});action.append(button);}else action.textContent='—';body.append(row);}
    if(!orders.length)blank(body,8,'尚無符合此狀態的模擬委託。');$('#paper-orders-page').textContent=`共 ${orders.length} 筆・第 ${page}/${pages} 頁（每頁 20 筆）`;$('#paper-orders-prev').disabled=page<=1;$('#paper-orders-next').disabled=page>=pages;
  }
  async function update(){if(fetching||busy)return;fetching=true;const started=revision;try{const result=await request();if(started===revision){state=result;render();}}catch(error){if(started===revision)$('#paper-error').textContent=error.message;}finally{fetching=false;}}
  async function control(body){if(busy)return false;busy=true;revision++;$('#paper-add-submit').disabled=true;$('#paper-confirm-submit').disabled=true;try{state=await request(body);if(body.action==='remove')drafts.delete(body.code);render();return true;}catch(error){$('#paper-error').textContent=error.message;$('#paper-order-error').textContent=error.message;return false;}finally{busy=false;$('#paper-add-submit').disabled=false;$('#paper-confirm-submit').disabled=false;if(state){$('#paper-order-submit').disabled=!state.watchlist.length;renderAuto();}}}
  $('#paper-add-form').onsubmit=async event=>{event.preventDefault();if(await control({action:'add',code:$('#paper-add-code').value.trim(),thresholdLots:100})){$('#paper-add-code').value='';toast('已新增個人監控卡片。');}};
  function showFields(){const trigger=$('#paper-order-trigger').value,dayTrade=$('#paper-order-mode').value==='dayTrade';for(const [name,show]of [['upper',['above','either'].includes(trigger)],['lower',['below','either'].includes(trigger)],['date',dayTrade]]){$(`#paper-${name}-label`).hidden=!show;$(`#paper-order-${name}`).required=show;}}
  $('#paper-order-trigger').onchange=showFields;$('#paper-order-mode').onchange=showFields;
  const today=new Date();const local=new Date(today.toLocaleString('en-US',{timeZone:'Asia/Taipei'}));if(local.getHours()>=14)local.setDate(local.getDate()+1);while([0,6].includes(local.getDay()))local.setDate(local.getDate()+1);$('#paper-order-date').value=`${local.getFullYear()}-${String(local.getMonth()+1).padStart(2,'0')}-${String(local.getDate()).padStart(2,'0')}`;
  $('#paper-order-form').onsubmit=event=>{event.preventDefault();$('#paper-order-error').textContent='';const trigger=$('#paper-order-trigger').value;pending={action:'place',code:$('#paper-order-code').value,side:$('#paper-order-side').value,tradeMode:$('#paper-order-mode').value,quantityLots:Number($('#paper-order-qty').value),trigger,upperPrice:Number($('#paper-order-upper').value),lowerPrice:Number($('#paper-order-lower').value),validDate:$('#paper-order-date').value};if(trigger==='either'&&pending.lowerPrice>=pending.upperPrice){$('#paper-order-error').textContent='下界價格必須低於上界價格。';return;}const name=state.watchlist.find(s=>s.code===pending.code)?.name||pending.code;$('#paper-confirm-summary').textContent=`${name} ${pending.code}｜${sides[pending.side]} ${pending.quantityLots} 張｜${pending.tradeMode==='dayTrade'?`當沖 ${pending.validDate}`:'一般模擬單'}｜${(pages?'依最近收盤價立即記錄':condition(pending))}`;$('#paper-confirm-dialog').showModal();};
  $('#paper-confirm-submit').onclick=async()=>{if(!pending)return;const order=pending;pending=null;const ok=await control(order);$('#paper-confirm-dialog').close();if(ok)toast(pages?'已按最近收盤價記錄模擬成交。':'模擬單已建立，等待新的盤中行情達到條件。');};
  $('#paper-order-filter').onchange=()=>{page=1;renderOrders();};$('#paper-orders-prev').onclick=()=>{page--;renderOrders();};$('#paper-orders-next').onclick=()=>{page++;renderOrders();};
  if(pages)window.addEventListener('minute-update',async()=>{
    await update();
    if($('#paper-stock-dialog').open)void loadDetail();
  });
  showFields();update();const timer=setInterval(()=>{if(!pages&&!document.hidden&&!$('#monitor-view').hidden){void update();if($('#paper-stock-dialog').open)void loadDetail();}},5000);window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});return {update};
}


