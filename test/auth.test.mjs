import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {AuthService} from '../auth.mjs';
import {createServer} from '../server.mjs';
import {PaperTrading} from '../paper-trading.mjs';
const credentials={username:'test_owner',password:'Test-Only-Long-Password-42!'};
test('first setup is atomic, passwords are hashed and stored users survive restart',async()=>{
 let saved;const auth=new AuthService({save:async data=>{saved=structuredClone(data);}});
 const results=await Promise.allSettled([auth.createUser(credentials,{setup:true}),auth.createUser({...credentials,username:'other_owner'},{setup:true})]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(auth.needsSetup,false);assert.doesNotMatch(JSON.stringify(saved),/Test-Only-Long-Password/);assert.equal(saved.users[0].passwordHash.algorithm,'scrypt');
 const restored=new AuthService({saved});assert.equal((await restored.login(credentials)).username,'test_owner');await assert.rejects(restored.createUser(credentials,{setup:true}),/已建立/);
});
test('failed storage does not create a half-persisted account',async()=>{const auth=new AuthService({save:async()=>{throw Error('disk unavailable');}});await assert.rejects(auth.createUser(credentials,{setup:true}));assert.equal(auth.needsSetup,true);});
test('only admin creates users; member account listing is forbidden',async()=>{
 const auth=new AuthService(),admin=await auth.createUser(credentials,{setup:true}),member=await auth.createUser({...credentials,username:'member_1'},{actor:admin});assert.equal(member.role,'member');
 await assert.rejects(auth.createUser({...credentials,username:'member_2'},{actor:member}),/只有管理員/);assert.throws(()=>auth.list(member));assert.doesNotMatch(JSON.stringify(auth.list(admin)),/passwordHash|salt|hash/);
});
test('sessions are random, expire and are invalid after logout',async()=>{
 let now=0;const auth=new AuthService({now:()=>now,ttl:1000}),user=await auth.createUser(credentials,{setup:true}),token=auth.issue(user),other=auth.issue(user),req={headers:{cookie:`market_session=${token}`}};
 assert.notEqual(token,other);assert.match(auth.cookie(token),/HttpOnly; SameSite=Strict/);assert.equal(auth.current(req).id,user.id);auth.logout(req);assert.equal(auth.current(req),null);
 const second={headers:{cookie:`market_session=${other}`}};now=1001;assert.equal(auth.current(second),null);
});
test('invalid passwords share generic error and failed-login throttling works',async()=>{
 let now=0;const auth=new AuthService({now:()=>now});await auth.createUser(credentials,{setup:true});
 for(let i=0;i<5;i++)await assert.rejects(auth.login({...credentials,password:'Incorrect-test-password'},'test-ip'),/帳號或密碼不正確/);
 await assert.rejects(auth.login(credentials,'test-ip'),error=>error.status===429);now=16*60*1000;assert.equal((await auth.login(credentials,'test-ip')).username,'test_owner');
});
test('HTTP protects pages and APIs, blocks CSRF, restricts setup and invalidates logout cookie',async t=>{
 const port=18989,server=createServer({port,auth:new AuthService()});server.listen(port,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));const base=`http://127.0.0.1:${port}`;
 assert.equal((await fetch(base+'/monitor',{redirect:'manual'})).status,302);assert.equal((await fetch(base+'/api/monitor')).status,401);assert.equal((await fetch(base+'/api/paper')).status,401);
 const headers={'Content-Type':'application/json','X-Capital-Client':'workspace'};
 assert.equal((await fetch(base+'/api/auth/setup',{method:'POST',headers:{...headers,Origin:'https://evil.test'},body:JSON.stringify(credentials)})).status,403);
 const setup=await fetch(base+'/api/auth/setup',{method:'POST',headers,body:JSON.stringify(credentials)});assert.equal(setup.status,200);const cookie=setup.headers.get('set-cookie').split(';')[0];assert.match(setup.headers.get('set-cookie'),/HttpOnly/);
 assert.equal((await fetch(base+'/api/auth/setup',{method:'POST',headers,body:JSON.stringify(credentials)})).status,409);
 assert.equal((await fetch(base+'/monitor',{headers:{Cookie:cookie}})).status,200);assert.equal((await fetch(base+'/.data/users.json',{headers:{Cookie:cookie}})).status,404);
 assert.equal((await fetch(base+'/api/auth/logout',{method:'POST',headers:{...headers,Cookie:cookie},body:'{}'})).status,200);assert.equal((await fetch(base+'/api/monitor',{headers:{Cookie:cookie}})).status,401);
});
test('HTTP paper actions cannot read or cancel another user order',async t=>{
 const port=18990,base=`http://127.0.0.1:${port}`,instrument={code:'2330',name:'台積電',market:'tse',exchange:'TWSE',channel:'tse_2330.tw'};
 const market={universe:async()=>({instruments:[instrument]}),allQuotes:async()=>({})};
 const server=createServer({port,market,auth:new AuthService(),paper:new PaperTrading({now:()=>Date.parse('2026-11-17T10:00:00+08:00')})});server.listen(port,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
 const post=(path,body,cookie='')=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Capital-Client':'workspace',Cookie:cookie},body:JSON.stringify(body)});
 const owner=await post('/api/auth/setup',credentials),ownerCookie=owner.headers.get('set-cookie').split(';')[0];
 assert.equal((await post('/api/auth/users',{...credentials,username:'second_user'},ownerCookie)).status,201);
 const member=await post('/api/auth/login',{...credentials,username:'second_user'}),memberCookie=member.headers.get('set-cookie').split(';')[0];
 assert.equal((await fetch(base+'/api/auth/users',{headers:{Cookie:memberCookie}})).status,403);
 assert.equal((await post('/api/paper/control',{action:'add',code:'2330'},ownerCookie)).status,200);
 const placed=await(await post('/api/paper/control',{action:'place',code:'2330',side:'buy',tradeMode:'cash',trigger:'above',upperPrice:1000,quantityLots:1},ownerCookie)).json();
 const other=await(await fetch(base+'/api/paper',{headers:{Cookie:memberCookie}})).json();assert.equal(other.orders.length,0);assert.equal(other.watchlist.length,0);
 assert.equal((await post('/api/paper/control',{action:'cancel',id:placed.orders[0].id},memberCookie)).status,400);
 assert.equal((await post('/api/paper/control',{action:'cancel',id:placed.orders[0].id},ownerCookie)).status,200);
});

