const $=s=>document.querySelector(s);
const next=new URLSearchParams(location.search).get('next');const destination=['/','/monitor','/screen'].includes(next)?next:'/monitor';
async function checkComponent(){
  const panel=$('#component-panel'),status=$('#component-status'),retry=$('#component-retry'),help=$('#component-help');
  panel.hidden=false;
  retry.disabled=true;
  status.textContent='正在檢查本機群益元件…';
  try{
    const response=await fetch('/api/auth/component-check',{method:'POST',headers:{'Content-Type':'application/json','X-Capital-Client':'workspace'},body:'{}',signal:AbortSignal.timeout(35000)});
    if(!response.ok)throw Error();
    const result=await response.json();
    status.textContent=result.message;
    help.hidden=retry.hidden=result.ready===true;
  }catch{
    status.textContent='未取得元件檢查結果，請確認本機服務已啟動後重試。';
    help.hidden=true;
    retry.hidden=false;
  }finally{retry.disabled=false;}
}
$('#component-retry').onclick=checkComponent;
fetch('/api/auth/session').then(r=>r.json()).then(state=>{
  if(state.user){location.replace(destination);return;}
  if(state.provider!=='capital')throw Error('本機服務尚未切換為群益登入，請重新啟動 server.mjs。');
  $('#login-submit').disabled=false;$('#guest-login').disabled=false;
  void checkComponent();
}).catch(error=>{$('#login-error').textContent=error.message||'無法確認本機服務，請重新整理。';});
async function submit(guest=false){$('#login-error').textContent='';$('#login-submit').disabled=true;$('#guest-login').disabled=true;$('#login-submit').textContent=guest?'登入群益並驗證':'正在等待群益 API 驗證…';
  try{const response=await fetch(guest?'/api/auth/guest':'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-Capital-Client':'workspace'},body:JSON.stringify(guest?{}:{username:$('#login-username').value.trim(),password:$('#login-password').value}),signal:AbortSignal.timeout(35000)});const result=await response.json();if(!response.ok)throw Error(result.error||'群益登入未成功');location.replace(destination);}
  catch(error){$('#login-error').textContent=error.name==='TimeoutError'?'驗證逾時，尚未確認登入成功，請稍後重試。':error.message;$('#login-submit').disabled=false;$('#guest-login').disabled=false;$('#login-submit').textContent='登入群益並驗證';}
  finally{$('#login-password').value='';}
}
$('#login-form').onsubmit=event=>{event.preventDefault();void submit();};$('#guest-login').onclick=()=>submit(true);
