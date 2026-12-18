import test from 'node:test';
import assert from 'node:assert/strict';
import {createMarketData,normalizeOtcHistory} from '../market-data.mjs';

const stocks=[{c:'5289',n:'宜鼎',ex:'otc',z:'752'},{c:'2330',n:'台積電',ex:'tse',z:'1000'},{c:'0050',n:'元大台灣50',ex:'tse',z:'15'}];
const daily={stat:'ok',tables:[{subtitle:'5289 宜鼎 115年11月',data:[['115/11/02','1,132','1,238,067','1,075','1,115','1,075','1,110']]}]};
const response=value=>({ok:true,json:async()=>value});

test('A cold start can resolve an OTC stock before the security catalog has loaded',async()=>{
  const urls=[];
  const service=createMarketData({fetcher:async url=>{
    urls.push(url);
    return response(url.hostname==='mis.twse.com.tw'?{rtcode:'0000',msgArray:stocks}:daily);
  }});
  const result=await service.quotes(['5289']);
  assert.match(urls[0].searchParams.get('ex_ch'),/otc_5289\.tw/);
  assert.deepEqual(result.missing,[]);
  assert.equal(result.quotes.length,1);
  assert.equal(result.quotes[0].exchange,'TPEx');
  const history=await service.history('5289');
  assert.equal(history.points[0].close,1110);
  assert.equal(history.points[0].volumeShares,1132000);
  assert.ok(urls.slice(1).every(url=>url.hostname==='www.tpex.org.tw'&&url.searchParams.get('code')==='5289'));
  assert.throws(()=>normalizeOtcHistory(daily,'2330'));
});

test('Watchlist lookup combines the stock roster and ETF feeds, without changing monitoring instruments',async()=>{
  let channels;
  const service=createMarketData({fetcher:async input=>{
    const url=new URL(input);
    if(url.hostname==='mis.twse.com.tw'){
      channels=url.searchParams.get('ex_ch').split('|');
      return response({rtcode:'0000',msgArray:stocks});
    }
    if(url.pathname.endsWith('STOCK_DAY_ALL'))return response([{Code:'0050',Name:'元大台灣50'},{Code:'030001',Name:'權證'}]);
    if(url.pathname.endsWith('daily_close_quotes'))return response([{SecuritiesCompanyCode:'5289',CompanyName:'宜鼎'}]);
    const otc=url.hostname==='www.tpex.org.tw';
    return response([{'公司代號':otc?'5289':'2330','公司簡稱':otc?'宜鼎':'台積電'}]);
  }});
  const list=await service.instruments();
  assert.equal(list.partial,false);
  assert.deepEqual(list.instruments.map(x=>x.code).sort(),['0050','2330','5289']);
  assert.equal((await service.universe()).instruments.length,2);
  const result=await service.quotes(['2330','5289','0050']);
  assert.deepEqual(result.missing,[]);
  assert.deepEqual(channels.slice(0,3),['tse_2330.tw','otc_5289.tw','tse_0050.tw']);
});
