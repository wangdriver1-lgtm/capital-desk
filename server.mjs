import {createWebUpdates} from './web-update.mjs';
import http from 'node:http';
import {scanGroups} from './quote-workers.mjs';
import {spawn} from 'node:child_process';
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createMarketData,DEFAULT_SYMBOLS} from './market-data.mjs';
import {VolumeMonitor} from './volume-monitor.mjs';
import {BrokerAuthService,SKCOMClient} from './broker-auth.mjs';
import {PaperTrading} from './paper-trading.mjs';
import {MarketOpenScheduler} from './market-open-scheduler.mjs';
import {selectedInstruments,prioritizeEvents} from './monitor-preferences.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
const routes={'/screen':'index.html','/planner.js':'planner.js','/':'index.html','/monitor':'index.html','/index.html':'index.html','/style.css':'style.css','/app.js':'app.js','/monitor-ui.js':'monitor-ui.js','/monitor-ranking.js':'monitor-ranking.js','/account-ui.js':'account-ui.js','/paper-ui.js':'paper-ui.js'};
function json(res,status,body){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body));}
export function createServer({port=8787,updates,market={...createMarketData(),allQuotes:options=>scanGroups(options,4),cardQuotes:options=>scanGroups(options,3)},monitor=new VolumeMonitor(),saveMonitor=async()=>{},initializeAllMarket=false,auth=new BrokerAuthService(),paper=new PaperTrading(),savePaper=async()=>{},autoStart=false,schedule=new MarketOpenScheduler({enabled:autoStart}),saveSchedule=async()=>{}}={}){
  const readAsset=file=>updates?.asset(file)??readFile(path.join(root,'dist',file));
  let polling=false,generation=0,saveChain=Promise.resolve(),storageError=null,scanController=null,lastScanStarted=-Infinity,closed=false;
  function persist(){const data=structuredClone(monitor.serialize());saveChain=saveChain.then(()=>saveMonitor(data)).then(()=>{storageError=null;},()=>{storageError='紀錄寫入失敗，目前只保留於記憶體。';});return saveChain;}
  let scheduleSaveChain=Promise.resolve(),scheduleStorageError=null,manualStarting=false;
  function persistSchedule(){const data=schedule.serialize();scheduleSaveChain=scheduleSaveChain.then(()=>saveSchedule(data)).then(()=>{scheduleStorageError=null;},()=>{scheduleStorageError='自動監控設定寫入失敗，重啟後可能無法保留。';});return scheduleSaveChain;}
  const monitorState=(limit=300,userId=null)=>{const state=monitor.snapshot(5000),pinnedEventIds=userId?(paper.account(userId).pinnedEventIds||[]):[];return {...state,events:prioritizeEvents(state.events,pinnedEventIds,limit),pinnedEventIds,storageError,automation:{...schedule.snapshot(),storageError:scheduleStorageError}};};
  async function pollAutomation(){
    if(closed||manualStarting)return;
    if(monitor.config.scope==='selected'&&!monitor.config.symbols.length){schedule.status='waiting-selection';return;}
    const changed=await schedule.tick({probe:async()=>{if(monitor.config.scope!=='selected')return market.quotes(DEFAULT_SYMBOLS);const snapshot={quotes:[]};await market.allQuotes({instruments:monitor.config.instruments,onBatch:batch=>{if(!batch.stale&&!batch.batchError)snapshot.quotes.push(...batch.quotes);}});return snapshot;},isRunning:()=>monitor.running,
      start:async canStart=>{const universe=await market.universe();if(manualStarting||!canStart())return false;const selected=monitor.config.scope==='selected';const instruments=selected?universe.instruments.filter(s=>monitor.config.symbols.includes(s.code)):universe.instruments;if(!instruments.length)return false;monitor.start({thresholdLots:monitor.config.thresholdLots,scope:selected?'selected':'all',instruments});monitor.setUniverse(universe);generation++;scanController?.abort();lastScanStarted=-Infinity;await persist();void pollMonitor();return true;},
      stop:async()=>{monitor.stop();generation++;scanController?.abort();await persist();}});
    if(changed)await persistSchedule();
  }
  const paperController=new AbortController();
  let paperPolling=false,paperSaveChain=Promise.resolve(),paperStorageError=null;
  function persistPaper(){const data=structuredClone(paper.serialize());paperSaveChain=paperSaveChain.then(()=>savePaper(data)).then(()=>{paperStorageError=null;},()=>{paperStorageError='模擬委託尚未成功寫入硬碟，請保留服務並檢查儲存空間。';});return paperSaveChain;}
  function paperState(id){
    const account=paper.account(id);
    const counts=account.watchlist.flatMap(card=>paper.cardMonitor(account,card).snapshot(0).counts);
    return {...paper.snapshot(id,counts),monitor:{running:!!account.watchlist.length,thresholdLots:100,date:monitor.snapshot(0).date},storageError:paperStorageError};
  }
  async function pollPaper(){
    if(closed||paperPolling)return;
    paperPolling=true;
    try{
      if(paper.expire())await persistPaper();
      const instruments=paper.instruments();
      if(!instruments.length)return;
      const scan=market.cardQuotes||market.allQuotes;
      const progress=await scan.call(market,{instruments,signal:paperController.signal,onBatch:batch=>{
        if(closed)return;
        if(paper.ingest(batch))void persistPaper();
      }});
      if(progress?.missing)paper.error='部分卡片未取得行情，保留上次報價與時間。';
    }catch{paper.error='無法更新卡片行情，待觸發委託不會使用舊價成交。';}
    finally{paperPolling=false;}
  }
  const paperTimer=setInterval(pollPaper,15000);paperTimer.unref();
  async function pollMonitor(){
    if(closed||polling||!monitor.running)return;
    const interval=monitor.config.scope==='selected'?15000:monitor.config.scope==='all'?60000:30000;
    if(Date.now()-lastScanStarted<interval)return;
    polling=true;lastScanStarted=Date.now();const revision=generation;scanController=new AbortController();
    try{
      if(monitor.config.scope==='all'||monitor.config.scope==='selected'){
        const universe=await market.universe();
        if(revision!==generation||!monitor.running)return;
        monitor.setUniverse(universe);
        if(!monitor.config.symbols.length){monitor.stop();await persist();return;}
        const progress=await market.allQuotes({instruments:monitor.config.instruments,signal:scanController.signal,
          onBatch:batch=>{if(revision!==generation||!monitor.running)return;const before=monitor.events[0]?.id;monitor.ingest(batch);if(monitor.events[0]?.id!==before)void persist();},
          onProgress:state=>{if(revision===generation&&monitor.running)monitor.scan=state;}});
        if(revision===generation&&monitor.running){monitor.error=[universe.stale?'公司清單暫時無法更新，使用上次取得的完整清單。':null,progress.failedBatches?`${progress.failedBatches} 批次查詢失敗，其餘成功資料已處理。`:progress.missing?`${progress.missing} 檔未回傳行情，其餘成功資料已處理。`:null].filter(Boolean).join(' ')||null;await persist();}
      }else{const quotes=await market.quotes(monitor.config.symbols);if(revision===generation&&monitor.running){monitor.ingest(quotes);await persist();}}
    }
    catch(error){if(revision===generation)monitor.fail(error.message);}
    finally{polling=false;if(revision!==generation&&monitor.running)void pollMonitor();}
  }
  const timer=setInterval(()=>{void pollMonitor();void pollAutomation();},1000);timer.unref();
  const server=http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'");
    if(!new Set([`127.0.0.1:${port}`,`localhost:${port}`]).has(req.headers.host)){json(res,403,{error:'只允許本機存取'});return;}
    const url=new URL(req.url,'http://localhost'),pathname=url.pathname;
    if(pathname==='/desktop/ready'&&process.env.CAPITAL_DESKTOP==='1'){
      const origin='https://wangdriver1-lgtm.github.io';
      if(req.headers.origin&&req.headers.origin!==origin)return json(res,403,{});
      res.setHeader('Access-Control-Allow-Origin',origin);
      res.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Private-Network','true');
      if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      if(req.method!=='GET')return json(res,405,{});
      return json(res,200,{application:'capital-desk',protocol:1});
    }
    const user=auth.current(req);
    const allowedPost=()=>req.headers['x-capital-client']==='workspace'&&String(req.headers['content-type']).startsWith('application/json')&&req.headers['sec-fetch-site']!=='cross-site'&&(!req.headers.origin||new Set([`http://127.0.0.1:${port}`,`http://localhost:${port}`]).has(req.headers.origin));
    async function bodyJson(){let raw='';for await(const part of req){raw+=part;if(Buffer.byteLength(raw)>8192)throw Error('請求內容過大');}return JSON.parse(raw);}
    if(pathname.startsWith('/api/auth/')){
      if(req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'不允許跨站讀取'});return;}
      try{
        if(req.method==='GET'&&pathname==='/api/auth/session'){json(res,200,{user,needsSetup:auth.needsSetup,provider:auth.provider||'local'});return;}
        if(req.method==='GET'&&pathname==='/api/auth/broker-status'){json(res,200,auth.status?await auth.status(user):{loggedIn:false,connected:false});return;}
        if(req.method==='GET'&&pathname==='/api/auth/users'){json(res,200,{users:auth.list(user)});return;}
        if(req.method!=='POST'||!allowedPost()){json(res,403,{error:'不允許的請求來源'});return;}
        const body=await bodyJson();
        if(pathname==='/api/auth/component-check'&&auth.componentStatus){json(res,200,await auth.componentStatus());return;}
        if(pathname==='/api/auth/guest'&&auth.guest){auth.logout(req);const account=auth.guest();res.setHeader('Set-Cookie',auth.cookie(auth.issue(account)));json(res,200,{user:account});return;}
        if(pathname==='/api/auth/logout'){auth.logout(req);res.setHeader('Set-Cookie',auth.clearCookie());json(res,200,{ok:true});return;}
        if(pathname==='/api/auth/setup'||pathname==='/api/auth/login'){
          const account=pathname.endsWith('setup')?await auth.createUser(body,{setup:true}):await auth.login(body,req.socket.remoteAddress);
          auth.logout(req);res.setHeader('Set-Cookie',auth.cookie(auth.issue(account)));json(res,200,{user:account});return;
        }
        if(pathname==='/api/auth/users'){const account=await auth.createUser(body,{actor:user});json(res,201,{user:account});return;}
        json(res,404,{error:'找不到此帳號操作'});return;
      }catch(error){json(res,error.status||(error instanceof SyntaxError?400:500),{error:error.status?error.message:error instanceof SyntaxError?'請求 JSON 格式不正確':'帳號操作失敗，請稍後重試。'});return;}
    }
    const publicAssets={'/tools.css':'tools.css','/workspace-tools.js':'workspace-tools.js','/login':'login.html','/login.js':'login.js','/auth.css':'auth.css','/style.css':'style.css'};
    if(process.env.CAPITAL_DESKTOP==='1')publicAssets['/desktop/open']='login.html';
    if(publicAssets[pathname]&&['GET','HEAD'].includes(req.method)){
      const file=publicAssets[pathname],data=await readAsset(file);res.writeHead(200,{'Content-Type':mime[path.extname(file)],'Cache-Control':'no-store'});res.end(req.method==='HEAD'?undefined:data);return;
    }
    if(!user){if(['/','/monitor','/screen','/index.html'].includes(pathname)){res.writeHead(302,{Location:`/login?next=${encodeURIComponent(pathname==='/index.html'?'/':pathname)}`,'Cache-Control':'no-store'});res.end();}else json(res,401,{error:'請先選擇群益登入或公開行情訪客模式。'});return;}
    if(pathname==='/api/web-update'){
      if(!updates)return json(res,503,{error:'請先升級本機程式。'});
      if(req.method!=='POST'||!allowedPost())return json(res,403,{error:'不允許的請求來源'});
      let action;
      try{
        const body=await bodyJson();
        action=body.action;
        if(action==='check')return json(res,200,await updates.check());
        if(action==='apply')return json(res,200,await updates.apply(body.version));
        return json(res,400,{error:'無效操作'});
      }catch{
        return json(res,502,{current:updates.current(),error:action==='apply'?'無法套用，請重新檢查版本。':'無法取得或驗證 GitHub 網頁版本，請稍後再試。'});
      }
    }
    if(pathname==='/api/paper/events'&&req.method==='GET'){
      if(req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'不允許跨站讀取'});return;}
      const code=url.searchParams.get('code'),instrument=paper.snapshot(user.id).watchlist.find(s=>s.code===code);
      if(!instrument){json(res,404,{error:'請先將此股票加入你的監控卡片。'});return;}
      const card=paper.cardMonitor(paper.account(user.id),instrument);
      const observed=card.snapshot(5000);
      const legacy=!instrument.thresholdLots&&!card.lastPollAt&&!observed.events.length;
      const history=legacy?monitor.snapshot(5000):observed;
      json(res,200,{instrument,date:observed.date,running:history.running,thresholdLots:observed.config.thresholdLots,
        events:history.events.filter(e=>e.code===code),retentionLimit:5000,error:paper.error});return;
    }
    if(pathname==='/api/paper'&&req.method==='GET'){if(paper.expire())await persistPaper();json(res,200,paperState(user.id));return;}
    if(pathname==='/api/paper/control'&&req.method==='POST'){
      if(!allowedPost()){json(res,403,{error:'不允許的請求來源'});return;}
      try{const body=await bodyJson();
        if(body.action==='add'){
          const universe=await market.universe(),instrument=universe.instruments.find(s=>s.code===String(body.code));
          if(!instrument)throw Error('請輸入官方清單中的上市／上櫃個股代碼。');
          paper.add(user.id,instrument,body.thresholdLots);
        }
        else if(body.action==='threshold')paper.setThreshold(user.id,body.code,body.thresholdLots);
        else if(body.action==='remove')paper.remove(user.id,String(body.code));
        else if(body.action==='place')paper.place(user.id,body);
        else if(body.action==='automate')paper.automate(user.id,body);
        else if(body.action==='liquidate')paper.liquidate(user.id,body.id);
        else if(body.action==='cancel')paper.cancel(user.id,String(body.id));
        else throw Error('不支援的模擬交易操作。');
        await persistPaper();json(res,200,paperState(user.id));void pollPaper();return;
      }catch(error){json(res,400,{error:error instanceof SyntaxError?'請求格式不正確':error.message});return;}
    }
    if(req.method==='POST'&&pathname==='/api/monitor/control'){
      if(!allowedPost()){json(res,403,{error:'不允許的請求來源'});return;}
      try{
        let raw='';for await(const part of req){raw+=part;if(Buffer.byteLength(raw)>8192)throw Error('請求內容過大');}
        const body=JSON.parse(raw);
        if(body.action==='pin'){
          const retainedIds=new Set(monitor.snapshot(5000).events.map(e=>e.id));
          if(body.pinned===true&&!retainedIds.has(body.id))throw Error('此紀錄已不在今日保留的明細中。');
          const account=paper.account(user.id);account.pinnedEventIds=(account.pinnedEventIds||[]).filter(id=>retainedIds.has(id));
          paper.pinEvent(user.id,body.id,body.pinned);await persistPaper();json(res,200,monitorState(300,user.id));return;
        }
        if(body.action==='start'||body.action==='selection'){
          if(manualStarting)throw Error('正在開始監控，請稍候。');manualStarting=true;const manualRevision=++schedule.revision;
          try{
          if(body.scope==='selected'||body.action==='selection'){
            const universe=await market.universe();if(manualRevision!==schedule.revision)throw Error('選股操作已取消，請重新套用。');const instruments=selectedInstruments(body.symbols,universe);
            if(body.action==='selection')monitor.select(instruments);else monitor.start({thresholdLots:body.thresholdLots,scope:'selected',instruments});monitor.setUniverse(universe);
          }else if(body.scope==='all'){
            const universe=await market.universe();
            if(manualRevision!==schedule.revision)throw Error('開始操作已取消，請重新確認監控設定。');
            monitor.start({thresholdLots:body.thresholdLots,scope:'all',instruments:universe.instruments});monitor.setUniverse(universe);
          }else monitor.start(body);
          if(body.action==='start')schedule.manualStart();
          generation++;scanController?.abort();lastScanStarted=-Infinity;
          }finally{manualStarting=false;}
        }
        else if(body.action==='pause'){schedule.pauseToday();monitor.stop();generation++;scanController?.abort();}
        else if(body.action==='automation'){schedule.setEnabled(body.enabled);}
        else if(body.action==='reset'){monitor.resetToday();}
        else throw Error('不支援的監控操作');
        await persist();await persistSchedule();json(res,200,monitorState(300,user.id));
        if(body.action==='start'||body.action==='selection')void pollMonitor();if(body.action==='automation'||body.action==='selection')void pollAutomation();return;
      }catch(error){json(res,400,{error:error instanceof SyntaxError?'請求 JSON 格式不正確':error.message});return;}
    }
    if(!['GET','HEAD'].includes(req.method)){json(res,405,{error:'此看盤服務不接受券商登入或下單。'});return;}
    if(req.headers['sec-fetch-site']==='cross-site'){json(res,403,{error:'不允許跨站讀取'});return;}
    try{
      if(pathname==='/api/status'){json(res,200,{service:'capital-public-market',authenticationRequired:true,refreshSeconds:30});return;}
      if(pathname==='/api/planner'){
        json(res,200,await market.planner(url.searchParams.get('section'),url.searchParams.get('code')));return;
      }
      if(pathname==='/api/monitor'){json(res,200,monitorState(url.searchParams.get('export')==='1'?5000:300,user.id));return;}
      if(pathname==='/api/instruments'){json(res,200,await market.instruments());return;}
      if(pathname==='/api/quotes'){const symbols=url.searchParams.has('symbols')?url.searchParams.get('symbols').split(','):DEFAULT_SYMBOLS;json(res,200,await market.quotes(symbols));return;}
      if(pathname==='/api/history'){json(res,200,await market.history(url.searchParams.get('symbol')||''));return;}
      if(!routes[pathname]){json(res,404,{error:'找不到此頁面或 API'});return;}
      const file=routes[pathname],data=await readAsset(file);
      res.writeHead(200,{'Content-Type':mime[path.extname(file)],'Cache-Control':'no-store'});res.end(req.method==='HEAD'?undefined:data);
    }catch(err){json(res,/代碼|1–30/.test(err.message)?400:502,{error:err.message});}
  });
  server.on('close',()=>{closed=true;paperController.abort();clearInterval(timer);clearInterval(paperTimer);schedule.close();generation++;scanController?.abort();auth.close?.();});
  server.on('listening',()=>{void pollAutomation();void pollPaper();});
  if(initializeAllMarket)server.on('listening',()=>{void market.universe().then(universe=>{if(!monitor.running){monitor.setUniverse(universe);void persist();}}).catch(()=>monitor.fail('全市場公司清單載入失敗，請檢查來源後再開始監控。'));});
  return server;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const port=Number(process.env.PORT||8787);
  const address=`http://127.0.0.1:${port}`;
  const openRequested=process.argv.includes('--open') && process.platform==='win32';
  function openMonitor(){
    const browser=spawn('explorer.exe',[address+'/monitor'],{stdio:'ignore',windowsHide:true});
    browser.on('error',()=>console.error('Open '+address+'/monitor in your browser.'));
    browser.unref();
  }
  const session=openRequested ? await fetch(address+'/api/auth/session',{redirect:'error',signal:AbortSignal.timeout(2000)})
    .then(response=>response.json()).catch(()=>null) : null;
  if(session?.provider==='capital')openMonitor();
  else await startWorkspace({port,address,openRequested,openMonitor});
}

async function startWorkspace({port,address,openRequested,openMonitor}){
  const dataDirectory=process.env.CAPITAL_DATA_DIR||path.join(root,'.data'),dataFile=path.join(dataDirectory,'volume-monitor.json');
  let saved=null;try{saved=JSON.parse(await readFile(dataFile,'utf8'));}catch(error){if(error.code!=='ENOENT')process.stderr.write('Monitor history could not be read; check .data/volume-monitor.json.\n');}
  const saveMonitor=async data=>{await mkdir(dataDirectory,{recursive:true});await writeFile(dataFile+'.tmp',JSON.stringify(data),'utf8');await rename(dataFile+'.tmp',dataFile);};
  const scheduleFile=path.join(dataDirectory,'monitor-schedule.json');let savedSchedule=null;
  try{savedSchedule=JSON.parse(await readFile(scheduleFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw Error('自動監控設定無法讀取，請檢查 .data/monitor-schedule.json。');}
  const saveSchedule=async data=>{await mkdir(dataDirectory,{recursive:true});await writeFile(scheduleFile+'.tmp',JSON.stringify(data),'utf8');await rename(scheduleFile+'.tmp',scheduleFile);};
  let brokerConfig={};
  try{brokerConfig=JSON.parse(await readFile(path.join(dataDirectory,'broker-config.json'),'utf8'));}catch(error){if(error.code!=='ENOENT')throw Error('群益元件路徑設定無法讀取，請檢查 .data/broker-config.json。');}
  const auth=new BrokerAuthService({clientFactory:()=>new SKCOMClient({python:process.env.CAPITAL_PYTHON||brokerConfig.python,dll:process.env.SKCOM_DLL||brokerConfig.dll})});
  const paperFile=path.join(dataDirectory,'paper-trading.json');let savedPaper=null;
  try{savedPaper=JSON.parse(await readFile(paperFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw Error('模擬委託資料無法讀取，服務不會清除原紀錄。');}
  const savePaper=async data=>{await mkdir(dataDirectory,{recursive:true});await writeFile(paperFile+'.tmp',JSON.stringify(data),{encoding:'utf8',mode:0o600});await rename(paperFile+'.tmp',paperFile);};
  const server=createServer({port,updates:await createWebUpdates(dataDirectory),monitor:new VolumeMonitor({saved,selectedOnly:true}),saveMonitor,initializeAllMarket:true,auth,paper:new PaperTrading({saved:savedPaper}),savePaper,schedule:new MarketOpenScheduler({saved:savedSchedule}),saveSchedule});
  server.listen(port,'127.0.0.1',()=>{
    console.log('Public market workspace: '+address+'/monitor');
    if(openRequested)openMonitor();
  });
  server.on('error',err=>{process.stderr.write(err.code==='EADDRINUSE'?`Port ${port} is already in use.\n`:'Server could not start.\n');process.exitCode=1;});
  const shutdown=()=>server.close(()=>process.exit(0));
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,shutdown);
  if(process.env.CAPITAL_DESKTOP==='1'){
    process.stdin.once('end',shutdown);
    process.stdin.resume();
  }
}
