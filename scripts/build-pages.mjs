import {mkdir,copyFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=path.join(root,'.data','public-pages');
await mkdir(output,{recursive:true});
for(const asset of ['index.html','market.css','market.js','paper.js'])await copyFile(path.join(root,'public-site',asset),path.join(output,asset));
const endpoints=[
  ['上市','https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL',['Code','Name','ClosingPrice','OpeningPrice','HighestPrice','LowestPrice','TradeVolume']],
  ['上櫃','https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes',['SecuritiesCompanyCode','CompanyName','Close','Open','High','Low','TradingShares']]
];
const number=v=>v!=null&&/^[+-]?\d+(\.\d+)?$/.test(String(v).replaceAll(',','').trim())?Number(String(v).replaceAll(',','').trim()):null;
async function get(url){
  const r=await fetch(url,{signal:AbortSignal.timeout(45000),headers:{Accept:'application/json'}});
  if(!r.ok)throw Error('資料來源回應 '+r.status);return r.json();
}
async function marketRows([market,url,fields]){
  const raw=await get(url);
  const rows=raw.filter(r=>/^([1-9]\d{3}|00\d{2,4}[A-Z]?)$/.test(r[fields[0]])&&/^\d{7,8}$/.test(r.Date)).map(r=>{
    const [code,name,close,open,high,low,volume]=fields.map(f=>r[f]);
    const d=r.Date,year=d.length===7?1911+Number(d.slice(0,3)):d.slice(0,4);
    return {code,name,market,date:year+'-'+d.slice(-4,-2)+'-'+d.slice(-2),close:number(close),open:number(open),high:number(high),low:number(low),volume:number(volume),change:number(r.Change)};
  });
  if(!rows.length)throw Error('無可用日行情：'+market);return rows;
}
const rows=(await Promise.all(endpoints.map(marketRows))).flat().sort((a,b)=>a.code.localeCompare(b.code));
await writeFile(path.join(output,'quotes.json'),JSON.stringify({rows}));
try{
  const s=await get('https://taiwan-trade-planner.workspace-303424.chatgpt.site/screen');
  if(!s.basis&&!s.asOf)throw Error('缺少選股日期');
  const picks=(s.picks??(s.pick?[s.pick]:[])).map(({code,name})=>({code,name}));
  await writeFile(path.join(output,'screen.json'),JSON.stringify({basis:s.basis||s.asOf,nextTradingDate:s.nextTradingDate,coverage:s.coverage,total:s.total,reason:s.reason,picks}));
}catch{console.warn('今日未能更新選股資料，沿用現有快照（如有）。');}
await writeFile(path.join(output,'.nojekyll'),'');
console.log('準備完成：'+rows.length+' 檔公開日行情。');
