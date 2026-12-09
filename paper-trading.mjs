import {randomUUID} from 'node:crypto';
import {taipeiDate} from './volume-monitor.mjs';
const positive=n=>typeof n==='number'&&Number.isFinite(n)&&n>0;
export class PaperTrading{
  constructor({saved=null,now=()=>Date.now()}={}){
    if(saved&&(saved.version!==1||!saved.accounts||typeof saved.accounts!=='object'||Array.isArray(saved.accounts)))throw Error('模擬委託紀錄格式不正確');
    this.accounts=saved?.accounts||{};this.now=now;this.quotes=new Map();this.lastPollAt=null;this.error=null;
  }
  account(userId){return this.accounts[userId]??={watchlist:[],orders:[],fills:[]};}
  pinEvent(userId,id,pinned){if(typeof id!=='string'||!id.length||id.length>256||typeof pinned!=='boolean')throw Error('置頂紀錄格式不正確。');const account=this.account(userId),pins=account.pinnedEventIds||[];if(pinned&&!pins.includes(id)&&pins.length>=200)throw Error('最多可置頂 200 筆紀錄，請先取消部分置頂。');account.pinnedEventIds=pinned?[...new Set([...pins,id])]:pins.filter(value=>value!==id);}
  add(userId,instrument){const account=this.account(userId);if(account.watchlist.some(s=>s.code===instrument.code))throw Error('此股票已在你的監控卡片中。');if(account.watchlist.length>=12)throw Error('每位使用者最多同時監看 12 檔股票。');account.watchlist.push(instrument);}
  remove(userId,code){const account=this.account(userId);account.watchlist=account.watchlist.filter(s=>s.code!==code);}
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
  cancel(userId,id){const order=this.account(userId).orders.find(o=>o.id===id);if(!order)throw Error('找不到你的模擬委託。');if(order.status!=='waiting')throw Error('此委託已結束，無法取消。');order.status='cancelled';order.cancelledAt=new Date(this.now()).toISOString();}
  expire(){let changed=false;for(const account of Object.values(this.accounts))for(const o of account.orders){if(o.status==='waiting'&&o.tradeMode==='dayTrade'&&this.now()>=Date.parse(`${o.validDate}T14:00:00+08:00`)){o.status='expired';changed=true;}}return changed;}
  instruments(){const map=new Map();for(const account of Object.values(this.accounts)){for(const instrument of account.watchlist)map.set(instrument.code,instrument);for(const order of account.orders)if(order.status==='waiting')map.set(order.code,order.instrument);}return [...map.values()];}
  ingest(snapshot){
    if(snapshot.stale||snapshot.batchError){this.error='部分模擬交易參考行情暫時無法更新。';return false;}
    this.lastPollAt=new Date(this.now()).toISOString();this.error=null;let changed=this.expire();
    for(const quote of snapshot.quotes)this.quotes.set(quote.code,quote);
    for(const account of Object.values(this.accounts)){
      for(const order of account.orders){
        if(order.status!=='waiting')continue;
        const quote=snapshot.quotes.find(q=>q.code===order.code),trade=quote?.trade,at=Date.parse(trade?.updatedAt),age=this.now()-at;
        if(!quote||!positive(trade?.price)||!Number.isFinite(at)||age< -5000||age>90000||at<Date.parse(order.createdAt)||quote.date!==taipeiDate(this.now())||trade.time<'09:00:00'||trade.time>'13:30:00')continue;
        if(order.tradeMode==='dayTrade'&&quote.date!==order.validDate)continue;
        const reason=order.trigger==='market'?'market':(['above','either'].includes(order.trigger)&&trade.price>=order.upperPrice)?'upper':(['below','either'].includes(order.trigger)&&trade.price<=order.lowerPrice)?'lower':null;
        if(!reason)continue;
        order.status='filled';order.fillPrice=trade.price;order.filledAt=this.lastPollAt;order.tradeAt=trade.updatedAt;order.triggeredBy=reason;
        account.fills.unshift({id:randomUUID(),orderId:order.id,code:order.code,name:order.name,side:order.side,tradeMode:order.tradeMode,quantityLots:order.quantityLots,price:trade.price,amount:trade.price*order.quantityLots*1000,tradeAt:trade.updatedAt,filledAt:this.lastPollAt,triggeredBy:reason});changed=true;
      }
      account.fills=account.fills.slice(0,1000);
      const pending=account.orders.filter(o=>o.status==='waiting'),finished=account.orders.filter(o=>o.status!=='waiting').slice(0,2000);account.orders=[...pending,...finished].sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    }
    return changed;
  }
  snapshot(userId,counts=[]){const account=this.account(userId);return {watchlist:account.watchlist,orders:account.orders.slice(0,300).map(({instrument,...order})=>order),fills:account.fills.slice(0,300),quotes:account.watchlist.map(s=>this.quotes.get(s.code)).filter(Boolean),counts:counts.filter(c=>account.watchlist.some(s=>s.code===c.code)),lastPollAt:this.lastPollAt,error:this.error,refreshSeconds:15};}
  serialize(){return {version:1,accounts:this.accounts};}
}
