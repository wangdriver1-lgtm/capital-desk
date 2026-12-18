import {test} from 'node:test';
import assert from 'node:assert/strict';
import {aggregate,combineQuote} from '../dist/planner.js';

const item={code:'5289',name:'宜鼎'};
const stock={...item,exchange:'TPEx',date:'2026-12-01',price:103,open:101,high:104,low:100};
const points=[
  {date:'2026-11-27',open:97,high:100,low:94,close:99},
  {date:'2026-11-30',open:99,high:102,low:98,close:100},
  {date:'2026-12-01',open:101,high:104,low:100,close:103}
];

test('Watchlist market data and daily candles work without planner responses',()=>{
  const q=combineQuote(item,stock,{points},null);
  assert.equal(q.price,103);
  assert.equal(q.market,'otc');
  assert.equal(q.session.open,101);
  assert.deepEqual(q.dailyChart,points);
  assert.equal(combineQuote({code:'0050'},{price:90,date:stock.date}).etf,true);
});

test('An older external quote cannot overwrite newer quotes or remove chart data',()=>{
  const external={price:99,date:'2026-11-27',bars:points.slice(0,1),plan:{status:'available'}};
  const q=combineQuote(item,stock,{points},external);
  assert.equal(q.price,103);
  assert.equal(q.plan.status,'available');
  assert.deepEqual(q.dailyChart,points);
});

test('Missing price uses a dated close, never an order price',()=>{
  const order={...item,price:500};
  assert.equal(combineQuote(order,null,null,null),null);
  const q=combineQuote(order,null,{points},null);
  assert.equal(q.price,103);
  assert.equal(q.priceType,'最近日線收盤');
  assert.equal(q.date,'2026-12-01');
});

test('Partial weeks and calendar months use actual OHLC daily values',()=>{
  const rows=[...points,{...points[2],close:null}];
  assert.deepEqual(aggregate(rows,'week'),[points[0],{date:'2026-12-01',open:99,high:104,low:98,close:103}]);
  assert.deepEqual(aggregate(rows,'month'),[{date:'2026-11-30',open:97,high:102,low:94,close:100},points[2]]);
});
