const $=id=>document.getElementById(id);
const fmt=n=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('zh-TW',{maximumFractionDigits:2}):'—';
const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;if(cls)node.className=cls;return node;};
function block(title){const node=el('section',null,'plan-block');node.append(el('h3',title));return node;}
function metrics(pairs){const grid=el('dl',null,'plan-metrics');for(const [key,value] of pairs){const cell=el('div');cell.append(el('dt',key),el('dd',value??'—'));grid.append(cell);}return grid;}
function table(headers,rows){const wrap=el('div',null,'plan-scroll'),t=el('table'),head=t.createTHead().insertRow(),body=t.createTBody();headers.forEach(h=>head.append(el('th',h)));rows.forEach(values=>{const row=body.insertRow();values.forEach(v=>row.insertCell().append(v instanceof Node?v:String(v??'—')));});wrap.append(t);return wrap;}
let publicReader;
export function setPlannerReader(reader){publicReader=reader;}
async function read(section,code,signal){
  if(publicReader)return publicReader(section,code,signal);
  const query=new URLSearchParams({section});if(code)query.set('code',code);
  const r=await fetch('/api/planner?'+query,{signal});
  if(r.status===401){location.assign('/login?next='+encodeURIComponent(location.pathname));throw Error('登入已到期');}
  const data=await r.json();if(!r.ok)throw Error(data.error||'無法取得資料');return data;
}
export function instrumentButton(item){
  const b=el('button',[item.name,item.code].filter(Boolean).join(' '),'plan-symbol');b.type='button';b.onclick=()=>openInstrument(item);return b;
}
let active;
export function openInstrument(item){
  active?.abort();const request=new AbortController();active=request;
  const dialog=$('instrument-dialog'),qBox=$('plan-quote'),cBox=$('plan-context');
  $('instrument-title').textContent=[item.name,item.code].filter(Boolean).join(' ');
  qBox.textContent='正在載入行情與 K 線…';cBox.textContent='正在載入基本面與走勢分析…';
  $('plan-retry').onclick=()=>openInstrument(item);
  if(!dialog.open)dialog.showModal();dialog.scrollTop=0;
  for(const [section,target,render] of [['quote',qBox,renderQuote],['context',cBox,renderContext]]){
    read(section,item.code,request.signal).then(data=>{
      if(request!==active)return;
      target.replaceChildren();if(data.stale)target.append(el('p','來源更新失敗，以下為快取資料。'));
      render(target,data,item,request);
    }).catch(err=>{if(request===active)target.textContent=err.message;});
  }
}
function renderQuote(box,q,item,request){
  $('instrument-title').textContent=[q.name,q.code].filter(Boolean).join(' ');
  const hero=el('section',null,'plan-hero');
  hero.append(el('small',(q.market==='otc'?'上櫃':'上市')+' · '+(q.etf?'ETF':'個股')+' · '+(q.priceType||'行情')),
    el('strong',fmt(q.price)+' 元'),el('span',[q.date,q.time,q.source].filter(Boolean).join('　')));
  const last=q.bars?.at(-1)||{};
  hero.append(metrics([['開盤',fmt(last.open)],['最高',fmt(last.high)],['最低',fmt(last.low)],['日線日期',last.date]]));box.append(hero);
  const chart=block('K 線走勢'),tools=el('div',null,'plan-tools'),plot=el('div',null,'plan-plot');
  let extended,chosen='day';
  for(const [key,label] of [['day','日 K'],['week','週 K'],['month','月 K']]){
    const b=el('button',label,'outline');b.type='button';b.setAttribute('aria-pressed',String(key==='day'));tools.append(b);
    b.onclick=async()=>{
      chosen=key;for(const btn of tools.children)btn.setAttribute('aria-pressed',String(btn===b));
      if(key==='day'){draw(plot,q.dailyChart||q.bars);return;}
      plot.textContent='讀取歷史 K 線…';
      try{extended??=read('chart',item.code,request.signal);const history=await extended;
        if(chosen!==key||request!==active)return;draw(plot,history[key]);
        plot.append(el('small',[history.source,history.approximate?'近似歷史資料':'',history.stale?'快取':''].filter(Boolean).join(' · ')));
      }catch(err){extended=null;if(chosen===key&&request===active)plot.textContent=err.message;}
    };
  }
  draw(plot,q.dailyChart||q.bars);chart.append(tools,plot);box.append(chart);
  if(!q.plan)return;
  const p=q.plan,levels=block('技術觀察價位');
  levels.append(el('p',p.status),metrics([['支撐',fmt(p.support)],['停損參考',fmt(p.stop)],['第一目標',fmt(p.target)],['第二目標',fmt(p.secondTarget)]]));
  if(p.entries?.length)levels.append(table(['分批參考價','配置比重','報酬風險比'],p.entries.map(e=>[fmt(e.price),fmt(e.weight)+'%',fmt(e.ratio)])));
  box.append(levels);
}
function draw(target,history){
  const bars=(history||[]).filter(b=>[b.low,b.high,b.open,b.close].every(Number.isFinite)).slice(-65);
  if(!bars.length){target.textContent='此期間暫無 K 線資料';return;}
  const lo=Math.min(...bars.map(b=>b.low)),hi=Math.max(...bars.map(b=>b.high)),span=hi-lo||1;
  const y=n=>140-(n-lo)*125/span,step=600/bars.length;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 600 155');svg.setAttribute('role','img');svg.setAttribute('aria-label','期間開高低收 K 線');
  bars.forEach((b,i)=>{const x=(i+.5)*step,color=b.close>=b.open?'#b74a4a':'#20826f';
    for(const [top,bottom,width] of [[b.high,b.low,1],[b.open,b.close,Math.max(2,step*.58)]]){
      const line=document.createElementNS(ns,'line');for(const [k,v] of Object.entries({x1:x,x2:x,y1:y(top),y2:y(bottom)+(top===bottom?1:0),stroke:color,'stroke-width':width}))line.setAttribute(k,v);
      const title=document.createElementNS(ns,'title');title.textContent=b.date+'　開 '+fmt(b.open)+'　高 '+fmt(b.high)+'　低 '+fmt(b.low)+'　收 '+fmt(b.close);line.append(title);svg.append(line);
    }});
  target.replaceChildren(svg,el('small',bars[0].date+' — '+bars.at(-1).date+'　｜　區間 '+fmt(lo)+' – '+fmt(hi)));
}
function renderContext(box,c){
  const f=c.financials||{},risk=c.riskEntry||{},t=c.forecast||{};
  const next=block('隔日觀察 · '+(c.nextTradingDate||'日期待確認'));
  next.append(el('p',risk.reason||c.trend?.direction||'來源暫無判讀'),metrics([['風險狀態',risk.regime],['觀察區間',fmt(risk.floor)+' – '+fmt(risk.ceiling)],['支撐',fmt(risk.support)],['壓力',fmt(risk.pressure)]]));box.append(next);
  const fund=block(c.etf?'ETF 主要持股':'獲利與估值');
  if(c.etf){const h=c.holdings;fund.append(el('p',h?.date||'來源暫無持股日期'));
    if(h?.companies?.length)fund.append(table(['成分股','權重'],h.companies.map(s=>[s.market==='TW'&&/^\d{4,6}$/.test(s.ticker)?instrumentButton({name:s.name,code:s.ticker}):s.name,fmt(s.weight)+'%'])));else fund.append(el('p','暫無持股資料'));}
  else{fund.append(el('p',[f.sector,f.period?.end&&'財報截至 '+f.period.end].filter(Boolean).join(' · ')),metrics([['EPS',fmt(f.eps)],['本益比',fmt(f.pe)],['同業本益比',fmt(f.peerPe)],['預估年度 EPS',fmt(f.estimate?.mean)]]));}
  if(c.revenues?.length)fund.append(table(['公司','營收月份','月營收（原幣）','年增率'],c.revenues.map(r=>[r.name,r.period,fmt(r.revenue)+' '+(r.currency||''),fmt(r.yoy)+'%'])));box.append(fund);
  const trend=block('走勢分析 · '+(t.direction||'資料暫缺'));trend.append(el('p',t.technical||c.trend?.direction));
  if(t.path?.days?.length)trend.append(table(['預估日期','下緣','中位','上緣'],t.path.days.map(d=>[d.date,fmt(d.low),fmt(d.center),fmt(d.high)])));
  for(const factor of t.factors||[])trend.append(el('p',[factor.label,factor.date,factor.text].filter(Boolean).join(' · ')));box.append(trend);
  const inst=c.institution;if(inst?.groups?.length){const section=block('法人觀測');section.append(el('p',inst.date+' · '+inst.used+' 個交易日'),table(['類別','股數','參考價'],inst.groups.map(g=>[({foreign:'外資',trust:'投信',dealer:'自營商'})[g.key]||g.key,fmt(g.shares),fmt(g.value)])));box.append(section);}
  const news=block('相關新聞');for(const n of c.news||[]){const line=el('p'),a=el('a',n.title);
    if(/^https?:\/\//i.test(n.url)){a.href=n.url;a.target='_blank';a.rel='noopener noreferrer';}line.append(a,el('small',[n.date,n.source].filter(Boolean).join(' · ')));news.append(line);}
  if(!c.news?.length)news.append(el('p','暫無新聞資料'));box.append(news);
}
let screening=false;
export async function loadScreen(){
  if(screening)return;screening=true;const status=$('screen-status'),cards=$('screen-cards'),btn=$('screen-refresh');btn.disabled=true;status.textContent='正在取得每日篩選結果…';
  try{
    const s=await read('screen'),picks=s.picks??(s.pick?[s.pick]:[]);
    $('screen-stats').replaceChildren(metrics([['資料基準日',s.basis||s.asOf],['適用交易日',s.nextTradingDate],['有效日線／檢查檔數',fmt(s.coverage)+' / '+fmt(s.total)],['入選檔數',fmt(picks.length)]]));
    status.textContent=[s.stale?'顯示快取資料':'',s.markets?.map(m=>m==='otc'?'上櫃':'上市').join('、'),s.reason||(picks.length?'符合本次篩選條件':'本次沒有入選個股')].filter(Boolean).join(' · ');
    cards.replaceChildren(...picks.map(p=>{const card=block('');card.querySelector('h3').append(instrumentButton(p));
      card.append(metrics([['成交量（張）',fmt(p.volume/1000)],['相對均量',fmt(p.volumeRatio)+' 倍'],['分批觀察上緣',fmt(p.plan?.ceiling)],['報酬風險比',fmt(p.plan?.ratioAtCeiling)]]));return card;}));
  }catch(err){cards.replaceChildren();$('screen-stats').replaceChildren();status.textContent=err.message;}
  finally{screening=false;btn.disabled=false;}
}
$('instrument-dialog').addEventListener('close',()=>{active?.abort();active=null;});
if($('screen-refresh'))$('screen-refresh').onclick=loadScreen;
if($('plan-lookup'))$('plan-lookup').onsubmit=event=>{
  event.preventDefault();openInstrument({code:$('plan-code').value.trim().toUpperCase()});
};
