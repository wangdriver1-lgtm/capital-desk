const bar=document.querySelector('.desk-tools');
const button=id=>document.getElementById(id);
const storageKey='capital-desk-text-size';
const font=document.createElement('div');
font.className='desk-font';
font.role='group';
font.setAttribute('aria-label','字體大小');
font.innerHTML='<span>字體</span><button id="font-minus" aria-label="縮小字體">A−</button>'+
  '<button id="font-reset" title="恢復預設大小" aria-label="恢復預設字體大小" aria-live="polite"></button>'+
  '<button id="font-plus" aria-label="放大字體">A＋</button>';
bar.append(font);
let size=100;
try{size=Number(localStorage.getItem(storageKey))||100;}catch{}
function renderSize(value){
  size=Number.isInteger(value/10)?Math.max(80,Math.min(150,value)):100;
  document.documentElement.style.fontSize=size+'%';
  button('font-reset').textContent=size+'%';
  button('font-minus').disabled=size<=80;
  button('font-plus').disabled=size>=150;
}
renderSize(size);
for(const [id,step] of [['minus',-10],['plus',10],['reset',0]]){
  button('font-'+id).onclick=()=>{
    renderSize(step?size+step:100);
    try{localStorage.setItem(storageKey,String(size));}catch{}
    window.dispatchEvent(new Event('resize'));
  };
}

if(document.documentElement.dataset.host==='pages'){
  bar.insertAdjacentHTML('afterbegin','<div class="desk-download">'+
    '<a class="desk-action" id="install-desktop" href="https://github.com/wangdriver1-lgtm/capital-desk/releases/latest/download/CapitalDesk-Setup.exe" rel="noreferrer">↓ 安裝 / 更新本機版</a>'+
    '<span>Windows 64 位元 · 已安裝可直接覆蓋升級</span></div>');
}else if(!document.body.classList.contains('auth-page')){
  bar.insertAdjacentHTML('afterbegin','<div class="desk-download"><button class="desk-action" id="web-check">檢查網頁更新</button><span id="web-version">本機版</span></div>');
  const dialog=document.createElement('dialog');
  dialog.id='web-dialog';
  dialog.setAttribute('aria-labelledby','update-title');
  dialog.innerHTML='<h2 id="update-title">本機網頁更新</h2>'+
    '<p id="web-status" role="status"></p><p id="web-tip" hidden>套用後會重新載入此頁，請先儲存未送出的設定。背景監控會繼續執行。</p>'+
    '<div class="desk-actions"><button id="web-close" class="outline">關閉</button><button id="web-apply" class="desk-action" hidden>立即更新網頁</button></div>'+
    '<footer>要升級 Windows 背景程式？<br><a href="https://wangdriver1-lgtm.github.io/capital-desk/?public=1#monitor" target="_blank" rel="noreferrer">前往 GitHub 網頁下載本機版 ↗</a></footer>';
  document.body.append(dialog);
  const check=button('web-check'),apply=button('web-apply'),status=button('web-status');
  let latest,busy=false;
  async function update(action){
    if(busy)return;
    busy=true;
    const applying=action==='apply';
    button('web-close').disabled=applying;
    apply.disabled=true;
    apply.hidden=button('web-tip').hidden=!applying;
    status.textContent=applying?'正在套用網頁更新…':'正在向 GitHub 檢查更新…';
    try{
      const response=await fetch('/api/web-update',{method:'POST',
        headers:{'Content-Type':'application/json','X-Capital-Client':'workspace'},
        body:JSON.stringify({action,version:latest})});
      const info=await response.json();
      if(info.current)button('web-version').textContent='本機網頁 v'+info.current;
      if(!response.ok)throw Error(info.error||'檢查失敗');
      if(applying){location.reload();return;}
      latest=info.latest;
      check.textContent=info.available?'更新至 v'+latest:'檢查網頁更新';
      status.textContent='目前 v'+info.current+' · GitHub v'+latest+'。'+(info.available?'已驗證新版簽章，可立即更新。':'已是最新版本。');
      apply.hidden=button('web-tip').hidden=!info.available;
    }catch(error){
      status.textContent=error.message+' 現有版本仍可使用。';
      check.textContent='檢查網頁更新';
      apply.hidden=button('web-tip').hidden=true;
    }finally{
      busy=false;
      apply.disabled=button('web-close').disabled=false;
    }
  }
  button('web-close').onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(button('web-close').disabled)e.preventDefault();};
  check.onclick=()=>{dialog.showModal();void update('check');};
  apply.onclick=()=>update('apply');
  void update('check');
}
