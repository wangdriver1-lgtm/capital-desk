import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {BrokerAuthService,SKCOMClient} from '../broker-auth.mjs';
import {createServer} from '../server.mjs';
function fixture(options={}){
 const clients=[];const auth=new BrokerAuthService({...options,clientFactory:()=>{const client={alive:true,connected:false,closed:false,request:async(action,body)=>{if(action==='login'){assert.equal(body.password,'Synthetic-only!');return {loggedIn:true,loginCode:0,connected:false};}return {loggedIn:true,loginCode:0,connected:client.connected,monitorCode:0};},close(){this.alive=false;this.closed=true;}};clients.push(client);return client;}});return {auth,clients};
}
const credentials=()=>({username:'A123456789',password:'Synthetic-only!'});
const req=token=>({headers:{cookie:`market_session=${token}`}});
test('broker session requires positive official login result, masks identity and keeps no password',async t=>{
 const {auth,clients}=fixture();t.after(()=>auth.close());const input=credentials(),user=await auth.login(input);assert.equal(input.password,undefined);assert.equal(user.role,'broker');assert.doesNotMatch(JSON.stringify(user),/A123456789|Synthetic/);assert.equal(auth.needsSetup,false);
 const request=req(auth.issue(user));assert.equal(auth.current(request).id,user.id);assert.equal((await auth.status(user)).loggedIn,true);assert.equal((await auth.status(user)).connected,false);clients[0].connected=true;assert.equal((await auth.status(user)).connected,true);
 auth.logout(request);assert.equal(auth.current(request),null);assert.equal(clients[0].closed,true);
});
test('incorrect, missing or nonzero login results never create a verified identity',async t=>{
 for(const result of [{loggedIn:false,loginCode:0},{loggedIn:true,loginCode:1},{loggedIn:true},null]){
  const auth=new BrokerAuthService({clientFactory:()=>({alive:true,request:async()=>result,close(){}})});t.after(()=>auth.close());await assert.rejects(auth.login(credentials()),/未回傳登入成功/);assert.equal(auth.users.length,0);assert.equal(auth.sessions.size,0);
 }
});
test('failure cooldown and five failures persist across bridge process replacements',async t=>{
 let now=10000,calls=0;const auth=new BrokerAuthService({now:()=>now,clientFactory:()=>{calls++;return {alive:true,request:async()=>{const error=Error('登入失敗 [100]');error.status=401;throw error;},close(){}};}});t.after(()=>auth.close());
 for(let i=0;i<5;i++){await assert.rejects(auth.login(credentials()),/登入失敗/);await assert.rejects(auth.login(credentials()),e=>e.status===429);now+=5001;}
 await assert.rejects(auth.login(credentials()),/5 次/);assert.equal(calls,5);
});
test('guest is never broker-authenticated; broker process death and expiry revoke sessions',async t=>{
 let now=0;const {auth,clients}=fixture({now:()=>now,ttl:1000});t.after(()=>auth.close());const guest=auth.guest();assert.equal((await auth.status(guest)).loggedIn,false);assert.equal(auth.current(req(auth.issue(guest))).role,'guest');
 const user=await auth.login(credentials()),request=req(auth.issue(user));clients[0].alive=false;assert.equal(auth.current(request),null);
 const second=await auth.login(credentials()),secondRequest=req(auth.issue(second));now=1001;auth.prune();assert.equal(auth.current(secondRequest),null);assert.equal(clients[1].closed,true);
});
test('relogin closes prior bridge and preserves stable personal data identity',async t=>{
 const {auth,clients}=fixture();t.after(()=>auth.close());const first=await auth.login(credentials()),firstRequest=req(auth.issue(first));const second=await auth.login(credentials());assert.equal(first.id,second.id);assert.equal(auth.current(firstRequest),null);assert.equal(clients[0].closed,true);assert.equal(clients[1].alive,true);
});
test('missing SDK fails explicitly before spawning any process',()=>{
 assert.throws(()=>new SKCOMClient({dll:''}),e=>e.status===503&&/SKCOM_DLL/.test(e.message));
});
test('HTTP authenticates broker, status tracks quotes separately, guest cannot claim broker identity',async t=>{
 const {auth,clients}=fixture(),port=18991,server=createServer({port,auth});server.listen(port,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));const base=`http://127.0.0.1:${port}`;
 const post=(path,body,cookie='',extra={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Capital-Client':'workspace',Cookie:cookie,...extra},body:JSON.stringify(body)});
 assert.equal((await(await fetch(base+'/api/auth/session')).json()).provider,'capital');
 assert.equal((await post('/api/auth/setup',credentials())).status,403);
 assert.equal((await post('/api/auth/login',credentials(),'',{Origin:'https://evil.test'})).status,403);assert.equal(clients.length,0);
 const login=await post('/api/auth/login',credentials());assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
 const status=await(await fetch(base+'/api/auth/broker-status',{headers:{Cookie:cookie}})).json();assert.equal(status.loggedIn,true);assert.equal(status.connected,false);
 assert.equal((await fetch(base+'/monitor',{headers:{Cookie:cookie}})).status,200);
 await post('/api/auth/logout',{},cookie);assert.equal(clients[0].closed,true);assert.equal((await fetch(base+'/api/paper',{headers:{Cookie:cookie}})).status,401);
 const guest=await post('/api/auth/guest',{loggedIn:true,role:'broker'}),guestCookie=guest.headers.get('set-cookie').split(';')[0];assert.equal((await guest.json()).user.role,'guest');assert.equal((await(await fetch(base+'/api/auth/broker-status',{headers:{Cookie:guestCookie}})).json()).loggedIn,false);
});
