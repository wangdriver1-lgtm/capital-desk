import {randomUUID} from 'node:crypto';
import {taipeiDate,VolumeMonitor} from './volume-monitor.mjs';
const positive=n=>typeof n==='number'&&Number.isFinite(n)&&n>0;
function validateCardThreshold(lots){
  if(!Number.isInteger(lots)||lots<1||lots>1000000)throw Error('大量門檻須為 1 至 1,000,000 的整數張數。');
}
function exitPrices(order,fill){
  const {exitMode,takeProfit,stopLoss}=order.auto;
  if(!exitMode||exitMode==='price')return {upperPrice:takeProfit,lowerPrice:stopLoss};
  const unit=exitMode==='percent'?fill/100:1/(order.quantityLots*1000);
  return {upperPrice:Number((fill+takeProfit*unit).toPrecision(14)),
    lowerPrice:Number((fill-stopLoss*unit).toPrecision(14))};
}
export class PaperTrading{
  constructor({saved=null,now=()=>Date.now()}={}){
    if(saved&&(saved.version!==1||!saved.accounts||typeof saved.accounts!=='object'||Array.isArray(saved.accounts)))throw Error('模擬委託紀錄格式不正確');
    this.accounts=saved?.accounts||{};this.now=now;this.quotes=new Map();this.lastPollAt=null;this.error=null;
    this.cardMonitors=new WeakMap();
  }
  account(userId){return this.accounts[userId]??={watchlist:[],orders:[],fills:[]};}
  pinEvent(userId,id,pinned){if(typeof id!=='string'||!id.length||id.length>256||typeof pinned!=='boolean')throw Error('置頂紀錄格式不正確。');const account=this.account(userId),pins=account.pinnedEventIds||[];if(pinned&&!pins.includes(id)&&pins.length>=200)throw Error('最多可置頂 200 筆紀錄，請先取消部分置頂。');account.pinnedEventIds=pinned?[...new Set([...pins,id])]:pins.filter(value=>value!==id);}
  add(userId,instrument,thresholdLots){
    const account=this.account(userId);
    if(account.watchlist.some(s=>s.code===instrument.code))throw Error('此股票已在你的監控卡片中。');
    if(account.watchlist.length>=12)throw Error('每位使用者最多同時監看 12 檔股票。');
    if(thresholdLots!==undefined)validateCardThreshold(thresholdLots);
    account.watchlist.push({...instrument,thresholdLots});
  }
  remove(userId,code){
    const account=this.account(userId);
    if(account.orders.some(o=>o.code===code&&o.trigger==='buyCount'&&o.status==='waiting'))
      throw Error('此卡片有等待大量買入次數的規則，請先取消進場。');
    account.watchlist=account.watchlist.filter(s=>s.code!==code);
    if(account.cardHistory)delete account.cardHistory[code];
  }
  setThreshold(userId,code,lots){
    const card=this.account(userId).watchlist.find(s=>s.code===code);
    if(!card)throw Error('請先新增監控卡片。');
    validateCardThreshold(lots);
    card.thresholdLots=lots;
  }
  cardMonitor(account,card){
    let monitor=this.cardMonitors.get(card);
    if(!monitor){
      monitor=new VolumeMonitor({now:this.now,saved:account.cardHistory?.[card.code]});
      monitor.start({scope:'selected',instruments:[{code:card.code,name:card.name,market:card.market}],thresholdLots:card.thresholdLots||100});
      this.cardMonitors.set(card,monitor);
    }
    monitor.config.thresholdLots=card.thresholdLots||100;
    return monitor;
  }
  observeCards(batch){
    if(batch.stale||batch.batchError)return false;
    let changed=false;
    for(const account of Object.values(this.accounts)){
      for(const card of account.watchlist){
        const quote=batch.quotes.find(q=>q.code===card.code);
        if(!quote?.trade)continue;
        const monitor=this.cardMonitor(account,card);
        const before=monitor.events[0];
        monitor.ingest({quotes:[quote]});
        if(before!==monitor.events[0]){
          account.cardHistory??={};
          account.cardHistory[card.code]=monitor.serialize();
          changed=true;
        }
      }
    }
    return changed;
  }
  place(userId,input){
    const account=this.account(userId),instrument=account.watchlist.find(s=>s.code===input.code);
    if(!instrument)throw Error('請先將股票新增至即時監控卡片。');
    if(!['buy','sell'].includes(input.side)||!['cash','dayTrade'].includes(input.tradeMode)||!['market','above','below','either'].includes(input.trigger))throw Error('委託類型不正確。');
    if(!Number.isInteger(input.quantityLots)||input.quantityLots<1||input.quantityLots>1000)throw Error('模擬委託張數須為 1–1,000 的整數。');
    if(['above','either'].includes(input.trigger)&&!positive(input.upperPrice))throw Error('請輸入有效的上界價格。');
    if(['below','either'].includes(input.trigger)&&!positive(input.lowerPrice))throw Error('請輸入有效的下界價格。');
    if(input.trigger==='either'&&input.lowerPrice>=input.upperPrice)throw Error('下界價格必須低於上界價格。');
    let validDate=null;
    if(input.tradeMode==='dayTrade'){
      validDate=input.validDate;
      const at=Date.parse(`${validDate}T14:00:00+08:00`);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(validDate??'')||!Number.isFinite(at)||taipeiDate(at)!==validDate||at<=this.now()||at>this.now()+32*86400000)throw Error('當沖有效日期須為尚未結束的日期，且在未來 31 天內。');
    }
    if(account.orders.filter(o=>o.status==='waiting').length>=100)throw Error('最多可保留 100 筆待觸發模擬單。');
    const order={id:randomUUID(),code:instrument.code,name:instrument.name,instrument,side:input.side,tradeMode:input.tradeMode,trigger:input.trigger,quantityLots:input.quantityLots,upperPrice:['above','either'].includes(input.trigger)?input.upperPrice:null,lowerPrice:['below','either'].includes(input.trigger)?input.lowerPrice:null,validDate,status:'waiting',createdAt:new Date(this.now()).toISOString(),filledAt:null,fillPrice:null,triggeredBy:null};
    account.orders.unshift(order);this.expire();return order;
  }
  automate(userId,input){
    const account=this.account(userId);
    if(account.orders.some(o=>o.auto&&o.code===input.code&&o.status==='waiting'))throw Error('這檔股票已有進行中的自動模擬單。');
    const {entryPrice,buyCount,takeProfit,stopLoss,direction,exitMode='price'}=input;
    const byCount=direction==='buyCount';
    if(byCount){
      if(!Number.isSafeInteger(buyCount)||buyCount<1)throw Error('大量買入次數須為正整數。');
    }else if(!['above','below'].includes(direction)||!positive(entryPrice))throw Error('請確認進場條件與進場價。');
    if(!['percent','amount','price'].includes(exitMode)||!positive(takeProfit)||!positive(stopLoss))
      throw Error('停利及停損都須輸入正數。');
    if(exitMode==='percent'&&stopLoss>=100)throw Error('停損百分比須低於 100%。');
    if(exitMode==='price'&&(byCount||stopLoss>=entryPrice||takeProfit<=entryPrice))
      throw Error('請確認停損價低於進場價，且停利價高於進場價。');
    const order=this.place(userId,{code:input.code,side:'buy',tradeMode:'cash',quantityLots:input.quantityLots,trigger:byCount?'market':direction,upperPrice:entryPrice,lowerPrice:entryPrice});
    order.trigger=direction;
    order.auto={phase:'entry',entryPrice:byCount?null:entryPrice,buyCount:byCount?buyCount:null,exitMode,takeProfit,stopLoss};
    return order;
  }
  liquidate(userId,id){
    const order=this.account(userId).orders.find(o=>o.id===id);
    if(order?.auto?.phase!=='exit'||order.status!=='waiting')throw Error('找不到可出清的自動模擬持倉。');
    if(order.trigger==='market')return;
    order.trigger='market';
    order.marketRequestedAt=new Date(this.now()).toISOString();
  }
  cancel(userId,id){const order=this.account(userId).orders.find(o=>o.id===id);if(!order)throw Error('找不到你的模擬委託。');if(order.status!=='waiting')throw Error('此委託已結束，無法取消。');if(order.auto?.phase==='exit')throw Error('請從自動出清區管理這筆持倉。');order.status='cancelled';order.cancelledAt=new Date(this.now()).toISOString();}
  expire(){let changed=false;for(const account of Object.values(this.accounts))for(const o of account.orders){if(o.status==='waiting'&&o.tradeMode==='dayTrade'&&this.now()>=Date.parse(`${o.validDate}T14:00:00+08:00`)){o.status='expired';changed=true;}}return changed;}
  instruments(){const map=new Map();for(const account of Object.values(this.accounts)){for(const instrument of account.watchlist)map.set(instrument.code,instrument);for(const order of account.orders)if(order.status==='waiting')map.set(order.code,order.instrument);}return [...map.values()];}
  ingest(snapshot){
    if(snapshot.stale||snapshot.batchError){this.error='部分模擬交易參考行情暫時無法更新。';return false;}
    this.lastPollAt=new Date(this.now()).toISOString();this.error=null;let changed=this.expire();
    if(this.observeCards(snapshot))changed=true;
    for(const quote of snapshot.quotes){
      const latest=quote.trade?.price!=null?{...quote,price:quote.trade.price,updatedAt:quote.trade.updatedAt}:quote;
      this.quotes.set(quote.code,latest);
    }
    for(const account of Object.values(this.accounts)){
      const exits=[];
      for(const order of account.orders){
        if(order.status!=='waiting')continue;
        const quote=snapshot.quotes.find(q=>q.code===order.code),trade=quote?.trade,at=Date.parse(trade?.updatedAt),age=this.now()-at;
        if(!quote||!positive(trade?.price)||!Number.isFinite(at)||age< -5000||age>90000||at<Date.parse(order.createdAt)||quote.date!==taipeiDate(this.now())||trade.time<'09:00:00'||trade.time>'13:30:00')continue;
        if(order.tradeMode==='dayTrade'&&quote.date!==order.validDate)continue;
        if(order.auto?.phase==='exit'&&(at<=Date.parse(order.auto.entryAt)||at<Date.parse(order.marketRequestedAt||order.createdAt)))continue;
        let reason=null;
        if(order.trigger==='buyCount'){
          const count=account.cardHistory?.[order.code]?.days?.[quote.date]?.[order.code]?.buy||0;
          if(count>=order.auto.buyCount&&at>Date.parse(order.createdAt))reason='buyCount';
        }else if(order.trigger==='market')reason='market';
        else if(['above','either'].includes(order.trigger)&&trade.price>=order.upperPrice)reason='upper';
        else if(['below','either'].includes(order.trigger)&&trade.price<=order.lowerPrice)reason='lower';
        if(!reason)continue;
        order.status='filled';order.fillPrice=trade.price;order.filledAt=this.lastPollAt;order.tradeAt=trade.updatedAt;order.triggeredBy=reason;
        if(order.auto?.phase==='entry'){
          exits.push({id:randomUUID(),code:order.code,name:order.name,instrument:order.instrument,quantityLots:order.quantityLots,
            side:'sell',tradeMode:'cash',trigger:'either',...exitPrices(order,trade.price),
            validDate:null,status:'waiting',createdAt:this.lastPollAt,filledAt:null,fillPrice:null,triggeredBy:null,
            auto:{...order.auto,phase:'exit',entryId:order.id,entryAt:trade.updatedAt,entryFill:trade.price}});
        }
        account.fills.unshift({id:randomUUID(),orderId:order.id,code:order.code,name:order.name,side:order.side,tradeMode:order.tradeMode,quantityLots:order.quantityLots,price:trade.price,amount:trade.price*order.quantityLots*1000,tradeAt:trade.updatedAt,filledAt:this.lastPollAt,triggeredBy:reason});changed=true;
      }
      account.orders.unshift(...exits);
      account.fills=account.fills.slice(0,1000);
      const pending=account.orders.filter(o=>o.status==='waiting'),finished=account.orders.filter(o=>o.status!=='waiting').slice(0,2000);account.orders=[...pending,...finished].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    }
    return changed;
  }
  snapshot(userId,counts=[]){const account=this.account(userId);return {autoOrders:account.orders.filter(o=>o.auto&&o.status==="waiting").map(({instrument,...order})=>order),watchlist:account.watchlist,orders:account.orders.slice(0,300).map(({instrument,...order})=>order),fills:account.fills.slice(0,300),quotes:account.watchlist.map(s=>this.quotes.get(s.code)).filter(Boolean),counts:counts.filter(c=>account.watchlist.some(s=>s.code===c.code)),lastPollAt:this.lastPollAt,error:this.error,refreshSeconds:15};}
  serialize(){return {version:1,accounts:this.accounts};}
}
