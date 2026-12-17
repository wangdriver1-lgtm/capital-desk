export async function initAccountUI(){
  const $=s=>document.querySelector(s);
  const redirect=()=>location.assign('/login?next='+encodeURIComponent(location.pathname==='/monitor'?'/monitor':'/'));
  async function request(path,body){const r=await fetch('/api/auth/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Capital-Client':'workspace'}:{},body:body?JSON.stringify(body):undefined});if(r.status===401){redirect();throw Error('登入已到期');}const data=await r.json();if(!r.ok)throw Error(data.error||'登入操作失敗');return data;}
  const session=await request('session');if(!session.user){redirect();throw Error('請先選擇登入模式');}
  $('#current-user').textContent=session.user.username;
  if(location.port==='8789'){
    const link=document.createElement('a');
    link.className='nav';
    link.href='https://wangdriver1-lgtm.github.io/capital-desk/?public=1#monitor';
    link.textContent='切回公開版';
    document.querySelector('nav').append(link);
  }
  const logout=async()=>{await request('logout',{});location.replace('/login');};
  $('#logout').onclick=()=>logout().catch(()=>alert('登出失敗，請稍後再試。'));
  const status=document.createElement('span');status.className='broker-status';status.setAttribute('role','status');$('#current-user').before(status);
  const check=document.createElement('button');check.className='outline';check.textContent=session.user.role==='broker'?'驗證登入狀態':'登入群益';$('#logout').before(check);
  async function refresh(){check.disabled=true;try{const result=await request('broker-status');status.textContent=result.loggedIn?'群益帳戶已登入'+(result.connected?' · 行情就緒':' · 行情未就緒'):'群益尚未登入';status.title=[result.message,result.monitorCode!=null?`行情啟動代碼 ${result.monitorCode}`:'',result.connectionCode!=null?`連線代碼 ${result.connectionCode}`:''].filter(Boolean).join('；');}catch(e){status.textContent='無法確認群益登入';status.title=e.message;}finally{check.disabled=false;}}
  check.onclick=session.user.role==='broker'?refresh:async()=>{
    check.disabled=true;
    try{
      const result=await request('component-check',{});
      if(result.ready)await logout();
      else alert(result.message||'群益登入暫不可用。可繼續使用目前工作台的行情、監控與模擬功能。');
    }catch{alert('暫時無法確認群益元件，請稍後再試。');}
    finally{check.disabled=false;}
  };
  await refresh();const timer=setInterval(()=>{if(!document.hidden)void refresh();},15000);window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});return session.user;
}
