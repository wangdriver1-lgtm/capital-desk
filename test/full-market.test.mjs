import {AuthService} from '../auth.mjs';
import {authenticatedClient} from './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {normalizeCompanies,parseCsv,loadUniverse} from '../market-universe.mjs';
import {createMarketData} from '../market-data.mjs';
import {VolumeMonitor,validateMonitorConfig} from '../volume-monitor.mjs';
import {rankMonitorStocks} from '../dist/monitor-ranking.js';
import {createServer} from '../server.mjs';

const instruments=Array.from({length:120},(_,i)=>{const market=i<60?'tse':'otc',code=String((i<60?1100:6000)+i);return {code,name:'測試股'+code,market,exchange:market==='tse'?'TWSE':'TPEx',channel:`${market}_${code}.tw`};});
const universe={instruments,total:120,listed:60,otc:60,fetchedAt:'2026-11-17T02:00:00Z',sources:[]};
const response=data=>({ok:true,json:async()=>data});

test('official Chinese/English company fields exclude ETFs, warrants and preferred shares',()=>{
 const tse=normalizeCompanies([{'公司代號':'2330','公司簡稱':'台積電'},{'公司代號':'910322','公司簡稱':'康師傅-DR'},{'公司代號':'0050','公司簡稱':'ETF'},{'公司代號':'2881A','公司簡稱':'特別股'}],'tse');
 const otc=normalizeCompanies([{SecuritiesCompanyCode:'6488',CompanyAbbreviation:'環球晶'}],'otc');
 assert.deepEqual(tse.map(s=>s.code),['2330','910322']);assert.equal(otc[0].channel,'otc_6488.tw');assert.equal(otc[0].exchange,'TPEx');
});
test('CSV fallback handles BOM, commas, embedded quotes and multiline fields',()=>{
 const rows=parseCsv('\ufeff公司代號,公司簡稱,備註\r\n"6488","測試,""公司""","跨\n行"\r\n');assert.equal(rows[0]['公司簡稱'],'測試,"公司"');assert.equal(rows[0]['備註'],'跨\n行');
});
test('universe includes both markets and uses official CSV fallback for unavailable JSON',async()=>{
 const data=await loadUniverse({readJson:async url=>{if(url.includes('tpex'))throw Error('unavailable');return [{'公司代號':'2330','公司簡稱':'台積電'}];},readText:async()=> '公司代號,公司簡稱\n6488,環球晶\n'});
 assert.equal(data.listed,1);assert.equal(data.otc,1);assert.equal(data.total,2);assert.match(data.sources[1].url,/mopsfin\.twse/);
});
test('failure of one entire market fails universe loading instead of silently monitoring half',async()=>{
 await assert.rejects(loadUniverse({readJson:async url=>url.includes('tpex')?[]:[{'公司代號':'2330'}],readText:async()=>{throw Error('no OTC roster');}}));
});
test('all-market configuration permits more than 30 stocks but rejects duplicates',()=>{
 assert.equal(validateMonitorConfig({thresholdLots:100,scope:'all',instruments}).symbols.length,120);
 assert.throws(()=>validateMonitorConfig({thresholdLots:100,scope:'all',instruments:[instruments[0],instruments[0]]}));
});
test('full-market scan batches correctly, routes OTC and ingests partial snapshots without losing earlier batches',async()=>{
 let clock=Date.parse('2026-11-17T10:00:00+08:00'),round=0,calls=0;const channelsSeen=[];
 const market=createMarketData({now:()=>clock,batchDelayMs:0,fetcher:async url=>{
   calls++;const channels=new URL(url).searchParams.get('ex_ch').split('|');channelsSeen.push(...channels);assert.ok(channels.length<=50);
   return response({rtcode:'0000',msgArray:channels.map(channel=>{const [ex,rest]=channel.split('_'),code=rest.split('.')[0];return {c:code,n:'測試股',ex,z:String(100+round),tv:'100',v:String(1000+round*100),d:'20261117',t:round?'10:01:00':'10:00:00'};})});
 }});
 const monitor=new VolumeMonitor({now:()=>clock});monitor.start({scope:'all',instruments,thresholdLots:100});let lengths=[];
 const scan=await market.allQuotes({instruments,onBatch:batch=>{monitor.ingest(batch);lengths.push(monitor.rows.length);}});
 assert.deepEqual(lengths,[50,100,120]);assert.equal(scan.received,120);assert.equal(scan.missing,0);assert.equal(calls,3);assert.ok(channelsSeen.some(s=>s.startsWith('otc_')));assert.equal(monitor.snapshot().counts.length,0);
 monitor.setUniverse(universe);round=1;clock+=60000;await market.allQuotes({instruments,onBatch:batch=>monitor.ingest(batch)});
 assert.equal(monitor.snapshot().counts.length,120);assert.ok(monitor.snapshot().counts.every(c=>c.buy===1));assert.equal(monitor.rows.filter(r=>r.market==='otc').length,60);
});
test('a failed batch is reported and other batches still complete',async()=>{
 let calls=0;const market=createMarketData({batchDelayMs:0,fetcher:async url=>{calls++;if(calls===2)throw Error('network failure');const channels=new URL(url).searchParams.get('ex_ch').split('|');return response({rtcode:'0000',msgArray:channels.map(ch=>({c:ch.split('_')[1].split('.')[0],ex:ch.split('_')[0]}))});}});
 const batches=[];const result=await market.allQuotes({instruments,onBatch:b=>batches.push(b)});assert.equal(calls,3);assert.equal(result.failedBatches,1);assert.equal(result.missing,50);assert.equal(result.received,70);assert.equal(batches[1].batchError,true);
});
test('missing or wrong-market responses are not counted as coverage',async()=>{
 const market=createMarketData({batchDelayMs:0,fetcher:async()=>response({rtcode:'0000',msgArray:[{c:instruments[0].code,ex:'otc'}]})});const result=await market.allQuotes({instruments:instruments.slice(0,2)});assert.equal(result.received,0);assert.equal(result.missing,2);
});
test('cancelled scans do not request the next batch',async()=>{
 const controller=new AbortController();let calls=0;
 const market=createMarketData({batchDelayMs:0,fetcher:async()=>{calls++;return response({rtcode:'0000',msgArray:[]});}});
 await assert.rejects(market.allQuotes({instruments,signal:controller.signal,onBatch:()=>controller.abort()}));assert.equal(calls,1);
});
test('rankings sort by buy count, then matching buy volume, then code; zero-hit stocks remain',()=>{
 const state={config:{scope:'all',symbols:instruments.slice(0,4).map(s=>s.code),instruments},rows:[],counts:[{code:instruments[0].code,buy:3,buyLots:300},{code:instruments[1].code,buy:5,buyLots:500},{code:instruments[2].code,buy:3,buyLots:400}]};
 const ranking=rankMonitorStocks(state);assert.deepEqual(ranking.map(r=>r.code),[instruments[1].code,instruments[2].code,instruments[0].code,instruments[3].code]);assert.deepEqual(ranking.map(r=>r.rank),[1,2,3,4]);assert.equal(ranking[3].buy,0);
});
test('server accepts server-owned full-market roster without client symbol list',async t=>{
 const port=18988,market={universe:async()=>universe,allQuotes:async({onProgress})=>{const p={active:false,totalStocks:120,totalBatches:3,completedBatches:3,received:120,missing:0,failedBatches:0};onProgress(p);return p;}};
 const server=createServer({port,market,auth:new AuthService()});server.listen(port,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const client=await authenticatedClient(`http://127.0.0.1:${port}`);const result=await client(`http://127.0.0.1:${port}/api/monitor/control`,{method:'POST',headers:{'Content-Type':'application/json','X-Capital-Client':'workspace'},body:JSON.stringify({action:'start',scope:'all',thresholdLots:150})});assert.equal(result.status,200);const state=await result.json();assert.equal(state.config.symbols.length,120);assert.equal(state.universe.otc,60);assert.equal(state.refreshSeconds,60);
});

