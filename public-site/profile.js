const histories=new Map();
export async function history(code){
  if(!histories.has(code)){
    const job=loadHistory(code).catch(error=>{histories.delete(code);throw error;});
    histories.set(code,job);
  }
  return histories.get(code);
}
async function loadHistory(code){
  const start=new Date(Date.now()-370*86400000).toISOString().slice(0,10);
  const query=new URLSearchParams({dataset:'TaiwanStockPrice',data_id:code,start_date:start});
  const r=await fetch('https://api.finmindtrade.com/api/v4/data?'+query,{credentials:'omit',signal:AbortSignal.timeout(15000)});
  const data=await r.json();
  if(!r.ok||!Array.isArray(data.data)||!data.data.length)throw Error('此商品歷史資料暫不可用。');
  const bars=data.data.filter(x=>x.stock_id===code&&x.close>0&&x.min>0&&x.max>0&&x.open>0).map(x=>({date:x.date,open:x.open,high:x.max,low:x.min,close:x.close,volume:x.Trading_Volume}));
  if(!bars.length)throw Error('此商品歷史資料暫不可用。');
  return bars;
}
function aggregate(bars,monthly){
  const result=new Map();
  for(const b of bars){
    const date=new Date(b.date+'T00:00:00Z');date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
    const key=monthly?b.date.slice(0,7):date.toISOString().slice(0,10);
    const group=result.get(key);
    if(!group){result.set(key,{...b});continue;}
    group.high=Math.max(group.high,b.high);group.low=Math.min(group.low,b.low);group.close=b.close;group.date=b.date;group.volume+=b.volume;
  }
  return [...result.values()];
}
export function profileReader(roster){
  return async(section,code,signal)=>{
    const q=roster.get(code);if(!q)throw Error('公開清單暫無此代碼。');
    if(section!=='chart'){
      const index=await fetch('./profile-index.json',{signal}).then(r=>r.ok?r.json():[]).catch(()=>[]);
      if(index.includes(code)){
        const r=await fetch('./profiles/'+encodeURIComponent(code)+'.json',{signal});
        if(r.ok){const data=await r.json();if(data[section])return data[section];}
      }
    }
    if(section==='context')throw Error('此商品尚無已發佈的估值或持股快照。');
    const bars=await history(code).catch(()=>[]);
    if(section==='chart')return {week:aggregate(bars,false),month:aggregate(bars,true),source:'FinMind 日成交彙整'};
    return {code,name:q.name,market:q.market==='上櫃'?'otc':'tse',etf:code.startsWith('00'),priceType:'最近收盤',source:'交易所日行情／FinMind 歷史走勢',date:q.date,price:q.close,bars:[q],dailyChart:bars};
  };
}
