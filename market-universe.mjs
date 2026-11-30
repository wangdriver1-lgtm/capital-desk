export const COMPANY_SOURCES={
  tse:{json:'https://openapi.twse.com.tw/v1/opendata/t187ap03_L',csv:'https://mopsfin.twse.com.tw/opendata/t187ap03_L.csv'},
  otc:{json:'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O',csv:'https://mopsfin.twse.com.tw/opendata/t187ap03_O.csv'}
};
export function parseCsv(text){
  const rows=[];let row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}
    else if(c===','&&!quoted){row.push(field);field='';}
    else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(v=>v.trim()))rows.push(row);row=[];field='';}
    else field+=c;}
  if(quoted)throw Error('官方公司清單 CSV 格式不完整');
  if(field||row.length){row.push(field);rows.push(row);}
  const header=(rows.shift()||[]).map(h=>h.replace(/^\uFEFF/,'').trim());
  return rows.map(values=>Object.fromEntries(header.map((name,i)=>[name,values[i]??''])));
}
export function normalizeCompanies(rows,market){
  if(!Array.isArray(rows))throw Error('官方公司清單格式不正確');
  const instruments=rows.map(r=>{
    const code=String(r['公司代號']??r.SecuritiesCompanyCode??'').trim();
    const name=String(r['公司簡稱']??r.CompanyAbbreviation??r['公司名稱']??r.CompanyName??code).trim();
    return {code,name,market,exchange:market==='otc'?'TPEx':'TWSE',channel:`${market}_${code}.tw`};
  }).filter(s=>/^[1-9]\d{3,5}$/.test(s.code));
  if(!instruments.length)throw Error(`${market==='otc'?'上櫃':'上市'}公司清單沒有有效個股代碼`);
  return [...new Map(instruments.map(s=>[s.code,s])).values()];
}
export async function loadUniverse({readJson,readText,now=Date.now}){
  const results=await Promise.all(['tse','otc'].map(async market=>{
    const source=COMPANY_SOURCES[market];let instruments,url=source.json;
    try{instruments=normalizeCompanies(await readJson(source.json),market);}
    catch{url=source.csv;instruments=normalizeCompanies(parseCsv(await readText(source.csv)),market);}
    return {market,instruments,url};
  }));
  const instruments=results.flatMap(r=>r.instruments).sort((a,b)=>a.code.localeCompare(b.code));
  if(new Set(instruments.map(s=>s.code)).size!==instruments.length)throw Error('上市上櫃清單出現重複代碼，暫停全市場掃描。');
  return {instruments,total:instruments.length,listed:results[0].instruments.length,otc:results[1].instruments.length,sources:results.map(r=>({market:r.market,url:r.url})),fetchedAt:new Date(now()).toISOString(),description:'全部上市、上櫃公司個股（含主檔列出的 TDR）；不含 ETF、特別股、權證及興櫃'};
}
