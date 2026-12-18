import {mkdir,copyFile,writeFile,readFile} from 'node:fs/promises';
import {buildPayload,validateBundle} from '../web-update.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const output=path.join(root,'.data','public-pages');
await mkdir(output,{recursive:true});
const {version,signature}=JSON.parse(await readFile(path.join(root,'public-site/web-release.json'),'utf8'));
const bundle=validateBundle({...await buildPayload(path.join(root,'dist'),version),signature});
await writeFile(path.join(output,'desktop-web.json'),JSON.stringify(bundle));
await copyFile(path.join(root,'public-site','minute-monitor.js'),path.join(output,'minute-monitor.js'));
for(const asset of ['market.css','market.js','paper.js','public-runtime.js','profile.js'])await copyFile(path.join(root,'public-site',asset),path.join(output,asset));
for(const asset of ['tools.css','workspace-tools.js','style.css','auth.css','app.js','account-ui.js','planner.js','monitor-ui.js','monitor-ranking.js','paper-ui.js'])await copyFile(path.join(root,'dist',asset),path.join(output,asset));
const html=await readFile(path.join(root,'dist/index.html'),'utf8');
await writeFile(path.join(output,'index.html'),html.replace('<html lang','<html data-host="pages" lang').replaceAll('href="/','href="./').replaceAll('src="/','src="./')
  .replaceAll('最新撮合量','分鐘成交量').replaceAll('撮合量（張）','分鐘成交量（張）').replaceAll('撮合張數','分鐘張數')
  .replaceAll('<th>成交時間','<th>分鐘起點').replace('監控清單由本機工作台共用。','清單儲存在此瀏覽器。')
  .replace('一次撮合可能包含多筆委託','每分鐘成交量包含該分鐘內所有成交')
  .replace('</nav>','<a class="nav" href="./quotes.html">全部商品查詢</a></nav>')
  .replace('臺灣證券交易所 MIS','交易所日行情快照').replace('每 30 秒查詢一次','依資料日期更新').replace('日走勢：證交所與櫃買中心個股日成交資訊','日走勢：FinMind'));
const quick=await readFile(path.join(root,'public-site/index.html'),'utf8');
await writeFile(path.join(output,'quotes.html'),quick.replace('<header>','<header><a style="color:white" href="./">返回工作台</a>'));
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
const results=await Promise.allSettled(endpoints.map(marketRows));
let previous;
const rows=[];
for(const [index,result] of results.entries()){
  if(result.status==='fulfilled'){
    rows.push(...result.value);
    continue;
  }
  const market=endpoints[index][0];
  previous ??= await get('https://wangdriver1-lgtm.github.io/capital-desk/quotes.json');
  const fallback=previous.rows.filter(row=>row.market===market && row.code && row.date);
  if(!fallback.length)throw result.reason;
  console.warn(market+'日行情暫時無法更新，沿用前次發佈的資料與日期。');
  rows.push(...fallback);
}
rows.sort((a,b)=>a.code.localeCompare(b.code));
await writeFile(path.join(output,'quotes.json'),JSON.stringify({rows}));
try{
  const s=await get('https://taiwan-trade-planner.workspace-303424.chatgpt.site/screen');
  if(!s.basis&&!s.asOf)throw Error('缺少選股日期');
  const picks=(s.picks??(s.pick?[s.pick]:[])).map(({code,name,volume,volumeRatio,plan})=>({code,name,volume,volumeRatio,plan}));
  await writeFile(path.join(output,'screen.json'),JSON.stringify({basis:s.basis||s.asOf,nextTradingDate:s.nextTradingDate,coverage:s.coverage,total:s.total,reason:s.reason,picks}));
}catch{console.warn('今日未能更新選股資料，沿用現有快照（如有）。');}
const available=[];
await mkdir(path.join(output,'profiles'),{recursive:true});
await Promise.all(['2330','2317','2454','2308','2881','0050'].map(async code=>{
  const sections=await Promise.allSettled(['quote','context'].map(s=>get('https://taiwan-trade-planner.workspace-303424.chatgpt.site/'+s+'?code='+code)));
  const profile={};
  if(sections[0].value?.code===code)profile.quote=sections[0].value;
  if(sections[1].value?.asOf)profile.context=sections[1].value;
  if(Object.keys(profile).length){available.push(code);await writeFile(path.join(output,'profiles',code+'.json'),JSON.stringify(profile));}
}));
await writeFile(path.join(output,'profile-index.json'),JSON.stringify(available));
await writeFile(path.join(output,'.nojekyll'),'');
console.log('準備完成：'+rows.length+' 檔公開日行情。');
