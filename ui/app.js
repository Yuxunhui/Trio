'use strict';
const $ = id => document.getElementById(id);
const all = (s,root=document) => [...root.querySelectorAll(s)];
const click = (id,fn) => $(id).addEventListener('click',fn);
const paths = {
  unfold:'M5 8l7-6 7 6M5 16l7 6 7-6',
  commentOff:'M3 3l18 18M4 8v10h12l4 3M8 4h13v13M10 8h8M14 12h4',
  angle:'M8 6l-6 6 6 6m8-12 6 6-6 6',
  braces:'M9 3H7q-2 0-2 3v3q0 3-3 3 3 0 3 3v3q0 3 2 3h2M15 3h2q2 0 2 3v3q0 3 3 3-3 0-3 3v3q0 3-2 3h-2',
  diff:'M3 4h18v16H3zM12 4v16M5.5 12h4m5 0h4m-2-2v4',
  clip:'M9 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8m-8 4h6',
  keyboard:'M3 5h18q1 0 1 1v12q0 1-1 1H3q-1 0-1-1V6q0-1 1-1zM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15.5h8',
  settings:'M10 2h4l.8 2.5 2.1 1.3 2.5-.6 2 3.5-1.8 2v2.6l1.8 2-2 3.5-2.5-.6-2.1 1.3L14 22h-4l-.8-2.5-2.1-1.3-2.5.6-2-3.5 1.8-2v-2.6l-1.8-2 2-3.5 2.5.6 2.1-1.3zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  format:'M4 5h16M9 10h10M9 15h8M4 20h13M3 10l2.5 2.5L3 15',
  compress:'M3 12h18M12 2v6m-3-3 3 3 3-3m-3 17v-6m-3 3 3-3 3 3',
  quote:'M5 6h5v7q0 6-6 6l2-6H4V6zM15 6h5v7q0 6-6 6l2-6h-2V6z',
  undo:'M4 10h10a6 6 0 0 1 0 12h-3M4 10l5-5M4 10l5 5',
  sample:'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4',
  trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  copy:'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2zM16 5q0-2-2-2H5q-2 0-2 2v9q0 2 2 2',
  code:'M7 6l-6 6 6 6M17 6l6 6-6 6M14 3l-4 18',
  tree:'M3 3h6v6H3zM15 8h6v5h-6zM15 17h6v5h-6zM6 9v10h9M6 11h9',
  fold:'M6 3l6 6 6-6M6 21l6-6 6 6',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0zM16 16l5 5',
  up:'M6 15l6-6 6 6',down:'M6 9l6 6 6-6',right:'M9 6l6 6-6 6',close:'M6 6l12 12M6 18L18 6',
  swap:'M3 8h17l-4-4m5 12H4l4 4',
  pin:'M15 3l6 6-4 1-5 6v3l-7-7h3l6-5zM8 16l-6 6',
  play:'M6 4l13 8-13 8z',pause:'M8 5v14m8-14v14',
  enter:'M20 5v10H4m5-5-5 5 5 5',
  shield:'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8.5 12l2.5 2.5 5-5',
  check:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 7-7',
  error:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 7v6m0 4h.01',
  edit:'M4 16L17 3l4 4L8 20l-5 1zM14 6l4 4',
  link:'M9 15l6-6M11 6l2-2a5 5 0 0 1 7 7l-2 2M6 11l-2 2a5 5 0 0 0 7 7l2-2'
};
const icon = name => '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="'+paths[name]+'"/></svg>';
const escapeHTML = text => String(text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const empty = (i,title,desc) => '<div class="empty"><div class="symbol '+(i==='error'?'err':'')+'">'+icon(i)+'</div><strong>'+escapeHTML(title)+'</strong>'+escapeHTML(desc)+'</div>';
const setBtn = (id,i,title) => { $(id).innerHTML=icon(i)+escapeHTML(title); };
all('[data-i]').forEach(el=>{
  if(el.tagName==='BUTTON'&&!el.textContent) {
    el.classList.add('icon');
    el.setAttribute('aria-label',el.title);
  }
  el.insertAdjacentHTML('afterbegin',icon(el.dataset.i));
});
let timer, state={}, tab='home';
function notify(text,delay=2250) {
  clearTimeout(timer);
  $('toast').textContent=text;
  $('toast').hidden=false;
  timer=setTimeout(()=>$('toast').hidden=true,delay);
}
async function call(cmd,params={}) {
  try { return await window.webkit.messageHandlers.trio.postMessage({...params,cmd}); }
  catch(e) { return {ok:false,error:String(e)}; }
}
function success(res) {
  if(!res.ok) notify(res.error || '操作失败');
  return res.ok;
}
async function copy(content,action='已复制') {
  if(content && success(await call('copy',{content}))) notify(action);
}
function bindChoices(selector,key,fn) {
  const items=all(selector);
  items.forEach(btn=>btn.onclick=()=>{
    items.forEach(el=>el.classList.toggle('active',el===btn));
    fn(btn.dataset[key]);
  });
}
function bytes(n) {
  if(n<1024) return n+' B';
  return n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(1)+' MiB';
}
function dialog(title,body) {
  $('dialogTitle').textContent=title;
  $('panel').innerHTML=body;
  $('modal').showModal();
}
function confirmAction(title,desc,label,fn,danger=false,extra='') {
  dialog(title,'<p>'+escapeHTML(desc)+'</p>'+extra+'<div class="actions"><button id="cancel">取消</button><button id="accept" class="'+(danger?'danger':'primary')+'">'+label+'</button></div>');
  click('cancel',()=>$('modal').close());
  click('accept',()=>{ $('modal').close(); fn(); });
}
click('closeModal',()=>$('modal').close());
$('modal').addEventListener('close',()=>{
  if(tab==='home'&&!$('modal').open) back();
  if(tab==='clip'&&!$('modal').open&&clipExpanded) {
    clipExpanded=false;
    call('size',{tab:'clip'});
    query.focus();
  }
});
$('modal').addEventListener('click',e=>{
  if(e.target!==$('modal')) return;
  const r=$('modal').getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom) $('modal').close();
});

let clipExpanded=false;
async function openPreferences(page) {
  $('menu').hidden=true;
  if($('dDrawer').open) $('dDrawer').close();
  clipExpanded=tab==='clip';
  if(tab==='home'||clipExpanded) await call('size',{tab:'preferences'});
  await Prefs.open(page);
}
click('settings',()=>openPreferences('settings'));
function renderPin() {
  const pin=$('pinWindow');
  pin.setAttribute('aria-pressed',String(!!state.pinned));
  pin.title=state.pinned?'取消窗口置顶':'窗口置顶';
  pin.setAttribute('aria-label',pin.title);
}
click('pinWindow',async()=>{
  const res=await call('pinWindow',{enabled:!state.pinned});
  if(!success(res)) return;
  state=res;
  renderPin();
  notify(state.pinned?'窗口已置顶':'已取消窗口置顶',1100);
});
const toolsList={
  navigation:{label:'快速导航',alias:'nav 导航',glyph:'<i class="webLogo">'+icon('link')+'</i>'},
  clear:{label:'清除剪贴板历史',alias:'clear 清除',glyph:'<i class="slogo">'+icon('trash')+'</i>'},
  diff:{label:'文本代码对比',alias:'文本对比 差异 dui bi wenben daima compare code diff',glyph:'<i class="dlogo"></i>'},
  json:{label:'Json',alias:'json 编辑器 格式化 解析 压缩 jx',glyph:'<i class="jlogo">JSON</i>'},
  clip:{label:'剪贴板',alias:'粘贴板 剪切板 clipboard jtb ztb 历史',glyph:'<i class="clogo">'+icon('clip')+'</i>'},
  settings:{label:'设置',alias:'setting 设置 shezhi',glyph:'<i class="slogo">'+icon('settings')+'</i>'}
};
const cmdInput=$('command');
let matching=[],choice=0,payload=null;
let navigationLinks=[], openingLink=false;
const webMatches=new Map();
function setNavigationLinks(links) {
  navigationLinks=links;
  if(tab==='home') { choice=0; renderHome(); }
}
function navigationInput(value) {
  const text=value.trim();
  const word=text.split(/\s/,1)[0];
  return {keyword:word.toLowerCase(),query:text.slice(word.length).trim()};
}
function matchLinks(value) {
  webMatches.clear();
  if(!value || payload!==null) return;
  const {keyword,query}=navigationInput(value);
  if(matching[0]==='clear'||matching[0]==='navigation') return;
  const exact=navigationLinks.find(item=>item.keyword===keyword);
  const term=value.toLowerCase();
  if(!exact&&matching.some(k=>toolsList[k].label.toLowerCase()===term||toolsList[k].alias.split(' ').includes(term))) return;
  const matches=exact?[exact]:navigationLinks.filter(item=>
    item.keyword.startsWith(term)||item.title.toLowerCase().includes(term));
  for(const item of matches) {
    webMatches.set('web:'+item.keyword,{...item,query:exact?query:''});
  }
  if(exact) matching=[];
  matching=[...webMatches.keys(),...matching];
}
function resultRow(key,i) {
  const item=webMatches.get(key);
  const tool=item?toolsList.navigation:toolsList[key];
  let detail=tool.label;
  if(item) {
    let host='';
    try { host=new URL(item.url).host; } catch {}
    detail=host+(item.url.includes('{query}')&&!item.query?'  ·  空格后可输入查询内容':'');
  }
  return '<button class="tile webResult '+(i===choice?'chosen':'')+'" data-launch="'+escapeHTML(key)+'">'+
    tool.glyph+'<span class="webLabel"><strong>'+escapeHTML(item?item.title:tool.label)+'</strong>'+
    (item?'<small>'+escapeHTML(detail)+'</small>':'')+'</span>'+
    (item?'<kbd>'+escapeHTML(item.keyword)+'</kbd>':'')+'<span class="webOpen">打开 ↩</span></button>';
}
click('manageLinks',()=>openPreferences('navigation'));
function renderHome() {
  const query=cmdInput.value.trim().toLowerCase();
  const order=[...new Set([...(state.recent||[]),'diff','json','clip','settings'])];
  matching=order.filter(k=>toolsList[k]&&(!query||payload!==null||(toolsList[k].label+' '+toolsList[k].alias).toLowerCase().includes(query)));
  if(payload!==null) matching=/^\s*[\[{]/.test(payload)?['json','diff']:['diff','json'];
  else if(/^(?:clear|清除)(?:\s+(?:5|15))?$/.test(query)) matching=['clear'];
  else if(['nav','导航','快速导航'].includes(query)) matching=['navigation'];
  matchLinks(cmdInput.value.trim());
  if(!matching[choice]) choice=0;
  const hasLinks=webMatches.size>0;
  $('manageLinks').hidden=!hasLinks;
  $('launchList').classList.toggle('webResults',hasLinks);
  $('launchList').scrollTop=0;
  $('recents').textContent=hasLinks?(matching.length===webMatches.size?'快速导航':'匹配结果'):query?'匹配结果':'最近使用';
  if(hasLinks) {
    $('launchList').innerHTML=matching.map(resultRow).join('');
    return;
  }
  $('launchList').innerHTML=matching.map((key,i)=>{
    const tool=toolsList[key];
    return '<button class="tile '+(i===choice?'chosen':'')+'" data-launch="'+key+'">'+tool.glyph+'<span>'+tool.label+'</span></button>';
  }).join('')||'<small>没有匹配的工具</small>';
}
function selectChoice(i) {
  choice=i;
  const tiles=all('.tile',$('launchList'));
  tiles.forEach((b,n)=>b.classList.toggle('chosen',i===n));
  if(webMatches.size) tiles[i]?.scrollIntoView({block:'nearest'});
}
async function launch(key) {
  if(!key) return;
  if(key==='navigation') return openPreferences('navigation');
  if(webMatches.has(key)) {
    if(openingLink) return;
    const {keyword,query}=webMatches.get(key);
    openingLink=true;
    const frame=revision;
    const res=await call('navigation.open',{keyword,query});
    openingLink=false;
    if(!res.ok&&frame===revision) notify(res.error||'无法打开网页');
    return;
  }
  if(key==='settings') return $('settings').click();
  if(key==='clear') {
    const minutes=Number(cmdInput.value.trim().split(/\s+/)[1])||0;
    await call('size',{tab:'preferences'});
    askClear(minutes);
    return;
  }
  const insert=payload;
  await changeTab(key);
  if(insert!==null) {
    if(key==='json') await JsonUI.load(insert);
    if(key==='diff') DiffUI.set('left',insert);
  }
}
$('launchList').onclick=e=>launch(e.target.closest('button')?.dataset.launch);
$('launchList').onmousemove=e=>{
  const b=e.target.closest('button');
  if(b) selectChoice(matching.indexOf(b.dataset.launch));
};
cmdInput.oninput=()=>{choice=0;payload=null;renderHome();};
cmdInput.onpaste=e=>{
  const text=e.clipboardData.getData('text/plain');
  const proposed=cmdInput.value.slice(0,cmdInput.selectionStart)+text+cmdInput.value.slice(cmdInput.selectionEnd);
  const {keyword}=navigationInput(proposed);
  if(!/[\r\n]/.test(proposed)&&navigationLinks.some(item=>item.keyword===keyword)) return;
  if(!text||/^(json|diff|code|clip|文本对比|文本代码对比|剪贴板)$/i.test(text.trim()))return;
  e.preventDefault(); payload=text; choice=0; cmdInput.value=text.slice(0,160).replace(/\s+/g,' '); renderHome();
};
cmdInput.onkeydown=e=>{
  if(e.isComposing) return;
  if(e.key==='Enter') { e.preventDefault(); if(!e.repeat) launch(matching[choice]); }
  if(webMatches.size&&['ArrowLeft','ArrowRight'].includes(e.key)) return;
  const dx=['ArrowRight','ArrowDown','Tab'].includes(e.key)?1:['ArrowLeft','ArrowUp'].includes(e.key)?-1:0;
  if(dx&&matching.length) { e.preventDefault();selectChoice((choice+dx+matching.length)%matching.length); }
};
let revision=0;
async function changeTab(name) {
  const frame=++revision;
  if(!name) name='home';
  tab=name;
  clipExpanded=false;
  $('menu').hidden=true;
  $('modal').close();
  $('toast').hidden=true;
  document.body.dataset.page=tab;
  for(const page of ['home','json','diff','clip']) $(page).hidden=page!==tab;
  const plugin=name==='json'||name==='diff';
  $('pluginHeader').hidden=!plugin;
  if(plugin) {
    $('toolName').textContent=tab==='json'?'JSON 编辑器':'文本代码对比';
    $('alias').hidden=tab!=='json';
    $('pluginIcon').innerHTML=$('topIcon').innerHTML=toolsList[tab].glyph;
  }
  if(tab==='home') {
    cmdInput.value=''; choice=0;payload=null;
    renderHome();cmdInput.focus();
  }
  const res=await call('size',{tab:name});
  if(frame!==revision||!success(res)) return;
  state=res;
  if(plugin) renderPin();
  if(tab==='home') { renderHome();cmdInput.focus(); }
  if(tab==='json') JsonUI.focus();
  if(tab==='diff') DiffUI.focus();
  if(tab==='clip') { statusUpdate();query.focus();query.select();await updateClips(true); }
}
function back(){ changeTab('home'); }
click('back',back);click('topIcon',back);click('clipHome',back);
click('clipPrefs',()=>openPreferences('clipboard'));
click('more',()=>{
  const menu=$('menu');
  const choices=[['home','返回工具选框'],['json','JSON 编辑器'],['diff','文本代码对比'],['clip','剪贴板'],['settings','设置与快捷键'],['about','关于 Trio'],['hide','隐藏窗口'],['quit','退出 Trio']];
  if(tab==='json') choices.splice(1,0,['sort','JSON 按键排序'],['decode','去转义'],['clear','清空内容']);
  menu.innerHTML=choices.map(([k,label])=>'<button data-option="'+k+'">'+label+'</button>').join('');
  menu.hidden=!menu.hidden;
});
$('menu').onclick=e=>{
  const key=e.target.dataset.option;
  $('menu').hidden=true;
  if(key==='settings') $('settings').click();
  else if(key==='about') openPreferences('about');
  else if(key==='quit'||key==='hide') call(key);
  else if(['sort','decode','clear'].includes(key)) JsonUI.action(key);
  else if(key) changeTab(key);
};
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#menu,#more'))$('menu').hidden=true;});
