import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {MarketOpenScheduler,hasOpeningTrade,taipeiSession} from '../market-open-scheduler.mjs';
import {createServer} from '../server.mjs';
import {AuthService} from '../auth.mjs';
import {VolumeMonitor} from '../volume-monitor.mjs';
import {authenticatedClient} from './helpers.mjs';
const at=text=>Date.parse(text+'+08:00');
function quote(day='2026-12-01',clock='09:00:05'){return {quotes:[{code:'2330',date:day,trade:{price:100,time:clock,updatedAt:`${day}T${clock}+08:00`}}]};}
function setup(time='2026-12-01T09:00:10',saved=null){let now=at(time),running=false,starts=0,stops=0,probes=0;const scheduler=new MarketOpenScheduler({now:()=>now,saved});const hooks={probe:async()=>{probes++;return quote();},isRunning:()=>running,start:async canStart=>{if(!canStart())return false;running=true;starts++;return true;},stop:async()=>{running=false;stops++;}};return {scheduler,hooks,set:value=>now=at(value),get:()=>({running,starts,stops,probes})};}

test('Taipei trading windows are independent of execution host timezone',()=>{
 assert.equal(taipeiSession(Date.parse('2026-12-01T01:00:00Z')).clock,'09:00:00');
 for(const value of ['2026-12-01T08:59:59','2026-12-01T13:30:01','2026-12-05T09:10:00','2026-12-06T09:10:00'])assert.equal(taipeiSession(at(value)).canStart,false);
 assert.equal(taipeiSession(at('2026-12-01T09:00:00')).canStart,true);
});
test('fresh actual regular-session trade is required; holiday old price, stale and future snapshots fail closed',()=>{
 const now=at('2026-12-01T09:00:10');assert.equal(hasOpeningTrade(quote(),now),true);
 for(const snapshot of [quote('2026-11-30'),{...quote(),stale:true},{...quote(),batchError:true},quote('2026-12-01','09:01:00'),quote('2026-12-01','08:59:59'),{quotes:[]}])assert.equal(hasOpeningTrade(snapshot,now),false);
 assert.equal(hasOpeningTrade(quote(),at('2026-12-01T09:02:00')),false);
});
test('closed hours, weekend and disabled setting do not probe or start',async()=>{
 for(const value of ['2026-12-01T08:00:00','2026-12-01T14:00:00','2026-12-05T09:10:00']){const s=setup(value);await s.scheduler.tick(s.hooks);assert.deepEqual(s.get(),{running:false,starts:0,stops:0,probes:0});}
 const s=setup();s.scheduler.setEnabled(false);await s.scheduler.tick(s.hooks);assert.equal(s.get().starts,0);assert.equal(s.get().probes,0);
});
test('opening starts once; automatic session stops at 13:35 and can start next trading day',async()=>{
 const s=setup();await s.scheduler.tick(s.hooks);await s.scheduler.tick(s.hooks);assert.equal(s.get().starts,1);assert.equal(s.scheduler.snapshot().status,'monitoring');
 s.set('2026-12-01T13:34:59');await s.scheduler.tick(s.hooks);assert.equal(s.get().running,true);
 s.set('2026-12-01T13:35:00');await s.scheduler.tick(s.hooks);assert.equal(s.get().running,false);assert.equal(s.get().stops,1);
 s.set('2026-12-02T09:00:10');s.hooks.probe=async()=>quote('2026-12-02');await s.scheduler.tick(s.hooks);assert.equal(s.get().starts,2);
});
test('manual pause persists through restart for today; tomorrow and explicit re-enable can resume',async()=>{
 const s=setup();s.scheduler.pauseToday();const restored=setup('2026-12-01T09:00:10',s.scheduler.serialize());await restored.scheduler.tick(restored.hooks);assert.equal(restored.get().starts,0);assert.equal(restored.scheduler.snapshot().pausedToday,true);
 restored.set('2026-12-02T09:00:10');restored.hooks.probe=async()=>quote('2026-12-02');await restored.scheduler.tick(restored.hooks);assert.equal(restored.get().starts,1);
 s.scheduler.setEnabled(true);await s.scheduler.tick(s.hooks);assert.equal(s.get().starts,1);
});
test('startup in the middle of trading resumes using a current trade, but source outage retries at most every 30 seconds',async()=>{
 const s=setup('2026-12-01T10:00:00');s.hooks.probe=async()=>{throw Error('offline');};await s.scheduler.tick(s.hooks);assert.equal(s.scheduler.snapshot().status,'retrying');let checks=0;s.hooks.probe=async()=>{checks++;return quote('2026-12-01','10:00:25');};await s.scheduler.tick(s.hooks);assert.equal(checks,0);s.set('2026-12-01T10:00:30');await s.scheduler.tick(s.hooks);assert.equal(checks,1);assert.equal(s.get().starts,1);
});
test('pause, disable or service closure during in-flight opening probe prevents late start',async()=>{
 for(const cancel of [s=>s.pauseToday(),s=>s.setEnabled(false),s=>s.close()]){const s=setup();let release;s.hooks.probe=()=>new Promise(resolve=>release=resolve);const pending=s.scheduler.tick(s.hooks);await s.scheduler.tick(s.hooks);cancel(s.scheduler);release(quote());await pending;assert.equal(s.get().starts,0);}
});
test('delayed universe load must recheck time, quote age and manual cancellation before starting',async()=>{
 for(const end of ['2026-12-01T13:30:01','2026-12-01T09:02:00']){const s=setup();s.hooks.start=async canStart=>{s.set(end);assert.equal(canStart(),false);return false;};await s.scheduler.tick(s.hooks);assert.equal(s.get().starts,0);}
});
test('manual running sessions are not stopped by auto scheduler; disabling auto does not stop an existing automatic session early',async()=>{
 const s=setup();await s.scheduler.tick(s.hooks);s.scheduler.manualStart();s.set('2026-12-01T14:00:00');await s.scheduler.tick(s.hooks);assert.equal(s.get().stops,0);
 const automatic=setup();await automatic.scheduler.tick(automatic.hooks);automatic.scheduler.setEnabled(false);await automatic.scheduler.tick(automatic.hooks);assert.equal(automatic.get().running,true);automatic.set('2026-12-01T13:35:00');await automatic.scheduler.tick(automatic.hooks);assert.equal(automatic.get().stops,1);
});
test('schedule restore validates persisted settings',()=>{assert.throws(()=>new MarketOpenScheduler({saved:{version:1,enabled:'true',pausedDate:null}}));const s=new MarketOpenScheduler({saved:{version:1,enabled:false,pausedDate:null}});assert.equal(s.snapshot().enabled,false);assert.throws(()=>s.setEnabled('false'));});
test('server autostarts selected stocks without a browser login, retains threshold and stores manual pause',async t=>{
 let now=at('2026-12-01T09:00:10');const scheduler=new MarketOpenScheduler({now:()=>now}),monitor=new VolumeMonitor({now:()=>now});monitor.config.thresholdLots=321;
 const instrument={code:'2330',name:'台積電',market:'tse',exchange:'TWSE',channel:'tse_2330.tw'};monitor.select([instrument]);let saved=null;
 const market={quotes:async()=>quote(),universe:async()=>({instruments:[instrument],total:1}),allQuotes:async({onBatch})=>{onBatch(quote());return {};}};
 const port=18993,server=createServer({port,market,monitor,schedule:scheduler,auth:new AuthService(),saveSchedule:async value=>{saved=value;}});server.listen(port,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
 // Auth hashing gives the independent startup callback time to complete.
 const base=`http://127.0.0.1:${port}`,client=await authenticatedClient(base);assert.equal(monitor.running,true);assert.equal(monitor.config.scope,'selected');assert.equal(monitor.config.thresholdLots,321);
 const post=(body,extra={})=>client(base+'/api/monitor/control',{method:'POST',headers:{'Content-Type':'application/json','X-Capital-Client':'workspace',...extra},body:JSON.stringify(body)});
 assert.equal((await post({action:'automation',enabled:false},{Origin:'https://evil.test'})).status,403);
 assert.equal((await post({action:'automation',enabled:'false'})).status,400);
 assert.equal((await post({action:'automation',enabled:false})).status,200);assert.equal(saved.enabled,false);assert.equal(monitor.running,true);
 assert.equal((await post({action:'pause'})).status,200);assert.equal(saved.pausedDate,'2026-12-01');assert.equal(monitor.running,false);
 const status=await(await client(base+'/api/monitor')).json();assert.equal(status.automation.pausedToday,true);assert.equal(status.automation.enabled,false);
});

