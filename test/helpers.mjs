import assert from 'node:assert/strict';
export async function authenticatedClient(base){
  const response=await fetch(base+'/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json','X-Capital-Client':'workspace'},body:JSON.stringify({username:'fixture_owner',password:'Fixture-Only-Password-42!'})});
  assert.equal(response.status,200);const cookie=response.headers.get('set-cookie').split(';')[0];
  return (url,options={})=>fetch(url,{...options,headers:{Cookie:cookie,...options.headers}});
}
