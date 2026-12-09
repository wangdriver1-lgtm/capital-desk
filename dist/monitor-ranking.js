export function rankMonitorStocks(state){
  const counts=new Map(state.counts.map(c=>[c.code,c])),rows=new Map(state.rows.map(r=>[r.code,r]));
  const instruments=new Map((state.availableInstruments?.length?state.availableInstruments:state.config.instruments||[]).map(s=>[s.code,s]));
  const codes=state.config.scope==='selected'?[...instruments.keys()]:state.config.scope==='all'?state.config.symbols:[...new Set([...state.config.symbols,...counts.keys()])];
  return codes.map(code=>{
    const quote=rows.get(code),count=counts.get(code),instrument=instruments.get(code);
    return {code,name:instrument?.name||quote?.name||count?.name||code,market:instrument?.market||quote?.market||'tse',buy:count?.buy||0,sell:count?.sell||0,unknown:count?.unknown||0,buyLots:count?.buyLots||0,quote};
  }).sort((a,b)=>b.buy-a.buy||b.buyLots-a.buyLots||a.code.localeCompare(b.code)).map((row,index)=>({...row,rank:index+1}));
}
