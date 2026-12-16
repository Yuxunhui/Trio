let items=[], selected=null, currentItem=null, filter='all', listVersion=0, previewVersion=0;
let pendingList=Promise.resolve();
const query=$('query'), clipList=$('list'), clipRows=$('clipRows');
const clipPageSize=100, clipRowHeight=25;
const clipPages=new Map();
let matchedClips=0, clipIndex=0, clipWindow='';
const hasSnippets=()=>filter==='all'&&!query.value.trim();
let pastePending=false, manualCopy=false, clipSession=0;
window.addEventListener('blur',()=>++clipSession);

function explainPaste(copied) {
  dialog(copied?'已复制，尚未自动粘贴':'开启自动粘贴',
    '<p>Trio 需要「辅助功能」权限，才能回到原应用替你按 ⌘V。</p>'+
    '<p>已开启仍无效？请核对授权的 Trio 位置，必要时重启 Trio。</p>'+
    '<div class="actions"><button id="manualCopy">'+(copied?'收起，手动按 ⌘V':'暂不开启')+'</button>'+
    '<button id="allowPaste" class="primary">检查授权…</button></div>');
  click('manualCopy',()=>{
    $('modal').close();
    if(copied) { manualCopy=true; statusUpdate(); call('hide'); }
  });
  click('allowPaste',async()=>{
    manualCopy=false;
    await openPreferences('pasteSetup');
  });
}
click('pasteAccess',()=>explainPaste(false));

function statusUpdate() {
  setBtn('record',state.recording?'pause':'play',state.recording?'暂停':'开启记录');
  $('record').classList.toggle('primary',!state.recording);
  $('record').title=state.recording?'暂停记录，保留现有历史':'开启剪贴板记录';
  const warning=state.error || (state.recording && !state.textDays && !state.imageDays && !state.fileDays ?
    '文字、图片和文件均已暂停，请在剪贴板设置中选择要记录的类型。':'');
  $('warning').hidden=!warning;
  $('warning').textContent=warning;
  const days=n=>n===0?'暂停':(n??30)+' 天';
  if(state.trusted) manualCopy=false;
  $('pasteAccess').hidden=!!state.trusted;
  $('pasteAccess').textContent=manualCopy?'回车仅复制 · 检查授权':'开启自动粘贴';
  $('retention').hidden=!state.trusted;
  $('retention').textContent='↩ 或双击粘贴';
  $('retention').title='文字 '+days(state.textDays)+'，图片 '+days(state.imageDays)+'，文件 '+days(state.fileDays);
  $('pasteClip').title=state.trusted?'粘贴到上一个应用 ↩':'复制，自动粘贴需要辅助功能权限';
  $('pasteClip').setAttribute('aria-label',$('pasteClip').title);
}
async function refreshState() {
  const res=await call('state');
  if(success(res)) { state=res; statusUpdate(); }
}
async function configure(cmd,enabled) {
  const res=await call(cmd,{enabled});
  if(!success(res)) return;
  state=res;
  statusUpdate();
  if(tab==='clip') await updateClips();
  notify(enabled?'已开启，从下一次复制开始记录':'已暂停记录');
}
function askRecord() {
  if(state.recording) return configure('record',false);
  confirmAction('开启剪贴板记录',
    'Trio 将从下一次复制开始记录已启用的类型。文字和图片会保存内容，文件只保存路径。历史保存在本机未加密的 SQLite 数据库中，退出后仍保留。会跳过带保密标记的内容，但无法识别所有敏感信息。',
    '开启记录',()=>configure('record',true));
}
click('record',askRecord);

function askClear(minutes=0) {
  const choices=[5,15,0].map(n=>'<option value="'+n+'"'+(n===minutes?' selected':'')+'>'+
    (n?'最近 '+n+' 分钟':'全部时间')+'</option>').join('');
  confirmAction('清除剪贴板历史','将清除所选时段内所有分类的历史记录，无法撤销。原文件和系统剪贴板中的当前内容不受影响。','清除',
    ()=>mutate('clear',{minutes:Number($('clearMinutes').value),all:$('pinsToo').checked}),true,
    '<label class="clipClearRange">清除范围<select id="clearMinutes">'+choices+'</select></label>'+
    '<label class="check"><input type="checkbox" id="pinsToo">同时删除该时段内的收藏片段</label>');
}
click('cClear',()=>askClear());

const clipClock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
function copyTime(time) {
  const now=new Date(), date=new Date(time);
  if(!Number.isFinite(date.getTime())) return '复制时间未知';
  const today=now.toDateString();
  now.setDate(now.getDate()-1);
  const day=date.toDateString()===today?'今天':date.toDateString()===now.toDateString()?'昨天':
    date.toLocaleDateString('zh-CN');
  return '复制于'+day+' '+clipClock.format(date);
}
const png=b64=>'data:image/png;base64,'+b64;
function clipTitle(item) {
  if(item.kind!=='image') return item.title;
  const size=bytes(item.size).replace('iB','B');
  return 'Image: '+item.width+'x'+item.height+' ('+size+')';
}
function entry(item,row) {
  const n=row+1;
  const glyph=item.id===0?
    '<svg class="snippetIcon" viewBox="0 0 20 23" aria-hidden="true"><g transform="rotate(-8 9 12)">'+
    '<rect x="1" y="2" width="16" height="20" rx="1" fill="#c99753"/><rect x="2" y="3" width="14" height="18" fill="#fafafa"/>'+
    '<path d="M4 7h9M4 10h8M4 13h8M4 16h7M4 19h5" stroke="#bcbcbc"/>'+
    '<path d="M5 4V2h2a2 2 0 1 1 4 0h2v2z" fill="#aaa"/></g>'+
    '<path d="m14 7 2 5h5l-4 3 1.6 5-4.6-3-4.6 3 1.6-5-4-3h5Z" fill="#883bd2"/></svg>':
    item.icon?'<img alt="" src="'+escapeHTML(png(item.icon))+'">':
      '<span class="type '+(item.isJson?'jsonType':'')+'">'+icon(item.kind==='files'?'sample':item.isJson?'braces':'clip')+'</span>';
  const title=item.id===0?'查看收藏的片段':(item.source||'')+' · '+copyTime(item.time);
  const shortcut=n<=9?' data-key="⌘'+n+'" style="opacity:'+Math.min(1,(10-n)/5)+'"':'';
  return '<div class="entry" id="'+(item.id===0?'snippets':'clipRow'+item.id)+'" data-id="'+item.id+
    '" role="option" aria-posinset="'+n+'" aria-setsize="'+(matchedClips+Number(hasSnippets()))+
    '" aria-description="'+escapeHTML(title)+'" style="top:'+row*clipRowHeight+'px">'+glyph+
    '<span class="name">'+escapeHTML(clipTitle(item))+'</span>'+(item.pinned?icon('pin'):'')+
    '<kbd'+shortcut+'></kbd></div>';
}
function highlightClip() {
  query.removeAttribute('aria-activedescendant');
  for(const el of all('.entry[data-id]',clipRows)) {
    const chosen=+el.dataset.id===selected;
    el.classList.toggle('chosen',chosen);
    el.setAttribute('aria-selected',String(chosen));
    const key=el.querySelector('kbd');
    key.textContent=chosen?'↩':key.dataset.key||'';
    if(chosen) query.setAttribute('aria-activedescendant',el.id);
  }
}

// Only the visible rows and their neighbours are mounted. Page zero stays
// available for Command-number shortcuts even while browsing far down the list.
function renderClips(force=false) {
  const prefix=Number(hasSnippets());
  const first=Math.max(0,Math.floor(clipList.scrollTop/clipRowHeight)-6);
  const end=Math.min(matchedClips+prefix,Math.ceil((clipList.scrollTop+clipList.clientHeight)/clipRowHeight)+6);
  const key=first+'-'+end;
  if(!force && key===clipWindow) return;
  clipWindow=key;
  const missing=new Set();
  let html='';
  for(let row=first;row<end;++row) {
    const i=row-prefix;
    if(i<0) html+=entry({id:0,title:'全部片段'},row);
    else if(items[i]) html+=entry(items[i],row);
    else missing.add(Math.floor(i/clipPageSize)*clipPageSize);
  }
  clipRows.innerHTML=html;
  highlightClip();
  for(const offset of missing) clipPage(offset);
}
clipList.addEventListener('scroll',()=>renderClips());
new ResizeObserver(()=>{if(tab==='clip'&&matchedClips) renderClips();}).observe(clipList);

function clipPage(offset) {
  if(clipPages.has(offset)) return clipPages.get(offset);
  const generation=listVersion;
  const request=call('history.list',{query:query.value,filter,limit:clipPageSize,offset}).then(result=>{
    if(generation!==listVersion) return;
    if(!success(result)) {
      clipPages.delete(offset);
      return;
    }
    for(const [i,record] of result.items.entries()) items[offset+i]=record;
    if(offset) {
      // Drop distant pages, keeping the shortcut and current viewport pages.
      const visible=Math.floor(clipList.scrollTop/clipRowHeight);
      for(const start of clipPages.keys()) {
        if(!start || Math.abs(start-visible)<=2*clipPageSize) continue;
        clipPages.delete(start);
        for(let i=start;i<start+clipPageSize;i++) delete items[i];
      }
      renderClips(true);
    }
    return result;
  });
  clipPages.set(offset,request);
  return request;
}
function updateClips(reset=false) {
  pendingList=loadClips(reset);
  return pendingList;
}
async function loadClips(reset) {
  const version=++listVersion;
  ++previewVersion;
  const previous=reset?null:selected;
  const previousIndex=reset?0:clipIndex;
  clipPages.clear();
  items=[];
  matchedClips=0;
  clipWindow='';
  if(reset) {
    clipList.scrollTop=0;
    clipRows.replaceChildren();
    clearPreview();
    selected=null;
    clipIndex=0;
  }
  const result=await clipPage(0);
  if(!result||version!==listVersion) return;
  matchedClips=result.matched??result.items.length;
  $('count').textContent=matchedClips===result.total?'共 '+result.total+' 条':matchedClips+' / '+result.total+' 条';
  $('cClear').disabled=!result.total;
  $('welcome').hidden=!!matchedClips;
  $('sidebar').hidden=$('preview').hidden=!matchedClips;
  if(!matchedClips) {
    selected=null;
    clearPreview();
    if(filter==='files'&&!query.value.trim()) {
      const enabled=state.recording&&state.fileDays>0;
      $('welcome').innerHTML=empty('sample',enabled?'尚无文件记录':'文件记录已暂停',
        enabled?'在访达中复制文件或文件夹后，可在这里查看路径。':'在剪贴板设置中开启记录并选择文件的保留期限。');
      if(!enabled) {
        $('welcome').firstChild.insertAdjacentHTML('beforeend','<button class="primary" id="clipFileSettings">剪贴板设置</button>');
        click('clipFileSettings',()=>$('clipPrefs').click());
      }
    } else if(result.total) {
      const pinned=filter==='pinned'&&!query.value;
      $('welcome').innerHTML=pinned?empty('pin','尚无收藏片段','选中一条记录后按 ⌘P 收藏。'):
        empty('search','没有匹配的记录','试试其他关键词或分类');
    } else {
      $('welcome').innerHTML=state.recording?empty('clip','等待下一次复制','复制文字、图片或文件后，可在这里搜索已启用的类型。'):
        empty('clip','剪贴板历史','可在本机保存新复制的文字、图片和文件路径。');
      if(!state.recording) {
        $('welcome').firstChild.insertAdjacentHTML('beforeend','<button class="primary" id="firstRecord">开启记录</button>');
        click('firstRecord',askRecord);
      }
    }
    return;
  }
  const last=Math.min(previousIndex,matchedClips-1);
  clipRows.style.height=(matchedClips+Number(hasSnippets()))*clipRowHeight+'px';
  if(last>=clipPageSize) await clipPage(Math.floor(last/clipPageSize)*clipPageSize);
  if(version!==listVersion) return;
  const i=previous?items.findIndex(x=>x?.id===previous):-1;
  renderClips(true);
  await chooseClip(i>=0?i:Math.max(0,last));
}

function clearPreview() {
  currentItem=null;
  for(const el of all('#preview button')) el.disabled=true;
  $('clipActions').hidden=true;
  $('details').textContent='';
  $('previewTitle').textContent='预览';
  $('content').classList.remove('picture');
  $('content').replaceChildren();
}
function textStats(text) {
  let words=0, chars=0, inWord=false;
  for(const ch of text) {
    chars++;
    const blank=/\s/.test(ch);
    if(!blank && !inWord) ++words;
    inWord=!blank;
  }
  return words+' 词，'+chars+' 字符';
}
function filePreview(content) {
  let paths;
  try { paths=JSON.parse(content); } catch { paths=null; }
  if(!Array.isArray(paths)||!paths.length||!paths.every(p=>typeof p==='string'&&p.startsWith('/'))) {
    $('content').textContent='无法读取文件路径。';
    return '';
  }
  // Display the saved paths only. No file system access or URL interpretation.
  $('content').innerHTML=paths.map(path=>{
    const normalized=path.replace(/\/+$/,'');
    const split=normalized.lastIndexOf('/');
    const name=normalized.slice(split+1)||'/';
    const parent=normalized.slice(0,split)||'/';
    const location=parent.length>38?'…/'+parent.split('/').filter(Boolean).slice(-2).join('/'):parent;
    return '<div class="clipFile" title="'+escapeHTML(path)+'">'+icon('sample')+
      '<span class="clipFileName" dir="auto">'+escapeHTML(name)+'</span>'+
      '<span class="clipFileParent" dir="auto">'+escapeHTML(location)+'</span></div>';
  }).join('');
  return paths.length+' 项\n';
}
async function chooseClip(i,{hover=false}={}) {
  const version=++previewVersion;
  clipIndex=i;
  clearPreview();
  selected=null;
  if(!hover) {
    const top=(i+Number(hasSnippets()))*clipRowHeight;
    if(top<clipList.scrollTop) clipList.scrollTop=top;
    else if(top+clipRowHeight>clipList.scrollTop+clipList.clientHeight)
      clipList.scrollTop=top+clipRowHeight-clipList.clientHeight;
    renderClips();
  }
  if(i===-1) {
    selected=0;
    highlightClip();
    $('content').textContent='按回车查看收藏的片段。\n选中一条历史记录后，按 ⌘P 收藏或取消收藏。';
    return;
  }
  if(!items[i]) await clipPage(Math.floor(i/clipPageSize)*clipPageSize);
  if(version!==previewVersion||!items[i]) return;
  selected=items[i].id;
  highlightClip();
  // Skip intermediate rows when the pointer crosses multiple large images.
  if(hover) {
    await new Promise(resolve=>setTimeout(resolve,35));
    if(version!==previewVersion || tab!=='clip') return;
  }
  const res=await call('history.get',{id:selected});
  if(version!==previewVersion||!success(res)) return;
  const item=currentItem=res.item;
  const image=item.kind==='image', files=item.kind==='files';
  $('send').hidden=image||files;
  $('previewTitle').textContent=image?'图片预览':files?'文件路径':item.isJson?'JSON 预览':'文本预览';
  $('del').title=files?'仅删除历史记录，保留原文件 ⌘⌫':'删除这条历史记录 ⌘⌫';
  $('del').setAttribute('aria-label',$('del').title);
  $('pin').classList.toggle('active',item.pinned);
  $('pin').title=item.pinned?'取消收藏 ⌘P':'收藏到全部片段 ⌘P';
  $('pin').setAttribute('aria-label',$('pin').title);
  $('pin').setAttribute('aria-pressed',String(item.pinned));
  let stats='';
  if(image) {
    const img=new Image();
    img.alt=clipTitle(item);
    img.src=png(item.content);
    $('content').classList.add('picture');
    $('content').append(img);
  } else if(files) stats=filePreview(item.content);
  else {
    $('content').textContent=item.content;
    stats=textStats(item.content)+'\n';
  }
  $('content').scrollTop=0;
  $('details').textContent=stats+copyTime(item.time);
  $('details').title=(item.source||'')+' · '+(files?'仅保存文件路径':bytes(item.size));
  for(const button of all('#preview button')) button.disabled=false;
  $('clipActions').hidden=false;
}
function selectItem(id) {
  if(id===0&&hasSnippets()) return chooseClip(-1);
  const i=items.findIndex(x=>x?.id===id);
  if(i>=0) return chooseClip(i);
}
function step(delta) {
  if(!matchedClips) return;
  const i=Math.max(-Number(hasSnippets()),Math.min(matchedClips-1,clipIndex+delta));
  return pendingList=chooseClip(i);
}
function openSnippets() {
  $('filters').querySelector('[data-filter="pinned"]').click();
  return pendingList;
}
async function useAfterSearch(index) {
  const search=query.value, category=filter, frame=revision, session=clipSession;
  let wait;
  do { wait=pendingList; await wait; } while(wait!==pendingList);
  if(frame!==revision||session!==clipSession||tab!=='clip'||query.value!==search||filter!==category||$('modal').open) return;
  if(hasSnippets()&&matchedClips&&(index===0 || (index===undefined&&selected===0))) return openSnippets();
  return use(index===undefined?selected:items[index-Number(hasSnippets())]?.id,true);
}
async function use(id,paste) {
  if(!id||pastePending) return;
  const frame=revision, session=clipSession;
  if(paste) pastePending=true;
  const res=await call('use',{id,paste});
  if(paste) pastePending=false;
  if(frame!==revision||session!==clipSession||$('modal').open) return;
  if(!success(res)) return;
  if(!paste) {
    if(tab==='clip') await updateClips();
    return notify('已复制');
  }
  if(res.result==='permission') {
    state.trusted=false;
    statusUpdate();
    if(manualCopy) await call('hide');
    else explainPaste(true);
  } else if(res.result==='noTarget') {
    notify('已复制。请切回输入框按 ⌘V，或从输入框重新唤起剪贴板。',4500);
  }
}
async function mutate(action,params={}) {
  const res=await call('history.'+action,{id:selected,...params});
  if(success(res) && action==='clear' && res.removed!==undefined)
    notify(res.removed?'已清除 '+res.removed+' 条记录':'所选范围内没有可清除的记录');
  if(tab==='clip') await updateClips();
}

// Mouse movement, not mouseover: replacing virtual rows under a stationary
// pointer must not undo a keyboard selection or scroll the list.
let lastMouseX, lastMouseY;
clipList.addEventListener('mousemove',e=>{
  if(tab!=='clip'||e.buttons||pastePending||$('modal').open||!matchedClips) return;
  if(e.screenX===lastMouseX && e.screenY===lastMouseY) return;
  lastMouseX=e.screenX;
  lastMouseY=e.screenY;
  const row=e.target.closest('.entry[data-id]');
  if(!row || +row.dataset.id===selected) return;
  const i=Number(row.getAttribute('aria-posinset'))-1-Number(hasSnippets());
  if((i===-1?0:items[i]?.id)!==+row.dataset.id) return;
  void chooseClip(i,{hover:true});
});
clipList.onclick=e=>{
  const el=e.target.closest('.entry[data-id]');
  if(!el) return;
  query.focus();
  if(+el.dataset.id===0) openSnippets();
  else if(e.target.closest('kbd')&&el.classList.contains('chosen')) use(+el.dataset.id,true);
  else if(+el.dataset.id!==selected) selectItem(+el.dataset.id);
};
clipList.ondblclick=e=>{
  const el=e.target.closest('.entry[data-id]');
  if(el&&!e.target.closest('kbd')) use(+el.dataset.id,true);
};
query.oninput=()=>updateClips(true);
bindChoices('#filters [data-filter]','filter',key=>{
  filter=key;
  updateClips(true);
  query.focus();
});
click('copyClip',()=>use(selected,false));
click('pasteClip',()=>use(selected,true));
click('pin',()=>mutate('pin'));
click('del',()=>mutate('delete'));
all('[data-to]').forEach(btn=>btn.onclick=()=>{
  if(!currentItem||currentItem.kind!=='text') return;
  const id=btn.dataset.to,text=currentItem.content;
  const send=async()=>{
    await changeTab(id==='raw'?'json':'diff');
    if(id==='raw') await JsonUI.load(text);
    else DiffUI.set(id,text);
  };
  const old=id==='raw'?JsonUI.get():DiffUI.get(id);
  if(old&&old!==text) confirmAction('替换当前内容','目标输入框已有内容，替换后将使用所选记录。','替换',send);
  else send();
});
window.trioChanged=async()=>{
  await refreshState();
  if(tab==='clip') await updateClips();
};
