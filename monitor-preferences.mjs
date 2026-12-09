export function selectedInstruments(symbols,universe){
  if(!Array.isArray(symbols)||symbols.length>5000||symbols.some(s=>typeof s!=='string'||!/^\d{4,6}$/.test(s))||new Set(symbols).size!==symbols.length)throw Error('勾選股票清單格式不正確。');
  const roster=new Map(universe.instruments.map(s=>[s.code,s]));
  if(symbols.some(code=>!roster.has(code)))throw Error('勾選清單包含目前官方清單以外的股票。');
  return symbols.map(code=>roster.get(code));
}
export function prioritizeEvents(events,pinnedIds=[],limit=300){
  const pins=new Set(pinnedIds);return [...events.filter(e=>pins.has(e.id)),...events.filter(e=>!pins.has(e.id))].slice(0,limit);
}
