import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from '../server.mjs';
import {AuthService} from '../auth.mjs';
import {PaperTrading} from '../paper-trading.mjs';
import {VolumeMonitor} from '../volume-monitor.mjs';
import {authenticatedClient} from './helpers.mjs';

test('card thresholds and observed trades are independent by account and survive restart',()=>{
  let clock=Date.parse('2026-11-23T10:00:00+08:00');
  const now=()=>clock;
  const stock={code:'2330',name:'台積電',market:'tse'};
  const paper=new PaperTrading({now});
  paper.add('a',stock,10);
  paper.add('b',stock,100);
  const sample=(time,price)=>{
    const updatedAt='2026-11-23T'+time+'+08:00';
    clock=Date.parse(updatedAt);
    paper.observeCards({quotes:[{...stock,date:'2026-11-23',trade:{price,time,updatedAt,volumeLots:20}}]});
  };
  sample('10:00:00',100);
  sample('10:00:15',101);
  sample('10:00:15',101);
  assert.throws(()=>paper.setThreshold('a',stock.code,0));
  paper.setThreshold('a',stock.code,30);
  paper.setThreshold('b',stock.code,20);
  sample('10:00:30',99);
  const restored=new PaperTrading({now,saved:structuredClone(paper.serialize())});
  const read=id=>{
    const account=restored.account(id);
    return restored.cardMonitor(account,account.watchlist[0]).snapshot();
  };
  assert.equal(read('a').config.thresholdLots,30);
  assert.deepEqual(read('a').events.map(e=>[e.side,e.thresholdLots]),[['buy',10]]);
  assert.deepEqual(read('b').events.map(e=>[e.side,e.thresholdLots]),[['sell',20]]);
});

test('stock card details expose only the selected personal card, include older retained events and preserve trade timestamps',async t=>{
 const now=()=>Date.parse('2026-11-23T10:10:00+08:00'),instrument={code:'2330',name:'台積電',market:'tse',exchange:'TWSE',channel:'tse_2330.tw'};
 const event={id:'selected',code:'2330',name:'台積電',date:'2026-11-23',side:'buy',price:100,volumeLots:150,thresholdLots:100,tradeAt:'2026-11-23T10:00:00+08:00',observedAt:'2026-11-23T10:00:05+08:00'};
 const unrelated=Array.from({length:350},(_,i)=>({...event,id:'other'+i,code:'2317'}));
 const monitor=new VolumeMonitor({now,saved:{version:1,config:{thresholdLots:100,symbols:['2330','2317']},events:[...unrelated,event,{...event,id:'sell',side:'sell',volumeLots:200},{...event,id:'old',date:'2026-11-22'}]}});
 const market={universe:async()=>({instruments:[instrument]}),allQuotes:async({onBatch})=>{onBatch({quotes:[{code:'2330',price:100,updatedAt:event.tradeAt}],stale:false});return {};}};
 const port=18992,server=createServer({port,auth:new AuthService(),paper:new PaperTrading({now}),monitor,market});server.listen(port,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));const base=`http://127.0.0.1:${port}`;
 assert.equal((await fetch(base+'/api/paper/events?code=2330')).status,401);
 const client=await authenticatedClient(base);assert.equal((await client(base+'/api/paper/events?code=2330')).status,404);
 assert.equal((await client(base+'/api/paper/control',{method:'POST',headers:{'Content-Type':'application/json','X-Capital-Client':'workspace'},body:JSON.stringify({action:'add',code:'2330'})})).status,200);
 const response=await client(base+'/api/paper/events?code=2330');assert.equal(response.status,200);const detail=await response.json();assert.deepEqual(detail.events.map(e=>e.id),['selected','sell']);assert.equal(detail.events[0].tradeAt,event.tradeAt);assert.equal(detail.events[1].volumeLots,200);assert.equal(detail.thresholdLots,100);assert.equal(detail.running,false);assert.equal(detail.retentionLimit,5000);
 assert.equal((await client(base+'/api/paper/events?code=2317')).status,404);
 assert.equal((await client(base+'/api/paper/events?code=2330',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
 const state=await(await client(base+'/api/paper')).json();assert.equal(state.quotes[0].price,100);assert.equal(state.monitor.thresholdLots,100);assert.equal(state.monitor.date,'2026-11-23');
});
