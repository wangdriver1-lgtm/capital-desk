const storageKey = 'capital-desk:minute-monitor:v1';
const minute = 60000;
const taipei = ms => new Date(ms + 8 * 3600000).toISOString();
const day = () => taipei(Date.now()).slice(0, 10);
const state = JSON.parse(sessionStorage.getItem(storageKey) || '{}');
let generation = 0;
let scanning = false;
let nextScan = 0;
let status = '';
let error = '';

function save() {
  sessionStorage.setItem(storageKey, JSON.stringify(state));
}
function rollover() {
  if (state.date === day()) return;
  Object.assign(state, {date: day(), rows: {}, counts: {}, events: [], pins: [], lastPollAt: null, running: false});
  generation++;
  error = status = '';
  save();
}
rollover();

async function observe(stock, revision) {
  const now = Math.floor(Date.now()/1000);
  const query = new URLSearchParams({resolution: 1, symbol: 'TWS:'+stock.code+':STOCK', from: now-600, to: now});
  const response = await fetch('https://ws.api.cnyes.com/ws/api/v1/charting/history?'+query,
    {signal: AbortSignal.timeout(9000), credentials: 'omit', cache: 'no-store'});
  if (!response.ok) throw Error();
  const {data} = await response.json();
  if (revision !== generation) return;
  const bars = data.t.map((seconds,i) => ({at: seconds*1000, price: data.c[i], volumeLots: data.v[i]}))
    .filter(bar => {
      const time = taipei(bar.at).slice(11,16);
      return taipei(bar.at).startsWith(state.date) && time >= '09:00' && time <= '13:30'
        && bar.at + minute <= Date.now() && Date.now()-bar.at <= 5*minute
        && Number.isFinite(bar.price) && bar.price > 0 && Number.isFinite(bar.volumeLots) && bar.volumeLots > 0;
    }).sort((a,b) => a.at-b.at);
  if (!bars.length) throw Error();
  const {code,name} = stock;
  let previous = state.rows[code];
  for (const bar of previous ? bars : bars.slice(-1)) {
    if (previous && bar.at <= previous.at) continue;
    const tradeAt = new Date(bar.at).toISOString();
    const row = {...stock,...bar,tradeAt,status:'已建立基準'};
    if (previous && bar.at-previous.at === minute) {
      row.status = '分鐘行情';
      const side = bar.price > previous.price ? 'buy' : bar.price < previous.price ? 'sell' : 'unknown';
      if (bar.volumeLots >= state.thresholdLots) {
        const id = code+'-'+bar.at;
        const count = state.counts[code] ??= {code,name,buy:0,sell:0,unknown:0,buyLots:0};
        count[side]++;
        if (side === 'buy') count.buyLots += bar.volumeLots;
        state.events.unshift({...row,id,side,thresholdLots:state.thresholdLots,observedAt:new Date().toISOString()});
      }
    }
    previous = state.rows[code] = row;
  }
  if (Date.now()-previous.at > 3*minute) previous.status = '行情延遲';
}

async function tick() {
  if (state.date !== day()) {
    rollover();
    notify();
  }
  if (scanning || Date.now()<nextScan || !state.stocks?.length) return;
  const local = taipei(Date.now());
  const time = local.slice(11,16);
  if ([0,6].includes(new Date(local).getUTCDay()) || time<'09:00' || time>'13:35') {
    if (state.running && time>'13:35') {
      state.running = false;
      status = '已收盤';
      save();
      notify();
    }
    if (state.running && status !== '等待平日開盤') {
      status = '等待平日開盤';
      notify();
    }
    return;
  }
  if (!state.running && (!state.auto || state.paused === day())) return;
  if (!state.running) state.rows = {};
  state.running = true;
  scanning = true;
  nextScan = Date.now()+minute;
  const revision = generation;
  const stocks = state.stocks;
  let failed = 0;
  status = '正在查詢分鐘行情';
  notify();
  try {
    for (let i=0; i<stocks.length; i+=3) {
    if (revision !== generation) return;
      const results = await Promise.allSettled(stocks.slice(i,i+3).map(stock=>observe(stock,revision)));
      if (revision !== generation) return;
      results.forEach((result,j)=>{
        if (result.status==='rejected') {
          failed++;
          const row=state.rows[stocks[i+j].code];
          if (row) row.status='更新失敗，保留前次行情';
        }
      });
    }
    state.lastPollAt = new Date().toISOString();
    state.events.sort((a,b)=>b.at-a.at);
    state.events.length = Math.min(5000,state.events.length);
    const retained = new Set(state.events.map(e=>e.id));
    state.pins = state.pins.filter(id=>retained.has(id));
    status = '鉅亨網分鐘行情 · 本輪取得 '+(stocks.length-failed)+' / '+stocks.length+' 檔';
    error = failed ? failed+' 檔無近期成交或資料暫缺，將自動重試。' : '';
    save();
  } finally {
    scanning = false;
    notify();
  }
}
function notify() {
  window.dispatchEvent(new Event('minute-update'));
}
setInterval(tick,5000);

export function control(body, stocks, settings) {
  rollover();
  state.stocks ??= stocks;
  state.thresholdLots ??= settings.thresholdLots || 100;
  state.auto ??= settings.auto || false;
  if (!body.action) return;
  switch (body.action) {
    case 'selection':
    case 'start':
      if (body.action==='start') {
        if (!stocks.length) throw Error('請先勾選股票。');
        if (!Number.isInteger(body.thresholdLots) || body.thresholdLots<1 || body.thresholdLots>1000000) throw Error('請輸入有效張數。');
        state.thresholdLots = body.thresholdLots;
        state.running = true;
        state.paused = null;
      }
      state.stocks = stocks;
      if (!stocks.length) state.running = false;
      state.rows = {};
      break;
    case 'pause':
      state.running = false;
      state.paused = day();
      break;
    case 'automation':
      state.auto = body.enabled;
      state.paused = null;
      break;
    case 'reset':
      Object.assign(state,{counts:{},events:[],pins:[],rows:{}});
      break;
    case 'pin':
      state.pins = state.pins.filter(id=>id!==body.id);
      if (body.pinned) state.pins.push(body.id);
      save();
      return;
    default: throw Error('無法執行此操作。');
  }
  generation++;
  error = status = '';
  nextScan = 0;
  save();
  notify();
  void tick();
}
export function snapshot() {
  rollover();
  const pins = new Set(state.pins);
  return {running:state.running, date:state.date, lastPollAt:state.lastPollAt, error, status,
    config:{scope:'selected',thresholdLots:state.thresholdLots||100,instruments:state.stocks||[],symbols:(state.stocks||[]).map(s=>s.code)},
    counts:Object.values(state.counts),rows:Object.values(state.rows),pinnedEventIds:state.pins,
    events:state.events.slice().sort((a,b)=>Number(pins.has(b.id))-Number(pins.has(a.id))),
    automation:{enabled:state.auto,pausedToday:state.paused===day()}};
}
