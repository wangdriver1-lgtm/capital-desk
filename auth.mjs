import {randomBytes,randomUUID,scrypt as scryptCallback,timingSafeEqual,createHash} from 'node:crypto';
import {promisify} from 'node:util';
const scrypt=promisify(scryptCallback);
const PARAMETERS={N:65536,r:8,p:2,maxmem:128*1024*1024};
const safe=user=>({id:user.id,username:user.username,role:user.role,createdAt:user.createdAt});
export class AuthError extends Error{constructor(message,status=400){super(message);this.status=status;}}
function credentials(input){
  const username=String(input.username??'').trim().toLowerCase(),password=input.password;
  if(!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username))throw new AuthError('帳號須為 3–32 字元，可用英文字母、數字、點、底線與連字號。');
  if(typeof password!=='string'||password.length<12||password.length>128)throw new AuthError('密碼長度須為 12–128 個字元。');
  return {username,password};
}
export async function hashPassword(password){const salt=randomBytes(16).toString('hex'),hash=await scrypt(password,salt,64,PARAMETERS);return {algorithm:'scrypt',salt,hash:hash.toString('hex')};}
async function verify(password,record){const salt=record?.salt||'missing-user-fixed-salt';const value=await scrypt(password,salt,64,PARAMETERS);const target=record?.hash?Buffer.from(record.hash,'hex'):Buffer.alloc(64);return target.length===value.length&&timingSafeEqual(value,target)&&!!record;}
export class AuthService{
  constructor({saved=null,save=async()=>{},now=()=>Date.now(),ttl=8*60*60*1000}={}){
    if(saved&&(saved.version!==1||!Array.isArray(saved.users)||!saved.users.every(u=>u.id&&u.username&&['admin','member'].includes(u.role)&&u.passwordHash?.algorithm==='scrypt'&&/^[a-f0-9]{128}$/.test(u.passwordHash.hash)&&/^[a-f0-9]{32}$/.test(u.passwordHash.salt))))throw Error('網站帳號資料損毀，請先檢查 .data/users.json。');
    this.users=saved?.users||[];this.save=save;this.now=now;this.ttl=ttl;this.sessions=new Map();this.failures=new Map();this.queue=Promise.resolve();this.verifyQueue=Promise.resolve();
  }
  get needsSetup(){return this.users.length===0;}
  async createUser(input,{setup=false,actor=null}={}){
    const operation=async()=>{
      if(setup&&!this.needsSetup)throw new AuthError('管理員已建立，請登入。',409);
      if(!setup&&actor?.role!=='admin')throw new AuthError('只有管理員可以新增使用者。',403);
      const {username,password}=credentials(input);
      if(this.users.some(u=>u.username===username))throw new AuthError('此帳號已存在。',409);
      if(this.users.length>=100)throw new AuthError('本機帳號數量已達上限。');
      const user={id:randomUUID(),username,role:setup?'admin':'member',passwordHash:await hashPassword(password),createdAt:new Date(this.now()).toISOString()};
      const users=[...this.users,user];await this.save({version:1,users});this.users=users;return safe(user);
    };
    const task=this.queue.then(operation);this.queue=task.catch(()=>{});return task;
  }
  async login(input,address='local'){
    if(this.needsSetup)throw new AuthError('請先建立管理員帳號。',409);
    const username=String(input.username??'').trim().toLowerCase(),password=input.password;
    if(typeof password!=='string'||password.length>128)throw new AuthError('帳號或密碼不正確。',401);
    for(const [key,value]of this.failures)if(value.until<=this.now())this.failures.delete(key);
    const keys=[`user:${username}`,`ip:${address}`];
    if(keys.some((key,i)=>(this.failures.get(key)?.count||0)>=(i===0?5:30)))throw new AuthError('登入失敗次數過多，請於 15 分鐘後重試。',429);
    // Reserve an attempt before the asynchronous hash to bound concurrent failures.
    for(const key of keys){const entry=this.failures.get(key)||{count:0,until:this.now()+15*60*1000};entry.count++;this.failures.set(key,entry);}
    const user=this.users.find(u=>u.username===username),check=this.verifyQueue.then(()=>verify(password,user?.passwordHash));this.verifyQueue=check.catch(()=>false);const valid=await check;
    if(!valid)throw new AuthError('帳號或密碼不正確。',401);
    this.failures.delete(keys[0]);this.failures.delete(keys[1]);return safe(user);
  }
  issue(user){
    for(const [key,entry]of this.sessions)if(entry.expires<=this.now())this.sessions.delete(key);
    if(this.sessions.size>=1000)this.sessions.delete(this.sessions.keys().next().value);
    const token=randomBytes(32).toString('base64url');this.sessions.set(this.key(token),{userId:user.id,expires:this.now()+this.ttl});return token;
  }
  key(token){return createHash('sha256').update(token).digest('hex');}
  token(req){const raw=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('market_session='));return raw?.slice('market_session='.length)||null;}
  current(req){const token=this.token(req);if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;const key=this.key(token),session=this.sessions.get(key);if(!session)return null;if(session.expires<=this.now()){this.sessions.delete(key);return null;}const user=this.users.find(u=>u.id===session.userId);return user?safe(user):null;}
  logout(req){const token=this.token(req);if(token)this.sessions.delete(this.key(token));}
  cookie(token){return `market_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(this.ttl/1000)}`;}
  clearCookie(){return 'market_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';}
  list(actor){if(actor?.role!=='admin')throw new AuthError('只有管理員可以查看帳號清單。',403);return this.users.map(safe);}
}
