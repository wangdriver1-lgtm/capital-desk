const key='capital-desk:pages:paper:v1';
export function initPaper(){
  const byId=id=>document.getElementById(id);
  const ledger=byId('ledger'),status=byId('trade-status'),button=byId('trade');
  let selected=null;
  function read(){
    const records=JSON.parse(localStorage.getItem(key)||'[]');
    if(!Array.isArray(records)||records.some(r=>!r||typeof r.code!=='string'||!['buy','sell'].includes(r.side)||!Number.isInteger(r.lots)||r.lots<1||!Number.isFinite(r.price)))throw Error('紀錄格式異常');
    return records;
  }
  function render(){
    try{
      const records=read();
      if(!records.length){ledger.textContent='尚無模擬成交。';return;}
      const list=document.createElement('ol');
      for(const r of records.slice(-100).reverse()){
        const item=document.createElement('li');
        item.textContent=r.code+' '+r.name+' · '+(r.side==='buy'?'買進':'賣出')+' '+r.lots+' 張 × '+r.price+' 元 · 行情 '+r.date;
        list.append(item);
      }
      ledger.replaceChildren(document.createTextNode('共 '+records.length+' 筆，顯示最近 100 筆。'),list);
    }catch{ledger.textContent='目前無法讀取此瀏覽器的模擬紀錄。';}
  }
  window.addEventListener('storage',e=>{if(e.key===key||e.key===null)render();});
  byId('paper-form').onsubmit=async event=>{
    event.preventDefault();
    if(button.disabled||!selected||!(selected.close>0))return;
    const q=selected,side=byId('side').value,lots=Number(byId('lots').value);
    if(!Number.isInteger(lots)||lots<1||lots>1000||!['buy','sell'].includes(side))return;
    const save=()=>{
      const records=read();
      const held=records.filter(r=>r.code===q.code).reduce((n,r)=>n+(r.side==='buy'?r.lots:-r.lots),0);
      if(side==='sell'&&held<lots){status.textContent='可賣持倉為 '+held+' 張。';return;}
      records.push({code:q.code,name:q.name,side,lots,price:q.close,date:q.date,createdAt:new Date().toISOString()});
      localStorage.setItem(key,JSON.stringify(records));
      status.textContent='已記錄模擬成交。';render();
    };
    button.disabled=true;
    try{if(navigator.locks)await navigator.locks.request(key,save);else save();}
    catch{status.textContent='無法儲存，未新增模擬成交。請確認瀏覽器允許網站儲存資料。';}
    finally{button.disabled=!(selected?.close>0);}
  };
  render();
  return q=>{selected=q;status.textContent=q.close>0?'':'缺少有效收盤價。';button.disabled=!(q.close>0);byId('side').value='buy';byId('lots').value='1';};
}
