import test from 'node:test';
import assert from 'node:assert/strict';
import {VolumeMonitor,validateMonitorConfig} from '../volume-monitor.mjs';
import {normalizeQuote} from '../market-data.mjs';

const base=Date.parse('2026-11-17T10:00:00+08:00');
function setup(){let now=base;const monitor=new VolumeMonitor({now:()=>now});monitor.start({thresholdLots:100,symbols:['2330']});return {monitor,advance:(ms=30000)=>now+=ms,get now(){return now;}};}
function quote({price=100,lots=10,cumulative=1000,time='10:00:00',date='2026-11-17'}={}){return {code:'2330',name:'台積電',date,trade:{price,volumeLots:lots,cumulativeLots:cumulative,time,updatedAt:`${date}T${time}+08:00`}};}
function feed(m,q,extra={}){m.ingest({quotes:[q],stale:false,...extra});}
test('latest matching volume is distinct from cumulative lots and zero stays zero',()=>{
 const q=normalizeQuote({c:'2330',n:'台積電',z:'100',tv:'150',v:'10000',d:'20261117',t:'10:00:00',trade:{z:'100',v:120,t:'10:00:00'}});assert.equal(q.trade.volumeLots,120);assert.equal(q.trade.cumulativeLots,10000);
 assert.equal(normalizeQuote({c:'2330',tv:'-',v:'10000'}).trade.volumeLots,null);
 assert.equal(normalizeQuote({c:'2330',tv:'150',trade:{v:0}}).trade.volumeLots,null);
});
test('first snapshot establishes baseline, new large uptick counts once',()=>{
 const s=setup();feed(s.monitor,quote({lots:200}));assert.equal(s.monitor.snapshot().counts.length,0);
 s.advance();const q=quote({price:101,lots:100,cumulative:1200,time:'10:00:30'});feed(s.monitor,q);feed(s.monitor,q);
 assert.equal(s.monitor.snapshot().counts[0].buy,1);assert.equal(s.monitor.snapshot().events.length,1);assert.equal(s.monitor.snapshot().events[0].thresholdLots,100);
});
test('downticks are sell estimates; unchanged prices stay unknown',()=>{
 const s=setup();feed(s.monitor,quote());s.advance();feed(s.monitor,quote({price:99,lots:150,cumulative:1150,time:'10:00:30'}));s.advance();feed(s.monitor,quote({price:99,lots:150,cumulative:1300,time:'10:01:00'}));
 assert.equal(s.monitor.snapshot().counts[0].sell,1);assert.equal(s.monitor.snapshot().counts[0].unknown,1);assert.equal(s.monitor.snapshot().counts[0].buy,0);
});
test('threshold uses latest matching lots, never the accumulated-volume delta',()=>{
 const s=setup();feed(s.monitor,quote());s.advance();feed(s.monitor,quote({price:101,lots:99,cumulative:5000,time:'10:00:30'}));assert.equal(s.monitor.snapshot().counts.length,0);
});
test('stale, overnight, future and old-session quotes cannot trigger',()=>{
 const s=setup();feed(s.monitor,quote());s.advance();feed(s.monitor,quote({price:101,lots:1000,time:'10:00:30'}),{stale:true});assert.equal(s.monitor.snapshot().counts.length,0);
 for(const q of [quote({price:102,lots:500,date:'2026-11-16'}),quote({price:102,lots:500,time:'10:03:00'}),quote({price:102,lots:500,time:'09:50:00'})])feed(s.monitor,q);
 assert.equal(s.monitor.snapshot().counts.length,0);
});
test('out-of-order same-second snapshots and cumulative resets do not count',()=>{
 const s=setup();feed(s.monitor,quote());s.advance();feed(s.monitor,quote({price:101,lots:100,cumulative:900,time:'10:00:30'}));assert.equal(s.monitor.snapshot().counts.length,0);
 feed(s.monitor,quote({price:102,lots:200,cumulative:850,time:'10:00:30'}));assert.equal(s.monitor.snapshot().counts.length,0);
});
test('new same-second snapshot requires advancing cumulative volume',()=>{
 const s=setup();feed(s.monitor,quote());feed(s.monitor,quote({price:101,lots:100,cumulative:1100}));assert.equal(s.monitor.snapshot().counts[0].buy,1);
});
test('pause, resume and threshold edits preserve counts and re-prime the baseline',()=>{
 const s=setup();feed(s.monitor,quote());s.advance();feed(s.monitor,quote({price:101,lots:100,time:'10:00:30',cumulative:1100}));s.monitor.stop();s.advance();feed(s.monitor,quote({price:102,lots:100,time:'10:01:00',cumulative:1200}));assert.equal(s.monitor.snapshot().counts[0].buy,1);
 s.monitor.start({thresholdLots:200,symbols:['2330']});feed(s.monitor,quote({price:102,lots:500,time:'10:01:00',cumulative:1200}));assert.equal(s.monitor.snapshot().counts[0].buy,1);
});
test('saved counters survive restart paused and reset does not replay prior snapshots',()=>{
 const s=setup();feed(s.monitor,quote());s.advance();const q=quote({price:101,lots:100,cumulative:1100,time:'10:00:30'});feed(s.monitor,q);
 const restored=new VolumeMonitor({now:()=>s.now,saved:JSON.parse(JSON.stringify(s.monitor.serialize()))});assert.equal(restored.running,false);assert.equal(restored.snapshot().counts[0].buy,1);
 s.monitor.resetToday();feed(s.monitor,q);assert.equal(s.monitor.snapshot().events.length,0);assert.equal(s.monitor.snapshot().counts.length,0);
});
test('daily counters switch dates and retain prior-day history',()=>{
 const s=setup();feed(s.monitor,quote());s.advance();feed(s.monitor,quote({price:101,lots:100,cumulative:1100,time:'10:00:30'}));s.advance(86400000);assert.equal(s.monitor.snapshot().counts.length,0);assert.equal(s.monitor.serialize().days['2026-11-17']['2330'].buy,1);
 feed(s.monitor,quote({date:'2026-11-18',time:'10:00:30',price:100,lots:500,cumulative:9000}));assert.equal(s.monitor.snapshot().counts.length,0);
});
test('invalid thresholds cannot become active configurations',()=>{
 for(const n of [0,-1,1.5,Infinity,NaN,1000001])assert.throws(()=>validateMonitorConfig({thresholdLots:n,symbols:['2330']}));
 assert.throws(()=>validateMonitorConfig({thresholdLots:100,symbols:[]}));
});
