import {initPaper} from './paper.js';
const $=id=>document.getElementById(id);
const selectPaperQuote=initPaper();
const format=n=>typeof n==='number'?n.toLocaleString('zh-TW',{maximumFractionDigits:4}):'—';
const element=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
let quotes=[],limit=40,message='';
function show(q){
  $('name').textContent=q.name+' '+q.code;
  $('meta').textContent=q.market+' · '+q.date+' · 日成交資料';
  const data=[['收盤價',q.close],['漲跌',q.change],['開盤',q.open],['最高',q.high],['最低',q.low],['成交股數',q.volume]];
  $('values').replaceChildren(...data.flatMap(([k,v])=>[element('dt',k),element('dd',format(v))]));
  selectPaperQuote(q);$('detail').showModal();
}
function render(){
  const query=$('query').value.trim().toUpperCase();
  const found=quotes.filter(q=>q.code.includes(query)||q.name.toUpperCase().includes(query));
  $('status').textContent=message+'　符合 '+found.length+' 檔';
  $('rows').replaceChildren(...found.slice(0,limit).map(q=>{
    const button=element('button',''),label=element('span',q.name);
    label.append(element('small',q.code+' · '+q.market+' · '+q.date));
    button.append(label,element('strong',format(q.close)));button.onclick=()=>show(q);return button;
  }));
  $('more').hidden=found.length<=limit;
}
$('more').onclick=()=>{limit+=40;render();};
$('query').oninput=()=>{limit=40;render();};
async function get(name){
  const r=await fetch('./'+name+'.json',{cache:'no-cache'});
  if(!r.ok)throw Error();return r.json();
}
get('quotes').then(data=>{
  quotes=data.rows;message='公開日行情快照 · 各檔日期見清單';render();
}).catch(()=>{$('status').textContent='行情暫不可用，請稍後重新整理。';});
get('screen').then(s=>{
  $('screen').textContent=[s.basis&&'資料日 '+s.basis,s.nextTradingDate&&'適用 '+s.nextTradingDate,'有效日線 '+(s.coverage??'—')+'／'+(s.total??'—')+' 檔',s.reason||('入選 '+s.picks.length+' 檔')].filter(Boolean).join(' · ');
  for(const pick of s.picks){const b=element('button',pick.code+' '+pick.name);b.onclick=()=>{$('query').value=pick.code;render();$('query').focus();};$('picks').append(b);}
}).catch(()=>{$('screen').textContent='每日名單暫未取得。';});
