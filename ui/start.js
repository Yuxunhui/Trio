window.trioShow=async (name,staging=false)=>{
  ++clipSession;
  if(name==='settings'||name==='about'||name==='clipboard'||name==='navigation') {
    await openPreferences(name);
  } else {
    if($('modal').open) $('modal').close();
    if(name==='clip') {
      query.value='';
      filter='all';
      all('[data-filter]').forEach(b=>b.classList.toggle('active',b.dataset.filter===filter));
      selected=null;
    }
    await changeTab(name||'home');
  }
  // Leave a paint opportunity between the DOM update and revealing the window.
  if(staging) await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
};
window.addEventListener('focus',()=>{ if(!state.test) refreshState(); });
window.addEventListener('keydown',e=>{
  if(e.defaultPrevented||e.isComposing||$('modal').open||$('dDrawer').open) return;
  // Option changes KeyboardEvent.key (e.g. 2 can become ™). Match the
  // physical key on macOS, consistent with the native global shortcuts.
  const key=/^(Digit[1-9]|Key[A-Z])$/.test(e.code)?e.code.slice(-1).toLowerCase():e.key.toLowerCase();
  const cmd=e.metaKey;
  let action;
  if(key==='escape') {
    if(!$('menu').hidden) action=()=>$('menu').hidden=true;
    else if(tab==='clip'&&query.value) action=()=>{query.value='';updateClips(true);};
    else if(tab==='clip'&&filter!=='all') action=()=>$('filters').querySelector('[data-filter="all"]').click();
    else if(tab==='json'||tab==='diff') action=back;
    else action=()=>call('hide');
  } else if(cmd&&key===',') action=()=>$('settings').click();
  
  else if(cmd&&/^[1-9]$/.test(key)) {
    const i=+key-1;
    if(tab==='clip'&&!e.altKey) action=()=>useAfterSearch(i);
    else if(e.altKey&&i<3) action=()=>changeTab(['json','diff','clip'][i]);
  } else if(tab==='json'&&e.altKey) {
    const tool={KeyF:'prettify',Period:e.shiftKey?'unfold':'fold',KeyC:'minify',Backslash:'escape'}[e.code];
    if(tool) action=()=>JsonUI.action(tool);
  } else if(tab==='clip') {
    if(key==='arrowdown'||key==='arrowup') action=()=>step(key==='arrowdown'?1:-1);
    if(key==='enter'&&e.target.tagName!=='BUTTON') action=()=>useAfterSearch();
    if(cmd&&key==='c'&&!window.getSelection().toString()&&!(e.target===query&&query.selectionStart!==query.selectionEnd)) action=()=>use(selected,false);
    if(cmd&&key==='p') action=()=>$('pin').click();
    if(!(e.target===query&&query.value)&&((cmd&&key==='backspace')||key==='delete')) action=()=>$('del').click();
    if(cmd&&key==='f') action=()=>{ query.focus();query.select(); };
  }
  if(action) { e.preventDefault();action(); }
});
async function start() {
  state=await call('state');
  if(!success(state)) return;
  statusUpdate();
  const links=await call('navigation.list');
  if(links.ok) setNavigationLinks(links.links);
  await changeTab('home');
  await call('ready');
  if(state.test) await smoke();
}
start().catch(e=>{
  if(state.test) call('test.done',{ok:false,message:String(e)+' '+e.stack});
  else notify(String(e));
});
