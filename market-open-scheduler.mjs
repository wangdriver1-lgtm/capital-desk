import {taipeiDate} from './volume-monitor.mjs';

export function taipeiSession(now=Date.now()){
  const date=taipeiDate(now),clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(now));
  const weekday=new Date(date+'T00:00:00Z').getUTCDay();
  return {date,clock,weekday,canStart:weekday>=1&&weekday<=5&&clock>='09:00:00'&&clock<='13:30:00'};
}

// A current regular-session trade confirms market activity without assuming
// that every weekday is a trading day. Source outages never count as an open.
export function hasOpeningTrade(snapshot,now=Date.now()){
  const session=taipeiSession(now);
  if(!session.canStart||snapshot?.stale||snapshot?.batchError)return false;
  return (snapshot?.quotes||[]).some(q=>{
    const trade=q.trade,at=Date.parse(trade?.updatedAt),age=now-at;
    return q.date===session.date&&taipeiDate(Number.isFinite(at)?at:0)===session.date&&
      trade?.time>='09:00:00'&&trade.time<='13:30:00'&&Number.isFinite(trade.price)&&trade.price>0&&age>=-5000&&age<=90000;
  });
}

export class MarketOpenScheduler{
  constructor({enabled=true,saved=null,now=()=>Date.now()}={}){
    if(saved&&(saved.version!==1||typeof saved.enabled!=='boolean'||(saved.pausedDate!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(saved.pausedDate))))throw Error('自動監控設定格式不正確。');
    this.enabled=saved?.enabled??enabled;this.pausedDate=saved?.pausedDate||null;this.now=now;
    this.managedDate=null;this.lastStartedAt=null;this.lastCheckedAt=null;this.error=null;
    this.busy=false;this.revision=0;this.lastProbeAt=-Infinity;this.status='waiting';this.closed=false;
  }
  setEnabled(enabled){if(typeof enabled!=='boolean')throw Error('自動開始設定須為布林值。');this.enabled=enabled;this.revision++;this.lastProbeAt=-Infinity;this.error=null;if(enabled)this.pausedDate=null;}
  pauseToday(){this.pausedDate=taipeiDate(this.now());this.managedDate=null;this.revision++;this.error=null;}
  manualStart(){this.pausedDate=null;this.managedDate=null;this.revision++;this.error=null;}
  close(){this.closed=true;this.revision++;}
  serialize(){return {version:1,enabled:this.enabled,pausedDate:this.pausedDate};}
  snapshot(){return {enabled:this.enabled,pausedToday:this.pausedDate===taipeiDate(this.now()),status:this.status,lastCheckedAt:this.lastCheckedAt,lastStartedAt:this.lastStartedAt,error:this.error,timeZone:'Asia/Taipei',checkSeconds:30,startWindow:'09:00–13:30',autoStopTime:'13:35'};}
  async tick({probe,isRunning,start,stop}){
    if(this.closed||this.busy)return false;
    const session=taipeiSession(this.now());
    if(this.managedDate&&(session.date!==this.managedDate||session.clock>='13:35:00')){
      this.busy=true;
      try{await stop();this.managedDate=null;this.status='waiting';return true;}
      finally{this.busy=false;}
    }
    if(!this.enabled){this.status='disabled';return false;}
    if(this.pausedDate===session.date){this.status='paused-today';return false;}
    if(isRunning()){this.status='monitoring';return false;}
    if(!session.canStart){this.status='waiting-session';return false;}
    if(this.now()-this.lastProbeAt<30000)return false;
    this.lastProbeAt=this.now();this.busy=true;this.status='checking';const revision=this.revision;let verified=null;
    const canStart=()=>!this.closed&&revision===this.revision&&this.enabled&&this.pausedDate!==taipeiDate(this.now())&&taipeiSession(this.now()).canStart&&!isRunning()&&(!verified||hasOpeningTrade(verified,this.now()));
    try{
      const quotes=await probe();if(!canStart())return false;
      this.lastCheckedAt=new Date(this.now()).toISOString();this.error=null;
      if(!hasOpeningTrade(quotes,this.now())){this.status='waiting-trade';return false;}
      verified=quotes;
      if(await start(canStart)!==true)return false;
      if(this.closed||revision!==this.revision)return false;
      this.managedDate=taipeiDate(this.now());this.lastStartedAt=new Date(this.now()).toISOString();this.status='monitoring';return true;
    }catch{if(revision===this.revision){this.status='retrying';this.error='開盤確認或全市場清單更新失敗，30 秒後重試；尚未自動開始。';}return false;}
    finally{this.busy=false;}
  }
}
