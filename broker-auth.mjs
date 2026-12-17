import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {AuthService,AuthError} from './auth.mjs';

// Each verified broker identity owns a separate STA process. Never pass secrets
// in process arguments, log output, environment, or persistent account records.
export class SKCOMClient{
  constructor({python=process.env.CAPITAL_PYTHON||'py',dll=process.env.SKCOM_DLL,timeout=30000}={}){
    if(dll!==undefined && (!dll||!existsSync(dll)))throw new AuthError('指定的 SKCOM_DLL 路徑無效。請修正設定或移除路徑以自動偵測。',503);
    this.pending=new Map();this.sequence=0;this.alive=true;this.timeout=timeout;
    this.child=spawn(python,[...(python==='py'?['-3']:[]),'-B',fileURLToPath(new URL('./bridge.py',import.meta.url))],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,SKCOM_DLL:dll||''}});
    // SKCOM/runtime stderr may contain private information: discard, never relay.
    this.child.stderr.resume();
    this.lines=createInterface({input:this.child.stdout});
    this.lines.on('line',line=>{let message;try{message=JSON.parse(line);}catch{return;}const pending=this.pending.get(message.id);if(!pending)return;this.pending.delete(message.id);clearTimeout(pending.timer);if(message.error)pending.reject(new AuthError(message.error,401));else pending.resolve(message.result);});
    const stopped=()=>{this.alive=false;for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(new AuthError('群益橋接程式未啟動或已結束。請確認已安裝 Python、comtypes，且 Python 與 SKCOM 位元相符。',503));}this.pending.clear();};
    this.child.on('error',stopped);this.child.on('exit',stopped);this.child.stdin.on('error',stopped);
  }
  request(action,body={}){if(!this.alive)return Promise.reject(new AuthError('群益連線已結束，請重新登入。',401));return new Promise((resolve,reject)=>{const id=++this.sequence,timer=setTimeout(()=>{this.pending.delete(id);reject(new AuthError('群益 API 回應逾時，未確認登入成功。請稍後再試。',504));this.close();},this.timeout);this.pending.set(id,{resolve,reject,timer});this.child.stdin.write(JSON.stringify({id,action,...body})+'\n');});}
  close(){this.alive=false;this.child.kill();}
}

export class BrokerAuthService extends AuthService{
  constructor({clientFactory=()=>new SKCOMClient(),...options}={}){super(options);this.provider='capital';this.clientFactory=clientFactory;this.clients=new Map();this.loggingIn=false;this.brokerFailures=0;this.retryAt=0;this.cleanup=setInterval(()=>this.prune(),60000);this.cleanup.unref();}
  get needsSetup(){return false;}
  async componentStatus(){
    if(process.platform!=='win32')return {ready:false,message:'群益 COM 需要在 Windows 電腦執行本機工作台。'};
    if(!this.componentCheck){
      this.componentCheck=this.probeComponent().finally(()=>{this.componentCheck=null;});
    }
    return this.componentCheck;
  }
  async probeComponent(){
    let client;
    try{
      client=this.clientFactory();
      const result=await client.request('check_component');
      if(result?.ready===true)return {ready:true,message:'這台電腦的群益元件已就緒，可登入帳戶。'};
      return {ready:false,message:'未能確認群益元件狀態，請重新檢查。'};
    }catch(error){
      return {ready:false,message:error instanceof AuthError && error.status!==504 ? error.message : '無法完成元件檢查，請確認本機設定後再試。'};
    }finally{client?.close();}
  }
  createUser(){throw new AuthError('請使用既有群益證券帳密登入，此網站不建立券商帳號。',403);}
  list(){throw new AuthError('券商帳戶不提供網站會員管理。',403);}
  async login(input){
    if(this.loggingIn)throw new AuthError('正在驗證群益登入，請勿重複送出。',429);
    if(this.brokerFailures>=5)throw new AuthError('群益登入已失敗 5 次，請確認帳密並重新啟動本機服務。',429);
    if(this.now()<this.retryAt)throw new AuthError('登入失敗後請等待至少 5 秒再試。',429);
    const userId=String(input.username??'').trim().toUpperCase();
    if(!/^[A-Z0-9]{4,32}$/.test(userId)||typeof input.password!=='string'||!input.password.length||input.password.length>128)throw new AuthError('請輸入群益登入帳號與密碼（不是股票交易帳號或網站會員帳號）。');
    this.loggingIn=true;let client;
    try{
      client=this.clientFactory();const result=await client.request('login',{userId,password:input.password});
      if(result?.loggedIn!==true||result?.loginCode!==0)throw new AuthError('群益 API 未回傳登入成功，無法建立登入狀態。',401);
      const id='capital:'+createHash('sha256').update(userId).digest('hex');
      this.invalidate(id);const user={id,username:userId.slice(0,2)+'•'.repeat(Math.max(2,userId.length-4))+userId.slice(-2),role:'broker',createdAt:new Date(this.now()).toISOString()};
      this.users=this.users.filter(u=>u.id!==id);this.users.push(user);this.clients.set(id,client);return user;
    }catch(error){client?.close();if(error.status===401)this.brokerFailures++;this.retryAt=this.now()+5000;throw error;}
    finally{this.loggingIn=false;delete input.password;}
  }
  guest(){const id='public-guest';let user=this.users.find(u=>u.id===id);if(!user){user={id,username:'公開行情訪客',role:'guest',createdAt:new Date(this.now()).toISOString()};this.users.push(user);}return user;}
  invalidate(id){this.clients.get(id)?.close();this.clients.delete(id);for(const [key,s]of this.sessions)if(s.userId===id)this.sessions.delete(key);}
  current(req){const user=super.current(req);if(user?.role==='broker'&&!this.clients.get(user.id)?.alive){this.invalidate(user.id);return null;}return user;}
  async status(user){if(user?.role!=='broker')return {loggedIn:false,connected:false,message:'尚未登入群益；目前只使用公開行情。'};const client=this.clients.get(user.id);if(!client?.alive)return {loggedIn:false,connected:false,message:'群益連線已結束，請重新登入。'};try{return await client.request('status');}catch{this.invalidate(user.id);return {loggedIn:false,connected:false,message:'無法確認群益連線，請重新登入。'};}}
  logout(req){const user=super.current(req);super.logout(req);if(user?.role==='broker')this.invalidate(user.id);}
  prune(){for(const [key,s]of this.sessions)if(s.expires<=this.now())this.sessions.delete(key);for(const id of this.clients.keys())if(![...this.sessions.values()].some(s=>s.userId===id))this.invalidate(id);}
  close(){clearInterval(this.cleanup);for(const id of this.clients.keys())this.invalidate(id);}
}
