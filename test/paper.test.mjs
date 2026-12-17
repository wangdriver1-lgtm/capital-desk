import test from 'node:test';
import assert from 'node:assert/strict';
import {PaperTrading} from '../paper-trading.mjs';
const instrument={code:'2330',name:'台積電',market:'tse',exchange:'TWSE',channel:'tse_2330.tw'},base=Date.parse('2026-11-17T10:00:00+08:00');
function setup(){let now=base;const paper=new PaperTrading({now:()=>now});paper.add('alice',instrument);return {paper,advance:ms=>now+=ms,set:ms=>now=ms};}
const order=(extra={})=>({code:'2330',side:'buy',tradeMode:'cash',trigger:'market',quantityLots:1,...extra});
function snapshot(price=100,time='10:00:30'){return {quotes:[{code:'2330',name:'台積電',date:'2026-11-17',price,trade:{price,time,updatedAt:`2026-11-17T${time}+08:00`}}]};}
test('watch cards and orders belong to each authenticated user',()=>{const {paper}=setup();paper.add('bob',instrument);const created=paper.place('alice',order());assert.equal(paper.snapshot('bob').orders.length,0);assert.throws(()=>paper.cancel('bob',created.id));assert.equal(paper.snapshot('alice').orders.length,1);});
test('multiple market orders fill once using fresh quotes after creation',()=>{const {paper,advance}=setup();for(let i=0;i<3;i++)paper.place('alice',order({side:i===0?'sell':'buy'}));advance(30000);assert.equal(paper.ingest(snapshot()),true);paper.ingest(snapshot());assert.equal(paper.snapshot('alice').fills.length,3);assert.equal(paper.snapshot('alice').fills[0].amount,100000);});
test('old pre-order, stale, future and missing quotes never fill',()=>{const {paper,advance}=setup();paper.place('alice',order());paper.ingest(snapshot(100,'09:59:59'));paper.ingest({...snapshot(),stale:true});paper.ingest(snapshot(100,'10:05:00'));advance(200000);paper.ingest(snapshot());assert.equal(paper.snapshot('alice').fills.length,0);});
test('upper and lower conditions trigger independently and either is one-shot',()=>{const {paper,advance}=setup();paper.place('alice',order({trigger:'above',upperPrice:101}));paper.place('alice',order({trigger:'below',lowerPrice:99}));paper.place('alice',order({trigger:'either',upperPrice:102,lowerPrice:98}));advance(30000);paper.ingest(snapshot(100));assert.equal(paper.snapshot('alice').fills.length,0);advance(30000);paper.ingest(snapshot(103,'10:01:00'));assert.equal(paper.snapshot('alice').fills.length,2);advance(30000);paper.ingest(snapshot(97,'10:01:30'));assert.equal(paper.snapshot('alice').fills.length,3);assert.equal(paper.snapshot('alice').orders.filter(o=>o.trigger==='either')[0].triggeredBy,'upper');});
test('cancelled orders do not fill; removing a card preserves pending order and source polling',()=>{const {paper,advance}=setup();const cancelled=paper.place('alice',order());paper.cancel('alice',cancelled.id);paper.place('alice',order());paper.remove('alice','2330');assert.equal(paper.snapshot('alice').watchlist.length,0);assert.equal(paper.instruments().length,1);advance(30000);paper.ingest(snapshot());assert.equal(paper.snapshot('alice').fills.length,1);});
test('day-trade orders only fill on chosen valid date and expire after 14:00',()=>{const {paper,set}=setup();paper.place('alice',order({tradeMode:'dayTrade',validDate:'2026-11-18'}));paper.ingest(snapshot());assert.equal(paper.snapshot('alice').fills.length,0);set(Date.parse('2026-11-18T14:00:01+08:00'));assert.equal(paper.expire(),true);assert.equal(paper.snapshot('alice').orders[0].status,'expired');});
test('invalid bounds, fractional quantities and invalid calendar dates are rejected',()=>{const {paper}=setup();assert.throws(()=>paper.place('alice',order({trigger:'either',upperPrice:99,lowerPrice:100})));assert.throws(()=>paper.place('alice',order({quantityLots:1.5})));assert.throws(()=>paper.place('alice',order({trigger:'above',upperPrice:NaN})));assert.throws(()=>paper.place('alice',order({tradeMode:'dayTrade',validDate:'2026-11-31'})));});
test('paper ledger survives serialization without restoring stale quote prices',()=>{const {paper,advance}=setup();paper.place('alice',order());advance(30000);paper.ingest(snapshot());const restored=new PaperTrading({saved:JSON.parse(JSON.stringify(paper.serialize()))});assert.equal(restored.snapshot('alice').fills.length,1);assert.equal(restored.snapshot('alice').watchlist.length,1);assert.equal(restored.snapshot('alice').quotes.length,0);});

const rule={code:'2330',quantityLots:2,direction:'below',entryPrice:100,takeProfit:110,stopLoss:90};
test('count entry uses the card threshold and exits at a percentage of the observed fill',()=>{
  const {paper,advance}=setup();
  const sample=(price,time,volumeLots)=>{
    advance(10000);
    const batch=snapshot(price,time);
    batch.quotes[0].trade.volumeLots=volumeLots;
    paper.ingest(batch);
  };
  paper.setThreshold('alice','2330',50);
  sample(97,'10:00:10',50);
  sample(98,'10:00:20',50);
  paper.automate('alice',{...rule,direction:'buyCount',buyCount:2,exitMode:'percent',takeProfit:5,stopLoss:2});
  assert.throws(()=>paper.remove('alice','2330'));
  sample(99,'10:00:30',49);
  assert.equal(paper.snapshot('alice').fills.length,0);
  sample(100,'10:00:40',50);
  const [exit]=paper.snapshot('alice').autoOrders;
  assert.equal(exit.upperPrice,105);
  assert.equal(exit.lowerPrice,98);
  sample(98,'10:00:50',1);
  assert.deepEqual(paper.snapshot('alice').fills.map(f=>f.triggeredBy),['lower','buyCount']);
});
test('amount exits use total position and actual fill across restart',()=>{
  const {paper,advance}=setup();
  paper.automate('alice',{...rule,exitMode:'amount',takeProfit:1000,stopLoss:400});
  advance(30000);
  paper.ingest(snapshot(97));
  const restored=new PaperTrading({saved:structuredClone(paper.serialize()),now:()=>base+60000});
  const [exit]=restored.snapshot('alice').autoOrders;
  assert.equal(exit.upperPrice,97.5);
  assert.equal(exit.lowerPrice,96.8);
  restored.ingest(snapshot(97.49,'10:00:45'));
  assert.equal(restored.snapshot('alice').fills.length,1);
  restored.ingest(snapshot(97.5,'10:01:00'));
  assert.equal(restored.snapshot('alice').fills[0].triggeredBy,'upper');
});
for(const [exitPrice,reason] of [[112,'upper'],[88,'lower']]){
 test('automatic position closes once at fresh observed '+reason+' price across restart',()=>{
   const {paper,advance}=setup();
   paper.automate('alice',rule);
   assert.throws(()=>paper.automate('alice',rule));
   advance(30000);paper.ingest(snapshot(101));assert.equal(paper.snapshot('alice').fills.length,0);
   paper.ingest(snapshot(99));paper.remove('alice','2330');
   const restored=new PaperTrading({saved:JSON.parse(JSON.stringify(paper.serialize())),now:()=>base+60000});
   assert.equal(restored.instruments().length,1);
   restored.ingest(snapshot(exitPrice)); // repeated entry timestamp
   const [exit]=restored.snapshot('alice').autoOrders;
   assert.equal(exit.auto.entryFill,99);assert.throws(()=>restored.cancel('alice',exit.id));
   restored.ingest(snapshot(exitPrice,'10:01:00'));restored.ingest(snapshot(exitPrice,'10:01:00'));
   const result=restored.snapshot('alice');assert.equal(result.autoOrders.length,0);
   assert.deepEqual(result.fills.map(f=>[f.side,f.price,f.quantityLots,f.triggeredBy]),[['sell',exitPrice,2,reason],['buy',99,2,'lower']]);
 });
}
test('manual liquidation waits for fresh prices and cannot affect another account',()=>{
 const {paper,advance}=setup();
 assert.throws(()=>paper.automate('alice',{...rule,stopLoss:105}));
 const cancelled=paper.automate('alice',rule);paper.cancel('alice',cancelled.id);
 paper.automate('alice',{...rule,direction:'above'});advance(30000);paper.ingest(snapshot(103));
 const [exit]=paper.snapshot('alice').autoOrders;advance(15000);
 assert.throws(()=>paper.liquidate('bob',exit.id));paper.liquidate('alice',exit.id);
 paper.ingest(snapshot(102,'10:00:40'));assert.equal(paper.snapshot('alice').fills.length,1);
 advance(15000);paper.ingest(snapshot(102,'10:01:00'));assert.equal(paper.snapshot('alice').fills[0].triggeredBy,'market');
});
